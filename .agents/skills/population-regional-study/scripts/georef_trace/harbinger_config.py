"""Configuration parser, JSON5 loader, channel cache builder, and palette inspector for Harbinger v2."""

import json
import math
import os
import sys

import cv2
import numpy as np

SVEA_ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), "../../../../.."))
TRACE_DIR = os.path.dirname(os.path.abspath(__file__))
if TRACE_DIR not in sys.path:
  sys.path.insert(0, TRACE_DIR)

import trace_segmentation_core as tsc  # noqa: E402


def _strip_json5_comments_and_trailing_commas(arg0_raw):
  """Strips `//` and `/* */` comments outside quoted strings plus trailing commas for JSON5 fallback."""
  #Convert from parameters
  raw = str(arg0_raw or "")

  #Declare local instance variables.
  buf = []
  ch_len = len(raw)
  idx = 0
  in_str = False
  quote_ch = ""

  #Function body
  while idx < ch_len:
    cur = raw[idx]
    nxt = raw[idx + 1] if (idx + 1) < ch_len else ""
    if in_str:
      buf.append(cur)
      if cur == "\\" and (idx + 1) < ch_len:
        buf.append(nxt)
        idx += 2
        continue
      if cur == quote_ch:
        in_str = False
      idx += 1
      continue
    if cur in ("\"", "'"):
      in_str = True
      quote_ch = cur
      buf.append(cur)
      idx += 1
      continue
    if cur == "/" and nxt == "/":
      idx += 2
      while idx < ch_len and raw[idx] not in ("\r", "\n"):
        idx += 1
      continue
    if cur == "/" and nxt == "*":
      idx += 2
      while idx + 1 < ch_len and not (raw[idx] == "*" and raw[idx + 1] == "/"):
        idx += 1
      idx += 2
      continue
    buf.append(cur)
    idx += 1

  no_cmt = "".join(buf)
  out_chars = []
  in_str = False
  quote_ch = ""
  n_len = len(no_cmt)
  for k_i, ch_v in enumerate(no_cmt):
    if in_str:
      out_chars.append(ch_v)
      if ch_v == "\\" and (k_i + 1) < n_len:
        continue
      if ch_v == quote_ch and (k_i == 0 or no_cmt[k_i - 1] != "\\"):
        in_str = False
      continue
    if ch_v in ("\"", "'"):
      in_str = True
      quote_ch = ch_v
      out_chars.append(ch_v)
      continue
    if ch_v == ",":
      look = k_i + 1
      while look < n_len and no_cmt[look] in (" ", "\t", "\r", "\n"):
        look += 1
      if look < n_len and no_cmt[look] in ("}", "]"):
        continue
    out_chars.append(ch_v)

  #Return statement
  return "".join(out_chars)


def load_json_or_json5(arg0_path):
  """Loads a `.json` or `.json5` parameter file cleanly."""
  #Convert from parameters
  in_path = str(arg0_path)

  #Guard clauses
  if not in_path or not os.path.exists(in_path):
    #Return statement
    return {}

  #Function body
  with open(in_path, "r", encoding="utf-8-sig") as fh:
    raw = fh.read()
  try:
    import json5  # noqa: F401
    #Return statement
    return json5.loads(raw)
  except Exception:
    pass

  #Return statement
  return json.loads(_strip_json5_comments_and_trailing_commas(raw))


def _normalise_layer_mode(arg0_sec, arg1_has_rules, arg2_catch_all_on, arg3_default_mode="all"):
  """Resolves composable layer mode (`colour_ranges | hybrid | all | off`) from rules + catch_all."""
  #Convert from parameters
  catch_all_on = bool(arg2_catch_all_on)
  default_mode = str(arg3_default_mode or "all").strip().lower()
  has_rules = bool(arg1_has_rules)
  sec = arg0_sec if isinstance(arg0_sec, dict) else {}

  #Declare local instance variables.
  raw_mode = str(sec.get("mode") or "").strip().lower()

  #Guard clauses
  if sec.get("enabled") is False or raw_mode == "off":
    #Return statement
    return "off"
  if raw_mode == "hybrid":
    #Return statement
    return "hybrid"
  if has_rules and catch_all_on:
    #Return statement
    return "hybrid"
  if (not has_rules) and catch_all_on and raw_mode != "all":
    #Return statement
    return "hybrid"
  if raw_mode in ("colour_ranges", "color_ranges") or ((not raw_mode) and has_rules and (not catch_all_on)):
    #Return statement
    return "colour_ranges"
  if raw_mode == "all":
    #Return statement
    return "all"

  #Return statement
  return default_mode


def _normalise_catch_all(arg0_sec):
  """Extracts catch-all sub-dict safely from a VLM layer configuration."""
  sec = arg0_sec if isinstance(arg0_sec, dict) else {}
  ca = sec.get("catch_all")
  return dict(ca) if isinstance(ca, dict) else {}


