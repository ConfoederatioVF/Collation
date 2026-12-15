"""360-degree 4-way cartographic crop orientation classifier (`CartoOrientNet v1` on ResNet-18)."""

import argparse
import json
import os
import random
import sys
import time

import cv2
import numpy as np
from PIL import Image
import torch
import torch.nn as nn
from torch.utils.data import DataLoader, Dataset
import torchvision.models as tvm

TRACE_DIR = os.path.dirname(os.path.abspath(__file__))
SVEA_ROOT = os.path.abspath(os.path.join(TRACE_DIR, "../../../../.."))
if TRACE_DIR not in sys.path:
  sys.path.insert(0, TRACE_DIR)

import georef_compute_opt as gco  # noqa: E402
import verify_georef_env as vge  # noqa: E402

IMAGENET_MEAN = np.array([0.485, 0.456, 0.406], dtype=np.float32).reshape(1, 1, 3)
IMAGENET_STD = np.array([0.229, 0.224, 0.225], dtype=np.float32).reshape(1, 1, 3)


def apply_cw_quarter_turn(arg0_rgb, arg1_quarter_idx):
  """Applies `arg1_quarter_idx * 90 deg` clockwise rotation (`0..3`) to an RGB uint8 array."""
  q = int(arg1_quarter_idx) % 4
  if q == 1:
    return cv2.rotate(arg0_rgb, cv2.ROTATE_90_CLOCKWISE)
  if q == 2:
    return cv2.rotate(arg0_rgb, cv2.ROTATE_180)
  if q == 3:
    return cv2.rotate(arg0_rgb, cv2.ROTATE_90_COUNTERCLOCKWISE)
  return arg0_rgb


def _edge_median_rgb(arg0_rgb):
  """Computes median RGB colour along the 2-px crop perimeter for seamless canvas fills."""
  arr = arg0_rgb
  ch, cw = arr.shape[:2]
  if ch < 4 or cw < 4:
    return tuple(int(v) for v in np.median(arr.reshape(-1, 3), axis=0))
  rim = np.concatenate([
    arr[0:2, :, :].reshape(-1, 3),
    arr[-2:, :, :].reshape(-1, 3),
    arr[:, 0:2, :].reshape(-1, 3),
    arr[:, -2:, :].reshape(-1, 3),
  ], axis=0)
  med = np.median(rim, axis=0)
  return int(med[0]), int(med[1]), int(med[2])


def letterbox_orient_rgb(arg0_rgb, arg1_size=160, arg2_min_short=56):
  """Resizes crop into `arg1_size x arg1_size` with a `>= arg2_min_short` short-axis floor for ResNet-18."""
  #Convert from parameters
  arr = np.asarray(arg0_rgb, dtype=np.uint8)
  min_s = max(16, int(arg2_min_short))
  sz = max(64, int(arg1_size))

  #Declare local instance variables.
  ch, cw = arr.shape[:2]
  fill_c = _edge_median_rgb(arr)
  sc = float(sz) / float(max(1, ch, cw))
  nw = max(min(sz, min_s), min(sz, int(round(cw * sc))))
  nh = max(min(sz, min_s), min(sz, int(round(ch * sc))))

  #Function body
  interp = cv2.INTER_AREA if (nw < cw and nh < ch) else cv2.INTER_LINEAR
  resized = cv2.resize(arr, (nw, nh), interpolation=interp)
  canvas = np.empty((sz, sz, 3), dtype=np.uint8)
  canvas[:, :] = fill_c
  y0 = (sz - nh) // 2
  x0 = (sz - nw) // 2
  canvas[y0:y0 + nh, x0:x0 + nw] = resized

  ten_np = ((canvas.astype(np.float32) / 255.0) - IMAGENET_MEAN) / IMAGENET_STD
  #Return statement
  return torch.from_numpy(np.ascontiguousarray(ten_np.transpose(2, 0, 1)))


