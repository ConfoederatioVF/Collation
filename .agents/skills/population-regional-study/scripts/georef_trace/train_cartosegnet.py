"""Harbinger-Next CartoSegNet multi-style cartographic dataset generator, RTX 4080 SUPER trainer & >=95% GT evaluator."""

import argparse
import glob
import json
import math
import os
import random
import re
import sys
import time
import unicodedata

import cv2
import numpy as np
from PIL import Image, ImageDraw, ImageFont
import pyproj
from scipy import ndimage
from shapely.geometry import box, shape

import torch
import torch.nn as nn
import torch.nn.functional as F
from torch.utils.data import DataLoader, Dataset

TRACE_DIR = os.path.dirname(os.path.abspath(__file__))
SVEA_ROOT = os.path.abspath(os.path.join(TRACE_DIR, "../../../../.."))
if TRACE_DIR not in sys.path:
  sys.path.insert(0, TRACE_DIR)

import cartosegnet_model as csm  # noqa: E402
import eval_matrix_viz as emv  # noqa: E402


PROJECTIONS = ["eqc", "merc", "lcc", "aea", "laea", "robin", "ortho", "moll"]


STYLES = [
  "pastel_choropleth",
  "relief_colored_borders",
  "hillshade_blue_rivers_thin_ink",
  "antique_engraved_sepia",
  "faded_watercolour_scan",
  "dense_medieval_atlas",
  "dashed_dual_ribbon",
  "colonial_survey_and_river",
  "high_contrast_ink_outline",
  "dark_translucent_wash",
  "low_contrast_graticule",
  "saturated_historical_atlas",
]


def _load_font_paths():
  """Returns available TrueType fonts across serif, sans, italic, and CJK scripts."""
  cands = [
    r"C:\Windows\Fonts\times.ttf",
    r"C:\Windows\Fonts\timesbd.ttf",
    r"C:\Windows\Fonts\timesi.ttf",
    r"C:\Windows\Fonts\arial.ttf",
    r"C:\Windows\Fonts\arialbd.ttf",
    r"C:\Windows\Fonts\ariali.ttf",
    r"C:\Windows\Fonts\georgia.ttf",
    r"C:\Windows\Fonts\georgiab.ttf",
    r"C:\Windows\Fonts\georgiai.ttf",
    r"C:\Windows\Fonts\cambria.ttc",
    r"C:\Windows\Fonts\calibri.ttf",
    r"C:\Windows\Fonts\malgun.ttf",
  ]
  found = [p for p in cands if os.path.exists(p)]
  return found


def _fbm_noise(arg0_h, arg1_w, arg2_rng):
  """Generates smooth multi-octave 2D Perlin-like terrain noise in `[0, 1]`."""
  nrng = np.random.default_rng(arg2_rng.randrange(1 << 30))
  acc = np.zeros((arg0_h, arg1_w), dtype=np.float32)
  amp = 1.0
  norm = 0.0
  for grid_sz in (8, 16, 32, 64):
    small = nrng.uniform(0.0, 1.0, size=(grid_sz, grid_sz)).astype(np.float32)
    up = cv2.resize(small, (arg1_w, arg0_h), interpolation=cv2.INTER_CUBIC)
    acc += amp * up
    norm += amp
    amp *= 0.5
  out = (acc / max(1e-6, norm))
  lo, hi = float(out.min()), float(out.max())
  return (out - lo) / max(1e-6, hi - lo)


def _compute_hillshade(arg0_elev, arg1_azimuth_deg=315.0, arg2_alt_deg=45.0):
  """Computes smooth hillshade reflectance multiplier in `[0.55, 1.15]`."""
  gy, gx = np.gradient(arg0_elev * 18.0)
  slope = np.pi * 0.5 - np.arctan(np.sqrt(gx * gx + gy * gy))
  aspect = np.arctan2(-gx, gy)
  az = math.radians(arg1_azimuth_deg)
  alt = math.radians(arg2_alt_deg)
  shaded = np.sin(alt) * np.sin(slope) + np.cos(alt) * np.cos(slope) * np.cos(az - aspect)
  return np.clip(0.70 + 0.35 * shaded, 0.55, 1.15).astype(np.float32)


def _load_polygon_windows(arg0_svea_root):
  """Loads real SVEA GeoJSON polygon pools sorted into disjoint train and held-out benchmark sets."""
  paths = [
    os.path.join(arg0_svea_root, "histmap/1.data_raw/population_regional/CENTAUR/_shared/_gis_cache/ne_10m_admin_1_states_provinces.geojson"),
    os.path.join(arg0_svea_root, "histmap/1.data_raw/population_regional/QUIPU/_shared/subadmin_hgis/parsed/traced/traced_1500.geojson"),
    os.path.join(arg0_svea_root, "histmap/1.data_raw/population_regional/QUIPU/_shared/subadmin_hgis/parsed/traced/traced_1820.geojson"),
    os.path.join(arg0_svea_root, "histmap/1.data_raw/population_regional/PRETA/_shared/subadmin_hgis/raw_sources/plates/traced_brasil_1750.geojson"),
    os.path.join(arg0_svea_root, "histmap/1.data_raw/population_regional/AUSTRAL/_shared/subadmin_hgis/parsed/traced_nz_maori_rohe_1800.geojson"),
  ]
  train_polys = []
  bench_polys = []
  for gp in paths:
    if not os.path.exists(gp):
      continue
    with open(gp, "r", encoding="utf-8-sig") as fh:
      gj = json.load(fh)
    is_hist = ("traced_" in os.path.basename(gp))
    for idx, ft in enumerate(gj.get("features") or []):
      geom = ft.get("geometry")
      if not geom:
        continue
      try:
        g = shape(geom)
        if g.is_empty or g.area < 0.01:
          continue
        props = ft.get("properties") or {}
        name = str(props.get("name") or props.get("name_en") or f"Prov_{idx}")[:24]
        item = (g, g.bounds, name)
        #Deterministic spatial hold-out: longitude modulo stripes or specific historical windows for benchmark
        cx = float(g.centroid.x)
        if (is_hist and (idx % 4 == 0)) or (-5.0 <= cx <= 28.0) or (115.0 <= cx <= 135.0):
          bench_polys.append(item)
        else:
          train_polys.append(item)
      except Exception:
        continue
  return train_polys, bench_polys


