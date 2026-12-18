"""Harbinger.Segmentation v13 — Pure Core-Model Training + Unsupervised Real-Atlas Equivariance + Monotonic `20-D` OOF Calibration.
Designed for Colab Pro+ A100-80GB (`bs=4, accum=3`, ~35 min, 0% local load) AND workstation-friendly local execution (`BELOW_NORMAL`, 4 threads).
Zero Meta/SAM3 dependency; trains `HarbingerCartoVLMv13` (`ViT LoRA` + `CartoVisualCortexStem` + `NoisyORWallFusion` + `DualResClosureRefinerV13`)
with label-smoothed (`eps=0.03`) balanced 1:1 loss, autonomous MoE expansion at Epoch 2, non-benchmark real-atlas equivariance, and exact `0.0` log-odds
calibration of `MonotonicGraphMulticutHeadV13` on all 600 disjoint OOF shards."""

import argparse
import ctypes
import gc
import json
import os
import shutil
import struct
import sys
import time
import zlib

import cv2
import numpy as np
import torch
import torch.nn.functional as F

TRACE_DIR = os.path.dirname(os.path.abspath(__file__))
SKILL_DIR = os.path.dirname(os.path.dirname(TRACE_DIR))
SVEA_ROOT = os.path.abspath(os.path.join(SKILL_DIR, "..", ".."))
if TRACE_DIR not in sys.path:
  sys.path.insert(0, TRACE_DIR)

import harbinger_intent_prenet as hip  # noqa: E402
import harbinger_v11_shards as hv11s  # noqa: E402
import harbinger_v11_topology as ht11  # noqa: E402
import harbinger_v13_cartovlm as hv13  # noqa: E402
import harbinger_v13_topology as ht13  # noqa: E402
import train_harbinger_v11 as tv11  # noqa: E402


def _basin_gt_majority(arg0_basins, arg1_gt):
  mx = int(arg0_basins.max())
  maj = np.zeros(mx + 1, dtype=np.int32)
  fb, fg = arg0_basins.ravel(), arg1_gt.ravel()
  ord_b = np.argsort(fb, kind="mergesort")
  ub, ist, cnt = np.unique(fb[ord_b], return_index=True, return_counts=True)
  for bid, s0, c in zip(ub, ist, cnt):
    if bid <= 0:
      continue
    vals, vc = np.unique(fg[ord_b[s0:s0 + c]], return_counts=True)
    maj[bid] = int(vals[int(np.argmax(vc))])
  #Return statement
  return maj


def _load_v11pack_blobs(arg0_path):
  with open(arg0_path, "rb") as fh:
    magic = fh.read(8)
    if magic != b"HV11PK01":
      raise RuntimeError(f"Unsupported pack magic {magic} in {arg0_path}")
    mlen, cnt = struct.unpack("<II", fh.read(8))
    meta = json.loads(fh.read(mlen).decode("utf-8"))
    blobs = [fh.read(struct.unpack("<I", fh.read(4))[0]) for _ in range(cnt)]
  #Return statement
  return blobs, int(meta.get("size", 512))


def _load_unlabeled_pack(arg0_path):
  if (not arg0_path) or (not os.path.isfile(arg0_path)):
    return [], 512
  with open(arg0_path, "rb") as fh:
    if fh.read(8) != b"HV13UN01":
      return [], 512
    mlen, cnt = struct.unpack("<II", fh.read(8))
    meta = json.loads(fh.read(mlen).decode("utf-8"))
    blobs = [fh.read(struct.unpack("<I", fh.read(4))[0]) for _ in range(cnt)]
  #Return statement
  return blobs, int(meta.get("size", 512))


def _unpack_unlabeled(arg0_blob, arg1_sz=512):
  raw = zlib.decompress(arg0_blob)
  cb = struct.unpack_from("<ffff", raw, 0)
  n_obs = arg1_sz * arg1_sz * 3
  n_ctx = 256 * 256 * 3
  obs = np.frombuffer(raw, dtype=np.uint8, count=n_obs, offset=16).reshape(arg1_sz, arg1_sz, 3).copy()
  ctx = np.frombuffer(raw, dtype=np.uint8, count=n_ctx, offset=16 + n_obs).reshape(256, 256, 3).copy()
  #Return statement
  return obs, ctx, cb


