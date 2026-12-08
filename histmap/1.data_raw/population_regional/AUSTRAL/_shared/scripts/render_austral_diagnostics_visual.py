"""Renders Pacific-centred (108E-105W, 50S-22N) 300 DPI cartographic diagnostic sheets for AUSTRAL.

Outputs inside `AUSTRAL/_shared/sites_austral_oceania/diagnostics_visual/`:
  1. `kriged_periods_overview.png` — Mid-period kriging & fluvial alignment audit (`05_central_east_polynesia_expansion.png` + `popc_1000.png`).
  2. `population_benchmarks_overview.png` — Late-period kriging & numerically sorted latest population benchmark audit (`07_classic_maori_pa_pacific_polities.png` + `popc_2026.png`).
  3. `06_velkscala_austral_verification.png` — Refreshed 6-panel AUSTRAL-masked verification (`1000, 1800, 1900, 2000 AD` + `2000 AD Rural` + `2000 AD Urban & Micro-Islands` with legible urban symbolisation).
  4. `austral_epochs_overview.png` — Pacific-centred 8-panel chronological check (`-10000, -3000, -1000, 0, 1000, 1300, 1500, 1900 AD`) confirming pre-settlement gating and Hollinger inland-water masking.
"""

import glob
import json
import os
import re
import sys

import matplotlib
matplotlib.use("Agg")
import matplotlib.colors as mcolors
import matplotlib.pyplot as plt
import matplotlib.ticker as mticker
from matplotlib.collections import LineCollection
import numpy as np
from PIL import Image

SVEA_ROOT = r"f:\Active Projects\Project 1509 - SVEA"
_SHARED_DIR = os.path.join(SVEA_ROOT, "histmap", "1.data_raw", "population_regional", "_shared")
if _SHARED_DIR not in sys.path:
  sys.path.insert(0, _SHARED_DIR)
_vpu_lib = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..")
while _vpu_lib and not os.path.isdir(os.path.join(_vpu_lib, "_shared", "lib")):
  _p = os.path.dirname(_vpu_lib)
  if _p == _vpu_lib: break
  _vpu_lib = _p
_vpu_lib = os.path.join(_vpu_lib, "_shared", "lib")
if os.path.isdir(_vpu_lib) and _vpu_lib not in sys.path: sys.path.insert(0, _vpu_lib)
import viscount_plot_utils as vpu
AUSTRAL_DIR = os.path.join(SVEA_ROOT, "histmap", "1.data_raw", "population_regional", "AUSTRAL")
DOMAIN_DIR = os.path.join(AUSTRAL_DIR, "_shared", "sites_austral_oceania")
VIS_DIR = os.path.join(DOMAIN_DIR, "diagnostics_visual")
MASK_PNG = os.path.join(DOMAIN_DIR, "config", "austral_domain_mask.png")
VELK_URB_DIR = os.path.join(SVEA_ROOT, "histmap", "2.data_cleaning", "population_Velkscala", "population_urban_rasters")
DOC_HUBS_JSON = os.path.join(DOMAIN_DIR, "config", "documented_urban_hubs.json")

GRID_W, GRID_H = 4320, 2160
LON_MIN_PAC, LON_MAX_PAC = 108.0, 255.0
LAT_MIN_PAC, LAT_MAX_PAC = -50.0, 22.0
EXTENT_PAC = [LON_MIN_PAC, LON_MAX_PAC, LAT_MIN_PAC, LAT_MAX_PAC]
MID_LAT = 0.5 * (LAT_MIN_PAC + LAT_MAX_PAC)
GEO_ASPECT = 1.0 / max(0.25, float(np.cos(np.radians(MID_LAT))))


def format_plain_log_tick (arg0_value, arg1_pos=None):
  """Formats logarithmic ticks using European decimals and semantic abbreviations."""
  val = float(arg0_value)
  if not np.isfinite(val) or val <= 0.0:
    return ""
  if val >= 1e9:
    s = f"{val / 1e9:.2f}".rstrip("0").rstrip(".")
    return f"{s.replace('.', ',')}B"
  if val >= 1e6:
    s = f"{val / 1e6:.2f}".rstrip("0").rstrip(".")
    return f"{s.replace('.', ',')}M"
  if val >= 1e3:
    s = f"{val / 1e3:.1f}".rstrip("0").rstrip(".")
    return f"{s.replace('.', ',')}k"
  if val >= 1.0:
    if abs(val - round(val)) < 1e-6:
      return str(int(round(val)))
    return f"{val:.2f}".rstrip("0").rstrip(".").replace(".", ",")
  if val >= 1e-4:
    digits = 2 if val >= 0.01 else (3 if val >= 0.001 else 4)
    return f"{val:.{digits}f}".rstrip("0").rstrip(".").replace(".", ",")
  return f"{val:.5f}".rstrip("0").rstrip(".").replace(".", ",")


