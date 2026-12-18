"""Harbinger.Segmentation v12 — Exact Anti-Jitter 4-Layer Planar Overlay & Controlled Overshattering Engine.
Joins Pass-1 pre-processed partition (`L0_pre`) with vanilla SAM 3 post-processing partitions:
  - `L1_sam3_edge` (SAM 3 on predicted edges `R_edge`, ALWAYS admitted regardless of final n),
  - `L2_sam3_denoised` (SAM 3 on amodal denoised raster `R_denoised`, ALWAYS admitted regardless of final n),
  - `L3_sam3_raw` (SAM 3 on raw raster `R_raw`, admitted iff the 4-layer planar overlay stays tractable at `n <= raw_overlay_max_faces`, default 1024).
100% compliant with NO-GEOMETRIC-CLIPPING LAW (zero bounding boxes, Voronoi, or radial kernels)."""

import os
import sys

import cv2
import numpy as np
from scipy import ndimage
from skimage.segmentation import watershed

TRACE_DIR = os.path.dirname(os.path.abspath(__file__))
SKILL_DIR = os.path.dirname(os.path.dirname(TRACE_DIR))
if TRACE_DIR not in sys.path:
  sys.path.insert(0, TRACE_DIR)

import harbinger_config as hc  # noqa: E402

DEFAULT_V12_CFG_PATH = os.path.join(SKILL_DIR, "config", "harbinger_v12_config.json5")


def load_v12_config(arg0_path=None):
  """Loads skill-local `harbinger_v12_config.json5` cleanly."""
  p = str(arg0_path or DEFAULT_V12_CFG_PATH)
  #Return statement
  return hc.load_json_or_json5(p)


def _extract_boundary_mask(arg0_lbl):
  """Returns exact 4-connected inter-label boundary pixel mask for an integer partition `(H, W)`."""
  a = np.asarray(arg0_lbl, dtype=np.int32)
  b = np.zeros(a.shape, dtype=bool)
  h_diff = (a[:, :-1] != a[:, 1:]) & (a[:, :-1] > 0) & (a[:, 1:] > 0)
  v_diff = (a[:-1, :] != a[1:, :]) & (a[:-1, :] > 0) & (a[1:, :] > 0)
  b[:, :-1] |= h_diff
  b[:, 1:] |= h_diff
  b[:-1, :] |= v_diff
  b[1:, :] |= v_diff
  #Return statement
  return b


def build_shared_crest_field(arg0_l0_pre, arg1_fields):
  """Builds a continuous `0..1` reference ridge crest field combining Pass-1 `z_wall`, `||grad z1_oklab||`, and `L0_pre` edges
  for sub-pixel boundary snap-alignment across layers (eliminates 1-2 px double-edge ribbon slivers without erasing new SAM 3 borders!)."""
  zw = np.asarray(arg1_fields["z_wall"], dtype=np.float32)
  p_w = 1.0 / (1.0 + np.exp(-np.clip(zw, -12.0, 12.0)))
  z1 = np.asarray(arg1_fields["z1_oklab"], dtype=np.float32)
  gx = np.zeros_like(p_w)
  gy = np.zeros_like(p_w)
  gx[:, 1:-1] = np.sqrt(np.sum((z1[:, :, 2:] - z1[:, :, :-2]) ** 2, axis=0) + 1e-8)
  gy[1:-1, :] = np.sqrt(np.sum((z1[:, 2:, :] - z1[:, :-2, :]) ** 2, axis=0) + 1e-8)
  g_z1 = np.clip(np.sqrt(gx * gx + gy * gy) * 6.0, 0.0, 1.0)
  b_l0 = _extract_boundary_mask(arg0_l0_pre).astype(np.float32)
  crest = np.maximum(np.maximum(p_w, g_z1), 0.85 * b_l0).astype(np.float32)
  #Return statement
  return crest


