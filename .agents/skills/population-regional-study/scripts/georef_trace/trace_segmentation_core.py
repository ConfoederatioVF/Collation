"""Harbinger-adapted iterative VLM symbolic map segmentation and symmetric edge-matching core.

Combines ConfoederatioVF/Harbinger.Segmentation pipelines (EasyOCR text stripping,
pyrMeanShift + quantisation denoising, multi-cue Lab/RGB/morphology edge extraction,
stage-9 edge restoration, and GPU-accelerated 5D (L, a, b, y, x) kNN gap repair)
with VLM-tunable `trace_params.json` rules, high-resolution Natural Earth 10m vector
coastline clipping, heavy-decimation guards, and symmetric bidirectional QA scoring.
"""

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
from scipy.spatial import cKDTree
from skimage.morphology import skeletonize
from shapely.geometry import shape

try:
  import torch
except Exception:
  torch = None

try:
  import easyocr
except Exception:
  easyocr = None

GRID_W = 4320
GRID_H = 2160
SVEA_ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), "../../../../.."))
SHARED_DIR = os.path.join(SVEA_ROOT, "histmap/1.data_raw/population_regional/_shared")
SHARED_LIB_DIR = os.path.join(SHARED_DIR, "lib")
for _d in (SHARED_LIB_DIR, SHARED_DIR):
  if _d not in sys.path:
    sys.path.insert(0, _d)

import viscount_plot_utils as vpu  # noqa: E402

_NE_VECTOR_CACHE = {}
_OCR_READERS = {}


def _load_ne_country_geoms(arg0_svea_root):
  """Loads and caches Natural Earth 10m admin-0 vector rings + bboxes for HR coastline masks."""
  #Convert from parameters
  svea_root = arg0_svea_root or SVEA_ROOT

  if svea_root in _NE_VECTOR_CACHE:
    #Return statement
    return _NE_VECTOR_CACHE[svea_root]

  gpath = os.path.join(
    svea_root,
    "histmap/1.data_raw/population_regional/_shared/gis_cache/ne_10m_admin_0_countries.geojson",
  )
  records = []
  if os.path.exists(gpath):
    with open(gpath, "r", encoding="utf-8") as fh:
      gj = json.load(fh)
    for ft in gj.get("features", []):
      geom = ft.get("geometry")
      if not geom:
        continue
      gtype = geom.get("type")
      coords = geom.get("coordinates") or []
      polys = [coords] if gtype == "Polygon" else (coords if gtype == "MultiPolygon" else [])
      for poly_rings in polys:
        if not poly_rings or not poly_rings[0]:
          continue
        ext_arr = np.asarray(poly_rings[0], dtype=np.float64)
        minx = float(np.min(ext_arr[:, 0]))
        maxx = float(np.max(ext_arr[:, 0]))
        miny = float(np.min(ext_arr[:, 1]))
        maxy = float(np.max(ext_arr[:, 1]))
        holes = [np.asarray(r, dtype=np.float64) for r in poly_rings[1:] if len(r) >= 3]
        records.append((minx, miny, maxx, maxy, ext_arr, holes))
  _NE_VECTOR_CACHE[svea_root] = records

  #Return statement
  return records


def load_hr_ne_land_mask(arg0_svea_root, arg1_bbox_grid, arg2_scale, arg3_domain_mask=None):
  """Rasterises Natural Earth 10m land vectors at `arg2_scale`x resolution, intersected with dilated macro domain."""
  #Convert from parameters
  bbox_grid = [int(v) for v in arg1_bbox_grid]
  domain_mask = arg3_domain_mask
  scale = max(1, int(arg2_scale))
  svea_root = arg0_svea_root or SVEA_ROOT

  #Declare local instance variables.
  r0, r1, c0, c1 = bbox_grid
  ch = r1 - r0
  cw = c1 - c0
  dlon = 360.0 / GRID_W
  dlat = 180.0 / GRID_H
  hr_h = ch * scale
  hr_w = cw * scale
  lon0 = -180.0 + c0 * dlon
  lon1 = -180.0 + c1 * dlon
  lat1 = 90.0 - r0 * dlat
  lat0 = 90.0 - r1 * dlat

  records = _load_ne_country_geoms(svea_root)
  land_u8 = np.zeros((hr_h, hr_w), dtype=np.uint8)
  if records:
    sx = (GRID_W * scale) / 360.0
    sy = (GRID_H * scale) / 180.0
    shifts = [0.0, 360.0] if lon1 > 180.0 else [0.0]
    for sh in shifts:
      for minx, miny, maxx, maxy, ext_arr, holes in records:
        if (maxx + sh) < lon0 or (minx + sh) > lon1 or maxy < lat0 or miny > lat1:
          continue
        px_ext = np.round(np.column_stack([
          (ext_arr[:, 0] + sh - lon0) * sx - 0.5,
          (lat1 - ext_arr[:, 1]) * sy - 0.5,
        ])).astype(np.int32)
        if holes:
          poly_u8 = np.zeros((hr_h, hr_w), dtype=np.uint8)
          cv2.fillPoly(poly_u8, [px_ext], 1)
          for h_arr in holes:
            px_h = np.round(np.column_stack([
              (h_arr[:, 0] + sh - lon0) * sx - 0.5,
              (lat1 - h_arr[:, 1]) * sy - 0.5,
            ])).astype(np.int32)
            cv2.fillPoly(poly_u8, [px_h], 0)
          land_u8 |= poly_u8
        else:
          cv2.fillPoly(land_u8, [px_ext], 1)
    hr_land = land_u8 > 0
  else:
    #Fallback to 1x binary land cache resized to HR
    ne_path = os.path.join(svea_root, "histmap/1.data_raw/population_regional/_shared/gis_cache/ne_10m_land_4320x2160.npy")
    full_ne = np.load(ne_path) > 0
    cols = np.arange(c0, c1, dtype=np.int32) % GRID_W
    sub = full_ne[r0:r1][:, cols].astype(np.uint8)
    hr_land = (sub > 0) if scale == 1 else (cv2.resize(sub, (hr_w, hr_h), interpolation=cv2.INTER_NEAREST) > 0)

  if domain_mask is not None:
    cols = np.arange(c0, c1, dtype=np.int32) % GRID_W
    dom_sub = domain_mask[r0:r1][:, cols].astype(np.uint8)
    if scale > 1:
      #Dilate 1x SVEA macro domain by 1 cell so coarse mask never clips crisp HR vector capes/islands
      dom_dil = cv2.dilate(dom_sub, np.ones((3, 3), dtype=np.uint8), iterations=1)
      dom_hr = cv2.resize(dom_dil, (hr_w, hr_h), interpolation=cv2.INTER_NEAREST) > 0
    else:
      dom_hr = dom_sub > 0
    hr_land = hr_land & dom_hr

  #Return statement
  return hr_land


def _parse_hex_rgb(arg0_hex):
  """Parses `#rrggbb` or `#rgb` string into `[r, g, b]` uint8 list, or `None`."""
  raw = str(arg0_hex or "").strip().lstrip("#")
  if len(raw) == 6:
    return [int(raw[0:2], 16), int(raw[2:4], 16), int(raw[4:6], 16)]
  if len(raw) == 3:
    return [int(raw[0] * 2, 16), int(raw[1] * 2, 16), int(raw[2] * 2, 16)]
  return None


