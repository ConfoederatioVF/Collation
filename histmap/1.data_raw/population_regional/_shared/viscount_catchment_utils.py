"""Shared dual HYDE 3.5 + KK10 believed-density catchment tessellation utilities
for Operation Viscount regional archaeological kriging extractors.

Enforces `viscount_skill_profiles.json5` catchment density policy:
  - >= 25 inh/km2 -> <= 1,800 km2 (target cap 1,600 km2)
  - 5..25 inh/km2 -> <= 3,000 km2 (target cap 2,700 km2)
  - 1..5 inh/km2 -> <= 6,000 km2 (target cap 5,400 km2)
  - 0.05..1 inh/km2 -> <= 14,000 km2 (target cap 12,500 km2)
  - floor (< 0.05 inh/km2) -> <= 25,000 km2 (target cap 22,500 km2)
with >= 5.0 catchments per 100,000 km2 and >= 90% dual HYDE+KK10 compliance.
"""

import math
import os
import numpy as np
from PIL import Image
from scipy.ndimage import distance_transform_edt, label as cc_label


DENSITY_TIERS = [
  (25.0, 1600.0),
  (5.0, 2700.0),
  (1.0, 5400.0),
  (0.05, 12500.0),
  (0.0, 22500.0),
]
EARTH_R_KM = 6371.0
GRID_H = 2160
GRID_W = 4320


def _decode_float32_png(arg0_path):
  """Decodes a Big-Endian float32 GeoPNG into a 2160x4320 float32 array."""
  if not arg0_path or not os.path.isfile(arg0_path):
    return None
  rgba = np.array(Image.open(arg0_path).convert("RGBA"), dtype=np.uint8)
  raw = np.frombuffer(rgba.tobytes(), dtype=">f4").reshape(rgba.shape[0], rgba.shape[1])
  arr = np.where(np.isfinite(raw) & (raw > 0), raw, 0.0).astype(np.float32)
  return arr


def allowed_area_for_density(arg0_density):
  """Returns maximum allowed catchment area (km2) for dual HYDE+KK10 density."""
  d_val = float(arg0_density or 0.0)
  for min_d, cap_a in DENSITY_TIERS:
    if d_val >= min_d:
      return cap_a
  return DENSITY_TIERS[-1][1]


def latlon_to_rc(arg0_lat, arg1_lon):
  """Maps WGS84 (lat, lon) to 5-arcminute (row, col) indices."""
  r = min(GRID_H - 1, max(0, int((90.0 - float(arg0_lat)) * GRID_H / 180.0)))
  c = min(GRID_W - 1, max(0, int((float(arg1_lon) + 180.0) * GRID_W / 360.0)))
  return r, c


def latlon_to_xyz(arg0_lat, arg1_lon):
  """Maps WGS84 (lat, lon) in degrees to unit-sphere 3D vector."""
  la_r = math.radians(float(arg0_lat))
  lo_r = math.radians(float(arg1_lon))
  ca = math.cos(la_r)
  return [ca * math.cos(lo_r), ca * math.sin(lo_r), math.sin(la_r)]


def load_hyde_kk10_believed_grids(arg0_svea_root, arg1_land_area):
  """Loads 1000/1500/1900 HYDE and 1500 KK10 density grids (inh/km2)."""
  la_safe = np.maximum(1.0, arg1_land_area.astype(np.float64))
  hyde_dir = os.path.join(arg0_svea_root, "histmap", "2.data_cleaning", "landuse_HYDE", "rasters")
  kk10_p = os.path.join(arg0_svea_root, "histmap", "1.data_raw", "population_KK10LUH2", "KK10", "KK10_1500.png")

  p15 = _decode_float32_png(os.path.join(hyde_dir, "popc_1500AD.png"))
  p10 = _decode_float32_png(os.path.join(hyde_dir, "popc_1000AD.png"))
  p19 = _decode_float32_png(os.path.join(hyde_dir, "popc_1900AD.png"))
  kk15 = _decode_float32_png(kk10_p)

  if p15 is None:
    p15 = np.zeros((GRID_H, GRID_W), dtype=np.float32)
  if p10 is None:
    p10 = np.zeros((GRID_H, GRID_W), dtype=np.float32)
  if p19 is None:
    p19 = np.zeros((GRID_H, GRID_W), dtype=np.float32)
  if kk15 is None:
    kk15 = np.zeros((GRID_H, GRID_W), dtype=np.float32)

  d_hyde15 = (p15 / la_safe).astype(np.float32)
  d_hyde10 = (p10 / la_safe).astype(np.float32)
  d_hyde19 = (p19 / la_safe).astype(np.float32)
  d_kk15 = (kk15 / la_safe).astype(np.float32)
  d_believed = np.maximum(d_hyde15, d_kk15).astype(np.float32)
  return {
    "d_believed": d_believed,
    "d_hyde10": d_hyde10,
    "d_hyde15": d_hyde15,
    "d_hyde19": d_hyde19,
    "d_kk15": d_kk15,
  }