def parse_vlm_segmentation_config(arg0_params):
  """Normalises the 5-step VLM config schema with composable `rules` + `catch_all` + `exclude_colour_ranges`."""
  #Convert from parameters
  params = dict(arg0_params or {})

  #Declare local instance variables.
  den_sec = params.get("denoising") if isinstance(params.get("denoising"), dict) else {}
  f_sec = params.get("fill_segmentation") if isinstance(params.get("fill_segmentation"), dict) else {}
  p_sec = den_sec.get("pattern_areas") if isinstance(den_sec.get("pattern_areas"), dict) else (
    params.get("pattern_areas") if isinstance(params.get("pattern_areas"), dict) else {}
  )
  r_sec = den_sec.get("rivers") if isinstance(den_sec.get("rivers"), dict) else {}
  s_sec = params.get("stroke_segmentation") if isinstance(params.get("stroke_segmentation"), dict) else {}
  sym_sec = den_sec.get("symbol_denoising") if isinstance(den_sec.get("symbol_denoising"), dict) else (
    params.get("symbol_denoising") if isinstance(params.get("symbol_denoising"), dict) else {}
  )
  t_sec = den_sec.get("text") if isinstance(den_sec.get("text"), dict) else {}
  dot_sec = params.get("dotted_closure") if isinstance(params.get("dotted_closure"), dict) else {}
  po_sec = params.get("planar_overlay") if isinstance(params.get("planar_overlay"), dict) else {}
  raw_path = str(params.get("pathway") or "both").strip().lower()
  pathway = raw_path if raw_path in ("both", "fill", "stroke") else "both"

  #Function body — UI masking config
  raw_ui = list(params.get("ui_masks") or []) + list(params.get("exclude_boxes_px") or [])
  ui_cfg = {
    "coord_space": str(params.get("ui_coord_space") or params.get("exclude_boxes_coord_space") or "hr").strip().lower(),
    "mask_legends": bool(params.get("mask_legends", False)),
    "strip_margin_frame_px": max(0, int(params.get("strip_margin_frame_px", 0))),
    "ui_masks": raw_ui,
  }

  #Stroke segmentation (Step 1 & 4)
  s_rules = list(s_sec.get("rules") or s_sec.get("colour_ranges") or s_sec.get("color_ranges") or [])
  for b_rule in (s_sec.get("border_boost_classes") or params.get("border_boost_classes") or []):
    if isinstance(b_rule, dict):
      s_rules.append(b_rule)
  s_excl = list(s_sec.get("exclude_colour_ranges") or s_sec.get("exclude_color_ranges") or [])
  s_ca = _normalise_catch_all(s_sec)
  s_ca_on = bool(s_ca.get("enabled", False))
  s_mode = _normalise_layer_mode(s_sec, len(s_rules) > 0, s_ca_on, arg3_default_mode="all")
  ens = s_sec.get("ensemble") if isinstance(s_sec.get("ensemble"), dict) else {}
  stroke_cfg = {
    "auto_dash_detect": bool(s_sec.get("auto_dash_detect", params.get("auto_dash_detect", True))),
    "border_boost_classes": list(s_sec.get("border_boost_classes") or params.get("border_boost_classes") or []),
    "bridge_across_cities": bool(s_sec.get("bridge_across_cities", True)),
    "bridge_across_rivers": bool(s_sec.get("bridge_across_rivers", True)),
    "bridge_across_text": bool(s_sec.get("bridge_across_text", True)),
    "catch_all": {
      "allow_1px_dots": bool(s_ca.get("allow_1px_dots", False)),
      "blackhat_min": float(s_ca.get("blackhat_min", s_sec.get("dash_blackhat_min", params.get("dash_blackhat_min", 11.0)))),
      "chroma_dev_min": float(s_ca.get("chroma_dev_min", s_sec.get("dash_chroma_min", params.get("dash_chroma_min", 14.0)))),
      "colour_threshold": s_ca.get("colour_threshold", s_ca.get("color_threshold")),
      "dilate_px": max(0, int(s_ca.get("dilate_px", 0))),
      "enabled": s_ca_on,
      "gap_max_px": int(s_ca.get("gap_max_px", s_sec.get("dash_gap_max_px", params.get("dash_gap_max_px", 28)))),
      "lab_tol": float(s_ca.get("lab_tol", dot_sec.get("lab_tol", 28.0))),
      "max_turn_deg": float(s_ca.get("max_turn_deg", s_sec.get("dash_max_turn_deg", params.get("dash_max_turn_deg", 46.0)))),
      "style": str(s_ca.get("style", "auto")).strip().lower(),
    },
    "close_dotted_edges": bool(s_sec.get("close_dotted_edges", dot_sec.get("enabled", params.get("close_dotted_edges", True)))),
    "colour_ranges": s_rules,
    "dash_blackhat_min": float(s_sec.get("dash_blackhat_min", params.get("dash_blackhat_min", 11.0))),
    "dash_chroma_min": float(s_sec.get("dash_chroma_min", params.get("dash_chroma_min", 14.0))),
    "dash_colour_tol": float(s_sec.get("dash_colour_tol", params.get("dash_colour_tol", 70.0))),
    "dash_gap_max_px": int(s_sec.get("dash_gap_max_px", dot_sec.get("max_gap_px", params.get("dash_gap_max_px", 28)))),
    "dash_max_turn_deg": float(s_sec.get("dash_max_turn_deg", params.get("dash_max_turn_deg", 46.0))),
    "dot_gap_max_px": int(s_sec.get("dot_gap_max_px", dot_sec.get("dot_gap_max_px", params.get("dot_gap_max_px", 24)))),
    "ensemble": {
      "alpha_unmix_dark_dash": bool(ens.get("alpha_unmix_dark_dash", True)),
      "enabled": bool(ens.get("enabled", True)),
      "max_width_px": float(ens.get("max_width_px", 20.0)),
      "min_bg_ab_dist": float(ens.get("min_bg_ab_dist", 12.0)),
      "min_bg_lab_dist": float(ens.get("min_bg_lab_dist", 12.0)),
      "min_bg_lum_drop": float(ens.get("min_bg_lum_drop", 11.0)),
      "min_bilateral_de": float(ens.get("min_bilateral_de", 9.0)),
      "min_dash_solidity": float(ens.get("min_dash_solidity", 0.50)),
      "min_lab_grad": float(ens.get("min_lab_grad", 14.0)),
      "min_rel_lum_drop": float(ens.get("min_rel_lum_drop", 0.13)),
      "min_ridge_norm": float(ens.get("min_ridge_norm", 0.15)),
      "ridge_sigmas": [float(v) for v in (ens.get("ridge_sigmas") or [0.75, 1.20, 1.85, 2.75])],
      "scales_px": [int(v) | 1 for v in (ens.get("scales_px") or [7, 15, 25, 35])],
    },
    "exclude_colour_ranges": s_excl,
    "ignore_ocr_text_boxes": bool(s_sec.get("ignore_ocr_text_boxes", True)),
    "mode": s_mode,
    "preserve_internal_borders": bool(s_sec.get("preserve_internal_borders", params.get("preserve_internal_borders", True))),
    "rules": s_rules,
    "suppress_graticule_lines": bool(s_sec.get("suppress_graticule_lines", params.get("suppress_graticule_lines", False))),
    "text_bridge_max_px": int(s_sec.get("text_bridge_max_px", dot_sec.get("text_bridge_max_px", params.get("text_bridge_max_px", 64)))),
  }

  #Text denoising (Step 2A — verbatim Harbinger.Segmentation adaptive glyph masking)
  raw_max_sat = t_sec.get("text_colour_max_sat", t_sec.get("text_color_max_sat"))
  text_cfg = {
    "adaptive_block_size": max(7, int(t_sec.get("adaptive_block_size", 11)) | 1),
    "adaptive_c": float(t_sec.get("adaptive_c", 2.0)),
    "angles_deg": [float(a) for a in (t_sec.get("angles_deg") or params.get("text_angles_deg") or [0, -45, 45, 90])],
    "blackhat_ksize": max(5, int(params.get("blackhat_ksize", 9)) | 1),
    "clahe_rescue": bool(t_sec.get("clahe_rescue", False)),
    "crossing_max_angle_deg": float(t_sec.get("crossing_max_angle_deg", 32.0)),
    "crossing_ring_px": max(2, min(16, int(t_sec.get("crossing_ring_px", 8)))),
    "crossing_shield_enabled": bool(t_sec.get("crossing_shield_enabled", True)),
    "enabled": bool(t_sec.get("enabled", params.get("use_ocr", True))),
    "glyph_dilate_px": max(0, min(3, int(t_sec.get("glyph_dilate_px", 1)))),
    "glyph_only": bool(t_sec.get("glyph_only", True)),
    "locales": list(t_sec.get("locales") or params.get("locales") or ["en"]),
    "min_ink_contrast": float(t_sec.get("min_ink_contrast", 18.0)),
    "min_prob_0": float(t_sec.get("min_prob_0", 0.05)),
    "min_prob_rot": float(t_sec.get("min_prob_rot", 0.14)),
    "ocr_engine": str(t_sec.get("ocr_engine") or params.get("ocr_engine") or "auto").strip().lower(),
    "ocr_max_dim": max(600, int(t_sec.get("ocr_max_dim", params.get("ocr_max_dim", 2600)))),
    "ocr_model_dir": str(t_sec.get("ocr_model_dir") or params.get("ocr_model_dir") or "").strip(),
    "protect_border_corridor": bool(t_sec.get("protect_border_corridor", True)),
    "text_buffer": max(1, min(50, int(t_sec.get("text_buffer", params.get("text_buffer", 7))))),
    "text_colour_max_sat": (float(raw_max_sat) / 255.0 if float(raw_max_sat) > 1.0 else float(raw_max_sat)) if raw_max_sat is not None else None,
    "trocr_batch_size": max(4, min(128, int(t_sec.get("trocr_batch_size", 64)))),
    "width_ths": float(t_sec.get("width_ths", 0.55)),
  }

  #River denoising (Step 2C)
  r_rules = list(r_sec.get("rules") or r_sec.get("colour_ranges") or r_sec.get("color_ranges") or [])
  r_excl = list(r_sec.get("exclude_colour_ranges") or r_sec.get("exclude_color_ranges") or [])
  r_ca = _normalise_catch_all(r_sec)
  r_ca_on = bool(r_ca.get("enabled", False))
  r_default_on = bool(params.get("strip_rivers", True))
  r_mode = "off" if (not r_default_on or r_sec.get("enabled") is False) else _normalise_layer_mode(r_sec, len(r_rules) > 0, r_ca_on, arg3_default_mode="all")
  river_cfg = {
    "catch_all": {
      "colour_threshold": r_ca.get("colour_threshold", r_ca.get("color_threshold")) or {"hsv_min": [90, 65, 80], "hsv_max": [128, 255, 255], "min_b_minus_r": 35},
      "enabled": r_ca_on or (r_mode == "all"),
    },
    "exclude_colour_ranges": r_excl,
    "mode": r_mode,
    "rules": r_rules,
    "strip_blue_rivers_only": bool(f_sec.get("strip_blue_rivers_only", params.get("strip_blue_rivers_only", True))),
  }

  #Declarative Symbol API (Step 2B)
  sym_rules = list(sym_sec.get("rules") or sym_sec.get("colour_ranges") or sym_sec.get("color_ranges") or [])
  sym_excl = list(sym_sec.get("exclude_colour_ranges") or sym_sec.get("exclude_color_ranges") or [])
  sym_ca = _normalise_catch_all(sym_sec)
  sym_ca_on = bool(sym_ca.get("enabled", False))
  sym_mode = _normalise_layer_mode(sym_sec, len(sym_rules) > 0, sym_ca_on, arg3_default_mode="all")
  raw_shapes = sym_ca.get("shapes")
  if raw_shapes is None:
    ca_shapes = ["circle_hollow", "circle_solid", "square"] if sym_mode == "all" else ["circle_hollow", "circle_solid", "square", "star", "triangle", "cross"]
  elif isinstance(raw_shapes, str) and raw_shapes.strip().lower() == "all":
    ca_shapes = ["circle_hollow", "circle_solid", "square", "star", "triangle", "cross"]
  else:
    ca_shapes = [str(s).strip().lower() for s in raw_shapes]
  symbol_cfg = {
    "catch_all": {
      "colour_threshold": sym_ca.get("colour_threshold", sym_ca.get("color_threshold")),
      "enabled": sym_ca_on or (sym_mode == "all"),
      "radius_px": list(sym_ca.get("radius_px") or [3, 15]),
      "shapes": ca_shapes,
    },
    "exclude_colour_ranges": sym_excl,
    "mode": sym_mode,
    "rules": sym_rules,
  }

  #Pattern blocks (Step 2D)
  p_rules = list(p_sec.get("rules") or p_sec.get("patterns") or [])
  if not p_rules:
    cand_p = list(p_sec.get("colour_ranges") or p_sec.get("color_ranges") or [])
    if cand_p and all(isinstance(x, dict) and ("colour_ranges" in x or "color_ranges" in x or "stripe_a_hex" in x) for x in cand_p):
      p_rules = cand_p
  p_excl = list(p_sec.get("exclude_colour_ranges") or p_sec.get("exclude_color_ranges") or [])
  p_ca = _normalise_catch_all(p_sec)
  p_ca_on = bool(p_ca.get("enabled", False))
  if p_sec.get("enabled") is False or str(p_sec.get("mode") or "").strip().lower() == "off" or (
    not str(p_sec.get("mode") or "").strip() and params.get("detect_hatched_patterns") is False
  ):
    p_mode = "off"
  else:
    p_mode = _normalise_layer_mode(p_sec, len(p_rules) > 0, p_ca_on, arg3_default_mode="all")
  pattern_cfg = {
    "catch_all": {
      "colour_threshold": p_ca.get("colour_threshold", p_ca.get("color_threshold")),
      "enabled": p_ca_on or (p_mode == "all"),
      "hatch_coherency_min": float(p_ca.get("hatch_coherency_min", p_sec.get("hatch_coherency_min", params.get("hatch_coherency_min", 0.50)))),
      "hatch_kernel_px": max(9, int(p_ca.get("hatch_kernel_px", p_sec.get("hatch_kernel_px", params.get("hatch_kernel_px", 21)))) | 1),
      "hatch_range_thresh": float(p_ca.get("hatch_range_thresh", p_sec.get("hatch_range_thresh", params.get("hatch_range_thresh", 22.0)))),
    },
    "exclude_colour_ranges": p_excl,
    "hatch_coherency_min": float(p_sec.get("hatch_coherency_min", params.get("hatch_coherency_min", 0.50))),
    "hatch_kernel_px": max(9, int(p_sec.get("hatch_kernel_px", params.get("hatch_kernel_px", 21))) | 1),
    "hatch_range_thresh": float(p_sec.get("hatch_range_thresh", params.get("hatch_range_thresh", 22.0))),
    "mode": p_mode,
    "patterns": p_rules,
    "rules": p_rules,
  }

  #Fill segmentation (Step 3)
  f_rules = list(f_sec.get("rules") or f_sec.get("colour_ranges") or f_sec.get("color_ranges") or [])
  f_excl = list(f_sec.get("exclude_colour_ranges") or f_sec.get("exclude_color_ranges") or [])
  f_ca = _normalise_catch_all(f_sec)
  f_ca_on = bool(f_ca.get("enabled", False))
  f_mode = _normalise_layer_mode(f_sec, len(f_rules) > 0, f_ca_on, arg3_default_mode="all")
  merge_tol = float(f_sec.get("merge_across_barriers_lab_tol", f_sec.get("max_colour_diff", params.get("max_colour_diff", 10.0))))
  fill_cfg = {
    "border_buffer": max(1, min(8, int(f_sec.get("border_buffer", params.get("border_buffer", 1))))),
    "bridge_width_px": max(2, min(40, int(f_sec.get("bridge_width_px", 12)))),
    "catch_all": {
      "colour_thresh": max(1, int(f_ca.get("colour_thresh", f_sec.get("colour_thresh", params.get("colour_thresh", 14))))),
      "colour_threshold": f_ca.get("colour_threshold", f_ca.get("color_threshold")),
      "edge_thresh": max(1, int(f_ca.get("edge_thresh", f_sec.get("edge_thresh", params.get("edge_thresh", 18))))),
      "enabled": f_ca_on or (f_mode == "all"),
      "l_weight": float(np.clip(float(f_ca.get("l_weight", f_sec.get("l_weight", params.get("l_weight", 0.80)))), 0.0, 1.0)),
    },
    "colour_ranges": f_rules,
    "colour_thresh": max(1, int(f_sec.get("colour_thresh", params.get("colour_thresh", 14)))),
    "density_seeding_thresh": max(0, min(100, int(f_sec.get("density_seeding_thresh", params.get("density_seeding_thresh", 25))))),
    "edge_thresh": max(1, int(f_sec.get("edge_thresh", params.get("edge_thresh", 18)))),
    "exclude_colour_ranges": f_excl,
    "l_weight": float(np.clip(float(f_sec.get("l_weight", params.get("l_weight", 0.80))), 0.0, 1.0)),
    "max_colour_diff": merge_tol,
    "merge_across_barriers_lab_tol": merge_tol,
    "min_segment_area_px": max(5, int(f_sec.get("min_segment_area_px", params.get("min_segment_area_px", 35)))),
    "mode": f_mode,
    "restore_orig_edges": bool(f_sec.get("restore_orig_edges", params.get("restore_orig_edges", True))),
    "rules": f_rules,
    "strip_blue_rivers_only": bool(f_sec.get("strip_blue_rivers_only", params.get("strip_blue_rivers_only", True))),
    "strip_rivers": bool(f_sec.get("strip_rivers", params.get("strip_rivers", True))),
    "strip_thin_strokes": bool(f_sec.get("strip_thin_strokes", True)),
    "unmatched_as_background": bool(f_sec.get("unmatched_as_background", False)),
  }

  #Planar overlay combination (Stage 3)
  planar_cfg = {
    "max_sliver_area_px": max(20, int(po_sec.get("max_sliver_area_px", 260))),
    "min_segment_area_px": max(5, int(po_sec.get("min_segment_area_px", fill_cfg["min_segment_area_px"]))),
    "prefer_stroke_seam": bool(po_sec.get("prefer_stroke_seam", True)),
    "sliver_radius_px": max(1.0, float(po_sec.get("sliver_radius_px", 3.2))),
    "snap_to_fill_boundaries": bool(po_sec.get("snap_to_fill_boundaries", True)),
  }

  #Dotted closure config (Step 4)
  min_hole_def = max(40, min(140, fill_cfg["min_segment_area_px"]))
  raw_b_radii = dot_sec.get("buffer_closure_radii_px")
  dotted_cfg = {
    "allow_bridges": [str(x).strip().lower() for x in (dot_sec.get("allow_bridges") or ["symbol", "text", "river"])],
    "allow_contrast_match": bool(dot_sec.get("allow_contrast_match", True)),
    "buffer_closure_enabled": bool(dot_sec.get("buffer_closure_enabled", False)),
    "buffer_closure_include_symbols": bool(dot_sec.get("buffer_closure_include_symbols", False)),
    "buffer_closure_include_yellow": bool(dot_sec.get("buffer_closure_include_yellow", False)),
    "buffer_closure_max_symbol_area_px": max(32, int(dot_sec.get("buffer_closure_max_symbol_area_px", 650))),
    "buffer_closure_max_yellow_area_px": max(250, int(dot_sec.get("buffer_closure_max_yellow_area_px", 12000))),
    "buffer_closure_min_face_area_px": max(12, int(dot_sec.get("buffer_closure_min_face_area_px", max(60, fill_cfg["min_segment_area_px"])))),
    "buffer_closure_min_hole_px": max(16, int(dot_sec.get("buffer_closure_min_hole_px", min_hole_def))),
    "buffer_closure_prune_spurs": bool(dot_sec.get("buffer_closure_prune_spurs", True)),
    "buffer_closure_radii_px": [max(1, min(28, int(v))) for v in raw_b_radii] if isinstance(raw_b_radii, (list, tuple)) and len(raw_b_radii) > 0 else None,
    "buffer_closure_radius_px": max(0, min(28, int(dot_sec.get("buffer_closure_radius_px", 6)))),
    "buffer_closure_replace_raw": bool(dot_sec.get("buffer_closure_replace_raw", False)),
    "buffer_closure_yellow_contact_px": max(1, min(16, int(dot_sec.get("buffer_closure_yellow_contact_px", 4)))),
    "corner_closure_enabled": bool(dot_sec.get("corner_closure_enabled", True)),
    "corner_max_gap_mult": float(dot_sec.get("corner_max_gap_mult", 1.5)),
    "corner_max_turn_deg": float(dot_sec.get("corner_max_turn_deg", 78.0)),
    "dash_gap_max_px": max(5, int(dot_sec.get("dash_gap_max_px", stroke_cfg["dash_gap_max_px"]))),
    "dot_gap_max_px": max(5, int(dot_sec.get("dot_gap_max_px", dot_sec.get("max_gap_px", stroke_cfg["dot_gap_max_px"])))),
    "enabled": bool(dot_sec.get("enabled", stroke_cfg["close_dotted_edges"])),
    "extend_bridges_to_hit": bool(dot_sec.get("extend_bridges_to_hit", False)),
    "geodesic_closure_enabled": bool(dot_sec.get("geodesic_closure_enabled", True)),
    "geodesic_max_gap_px": max(6, min(64, int(dot_sec.get("geodesic_max_gap_px", dot_sec.get("local_livewire_max_gap_px", 26))))),
    "geodesic_max_mean_cost": float(dot_sec.get("geodesic_max_mean_cost", 1.95)),
    "geodesic_min_branch_px": max(3, min(32, int(dot_sec.get("geodesic_min_branch_px", dot_sec.get("local_livewire_min_branch_px", 8))))),
    "geodesic_ocr_max_gap_px": max(16, min(96, int(dot_sec.get("geodesic_ocr_max_gap_px", min(60, stroke_cfg["text_bridge_max_px"]))))),
    "lab_tol": float(dot_sec.get("lab_tol", 28.0)),
    "local_livewire_closure_enabled": bool(dot_sec.get("local_livewire_closure_enabled", True)),
    "local_livewire_lab_barrier": float(dot_sec.get("local_livewire_lab_barrier", 22.0)),
    "local_livewire_max_gap_px": max(4, min(64, int(dot_sec.get("local_livewire_max_gap_px", 22)))),
    "local_livewire_min_branch_px": max(2, min(32, int(dot_sec.get("local_livewire_min_branch_px", 8)))),
    "max_gap_px": max(5, int(dot_sec.get("max_gap_px", stroke_cfg["dash_gap_max_px"]))),
    "max_spacing_cv": float(dot_sec.get("max_spacing_cv", 0.44)),
    "max_turn_deg": float(dot_sec.get("max_turn_deg", stroke_cfg["dash_max_turn_deg"])),
    "min_chain_dots": max(2, int(dot_sec.get("min_chain_dots", 3))),
    "partial_closure_min_branch_px": max(6, int(dot_sec.get("partial_closure_min_branch_px", 14))),
    "prune_dangling_spurs": bool(dot_sec.get("prune_dangling_spurs", True)),
    "repair_points": list(dot_sec.get("repair_points") or params.get("repair_points") or []),
    "repair_points_coord_space": str(dot_sec.get("repair_points_coord_space") or params.get("repair_points_coord_space") or "hr").strip().lower(),
    "seam_evidence_merge_enabled": bool(dot_sec.get("seam_evidence_merge_enabled", True)),
    "spline_bridges": bool(dot_sec.get("spline_bridges", True)),
    "t_junction_max_px": max(6, int(dot_sec.get("t_junction_max_px", 28))),
    "text_bridge_max_px": max(12, int(dot_sec.get("text_bridge_max_px", stroke_cfg["text_bridge_max_px"]))),
  }

  #Return statement
  return {
    "dotted": dotted_cfg,
    "fill": fill_cfg,
    "pathway": pathway,
    "pattern": pattern_cfg,
    "planar_overlay": planar_cfg,
    "river": river_cfg,
    "stroke": stroke_cfg,
    "symbol": symbol_cfg,
    "text": text_cfg,
    "ui": ui_cfg,
  }


