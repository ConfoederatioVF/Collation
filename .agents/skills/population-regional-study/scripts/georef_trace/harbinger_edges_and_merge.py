"""Harbinger v2.1 Step 3 (Telea clean canvas, fills & barrier-aware merging) & Step 5 (5D kNN & consolidation)."""

import math
import os
import sys

import cv2
import numpy as np
from scipy import ndimage

try:
  import torch
  import torch.nn.functional as F
except Exception:
  torch = None
  F = None

TRACE_DIR = os.path.dirname(os.path.abspath(__file__))
if TRACE_DIR not in sys.path:
  sys.path.insert(0, TRACE_DIR)

import harbinger_config as hc  # noqa: E402
import harbinger_denoising as hd  # noqa: E402
import harbinger_line_ensemble as hle  # noqa: E402
import harbinger_pattern_areas as hpat  # noqa: E402
import trace_segmentation_core as tsc  # noqa: E402


def close_dotted_and_patterned_edges_v2(arg0_cand_mask, arg1_hard_barriers, arg2_active_alpha, arg3_bridge_zone, arg4_caches, arg5_rule_cfg, arg6_dotted_cfg, arg7_bbox_lonlat=None):
  """Compatibility wrapper routing to upgraded `harbinger_line_ensemble.point_to_repair_close_edges`."""
  return hle.point_to_repair_close_edges(
    arg0_cand_mask, arg1_hard_barriers, arg2_active_alpha, arg3_bridge_zone,
    arg4_caches, arg5_rule_cfg, arg6_dotted_cfg, arg7_bbox_lonlat,
  )


def build_step2_clean_canvas(arg0_work_rgb, arg1_active_alpha, arg2_strip_mask, arg3_pattern_mask, arg4_pattern_flat_rgb, arg5_colour_thresh=15, arg6_use_cuda=True):
  """Harmonic Telea-inpaints stripped ink without Voronoi wedges, smooths fills gently, and stamps flattened patterns."""
  #Convert from parameters
  active_alpha = arg1_active_alpha > 0
  colour_thresh = max(1, int(arg5_colour_thresh))
  pat_flat = arg4_pattern_flat_rgb
  pat_mask = arg3_pattern_mask > 0
  strip_mask = arg2_strip_mask > 0
  use_cuda = bool(arg6_use_cuda and torch is not None and F is not None and torch.cuda.is_available())
  work_rgb = arg0_work_rgb

  #Declare local instance variables.
  hole_mask = strip_mask & active_alpha
  valid_src = active_alpha & (~hole_mask)

  #Guard clauses
  if not np.any(valid_src):
    out = work_rgb.copy()
    out[~active_alpha] = 0
    #Return statement
    return out

  #Function body — Pre-fill outside `active_alpha` with valid land tone so Telea never bleeds black sea ink
  padded_rgb = work_rgb.copy()
  if not bool(np.all(active_alpha)):
    sea_ext = ~active_alpha
    _, sea_idx = ndimage.distance_transform_edt(~valid_src, return_indices=True)
    padded_rgb[sea_ext] = work_rgb[sea_idx[0], sea_idx[1]][sea_ext]

  if np.any(hole_mask):
    inp_u8 = cv2.inpaint(padded_rgb, (hole_mask.astype(np.uint8) * 255), 3.0, cv2.INPAINT_TELEA)
  else:
    inp_u8 = padded_rgb

  if use_cuda:
    dev = torch.device("cuda")
    rgb_t = torch.from_numpy(np.ascontiguousarray(inp_u8.transpose(2, 0, 1))).unsqueeze(0).to(dev, dtype=torch.float32)
    alpha_t = torch.from_numpy(np.ascontiguousarray(active_alpha.astype(np.float32)))[None, None, :, :].to(dev)
    den_t = hd.gpu_bilateral_denoise(rgb_t, alpha_t, colour_thresh, [(2, 2), (2, 1)])
    clean_rgb = np.clip(den_t.squeeze(0).permute(1, 2, 0).detach().cpu().numpy(), 0, 255).astype(np.uint8)
  else:
    clean_rgb = cv2.bilateralFilter(inp_u8, 5, float(max(14, colour_thresh * 2)), 20.0)

  if np.any(pat_mask):
    clean_rgb[pat_mask] = pat_flat[pat_mask]
  clean_rgb[~active_alpha] = 0

  #Return statement
  return clean_rgb


