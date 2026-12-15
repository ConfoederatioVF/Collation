"""Harbinger v4.0 evidence-guided geodesic OCR crossing, bounded partial-closure & endpoint auditing."""

import math
import os
import sys

import cv2
import numpy as np
from scipy.spatial import cKDTree
from skimage.graph import MCP_Geometric, route_through_array

TRACE_DIR = os.path.dirname(os.path.abspath(__file__))
if TRACE_DIR not in sys.path:
  sys.path.insert(0, TRACE_DIR)

import georef_compute_opt as gco  # noqa: E402


def _build_outer_rim(arg0_active_alpha, arg1_border_frame=None):
  """Computes exact 1-px un-dilated coastline + border-frame anchor rim (pinhole-immune >= 250 px sea)."""
  #Convert from parameters
  active_alpha = arg0_active_alpha > 0
  border_frame = arg1_border_frame

  #Declare local instance variables.
  ch, cw = active_alpha.shape[:2]
  sea = ~active_alpha

  #Guard clauses
  if not np.any(active_alpha):
    #Return statement
    return np.zeros((ch, cw), dtype=bool)

  #Function body
  outer_sea = np.zeros((ch, cw), dtype=bool)
  if np.any(sea):
    n_s, lbl_s, st_s, _ = cv2.connectedComponentsWithStats(sea.astype(np.uint8), connectivity=4)
    keep_s = np.zeros(n_s, dtype=bool)
    for sid_s in range(1, n_s):
      sx, sy, sw_s, sh_s, sarea = [int(v) for v in st_s[sid_s, :5]]
      touches_rim = (sx == 0) or (sy == 0) or ((sx + sw_s) >= cw) or ((sy + sh_s) >= ch)
      if touches_rim or sarea >= 250:
        keep_s[sid_s] = True
    outer_sea = keep_s[lbl_s]

  coast_rim = (cv2.dilate(outer_sea.astype(np.uint8), np.ones((3, 3), np.uint8)) > 0) & active_alpha
  frame_rim = ((border_frame > 0) & active_alpha) if border_frame is not None else np.zeros((ch, cw), dtype=bool)

  #Return statement
  return coast_rim | frame_rim


def _hermite_guide_mask(arg0_shape, arg1_p0, arg2_t0, arg3_p1, arg4_t1):
  """Rasterises a cubic Hermite guide curve between two stubs and returns EDT distance to it."""
  sh, sw = arg0_shape
  y0, x0 = float(arg1_p0[0]), float(arg1_p0[1])
  y1, x1 = float(arg3_p1[0]), float(arg3_p1[1])
  dist = math.hypot(y1 - y0, x1 - x0)
  guide = np.zeros((sh, sw), dtype=np.uint8)
  if dist < 4.0:
    cv2.line(guide, (int(np.clip(round(x0), 0, sw - 1)), int(np.clip(round(y0), 0, sh - 1))), (int(np.clip(round(x1), 0, sw - 1)), int(np.clip(round(y1), 0, sh - 1))), 1, 1)
  else:
    scale_t = 0.38 * dist
    m0y, m0x = float(arg2_t0[0]) * scale_t, float(arg2_t0[1]) * scale_t
    m1y, m1x = (-float(arg4_t1[0])) * scale_t, (-float(arg4_t1[1])) * scale_t
    n_seg = max(6, min(24, int(math.ceil(dist / 3.0))))
    ts = np.linspace(0.0, 1.0, n_seg + 1)
    pts_g = []
    for t_v in ts:
      t2, t3 = t_v * t_v, t_v * t_v * t_v
      py = (2.0 * t3 - 3.0 * t2 + 1.0) * y0 + (t3 - 2.0 * t2 + t_v) * m0y + (-2.0 * t3 + 3.0 * t2) * y1 + (t3 - t2) * m1y
      px = (2.0 * t3 - 3.0 * t2 + 1.0) * x0 + (t3 - 2.0 * t2 + t_v) * m0x + (-2.0 * t3 + 3.0 * t2) * x1 + (t3 - t2) * m1x
      pts_g.append([int(np.clip(round(px), 0, sw - 1)), int(np.clip(round(py), 0, sh - 1))])
    cv2.polylines(guide, [np.array(pts_g, dtype=np.int32)], False, 1, 1)
  return cv2.distanceTransform((guide == 0).astype(np.uint8), cv2.DIST_L2, 3)


def _route_ocr_crossing_geodesic(arg0_caches, arg1_active_sub, arg2_box_sub, arg3_sa, arg4_sb, arg5_out_u8, arg6_ry0, arg7_rx0):
  """Routes a pure Cubic Hermite / Elastica crossing across an OCR box (NEVER snapping to raw letter strokes!)."""
  sh, sw = arg1_active_sub.shape[:2]
  sy0 = int(np.clip(round(arg3_sa[0]), 0, sh - 1))
  sx0 = int(np.clip(round(arg3_sa[1]), 0, sw - 1))
  sy1 = int(np.clip(round(arg4_sb[0]), 0, sh - 1))
  sx1 = int(np.clip(round(arg4_sb[1]), 0, sw - 1))
  ry0, rx0 = int(arg6_ry0), int(arg7_rx0)

  if sh * sw > 90000 or math.hypot(sy1 - sy0, sx1 - sx0) < 4.0:
    cv2.line(arg5_out_u8, (sx0 + rx0, sy0 + ry0), (sx1 + rx0, sy1 + ry0), 1, 1)
    return

  #CRITICAL Harbinger v5.0 anti-OCR-snapping fix: DO NOT use raw text-contaminated ridge_sub or lab_d inside the OCR box!
  #Follow pure Euler Elastica / Cubic Hermite geometry constrained to active land pixels.
  d_guide = _hermite_guide_mask((sh, sw), (sy0, sx0), (arg3_sa[2], arg3_sa[3]), (sy1, sx1), (arg4_sb[2], arg4_sb[3]))
  cost = (1.0 + 0.65 * np.minimum(25.0, d_guide)).astype(np.float32)
  out_box = ~arg2_box_sub
  cost[out_box] += 0.40
  cost[~arg1_active_sub] = 1e5
  cost[sy0, sx0] = 0.2
  cost[sy1, sx1] = 0.2

  try:
    indices, _ = route_through_array(cost, (sy0, sx0), (sy1, sx1), fully_connected=True, geometric=True)
    pts_p = np.array([[int(px) + rx0, int(py) + ry0] for py, px in indices], dtype=np.int32)
    if len(pts_p) >= 2:
      cv2.polylines(arg5_out_u8, [pts_p], False, 1, 1)
    else:
      cv2.line(arg5_out_u8, (sx0 + rx0, sy0 + ry0), (sx1 + rx0, sy1 + ry0), 1, 1)
  except Exception:
    cv2.line(arg5_out_u8, (sx0 + rx0, sy0 + ry0), (sx1 + rx0, sy1 + ry0), 1, 1)