def format_plain_linear_tick (arg0_value, arg1_pos=None):
  """Formats linear numeric ticks using EN-GB European decimal commas."""
  val = float(arg0_value)
  if not np.isfinite(val):
    return ""
  if abs(val) < 1e-12:
    return "0"
  if abs(val) >= 1000.0:
    return format_plain_log_tick(val)
  return f"{val:.2f}".rstrip("0").rstrip(".").replace(".", ",")


def format_pacific_lon (arg0_value, arg1_pos=None):
  """Formats shifted `[108..255]` longitudes cleanly as `120°E`, `180°`, `150°W`."""
  v = float(arg0_value)
  if abs(v - 180.0) < 0.2:
    return "180°"
  if v < 180.0:
    return f"{int(round(v))}°E"
  return f"{int(round(360.0 - v))}°W"


def format_pacific_lat (arg0_value, arg1_pos=None):
  """Formats latitudes cleanly as `40°S`, `0°`, `20°N`."""
  v = float(arg0_value)
  if abs(v) < 0.2:
    return "0°"
  if v < 0.0:
    return f"{int(round(abs(v)))}°S"
  return f"{int(round(v))}°N"


def decode_float32_png (arg0_png_path):
  """Decodes a 4320x2160 big-endian float32 RGBA GeoPNG."""
  if not arg0_png_path or not os.path.isfile(arg0_png_path):
    return np.zeros((GRID_H, GRID_W), dtype=np.float32), np.zeros((GRID_H, GRID_W), dtype=bool)
  raw = np.asarray(Image.open(arg0_png_path).convert("RGBA"), dtype=np.uint8)
  nz = (raw[:, :, 0] > 0) | (raw[:, :, 1] > 0) | (raw[:, :, 2] > 0) | (raw[:, :, 3] > 0)
  f32 = raw.reshape(-1, 4).copy().view(">f4").reshape(raw.shape[:2])
  valid = nz & np.isfinite(f32) & (f32 > 0.0)
  return np.where(valid, f32, 0.0), valid


def decode_domain_mask ():
  """Loads the 4320x2160 boolean `austral_domain_mask.png`."""
  dm = np.asarray(Image.open(MASK_PNG).convert("RGBA"), dtype=np.uint8)
  return (dm[:, :, 3] > 0) & (dm[:, :, :3].sum(axis=2) > 0)


def crop_pacific_grid (arg0_arr):
  """Extracts the continuous Pacific window `[108°E..105°W, 50°S..22°N]` from a 4320x2160 global grid."""
  r0 = int(round((90.0 - LAT_MAX_PAC) * GRID_H / 180.0))
  r1 = int(round((90.0 - LAT_MIN_PAC) * GRID_H / 180.0))
  c_e0 = int(round((LON_MIN_PAC + 180.0) * GRID_W / 360.0))
  c_w1 = int(round((LON_MAX_PAC - 180.0) * GRID_W / 360.0))
  return np.concatenate([arg0_arr[r0:r1, c_e0:GRID_W], arg0_arr[r0:r1, 0:c_w1]], axis=1)


def extract_pacific_lines (arg0_geojson_path):
  """Loads Natural Earth line/polygon outlines wrapped continuously across `180°` into `[108..255]`."""
  if not arg0_geojson_path or not os.path.isfile(arg0_geojson_path):
    return []
  gj = json.load(open(arg0_geojson_path, "r", encoding="utf-8"))
  segs = []

  def accept_ring (arg0_coords):
    cur = []
    prev_lon = None
    for pt in arg0_coords:
      if len(pt) < 2:
        continue
      lon_raw = float(pt[0])
      lat = float(pt[1])
      lon_s = lon_raw + 360.0 if lon_raw < 0.0 else lon_raw
      if prev_lon is not None and abs(lon_s - prev_lon) > 120.0:
        if len(cur) >= 2:
          xs = [q[0] for q in cur]
          ys = [q[1] for q in cur]
          if max(xs) >= LON_MIN_PAC and min(xs) <= LON_MAX_PAC and max(ys) >= LAT_MIN_PAC and min(ys) <= LAT_MAX_PAC:
            segs.append(cur)
        cur = []
      cur.append((lon_s, lat))
      prev_lon = lon_s
    if len(cur) >= 2:
      xs = [q[0] for q in cur]
      ys = [q[1] for q in cur]
      if max(xs) >= LON_MIN_PAC and min(xs) <= LON_MAX_PAC and max(ys) >= LAT_MIN_PAC and min(ys) <= LAT_MAX_PAC:
        segs.append(cur)

  for feat in gj.get("features", []):
    geom_raw = feat.get("geometry") or {}
    gt = geom_raw.get("type")
    coords = geom_raw.get("coordinates") or []
    if gt == "LineString":
      accept_ring(coords)
    elif gt == "MultiLineString":
      for line in coords:
        accept_ring(line)
    elif gt == "Polygon":
      for ring in coords:
        accept_ring(ring)
    elif gt == "MultiPolygon":
      for poly in coords:
        for ring in poly:
          accept_ring(ring)
  return segs


