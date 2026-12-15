"""Harbinger.Segmentation v7.0 Stage 5: External Iterative VLM + Optuna TPE Dual-Path Forward-Renderer Steering & Gazetteer Post-Processing."""

import json
import os
import sys
import time

import cv2
import numpy as np
import optuna
import torch

optuna.logging.set_verbosity(optuna.logging.WARNING)

TRACE_DIR = os.path.dirname(os.path.abspath(__file__))
SKILL_DIR = os.path.dirname(os.path.dirname(TRACE_DIR))
if TRACE_DIR not in sys.path:
  sys.path.insert(0, TRACE_DIR)

import harbinger_dcel_compiler as hdc  # noqa: E402
import harbinger_map_grammar as hmg  # noqa: E402
import harbinger_ugsr_toponet as hut  # noqa: E402

WEIGHTS_PATH = os.path.join(SKILL_DIR, "weights", "harbinger_v7_ugsr_toponet.pt")

_V7_MODEL_CACHE = {}


def load_v7_model(arg0_weights_path=WEIGHTS_PATH, arg1_dev=None):
  """Lazily loads frozen UGSRTopoNetV7 weights onto CUDA for fast multi-plate inference."""
  wp = str(arg0_weights_path or WEIGHTS_PATH)
  if wp in _V7_MODEL_CACHE:
    #Return statement
    return _V7_MODEL_CACHE[wp]
  if not os.path.isfile(wp):
    #Return statement
    return None
  dev = torch.device(arg1_dev or ("cuda" if torch.cuda.is_available() else "cpu"))
  ck = torch.load(wp, map_location=dev, weights_only=False)
  n_exp = int(ck.get("n_experts", 6))
  mdl = hut.UGSRTopoNetV7(arg0_n_experts=n_exp, arg1_pretrained_backbone=False).to(dev)
  mdl.load_state_dict(ck["model_state"], strict=False)
  mdl.eval()
  _V7_MODEL_CACHE[wp] = mdl
  #Return statement
  return mdl


def forward_render_and_score_blind(arg0_rgb, arg1_fields, arg2_dcel):
  """Dual-Path Forward Renderer (`R_forward`) + Zero-GT Unsupervised Visual-Diff & Topology Oracle for external steering."""
  atomic = arg2_dcel["atomic_id"]
  land = arg2_dcel["land_mask"]
  seam = arg2_dcel["dcel_seam"]
  k_f = int(arg2_dcel["k_final"])
  if k_f <= 0 or not np.any(land):
    #Return statement
    return -999.0, {"ok": False}

  p_edge = np.maximum(arg1_fields["p_edge"], arg1_fields["p_int_edge"])
  z1_ok = np.transpose(arg1_fields["z1_oklab"], (1, 2, 0))
  p_z3 = arg1_fields["p_z3"]

  #1. Boundary Precision & Recall relative to predicted high-confidence intended edges (outside Z-3 occluders!)
  seam_d3 = cv2.dilate(seam.astype(np.uint8), np.ones((3, 3), np.uint8)) > 0
  p_hi = (p_edge >= 0.55) & land
  b_prec = float(np.mean(p_edge[seam & land])) if np.any(seam & land) else 0.0
  b_rec = float(np.mean(seam_d3[p_hi])) if np.any(p_hi) else 0.5

  #2. Dual-Path Forward Reconstruction (`R_forward`): project per-face median amodal Oklab fill back onto non-Z3 land pixels!
  #Measures how cleanly the predicted DCEL partition explains the plate's true base materials without under-merging or over-splitting!
  rec_ok = np.zeros_like(z1_ok)
  valid_m = land & (p_z3 < 0.45) & (~seam_d3)
  for fid in range(1, k_f + 1):
    fm = atomic == fid
    if np.any(fm):
      rec_ok[fm] = np.median(z1_ok[fm], axis=0)
  if np.any(valid_m):
    l1_rec = float(np.mean(np.abs(rec_ok[valid_m] - z1_ok[valid_m])))
  else:
    l1_rec = 0.25

  #3. MDL Parsimony penalty against extreme over-fragmentation (tiny noisy polygons) or degenerate collapse (`K < 2`)
  areas = np.bincount(atomic.ravel())[1:]
  tiny_frac = float(np.mean(areas < 220)) if len(areas) > 0 else 1.0
  mdl_pen = 0.0003 * float(k_f) + 0.35 * tiny_frac + (0.60 if k_f < 2 else 0.0)

  #4. Combined blind oracle objective (higher = cleaner alignment + faithful amodal material reconstruction + parsimonious DCEL)
  score = 1.65 * b_prec + 1.85 * b_rec - 4.20 * l1_rec - mdl_pen
  diag = {
    "b_prec": round(b_prec, 4),
    "b_rec": round(b_rec, 4),
    "k_final": k_f,
    "l1_rec": round(l1_rec, 4),
    "score": round(score, 4),
    "tiny_frac": round(tiny_frac, 4),
  }
  #Return statement
  return float(score), diag


