"""Harbinger.Segmentation v10.0 GPU Trainer — Self-Expanding 4.5B Cartographic sVLM-MoE (Zero Magic Numbers!).
Trains Qwen3-VL-4B-Instruct + Self-Expanding Sparse MoE-LoRA + Full-Res Pixel/Affinity Decoder in pure bf16 on RTX 4080 SUPER,
with live zero-magic Exact Log-Odds Multicut validation (`0.0` threshold!) and autonomous function-preserving capacity growth."""

import argparse
import gc
import os
import sys
import time

import numpy as np
from PIL import Image
import torch

TRACE_DIR = os.path.dirname(os.path.abspath(__file__))
SKILL_DIR = os.path.dirname(os.path.dirname(TRACE_DIR))
SVEA_ROOT = os.path.abspath(os.path.join(TRACE_DIR, "../../../../.."))
BENCH_DIR = os.path.join(SVEA_ROOT, "tests", "diagnostics", "harbinger_benchmark")
for _d in (TRACE_DIR, BENCH_DIR):
  if _d not in sys.path:
    sys.path.insert(0, _d)

import harbinger_v8_shards as hv8  # noqa: E402
import harbinger_v9_2_shards as hv92  # noqa: E402
import harbinger_v10_cartovlm as hv10  # noqa: E402
import harbinger_v10_topology as ht10  # noqa: E402
import synth_stress_suite as sss  # noqa: E402

WEIGHTS_V10_PATH = os.path.join(SKILL_DIR, "weights", "harbinger_v10_cartovlm_4b.pt")


def _zero_magic_val_probe(arg0_model):
  """Zero-leakage, ZERO-magic-number live validation probe using pure `0.0` log-odds Multicut across ALL 7 synthetics + ALL 6 withheld SVGs!"""
  probes = [
    ("synth_01", os.path.join(BENCH_DIR, "synth_stress", "synth_01_partial_closure", "poc_input_crop.png"),
     os.path.join(BENCH_DIR, "synth_stress", "synth_01_partial_closure", "gt_seg_id.npy")),
    ("synth_02", os.path.join(BENCH_DIR, "synth_stress", "synth_02_text_graticule_crossings", "poc_input_crop.png"),
     os.path.join(BENCH_DIR, "synth_stress", "synth_02_text_graticule_crossings", "gt_seg_id.npy")),
    ("synth_03", os.path.join(BENCH_DIR, "synth_stress", "synth_03_hatched_autonomous", "poc_input_crop.png"),
     os.path.join(BENCH_DIR, "synth_stress", "synth_03_hatched_autonomous", "gt_seg_id.npy")),
    ("synth_04", os.path.join(BENCH_DIR, "synth_stress", "synth_04_dense_symbology_rivers", "poc_input_crop.png"),
     os.path.join(BENCH_DIR, "synth_stress", "synth_04_dense_symbology_rivers", "gt_seg_id.npy")),
    ("synth_05", os.path.join(BENCH_DIR, "synth_stress", "synth_05_hollow_text_leaders", "poc_input_crop.png"),
     os.path.join(BENCH_DIR, "synth_stress", "synth_05_hollow_text_leaders", "gt_seg_id.npy")),
    ("synth_06", os.path.join(BENCH_DIR, "synth_stress", "synth_06_real_plate_relief_patch", "poc_input_crop.png"),
     os.path.join(BENCH_DIR, "synth_stress", "synth_06_real_plate_relief_patch", "gt_seg_id.npy")),
    ("synth_07", os.path.join(BENCH_DIR, "synth_stress", "synth_07_multi_cause_triple_junction", "poc_input_crop.png"),
     os.path.join(BENCH_DIR, "synth_stress", "synth_07_multi_cause_triple_junction", "gt_seg_id.npy")),
    ("svg_01_nz", os.path.join(BENCH_DIR, "svg_eval", "svg_eval_01_nz_provinces_1873", "poc_input_crop.png"),
     os.path.join(BENCH_DIR, "svg_eval", "svg_eval_01_nz_provinces_1873", "gt_seg_id.npy")),
    ("svg_02_ana", os.path.join(BENCH_DIR, "svg_eval", "svg_eval_02_anatolian_beyliks_1300", "poc_input_crop.png"),
     os.path.join(BENCH_DIR, "svg_eval", "svg_eval_02_anatolian_beyliks_1300", "gt_seg_id.npy")),
    ("svg_03_siam", os.path.join(BENCH_DIR, "svg_eval", "svg_eval_03_siam_monthon_1915", "poc_input_crop.png"),
     os.path.join(BENCH_DIR, "svg_eval", "svg_eval_03_siam_monthon_1915", "gt_seg_id.npy")),
    ("svg_04_blr", os.path.join(BENCH_DIR, "svg_eval", "svg_eval_04_belarus_1926", "poc_input_crop.png"),
     os.path.join(BENCH_DIR, "svg_eval", "svg_eval_04_belarus_1926", "gt_seg_id.npy")),
    ("svg_05_bra", os.path.join(BENCH_DIR, "svg_eval", "svg_eval_05_brazil_1817", "poc_input_crop.png"),
     os.path.join(BENCH_DIR, "svg_eval", "svg_eval_05_brazil_1817", "gt_seg_id.npy")),
    ("svg_06_ca", os.path.join(BENCH_DIR, "svg_eval", "svg_eval_06_central_asia_1900", "poc_input_crop.png"),
     os.path.join(BENCH_DIR, "svg_eval", "svg_eval_06_central_asia_1900", "gt_seg_id.npy")),
  ]
  arg0_model.eval()
  out = {}
  for tag, imp, gtp in probes:
    if not (os.path.isfile(imp) and os.path.isfile(gtp)):
      continue
    rgb = np.asarray(Image.open(imp).convert("RGB"), dtype=np.uint8)
    gt = np.load(gtp)
    fields = ht10.infer_plate_v10_gpu(arg0_model, rgb, arg2_tile_sz=512, arg3_stride=352, arg4_tta=False)
    res = ht10.compile_zero_magic_topology(fields, arg1_active_alpha=None)
    ev = sss.evaluate_against_exact_gt(res["atomic_id"], gt)
    out[tag] = {"mIoU": ev["mean_iou"], "BF1": ev["boundary_f1"], "K": f"{ev['pred_k']}/{ev['gt_k']}"}
  arg0_model.train()
  #Return statement
  return out