def _build_projection_transformer(arg0_proj, arg1_lon0, arg2_lat0, arg3_lat1, arg4_lat2):
  """Constructs a `pyproj.Transformer` (`EPSG:4326` -> chosen historical/atlas projection)."""
  p = str(arg0_proj or "eqc")
  lon0, lat0 = float(arg1_lon0), float(arg2_lat0)
  lat1 = max(-85.0, min(85.0, float(arg3_lat1)))
  lat2 = max(-85.0, min(85.0, float(arg4_lat2)))
  if abs(lat2 - lat1) < 1.0:
    lat2 = max(-85.0, min(85.0, lat1 + 4.0))
  if p == "merc":
    pstr = f"+proj=merc +lon_0={lon0:.3f} +datum=WGS84 +units=m +no_defs"
  elif p == "lcc":
    pstr = f"+proj=lcc +lon_0={lon0:.3f} +lat_0={lat0:.3f} +lat_1={lat1:.3f} +lat_2={lat2:.3f} +datum=WGS84 +units=m +no_defs"
  elif p == "aea":
    pstr = f"+proj=aea +lon_0={lon0:.3f} +lat_0={lat0:.3f} +lat_1={lat1:.3f} +lat_2={lat2:.3f} +datum=WGS84 +units=m +no_defs"
  elif p == "laea":
    pstr = f"+proj=laea +lon_0={lon0:.3f} +lat_0={lat0:.3f} +datum=WGS84 +units=m +no_defs"
  elif p == "robin":
    pstr = f"+proj=robin +lon_0={lon0:.3f} +datum=WGS84 +units=m +no_defs"
  elif p == "ortho":
    pstr = f"+proj=ortho +lon_0={lon0:.3f} +lat_0={lat0:.3f} +datum=WGS84 +units=m +no_defs"
  elif p == "moll":
    pstr = f"+proj=moll +lon_0={lon0:.3f} +datum=WGS84 +units=m +no_defs"
  else:
    pstr = f"+proj=eqc +lon_0={lon0:.3f} +lat_ts={lat0:.3f} +datum=WGS84 +units=m +no_defs"
  try:
    return pyproj.Transformer.from_crs("EPSG:4326", pstr, always_xy=True)
  except Exception:
    return pyproj.Transformer.from_crs("EPSG:4326", f"+proj=eqc +lon_0={lon0:.3f} +datum=WGS84 +units=m +no_defs", always_xy=True)


def _rasterise_real_crop(arg0_poly_pool, arg1_h, arg2_w, arg3_rng, arg4_proj="eqc"):
  """Crops and projects a real geographic region window via `pyproj` into `(H, W)` IDs + projected graticules."""
  if not arg0_poly_pool:
    return None, {}, []
  for _ in range(40):
    g0, b0, _ = arg0_poly_pool[arg3_rng.randrange(len(arg0_poly_pool))]
    cx = 0.5 * (b0[0] + b0[2])
    cy = max(-62.0, min(68.0, 0.5 * (b0[1] + b0[3])))
    bw = max(1.5, b0[2] - b0[0])
    span = float(arg3_rng.uniform(max(3.5, bw * 1.8), min(32.0, max(6.0, bw * 5.0))))
    lon0, lon1 = cx - 0.5 * span, cx + 0.5 * span
    lat_span = span * (float(arg1_h) / float(arg2_w)) * float(arg3_rng.uniform(0.75, 1.1))
    lat0, lat1 = max(-78.0, cy - 0.5 * lat_span), min(80.0, cy + 0.5 * lat_span)
    win_box = box(lon0, lat0, lon1, lat1)

    hits = []
    for g, b, name in arg0_poly_pool:
      if b[2] < lon0 or b[0] > lon1 or b[3] < lat0 or b[1] > lat1:
        continue
      if g.intersects(win_box):
        hits.append((g, name))
    if not (4 <= len(hits) <= 45):
      continue

    tr = _build_projection_transformer(arg4_proj, cx, cy, lat0 + 0.25 * (lat1 - lat0), lat0 + 0.75 * (lat1 - lat0))
    bx_x, bx_y = tr.transform([lon0, lon1, lon0, lon1, cx, lon0, lon1, cx], [lat0, lat0, lat1, lat1, lat0, cy, cy, lat1])
    fin = np.isfinite(bx_x) & np.isfinite(bx_y)
    if np.count_nonzero(fin) < 4:
      continue
    px0, px1 = float(np.min(np.asarray(bx_x)[fin])), float(np.max(np.asarray(bx_x)[fin]))
    py0, py1 = float(np.min(np.asarray(bx_y)[fin])), float(np.max(np.asarray(bx_y)[fin]))
    sx = float(arg2_w) / max(1e-3, px1 - px0)
    sy = float(arg1_h) / max(1e-3, py1 - py0)
    #Optional slight map-sheet tilt (-7..+7 deg) across projected coords
    ang_r = math.radians(arg3_rng.uniform(-7.0, 7.0)) if arg4_proj in ("lcc", "aea", "laea", "ortho") else 0.0
    ca_r, sa_r = math.cos(ang_r), math.sin(ang_r)
    mx, my = 0.5 * arg2_w, 0.5 * arg1_h

    def _proj_pts(arg_lons, arg_lats):
      tx, ty = tr.transform(arg_lons, arg_lats)
      tx = np.asarray(tx, dtype=np.float64)
      ty = np.asarray(ty, dtype=np.float64)
      ok = np.isfinite(tx) & np.isfinite(ty)
      if not np.all(ok):
        return None
      ux = (tx - px0) * sx - mx
      uy = (py1 - ty) * sy - my
      rx = np.round(ux * ca_r - uy * sa_r + mx).astype(np.int32)
      ry = np.round(ux * sa_r + uy * ca_r + my).astype(np.int32)
      return np.column_stack([rx, ry]).reshape((-1, 1, 2))

    gt = np.zeros((arg1_h, arg2_w), dtype=np.int32)
    names = {}
    hits.sort(key=lambda x: -float(x[0].area))
    uid = 0
    for g, nm in hits:
      uid += 1
      names[uid] = nm
      polys = [g] if g.geom_type == "Polygon" else (list(g.geoms) if g.geom_type == "MultiPolygon" else [])
      for poly in polys:
        pts = np.asarray(poly.exterior.coords, dtype=np.float64)
        if len(pts) < 3:
          continue
        ring = _proj_pts(pts[:, 0], pts[:, 1])
        if ring is not None:
          cv2.fillPoly(gt, [ring], uid)
        for hole in poly.interiors:
          hp = np.asarray(hole.coords, dtype=np.float64)
          hr = _proj_pts(hp[:, 0], hp[:, 1])
          if hr is not None:
            cv2.fillPoly(gt, [hr], 0)
    uniq = [int(v) for v in np.unique(gt) if v > 0 and int(np.count_nonzero(gt == v)) >= 120]
    if len(uniq) >= 4:
      out = np.zeros_like(gt)
      clean_names = {}
      for new_i, old_i in enumerate(uniq, start=1):
        out[gt == old_i] = new_i
        clean_names[new_i] = names.get(old_i, f"Prov_{new_i}")
      #Curved projected graticule curves
      grat_lines = []
      g_step = max(2.0, round((lon1 - lon0) / 4.0, 1))
      lon_vals = np.arange(math.floor(lon0 / g_step) * g_step, lon1 + 0.1, g_step)
      lat_vals = np.arange(math.floor(lat0 / g_step) * g_step, lat1 + 0.1, g_step)
      s_lat = np.linspace(lat0 - 1.0, lat1 + 1.0, 24)
      s_lon = np.linspace(lon0 - 1.0, lon1 + 1.0, 24)
      for lv in lon_vals:
        gp = _proj_pts(np.full_like(s_lat, lv), s_lat)
        if gp is not None:
          grat_lines.append(gp)
      for pv in lat_vals:
        gp = _proj_pts(s_lon, np.full_like(s_lon, pv))
        if gp is not None:
          grat_lines.append(gp)
      return out, clean_names, grat_lines
  return None, {}, []


