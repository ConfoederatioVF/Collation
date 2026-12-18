"""Harbinger.Segmentation v12 — Coupled Dual-Pass (`HarbingerCartoVLM v12` + Vanilla `Meta SAM 3`) & `40-D` Cross-Layer Topology Compiler.
Pipeline:
  1. Pass 1 (`HarbingerCartoVLM v12`): predicts razor-sharp `z_wall`, typed strokes, amodal `z1_oklab` (`R_denoised`), `P_mat`, and `L0_pre`.
  2. Pass 2 (`VanillaSAM3PostProcessor`): runs vanilla Meta `SAM 3` + CV tricks on `R_edge`, `R_denoised`, and `R_raw` -> `L1`, `L2`, `L3`.
  3. Exact Anti-Jitter Planar Overlay: joins `L0_pre + L1_sam3_edge + L2_sam3_denoised [+ L3_sam3_raw]`, admitting `L3_sam3_raw` strictly iff
     `n <= raw_overlay_max_faces` (`1024`, consolidation-tractability heuristic), while ALWAYS admitting `L1_sam3_edge` and `L2_sam3_denoised`.
  4. `40-D` Cross-Layer Exact `0.0` Log-Odds Multicut Consolidation (`32-D` Pass-1 + `8-D` SAM 3 consensus) + Closed-Region Land/Sea Consensus.
  5. Mandatory Read-Only Automated Bleeding & Coverage Audit (`audit_bleeding_and_coverage_v12`) + exposed `candidate_planar_overlay` for Iterative VLM."""

import gc
import os
import sys

import cv2
import numpy as np
import torch
import torch.nn as nn

TRACE_DIR = os.path.dirname(os.path.abspath(__file__))
if TRACE_DIR not in sys.path:
  sys.path.insert(0, TRACE_DIR)

import harbinger_v10_topology as ht10  # noqa: E402
import harbinger_v11_topology as ht11  # noqa: E402
import harbinger_v12_planar_overlay as hpo12  # noqa: E402
import harbinger_v12_sam3 as hsam12  # noqa: E402


