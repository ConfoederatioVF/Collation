"""Head-to-head quantitative & 10-plate cross-corpus visual audit: EasyOCR vs Zero-Shot TrOCR vs CartoTrOCR."""

import argparse
import glob
import json
import math
import os
import sys
import time

import cv2
import numpy as np
from PIL import Image, ImageDraw, ImageFont, ImageOps
Image.MAX_IMAGE_PIXELS = None
import torch
from torch.utils.data import DataLoader

TRACE_DIR = os.path.dirname(os.path.abspath(__file__))
SVEA_ROOT = os.path.abspath(os.path.join(TRACE_DIR, "../../../../.."))
if TRACE_DIR not in sys.path:
  sys.path.insert(0, TRACE_DIR)

import georef_compute_opt as gco  # noqa: E402
import harbinger_trocr as htr  # noqa: E402
import trace_segmentation_core as tsc  # noqa: E402
import train_carto_trocr as tct  # noqa: E402
import verify_georef_env as vge  # noqa: E402


def _eval_easyocr_on_records(arg0_records, arg1_crops_dir, arg2_locales=None):
  """Evaluates EasyOCR recognition accuracy & CER on saved crop records."""
  #Convert from parameters
  crops_dir = str(arg1_crops_dir)
  locales = list(arg2_locales or ["de", "en"])
  records = list(arg0_records or [])

  #Declare local instance variables.
  exact = 0
  per_cat = {}
  reader = tsc._get_ocr_reader(locales)
  t0 = time.perf_counter()
  total = 0
  total_chars = 0
  total_edits = 0

  #Function body
  for rec in records:
    img_p = os.path.join(crops_dir, rec["image"])
    with Image.open(img_p) as im:
      arr = np.array(im.convert("RGB"), dtype=np.uint8)
    hits = reader.readtext(arr, width_ths=0.75, paragraph=False)
    pred = " ".join(str(t).strip() for _, t, _ in sorted(hits, key=lambda x: min(p[0] for p in x[0]))).strip() if hits else "<NOISE>"
    gt = str(rec["text"]).strip()
    cat = rec.get("category", "other")
    if gt == "<NOISE>":
      ed = 0 if (pred == "<NOISE>" or sum(c.isalnum() for c in pred) == 0) else len(pred)
      is_ex = (pred == "<NOISE>" or sum(c.isalnum() for c in pred) == 0)
    else:
      pred_cmp = "" if pred == "<NOISE>" else pred
      ed = tct.levenshtein_chars(pred_cmp, gt)
      is_ex = (pred_cmp == gt)
    total_edits += ed
    total_chars += max(1, len(gt))
    total += 1
    if is_ex:
      exact += 1
    st = per_cat.setdefault(cat, {"chars": 0, "edits": 0, "exact": 0, "n": 0})
    st["n"] += 1
    st["edits"] += ed
    st["chars"] += max(1, len(gt))
    if is_ex:
      st["exact"] += 1

  dt = max(0.01, float(time.perf_counter() - t0))
  #Return statement
  return {
    "cer_pct": round(100.0 * float(total_edits) / float(max(1, total_chars)), 2),
    "crops_per_sec": round(float(total) / dt, 1),
    "elapsed_sec": round(dt, 2),
    "exact_pct": round(100.0 * float(exact) / float(max(1, total)), 2),
    "n": int(total),
    "per_category": {
      k: {
        "cer_pct": round(100.0 * float(v["edits"]) / float(max(1, v["chars"])), 2),
        "exact_pct": round(100.0 * float(v["exact"]) / float(max(1, v["n"])), 2),
        "n": int(v["n"]),
      }
      for k, v in sorted(per_cat.items())
    },
  }


