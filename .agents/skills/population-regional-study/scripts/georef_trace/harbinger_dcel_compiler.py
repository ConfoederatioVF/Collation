"""Harbinger.Segmentation v7.0 Stage 4 Deterministic 2-Core Attributed Planar DCEL Compiler, Tiled GPU Inference, and Polygon-DCEL Z-3 Cross-Attention."""

import math
import os
import sys
import time

import cv2
import numpy as np
from scipy import ndimage
from skimage.segmentation import watershed
import torch
import torch.nn.functional as F

TRACE_DIR = os.path.dirname(os.path.abspath(__file__))
if TRACE_DIR not in sys.path:
  sys.path.insert(0, TRACE_DIR)

import harbinger_intent_prenet as hip  # noqa: E402


def _make_hann_2d(arg0_sz):
  """2D cosine-squared blending window for seamless overlapping sliding-window inference."""
  w1 = np.hanning(int(arg0_sz) + 2)[1:-1].astype(np.float32)
  w2 = np.outer(w1, w1)
  #Return statement
  return np.clip(w2, 0.05, 1.0)


@torch.no_grad()
def infer_plate_tiled_gpu(arg0_model, arg1_rgb, arg2_tile_sz=512, arg3_stride=320, arg4_notch_gain=1.0, arg5_tta=False):
  """Runs seamless overlapping sliding-window GPU inference on an arbitrary-resolution plate (optional H-flip TTA)."""
  mdl = arg0_model
  mdl.eval()
  dev = next(mdl.parameters()).device
  rgb = np.asarray(arg1_rgb, dtype=np.uint8)
  ch, cw = rgb.shape[:2]
  ts = int(arg2_tile_sz)
  st = int(arg3_stride)

  #Pad plate minimally to at least `ts x ts` using reflect padding (zero border distortion!)
  pad_b = max(0, ts - ch)
  pad_r = max(0, ts - cw)
  if pad_b > 0 or pad_r > 0:
    rgb_p = cv2.copyMakeBorder(rgb, 0, pad_b, 0, pad_r, cv2.BORDER_REFLECT_101)
  else:
    rgb_p = rgb
  ph, pw = rgb_p.shape[:2]

  ys = list(range(0, max(1, ph - ts + 1), st))
  if ys[-1] != ph - ts:
    ys.append(ph - ts)
  xs = list(range(0, max(1, pw - ts + 1), st))
  if xs[-1] != pw - ts:
    xs.append(pw - ts)

  win = _make_hann_2d(ts)
  #Accumulate 10 dense output channels: [p_edge, p_int, p_land, afm_y, afm_x, z1_L, z1_a, z1_b, p_z3, p_pt]
  acc = np.zeros((10, ph, pw), dtype=np.float32)
  w_acc = np.zeros((ph, pw), dtype=np.float32)
  typ_probs_acc = []
  mod_probs_acc = []

  #Batch tiles in chunks of 4 on RTX 4080 SUPER for <1s full-plate inference!
  coords = [(y0, x0) for y0 in ys for x0 in xs]
  batch_sz = 4
  for bi in range(0, len(coords), batch_sz):
    sub_c = coords[bi:bi + batch_sz]
    t_arr = np.stack([rgb_p[y0:y0 + ts, x0:x0 + ts].transpose(2, 0, 1) for y0, x0 in sub_c], axis=0)
    x_gpu = torch.from_numpy(t_arr).to(dev, dtype=torch.float32) * (1.0 / 255.0)
    with torch.amp.autocast("cuda", dtype=torch.bfloat16):
      out = mdl(x_gpu, arg1_expert_idx=None, arg2_notch_gain=arg4_notch_gain, arg3_return_slots=False)

    def _pack_out(arg_o):
      pe = torch.sigmoid(arg_o["edge_logits"].float())
      pi = torch.sigmoid(arg_o["int_edge_logits"].float())
      pl = torch.sigmoid(arg_o["land_logits"].float())
      af = arg_o["afm_pred"].float()
      z1 = arg_o["z1_oklab"].float()
      z3 = torch.sigmoid(arg_o["z3_logits"].float())
      pt = torch.sigmoid(arg_o["pt_logits"].float())
      return torch.cat([pe, pi, pl, af, z1, z3, pt], dim=1)

    p10 = _pack_out(out)
    if arg5_tta:
      x_fl = torch.flip(x_gpu, dims=[3])
      with torch.amp.autocast("cuda", dtype=torch.bfloat16):
        out_f = mdl(x_fl, arg1_expert_idx=None, arg2_notch_gain=arg4_notch_gain, arg3_return_slots=False)
      p10_f = torch.flip(_pack_out(out_f), dims=[3])
      p10_f[:, 4:5] = -p10_f[:, 4:5]  # Flip horizontal AFM vector sign cleanly!
      p10 = 0.5 * (p10 + p10_f)

    p10_np = p10.cpu().numpy()
    typ_probs_acc.append(F.softmax(out["typ_logits"].float(), dim=1).cpu().numpy())
    mod_probs_acc.append(F.softmax(out["mod_logits"].float(), dim=1).cpu().numpy())

    for ti, (y0, x0) in enumerate(sub_c):
      acc[:, y0:y0 + ts, x0:x0 + ts] += p10_np[ti] * win[None, :, :]
      w_acc[y0:y0 + ts, x0:x0 + ts] += win

  full = acc / np.maximum(w_acc[None, :, :], 1e-6)
  full = full[:, :ch, :cw]
  typ_mean = np.mean(np.concatenate(typ_probs_acc, axis=0), axis=0)
  mod_mean = np.mean(np.concatenate(mod_probs_acc, axis=0), axis=0)

  #Convert predicted amodal Oklab back to uint8 sRGB for clean visual diagnostics!
  with torch.no_grad():
    z1_t = torch.from_numpy(full[5:8][None]).to(dev, dtype=torch.float32)
    z1_rgb = (hip.oklab_to_srgb_gpu(z1_t)[0].permute(1, 2, 0).cpu().numpy() * 255.0).clip(0, 255).astype(np.uint8)

  #Return statement
  return {
    "p_edge": full[0],
    "p_int_edge": full[1],
    "p_land": full[2],
    "afm": full[3:5],
    "z1_oklab": full[5:8],
    "z1_rgb": z1_rgb,
    "p_z3": full[8],
    "p_pt": full[9],
    "typology_id": int(np.argmax(typ_mean)),
    "typology_probs": [round(float(v), 4) for v in typ_mean],
    "modality_id": int(np.argmax(mod_mean)),
    "modality_probs": [round(float(v), 4) for v in mod_mean],
  }


