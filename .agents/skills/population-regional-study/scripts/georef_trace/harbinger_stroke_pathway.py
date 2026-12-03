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

  #Function body — Extract strokes on Stage 0 denoised base (text/symbols/rivers already cleanly Telea-inpainted!)
  stroke_res = pre_res if isinstance(pre_res, dict) else hle.detect_stroke_ensemble_step1(caches, active_alpha, stroke_cfg, arg3_scale=scale, arg4_border_frame=border_frame)
  protected_border = stroke_res["protected_border_mask"] & active_alpha
  river_mask = (stage0.get("river_mask") > 0) & active_alpha
  symbol_mask = (stage0.get("symbol_mask") > 0) & active_alpha
  sym_sub_mask = symbol_mask & (~protected_border)
  txt_gl = (stage0.get("text_glyph_mask") > 0) & active_alpha
  text_sub_mask = (cv2.dilate(txt_gl.astype(np.uint8), np.ones((3, 3), np.uint8)) > 0) & (~protected_border) & active_alpha
  raw_txt_box = (stage0.get("raw_txt_box") > 0) & active_alpha
  riv_guard = _build_river_halo_guard(river_mask, caches)

  den_rgb = stage0.get("denoised_base_rgb")
  has_den = bool(den_rgb is not None and (np.any(txt_gl) or np.any(symbol_mask) or np.any(river_mask)))
  if has_den:
    den_caches = hc.compute_channel_caches(den_rgb, scale, cfg["text"]["blackhat_ksize"], arg3_use_cuda=use_cuda)
    den_res = hle.detect_stroke_ensemble_step1(den_caches, active_alpha, stroke_cfg, arg3_scale=scale, arg4_border_frame=border_frame)
  else:
    den_caches = caches
    den_res = stroke_res

  stroke_wall_raw = (den_res["stroke_wall_raw"] | (stroke_res["stroke_wall_raw"] & protected_border)) & active_alpha
  protected_border = (protected_border | den_res["protected_border_mask"]) & active_alpha

  bridge_zone = np.zeros((ch, cw), dtype=bool)
  allow_br = set(dotted_cfg["allow_bridges"])
  if "symbol" in allow_br or stroke_cfg["bridge_across_cities"]:
    bridge_zone |= cv2.dilate(symbol_mask.astype(np.uint8), np.ones((5, 5), np.uint8)) > 0
  if "text" in allow_br or stroke_cfg["bridge_across_text"]:
    bridge_zone |= cv2.dilate(raw_txt_box.astype(np.uint8), np.ones((5, 5), np.uint8)) > 0
  if "river" in allow_br or stroke_cfg["bridge_across_rivers"]:
    bridge_zone |= cv2.dilate(river_mask.astype(np.uint8), np.ones((5, 5), np.uint8)) > 0
  bridge_zone &= active_alpha

  fill_anchors = (fill_anc_in > 0) & active_alpha if fill_anc_in is not None else np.zeros((ch, cw), dtype=bool)
  bridge_mask = np.zeros((ch, cw), dtype=bool)
  closed_strokes = np.zeros((ch, cw), dtype=bool)
  dotted_stats = []
  raw_used = np.zeros((ch, cw), dtype=bool)

  if stroke_mode in ("colour_ranges", "hybrid"):
    den_named = den_res["named_stroke_items"]
    for idx_r, (r_i, m_raw) in enumerate(stroke_res["named_stroke_items"]):
      ex_riv = bool(r_i.get("exclude_blue_rivers", river_cfg["mode"] != "off"))
      ex_txt = bool(r_i.get("exclude_ocr_glyphs", stroke_cfg["ignore_ocr_text_boxes"]))
      ex_sym = bool(r_i.get("exclude_symbols", r_i.get("exclude_city_rings", True)))
      if has_den and ex_riv and ex_txt and ex_sym and idx_r < len(den_named):
        m_den = den_named[idx_r][1] & active_alpha
        m_i = (m_den | (m_raw & protected_border)) & active_alpha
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
      if dotted_cfg["enabled"] and bool(r_i.get("close_dotted_edges", True)):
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
      ca_m = (den_res["catchall_stroke_mask"] | (stroke_res["catchall_stroke_mask"] & protected_border)) & active_alpha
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
      if dotted_cfg["enabled"]:
        cp_ca, br_ca, st_ca = hle.point_to_repair_close_edges(
          ca_m, fill_anchors, active_alpha, bridge_zone, c_ca, ca_cfg, dotted_cfg,
          arg7_bbox_lonlat=bbox_lonlat, arg8_border_frame=border_frame, arg9_existing_bridges=bridge_mask,
        )
        closed_strokes |= ca_m | br_ca | (cp_ca & (~fill_anchors))
        bridge_mask |= br_ca
        dotted_stats.append({"rule": "catch_all", **st_ca})
      else:
        closed_strokes |= ca_m

  buf_stats = {"buffer_closure_enabled": False}
  if dotted_cfg.get("buffer_closure_enabled", True) and np.any(closed_strokes):
    txt_inp = stage0.get("text_inpaint_mask")
    if txt_inp is not None and np.any(txt_inp):
      yellow_cand = ((txt_inp > 0) | txt_gl) & (~protected_border) & active_alpha
    elif np.any(txt_gl):
      yellow_cand = (cv2.dilate(txt_gl.astype(np.uint8), np.ones((5, 5), np.uint8)) > 0) & (~protected_border) & active_alpha
    else:
      yellow_cand = np.zeros((ch, cw), dtype=bool)
    skel_closed, new_br, buf_stats = hcs.close_partial_edges_via_buffered_skeleton(
      raw_used, bridge_mask, yellow_cand, active_alpha,
      arg4_border_frame=border_frame, arg5_cfg=dotted_cfg, arg6_symbol_mask=sym_sub_mask,
    )
    if bool(dotted_cfg.get("buffer_closure_replace_raw", False)):
      closed_strokes = skel_closed & active_alpha
    else:
      closed_strokes |= skel_closed
    bridge_mask |= new_br

  if np.any(closed_strokes) and border_frame is not None and np.any(border_frame):
    closed_strokes |= (border_frame > 0) & active_alpha

  stroke_seg_id = _extract_enclosed_stroke_faces(closed_strokes, active_alpha, fill_cfg["min_segment_area_px"])
  k_stroke = int(np.count_nonzero(np.unique(stroke_seg_id) > 0))

  #Return statement
  return {
    "bridge_mask": bridge_mask & active_alpha,
    "buffer_closure_stats": buf_stats,
    "closed_strokes": closed_strokes & active_alpha,
    "dotted_stats": dotted_stats,
    "ensemble_dash_count": int(stroke_res.get("ensemble_dash_count", 0)),
    "k_stroke": k_stroke,
    "protected_border": protected_border,
    "stroke_mode": stroke_mode,
    "stroke_px_count": int(np.count_nonzero(stroke_wall_raw)),
    "stroke_seg_id": stroke_seg_id,
    "stroke_wall_raw": stroke_wall_raw,
  }

