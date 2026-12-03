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
import trace_segmentation_core as tsc  # noqa: E402


def _walk_skeleton_tail(arg0_sk, arg1_y, arg2_x, arg3_max_steps, arg4_nb_map=None):
  """Walks up to `arg3_max_steps` pixels along skeleton `arg0_sk` from `(arg1_y, arg2_x)`, stopping at branches."""
  sh, sw = arg0_sk.shape[:2]
  cy, cx, py, px = int(arg1_y), int(arg2_x), -1, -1
  pts = [(cy, cx)]
  for _ in range(int(arg3_max_steps)):
    moved = False
    for dy in (-1, 0, 1):
      for dx in (-1, 0, 1):
        if dy == 0 and dx == 0:
          continue
        ny, nx = cy + dy, cx + dx
        if 0 <= ny < sh and 0 <= nx < sw and arg0_sk[ny, nx] and (ny, nx) != (py, px):
          py, px, cy, cx = cy, cx, ny, nx
          pts.append((cy, cx))
          if arg4_nb_map is not None and arg4_nb_map[cy, cx] >= 3 and (cy, cx) != (int(arg1_y), int(arg2_x)):
            return cy, cx, pts
          moved = True
          break
      if moved:
        break
    if not moved:
      break
  return cy, cx, pts


