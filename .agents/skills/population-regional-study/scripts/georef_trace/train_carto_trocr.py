"""Selective bfloat16 CUDA fine-tuning of CartoTrOCR (`microsoft/trocr-base-printed`) for historical cartography."""

import argparse
import json
import math
import os
import random
import sys
import time

import matplotlib
matplotlib.use("Agg")
import matplotlib.pyplot as plt
import numpy as np
from PIL import Image
import torch
from torch.utils.data import DataLoader, Dataset
from transformers import TrOCRProcessor, VisionEncoderDecoderModel, get_cosine_schedule_with_warmup

TRACE_DIR = os.path.dirname(os.path.abspath(__file__))
SVEA_ROOT = os.path.abspath(os.path.join(TRACE_DIR, "../../../../.."))
if TRACE_DIR not in sys.path:
  sys.path.insert(0, TRACE_DIR)

import georef_compute_opt as gco  # noqa: E402
import harbinger_trocr as htr  # noqa: E402
import verify_georef_env as vge  # noqa: E402


def levenshtein_chars(arg0_a, arg1_b):
  """Computes exact character Levenshtein edit distance cleanly without external C deps."""
  #Convert from parameters
  a = str(arg0_a)
  b = str(arg1_b)

  #Guard clauses
  if a == b:
    #Return statement
    return 0
  if not a:
    #Return statement
    return len(b)
  if not b:
    #Return statement
    return len(a)

  #Function body
  if len(a) < len(b):
    a, b = b, a
  prev = list(range(len(b) + 1))
  for ch_a in a:
    cur = [prev[0] + 1]
    for j, ch_b in enumerate(b):
      ins = cur[j] + 1
      dlt = prev[j + 1] + 1
      sub = prev[j] + (0 if ch_a == ch_b else 1)
      cur.append(min(ins, dlt, sub))
    prev = cur

  #Return statement
  return int(prev[-1])


class CartoOcrDataset(Dataset):
  """PyTorch dataset reading JSONL word/phrase crop pairs with optional upsampled jittered extras."""

  def __init__(self, arg0_jsonl_path, arg1_crops_dir, arg2_extra_specs=None):
    """Initialises dataset manifest rows across primary + optional extra JSONL/crops sources."""
    self.records = []

    def _add_source(arg_jp, arg_cd, arg_rep, arg_jit):
      with open(arg_jp, "r", encoding="utf-8") as fh:
        rows = []
        for raw in fh:
          s = raw.strip()
          if not s:
            continue
          r = json.loads(s)
          r["angle_true_deg"] = int(r.get("angle_true_deg", 0))
          r["image_path"] = os.path.join(str(arg_cd), r["image"])
          r["jitter"] = bool(arg_jit)
          rows.append(r)
        for _ in range(max(1, int(arg_rep))):
          self.records.extend(rows)

    _add_source(arg0_jsonl_path, arg1_crops_dir, 1, False)
    for jp_ex, cd_ex, rep_n, jit_b in (arg2_extra_specs or []):
      _add_source(jp_ex, cd_ex, rep_n, jit_b)

  def __len__(self):
    """Returns number of cropped samples."""
    return len(self.records)

  def __getitem__(self, arg0_idx):
    """Loads one RGB crop (auto-rectified by `angle_true_deg`) and ground-truth metadata."""
    rec = self.records[int(arg0_idx)]
    with Image.open(rec["image_path"]) as im:
      rgb = im.convert("RGB")
    ang_true = int(rec.get("angle_true_deg", 0)) % 360
    if ang_true != 0:
      rgb = rgb.rotate(ang_true, expand=True)
    if rec.get("jitter", False):
      rng_loc = random.Random()
      arr = np.array(rgb, dtype=np.float32)
      alpha = rng_loc.uniform(0.90, 1.10)
      beta = rng_loc.uniform(-10.0, 10.0)
      arr = np.clip(arr * alpha + beta, 0.0, 255.0).astype(np.uint8)
      tilt = rng_loc.uniform(-2.5, 2.5)
      if abs(tilt) > 0.6:
        med = np.median(np.concatenate([arr[0:2].reshape(-1, 3), arr[-2:].reshape(-1, 3)], axis=0), axis=0)
        fill_c = (int(med[0]), int(med[1]), int(med[2]))
        rgb = Image.fromarray(arr, mode="RGB").rotate(tilt, resample=Image.Resampling.BILINEAR, expand=True, fillcolor=fill_c)
      else:
        rgb = Image.fromarray(arr, mode="RGB")
    return {"category": rec.get("category", "other"), "image": rgb, "text": rec["text"]}


