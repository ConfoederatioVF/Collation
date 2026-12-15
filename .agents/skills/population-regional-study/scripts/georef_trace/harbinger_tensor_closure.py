"""Harbinger v5.0 2D Stick Tensor Voting, Euler Elastica & denoised-base geodesic partial-closure engine."""

import math
import os
import sys

import cv2
import numpy as np
from scipy.spatial import cKDTree
from skimage.graph import MCP_Geometric

TRACE_DIR = os.path.dirname(os.path.abspath(__file__))
if TRACE_DIR not in sys.path:
  sys.path.insert(0, TRACE_DIR)

import georef_compute_opt as gco  # noqa: E402


def _build_denoised_evidence_map(arg0_den_caches, arg1_active_alpha, arg2_text_glyph_mask=None, arg3_fill_boundaries=None):
  """Computes clean [0, 1] denoised multi-channel line evidence with OCR glyph footprints strictly zeroed out."""
  #Convert from parameters
  active_alpha = arg1_active_alpha > 0
  den_caches = arg0_den_caches or {}
  fill_b = ((arg3_fill_boundaries > 0) & active_alpha) if arg3_fill_boundaries is not None else None
  txt_gl = ((arg2_text_glyph_mask > 0) & active_alpha) if arg2_text_glyph_mask is not None else None

  #Declare local instance variables.
  ch, cw = active_alpha.shape[:2]
  ev_global = np.zeros((ch, cw), dtype=np.float32)

  #Function body — Adaptive noise-floor subtraction so noisy halftone scans (GHW/Westermann) score 0.0 on flat paper!
  colour_ridge = den_caches.get("colour_ridge_resp", den_caches.get("ridge_resp"))
  bi_sym = den_caches.get("ridge_bi_sym", den_caches.get("ridge_bilateral"))
  bh_ms = den_caches.get("blackhat_ms")
  aa_ds = active_alpha[::2, ::2]
  has_ds = bool(np.any(aa_ds))
  p60_cr = float(np.percentile(colour_ridge[::2, ::2][aa_ds], 60)) if (colour_ridge is not None and has_ds) else 0.0
  p60_bs = float(np.percentile(bi_sym[::2, ::2][aa_ds], 60)) if (bi_sym is not None and has_ds) else 0.0
  p60_bh = float(np.percentile(bh_ms[::2, ::2][aa_ds], 60)) if (bh_ms is not None and has_ds) else 0.0

  floor_cr = max(0.08, 2.20 * p60_cr)
  floor_bs = max(4.5, 1.75 * p60_bs)
  floor_bh = max(9.0, 1.80 * p60_bh)
  if colour_ridge is not None:
    ev_global = np.maximum(ev_global, np.clip((colour_ridge - floor_cr) / max(0.28, 0.42 - floor_cr), 0.0, 1.0).astype(np.float32))
  if bi_sym is not None:
    ev_global = np.maximum(ev_global, 0.85 * np.clip((bi_sym - floor_bs) / max(11.0, floor_bs * 0.90), 0.0, 1.0).astype(np.float32))
  if bh_ms is not None:
    ev_global = np.maximum(ev_global, 0.65 * np.clip((bh_ms - floor_bh) / max(18.0, floor_bh * 0.85), 0.0, 1.0).astype(np.float32))
  if fill_b is not None and np.any(fill_b):
    ev_global = np.maximum(ev_global, 0.88 * fill_b.astype(np.float32))

  #CRITICAL Harbinger v5.0 anti-OCR-snapping invariant: zero out evidence over erased glyph footprints
  if txt_gl is not None and np.any(txt_gl):
    txt_excl = cv2.dilate(txt_gl.astype(np.uint8), np.ones((3, 3), np.uint8)) > 0
    ev_global[txt_excl] = 0.0
  ev_global[~active_alpha] = 0.0

  #Return statement
  return ev_global


