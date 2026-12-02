"""Builds the VLM-supervised 256-sample (64+64 synth, 64+64 real 16x4) CartoSegNet ground-truth corpus."""

import argparse
import glob
import json
import math
import os
import re
import subprocess
import sys
import time
import urllib.parse
import urllib.request

import cv2
import numpy as np
from PIL import Image, ImageDraw, ImageFont
Image.MAX_IMAGE_PIXELS = None
import pyproj
from scipy import ndimage, optimize
from shapely.geometry import box, shape
from shapely.ops import unary_union

TRACE_DIR = os.path.dirname(os.path.abspath(__file__))
SVEA_ROOT = os.path.abspath(os.path.join(TRACE_DIR, "../../../../.."))
if TRACE_DIR not in sys.path:
  sys.path.insert(0, TRACE_DIR)

import train_cartosegnet as tc  # noqa: E402

CORPUS_DIR = os.path.join(SVEA_ROOT, "histmap/1.data_raw/population_regional/_shared/harbinger_gt_corpus")
GIS_CACHE = os.path.join(SVEA_ROOT, "histmap/1.data_raw/population_regional/CENTAUR/_shared/_gis_cache")
REG_ROOT = os.path.join(SVEA_ROOT, "histmap/1.data_raw/population_regional")
UA_WIKI = "SVEA-CartoSegNet-Research/1.0 (https://confoederatio.org)"
UA_WEB = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36"

# Mainland/contiguous target windows so distant overseas territories don't distort bbox or aspect ratio
TARGETS = {
  "Italy": ("admin1", "ITA", (6.3, 36.4, 18.8, 47.3)),
  "Germany": ("admin1", "DEU", (5.6, 47.1, 15.3, 55.2)),
  "France": ("admin1", "FRA", (-5.2, 41.2, 9.8, 51.3)),
  "Spain": ("admin1", "ESP", (-9.6, 35.8, 4.5, 44.0)),
  "Poland": ("admin1", "POL", (14.0, 48.8, 24.4, 55.0)),
  "Switzerland": ("admin1", "CHE", (5.8, 45.7, 10.7, 47.9)),
  "Austria": ("admin1", "AUT", (9.4, 46.3, 17.3, 49.1)),
  "Netherlands": ("admin1", "NLD", (3.2, 50.7, 7.3, 53.7)),
  "Belgium": ("admin1", "BEL", (2.4, 49.4, 6.5, 51.6)),
  "Greece": ("admin1", "GRC", (19.2, 34.7, 29.7, 41.9)),
  "Portugal": ("admin1", "PRT", (-9.7, 36.8, -6.0, 42.3)),
  "Sweden": ("admin1", "SWE", (10.8, 55.2, 24.3, 69.2)),
  "Norway": ("admin1", "NOR", (4.4, 57.8, 31.3, 71.3)),
  "Finland": ("admin1", "FIN", (19.5, 59.7, 31.7, 70.2)),
  "Romania": ("admin1", "ROU", (20.1, 43.5, 29.8, 48.4)),
  "Hungary": ("admin1", "HUN", (16.0, 45.6, 23.0, 48.7)),
  "Ukraine": ("admin1", "UKR", (22.0, 44.2, 40.4, 52.5)),
  "United Kingdom": ("admin1", "GBR", (-8.3, 49.8, 2.0, 59.0)),
  "Ireland": ("admin1", "IRL", (-10.8, 51.3, -5.8, 55.5)),
  "Japan": ("admin1", "JPN", (129.0, 30.8, 145.8, 45.7)),
  "South Korea": ("admin1", "KOR", (125.6, 33.1, 129.7, 38.7)),
  "China": ("admin1", "CHN", (73.4, 18.0, 135.2, 53.7)),
  "India": ("admin1", "IND", (68.0, 6.6, 97.6, 35.6)),
  "Turkey": ("admin1", "TUR", (25.8, 35.7, 45.0, 42.2)),
  "Iran": ("admin1", "IRN", (44.0, 25.0, 63.5, 39.9)),
  "Thailand": ("admin1", "THA", (97.2, 5.5, 105.8, 20.6)),
  "Vietnam": ("admin1", "VNM", (102.0, 8.4, 109.6, 23.5)),
  "Pakistan": ("admin1", "PAK", (60.8, 23.6, 77.9, 37.2)),
  "United States": ("admin1", "USA", (-125.2, 24.4, -66.8, 49.5)),
  "Brazil": ("admin1", "BRA", (-74.2, -33.9, -34.6, 5.4)),
  "Mexico": ("admin1", "MEX", (-117.3, 14.4, -86.6, 32.8)),
  "Argentina": ("admin1", "ARG", (-73.7, -55.2, -53.5, -21.7)),
  "Colombia": ("admin1", "COL", (-79.2, -4.3, -66.8, 12.6)),
  "Peru": ("admin1", "PER", (-81.5, -18.5, -68.5, 0.1)),
  "Bolivia": ("admin1", "BOL", (-69.8, -23.0, -57.4, -9.6)),
  "Venezuela": ("admin1", "VEN", (-73.5, 0.5, -59.7, 12.3)),
  "Canada": ("admin1", "CAN", (-141.2, 41.6, -52.5, 72.0)),
  "Nigeria": ("admin1", "NGA", (2.6, 4.1, 14.8, 14.0)),
  "South Africa": ("admin1", "ZAF", (16.3, -34.9, 33.0, -22.0)),
  "Egypt": ("admin1", "EGY", (24.6, 21.9, 37.0, 31.8)),
  "Morocco": ("admin1", "MAR", (-13.3, 27.5, -0.9, 36.0)),
  "Algeria": ("admin1", "DZA", (-8.8, 18.8, 12.1, 37.2)),
  "Ethiopia": ("admin1", "ETH", (32.9, 3.3, 48.1, 15.0)),
  "Kenya": ("admin1", "KEN", (33.8, -4.8, 42.0, 5.1)),
  "Australia": ("admin1", "AUS", (112.8, -43.8, 153.8, -10.5)),
  "New Zealand": ("admin1", "NZL", (166.3, -47.4, 178.7, -34.3)),
  "Europe": ("admin0", None, (-11.0, 35.0, 32.0, 62.0)),
  "Africa": ("admin0", None, (-18.5, -35.5, 52.0, 37.6)),
  "South America": ("admin0", None, (-82.0, -56.0, -34.5, 13.0)),
  "West Africa": ("admin0", None, (-17.8, 4.0, 16.0, 26.0)),
  "East Africa": ("admin0", None, (28.0, -12.0, 51.8, 18.0)),
  "Balkans": ("admin0", None, (13.3, 35.0, 29.8, 48.3)),
  "Middle East": ("admin0", None, (25.5, 12.0, 63.5, 42.5)),
  "Southeast Asia": ("admin0", None, (92.0, -11.0, 141.0, 28.5)),
}


def _fetch_bytes(arg0_url, arg1_ua=UA_WEB, arg2_timeout=12):
  """Polite HTTP GET returning raw bytes or None cleanly without bypassing any gate."""
  for attempt in range(2):
    try:
      req = urllib.request.Request(arg0_url, headers={"User-Agent": arg1_ua})
      with urllib.request.urlopen(req, timeout=arg2_timeout) as resp:
        ct = str(resp.headers.get("Content-Type") or "").lower()
        data = resp.read(28 * 1024 * 1024)
        return data, ct
    except Exception:
      time.sleep(0.35 * (attempt + 1))
  return None, ""


def _load_ne_vectors():
  """Loads Natural Earth 10m Admin-0 & Admin-1 geometries grouped for fast lookup."""
  adm0_p = os.path.join(GIS_CACHE, "ne_10m_admin_0_countries.geojson")
  adm1_p = os.path.join(GIS_CACHE, "ne_10m_admin_1_states_provinces.geojson")
  by_iso_a1 = {}
  adm0_list = []

  with open(adm1_p, "r", encoding="utf-8-sig") as fh:
    for i, ft in enumerate(json.load(fh).get("features") or []):
      props = ft.get("properties") or {}
      iso = str(props.get("adm0_a3") or "").upper()
      nm = str(props.get("name") or props.get("name_en") or f"Prov_{i}")[:28]
      try:
        g = shape(ft["geometry"])
        if not g.is_empty:
          by_iso_a1.setdefault(iso, []).append((g, nm))
      except Exception:
        continue

  with open(adm0_p, "r", encoding="utf-8-sig") as fh:
    for i, ft in enumerate(json.load(fh).get("features") or []):
      props = ft.get("properties") or {}
      nm = str(props.get("ADMIN") or props.get("NAME") or f"Country_{i}")[:28]
      try:
        g = shape(ft["geometry"])
        if not g.is_empty:
          adm0_list.append((g, nm))
      except Exception:
        continue
  return by_iso_a1, adm0_list


