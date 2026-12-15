"""Harbinger v3 Pathway 2 orchestrator: stroke/pattern extraction, point-to-repair closure & enclosure."""

import os
import sys

import cv2
import numpy as np
from scipy import ndimage

TRACE_DIR = os.path.dirname(os.path.abspath(__file__))
if TRACE_DIR not in sys.path:
  sys.path.insert(0, TRACE_DIR)

import harbinger_closure_skeleton as hcs  # noqa: E402
import harbinger_config as hc  # noqa: E402
import harbinger_line_ensemble as hle  # noqa: E402
import harbinger_tensor_closure as htc  # noqa: E402


def _build_river_halo_guard(arg0_river_mask, arg1_caches):
  """Preserves dark/neutral borders crossing rivers while stripping bright or bluish river-bank halos."""
  #Convert from parameters
  caches = arg1_caches
  river_mask = arg0_river_mask > 0

  #Guard clauses
  if not np.any(river_mask):
    #Return statement
    return river_mask

  #Function body
  riv_halo = (cv2.dilate(river_mask.astype(np.uint8), np.ones((3, 3), np.uint8)) > 0) & (~river_mask)
  rgb_i16 = caches["rgb"].astype(np.int16)

  #Return statement
  return river_mask | (riv_halo & ((caches["gray"] > 72.0) | ((rgb_i16[:, :, 2] - rgb_i16[:, :, 0]) >= 12)))