def _extract_open_tips(arg0_edges, arg1_outer_rim, arg2_active_alpha, arg3_den_caches, arg4_min_branch=6, arg5_max_tips=500):
  """Extracts ALL genuine open skeleton endpoints (including near-coast tips not yet 8-connected to `outer_rim`)."""
  #Convert from parameters
  active_alpha = arg2_active_alpha > 0
  den_caches = arg3_den_caches or {}
  edges = (arg0_edges > 0) & active_alpha
  max_tips = max(60, int(arg5_max_tips))
  min_branch = max(3, int(arg4_min_branch))
  outer_rim = (arg1_outer_rim > 0) & active_alpha

  #Declare local instance variables.
  ch, cw = edges.shape[:2]
  tips = []

  #Guard clauses
  if not np.any(edges):
    #Return statement
    return tips, np.zeros((ch, cw), dtype=bool), np.zeros((ch, cw), dtype=np.int32)

  #Function body — Prune tiny 1-3 px skeleton barbs near branch points so thick junctions don't spawn fake tips
  sk = gco.fast_skeletonize(edges) & active_alpha
  if not np.any(sk):
    #Return statement
    return tips, sk, np.zeros((ch, cw), dtype=np.int32)

  k_nb = np.array([[1, 1, 1], [1, 0, 1], [1, 1, 1]], dtype=np.uint8)
  orig_br = sk & (cv2.filter2D(sk.astype(np.uint8), -1, k_nb, borderType=cv2.BORDER_CONSTANT) >= 3)
  if np.any(orig_br):
    near_br = cv2.dilate(orig_br.astype(np.uint8), np.ones((9, 9), np.uint8)) > 0
    for _ in range(3):
      nb_p = cv2.filter2D(sk.astype(np.uint8), -1, k_nb, borderType=cv2.BORDER_CONSTANT)
      barbs = sk & (nb_p == 1) & near_br & (~orig_br)
      if not np.any(barbs):
        break
      sk[barbs] = False

  nb = cv2.filter2D(sk.astype(np.uint8), -1, k_nb, borderType=cv2.BORDER_CONSTANT)
  #CRITICAL Harbinger v5.1 fix: exclude ONLY tips ALREADY ON outer_rim itself (NOT 1 px off!) so 4-conn flood-fill NEVER leaks along outer_rim!
  raw_tips = np.argwhere(sk & (~outer_rim) & (nb == 1))
  if len(raw_tips) == 0:
    #Return statement
    return tips, sk, np.zeros((ch, cw), dtype=np.int32)

  _, lbl_cc, _, _ = cv2.connectedComponentsWithStats(edges.astype(np.uint8), connectivity=8)
  lab_cie = den_caches.get("lab_cie")
  bg_drop = den_caches.get("bg_lum_drop")

  walk_cap = max(16, min_branch + 10)
  for ty_raw, tx_raw in raw_tips:
    ey, ex = int(ty_raw), int(tx_raw)
    cy, cx, py, px = ey, ex, -1, -1
    walk_pts = [(ey, ex)]
    for _ in range(walk_cap):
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
      if (not moved) or int(nb[cy, cx]) >= 3:
        break
    b_len = len(walk_pts) - 1
    if b_len < min_branch:
      continue

    #Smoothed tangent from tip back to mid/far tail along skeleton
    p_near = walk_pts[0]
    idx_tail = min(b_len, max(5, min(14, b_len)))
    p_tail = walk_pts[idx_tail]
    vy, vx = float(p_near[0] - p_tail[0]), float(p_near[1] - p_tail[1])
    vn = math.hypot(vy, vx)
    if vn < 1.0:
      continue
    dir_y, dir_x = vy / vn, vx / vn

    #Sample local border CIELAB colour strictly along walked skeleton tail on denoised base
    if lab_cie is not None:
      s_pts = walk_pts[:min(8, len(walk_pts))]
      t_lab = np.median(np.array([lab_cie[pt[0], pt[1]] for pt in s_pts], dtype=np.float32), axis=0)
      t_drop = float(np.median([bg_drop[pt[0], pt[1]] for pt in s_pts])) if bg_drop is not None else 10.0
    else:
      t_lab = np.zeros(3, dtype=np.float32)
      t_drop = 10.0

    tips.append({
      "b_len": b_len,
      "comp_id": int(lbl_cc[ey, ex]),
      "dir_x": dir_x,
      "dir_y": dir_y,
      "drop": t_drop,
      "ex": ex,
      "ey": ey,
      "lab": t_lab,
      "walk_pts": walk_pts,
    })

  tips.sort(key=lambda t: -int(t["b_len"]))
  if len(tips) > max_tips:
    tips = tips[:max_tips]

  #Return statement
  return tips, sk, lbl_cc