def _shield_one_ocr_region(arg0_caches, arg1_active_alpha, arg2_box_mask, arg3_cross_wall, arg4_ring_px, arg5_min_cos, arg6_bridges_u8, arg7_ry0, arg8_rx0, arg9_coast_excl=None, arg10_max_bridges=2):
  """Detects perimeter border stubs around one OCR box or compact label cluster and routes curved/T-junction bridges."""
  box_bool = arg2_box_mask > 0
  sh, sw = box_bool.shape[:2]
  ry0, rx0 = int(arg7_ry0), int(arg8_rx0)
  act_sub = arg1_active_alpha[ry0:ry0 + sh, rx0:rx0 + sw]
  k_ring = np.ones((2 * arg4_ring_px + 1, 2 * arg4_ring_px + 1), np.uint8)
  ring_bool = (cv2.dilate(box_bool.astype(np.uint8), k_ring) > 0) & (~box_bool) & act_sub
  if arg9_coast_excl is not None:
    ring_bool &= ~arg9_coast_excl[ry0:ry0 + sh, rx0:rx0 + sw]
  stubs_bool = ring_bool & arg3_cross_wall[ry0:ry0 + sh, rx0:rx0 + sw]
  if int(np.count_nonzero(stubs_bool)) < 4:
    return 0

  n_st, lbl_st, st_st, _ = cv2.connectedComponentsWithStats(stubs_bool.astype(np.uint8), connectivity=8)
  if n_st <= 2:
    return 0

  #Measure box dimensions so we block false lengthwise coast-to-border jumps along wide horizontal words (e.g. "Governorate")
  bys_b, bxs_b = np.where(box_bool)
  box_w = float(int(bxs_b.max()) - int(bxs_b.min()) + 1) if len(bxs_b) > 0 else float(sw)
  box_h = float(int(bys_b.max()) - int(bys_b.min()) + 1) if len(bys_b) > 0 else float(sh)
  box_asp = max(box_w, box_h) / max(1.0, min(box_w, box_h))
  long_is_x = box_w >= box_h
  ridge_sub = arg0_caches.get("colour_ridge_resp", arg0_caches["ridge_resp"])[ry0:ry0 + sh, rx0:rx0 + sw]

  lab_sub = arg0_caches["lab_cie"][ry0:ry0 + sh, rx0:rx0 + sw]
  bg_drop_sub = arg0_caches.get("bg_lum_drop", np.zeros(arg0_caches["gray"].shape[:2], dtype=np.float32))[ry0:ry0 + sh, rx0:rx0 + sw]
  dist_to_box = gco.fast_edt_2d(~box_bool)
  stub_list = []

  for sid in range(1, n_st):
    area_s = int(st_st[sid, cv2.CC_STAT_AREA])
    if area_s < 4:
      continue
    sm = lbl_st == sid
    sys_s, sxs_s = np.where(sm)
    dists = dist_to_box[sys_s, sxs_s]
    idx_min = int(np.argmin(dists))
    if float(dists[idx_min]) > 3.5:
      continue
    ey, ex = float(sys_s[idx_min]), float(sxs_s[idx_min])
    far_m = dists >= max(2.0, float(np.percentile(dists, 55)))
    if np.any(far_m):
      cy, cx = float(np.mean(sys_s[far_m])), float(np.mean(sxs_s[far_m]))
    else:
      cy, cx = float(np.mean(sys_s)), float(np.mean(sxs_s))
    vy, vx = ey - cy, ex - cx
    v_nrm = math.hypot(vy, vx)
    if v_nrm < 1.2:
      continue
    med_lab = np.median(lab_sub[sm], axis=0)
    med_drop = float(np.median(bg_drop_sub[sm]))
    stub_list.append((ey, ex, vy / v_nrm, vx / v_nrm, med_lab, med_drop, area_s))

  if len(stub_list) < 2:
    return 0

  #Pairwise compatible stubs (strictly bounded across the short text-box axis to prevent fake lengthwise cuts through labels!)
  box_cands = []
  min_cos_curve = min(arg5_min_cos, math.cos(math.radians(38.0)))
  short_span = min(box_w, box_h)
  max_pair_d = min(92.0, max(42.0, 2.35 * short_span))
  for ia in range(len(stub_list)):
    sa = stub_list[ia]
    for ib in range(ia + 1, len(stub_list)):
      sb = stub_list[ib]
      dy, dx = sb[0] - sa[0], sb[1] - sa[1]
      dist = math.hypot(dy, dx)
      if dist < 5.0 or dist > max_pair_d:
        continue
      cy_d, cx_d = dy / dist, dx / dist
      #Reject lengthwise jumps running along the long axis of a wide text box (borders cross words, not along them!)
      long_align = abs(cx_d) if long_is_x else abs(cy_d)
      if dist > 36.0 and box_asp >= 1.8 and long_align > 0.78:
        continue
      dot_a = sa[2] * cy_d + sa[3] * cx_d
      dot_b = sb[2] * (-cy_d) + sb[3] * (-cx_d)
      #Co-circularity check: smooth bend has matching cross-sign, S-bend has large inflection
      s0 = sa[3] * cy_d - sa[2] * cx_d
      s1 = cx_d * (-sb[2]) - cy_d * (-sb[3])
      inflect = abs(s0 - s1)
      ok_straight = (dot_a >= arg5_min_cos) and (dot_b >= arg5_min_cos) and (inflect <= 0.42)
      ok_curve = (dot_a >= min_cos_curve) and (dot_b >= min_cos_curve) and (inflect <= 0.36) and (dist <= 64.0)
      ok_meander_short = (dot_a >= 0.74) and (dot_b >= 0.74) and (abs(s0) <= 0.65) and (abs(s1) <= 0.65) and (inflect <= 1.02) and (dist <= 34.0)
      if not (ok_straight or ok_curve or ok_meander_short):
        continue
      lab_diff = float(np.linalg.norm(sa[4] - sb[4]))
      dark_pair = (sa[5] >= 12.0) and (sb[5] >= 12.0)
      if lab_diff > 30.0 and not dark_pair:
        continue
      n_chk = max(4, int(math.ceil(dist)))
      ys_chk = np.clip(np.round(np.linspace(sa[0], sb[0], n_chk)).astype(np.int32), 0, sh - 1)
      xs_chk = np.clip(np.round(np.linspace(sa[1], sb[1], n_chk)).astype(np.int32), 0, sw - 1)
      box_frac = float(np.mean(box_bool[ys_chk, xs_chk]))
      if box_frac < (0.45 if (ok_meander_short and not (ok_straight or ok_curve)) else 0.22):
        continue
      score = (2.0 - dot_a - dot_b) + 0.65 * inflect + 0.008 * lab_diff + 0.002 * dist
      box_cands.append((score, ia, ib))

  bridged_n = 0
  used_stubs = set()
  if box_cands:
    box_cands.sort(key=lambda t: t[0])
    for _, ia, ib in box_cands:
      if bridged_n >= int(arg10_max_bridges):
        break
      if ia in used_stubs or ib in used_stubs:
        continue
      _route_ocr_crossing_geodesic(arg0_caches, act_sub, box_bool, stub_list[ia], stub_list[ib], arg6_bridges_u8, ry0, rx0)
      used_stubs.add(ia)
      used_stubs.add(ib)
      bridged_n += 1

  #Handle leftover 3rd stub of a T-junction hidden inside a compact OCR box (connects to the newly drawn bridge!)
  if bridged_n >= 1 and bridged_n < int(arg10_max_bridges) + 1 and len(used_stubs) < len(stub_list):
    br_sub = arg6_bridges_u8[ry0:ry0 + sh, rx0:rx0 + sw] > 0
    if np.any(br_sub & box_bool):
      br_pts = np.argwhere(br_sub & box_bool)
      for ic, sc_stub in enumerate(stub_list):
        if ic in used_stubs:
          continue
        ey_c, ex_c, vy_c, vx_c = sc_stub[0], sc_stub[1], sc_stub[2], sc_stub[3]
        best_d, best_pt = 1e9, None
        for py_b, px_b in br_pts:
          dy_b, dx_b = float(py_b) - ey_c, float(px_b) - ex_c
          d_b = math.hypot(dy_b, dx_b)
          if 4.0 <= d_b <= 95.0:
            dot_c = vy_c * (dy_b / d_b) + vx_c * (dx_b / d_b)
            if dot_c >= math.cos(math.radians(38.0)) and d_b < best_d:
              best_d, best_pt = d_b, (float(py_b), float(px_b))
        if best_pt is not None:
          pseudo_b = (best_pt[0], best_pt[1], -vy_c, -vx_c, sc_stub[4], sc_stub[5], 4)
          _route_ocr_crossing_geodesic(arg0_caches, act_sub, box_bool, sc_stub, pseudo_b, arg6_bridges_u8, ry0, rx0)
          used_stubs.add(ic)
          bridged_n += 1

  return bridged_n


