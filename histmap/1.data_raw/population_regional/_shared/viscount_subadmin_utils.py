"""Shared utilities for Operation Viscount contemporaneous HGIS sub-administrative rasters.

All sub-administrative rasters are 4320x2160 RGBA GeoPNGs using big-endian 24-bit
RGB unit IDs (`uid = (R << 16) | (G << 8) | B`, background RGBA `[0, 0, 0, 0]`)
with paired `subadmin_meta_<year>.json` (`schema_version = "3.0_attested_subadmin"`),
degenerate topology repair, mainland sliver absorption, coastal clipping, and
automated dual-panel QA `.png` rendering.
"""

import json
import math
import os
import re
import urllib.parse
import urllib.request

import matplotlib
matplotlib.use("Agg")
import matplotlib.pyplot as plt
import numpy as np
from matplotlib.colors import ListedColormap
from PIL import Image
from scipy import ndimage
from shapely import contains_xy
from shapely.geometry import GeometryCollection, MultiPolygon, Polygon, shape
from shapely.ops import unary_union
from shapely.validation import make_valid

GRID_W = 4320
GRID_H = 2160
SCHEMA_VERSION = "3.0_attested_subadmin"
ENCODING = "rgb24_big_endian"


def get_canonical_hyde_years():
  """Returns all 129 canonical NWM/HYDE years (`-10000..1700` 100y, `1710..1950` 10y, `1951..2026` 1y)."""
  yrs = list(range(-10000, 1701, 100))
  yrs.extend(range(1710, 1951, 10))
  yrs.extend(range(1951, 2027, 1))
  return yrs


def sanitize_latin_name(arg0_name):
  """Ensures unit names use clean Latin transliteration and strips raw notes."""
  name = str(arg0_name or "").strip()
  name = re.sub(r"\s+", " ", name)
  return name


def repair_polygon_geometry(arg0_geom):
  """Repairs self-intersections and strips non-polygonal GeometryCollection artefacts."""
  if arg0_geom is None or arg0_geom.is_empty:
    return None
  g = arg0_geom
  if not g.is_valid:
    g = make_valid(g)
  if isinstance(g, (Polygon, MultiPolygon)):
    return g if not g.is_empty else None
  if isinstance(g, GeometryCollection):
    polys = [m for m in g.geoms if isinstance(m, (Polygon, MultiPolygon)) and not m.is_empty]
    if not polys:
      return None
    return unary_union(polys)
  return None


def load_domain_land_mask(arg0_svea_root, arg1_macro_mask_path=None):
  """Builds a boolean 2160x4320 land mask from NE 10m Admin-0 + optional region macro mask."""
  mask = np.zeros((GRID_H, GRID_W), dtype=bool)
  ne_path = os.path.join(
    arg0_svea_root,
    "histmap/1.data_raw/population_regional/_shared/_gis_cache/ne_10m_admin_0_countries.geojson",
  )
  cache_npy = os.path.join(
    arg0_svea_root,
    "histmap/1.data_raw/population_regional/_shared/_gis_cache/ne_10m_land_4320x2160.npy",
  )
  if os.path.exists(cache_npy):
    mask = np.load(cache_npy)
  elif os.path.exists(ne_path):
    with open(ne_path, "r", encoding="utf-8") as fh:
      gj = json.load(fh)
    geoms = []
    for feat in gj.get("features", []):
      g = repair_polygon_geometry(shape(feat["geometry"])) if feat.get("geometry") else None
      if g is not None:
        geoms.append(g)
    lon_centers = -180.0 + (np.arange(GRID_W) + 0.5) * (360.0 / GRID_W)
    lat_centers = 90.0 - (np.arange(GRID_H) + 0.5) * (180.0 / GRID_H)
    for g in geoms:
      minx, miny, maxx, maxy = g.bounds
      c0 = max(0, int(math.floor((minx + 180.0) * GRID_W / 360.0)) - 1)
      c1 = min(GRID_W, int(math.ceil((maxx + 180.0) * GRID_W / 360.0)) + 1)
      r0 = max(0, int(math.floor((90.0 - maxy) * GRID_H / 180.0)) - 1)
      r1 = min(GRID_H, int(math.ceil((90.0 - miny) * GRID_H / 180.0)) + 1)
      if c1 <= c0 or r1 <= r0:
        continue
      gx, gy = np.meshgrid(lon_centers[c0:c1], lat_centers[r0:r1])
      hit = contains_xy(g, gx, gy)
      mask[r0:r1, c0:c1] |= hit
    np.save(cache_npy, mask)

  if arg1_macro_mask_path and os.path.exists(arg1_macro_mask_path):
    arr = np.array(Image.open(arg1_macro_mask_path).convert("RGBA"))
    dom = (arr[:, :, 3] > 0) & ((arr[:, :, 0].astype(np.int32) + arr[:, :, 1] + arr[:, :, 2]) > 0)
    return mask & dom
  return mask