def compute_stick_tensor_voting_field(arg0_tips, arg1_shape, arg2_sigma=22.0):
  """Computes Guy-Medioni 2D Stick Tensor Voting curve saliency S_tv = lambda1 - lambda2 across open border gaps."""
  #Convert from parameters
  ch, cw = int(arg1_shape[0]), int(arg1_shape[1])
  sigma = max(8.0, float(arg2_sigma))
  tips = arg0_tips or []

  #Declare local instance variables.
  s_tv = np.zeros((ch, cw), dtype=np.float32)

  #Guard clauses
  if len(tips) == 0 or ch < 8 or cw < 8:
    #Return statement
    return s_tv

  #Function body — Vectorised osculating-circle stick tensor accumulation around each open border tip
  rad = min(40, max(12, int(round(1.65 * sigma))))
  t_yy = np.zeros((ch, cw), dtype=np.float32)
  t_yx = np.zeros((ch, cw), dtype=np.float32)
  t_xx = np.zeros((ch, cw), dtype=np.float32)
  inv_sig2 = 1.0 / (sigma * sigma)
  c_curv = 0.28 * sigma * sigma
  max_ang = math.radians(46.0)

  for tip in tips:
    ey, ex = int(tip["ey"]), int(tip["ex"])
    ty, tx = float(tip["dir_y"]), float(tip["dir_x"])
    ry0, ry1 = max(0, ey - rad), min(ch, ey + rad + 1)
    rx0, rx1 = max(0, ex - rad), min(cw, ex + rad + 1)
    sh, sw = ry1 - ry0, rx1 - rx0
    yy, xx = np.mgrid[0:sh, 0:sw].astype(np.float32)
    dy = yy - float(ey - ry0)
    dx = xx - float(ex - rx0)
    r_len = np.hypot(dy, dx)
    #Forward projection along exit tangent (ty, tx) & signed perpendicular offset
    proj = dy * ty + dx * tx
    perp = dx * ty - dy * tx
    in_cone = (r_len >= 1.5) & (r_len <= float(rad)) & (proj > 0.0)
    if not np.any(in_cone):
      continue
    theta = np.arctan2(perp[in_cone], proj[in_cone])
    ang_ok = np.abs(theta) <= max_ang
    if not np.any(ang_ok):
      continue
    iy_loc, ix_loc = np.where(in_cone)
    iy_loc = iy_loc[ang_ok]
    ix_loc = ix_loc[ang_ok]
    r_v = r_len[iy_loc, ix_loc]
    th_v = theta[ang_ok]
    sin_th = np.sin(th_v)
    #Osculating circle arc length s and curvature kappa (Guy & Medioni 1996)
    s_arc = np.where(np.abs(th_v) > 1e-3, (r_v * th_v) / np.where(np.abs(sin_th) > 1e-4, sin_th, 1.0), r_v)
    kappa = (2.0 * sin_th) / np.maximum(1.0, r_v)
    df = np.exp(-((s_arc * s_arc) + c_curv * (kappa * kappa)) * inv_sig2).astype(np.float32)
    #Predicted tangent rotates by 2*theta along osculating circle -> stick normal rotates by 2*theta
    base_ang = math.atan2(ty, tx)
    pred_tang_ang = base_ang - 2.0 * th_v
    nx_v = -np.sin(pred_tang_ang)
    ny_v = np.cos(pred_tang_ang)
    t_yy[ry0 + iy_loc, rx0 + ix_loc] += df * (ny_v * ny_v)
    t_yx[ry0 + iy_loc, rx0 + ix_loc] += df * (ny_v * nx_v)
    t_xx[ry0 + iy_loc, rx0 + ix_loc] += df * (nx_v * nx_v)

  #Stick saliency lambda1 - lambda2 = sqrt((T_yy - T_xx)^2 + 4 * T_yx^2), smoothly saturating at 1.0
  sal_raw = np.sqrt((t_yy - t_xx) ** 2 + 4.0 * (t_yx ** 2)).astype(np.float32)
  s_tv = np.clip(sal_raw / 1.35, 0.0, 1.0).astype(np.float32)

  #Return statement
  return s_tv


def _hermite_tube_distance(arg0_shape, arg1_p0, arg2_t0, arg3_p1, arg4_t1):
  """Computes EDT distance to the cubic Hermite elastica guide curve between two facing tips."""
  sh, sw = int(arg0_shape[0]), int(arg0_shape[1])
  y0, x0 = float(arg1_p0[0]), float(arg1_p0[1])
  y1, x1 = float(arg3_p1[0]), float(arg3_p1[1])
  dist = math.hypot(y1 - y0, x1 - x0)
  guide = np.zeros((sh, sw), dtype=np.uint8)
  if dist < 4.0:
    cv2.line(guide, (int(np.clip(round(x0), 0, sw - 1)), int(np.clip(round(y0), 0, sh - 1))), (int(np.clip(round(x1), 0, sw - 1)), int(np.clip(round(y1), 0, sh - 1))), 1, 1)
  else:
    sc_t = 0.38 * dist
    m0y, m0x = float(arg2_t0[0]) * sc_t, float(arg2_t0[1]) * sc_t
    m1y, m1x = (-float(arg4_t1[0])) * sc_t, (-float(arg4_t1[1])) * sc_t
    n_seg = max(6, min(28, int(math.ceil(dist / 3.0))))
    pts_g = []
    for t_v in np.linspace(0.0, 1.0, n_seg + 1):
      t2, t3 = t_v * t_v, t_v * t_v * t_v
      py = (2.0 * t3 - 3.0 * t2 + 1.0) * y0 + (t3 - 2.0 * t2 + t_v) * m0y + (-2.0 * t3 + 3.0 * t2) * y1 + (t3 - t2) * m1y
      px = (2.0 * t3 - 3.0 * t2 + 1.0) * x0 + (t3 - 2.0 * t2 + t_v) * m0x + (-2.0 * t3 + 3.0 * t2) * x1 + (t3 - t2) * m1x
      pts_g.append([int(np.clip(round(px), 0, sw - 1)), int(np.clip(round(py), 0, sh - 1))])
    cv2.polylines(guide, [np.array(pts_g, dtype=np.int32)], False, 1, 1)
  return cv2.distanceTransform((guide == 0).astype(np.uint8), cv2.DIST_L2, 3)