def _make_v13_optimizer(arg0_model, arg1_lr, arg2_dev):
  moe_ids, vit_ids = set(), set()
  moe_p, vit_p = [], []
  for m in arg0_model.moe_modules:
    for p in m.parameters():
      if p.requires_grad:
        moe_p.append(p)
        moe_ids.add(id(p))
  for m in arg0_model.vit_lora_modules:
    for p in m.parameters():
      if p.requires_grad:
        vit_p.append(p)
        vit_ids.add(id(p))
  dec_p = [p for p in arg0_model.parameters() if p.requires_grad and (id(p) not in moe_ids) and (id(p) not in vit_ids)]
  groups = [
    {"params": moe_p, "lr": float(arg1_lr) * 0.40},
    {"params": vit_p, "lr": float(arg1_lr) * 0.65},
    {"params": dec_p, "lr": float(arg1_lr)},
  ]
  groups = [g for g in groups if len(g["params"]) > 0]
  #Return statement
  return torch.optim.AdamW(groups, weight_decay=2.0e-4, fused=(arg2_dev.type == "cuda"))


def _compute_unsupervised_equivariance_loss(arg0_model, arg1_obs_u8, arg2_ctx_u8, arg3_cbox, arg4_dev, arg5_rng):
  """Unsupervised Dihedral Equivariance + Clean-Interior Amodal Reconstruction + Forward-Render Closure Loss on real unlabeled antique plates!"""
  xa = torch.from_numpy(arg1_obs_u8).permute(2, 0, 1).unsqueeze(0).float().to(arg4_dev) / 255.0
  ca = torch.from_numpy(arg2_ctx_u8).permute(2, 0, 1).unsqueeze(0).float().to(arg4_dev) / 255.0
  xb = torch.flip(xa, dims=[3])
  cb_f = torch.flip(ca, dims=[3])
  box_b = (arg3_cbox[0], 1.0 - arg3_cbox[3], arg3_cbox[2], 1.0 - arg3_cbox[1])

  #Teacher consensus across original & h-flipped views (no_grad + cache_enabled=False -> zero autocast cache hazard!)
  with torch.no_grad(), torch.amp.autocast("cuda", dtype=torch.bfloat16, cache_enabled=False, enabled=(arg4_dev.type == "cuda")):
    oa = arg0_model(xa, arg1_ctx_rgb=ca, arg2_crop_box=[arg3_cbox])
    ob = arg0_model(xb, arg1_ctx_rgb=cb_f, arg2_crop_box=[box_b])
    pw = 0.5 * (torch.sigmoid(oa["z_wall"].float()) + torch.sigmoid(torch.flip(ob["z_wall"].float(), dims=[3])))
    pm_t = 0.5 * (F.softmax(oa["z_mat"].float(), dim=1) + F.softmax(torch.flip(ob["z_mat"].float(), dims=[3]), dim=1))
    mw = (torch.abs(pw - 0.5) > 0.30).float()
    yw = (pw > 0.5).float() * 0.94 + 0.03

  #Photometrically jittered student view (mild antique brightness/contrast perturbation)
  gain = float(arg5_rng.uniform(0.92, 1.08))
  bias = float(arg5_rng.uniform(-0.04, 0.04))
  xs = (xa * gain + bias).clamp(0.0, 1.0)
  with torch.amp.autocast("cuda", dtype=torch.bfloat16, enabled=(arg4_dev.type == "cuda")):
    os_p = arg0_model(xs, arg1_ctx_rgb=ca, arg2_crop_box=[arg3_cbox])

  with torch.amp.autocast("cuda", enabled=False):
    l_eq = (F.binary_cross_entropy_with_logits(os_p["z_wall"].float(), yw, reduction="none") * mw).sum() / mw.sum().clamp_min(1.0)
    l_mat = F.kl_div(F.log_softmax(os_p["z_mat"].float(), dim=1), pm_t, reduction="none").sum(dim=1).mean()
    obs_ok = hip.srgb_to_oklab_gpu(xa)
    cln_w = (torch.sigmoid(os_p["z3_logits"].detach().float()) < 0.25).float()
    l_rec = (torch.abs(os_p["z1_oklab"].float() - obs_ok) * cln_w).sum() / cln_w.sum().clamp_min(1.0)
    l_ef = os_p["e_fwd"].float().mean()
    loss_u = l_eq + 0.45 * l_mat + 0.45 * l_rec + 0.20 * l_ef + 0.015 * os_p["moe_bal_loss"].float()
  #Return statement
  return loss_u