def _get_target_polys(arg0_key, arg1_a1, arg2_a0):
  """Returns clipped shapely polygons + mainland lon/lat bbox for TARGETS key."""
  lvl, iso, bbox_ll = TARGETS[arg0_key]
  clip = box(*bbox_ll)
  pool = arg1_a1.get(iso, []) if lvl == "admin1" else arg2_a0
  out = []
  for g, nm in pool:
    if not g.intersects(clip):
      continue
    gc = g.intersection(clip)
    if not gc.is_empty and gc.area > 0.005:
      out.append((gc, nm))
  return out, bbox_ll


def _trim_outer_margin(arg0_rgb):
  """Trims uniform border margins while returning `(cropped_rgb, y0, x0)`."""
  gray = cv2.cvtColor(arg0_rgb, cv2.COLOR_RGB2GRAY)
  bg = float(np.median(np.concatenate([gray[0, :], gray[-1, :], gray[:, 0], gray[:, -1]])))
  diff = np.abs(gray.astype(np.float32) - bg) > 10.0
  #Require column/row density >= 2% to strip frame borders cleanly
  rows_ok = np.where(np.mean(diff, axis=1) > 0.015)[0]
  cols_ok = np.where(np.mean(diff, axis=0) > 0.015)[0]
  if len(rows_ok) < 200 or len(cols_ok) < 200:
    return arg0_rgb, 0, 0
  y0, y1 = max(0, int(rows_ok[0]) - 2), min(arg0_rgb.shape[0], int(rows_ok[-1]) + 3)
  x0, x1 = max(0, int(cols_ok[0]) - 2), min(arg0_rgb.shape[1], int(cols_ok[-1]) + 3)
  return arg0_rgb[y0:y1, x0:x1], y0, x0


def _rasterise_aligned_polys(arg0_polys_xy, arg1_h, arg2_w, arg3_pts_fn):
  """Rasterises transformed polygons cleanly into `(H, W)` int32 mask + boundary edges."""
  gt = np.zeros((arg1_h, arg2_w), dtype=np.int32)
  names = {}
  sorted_p = sorted(arg0_polys_xy, key=lambda x: -float(x[0].area))
  uid = 0
  for g, nm in sorted_p:
    uid += 1
    names[uid] = nm
    parts = [g] if g.geom_type == "Polygon" else (list(g.geoms) if g.geom_type == "MultiPolygon" else [])
    for poly in parts:
      ext = np.asarray(poly.exterior.coords, dtype=np.float64)
      if len(ext) < 3:
        continue
      px, py = arg3_pts_fn(ext[:, 0], ext[:, 1])
      ring = np.column_stack([np.round(px).astype(np.int32), np.round(py).astype(np.int32)]).reshape((-1, 1, 2))
      cv2.fillPoly(gt, [ring], uid)
      for hole in poly.interiors:
        hp = np.asarray(hole.coords, dtype=np.float64)
        hx, hy = arg3_pts_fn(hp[:, 0], hp[:, 1])
        hr = np.column_stack([np.round(hx).astype(np.int32), np.round(hy).astype(np.int32)]).reshape((-1, 1, 2))
        cv2.fillPoly(gt, [hr], 0)
  return gt, names