def _rasterise_synthetic_warped_voronoi(arg0_h, arg1_w, arg2_rng):
  """Generates organic nonlinearly warped Voronoi provinces with optional ocean cutout."""
  nrng = np.random.default_rng(arg2_rng.randrange(1 << 30))
  n_pts = arg2_rng.randint(6, 22)
  ys = nrng.uniform(0.08 * arg0_h, 0.92 * arg0_h, size=n_pts)
  xs = nrng.uniform(0.08 * arg1_w, 0.92 * arg1_w, size=n_pts)
  yy, xx = np.mgrid[0:arg0_h, 0:arg1_w].astype(np.float32)
  #Smooth fractal domain warping produces realistic sinuous historical borders
  dx = (_fbm_noise(arg0_h, arg1_w, arg2_rng) - 0.5) * float(arg2_rng.uniform(22.0, 58.0))
  dy = (_fbm_noise(arg0_h, arg1_w, arg2_rng) - 0.5) * float(arg2_rng.uniform(22.0, 58.0))
  wx = xx + dx
  wy = yy + dy
  best_d2 = np.full((arg0_h, arg1_w), 1e12, dtype=np.float32)
  gt = np.zeros((arg0_h, arg1_w), dtype=np.int32)
  for uid in range(1, n_pts + 1):
    w_scale = float(arg2_rng.uniform(0.85, 1.15))
    d2 = w_scale * ((wx - xs[uid - 1]) ** 2 + (wy - ys[uid - 1]) ** 2)
    mask = d2 < best_d2
    gt[mask] = uid
    best_d2[mask] = d2[mask]

  #Carve organic coastline ocean on ~65% of maps
  if arg2_rng.random() < 0.65:
    sea_noise = _fbm_noise(arg0_h, arg1_w, arg2_rng)
    grad_side = xx / float(arg1_w) if arg2_rng.random() < 0.5 else yy / float(arg0_h)
    if arg2_rng.random() < 0.5:
      grad_side = 1.0 - grad_side
    coast_f = 0.55 * grad_side + 0.45 * sea_noise
    gt[coast_f < float(arg2_rng.uniform(0.28, 0.45))] = 0

  #Relabel connected components with enough area
  uniq = [int(v) for v in np.unique(gt) if v > 0 and int(np.count_nonzero(gt == v)) >= 250]
  out = np.zeros_like(gt)
  names = {}
  syll = ["An", "Bal", "Cor", "Dal", "Epi", "Fil", "Gor", "Her", "Il", "Ka", "Li", "Mor", "Nig", "Oh", "Priz", "Rum", "Sel", "Tir", "Val", "Yan"]
  for i, v in enumerate(uniq, start=1):
    out[gt == v] = i
    names[i] = f"{arg2_rng.choice(syll)}{arg2_rng.choice(syll).lower()}"
  return out, names


def _draw_meandering_river(arg0_img, arg1_dist, arg2_rng, arg3_color, arg4_thick, arg5_land_mask=None):
  """Draws a smooth meandering river curve onto land pixels of RGB image and distractor mask (NEVER border!)."""
  ch, cw = arg0_img.shape[:2]
  n_seg = arg2_rng.randint(10, 22)
  p = np.array([arg2_rng.uniform(0, cw), arg2_rng.uniform(0, ch)], dtype=np.float32)
  ang = arg2_rng.uniform(0, 2.0 * math.pi)
  step = float(max(ch, cw)) / float(n_seg) * 0.75
  pts = [p.copy()]
  for _ in range(n_seg):
    ang += arg2_rng.uniform(-0.55, 0.55)
    p = p + np.array([math.cos(ang) * step, math.sin(ang) * step], dtype=np.float32)
    pts.append(p.copy())
  poly = np.round(np.array(pts)).astype(np.int32).reshape((-1, 1, 2))
  tmp = arg0_img.copy()
  cv2.polylines(tmp, [poly], False, arg3_color, thickness=int(arg4_thick), lineType=cv2.LINE_AA)
  m = np.zeros((ch, cw), dtype=np.uint8)
  cv2.polylines(m, [poly], False, 1, thickness=int(arg4_thick) + 1)
  valid = (m > 0) & (arg5_land_mask > 0) if arg5_land_mask is not None else (m > 0)
  if np.any(valid):
    arg0_img[valid] = tmp[valid]
    arg1_dist[valid] = True