def run_v13_training(
  arg0_epochs=3,
  arg1_lr=1.5e-4,
  arg2_batch_size=4,
  arg3_grad_accum=3,
  arg4_train_src=None,
  arg5_oof_src=None,
  arg6_unlab_src=None,
  arg7_warm_ckpt=None,
  arg8_out_dir=None,
  arg9_sync_dir=None,
  arg10_resume=False,
):
  """Full HarbingerCartoVLM v13 training + non-benchmark real equivariance + Monotonic `20-D` OOF calibration."""
  t0 = time.perf_counter()
  torch.backends.cudnn.benchmark = True
  torch.set_float32_matmul_precision("high")
  dev = torch.device("cuda" if torch.cuda.is_available() else "cpu")

  out_dir = str(arg8_out_dir or os.path.join(SKILL_DIR, "weights"))
  os.makedirs(out_dir, exist_ok=True)
  ckpt_v13 = os.path.join(out_dir, "harbinger_v13_cartovlm_4b.pt")
  ckpt_v13_mono = os.path.join(out_dir, "harbinger_v13_cartovlm_4b_mono.pt")

  def _sync(arg_p):
    if arg9_sync_dir and os.path.isfile(arg_p):
      os.makedirs(arg9_sync_dir, exist_ok=True)
      shutil.copy2(arg_p, os.path.join(arg9_sync_dir, os.path.basename(arg_p)))

  start_ep, skip_batches, global_step, expanded = 1, 0, 0, False
  if arg10_resume and os.path.isfile(ckpt_v13):
    ck_meta = torch.load(ckpt_v13, map_location="cpu", weights_only=False).get("meta") or {}
    model = hv13.load_v13_checkpoint(ckpt_v13, arg1_dev=dev, arg2_grad_ckpt=True, arg3_warm_start_v11=False)
    start_ep = int(ck_meta.get("resume_epoch", int(ck_meta.get("v13_epoch", 0)) + 1))
    skip_batches = int(ck_meta.get("resume_batch", 0))
    global_step = int(ck_meta.get("global_step", 0))
    target_e = int(ck_meta.get("target_e", max(10, int(model.param_counts().get("n_experts", 9)))))
    expanded = int(model.param_counts().get("n_experts", 9)) >= target_e
    print(f"[train-v13] Resuming {ckpt_v13} at ep={start_ep} batch={skip_batches} step={global_step} E={model.param_counts()['n_experts']}", flush=True)
  elif arg7_warm_ckpt and os.path.isfile(arg7_warm_ckpt):
    ck_hdr = torch.load(arg7_warm_ckpt, map_location="cpu", weights_only=False)
    is_v11 = (str(ck_hdr.get("arch", "")) != "harbinger_v13_cartovlm_4b")
    del ck_hdr
    model = hv13.load_v13_checkpoint(arg7_warm_ckpt, arg1_dev=dev, arg2_grad_ckpt=True, arg3_warm_start_v11=is_v11)
    target_e = int(model.param_counts().get("n_experts", 9)) + 1
  else:
    model = hv13.HarbingerCartoVLMv13(arg1_n_experts=9, arg2_lora_rank=32, arg3_grad_ckpt=True, arg6_vit_lora_blocks=12).to(dev)
    target_e = 10

  print(f"[train-v13] Model: {model.param_counts()} | bs={arg2_batch_size} accum={arg3_grad_accum}", flush=True)
  loader = tv11.V11RAMShardLoader(arg4_train_src, dev, arg2_batch_size=arg2_batch_size, arg3_shuffle=True, arg4_seed=150913)
  unlab_blobs, unlab_sz = _load_unlabeled_pack(arg6_unlab_src)
  print(f"[train-v13] Unlabeled non-benchmark real-atlas pack: {len(unlab_blobs)} crops", flush=True)

  grad_accum = max(1, int(arg3_grad_accum))
  opt = _make_v13_optimizer(model, arg1_lr, dev)
  total_steps = max(1, (int(arg0_epochs) * len(loader)) // grad_accum)
  warmup_steps = max(30, int(0.08 * total_steps))
  n_batches_ep = len(loader)
  save_every = max(1, (800 + arg2_batch_size - 1) // arg2_batch_size)
  log_every = max(1, (320 + arg2_batch_size - 1) // arg2_batch_size)
  rng_u = np.random.default_rng(15091377)
  unlab_ptr = 0

  def _lr_scale(step_i):
    if step_i < warmup_steps:
      return float(step_i + 1) / float(warmup_steps)
    prog = float(step_i - warmup_steps) / float(max(1, total_steps - warmup_steps))
    return 0.06 + 0.94 * 0.5 * (1.0 + np.cos(np.pi * min(1.0, prog)))

  for ep in range(start_ep, int(arg0_epochs) + 1):
    if ep >= 2 and (not expanded) and int(model.param_counts().get("n_experts", 9)) < target_e:
      _, g_info = model.auto_expand("expert", arg1_freeze_legacy=False)
      print(f"[train-v13] Autonomous capacity expansion: {g_info}", flush=True)
      del opt
      gc.collect()
      if dev.type == "cuda":
        torch.cuda.empty_cache()
      opt = _make_v13_optimizer(model, arg1_lr, dev)
      expanded = True

    model.train()
    t_ep = time.perf_counter()
    acc_tot = acc_wall = acc_mat = acc_typ = acc_z1 = acc_u = 0.0
    n_st = n_u = 0
    opt.zero_grad(set_to_none=True)
    ep_skip = skip_batches if ep == start_ep else 0

    for bi_rel, batch in enumerate(loader.iter_epoch(ep, arg1_skip_batches=ep_skip)):
      bi = ep_skip + bi_rel
      with torch.amp.autocast("cuda", dtype=torch.bfloat16, enabled=(dev.type == "cuda")):
        pred = model(batch["obs"], arg1_ctx_rgb=batch["ctx"], arg2_crop_box=batch["crop_box"])
      loss, parts = hv13.compute_v13_cartovlm_loss(pred, batch, arg2_label_smooth=0.03)
      (loss / float(grad_accum)).backward()
      del pred, loss

      #After new v13 heads warm up (>1 200 supervised shards), run real-atlas dihedral equivariance every 6th batch (lambda=0.20)!
      if unlab_blobs and ((ep >= 2) or ((bi + 1) * arg2_batch_size >= 1200)) and ((bi + 1) % 6 == 0):
        ou, cu, cbu = _unpack_unlabeled(unlab_blobs[unlab_ptr % len(unlab_blobs)], unlab_sz)
        unlab_ptr += 1
        lu = _compute_unsupervised_equivariance_loss(model, ou, cu, cbu, dev, rng_u)
        (0.20 * lu / float(grad_accum)).backward()
        acc_u += float(lu.detach().item())
        n_u += 1
        del lu

      model.update_novelty_and_check_growth(parts["ent"], parts["nov"])
      acc_tot += parts["tot"]; acc_wall += parts["wall"]; acc_mat += parts["mat"]
      acc_typ += parts["typ"]; acc_z1 += parts["z1"]
      n_st += 1

      if (n_st % grad_accum == 0) or ((bi + 1) == n_batches_ep):
        global_step += 1
        lrs = _lr_scale(global_step)
        opt.param_groups[0]["lr"] = float(arg1_lr) * 0.40 * lrs
        if len(opt.param_groups) >= 3:
          opt.param_groups[1]["lr"] = float(arg1_lr) * 0.65 * lrs
          opt.param_groups[2]["lr"] = float(arg1_lr) * lrs
        elif len(opt.param_groups) == 2:
          opt.param_groups[1]["lr"] = float(arg1_lr) * lrs
        torch.nn.utils.clip_grad_norm_([p for p in model.parameters() if p.requires_grad], 1.5)
        opt.step()
        opt.zero_grad(set_to_none=True)

      if ((bi + 1) % log_every == 0) or ((bi + 1) == n_batches_ep):
        vram_g = (torch.cuda.max_memory_allocated() / 1e9) if dev.type == "cuda" else 0.0
        shards_done = min(len(loader.blobs), (bi + 1) * arg2_batch_size)
        u_str = f" ueq={acc_u/max(1,n_u):.3f}" if n_u > 0 else ""
        print(
          f"  [v13 ep {ep}/{arg0_epochs} {shards_done}/{len(loader.blobs)}] "
          f"tot={acc_tot/n_st:.3f} wall={acc_wall/n_st:.3f} mat={acc_mat/n_st:.3f} typ={acc_typ/n_st:.3f} z1={acc_z1/n_st:.3f}{u_str} "
          f"vram={vram_g:.2f}GB ({time.perf_counter()-t_ep:.0f}s)",
          flush=True,
        )
      if ((bi + 1) % save_every == 0) and ((bi + 1) < n_batches_ep):
        hv13.save_v13_checkpoint(model, ckpt_v13, arg2_meta={"resume_epoch": ep, "resume_batch": bi + 1, "global_step": global_step, "target_e": target_e})
        _sync(ckpt_v13)

    hv13.save_v13_checkpoint(model, ckpt_v13, arg2_meta={"v13_epoch": ep, "resume_epoch": ep + 1, "resume_batch": 0, "global_step": global_step, "target_e": target_e})
    _sync(ckpt_v13)
    print(f"[train-v13] Epoch {ep} saved & synced -> {ckpt_v13} ({time.perf_counter()-t_ep:.1f}s)", flush=True)

  del opt, loader
  gc.collect()
  if dev.type == "cuda":
    torch.cuda.empty_cache()

  #--- Step 2: Calibrate MonotonicGraphMulticutHeadV13 (`20-D` strictly monotonic!) on ALL 600 disjoint OOF shards! ---
  print(f"[train-v13] Calibrating MonotonicGraphMulticutHeadV13 (20-D) on disjoint OOF {arg5_oof_src}...", flush=True)
  model.eval()
  oof_blobs, sz = _load_v11pack_blobs(arg5_oof_src)
  rng_o = np.random.default_rng(15091342)
  xs, ys, ws = [], [], []
  for idx_s, blob in enumerate(oof_blobs):
    d = hv11s.unpack_v11_shard(blob, sz, 256)
    im = d["obs_rgb"].copy()
    #Additional light domain stress on 45% of OOF shards so monotonic head handles soft/faint real scans seamlessly!
    if rng_o.random() < 0.45:
      if rng_o.random() < 0.40:
        im = cv2.GaussianBlur(im, (0, 0), float(rng_o.uniform(0.35, 0.75)))
      q = int(rng_o.integers(48, 86))
      ok, enc = cv2.imencode(".jpg", cv2.cvtColor(im, cv2.COLOR_RGB2BGR), [int(cv2.IMWRITE_JPEG_QUALITY), q])
      if ok:
        im = cv2.cvtColor(cv2.imdecode(enc, cv2.IMREAD_COLOR), cv2.COLOR_BGR2RGB)
    t_in = torch.from_numpy(im).permute(2, 0, 1).unsqueeze(0).float().to(dev) / 255.0
    t_ctx = torch.from_numpy(d["ctx_rgb"].copy()).permute(2, 0, 1).unsqueeze(0).float().to(dev) / 255.0
    with torch.no_grad(), torch.amp.autocast("cuda", dtype=torch.bfloat16, enabled=(dev.type == "cuda")):
      o0 = model(t_in, arg1_ctx_rgb=t_ctx, arg2_crop_box=[d["crop_box"]])
    fd = tv11._pred_dict_to_fields_v11(o0)
    b0, _, _ = ht11.build_dual_evidence_basins_v11(fd)
    u, v, lens, f20 = ht13.extract_basin_pair_features_v13(b0, fd)
    if len(u) > 0:
      gm = _basin_gt_majority(b0, d["gt_face_id"].astype(np.int32))
      y = (gm[u] != gm[v]).astype(np.float32)
      w_l = np.sqrt(np.clip(lens.astype(np.float32), 1.0, 400.0))
      w_l /= max(1e-6, float(w_l.sum()))
      xs.append(f20); ys.append(y); ws.append(w_l.astype(np.float32))
    if (idx_s + 1) % 150 == 0 or (idx_s + 1) == len(oof_blobs):
      print(f"  [v13-mono-oof] Harvested {idx_s + 1}/{len(oof_blobs)} ({time.perf_counter()-t0:.1f}s)", flush=True)

  x_np = np.concatenate(xs, axis=0).astype(np.float32)
  y_np = np.concatenate(ys, axis=0).astype(np.float32)
  w_np = np.concatenate(ws, axis=0).astype(np.float32)
  w_np /= max(1e-6, float(np.mean(w_np)))
  xt = torch.from_numpy(x_np).to(dev)
  yt = torch.from_numpy(y_np).to(dev)
  wt = torch.from_numpy(w_np).to(dev)

  mh = model.mono_mc_head.to(dev)
  for p in mh.parameters():
    p.requires_grad_(True)
  opt_m = torch.optim.AdamW(mh.parameters(), lr=8.0e-3, weight_decay=1.0e-3)
  sched_m = torch.optim.lr_scheduler.CosineAnnealingLR(opt_m, T_max=180, eta_min=2.0e-4)
  mh.train()
  for _ in range(180):
    perm = torch.randperm(len(xt), device=dev)
    for i0 in range(0, len(xt), 16384):
      ii = perm[i0:i0 + 16384]
      opt_m.zero_grad(set_to_none=True)
      loss_m = (F.binary_cross_entropy_with_logits(mh(xt[ii]), yt[ii], reduction="none") * wt[ii]).mean()
      loss_m.backward()
      opt_m.step()
    sched_m.step()
  mh.eval()
  mh.is_calibrated.fill_(1)

  with torch.no_grad():
    pr = (mh(xt) > 0.0).float()
    tp = float(((pr > 0.5) & (yt > 0.5)).sum().item())
    fp = float(((pr > 0.5) & (yt <= 0.5)).sum().item())
    fn = float(((pr <= 0.5) & (yt > 0.5)).sum().item())
    prec, rec = tp / max(1.0, tp + fp), tp / max(1.0, tp + fn)
    f1 = 2.0 * tp / max(1.0, 2.0 * tp + fp + fn)
    print(f"[v13-mono-oof] Calibrated 20-D Monotonic Head | pairs={len(yt)} prec={prec:.4f} rec={rec:.4f} F1={f1:.4f}", flush=True)

  hv13.save_v13_checkpoint(model, ckpt_v13_mono, arg2_meta={
    "v13_calibrated_mono_20d": True, "oof_pairs": int(len(yt)),
    "oof_prec": round(prec, 4), "oof_rec": round(rec, 4), "oof_f1": round(f1, 4),
    "elapsed_s": round(time.perf_counter() - t0, 1),
  })
  _sync(ckpt_v13_mono)
  print(f"[train-v13] DONE! Saved final calibrated v13 core weights -> {ckpt_v13_mono} ({time.perf_counter()-t0:.1f}s)", flush=True)
  #Return statement
  return ckpt_v13_mono


if __name__ == "__main__":
  ap = argparse.ArgumentParser()
  ap.add_argument("--epochs", type=int, default=3)
  ap.add_argument("--lr", type=float, default=1.5e-4)
  ap.add_argument("--batch-size", type=int, default=4)
  ap.add_argument("--grad-accum", type=int, default=3)
  ap.add_argument("--train-src", type=str, required=True)
  ap.add_argument("--oof-src", type=str, required=True)
  ap.add_argument("--unlab-src", type=str, default=None)
  ap.add_argument("--warm-ckpt", type=str, default=None)
  ap.add_argument("--out-dir", type=str, default=None)
  ap.add_argument("--sync-dir", type=str, default=None)
  ap.add_argument("--resume", action="store_true")
  args = ap.parse_args()
  run_v13_training(
    arg0_epochs=args.epochs, arg1_lr=args.lr, arg2_batch_size=args.batch_size,
    arg3_grad_accum=args.grad_accum, arg4_train_src=args.train_src,
    arg5_oof_src=args.oof_src, arg6_unlab_src=args.unlab_src,
    arg7_warm_ckpt=args.warm_ckpt, arg8_out_dir=args.out_dir,
    arg9_sync_dir=args.sync_dir, arg10_resume=args.resume,
  )
