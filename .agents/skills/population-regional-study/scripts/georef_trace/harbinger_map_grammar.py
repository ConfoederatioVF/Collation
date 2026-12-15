"""Harbinger.Segmentation v7.0 Stage 1 Formal Grammar of Maps (`gom_plate_v1_1`) Recursive Layout & Legend AST Parser."""

import json
import os
import sys

import cv2
import numpy as np

TRACE_DIR = os.path.dirname(os.path.abspath(__file__))
SKILL_DIR = os.path.dirname(os.path.dirname(TRACE_DIR))
if TRACE_DIR not in sys.path:
  sys.path.insert(0, TRACE_DIR)

import harbinger_config as hc  # noqa: E402

GOM_SCHEMA_PATH = os.path.join(SKILL_DIR, "config", "gom_plate_v1_1.json5")


def load_gom_schema():
  """Loads the canonical `gom_plate_v1_1.json5` Grammar of Maps configuration."""
  if os.path.isfile(GOM_SCHEMA_PATH):
    #Return statement
    return hc.load_json_or_json5(GOM_SCHEMA_PATH)
  #Return statement
  return {"schema_version": "gom_plate_v1.1", "typology_hierarchy": {"branches": []}}


def get_typology_default_theta(arg0_typology_id):
  """Returns the ontology-conditioned initial external steering vector `theta_0` for typology ID `0..5`."""
  schema = load_gom_schema()
  branches = list((schema.get("typology_hierarchy") or {}).get("branches") or [])
  tid = int(arg0_typology_id)
  for br in branches:
    if int(br.get("id", -1)) == tid:
      #Return statement
      return dict(br.get("default_theta") or {})
  #Return statement
  return {
    "prenet_notch_gain": 0.75,
    "wall_thr": 0.45,
    "afm_steps": 2,
    "cls_step_weight": 0.55,
    "dissolve_wall_thr": 0.40,
    "min_face_area_px": 140,
    "dcel_simplify_eps": 0.80,
    "ocr_exclusion_dilate": 1,
  }


def _detect_framed_inset_panels(arg0_rgb, arg1_active_alpha):
  """Detects neatline-framed sub-panels (insets, legends, cartouches) strictly as read-only panel metadata."""
  ch, cw = arg0_rgb.shape[:2]
  canvas_a = float(max(1, ch * cw))
  gray = cv2.cvtColor(arg0_rgb, cv2.COLOR_RGB2GRAY)
  #Detect crisp long dark/neutral neatline borders enclosing rectangular inset or legend frames
  edges = cv2.Canny(gray, 50, 140)
  cnts, _ = cv2.findContours(edges, cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_SIMPLE)
  sub_panels = []
  for c in cnts:
    area = float(cv2.contourArea(c))
    if area < 0.015 * canvas_a or area > 0.35 * canvas_a:
      continue
    peri = float(cv2.arcLength(c, True))
    approx = cv2.approxPolyDP(c, 0.02 * peri, True)
    if len(approx) != 4:
      continue
    x, y, w, h = cv2.boundingRect(approx)
    fill_r = area / max(1.0, float(w * h))
    if fill_r < 0.86 or min(w, h) < 48:
      continue
    #Distinguish inset_map (high colour/edge complexity) vs legend/title_cartouche (uniform paper + text rows)
    patch = arg0_rgb[y:y + h, x:x + w]
    lab_p = cv2.cvtColor(patch, cv2.COLOR_RGB2LAB).astype(np.float32)
    chroma_std = float(np.std(lab_p[:, :, 1]) + np.std(lab_p[:, :, 2]))
    role = "inset_map" if chroma_std >= 9.5 else "legend"
    ring = [
      [round(float(x) / cw, 4), round(float(y) / ch, 4)],
      [round(float(x + w) / cw, 4), round(float(y) / ch, 4)],
      [round(float(x + w) / cw, 4), round(float(y + h) / ch, 4)],
      [round(float(x) / cw, 4), round(float(y + h) / ch, 4)],
    ]
    sub_panels.append({
      "panel_id": f"{role}_{len(sub_panels) + 1}",
      "role": role,
      "polygon_norm": ring,
      "area_frac": round(area / canvas_a, 4),
      "chroma_std": round(chroma_std, 2),
    })
  #Return statement
  return sub_panels


def _extract_dominant_swatches(arg0_rgb, arg1_mask, arg2_k=8):
  """Extracts dominant Lab/RGB fill palette swatches for legend-to-ontology conditioning."""
  pts = arg0_rgb[arg1_mask > 0]
  if len(pts) < 64:
    #Return statement
    return []
  step = max(1, len(pts) // 4096)
  sub = pts[::step].astype(np.float32)
  k = min(int(arg2_k), max(2, len(sub) // 64))
  crit = (cv2.TERM_CRITERIA_EPS + cv2.TERM_CRITERIA_MAX_ITER, 15, 1.0)
  _, lbl, ctrs = cv2.kmeans(sub, k, None, crit, 2, cv2.KMEANS_PP_CENTERS)
  counts = np.bincount(lbl.ravel(), minlength=k)
  tot = float(max(1, len(lbl)))
  swatches = []
  for idx_c in np.argsort(-counts):
    rgb_c = [int(np.clip(round(float(v)), 0, 255)) for v in ctrs[idx_c]]
    swatches.append({"rgb": rgb_c, "area_frac": round(float(counts[idx_c]) / tot, 4)})
  #Return statement
  return swatches


def parse_plate_grammar_ast(arg0_rgb, arg1_active_alpha=None, arg2_modality="born_digital", arg3_typology_id=0, arg4_typology_probs=None):
  """Constructs a validated `gom_plate_v1.1` recursive Grammar of Maps AST for an arbitrary map plate."""
  rgb = np.asarray(arg0_rgb, dtype=np.uint8)
  ch, cw = rgb.shape[:2]
  active = (np.ones((ch, cw), dtype=bool) if arg1_active_alpha is None else (np.asarray(arg1_active_alpha) > 0))
  schema = load_gom_schema()
  branches = list((schema.get("typology_hierarchy") or {}).get("branches") or [])
  tid = int(max(0, min(5, int(arg3_typology_id))))
  tkey = branches[tid]["key"] if tid < len(branches) else f"T{tid}"

  sub_panels = _detect_framed_inset_panels(rgb, active)
  swatches = _extract_dominant_swatches(rgb, active, arg2_k=8)
  main_panel = {
    "panel_id": "main_map_0",
    "role": "main_map",
    "polygon_norm": [[0.0, 0.0], [1.0, 0.0], [1.0, 1.0], [0.0, 1.0]],
    "typology_id": tid,
    "typology_key": tkey,
    "typology_probs": [round(float(v), 4) for v in (arg4_typology_probs or [])],
    "legend_swatches": swatches,
    "initial_theta": get_typology_default_theta(tid),
  }

  ast = {
    "schema_version": "gom_plate_v1.1",
    "image_shape": [int(ch), int(cw)],
    "capture_modality": str(arg2_modality),
    "panels": [main_panel] + sub_panels,
    "inset_count": sum(1 for p in sub_panels if p["role"] == "inset_map"),
    "legend_count": sum(1 for p in sub_panels if p["role"] == "legend"),
  }
  #Return statement
  return ast
