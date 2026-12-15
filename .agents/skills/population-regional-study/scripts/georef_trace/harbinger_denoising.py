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

import georef_compute_opt as gco  # noqa: E402
import harbinger_closure_skeleton as hcs  # noqa: E402
import harbinger_config as hc  # noqa: E402
import harbinger_pattern_areas as hpat  # noqa: E402
import harbinger_symbology as hsym  # noqa: E402
import harbinger_trocr as htr  # noqa: E402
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


def detect_multi_angle_ocr(arg0_caches, arg1_active_alpha, arg2_img_path, arg3_text_cfg, arg4_stroke_wall=None, arg5_crossing_wall=None):
  """Runs cached GPU multi-angle CRAFT + CartoTrOCR (or EasyOCR fallback) and extracts border-protected glyph masks."""
  #Convert from parameters
  active_alpha = arg1_active_alpha > 0
  caches = arg0_caches
  img_path = str(arg2_img_path or "").strip()
  stroke_wall = (arg4_stroke_wall > 0) if arg4_stroke_wall is not None else np.zeros(caches["gray"].shape[:2], dtype=bool)
  text_cfg = arg3_text_cfg or {}

  #Declare local instance variables.
  ch, cw = caches["gray"].shape[:2]
  model_dir = str(text_cfg.get("ocr_model_dir") or "").strip()
  raw_txt_box = np.zeros((ch, cw), dtype=bool)
  req_engine = str(text_cfg.get("ocr_engine") or "auto").strip().lower()
  rgb = caches["rgb"]
  text_glyph_mask = np.zeros((ch, cw), dtype=bool)
  text_inpaint_mask = np.zeros((ch, cw), dtype=bool)
  trocr_ready = htr.is_carto_trocr_available(model_dir)
  active_engine = "trocr_hybrid" if (req_engine == "trocr_hybrid" or (req_engine == "auto" and trocr_ready)) else "easyocr"
  width_ths = float(text_cfg.get("width_ths", 0.50))

  #Guard clauses
  if not bool(text_cfg.get("enabled", True)) or tsc.easyocr is None or not np.any(active_alpha):
    #Return statement
    return {"boxes": [], "ocr_engine": "disabled", "raw_txt_box": raw_txt_box, "text_glyph_mask": text_glyph_mask, "text_inpaint_mask": text_inpaint_mask}

  #Function body
  angles = [float(a) for a in (text_cfg.get("angles_deg") or [0, -45, 45, 90])]
  clahe_rescue = bool(text_cfg.get("clahe_rescue", False))
  locales = list(text_cfg.get("locales") or ["en"])
  min_p0 = float(text_cfg.get("min_prob_0", 0.05))
  min_prot = float(text_cfg.get("min_prob_rot", 0.14))
  ocr_max_dim = max(600, int(text_cfg.get("ocr_max_dim", 2600)))
  digest = hashlib.md5(rgb.tobytes()).hexdigest()[:12]
  clahe_sfx = ":clahe=1" if clahe_rescue else ""
  md_sfx = f":md={ocr_max_dim}" if max(ch, cw) > ocr_max_dim else ""
  sig = f"v8:{ch}x{cw}:{digest}:eng={active_engine}:wt={width_ths:.2f}:p0={min_p0:.2f}:pr={min_prot:.2f}:" + ",".join(sorted(str(x) for x in locales)) + ":" + ",".join(f"{a:g}" for a in angles) + clahe_sfx + md_sfx
  cache_path = (img_path + ".harbinger_ocr_v8_cache.json") if img_path else ""

  boxes = None
  if cache_path and os.path.exists(cache_path):
    try:
      with open(cache_path, "r", encoding="utf-8") as fh:
        cached = json.load(fh)
      if cached.get("signature") == sig:
        boxes = cached.get("boxes", [])
    except Exception:
      boxes = None

  if boxes is None and active_engine == "trocr_hybrid":
    try:
      boxes = htr.run_hybrid_ocr(rgb, text_cfg)
      boxes.sort(key=lambda d: -float(d.get("prob", 0.0)))
      if cache_path:
        try:
          with open(cache_path, "w", encoding="utf-8") as fh:
            json.dump({"boxes": boxes, "signature": sig}, fh, ensure_ascii=False)
        except Exception:
          pass
    except Exception as exc:
      print(f"[harbinger_denoising] CartoTrOCR fallback to EasyOCR ({exc})", file=sys.stderr)
      active_engine = "easyocr"
      boxes = None

  if boxes is None:
    raw_hits = []
    try:
      reader = tsc._get_ocr_reader(locales)
      if reader is not None:
        ds_orth = min(1.0, float(ocr_max_dim) / float(max(ch, cw))) if max(ch, cw) > ocr_max_dim else 1.0
        for ang in angles:
          ang_n = ((ang + 180.0) % 360.0) - 180.0
          if abs(ang_n) < 1e-3:
            in_0 = cv2.resize(rgb, (max(16, int(round(cw * ds_orth))), max(16, int(round(ch * ds_orth)))), interpolation=cv2.INTER_AREA) if ds_orth < 1.0 else rgb
            for bbox, txt, prob in reader.readtext(in_0, width_ths=width_ths, paragraph=False):
              if float(prob) >= min_p0 and str(txt).strip():
                pts = [[int(np.clip(round(pt[0] / ds_orth), 0, cw - 1)), int(np.clip(round(pt[1] / ds_orth), 0, ch - 1))] for pt in bbox]
                raw_hits.append({"angle_deg": 0.0, "bbox": pts, "prob": float(prob), "text": str(txt).strip()})
          elif abs(ang_n - 90.0) < 1e-3:
            rot = cv2.rotate(rgb, cv2.ROTATE_90_CLOCKWISE)
            in_90 = cv2.resize(rot, (max(16, int(round(rot.shape[1] * ds_orth))), max(16, int(round(rot.shape[0] * ds_orth)))), interpolation=cv2.INTER_AREA) if ds_orth < 1.0 else rot
            for bbox, txt, prob in reader.readtext(in_90, width_ths=width_ths, paragraph=False):
              if float(prob) >= min_prot and str(txt).strip():
                pts = [[int(np.clip(round(pt[1] / ds_orth), 0, cw - 1)), int(np.clip(round(ch - 1 - (pt[0] / ds_orth)), 0, ch - 1))] for pt in bbox]
                raw_hits.append({"angle_deg": 90.0, "bbox": pts, "prob": float(prob), "text": str(txt).strip()})
          elif abs(ang_n + 90.0) < 1e-3:
            rot = cv2.rotate(rgb, cv2.ROTATE_90_COUNTERCLOCKWISE)
            in_m90 = cv2.resize(rot, (max(16, int(round(rot.shape[1] * ds_orth))), max(16, int(round(rot.shape[0] * ds_orth)))), interpolation=cv2.INTER_AREA) if ds_orth < 1.0 else rot
            for bbox, txt, prob in reader.readtext(in_m90, width_ths=width_ths, paragraph=False):
              if float(prob) >= min_prot and str(txt).strip():
                pts = [[int(np.clip(round(cw - 1 - (pt[1] / ds_orth)), 0, cw - 1)), int(np.clip(round(pt[0] / ds_orth), 0, ch - 1))] for pt in bbox]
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
        if clahe_rescue:
          lab_cl = cv2.cvtColor(rgb, cv2.COLOR_RGB2LAB)
          clahe_obj = cv2.createCLAHE(clipLimit=2.2, tileGridSize=(8, 8))
          lab_cl[:, :, 0] = clahe_obj.apply(lab_cl[:, :, 0])
          rgb_cl = cv2.cvtColor(lab_cl, cv2.COLOR_LAB2RGB)
          for bbox, txt, prob in reader.readtext(rgb_cl, width_ths=width_ths, paragraph=False):
            if float(prob) >= min_p0 and str(txt).strip():
              pts = [[int(np.clip(round(pt[0]), 0, cw - 1)), int(np.clip(round(pt[1]), 0, ch - 1))] for pt in bbox]
              raw_hits.append({"angle_deg": 0.0, "bbox": pts, "prob": float(prob) * 0.96, "text": str(txt).strip()})
    except Exception as exc:
      print(f"[harbinger_denoising] Multi-angle OCR fallback ({exc})", file=sys.stderr)

    raw_hits.sort(key=lambda d: -float(d["prob"]))
    iou_cap = 0.55 if clahe_rescue else 0.65
    boxes = []
    for item in raw_hits:
      if any(_bbox_iou_aabb(item["bbox"], prev["bbox"]) > iou_cap for prev in boxes):
        continue
      boxes.append(item)
    if cache_path:
      try:
        with open(cache_path, "w", encoding="utf-8") as fh:
          json.dump({"boxes": boxes, "signature": sig}, fh)
      except Exception:
        pass

  ocr_border_intersections_detected = 0
  ocr_crossings_bridged = 0
  ocr_crossing_boxes = np.zeros((ch, cw), dtype=bool)
  ocr_crossing_bridges = np.zeros((ch, cw), dtype=bool)
  tight_text_inpaint_mask = np.zeros((ch, cw), dtype=bool)
  if boxes:
    res_m = _rasterise_ocr_boxes_masks(caches, active_alpha, boxes, text_cfg, stroke_wall, arg5_crossing_wall=arg5_crossing_wall)
    ocr_border_intersections_detected = int(res_m.get("ocr_border_intersections_detected", 0))
    ocr_crossing_boxes = res_m.get("ocr_crossing_boxes", ocr_crossing_boxes)
    ocr_crossing_bridges = res_m.get("ocr_crossing_bridges", ocr_crossing_bridges)
    ocr_crossings_bridged = int(res_m.get("ocr_crossings_bridged", 0))
    raw_txt_box = res_m["raw_txt_box"]
    text_glyph_mask = res_m["text_glyph_mask"]
    text_inpaint_mask = res_m["text_inpaint_mask"]
    tight_text_inpaint_mask = res_m.get("tight_text_inpaint_mask", text_glyph_mask)

  #Return statement
  return {
    "boxes": boxes or [],
    "ocr_border_intersections_detected": ocr_border_intersections_detected,
    "ocr_crossing_boxes": ocr_crossing_boxes,
    "ocr_crossing_bridges": ocr_crossing_bridges,
    "ocr_crossings_bridged": ocr_crossings_bridged,
    "ocr_engine": active_engine,
    "raw_txt_box": raw_txt_box,
    "text_glyph_mask": text_glyph_mask,
    "text_inpaint_mask": text_inpaint_mask,
    "tight_text_inpaint_mask": tight_text_inpaint_mask,
  }


