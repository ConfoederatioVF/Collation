"""Renders a 3x3 mosaic of all 9 CASTLE kriged archaeological horizons, a 2x3 mosaic of
historical population benchmarks (-5000, 0, 700, 1600, 1850, 2000), and unclipped
300 DPI 4-panel overview sheets into diagnostics_visual/ for optical verification.
"""

import json
import os
import pathlib
import sys
import textwrap
import matplotlib
matplotlib.use("Agg")
import matplotlib.colors as mcolors
import matplotlib.pyplot as plt
import matplotlib.ticker as mticker
from matplotlib.collections import LineCollection
import numpy as np
from PIL import Image

DOMAIN_DIR = r"f:\Active Projects\Project 1509 - SVEA\histmap\1.data_raw\population_regional\CASTLE\_shared\sites_korea_japan"
K_DIR = os.path.join(DOMAIN_DIR, "1.kriged_rasters")
P_DIR = os.path.join(DOMAIN_DIR, "2.population_rasters")
VIS_DIR = os.path.join(DOMAIN_DIR, "diagnostics_visual")
SVEA_ROOT = r"f:\Active Projects\Project 1509 - SVEA"
_SHARED_DIR = str(pathlib.Path(__file__).resolve().parents[3] / "_shared")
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
os.makedirs(VIS_DIR, exist_ok=True)


def decode_f32(path):
  raw = np.asarray(Image.open(path).convert("RGBA"), dtype=np.uint8)
  f32 = raw.reshape(-1, 4).copy().view(">f4").reshape(raw.shape[:2])
  valid = np.isfinite(f32) & (f32 > 0.0)
  return np.where(valid, f32, np.nan), valid


def format_plain_linear_tick(arg0_value, arg1_pos=None):
  val = float(arg0_value)
  if not np.isfinite(val):
    return ""
  if abs(val) < 1e-12:
    return "0"
  if abs(val) >= 1000.0:
    return format_plain_log_tick(val)
  s = f"{val:.2f}".rstrip("0").rstrip(".")
  return s.replace(".", ",")


def format_plain_log_tick(arg0_value, arg1_pos=None):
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


def extract_lines_from_geojson(arg0_path, arg1_lon_bounds, arg2_lat_bounds):
  if not arg0_path or not os.path.isfile(arg0_path):
    return []
  gj = json.loads(open(arg0_path, "r", encoding="utf-8").read())
  lon_min, lon_max = arg1_lon_bounds
  lat_min, lat_max = arg2_lat_bounds
  segs = []

  def accept_ring(coords):
    pts = [(float(p[0]), float(p[1])) for p in coords if len(p) >= 2]
    if len(pts) < 2:
      return
    xs = [p[0] for p in pts]
    ys = [p[1] for p in pts]
    if max(xs) < lon_min or min(xs) > lon_max or max(ys) < lat_min or min(ys) > lat_max:
      return
    segs.append(pts)

  for feat in gj.get("features", []):
    geom = feat.get("geometry") or {}
    gtype = geom.get("type")
    coords = geom.get("coordinates") or []
    if gtype == "LineString":
      accept_ring(coords)
    elif gtype == "MultiLineString":
      for line in coords:
        accept_ring(line)
    elif gtype == "Polygon":
      for ring in coords:
        accept_ring(ring)
    elif gtype == "MultiPolygon":
      for poly in coords:
        for ring in poly:
          accept_ring(ring)
  return segs


def load_site_points(arg0_domain_dir):
  gdir = os.path.join(arg0_domain_dir, "geojson")
  if not os.path.isdir(gdir):
    return [], [], []
  target = os.path.join(gdir, "00_all_periods.geojson")
  if not os.path.isfile(target):
    return [], [], []
  gj = json.loads(open(target, "r", encoding="utf-8").read())
  lons, lats, weights = [], [], []
  for feat in gj.get("features", []):
    geom = feat.get("geometry") or {}
    props = feat.get("properties") or {}
    if props.get("is_unspecified_subregion") or geom.get("type") != "Point":
      continue
    coords = geom.get("coordinates") or []
    if len(coords) < 2:
      continue
    val = float(props.get("total_sites_all_periods") or props.get("site_count") or props.get("value") or 1.0)
    lons.append(float(coords[0]))
    lats.append(float(coords[1]))
    weights.append(max(1.0, val))
  return lons, lats, weights