def load_pacific_basemap_lines ():
  """Loads Pacific-shifted coastline and river segments from shared Natural Earth caches."""
  gis_cands = [
    os.path.join(SVEA_ROOT, "histmap", "1.data_raw", "population_regional", "_shared", "gis_cache"),
    os.path.join(SVEA_ROOT, "histmap", "1.data_raw", "population_regional", "POLARIS", "_shared", "gis"),
  ]
  gcache = next((d for d in gis_cands if os.path.isdir(d)), None)
  if not gcache:
    return [], []
  coast_p = os.path.join(gcache, "ne_50m_coastline.geojson")
  riv_p = os.path.join(gcache, "ne_50m_rivers_lake_centerlines.geojson")
  return extract_pacific_lines(coast_p), extract_pacific_lines(riv_p)


def load_pacific_site_points ():
  """Loads observation catchments from `00_all_periods.geojson` wrapped into `[108..255]`."""
  target = os.path.join(DOMAIN_DIR, "geojson", "00_all_periods.geojson")
  if not os.path.isfile(target):
    return [], [], []
  gj = json.load(open(target, "r", encoding="utf-8"))
  lons, lats, weights = [], [], []
  for feat in gj.get("features", []):
    geom = feat.get("geometry") or {}
    props = feat.get("properties") or {}
    if props.get("is_unspecified_subregion") or geom.get("type") != "Point":
      continue
    coords = geom.get("coordinates") or []
    if len(coords) < 2:
      continue
    lon = float(coords[0])
    lat = float(coords[1])
    lon_s = lon + 360.0 if lon < 0.0 else lon
    if not (LON_MIN_PAC <= lon_s <= LON_MAX_PAC and LAT_MIN_PAC <= lat <= LAT_MAX_PAC):
      continue
    val = float(props.get("total_sites_all_periods") or props.get("site_count") or props.get("value") or 1.0)
    lons.append(lon_s)
    lats.append(lat)
    weights.append(max(1.0, val))
  return lons, lats, weights


def apply_pacific_basemap (arg0_ax, arg1_coast, arg2_rivers, arg3_dark=False):
  """Configures Pacific-centred limits, wrapped Natural Earth coastlines/rivers, and antimeridian guide."""
  ax = arg0_ax
  if arg3_dark:
    ax.set_facecolor("#0f172a")
    if arg1_coast:
      ax.add_collection(LineCollection(arg1_coast, colors="#64748b", linewidths=0.42, alpha=0.65, zorder=2.2))
    if arg2_rivers:
      ax.add_collection(LineCollection(arg2_rivers, colors="#38bdf8", linewidths=0.35, alpha=0.40, zorder=2.3))
    ax.axvline(180.0, color="#94a3b8", linestyle="--", linewidth=0.55, alpha=0.45, zorder=2.4)
  else:
    ax.set_facecolor("#f8fafc")
    if arg1_coast:
      ax.add_collection(LineCollection(arg1_coast, colors="#334155", linewidths=0.45, alpha=0.75, zorder=2.2))
    if arg2_rivers:
      ax.add_collection(LineCollection(arg2_rivers, colors="#2b6cb0", linewidths=0.38, alpha=0.50, zorder=2.3))
    ax.axvline(180.0, color="#64748b", linestyle="--", linewidth=0.50, alpha=0.40, zorder=2.4)
  ax.set_xlim(LON_MIN_PAC, LON_MAX_PAC)
  ax.set_ylim(LAT_MIN_PAC, LAT_MAX_PAC)
  ax.set_aspect(GEO_ASPECT)
  ax.set_xticks([120.0, 150.0, 180.0, 210.0, 240.0])
  ax.set_yticks([-40.0, -20.0, 0.0, 20.0])
  ax.xaxis.set_major_formatter(mticker.FuncFormatter(format_pacific_lon))
  ax.yaxis.set_major_formatter(mticker.FuncFormatter(format_pacific_lat))
  ax.grid(True, alpha=0.22, linewidth=0.4, color="#94a3b8" if arg3_dark else "#cbd5e1")