class CartoCollateFn:
  """Picklable batch collator for Windows spawn DataLoader workers."""

  def __init__(self, arg0_processor, arg1_max_label_len=40):
    """Stores TrOCRProcessor and maximum token length."""
    self.max_len = max(12, int(arg1_max_label_len))
    self.processor = arg0_processor

  def __call__(self, arg0_batch):
    """Encodes pixel values and `-100`-masked decoder labels for one batch."""
    images = [b["image"] for b in arg0_batch]
    texts = [b["text"] for b in arg0_batch]
    cats = [b["category"] for b in arg0_batch]
    pix = self.processor(images=images, return_tensors="pt").pixel_values
    tok = self.processor.tokenizer(
      texts,
      padding="longest",
      truncation=True,
      max_length=self.max_len,
      return_tensors="pt",
    ).input_ids
    labels = tok.masked_fill(tok == self.processor.tokenizer.pad_token_id, -100)
    return {"categories": cats, "labels": labels, "pixel_values": pix, "texts": texts}


def _make_collate_fn(arg0_processor, arg1_max_label_len=40):
  """Builds picklable batch collator encoding pixel values and `-100`-masked decoder labels."""
  return CartoCollateFn(arg0_processor, arg1_max_label_len)


def _configure_trocr_tokens_and_freezing(arg0_model, arg1_processor):
  """Configures special token IDs for `transformers 5.x` and freezes lower ViT blocks `0..5`."""
  #Convert from parameters
  model = arg0_model
  proc = arg1_processor

  #Function body
  cls_id = int(proc.tokenizer.cls_token_id)
  eos_id = int(proc.tokenizer.sep_token_id)
  pad_id = int(proc.tokenizer.pad_token_id)

  model.config.decoder_start_token_id = cls_id
  model.config.pad_token_id = pad_id
  model.config.eos_token_id = eos_id
  model.config.vocab_size = int(model.config.decoder.vocab_size)
  model.config.use_cache = False

  model.generation_config.decoder_start_token_id = cls_id
  model.generation_config.pad_token_id = pad_id
  model.generation_config.eos_token_id = eos_id
  model.generation_config.max_new_tokens = 32
  model.generation_config.num_beams = 1
  model.generation_config.no_repeat_ngram_size = 0

  #Freeze ViT patch embeddings, pooler & encoder layers 0..5, train layers 6..11 + proj + full decoder
  for p in model.encoder.embeddings.parameters():
    p.requires_grad = False
  enc_layers = getattr(model.encoder, "layers", None)
  if enc_layers is None and hasattr(model.encoder, "encoder"):
    enc_layers = getattr(model.encoder.encoder, "layer", [])
  for idx_l in range(min(6, len(enc_layers or []))):
    for p in enc_layers[idx_l].parameters():
      p.requires_grad = False
  if hasattr(model.encoder, "pooler") and model.encoder.pooler is not None:
    for p in model.encoder.pooler.parameters():
      p.requires_grad = False

  enc_params = []
  dec_params = []
  for name, p in model.named_parameters():
    if not p.requires_grad:
      continue
    if name.startswith("encoder.") or name.startswith("enc_to_dec_proj."):
      enc_params.append(p)
    else:
      dec_params.append(p)

  #Return statement
  return enc_params, dec_params