def _eval_color_rule_mask(arg0_rgb, arg1_hsv, arg2_lab, arg3_gray, arg4_blackhat, arg5_rules, arg6_scale=1, arg7_chroma_dev=None, arg8_extra_maps=None):
  """Evaluates a list of VLM-tunable HSV/RGB/Lab/hex/blackhat/ensemble class dicts into a union boolean mask."""
  #Convert from parameters
  blackhat = arg4_blackhat
  chroma_dev = arg7_chroma_dev
  extra_maps = arg8_extra_maps if isinstance(arg8_extra_maps, dict) else {}
  gray = arg3_gray
  hsv = arg1_hsv
  lab = arg2_lab
  rgb = arg0_rgb
  rules = arg5_rules or []
  scale = max(1, int(arg6_scale))

  #Declare local instance variables.
  h_img, w_img = gray.shape[:2]
  out_mask = np.zeros((h_img, w_img), dtype=bool)
  if not rules:
    #Return statement
    return out_mask

  r_f = rgb[:, :, 0].astype(np.float32)
  g_f = rgb[:, :, 1].astype(np.float32)
  b_f = rgb[:, :, 2].astype(np.float32)
  r_minus_gb = r_f - 0.5 * (g_f + b_f)

  for rule in rules:
    if not isinstance(rule, dict):
      continue
    m = np.ones((h_img, w_img), dtype=bool)
    tgt_rgb = rule.get("rgb")
    if tgt_rgb is None and "hex" in rule:
      tgt_rgb = _parse_hex_rgb(rule["hex"])
    if tgt_rgb is not None and len(tgt_rgb) >= 3:
      r0, g0, b0 = int(tgt_rgb[0]), int(tgt_rgb[1]), int(tgt_rgb[2])
      if "lab_tol" in rule:
        t_lab = cv2.cvtColor(np.uint8([[[r0, g0, b0]]]), cv2.COLOR_RGB2LAB).astype(np.float32)[0, 0]
        lw = float(rule.get("l_weight", 1.0))
        d_lab = (
          (lw * (lab[:, :, 0].astype(np.float32) - float(t_lab[0]))) ** 2
          + (lab[:, :, 1].astype(np.float32) - float(t_lab[1])) ** 2
          + (lab[:, :, 2].astype(np.float32) - float(t_lab[2])) ** 2
        )
        m &= d_lab <= (float(rule["lab_tol"]) ** 2)
      elif "hsv_tol" in rule:
        t_hsv = cv2.cvtColor(np.uint8([[[r0, g0, b0]]]), cv2.COLOR_RGB2HSV)[0, 0]
        th, ts, tv = float(t_hsv[0]), float(t_hsv[1]), float(t_hsv[2])
        htol = rule["hsv_tol"]
        dh, ds, dv = float(htol[0]), float(htol[1]), float(htol[2])
        h_diff = np.abs(hsv[:, :, 0].astype(np.float32) - th)
        h_diff = np.minimum(h_diff, 180.0 - h_diff)
        m &= (
          (h_diff <= dh)
          & (np.abs(hsv[:, :, 1].astype(np.float32) - ts) <= ds)
          & (np.abs(hsv[:, :, 2].astype(np.float32) - tv) <= dv)
        )
      else:
        tol = float(rule.get("rgb_tol", rule.get("tol", 28.0)))
        d2 = (r_f - float(r0)) ** 2 + (g_f - float(g0)) ** 2 + (b_f - float(b0)) ** 2
        m &= d2 <= (tol * tol)
    if "hsv_min" in rule and "hsv_max" in rule:
      lo = [int(v) for v in rule["hsv_min"]]
      hi = [int(v) for v in rule["hsv_max"]]
      if lo[0] <= hi[0]:
        hm = (hsv[:, :, 0] >= lo[0]) & (hsv[:, :, 0] <= hi[0])
      else:
        hm = (hsv[:, :, 0] >= lo[0]) | (hsv[:, :, 0] <= hi[0])
      m &= hm & (hsv[:, :, 1] >= lo[1]) & (hsv[:, :, 1] <= hi[1]) & (hsv[:, :, 2] >= lo[2]) & (hsv[:, :, 2] <= hi[2])
    if "rgb_min" in rule and "rgb_max" in rule:
      rlo = rule["rgb_min"]
      rhi = rule["rgb_max"]
      for ci in range(3):
        m &= (rgb[:, :, ci] >= int(rlo[ci])) & (rgb[:, :, ci] <= int(rhi[ci]))
    if "lab_min" in rule and "lab_max" in rule:
      llo = rule["lab_min"]
      lhi = rule["lab_max"]
      for ci in range(3):
        m &= (lab[:, :, ci] >= float(llo[ci])) & (lab[:, :, ci] <= float(lhi[ci]))
    if "min_sat" in rule:
      m &= hsv[:, :, 1] >= int(rule["min_sat"])
    if "max_sat" in rule:
      m &= hsv[:, :, 1] <= int(rule["max_sat"])
    if "min_val" in rule:
      m &= hsv[:, :, 2] >= int(rule["min_val"])
    if "max_val" in rule:
      m &= hsv[:, :, 2] <= int(rule["max_val"])
    if "min_gray" in rule:
      m &= gray >= float(rule["min_gray"])
    if "max_gray" in rule:
      m &= gray <= float(rule["max_gray"])
    if "blackhat_min" in rule:
      bh_src = np.maximum(blackhat, extra_maps["blackhat_ms"]) if (bool(rule.get("multiscale_blackhat", True)) and "blackhat_ms" in extra_maps) else blackhat
      m &= bh_src >= float(rule["blackhat_min"])
    if "min_bg_lum_drop" in rule and "bg_lum_drop" in extra_maps:
      m &= extra_maps["bg_lum_drop"] >= float(rule["min_bg_lum_drop"])
    if "min_bg_lum_drop_med" in rule and "bg_lum_drop_med" in extra_maps:
      m &= extra_maps["bg_lum_drop_med"] >= float(rule["min_bg_lum_drop_med"])
    if "min_rel_lum_drop" in rule and "rel_lum_drop" in extra_maps:
      m &= extra_maps["rel_lum_drop"] >= float(rule["min_rel_lum_drop"])
    if "min_bg_lab_dist" in rule and "bg_lab_dist" in extra_maps:
      m &= extra_maps["bg_lab_dist"] >= float(rule["min_bg_lab_dist"])
    if "min_bg_ab_dist" in rule and "bg_ab_dist" in extra_maps:
      m &= extra_maps["bg_ab_dist"] >= float(rule["min_bg_ab_dist"])
    if "min_ridge" in rule and "ridge_resp" in extra_maps:
      m &= extra_maps["ridge_resp"] >= float(rule["min_ridge"])
    if "chroma_dev_min" in rule and chroma_dev is not None:
      m &= chroma_dev >= float(rule["chroma_dev_min"])
    if "min_r_minus_gb" in rule:
      m &= r_minus_gb >= float(rule["min_r_minus_gb"])
    if "max_r_minus_gb" in rule:
      m &= r_minus_gb <= float(rule["max_r_minus_gb"])
    if "min_b_minus_r" in rule:
      m &= (b_f - r_f) >= float(rule["min_b_minus_r"])
    if "max_b_minus_r" in rule:
      m &= (b_f - r_f) <= float(rule["max_b_minus_r"])
    if "min_r_minus_g" in rule:
      m &= (r_f - g_f) >= float(rule["min_r_minus_g"])
    if "min_b_minus_g" in rule:
      m &= (b_f - g_f) >= float(rule["min_b_minus_g"])
    min_cc = int(rule.get("min_cc_px", 0)) * (scale if scale > 1 and rule.get("scale_min_cc", True) else 1)
    max_cc = int(rule.get("max_cc_px", 0))
    if (min_cc > 1 or max_cc > 0) and np.any(m):
      nl, lbl, stats, _ = cv2.connectedComponentsWithStats(m.astype(np.uint8), connectivity=8)
      areas = stats[:, cv2.CC_STAT_AREA]
      keep = np.ones(nl, dtype=bool)
      keep[0] = False
      if min_cc > 1:
        keep &= areas >= min_cc
      if max_cc > 0:
        keep &= areas <= max_cc
      m = keep[lbl]
    out_mask |= m

  #Return statement
  return out_mask


def _get_ocr_reader(arg0_locales):
  """Returns cached GPU-enabled EasyOCR Reader for `arg0_locales`."""
  #Convert from parameters
  locales = tuple(sorted([str(x) for x in (arg0_locales or ["en"])]))

  if easyocr is None:
    #Return statement
    return None
  if locales not in _OCR_READERS:
    use_gpu = bool(torch is not None and torch.cuda.is_available())
    _OCR_READERS[locales] = easyocr.Reader(list(locales), gpu=use_gpu, verbose=False)

  #Return statement
  return _OCR_READERS[locales]


def extract_ocr_text_mask(arg0_rgb_u8, arg1_warped_path, arg2_trace_params, arg3_border_mask=None, arg4_scale=1):
  """Detects map text strokes via cached GPU EasyOCR + adaptive glyph extraction while protecting drawn borders."""
  #Convert from parameters
  border_mask = arg3_border_mask
  params = arg2_trace_params or {}
  rgb = arg0_rgb_u8
  scale = max(1, int(arg4_scale))
  warped_path = str(arg1_warped_path or "").strip()

  #Declare local instance variables.
  h_img, w_img = rgb.shape[:2]
  locales = params.get("locales") or ["en"]
  text_buf = max(1, int(params.get("text_buffer", max(4, 2 * scale))))
  total_area = h_img * w_img
  use_ocr = bool(params.get("use_ocr", True))

  ocr_boxes = None
  if use_ocr and easyocr is not None:
    cache_path = (warped_path + ".ocr_cache.json") if (warped_path and os.path.exists(warped_path)) else ""
    sig = f"{h_img}x{w_img}:" + ",".join(sorted([str(x) for x in locales]))
    if cache_path and os.path.exists(cache_path):
      try:
        with open(cache_path, "r", encoding="utf-8") as fh:
          c_obj = json.load(fh)
        if c_obj.get("signature") == sig:
          ocr_boxes = c_obj.get("boxes", [])
      except Exception:
        ocr_boxes = None
    if ocr_boxes is None:
      try:
        reader = _get_ocr_reader(locales)
        if reader is not None:
          raw_res = reader.readtext(rgb)
          ocr_boxes = []
          for bbox, txt, prob in raw_res:
            ocr_boxes.append({
              "bbox": [[int(round(pt[0])), int(round(pt[1]))] for pt in bbox],
              "prob": float(prob),
              "text": str(txt),
            })
          if cache_path:
            with open(cache_path, "w", encoding="utf-8") as fh:
              json.dump({"signature": sig, "boxes": ocr_boxes}, fh)
      except Exception as exc:
        print(f"[trace_segmentation_core] OCR fallback ({exc})", file=sys.stderr)
        ocr_boxes = []

  gray = cv2.cvtColor(rgb, cv2.COLOR_RGB2GRAY)
  hsv = cv2.cvtColor(rgb, cv2.COLOR_RGB2HSV)
  text_mask = np.zeros((h_img, w_img), dtype=bool)

  if ocr_boxes:
    adapt = cv2.adaptiveThreshold(gray, 255, cv2.ADAPTIVE_THRESH_GAUSSIAN_C, cv2.THRESH_BINARY_INV, 11, 2) > 0
    k_txt = cv2.getStructuringElement(cv2.MORPH_RECT, (text_buf, text_buf))
    max_txt_sat = int(params.get("text_max_sat", 130))
    ocr_min_prob = float(params.get("ocr_min_prob", 0.0))
    for item in ocr_boxes:
      if float(item.get("prob", 1.0)) < ocr_min_prob:
        continue
      pts = np.asarray(item["bbox"], dtype=np.int32)
      poly_m = np.zeros((h_img, w_img), dtype=np.uint8)
      cv2.fillPoly(poly_m, [pts], 1)
      if int(np.count_nonzero(poly_m)) > int(total_area * 0.10):
        continue
      stroke = (poly_m > 0) & adapt & (hsv[:, :, 1] <= max_txt_sat)
      if border_mask is not None:
        stroke &= (~border_mask)
      if np.any(stroke):
        dil = cv2.dilate(stroke.astype(np.uint8), k_txt) > 0
        if border_mask is not None:
          dil &= (~border_mask)
        text_mask |= dil

  #Also catch small isolated neutral dark ink glyphs missed by EasyOCR
  if bool(params.get("use_blackhat_glyphs", True)):
    k_bh = max(3, int(params.get("blackhat_ksize", max(5, (3 * scale) | 1))) | 1)
    bh_glyph_sat = int(params.get("blackhat_glyph_max_sat", 75))
    bh_glyph_min = float(params.get("blackhat_glyph_min", 22.0))
    bh_glyph_gray = int(params.get("blackhat_glyph_max_gray", 120))
    bh = cv2.morphologyEx(gray, cv2.MORPH_BLACKHAT, cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (k_bh, k_bh)))
    char_cand = (bh >= bh_glyph_min) & (gray < bh_glyph_gray) & (hsv[:, :, 1] <= bh_glyph_sat)
    if border_mask is not None:
      char_cand &= (~(cv2.dilate(border_mask.astype(np.uint8), np.ones((3, 3), np.uint8)) > 0))
    nl, lbl, stats, _ = cv2.connectedComponentsWithStats(char_cand.astype(np.uint8), connectivity=8)
    max_glyph_area = max(90, 28 * scale * scale)
    max_glyph_dim = max(16, 12 * scale)
    for ci in range(1, nl):
      area = int(stats[ci, cv2.CC_STAT_AREA])
      bw = int(stats[ci, cv2.CC_STAT_WIDTH])
      bh_px = int(stats[ci, cv2.CC_STAT_HEIGHT])
      if 2 <= area <= max_glyph_area and bw <= max_glyph_dim and bh_px <= max_glyph_dim:
        text_mask[lbl == ci] = True

  #Return statement
  return text_mask


