"""Harbinger v2.1 multi-cue dashed/patterned line ensemble detector & point-to-repair curvilinear closure."""

import math
import os
import sys

import cv2
import numpy as np
from scipy import ndimage
from scipy.spatial import cKDTree
from skimage.morphology import skeletonize

TRACE_DIR = os.path.dirname(os.path.abspath(__file__))
if TRACE_DIR not in sys.path:
  sys.path.insert(0, TRACE_DIR)

import harbinger_config as hc  # noqa: E402
import georef_compute_opt as gco  # noqa: E402
import harbinger_curve_steering as hcs  # noqa: E402
import trace_segmentation_core as tsc  # noqa: E402

_draw_bridge_stop_on_hit = hcs._draw_bridge_stop_on_hit
_draw_hermite_bridge = hcs._draw_hermite_bridge
_pca_axis_and_extremes = hcs._pca_axis_and_extremes
_walk_skeleton_tail = hcs._walk_skeleton_tail
point_to_repair_close_edges = hcs.point_to_repair_close_edges


def _strip_thick_blob_cores(arg0_cand_mask, arg1_max_w):
  """Strips interior cores of blobs thicker than `arg1_max_w` without breaking thin line networks."""
  #Convert from parameters
  cand_mask = arg0_cand_mask > 0
  max_w = max(4.0, float(arg1_max_w))

  #Guard clauses
  if not np.any(cand_mask):
    #Return statement
    return cand_mask

  #Function body
  dt = cv2.distanceTransform(cand_mask.astype(np.uint8), cv2.DIST_L2, 3)
  rad_core = 0.58 * max_w
  thick_seed = dt > rad_core
  if not np.any(thick_seed):
    #Return statement
    return cand_mask
  k_rad = max(2, int(round(0.68 * max_w)))
  k_el = cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (2 * k_rad + 1, 2 * k_rad + 1))
  thick_body = (cv2.dilate(thick_seed.astype(np.uint8), k_el) > 0) & cand_mask

  #Return statement
  return cand_mask & (~thick_body)


def _suppress_hachure_clutter(arg0_cand_mask, arg1_solid_mask, arg2_dash_bars, arg3_dot_mask, arg4_caches):
  """Suppresses 2D packed terrain/relief Lehmann hachures, multi-ridge periodic combs (incl. solid_mask) & JPEG speckles while keeping 1D border chains."""
  #Convert from parameters
  caches = arg4_caches
  cand_mask = (arg0_cand_mask > 0).copy()
  solid_mask = arg1_solid_mask > 0

  #Guard clauses
  if not np.any(cand_mask):
    #Return statement
    return cand_mask

  #Function body
  ch, cw = cand_mask.shape[:2]
  bi_de = caches.get("ridge_bi_sym", caches.get("ridge_bilateral", caches["bg_lab_dist"]))
  bg_lab = caches["bg_lab_dist"]

  #1. Normal-Axis Multi-Ridge Periodic Comb Filter across ALL candidates (catches periodic hatch bars even inside `solid_mask`!)
  gx = cv2.Sobel(caches["gray"].astype(np.float32), cv2.CV_32F, 1, 0, ksize=3)
  gy = cv2.Sobel(caches["gray"].astype(np.float32), cv2.CV_32F, 0, 1, ksize=3)
  sxx = cv2.boxFilter(gx * gx, -1, (9, 9))
  syy = cv2.boxFilter(gy * gy, -1, (9, 9))
  sxy = cv2.boxFilter(gx * gy, -1, (9, 9))
  #Normal angle perpendicular to line direction (= dominant gradient direction!)
  ang_n = 0.5 * np.arctan2(2.0 * sxy, sxx - syy)
  coh_n = np.hypot(sxx - syy, 2.0 * sxy) / np.maximum(1e-4, sxx + syy)
  c2 = np.cos(2.0 * ang_n)
  s2 = np.sin(2.0 * ang_n)
  ys_r, xs_r = np.where(cand_mask & (coh_n >= 0.42))
  if len(ys_r) > 30:
    nx_r = np.cos(ang_n[ys_r, xs_r])
    ny_r = np.sin(ang_n[ys_r, xs_r])
    hit_peaks = np.zeros(len(ys_r), dtype=np.int32)
    #Count distinct periodic normal hits on BOTH +/- sides at lags 5..18 px (`>= 3` parallel neighbours = periodic hatch, never a 1-2 wall border!)
    pos_hit = np.zeros(len(ys_r), dtype=bool)
    neg_hit = np.zeros(len(ys_r), dtype=bool)
    far_hit = np.zeros(len(ys_r), dtype=bool)
    for lag in range(5, 19, 2):
      py_p = np.clip(np.rint(ys_r + lag * ny_r).astype(np.int32), 0, ch - 1)
      px_p = np.clip(np.rint(xs_r + lag * nx_r).astype(np.int32), 0, cw - 1)
      py_m = np.clip(np.rint(ys_r - lag * ny_r).astype(np.int32), 0, ch - 1)
      px_m = np.clip(np.rint(xs_r - lag * nx_r).astype(np.int32), 0, cw - 1)
      al_p = cand_mask[py_p, px_p] & ((c2[ys_r, xs_r] * c2[py_p, px_p] + s2[ys_r, xs_r] * s2[py_p, px_p]) >= 0.72)
      al_m = cand_mask[py_m, px_m] & ((c2[ys_r, xs_r] * c2[py_m, px_m] + s2[ys_r, xs_r] * s2[py_m, px_m]) >= 0.72)
      pos_hit |= al_p
      neg_hit |= al_m
      if lag >= 11:
        far_hit |= (al_p & al_m)
    comb_pts = pos_hit & neg_hit & far_hit
    if np.any(comb_pts):
      comb_m = np.zeros((ch, cw), dtype=bool)
      comb_m[ys_r[comb_pts], xs_r[comb_pts]] = True
      #Strip periodic comb stripe pixels directly without touching dark black borders or outer boundaries (immune to stripes touching perimeter!)
      comb_clean = comb_m & (bg_lab < 58.0)
      if np.any(comb_clean):
        comb_dil = (cv2.dilate(comb_clean.astype(np.uint8), np.ones((3, 3), np.uint8)) > 0) & cand_mask & (bg_lab < 60.0) & (caches["gray"] > 62.0)
        cand_mask &= (~comb_dil)

  #2. Dense 2D Lehmann Relief & Highland Speckle Rejection (`span <= 28 px` short ticks packed in 2D mountain belts)
  frag_mask = cand_mask & (~solid_mask)
  if not np.any(frag_mask):
    #Return statement
    return cand_mask

  nl, lbl, st, _ = cv2.connectedComponentsWithStats(frag_mask.astype(np.uint8), connectivity=8)
  if nl <= 2:
    #Return statement
    return cand_mask
  short_ids = np.zeros(nl, dtype=bool)
  for cid in range(1, nl):
    area = int(st[cid, cv2.CC_STAT_AREA])
    bw, bh = int(st[cid, cv2.CC_STAT_WIDTH]), int(st[cid, cv2.CC_STAT_HEIGHT])
    span = math.hypot(float(bw), float(bh))
    if area <= 140 and span <= 26.0:
      short_ids[cid] = True
  short_mask = short_ids[lbl]
  if not np.any(short_mask):
    #Return statement
    return cand_mask

  #2D packed mountain slope ticks fill 27x27 windows broadly (high non-collinear dispersion); 1D dashed borders stay linear!
  dens = cv2.boxFilter(short_mask.astype(np.float32), -1, (25, 25), normalize=True)
  #Also check 2D orientation isotropy over short fragments: genuine 1D dashes share 1 tangent orientation -> high coh_27; relief ticks cross/fan -> lower coh_27!
  gx_f = gx * short_mask.astype(np.float32)
  gy_f = gy * short_mask.astype(np.float32)
  fxx = cv2.boxFilter(gx_f * gx_f, -1, (25, 25))
  fyy = cv2.boxFilter(gy_f * gy_f, -1, (25, 25))
  fxy = cv2.boxFilter(gx_f * gy_f, -1, (25, 25))
  f_coh = np.hypot(fxx - fyy, 2.0 * fxy) / np.maximum(1e-4, fxx + fyy)

  drop_ids = np.zeros(nl, dtype=bool)
  for cid in range(1, nl):
    if not short_ids[cid]:
      continue
    x, y, bw, bh = int(st[cid, 0]), int(st[cid, 1]), int(st[cid, 2]), int(st[cid, 3])
    sub = lbl[y:y + bh, x:x + bw] == cid
    m_dens = float(np.mean(dens[y:y + bh, x:x + bw][sub]))
    m_fcoh = float(np.mean(f_coh[y:y + bh, x:x + bw][sub]))
    m_bi = float(np.percentile(bi_de[y:y + bh, x:x + bw][sub], 75))
    m_bg = float(np.percentile(bg_lab[y:y + bh, x:x + bw][sub], 75))
    is_dense_hach = (m_dens >= 0.16 and m_fcoh < 0.62 and m_bi < 28.0 and m_bg < 36.0)
    is_isotropic_speck = (m_dens >= 0.22 and m_bi < 32.0 and m_bg < 38.0)
    is_faint_relief = (m_bi < 15.8 and m_bg < 15.8 and (m_fcoh < 0.72 or int(st[cid, 4]) <= 42))
    if is_dense_hach or is_isotropic_speck or is_faint_relief:
      drop_ids[cid] = True

  #Protect genuine faint collinear dashes if a dash bar with collinear neighbours overlaps this fragment
  if np.any(drop_ids) and arg2_dash_bars:
    #Re-index bars against `lbl` (frag_mask CCs) cleanly via 5x5 local peak lookup
    bars_loc = []
    for b in arg2_dash_bars:
      by_i = max(0, min(ch - 1, int(round(float(b["cy"])))))
      bx_i = max(0, min(cw - 1, int(round(float(b["cx"])))))
      patch = lbl[max(0, by_i - 2):min(ch, by_i + 3), max(0, bx_i - 2):min(cw, bx_i + 3)]
      nz = patch[patch > 0]
      if len(nz) > 0:
        uv, uc = np.unique(nz, return_counts=True)
        loc_cid = int(uv[int(np.argmax(uc))])
        b_copy = dict(b)
        b_copy["cid"] = loc_cid
        bars_loc.append(b_copy)
    if bars_loc:
      keep_col = _filter_collinear_dashes(
        {"dash_bars": bars_loc, "lbl": lbl, "solid_mask": solid_mask},
        cand_mask,
        26,
      )
      if np.any(keep_col):
        for cid in np.unique(lbl[keep_col & drop_ids[lbl]]):
          if cid > 0:
            sub_k = lbl == cid
            if float(np.mean(dens[sub_k])) < 0.14 or float(np.percentile(bi_de[sub_k], 75)) >= 14.0:
              drop_ids[cid] = False

  if not np.any(drop_ids):
    #Return statement
    return cand_mask

  #Return statement
  return cand_mask & (~drop_ids[lbl])


