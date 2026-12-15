"""Harbinger v6.0 OWT-UCM Superpixel Watershed & Signed RAG Greedy Additive Edge Contraction (GAEC) Partitioner."""

import heapq
import math
import os
import sys

import cv2
import numpy as np
from scipy import ndimage
from skimage.segmentation import watershed

TRACE_DIR = os.path.dirname(os.path.abspath(__file__))
if TRACE_DIR not in sys.path:
  sys.path.insert(0, TRACE_DIR)

import harbinger_se2_lifting as hse2  # noqa: E402


def _build_owt_superpixels(arg0_p_boundary, arg1_active_alpha, arg2_min_seed_area=5):
  """Builds zero-leakage OWT superpixel basins via local interior height+distance minima (NEVER merges across boundary gaps!)."""
  #Convert from parameters
  active_alpha = arg1_active_alpha > 0
  p_b = np.clip(np.asarray(arg0_p_boundary, dtype=np.float32), 0.0, 1.0)

  #Declare local instance variables.
  ch, cw = active_alpha.shape[:2]

  #Guard clauses
  if not np.any(active_alpha):
    #Return statement
    return np.zeros((ch, cw), dtype=np.int32)

  #Function body — Smooth P_b gently (`sigma=0.85`) so anti-aliased crests hold crisp 1-px watershed ridges
  p_smooth = cv2.GaussianBlur(p_b, (0, 0), sigmaX=0.85, sigmaY=0.85)
  p_smooth[~active_alpha] = 2.0

  #Compute topological interiority via Distance Transform from candidate ridge crests (`p_smooth >= 0.14`)
  #Using strict `local minima` of scalar energy `p_smooth - 0.015 * min(EDT, 12)` guarantees dense local seeds separated by even subtle ridges!
  crest_wall = (p_smooth >= 0.14) | (~active_alpha)
  edt_wall = ndimage.distance_transform_edt(~crest_wall).astype(np.float32)
  #Tiny deterministic break-tie noise `(1e-5)` ensures planar flat interiors still pick well-spaced discrete minimum seeds!
  rng_tie = np.random.default_rng(42).uniform(0.0, 1e-4, size=(ch, cw)).astype(np.float32)
  seed_energy = p_smooth - 0.015 * np.minimum(edt_wall, 12.0) + rng_tie
  seed_energy[~active_alpha] = 9.0

  min_filt = ndimage.minimum_filter(seed_energy, size=13, mode="nearest")
  #Select isolated discrete local minimum pixels strictly away from high ridges (`p_smooth < 0.22`)
  seed_pts = active_alpha & (p_smooth < 0.22) & (seed_energy <= (min_filt + 1e-7))
  nl, markers, _, _ = cv2.connectedComponentsWithStats(seed_pts.astype(np.uint8), connectivity=8)

  #Fallback seeds: ensure every connected land component in active_alpha gets at least 1 basin seed
  na, lbl_a, _, _ = cv2.connectedComponentsWithStats(active_alpha.astype(np.uint8), connectivity=4)
  nxt_m = nl
  for aid in range(1, na):
    am = lbl_a == aid
    if not np.any(markers[am] > 0):
      ys_a, xs_a = np.where(am)
      best_i = int(np.argmin(p_smooth[ys_a, xs_a]))
      markers[ys_a[best_i], xs_a[best_i]] = nxt_m
      nxt_m += 1

  ws = watershed(p_smooth, markers=markers, mask=active_alpha, watershed_line=False).astype(np.int32)
  unlabeled = active_alpha & (ws <= 0)
  if np.any(unlabeled) and np.any(ws > 0):
    _, idx = ndimage.distance_transform_edt(ws <= 0, return_indices=True)
    ws[unlabeled] = ws[idx[0], idx[1]][unlabeled]

  #Return statement
  return ws