def apply_plain_log_cbar (arg0_cb, arg1_vmin, arg2_vmax):
  """Formats colorbar ticks with plain European numerals."""
  log_fmt = mticker.FuncFormatter(format_plain_log_tick)
  decades = [10.0 ** e for e in range(-4, 9) if arg1_vmin * 0.9 <= (10.0 ** e) <= arg2_vmax * 1.1]
  if len(decades) >= 2:
    arg0_cb.set_ticks(decades)
  arg0_cb.ax.yaxis.set_major_formatter(log_fmt)
  arg0_cb.ax.yaxis.set_minor_formatter(mticker.NullFormatter())


def sorted_popc_files (arg0_p_dir):
  """Returns `(year, path)` tuples sorted numerically by benchmark year."""
  out = []
  if not os.path.isdir(arg0_p_dir):
    return out
  for fn in os.listdir(arg0_p_dir):
    m = re.match(r"^popc_(-?\d+)\.png$", fn)
    if m:
      out.append((int(m.group(1)), os.path.join(arg0_p_dir, fn)))
  out.sort(key=lambda item: item[0])
  return out


def render_overview_sheet (arg0_krig_path, arg1_pop_path, arg2_out_png, arg3_title, arg4_coast, arg5_rivers, arg6_sites):
  """Renders a 300 DPI Pacific-centred 4-panel cartographic audit sheet."""
  plt.rcdefaults()
  plt.style.use("default")
  k_full, k_v_full = decode_float32_png(arg0_krig_path)
  k_pac = crop_pacific_grid(k_full)
  kv_pac = crop_pacific_grid(k_v_full)
  if int(kv_pac.sum()) == 0:
    return None

  p_full, p_v_full = decode_float32_png(arg1_pop_path)
  p_pac = crop_pacific_grid(p_full)
  pv_pac = crop_pacific_grid(p_v_full)

  k_raw = np.where(kv_pac, np.maximum(1e-4, k_pac), np.nan)
  sub_k = np.where(kv_pac, np.log10(np.maximum(1e-6, k_pac)), np.nan)
  p_raw = np.where(pv_pac, np.maximum(1e-3, p_pac), np.nan) if int(pv_pac.sum()) > 0 else k_raw

  log_zero = np.nan_to_num(sub_k, nan=float(np.nanmin(sub_k)))
  gy, gx = np.gradient(log_zero)
  grad_mag = np.where(np.isfinite(sub_k), np.sqrt(gx * gx + gy * gy), np.nan)

  fig, axes = plt.subplots(2, 2, figsize=(15.5, 9.2), dpi=300)
  log_fmt = mticker.FuncFormatter(format_plain_log_tick)
  lin_fmt = mticker.FuncFormatter(format_plain_linear_tick)
  lons, lats, wts = arg6_sites

  ax0, ax1, ax2, ax3 = axes[0, 0], axes[0, 1], axes[1, 0], axes[1, 1]

  # Panel A: Observation catchments across Pacific-centred AUSTRAL
  apply_pacific_basemap(ax0, arg4_coast, arg5_rivers, arg3_dark=False)
  if lons:
    w_arr = np.maximum(1.0, np.asarray(wts, dtype=float))
    w_vmax = max(10.0, float(np.nanpercentile(w_arr, 99)))
    sc = ax0.scatter(lons, lats, c=w_arr, norm=mcolors.LogNorm(vmin=1.0, vmax=w_vmax), s=6.5, cmap="plasma", alpha=0.82, zorder=3.0)
    cb0 = fig.colorbar(sc, ax=ax0, fraction=0.032, pad=0.02, format=log_fmt, label="Sites per Catchment")
    apply_plain_log_cbar(cb0, 1.0, w_vmax)
  ax0.set_title(f"(A) Observation Catchments & Rivers (n={len(lons)})", fontsize=10.2)

  # Panel B: Kriged surface
  k_fin = k_raw[np.isfinite(k_raw)]
  vmin_k = max(1e-4, float(np.nanpercentile(k_fin, 2))) if k_fin.size > 0 else 1e-4
  vmax_k = max(vmin_k * 10.0, float(np.nanpercentile(k_fin, 99.5))) if k_fin.size > 0 else 10.0
  im1 = ax1.imshow(k_raw, origin="upper", extent=EXTENT_PAC, cmap="viridis", norm=mcolors.LogNorm(vmin=vmin_k, vmax=vmax_k), interpolation="nearest", zorder=2.5)
  apply_pacific_basemap(ax1, arg4_coast, arg5_rivers, arg3_dark=False)
  cb1 = fig.colorbar(im1, ax=ax1, fraction=0.032, pad=0.02, format=log_fmt, label="Kriged Intensity")
  apply_plain_log_cbar(cb1, vmin_k, vmax_k)
  ax1.set_title(f"(B) Kriged Surface: {os.path.basename(arg0_krig_path)}", fontsize=10.2)

  # Panel C: Population benchmark surface
  p_fin = p_raw[np.isfinite(p_raw)]
  vmin_p = max(1e-3, float(np.nanpercentile(p_fin, 2))) if p_fin.size > 0 else 1e-2
  vmax_p = max(vmin_p * 10.0, float(np.nanpercentile(p_fin, 99.5))) if p_fin.size > 0 else 1000.0
  im2 = ax2.imshow(p_raw, origin="upper", extent=EXTENT_PAC, cmap="magma", norm=mcolors.LogNorm(vmin=vmin_p, vmax=vmax_p), interpolation="nearest", zorder=2.5)
  apply_pacific_basemap(ax2, arg4_coast, arg5_rivers, arg3_dark=False)
  cb2 = fig.colorbar(im2, ax=ax2, fraction=0.032, pad=0.02, format=log_fmt, label="Inhabitants per 5' Cell")
  apply_plain_log_cbar(cb2, vmin_p, vmax_p)
  ax2.set_title(f"(C) Population Benchmark: {os.path.basename(arg1_pop_path)}", fontsize=10.2)

  # Panel D: Local Spatial Gradient Sharpness
  vmax_g = float(np.nanpercentile(grad_mag, 98)) if np.isfinite(grad_mag).any() else 1.0
  im3 = ax3.imshow(grad_mag, origin="upper", extent=EXTENT_PAC, cmap="inferno", vmin=0.0, vmax=max(0.05, vmax_g), interpolation="nearest", zorder=2.5)
  apply_pacific_basemap(ax3, arg4_coast, arg5_rivers, arg3_dark=False)
  cb3 = fig.colorbar(im3, ax=ax3, fraction=0.032, pad=0.02, format=lin_fmt, label=r"Gradient $|\nabla \log_{10}(D)|$")
  cb3.ax.yaxis.set_major_formatter(lin_fmt)
  ax3.set_title("(D) Local Spatial Gradient Sharpness", fontsize=10.2)

  fig.suptitle(arg3_title, fontsize=12.5, fontweight="bold")
  fig.tight_layout(rect=[0, 0, 1, 0.95])
  vpu.save_viscount_figure(fig, arg2_out_png, dpi=300, arg3_options={"strict_layout": True, "verify_layout": True})
  return arg2_out_png