def _extract_catchall_fill_edges(arg0_clean_rgb, arg1_active_alpha, arg2_gate_mask, arg3_fill_cfg, arg4_use_cuda):
  """Computes soft fill-transition gradient edges inside `gate_mask` without touching pattern interiors."""
  #Convert from parameters
  active_alpha = arg1_active_alpha > 0
  clean_rgb = arg0_clean_rgb
  fill_cfg = arg3_fill_cfg or {}
  gate_mask = arg2_gate_mask > 0
  use_cuda = bool(arg4_use_cuda and torch is not None and F is not None and torch.cuda.is_available())

  #Declare local instance variables.
  ca = fill_cfg.get("catch_all") or {}
  ch, cw = clean_rgb.shape[:2]
  edge_th_cfg = float(ca.get("edge_thresh", fill_cfg.get("edge_thresh", 10.0)))
  lab_grad_thr = max(3.0, min(4.2, 0.30 * edge_th_cfg))
  rgb_grad_thr = max(2.8, min(4.0, 0.28 * edge_th_cfg))
  l_weight = float(ca.get("l_weight", fill_cfg.get("l_weight", 0.80)))

  #Guard clauses
  if not np.any(gate_mask):
    #Return statement
    return np.zeros((ch, cw), dtype=bool), np.zeros((ch, cw), dtype=np.float32)

  #Function body
  lab_f = cv2.cvtColor(clean_rgb, cv2.COLOR_RGB2LAB).astype(np.float32)
  lab_w = lab_f.copy()
  lab_w[:, :, 0] *= l_weight

  if use_cuda:
    dev = torch.device("cuda")
    flat_t = torch.from_numpy(np.ascontiguousarray(clean_rgb.transpose(2, 0, 1))).unsqueeze(0).to(dev, dtype=torch.float32)
    lab_t = torch.from_numpy(np.ascontiguousarray(lab_w.transpose(2, 0, 1))).unsqueeze(0).to(dev)
    lum_t = torch.from_numpy(np.ascontiguousarray(lab_f[:, :, 0]))[None, None, :, :].to(dev)
    alpha_t = torch.from_numpy(np.ascontiguousarray(active_alpha.astype(np.float32)))[None, None, :, :].to(dev)
    alpha_er = (-F.max_pool2d(-alpha_t, kernel_size=5, stride=1, padding=2)) > 0.5
    grad_rgb_t = torch.amax(hd.gpu_morph_grad(flat_t, 3), dim=1, keepdim=True)
    grad_lab_t = torch.amax(hd.gpu_morph_grad(lab_t, 3), dim=1, keepdim=True)
    col_e_t = (grad_lab_t > lab_grad_thr) if l_weight < 0.5 else ((grad_rgb_t > rgb_grad_thr) | (grad_lab_t > lab_grad_thr))
    lum_b_t = F.avg_pool2d(F.pad(lum_t, (3, 3, 3, 3), mode="replicate"), kernel_size=7, stride=1)
    dk_t = ((lum_b_t - lum_t) > max(4.5, 0.48 * edge_th_cfg)) if l_weight >= 0.35 else torch.zeros_like(col_e_t)
    s1_raw_t = (col_e_t | dk_t) & alpha_er
    s1_cl_t = -F.max_pool2d(-F.max_pool2d(s1_raw_t.float(), kernel_size=3, stride=1, padding=1), kernel_size=3, stride=1, padding=1) > 0.5
    dens_t = F.avg_pool2d(F.pad(s1_cl_t.float(), (15, 15, 15, 15), mode="replicate"), kernel_size=31, stride=1)
    edges = (s1_cl_t.squeeze(0).squeeze(0).detach().cpu().numpy() > 0) & gate_mask
    density = dens_t.squeeze(0).squeeze(0).detach().cpu().numpy()
  else:
    k3 = np.ones((3, 3), np.uint8)
    alpha_er = cv2.erode(active_alpha.astype(np.uint8), np.ones((5, 5), np.uint8)) > 0
    col_e = (np.max(cv2.morphologyEx(clean_rgb, cv2.MORPH_GRADIENT, k3), axis=2) > rgb_grad_thr) | (np.max(cv2.morphologyEx(lab_w, cv2.MORPH_GRADIENT, k3), axis=2) > lab_grad_thr)
    lum_b = cv2.GaussianBlur(lab_f[:, :, 0], (7, 7), 0)
    dk_e = ((lum_b - lab_f[:, :, 0]) > max(4.5, 0.48 * edge_th_cfg)) & (l_weight >= 0.35)
    edges = (cv2.morphologyEx(((col_e | dk_e) & alpha_er).astype(np.uint8), cv2.MORPH_CLOSE, k3) > 0) & gate_mask
    density = cv2.blur(edges.astype(np.float32), (31, 31))

  nl, lbl, st, _ = cv2.connectedComponentsWithStats(edges.astype(np.uint8), connectivity=8)
  keep = st[:, cv2.CC_STAT_AREA] >= 4
  keep[0] = False

  #Return statement
  return keep[lbl] & active_alpha, density


