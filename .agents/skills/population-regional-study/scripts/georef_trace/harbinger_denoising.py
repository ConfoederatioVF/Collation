"""Harbinger v2.1 Step 1 (footprint/UI masks) & Step 2 (glyph-only protected OCR, Symbol API, rivers)."""

import hashlib
import json
import math
import os
import sys

import cv2
import numpy as np
from PIL import Image
Image.MAX_IMAGE_PIXELS = None
from scipy import ndimage
from skimage.morphology import skeletonize

try:
  import torch
  import torch.nn.functional as F
except Exception:
  torch = None
  F = None

TRACE_DIR = os.path.dirname(os.path.abspath(__file__))
if TRACE_DIR not in sys.path:
  sys.path.insert(0, TRACE_DIR)

import harbinger_config as hc  # noqa: E402
import harbinger_pattern_areas as hpat  # noqa: E402
import trace_segmentation_core as tsc  # noqa: E402

detect_pattern_areas_v2 = hpat.detect_pattern_areas_v2


def _gpu_jfa_inpaint(arg0_rgb_t, arg1_valid_t):
  """Fast exact nearest-valid-pixel inpainting returning `(1, 3, H, W)` float32 tensor on same device."""
  return hpat._gpu_jfa_inpaint_local(arg0_rgb_t, arg1_valid_t)


def fast_edt_inpaint(arg0_rgb, arg1_valid_mask):
  """Fast CPU exact nearest-valid-pixel inpainting preserving fill textures outside invalid holes."""
  return hpat._fast_edt_inpaint_local(arg0_rgb, arg1_valid_mask)


def gpu_bilateral_denoise(arg0_rgb_t, arg1_alpha_t, arg2_colour_thresh, arg3_radii_dilations=None):
  """Edge-preserving GPU range-weighted smoothing over `(1, 3, H, W)` float32 tensor."""
  #Convert from parameters
  alpha_t = arg1_alpha_t
  colour_thresh = max(1.0, float(arg2_colour_thresh))
  radii_dilations = arg3_radii_dilations or [(2, 2), (2, 1)]
  rgb_t = arg0_rgb_t

  #Declare local instance variables.
  sigma_r = max(5.0, colour_thresh * 1.45)
  inv_2sr2 = 1.0 / (2.0 * sigma_r * sigma_r)
  _, _, ch, cw = rgb_t.shape

  #Function body
  out = rgb_t
  for rad, dil in radii_dilations:
    pad = int(rad * dil)
    p_rgb = F.pad(out, (pad, pad, pad, pad), mode="replicate")
    p_alp = F.pad(alpha_t, (pad, pad, pad, pad), mode="constant", value=0.0)
    num = torch.zeros_like(out)
    den = torch.zeros_like(alpha_t) + 1e-6
    sigma_s2 = max(1.0, float(pad * pad) * 0.65)
    for dy in range(-rad, rad + 1):
      oy = dy * dil
      for dx in range(-rad, rad + 1):
        ox = dx * dil
        y0, x0 = pad + oy, pad + ox
        n_rgb = p_rgb[:, :, y0:y0 + ch, x0:x0 + cw]
        n_alp = p_alp[:, :, y0:y0 + ch, x0:x0 + cw]
        diff2 = torch.sum((n_rgb - out) ** 2, dim=1, keepdim=True)
        w_sp = math.exp(-float(oy * oy + ox * ox) / (2.0 * sigma_s2))
        w = torch.exp(-diff2 * inv_2sr2) * n_alp * w_sp
        num = num + n_rgb * w
        den = den + w
    out = torch.where(alpha_t > 0.5, num / den, out)

  #Return statement
  return out


def gpu_morph_grad(arg0_t, arg1_k=3):
  """Computes `k x k` morphological gradient on `(1, C, H, W)` CUDA tensor."""
  return hpat._gpu_morph_grad_local(arg0_t, arg1_k)


