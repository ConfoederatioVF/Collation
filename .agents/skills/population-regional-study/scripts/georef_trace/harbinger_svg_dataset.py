"""Harbinger v6.5 Verified SVG Vector Ground-Truth Extractor, Validator & Strict Train/Withheld-Eval Splitter."""

import glob
import json
import os
import re
import sys
import time
import xml.etree.ElementTree as ET

import cv2
import numpy as np
from PIL import Image
Image.MAX_IMAGE_PIXELS = None
from scipy import ndimage

try:
  import pymupdf
except Exception:
  pymupdf = None

TRACE_DIR = os.path.dirname(os.path.abspath(__file__))
SKILL_DIR = os.path.dirname(os.path.dirname(TRACE_DIR))
SVEA_ROOT = os.path.abspath(os.path.join(TRACE_DIR, "../../../../.."))
DEFAULT_MANIFEST_PATH = os.path.join(SVEA_ROOT, "tests", "diagnostics", "harbinger_benchmark", "svg_eval_manifest.json")

#Explicitly withheld diverse multi-region SVG evaluation stems (NEVER used in training — whole family withheld!)
WITHHELD_SVG_STEMS = (
  "nz_provinces_1873",
  "anatolian_beyliks_1300",
  "belarus_1926",
  "brazil_1817",
  "central_asia_1900",
  "siam_monthon_1915",
)

#Whole geographic/cartographic families strictly banned from TRAIN when a sibling is in WITHHELD_SVG_STEMS (zero sibling leakage!)
_WITHHELD_FAMILY_TOKENS = (
  "nz_provinces",
  "anatolian_beyliks",
  "belarus_",
  "brazil_",
  "central_asia_1900",
  "siam_monthon",
)

#Exclude Egypt/benchmark/duplicate stems from SVG training to prevent any leakage into Khedivate/MENA benchmarks
_SVG_EXCLUDE_TOKENS = (
  "egypt",
  "khedivate",
  "hisatlas_1913_middleeast",
  "hisatlas_1920_middleeast",
  "benchmark",
  "muqaddasi_closed",
  "_align",
  "_v2",
  "cleaned.svg",
  "_clean.svg",
  "_polygons_clean",
  "_polygons_only",
  "no_halos",
  "clean_780",
  "clean_seleucid",
)


def _canonical_svg_stem(arg0_path):
  """Normalises an SVG path to its canonical source plate stem for strict deduplication across train/eval splits."""
  base = os.path.splitext(os.path.basename(str(arg0_path)))[0].lower()
  base = re.sub(r"(_clean|_cleaned|_align|_svg|_v\d+|_blank|_colored|_de|-es|-en|-fr)$", "", base)
  base = re.sub(r"^(wrapped_|clean_|plate_)", "", base)
  #Return statement
  return base


def _extract_gt_seams(arg0_seg_id):
  """Extracts exact 2-px interior seam (`Z-2`) and land foreground mask from an integer segment ID map."""
  seg = np.asarray(arg0_seg_id, dtype=np.int32)
  fg = seg > 0
  s_h = (seg[:, :-1] != seg[:, 1:]) & (fg[:, :-1] | fg[:, 1:])
  s_v = (seg[:-1, :] != seg[1:, :]) & (fg[:-1, :] | fg[1:, :])
  seam = np.zeros_like(fg)
  seam[:, :-1] |= s_h
  seam[:, 1:] |= s_h
  seam[:-1, :] |= s_v
  seam[1:, :] |= s_v
  #Return statement
  return seam, fg


def _strip_hidden_inkscape_layers(arg0_svg_path):
  """Strips Inkscape `display:none` layers (`inkscape:groupmode="layer"`) so PyMuPDF never double-prints hidden draft/alternate-language layers."""
  try:
    tree = ET.parse(arg0_svg_path)
    root = tree.getroot()
    gmode_k = "{http://www.inkscape.org/namespaces/inkscape}groupmode"
    changed = False

    def _prune(parent):
      nonlocal changed
      for ch in list(parent):
        st = str(ch.attrib.get("style") or "").replace(" ", "").lower()
        dp = str(ch.attrib.get("display") or "").strip().lower()
        is_hid_layer = (ch.attrib.get(gmode_k) == "layer") and (("display:none" in st) or (dp == "none"))
        if is_hid_layer:
          parent.remove(ch)
          changed = True
        else:
          _prune(ch)

    _prune(root)
    if changed:
      return ET.tostring(root, encoding="utf-8", xml_declaration=True)
  except Exception:
    pass
  #Return statement
  return None


