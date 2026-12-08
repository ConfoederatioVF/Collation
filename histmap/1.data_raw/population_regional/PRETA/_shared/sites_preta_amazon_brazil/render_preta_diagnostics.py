"""Regenerates PRETA kriging and benchmark verification diagnostic sheets:
  1. diagnostics_visual/terra_preta_and_temporal_evolution_qa.png
  2. diagnostics_visual/06_velkscala_preta_verification.png
from current 4320x2160 Float32 GeoPNGs in 1.kriged_rasters/, 1.kriged_terra_preta/, and 2.population_rasters/.
"""

import json
import os
import pathlib
import sys
import numpy as np
from PIL import Image
import matplotlib
matplotlib.use("Agg")
import matplotlib.colors as mcolors
import matplotlib.pyplot as plt
import matplotlib.ticker as mticker
from matplotlib.collections import LineCollection

DOMAIN_DIR = pathlib.Path(__file__).resolve().parent
PRETA_DIR = DOMAIN_DIR.parents[1]
SVEA_ROOT = PRETA_DIR.parents[3]
SHARED_DIR = SVEA_ROOT / "histmap" / "1.data_raw" / "population_regional" / "_shared"
if str(SHARED_DIR) not in sys.path:
  sys.path.insert(0, str(SHARED_DIR))
_vpu_lib = os.path.join(os.path.dirname(os.path.abspath(__file__)), "..")
while _vpu_lib and not os.path.isdir(os.path.join(_vpu_lib, "_shared", "lib")):
  _p = os.path.dirname(_vpu_lib)
  if _p == _vpu_lib: break
  _vpu_lib = _p
_vpu_lib = os.path.join(_vpu_lib, "_shared", "lib")
if os.path.isdir(_vpu_lib) and _vpu_lib not in sys.path: sys.path.insert(0, _vpu_lib)
import viscount_plot_utils as vpu

GIS_SHARED = SHARED_DIR / "gis"
OUT_DIR = DOMAIN_DIR / "diagnostics_visual"
OUT_DIR.mkdir(parents=True, exist_ok=True)

LON_MIN, LON_MAX = -83.5, -33.5
LAT_MIN, LAT_MAX = -35.0, 11.5
H, W = 2160, 4320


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


def load_domain_mask():
  raw = np.asarray(Image.open(DOMAIN_DIR / "config" / "preta_domain_mask.png").convert("RGBA"), dtype=np.uint8)
  return (raw[:, :, 3] > 0) & ((raw[:, :, 0] | raw[:, :, 1] | raw[:, :, 2]) > 0)


def compute_subregion_contrast_ratios(arg0_arr, arg1_dom_mask):
  """Computes empirical BolHi/Lo and TP/E-SBrz density ratios on the global grid."""
  lats = 90.0 - (np.arange(H) + 0.5) * 180.0 / H
  lons = -180.0 + (np.arange(W) + 0.5) * 360.0 / W
  lat_g, lon_g = np.meshgrid(lats, lons, indexing="ij")
  valid = arg1_dom_mask & (arg0_arr > 0)

  bol_hi = valid & (lat_g >= -22.5) & (lat_g <= -14.5) & (lon_g >= -69.8) & (lon_g <= -64.0)
  bol_lo = valid & (lat_g >= -18.0) & (lat_g <= -10.5) & (lon_g >= -67.5) & (lon_g <= -58.5)
  tp_amz = valid & (lat_g >= -8.0) & (lat_g <= 1.0) & (lon_g >= -67.0) & (lon_g <= -50.0)
  es_brz = valid & (lat_g >= -26.0) & (lat_g <= -6.0) & (lon_g >= -48.0) & (lon_g <= -35.0)

  m_hi = float(np.mean(arg0_arr[bol_hi])) if bol_hi.any() else 0.0
  m_lo = float(np.mean(arg0_arr[bol_lo])) if bol_lo.any() else 0.0
  m_tp = float(np.mean(arg0_arr[tp_amz])) if tp_amz.any() else 0.0
  m_eb = float(np.mean(arg0_arr[es_brz])) if es_brz.any() else 0.0
  r_bol = m_hi / max(1e-6, m_lo)
  r_tp = m_tp / max(1e-6, m_eb)
  return r_bol, r_tp