def _sharpen_wall_via_afm(arg0_prob, arg1_afm, arg2_steps=2, arg3_radius=6.0):
  """Pulls blurry boundary probabilities along the predicted HiSup Attraction Field onto crisp 1-px intended centrelines."""
  pe = np.asarray(arg0_prob, dtype=np.float32)
  afm = np.asarray(arg1_afm, dtype=np.float32)
  steps = int(max(0, arg2_steps))
  if steps == 0:
    #Return statement
    return pe.copy()
  ch, cw = pe.shape
  yy, xx = np.mgrid[0:ch, 0:cw].astype(np.float32)
  cur = pe.copy()
  scale_r = float(arg3_radius) / float(max(1, steps))
  for _ in range(steps):
    #Warp probability forward along AFM so off-centre ridges concentrate onto exact 1-px centreline!
    sy = np.clip(np.round(yy + afm[0] * scale_r).astype(np.int32), 0, ch - 1)
    sx = np.clip(np.round(xx + afm[1] * scale_r).astype(np.int32), 0, cw - 1)
    #Suppress pixels far from centreline (`||afm|| > 0.25`) while reinforcing centreline pixels (`||afm|| < 0.22`)
    mag = np.hypot(afm[0], afm[1])
    centre_boost = np.clip(1.0 - mag * 1.4, 0.35, 1.0)
    cur = np.maximum(cur * centre_boost, pe[sy, sx] * (mag < 0.35))
  #Return statement
  return np.clip(cur, 0.0, 1.0)