def repair_labels_knn_5d(
  arg0_rgb_u8,
  arg1_labels,
  arg2_assignable_mask,
  arg3_k=5,
  arg4_spatial_scale=0.2,
  arg5_l_weight=1.0,
  arg6_band_px=28.0,
):
  """Repairs unassigned boundary/text gaps in `arg1_labels` via GPU/CPU 5D (L*w, a, b, y*s, x*s) kNN mode."""
  #Convert from parameters
  assignable = arg2_assignable_mask > 0
  band_px = max(1.0, float(arg6_band_px))
  k_nbrs = max(1, int(arg3_k))
  l_weight = float(np.clip(float(arg5_l_weight), 0.0, 1.0))
  labels = arg1_labels.copy()
  rgb = arg0_rgb_u8
  sp_scale = float(arg4_spatial_scale)

  #Declare local instance variables.
  assigned = (labels > 0) & assignable
  unassigned = (labels == 0) & assignable
  if not np.any(unassigned) or not np.any(assigned):
    #Return statement
    return labels

  #Function body
  assigned = (labels > 0) & assignable
  unassigned = (labels == 0) & assignable
  if not np.any(unassigned) or not np.any(assigned):
    #Return statement
    return labels

  lab_img = cv2.cvtColor(rgb, cv2.COLOR_RGB2LAB).astype(np.float32)
  lab_img[:, :, 0] *= l_weight

  use_cuda = bool(torch is not None and torch.cuda.is_available())
  if use_cuda:
    try:
      dev = torch.device("cuda")
      ch, cw = labels.shape[:2]
      lab_t = torch.from_numpy(np.ascontiguousarray(lab_img.transpose(2, 0, 1))).to(dev)  # (3, H, W)
      lbl_t = torch.from_numpy(np.ascontiguousarray(np.where(assigned, labels, 0).astype(np.int32))).to(dev)
      assign_t = torch.from_numpy(np.ascontiguousarray(assignable)).to(dev)
      ys_t = torch.arange(ch, device=dev, dtype=torch.float32)[:, None].expand(ch, cw)
      xs_t = torch.arange(cw, device=dev, dtype=torch.float32)[None, :].expand(ch, cw)

      seed_lab = lab_t.clone()
      seed_y = ys_t.clone()
      seed_x = xs_t.clone()
      sp2 = float(sp_scale * sp_scale)

      # Phase A: Ultra-fast GPU 5x5 local 5D wavefront propagation (Fills border & OCR text gaps cleanly)
      offsets_5x5 = [(dy, dx) for dy in range(-2, 3) for dx in range(-2, 3) if not (dy == 0 and dx == 0)]
      max_iters = min(64, max(8, int(math.ceil(band_px / 2.0)) + 6))
      inf_val = 1.0e12

      for _ in range(max_iters):
        need = assign_t & (lbl_t == 0)
        if not bool(torch.any(need)):
          break
        p_lbl = torch.nn.functional.pad(lbl_t.unsqueeze(0).unsqueeze(0), (2, 2, 2, 2), mode="constant", value=0).squeeze(0).squeeze(0)
        p_lab = torch.nn.functional.pad(seed_lab.unsqueeze(0), (2, 2, 2, 2), mode="replicate").squeeze(0)
        p_y = torch.nn.functional.pad(seed_y.unsqueeze(0).unsqueeze(0), (2, 2, 2, 2), mode="replicate").squeeze(0).squeeze(0)
        p_x = torch.nn.functional.pad(seed_x.unsqueeze(0).unsqueeze(0), (2, 2, 2, 2), mode="replicate").squeeze(0).squeeze(0)

        best_cost = torch.full((ch, cw), inf_val, device=dev, dtype=torch.float32)
        best_lbl = torch.zeros((ch, cw), device=dev, dtype=torch.int32)
        best_lab = torch.zeros_like(seed_lab)
        best_y = torch.zeros_like(seed_y)
        best_x = torch.zeros_like(seed_x)

        for dy, dx in offsets_5x5:
          y0, x0 = 2 + dy, 2 + dx
          nl = p_lbl[y0:y0 + ch, x0:x0 + cw]
          valid_n = need & (nl > 0)
          if not bool(torch.any(valid_n)):
            continue
          nlab = p_lab[:, y0:y0 + ch, x0:x0 + cw]
          ny = p_y[y0:y0 + ch, x0:x0 + cw]
          nx = p_x[y0:y0 + ch, x0:x0 + cw]
          dc2 = (lab_t[0] - nlab[0]) ** 2 + (lab_t[1] - nlab[1]) ** 2 + (lab_t[2] - nlab[2]) ** 2
          ds2 = sp2 * ((ys_t - ny) ** 2 + (xs_t - nx) ** 2)
          cost = torch.where(valid_n, dc2 + ds2, inf_val)
          better = cost < best_cost
          best_cost = torch.where(better, cost, best_cost)
          best_lbl = torch.where(better, nl, best_lbl)
          best_lab = torch.where(better.unsqueeze(0), nlab, best_lab)
          best_y = torch.where(better, ny, best_y)
          best_x = torch.where(better, nx, best_x)

        progressed = need & (best_lbl > 0)
        if not bool(torch.any(progressed)):
          break
        lbl_t = torch.where(progressed, best_lbl, lbl_t)
        seed_lab = torch.where(progressed.unsqueeze(0), best_lab, seed_lab)
        seed_y = torch.where(progressed, best_y, seed_y)
        seed_x = torch.where(progressed, best_x, seed_x)

      # Phase B: Zero-OOM GPU Jump-Flooding (JFA) for any wide isolated voids > band_px
      rem_need = assign_t & (lbl_t == 0)
      if bool(torch.any(rem_need)):
        step = 1
        max_dim = max(ch, cw)
        while step * 2 < max_dim:
          step *= 2
        steps_jfa = []
        s_cur = step
        while s_cur >= 1:
          steps_jfa.append(s_cur)
          s_cur //= 2
        steps_jfa.extend([2, 1])

        j_lbl = lbl_t.clone()
        j_lab = seed_lab.clone()
        j_y = seed_y.clone()
        j_x = seed_x.clone()
        j_cost = torch.where(j_lbl > 0, torch.zeros((ch, cw), device=dev, dtype=torch.float32), inf_val)

        for st in steps_jfa:
          p_lbl = torch.nn.functional.pad(j_lbl.unsqueeze(0).unsqueeze(0), (st, st, st, st), mode="constant", value=0).squeeze(0).squeeze(0)
          p_lab = torch.nn.functional.pad(j_lab.unsqueeze(0), (st, st, st, st), mode="replicate").squeeze(0)
          p_y = torch.nn.functional.pad(j_y.unsqueeze(0).unsqueeze(0), (st, st, st, st), mode="replicate").squeeze(0).squeeze(0)
          p_x = torch.nn.functional.pad(j_x.unsqueeze(0).unsqueeze(0), (st, st, st, st), mode="replicate").squeeze(0).squeeze(0)
          for dy in (-st, 0, st):
            for dx in (-st, 0, st):
              if dy == 0 and dx == 0:
                continue
              y0, x0 = st + dy, st + dx
              nl = p_lbl[y0:y0 + ch, x0:x0 + cw]
              valid_n = rem_need & (nl > 0)
              if not bool(torch.any(valid_n)):
                continue
              nlab = p_lab[:, y0:y0 + ch, x0:x0 + cw]
              ny = p_y[y0:y0 + ch, x0:x0 + cw]
              nx = p_x[y0:y0 + ch, x0:x0 + cw]
              dc2 = (lab_t[0] - nlab[0]) ** 2 + (lab_t[1] - nlab[1]) ** 2 + (lab_t[2] - nlab[2]) ** 2
              ds2 = sp2 * ((ys_t - ny) ** 2 + (xs_t - nx) ** 2)
              cost = torch.where(valid_n, dc2 + ds2, inf_val)
              better = cost < j_cost
              j_cost = torch.where(better, cost, j_cost)
              j_lbl = torch.where(better, nl, j_lbl)
              j_lab = torch.where(better.unsqueeze(0), nlab, j_lab)
              j_y = torch.where(better, ny, j_y)
              j_x = torch.where(better, nx, j_x)

        lbl_t = torch.where(rem_need & (j_lbl > 0), j_lbl, lbl_t)

      out_np = lbl_t.detach().cpu().numpy().astype(labels.dtype)
      labels[assignable] = out_np[assignable]
      #Return statement
      return labels
    except Exception:
      pass

  # Fast vectorised CPU fallback (nearest valid assigned pixel without O(Q) Python loops)
  _, idx = ndimage.distance_transform_edt(~assigned, return_indices=True)
  repaired = labels[idx[0], idx[1]]
  labels[unassigned] = repaired[unassigned]

  #Return statement
  return labels


