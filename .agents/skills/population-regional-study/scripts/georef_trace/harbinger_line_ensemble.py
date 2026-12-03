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
import harbinger_curve_steering as hcs  # noqa: E402
import trace_segmentation_core as tsc  # noqa: E402

_draw_bridge_stop_on_hit = hcs._draw_bridge_stop_on_hit
_draw_hermite_bridge = hcs._draw_hermite_bridge
_pca_axis_and_extremes = hcs._pca_axis_and_extremes
_walk_skeleton_tail = hcs._walk_skeleton_tail
point_to_repair_close_edges = hcs.point_to_repair_close_edges


def _classify_line_and_dash_components(arg0_cand_mask, arg1_caches, arg2_ens_cfg, arg3_max_total_area, arg4_rule_cfg=None):
  """Classifies candidate strokes into `solid_line`, `dash_bar`, `dot_bead` honouring rule style & width bounds."""
  #Convert from parameters
  cand_mask = arg0_cand_mask > 0
  caches = arg1_caches
  ens_cfg = arg2_ens_cfg or {}
  max_area = max(50, int(arg3_max_total_area))
  rule_cfg = arg4_rule_cfg or {}

  #Declare local instance variables.
  ch, cw = cand_mask.shape[:2]
  dash_bars = []
  keep_mask = np.zeros((ch, cw), dtype=bool)
  w_rng = rule_cfg.get("width_px_range")
  has_w_rng = isinstance(w_rng, (list, tuple)) and len(w_rng) >= 2
  min_w = float(w_rng[0]) if has_w_rng else 1.0
  max_w = float(w_rng[1]) if has_w_rng else float(ens_cfg.get("max_width_px", 15.0))
  min_sol = float(ens_cfg.get("min_dash_solidity", 0.52))
  solid_mask = np.zeros((ch, cw), dtype=bool)

  #Guard clauses
  if not np.any(cand_mask):
    #Return statement
    return {"dash_bars": dash_bars, "dot_mask": np.zeros((ch, cw), dtype=bool), "keep_mask": keep_mask, "solid_mask": solid_mask}

  #Function body
  gray = caches["gray"]
  grad_g = cv2.morphologyEx(gray, cv2.MORPH_GRADIENT, np.ones((3, 3), np.uint8)).astype(np.float32)
  nl, lbl, st, cents = cv2.connectedComponentsWithStats(cand_mask.astype(np.uint8), connectivity=8)
  dot_ids = np.zeros(nl, dtype=bool)
  keep_ids = np.zeros(nl, dtype=bool)
  solid_ids = np.zeros(nl, dtype=bool)

  for cid in range(1, nl):
    area = int(st[cid, cv2.CC_STAT_AREA])
    if area < 2 or area > max_area:
      continue
    x, y, bw, bh = int(st[cid, 0]), int(st[cid, 1]), int(st[cid, 2]), int(st[cid, 3])
    span = math.hypot(float(bw), float(bh))
    sub_m = lbl[y:y + bh, x:x + bw] == cid
    dt = cv2.distanceTransform(np.pad(sub_m.astype(np.uint8), 1), cv2.DIST_L2, 3)[1:-1, 1:-1]
    width_px = 2.0 * float(np.max(dt)) if np.any(sub_m) else 1.0
    m_grad = float(np.percentile(grad_g[y:y + bh, x:x + bw][sub_m], 80))

    if min_w > 1.2 and width_px < (0.85 * min_w):
      continue
    if has_w_rng and width_px > max_w:
      continue
    if width_px > max_w and (m_grad < 28.0 or span < (width_px * 2.5)):
      continue
    if width_px > (max_w * 1.40):
      continue

    if span >= 34.0 and width_px <= max_w:
      if m_grad < 18.0:
        continue
      keep_ids[cid] = True
      sk_s = skeletonize(sub_m)
      sk_len = int(np.count_nonzero(sk_s))
      nb_s = cv2.filter2D(sk_s.astype(np.uint8), -1, np.array([[1, 1, 1], [1, 0, 1], [1, 1, 1]], dtype=np.uint8), borderType=cv2.BORDER_CONSTANT)
      n_ep_s = int(np.count_nonzero(sk_s & (nb_s == 1)))
      n_br_s = int(np.count_nonzero(sk_s & (nb_s >= 3)))
      if span >= 64.0 and sk_len >= 56 and n_ep_s <= max(4, sk_len // 28) and n_br_s <= max(3, sk_len // 25):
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
      if (span >= 4.0 and m_grad >= 22.0) or float(np.max(caches["chroma_dev"][y:y + bh, x:x + bw][sub_m])) >= 20.0:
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
    if (not has_big_hole) and r_len >= 5.5 and width_px <= max_w and (rot_aspect >= 1.38 or r_len >= 12.0) and sol >= max(0.58, min_sol) and rect_fill >= 0.44 and m_grad >= 16.0:
      keep_ids[cid] = True
      is_circ_dot = False
      if rot_aspect < 1.38:
        cnts_c, _ = cv2.findContours(sub_m.astype(np.uint8), cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_NONE)
        per_c = float(cv2.arcLength(cnts_c[0], True)) if cnts_c else 0.0
        circ_c = (4.0 * math.pi * float(area)) / max(1e-3, per_c * per_c)
        is_circ_dot = circ_c >= 0.78
      is_dash_bar = (not has_glyph_hole) and (not is_circ_dot) and sol >= 0.76 and rect_fill >= 0.56 and (rot_aspect >= 1.38 or (r_len >= 14.0 and rot_aspect >= 1.22 and sol >= 0.80 and rect_fill >= 0.64))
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
    elif area >= 6 and m_grad >= 20.0 and width_px <= max_w:
      keep_ids[cid] = True

  keep_mask = keep_ids[lbl]
  solid_mask = solid_ids[lbl]

  #Return statement
  return {"dash_bars": dash_bars, "dot_mask": dot_ids[lbl], "keep_mask": keep_mask, "lbl": lbl, "solid_mask": solid_mask}


def _extract_ensemble_candidates(arg0_caches, arg1_active_alpha, arg2_gate_mask, arg3_stroke_cfg, arg4_ens_cfg):
  """Combines multi-scale blackhat, Hessian dark-ridge, relative lum drop, and Lab chroma deviation."""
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
  drop_min = float(ens_cfg.get("min_bg_lum_drop", 13.0))
  lab_d_min = float(ens_cfg.get("min_bg_lab_dist", 12.0))
  min_bg_ab = float(ens_cfg.get("min_bg_ab_dist", 12.0))
  min_rel_drop = float(ens_cfg.get("min_rel_lum_drop", 0.14))
  ridge_min = float(ens_cfg.get("min_ridge_norm", 0.12))

  #Guard clauses
  if not np.any(gate_mask):
    #Return statement
    return np.zeros(caches["gray"].shape[:2], dtype=bool)

  #Function body
  bh_ms = caches["blackhat_ms"]
  bg_ab = caches.get("bg_ab_dist", caches["chroma_dev"])
  bg_drop = caches["bg_lum_drop"]
  bg_lab = caches["bg_lab_dist"]
  cdev = caches["chroma_dev"]
  rel_drop = caches.get("rel_lum_drop", np.zeros_like(bg_drop))
  ridge = caches["ridge_resp"]

  not_bg_halo = caches["lab_cie"][:, :, 0] <= (caches.get("bg_l_cie", caches["lab_cie"][:, :, 0]) + 5.0)
  cue_bh = (bh_ms >= bh_min) & ((bg_drop >= max(7.0, drop_min * 0.55)) | (rel_drop >= min_rel_drop)) & (caches["gray"] < 222)
  cue_ridge = (ridge >= ridge_min) & ((bg_drop >= max(6.0, drop_min * 0.45)) | (rel_drop >= (min_rel_drop * 0.85))) & (caches["gray"] < 224)
  cue_col = not_bg_halo & ((cdev >= chr_min) | ((bg_lab >= lab_d_min) & (bg_drop >= max(5.0, drop_min * 0.40))) | ((bg_ab >= min_bg_ab) & (bg_lab >= 9.0)))
  votes = cue_bh.astype(np.uint8) + cue_ridge.astype(np.uint8) + cue_col.astype(np.uint8)

  strong_single = (
    ((bh_ms >= (bh_min + 10.0)) & (bg_drop >= drop_min) & (caches["gray"] < 214))
    | ((rel_drop >= (min_rel_drop + 0.08)) & (bh_ms >= bh_min) & (caches["gray"] < 208))
    | (not_bg_halo & (cdev >= (chr_min + 7.0)) & (bg_lab >= (lab_d_min * 0.78)))
    | (not_bg_halo & (bg_ab >= (min_bg_ab + 7.0)) & (cdev >= chr_min))
    | ((ridge >= max(0.28, ridge_min + 0.12)) & ((bg_drop >= drop_min) | (rel_drop >= (min_rel_drop + 0.04))))
  )

  #Return statement
  return ((votes >= 2) | strong_single) & gate_mask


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
          m_i = (cls_r["solid_mask"] | cls_r["keep_mask"]) & use_alp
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
      ensemble_dash_count += len(cls_ca["dash_bars"])
      protected_border |= cls_ca["solid_mask"] | col_ca | _shield_thick_opened_dashes(raw_ens, caches, ens_cfg, int(total_area * 0.04), dash_gap)
    else:
      bh_min = float(ca.get("blackhat_min", stroke_cfg.get("dash_blackhat_min", 14.0)))
      chr_min = float(ca.get("chroma_dev_min", stroke_cfg.get("dash_chroma_min", 17.0)))
      dark_cand = (caches["blackhat"] >= bh_min) & (caches["gray"] < 215)
      chr_cand = caches["chroma_dev"] >= chr_min
      catchall_mask = (dark_cand | chr_cand) & gate_mask
    stroke_wall_raw |= catchall_mask

  if np.any(protected_border):
    protected_border = (cv2.dilate(protected_border.astype(np.uint8), np.ones((3, 3), np.uint8)) > 0) & active_alpha

  #Return statement
  return {
    "catchall_stroke_mask": catchall_mask,
    "ensemble_dash_count": ensemble_dash_count,
    "exclude_mask": excl_mask,
    "named_stroke_items": named_items,
    "protected_border_mask": protected_border,
    "stroke_wall_raw": stroke_wall_raw,
  }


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


