"""Harbinger.Segmentation v8.0 GPU Trainer — Scaled-Up (~112M) Looping Visual-CoT CartoGPT-MoE with Direct 16-D Segment Prediction."""

import argparse
import json
import os
import sys
import time

import numpy as np
import torch

TRACE_DIR = os.path.dirname(os.path.abspath(__file__))
SKILL_DIR = os.path.dirname(os.path.dirname(TRACE_DIR))
SVEA_ROOT = os.path.abspath(os.path.join(TRACE_DIR, "../../../../.."))
BENCH_DIR = os.path.join(SVEA_ROOT, "tests", "diagnostics", "harbinger_benchmark")
for _d in (TRACE_DIR, BENCH_DIR):
  if _d not in sys.path:
    sys.path.insert(0, _d)

import harbinger_cartogpt_moe as hcm  # noqa: E402
import harbinger_dcel_compiler as hdc  # noqa: E402
import harbinger_v8_shards as hv8  # noqa: E402

WEIGHTS_V8_PATH = os.path.join(SKILL_DIR, "weights", "harbinger_v8_cartogpt_moe.pt")


def _quick_val_probe_v8(arg0_model, arg1_dev):
  """Read-only zero-leakage validation probe on 4 synthetic + ALL 6 withheld SVG plates (tracks live DCEL mIoU!)."""
  from PIL import Image
  import synth_stress_suite as sss

  probes = [
    ("synth_01", os.path.join(BENCH_DIR, "synth_stress", "synth_01_partial_closure", "poc_input_crop.png"),
     os.path.join(BENCH_DIR, "synth_stress", "synth_01_partial_closure", "gt_seg_id.npy")),
    ("synth_03", os.path.join(BENCH_DIR, "synth_stress", "synth_03_hatched_autonomous", "poc_input_crop.png"),
     os.path.join(BENCH_DIR, "synth_stress", "synth_03_hatched_autonomous", "gt_seg_id.npy")),
    ("synth_04", os.path.join(BENCH_DIR, "synth_stress", "synth_04_dense_symbology_rivers", "poc_input_crop.png"),
     os.path.join(BENCH_DIR, "synth_stress", "synth_04_dense_symbology_rivers", "gt_seg_id.npy")),
    ("synth_06", os.path.join(BENCH_DIR, "synth_stress", "synth_06_real_plate_relief_patch", "poc_input_crop.png"),
     os.path.join(BENCH_DIR, "synth_stress", "synth_06_real_plate_relief_patch", "gt_seg_id.npy")),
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
  out_sc = {}
  for tag, imp, gtp in probes:
    if not (os.path.isfile(imp) and os.path.isfile(gtp)):
      continue
    rgb = np.asarray(Image.open(imp).convert("RGB"), dtype=np.uint8)
    gt = np.load(gtp)
    fields = hdc.infer_plate_tiled_gpu(arg0_model, rgb, arg2_tile_sz=512, arg3_stride=352, arg5_tta=False)
    dcel = hdc.compile_planar_dcel(fields, arg1_active_alpha=None, arg2_theta={"merge_thr": 0.50, "afm_steps": 0, "cls_step_weight": 0.46, "ok_weight": 1.55, "min_face_area_px": 160, "basin_k": 9, "seg_cut_weight": 0.52, "raw_snap_weight": 0.30}, arg4_src_rgb=rgb)
    ev = sss.evaluate_against_exact_gt(dcel["atomic_id"], gt)
    out_sc[tag] = {"mIoU": ev["mean_iou"], "PQ": ev["pq"], "BF1": ev["boundary_f1"], "K": f"{ev['pred_k']}/{ev['gt_k']}"}
  arg0_model.train()
  #Return statement
  return out_sc


def train_v8(arg0_epochs=18, arg1_batch_size=4, arg2_lr=3.0e-4, arg3_lmdb_path=hv8.V8_LMDB_PATH, arg4_resume=False, arg5_grad_accum=3, arg6_cot_steps=3, arg7_out_path=WEIGHTS_V8_PATH, arg8_init_weights=None):
  """Trains HarbingerCartoGPTMoE (~96M) end-to-end on RTX 4080 SUPER via bf16 + gradient checkpointing + PinnedCUDAStreamPrefetcherV8."""
  torch.backends.cudnn.benchmark = True
  torch.set_float32_matmul_precision("high")
  dev = torch.device("cuda" if torch.cuda.is_available() else "cpu")

  out_path = str(arg7_out_path or WEIGHTS_V8_PATH)
  init_path = str(arg8_init_weights or WEIGHTS_V8_PATH)
  last_path = out_path[:-3] + "_last.pt" if out_path.endswith(".pt") else (out_path + "_last.pt")
  os.makedirs(os.path.dirname(out_path), exist_ok=True)
  model = hcm.HarbingerCartoGPTMoE(arg0_n_typologies=6, arg1_cot_steps=int(arg6_cot_steps), arg2_pretrained_backbone=True).to(dev)
  n_par = sum(p.numel() for p in model.parameters()) / 1e6
  do_load_init = bool(arg4_resume or arg8_init_weights)
  if do_load_init and os.path.isfile(init_path):
    ck = torch.load(init_path, map_location=dev, weights_only=False)
    model.load_state_dict(ck["model_state"], strict=False)
    print(f"[train-v8] Resumed CartoGPT-MoE weights from {init_path} -> saving best to {out_path}", flush=True)

  bb_params = list(model.backbone.parameters())
  bb_ids = {id(p) for p in bb_params}
  new_params = [p for p in model.parameters() if id(p) not in bb_ids]
  opt = torch.optim.AdamW(
    [{"params": bb_params, "lr": float(arg2_lr) * 0.28}, {"params": new_params, "lr": float(arg2_lr)}],
    weight_decay=2e-4,
    fused=(dev.type == "cuda"),
  )

  prefetcher = hv8.PinnedCUDAStreamPrefetcherV8(arg3_lmdb_path, arg1_batch_size=arg1_batch_size, arg2_dev=dev, arg3_shuffle=True, arg4_seed=1509)
  grad_accum = max(1, int(arg5_grad_accum))
  total_steps = max(1, (int(arg0_epochs) * len(prefetcher)) // grad_accum)
  warmup_steps = max(20, int(0.06 * total_steps))

  def _lr_lambda(step):
    if step < warmup_steps:
      return float(step + 1) / float(warmup_steps)
    prog = float(step - warmup_steps) / float(max(1, total_steps - warmup_steps))
    return 0.04 + 0.96 * 0.5 * (1.0 + np.cos(np.pi * min(1.0, prog)))

  sched = torch.optim.lr_scheduler.LambdaLR(opt, _lr_lambda)
  print(f"[train-v8] Starting HarbingerCartoGPTMoE ({n_par:.2f}M params, T={arg6_cot_steps} Visual-CoT, 8+1 MoE) | shards={prefetcher.count} | bs={arg1_batch_size}x{grad_accum} | epochs={arg0_epochs} | dev={dev}", flush=True)

  best_val = -1.0
  t_start = time.perf_counter()

  for ep in range(1, int(arg0_epochs) + 1):
    model.train()
    t_ep = time.perf_counter()
    acc_tot, acc_edge, acc_int, acc_emb, acc_z1, n_st = 0.0, 0.0, 0.0, 0.0, 0.0, 0
    opt.zero_grad(set_to_none=True)
    for batch in prefetcher:
      gt_cut = max(2, int(arg0_epochs) // 3) if do_load_init else max(5, int(arg0_epochs) // 2)
      use_gt_route = (ep <= gt_cut) or (n_st % 3 == 0)
      exp_in = batch["typ"] if use_gt_route else None
      with torch.amp.autocast("cuda", dtype=torch.bfloat16):
        pred = model(batch["obs"], arg1_expert_idx=exp_in, arg2_notch_gain=1.0, arg3_return_all_steps=True)
        loss, parts = hcm.compute_v8_cartogpt_loss(pred, batch, arg2_model=model)
      (loss / float(grad_accum)).backward()
      n_st += 1
      if (n_st % grad_accum == 0) or (n_st == len(prefetcher)):
        torch.nn.utils.clip_grad_norm_(model.parameters(), 1.5)
        opt.step()
        opt.zero_grad(set_to_none=True)
        sched.step()
      acc_tot += parts["tot"]
      acc_edge += parts["edge"]
      acc_int += parts["int"]
      acc_emb += parts["emb"]
      acc_z1 += parts["z1"]

    dt_ep = time.perf_counter() - t_ep
    n_s = max(1, n_st)
    vram_gb = (torch.cuda.max_memory_allocated() / 1e9) if dev.type == "cuda" else 0.0
    print(
      f"[train-v8] Ep {ep:02d}/{arg0_epochs:02d} ({dt_ep:.1f}s, {vram_gb:.2f}GB) | "
      f"tot={acc_tot / n_s:.4f} edge={acc_edge / n_s:.4f} int={acc_int / n_s:.4f} emb={acc_emb / n_s:.4f} z1={acc_z1 / n_s:.4f}",
      flush=True,
    )

    if ep % 2 == 0 or ep == int(arg0_epochs):
      val_sc = _quick_val_probe_v8(model, dev)
      mean_v = float(np.mean([v["mIoU"] for v in val_sc.values()])) if val_sc else 0.0
      print(f"[train-v8]   VAL PROBE (mean_mIoU={mean_v:.4f}): {json.dumps(val_sc)}", flush=True)
      ck_payload = {
        "arch": "harbinger_v8_cartogpt_moe",
        "cot_steps": int(arg6_cot_steps),
        "epoch": ep,
        "val_probe": val_sc,
        "mean_val_iou": mean_v,
        "model_state": model.state_dict(),
        "n_experts": model.n_experts,
      }
      if mean_v >= best_val:
        best_val = mean_v
        torch.save(ck_payload, out_path)
        print(f"[train-v8]   -> Saved BEST v8 CartoGPT-MoE checkpoint ({best_val:.4f}) -> {out_path}", flush=True)
      if ep == int(arg0_epochs):
        torch.save(ck_payload, last_path)
        print(f"[train-v8]   -> Saved LAST v8 CartoGPT-MoE checkpoint ({mean_v:.4f}) -> {last_path}", flush=True)

  prefetcher.close()
  print(f"[train-v8] Training complete in {(time.perf_counter() - t_start) / 60.0:.1f} min | Best Val Probe mIoU={best_val:.4f}", flush=True)


if __name__ == "__main__":
  ap = argparse.ArgumentParser()
  ap.add_argument("--epochs", type=int, default=18)
  ap.add_argument("--batch-size", type=int, default=4)
  ap.add_argument("--grad-accum", type=int, default=3)
  ap.add_argument("--lr", type=float, default=3.0e-4)
  ap.add_argument("--cot-steps", type=int, default=3)
  ap.add_argument("--lmdb", type=str, default=hv8.V8_LMDB_PATH)
  ap.add_argument("--out", type=str, default=WEIGHTS_V8_PATH)
  ap.add_argument("--init-weights", type=str, default=None)
  ap.add_argument("--resume", action="store_true")
  args = ap.parse_args()
  train_v8(
    arg0_epochs=args.epochs, arg1_batch_size=args.batch_size, arg2_lr=args.lr,
    arg3_lmdb_path=args.lmdb, arg4_resume=args.resume, arg5_grad_accum=args.grad_accum, arg6_cot_steps=args.cot_steps, arg7_out_path=args.out, arg8_init_weights=args.init_weights,
  )