def _pca_axis_and_extremes(arg0_sub_mask):
  """Computes principal axis `(ty, tx)` and exact extreme points `((y0, x0), (y1, x1))` of a compact component."""
  ys_l, xs_l = np.where(arg0_sub_mask)
  if len(ys_l) < 2:
    return 0.0, 1.0, (float(ys_l[0]), float(xs_l[0])), (float(ys_l[0]), float(xs_l[0]))
  pts = np.column_stack((ys_l, xs_l)).astype(np.float64)
  ctr = pts.mean(axis=0)
  cov = np.cov((pts - ctr).T)
  eigvals, eigvecs = np.linalg.eigh(cov)
  axis = eigvecs[:, int(np.argmax(eigvals))]
  proj = (pts - ctr) @ axis
  p_lo = pts[int(np.argmin(proj))]
  p_hi = pts[int(np.argmax(proj))]
  return float(axis[0]), float(axis[1]), (float(p_lo[0]), float(p_lo[1])), (float(p_hi[0]), float(p_hi[1]))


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
      if sk_len >= 28 and n_ep_s <= max(4, sk_len // 28) and n_br_s <= max(3, sk_len // 25):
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
      is_dash_bar = (not has_glyph_hole) and sol >= 0.76 and rect_fill >= 0.56 and (rot_aspect >= 1.38 or (r_len >= 12.0 and sol >= 0.80 and rect_fill >= 0.64))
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
    hit = False
    for j in tree.query_ball_point((bi["cy"], bi["cx"]), r=search_r):
      if i == j:
        continue
      bj = bars[j]
      dy, dx = bj["cy"] - bi["cy"], bj["cx"] - bi["cx"]
      d = math.hypot(dy, dx)
      if d < 3.0:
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
        hit = True
        break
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
  """Detaches thick collinear dashes (>=5 px) from touching thin text glyphs so OCR preserves the dashes."""
  k5 = np.ones((5, 5), dtype=np.uint8)
  opened = cv2.morphologyEx(arg0_mask.astype(np.uint8), cv2.MORPH_OPEN, k5) > 0
  if not np.any(opened):
    return np.zeros(arg0_mask.shape[:2], dtype=bool)
  cls_o = _classify_line_and_dash_components(opened, arg1_caches, arg2_ens_cfg, arg3_max_cc_area, arg4_rule_cfg=arg5_rule_cfg)
  return _filter_collinear_dashes(cls_o, opened, arg4_dash_gap)


def _draw_bridge_stop_on_hit(arg0_u8, arg1_stop_mask, arg2_p0, arg3_p1, arg4_skip_ends=3):
  """Draws a 1-px bridge continuing through raw lines and stopping only on `arg1_stop_mask` (bridges/coast/frame)."""
  ch, cw = arg0_u8.shape[:2]
  y0, x0 = float(arg2_p0[0]), float(arg2_p0[1])
  y1, x1 = float(arg3_p1[0]), float(arg3_p1[1])
  steps = max(1, int(math.ceil(math.hypot(y1 - y0, x1 - x0))))
  prev = (int(np.clip(round(x0), 0, cw - 1)), int(np.clip(round(y0), 0, ch - 1)))
  for k in range(1, steps + 1):
    frac = float(k) / float(steps)
    px = int(np.clip(round(x0 + (x1 - x0) * frac), 0, cw - 1))
    py = int(np.clip(round(y0 + (y1 - y0) * frac), 0, ch - 1))
    cv2.line(arg0_u8, prev, (px, py), 1, 1)
    prev = (px, py)
    if arg1_stop_mask is not None and k > arg4_skip_ends and (steps - k) > arg4_skip_ends and arg1_stop_mask[py, px]:
      return True
  return False


def _draw_hermite_bridge(arg0_u8, arg1_p0, arg2_t0, arg3_p1, arg4_t1, arg5_use_spline=True, arg6_stop_mask=None):
  """Draws a 1-px cubic Hermite spline or chord stopping only on `arg6_stop_mask` (never on raw lines)."""
  y0, x0 = float(arg1_p0[0]), float(arg1_p0[1])
  y1, x1 = float(arg3_p1[0]), float(arg3_p1[1])
  d = math.hypot(y1 - y0, x1 - x0)
  if (not arg5_use_spline) or d < 8.0:
    _draw_bridge_stop_on_hit(arg0_u8, arg6_stop_mask, (y0, x0), (y1, x1), 3)
    return
  ty0, tx0 = float(arg2_t0[0]), float(arg2_t0[1])
  ty1, tx1 = float(arg4_t1[0]), float(arg4_t1[1])
  scale_t = 0.36 * d
  m0y, m0x = ty0 * scale_t, tx0 * scale_t
  m1y, m1x = (-ty1) * scale_t, (-tx1) * scale_t
  n_seg = max(4, min(14, int(math.ceil(d / 4.0))))
  ts = np.linspace(0.0, 1.0, n_seg + 1)
  prev_pt = (y0, x0)
  for idx_t in range(1, len(ts)):
    t = ts[idx_t]
    t2, t3 = t * t, t * t * t
    cur_pt = (
      (2.0 * t3 - 3.0 * t2 + 1.0) * y0 + (t3 - 2.0 * t2 + t) * m0y + (-2.0 * t3 + 3.0 * t2) * y1 + (t3 - t2) * m1y,
      (2.0 * t3 - 3.0 * t2 + 1.0) * x0 + (t3 - 2.0 * t2 + t) * m0x + (-2.0 * t3 + 3.0 * t2) * x1 + (t3 - t2) * m1x,
    )
    skip_e = 3 if (idx_t == 1 or idx_t == len(ts) - 1) else 0
    if _draw_bridge_stop_on_hit(arg0_u8, arg6_stop_mask, prev_pt, cur_pt, skip_e):
      return
    prev_pt = cur_pt


def point_to_repair_close_edges(arg0_cand_mask, arg1_hard_barriers, arg2_active_alpha, arg3_bridge_zone, arg4_caches, arg5_rule_cfg, arg6_dotted_cfg, arg7_bbox_lonlat=None, arg8_border_frame=None, arg9_existing_bridges=None):
  """Point-to-repair closure: Elastica splines + infinite green bridges continuing through raw lines and stopping only on bridges/coast/border frame."""
  #Convert from parameters
  active_alpha = arg2_active_alpha > 0
  bbox_lonlat = arg7_bbox_lonlat
  border_frame_in = arg8_border_frame
  bridge_zone = (arg3_bridge_zone > 0) & active_alpha
  caches = arg4_caches
  cand_mask = (arg0_cand_mask > 0) & active_alpha
  dotted_cfg = arg6_dotted_cfg or {}
  existing_br_in = arg9_existing_bridges
  hard_barriers = (arg1_hard_barriers > 0) & active_alpha
  rule_cfg = arg5_rule_cfg or {}

  #Declare local instance variables.
  ch, cw = cand_mask.shape[:2]
  total_area = ch * cw
  bridge_u8 = np.zeros((ch, cw), dtype=np.uint8)
  stats = {"dot_nodes": 0, "ep_nodes": 0, "rejected_short_chains": 0, "rays_sealed": 0, "spurs_pruned": 0, "vlm_repairs": 0}

  #Guard clauses
  close_en = bool(rule_cfg.get("close_dotted_edges", dotted_cfg.get("enabled", True)))
  if not close_en or not np.any(cand_mask):
    #Return statement
    return (cand_mask | hard_barriers) & active_alpha, bridge_u8 > 0, stats

  #Function body
  close_k = int(rule_cfg.get("close_kernel_px", 0))
  if close_k >= 3:
    cand_mask = (cv2.morphologyEx(cand_mask.astype(np.uint8), cv2.MORPH_CLOSE, cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (close_k | 1, close_k | 1))) > 0) & active_alpha

  gap_ov = rule_cfg.get("gap_max_px")
  dash_gap = max(5, int(gap_ov if gap_ov is not None else rule_cfg.get("dash_gap_max_px", dotted_cfg.get("dash_gap_max_px", 26))))
  dot_gap = max(5, int(gap_ov if gap_ov is not None else rule_cfg.get("dot_gap_max_px", dotted_cfg.get("dot_gap_max_px", 22))))
  txt_gap = max(dash_gap, int(rule_cfg.get("text_bridge_max_px", dotted_cfg.get("text_bridge_max_px", 64))))
  t_junc_gap = max(dash_gap, int(rule_cfg.get("t_junction_max_px", dotted_cfg.get("t_junction_max_px", 36))))
  max_turn = float(rule_cfg.get("max_turn_deg", dotted_cfg.get("max_turn_deg", 44.0)))
  cos_turn = math.cos(math.radians(max_turn))
  cos_opp = math.cos(math.radians(min(72.0, max_turn + 20.0)))
  cos_dot = math.cos(math.radians(48.0))
  cos_col = math.cos(math.radians(24.0))
  cos_col_opp = math.cos(math.radians(30.0))
  lab_tol = float(rule_cfg.get("lab_tol_dotted", dotted_cfg.get("lab_tol", 28.0)))
  allow_contrast = bool(rule_cfg.get("allow_contrast_match", dotted_cfg.get("allow_contrast_match", True)))
  use_spline = bool(dotted_cfg.get("spline_bridges", True))
  min_chain_dots = max(2, int(rule_cfg.get("min_chain_dots", dotted_cfg.get("min_chain_dots", 3))))
  max_cv = float(rule_cfg.get("max_spacing_cv", dotted_cfg.get("max_spacing_cv", 0.48)))
  min_cc_a = 1 if bool(rule_cfg.get("allow_1px_dots", False)) else 2
  style_mode = str(rule_cfg.get("style", "auto")).strip().lower()

  lab_cie = caches["lab_cie"]
  bg_drop = caches.get("bg_lum_drop", np.zeros((ch, cw), dtype=np.float32))
  nl, lbl, st, cents = cv2.connectedComponentsWithStats(cand_mask.astype(np.uint8), connectivity=8)
  k_nb = np.array([[1, 1, 1], [1, 0, 1], [1, 1, 1]], dtype=np.uint8)
  dot_nodes = []
  ep_nodes = []
  valid_u8 = np.zeros((ch, cw), dtype=np.uint8)

  def _crosses_bridge(arg0_p0, arg1_p1):
    y0, x0 = float(arg0_p0[0]), float(arg0_p0[1])
    y1, x1 = float(arg1_p1[0]), float(arg1_p1[1])
    n_s = max(4, int(math.ceil(math.hypot(y1 - y0, x1 - x0))) + 1)
    ys = np.clip(np.round(np.linspace(y0, y1, n_s)).astype(np.int32), 0, ch - 1)
    xs = np.clip(np.round(np.linspace(x0, x1, n_s)).astype(np.int32), 0, cw - 1)
    hits = bridge_zone[ys, xs]
    return bool(int(np.count_nonzero(hits)) >= 3 and float(np.mean(hits)) >= 0.18)

  def _compatible(arg0_lab0, arg1_drop0, arg2_lab1, arg3_drop1, arg4_mult=1.15, arg5_use_contrast=False):
    if float(np.linalg.norm(arg0_lab0 - arg2_lab1)) <= (lab_tol * arg4_mult):
      return True
    if arg5_use_contrast and allow_contrast and arg1_drop0 >= 22.0 and arg3_drop1 >= 22.0:
      return abs(arg1_drop0 - arg3_drop1) <= 22.0
    return False

  for cid in range(1, nl):
    area = int(st[cid, cv2.CC_STAT_AREA])
    if area < min_cc_a or area > int(total_area * 0.05):
      continue
    x, y, bw, bh = int(st[cid, 0]), int(st[cid, 1]), int(st[cid, 2]), int(st[cid, 3])
    sub_m = lbl[y:y + bh, x:x + bw] == cid
    med_lab = np.median(lab_cie[y:y + bh, x:x + bw][sub_m], axis=0)
    med_drop = float(np.median(bg_drop[y:y + bh, x:x + bw][sub_m]))
    dt = cv2.distanceTransform(np.pad(sub_m.astype(np.uint8), 1), cv2.DIST_L2, 3)[1:-1, 1:-1]
    width_px = max(1.0, 2.0 * float(np.max(dt)))
    valid_u8[y:y + bh, x:x + bw][sub_m] = 1
    span = math.hypot(float(bw), float(bh))
    aspect = float(max(bw, bh)) / float(max(1, min(bw, bh)))
    ys_p, xs_p = np.where(sub_m)
    (_, _), (rw_p, rh_p), _ = cv2.minAreaRect(np.column_stack((xs_p, ys_p)).astype(np.float32))
    r_len_p = max(float(rw_p), float(rh_p), 1.0)
    rot_asp_p = r_len_p / max(1.0, min(float(rw_p), float(rh_p)))

    if style_mode != "solid" and area <= 350 and r_len_p <= 24.0 and rot_asp_p < 1.38:
      dot_nodes.append((float(cents[cid][1]), float(cents[cid][0]), cid, med_lab, med_drop, width_px))
      continue

    if r_len_p <= 48.0 and rot_asp_p >= 1.38:
      ay, ax, p_lo, p_hi = _pca_axis_and_extremes(sub_m)
      ep_nodes.append((float(y + p_lo[0]), float(x + p_lo[1]), -ay, -ax, cid, med_lab, med_drop, width_px, True))
      ep_nodes.append((float(y + p_hi[0]), float(x + p_hi[1]), ay, ax, cid, med_lab, med_drop, width_px, True))
      continue

    sk_sub = skeletonize(sub_m)
    nb_cnt = cv2.filter2D(sk_sub.astype(np.uint8), -1, k_nb, borderType=cv2.BORDER_CONSTANT)
    eps = np.argwhere(sk_sub & (nb_cnt == 1))
    added = 0
    for ly, lx in eps:
      cy, cx, _ = _walk_skeleton_tail(sk_sub, int(ly), int(lx), 9)
      vy, vx = float(int(ly) - cy), float(int(lx) - cx)
      nrm = math.hypot(vy, vx)
      if nrm > 1e-3:
        ep_nodes.append((float(y + int(ly)), float(x + int(lx)), vy / nrm, vx / nrm, cid, med_lab, med_drop, width_px, span <= 48.0))
        added += 1

    if added == 0 and max(bw, bh) >= 5:
      ay, ax, p_lo, p_hi = _pca_axis_and_extremes(sub_m)
      ep_nodes.append((float(y + p_lo[0]), float(x + p_lo[1]), -ay, -ax, cid, med_lab, med_drop, width_px, span <= 48.0))
      ep_nodes.append((float(y + p_hi[0]), float(x + p_hi[1]), ay, ax, cid, med_lab, med_drop, width_px, span <= 48.0))

  stats["dot_nodes"] = len(dot_nodes)
  stats["ep_nodes"] = len(ep_nodes)

  border_frame = (border_frame_in > 0).copy() if border_frame_in is not None else np.zeros((ch, cw), dtype=bool)
  border_frame[0, :] = True
  border_frame[-1, :] = True
  border_frame[:, 0] = True
  border_frame[:, -1] = True
  existing_br = (existing_br_in > 0) & active_alpha if existing_br_in is not None else np.zeros((ch, cw), dtype=bool)
  stop_frame = hard_barriers | (~active_alpha) | border_frame

  #Step 4A: Elastica curvilinear endpoint pairing + missing-dash skip
  ep_matched = set()
  chained_dots = set()
  if len(ep_nodes) >= 2:
    ep_tree = cKDTree(np.array([(e[0], e[1]) for e in ep_nodes], dtype=np.float64))
    skip_gap = min(txt_gap, max(dash_gap, int(round(dash_gap * 2.4))))
    search_r = float(max(txt_gap, skip_gap))
    cands = []
    for i, j in ep_tree.query_pairs(r=search_r):
      ei, ej = ep_nodes[i], ep_nodes[j]
      dy, dx = ej[0] - ei[0], ej[1] - ei[1]
      d = math.hypot(dy, dx)
      if d < 1.5 or (ei[4] == ej[4] and d > float(dash_gap)):
        continue
      w_ratio = max(ei[7], ej[7]) / max(1.0, min(ei[7], ej[7]))
      max_w_rat = 3.2 if (d <= float(dash_gap) or not (ei[8] and ej[8])) else 2.35
      if w_ratio > max_w_rat:
        continue
      vy, vx = dy / d, dx / d
      dot_i = ei[2] * vy + ei[3] * vx
      dot_j = ej[2] * (-vy) + ej[3] * (-vx)
      dot_t = ei[2] * (-ej[2]) + ei[3] * (-ej[3])
      perp_i = abs(ei[2] * dx - ei[3] * dy)
      perp_j = abs(ej[2] * (-dx) - ej[3] * (-dy))
      if d > float(dash_gap):
        crosses = _crosses_bridge((ei[0], ei[1]), (ej[0], ej[1]))
        col_skip = bool(ei[8] and ej[8] and d <= float(skip_gap) and dot_i >= cos_col and dot_j >= cos_col and dot_t >= cos_col_opp)
        if not (crosses or col_skip):
          continue
        if crosses:
          if max(perp_i, perp_j) > max(14.0, 0.36 * d) or dot_i < 0.70 or dot_j < 0.70 or dot_t < 0.52:
            continue
        elif max(perp_i, perp_j) > max(10.0, 0.28 * d) or dot_i < 0.82 or dot_j < 0.82 or dot_t < 0.74:
          continue
      elif max(perp_i, perp_j) > max(12.0, 0.45 * d):
        continue
      if d <= float(dash_gap) and (dot_i < cos_turn or dot_j < cos_turn or dot_t < cos_opp):
        continue
      if not _compatible(ei[5], ei[6], ej[5], ej[6], 1.15, True):
        continue
      sc = d * (1.0 + 1.4 * (2.0 - dot_i - dot_j) + 0.75 * abs(dot_i - dot_j) + 0.04 * max(perp_i, perp_j))
      cands.append((sc, i, j))
    cands.sort(key=lambda t: t[0])
    for _, i, j in cands:
      if i in ep_matched or j in ep_matched:
        continue
      ei, ej = ep_nodes[i], ep_nodes[j]
      stop_4a = (bridge_u8 > 0) | existing_br | stop_frame
      _draw_hermite_bridge(bridge_u8, (ei[0], ei[1]), (ei[2], ei[3]), (ej[0], ej[1]), (ej[2], ej[3]), use_spline, stop_4a)
      ep_matched.add(i)
      ep_matched.add(j)

  #Step 4B: Anchor dot / block-dash chains from remaining stroke endpoints (continue through raw, stop on bridges/frame)
  if len(dot_nodes) >= 1 and len(ep_nodes) >= 1:
    dot_tree = cKDTree(np.array([(dn[0], dn[1]) for dn in dot_nodes], dtype=np.float64))
    ep_tree_4b = cKDTree(np.array([(e[0], e[1]) for e in ep_nodes], dtype=np.float64))
    q_r_4b = float(txt_gap + 14)
    for i, ei in enumerate(ep_nodes):
      if i in ep_matched:
        continue
      cy, cx, ty, tx, ccid, clab, cdrop, _, _ = ei
      best_k, best_sc = -1, 1e9
      for k in dot_tree.query_ball_point((cy, cx), r=q_r_4b):
        dk = dot_nodes[k]
        if dk[2] == ccid:
          continue
        dy, dx = dk[0] - cy, dk[1] - cx
        d = math.hypot(dy, dx)
        eff_g = float(max(dot_gap, dash_gap) if dk[5] >= 4.5 else dot_gap)
        if d < 1.5 or (max(0.0, d - 0.5 * dk[5]) > eff_g and not _crosses_bridge((cy, cx), (dk[0], dk[1]))):
          continue
        dt_a = ty * (dy / d) + tx * (dx / d)
        if dt_a < cos_turn or not _compatible(clab, cdrop, dk[3], dk[4], 1.15, True):
          continue
        sc = d * (1.0 + 1.2 * (1.0 - dt_a))
        if sc < best_sc:
          best_sc, best_k = sc, k
      if best_k != -1:
        dk = dot_nodes[best_k]
        _draw_bridge_stop_on_hit(bridge_u8, (bridge_u8 > 0) | existing_br | stop_frame, (cy, cx), (dk[0], dk[1]), 2)
        ep_matched.add(i)
        chained_dots.add(best_k)
        d0 = math.hypot(dk[0] - cy, dk[1] - cx)
        fy, fx = (dk[0] - cy) / max(1e-6, d0), (dk[1] - cx) / max(1e-6, d0)
        py, px, pcid, plab, pdrop, pw = dk[0], dk[1], dk[2], dk[3], dk[4], dk[5]
        for _ in range(45):
          nk, nsc = -1, 1e9
          for k2 in dot_tree.query_ball_point((py, px), r=q_r_4b):
            if k2 in chained_dots:
              continue
            dk2 = dot_nodes[k2]
            if dk2[2] == pcid:
              continue
            dy2, dx2 = dk2[0] - py, dk2[1] - px
            d2 = math.hypot(dy2, dx2)
            eff_g2 = float(max(dot_gap, dash_gap) if max(pw, dk2[5]) >= 4.5 else dot_gap)
            if d2 < 1.5 or (max(0.0, d2 - 0.5 * (pw + dk2[5])) > eff_g2 and not _crosses_bridge((py, px), (dk2[0], dk2[1]))):
              continue
            dt2 = fy * (dy2 / d2) + fx * (dx2 / d2)
            if dt2 < cos_dot or not _compatible(plab, pdrop, dk2[3], dk2[4], 1.15, True):
              continue
            sc2 = d2 * (1.0 + 1.2 * (1.0 - dt2))
            if sc2 < nsc:
              nsc, nk = sc2, k2
          if nk == -1:
            break
          dk2 = dot_nodes[nk]
          _draw_bridge_stop_on_hit(bridge_u8, (bridge_u8 > 0) | existing_br | stop_frame, (py, px), (dk2[0], dk2[1]), 2)
          chained_dots.add(nk)
          d2 = math.hypot(dk2[0] - py, dk2[1] - px)
          fy, fx = (dk2[0] - py) / max(1e-6, d2), (dk2[1] - px) / max(1e-6, d2)
          py, px, pcid, plab, pdrop, pw = dk2[0], dk2[1], dk2[2], dk2[3], dk2[4], dk2[5]
        be_j, be_sc = -1, 1e9
        for ej_idx in ep_tree_4b.query_ball_point((py, px), r=q_r_4b):
          if ej_idx in ep_matched:
            continue
          ej = ep_nodes[ej_idx]
          if ej[4] == pcid:
            continue
          dye, dxe = ej[0] - py, ej[1] - px
          de = math.hypot(dye, dxe)
          eff_ge = float(max(dot_gap, dash_gap) if pw >= 4.5 else dot_gap)
          if de < 1.5 or (max(0.0, de - 0.5 * pw) > eff_ge and not _crosses_bridge((py, px), (ej[0], ej[1]))):
            continue
          if (fy * (dye / de) + fx * (dxe / de)) >= cos_dot and _compatible(plab, pdrop, ej[5], ej[6], 1.15, True) and de < be_sc:
            be_sc, be_j = de, ej_idx
        if be_j != -1:
          ej = ep_nodes[be_j]
          _draw_bridge_stop_on_hit(bridge_u8, (bridge_u8 > 0) | existing_br | stop_frame, (py, px), (ej[0], ej[1]), 2)
          ep_matched.add(be_j)

  #Step 4C: Pure-dot / block-dash chains validated by length >= min_chain_dots AND spacing regularity (`RC-4` & `RC-5`)
  if len(dot_nodes) >= min_chain_dots:
    dot_tree = cKDTree(np.array([(dn[0], dn[1]) for dn in dot_nodes], dtype=np.float64))
    adj = {}
    for b_idx, db in enumerate(dot_nodes):
      cands_d = []
      for a_idx in dot_tree.query_ball_point((db[0], db[1]), r=float(txt_gap + 14)):
        if a_idx == b_idx:
          continue
        da = dot_nodes[a_idx]
        dy, dx = da[0] - db[0], da[1] - db[1]
        d = math.hypot(dy, dx)
        eff_g = float(max(dot_gap, dash_gap) if max(db[5], da[5]) >= 4.5 else dot_gap)
        if d < 1.5 or (max(0.0, d - 0.5 * (db[5] + da[5])) > eff_g and not _crosses_bridge((db[0], db[1]), (da[0], da[1]))):
          continue
        if not _compatible(db[3], db[4], da[3], da[4], 1.0, max(db[5], da[5]) >= 4.5):
          continue
        cands_d.append((d, dy / d, dx / d, a_idx))
      if len(cands_d) < 2:
        continue
      cands_d.sort(key=lambda t: t[0])
      cands_d = cands_d[:6]
      best_pair, best_cost = None, 1e9
      for ui in range(len(cands_d)):
        for vi in range(ui + 1, len(cands_d)):
          d_opp = -(cands_d[ui][1] * cands_d[vi][1] + cands_d[ui][2] * cands_d[vi][2])
          if d_opp >= cos_dot:
            cost = (cands_d[ui][0] + cands_d[vi][0]) * (1.0 + 1.5 * (1.0 - d_opp))
            if cost < best_cost:
              best_cost, best_pair = cost, (cands_d[ui][3], cands_d[vi][3])
      if best_pair is not None:
        for nb_idx in best_pair:
          adj.setdefault(b_idx, set()).add(nb_idx)
          adj.setdefault(nb_idx, set()).add(b_idx)

    seen_dots = set()
    for start in adj:
      if start in seen_dots:
        continue
      comp, stack = [], [start]
      seen_dots.add(start)
      while stack:
        cur = stack.pop()
        comp.append(cur)
        for nb in adj.get(cur, ()):
          if nb not in seen_dots:
            seen_dots.add(nb)
            stack.append(nb)
      if len(comp) < min_chain_dots and not any(idx in chained_dots for idx in comp):
        stats["rejected_short_chains"] += 1
        continue
      edge_dists, comp_edges = [], []
      for u in comp:
        for v in adj.get(u, ()):
          if u < v:
            edge_dists.append(math.hypot(dot_nodes[u][0] - dot_nodes[v][0], dot_nodes[u][1] - dot_nodes[v][1]))
            comp_edges.append((u, v))
      if len(edge_dists) >= 2 and not any(idx in chained_dots for idx in comp):
        if (float(np.std(edge_dists)) / max(1e-3, float(np.mean(edge_dists)))) > max_cv:
          stats["rejected_short_chains"] += 1
          continue
      for u, v in comp_edges:
        du, dv = dot_nodes[u], dot_nodes[v]
        _draw_bridge_stop_on_hit(bridge_u8, (bridge_u8 > 0) | existing_br | stop_frame, (du[0], du[1]), (dv[0], dv[1]), 2)
        chained_dots.add(u)
        chained_dots.add(v)

  linked_raw = ((valid_u8 > 0) | (bridge_u8 > 0)) & active_alpha
  n_lk, lbl_lk, st_lk, _ = cv2.connectedComponentsWithStats(linked_raw.astype(np.uint8), connectivity=8)
  keep_lk = np.zeros(n_lk, dtype=bool)
  for ci in range(1, n_lk):
    if int(st_lk[ci, 4]) >= 14 or math.hypot(float(st_lk[ci, 2]), float(st_lk[ci, 3])) >= 12.0:
      keep_lk[ci] = True
  linked_u8 = (keep_lk[lbl_lk] & active_alpha).astype(np.uint8)

  #Step 4D: Simple infinite green bridges — continue straight through raw lines, stop ONLY on another bridge, coast, or border frame
  confirmed_comp = np.zeros(n_lk, dtype=bool)
  for ci in range(1, n_lk):
    if keep_lk[ci] and (int(st_lk[ci, 4]) >= 22 or math.hypot(float(st_lk[ci, 2]), float(st_lk[ci, 3])) >= 18.0):
      confirmed_comp[ci] = True

  extend_inf = bool(rule_cfg.get("extend_bridges_to_hit", dotted_cfg.get("extend_bridges_to_hit", True)))
  if np.any(linked_u8):
    sk_all = skeletonize(linked_u8 > 0)
    orig_br = sk_all & (cv2.filter2D(sk_all.astype(np.uint8), -1, k_nb, borderType=cv2.BORDER_CONSTANT) >= 3)
    if np.any(orig_br):
      near_br = cv2.dilate(orig_br.astype(np.uint8), np.ones((23, 23), np.uint8)) > 0
      for _ in range(11):
        nb_t = cv2.filter2D(sk_all.astype(np.uint8), -1, k_nb, borderType=cv2.BORDER_CONSTANT)
        twigs = sk_all & (nb_t == 1) & near_br & (~orig_br)
        if not np.any(twigs):
          break
        sk_all[twigs] = False
    nb_all = cv2.filter2D(sk_all.astype(np.uint8), -1, k_nb, borderType=cv2.BORDER_CONSTANT)
    has_br_comp = set(int(v) for v in np.unique(lbl_lk[sk_all & (nb_all >= 3)]) if v > 0)
    eps_all = np.argwhere(sk_all & (nb_all == 1))
    ray_angles = [0.0, math.radians(12.0), math.radians(-12.0), math.radians(24.0), math.radians(-24.0)]
    max_local_r = max(min(dash_gap, 30), min(t_junc_gap, 38))
    max_inf_r = int(math.hypot(float(ch), float(cw))) + 2
    init_bridges = (bridge_u8 > 0) | existing_br
    ray_cands = []
    for ey, ex in eps_all:
      ey_i, ex_i = int(ey), int(ex)
      comp_id = int(lbl_lk[ey_i, ex_i])
      if comp_id <= 0 or not confirmed_comp[comp_id]:
        continue
      if stop_frame[ey_i, ex_i] or (ey_i > 0 and stop_frame[ey_i - 1, ex_i]) or (ey_i + 1 < ch and stop_frame[ey_i + 1, ex_i]) or (ex_i > 0 and stop_frame[ey_i, ex_i - 1]) or (ex_i + 1 < cw and stop_frame[ey_i, ex_i + 1]):
        continue
      cy, cx, tail_pts = _walk_skeleton_tail(sk_all, ey_i, ex_i, 20, nb_all)
      if len(tail_pts) < 10 and comp_id in has_br_comp:
        continue
      vy, vx = float(ey_i - cy), float(ex_i - cx)
      nrm = math.hypot(vy, vx)
      if nrm <= 1e-3:
        continue
      mid_pt = tail_pts[len(tail_pts) // 2]
      ty, tx = vy / nrm, vx / nrm
      best_sc, best_ray = 1e9, None
      for ang in ray_angles:
        ca, sa = math.cos(ang), math.sin(ang)
        ry_d, rx_d = ty * ca - tx * sa, ty * sa + tx * ca
        lim_r = max_inf_r if (extend_inf and abs(ang) < 1e-6) else max_local_r
        for rad in range(1, lim_r + 1):
          hy, hx = int(round(ey_i + ry_d * rad)), int(round(ex_i + rx_d * rad))
          if hy < 0 or hy >= ch or hx < 0 or hx >= cw:
            sc_r = float(rad) * (1.0 + 0.22 * abs(ang))
            if sc_r < best_sc:
              best_sc, best_ray = sc_r, (rad, ey_i, ex_i, ry_d, rx_d, comp_id, mid_pt, (cy, cx))
            break
          hit_found = False
          for oy, ox in ((0, 0), (-1, 0), (1, 0), (0, -1), (0, 1)):
            ny, nx = hy + oy, hx + ox
            if 0 <= ny < ch and 0 <= nx < cw:
              if stop_frame[ny, nx]:
                hit_found = True
                break
              if rad >= 4 and init_bridges[ny, nx]:
                wid = int(lbl_lk[ny, nx])
                if wid != comp_id or (rad >= 8 and ((ny - ey_i) ** 2 + (nx - ex_i) ** 2 > 36) and ((ny - mid_pt[0]) ** 2 + (nx - mid_pt[1]) ** 2 > 25) and ((ny - cy) ** 2 + (nx - cx) ** 2 > 25)):
                  hit_found = True
                  break
          if hit_found:
            sc_r = float(rad) * (1.0 + 0.22 * abs(ang))
            if sc_r < best_sc:
              best_sc, best_ray = sc_r, (rad, ey_i, ex_i, ry_d, rx_d, comp_id, mid_pt, (cy, cx))
            break
      if best_ray is not None:
        ray_cands.append((best_sc, best_ray))

    #Draw shortest-hit rays first; continue through raw lines, stop dead on first hit of another bridge, coast, or border frame
    ray_cands.sort(key=lambda t: t[0])
    live_bridges = init_bridges.copy()
    for _, (rad_est, ey_i, ex_i, ry_d, rx_d, comp_id, mid_pt, tail_end) in ray_cands:
      prev_pt = (ex_i, ey_i)
      ray_pts = []
      for step in range(1, int(rad_est) + 3):
        hy, hx = int(round(ey_i + ry_d * step)), int(round(ex_i + rx_d * step))
        if hy < 0 or hy >= ch or hx < 0 or hx >= cw:
          break
        ray_pts.append((prev_pt, (hx, hy)))
        prev_pt = (hx, hy)
        hit_live = False
        for oy, ox in ((0, 0), (-1, 0), (1, 0), (0, -1), (0, 1)):
          ny, nx = hy + oy, hx + ox
          if 0 <= ny < ch and 0 <= nx < cw:
            if stop_frame[ny, nx]:
              ray_pts.append((prev_pt, (nx, ny)))
              hit_live = True
              break
            if step >= 4 and live_bridges[ny, nx]:
              wid = int(lbl_lk[ny, nx])
              if wid != comp_id or (step >= 8 and ((ny - ey_i) ** 2 + (nx - ex_i) ** 2 > 36) and ((ny - mid_pt[0]) ** 2 + (nx - mid_pt[1]) ** 2 > 25) and ((ny - tail_end[0]) ** 2 + (nx - tail_end[1]) ** 2 > 25)):
                ray_pts.append((prev_pt, (nx, ny)))
                hit_live = True
                break
        if hit_live:
          break
      for p_a, p_b in ray_pts:
        cv2.line(bridge_u8, p_a, p_b, 1, 1)
      live_bridges = (bridge_u8 > 0) | existing_br
      stats["rays_sealed"] += 1

  #Step 4E: Anchor-preserving dangling spur pruning
  comb_anchor = stop_frame.copy()
  comb_anchor[0, :] = True
  comb_anchor[-1, :] = True
  comb_anchor[:, 0] = True
  comb_anchor[:, -1] = True
  bridge_only = (bridge_u8 > 0) & (~(valid_u8 > 0)) & (~comb_anchor) & active_alpha
  if bool(dotted_cfg.get("prune_dangling_spurs", True)) and np.any(bridge_only):
    bridge_orig = bridge_only.copy()
    comb = (valid_u8 > 0) | (bridge_u8 > 0) | comb_anchor
    pruned = 0
    for _ in range(18):
      nb_c = cv2.filter2D(comb.astype(np.uint8), -1, k_nb, borderType=cv2.BORDER_CONSTANT)
      tips = bridge_only & comb & (nb_c <= 1)
      if not np.any(tips):
        break
      pruned += int(np.count_nonzero(tips))
      comb[tips] = False
      bridge_only[tips] = False
    stats["spurs_pruned"] = pruned
    bridge_u8[bridge_orig & (~bridge_only)] = 0

  #Step 4F: Optional VLM-supplied `repair_points` polylines snapped to nearest walls/dashes
  rep_lines = dotted_cfg.get("repair_points") or []
  if rep_lines:
    coord_sp = str(dotted_cfg.get("repair_points_coord_space") or "hr").strip().lower()
    anchor_mask = (valid_u8 > 0) | (bridge_u8 > 0) | stop_frame
    a_ys, a_xs = np.where(anchor_mask)
    a_tree = cKDTree(np.column_stack((a_ys, a_xs)).astype(np.float64)) if len(a_ys) > 0 else None
    for poly in rep_lines:
      if not isinstance(poly, (list, tuple)) or len(poly) < 2:
        continue
      px_pts = []
      for pt in poly:
        if not isinstance(pt, (list, tuple)) or len(pt) < 2:
          continue
        if coord_sp == "lonlat" and bbox_lonlat is not None and len(bbox_lonlat) >= 4:
          lon0, lat0, lon1, lat1 = [float(v) for v in bbox_lonlat]
          px = (float(pt[0]) - lon0) * (cw / max(1e-6, lon1 - lon0))
          py = (lat1 - float(pt[1])) * (ch / max(1e-6, lat1 - lat0))
        else:
          px, py = float(pt[0]), float(pt[1])
        px_pts.append([py, px])
      if len(px_pts) < 2:
        continue
      if a_tree is not None:
        for end_i in (0, -1):
          d_a, idx_a = a_tree.query((px_pts[end_i][0], px_pts[end_i][1]))
          if float(d_a) <= 18.0:
            px_pts[end_i] = [float(a_ys[idx_a]), float(a_xs[idx_a])]
      arr_i = np.array([[int(round(p[1])), int(round(p[0]))] for p in px_pts], dtype=np.int32)
      cv2.polylines(bridge_u8, [arr_i], False, 1, 1)
      stats["vlm_repairs"] += 1

  bridge_mask = (bridge_u8 > 0) & active_alpha
  closed_pattern = ((valid_u8 > 0) | bridge_mask | hard_barriers) & active_alpha
  dil_px = max(0, int(rule_cfg.get("dilate_px", 0)))
  if dil_px > 0 and np.any(closed_pattern):
    stroke_dil = (cv2.dilate(((valid_u8 > 0) | bridge_mask).astype(np.uint8), cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (2 * dil_px + 1, 2 * dil_px + 1))) > 0) & active_alpha
    closed_pattern |= stroke_dil

  #Return statement
  return closed_pattern, bridge_mask, stats