def _draw_border_stroke(arg0_canvas, arg1_mask_edges, arg2_color, arg3_thick, arg4_dashed=False, arg5_ribbon_color=None):
  """Draws solid, anti-aliased, dashed, or dual-ribbon boundary strokes along 1-px political edges."""
  ys, xs = np.where(arg1_mask_edges)
  if len(ys) == 0:
    return
  if arg5_ribbon_color is not None:
    dil = cv2.dilate(arg1_mask_edges.astype(np.uint8), np.ones((7, 7), dtype=np.uint8)) > 0
    alpha = 0.38
    arg0_canvas[dil] = np.clip((1.0 - alpha) * arg0_canvas[dil] + alpha * np.array(arg5_ribbon_color, dtype=np.float32), 0, 255).astype(np.uint8)
  if arg4_dashed:
    keep = ((xs // 5 + ys // 5) % 2) == 0
    dm = np.zeros_like(arg1_mask_edges, dtype=np.uint8)
    dm[ys[keep], xs[keep]] = 1
    k = max(1, int(arg3_thick))
    dm = cv2.dilate(dm, np.ones((k, k), dtype=np.uint8)) > 0
  else:
    k = max(1, int(arg3_thick))
    dm = cv2.dilate(arg1_mask_edges.astype(np.uint8), cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (k * 2 + 1, k * 2 + 1))) > 0 if k > 1 else (arg1_mask_edges > 0)
  arg0_canvas[dm] = arg2_color


def render_historical_sample(arg0_poly_pool, arg1_h, arg2_w, arg3_style, arg4_seed, arg5_fonts, arg6_proj="eqc"):
  """Renders one authentic projected cartographic sample returning `(rgb_u8, gt_regions, gt_border, gt_distractor, meta)`."""
  rng = random.Random(arg4_seed)
  ch, cw = int(arg1_h), int(arg2_w)

  #Step 1: Obtain crisp ground-truth multi-polygon layout across 8 pyproj projections (75% real crops, 25% warped Voronoi)
  gt = None
  names = {}
  grat_lines = []
  if arg0_poly_pool and rng.random() < 0.75:
    gt, names, grat_lines = _rasterise_real_crop(arg0_poly_pool, ch, cw, rng, arg4_proj=arg6_proj)
  if gt is None:
    gt, names = _rasterise_synthetic_warped_voronoi(ch, cw, rng)

  uids = [int(v) for v in np.unique(gt) if v > 0]
  has_unruled_ext = False
  if arg3_style in ("relief_colored_borders", "dark_translucent_wash") and len(uids) >= 5:
    keep_n = max(3, int(round(len(uids) * rng.uniform(0.60, 0.85))))
    seed_u = rng.choice(uids)
    adj = {u: set() for u in uids}
    for a, b in ((gt[:, :-1], gt[:, 1:]), (gt[:-1, :], gt[1:, :])):
      diff = (a > 0) & (b > 0) & (a != b)
      if np.any(diff):
        for u1, u2 in zip(a[diff].tolist(), b[diff].tolist()):
          adj[u1].add(u2)
          adj[u2].add(u1)
    kept, q = [seed_u], [seed_u]
    while q and len(kept) < keep_n:
      cur = q.pop(0)
      nbrs = list(adj[cur])
      rng.shuffle(nbrs)
      for nb in nbrs:
        if nb not in kept:
          kept.append(nb)
          q.append(nb)
          if len(kept) >= keep_n:
            break
    gt_domain = np.where(np.isin(gt, kept), gt, 0)
    if len([v for v in np.unique(gt_domain) if v > 0]) >= 3:
      gt = gt_domain
      uids = [int(v) for v in np.unique(gt) if v > 0]
      has_unruled_ext = (arg3_style == "relief_colored_borders")

  land = gt > 0
  b_r = (gt[:, :-1] != gt[:, 1:]) & ((gt[:, :-1] > 0) & (gt[:, 1:] > 0))
  b_d = (gt[:-1, :] != gt[1:, :]) & ((gt[:-1, :] > 0) & (gt[1:, :] > 0))
  if has_unruled_ext:
    b_r |= ((gt[:, :-1] > 0) != (gt[:, 1:] > 0))
    b_d |= ((gt[:-1, :] > 0) != (gt[1:, :] > 0))
  pol_edge_1px = np.zeros((ch, cw), dtype=bool)
  pol_edge_1px[:, :-1] |= b_r
  pol_edge_1px[:-1, :] |= b_d
  gt_border = cv2.dilate(pol_edge_1px.astype(np.uint8), np.ones((2, 2), dtype=np.uint8)) > 0

  #Step 2: Render authentic base fill + hillshade + palette per style
  elev = _fbm_noise(ch, cw, rng)
  hs = _compute_hillshade(elev, rng.uniform(270, 340), rng.uniform(35, 60))
  paper_grad = 0.94 + 0.10 * (_fbm_noise(ch, cw, rng) - 0.5)

  pastel_cols = [
    (234, 194, 168), (195, 224, 185), (242, 225, 165), (200, 194, 228),
    (228, 178, 198), (185, 218, 225), (244, 239, 222), (218, 228, 172),
    (240, 205, 138), (184, 204, 232), (235, 232, 225),
  ]
  sat_cols = [
    (218, 118, 92), (124, 182, 112), (235, 198, 92), (146, 134, 206),
    (204, 114, 152), (105, 175, 196), (225, 162, 88), (154, 192, 108),
  ]

  if arg3_style in ("antique_engraved_sepia", "low_contrast_graticule"):
    canvas = np.full((ch, cw, 3), np.array([232, 222, 198], dtype=np.float32), dtype=np.float32)
    sea_col = np.array([216, 224, 222], dtype=np.float32)
  else:
    canvas = np.full((ch, cw, 3), np.array([242, 240, 234], dtype=np.float32), dtype=np.float32)
    sea_col = np.array([196, 226, 244], dtype=np.float32) if arg3_style != "dark_translucent_wash" else np.array([145, 188, 218], dtype=np.float32)

  #Ocean shading with gentle coastal shelf tint
  if np.any(~land):
    canvas[~land] = sea_col
    dist_coast = ndimage.distance_transform_edt(~land)
    shelf = np.exp(-dist_coast / rng.uniform(4.0, 12.0))[:, :, None]
    canvas[~land] = canvas[~land] * (1.0 - 0.14 * shelf[~land]) + np.array([235, 246, 252], dtype=np.float32) * (0.14 * shelf[~land])

  for uid in uids:
    m_u = (gt == uid)
    if arg3_style == "relief_colored_borders":
      base = np.array([188, 206, 184], dtype=np.float32) + np.array([rng.uniform(-6, 6), rng.uniform(-6, 6), rng.uniform(-6, 6)], dtype=np.float32)
    elif arg3_style == "hillshade_blue_rivers_thin_ink":
      #Korea-001 style: yellow-olive-peach-green elevation-blended soft washes
      pal = [(216, 212, 148), (186, 210, 152), (224, 196, 148), (176, 198, 142), (206, 186, 158)]
      base = np.array(rng.choice(pal), dtype=np.float32)
    elif arg3_style == "antique_engraved_sepia":
      t = rng.uniform(210, 236)
      base = np.array([t + 8, t + 2, t - 14], dtype=np.float32)
    elif arg3_style == "faded_watercolour_scan":
      c = np.array(rng.choice(pastel_cols), dtype=np.float32)
      base = 0.55 * c + 0.45 * np.array([242, 236, 224], dtype=np.float32)
    elif arg3_style == "high_contrast_ink_outline":
      base = np.array(rng.choice([(245, 242, 234), (235, 226, 204), (226, 235, 218), (238, 220, 214)]), dtype=np.float32)
    elif arg3_style in ("saturated_historical_atlas", "dense_medieval_atlas"):
      base = np.array(rng.choice(sat_cols if arg3_style == "saturated_historical_atlas" else pastel_cols), dtype=np.float32)
    else:
      base = np.array(rng.choice(pastel_cols), dtype=np.float32)
    canvas[m_u] = base

  #Apply hillshade & elevation tinting inside land (especially strong on Korea/Ostrogothic/wash styles!)
  if arg3_style in ("hillshade_blue_rivers_thin_ink", "relief_colored_borders", "dark_translucent_wash", "low_contrast_graticule"):
    canvas[land] = canvas[land] * hs[land, None]
    if arg3_style == "hillshade_blue_rivers_thin_ink":
      hypso = np.stack([220 * elev, 205 * (1.0 - 0.35 * elev), 125 * (1.0 - 0.55 * elev)], axis=2)
      canvas[land] = 0.65 * canvas[land] + 0.35 * hypso[land] * hs[land, None]
  elif rng.random() < 0.45:
    canvas[land] = canvas[land] * (0.85 + 0.15 * hs[land, None])

  canvas = canvas * paper_grad[:, :, None]
  if rng.random() < 0.7:
    yy_g, xx_g = np.mgrid[0:ch, 0:cw].astype(np.float32)
    tilt = 1.0 + rng.uniform(-0.08, 0.08) * (xx_g / cw - 0.5) + rng.uniform(-0.08, 0.08) * (yy_g / ch - 0.5)
    canvas *= tilt[:, :, None]

  img_u8 = np.clip(canvas, 0, 255).astype(np.uint8)
  gt_dist = np.zeros((ch, cw), dtype=bool)

  #Step 3: Draw distractors BEFORE borders (rivers masked to land, coastlines, graticules) + record gt_dist
  n_riv = rng.randint(4, 10) if arg3_style in ("hillshade_blue_rivers_thin_ink", "colonial_survey_and_river") else rng.randint(2, 5)
  for _ in range(n_riv):
    rcol = rng.choice([(45, 140, 215), (72, 168, 228), (58, 128, 185)]) if arg3_style != "antique_engraved_sepia" else (95, 92, 85)
    _draw_meandering_river(img_u8, gt_dist, rng, rcol, rng.choice([1, 1, 2]), arg5_land_mask=land)

  #Optional coastline contour stroke on land-vs-sea
  if np.any(~land):
    coast_1px = land & (~(cv2.erode(land.astype(np.uint8), np.ones((3, 3), dtype=np.uint8)) > 0))
    _draw_border_stroke(img_u8, coast_1px, (48, 62, 72), 1, arg4_dashed=False)

  #Projected or rectilinear graticules + dashed railways + mountain hachures (distractor=1, NOT border!)
  if grat_lines and (arg3_style in ("low_contrast_graticule", "antique_engraved_sepia") or rng.random() < 0.45):
    g_m = np.zeros((ch, cw), dtype=np.uint8)
    for gp in grat_lines:
      cv2.polylines(img_u8, [gp], False, (132, 130, 122), 1, lineType=cv2.LINE_AA)
      cv2.polylines(g_m, [gp], False, 1, 2)
    gt_dist |= (g_m > 0)
  elif arg3_style in ("low_contrast_graticule", "antique_engraved_sepia") or rng.random() < 0.25:
    gstep = rng.randint(85, 145)
    gcol = (135, 132, 124)
    for gx in range(rng.randint(20, 70), cw, gstep):
      cv2.line(img_u8, (gx, 0), (gx, ch - 1), gcol, 1)
      gt_dist[:, max(0, gx - 1):min(cw, gx + 2)] = True
    for gy in range(rng.randint(20, 70), ch, gstep):
      cv2.line(img_u8, (0, gy), (cw - 1, gy), gcol, 1)
      gt_dist[max(0, gy - 1):min(ch, gy + 2), :] = True

  #Semantic railway/road network across land (~55% of maps)
  if rng.random() < 0.55:
    for _ in range(rng.randint(2, 4)):
      _draw_meandering_river(img_u8, gt_dist, rng, (105, 88, 78), 1, arg5_land_mask=land)

  #Step 4: Draw true political boundaries cleanly on top!
  dashed = arg3_style == "dashed_dual_ribbon" or (arg3_style == "colonial_survey_and_river" and rng.random() < 0.4)
  rib_col = rng.choice([(198, 68, 72), (120, 165, 95), (185, 125, 65)]) if arg3_style == "dashed_dual_ribbon" else None
  if arg3_style == "relief_colored_borders":
    bcol = rng.choice([(188, 38, 42), (165, 32, 82), (48, 92, 168)])
    bthick = rng.choice([1, 2, 2])
  elif arg3_style == "hillshade_blue_rivers_thin_ink":
    bcol = rng.choice([(55, 48, 42), (82, 42, 34), (42, 42, 46)])
    bthick = rng.choice([1, 1, 2])
  elif arg3_style == "antique_engraved_sepia":
    bcol = (62, 48, 38)
    bthick = rng.choice([1, 2])
  elif arg3_style == "pastel_choropleth":
    bcol = rng.choice([(68, 66, 62), (92, 88, 84), (42, 42, 44)])
    bthick = rng.choice([1, 1, 2])
  else:
    bcol = rng.choice([(40, 40, 44), (68, 56, 52), (140, 42, 42)])
    bthick = rng.choice([1, 2])
  _draw_border_stroke(img_u8, pol_edge_1px, bcol, bthick, arg4_dashed=dashed, arg5_ribbon_color=rib_col)

  #Step 5: Draw clean non-colliding ASCII-safe labels near pole of inaccessibility (distractor=1, NOT border!)
  pil_img = Image.fromarray(img_u8, mode="RGB")
  draw = ImageDraw.Draw(pil_img)
  txt_mask_img = Image.new("L", (cw, ch), 0)
  txt_draw = ImageDraw.Draw(txt_mask_img)
  placed_boxes = []

  for uid in uids:
    u_m = (gt == uid)
    area_u = int(np.count_nonzero(u_m))
    if area_u < 220:
      continue
    nm_raw = str(names.get(uid, f"Prov {uid}"))
    lbl = unicodedata.normalize("NFKD", nm_raw).encode("ascii", "ignore").decode("ascii").strip() or f"Prov {uid}"
    if rng.random() < 0.20:
      lbl = " ".join(list(lbl[:7]))
    dt_u = ndimage.distance_transform_edt(u_m)
    cy, cx = np.unravel_index(int(np.argmax(dt_u)), dt_u.shape)
    fsize = rng.randint(10, 15)
    try:
      font = ImageFont.truetype(rng.choice(arg5_fonts), fsize) if arg5_fonts else ImageFont.load_default()
    except Exception:
      font = ImageFont.load_default()
    tb = draw.textbbox((0, 0), lbl, font=font)
    tw, th = max(8, tb[2] - tb[0]), max(8, tb[3] - tb[1])
    px = max(4, min(cw - tw - 4, int(cx - tw * 0.5)))
    py = max(4, min(ch - th - 4, int(cy - th * 0.5)))
    if any(not (px + tw + 4 < bx0 or px > bx1 + 4 or py + th + 3 < by0 or py > by1 + 3) for (bx0, by0, bx1, by1) in placed_boxes):
      continue
    placed_boxes.append((px, py, px + tw, py + th))
    tcol = rng.choice([(25, 25, 28), (48, 32, 28), (18, 52, 96), (130, 28, 28)])
    draw.text((px, py), lbl, fill=tcol, font=font)
    txt_draw.text((px, py), lbl, fill=255, font=font)
    if rng.random() < 0.65:
      cx_d = max(3, min(cw - 4, px - 5))
      cy_d = max(3, min(ch - 4, py + th // 2))
      dcol = rng.choice([(20, 20, 22), (175, 28, 28), (22, 65, 165)])
      draw.ellipse([cx_d - 2, cy_d - 2, cx_d + 2, cy_d + 2], fill=dcol)
      txt_draw.ellipse([cx_d - 3, cy_d - 3, cx_d + 3, cy_d + 3], fill=255)

  gt_dist |= (np.array(txt_mask_img, dtype=np.uint8) > 40)
  out_u8 = np.array(pil_img, dtype=np.uint8)

  #Controlled realistic partial occlusions on ~40% of synthetic plates (fold crease shadow or border-crossing legend/stamp)
  if rng.random() < 0.40:
    occ_kind = rng.choice(["fold_crease", "stamp_corner"])
    if occ_kind == "fold_crease":
      if rng.random() < 0.5:
        fy = rng.randint(int(0.25 * ch), int(0.75 * ch))
        yy_f = np.abs(np.arange(ch, dtype=np.float32) - fy)[:, None, None]
        shade = 1.0 - 0.16 * np.exp(-(yy_f ** 2) / 18.0)
      else:
        fx = rng.randint(int(0.25 * cw), int(0.75 * cw))
        xx_f = np.abs(np.arange(cw, dtype=np.float32) - fx)[None, :, None]
        shade = 1.0 - 0.16 * np.exp(-(xx_f ** 2) / 18.0)
      out_u8 = np.clip(out_u8.astype(np.float32) * shade, 0, 255).astype(np.uint8)
    else:
      sx0, sy0 = (cw - 110, ch - 46) if rng.random() < 0.5 else (12, ch - 46)
      cv2.rectangle(out_u8, (sx0, sy0), (sx0 + 96, sy0 + 32), (242, 238, 226), -1)
      cv2.rectangle(out_u8, (sx0, sy0), (sx0 + 96, sy0 + 32), (65, 65, 65), 1)
      cv2.line(out_u8, (sx0 + 14, sy0 + 20), (sx0 + 82, sy0 + 20), (30, 30, 30), 2)
      gt_dist[sy0:sy0 + 33, sx0:sx0 + 97] = True

  #Optional realistic scan grain / JPEG artifact
  if rng.random() < 0.55:
    noise = np.random.default_rng(arg4_seed + 99).normal(0, rng.uniform(1.5, 4.5), size=out_u8.shape).astype(np.float32)
    out_u8 = np.clip(out_u8.astype(np.float32) + noise, 0, 255).astype(np.uint8)
  if rng.random() < 0.45:
    ok_e, enc = cv2.imencode(".jpg", cv2.cvtColor(out_u8, cv2.COLOR_RGB2BGR), [int(cv2.IMWRITE_JPEG_QUALITY), rng.randint(62, 92)])
    if ok_e:
      out_u8 = cv2.cvtColor(cv2.imdecode(enc, cv2.IMREAD_COLOR), cv2.COLOR_BGR2RGB)

  #Return statement
  return out_u8, gt, gt_border.astype(np.float32), gt_dist.astype(np.float32), {
    "has_unruled_exterior": has_unruled_ext,
    "names": names,
    "proj": arg6_proj,
    "source": "synthetic",
    "style": arg3_style,
  }


class CartoDataset(Dataset):
  """Lazy or pre-rendered dataset of `(feat_9ch, gt_border, gt_distractor, gt_regions)`."""

  def __init__(self, arg0_samples):
    self.samples = arg0_samples

  def __len__(self):
    return len(self.samples)

  def __getitem__(self, arg0_idx):
    rgb_u8, gt_reg, gt_brd, gt_dst = self.samples[arg0_idx]
    feat = csm.extract_cartosegnet_input_9ch(rgb_u8)
    return (
      torch.from_numpy(feat),
      torch.from_numpy(gt_brd[None, :, :]),
      torch.from_numpy(gt_dst[None, :, :]),
      torch.from_numpy(gt_reg.astype(np.int32)),
    )


def compute_loss_batch(arg0_bl, arg1_dl, arg2_emb, arg3_gt_brd, arg4_gt_dst, arg5_gt_reg, arg6_rng):
  """Combined BCE + Soft-Dice + Distractor + Contrastive Embedding Push-Pull Loss."""
  pos_w_b = torch.tensor([6.0], device=arg0_bl.device, dtype=arg0_bl.dtype)
  pos_w_d = torch.tensor([4.0], device=arg0_bl.device, dtype=arg0_bl.dtype)
  bce_b = F.binary_cross_entropy_with_logits(arg0_bl, arg3_gt_brd, pos_weight=pos_w_b)
  pb = torch.sigmoid(arg0_bl)
  dice_b = 1.0 - (2.0 * (pb * arg3_gt_brd).sum() + 1.0) / (pb.sum() + arg3_gt_brd.sum() + 1.0)

  bce_d = F.binary_cross_entropy_with_logits(arg1_dl, arg4_gt_dst, pos_weight=pos_w_d)
  pd = torch.sigmoid(arg1_dl)
  dice_d = 1.0 - (2.0 * (pd * arg4_gt_dst).sum() + 1.0) / (pd.sum() + arg4_gt_dst.sum() + 1.0)

  #Vectorized intra-region pull (including across rivers/text!) vs cross-region push
  emb_loss = torch.tensor(0.0, device=arg0_bl.device, dtype=torch.float32)
  bs, _, hh, ww = arg2_emb.shape
  n_valid = 0
  for bi in range(bs):
    reg = arg5_gt_reg[bi]
    e = arg2_emb[bi].float()  #16 x H x W
    ys = torch.randint(4, hh - 4, (512,), device=arg0_bl.device)
    xs = torch.randint(4, ww - 4, (512,), device=arg0_bl.device)
    dy = torch.randint(-36, 37, (512,), device=arg0_bl.device)
    dx = torch.randint(-36, 37, (512,), device=arg0_bl.device)
    ys2 = (ys + dy).clamp(0, hh - 1)
    xs2 = (xs + dx).clamp(0, ww - 1)

    r1 = reg[ys, xs]
    r2 = reg[ys2, xs2]
    both_fg = (r1 > 0) & (r2 > 0)
    if not torch.any(both_fg):
      continue
    e1 = e[:, ys, xs]
    e2 = e[:, ys2, xs2]
    cos_sim = (e1 * e2).sum(dim=0)
    same = both_fg & (r1 == r2)
    diff = both_fg & (r1 != r2)
    l_s = F.relu(0.90 - cos_sim[same]).pow(2).mean() if torch.any(same) else torch.tensor(0.0, device=arg0_bl.device)
    l_d = F.relu(cos_sim[diff] - 0.10).pow(2).mean() if torch.any(diff) else torch.tensor(0.0, device=arg0_bl.device)
    emb_loss = emb_loss + l_s + 1.4 * l_d
    n_valid += 1

  emb_loss = emb_loss / max(1, n_valid)
  total = 0.45 * (bce_b + dice_b) + 0.30 * (bce_d + dice_d) + 0.65 * emb_loss
  return total


def _extract_real_border_and_distractor(arg0_rgb_u8, arg1_gt_reg, arg2_has_unruled=False):
  """Computes 2-px political border targets and auto-mined real typography/river/graticule distractors."""
  gt = arg1_gt_reg
  land = gt > 0
  b_r = (gt[:, :-1] != gt[:, 1:]) & (gt[:, :-1] > 0) & (gt[:, 1:] > 0)
  b_d = (gt[:-1, :] != gt[1:, :]) & (gt[:-1, :] > 0) & (gt[1:, :] > 0)
  if arg2_has_unruled:
    b_r |= ((gt[:, :-1] > 0) != (gt[:, 1:] > 0))
    b_d |= ((gt[:-1, :] > 0) != (gt[1:, :] > 0))
  pol = np.zeros(gt.shape, dtype=bool)
  pol[:, :-1] |= b_r
  pol[:-1, :] |= b_d
  gt_brd = cv2.dilate(pol.astype(np.uint8), np.ones((2, 2), dtype=np.uint8)) > 0

  #Auto-mine real typography, rivers & graticules safely >=4 px away from true political borders
  gray = cv2.cvtColor(arg0_rgb_u8, cv2.COLOR_RGB2GRAY)
  bh = cv2.morphologyEx(gray, cv2.MORPH_BLACKHAT, cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (9, 9)))
  hsv = cv2.cvtColor(arg0_rgb_u8, cv2.COLOR_RGB2HSV)
  blue_riv = (hsv[:, :, 0] >= 88) & (hsv[:, :, 0] <= 128) & (hsv[:, :, 1] >= 48) & (hsv[:, :, 2] >= 70) & land
  near_brd = ndimage.distance_transform_edt(~gt_brd) <= 3.8
  gt_dist = ((bh >= 18) | blue_riv) & (~near_brd)
  return gt_brd.astype(np.float32), gt_dist.astype(np.float32)


def _load_real_gt_split(arg0_manifest_path, arg1_bench_n, arg2_train_tiles, arg3_seed):
  """Loads VLM-verified real maps (`in_sample_128.json` or manifest), creates balanced split, and samples 512x512 tiles."""
  with open(arg0_manifest_path, "r", encoding="utf-8-sig") as fh:
    man = json.load(fh)
  base_dir = os.path.dirname(os.path.abspath(arg0_manifest_path))
  items = list(man.get("verified_samples") or man.get("real_samples") or man.get("samples") or [])
  items = [x for x in items if str(x.get("source") or "web") != "synthetic"]
  if not items:
    raise RuntimeError(f"No real samples found in {arg0_manifest_path}")

  #Respect explicit `in_split` (`in_train` vs `in_val`) if present; otherwise stratified split by source bucket
  has_in_split = any("in_split" in x for x in items)
  if has_in_split and arg1_bench_n <= sum(1 for x in items if x.get("in_split") == "in_val"):
    bench_items = [x for x in items if x.get("in_split") == "in_val"][:arg1_bench_n]
    used_ids = {str(x["id"]) for x in bench_items}
    train_items = [x for x in items if str(x["id"]) not in used_ids]
  else:
    src_buckets = {}
    for it in sorted(items, key=lambda x: str(x.get("id") or "")):
      src_buckets.setdefault(str(it.get("source") or "web"), []).append(it)
    bench_items = []
    used_ids = set()
    keys_sorted = sorted(src_buckets.keys())
    per_src_quota = max(1, int(arg1_bench_n) // max(1, len(keys_sorted)))
    for k in keys_sorted:
      arr = src_buckets[k]
      take_n = min(per_src_quota, max(1, len(arr) // 2)) if len(arr) >= 2 else 0
      for it in arr[:take_n]:
        if len(bench_items) < arg1_bench_n:
          bench_items.append(it)
          used_ids.add(str(it["id"]))
    for it in items:
      if len(bench_items) >= arg1_bench_n:
        break
      sid = str(it["id"])
      if sid not in used_ids:
        bench_items.append(it)
        used_ids.add(sid)
    train_items = [x for x in items if str(x["id"]) not in used_ids]

  def _load_one(arg_it):
    rgb_p = os.path.join(base_dir, arg_it["rgb_rel"]) if "rgb_rel" in arg_it else arg_it["rgb_path"]
    gt_p = os.path.join(base_dir, arg_it["gt_rel"]) if "gt_rel" in arg_it else arg_it["gt_path"]
    rgb = np.array(Image.open(rgb_p).convert("RGB"), dtype=np.uint8)
    gt_raw = np.array(Image.open(gt_p), dtype=np.int32)
    if gt_raw.ndim == 3:
      gt_raw = gt_raw[:, :, 0]
    gt_brd, gt_dst = _extract_real_border_and_distractor(rgb, gt_raw, bool(arg_it.get("has_unruled_exterior", False)))
    meta = {
      "has_unruled_exterior": bool(arg_it.get("has_unruled_exterior", False)),
      "id": str(arg_it["id"]),
      "names": {int(k): v for k, v in (arg_it.get("unit_names") or {}).items()},
      "source": str(arg_it.get("source") or "web"),
      "style": str(arg_it.get("style_tag") or arg_it.get("source") or "real_map"),
    }
    return rgb, gt_raw, gt_brd, gt_dst, meta

  bench_samples = [_load_one(it) for it in bench_items]
  raw_train = [_load_one(it) for it in train_items]

  rng = random.Random(arg3_seed + 505)
  train_tiles = []
  for ti in range(arg2_train_tiles):
    if not raw_train:
      break
    src_rgb, src_gt, _, _, src_meta = raw_train[ti % len(raw_train)]
    has_unr = src_meta["has_unruled_exterior"]
    scale_aug = rng.uniform(0.86, 1.16)
    sh, sw = src_rgb.shape[:2]
    nw = max(512, int(round(sw * scale_aug)))
    nh = max(512, int(round(sh * scale_aug)))
    if min(nh, nw) < 512:
      k_up = 512.0 / float(min(nh, nw))
      nh, nw = max(512, int(round(nh * k_up))), max(512, int(round(nw * k_up)))
    rgb_s = cv2.resize(src_rgb, (nw, nh), interpolation=cv2.INTER_AREA if nw < sw else cv2.INTER_LINEAR)
    gt_s = cv2.resize(src_gt.astype(np.int32), (nw, nh), interpolation=cv2.INTER_NEAREST)

    y0 = rng.randint(0, nh - 512) if nh > 512 else 0
    x0 = rng.randint(0, nw - 512) if nw > 512 else 0
    rgb_c = rgb_s[y0:y0 + 512, x0:x0 + 512].copy()
    gt_c = gt_s[y0:y0 + 512, x0:x0 + 512].copy()

    if rng.random() < 0.5:
      rgb_c = np.fliplr(rgb_c).copy()
      gt_c = np.fliplr(gt_c).copy()
    if rng.random() < 0.65:
      alpha = rng.uniform(0.90, 1.10)
      beta = rng.uniform(-10.0, 10.0)
      rgb_c = np.clip(rgb_c.astype(np.float32) * alpha + beta, 0, 255).astype(np.uint8)
    if rng.random() < 0.35:
      ok_e, enc = cv2.imencode(".jpg", cv2.cvtColor(rgb_c, cv2.COLOR_RGB2BGR), [int(cv2.IMWRITE_JPEG_QUALITY), rng.randint(68, 92)])
      if ok_e:
        rgb_c = cv2.cvtColor(cv2.imdecode(enc, cv2.IMREAD_COLOR), cv2.COLOR_BGR2RGB)

    brd_c, dst_c = _extract_real_border_and_distractor(rgb_c, gt_c, has_unr)
    train_tiles.append((rgb_c, gt_c, brd_c, dst_c))

  #Return statement
  return train_tiles, bench_samples, len(raw_train)


def main():
  parser = argparse.ArgumentParser(description="Train & evaluate Harbinger-Next CartoSegNet across real + multi-projection maps.")
  parser.add_argument("--train-tiles", type=int, default=960)
  parser.add_argument("--bench-maps", type=int, default=32)
  parser.add_argument("--synth-bench-maps", type=int, default=64)
  parser.add_argument("--epochs", type=int, default=20)
  parser.add_argument("--batch-size", type=int, default=8)
  parser.add_argument("--lr", type=float, default=4.5e-4)
  parser.add_argument("--out-ckpt", default=os.path.join(TRACE_DIR, "models/cartosegnet_v7.pt"))
  parser.add_argument("--out-bench-dir", default=os.path.join(SVEA_ROOT, "tests/harbinger_v7_train"))
  parser.add_argument("--seed", type=int, default=2026)
  parser.add_argument("--eval-only", action="store_true")
  parser.add_argument("--real-gt-manifest", default="", help="Optional VLM-verified real-map corpus manifest JSON.")
  parser.add_argument("--real-mix-synth", type=int, default=420, help="Clean multi-projection synthetic regulariser tiles mixed during real training.")
  parser.add_argument("--render-matrix-dir", default="")
  parser.add_argument("--log-path", default="")
  args = parser.parse_args()

  t0 = time.time()
  random.seed(args.seed)
  np.random.seed(args.seed)
  torch.manual_seed(args.seed)

  fonts = _load_font_paths()
  train_polys, bench_polys = _load_polygon_windows(SVEA_ROOT)
  print(f"[train_cartosegnet] Loaded polygons: train={len(train_polys)} bench={len(bench_polys)} fonts={len(fonts)}", flush=True)

  synth_bench = []
  for bi in range(args.synth_bench_maps):
    style = STYLES[bi % len(STYLES)]
    proj = PROJECTIONS[(bi // len(STYLES) + bi) % len(PROJECTIONS)]
    sz = 512 if args.synth_bench_maps > 32 else 640
    rgb, gt_r, gt_b, gt_d, meta = render_historical_sample(bench_polys, sz, sz, style, args.seed + 90000 + bi, fonts, arg6_proj=proj)
    synth_bench.append((rgb, gt_r, gt_b, gt_d, meta))

  real_train_tiles = []
  if args.real_gt_manifest:
    real_t_n = max(128, int(args.train_tiles) - max(0, int(args.real_mix_synth)))
    real_train_tiles, real_bench, n_src = _load_real_gt_split(args.real_gt_manifest, args.bench_maps, real_t_n, args.seed)
    bench_samples = real_bench
    print(f"[train_cartosegnet] Real GT corpus: train_src={n_src} real_crops={len(real_train_tiles)} held_out_real={len(real_bench)}", flush=True)
  else:
    bench_samples = synth_bench[:args.bench_maps]

  device = "cuda" if torch.cuda.is_available() else "cpu"
  if args.eval_only:
    model, dev_loaded = csm.load_cartosegnet(args.out_ckpt, device)
    if model is None:
      print(f"[eval_only] ERROR: checkpoint missing at {args.out_ckpt}", flush=True)
      sys.exit(2)
    os.makedirs(args.out_bench_dir, exist_ok=True)
    if args.real_gt_manifest:
      scores_r, per_st_r, per_src_r, preds_r, ms_r, mmin_r, miou_r, bf1_r = emv.evaluate_bench_samples(bench_samples, model, dev_loaded)
      print(f"[eval_only_real] bench{len(scores_r)} mean_gt={ms_r:.4f} min_gt={mmin_r:.4f} mIoU={miou_r:.4f} bF1={bf1_r:.4f} per_source={ {k: round(float(np.mean(v)), 4) for k, v in sorted(per_src_r.items())} }", flush=True)
      with open(os.path.join(args.out_bench_dir, f"bench_real{len(scores_r)}_summary.json"), "w", encoding="utf-8") as fh:
        json.dump({
          "mean_bf1": round(bf1_r, 4), "mean_gt_score": round(ms_r, 4), "mean_miou": round(miou_r, 4), "min_sample_gt_score": round(mmin_r, 4),
          "per_sample": scores_r, "per_source_mean": {k: round(float(np.mean(v)), 4) for k, v in sorted(per_src_r.items())},
          "per_style_mean": {k: round(float(np.mean(v)), 4) for k, v in sorted(per_st_r.items())}, "sample_count": len(scores_r),
        }, fh, indent=2)
      if args.render_matrix_dir:
        emv.render_bench_matrices(bench_samples, preds_r, scores_r, args.render_matrix_dir, arg4_log_path=args.log_path, arg5_fonts=fonts, arg6_prefix=f"bench{len(scores_r)}_real", arg7_cols=8)
    scores_s, per_st_s, _, preds_s, ms_s, mmin_s, miou_s, bf1_s = emv.evaluate_bench_samples(synth_bench, model, dev_loaded)
    print(f"[eval_only_synth] bench{len(scores_s)} mean_gt={ms_s:.4f} min_gt={mmin_s:.4f} mIoU={miou_s:.4f} bF1={bf1_s:.4f}", flush=True)
    with open(os.path.join(args.out_bench_dir, f"bench_synth{len(scores_s)}_summary.json"), "w", encoding="utf-8") as fh:
      json.dump({
        "mean_bf1": round(bf1_s, 4), "mean_gt_score": round(ms_s, 4), "mean_miou": round(miou_s, 4), "min_sample_gt_score": round(mmin_s, 4),
        "per_sample": scores_s, "per_style_mean": {k: round(float(np.mean(v)), 4) for k, v in sorted(per_st_s.items())}, "sample_count": len(scores_s),
      }, fh, indent=2)
    if args.render_matrix_dir:
      emv.render_bench_matrices(synth_bench, preds_s, scores_s, args.render_matrix_dir, arg4_log_path="", arg5_fonts=fonts, arg6_prefix=f"bench{len(scores_s)}_synth", arg7_cols=8)
    return

  train_samples = list(real_train_tiles)
  synth_n = int(args.real_mix_synth) if args.real_gt_manifest else int(args.train_tiles)
  for ti in range(synth_n):
    style = STYLES[ti % len(STYLES)]
    proj = PROJECTIONS[(ti // len(STYLES) + ti) % len(PROJECTIONS)]
    rgb, gt_r, gt_b, gt_d, _ = render_historical_sample(train_polys, 512, 512, style, args.seed + 1000 + ti, fonts, arg6_proj=proj)
    train_samples.append((rgb, gt_r, gt_b, gt_d))
    if (ti + 1) % 150 == 0:
      print(f"  rendered synth train {ti + 1}/{synth_n} ({time.time() - t0:.1f}s)", flush=True)

  model = csm.CartoSegNet(arg0_in_ch=9, arg1_embed_dim=16, arg2_pretrained=True).to(device)
  opt = torch.optim.AdamW(model.parameters(), lr=args.lr, weight_decay=1e-4)
  sched = torch.optim.lr_scheduler.CosineAnnealingLR(opt, T_max=args.epochs, eta_min=2e-5)
  dl = DataLoader(CartoDataset(train_samples), batch_size=args.batch_size, shuffle=True, num_workers=0, pin_memory=True)

  amp_dtype = torch.bfloat16 if (device == "cuda" and torch.cuda.is_bf16_supported()) else torch.float16
  best_score = 0.0
  os.makedirs(os.path.dirname(os.path.abspath(args.out_ckpt)), exist_ok=True)
  rng_t = random.Random(args.seed + 7)

  for ep in range(1, args.epochs + 1):
    model.train()
    loss_acc = 0.0
    for fx, gb, gd, gr in dl:
      fx = fx.to(device, non_blocking=True)
      gb = gb.to(device, non_blocking=True)
      gd = gd.to(device, non_blocking=True)
      gr = gr.to(device, non_blocking=True)
      opt.zero_grad(set_to_none=True)
      with torch.amp.autocast("cuda", dtype=amp_dtype, enabled=(device == "cuda")):
        bl, dl_out, emb = model(fx)
        loss = compute_loss_batch(bl, dl_out, emb, gb, gd, gr, rng_t)
      loss.backward()
      torch.nn.utils.clip_grad_norm_(model.parameters(), 2.0)
      opt.step()
      loss_acc += float(loss.item())
    sched.step()
    avg_loss = loss_acc / max(1, len(dl))

    if ep in (4, 8, 12, 16, args.epochs) or ep == args.epochs:
      scores, per_style, per_src, preds, mean_s, min_s, mean_miou, mean_bf1 = emv.evaluate_bench_samples(bench_samples, model, device)
      print(f"[ep {ep}/{args.epochs}] loss={avg_loss:.4f} bench{len(scores)} mean_gt={mean_s:.4f} min_gt={min_s:.4f} mIoU={mean_miou:.4f} bF1={mean_bf1:.4f} ({time.time() - t0:.1f}s)", flush=True)
      if mean_s >= best_score:
        best_score = mean_s
        torch.save({
          "embed_dim": 16,
          "epoch": ep,
          "mean_gt_score": round(mean_s, 4),
          "min_sample_gt_score": round(min_s, 4),
          "model_state": model.state_dict(),
        }, args.out_ckpt)
        os.makedirs(args.out_bench_dir, exist_ok=True)
        with open(os.path.join(args.out_bench_dir, "bench_32_summary.json"), "w", encoding="utf-8") as fh:
          json.dump({
            "mean_bf1": round(mean_bf1, 4),
            "mean_gt_score": round(mean_s, 4),
            "mean_miou": round(mean_miou, 4),
            "min_sample_gt_score": round(min_s, 4),
            "per_sample": scores,
            "per_source_mean": {k: round(float(np.mean(v)), 4) for k, v in sorted(per_src.items())},
            "per_style_mean": {k: round(float(np.mean(v)), 4) for k, v in sorted(per_style.items())},
            "sample_count": len(scores),
          }, fh, indent=2)
    else:
      print(f"[ep {ep}/{args.epochs}] loss={avg_loss:.4f} ({time.time() - t0:.1f}s)", flush=True)


if __name__ == "__main__":
  main()
