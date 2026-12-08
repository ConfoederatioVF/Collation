"""Regenerates the 5 MAGNETIC diagnostics_visual/ verification atlases & HGIS sheets.

Reads live outputs from:
  - `1.kriged_rasters/`
  - `2.population_rasters/`
  - `_shared/subadmin/rasters/` & `subadmin_mass_conservation_audit.json`
  - `config/kriging_diagnostics.json`
  - `_shared/gis/ne_50m_coastline.geojson`
"""

import json
import math
import os
import sys

import matplotlib
matplotlib.use("Agg")
import matplotlib.colors as mcolors
import matplotlib.pyplot as plt
from matplotlib.collections import LineCollection
import numpy as np
from PIL import Image

SVEA_ROOT = r"f:\Active Projects\Project 1509 - SVEA"
MAG_DIR = os.path.join(SVEA_ROOT, "histmap", "1.data_raw", "population_regional", "MAGNETIC")
SHARED_DIR = os.path.join(MAG_DIR, "_shared")
DOMAIN_DIR = os.path.join(SHARED_DIR, "sites_magnetic_europe")
KRIG_DIR = os.path.join(DOMAIN_DIR, "1.kriged_rasters")
POP_DIR = os.path.join(DOMAIN_DIR, "2.population_rasters")
VIS_DIR = os.path.join(DOMAIN_DIR, "diagnostics_visual")
HGIS_DIR = os.path.join(SHARED_DIR, "subadmin")
HGIS_RAS_DIR = os.path.join(HGIS_DIR, "rasters")
CFG_DIR = os.path.join(DOMAIN_DIR, "config")
PARENT_SHARED = os.path.join(SVEA_ROOT, "histmap", "1.data_raw", "population_regional", "_shared")
COAST_PATH = os.path.join(PARENT_SHARED, "gis_cache", "ne_50m_coastline.geojson")

if PARENT_SHARED not in sys.path:
  sys.path.insert(0, PARENT_SHARED)

_vpu_lib = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..")
while _vpu_lib and not os.path.isdir(os.path.join(_vpu_lib, "_shared", "lib")):
  _p = os.path.dirname(_vpu_lib)
  if _p == _vpu_lib: break
  _vpu_lib = _p
_vpu_lib = os.path.join(_vpu_lib, "_shared", "lib")
if os.path.isdir(_vpu_lib) and _vpu_lib not in sys.path: sys.path.insert(0, _vpu_lib)
from viscount_plot_utils import (
  apply_human_colorbar_ticks,
  apply_viscount_style,
  euro_log_formatter,
  format_euro_number,
  save_viscount_figure,
)

GRID_W = 4320
GRID_H = 2160
LON_MIN, LON_MAX = -11.0, 31.5
LAT_MIN, LAT_MAX = 35.0, 71.0
COL0 = max(0, int(math.floor((LON_MIN + 180.0) * GRID_W / 360.0)))
COL1 = min(GRID_W, int(math.ceil((LON_MAX + 180.0) * GRID_W / 360.0)))
ROW0 = max(0, int(math.floor((90.0 - LAT_MAX) * GRID_H / 180.0)))
ROW1 = min(GRID_H, int(math.ceil((90.0 - LAT_MIN) * GRID_H / 180.0)))
EXTENT_EU = [
  -180.0 + COL0 * 360.0 / GRID_W,
  -180.0 + COL1 * 360.0 / GRID_W,
  90.0 - ROW1 * 180.0 / GRID_H,
  90.0 - ROW0 * 180.0 / GRID_H,
]