def letterbox_128_rgb(arg0_rgb, arg1_size=160):
  """Backward-compatible wrapper invoking `letterbox_orient_rgb` with the `56 px` short-axis floor."""
  #Return statement
  return letterbox_orient_rgb(arg0_rgb, arg1_size, 56)


def _build_orient_model(arg0_pretrained=True):
  """Constructs 4-class ResNet-18 orientation head (`0, 90, 180, 270` deg CW)."""
  weights = tvm.ResNet18_Weights.DEFAULT if arg0_pretrained else None
  model = tvm.resnet18(weights=weights)
  model.fc = nn.Linear(model.fc.in_features, 4)
  return model


class OrientTrainDataset(Dataset):
  """Dynamic 4-way (`0/90/180/270 +- 22 deg`) training dataset over clean global + optional direct-GT crops."""

  def __init__(self, arg0_jsonl_path, arg1_crops_dir, arg2_extra_specs=None):
    """Loads non-noise, non-extreme-slant records from main + upsampled extra corpora."""
    self.records = []

    def _load_src(arg_jp, arg_cd, arg_rep, arg_jit):
      with open(arg_jp, "r", encoding="utf-8") as fh:
        rows = []
        for raw in fh:
          s = raw.strip()
          if not s:
            continue
          rec = json.loads(s)
          cat = str(rec.get("category") or "")
          if rec.get("text") == "<NOISE>" or cat in ("noise_reject", "wide_angle_slanted"):
            continue
          rows.append({
            "angle_true_deg": int(rec.get("angle_true_deg", 0)),
            "crop_path": os.path.join(str(arg_cd), rec["image"]),
            "jitter": bool(arg_jit),
          })
        for _ in range(max(1, int(arg_rep))):
          self.records.extend(rows)

    _load_src(arg0_jsonl_path, arg1_crops_dir, 1, False)
    for jp_ex, cd_ex, rep_n, jit_b in (arg2_extra_specs or []):
      _load_src(jp_ex, cd_ex, rep_n, jit_b)

  def __len__(self):
    """Returns number of training text crops."""
    return len(self.records)

  def __getitem__(self, arg0_idx):
    """Samples one random 90-deg quadrant class plus `+-22 deg` intra-quadrant tilt."""
    rec = self.records[int(arg0_idx)]
    with Image.open(rec["crop_path"]) as im:
      pil_u = im.convert("RGB")
    ang_true = int(rec.get("angle_true_deg", 0)) % 360
    if ang_true != 0:
      pil_u = pil_u.rotate(ang_true, expand=True)

    rng_loc = random.Random()
    if rec.get("jitter", False):
      arr_tmp = np.array(pil_u, dtype=np.float32)
      alpha = rng_loc.uniform(0.88, 1.12)
      beta = rng_loc.uniform(-12.0, 12.0)
      arr_tmp = np.clip(arr_tmp * alpha + beta, 0.0, 255.0).astype(np.uint8)
      pil_u = Image.fromarray(arr_tmp, mode="RGB")

    arr_u = np.array(pil_u, dtype=np.uint8)
    fill_c = _edge_median_rgb(arr_u)

    tilt = rng_loc.uniform(-22.0, 22.0)
    if abs(tilt) > 1.0:
      pil_t = pil_u.rotate(tilt, resample=Image.Resampling.BILINEAR, expand=True, fillcolor=fill_c)
      arr_t = np.array(pil_t, dtype=np.uint8)
    else:
      arr_t = arr_u

    cls_q = rng_loc.randint(0, 3)
    arr_rot = apply_cw_quarter_turn(arr_t, cls_q)
    return letterbox_orient_rgb(arr_rot, 160, 56), int(cls_q)