def align_and_crop_real_map(arg0_img_rgb, arg1_polys, arg2_bbox_ll, arg3_proj_hint=None):
  """Multi-projection coarse-to-fine alignment + tight info-dense framing for web/Rumsey/PCL/local maps."""
  rgb_trim, _, _ = _trim_outer_margin(arg0_img_rgb)
  th, tw = rgb_trim.shape[:2]
  if min(th, tw) < 380:
    return None

  #Extract structural cartographic edge map (chromatic grad + blackhat ink + Canny)
  lab = cv2.cvtColor(rgb_trim, cv2.COLOR_RGB2LAB).astype(np.float32)
  gx = cv2.Sobel(lab[:, :, 1:], cv2.CV_32F, 1, 0, ksize=3)
  gy = cv2.Sobel(lab[:, :, 1:], cv2.CV_32F, 0, 1, ksize=3)
  gmag = np.sqrt(np.sum(gx * gx + gy * gy, axis=2))
  gray = cv2.cvtColor(rgb_trim, cv2.COLOR_RGB2GRAY)
  bh = cv2.morphologyEx(gray, cv2.MORPH_BLACKHAT, cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (5, 5)))
  e_img = (gmag > 14.0) | (bh > 22) | (cv2.Canny(gray, 55, 145) > 0)
  edt = ndimage.distance_transform_edt(~e_img)

  lon0, lat0, lon1, lat1 = arg2_bbox_ll
  cx, cy = 0.5 * (lon0 + lon1), 0.5 * (lat0 + lat1)
  projs = [arg3_proj_hint] if arg3_proj_hint else ["lcc", "merc", "eqc"]

  #Foreground mask of non-background pixels for fast candidate bbox init
  bg_rgb = np.median(np.vstack([rgb_trim[0], rgb_trim[-1], rgb_trim[:, 0], rgb_trim[:, -1]]), axis=0)
  fg_m = (np.linalg.norm(rgb_trim.astype(np.float32) - bg_rgb[None, None, :], axis=2) > 16.0).astype(np.uint8)
  ys_f, xs_f = np.where(fg_m > 0)
  fg_box = (int(np.percentile(xs_f, 3)), int(np.percentile(ys_f, 3)), int(np.percentile(xs_f, 97)), int(np.percentile(ys_f, 97))) if len(xs_f) > 500 else (int(0.05 * tw), int(0.05 * th), int(0.95 * tw), int(0.95 * th))

  #Edge template on working 320px proxy for global surround-context search (CIA/PCL/Rumsey!)
  s_work = 320.0 / float(max(th, tw))
  wh, ww = max(64, int(round(th * s_work))), max(64, int(round(tw * s_work)))
  e_work = cv2.GaussianBlur(cv2.resize(e_img.astype(np.float32), (ww, wh), interpolation=cv2.INTER_AREA), (5, 5), 1.2)

  best = None
  for pname in projs:
    tr = tc._build_projection_transformer(pname, cx, cy, lat0 + 0.25 * (lat1 - lat0), lat0 + 0.75 * (lat1 - lat0))
    proj_polys = []
    xs_all, ys_all = [], []
    #Sample outer + interior boundary points in projected coordinates
    out_pts_x, out_pts_y, int_pts_x, int_pts_y = [], [], [], []
    union_g = unary_union([p[0] for p in arg1_polys])
    for g, nm in arg1_polys:
      parts = [g] if g.geom_type == "Polygon" else (list(g.geoms) if g.geom_type == "MultiPolygon" else [])
      new_parts = []
      for poly in parts:
        c = np.asarray(poly.exterior.coords, dtype=np.float64)
        px, py = tr.transform(c[:, 0], c[:, 1])
        px, py = np.asarray(px), np.asarray(py)
        if not (np.all(np.isfinite(px)) and np.all(np.isfinite(py))):
          continue
        #Flip y upward->image downward by negating y cleanly
        py = -py
        xs_all.extend([float(np.min(px)), float(np.max(px))])
        ys_all.extend([float(np.min(py)), float(np.max(py))])
        #Decimate sample boundary points to ~250 outer + 350 interior total per map
        step = max(1, len(px) // 24)
        for k in range(0, len(px), step):
          int_pts_x.append(float(px[k]))
          int_pts_y.append(float(py[k]))
        from shapely.geometry import Polygon as ShPoly
        new_parts.append(ShPoly(np.column_stack([px, py])))
      if new_parts:
        from shapely.geometry import MultiPolygon as ShMP
        proj_polys.append((new_parts[0] if len(new_parts) == 1 else ShMP(new_parts), nm))
    if len(proj_polys) < 3 or not xs_all:
      continue

    vx0, vx1 = min(xs_all), max(xs_all)
    vy0, vy1 = min(ys_all), max(ys_all)
    vw = max(1e-3, vx1 - vx0)
    vh = max(1e-3, vy1 - vy0)
    #Normalise projected vectors to [0, 1] x [0, vh/vw]
    nv_h = vh / vw
    s_pts_x = (np.asarray(int_pts_x, dtype=np.float64) - vx0) / vw
    s_pts_y = (np.asarray(int_pts_y, dtype=np.float64) - vy0) / vw

    #Candidate init 1: foreground bbox fit
    fw = max(60.0, float(fg_box[2] - fg_box[0]))
    fh_b = max(60.0, float(fg_box[3] - fg_box[1]))
    sc_fg = min(fw / 1.0, fh_b / max(1e-4, nv_h))
    inits = [(fg_box[0] + 0.5 * (fw - sc_fg), fg_box[1] + 0.5 * (fh_b - sc_fg * nv_h), sc_fg, sc_fg, 0.0)]

    #Candidate init 2: multi-scale chamfer / NCC edge-template search for surrounded CIA/Rumsey maps
    if len(s_pts_x) > 30:
      best_ncc = (-1e9, inits[0])
      for sc_rel in (0.45, 0.60, 0.74, 0.86, 0.96):
        sc_w = min(ww / 1.0, wh / max(1e-4, nv_h)) * sc_rel
        tw_tpl, th_tpl = max(16, int(round(sc_w))), max(16, int(round(sc_w * nv_h)))
        if tw_tpl >= ww - 2 or th_tpl >= wh - 2:
          continue
        tpl = np.zeros((th_tpl, tw_tpl), dtype=np.float32)
        txs = np.clip(np.round(s_pts_x * (tw_tpl - 1)).astype(np.int32), 0, tw_tpl - 1)
        tys = np.clip(np.round((s_pts_y / max(1e-4, nv_h)) * (th_tpl - 1)).astype(np.int32), 0, th_tpl - 1)
        tpl[tys, txs] = 1.0
        tpl = cv2.GaussianBlur(tpl, (3, 3), 0.8)
        res = cv2.matchTemplate(e_work, tpl, cv2.TM_CCOEFF_NORMED)
        _, max_v, _, max_loc = cv2.minMaxLoc(res)
        if max_v > best_ncc[0]:
          init_sc = (tw_tpl / float(ww)) * float(tw)
          best_ncc = (max_v, ((max_loc[0] / float(ww)) * tw, (max_loc[1] / float(wh)) * th, init_sc, init_sc, 0.0))
      inits.append(best_ncc[1])

    def _obj(p):
      ox, oy, sx, sy, rot = p
      if sx < tw * 0.20 or sy < th * 0.20 or sx > tw * 1.45 or sy > th * 1.45 or abs(rot) > 0.22:
        return 999.0
      cr, sr = math.cos(rot), math.sin(rot)
      dx = s_pts_x - 0.5
      dy = s_pts_y - 0.5 * nv_h
      ix = ox + 0.5 * sx + (dx * sx) * cr - (dy * sy) * sr
      iy = oy + 0.5 * sy * nv_h + (dx * sx) * sr + (dy * sy) * cr
      oob = np.mean((ix < 0) | (ix >= tw - 1) | (iy < 0) | (iy >= th - 1))
      xc = np.clip(np.round(ix).astype(np.int32), 0, tw - 1)
      yc = np.clip(np.round(iy).astype(np.int32), 0, th - 1)
      return float(np.mean(np.minimum(edt[yc, xc], 14.0))) + 18.0 * float(oob)

    best_p, best_loss = inits[0], _obj(inits[0])
    for ini in inits:
      res_opt = optimize.minimize(_obj, np.array(ini, dtype=np.float64), method="Powell", options={"maxiter": 140, "ftol": 1e-2})
      if float(res_opt.fun) < best_loss:
        best_loss = float(res_opt.fun)
        best_p = tuple(res_opt.x.tolist())

    ox, oy, sx, sy, rot = best_p
    cr, sr = math.cos(rot), math.sin(rot)
    def _tf_px(arg_x, arg_y):
      nx = (np.asarray(arg_x, dtype=np.float64) - vx0) / vw - 0.5
      ny = (np.asarray(arg_y, dtype=np.float64) - vy0) / vw - 0.5 * nv_h
      return ox + 0.5 * sx + (nx * sx) * cr - (ny * sy) * sr, oy + 0.5 * sy * nv_h + (nx * sx) * sr + (ny * sy) * cr

    gt_full, names_full = _rasterise_aligned_polys(proj_polys, th, tw, _tf_px)
    land = gt_full > 0
    if int(np.count_nonzero(land)) < 0.08 * th * tw:
      continue
    #Compute strict interior + outer political edge recall within 3 px against e_img
    b_int = np.zeros((th, tw), dtype=bool)
    b_int[:, :-1] |= (gt_full[:, :-1] != gt_full[:, 1:]) & (gt_full[:, :-1] > 0) & (gt_full[:, 1:] > 0)
    b_int[:-1, :] |= (gt_full[:-1, :] != gt_full[1:, :]) & (gt_full[:-1, :] > 0) & (gt_full[1:, :] > 0)
    b_all = b_int.copy()
    b_all[:, :-1] |= (gt_full[:, :-1] > 0) != (gt_full[:, 1:] > 0)
    b_all[:-1, :] |= (gt_full[:-1, :] > 0) != (gt_full[1:, :] > 0)
    int_m = float(np.mean(edt[b_int] <= 3.0)) if np.count_nonzero(b_int) >= 40 else 1.0
    all_m = float(np.mean(edt[b_all] <= 3.0)) if np.count_nonzero(b_all) >= 40 else 0.0
    score_comb = 0.60 * int_m + 0.40 * all_m
    if best is None or score_comb > best[0]:
      best = (score_comb, int_m, all_m, pname, rgb_trim, gt_full, names_full)

  if best is None:
    return None
  _, int_m, all_m, pname, rgb_c, gt_c, names_c = best
  if all_m < 0.48 or int_m < 0.36:
    return None

  #Tight information-density framing around active aligned polygons (+6% pad) + aspect [0.55, 1.85]
  ys_a, xs_a = np.where(gt_c > 0)
  if len(ys_a) < 500:
    return None
  y0, y1 = int(ys_a.min()), int(ys_a.max()) + 1
  x0, x1 = int(xs_a.min()), int(xs_a.max()) + 1
  bh_p, bw_p = y1 - y0, x1 - x0
  pad_y = max(12, int(round(0.06 * bh_p)))
  pad_x = max(12, int(round(0.06 * bw_p)))
  y0, y1 = max(0, y0 - pad_y), min(rgb_c.shape[0], y1 + pad_y)
  x0, x1 = max(0, x0 - pad_x), min(rgb_c.shape[1], x1 + pad_x)
  ch_c, cw_c = y1 - y0, x1 - x0
  asp = float(cw_c) / max(1.0, float(ch_c))
  if asp < 0.55:
    need_w = int(round(0.58 * ch_c)) - cw_c
    x0 = max(0, x0 - need_w // 2)
    x1 = min(rgb_c.shape[1], x0 + int(round(0.58 * ch_c)))
  elif asp > 1.85:
    need_h = int(round(cw_c / 1.80)) - ch_c
    y0 = max(0, y0 - need_h // 2)
    y1 = min(rgb_c.shape[0], y0 + int(round(cw_c / 1.80)))

  rgb_fin = rgb_c[y0:y1, x0:x1]
  gt_fin = gt_c[y0:y1, x0:x1]
  fh_f, fw_f = rgb_fin.shape[:2]
  if min(fh_f, fw_f) < 360 or float(fw_f) / max(1.0, float(fh_f)) < 0.48 or float(fw_f) / max(1.0, float(fh_f)) > 2.05:
    return None

  #Normalise long side to max 1024 px cleanly (never upscale)
  if max(fh_f, fw_f) > 1024:
    sc = 1024.0 / float(max(fh_f, fw_f))
    nw, nh = int(round(fw_f * sc)), int(round(fh_f * sc))
    rgb_fin = cv2.resize(rgb_fin, (nw, nh), interpolation=cv2.INTER_AREA)
    gt_fin = cv2.resize(gt_fin.astype(np.int32), (nw, nh), interpolation=cv2.INTER_NEAREST)

  uniq = [int(v) for v in np.unique(gt_fin) if v > 0 and int(np.count_nonzero(gt_fin == v)) >= 250]
  if len(uniq) < 3:
    return None
  gt_clean = np.zeros_like(gt_fin)
  names_clean = {}
  for ni, oi in enumerate(uniq, start=1):
    gt_clean[gt_fin == oi] = ni
    names_clean[ni] = names_c.get(oi, f"Prov_{ni}")

  #Detect if substantial surrounding land landmass exists outside gt_clean (e.g. CIA/Rumsey surrounded countries)
  has_unruled = float(np.mean(gt_clean == 0)) > 0.30 and (np.mean(np.std(rgb_fin[gt_clean == 0], axis=1)) > 8.0 if np.any(gt_clean == 0) else False)
  return rgb_fin, gt_clean, names_clean, {
    "all_match_3px": round(all_m, 4),
    "has_unruled_exterior": bool(has_unruled),
    "interior_match_3px": round(int_m, 4),
    "proj": pname,
  }


def _render_slippy_mosaic(arg0_target_key, arg1_server_name, arg2_tpl_url, arg3_a1, arg4_a0):
  """Renders exact EPSG:3857 Web-Mercator Google-Maps-style tile mosaic aligned mathematically to NE-10m."""
  polys, bbox_ll = _get_target_polys(arg0_target_key, arg3_a1, arg4_a0)
  if len(polys) < 3:
    return None
  lon0, lat0, lon1, lat1 = bbox_ll
  tr = pyproj.Transformer.from_crs("EPSG:4326", "EPSG:3857", always_xy=True)

  def _ll2px(arg_lon, arg_lat, arg_z):
    n = 2.0 ** arg_z
    tx = (arg_lon + 180.0) / 360.0 * n * 256.0
    lat_r = math.radians(max(-85.0, min(85.0, arg_lat)))
    ty = (1.0 - math.asinh(math.tan(lat_r)) / math.pi) / 2.0 * n * 256.0
    return tx, ty

  #Pick zoom where target span fits cleanly inside 640..1024 px
  zoom = 5
  for z in range(4, 9):
    px0, py1 = _ll2px(lon0, lat0, z)
    px1, py0 = _ll2px(lon1, lat1, z)
    if 520 <= max(px1 - px0, py1 - py0) <= 1450:
      zoom = z
      break
  px0, py1 = _ll2px(lon0, lat0, zoom)
  px1, py0 = _ll2px(lon1, lat1, zoom)
  tx0, tx1 = int(math.floor(px0 / 256.0)), int(math.floor(px1 / 256.0))
  ty0, ty1 = int(math.floor(py0 / 256.0)), int(math.floor(py1 / 256.0))
  if (tx1 - tx0 + 1) * (ty1 - ty0 + 1) > 25:
    return None

  mosaic = Image.new("RGB", ((tx1 - tx0 + 1) * 256, (ty1 - ty0 + 1) * 256))
  ok_tiles = 0
  for ty in range(ty0, ty1 + 1):
    for tx in range(tx0, tx1 + 1):
      u = arg2_tpl_url.format(z=zoom, x=tx, y=ty)
      data, _ = _fetch_bytes(u, arg1_ua=UA_WIKI, arg2_timeout=8)
      if not data:
        continue
      try:
        from io import BytesIO
        tile_im = Image.open(BytesIO(data)).convert("RGB")
        mosaic.paste(tile_im, ((tx - tx0) * 256, (ty - ty0) * 256))
        ok_tiles += 1
      except Exception:
        continue
  if ok_tiles < (tx1 - tx0 + 1) * (ty1 - ty0 + 1) * 0.7:
    return None

  ox0 = int(round(px0 - tx0 * 256.0))
  oy0 = int(round(py0 - ty0 * 256.0))
  ox1 = int(round(px1 - tx0 * 256.0))
  oy1 = int(round(py1 - ty0 * 256.0))
  crop_rgb = np.array(mosaic, dtype=np.uint8)[max(0, oy0):oy1, max(0, ox0):ox1]
  ch, cw = crop_rgb.shape[:2]
  if min(ch, cw) < 380 or float(cw) / max(1, ch) < 0.50 or float(cw) / max(1, ch) > 2.0:
    return None

  def _tf_ll(arg_x, arg_y):
    n = 2.0 ** zoom
    lx = np.asarray(arg_x, dtype=np.float64)
    ly = np.clip(np.asarray(arg_y, dtype=np.float64), -85.0, 85.0)
    gx = (lx + 180.0) / 360.0 * n * 256.0 - tx0 * 256.0 - max(0, ox0)
    gy = (1.0 - np.arcsinh(np.tan(np.radians(ly))) / math.pi) / 2.0 * n * 256.0 - ty0 * 256.0 - max(0, oy0)
    return gx, gy

  gt_m, names_m = _rasterise_aligned_polys(polys, ch, cw, _tf_ll)
  if max(ch, cw) > 1024:
    sc = 1024.0 / float(max(ch, cw))
    nw, nh = int(round(cw * sc)), int(round(ch * sc))
    crop_rgb = cv2.resize(crop_rgb, (nw, nh), interpolation=cv2.INTER_AREA)
    gt_m = cv2.resize(gt_m.astype(np.int32), (nw, nh), interpolation=cv2.INTER_NEAREST)

  uniq = [int(v) for v in np.unique(gt_m) if v > 0 and int(np.count_nonzero(gt_m == v)) >= 250]
  if len(uniq) < 3:
    return None
  gt_c = np.zeros_like(gt_m)
  names_c = {}
  for ni, oi in enumerate(uniq, start=1):
    gt_c[gt_m == oi] = ni
    names_c[ni] = names_m.get(oi, f"Prov_{ni}")
  return crop_rgb, gt_c, names_c, {
    "all_match_3px": 1.0,
    "has_unruled_exterior": bool(float(np.mean(gt_c == 0)) > 0.25),
    "interior_match_3px": 1.0,
    "proj": f"merc_{arg1_server_name}_z{zoom}",
  }


def _harvest_wikimedia(arg0_query, arg1_exclude_terms, arg2_limit=5):
  """Searches Wikimedia Commons API and returns `[(title, thumb_url)]`."""
  q = urllib.parse.quote_plus(arg0_query)
  api = f"https://commons.wikimedia.org/w/api.php?action=query&list=search&srsearch={q}+filetype:bitmap&srnamespace=6&srlimit={arg2_limit}&format=json"
  raw, _ = _fetch_bytes(api, arg1_ua=UA_WIKI, arg2_timeout=10)
  if not raw:
    return []
  try:
    titles = [x["title"] for x in json.loads(raw.decode("utf-8")).get("query", {}).get("search", [])]
  except Exception:
    return []
  out = []
  for t in titles:
    tl = t.lower()
    if any(tl.endswith(ext) for ext in (".svg", ".gif", ".tif", ".tiff")):
      continue
    if any(ex in tl for ex in arg1_exclude_terms):
      continue
    info_u = f"https://commons.wikimedia.org/w/api.php?action=query&titles={urllib.parse.quote(t)}&prop=imageinfo&iiprop=url|size&iiurlwidth=1280&format=json"
    iraw, _ = _fetch_bytes(info_u, arg1_ua=UA_WIKI, arg2_timeout=10)
    if not iraw:
      continue
    try:
      pages = json.loads(iraw.decode("utf-8")).get("query", {}).get("pages", {})
      for pg in pages.values():
        ii = (pg.get("imageinfo") or [{}])[0]
        u = ii.get("thumburl") or ii.get("url") or ""
        w = int(ii.get("thumbwidth") or ii.get("width") or 0)
        h = int(ii.get("thumbheight") or ii.get("height") or 0)
        if u and min(w, h) >= 480:
          out.append((t, u))
    except Exception:
      continue
    time.sleep(0.22)
  return out


def _ingest_local_svea(arg0_a1, arg1_a0):
  """Builds clean high-res local SVEA candidates (re-warped historical plates+traced_geojson + Africa Research maps)."""
  candidates = []
  hr_cache = os.path.join(CORPUS_DIR, "local_hr_cache")
  os.makedirs(hr_cache, exist_ok=True)
  warp_py = os.path.join(TRACE_DIR, "gcp_georef_warp.py")

  #Exact verified + traced regional plate pairs: `(region, id, raw_or_warped, gcp_json, geojson, style_tag)`
  explicit_pairs = [
    ("AUSTRAL", "aus_1836", r"AUSTRAL\_shared\subadmin_hgis\raw_sources\plates\aus_1836_02_19.png", r"AUSTRAL\_shared\subadmin_hgis\georef\gcps_aus_1836_02_19.json", r"AUSTRAL\_shared\subadmin_hgis\parsed\traced_aus_1836.geojson", "historical_colonial"),
    ("AUSTRAL", "aus_1859", r"AUSTRAL\_shared\subadmin_hgis\raw_sources\plates\aus_1859_06_06.png", r"AUSTRAL\_shared\subadmin_hgis\georef\gcps_aus_1859_06_06.json", r"AUSTRAL\_shared\subadmin_hgis\parsed\traced_aus_1859.geojson", "historical_colonial"),
    ("AUSTRAL", "nz_maori_1800", r"AUSTRAL\_shared\subadmin_hgis\raw_sources\plates\nz_maori_tribes_1800.jpg", r"AUSTRAL\_shared\subadmin_hgis\georef\gcps_nz_maori_tribes_1800.json", r"AUSTRAL\_shared\subadmin_hgis\parsed\traced_nz_maori_rohe_1800.geojson", "historical_engraved"),
    ("AUSTRAL", "nz_1852", r"AUSTRAL\_shared\subadmin_hgis\raw_sources\plates\nz_provinces_1852.png", r"AUSTRAL\_shared\subadmin_hgis\georef\gcps_nz_provinces_1852.json", r"AUSTRAL\_shared\subadmin_hgis\parsed\traced_nz_provinces_1852.geojson", "historical_pastel"),
    ("AUSTRAL", "nz_1861", r"AUSTRAL\_shared\subadmin_hgis\raw_sources\plates\nz_provinces_1861.png", r"AUSTRAL\_shared\subadmin_hgis\georef\gcps_nz_provinces_1861.json", r"AUSTRAL\_shared\subadmin_hgis\parsed\traced_nz_provinces_1861.geojson", "historical_pastel"),
    ("AUSTRAL", "nz_1873", r"AUSTRAL\_shared\subadmin_hgis\raw_sources\plates\nz_provinces_1873.png", r"AUSTRAL\_shared\subadmin_hgis\georef\gcps_nz_provinces_1873.json", r"AUSTRAL\_shared\subadmin_hgis\parsed\traced_nz_provinces_1873.geojson", "historical_pastel"),
    ("PRETA", "bra_1750", r"PRETA\_shared\subadmin_hgis\raw_sources\plates\brazil_1750_svg.png", r"PRETA\_shared\subadmin_hgis\raw_sources\plates\gcps_brasil_1750.json", r"PRETA\_shared\subadmin_hgis\raw_sources\plates\traced_brasil_1750.geojson", "historical_pastel"),
    ("QUIPU", "peru_1500", r"QUIPU\_shared\subadmin_hgis\raw_sources\plates\plate_1500_tahuantinsuyo.png", r"QUIPU\_shared\subadmin_hgis\parsed\plates\gcps_1500_tahuantinsuyo.json", r"QUIPU\_shared\subadmin_hgis\parsed\traced\traced_1500.geojson", "historical_pastel"),
    ("QUIPU", "peru_1600", r"QUIPU\_shared\subadmin_hgis\raw_sources\plates\plate_1600_audiencias_peru.png", r"QUIPU\_shared\subadmin_hgis\parsed\plates\gcps_1600_audiencias_peru.json", r"QUIPU\_shared\subadmin_hgis\parsed\traced\traced_1600.geojson", "historical_pastel"),
    ("QUIPU", "col_1824", r"QUIPU\_shared\subadmin_hgis\raw_sources\plates\plate_1824_gran_colombia.png", r"QUIPU\_shared\subadmin_hgis\parsed\plates\gcps_1824_gran_colombia.json", r"QUIPU\_shared\subadmin_hgis\parsed\traced\traced_1820.geojson", "historical_pastel"),
    ("CASTLE", "jp_ryoseikoku", r"CASTLE\_shared\subadmin_hgis\raw_sources\plates\Ancient_Provinces_of_Japan_Ryoseikoku_Map.png", r"CASTLE\_shared\subadmin_hgis\georef\gcps_ryoseikoku.json", r"CASTLE\_shared\subadmin_hgis\georef\traced_jp_emishi.geojson", "historical_outline"),
    ("MAGNETIC", "ach_500bc", r"MAGNETIC\_shared\subadmin_hgis\raw_sources\plates\achaemenid_satrapies.png", r"MAGNETIC\_shared\subadmin_hgis\georef\gcps_achaemenid_satrapies_500bc.json", r"MAGNETIC\_shared\subadmin_hgis\georef\traced_achaemenid_m500.geojson", "historical_relief"),
    ("MAGNETIC", "byz_900", r"MAGNETIC\_shared\subadmin_hgis\raw_sources\plates\byzantine_greece_900.png", r"MAGNETIC\_shared\subadmin_hgis\georef\gcps_byzantine_greece_900.json", r"MAGNETIC\_shared\subadmin_hgis\georef\traced_byzantine_900.geojson", "historical_wash"),
    ("MAGNETIC", "byz_1025", r"MAGNETIC\_shared\subadmin_hgis\raw_sources\plates\byzantine_themes_1025.png", r"MAGNETIC\_shared\subadmin_hgis\georef\gcps_byzantine_themes_1025.json", r"MAGNETIC\_shared\subadmin_hgis\georef\traced_byzantine_1000.geojson", "historical_wash"),
    ("MAGNETIC", "caro_843", r"MAGNETIC\_shared\subadmin_hgis\raw_sources\plates\carolingian_verdun_843.png", r"MAGNETIC\_shared\subadmin_hgis\georef\gcps_carolingian_verdun_843.json", r"MAGNETIC\_shared\subadmin_hgis\georef\traced_carolingian_800.geojson", "historical_pastel"),
    ("MAGNETIC", "cord_900", r"MAGNETIC\_shared\subadmin_hgis\raw_sources\plates\cordoba_coras.png", r"MAGNETIC\_shared\subadmin_hgis\georef\gcps_cordoba_coras_900.json", r"MAGNETIC\_shared\subadmin_hgis\georef\traced_cordoba_900.geojson", "historical_pastel"),
    ("MAGNETIC", "cord_1000", r"MAGNETIC\_shared\subadmin_hgis\raw_sources\plates\cordoba_caliphate_1000.png", r"MAGNETIC\_shared\subadmin_hgis\georef\gcps_cordoba_caliphate_1000.json", r"MAGNETIC\_shared\subadmin_hgis\georef\traced_cordoba_1000.geojson", "historical_pastel"),
    ("MAGNETIC", "fra_1154", r"MAGNETIC\_shared\subadmin_hgis\raw_sources\plates\france_1154.png", r"MAGNETIC\_shared\subadmin_hgis\georef\gcps_france_1154.json", r"MAGNETIC\_shared\subadmin_hgis\georef\traced_france_1154.geojson", "historical_pastel"),
    ("MAGNETIC", "hre_1000", r"MAGNETIC\_shared\subadmin_hgis\raw_sources\plates\hre_11c.png", r"MAGNETIC\_shared\subadmin_hgis\georef\gcps_hre_11c.json", r"MAGNETIC\_shared\subadmin_hgis\georef\traced_hre_1000.geojson", "historical_pastel"),
    ("MAGNETIC", "ostro_508", r"MAGNETIC\_shared\subadmin_hgis\raw_sources\plates\ostrogothic_italy_508.png", r"MAGNETIC\_shared\subadmin_hgis\georef\gcps_ostrogothic_italy_508.json", r"MAGNETIC\_shared\subadmin_hgis\georef\traced_ostrogothic_500.geojson", "historical_relief"),
    ("MAGNETIC", "rom_44bc", r"MAGNETIC\_shared\subadmin_hgis\raw_sources\plates\roman_rep_44bc.png", r"MAGNETIC\_shared\subadmin_hgis\georef\gcps_roman_rep_44bc.json", r"MAGNETIC\_shared\subadmin_hgis\georef\traced_roman_m100.geojson", "historical_relief"),
  ]

  for reg, sid, raw_r, gcp_r, gj_r, stag in explicit_pairs:
    raw_p = os.path.join(REG_ROOT, raw_r)
    gcp_p = os.path.join(REG_ROOT, gcp_r)
    gj_p = os.path.join(REG_ROOT, gj_r)
    if not (os.path.exists(raw_p) and os.path.exists(gcp_p) and os.path.exists(gj_p)):
      continue
    out_w = os.path.join(hr_cache, f"{sid}_warped.png")
    out_m = out_w + ".meta.json"
    if not os.path.exists(out_m):
      subprocess.run([sys.executable, warp_py, "--image", raw_p, "--gcps", gcp_p, "--out", out_w, "--trace-scale", "0"], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
    if not os.path.exists(out_m):
      continue
    with open(out_m, "r", encoding="utf-8-sig") as fh:
      wm = json.load(fh)
    use_img = wm.get("hr_warped_path") if os.path.exists(str(wm.get("hr_warped_path") or "")) else out_w
    scale = max(1, int(wm.get("hr_scale") or 1))
    r0, r1, c0, c1 = [int(v) for v in wm["bbox_grid"]]
    rgb = np.array(Image.open(use_img).convert("RGB"), dtype=np.uint8)
    ch, cw = rgb.shape[:2]
    with open(gj_p, "r", encoding="utf-8-sig") as fh:
      feats = json.load(fh).get("features") or []
    polys_ll = []
    for i, ft in enumerate(feats):
      try:
        g = shape(ft["geometry"])
        nm = str((ft.get("properties") or {}).get("name") or f"Unit_{i}")[:24]
        if not g.is_empty:
          polys_ll.append((g, nm))
      except Exception:
        continue
    dlon = 360.0 / float(4320 * scale)
    dlat = 180.0 / float(2160 * scale)
    def _tf_svea(arg_x, arg_y):
      return (np.asarray(arg_x) + 180.0) / dlon - c0 * scale, (90.0 - np.asarray(arg_y)) / dlat - r0 * scale
    gt_m, names_m = _rasterise_aligned_polys(polys_ll, ch, cw, _tf_svea)
    if max(ch, cw) > 1024:
      sc = 1024.0 / float(max(ch, cw))
      rgb = cv2.resize(rgb, (int(round(cw * sc)), int(round(ch * sc))), interpolation=cv2.INTER_AREA)
      gt_m = cv2.resize(gt_m.astype(np.int32), (rgb.shape[1], rgb.shape[0]), interpolation=cv2.INTER_NEAREST)
    uniq = [int(v) for v in np.unique(gt_m) if v > 0 and int(np.count_nonzero(gt_m == v)) >= 200]
    if len(uniq) < 2:
      continue
    gt_c = np.zeros_like(gt_m)
    names_c = {}
    for ni, oi in enumerate(uniq, start=1):
      gt_c[gt_m == oi] = ni
      names_c[ni] = names_m.get(oi, f"Unit_{ni}")
    candidates.append((f"svea_{sid}", "local_svea", stag, reg, rgb, gt_c, names_c, {
      "all_match_3px": 1.0,
      "has_unruled_exterior": bool(float(np.mean(gt_c == 0)) > 0.28),
      "interior_match_3px": 1.0,
      "proj": "svea_plate",
    }))

  # Also harvest local SVEA regional reference plates (`POLARIS` & `Africa Research Files`) matching known NE-10m vectors!
  pol_raw_pairs = [
    ("belarus_1940", os.path.join(REG_ROOT, r"POLARIS\_shared\subadmin_hgis\raw_sources\plates\belarus_1940.png"), "Europe"),
    ("ukraine_1930", os.path.join(REG_ROOT, r"POLARIS\_shared\subadmin_hgis\raw_sources\plates\ukraine_1929_1930.png"), "Ukraine"),
    ("rus_1914", os.path.join(REG_ROOT, r"POLARIS\_shared\subadmin_hgis\raw_sources\plates\russian_empire_1914.jpg"), "Europe"),
  ]
  afr_root = os.path.join(REG_ROOT, "_references/Africa Research Files")
  afr_imgs = sorted(glob.glob(os.path.join(afr_root, "**", "*.*"), recursive=True))
  afr_pick = []
  for p in afr_imgs:
    ext = os.path.splitext(p)[1].lower()
    bn = os.path.basename(p).lower()
    if ext not in (".png", ".jpg", ".jpeg"):
      continue
    for tname in ("Africa", "Nigeria", "Egypt", "Morocco", "Algeria", "Ethiopia", "Kenya", "South Africa", "West Africa", "East Africa"):
      if tname.lower() in bn and any(w in bn for w in ("map", "politic", "admin", "border", "state", "region", "colonial", "hd", "basemap")):
        afr_pick.append((re.sub(r"[^a-z0-9]+", "_", os.path.splitext(bn)[0])[:18], p, tname))
        break
  for pid, ppath, tname in pol_raw_pairs + afr_pick[:28]:
    if not os.path.exists(ppath):
      continue
    try:
      im = np.array(Image.open(ppath).convert("RGB"), dtype=np.uint8)
    except Exception:
      continue
    polys, bbox_ll = _get_target_polys(tname, arg0_a1, arg1_a0)
    res = align_and_crop_real_map(im, polys, bbox_ll)
    if res:
      rgb_f, gt_f, nm_f, met = res
      candidates.append((f"loc_{pid}", "local_svea", "local_ref_plate", tname, rgb_f, gt_f, nm_f, met))
  return candidates


def _save_candidate(arg0_cand, arg1_out_dir):
  """Saves candidate RGB + uint16 GT PNG + metadata JSON cleanly."""
  cid, src, stag, tname, rgb, gt_m, names, met = arg0_cand
  os.makedirs(arg1_out_dir, exist_ok=True)
  rgb_rel = os.path.join("real_candidates", f"{cid}_rgb.png")
  gt_rel = os.path.join("real_candidates", f"{cid}_gt_regions.png")
  Image.fromarray(rgb, mode="RGB").save(os.path.join(arg1_out_dir, f"{cid}_rgb.png"))
  Image.fromarray(gt_m.astype(np.uint16), mode="I;16").save(os.path.join(arg1_out_dir, f"{cid}_gt_regions.png"))
  meta_obj = {
    "all_match_3px": met["all_match_3px"],
    "gt_rel": gt_rel.replace("\\", "/"),
    "has_unruled_exterior": met["has_unruled_exterior"],
    "height": int(rgb.shape[0]),
    "id": cid,
    "interior_match_3px": met["interior_match_3px"],
    "proj": met["proj"],
    "rgb_rel": rgb_rel.replace("\\", "/"),
    "source": src,
    "style_tag": stag,
    "target_region": tname,
    "unit_count": len(names),
    "unit_names": {str(k): v for k, v in names.items()},
    "width": int(rgb.shape[1]),
  }
  with open(os.path.join(arg1_out_dir, f"{cid}_gt_meta.json"), "w", encoding="utf-8") as fh:
    json.dump(meta_obj, fh, indent=2)
  return meta_obj


def _render_vlm_2x2_sheets(arg0_cands, arg1_sheet_dir, arg2_base_dir):
  """Renders high-clarity 2x2 VLM GT-alignment verification sheets (`~720 px` cells, 1-px cyan GT)."""
  os.makedirs(arg1_sheet_dir, exist_ok=True)
  cell_sz, pad, hdr_h = 720, 10, 38
  try:
    font = ImageFont.truetype(r"C:\Windows\Fonts\arialbd.ttf", 16)
  except Exception:
    font = ImageFont.load_default()
  paths = []
  for si in range(0, len(arg0_cands), 4):
    chunk = arg0_cands[si:si + 4]
    sh_im = Image.new("RGB", (2 * cell_sz + 3 * pad, 2 * (cell_sz + hdr_h) + 3 * pad), (18, 22, 28))
    drw = ImageDraw.Draw(sh_im)
    for pi, it in enumerate(chunk):
      row, col = pi // 2, pi % 2
      x0, y0 = pad + col * (cell_sz + pad), pad + row * (cell_sz + hdr_h + pad)
      rgb = np.array(Image.open(os.path.join(arg2_base_dir, it["rgb_rel"])).convert("RGB"), dtype=np.uint8)
      gt = np.array(Image.open(os.path.join(arg2_base_dir, it["gt_rel"])), dtype=np.int32)
      ch, cw = rgb.shape[:2]
      be = np.zeros((ch, cw), dtype=bool)
      be[:, :-1] |= (gt[:, :-1] != gt[:, 1:]) & ((gt[:, :-1] > 0) | (gt[:, 1:] > 0))
      be[:-1, :] |= (gt[:-1, :] != gt[1:, :]) & ((gt[:-1, :] > 0) | (gt[1:, :] > 0))
      vis = rgb.copy()
      vis[be] = (0, 238, 255)
      sc = min(float(cell_sz) / cw, float(cell_sz) / ch)
      nw, nh = max(1, int(round(cw * sc))), max(1, int(round(ch * sc)))
      rs = cv2.resize(vis, (nw, nh), interpolation=cv2.INTER_AREA if sc < 1.0 else cv2.INTER_LINEAR)
      cell = np.full((cell_sz, cell_sz, 3), 24, dtype=np.uint8)
      oy, ox = (cell_sz - nh) // 2, (cell_sz - nw) // 2
      cell[oy:oy + nh, ox:ox + nw] = rs
      sh_im.paste(Image.fromarray(cell, mode="RGB"), (x0, y0 + hdr_h))
      drw.rectangle([x0, y0, x0 + cell_sz - 1, y0 + hdr_h - 1], fill=(30, 38, 48))
      drw.text((x0 + 8, y0 + 10), f"{it['id']} | {it['source']} | {it['target_region']} | u={it['unit_count']} | m={it['interior_match_3px']:.2f}", fill=(140, 245, 255), font=font)
    sp = os.path.join(arg1_sheet_dir, f"sheet_{si // 4:03d}.png")
    sh_im.save(sp, optimize=False)
    paths.append(sp)
  return paths


def main():
  parser = argparse.ArgumentParser(description="Build 128 synthetic + 4x32 real VLM-supervised ground-truth candidates.")
  parser.add_argument("--wave", type=int, default=1, help="1 = initial full harvest; 2 = targeted fill for short buckets.")
  parser.add_argument("--short-sources", default="", help="Comma-separated source buckets needing extra Wave-2 candidates.")
  parser.add_argument("--per-source-cap", type=int, default=44)
  args = parser.parse_args()

  t0 = time.time()
  os.makedirs(CORPUS_DIR, exist_ok=True)
  cache_dir = os.path.join(CORPUS_DIR, "raw_cache")
  cand_dir = os.path.join(CORPUS_DIR, "real_candidates")
  os.makedirs(cache_dir, exist_ok=True)
  os.makedirs(cand_dir, exist_ok=True)

  fonts = tc._load_font_paths()
  train_polys, bench_polys = tc._load_polygon_windows(SVEA_ROOT)
  a1_polys, a0_polys = _load_ne_vectors()

  #Step A: Persist 64 in-sample + 64 out-of-sample projected synthetic maps if Wave 1
  if args.wave == 1:
    for split_name, pool, seed_base, folder in [
      ("synth_in", train_polys, 10000, os.path.join(CORPUS_DIR, "synth_in")),
      ("synth_out", bench_polys, 90000, os.path.join(CORPUS_DIR, "synth_out")),
    ]:
      os.makedirs(folder, exist_ok=True)
      entries = []
      for i in range(64):
        style = tc.STYLES[i % len(tc.STYLES)]
        proj = tc.PROJECTIONS[(i // len(tc.STYLES) + i) % len(tc.PROJECTIONS)]
        rgb, gt_r, _, _, meta = tc.render_historical_sample(pool, 640, 640, style, seed_base + i, fonts, arg6_proj=proj)
        cid = f"{split_name}_{i:02d}"
        Image.fromarray(rgb, mode="RGB").save(os.path.join(folder, f"{cid}_rgb.png"))
        Image.fromarray(gt_r.astype(np.uint16), mode="I;16").save(os.path.join(folder, f"{cid}_gt_regions.png"))
        entries.append({
          "gt_rel": f"{split_name}/{cid}_gt_regions.png",
          "has_unruled_exterior": bool(meta.get("has_unruled_exterior", False)),
          "height": 640,
          "id": cid,
          "proj": proj,
          "rgb_rel": f"{split_name}/{cid}_rgb.png",
          "source": "synthetic",
          "style_tag": style,
          "unit_names": {str(k): v for k, v in (meta.get("names") or {}).items()},
          "width": 640,
        })
      with open(os.path.join(CORPUS_DIR, f"{split_name}_manifest.json"), "w", encoding="utf-8") as fh:
        json.dump({"samples": entries}, fh, indent=2)
    print(f"[build_256] Saved 64+64 multi-projection synthetic maps ({time.time() - t0:.1f}s)", flush=True)

  short = set([s.strip() for s in args.short_sources.split(",") if s.strip()])
  run_src = lambda s: (not short) or (s in short)

  existing_metas = {}
  for mp in sorted(glob.glob(os.path.join(cand_dir, "*_gt_meta.json"))):
    with open(mp, "r", encoding="utf-8-sig") as fh:
      m = json.load(fh)
    existing_metas[m["id"]] = m

  all_saved = list(existing_metas.values())

  def _try_url_cand(arg_cid, arg_src, arg_stag, arg_tname, arg_url, arg_ua=UA_WEB):
    if arg_cid in existing_metas:
      return True
    cfile = os.path.join(cache_dir, f"{arg_cid}.bin")
    raw = None
    if os.path.exists(cfile):
      with open(cfile, "rb") as fh:
        raw = fh.read()
    else:
      raw, _ = _fetch_bytes(arg_url, arg1_ua=arg_ua, arg2_timeout=10)
      if raw:
        with open(cfile, "wb") as fh:
          fh.write(raw)
    if not raw or len(raw) < 12000:
      return False
    arr = np.frombuffer(raw, dtype=np.uint8)
    bgr = cv2.imdecode(arr, cv2.IMREAD_COLOR)
    if bgr is None:
      return False
    rgb = cv2.cvtColor(bgr, cv2.COLOR_BGR2RGB)
    polys, bbox_ll = _get_target_polys(arg_tname, a1_polys, a0_polys)
    res = align_and_crop_real_map(rgb, polys, bbox_ll)
    if not res:
      return False
    rgb_f, gt_f, nm_f, met = res
    met["url"] = arg_url
    m_obj = _save_candidate((arg_cid, arg_src, arg_stag, arg_tname, rgb_f, gt_f, nm_f, met), cand_dir)
    existing_metas[arg_cid] = m_obj
    all_saved.append(m_obj)
    return True

  cap = int(args.per_source_cap)
  #1. Source: wikipedia
  if run_src("wikipedia"):
    wiki_targets = list(TARGETS.keys())
    w_cnt = sum(1 for x in all_saved if x["source"] == "wikipedia")
    for tn in wiki_targets:
      if w_cnt >= cap:
        break
      lvl = TARGETS[tn][0]
      q_txt = f"{tn} administrative divisions OR provinces map" if lvl == "admin1" else f"{tn} political map countries"
      hits = _harvest_wikimedia(q_txt, ("cia", "perry", "locator", "location", "blank", "relief", "wfb"), arg2_limit=5)
      for hi, (ttl, u) in enumerate(hits):
        cid = f"wiki_{re.sub(r'[^a-z0-9]+', '_', tn.lower())}_{hi}"
        if _try_url_cand(cid, "wikipedia", "wiki_admin_map", tn, u, arg_ua=UA_WIKI):
          w_cnt += 1
          if w_cnt >= cap:
            break
    print(f"  [wikipedia] candidates={w_cnt} ({time.time() - t0:.1f}s)", flush=True)

  #2. Source: google_maps_images (ontheworldmap + freeworldmaps + Slippy-tile Web Mercator mosaics)
  if run_src("google_maps_images"):
    g_cnt = sum(1 for x in all_saved if x["source"] == "google_maps_images")
    slug_map = {
      "Italy": "italy", "Germany": "germany", "France": "france", "Spain": "spain", "Poland": "poland",
      "Switzerland": "switzerland", "Austria": "austria", "Netherlands": "netherlands", "Belgium": "belgium",
      "Greece": "greece", "Portugal": "portugal", "Sweden": "sweden", "Norway": "norway", "Finland": "finland",
      "Romania": "romania", "Hungary": "hungary", "Ukraine": "ukraine", "United Kingdom": "uk", "Ireland": "ireland",
      "Japan": "japan", "South Korea": "south-korea", "China": "china", "India": "india", "Turkey": "turkey",
      "Iran": "iran", "Thailand": "thailand", "Vietnam": "vietnam", "Pakistan": "pakistan",
      "Brazil": "brazil", "Mexico": "mexico", "Argentina": "argentina", "Colombia": "colombia", "Peru": "peru",
      "Nigeria": "nigeria", "South Africa": "south-africa", "Egypt": "egypt", "Morocco": "morocco", "Australia": "australia",
    }
    for tn, slug in slug_map.items():
      if g_cnt >= cap // 2:
        break
      raw_h, _ = _fetch_bytes(f"https://ontheworldmap.com/{slug}/", arg1_ua=UA_WEB, arg2_timeout=8)
      if not raw_h:
        continue
      txt_h = raw_h.decode("utf-8", errors="ignore")
      imgs = re.findall(r'(?:https?:)?(//ontheworldmap\.com/[^"\']+\.(?:jpg|jpeg))', txt_h, re.I)
      picks = [u for u in imgs if any(k in u.lower() for k in ("region", "state", "provinc", "admin", "politic", "-max", "-hd")) and "location" not in u.lower()]
      if not picks and imgs:
        picks = imgs[:2]
      for pi, p_u in enumerate(picks[:2]):
        full_u = ("https:" + p_u) if p_u.startswith("//") else p_u
        cid = f"gimg_{slug.replace('-', '_')}_{pi}"
        if _try_url_cand(cid, "google_maps_images", "web_atlas_map", tn, full_u, arg_ua=UA_WEB):
          g_cnt += 1
          break
      time.sleep(0.15)
    #Sub-pool 2B: Crisp Web-Mercator Google-Maps-style slippy tile mosaics (exact EPSG:3857 GT)
    tile_servers = [
      ("arcgis_street", "https://server.arcgisonline.com/ArcGIS/rest/services/World_Street_Map/MapServer/tile/{z}/{y}/{x}"),
      ("arcgis_topo", "https://server.arcgisonline.com/ArcGIS/rest/services/World_Topo_Map/MapServer/tile/{z}/{y}/{x}"),
      ("osm_std", "https://tile.openstreetmap.org/{z}/{x}/{y}.png"),
    ]
    tile_targets = ["Italy", "Germany", "France", "Spain", "Poland", "Switzerland", "Greece", "Romania", "Ukraine", "Japan", "South Korea", "India", "Turkey", "Thailand", "Brazil", "Mexico", "Colombia", "Peru", "Nigeria", "South Africa", "Egypt", "Europe", "Africa", "South America", "Balkans", "Middle East", "West Africa", "East Africa"]
    for ti, tn in enumerate(tile_targets):
      if g_cnt >= cap:
        break
      sname, tpl = tile_servers[ti % len(tile_servers)]
      cid = f"gtile_{re.sub(r'[^a-z0-9]+', '_', tn.lower())}_{sname}"
      if cid in existing_metas:
        continue
      res_t = _render_slippy_mosaic(tn, sname, tpl, a1_polys, a0_polys)
      if res_t:
        rgb_t, gt_t, nm_t, met_t = res_t
        m_obj = _save_candidate((cid, "google_maps_images", f"webtile_{sname}", tn, rgb_t, gt_t, nm_t, met_t), cand_dir)
        existing_metas[cid] = m_obj
        all_saved.append(m_obj)
        g_cnt += 1
      time.sleep(0.15)
    print(f"  [google_maps_images] candidates={g_cnt} ({time.time() - t0:.1f}s)", flush=True)

  #3. Source: local_svea
  if run_src("local_svea"):
    loc_cands = _ingest_local_svea(a1_polys, a0_polys)
    l_cnt = sum(1 for x in all_saved if x["source"] == "local_svea")
    for c in loc_cands:
      if l_cnt >= cap:
        break
      if c[0] not in existing_metas:
        m_obj = _save_candidate(c, cand_dir)
        existing_metas[c[0]] = m_obj
        all_saved.append(m_obj)
        l_cnt += 1
    print(f"  [local_svea] candidates={l_cnt} ({time.time() - t0:.1f}s)", flush=True)

  #4. Source: rumsey_pcl
  if run_src("rumsey_pcl"):
    r_cnt = sum(1 for x in all_saved if x["source"] == "rumsey_pcl")
    pcl_urls = [
      ("Italy", "https://maps.lib.utexas.edu/maps/europe/italy_pol96.jpg"),
      ("France", "https://maps.lib.utexas.edu/maps/europe/france_pol91.jpg"),
      ("Spain", "https://maps.lib.utexas.edu/maps/europe/spain_pol96.jpg"),
      ("Germany", "https://maps.lib.utexas.edu/maps/europe/germany_pol96.jpg"),
      ("Poland", "https://maps.lib.utexas.edu/maps/europe/poland_pol97.jpg"),
      ("United Kingdom", "https://maps.lib.utexas.edu/maps/europe/united_kingdom_pol95.jpg"),
      ("Switzerland", "https://maps.lib.utexas.edu/maps/europe/switzerland_pol95.jpg"),
      ("Greece", "https://maps.lib.utexas.edu/maps/europe/greece_pol96.jpg"),
      ("Romania", "https://maps.lib.utexas.edu/maps/europe/romania_pol96.jpg"),
      ("Ukraine", "https://maps.lib.utexas.edu/maps/europe/ukraine_pol93.jpg"),
      ("Portugal", "https://maps.lib.utexas.edu/maps/europe/portugal_pol96.jpg"),
      ("Sweden", "https://maps.lib.utexas.edu/maps/europe/sweden_pol96.jpg"),
      ("Europe", "https://maps.lib.utexas.edu/maps/europe/europe_pol98.jpg"),
      ("Brazil", "https://maps.lib.utexas.edu/maps/americas/brazil_pol94.jpg"),
      ("Mexico", "https://maps.lib.utexas.edu/maps/americas/mexico_pol97.jpg"),
      ("Argentina", "https://maps.lib.utexas.edu/maps/americas/argentina_pol96.jpg"),
      ("Colombia", "https://maps.lib.utexas.edu/maps/americas/colombia_pol01.jpg"),
      ("Peru", "https://maps.lib.utexas.edu/maps/americas/peru_pol00.jpg"),
      ("Venezuela", "https://maps.lib.utexas.edu/maps/americas/venezuela_pol94.jpg"),
      ("South America", "https://maps.lib.utexas.edu/maps/americas/south_america_pol98.jpg"),
      ("India", "https://maps.lib.utexas.edu/maps/middle_east_and_asia/india_pol01.jpg"),
      ("China", "https://maps.lib.utexas.edu/maps/middle_east_and_asia/china_pol96.jpg"),
      ("Japan", "https://maps.lib.utexas.edu/maps/middle_east_and_asia/japan_pol96.jpg"),
      ("Turkey", "https://maps.lib.utexas.edu/maps/middle_east_and_asia/turkey_pol06.jpg"),
      ("Iran", "https://maps.lib.utexas.edu/maps/middle_east_and_asia/iran_pol01.jpg"),
      ("Thailand", "https://maps.lib.utexas.edu/maps/middle_east_and_asia/thailand_pol97.jpg"),
      ("Vietnam", "https://maps.lib.utexas.edu/maps/middle_east_and_asia/vietnam_pol01.jpg"),
      ("Pakistan", "https://maps.lib.utexas.edu/maps/middle_east_and_asia/pakistan_pol02.jpg"),
      ("Nigeria", "https://maps.lib.utexas.edu/maps/africa/nigeria_pol93.jpg"),
      ("Egypt", "https://maps.lib.utexas.edu/maps/africa/egypt_pol97.jpg"),
      ("South Africa", "https://maps.lib.utexas.edu/maps/africa/south_africa_pol98.jpg"),
      ("Africa", "https://maps.lib.utexas.edu/maps/africa/africa_pol98.jpg"),
      ("Australia", "https://maps.lib.utexas.edu/maps/australia/australia_pol99.jpg"),
    ]
    for tn, u in pcl_urls:
      if r_cnt >= cap:
        break
      cid = f"pcl_{re.sub(r'[^a-z0-9]+', '_', tn.lower())}"
      if _try_url_cand(cid, "rumsey_pcl", "pcl_cia_shaded", tn, u, arg_ua=UA_WEB):
        r_cnt += 1
    #David Rumsey LUNA API for antique political plates
    rum_queries = [("Italy", "Italy political"), ("France", "France departments"), ("Spain", "Spain provinces"), ("Germany", "Germany states"), ("United States", "United States political"), ("Switzerland", "Switzerland cantons"), ("South America", "South America political"), ("Africa", "Africa political"), ("Europe", "Europe political"), ("Brazil", "Brazil states"), ("Mexico", "Mexico states"), ("India", "India political"), ("Australia", "Australia states"), ("British Isles", "United Kingdom")]
    for tn, rq in rum_queries:
      if r_cnt >= cap or tn not in TARGETS:
        continue
      u_api = f"https://www.davidrumsey.com/luna/servlet/as/search?q={urllib.parse.quote_plus(rq)}&bs=5&os=0&lc=RUMSEY~8~1"
      raw_r, _ = _fetch_bytes(u_api, arg1_ua=UA_WEB, arg2_timeout=10)
      if not raw_r:
        continue
      try:
        results = json.loads(raw_r.decode("utf-8")).get("results") or []
      except Exception:
        results = []
      for ri, res in enumerate(results[:3]):
        u4 = res.get("urlSize4") or ""
        if not u4:
          continue
        cid = f"rum_{re.sub(r'[^a-z0-9]+', '_', tn.lower())}_{ri}"
        if _try_url_cand(cid, "rumsey_pcl", "rumsey_antique", tn, u4, arg_ua=UA_WEB):
          r_cnt += 1
          break
      time.sleep(0.20)
    print(f"  [rumsey_pcl] candidates={r_cnt} ({time.time() - t0:.1f}s)", flush=True)

  all_saved = sorted(existing_metas.values(), key=lambda x: (x["source"], x["id"]))
  with open(os.path.join(CORPUS_DIR, "real_candidates_manifest.json"), "w", encoding="utf-8") as fh:
    json.dump({"candidates": all_saved}, fh, indent=2)
  sheet_dir = os.path.join(CORPUS_DIR, "vlm_sheets")
  sheets = _render_vlm_2x2_sheets(all_saved, sheet_dir, CORPUS_DIR)
  counts = {}
  for x in all_saved:
    counts[x["source"]] = counts.get(x["source"], 0) + 1
  print(f"[build_256] Done! Total real candidates={len(all_saved)} counts={counts} vlm_sheets={len(sheets)} ({time.time() - t0:.1f}s)", flush=True)


if __name__ == "__main__":
  main()