def _route_pair_elastica_geodesic(arg0_ti, arg1_tj, arg2_active_alpha, arg3_live_edges, arg4_ev_global, arg5_s_tv, arg6_bridge_zone):
  """Routes an Elastica + Tensor-Voting + denoised-evidence geodesic between two facing border tips."""
  ch, cw = arg2_active_alpha.shape[:2]
  y0, x0 = int(arg0_ti["ey"]), int(arg0_ti["ex"])
  y1, x1 = int(arg1_tj["ey"]), int(arg1_tj["ex"])
  pad = 12
  ry0, ry1 = max(0, min(y0, y1) - pad), min(ch, max(y0, y1) + pad + 1)
  rx0, rx1 = max(0, min(x0, x1) - pad), min(cw, max(x0, x1) + pad + 1)
  sh, sw = ry1 - ry0, rx1 - rx0
  if sh * sw > 45000:
    return None

  sy0, sx0 = y0 - ry0, x0 - rx0
  sy1, sx1 = y1 - ry0, x1 - rx0
  act_sub = arg2_active_alpha[ry0:ry1, rx0:rx1]
  edg_sub = arg3_live_edges[ry0:ry1, rx0:rx1]
  ev_sub = arg4_ev_global[ry0:ry1, rx0:rx1]
  tv_sub = arg5_s_tv[ry0:ry1, rx0:rx1]
  bz_sub = arg6_bridge_zone[ry0:ry1, rx0:rx1]
  d_guide = _hermite_tube_distance((sh, sw), (sy0, sx0), (arg0_ti["dir_y"], arg0_ti["dir_x"]), (sy1, sx1), (arg1_tj["dir_y"], arg1_tj["dir_x"]))

  #Low cost along denoised residual border ridge + tensor voting + Hermite tube; high penalty off-corridor or crossing unrelated walls
  cost = (
    3.6
    - 2.3 * ev_sub
    - 0.85 * tv_sub
    + 0.24 * np.minimum(24.0, d_guide)
  ).astype(np.float32)
  occ_in = bz_sub & (d_guide <= 8.0)
  cost = np.where(occ_in, np.minimum(cost, 1.05 + 0.16 * d_guide), cost)

  #Block crossing unrelated walls midway (allow small 3-px halo right around the two endpoints)
  yy, xx = np.mgrid[0:sh, 0:sw].astype(np.float32)
  near_ends = (((yy - sy0) ** 2 + (xx - sx0) ** 2) <= 12.0) | (((yy - sy1) ** 2 + (xx - sx1) ** 2) <= 12.0)
  cost[edg_sub & (~near_ends)] = 80.0
  cost[~act_sub] = 1e5
  cost[sy0, sx0] = 0.2
  cost[sy1, sx1] = 0.2

  try:
    mcp = MCP_Geometric(cost, fully_connected=True)
    cum_c, _ = mcp.find_costs([(sy0, sx0)])
    end_cost = float(cum_c[sy1, sx1])
    if not np.isfinite(end_cost) or end_cost >= 75.0 * 3.0:
      return None
    path = mcp.traceback((sy1, sx1))
  except Exception:
    return None

  if len(path) < 2:
    return None
  arr = np.asarray(path, dtype=np.int32)
  diffs = np.diff(arr, axis=0)
  path_len = float(np.sum(np.hypot(diffs[:, 0], diffs[:, 1])))
  pys, pxs = arr[:, 0], arr[:, 1]
  #Reject if path had to punch across an unrelated wall
  if len(pys) > 6 and np.any(edg_sub[pys[3:-3], pxs[3:-3]] & (~near_ends[pys[3:-3], pxs[3:-3]])):
    return None
  frac_ev = float(np.mean(ev_sub[pys, pxs] >= 0.30))
  frac_occ = float(np.mean(bz_sub[pys, pxs]))
  mean_tv = float(np.mean(tv_sub[pys, pxs]))
  mean_c = end_cost / max(1.0, path_len)
  pts_g = np.column_stack((pxs + rx0, pys + ry0)).astype(np.int32)

  #Return statement
  return {
    "frac_ev": frac_ev,
    "frac_occ": frac_occ,
    "mean_c": mean_c,
    "mean_tv": mean_tv,
    "path_len": path_len,
    "pts_xy": pts_g,
  }


