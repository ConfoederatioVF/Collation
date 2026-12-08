# -*- coding: utf-8 -*-
"""Renders 300 DPI 4-panel cartographic verification PNGs for QUIPU (`sites_quipu_andes_cone`)
with unclipped panel titles (`kriged_periods_overview.png` and `population_benchmarks_overview.png`).
"""

import importlib.util
import os
import sys

import matplotlib
matplotlib.use("Agg")
import matplotlib.colors as mcolors
import matplotlib.pyplot as plt
import matplotlib.ticker as mticker
from matplotlib.collections import LineCollection
import numpy as np


SVEA_ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), "../../../../../.."))
_SHARED_DIR = os.path.join(SVEA_ROOT, "histmap/1.data_raw/population_regional/_shared")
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
SKILL_RENDER_PY = os.path.join(
  SVEA_ROOT, ".agents/skills/population-regional-study/scripts/render_and_audit_kriging_visuals.py"
)
DOMAIN_DIR = os.path.join(
  SVEA_ROOT, "histmap/1.data_raw/population_regional/QUIPU/_shared/sites_quipu_andes_cone"
)


def load_base_module():
  """Loads read-only helper functions from the shared skill renderer."""
  spec = importlib.util.spec_from_file_location("render_and_audit_kriging_visuals", SKILL_RENDER_PY)
  mod = importlib.util.module_from_spec(spec)
  spec.loader.exec_module(mod)
  return mod


def render_unclipped_sheet(arg0_mod, arg1_domain_dir, arg2_krig_path, arg3_pop_path, arg4_out_png, arg5_title):
  """Renders a 300 DPI 4-panel cartographic overview sheet with unclipped subplot titles."""
  plt.rcdefaults()
  plt.style.use("default")
  k_field, k_valid = arg0_mod.decode_float32_png(arg2_krig_path)
  if int(k_valid.sum()) == 0:
    return None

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
  ]
  gcache = next((d for d in gis_cands if os.path.isdir(d)), None)
  rivers_segs = arg0_mod.extract_lines_from_geojson(
    os.path.join(gcache, "ne_50m_rivers_lake_centerlines.geojson"), (lon_min, lon_max), (lat_min, lat_max)
  ) if gcache else []
  coast_segs = arg0_mod.extract_lines_from_geojson(
    os.path.join(gcache, "ne_50m_coastline.geojson"), (lon_min, lon_max), (lat_min, lat_max)
  ) if gcache else []

  fig, axes = plt.subplots(2, 2, figsize=(14.6, 9.4), dpi=300)
  log_fmt = mticker.FuncFormatter(arg0_mod.format_plain_log_tick)
  lin_fmt = mticker.FuncFormatter(arg0_mod.format_plain_linear_tick)

  k_raw = np.where(k_valid[r0:r1, c0:c1], np.maximum(1e-4, k_field[r0:r1, c0:c1]), np.nan)
  sub_k = np.where(k_valid[r0:r1, c0:c1], np.log10(np.maximum(1e-6, k_field[r0:r1, c0:c1])), np.nan)
  if arg3_pop_path and os.path.isfile(arg3_pop_path):
    p_field, p_valid = arg0_mod.decode_float32_png(arg3_pop_path)
    p_raw = np.where(p_valid[r0:r1, c0:c1], np.maximum(1e-3, p_field[r0:r1, c0:c1]), np.nan)
  else:
    p_raw = k_raw

  log_zero = np.nan_to_num(sub_k, nan=float(np.nanmin(sub_k)))
  gy, gx = np.gradient(log_zero)
  grad_mag = np.where(np.isfinite(sub_k), np.sqrt(gx * gx + gy * gy), np.nan)

  lons, lats, wts = arg0_mod.load_site_points(arg1_domain_dir)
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
    norm_a = mcolors.LogNorm(vmin=1.0, vmax=w_vmax)
    sc = ax0.scatter(lons, lats, c=w_arr, norm=norm_a, s=8, cmap="plasma", alpha=0.85)
    cb0 = fig.colorbar(sc, ax=ax0, fraction=0.036, pad=0.02, format=log_fmt, label="Sites per Catchment")
    apply_plain_log_cbar(cb0, 1.0, w_vmax)
  ax0.set_title(f"(A) Observation Catchments (n={len(lons)})", fontsize=10.0, pad=6)

  k_fin = k_raw[np.isfinite(k_raw)]
  vmin_k = max(1e-4, float(np.nanpercentile(k_fin, 2))) if k_fin.size > 0 else 1e-4
  vmax_k = max(vmin_k * 10.0, float(np.nanpercentile(k_fin, 99.5))) if k_fin.size > 0 else 10.0
  norm_b = mcolors.LogNorm(vmin=vmin_k, vmax=vmax_k)
  im1 = ax1.imshow(k_raw, origin="upper", extent=extent, cmap="viridis", norm=norm_b)
  add_basemap(ax1)
  cb1 = fig.colorbar(im1, ax=ax1, fraction=0.036, pad=0.02, format=log_fmt, label="Kriged Intensity")
  apply_plain_log_cbar(cb1, vmin_k, vmax_k)
  k_stem = os.path.splitext(os.path.basename(arg2_krig_path))[0]
  ax1.set_title(f"(B) Kriged: {k_stem}", fontsize=9.8, pad=6)

  p_fin = p_raw[np.isfinite(p_raw)]
  vmin_p = max(1e-3, float(np.nanpercentile(p_fin, 2))) if p_fin.size > 0 else 1e-2
  vmax_p = max(vmin_p * 10.0, float(np.nanpercentile(p_fin, 99.5))) if p_fin.size > 0 else 1000.0
  norm_c = mcolors.LogNorm(vmin=vmin_p, vmax=vmax_p)
  im2 = ax2.imshow(p_raw, origin="upper", extent=extent, cmap="magma", norm=norm_c)
  add_basemap(ax2)
  cb2 = fig.colorbar(im2, ax=ax2, fraction=0.036, pad=0.02, format=log_fmt, label="Inhabitants per 5' Cell")
  apply_plain_log_cbar(cb2, vmin_p, vmax_p)
  p_stem = os.path.splitext(os.path.basename(arg3_pop_path))[0] if arg3_pop_path else "N/A"
  ax2.set_title(f"(C) Population: {p_stem}", fontsize=10.0, pad=6)

  vmax_g = float(np.nanpercentile(grad_mag, 98)) if np.isfinite(grad_mag).any() else 1.0
  im3 = ax3.imshow(grad_mag, origin="upper", extent=extent, cmap="inferno", vmin=0.0, vmax=max(0.05, vmax_g))
  add_basemap(ax3)
  cb3 = fig.colorbar(im3, ax=ax3, fraction=0.036, pad=0.02, format=lin_fmt, label=r"Gradient $|\nabla \log_{10}(D)|$")
  cb3.ax.yaxis.set_major_formatter(lin_fmt)
  ax3.set_title("(D) Local Spatial Gradient Sharpness", fontsize=10.0, pad=6)

  fig.suptitle(arg5_title, fontsize=12, fontweight="bold")
  fig.tight_layout(rect=[0.01, 0.01, 0.985, 0.95])
  vpu.save_viscount_figure(fig, arg4_out_png, dpi=300, arg3_options={"strict_layout": True, "verify_layout": True})
  return arg4_out_png


