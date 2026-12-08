"""Renders saray_polaris_frontier_mosaic.png comparing composited SARAY + POLARIS
surfaces across Stage E R2, R3 and R4 outputs (2000 BC to 1900 AD).
"""

import os
import pathlib
import sys
import numpy as np
from PIL import Image
import matplotlib
matplotlib.use("Agg")
import matplotlib.pyplot as plt
import matplotlib.colors as mcolors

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
  "histmap", "1.data_raw", "population_regional", "SARAY", "_shared", "sites_saray_central_asia"
)
SUBSTRATA_DIR = os.path.join(SVEA_ROOT, "histmap", "3.data_transform", "population_Substrata.outlier_removal")
R2_DIR = os.path.join(SUBSTRATA_DIR, "rasters_2.scaled_to_regions")
R3_DIR = os.path.join(SUBSTRATA_DIR, "rasters_3.scaled_to_global")
R4_DIR = os.path.join(SUBSTRATA_DIR, "rasters_4.interpolated_to_GHSL")
OUT_PNG = os.path.join(DOMAIN_DIR, "diagnostics_visual", "saray_polaris_frontier_mosaic.png")


def decode_float32_png(arg0_path):
  raw = np.asarray(Image.open(arg0_path).convert("RGBA"), dtype=np.uint8)
  nonzero = (raw[:, :, 0] > 0) | (raw[:, :, 1] > 0) | (raw[:, :, 2] > 0) | (raw[:, :, 3] > 0)
  f32 = raw.reshape(-1, 4).copy().view(">f4").reshape(raw.shape[:2])
  valid = nonzero & np.isfinite(f32) & (f32 > 0.0)
  return np.where(valid, f32, 0.0)


def crop_extent(arg0_arr, arg1_lon_min, arg2_lon_max, arg3_lat_min, arg4_lat_max):
  h, w = arg0_arr.shape
  r0 = max(0, int((90.0 - arg4_lat_max) * h / 180.0))
  r1 = min(h, int((90.0 - arg3_lat_min) * h / 180.0))
  c0 = max(0, int((arg1_lon_min + 180.0) * w / 360.0))
  c1 = min(w, int((arg2_lon_max + 180.0) * w / 360.0))
  extent = [
    -180.0 + c0 * 360.0 / w,
    -180.0 + c1 * 360.0 / w,
    90.0 - r1 * 180.0 / h,
    90.0 - r0 * 180.0 / h,
  ]
  return arg0_arr[r0:r1, c0:c1], extent, r0, r1, c0, c1