def _merge_unsupported_stroke_faces(arg0_stroke_seg_id, arg1_raw_evidence, arg2_den_caches, arg3_active_alpha, arg4_min_area=20, arg5_outer_rim=None, arg6_bridge_zone=None):
  """Dissolves spurious synthetic-only seams, tiny noise loops & thin coastline-misalignment slivers."""
  #Convert from parameters
  active_alpha = arg3_active_alpha > 0
  bridge_zone = ((arg6_bridge_zone > 0) & active_alpha) if arg6_bridge_zone is not None else None
  den_caches = arg2_den_caches or {}
  min_area = max(6, int(arg4_min_area))
  outer_rim = (arg5_outer_rim > 0) & active_alpha if arg5_outer_rim is not None else None
  raw_ev = (arg1_raw_evidence > 0) & active_alpha
  seg_id = arg0_stroke_seg_id.astype(np.int32)

  #Declare local instance variables.
  max_id = int(np.max(seg_id)) if np.any(seg_id > 0) else 0

  #Guard clauses
  if max_id <= 1 or (not np.any(active_alpha)):
    #Return statement
    return seg_id, 0

  #Function body — Vectorised face areas, inscribed radii, rim contact, median interior CIELAB fills & ultrametric seam audit
  lab_cie = den_caches.get("lab_cie")
  lab_grad = den_caches.get("lab_grad")
  bi_sym = den_caches.get("ridge_bi_sym")
  bh_ms = den_caches.get("blackhat_ms")
  #True multi-cue seam evidence (immune to lab_grad vanishing at wide ridge centrelines!)
  seam_ev_map = lab_grad.copy() if lab_grad is not None else np.zeros(active_alpha.shape[:2], dtype=np.float32)
  if bi_sym is not None:
    seam_ev_map = np.maximum(seam_ev_map, 1.35 * bi_sym)
  if bh_ms is not None:
    seam_ev_map = np.maximum(seam_ev_map, bh_ms)
  ev_dil = (cv2.dilate(raw_ev.astype(np.uint8), np.ones((3, 3), np.uint8)) > 0) if np.any(raw_ev) else np.zeros_like(active_alpha)
  #Occluded pixels inside OCR/symbol bridge_zone count as supported when bridged cleanly between raw endpoints
  ev_or_occ = (ev_dil | bridge_zone) if bridge_zone is not None else ev_dil

  areas = np.bincount(seg_id.ravel(), minlength=max_id + 1)
  face_lab = np.zeros((max_id + 1, 3), dtype=np.float32)
  face_rim = np.zeros(max_id + 1, dtype=bool)
  face_rad = np.full(max_id + 1, 99.0, dtype=np.float32)
  rim_band = (cv2.dilate(outer_rim.astype(np.uint8), np.ones((3, 3), np.uint8)) > 0) if (outer_rim is not None and np.any(outer_rim)) else None

  for fid, sl in enumerate(ndimage.find_objects(seg_id), start=1):
    if sl is None or areas[fid] <= 0:
      continue
    fm = seg_id[sl] == fid
    if lab_cie is not None:
      face_lab[fid] = np.median(lab_cie[sl][fm], axis=0)
    if rim_band is not None and np.any(rim_band[sl] & fm):
      face_rim[fid] = True
    if areas[fid] <= 240:
      dt_f = cv2.distanceTransform(np.pad(fm.astype(np.uint8), 1), cv2.DIST_L2, 3)[1:-1, 1:-1]
      face_rad[fid] = float(np.max(dt_f)) if np.any(fm) else 0.0

  #Collect all 4-connected seam pairs (u < v)
  h_m = (seg_id[:, :-1] > 0) & (seg_id[:, 1:] > 0) & (seg_id[:, :-1] != seg_id[:, 1:])
  v_m = (seg_id[:-1, :] > 0) & (seg_id[1:, :] > 0) & (seg_id[:-1, :] != seg_id[1:, :])
  hy, hx = np.where(h_m)
  vy, vx = np.where(v_m)
  u_h, v_h = seg_id[hy, hx], seg_id[hy, hx + 1]
  u_v, v_v = seg_id[vy, vx], seg_id[vy + 1, vx]
  ev_h = ev_dil[hy, hx] | ev_dil[hy, hx + 1]
  ev_v = ev_dil[vy, vx] | ev_dil[vy + 1, vx]
  occ_h = ev_or_occ[hy, hx] | ev_or_occ[hy, hx + 1]
  occ_v = ev_or_occ[vy, vx] | ev_or_occ[vy + 1, vx]
  gr_h = np.maximum(seam_ev_map[hy, hx], seam_ev_map[hy, hx + 1])
  gr_v = np.maximum(seam_ev_map[vy, vx], seam_ev_map[vy + 1, vx])

  u_all = np.concatenate([u_h, u_v])
  v_all = np.concatenate([v_h, v_v])
  ev_all = np.concatenate([ev_h, ev_v])
  occ_all = np.concatenate([occ_h, occ_v])
  gr_all = np.concatenate([gr_h, gr_v])
  if len(u_all) == 0:
    #Return statement
    return seg_id, 0

  lo = np.minimum(u_all, v_all)
  hi = np.maximum(u_all, v_all)
  keys = lo.astype(np.int64) * np.int64(max_id + 1) + hi.astype(np.int64)
  order = np.argsort(keys)
  keys_s = keys[order]
  ev_s = ev_all[order]
  occ_s = occ_all[order]
  gr_s = gr_all[order]
  uniq_k, start_i, counts = np.unique(keys_s, return_index=True, return_counts=True)

  parent = list(range(max_id + 1))

  def _find(arg0_x):
    r_x = arg0_x
    while parent[r_x] != r_x:
      parent[r_x] = parent[parent[r_x]]
      r_x = parent[r_x]
    return r_x

  merged_n = 0
  for idx_k in range(len(uniq_k)):
    k_val = int(uniq_k[idx_k])
    ua = k_val // (max_id + 1)
    vb = k_val % (max_id + 1)
    s0 = int(start_i[idx_k])
    cnt = int(counts[idx_k])
    raw_frac = float(np.mean(ev_s[s0:s0 + cnt]))
    occ_sup_frac = float(np.mean(occ_s[s0:s0 + cnt]))
    med_gr = float(np.median(gr_s[s0:s0 + cnt]))
    fill_de = float(np.linalg.norm(face_lab[ua] - face_lab[vb])) if lab_cie is not None else 20.0
    min_a = int(min(areas[ua], areas[vb]))

    #Dissolve purely synthetic seams (unsupported outside OCR occlusion), genuinely weak tiny noise loops, or 1-3 px coastal slivers
    small_id = ua if areas[ua] <= areas[vb] else vb
    is_synth_seam = (raw_frac < 0.25) and (occ_sup_frac < 0.55) and (fill_de < 9.5) and (med_gr < 13.5)
    is_tiny_noise = (min_a < max(55, int(round(min_area * 2.0)))) and (fill_de < 8.5) and (raw_frac < 0.40) and (occ_sup_frac < 0.65) and (med_gr < 14.0)
    is_coast_sliver = bool(face_rim[small_id] and ((min_a <= 150 and face_rad[small_id] <= 3.3 and fill_de < 11.5) or (min_a <= 85 and face_rad[small_id] <= 2.7)))
    #Sort seams so weak seams merge first; NEVER transitively merge two large faces via a tiny sliver!
    if is_synth_seam or is_tiny_noise or is_coast_sliver:
      ra, rb = _find(ua), _find(vb)
      if ra != rb:
        #Guard: tiny-sliver or coastal-sliver absorption may ONLY merge a small component into a large one, never fuse two large provinces!
        if (not is_synth_seam) and min(areas[ra], areas[rb]) >= max(400, min_area * 12):
          continue
        if areas[ra] >= areas[rb]:
          parent[rb] = ra
          areas[ra] += areas[rb]
        else:
          parent[ra] = rb
          areas[rb] += areas[ra]
        merged_n += 1

  if merged_n == 0:
    #Return statement
    return seg_id, 0

  lut = np.zeros(max_id + 1, dtype=np.int32)
  remap = {}
  next_id = 1
  for fid in range(1, max_id + 1):
    if areas[fid] <= 0:
      continue
    rt = _find(fid)
    if rt not in remap:
      remap[rt] = next_id
      next_id += 1
    lut[fid] = remap[rt]

  #Return statement
  return lut[seg_id], int(merged_n)