def load_eu_coastlines ():
  """Loads Natural Earth coastline segments cropped near the Europe zoom window."""
  if not os.path.isfile(COAST_PATH):
    return []
  gj = json.load(open(COAST_PATH, encoding="utf-8"))
  segs = []

  def _add_coords (arg0_pts):
    arr = np.asarray(arg0_pts, dtype=np.float32)
    if arr.shape[0] < 2:
      return
    if (
      arr[:, 0].max() < LON_MIN - 2.0
      or arr[:, 0].min() > LON_MAX + 2.0
      or arr[:, 1].max() < LAT_MIN - 2.0
      or arr[:, 1].min() > LAT_MAX + 2.0
    ):
      return
    segs.append(arr[:, :2])

  for feat in gj.get("features", []):
    geom = feat.get("geometry") or {}
    gtype = geom.get("type", "")
    coords = geom.get("coordinates") or []
    if gtype == "LineString":
      _add_coords(coords)
    elif gtype == "MultiLineString":
      for part in coords:
        _add_coords(part)
  return segs


def draw_coast (arg0_ax, arg1_segs):
  """Draws subtle Europe coastline contours without altering axes limits."""
  arg0_ax.set_facecolor("#f8fafc")
  if arg1_segs:
    lc = LineCollection(arg1_segs, colors="#475569", linewidths=0.38, zorder=4)
    arg0_ax.add_collection(lc)
  arg0_ax.set_xlim(LON_MIN, LON_MAX)
  arg0_ax.set_ylim(LAT_MIN, LAT_MAX)
  arg0_ax.grid(True, linestyle=":", linewidth=0.35, color="#cbd5e1", alpha=0.6)


def compute_eu_cell_area_km2 ():
  """Computes exact spherical surface area (km2) for every 5' row in the Europe slice."""
  r_km = 6371.0088
  dlon = 2.0 * math.pi / GRID_W
  dlat = math.pi / GRID_H
  rows = np.arange(ROW0, ROW1, dtype=np.float64)
  lat_top = (math.pi / 2.0) - rows * dlat
  lat_bot = lat_top - dlat
  row_areas = (r_km ** 2) * dlon * np.abs(np.sin(lat_top) - np.sin(lat_bot))
  return np.repeat(row_areas[:, None], COL1 - COL0, axis=1).astype(np.float32)


def decode_f32_eu (arg0_path):
  """Reads a Float32 GeoPNG cropped to the Europe zoom window."""
  arr = np.ascontiguousarray(Image.open(arg0_path).convert("RGBA"), dtype=np.uint8)
  crop = arr[ROW0:ROW1, COL0:COL1]
  vals = np.ascontiguousarray(crop).view(">f4").reshape(crop.shape[:2])
  return np.where(np.isfinite(vals) & (vals > 0.0) & (vals < 1e9), vals, np.nan).astype(np.float32)


def decode_subadmin_density_eu (arg0_yr, arg1_area_km2):
  """Computes per-unit population density (inh./km2) over mapped HGIS pixels in the Europe slice."""
  id_path = os.path.join(HGIS_RAS_DIR, f"subadmin_id_{arg0_yr}.png")
  meta_path = os.path.join(HGIS_RAS_DIR, f"subadmin_meta_{arg0_yr}.json")
  rgba = np.ascontiguousarray(Image.open(id_path).convert("RGBA"), dtype=np.uint8)[ROW0:ROW1, COL0:COL1]
  meta = json.load(open(meta_path, encoding="utf-8"))
  is_rgb24 = (
    meta.get("encoding") == "rgb24_big_endian"
    or meta.get("id_encoding") == "rgb24_big_endian"
    or meta.get("schema_version") == "3.0_attested_subadmin"
  )
  alpha = rgba[:, :, 3] > 0
  if is_rgb24:
    uids = (
      (rgba[:, :, 0].astype(np.int32) << 16)
      | (rgba[:, :, 1].astype(np.int32) << 8)
      | rgba[:, :, 2].astype(np.int32)
    )
  else:
    uids = (rgba[:, :, 0].astype(np.int32) << 8) | rgba[:, :, 1].astype(np.int32)
  uids = np.where(alpha, uids, 0)

  pop_map = {}
  for u in meta.get("units", []):
    if u.get("is_recognised_tribal_polity"):
      continue
    p = u.get("population")
    if p is not None and float(p) > 0:
      pop_map[int(u["id"])] = float(p)

  flat_id = uids.ravel()
  flat_area = arg1_area_km2.ravel()
  present_ids = np.unique(flat_id)
  area_by_id = np.bincount(flat_id, weights=flat_area) if len(present_ids) else np.zeros(1)
  dens_grid = np.full(flat_id.shape, np.nan, dtype=np.float32)

  active_eu = 0
  for uid, pop_val in pop_map.items():
    if uid < len(area_by_id) and area_by_id[uid] > 0:
      dens_grid[flat_id == uid] = pop_val / area_by_id[uid]
      active_eu += 1
  return dens_grid.reshape(uids.shape), active_eu, len(pop_map)


