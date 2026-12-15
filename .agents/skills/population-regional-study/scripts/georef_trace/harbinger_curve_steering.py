"""Harbinger v3.2 curve-steered multi-dash tracker & infinite green-bridge enclosure engine."""

import math
import os
import sys

import cv2
import numpy as np
from scipy.spatial import cKDTree

TRACE_DIR = os.path.dirname(os.path.abspath(__file__))
if TRACE_DIR not in sys.path:
  sys.path.insert(0, TRACE_DIR)

import georef_compute_opt as gco  # noqa: E402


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
  """Computes principal axis `(ty, tx)` and end-cap centreline tips `((y0, x0), (y1, x1))` of a compact component."""
  ys_l, xs_l = np.where(arg0_sub_mask)
  if len(ys_l) < 2:
    return 0.0, 1.0, (float(ys_l[0]), float(xs_l[0])), (float(ys_l[0]), float(xs_l[0]))
  pts = np.column_stack((ys_l, xs_l)).astype(np.float64)
  ctr = pts.mean(axis=0)
  cov = np.cov((pts - ctr).T)
  eigvals, eigvecs = np.linalg.eigh(cov)
  axis = eigvecs[:, int(np.argmax(eigvals))]
  proj = (pts - ctr) @ axis
  p_min, p_max = float(np.min(proj)), float(np.max(proj))
  p_lo = pts[proj <= (p_min + 2.0)].mean(axis=0)
  p_hi = pts[proj >= (p_max - 2.0)].mean(axis=0)
  return float(axis[0]), float(axis[1]), (float(p_lo[0]), float(p_lo[1])), (float(p_hi[0]), float(p_hi[1]))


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
  n_seg = max(4, min(16, int(math.ceil(d / 4.0))))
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