_CHAPTER_SETTLEMENTS_CACHE = None


def load_all_named_settlements ():
  """Loads deduplicated non-suburb named settlements from AUSTRAL's 16 chapter `*_settlements.json` files."""
  global _CHAPTER_SETTLEMENTS_CACHE
  if _CHAPTER_SETTLEMENTS_CACHE is not None:
    return _CHAPTER_SETTLEMENTS_CACHE
  pattern = os.path.join(AUSTRAL_DIR, "[1-3].*", "*", "*_settlements.json")
  by_name = {}
  for fp in sorted(glob.glob(pattern)):
    data = json.load(open(fp, "r", encoding="utf-8"))
    for rec in data.values():
      if rec.get("population_scope") == "suburb":
        continue
      nm = str(rec.get("name") or "").strip()
      coords = rec.get("coords") or []
      pop_map = rec.get("population") or {}
      if not nm or len(coords) < 2 or not pop_map:
        continue
      pts = []
      for yk, pv in pop_map.items():
        try:
          pts.append((int(float(yk)), float(pv)))
        except Exception:
          continue
      if not pts:
        continue
      pts.sort(key=lambda item: item[0])
      key = nm.replace(" (Metro)", "").strip().lower()
      cur = by_name.get(key)
      if cur is None:
        by_name[key] = {
          "name": nm.replace(" (Metro)", "").strip(),
          "lat": float(coords[0]),
          "lon": float(coords[1]),
          "pts": pts,
          "is_metro": rec.get("population_scope") == "metro",
        }
      else:
        # Merge trajectories preferring metro scope when overlapping
        merged = {y: p for y, p in cur["pts"]}
        for y, p in pts:
          if y not in merged or rec.get("population_scope") == "metro" or p > merged[y]:
            merged[y] = p
        cur["pts"] = sorted(merged.items(), key=lambda item: item[0])
        if rec.get("population_scope") == "metro":
          cur["is_metro"] = True
  _CHAPTER_SETTLEMENTS_CACHE = list(by_name.values())
  return _CHAPTER_SETTLEMENTS_CACHE