def render_hgis_regimes (arg0_coast, arg1_area_km2):
  """1. europe_hgis_regimes_verification.png (unclipped Panel B title, live unit counts)."""
  panels = [
    (1800, "(A) 1800 Authentic HGIS (SGF FR, HRE 1792, UK/IE/SE — 0 NUTS)"),
    (1880, "(B) 1880 Authentic HGIS (DE Reich, Habsburg, DEMOPAST IT — 0 NUTS)"),
    (1930, "(C) 1930 Authentic HGIS (Interwar Versailles/Trianon — 0 NUTS)"),
    (2010, "(D) 2010 Contemporary Eurostat NUTS-3 (1990–2025 Only)"),
  ]
  apply_viscount_style()
  fig, axes = plt.subplots(2, 2, figsize=(13.6, 11.2), dpi=280)
  norm = mcolors.LogNorm(vmin=1.5, vmax=500.0)
  for ax, (yr, title) in zip(axes.flat, panels):
    dens, active_eu, total_pop_units = decode_subadmin_density_eu(yr, arg1_area_km2)
    im = ax.imshow(dens, origin="upper", extent=EXTENT_EU, cmap="YlGnBu", norm=norm, interpolation="nearest", zorder=2)
    draw_coast(ax, arg0_coast)
    ax.set_title(f"{title}\n[n={active_eu} active EU / {total_pop_units} total units]", fontsize=9.8, pad=6)
    ax.set_xlabel("Longitude (°E)", fontsize=8.5)
    ax.set_ylabel("Latitude (°N)", fontsize=8.5)
    ax.tick_params(labelsize=8)
    cb = fig.colorbar(im, ax=ax, fraction=0.044, pad=0.025, format=euro_log_formatter())
    cb.set_label("Density (inh./km²)", fontsize=8)
    apply_human_colorbar_ticks(cb)

  fig.suptitle("MAGNETIC Non-Anachronistic Historical GIS Regimes Audit (1800, 1880, 1930, 2010)", fontsize=12.5, fontweight="bold", y=0.98)
  fig.tight_layout(rect=[0.0, 0.0, 1.0, 0.955], w_pad=1.6, h_pad=1.6)
  out_p = os.path.join(VIS_DIR, "europe_hgis_regimes_verification.png")
  save_viscount_figure(fig, out_p, dpi=280, arg3_options={"strict_layout": True, "verify_layout": True})
  print("Wrote", out_p)