def _resolve_exclude_boxes(arg0_boxes, arg1_ch, arg2_cw, arg3_scale, arg4_coord_space=""):
  """Resolves `exclude_boxes_px` into pixel coordinates `(x0, y0, x1, y1)` at target raster shape."""
  #Convert from parameters
  boxes = arg0_boxes or []
  ch = int(arg1_ch)
  coord_space = str(arg4_coord_space or "").strip().lower()
  cw = int(arg2_cw)
  scale = max(1, int(arg3_scale))

  out = []
  for bx in boxes:
    if not isinstance(bx, (list, tuple)) or len(bx) != 4:
      continue
    x0, y0, x1, y1 = [int(round(float(v))) for v in bx]
    if coord_space == "1x" and scale > 1:
      x0, y0, x1, y1 = x0 * scale, y0 * scale, x1 * scale, y1 * scale
    out.append((max(0, min(cw, x0)), max(0, min(ch, y0)), max(0, min(cw, x1)), max(0, min(ch, y1))))

  #Return statement
  return out


def _apply_clahe_rgb(arg0_rgb, arg1_clip=2.0, arg2_tile=8):
  """Enhances local luminance contrast via Lab L-channel CLAHE while preserving hue."""
  clip = float(arg1_clip)
  tile = max(2, int(arg2_tile))
  lab = cv2.cvtColor(arg0_rgb, cv2.COLOR_RGB2LAB)
  clahe = cv2.createCLAHE(clipLimit=clip, tileGridSize=(tile, tile))
  lab[:, :, 0] = clahe.apply(lab[:, :, 0])
  return cv2.cvtColor(lab, cv2.COLOR_LAB2RGB)


def _denoise_rgb(arg0_rgb, arg1_params, arg2_scale, arg3_colour_thresh):
  """Applies pluggable Harbinger v6 spatial denoising (`meanshift` | `bilateral` | `nlm` | `none`)."""
  method = str(arg1_params.get("denoise_method") or "meanshift").strip().lower()
  if method == "none":
    return arg0_rgb.copy()
  if method == "bilateral":
    d_val = int(arg1_params.get("bilateral_d", max(5, (2 * arg2_scale + 3) | 1)))
    sc = float(arg1_params.get("bilateral_sigma_color", max(15.0, float(arg3_colour_thresh) * 2.0)))
    ss = float(arg1_params.get("bilateral_sigma_space", max(5.0, 3.0 * arg2_scale)))
    return cv2.bilateralFilter(arg0_rgb, d=d_val, sigmaColor=sc, sigmaSpace=ss)
  if method == "nlm":
    h_col = float(arg1_params.get("nlm_h", max(6.0, float(arg3_colour_thresh) * 0.6)))
    return cv2.fastNlMeansDenoisingColored(arg0_rgb, None, h_col, h_col, 7, 21)
  sp_rad = max(1, int(arg1_params.get("ms_spatial", max(3, min(11, 3 * arg2_scale)))))
  sr_col = max(1, int(arg1_params.get("ms_color", arg3_colour_thresh)))
  return cv2.pyrMeanShiftFiltering(arg0_rgb, sp=sp_rad, sr=sr_col)