def _extract_enclosed_stroke_faces(arg0_closed_strokes, arg1_active_alpha, arg2_min_area=20):
  """Converts closed stroke walls into standalone faces via medial-axis EDT without absorbing islands."""
  #Convert from parameters
  active_alpha = arg1_active_alpha > 0
  closed_strokes = (arg0_closed_strokes > 0) & active_alpha
  min_area = max(4, int(arg2_min_area))

  #Declare local instance variables.
  ch, cw = active_alpha.shape[:2]

  #Guard clauses
  if not np.any(active_alpha):
    #Return statement
    return np.zeros((ch, cw), dtype=np.int32)
  core = active_alpha & (~closed_strokes)
  if not np.any(core):
    #Return statement
    return active_alpha.astype(np.int32)

  #Function body
  nl, core_lbl, stats, _ = cv2.connectedComponentsWithStats(core.astype(np.uint8), connectivity=4)
  areas = stats[:, cv2.CC_STAT_AREA]
  has_large = bool(np.any(areas[1:] >= min_area))
  valid_lbl = core_lbl.copy()

  #Assign stroke-wall pixels by geometric medial-axis EDT before sliver absorption
  wall_assign = active_alpha & (valid_lbl == 0)
  if np.any(wall_assign) and np.any(valid_lbl > 0):
    _, idx = ndimage.distance_transform_edt(valid_lbl == 0, return_indices=True)
    valid_lbl[wall_assign] = valid_lbl[idx[0], idx[1]][wall_assign]

  if has_large:
    for sid, sl in enumerate(ndimage.find_objects(valid_lbl), start=1):
      if sl is None:
        continue
      ya, yb = max(0, sl[0].start - 1), min(ch, sl[0].stop + 1)
      xa, xb = max(0, sl[1].start - 1), min(cw, sl[1].stop + 1)
      sub = valid_lbl[ya:yb, xa:xb]
      cm = sub == sid
      area = int(np.count_nonzero(cm))
      if 0 < area < min_area:
        dil = ndimage.binary_dilation(cm, iterations=1) & (~cm)
        nbrs = sub[dil]
        pos = nbrs[(nbrs > 0) & (nbrs != sid)]
        if len(pos) > 0:
          uv, cnts = np.unique(pos, return_counts=True)
          sub[cm] = int(uv[int(np.argmax(cnts))])

  final_id = np.zeros((ch, cw), dtype=np.int32)
  for new_i, old_i in enumerate([int(v) for v in np.unique(valid_lbl) if v > 0], start=1):
    final_id[valid_lbl == old_i] = new_i

  #Return statement
  return final_id


def _drop_isolated_denoise_smudges(arg0_den_mask, arg1_erased_mask):
  """Drops only tiny isolated residual smudge blobs overlapping erased text/symbol masks, never slicing continuous borders."""
  den_m = arg0_den_mask > 0
  er_m = arg1_erased_mask > 0
  if (not np.any(den_m)) or (not np.any(er_m)):
    return den_m
  nl, lbl, st, _ = cv2.connectedComponentsWithStats(den_m.astype(np.uint8), connectivity=8)
  if nl <= 1:
    return den_m
  drop_ids = np.zeros(nl, dtype=bool)
  hit_ids = np.unique(lbl[den_m & er_m])
  for cid in hit_ids:
    if cid <= 0:
      continue
    area = int(st[cid, cv2.CC_STAT_AREA])
    bw = int(st[cid, cv2.CC_STAT_WIDTH])
    bh = int(st[cid, cv2.CC_STAT_HEIGHT])
    if area <= 65 and max(bw, bh) <= 18:
      drop_ids[int(cid)] = True
  if not np.any(drop_ids):
    return den_m
  return den_m & (~drop_ids[lbl])