def load_hubs_for_year (arg0_year, arg1_min_pop):
  """Extracts Pacific-shifted named settlement hubs with interpolated population >= `arg1_min_pop` in `arg0_year`."""
  out = []
  for s in load_all_named_settlements():
    pts = s["pts"]
    pop = 0.0
    if arg0_year < pts[0][0]:
      pop = float(pts[0][1]) if (pts[0][0] - arg0_year) <= 50 else 0.0
    elif arg0_year > pts[-1][0]:
      pop = float(pts[-1][1]) if (arg0_year - pts[-1][0]) <= 30 else 0.0
    else:
      for i in range(len(pts)):
        if pts[i][0] == arg0_year:
          pop = float(pts[i][1])
          break
        if i + 1 < len(pts) and pts[i][0] < arg0_year < pts[i + 1][0]:
          y0, p0 = pts[i]
          y1, p1 = pts[i + 1]
          t = (arg0_year - y0) / max(1.0, y1 - y0)
          pop = (1.0 - t) * float(p0) + t * float(p1)
          break
    if pop >= arg1_min_pop:
      lon = float(s["lon"])
      lat = float(s["lat"])
      lon_s = lon + 360.0 if lon < 0.0 else lon
      if LON_MIN_PAC <= lon_s <= LON_MAX_PAC and LAT_MIN_PAC <= lat <= LAT_MAX_PAC:
        out.append({"name": s["name"], "lon": lon_s, "lat": lat, "pop": pop})
  out.sort(key=lambda r: -r["pop"])
  return out