def close_partial_closures_v5(arg0_edges, arg1_outer_rim, arg2_active_alpha, arg3_den_caches, arg4_bridge_zone=None, arg5_text_glyph_mask=None, arg6_fill_boundaries=None, arg7_cfg=None):
  """Two-pass Stick Tensor Voting + Elastica + Denoised-Base Geodesic partial closure (cross-colour T-junctions & zero OCR snap)."""
  #Convert from parameters
  active_alpha = arg2_active_alpha > 0
  bridge_zone = ((arg4_bridge_zone > 0) & active_alpha) if arg4_bridge_zone is not None else np.zeros_like(active_alpha)
  cfg = arg7_cfg or {}
  den_caches = arg3_den_caches or {}
  edges = (arg0_edges > 0) & active_alpha
  fill_b = ((arg6_fill_boundaries > 0) & active_alpha) if arg6_fill_boundaries is not None else None
  outer_rim = (arg1_outer_rim > 0) & active_alpha
  txt_gl = ((arg5_text_glyph_mask > 0) & active_alpha) if arg5_text_glyph_mask is not None else None

  #Initialise options
  dash_gap = max(10, int(cfg.get("dash_gap_max_px", 28)))
  max_gap = max(10, min(64, int(cfg.get("geodesic_max_gap_px", cfg.get("local_livewire_max_gap_px", 32)))))
  max_mean_cost = float(cfg.get("geodesic_max_mean_cost", 2.15))
  max_tips = max(650, int(cfg.get("geodesic_max_tips", 650)))
  min_branch = max(4, min(7, int(cfg.get("geodesic_min_branch_px", cfg.get("local_livewire_min_branch_px", 6)))))
  ocr_max_gap = max(max_gap + 12, min(92, int(cfg.get("geodesic_ocr_max_gap_px", 64))))

  #Declare local instance variables.
  ch, cw = edges.shape[:2]
  local_br = np.zeros((ch, cw), dtype=np.uint8)
  out_edges = edges.copy()
  stats = {"coast_snaps": 0, "pair_bridges": 0, "t_junction_snaps": 0, "total_bridges": 0}

  #Guard clauses
  if not np.any(edges) or not np.any(active_alpha):
    #Return statement
    return out_edges, local_br > 0, stats

  #Function body — Precompute clean denoised evidence map ONCE (with text glyphs strictly zeroed out!)
  ev_global = _build_denoised_evidence_map(den_caches, active_alpha, txt_gl, fill_b)
  live_edges = edges.copy()
  cos_pair_min = math.cos(math.radians(54.0))
  cos_fwd_t = math.cos(math.radians(56.0))
  lab_cie = den_caches.get("lab_cie")

  for pass_idx in range(3):
    tips, _, _ = _extract_open_tips(live_edges, outer_rim, active_alpha, den_caches, arg4_min_branch=min_branch, arg5_max_tips=max_tips)
    if len(tips) == 0:
      break

    s_tv = compute_stick_tensor_voting_field(tips, (ch, cw), arg2_sigma=min(28.0, max(20.0, float(max_gap) * 0.85)))
    closed_tips = set()
    pass_commits = 0

    #Phase 1: Tip-to-Tip Elastica + Tensor-Voting Pair Completion (Elder & Zucker 1996)
    if len(tips) >= 2:
      tip_pts = np.array([(t["ey"], t["ex"]) for t in tips], dtype=np.float64)
      tip_tree = cKDTree(tip_pts)
      pair_cands = []
      pair_r = float(min(ocr_max_gap, max(max_gap + 22, 36, int(round(dash_gap * 2.3)))))
      for i, j in tip_tree.query_pairs(r=pair_r):
        ti, tj = tips[i], tips[j]
        dy, dx = float(tj["ey"] - ti["ey"]), float(tj["ex"] - ti["ex"])
        d = math.hypot(dy, dx)
        if d < 1.2:
          continue
        #Allow same-component loop closure ONLY if gap is bounded (closes broken border loops!)
        if ti["comp_id"] == tj["comp_id"] and d > max(28.0, float(max_gap)):
          continue
        vy, vx = dy / d, dx / d
        dot_i = ti["dir_y"] * vy + ti["dir_x"] * vx
        dot_j = tj["dir_y"] * (-vy) + tj["dir_x"] * (-vx)
        if dot_i < cos_pair_min or dot_j < cos_pair_min:
          continue
        s0 = ti["dir_x"] * vy - ti["dir_y"] * vx
        s1 = vx * (-tj["dir_y"]) - vy * (-tj["dir_x"])
        inflect = abs(s0 - s1)
        #Multi-colour tolerant compatibility: matching colour OR both dark/grey strokes (never blocks slightly shaded grey lines!)
        lab_d = float(np.linalg.norm(ti["lab"] - tj["lab"]))
        col_ok = (lab_d <= 34.0) or (ti["drop"] >= 6.0 and tj["drop"] >= 6.0)
        if not col_ok and d > 18.0:
          continue
        #Fast chord occlusion / evidence pre-check before running MCP_Geometric
        n_ck = max(4, int(math.ceil(d / 2.0)))
        ys_ck = np.clip(np.round(np.linspace(ti["ey"], tj["ey"], n_ck)).astype(np.int32), 0, ch - 1)
        xs_ck = np.clip(np.round(np.linspace(ti["ex"], tj["ex"], n_ck)).astype(np.int32), 0, cw - 1)
        if not bool(np.all(active_alpha[ys_ck, xs_ck])):
          continue
        chord_occ = float(np.mean(bridge_zone[ys_ck, xs_ck]))
        chord_ev = float(np.mean(ev_global[ys_ck, xs_ck] >= 0.25))
        chord_tv = float(np.mean(s_tv[ys_ck, xs_ck]))
        #Reject S-bends in open space; allow mild meandering S-curves ONLY inside short high-occlusion OCR/symbol gaps where both tips face each other!
        is_occ_meander = bool(chord_occ >= 0.55 and d <= 32.0 and dot_i >= 0.72 and dot_j >= 0.72 and abs(s0) <= 0.65 and abs(s1) <= 0.65 and inflect <= 1.05)
        is_s_bend = bool((s0 * s1) < -0.06 and inflect > 0.55)
        if (not is_occ_meander) and (is_s_bend or inflect > 0.84):
          continue
        if (not is_occ_meander) and inflect > 0.62 and (chord_occ < 0.45 or chord_tv < 0.40 or d > 30.0):
          continue
        if d > max(24.0, float(max_gap)) and chord_occ < 0.16 and chord_ev < 0.22 and (d > float(dash_gap) * 2.1 or dot_i < 0.78 or dot_j < 0.78):
          continue
        #Euler Elastica proxy energy discounted by denoised evidence, tensor voting & OCR occlusion
        e_score = d * (1.0 + 1.10 * (2.0 - dot_i - dot_j) + 1.40 * inflect) * (1.0 - 0.35 * min(1.0, chord_ev + 0.5 * chord_tv)) * (0.78 if chord_occ >= 0.20 else 1.0)
        pair_cands.append((e_score, i, j, d, dot_i, dot_j, inflect, col_ok))

      pair_cands.sort(key=lambda t: t[0])
      for _, i, j, d_ij, dot_i, dot_j, inflect, col_ok in pair_cands:
        if i in closed_tips or j in closed_tips:
          continue
        routed = _route_pair_elastica_geodesic(tips[i], tips[j], active_alpha, live_edges, ev_global, s_tv, bridge_zone)
        if routed is None:
          continue
        p_len = routed["path_len"]
        if p_len > max(float(max_gap) * 1.25, d_ij * 1.45, 16.0):
          continue
        is_short_col = bool((p_len <= 15.5 and dot_i >= 0.80 and dot_j >= 0.80 and inflect <= 0.44) or (col_ok and p_len <= 24.0 and dot_i >= 0.86 and dot_j >= 0.86 and inflect <= 0.28 and (routed["frac_ev"] >= 0.14 or routed["frac_occ"] >= 0.12 or routed["mean_tv"] >= 0.45)))
        is_occ_ok = bool(routed["frac_occ"] >= 0.20 and p_len <= min(56.0, float(ocr_max_gap)) and dot_i >= 0.66 and dot_j >= 0.66 and (inflect <= 0.48 or (routed["frac_occ"] >= 0.55 and p_len <= 34.0 and dot_i >= 0.72 and dot_j >= 0.72 and (routed["mean_tv"] >= 0.40 or inflect <= 1.05))))
        is_ev_ok = bool(routed["frac_ev"] >= 0.38 and p_len <= max(28.0, float(max_gap) * 1.20) and routed["mean_c"] <= (max_mean_cost + 0.10))
        lab_ij = float(np.linalg.norm(tips[i]["lab"] - tips[j]["lab"]))
        is_tv_dash = bool(col_ok and lab_ij <= 28.0 and p_len <= float(dash_gap) * 1.65 and dot_i >= 0.84 and dot_j >= 0.84 and inflect <= 0.28 and routed["mean_tv"] >= 0.28)
        if not (is_short_col or is_occ_ok or is_ev_ok or is_tv_dash):
          continue
        cv2.polylines(local_br, [routed["pts_xy"]], False, 1, 1)
        live_edges |= (local_br > 0)
        closed_tips.add(i)
        closed_tips.add(j)
        stats["pair_bridges"] += 1
        stats["total_bridges"] += 1
        pass_commits += 1

    #Phase 2: Tip-to-Coastline (`outer_rim`) & Cross-Colour Tip-to-Wall T-Junction Snaps via MCP_Geometric on `den_caches + S_tv`
    tgt_pts_all = np.argwhere((live_edges | outer_rim) & active_alpha)
    tgt_tree = cKDTree(tgt_pts_all.astype(np.float64)) if len(tgt_pts_all) > 0 else None

    for idx_t, tip in enumerate(tips):
      if idx_t in closed_tips:
        continue
      ey, ex = int(tip["ey"]), int(tip["ex"])
      dir_y, dir_x = float(tip["dir_y"]), float(tip["dir_x"])
      walk_pts = tip["walk_pts"]

      #Skip if already hit by a Phase-1 or earlier Phase-2 bridge
      ya_c, yb_c = max(0, ey - 2), min(ch, ey + 3)
      xa_c, xb_c = max(0, ex - 2), min(cw, ex + 3)
      if np.any(local_br[ya_c:yb_c, xa_c:xb_c] > 0):
        continue

      #Check whether an erased-glyph/symbol/river occlusion lies directly in front of this tip (within 8 px)
      ahead_occ = False
      for stp in range(1, min(9, max_gap) + 1):
        py_p = int(np.clip(round(ey + dir_y * stp), 0, ch - 1))
        px_p = int(np.clip(round(ex + dir_x * stp), 0, cw - 1))
        if bridge_zone[py_p, px_p]:
          ahead_occ = True
          break

      rad = min(38, ocr_max_gap) if ahead_occ else min(30, max_gap)
      if tgt_tree is not None:
        near_n = tgt_tree.query_ball_point((float(ey), float(ex)), r=float(rad))
        if len(near_n) <= len(walk_pts):
          continue

      ry0, ry1 = max(0, ey - rad), min(ch, ey + rad + 1)
      rx0, rx1 = max(0, ex - rad), min(cw, ex + rad + 1)
      sh, sw = ry1 - ry0, rx1 - rx0
      ey_l, ex_l = ey - ry0, ex - rx0

      act_sub = active_alpha[ry0:ry1, rx0:rx1]
      rim_sub = outer_rim[ry0:ry1, rx0:rx1]
      edg_sub = live_edges[ry0:ry1, rx0:rx1]
      bz_sub = bridge_zone[ry0:ry1, rx0:rx1]
      ev_sub = ev_global[ry0:ry1, rx0:rx1]
      tv_sub = s_tv[ry0:ry1, rx0:rx1]

      yy, xx = np.mgrid[0:sh, 0:sw].astype(np.float32)
      dy_g = yy - float(ey_l)
      dx_g = xx - float(ex_l)
      dist_g = np.hypot(dy_g, dx_g)
      proj_g = dy_g * dir_y + dx_g * dir_x
      perp_g = np.abs(dy_g * dir_x - dx_g * dir_y)
      fwd_cos = proj_g / np.maximum(1e-3, dist_g)

      #Exclude tip's own walked tail so we never self-loop on the same stroke
      self_excl = dist_g <= 2.2
      for wy_t, wx_t in walk_pts[1:14]:
        ly_t, lx_t = wy_t - ry0, wx_t - rx0
        if 0 <= ly_t < sh and 0 <= lx_t < sw:
          self_excl |= ((yy - ly_t) ** 2 + (xx - lx_t) ** 2) <= 10.5

      other_edg = edg_sub & (~self_excl)
      #Allow rim snap even at distance 1.0 px (closes 1-2 px coastline leaks onto outer_rim itself!) and T-junction snaps >= 2.5 px
      tgt_rim = rim_sub & act_sub & (dist_g >= 1.0) & (dist_g <= float(rad)) & ((dist_g <= 7.0) | (fwd_cos >= cos_fwd_t))
      tgt_wall = other_edg & act_sub & (dist_g >= 2.5) & (dist_g <= float(rad)) & (fwd_cos >= cos_fwd_t)
      tgt_sub = tgt_rim | tgt_wall
      if not np.any(tgt_sub):
        continue

      #Cost surface strictly on denoised base + tensor voting (ZERO raw text attraction!)
      ev_loc = ev_sub.copy()
      if lab_cie is not None:
        lab_d_sub = np.sqrt(np.sum((lab_cie[ry0:ry1, rx0:rx1] - tip["lab"][None, None, :]) ** 2, axis=2)).astype(np.float32)
        col_m = np.clip(1.0 - (lab_d_sub / 28.0), 0.0, 1.0)
        ev_loc = np.maximum(ev_loc, 0.55 * col_m * np.clip(ev_sub * 2.0, 0.0, 1.0))

      cost = (3.8 - 2.6 * ev_loc - 0.70 * tv_sub + 0.040 * np.minimum(30.0, perp_g)).astype(np.float32)
      occ_corridor = bz_sub & (proj_g >= -1.0) & (perp_g <= 12.0)
      cost = np.where(occ_corridor, np.minimum(cost, 1.15 + 0.06 * perp_g), cost)
      cost[proj_g < -3.0] = 1e4
      cost[~act_sub] = 1e5
      cost[ey_l, ex_l] = 0.2
      cost[tgt_sub] = 0.25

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

      #Prefer clean outer_rim snaps slightly when cost is comparable
      v_idxs = np.where(valid_t)[0]
      eff_sc = t_costs[v_idxs] * np.where(rim_sub[t_ys[v_idxs], t_xs[v_idxs]], 0.85, 1.0)
      pick = int(v_idxs[int(np.argmin(eff_sc))])
      ty_l, tx_l = int(t_ys[pick]), int(t_xs[pick])

      try:
        path = mcp.traceback((ty_l, tx_l))
      except Exception:
        continue
      if len(path) < 2:
        continue

      arr = np.asarray(path, dtype=np.int32)
      diffs = np.diff(arr, axis=0)
      path_len = float(np.sum(np.hypot(diffs[:, 0], diffs[:, 1])))
      if path_len < 1.0 or path_len > float(rad) * 1.18:
        continue

      pys, pxs = arr[:, 0], arr[:, 1]
      frac_occ = float(np.mean(bz_sub[pys, pxs]))
      frac_ev = float(np.mean(ev_loc[pys, pxs] >= 0.34))
      mean_c = float(cum_c[ty_l, tx_l]) / max(1.0, path_len)
      eucl_d = math.hypot(float(ty_l - ey_l), float(tx_l - ex_l))
      end_dot = (float(ty_l - ey_l) * dir_y + float(tx_l - ex_l) * dir_x) / max(1e-3, eucl_d)
      hit_rim = bool(rim_sub[ty_l, tx_l])

      #Cross-colour T-junctions & coastline snaps NEVER require colour matching with the target wall!
      #CRITICAL Harbinger v5.2 guard: one-sided occlusion rays capped strictly at <= 24 px & collinear (<= 22 deg) so tips NEVER shoot swords across wide provinces!
      is_coast_close = bool(hit_rim and path_len <= 13.5 and (path_len <= 5.0 or end_dot >= math.cos(math.radians(52.0))))
      is_coast_med = bool(hit_rim and path_len <= 24.0 and end_dot >= math.cos(math.radians(38.0)) and (frac_ev >= 0.34 or frac_occ >= 0.32 or end_dot >= 0.90))
      is_tiny_tj = bool((not hit_rim) and path_len <= 11.0 and end_dot >= math.cos(math.radians(44.0)))
      is_collinear_tj = bool(path_len <= 18.0 and end_dot >= math.cos(math.radians(20.0)) and (frac_ev >= 0.26 or frac_occ >= 0.22))
      is_occ_tj = bool(frac_occ >= 0.26 and path_len <= 24.0 and end_dot >= math.cos(math.radians(22.0)) and mean_c <= max_mean_cost)
      is_ev_tj = bool(path_len <= max(24.0, min(30.0, float(max_gap))) and mean_c <= max_mean_cost and frac_ev >= 0.42)

      if not (is_coast_close or is_coast_med or is_tiny_tj or is_collinear_tj or is_occ_tj or is_ev_tj):
        continue

      pts_g = np.column_stack((pxs + rx0, pys + ry0)).astype(np.int32)
      cv2.polylines(local_br, [pts_g], False, 1, 1)
      #Ensure airtight 4-connected seal when landing on outer_rim (prevents diagonal 1-px coast leak!)
      if hit_rim:
        ry_end, rx_end = int(ty_l + ry0), int(tx_l + rx0)
        local_br[max(0, ry_end - 1):min(ch, ry_end + 2), max(0, rx_end - 1):min(cw, rx_end + 2)] |= outer_rim[max(0, ry_end - 1):min(ch, ry_end + 2), max(0, rx_end - 1):min(cw, rx_end + 2)].astype(np.uint8)
      live_edges |= (local_br > 0)
      closed_tips.add(idx_t)
      if hit_rim:
        stats["coast_snaps"] += 1
      else:
        stats["t_junction_snaps"] += 1
      stats["total_bridges"] += 1
      pass_commits += 1

    if pass_commits == 0:
      break

  out_edges = (out_edges | (local_br > 0)) & active_alpha

  #Return statement
  return out_edges, (local_br > 0) & active_alpha, stats