class OrientValDataset(Dataset):
  """Deterministic 4-way validation dataset testing every clean val crop at `[0, 90, 180, 270]` CW."""

  def __init__(self, arg0_jsonl_paths, arg1_crops_dir=""):
    """Enumerates `(crop_path, q_idx, tilt_deg, word_len, angle_true_deg)` validation items."""
    self.items = []
    tilts = [0.0, -14.0, 14.0, -7.0, 7.0]
    specs = []
    for entry in arg0_jsonl_paths:
      if isinstance(entry, (tuple, list)):
        specs.append((str(entry[0]), str(entry[1])))
      else:
        specs.append((str(entry), str(arg1_crops_dir)))

    base_recs = []
    for jp, cd in specs:
      with open(jp, "r", encoding="utf-8") as fh:
        for raw in fh:
          s = raw.strip()
          if not s:
            continue
          rec = json.loads(s)
          cat = str(rec.get("category") or "")
          if rec.get("text") == "<NOISE>" or cat in ("noise_reject", "wide_angle_slanted"):
            continue
          base_recs.append((os.path.join(cd, rec["image"]), rec))

    for idx_r, (cp, rec) in enumerate(base_recs):
      tilt = tilts[idx_r % len(tilts)]
      t_len = len(str(rec.get("text") or "").strip())
      ang_true = int(rec.get("angle_true_deg", 0)) % 360
      for q_i in range(4):
        self.items.append((cp, q_i, tilt, t_len, ang_true))

  def __len__(self):
    """Returns `4 * N` oriented validation samples."""
    return len(self.items)

  def __getitem__(self, arg0_idx):
    """Generates exact deterministic rotated `160x160` (`min_short=56`) tensor, quadrant label, and text length."""
    cp, q_i, tilt, t_len, ang_true = self.items[int(arg0_idx)]
    with Image.open(cp) as im:
      pil_u = im.convert("RGB")
    if ang_true != 0:
      pil_u = pil_u.rotate(ang_true, expand=True)
    arr_u = np.array(pil_u, dtype=np.uint8)
    if abs(tilt) > 1.0:
      pil_t = pil_u.rotate(tilt, resample=Image.Resampling.BILINEAR, expand=True, fillcolor=_edge_median_rgb(arr_u))
      arr_t = np.array(pil_t, dtype=np.uint8)
    else:
      arr_t = arr_u
    return letterbox_orient_rgb(apply_cw_quarter_turn(arr_t, q_i), 160, 56), int(q_i), int(t_len)


@torch.inference_mode()
def evaluate_orient_model(arg0_model, arg1_loader, arg2_device):
  """Evaluates 4-way orientation accuracy (all + len>=4), validation loss, and confusion matrix."""
  model = arg0_model
  loader = arg1_loader
  device = arg2_device
  model.eval()
  loss_fn = nn.CrossEntropyLoss(reduction="sum")
  conf = np.zeros((4, 4), dtype=np.int64)
  l4_total = 0
  l4_correct = 0
  loss_sum = 0.0
  for xb, yb, lb in loader:
    xb = xb.to(device, non_blocking=True)
    yb_dev = yb.to(device, non_blocking=True)
    with torch.amp.autocast("cuda", dtype=torch.bfloat16):
      logits = model(xb)
      loss_sum += float(loss_fn(logits.float(), yb_dev).item())
    preds = torch.argmax(logits, dim=1).cpu().numpy()
    ys = yb.numpy()
    lens = lb.numpy()
    for yt, yp, wl in zip(ys, preds, lens):
      conf[int(yt), int(yp)] += 1
      if int(wl) >= 4:
        l4_total += 1
        if int(yt) == int(yp):
          l4_correct += 1

  total = int(conf.sum())
  correct = int(np.trace(conf))
  per_cls = {}
  for c_i, deg_lbl in enumerate(["0_deg", "90_cw", "180_deg", "270_cw"]):
    row_s = int(conf[c_i].sum())
    per_cls[deg_lbl] = round(100.0 * float(conf[c_i, c_i]) / float(max(1, row_s)), 2)

  return {
    "confusion_matrix": conf.tolist(),
    "len4plus_acc_pct": round(100.0 * float(l4_correct) / float(max(1, l4_total)), 2),
    "len4plus_samples": l4_total,
    "overall_acc_pct": round(100.0 * float(correct) / float(max(1, total)), 2),
    "per_class_acc_pct": per_cls,
    "total_samples": total,
    "val_loss": round(loss_sum / float(max(1, total)), 4),
  }