def extract_clean_plate_footprint(arg0_hr_rgb, arg1_scale=1):
  """Strips detached TPS warp-edge barcode strips and returns clean HR image, active footprint, and tight content bbox."""
  #Convert from parameters
  hr_rgb = np.asarray(arg0_hr_rgb, dtype=np.uint8)
  scale = max(1, int(arg1_scale))

  #Declare local instance variables.
  ch, cw = hr_rgb.shape[:2]
  non_white = np.any(hr_rgb < 252, axis=2)

  #Guard clauses
  if not np.any(non_white):
    #Return statement
    return hr_rgb.copy(), np.ones((ch, cw), dtype=bool), [0, 0, cw, ch], 0

  #Function body — Sever thin 1-5 px TPS warp-clamp strips along canvas borders before selecting main footprint
  eb = max(5, min(10, scale + 3))
  edge_band = np.zeros((ch, cw), dtype=bool)
  edge_band[:eb, :] = True
  edge_band[-eb:, :] = True
  edge_band[:, :eb] = True
  edge_band[:, -eb:] = True
  nw_er = cv2.morphologyEx(non_white.astype(np.uint8), cv2.MORPH_OPEN, np.ones((7, 7), np.uint8), borderType=cv2.BORDER_CONSTANT, borderValue=0) > 0
  non_white_clean = np.where(edge_band, nw_er, non_white)
  nl, lbl, st, _ = cv2.connectedComponentsWithStats(non_white_clean.astype(np.uint8), connectivity=8)
  if nl <= 1:
    #Return statement
    return hr_rgb.copy(), np.ones((ch, cw), dtype=bool), [0, 0, cw, ch], 0

  areas = st[1:, cv2.CC_STAT_AREA]
  max_idx = 1 + int(np.argmax(areas))
  max_area = int(st[max_idx, cv2.CC_STAT_AREA])
  mx0, my0 = int(st[max_idx, 0]), int(st[max_idx, 1])
  mx1, my1 = mx0 + int(st[max_idx, 2]), my0 + int(st[max_idx, 3])
  edge_sep = max(6, 2 * scale)
  strip_min_w = max(24, 3 * scale)
  edge_margin = max(6, scale + 2)

  keep = np.zeros(nl, dtype=bool)
  keep[max_idx] = True
  for ci in range(1, nl):
    if ci == max_idx:
      continue
    cx, cy, bw, bh, ca = [int(v) for v in st[ci, :5]]
    cx1, cy1 = cx + bw, cy + bh
    inside_main = (cx >= mx0 - 8) and (cy >= my0 - 8) and (cx1 <= mx1 + 8) and (cy1 <= my1 + 8)
    touches_edge = (cx <= edge_margin) or (cy <= edge_margin) or (cx1 >= (cw - edge_margin)) or (cy1 >= (ch - edge_margin))
    gap_x = max(0, cx - mx1, mx0 - cx1)
    gap_y = max(0, cy - my1, my0 - cy1)
    detached_far = max(gap_x, gap_y) >= edge_sep
    if touches_edge and min(bw, bh) <= strip_min_w and (detached_far or ca < max(600, int(0.005 * max_area))):
      continue
    if inside_main or ca >= max(400, int(0.025 * max_area)):
      keep[ci] = True

  kept_nw = keep[lbl]
  stripped_px = int(np.count_nonzero(non_white & (~kept_nw)))
  active_plate = ndimage.binary_fill_holes(kept_nw) if np.any(kept_nw) else np.ones((ch, cw), dtype=bool)
  clean_rgb = hr_rgb.copy()
  clean_rgb[~active_plate] = 255

  ys_p, xs_p = np.where(active_plate)
  if len(ys_p) > 0:
    pad = 12
    content_bbox = [
      max(0, int(xs_p.min()) - pad),
      max(0, int(ys_p.min()) - pad),
      min(cw, int(xs_p.max()) + 1 + pad),
      min(ch, int(ys_p.max()) + 1 + pad),
    ]
  else:
    content_bbox = [0, 0, cw, ch]

  #Return statement
  return clean_rgb, active_plate, content_bbox, stripped_px


def _mask_infoboxes(arg0_img_rgba):
  """Automatically detects and masks rectangular legend/infobox containers."""
  #Convert from parameters
  img_np = np.array(arg0_img_rgba).copy()

  #Declare local instance variables.
  img_h, img_w = img_np.shape[:2]
  total_area = img_h * img_w
  img_rgb = cv2.cvtColor(img_np, cv2.COLOR_RGBA2RGB)
  pad = 10
  img_pad = cv2.copyMakeBorder(img_rgb, pad, pad, pad, pad, cv2.BORDER_CONSTANT, value=[0, 0, 0])
  contours_pool = []
  gray_pad = cv2.cvtColor(img_pad, cv2.COLOR_RGB2GRAY)

  #Function body
  for t1, t2 in ((30, 100), (50, 150), (100, 200)):
    closed = cv2.dilate(cv2.Canny(gray_pad, t1, t2), np.ones((3, 3), np.uint8), iterations=1)
    cnts, _ = cv2.findContours(closed, cv2.RETR_LIST, cv2.CHAIN_APPROX_SIMPLE)
    contours_pool.extend(cnts)

  for th_mode in (cv2.ADAPTIVE_THRESH_MEAN_C, cv2.ADAPTIVE_THRESH_GAUSSIAN_C):
    th = cv2.adaptiveThreshold(gray_pad, 255, th_mode, cv2.THRESH_BINARY_INV, 11, 2)
    cnts, _ = cv2.findContours(th, cv2.RETR_LIST, cv2.CHAIN_APPROX_SIMPLE)
    contours_pool.extend(cnts)

  mask_rects_pad = np.zeros(img_pad.shape[:2], dtype=np.uint8)
  for cnt in contours_pool:
    x, y, w, h = cv2.boundingRect(cnt)
    bbox_area = w * h
    if bbox_area < (total_area * 0.001) or bbox_area > (total_area * 0.50) or bbox_area == 0:
      continue
    if (cv2.contourArea(cnt) / bbox_area) > 0.88:
      peri = cv2.arcLength(cnt, True)
      if len(cv2.approxPolyDP(cnt, 0.02 * peri, True)) <= 8:
        cv2.rectangle(mask_rects_pad, (x, y), (x + w, y + h), 255, -1)

  mask_rects = mask_rects_pad[pad:-pad, pad:-pad]
  final_mask = cv2.dilate(mask_rects, cv2.getStructuringElement(cv2.MORPH_RECT, (7, 7)), iterations=1)
  img_np[final_mask == 255] = (0, 0, 0, 0)

  #Return statement
  return Image.fromarray(img_np)