def render_subadmin_dasymetric_audit (arg0_coast, arg1_area_km2, arg2_audit, arg3_diag):
  """2. europe_subadmin_dasymetric_audit.png synced to subadmin_mass_conservation_audit.json."""
  apply_viscount_style()
  fig, axes = plt.subplots(2, 2, figsize=(13.6, 10.8), dpi=280)

  krig_05 = decode_f32_eu(os.path.join(KRIG_DIR, "05_roman_and_free_germania.png"))
  dens_1880, act_1880, tot_1880 = decode_subadmin_density_eu(1880, arg1_area_km2)
  pop_1880 = decode_f32_eu(os.path.join(POP_DIR, "popc_1880.png"))
  pop_2010 = decode_f32_eu(os.path.join(POP_DIR, "popc_2010.png"))

  n_catch = arg3_diag.get("domestic_catchments", 3827)
  sy_1880 = arg2_audit.get("sample_years", {}).get("1880", {})
  sy_2010 = arg2_audit.get("sample_years", {}).get("2010", {})
  n_1880_audit = sy_1880.get("active_units", tot_1880)
  n_2010_audit = sy_2010.get("active_units", 1280)
  w_u = arg2_audit.get("worst_unit_rel_err", 0.0)
  w_c = arg2_audit.get("worst_country_rel_err", 0.0)

  panels = [
    (krig_05, "viridis", mcolors.LogNorm(vmin=0.008, vmax=8.0),
     f"(A) Krige: Roman & Free Germania (n={format_euro_number(n_catch, 0)} Catchments)", "Kriged Archaeological Intensity"),
    (dens_1880, "YlGnBu", mcolors.LogNorm(vmin=1.5, vmax=400.0),
     f"(B) Scraped 1880 HGIS Units (n={n_1880_audit}: 0 NUTS)", "Sub-Admin Census Density (inh./km²)"),
    (pop_1880, "magma", mcolors.LogNorm(vmin=2.0, vmax=25000.0),
     "(C) 1880 AD Dasymetric Substrata (popc_1880.png)", "Inhabitants per 5' Cell"),
    (pop_2010, "magma", mcolors.LogNorm(vmin=1.0, vmax=100000.0),
     f"(D) 2010 AD NUTS-3 Substrata (n={n_2010_audit} Units)", "Inhabitants per 5' Cell"),
  ]
  for ax, (grid, cmap, norm, title, cblabel) in zip(axes.flat, panels):
    im = ax.imshow(grid, origin="upper", extent=EXTENT_EU, cmap=cmap, norm=norm, interpolation="nearest", zorder=2)
    draw_coast(ax, arg0_coast)
    ax.set_title(title, fontsize=10.0, pad=6)
    ax.tick_params(labelsize=8)
    cb = fig.colorbar(im, ax=ax, fraction=0.044, pad=0.025, format=euro_log_formatter())
    cb.set_label(cblabel, fontsize=8)
    apply_human_colorbar_ticks(cb)

  fig.suptitle(
    "MAGNETIC Europe Zoom Audit: Tightened Kriges & Mass-Conserving Historical GIS Disaggregation\n"
    f"(Pycnophylactic Verification: worst unit rel. err = {w_u:.3e}, worst country rel. err = {w_c:.3e})",
    fontsize=11.8, fontweight="bold", y=0.985,
  )
  fig.tight_layout(rect=[0.0, 0.0, 1.0, 0.94], w_pad=1.5, h_pad=1.4)
  out_p = os.path.join(VIS_DIR, "europe_subadmin_dasymetric_audit.png")
  save_viscount_figure(fig, out_p, dpi=280, arg3_options={"strict_layout": True, "verify_layout": True})
  print("Wrote", out_p)