@torch.inference_mode()
def evaluate_split(arg0_model, arg1_processor, arg2_loader, arg3_device):
  """Evaluates token Cross-Entropy validation loss (`val_loss`), CER, and exact word match accuracy."""
  #Convert from parameters
  device = arg3_device
  loader = arg2_loader
  model = arg0_model
  proc = arg1_processor

  #Declare local instance variables.
  ce_fn = torch.nn.CrossEntropyLoss(ignore_index=-100, reduction="sum")
  exact = 0
  loss_sum = 0.0
  loss_toks = 0
  per_cat = {}
  total = 0
  total_chars = 0
  total_edits = 0

  #Function body
  model.eval()
  model_dtype = next(model.parameters()).dtype
  for batch in loader:
    pv = batch["pixel_values"].to(device=device, dtype=model_dtype, non_blocking=True)
    lbl = batch["labels"].to(device=device, non_blocking=True)
    model.config.use_cache = False
    with torch.amp.autocast("cuda", dtype=torch.bfloat16):
      out = model(pixel_values=pv, labels=lbl)
      loss_sum += float(ce_fn(out.logits.float().reshape(-1, out.logits.size(-1)), lbl.reshape(-1)).item())
      loss_toks += int((lbl != -100).sum().item())
    model.config.use_cache = True
    with torch.amp.autocast("cuda", dtype=torch.bfloat16):
      gen_ids = model.generate(
        pv,
        decoder_start_token_id=int(proc.tokenizer.cls_token_id),
        eos_token_id=int(proc.tokenizer.sep_token_id),
        max_new_tokens=32,
        no_repeat_ngram_size=0,
        num_beams=1,
        pad_token_id=int(proc.tokenizer.pad_token_id),
        use_cache=True,
      )
    preds = proc.batch_decode(gen_ids, skip_special_tokens=True)
    for pred, gt, cat in zip(preds, batch["texts"], batch["categories"]):
      p_s = pred.strip()
      g_s = gt.strip()
      ed = levenshtein_chars(p_s, g_s)
      total_edits += ed
      total_chars += max(1, len(g_s))
      total += 1
      if p_s == g_s:
        exact += 1
      st = per_cat.setdefault(cat, {"chars": 0, "edits": 0, "exact": 0, "n": 0})
      st["n"] += 1
      st["edits"] += ed
      st["chars"] += max(1, len(g_s))
      if p_s == g_s:
        st["exact"] += 1

  cat_summary = {
    k: {
      "cer_pct": round(100.0 * float(v["edits"]) / float(max(1, v["chars"])), 2),
      "exact_pct": round(100.0 * float(v["exact"]) / float(max(1, v["n"])), 2),
      "n": int(v["n"]),
    }
    for k, v in sorted(per_cat.items())
  }

  #Return statement
  return {
    "cer_pct": round(100.0 * float(total_edits) / float(max(1, total_chars)), 2),
    "exact_pct": round(100.0 * float(exact) / float(max(1, total)), 2),
    "n": int(total),
    "per_category": cat_summary,
    "val_loss": round(loss_sum / float(max(1, loss_toks)), 4),
  }


