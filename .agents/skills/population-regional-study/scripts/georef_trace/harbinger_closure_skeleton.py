"""Harbinger v3.3 buffered edge closure and morphological skeletonisation with contiguous R/Y/G region logic."""

import cv2
import numpy as np
from scipy import ndimage
from scipy.spatial import cKDTree
from skimage.morphology import skeletonize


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


def _select_bordering_regions(arg0_cand_mask, arg1_rg_mask, arg2_contact_px=4, arg3_max_area_px=12000):
  """Selects 8-connected candidate regions whose contiguous footprint borders red or green pixels."""
  #Convert from parameters
  cand_mask = arg0_cand_mask > 0
  contact_px = max(1, int(arg2_contact_px))
  max_area = max(32, int(arg3_max_area_px))
  rg_mask = arg1_rg_mask > 0

  #Declare local instance variables.
  ch, cw = cand_mask.shape[:2]

  #Guard clauses
  if not np.any(cand_mask) or not np.any(rg_mask):
    #Return statement
    return np.zeros((ch, cw), dtype=bool), 0, 0

  #Function body
  k_touch = cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (2 * contact_px + 1, 2 * contact_px + 1))
  rg_touch = cv2.dilate(rg_mask.astype(np.uint8), k_touch) > 0
  n_cc, lbl_cc, st_cc, _ = cv2.connectedComponentsWithStats(cand_mask.astype(np.uint8), connectivity=8)
  keep_cc = np.zeros(n_cc, dtype=bool)
  touch_ids = np.unique(lbl_cc[rg_touch])
  total_cc = max(0, int(n_cc) - 1)
  kept_cnt = 0
  for cid in touch_ids:
    if cid <= 0:
      continue
    area_c = int(st_cc[int(cid), cv2.CC_STAT_AREA])
    if 1 <= area_c <= max_area:
      keep_cc[int(cid)] = True
      kept_cnt += 1

  #Return statement
  return keep_cc[lbl_cc], kept_cnt, total_cc


def _collect_protected_face_poles(arg0_edges, arg1_outer_rim, arg2_active_alpha, arg3_min_face_area=60, arg4_min_inscribed_r=3.0):
  """Finds one interior pole pixel per already-closed face (`area >= min_face_area`, `dt_max >= min_inscribed_r`) so buffering never collapses it."""
  #Convert from parameters
  active_alpha = arg2_active_alpha > 0
  edges = arg0_edges > 0
  min_face_area = max(12, int(arg3_min_face_area))
  min_inscribed_r = max(1.0, float(arg4_min_inscribed_r))
  outer_rim = arg1_outer_rim > 0

  #Declare local instance variables.
  free_mask = active_alpha & (~(edges | outer_rim))
  poles = []

  #Guard clauses
  if not np.any(free_mask):
    #Return statement
    return poles

  #Function body
  n_f, lbl_f, st_f, _ = cv2.connectedComponentsWithStats(free_mask.astype(np.uint8), connectivity=4)
  for fid in range(1, n_f):
    area_f = int(st_f[fid, cv2.CC_STAT_AREA])
    if area_f < min_face_area:
      continue
    x0, y0, bw, bh = [int(v) for v in st_f[fid, :4]]
    sub = lbl_f[y0:y0 + bh, x0:x0 + bw] == fid
    pad_s = np.pad(sub, 1, mode="constant", constant_values=False)
    dt = ndimage.distance_transform_edt(pad_s)
    ry, rx = np.unravel_index(int(np.argmax(dt)), dt.shape)
    if float(dt[ry, rx]) < min_inscribed_r:
      continue
    py, px = y0 + max(0, ry - 1), x0 + max(0, rx - 1)
    if not free_mask[py, px]:
      ys_s, xs_s = np.where(sub)
      mid = len(ys_s) // 2
      py, px = y0 + int(ys_s[mid]), x0 + int(xs_s[mid])
    poles.append((int(py), int(px)))

  #Return statement
  return poles