def apply_ui_masks(arg0_rgb, arg1_alpha_mask, arg2_ui_cfg, arg3_scale=1):
  """Masks VLM-supplied UI/legend bounding boxes, infoboxes, and optional outer plate margins."""
  #Convert from parameters
  active_alpha = (arg1_alpha_mask > 0).copy()
  scale = max(1, int(arg3_scale))
  ui_cfg = arg2_ui_cfg or {}
  work_rgb = arg0_rgb.copy()

  #Declare local instance variables.
  ch, cw = work_rgb.shape[:2]
  ui_excl = np.zeros((ch, cw), dtype=bool)
  raw_ui_masks = ui_cfg.get("ui_masks") or []
  rect_ui_masks = [m for m in raw_ui_masks if not (isinstance(m, (list, tuple)) and len(m) >= 3 and isinstance(m[0], (list, tuple)))]
  boxes = tsc._resolve_exclude_boxes(rect_ui_masks, ch, cw, scale, ui_cfg.get("coord_space", "hr"))

  #Function body
  for x0, y0, x1, y1 in boxes:
    if x1 > x0 and y1 > y0:
      ui_excl[y0:y1, x0:x1] = True
  for raw_m in raw_ui_masks:
    if isinstance(raw_m, (list, tuple)) and len(raw_m) >= 3 and isinstance(raw_m[0], (list, tuple)):
      poly_pts = np.array([[int(round(float(p[0]))), int(round(float(p[1])))] for p in raw_m], dtype=np.int32)
      poly_u8 = np.zeros((ch, cw), dtype=np.uint8)
      cv2.fillPoly(poly_u8, [poly_pts], 1)
      ui_excl |= poly_u8 > 0

  margin_px = int(ui_cfg.get("strip_margin_frame_px", 0))
  if margin_px > 0:
    non_w = np.any(work_rgb < 252, axis=2)
    plate_fill = ndimage.binary_fill_holes(non_w) if np.any(non_w) else active_alpha
    ker_m = np.ones((2 * margin_px + 1, 2 * margin_px + 1), dtype=np.uint8)
    inner_plate = cv2.erode(plate_fill.astype(np.uint8), ker_m) > 0
    ui_excl |= plate_fill & (~inner_plate)

  if bool(ui_cfg.get("mask_legends", False)):
    rgba = np.dstack((work_rgb, np.where(active_alpha & (~ui_excl), 255, 0).astype(np.uint8)))
    masked_np = np.array(_mask_infoboxes(Image.fromarray(rgba, mode="RGBA")))
    ui_excl |= active_alpha & (masked_np[:, :, 3] == 0)

  active_alpha &= ~ui_excl
  work_rgb[ui_excl] = 0

  #Return statement
  return work_rgb, active_alpha, ui_excl


def _bbox_iou_aabb(arg0_b1, arg1_b2):
  """Computes axis-aligned bounding-box IoU between two quad point lists."""
  a = np.asarray(arg0_b1, dtype=np.float32)
  b = np.asarray(arg1_b2, dtype=np.float32)
  ax0, ay0, ax1, ay1 = float(a[:, 0].min()), float(a[:, 1].min()), float(a[:, 0].max()), float(a[:, 1].max())
  bx0, by0, bx1, by1 = float(b[:, 0].min()), float(b[:, 1].min()), float(b[:, 0].max()), float(b[:, 1].max())
  ix0, iy0, ix1, iy1 = max(ax0, bx0), max(ay0, by0), min(ax1, bx1), min(ay1, by1)
  if ix1 <= ix0 or iy1 <= iy0:
    return 0.0
  inter = (ix1 - ix0) * (iy1 - iy0)
  union = max(1e-3, (ax1 - ax0) * (ay1 - ay0) + (bx1 - bx0) * (by1 - by0) - inter)
  return inter / union