def _classify_line_and_dash_components(arg0_cand_mask, arg1_caches, arg2_ens_cfg, arg3_max_total_area, arg4_rule_cfg=None):
  """Classifies thin stroke networks, dashes & dots using CIELAB gradient and local thickness (immune to large-network area caps)."""
  #Convert from parameters
  cand_mask_in = arg0_cand_mask > 0
  caches = arg1_caches
  ens_cfg = arg2_ens_cfg or {}
  max_area = max(50, int(arg3_max_total_area))
  rule_cfg = arg4_rule_cfg or {}

  #Declare local instance variables.
  ch, cw = cand_mask_in.shape[:2]
  dash_bars = []
  keep_mask = np.zeros((ch, cw), dtype=bool)
  w_rng = rule_cfg.get("width_px_range")
  has_w_rng = isinstance(w_rng, (list, tuple)) and len(w_rng) >= 2
  min_w = float(w_rng[0]) if has_w_rng else 1.0
  max_w = float(w_rng[1]) if has_w_rng else float(ens_cfg.get("max_width_px", 14.0))
  min_sol = float(ens_cfg.get("min_dash_solidity", 0.52))
  min_lab_grad = float(ens_cfg.get("min_lab_grad", 14.0))
  solid_mask = np.zeros((ch, cw), dtype=bool)

  #Guard clauses
  if not np.any(cand_mask_in):
    #Return statement
    return {"dash_bars": dash_bars, "dot_mask": np.zeros((ch, cw), dtype=bool), "keep_mask": keep_mask, "solid_mask": solid_mask}

  #Function body — Strip thick solid fill/relief blob cores FIRST so thin connected border graphs never get dropped by area caps!
  cand_mask = _strip_thick_blob_cores(cand_mask_in, max_w)
  if not np.any(cand_mask):
    #Return statement
    return {"dash_bars": dash_bars, "dot_mask": np.zeros((ch, cw), dtype=bool), "keep_mask": keep_mask, "solid_mask": solid_mask}

  lab_grad = caches.get("lab_grad")
  if lab_grad is None:
    lab_grad = cv2.morphologyEx(caches["gray"], cv2.MORPH_GRADIENT, np.ones((3, 3), np.uint8)).astype(np.float32)
  bi_de = caches.get("ridge_bi_sym", caches.get("ridge_bilateral", caches["bg_lab_dist"]))
  nl, lbl, st, cents = cv2.connectedComponentsWithStats(cand_mask.astype(np.uint8), connectivity=8)
  dot_ids = np.zeros(nl, dtype=bool)
  keep_ids = np.zeros(nl, dtype=bool)
  solid_ids = np.zeros(nl, dtype=bool)

  for cid in range(1, nl):
    area = int(st[cid, cv2.CC_STAT_AREA])
    if area < 2:
      continue
    x, y, bw, bh = int(st[cid, 0]), int(st[cid, 1]), int(st[cid, 2]), int(st[cid, 3])
    span = math.hypot(float(bw), float(bh))
    sub_m = lbl[y:y + bh, x:x + bw] == cid
    dt = cv2.distanceTransform(np.pad(sub_m.astype(np.uint8), 1), cv2.DIST_L2, 3)[1:-1, 1:-1]
    dt_vals = dt[sub_m]
    max_width_px = 2.0 * float(np.max(dt_vals)) if len(dt_vals) > 0 else 1.0
    p90_width_px = 2.0 * float(np.percentile(dt_vals, 90)) if len(dt_vals) > 0 else 1.0
    width_px = p90_width_px if span >= 34.0 else max_width_px
    m_grad = float(np.percentile(lab_grad[y:y + bh, x:x + bw][sub_m], 80))
    m_bi = float(np.percentile(bi_de[y:y + bh, x:x + bw][sub_m], 75))

    #Reject broad solid fill blocks (dense area + thick cross-section), NEVER thin whole-map border graphs!
    bbox_fill = float(area) / max(1.0, float(bw * bh))
    if area > max_area and (p90_width_px > max_w or bbox_fill > 0.45):
      continue
    if min_w > 1.2 and width_px < (0.85 * min_w):
      continue
    if has_w_rng and width_px > max_w:
      continue
    if width_px > max_w and (m_grad < 24.0 or span < (width_px * 2.5)):
      continue
    if width_px > (max_w * 1.40):
      continue

    #Long thin border segments & planar border networks (T-junctions allowed!)
    if span >= 34.0 and width_px <= max_w:
      if m_grad < max(11.0, min_lab_grad * 0.80) and m_bi < 7.5:
        continue
      keep_ids[cid] = True
      sk_s = gco.fast_skeletonize(sub_m)
      sk_len = int(np.count_nonzero(sk_s))
      nb_s = cv2.filter2D(sk_s.astype(np.uint8), -1, np.array([[1, 1, 1], [1, 0, 1], [1, 1, 1]], dtype=np.uint8), borderType=cv2.BORDER_CONSTANT)
      n_ep_s = int(np.count_nonzero(sk_s & (nb_s == 1)))
      len_per_ep = float(sk_len) / float(max(1, n_ep_s))
      if span >= 44.0 and sk_len >= 38 and (len_per_ep >= 12.0 or (sk_len >= 120 and len_per_ep >= 8.5)):
        solid_ids[cid] = True
      continue

    ys_c, xs_c = np.where(sub_m)
    pts_xy = np.column_stack((xs_c, ys_c)).astype(np.float32)
    (_, _), (rw_r, rh_r), _ = cv2.minAreaRect(pts_xy)
    r_len = max(float(rw_r), float(rh_r), 1.0)
    r_wid = max(1.0, min(float(rw_r), float(rh_r)))
    rot_aspect = r_len / r_wid
    rect_fill = float(area) / max(1.0, float(rw_r * rh_r))

    if area <= 60 and r_len <= 11.0 and rot_aspect < 1.38:
      if (span >= 3.5 and (m_grad >= max(16.0, min_lab_grad) or m_bi >= 13.0)) or float(np.max(caches["ab_thin_dev"][y:y + bh, x:x + bw][sub_m])) >= 16.0:
        keep_ids[cid] = True
        dot_ids[cid] = True
      continue

    sol = float(area) / max(1.0, float(bw * bh)) if min(bw, bh) <= 4 else 1.0
    if bw >= 3 and bh >= 3:
      hull_pts = cv2.convexHull(pts_xy).astype(np.int32)
      hull_u8 = np.zeros((bh, bw), dtype=np.uint8)
      cv2.fillConvexPoly(hull_u8, hull_pts, 1)
      hull_px = max(1, int(np.count_nonzero(hull_u8)))
      sol = min(1.0, float(area) / float(hull_px))
    filled_a = int(np.count_nonzero(ndimage.binary_fill_holes(sub_m)))
    has_big_hole = (filled_a - area) > max(4, int(0.15 * area)) and bw >= 5 and bh >= 5
    has_glyph_hole = (filled_a - area) > max(2, int(0.05 * area)) and bw >= 4 and bh >= 4
    if (not has_big_hole) and r_len >= 5.0 and width_px <= max_w and (rot_aspect >= 1.35 or r_len >= 12.0) and sol >= max(0.56, min_sol) and rect_fill >= 0.42 and (m_grad >= min_lab_grad or m_bi >= 8.0):
      keep_ids[cid] = True
      is_circ_dot = False
      if rot_aspect < 1.38:
        cnts_c, _ = cv2.findContours(sub_m.astype(np.uint8), cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_NONE)
        per_c = float(cv2.arcLength(cnts_c[0], True)) if cnts_c else 0.0
        circ_c = (4.0 * math.pi * float(area)) / max(1e-3, per_c * per_c)
        is_circ_dot = circ_c >= 0.78
      is_dash_bar = (not has_glyph_hole) and (not is_circ_dot) and sol >= 0.74 and rect_fill >= 0.54 and (rot_aspect >= 1.35 or (r_len >= 14.0 and rot_aspect >= 1.22 and sol >= 0.80 and rect_fill >= 0.64))
      if is_dash_bar and area >= 22:
        k_nb_d = np.array([[1, 1, 1], [1, 0, 1], [1, 1, 1]], dtype=np.uint8)
        sm_c = cv2.morphologyEx(np.pad(sub_m.astype(np.uint8), 1), cv2.MORPH_CLOSE, np.ones((3, 3), np.uint8))[1:-1, 1:-1] > 0
        sk_d = skeletonize(sm_c)
        for _ in range(2):
          nb_pd = cv2.filter2D(sk_d.astype(np.uint8), -1, k_nb_d, borderType=cv2.BORDER_CONSTANT)
          sk_d &= ~(sk_d & (nb_pd == 1))
        nb_d = cv2.filter2D(sk_d.astype(np.uint8), -1, k_nb_d, borderType=cv2.BORDER_CONSTANT)
        if int(np.count_nonzero(sk_d & (nb_d >= 3))) >= 1 or int(np.count_nonzero(sk_d & (nb_d == 1))) >= 3:
          is_dash_bar = False
      if is_dash_bar:
        ty, tx, _, _ = _pca_axis_and_extremes(sub_m)
        dash_bars.append({
          "cid": cid,
          "cx": float(cents[cid][0]),
          "cy": float(cents[cid][1]),
          "r_len": r_len,
          "tx": tx,
          "ty": ty,
          "width": width_px,
        })
    elif area >= 6 and (m_grad >= max(18.0, min_lab_grad + 4.0) or m_bi >= 10.5) and width_px <= max_w:
      keep_ids[cid] = True

  keep_mask = keep_ids[lbl]
  solid_mask = solid_ids[lbl]
  dot_mask = dot_ids[lbl]
  keep_mask = _suppress_hachure_clutter(keep_mask, solid_mask, dash_bars, dot_mask, caches)

  #Return statement
  return {"dash_bars": dash_bars, "dot_mask": dot_mask & keep_mask, "keep_mask": keep_mask, "lbl": lbl, "solid_mask": solid_mask & keep_mask}