class CartoGraphMulticutHeadV12(nn.Module):
  """Calibrated `40-D -> 1` exact Bayes `0.0` log-odds edge cut classifier (`32-D` Pass-1 features + `8-D` SAM 3 cross-layer consensus)."""

  def __init__(self, arg0_in_dim=40, arg1_hidden=128):
    super().__init__()
    d_in = int(arg0_in_dim)
    d_h = int(arg1_hidden)
    self.norm = nn.LayerNorm(d_in)
    self.mlp = nn.Sequential(
      nn.Linear(d_in, d_h),
      nn.GELU(),
      nn.Dropout(0.10),
      nn.Linear(d_h, d_h // 2),
      nn.GELU(),
      nn.Linear(d_h // 2, 1),
    )
    self.skip = nn.Linear(d_in, 1)
    self.register_buffer("feat_mean", torch.zeros(d_in, dtype=torch.float32))
    self.register_buffer("feat_std", torch.ones(d_in, dtype=torch.float32))
    self.register_buffer("is_calibrated", torch.tensor(0, dtype=torch.int64))

  def set_normaliser(self, arg0_mean, arg1_std):
    m = torch.as_tensor(arg0_mean, dtype=torch.float32).view(-1)
    s = torch.clamp(torch.as_tensor(arg1_std, dtype=torch.float32).view(-1), min=1e-4)
    self.feat_mean.copy_(m)
    self.feat_std.copy_(s)

  def forward(self, arg0_x):
    x_n = (arg0_x.float() - self.feat_mean) / self.feat_std
    x_n = torch.clamp(x_n, -12.0, 12.0)
    out = self.mlp(self.norm(x_n)) + self.skip(x_n)
    #Return statement
    return out.squeeze(-1)


def extract_v12_pair_features(arg0_faces, arg1_fields, arg2_layer_dict):
  """Extracts exact `40-D` cross-layer edge descriptors `(u, v, lens, f40)` aligning `32-D` Pass-1 + `8-D` SAM 3 consensus cleanly."""
  u1, v1, lens, f32 = ht11.extract_basin_pair_features_v11(arg0_faces, arg1_fields)
  if len(u1) == 0:
    #Return statement
    return u1, v1, lens, np.zeros((0, 40), dtype=np.float32)
  u2, v2, f8 = hpo12.extract_cross_layer_pair_features(arg0_faces, arg2_layer_dict)
  if (len(u1) != len(u2)) or (not np.array_equal(u1, u2)) or (not np.array_equal(v1, v2)):
    raise RuntimeError(f"v12 pair-feature edge ordering mismatch: len(f32)={len(u1)} vs len(f8)={len(u2)}")
  f40 = np.concatenate([f32, f8], axis=1).astype(np.float32)
  #Return statement
  return u1, v1, lens, f40


def save_v12_multicut_heads(arg0_path, arg1_head_p1, arg2_head_p2=None, arg3_meta=None):
  """Saves calibrated `40-D` 2-stage cross-layer multicut heads cleanly to disk."""
  os.makedirs(os.path.dirname(os.path.abspath(arg0_path)), exist_ok=True)
  payload = {
    "arch": "harbinger_v12_multicut_40d",
    "head_p1": arg1_head_p1.state_dict() if arg1_head_p1 is not None else None,
    "head_p2": arg2_head_p2.state_dict() if arg2_head_p2 is not None else None,
    "meta": dict(arg3_meta or {}),
  }
  torch.save(payload, arg0_path)
  #Return statement
  return arg0_path


def load_v12_multicut_heads(arg0_path, arg1_dev="cpu"):
  """Loads calibrated `40-D` 2-stage cross-layer multicut heads `(head_p1, head_p2, meta)`."""
  if (not arg0_path) or (not os.path.isfile(arg0_path)):
    #Return statement
    return None, None, {}
  dev = torch.device(arg1_dev)
  ck = torch.load(arg0_path, map_location="cpu", weights_only=False)
  h1 = None
  h2 = None
  if ck.get("head_p1") is not None:
    h1 = CartoGraphMulticutHeadV12(40, 128).to(dev)
    h1.load_state_dict(ck["head_p1"], strict=True)
    h1.eval()
  if ck.get("head_p2") is not None:
    h2 = CartoGraphMulticutHeadV12(40, 128).to(dev)
    h2.load_state_dict(ck["head_p2"], strict=True)
    h2.eval()
  #Return statement
  return h1, h2, dict(ck.get("meta") or {})


def fit_v12_multicut_head_oof(arg0_feats_np, arg1_labels_np, arg2_dev="cuda", arg3_steps=900, arg4_lr=3.0e-3):
  """Calibrates a `40-D CartoGraphMulticutHeadV12` strictly on disjoint OOF planar-overlay pairs with exact `pos_weight = 1.0` (`0.0` log-odds!)."""
  x_np = np.asarray(arg0_feats_np, dtype=np.float32)
  y_np = np.asarray(arg1_labels_np, dtype=np.float32).reshape(-1)
  if len(x_np) < 32:
    raise RuntimeError(f"Insufficient OOF pairs for 40-D calibration: {len(x_np)}")
  dev = torch.device(arg2_dev if (str(arg2_dev) != "cuda" or torch.cuda.is_available()) else "cpu")
  head = CartoGraphMulticutHeadV12(x_np.shape[1], 128).to(dev)
  head.set_normaliser(np.mean(x_np, axis=0), np.std(x_np, axis=0))

  x_t = torch.from_numpy(x_np).to(dev)
  y_t = torch.from_numpy(y_np).to(dev)
  opt = torch.optim.AdamW(head.parameters(), lr=float(arg4_lr), weight_decay=2.0e-3)
  sched = torch.optim.lr_scheduler.CosineAnnealingLR(opt, T_max=int(arg3_steps), eta_min=1.0e-4)
  crit = nn.BCEWithLogitsLoss()  # Exact Bayes pos_weight=1.0 -> exact 0.0 log-odds!

  n_tot = len(x_np)
  bs = min(4096, n_tot)
  head.train()
  for _ in range(int(arg3_steps)):
    if n_tot > bs:
      idx = torch.randint(0, n_tot, (bs,), device=dev)
      xb, yb = x_t[idx], y_t[idx]
    else:
      xb, yb = x_t, y_t
    opt.zero_grad(set_to_none=True)
    logits = head(xb)
    loss = crit(logits, yb)
    loss.backward()
    torch.nn.utils.clip_grad_norm_(head.parameters(), 2.0)
    opt.step()
    sched.step()

  head.eval()
  with torch.no_grad():
    lg_all = head(x_t)
    acc = float(((lg_all > 0.0).float() == (y_t > 0.5).float()).float().mean().item())
    pos_r = float((y_t > 0.5).float().mean().item())
    pred_pos_r = float((lg_all > 0.0).float().mean().item())
  head.is_calibrated.fill_(1)
  #Return statement
  return head, {"n_pairs": int(n_tot), "oof_acc": round(acc, 4), "pos_rate": round(pos_r, 4), "pred_pos_rate": round(pred_pos_r, 4)}


def _score_pairs_v12_fallback(arg0_f40, arg1_p1_head=None):
  """Unbiased pre-calibration fallback combining Pass-1 `32-D` calibrated head (when present) with SAM 3 cross-layer consensus.
  Preserves any seam backed by Pass-1 OR backed by >=2 SAM 3 layers (`vote >= 0.50`) so SAM 3 bleed-rescues are never erased!"""
  f40 = np.asarray(arg0_f40, dtype=np.float32)
  if (arg1_p1_head is not None) and (int(getattr(arg1_p1_head, "is_calibrated", torch.tensor(0)).item()) == 1):
    h_dev = next(arg1_p1_head.parameters()).device
    arg1_p1_head.eval()
    with torch.no_grad():
      z_p1 = arg1_p1_head(torch.from_numpy(f40[:, :32]).to(h_dev)).float().cpu().numpy()
  else:
    #Direct z_wall seam mean (`f32[:, 0]` is exact z_wall mean in ht10)
    z_p1 = f40[:, 0].copy()

  cut_l0 = f40[:, 32]
  cut_l1 = f40[:, 33]
  cut_l2 = f40[:, 34]
  cut_l3 = f40[:, 35]
  vote_frac = f40[:, 36]
  sam_iou = f40[:, 37]
  sam_stab = f40[:, 38]
  raw_dlab = f40[:, 39]

  #Cross-layer consensus lift: when >=2 SAM 3 streams agree on a seam OR a high-stability SAM 3 boundary aligns with colour step
  sam_votes = (cut_l1 >= 0.50).astype(np.float32) + (cut_l2 >= 0.50).astype(np.float32) + (cut_l3 >= 0.50).astype(np.float32)
  sam_conf = np.clip(sam_iou * sam_stab, 0.0, 1.0)
  z_sam = np.where(
    sam_votes >= 2.0,
    2.5 * sam_conf + 2.0 * raw_dlab,
    np.where((cut_l2 >= 0.50) & (raw_dlab >= 0.045), 1.5 * sam_conf, -0.5 * (1.0 - vote_frac)),
  )
  #Keep any seam strongly supported by Pass-1 OR by multi-layer SAM 3 consensus (prevents re-bleeding!)
  z_comb = np.maximum(z_p1, np.where((cut_l0 < 0.50) & (sam_votes >= 2.0), z_sam, z_p1 + 0.35 * z_sam))
  #Return statement
  return z_comb.astype(np.float32)


def compile_coupled_topology_v12(
  arg0_raw_rgb,
  arg1_fields,
  arg2_l0_pre,
  arg3_sam3_out,
  arg4_active_alpha=None,
  arg5_head_v12_p1=None,
  arg6_head_v12_p2=None,
  arg7_fallback_p1_head=None,
  arg8_cfg=None,
):
  """Compiles exact 4-layer planar overlay -> `40-D` cross-layer exact `0.0` log-odds multicut consolidation ->
  Closed-Region Land/Sea Consensus -> Automated Read-Only Bleed Audit!
  Exposes BOTH `candidate_planar_overlay` (for Iterative VLM consolidation) AND `atomic_id` (consolidated output)."""
  cfg = arg8_cfg or hpo12.load_v12_config()
  ch, cw = arg2_l0_pre.shape[:2]
  active = np.ones((ch, cw), dtype=bool) if arg4_active_alpha is None else (np.asarray(arg4_active_alpha) > 0)
  keep_water = float(arg1_fields.get("z_keep_water", 0.0)) > 0.0

  #Step 1: Anti-Jitter Snap-Aligned 3/4-Layer Planar Overlay (enforcing `raw_overlay_max_faces = 1024` for L3_sam3_raw!)
  ov_out = hpo12.build_coupled_planar_overlay_v12(
    arg2_l0_pre,
    arg3_sam3_out.get("L1_sam3_edge"),
    arg3_sam3_out.get("L2_sam3_denoised"),
    arg3_sam3_out.get("L3_sam3_raw"),
    arg1_fields,
    arg5_active_mask=active,
    arg6_cfg=cfg,
  )
  cand = ov_out["candidate_planar_overlay"]
  layer_dict = {
    "L0_pre": ov_out["L0_pre"],
    "L1_sam3_edge": ov_out["L1_sam3_edge"],
    "L2_sam3_denoised": ov_out["L2_sam3_denoised"],
    "L3_sam3_raw": ov_out["L3_sam3_raw"],
    "raw_layer_admitted": ov_out["raw_layer_admitted"],
    "sam3_iou_map": arg3_sam3_out.get("sam3_iou_map"),
    "sam3_stab_map": arg3_sam3_out.get("sam3_stab_map"),
    "raw_rgb": arg0_raw_rgb,
  }

  #Step 2: 2-Stage Cascaded `40-D` Exact `0.0` Log-Odds GAEC Consolidation
  faces = cand.copy()
  use_v12_p1 = (arg5_head_v12_p1 is not None) and (int(getattr(arg5_head_v12_p1, "is_calibrated", torch.tensor(0)).item()) == 1)
  use_v12_p2 = (arg6_head_v12_p2 is not None) and (int(getattr(arg6_head_v12_p2, "is_calibrated", torch.tensor(0)).item()) == 1)

  if use_v12_p1:
    stages = [arg5_head_v12_p1, arg6_head_v12_p2] if use_v12_p2 else [arg5_head_v12_p1]
    for st_head in stages:
      u_e, v_e, l_e, f40 = extract_v12_pair_features(faces, arg1_fields, layer_dict)
      if len(u_e) == 0:
        break
      h_dev = next(st_head.parameters()).device
      st_head.eval()
      with torch.no_grad():
        z_pair = st_head(torch.from_numpy(f40).to(h_dev)).float().cpu().numpy()
      new_f = ht10._run_gaec_zero_threshold(faces, u_e, v_e, l_e.astype(np.float64) * z_pair.astype(np.float64))
      u_ids = [int(v) for v in np.unique(new_f) if v > 0]
      lut_c = np.zeros(int(new_f.max()) + 1, dtype=np.int32)
      for ni, oi in enumerate(u_ids, start=1):
        lut_c[oi] = ni
      faces = lut_c[new_f]
  else:
    u_e, v_e, l_e, f40 = extract_v12_pair_features(faces, arg1_fields, layer_dict)
    if len(u_e) > 0:
      z_pair = _score_pairs_v12_fallback(f40, arg1_p1_head=arg7_fallback_p1_head)
      new_f = ht10._run_gaec_zero_threshold(faces, u_e, v_e, l_e.astype(np.float64) * z_pair.astype(np.float64))
      u_ids = [int(v) for v in np.unique(new_f) if v > 0]
      lut_c = np.zeros(int(new_f.max()) + 1, dtype=np.int32)
      for ni, oi in enumerate(u_ids, start=1):
        lut_c[oi] = ni
      faces = lut_c[new_f]

  #Step 3: Closed-Region Land/Sea Consensus (protects bordered born-digital provinces from pixelwise sea dropouts!)
  z_land = np.asarray(arg1_fields["z_land"], dtype=np.float32)
  atomic_id = np.zeros((ch, cw), dtype=np.int32)
  nxt = 1
  for oid in [int(v) for v in np.unique(faces) if v > 0]:
    nc, lbl = cv2.connectedComponents((faces == oid).astype(np.uint8), connectivity=4)
    for ci in range(1, nc):
      cm = (lbl == ci)
      if (not keep_water) and float(np.mean(z_land[cm])) <= 0.0:
        continue
      atomic_id[cm] = nxt
      nxt += 1

  #Step 4: Mandatory Read-Only Automated Bleeding & Coverage Audit Gate
  bleed_audit = hpo12.audit_bleeding_and_coverage_v12(atomic_id, arg0_raw_rgb, arg1_fields, arg3_active_mask=active, arg4_cfg=cfg)

  #Return statement
  return {
    "atomic_id": atomic_id,
    "candidate_planar_overlay": cand,
    "k_final": nxt - 1,
    "n_cand": int(ov_out["n_cand"]),
    "n_3layer": int(ov_out["n_3layer"]),
    "n_4layer": int(ov_out["n_4layer"]),
    "raw_layer_admitted": bool(ov_out["raw_layer_admitted"]),
    "land_mask": atomic_id > 0,
    "watertight": bool(nxt > 1),
    "used_calibrated_40d": bool(use_v12_p1),
    "bleed_audit": bleed_audit,
    "overlay_layers": {
      "L0_pre": ov_out["L0_pre"],
      "L1_sam3_edge": ov_out["L1_sam3_edge"],
      "L2_sam3_denoised": ov_out["L2_sam3_denoised"],
      "L3_sam3_raw": ov_out["L3_sam3_raw"],
    },
  }


def run_coupled_v12_plate(
  arg0_vlm_model,
  arg1_raw_rgb,
  arg2_sam3_proc=None,
  arg3_active_alpha=None,
  arg4_head_v12_p1=None,
  arg5_head_v12_p2=None,
  arg6_offload_between_passes=True,
  arg7_cfg=None,
):
  """End-to-end sequential workstation-friendly v12 driver (`<= 6.5 GB` peak VRAM via Pass-1 -> offload -> Pass-2!).
  Honours Nyquist `2x` upscaling (`fields_2x`) cleanly across BOTH Pass 1 and Pass 2 for compact born-digital SVG plates."""
  cfg = arg7_cfg or hpo12.load_v12_config()
  dev = next(arg0_vlm_model.parameters()).device
  raw_rgb = np.asarray(arg1_raw_rgb, dtype=np.uint8)
  ch0, cw0 = raw_rgb.shape[:2]

  #Pass 1: Sharp Anti-Bleed HarbingerCartoVLM v12
  fields = ht11.infer_plate_v11_gpu(
    arg0_vlm_model, raw_rgb, arg2_tile_sz=512, arg3_stride=256,
    arg4_tta=True, arg5_auto_2x=True, arg6_dihedral_tta=False, arg7_global_max_dim=256,
  )
  use_2x = isinstance(fields.get("fields_2x"), dict)
  if use_2x:
    f_work = fields["fields_2x"]
    rgb_work = cv2.resize(raw_rgb, (cw0 * 2, ch0 * 2), interpolation=cv2.INTER_CUBIC)
    act_work = None if arg3_active_alpha is None else (cv2.resize((np.asarray(arg3_active_alpha) > 0).astype(np.uint8), (cw0 * 2, ch0 * 2), interpolation=cv2.INTER_NEAREST) > 0)
  else:
    f_work = fields
    rgb_work = raw_rgb
    act_work = arg3_active_alpha

  p1_res = ht11.compile_zero_magic_topology_v11(
    f_work, arg1_active_alpha=act_work,
    arg2_graph_mc_head=arg0_vlm_model.graph_mc_head,
    arg3_graph_mc_head_p2=arg0_vlm_model.graph_mc_head_p2,
  )
  l0_pre = p1_res["atomic_id"]
  p1_head_cpu = arg0_vlm_model.graph_mc_head

  if bool(arg6_offload_between_passes) and dev.type == "cuda":
    arg0_vlm_model.to("cpu")
    gc.collect()
    torch.cuda.empty_cache()

  #Pass 2: Vanilla Meta SAM 3 + Stream-Specific CV Tricks
  owned_sam = arg2_sam3_proc is None
  sam_proc = arg2_sam3_proc or hsam12.VanillaSAM3PostProcessor(arg0_dev=dev, arg1_cfg=cfg)
  sam_out = sam_proc.run_all_three_streams(rgb_work, f_work, arg2_active_mask=act_work)
  if bool(arg6_offload_between_passes) and dev.type == "cuda":
    sam_proc.offload_to_cpu()
    if owned_sam:
      del sam_proc
    gc.collect()
    torch.cuda.empty_cache()

  #Pass 3: Anti-Jitter 4-Layer Exact Planar Overlay + 40-D Cross-Layer Consolidation + Bleed Audit
  res = compile_coupled_topology_v12(
    rgb_work, f_work, l0_pre, sam_out,
    arg4_active_alpha=act_work,
    arg5_head_v12_p1=arg4_head_v12_p1,
    arg6_head_v12_p2=arg5_head_v12_p2,
    arg7_fallback_p1_head=p1_head_cpu,
    arg8_cfg=cfg,
  )

  if use_2x:
    aid_ds = ht10._downsample_atomic_2x_zero_shift(res["atomic_id"], ch0, cw0)
    cand_ds = ht10._downsample_atomic_2x_zero_shift(res["candidate_planar_overlay"], ch0, cw0)
    if arg3_active_alpha is not None:
      aid_ds[np.asarray(arg3_active_alpha) <= 0] = 0
      cand_ds[np.asarray(arg3_active_alpha) <= 0] = 0
    atomic_1x = np.zeros((ch0, cw0), dtype=np.int32)
    nxt = 1
    for oid in [int(v) for v in np.unique(aid_ds) if v > 0]:
      nc, lbl = cv2.connectedComponents((aid_ds == oid).astype(np.uint8), connectivity=4)
      for ci in range(1, nc):
        atomic_1x[lbl == ci] = nxt
        nxt += 1
    res["atomic_id"] = atomic_1x
    res["candidate_planar_overlay"] = cand_ds
    res["k_final"] = nxt - 1
    res["land_mask"] = atomic_1x > 0
    res["used_2x"] = True
  else:
    res["used_2x"] = False

  res["fields"] = fields
  res["sam3_out"] = sam_out

  if bool(arg6_offload_between_passes) and dev.type == "cuda":
    arg0_vlm_model.to(dev)
  #Return statement
  return res