def detect_multi_angle_ocr(arg0_caches, arg1_active_alpha, arg2_img_path, arg3_text_cfg, arg4_stroke_wall=None):
  """Runs cached GPU multi-angle EasyOCR (`v3` tight word grouping) and extracts border-protected glyph-only masks."""
  #Convert from parameters
  active_alpha = arg1_active_alpha > 0
  caches = arg0_caches
  img_path = str(arg2_img_path or "").strip()
  stroke_wall = (arg4_stroke_wall > 0) if arg4_stroke_wall is not None else np.zeros(caches["gray"].shape[:2], dtype=bool)
  text_cfg = arg3_text_cfg or {}

  #Declare local instance variables.
  ch, cw = caches["gray"].shape[:2]
  raw_txt_box = np.zeros((ch, cw), dtype=bool)
  rgb = caches["rgb"]
  text_glyph_mask = np.zeros((ch, cw), dtype=bool)
  text_inpaint_mask = np.zeros((ch, cw), dtype=bool)
  width_ths = float(text_cfg.get("width_ths", 0.50))

  #Guard clauses
  if not bool(text_cfg.get("enabled", True)) or tsc.easyocr is None or not np.any(active_alpha):
    #Return statement
    return {"boxes": [], "raw_txt_box": raw_txt_box, "text_glyph_mask": text_glyph_mask, "text_inpaint_mask": text_inpaint_mask}

  #Function body
  angles = [float(a) for a in (text_cfg.get("angles_deg") or [0, -45, 45, 90])]
  locales = list(text_cfg.get("locales") or ["en"])
  min_p0 = float(text_cfg.get("min_prob_0", 0.05))
  min_prot = float(text_cfg.get("min_prob_rot", 0.14))
  digest = hashlib.md5(rgb.tobytes()).hexdigest()[:12]
  sig = f"v5:{ch}x{cw}:{digest}:wt={width_ths:.2f}:p0={min_p0:.2f}:pr={min_prot:.2f}:" + ",".join(sorted(str(x) for x in locales)) + ":" + ",".join(f"{a:g}" for a in angles)
  cache_path = (img_path + ".harbinger_ocr_v5_cache.json") if img_path else ""

  boxes = None
  if cache_path and os.path.exists(cache_path):
    try:
      with open(cache_path, "r", encoding="utf-8") as fh:
        cached = json.load(fh)
      if cached.get("signature") == sig:
        boxes = cached.get("boxes", [])
    except Exception:
      boxes = None

  if boxes is None:
    raw_hits = []
    try:
      reader = tsc._get_ocr_reader(locales)
      if reader is not None:
        for ang in angles:
          ang_n = ((ang + 180.0) % 360.0) - 180.0
          if abs(ang_n) < 1e-3:
            for bbox, txt, prob in reader.readtext(rgb, width_ths=width_ths, paragraph=False):
              if float(prob) >= min_p0 and str(txt).strip():
                pts = [[int(np.clip(round(pt[0]), 0, cw - 1)), int(np.clip(round(pt[1]), 0, ch - 1))] for pt in bbox]
                raw_hits.append({"angle_deg": 0.0, "bbox": pts, "prob": float(prob), "text": str(txt).strip()})
          elif abs(ang_n - 90.0) < 1e-3:
            rot = cv2.rotate(rgb, cv2.ROTATE_90_CLOCKWISE)
            for bbox, txt, prob in reader.readtext(rot, width_ths=width_ths, paragraph=False):
              if float(prob) >= min_prot and str(txt).strip():
                pts = [[int(np.clip(round(pt[1]), 0, cw - 1)), int(np.clip(round(ch - 1 - pt[0]), 0, ch - 1))] for pt in bbox]
                raw_hits.append({"angle_deg": 90.0, "bbox": pts, "prob": float(prob), "text": str(txt).strip()})
          elif abs(ang_n + 90.0) < 1e-3:
            rot = cv2.rotate(rgb, cv2.ROTATE_90_COUNTERCLOCKWISE)
            for bbox, txt, prob in reader.readtext(rot, width_ths=width_ths, paragraph=False):
              if float(prob) >= min_prot and str(txt).strip():
                pts = [[int(np.clip(round(cw - 1 - pt[1]), 0, cw - 1)), int(np.clip(round(pt[0]), 0, ch - 1))] for pt in bbox]
                raw_hits.append({"angle_deg": -90.0, "bbox": pts, "prob": float(prob), "text": str(txt).strip()})
          else:
            rad = math.radians(ang_n)
            ca, sa = abs(math.cos(rad)), abs(math.sin(rad))
            nw = int(math.ceil(cw * ca + ch * sa))
            nh = int(math.ceil(cw * sa + ch * ca))
            rot_mat = cv2.getRotationMatrix2D((cw * 0.5, ch * 0.5), ang_n, 1.0)
            rot_mat[0, 2] += (nw * 0.5) - (cw * 0.5)
            rot_mat[1, 2] += (nh * 0.5) - (ch * 0.5)
            rot_rgb = cv2.warpAffine(rgb, rot_mat, (nw, nh), flags=cv2.INTER_LINEAR, borderValue=(255, 255, 255))
            ds = min(1.0, 2000.0 / float(max(nh, nw))) if max(nh, nw) > 2000 else 1.0
            det_img = cv2.resize(rot_rgb, (max(16, int(round(nw * ds))), max(16, int(round(nh * ds)))), interpolation=cv2.INTER_AREA) if ds < 1.0 else rot_rgb
            inv_mat = cv2.invertAffineTransform(rot_mat)
            for bbox, txt, prob in reader.readtext(det_img, width_ths=width_ths, paragraph=False):
              if float(prob) >= min_prot and str(txt).strip():
                arr = np.asarray(bbox, dtype=np.float64) / ds
                ones = np.ones((arr.shape[0], 1), dtype=np.float64)
                mapped = np.hstack([arr, ones]) @ inv_mat.T
                pts = [[int(np.clip(round(p[0]), 0, cw - 1)), int(np.clip(round(p[1]), 0, ch - 1))] for p in mapped]
                raw_hits.append({"angle_deg": ang_n, "bbox": pts, "prob": float(prob), "text": str(txt).strip()})
    except Exception as exc:
      print(f"[harbinger_denoising] Multi-angle OCR fallback ({exc})", file=sys.stderr)

    raw_hits.sort(key=lambda d: -float(d["prob"]))
    boxes = []
    for item in raw_hits:
      if any(_bbox_iou_aabb(item["bbox"], prev["bbox"]) > 0.65 for prev in boxes):
        continue
      boxes.append(item)
    if cache_path:
      try:
        with open(cache_path, "w", encoding="utf-8") as fh:
          json.dump({"boxes": boxes, "signature": sig}, fh)
      except Exception:
        pass

  if boxes:
    res_m = _rasterise_ocr_boxes_masks(caches, active_alpha, boxes, text_cfg, stroke_wall)
    raw_txt_box = res_m["raw_txt_box"]
    text_glyph_mask = res_m["text_glyph_mask"]
    text_inpaint_mask = res_m["text_inpaint_mask"]

  #Return statement
  return {
    "boxes": boxes or [],
    "raw_txt_box": raw_txt_box,
    "text_glyph_mask": text_glyph_mask,
    "text_inpaint_mask": text_inpaint_mask,
  }