def _extract_ensemble_candidates(arg0_caches, arg1_active_alpha, arg2_gate_mask, arg3_stroke_cfg, arg4_ens_cfg):
  """Combines zero-DC CIELAB Steger tubularity, symmetric bilateral prominence, multi-scale blackhat & chromatic lines."""
  #Convert from parameters
  active_alpha = arg1_active_alpha > 0
  caches = arg0_caches
  ens_cfg = arg4_ens_cfg or {}
  gate_mask = (arg2_gate_mask > 0) & active_alpha
  stroke_cfg = arg3_stroke_cfg or {}

  #Declare local instance variables.
  ca = stroke_cfg.get("catch_all") or {}
  bh_min = float(ca.get("blackhat_min", stroke_cfg.get("dash_blackhat_min", 11.0)))
  chr_min = float(ca.get("chroma_dev_min", stroke_cfg.get("dash_chroma_min", 14.0)))
  drop_min = float(ens_cfg.get("min_bg_lum_drop", 10.0))
  min_bi = float(ens_cfg.get("min_bilateral_de", 8.5))
  min_rel_drop = float(ens_cfg.get("min_rel_lum_drop", 0.11))
  ridge_min = float(ens_cfg.get("min_ridge_norm", 0.22))

  #Guard clauses
  if not np.any(gate_mask):
    #Return statement
    return np.zeros(caches["gray"].shape[:2], dtype=bool)

  #Function body — Steger (1998) centreline-preserving multi-colour ensemble (NO lab_grad gate on centrelines!)
  ab_thin = caches.get("ab_thin_dev", caches["chroma_dev"])
  bg_drop = caches["bg_lum_drop"]
  bg_lab = caches["bg_lab_dist"]
  bh_ms = caches["blackhat_ms"]
  bi_sym = caches.get("ridge_bi_sym", caches.get("ridge_bilateral", caches["bg_lab_dist"]))
  bi_sym_ab = caches.get("ridge_bi_sym_ab", bi_sym)
  chroma_ridge = caches.get("chroma_ridge_resp", caches["ridge_resp"])
  colour_ridge = caches.get("colour_ridge_resp", caches["ridge_resp"])
  dark_ridge = caches["ridge_resp"]
  rel_drop = caches.get("rel_lum_drop", np.zeros_like(bg_drop))

  #Measure plate paper/halftone noise floor inside active_alpha (subsampled 2x for <1 ms speed)
  aa_ds = active_alpha[::2, ::2]
  if np.any(aa_ds):
    p60_bs = float(np.percentile(bi_sym[::2, ::2][aa_ds], 60))
    p60_bh = float(np.percentile(bh_ms[::2, ::2][aa_ds], 60))
  else:
    p60_bs, p60_bh = 0.0, 0.0

  is_clean_plate = bool(p60_bs < 3.0 and p60_bh <= 6.0)
  eff_bi = min(22.0, max(min_bi if is_clean_plate else max(10.5, min_bi + 1.5), 2.15 * p60_bs))
  eff_bh = min(26.0, max(bh_min, 2.05 * p60_bh))
  eff_ridge = min(0.36, max(ridge_min if is_clean_plate else max(0.28, ridge_min + 0.06), ridge_min + (0.06 if p60_bs >= 4.0 else 0.0)))

  #Suppress JPEG chroma-overshoot halos (low dark ridge & low bi_sym_ab) while preserving true T-junction centres (bi_sym >= 14.5)!
  not_jpeg_halo = (dark_ridge >= 0.10) | (bg_drop >= 4.5) | (bi_sym >= 14.5) | ((bi_sym_ab >= max(11.5, eff_bi + 1.0)) & (ab_thin >= max(12.0, chr_min * 0.85)))

  #1. Multi-colour Steger curvilinear ridge cue (handles black, grey, brown, red, blue, purple borders identically!)
  cue_ridge = (colour_ridge >= eff_ridge) & (bi_sym >= eff_bi) & not_jpeg_halo

  #2. Multi-scale dark/grey ink cue (catches thick T-junctions & corners where Frangi R_b blobness dips!)
  cue_bh = (
    (bh_ms >= eff_bh)
    & ((bg_drop >= max(6.0, drop_min * 0.60)) | (rel_drop >= max(0.08, min_rel_drop * 0.72)))
    & (bi_sym >= max(6.5, eff_bi * 0.74))
    & (caches["gray"] < 218)
  )

  #3. Isoluminant chromatic line cue (catches coloured borders whose luminance matches the background fill!)
  cue_col = (
    (ab_thin >= chr_min)
    & (bi_sym_ab >= max(10.0, eff_bi))
    & ((chroma_ridge >= max(0.20, eff_ridge * 0.80)) | (bg_lab >= max(14.0, eff_bi + 4.0)))
    & not_jpeg_halo
  )

  votes = cue_bh.astype(np.uint8) + cue_ridge.astype(np.uint8) + cue_col.astype(np.uint8)

  strong_single = (
    ((colour_ridge >= min(0.55, eff_ridge + 0.14)) & (bi_sym >= (eff_bi + 1.5)) & not_jpeg_halo)
    | ((bh_ms >= (eff_bh + 10.0)) & (bg_drop >= max(7.5, drop_min * 0.75)) & (bi_sym >= eff_bi) & (caches["gray"] < 208))
    | ((ab_thin >= (chr_min + 6.0)) & (chroma_ridge >= 0.26) & (bi_sym_ab >= max(12.0, eff_bi + 2.0)) & not_jpeg_halo)
  )

  strong_seeds = ((votes >= 2) | strong_single) & gate_mask
  if not np.any(strong_seeds):
    #Return statement
    return strong_seeds

  #Steger/Canny dual-threshold hysteresis: bridges faint/faded stretches of real borders while blocking halftone percolation
  if is_clean_plate:
    weak_ridge = (
      (
        ((colour_ridge >= max(0.14, eff_ridge * 0.56)) & (bi_sym >= max(5.2, eff_bi * 0.58)) & not_jpeg_halo)
        | ((bh_ms >= max(9.0, eff_bh * 0.75)) & (bi_sym >= max(5.5, eff_bi * 0.62)) & (bg_drop >= 4.5) & (caches["gray"] < 218))
      )
      & gate_mask
    )
  else:
    weak_ridge = (
      (colour_ridge >= max(0.24, eff_ridge * 0.78))
      & (bi_sym >= max(9.0, 1.85 * p60_bs))
      & not_jpeg_halo
      & gate_mask
    )
  out_cand = ndimage.binary_propagation(strong_seeds, structure=np.ones((3, 3), dtype=bool), mask=(strong_seeds | weak_ridge))

  #Return statement
  return out_cand & gate_mask