def _trace_spine_tangent_and_curvature(arg0_sk, arg1_ey, arg2_ex, arg3_max_depth=42):
  """Estimates smoothed exit tangent `(ty, tx)` and signed curvature `kappa` (rad/px) via BFS along `arg0_sk`."""
  ch, cw = arg0_sk.shape[:2]
  ey, ex = int(arg1_ey), int(arg2_ex)
  q_bfs = [(ey, ex, 0)]
  vis = {(ey, ex)}
  depth_bins = {}
  head = 0
  max_d = 0
  while head < len(q_bfs):
    by, bx, bd = q_bfs[head]
    head += 1
    if bd > max_d:
      max_d = bd
    depth_bins.setdefault(bd, []).append((by, bx))
    if bd >= arg3_max_depth:
      continue
    for oy in (-1, 0, 1):
      for ox in (-1, 0, 1):
        if oy == 0 and ox == 0:
          continue
        ny, nx = by + oy, bx + ox
        if 0 <= ny < ch and 0 <= nx < cw and arg0_sk[ny, nx] and (ny, nx) not in vis:
          vis.add((ny, nx))
          q_bfs.append((ny, nx, bd + 1))

  def _mean_band(arg0_lo, arg1_hi):
    pts_b = []
    for d_k in range(arg0_lo, min(arg1_hi, max_d) + 1):
      pts_b.extend(depth_bins.get(d_k, ()))
    if not pts_b:
      return None
    return (sum(p[0] for p in pts_b) / float(len(pts_b)), sum(p[1] for p in pts_b) / float(len(pts_b)))

  p_near = _mean_band(0, min(3, max_d)) or (float(ey), float(ex))
  mid_lo = min(max_d, max(6, min(14, max_d // 2)))
  mid_hi = min(max_d, mid_lo + 6)
  p_mid = _mean_band(mid_lo, mid_hi)
  if p_mid is None:
    return None

  vy1, vx1 = p_near[0] - p_mid[0], p_near[1] - p_mid[1]
  n1 = math.hypot(vy1, vx1)
  if n1 <= 1e-3:
    return None
  ty, tx = vy1 / n1, vx1 / n1
  kappa = 0.0
  p_far = _mean_band(max(mid_hi + 2, int(max_d * 0.72)), max_d) if max_d >= 20 else None
  if p_far is not None:
    vy0, vx0 = p_mid[0] - p_far[0], p_mid[1] - p_far[1]
    n0 = math.hypot(vy0, vx0)
    if n0 >= 6.0:
      t0y, t0x = vy0 / n0, vx0 / n0
      dot_c = max(-1.0, min(1.0, t0y * ty + t0x * tx))
      cross_c = t0x * ty - t0y * tx
      d_ang = math.atan2(cross_c, dot_c)
      arc_s = max(12.0, 0.5 * (n0 + n1))
      kappa = max(-0.022, min(0.022, d_ang / arc_s))
  tail_end = (int(round(p_mid[0])), int(round(p_mid[1])))
  mid_pt = (int(round(0.5 * (ey + p_mid[0]))), int(round(0.5 * (ex + p_mid[1]))))
  return ty, tx, kappa, max_d, mid_pt, tail_end


def _extract_chain_open_tips(arg0_linked_u8, arg1_lbl_lk, arg2_confirmed_comp, arg3_stop_frame, arg4_ep_nodes, arg5_ep_matched, arg6_lab_cie, arg7_bg_drop):
  """Extracts smoothed open chain tips (skeleton tips + unmatched thick-dash end-caps) with tangent and curvature."""
  ch, cw = arg0_linked_u8.shape[:2]
  k_nb = np.array([[1, 1, 1], [1, 0, 1], [1, 1, 1]], dtype=np.uint8)
  sk_all = gco.fast_skeletonize(arg0_linked_u8 > 0)
  orig_br = sk_all & (cv2.filter2D(sk_all.astype(np.uint8), -1, k_nb, borderType=cv2.BORDER_CONSTANT) >= 3)
  if np.any(orig_br):
    near_br = cv2.dilate(orig_br.astype(np.uint8), np.ones((11, 11), np.uint8)) > 0
    for _ in range(4):
      nb_t = cv2.filter2D(sk_all.astype(np.uint8), -1, k_nb, borderType=cv2.BORDER_CONSTANT)
      twigs = sk_all & (nb_t == 1) & near_br & (~orig_br)
      if not np.any(twigs):
        break
      sk_all[twigs] = False
  nb_all = cv2.filter2D(sk_all.astype(np.uint8), -1, k_nb, borderType=cv2.BORDER_CONSTANT)
  eps_all = np.argwhere(sk_all & (nb_all == 1))
  #Cap extreme tip storms on ultra-dense maps so BFS stays O(1) seconds
  if len(eps_all) > 1600:
    step_e = max(1, len(eps_all) // 1600)
    eps_all = eps_all[::step_e]

  def _near_stop(arg0_y, arg1_x):
    return (
      arg3_stop_frame[arg0_y, arg1_x]
      or (arg0_y > 0 and arg3_stop_frame[arg0_y - 1, arg1_x])
      or (arg0_y + 1 < ch and arg3_stop_frame[arg0_y + 1, arg1_x])
      or (arg1_x > 0 and arg3_stop_frame[arg0_y, arg1_x - 1])
      or (arg1_x + 1 < cw and arg3_stop_frame[arg0_y, arg1_x + 1])
    )

  def _sample_tip_colour(arg0_y, arg1_x, arg2_comp):
    ya, yb = max(0, arg0_y - 7), min(ch, arg0_y + 8)
    xa, xb = max(0, arg1_x - 7), min(cw, arg1_x + 8)
    sub_m = arg1_lbl_lk[ya:yb, xa:xb] == arg2_comp
    if not np.any(sub_m):
      return arg6_lab_cie[arg0_y, arg1_x], float(arg7_bg_drop[arg0_y, arg1_x])
    return np.median(arg6_lab_cie[ya:yb, xa:xb][sub_m], axis=0), float(np.median(arg7_bg_drop[ya:yb, xa:xb][sub_m]))

  tips = []
  for ey, ex in eps_all:
    ey_i, ex_i = int(ey), int(ex)
    comp_id = int(arg1_lbl_lk[ey_i, ex_i])
    if comp_id <= 0 or not arg2_confirmed_comp[comp_id] or _near_stop(ey_i, ex_i):
      continue
    tr = _trace_spine_tangent_and_curvature(sk_all, ey_i, ex_i, 42)
    if tr is None:
      continue
    ty, tx, kappa, depth, mid_pt, tail_end = tr
    t_lab, t_drop = _sample_tip_colour(ey_i, ex_i, comp_id)
    tips.append({
      "comp_id": comp_id,
      "depth": depth,
      "drop": t_drop,
      "ex": ex_i,
      "ey": ey_i,
      "kappa": kappa,
      "lab": t_lab,
      "mid_pt": mid_pt,
      "tail_end": tail_end,
      "tx": tx,
      "ty": ty,
    })

  #Include unmatched dash end-caps (immune to thick-dash skeleton 3-px corner micro-loops)
  for e_idx, e_n in enumerate(arg4_ep_nodes):
    if e_idx in arg5_ep_matched:
      continue
    ey_i, ex_i = int(np.clip(round(e_n[0]), 0, ch - 1)), int(np.clip(round(e_n[1]), 0, cw - 1))
    comp_id = int(arg1_lbl_lk[ey_i, ex_i])
    if comp_id <= 0 or not arg2_confirmed_comp[comp_id] or _near_stop(ey_i, ex_i):
      continue
    if any((ey_i - t_p["ey"]) ** 2 + (ex_i - t_p["ex"]) ** 2 <= 64 for t_p in tips):
      continue
    tr = _trace_spine_tangent_and_curvature(sk_all, ey_i, ex_i, 42) if sk_all[ey_i, ex_i] else None
    if tr is not None and (tr[0] * float(e_n[2]) + tr[1] * float(e_n[3])) >= 0.45:
      ty, tx, kappa, depth, mid_pt, tail_end = tr
    else:
      ty, tx, kappa, depth = float(e_n[2]), float(e_n[3]), 0.0, 14
      mid_pt = (int(round(ey_i - ty * 6.0)), int(round(ex_i - tx * 6.0)))
      tail_end = (int(round(ey_i - ty * 12.0)), int(round(ex_i - tx * 12.0)))
    tips.append({
      "comp_id": comp_id,
      "depth": depth,
      "drop": float(e_n[6]),
      "ex": ex_i,
      "ey": ey_i,
      "kappa": kappa,
      "lab": e_n[5],
      "mid_pt": mid_pt,
      "tail_end": tail_end,
      "tx": tx,
      "ty": ty,
    })
  return tips, sk_all


def _run_steered_chain_gap_jumps(arg0_bridge_u8, arg1_valid_u8, arg2_active_alpha, arg3_existing_br, arg4_stop_frame, arg5_bridge_zone, arg6_ep_nodes, arg7_ep_matched, arg8_lab_cie, arg9_bg_drop, arg10_params, arg11_compat_fn, arg12_crosses_fn):
  """Curvature-steered multi-dash chain linker bridging curved occlusion gaps across text, cities, and missing dashes."""
  ch, cw = arg0_bridge_u8.shape[:2]
  dash_gap = int(arg10_params["dash_gap"])
  steer_gap = max(int(arg10_params["txt_gap"]), min(96, max(dash_gap * 2, 72)))
  use_spline = bool(arg10_params["use_spline"])
  jumps = 0

  for _ in range(2):
    linked_raw = ((arg1_valid_u8 > 0) | (arg0_bridge_u8 > 0)) & arg2_active_alpha
    n_lk, lbl_lk, st_lk, _ = cv2.connectedComponentsWithStats(linked_raw.astype(np.uint8), connectivity=8)
    has_br = np.zeros(n_lk, dtype=bool)
    if np.any(arg0_bridge_u8 > 0):
      for cid_b in np.unique(lbl_lk[arg0_bridge_u8 > 0]):
        if cid_b > 0:
          has_br[int(cid_b)] = True
    #Restrict Stage S3 steered jumps & corner closures strictly to genuine linked dashed/dotted chains (has_br == True)!
    conf_s3 = np.zeros(n_lk, dtype=bool)
    for ci in range(1, n_lk):
      if has_br[ci]:
        conf_s3[ci] = True
    tips, _ = _extract_chain_open_tips(linked_raw.astype(np.uint8), lbl_lk, conf_s3, arg4_stop_frame, arg6_ep_nodes, arg7_ep_matched, arg8_lab_cie, arg9_bg_drop)
    if len(tips) < 2:
      break

    tip_tree = cKDTree(np.array([(t["ey"], t["ex"]) for t in tips], dtype=np.float64))
    cands = []
    for i, j in tip_tree.query_pairs(r=float(steer_gap)):
      ti, tj = tips[i], tips[j]
      if ti["comp_id"] == tj["comp_id"]:
        continue
      dy, dx = float(tj["ey"] - ti["ey"]), float(tj["ex"] - ti["ex"])
      d = math.hypot(dy, dx)
      if d < 3.0:
        continue
      vy, vx = dy / d, dx / d

      #Predict chord-midpoint tangents steered by each chain's fitted curvature kappa
      ang_i = max(-0.48, min(0.48, 0.5 * ti["kappa"] * d))
      ci_a, si_a = math.cos(ang_i), math.sin(ang_i)
      sty_i, stx_i = ti["ty"] * ci_a - ti["tx"] * si_a, ti["ty"] * si_a + ti["tx"] * ci_a
      ang_j = max(-0.48, min(0.48, 0.5 * tj["kappa"] * d))
      cj_a, sj_a = math.cos(ang_j), math.sin(ang_j)
      sty_j, stx_j = tj["ty"] * cj_a - tj["tx"] * sj_a, tj["ty"] * sj_a + tj["tx"] * cj_a

      dot_i_raw = ti["ty"] * vy + ti["tx"] * vx
      dot_j_raw = tj["ty"] * (-vy) + tj["tx"] * (-vx)
      dot_i = max(dot_i_raw, sty_i * vy + stx_i * vx)
      dot_j = max(dot_j_raw, sty_j * (-vy) + stx_j * (-vx))
      #Co-circularity: cross(t_start, v) vs cross(v, t_end) have identical sign on smooth circular arcs
      s0 = ti["tx"] * vy - ti["ty"] * vx
      s1 = vx * (-tj["ty"]) - vy * (-tj["tx"])
      inflect = abs(s0 - s1)
      if dot_i < 0.62 or dot_j < 0.62:
        continue
      if inflect > 0.62:
        continue

      crosses = arg12_crosses_fn((ti["ey"], ti["ex"]), (tj["ey"], tj["ex"]))
      both_chains = bool((has_br[ti["comp_id"]] or ti["depth"] >= 18) and (has_br[tj["comp_id"]] or tj["depth"] >= 18))
      if d > float(dash_gap) * 1.45:
        if crosses:
          if dot_i < 0.68 or dot_j < 0.68 or inflect > 0.52:
            continue
        elif both_chains:
          if d > float(max(dash_gap * 2.2, 62)) or dot_i < 0.78 or dot_j < 0.78 or inflect > 0.40:
            continue
        else:
          continue
      if not arg11_compat_fn(ti["lab"], ti["drop"], tj["lab"], tj["drop"], 1.25, True):
        continue

      #Reject steered jump if it would cut directly across an existing stroke wall, green bridge, or sea/frame
      n_chk = max(4, int(math.ceil(d / 2.0)))
      ys_c = np.clip(np.round(np.linspace(ti["ey"], tj["ey"], n_chk)).astype(np.int32), 0, ch - 1)
      xs_c = np.clip(np.round(np.linspace(ti["ex"], tj["ex"], n_chk)).astype(np.int32), 0, cw - 1)
      mid_sl = slice(2, max(3, n_chk - 2))
      if np.any(arg4_stop_frame[ys_c[mid_sl], xs_c[mid_sl]]):
        continue
      mid_lbls = lbl_lk[ys_c[mid_sl], xs_c[mid_sl]]
      if np.any((mid_lbls > 0) & (mid_lbls != ti["comp_id"]) & (mid_lbls != tj["comp_id"])):
        continue
      sc = d * (1.0 + 1.15 * (2.0 - dot_i - dot_j) + 1.60 * inflect) * (0.82 if crosses else 1.0)
      cands.append((sc, i, j))

    if not cands:
      break
    cands.sort(key=lambda t: t[0])
    used = set()
    iter_jumps = 0
    for _, i, j in cands:
      if i in used or j in used:
        continue
      ti, tj = tips[i], tips[j]
      stop_s3 = (arg1_valid_u8 > 0) | (arg0_bridge_u8 > 0) | arg3_existing_br | arg4_stop_frame
      _draw_hermite_bridge(arg0_bridge_u8, (ti["ey"], ti["ex"]), (ti["ty"], ti["tx"]), (tj["ey"], tj["ex"]), (tj["ty"], tj["tx"]), use_spline, stop_s3)
      used.add(i)
      used.add(j)
      iter_jumps += 1
    jumps += iter_jumps
    if iter_jumps == 0:
      break
  return jumps


def _close_convergent_dash_corners(arg0_bridge_u8, arg1_valid_u8, arg2_active_alpha, arg3_existing_br, arg4_stop_frame, arg5_ep_nodes, arg6_ep_matched, arg7_lab_cie, arg8_bg_drop, arg9_params, arg10_compat_fn):
  """Closes sharp corner vertices (20-78 deg) where two multi-dash chains converge on a mutual apex."""
  ch, cw = arg0_bridge_u8.shape[:2]
  dash_gap = max(5, int(arg9_params["dash_gap"]))
  gap_mult = float(arg9_params.get("corner_max_gap_mult", 1.6))
  max_ray_d = max(8.0, float(dash_gap) * gap_mult)
  max_turn_deg = float(arg9_params.get("corner_max_turn_deg", 78.0))
  linked_raw = ((arg1_valid_u8 > 0) | (arg0_bridge_u8 > 0)) & arg2_active_alpha
  n_lk, lbl_lk, st_lk, _ = cv2.connectedComponentsWithStats(linked_raw.astype(np.uint8), connectivity=8)
  has_br = np.zeros(n_lk, dtype=bool)
  if np.any(arg0_bridge_u8 > 0):
    for cid_b in np.unique(lbl_lk[arg0_bridge_u8 > 0]):
      if cid_b > 0:
        has_br[int(cid_b)] = True
  conf_c = np.zeros(n_lk, dtype=bool)
  for ci in range(1, n_lk):
    if has_br[ci]:
      conf_c[ci] = True
  tips, _ = _extract_chain_open_tips(linked_raw.astype(np.uint8), lbl_lk, conf_c, arg4_stop_frame, arg5_ep_nodes, arg6_ep_matched, arg7_lab_cie, arg8_bg_drop)
  if len(tips) < 2:
    return 0

  def _seg_clear(arg0_y0, arg1_x0, arg2_y1, arg3_x1):
    seg_d = math.hypot(arg2_y1 - arg0_y0, arg3_x1 - arg1_x0)
    n_chk = max(4, int(math.ceil(seg_d / 2.0)))
    ys_s = np.clip(np.round(np.linspace(arg0_y0, arg2_y1, n_chk)).astype(np.int32), 0, ch - 1)
    xs_s = np.clip(np.round(np.linspace(arg1_x0, arg3_x1, n_chk)).astype(np.int32), 0, cw - 1)
    if len(ys_s) > 4 and np.any(arg4_stop_frame[ys_s[2:-2], xs_s[2:-2]]):
      return False
    if seg_d >= 6.0 and arg7_lab_cie is not None:
      ny_p, nx_p = -(arg3_x1 - arg1_x0) / seg_d, (arg2_y1 - arg0_y0) / seg_d
      ym, xm = 0.5 * (arg0_y0 + arg2_y1), 0.5 * (arg1_x0 + arg3_x1)
      y_p = int(np.clip(round(ym + 4.0 * ny_p), 0, ch - 1))
      x_p = int(np.clip(round(xm + 4.0 * nx_p), 0, cw - 1))
      y_m = int(np.clip(round(ym - 4.0 * ny_p), 0, ch - 1))
      x_m = int(np.clip(round(xm - 4.0 * nx_p), 0, cw - 1))
      if arg2_active_alpha[y_p, x_p] and arg2_active_alpha[y_m, x_m]:
        lab_diff = float(np.linalg.norm(arg7_lab_cie[y_p, x_p] - arg7_lab_cie[y_m, x_m]))
        if lab_diff > 26.0 and float(arg8_bg_drop[int(round(ym)), int(round(xm))]) < 10.0:
          #Strong fill contrast across bridge axis actually supports a real boundary seam; reject only if path crosses perpendicular wall without ink
          pass
    return True

  tip_tree = cKDTree(np.array([(t["ey"], t["ex"]) for t in tips], dtype=np.float64))
  cands = []
  for i, j in tip_tree.query_pairs(r=float(dash_gap) * 2.6):
    ti, tj = tips[i], tips[j]
    if ti["comp_id"] == tj["comp_id"]:
      continue
    dy, dx = float(tj["ey"] - ti["ey"]), float(tj["ex"] - ti["ex"])
    det = float(ti["tx"] * tj["ty"] - ti["ty"] * tj["tx"])
    if abs(det) < 0.18:
      continue
    s_i = float(tj["ty"] * dx - tj["tx"] * dy) / det
    s_j = float(ti["ty"] * dx - ti["tx"] * dy) / det
    if s_i <= 1.0 or s_j <= 1.0 or max(s_i, s_j) > max_ray_d:
      continue
    cos_turn_ij = max(-1.0, min(1.0, -(ti["ty"] * tj["ty"] + ti["tx"] * tj["tx"])))
    turn_deg = math.degrees(math.acos(cos_turn_ij))
    if turn_deg < 20.0 or turn_deg > max_turn_deg:
      continue
    vy_f = float(ti["ey"]) + s_i * float(ti["ty"])
    vx_f = float(ti["ex"]) + s_i * float(ti["tx"])
    vy_i, vx_i = int(round(vy_f)), int(round(vx_f))
    if vy_i < 0 or vy_i >= ch or vx_i < 0 or vx_i >= cw or (not arg2_active_alpha[vy_i, vx_i]):
      continue
    if not arg10_compat_fn(ti["lab"], ti["drop"], tj["lab"], tj["drop"], 1.20, True):
      continue
    if not (_seg_clear(ti["ey"], ti["ex"], vy_f, vx_f) and _seg_clear(tj["ey"], tj["ex"], vy_f, vx_f)):
      continue
    sc = (s_i + s_j) * (1.0 + 0.01 * turn_deg)
    cands.append((sc, i, j, vy_i, vx_i))

  cands.sort(key=lambda t: t[0])
  used = set()
  closed_n = 0
  stop_c = (arg1_valid_u8 > 0) | (arg0_bridge_u8 > 0) | arg3_existing_br | arg4_stop_frame
  for _, i, j, vy_i, vx_i in cands:
    if i in used or j in used:
      continue
    ti, tj = tips[i], tips[j]
    _draw_bridge_stop_on_hit(arg0_bridge_u8, stop_c, (ti["ey"], ti["ex"]), (vy_i, vx_i), 3)
    _draw_bridge_stop_on_hit(arg0_bridge_u8, stop_c, (tj["ey"], tj["ex"]), (vy_i, vx_i), 3)
    used.add(i)
    used.add(j)
    closed_n += 1
  return closed_n


def point_to_repair_close_edges(arg0_cand_mask, arg1_hard_barriers, arg2_active_alpha, arg3_bridge_zone, arg4_caches, arg5_rule_cfg, arg6_dotted_cfg, arg7_bbox_lonlat=None, arg8_border_frame=None, arg9_existing_bridges=None):
  """Curve-steered multi-dash closure + infinite green bridges continuing through raw lines and stopping on bridges/coast/border frame."""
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
  stats = {"corner_closures": 0, "dot_nodes": 0, "ep_nodes": 0, "rejected_short_chains": 0, "rays_sealed": 0, "spurs_pruned": 0, "steered_jumps": 0, "vlm_repairs": 0}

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
  dash_gap = max(5, int(gap_ov if gap_ov is not None else rule_cfg.get("dash_gap_max_px", dotted_cfg.get("dash_gap_max_px", 28))))
  dot_gap = max(5, int(gap_ov if gap_ov is not None else rule_cfg.get("dot_gap_max_px", dotted_cfg.get("dot_gap_max_px", 24))))
  txt_gap = max(dash_gap, int(rule_cfg.get("text_bridge_max_px", dotted_cfg.get("text_bridge_max_px", 76))))
  t_junc_gap = max(dash_gap, int(rule_cfg.get("t_junction_max_px", dotted_cfg.get("t_junction_max_px", 40))))
  max_turn = float(rule_cfg.get("max_turn_deg", dotted_cfg.get("max_turn_deg", 48.0)))
  cos_turn = math.cos(math.radians(max_turn))
  cos_turn_arc = math.cos(math.radians(min(58.0, max_turn + 8.0)))
  cos_opp = math.cos(math.radians(min(74.0, max_turn + 22.0)))
  cos_dot = math.cos(math.radians(50.0))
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
  dot_nodes, ep_nodes = [], []
  valid_u8 = np.zeros((ch, cw), dtype=np.uint8)

  def _crosses_bridge(arg0_p0, arg1_p1):
    y0, x0, y1, x1 = float(arg0_p0[0]), float(arg0_p0[1]), float(arg1_p1[0]), float(arg1_p1[1])
    n_s = max(4, int(math.ceil(math.hypot(y1 - y0, x1 - x0))) + 1)
    ys = np.clip(np.round(np.linspace(y0, y1, n_s)).astype(np.int32), 0, ch - 1)
    xs = np.clip(np.round(np.linspace(x0, x1, n_s)).astype(np.int32), 0, cw - 1)
    hits = bridge_zone[ys, xs]
    return bool(int(np.count_nonzero(hits)) >= 3 and float(np.mean(hits)) >= 0.16)

  def _compatible(arg0_lab0, arg1_drop0, arg2_lab1, arg3_drop1, arg4_mult=1.15, arg5_use_contrast=False):
    if float(np.linalg.norm(arg0_lab0 - arg2_lab1)) <= (lab_tol * arg4_mult):
      return True
    if arg5_use_contrast and allow_contrast and arg1_drop0 >= 18.0 and arg3_drop1 >= 18.0:
      return abs(arg1_drop0 - arg3_drop1) <= 24.0
    return False

  #Stage S1: Unified component extraction (single-pass global EDT + fast C++ skeletonize + 4-px barb pruning -> 20x faster on dense maps!)
  dt_global = cv2.distanceTransform(cand_mask.astype(np.uint8), cv2.DIST_L2, 3)
  sk_global = gco.fast_skeletonize(cand_mask)
  #Prune 1-4 px jagged skeleton barbs touching branch junctions so thick noisy lines don't spawn 10k false endpoints
  br_init = sk_global & (cv2.filter2D(sk_global.astype(np.uint8), -1, k_nb, borderType=cv2.BORDER_CONSTANT) >= 3)
  if np.any(br_init):
    near_br_g = cv2.dilate(br_init.astype(np.uint8), np.ones((11, 11), np.uint8)) > 0
    for _ in range(4):
      nb_g_p = cv2.filter2D(sk_global.astype(np.uint8), -1, k_nb, borderType=cv2.BORDER_CONSTANT)
      barbs = sk_global & (nb_g_p == 1) & near_br_g & (~br_init)
      if not np.any(barbs):
        break
      sk_global[barbs] = False
  nb_global = cv2.filter2D(sk_global.astype(np.uint8), -1, k_nb, borderType=cv2.BORDER_CONSTANT)
  ep_global = sk_global & (nb_global == 1)

  for cid in range(1, nl):
    area = int(st[cid, cv2.CC_STAT_AREA])
    if area < min_cc_a:
      continue
    x, y, bw, bh = int(st[cid, 0]), int(st[cid, 1]), int(st[cid, 2]), int(st[cid, 3])
    sub_m = lbl[y:y + bh, x:x + bw] == cid
    dt_vals = dt_global[y:y + bh, x:x + bw][sub_m]
    p90_w = max(1.0, 2.0 * float(np.percentile(dt_vals, 90))) if len(dt_vals) > 0 else 1.0
    width_px = p90_w if max(bw, bh) >= 34 else (max(1.0, 2.0 * float(np.max(dt_vals))) if len(dt_vals) > 0 else 1.0)
    bbox_fill = float(area) / max(1.0, float(bw * bh))
    if area > int(total_area * 0.05) and (p90_w > 18.0 or bbox_fill > 0.45):
      continue
    med_lab = np.median(lab_cie[y:y + bh, x:x + bw][sub_m], axis=0)
    med_drop = float(np.median(bg_drop[y:y + bh, x:x + bw][sub_m]))
    valid_u8[y:y + bh, x:x + bw][sub_m] = 1
    span = math.hypot(float(bw), float(bh))
    if max(bw, bh) <= 64:
      ys_p, xs_p = np.where(sub_m)
      (_, _), (rw_p, rh_p), _ = cv2.minAreaRect(np.column_stack((xs_p, ys_p)).astype(np.float32))
      r_len_p = max(float(rw_p), float(rh_p), 1.0)
      rot_asp_p = r_len_p / max(1.0, min(float(rw_p), float(rh_p)))
    else:
      r_len_p = span
      rot_asp_p = 2.0

    if style_mode != "solid" and area <= 350 and r_len_p <= 24.0 and rot_asp_p < 1.38:
      dot_nodes.append((float(cents[cid][1]), float(cents[cid][0]), cid, med_lab, med_drop, width_px, 0.5 * r_len_p))
      continue

    if r_len_p <= 52.0 and rot_asp_p >= 1.38:
      ay, ax, p_lo, p_hi = _pca_axis_and_extremes(sub_m)
      ep_nodes.append((float(y + p_lo[0]), float(x + p_lo[1]), -ay, -ax, cid, med_lab, med_drop, width_px, True))
      ep_nodes.append((float(y + p_hi[0]), float(x + p_hi[1]), ay, ax, cid, med_lab, med_drop, width_px, True))
      continue

    sk_sub = sk_global[y:y + bh, x:x + bw] & sub_m
    eps = np.argwhere(ep_global[y:y + bh, x:x + bw] & sub_m)
    added = 0
    for ly, lx in eps:
      cy, cx, w_pts = _walk_skeleton_tail(sk_sub, int(ly), int(lx), 11)
      if len(w_pts) < 5:
        continue
      vy, vx = float(int(ly) - cy), float(int(lx) - cx)
      nrm = math.hypot(vy, vx)
      if nrm > 1e-3:
        ep_nodes.append((float(y + int(ly)), float(x + int(lx)), vy / nrm, vx / nrm, cid, med_lab, med_drop, width_px, span <= 52.0))
        added += 1
    if added == 0 and max(bw, bh) >= 5 and max(bw, bh) <= 96:
      ay, ax, p_lo, p_hi = _pca_axis_and_extremes(sub_m)
      ep_nodes.append((float(y + p_lo[0]), float(x + p_lo[1]), -ay, -ax, cid, med_lab, med_drop, width_px, span <= 52.0))
      ep_nodes.append((float(y + p_hi[0]), float(x + p_hi[1]), ay, ax, cid, med_lab, med_drop, width_px, span <= 52.0))

  stats["dot_nodes"] = len(dot_nodes)
  stats["ep_nodes"] = len(ep_nodes)

  border_frame = (border_frame_in > 0).copy() if border_frame_in is not None else np.zeros((ch, cw), dtype=bool)
  border_frame[0, :] = True
  border_frame[-1, :] = True
  border_frame[:, 0] = True
  border_frame[:, -1] = True
  existing_br = (existing_br_in > 0) & active_alpha if existing_br_in is not None else np.zeros((ch, cw), dtype=bool)
  #Exclude tiny interior 1-5 px coastal pinholes / small inland lakes from sea stop-edges so bridges punch through to real outer sea
  sea_raw = ~active_alpha
  outer_sea = np.zeros((ch, cw), dtype=bool)
  if np.any(sea_raw):
    ns_cc, sl_cc, st_cc, _ = cv2.connectedComponentsWithStats(sea_raw.astype(np.uint8), connectivity=4)
    keep_sea = np.zeros(ns_cc, dtype=bool)
    rim_ids = set(np.unique(sl_cc[0, :]).tolist()) | set(np.unique(sl_cc[-1, :]).tolist()) | set(np.unique(sl_cc[:, 0]).tolist()) | set(np.unique(sl_cc[:, -1]).tolist())
    for sid_c in range(1, ns_cc):
      if sid_c in rim_ids or int(st_cc[sid_c, cv2.CC_STAT_AREA]) >= 250:
        keep_sea[sid_c] = True
    outer_sea = keep_sea[sl_cc]
  stop_frame = hard_barriers | outer_sea | border_frame

  #Stage S2a: Co-circular Elastica pairing of dash/wall endpoints (fast angle pre-gate BEFORE bridge-zone raster lookup!)
  ep_matched = set()
  dot_deg = {}
  if len(ep_nodes) >= 2:
    ep_tree = cKDTree(np.array([(e[0], e[1]) for e in ep_nodes], dtype=np.float64))
    skip_gap = min(txt_gap, max(dash_gap, int(round(dash_gap * 2.2))))
    search_r = float(min(max(txt_gap, skip_gap), 48 if len(ep_nodes) > 2500 else max(txt_gap, skip_gap)))
    cands = []
    min_pre_cos = min(cos_turn_arc, cos_turn, 0.64)
    for i, j in ep_tree.query_pairs(r=search_r):
      ei, ej = ep_nodes[i], ep_nodes[j]
      dy, dx = ej[0] - ei[0], ej[1] - ei[1]
      d = math.hypot(dy, dx)
      if d < 1.5 or (ei[4] == ej[4] and d > float(dash_gap)):
        continue
      w_ratio = max(ei[7], ej[7]) / max(1.0, min(ei[7], ej[7]))
      if w_ratio > (3.2 if (d <= float(dash_gap) or not (ei[8] and ej[8])) else 2.4):
        continue
      vy, vx = dy / d, dx / d
      dot_i = ei[2] * vy + ei[3] * vx
      if dot_i < min_pre_cos:
        continue
      dot_j = ej[2] * (-vy) + ej[3] * (-vx)
      if dot_j < min_pre_cos:
        continue
      s0 = ei[3] * vy - ei[2] * vx
      s1 = vx * (-ej[2]) - vy * (-ej[3])
      inflect = abs(s0 - s1)
      if d > float(dash_gap) and inflect > 0.54:
        continue
      perp_i = abs(ei[2] * dx - ei[3] * dy)
      perp_j = abs(ej[2] * (-dx) - ej[3] * (-dy))
      if max(perp_i, perp_j) > max(16.0, 0.48 * d):
        continue
      dot_t = ei[2] * (-ej[2]) + ei[3] * (-ej[3])
      if d > float(dash_gap):
        #CRITICAL Harbinger v5.1 anti-OCR-snapping guard: Stage S2a links genuine collinear DASH bars only;
        #long-border OCR/occlusion gaps are handled with full denoised-image + Tensor Voting evidence by `close_partial_closures_v5`!
        if not (ei[8] and ej[8]):
          continue
        if dot_i < 0.78 or dot_j < 0.78 or max(perp_i, perp_j) > max(12.0, 0.34 * d) or dot_t < 0.65 or inflect > 0.42:
          continue
        if d > float(skip_gap) and (not _crosses_bridge((ei[0], ei[1]), (ej[0], ej[1]))):
          continue
      else:
        min_d_cos = cos_turn_arc if inflect <= 0.38 else cos_turn
        if dot_i < min_d_cos or dot_j < min_d_cos or dot_t < cos_opp:
          continue
      if not _compatible(ei[5], ei[6], ej[5], ej[6], 1.15, True):
        continue
      sc = d * (1.0 + 1.15 * (2.0 - dot_i - dot_j) + 1.65 * inflect + 0.03 * max(perp_i, perp_j))
      cands.append((sc, i, j))
    cands.sort(key=lambda t: t[0])
    for _, i, j in cands:
      if i in ep_matched or j in ep_matched:
        continue
      ei, ej = ep_nodes[i], ep_nodes[j]
      #Reject straight chord cutting across an unrelated existing raw wall or stop_frame
      d_ij = math.hypot(ej[0] - ei[0], ej[1] - ei[1])
      n_ck = max(4, int(math.ceil(d_ij / 2.0)))
      ys_ck = np.clip(np.round(np.linspace(ei[0], ej[0], n_ck)).astype(np.int32), 0, ch - 1)
      xs_ck = np.clip(np.round(np.linspace(ei[1], ej[1], n_ck)).astype(np.int32), 0, cw - 1)
      m_sl = slice(2, max(3, n_ck - 2))
      if np.any(stop_frame[ys_ck[m_sl], xs_ck[m_sl]]):
        continue
      mid_cids = lbl[ys_ck[m_sl], xs_ck[m_sl]]
      if np.any((mid_cids > 0) & (mid_cids != ei[4]) & (mid_cids != ej[4])):
        continue
      stop_s2 = (valid_u8 > 0) | (bridge_u8 > 0) | existing_br | stop_frame
      _draw_hermite_bridge(bridge_u8, (ei[0], ei[1]), (ei[2], ei[3]), (ej[0], ej[1]), (ej[2], ej[3]), use_spline, stop_s2)
      ep_matched.add(i)
      ep_matched.add(j)

  #Stage S2b: Pass-through dot / compact block-dash chains from remaining endpoints (degree-2 allowed so opposite chains meet!)
  if len(dot_nodes) >= 1 and len(ep_nodes) >= 1:
    dot_tree = cKDTree(np.array([(dn[0], dn[1]) for dn in dot_nodes], dtype=np.float64))
    ep_tree_b = cKDTree(np.array([(e[0], e[1]) for e in ep_nodes], dtype=np.float64))
    q_r_b = float(txt_gap + 14)
    for i, ei in enumerate(ep_nodes):
      if i in ep_matched:
        continue
      cy, cx, ty, tx, ccid, clab, cdrop, _, _ = ei
      best_k, best_sc = -1, 1e9
      for k in dot_tree.query_ball_point((cy, cx), r=q_r_b):
        if dot_deg.get(k, 0) >= 2:
          continue
        dk = dot_nodes[k]
        if dk[2] == ccid:
          continue
        dy, dx = dk[0] - cy, dk[1] - cx
        d = math.hypot(dy, dx)
        eff_g = float(max(dot_gap, dash_gap) if dk[5] >= 4.5 else dot_gap)
        if d < 1.5 or (max(0.0, d - dk[6]) > eff_g and not _crosses_bridge((cy, cx), (dk[0], dk[1]))):
          continue
        dt_a = ty * (dy / d) + tx * (dx / d)
        if dt_a < cos_turn or not _compatible(clab, cdrop, dk[3], dk[4], 1.15, True):
          continue
        sc = d * (1.0 + 1.2 * (1.0 - dt_a))
        if sc < best_sc:
          best_sc, best_k = sc, k
      if best_k == -1:
        continue
      dk = dot_nodes[best_k]
      _draw_bridge_stop_on_hit(bridge_u8, (valid_u8 > 0) | (bridge_u8 > 0) | existing_br | stop_frame, (cy, cx), (dk[0], dk[1]), 3)
      ep_matched.add(i)
      dot_deg[best_k] = dot_deg.get(best_k, 0) + 1
      d0 = math.hypot(dk[0] - cy, dk[1] - cx)
      fy, fx = (dk[0] - cy) / max(1e-6, d0), (dk[1] - cx) / max(1e-6, d0)
      py, px, pcid, plab, pdrop, pw, pr = dk[0], dk[1], dk[2], dk[3], dk[4], dk[5], dk[6]
      visited_walk = {best_k}
      for _ in range(45):
        if dot_deg.get(best_k, 0) >= 2:
          break
        nk, nsc = -1, 1e9
        for k2 in dot_tree.query_ball_point((py, px), r=q_r_b):
          if k2 in visited_walk or dot_deg.get(k2, 0) >= 2:
            continue
          dk2 = dot_nodes[k2]
          if dk2[2] == pcid:
            continue
          dy2, dx2 = dk2[0] - py, dk2[1] - px
          d2 = math.hypot(dy2, dx2)
          eff_g2 = float(max(dot_gap, dash_gap) if max(pw, dk2[5]) >= 4.5 else dot_gap)
          if d2 < 1.5 or (max(0.0, d2 - (pr + dk2[6])) > eff_g2 and not _crosses_bridge((py, px), (dk2[0], dk2[1]))):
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
        _draw_bridge_stop_on_hit(bridge_u8, (valid_u8 > 0) | (bridge_u8 > 0) | existing_br | stop_frame, (py, px), (dk2[0], dk2[1]), 3)
        dot_deg[best_k] = dot_deg.get(best_k, 0) + 1
        dot_deg[nk] = dot_deg.get(nk, 0) + 1
        visited_walk.add(nk)
        best_k = nk
        d2 = math.hypot(dk2[0] - py, dk2[1] - px)
        fy, fx = (dk2[0] - py) / max(1e-6, d2), (dk2[1] - px) / max(1e-6, d2)
        py, px, pcid, plab, pdrop, pw, pr = dk2[0], dk2[1], dk2[2], dk2[3], dk2[4], dk2[5], dk2[6]
      #Finish off dot walk into an opposing unmatched endpoint if aligned ahead
      be_j, be_sc = -1, 1e9
      for ej_idx in ep_tree_b.query_ball_point((py, px), r=q_r_b):
        if ej_idx in ep_matched:
          continue
        ej = ep_nodes[ej_idx]
        if ej[4] == pcid:
          continue
        dye, dxe = ej[0] - py, ej[1] - px
        de = math.hypot(dye, dxe)
        eff_ge = float(max(dot_gap, dash_gap) if pw >= 4.5 else dot_gap)
        if de < 1.5 or (max(0.0, de - pr) > eff_ge and not _crosses_bridge((py, px), (ej[0], ej[1]))):
          continue
        if (fy * (dye / de) + fx * (dxe / de)) >= cos_dot and _compatible(plab, pdrop, ej[5], ej[6], 1.15, True) and de < be_sc:
          be_sc, be_j = de, ej_idx
      if be_j != -1:
        ej = ep_nodes[be_j]
        _draw_bridge_stop_on_hit(bridge_u8, (valid_u8 > 0) | (bridge_u8 > 0) | existing_br | stop_frame, (py, px), (ej[0], ej[1]), 3)
        ep_matched.add(be_j)
        dot_deg[best_k] = dot_deg.get(best_k, 0) + 1

  #Stage S2c: Pure dot / block-dash chains validated by min_chain_dots + spacing CV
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
        if d < 1.5 or (max(0.0, d - (db[6] + da[6])) > eff_g and not _crosses_bridge((db[0], db[1]), (da[0], da[1]))):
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
      has_anc = any(dot_deg.get(idx, 0) > 0 for idx in comp)
      if len(comp) < min_chain_dots and not has_anc:
        stats["rejected_short_chains"] += 1
        continue
      edge_dists, comp_edges = [], []
      for u in comp:
        for v in adj.get(u, ()):
          if u < v:
            edge_dists.append(math.hypot(dot_nodes[u][0] - dot_nodes[v][0], dot_nodes[u][1] - dot_nodes[v][1]))
            comp_edges.append((u, v))
      if len(edge_dists) >= 2 and not has_anc:
        if (float(np.std(edge_dists)) / max(1e-3, float(np.mean(edge_dists)))) > max_cv:
          stats["rejected_short_chains"] += 1
          continue
      for u, v in comp_edges:
        du, dv = dot_nodes[u], dot_nodes[v]
        _draw_bridge_stop_on_hit(bridge_u8, (valid_u8 > 0) | (bridge_u8 > 0) | existing_br | stop_frame, (du[0], du[1]), (dv[0], dv[1]), 3)
        dot_deg[u] = dot_deg.get(u, 0) + 1
        dot_deg[v] = dot_deg.get(v, 0) + 1

  #Stage S3: Curvature-steered chain tracking strictly for linked DASHED/DOTTED chains (never blind chords between long solid borders!)
  if np.any(bridge_u8 > 0):
    stats["steered_jumps"] = _run_steered_chain_gap_jumps(
      bridge_u8, valid_u8, active_alpha, existing_br, stop_frame, bridge_zone,
      ep_nodes, ep_matched, lab_cie, bg_drop,
      {"dash_gap": dash_gap, "txt_gap": min(txt_gap, max(dash_gap * 2, 48)), "use_spline": use_spline},
      _compatible, _crosses_bridge,
    )
    if bool(dotted_cfg.get("corner_closure_enabled", True)):
      stats["corner_closures"] = _close_convergent_dash_corners(
        bridge_u8, valid_u8, active_alpha, existing_br, stop_frame,
        ep_nodes, ep_matched, lab_cie, bg_drop,
        {
          "corner_max_gap_mult": min(1.25, float(dotted_cfg.get("corner_max_gap_mult", 1.25))),
          "corner_max_turn_deg": float(dotted_cfg.get("corner_max_turn_deg", 78.0)),
          "dash_gap": dash_gap,
        },
        _compatible,
      )

  #Stage S4: Strictly bounded local tip snap (ZERO infinite diagonal rays! Raw stroke walls ALWAYS hard-stop bridges!)
  linked_raw = ((valid_u8 > 0) | (bridge_u8 > 0)) & active_alpha
  n_lk, lbl_lk, st_lk, _ = cv2.connectedComponentsWithStats(linked_raw.astype(np.uint8), connectivity=8)
  has_br_lk = np.zeros(n_lk, dtype=bool)
  if np.any(bridge_u8 > 0):
    for cid_b in np.unique(lbl_lk[bridge_u8 > 0]):
      if cid_b > 0:
        has_br_lk[int(cid_b)] = True
  keep_lk = np.zeros(n_lk, dtype=bool)
  confirmed_comp = np.zeros(n_lk, dtype=bool)
  for ci in range(1, n_lk):
    area_ci = int(st_lk[ci, 4])
    span_ci = math.hypot(float(st_lk[ci, 2]), float(st_lk[ci, 3]))
    if area_ci >= 14 or span_ci >= 12.0:
      keep_lk[ci] = True
    if keep_lk[ci] and (has_br_lk[ci] or (span_ci >= 28.0 and area_ci >= 45)):
      confirmed_comp[ci] = True
  linked_u8 = (keep_lk[lbl_lk] & active_alpha).astype(np.uint8)

  if np.any(linked_u8):
    tip_list, _ = _extract_chain_open_tips(linked_u8, lbl_lk, confirmed_comp, stop_frame, ep_nodes, ep_matched, lab_cie, bg_drop)
    if len(tip_list) > 900:
      tip_list.sort(key=lambda t: -int(t["depth"]))
      tip_list = tip_list[:900]
    ray_angles = [0.0, math.radians(8.0), math.radians(-8.0)]
    max_local_r = min(12, max(6, int(round(dash_gap * 0.45))))
    init_walls = (valid_u8 > 0) | (bridge_u8 > 0) | existing_br

    def _ray_hit_pt(arg0_hy, arg1_hx, arg2_step, arg3_wall_mask, arg4_comp, arg5_ey, arg6_ex, arg7_mid, arg8_tail):
      for oy, ox in ((0, 0), (-1, 0), (1, 0), (0, -1), (0, 1)):
        ny, nx = arg0_hy + oy, arg1_hx + ox
        if 0 <= ny < ch and 0 <= nx < cw:
          if stop_frame[ny, nx]:
            return (ny, nx, True)
          if arg2_step >= 4 and arg3_wall_mask[ny, nx]:
            wid = int(lbl_lk[ny, nx])
            if wid != arg4_comp or (arg2_step >= 8 and ((ny - arg5_ey) ** 2 + (nx - arg6_ex) ** 2 > 49) and ((ny - arg7_mid[0]) ** 2 + (nx - arg7_mid[1]) ** 2 > 36) and ((ny - arg8_tail[0]) ** 2 + (nx - arg8_tail[1]) ** 2 > 36)):
              return (ny, nx, False)
      return None

    ray_cands = []
    for tip in tip_list:
      ey_i, ex_i, ty, tx, comp_id, mid_pt, tail_end = tip["ey"], tip["ex"], tip["ty"], tip["tx"], tip["comp_id"], tip["mid_pt"], tip["tail_end"]
      best_sc, best_ray = 1e9, None
      for ang in ray_angles:
        ca, sa = math.cos(ang), math.sin(ang)
        ry_d, rx_d = ty * ca - tx * sa, ty * sa + tx * ca
        for rad in range(1, max_local_r + 1):
          hy, hx = int(round(ey_i + ry_d * rad)), int(round(ex_i + rx_d * rad))
          if hy < 0 or hy >= ch or hx < 0 or hx >= cw:
            break
          hit = _ray_hit_pt(hy, hx, rad, init_walls, comp_id, ey_i, ex_i, mid_pt, tail_end)
          if hit is not None:
            #For snaps > 10 px to non-frame walls, require either bridge_zone occlusion or matching stroke colour
            is_frame_hit = bool(hit[2])
            if rad > 10 and (not is_frame_hit):
              h_lab = lab_cie[hit[0], hit[1]]
              h_drop = float(bg_drop[hit[0], hit[1]])
              if (not _compatible(tip["lab"], tip["drop"], h_lab, h_drop, 1.25, True)) and (not _crosses_bridge((ey_i, ex_i), (hit[0], hit[1]))):
                break
            sc_r = float(rad) * (1.0 + 0.25 * abs(ang)) * (0.85 if is_frame_hit else 1.0)
            if sc_r < best_sc:
              best_sc, best_ray = sc_r, (rad, ey_i, ex_i, ry_d, rx_d, comp_id, mid_pt, tail_end)
            break
      if best_ray is not None:
        ray_cands.append((best_sc, best_ray))

    ray_cands.sort(key=lambda t: t[0])
    live_walls = init_walls.copy()
    for _, (rad_est, ey_i, ex_i, ry_d, rx_d, comp_id, mid_pt, tail_end) in ray_cands:
      prev_pt = (ex_i, ey_i)
      ray_pts = []
      for step in range(1, int(rad_est) + 2):
        hy, hx = int(round(ey_i + ry_d * step)), int(round(ex_i + rx_d * step))
        if hy < 0 or hy >= ch or hx < 0 or hx >= cw:
          break
        ray_pts.append((prev_pt, (hx, hy)))
        prev_pt = (hx, hy)
        hit_pt = _ray_hit_pt(hy, hx, step, live_walls, comp_id, ey_i, ex_i, mid_pt, tail_end)
        if hit_pt is not None:
          ray_pts.append((prev_pt, (hit_pt[1], hit_pt[0])))
          break
      for p_a, p_b in ray_pts:
        cv2.line(bridge_u8, p_a, p_b, 1, 1)
      live_walls = (valid_u8 > 0) | (bridge_u8 > 0) | existing_br
      stats["rays_sealed"] += 1

  #Stage S6: Anchor-preserving dangling spur pruning + optional VLM repair_points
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
      tips_p = bridge_only & comb & (nb_c <= 1)
      if not np.any(tips_p):
        break
      pruned += int(np.count_nonzero(tips_p))
      comb[tips_p] = False
      bridge_only[tips_p] = False
    stats["spurs_pruned"] = pruned
    bridge_u8[bridge_orig & (~bridge_only)] = 0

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

  closed_mask = (cand_mask | (bridge_u8 > 0) | hard_barriers) & active_alpha
  #Return statement
  return closed_mask, (bridge_u8 > 0) & active_alpha, stats