def _compute_multiscale_colour_frangi(arg0_lab_cie, arg1_use_cuda=False, arg2_sigmas=(0.75, 1.20, 1.85, 2.75)):
  """Computes zero-DC 3-channel CIELAB Steger/Frangi tubularity, symmetric bilateral prominence & ridge tangents."""
  #Convert from parameters
  lab_cie = np.asarray(arg0_lab_cie, dtype=np.float32)
  sigmas = tuple(float(s) for s in (arg2_sigmas or (0.75, 1.20, 1.85, 2.75)))
  use_cuda = bool(arg1_use_cuda)

  #Declare local instance variables.
  ch, cw = lab_cie.shape[:2]
  de_ridge_ref = 10.0
  inv_2beta2 = 1.0 / (2.0 * (0.55 ** 2))

  def _bilateral_prominence_np(arg0_lab, arg1_ny, arg2_nx, arg3_off):
    """Evaluates two-sided CIELAB geometric & symmetric bilateral prominence (kills ramps & JPEG ringing halos)."""
    yy, xx = np.mgrid[0:ch, 0:cw].astype(np.float32)
    off = float(arg3_off)
    yp = np.clip(np.round(yy + arg1_ny * off).astype(np.int32), 0, ch - 1)
    xp = np.clip(np.round(xx + arg2_nx * off).astype(np.int32), 0, cw - 1)
    ym = np.clip(np.round(yy - arg1_ny * off).astype(np.int32), 0, ch - 1)
    xm = np.clip(np.round(xx - arg2_nx * off).astype(np.int32), 0, cw - 1)
    up = arg0_lab - arg0_lab[yp, xp]
    um = arg0_lab - arg0_lab[ym, xm]
    dot_pm = np.sum(up * um, axis=2)
    n_up = np.sqrt(np.maximum(1e-6, np.sum(up * up, axis=2)))
    n_um = np.sqrt(np.maximum(1e-6, np.sum(um * um, axis=2)))
    cos_pm = np.clip(dot_pm / (n_up * n_um), 0.0, 1.0)
    bi_sym = (np.minimum(n_up, n_um) * cos_pm).astype(np.float32)
    bi_geo = np.sqrt(np.maximum(0.0, dot_pm)).astype(np.float32)
    #Chromatic-only (a*, b*) symmetric bilateral prominence (distinguishes real coloured lines from JPEG halos!)
    up_ab = up[:, :, 1:]
    um_ab = um[:, :, 1:]
    dot_ab = np.sum(up_ab * um_ab, axis=2)
    n_up_ab = np.sqrt(np.maximum(1e-6, np.sum(up_ab * up_ab, axis=2)))
    n_um_ab = np.sqrt(np.maximum(1e-6, np.sum(um_ab * um_ab, axis=2)))
    cos_ab = np.clip(dot_ab / (n_up_ab * n_um_ab), 0.0, 1.0)
    bi_sym_ab = (np.minimum(n_up_ab, n_um_ab) * cos_ab).astype(np.float32)
    return bi_geo, bi_sym, bi_sym_ab

  #Function body — Fast GPU batched zero-DC 3-channel separable Steger/Frangi Hessian
  if use_cuda:
    try:
      import torch
      import torch.nn.functional as F
      if torch.cuda.is_available():
        dev = torch.device("cuda")
        lab_t = torch.from_numpy(np.ascontiguousarray(lab_cie.transpose(2, 0, 1)))[None].to(dev, dtype=torch.float32)
        best_dark = torch.zeros((ch, cw), device=dev, dtype=torch.float32)
        best_chroma = torch.zeros((ch, cw), device=dev, dtype=torch.float32)
        best_tot = torch.zeros((ch, cw), device=dev, dtype=torch.float32)
        best_ny = torch.zeros((ch, cw), device=dev, dtype=torch.float32)
        best_nx = torch.ones((ch, cw), device=dev, dtype=torch.float32)
        best_bi = torch.zeros((ch, cw), device=dev, dtype=torch.float32)
        best_bi_sym = torch.zeros((ch, cw), device=dev, dtype=torch.float32)
        best_bi_sym_ab = torch.zeros((ch, cw), device=dev, dtype=torch.float32)
        yy_t = torch.arange(ch, device=dev, dtype=torch.float32)[:, None].expand(ch, cw)
        xx_t = torch.arange(cw, device=dev, dtype=torch.float32)[None, :].expand(ch, cw)
        lab_hwc = lab_t[0].permute(1, 2, 0)

        for sig in sigmas:
          rad = max(3, int(math.ceil(3.5 * sig)))
          xs = torch.arange(-rad, rad + 1, device=dev, dtype=torch.float32)
          g = torch.exp(-(xs * xs) / (2.0 * sig * sig))
          g = g / torch.sum(g)
          #Exact zero-DC, unit-derivative calibrated Steger Gaussian derivative kernels (eliminates DC bias on L*!)
          d1 = (-xs / (sig * sig)) * g
          d1 = d1 / torch.clamp(torch.sum((-xs) * d1), min=1e-6)
          d2 = ((xs * xs - sig * sig) / (sig ** 4)) * g
          d2 = d2 - torch.sum(d2) * g
          d2 = d2 / torch.clamp(0.5 * torch.sum(xs * xs * d2), min=1e-6)

          def _sep3(arg0_kx, arg1_ky):
            p = F.pad(lab_t, (rad, rad, rad, rad), mode="replicate")
            kx = arg0_kx.view(1, 1, 1, -1).expand(3, 1, 1, -1)
            ky = arg1_ky.view(1, 1, -1, 1).expand(3, 1, -1, 1)
            h = F.conv2d(p, kx, groups=3)
            return F.conv2d(h, ky, groups=3)[0]

          hxx = _sep3(d2, g)
          hyy = _sep3(g, d2)
          hxy = _sep3(d1, d1)
          tr = hxx + hyy
          diff = hxx - hyy
          disc = torch.sqrt(torch.clamp(diff * diff + 4.0 * hxy * hxy, min=0.0))
          ea = 0.5 * (tr + disc)
          eb = 0.5 * (tr - disc)

          #L* dark ridges (ea > 0) with true Frangi blobness suppression R_b = |lam2| / |lam1|
          l_ea, l_eb = ea[0], eb[0]
          l_dom_dark = torch.clamp(l_ea, min=0.0)
          rb_l = torch.abs(l_eb) / (l_dom_dark + 1e-4)
          tub_l = torch.exp(-inv_2beta2 * (rb_l * rb_l))
          resp_l = (sig * sig) * l_dom_dark * tub_l

          #Chromatic a*, b* ridges (both polarities) — catches isoluminant red/magenta/purple/blue/orange borders!
          resp_ab_list = []
          ny_ab_list = []
          nx_ab_list = []
          for ci in (1, 2):
            c_ea, c_eb = ea[ci], eb[ci]
            use_a = torch.abs(c_ea) >= torch.abs(c_eb)
            lam1_c = torch.where(use_a, c_ea, c_eb)
            lam2_c = torch.where(use_a, c_eb, c_ea)
            abs1 = torch.abs(lam1_c)
            rb_c = torch.abs(lam2_c) / (abs1 + 1e-4)
            tub_c = torch.exp(-inv_2beta2 * (rb_c * rb_c))
            resp_ab_list.append((sig * sig) * abs1 * tub_c)
            ang_c = 0.5 * torch.atan2(2.0 * hxy[ci], hxx[ci] - hyy[ci])
            ang_c = torch.where(use_a, ang_c, ang_c + (0.5 * math.pi))
            nx_ab_list.append(torch.cos(ang_c))
            ny_ab_list.append(torch.sin(ang_c))

          resp_c = torch.maximum(resp_ab_list[0], resp_ab_list[1])
          pick_b = resp_ab_list[1] > resp_ab_list[0]
          ny_c = torch.where(pick_b, ny_ab_list[1], ny_ab_list[0])
          nx_c = torch.where(pick_b, nx_ab_list[1], nx_ab_list[0])

          ang_l = 0.5 * torch.atan2(2.0 * hxy[0], hxx[0] - hyy[0])
          nx_l = torch.cos(ang_l)
          ny_l = torch.sin(ang_l)

          #Dominant channel normal at this scale for symmetric two-sided bilateral prominence
          use_ch = resp_c > (resp_l * 1.15)
          cur_ny = torch.where(use_ch, ny_c, ny_l)
          cur_nx = torch.where(use_ch, nx_c, nx_l)
          off = max(2.0, round(2.35 * sig))
          yp = torch.clamp(torch.round(yy_t + cur_ny * off).long(), 0, ch - 1)
          xp = torch.clamp(torch.round(xx_t + cur_nx * off).long(), 0, cw - 1)
          ym = torch.clamp(torch.round(yy_t - cur_ny * off).long(), 0, ch - 1)
          xm = torch.clamp(torch.round(xx_t - cur_nx * off).long(), 0, cw - 1)
          up = lab_hwc - lab_hwc[yp, xp]
          um = lab_hwc - lab_hwc[ym, xm]
          dot_pm = torch.sum(up * um, dim=2)
          n_up = torch.sqrt(torch.clamp(torch.sum(up * up, dim=2), min=1e-6))
          n_um = torch.sqrt(torch.clamp(torch.sum(um * um, dim=2), min=1e-6))
          cos_pm = torch.clamp(dot_pm / (n_up * n_um), min=0.0, max=1.0)
          bi_sym = torch.minimum(n_up, n_um) * cos_pm
          bi_s = torch.sqrt(torch.clamp(dot_pm, min=0.0))

          up_ab = up[:, :, 1:]
          um_ab = um[:, :, 1:]
          dot_ab = torch.sum(up_ab * um_ab, dim=2)
          n_up_ab = torch.sqrt(torch.clamp(torch.sum(up_ab * up_ab, dim=2), min=1e-6))
          n_um_ab = torch.sqrt(torch.clamp(torch.sum(um_ab * um_ab, dim=2), min=1e-6))
          cos_ab = torch.clamp(dot_ab / (n_up_ab * n_um_ab), min=0.0, max=1.0)
          bi_sym_ab = torch.minimum(n_up_ab, n_um_ab) * cos_ab

          #Symmetric bilateral gate kills monotonic hillshade ramps, step-edges & asymmetric JPEG ringing halos!
          bi_gate = torch.clamp((bi_sym - 2.5) / 5.5, 0.0, 1.0)
          #Chromatic-only JPEG ringing guard: require true two-sided chromatic prominence >= 8.5 when L* dark ridge is absent!
          ab_gate = torch.where(resp_l >= 1.4, bi_gate, bi_gate * torch.clamp((bi_sym_ab - 6.5) / 5.0, 0.0, 1.0))
          resp_l_g = resp_l * bi_gate
          resp_c_g = resp_c * ab_gate
          cur_tot = torch.sqrt(resp_l_g * resp_l_g + resp_c_g * resp_c_g)

          better = cur_tot > best_tot
          best_tot = torch.where(better, cur_tot, best_tot)
          best_ny = torch.where(better, cur_ny, best_ny)
          best_nx = torch.where(better, cur_nx, best_nx)
          best_bi = torch.maximum(best_bi, bi_s)
          best_bi_sym = torch.maximum(best_bi_sym, bi_sym)
          best_bi_sym_ab = torch.maximum(best_bi_sym_ab, bi_sym_ab)
          best_dark = torch.maximum(best_dark, resp_l_g)
          best_chroma = torch.maximum(best_chroma, resp_c_g)

        #Absolute perceptual CIELAB scaling (NO global p99.5 crushing — faint grey & coloured lines survive alongside thick black lines!)
        ridge_dark = torch.clamp(best_dark / de_ridge_ref, 0.0, 1.0).detach().cpu().numpy().astype(np.float32)
        ridge_chroma = torch.clamp(best_chroma / de_ridge_ref, 0.0, 1.0).detach().cpu().numpy().astype(np.float32)
        ridge_col = torch.clamp(best_tot / de_ridge_ref, 0.0, 1.0).detach().cpu().numpy().astype(np.float32)
        bi_np = best_bi.detach().cpu().numpy().astype(np.float32)
        bi_sym_np = best_bi_sym.detach().cpu().numpy().astype(np.float32)
        bi_sym_ab_np = best_bi_sym_ab.detach().cpu().numpy().astype(np.float32)
        ty_np = (-best_nx).detach().cpu().numpy().astype(np.float32)
        tx_np = best_ny.detach().cpu().numpy().astype(np.float32)
        #Return statement
        return {
          "chroma_ridge_resp": ridge_chroma,
          "colour_ridge_resp": ridge_col,
          "ridge_bi_sym": bi_sym_np,
          "ridge_bi_sym_ab": bi_sym_ab_np,
          "ridge_bilateral": bi_np,
          "ridge_resp": ridge_dark,
          "ridge_tx": tx_np,
          "ridge_ty": ty_np,
        }
    except Exception:
      pass

  #CPU fallback (exact same zero-DC 3-channel CIELAB Steger/Frangi + symmetric bilateral gate)
  best_dark = np.zeros((ch, cw), dtype=np.float32)
  best_chroma = np.zeros((ch, cw), dtype=np.float32)
  best_tot = np.zeros((ch, cw), dtype=np.float32)
  best_ny = np.zeros((ch, cw), dtype=np.float32)
  best_nx = np.ones((ch, cw), dtype=np.float32)
  best_bi = np.zeros((ch, cw), dtype=np.float32)
  best_bi_sym = np.zeros((ch, cw), dtype=np.float32)
  best_bi_sym_ab = np.zeros((ch, cw), dtype=np.float32)

  for sig in sigmas:
    rad = max(3, int(math.ceil(3.5 * sig)))
    xs = np.arange(-rad, rad + 1, dtype=np.float32)
    g = np.exp(-(xs * xs) / (2.0 * sig * sig))
    g = g / float(np.sum(g))
    d1 = (-xs / (sig * sig)) * g
    d1 = d1 / max(1e-6, float(np.sum((-xs) * d1)))
    d2 = ((xs * xs - sig * sig) / (sig ** 4)) * g
    d2 = d2 - float(np.sum(d2)) * g
    d2 = d2 / max(1e-6, 0.5 * float(np.sum(xs * xs * d2)))

    resp_ch, ny_ch, nx_ch = [], [], []
    for ci in range(3):
      ch_s = lab_cie[:, :, ci]
      hxx = cv2.sepFilter2D(ch_s, cv2.CV_32F, d2, g, borderType=cv2.BORDER_REPLICATE)
      hyy = cv2.sepFilter2D(ch_s, cv2.CV_32F, g, d2, borderType=cv2.BORDER_REPLICATE)
      hxy = cv2.sepFilter2D(ch_s, cv2.CV_32F, d1, d1, borderType=cv2.BORDER_REPLICATE)
      disc = np.sqrt(np.maximum(0.0, (hxx - hyy) ** 2 + 4.0 * hxy * hxy))
      ea = 0.5 * (hxx + hyy + disc)
      eb = 0.5 * (hxx + hyy - disc)
      ang = 0.5 * np.arctan2(2.0 * hxy, hxx - hyy)
      if ci == 0:
        dom = np.maximum(0.0, ea)
        rb = np.abs(eb) / (dom + 1e-4)
        resp_ch.append((sig * sig) * dom * np.exp(-inv_2beta2 * rb * rb))
        nx_ch.append(np.cos(ang))
        ny_ch.append(np.sin(ang))
      else:
        use_a = np.abs(ea) >= np.abs(eb)
        lam1 = np.where(use_a, ea, eb)
        lam2 = np.where(use_a, eb, ea)
        abs1 = np.abs(lam1)
        rb = np.abs(lam2) / (abs1 + 1e-4)
        resp_ch.append((sig * sig) * abs1 * np.exp(-inv_2beta2 * rb * rb))
        ang_c = np.where(use_a, ang, ang + 0.5 * math.pi)
        nx_ch.append(np.cos(ang_c))
        ny_ch.append(np.sin(ang_c))

    resp_l = resp_ch[0]
    pick_b = resp_ch[2] > resp_ch[1]
    resp_c = np.maximum(resp_ch[1], resp_ch[2])
    ny_c = np.where(pick_b, ny_ch[2], ny_ch[1])
    nx_c = np.where(pick_b, nx_ch[2], nx_ch[1])
    use_ch = resp_c > (resp_l * 1.15)
    cur_ny = np.where(use_ch, ny_c, ny_ch[0])
    cur_nx = np.where(use_ch, nx_c, nx_ch[0])
    bi_s, bi_sym, bi_sym_ab = _bilateral_prominence_np(lab_cie, cur_ny, cur_nx, max(2.0, round(2.35 * sig)))
    bi_gate = np.clip((bi_sym - 2.5) / 5.5, 0.0, 1.0)
    ab_gate = np.where(resp_l >= 1.4, bi_gate, bi_gate * np.clip((bi_sym_ab - 6.5) / 5.0, 0.0, 1.0))
    resp_l_g = resp_l * bi_gate
    resp_c_g = resp_c * ab_gate
    cur_tot = np.sqrt(resp_l_g * resp_l_g + resp_c_g * resp_c_g)

    better = cur_tot > best_tot
    best_tot = np.where(better, cur_tot, best_tot)
    best_ny = np.where(better, cur_ny, best_ny)
    best_nx = np.where(better, cur_nx, best_nx)
    best_bi = np.maximum(best_bi, bi_s)
    best_bi_sym = np.maximum(best_bi_sym, bi_sym)
    best_bi_sym_ab = np.maximum(best_bi_sym_ab, bi_sym_ab)
    best_dark = np.maximum(best_dark, resp_l_g)
    best_chroma = np.maximum(best_chroma, resp_c_g)

  ridge_dark = np.clip(best_dark / de_ridge_ref, 0.0, 1.0).astype(np.float32)
  ridge_chroma = np.clip(best_chroma / de_ridge_ref, 0.0, 1.0).astype(np.float32)
  ridge_col = np.clip(best_tot / de_ridge_ref, 0.0, 1.0).astype(np.float32)

  #Return statement
  return {
    "chroma_ridge_resp": ridge_chroma,
    "colour_ridge_resp": ridge_col,
    "ridge_bi_sym": best_bi_sym.astype(np.float32),
    "ridge_bi_sym_ab": best_bi_sym_ab.astype(np.float32),
    "ridge_bilateral": best_bi.astype(np.float32),
    "ridge_resp": ridge_dark,
    "ridge_tx": best_ny.astype(np.float32),
    "ridge_ty": (-best_nx).astype(np.float32),
  }