def rasterise_and_validate_svg(arg0_svg_path, arg1_max_dim=1100):
  """Converts SVG -> vector PDF via PyMuPDF, extracts exact filled-polygon GT, and validates visual alignment."""
  #Convert from parameters
  max_dim = max(512, int(arg1_max_dim))
  svg_path = str(arg0_svg_path)

  #Guard clauses
  if pymupdf is None or (not os.path.isfile(svg_path)):
    #Return statement
    return None, "missing_pymupdf_or_file"
  f_sz = os.path.getsize(svg_path)
  if f_sz > 2_800_000 or f_sz < 8_000:
    #Return statement
    return None, "size_out_of_range"
  #Fast pre-screen: skip SVGs with embedded base64 rasters (not pure vector GT!) or excessive path soup
  try:
    with open(svg_path, "rb") as fh_chk:
      raw_head = fh_chk.read(min(f_sz, 2_800_000))
    if b"data:image/" in raw_head:
      #Return statement
      return None, "embedded_raster_base64"
    if raw_head.count(b"<path") > 8000:
      #Return statement
      return None, "excessive_path_count"
  except Exception:
    #Return statement
    return None, "read_err"

  #Function body — Render SVG cleanly via PyMuPDF vector conversion (resolves full CSS, groups, viewBox, transforms; strips hidden Inkscape layers!)
  try:
    pymupdf.TOOLS.mupdf_display_errors(False)
    clean_svg_bytes = _strip_hidden_inkscape_layers(svg_path)
    doc_svg = pymupdf.open(stream=clean_svg_bytes, filetype="svg") if clean_svg_bytes is not None else pymupdf.open(svg_path)
    pdf_bytes = doc_svg.convert_to_pdf()
    doc_svg.close()
    doc = pymupdf.open("pdf", pdf_bytes)
    if len(doc) == 0:
      doc.close()
      #Return statement
      return None, "empty_pdf"
    page = doc[0]
    pw_pt, ph_pt = float(page.rect.width), float(page.rect.height)
    if min(pw_pt, ph_pt) < 16.0:
      doc.close()
      #Return statement
      return None, "tiny_page"
    scale_pt = float(max_dim) / float(max(pw_pt, ph_pt))
    mat = pymupdf.Matrix(scale_pt, scale_pt)
    pix = page.get_pixmap(matrix=mat, alpha=False)
    cw, ch = int(pix.width), int(pix.height)
    rgb_orig = np.frombuffer(pix.samples, dtype=np.uint8).reshape(ch, cw, 3).copy()
    x0_pg, y0_pg = float(page.rect.x0), float(page.rect.y0)
    #Exact PyMuPDF pixel-centre mapping (`scale_pt`, NOT `cw/pw` ceil-stretch!) in 1/16-px fixed point (`shift=4`)!
    sx = scale_pt
    sy = scale_pt
    drawings = page.get_drawings()
    doc.close()
  except Exception as exc:
    #Return statement
    return None, f"render_err:{type(exc).__name__}"

  if min(ch, cw) < 384 or len(drawings) < 6:
    #Return statement
    return None, "too_small_or_few_drawings"

  #Detect image perimeter backdrop colour first so true ocean/sea fills match exact sea hues without ever misclassifying lavender/mint/ice-white/slate-blue land provinces!
  rim_px = np.concatenate([rgb_orig[0, :], rgb_orig[-1, :], rgb_orig[:, 0], rgb_orig[:, -1]], axis=0)
  bg_rgb = tuple(int(v) for v in np.median(rim_px, axis=0))
  bg_is_blue = (bg_rgb[2] >= bg_rgb[0] + 24) and (bg_rgb[2] >= bg_rgb[1] + 6) and (bg_rgb[2] >= 185)

  #Parse filled closed vector paths vs hydrography/graticule clutter strokes vs drawn administrative border strokes
  poly_records = []
  clut_u8 = np.zeros((ch, cw), dtype=np.uint8)
  border_stroke_u8 = np.zeros((ch, cw), dtype=np.uint8)
  canvas_area = float(cw * ch)
  min_poly_a = max(200.0, 0.00024 * canvas_area)
  skipped_neutral_backdrops = []
  for d in drawings:
    t = str(d.get("type") or "")
    fill_col = d.get("fill")
    stroke_col = d.get("color")
    items = d.get("items") or []
    rect = d.get("rect")
    if rect is None:
      continue
    rw = float(rect.width) * sx
    rh = float(rect.height) * sy
    bbox_a = rw * rh
    if max(rw, rh) < 6.0:
      continue
    is_fill_poly = ("f" in t) and (fill_col is not None) and (len(fill_col) >= 3)

    pts_sub = []
    sub_rings = []
    min_pts = 3 if is_fill_poly else 2
    _FP_SCALE = 16.0  # 1/16-px subpixel precision (`shift=4` in cv2.fillPoly/polylines -> eliminates +1 px rounding bias!)

    def _to_fp(arg_x, arg_y):
      return [int(round(((float(arg_x) - x0_pg) * sx - 0.5) * _FP_SCALE)), int(round(((float(arg_y) - y0_pg) * sy - 0.5) * _FP_SCALE))]

    for it in items:
      op = it[0]
      if op == "l":
        p_a = _to_fp(it[1].x, it[1].y)
        p_b = _to_fp(it[2].x, it[2].y)
        if pts_sub and pts_sub[-1] != p_a:
          if len(pts_sub) >= min_pts:
            sub_rings.append(np.array(pts_sub, dtype=np.int32))
          pts_sub = [p_a, p_b]
        else:
          if not pts_sub:
            pts_sub.append(p_a)
          pts_sub.append(p_b)
      elif op == "c":
        p0, p1, p2, p3 = it[1], it[2], it[3], it[4]
        p_start = _to_fp(p0.x, p0.y)
        if pts_sub and pts_sub[-1] != p_start:
          if len(pts_sub) >= min_pts:
            sub_rings.append(np.array(pts_sub, dtype=np.int32))
          pts_sub = []
        #12-step cubic Bezier tessellation -> exact curved coastlines & boundaries (zero coarse 3-chord error!)
        for k_t in range(13):
          tt = float(k_t) / 12.0
          mt = 1.0 - tt
          px = (mt ** 3) * p0.x + 3.0 * (mt ** 2) * tt * p1.x + 3.0 * mt * (tt ** 2) * p2.x + (tt ** 3) * p3.x
          py = (mt ** 3) * p0.y + 3.0 * (mt ** 2) * tt * p1.y + 3.0 * mt * (tt ** 2) * p2.y + (tt ** 3) * p3.y
          pts_sub.append(_to_fp(px, py))
      elif op == "re":
        r_i = it[1]
        pa0, pa1, pa2, pa3 = _to_fp(r_i.x0, r_i.y0), _to_fp(r_i.x1, r_i.y0), _to_fp(r_i.x1, r_i.y1), _to_fp(r_i.x0, r_i.y1)
        sub_rings.append(np.array([pa0, pa1, pa2, pa3], dtype=np.int32))
    if len(pts_sub) >= min_pts:
      sub_rings.append(np.array(pts_sub, dtype=np.int32))
    if not sub_rings:
      continue

    if is_fill_poly:
      fc_rgb = tuple(int(np.clip(round(float(c) * 255.0), 0, 255)) for c in fill_col[:3])
      lum_f = 0.299 * fc_rgb[0] + 0.587 * fc_rgb[1] + 0.114 * fc_rgb[2]
      sat_f = max(fc_rgb) - min(fc_rgb)
      ring_areas = [abs(float(cv2.contourArea(rg))) / (_FP_SCALE * _FP_SCALE) for rg in sub_rings if len(rg) >= 3]
      if not ring_areas:
        continue
      max_ring_a = max(ring_areas)
      poly_a = sum(ring_areas)

      #Reject compound text-glyph `<path>` outlines (many small letter loops) & dark text fills,
      #while capturing elongated Inkscape stroke-to-path border ribbons (`type='fs'`, `len >= 26 px`, aspect `>= 2.2`) into `border_stroke_u8`!
      is_glyph_path = (max_ring_a < min_poly_a * 0.72) or ((lum_f < 135.0) and (sat_f < 26) and (max_ring_a < 1800.0))
      if is_glyph_path:
        is_border_ribbon = ("s" in t) and (lum_f < 140.0) and (sat_f < 22) and (max(rw, rh) >= 26.0) and ((max(rw, rh) / max(1.0, min(rw, rh))) >= 2.2) and (max_ring_a < 320.0)
        if is_border_ribbon:
          for rg in sub_rings:
            cv2.fillPoly(border_stroke_u8, [rg], 1, shift=4)
            cv2.polylines(border_stroke_u8, [rg], False, 1, 1, shift=4)
        else:
          for rg in sub_rings:
            cv2.fillPoly(clut_u8, [rg], 1, shift=4)
        continue
      #Reject broken-CSS solid black land fills (`malaya_1922`) and rectangular white backdrop/legend frames (KEEP white-filled territories like Karasi/Kastamonu/RSFSR!)
      if lum_f < 38.0 and sat_f < 20:
        continue
      if min(fc_rgb) >= 246 and ((poly_a > 0.78 * canvas_area) or (bbox_a > 1.0 and (poly_a / bbox_a) >= 0.88)):
        continue
      #Skip ONLY literal full-canvas backdrop rectangles (e.g. ocean/white/grey paper canvas rectangles), recording neutral backdrop RGB so matching stray islands are excluded consistently!
      if len(sub_rings) == 1 and poly_a > 0.88 * canvas_area and bbox_a > 1.0 and (poly_a / bbox_a) >= 0.94:
        if sat_f <= 8 and lum_f < 245.0:
          skipped_neutral_backdrops.append(fc_rgb)
        continue
      if skipped_neutral_backdrops and sat_f <= 8 and poly_a < 0.015 * canvas_area:
        if any(max(abs(fc_rgb[0] - sb[0]), abs(fc_rgb[1] - sb[1]), abs(fc_rgb[2] - sb[2])) <= 3 for sb in skipped_neutral_backdrops):
          continue
      #Reject small axis-aligned rectangular legend swatches/boxes (`fill_ratio >= 0.93` on a single 4-corner rectangle)
      if len(sub_rings) == 1 and poly_a < 0.035 * canvas_area and bbox_a > 1.0 and (poly_a / bbox_a) >= 0.93 and (min(rw, rh) <= 90.0):
        continue
      matches_sea_bg = bg_is_blue and (max(abs(fc_rgb[0] - bg_rgb[0]), abs(fc_rgb[1] - bg_rgb[1]), abs(fc_rgb[2] - bg_rgb[2])) <= 18)
      is_canonical_water = (
        (fc_rgb[2] >= fc_rgb[1] + 10)
        and (fc_rgb[2] >= fc_rgb[0] + 34)
        and (fc_rgb[1] >= fc_rgb[0] + 16)
        and (fc_rgb[0] <= 214)
        and (fc_rgb[1] >= 190)
        and (fc_rgb[2] >= 220)
      )
      is_ocean = matches_sea_bg or is_canonical_water
      if poly_a < min_poly_a:
        continue
      poly_records.append((poly_a, sub_rings, fc_rgb, is_ocean))
    else:
      is_blue = (stroke_col is not None) and (len(stroke_col) >= 3) and (stroke_col[2] > stroke_col[0] + 0.14)
      is_grid = (len(items) <= 2) and (max(rw, rh) > 0.30 * float(min(cw, ch))) and (min(rw, rh) < 12.0)
      if is_blue or is_grid:
        for rg in sub_rings:
          cv2.polylines(clut_u8, [rg], False, 1, 2, shift=4)
      elif (stroke_col is not None) and (len(stroke_col) >= 3) and (len(items) >= 2) and (max(rw, rh) >= 8.0):
        sc_rgb = [int(np.clip(round(float(c) * 255.0), 0, 255)) for c in stroke_col[:3]]
        lum_s = 0.299 * sc_rgb[0] + 0.587 * sc_rgb[1] + 0.114 * sc_rgb[2]
        is_red_b = (sc_rgb[0] - sc_rgb[1]) > 75 and sc_rgb[0] > 140
        is_dark_b = lum_s < 155.0 and (sc_rgb[2] <= sc_rgb[0] + 22)
        if is_dark_b or is_red_b:
          for rg in sub_rings:
            cv2.polylines(border_stroke_u8, [rg], False, 1, 1, shift=4)

  if len(poly_records) < 4:
    #Return statement
    return None, f"too_few_polys:{len(poly_records)}"

  #Paint polygons strictly in SVG painter's order (largest background land first if overlapping, keeping exact paint stack!)
  gt_seg = np.zeros((ch, cw), dtype=np.int32)
  amodal_rgb = np.full((ch, cw, 3), bg_rgb, dtype=np.uint8)

  #Sort only extreme container base-shapes (`> 45%` canvas) to the back, preserving original painter order for provinces
  containers = [r for r in poly_records if r[0] > 0.42 * canvas_area]
  provinces = [r for r in poly_records if r[0] <= 0.42 * canvas_area]
  ordered_polys = sorted(containers, key=lambda r: -r[0]) + provinces

  cur_id = 1
  for poly_a, rings_a, fc_rgb, is_sea in ordered_polys:
    if is_sea:
      for rg in rings_a:
        cv2.fillPoly(gt_seg, [rg], 0, shift=4)
        cv2.fillPoly(amodal_rgb, [rg], fc_rgb, shift=4)
    else:
      for rg in rings_a:
        cv2.fillPoly(gt_seg, [rg], cur_id, shift=4)
        cv2.fillPoly(amodal_rgb, [rg], fc_rgb, shift=4)
      cur_id += 1

  #Split disconnected MultiPolygon islands AND stroke-partitioned base containers (`>= 450 px` per sub-face!) into distinct atomic faces (`1..K`)
  #so atomic raster segmentation benchmarks match exact visually closed polygons (e.g. Belarus state borders, Central Asia red/grey overlay, Aegean islands!)
  clean_seg = np.zeros((ch, cw), dtype=np.int32)
  new_i = 1
  uniq_ids = [int(v) for v in np.unique(gt_seg) if v > 0]
  has_b_str = bool(np.any(border_stroke_u8 > 0))
  min_area_i = int(min_poly_a)
  for old_i in uniq_ids:
    om = (gt_seg == old_i).astype(np.uint8)
    if int(np.count_nonzero(om)) < min_area_i:
      continue
    nc_o, lbl_o, st_o, _ = cv2.connectedComponentsWithStats(om, connectivity=4)
    for ci_o in range(1, nc_o):
      comp_a = int(st_o[ci_o, cv2.CC_STAT_AREA])
      if comp_a < min_area_i:
        continue
      sub_m = (lbl_o == ci_o)
      if has_b_str and np.any(sub_m & (border_stroke_u8 > 0)):
        sub_int = cv2.erode(sub_m.astype(np.uint8), np.ones((3, 3), np.uint8)) > 0
        int_str = sub_int & (border_stroke_u8 > 0)
        if int(np.count_nonzero(int_str)) >= 10:
          #Dilate `sub_m & border_stroke` (including endpoints touching boundary of `sub_m`!) ONLY when stroke truly crosses interior (`int_str >= 10`)!
          k_cr = np.array([[0, 1, 0], [1, 1, 1], [0, 1, 0]], dtype=np.uint8)
          cut_wall = cv2.dilate((sub_m & (border_stroke_u8 > 0)).astype(np.uint8), k_cr) > 0
          cut_m = (sub_m & (~cut_wall)).astype(np.uint8)
          nc_s, lbl_s, st_s, _ = cv2.connectedComponentsWithStats(cut_m, connectivity=4)
          big_s = [si for si in range(1, nc_s) if int(st_s[si, cv2.CC_STAT_AREA]) >= min_area_i]
          if len(big_s) >= 2:
            loc_lbl = np.zeros((ch, cw), dtype=np.int32)
            for si in big_s:
              loc_lbl[lbl_s == si] = new_i
              new_i += 1
            #Watertight backfill of the 1-px stroke boundary pixels strictly inside `sub_m`
            unfill = sub_m & (loc_lbl == 0)
            if np.any(unfill):
              _, idx_n = ndimage.distance_transform_edt(loc_lbl == 0, return_indices=True)
              loc_lbl[unfill] = loc_lbl[idx_n[0], idx_n[1]][unfill]
            clean_seg[sub_m] = loc_lbl[sub_m]
            continue
      clean_seg[sub_m] = new_i
      new_i += 1
  #Merge literally INVISIBLE zero-stroke identical-colour SVG seam artefacts (e.g. modern Nong Bua Lamphu inside 1915 Udon Thani: `dRGB < 4.0` & `median_seam_grad < 15.0`)!
  lab_chk = cv2.cvtColor(rgb_orig, cv2.COLOR_RGB2LAB).astype(np.float32)
  gx_c = cv2.Sobel(lab_chk, cv2.CV_32F, 1, 0, ksize=3)
  gy_c = cv2.Sobel(lab_chk, cv2.CV_32F, 0, 1, ksize=3)
  grad_chk = np.sqrt(np.sum(gx_c * gx_c + gy_c * gy_c, axis=2))
  hm_i = (clean_seg[:, :-1] != clean_seg[:, 1:]) & (clean_seg[:, :-1] > 0) & (clean_seg[:, 1:] > 0)
  vm_i = (clean_seg[:-1, :] != clean_seg[1:, :]) & (clean_seg[:-1, :] > 0) & (clean_seg[1:, :] > 0)
  adj_pairs = set()
  hy_i, hx_i = np.where(hm_i)
  for y_p, x_p in zip(hy_i, hx_i):
    a_p, b_p = int(clean_seg[y_p, x_p]), int(clean_seg[y_p, x_p + 1])
    adj_pairs.add((min(a_p, b_p), max(a_p, b_p)))
  vy_i, vx_i = np.where(vm_i)
  for y_p, x_p in zip(vy_i, vx_i):
    a_p, b_p = int(clean_seg[y_p, x_p]), int(clean_seg[y_p + 1, x_p])
    adj_pairs.add((min(a_p, b_p), max(a_p, b_p)))
  par_m = {i: i for i in range(new_i)}

  def _find_p(x):
    while par_m[x] != x:
      par_m[x] = par_m[par_m[x]]
      x = par_m[x]
    return x

  merged_invis = False
  grad_max3 = cv2.dilate(grad_chk, np.ones((3, 3), np.uint8))
  rf_orig = rgb_orig.astype(np.float32)
  for a_p, b_p in sorted(adj_pairs):
    ra, rb = _find_p(a_p), _find_p(b_p)
    if ra == rb:
      continue
    ma, mb = (clean_seg == a_p), (clean_seg == b_p)
    sm_ab = ((cv2.dilate(ma.astype(np.uint8), np.ones((3, 3), np.uint8)) > 0) & mb) | ((cv2.dilate(mb.astype(np.uint8), np.ones((3, 3), np.uint8)) > 0) & ma)
    if int(sm_ab.sum()) < 2:
      continue
    med_a = np.median(rf_orig[ma], axis=0)
    med_b = np.median(rf_orig[mb], axis=0)
    drgb = float(np.linalg.norm(med_a - med_b))
    avg_ab = 0.5 * (med_a + med_b)
    avg_lum = float(0.299 * avg_ab[0] + 0.587 * avg_ab[1] + 0.114 * avg_ab[2])
    sm_rgb = rf_orig[sm_ab]
    sm_lum = 0.299 * sm_rgb[:, 0] + 0.587 * sm_rgb[:, 1] + 0.114 * sm_rgb[:, 2]
    drop_p25 = avg_lum - float(np.percentile(sm_lum, 25))
    if drgb < 5.0 and float(np.median(grad_max3[sm_ab])) < 20.0 and drop_p25 < 16.0:
      par_m[rb] = ra
      merged_invis = True
  if merged_invis:
    remap = {}
    nxt_r = 1
    out_c = np.zeros_like(clean_seg)
    for oi in range(1, new_i):
      rt = _find_p(oi)
      if rt not in remap:
        remap[rt] = nxt_r
        nxt_r += 1
      out_c[clean_seg == oi] = remap[rt]
    clean_seg = out_c
    new_i = nxt_r

  k_atomic = new_i - 1
  if k_atomic < 4 or k_atomic > 260:
    #Return statement
    return None, f"region_count_invalid:{k_atomic}"

  #Verify GT validity: (1) reasonable seam density, (2) strong alignment between GT borders and rendered SVG gradients/ink, (3) amodal colour fidelity!
  seam, fg = _extract_gt_seams(clean_seg)
  #Match amodal background colour cleanly to rendered ocean/backdrop so non-foreground pixels NEVER corrupt amodal Lab or clutter!
  if np.any(~fg):
    bg_med = np.median(rgb_orig[~fg], axis=0).astype(np.uint8)
    amodal_rgb[~fg] = bg_med
  seam_frac = float(np.mean(seam))
  fg_frac = float(np.mean(fg))
  if seam_frac < 0.004 or seam_frac > 0.14 or fg_frac < 0.14:
    #Return statement
    return None, f"density_invalid:seam={seam_frac:.4f},fg={fg_frac:.3f}"

  #Check rendered pixel alignment: gradient magnitude on GT seams must strongly exceed interior gradient magnitude!
  lab_ren = cv2.cvtColor(rgb_orig, cv2.COLOR_RGB2LAB).astype(np.float32)
  gx = cv2.Sobel(lab_ren, cv2.CV_32F, 1, 0, ksize=3)
  gy = cv2.Sobel(lab_ren, cv2.CV_32F, 0, 1, ksize=3)
  grad_m = np.sqrt(np.sum(gx * gx + gy * gy, axis=2))
  seam_d3 = cv2.dilate(seam.astype(np.uint8), np.ones((3, 3), np.uint8)) > 0
  on_seam_hit = float(np.mean(grad_m[seam_d3] >= 18.0))
  #Also check interior median colour agreement between `rgb_orig` and `amodal_rgb`
  amo_lab = cv2.cvtColor(amodal_rgb, cv2.COLOR_RGB2LAB).astype(np.float32)
  int_m = fg & (~seam_d3)
  color_mae = float(np.median(np.linalg.norm(lab_ren[int_m] - amo_lab[int_m], axis=1))) if np.any(int_m) else 99.0
  #Also verify rendered land isn't broken-CSS black (`median_land_L >= 95`)
  land_l_med = float(np.median(lab_ren[int_m, 0])) if np.any(int_m) else 0.0
  if on_seam_hit < 0.58 or color_mae > 14.0 or land_l_med < 95.0:
    #Return statement
    return None, f"alignment_fail:hit={on_seam_hit:.2f},mae={color_mae:.1f},L={land_l_med:.0f}"

  #Encode 3-state clutter cleanly: `255` = verified explicit vector glyphs/blue-rivers/grids ONLY, `128` = unexplained non-seam interior ink (IGNORE so stroke-only subadmin borders NEVER poison Z-3!), `0` = clean fill!
  diff_int = np.linalg.norm(lab_ren - amo_lab, axis=2)
  lum_drop = amo_lab[:, :, 0] - lab_ren[:, :, 0]
  ink_ambig = fg & (~seam_d3) & ((diff_int >= 32.0) | ((lum_drop >= 22.0) & (diff_int >= 18.0)))
  explicit_clut = (clut_u8 > 0) & (~seam)
  if float(np.mean(explicit_clut | (ink_ambig & (~seam)))) > 0.16:
    #Return statement
    return None, f"excessive_clutter_mismatch:{float(np.mean(explicit_clut | ink_ambig)):.3f}"
  gt_clut_tri = np.zeros((ch, cw), dtype=np.uint8)
  gt_clut_tri[ink_ambig & (~seam)] = 128
  gt_clut_tri[explicit_clut] = 255

  #Return statement
  return {
    "amodal_rgb": amodal_rgb,
    "alignment_hit": round(on_seam_hit, 3),
    "color_mae": round(color_mae, 2),
    "gt_clutter": gt_clut_tri,
    "gt_hatch": np.zeros((ch, cw), dtype=np.uint8),
    "gt_seg_id": clean_seg.astype(np.int16),
    "k_regions": k_atomic,
    "rgb": rgb_orig,
    "stem": _canonical_svg_stem(svg_path),
    "svg_path": svg_path,
  }, "ok"