def _fill_small_buffer_holes(arg0_buf, arg1_min_hole_px=64):
  """Fills small interior pinholes inside buffered R/Y/G clusters without closing real faces."""
  #Convert from parameters
  buf = arg0_buf > 0
  min_hole_px = max(8, int(arg1_min_hole_px))

  #Declare local instance variables.
  ch, cw = buf.shape[:2]
  holes = ~buf

  #Guard clauses
  if not np.any(holes):
    #Return statement
    return buf, 0

  #Function body
  n_h, lbl_h, st_h, _ = cv2.connectedComponentsWithStats(holes.astype(np.uint8), connectivity=4)
  fill_ids = np.zeros(n_h, dtype=bool)
  filled_cnt = 0
  for hid in range(1, n_h):
    hx, hy, hw, hh, ha = [int(v) for v in st_h[hid, :5]]
    touches_edge = (hx == 0) or (hy == 0) or ((hx + hw) >= cw) or ((hy + hh) >= ch)
    if (not touches_edge) and ha < min_hole_px:
      fill_ids[hid] = True
      filled_cnt += 1

  #Return statement
  return (buf | fill_ids[lbl_h]), filled_cnt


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
  """Buffers partial red/green edges + contiguous bordering yellow text/symbol regions to closure and skeletonises to 1-px seams."""
  #Convert from parameters
  active_alpha = arg3_active_alpha > 0
  border_frame = arg4_border_frame
  cfg = arg5_cfg or {}
  green_mask = ((arg1_green_mask > 0) & active_alpha) if arg1_green_mask is not None else np.zeros_like(active_alpha)
  red_mask = ((arg0_red_mask > 0) & active_alpha) if arg0_red_mask is not None else np.zeros_like(active_alpha)
  sym_cand = ((arg6_symbol_mask > 0) & active_alpha) if arg6_symbol_mask is not None else np.zeros_like(active_alpha)
  yellow_cand = ((arg2_yellow_mask > 0) & active_alpha) if arg2_yellow_mask is not None else np.zeros_like(active_alpha)

  #Initialise options
  enabled = bool(cfg.get("buffer_closure_enabled", True))
  include_sym = bool(cfg.get("buffer_closure_include_symbols", True))
  include_yel = bool(cfg.get("buffer_closure_include_yellow", True))
  max_sym_area = max(32, int(cfg.get("buffer_closure_max_symbol_area_px", 650)))
  max_yel_area = max(250, int(cfg.get("buffer_closure_max_yellow_area_px", 12000)))
  min_face_area = max(12, int(cfg.get("buffer_closure_min_face_area_px", 60)))
  min_hole_px = max(16, int(cfg.get("buffer_closure_min_hole_px", 64)))
  prune_spurs = bool(cfg.get("buffer_closure_prune_spurs", True))
  radius_px = max(0, min(28, int(cfg.get("buffer_closure_radius_px", 10))))
  raw_radii = cfg.get("buffer_closure_radii_px")
  yel_contact = max(1, min(16, int(cfg.get("buffer_closure_yellow_contact_px", 4))))

  #Declare local instance variables.
  ch, cw = active_alpha.shape[:2]
  empty_b = np.zeros((ch, cw), dtype=bool)
  rg_init = red_mask | green_mask
  stats = {
    "buffer_closure_enabled": bool(enabled),
    "buffer_closure_new_px": 0,
    "buffer_closure_pruned_px": 0,
    "buffer_closure_radii": [],
    "buffer_closure_skel_px": 0,
    "buffer_closure_sym_kept": 0,
    "buffer_closure_yellow_kept": 0,
    "buffer_closure_yellow_total": 0,
  }

  #Guard clauses
  if (not enabled) or radius_px <= 0 or (not np.any(active_alpha)) or (not np.any(rg_init)):
    #Return statement
    return rg_init, empty_b, stats

  #Function body
  if isinstance(raw_radii, (list, tuple)) and len(raw_radii) > 0:
    radii = [max(1, min(28, int(v))) for v in raw_radii]
  elif radius_px > 4:
    radii = [max(3, radius_px // 2), radius_px]
  else:
    radii = [radius_px]
  stats["buffer_closure_radii"] = list(radii)

  outer_rim = _build_outer_rim(active_alpha, border_frame)
  current_edges = rg_init.copy()
  skel_final = rg_init.copy()

  for rad in radii:
    if include_yel and np.any(yellow_cand):
      yel_act, yel_kept, yel_tot = _select_bordering_regions(yellow_cand, current_edges, yel_contact, max_yel_area)
      stats["buffer_closure_yellow_kept"] = int(yel_kept)
      stats["buffer_closure_yellow_total"] = int(yel_tot)
    else:
      yel_act = empty_b
    if include_sym and np.any(sym_cand):
      sym_act, sym_kept, _ = _select_bordering_regions(sym_cand, current_edges, yel_contact, max_sym_area)
      stats["buffer_closure_sym_kept"] = int(sym_kept)
    else:
      sym_act = empty_b

    poles = _collect_protected_face_poles(
      current_edges, outer_rim, active_alpha, min_face_area, arg4_min_inscribed_r=max(2.5, 0.30 * float(rad))
    )
    seed_int = (current_edges | yel_act | sym_act) & active_alpha
    k_disk = cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (2 * rad + 1, 2 * rad + 1))
    buf_int = (cv2.dilate(seed_int.astype(np.uint8), k_disk) > 0) & active_alpha
    eff_min_hole = max(min_hole_px, int(round(1.8 * rad * rad)))
    buf_int, _ = _fill_small_buffer_holes(buf_int, eff_min_hole)

    #Restore protected interior poles so buffering never swallows already-closed polygons
    for py, px in poles:
      ya, yb = max(0, py - 1), min(ch, py + 2)
      xa, xb = max(0, px - 1), min(cw, px + 2)
      buf_int[ya:yb, xa:xb] = False

    skel_int = (skeletonize(buf_int) > 0) & active_alpha
    rim_hit = outer_rim & buf_int
    if np.any(rim_hit) and np.any(skel_int):
      #Snap open skeleton tips (or direct rim-touching seeds) straight to nearest buffered outer_rim pixel (zero V-triangles)
      k_nb8 = np.array([[1, 1, 1], [1, 0, 1], [1, 1, 1]], dtype=np.uint8)
      nb_int = cv2.filter2D(skel_int.astype(np.uint8), -1, k_nb8, borderType=cv2.BORDER_CONSTANT)
      tip_pts = np.argwhere(skel_int & (~outer_rim) & (nb_int <= 1))
      rim_pts = np.argwhere(rim_hit)
      if len(tip_pts) > 0 and len(rim_pts) > 0:
        rim_tree = cKDTree(rim_pts.astype(np.float64))
        max_snap = float(rad + 4)
        _, lbl_b, _, _ = cv2.connectedComponentsWithStats(buf_int.astype(np.uint8), connectivity=8)
        skel_u8 = skel_int.astype(np.uint8)
        for ty, tx in tip_pts:
          d_r, idx_r = rim_tree.query((float(ty), float(tx)))
          if float(d_r) <= max_snap:
            ry, rx = int(rim_pts[idx_r][0]), int(rim_pts[idx_r][1])
            if int(lbl_b[int(ty), int(tx)]) == int(lbl_b[ry, rx]):
              cv2.line(skel_u8, (int(tx), int(ty)), (rx, ry), 1, 1)
        skel_int = (skel_u8 > 0) & active_alpha

    skel = (skel_int | outer_rim) & active_alpha
    if prune_spurs:
      skel, pruned_n = _prune_skeleton_spurs(skel, outer_rim, arg2_max_sweeps=max(96, 8 * rad))
      stats["buffer_closure_pruned_px"] += int(pruned_n)

    skel_final = skel
    current_edges = current_edges | (skel & (~outer_rim))

  new_bridges = skel_final & (~rg_init) & (~outer_rim) & active_alpha
  stats["buffer_closure_new_px"] = int(np.count_nonzero(new_bridges))
  stats["buffer_closure_skel_px"] = int(np.count_nonzero(skel_final))

  #Return statement
  return (skel_final & active_alpha), new_bridges, stats
