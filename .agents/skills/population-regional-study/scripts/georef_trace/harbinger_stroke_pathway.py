"""Harbinger v3 Pathway 2 orchestrator: stroke/pattern extraction, point-to-repair closure & enclosure."""

import os
import sys

import cv2
import numpy as np
from scipy import ndimage

TRACE_DIR = os.path.dirname(os.path.abspath(__file__))
if TRACE_DIR not in sys.path:
  sys.path.insert(0, TRACE_DIR)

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


def run_stroke_pathway(arg0_caches, arg1_active_alpha, arg2_stage0, arg3_cfg, arg4_scale=1, arg5_bbox_lonlat=None, arg6_stroke_res=None, arg7_fill_boundary_anchors=None, arg8_border_frame=None):
  """Executes independent Pathway 2 (stroke extraction, continue-through-raw bridges, border-frame enclosure & faces)."""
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

  #Function body
  stroke_res = pre_res if isinstance(pre_res, dict) else hle.detect_stroke_ensemble_step1(caches, active_alpha, stroke_cfg, arg3_scale=scale, arg4_border_frame=border_frame)
  stroke_wall_raw = stroke_res["stroke_wall_raw"] & active_alpha
  protected_border = stroke_res["protected_border_mask"] & active_alpha
  river_mask = (stage0.get("river_mask") > 0) & active_alpha
  symbol_mask = (stage0.get("symbol_mask") > 0) & active_alpha
  text_sub_mask = (stage0.get("text_inpaint_mask") > 0) & (~protected_border) & active_alpha
  raw_txt_box = (stage0.get("raw_txt_box") > 0) & active_alpha
  riv_guard = _build_river_halo_guard(river_mask, caches)

  bridge_zone = np.zeros((ch, cw), dtype=bool)
  allow_br = set(dotted_cfg["allow_bridges"])
  if "symbol" in allow_br or stroke_cfg["bridge_across_cities"]:
    bridge_zone |= symbol_mask
  if "text" in allow_br or stroke_cfg["bridge_across_text"]:
    bridge_zone |= cv2.dilate(raw_txt_box.astype(np.uint8), np.ones((5, 5), np.uint8)) > 0
  if "river" in allow_br or stroke_cfg["bridge_across_rivers"]:
    bridge_zone |= cv2.dilate(river_mask.astype(np.uint8), np.ones((5, 5), np.uint8)) > 0
  bridge_zone &= active_alpha

  fill_anchors = (fill_anc_in > 0) & active_alpha if fill_anc_in is not None else np.zeros((ch, cw), dtype=bool)
  bridge_mask = np.zeros((ch, cw), dtype=bool)
  closed_strokes = np.zeros((ch, cw), dtype=bool)
  dotted_stats = []

  if stroke_mode in ("colour_ranges", "hybrid"):
    for r_i, m_raw in stroke_res["named_stroke_items"]:
      m_i = m_raw.copy() & active_alpha
      if bool(r_i.get("exclude_blue_rivers", river_cfg["mode"] != "off")):
        m_i &= ~riv_guard
      if bool(r_i.get("exclude_ocr_glyphs", stroke_cfg["ignore_ocr_text_boxes"])):
        m_i &= ~text_sub_mask
      if bool(r_i.get("exclude_symbols", r_i.get("exclude_city_rings", True))):
        m_i &= ~symbol_mask
      if not np.any(m_i):
        continue
      if dotted_cfg["enabled"] and bool(r_i.get("close_dotted_edges", True)):
        #Green bridges continue through raw lines of all rules and stop only on another bridge, coast, border frame, or fill anchor
        cp_i, br_i, st_i = hle.point_to_repair_close_edges(
          m_i, fill_anchors, active_alpha, bridge_zone, caches, r_i, dotted_cfg,
          arg7_bbox_lonlat=bbox_lonlat, arg8_border_frame=border_frame, arg9_existing_bridges=bridge_mask,
        )
        closed_strokes |= m_i | br_i | (cp_i & (~fill_anchors))
        bridge_mask |= br_i
        dotted_stats.append({"rule": str(r_i.get("label") or r_i.get("name") or "stroke"), **st_i})
      else:
        closed_strokes |= m_i

  if stroke_mode in ("hybrid", "all"):
    ca_m = stroke_res["catchall_stroke_mask"].copy() & active_alpha
    if river_cfg["mode"] != "off":
      ca_m &= ~riv_guard
    if stroke_cfg["ignore_ocr_text_boxes"]:
      ca_m &= ~text_sub_mask
    ca_m &= ~symbol_mask
    if np.any(ca_m):
      ca_cfg = stroke_cfg["catch_all"]
      if dotted_cfg["enabled"]:
        cp_ca, br_ca, st_ca = hle.point_to_repair_close_edges(
          ca_m, fill_anchors, active_alpha, bridge_zone, caches, ca_cfg, dotted_cfg,
          arg7_bbox_lonlat=bbox_lonlat, arg8_border_frame=border_frame, arg9_existing_bridges=bridge_mask,
        )
        closed_strokes |= ca_m | br_ca | (cp_ca & (~fill_anchors))
        bridge_mask |= br_ca
        dotted_stats.append({"rule": "catch_all", **st_ca})
      else:
        closed_strokes |= ca_m

  if np.any(closed_strokes) and border_frame is not None and np.any(border_frame):
    closed_strokes |= (border_frame > 0) & active_alpha

  stroke_seg_id = _extract_enclosed_stroke_faces(closed_strokes, active_alpha, fill_cfg["min_segment_area_px"])
  k_stroke = int(np.count_nonzero(np.unique(stroke_seg_id) > 0))

  #Return statement
  return {
    "bridge_mask": bridge_mask & active_alpha,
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