def shield_ocr_border_crossings(arg0_caches, arg1_active_alpha, arg2_valid_polys, arg3_cross_wall, arg4_text_cfg):
  """Detects borders intersecting single OCR boxes AND stacked multi-line label clusters and routes geodesic bridges."""
  #Convert from parameters
  active_alpha = arg1_active_alpha > 0
  caches = arg0_caches
  cross_wall = arg3_cross_wall > 0
  text_cfg = arg4_text_cfg or {}
  valid_polys = arg2_valid_polys or []

  #Declare local instance variables.
  bridged_count = 0
  ch, cw = caches["gray"].shape[:2]
  detected_count = 0
  max_ang = float(text_cfg.get("crossing_max_angle_deg", 36.0))
  min_cos = math.cos(math.radians(max_ang))
  ring_px = max(3, min(16, int(text_cfg.get("crossing_ring_px", 8))))
  bridges_u8 = np.zeros((ch, cw), dtype=np.uint8)
  boxes_u8 = np.zeros((ch, cw), dtype=np.uint8)

  #Guard clauses
  if (not valid_polys) or (not np.any(cross_wall)) or (not np.any(active_alpha)):
    #Return statement
    return {
      "ocr_border_intersections_detected": 0,
      "ocr_crossing_boxes": boxes_u8 > 0,
      "ocr_crossing_bridges": bridges_u8 > 0,
      "ocr_crossings_bridged": 0,
    }

  #Function body — Exclude coastline/border-frame rims AND all other OCR boxes + compact city dots from perimeter stubs!
  outer_rim = _build_outer_rim(active_alpha, None)
  coast_excl = (cv2.dilate(outer_rim.astype(np.uint8), np.ones((5, 5), np.uint8)) > 0) if np.any(outer_rim) else None

  all_boxes_u8 = np.zeros((ch, cw), dtype=np.uint8)
  for pts in valid_polys:
    cv2.fillPoly(all_boxes_u8, [pts], 1)

  #CRITICAL Harbinger v5.0 fix: strip 1-px dilated OCR boxes & short fragments from cross_wall so adjacent serifs NEVER act as border stubs!
  boxes_pad = cv2.dilate(all_boxes_u8, np.ones((3, 3), np.uint8)) > 0
  clean_wall = cross_wall & (~boxes_pad) & active_alpha
  if np.any(clean_wall):
    ncw, lcw, scw, _ = cv2.connectedComponentsWithStats(clean_wall.astype(np.uint8), connectivity=8)
    keep_cw = np.zeros(ncw, dtype=bool)
    for cid_w in range(1, ncw):
      bw_w = int(scw[cid_w, cv2.CC_STAT_WIDTH])
      bh_w = int(scw[cid_w, cv2.CC_STAT_HEIGHT])
      ar_w = int(scw[cid_w, cv2.CC_STAT_AREA])
      span_w = max(bw_w, bh_w)
      asp_w = float(span_w) / max(1.0, float(min(bw_w, bh_w)))
      if span_w >= 14 or (ar_w >= 12 and asp_w >= 2.2):
        keep_cw[cid_w] = True
    clean_wall = keep_cw[lcw]
  if not np.any(clean_wall):
    #Return statement
    return {
      "ocr_border_intersections_detected": 0,
      "ocr_crossing_boxes": boxes_u8 > 0,
      "ocr_crossing_bridges": bridges_u8 > 0,
      "ocr_crossings_bridged": 0,
    }

  eff_min_cos = max(min_cos, math.cos(math.radians(30.0))) if len(valid_polys) > 250 else min_cos

  #Pass 1: Individual OCR boxes
  for pts in valid_polys:
    bx0, by0 = int(pts[:, 0].min()), int(pts[:, 1].min())
    bx1, by1 = int(pts[:, 0].max()) + 1, int(pts[:, 1].max()) + 1
    rx0, ry0 = max(0, bx0 - ring_px), max(0, by0 - ring_px)
    rx1, ry1 = min(cw, bx1 + ring_px), min(ch, by1 + ring_px)
    if (rx1 - rx0) < 8 or (ry1 - ry0) < 8 or (rx1 - rx0) > 280 or (ry1 - ry0) > 220:
      continue
    sub_box = np.zeros((ry1 - ry0, rx1 - rx0), dtype=np.uint8)
    cv2.fillPoly(sub_box, [pts - np.array([[rx0, ry0]], dtype=np.int32)], 1)
    n_br = _shield_one_ocr_region(caches, active_alpha, sub_box > 0, clean_wall, ring_px, eff_min_cos, bridges_u8, ry0, rx0, arg9_coast_excl=coast_excl, arg10_max_bridges=2)
    if n_br > 0:
      detected_count += 1
      bridged_count += n_br
      cv2.polylines(boxes_u8, [pts], True, 1, 2)

  #Pass 2: Strictly tight 2-line label pairs only (never fuse 3-4 stacked labels into a giant box that cross-connects unrelated borders!)
  cl_dil = cv2.dilate(all_boxes_u8, np.ones((3, 3), np.uint8))
  n_cl, lbl_cl, st_cl, _ = cv2.connectedComponentsWithStats(cl_dil, connectivity=8)
  for cid in range(1, n_cl):
    cx0, cy0, cbw, cbh = [int(v) for v in st_cl[cid, :4]]
    if cbw > 130 or cbh > 52 or (cbw * cbh) < 120:
      continue
    rx0, ry0 = max(0, cx0 - ring_px), max(0, cy0 - ring_px)
    rx1, ry1 = min(cw, cx0 + cbw + ring_px), min(ch, cy0 + cbh + ring_px)
    sub_cl = (lbl_cl[ry0:ry1, rx0:rx1] == cid)
    n_orig = int(cv2.connectedComponents(all_boxes_u8[ry0:ry1, rx0:rx1] & sub_cl.astype(np.uint8))[0]) - 1
    if n_orig != 2:
      continue
    if np.any(bridges_u8[ry0:ry1, rx0:rx1] > 0):
      continue
    n_br_c = _shield_one_ocr_region(caches, active_alpha, sub_cl, clean_wall, ring_px, eff_min_cos, bridges_u8, ry0, rx0, arg9_coast_excl=coast_excl, arg10_max_bridges=2)
    if n_br_c > 0:
      detected_count += 1
      bridged_count += n_br_c
      cnts_c, _ = cv2.findContours(sub_cl.astype(np.uint8), cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_SIMPLE)
      for cnt_c in cnts_c:
        cv2.polylines(boxes_u8, [cnt_c + np.array([[[rx0, ry0]]], dtype=np.int32)], True, 1, 2)

  #Return statement
  return {
    "ocr_border_intersections_detected": int(detected_count),
    "ocr_crossing_boxes": (boxes_u8 > 0) & active_alpha,
    "ocr_crossing_bridges": (bridges_u8 > 0) & active_alpha,
    "ocr_crossings_bridged": int(bridged_count),
  }