def _recognise_v2_pipeline_crops(arg0_crops_rgb, arg1_model_dir, arg2_orient_dir="", arg3_batch_size=64):
  """Runs full Harbinger v3.5.1 crop pipeline (`CartoOrientNet 360` + `CartoTrOCR v2` + gated `180`/`split` retry)."""
  crops = list(arg0_crops_rgb or [])
  if not crops:
    return []

  upright_crops, pred_qs, orient_confs = htr.rectify_crops_orientation_360(crops, arg2_orient_dir)
  preds = htr.recognise_crops_trocr(upright_crops, {"batch_size": arg3_batch_size, "model_dir": arg1_model_dir})

  parts_map = {}
  retry_crops = []
  verify_180_flags = []
  for idx, (crop_u, q_pred, o_conf, (txt, prob)) in enumerate(zip(upright_crops, pred_qs, orient_confs, preds)):
    ch_u, cw_u = crop_u.shape[:2]
    asp_u = float(cw_u) / float(max(1, ch_u))
    uncertain = (q_pred == 2 and (o_conf < 0.99 or prob < 0.94)) or (o_conf < 0.88) or (not htr._is_valid_text(txt)) or (prob < 0.35)
    verify_180_flags.append(bool(uncertain))
    if uncertain:
      retry_crops.append(np.ascontiguousarray(cv2.rotate(crop_u, cv2.ROTATE_180)))
      if 0.55 <= asp_u <= 1.85 and o_conf < 0.85:
        retry_crops.append(np.ascontiguousarray(cv2.rotate(crop_u, cv2.ROTATE_90_CLOCKWISE)))
        retry_crops.append(np.ascontiguousarray(cv2.rotate(crop_u, cv2.ROTATE_90_COUNTERCLOCKWISE)))
    parts = htr._try_split_multiline_crop(crop_u)
    if len(parts) >= 2:
      parts_map[idx] = parts
      retry_crops.extend(parts)

  best = [{"prob": float(p), "q_eff": int(q), "text": t} for q, (t, p) in zip(pred_qs, preds)]
  if retry_crops:
    retry_preds = htr.recognise_crops_trocr(retry_crops, {"batch_size": arg3_batch_size, "model_dir": arg1_model_dir})
    m_pos = 0
    for idx, (crop_u, q_pred, o_conf, (txt, prob)) in enumerate(zip(upright_crops, pred_qs, orient_confs, preds)):
      ch_u, cw_u = crop_u.shape[:2]
      asp_u = float(cw_u) / float(max(1, ch_u))
      if verify_180_flags[idx]:
        r_t, r_p = retry_preds[m_pos]
        m_pos += 1
        cur = best[idx]
        if q_pred == 2:
          if htr._is_valid_text(r_t) and ((not htr._is_valid_text(cur["text"])) or (float(r_p) >= float(cur["prob"]) - 0.04)):
            best[idx] = {"prob": float(r_p), "q_eff": 0, "text": r_t}
        else:
          min_gain = 0.03 if o_conf < 0.72 else 0.14
          if htr._is_valid_text(r_t) and ((not htr._is_valid_text(cur["text"])) or (float(cur["prob"]) < 0.35 and float(r_p) > float(cur["prob"]) + 0.05) or (len(r_t.strip()) >= 3 and float(r_p) > float(cur["prob"]) + min_gain)):
            best[idx] = {"prob": float(r_p), "q_eff": (q_pred + 2) % 4, "text": r_t}
        if 0.55 <= asp_u <= 1.85 and o_conf < 0.85:
          for q_step in (3, 1):
            r_t2, r_p2 = retry_preds[m_pos]
            m_pos += 1
            cur = best[idx]
            if htr._is_valid_text(r_t2) and ((not htr._is_valid_text(cur["text"])) or (len(r_t2.strip()) >= 3 and float(r_p2) > float(cur["prob"]) + 0.16)):
              best[idx] = {"prob": float(r_p2), "q_eff": (q_pred + q_step) % 4, "text": r_t2}
      parts = parts_map.get(idx)
      if parts:
        sub_res = retry_preds[m_pos:m_pos + len(parts)]
        m_pos += len(parts)
        kept_parts = [(t_p, p_p) for (t_p, p_p) in sub_res if htr._is_valid_text(t_p) and float(p_p) >= 0.45]
        if len(kept_parts) >= 2:
          joined = " ".join(t_p for (t_p, _) in kept_parts)
          mean_p = sum(float(p_p) for (_, p_p) in kept_parts) / float(len(kept_parts))
          cur = best[idx]
          if (not htr._is_valid_text(cur["text"])) or (len(kept_parts) > len(str(cur["text"] or "").split()) and mean_p >= 0.65) or (mean_p > float(cur["prob"]) + 0.04):
            best[idx] = {"prob": round(mean_p, 4), "q_eff": int(q_pred), "text": joined}
  return [(b["text"], b["prob"], b["q_eff"]) for b in best]


def _score_predictions(arg0_preds, arg1_gts, arg2_cats):
  """Scores string predictions vs ground truth and returns CER, exact match, and per-category breakdown."""
  total = 0
  exact = 0
  total_edits = 0
  total_chars = 0
  per_cat = {}
  for pred_raw, gt_raw, cat in zip(arg0_preds, arg1_gts, arg2_cats):
    pred = str(pred_raw or "").strip()
    gt = str(gt_raw or "").strip()
    if gt == "<NOISE>":
      is_ex = (pred == "<NOISE>" or sum(c.isalnum() for c in pred) == 0)
      ed = 0 if is_ex else len(pred)
    else:
      pred_cmp = "" if pred == "<NOISE>" else pred
      ed = tct.levenshtein_chars(pred_cmp, gt)
      is_ex = (pred_cmp == gt)
    total += 1
    total_edits += ed
    total_chars += max(1, len(gt))
    if is_ex:
      exact += 1
    st = per_cat.setdefault(cat, {"chars": 0, "edits": 0, "exact": 0, "n": 0})
    st["n"] += 1
    st["edits"] += ed
    st["chars"] += max(1, len(gt))
    if is_ex:
      st["exact"] += 1
  return {
    "cer_pct": round(100.0 * float(total_edits) / float(max(1, total_chars)), 2),
    "exact_pct": round(100.0 * float(exact) / float(max(1, total)), 2),
    "n": int(total),
    "per_category": {
      k: {
        "cer_pct": round(100.0 * float(v["edits"]) / float(max(1, v["chars"])), 2),
        "exact_pct": round(100.0 * float(v["exact"]) / float(max(1, v["n"])), 2),
        "n": int(v["n"]),
      }
      for k, v in sorted(per_cat.items())
    },
  }