def _shield_border_crossings_in_ocr(arg0_caches, arg1_active_alpha, arg2_valid_polys, arg3_protected_border, arg4_text_cfg):
  """Delegates OCR box & stacked-label border crossing restoration to Harbinger v4 geodesic crossing shield."""
  #Return statement
  return hcs.shield_ocr_border_crossings(arg0_caches, arg1_active_alpha, arg2_valid_polys, arg3_protected_border, arg4_text_cfg)


def _rasterise_ocr_boxes_masks(arg0_caches, arg1_active_alpha, arg2_boxes, arg3_text_cfg, arg4_stroke_wall=None, arg5_crossing_wall=None):
  """Extracts box-local CIELAB text glyphs & geodesic OCR crossing corridors (erasing faint/coloured text cleanly)."""
  #Convert from parameters
  active_alpha = arg1_active_alpha > 0
  boxes = arg2_boxes or []
  caches = arg0_caches
  cross_wall = (arg5_crossing_wall > 0) if arg5_crossing_wall is not None else ((arg4_stroke_wall > 0) if arg4_stroke_wall is not None else np.zeros(caches["gray"].shape[:2], dtype=bool))
  protected_border = (arg4_stroke_wall > 0) if arg4_stroke_wall is not None else np.zeros(caches["gray"].shape[:2], dtype=bool)
  text_cfg = arg3_text_cfg or {}

  #Declare local instance variables.
  blk = max(7, int(text_cfg.get("adaptive_block_size", 11)) | 1)
  c_val = float(text_cfg.get("adaptive_c", 2.0))
  ch, cw = caches["gray"].shape[:2]
  empty_b = np.zeros((ch, cw), dtype=bool)
  glyph_core = np.zeros((ch, cw), dtype=bool)
  min_ink = float(text_cfg.get("min_ink_contrast", 18.0))
  protect_en = bool(text_cfg.get("protect_border_corridor", True))
  raw_txt_box = np.zeros((ch, cw), dtype=bool)
  text_glyph_mask = np.zeros((ch, cw), dtype=bool)
  text_inpaint_mask = np.zeros((ch, cw), dtype=bool)
  total_area = ch * cw
  valid_polys = []

  #Guard clauses
  if not boxes or not bool(text_cfg.get("enabled", True)) or not np.any(active_alpha):
    #Return statement
    return {
      "ocr_border_intersections_detected": 0,
      "ocr_crossing_boxes": empty_b,
      "ocr_crossing_bridges": empty_b,
      "ocr_crossings_bridged": 0,
      "raw_txt_box": raw_txt_box,
      "text_glyph_mask": text_glyph_mask,
      "text_inpaint_mask": text_inpaint_mask,
    }

  #Function body — Global adaptive + thin-ink cues supplemented per-box by exact local CIELAB background contrast
  gray = caches["gray"]
  lab_cie = caches["lab_cie"]
  ink_gate = caches["blackhat_ms"] >= 6.0
  adapt_fg = (cv2.adaptiveThreshold(gray, 255, cv2.ADAPTIVE_THRESH_GAUSSIAN_C, cv2.THRESH_BINARY_INV, blk, c_val) > 0) & ink_gate
  ink_fg = (caches["bg_lum_drop_med"] >= 10.0) & (caches["blackhat_ms"] >= 9.0)
  colour_fg = (caches["bg_lab_dist"] >= min_ink) & (caches["chroma_dev"] >= 14.0) & ((caches["bg_lum_drop"] >= 6.0) | (caches["blackhat_ms"] >= 6.0))
  glyph_cue = (adapt_fg | ink_fg | colour_fg) & active_alpha
  max_sat = text_cfg.get("text_colour_max_sat")
  sat_ok = ((caches["hsv"][:, :, 1].astype(np.float32) / 255.0) <= float(max_sat)) if max_sat is not None else np.ones((ch, cw), dtype=bool)
  glyph_cue &= sat_ok
  k3_cross = cv2.getStructuringElement(cv2.MORPH_CROSS, (3, 3))
  k7_ring = np.ones((7, 7), np.uint8)
  local_de_min = max(8.5, min(14.0, min_ink * 0.58))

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
    #Keep valid short horizontal/near-horizontal words like "of" while rejecting huge rotated false positives
    if ang_abs > 15.0:
      if n_alpha == 0:
        continue
      if n_alpha <= 2 and (r_long >= 52.0 or r_short >= 36.0 or prob_b < 0.65):
        continue
      if (r_short >= 62.0 and n_alnum <= 4) or r_short >= 95.0:
        continue
    elif n_alnum <= 1 and r_short >= 58.0:
      #Allow clipped edge letters (e.g. partial 'h' touching canvas border) when OCR confidence is strong
      b_x0, b_y0 = int(pts[:, 0].min()), int(pts[:, 1].min())
      b_x1, b_y1 = int(pts[:, 0].max()), int(pts[:, 1].max())
      at_edge = (b_x0 <= 6) or (b_y0 <= 6) or (b_x1 >= (cw - 7)) or (b_y1 >= (ch - 7))
      if not (at_edge and n_alpha >= 1 and prob_b >= 0.70):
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
    valid_polys.append(pts)
    raw_txt_box[by0:by1, bx0:bx1] |= in_box

    #Box-local CIELAB background reference catches faint grey/coloured letters (e.g. "Governorate of Suez", "of")!
    rx0, ry0 = max(0, bx0 - 4), max(0, by0 - 4)
    rx1, ry1 = min(cw, bx1 + 4), min(ch, by1 + 4)
    ext_poly = np.zeros((ry1 - ry0, rx1 - rx0), dtype=np.uint8)
    cv2.fillPoly(ext_poly, [pts - np.array([[rx0, ry0]], dtype=np.int32)], 1)
    ring_m = (cv2.dilate(ext_poly, k7_ring) > 0) & (ext_poly == 0) & active_alpha[ry0:ry1, rx0:rx1] & (~cross_wall[ry0:ry1, rx0:rx1])
    local_fg = np.zeros_like(in_box)
    if int(np.count_nonzero(ring_m)) >= 12:
      bg_med = np.median(lab_cie[ry0:ry1, rx0:rx1][ring_m], axis=0)
      box_lab = lab_cie[by0:by1, bx0:bx1]
      de_loc = np.sqrt(np.sum((box_lab - bg_med[None, None, :]) ** 2, axis=2))
      #Require stroke contrast vs local background (darker or clearly chroma-shifted) + local gradient/blackhat cue
      lum_d = bg_med[0] - box_lab[:, :, 0]
      local_fg = (
        in_box
        & sat_ok[by0:by1, bx0:bx1]
        & (de_loc >= local_de_min)
        & ((lum_d >= 5.5) | (caches["blackhat_ms"][by0:by1, bx0:bx1] >= 6.0) | (de_loc >= (local_de_min + 4.0)))
      )
      #Safety cap: never mark >65% of an OCR box as glyph ink (guards against text boxes spanning a fill colour step)
      if float(np.count_nonzero(local_fg)) > (0.65 * float(np.count_nonzero(in_box))):
        local_fg = np.zeros_like(in_box)

    stroke_mask = (in_box & glyph_cue[by0:by1, bx0:bx1]) | local_fg
    if np.any(stroke_mask):
      glyph_core[by0:by1, bx0:bx1] |= stroke_mask

  if bool(text_cfg.get("crossing_shield_enabled", True)) and valid_polys and np.any(cross_wall):
    sh_res = _shield_border_crossings_in_ocr(caches, active_alpha, valid_polys, cross_wall, text_cfg)
  else:
    sh_res = {
      "ocr_border_intersections_detected": 0,
      "ocr_crossing_boxes": empty_b,
      "ocr_crossing_bridges": empty_b,
      "ocr_crossings_bridged": 0,
    }

  #CRITICAL Harbinger v4 fix: outside OCR boxes shield protected_border; INSIDE OCR boxes shield ONLY verified crossing bridges!
  #This ensures letters touching a border inside an OCR box are 100% cleanly erased while borders passing through stay intact!
  br_shield = (cv2.dilate(sh_res["ocr_crossing_bridges"].astype(np.uint8), np.ones((3, 3), np.uint8)) > 0) & active_alpha if np.any(sh_res["ocr_crossing_bridges"]) else empty_b
  if protect_en:
    prot_use = ((protected_border & (~raw_txt_box)) | br_shield) & active_alpha
  else:
    prot_use = br_shield

  g_dil = max(0, min(3, int(text_cfg.get("glyph_dilate_px", 1))))
  if g_dil >= 1 and np.any(glyph_core):
    text_glyph_mask = (cv2.dilate(glyph_core.astype(np.uint8), k3_cross, iterations=g_dil) > 0) & (~prot_use) & active_alpha
  else:
    text_glyph_mask = glyph_core & (~prot_use) & active_alpha

  #Clean anti-aliasing text halo INSIDE raw_txt_box (5x5 ellipse) while keeping strict 1-px cross OUTSIDE raw_txt_box so parallel borders 2-3 px outside labels are NEVER erased!
  if np.any(text_glyph_mask):
    k5_ell = cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (5, 5))
    in_box_halo = (cv2.dilate(text_glyph_mask.astype(np.uint8), k5_ell) > 0) & raw_txt_box
    out_box_halo = cv2.dilate(text_glyph_mask.astype(np.uint8), k3_cross) > 0
    tight_text_inpaint = (in_box_halo | out_box_halo) & (~prot_use) & active_alpha
  else:
    tight_text_inpaint = text_glyph_mask.copy()

  t_buf = max(1, min(50, int(text_cfg.get("text_buffer", 7))))
  if t_buf >= 2 and np.any(text_glyph_mask):
    text_kernel = cv2.getStructuringElement(cv2.MORPH_RECT, (t_buf, t_buf))
    full_inp = (cv2.dilate(text_glyph_mask.astype(np.uint8), text_kernel) > 0) & (~prot_use) & active_alpha
    if np.any(sh_res["ocr_crossing_bridges"]):
      near_cross = cv2.dilate(sh_res["ocr_crossing_bridges"].astype(np.uint8), np.ones((9, 9), np.uint8)) > 0
      tight_inp = (cv2.dilate(text_glyph_mask.astype(np.uint8), k3_cross) > 0) & (~prot_use) & active_alpha
      text_inpaint_mask = np.where(near_cross, tight_inp, full_inp)
    else:
      text_inpaint_mask = full_inp
  else:
    text_inpaint_mask = text_glyph_mask.copy()

  #Return statement
  return {
    "ocr_border_intersections_detected": int(sh_res["ocr_border_intersections_detected"]),
    "ocr_crossing_boxes": sh_res["ocr_crossing_boxes"],
    "ocr_crossing_bridges": sh_res["ocr_crossing_bridges"],
    "ocr_crossings_bridged": int(sh_res["ocr_crossings_bridged"]),
    "raw_txt_box": raw_txt_box,
    "text_glyph_mask": text_glyph_mask,
    "text_inpaint_mask": text_inpaint_mask,
    "tight_text_inpaint_mask": tight_text_inpaint,
  }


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