def train_orient_net(arg0_dataset_dir, arg1_out_model_dir, arg2_options=None):
  """Trains `CartoOrientNet` (`ResNet-18`, 4-way CW) with optional direct-GT objective mixing."""
  #Convert from parameters
  dataset_dir = str(arg0_dataset_dir)
  options = dict(arg2_options or {})
  out_dir = str(arg1_out_model_dir)

  #Initialise options
  batch_size = max(16, int(options.get("batch_size", 128)))
  direct_gt_dir = str(options.get("direct_gt_dir") or "").strip()
  direct_upsample = max(1, int(options.get("direct_upsample", 20)))
  epochs = max(1, int(options.get("epochs", 4)))
  init_ckpt = str(options.get("init_ckpt") or "").strip()
  lr = float(options.get("lr", 1.0e-4 if init_ckpt else 3.0e-4))
  num_workers = max(0, int(options.get("num_workers", 4)))

  #Guard clauses
  if not torch.cuda.is_available():
    raise RuntimeError("CUDA GPU required for CartoOrientNet training.")

  #Declare local instance variables.
  crops_dir = os.path.join(dataset_dir, "crops")
  device = torch.device("cuda")
  t0 = time.perf_counter()

  #Function body
  extra_specs = []
  dir_val_loader = None
  dl_kw = {"num_workers": num_workers, "pin_memory": True}
  if num_workers > 0:
    dl_kw["persistent_workers"] = True

  if direct_gt_dir and os.path.exists(os.path.join(direct_gt_dir, "train_direct_gt.jsonl")):
    dir_crops = os.path.join(direct_gt_dir, "crops")
    extra_specs.append((os.path.join(direct_gt_dir, "train_direct_gt.jsonl"), dir_crops, direct_upsample, True))
    ds_dval = OrientValDataset([(os.path.join(direct_gt_dir, "val_direct_gt.jsonl"), dir_crops)])
    dir_val_loader = DataLoader(ds_dval, batch_size=batch_size * 2, shuffle=False, **dl_kw)

  ds_tr = OrientTrainDataset(os.path.join(dataset_dir, "train.jsonl"), crops_dir, extra_specs)
  ds_val = OrientValDataset(
    [os.path.join(dataset_dir, "val_hisatlas.jsonl"), os.path.join(dataset_dir, "val_synth.jsonl")],
    crops_dir,
  )
  print(f"[orient] Train crops={len(ds_tr)} | Global Val={len(ds_val)} | Direct Val={len(dir_val_loader.dataset) if dir_val_loader else 0}", flush=True)

  tr_loader = DataLoader(ds_tr, batch_size=batch_size, shuffle=True, **dl_kw)
  val_loader = DataLoader(ds_val, batch_size=batch_size * 2, shuffle=False, **dl_kw)

  model = _build_orient_model(arg0_pretrained=not bool(init_ckpt)).to(device)
  if init_ckpt and os.path.exists(init_ckpt):
    ckpt_in = torch.load(init_ckpt, map_location="cpu", weights_only=True)
    model.load_state_dict(ckpt_in["state_dict"], strict=True)
    model = model.to(device)
    print(f"[orient] Warm-started from {init_ckpt}", flush=True)

  optim = torch.optim.AdamW(model.parameters(), lr=lr, weight_decay=1.0e-2)
  sched = torch.optim.lr_scheduler.CosineAnnealingLR(optim, T_max=max(1, epochs * len(tr_loader)))
  loss_fn = nn.CrossEntropyLoss(label_smoothing=0.02)

  os.makedirs(out_dir, exist_ok=True)
  best_score = -1.0
  best_eval = {}
  history = []

  if dir_val_loader is not None:
    d0 = evaluate_orient_model(model, dir_val_loader, device)
    print(f"[orient] Epoch 0 (Init Direct Val): acc={d0['overall_acc_pct']}% | loss={d0['val_loss']} | per_cls={d0['per_class_acc_pct']}", flush=True)

  for ep in range(1, epochs + 1):
    ep_t0 = time.perf_counter()
    model.train()
    r_loss = 0.0
    n_st = 0
    for xb, yb in tr_loader:
      xb = xb.to(device, non_blocking=True)
      yb = yb.to(device, non_blocking=True)
      optim.zero_grad(set_to_none=True)
      with torch.amp.autocast("cuda", dtype=torch.bfloat16):
        loss = loss_fn(model(xb), yb)
      loss.backward()
      optim.step()
      sched.step()
      r_loss += float(loss.detach().item())
      n_st += 1

    ev = evaluate_orient_model(model, val_loader, device)
    d_ev = evaluate_orient_model(model, dir_val_loader, device) if dir_val_loader is not None else None
    ep_sec = round(float(time.perf_counter() - ep_t0), 2)
    avg_loss = round(r_loss / max(1, n_st), 4)
    score = (0.5 * d_ev["overall_acc_pct"] + 0.5 * ev["overall_acc_pct"]) if d_ev is not None else float(ev["overall_acc_pct"])
    ep_rec = {"direct_val": d_ev, "epoch": ep, "elapsed_sec": ep_sec, "score_acc_pct": round(score, 2), "train_loss": avg_loss, **ev}
    history.append(ep_rec)
    dir_str = f" | direct_acc={d_ev['overall_acc_pct']}% (loss={d_ev['val_loss']})" if d_ev is not None else ""
    print(f"[orient] Epoch {ep}/{epochs}: loss={avg_loss} | global_acc={ev['overall_acc_pct']}%{dir_str} | {ep_sec}s", flush=True)

    if score > best_score:
      best_score = float(score)
      best_eval = dict(ep_rec)
      ckpt = {"arch": "resnet18", "best_acc_pct": best_score, "input_size": 160, "min_short": 56, "state_dict": model.state_dict()}
      torch.save(ckpt, os.path.join(out_dir, "orient_net.pt"))

  out_rep = {
    "best_acc_pct": best_score,
    "best_eval": best_eval,
    "elapsed_total_sec": round(float(time.perf_counter() - t0), 2),
    "history": history,
    "out_model_path": os.path.join(out_dir, "orient_net.pt"),
  }
  with open(os.path.join(out_dir, "orient_eval.json"), "w", encoding="utf-8") as fh:
    json.dump(out_rep, fh, indent=2)

  #Return statement
  return out_rep


