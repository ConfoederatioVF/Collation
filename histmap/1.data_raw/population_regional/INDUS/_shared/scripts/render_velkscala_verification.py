"""Renders 06_velkscala_indus_verification.png comparing INDUS kriged rural/total priors
against reconciled Velkscala total and rural population rasters across four canonical epochs.
"""

import os
import json
import pathlib
import sys
import numpy as np
from PIL import Image
import matplotlib
matplotlib.use("Agg")
import matplotlib.pyplot as plt
import matplotlib.colors as mcolors
import matplotlib.ticker as mticker
from matplotlib.collections import LineCollection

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


SVEA_ROOT = r"f:\Active Projects\Project 1509 - SVEA"
DOMAIN_DIR = os.path.join(
  SVEA_ROOT,
  "histmap", "1.data_raw", "population_regional", "INDUS", "_shared", "sites_indus_south_asia"
)
VELK_DIR = os.path.join(SVEA_ROOT, "histmap", "2.data_cleaning", "population_Velkscala")
GIS_CACHE = os.path.join(
  SVEA_ROOT,
  "histmap", "1.data_raw", "population_regional", "INDUS", "_shared", "gis"
)
OUT_PNG = os.path.join(DOMAIN_DIR, "diagnostics_visual", "06_velkscala_indus_verification.png")

LON_MIN, LON_MAX = 60.5, 97.5
LAT_MIN, LAT_MAX = -1.5, 37.5


def format_plain_log_tick(arg0_val, arg1_pos=None):
  val = float(arg0_val)
  if not np.isfinite(val) or val <= 0.0:
    return ""
  if val >= 1e6:
    return f"{val/1e6:.1f}".rstrip("0").rstrip(".").replace(".", ",") + "M"
  if val >= 1e3:
    return f"{val/1e3:.1f}".rstrip("0").rstrip(".").replace(".", ",") + "k"
  if val >= 1.0:
    if abs(val - round(val)) < 1e-6:
      return str(int(round(val)))
    return f"{val:.1f}".rstrip("0").rstrip(".").replace(".", ",")
  return f"{val:.2f}".rstrip("0").rstrip(".").replace(".", ",")


def decode_float32_png(arg0_path):
  raw = np.asarray(Image.open(arg0_path).convert("RGBA"), dtype=np.uint8)
  nonzero = (raw[:, :, 0] > 0) | (raw[:, :, 1] > 0) | (raw[:, :, 2] > 0) | (raw[:, :, 3] > 0)
  f32 = raw.reshape(-1, 4).copy().view(">f4").reshape(raw.shape[:2])
  valid = nonzero & np.isfinite(f32) & (f32 > 0.0)
  return np.where(valid, f32, 0.0)


def extract_lines(arg0_path):
  if not os.path.isfile(arg0_path):
    return []
  gj = json.load(open(arg0_path, "r", encoding="utf-8"))
  segs = []

  def accept(coords):
    pts = [(float(p[0]), float(p[1])) for p in coords if len(p) >= 2]
    if len(pts) < 2:
      return
    xs = [p[0] for p in pts]
    ys = [p[1] for p in pts]
    if max(xs) < LON_MIN or min(xs) > LON_MAX or max(ys) < LAT_MIN or min(ys) > LAT_MAX:
      return
    segs.append(pts)

  for feat in gj.get("features", []):
    geom = feat.get("geometry") or {}
    gt = geom.get("type")
    cc = geom.get("coordinates") or []
    if gt == "LineString":
      accept(cc)
    elif gt == "MultiLineString":
      for line in cc:
        accept(line)
    elif gt == "Polygon":
      for ring in cc:
        accept(ring)
    elif gt == "MultiPolygon":
      for poly in cc:
        for ring in poly:
          accept(ring)
  return segs