def detect_symbols_api(arg0_caches, arg1_active_alpha, arg2_symbol_cfg, arg3_scale=1, arg4_text_exclude=None):
  """Detects map symbols via Harbinger v4.3 generalised multi-colour symbology denoiser (micro-dots, rings, clusters, on-line markers)."""
  sym_mask, counts, _ = hsym.detect_symbols_v4(
    arg0_caches, arg1_active_alpha, arg2_symbol_cfg,
    arg3_scale=arg3_scale, arg4_text_exclude=arg4_text_exclude,
    arg5_legacy_shape_fn=_detect_shape_in_mask,
    arg6_color_rule_fn=tsc._eval_color_rule_mask,
    arg7_eval_thresh_fn=hc.eval_colour_threshold_mask,
  )

  #Return statement
  return sym_mask, counts


def detect_rivers_mask(arg0_caches, arg1_active_alpha, arg2_river_cfg, arg3_scale=1, arg4_hole_fill_mask=None):
  """Extracts thin linear blue hydrography rivers while strictly preserving broad (even symbol-occluded) blue provinces."""
  #Convert from parameters
  active_alpha = arg1_active_alpha > 0
  caches = arg0_caches
  hole_fill = (arg4_hole_fill_mask > 0) & active_alpha if arg4_hole_fill_mask is not None else None
  river_cfg = arg2_river_cfg or {}
  scale = max(1, int(arg3_scale))

  #Declare local instance variables.
  ch, cw = caches["gray"].shape[:2]
  max_riv_w = max(6.0, float(river_cfg.get("max_river_width_px", 12.0)))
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
      #Also catch muted slate-blue thin tubular river tributaries (`sat >= 42`, `b - r >= 18`) strictly filtered by tubular aspect >= 2.2 so pale fills stay untouched!
      hsv_r = caches["hsv"]
      rgb_i = caches["rgb"].astype(np.int16)
      muted_cand = (
        active_alpha
        & (~excl_m)
        & (~riv_mask)
        & (hsv_r[:, :, 0] >= 88)
        & (hsv_r[:, :, 0] <= 132)
        & (hsv_r[:, :, 1] >= 42)
        & ((rgb_i[:, :, 2] - rgb_i[:, :, 0]) >= 18)
        & (caches.get("bg_lum_drop", np.zeros_like(caches["gray"])) >= 4.0)
      )
      if np.any(muted_cand):
        nl_m, lbl_m, st_m, _ = cv2.connectedComponentsWithStats(muted_cand.astype(np.uint8), connectivity=8)
        keep_m = np.zeros(nl_m, dtype=bool)
        for cid_m in range(1, nl_m):
          am = int(st_m[cid_m, cv2.CC_STAT_AREA])
          bwm, bhm = int(st_m[cid_m, cv2.CC_STAT_WIDTH]), int(st_m[cid_m, cv2.CC_STAT_HEIGHT])
          if am >= 24 and math.hypot(float(bwm), float(bhm)) >= 16.0:
            sub_m = lbl_m[int(st_m[cid_m, 1]):int(st_m[cid_m, 1]) + bhm, int(st_m[cid_m, 0]):int(st_m[cid_m, 0]) + bwm] == cid_m
            dt_m = cv2.distanceTransform(np.pad(sub_m.astype(np.uint8), 1), cv2.DIST_L2, 3)[1:-1, 1:-1]
            if (2.0 * float(np.max(dt_m))) <= (max_riv_w * 0.9):
              keep_m[cid_m] = True
        if np.any(keep_m):
          riv_mask |= keep_m[lbl_m]

  #CRITICAL Harbinger v4.3 guard: separate tubular blue rivers (`dt_r <= 0.65 * max_riv_w`) from broad blue sea/provinces (`dt_r > 0.72 * max_riv_w` & compact body)!
  if np.any(riv_mask):
    solid_blue_probe = riv_mask.copy()
    if hole_fill is not None and np.any(hole_fill):
      blue_nb = cv2.dilate(riv_mask.astype(np.uint8), np.ones((5, 5), np.uint8)) > 0
      solid_blue_probe |= (hole_fill & blue_nb)
    solid_blue_probe = cv2.morphologyEx(solid_blue_probe.astype(np.uint8), cv2.MORPH_CLOSE, cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (5, 5))) > 0
    dt_r = cv2.distanceTransform(solid_blue_probe.astype(np.uint8), cv2.DIST_L2, 3)
    thick_blue = dt_r > max(7.5, 0.72 * max_riv_w)
    if np.any(thick_blue):
      k_exp = cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (int(round(max_riv_w * 2.0)) | 1, int(round(max_riv_w * 2.0)) | 1))
      blue_fill_body = (cv2.dilate(thick_blue.astype(np.uint8), k_exp) > 0) & solid_blue_probe
      nl_r, lbl_r, _, _ = cv2.connectedComponentsWithStats(solid_blue_probe.astype(np.uint8), connectivity=8)
      drop_blue = np.zeros(nl_r, dtype=bool)
      for cid_r in range(1, nl_r):
        cm_r = lbl_r == cid_r
        if float(np.mean(thick_blue[cm_r])) >= 0.34 and int(np.count_nonzero(thick_blue[cm_r])) >= 280:
          drop_blue[cid_r] = True
      #Preserve tubular river tributaries entering a broad lake/sea even if blue_fill_body drops the wide body!
      riv_mask &= (~blue_fill_body) & (~drop_blue[lbl_r])

  #Return statement
  return riv_mask & active_alpha


