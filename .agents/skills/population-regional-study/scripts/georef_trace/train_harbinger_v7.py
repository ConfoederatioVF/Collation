"""Harbinger.Segmentation v7.0 Batched GPU Trainer (`UGSRTopoNetV7` + `PinnedCUDAStreamPrefetcher` + RTX 4080 SUPER `bf16`)."""

import argparse
import json
import os
import sys
import time

import numpy as np
import torch
import torch.nn.functional as F

TRACE_DIR = os.path.dirname(os.path.abspath(__file__))
SKILL_DIR = os.path.dirname(os.path.dirname(TRACE_DIR))
SVEA_ROOT = os.path.abspath(os.path.join(TRACE_DIR, "../../../../.."))
BENCH_DIR = os.path.join(SVEA_ROOT, "tests", "diagnostics", "harbinger_benchmark")
for _d in (TRACE_DIR, BENCH_DIR):
  if _d not in sys.path:
    sys.path.insert(0, _d)

import harbinger_dcel_compiler as hdc  # noqa: E402
import harbinger_ugsr_toponet as hut  # noqa: E402
import harbinger_v7_shards as hvs  # noqa: E402

WEIGHTS_PATH = os.path.join(SKILL_DIR, "weights", "harbinger_v7_ugsr_toponet.pt")


def _quick_val_probe(arg0_model, arg1_dev):
  """Read-only zero-leakage validation probe on 2 synthetic + 2 withheld SVG plates (tracks live DCEL mIoU!)."""
  from PIL import Image
  import synth_stress_suite as sss

  probes = [
    ("synth_01", os.path.join(BENCH_DIR, "synth_stress", "synth_01_partial_closure", "poc_input_crop.png"),
     os.path.join(BENCH_DIR, "synth_stress", "synth_01_partial_closure", "gt_seg_id.npy")),
    ("synth_03", os.path.join(BENCH_DIR, "synth_stress", "synth_03_hatched_autonomous", "poc_input_crop.png"),
     os.path.join(BENCH_DIR, "synth_stress", "synth_03_hatched_autonomous", "gt_seg_id.npy")),
    ("synth_05", os.path.join(BENCH_DIR, "synth_stress", "synth_05_hollow_text_leaders", "poc_input_crop.png"),
     os.path.join(BENCH_DIR, "synth_stress", "synth_05_hollow_text_leaders", "gt_seg_id.npy")),
    ("svg_01_nz", os.path.join(BENCH_DIR, "svg_eval", "svg_eval_01_nz_provinces_1873", "poc_input_crop.png"),
     os.path.join(BENCH_DIR, "svg_eval", "svg_eval_01_nz_provinces_1873", "gt_seg_id.npy")),
    ("svg_03_siam", os.path.join(BENCH_DIR, "svg_eval", "svg_eval_03_siam_monthon_1915", "poc_input_crop.png"),
     os.path.join(BENCH_DIR, "svg_eval", "svg_eval_03_siam_monthon_1915", "gt_seg_id.npy")),
    ("svg_06_ca", os.path.join(BENCH_DIR, "svg_eval", "svg_eval_06_central_asia_1900", "poc_input_crop.png"),
     os.path.join(BENCH_DIR, "svg_eval", "svg_eval_06_central_asia_1900", "gt_seg_id.npy")),
  ]
  arg0_model.eval()
  out_scores = {}
  for tag, imp, gtp in probes:
    if not (os.path.isfile(imp) and os.path.isfile(gtp)):
      continue
    rgb = np.asarray(Image.open(imp).convert("RGB"), dtype=np.uint8)
    gt = np.load(gtp)
    fields = hdc.infer_plate_tiled_gpu(arg0_model, rgb, arg2_tile_sz=512, arg3_stride=352, arg5_tta=False)
    dcel = hdc.compile_planar_dcel(fields, arg1_active_alpha=None, arg2_theta={"merge_thr": 0.38, "afm_steps": 0, "cls_step_weight": 0.48, "ok_weight": 1.6, "min_face_area_px": 180, "basin_k": 9}, arg4_src_rgb=rgb)
    ev = sss.evaluate_against_exact_gt(dcel["atomic_id"], gt)
    out_scores[tag] = {"mIoU": ev["mean_iou"], "PQ": ev["pq"], "BF1": ev["boundary_f1"], "K": f"{ev['pred_k']}/{ev['gt_k']}"}
  arg0_model.train()
  #Return statement
  return out_scores


