"""Headless GPU-accelerated Harbinger v2.1 (ensemble dash + glyph-only OCR + point-to-repair) orchestrator."""

import argparse
import json
import os
import sys
import time

import cv2
import numpy as np
from PIL import Image
Image.MAX_IMAGE_PIXELS = None
from scipy import ndimage

try:
  import torch
except Exception:
  torch = None

SVEA_ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), "../../../../.."))
SHARED_DIR = os.path.join(SVEA_ROOT, "histmap/1.data_raw/population_regional/_shared")
SHARED_LIB_DIR = os.path.join(SHARED_DIR, "lib")
TRACE_DIR = os.path.dirname(os.path.abspath(__file__))
for _d in (SHARED_LIB_DIR, SHARED_DIR, TRACE_DIR):
  if _d not in sys.path:
    sys.path.insert(0, _d)

import georef_compute_opt as gco  # noqa: E402
import harbinger_closure_skeleton as hcs  # noqa: E402
import harbinger_config as hc  # noqa: E402
import harbinger_denoising as hd  # noqa: E402
import harbinger_diagnostics as hdiag  # noqa: E402
import harbinger_edges_and_merge as hem  # noqa: E402
import harbinger_graph_partition as hgp  # noqa: E402
import harbinger_line_ensemble as hle  # noqa: E402
import harbinger_stroke_pathway as hsp  # noqa: E402
import harbinger_vlm_consolidator as hvc  # noqa: E402
import harbinger_vlm_steering as hv7s  # noqa: E402
import trace_segmentation_core as tsc  # noqa: E402
import verify_georef_env as vge  # noqa: E402
import viscount_plot_utils as vpu  # noqa: E402

build_atomic_catalog = hdiag.build_atomic_catalog
compute_structural_qa_metrics = hdiag.compute_structural_qa_metrics
encode_id_png = hdiag.encode_id_png
inspect_plate_palette = hc.inspect_plate_palette
render_anti_hallucination_strips = hdiag.render_anti_hallucination_strips
render_diagnostics_4panel = hdiag.render_diagnostics_4panel
render_diagnostics_strip = hdiag.render_diagnostics_strip
render_numbered_segments = hdiag.render_numbered_segments


def _parse_vlm_segmentation_config(arg0_params):
  """Compatibility wrapper returning legacy `(stroke_cfg, fill_cfg, pattern_cfg)` from Harbinger v2.1 config."""
  cfg = hc.parse_vlm_segmentation_config(arg0_params)
  return cfg["stroke"], cfg["fill"], cfg["pattern"]