def bridge_partial_closures_geodesic(arg0_edges, arg1_outer_rim, arg2_active_alpha, arg3_caches, arg4_bridge_zone=None, arg5_fill_boundaries=None, arg6_cfg=None):
  """Closes genuine dangling border endpoints via bounded Cython MCP_Geometric geodesic cost-surface tracking."""
  #Convert from parameters
  active_alpha = arg2_active_alpha > 0
  bridge_zone = ((arg4_bridge_zone > 0) & active_alpha) if arg4_bridge_zone is not None else np.zeros_like(active_alpha)
  caches = arg3_caches or {}
  cfg = arg6_cfg or {}
  edges = (arg0_edges > 0) & active_alpha
  fill_b = ((arg5_fill_boundaries > 0) & active_alpha) if arg5_fill_boundaries is not None else np.zeros_like(active_alpha)
  outer_rim = arg1_outer_rim > 0

  #Initialise options
  max_gap = max(6, min(64, int(cfg.get("geodesic_max_gap_px", cfg.get("local_livewire_max_gap_px", 26)))))
  max_mean_cost = float(cfg.get("geodesic_max_mean_cost", 1.95))
  min_branch = max(3, int(cfg.get("geodesic_min_branch_px", cfg.get("local_livewire_min_branch_px", 8))))
  ocr_max_gap = max(max_gap, min(84, int(cfg.get("geodesic_ocr_max_gap_px", 52))))

  #Declare local instance variables.
  bridge_count = 0
  ch, cw = edges.shape[:2]
  local_br = np.zeros((ch, cw), dtype=np.uint8)
  out_edges = edges.copy()

  #Guard clauses
  if not np.any(edges) or not np.any(active_alpha):
    #Return statement
    return out_edges, local_br > 0, 0

  #Function body
  sk = gco.fast_skeletonize(edges) & active_alpha
  if not np.any(sk):
    #Return statement
    return out_edges, local_br > 0, 0

  k_nb = np.array([[1, 1, 1], [1, 0, 1], [1, 1, 1]], dtype=np.uint8)
  nb = cv2.filter2D(sk.astype(np.uint8), -1, k_nb, borderType=cv2.BORDER_CONSTANT)
  rim_buf = (cv2.dilate(outer_rim.astype(np.uint8), np.ones((7, 7), np.uint8)) > 0) if np.any(outer_rim) else np.zeros((ch, cw), dtype=bool)
  tips = np.argwhere(sk & (~rim_buf) & (nb == 1))
  if len(tips) == 0:
    #Return statement
    return out_edges, local_br > 0, 0

  _, lbl_cc, _, _ = cv2.connectedComponentsWithStats(edges.astype(np.uint8), connectivity=8)
  lab_cie = caches.get("lab_cie")
  colour_ridge = caches.get("colour_ridge_resp", caches.get("ridge_resp"))
  lab_grad = caches.get("lab_grad")
  bi_de = caches.get("ridge_bilateral")

  #Precompute global image-evidence map [0, 1] once (O(H*W)) — high along faint strokes, edges, and fill seams!
  if colour_ridge is not None:
    ev_global = np.clip(colour_ridge / 0.16, 0.0, 1.0).astype(np.float32)
  else:
    ev_global = np.zeros((ch, cw), dtype=np.float32)
  if bi_de is not None:
    ev_global = np.maximum(ev_global, 0.78 * np.clip((bi_de - 4.5) / 10.5, 0.0, 1.0))
  if lab_grad is not None:
    ev_global = np.maximum(ev_global, 0.55 * np.clip((lab_grad - 9.0) / 16.0, 0.0, 1.0))
  if np.any(fill_b):
    ev_global = np.maximum(ev_global, 0.88 * fill_b.astype(np.float32))

  #Sort tips by branch length descending so major borders close cleanly first
  tip_records = []
  for ty_raw, tx_raw in tips:
    ey, ex = int(ty_raw), int(tx_raw)
    cy, cx, py, px = ey, ex, -1, -1
    walk_pts = [(ey, ex)]
    for _ in range(max(12, min_branch + 4)):
      moved = False
      for oy in (-1, 0, 1):
        for ox in (-1, 0, 1):
          if oy == 0 and ox == 0:
            continue
          ny, nx = cy + oy, cx + ox
          if 0 <= ny < ch and 0 <= nx < cw and sk[ny, nx] and (ny, nx) != (py, px):
            py, px, cy, cx = cy, cx, ny, nx
            walk_pts.append((cy, cx))
            moved = True
            break
        if moved:
          break
      if not moved or int(nb[cy, cx]) >= 3:
        break
    b_len = len(walk_pts) - 1
    if b_len < min_branch:
      continue
    wy, wx = walk_pts[-1]
    vy, vx = float(ey - wy), float(ex - wx)
    vn = math.hypot(vy, vx)
    if vn < 1.0:
      continue
    tip_records.append((b_len, ey, ex, vy / vn, vx / vn, int(lbl_cc[ey, ex]), walk_pts))

  tip_records.sort(key=lambda t: -t[0])
  max_tips = max(120, int(cfg.get("geodesic_max_tips", 450)))
  if len(tip_records) > max_tips:
    tip_records = tip_records[:max_tips]
  live_edges = edges.copy()
  min_fwd_cos = math.cos(math.radians(65.0))
  #Fast spatial pre-check tree so tips with zero candidate wall/rim within ocr_max_gap skip MCP_Geometric in O(log N)
  all_tgt_pts = np.argwhere((edges | outer_rim) & active_alpha)
  all_tgt_tree = cKDTree(all_tgt_pts.astype(np.float64)) if len(all_tgt_pts) > 0 else None

  for _, ey, ex, dir_y, dir_x, comp_id, walk_pts in tip_records:
    #Check if an earlier bridge already closed this tip!
    ya_c, yb_c = max(0, ey - 2), min(ch, ey + 3)
    xa_c, xb_c = max(0, ex - 2), min(cw, ex + 3)
    if np.any(local_br[ya_c:yb_c, xa_c:xb_c] > 0):
      continue

    #Probe ahead to decide whether an explicit OCR/symbol/river bridge_zone lies in front of this tip
    ahead_occ = False
    for stp in range(2, min(18, max_gap) + 1, 2):
      py_p = int(np.clip(round(ey + dir_y * stp), 0, ch - 1))
      px_p = int(np.clip(round(ex + dir_x * stp), 0, cw - 1))
      if bridge_zone[py_p, px_p]:
        ahead_occ = True
        break

    rad = ocr_max_gap if ahead_occ else max_gap
    if all_tgt_tree is not None:
      near_n = all_tgt_tree.query_ball_point((float(ey), float(ex)), r=float(rad))
      if len(near_n) <= len(walk_pts):
        continue
    ry0, ry1 = max(0, ey - rad), min(ch, ey + rad + 1)
    rx0, rx1 = max(0, ex - rad), min(cw, ex + rad + 1)
    sh, sw = ry1 - ry0, rx1 - rx0
    ey_l, ex_l = ey - ry0, ex - rx0

    act_sub = active_alpha[ry0:ry1, rx0:rx1]
    rim_sub = outer_rim[ry0:ry1, rx0:rx1]
    edg_sub = live_edges[ry0:ry1, rx0:rx1]
    lbl_sub = lbl_cc[ry0:ry1, rx0:rx1]
    bz_sub = bridge_zone[ry0:ry1, rx0:rx1]

    yy, xx = np.mgrid[0:sh, 0:sw].astype(np.float32)
    dy_g = yy - float(ey_l)
    dx_g = xx - float(ex_l)
    dist_g = np.hypot(dy_g, dx_g)
    proj_g = dy_g * float(dir_y) + dx_g * float(dir_x)
    perp_g = np.abs(dy_g * float(dir_x) - dx_g * float(dir_y))
    fwd_cos = proj_g / np.maximum(1e-3, dist_g)

    #Valid stopping targets: outer rim OR any edge strictly ahead of the tip and off its own walked tail (closes 3-13 px loop gaps too!)
    self_excl = dist_g <= 2.5
    for wy_t, wx_t in walk_pts[1:14]:
      ly_t, lx_t = wy_t - ry0, wx_t - rx0
      if 0 <= ly_t < sh and 0 <= lx_t < sw:
        self_excl |= ((yy - ly_t) ** 2 + (xx - lx_t) ** 2) <= 12.0

    other_edg = edg_sub & (~self_excl)
    tgt_sub = (rim_sub | other_edg) & (~self_excl) & act_sub & (dist_g >= 3.0) & (dist_g <= float(rad)) & (fwd_cos >= min_fwd_cos)
    if not np.any(tgt_sub):
      continue

    #Build image-evidence traversal cost surface: LOW on faint border/fill/OCR corridor, HIGH on flat interior!
    ev_sub = ev_global[ry0:ry1, rx0:rx1].copy()
    if lab_cie is not None:
      tail_labs = np.array([lab_cie[pt[0], pt[1]] for pt in walk_pts[:6]], dtype=np.float32)
      tip_lab = np.median(tail_labs, axis=0)
      lab_d = np.sqrt(np.sum((lab_cie[ry0:ry1, rx0:rx1] - tip_lab[None, None, :]) ** 2, axis=2)).astype(np.float32)
      col_match = np.clip(1.0 - (lab_d / 26.0), 0.0, 1.0)
      ev_sub = np.maximum(ev_sub, 0.65 * col_match * np.clip(ev_sub * 2.0, 0.0, 1.0))

    cost = (3.8 - 3.0 * ev_sub + 0.035 * np.minimum(30.0, perp_g)).astype(np.float32)
    #Discount inside explicit OCR/symbol/river occlusion corridor aligned with exit tangent
    occ_corridor = bz_sub & (proj_g >= -1.0) & (perp_g <= 14.0)
    cost = np.where(occ_corridor, np.minimum(cost, 1.10 + 0.05 * perp_g), cost)
    #Block backward detouring and off-land pixels
    cost[proj_g < -3.0] = 1e4
    cost[~act_sub] = 1e5
    cost[ey_l, ex_l] = 0.2
    #Allow instant arrival onto valid targets (0.3 cost)
    cost[tgt_sub] = 0.3

    try:
      mcp = MCP_Geometric(cost, fully_connected=True)
      cum_c, _ = mcp.find_costs([(ey_l, ex_l)])
    except Exception:
      continue

    t_ys, t_xs = np.where(tgt_sub)
    t_costs = cum_c[t_ys, t_xs]
    valid_t = np.isfinite(t_costs) & (t_costs < 500.0)
    if not np.any(valid_t):
      continue
    #Slightly prefer snapping cleanly to outer rim (coastline/frame) when distance is similar
    eff_scores = t_costs[valid_t] * np.where(rim_sub[t_ys[valid_t], t_xs[valid_t]], 0.88, 1.0)
    best_i = int(np.argmin(eff_scores))
    v_idxs = np.where(valid_t)[0]
    pick = int(v_idxs[best_i])
    ty_l, tx_l = int(t_ys[pick]), int(t_xs[pick])

    try:
      path = mcp.traceback((ty_l, tx_l))
    except Exception:
      continue
    if len(path) < 2:
      continue

    #Evaluate path length & true image-evidence support (CRITICAL anti-Voronoi / anti-fake-bridge gate!)
    path_arr = np.asarray(path, dtype=np.int32)
    diffs = np.diff(path_arr, axis=0)
    path_len = float(np.sum(np.hypot(diffs[:, 0], diffs[:, 1])))
    if path_len < 2.0 or path_len > float(rad) * 1.18:
      continue

    pys, pxs = path_arr[:, 0], path_arr[:, 1]
    frac_occ = float(np.mean(bz_sub[pys, pxs]))
    frac_ev = float(np.mean(ev_sub[pys, pxs] >= 0.32))
    mean_c = float(cum_c[ty_l, tx_l]) / max(1.0, path_len)
    eucl_d = math.hypot(float(ty_l - ey_l), float(tx_l - ex_l))
    end_dot = (float(ty_l - ey_l) * dir_y + float(tx_l - ex_l) * dir_x) / max(1e-3, eucl_d)

    is_tiny_snap = bool(path_len <= 10.5 and end_dot >= math.cos(math.radians(52.0)))
    is_collinear_snap = bool(path_len <= 18.0 and end_dot >= math.cos(math.radians(22.0)) and (frac_ev >= 0.22 or frac_occ >= 0.18))
    is_occ_bridge = bool(frac_occ >= 0.30 and path_len <= float(ocr_max_gap) * 1.10 and mean_c <= (max_mean_cost + 0.30))
    is_ev_track = bool(path_len <= float(max_gap) * 1.15 and mean_c <= max_mean_cost and frac_ev >= 0.40)
    is_rim_snap = bool(rim_sub[ty_l, tx_l] and path_len <= 18.0 and end_dot >= math.cos(math.radians(48.0)))

    if not (is_tiny_snap or is_collinear_snap or is_occ_bridge or is_ev_track or is_rim_snap):
      continue

    #Commit geodesic bridge cleanly onto local_br and live_edges (so subsequent tips stop on it cleanly!)
    pts_g = np.column_stack((pxs + rx0, pys + ry0)).astype(np.int32)
    cv2.polylines(local_br, [pts_g], False, 1, 1)
    live_edges |= (local_br > 0)
    bridge_count += 1

  out_edges = (out_edges | (local_br > 0)) & active_alpha

  #Return statement
  return out_edges, (local_br > 0) & active_alpha, int(bridge_count)