def snap_align_partition_to_crests(arg0_layer, arg1_crest, arg2_active_mask=None, arg3_corridor_px=3):
  """Relaxes a SAM 3 partition's boundaries ONLY within a `<= arg3_corridor_px` uncertainty strip onto the sharpest shared ridge crest!
  Where SAM 3 places a genuinely new border (low `arg1_crest` everywhere in the corridor), the original SAM 3 boundary is preserved verbatim."""
  lbl = np.asarray(arg0_layer, dtype=np.int32)
  ch, cw = lbl.shape
  active = np.ones((ch, cw), dtype=bool) if arg2_active_mask is None else (np.asarray(arg2_active_mask) > 0)
  if int(lbl.max()) <= 1 or int(arg3_corridor_px) <= 0:
    #Return statement
    return lbl.copy()

  b_mask = _extract_boundary_mask(lbl)
  if not np.any(b_mask):
    #Return statement
    return lbl.copy()

  r = int(arg3_corridor_px)
  k = cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (2 * r + 1, 2 * r + 1))
  corridor = (cv2.dilate(b_mask.astype(np.uint8), k) > 0) & active
  #Check which corridor pixels sit near a genuine Pass-1/denoised ridge crest (`crest >= 0.40`)
  crest_near = (cv2.dilate((arg1_crest >= 0.40).astype(np.uint8), k) > 0)
  snap_zone = corridor & crest_near
  if not np.any(snap_zone):
    #Return statement
    return lbl.copy()

  #Safe eroded interior markers: keep original labels everywhere outside `snap_zone` (AND keep >=1 core pixel per tiny region!)
  markers = lbl.copy()
  markers[snap_zone] = 0
  #Ensure no valid region loses all its marker pixels inside `snap_zone`
  orig_ids = np.unique(lbl[lbl > 0])
  kept_ids = set(np.unique(markers[markers > 0]).tolist())
  missing = [int(i) for i in orig_ids if int(i) not in kept_ids]
  if missing:
    slices_m = ndimage.find_objects(lbl)
    for mid in missing:
      sl = slices_m[mid - 1] if (1 <= mid <= len(slices_m)) else None
      if sl is None:
        continue
      mm = (lbl[sl] == mid)
      edt = ndimage.distance_transform_edt(mm)
      iy, ix = np.unravel_index(int(np.argmax(edt)), mm.shape)
      markers[sl][iy, ix] = mid

  #Combined elevation inside `snap_zone`: strongly prefers the shared Pass-1 crest (`arg1_crest`), with gentle original-boundary tie-breaker
  elev = (arg1_crest + 0.15 * b_mask.astype(np.float32)).astype(np.float32)
  snapped = watershed(elev, markers=markers, mask=(active & (lbl > 0)), connectivity=1).astype(np.int32)
  #Preserve untouched areas verbatim
  out = lbl.copy()
  out[snap_zone & (snapped > 0)] = snapped[snap_zone & (snapped > 0)]
  #Return statement
  return out


