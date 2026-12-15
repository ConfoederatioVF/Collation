"""Camera-photographed atlas and book-spread pre-processor: auto-rotation, desk-crop, glare flatten & spread pairing."""

import argparse
import json
import os
import sys
import time

import cv2
import numpy as np
from PIL import Image, ImageOps

Image.MAX_IMAGE_PIXELS = None

SVEA_ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), "../../../../.."))
SHARED_DIR = os.path.join(SVEA_ROOT, "histmap/1.data_raw/population_regional/_shared")
TRACE_DIR = os.path.dirname(os.path.abspath(__file__))
for _d in (SHARED_DIR, TRACE_DIR):
  if _d not in sys.path:
    sys.path.insert(0, _d)

import georef_compute_opt as gco  # noqa: E402
import harbinger_trocr as htr  # noqa: E402
import trace_segmentation_core as tsc  # noqa: E402
import verify_georef_env as vge  # noqa: E402


def _crop_desk_margin(arg0_rgb, arg1_pad_px=14):
  """Detects bright paper page against dark table background and crops desk margins conservatively."""
  #Convert from parameters
  pad_px = max(4, int(arg1_pad_px))
  rgb = arg0_rgb

  #Declare local instance variables.
  ch, cw = rgb.shape[:2]
  scale = min(1.0, 900.0 / float(max(ch, cw)))

  #Guard clauses
  if ch < 64 or cw < 64:
    #Return statement
    return rgb, [0, 0, cw, ch], False

  #Function body
  sw = max(16, int(round(cw * scale)))
  sh = max(16, int(round(ch * scale)))
  small = cv2.resize(rgb, (sw, sh), interpolation=cv2.INTER_AREA)
  gray = cv2.cvtColor(small, cv2.COLOR_RGB2GRAY)

  #Check corner brightness; skip when corners are already bright paper scans (e.g. flatbed)
  corners = [
    float(np.median(gray[:18, :18])),
    float(np.median(gray[:18, -18:])),
    float(np.median(gray[-18:, :18])),
    float(np.median(gray[-18:, -18:])),
  ]
  dark_corners = sum(1 for c in corners if c < 145.0)
  if dark_corners == 0:
    #Return statement
    return rgb, [0, 0, cw, ch], False

  _, otsu_mask = cv2.threshold(gray, 0, 255, cv2.THRESH_BINARY + cv2.THRESH_OTSU)
  k_close = cv2.getStructuringElement(cv2.MORPH_RECT, (11, 11))
  closed = cv2.morphologyEx(otsu_mask, cv2.MORPH_CLOSE, k_close)
  n_cc, _, stats, _ = cv2.connectedComponentsWithStats((closed > 0).astype(np.uint8), connectivity=8)
  if n_cc <= 1:
    #Return statement
    return rgb, [0, 0, cw, ch], False

  max_idx = 1 + int(np.argmax(stats[1:, cv2.CC_STAT_AREA]))
  area_frac = float(stats[max_idx, cv2.CC_STAT_AREA]) / float(sw * sh)
  if area_frac < 0.25 or area_frac > 0.97:
    #Return statement
    return rgb, [0, 0, cw, ch], False

  bx, by, bw, bh = [int(v) for v in stats[max_idx, :4]]
  x0 = max(0, int(round(float(bx) / scale)) - pad_px)
  y0 = max(0, int(round(float(by) / scale)) - pad_px)
  x1 = min(cw, int(round(float(bx + bw) / scale)) + pad_px)
  y1 = min(ch, int(round(float(by + bh) / scale)) + pad_px)
  if (x1 - x0) < 64 or (y1 - y0) < 64:
    #Return statement
    return rgb, [0, 0, cw, ch], False

  #Return statement
  return rgb[y0:y1, x0:x1].copy(), [x0, y0, x1, y1], True