def audit_and_split_workspace_svgs(arg0_out_dir=None, arg1_limit=167):
  """Scans all workspace SVGs, validates vector GT, builds strict train vs withheld-eval split, and renders visual audit sheet."""
  out_dir = str(arg0_out_dir or os.path.join(SVEA_ROOT, "tests", "diagnostics", "harbinger_benchmark", "svg_eval"))
  os.makedirs(out_dir, exist_ok=True)
  all_svgs = sorted(glob.glob(os.path.join(SVEA_ROOT, "histmap", "1.data_raw", "**", "*.svg"), recursive=True))

  seen_stems = set()
  train_svgs = []
  eval_svgs = []
  rejected = []

  for idx_f, fp in enumerate(all_svgs[:int(arg1_limit)], start=1):
    low = fp.lower()
    if any(tok in low for tok in _SVG_EXCLUDE_TOKENS):
      continue
    stem = _canonical_svg_stem(fp)
    if stem in seen_stems:
      continue
    res, reason = rasterise_and_validate_svg(fp, arg1_max_dim=960)
    if idx_f % 20 == 0 or res is not None:
      print(f"[svg-dataset] [{idx_f}/{min(len(all_svgs), int(arg1_limit))}] {stem} -> {reason}" + (f" (K={res['k_regions']} hit={res['alignment_hit']} mae={res['color_mae']})" if res is not None else ""), flush=True)
    if res is None:
      rejected.append({"path": os.path.relpath(fp, SVEA_ROOT), "reason": reason})
      continue
    seen_stems.add(stem)
    is_eval = any(w in stem for w in WITHHELD_SVG_STEMS)
    is_withheld_fam = any(tok in stem for tok in _WITHHELD_FAMILY_TOKENS)
    entry = {
      "alignment_hit": res["alignment_hit"],
      "color_mae": res["color_mae"],
      "k_regions": res["k_regions"],
      "rel_path": os.path.relpath(fp, SVEA_ROOT).replace("\\", "/"),
      "shape": list(res["rgb"].shape[:2]),
      "stem": stem,
    }
    if is_eval and len(eval_svgs) < 6:
      #Save exact frozen PNG + GT NPY + params JSON for the withheld SVG benchmark suite!
      sub_d = os.path.join(out_dir, f"svg_eval_{len(eval_svgs) + 1:02d}_{stem}")
      os.makedirs(sub_d, exist_ok=True)
      img_p = os.path.join(sub_d, "poc_input_crop.png")
      gt_p = os.path.join(sub_d, "gt_seg_id.npy")
      amo_p = os.path.join(sub_d, "amodal_gt.png")
      par_p = os.path.join(sub_d, "harbinger_params.json")
      Image.fromarray(res["rgb"]).save(img_p)
      Image.fromarray(res["amodal_rgb"]).save(amo_p)
      np.save(gt_p, res["gt_seg_id"].astype(np.int32))
      with open(par_p, "w", encoding="utf-8") as fh:
        json.dump({"pathway": "both", "locales": ["en", "de", "fr"], "stroke_segmentation": {"mode": "all"}}, fh, indent=2)
      entry["bench_id"] = f"svg_eval_{len(eval_svgs) + 1:02d}_{stem}"
      entry["image_path"] = os.path.relpath(img_p, SVEA_ROOT).replace("\\", "/")
      entry["gt_path"] = os.path.relpath(gt_p, SVEA_ROOT).replace("\\", "/")
      entry["params_path"] = os.path.relpath(par_p, SVEA_ROOT).replace("\\", "/")
      eval_svgs.append((entry, res))
    elif not is_withheld_fam:
      train_svgs.append(entry)

  #Render high-res side-by-side visual GT audit sheet for ALL withheld evaluation SVGs (`Rendered SVG | Amodal Vector GT | GT Seams Overlay`)
  sheet_rows = []
  for entry, res in eval_svgs:
    raw_im = res["rgb"]
    amo_im = res["amodal_rgb"]
    seam, _ = _extract_gt_seams(res["gt_seg_id"])
    ov = raw_im.copy()
    ov[cv2.dilate(seam.astype(np.uint8), np.ones((2, 2), np.uint8)) > 0] = (255, 20, 20)
    h_t, w_t = 320, 320
    p1 = cv2.resize(raw_im, (w_t, h_t), interpolation=cv2.INTER_AREA)
    p2 = cv2.resize(amo_im, (w_t, h_t), interpolation=cv2.INTER_AREA)
    p3 = cv2.resize(ov, (w_t, h_t), interpolation=cv2.INTER_AREA)
    row = np.hstack([p1, p2, p3])
    lbl = f"{entry['bench_id']} | K={entry['k_regions']} hit={entry['alignment_hit']} mae={entry['color_mae']}"
    cv2.putText(row, lbl, (8, 22), cv2.FONT_HERSHEY_SIMPLEX, 0.55, (255, 255, 255), 3, cv2.LINE_AA)
    cv2.putText(row, lbl, (8, 22), cv2.FONT_HERSHEY_SIMPLEX, 0.55, (20, 20, 20), 1, cv2.LINE_AA)
    sheet_rows.append(row)

  sheet_path = os.path.join(out_dir, "svg_eval_gt_audit.png")
  if sheet_rows:
    cv2.imwrite(sheet_path, cv2.cvtColor(np.vstack(sheet_rows), cv2.COLOR_RGB2BGR))

  manifest = {
    "eval_svgs": [e for e, _ in eval_svgs],
    "rejected_count": len(rejected),
    "rejected_sample": rejected[:25],
    "train_svgs": train_svgs,
    "withheld_stems": list(WITHHELD_SVG_STEMS),
  }
  with open(DEFAULT_MANIFEST_PATH, "w", encoding="utf-8") as fh:
    json.dump(manifest, fh, indent=2)

  print(f"[svg-dataset] Validated {len(train_svgs)} TRAIN SVGs + {len(eval_svgs)} WITHHELD EVAL SVGs ({len(rejected)} rejected). Audit sheet -> {sheet_path}", flush=True)
  #Return statement
  return manifest


if __name__ == "__main__":
  audit_and_split_workspace_svgs()
