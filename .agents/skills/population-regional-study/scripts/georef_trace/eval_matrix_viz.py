"""Evaluation & matrix visualisation utilities (8x4 real and 8x8 synthetic) for Harbinger-Next CartoSegNet."""

import math
import os
import re

import cv2
import numpy as np
from PIL import Image, ImageDraw, ImageFont
from scipy import ndimage

import cartosegnet_model as csm


def evaluate_ground_truth(arg0_gt, arg1_pred):
  """Computes region-matched GT mIoU, pixel accuracy, and 2-px interior boundary F1 -> balanced `gt_score`."""
  #Convert from parameters
  gt = arg0_gt
  pred = arg1_pred

  #Declare local instance variables.
  land = gt > 0
  uids = [int(v) for v in np.unique(gt) if v > 0]
  if not uids or not np.any(land):
    #Return statement
    return {"acc": 1.0, "bf1": 1.0, "gt_score": 1.0, "miou": 1.0}

  correct = 0
  ious = []
  total = int(np.count_nonzero(land))
  for uid in uids:
    gm = gt == uid
    pm = pred == uid
    inter = int(np.count_nonzero(gm & pm))
    union = int(np.count_nonzero(gm | pm))
    correct += inter
    ious.append(float(inter) / max(1, union))
  miou = float(np.mean(ious))
  acc = float(correct) / max(1, total)

  ge = np.zeros_like(land)
  ge[:, :-1] |= (gt[:, :-1] != gt[:, 1:]) & (gt[:, :-1] > 0) & (gt[:, 1:] > 0)
  ge[:-1, :] |= (gt[:-1, :] != gt[1:, :]) & (gt[:-1, :] > 0) & (gt[1:, :] > 0)

  pe = np.zeros_like(land)
  pe[:, :-1] |= (pred[:, :-1] != pred[:, 1:]) & (pred[:, :-1] > 0) & (pred[:, 1:] > 0)
  pe[:-1, :] |= (pred[:-1, :] != pred[1:, :]) & (pred[:-1, :] > 0) & (pred[1:, :] > 0)

  if np.any(ge) and np.any(pe):
    dp = ndimage.distance_transform_edt(~pe)[ge]
    dg = ndimage.distance_transform_edt(~ge)[pe]
    b_rec = float(np.mean(dp <= 2.0))
    b_prec = float(np.mean(dg <= 2.0))
    bf1 = (2.0 * b_rec * b_prec) / max(1e-9, b_rec + b_prec)
  elif not np.any(ge) and not np.any(pe):
    bf1 = 1.0
  else:
    bf1 = 0.0

  gt_score = 0.45 * miou + 0.35 * acc + 0.20 * bf1

  #Return statement
  return {
    "acc": round(acc, 4),
    "bf1": round(bf1, 4),
    "gt_score": round(gt_score, 4),
    "miou": round(miou, 4),
  }