def _quantize_rgb(arg0_rgb, arg1_active_plate, arg2_params, arg3_colour_thresh, arg4_l_weight=1.0):
  """Applies pluggable quantisation (`uniform` | `kmeans_lab` | `none`) to denoised RGB."""
  q_mode = str(arg2_params.get("quantize_mode") or "uniform").strip().lower()
  if q_mode == "none":
    return arg0_rgb
  if q_mode == "kmeans_lab":
    k_val = max(2, int(arg2_params.get("kmeans_k", 12)))
    active = arg1_active_plate > 0
    if not np.any(active):
      return arg0_rgb
    lab_f = cv2.cvtColor(arg0_rgb, cv2.COLOR_RGB2LAB).astype(np.float32)
    lab_f[:, :, 0] *= float(np.clip(float(arg4_l_weight), 0.0, 1.0))
    pts = lab_f[active]
    rgb_pts = arg0_rgb[active]
    n_pts = len(pts)
    if n_pts <= k_val:
      return arg0_rgb
    step_s = max(1, n_pts // 30000)
    sample = np.ascontiguousarray(pts[::step_s], dtype=np.float32)
    crit = (cv2.TERM_CRITERIA_EPS + cv2.TERM_CRITERIA_MAX_ITER, 16, 0.5)
    _, _, centers = cv2.kmeans(sample, min(k_val, len(sample)), None, crit, 2, cv2.KMEANS_PP_CENTERS)
    if torch is not None and torch.cuda.is_available() and n_pts >= 512:
      try:
        dev = torch.device("cuda")
        c_t = torch.from_numpy(centers).to(dev)
        p_t = torch.from_numpy(pts).to(dev)
        lbls = torch.empty(n_pts, dtype=torch.int64, device=dev)
        for s_i in range(0, n_pts, 65536):
          d = torch.cdist(p_t[s_i:s_i + 65536], c_t)
          lbls[s_i:s_i + 65536] = torch.argmin(d, dim=1)
        assign = lbls.detach().cpu().numpy()
      except Exception:
        _, assign = cKDTree(centers).query(pts, k=1)
    else:
      _, assign = cKDTree(centers).query(pts, k=1)
    out = arg0_rgb.copy()
    pal = np.zeros((len(centers), 3), dtype=np.uint8)
    for ci in range(len(centers)):
      sel = assign == ci
      if np.any(sel):
        pal[ci] = np.round(np.mean(rgb_pts[sel], axis=0)).astype(np.uint8)
    out[active] = pal[assign]
    return out
  q_step = max(1, int(arg2_params.get("quantize_step", arg3_colour_thresh)))
  return ((arg0_rgb.astype(np.int32) // q_step) * q_step).astype(np.uint8)


def _stage9_restore_edges(arg0_edges, arg1_weak_evidence, arg2_valid_domain, arg3_text_mask, arg4_params, arg5_scale):
  """Harbinger stage-9 hysteresis + collinear skeleton/dot-chain restoration without bridging spaced text."""
  e_work = (arg0_edges > 0) & arg2_valid_domain
  if arg1_weak_evidence is not None and np.any(arg1_weak_evidence) and np.any(e_work):
    weak_ok = (arg1_weak_evidence > 0) & arg2_valid_domain & (~arg3_text_mask)
    e_work = ndimage.binary_propagation(e_work, mask=(e_work | weak_ok))
  if not np.any(e_work):
    return e_work

  max_gap = max(5, int(arg4_params.get("stage9_max_gap_px", 4 * arg5_scale)))
  min_cc = max(4, int(arg4_params.get("min_edge_cc_px", max(6, 4 * arg5_scale))))
  nl, lbl, stats, cents = cv2.connectedComponentsWithStats(e_work.astype(np.uint8), connectivity=8)

  #Skeletonize substantial edge runs to extract outward-pointing endpoints
  major_mask = np.zeros_like(e_work)
  dot_pts = []
  for ci in range(1, nl):
    area = int(stats[ci, cv2.CC_STAT_AREA])
    if area >= min_cc:
      major_mask |= (lbl == ci)
    elif area >= 2:
      cx, cy = int(round(cents[ci][0])), int(round(cents[ci][1]))
      if not arg3_text_mask[cy, cx]:
        dot_pts.append((cy, cx))

  ep_pts = []
  ep_vecs = []
  if np.any(major_mask):
    sk = skeletonize(major_mask)
    k_nb = np.array([[1, 1, 1], [1, 0, 1], [1, 1, 1]], dtype=np.uint8)
    nb_cnt = cv2.filter2D(sk.astype(np.uint8), -1, k_nb, borderType=cv2.BORDER_CONSTANT)
    eps = np.argwhere(sk & (nb_cnt == 1))
    ch, cw = sk.shape
    for ey, ex in eps:
      cy, cx = int(ey), int(ex)
      py, px = -1, -1
      for _ in range(4):
        found = False
        for dy in (-1, 0, 1):
          for dx in (-1, 0, 1):
            if dy == 0 and dx == 0:
              continue
            ny, nx = cy + dy, cx + dx
            if 0 <= ny < ch and 0 <= nx < cw and sk[ny, nx] and (ny, nx) != (py, px):
              py, px = cy, cx
              cy, cx = ny, nx
              found = True
              break
          if found:
            break
        if not found:
          break
      vy, vx = float(ey - cy), float(ex - cx)
      nrm = math.hypot(vy, vx)
      if nrm > 1e-3:
        ep_pts.append((int(ey), int(ex)))
        ep_vecs.append((vy / nrm, vx / nrm))

  out_u8 = e_work.astype(np.uint8)
  #Bridge aligned skeleton endpoints across text labels or small border gaps
  if len(ep_pts) >= 2:
    ep_arr = np.asarray(ep_pts, dtype=np.float64)
    tree = cKDTree(ep_arr)
    for i, j in tree.query_pairs(r=float(max_gap)):
      dy = ep_arr[j, 0] - ep_arr[i, 0]
      dx = ep_arr[j, 1] - ep_arr[i, 1]
      dist = math.hypot(dy, dx)
      if dist < 1.5:
        continue
      uy, ux = dy / dist, dx / dist
      vi = ep_vecs[i]
      vj = ep_vecs[j]
      if (vi[0] * uy + vi[1] * ux) >= 0.40 and (vj[0] * (-uy) + vj[1] * (-ux)) >= 0.40:
        cv2.line(out_u8, (int(ep_arr[i, 1]), int(ep_arr[i, 0])), (int(ep_arr[j, 1]), int(ep_arr[j, 0])), 1, 1)

  #Chain aligned dotted/dashed line segments into continuous edges while ignoring isolated city dots
  if len(dot_pts) >= 2:
    all_nodes = dot_pts + ep_pts
    n_dots = len(dot_pts)
    node_arr = np.asarray(all_nodes, dtype=np.float64)
    n_tree = cKDTree(node_arr)
    nbr_lists = n_tree.query_ball_point(node_arr[:n_dots], r=float(max_gap))
    for i, nbrs in enumerate(nbr_lists):
      cands = []
      for j in nbrs:
        if j == i:
          continue
        dy = node_arr[j, 0] - node_arr[i, 0]
        dx = node_arr[j, 1] - node_arr[i, 1]
        d = math.hypot(dy, dx)
        if d >= 1.5:
          cands.append((d, dy / d, dx / d, j))
      if len(cands) < 2:
        continue
      cands.sort(key=lambda t: t[0])
      cands = cands[:6]
      best_pair = None
      best_score = -1.0
      for a_idx in range(len(cands)):
        for b_idx in range(a_idx + 1, len(cands)):
          dot_ab = cands[a_idx][1] * cands[b_idx][1] + cands[a_idx][2] * cands[b_idx][2]
          if dot_ab <= -0.45:
            sc = -dot_ab - 0.03 * (cands[a_idx][0] + cands[b_idx][0])
            if sc > best_score:
              best_score = sc
              best_pair = (cands[a_idx][3], cands[b_idx][3])
      if best_pair is not None:
        for j in best_pair:
          cv2.line(out_u8, (int(node_arr[i, 1]), int(node_arr[i, 0])), (int(node_arr[j, 1]), int(node_arr[j, 0])), 1, 1)

  return (out_u8 > 0) & arg2_valid_domain


def extract_plate_features(arg0_rgb_u8, arg1_land_mask, arg2_trace_params=None, arg3_scale=1, arg4_warped_path=""):
  """Runs Harbinger-adapted denoising, OCR stripping, and multi-cue border/domain extraction."""
  #Convert from parameters
  land_mask = arg1_land_mask > 0
  params = arg2_trace_params or {}
  rgb = arg0_rgb_u8
  scale = max(1, int(arg3_scale))
  warped_path = str(arg4_warped_path or "").strip()

  #Declare local instance variables.
  ch, cw = rgb.shape[:2]
  plate_style = str(params.get("plate_style") or "hybrid").strip().lower()
  colour_thresh = int(params.get("colour_thresh", 15))
  edge_thresh = int(params.get("edge_thresh", 20))
  strip_rivers = bool(params.get("strip_rivers", plate_style == "colored_fills"))
  border_close_px = max(1, int(params.get("border_close_px", max(3, 2 * scale))))
  lab_grad_thresh = float(params.get("lab_grad_thresh", 3.5))
  rgb_grad_thresh = int(params.get("rgb_grad_thresh", 5))
  dark_line_thresh = float(params.get("dark_line_thresh", 18.0))
  diversity_thresh = float(params.get("diversity_thresh", 3.2))
  l_weight = float(np.clip(float(params.get("l_weight", 1.0)), 0.0, 1.0))
  use_clahe = bool(params.get("use_clahe", False))
  clahe_clip = float(params.get("clahe_clip", 2.0))
  clahe_tile = max(2, int(params.get("clahe_tile", 8)))
  k_bh = max(3, int(params.get("blackhat_ksize", max(5, (3 * scale) | 1))) | 1)
  river_ksize = max(3, int(params.get("river_kernel_px", 5)) | 1)
  div_ksize = max(3, int(params.get("diversity_ksize", 5)) | 1)
  min_edge_cc = max(1, int(params.get("min_edge_cc_px", max(6, 4 * scale))))
  median_ksize = int(params.get("median_ksize", 5))
  barr_dil_px = max(0, int(params.get("border_barrier_dilate_px", 1)))
  stage9_restore = bool(params.get("stage9_restore_edges", False))
  stage9_hyst = float(params.get("stage9_hysteresis_ratio", 0.6))
  use_rgb_grad = bool(params["use_rgb_grad"]) if "use_rgb_grad" in params else (l_weight >= 0.99)

  #Detect warped plate validity interior (pure 255 white borders outside warped canvas excluded)
  non_white = np.any(rgb < 252, axis=2)
  active_plate = ndimage.binary_fill_holes(non_white) if np.any(non_white) else np.ones((ch, cw), dtype=bool)
  excl_boxes = _resolve_exclude_boxes(params.get("exclude_boxes_px"), ch, cw, scale, params.get("exclude_boxes_coord_space", "hr"))
  box_excl_mask = np.zeros((ch, cw), dtype=bool)
  for x0, y0, x1, y1 in excl_boxes:
    if x1 > x0 and y1 > y0:
      box_excl_mask[y0:y1, x0:x1] = True

  gray = cv2.cvtColor(rgb, cv2.COLOR_RGB2GRAY)
  hsv = cv2.cvtColor(rgb, cv2.COLOR_RGB2HSV)
  lab_raw = cv2.cvtColor(rgb, cv2.COLOR_RGB2LAB).astype(np.float32)
  bh_raw = cv2.morphologyEx(gray, cv2.MORPH_BLACKHAT, cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (k_bh, k_bh))).astype(np.float32)

  border_rules = params.get("border_classes") or []
  raw_border_cls = _eval_color_rule_mask(rgb, hsv, lab_raw, gray, bh_raw, border_rules, scale) if border_rules else np.zeros((ch, cw), dtype=bool)

  domain_rules = params.get("domain_fill_classes") or []
  domain_applicable = len(domain_rules) > 0
  plate_domain_mask = None
  domain_boundary = np.zeros((ch, cw), dtype=bool)
  if domain_applicable:
    raw_dom = _eval_color_rule_mask(rgb, hsv, lab_raw, gray, bh_raw, domain_rules, scale) | raw_border_cls
    k_dom = max(5, (2 * scale + 1) | 1)
    dom_cl = cv2.morphologyEx(raw_dom.astype(np.uint8), cv2.MORPH_CLOSE, cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (k_dom, k_dom))) > 0
    dom_filled = ndimage.binary_fill_holes(dom_cl) & active_plate & land_mask & (~box_excl_mask)
    nl_d, lbl_d, st_d, _ = cv2.connectedComponentsWithStats(dom_filled.astype(np.uint8), connectivity=8)
    min_dom_area = max(30, int(params.get("min_domain_component_px", 25 * scale * scale)))
    keep_d = st_d[:, cv2.CC_STAT_AREA] >= min_dom_area
    keep_d[0] = False
    plate_domain_mask = keep_d[lbl_d]
    #Extract interior domain edge where domain meets unadministered land (ignoring coast)
    dom_er = cv2.erode(plate_domain_mask.astype(np.uint8), np.ones((3, 3), dtype=np.uint8)) > 0
    domain_boundary = plate_domain_mask & (~dom_er)

  #Step 2: EasyOCR glyph mask extraction & EDT inpainting (protecting explicit border rules)
  text_mask = extract_ocr_text_mask(rgb, warped_path, params, arg3_border_mask=raw_border_cls, arg4_scale=scale)
  img_work = rgb.copy()
  inpaint_mask = text_mask & active_plate
  if np.any(inpaint_mask):
    valid_src = active_plate & (~inpaint_mask) & (~raw_border_cls)
    if np.any(valid_src):
      _, idx = ndimage.distance_transform_edt(~valid_src, return_indices=True)
      img_work[inpaint_mask] = img_work[idx[0], idx[1]][inpaint_mask]

  #Step 3: Optional morphological river-line suppression on colour-filled plates
  if strip_rivers:
    k_riv = cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (river_ksize, river_ksize))
    d_open = cv2.absdiff(img_work, cv2.morphologyEx(img_work, cv2.MORPH_OPEN, k_riv))
    d_close = cv2.absdiff(img_work, cv2.morphologyEx(img_work, cv2.MORPH_CLOSE, k_riv))
    riv_m = ((np.max(d_open, axis=2) > edge_thresh) | (np.max(d_close, axis=2) > edge_thresh)) & (~raw_border_cls) & active_plate
    valid_src = active_plate & (~inpaint_mask) & (~riv_m) & (~raw_border_cls)
    if np.any(riv_m) and np.any(valid_src):
      _, idx = ndimage.distance_transform_edt(~valid_src, return_indices=True)
      img_work[riv_m] = img_work[idx[0], idx[1]][riv_m]

  if use_clahe:
    img_work = _apply_clahe_rgb(img_work, clahe_clip, clahe_tile)

  #Step 4: Pluggable Harbinger denoising + quantisation + chromaticity-weighted edge cues
  den_rgb = _denoise_rgb(img_work, params, scale, colour_thresh)
  q_rgb = _quantize_rgb(den_rgb, active_plate, params, colour_thresh, arg4_l_weight=l_weight)
  if median_ksize >= 3:
    denoised_rgb = cv2.medianBlur(q_rgb, median_ksize | 1)
  else:
    denoised_rgb = q_rgb
  denoised_lab = cv2.cvtColor(denoised_rgb, cv2.COLOR_RGB2LAB).astype(np.float32)
  lab_w = denoised_lab.copy()
  lab_w[:, :, 0] *= l_weight

  k3 = np.ones((3, 3), dtype=np.uint8)
  grad_rgb = np.max(cv2.morphologyEx(denoised_rgb, cv2.MORPH_GRADIENT, k3), axis=2)
  grad_lab = np.max(cv2.morphologyEx(lab_w, cv2.MORPH_GRADIENT, k3), axis=2)
  colour_edges = (grad_lab > lab_grad_thresh) | ((grad_rgb > rgb_grad_thresh) if use_rgb_grad else False)

  loc_mean = cv2.blur(lab_w, (div_ksize, div_ksize))
  loc_sqr = cv2.blur(lab_w * lab_w, (div_ksize, div_ksize))
  loc_std = np.sqrt(np.sum(np.maximum(0.0, loc_sqr - loc_mean * loc_mean), axis=2))
  div_edges = loc_std > diversity_thresh

  k_close = cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (border_close_px, border_close_px))
  closed_border_cls = cv2.morphologyEx(raw_border_cls.astype(np.uint8), cv2.MORPH_CLOSE, k_close) > 0 if np.any(raw_border_cls) else np.zeros((ch, cw), dtype=bool)
  coast_dil2 = ndimage.binary_dilation(land_mask & (~ndimage.binary_erosion(land_mask, iterations=max(2, 2 * scale))), iterations=1)
  valid_domain = active_plate & land_mask & (~coast_dil2) & (~box_excl_mask)

  #Step 5: Compose clean plate_border_edges according to plate_style (+ optional stage-9 restoration)
  weak_ev = np.zeros((ch, cw), dtype=bool)
  if plate_style == "colored_borders":
    raw_edges = closed_border_cls | domain_boundary
    if stage9_restore:
      raw_edges = _stage9_restore_edges(raw_edges, None, valid_domain, text_mask, params, scale)
    if "min_edge_cc_px" in params:
      nl_e, lbl_e, st_e, _ = cv2.connectedComponentsWithStats(raw_edges.astype(np.uint8), connectivity=8)
      keep_e = st_e[:, cv2.CC_STAT_AREA] >= min_edge_cc
      keep_e[0] = False
      raw_edges = keep_e[lbl_e] | domain_boundary
  elif plate_style == "colored_fills":
    cand = (colour_edges | div_edges) & active_plate & land_mask
    cand = cv2.morphologyEx(cand.astype(np.uint8), cv2.MORPH_CLOSE, k3) > 0
    if stage9_restore:
      weak_ev = (grad_lab > (lab_grad_thresh * stage9_hyst)) | (loc_std > (diversity_thresh * stage9_hyst))
      cand = _stage9_restore_edges(cand, weak_ev, valid_domain, text_mask, params, scale)
    nl_e, lbl_e, st_e, _ = cv2.connectedComponentsWithStats(cand.astype(np.uint8), connectivity=8)
    keep_e = st_e[:, cv2.CC_STAT_AREA] >= min_edge_cc
    keep_e[0] = False
    raw_edges = keep_e[lbl_e] | closed_border_cls | domain_boundary
  elif plate_style == "monochrome_lines":
    gray_clean = cv2.cvtColor(img_work, cv2.COLOR_RGB2GRAY).astype(np.float32)
    bh_clean = cv2.morphologyEx(gray_clean, cv2.MORPH_CLOSE, cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (k_bh, k_bh))) - gray_clean
    ink_lines = (bh_clean >= dark_line_thresh) & (~text_mask)
    cand = cv2.morphologyEx((ink_lines | closed_border_cls).astype(np.uint8), cv2.MORPH_CLOSE, k_close) > 0
    if stage9_restore:
      weak_ev = (bh_clean >= (dark_line_thresh * stage9_hyst)) & (~text_mask)
      cand = _stage9_restore_edges(cand, weak_ev, valid_domain, text_mask, params, scale)
    nl_e, lbl_e, st_e, _ = cv2.connectedComponentsWithStats(cand.astype(np.uint8), connectivity=8)
    keep_e = st_e[:, cv2.CC_STAT_AREA] >= min_edge_cc
    keep_e[0] = False
    raw_edges = keep_e[lbl_e] | domain_boundary
  else:
    cand = colour_edges | closed_border_cls | domain_boundary
    if stage9_restore:
      cand = _stage9_restore_edges(cand, grad_lab > (lab_grad_thresh * stage9_hyst), valid_domain, text_mask, params, scale)
    raw_edges = cand

  raw_clean_unmasked = raw_edges & active_plate & land_mask & (~coast_dil2)
  excl_border_px = int(np.count_nonzero(raw_clean_unmasked & box_excl_mask))
  total_border_px = int(np.count_nonzero(raw_clean_unmasked))
  excl_border_ratio = round(excl_border_px / max(1, total_border_px), 4)

  valid_edges = raw_clean_unmasked & (~box_excl_mask)
  skel_edges = skeletonize(valid_edges) if np.any(valid_edges) else np.zeros((ch, cw), dtype=bool)

  #Continuous watershed barrier combines closed explicit borders + denoised chromaticity-weighted Lab gradient
  lab_s = cv2.GaussianBlur(lab_w, (0, 0), sigmaX=max(0.8, 0.5 * scale))
  gx = cv2.Sobel(lab_s, cv2.CV_32F, 1, 0, ksize=3)
  gy = cv2.Sobel(lab_s, cv2.CV_32F, 0, 1, ksize=3)
  grad_mag = np.sqrt(np.sum(gx * gx + gy * gy, axis=2))
  grad_norm = grad_mag / max(1.0, float(np.percentile(grad_mag[active_plate], 95)) if np.any(active_plate) else 25.0)
  edge_src = (skel_edges | closed_border_cls).astype(np.uint8)
  if barr_dil_px >= 1:
    k_barr = np.ones((2 * barr_dil_px + 1, 2 * barr_dil_px + 1), dtype=np.uint8)
    edge_barr = cv2.dilate(edge_src, k_barr).astype(np.float32)
  else:
    edge_barr = edge_src.astype(np.float32)
  w_grad = float(params.get("color_grad_weight", 1.0))
  w_barr = float(params.get("border_barrier_weight", 4.0))
  barrier_f = w_grad * np.clip(grad_norm, 0.0, 3.0) + w_barr * edge_barr

  #Return statement
  return {
    "active_plate": active_plate,
    "barrier_f": barrier_f,
    "box_excl_mask": box_excl_mask,
    "closed_border_cls": closed_border_cls,
    "coast_dil2": coast_dil2,
    "denoised_rgb": denoised_rgb,
    "domain_applicable": domain_applicable,
    "excluded_border_px": excl_border_px,
    "excluded_border_ratio": excl_border_ratio,
    "knn_band_px": float(params.get("knn_band_px", 28.0)),
    "l_weight": l_weight,
    "lab_w": lab_w,
    "plate_border_edges": skel_edges,
    "plate_domain_mask": plate_domain_mask,
    "text_mask": text_mask,
  }