def _bridge_local_endpoints_livewire(arg0_edges, arg1_outer_rim, arg2_active_alpha, arg3_lab_cie=None, arg4_max_gap_px=18, arg5_lab_barrier=22.0, arg6_block_mask=None, arg7_min_branch_px=8):
  """Compatibility shim delegating legacy local Live-Wire calls to `bridge_partial_closures_geodesic`."""
  caches_min = {"lab_cie": arg3_lab_cie} if arg3_lab_cie is not None else {}
  cfg_min = {"geodesic_max_gap_px": int(arg4_max_gap_px), "geodesic_min_branch_px": int(arg7_min_branch_px)}
  #Return statement
  return bridge_partial_closures_geodesic(arg0_edges, arg1_outer_rim, arg2_active_alpha, caches_min, arg4_bridge_zone=None, arg5_fill_boundaries=None, arg6_cfg=cfg_min)


def _prune_skeleton_spurs(arg0_skel, arg1_anchor_mask, arg2_max_sweeps=96):
  """Iteratively prunes 1-neighbour dangling spurs from a 1-px skeleton while preserving anchor & closed loops."""
  #Convert from parameters
  anchor = arg1_anchor_mask > 0
  max_sweeps = max(1, int(arg2_max_sweeps))
  skel = arg0_skel.copy()

  #Declare local instance variables.
  k_nb = np.array([[1, 1, 1], [1, 0, 1], [1, 1, 1]], dtype=np.uint8)
  pruned_total = 0

  #Guard clauses
  if not np.any(skel):
    #Return statement
    return skel, 0

  #Function body
  for _ in range(max_sweeps):
    nb = cv2.filter2D(skel.astype(np.uint8), -1, k_nb, borderType=cv2.BORDER_CONSTANT)
    tips = skel & (~anchor) & (nb <= 1)
    if not np.any(tips):
      break
    pruned_total += int(np.count_nonzero(tips))
    skel[tips] = False

  #Return statement
  return skel, pruned_total