def main():
  mod = load_base_module()
  k_dir = os.path.join(DOMAIN_DIR, "1.kriged_rasters")
  p_dir = os.path.join(DOMAIN_DIR, "2.population_rasters")
  vis_dir = os.path.join(DOMAIN_DIR, "diagnostics_visual")

  k_files = sorted(os.path.join(k_dir, f) for f in os.listdir(k_dir) if f.lower().endswith(".png"))
  p_files = sorted(os.path.join(p_dir, f) for f in os.listdir(p_dir) if f.lower().endswith(".png"))
  k_mid = k_files[len(k_files) // 2]
  k_peak = k_files[-2] if len(k_files) >= 2 else k_files[0]
  p_1000 = os.path.join(p_dir, "popc_1000.png")
  p_1900 = os.path.join(p_dir, "popc_1900.png")

  out1 = render_unclipped_sheet(
    mod, DOMAIN_DIR, k_mid, p_1000,
    os.path.join(vis_dir, "kriged_periods_overview.png"),
    "sites_quipu_andes_cone: Mid-Period Kriging & Fluvial Alignment Audit",
  )
  out2 = render_unclipped_sheet(
    mod, DOMAIN_DIR, k_peak, p_1900 if os.path.isfile(p_1900) else p_files[-1],
    os.path.join(vis_dir, "population_benchmarks_overview.png"),
    "sites_quipu_andes_cone: Late-Period Kriging & 1900AD Subadmin Benchmark Audit",
  )
  print("Rendered:", out1, out2)


if __name__ == "__main__":
  main()