def measure_polygon_decimation(arg0_geojson_path):
  """Audits GeoJSON features (excluding survey parallels/meridians) for coarse hand-typed chords or triangle decimation."""
  #Convert from parameters
  gj_path = str(arg0_geojson_path or "").strip()

  #Guard clauses
  if not gj_path or not os.path.exists(gj_path):
    #Return statement
    return {
      "flagged_units": [],
      "heavy_decimation_count": 0,
      "min_verts_per_deg": 99.0,
      "worst_p75_chord_deg": 0.0,
    }

  #Function body
  with open(gj_path, "r", encoding="utf-8-sig") as fh:
    gj = json.load(fh)
  flagged = []
  min_vpd = 99.0
  worst_p75 = 0.0
  for ft in gj.get("features", []):
    props = ft.get("properties") or {}
    if props.get("is_survey_border") or props.get("is_historically_straight_parallel"):
      continue
    geom = ft.get("geometry")
    if not geom:
      continue
    g = shape(geom)
    if g.is_empty or g.area < 0.08:
      continue
    polys = [g] if g.geom_type == "Polygon" else (list(g.geoms) if g.geom_type == "MultiPolygon" else [])
    segs = []
    n_verts = 0
    perim = 0.0
    for poly in polys:
      coords = list(poly.exterior.coords)
      n_verts += max(0, len(coords) - 1)
      for (x0, y0), (x1, y1) in zip(coords[:-1], coords[1:]):
        ln = math.hypot(x1 - x0, y1 - y0)
        segs.append(ln)
        perim += ln
    if not segs or perim <= 1e-6:
      continue
    vpd = float(n_verts) / perim
    p75_chord = float(np.percentile(segs, 75))
    min_vpd = min(min_vpd, vpd)
    worst_p75 = max(worst_p75, p75_chord)
    is_bad = (vpd < 2.2) or (g.area >= 2.5 and n_verts < 20) or (perim >= 3.0 and p75_chord > 0.55)
    if is_bad:
      flagged.append({
        "area_deg2": round(float(g.area), 3),
        "n_verts": int(n_verts),
        "name": str(props.get("name") or props.get("id") or "unit"),
        "p75_chord_deg": round(p75_chord, 3),
        "verts_per_deg": round(vpd, 3),
      })

  #Return statement
  return {
    "flagged_units": flagged,
    "heavy_decimation_count": len(flagged),
    "min_verts_per_deg": round(min_vpd, 3),
    "worst_p75_chord_deg": round(worst_p75, 3),
  }


def _compute_local_trace_tiles(arg0_b_trace, arg1_b_plate, arg2_scale, arg3_tile_sz_1x=64):
  """Evaluates local tile recall & Chamfer median inside active traced tiles."""
  #Convert from parameters
  b_plate = arg1_b_plate > 0
  b_trace = arg0_b_trace > 0
  scale = max(1, int(arg2_scale))
  tile_sz = max(24, int(arg3_tile_sz_1x) * scale)

  #Declare local instance variables.
  ch, cw = b_trace.shape[:2]
  edt_trace = ndimage.distance_transform_edt(~b_trace) / float(scale) if np.any(b_trace) else np.full((ch, cw), 999.0)
  tiles = []
  failed = []
  worst_med = 0.0
  worst_rec = 1.0

  for r0 in range(0, ch, tile_sz):
    r1 = min(ch, r0 + tile_sz)
    for c0 in range(0, cw, tile_sz):
      c1 = min(cw, c0 + tile_sz)
      sub_p = b_plate[r0:r1, c0:c1]
      n_p = int(np.count_nonzero(sub_p))
      if n_p < max(12, 8 * scale):
        continue
      d_p = edt_trace[r0:r1, c0:c1][sub_p]
      med = float(np.median(d_p))
      rec = float(np.mean(d_p <= 3.0))
      worst_med = max(worst_med, med)
      worst_rec = min(worst_rec, rec)
      ok_t = (med <= 3.5) and (rec >= 0.45)
      t_obj = {
        "bbox_px": [int(c0), int(r0), int(c1), int(r1)],
        "med_px": round(med, 3),
        "n_plate_px": n_p,
        "ok": ok_t,
        "rec_3px": round(rec, 4),
      }
      tiles.append(t_obj)
      if not ok_t:
        failed.append(t_obj)

  #Return statement
  return {
    "active_tile_count": len(tiles),
    "failed_tile_count": len(failed),
    "local_tiles": tiles,
    "worst_tile_median_px": round(worst_med, 3),
    "worst_tile_recall_3px": round(worst_rec, 4),
  }