def render_4panel_overview(arg0_krig_path, arg1_pop_path, arg2_out_png, arg3_title):
  plt.rcdefaults()
  plt.style.use("default")
  k_field, k_valid = decode_f32(arg0_krig_path)
  if int(k_valid.sum()) == 0:
    return
  k_field = np.where(k_valid, k_field, 0.0)
  rs, cs = np.where(k_valid)
  r0, r1 = max(0, int(rs.min()) - 6), min(2160, int(rs.max()) + 7)
  c0, c1 = max(0, int(cs.min()) - 6), min(4320, int(cs.max()) + 7)
  lon_min = -180.0 + c0 * 360.0 / 4320.0
  lon_max = -180.0 + c1 * 360.0 / 4320.0
  lat_max = 90.0 - r0 * 180.0 / 2160.0
  lat_min = 90.0 - r1 * 180.0 / 2160.0
  extent = [lon_min, lon_max, lat_min, lat_max]
  mid_lat = 0.5 * (lat_min + lat_max)
  geo_aspect = 1.0 / max(0.25, float(np.cos(np.radians(mid_lat))))

  gis_cands = [
    os.path.join(SVEA_ROOT, "histmap/1.data_raw/population_regional/_shared/gis_cache"),
    os.path.join(SVEA_ROOT, "histmap/1.data_raw/population_regional/POLARIS/_shared/gis"),
    os.path.join(SVEA_ROOT, "histmap/1.data_raw/population_regional/CENTAUR/_shared/gis"),
  ]
  gcache = next((d for d in gis_cands if os.path.isdir(d)), None)
  rivers_segs = extract_lines_from_geojson(os.path.join(gcache, "ne_50m_rivers_lake_centerlines.geojson"), (lon_min, lon_max), (lat_min, lat_max)) if gcache else []
  coast_segs = extract_lines_from_geojson(os.path.join(gcache, "ne_50m_coastline.geojson"), (lon_min, lon_max), (lat_min, lat_max)) if gcache else []

  fig, axes = plt.subplots(2, 2, figsize=(14.5, 9.5), dpi=300)
  log_fmt = mticker.FuncFormatter(format_plain_log_tick)
  lin_fmt = mticker.FuncFormatter(format_plain_linear_tick)

  k_raw = np.where(k_valid[r0:r1, c0:c1], np.maximum(1e-4, k_field[r0:r1, c0:c1]), np.nan)
  sub_k = np.where(k_valid[r0:r1, c0:c1], np.log10(np.maximum(1e-6, k_field[r0:r1, c0:c1])), np.nan)
  if arg1_pop_path and os.path.isfile(arg1_pop_path):
    p_field, p_valid = decode_f32(arg1_pop_path)
    p_field = np.where(p_valid, p_field, 0.0)
    p_raw = np.where(p_valid[r0:r1, c0:c1], np.maximum(1e-3, p_field[r0:r1, c0:c1]), np.nan)
  else:
    p_raw = k_raw

  log_zero = np.nan_to_num(sub_k, nan=float(np.nanmin(sub_k)))
  gy, gx = np.gradient(log_zero)
  grad_mag = np.where(np.isfinite(sub_k), np.sqrt(gx * gx + gy * gy), np.nan)

  lons, lats, wts = load_site_points(DOMAIN_DIR)
  ax0, ax1, ax2, ax3 = axes[0, 0], axes[0, 1], axes[1, 0], axes[1, 1]

  def add_basemap(ax):
    if coast_segs:
      ax.add_collection(LineCollection(coast_segs, colors="#333333", linewidths=0.45, alpha=0.75))
    if rivers_segs:
      ax.add_collection(LineCollection(rivers_segs, colors="#2b6cb0", linewidths=0.40, alpha=0.55))
    ax.set_xlim(lon_min, lon_max)
    ax.set_ylim(lat_min, lat_max)
    ax.set_aspect(geo_aspect)
    ax.xaxis.set_major_formatter(lin_fmt)
    ax.yaxis.set_major_formatter(lin_fmt)
    ax.grid(True, alpha=0.25, linewidth=0.4)

  def apply_plain_log_cbar(cb, vmin_val, vmax_val):
    decades = [10.0 ** e for e in range(-4, 9) if vmin_val * 0.9 <= (10.0 ** e) <= vmax_val * 1.1]
    if len(decades) >= 2:
      cb.set_ticks(decades)
    cb.ax.yaxis.set_major_formatter(log_fmt)
    cb.ax.yaxis.set_minor_formatter(mticker.NullFormatter())

  add_basemap(ax0)
  if lons:
    w_arr = np.maximum(1.0, np.asarray(wts, dtype=float))
    w_vmax = max(10.0, float(np.nanpercentile(w_arr, 99)))
    sc = ax0.scatter(lons, lats, c=w_arr, norm=mcolors.LogNorm(vmin=1.0, vmax=w_vmax), s=8, cmap="plasma", alpha=0.85)
    cb0 = fig.colorbar(sc, ax=ax0, fraction=0.036, pad=0.02, format=log_fmt, label="Sites per Catchment")
    apply_plain_log_cbar(cb0, 1.0, w_vmax)
  ax0.set_title(f"(A) Observation Catchments & Rivers (n={len(lons)})", fontsize=10, fontweight="bold")

  k_fin = k_raw[np.isfinite(k_raw)]
  vmin_k = max(1e-4, float(np.nanpercentile(k_fin, 2))) if k_fin.size > 0 else 1e-4
  vmax_k = max(vmin_k * 10.0, float(np.nanpercentile(k_fin, 99.5))) if k_fin.size > 0 else 10.0
  im1 = ax1.imshow(k_raw, origin="upper", extent=extent, cmap="viridis", norm=mcolors.LogNorm(vmin=vmin_k, vmax=vmax_k))
  add_basemap(ax1)
  cb1 = fig.colorbar(im1, ax=ax1, fraction=0.036, pad=0.02, format=log_fmt, label="Kriged Intensity")
  apply_plain_log_cbar(cb1, vmin_k, vmax_k)
  ax1.set_title(textwrap.fill(f"(B) Kriged Surface: {os.path.basename(arg0_krig_path)}", width=46), fontsize=9.5, fontweight="bold")

  p_fin = p_raw[np.isfinite(p_raw)]
  vmin_p = max(1e-3, float(np.nanpercentile(p_fin, 2))) if p_fin.size > 0 else 1e-2
  vmax_p = max(vmin_p * 10.0, float(np.nanpercentile(p_fin, 99.5))) if p_fin.size > 0 else 1000.0
  im2 = ax2.imshow(p_raw, origin="upper", extent=extent, cmap="magma", norm=mcolors.LogNorm(vmin=vmin_p, vmax=vmax_p))
  add_basemap(ax2)
  cb2 = fig.colorbar(im2, ax=ax2, fraction=0.036, pad=0.02, format=log_fmt, label="Inhabitants per 5' Cell")
  apply_plain_log_cbar(cb2, vmin_p, vmax_p)
  ax2.set_title(f"(C) Population Benchmark: {os.path.basename(arg1_pop_path) if arg1_pop_path else 'N/A'}", fontsize=10, fontweight="bold")

  vmax_g = float(np.nanpercentile(grad_mag, 98)) if np.isfinite(grad_mag).any() else 1.0
  im3 = ax3.imshow(grad_mag, origin="upper", extent=extent, cmap="inferno", vmin=0.0, vmax=max(0.05, vmax_g))
  add_basemap(ax3)
  cb3 = fig.colorbar(im3, ax=ax3, fraction=0.036, pad=0.02, format=lin_fmt, label=r"Gradient $|\nabla \log_{10}(D)|$")
  cb3.ax.yaxis.set_major_formatter(lin_fmt)
  ax3.set_title("(D) Local Spatial Gradient Sharpness", fontsize=10, fontweight="bold")

  fig.suptitle(arg3_title, fontsize=12, fontweight="bold")
  fig.tight_layout(rect=[0.01, 0.01, 0.99, 0.95])
  vpu.save_viscount_figure(fig, arg2_out_png, dpi=300, arg3_options={"strict_layout": True, "verify_layout": True})