def close_partial_edges_via_buffered_skeleton(arg0_red_mask, arg1_green_mask, arg2_yellow_mask, arg3_active_alpha, arg4_border_frame=None, arg5_cfg=None, arg6_symbol_mask=None):
  """Deprecated Voronoi-prone buffered skeleton closure — disabled by default in Harbinger v4.0 (strict passthrough)."""
  #Convert from parameters
  active_alpha = arg3_active_alpha > 0
  green_mask = ((arg1_green_mask > 0) & active_alpha) if arg1_green_mask is not None else np.zeros_like(active_alpha)
  red_mask = ((arg0_red_mask > 0) & active_alpha) if arg0_red_mask is not None else np.zeros_like(active_alpha)
  rg_init = red_mask | green_mask

  #Declare local instance variables.
  empty_b = np.zeros(active_alpha.shape[:2], dtype=bool)
  stats = {
    "buffer_closure_enabled": False,
    "buffer_closure_new_px": 0,
    "buffer_closure_pruned_px": 0,
    "buffer_closure_radii": [],
    "buffer_closure_skel_px": int(np.count_nonzero(rg_init)),
    "buffer_closure_sym_kept": 0,
    "buffer_closure_yellow_kept": 0,
    "buffer_closure_yellow_total": 0,
  }

  #Return statement — Never dilate OCR text blobs into Voronoi medial-axis tessellations!
  return rg_init, empty_b, stats