def _detect_gutter_and_warp_mode(arg0_rgb):
  """Inspects the central column strip `[0.35W..0.65W]` for a vertical book-spine shadow crease."""
  #Convert from parameters
  rgb = arg0_rgb

  #Declare local instance variables.
  ch, cw = rgb.shape[:2]

  #Guard clauses
  if cw < 120 or ch < 120:
    #Return statement
    return False, None, "standard"

  #Function body
  gray = cv2.cvtColor(cv2.resize(rgb, (min(800, cw), max(32, int(round(ch * min(1.0, 800.0 / cw))))), interpolation=cv2.INTER_AREA), cv2.COLOR_RGB2GRAY)
  gw = gray.shape[1]
  xa = int(round(0.35 * gw))
  xb = int(round(0.65 * gw))
  if xb <= xa + 4:
    #Return statement
    return False, None, "standard"

  col_med = np.median(gray[:, xa:xb], axis=0).astype(np.float32)
  smooth = cv2.GaussianBlur(col_med.reshape(1, -1), (1, 15), 0).ravel()
  min_idx = int(np.argmin(smooth))
  dip = float(np.median(col_med) - smooth[min_idx])
  gutter_x_norm = round(float(xa + min_idx) / float(gw), 4)
  detected = bool(dip >= 14.0)
  warp_mode = "partition_2x2" if (detected or cw >= ch * 1.18) else "standard"

  #Return statement
  return detected, gutter_x_norm if detected else None, warp_mode


def _detect_ocr_rotation_deg(arg0_rgb, arg1_locales):
  """Scores `0` first and short-circuits upright pages, only probing `90/180/270` when score_0 < 15."""
  #Convert from parameters
  locales = list(arg1_locales or ["de", "en"])
  rgb = arg0_rgb

  #Declare local instance variables.
  ch, cw = rgb.shape[:2]
  scale = min(1.0, 800.0 / float(max(ch, cw)))
  scores = {}

  #Function body
  small = cv2.resize(rgb, (max(32, int(round(cw * scale))), max(32, int(round(ch * scale)))), interpolation=cv2.INTER_AREA) if scale < 1.0 else rgb
  use_trocr = htr.is_carto_trocr_available()
  reader = None if use_trocr else tsc._get_ocr_reader(locales)
  if (not use_trocr) and reader is None:
    #Return statement
    return 0, {0: 0.0, 90: 0.0, 180: 0.0, 270: 0.0}

  def _score_angle(arg_deg):
    rot = _rotate_rgb_cw(small, arg_deg)
    sc = 0.0
    try:
      if use_trocr:
        for b_hit in htr.run_hybrid_ocr(rot, {"angles_deg": [0], "min_prob_0": 0.28, "ocr_max_dim": 800, "width_ths": 0.50}):
          n_alpha = sum(1 for c in str(b_hit.get("text") or "") if c.isalpha())
          if n_alpha >= 2:
            sc += float(b_hit.get("prob", 0.0)) * float(n_alpha)
      else:
        for _, txt, prob in reader.readtext(rot, width_ths=0.50, paragraph=False):
          p_val = float(prob)
          if p_val < 0.35:
            continue
          n_alpha = sum(1 for c in str(txt or "") if c.isalpha())
          if n_alpha >= 2:
            sc += p_val * float(n_alpha)
    except Exception:
      pass
    return round(sc, 3)

  scores[0] = _score_angle(0)
  if scores[0] >= 15.0:
    #Return statement
    return 0, scores

  for deg in (90, 180, 270):
    scores[deg] = _score_angle(deg)

  best_deg = max((0, 90, 180, 270), key=lambda d: (scores[d], 1 if d == 0 else 0))

  #Return statement
  return int(best_deg), scores