def _build_val_rotated_360(arg0_recs_his, arg1_recs_syn, arg2_crops_dir, arg3_count=800):
  """Builds deterministic `800`-crop 360-degree benchmark across `[0, 45, 90, 135, 180, 225, 270, 315]` deg with CRAFT-equivalent quad rectification."""
  angles = [0, 45, 90, 135, 180, 225, 270, 315]
  pool = []
  for r in list(arg0_recs_his) + list(arg1_recs_syn):
    cat = str(r.get("category") or "")
    gt = str(r.get("text") or "").strip()
    if gt == "<NOISE>" or cat in ("noise_reject", "wide_angle_slanted"):
      continue
    pool.append(r)
  step = max(1, len(pool) // max(1, int(arg3_count)))
  chosen = pool[::step][:int(arg3_count)]
  out = []
  for idx, rec in enumerate(chosen):
    ang = angles[idx % len(angles)]
    with Image.open(os.path.join(arg2_crops_dir, rec["image"])) as im:
      arr_u = np.array(im.convert("RGB"), dtype=np.uint8)
    ch, cw = arr_u.shape[:2]
    rim = np.median(np.concatenate([arr_u[0:2].reshape(-1, 3), arr_u[-2:].reshape(-1, 3)], axis=0), axis=0)
    fill_c = (int(rim[0]), int(rim[1]), int(rim[2]))
    rad = math.radians(-float(ang))
    ca, sa = abs(math.cos(rad)), abs(math.sin(rad))
    nw, nh = max(cw, int(math.ceil(cw * ca + ch * sa))), max(ch, int(math.ceil(cw * sa + ch * ca)))
    rmat = cv2.getRotationMatrix2D((cw * 0.5, ch * 0.5), float(-ang), 1.0)
    rmat[0, 2] += (nw * 0.5) - (cw * 0.5)
    rmat[1, 2] += (nh * 0.5) - (ch * 0.5)
    rot_canvas = cv2.warpAffine(arr_u, rmat, (nw, nh), flags=cv2.INTER_LINEAR, borderValue=fill_c)
    #Map original tight text quad onto rotated canvas, reorder geometrically like CRAFT output, then run extract_rectified_crop
    src_pts = np.array([[0.0, 0.0], [float(cw - 1), 0.0], [float(cw - 1), float(ch - 1)], [0.0, float(ch - 1)]], dtype=np.float64)
    mapped = np.hstack([src_pts, np.ones((4, 1), dtype=np.float64)]) @ rmat.T
    tl_idx = int(np.argmin(mapped[:, 0] + mapped[:, 1]))
    cyc = np.roll(mapped, -tl_idx, axis=0)
    rect_crop = htr.extract_rectified_crop(rot_canvas, cyc, 0.12)
    out.append({"angle": f"rot_{ang:03d}", "crop": rect_crop if rect_crop is not None else rot_canvas, "text": str(rec["text"]).strip()})
  return out


def _collect_unseen_real_plate_crops(arg0_atlas_dir):
  """Extracts 80 diverse real CRAFT-detected crops across ALL 6 source atlas families (10 plates)."""
  #Convert from parameters
  atlas_dir = str(arg0_atlas_dir)
  preserves_dir = os.path.join(atlas_dir, "preserves")

  #Function body
  plate_specs = [
    ("Direct_1593_Ottoman", os.path.join(atlas_dir, "HANDBOOK/1593_ottoman_empire.png"), (0.50, 0.25, 0.85, 0.72), 1800),
    ("Direct_1875_Ottoman", os.path.join(atlas_dir, "HANDBOOK/1875_ottoman_empire.png"), (0.35, 0.15, 0.78, 0.55), 1800),
    ("Direct_1880_Khedivate", os.path.join(atlas_dir, "HANDBOOK/1880_khedivate_of_egypt.jpeg"), (0.18, 0.08, 0.65, 0.50), 1800),
    ("Direct_1899_Ottoman", os.path.join(atlas_dir, "HANDBOOK/1899_ottoman_empire.png"), (0.20, 0.15, 0.75, 0.65), 1800),
    ("Direct_1683_Hungary", os.path.join(atlas_dir, "MAGNETIC/1683_hungary_romania.png"), (0.05, 0.05, 0.95, 0.82), 1800),
  ]

  #Pick 1 TAVO Safavid/Orient + 1 TAVO Mamluk Egypt, 1 GHW Teil I Antiquity + 1 GHW Teil III, 1 HAA East/South, 1 Westermann global, 1 Hisatlas India JPG
  tavo_53 = os.path.join(preserves_dir, "TAVO (Tubinger Atlas des Vorderen Orients)/tubinger_53.jpg")
  tavo_47 = os.path.join(SVEA_ROOT, "tests/diagnostics/harbinger_benchmark/tavo_b_viii_13_mamluk_egypt/poc_input_crop.png")
  if os.path.exists(tavo_47):
    plate_specs.append(("TAVO_Mamluk_DMG", tavo_47, None, 1800))
  if os.path.exists(tavo_53):
    plate_specs.append(("TAVO_Safavid_DMG", tavo_53, (0.20, 0.20, 0.75, 0.75), 1800))

  ghw_t1 = sorted(glob.glob(os.path.join(preserves_dir, "Grosser Historischer Weltatlas/Teil I/*.jp*g")))
  ghw_3 = os.path.join(SVEA_ROOT, "tests/diagnostics/harbinger_benchmark/ghw_iii_deutschland_1618_1648/poc_input_crop.png")
  if ghw_t1:
    plate_specs.append(("GHW_Teil_I_Antiquity", ghw_t1[min(12, len(ghw_t1) - 1)], None, 1600))
  if os.path.exists(ghw_3):
    plate_specs.append(("GHW_Teil_III_DE", ghw_3, None, 1800))

  haa_w = os.path.join(SVEA_ROOT, "tests/diagnostics/harbinger_benchmark/haa_west_africa_1850_1884/poc_input_crop.png")
  if os.path.exists(haa_w):
    plate_specs.append(("HAA_West_Africa", haa_w, None, 1800))

  wes_g = sorted(glob.glob(os.path.join(preserves_dir, "Westermann 1972/*.jp*g")))
  if wes_g:
    plate_specs.append(("Westermann_Global", wes_g[min(165, len(wes_g) - 1)], None, 1600))

  his_ind = sorted(glob.glob(os.path.join(preserves_dir, "Hisatlas/india/*.jp*g")))
  if his_ind:
    plate_specs.append(("Hisatlas_India_JPG", his_ind[min(5, len(his_ind) - 1)], None, 1600))

  picked = []
  for label, fp, norm_crop, mdim in plate_specs:
    if not os.path.exists(fp):
      continue
    with Image.open(fp) as im:
      if im.mode in ("RGBA", "LA") or ("transparency" in im.info):
        rgba = im.convert("RGBA")
        bg = Image.new("RGBA", rgba.size, (255, 255, 255, 255))
        im_u = Image.alpha_composite(bg, rgba).convert("RGB")
      else:
        im_u = ImageOps.exif_transpose(im).convert("RGB")
    if "GHW_Teil_I" in label and im_u.height > im_u.width:
      im_u = im_u.rotate(-90, expand=True)
    arr = np.array(im_u, dtype=np.uint8)
    if norm_crop is not None:
      ch, cw = arr.shape[:2]
      arr = arr[int(norm_crop[1] * ch):int(norm_crop[3] * ch), int(norm_crop[0] * cw):int(norm_crop[2] * cw)].copy()
    if max(arr.shape[:2]) > mdim:
      sc = float(mdim) / float(max(arr.shape[:2]))
      arr = cv2.resize(arr, (max(32, int(arr.shape[1] * sc)), max(32, int(arr.shape[0] * sc))), interpolation=cv2.INTER_AREA)

    quads = htr.detect_text_quads_craft(arr, {"angles_deg": [0, -45, 45, 90], "ocr_max_dim": mdim})
    #Select 8 diverse medium-to-long text quads per plate (preserving tall stacked & rotated samples)
    cands = []
    for q in quads:
      pts = np.asarray(q["bbox"], dtype=np.float32)
      w_t = float(np.linalg.norm(pts[1] - pts[0]))
      h_t = float(np.linalg.norm(pts[3] - pts[0]))
      if max(w_t, h_t) >= 24.0 and min(w_t, h_t) >= 11.0:
        crop = htr.extract_rectified_crop(arr, pts, 0.16)
        if crop is not None and float(np.std(crop)) >= 10.0:
          cands.append((w_t * h_t, crop))
    cands.sort(key=lambda t: -t[0])
    chosen = [cands[i][1] for i in np.linspace(0, max(0, len(cands) - 1), min(8, len(cands)), dtype=int)] if cands else []
    for ci, cr in enumerate(chosen):
      picked.append({"crop": cr, "idx": ci + 1, "plate": label})

  #Return statement
  return picked


def _render_visual_diff_sheet(arg0_rows, arg1_out_png, arg2_title, arg3_show_gt=False):
  """Renders side-by-side contact sheet comparing `EasyOCR`, `Zero-Shot`, `v1`, `v2`, and `v2.1` (with optional GT + MATCH/DIFF)."""
  rows_in = list(arg0_rows or [])
  if not rows_in:
    return
  has_v2 = any("v2" in r for r in rows_in)
  cell_w = 760
  cell_h = 128 if arg3_show_gt else (112 if has_v2 else 96)
  cols = 2
  n_rows = int(math.ceil(len(rows_in) / float(cols)))
  sheet = Image.new("RGB", (cols * cell_w, 38 + n_rows * cell_h), (247, 246, 242))
  dr = ImageDraw.Draw(sheet)
  try:
    f_hdr = ImageFont.truetype(r"C:\Windows\Fonts\DejaVuSans-Bold.ttf", 14)
    f_txt = ImageFont.truetype(r"C:\Windows\Fonts\DejaVuSans.ttf", 12)
  except Exception:
    f_hdr = ImageFont.load_default()
    f_txt = f_hdr

  dr.text((12, 9), arg2_title, font=f_hdr, fill=(20, 20, 20))
  for idx, r in enumerate(rows_in):
    ri, ci = divmod(idx, cols)
    x0, y0 = ci * cell_w, 38 + ri * cell_h
    cr = Image.fromarray(r["crop"], mode="RGB")
    sc = min(225.0 / max(1, cr.width), float(cell_h - 14) / max(1, cr.height))
    nw, nh = max(12, int(round(cr.width * sc))), max(10, int(round(cr.height * sc)))
    sheet.paste(cr.resize((nw, nh), Image.Resampling.BILINEAR), (x0 + 6, y0 + 7))
    tx = x0 + 240
    dr.rectangle([x0 + 2, y0 + 2, x0 + cell_w - 3, y0 + cell_h - 3], outline=(205, 202, 194), width=1)
    y_cur = y0 + 5
    if arg3_show_gt:
      gt_s = str(r.get("gt", ""))
      v_top = str(r.get("v2_1", r.get("v2", "")))
      is_match = (v_top.strip() == gt_s.strip())
      badge = "[MATCH]" if is_match else "[DIFF]"
      b_col = (18, 120, 46) if is_match else (185, 24, 24)
      dr.text((tx, y_cur), f"[{r['plate'][:14]}] GT: {gt_s[:36]} {badge}", font=f_txt, fill=b_col)
      y_cur += 20
    dr.text((tx, y_cur), f"[{r['plate'][:14]}] EasyOCR: {r['easyocr'][:32]}", font=f_txt, fill=(145, 35, 35))
    dr.text((tx, y_cur + 19), f"Zero-Shot TrOCR: {r['zeroshot'][:36]}", font=f_txt, fill=(55, 70, 125))
    dr.text((tx, y_cur + 38), f"CartoTrOCR v1:   {r['v1'][:36]}", font=f_txt, fill=(135, 90, 20))
    if "v2_1" in r:
      dr.text((tx, y_cur + 57), f"CartoTrOCR v2:   {str(r.get('v2', ''))[:36]}", font=f_txt, fill=(95, 70, 130))
      v21_col = (18, 110, 42) if (not arg3_show_gt or str(r["v2_1"]).strip() == str(r.get("gt", "")).strip()) else (185, 24, 24)
      dr.text((tx, y_cur + 76), f"v2.1 (360° q={r['q_eff']}): {r['v2_1'][:36]}", font=f_txt, fill=v21_col)
    else:
      dr.text((tx, y_cur + 57), f"v2 (360° q={r['q_eff']}): {str(r.get('v2', ''))[:36]}", font=f_txt, fill=(18, 110, 42))

  os.makedirs(os.path.dirname(os.path.abspath(arg1_out_png)), exist_ok=True)
  sheet.save(arg1_out_png)


def _eval_trocr_on_direct_gt(arg0_gt_jsonl, arg1_crops_dir, arg2_model_dir, arg3_orient_dir="", arg4_use_orient=False):
  """Evaluates a TrOCR checkpoint on held-out `val_direct_gt.jsonl` (exact token CE loss + raw-crop CER)."""
  with open(arg0_gt_jsonl, "r", encoding="utf-8") as fh:
    recs = [json.loads(ln) for ln in fh if ln.strip()]
  gts = [str(r["text"]).strip() for r in recs]
  cats = [str(r["category"]) for r in recs]
  clipped_flags = [bool(r.get("is_clipped", False)) for r in recs]

  proc, mod, dev = htr._get_trocr_model(arg2_model_dir)
  col = tct.CartoCollateFn(proc, 44)
  ds = tct.CartoOcrDataset(arg0_gt_jsonl, arg1_crops_dir)
  loss_rep = tct.evaluate_split(mod, proc, DataLoader(ds, batch_size=64, shuffle=False, collate_fn=col, num_workers=2), dev)

  raw_crops = []
  for r in recs:
    with Image.open(os.path.join(arg1_crops_dir, r["image"])) as im:
      raw_crops.append(np.array(im.convert("RGB"), dtype=np.uint8))

  if arg4_use_orient and arg3_orient_dir:
    p_rows = _recognise_v2_pipeline_crops(raw_crops, arg2_model_dir, arg3_orient_dir, 64)
    preds_txt = [t for t, _, _ in p_rows]
    q_effs = [q for _, _, q in p_rows]
  else:
    p_rows = htr.recognise_crops_trocr(raw_crops, {"batch_size": 64, "model_dir": arg2_model_dir})
    preds_txt = [t for t, _ in p_rows]
    q_effs = [0 for _ in p_rows]

  sc_all = _score_predictions(preds_txt, gts, cats)
  clean_idx = [i for i, cl in enumerate(clipped_flags) if not cl]
  sc_clean = _score_predictions([preds_txt[i] for i in clean_idx], [gts[i] for i in clean_idx], [cats[i] for i in clean_idx])
  sc_all["val_loss"] = loss_rep["val_loss"]
  sc_all["val_direct_gt_clean"] = sc_clean
  return sc_all, recs, raw_crops, preds_txt, q_effs


def run_evaluation(arg0_dataset_dir, arg1_model_dir, arg2_diag_dir, arg3_v1_dir="", arg4_orient_dir="", arg5_direct_gt_dir="", arg6_v2_dir=""):
  """Runs comprehensive evaluation across `val_direct_gt`, `val_hisatlas`, `val_synth`, `val_rotated_360`, and real plates."""
  #Convert from parameters
  dataset_dir = str(arg0_dataset_dir)
  diag_dir = str(arg2_diag_dir)
  direct_gt_dir = str(arg5_direct_gt_dir or "").strip()
  model_dir = str(arg1_model_dir)
  orient_dir = str(arg4_orient_dir or "") or htr.DEFAULT_CARTO_ORIENT_DIR
  v1_dir = str(arg3_v1_dir or "") or os.path.abspath(os.path.join(htr.TRACE_DIR, "../../models/carto_trocr_v1"))
  v2_dir = str(arg6_v2_dir or "").strip() or os.path.abspath(os.path.join(htr.TRACE_DIR, "../../models/carto_trocr_v2"))
  crops_dir = os.path.join(dataset_dir, "crops")

  #Function body
  print("[eval] Loading validation splits + building val_rotated_360 ...", flush=True)
  with open(os.path.join(dataset_dir, "val_hisatlas.jsonl"), "r", encoding="utf-8") as fh:
    recs_his = [json.loads(ln) for ln in fh if ln.strip()]
  with open(os.path.join(dataset_dir, "val_synth.jsonl"), "r", encoding="utf-8") as fh:
    recs_syn = [json.loads(ln) for ln in fh if ln.strip()]
  rot_items = _build_val_rotated_360(recs_his, recs_syn, crops_dir, 800)
  rot_crops = [it["crop"] for it in rot_items]
  rot_gts = [it["text"] for it in rot_items]
  rot_cats = [it["angle"] for it in rot_items]

  val_d_jsonl = os.path.join(direct_gt_dir, "val_direct_gt.jsonl") if direct_gt_dir else ""
  val_d_crops = os.path.join(direct_gt_dir, "crops") if direct_gt_dir else ""
  has_dgt = bool(val_d_jsonl and os.path.exists(val_d_jsonl))

  print("[eval] Running EasyOCR on all splits ...", flush=True)
  easy_his = _eval_easyocr_on_records(recs_his, crops_dir, ["de", "en"])
  easy_syn = _eval_easyocr_on_records(recs_syn, crops_dir, ["de", "en"])
  reader = tsc._get_ocr_reader(["de", "en"])
  easy_rot = _score_predictions([" ".join(str(t).strip() for _, t, _ in reader.readtext(rc, width_ths=0.75, paragraph=False)).strip() or "<NOISE>" for rc in rot_crops], rot_gts, rot_cats)
  easy_dgt = None
  if has_dgt:
    with open(val_d_jsonl, "r", encoding="utf-8") as fh:
      recs_dgt = [json.loads(ln) for ln in fh if ln.strip()]
    easy_dgt = _eval_easyocr_on_records(recs_dgt, val_d_crops, ["de", "en"])

  ds_his = tct.CartoOcrDataset(os.path.join(dataset_dir, "val_hisatlas.jsonl"), crops_dir)
  ds_syn = tct.CartoOcrDataset(os.path.join(dataset_dir, "val_synth.jsonl"), crops_dir)

  print("[eval] Running Zero-Shot microsoft/trocr-base-printed ...", flush=True)
  proc_z, mod_z, dev_z = htr._get_trocr_model("microsoft/trocr-base-printed")
  col_z = tct.CartoCollateFn(proc_z, 44)
  zs_his = tct.evaluate_split(mod_z, proc_z, DataLoader(ds_his, batch_size=64, shuffle=False, collate_fn=col_z, num_workers=2), dev_z)
  zs_syn = tct.evaluate_split(mod_z, proc_z, DataLoader(ds_syn, batch_size=64, shuffle=False, collate_fn=col_z, num_workers=2), dev_z)
  zs_rot = _score_predictions([t for t, _ in htr.recognise_crops_trocr(rot_crops, {"batch_size": 64, "model_dir": "microsoft/trocr-base-printed"})], rot_gts, rot_cats)
  zs_dgt, _, _, zs_dgt_txts, _ = _eval_trocr_on_direct_gt(val_d_jsonl, val_d_crops, "microsoft/trocr-base-printed") if has_dgt else (None, [], [], [], [])

  print(f"[eval] Running CartoTrOCR v1 ({v1_dir}) ...", flush=True)
  proc_v1, mod_v1, dev_v1 = htr._get_trocr_model(v1_dir)
  col_v1 = tct.CartoCollateFn(proc_v1, 44)
  v1_his = tct.evaluate_split(mod_v1, proc_v1, DataLoader(ds_his, batch_size=64, shuffle=False, collate_fn=col_v1, num_workers=2), dev_v1)
  v1_syn = tct.evaluate_split(mod_v1, proc_v1, DataLoader(ds_syn, batch_size=64, shuffle=False, collate_fn=col_v1, num_workers=2), dev_v1)
  v1_rot = _score_predictions([t for t, _ in htr.recognise_crops_trocr(rot_crops, {"batch_size": 64, "model_dir": v1_dir})], rot_gts, rot_cats)
  v1_dgt, _, _, v1_dgt_txts, _ = _eval_trocr_on_direct_gt(val_d_jsonl, val_d_crops, v1_dir) if has_dgt else (None, [], [], [], [])

  print(f"[eval] Running CartoTrOCR v2 ({v2_dir}) ...", flush=True)
  proc_v2, mod_v2, dev_v2 = htr._get_trocr_model(v2_dir)
  col_v2 = tct.CartoCollateFn(proc_v2, 44)
  v2_his = tct.evaluate_split(mod_v2, proc_v2, DataLoader(ds_his, batch_size=64, shuffle=False, collate_fn=col_v2, num_workers=2), dev_v2)
  v2_syn = tct.evaluate_split(mod_v2, proc_v2, DataLoader(ds_syn, batch_size=64, shuffle=False, collate_fn=col_v2, num_workers=2), dev_v2)
  v2_rot = _score_predictions([t for t, _, _ in _recognise_v2_pipeline_crops(rot_crops, v2_dir, orient_dir, 64)], rot_gts, rot_cats)
  v2_dgt, _, _, v2_dgt_txts, _ = _eval_trocr_on_direct_gt(val_d_jsonl, val_d_crops, v2_dir) if has_dgt else (None, [], [], [], [])

  print(f"[eval] Running CartoOrientNet + CartoTrOCR v2.1 ({model_dir}) ...", flush=True)
  proc_v21, mod_v21, dev_v21 = htr._get_trocr_model(model_dir)
  col_v21 = tct.CartoCollateFn(proc_v21, 44)
  t0_v21 = time.perf_counter()
  v21_his = tct.evaluate_split(mod_v21, proc_v21, DataLoader(ds_his, batch_size=64, shuffle=False, collate_fn=col_v21, num_workers=2), dev_v21)
  v21_syn = tct.evaluate_split(mod_v21, proc_v21, DataLoader(ds_syn, batch_size=64, shuffle=False, collate_fn=col_v21, num_workers=2), dev_v21)
  v21_rot = _score_predictions([t for t, _, _ in _recognise_v2_pipeline_crops(rot_crops, model_dir, orient_dir, 64)], rot_gts, rot_cats)
  v21_dgt, recs_dgt, dgt_crops, v21_dgt_txts, v21_dgt_qs = _eval_trocr_on_direct_gt(val_d_jsonl, val_d_crops, model_dir, orient_dir, True) if has_dgt else (None, [], [], [], [])
  v21_his["elapsed_sec"] = round(time.perf_counter() - t0_v21, 2)

  visual_sheets = []
  dgt_sample_rows = []
  if has_dgt and recs_dgt:
    #Render 40 held-out val_direct_gt crops (8 per plate, prioritising DIFF/rotated/hard examples first)
    by_p = {}
    for idx, r in enumerate(recs_dgt):
      e_hits = reader.readtext(dgt_crops[idx], width_ths=0.75, paragraph=False)
      e_s = " ".join(str(t).strip() for _, t, _ in e_hits).strip() if e_hits else "<EMPTY>"
      row = {
        "crop": dgt_crops[idx],
        "easyocr": e_s,
        "gt": str(r["text"]).strip(),
        "id": r["id"],
        "plate": r["category"],
        "q_eff": int(v21_dgt_qs[idx]),
        "v1": v1_dgt_txts[idx],
        "v2": v2_dgt_txts[idx],
        "v2_1": v21_dgt_txts[idx],
        "zeroshot": zs_dgt_txts[idx],
      }
      is_diff = int(row["v2_1"].strip() != row["gt"].strip())
      is_rot = int(abs(int(r.get("angle_true_deg", 0))) > 0)
      by_p.setdefault(r["category"], []).append((-is_diff * 10 - is_rot * 5, idx, row))

    picked_dgt = []
    for p_k in sorted(by_p.keys()):
      arr_p = sorted(by_p[p_k], key=lambda x: (x[0], x[1]))
      hard = [it[2] for it in arr_p[:4]]
      rest = [it[2] for it in arr_p[4:]]
      step_r = max(1, len(rest) // max(1, 8 - len(hard)))
      picked_dgt.extend((hard + rest[::step_r])[:8])

    dgt_png = os.path.join(diag_dir, "eval_visual_diff_direct_v3.png")
    _render_visual_diff_sheet(picked_dgt, dgt_png, "Held-Out Manual GT Direct Plates (40/232): GT vs EasyOCR vs ZS vs v1 vs v2 vs Orient v1.1 + v2.1", arg3_show_gt=True)
    visual_sheets.append(dgt_png)
    dgt_sample_rows = [{k: v for k, v in r.items() if k != "crop"} for r in picked_dgt]

  #Fresh end-to-end detections across 10 plates (5 Direct Plates + 5 Preserves Atlases)
  print("[eval] Extracting fresh end-to-end CRAFT crops across 10 plates (all 6 source families) ...", flush=True)
  real_samples = _collect_unseen_real_plate_crops(os.path.join(SVEA_ROOT, "histmap/1.data_raw/admin_Atlas"))
  real_crops = [s["crop"] for s in real_samples]
  zs_preds = htr.recognise_crops_trocr(real_crops, {"batch_size": 64, "model_dir": "microsoft/trocr-base-printed"})
  v1_preds = htr.recognise_crops_trocr(real_crops, {"batch_size": 64, "model_dir": v1_dir})
  v2_preds = htr.recognise_crops_trocr(real_crops, {"batch_size": 64, "model_dir": v2_dir})
  v21_preds = _recognise_v2_pipeline_crops(real_crops, model_dir, orient_dir, 64)

  diff_rows = []
  for samp, (z_txt, _), (v1_txt, _), (v2_txt, _), (v21_txt, _, v21_q) in zip(real_samples, zs_preds, v1_preds, v2_preds, v21_preds):
    ehits = reader.readtext(samp["crop"], width_ths=0.75, paragraph=False)
    e_txt = " ".join(str(t).strip() for _, t, _ in ehits).strip() if ehits else "<EMPTY>"
    diff_rows.append({
      "crop": samp["crop"],
      "easyocr": e_txt,
      "plate": samp["plate"],
      "q_eff": int(v21_q),
      "v1": v1_txt,
      "v2": v2_txt,
      "v2_1": v21_txt,
      "zeroshot": z_txt,
    })

  direct_rows = [r for r in diff_rows if r["plate"].startswith("Direct_")]
  atlas_rows = [r for r in diff_rows if not r["plate"].startswith("Direct_")]
  diff_direct_png = os.path.join(diag_dir, "eval_visual_diff_direct_e2e_v3.png")
  diff_atlases_png = os.path.join(diag_dir, "eval_visual_diff_atlases_v3.png")
  _render_visual_diff_sheet(direct_rows, diff_direct_png, "Direct Plates E2E Fixed CRAFT + Extract: EasyOCR vs ZS vs v1 vs v2 vs Orient v1.1 + v2.1")
  _render_visual_diff_sheet(atlas_rows, diff_atlases_png, "Preserves Atlases (TAVO, GHW Teil I/III, HAA, Westermann, Hisatlas JPG): EasyOCR vs ZS vs v1 vs v2 vs Orient v1.1 + v2.1")
  visual_sheets.extend([diff_direct_png, diff_atlases_png])

  report = {
    "carto_trocr_v1": {"val_direct_gt": v1_dgt, "val_hisatlas": v1_his, "val_rotated_360": v1_rot, "val_synth": v1_syn},
    "carto_trocr_v2": {"val_direct_gt": v2_dgt, "val_hisatlas": v2_his, "val_rotated_360": v2_rot, "val_synth": v2_syn},
    "carto_trocr_v2_1": {"val_direct_gt": v21_dgt, "val_hisatlas": v21_his, "val_rotated_360": v21_rot, "val_synth": v21_syn},
    "direct_gt_sample_rows": dgt_sample_rows,
    "easyocr": {"val_direct_gt": easy_dgt, "val_hisatlas": easy_his, "val_rotated_360": easy_rot, "val_synth": easy_syn},
    "real_plate_crops_count": len(diff_rows),
    "real_plate_samples": [{k: v for k, v in r.items() if k != "crop"} for r in diff_rows],
    "visual_sheets": visual_sheets,
    "zeroshot_trocr": {"val_direct_gt": zs_dgt, "val_hisatlas": zs_his, "val_rotated_360": zs_rot, "val_synth": zs_syn},
  }
  os.makedirs(diag_dir, exist_ok=True)
  with open(os.path.join(diag_dir, "eval_comparison_v3.json"), "w", encoding="utf-8") as fh:
    json.dump(report, fh, indent=2, ensure_ascii=False)

  #Return statement
  return report


def main():
  """CLI entrypoint benchmarking EasyOCR, Zero-Shot, v1, v2, and Orient v1.1 + CartoTrOCR v2.1."""
  vge.assert_standardised_runtime()
  gco.apply_workstation_compute_profile(12)
  parser = argparse.ArgumentParser(description="Evaluate CartoTrOCR v2.1 objective direct-GT + global benchmark.")
  parser.add_argument("--dataset", default=os.path.join(SVEA_ROOT, "tests/diagnostics/carto_trocr/dataset_v2"))
  parser.add_argument("--direct-gt-dir", default=os.path.join(SVEA_ROOT, "tests/diagnostics/carto_trocr/direct_gt"))
  parser.add_argument("--model", default=htr.DEFAULT_CARTO_TROCR_DIR)
  parser.add_argument("--v1-model", default=os.path.abspath(os.path.join(htr.TRACE_DIR, "../../models/carto_trocr_v1")))
  parser.add_argument("--v2-model", default=os.path.abspath(os.path.join(htr.TRACE_DIR, "../../models/carto_trocr_v2")))
  parser.add_argument("--orient-model", default=htr.DEFAULT_CARTO_ORIENT_DIR)
  parser.add_argument("--diag-dir", default=os.path.join(SVEA_ROOT, "tests/diagnostics/carto_trocr/v2_1"))
  args = parser.parse_args()

  rep = run_evaluation(args.dataset, args.model, args.diag_dir, args.v1_model, args.orient_model, args.direct_gt_dir, args.v2_model)
  keys = ("val_direct_gt", "val_hisatlas", "val_synth", "val_rotated_360")
  print(json.dumps({
    m: {k: (rep[m][k]["cer_pct"] if rep[m].get(k) else None) for k in keys}
    for m in ("easyocr", "zeroshot_trocr", "carto_trocr_v1", "carto_trocr_v2", "carto_trocr_v2_1")
  }, indent=2))


if __name__ == "__main__":
  main()