def render_velkscala_austral_verification (arg0_dom_mask, arg1_coast, arg2_rivers):
  """Refreshes `06_velkscala_austral_verification.png` with AUSTRAL-masked totals and legible urban symbolisation."""
  p_dir = os.path.join(DOMAIN_DIR, "2.population_rasters")
  dom_pac = crop_pacific_grid(arg0_dom_mask.astype(np.uint8)) > 0

  plt.rcdefaults()
  plt.style.use("default")
  fig, axes = plt.subplots(2, 3, figsize=(18.0, 10.5), dpi=300, facecolor="white")
  log_fmt = mticker.FuncFormatter(format_plain_log_tick)
  norm_shared = mcolors.LogNorm(vmin=1e-2, vmax=2e4)

  panels = [
    (1000, "1000 AD — Substrata Total", "total", 1200.0),
    (1800, "1800 AD — Substrata Total", "total", 2000.0),
    (1900, "1900 AD — Substrata Total", "total", 15000.0),
    (2000, "2000 AD — Substrata Total", "total", 50000.0),
    (2000, "2000 AD — Rural Substrata (Zero Swiss-Cheese Check)", "rural", None),
    (2000, "2000 AD — Urban Cores & Micro-Island Floor", "urban", 100000.0),
  ]

  im_ref = None
  for idx_p, (ax, (yr, title, mode, hub_thresh)) in enumerate(zip(axes.flat, panels)):
    pop_f, _ = decode_float32_png(os.path.join(p_dir, f"popc_{yr}.png"))
    urb_f, _ = decode_float32_png(os.path.join(VELK_URB_DIR, f"population_urban_{yr}.png"))
    pop_pac = crop_pacific_grid(pop_f)
    urb_pac = crop_pacific_grid(urb_f)

    # Strictly mask to austral_domain_mask.png (eliminates western Indonesia / MANDALA / Hawai'i)
    pop_masked = np.where(dom_pac & (pop_pac > 0), pop_pac, 0.0)
    urb_masked = np.where(dom_pac & (urb_pac > 0), urb_pac, 0.0)

    if mode == "total":
      arr = np.maximum(pop_masked, urb_masked) if yr == 2000 else pop_masked
      cmap_use = "inferno"
    elif mode == "rural":
      arr = np.where(dom_pac & (pop_masked > 0), np.maximum(0.0, pop_masked - urb_masked), 0.0)
      cmap_use = "viridis"
    else:
      # Urban cores + tiny micro-islands (<10 pixels connected component)
      arr = np.where(urb_masked > 0, urb_masked, 0.0)
      cmap_use = "plasma"

    tot_pop = float(arr.sum())
    active_px = int((arr > 0).sum())
    plot_arr = np.where(arr > 0, np.clip(arr, 1e-2, 2e4), np.nan)

    apply_pacific_basemap(ax, arg1_coast, arg2_rivers, arg3_dark=False)
    # Paint subtle domain landmass silhouette underneath so urban cores & coastal bounds read clearly
    land_bg = np.where(dom_pac, 1.0, np.nan)
    ax.imshow(land_bg, origin="upper", extent=EXTENT_PAC, cmap=mcolors.ListedColormap(["#e2e8f0"]), interpolation="nearest", alpha=0.70, zorder=1.5)
    im = ax.imshow(plot_arr, origin="upper", extent=EXTENT_PAC, cmap=cmap_use, norm=norm_shared, interpolation="nearest", zorder=2.5)
    if idx_p == 0:
      im_ref = im

    # Legible urban symbolisation: subtle non-occluding hollow markers & concise callouts for top hubs only
    hubs = load_hubs_for_year(yr, hub_thresh) if hub_thresh is not None else []
    if hubs:
      top_hubs = hubs[:40] if mode != "urban" else hubs[:24]
      xs = [h["lon"] for h in top_hubs]
      ys = [h["lat"] for h in top_hubs]
      ax.scatter(
        xs, ys,
        s=18.0 if mode == "urban" else 7.0,
        facecolors="none",
        edgecolors="#0369a1" if mode == "urban" else "#0284c7",
        linewidths=0.80 if mode == "urban" else 0.50,
        alpha=0.88 if mode == "urban" else 0.65,
        zorder=3.8,
      )
      placed = []
      for h in top_hubs[:25]:
        if len(placed) >= 6:
          break
        if any(abs(h["lon"] - px) < 13.0 and abs(h["lat"] - py) < 7.0 for px, py in placed):
          continue
        placed.append((h["lon"], h["lat"]))
        short_nm = h["name"].split(" - ")[0].strip()
        if len(short_nm) > 16:
          short_nm = short_nm[:15].rstrip() + "…"
        lbl = f"{short_nm} ({format_plain_log_tick(h['pop'])})"
        ax.annotate(
          lbl,
          xy=(h["lon"], h["lat"]),
          xytext=(5, 4),
          textcoords="offset points",
          fontsize=6.3,
          color="#0f172a",
          bbox=dict(boxstyle="round,pad=0.16", fc="white", ec="#0369a1", alpha=0.88, lw=0.5),
          zorder=4.5,
        )

    ax.set_title(
      f"{title}\n(AUSTRAL sum={format_plain_log_tick(tot_pop)}, active_px={active_px:,})",
      fontsize=9.5,
      color="#0f172a",
      pad=5,
    )
    ax.tick_params(colors="#1e293b", labelsize=7.5)

  fig.suptitle(
    "Project AUSTRAL (Oceania) — Strictly Masked Substrata & Urban Surface Verification (1000–2000 AD)",
    fontsize=13.0,
    fontweight="bold",
    color="#0f172a",
  )
  fig.subplots_adjust(left=0.04, right=0.97, top=0.90, bottom=0.12, wspace=0.16, hspace=0.26)
  cax = fig.add_axes([0.24, 0.055, 0.52, 0.018])
  cb = fig.colorbar(im_ref, cax=cax, orientation="horizontal")
  cb.set_ticks([1e-2, 1e-1, 1.0, 10.0, 100.0, 1000.0, 10000.0])
  cb.ax.xaxis.set_major_formatter(log_fmt)
  cb.ax.xaxis.set_minor_formatter(mticker.NullFormatter())
  cb.set_label("Population per 5-arcminute pixel (log scale, Pacific-centred 108°E–105°W, AUSTRAL-masked)", color="#1e293b", fontsize=8.5)
  cb.ax.tick_params(colors="#1e293b", labelsize=8.0)

  out_p = os.path.join(VIS_DIR, "06_velkscala_austral_verification.png")
  vpu.save_viscount_figure(fig, out_p, dpi=300, arg3_options={"strict_layout": True, "verify_layout": True})
  return out_p