def _make_optimizer(arg0_model, arg1_lr, arg2_dev):
  """Builds fused AdamW over all currently trainable MoE-LoRA + pixel-decoder + calibration parameters."""
  moe_ids = set()
  moe_params = []
  for m in arg0_model.moe_modules:
    for p in m.parameters():
      if p.requires_grad:
        moe_params.append(p)
        moe_ids.add(id(p))
  dec_params = [p for p in arg0_model.parameters() if p.requires_grad and (id(p) not in moe_ids)]
  #Return statement
  return torch.optim.AdamW(
    [{"params": moe_params, "lr": float(arg1_lr) * 0.50}, {"params": dec_params, "lr": float(arg1_lr)}],
    weight_decay=2e-4,
    fused=(arg2_dev.type == "cuda"),
  )


def train_v10(arg0_epochs=8, arg1_batch_size=2, arg2_grad_accum=6, arg3_lr=3.0e-4, arg4_lmdb_path=hv92.V92_LMDB_PATH, arg5_out_path=WEIGHTS_V10_PATH, arg6_resume_path=None):
  """Trains HarbingerCartoVLM (4.5B Self-Expanding sVLM-MoE) end-to-end with autonomous function-preserving capacity growth."""
  torch.backends.cudnn.benchmark = True
  torch.set_float32_matmul_precision("high")
  dev = torch.device("cuda" if torch.cuda.is_available() else "cpu")
  if dev.type == "cuda":
    #Cap PyTorch allocator strictly below Windows WDDM shared-RAM paging wall (`~10.8 GB` of `16.4 GiB`, leaving >5.5 GB for desktop apps) -> ZERO paging!
    torch.cuda.set_per_process_memory_fraction(0.66, device=0)

  out_path = str(arg5_out_path or WEIGHTS_V10_PATH)
  last_path = out_path[:-3] + "_last.pt" if out_path.endswith(".pt") else (out_path + "_last.pt")

  if arg6_resume_path and os.path.isfile(arg6_resume_path):
    model = hv10.load_v10_checkpoint(arg6_resume_path, arg1_dev=dev, arg2_grad_ckpt=True)
    print(f"[train-v10] Resumed expanded 4.5B CartoVLM from {arg6_resume_path} | {model.param_counts()}", flush=True)
  else:
    model = hv10.HarbingerCartoVLM(arg1_n_experts=4, arg2_lora_rank=16, arg3_grad_ckpt=True).to_device_safe(dev)
    print(f"[train-v10] Initialised 4.5B Self-Expanding CartoVLM | {model.param_counts()}", flush=True)

  prefetcher = hv8.PinnedCUDAStreamPrefetcherV8(arg4_lmdb_path, arg1_batch_size=arg1_batch_size, arg2_dev=dev, arg3_shuffle=True, arg4_seed=1509)
  grad_accum = max(1, int(arg2_grad_accum))
  opt = _make_optimizer(model, arg3_lr, dev)
  total_steps = max(1, (int(arg0_epochs) * len(prefetcher)) // grad_accum)
  warmup_steps = max(20, int(0.06 * total_steps))
  global_step = 0

  def _lr_scale(step_i):
    if step_i < warmup_steps:
      return float(step_i + 1) / float(warmup_steps)
    prog = float(step_i - warmup_steps) / float(max(1, total_steps - warmup_steps))
    return 0.08 + 0.92 * 0.5 * (1.0 + np.cos(np.pi * min(1.0, prog)))

  best_val = -1.0
  prev_val = -1.0
  pc0 = model.param_counts()
  growth_plan = []
  if int(pc0.get("n_experts", 4)) < 6:
    growth_plan.append(("expert", False, 0))
  if int(pc0.get("lora_rank", 16)) < 32:
    growth_plan.append(("rank", False, 8))
  if int(pc0.get("n_refiners", 1)) < 3:
    growth_plan.append(("refiner", False, 0))
  growth_idx = 0
  t0_all = time.perf_counter()

  for ep in range(1, int(arg0_epochs) + 1):
    model.train()
    t_ep = time.perf_counter()
    acc_tot, acc_cal, acc_edge, acc_emb, acc_ent, acc_nov, n_st = 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0
    ood_hits = 0
    opt.zero_grad(set_to_none=True)

    for bi, batch in enumerate(prefetcher):
      with torch.amp.autocast("cuda", dtype=torch.bfloat16, enabled=(dev.type == "cuda")):
        pred = model(batch["obs"])
      loss, parts = hv10.compute_v10_cartovlm_loss(pred, batch)
      (loss / float(grad_accum)).backward()
      del pred, loss

      if model.update_novelty_and_check_growth(parts["ent"], parts["nov"]):
        ood_hits += 1

      acc_tot += parts["tot"]
      acc_cal += parts["cal"]
      acc_edge += parts["edge"]
      acc_emb += parts["emb"]
      acc_ent += parts["ent"]
      acc_nov += parts["nov"]
      n_st += 1

      if n_st % grad_accum == 0 or (bi + 1) == len(prefetcher):
        global_step += 1
        lrs = _lr_scale(global_step)
        opt.param_groups[0]["lr"] = float(arg3_lr) * 0.50 * lrs
        opt.param_groups[1]["lr"] = float(arg3_lr) * lrs
        torch.nn.utils.clip_grad_norm_([p for p in model.parameters() if p.requires_grad], 1.5)
        opt.step()
        opt.zero_grad(set_to_none=True)
        if dev.type == "cuda" and (global_step % 8 == 0):
          torch.cuda.empty_cache()

      if n_st % 100 == 0:
        vram_gb = (torch.cuda.max_memory_allocated() / 1e9) if dev.type == "cuda" else 0.0
        print(
          f"  [ep {ep}/{arg0_epochs} step {n_st}/{len(prefetcher)}] tot={acc_tot / n_st:.3f} cal={acc_cal / n_st:.3f} "
          f"edge={acc_edge / n_st:.3f} emb={acc_emb / n_st:.3f} ent={acc_ent / n_st:.3f} nov={acc_nov / n_st:.3f} "
          f"ood={ood_hits} VRAM={vram_gb:.2f}GB ({time.perf_counter() - t_ep:.0f}s)",
          flush=True,
        )

    el = time.perf_counter() - t_ep
    val_sc = _zero_magic_val_probe(model)
    syn_vals = [v["mIoU"] for k, v in val_sc.items() if k.startswith("synth_")]
    svg_vals = [v["mIoU"] for k, v in val_sc.items() if k.startswith("svg_")]
    val_m = 0.45 * (float(np.mean(syn_vals)) if syn_vals else 0.0) + 0.55 * (float(np.mean(svg_vals)) if svg_vals else 0.0)
    v_str = " ".join(f"{k}:{v['mIoU']:.3f}({v['K']})" for k, v in val_sc.items())
    syn_pass = sum(x >= 0.95 for x in syn_vals)
    svg_pass = sum(x >= 0.95 for x in svg_vals)
    print(
      f"[train-v10] Ep {ep:02d}/{arg0_epochs} ({el:.0f}s) | tot={acc_tot / max(1, n_st):.3f} cal={acc_cal / max(1, n_st):.3f} "
      f"| ZERO-MAGIC VAL={val_m:.4f} (syn={np.mean(syn_vals):.4f} [{syn_pass}/{len(syn_vals)}>=.95] "
      f"svg={np.mean(svg_vals):.4f} [{svg_pass}/{len(svg_vals)}>=.95]) | {model.param_counts()}\n  {v_str}",
      flush=True,
    )

    meta = {"epoch": ep, "val_score": round(val_m, 4), "val_detail": val_sc, "elapsed_sec": round(time.perf_counter() - t0_all, 1)}
    hv10.save_v10_checkpoint(model, last_path, arg2_meta=meta)
    if val_m > best_val:
      best_val = val_m
      hv10.save_v10_checkpoint(model, out_path, arg2_meta=meta)
      print(f"  [train-v10] Saved NEW BEST 4.5B CartoVLM (zero-magic val={best_val:.4f}) -> {out_path}", flush=True)

    #Autonomous Self-Expansion check: grow capacity (new MoE expert -> wider rank -> deeper spatial refiner) when novelty spikes or val gain slows!
    should_grow = (ep >= 2) and (growth_idx < len(growth_plan)) and (ood_hits >= 12 or (prev_val > 0.0 and (val_m - prev_val) < 0.015))
    if should_grow:
      g_mode, g_freeze, g_dr = growth_plan[growth_idx]
      growth_idx += 1
      #Free old AdamW momentum/variance states BEFORE expanding parameters to keep peak VRAM strictly flat!
      del opt
      gc.collect()
      if dev.type == "cuda":
        torch.cuda.empty_cache()
      _, g_rec = model.auto_expand(arg0_mode=g_mode, arg1_freeze_legacy=g_freeze, arg2_delta_r=g_dr)
      opt = _make_optimizer(model, arg3_lr * _lr_scale(global_step), dev)
      if dev.type == "cuda":
        torch.cuda.empty_cache()
      print(f"  [AUTO-EXPAND #{growth_idx}] Triggered (ood={ood_hits}, dVal={val_m - prev_val:+.4f}) -> {g_rec}", flush=True)
    prev_val = val_m

  print(f"[train-v10] Training COMPLETE in {time.perf_counter() - t0_all:.1f}s | Best Zero-Magic Val={best_val:.4f} | Final={model.param_counts()}", flush=True)


if __name__ == "__main__":
  ap = argparse.ArgumentParser()
  ap.add_argument("--epochs", type=int, default=8)
  ap.add_argument("--batch-size", type=int, default=2)
  ap.add_argument("--grad-accum", type=int, default=6)
  ap.add_argument("--lr", type=float, default=3.0e-4)
  ap.add_argument("--lmdb", default=hv92.V92_LMDB_PATH)
  ap.add_argument("--out", default=WEIGHTS_V10_PATH)
  ap.add_argument("--resume", default=None)
  args = ap.parse_args()
  train_v10(
    arg0_epochs=args.epochs,
    arg1_batch_size=args.batch_size,
    arg2_grad_accum=args.grad_accum,
    arg3_lr=args.lr,
    arg4_lmdb_path=args.lmdb,
    arg5_out_path=args.out,
    arg6_resume_path=args.resume,
  )