def _detect_pointer_leader_lines(arg0_caches, arg1_active_alpha, arg2_raw_txt_box, arg3_symbol_mask, arg4_prot_border):
  """Detects laser-straight thin callout pointer/leader lines linking OCR index labels to symbol clusters (uniform Lab on both sides)."""
  #Convert from parameters
  active_alpha = arg1_active_alpha > 0
  caches = arg0_caches
  prot_b = (arg4_prot_border > 0) if arg4_prot_border is not None else np.zeros_like(active_alpha)
  sym_m = arg3_symbol_mask > 0
  txt_box = arg2_raw_txt_box > 0

  #Declare local instance variables.
  ch, cw = active_alpha.shape[:2]
  leader_mask = np.zeros((ch, cw), dtype=bool)
  thick_leader_mask = np.zeros((ch, cw), dtype=bool)

  #Guard clauses
  if not np.any(active_alpha) or not (np.any(txt_box) or np.any(sym_m)):
    #Return statement
    return leader_mask, thick_leader_mask

  #Function body — Run OpenCV LSD on grayscale luminance to find laser-straight thin callout pointers (length >= 20 px)
  gray_u8 = caches["gray"]
  lab_f = caches["lab_f32"]
  lsd = cv2.createLineSegmentDetector(cv2.LSD_REFINE_STD)
  lines, widths, _, _ = lsd.detect(gray_u8)
  if lines is None or len(lines) == 0:
    #Return statement
    return leader_mask, thick_leader_mask

  nl_sym, lbl_sym, st_sym, _ = cv2.connectedComponentsWithStats(sym_m.astype(np.uint8), connectivity=8)
  real_sym_keep = st_sym[:, cv2.CC_STAT_AREA] >= 12
  real_sym_keep[0] = False
  real_sym_m = real_sym_keep[lbl_sym]
  txt_zone = cv2.dilate(txt_box.astype(np.uint8), np.ones((29, 29), np.uint8)) > 0
  sym_zone = cv2.dilate(real_sym_m.astype(np.uint8), np.ones((27, 27), np.uint8)) > 0
  prot_zone = cv2.dilate(prot_b.astype(np.uint8), np.ones((15, 15), np.uint8)) > 0
  cand_draw = np.zeros((ch, cw), dtype=np.uint8)
  thick_draw = np.zeros((ch, cw), dtype=np.uint8)
  bh_ms = caches.get("blackhat_ms", caches["blackhat"])

  w_flat = widths.ravel() if widths is not None else None
  for idx_l, ln in enumerate(lines.reshape(-1, 4)):
    x1, y1, x2, y2 = [float(v) for v in ln]
    seg_len = math.hypot(x2 - x1, y2 - y1)
    if seg_len < 15.0 or seg_len > 220.0:
      continue
    w_est = float(w_flat[idx_l]) if (w_flat is not None and idx_l < len(w_flat)) else 2.0
    if w_est > 11.0:
      continue
    p1y, p1x = max(0, min(ch - 1, int(round(y1)))), max(0, min(cw - 1, int(round(x1))))
    p2y, p2x = max(0, min(ch - 1, int(round(y2)))), max(0, min(cw - 1, int(round(x2))))
    if not (active_alpha[p1y, p1x] and active_alpha[p2y, p2x]):
      continue
    #Anchor either: (a) OCR label <-> symbol/pointer stub, or (b) border-crossing tail (prot_zone <-> sym_zone) where a pointer was split by a border!
    t_end1, t_end2 = bool(txt_zone[p1y, p1x]), bool(txt_zone[p2y, p2x])
    s_end1, s_end2 = bool(sym_zone[p1y, p1x]), bool(sym_zone[p2y, p2x])
    b_end1, b_end2 = bool(prot_zone[p1y, p1x]), bool(prot_zone[p2y, p2x])
    is_txt_ptr = (t_end1 and (s_end2 or b_end2 or seg_len >= 24.0)) or (t_end2 and (s_end1 or b_end1 or seg_len >= 24.0))
    is_split_ptr = (b_end1 and s_end2 and (not s_end1)) or (b_end2 and s_end1 and (not s_end2))
    if not (is_txt_ptr or is_split_ptr):
      continue
    if seg_len > 155.0:
      continue
    #Sample Lab colours 4.5 px & 10.5 px on normal sides (handles both 1-px hairlines & 8-px thick callout bars!)
    ux, uy = (x2 - x1) / seg_len, (y2 - y1) / seg_len
    nx, ny = -uy, ux
    pair_des_a = []
    pair_des_b = []
    on_prot = 0
    n_samp = max(6, min(16, int(round(seg_len / 4.0))))
    for si in range(n_samp):
      t = 0.15 + 0.70 * (float(si) / float(max(1, n_samp - 1)))
      mx, my = x1 + t * (x2 - x1), y1 + t * (y2 - y1)
      qy, qx = max(0, min(ch - 1, int(round(my)))), max(0, min(cw - 1, int(round(mx))))
      if prot_b[qy, qx]:
        on_prot += 1
      ya, xa = max(0, min(ch - 1, int(round(my + 4.5 * ny)))), max(0, min(cw - 1, int(round(mx + 4.5 * nx))))
      yb, xb = max(0, min(ch - 1, int(round(my - 4.5 * ny)))), max(0, min(cw - 1, int(round(mx - 4.5 * nx))))
      pair_des_a.append(float(np.linalg.norm(lab_f[ya, xa] - lab_f[yb, xb])))
      yc, xc = max(0, min(ch - 1, int(round(my + 10.5 * ny)))), max(0, min(cw - 1, int(round(mx + 10.5 * nx))))
      yd, xd = max(0, min(ch - 1, int(round(my - 10.5 * ny)))), max(0, min(cw - 1, int(round(mx - 10.5 * nx))))
      pair_des_b.append(float(np.linalg.norm(lab_f[yc, xc] - lab_f[yd, xd])))
    #Never mark a thin protected border segment running ALONG `prot_b` as a leader line!
    on_prot_frac = float(on_prot) / float(max(1, n_samp))
    if on_prot_frac > 0.35 and w_est < 4.5:
      continue
    fill_de = min(float(np.percentile(pair_des_a, 35)), float(np.percentile(pair_des_b, 35)))
    #Leader lines traverse flat fills (`fill_de < 8.5`) and NEVER trace borders separating contrasting provinces!
    if fill_de < 8.5:
      draw_w = max(3, min(11, int(round(w_est)) + 3))
      cv2.line(cand_draw, (int(round(x1)), int(round(y1))), (int(round(x2)), int(round(y2))), 1, draw_w)
      if w_est >= 4.5 and on_prot_frac <= 0.35:
        cv2.line(thick_draw, (int(round(x1)), int(round(y1))), (int(round(x2)), int(round(y2))), 1, draw_w + 4)

  if np.any(cand_draw > 0):
    ink_gate = (bh_ms >= 6.0) | (caches["bg_lab_dist"] >= 8.0)
    closed_draw = cv2.morphologyEx(cand_draw, cv2.MORPH_CLOSE, np.ones((7, 7), np.uint8)) > 0
    leader_mask = closed_draw & ink_gate & active_alpha
  if np.any(thick_draw > 0):
    thick_leader_mask = (cv2.dilate(thick_draw, np.ones((7, 7), np.uint8)) > 0) & active_alpha

  #Return statement
  return leader_mask, thick_leader_mask