def render_epochs_atlas (arg0_coast):
  """3. europe_historical_epochs_atlas.png across 12 epochs from fresh 2.population_rasters."""
  epochs = [
    (-1000, "1000 BC (Late Bronze / Early Iron)"),
    (0, "1 AD (Early Roman Empire)"),
    (500, "500 AD (Migration Period)"),
    (1000, "1000 AD (High Mediaeval Rise)"),
    (1300, "1300 AD (Pre-Plague Peak)"),
    (1500, "1500 AD (Post-Plague / Renaissance)"),
    (1700, "1700 AD (Early Modern)"),
    (1800, "1800 AD (Napoleonic / Early Ind.)"),
    (1880, "1880 AD (Imperial / Second Ind.)"),
    (1910, "1910 AD (Belle Époque Peak)"),
    (1950, "1950 AD (Post-WWII Borders)"),
    (2010, "2010 AD (Contemporary NUTS-3)"),
  ]
  apply_viscount_style()
  fig, axes = plt.subplots(3, 4, figsize=(16.8, 12.2), dpi=240)
  for ax, (yr, label) in zip(axes.flat, epochs):
    g = decode_f32_eu(os.path.join(POP_DIR, f"popc_{yr}.png"))
    pos = g[np.isfinite(g) & (g > 0)]
    vmin = max(0.5, float(np.percentile(pos, 5))) if pos.size else 1.0
    vmax = max(vmin * 10.0, float(np.percentile(pos, 99.3))) if pos.size else 5000.0
    im = ax.imshow(g, origin="upper", extent=EXTENT_EU, cmap="magma", norm=mcolors.LogNorm(vmin=vmin, vmax=vmax), interpolation="nearest", zorder=2)
    draw_coast(ax, arg0_coast)
    ax.set_title(label, fontsize=9.2, pad=5)
    ax.tick_params(labelsize=7.5)
    cb = fig.colorbar(im, ax=ax, fraction=0.044, pad=0.02, format=euro_log_formatter())
    apply_human_colorbar_ticks(cb)

  fig.suptitle("MAGNETIC Historical Population Substrata Atlas: 1000 BC to 2010 AD (Europe Zoom)", fontsize=13.0, fontweight="bold", y=0.985)
  fig.tight_layout(rect=[0.0, 0.0, 1.0, 0.955], w_pad=1.0, h_pad=1.2)
  out_p = os.path.join(VIS_DIR, "europe_historical_epochs_atlas.png")
  save_viscount_figure(fig, out_p, dpi=240, arg3_options={"strict_layout": True, "verify_layout": True})
  print("Wrote", out_p)


def render_kriged_horizons_atlas (arg0_coast):
  """4. europe_kriged_horizons_atlas.png from fresh 1.kriged_rasters/."""
  horizons = [
    ("03_bronze_age.png", "03 Bronze Age (2500–1000 BC)"),
    ("04_iron_age_classical_greece.png", "04 Iron Age & Classical Greece"),
    ("05_roman_and_free_germania.png", "05 Roman Empire & Free Germania"),
    ("06_late_antiquity_migration.png", "06 Late Antiquity & Migration"),
    ("07_high_mediaeval_viking_al_andalus.png", "07 High Mediaeval & Al-Andalus"),
    ("08_late_mediaeval_black_death_ottoman_advance.png", "08 Black Death & Late Mediaeval"),
    ("09_early_modern_mercantile.png", "09 Early Modern (1500–1750)"),
    ("10_industrial_and_imperial_pre_census.png", "10 Industrial Pre-1871"),
  ]
  apply_viscount_style()
  fig, axes = plt.subplots(2, 4, figsize=(16.8, 8.6), dpi=240)
  for ax, (fname, title) in zip(axes.flat, horizons):
    fp = os.path.join(KRIG_DIR, fname)
    g = decode_f32_eu(fp)
    pos = g[np.isfinite(g) & (g > 0)]
    vmin = max(1e-4, float(np.percentile(pos, 5))) if pos.size else 1e-3
    vmax = max(vmin * 10.0, float(np.percentile(pos, 99.0))) if pos.size else 2.0
    im = ax.imshow(g, origin="upper", extent=EXTENT_EU, cmap="viridis", norm=mcolors.LogNorm(vmin=vmin, vmax=vmax), interpolation="nearest", zorder=2)
    draw_coast(ax, arg0_coast)
    ax.set_title(title, fontsize=9.4, pad=5)
    ax.tick_params(labelsize=7.5)
    cb = fig.colorbar(im, ax=ax, fraction=0.044, pad=0.02, format=euro_log_formatter())
    apply_human_colorbar_ticks(cb)

  fig.suptitle("MAGNETIC Archaeological Kriged Surfaces Atlas: Bronze Age to Pre-1871 (Europe Zoom)", fontsize=13.0, fontweight="bold", y=0.985)
  fig.tight_layout(rect=[0.0, 0.0, 1.0, 0.945], w_pad=1.0, h_pad=1.3)
  out_p = os.path.join(VIS_DIR, "europe_kriged_horizons_atlas.png")
  save_viscount_figure(fig, out_p, dpi=240, arg3_options={"strict_layout": True, "verify_layout": True})
  print("Wrote", out_p)