def _rasterise_ocr_boxes_masks(arg0_caches, arg1_active_alpha, arg2_boxes, arg3_text_cfg, arg4_stroke_wall=None):
  """Extracts glyph masks verbatim via Harbinger.Segmentation (`adaptiveThreshold(11, 2)` & OCR polygons + `text_buffer`)."""
  #Convert from parameters
  active_alpha = arg1_active_alpha > 0
  boxes = arg2_boxes or []
  caches = arg0_caches
  protected_border = (arg4_stroke_wall > 0) if arg4_stroke_wall is not None else np.zeros(caches["gray"].shape[:2], dtype=bool)
  text_cfg = arg3_text_cfg or {}

  #Declare local instance variables.
  blk = max(7, int(text_cfg.get("adaptive_block_size", 11)) | 1)
  c_val = float(text_cfg.get("adaptive_c", 2.0))
  ch, cw = caches["gray"].shape[:2]
  glyph_core = np.zeros((ch, cw), dtype=bool)
  min_ink = float(text_cfg.get("min_ink_contrast", 18.0))
  protect_en = bool(text_cfg.get("protect_border_corridor", True))
  raw_txt_box = np.zeros((ch, cw), dtype=bool)
  text_glyph_mask = np.zeros((ch, cw), dtype=bool)
  text_inpaint_mask = np.zeros((ch, cw), dtype=bool)
  total_area = ch * cw

  #Guard clauses
  if not boxes or not bool(text_cfg.get("enabled", True)) or not np.any(active_alpha):
    #Return statement
    return {"raw_txt_box": raw_txt_box, "text_glyph_mask": text_glyph_mask, "text_inpaint_mask": text_inpaint_mask}

  #Function body — Upstream Harbinger.Segmentation adaptive Gaussian threshold (11, 2) + thin-ink blackhat/colour cues
  gray = caches["gray"]
  prot_use = protected_border if protect_en else np.zeros((ch, cw), dtype=bool)
  ink_gate = caches["blackhat_ms"] >= 7.0
  adapt_fg = (cv2.adaptiveThreshold(gray, 255, cv2.ADAPTIVE_THRESH_GAUSSIAN_C, cv2.THRESH_BINARY_INV, blk, c_val) > 0) & ink_gate
  ink_fg = (caches["bg_lum_drop_med"] >= 12.0) & (caches["blackhat_ms"] >= 12.0)
  colour_fg = (caches["bg_lab_dist"] >= min_ink) & (caches["chroma_dev"] >= 16.0) & ((caches["bg_lum_drop"] >= 8.0) | (caches["blackhat_ms"] >= 8.0))
  glyph_cue = (adapt_fg | ink_fg | colour_fg) & active_alpha
  k3_cross = cv2.getStructuringElement(cv2.MORPH_CROSS, (3, 3))

  for item in boxes:
    pts = np.asarray(item["bbox"], dtype=np.int32)
    if pts.shape[0] < 3:
      continue
    (_, _), (rw_b, rh_b), _ = cv2.minAreaRect(pts.astype(np.float32))
    r_short = float(min(rw_b, rh_b))
    r_long = float(max(rw_b, rh_b))
    ang_abs = abs(float(item.get("angle_deg", 0.0)))
    prob_b = float(item.get("prob", 1.0))
    txt_str = str(item.get("text") or "")
    n_alpha = sum(ch_t.isalpha() for ch_t in txt_str)
    n_alnum = sum(ch_t.isalnum() for ch_t in txt_str)
    if n_alnum == 0:
      continue
    if ang_abs > 1.0:
      if n_alpha == 0:
        continue
      if n_alpha <= 2 and (r_long >= 48.0 or r_short >= 32.0 or prob_b < 0.75):
        continue
      if (r_short >= 62.0 and n_alnum <= 4) or r_short >= 95.0:
        continue
    elif n_alnum <= 2 and r_short >= 65.0:
      continue
    bx0 = max(0, int(pts[:, 0].min()))
    by0 = max(0, int(pts[:, 1].min()))
    bx1 = min(cw, int(pts[:, 0].max()) + 1)
    by1 = min(ch, int(pts[:, 1].max()) + 1)
    if bx1 <= bx0 or by1 <= by0:
      continue

    sub_poly = np.zeros((by1 - by0, bx1 - bx0), dtype=np.uint8)
    cv2.fillPoly(sub_poly, [pts - np.array([[bx0, by0]], dtype=np.int32)], 255)
    poly_area = int(np.count_nonzero(sub_poly > 0))
    if poly_area <= 8 or float(poly_area) > (float(total_area) * 0.10):
      continue

    in_box = (sub_poly > 0) & active_alpha[by0:by1, bx0:bx1]
    if not np.any(in_box):
      continue
    raw_txt_box[by0:by1, bx0:bx1] |= in_box
    stroke_mask = in_box & glyph_cue[by0:by1, bx0:bx1]
    if np.any(stroke_mask):
      glyph_core[by0:by1, bx0:bx1] |= stroke_mask

  g_dil = max(0, min(3, int(text_cfg.get("glyph_dilate_px", 0))))
  if g_dil >= 1 and np.any(glyph_core):
    text_glyph_mask = (cv2.dilate(glyph_core.astype(np.uint8), k3_cross, iterations=g_dil) > 0) & (~prot_use) & active_alpha
  else:
    text_glyph_mask = glyph_core & (~prot_use) & active_alpha

  t_buf = max(1, min(50, int(text_cfg.get("text_buffer", 7))))
  if t_buf >= 2 and np.any(text_glyph_mask):
    text_kernel = cv2.getStructuringElement(cv2.MORPH_RECT, (t_buf, t_buf))
    text_inpaint_mask = (cv2.dilate(text_glyph_mask.astype(np.uint8), text_kernel) > 0) & (~prot_use) & active_alpha
  else:
    text_inpaint_mask = text_glyph_mask.copy()

  #Return statement
  return {"raw_txt_box": raw_txt_box, "text_glyph_mask": text_glyph_mask, "text_inpaint_mask": text_inpaint_mask}


def _count_star_radial_peaks(arg0_cnt, arg1_sub_mask):
  """Counts radial perimeter peaks to distinguish star symbols from polygons and discs."""
  mom = cv2.moments(arg1_sub_mask)
  if mom["m00"] <= 1e-3:
    return 0
  cx = mom["m10"] / mom["m00"]
  cy = mom["m01"] / mom["m00"]
  pts = arg0_cnt.reshape(-1, 2).astype(np.float64)
  if len(pts) < 8:
    return 0
  ang = np.arctan2(pts[:, 1] - cy, pts[:, 0] - cx)
  order = np.argsort(ang)
  pts_s = pts[order]
  dists = np.hypot(pts_s[:, 0] - cx, pts_s[:, 1] - cy)
  n_b = 36
  bins = np.zeros(n_b, dtype=np.float64)
  ang_s = ang[order]
  b_idx = np.clip(np.floor(((ang_s + math.pi) / (2.0 * math.pi)) * n_b).astype(np.int32), 0, n_b - 1)
  for bi in range(n_b):
    sel = dists[b_idx == bi]
    if len(sel) > 0:
      bins[bi] = float(np.max(sel))
  for bi in range(n_b):
    if bins[bi] == 0.0:
      bins[bi] = 0.5 * (bins[(bi - 1) % n_b] + bins[(bi + 1) % n_b])
  sm = np.array([0.25 * bins[(i - 1) % n_b] + 0.5 * bins[i] + 0.25 * bins[(i + 1) % n_b] for i in range(n_b)])
  med = float(np.median(sm))
  peaks = 0
  for i in range(n_b):
    if sm[i] >= sm[(i - 1) % n_b] and sm[i] > sm[(i + 1) % n_b] and sm[i] >= (1.14 * med):
      peaks += 1
  return peaks