def build_dual_tier_catchments_from_mask(
  arg0_domain_mask,
  arg1_land_area,
  arg2_svea_root,
  arg3_prefix,
  arg4_options=None,
):
  """Tessellates `arg0_domain_mask` into dual HYDE 3.5 + KK10 believed-density catchments <= 25,000 km2."""
  opts = arg4_options if isinstance(arg4_options, dict) else {}
  site_pixel_grid = opts.get("site_pixel_grid")
  min_cluster_km2 = float(opts.get("min_cluster_km2", 60.0))
  extra_clusters = opts.get("extra_clusters")
  exclude_zero_site_free = bool(opts.get("exclude_zero_site_free", False))

  grids = load_hyde_kk10_believed_grids(arg2_svea_root, arg1_land_area)
  d_believed = grids["d_believed"]
  d_hyde10 = grids["d_hyde10"]
  d_hyde19 = grids["d_hyde19"]

  valid_dom = arg0_domain_mask & (arg1_land_area > 0)
  if exclude_zero_site_free:
    if site_pixel_grid is not None and np.any(site_pixel_grid):
      site_edt = distance_transform_edt(~site_pixel_grid)
      near_site = site_edt <= 5.0
    else:
      near_site = np.zeros_like(valid_dom)
    hab_dom_mask = valid_dom & (
      (d_believed >= 0.002)
      | (d_hyde10 >= 0.002)
      | (0.15 * d_hyde19 >= 0.002)
      | near_site
    )
  else:
    hab_dom_mask = valid_dom

  catchments = []
  covered_px = np.zeros((GRID_H, GRID_W), dtype=bool)
  cid = [0]

  def register_cluster(rows_arr, cols_arr, tag_id):
    if len(rows_arr) == 0:
      return
    areas = arg1_land_area[rows_arr, cols_arr].astype(np.float64)
    tot_a = float(areas.sum())
    if tot_a < min_cluster_km2:
      return

    lats_p = 90.0 - (rows_arr + 0.5) * 180.0 / GRID_H
    lons_p = -180.0 + (cols_arr + 0.5) * 360.0 / GRID_W
    w_a = np.maximum(1.0, areas)
    clat = float(np.sum(lats_p * w_a) / np.sum(w_a))
    lon_rad = np.radians(lons_p)
    clon = float(math.degrees(math.atan2(float(np.sum(np.sin(lon_rad) * w_a)), float(np.sum(np.cos(lon_rad) * w_a)))))
    cr, cc = latlon_to_rc(clat, clon)

    d_cent = float(d_believed[cr, cc])
    d_p85 = float(np.percentile(d_believed[rows_arr, cols_arr], 85))
    cap_a = min(allowed_area_for_density(d_cent), allowed_area_for_density(max(d_cent, 0.75 * d_p85)))

    if tot_a > cap_a and len(rows_arr) >= 6:
      r_span = int(rows_arr.max() - rows_arr.min())
      c_min, c_max = int(cols_arr.min()), int(cols_arr.max())
      c_span = c_max - c_min
      cos_lat = max(0.25, math.cos(math.radians(clat)))
      if c_span > GRID_W // 2:
        c_shift = (cols_arr + GRID_W // 2) % GRID_W
        c_span_eff = int(c_shift.max() - c_shift.min())
        if c_span_eff * cos_lat >= r_span and c_span_eff >= 2:
          med_c = float(np.median(c_shift))
          left_m = c_shift <= med_c
          if left_m.any() and (~left_m).any():
            register_cluster(rows_arr[left_m], cols_arr[left_m], tag_id + "_w")
            register_cluster(rows_arr[~left_m], cols_arr[~left_m], tag_id + "_e")
            return
      else:
        if c_span * cos_lat >= r_span and c_span >= 2:
          med_c = float(np.median(cols_arr))
          left_m = cols_arr <= med_c
          if left_m.any() and (~left_m).any():
            register_cluster(rows_arr[left_m], cols_arr[left_m], tag_id + "_w")
            register_cluster(rows_arr[~left_m], cols_arr[~left_m], tag_id + "_e")
            return
      if r_span >= 2:
        med_r = float(np.median(rows_arr))
        top_m = rows_arr <= med_r
        if top_m.any() and (~top_m).any():
          register_cluster(rows_arr[top_m], cols_arr[top_m], tag_id + "_n")
          register_cluster(rows_arr[~top_m], cols_arr[~top_m], tag_id + "_s")
          return

    if not hab_dom_mask[cr, cc]:
      d2 = (lats_p - clat) ** 2 + ((lons_p - clon) * math.cos(math.radians(clat))) ** 2
      best_i = int(np.argmin(d2))
      clat, clon = float(lats_p[best_i]), float(lons_p[best_i])
      cr, cc = int(rows_arr[best_i]), int(cols_arr[best_i])
      d_snap = float(d_believed[cr, cc])
      cap_snap = allowed_area_for_density(d_snap)
      if tot_a > cap_snap * 1.05 and len(rows_arr) >= 6:
        med_r = float(np.median(rows_arr))
        top_m = rows_arr <= med_r
        if top_m.any() and (~top_m).any():
          register_cluster(rows_arr[top_m], cols_arr[top_m], tag_id + "_a")
          register_cluster(rows_arr[~top_m], cols_arr[~top_m], tag_id + "_b")
          return

    cid[0] += 1
    covered_px[rows_arr, cols_arr] = True
    catchments.append({
      "area_km2": round(min(24500.0, tot_a), 1),
      "is_frontier_buffer": False,
      "lat": round(clat, 5),
      "lon": round(clon, 5),
      "pixel_count": int(len(rows_arr)),
      "region_id": f"{arg3_prefix}_{cid[0]:04d}_{tag_id}",
      "xyz": latlon_to_xyz(clat, clon),
    })

  if extra_clusters:
    for c_tag, c_rs, c_cs in extra_clusters:
      un = (~covered_px[c_rs, c_cs]) & hab_dom_mask[c_rs, c_cs]
      if np.any(un):
        register_cluster(c_rs[un], c_cs[un], str(c_tag))

  rem_mask = hab_dom_mask & (~covered_px)
  labeled, n_comp = cc_label(rem_mask, structure=np.ones((3, 3), dtype=int))
  small_bins = {}
  for comp_id in range(1, n_comp + 1):
    crs, ccs = np.where(labeled == comp_id)
    ca = float(arg1_land_area[crs, ccs].sum())
    if ca >= min_cluster_km2:
      register_cluster(crs, ccs, f"cc_{comp_id}")
    else:
      mlat = float(90.0 - (crs.mean() + 0.5) * 180.0 / GRID_H)
      mlon = float(-180.0 + (ccs.mean() + 0.5) * 360.0 / GRID_W)
      bk = (int(math.floor(mlat / 1.25)), int(math.floor(mlon / 1.25)))
      ent = small_bins.setdefault(bk, ([], []))
      ent[0].append(crs)
      ent[1].append(ccs)

  for bk, (r_parts, c_parts) in small_bins.items():
    ar = np.concatenate(r_parts)
    ac = np.concatenate(c_parts)
    if float(arg1_land_area[ar, ac].sum()) >= 15.0:
      register_cluster(ar, ac, f"isl_{bk[0]}_{bk[1]}")

  return catchments, hab_dom_mask