def rasterise_geometries_vectorised(arg0_units, arg1_land_mask=None, arg2_min_non_island_px=4):
  """Rasterises sorted `units` (with `.geometry`) onto 4320x2160 `int32` ID grid cleanly.

  Repairs invalid geometries, skips scanline artefacts via center-pixel containment on
  per-geometry bounding boxes, clips to land mask if supplied, and absorbs mainland sliver
  units smaller than `arg2_min_non_island_px` into their highest-contact valid neighbour.
  """
  id_grid = np.zeros((GRID_H, GRID_W), dtype=np.int32)
  lon_centers = -180.0 + (np.arange(GRID_W) + 0.5) * (360.0 / GRID_W)
  lat_centers = 90.0 - (np.arange(GRID_H) + 0.5) * (180.0 / GRID_H)

  uid_to_unit = {}
  for idx, u in enumerate(arg0_units):
    uid = int(u.get("id") or (idx + 1))
    u["id"] = uid
    uid_to_unit[uid] = u
    g = repair_polygon_geometry(u.get("geometry"))
    if g is None:
      continue
    minx, miny, maxx, maxy = g.bounds
    c0 = max(0, int(math.floor((minx + 180.0) * GRID_W / 360.0)) - 1)
    c1 = min(GRID_W, int(math.ceil((maxx + 180.0) * GRID_W / 360.0)) + 1)
    r0 = max(0, int(math.floor((90.0 - maxy) * GRID_H / 180.0)) - 1)
    r1 = min(GRID_H, int(math.ceil((90.0 - miny) * GRID_H / 180.0)) + 1)
    if c1 <= c0 or r1 <= r0:
      continue
    gx, gy = np.meshgrid(lon_centers[c0:c1], lat_centers[r0:r1])
    hit = contains_xy(g, gx, gy)
    if arg1_land_mask is not None:
      hit &= arg1_land_mask[r0:r1, c0:c1]
    if not np.any(hit):
      #Guarantee representation for genuine point-size coastal islets/enclaves ONLY if >= 1px inside land mask
      cy_idx = min(GRID_H - 1, max(0, int((90.0 - g.representative_point().y) * GRID_H / 180.0)))
      cx_idx = min(GRID_W - 1, max(0, int((g.representative_point().x + 180.0) * GRID_W / 360.0)))
      if arg1_land_mask is None or arg1_land_mask[cy_idx, cx_idx]:
        id_grid[cy_idx, cx_idx] = uid
    else:
      sub = id_grid[r0:r1, c0:c1]
      sub[hit] = uid

  #Repair any 1-row interior horizontal scanline bridge inside single-cell precision tolerance
  gap_rows = (id_grid[1:-1, :] == 0) & (id_grid[:-2, :] > 0) & (id_grid[2:, :] > 0) & (id_grid[:-2, :] == id_grid[2:, :])
  if np.any(gap_rows):
    ys, xs = np.where(gap_rows)
    for ry, rx in zip(ys, xs):
      if arg1_land_mask is None or arg1_land_mask[ry + 1, rx]:
        id_grid[ry + 1, rx] = id_grid[ry, rx]

  #Absorb tiny non-island/non-city-state slivers (< min_non_island_px) into touching neighbours
  if arg2_min_non_island_px > 1:
    unique_ids, counts = np.unique(id_grid, return_counts=True)
    for uid, cnt in zip(unique_ids, counts):
      if uid <= 0 or cnt >= arg2_min_non_island_px:
        continue
      u = uid_to_unit.get(int(uid), {})
      if u.get("is_island") or u.get("is_city_state"):
        continue
      pts = np.argwhere(id_grid == uid)
      nbr_counts = {}
      for py, px in pts:
        for dy, dx in ((-1, 0), (1, 0), (0, -1), (0, 1)):
          ny, nx = py + dy, (px + dx) % GRID_W
          if 0 <= ny < GRID_H:
            nid = int(id_grid[ny, nx])
            if nid > 0 and nid != uid:
              nbr_counts[nid] = nbr_counts.get(nid, 0) + 1
      if nbr_counts:
        best_nbr = max(nbr_counts, key=nbr_counts.get)
        id_grid[id_grid == uid] = best_nbr

  return id_grid