def _detect_shape_in_mask(arg0_cand_u8, arg1_shape_name, arg2_radius_px=None):
  """Detects one declarative symbol primitive (`circle_hollow|circle_solid|square|star|triangle|cross`)."""
  #Convert from parameters
  cand_u8 = (arg0_cand_u8 > 0).astype(np.uint8)
  rad_pair = arg2_radius_px or [3, 15]
  shape_name = str(arg1_shape_name).strip().lower()

  #Declare local instance variables.
  ch, cw = cand_u8.shape[:2]
  d_max = max(8, 2 * int(rad_pair[1]) + 4)
  d_min = max(4, 2 * int(rad_pair[0]) - 1)
  max_hole_a = min(280.0, math.pi * (float(rad_pair[1]) ** 2) * 0.90)
  min_solid_a = max(12.0, 0.55 * math.pi * (float(max(3, int(rad_pair[0]))) ** 2))
  out_u8 = np.zeros((ch, cw), dtype=np.uint8)
  r_min = max(2, int(rad_pair[0]))

  #Guard clauses
  if not np.any(cand_u8):
    #Return statement
    return out_u8 > 0

  #Function body
  contours, hierarchy = cv2.findContours(cand_u8, cv2.RETR_CCOMP, cv2.CHAIN_APPROX_SIMPLE)
  if hierarchy is None or not contours:
    #Return statement
    return out_u8 > 0
  hier = hierarchy[0]

  for idx, cnt in enumerate(contours):
    parent = int(hier[idx][3])
    child = int(hier[idx][2])
    x, y, w, h = cv2.boundingRect(cnt)
    aspect = float(max(w, h)) / float(max(1, min(w, h)))
    c_area = abs(float(cv2.contourArea(cnt)))
    peri = float(cv2.arcLength(cnt, True))
    circ = (4.0 * math.pi * c_area) / max(1e-3, peri * peri)

    if shape_name == "circle_hollow":
      if parent == -1 and child != -1:
        if d_min <= w <= d_max and d_min <= h <= d_max and aspect <= 1.55 and c_area >= 12.0 and circ >= 0.50:
          hole_a = 0.0
          ch_i = child
          while ch_i != -1:
            hole_a += abs(float(cv2.contourArea(contours[ch_i])))
            ch_i = int(hier[ch_i][0])
          if (0.08 * c_area) <= hole_a <= (0.82 * c_area):
            cv2.drawContours(out_u8, [cnt], 0, 1, -1)
      elif parent != -1:
        fill_rat = c_area / float(max(1, w * h))
        if (
          max(3, 2 * r_min - 4) <= w <= d_max - 2
          and max(3, 2 * r_min - 4) <= h <= d_max - 2
          and aspect <= 1.38
          and max(6.0, 0.45 * math.pi * ((max(2, r_min - 1)) ** 2)) <= c_area <= max_hole_a
          and circ >= 0.64
          and fill_rat >= 0.52
        ):
          rim = max(2, min(5, int(round(0.32 * max(w, h)))))
          xa, ya = max(0, x - rim - 1), max(0, y - rim - 1)
          xb, yb = min(cw, x + w + rim + 1), min(ch, y + h + rim + 1)
          loc_hole = np.zeros((yb - ya, xb - xa), dtype=np.uint8)
          cv2.drawContours(loc_hole, [cnt - np.array([[[xa, ya]]])], 0, 1, -1)
          loc_dil = cv2.dilate(loc_hole, cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (2 * rim + 1, 2 * rim + 1)))
          out_u8[ya:yb, xa:xb] |= (loc_dil & cand_u8[ya:yb, xa:xb]) | loc_hole
      continue

    if parent != -1 or child != -1:
      continue
    if not (d_min <= w <= d_max and d_min <= h <= d_max):
      continue

    hull = cv2.convexHull(cnt)
    hull_a = max(1e-3, float(cv2.contourArea(hull)))
    solidity = c_area / hull_a

    if shape_name == "circle_solid":
      if aspect <= 1.38 and c_area >= min_solid_a and circ >= 0.70 and solidity >= 0.82:
        cv2.drawContours(out_u8, [cnt], 0, 1, -1)
    elif shape_name == "square":
      if aspect <= 1.38 and c_area >= 16.0 and solidity >= 0.80:
        approx = cv2.approxPolyDP(cnt, 0.055 * peri, True)
        if len(approx) == 4 and cv2.isContourConvex(approx):
          pts4 = approx.reshape(4, 2).astype(np.float64)
          ok_sq = True
          lens = []
          for ki in range(4):
            v1 = pts4[(ki + 1) % 4] - pts4[ki]
            v2 = pts4[(ki - 1) % 4] - pts4[ki]
            l1, l2 = math.hypot(v1[0], v1[1]), math.hypot(v2[0], v2[1])
            lens.append(l1)
            cos_v = abs((v1[0] * v2[0] + v1[1] * v2[1]) / max(1e-6, l1 * l2))
            if cos_v > 0.42:
              ok_sq = False
              break
          if ok_sq and (max(lens) / max(1e-3, min(lens))) <= 1.48:
            cv2.drawContours(out_u8, [cnt], 0, 1, -1)
    elif shape_name == "triangle":
      if aspect <= 1.65 and c_area >= 16.0 and solidity >= 0.72 and (c_area / float(max(1, w * h))) < 0.78:
        if any(len(cv2.approxPolyDP(cnt, eps_f * peri, True)) == 3 for eps_f in (0.06, 0.08, 0.10)):
          cv2.drawContours(out_u8, [cnt], 0, 1, -1)
    elif shape_name == "star":
      if aspect <= 1.50 and c_area >= 20.0 and 0.28 <= solidity <= 0.78:
        loc_m = np.zeros((h + 2, w + 2), dtype=np.uint8)
        cv2.drawContours(loc_m, [cnt - np.array([[[x - 1, y - 1]]])], 0, 1, -1)
        if _count_star_radial_peaks(cnt, loc_m) >= 4:
          cv2.drawContours(out_u8, [cnt], 0, 1, -1)
    elif shape_name == "cross":
      if aspect <= 1.50 and c_area >= 14.0 and 0.24 <= solidity <= 0.75:
        loc_m = np.zeros((h + 2, w + 2), dtype=np.uint8)
        cv2.drawContours(loc_m, [cnt - np.array([[[x - 1, y - 1]]])], 0, 1, -1)
        sk = skeletonize(loc_m > 0)
        nb = cv2.filter2D(sk.astype(np.uint8), -1, np.array([[1, 1, 1], [1, 0, 1], [1, 1, 1]], dtype=np.uint8), borderType=cv2.BORDER_CONSTANT)
        if int(np.count_nonzero(sk & (nb == 1))) >= 3 and int(np.count_nonzero(sk & (nb >= 3))) >= 1 and _count_star_radial_peaks(cnt, loc_m) <= 4:
          cv2.drawContours(out_u8, [cnt], 0, 1, -1)

  #Return statement
  return out_u8 > 0