def steer_plate_externally(arg0_model, arg1_rgb, arg2_active_alpha=None, arg3_ocr_boxes=None, arg4_trials=12, arg5_tta=True, arg6_theta_override=None):
  """Runs Stage 1 Grammar AST -> Stage 3 Tiled GPU Inference -> Stage 5 External Optuna TPE Steering with Monotonic Rollback Guard."""
  t0 = time.perf_counter()
  rgb = np.asarray(arg1_rgb, dtype=np.uint8)
  active = (np.ones(rgb.shape[:2], dtype=bool) if arg2_active_alpha is None else (np.asarray(arg2_active_alpha) > 0))

  #Initial fast forward pass to infer capture modality, typology, and Stage 1 Grammar of Maps AST
  fields = hdc.infer_plate_tiled_gpu(arg0_model, rgb, arg2_tile_sz=512, arg3_stride=320, arg4_notch_gain=1.0, arg5_tta=bool(arg5_tta))
  mod_names = ("born_digital", "antique_atlas_scan", "physical_photograph")
  mod_str = mod_names[min(2, int(fields["modality_id"]))]
  gom_ast = hmg.parse_plate_grammar_ast(
    rgb, active, arg2_modality=mod_str, arg3_typology_id=fields["typology_id"], arg4_typology_probs=fields["typology_probs"],
  )
  init_theta = dict(gom_ast["panels"][0]["initial_theta"])
  if arg6_theta_override:
    init_theta.update(arg6_theta_override)

  #Evaluate baseline ontology-conditioned theta_0 first (monotonic rollback anchor!)
  best_dcel = hdc.compile_planar_dcel(fields, arg1_active_alpha=active, arg2_theta=init_theta, arg3_ocr_boxes=arg3_ocr_boxes)
  best_score, best_diag = forward_render_and_score_blind(rgb, fields, best_dcel)
  best_theta = dict(init_theta)

  #External Optuna TPE hyperparameter refinement over DCEL compiler vector (frozen model weights!)
  n_tr = max(0, int(arg4_trials))
  if n_tr > 0:
    schema = hmg.load_gom_schema()
    bnds = dict(schema.get("external_steering_bounds") or {})
    study = optuna.create_study(direction="maximize", sampler=optuna.samplers.TPESampler(seed=1509))

    def _obj(trial):
      cand = dict(init_theta)
      cand["wall_thr"] = trial.suggest_float("wall_thr", float(bnds.get("wall_thr", [0.30, 0.64])[0]), float(bnds.get("wall_thr", [0.30, 0.64])[1]))
      cand["afm_steps"] = trial.suggest_int("afm_steps", 1, 3)
      cand["cls_step_weight"] = trial.suggest_float("cls_step_weight", float(bnds.get("cls_step_weight", [0.20, 0.85])[0]), float(bnds.get("cls_step_weight", [0.20, 0.85])[1]))
      cand["dissolve_wall_thr"] = trial.suggest_float("dissolve_wall_thr", float(bnds.get("dissolve_wall_thr", [0.22, 0.58])[0]), float(bnds.get("dissolve_wall_thr", [0.22, 0.58])[1]))
      cand["ok_merge_tol"] = trial.suggest_float("ok_merge_tol", 0.025, 0.075)
      cand["min_face_area_px"] = trial.suggest_int("min_face_area_px", 80, 260)
      dc = hdc.compile_planar_dcel(fields, arg1_active_alpha=active, arg2_theta=cand, arg3_ocr_boxes=arg3_ocr_boxes)
      sc, _ = forward_render_and_score_blind(rgb, fields, dc)
      return sc

    study.optimize(_obj, n_trials=n_tr)
    if study.best_trial is not None and float(study.best_value) > best_score:
      win_theta = dict(init_theta)
      win_theta.update(study.best_params)
      win_dcel = hdc.compile_planar_dcel(fields, arg1_active_alpha=active, arg2_theta=win_theta, arg3_ocr_boxes=arg3_ocr_boxes)
      win_sc, win_diag = forward_render_and_score_blind(rgb, fields, win_dcel)
      #Monotonic rollback guard: accept ONLY if strictly better & watertight!
      if win_dcel["watertight"] and win_sc >= best_score:
        best_theta, best_dcel, best_score, best_diag = win_theta, win_dcel, win_sc, win_diag

  #Return statement
  return {
    "atomic_id": best_dcel["atomic_id"],
    "dcel": best_dcel,
    "elapsed_sec": round(time.perf_counter() - t0, 2),
    "fields": fields,
    "gom_ast": gom_ast,
    "oracle_diag": best_diag,
    "theta_used": best_theta,
  }