def segment_fills_step3(arg0_clean_rgb, arg1_active_alpha, arg2_pattern_id_map, arg3_pattern_outer_edges, arg4_fill_cfg, arg5_scale=1, arg6_use_cuda=True):
  """Extracts symmetric explicit fill-rule walls and/or soft catch-all fill boundaries from clean Step-2 canvas."""
  #Convert from parameters
  active_alpha = arg1_active_alpha > 0
  clean_rgb = arg0_clean_rgb
  fill_cfg = arg4_fill_cfg or {}
  pat_edges = arg3_pattern_outer_edges > 0
  pat_ids = arg2_pattern_id_map.astype(np.int32)
  scale = max(1, int(arg5_scale))
  use_cuda = bool(arg6_use_cuda and torch is not None and F is not None and torch.cuda.is_available())

  #Declare local instance variables.
  ch, cw = clean_rgb.shape[:2]
  explicit_fill_edges = pat_edges.copy()
  fill_id_map = np.zeros((ch, cw), dtype=np.int32)
  mode = str(fill_cfg.get("mode", "all")).strip().lower()
  soft_fill_edges = np.zeros((ch, cw), dtype=bool)
  edge_density = np.zeros((ch, cw), dtype=np.float32)

  #Guard clauses
  if mode == "off" or not np.any(active_alpha):
    #Return statement
    return {
      "edge_density": edge_density,
      "explicit_fill_edges": explicit_fill_edges,
      "fill_id_map": np.where(pat_ids > 0, pat_ids, 0),
      "soft_fill_edges": soft_fill_edges,
    }

  #Function body
  caches = hc.compute_channel_caches(clean_rgb, scale, arg3_use_cuda=False)
  excl_rules = fill_cfg.get("exclude_colour_ranges") or []
  excl_m = (
    tsc._eval_color_rule_mask(
      caches["rgb"], caches["hsv"], caches["lab_f32"], caches["gray"], caches["blackhat"],
      excl_rules, scale, arg7_chroma_dev=caches["chroma_dev"], arg8_extra_maps=caches,
    ) & active_alpha
    if excl_rules else np.zeros((ch, cw), dtype=bool)
  )
  pat_mask = pat_ids > 0

  f_rules = fill_cfg.get("rules") or fill_cfg.get("colour_ranges") or []
  n_rules = len(f_rules)
  if mode in ("colour_ranges", "hybrid") and n_rules > 0:
    best_dist = np.full((ch, cw), 1e9, dtype=np.float32)
    for fi, f_rule in enumerate(f_rules, start=1):
      if not isinstance(f_rule, dict):
        continue
      fm = tsc._eval_color_rule_mask(
        caches["rgb"], caches["hsv"], caches["lab_f32"], caches["gray"], caches["blackhat"],
        [f_rule], scale, arg7_chroma_dev=caches["chroma_dev"], arg8_extra_maps=caches,
      ) & active_alpha & (~pat_mask) & (~excl_m)
      if not np.any(fm):
        continue
      tgt = f_rule.get("rgb") or (tsc._parse_hex_rgb(f_rule["hex"]) if "hex" in f_rule else None)
      if tgt is not None and len(tgt) >= 3:
        t_u8 = np.uint8([[[int(tgt[0]), int(tgt[1]), int(tgt[2])]]])
        t_lab = cv2.cvtColor(t_u8, cv2.COLOR_RGB2LAB).astype(np.float32)[0, 0]
        t_cie = np.array([t_lab[0] * (100.0 / 255.0), t_lab[1] - 128.0, t_lab[2] - 128.0], dtype=np.float32)
        d_sq = np.sum((caches["lab_cie"] - t_cie[None, None, :]) ** 2, axis=2)
        win_m = fm & (d_sq < best_dist)
        best_dist[win_m] = d_sq[win_m]
        fill_id_map[win_m] = fi
      else:
        win_m = fm & (fill_id_map == 0)
        fill_id_map[win_m] = fi

    if mode == "colour_ranges" and (not fill_cfg.get("unmatched_as_background", False)) and np.any(active_alpha & (~pat_mask) & (fill_id_map == 0)) and np.any(fill_id_map > 0):
      _, f_idx = ndimage.distance_transform_edt(fill_id_map == 0, return_indices=True)
      unm = active_alpha & (~pat_mask) & (fill_id_map == 0)
      fill_id_map[unm] = fill_id_map[f_idx[0], f_idx[1]][unm]

  if np.any(pat_mask):
    fill_id_map[pat_mask] = n_rules + pat_ids[pat_mask]

  if np.any(fill_id_map > 0):
    fh_tr = (fill_id_map[:, :-1] != fill_id_map[:, 1:]) & (fill_id_map[:, :-1] > 0) & (fill_id_map[:, 1:] > 0)
    fv_tr = (fill_id_map[:-1, :] != fill_id_map[1:, :]) & (fill_id_map[:-1, :] > 0) & (fill_id_map[1:, :] > 0)
    explicit_fill_edges[:, :-1] |= fh_tr
    explicit_fill_edges[:, 1:] |= fh_tr
    explicit_fill_edges[:-1, :] |= fv_tr
    explicit_fill_edges[1:, :] |= fv_tr

  if mode in ("hybrid", "all"):
    ca = fill_cfg.get("catch_all") or {}
    if ca.get("enabled", True):
      gate_ca = hc.eval_colour_threshold_mask(caches, ca.get("colour_threshold"), active_alpha, scale) & (~pat_mask) & (~excl_m)
      if mode == "hybrid" and n_rules > 0:
        unmatched_dil = cv2.dilate((fill_id_map == 0).astype(np.uint8), np.ones((7, 7), np.uint8)) > 0
        gate_ca &= unmatched_dil
      soft_fill_edges, edge_density = _extract_catchall_fill_edges(clean_rgb, active_alpha, gate_ca, fill_cfg, use_cuda)
      soft_fill_edges &= (~explicit_fill_edges)

  #Return statement
  return {
    "edge_density": edge_density,
    "explicit_fill_edges": explicit_fill_edges & active_alpha,
    "fill_id_map": fill_id_map,
    "soft_fill_edges": soft_fill_edges & active_alpha,
  }