def evaluate_symmetric_trace_qa(
  arg0_warped_rgb_u8,
  arg1_crop_ids,
  arg2_land_sub,
  arg3_units,
  arg4_trace_params=None,
  arg5_options=None,
):
  """Computes bidirectional trace-to-plate & plate-to-trace edge alignment, domain IoU, tiles, decimation, and survey wobble."""
  #Convert from parameters
  crop_ids = arg1_crop_ids
  land_sub = arg2_land_sub > 0
  opts = arg5_options or {}
  params = arg4_trace_params or {}
  rgb = arg0_warped_rgb_u8
  units = arg3_units or []

  #Declare local instance variables.
  ch, cw = crop_ids.shape[:2]
  scale = max(1, int(opts.get("scale", 1)))
  warped_path = str(opts.get("warped_path") or "")
  geojson_path = str(opts.get("geojson_path") or "")
  max_trace_med = float(opts.get("max_trace_med", 2.5 if params else 3.0))
  max_survey_wobble = float(opts.get("max_survey_wobble", 2.0))
  survey_lines = opts.get("survey_lines")
  bbox_grid = opts.get("bbox_grid")
  grid_shape = opts.get("grid_shape", (GRID_H, GRID_W))
  survey_wobble_fn = opts.get("survey_wobble_fn")

  border_eval_mode = str(params.get("border_eval_mode") or "all").strip().lower()
  b_r = (crop_ids[:, :-1] > 0) & (crop_ids[:, 1:] > 0) & (crop_ids[:, :-1] != crop_ids[:, 1:])
  b_d = (crop_ids[:-1, :] > 0) & (crop_ids[1:, :] > 0) & (crop_ids[:-1, :] != crop_ids[1:, :])
  b_out_r = (((crop_ids[:, :-1] > 0) & (crop_ids[:, 1:] == 0) & land_sub[:, 1:]) | ((crop_ids[:, :-1] == 0) & land_sub[:, :-1] & (crop_ids[:, 1:] > 0)))
  b_out_d = (((crop_ids[:-1, :] > 0) & (crop_ids[1:, :] == 0) & land_sub[1:, :]) | ((crop_ids[:-1, :] == 0) & land_sub[:-1, :] & (crop_ids[1:, :] > 0)))

  feats = extract_plate_features(rgb, land_sub, params, arg3_scale=scale, arg4_warped_path=warped_path)
  coast_dil2 = feats["coast_dil2"]
  dom_mask = feats["plate_domain_mask"]
  b_int = np.zeros((ch, cw), dtype=bool)
  b_int[:, :-1] |= b_r
  b_int[:-1, :] |= b_d
  if border_eval_mode == "interior_and_domain":
    b_out = np.zeros((ch, cw), dtype=bool)
    b_out[:, :-1] |= b_out_r
    b_out[:-1, :] |= b_out_d
    if dom_mask is not None and np.any(dom_mask):
      dom_er_b = ndimage.binary_erosion(dom_mask, iterations=max(2, 2 * scale))
      dom_band = ndimage.binary_dilation(dom_mask & (~dom_er_b), iterations=max(2, 2 * scale))
      b_int |= (b_out & (dom_band | ndimage.binary_dilation(feats["closed_border_cls"], iterations=max(1, scale))))
    elif np.any(feats["closed_border_cls"]):
      b_int |= (b_out & ndimage.binary_dilation(feats["closed_border_cls"], iterations=max(2, 2 * scale)))
  elif border_eval_mode != "interior_only":
    b_int[:, :-1] |= b_out_r
    b_int[:-1, :] |= b_out_d

  b_trace = b_int & (~coast_dil2) & feats["active_plate"] & (~feats["box_excl_mask"])

  #Restrict plate-side recall evaluation to the traced realm + active plate domain so unrelated neighbours aren't penalised
  plate_edges = feats["plate_border_edges"]
  traced_fg = crop_ids > 0
  if np.any(traced_fg):
    if border_eval_mode == "interior_only":
      er_fg = ndimage.binary_erosion(traced_fg, iterations=max(1, scale))
      realm_roi = er_fg if np.any(plate_edges & er_fg) else traced_fg
    else:
      dil_r = max(12, 10 * scale)
      realm_roi = ndimage.binary_dilation(traced_fg, iterations=dil_r)
      if dom_mask is not None and np.any(dom_mask):
        realm_roi |= dom_mask
    plate_eval = plate_edges & realm_roi
  else:
    plate_eval = plate_edges

  trace_n = int(np.count_nonzero(b_trace))
  plate_n = int(np.count_nonzero(plate_eval))

  prec_3px = 1.0
  rec_3px = 1.0
  f1_3px = 1.0
  trace_med = 0.0
  trace_p80 = 0.0
  plate_med = 0.0
  shifted_m = np.zeros((ch, cw), dtype=bool)
  missed_m = np.zeros((ch, cw), dtype=bool)

  if trace_n >= 12 and plate_n >= 12:
    edt_p = ndimage.distance_transform_edt(~plate_eval) / float(scale)
    d_t = edt_p[b_trace]
    trace_med = round(float(np.median(d_t)), 3)
    trace_p80 = round(float(np.percentile(d_t, 80)), 3)
    prec_3px = round(float(np.mean(d_t <= 3.0)), 4)
    shifted_m = b_trace & (edt_p > 3.0)

    edt_t = ndimage.distance_transform_edt(~b_trace) / float(scale)
    d_p = edt_t[plate_eval]
    plate_med = round(float(np.median(d_p)), 3)
    rec_3px = round(float(np.mean(d_p <= 3.0)), 4)
    missed_m = plate_eval & (edt_t > 3.0)
    f1_3px = round(float((2.0 * prec_3px * rec_3px) / max(1e-9, prec_3px + rec_3px)), 4)

  domain_iou = 1.0
  if feats["domain_applicable"] and dom_mask is not None:
    u_fg = traced_fg & land_sub & feats["active_plate"] & (~feats["box_excl_mask"])
    d_fg = dom_mask & land_sub & feats["active_plate"] & (~feats["box_excl_mask"])
    un = int(np.count_nonzero(u_fg | d_fg))
    inter = int(np.count_nonzero(u_fg & d_fg))
    domain_iou = round(float(inter) / max(1, un), 4)

  tile_res = _compute_local_trace_tiles(b_trace, plate_eval, scale) if (plate_n >= 24 and (params or feats["domain_applicable"])) else {
    "active_tile_count": 0,
    "failed_tile_count": 0,
    "local_tiles": [],
    "worst_tile_median_px": 0.0,
    "worst_tile_recall_3px": 1.0,
  }

  decim = measure_polygon_decimation(geojson_path)
  ahist_names = [str(u.get("name") or u.get("id")) for u in units if vpu.is_ahistorical_frontier_unit(u)]

  max_wobble = 0.0
  worst_pair = ""
  if callable(survey_wobble_fn):
    max_wobble, worst_pair = survey_wobble_fn()

  fail_reasons = []
  if ahist_names:
    fail_reasons.append("AHISTORICAL_FRONTIER_FILL")
  if max_wobble > max_survey_wobble:
    fail_reasons.append("SURVEY_EDGE_WOBBLE")
  if feats["excluded_border_ratio"] > 0.02 and feats["excluded_border_px"] > 12 * scale:
    fail_reasons.append("TRACE_EXCLUDE_BOX_MASKS_BORDER")
  if decim["heavy_decimation_count"] > 0:
    fail_reasons.append("HEAVY_POLYGON_DECIMATION")

  enforce_recall = bool(params) or feats["domain_applicable"] or bool(params.get("border_classes"))
  if trace_n >= 20 and plate_n >= 20:
    if trace_med > max_trace_med or trace_p80 > max(5.8, 2.2 * max_trace_med) or prec_3px < 0.75:
      fail_reasons.append("TRACE_COMPOSITING_SHIFT")
    if enforce_recall:
      if rec_3px < 0.65:
        fail_reasons.append("TRACE_EDGE_RECALL_LOW")
      if f1_3px < 0.70:
        fail_reasons.append("TRACE_EDGE_F1_LOW")
  if feats["domain_applicable"] and domain_iou < 0.85:
    fail_reasons.append("TRACE_DOMAIN_IOU_LOW")
  if enforce_recall and tile_res["active_tile_count"] >= 2 and (tile_res["worst_tile_median_px"] > 3.5 or tile_res["worst_tile_recall_3px"] < 0.45):
    fail_reasons.append("TRACE_LOCAL_TILE_FAIL")

  #Return statement
  return {
    "ahistorical_unit_count": len(ahist_names),
    "ahistorical_units": ahist_names,
    "b_int_clean_px": trace_n,
    "coast_mask_hr": coast_dil2,
    "denoised_rgb": feats["denoised_rgb"],
    "domain_applicable": feats["domain_applicable"],
    "domain_iou": domain_iou,
    "excluded_border_px": feats["excluded_border_px"],
    "excluded_border_ratio": feats["excluded_border_ratio"],
    "fail_reasons": fail_reasons,
    "flagged_decimated_units": decim["flagged_units"],
    "heavy_decimation_count": decim["heavy_decimation_count"],
    "hr_scale": scale,
    "local_tiles": tile_res["local_tiles"],
    "min_verts_per_deg": decim["min_verts_per_deg"],
    "missed_plate_mask": missed_m,
    "ok": len(fail_reasons) == 0,
    "plate_border_edges": plate_eval,
    "plate_domain_mask": dom_mask,
    "plate_edge_px": plate_n,
    "plate_to_trace_median_px": plate_med,
    "shifted_trace_mask": shifted_m,
    "survey_max_wobble_px": round(float(max_wobble), 3),
    "survey_worst_pair": worst_pair,
    "text_mask": feats["text_mask"],
    "trace_edge_f1_3px": f1_3px,
    "trace_edge_median_px": trace_med,
    "trace_edge_p80_px": trace_p80,
    "trace_inlier_3px_ratio": prec_3px,
    "trace_precision_3px": prec_3px,
    "trace_recall_3px": rec_3px,
    "worst_p75_chord_deg": decim["worst_p75_chord_deg"],
    "worst_tile_median_px": tile_res["worst_tile_median_px"],
    "worst_tile_recall_3px": tile_res["worst_tile_recall_3px"],
  }