def _plot_training_curves(arg0_history, arg1_out_png):
  """Plots training/validation CE loss, CER, and exact accuracy curves across epochs."""
  #Convert from parameters
  hist = list(arg0_history or [])
  out_png = str(arg1_out_png)
  if not hist:
    return

  #Function body
  epochs = [h["epoch"] for h in hist]
  tr_loss = [h["train_loss"] for h in hist]
  his_cer = [h["val_hisatlas"]["cer_pct"] for h in hist]
  syn_cer = [h["val_synth"]["cer_pct"] for h in hist]
  his_acc = [h["val_hisatlas"]["exact_pct"] for h in hist]
  syn_acc = [h["val_synth"]["exact_pct"] for h in hist]
  has_dir = bool(hist[0].get("val_direct_gt"))

  fig, axes = plt.subplots(1, 3, figsize=(16.5, 4.6), dpi=140)
  axes[0].plot(epochs, tr_loss, marker="o", color="#225588", lw=2, label="Train Loss")
  if has_dir:
    dir_loss = [h["val_direct_gt"]["val_loss"] for h in hist]
    his_loss = [h["val_hisatlas"]["val_loss"] for h in hist]
    axes[0].plot(epochs, dir_loss, marker="D", color="#b2182b", lw=2, label="Val Direct GT Loss")
    axes[0].plot(epochs, his_loss, marker="^", color="#1b7837", lw=1.6, linestyle="--", label="Val Hisatlas Loss")
  axes[0].set_title("Cross-Entropy Loss")
  axes[0].set_xlabel("Epoch")
  axes[0].legend(fontsize=8)
  axes[0].grid(alpha=0.25)

  axes[1].plot(epochs, his_cer, marker="o", color="#1b7837", lw=2, label="Val Hisatlas CER %")
  axes[1].plot(epochs, syn_cer, marker="s", color="#d95f02", lw=2, label="Val Synth CER %")
  if has_dir:
    dir_cer = [h["val_direct_gt"]["cer_pct"] for h in hist]
    axes[1].plot(epochs, dir_cer, marker="D", color="#b2182b", lw=2, label="Val Direct GT CER %")
  axes[1].set_title("Validation CER (%) — Lower is Better")
  axes[1].set_xlabel("Epoch")
  axes[1].legend(fontsize=8)
  axes[1].grid(alpha=0.25)

  axes[2].plot(epochs, his_acc, marker="o", color="#1b7837", lw=2, label="Val Hisatlas Exact %")
  axes[2].plot(epochs, syn_acc, marker="s", color="#d95f02", lw=2, label="Val Synth Exact %")
  if has_dir:
    dir_acc = [h["val_direct_gt"]["exact_pct"] for h in hist]
    axes[2].plot(epochs, dir_acc, marker="D", color="#b2182b", lw=2, label="Val Direct GT Exact %")
  axes[2].set_title("Exact Word Match (%)")
  axes[2].set_xlabel("Epoch")
  axes[2].legend(fontsize=8)
  axes[2].grid(alpha=0.25)

  plt.tight_layout()
  os.makedirs(os.path.dirname(os.path.abspath(out_png)), exist_ok=True)
  plt.savefig(out_png)
  plt.close(fig)