def merge_regions_across_barriers(arg0_clean_rgb, arg1_hard_walls, arg2_soft_obstacles, arg3_active_alpha, arg4_pattern_id_map, arg5_lab_tol=12.0, arg6_l_weight=0.80, arg7_min_area=20, arg8_bridge_px=12):
  """Monotonically merges same-fill CCs across soft obstacles while strictly never crossing `hard_walls` (`RC-1` fix)."""
  #Convert from parameters
  active_alpha = arg3_active_alpha > 0
  bridge_px = max(2, int(arg8_bridge_px))
  clean_rgb = arg0_clean_rgb
  hard_walls = (arg1_hard_walls > 0) & active_alpha
  l_weight = float(np.clip(float(arg6_l_weight), 0.0, 1.0))
  lab_tol = float(arg5_lab_tol)
  min_area = max(4, int(arg7_min_area))
  pat_ids = arg4_pattern_id_map.astype(np.int32)
  soft_obs = (arg2_soft_obstacles > 0) & active_alpha

  #Declare local instance variables.
  ch, cw = clean_rgb.shape[:2]
  interior = active_alpha & (~hard_walls) & (~soft_obs)
  growable = active_alpha & (~hard_walls)

  #Guard clauses
  if not np.any(interior):
    #Return statement
    return np.zeros((ch, cw), dtype=np.int32), 0

  #Function body
  lab_u8 = cv2.cvtColor(clean_rgb, cv2.COLOR_RGB2LAB).astype(np.float32)
  lab_w = np.empty_like(lab_u8)
  lab_w[:, :, 0] = lab_u8[:, :, 0] * (100.0 / 255.0) * l_weight
  lab_w[:, :, 1] = lab_u8[:, :, 1] - 128.0
  lab_w[:, :, 2] = lab_u8[:, :, 2] - 128.0

  nl, labels, stats, _ = cv2.connectedComponentsWithStats(interior.astype(np.uint8), connectivity=4)
  areas = stats[:, cv2.CC_STAT_AREA]
  reg_lab = {}
  reg_pat = {}
  reg_area = {}
  for cid, sl in enumerate(ndimage.find_objects(labels), start=1):
    if sl is None or int(areas[cid]) < min_area:
      continue
    sub_m = labels[sl] == cid
    pts = lab_w[sl][sub_m]
    if len(pts) > 2048:
      pts = pts[::max(1, len(pts) // 2048)]
    reg_lab[cid] = np.median(pts, axis=0)
    reg_area[cid] = int(areas[cid])
    p_vals = pat_ids[sl][sub_m]
    pos_p = p_vals[p_vals > 0]
    reg_pat[cid] = int(np.bincount(pos_p).argmax()) if len(pos_p) > 0 else 0

  keep_lut = np.zeros(nl, dtype=np.int32)
  for cid in reg_lab:
    keep_lut[cid] = cid
  clean_lbl = keep_lut[labels]

  merge_count = 0
  uf = {cid: cid for cid in reg_lab}

  def _find_root(arg0_node):
    n = arg0_node
    trail = []
    while uf[n] != n:
      trail.append(n)
      n = uf[n]
    for tr in trail:
      uf[tr] = n
    return n

  if lab_tol > 0.0 and len(reg_lab) > 1:
    grown = clean_lbl.copy()
    for _ in range(bridge_px):
      empty = growable & (grown == 0)
      if not np.any(empty):
        break
      prop = np.zeros((ch, cw), dtype=np.int32)
      c_top = empty[1:, :] & (grown[:-1, :] > 0)
      prop[1:, :][c_top] = grown[:-1, :][c_top]
      c_bot = empty[:-1, :] & (prop[:-1, :] == 0) & (grown[1:, :] > 0)
      prop[:-1, :][c_bot] = grown[1:, :][c_bot]
      c_lft = empty[:, 1:] & (prop[:, 1:] == 0) & (grown[:, :-1] > 0)
      prop[:, 1:][c_lft] = grown[:, :-1][c_lft]
      c_rgt = empty[:, :-1] & (prop[:, :-1] == 0) & (grown[:, 1:] > 0)
      prop[:, :-1][c_rgt] = grown[:, 1:][c_rgt]
      if not np.any(prop > 0):
        break
      grown[prop > 0] = prop[prop > 0]

    h_diff = (grown[:, :-1] > 0) & (grown[:, 1:] > 0) & (grown[:, :-1] != grown[:, 1:])
    v_diff = (grown[:-1, :] > 0) & (grown[1:, :] > 0) & (grown[:-1, :] != grown[1:, :])
    pairs = np.vstack((
      np.column_stack((grown[:, :-1][h_diff], grown[:, 1:][h_diff])),
      np.column_stack((grown[:-1, :][v_diff], grown[1:, :][v_diff])),
    ))
    if len(pairs) > 0:
      u_pairs = np.unique(np.sort(pairs, axis=1), axis=0)
      edge_list = []
      for ua, va in u_pairs:
        ui, vi = int(ua), int(va)
        if reg_pat.get(ui, 0) != reg_pat.get(vi, 0):
          continue
        de = float(np.linalg.norm(reg_lab[ui] - reg_lab[vi]))
        if de <= lab_tol:
          edge_list.append((de, ui, vi))
      edge_list.sort(key=lambda t: t[0])
      for _, ui, vi in edge_list:
        ru, rv = _find_root(ui), _find_root(vi)
        if ru == rv or reg_pat[ru] != reg_pat[rv]:
          continue
        if float(np.linalg.norm(reg_lab[ru] - reg_lab[rv])) <= lab_tol:
          tot_a = reg_area[ru] + reg_area[rv]
          reg_lab[ru] = (reg_lab[ru] * reg_area[ru] + reg_lab[rv] * reg_area[rv]) / float(max(1, tot_a))
          reg_area[ru] = tot_a
          uf[rv] = ru
          merge_count += 1

  out_lut = np.zeros(nl, dtype=np.int32)
  root_to_id = {}
  next_id = 1
  for cid in reg_lab:
    rt = _find_root(cid)
    if rt not in root_to_id:
      root_to_id[rt] = next_id
      next_id += 1
    out_lut[cid] = root_to_id[rt]

  #Return statement
  return out_lut[labels], merge_count


def repair_and_consolidate_step5(arg0_clean_rgb, arg1_l1_map, arg2_active_alpha, arg3_l_weight=0.80, arg4_min_area=20):
  """Frozen-core narrow-band GPU 5D kNN repair + perimeter-weighted sliver absorption & renumbering."""
  #Convert from parameters
  active_alpha = arg2_active_alpha > 0
  clean_rgb = arg0_clean_rgb
  l1_map = arg1_l1_map.astype(np.int32)
  l_weight = float(np.clip(float(arg3_l_weight), 0.0, 1.0))
  min_area = max(4, int(arg4_min_area))

  #Declare local instance variables.
  ch, cw = clean_rgb.shape[:2]

  #Function body
  if np.any(active_alpha & (l1_map == 0)) and np.any(l1_map > 0):
    repaired = tsc.repair_labels_knn_5d(clean_rgb, l1_map, active_alpha, arg3_k=5, arg4_spatial_scale=0.2, arg5_l_weight=l_weight, arg6_band_px=36.0)
  else:
    repaired = l1_map.copy()

  split_id = np.zeros((ch, cw), dtype=np.int32)
  cur_id = 1
  for old_id, sl in enumerate(ndimage.find_objects(repaired), start=1):
    if sl is None:
      continue
    nc, cl, cs, _ = cv2.connectedComponentsWithStats((repaired[sl] == old_id).astype(np.uint8), connectivity=4)
    sub_out = split_id[sl]
    for ci in range(1, nc):
      if int(cs[ci, cv2.CC_STAT_AREA]) >= 4:
        sub_out[cl == ci] = cur_id
        cur_id += 1

  if np.any(split_id > 0):
    for sid, sl in enumerate(ndimage.find_objects(split_id), start=1):
      if sl is None:
        continue
      ya, yb = max(0, sl[0].start - 1), min(ch, sl[0].stop + 1)
      xa, xb = max(0, sl[1].start - 1), min(cw, sl[1].stop + 1)
      sub_grid = split_id[ya:yb, xa:xb]
      cm = sub_grid == sid
      area = int(np.count_nonzero(cm))
      if 0 < area < min_area:
        dil = ndimage.binary_dilation(cm, iterations=1) & (~cm)
        nbrs = sub_grid[dil]
        pos = nbrs[(nbrs > 0) & (nbrs != sid)]
        if len(pos) > 0:
          uv, cnts = np.unique(pos, return_counts=True)
          sub_grid[cm] = int(uv[int(np.argmax(cnts))])

  if np.any(active_alpha & (split_id == 0)) and np.any(split_id > 0):
    split_id = tsc.repair_labels_knn_5d(clean_rgb, split_id, active_alpha, arg3_k=5, arg4_spatial_scale=0.2, arg5_l_weight=l_weight, arg6_band_px=24.0)

  final_id = np.zeros((ch, cw), dtype=np.int32)
  for new_i, old_i in enumerate([int(v) for v in np.unique(split_id) if v > 0], start=1):
    final_id[split_id == old_i] = new_i

  #Return statement
  return final_id


def _detect_local_thin_ink_for_fill(arg0_work_rgb, arg1_active_alpha, arg2_hatch_mask, arg3_scale=1):
  """Purely local morphological thin-ink stripper for Pathway 1 outside hatched zones."""
  #Convert from parameters
  active_alpha = arg1_active_alpha > 0
  hatch_mask = arg2_hatch_mask > 0
  scale = max(1, int(arg3_scale))
  work_rgb = arg0_work_rgb

  #Declare local instance variables.
  ch, cw = work_rgb.shape[:2]
  k_bh = max(7, (2 * scale + 5) | 1)
  non_pat = active_alpha & (~hatch_mask)

  #Guard clauses
  if not np.any(non_pat):
    #Return statement
    return np.zeros((ch, cw), dtype=bool)

  #Function body
  gray = cv2.cvtColor(work_rgb, cv2.COLOR_RGB2GRAY)
  bh = cv2.morphologyEx(gray, cv2.MORPH_CLOSE, cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (k_bh, k_bh))).astype(np.float32) - gray.astype(np.float32)
  cand = non_pat & (bh >= 22.0) & (gray < 115)
  if not np.any(cand):
    #Return statement
    return cand

  nl, lbl, st, _ = cv2.connectedComponentsWithStats(cand.astype(np.uint8), connectivity=8)
  keep = np.zeros(nl, dtype=bool)
  for cid in range(1, nl):
    area = int(st[cid, cv2.CC_STAT_AREA])
    if area < 4:
      continue
    x, y, bw, bh_c = int(st[cid, 0]), int(st[cid, 1]), int(st[cid, 2]), int(st[cid, 3])
    sub_m = lbl[y:y + bh_c, x:x + bw] == cid
    dt = cv2.distanceTransform(np.pad(sub_m.astype(np.uint8), 1), cv2.DIST_L2, 3)[1:-1, 1:-1]
    if (2.0 * float(np.max(dt))) <= 5.5:
      keep[cid] = True

  #Return statement
  return keep[lbl] & active_alpha


def run_fill_pathway(arg0_work_rgb, arg1_active_alpha, arg2_stage0, arg3_cfg, arg4_scale=1, arg5_use_cuda=True):
  """Executes independent Pathway 1 (pattern blocks + fill colours -> `fill_seg_id`, `1..K_fill`)."""
  #Convert from parameters
  active_alpha = arg1_active_alpha > 0
  cfg = arg3_cfg or {}
  scale = max(1, int(arg4_scale))
  stage0 = arg2_stage0 or {}
  use_cuda = bool(arg5_use_cuda and torch is not None and F is not None and torch.cuda.is_available())
  work_rgb = arg0_work_rgb

  #Declare local instance variables.
  ch, cw = work_rgb.shape[:2]
  fill_cfg = cfg["fill"]
  pat_cfg = cfg["pattern"]
  river_mask = (stage0.get("river_mask") > 0) & active_alpha
  symbol_mask = (stage0.get("symbol_mask") > 0) & active_alpha
  text_inp = (stage0.get("text_inpaint_mask") > 0) & active_alpha

  #Guard clauses — Rapid landmass-only bypass when both fill and pattern pathways are explicitly off
  if fill_cfg["mode"] == "off" and pat_cfg["mode"] == "off":
    nl, lbl, _, _ = cv2.connectedComponentsWithStats(active_alpha.astype(np.uint8), connectivity=4)
    empty = np.zeros((ch, cw), dtype=bool)
    #Return statement
    return {
      "explicit_fill_edges": empty,
      "fill_boundaries": empty,
      "fill_clean_rgb": stage0.get("denoised_base_rgb", work_rgb).copy(),
      "fill_mode": fill_cfg["mode"],
      "fill_seg_id": lbl.astype(np.int32),
      "hatch_mask": empty,
      "k_fill": max(0, nl - 1),
      "merge_count": 0,
      "pattern_areas_matched": [],
      "pattern_id_map": np.zeros((ch, cw), dtype=np.int32),
      "pattern_mode": pat_cfg["mode"],
      "soft_fill_edges": empty,
    }

  #Function body — Extract/reuse Stage-0 patterns BEFORE stripping local thin ink so hatch lines stay intact; dilate symbol_mask 1 px so zero dark symbol halo smears into fills!
  sym_p1 = (cv2.dilate(symbol_mask.astype(np.uint8), np.ones((3, 3), np.uint8)) > 0) & active_alpha if np.any(symbol_mask) else symbol_mask
  strip_stage0 = (text_inp | sym_p1 | river_mask) & active_alpha
  pat_res = stage0.get("pattern_res") if isinstance(stage0.get("pattern_res"), dict) else None
  if pat_res is None:
    pat_res = hpat.detect_pattern_areas_v2(work_rgb, active_alpha, strip_stage0, pat_cfg, arg4_scale=scale, arg5_use_cuda=use_cuda)
  hatch_mask = pat_res["hatch_mask"]
  pat_ids = pat_res["pattern_id_map"]
  pat_outer = pat_res["pattern_outer_edges"]

  thin_ink = (
    _detect_local_thin_ink_for_fill(work_rgb, active_alpha, hatch_mask, scale)
    if fill_cfg.get("strip_thin_strokes", True) else np.zeros((ch, cw), dtype=bool)
  )
  strip_p1 = strip_stage0 | thin_ink

  fill_clean_rgb = build_step2_clean_canvas(
    work_rgb, active_alpha, strip_p1, hatch_mask, pat_res["pattern_flat_rgb"],
    arg5_colour_thresh=fill_cfg["colour_thresh"], arg6_use_cuda=use_cuda,
  )
  fill_res = segment_fills_step3(
    fill_clean_rgb, active_alpha, pat_ids, pat_outer, fill_cfg, arg5_scale=scale, arg6_use_cuda=use_cuda,
  )
  explicit_edges = fill_res["explicit_fill_edges"] & active_alpha
  soft_edges = fill_res["soft_fill_edges"] & active_alpha
  #Suppress scalloped `pat_outer` pixels sitting right inside a genuine fill/dark border edge (avoids double-wall perimeter shards!)
  near_dark_ink = cv2.dilate(thin_ink.astype(np.uint8), np.ones((11, 11), np.uint8)) > 0
  pat_outer_clean = pat_outer & (~near_dark_ink)
  hard_fill_walls = ((explicit_edges & (~pat_outer)) | pat_outer_clean) & active_alpha
  soft_obs = (soft_edges | strip_p1) & (~hard_fill_walls) & active_alpha

  l1_map, merge_count = merge_regions_across_barriers(
    fill_clean_rgb, hard_fill_walls, soft_obs, active_alpha, pat_ids,
    arg5_lab_tol=fill_cfg["merge_across_barriers_lab_tol"],
    arg6_l_weight=fill_cfg["l_weight"],
    arg7_min_area=fill_cfg["min_segment_area_px"],
    arg8_bridge_px=fill_cfg["bridge_width_px"],
  )
  fill_seg_id = repair_and_consolidate_step5(
    fill_clean_rgb, l1_map, active_alpha,
    arg3_l_weight=fill_cfg["l_weight"],
    arg4_min_area=fill_cfg["min_segment_area_px"],
  )

  fill_b = np.zeros((ch, cw), dtype=bool)
  h_tr = (fill_seg_id[:, :-1] > 0) & (fill_seg_id[:, 1:] > 0) & (fill_seg_id[:, :-1] != fill_seg_id[:, 1:])
  v_tr = (fill_seg_id[:-1, :] > 0) & (fill_seg_id[1:, :] > 0) & (fill_seg_id[:-1, :] != fill_seg_id[1:, :])
  fill_b[:, :-1] |= h_tr
  fill_b[:, 1:] |= h_tr
  fill_b[:-1, :] |= v_tr
  fill_b[1:, :] |= v_tr

  #Return statement
  return {
    "explicit_fill_edges": explicit_edges,
    "fill_boundaries": fill_b & active_alpha,
    "fill_clean_rgb": fill_clean_rgb,
    "fill_mode": fill_cfg["mode"],
    "fill_seg_id": fill_seg_id,
    "hatch_mask": hatch_mask,
    "k_fill": int(np.count_nonzero(np.unique(fill_seg_id) > 0)),
    "merge_count": int(merge_count),
    "pattern_areas_matched": pat_res["matched_info"],
    "pattern_id_map": pat_ids,
    "pattern_mode": pat_cfg["mode"],
    "soft_fill_edges": soft_edges,
  }


def planar_overlay_shatter(arg0_fill_seg_id, arg1_stroke_seg_id, arg2_closed_strokes, arg3_active_alpha, arg4_clean_rgb, arg5_planar_cfg=None):
  """Combines Pathway 1 (`fill_seg_id`) and Pathway 2 (`closed_strokes`) via planar shattering without double-seam slivers."""
  #Convert from parameters
  active_alpha = arg3_active_alpha > 0
  clean_rgb = arg4_clean_rgb
  closed_strokes = (arg2_closed_strokes > 0) & active_alpha
  fill_id = arg0_fill_seg_id.astype(np.int32)
  planar_cfg = arg5_planar_cfg or {}
  stroke_id = arg1_stroke_seg_id.astype(np.int32)

  #Declare local instance variables.
  ch, cw = active_alpha.shape[:2]
  k_fill = int(np.count_nonzero(np.unique(fill_id) > 0))
  k_stroke = int(np.count_nonzero(np.unique(stroke_id) > 0))
  max_sliver_a = max(20, int(planar_cfg.get("max_sliver_area_px", 260)))
  min_area = max(5, int(planar_cfg.get("min_segment_area_px", 35)))
  prefer_stroke = bool(planar_cfg.get("prefer_stroke_seam", True))
  sliver_rad = max(1.0, float(planar_cfg.get("sliver_radius_px", 3.2)))

  #Guard clauses
  if not np.any(active_alpha):
    #Return statement
    return np.zeros((ch, cw), dtype=np.int32), {"k_fill": k_fill, "k_final": 0, "k_raw_shatter": 0, "k_stroke": k_stroke, "slivers_absorbed": 0}
  has_fill_seam = bool(
    np.any((fill_id[:, :-1] > 0) & (fill_id[:, 1:] > 0) & (fill_id[:, :-1] != fill_id[:, 1:]))
    or np.any((fill_id[:-1, :] > 0) & (fill_id[1:, :] > 0) & (fill_id[:-1, :] != fill_id[1:, :]))
  )
  if not has_fill_seam:
    #Return statement
    return stroke_id.copy(), {"k_fill": k_fill, "k_final": k_stroke, "k_raw_shatter": k_stroke, "k_stroke": k_stroke, "slivers_absorbed": 0}
  if not np.any(closed_strokes):
    #Return statement
    return fill_id.copy(), {"k_fill": k_fill, "k_final": k_fill, "k_raw_shatter": k_fill, "k_stroke": k_stroke, "slivers_absorbed": 0}

  #Function body — Exact planar arrangement of zero-width fill seams + closed_strokes cuts
  masked_fill = np.where(active_alpha & (~closed_strokes), fill_id, 0)
  raw_id = np.zeros((ch, cw), dtype=np.int32)
  next_rid = 1
  for fid, sl in enumerate(ndimage.find_objects(masked_fill), start=1):
    if sl is None:
      continue
    nc, cl, _, _ = cv2.connectedComponentsWithStats((masked_fill[sl] == fid).astype(np.uint8), connectivity=4)
    sub_out = raw_id[sl]
    for ci in range(1, nc):
      sub_out[cl == ci] = next_rid
      next_rid += 1

  wall_assign = active_alpha & (raw_id == 0)
  if np.any(wall_assign) and np.any(raw_id > 0):
    _, idx = ndimage.distance_transform_edt(raw_id == 0, return_indices=True)
    raw_id[wall_assign] = raw_id[idx[0], idx[1]][wall_assign]

  k_raw = int(np.count_nonzero(np.unique(raw_id) > 0))
  slivers_absorbed = 0
  lab_u8 = cv2.cvtColor(clean_rgb, cv2.COLOR_RGB2LAB).astype(np.float32)

  def _mode_nonzero(arg0_vals):
    pos = arg0_vals[arg0_vals > 0]
    if len(pos) == 0:
      return 0
    return int(np.bincount(pos).argmax())

  def _face_adj(arg0_grid, arg1_rid, arg2_sl):
    ya, yb = max(0, arg2_sl[0].start - 1), min(ch, arg2_sl[0].stop + 1)
    xa, xb = max(0, arg2_sl[1].start - 1), min(cw, arg2_sl[1].stop + 1)
    sub_g = arg0_grid[ya:yb, xa:xb]
    cm = sub_g == arg1_rid
    dil = ndimage.binary_dilation(cm, iterations=1) & (~cm) & active_alpha[ya:yb, xa:xb]
    pos = sub_g[dil]
    pos = pos[(pos > 0) & (pos != arg1_rid)]
    if len(pos) == 0:
      return cm, sub_g, np.array([], dtype=np.int32), np.array([], dtype=np.int64)
    uv, cnts = np.unique(pos, return_counts=True)
    return cm, sub_g, uv, cnts

  #Eliminate 1..3 px double-seam alignment slivers trapped between fill seams and stroke seams
  max_id_cur = int(np.max(raw_id)) if np.any(raw_id > 0) else 0
  if max_id_cur > 1:
    r_area = np.zeros(max_id_cur + 1, dtype=np.int64)
    r_fill = np.zeros(max_id_cur + 1, dtype=np.int32)
    r_stroke = np.zeros(max_id_cur + 1, dtype=np.int32)
    r_lab = np.zeros((max_id_cur + 1, 3), dtype=np.float32)
    sls = ndimage.find_objects(raw_id)
    for rid, sl in enumerate(sls, start=1):
      if sl is None:
        continue
      rm = raw_id[sl] == rid
      r_area[rid] = int(np.count_nonzero(rm))
      r_fill[rid] = _mode_nonzero(fill_id[sl][rm])
      r_stroke[rid] = _mode_nonzero(stroke_id[sl][rm])
      r_lab[rid] = np.median(lab_u8[sl][rm], axis=0)

    ribbon_cap = max(max_sliver_a, int(round(sliver_rad * 420.0)))
    cand_rids = [rid for rid in range(1, max_id_cur + 1) if 0 < r_area[rid] <= ribbon_cap]
    cand_rids.sort(key=lambda r_v: int(r_area[r_v]))
    for rid in cand_rids:
      cur_sl = sls[rid - 1] if rid <= len(sls) else None
      if cur_sl is None or r_area[rid] <= 0:
        continue
      cm, sub_g, uv, cnts = _face_adj(raw_id, rid, cur_sl)
      if len(uv) < 2:
        continue
      dt = cv2.distanceTransform(np.pad(cm.astype(np.uint8), 1), cv2.DIST_L2, 3)[1:-1, 1:-1]
      max_r = float(np.max(dt)) if np.any(cm) else 0.0
      sh_stroke = any(r_stroke[int(nb)] == r_stroke[rid] for nb in uv)
      sh_fill = any(r_fill[int(nb)] == r_fill[rid] for nb in uv)
      is_tiny = r_area[rid] < min_area
      is_double_seam = sh_stroke and sh_fill and (
        (max_r <= sliver_rad and r_area[rid] <= max_sliver_a) or (max_r <= 2.25)
      )
      if not (is_tiny or is_double_seam):
        continue
      target = None
      if is_double_seam and prefer_stroke:
        s_pairs = [(int(cnts[k_i]), int(uv[k_i])) for k_i in range(len(uv)) if r_stroke[int(uv[k_i])] == r_stroke[rid]]
        if s_pairs:
          s_pairs.sort(reverse=True)
          target = s_pairs[0][1]
      if target is None:
        best_sc = 1e12
        for k_i, nb in enumerate(uv):
          nb_i = int(nb)
          de = float(np.linalg.norm(r_lab[rid] - r_lab[nb_i]))
          sc = de / math.sqrt(float(max(1, int(cnts[k_i]))))
          if sc < best_sc:
            best_sc, target = sc, nb_i
      if target is not None:
        sub_g[cm] = target
        r_area[target] += r_area[rid]
        r_area[rid] = 0
        t_sl = sls[target - 1] if 1 <= target <= len(sls) else None
        if t_sl is not None:
          sls[target - 1] = (
            slice(min(t_sl[0].start, cur_sl[0].start), max(t_sl[0].stop, cur_sl[0].stop)),
            slice(min(t_sl[1].start, cur_sl[1].start), max(t_sl[1].stop, cur_sl[1].stop)),
          )
        slivers_absorbed += 1

  #Final small-land-sliver pass (preserving isolated islands that have zero land neighbours)
  for sid, sl in enumerate(ndimage.find_objects(raw_id), start=1):
    if sl is None:
      continue
    cm, sub_g, uv, cnts = _face_adj(raw_id, sid, sl)
    area = int(np.count_nonzero(cm))
    if 0 < area < min_area and len(uv) >= 1:
      sub_g[cm] = int(uv[int(np.argmax(cnts))])
      slivers_absorbed += 1

  final_id = np.zeros((ch, cw), dtype=np.int32)
  for new_i, old_i in enumerate([int(v) for v in np.unique(raw_id) if v > 0], start=1):
    final_id[raw_id == old_i] = new_i
  k_final = int(np.count_nonzero(np.unique(final_id) > 0))

  #Return statement
  return final_id, {
    "k_fill": k_fill,
    "k_final": k_final,
    "k_raw_shatter": k_raw,
    "k_stroke": k_stroke,
    "slivers_absorbed": slivers_absorbed,
  }