def render_four_panel_trace_diagnostic(
  arg0_region,
  arg1_year,
  arg2_plate_id,
  arg3_rms_px,
  arg4_orig_rgb_u8,
  arg5_crop_ids,
  arg6_units,
  arg7_bbox_lonlat,
  arg8_qa_met,
  arg9_out_path,
):
  """Renders 4-panel Harbinger + VLM Trace v5 diagnostic figure `(Denoised+Edges | Units | Blended | Edge/Tile Diff)`."""
  #Convert from parameters
  crop_ids = arg5_crop_ids
  lon0, lat0, lon1, lat1 = [float(v) for v in arg7_bbox_lonlat]
  orig_rgb = arg4_orig_rgb_u8
  out_path = arg9_out_path
  plate_id = str(arg2_plate_id or "")
  qa_met = arg8_qa_met
  region = str(arg0_region)
  rms_px = float(arg3_rms_px)
  units = arg6_units or []
  year = int(arg1_year)

  #Lazy matplotlib import to keep CLI overhead fast when rendering
  import matplotlib
  matplotlib.use("Agg")
  import matplotlib.patches as mpatches
  import matplotlib.pyplot as plt

  #Declare local instance variables.
  ch, cw = crop_ids.shape[:2]
  scale = max(1, int(qa_met.get("hr_scale", 1)))
  coast_m = qa_met["coast_mask_hr"]
  plate_edges = qa_met["plate_border_edges"]
  dom_mask = qa_met.get("plate_domain_mask")
  text_m = qa_met["text_mask"]
  shifted_m = qa_met["shifted_trace_mask"]
  missed_m = qa_met["missed_plate_mask"]

  #Panel 1: Harbinger Denoised + Cyan extracted edges + Magenta domain contour + faint yellow OCR mask
  p1_rgb = qa_met["denoised_rgb"].copy()
  if np.any(text_m):
    p1_rgb[text_m] = np.clip(p1_rgb[text_m].astype(np.float32) * 0.65 + np.array([250, 220, 40]) * 0.35, 0, 255).astype(np.uint8)
  if dom_mask is not None and np.any(dom_mask):
    dom_b = dom_mask & (~(cv2.erode(dom_mask.astype(np.uint8), np.ones((3, 3), np.uint8)) > 0))
    p1_rgb[dom_b] = [217, 70, 239]
  pe_vis = cv2.dilate(plate_edges.astype(np.uint8), np.ones((2 if scale > 1 else 1, 2 if scale > 1 else 1), np.uint8)) > 0
  p1_rgb[pe_vis] = [6, 182, 212]

  #Panel 2: Traced units colour raster
  palette = [plt.cm.tab20(i % 20)[:3] for i in range(24)]
  traced_rgb = np.full((ch, cw, 3), np.array([0.94, 0.96, 0.98], dtype=np.float32), dtype=np.float32)
  name_by_id = {}
  for u in units:
    if u and u.get("id") is not None:
      uid = int(u["id"])
      name_by_id[uid] = str(u.get("name") or uid)
      col = palette[uid % len(palette)][:3]
      traced_rgb[crop_ids == uid] = np.array(col, dtype=np.float32)

  b_r = (crop_ids[:, :-1] > 0) & (crop_ids[:, 1:] > 0) & (crop_ids[:, :-1] != crop_ids[:, 1:])
  b_d = (crop_ids[:-1, :] > 0) & (crop_ids[1:, :] > 0) & (crop_ids[:-1, :] != crop_ids[1:, :])
  b_out_r = (crop_ids[:, :-1] > 0) != (crop_ids[:, 1:] > 0)
  b_out_d = (crop_ids[:-1, :] > 0) != (crop_ids[1:, :] > 0)
  b_int = np.zeros((ch, cw), dtype=bool)
  b_int[:, :-1] |= b_r | b_out_r
  b_int[:-1, :] |= b_d | b_out_d
  traced_rgb[b_int] = np.array([0.08, 0.08, 0.10], dtype=np.float32)

  #Panel 3: Blended Plate + Traced Polygons
  orig_f = orig_rgb.astype(np.float32) / 255.0
  fg = crop_ids > 0
  blended_rgb = orig_f.copy()
  blended_rgb[fg] = 0.56 * orig_f[fg] + 0.44 * traced_rgb[fg]
  b_clean = b_int & (~coast_m)
  blended_rgb[b_clean] = np.array([0.85, 0.08, 0.08], dtype=np.float32)
  blended_rgb[shifted_m] = np.array([0.98, 0.72, 0.06], dtype=np.float32)
  blended_rgb[coast_m] = np.array([0.05, 0.05, 0.05], dtype=np.float32)

  #Panel 4: Symmetric Edge & Tile Discrepancy
  diff_rgb = np.full((ch, cw, 3), 248, dtype=np.uint8)
  diff_rgb[cv2.dilate(plate_edges.astype(np.uint8), np.ones((2, 2), np.uint8)) > 0] = [25, 25, 30]
  matched_tr = b_clean & (~shifted_m)
  diff_rgb[cv2.dilate(matched_tr.astype(np.uint8), np.ones((2, 2), np.uint8)) > 0] = [22, 163, 74]
  diff_rgb[cv2.dilate(missed_m.astype(np.uint8), np.ones((2, 2), np.uint8)) > 0] = [6, 182, 212]
  diff_rgb[cv2.dilate(shifted_m.astype(np.uint8), np.ones((2, 2), np.uint8)) > 0] = [220, 38, 38]

  mid_lat = 0.5 * (lat0 + lat1)
  px_aspect = 1.0 / max(0.30, math.cos(math.radians(mid_lat)))
  panel_ratio = cw / max(1.0, ch * px_aspect)
  if panel_ratio >= 1.35:
    fig, axes = plt.subplots(2, 2, figsize=(13.5, 9.5), dpi=145)
    axs = axes.flatten()
  else:
    fig, axes = plt.subplots(1, 4, figsize=(17.0, 5.4), dpi=145)
    axs = axes.flatten()

  axs[0].imshow(p1_rgb, interpolation="nearest", aspect=px_aspect)
  axs[0].set_title(f"1. Harbinger+VLM Edges (Cyan=Plate, Mag=Dom) [{plate_id[:20]}]", fontsize=8.2)
  axs[0].axis("off")

  axs[1].imshow(np.clip(traced_rgb, 0.0, 1.0), interpolation="nearest", aspect=px_aspect)
  axs[1].set_title(f"2. Traced Units ({len(units)} units, DecimBad={qa_met['heavy_decimation_count']})", fontsize=8.2)
  axs[1].axis("off")

  axs[2].imshow(np.clip(blended_rgb, 0.0, 1.0), interpolation="nearest", aspect=px_aspect)
  axs[2].set_title("3. Blended Overlay (Red=Match, Ylw=Shift>3px, Blk=Coast)", fontsize=8.2)
  axs[2].axis("off")

  axs[3].imshow(diff_rgb, interpolation="nearest", aspect=px_aspect)
  for tl in qa_met.get("local_tiles", []):
    if not tl.get("ok", True):
      tc0, tr0, tc1, tr1 = tl["bbox_px"]
      axs[3].add_patch(mpatches.Rectangle((tc0, tr0), tc1 - tc0, tr1 - tr0, fill=False, edgecolor="#ea580c", linewidth=1.2, linestyle="--"))
  axs[3].set_title("4. Symmetric Edge Diff (Grn=OK, Red=Shift, Cyn=Missed, Org=BadTile)", fontsize=8.0)
  axs[3].axis("off")

  #Place up to 10 non-colliding labels on Panel 2
  u_vals, counts = np.unique(crop_ids, return_counts=True)
  area_pairs = sorted([(int(cnt), int(uid)) for uid, cnt in zip(u_vals, counts) if uid > 0], reverse=True)
  placed = []
  min_dx = max(12.0, cw * 0.14)
  min_dy = max(10.0, ch * 0.10)
  for _, uid in area_pairs[:14]:
    dt = ndimage.distance_transform_edt(crop_ids == uid)
    py, px = np.unravel_index(np.argmax(dt), dt.shape)
    if any(abs(px - bx) < min_dx and abs(py - by) < min_dy for bx, by in placed):
      continue
    placed.append((px, py))
    axs[1].text(px, py, name_by_id.get(uid, str(uid))[:18], fontsize=5.6, ha="center", va="center", color="black",
                bbox={"boxstyle": "round,pad=0.12", "fc": "white", "alpha": 0.78, "lw": 0.35})
    if len(placed) >= 10:
      break

  status_lbl = "PASS" if qa_met["ok"] else "FAIL"
  dom_str = f"DomIoU={qa_met['domain_iou']*100:.0f}%" if qa_met.get("domain_applicable") else "Dom=N/A"
  fig.suptitle(
    f"{region} | {year} Trace v5 [{status_lbl}] (RMS={rms_px:.2f}px | Prec={qa_met['trace_precision_3px']*100:.0f}% "
    f"Rec={qa_met['trace_recall_3px']*100:.0f}% F1={qa_met['trace_edge_f1_3px']*100:.0f}% | "
    f"Med={qa_met['trace_edge_median_px']:.1f}px | {dom_str} | WorstTileR={qa_met['worst_tile_recall_3px']*100:.0f}%)",
    fontsize=9.2,
  )
  plt.tight_layout(rect=[0.0, 0.0, 1.0, 0.94])
  os.makedirs(os.path.dirname(os.path.abspath(out_path)), exist_ok=True)
  fig.savefig(out_path, bbox_inches="tight", pad_inches=0.10)
  plt.close(fig)

  #Return statement
  return out_path