def train_carto_trocr(arg0_dataset_dir, arg1_out_model_dir, arg2_diag_dir, arg3_options=None):
  """Runs selective bfloat16 fine-tuning on CUDA and saves best checkpoint by objective validation score."""
  #Convert from parameters
  dataset_dir = str(arg0_dataset_dir)
  diag_dir = str(arg2_diag_dir)
  options = dict(arg3_options or {})
  out_model_dir = str(arg1_out_model_dir)

  #Initialise options
  base_model = str(options.get("base_model") or "microsoft/trocr-base-printed")
  batch_size = max(8, int(options.get("batch_size", 32)))
  direct_gt_dir = str(options.get("direct_gt_dir") or "").strip()
  direct_upsample = max(1, int(options.get("direct_upsample", 20)))
  epochs = max(1, int(options.get("epochs", 3)))
  label_smoothing = max(0.0, min(0.25, float(options.get("label_smoothing", 0.05))))
  lr_scale = max(0.05, float(options.get("lr_scale", 1.0)))
  num_workers = max(0, int(options.get("num_workers", 4)))

  #Guard clauses
  if not torch.cuda.is_available():
    raise RuntimeError("CUDA GPU required for CartoTrOCR fine-tuning.")

  #Declare local instance variables.
  crops_dir = os.path.join(dataset_dir, "crops")
  device = torch.device("cuda")
  t0 = time.perf_counter()

  #Function body
  print(f"[train] Loading {base_model} on {torch.cuda.get_device_name(0)} ...", flush=True)
  processor = htr.load_trocr_processor(base_model)
  model = VisionEncoderDecoderModel.from_pretrained(base_model).to(device)
  enc_params, dec_params = _configure_trocr_tokens_and_freezing(model, processor)
  n_trainable = sum(p.numel() for p in enc_params) + sum(p.numel() for p in dec_params)
  n_total = sum(p.numel() for p in model.parameters())
  print(f"[train] Trainable params: {n_trainable:,} / {n_total:,} ({100.0 * n_trainable / n_total:.1f}%)", flush=True)

  extra_specs = []
  vd_loader = None
  dl_kw = {"num_workers": num_workers, "pin_memory": True}
  if num_workers > 0:
    dl_kw["persistent_workers"] = True
  collate_fn = _make_collate_fn(processor, 44)

  if direct_gt_dir and os.path.exists(os.path.join(direct_gt_dir, "train_direct_gt.jsonl")):
    dir_crops = os.path.join(direct_gt_dir, "crops")
    extra_specs.append((os.path.join(direct_gt_dir, "train_direct_gt.jsonl"), dir_crops, direct_upsample, True))
    ds_val_dir = CartoOcrDataset(os.path.join(direct_gt_dir, "val_direct_gt.jsonl"), dir_crops)
    vd_loader = DataLoader(ds_val_dir, batch_size=min(64, batch_size * 2), shuffle=False, collate_fn=collate_fn, **dl_kw)

  ds_train = CartoOcrDataset(os.path.join(dataset_dir, "train.jsonl"), crops_dir, extra_specs)
  ds_val_his = CartoOcrDataset(os.path.join(dataset_dir, "val_hisatlas.jsonl"), crops_dir)
  ds_val_syn = CartoOcrDataset(os.path.join(dataset_dir, "val_synth.jsonl"), crops_dir)

  tr_loader = DataLoader(ds_train, batch_size=batch_size, shuffle=True, collate_fn=collate_fn, drop_last=False, **dl_kw)
  vh_loader = DataLoader(ds_val_his, batch_size=min(64, batch_size * 2), shuffle=False, collate_fn=collate_fn, **dl_kw)
  vs_loader = DataLoader(ds_val_syn, batch_size=min(64, batch_size * 2), shuffle=False, collate_fn=collate_fn, **dl_kw)

  optim = torch.optim.AdamW(
    [
      {"lr": 1.0e-5 * lr_scale, "params": enc_params},
      {"lr": 3.0e-5 * lr_scale, "params": dec_params},
    ],
    weight_decay=0.02,
  )
  ce_loss_fn = torch.nn.CrossEntropyLoss(ignore_index=-100, label_smoothing=label_smoothing)
  total_steps = max(1, len(tr_loader) * epochs)
  sched = get_cosine_schedule_with_warmup(optim, num_warmup_steps=max(10, int(0.10 * total_steps)), num_training_steps=total_steps)

  best_cer = 1e9
  history = []
  os.makedirs(out_model_dir, exist_ok=True)
  os.makedirs(diag_dir, exist_ok=True)

  #Epoch 0 pre-training validation baseline
  z_his = evaluate_split(model, processor, vh_loader, device)
  z_syn = evaluate_split(model, processor, vs_loader, device)
  z_dir = evaluate_split(model, processor, vd_loader, device) if vd_loader is not None else None
  z_dir_str = f" | DirectGT CER={z_dir['cer_pct']}% Exact={z_dir['exact_pct']}% Loss={z_dir['val_loss']}" if z_dir else ""
  print(f"[train] Epoch 0 (Init): Hisatlas CER={z_his['cer_pct']}% | Synth CER={z_syn['cer_pct']}%{z_dir_str}", flush=True)

  for ep in range(1, epochs + 1):
    ep_t0 = time.perf_counter()
    model.train()
    model.config.use_cache = False
    running_loss = 0.0
    steps_ep = 0

    for st_idx, batch in enumerate(tr_loader, start=1):
      pv = batch["pixel_values"].to(device, non_blocking=True)
      lbl = batch["labels"].to(device, non_blocking=True)
      optim.zero_grad(set_to_none=True)
      with torch.amp.autocast("cuda", dtype=torch.bfloat16):
        out = model(pixel_values=pv, labels=lbl)
        if label_smoothing > 0.0:
          loss = ce_loss_fn(out.logits.reshape(-1, out.logits.size(-1)), lbl.reshape(-1))
        else:
          loss = out.loss
      loss.backward()
      torch.nn.utils.clip_grad_norm_(enc_params + dec_params, 1.0)
      optim.step()
      sched.step()
      running_loss += float(loss.detach().item())
      steps_ep += 1
      if st_idx % 200 == 0 or st_idx == len(tr_loader):
        print(f"  [ep {ep}/{epochs}] step {st_idx}/{len(tr_loader)} loss={running_loss / steps_ep:.4f}", flush=True)

    avg_loss = round(running_loss / max(1, steps_ep), 4)
    val_h = evaluate_split(model, processor, vh_loader, device)
    val_s = evaluate_split(model, processor, vs_loader, device)
    val_d = evaluate_split(model, processor, vd_loader, device) if vd_loader is not None else None
    if val_d is not None:
      comb_cer = round(0.40 * val_d["cer_pct"] + 0.30 * val_h["cer_pct"] + 0.30 * val_s["cer_pct"], 3)
    else:
      comb_cer = round(0.5 * (val_h["cer_pct"] + val_s["cer_pct"]), 3)
    ep_sec = round(float(time.perf_counter() - ep_t0), 2)

    ep_rec = {
      "combined_cer_pct": comb_cer,
      "elapsed_sec": ep_sec,
      "epoch": ep,
      "train_loss": avg_loss,
      "val_hisatlas": val_h,
      "val_synth": val_s,
    }
    if val_d is not None:
      ep_rec["val_direct_gt"] = val_d
    history.append(ep_rec)
    dir_msg = f" | DirectGT CER={val_d['cer_pct']}% ({val_d['exact_pct']}%, loss={val_d['val_loss']})" if val_d else ""
    print(f"[train] Epoch {ep}: loss={avg_loss} | Hisatlas={val_h['cer_pct']}% ({val_h['exact_pct']}%) | Synth={val_s['cer_pct']}% ({val_s['exact_pct']}%){dir_msg} | comb={comb_cer}% | {ep_sec}s", flush=True)

    if comb_cer < best_cer:
      best_cer = comb_cer
      model.save_pretrained(out_model_dir)
      processor.save_pretrained(out_model_dir)
      print(f"[train]   -> Saved new best checkpoint ({comb_cer}%) to {out_model_dir}", flush=True)

  curves_png = os.path.join(diag_dir, "training_curves.png")
  _plot_training_curves(history, curves_png)
  hist_out = {
    "base_model": base_model,
    "best_combined_cer_pct": best_cer,
    "curves_png": curves_png,
    "elapsed_total_sec": round(float(time.perf_counter() - t0), 2),
    "epoch0_init": {"val_direct_gt": z_dir, "val_hisatlas": z_his, "val_synth": z_syn},
    "epochs": history,
    "out_model_dir": out_model_dir,
  }
  with open(os.path.join(diag_dir, "training_history.json"), "w", encoding="utf-8") as fh:
    json.dump(hist_out, fh, indent=2, ensure_ascii=False)

  #Return statement
  return hist_out