def render_austral_epochs_overview (arg0_dom_mask, arg1_coast, arg2_rivers):
  """Renders an 8-panel Pacific-centred chronological check confirming pre-settlement NZ/Oceania gating."""
  p_dir = os.path.join(DOMAIN_DIR, "2.population_rasters")
  dom_pac = crop_pacific_grid(arg0_dom_mask.astype(np.uint8)) > 0
  epochs = [
    (-10000, "10000 BC (Sahul Pleistocene)"),
    (-3000, "3000 BC (Mid-Holocene Kuk)"),
    (-1000, "1000 BC (Lapita Dispersal)"),
    (0, "1 AD (Ancestral Polynesia)"),
    (1000, "1000 AD (Pre-NZ Settlement)"),
    (1300, "1300 AD (Aotearoa Arrival)"),
    (1500, "1500 AD (Classic Chiefdoms)"),
    (1900, "1900 AD (Colonial Census Era)"),
  ]

  plt.rcdefaults()
  plt.style.use("default")
  fig, axes = plt.subplots(2, 4, figsize=(19.5, 9.2), dpi=240)
  log_fmt = mticker.FuncFormatter(format_plain_log_tick)
  norm_e = mcolors.LogNorm(vmin=1e-3, vmax=5000.0)
  im_ref = None

  for idx_e, (ax, (yr, lbl)) in enumerate(zip(axes.flat, epochs)):
    arr, _ = decode_float32_png(os.path.join(p_dir, f"popc_{yr}.png"))
    pac = crop_pacific_grid(arr)
    tot = float(pac[pac > 0].sum())
    px = int((pac > 0).sum())
    plot_arr = np.where(pac > 0, np.clip(pac, 1e-3, 5000.0), np.nan)
    apply_pacific_basemap(ax, arg1_coast, arg2_rivers, arg3_dark=False)
    land_bg = np.where(dom_pac, 1.0, np.nan)
    ax.imshow(land_bg, origin="upper", extent=EXTENT_PAC, cmap=mcolors.ListedColormap(["#e2e8f0"]), interpolation="nearest", alpha=0.65, zorder=1.5)
    im = ax.imshow(plot_arr, origin="upper", extent=EXTENT_PAC, cmap="magma", norm=norm_e, interpolation="nearest", zorder=2.5)
    if idx_e == 0:
      im_ref = im
    ax.set_title(f"{lbl}\nsum={format_plain_log_tick(tot)}, px={px:,}", fontsize=9.2)
    ax.tick_params(labelsize=7.0)

  fig.suptitle("AUSTRAL Chronological Benchmark Audit — Pacific-Centred (108°E–105°W, 50°S–22°N)", fontsize=13.0, fontweight="bold")
  fig.subplots_adjust(left=0.04, right=0.98, top=0.90, bottom=0.13, wspace=0.16, hspace=0.25)
  cax = fig.add_axes([0.25, 0.055, 0.50, 0.02])
  cb = fig.colorbar(im_ref, cax=cax, orientation="horizontal")
  cb.set_ticks([1e-3, 1e-2, 1e-1, 1.0, 10.0, 100.0, 1000.0])
  cb.ax.xaxis.set_major_formatter(log_fmt)
  cb.ax.xaxis.set_minor_formatter(mticker.NullFormatter())
  cb.set_label("Inhabitants per 5-arcminute cell (log scale)", fontsize=8.5)

  out_p = os.path.join(VIS_DIR, "austral_epochs_overview.png")
  vpu.save_viscount_figure(fig, out_p, dpi=240, arg3_options={"strict_layout": True, "verify_layout": True})
  return out_p


def main ():
  os.makedirs(VIS_DIR, exist_ok=True)
  coast, rivers = load_pacific_basemap_lines()
  sites = load_pacific_site_points()
  dom_mask = decode_domain_mask()

  k_dir = os.path.join(DOMAIN_DIR, "1.kriged_rasters")
  p_dir = os.path.join(DOMAIN_DIR, "2.population_rasters")
  k_files = sorted(os.path.join(k_dir, f) for f in os.listdir(k_dir) if f.lower().endswith(".png"))
  p_sorted = sorted_popc_files(p_dir)

  k_mid = k_files[len(k_files) // 2] if k_files else None
  k_peak = k_files[-2] if len(k_files) >= 2 else (k_files[0] if k_files else None)
  p_1000 = os.path.join(p_dir, "popc_1000.png")
  if not os.path.isfile(p_1000) and p_sorted:
    p_1000 = p_sorted[len(p_sorted) // 2][1]
  p_latest = p_sorted[-1][1] if p_sorted else None

  out_files = []
  if k_mid and p_1000:
    out_files.append(render_overview_sheet(
      k_mid, p_1000,
      os.path.join(VIS_DIR, "kriged_periods_overview.png"),
      "sites_austral_oceania: Mid-Period Kriging & Fluvial Alignment Audit (Pacific-Centred 108°E–105°W)",
      coast, rivers, sites,
    ))
  if k_peak and p_latest:
    out_files.append(render_overview_sheet(
      k_peak, p_latest,
      os.path.join(VIS_DIR, "population_benchmarks_overview.png"),
      "sites_austral_oceania: Late-Period Kriging & Population Benchmark Audit (Pacific-Centred 108°E–105°W)",
      coast, rivers, sites,
    ))
  out_files.append(render_velkscala_austral_verification(dom_mask, coast, rivers))
  out_files.append(render_austral_epochs_overview(dom_mask, coast, rivers))
  print(json.dumps({"rendered": out_files}, indent=2))


if __name__ == "__main__":
  main()