def detect_stroke_ensemble_step1(arg0_caches, arg1_active_alpha, arg2_stroke_cfg, arg3_scale=1, arg4_border_frame=None):
  """Extracts high-sensitivity named + ensemble strokes (preserving plate border frame) & OCR border shield."""
  #Convert from parameters
  active_alpha = arg1_active_alpha > 0
  border_frame_in = arg4_border_frame
  caches = arg0_caches
  scale = max(1, int(arg3_scale))
  stroke_cfg = arg2_stroke_cfg or {}

  #Declare local instance variables.
  ch, cw = caches["gray"].shape[:2]
  catchall_mask = np.zeros((ch, cw), dtype=bool)
  dash_gap = max(10, int(stroke_cfg.get("dash_gap_max_px", 26)))
  ens_cfg = stroke_cfg.get("ensemble") or {}
  excl_rules = stroke_cfg.get("exclude_colour_ranges") or []
  mode = str(stroke_cfg.get("mode", "all")).strip().lower()
  named_items = []
  protected_border = np.zeros((ch, cw), dtype=bool)
  stroke_wall_raw = np.zeros((ch, cw), dtype=bool)
  total_area = ch * cw
  ensemble_dash_count = 0

  #Guard clauses
  if mode == "off" or not np.any(active_alpha):
    #Return statement
    return {
      "catchall_stroke_mask": catchall_mask,
      "ensemble_dash_count": 0,
      "exclude_mask": np.zeros((ch, cw), dtype=bool),
      "named_stroke_items": named_items,
      "protected_border_mask": protected_border,
      "stroke_wall_raw": stroke_wall_raw,
    }

  #Function body — Suppress 2-px interior sea-coast rim while keeping plate border-frame edges intact
  alpha_pad = np.pad(active_alpha.astype(np.uint8), 1, mode="constant", constant_values=1)
  interior_alpha = cv2.erode(alpha_pad, np.ones((5, 5), np.uint8))[1:-1, 1:-1] > 0
  if border_frame_in is not None and np.any(border_frame_in):
    bf_dil = cv2.dilate((border_frame_in > 0).astype(np.uint8), np.ones((5, 5), np.uint8)) > 0
    interior_alpha = (interior_alpha | bf_dil) & active_alpha

  if excl_rules:
    excl_mask = tsc._eval_color_rule_mask(
      caches["rgb"], caches["hsv"], caches["lab_f32"], caches["gray"], caches["blackhat"],
      excl_rules, scale, arg7_chroma_dev=caches["chroma_dev"], arg8_extra_maps=caches,
    ) & active_alpha
  else:
    excl_mask = np.zeros((ch, cw), dtype=bool)

  if mode in ("colour_ranges", "hybrid"):
    for r_i in (stroke_cfg.get("rules") or []):
      if not isinstance(r_i, dict):
        continue
      use_alp = active_alpha if bool(r_i.get("include_coast_rim", False)) else interior_alpha
      r_style = str(r_i.get("style", "auto")).strip().lower()
      m_i = tsc._eval_color_rule_mask(
        caches["rgb"], caches["hsv"], caches["lab_f32"], caches["gray"], caches["blackhat"],
        [r_i], scale, arg7_chroma_dev=caches["chroma_dev"], arg8_extra_maps=caches,
      ) & use_alp & (~excl_mask)
      cls_r = None
      use_ens = bool(r_i.get("use_ensemble", False)) and bool(ens_cfg.get("enabled", True))
      if use_ens:
        gate_spec = r_i.get("ensemble_colour_threshold")
        if gate_spec is None and any(k in r_i for k in ("max_gray", "min_gray", "max_sat", "min_sat", "hsv_min", "rgb", "hex")):
          gate_spec = {k: r_i[k] for k in ("max_gray", "min_gray", "max_sat", "min_sat", "hsv_min", "hsv_max", "rgb", "hex", "lab_tol", "rgb_tol", "min_rel_lum_drop", "min_bg_ab_dist") if k in r_i}
        gate_r = hc.eval_colour_threshold_mask(caches, gate_spec, use_alp, scale) & (~excl_mask)
        ens_r = _extract_ensemble_candidates(caches, use_alp, gate_r, stroke_cfg, ens_cfg)
        m_i |= ens_r
      if use_ens or r_style in ("dashed", "dotted", "dash_dot") or ("width_px_range" in r_i):
        cls_r = _classify_line_and_dash_components(m_i, caches, ens_cfg, int(total_area * 0.04), arg4_rule_cfg=r_i)
        if r_style == "dotted":
          m_i = (cls_r["dot_mask"] | cls_r["solid_mask"]) & use_alp
        elif r_style == "dashed":
          #Exclude tiny circular settlement dots from dashed border rules
          m_i = (cls_r["solid_mask"] | (cls_r["keep_mask"] & (~cls_r["dot_mask"]))) & use_alp
        elif r_style == "solid" and use_ens:
          m_i = cls_r["solid_mask"] & use_alp
        else:
          m_i = cls_r["keep_mask"] & use_alp
        ensemble_dash_count += len(cls_r["dash_bars"])
      named_items.append((r_i, m_i))
      stroke_wall_raw |= m_i
      if bool(r_i.get("protect_from_ocr", True)) and np.any(m_i):
        cls_n = cls_r if cls_r is not None else _classify_line_and_dash_components(m_i, caches, ens_cfg, int(total_area * 0.05), arg4_rule_cfg=r_i)
        protected_border |= cls_n["solid_mask"] | _filter_collinear_dashes(cls_n, m_i, dash_gap) | _shield_thick_opened_dashes(m_i, caches, ens_cfg, int(total_area * 0.04), dash_gap, arg5_rule_cfg=r_i)

  if mode in ("hybrid", "all"):
    ca = stroke_cfg.get("catch_all") or {}
    gate_mask = hc.eval_colour_threshold_mask(caches, ca.get("colour_threshold"), interior_alpha, scale) & (~excl_mask) & (~stroke_wall_raw)
    if bool(ens_cfg.get("enabled", True)):
      raw_ens = _extract_ensemble_candidates(caches, interior_alpha, gate_mask, stroke_cfg, ens_cfg)
      cls_ca = _classify_line_and_dash_components(raw_ens, caches, ens_cfg, int(total_area * 0.04))
      col_ca = _filter_collinear_dashes(cls_ca, raw_ens, dash_gap)
      catchall_mask = (cls_ca["solid_mask"] | cls_ca["keep_mask"]) & (~excl_mask) & (~stroke_wall_raw)
      #CRITICAL Harbinger v5.0 coastline-safe rim bridge: let real interior borders cross the 2-px coastal band to seal onto outer_rim
      #without pulling in disconnected sea-bleed fringes along empty coastlines!
      coast_band = active_alpha & (~interior_alpha) & (~excl_mask)
      if np.any(catchall_mask) and np.any(coast_band):
        gate_full = hc.eval_colour_threshold_mask(caches, ca.get("colour_threshold"), active_alpha, scale) & (~excl_mask)
        near_int = (cv2.dilate(catchall_mask.astype(np.uint8), np.ones((7, 7), np.uint8)) > 0) & coast_band & gate_full
        if np.any(near_int):
          coast_ev = _extract_ensemble_candidates(caches, active_alpha, near_int, stroke_cfg, ens_cfg)
          if np.any(coast_ev):
            coast_conn = ndimage.binary_propagation(catchall_mask, structure=np.ones((3, 3), dtype=bool), mask=(catchall_mask | coast_ev)) & coast_band
            catchall_mask |= coast_conn
      ensemble_dash_count += len(cls_ca["dash_bars"])
      protected_border |= cls_ca["solid_mask"] | col_ca | _shield_thick_opened_dashes(raw_ens, caches, ens_cfg, int(total_area * 0.04), dash_gap)
    else:
      bh_min = float(ca.get("blackhat_min", stroke_cfg.get("dash_blackhat_min", 14.0)))
      chr_min = float(ca.get("chroma_dev_min", stroke_cfg.get("dash_chroma_min", 17.0)))
      dark_cand = (caches["blackhat"] >= bh_min) & (caches["gray"] < 215)
      chr_cand = caches["chroma_dev"] >= chr_min
      catchall_mask = (dark_cand | chr_cand) & gate_mask
    stroke_wall_raw |= catchall_mask

  grat_mask = np.zeros((ch, cw), dtype=bool)
  if bool(stroke_cfg.get("suppress_graticule_lines", False)) and np.any(stroke_wall_raw):
    grat_mask = _suppress_graticule_tracks(stroke_wall_raw, caches, arg2_border_frame=border_frame_in)
    if np.any(grat_mask):
      stroke_wall_raw &= ~grat_mask
      catchall_mask &= ~grat_mask
      protected_border &= ~grat_mask
      for idx_n in range(len(named_items)):
        named_items[idx_n] = (named_items[idx_n][0], named_items[idx_n][1] & (~grat_mask))

  if np.any(protected_border):
    protected_border = (cv2.dilate(protected_border.astype(np.uint8), np.ones((3, 3), np.uint8)) > 0) & active_alpha

  #Return statement
  return {
    "catchall_stroke_mask": catchall_mask,
    "ensemble_dash_count": ensemble_dash_count,
    "exclude_mask": excl_mask,
    "graticule_mask": grat_mask,
    "named_stroke_items": named_items,
    "protected_border_mask": protected_border,
    "stroke_wall_raw": stroke_wall_raw,
  }