def _run_harbinger_pass(arg0_src_rgb, arg1_alpha_mask, arg2_ocr_boxes, arg3_params, arg4_scale=1, arg5_img_path="", arg6_bbox_lonlat=None, arg7_border_frame=None, arg8_out_dir=""):
  """Runs Harbinger v3.2 Dual-Pathway pipeline (Stage 0 -> Fill/Pattern + Stroke/Enclosure -> Planar Shattering)."""
  #Convert from parameters
  alpha_mask = arg1_alpha_mask > 0
  bbox_lonlat = arg6_bbox_lonlat
  border_frame = arg7_border_frame
  img_path = str(arg5_img_path or "").strip()
  ocr_boxes_in = arg2_ocr_boxes
  params = arg3_params or {}
  scale = max(1, int(arg4_scale))
  src_rgb = np.asarray(arg0_src_rgb, dtype=np.uint8)

  #Declare local instance variables.
  cfg = hc.parse_vlm_segmentation_config(params)
  ch, cw = src_rgb.shape[:2]
  fill_cfg = cfg["fill"]
  pathway = cfg["pathway"]
  pattern_cfg = cfg["pattern"]
  planar_cfg = cfg["planar_overlay"]
  stroke_cfg = cfg["stroke"]
  text_cfg = cfg["text"]
  ui_cfg = cfg["ui"]
  use_cuda = bool(torch is not None and torch.cuda.is_available())
  empty_b = np.zeros((ch, cw), dtype=bool)

  #Harbinger.Segmentation v7.0 Fast Path: Inverse Cartography (UGSRTopoNetV7 + Planar DCEL + External Steering)
  engine_req = str(params.get("engine") or "auto").strip().lower()
  v7_mdl = hv7s.load_v7_model() if engine_req in ("auto", "v7", "v7_inverse_carto") else None
  if v7_mdl is not None and pathway != "fill":
    t_v7 = time.perf_counter()
    work_v7, act_v7, ui_v7 = hd.apply_ui_masks(src_rgb, alpha_mask, ui_cfg, arg3_scale=scale)
    steer_trials = int(params.get("v7_steering_trials", 8))
    use_tta = bool(params.get("v7_tta", True))
    theta_ov = dict(params.get("v7_theta") or {})
    #On pre-masked warped plates with explicit NE land mask (`alpha_mask` partial), intersect cleanly
    if float(np.mean(act_v7)) < 0.85 and "use_pred_land" not in theta_ov:
      theta_ov["use_pred_land"] = False
    v7_out = hv7s.steer_plate_externally(
      v7_mdl, work_v7, arg2_active_alpha=act_v7, arg3_ocr_boxes=ocr_boxes_in,
      arg4_trials=steer_trials, arg5_tta=use_tta, arg6_theta_override=theta_ov,
    )
    atomic_id = v7_out["atomic_id"]
    f7 = v7_out["fields"]
    dc7 = v7_out["dcel"]
    dt_v7 = time.perf_counter() - t_v7
    print(f"[harbinger-v7] InverseCarto DCEL={dt_v7:.2f}s | K={dc7['k_final']} | typ=T{f7['typology_id']} | mod={v7_out['gom_ast']['capture_modality']} | pts={len(dc7['point_symbols'])}", flush=True)

    #Convert Z-1 predicted amodal RGB -> CIELAB float32 so existing render_raw_vs_pred_vlm_audit displays Z-1 natively!
    amo_rgb = f7["z1_rgb"]
    amo_lab_u8 = cv2.cvtColor(amo_rgb, cv2.COLOR_RGB2LAB).astype(np.float32)
    amo_lab_f = np.empty_like(amo_lab_u8)
    amo_lab_f[:, :, 0] = amo_lab_u8[:, :, 0] / 2.55
    amo_lab_f[:, :, 1] = amo_lab_u8[:, :, 1] - 128.0
    amo_lab_f[:, :, 2] = amo_lab_u8[:, :, 2] - 128.0
    p_b_comb = np.maximum(f7["p_edge"], f7["p_int_edge"])
    dcel_wall = dc7["dcel_seam"] & act_v7
    z3_bin = (f7["p_z3"] >= 0.48) & act_v7
    se2_compat = {
      "amodal_lab_3d": amo_lab_f,
      "p_border_3d": p_b_comb,
      "p_clutter_3d": f7["p_z3"],
      "p_hatch_mat_3d": np.zeros((ch, cw), dtype=np.float32),
      "typology_key": str(v7_out["gom_ast"]["panels"][0]["typology_key"]),
      "typology_probs": list(f7["typology_probs"]),
    }
    if arg8_out_dir:
      try:
        os.makedirs(str(arg8_out_dir), exist_ok=True)
        with open(os.path.join(str(arg8_out_dir), "gom_plate_ast.json"), "w", encoding="utf-8") as fh_g:
          json.dump({"gom_ast": v7_out["gom_ast"], "theta_used": v7_out["theta_used"], "oracle_diag": v7_out["oracle_diag"], "point_symbols": dc7["point_symbols"][:500]}, fh_g, indent=2)
      except Exception:
        pass
    active_px = max(1, int(np.count_nonzero(act_v7)))
    layer_masks = {
      "closed_dotted": empty_b,
      "ocr_crossing_boxes": empty_b,
      "pattern_areas": empty_b,
      "rivers": empty_b,
      "stroke": dcel_wall,
      "symbol": empty_b,
      "text": z3_bin,
    }
    stage_telemetry = {
      "active_alpha_px": active_px,
      "bridge_px": 0,
      "buffer_closure_stats": {"buffer_closure_enabled": False},
      "corner_closures": 0,
      "dotted_stats": [],
      "engine": "harbinger_v7_inverse_carto_dcel",
      "ensemble_dash_count": 0,
      "explicit_fill_edges_px": int(np.count_nonzero(dcel_wall)),
      "fill_mode": "v7_amodal_z1",
      "hard_walls_px": int(np.count_nonzero(dcel_wall)),
      "k_fill": dc7["k_final"],
      "k_raw_shatter": dc7["k_final"],
      "k_stroke": dc7["k_final"],
      "local_livewire_bridges": 0,
      "merge_count": 0,
      "ocr_border_intersections_detected": 0,
      "ocr_box_count": len(ocr_boxes_in or []),
      "ocr_crossings_bridged": 0,
      "ocr_engine": "harbinger_ocr_v7_rapidocr_svtr",
      "oracle_diag": v7_out["oracle_diag"],
      "pathway": pathway,
      "pattern_areas_matched": [],
      "pattern_mode": "v7_prenet_fft",
      "point_symbol_count": len(dc7["point_symbols"]),
      "protected_border_px": int(np.count_nonzero(dcel_wall)),
      "river_px": 0,
      "shatter_slivers_absorbed": 0,
      "soft_fill_edges_px": 0,
      "stroke_mode": "v7_dcel",
      "stroke_px_count": int(np.count_nonzero(dcel_wall)),
      "symbol_counts": {"point_symbols_0cell": len(dc7["point_symbols"])},
      "symbol_px": 0,
      "text_glyph_pct_of_alpha": round(100.0 * float(np.count_nonzero(z3_bin)) / float(active_px), 2),
      "text_glyph_px": int(np.count_nonzero(z3_bin)),
      "typology_key": se2_compat["typology_key"],
      "typology_probs": se2_compat["typology_probs"],
      "ui_excl_px": int(np.count_nonzero(ui_v7)),
      "vlm_merged_count": 0,
      "vlm_uncertain_count": 0,
      "watertight": bool(dc7["watertight"]),
    }
    #Return statement
    return {
      "active_alpha": act_v7,
      "atomic_id": atomic_id,
      "bridge_mask": empty_b,
      "closed_strokes": dcel_wall,
      "denoised_base_rgb": amo_rgb,
      "denoised_rgb": amo_rgb,
      "fill_mode": "v7_amodal_z1",
      "fill_seg_id": atomic_id,
      "hatch_mask": empty_b,
      "layer_masks": layer_masks,
      "ocr_boxes": list(ocr_boxes_in or []),
      "pathway": pathway,
      "pattern_areas_matched": [],
      "pattern_mode": "v7_prenet_fft",
      "protected_border": dcel_wall,
      "restored_edges": dcel_wall,
      "se2_fields": se2_compat,
      "stage_telemetry": stage_telemetry,
      "stroke_mode": "v7_dcel",
      "stroke_px_count": int(np.count_nonzero(dcel_wall)),
      "stroke_seg_id": atomic_id,
      "stroke_wall_raw": dcel_wall,
      "ui_excl": ui_v7,
    }

  #Stage 0A: Lightweight pre-shield so OCR glyph extraction never erases thin border corridors
  precomputed = None
  pre_stroke_res = None
  prot_in = None
  cross_wall_in = None
  if pathway in ("both", "stroke") and stroke_cfg["mode"] != "off" and text_cfg["protect_border_corridor"]:
    work_pre, act_pre, ui_pre = hd.apply_ui_masks(src_rgb, alpha_mask, ui_cfg, arg3_scale=scale)
    caches_pre = hc.compute_channel_caches(work_pre, scale, text_cfg["blackhat_ksize"], arg3_use_cuda=use_cuda)
    pre_stroke_res = hle.detect_stroke_ensemble_step1(caches_pre, act_pre, stroke_cfg, arg3_scale=scale, arg4_border_frame=border_frame)
    prot_in = pre_stroke_res["protected_border_mask"]
    #Use strictly long solid/collinear-dash protected borders for Stage 0 OCR crossing detection (never short text fragments!)
    cross_wall_in = pre_stroke_res["protected_border_mask"]
    precomputed = {"active_alpha": act_pre, "caches": caches_pre, "ui_excl": ui_pre, "work_rgb": work_pre}

  #Stage 0B: Shared UI, protected glyph-only OCR, small symbol API, blue rivers & Telea base cleanup
  t_s0 = time.perf_counter()
  s0 = hd.run_stage0_denoise(
    src_rgb, alpha_mask, ocr_boxes_in, cfg,
    arg4_scale=scale, arg5_img_path=img_path, arg6_protected_border=prot_in, arg7_use_cuda=use_cuda, arg8_precomputed=precomputed, arg9_crossing_wall=cross_wall_in,
  )
  dt_s0 = time.perf_counter() - t_s0
  active_alpha = s0["active_alpha"]
  caches = s0["caches"]
  work_rgb = s0["work_rgb"]

  #Pathway 1: Fill & Pattern Segmentation (1..K_fill)
  t_p1 = time.perf_counter()
  if pathway in ("both", "fill"):
    p1 = hem.run_fill_pathway(work_rgb, active_alpha, s0, cfg, arg4_scale=scale, arg5_use_cuda=use_cuda)
  else:
    p1 = {
      "explicit_fill_edges": empty_b,
      "fill_boundaries": empty_b,
      "fill_clean_rgb": s0["denoised_base_rgb"],
      "fill_mode": "off",
      "fill_seg_id": np.zeros((ch, cw), dtype=np.int32),
      "hatch_mask": empty_b,
      "k_fill": 0,
      "merge_count": 0,
      "pattern_areas_matched": [],
      "pattern_id_map": np.zeros((ch, cw), dtype=np.int32),
      "pattern_mode": "off",
      "soft_fill_edges": empty_b,
    }
  dt_p1 = time.perf_counter() - t_p1

  #Pathway 2: Stroke & Patterned Line Extraction, Edge Repair & Enclosure (1..K_stroke)
  t_p2 = time.perf_counter()
  if pathway in ("both", "stroke"):
    fill_anc = p1["fill_boundaries"] if (pathway == "both" and planar_cfg["snap_to_fill_boundaries"]) else None
    p2 = hsp.run_stroke_pathway(
      caches, active_alpha, s0, cfg,
      arg4_scale=scale, arg5_bbox_lonlat=bbox_lonlat, arg6_stroke_res=pre_stroke_res, arg7_fill_boundary_anchors=fill_anc, arg8_border_frame=border_frame, arg9_use_cuda=use_cuda,
    )
  else:
    p2 = {
      "bridge_mask": empty_b,
      "buffer_closure_stats": {"buffer_closure_enabled": False},
      "closed_strokes": empty_b,
      "dotted_stats": [],
      "ensemble_dash_count": 0,
      "k_stroke": 0,
      "protected_border": empty_b,
      "stroke_mode": "off",
      "stroke_px_count": 0,
      "stroke_seg_id": np.zeros((ch, cw), dtype=np.int32),
      "stroke_wall_raw": empty_b,
    }
  dt_p2 = time.perf_counter() - t_p2

  #Stage 3: Harbinger v6.0 3D-SE(2) + Kovesi + OWT-Watershed + Signed GAEC Graph Partitioner (or legacy shatter when explicitly configured)
  t_s3 = time.perf_counter()
  use_legacy_shatter = bool(planar_cfg.get("use_legacy_shatter", False)) or bool(params.get("dotted_closure", {}).get("use_legacy_curve_steering", False))
  if pathway == "fill":
    atomic_id = p1["fill_seg_id"]
    s3_stats = {"k_fill": p1["k_fill"], "k_final": p1["k_fill"], "k_raw_shatter": p1["k_fill"], "k_stroke": 0, "slivers_absorbed": 0}
  elif pathway == "stroke" and use_legacy_shatter:
    atomic_id = p2["stroke_seg_id"]
    s3_stats = {"k_fill": 0, "k_final": p2["k_stroke"], "k_raw_shatter": p2["k_stroke"], "k_stroke": p2["k_stroke"], "slivers_absorbed": 0}
  elif not use_legacy_shatter:
    atomic_id, s3_stats = hgp.partition_via_se2_mutex_gaec(s0, p1, p2, active_alpha, cfg, arg5_use_cuda=use_cuda, arg6_border_frame=border_frame)
    if "verified_ink_wall" in s3_stats and np.any(s3_stats["verified_ink_wall"]):
      p2["stroke_wall_raw"] = s3_stats["verified_ink_wall"] & active_alpha
    if "winning_bridge_mask" in s3_stats:
      p2["bridge_mask"] = s3_stats["winning_bridge_mask"] & active_alpha
      p2["closed_strokes"] = (p2["stroke_wall_raw"] | p2["bridge_mask"]) & active_alpha
    if s3_stats.get("se2_fields") is not None and not bool(params.get("skip_vlm_consolidation", False)):
      atomic_id, vlm_stats = hvc.consolidate_segments_iterative(
        atomic_id,
        src_rgb,
        s3_stats["se2_fields"],
        active_alpha,
        arg4_params=params,
        arg6_out_dir=str(arg8_out_dir or ""),
      )
      s3_stats["k_final"] = int(np.max(atomic_id)) if np.any(atomic_id > 0) else 0
      s3_stats.update(vlm_stats)
  else:
    atomic_id, s3_stats = hem.planar_overlay_shatter(
      p1["fill_seg_id"], p2["stroke_seg_id"], p2["closed_strokes"], active_alpha, p1["fill_clean_rgb"], planar_cfg,
    )
  dt_s3 = time.perf_counter() - t_s3
  print(f"[harbinger] Stage0={dt_s0:.2f}s | P1={dt_p1:.2f}s | P2={dt_p2:.2f}s | S3={dt_s3:.2f}s (K={s3_stats['k_final']})", flush=True)

  active_px = max(1, int(np.count_nonzero(active_alpha)))
  txt_px = int(np.count_nonzero(s0["text_glyph_mask"]))
  restored_edges = (p2["closed_strokes"] | p1["explicit_fill_edges"] | (p1["pattern_id_map"] > 0)) & active_alpha
  layer_masks = {
    "closed_dotted": p2["bridge_mask"],
    "ocr_crossing_boxes": s0.get("ocr_crossing_boxes") if s0.get("ocr_crossing_boxes") is not None else empty_b,
    "pattern_areas": p1["hatch_mask"],
    "rivers": s0["river_mask"],
    "stroke": p2["stroke_wall_raw"],
    "symbol": s0["symbol_mask"],
    "text": s0["text_glyph_mask"],
  }
  stage_telemetry = {
    "active_alpha_px": active_px,
    "bridge_px": int(np.count_nonzero(p2["bridge_mask"])),
    "buffer_closure_stats": p2.get("buffer_closure_stats") or {},
    "corner_closures": int(p2.get("corner_closures", 0)),
    "dotted_stats": p2["dotted_stats"],
    "ensemble_dash_count": p2["ensemble_dash_count"],
    "explicit_fill_edges_px": int(np.count_nonzero(p1["explicit_fill_edges"])),
    "fill_mode": p1["fill_mode"],
    "hard_walls_px": int(np.count_nonzero(p2["closed_strokes"] | p1["explicit_fill_edges"])),
    "k_fill": s3_stats["k_fill"],
    "k_raw_shatter": s3_stats["k_raw_shatter"],
    "k_stroke": s3_stats["k_stroke"],
    "local_livewire_bridges": int(p2.get("local_livewire_bridges", 0)),
    "merge_count": p1["merge_count"],
    "ocr_border_intersections_detected": int(s0.get("ocr_border_intersections_detected", 0)),
    "ocr_box_count": len(s0["ocr_boxes"]),
    "ocr_crossings_bridged": int(s0.get("ocr_crossings_bridged", 0)),
    "ocr_engine": str(s0.get("ocr_engine") or ""),
    "pathway": pathway,
    "pattern_areas_matched": p1["pattern_areas_matched"],
    "pattern_mode": p1["pattern_mode"],
    "protected_border_px": int(np.count_nonzero(p2["protected_border"])),
    "river_px": int(np.count_nonzero(s0["river_mask"])),
    "shatter_slivers_absorbed": s3_stats["slivers_absorbed"],
    "soft_fill_edges_px": int(np.count_nonzero(p1["soft_fill_edges"])),
    "stroke_mode": p2["stroke_mode"],
    "stroke_px_count": p2["stroke_px_count"],
    "symbol_counts": s0["symbol_counts"],
    "symbol_px": int(np.count_nonzero(s0["symbol_mask"])),
    "text_glyph_pct_of_alpha": round(100.0 * float(txt_px) / float(active_px), 2),
    "text_glyph_px": txt_px,
    "typology_key": str(((s3_stats.get("se2_fields") or {}).get("typology_key")) if isinstance(s3_stats, dict) else ""),
    "typology_probs": list(((s3_stats.get("se2_fields") or {}).get("typology_probs")) if isinstance(s3_stats, dict) else []),
    "ui_excl_px": int(np.count_nonzero(s0["ui_excl"])),
    "vlm_merged_count": int(s3_stats.get("vlm_merged_count", 0)),
    "vlm_uncertain_count": int(s3_stats.get("vlm_uncertain_count", 0)),
  }

  #Return statement
  return {
    "active_alpha": active_alpha,
    "atomic_id": atomic_id,
    "bridge_mask": p2["bridge_mask"],
    "closed_strokes": p2["closed_strokes"],
    "denoised_base_rgb": s0["denoised_base_rgb"],
    "denoised_rgb": p1["fill_clean_rgb"],
    "fill_mode": p1["fill_mode"],
    "fill_seg_id": p1["fill_seg_id"],
    "hatch_mask": p1["hatch_mask"],
    "layer_masks": layer_masks,
    "ocr_boxes": s0["ocr_boxes"],
    "pathway": pathway,
    "pattern_areas_matched": p1["pattern_areas_matched"],
    "pattern_mode": p1["pattern_mode"],
    "protected_border": p2["protected_border"],
    "restored_edges": restored_edges,
    "se2_fields": s3_stats.get("se2_fields") if isinstance(s3_stats, dict) else None,
    "stage_telemetry": stage_telemetry,
    "stroke_mode": p2["stroke_mode"],
    "stroke_px_count": p2["stroke_px_count"],
    "stroke_seg_id": p2["stroke_seg_id"],
    "stroke_wall_raw": p2["stroke_wall_raw"],
    "ui_excl": s0["ui_excl"],
  }