def render_velkscala_verification (arg0_coast, arg1_area_km2, arg2_diag):
  """5. 06_velkscala_magnetic_verification.png updated with fresh Hollinger/Subadmin population density."""
  panels = [
    (1000, "1000 AD (Mediaeval Expansion)"),
    (1400, "1400 AD (Post-Black Death)"),
    (1880, "1880 AD (Industrial Europe)"),
    (2020, "2020 AD (Contemporary Europe)"),
  ]
  apply_viscount_style()
  fig, axes = plt.subplots(2, 2, figsize=(13.2, 10.6), dpi=260)
  norm = mcolors.LogNorm(vmin=0.4, vmax=4000.0)
  last_im = None
  for ax, (yr, title) in zip(axes.flat, panels):
    pop = decode_f32_eu(os.path.join(POP_DIR, f"popc_{yr}.png"))
    dens = np.where(np.isfinite(pop) & (arg1_area_km2 > 0), pop / arg1_area_km2, np.nan)
    pos = dens[np.isfinite(dens) & (dens > 0)]
    p95 = float(np.percentile(pos, 95)) if pos.size else 0.0
    last_im = ax.imshow(dens, origin="upper", extent=EXTENT_EU, cmap="magma", norm=norm, interpolation="nearest", zorder=2)
    draw_coast(ax, arg0_coast)
    ax.set_title(f"{title} — p95={format_euro_number(p95, 1)} / km²", fontsize=9.8, pad=6)
    ax.set_xlabel("Longitude (°E)", fontsize=8.5)
    ax.set_ylabel("Latitude (°N)", fontsize=8.5)
    ax.tick_params(labelsize=8)

  n_sites = arg2_diag.get("domestic_site_count_unique_sum", 189118)
  fig.suptitle(f"Project MAGNETIC — Reconciled Rural Population Density Verification ({format_euro_number(n_sites, 0)} Sites)", fontsize=12.2, fontweight="bold", y=0.98)
  fig.subplots_adjust(left=0.06, right=0.87, top=0.90, bottom=0.07, wspace=0.22, hspace=0.28)
  cax = fig.add_axes([0.895, 0.14, 0.022, 0.70])
  cb = fig.colorbar(last_im, cax=cax, format=euro_log_formatter())
  cb.set_label("MAGNETIC Reconciled Density (inhabitants / km², log scale)", fontsize=9.0)
  apply_human_colorbar_ticks(cb)
  out_p = os.path.join(VIS_DIR, "06_velkscala_magnetic_verification.png")
  save_viscount_figure(fig, out_p, dpi=260, arg3_options={"strict_layout": True, "verify_layout": True})
  print("Wrote", out_p)


def main ():
  """Regenerates all five supplementary MAGNETIC diagnostics_visual PNGs."""
  os.makedirs(VIS_DIR, exist_ok=True)
  coast = load_eu_coastlines()
  area_km2 = compute_eu_cell_area_km2()
  audit = json.load(open(os.path.join(HGIS_DIR, "subadmin_mass_conservation_audit.json"), encoding="utf-8"))
  diag = json.load(open(os.path.join(CFG_DIR, "kriging_diagnostics.json"), encoding="utf-8"))

  render_hgis_regimes(coast, area_km2)
  render_subadmin_dasymetric_audit(coast, area_km2, audit, diag)
  render_epochs_atlas(coast)
  render_kriged_horizons_atlas(coast)
  render_velkscala_verification(coast, area_km2, diag)


if __name__ == "__main__":
  main()
