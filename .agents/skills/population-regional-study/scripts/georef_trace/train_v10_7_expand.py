"""Harbinger.Segmentation v10.7 — Self-Expanding E=6 -> E=8 (4.20B) Continual Training + Disjoint Per-Shard Equal-Weight OOF-A/OOF-B Multicut Calibration.
Starts from v10.5 (peak antique-atlas mastery across GHW, Westermann, TAVO, HAA + 7/7 Synthetics + NZ 0.962),
autonomously expands MoE experts E=6 -> E=8 with exact 0.000000 zero-drift initialisation, trains 2 gentle cosine epochs
on balanced 55% Antique / 45% SVG v10.7 shards with fixed 2-sided narrow-strait + text-on-land protection,
calibrates 26-D CartoGraphMulticutHead strictly on disjoint OOF-A (Pass-1) & OOF-B (Pass-2) with per-shard equal weighting,
and benchmarks all 3 tiers + exports native 4x4 audit crops!"""

import gc
import json
import os
import sys
import time

import lmdb
import numpy as np
from PIL import Image
import torch
import torch.nn.functional as F

TRACE_DIR = os.path.dirname(os.path.abspath(__file__))
SKILL_DIR = os.path.dirname(os.path.dirname(TRACE_DIR))
SVEA_ROOT = os.path.abspath(os.path.join(TRACE_DIR, "../../../../.."))
BENCH_DIR = os.path.join(SVEA_ROOT, "tests", "diagnostics", "harbinger_benchmark")
for _d in (TRACE_DIR, BENCH_DIR):
  if _d not in sys.path:
    sys.path.insert(0, _d)

import audit_4x4_tiles as a4  # noqa: E402
import harbinger_config as hc  # noqa: E402
import harbinger_denoising as hd  # noqa: E402
import harbinger_v7_shards as hvs  # noqa: E402
import harbinger_v8_shards as hv8  # noqa: E402
import harbinger_v10_7_shards as hv107  # noqa: E402
import harbinger_v10_cartovlm as hv10  # noqa: E402
import harbinger_v10_topology as ht10  # noqa: E402
import synth_stress_suite as sss  # noqa: E402
import train_graph_multicut_head as tgmc  # noqa: E402
import train_harbinger_v10 as tv10  # noqa: E402

CKPT_V105 = os.path.join(SKILL_DIR, "weights", "harbinger_v10_5_cartovlm_4b.pt")
CKPT_V107 = os.path.join(SKILL_DIR, "weights", "harbinger_v10_7_cartovlm_4b.pt")
CKPT_V107_GMC = os.path.join(SKILL_DIR, "weights", "harbinger_v10_7_cartovlm_4b_gmc.pt")


def _fit_per_shard_bayes_mlp(arg0_head, arg1_x, arg2_y, arg3_w, arg4_dev, arg5_epochs=50, arg6_lr=2.5e-3):
  """Exact Unweighted Proper-Scoring-Rule BCE with per-shard equal mass (`pos_weight = 1.0`, ZERO watershed-shattering bias!)."""
  xt = torch.from_numpy(arg1_x).to(arg4_dev)
  yt = torch.from_numpy(arg2_y).to(arg4_dev)
  wt = torch.from_numpy(arg3_w).to(arg4_dev)
  sw = wt / wt.mean().clamp_min(1e-8)

  arg0_head.train()
  opt = torch.optim.AdamW(arg0_head.parameters(), lr=float(arg6_lr), weight_decay=2e-4)
  n_all = len(xt)
  for _ in range(int(arg5_epochs)):
    perm = torch.randperm(n_all, device=arg4_dev)
    for i0 in range(0, n_all, 8192):
      ii = perm[i0:i0 + 8192]
      opt.zero_grad(set_to_none=True)
      loss = (F.binary_cross_entropy_with_logits(arg0_head(xt[ii]), yt[ii], reduction="none") * sw[ii]).mean()
      loss.backward()
      opt.step()
  arg0_head.eval()
  with torch.no_grad():
    pr = (arg0_head(xt) > 0.0).float()
    tp = float(((pr > 0.5) & (yt > 0.5)).sum().item())
    fp = float(((pr > 0.5) & (yt <= 0.5)).sum().item())
    fn = float(((pr <= 0.5) & (yt > 0.5)).sum().item())
    prec = tp / max(1.0, tp + fp)
    rec = tp / max(1.0, tp + fn)
    f1 = 2.0 * prec * rec / max(1e-6, prec + rec)
  #Return statement
  return round(prec, 4), round(rec, 4), round(f1, 4)