def _suppress_graticule_tracks(arg0_stroke_wall, arg1_caches, arg2_border_frame=None):
  """Detects full-plate straight & curved conic map-spanning graticule tracks via LSD+Hough+parabolic tracking while protecting crossing borders."""
  #Convert from parameters
  border_frame = arg2_border_frame
  caches = arg1_caches
  stroke_wall = arg0_stroke_wall > 0

  #Declare local instance variables.
  ch, cw = stroke_wall.shape[:2]
  grat_mask = np.zeros((ch, cw), dtype=bool)

  #Guard clauses
  if not np.any(stroke_wall) or min(ch, cw) < 120:
    #Return statement
    return grat_mask

  #Function body — Paper-invariant thin neutral/sepia candidate mask (catches slate & warm taupe graticules; protects saturated red/blue borders)
  dt_gr = cv2.distanceTransform(stroke_wall.astype(np.uint8), cv2.DIST_L2, 3)
  lab_cie = caches["lab_cie"]
  pix_chroma = np.hypot(lab_cie[:, :, 1], lab_cie[:, :, 2])
  bg_chroma = caches.get("bg_chroma")
  if bg_chroma is None:
    bg_chroma = np.zeros((ch, cw), dtype=np.float32)
  thin_neutral = (
    stroke_wall
    & (dt_gr <= 2.4)
    & (pix_chroma <= (bg_chroma + 14.0))
    & ((caches["gray"] < 215.0) | (caches["bg_lum_drop"] >= 4.0))
  )
  #Include full-plate LSD thin neutral ridges (spans across sea + margins seamlessly without losing outer ends!)
  try:
    lsd = cv2.createLineSegmentDetector(cv2.LSD_REFINE_STD)
    lsd_lines, _, _, _ = lsd.detect(caches["gray"])
    if lsd_lines is not None and len(lsd_lines) > 0:
      lsd_u8 = np.zeros((ch, cw), dtype=np.uint8)
      for ln in lsd_lines.reshape(-1, 4):
        lx1, ly1, lx2, ly2 = [float(v) for v in ln]
        if math.hypot(lx2 - lx1, ly2 - ly1) >= max(24.0, 0.03 * float(min(ch, cw))):
          cv2.line(lsd_u8, (int(round(lx1)), int(round(ly1))), (int(round(lx2)), int(round(ly2))), 1, 1)
      lsd_thin = (lsd_u8 > 0) & (pix_chroma <= (bg_chroma + 14.0)) & (caches.get("bg_lum_drop", np.zeros((ch, cw))) >= 3.5)
      thin_neutral = thin_neutral | lsd_thin
  except Exception:
    pass

  if border_frame is not None and np.any(border_frame):
    thin_neutral &= ~(cv2.dilate((border_frame > 0).astype(np.uint8), np.ones((5, 5), np.uint8)) > 0)
  if not np.any(thin_neutral):
    #Return statement
    return grat_mask

  #Pass 1: Exact H/V projection band detector for ruler-straight 1-2 px meridians & parallels across scanned plates
  st_dil3 = cv2.dilate(stroke_wall.astype(np.uint8), np.ones((3, 3), np.uint8)) > 0

  def _sample_track_de(arg0_ys, arg1_xs, arg2_ny, arg3_nx, arg4_pct=35):
    yp = np.clip(np.round(arg0_ys + 6.0 * arg2_ny).astype(np.int32), 0, ch - 1)
    xp = np.clip(np.round(arg1_xs + 6.0 * arg3_nx).astype(np.int32), 0, cw - 1)
    ym = np.clip(np.round(arg0_ys - 6.0 * arg2_ny).astype(np.int32), 0, ch - 1)
    xm = np.clip(np.round(arg1_xs - 6.0 * arg3_nx).astype(np.int32), 0, cw - 1)
    valid = (~st_dil3[yp, xp]) & (~st_dil3[ym, xm])
    if int(np.count_nonzero(valid)) < max(3, len(arg0_ys) // 3):
      valid = np.ones(len(arg0_ys), dtype=bool)
    des = np.sqrt(np.sum((lab_cie[yp[valid], xp[valid]] - lab_cie[ym[valid], xm[valid]]) ** 2, axis=1))
    return float(np.percentile(des, arg4_pct))

  tn_u8 = thin_neutral.astype(np.uint8)
  row_cov = np.mean(cv2.dilate(tn_u8, np.ones((3, 1), np.uint8)) > 0, axis=1)
  col_cov = np.mean(cv2.dilate(tn_u8, np.ones((1, 3), np.uint8)) > 0, axis=0)
  for ry_g in np.where(row_cov >= 0.30)[0]:
    if ry_g < 12 or ry_g >= (ch - 12):
      continue
    xs_r = np.where(np.any(thin_neutral[max(0, ry_g - 1):min(ch, ry_g + 2), :], axis=0))[0]
    if len(xs_r) >= max(40, int(0.30 * cw)) and _sample_track_de(np.full(len(xs_r), float(ry_g)), xs_r.astype(np.float64), 1.0, 0.0) < 11.5:
      grat_mask[max(0, ry_g - 2):min(ch, ry_g + 3), :] |= (thin_neutral[max(0, ry_g - 2):min(ch, ry_g + 3), :] & stroke_wall[max(0, ry_g - 2):min(ch, ry_g + 3), :])
  for cx_g in np.where(col_cov >= 0.30)[0]:
    if cx_g < 14 or cx_g >= (cw - 12):
      continue
    ys_c = np.where(np.any(thin_neutral[:, max(0, cx_g - 1):min(cw, cx_g + 2)], axis=1))[0]
    if len(ys_c) >= max(40, int(0.30 * ch)) and _sample_track_de(ys_c.astype(np.float64), np.full(len(ys_c), float(cx_g)), 0.0, 1.0) < 11.5:
      grat_mask[:, max(0, cx_g - 2):min(cw, cx_g + 3)] |= (thin_neutral[:, max(0, cx_g - 2):min(cw, cx_g + 3)] & stroke_wall[:, max(0, cx_g - 2):min(cw, cx_g + 3)])

  #Pass 2: Smooth-chain global LSD + Hough conic quadratic polynomial tracker (tilted +/-20 deg conic parallels & meridians)
  min_seg = max(20, int(round(0.024 * float(min(ch, cw)))))
  h_thr = max(16, int(round(0.018 * float(min(ch, cw)))))
  cand_segs = []
  lines_p = cv2.HoughLinesP(tn_u8 * 255, 1.0, math.pi / 360.0, threshold=h_thr, minLineLength=min_seg, maxLineGap=26)
  if lines_p is not None and lines_p.size >= 4:
    cand_segs.extend(lines_p.reshape(-1, 4).tolist())
  if "lsd_lines" in locals() and lsd_lines is not None and len(lsd_lines) > 0:
    for ln in lsd_lines.reshape(-1, 4):
      lx1, ly1, lx2, ly2 = [float(v) for v in ln]
      if math.hypot(lx2 - lx1, ly2 - ly1) >= float(min_seg):
        cand_segs.append([lx1, ly1, lx2, ly2])

  if cand_segs:
    segs_h, segs_v = [], []
    for seg in cand_segs:
      x1, y1, x2, y2 = [float(v) for v in seg]
      seg_l = math.hypot(x2 - x1, y2 - y1)
      if seg_l < float(min_seg):
        continue
      ang_deg = math.degrees(math.atan2(y2 - y1, x2 - x1))
      if ang_deg > 90.0:
        ang_deg -= 180.0
      elif ang_deg < -90.0:
        ang_deg += 180.0
      is_h = abs(ang_deg) <= 18.0
      is_v = abs(ang_deg) >= 72.0
      if not (is_h or is_v):
        continue
      ny_s, nx_s = -(x2 - x1) / seg_l, (y2 - y1) / seg_l
      ns = max(9, min(36, int(round(seg_l / 6.0))))
      ys_s = np.linspace(y1, y2, ns)
      xs_s = np.linspace(x1, x2, ns)
      #Verify segment actually sits on neutral/dark stroke pixels (not bright sea/highlight) & has uniform fill across >=35% of length
      iy_s = np.clip(np.round(ys_s).astype(np.int32), 0, ch - 1)
      ix_s = np.clip(np.round(xs_s).astype(np.int32), 0, cw - 1)
      if float(np.mean(tn_u8[iy_s, ix_s] > 0)) < 0.25 and float(np.mean(st_dil3[iy_s, ix_s])) < 0.35:
        continue
      p35_de = _sample_track_de(ys_s, xs_s, ny_s, nx_s, arg4_pct=35)
      if p35_de >= 12.5:
        continue
      if is_h:
        if x1 > x2:
          x1, y1, x2, y2 = x2, y2, x1, y1
        ym_h = 0.5 * (y1 + y2)
        if ym_h < 12.0 or ym_h >= float(ch - 12):
          continue
        ang_h = math.degrees(math.atan2(y2 - y1, x2 - x1))
        segs_h.append((x1, y1, x2, y2, ang_h, seg_l, p35_de))
      else:
        if y1 > y2:
          x1, y1, x2, y2 = x2, y2, x1, y1
        xm_v = 0.5 * (x1 + x2)
        if xm_v < 14.0 or xm_v >= float(cw - 12):
          continue
        ang_v = math.degrees(math.atan2(x2 - x1, y2 - y1))
        segs_v.append((x1, y1, x2, y2, ang_v, seg_l, p35_de))

    ribbon_u8 = np.zeros((ch, cw), dtype=np.uint8)
    for is_hor, seg_list in ((True, segs_h), (False, segs_v)):
      n_sg = len(seg_list)
      if n_sg == 0:
        continue
      dim = float(cw if is_hor else ch)
      max_gap = max(160.0, 0.28 * dim)
      parent_s = list(range(n_sg))

      def _fnd(arg0_u):
        r_u = arg0_u
        while parent_s[r_u] != r_u:
          parent_s[r_u] = parent_s[parent_s[r_u]]
          r_u = parent_s[r_u]
        return r_u

      for ia in range(n_sg):
        ax1, ay1, ax2, ay2, aang, alen, _ = seg_list[ia]
        adx, ady = (ax2 - ax1) / alen, (ay2 - ay1) / alen
        for ib in range(ia + 1, n_sg):
          bx1, by1, bx2, by2, bang, blen, _ = seg_list[ib]
          if abs(aang - bang) > 10.5:
            continue
          gap_l = max(0.0, bx1 - ax2, ax1 - bx2) if is_hor else max(0.0, by1 - ay2, ay1 - by2)
          if gap_l > max_gap:
            continue
          if (ax1 <= bx1) if is_hor else (ay1 <= by1):
            px_b, py_b = bx1, by1
            px_a, py_a = ax2, ay2
          else:
            px_b, py_b = bx2, by2
            px_a, py_a = ax1, ay1
          bdx, bdy = (bx2 - bx1) / blen, (by2 - by1) / blen
          perp_ab = abs((px_b - ax1) * ady - (py_b - ay1) * adx)
          perp_ba = abs((px_a - bx1) * bdy - (py_a - by1) * bdx)
          tol_p = max(6.5, 0.06 * gap_l + 3.5)
          if max(perp_ab, perp_ba) <= tol_p:
            ra, rb = _fnd(ia), _fnd(ib)
            if ra != rb:
              parent_s[rb] = ra

      groups = {}
      for idx_s in range(n_sg):
        groups.setdefault(_fnd(idx_s), []).append(seg_list[idx_s])

      for grp in groups.values():
        cov_1d = np.zeros(int(dim), dtype=bool)
        w_de, w_tot = 0.0, 0.0
        c_min, c_max = 1e9, -1e9
        pts_chain = []
        for gx1, gy1, gx2, gy2, _, glen, gde in grp:
          lo_c = max(0, int(math.floor(gx1 if is_hor else gy1)))
          hi_c = min(int(dim), int(math.ceil(gx2 if is_hor else gy2)) + 1)
          cov_1d[lo_c:hi_c] = True
          c_min = min(c_min, float(lo_c))
          c_max = max(c_max, float(hi_c))
          w_de += gde * glen
          w_tot += glen
          pts_chain.append((gx1, gy1))
          pts_chain.append((gx2, gy2))
        span_frac = max(0.0, c_max - c_min) / max(1.0, dim)
        ink_frac = float(np.count_nonzero(cov_1d)) / max(1.0, dim)
        mean_de = w_de / max(1.0, w_tot)
        is_grat = (span_frac >= 0.34 and ink_frac >= 0.14 and mean_de < 11.5) or (span_frac >= 0.45 and ink_frac >= 0.18 and mean_de < 13.0)
        if not is_grat:
          continue
        pts_chain.sort(key=lambda p: p[0] if is_hor else p[1])
        u_arr = np.array([p[0] if is_hor else p[1] for p in pts_chain], dtype=np.float64)
        v_arr = np.array([p[1] if is_hor else p[0] for p in pts_chain], dtype=np.float64)
        deg_fit = 2 if (len(grp) >= 2 and (u_arr[-1] - u_arr[0]) >= 0.38 * dim) else 1
        try:
          coef = np.polyfit(u_arr, v_arr, deg_fit)
          pred = np.polyval(coef, u_arr)
          if float(np.max(np.abs(pred - v_arr))) <= 4.5:
            u0_e = max(0.0, u_arr[0] - 28.0)
            u1_e = min(dim - 1.0, u_arr[-1] + 28.0)
            us_s = np.linspace(u0_e, u1_e, max(16, int(round((u1_e - u0_e) / 8.0))))
            vs_s = np.polyval(coef, us_s)
            if is_hor:
              poly_r = np.stack([np.clip(np.round(us_s), 0, cw - 1), np.clip(np.round(vs_s), 0, ch - 1)], axis=1).astype(np.int32)
            else:
              poly_r = np.stack([np.clip(np.round(vs_s), 0, cw - 1), np.clip(np.round(us_s), 0, ch - 1)], axis=1).astype(np.int32)
            cv2.polylines(ribbon_u8, [poly_r], False, 1, 5)
            continue
        except Exception:
          pass
        for gx1, gy1, gx2, gy2, _, _, _ in grp:
          cv2.line(ribbon_u8, (int(round(gx1)), int(round(gy1))), (int(round(gx2)), int(round(gy2))), 1, 5)
    if np.any(ribbon_u8 > 0):
      grat_mask |= (ribbon_u8 > 0) & (thin_neutral | st_dil3) & stroke_wall

  #Protect genuine crossing borders (`stroke_wall & ~grat_mask`) right at graticule intersections with tight 3x3 cross
  if np.any(grat_mask):
    non_grat = stroke_wall & (~grat_mask)
    if np.any(non_grat):
      cross_bridge = (cv2.morphologyEx(non_grat.astype(np.uint8), cv2.MORPH_CLOSE, np.ones((3, 3), np.uint8)) > 0) & grat_mask
      grat_mask &= (~cross_bridge)

  #Return statement
  return grat_mask


def _filter_collinear_dashes(arg0_cls, arg1_mask, arg2_dash_gap):
  """Keeps `dash_bar` CCs with >= 1 collinear dash/solid neighbour so dashed borders are protected from OCR."""
  bars = arg0_cls.get("dash_bars") or []
  lbl = arg0_cls.get("lbl")
  solid_mask = arg0_cls.get("solid_mask")
  if not bars or lbl is None:
    return np.zeros(arg1_mask.shape[:2], dtype=bool)
  search_r = max(28.0, float(arg2_dash_gap) * 2.2)
  pts = np.array([(b["cy"], b["cx"]) for b in bars], dtype=np.float64)
  tree = cKDTree(pts)
  ch, cw = arg1_mask.shape[:2]
  cos_col = math.cos(math.radians(38.0))
  cos_par = math.cos(math.radians(42.0))
  cos_corner = math.cos(math.radians(52.0))
  keep_cids = set()
  for i, bi in enumerate(bars):
    hits_n, min_hit_d = 0, 1e9
    is_thin_vert = bool(abs(bi["ty"]) > 0.88 and bi["width"] <= 4.8)
    for j in tree.query_ball_point((bi["cy"], bi["cx"]), r=search_r):
      if i == j:
        continue
      bj = bars[j]
      dy, dx = bj["cy"] - bi["cy"], bj["cx"] - bi["cx"]
      d = math.hypot(dy, dx)
      pair_max_d = min(search_r, max(24.0, 2.8 * max(bi.get("r_len", 12.0), bj.get("r_len", 12.0))))
      if d < 3.0 or d > pair_max_d:
        continue
      w_rat = max(bi["width"], bj["width"]) / max(1.0, min(bi["width"], bj["width"]))
      if w_rat > 1.85:
        continue
      vy, vx = dy / d, dx / d
      align_i = abs(bi["ty"] * vy + bi["tx"] * vx)
      align_j = abs(bj["ty"] * vy + bj["tx"] * vx)
      par_ij = abs(bi["ty"] * bj["ty"] + bi["tx"] * bj["tx"])
      perp_i = abs(bi["ty"] * dx - bi["tx"] * dy)
      perp_j = abs(bj["ty"] * dx - bj["tx"] * dy)
      if max(perp_i, perp_j) > max(10.0, 0.30 * d):
        continue
      if (align_i >= cos_col and align_j >= cos_col and par_ij >= cos_par) or (w_rat <= 1.65 and d <= float(arg2_dash_gap) and min(align_i, align_j) >= cos_corner and par_ij >= 0.50):
        hits_n += 1
        if d < min_hit_d:
          min_hit_d = d
    hit = bool(hits_n >= 2 or (hits_n == 1 and (not is_thin_vert or min_hit_d <= max(18.0, 1.8 * bi.get("r_len", 12.0)))))
    if not hit and solid_mask is not None and np.any(solid_mask):
      #Check if dash sits just ahead of a solid line tip along its own axis
      for sgn in (-1.0, 1.0):
        for step in range(4, int(max(18, arg2_dash_gap)) + 1, 3):
          py = int(round(bi["cy"] + sgn * bi["ty"] * step))
          px = int(round(bi["cx"] + sgn * bi["tx"] * step))
          if 0 <= py < ch and 0 <= px < cw and solid_mask[py, px]:
            hit = True
            break
        if hit:
          break
    if hit:
      keep_cids.add(bi["cid"])
  if not keep_cids:
    return np.zeros(arg1_mask.shape[:2], dtype=bool)
  lut = np.zeros(int(np.max(lbl)) + 1, dtype=bool)
  for cid in keep_cids:
    lut[cid] = True
  return lut[lbl]


def _shield_thick_opened_dashes(arg0_mask, arg1_caches, arg2_ens_cfg, arg3_max_cc_area, arg4_dash_gap, arg5_rule_cfg=None):
  """Detaches thick collinear dashes (>=6 px, all angles) from touching thin text glyphs so OCR preserves the dashes."""
  k7 = cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (7, 7))
  opened = cv2.morphologyEx(arg0_mask.astype(np.uint8), cv2.MORPH_OPEN, k7) > 0
  if not np.any(opened):
    return np.zeros(arg0_mask.shape[:2], dtype=bool)
  cls_o = _classify_line_and_dash_components(opened, arg1_caches, arg2_ens_cfg, arg3_max_cc_area, arg4_rule_cfg=arg5_rule_cfg)
  return _filter_collinear_dashes(cls_o, opened, arg4_dash_gap)