def _compute_multiscale_hessian_ridge(arg0_l_cie, arg1_use_cuda=False):
  """Legacy wrapper returning normalised dark-ridge Frangi tubularity for single-channel callers."""
  lab_pad = np.zeros((arg0_l_cie.shape[0], arg0_l_cie.shape[1], 3), dtype=np.float32)
  lab_pad[:, :, 0] = np.asarray(arg0_l_cie, dtype=np.float32)
  #Return statement
  return _compute_multiscale_colour_frangi(lab_pad, arg1_use_cuda)["ridge_resp"]


def compute_channel_caches(arg0_rgb, arg1_scale=1, arg2_blackhat_ksize=0, arg3_use_cuda=False):
  """Computes shared RGB, Gray, HSV, Lab, multi-scale blackhat, CIELAB gradient, and 3-ch Frangi ridge caches."""
  #Convert from parameters
  rgb = np.asarray(arg0_rgb, dtype=np.uint8)
  scale = max(1, int(arg1_scale))
  k_bh = int(arg2_blackhat_ksize) if int(arg2_blackhat_ksize) >= 5 else (max(5, (2 * scale + 5) | 1) | 1)
  use_cuda = bool(arg3_use_cuda)

  #Function body
  ch, cw = rgb.shape[:2]
  gray = cv2.cvtColor(rgb, cv2.COLOR_RGB2GRAY)
  hsv = cv2.cvtColor(rgb, cv2.COLOR_RGB2HSV)
  lab_u8 = cv2.cvtColor(rgb, cv2.COLOR_RGB2LAB)
  lab_f32 = lab_u8.astype(np.float32)
  lab_cie = np.empty_like(lab_f32)
  lab_cie[:, :, 0] = lab_f32[:, :, 0] * (100.0 / 255.0)
  lab_cie[:, :, 1] = lab_f32[:, :, 1] - 128.0
  lab_cie[:, :, 2] = lab_f32[:, :, 2] - 128.0

  gray_f = gray.astype(np.float32)
  blackhat = cv2.morphologyEx(gray, cv2.MORPH_CLOSE, cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (k_bh, k_bh))).astype(np.float32) - gray_f
  blackhat_ms = blackhat.copy()
  for k_ms in (7, 13, 19):
    if k_ms == k_bh:
      continue
    bh_k = cv2.morphologyEx(gray, cv2.MORPH_CLOSE, cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (k_ms, k_ms))).astype(np.float32) - gray_f
    blackhat_ms = np.maximum(blackhat_ms, bh_k)

  #3-channel CIELAB morphological gradient (catches isoluminant multicoloured lines identically to black lines!)
  k3_sq = np.ones((3, 3), np.uint8)
  grad_sq = np.zeros((ch, cw), dtype=np.float32)
  for ci in range(3):
    ch_i = lab_cie[:, :, ci]
    d_i = cv2.dilate(ch_i, k3_sq) - cv2.erode(ch_i, k3_sq)
    grad_sq += d_i * d_i
  lab_grad = np.sqrt(grad_sq).astype(np.float32)

  l_u8 = np.clip(np.round(lab_cie[:, :, 0] * 2.55), 0, 255).astype(np.uint8)
  bg_l = cv2.morphologyEx(l_u8, cv2.MORPH_CLOSE, cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (19, 19))).astype(np.float32) / 2.55
  bg_lum_drop = bg_l - lab_cie[:, :, 0]

  k_med = max(5, min(9, k_bh | 1))
  ab_med = cv2.medianBlur(lab_u8, k_med)[:, :, 1:].astype(np.float32)
  chroma_dev = np.sqrt(np.sum((lab_f32[:, :, 1:] - ab_med) ** 2, axis=2)).astype(np.float32)
  #Multi-scale chromatic thin-stroke residual (7x7 + 15x15 so 3-6 px wide coloured/grey lines never collapse!)
  ab_med7 = cv2.medianBlur(lab_u8, 7)[:, :, 1:].astype(np.float32)
  ab_med15 = cv2.medianBlur(lab_u8, 15)[:, :, 1:].astype(np.float32)
  ab_thin_dev = np.maximum(
    np.sqrt(np.sum((lab_f32[:, :, 1:] - ab_med7) ** 2, axis=2)),
    np.sqrt(np.sum((lab_f32[:, :, 1:] - ab_med15) ** 2, axis=2)),
  ).astype(np.float32)

  #Wide background Lab reference on 2x downsampled grid for crisp edge contrast vs local terrain fill
  if ch >= 64 and cw >= 64:
    dw, dh = max(32, cw // 2), max(32, ch // 2)
    lab_ds = cv2.resize(lab_u8, (dw, dh), interpolation=cv2.INTER_AREA)
    bg_ds = cv2.medianBlur(lab_ds, 13)
    bg_lab = cv2.resize(bg_ds, (cw, ch), interpolation=cv2.INTER_LINEAR).astype(np.float32)
  else:
    bg_lab = cv2.medianBlur(lab_u8, 15).astype(np.float32)
  bg_lab_cie_d = np.sqrt(
    ((lab_f32[:, :, 0] - bg_lab[:, :, 0]) * (100.0 / 255.0)) ** 2
    + (lab_f32[:, :, 1] - bg_lab[:, :, 1]) ** 2
    + (lab_f32[:, :, 2] - bg_lab[:, :, 2]) ** 2
  ).astype(np.float32)
  bg_l_cie = (bg_lab[:, :, 0] * (100.0 / 255.0)).astype(np.float32)
  bg_lum_drop_med = np.maximum(0.0, bg_l_cie - lab_cie[:, :, 0]).astype(np.float32)
  rel_lum_drop = (bg_lum_drop_med / np.maximum(15.0, bg_l_cie)).astype(np.float32)
  bg_ab_dist = np.sqrt((lab_f32[:, :, 1] - bg_lab[:, :, 1]) ** 2 + (lab_f32[:, :, 2] - bg_lab[:, :, 2]) ** 2).astype(np.float32)
  bg_chroma = np.hypot(bg_lab[:, :, 1] - 128.0, bg_lab[:, :, 2] - 128.0).astype(np.float32)
  bg_lum_drop = np.maximum(bg_lum_drop, bg_lum_drop_med)

  frangi_res = _compute_multiscale_colour_frangi(lab_cie, use_cuda)

  #Return statement
  return {
    "ab_thin_dev": ab_thin_dev,
    "bg_ab_dist": bg_ab_dist,
    "bg_chroma": bg_chroma,
    "bg_l_cie": bg_l_cie,
    "bg_lab_dist": bg_lab_cie_d,
    "bg_lum_drop": bg_lum_drop,
    "bg_lum_drop_med": bg_lum_drop_med,
    "blackhat": blackhat,
    "blackhat_ms": blackhat_ms,
    "chroma_dev": chroma_dev,
    "chroma_ridge_resp": frangi_res["chroma_ridge_resp"],
    "colour_ridge_resp": frangi_res["colour_ridge_resp"],
    "gray": gray,
    "hsv": hsv,
    "k_bh": k_bh,
    "lab_cie": lab_cie,
    "lab_f32": lab_f32,
    "lab_grad": lab_grad,
    "lab_u8": lab_u8,
    "rel_lum_drop": rel_lum_drop,
    "rgb": rgb,
    "ridge_bi_sym": frangi_res["ridge_bi_sym"],
    "ridge_bi_sym_ab": frangi_res["ridge_bi_sym_ab"],
    "ridge_bilateral": frangi_res["ridge_bilateral"],
    "ridge_resp": frangi_res["ridge_resp"],
    "ridge_tx": frangi_res["ridge_tx"],
    "ridge_ty": frangi_res["ridge_ty"],
  }


def eval_colour_threshold_mask(arg0_caches, arg1_spec, arg2_active_alpha, arg3_scale=1):
  """Evaluates a catch-all colour threshold (`None | {} | dict | list[dict]`) into a boolean mask."""
  #Convert from parameters
  active_alpha = arg2_active_alpha > 0
  caches = arg0_caches
  scale = max(1, int(arg3_scale))
  spec = arg1_spec

  #Guard clauses
  if spec is None:
    #Return statement
    return active_alpha.copy()
  if isinstance(spec, dict):
    if len(spec) == 0 or bool(spec.get("any_colour", spec.get("any_color", False))):
      #Return statement
      return active_alpha.copy()
    rules = [spec]
  elif isinstance(spec, (list, tuple)):
    if len(spec) == 0:
      #Return statement
      return active_alpha.copy()
    rules = [r for r in spec if isinstance(r, dict)]
    if not rules:
      #Return statement
      return active_alpha.copy()
  else:
    #Return statement
    return active_alpha.copy()

  #Return statement
  return tsc._eval_color_rule_mask(
    caches["rgb"], caches["hsv"], caches["lab_f32"], caches["gray"], caches["blackhat"],
    rules, scale, arg7_chroma_dev=caches["chroma_dev"], arg8_extra_maps=caches,
  ) & active_alpha


def inspect_plate_palette(arg0_hr_rgb, arg1_alpha_mask, arg2_scale=1):
  """Quantises dominant fill and thin stroke colours inside the active land mask into exact RGB/HSV/Lab/hex swatches."""
  #Convert from parameters
  active = arg1_alpha_mask > 0
  hr_rgb = arg0_hr_rgb
  scale = max(1, int(arg2_scale))

  #Declare local instance variables.
  ch, cw = hr_rgb.shape[:2]
  fill_swatches = []
  stroke_swatches = []
  total_active = max(1, int(np.count_nonzero(active)))

  #Guard clauses
  if not np.any(active):
    #Return statement
    return {"active_px": 0, "fill_swatches": fill_swatches, "hr_shape": [ch, cw], "stroke_swatches": stroke_swatches}

  #Function body
  hsv_img = cv2.cvtColor(hr_rgb, cv2.COLOR_RGB2HSV)
  lab_u8 = cv2.cvtColor(hr_rgb, cv2.COLOR_RGB2LAB)
  gray = cv2.cvtColor(hr_rgb, cv2.COLOR_RGB2GRAY)

  pts = hr_rgb[active]
  h_pts = hsv_img[active]
  l_pts = lab_u8[active]
  q_pts = (pts // 16) * 16
  u_bins, u_cnts = np.unique(q_pts, axis=0, return_counts=True)
  for idx in np.argsort(-u_cnts)[:16]:
    b_val = u_bins[idx]
    mask_b = np.all(q_pts == b_val, axis=1)
    mr = np.round(np.mean(pts[mask_b], axis=0)).astype(int)
    mh = np.round(np.mean(h_pts[mask_b], axis=0)).astype(int)
    ml = np.round(np.mean(l_pts[mask_b], axis=0)).astype(int)
    fill_swatches.append({
      "area_pct": round(100.0 * float(u_cnts[idx]) / float(total_active), 2),
      "hex": "#%02x%02x%02x" % (int(mr[0]), int(mr[1]), int(mr[2])),
      "hsv": [int(mh[0]), int(mh[1]), int(mh[2])],
      "lab": [int(ml[0]), int(ml[1]), int(ml[2])],
      "px_count": int(u_cnts[idx]),
      "rgb": [int(mr[0]), int(mr[1]), int(mr[2])],
    })

  k_bh = max(5, (2 * scale + 5) | 1) | 1
  bh_lum = cv2.morphologyEx(gray, cv2.MORPH_CLOSE, cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (k_bh, k_bh))).astype(np.float32) - gray.astype(np.float32)
  ab_med = cv2.medianBlur(lab_u8, max(5, min(11, k_bh | 1)))[:, :, 1:].astype(np.float32)
  chroma_dev = np.sqrt(np.sum((lab_u8[:, :, 1:].astype(np.float32) - ab_med) ** 2, axis=2))
  s_mask = active & ((bh_lum >= 12.0) | (chroma_dev >= 15.0))
  if np.any(s_mask):
    sy_a, sx_a = np.where(s_mask)
    s_pts = hr_rgb[sy_a, sx_a]
    s_h = hsv_img[sy_a, sx_a]
    s_l = lab_u8[sy_a, sx_a]
    qs = (s_pts // 16) * 16
    su_bins, su_cnts = np.unique(qs, axis=0, return_counts=True)
    for idx in np.argsort(-su_cnts)[:16]:
      b_val = su_bins[idx]
      mask_b = np.all(qs == b_val, axis=1)
      mr = np.round(np.mean(s_pts[mask_b], axis=0)).astype(int)
      mh = np.round(np.mean(s_h[mask_b], axis=0)).astype(int)
      ml = np.round(np.mean(s_l[mask_b], axis=0)).astype(int)
      hit_idxs = np.where(mask_b)[0]
      mid_idx = int(hit_idxs[len(hit_idxs) // 2])
      stroke_swatches.append({
        "hex": "#%02x%02x%02x" % (int(mr[0]), int(mr[1]), int(mr[2])),
        "hsv": [int(mh[0]), int(mh[1]), int(mh[2])],
        "lab": [int(ml[0]), int(ml[1]), int(ml[2])],
        "px_count": int(su_cnts[idx]),
        "rgb": [int(mr[0]), int(mr[1]), int(mr[2])],
        "sample_xy": [int(sx_a[mid_idx]), int(sy_a[mid_idx])],
      })

  #Return statement
  return {"active_px": int(total_active), "fill_swatches": fill_swatches, "hr_shape": [ch, cw], "stroke_swatches": stroke_swatches}