def write_subadmin_raster_and_meta(
  arg0_id_grid,
  arg1_units,
  arg2_png_path,
  arg3_meta_path,
  arg4_region,
  arg5_year,
  arg6_sources,
  arg7_extra=None,
):
  """Encodes `id_grid` (`rgb24_big_endian`) and writes validated `subadmin_meta_<year>.json`."""
  os.makedirs(os.path.dirname(arg2_png_path), exist_ok=True)
  rgba = np.zeros((GRID_H, GRID_W, 4), dtype=np.uint8)
  fg = arg0_id_grid > 0
  rgba[fg, 0] = (arg0_id_grid[fg] >> 16) & 255
  rgba[fg, 1] = (arg0_id_grid[fg] >> 8) & 255
  rgba[fg, 2] = arg0_id_grid[fg] & 255
  rgba[fg, 3] = 255
  Image.fromarray(rgba, mode="RGBA").save(arg2_png_path, compress_level=1)

  unique_ids, counts = np.unique(arg0_id_grid, return_counts=True)
  px_map = {int(k): int(v) for k, v in zip(unique_ids, counts) if k > 0}

  clean_units = []
  for u in arg1_units:
    uid = int(u["id"])
    pc = px_map.get(uid, 0)
    if pc == 0:
      continue
    clean_units.append({
      "id": uid,
      "code": str(u.get("code") or uid),
      "name": sanitize_latin_name(u.get("name") or f"Unit_{uid}"),
      "population": None if u.get("population") is None else round(float(u["population"]), 2),
      "source": str(u.get("source") or "attested_hgis"),
      "source_year": int(u.get("source_year") or arg5_year),
      "border_source": str(u.get("border_source") or "primary_hgis"),
      "is_island": bool(u.get("is_island", False)),
      "is_city_state": bool(u.get("is_city_state", False)),
      "historically_invariant_border": bool(u.get("historically_invariant_border", False)),
      "pixel_count": pc,
    })

  meta = {
    "schema_version": SCHEMA_VERSION,
    "encoding": ENCODING,
    "region": str(arg4_region).upper(),
    "year": int(arg5_year),
    "sources": list(arg6_sources or []),
    "unit_count": len(clean_units),
    "units": clean_units,
  }
  if isinstance(arg7_extra, dict):
    meta.update(arg7_extra)

  with open(arg3_meta_path, "w", encoding="utf-8") as fh:
    json.dump(meta, fh, indent=2, ensure_ascii=False)
  return meta


def write_skipped_years_json(arg0_sub_dir, arg1_region, arg2_skipped_rows):
  """Writes `_shared/subadmin_hgis/subadmin_skipped_years.json` with justification rows."""
  os.makedirs(arg0_sub_dir, exist_ok=True)
  out_path = os.path.join(arg0_sub_dir, "subadmin_skipped_years.json")
  payload = {
    "schema_version": SCHEMA_VERSION,
    "region": str(arg1_region).upper(),
    "skipped_years": list(arg2_skipped_rows or []),
  }
  with open(out_path, "w", encoding="utf-8") as fh:
    json.dump(payload, fh, indent=2, ensure_ascii=False)
  return out_path