def run_stroke_pathway(arg0_caches, arg1_active_alpha, arg2_stage0, arg3_cfg, arg4_scale=1, arg5_bbox_lonlat=None, arg6_stroke_res=None, arg7_fill_boundary_anchors=None, arg8_border_frame=None, arg9_use_cuda=False):
  """Executes independent Pathway 2 on denoised base + protected borders with curve-steered closure & border-frame enclosure."""
  #Convert from parameters
  active_alpha = arg1_active_alpha > 0
  bbox_lonlat = arg5_bbox_lonlat
  border_frame = arg8_border_frame
  caches = arg0_caches
  cfg = arg3_cfg or {}
  fill_anc_in = arg7_fill_boundary_anchors
  pre_res = arg6_stroke_res
  scale = max(1, int(arg4_scale))
  stage0 = arg2_stage0 or {}
  use_cuda = bool(arg9_use_cuda)

  #Declare local instance variables.
  ch, cw = active_alpha.shape[:2]
  dotted_cfg = cfg["dotted"]
  fill_cfg = cfg["fill"]
  river_cfg = cfg["river"]
  stroke_cfg = cfg["stroke"]
  stroke_mode = stroke_cfg["mode"]

  #Guard clauses
  if stroke_mode == "off" or not np.any(active_alpha):
    empty = np.zeros((ch, cw), dtype=bool)
    land_faces = _extract_enclosed_stroke_faces(empty, active_alpha, fill_cfg["min_segment_area_px"])
    #Return statement
    return {
      "bridge_mask": empty,
      "buffer_closure_stats": {"buffer_closure_enabled": False},
      "closed_strokes": empty,
      "dotted_stats": [],
      "ensemble_dash_count": 0,
      "k_stroke": int(np.count_nonzero(np.unique(land_faces) > 0)),
      "protected_border": empty,
      "stroke_mode": stroke_mode,
      "stroke_px_count": 0,
      "stroke_seg_id": land_faces,
      "stroke_wall_raw": empty,
    }

  #Function body — Extract strokes on Stage 0 denoised & pattern-destriped base (text/symbols/rivers/hatches cleanly removed!)
  stroke_res = pre_res if isinstance(pre_res, dict) else hle.detect_stroke_ensemble_step1(caches, active_alpha, stroke_cfg, arg3_scale=scale, arg4_border_frame=border_frame)
  river_mask = (stage0.get("river_mask") > 0) & active_alpha
  symbol_mask = (stage0.get("symbol_mask") > 0) & active_alpha
  leader_mask = (stage0.get("leader_mask") > 0) & active_alpha if stage0.get("leader_mask") is not None else np.zeros((ch, cw), dtype=bool)
  raw_txt_box = (stage0.get("raw_txt_box") > 0) & active_alpha
  txt_gl = (stage0.get("text_glyph_mask") > 0) & active_alpha
  h_ink_s0 = stage0.get("hatch_stripe_ink")
  hatch_stripe_ink = ((h_ink_s0 > 0) & active_alpha) if h_ink_s0 is not None else np.zeros((ch, cw), dtype=bool)
  pat_out_s0 = stage0.get("pattern_outer_edges")
  pat_outer_edges = ((pat_out_s0 > 0) & active_alpha) if pat_out_s0 is not None else np.zeros((ch, cw), dtype=bool)
  ocr_bridges = stage0.get("ocr_crossing_bridges")
  ocr_bridge_mask = ((ocr_bridges > 0) & active_alpha) if ocr_bridges is not None else np.zeros((ch, cw), dtype=bool)
  s0_prot = stage0.get("protected_border")
  base_prot = ((s0_prot > 0) & active_alpha) if s0_prot is not None else (stroke_res["protected_border_mask"] & active_alpha)
  riv_guard = _build_river_halo_guard(river_mask, caches)
  #Never re-inject pre-OCR text, symbol, river, leader line, or periodic hatch stripe pixels into Pathway 2!
  erased_obj_mask = (raw_txt_box | symbol_mask | riv_guard | leader_mask | (hatch_stripe_ink & (~pat_outer_edges))) & (~ocr_bridge_mask)
  protected_border = ((base_prot & (~erased_obj_mask)) | ocr_bridge_mask) & active_alpha
  sym_sub_mask = symbol_mask & (~protected_border)
  text_sub_mask = (cv2.dilate(txt_gl.astype(np.uint8), np.ones((3, 3), np.uint8)) > 0) & (~protected_border) & active_alpha

  den_rgb = stage0.get("denoised_base_rgb")
  has_den = bool(den_rgb is not None and (np.any(txt_gl) or np.any(symbol_mask) or np.any(river_mask) or np.any(leader_mask) or np.any(hatch_stripe_ink)))
  if has_den:
    den_caches = hc.compute_channel_caches(den_rgb, scale, cfg["text"]["blackhat_ksize"], arg3_use_cuda=use_cuda)
    den_res = hle.detect_stroke_ensemble_step1(den_caches, active_alpha, stroke_cfg, arg3_scale=scale, arg4_border_frame=border_frame)
  else:
    den_caches = caches
    den_res = stroke_res

  den_erased = (symbol_mask | riv_guard | leader_mask | (txt_gl & (~ocr_bridge_mask)) | (hatch_stripe_ink & (~pat_outer_edges)))
  stroke_wall_raw = ((den_res["stroke_wall_raw"] & (~den_erased)) | (stroke_res["stroke_wall_raw"] & protected_border & (~erased_obj_mask)) | ocr_bridge_mask) & active_alpha
  protected_border = (protected_border | (den_res["protected_border_mask"] & (~erased_obj_mask)) | ocr_bridge_mask) & active_alpha

  bridge_zone = np.zeros((ch, cw), dtype=bool)
  allow_br = set(dotted_cfg["allow_bridges"])
  if "symbol" in allow_br or stroke_cfg["bridge_across_cities"]:
    bridge_zone |= cv2.dilate(symbol_mask.astype(np.uint8), np.ones((5, 5), np.uint8)) > 0
  if "text" in allow_br or stroke_cfg["bridge_across_text"]:
    #Harbinger v5.2: fill inter-letter spaces inside each word strictly within raw_txt_box (closes wide-tracked words like S O K O T O without fusing stacked labels!)
    txt_word_band = (cv2.morphologyEx(txt_gl.astype(np.uint8), cv2.MORPH_CLOSE, cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (9, 9))) > 0) & raw_txt_box
    bridge_zone |= cv2.dilate((txt_gl | txt_word_band).astype(np.uint8), np.ones((5, 5), np.uint8)) > 0
  if "river" in allow_br or stroke_cfg["bridge_across_rivers"]:
    bridge_zone |= cv2.dilate(river_mask.astype(np.uint8), np.ones((5, 5), np.uint8)) > 0
  bridge_zone &= active_alpha

  fill_anchors = (fill_anc_in > 0) & active_alpha if fill_anc_in is not None else np.zeros((ch, cw), dtype=bool)
  bridge_mask = ocr_bridge_mask.copy()
  closed_strokes = ocr_bridge_mask.copy()
  dotted_stats = []
  raw_used = ocr_bridge_mask.copy()
  use_legacy_curve = bool(dotted_cfg.get("use_legacy_curve_steering", False)) or bool((cfg.get("planar_overlay") or {}).get("use_legacy_shatter", False))

  if stroke_mode in ("colour_ranges", "hybrid"):
    den_named = den_res["named_stroke_items"]
    for idx_r, (r_i, m_raw) in enumerate(stroke_res["named_stroke_items"]):
      ex_riv = bool(r_i.get("exclude_blue_rivers", river_cfg["mode"] != "off"))
      ex_txt = bool(r_i.get("exclude_ocr_glyphs", stroke_cfg["ignore_ocr_text_boxes"]))
      ex_sym = bool(r_i.get("exclude_symbols", r_i.get("exclude_city_rings", True)))
      if has_den and ex_riv and ex_txt and ex_sym and idx_r < len(den_named):
        m_den = _drop_isolated_denoise_smudges(den_named[idx_r][1] & active_alpha, (txt_gl | symbol_mask) & (~ocr_bridge_mask))
        m_i = (m_den | (m_raw & protected_border & (~erased_obj_mask))) & active_alpha
        c_rule = den_caches
      else:
        m_i = m_raw.copy() & active_alpha
        if ex_riv:
          m_i &= ~riv_guard
        if ex_txt:
          m_i &= ~text_sub_mask
        if ex_sym:
          m_i &= ~sym_sub_mask
        c_rule = caches
      if not np.any(m_i):
        continue
      raw_used |= m_i
      if use_legacy_curve and dotted_cfg["enabled"] and bool(r_i.get("close_dotted_edges", True)):
        cp_i, br_i, st_i = hle.point_to_repair_close_edges(
          m_i, fill_anchors, active_alpha, bridge_zone, c_rule, r_i, dotted_cfg,
          arg7_bbox_lonlat=bbox_lonlat, arg8_border_frame=border_frame, arg9_existing_bridges=bridge_mask,
        )
        closed_strokes |= m_i | br_i | (cp_i & (~fill_anchors))
        bridge_mask |= br_i
        dotted_stats.append({"rule": str(r_i.get("label") or r_i.get("name") or "stroke"), **st_i})
      else:
        closed_strokes |= m_i

  if stroke_mode in ("hybrid", "all"):
    if has_den and stroke_cfg["ignore_ocr_text_boxes"]:
      ca_den = _drop_isolated_denoise_smudges(den_res["catchall_stroke_mask"] & active_alpha, (txt_gl | symbol_mask) & (~ocr_bridge_mask))
      ca_m = (ca_den | (stroke_res["catchall_stroke_mask"] & protected_border & (~erased_obj_mask))) & active_alpha
      c_ca = den_caches
    else:
      ca_m = stroke_res["catchall_stroke_mask"].copy() & active_alpha
      if river_cfg["mode"] != "off":
        ca_m &= ~riv_guard
      if stroke_cfg["ignore_ocr_text_boxes"]:
        ca_m &= ~text_sub_mask
      ca_m &= ~sym_sub_mask
      c_ca = caches
    if np.any(ca_m):
      raw_used |= ca_m
      ca_cfg = stroke_cfg["catch_all"]
      if use_legacy_curve and dotted_cfg["enabled"]:
        cp_ca, br_ca, st_ca = hle.point_to_repair_close_edges(
          ca_m, fill_anchors, active_alpha, bridge_zone, c_ca, ca_cfg, dotted_cfg,
          arg7_bbox_lonlat=bbox_lonlat, arg8_border_frame=border_frame, arg9_existing_bridges=bridge_mask,
        )
        closed_strokes |= ca_m | br_ca | (cp_ca & (~fill_anchors))
        bridge_mask |= br_ca
        dotted_stats.append({"rule": "catch_all", **st_ca})
      else:
        closed_strokes |= ca_m

  #Rasterise explicit agent/VLM repair_points into first-class raw_used evidence so spur-pruning & seam-merging NEVER dissolve them
  rep_lines_sp = dotted_cfg.get("repair_points") or []
  if rep_lines_sp:
    rep_u8 = np.zeros((ch, cw), dtype=np.uint8)
    coord_sp = str(dotted_cfg.get("repair_points_coord_space") or "hr").strip().lower()
    for poly_r in rep_lines_sp:
      if not isinstance(poly_r, (list, tuple)) or len(poly_r) < 2:
        continue
      pts_r = []
      for pt_r in poly_r:
        if not isinstance(pt_r, (list, tuple)) or len(pt_r) < 2:
          continue
        if coord_sp == "lonlat" and bbox_lonlat is not None and len(bbox_lonlat) >= 4:
          lon0, lat0, lon1, lat1 = [float(v) for v in bbox_lonlat]
          px_r = (float(pt_r[0]) - lon0) * (cw / max(1e-6, lon1 - lon0))
          py_r = (lat1 - float(pt_r[1])) * (ch / max(1e-6, lat1 - lat0))
        else:
          px_r, py_r = float(pt_r[0]), float(pt_r[1])
        pts_r.append((int(np.clip(round(px_r), 0, cw - 1)), int(np.clip(round(py_r), 0, ch - 1))))
      for idx_pr in range(len(pts_r) - 1):
        cv2.line(rep_u8, pts_r[idx_pr], pts_r[idx_pr + 1], 1, 2)
    rep_m = (rep_u8 > 0) & active_alpha
    raw_used |= rep_m
    closed_strokes |= rep_m
    bridge_mask |= rep_m

  lw_bridges_count = 0
  tv_stats = {}
  geo_en = use_legacy_curve and bool(dotted_cfg.get("geodesic_closure_enabled", dotted_cfg.get("local_livewire_closure_enabled", True)))
  if geo_en and np.any(raw_used | bridge_mask):
    outer_rim_lw = hcs._build_outer_rim(active_alpha, border_frame)
    #CRITICAL Harbinger v5.0 fix: pass `den_caches` (NEVER raw text-containing `caches`!) + `txt_gl` to Stick Tensor Voting & Elastica Closure!
    _, lw_br, tv_stats = htc.close_partial_closures_v5(
      raw_used | bridge_mask, outer_rim_lw, active_alpha, den_caches,
      arg4_bridge_zone=bridge_zone,
      arg5_text_glyph_mask=txt_gl,
      arg6_fill_boundaries=fill_anchors,
      arg7_cfg=dotted_cfg,
    )
    lw_bridges_count = int(tv_stats.get("total_bridges", 0))
    if np.any(lw_br):
      bridge_mask |= lw_br
      closed_strokes |= lw_br

  if not use_legacy_curve:
    buf_stats = {"buffer_closure_enabled": False, "corner_closures": 0, "local_livewire_bridges": 0, "unsupported_seams_merged": 0}
    if border_frame is not None and np.any(border_frame):
      closed_strokes |= (border_frame > 0) & active_alpha
      raw_used |= (border_frame > 0) & active_alpha
    #Return statement — Fast Pathway 2 handoff to Harbinger v6.0 3D-SE(2) + Signed RAG GAEC solver
    return {
      "bridge_mask": bridge_mask & active_alpha,
      "buffer_closure_stats": buf_stats,
      "closed_strokes": (raw_used | closed_strokes) & active_alpha,
      "corner_closures": 0,
      "dotted_stats": dotted_stats,
      "ensemble_dash_count": int(stroke_res.get("ensemble_dash_count", 0)),
      "k_stroke": 0,
      "local_livewire_bridges": 0,
      "protected_border": protected_border,
      "stroke_mode": stroke_mode,
      "stroke_px_count": int(np.count_nonzero(raw_used & active_alpha)),
      "stroke_seg_id": np.zeros((ch, cw), dtype=np.int32),
      "stroke_wall_raw": (raw_used & active_alpha),
    }

  #Prune any leftover dangling synthetic bridge spurs so unclosed stubs never bisect uniform fills
  if bool(dotted_cfg.get("prune_dangling_spurs", True)) and np.any(bridge_mask):
    outer_rim_pr = hcs._build_outer_rim(active_alpha, border_frame)
    comb_pr = (closed_strokes | outer_rim_pr) & active_alpha
    br_only = bridge_mask & (~raw_used) & (~ocr_bridge_mask) & (~outer_rim_pr)
    if np.any(br_only):
      k_nb_p = np.array([[1, 1, 1], [1, 0, 1], [1, 1, 1]], dtype=np.uint8)
      for _ in range(32):
        nb_p = cv2.filter2D(comb_pr.astype(np.uint8), -1, k_nb_p, borderType=cv2.BORDER_CONSTANT)
        tips_p = br_only & comb_pr & (nb_p <= 1)
        if not np.any(tips_p):
          break
        comb_pr[tips_p] = False
        br_only[tips_p] = False
        bridge_mask[tips_p] = False
        closed_strokes[tips_p] = False

  buf_stats = {"buffer_closure_enabled": False, "corner_closures": 0, "local_livewire_bridges": int(lw_bridges_count), "unsupported_seams_merged": 0}
  corner_closures_total = sum(int(st.get("corner_closures", 0)) for st in dotted_stats)
  buf_stats["corner_closures"] = int(corner_closures_total)

  if np.any(closed_strokes) and border_frame is not None and np.any(border_frame):
    closed_strokes |= (border_frame > 0) & active_alpha

  stroke_seg_id = _extract_enclosed_stroke_faces(closed_strokes, active_alpha, fill_cfg["min_segment_area_px"])
  if bool(dotted_cfg.get("seam_evidence_merge_enabled", True)):
    raw_evidence = (raw_used | ocr_bridge_mask) & active_alpha
    outer_rim_mg = hcs._build_outer_rim(active_alpha, border_frame)
    #Track pre-merge face boundaries so we ONLY dissolve synthetic bridges belonging to actually merged seams (NEVER unrelated open-line/coast bridges!)
    pre_s_edge = np.zeros((ch, cw), dtype=bool)
    p_h = (stroke_seg_id[:, :-1] > 0) & (stroke_seg_id[:, 1:] > 0) & (stroke_seg_id[:, :-1] != stroke_seg_id[:, 1:])
    p_v = (stroke_seg_id[:-1, :] > 0) & (stroke_seg_id[1:, :] > 0) & (stroke_seg_id[:-1, :] != stroke_seg_id[1:, :])
    pre_s_edge[:, :-1] |= p_h
    pre_s_edge[:, 1:] |= p_h
    pre_s_edge[:-1, :] |= p_v
    pre_s_edge[1:, :] |= p_v
    stroke_seg_id, seams_merged = _merge_unsupported_stroke_faces(
      stroke_seg_id, raw_evidence, den_caches, active_alpha,
      arg4_min_area=fill_cfg["min_segment_area_px"], arg5_outer_rim=outer_rim_mg, arg6_bridge_zone=bridge_zone,
    )
    buf_stats["unsupported_seams_merged"] = int(seams_merged)
    if seams_merged > 0:
      #Remove ONLY synthetic bridges sitting on seams that were actually dissolved by _merge_unsupported_stroke_faces!
      s_edge = np.zeros((ch, cw), dtype=bool)
      s_h = (stroke_seg_id[:, :-1] > 0) & (stroke_seg_id[:, 1:] > 0) & (stroke_seg_id[:, :-1] != stroke_seg_id[:, 1:])
      s_v = (stroke_seg_id[:-1, :] > 0) & (stroke_seg_id[1:, :] > 0) & (stroke_seg_id[:-1, :] != stroke_seg_id[1:, :])
      s_edge[:, :-1] |= s_h
      s_edge[:, 1:] |= s_h
      s_edge[:-1, :] |= s_v
      s_edge[1:, :] |= s_v
      keep_band = cv2.dilate(s_edge.astype(np.uint8), np.ones((5, 5), np.uint8)) > 0
      dissolved_seam = pre_s_edge & (~keep_band)
      dissolved_band = (cv2.dilate(dissolved_seam.astype(np.uint8), np.ones((7, 7), np.uint8)) > 0) if np.any(dissolved_seam) else np.zeros((ch, cw), dtype=bool)
      rim_sliv_zone = (cv2.dilate(outer_rim_mg.astype(np.uint8), np.ones((9, 9), np.uint8)) > 0) if np.any(outer_rim_mg) else np.zeros((ch, cw), dtype=bool)
      synth_drop = ((bridge_mask & (~raw_evidence)) | (closed_strokes & (~raw_evidence) & rim_sliv_zone)) & dissolved_band & (~keep_band)
      if border_frame is not None and np.any(border_frame):
        synth_drop &= ~(border_frame > 0)
      closed_strokes &= ~synth_drop
      bridge_mask &= ~synth_drop

    #Drop floating synthetic-only bridge barbells (not bordering any enclosed face and lacking substantial raw stroke support)
    br_floating = bridge_mask & (~raw_evidence) & active_alpha
    if np.any(br_floating):
      f_edge = np.zeros((ch, cw), dtype=bool)
      f_h = (stroke_seg_id[:, :-1] > 0) & (stroke_seg_id[:, 1:] > 0) & (stroke_seg_id[:, :-1] != stroke_seg_id[:, 1:])
      f_v = (stroke_seg_id[:-1, :] > 0) & (stroke_seg_id[1:, :] > 0) & (stroke_seg_id[:-1, :] != stroke_seg_id[1:, :])
      f_edge[:, :-1] |= f_h
      f_edge[:, 1:] |= f_h
      f_edge[:-1, :] |= f_v
      f_edge[1:, :] |= f_v
      face_band = cv2.dilate(f_edge.astype(np.uint8), np.ones((5, 5), np.uint8)) > 0
      br_off_face = br_floating & (~face_band)
      if np.any(br_off_face):
        #Analyse dangling open arms sticking off face_band (independent of whether they touch a closed frame at one end!)
        open_arms = closed_strokes & (~face_band)
        nl_c, lbl_c, _, _ = cv2.connectedComponentsWithStats(open_arms.astype(np.uint8), connectivity=8)
        comp_raw_cnt = np.bincount(lbl_c[raw_evidence & open_arms], minlength=nl_c)
        comp_br_cnt = np.bincount(lbl_c[br_off_face & open_arms], minlength=nl_c)
        drop_c = np.zeros(nl_c, dtype=bool)
        for cid_a in range(1, nl_c):
          n_br_a = int(comp_br_cnt[cid_a])
          if n_br_a == 0:
            continue
          n_raw_a = int(comp_raw_cnt[cid_a])
          if n_raw_a < 95 or n_br_a > int(round(0.45 * max(1, n_raw_a))):
            drop_c[cid_a] = True
        if np.any(drop_c):
          flt_drop = br_off_face & drop_c[lbl_c]
          closed_strokes &= ~flt_drop
          bridge_mask &= ~flt_drop
  k_stroke = int(np.count_nonzero(np.unique(stroke_seg_id) > 0))

  #Return statement
  return {
    "bridge_mask": bridge_mask & active_alpha,
    "buffer_closure_stats": buf_stats,
    "closed_strokes": closed_strokes & active_alpha,
    "corner_closures": int(corner_closures_total),
    "dotted_stats": dotted_stats,
    "ensemble_dash_count": int(stroke_res.get("ensemble_dash_count", 0)),
    "graticule_mask": stroke_res.get("graticule_mask", np.zeros((ch, cw), dtype=bool)),
    "k_stroke": k_stroke,
    "local_livewire_bridges": int(lw_bridges_count),
    "protected_border": protected_border,
    "stroke_mode": stroke_mode,
    "stroke_px_count": int(np.count_nonzero(stroke_wall_raw)),
    "stroke_seg_id": stroke_seg_id,
    "stroke_wall_raw": stroke_wall_raw,
  }