def evaluate_bench_samples(arg0_bench_samples, arg1_model, arg2_device):
  """Evaluates CartoSegNet + solver across held-out benchmark samples and returns summary + predictions."""
  #Convert from parameters
  bench_samples = arg0_bench_samples
  dev = arg2_device
  model = arg1_model

  #Declare local instance variables.
  per_bucket = {}
  per_source = {}
  preds = []
  scores = []

  model.eval()
  for bi, (b_rgb, b_gt, _, _, b_meta) in enumerate(bench_samples):
    seed_units = []
    for uid in [int(v) for v in np.unique(b_gt) if v > 0]:
      er = cv2.erode((b_gt == uid).astype(np.uint8), np.ones((5, 5), dtype=np.uint8)) > 0
      ys_e, xs_e = np.where(er if np.any(er) else (b_gt == uid))
      step_k = max(1, len(ys_e) // 4)
      pts = [[float(xs_e[k]), float(ys_e[k])] for k in range(len(ys_e) // 6, len(ys_e), step_k)][:3]
      if not pts:
        pts = [[float(xs_e[len(xs_e) // 2]), float(ys_e[len(ys_e) // 2])]]
      seed_units.append({"id": uid, "name": b_meta["names"].get(uid, str(uid)), "seeds": pts})
    has_unr = bool(b_meta.get("has_unruled_exterior", False))
    if has_unr and np.any(b_gt == 0):
      er0 = cv2.erode((b_gt == 0).astype(np.uint8), np.ones((11, 11), dtype=np.uint8)) > 0
      ys0, xs0 = np.where(er0 if np.any(er0) else (b_gt == 0))
      if len(ys0) > 0:
        step0 = max(1, len(ys0) // 6)
        pts0 = [[float(xs0[k]), float(ys0[k])] for k in range(len(ys0) // 10, len(ys0), step0)][:5]
        seed_units.append({"background_blocker": True, "id": 0, "name": "Exterior", "seeds": pts0})
      land_eval = np.ones(b_gt.shape, dtype=bool)
    else:
      land_eval = b_gt > 0
    pred, _, _ = csm.solve_regions_with_cartosegnet(b_rgb, land_eval, seed_units, model, arg4_device=dev)
    ev = evaluate_ground_truth(b_gt, pred)
    ev["id"] = b_meta.get("id", f"sample_{bi:02d}")
    ev["proj"] = b_meta.get("proj", "")
    ev["sample_idx"] = bi
    ev["source"] = b_meta.get("source", "synthetic")
    ev["style"] = b_meta["style"]
    preds.append(pred)
    scores.append(ev)
    per_bucket.setdefault(b_meta["style"], []).append(ev["gt_score"])
    per_source.setdefault(ev["source"], []).append(ev["gt_score"])

  mean_s = float(np.mean([x["gt_score"] for x in scores]))
  min_s = float(np.min([x["gt_score"] for x in scores]))
  mean_miou = float(np.mean([x["miou"] for x in scores]))
  mean_bf1 = float(np.mean([x["bf1"] for x in scores]))

  #Return statement
  return scores, per_bucket, per_source, preds, mean_s, min_s, mean_miou, mean_bf1


def render_bench_matrices(
  arg0_bench_samples,
  arg1_preds,
  arg2_scores,
  arg3_out_dir,
  arg4_log_path="",
  arg5_fonts=None,
  arg6_prefix="bench32",
  arg7_cols=8,
):
  """Renders 8x4 or 8x8 blended-alignment matrix, border-diff matrix, and training curves PNGs."""
  #Convert from parameters
  bench_samples = arg0_bench_samples
  cols = max(1, int(arg7_cols))
  fonts = arg5_fonts or []
  log_path = str(arg4_log_path or "")
  out_dir = os.path.abspath(str(arg3_out_dir))
  preds = arg1_preds
  prefix = str(arg6_prefix or "bench32")
  scores = arg2_scores

  #Guard clauses
  if not bench_samples or not preds:
    #Return statement
    return []

  #Declare local instance variables.
  os.makedirs(out_dir, exist_ok=True)
  n_samp = len(bench_samples)
  rows = max(1, math.ceil(n_samp / float(cols)))
  cell_sz = 512 if n_samp > 32 else 640
  ch = cell_sz
  cw = cell_sz
  hdr_h = 34 if cell_sz <= 512 else 36
  pad = 8
  title_h = 56
  total_w = cols * cw + (cols + 1) * pad
  total_h = title_h + rows * (ch + hdr_h) + (rows + 1) * pad

  font_bold = r"C:\Windows\Fonts\arialbd.ttf"
  font_reg = fonts[0] if fonts else r"C:\Windows\Fonts\arial.ttf"
  try:
    title_font = ImageFont.truetype(font_bold if os.path.exists(font_bold) else font_reg, 22 if cell_sz <= 512 else 24)
    cell_font = ImageFont.truetype(font_bold if os.path.exists(font_bold) else font_reg, 13 if cell_sz <= 512 else 15)
  except Exception:
    title_font = ImageFont.load_default()
    cell_font = ImageFont.load_default()

  palette = np.array([
    [31, 119, 180], [255, 127, 14], [44, 160, 44], [214, 39, 40], [148, 103, 189],
    [140, 86, 75], [227, 119, 194], [127, 127, 127], [188, 189, 34], [23, 190, 207],
    [174, 199, 232], [255, 187, 120], [152, 223, 138], [255, 152, 150], [197, 176, 213],
    [196, 156, 148], [247, 182, 210], [199, 199, 199], [219, 219, 141], [158, 218, 229],
  ], dtype=np.float32)

  mean_s = float(np.mean([x["gt_score"] for x in scores]))
  min_s = float(np.min([x["gt_score"] for x in scores]))
  mean_miou = float(np.mean([x["miou"] for x in scores]))
  mean_bf1 = float(np.mean([x["bf1"] for x in scores]))
  fmt_eu = lambda v: f"{v * 100.0:.2f}%".replace(".", ",")
  fmt_eu1 = lambda v: f"{v * 100.0:.1f}%".replace(".", ",")

  sheet_blend = Image.new("RGB", (total_w, total_h), (18, 22, 28))
  sheet_diff = Image.new("RGB", (total_w, total_h), (18, 22, 28))
  draw_b = ImageDraw.Draw(sheet_blend)
  draw_d = ImageDraw.Draw(sheet_diff)
  grid_lbl = f"{cols}x{rows}"
  draw_b.text((pad, 14), f"Harbinger-Next CartoSegNet — {n_samp} Held-Out Maps ({grid_lbl} Blended Alignment) | Mean GT: {fmt_eu(mean_s)} | Min: {fmt_eu(min_s)} | mIoU: {fmt_eu(mean_miou)} | bF1: {fmt_eu(mean_bf1)}", fill=(235, 242, 248), font=title_font)
  draw_d.text((pad, 14), f"Harbinger-Next CartoSegNet — {grid_lbl} Border Diff (Green = Match <=2px | Red = Shifted/False | Cyan = Missed GT) | 2px bF1: {fmt_eu(mean_bf1)}", fill=(235, 242, 248), font=title_font)

  k2 = np.ones((2, 2), dtype=np.uint8)
  k3 = np.ones((3, 3), dtype=np.uint8)
  for bi, ((b_rgb, b_gt, _, _, b_meta), pred, ev) in enumerate(zip(bench_samples, preds, scores)):
    row, col = bi // cols, bi % cols
    x0, y0 = pad + col * (cw + pad), title_h + pad + row * (ch + hdr_h + pad)
    sh, sw = b_rgb.shape[:2]
    land = b_gt > 0

    blend = b_rgb.astype(np.float32).copy()
    fg = pred > 0
    if np.any(fg):
      blend[fg] = 0.80 * blend[fg] + 0.20 * palette[(pred[fg] - 1) % len(palette)]
    blend_u8 = np.clip(blend, 0, 255).astype(np.uint8)

    pe = np.zeros((sh, sw), dtype=bool)
    pe[:, :-1] |= (pred[:, :-1] != pred[:, 1:]) & (pred[:, :-1] > 0) & (pred[:, 1:] > 0)
    pe[:-1, :] |= (pred[:-1, :] != pred[1:, :]) & (pred[:-1, :] > 0) & (pred[1:, :] > 0)
    blend_u8[pe] = (225, 22, 28)
    if np.any(~land):
      blend_u8[land & (~(cv2.erode(land.astype(np.uint8), k3) > 0))] = (24, 30, 38)

    diff_u8 = np.clip(b_rgb.astype(np.float32) * 0.42, 0, 255).astype(np.uint8)
    ge = np.zeros((sh, sw), dtype=bool)
    ge[:, :-1] |= (b_gt[:, :-1] != b_gt[:, 1:]) & (b_gt[:, :-1] > 0) & (b_gt[:, 1:] > 0)
    ge[:-1, :] |= (b_gt[:-1, :] != b_gt[1:, :]) & (b_gt[:-1, :] > 0) & (b_gt[1:, :] > 0)
    if np.any(ge) or np.any(pe):
      dp = ndimage.distance_transform_edt(~pe) if np.any(pe) else np.full((sh, sw), 99.0, dtype=np.float32)
      dg = ndimage.distance_transform_edt(~ge) if np.any(ge) else np.full((sh, sw), 99.0, dtype=np.float32)
      diff_u8[cv2.dilate((pe & (dg <= 2.0)).astype(np.uint8), k2) > 0] = (0, 232, 96)
      diff_u8[cv2.dilate((pe & (dg > 2.0)).astype(np.uint8), k2) > 0] = (255, 36, 96)
      diff_u8[cv2.dilate((ge & (dp > 2.0)).astype(np.uint8), k2) > 0] = (0, 215, 255)

    for img_src, sheet_dst in ((blend_u8, sheet_blend), (diff_u8, sheet_diff)):
      if (sh, sw) == (ch, cw):
        cell_u8 = img_src
      else:
        sc = min(float(cw) / float(sw), float(ch) / float(sh))
        nw, nh = max(1, int(round(sw * sc))), max(1, int(round(sh * sc)))
        resized = cv2.resize(img_src, (nw, nh), interpolation=cv2.INTER_AREA if sc < 1.0 else cv2.INTER_LINEAR)
        cell_u8 = np.full((ch, cw, 3), 18, dtype=np.uint8)
        oy, ox = (ch - nh) // 2, (cw - nw) // 2
        cell_u8[oy:oy + nh, ox:ox + nw] = resized
      sheet_dst.paste(Image.fromarray(cell_u8, mode="RGB"), (x0, y0 + hdr_h))

    if "id" in b_meta and b_meta.get("source", "synthetic") != "synthetic":
      src_s = {"wikipedia": "WIKI", "google_maps_images": "GMAP", "local_svea": "SVEA", "rumsey_pcl": "RPCL"}.get(b_meta["source"], b_meta["source"][:4].upper())
      lbl_id = f"{src_s}:{str(b_meta['id'])[:16]}"
    else:
      proj_s = str(b_meta.get("proj") or "eqc")
      lbl_id = f"#{bi:02d} {proj_s}/{b_meta['style'].replace('_', ' ')[:12]}"
    hdr_txt = f"{lbl_id} | GT {fmt_eu1(ev['gt_score'])} | bF1 {fmt_eu1(ev['bf1'])}"
    hdr_col = (125, 245, 165) if ev["gt_score"] >= 0.95 else (255, 210, 102)
    for drw in (draw_b, draw_d):
      drw.rectangle([x0, y0, x0 + cw - 1, y0 + hdr_h - 1], fill=(28, 34, 44))
      drw.text((x0 + 8, y0 + 8), hdr_txt, fill=hdr_col, font=cell_font)

  blend_path = os.path.join(out_dir, f"{prefix}_alignment_matrix_{grid_lbl}.png")
  diff_path = os.path.join(out_dir, f"{prefix}_border_diff_matrix_{grid_lbl}.png")
  sheet_blend.save(blend_path, optimize=False)
  sheet_diff.save(diff_path, optimize=False)
  saved = [blend_path, diff_path]

  if log_path and os.path.exists(log_path):
    with open(log_path, "r", encoding="utf-8-sig", errors="ignore") as fh:
      txt = fh.read()
    ep_l, loss_v, ep_b, m_gt, min_gt, m_iou, m_bf1 = [], [], [], [], [], [], []
    pat = re.compile(r"\[ep\s+(\d+)/\d+\]\s+loss=([0-9.]+)(?:\s+bench\d+\s+mean_gt=([0-9.]+)\s+min_gt=([0-9.]+)\s+mIoU=([0-9.]+)\s+bF1=([0-9.]+))?")
    for m in pat.finditer(txt):
      ep_l.append(int(m.group(1)))
      loss_v.append(float(m.group(2)))
      if m.group(3):
        ep_b.append(int(m.group(1)))
        m_gt.append(float(m.group(3)) * 100.0)
        min_gt.append(float(m.group(4)) * 100.0)
        m_iou.append(float(m.group(5)) * 100.0)
        m_bf1.append(float(m.group(6)) * 100.0)
    if ep_l:
      import matplotlib
      matplotlib.use("Agg")
      import matplotlib.pyplot as plt
      fig, (ax1, ax2) = plt.subplots(1, 2, figsize=(12.0, 4.8), dpi=160)
      ax1.plot(ep_l, loss_v, marker="o", linewidth=2.2, color="#1f77b4", label="Combined BCE+Dice+Embed Loss")
      ax1.set_title(f"Training Loss Convergence (Epochs 1–{max(ep_l)})"); ax1.set_xlabel("Epoch"); ax1.set_ylabel("Loss")
      ax1.grid(True, alpha=0.3); ax1.legend(loc="upper right")
      if ep_b:
        ax2.plot(ep_b, m_gt, marker="o", linewidth=2.4, color="#2ca02c", label="Mean GT Score (%)")
        ax2.plot(ep_b, m_bf1, marker="s", linewidth=2.0, color="#17becf", label="2-px Boundary F1 (%)")
        ax2.plot(ep_b, m_iou, marker="^", linewidth=2.0, color="#9467bd", label="mIoU (%)")
        ax2.plot(ep_b, min_gt, marker="d", linewidth=2.0, color="#ff7f0e", label="Min Sample GT (%)")
        ax2.axhline(95.0, color="#d62728", linestyle="--", linewidth=1.4, label="95% Stop-Order Target")
        ax2.axhline(90.0, color="#7f7f7f", linestyle=":", linewidth=1.2, label="90% Sample Floor")
        ax2.set_ylim(min(85.0, max(50.0, min(min_gt) - 3.0)), 100.5)
      ax2.set_title(f"Held-Out {n_samp}-Map Benchmark Scores"); ax2.set_xlabel("Epoch"); ax2.set_ylabel("Score (%)")
      ax2.grid(True, alpha=0.3); ax2.legend(loc="lower right", fontsize=8.5)
      fig.tight_layout()
      curve_path = os.path.join(out_dir, f"{prefix}_training_curves.png")
      fig.savefig(curve_path, dpi=160); plt.close(fig)
      saved.append(curve_path)

  for sp in saved:
    print(f"  saved {sp}", flush=True)

  #Return statement
  return saved