def _absorb_degenerate_coincidence_slivers(arg0_faces, arg1_l0, arg2_l2, arg3_max_area=24, arg4_max_edt=1.5):
  """Absorbs strictly degenerate boundary-coincidence dust slivers (`area <= 24 px` AND `max_EDT <= 1.5 px` sharing identical
  `L0_pre` and `L2_sam3_denoised` labels with their longest-contact neighbour). Never drops real micro-states or enclaves!"""
  faces = np.asarray(arg0_faces, dtype=np.int32).copy()
  max_id = int(faces.max())
  if max_id <= 1:
    #Return statement
    return faces

  areas = np.bincount(faces.ravel(), minlength=max_id + 1)
  tiny_ids = [int(i) for i in range(1, max_id + 1) if 0 < areas[i] <= int(arg3_max_area)]
  if not tiny_ids:
    #Return statement
    return faces

  #Fast O(HW) vectorised interior thickness per face (eliminates O(N_tiny * H * W) bottleneck on dense HRE plates!)
  b_f = _extract_boundary_mask(faces)
  edt_all = ndimage.distance_transform_edt(~b_f).astype(np.float32)
  max_edt_of = np.zeros(max_id + 1, dtype=np.float32)
  np.maximum.at(max_edt_of, faces.ravel(), edt_all.ravel())
  #Majority `L0` and `L2` label per face (fast direct lookup at any pixel since faces are exact intersections of L0 & L2!)
  #First occurrence of each face ID gives its exact tuple `(L0, L2)` in O(HW)!
  flat_f = faces.ravel()
  order = np.argsort(flat_f, kind="mergesort")
  u_f, first_idx = np.unique(flat_f[order], return_index=True)
  orig_pos = order[first_idx]
  l0_of = np.zeros(max_id + 1, dtype=np.int32)
  l2_of = np.zeros(max_id + 1, dtype=np.int32)
  l0_of[u_f] = arg1_l0.ravel()[orig_pos]
  l2_of[u_f] = arg2_l2.ravel()[orig_pos]

  #Build 4-connected adjacency contact lengths for tiny faces
  hm = (faces[:, :-1] != faces[:, 1:]) & (faces[:, :-1] > 0) & (faces[:, 1:] > 0)
  vm = (faces[:-1, :] != faces[1:, :]) & (faces[:-1, :] > 0) & (faces[1:, :] > 0)
  hy, hx = np.where(hm)
  vy, vx = np.where(vm)
  u_a = np.concatenate([faces[hy, hx], faces[vy, vx]])
  v_a = np.concatenate([faces[hy, hx + 1], faces[vy + 1, vx]])

  tiny_set = set(tiny_ids)
  nbr_counts = {tid: {} for tid in tiny_ids}
  for ui, vi in zip(u_a.tolist(), v_a.tolist()):
    if ui in tiny_set:
      nbr_counts[ui][vi] = nbr_counts[ui].get(vi, 0) + 1
    if vi in tiny_set:
      nbr_counts[vi][ui] = nbr_counts[vi].get(ui, 0) + 1

  remap = np.arange(max_id + 1, dtype=np.int32)
  for tid in tiny_ids:
    if not nbr_counts[tid]:
      continue
    #Check thinness: if max interior distance > arg4_max_edt, it's a compact dot/enclave — KEEP IT!
    if float(max_edt_of[tid]) > float(arg4_max_edt):
      continue
    #Find longest-contact larger neighbour sharing BOTH `L0` and `L2`
    best_nb = 0
    best_c = -1
    for nb, cnt in nbr_counts[tid].items():
      if areas[nb] > areas[tid] and l0_of[nb] == l0_of[tid] and l2_of[nb] == l2_of[tid]:
        if cnt > best_c:
          best_c = cnt
          best_nb = nb
    if best_nb > 0:
      remap[tid] = best_nb

  #Resolve chains & compact IDs cleanly
  for i in range(1, max_id + 1):
    r_i = remap[i]
    while remap[r_i] != r_i:
      r_i = remap[r_i]
    remap[i] = r_i
  merged = remap[faces]
  u_ids = [int(v) for v in np.unique(merged) if v > 0]
  lut = np.zeros(int(merged.max()) + 1, dtype=np.int32)
  for ni, oi in enumerate(u_ids, start=1):
    lut[oi] = ni
  #Return statement
  return lut[merged]


def compute_exact_planar_overlay(arg0_layers, arg1_active_mask=None):
  """Computes the exact watertight combinatorial planar overlay of `K` integer label maps `(H, W)` in `O(HW)` time,
  splitting every unique `(L0, L1, ...)` tuple into 4-connected planar polygons (`1..N`)."""
  layers = [np.asarray(l, dtype=np.int32) for l in arg0_layers if l is not None]
  if not layers:
    #Return statement
    return np.zeros((1, 1), dtype=np.int32), 0
  ch, cw = layers[0].shape
  active = np.ones((ch, cw), dtype=bool) if arg1_active_mask is None else (np.asarray(arg1_active_mask) > 0)
  if not np.any(active):
    #Return statement
    return np.zeros((ch, cw), dtype=np.int32), 0

  #Exact collision-free tuple ID via mixed-radix packing (or structured bytes view if radix overflows int64)
  radices = [int(max(1, int(l.max()) + 1)) for l in layers]
  prod_r = 1
  overflow = False
  for rv in radices:
    prod_r *= rv
    if prod_r > (1 << 60):
      overflow = True
      break

  act_idx = np.flatnonzero(active.ravel())
  if not overflow:
    code = np.zeros(len(act_idx), dtype=np.int64)
    for l, rv in zip(layers, radices):
      code = code * np.int64(rv) + np.clip(l.ravel()[act_idx], 0, rv - 1).astype(np.int64)
    _, inv = np.unique(code, return_inverse=True)
  else:
    mat = np.stack([l.ravel()[act_idx].astype(np.int32) for l in layers], axis=1)
    mat_c = np.ascontiguousarray(mat)
    view = mat_c.view(np.dtype((np.void, mat_c.dtype.itemsize * mat_c.shape[1]))).ravel()
    _, inv = np.unique(view, return_inverse=True)

  tuple_map = np.zeros((ch, cw), dtype=np.int32)
  tuple_map.ravel()[act_idx] = (inv + 1).astype(np.int32)

  #Split each tuple ID into 4-connected planar faces cleanly (fast scan over unique tuple IDs using local bboxes!)
  out = np.zeros((ch, cw), dtype=np.int32)
  nxt = 1
  slices = ndimage.find_objects(tuple_map)
  for tid, sl in enumerate(slices, start=1):
    if sl is None:
      continue
    sub_m = (tuple_map[sl] == tid).astype(np.uint8)
    nc, cc = cv2.connectedComponents(sub_m, connectivity=4)
    if nc == 2:
      out[sl][sub_m > 0] = nxt
      nxt += 1
    else:
      for ci in range(1, nc):
        out[sl][cc == ci] = nxt
        nxt += 1
  #Return statement
  return out, nxt - 1