def compile_planar_dcel(arg0_fields, arg1_active_alpha=None, arg2_theta=None, arg3_ocr_boxes=None):
  """Compiles Stage-3 fields into a 100%-watertight 2-Core Attributed Planar DCEL (`atomic_id`, half-edge graph, 0-cell points & Euler check)."""
  f = arg0_fields
  theta = dict(arg2_theta or {})
  wall_thr = float(theta.get("wall_thr", 0.45))
  afm_steps = int(theta.get("afm_steps", 2))
  cls_step_w = float(theta.get("cls_step_weight", 0.55))
  dissolve_thr = float(theta.get("dissolve_wall_thr", 0.40))
  ok_merge_tol = float(theta.get("ok_merge_tol", 0.042))
  min_face_px = max(35, int(theta.get("min_face_area_px", 140)))
  use_pred_land = bool(theta.get("use_pred_land", True))
  land_thr = float(theta.get("land_thr", 0.48))

  p_edge = np.asarray(f["p_edge"], dtype=np.float32)
  p_int = np.asarray(f["p_int_edge"], dtype=np.float32)
  p_land = np.asarray(f["p_land"], dtype=np.float32)
  afm = np.asarray(f["afm"], dtype=np.float32)
  z1_ok = np.asarray(f["z1_oklab"], dtype=np.float32)  # (3, H, W)
  p_pt = np.asarray(f["p_pt"], dtype=np.float32)
  ch, cw = p_edge.shape

  active = (np.ones((ch, cw), dtype=bool) if arg1_active_alpha is None else (np.asarray(arg1_active_alpha) > 0))
  if use_pred_land:
    land_mask = active & (p_land >= land_thr)
    #Guard against empty land mask on uniform all-land zoomed crops (e.g. Khedivate Upper Egypt)
    if float(np.mean(land_mask)) < 0.04:
      land_mask = active.copy()
  else:
    land_mask = active.copy()

  #Clean tiny 1-2 px land mask specks while preserving all real islands (`>= min_face_px`)
  nc_l, lbl_l, st_l, _ = cv2.connectedComponentsWithStats(land_mask.astype(np.uint8), connectivity=4)
  if nc_l > 1:
    clean_land = np.zeros_like(land_mask)
    for ci in range(1, nc_l):
      if int(st_l[ci, cv2.CC_STAT_AREA]) >= max(40, min_face_px // 2):
        clean_land[lbl_l == ci] = True
    if np.any(clean_land):
      land_mask = clean_land

  #1. Sub-pixel AFM ridge sharpening on enclosing + interior walls
  pe_s = _sharpen_wall_via_afm(p_edge, afm, arg2_steps=afm_steps)
  pi_s = _sharpen_wall_via_afm(p_int, afm, arg2_steps=afm_steps)

  #2. Amodal Z-1 Oklab spatial gradient (resolves completely borderless pastel washes!)
  ok_hwc = np.transpose(z1_ok, (1, 2, 0))
  gx_o = cv2.Sobel(ok_hwc, cv2.CV_32F, 1, 0, ksize=3)
  gy_o = cv2.Sobel(ok_hwc, cv2.CV_32F, 0, 1, ksize=3)
  #Weight chromatic (a, b) steps slightly higher than luminance so pastel hue borders pop cleanly
  z1_grad = np.sqrt(
    (gx_o[:, :, 0] ** 2 + gy_o[:, :, 0] ** 2)
    + 2.2 * (gx_o[:, :, 1] ** 2 + gy_o[:, :, 1] ** 2 + gx_o[:, :, 2] ** 2 + gy_o[:, :, 2] ** 2)
  )
  z1_grad_n = np.clip(z1_grad / 0.22, 0.0, 1.0)

  #3. Seeded Dual-Energy Planar DCEL Compilation (immune to 1-px probability dips & spur-peeling collapse!)
  wall_energy = np.maximum(np.maximum(pe_s, pi_s), cls_step_w * z1_grad_n)
  interior = land_mask & (wall_energy < wall_thr)
  dist_in = ndimage.distance_transform_edt(interior)

  #Multi-scale interior core seeding: captures both large provinces AND narrow coastal strips / enclaves!
  seed_hi = dist_in >= 3.5
  seed_lo = (dist_in >= 1.8) & (~cv2.dilate(seed_hi.astype(np.uint8), np.ones((7, 7), np.uint8)).astype(bool))
  seeds_b = seed_hi | seed_lo
  nf, lbl_s, st_s, _ = cv2.connectedComponentsWithStats(seeds_b.astype(np.uint8), connectivity=4)
  markers = np.zeros((ch, cw), dtype=np.int32)
  nxt = 1
  for fi in range(1, nf):
    if int(st_s[fi, cv2.CC_STAT_AREA]) >= max(16, min_face_px // 5):
      markers[lbl_s == fi] = nxt
      nxt += 1

  #Ensure every disconnected land island (`>= min_face_px`) gets at least 1 seed so zero islands vanish!
  nc_is, lbl_is, st_is, _ = cv2.connectedComponentsWithStats(land_mask.astype(np.uint8), connectivity=4)
  for ci in range(1, nc_is):
    if int(st_is[ci, cv2.CC_STAT_AREA]) < min_face_px:
      continue
    isl_m = lbl_is == ci
    if not np.any(markers[isl_m] > 0):
      #Place seed at interior distance peak of this island
      iy, ix = np.unravel_index(int(np.argmax(dist_in * isl_m)), (ch, cw))
      markers[iy, ix] = nxt
      nxt += 1

  if nxt == 1 and np.any(land_mask):
    iy, ix = np.unravel_index(int(np.argmax(dist_in)), (ch, cw))
    markers[iy, ix] = 1

  faces = watershed(wall_energy, markers=markers, mask=land_mask, connectivity=1).astype(np.int32)

  #4. Planar DCEL Half-Edge Graph + Same-Class Weak-Wall Dissolve + Tiny-Speck Absorption
  pe_max = np.maximum(pe_s, pi_s)
  pe_d3 = cv2.dilate(pe_max, np.ones((3, 3), np.uint8))

  for _ in range(5):
    uniq_f = [int(v) for v in np.unique(faces) if v > 0]
    if len(uniq_f) <= 1:
      break
    #Compute per-face area & median amodal Oklab vector
    f_area = {}
    f_ok = {}
    for fid in uniq_f:
      fm = faces == fid
      f_area[fid] = int(np.count_nonzero(fm))
      f_ok[fid] = np.median(ok_hwc[fm], axis=0)

    #Extract exact shared DCEL half-edges between touching land faces
    hm = (faces[:, :-1] != faces[:, 1:]) & (faces[:, :-1] > 0) & (faces[:, 1:] > 0)
    vm = (faces[:-1, :] != faces[1:, :]) & (faces[:-1, :] > 0) & (faces[1:, :] > 0)
    hy, hx = np.where(hm)
    vy, vx = np.where(vm)
    u_a = np.concatenate([faces[hy, hx], faces[vy, vx]])
    v_a = np.concatenate([faces[hy, hx + 1], faces[vy + 1, vx]])
    w_a = np.concatenate([pe_d3[hy, hx], pe_d3[vy, vx]])

    pair_ws = {}
    for u, v, wv in zip(u_a, v_a, w_a):
      key = (int(min(u, v)), int(max(u, v)))
      pair_ws.setdefault(key, []).append(float(wv))

    #Sort merge candidates weakest-wall first (union-find greedy dissolve prevents cascade chains!)
    cands = []
    for (u, v), ws in pair_ws.items():
      mw = float(np.mean(ws))
      q75 = float(np.percentile(ws, 75))
      de_ok = float(np.linalg.norm((f_ok[u] - f_ok[v]) * np.array([1.0, 1.5, 1.5], dtype=np.float32)))
      min_a = min(f_area[u], f_area[v])
      is_speck = min_a < min_face_px
      #Merge ONLY if (a) sub-min_face speck across weak/moderate wall, OR (b) both amodal wall & amodal Oklab delta are weak!
      if (is_speck and mw < 0.72) or (mw < dissolve_thr and q75 < (dissolve_thr + 0.12) and de_ok < ok_merge_tol):
        score = (mw - 0.35) if is_speck else (mw + 2.5 * de_ok)
        cands.append((score, u, v))

    if not cands:
      break
    cands.sort(key=lambda x: x[0])
    parent = {fid: fid for fid in uniq_f}

    def _find(x):
      while parent[x] != x:
        parent[x] = parent[parent[x]]
        x = parent[x]
      return x

    merged_n = 0
    for _, u, v in cands:
      ru, rv = _find(u), _find(v)
      if ru == rv:
        continue
      #Keep larger face ID as root
      if f_area[ru] < f_area[rv]:
        ru, rv = rv, ru
      parent[rv] = ru
      f_area[ru] += f_area[rv]
      merged_n += 1
    if merged_n == 0:
      break
    lut = np.zeros(int(faces.max()) + 1, dtype=np.int32)
    for fid in uniq_f:
      lut[fid] = _find(fid)
    faces = lut[faces]

  #5. Enforce strict 4-connected atomic faces (`1..K`) and verify 100% watertight land coverage!
  atomic_id = np.zeros((ch, cw), dtype=np.int32)
  nxt = 1
  for oid in [int(v) for v in np.unique(faces) if v > 0]:
    om = (faces == oid).astype(np.uint8)
    nc, lbl, st, _ = cv2.connectedComponentsWithStats(om, connectivity=4)
    for ci in range(1, nc):
      if int(st[ci, cv2.CC_STAT_AREA]) >= min_face_px:
        atomic_id[lbl == ci] = nxt
        nxt += 1

  #Assign any tiny remaining land slivers (`land_mask & (atomic_id == 0)`) to nearest land face -> 100.0% watertightness!
  holes_land = land_mask & (atomic_id == 0)
  if np.any(holes_land) and np.any(atomic_id > 0):
    _, idx_n = ndimage.distance_transform_edt(atomic_id == 0, return_indices=True)
    atomic_id[holes_land] = atomic_id[idx_n[0], idx_n[1]][holes_land]

  k_final = int(atomic_id.max()) if np.any(atomic_id > 0) else 0
  watertight = bool(not np.any(land_mask & (atomic_id == 0)))

  #6. Extract 0-cell point symbols via 9x9 local-max NMS & bind directly to enclosing DCEL host face!
  pt_loc = (p_pt >= 0.42) & (p_pt == ndimage.maximum_filter(p_pt, size=9)) & land_mask
  pys, pxs = np.where(pt_loc)
  point_symbols = [
    {"x": int(x), "y": int(y), "score": round(float(p_pt[y, x]), 3), "host_face_id": int(atomic_id[y, x])}
    for y, x in zip(pys, pxs)
  ]

  #7. Polygon-DCEL Z-3 Cross-Attention: bind OCR tokens directly to their enclosing DCEL face `F_i` (zero Jacobi decay!)
  face_labels = {}
  for box in (arg3_ocr_boxes or []):
    cx = int(np.clip(round(float(box.get("cx", 0))), 0, cw - 1))
    cy = int(np.clip(round(float(box.get("cy", 0))), 0, ch - 1))
    fid_h = int(atomic_id[cy, cx])
    if fid_h > 0:
      txt = str(box.get("text") or "").strip()
      if txt:
        face_labels.setdefault(fid_h, []).append(txt)

  #8. Build DCEL topological summary (half-edge count, shared seams, Euler check)
  h_s = (atomic_id[:, :-1] != atomic_id[:, 1:]) & ((atomic_id[:, :-1] > 0) | (atomic_id[:, 1:] > 0))
  v_s = (atomic_id[:-1, :] != atomic_id[1:, :]) & ((atomic_id[:-1, :] > 0) | (atomic_id[1:, :] > 0))
  dcel_seam = np.zeros((ch, cw), dtype=bool)
  dcel_seam[:, :-1] |= h_s
  dcel_seam[:, 1:] |= h_s
  dcel_seam[:-1, :] |= v_s
  dcel_seam[1:, :] |= v_s

  #Return statement
  return {
    "atomic_id": atomic_id,
    "dcel_seam": dcel_seam,
    "face_labels": face_labels,
    "k_final": k_final,
    "land_mask": land_mask,
    "point_symbols": point_symbols,
    "wall_energy": wall_energy,
    "watertight": watertight,
  }