def render_terra_preta_sheet(arg0_r0, arg1_r1, arg2_c0, arg3_c1, arg4_extent, arg5_aspect, arg6_coast, arg7_rivers):
  panels = [
    ("Terra Preta ADE Anthrosol (Organic Basin <1.250 m)", DOMAIN_DIR / "1.kriged_terra_preta" / "09_terra_preta_ade_anthrosol.png"),
    ("8000BC: Palaeoindian Early Holocene", DOMAIN_DIR / "1.kriged_rasters" / "01_palaeoindian_early_holocene.png"),
    ("500BC: Early Formative, Chavín & Chiripa", DOMAIN_DIR / "1.kriged_rasters" / "04_formative_early_ade.png"),
    ("750AD: Tiwanaku, Wari & Polychrome ADE", DOMAIN_DIR / "1.kriged_rasters" / "06_polychrome_mound_chiefdoms.png"),
    ("1200AD: Aymara Señoríos & Amazonian ADE", DOMAIN_DIR / "1.kriged_rasters" / "07_late_precolumbian_chiefdoms.png"),
    ("1500AD: Tawantinsuyu, Qullasuyu & ADE Peak", DOMAIN_DIR / "1.kriged_rasters" / "08_contact_horizon.png"),
  ]
  plt.rcdefaults()
  fig, axes = plt.subplots(2, 3, figsize=(15.5, 10.8), dpi=300)
  cmap = plt.get_cmap("inferno").copy()
  cmap.set_bad("#0d1520")
  norm = mcolors.LogNorm(vmin=0.02, vmax=4.5)
  log_fmt = mticker.FuncFormatter(format_plain_log_tick)
  im_ref = None

  for ax, (title, fp) in zip(axes.flat, panels):
    arr = decode_float32_png(fp)[arg0_r0:arg1_r1, arg2_c0:arg3_c1]
    pos = arr[arr > 0.0]
    med_v = float(np.median(pos)) if pos.size > 0 else 1.0
    rel_arr = np.where(arr > 0.0, np.maximum(0.02, 0.25 * arr / max(1e-6, med_v)), np.nan)
    im = ax.imshow(rel_arr, extent=arg4_extent, origin="upper", cmap=cmap, norm=norm, interpolation="nearest")
    im_ref = im
    if arg7_rivers:
      ax.add_collection(LineCollection(arg7_rivers, colors="#4ecdc4", linewidths=0.30, alpha=0.38))
    if arg6_coast:
      ax.add_collection(LineCollection(arg6_coast, colors="#d6e4f0", linewidths=0.40, alpha=0.70))
    ax.set_xlim(arg4_extent[0], arg4_extent[1])
    ax.set_ylim(arg4_extent[2], arg4_extent[3])
    ax.set_aspect(arg5_aspect)
    ax.set_facecolor("#0d1520")
    ax.set_title(title, fontsize=9.8, fontweight="bold", pad=5)
    ax.set_xlabel("Longitude (°)", fontsize=8.0)
    ax.set_ylabel("Latitude (°)", fontsize=8.0)
    ax.tick_params(labelsize=7.5)

  fig.suptitle("PRETA Terra Preta Anthrosol Isolation and Holocene Kriged Temporal Evolution", fontsize=12.5, fontweight="bold", y=0.98)
  fig.subplots_adjust(left=0.05, right=0.98, top=0.92, bottom=0.11, wspace=0.18, hspace=0.22)
  cbar_ax = fig.add_axes([0.24, 0.045, 0.52, 0.020])
  cb = fig.colorbar(im_ref, cax=cbar_ax, orientation="horizontal", format=log_fmt)
  cb.set_ticks([0.02, 0.05, 0.1, 0.2, 0.5, 1.0, 2.0, 5.0])
  cb.ax.xaxis.set_major_formatter(log_fmt)
  cb.set_label("Normalised Kriged Archaeological / ADE Intensity (logarithmic scale)", fontsize=8.5)

  out_p = OUT_DIR / "terra_preta_and_temporal_evolution_qa.png"
  vpu.save_viscount_figure(fig, out_p, dpi=300, strict_layout=True)
  plt.close(fig)
  print(f"Saved {out_p} ({os.path.getsize(out_p)} bytes)")