def segment_warped_plate(arg0_warped_plate, arg1_warped_meta, arg2_region, arg3_params, arg4_out_dir, arg5_iter_idx=1):
  """Runs Harbinger v2.1 segmentation, outer edge-artefact removal & optional ROI re-shattering on a deprojected plate."""
  #Convert from parameters
  iter_idx = max(1, int(arg5_iter_idx))
  out_dir = str(arg4_out_dir)
  params = dict(arg3_params or {})
  region = str(arg2_region).upper()
  warped_meta_path = str(arg1_warped_meta)
  warped_plate = str(arg0_warped_plate)

  #Declare local instance variables.
  t_start = time.perf_counter()
  use_cuda = bool(torch is not None and torch.cuda.is_available())
  with open(warped_meta_path, "r", encoding="utf-8-sig") as fh:
    wmeta = json.load(fh)
  r0, r1, c0, c1 = [int(v) for v in wmeta["bbox_grid"]]
  bbox_lonlat = wmeta["bbox_lonlat"]
  hr_path = str(wmeta.get("hr_warped_path") or "").strip()
  scale = max(1, int(wmeta.get("hr_scale") or 1))
  img_used = hr_path if (hr_path and os.path.exists(hr_path)) else warped_plate
  hr_rgb_raw = np.array(Image.open(img_used).convert("RGB"), dtype=np.uint8)
  ch, cw = hr_rgb_raw.shape[:2]

  #Function body
  dom_mask = vpu.load_project_macro_domain_mask(SVEA_ROOT, region)
  peer_reg = params.get("allow_peer_domain")
  if peer_reg:
    pm = vpu.load_project_macro_domain_mask(SVEA_ROOT, str(peer_reg).upper())
    if pm is not None:
      dom_mask = pm if dom_mask is None else (dom_mask | pm)
  if not params.get("clip_to_domain_mask", False):
    dom_mask = None

  land_hr = tsc.load_hr_ne_land_mask(SVEA_ROOT, [r0, r1, c0, c1], scale, arg3_domain_mask=dom_mask)
  if land_hr.shape != (ch, cw):
    land_hr = cv2.resize(land_hr.astype(np.uint8), (cw, ch), interpolation=cv2.INTER_NEAREST) > 0

  hr_rgb, active_plate, content_bbox, edge_stripped_px = hd.extract_clean_plate_footprint(hr_rgb_raw, arg1_scale=scale)
  plate_er = cv2.erode(active_plate.astype(np.uint8), np.ones((3, 3), np.uint8)) > 0
  border_frame = active_plate & (~plate_er)
  border_frame[0, :] = True
  border_frame[-1, :] = True
  border_frame[:, 0] = True
  border_frame[:, -1] = True
  alpha_mask = land_hr & active_plate

  os.makedirs(out_dir, exist_ok=True)
  base_res = _run_harbinger_pass(hr_rgb, alpha_mask, None, params, arg4_scale=scale, arg5_img_path=img_used, arg6_bbox_lonlat=bbox_lonlat, arg7_border_frame=border_frame, arg8_out_dir=out_dir)
  base_res["stage_telemetry"]["edge_artefacts_stripped_px"] = int(edge_stripped_px)
  atomic_id = base_res["atomic_id"].copy()
  denoised_rgb = base_res["denoised_rgb"].copy()
  layer_masks = {k: v.copy() for k, v in base_res["layer_masks"].items()}
  ocr_boxes = base_res["ocr_boxes"]
  ui_excl = base_res["ui_excl"]

  palette_info = inspect_plate_palette(hr_rgb, base_res["active_alpha"], arg2_scale=scale)
  with open(os.path.join(out_dir, "palette_swatches.json"), "w", encoding="utf-8") as fh:
    json.dump(palette_info, fh, indent=2)
  with open(os.path.join(out_dir, "labels.json"), "w", encoding="utf-8") as fh:
    json.dump([
      {
        "angle_deg": b.get("angle_deg", 0.0),
        "centre": [int(sum(p[0] for p in b["bbox"]) / 4), int(sum(p[1] for p in b["bbox"]) / 4)],
        "extent": b["bbox"],
        "name": b["text"],
        "probability": b["prob"],
      }
      for b in ocr_boxes
    ], fh, indent=2, ensure_ascii=False)

  #Optional targeted local re-shattering inside specific under-segmented atomic IDs
  for roi in (params.get("roi_reshatter") or []):
    seg_ids = [int(v) for v in (roi.get("segment_ids") or []) if int(v) > 0]
    if not seg_ids:
      continue
    roi_mask = np.isin(atomic_id, seg_ids)
    if not np.any(roi_mask):
      continue
    ys, xs = np.where(roi_mask)
    ya, yb = max(0, int(ys.min()) - 16), min(ch, int(ys.max()) + 17)
    xa, xb = max(0, int(xs.min()) - 16), min(cw, int(xs.max()) + 17)
    sub_ocr = []
    for item in ocr_boxes:
      pts = [[p[0] - xa, p[1] - ya] for p in item["bbox"]]
      if any(0 <= p[0] < (xb - xa) and 0 <= p[1] < (yb - ya) for p in pts):
        sub_ocr.append({"angle_deg": item.get("angle_deg", 0.0), "bbox": pts, "prob": item["prob"], "text": item["text"]})
    sub_params = dict(params)
    sub_params.update({k: v for k, v in roi.items() if k != "segment_ids"})
    sub_params["mask_legends"] = False
    sub_params["ui_masks"] = []
    sub_res = _run_harbinger_pass(hr_rgb[ya:yb, xa:xb], roi_mask[ya:yb, xa:xb], sub_ocr, sub_params, arg4_scale=scale)
    max_cur = int(np.max(atomic_id))
    sub_ids = sub_res["atomic_id"]
    relabeled = np.where(sub_ids > 0, sub_ids + max_cur, 0)
    roi_crop = roi_mask[ya:yb, xa:xb]
    atomic_id[ya:yb, xa:xb][roi_crop] = relabeled[roi_crop]
    denoised_rgb[ya:yb, xa:xb][roi_crop] = sub_res["denoised_rgb"][roi_crop]
    for lk in layer_masks:
      if lk in sub_res["layer_masks"]:
        layer_masks[lk][ya:yb, xa:xb][roi_crop] = sub_res["layer_masks"][lk][roi_crop]

  #Stage 4 re-runs only if ROI re-shattering altered atomic segments
  if (params.get("roi_reshatter") or []) and base_res.get("se2_fields") is not None and not bool(params.get("skip_vlm_consolidation", False)):
    atomic_id, vlm_stats = hvc.consolidate_segments_iterative(
      atomic_id,
      hr_rgb,
      base_res["se2_fields"],
      base_res["active_alpha"],
      arg4_params=params,
      arg6_out_dir=out_dir,
    )
    base_res["stage_telemetry"].update(vlm_stats)

  #Compact renumbering 1..K
  final_id = np.zeros_like(atomic_id)
  for new_i, old_i in enumerate([int(v) for v in np.unique(atomic_id) if v > 0], start=1):
    final_id[atomic_id == old_i] = new_i

  npy_path = os.path.join(out_dir, "atomic_id_hr.npy")
  png_path = os.path.join(out_dir, "atomic_id_hr.png")
  fill_npy_path = os.path.join(out_dir, "fill_seg_id_hr.npy")
  stroke_npy_path = os.path.join(out_dir, "stroke_seg_id_hr.npy")
  np.save(npy_path, final_id)
  np.save(fill_npy_path, base_res["fill_seg_id"])
  np.save(stroke_npy_path, base_res["stroke_seg_id"])
  encode_id_png(final_id, png_path)

  partial_cfg = hc.parse_vlm_segmentation_config(params)["dotted"]
  t_pc = time.perf_counter()
  partial_closures = hcs.detect_partial_closures(
    base_res["stroke_wall_raw"],
    base_res["closed_strokes"],
    base_res["active_alpha"],
    arg3_border_frame=border_frame,
    arg4_atomic_id=final_id,
    arg5_min_branch_px=int(partial_cfg.get("partial_closure_min_branch_px", 14)),
  )
  dt_pc = time.perf_counter() - t_pc
  partial_path = os.path.join(out_dir, "partial_closure_report.json")
  with open(partial_path, "w", encoding="utf-8") as fh:
    json.dump(partial_closures, fh, indent=2)
  base_res["stage_telemetry"]["open_endpoint_count"] = int(partial_closures["open_endpoint_count"])
  base_res["stage_telemetry"]["unresolved_open_endpoints_in_adm"] = int(partial_closures["unresolved_open_endpoints_in_adm"])

  catalog = build_atomic_catalog(final_id, hr_rgb, ocr_boxes, bbox_lonlat)
  qa_metrics = compute_structural_qa_metrics(final_id, catalog, layer_masks, partial_closures, base_res["stage_telemetry"])
  base_res["stage_telemetry"].update(qa_metrics)
  cat_path = os.path.join(out_dir, "atomic_catalog.json")
  with open(cat_path, "w", encoding="utf-8") as fh:
    json.dump({"bbox_lonlat": bbox_lonlat, "content_bbox_px": content_bbox, "hr_scale": scale, "hr_shape": [ch, cw], "segment_count": len(catalog), "segments": catalog}, fh, indent=2)
  with open(os.path.join(out_dir, "harbinger_params_used.json"), "w", encoding="utf-8") as fh:
    json.dump(params, fh, indent=2)
  with open(os.path.join(out_dir, "stage_telemetry.json"), "w", encoding="utf-8") as fh:
    json.dump(base_res["stage_telemetry"], fh, indent=2)

  t_ren = time.perf_counter()
  if base_res.get("se2_fields") is not None:
    from harbinger_diagnostics import render_raw_vs_pred_vlm_audit, render_zoomed_audit_crops
    render_raw_vs_pred_vlm_audit(
      hr_rgb, final_id, base_res["se2_fields"],
      os.path.join(out_dir, "raw_vs_pred_vlm_audit.png"),
      arg4_title=os.path.basename(out_dir),
    )
    render_zoomed_audit_crops(hr_rgb, final_id, os.path.join(out_dir, "zoom_crops"), arg4_crop_sz=448)
  diag_path = render_diagnostics_4panel(
    hr_rgb, layer_masks, denoised_rgb, final_id, bbox_lonlat,
    os.path.join(out_dir, f"iter_{iter_idx}_diagnostics.png"),
    arg6_ui_excl=ui_excl,
    arg7_content_bbox=content_bbox,
    arg8_fill_seg_id=base_res["fill_seg_id"],
    arg9_stroke_seg_id=base_res["stroke_seg_id"],
    arg10_denoised_base_rgb=base_res["denoised_base_rgb"],
    arg11_partial_closures=partial_closures,
  )
  ov_path, tile_paths = render_numbered_segments(
    hr_rgb, final_id, catalog, bbox_lonlat,
    os.path.join(out_dir, f"iter_{iter_idx}_numbered_overview.png"),
    os.path.join(out_dir, f"iter_{iter_idx}_numbered_tiles"),
    arg6_content_bbox=content_bbox,
    arg7_partial_closures=partial_closures,
  )
  strips_path = render_anti_hallucination_strips(
    hr_rgb, final_id, layer_masks, partial_closures, qa_metrics,
    os.path.join(out_dir, f"iter_{iter_idx}_anomaly_strips.png"),
    arg6_bbox_lonlat=bbox_lonlat,
  )
  dt_ren = time.perf_counter() - t_ren
  print(f"[harbinger] Partial={dt_pc:.2f}s (open={partial_closures['open_endpoint_count']}, adm={partial_closures['unresolved_open_endpoints_in_adm']}) | Render={dt_ren:.2f}s | Total={time.perf_counter() - t_start:.2f}s", flush=True)

  #Return statement
  return {
    "anomaly_strips_png": strips_path,
    "atomic_catalog": os.path.abspath(cat_path),
    **qa_metrics,
    "atomic_id_npy": os.path.abspath(npy_path),
    "atomic_id_png": os.path.abspath(png_path),
    "bridge_px_count": int(base_res["stage_telemetry"]["bridge_px"]),
    "content_bbox_px": content_bbox,
    "corner_closures": int(base_res["stage_telemetry"]["corner_closures"]),
    "device": "cuda" if use_cuda else "cpu",
    "diagnostics_png": diag_path,
    "edge_artefacts_stripped_px": int(edge_stripped_px),
    "elapsed_sec": round(float(time.perf_counter() - t_start), 3),
    "fill_mode": base_res["fill_mode"],
    "fill_seg_id_npy": os.path.abspath(fill_npy_path),
    "hatch_px_count": int(np.count_nonzero(layer_masks["pattern_areas"])),
    "hr_scale": scale,
    "hr_shape": [ch, cw],
    "k_fill": int(base_res["stage_telemetry"]["k_fill"]),
    "k_stroke": int(base_res["stage_telemetry"]["k_stroke"]),
    "local_livewire_bridges": int(base_res["stage_telemetry"]["local_livewire_bridges"]),
    "numbered_overview_png": ov_path,
    "numbered_tiles": tile_paths,
    "ocr_border_intersections_detected": int(base_res["stage_telemetry"]["ocr_border_intersections_detected"]),
    "ocr_crossings_bridged": int(base_res["stage_telemetry"]["ocr_crossings_bridged"]),
    "ok": len(catalog) > 0,
    "open_endpoint_count": int(partial_closures["open_endpoint_count"]),
    "palette_swatches": os.path.abspath(os.path.join(out_dir, "palette_swatches.json")),
    "partial_closure_report_json": os.path.abspath(partial_path),
    "pathway": base_res["pathway"],
    "pattern_areas_matched": base_res["pattern_areas_matched"],
    "pattern_mode": base_res["pattern_mode"],
    "segment_count": len(catalog),
    "shatter_slivers_absorbed": int(base_res["stage_telemetry"]["shatter_slivers_absorbed"]),
    "stage_telemetry_json": os.path.abspath(os.path.join(out_dir, "stage_telemetry.json")),
    "stroke_mode": base_res["stroke_mode"],
    "stroke_px_count": int(base_res["stroke_px_count"]),
    "stroke_seg_id_npy": os.path.abspath(stroke_npy_path),
    "text_glyph_pct_of_alpha": base_res["stage_telemetry"]["text_glyph_pct_of_alpha"],
    "unresolved_open_endpoints_in_adm": int(partial_closures["unresolved_open_endpoints_in_adm"]),
  }