def detect_symbols_api(arg0_caches, arg1_active_alpha, arg2_symbol_cfg, arg3_scale=1):
  """Detects map symbols using declarative geometric rules plus composable catch-all shapes/colour thresholds."""
  #Convert from parameters
  active_alpha = arg1_active_alpha > 0
  caches = arg0_caches
  scale = max(1, int(arg3_scale))
  sym_cfg = arg2_symbol_cfg or {}

  #Declare local instance variables.
  ch, cw = caches["gray"].shape[:2]
  counts = {}
  excl_rules = sym_cfg.get("exclude_colour_ranges") or []
  mode = str(sym_cfg.get("mode", "all")).strip().lower()
  sym_mask = np.zeros((ch, cw), dtype=bool)

  #Guard clauses
  if mode == "off" or not np.any(active_alpha):
    #Return statement
    return sym_mask, counts

  #Function body
  if excl_rules:
    excl_m = tsc._eval_color_rule_mask(
      caches["rgb"], caches["hsv"], caches["lab_f32"], caches["gray"], caches["blackhat"],
      excl_rules, scale, arg7_chroma_dev=caches["chroma_dev"], arg8_extra_maps=caches,
    ) & active_alpha
  else:
    excl_m = np.zeros((ch, cw), dtype=bool)

  bg_dist = caches.get("bg_lab_dist", caches["chroma_dev"])
  default_ink = (
    ((caches["blackhat"] >= 16.0) & (caches["gray"] < 185))
    | ((caches["hsv"][:, :, 1] >= 85) & ((caches["hsv"][:, :, 0] <= 12) | (caches["hsv"][:, :, 0] >= 168)) & (caches["hsv"][:, :, 2] < 225) & (bg_dist >= 16.0))
  ) & active_alpha & (~excl_m)

  if mode in ("colour_ranges", "hybrid"):
    for rule in (sym_cfg.get("rules") or []):
      if not isinstance(rule, dict):
        continue
      sh_name = str(rule.get("shape") or "circle_hollow").strip().lower()
      rad_px = rule.get("radius_px") or [3, 15]
      has_col_keys = any(k in rule for k in ("rgb", "hex", "hsv_min", "rgb_min", "lab_min", "max_gray", "min_gray", "min_sat", "max_sat", "blackhat_min", "chroma_dev_min", "min_r_minus_gb", "min_bg_lum_drop", "min_bg_lab_dist"))
      cand = (
        tsc._eval_color_rule_mask(caches["rgb"], caches["hsv"], caches["lab_f32"], caches["gray"], caches["blackhat"], [rule], scale, arg7_chroma_dev=caches["chroma_dev"], arg8_extra_maps=caches)
        if has_col_keys else default_ink
      ) & active_alpha & (~excl_m)
      hit = _detect_shape_in_mask(cand.astype(np.uint8), sh_name, rad_px)
      sym_mask |= hit
      counts[str(rule.get("label") or rule.get("name") or sh_name)] = int(np.count_nonzero(hit))

  if mode in ("hybrid", "all"):
    ca = sym_cfg.get("catch_all") or {}
    rad_px = ca.get("radius_px") or [3, 15]
    ct_spec = ca.get("colour_threshold")
    if ct_spec is not None:
      ca_cand = hc.eval_colour_threshold_mask(caches, ct_spec, active_alpha, scale) & (~excl_m) & (~sym_mask)
    else:
      ca_cand = default_ink & (~sym_mask)
    for sh_name in (ca.get("shapes") or ["circle_hollow", "circle_solid", "square"]):
      hit = _detect_shape_in_mask(ca_cand.astype(np.uint8), sh_name, rad_px)
      sym_mask |= hit
      counts[f"catch_all_{sh_name}"] = int(np.count_nonzero(hit))

  if np.any(sym_mask):
    sym_mask = (cv2.dilate(sym_mask.astype(np.uint8), np.ones((3, 3), np.uint8)) > 0) & active_alpha

  #Return statement
  return sym_mask, counts