def detect_partial_closures(arg0_raw_strokes, arg1_closed_strokes, arg2_active_alpha, arg3_border_frame=None, arg4_atomic_id=None, arg5_min_branch_px=14):
  """Detects unresolved dangling border endpoints prior to spur pruning for mandatory visual audit."""
  #Convert from parameters
  active_alpha = arg2_active_alpha > 0
  atomic_id = arg4_atomic_id.astype(np.int32) if arg4_atomic_id is not None else None
  border_frame = arg3_border_frame
  closed_strokes = (arg1_closed_strokes > 0) & active_alpha
  min_branch_px = max(6, int(arg5_min_branch_px))
  raw_strokes = (arg0_raw_strokes > 0) & active_alpha

  #Declare local instance variables.
  ch, cw = active_alpha.shape[:2]
  endpoints = []

  #Guard clauses
  if not np.any(active_alpha) or not np.any(raw_strokes | closed_strokes):
    #Return statement
    return {"endpoints": [], "open_endpoint_count": 0, "unresolved_open_endpoints_in_adm": 0}

  #Function body
  pre_mask = (raw_strokes | closed_strokes) & active_alpha
  sk_raw = gco.fast_skeletonize(pre_mask) & active_alpha
  sk_closed = gco.fast_skeletonize(closed_strokes) & active_alpha if np.any(closed_strokes) else np.zeros((ch, cw), dtype=bool)
  k_nb = np.array([[1, 1, 1], [1, 0, 1], [1, 1, 1]], dtype=np.uint8)
  nb_raw = cv2.filter2D(sk_raw.astype(np.uint8), -1, k_nb, borderType=cv2.BORDER_CONSTANT)
  nb_closed = cv2.filter2D(sk_closed.astype(np.uint8), -1, k_nb, borderType=cv2.BORDER_CONSTANT)

  outer_rim = _build_outer_rim(active_alpha, border_frame)
  rim_zone = (cv2.dilate(outer_rim.astype(np.uint8), np.ones((5, 5), np.uint8)) > 0) if np.any(outer_rim) else np.zeros((ch, cw), dtype=bool)
  tgt_pts = np.argwhere((sk_closed | outer_rim) & active_alpha)
  tgt_tree = cKDTree(tgt_pts.astype(np.float64)) if len(tgt_pts) > 0 else None

  tip_coords = np.argwhere(sk_raw & (~rim_zone) & (nb_raw == 1))
  max_walk = min_branch_px * 3
  valid_tips = []
  for ty_raw, tx_raw in tip_coords:
    ey, ex = int(ty_raw), int(tx_raw)
    if sk_closed[ey, ex] and int(nb_closed[ey, ex]) >= 2:
      continue
    cy, cx, py, px = ey, ex, -1, -1
    walked = 0
    for _ in range(max_walk):
      moved = False
      for oy in (-1, 0, 1):
        for ox in (-1, 0, 1):
          if oy == 0 and ox == 0:
            continue
          ny, nx = cy + oy, cx + ox
          if 0 <= ny < ch and 0 <= nx < cw and sk_raw[ny, nx] and (ny, nx) != (py, px):
            py, px, cy, cx = cy, cx, ny, nx
            walked += 1
            moved = True
            break
        if moved:
          break
      if (not moved) or int(nb_raw[cy, cx]) >= 3:
        break
    if walked < min_branch_px:
      continue
    vy, vx = float(ey - cy), float(ex - cx)
    v_nrm = math.hypot(vy, vx)
    exit_ty, exit_tx = (vy / v_nrm, vx / v_nrm) if v_nrm >= 1.0 else (0.0, 0.0)
    valid_tips.append((ey, ex, walked, exit_tx, exit_ty))

  if valid_tips and tgt_tree is not None:
    k_q = min(12, len(tgt_pts))
    tip_q = np.array([(t[0], t[1]) for t in valid_tips], dtype=np.float64)
    dists_q, idxs_q = tgt_tree.query(tip_q, k=k_q, distance_upper_bound=96.0)
    if k_q == 1:
      dists_q = dists_q[:, None]
      idxs_q = idxs_q[:, None]
  else:
    dists_q = None
    idxs_q = None

  for tidx, (ey, ex, walked, exit_tx, exit_ty) in enumerate(valid_tips):
    near_pt = None
    near_dist = None
    if dists_q is not None:
      for dq_v, idx_t in zip(dists_q[tidx], idxs_q[tidx]):
        if not np.isfinite(dq_v) or int(idx_t) >= len(tgt_pts):
          continue
        if float(dq_v) <= 10.0:
          continue
        qy, qx = int(tgt_pts[int(idx_t)][0]), int(tgt_pts[int(idx_t)][1])
        near_pt = [qx, qy]
        near_dist = round(float(dq_v), 2)
        break

    seg_id = int(atomic_id[ey, ex]) if (atomic_id is not None and active_alpha[ey, ex]) else 0
    endpoints.append({
      "branch_len_px": int(walked),
      "exit_tangent": [round(exit_tx, 4), round(exit_ty, 4)],
      "id": len(endpoints) + 1,
      "inside_segment_id": seg_id,
      "nearest_target_dist_px": near_dist,
      "nearest_target_px": near_pt,
      "x": int(ex),
      "y": int(ey),
    })

  adm_count = sum(1 for ep in endpoints if int(ep["inside_segment_id"]) > 0)

  #Return statement
  return {
    "endpoints": endpoints,
    "open_endpoint_count": len(endpoints),
    "unresolved_open_endpoints_in_adm": int(adm_count),
  }