def main():
  plt.rcdefaults()
  plt.style.use("default")
  k_files = sorted(f for f in os.listdir(K_DIR) if f.endswith(".png"))
  sample, valid = decode_f32(os.path.join(K_DIR, k_files[0]))
  rs, cs = np.where(valid)
  r0, r1 = max(0, int(rs.min()) - 8), min(sample.shape[0], int(rs.max()) + 9)
  c0, c1 = max(0, int(cs.min()) - 8), min(sample.shape[1], int(cs.max()) + 9)
  lon0 = -180.0 + c0 * (360.0 / 4320.0)
  lon1 = -180.0 + c1 * (360.0 / 4320.0)
  lat1 = 90.0 - r0 * (180.0 / 2160.0)
  lat0 = 90.0 - r1 * (180.0 / 2160.0)
  ext = [lon0, lon1, lat0, lat1]

  fig, axes = plt.subplots(3, 3, figsize=(15, 13.5), dpi=200)
  for ax, fn in zip(axes.flat, k_files[:9]):
    arr, v = decode_f32(os.path.join(K_DIR, fn))
    crop = arr[r0:r1, c0:c1]
    nz = crop[np.isfinite(crop)]
    vmin = max(0.05, float(np.percentile(nz, 2)))
    vmax = float(np.percentile(nz, 99.5))
    ax.imshow(crop, extent=ext, origin="upper", cmap="viridis", norm=mcolors.LogNorm(vmin=vmin, vmax=vmax), interpolation="nearest")
    ax.set_title(fn.replace(".png", ""), fontsize=8.5, fontweight="bold")
    ax.set_xlabel("Lon", fontsize=7)
    ax.set_ylabel("Lat", fontsize=7)
    ax.tick_params(labelsize=7)
  fig.suptitle("CASTLE All 9 Kriged Archaeological Horizons (H1-H9)", fontsize=13, fontweight="bold")
  fig.tight_layout(rect=[0, 0, 1, 0.96])
  out1 = os.path.join(VIS_DIR, "all_9_kriged_horizons_overview.png")
  vpu.save_viscount_figure(fig, out1, dpi=200, arg3_options={"strict_layout": True, "verify_layout": True})

  years = [-5000, 0, 700, 1600, 1850, 2000]
  fig, axes = plt.subplots(2, 3, figsize=(15, 9.2), dpi=200)
  for ax, yr in zip(axes.flat, years):
    p = os.path.join(P_DIR, f"popc_{yr}.png")
    if not os.path.exists(p):
      ax.set_title(f"Missing {yr}")
      continue
    arr, v = decode_f32(p)
    crop = arr[r0:r1, c0:c1]
    nz = crop[np.isfinite(crop)]
    vmin = max(1.0, float(np.percentile(nz, 2)))
    vmax = float(np.percentile(nz, 99.5))
    ax.imshow(crop, extent=ext, origin="upper", cmap="magma", norm=mcolors.LogNorm(vmin=vmin, vmax=vmax), interpolation="nearest")
    lbl = f"{abs(yr)} BC" if yr < 0 else (f"AD {yr}" if yr > 0 else "AD 0")
    ax.set_title(f"Population Benchmark: {lbl} (sum={float(np.nansum(crop))/1e6:.2f}M)", fontsize=9.5, fontweight="bold")
    ax.tick_params(labelsize=7)
  fig.suptitle("CASTLE Historical Population Raster Progression (-5000 BC to AD 2000)", fontsize=13, fontweight="bold")
  fig.tight_layout(rect=[0, 0, 1, 0.95])
  out2 = os.path.join(VIS_DIR, "historical_population_benchmarks_grid.png")
  vpu.save_viscount_figure(fig, out2, dpi=200, arg3_options={"strict_layout": True, "verify_layout": True})

  k_mid = os.path.join(K_DIR, k_files[len(k_files) // 2])
  k_peak = os.path.join(K_DIR, k_files[-2] if len(k_files) >= 2 else k_files[0])
  p_files = sorted(f for f in os.listdir(P_DIR) if f.endswith(".png"))
  p_1000 = os.path.join(P_DIR, "popc_1000.png")
  if not os.path.isfile(p_1000) and p_files:
    p_1000 = os.path.join(P_DIR, p_files[len(p_files) // 2])
  p_last = os.path.join(P_DIR, p_files[-1]) if p_files else None
  out3 = os.path.join(VIS_DIR, "kriged_periods_overview.png")
  out4 = os.path.join(VIS_DIR, "population_benchmarks_overview.png")
  render_4panel_overview(k_mid, p_1000, out3, "sites_korea_japan: Mid-Period Kriging & Fluvial Alignment Audit")
  render_4panel_overview(k_peak, p_last, out4, "sites_korea_japan: Late-Period Kriging & Population Benchmark Audit")
  print("Wrote:", out1, out2, out3, out4)


if __name__ == "__main__":
  main()