def _solve_gaec_signed_rag(arg0_ws_id, arg1_se2_fields, arg2_pat_id_map, arg3_active_alpha, arg4_cfg):
  """Vectorised Signed Region Adjacency Graph construction + exact Greedy Additive Edge Contraction (GAEC Multicut)."""
  #Convert from parameters
  active_alpha = arg3_active_alpha > 0
  cfg = arg4_cfg or {}
  pat_ids = arg2_pat_id_map.astype(np.int32) if arg2_pat_id_map is not None else np.zeros_like(arg0_ws_id)
  se2 = arg1_se2_fields or {}
  ws_id = arg0_ws_id.astype(np.int32)

  #Declare local instance variables.
  ch, cw = ws_id.shape[:2]
  fill_cfg = cfg.get("fill") or {}
  l_weight = min(0.38, float(np.clip(float(fill_cfg.get("l_weight", 0.65)), 0.0, 1.0)))
  lab_tol = float(fill_cfg.get("merge_across_barriers_lab_tol", 8.0))
  min_area = max(6, int(fill_cfg.get("min_segment_area_px", 30)))
  max_id = int(np.max(ws_id)) if np.any(ws_id > 0) else 0

  #Guard clauses
  if max_id <= 1:
    #Return statement
    return ws_id, 0

  #Function body — Per-basin geometry, pattern membership, raw & Amodal Optical Z-1 CIELAB centroids
  lab_fill = se2["lab_fill"].copy()
  lab_fill[:, :, 0] *= l_weight
  amo_raw = se2.get("amodal_lab_3d")
  has_amo = amo_raw is not None
  if has_amo:
    amo_fill = amo_raw.copy()
    amo_fill[:, :, 0] *= l_weight
  else:
    amo_fill = lab_fill
  hatch_3d = se2.get("p_hatch_mat_3d")
  aff_6 = se2.get("aff_6_3d")
  has_aff = aff_6 is not None
  p_raw = se2["p_raw_stroke"]
  p_bridge = se2["p_bridge"]
  p_step = se2["p_step"]
  p_3d = se2.get("p_border_3d")
  p_band = se2.get("p_seam_band_3d")
  if has_aff and p_band is not None:
    aff4_m = 0.5 * (aff_6[2] + aff_6[3])
    pb_wall = np.maximum.reduce([p_raw, 0.90 * p_bridge, 0.95 * p_3d if p_3d is not None else np.zeros_like(p_raw), 0.72 * np.minimum(p_band, aff4_m)])
  else:
    pb_wall = np.maximum.reduce([p_raw, 0.88 * p_bridge, 0.92 * p_3d if p_3d is not None else np.zeros_like(p_raw)])

  areas = np.bincount(ws_id.ravel(), minlength=max_id + 1).astype(np.int64)
  node_lab = np.zeros((max_id + 1, 3), dtype=np.float32)
  node_amo = np.zeros((max_id + 1, 3), dtype=np.float32)
  node_hatch = np.zeros(max_id + 1, dtype=np.float32)
  node_land = np.full(max_id + 1, 0.5, dtype=np.float32)
  node_pat = np.zeros(max_id + 1, dtype=np.int32)
  p_land_3d = se2.get("p_land_3d")
  sls = ndimage.find_objects(ws_id)
  for nid, sl in enumerate(sls, start=1):
    if sl is None or areas[nid] <= 0:
      continue
    nm = ws_id[sl] == nid
    pts = lab_fill[sl][nm]
    if len(pts) > 2048:
      pts = pts[::max(1, len(pts) // 2048)]
    node_lab[nid] = np.median(pts, axis=0)
    if has_amo:
      apts = amo_fill[sl][nm]
      if len(apts) > 2048:
        apts = apts[::max(1, len(apts) // 2048)]
      node_amo[nid] = np.median(apts, axis=0)
    else:
      node_amo[nid] = node_lab[nid]
    if hatch_3d is not None:
      node_hatch[nid] = float(np.mean(hatch_3d[sl][nm]))
    if p_land_3d is not None:
      node_land[nid] = float(np.mean(p_land_3d[sl][nm]))
    pv = pat_ids[sl][nm]
    pos_p = pv[pv > 0]
    node_pat[nid] = int(np.bincount(pos_p).argmax()) if len(pos_p) > 0 else 0

  #Vectorised extraction of all adjacent 4-connected seam pixels (`u < v`) + directional Z-2/aff_6 evidence
  h_m = (ws_id[:, :-1] > 0) & (ws_id[:, 1:] > 0) & (ws_id[:, :-1] != ws_id[:, 1:])
  v_m = (ws_id[:-1, :] > 0) & (ws_id[1:, :] > 0) & (ws_id[:-1, :] != ws_id[1:, :])
  hy, hx = np.where(h_m)
  vy, vx = np.where(v_m)
  u_h, v_h = ws_id[hy, hx], ws_id[hy, hx + 1]
  u_v, v_v = ws_id[vy, vx], ws_id[vy + 1, vx]
  w_h = np.maximum(pb_wall[hy, hx], pb_wall[hy, hx + 1])
  w_v = np.maximum(pb_wall[vy, vx], pb_wall[vy + 1, vx])
  r_h = np.maximum(p_raw[hy, hx], p_raw[hy, hx + 1])
  r_v = np.maximum(p_raw[vy, vx], p_raw[vy + 1, vx])
  s_h = np.maximum(p_step[hy, hx], p_step[hy, hx + 1])
  s_v = np.maximum(p_step[vy, vx], p_step[vy + 1, vx])
  if has_aff:
    a_h = 0.68 * aff_6[0, hy, hx] + 0.32 * aff_6[2, hy, hx]
    a_v = 0.68 * aff_6[1, vy, vx] + 0.32 * aff_6[3, vy, vx]
  else:
    a_h = np.zeros_like(w_h)
    a_v = np.zeros_like(w_v)

  u_all = np.concatenate((u_h, u_v)).astype(np.int64)
  v_all = np.concatenate((v_h, v_v)).astype(np.int64)
  w_all = np.concatenate((w_h, w_v)).astype(np.float32)
  r_all = np.concatenate((r_h, r_v)).astype(np.float32)
  s_all = np.concatenate((s_h, s_v)).astype(np.float32)
  a_all = np.concatenate((a_h, a_v)).astype(np.float32)

  if len(u_all) == 0:
    #Return statement
    return ws_id, 0

  swap = u_all > v_all
  ua = np.where(swap, v_all, u_all)
  vb = np.where(swap, u_all, v_all)
  stride = int(max_id + 1)
  keys = ua * stride + vb
  order = np.argsort(keys, kind="mergesort")
  keys_s = keys[order]
  w_s = w_all[order]
  r_s = r_all[order]
  s_s = s_all[order]
  a_s = a_all[order]
  uniq_k, start_i, counts = np.unique(keys_s, return_index=True, return_counts=True)

  #Build signed adjacency dict `adj[u][v]` + exact additive seam accumulators `(len_uv, wall_sum_uv, raw_sum_uv)`
  adj = {i: {} for i in range(1, max_id + 1) if areas[i] > 0}
  edge_len = {i: {} for i in range(1, max_id + 1) if areas[i] > 0}
  edge_wall_sum = {i: {} for i in range(1, max_id + 1) if areas[i] > 0}
  edge_raw_sum = {i: {} for i in range(1, max_id + 1) if areas[i] > 0}
  gaec_p = se2.get("gaec_params") or {}
  w_thr_ont = float(gaec_p.get("wall_thr", 0.25)) if has_aff else 0.34
  a_thr_ont = float(gaec_p.get("aff_thr", 0.32)) if has_aff else 0.42
  soft_tol = float(gaec_p.get("soft_fill_lab_tol", max(7.5, lab_tol * 1.15))) if gaec_p else max(7.5, lab_tol * 1.15)
  hatch_bias = float(gaec_p.get("hatch_merge_bias", 0.25))
  for k_idx, k_val in enumerate(uniq_k):
    u = int(k_val // stride)
    v = int(k_val % stride)
    s0 = int(start_i[k_idx])
    cnt = int(counts[k_idx])
    pb_seg = w_s[s0:s0 + cnt]
    raw_seg = r_s[s0:s0 + cnt]
    aff_seg = a_s[s0:s0 + cnt]
    mean_pb = float(np.mean(pb_seg))
    p50_pb = float(np.percentile(pb_seg, 50))
    mean_raw = float(np.mean(raw_seg))
    raw_frac = float(np.mean(raw_seg >= 0.35))
    br_frac = float(np.mean(pb_seg >= 0.30))
    mean_step = float(np.mean(s_s[s0:s0 + cnt]))
    de_fill = float(np.linalg.norm(node_lab[u] - node_lab[v]))
    de_amo = float(np.linalg.norm(node_amo[u] - node_amo[v]))
    dh_mat = abs(float(node_hatch[u]) - float(node_hatch[v]))
    pat_diff = bool(node_pat[u] != node_pat[v])

    wall_sc = 0.55 * mean_pb + 0.45 * p50_pb
    aff_sc = (0.55 * float(np.mean(aff_seg)) + 0.45 * float(np.percentile(aff_seg, 60))) if has_aff else 0.0
    h_de_lim = 9.0 + 3.0 * hatch_bias
    same_hatch_mat = has_amo and (node_hatch[u] > 0.42) and (node_hatch[v] > 0.42) and (dh_mat < 0.28) and (de_amo < h_de_lim)
    de_use = de_amo if has_amo else de_fill
    w_thr = w_thr_ont
    a_thr = a_thr_ont
    has_wall = (wall_sc >= w_thr) or (aff_sc >= a_thr) or (br_frac >= 0.52 and wall_sc >= max(0.19, w_thr - 0.04)) or (raw_frac >= 0.42 and mean_raw >= 0.24)
    has_soft_fill = (not same_hatch_mat) and (de_use >= max(8.5, soft_tol)) and (max(mean_step, aff_sc) >= 0.26)
    has_pat_cut = (not same_hatch_mat) and (pat_diff or (has_amo and dh_mat >= 0.38)) and (min(areas[u], areas[v]) >= max(360, min_area * 9) or de_use >= 7.5)

    if has_wall or has_soft_fill or has_pat_cut:
      rep_w = max(0.28, wall_sc * 1.55, aff_sc * 1.45, (de_use / 18.0) if has_soft_fill else 0.0, 0.90 if has_pat_cut else 0.0)
      edge_w = -rep_w * float(cnt)
    else:
      #Attractive merge affinity across weak/noise/clutter seams inside uniform Amodal materials (`> 0`)
      att_w = max(0.05, 0.85 - 1.55 * max(wall_sc, 0.80 * aff_sc) - 0.45 * (de_use / max(5.5, soft_tol)))
      edge_w = att_w * float(cnt)

    w_sum_v = float(np.sum(pb_seg))
    r_sum_v = float(np.sum(raw_seg >= 0.35))
    adj[u][v] = edge_w
    adj[v][u] = edge_w
    edge_len[u][v] = float(cnt)
    edge_len[v][u] = float(cnt)
    edge_wall_sum[u][v] = w_sum_v
    edge_wall_sum[v][u] = w_sum_v
    edge_raw_sum[u][v] = r_sum_v
    edge_raw_sum[v][u] = r_sum_v

  #Exact Heap-driven Greedy Additive Edge Contraction (GAEC)
  parent = list(range(max_id + 1))

  def _find(arg0_x):
    n = arg0_x
    while parent[n] != n:
      parent[n] = parent[parent[n]]
      n = parent[n]
    return n

  heap = []
  for u, nbrs in adj.items():
    for v, ew in nbrs.items():
      if u < v and ew > 0.0:
        heapq.heappush(heap, (-ew, u, v))

  alive = {i for i in range(1, max_id + 1) if areas[i] > 0}
  merge_count = 0
  while heap:
    neg_w, u0, v0 = heapq.heappop(heap)
    if (u0 not in alive) or (v0 not in alive):
      continue
    w_cur = adj[u0].get(v0, 0.0)
    if w_cur <= 0.0 or abs(-neg_w - w_cur) > 1e-6:
      continue
    #Keep pattern & strong colour mismatch isolated from transitive large-basin leakage (respecting same-material amodal hatching)
    same_hat_uv = has_amo and (node_hatch[u0] > 0.45) and (node_hatch[v0] > 0.45) and (abs(float(node_hatch[u0]) - float(node_hatch[v0])) < 0.25)
    if (not same_hat_uv) and node_pat[u0] != node_pat[v0] and min(areas[u0], areas[v0]) >= max(160, min_area * 4):
      continue
    amo_ref = node_amo if has_amo else node_lab
    de_uv = float(np.linalg.norm(amo_ref[u0] - amo_ref[v0]))
    de_ab_uv = math.hypot(float(amo_ref[u0, 1] - amo_ref[v0, 1]), float(amo_ref[u0, 2] - amo_ref[v0, 2]))
    len_uv = max(1.0, edge_len[u0].get(v0, 1.0))
    mean_pb_uv = edge_wall_sum[u0].get(v0, 0.0) / len_uv
    #Prevent a short leaky gap from contracting across a verified learned wall after earlier merges!
    if has_aff and mean_pb_uv >= 0.22 and min(areas[u0], areas[v0]) >= max(450, min_area * 12):
      continue
    #Only block merge across L*-only hillshading when boundary wall or chromatic shift supports a real border!
    if de_uv > max(soft_tol * 1.45, 16.0) and min(areas[u0], areas[v0]) >= max(120, min_area * 3) and (mean_pb_uv >= 0.16 or de_ab_uv >= 7.5):
      continue

    #Contract smaller node `v_c` into larger node `u_c` & sum incident edge weights additively!
    u_c, v_c = (u0, v0) if areas[u0] >= areas[v0] else (v0, u0)
    tot_a = areas[u_c] + areas[v_c]
    node_lab[u_c] = (node_lab[u_c] * float(areas[u_c]) + node_lab[v_c] * float(areas[v_c])) / float(max(1, tot_a))
    node_amo[u_c] = (node_amo[u_c] * float(areas[u_c]) + node_amo[v_c] * float(areas[v_c])) / float(max(1, tot_a))
    node_hatch[u_c] = (node_hatch[u_c] * float(areas[u_c]) + node_hatch[v_c] * float(areas[v_c])) / float(max(1, tot_a))
    node_land[u_c] = (node_land[u_c] * float(areas[u_c]) + node_land[v_c] * float(areas[v_c])) / float(max(1, tot_a))
    areas[u_c] = tot_a
    if node_pat[u_c] == 0 and areas[v_c] > areas[u_c] // 2:
      node_pat[u_c] = node_pat[v_c]
    parent[v_c] = u_c
    alive.discard(v_c)
    merge_count += 1

    def _contract_nodes(arg0_into, arg1_from):
      adj[arg0_into].pop(arg1_from, None)
      edge_len[arg0_into].pop(arg1_from, None)
      edge_wall_sum[arg0_into].pop(arg1_from, None)
      edge_raw_sum[arg0_into].pop(arg1_from, None)
      v_nbrs = adj.pop(arg1_from, {})
      v_len = edge_len.pop(arg1_from, {})
      v_ws = edge_wall_sum.pop(arg1_from, {})
      v_rs = edge_raw_sum.pop(arg1_from, {})
      out_pushed = []
      for x, w_vx in v_nbrs.items():
        if x == arg0_into or (x not in alive):
          continue
        adj[x].pop(arg1_from, None)
        edge_len[x].pop(arg1_from, None)
        edge_wall_sum[x].pop(arg1_from, None)
        edge_raw_sum[x].pop(arg1_from, None)
        new_w = adj[arg0_into].get(x, 0.0) + w_vx
        adj[arg0_into][x] = new_w
        adj[x][arg0_into] = new_w
        nl_v = edge_len[arg0_into].get(x, 0.0) + v_len.get(x, 0.0)
        nw_v = edge_wall_sum[arg0_into].get(x, 0.0) + v_ws.get(x, 0.0)
        nr_v = edge_raw_sum[arg0_into].get(x, 0.0) + v_rs.get(x, 0.0)
        edge_len[arg0_into][x] = nl_v
        edge_len[x][arg0_into] = nl_v
        edge_wall_sum[arg0_into][x] = nw_v
        edge_wall_sum[x][arg0_into] = nw_v
        edge_raw_sum[arg0_into][x] = nr_v
        edge_raw_sum[x][arg0_into] = nr_v
        if new_w > 0.0:
          out_pushed.append(x)
      return out_pushed

    for x_p in _contract_nodes(u_c, v_c):
      a_k, b_k = (u_c, x_p) if u_c < x_p else (x_p, u_c)
      heapq.heappush(heap, (-adj[u_c][x_p], a_k, b_k))

  #Post-GAEC Exact Seam Cleanup: dissolve unenclosed mountain-tick islands & border blisters across their weakest open seam!
  for _pass in range(3):
    changed_p = False
    for nid in list(sorted(alive, key=lambda x: areas[x])):
      if nid not in alive:
        continue
      nbrs = adj.get(nid, {})
      if not nbrs:
        continue
      a_n = int(areas[nid])
      if a_n < min_area:
        best_nb = max(nbrs.keys(), key=lambda nb: (adj[nid][nb], areas[nb]))
      elif len(nbrs) == 1 and a_n < max(4500, min_area * 80):
        nb0 = next(iter(nbrs))
        #NEVER swallow a distinct land island into ocean (or ocean lake into land)!
        land_sea_mismatch = (p_land_3d is not None) and (abs(float(node_land[nid]) - float(node_land[nb0])) >= 0.35)
        if land_sea_mismatch:
          continue
        l0 = max(1.0, edge_len[nid].get(nb0, 1.0))
        mean_pb0 = edge_wall_sum[nid].get(nb0, 0.0) / l0
        raw_frac0 = edge_raw_sum[nid].get(nb0, 0.0) / l0
        ref_n = node_amo if has_amo else node_lab
        de_ab0 = math.hypot(float(ref_n[nid, 1] - ref_n[nb0, 1]), float(ref_n[nid, 2] - ref_n[nb0, 2]))
        de0 = math.hypot(0.45 * float(ref_n[nid, 0] - ref_n[nb0, 0]), de_ab0)
        if (mean_pb0 < 0.14 and raw_frac0 < 0.10 and de_ab0 < 6.5 and node_pat[nid] == node_pat[nb0]) or (de0 < max(soft_tol * 1.15, 10.5) and (mean_pb0 < 0.48 or raw_frac0 < 0.45)):
          best_nb = nb0
        else:
          continue
      else:
        cands_b = []
        ref_n = node_amo if has_amo else node_lab
        for nb in nbrs:
          if (p_land_3d is not None) and (abs(float(node_land[nid]) - float(node_land[nb])) >= 0.35):
            continue
          l_b = max(1.0, edge_len[nid].get(nb, 1.0))
          mean_pb_b = edge_wall_sum[nid].get(nb, 0.0) / l_b
          raw_frac_b = edge_raw_sum[nid].get(nb, 0.0) / l_b
          de_ab_b = math.hypot(float(ref_n[nid, 1] - ref_n[nb, 1]), float(ref_n[nid, 2] - ref_n[nb, 2]))
          de_b = math.hypot(0.45 * float(ref_n[nid, 0] - ref_n[nb, 0]), de_ab_b)
          is_zero_wall = (mean_pb_b < 0.14) and (raw_frac_b < 0.10) and (de_ab_b < 6.5) and (node_pat[nid] == node_pat[nb]) and (areas[nb] >= areas[nid])
          is_tiny_flat_loop = (len(nbrs) <= 3) and (a_n < max(360, min_area * 8)) and (areas[nb] >= 8 * a_n) and (de_b < 6.5) and (mean_pb_b < 0.50 and raw_frac_b < 0.45)
          is_same_fill_blister = (len(nbrs) <= 3) and (a_n < max(1600, min_area * 32)) and (areas[nb] >= 25 * a_n) and (de_b < 5.5) and (mean_pb_b < 0.48 and raw_frac_b < 0.42)
          is_small_blister = (len(nbrs) <= 3) and (a_n < max(1100, min_area * 24)) and (de_b < max(soft_tol * 1.0, 9.0)) and (mean_pb_b < 0.44 and raw_frac_b < 0.42)
          if is_zero_wall or is_small_blister or is_tiny_flat_loop or is_same_fill_blister:
            cands_b.append((mean_pb_b + 0.5 * raw_frac_b, -areas[nb], nb))
        if not cands_b:
          continue
        cands_b.sort()
        best_nb = cands_b[0][2]

      if best_nb in alive and best_nb != nid:
        tot_b = areas[best_nb] + areas[nid]
        node_lab[best_nb] = (node_lab[best_nb] * float(areas[best_nb]) + node_lab[nid] * float(areas[nid])) / float(max(1, tot_b))
        parent[nid] = best_nb
        areas[best_nb] = tot_b
        alive.discard(nid)
        adj[best_nb].pop(nid, None)
        edge_len[best_nb].pop(nid, None)
        edge_wall_sum[best_nb].pop(nid, None)
        edge_raw_sum[best_nb].pop(nid, None)
        v_len = edge_len.pop(nid, {})
        v_ws = edge_wall_sum.pop(nid, {})
        v_rs = edge_raw_sum.pop(nid, {})
        for x, w_nx in adj.pop(nid, {}).items():
          if x != best_nb and x in alive:
            adj[x].pop(nid, None)
            edge_len[x].pop(nid, None)
            edge_wall_sum[x].pop(nid, None)
            edge_raw_sum[x].pop(nid, None)
            adj[best_nb][x] = adj[best_nb].get(x, 0.0) + w_nx
            adj[x][best_nb] = adj[best_nb][x]
            nl_m = edge_len[best_nb].get(x, 0.0) + v_len.get(x, 0.0)
            nw_m = edge_wall_sum[best_nb].get(x, 0.0) + v_ws.get(x, 0.0)
            nr_m = edge_raw_sum[best_nb].get(x, 0.0) + v_rs.get(x, 0.0)
            edge_len[best_nb][x] = nl_m
            edge_len[x][best_nb] = nl_m
            edge_wall_sum[best_nb][x] = nw_m
            edge_wall_sum[x][best_nb] = nw_m
            edge_raw_sum[best_nb][x] = nr_m
            edge_raw_sum[x][best_nb] = nr_m
        merge_count += 1
        changed_p = True
    if not changed_p:
      break

  #Remap pixel grid compactly `1..K` & enforce single connected component per segment unless split below 4 px
  lut = np.zeros(max_id + 1, dtype=np.int32)
  remap = {}
  next_k = 1
  for i in range(1, max_id + 1):
    if areas[i] <= 0:
      continue
    rt = _find(i)
    if rt not in remap:
      remap[rt] = next_k
      next_k += 1
    lut[i] = remap[rt]

  #Return statement
  return lut[ws_id] * active_alpha.astype(np.int32), int(merge_count)


def partition_via_se2_mutex_gaec(arg0_stage0, arg1_p1, arg2_p2, arg3_active_alpha, arg4_cfg, arg5_use_cuda=True, arg6_border_frame=None):
  """Unified Harbinger v6.0 3D-SE(2) + Kovesi + OWT-Watershed + Signed RAG GAEC solver returning crisp atomic regions & true closing bridges."""
  #Convert from parameters
  active_alpha = arg3_active_alpha > 0
  border_frame = (arg6_border_frame > 0) & active_alpha if arg6_border_frame is not None else np.zeros(active_alpha.shape[:2], dtype=bool)
  cfg = arg4_cfg or {}
  p1 = arg1_p1 or {}
  p2 = arg2_p2 or {}
  s0 = arg0_stage0 or {}
  use_cuda = bool(arg5_use_cuda)

  #Declare local instance variables.
  ch, cw = active_alpha.shape[:2]

  #Guard clauses
  if not np.any(active_alpha):
    empty = np.zeros((ch, cw), dtype=bool)
    #Return statement
    return np.zeros((ch, cw), dtype=np.int32), {
      "k_fill": 0, "k_final": 0, "k_raw_shatter": 0, "k_stroke": 0, "slivers_absorbed": 0,
      "winning_bridge_mask": empty, "p_boundary": np.zeros((ch, cw), dtype=np.float32),
    }

  #Function body
  se2 = hse2.compute_se2_lifted_fields(s0, p1, p2, active_alpha, cfg, arg5_use_cuda=use_cuda)
  ws_id = _build_owt_superpixels(se2["p_boundary"], active_alpha, arg2_min_seed_area=5)
  k_ws = int(np.count_nonzero(np.unique(ws_id) > 0))
  atomic_id, merge_n = _solve_gaec_signed_rag(
    ws_id, se2, p1.get("pattern_id_map"), active_alpha, cfg,
  )

  #Final 4-conn split check + sliver absorption so every region ID is 1 contiguous polygon
  min_a = max(6, int((cfg.get("fill") or {}).get("min_segment_area_px", 30)))
  clean_id = np.zeros((ch, cw), dtype=np.int32)
  cur_i = 1
  for old_i, sl in enumerate(ndimage.find_objects(atomic_id), start=1):
    if sl is None:
      continue
    nc, cl, cs, _ = cv2.connectedComponentsWithStats((atomic_id[sl] == old_i).astype(np.uint8), connectivity=4)
    sub_out = clean_id[sl]
    for ci in range(1, nc):
      if int(cs[ci, cv2.CC_STAT_AREA]) >= 6:
        sub_out[cl == ci] = cur_i
        cur_i += 1
  unlab = active_alpha & (clean_id <= 0)
  if np.any(unlab) and np.any(clean_id > 0):
    _, idx = ndimage.distance_transform_edt(clean_id <= 0, return_indices=True)
    clean_id[unlab] = clean_id[idx[0], idx[1]][unlab]

  #Absorb tiny < min_a slivers into strongest perimeter neighbor cleanly
  for sid, sl in enumerate(ndimage.find_objects(clean_id), start=1):
    if sl is None:
      continue
    ya, yb = max(0, sl[0].start - 1), min(ch, sl[0].stop + 1)
    xa, xb = max(0, sl[1].start - 1), min(cw, sl[1].stop + 1)
    sub_g = clean_id[ya:yb, xa:xb]
    cm = sub_g == sid
    if 0 < int(np.count_nonzero(cm)) < min_a:
      dil = ndimage.binary_dilation(cm, iterations=1) & (~cm)
      nbrs = sub_g[dil]
      pos = nbrs[(nbrs > 0) & (nbrs != sid)]
      if len(pos) > 0:
        uv, cnts = np.unique(pos, return_counts=True)
        sub_g[cm] = int(uv[int(np.argmax(cnts))])

  #Coastline ownership alignment: assign black coastline ink pixels along ocean/land boundary to the adjacent land polygon
  p_land = se2.get("p_land_3d")
  p_3d_c = se2.get("p_border_3d")
  if p_land is not None and np.any(clean_id > 0):
    sea_mask = np.zeros((ch, cw), dtype=bool)
    land_mask = np.zeros((ch, cw), dtype=bool)
    for sid in np.unique(clean_id):
      if sid <= 0:
        continue
      rm = clean_id == int(sid)
      mp = float(np.mean(p_land[rm]))
      if mp < 0.25:
        sea_mask |= rm
      elif mp >= 0.55:
        land_mask |= rm
    if np.any(sea_mask) and np.any(land_mask):
      near_land = cv2.dilate(land_mask.astype(np.uint8), np.ones((7, 7), np.uint8)) > 0
      coast_ink = (p_3d_c >= 0.32) if p_3d_c is not None else np.zeros((ch, cw), dtype=bool)
      encroach = sea_mask & near_land & ((p_land >= 0.38) | coast_ink)
      if np.any(encroach):
        _, idx_l = ndimage.distance_transform_edt(~land_mask, return_indices=True)
        clean_id[encroach] = clean_id[idx_l[0], idx_l[1]][encroach]

  final_id = np.zeros((ch, cw), dtype=np.int32)
  for new_k, old_k in enumerate([int(v) for v in np.unique(clean_id) if v > 0], start=1):
    final_id[clean_id == old_k] = new_k

  #Honest `winning_bridge_mask`: exact final seam pixels closed by SE(2) elastica / fill transitions where raw ink had gaps
  final_seams = np.zeros((ch, cw), dtype=bool)
  h_s = (final_id[:, :-1] > 0) & (final_id[:, 1:] > 0) & (final_id[:, :-1] != final_id[:, 1:])
  v_s = (final_id[:-1, :] > 0) & (final_id[1:, :] > 0) & (final_id[:-1, :] != final_id[1:, :])
  final_seams[:, :-1] |= h_s
  final_seams[:, 1:] |= h_s
  final_seams[:-1, :] |= v_s
  final_seams[1:, :] |= v_s

  raw_st = (p2.get("stroke_wall_raw") > 0) & active_alpha if p2.get("stroke_wall_raw") is not None else np.zeros((ch, cw), dtype=bool)
  #Include direct MoE-verified Z-2 border ink (`p_border_3d >= 0.48`) on final seams as true border evidence (NOT synthetic gap bridges!)
  p_b3_fin = se2.get("p_border_3d")
  has_b3_fin = (p_b3_fin is not None) and (np.max(p_b3_fin) > 1e-4)
  learned_ink_seam = (final_seams & (p_b3_fin >= 0.48)) if has_b3_fin else np.zeros((ch, cw), dtype=bool)
  verified_ink = (raw_st & (se2.get("p_seam_band_3d", np.ones((ch, cw), dtype=np.float32)) >= 0.22)) | learned_ink_seam if has_b3_fin else raw_st
  raw_dil = cv2.dilate(verified_ink.astype(np.uint8), np.ones((5, 5), np.uint8)) > 0
  #Exclude outer canvas rim & border frame from synthetic bridge counts (`unsup_bridge_frac` measures strictly interior inkless gaps)
  frame_rim = border_frame.copy()
  frame_rim[:8, :] = True
  frame_rim[-8:, :] = True
  frame_rim[:, :36] = True
  frame_rim[:, -8:] = True
  frame_rim = cv2.dilate(frame_rim.astype(np.uint8), np.ones((7, 7), np.uint8)) > 0
  winning_bridge = final_seams & (~raw_dil) & (~frame_rim) & (se2["p_bridge"] >= 0.22) & active_alpha
  k_fin = int(np.max(final_id)) if np.any(final_id > 0) else 0

  #Return statement
  return final_id, {
    "k_fill": int(p1.get("k_fill", 0)),
    "k_final": k_fin,
    "k_raw_shatter": k_ws,
    "k_stroke": int(p2.get("k_stroke", 0)),
    "p_boundary": se2["p_boundary"],
    "se2_fields": se2,
    "slivers_absorbed": int(merge_n),
    "verified_ink_wall": verified_ink & active_alpha,
    "winning_bridge_mask": winning_bridge,
  }