def main():
  """CLI entrypoint training 360-degree `CartoOrientNet`."""
  vge.assert_standardised_runtime()
  gco.apply_workstation_compute_profile(12)
  parser = argparse.ArgumentParser(description="Train CartoOrientNet 4-way 360-degree crop orientation classifier.")
  parser.add_argument("--dataset", default=os.path.join(SVEA_ROOT, "tests/diagnostics/carto_trocr/dataset_v2"))
  parser.add_argument("--direct-gt-dir", default="")
  parser.add_argument("--direct-upsample", type=int, default=20)
  parser.add_argument("--init-ckpt", default="")
  parser.add_argument("--lr", type=float, default=-1.0)
  parser.add_argument("--out-model", default=os.path.join(SVEA_ROOT, ".agents/skills/population-regional-study/models/carto_orient_v1"))
  parser.add_argument("--epochs", type=int, default=4)
  parser.add_argument("--batch-size", type=int, default=128)
  parser.add_argument("--workers", type=int, default=4)
  args = parser.parse_args()

  opts = {
    "batch_size": args.batch_size,
    "direct_gt_dir": args.direct_gt_dir,
    "direct_upsample": args.direct_upsample,
    "epochs": args.epochs,
    "init_ckpt": args.init_ckpt,
    "num_workers": args.workers,
  }
  if args.lr > 0.0:
    opts["lr"] = float(args.lr)
  rep = train_orient_net(args.dataset, args.out_model, arg2_options=opts)
  print(json.dumps({k: v for k, v in rep.items() if k != "history"}, indent=2))


if __name__ == "__main__":
  main()