def run_stage0_denoise(arg0_src_rgb, arg1_alpha_mask, arg2_ocr_boxes, arg3_cfg, arg4_scale=1, arg5_img_path="", arg6_protected_border=None, arg7_use_cuda=False, arg8_precomputed=None, arg9_crossing_wall=None):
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
  pattern_cfg = cfg.get("pattern") or {}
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
  cross_use = ((arg9_crossing_wall > 0) & active_alpha) if arg9_crossing_wall is not None else prot_use
  if ocr_boxes_in is None:
    ocr_res = detect_multi_angle_ocr(caches, active_alpha, img_path, text_cfg, arg4_stroke_wall=prot_use, arg5_crossing_wall=cross_use)
  else:
    res_m = _rasterise_ocr_boxes_masks(caches, active_alpha, ocr_boxes_in, text_cfg, arg4_stroke_wall=prot_use, arg5_crossing_wall=cross_use)
    ocr_res = {"boxes": ocr_boxes_in, **res_m}
  if np.any(ocr_res.get("ocr_crossing_bridges")):
    br_sh = cv2.dilate(ocr_res["ocr_crossing_bridges"].astype(np.uint8), np.ones((3, 3), np.uint8)) > 0
  else:
    br_sh = np.zeros(active_alpha.shape[:2], dtype=bool)
  #Strip pre-OCR border shield strictly inside OCR boxes (except verified crossing bridges) so erased text never leaks back into Pathway 2
  prot_use = ((prot_use & (~ocr_res["raw_txt_box"])) | br_sh) & active_alpha

  #Harbinger v6.0 Stage-0 Pattern De-Striping BEFORE Symbology so cross-hatching never triggers false `v4_hollow_rings` & Pathway 2 never turns hatch stripes into borders!
  early_pat_strip = (ocr_res["text_glyph_mask"] & (~br_sh)) & active_alpha
  pat_res = hpat.detect_pattern_areas_v2(work_rgb, active_alpha, early_pat_strip, pattern_cfg, arg4_scale=scale, arg5_use_cuda=use_cuda)
  hatch_mask = (pat_res["hatch_mask"] > 0) & active_alpha
  hatch_stripe_ink = (pat_res["hatch_stripe_ink"] > 0) & active_alpha
  pat_outer_edges = (pat_res["pattern_outer_edges"] > 0) & active_alpha
  destriped_src = pat_res.get("pattern_destriped_rgb", work_rgb)
  if np.any(hatch_stripe_ink):
    prot_use &= (~(hatch_stripe_ink & (~pat_outer_edges)))

  txt_sym_excl = (cv2.dilate(ocr_res["text_glyph_mask"].astype(np.uint8), np.ones((3, 3), np.uint8)) > 0) if np.any(ocr_res["text_glyph_mask"]) else None
  symbol_mask, symbol_counts, sym_detached = hsym.detect_symbols_v4(
    caches, active_alpha, symbol_cfg, arg3_scale=scale, arg4_text_exclude=txt_sym_excl,
    arg5_legacy_shape_fn=_detect_shape_in_mask, arg6_color_rule_fn=tsc._eval_color_rule_mask,
    arg7_eval_thresh_fn=hc.eval_colour_threshold_mask, arg8_extra_exclude=hatch_mask,
  )
  leader_mask, thick_leader_mask = _detect_pointer_leader_lines(caches, active_alpha, ocr_res["raw_txt_box"], symbol_mask, prot_use)
  if np.any(leader_mask):
    symbol_mask = (symbol_mask | leader_mask) & active_alpha
    symbol_counts["v6_leader_lines"] = int(np.count_nonzero(leader_mask))
    prot_use &= (~leader_mask)

  river_mask = detect_rivers_mask(
    caches, active_alpha, river_cfg, arg3_scale=scale,
    arg4_hole_fill_mask=(symbol_mask | ocr_res["text_glyph_mask"]),
  )

  #Allow detached on-line symbols & verified blue rivers to be harmonic-inpainted (protecting ONLY non-blue border crossings!)
  prot_for_sym = prot_use & (~sym_detached)
  sym_inpaint = (cv2.dilate(symbol_mask.astype(np.uint8), np.ones((5, 5), np.uint8)) > 0) & (~prot_for_sym) if np.any(symbol_mask) else symbol_mask
  if np.any(river_mask):
    riv_dil = cv2.dilate(river_mask.astype(np.uint8), np.ones((3, 3), np.uint8)) > 0
    non_blue_cross = cv2.morphologyEx((prot_use & (~riv_dil)).astype(np.uint8), cv2.MORPH_CLOSE, np.ones((5, 5), np.uint8)) > 0
    #Dilate river mask by 5x5 so anti-aliased pale-blue halos never remain as ghost lines after harmonic inpainting!
    river_halo = cv2.dilate(river_mask.astype(np.uint8), np.ones((5, 5), np.uint8)) > 0
    river_inpaint = river_halo & (~non_blue_cross) & active_alpha
    prot_use = prot_use & (~river_inpaint)
  else:
    river_inpaint = river_mask
  tight_txt_hole = ocr_res.get("tight_text_inpaint_mask", ocr_res["text_glyph_mask"])
  hole_mask = (tight_txt_hole | sym_inpaint | river_inpaint) & active_alpha
  base_src = destriped_src if np.any(hatch_stripe_ink) else work_rgb
  valid_src = active_alpha & (~hole_mask)
  if not np.any(valid_src) or not np.any(hole_mask):
    denoised_base_rgb = base_src.copy()
    denoised_base_rgb[~active_alpha] = 0
  else:
    padded_rgb = base_src.copy()
    if not bool(np.all(active_alpha)):
      sea_ext = ~active_alpha
      _, sea_idx = ndimage.distance_transform_edt(~valid_src, return_indices=True)
      padded_rgb[sea_ext] = base_src[sea_idx[0], sea_idx[1]][sea_ext]
    denoised_base_rgb = cv2.inpaint(padded_rgb, (hole_mask.astype(np.uint8) * 255), 2.0, cv2.INPAINT_NS)
    denoised_base_rgb[~active_alpha] = 0

  #Return statement
  return {
    "active_alpha": active_alpha,
    "caches": caches,
    "denoised_base_rgb": denoised_base_rgb,
    "hatch_mask": hatch_mask,
    "hatch_stripe_ink": hatch_stripe_ink,
    "leader_mask": leader_mask,
    "ocr_border_intersections_detected": int(ocr_res.get("ocr_border_intersections_detected", 0)),
    "ocr_boxes": ocr_res["boxes"],
    "ocr_crossing_boxes": ocr_res.get("ocr_crossing_boxes"),
    "ocr_crossing_bridges": ocr_res.get("ocr_crossing_bridges"),
    "ocr_crossings_bridged": int(ocr_res.get("ocr_crossings_bridged", 0)),
    "ocr_engine": str(ocr_res.get("ocr_engine") or "provided"),
    "pattern_outer_edges": pat_outer_edges,
    "pattern_res": pat_res,
    "protected_border": prot_use,
    "raw_txt_box": ocr_res["raw_txt_box"],
    "river_mask": river_mask,
    "symbol_counts": symbol_counts,
    "symbol_mask": symbol_mask,
    "text_glyph_mask": ocr_res["text_glyph_mask"],
    "text_inpaint_mask": ocr_res["text_inpaint_mask"],
    "thick_leader_mask": thick_leader_mask,
    "ui_excl": ui_excl,
    "work_rgb": work_rgb,
  }