def _flatten_glare_lab(arg0_rgb, arg1_strength=0.65):
  """Flattens camera glare and spine illumination gradients in CIE Lab `L` while preserving hue (`a`, `b`)."""
  #Convert from parameters
  rgb = arg0_rgb
  strength = max(0.0, min(1.0, float(arg1_strength)))

  #Guard clauses
  if strength <= 0.0:
    #Return statement
    return rgb.copy()

  #Function body
  ch, cw = rgb.shape[:2]
  lab = cv2.cvtColor(rgb, cv2.COLOR_RGB2LAB)
  l_f = lab[:, :, 0].astype(np.float32)

  dw = max(16, cw // 4)
  dh = max(16, ch // 4)
  l_small = cv2.resize(l_f, (dw, dh), interpolation=cv2.INTER_AREA)
  sigma_hr = max(45.0, float(min(ch, cw)) / 16.0)
  sigma_ds = max(8.0, sigma_hr * 0.25)
  bg_small = cv2.GaussianBlur(l_small, (0, 0), sigmaX=sigma_ds, sigmaY=sigma_ds)
  bg_l = cv2.resize(bg_small, (cw, ch), interpolation=cv2.INTER_LINEAR)

  med_l = float(np.median(l_f))
  l_norm = np.clip(l_f * (med_l / np.maximum(bg_l, 40.0)), 0.0, 255.0)
  l_out = np.clip((1.0 - strength) * l_f + strength * l_norm, 0.0, 255.0).astype(np.uint8)

  lab_out = lab.copy()
  lab_out[:, :, 0] = l_out

  #Return statement
  return cv2.cvtColor(lab_out, cv2.COLOR_LAB2RGB)


def _load_rgb_exif(arg0_path):
  """Loads an image as contiguous RGB uint8 respecting EXIF orientation."""
  #Convert from parameters
  in_path = str(arg0_path)

  #Function body
  with Image.open(in_path) as im:
    im_t = ImageOps.exif_transpose(im).convert("RGB")
    arr = np.array(im_t, dtype=np.uint8)

  #Return statement
  return arr


def _preprocess_single_plate(arg0_path, arg1_rotate_mode, arg2_locales, arg3_crop_mode, arg4_flatten, arg5_strength):
  """Applies EXIF/OCR rotation, desk-margin cropping, and optional glare flattening to a single image."""
  #Convert from parameters
  crop_mode = str(arg3_crop_mode or "auto").strip().lower()
  do_flatten = bool(arg4_flatten)
  in_path = str(arg0_path)
  locales = list(arg2_locales or ["de", "en"])
  rot_mode = str(arg1_rotate_mode or "auto").strip().lower()
  strength = float(arg5_strength)

  #Function body
  raw_rgb = _load_rgb_exif(in_path)
  if rot_mode == "auto":
    rot_deg, rot_scores = _detect_ocr_rotation_deg(raw_rgb, locales)
  else:
    rot_deg = int(rot_mode) % 360
    rot_scores = {rot_deg: 1.0}
  rot_rgb = _rotate_rgb_cw(raw_rgb, rot_deg)

  if crop_mode == "auto":
    crop_rgb, crop_box, cropped = _crop_desk_margin(rot_rgb)
  else:
    crop_rgb, crop_box, cropped = rot_rgb, [0, 0, rot_rgb.shape[1], rot_rgb.shape[0]], False

  proc_rgb = _flatten_glare_lab(crop_rgb, strength) if do_flatten else crop_rgb
  meta = {
    "crop_box_px": crop_box,
    "cropped_desk_margin": bool(cropped),
    "glare_flattened": bool(do_flatten),
    "in_shape_px": [int(raw_rgb.shape[0]), int(raw_rgb.shape[1])],
    "out_shape_px": [int(proc_rgb.shape[0]), int(proc_rgb.shape[1])],
    "rot_deg_cw": int(rot_deg),
    "rot_scores": rot_scores,
  }

  #Return statement
  return raw_rgb, proc_rgb, meta


def _rotate_rgb_cw(arg0_rgb, arg1_deg):
  """Applies exact lossless 0/90/180/270 clockwise rotation to an RGB numpy array."""
  #Convert from parameters
  deg = int(arg1_deg) % 360
  rgb = arg0_rgb

  #Function body
  if deg == 90:
    #Return statement
    return cv2.rotate(rgb, cv2.ROTATE_90_CLOCKWISE)
  if deg == 180:
    #Return statement
    return cv2.rotate(rgb, cv2.ROTATE_180)
  if deg == 270:
    #Return statement
    return cv2.rotate(rgb, cv2.ROTATE_90_COUNTERCLOCKWISE)

  #Return statement
  return rgb.copy()


def _save_before_after(arg0_raw_rgb, arg1_proc_rgb, arg2_out_path, arg3_title):
  """Renders a compact side-by-side before/after thumbnail comparison PNG for quick visual inspection."""
  #Convert from parameters
  out_path = str(arg2_out_path)
  proc_rgb = arg1_proc_rgb
  raw_rgb = arg0_raw_rgb
  title = str(arg3_title or "Book Plate Preprocess")

  #Function body
  th = 760
  rw = max(64, int(round(raw_rgb.shape[1] * (float(th) / float(max(1, raw_rgb.shape[0]))))))
  pw = max(64, int(round(proc_rgb.shape[1] * (float(th) / float(max(1, proc_rgb.shape[0]))))))
  r_th = cv2.resize(raw_rgb, (rw, th), interpolation=cv2.INTER_AREA)
  p_th = cv2.resize(proc_rgb, (pw, th), interpolation=cv2.INTER_AREA)

  gap = 24
  hdr = 44
  canvas = np.full((hdr + th + 12, rw + pw + gap + 24, 3), 245, dtype=np.uint8)
  canvas[hdr:hdr + th, 12:12 + rw] = r_th
  canvas[hdr:hdr + th, 12 + rw + gap:12 + rw + gap + pw] = p_th
  cv2.putText(canvas, f"{title} | BEFORE ({raw_rgb.shape[1]}x{raw_rgb.shape[0]}) -> AFTER ({proc_rgb.shape[1]}x{proc_rgb.shape[0]})", (14, 28), cv2.FONT_HERSHEY_SIMPLEX, 0.58, (20, 30, 45), 1, cv2.LINE_AA)

  os.makedirs(os.path.dirname(os.path.abspath(out_path)), exist_ok=True)
  Image.fromarray(canvas).save(out_path)


def preprocess_plate_pair(arg0_input_path, arg1_out_dir, arg2_options=None):
  """Pre-processes a camera-photographed plate or two-page spread pair into a clean PNG and metadata report."""
  #Convert from parameters
  in_path = str(arg0_input_path)
  options = dict(arg2_options or {})
  out_dir = str(arg1_out_dir)

  #Initialise options
  crop_mode = str(options.get("crop_margin", "auto")).strip().lower()
  flatten = bool(options.get("flatten_glare", True))
  locales = [x.strip() for x in str(options.get("locales", "de,en")).split(",") if x.strip()]
  pair_right = str(options.get("pair_right") or "").strip()
  rotate_mode = str(options.get("rotate", "auto")).strip().lower()
  strength = float(options.get("glare_strength", 0.65))

  #Guard clauses
  if not os.path.exists(in_path):
    raise FileNotFoundError(f"Input plate not found: {in_path}")
  if pair_right and not os.path.exists(pair_right):
    raise FileNotFoundError(f"Right-hand paired plate not found: {pair_right}")

  #Function body
  t0 = time.perf_counter()
  raw_l, proc_l, meta_l = _preprocess_single_plate(in_path, rotate_mode, locales, crop_mode, flatten, strength)
  stem = os.path.splitext(os.path.basename(in_path))[0]
  seam_x_px = None

  if pair_right:
    raw_r, proc_r, meta_r = _preprocess_single_plate(pair_right, rotate_mode, locales, crop_mode, flatten, strength)
    lh, lw = proc_l.shape[:2]
    rh, rw = proc_r.shape[:2]
    if rh != lh:
      rel_diff = abs(float(rh - lh)) / float(max(1, lh))
      if rel_diff <= 0.03:
        proc_r = cv2.resize(proc_r, (max(16, int(round(rw * (float(lh) / float(rh))))), lh), interpolation=cv2.INTER_AREA)
      elif rh > lh:
        proc_r = proc_r[:lh, :, :]
      else:
        pad_b = np.full((lh - rh, rw, 3), 248, dtype=np.uint8)
        proc_r = np.vstack((proc_r, pad_b))
    seam_x_px = int(lw)
    final_rgb = np.hstack((proc_l, proc_r))
    raw_preview = np.hstack((
      raw_l,
      cv2.resize(raw_r, (max(16, int(round(raw_r.shape[1] * (float(raw_l.shape[0]) / float(max(1, raw_r.shape[0])))))), raw_l.shape[0]), interpolation=cv2.INTER_AREA),
    ))
    r_stem = os.path.splitext(os.path.basename(pair_right))[0]
    stem = f"{stem}_plus_{r_stem}"
  else:
    meta_r = None
    final_rgb = proc_l
    raw_preview = raw_l

  gutter_detected, gutter_x_norm, rec_warp = _detect_gutter_and_warp_mode(final_rgb)

  os.makedirs(out_dir, exist_ok=True)
  out_png = os.path.join(out_dir, f"{stem}_preprocessed.png")
  prev_png = os.path.join(out_dir, f"{stem}_before_after.png")
  rep_json = os.path.join(out_dir, f"{stem}_preprocess_report.json")

  Image.fromarray(final_rgb).save(out_png)
  _save_before_after(raw_preview, final_rgb, prev_png, stem)

  report = {
    "before_after_png": os.path.abspath(prev_png),
    "gutter_detected": bool(gutter_detected),
    "gutter_x_norm": gutter_x_norm,
    "input_left": os.path.abspath(in_path),
    "input_right": os.path.abspath(pair_right) if pair_right else None,
    "left_meta": meta_l,
    "ok": True,
    "out_shape_px": [int(final_rgb.shape[0]), int(final_rgb.shape[1])],
    "preprocessed_png": os.path.abspath(out_png),
    "recommended_warp_mode": rec_warp,
    "right_meta": meta_r,
    "seam_x_px": seam_x_px,
  }
  with open(rep_json, "w", encoding="utf-8") as fh:
    json.dump(report, fh, indent=2)
  print(f"[preprocess] {stem} done in {time.perf_counter() - t0:.2f}s (rot={meta_l['rot_deg_cw']}, warp={rec_warp})", flush=True)

  #Return statement
  return report


def main():
  """CLI entrypoint pre-processing camera-photographed and book-spread atlas plates."""
  vge.assert_standardised_runtime()
  gco.apply_workstation_compute_profile(12)
  parser = argparse.ArgumentParser(description="Pre-process camera-photographed atlas plates and spreads.")
  parser.add_argument("--input", required=True)
  parser.add_argument("--out-dir", required=True)
  parser.add_argument("--pair-right", default="")
  parser.add_argument("--rotate", choices=["auto", "0", "90", "180", "270"], default="auto")
  parser.add_argument("--locales", default="de,en")
  parser.add_argument("--crop-margin", choices=["auto", "none"], default="auto")
  parser.add_argument("--flatten-glare", action=argparse.BooleanOptionalAction, default=True)
  parser.add_argument("--glare-strength", type=float, default=0.65)
  args = parser.parse_args()

  rep = preprocess_plate_pair(
    args.input, args.out_dir,
    arg2_options={
      "crop_margin": args.crop_margin,
      "flatten_glare": args.flatten_glare,
      "glare_strength": args.glare_strength,
      "locales": args.locales,
      "pair_right": args.pair_right,
      "rotate": args.rotate,
    },
  )
  print(json.dumps(rep))


if __name__ == "__main__":
  main()