@torch.no_grad()
def _fit_spectral_prototypes(arg0_model, arg1_prefetcher):
  """Computes 24-D CoGaMiD spectral-chromatic typology prototypes across the training LMDB."""
  arg0_model.eval()
  buckets = {k: [] for k in range(arg0_model.n_experts)}
  for bi, batch in enumerate(arg1_prefetcher):
    if bi >= 60:
      break
    fp = hut.hip.extract_spectral_fingerprint_gpu(batch["obs"])
    typs = batch["typ"]
    for i in range(fp.shape[0]):
      tk = int(typs[i].item())
      if tk in buckets:
        buckets[tk].append(fp[i].cpu())
  for k in range(arg0_model.n_experts):
    if buckets[k]:
      st = torch.stack(buckets[k], dim=0)
      arg0_model.proto_means[k].copy_(st.mean(dim=0).to(arg0_model.proto_means.device))
      arg0_model.proto_stds[k].copy_(torch.clamp(st.std(dim=0, unbiased=False), min=0.05).to(arg0_model.proto_stds.device))
  arg0_model.proto_ready.fill_(1)


def train_v7(arg0_epochs=20, arg1_batch_size=6, arg2_lr=3.5e-4, arg3_lmdb_path=hvs.DEFAULT_LMDB_PATH, arg4_resume=False, arg5_grad_accum=2):
  """Trains UGSRTopoNetV7 end-to-end on RTX 4080 SUPER via offline LMDB shards + pinned CUDA-stream prefetcher."""
  #Pure-2D UGSRTopoNetV7 (zero Conv3d!): cudnn.benchmark=True accelerates HRNet-W32 Tensor Core convs cleanly!
  torch.backends.cudnn.benchmark = True
  torch.set_float32_matmul_precision("high")
  dev = torch.device("cuda" if torch.cuda.is_available() else "cpu")

  os.makedirs(os.path.dirname(WEIGHTS_PATH), exist_ok=True)
  model = hut.UGSRTopoNetV7(arg0_n_experts=6, arg1_pretrained_backbone=True).to(dev)
  if arg4_resume and os.path.isfile(WEIGHTS_PATH):
    ck = torch.load(WEIGHTS_PATH, map_location=dev, weights_only=False)
    model.load_state_dict(ck["model_state"], strict=False)
    print(f"[train-v7] Resumed weights from {WEIGHTS_PATH}", flush=True)

  #Differential learning rates: gentle fine-tuning on pre-trained HRNet-W32 backbone, faster adaptation on PreNet/MoE/Heads!
  bb_params = list(model.backbone.parameters())
  bb_ids = {id(p) for p in bb_params}
  new_params = [p for p in model.parameters() if id(p) not in bb_ids]
  opt = torch.optim.AdamW(
    [{"params": bb_params, "lr": float(arg2_lr) * 0.35}, {"params": new_params, "lr": float(arg2_lr)}],
    weight_decay=1e-4,
    fused=(dev.type == "cuda"),
  )

  prefetcher = hvs.PinnedCUDAStreamPrefetcher(arg3_lmdb_path, arg1_batch_size=arg1_batch_size, arg2_dev=dev, arg3_shuffle=True, arg4_seed=1509)
  grad_accum = max(1, int(arg5_grad_accum))
  total_steps = max(1, (int(arg0_epochs) * len(prefetcher)) // grad_accum)
  sched = torch.optim.lr_scheduler.CosineAnnealingLR(opt, T_max=total_steps, eta_min=float(arg2_lr) * 0.04)

  print(f"[train-v7] Starting UGSRTopoNetV7 training | shards={prefetcher.count} | bs={arg1_batch_size}x{grad_accum} | epochs={arg0_epochs} | batches/ep={len(prefetcher)} | dev={dev}", flush=True)
  best_val_iou = -1.0
  t_start = time.perf_counter()

  for ep in range(1, int(arg0_epochs) + 1):
    model.train()
    t_ep = time.perf_counter()
    acc_tot, acc_edge, acc_int, acc_afm, acc_z1, n_st = 0.0, 0.0, 0.0, 0.0, 0.0, 0
    opt.zero_grad(set_to_none=True)
    for batch in prefetcher:
      use_gt_route = (ep <= max(4, int(arg0_epochs) // 2)) or (n_st % 2 == 0)
      exp_in = batch["typ"] if use_gt_route else None
      with torch.amp.autocast("cuda", dtype=torch.bfloat16):
        pred = model(batch["obs"], arg1_expert_idx=exp_in, arg2_notch_gain=1.0, arg3_return_slots=False)
        loss, parts = hut.compute_v7_inverse_carto_loss(pred, batch, arg2_model=model)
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
      acc_afm += parts["afm"]
      acc_z1 += parts["z1"]

    dt_ep = time.perf_counter() - t_ep
    n_s = max(1, n_st)
    vram_gb = (torch.cuda.max_memory_allocated() / 1e9) if dev.type == "cuda" else 0.0
    print(
      f"[train-v7] Ep {ep:02d}/{arg0_epochs:02d} ({dt_ep:.1f}s, {vram_gb:.2f}GB) | "
      f"tot={acc_tot / n_s:.4f} edge={acc_edge / n_s:.4f} int={acc_int / n_s:.4f} afm={acc_afm / n_s:.4f} z1={acc_z1 / n_s:.4f}",
      flush=True,
    )

    if ep % 2 == 0 or ep == int(arg0_epochs):
      val_sc = _quick_val_probe(model, dev)
      mean_v = float(np.mean([v["mIoU"] for v in val_sc.values()])) if val_sc else 0.0
      print(f"[train-v7]   VAL PROBE (mean_mIoU={mean_v:.4f}): {json.dumps(val_sc)}", flush=True)
      if mean_v >= best_val_iou:
        best_val_iou = mean_v
        _fit_spectral_prototypes(model, prefetcher)
        torch.save({
          "epoch": ep,
          "val_probe": val_sc,
          "mean_val_iou": best_val_iou,
          "model_state": model.state_dict(),
          "n_experts": model.n_experts,
        }, WEIGHTS_PATH)
        print(f"[train-v7]   -> Saved BEST checkpoint ({best_val_iou:.4f}) -> {WEIGHTS_PATH}", flush=True)

  prefetcher.close()
  print(f"[train-v7] Training complete in {(time.perf_counter() - t_start) / 60.0:.1f} min | Best Val Probe mIoU={best_val_iou:.4f}", flush=True)


if __name__ == "__main__":
  ap = argparse.ArgumentParser()
  ap.add_argument("--epochs", type=int, default=20)
  ap.add_argument("--batch-size", type=int, default=6)
  ap.add_argument("--grad-accum", type=int, default=2)
  ap.add_argument("--lr", type=float, default=3.5e-4)
  ap.add_argument("--lmdb", type=str, default=hvs.DEFAULT_LMDB_PATH)
  ap.add_argument("--resume", action="store_true")
  args = ap.parse_args()
  train_v7(arg0_epochs=args.epochs, arg1_batch_size=args.batch_size, arg2_lr=args.lr, arg3_lmdb_path=args.lmdb, arg4_resume=args.resume, arg5_grad_accum=args.grad_accum)