def main():
  """CLI entrypoint running CartoTrOCR selective bfloat16 fine-tuning."""
  vge.assert_standardised_runtime()
  gco.apply_workstation_compute_profile(12)
  parser = argparse.ArgumentParser(description="Fine-tune CartoTrOCR on historical cartography dataset.")
  parser.add_argument("--base-model", default="microsoft/trocr-base-printed")
  parser.add_argument("--dataset", default=os.path.join(SVEA_ROOT, "tests/diagnostics/carto_trocr/dataset"))
  parser.add_argument("--direct-gt-dir", default="")
  parser.add_argument("--direct-upsample", type=int, default=20)
  parser.add_argument("--out-model", default=os.path.join(SVEA_ROOT, ".agents/skills/population-regional-study/models/carto_trocr_v1"))
  parser.add_argument("--diag-dir", default=os.path.join(SVEA_ROOT, "tests/diagnostics/carto_trocr"))
  parser.add_argument("--epochs", type=int, default=3)
  parser.add_argument("--batch-size", type=int, default=32)
  parser.add_argument("--label-smoothing", type=float, default=0.05)
  parser.add_argument("--lr-scale", type=float, default=1.0)
  parser.add_argument("--workers", type=int, default=4)
  args = parser.parse_args()

  summary = train_carto_trocr(
    args.dataset, args.out_model, args.diag_dir,
    arg3_options={
      "base_model": args.base_model,
      "batch_size": args.batch_size,
      "direct_gt_dir": args.direct_gt_dir,
      "direct_upsample": args.direct_upsample,
      "epochs": args.epochs,
      "label_smoothing": args.label_smoothing,
      "lr_scale": args.lr_scale,
      "num_workers": args.workers,
    },
  )
  print(json.dumps({k: v for k, v in summary.items() if k != "epochs"}, indent=2, ensure_ascii=False))


if __name__ == "__main__":
  main()
