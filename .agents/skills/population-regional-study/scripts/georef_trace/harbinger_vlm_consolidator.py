"""Harbinger v6.0 Iterative Material & VLM Segment Consolidator (Optical Z-Stack + Multi-Range Affinity)."""

import json
import math
import os

import cv2
import numpy as np
from scipy import ndimage


def _compute_interface_stats(arg0_seg_id, arg1_se2_fields):
  """Extracts exact per-pair seam interface stats `(len_uv, p3d_mean, aff1_mean, aff4_mean, pband_mean)` in pure vectorised NumPy."""
  #Convert from parameters
  seg = np.asarray(arg0_seg_id, dtype=np.int32)
  se2 = arg1_se2_fields or {}

  #Declare local instance variables.
  ch, cw = seg.shape[:2]
  p_3d = se2.get("p_border_3d")
  p_band = se2.get("p_seam_band_3d")
  p_raw = se2.get("p_raw_stroke")
  aff_6 = se2.get("aff_6_3d")
  has_learned = (p_3d is not None) and (aff_6 is not None) and (np.max(p_3d) > 1e-4)

  k3 = np.ones((3, 3), dtype=np.uint8)
  p_raw_d = cv2.dilate(p_raw.astype(np.float32), k3) if p_raw is not None else np.zeros((ch, cw), dtype=np.float32)
  if has_learned:
    #3x3 max-pool `p_3d` and corroborate with `p_raw` so a 1-px watershed ridge offset NEVER hides a crisp border stroke!
    p_3d_d = cv2.dilate(p_3d.astype(np.float32), k3)
    wall_1 = np.maximum.reduce([p_3d_d, 0.82 * p_raw_d, 0.55 * (aff_6[0] + aff_6[1]) * 0.5])
    wall_mid = np.maximum(p_band if p_band is not None else p_3d_d, 0.5 * (aff_6[2] + aff_6[3]))
  else:
    wall_1 = p_raw_d
    wall_mid = se2.get("p_bridge") if se2.get("p_bridge") is not None else wall_1

  h_m = (seg[:, :-1] > 0) & (seg[:, 1:] > 0) & (seg[:, :-1] != seg[:, 1:])
  v_m = (seg[:-1, :] > 0) & (seg[1:, :] > 0) & (seg[:-1, :] != seg[1:, :])
  hy, hx = np.where(h_m)
  vy, vx = np.where(v_m)

  u_all = np.concatenate((seg[hy, hx], seg[vy, vx])).astype(np.int64)
  v_all = np.concatenate((seg[hy, hx + 1], seg[vy + 1, vx])).astype(np.int64)
  w1_all = np.concatenate((np.maximum(wall_1[hy, hx], wall_1[hy, hx + 1]), np.maximum(wall_1[vy, vx], wall_1[vy + 1, vx]))).astype(np.float32)
  wm_all = np.concatenate((np.maximum(wall_mid[hy, hx], wall_mid[hy, hx + 1]), np.maximum(wall_mid[vy, vx], wall_mid[vy + 1, vx]))).astype(np.float32)

  #Guard clauses
  if len(u_all) == 0:
    #Return statement
    return {}, False

  #Function body
  swap = u_all > v_all
  ua = np.where(swap, v_all, u_all)
  vb = np.where(swap, u_all, v_all)
  max_id = int(np.max(seg))
  stride = max_id + 1
  keys = ua * stride + vb
  order = np.argsort(keys, kind="mergesort")
  keys_s = keys[order]
  w1_s = w1_all[order]
  wm_s = wm_all[order]
  uniq_k, start_i, counts = np.unique(keys_s, return_index=True, return_counts=True)

  pairs = {}
  for k_idx, k_val in enumerate(uniq_k):
    u = int(k_val // stride)
    v = int(k_val % stride)
    s0 = int(start_i[k_idx])
    cnt = int(counts[k_idx])
    seg1 = w1_s[s0:s0 + cnt]
    segm = wm_s[s0:s0 + cnt]
    pairs[(u, v)] = {
      "cnt": cnt,
      "p60": float(np.percentile(seg1, 60)),
      "strong_frac": float(np.mean(seg1 >= 0.45)),
      "w1_mean": float(np.mean(seg1)),
      "wm_mean": float(np.mean(segm)),
      "zero_frac": float(np.mean(segm < 0.14)),
    }

  #Return statement
  return pairs, has_learned


def _render_uncertain_pairs_sheet(arg0_hr_rgb, arg1_amodal_lab, arg2_seg_id, arg3_pairs, arg4_out_path):
  """Renders a read-only visual inspection contact sheet of the top borderline pairs `(u, v)` for VLM consolidation audit."""
  #Convert from parameters
  rgb = np.asarray(arg0_hr_rgb, dtype=np.uint8)
  amo_lab = arg1_amodal_lab
  seg = np.asarray(arg2_seg_id, dtype=np.int32)
  pairs = list(arg3_pairs or [])[:8]
  out_path = str(arg4_out_path)

  #Guard clauses
  if not pairs:
    #Return statement
    return None

  #Function body
  ch, cw = rgb.shape[:2]
  if amo_lab is not None:
    lab_u8 = np.zeros((ch, cw, 3), dtype=np.uint8)
    lab_u8[:, :, 0] = np.clip(amo_lab[:, :, 0] * 2.55, 0, 255).astype(np.uint8)
    lab_u8[:, :, 1] = np.clip(amo_lab[:, :, 1] + 128.0, 0, 255).astype(np.uint8)
    lab_u8[:, :, 2] = np.clip(amo_lab[:, :, 2] + 128.0, 0, 255).astype(np.uint8)
    amo_rgb = cv2.cvtColor(lab_u8, cv2.COLOR_LAB2RGB)
  else:
    amo_rgb = rgb.copy()

  rows = []
  panel_sz = 224
  for pi, item in enumerate(pairs, start=1):
    u, v = int(item["u"]), int(item["v"])
    uv_mask = (seg == u) | (seg == v)
    ys, xs = np.where(uv_mask)
    if len(ys) == 0:
      continue
    ya = max(0, int(ys.min()) - 28)
    yb = min(ch, int(ys.max()) + 29)
    xa = max(0, int(xs.min()) - 28)
    xb = min(cw, int(xs.max()) + 29)

    c_raw = cv2.resize(rgb[ya:yb, xa:xb], (panel_sz, panel_sz), interpolation=cv2.INTER_AREA)
    c_amo = cv2.resize(amo_rgb[ya:yb, xa:xb], (panel_sz, panel_sz), interpolation=cv2.INTER_AREA)
    c_lbl = c_raw.copy()
    sub_u = cv2.resize((seg[ya:yb, xa:xb] == u).astype(np.uint8), (panel_sz, panel_sz), interpolation=cv2.INTER_NEAREST) > 0
    sub_v = cv2.resize((seg[ya:yb, xa:xb] == v).astype(np.uint8), (panel_sz, panel_sz), interpolation=cv2.INTER_NEAREST) > 0
    c_lbl[sub_u] = (c_lbl[sub_u].astype(np.float32) * 0.45 + np.array([235, 85, 65]) * 0.55).astype(np.uint8)
    c_lbl[sub_v] = (c_lbl[sub_v].astype(np.float32) * 0.45 + np.array([65, 165, 235]) * 0.55).astype(np.uint8)

    strip = np.hstack([c_raw, c_amo, c_lbl])
    hdr = f"P{pi}: {u}<->{v} w={item['w1_mean']:.2f} wm={item['wm_mean']:.2f} dE={item['de_amodal']:.1f}"
    cv2.putText(strip, hdr, (8, 18), cv2.FONT_HERSHEY_SIMPLEX, 0.46, (255, 255, 255), 3, cv2.LINE_AA)
    cv2.putText(strip, hdr, (8, 18), cv2.FONT_HERSHEY_SIMPLEX, 0.46, (20, 20, 20), 1, cv2.LINE_AA)
    rows.append(strip)

  if not rows:
    #Return statement
    return None

  sheet = np.vstack(rows)
  os.makedirs(os.path.dirname(os.path.abspath(out_path)), exist_ok=True)
  cv2.imwrite(out_path, cv2.cvtColor(sheet, cv2.COLOR_RGB2BGR))
  #Return statement
  return out_path


def consolidate_segments_iterative(
  arg0_atomic_id,
  arg1_hr_rgb,
  arg2_se2_fields,
  arg3_active_alpha,
  arg4_params=None,
  arg5_vlm_fn=None,
  arg6_out_dir="",
):
  """Runs iterative material/affinity + VLM candidate consolidation until segments stabilise into final units."""
  #Convert from parameters
  active_alpha = np.asarray(arg3_active_alpha) > 0
  out_dir = str(arg6_out_dir or "").strip()
  params = arg4_params or {}
  rgb = np.asarray(arg1_hr_rgb, dtype=np.uint8)
  se2 = arg2_se2_fields or {}
  seg = np.asarray(arg0_atomic_id, dtype=np.int32).copy()

  #Declare local instance variables.
  amo_lab = se2.get("amodal_lab_3d")
  explicit_merges = params.get("vlm_merge_pairs") or []
  hatch_3d = se2.get("p_hatch_mat_3d")
  max_iters = max(1, int(params.get("vlm_consolidation_iters", 3)))
  total_merges = 0
  uncertain_report = []

  #Apply any explicit verified VLM/operator pair merges first
  for pair in explicit_merges:
    if isinstance(pair, (list, tuple)) and len(pair) >= 2:
      u_m, v_m = int(pair[0]), int(pair[1])
      if u_m > 0 and v_m > 0 and u_m != v_m:
        seg[seg == v_m] = u_m
        total_merges += 1

  #Iterative material-affinity & ambiguous-interface consolidation rounds
  for round_i in range(max_iters):
    max_id = int(np.max(seg)) if np.any(seg > 0) else 0
    if max_id <= 1:
      break
    pairs, has_learned = _compute_interface_stats(seg, se2)
    if not pairs:
      break

    areas = np.bincount(seg.ravel(), minlength=max_id + 1).astype(np.int64)
    lab_ref = amo_lab if amo_lab is not None else se2.get("lab_fill")
    node_lab = np.zeros((max_id + 1, 3), dtype=np.float32)
    node_hatch = np.zeros(max_id + 1, dtype=np.float32)
    sls = ndimage.find_objects(seg)
    for nid, sl in enumerate(sls, start=1):
      if sl is None or areas[nid] <= 0:
        continue
      nm = seg[sl] == nid
      if lab_ref is not None:
        pts = lab_ref[sl][nm]
        if len(pts) > 1536:
          pts = pts[::max(1, len(pts) // 1536)]
        node_lab[nid] = np.median(pts, axis=0)
      if hatch_3d is not None:
        node_hatch[nid] = float(np.mean(hatch_3d[sl][nm]))

    #Count topological neighbor degree & total shared perimeter per segment for pocket/dot absorption
    deg_cnt = {}
    perim_tot = {}
    for (u_d, v_d), st_d in pairs.items():
      deg_cnt[u_d] = deg_cnt.get(u_d, 0) + 1
      deg_cnt[v_d] = deg_cnt.get(v_d, 0) + 1
      perim_tot[u_d] = perim_tot.get(u_d, 0) + int(st_d["cnt"])
      perim_tot[v_d] = perim_tot.get(v_d, 0) + int(st_d["cnt"])
    tot_active_px = max(1, int(np.count_nonzero(active_alpha)))

    #Rank adjacent pairs by material coherence and weakness of learned Z-2 wall
    merge_cands = []
    uncertain_round = []
    for (u, v), st in pairs.items():
      de_amo = float(np.linalg.norm(node_lab[u] - node_lab[v])) if lab_ref is not None else 99.0
      dh = abs(float(node_hatch[u]) - float(node_hatch[v])) if hatch_3d is not None else 0.0
      w1 = float(st["w1_mean"])
      wm = float(st["wm_mean"])
      p60 = float(st["p60"])
      sf = float(st.get("strong_frac", 0.0))
      au, av = int(areas[u]), int(areas[v])
      min_a, max_a = min(au, av), max(au, av)
      small_id = u if au <= av else v
      cnt = int(st["cnt"])
      encl_frac = float(cnt) / float(max(1, perim_tot.get(small_id, cnt)))

      #NEVER auto-merge across a confirmed crisp Z-2 / ink wall (`strong_frac >= 0.35` or `p60 >= 0.42`)!
      has_crisp_wall = (sf >= 0.35) or (p60 >= 0.42)
      is_mat_same = has_learned and (not has_crisp_wall) and (de_amo < 7.0) and (dh < 0.22) and (w1 < 0.24) and (wm < 0.26)
      is_tiny_enclosed = has_learned and (not has_crisp_wall) and (min_a < 220) and (w1 < 0.34) and (de_amo < 10.0) and (dh < 0.25)
      is_text_pocket = has_learned and (not has_crisp_wall) and (min_a < min(2400, int(0.010 * tot_active_px))) and (max_a >= 7 * min_a) and (de_amo < 4.5) and (dh < 0.20) and (w1 < 0.32) and (encl_frac >= 0.55)
      is_enclosed_dot = has_learned and (deg_cnt.get(small_id, 99) == 1) and (min_a < 200) and (de_amo < 12.0) and (dh < 0.25) and (sf < 0.55)
      if is_mat_same or is_tiny_enclosed or is_text_pocket or is_enclosed_dot:
        score_m = (0.05 - encl_frac) if is_text_pocket else (w1 + 0.02 * de_amo)
        merge_cands.append((score_m, u, v))
      elif has_learned and (0.26 <= w1 <= 0.62) and (min_a >= 120):
        uncertain_round.append({
          "cnt": cnt,
          "de_amodal": round(de_amo, 2),
          "dh": round(dh, 3),
          "round": round_i + 1,
          "u": u,
          "v": v,
          "w1_mean": round(w1, 3),
          "wm_mean": round(wm, 3),
        })

    if arg5_vlm_fn is not None and uncertain_round and out_dir:
      uncertain_round.sort(key=lambda r: -r["cnt"])
      sheet_p = _render_uncertain_pairs_sheet(
        rgb,
        amo_lab,
        seg,
        uncertain_round[:8],
        os.path.join(out_dir, f"vlm_candidates_round_{round_i + 1}.png"),
      )
      if sheet_p:
        verdicts = arg5_vlm_fn(sheet_p, uncertain_round[:8]) or []
        for vd in verdicts:
          if isinstance(vd, dict) and str(vd.get("decision", "")).upper() == "MERGE":
            merge_cands.append((0.0, int(vd["u"]), int(vd["v"])))

    if round_i == max_iters - 1 or (not merge_cands):
      uncertain_report = sorted(uncertain_round, key=lambda r: -r["cnt"])[:24]

    if not merge_cands:
      break

    merge_cands.sort(key=lambda t: t[0])
    parent = list(range(max_id + 1))

    def _find(x):
      while parent[x] != x:
        parent[x] = parent[parent[x]]
        x = parent[x]
      return x

    did_round = 0
    for _, u, v in merge_cands:
      ru, rv = _find(u), _find(v)
      if ru != rv:
        if areas[ru] < areas[rv]:
          ru, rv = rv, ru
        parent[rv] = ru
        areas[ru] += areas[rv]
        did_round += 1

    if did_round == 0:
      break
    lut = np.array([_find(i) for i in range(max_id + 1)], dtype=np.int32)
    seg = np.where(active_alpha & (seg > 0), lut[seg], 0)
    total_merges += did_round

  #Compact renumbering 1..K
  out_seg = np.zeros_like(seg)
  for ni, oi in enumerate([int(v) for v in np.unique(seg) if v > 0], start=1):
    out_seg[seg == oi] = ni

  if out_dir:
    os.makedirs(out_dir, exist_ok=True)
    if uncertain_report:
      _render_uncertain_pairs_sheet(
        rgb,
        amo_lab,
        seg,
        uncertain_report[:8],
        os.path.join(out_dir, "vlm_consolidation_candidates.png"),
      )
    with open(os.path.join(out_dir, "vlm_uncertain_pairs.json"), "w", encoding="utf-8") as fh:
      json.dump({"merged_count": int(total_merges), "uncertain_pairs": uncertain_report}, fh, indent=2)

  #Return statement
  return out_seg, {"vlm_merged_count": int(total_merges), "vlm_uncertain_count": len(uncertain_report)}