def main():
  saray_mask_full = decode_float32_png(os.path.join(DOMAIN_DIR, "2.population_rasters", "popc_1000.png")) > 0.0

  zoom_bounds = (45.0, 88.0, 43.5, 56.5)
  full_bounds = (45.0, 88.5, 35.0, 56.5)

  panels = [
    ("A. Frontier Zoom (No Border) - 2000 BC (BMAC & Andronovo) [R2]", os.path.join(R2_DIR, "popc_-2000.png"), zoom_bounds, False, 0.5, False),
    ("B. Frontier Zoom (No Border) - 0 AD (Kushan, Kangju & Wusun) [R2]", os.path.join(R2_DIR, "popc_0.png"), zoom_bounds, False, 0.5, False),
    ("C. Frontier Zoom (No Border) - 1000 AD (Samanid & Karakhanid) [R3]", os.path.join(R3_DIR, "popc_1000.png"), zoom_bounds, False, 0.5, False),
    ("D. Frontier Zoom (No Border) - 1200 AD (Pre-Mongol Turan) [R3]", os.path.join(R3_DIR, "popc_1200.png"), zoom_bounds, False, 0.5, False),
    ("E. Frontier Zoom (No Border) - 1500 AD (Kazakh Zhuzes & Timurids) [R3]", os.path.join(R3_DIR, "popc_1500.png"), zoom_bounds, False, 0.5, False),
    ("F. Frontier Zoom (No Border) - 1700 AD (Kazakh Khanate & Russia) [R3]", os.path.join(R3_DIR, "popc_1700.png"), zoom_bounds, False, 0.5, False),
    ("G. Full Context - 2000 BC [R2]", os.path.join(R2_DIR, "popc_-2000.png"), full_bounds, True, 0.5, True),
    ("H. Full Context - 1200 AD [R3]", os.path.join(R3_DIR, "popc_1200.png"), full_bounds, True, 0.5, True),
    ("I. Full Context - 1900 AD (Tapered) [R4]", os.path.join(R4_DIR, "popc_1900.png"), full_bounds, True, 0.5, True),
  ]

  plt.rcdefaults()
  fig, axes = plt.subplots(3, 3, figsize=(20.0, 13.5), dpi=220)
  cmap = plt.get_cmap("magma").copy()
  cmap.set_bad("#0d1520")

  for idx, (ax, (title, fp, bounds, show_contour, vmin_min, is_bottom_row)) in enumerate(zip(axes.flat, panels)):
    full_arr = decode_float32_png(fp)
    arr, extent, r0, r1, c0, c1 = crop_extent(full_arr, *bounds)
    pos = arr[arr > 0.0]
    vmin = max(vmin_min, float(np.percentile(pos, 15)) if pos.size > 0 else 1.0)
    vmax = max(vmin * 10.0, float(np.percentile(pos, 99.6)) if pos.size > 0 else 100.0)
    masked = np.where(arr > 0.0, arr, np.nan)
    mid_lat = 0.5 * (bounds[2] + bounds[3])
    aspect = 1.0 / max(0.25, float(np.cos(np.radians(mid_lat))))

    im = ax.imshow(
      masked,
      extent=extent,
      origin="upper",
      cmap=cmap,
      norm=mcolors.LogNorm(vmin=vmin, vmax=vmax),
      interpolation="nearest",
    )
    if show_contour:
      mask_sub = saray_mask_full[r0:r1, c0:c1].astype(float)
      ax.contour(
        mask_sub,
        levels=[0.5],
        extent=[extent[0], extent[1], extent[3], extent[2]],
        origin="upper",
        colors=["#d8e2dc"],
        linewidths=0.45,
        linestyles=":",
        alpha=0.75,
      )
    ax.set_xlim(extent[0], extent[1])
    ax.set_ylim(extent[2], extent[3])
    ax.set_aspect(aspect)
    ax.set_facecolor("#0d1520")
    ax.set_title(title, fontsize=8.0, fontweight="bold", pad=5)
    if is_bottom_row:
      ax.set_xlabel("Longitude (°E)", fontsize=8)
    if idx % 3 == 0:
      ax.set_ylabel("Lat (°N)", fontsize=8)
    ax.tick_params(labelsize=7.5)
    cb = fig.colorbar(im, ax=ax, fraction=0.042, pad=0.02, format=vpu.euro_log_formatter())
    vpu.apply_human_colorbar_ticks(cb, True)
    cb.ax.tick_params(labelsize=7.0)
    if idx >= 7:
      cb.set_label("Persons / 5-arcmin", fontsize=7.5)

  fig.suptitle(
    "SARAY / POLARIS Frontier Continuity Mosaic - Production Composited Substrata (R2 / R3 / R4)",
    fontsize=13,
    fontweight="bold",
    y=0.982,
  )
  fig.text(
    0.5,
    0.952,
    "Rows 1-2: Unmasked northern Kazakh steppe frontier zoom (43,5-56,5°N, 45-88°E; no border overlay). Row 3: Full SARAY+POLARIS frame (dotted contour = SARAY boundary).",
    ha="center",
    fontsize=8.5,
    color="#333333",
  )
  fig.subplots_adjust(left=0.045, right=0.965, top=0.915, bottom=0.045, wspace=0.25, hspace=0.24)
  os.makedirs(os.path.dirname(OUT_PNG), exist_ok=True)
  vpu.save_viscount_figure(fig, OUT_PNG, dpi=220, strict_layout=True)
  plt.close(fig)
  print(f"Saved {OUT_PNG} ({os.path.getsize(OUT_PNG)} bytes)")


if __name__ == "__main__":
  main()
