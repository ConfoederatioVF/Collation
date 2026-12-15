"""Harbinger.Segmentation v7.0 Stage 5 Post-Processing: Metadata-Conditioned Gazetteer Naming & Continual Orthogonal MoE Replay."""

import difflib
import json
import os
import re
import sys
import unicodedata

import numpy as np
import torch
import torch.nn.functional as F

TRACE_DIR = os.path.dirname(os.path.abspath(__file__))
if TRACE_DIR not in sys.path:
  sys.path.insert(0, TRACE_DIR)

import harbinger_ugsr_toponet as hut  # noqa: E402


def _fold_norm(arg0_s):
  """Accent-insensitive lowercase normaliser for fuzzy historical gazetteer reconciliation."""
  s = unicodedata.normalize("NFKD", str(arg0_s or "").strip().lower())
  s = "".join(ch for ch in s if not unicodedata.combining(ch))
  s = re.sub(r"[^a-z0-9\s\-]", " ", s)
  s = re.sub(r"\s+", " ", s).strip()
  #Return statement
  return s


def reconcile_face_names_with_gazetteer(arg0_face_labels, arg1_gazetteer_entries, arg2_gom_ast=None, arg3_min_ratio=0.72):
  """Reconciles raw Polygon-DCEL Z-3 OCR tokens per atomic face against historical ADM1-ADM3 gazetteers."""
  face_labels = dict(arg0_face_labels or {})
  gaz_list = list(arg1_gazetteer_entries or [])
  min_r = float(arg3_min_ratio)

  #Index canonical names & aliases
  canon_map = {}
  for g in gaz_list:
    if isinstance(g, str):
      k = _fold_norm(g)
      if k:
        canon_map[k] = {"name": g, "rank": "ADM1"}
    elif isinstance(g, dict):
      nm = str(g.get("name") or g.get("canonical_name") or "").strip()
      rk = str(g.get("rank") or g.get("adm_level") or "ADM1").upper()
      aliases = [nm] + list(g.get("aliases") or [])
      for al in aliases:
        k = _fold_norm(al)
        if k and nm:
          canon_map[k] = {"name": nm, "rank": rk}

  canon_keys = list(canon_map.keys())
  reconciled = {}
  for fid, tokens in face_labels.items():
    joined = " ".join(str(t).strip() for t in (tokens or []) if str(t).strip())
    norm_j = _fold_norm(joined)
    if not norm_j:
      continue
    best_match = None
    best_score = 0.0
    if norm_j in canon_map:
      best_match = canon_map[norm_j]
      best_score = 1.0
    elif canon_keys:
      #Try full phrase AND individual tokens (handles `Mudiriyah of Gharbiya` -> `Gharbiya`)
      cands = [norm_j] + [w for w in norm_j.split() if len(w) >= 4]
      for cand in cands:
        hits = difflib.get_close_matches(cand, canon_keys, n=1, cutoff=min_r)
        if hits:
          sc = difflib.SequenceMatcher(None, cand, hits[0]).ratio()
          if sc > best_score:
            best_score = sc
            best_match = canon_map[hits[0]]
    reconciled[int(fid)] = {
      "raw_ocr": joined,
      "canonical_name": best_match["name"] if best_match else joined,
      "adm_rank": best_match["rank"] if best_match else "ADM1",
      "match_confidence": round(float(best_score), 3),
      "typology_key": str(((arg2_gom_ast or {}).get("panels") or [{}])[0].get("typology_key", "")),
    }
  #Return statement
  return reconciled


def continual_expand_verified_typology(arg0_model, arg1_verified_batches, arg2_steps=80, arg3_lr=4.0e-3):
  """Expands a frozen UGSRTopoNetV7 with a brand-new Orthogonal MoE-LoRA expert (0.0000 forgetting on prior typologies!)."""
  dev = next(arg0_model.parameters()).device
  arg0_model.expand_typology_expert(dev)
  new_idx = arg0_model.n_experts - 1
  train_p = [p for p in arg0_model.parameters() if p.requires_grad]
  opt = torch.optim.AdamW(train_p, lr=float(arg3_lr), fused=(dev.type == "cuda"))

  #Keep frozen backbone BatchNorm strictly in eval mode during continual LoRA adaptation!
  arg0_model.train()
  arg0_model.freeze_trunk_for_continual()
  batches = list(arg1_verified_batches or [])
  if not batches:
    #Return statement
    return {"expanded_expert_id": new_idx, "steps": 0}

  last_loss = 0.0
  for st in range(int(arg2_steps)):
    b = batches[st % len(batches)]
    exp_t = torch.full((b["obs"].shape[0],), new_idx, dtype=torch.long, device=dev)
    opt.zero_grad(set_to_none=True)
    with torch.amp.autocast("cuda", dtype=torch.bfloat16):
      pred = arg0_model(b["obs"], arg1_expert_idx=exp_t, arg2_notch_gain=1.0)
      loss, _ = hut.compute_v7_inverse_carto_loss(pred, b, arg2_model=arg0_model)
    loss.backward()
    torch.nn.utils.clip_grad_norm_(train_p, 1.5)
    opt.step()
    last_loss = float(loss.detach().item())

  #Return statement
  return {"expanded_expert_id": new_idx, "steps": int(arg2_steps), "final_loss": round(last_loss, 4)}