def render_velkscala_sheet(arg0_r0, arg1_r1, arg2_c0, arg3_c1, arg4_extent, arg5_aspect, arg6_coast, arg7_rivers, arg8_dom_mask):
  panels = [
    ("3000BC: Archaic Sambaquis & Early Highlands", DOMAIN_DIR / "2.population_rasters" / "popc_-3000.png"),
    ("500AD: Tiwanaku Rise & Amazonian ADE Expansion", DOMAIN_DIR / "2.population_rasters" / "popc_500.png"),
    ("1000AD: Tiwanaku-Wari & Casarabe-Moxos Zenith", DOMAIN_DIR / "2.population_rasters" / "popc_1000.png"),
    ("1500AD: Tawantinsuyu, Bolivian Highlands & ADE Peak", DOMAIN_DIR / "2.population_rasters" / "popc_1500.png"),
    ("1750AD: Potosí-Charcas, Colonial Brazil & Rural Continuity", DOMAIN_DIR / "2.population_rasters" / "popc_1750.png"),
    ("1900AD: Post-Independence Censuses & Urban Transition", DOMAIN_DIR / "2.population_rasters" / "popc_1900.png"),
  ]
  plt.rcdefaults()
  fig, axes = plt.subplots(2, 3, figsize=(15.5, 10.8), dpi=300)
  cmap = plt.get_cmap("inferno").copy()
  cmap.set_bad("#0d1520")
  log_fmt = mticker.FuncFormatter(format_plain_log_tick)

  for ax, (title, fp) in zip(axes.flat, panels):
    full_arr = decode_float32_png(fp)
    r_bol, r_tp = compute_subregion_contrast_ratios(full_arr, arg8_dom_mask)
    arr = full_arr[arg0_r0:arg1_r1, arg2_c0:arg3_c1]
    pos = arr[arr > 0.0]
    vmin = max(0.05, float(np.percentile(pos, 1.5))) if pos.size > 0 else 0.05
    vmax = max(vmin * 20.0, float(np.percentile(pos, 99.6))) if pos.size > 0 else 1000.0
    masked = np.where(arr > 0.0, np.maximum(vmin, arr), np.nan)
    im = ax.imshow(
      masked, extent=arg4_extent, origin="upper", cmap=cmap,
      norm=mcolors.LogNorm(vmin=vmin, vmax=vmax), interpolation="nearest"
    )
    if arg7_rivers:
      ax.add_collection(LineCollection(arg7_rivers, colors="#4ecdc4", linewidths=0.30, alpha=0.35))
    if arg6_coast:
      ax.add_collection(LineCollection(arg6_coast, colors="#d6e4f0", linewidths=0.40, alpha=0.70))
    ax.set_xlim(arg4_extent[0], arg4_extent[1])
    ax.set_ylim(arg4_extent[2], arg4_extent[3])
    ax.set_aspect(arg5_aspect)
    ax.set_facecolor("#0d1520")
    ax.set_title(title, fontsize=9.5, fontweight="bold", pad=5)
    ax.set_xlabel("Longitude (°)", fontsize=8.0)
    ax.set_ylabel("Latitude (°)", fontsize=8.0)
    ax.tick_params(labelsize=7.5)
    badge = f"BolHi/Lo: {r_bol:.2f}× | TP/E-SBrz: {r_tp:.2f}×".replace(".", ",")
    ax.text(
      0.025, 0.035, badge, transform=ax.transAxes, fontsize=7.6, color="#f8fafc",
      bbox=dict(boxstyle="round,pad=0.25", facecolor="#0f172a", edgecolor="#475569", alpha=0.88),
      zorder=10
    )
    cb = fig.colorbar(im, ax=ax, fraction=0.038, pad=0.02, format=log_fmt)
    cb.ax.yaxis.set_major_formatter(log_fmt)
    cb.ax.tick_params(labelsize=7.0)

  fig.suptitle("PRETA — Hollinger-Aware Kriged & Benchmark Surfaces Verification (3000BC – 1900AD)", fontsize=12.5, fontweight="bold", y=0.98)
  fig.subplots_adjust(left=0.05, right=0.96, top=0.92, bottom=0.06, wspace=0.24, hspace=0.22)

  out_p = OUT_DIR / "06_velkscala_preta_verification.png"
  vpu.save_viscount_figure(fig, out_p, dpi=300, strict_layout=True)
  plt.close(fig)
  print(f"Saved {out_p} ({os.path.getsize(out_p)} bytes)")


def main():
  r0 = max(0, int((90.0 - LAT_MAX) * H / 180.0))
  r1 = min(H, int((90.0 - LAT_MIN) * H / 180.0))
  c0 = max(0, int((LON_MIN + 180.0) * W / 360.0))
  c1 = min(W, int((LON_MAX + 180.0) * W / 360.0))
  extent = [-180.0 + c0 * 360.0 / W, -180.0 + c1 * 360.0 / W, 90.0 - r1 * 180.0 / H, 90.0 - r0 * 180.0 / H]
  aspect = 1.0 / max(0.25, float(np.cos(np.radians(0.5 * (LAT_MIN + LAT_MAX)))))

  coast = extract_lines(str(GIS_SHARED / "ne_50m_coastline.geojson"))
  rivers = extract_lines(str(GIS_SHARED / "ne_50m_rivers_lake_centerlines.geojson"))
  dom_mask = load_domain_mask()

  render_terra_preta_sheet(r0, r1, c0, c1, extent, aspect, coast, rivers)
  render_velkscala_sheet(r0, r1, c0, c1, extent, aspect, coast, rivers, dom_mask)


if __name__ == "__main__":
  main()