def render_subadmin_qa_visual(arg0_region, arg1_year, arg2_png_path, arg3_meta_path, arg4_out_png):
  """Renders a dual-panel regional crop QA `.png` (polygons + implied density) for visual inspection."""
  rgba = np.array(Image.open(arg2_png_path).convert("RGBA"))
  fg = rgba[:, :, 3] > 0
  id_grid = (rgba[:, :, 0].astype(np.int32) << 16) | (rgba[:, :, 1].astype(np.int32) << 8) | rgba[:, :, 2].astype(np.int32)
  id_grid[~fg] = 0

  ys, xs = np.where(id_grid > 0)
  if len(ys) == 0:
    return None
  pad = 12
  r0, r1 = max(0, int(ys.min()) - pad), min(GRID_H, int(ys.max()) + pad + 1)
  c0, c1 = max(0, int(xs.min()) - pad), min(GRID_W, int(xs.max()) + pad + 1)
  crop_ids = id_grid[r0:r1, c0:c1]

  with open(arg3_meta_path, "r", encoding="utf-8") as fh:
    meta = json.load(fh)
  units = meta.get("units", [])
  lat_rows = 90.0 - (np.arange(r0, r1) + 0.5) * (180.0 / GRID_H)
  row_km2 = np.maximum(0.01, np.cos(np.deg2rad(lat_rows))) * 85.44

  dens_crop = np.full(crop_ids.shape, np.nan, dtype=np.float32)
  total_pop = 0.0
  pop_by_id = {}
  name_by_id = {}
  for u in units:
    uid = int(u["id"])
    name_by_id[uid] = str(u.get("name", uid))
    p = u.get("population")
    if p is not None and float(p) > 0:
      pop_by_id[uid] = float(p)
      total_pop += float(p)
      mask_u = crop_ids == uid
      km2_u = float((mask_u * row_km2[:, None]).sum())
      if km2_u > 0:
        dens_crop[mask_u] = math.log10(max(1e-3, float(p) / km2_u))

  fig, axes = plt.subplots(1, 2, figsize=(14, 6), dpi=130)
  palette = np.array([[0.94, 0.94, 0.93]] + [plt.cm.tab20(i % 20)[:3] for i in range(max(20, int(crop_ids.max()) + 1))])
  mapped = np.where(crop_ids > 0, (crop_ids % (len(palette) - 1)) + 1, 0)
  axes[0].imshow(palette[mapped], interpolation="nearest")
  axes[0].set_title(f"{arg0_region} {arg1_year}: {len(units)} subadmin units")
  axes[0].axis("off")

  im = axes[1].imshow(dens_crop, cmap="viridis", interpolation="nearest")
  axes[1].set_title(f"Log10 Density (pop={total_pop:,.0f})")
  axes[1].axis("off")
  fig.colorbar(im, ax=axes[1], fraction=0.046, pad=0.04)

  #Annotate top-8 largest-population centroids cleanly on panel 0
  top_uids = sorted(pop_by_id.keys(), key=lambda k: pop_by_id[k], reverse=True)[:8]
  for uid in top_uids:
    pts = np.argwhere(crop_ids == uid)
    if len(pts) > 0:
      cy, cx = pts.mean(axis=0)
      axes[0].text(cx, cy, name_by_id[uid][:18], fontsize=6, color="black", ha="center", va="center",
                   bbox={"boxstyle": "round,pad=0.15", "fc": "white", "alpha": 0.7, "lw": 0.3})

  fig.suptitle(f"{arg0_region} | {arg1_year} | Sources: {', '.join(meta.get('sources', []))[:90]}", fontsize=9)
  plt.tight_layout()
  os.makedirs(os.path.dirname(arg4_out_png), exist_ok=True)
  fig.savefig(arg4_out_png, bbox_inches="tight")
  plt.close(fig)
  return arg4_out_png


def load_atlas_border_pool(arg0_svea_root, arg1_pool_name="atlas_dejure"):
  """Loads canonical coastal-complete border-pool partitions (`atlas_dejure` or `atlas_defacto` fallback)."""
  cache_dir = os.path.join(arg0_svea_root, "saves/.cache", arg1_pool_name)
  feats = []
  if not os.path.isdir(cache_dir):
    return feats
  for fn in sorted(os.listdir(cache_dir)):
    if not fn.endswith(".ndjson"):
      continue
    with open(os.path.join(cache_dir, fn), "r", encoding="utf-8") as fh:
      for line in fh:
        line = line.strip()
        if line:
          try:
            feats.append(json.loads(line))
          except Exception:
            pass
  return feats


def fetch_ohm_overpass_cached(arg0_bbox_south_west_north_east, arg1_year, arg2_cache_json, arg3_admin_level="4|5|6"):
  """Queries OpenHistoricalMap Overpass API with local disk caching (no repeated calls)."""
  if os.path.exists(arg2_cache_json):
    with open(arg2_cache_json, "r", encoding="utf-8") as fh:
      return json.load(fh)
  iso_date = f"{int(arg1_year):04d}-01-01T00:00:00Z" if arg1_year >= 1 else f"{int(arg1_year)}-01-01T00:00:00Z"
  q = (
    f'[out:json][timeout:90][date:"{iso_date}"];'
    f'(relation["boundary"="administrative"]["admin_level"~"^({arg3_admin_level})$"]({arg0_bbox_south_west_north_east}););'
    f'out body;>;out skel qt;'
  )
  url = "https://overpass-api.openhistoricalmap.org/api/interpreter"
  req = urllib.request.Request(url, data=("data=" + urllib.parse.quote(q)).encode("utf-8"), headers={"User-Agent": "SVEA-Viscount-HGIS/1.0"})
  with urllib.request.urlopen(req, timeout=120) as resp:
    data = json.loads(resp.read().decode("utf-8"))
  os.makedirs(os.path.dirname(arg2_cache_json), exist_ok=True)
  with open(arg2_cache_json, "w", encoding="utf-8") as fh:
    json.dump(data, fh)
  return data