def main():
  h, w = 2160, 4320
  r0 = max(0, int((90.0 - LAT_MAX) * h / 180.0))
  r1 = min(h, int((90.0 - LAT_MIN) * h / 180.0))
  c0 = max(0, int((LON_MIN + 180.0) * w / 360.0))
  c1 = min(w, int((LON_MAX + 180.0) * w / 360.0))
  extent = [
    -180.0 + c0 * 360.0 / w,
    -180.0 + c1 * 360.0 / w,
    90.0 - r1 * 180.0 / h,
    90.0 - r0 * 180.0 / h,
  ]
  mid_lat = 0.5 * (LAT_MIN + LAT_MAX)
  aspect = 1.0 / max(0.25, float(np.cos(np.radians(mid_lat))))

  coast = extract_lines(os.path.join(GIS_CACHE, "ne_50m_coastline.geojson"))
  rivers = extract_lines(os.path.join(GIS_CACHE, "ne_50m_rivers_lake_centerlines.geojson"))
  borders = extract_lines(os.path.join(GIS_CACHE, "ne_50m_admin_0_boundary_lines_land.geojson"))

  domain_pop_2000bc = os.path.join(DOMAIN_DIR, "2.population_rasters", "popc_-2000.png")
  velk_pop_2000bc = os.path.join(VELK_DIR, "population_rasters", "population_-2000.png")
  use_domain_benchmarks = (
    os.path.isfile(domain_pop_2000bc) and (
      not os.path.isfile(velk_pop_2000bc) or
      os.path.getmtime(domain_pop_2000bc) > os.path.getmtime(velk_pop_2000bc)
    )
  )

  if use_domain_benchmarks:
    panels = [
      ("A. INDUS Kriged Population — 2000 BCE (Harappan Core)", os.path.join(DOMAIN_DIR, "2.population_rasters", "popc_-2000.png"), 0.5, 5000.0),
      ("B. INDUS Kriged Population — 1600 CE (Mughal–Vijayanagara Peak)", os.path.join(DOMAIN_DIR, "2.population_rasters", "popc_1600.png"), 5.0, 80000.0),
      ("C. INDUS Benchmark Population — 1900 CE (Imperial Census Era)", os.path.join(DOMAIN_DIR, "2.population_rasters", "popc_1900.png"), 5.0, 120000.0),
      ("D. INDUS Benchmark Population — 2025 CE (Modern Urban–Rural Synthesis)", os.path.join(DOMAIN_DIR, "2.population_rasters", "popc_2025.png"), 10.0, 500000.0),
    ]
    sup_title = "Project INDUS — Hollinger-Aware Kriged & Benchmark Surfaces Verification (2000 BCE – 2025 CE)"
  else:
    panels = [
      ("A. Velkscala Total Population — 2000 BCE (Harappan Core)", os.path.join(VELK_DIR, "population_rasters", "population_-2000.png"), 0.5, 5000.0),
      ("B. Velkscala Total Population — 1600 CE (Mughal–Vijayanagara Peak)", os.path.join(VELK_DIR, "population_rasters", "population_1600.png"), 5.0, 80000.0),
      ("C. Velkscala Rural Population — 1900 CE (Imperial Census Era)", os.path.join(VELK_DIR, "population_rural_rasters", "population_rural_1900.png"), 5.0, 120000.0),
      ("D. Velkscala Total Population — 2025 CE (Modern Urban–Rural Synthesis)", os.path.join(VELK_DIR, "population_rasters", "population_2025.png"), 10.0, 500000.0),
    ]
    sup_title = "Project INDUS — Reconciled Velkscala Total & Rural Surfaces Verification (2000 BCE – 2025 CE)"

  plt.rcdefaults()
  fig, axes = plt.subplots(2, 2, figsize=(15, 11.5), dpi=300)
  log_fmt = mticker.FuncFormatter(format_plain_log_tick)
  cmap = plt.get_cmap("magma").copy()
  cmap.set_bad("#0d1520")

  for ax, (title, fp, vmin, vmax) in zip(axes.flat, panels):
    arr = decode_float32_png(fp)[r0:r1, c0:c1]
    masked = np.where(arr > 0.0, arr, np.nan)
    im = ax.imshow(
      masked,
      extent=extent,
      origin="upper",
      cmap=cmap,
      norm=mcolors.LogNorm(vmin=vmin, vmax=vmax),
      interpolation="nearest",
    )
    if rivers:
      ax.add_collection(LineCollection(rivers, colors="#4ecdc4", linewidths=0.35, alpha=0.45))
    if coast:
      ax.add_collection(LineCollection(coast, colors="#d6e4f0", linewidths=0.45, alpha=0.75))
    if borders:
      ax.add_collection(LineCollection(borders, colors="#f7fff7", linewidths=0.35, linestyles="--", alpha=0.40))
    ax.set_xlim(extent[0], extent[1])
    ax.set_ylim(extent[2], extent[3])
    ax.set_aspect(aspect)
    ax.set_facecolor("#0d1520")
    ax.set_title(title, fontsize=10.5, fontweight="bold", pad=6)
    ax.set_xlabel("Longitude (°E)", fontsize=8.5)
    ax.set_ylabel("Latitude (°N)", fontsize=8.5)
    ax.tick_params(labelsize=8)
    cb = fig.colorbar(im, ax=ax, fraction=0.042, pad=0.025)
    cb.ax.yaxis.set_major_formatter(log_fmt)
    cb.ax.tick_params(labelsize=7.5)
    cb.set_label("Persons / 5-arcmin cell", fontsize=8)

  fig.suptitle(
    sup_title,
    fontsize=13,
    fontweight="bold",
    y=0.985,
  )
  fig.subplots_adjust(left=0.055, right=0.955, top=0.935, bottom=0.055, wspace=0.22, hspace=0.22)
  os.makedirs(os.path.dirname(OUT_PNG), exist_ok=True)
  vpu.save_viscount_figure(fig, OUT_PNG, dpi=300, strict_layout=True)
  plt.close(fig)
  print(f"Saved {OUT_PNG} ({os.path.getsize(OUT_PNG)} bytes)")


if __name__ == "__main__":
  main()