def detect_rivers_mask(arg0_caches, arg1_active_alpha, arg2_river_cfg, arg3_scale=1):
  """Extracts non-administrative hydrography rivers from named rules + catch-all blue hydrography."""
  #Convert from parameters
  active_alpha = arg1_active_alpha > 0
  caches = arg0_caches
  river_cfg = arg2_river_cfg or {}
  scale = max(1, int(arg3_scale))

  #Declare local instance variables.
  ch, cw = caches["gray"].shape[:2]
  mode = str(river_cfg.get("mode", "all")).strip().lower()
  riv_mask = np.zeros((ch, cw), dtype=bool)

  #Guard clauses
  if mode == "off" or not np.any(active_alpha):
    #Return statement
    return riv_mask

  #Function body
  excl_rules = river_cfg.get("exclude_colour_ranges") or []
  excl_m = (
    tsc._eval_color_rule_mask(caches["rgb"], caches["hsv"], caches["lab_f32"], caches["gray"], caches["blackhat"], excl_rules, scale, arg7_chroma_dev=caches["chroma_dev"], arg8_extra_maps=caches) & active_alpha
    if excl_rules else np.zeros((ch, cw), dtype=bool)
  )

  if mode in ("colour_ranges", "hybrid"):
    rules = river_cfg.get("rules") or []
    if rules:
      riv_mask |= tsc._eval_color_rule_mask(
        caches["rgb"], caches["hsv"], caches["lab_f32"], caches["gray"], caches["blackhat"],
        rules, scale, arg7_chroma_dev=caches["chroma_dev"], arg8_extra_maps=caches,
      ) & active_alpha & (~excl_m)

  if mode in ("hybrid", "all"):
    ca = river_cfg.get("catch_all") or {}
    if ca.get("enabled", True):
      riv_mask |= hc.eval_colour_threshold_mask(caches, ca.get("colour_threshold"), active_alpha, scale) & (~excl_m)

  #Return statement
  return riv_mask & active_alpha


def run_stage0_denoise(arg0_src_rgb, arg1_alpha_mask, arg2_ocr_boxes, arg3_cfg, arg4_scale=1, arg5_img_path="", arg6_protected_border=None, arg7_use_cuda=False, arg8_precomputed=None):
  """Shared Stage 0: UI masking, border-protected glyph OCR, symbols, rivers, and coastal-safe Telea base cleanup."""
  #Convert from parameters
  alpha_mask = arg1_alpha_mask > 0
  cfg = arg3_cfg or {}
  img_path = str(arg5_img_path or "").strip()
  ocr_boxes_in = arg2_ocr_boxes
  pre = arg8_precomputed if isinstance(arg8_precomputed, dict) else None
  prot_in = arg6_protected_border
  scale = max(1, int(arg4_scale))
  src_rgb = np.asarray(arg0_src_rgb, dtype=np.uint8)
  use_cuda = bool(arg7_use_cuda)

  #Declare local instance variables.
  river_cfg = cfg["river"]
  symbol_cfg = cfg["symbol"]
  text_cfg = cfg["text"]
  ui_cfg = cfg["ui"]

  #Function body
  if pre is not None and "work_rgb" in pre and "caches" in pre:
    work_rgb = pre["work_rgb"]
    active_alpha = pre["active_alpha"] > 0
    ui_excl = pre["ui_excl"] > 0
    caches = pre["caches"]
  else:
    work_rgb, active_alpha, ui_excl = apply_ui_masks(src_rgb, alpha_mask, ui_cfg, arg3_scale=scale)
    caches = hc.compute_channel_caches(work_rgb, scale, text_cfg["blackhat_ksize"], arg3_use_cuda=use_cuda)
  prot_use = (prot_in > 0) & active_alpha if prot_in is not None else np.zeros(active_alpha.shape[:2], dtype=bool)
  if ocr_boxes_in is None:
    ocr_res = detect_multi_angle_ocr(caches, active_alpha, img_path, text_cfg, arg4_stroke_wall=prot_use)
  else:
    res_m = _rasterise_ocr_boxes_masks(caches, active_alpha, ocr_boxes_in, text_cfg, arg4_stroke_wall=prot_use)
    ocr_res = {"boxes": ocr_boxes_in, **res_m}

  symbol_mask, symbol_counts = detect_symbols_api(caches, active_alpha, symbol_cfg, arg3_scale=scale)
  river_mask = detect_rivers_mask(caches, active_alpha, river_cfg, arg3_scale=scale)

  #Dilate symbol_mask by 2 px for Stage 0 Telea inpainting so 1-2 px black outline frames around capital squares/dots vanish cleanly
  sym_inpaint = (cv2.dilate(symbol_mask.astype(np.uint8), np.ones((5, 5), np.uint8)) > 0) & (~prot_use) if np.any(symbol_mask) else symbol_mask
  hole_mask = (ocr_res["text_inpaint_mask"] | sym_inpaint | (river_mask & (~prot_use))) & active_alpha
  valid_src = active_alpha & (~hole_mask)
  if not np.any(valid_src) or not np.any(hole_mask):
    denoised_base_rgb = work_rgb.copy()
    denoised_base_rgb[~active_alpha] = 0
  else:
    padded_rgb = work_rgb.copy()
    if not bool(np.all(active_alpha)):
      sea_ext = ~active_alpha
      _, sea_idx = ndimage.distance_transform_edt(~valid_src, return_indices=True)
      padded_rgb[sea_ext] = work_rgb[sea_idx[0], sea_idx[1]][sea_ext]
    denoised_base_rgb = cv2.inpaint(padded_rgb, (hole_mask.astype(np.uint8) * 255), 3.0, cv2.INPAINT_TELEA)
    denoised_base_rgb[~active_alpha] = 0

  #Return statement
  return {
    "active_alpha": active_alpha,
    "caches": caches,
    "denoised_base_rgb": denoised_base_rgb,
    "ocr_boxes": ocr_res["boxes"],
    "protected_border": prot_use,
    "raw_txt_box": ocr_res["raw_txt_box"],
    "river_mask": river_mask,
    "symbol_counts": symbol_counts,
    "symbol_mask": symbol_mask,
    "text_glyph_mask": ocr_res["text_glyph_mask"],
    "text_inpaint_mask": ocr_res["text_inpaint_mask"],
    "ui_excl": ui_excl,
    "work_rgb": work_rgb,
  }