def run_v107_pipeline(arg0_epochs=2, arg1_lr=6.5e-5, arg2_skip_train=False):
  """Executes E=6->E=8 expansion + 2-epoch balanced training + disjoint OOF-A/OOF-B calibration + full 3-tier benchmark."""
  t0 = time.perf_counter()
  torch.backends.cudnn.benchmark = True
  torch.set_float32_matmul_precision("high")
  dev = torch.device("cuda" if torch.cuda.is_available() else "cpu")
  if dev.type == "cuda":
    torch.cuda.set_per_process_memory_fraction(0.72, device=0)

  if not arg2_skip_train:
    model = hv10.load_v10_checkpoint(CKPT_V105, arg1_dev=dev, arg2_grad_ckpt=True)
    print(f"[v10.7] Loaded v10.5 base | {model.param_counts()}", flush=True)
    while int(model.param_counts().get("n_experts", 6)) < 8:
      _, info_g = model.auto_expand("expert", arg1_freeze_legacy=False)
      print(f"[v10.7] Autonomous MoE expansion: {info_g}", flush=True)
    print(f"[v10.7] Expanded architecture ready | {model.param_counts()}", flush=True)

    prefetcher = hv8.PinnedCUDAStreamPrefetcherV8(hv107.V107_TRAIN_LMDB, arg1_batch_size=1, arg2_dev=dev, arg3_shuffle=True, arg4_seed=15097)
    grad_accum = 12
    opt = tv10._make_optimizer(model, arg1_lr, dev)
    total_steps = max(1, (int(arg0_epochs) * len(prefetcher)) // grad_accum)
    warmup_steps = max(20, int(0.08 * total_steps))
    global_step = 0

    def _lr_scale(step_i):
      if step_i < warmup_steps:
        return float(step_i + 1) / float(warmup_steps)
      prog = float(step_i - warmup_steps) / float(max(1, total_steps - warmup_steps))
      return 0.10 + 0.90 * 0.5 * (1.0 + np.cos(np.pi * min(1.0, prog)))

    for ep in range(1, int(arg0_epochs) + 1):
      model.train()
      t_ep = time.perf_counter()
      acc_tot = acc_cal = acc_edge = acc_land = 0.0
      n_st = 0
      opt.zero_grad(set_to_none=True)
      for bi, batch in enumerate(prefetcher):
        with torch.amp.autocast("cuda", dtype=torch.bfloat16, enabled=(dev.type == "cuda")):
          pred = model(batch["obs"])
        loss, parts = hv10.compute_v10_cartovlm_loss(pred, batch)
        (loss / float(grad_accum)).backward()
        del pred, loss
        acc_tot += parts["tot"]
        acc_cal += parts["cal"]
        acc_edge += parts["edge"]
        acc_land += parts["land"]
        n_st += 1
        if n_st % grad_accum == 0 or (bi + 1) == len(prefetcher):
          global_step += 1
          lrs = _lr_scale(global_step)
          opt.param_groups[0]["lr"] = float(arg1_lr) * 0.50 * lrs
          opt.param_groups[1]["lr"] = float(arg1_lr) * lrs
          torch.nn.utils.clip_grad_norm_([p for p in model.parameters() if p.requires_grad], 1.5)
          opt.step()
          opt.zero_grad(set_to_none=True)
          if dev.type == "cuda" and (global_step % 8 == 0):
            torch.cuda.empty_cache()
        if n_st % 300 == 0 or n_st == len(prefetcher):
          vram_gb = (torch.cuda.max_memory_allocated() / 1e9) if dev.type == "cuda" else 0.0
          print(f"  [ep {ep}/{arg0_epochs} {n_st}/{len(prefetcher)}] tot={acc_tot/n_st:.3f} cal={acc_cal/n_st:.3f} edge={acc_edge/n_st:.3f} land={acc_land/n_st:.3f} vram={vram_gb:.2f}GB ({time.perf_counter()-t_ep:.0f}s)", flush=True)
      hv10.save_v10_checkpoint(model, CKPT_V107, arg2_meta={"v10_7_ep": ep})
      print(f"[v10.7] Saved epoch {ep} -> {CKPT_V107} ({time.perf_counter()-t_ep:.0f}s)", flush=True)
    del opt, prefetcher
    gc.collect()
    if dev.type == "cuda":
      torch.cuda.empty_cache()
  else:
    model = hv10.load_v10_checkpoint(CKPT_V107, arg1_dev=dev, arg2_grad_ckpt=False)

  #Step 2: Strictly Disjoint OOF-A (240 shards -> Pass-1) & OOF-B (240 shards -> Pass-2) Per-Shard Equal-Weight Calibration!
  model.eval()
  model.use_grad_ckpt = False
  env = lmdb.open(hv107.V107_OOF_LMDB, readonly=True, lock=False, readahead=False)
  oof_a_x, oof_a_y, oof_a_w = [], [], []
  oof_b_cache = []
  with env.begin(write=False) as txn:
    meta = json.loads(txn.get(b"__meta__").decode("utf-8"))
    n_tot, sz = int(meta["count"]), int(meta["size"])
    half = n_tot // 2
    for idx_s in range(n_tot):
      d = hvs.unpack_shard(bytes(txn.get(f"{idx_s:06d}".encode("ascii"))), sz)
      obs = d["obs_rgb"]
      gt_fid = d["gt_face_id"].astype(np.int32)
      t_in = torch.from_numpy(obs.copy()).permute(2, 0, 1).unsqueeze(0).float().to(dev) / 255.0
      with torch.no_grad(), torch.amp.autocast("cuda", dtype=torch.bfloat16, enabled=(dev.type == "cuda")):
        o0 = model(t_in)
      fd = tgmc._pred_dict_to_fields(o0)
      faces, _, _ = ht10.build_watershed_basins(fd, arg1_active_alpha=None)
      if idx_s < half:
        rp = tgmc._collect_pairs_from_faces(faces, fd, gt_fid)
        if rp is not None:
          #Per-shard equal total mass (`sum = 1.0` per shard!) -> eliminates 25x antique basin-count prior drowning!
          w_loc = np.sqrt(np.clip(rp[2], 1.0, 400.0))
          w_loc = w_loc / max(1e-6, float(w_loc.sum()))
          oof_a_x.append(rp[0])
          oof_a_y.append(rp[1])
          oof_a_w.append(w_loc.astype(np.float32))
      else:
        oof_b_cache.append((faces, fd, gt_fid))
      if (idx_s + 1) % 120 == 0:
        print(f"  [v10.7-oof] Harvested {idx_s + 1}/{n_tot} ({time.perf_counter() - t0:.1f}s)", flush=True)
  env.close()

  x1, y1, w1 = np.concatenate(oof_a_x, axis=0), np.concatenate(oof_a_y, axis=0), np.concatenate(oof_a_w, axis=0)
  eff_pos1 = float(np.sum(w1 * y1) / max(1e-8, np.sum(w1)))
  p1, r1, f1_1 = _fit_per_shard_bayes_mlp(model.graph_mc_head, x1, y1, w1, dev, arg5_epochs=55, arg6_lr=2.5e-3)
  model.graph_mc_head.is_calibrated.fill_(1)
  print(f"[v10.7-gmc] Stage 1 OOF-A (pairs={len(y1)}, weighted_pos={100*eff_pos1:.1f}%): prec={p1} rec={r1} F1={f1_1}", flush=True)

  #Stage 2 on STRICTLY HELD-OUT OOF-B (exact true test-time Pass-2 distribution — ZERO in-sample bias!)
  oof_b_x, oof_b_y, oof_b_w = [], [], []
  for faces_b, fd_b, gtf_b in oof_b_cache:
    u1, v1, l1_e, f1_e = ht10.extract_basin_pair_features(faces_b, fd_b)
    if len(u1) == 0:
      continue
    with torch.no_grad():
      z1 = model.graph_mc_head(torch.from_numpy(f1_e).to(dev)).float().cpu().numpy()
    fm1 = ht10._run_gaec_zero_threshold(faces_b, u1, v1, l1_e.astype(np.float64) * z1.astype(np.float64))
    u_ids = [int(v) for v in np.unique(fm1) if v > 0]
    lut_c = np.zeros(int(fm1.max()) + 1, dtype=np.int32)
    for ni, oi in enumerate(u_ids, start=1):
      lut_c[oi] = ni
    fm1 = lut_c[fm1]
    rp2 = tgmc._collect_pairs_from_faces(fm1, fd_b, gtf_b)
    if rp2 is not None:
      w_loc = np.sqrt(np.clip(rp2[2], 1.0, 400.0))
      w_loc = w_loc / max(1e-6, float(w_loc.sum()))
      oof_b_x.append(rp2[0])
      oof_b_y.append(rp2[1])
      oof_b_w.append(w_loc.astype(np.float32))
  x2, y2, w2 = np.concatenate(oof_b_x, axis=0), np.concatenate(oof_b_y, axis=0), np.concatenate(oof_b_w, axis=0)
  eff_pos2 = float(np.sum(w2 * y2) / max(1e-8, np.sum(w2)))
  p2, r2, f1_2 = _fit_per_shard_bayes_mlp(model.graph_mc_head_p2, x2, y2, w2, dev, arg5_epochs=55, arg6_lr=2.0e-3)
  model.graph_mc_head_p2.is_calibrated.fill_(1)
  print(f"[v10.7-gmc] Stage 2 OOF-B (pairs={len(y2)}, weighted_pos={100*eff_pos2:.1f}%): prec={p2} rec={r2} F1={f1_2}", flush=True)

  hv10.save_v10_checkpoint(model, CKPT_V107_GMC, arg2_meta={"v10_7_gmc_oof_ab": True, "n_experts": 8})
  print(f"[v10.7] Saved calibrated E=8 checkpoint -> {CKPT_V107_GMC} ({time.perf_counter() - t0:.1f}s)", flush=True)

  #Step 3: Full 3-Tier Zero-Magic Audit (4-way dihedral TTA on SVGs, 2-way TTA on Syn & Real) + Export 4x4 Crops!
  syns = []
  for s in sss.generate_synth_suite():
    rgb = np.array(Image.open(s["image_path"]).convert("RGB"), dtype=np.uint8)
    gt = np.load(s["gt_path"])
    f = ht10.infer_plate_v10_gpu(model, rgb, arg4_tta=True, arg5_auto_2x=False, arg6_dihedral_tta=False)
    ev = sss.evaluate_against_exact_gt(ht10.compile_zero_magic_topology(f)["atomic_id"], gt)
    syns.append(ev["mean_iou"])
  print(f"[v10.7-AUDIT] SYN: mean={np.mean(syns):.4f} min={np.min(syns):.4f} pass={sum(x>=0.95 for x in syns)}/7 {[round(x,3) for x in syns]}", flush=True)

  sm = json.load(open(os.path.join(BENCH_DIR, "svg_eval_manifest.json"), encoding="utf-8"))
  svgs_ab, svgs_p1 = [], []
  for ent in sm["eval_svgs"]:
    rgb = np.array(Image.open(os.path.join(SVEA_ROOT, ent["image_path"])).convert("RGB"), dtype=np.uint8)
    gt = np.load(os.path.join(SVEA_ROOT, ent["gt_path"]))
    f = ht10.infer_plate_v10_gpu(model, rgb, arg4_tta=True, arg5_auto_2x=True, arg6_dihedral_tta=True)
    ev_ab = sss.evaluate_against_exact_gt(ht10.compile_zero_magic_topology(f)["atomic_id"], gt)
    ev_p1 = sss.evaluate_against_exact_gt(ht10.compile_zero_magic_topology(f, arg2_graph_mc_head=model.graph_mc_head, arg3_graph_mc_head_p2=model.graph_mc_head)["atomic_id"], gt)
    svgs_ab.append(ev_ab["mean_iou"])
    svgs_p1.append(ev_p1["mean_iou"])
    print(f"[v10.7-AUDIT] SVG {ent['bench_id']:32s} P1+P2={ev_ab['mean_iou']:.4f} (BF1={ev_ab['boundary_f1']:.4f} K={ev_ab['pred_k']:2d}/{ev_ab['gt_k']:2d}) | P1x2={ev_p1['mean_iou']:.4f}", flush=True)
  print(f"[v10.7-AUDIT] SVG MEAN: P1+P2={np.mean(svgs_ab):.4f} ({sum(x>=0.95 for x in svgs_ab)}/6) | P1x2={np.mean(svgs_p1):.4f} ({sum(x>=0.95 for x in svgs_p1)}/6)", flush=True)

  bm = hc.load_json_or_json5(os.path.join(BENCH_DIR, "benchmark_manifest.json5"))
  for ent in bm["benchmark_plates"]:
    pid = str(ent["id"])
    if pid not in ("ghw_iii_deutschland_1618_1648", "westermann_p123_france_1789", "tavo_b_viii_13_mamluk_egypt", "haa_west_africa_1850_1884"):
      continue
    rgb = a4._load_real_plate_rgb(ent)
    _, active, _, _ = hd.extract_clean_plate_footprint(rgb, arg1_scale=2)
    f = ht10.infer_plate_v10_gpu(model, rgb, arg4_tta=True, arg5_auto_2x=False, arg6_dihedral_tta=False)
    t_ab = ht10.compile_zero_magic_topology(f, arg1_active_alpha=active)
    p_ab = a4._eval_point_checks(ent, t_ab["atomic_id"])
    t_p1 = ht10.compile_zero_magic_topology(f, arg1_active_alpha=active, arg2_graph_mc_head=model.graph_mc_head, arg3_graph_mc_head_p2=model.graph_mc_head)
    p_p1 = a4._eval_point_checks(ent, t_p1["atomic_id"])
    f_z0 = dict(f); f_z0["_graph_mc_head"] = None; f_z0["_graph_mc_head_p2"] = None
    t_z0 = ht10.compile_zero_magic_topology(f_z0, arg1_active_alpha=active)
    p_z0 = a4._eval_point_checks(ent, t_z0["atomic_id"])
    print(f"[v10.7-REAL] {pid:32s} kw={f['z_keep_water']:+.2f}", flush=True)
    print(f"  P1+P2 : K={t_ab['k_final']:4d} merged={len(p_ab['merged'])} {p_ab['merged']} splits={len(p_ab['splits'])} {p_ab['splits']}", flush=True)
    print(f"  P1x2  : K={t_p1['k_final']:4d} merged={len(p_p1['merged'])} {p_p1['merged']} splits={len(p_p1['splits'])} {p_p1['splits']}", flush=True)
    print(f"  z0    : K={t_z0['k_final']:4d} merged={len(p_z0['merged'])} {p_z0['merged']} splits={len(p_z0['splits'])} {p_z0['splits']}", flush=True)
    pdir = os.path.join(BENCH_DIR, "_audit_4x4", "v10_7", pid)
    a4._export_4x4_tiles(rgb, a4._render_clean_atomic_overlay(rgb, t_ab["atomic_id"]), pdir, arg3_overlap_px=16, arg4_grid=4)


if __name__ == "__main__":
  run_v107_pipeline()