def extract_cross_layer_pair_features(arg0_faces, arg1_layer_dict):
  """Extracts exact 8-D SAM 3 Cross-Layer Consensus descriptors per adjacent face pair `(u, v)` in `arg0_faces`
  (aligning strictly with `extract_basin_pair_features_v11` edge ordering `(u_out, v_out)`!):
    [0] cut_in_L0_pre, [1] cut_in_L1_edge, [2] cut_in_L2_denoised, [3] cut_in_L3_raw,
    [4] active_layer_vote_frac, [5] min_sam3_iou_seam, [6] min_sam3_stab_seam, [7] raw_oklab_delta_seam."""
  faces = np.asarray(arg0_faces, dtype=np.int32)
  max_id = int(faces.max())
  if max_id <= 1:
    #Return statement
    return np.zeros((0,), np.int32), np.zeros((0,), np.int32), np.zeros((0, 8), np.float32)

  hm = (faces[:, :-1] != faces[:, 1:]) & (faces[:, :-1] > 0) & (faces[:, 1:] > 0)
  vm = (faces[:-1, :] != faces[1:, :]) & (faces[:-1, :] > 0) & (faces[1:, :] > 0)
  hy, hx = np.where(hm)
  vy, vx = np.where(vm)
  if (len(hy) + len(vy)) == 0:
    #Return statement
    return np.zeros((0,), np.int32), np.zeros((0,), np.int32), np.zeros((0, 8), np.float32)

  u_a = np.concatenate([faces[hy, hx], faces[vy, vx]])
  v_a = np.concatenate([faces[hy, hx + 1], faces[vy + 1, vx]])
  lo = np.minimum(u_a, v_a).astype(np.int64)
  hi = np.maximum(u_a, v_a).astype(np.int64)
  stride_k = np.int64(max_id + 1)
  keys = lo * stride_k + hi
  order = np.argsort(keys)
  uk, ist, cnt = np.unique(keys[order], return_index=True, return_counts=True)
  ends = ist + cnt
  inv_c = 1.0 / np.maximum(cnt.astype(np.float64), 1.0)
  u_out = (uk // stride_k).astype(np.int32)
  v_out = (uk % stride_k).astype(np.int32)
  n_e = len(uk)
  f8 = np.zeros((n_e, 8), dtype=np.float32)

  def _seam_cut_frac(arg_lbl):
    if arg_lbl is None:
      return np.zeros((n_e,), dtype=np.float32)
    la = np.asarray(arg_lbl, dtype=np.int32)
    diff = np.concatenate([
      (la[hy, hx] != la[hy, hx + 1]).astype(np.float32),
      (la[vy, vx] != la[vy + 1, vx]).astype(np.float32),
    ])[order]
    cs = np.concatenate([[0.0], np.cumsum(diff, dtype=np.float64)])
    return ((cs[ends] - cs[ist]) * inv_c).astype(np.float32)

  def _seam_min_score(arg_sc):
    if arg_sc is None:
      return np.full((n_e,), 0.85, dtype=np.float32)
    sa = np.asarray(arg_sc, dtype=np.float32)
    vals = np.concatenate([
      np.minimum(sa[hy, hx], sa[hy, hx + 1]),
      np.minimum(sa[vy, vx], sa[vy + 1, vx]),
    ])[order]
    cs = np.concatenate([[0.0], np.cumsum(vals, dtype=np.float64)])
    return ((cs[ends] - cs[ist]) * inv_c).astype(np.float32)

  l0 = arg1_layer_dict.get("L0_pre")
  l1 = arg1_layer_dict.get("L1_sam3_edge")
  l2 = arg1_layer_dict.get("L2_sam3_denoised")
  l3 = arg1_layer_dict.get("L3_sam3_raw")
  raw_admitted = bool(arg1_layer_dict.get("raw_layer_admitted", False)) and (l3 is not None)

  f8[:, 0] = _seam_cut_frac(l0)
  f8[:, 1] = _seam_cut_frac(l1)
  f8[:, 2] = _seam_cut_frac(l2)
  f8[:, 3] = _seam_cut_frac(l3) if raw_admitted else 0.0
  n_act = 4.0 if raw_admitted else 3.0
  f8[:, 4] = (f8[:, 0] + f8[:, 1] + f8[:, 2] + f8[:, 3]) / n_act
  f8[:, 5] = _seam_min_score(arg1_layer_dict.get("sam3_iou_map"))
  f8[:, 6] = _seam_min_score(arg1_layer_dict.get("sam3_stab_map"))

  #Feature 7: Mean raw Lab/RGB chromatic step between face `u` and face `v` (catches pale wash-on-wash boundaries!)
  raw_rgb = arg1_layer_dict.get("raw_rgb")
  if raw_rgb is not None:
    lab = cv2.cvtColor(np.asarray(raw_rgb, dtype=np.uint8), cv2.COLOR_RGB2LAB).astype(np.float32) / 255.0
    flat_f = faces.ravel()
    areas = np.maximum(np.bincount(flat_f, minlength=max_id + 1).astype(np.float32), 1.0)
    mean_lab = np.zeros((max_id + 1, 3), dtype=np.float32)
    for ci in range(3):
      mean_lab[:, ci] = np.bincount(flat_f, weights=lab[:, :, ci].ravel(), minlength=max_id + 1).astype(np.float32) / areas
    f8[:, 7] = np.sqrt(np.sum((mean_lab[u_out] - mean_lab[v_out]) ** 2, axis=1) + 1e-8).astype(np.float32)

  #Return statement
  return u_out, v_out, f8


def build_coupled_planar_overlay_v12(arg0_l0_pre, arg1_l1_edge, arg2_l2_denoised, arg3_l3_raw, arg4_fields, arg5_active_mask=None, arg6_cfg=None):
  """Joins `L0_pre + L1_sam3_edge + L2_sam3_denoised [+ L3_sam3_raw]` via anti-jitter snap-aligned exact planar overlay!
  Enforces the consolidation-tractability heuristic (`raw_overlay_max_faces = 1024`, config-driven):
    - `L1_sam3_edge` and `L2_sam3_denoised` are ALWAYS admitted regardless of final segment count `n`.
    - `L3_sam3_raw` is admitted strictly iff `n(Overlay(L0, L1, L2, L3)) <= raw_overlay_max_faces`."""
  cfg = arg6_cfg or load_v12_config()
  po_cfg = cfg.get("planar_overlay") or {}
  max_raw_faces = int(po_cfg.get("raw_overlay_max_faces", 1024))
  corridor = int(po_cfg.get("snap_corridor_px", 3))
  slv_area = int(po_cfg.get("sliver_max_area_px", 24))
  slv_edt = float(po_cfg.get("sliver_max_edt_px", 1.5))

  l0 = np.asarray(arg0_l0_pre, dtype=np.int32)
  ch, cw = l0.shape
  active = np.ones((ch, cw), dtype=bool) if arg5_active_mask is None else (np.asarray(arg5_active_mask) > 0)

  crest = build_shared_crest_field(l0, arg4_fields)
  l1_s = snap_align_partition_to_crests(arg1_l1_edge, crest, active, corridor) if arg1_l1_edge is not None else np.ones_like(l0)
  l2_s = snap_align_partition_to_crests(arg2_l2_denoised, crest, active, corridor) if arg2_l2_denoised is not None else np.ones_like(l0)
  l3_s = snap_align_partition_to_crests(arg3_l3_raw, crest, active, corridor) if arg3_l3_raw is not None else None

  cand_3, _ = compute_exact_planar_overlay([l0, l1_s, l2_s], arg1_active_mask=active)
  cand_3 = _absorb_degenerate_coincidence_slivers(cand_3, l0, l2_s, arg3_max_area=slv_area, arg4_max_edt=slv_edt)
  n_3 = int(cand_3.max())

  raw_admitted = False
  n_4 = -1
  chosen = cand_3
  if l3_s is not None:
    cand_4, _ = compute_exact_planar_overlay([l0, l1_s, l2_s, l3_s], arg1_active_mask=active)
    cand_4 = _absorb_degenerate_coincidence_slivers(cand_4, l0, l2_s, arg3_max_area=slv_area, arg4_max_edt=slv_edt)
    n_4 = int(cand_4.max())
    if n_4 <= max_raw_faces:
      chosen = cand_4
      raw_admitted = True

  #Return statement
  return {
    "candidate_planar_overlay": chosen,
    "n_cand": int(chosen.max()),
    "n_3layer": n_3,
    "n_4layer": n_4,
    "raw_layer_admitted": raw_admitted,
    "raw_overlay_max_faces": max_raw_faces,
    "L0_pre": l0,
    "L1_sam3_edge": l1_s,
    "L2_sam3_denoised": l2_s,
    "L3_sam3_raw": l3_s if raw_admitted else None,
    "L3_sam3_raw_rejected": None if raw_admitted else l3_s,
  }


def audit_bleeding_and_coverage_v12(arg0_atomic_id, arg1_rgb, arg2_fields, arg3_active_mask=None, arg4_cfg=None):
  """Mandatory read-only Automated Bleeding & Under-Segmentation Audit Gate (catches ocean-to-land collapse & blank tiles!)."""
  cfg = arg4_cfg or load_v12_config()
  qa_cfg = cfg.get("qa_bleed_audit") or {}
  min_frac = float(qa_cfg.get("ocean_land_min_frac", 0.05))
  min_px = int(qa_cfg.get("ocean_land_min_px", 400))
  grid = int(qa_cfg.get("tile_grid", 4))
  min_faces = int(qa_cfg.get("tile_min_faces_when_complex", 3))

  aid = np.asarray(arg0_atomic_id, dtype=np.int32)
  ch, cw = aid.shape
  active = np.ones((ch, cw), dtype=bool) if arg3_active_mask is None else (np.asarray(arg3_active_mask) > 0)
  p_mat = np.asarray(arg2_fields["p_mat"], dtype=np.float32)  # (5, H, W)
  is_w = (p_mat[0] > 0.50) & active
  is_s = ((p_mat[2] + p_mat[3]) > 0.50) & active

  #1. Ocean-to-Land Bleed Detector
  ocean_land_bleeds = []
  max_id = int(aid.max())
  if max_id > 0:
    flat_a = aid.ravel()
    tot_c = np.bincount(flat_a, minlength=max_id + 1)
    w_c = np.bincount(flat_a, weights=is_w.ravel().astype(np.float32), minlength=max_id + 1)
    s_c = np.bincount(flat_a, weights=is_s.ravel().astype(np.float32), minlength=max_id + 1)
    for fid in range(1, max_id + 1):
      if tot_c[fid] < 2 * min_px:
        continue
      if w_c[fid] >= min_px and s_c[fid] >= min_px and (w_c[fid] / tot_c[fid] >= min_frac) and (s_c[fid] / tot_c[fid] >= min_frac):
        ocean_land_bleeds.append({
          "face_id": int(fid), "area": int(tot_c[fid]),
          "water_px": int(w_c[fid]), "solid_px": int(s_c[fid]),
        })

  #2. Per-Tile (`4x4`) Under-Segmentation / Blank-Region Detector
  gray = cv2.cvtColor(np.asarray(arg1_rgb, dtype=np.uint8), cv2.COLOR_RGB2GRAY)
  edges = cv2.Canny(gray, 50, 140) > 0
  tile_stats = []
  ed_vals = []
  for r in range(grid):
    y0, y1 = (r * ch) // grid, ((r + 1) * ch) // grid
    for c in range(grid):
      x0, x1 = (c * cw) // grid, ((c + 1) * cw) // grid
      act_t = active[y0:y1, x0:x1]
      if float(np.mean(act_t)) < 0.25:
        continue
      ed = float(np.mean(edges[y0:y1, x0:x1][act_t]))
      ed_vals.append(ed)
      u_f = [int(v) for v in np.unique(aid[y0:y1, x0:x1]) if v > 0]
      tile_stats.append({"tile": f"r{r}_c{c}", "edge_density": round(ed, 4), "n_faces": len(u_f)})
  med_ed = float(np.median(ed_vals)) if ed_vals else 0.0
  blank_tile_flags = [t for t in tile_stats if (t["edge_density"] >= med_ed * 0.85) and (t["n_faces"] < min_faces)]

  #Return statement
  return {
    "ocean_land_bleeds": ocean_land_bleeds,
    "blank_tile_flags": blank_tile_flags,
    "tile_stats": tile_stats,
    "passed": (len(ocean_land_bleeds) == 0) and (len(blank_tile_flags) == 0),
  }