def main():
  """CLI entrypoint running Harbinger v2.1 for iterative VLM parameter tuning."""
  vge.assert_standardised_runtime()
  gco.apply_workstation_compute_profile(12)
  parser = argparse.ArgumentParser(description="Run Harbinger v2.1 5-step VLM-steerable segmentation on a deprojected plate.")
  parser.add_argument("--warped-plate", required=True)
  parser.add_argument("--warped-meta", required=True)
  parser.add_argument("--region", required=True)
  parser.add_argument("--params", default="", help="Optional harbinger_params.json/json5 path.")
  parser.add_argument("--out-dir", required=True)
  parser.add_argument("--iter", type=int, default=1)
  parser.add_argument("--pathway", choices=["both", "fill", "stroke"], default=None, help="Run both pathways + planar shattering, or isolate fill/stroke pathway.")
  parser.add_argument("--inspect-palette", action="store_true", help="Inspect dominant fill and thin stroke swatches without segmenting.")
  args = parser.parse_args()

  params = hc.load_json_or_json5(args.params) if (args.params and os.path.exists(args.params)) else {}
  if args.pathway is not None:
    params["pathway"] = str(args.pathway)
  if args.inspect_palette:
    with open(args.warped_meta, "r", encoding="utf-8-sig") as fh:
      wmeta = json.load(fh)
    r0, r1, c0, c1 = [int(v) for v in wmeta["bbox_grid"]]
    scale = max(1, int(wmeta.get("hr_scale") or 1))
    hr_path = str(wmeta.get("hr_warped_path") or "").strip()
    img_used = hr_path if (hr_path and os.path.exists(hr_path)) else args.warped_plate
    hr_rgb_raw = np.array(Image.open(img_used).convert("RGB"), dtype=np.uint8)
    ch, cw = hr_rgb_raw.shape[:2]
    dom_mask = vpu.load_project_macro_domain_mask(SVEA_ROOT, str(args.region).upper()) if params.get("clip_to_domain_mask", False) else None
    land_hr = tsc.load_hr_ne_land_mask(SVEA_ROOT, [r0, r1, c0, c1], scale, arg3_domain_mask=dom_mask)
    if land_hr.shape != (ch, cw):
      land_hr = cv2.resize(land_hr.astype(np.uint8), (cw, ch), interpolation=cv2.INTER_NEAREST) > 0
    hr_rgb, active_plate, _, _ = hd.extract_clean_plate_footprint(hr_rgb_raw, arg1_scale=scale)
    ui_cfg = hc.parse_vlm_segmentation_config(params)["ui"]
    _, act, _ = hd.apply_ui_masks(hr_rgb, land_hr & active_plate, ui_cfg, arg3_scale=scale)
    pal = inspect_plate_palette(hr_rgb, act, arg2_scale=scale)
    os.makedirs(args.out_dir, exist_ok=True)
    with open(os.path.join(args.out_dir, "palette_swatches.json"), "w", encoding="utf-8") as fh:
      json.dump(pal, fh, indent=2)
    print(json.dumps(pal))
    return

  res = segment_warped_plate(args.warped_plate, args.warped_meta, args.region, params, args.out_dir, arg5_iter_idx=args.iter)
  print(json.dumps(res))
  if not res.get("ok"):
    sys.exit(2)


if __name__ == "__main__":
  main()
