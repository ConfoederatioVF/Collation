"""Builds contemporaneous attested sub-administrative division rasters and QA visuals
for Operation Viscount macro-region INDUS across all 219 canonical HYDE years (-10000..2026).

Outputs under `_shared/subadmin_hgis/`:
  - `subadmin_skipped_years.json` (-10000..-700 pre-state epochs)
  - `rasters/subadmin_id_<year>.png` (4320x2160 RGBA, big-endian rgb24)
  - `rasters/subadmin_meta_<year>.json` (schema_version = "3.0_attested_subadmin")
  - `qa_visuals/*.png` (dual-panel QA crops + multi-year contact sheets)
"""

import json
import math
import os
import pathlib
import pickle
import re
import sys
import unicodedata

import matplotlib
matplotlib.use("Agg")
import matplotlib.pyplot as plt
import numpy as np
from PIL import Image
from scipy import ndimage
from shapely import contains_xy
from shapely.geometry import box
from shapely.ops import unary_union

SCRIPT_DIR = pathlib.Path(__file__).resolve().parent
INDUS_DIR = SCRIPT_DIR.parents[1]
REGIONAL_DIR = INDUS_DIR.parent
SVEA_ROOT = REGIONAL_DIR.parent.parent.parent
sys.path.insert(0, str(REGIONAL_DIR / "_shared"))

import viscount_subadmin_utils as vsu

PARSED_DIR = SCRIPT_DIR / "parsed"
ENUM_DIR = SCRIPT_DIR / "enumerations"
RASTER_DIR = SCRIPT_DIR / "rasters"
QA_DIR = SCRIPT_DIR / "qa_visuals"
DOMAIN_MASK_PNG = INDUS_DIR / "_shared/sites_indus_south_asia/config/indus_domain_mask.png"

GRID_W = 4320
GRID_H = 2160

LON_CENTERS = -180.0 + (np.arange(GRID_W) + 0.5) * (360.0 / GRID_W)
LAT_CENTERS = 90.0 - (np.arange(GRID_H) + 0.5) * (180.0 / GRID_H)

# Fast geometry -> pixel mask cache so repeated years render in milliseconds
GEOM_RASTER_CACHE = {}


def norm_key(arg0_text):
  s = unicodedata.normalize("NFKD", str(arg0_text or "")).encode("ascii", "ignore").decode("ascii")
  return re.sub(r"[^a-z0-9]+", "", s.lower().strip())


def interp_series(arg0_series_dict, arg1_year, arg2_max_cagr=0.025):
  """Exact value at census year, log-linear CAGR interpolation between anchors, bounded extrapolation."""
  if not arg0_series_dict:
    return None
  pts = sorted((int(k), float(v)) for k, v in arg0_series_dict.items() if v is not None and float(v) > 0)
  if not pts:
    return None
  y = int(arg1_year)
  for ky, kv in pts:
    if ky == y:
      return kv
  if y < pts[0][0]:
    if len(pts) == 1:
      return pts[0][1]
    y0, p0 = pts[0]
    y1, p1 = pts[1]
    rate = max(-0.015, min(arg2_max_cagr, math.log(p1 / p0) / max(1, y1 - y0)))
    return p0 * math.exp(rate * (y - y0))
  if y > pts[-1][0]:
    if len(pts) == 1:
      return pts[-1][1]
    y0, p0 = pts[-2]
    y1, p1 = pts[-1]
    rate = max(0.0, min(arg2_max_cagr, math.log(p1 / p0) / max(1, y1 - y0)))
    return p1 * math.exp(rate * (y - y1))
  for i in range(len(pts) - 1):
    y0, p0 = pts[i]
    y1, p1 = pts[i + 1]
    if y0 < y < y1:
      t = (y - y0) / (y1 - y0)
      return p0 * ((p1 / p0) ** t)
  return None


def is_unmasked_island_unit(arg0_unit):
  if not arg0_unit.get("is_island"):
    return False
  nk = norm_key(arg0_unit.get("name", ""))
  return ("lakshadweep" in nk) or ("laccadive" in nk)


def get_geom_hit_mask(arg0_cache_key, arg1_geom, arg2_land_mask, arg3_allow_unmasked=False):
  """Returns (r0, r1, c0, c1, hit_bool_array) cached by geometry key."""
  if arg0_cache_key in GEOM_RASTER_CACHE:
    return GEOM_RASTER_CACHE[arg0_cache_key]
  g = vsu.repair_polygon_geometry(arg1_geom)
  if g is None:
    GEOM_RASTER_CACHE[arg0_cache_key] = None
    return None
  minx, miny, maxx, maxy = g.bounds
  c0 = max(0, int(math.floor((minx + 180.0) * GRID_W / 360.0)) - 1)
  c1 = min(GRID_W, int(math.ceil((maxx + 180.0) * GRID_W / 360.0)) + 1)
  r0 = max(0, int(math.floor((90.0 - maxy) * GRID_H / 180.0)) - 1)
  r1 = min(GRID_H, int(math.ceil((90.0 - miny) * GRID_H / 180.0)) + 1)
  if c1 <= c0 or r1 <= r0:
    GEOM_RASTER_CACHE[arg0_cache_key] = None
    return None
  gx, gy = np.meshgrid(LON_CENTERS[c0:c1], LAT_CENTERS[r0:r1])
  raw_hit = contains_xy(g, gx, gy)
  hit = raw_hit if arg3_allow_unmasked else (raw_hit & arg2_land_mask[r0:r1, c0:c1])
  if not np.any(hit):
    rp = g.representative_point()
    cy_idx = min(GRID_H - 1, max(0, int((90.0 - rp.y) * GRID_H / 180.0)))
    cx_idx = min(GRID_W - 1, max(0, int((rp.x + 180.0) * GRID_W / 360.0)))
    if arg3_allow_unmasked or arg2_land_mask[cy_idx, cx_idx]:
      hit[cy_idx - r0, cx_idx - c0] = True
    else:
      GEOM_RASTER_CACHE[arg0_cache_key] = None
      return None
  res = (r0, r1, c0, c1, hit)
  GEOM_RASTER_CACHE[arg0_cache_key] = res
  return res


def rasterise_units_cached(arg0_units, arg1_land_mask, arg2_fill_components=None):
  """Fast vectorised rasterisation with optional island-safe nearest-neighbour land fill & sliver absorption."""
  id_grid = np.zeros((GRID_H, GRID_W), dtype=np.int32)
  uid_to_unit = {}
  for idx, u in enumerate(arg0_units):
    uid = int(u.get("id") or (idx + 1))
    u["id"] = uid
    uid_to_unit[uid] = u
    allow_unmasked = is_unmasked_island_unit(u)
    ckey = u.get("cache_key")
    if ckey and ckey in GEOM_RASTER_CACHE:
      cached = GEOM_RASTER_CACHE[ckey]
    elif ckey:
      cached = get_geom_hit_mask(ckey, u.get("geometry"), arg1_land_mask, allow_unmasked)
    else:
      g = vsu.repair_polygon_geometry(u.get("geometry"))
      if g is None:
        continue
      minx, miny, maxx, maxy = g.bounds
      c0 = max(0, int(math.floor((minx + 180.0) * GRID_W / 360.0)) - 1)
      c1 = min(GRID_W, int(math.ceil((maxx + 180.0) * GRID_W / 360.0)) + 1)
      r0 = max(0, int(math.floor((90.0 - maxy) * GRID_H / 180.0)) - 1)
      r1 = min(GRID_H, int(math.ceil((90.0 - miny) * GRID_H / 180.0)) + 1)
      if c1 <= c0 or r1 <= r0:
        continue
      gx, gy = np.meshgrid(LON_CENTERS[c0:c1], LAT_CENTERS[r0:r1])
      raw_hit = contains_xy(g, gx, gy)
      hit = raw_hit if allow_unmasked else (raw_hit & arg1_land_mask[r0:r1, c0:c1])
      if not np.any(hit):
        rp = g.representative_point()
        cy_idx = min(GRID_H - 1, max(0, int((90.0 - rp.y) * GRID_H / 180.0)))
        cx_idx = min(GRID_W - 1, max(0, int((rp.x + 180.0) * GRID_W / 360.0)))
        if allow_unmasked or arg1_land_mask[cy_idx, cx_idx]:
          hit[cy_idx - r0, cx_idx - c0] = True
        else:
          continue
      cached = (r0, r1, c0, c1, hit)

    if cached is None:
      continue
    r0, r1, c0, c1, hit = cached
    sub = id_grid[r0:r1, c0:c1]
    sub[hit] = uid

  # Fill any uncovered land pixels cleanly inside each disconnected macro-component (mainland / Sri Lanka / Andaman / Maldives)
  if arg2_fill_components is not None:
    for comp_mask in arg2_fill_components:
      have = comp_mask & (id_grid > 0)
      need = comp_mask & (id_grid == 0)
      if np.any(have) and np.any(need):
        _, inds = ndimage.distance_transform_edt(~have, return_indices=True)
        nr, nc = inds[0][need], inds[1][need]
        id_grid[need] = id_grid[nr, nc]

  # Repair 1-row interior horizontal scanline gaps
  gap_rows = (id_grid[1:-1, :] == 0) & (id_grid[:-2, :] > 0) & (id_grid[2:, :] > 0) & (id_grid[:-2, :] == id_grid[2:, :])
  if np.any(gap_rows):
    ys, xs = np.where(gap_rows)
    for ry, rx in zip(ys, xs):
      if arg1_land_mask[ry + 1, rx]:
        id_grid[ry + 1, rx] = id_grid[ry, rx]

  # Absorb tiny non-island/non-city-state slivers (< 4 px) into highest-contact valid neighbour
  unique_ids, counts = np.unique(id_grid, return_counts=True)
  for uid, cnt in zip(unique_ids, counts):
    if uid <= 0 or cnt >= 4:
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


def active_atlas_at_year(arg0_polities, arg1_year):
  """Returns active polities at year `arg1_year` sorted largest-first (painter order)."""
  out = []
  for p in arg0_polities:
    cur_g = None
    for ky, kg in p["keyframes"]:
      if ky <= arg1_year:
        cur_g = kg
      else:
        break
    if cur_g is not None and not cur_g.is_empty:
      out.append({"gid": p["gid"], "name": p["name"], "layer": p["layer"], "geometry": cur_g, "area": cur_g.area})
  out.sort(key=lambda x: x["area"], reverse=True)
  return out


def build_empire_subdivisions(arg0_yr, arg1_emp_geom, arg2_emp_name, arg3_geoms):
  """Subdivides monolithic pre-modern empires into attested provinces/subahs/cakras."""
  nm_low = arg2_emp_name.lower()
  sub_list = []

  if -350 <= arg0_yr <= -180 and "maurya" in nm_low:
    ip = arg3_geoms["ind_parts"]
    pak1 = arg3_geoms["pak_adm1"]
    cakras = [
      ("Uttarapatha (Takshashila)", unary_union([g for g in [pak1.get("Punjab"), pak1.get("Khyber Pakhtunkhwa"), pak1.get("Sindh"), pak1.get("Balochistan"), pak1.get("Islamabad Capital Territory"), pak1.get("Azad Kashmir"), pak1.get("Gilgit-Baltistan"), ip["punjab"], ip["haryana"], ip["himachal_pradesh"], ip["jk_undiv"], ip["delhi"]] if g]).buffer(0)),
      ("Prachya (Pataliputra)", unary_union([g for g in [ip["uttar_pradesh_undiv"], ip["bihar_undiv"], ip["west_bengal"], arg3_geoms["bgd_whole"], ip["assam_undiv"]] if g]).buffer(0)),
      ("Avantiratha (Ujjayini)", unary_union([g for g in [ip["rajasthan"], ip["gujarat"], ip["madhya_pradesh_undiv"], ip["dnh_dd"]] if g]).buffer(0)),
      ("Dakshinapatha (Suvarnagiri)", unary_union([g for g in [ip["maharashtra"], ip["karnataka"], ip["telangana"], ip["andhra_coastal"], ip["goa"]] if g]).buffer(0)),
    ]
    if arg0_yr >= -260:
      cakras.append(("Kalinga (Tosali)", ip["odisha"]))
    for cname, mask_g in cakras:
      inter = vsu.repair_polygon_geometry(arg1_emp_geom.intersection(mask_g))
      if inter is not None and inter.area > 0.08:
        sub_list.append((cname, inter, "ashokan_edicts_arthashastra_hgis", "border_pool_reconstructed"))
    return sub_list

  if 350 <= arg0_yr <= 550 and "gupta" in nm_low:
    ip = arg3_geoms["ind_parts"]
    bhuktis = [
      ("Madhyadesha and Magadha (Pataliputra)", unary_union([g for g in [ip["uttar_pradesh_undiv"], ip["bihar_undiv"], ip["haryana"], ip["delhi"], ip["punjab"]] if g]).buffer(0)),
      ("Pundravardhana (Bengal)", unary_union([g for g in [ip["west_bengal"], arg3_geoms["bgd_whole"], ip["odisha"], ip["assam_undiv"]] if g]).buffer(0)),
      ("Avanti and Malwa (Ujjayini)", unary_union([g for g in [ip["madhya_pradesh_undiv"], ip["rajasthan"]] if g]).buffer(0)),
      ("Saurashtra and Lata (Western)", unary_union([g for g in [ip["gujarat"], ip["dnh_dd"]] if g]).buffer(0)),
    ]
    for cname, mask_g in bhuktis:
      inter = vsu.repair_polygon_geometry(arg1_emp_geom.intersection(mask_g))
      if inter is not None and inter.area > 0.08:
        sub_list.append((cname, inter, "gupta_copperplate_inscriptions_hgis", "border_pool_reconstructed"))
    return sub_list

  if 1250 <= arg0_yr <= 1390 and "delhi" in nm_low and arg1_emp_geom.area > 50.0:
    ms = arg3_geoms["mughal_subahs"]
    iqtas = [
      ("Delhi and Doab Iqta", unary_union([g for g in [ms["Delhi"], ms["Agra"]] if g]).buffer(0)),
      ("Lahore and Multan Iqtas", unary_union([g for g in [ms["Lahore"], ms["Multan"], ms["Thatta (Sindh)"]] if g]).buffer(0)),
      ("Awadh and Kara-Manikpur Iqta", unary_union([g for g in [ms["Awadh"], ms["Allahabad"]] if g]).buffer(0)),
      ("Bihar and Lakhnauti Iqtas", unary_union([g for g in [ms["Bihar"], ms["Bengal"], ms["Orissa"]] if g]).buffer(0)),
      ("Gujarat and Malwa Iqtas", unary_union([g for g in [ms["Gujarat"], ms["Malwa"], ms["Ajmer"]] if g]).buffer(0)),
      ("Deccan (Daulatabad) Iqta", unary_union([g for g in [ms["Khandesh"], ms["Berar"], ms["Ahmadnagar (Aurangabad)"], ms["Bidar"], ms["Golconda (Hyderabad)"]] if g]).buffer(0)),
    ]
    for cname, mask_g in iqtas:
      inter = vsu.repair_polygon_geometry(arg1_emp_geom.intersection(mask_g))
      if inter is not None and inter.area > 0.08:
        sub_list.append((cname, inter, "delhi_sultanate_tarikh_firoz_shahi_hgis", "border_pool_reconstructed"))
    return sub_list

  if 1580 <= arg0_yr <= 1740 and "mughal" in nm_low:
    for sname, sgeom in arg3_geoms["mughal_subahs"].items():
      if sgeom is None:
        continue
      inter = vsu.repair_polygon_geometry(arg1_emp_geom.intersection(sgeom))
      if inter is not None and inter.area > 0.05:
        sub_list.append((f"Subah {sname}", inter, "ain_i_akbari_1595_habib_atlas", "border_pool_reconstructed"))
    return sub_list

  if 1730 <= arg0_yr <= 1818 and "maratha" in nm_low and arg1_emp_geom.area > 25.0:
    ip = arg3_geoms["ind_parts"]
    mar_divs = [
      ("Peshwa Domain (Poona-Konkan)", unary_union([g for g in [ip["bombay_mh"], ip["marathwada"], ip["bombay_ka"], ip["goa"]] if g]).buffer(0)),
      ("Bhonsle Domain (Nagpur-Berar-Orissa)", unary_union([g for g in [ip["vidarbha"], ip["chhattisgarh"], ip["odisha"], ip["cp_mp"]] if g]).buffer(0)),
      ("Scindia Domain (Gwalior-North India)", unary_union([g for g in [ip["uttar_pradesh_undiv"], ip["delhi"], ip["haryana"], ip["rajasthan"], ip["madhya_bharat"]] if g]).buffer(0)),
      ("Holkar Domain (Malwa-Indore)", unary_union([g for g in [ip["bhopal"], ip["vindhya_pradesh"]] if g]).buffer(0)),
      ("Gaekwad Domain (Baroda-Gujarat)", unary_union([g for g in [ip["gujarat"], ip["dnh_dd"]] if g]).buffer(0)),
    ]
    for cname, mask_g in mar_divs:
      inter = vsu.repair_polygon_geometry(arg1_emp_geom.intersection(mask_g))
      if inter is not None and inter.area > 0.05:
        sub_list.append((cname, inter, "maratha_confederacy_habib_atlas", "border_pool_reconstructed"))
    return sub_list

  if 1757 <= arg0_yr <= 1857 and ("east india company" in nm_low or "british" in nm_low) and arg1_emp_geom.area > 15.0:
    bp = arg3_geoms["british_provinces"]
    pres = [
      ("Bengal Presidency", unary_union([g for g in [bp["bengal_pre1905"], bp["assam_1874_1947"]] if g]).buffer(0)),
      ("Madras Presidency", unary_union([g for g in [bp["madras"], bp["coorg"]] if g]).buffer(0)),
      ("Bombay Presidency", bp["bombay_with_sind"]),
    ]
    if arg0_yr >= 1836:
      pres.append(("North-Western Provinces", bp["united_provinces"]))
      pres.append(("Central Provinces (Saugor-Nerbudda)", bp["cp_berar"]))
    if arg0_yr >= 1849:
      pres.append(("Punjab Province (EIC)", bp["punjab_1849_1901"]))
    for cname, mask_g in pres:
      inter = vsu.repair_polygon_geometry(arg1_emp_geom.intersection(mask_g))
      if inter is not None and inter.area > 0.05:
        sub_list.append((cname, inter, "eic_presidencies_hgis", "border_pool_reconstructed"))
    return sub_list

  return []


def lookup_raj_census_year(arg0_enums, arg1_yr):
  """Maps 1870..1940 HYDE decennial years to Census of India 1871-72..1941."""
  cy = {1870: 1872, 1880: 1881, 1890: 1891, 1900: 1901, 1910: 1911, 1920: 1921, 1930: 1931, 1940: 1941}.get(arg1_yr)
  if cy is None:
    return None, {}
  if cy == 1872:
    return 1872, dict(arg0_enums.get("india_1871_prov", {}))
  if cy == 1941:
    return 1941, dict(arg0_enums["india_1941_prov"])
  out = {}
  for nm, d in arg0_enums["raj_t2"].items():
    val = d.get(cy) if cy in d else d.get(str(cy))
    if val is not None:
      out[nm] = float(val)
  return cy, out


def build_british_raj_year(arg0_yr, arg1_atlas, arg2_geoms, arg3_enums, arg4_dom_poly):
  """Builds 1860..1940 British Provinces + Named Princely States + Agency Remainders + Ceylon + Nepal/Bhutan/Maldives."""
  bp = arg2_geoms["british_provinces"]
  defacto = active_atlas_at_year(arg1_atlas["atlas_defacto"], arg0_yr)
  cy, raj_pops = lookup_raj_census_year(arg3_enums, arg0_yr)

  # Separate Princely States vs British India / Foreign Neighbours (exact names, no Chhota/CG Udaipur collision)
  princely_named_targets = {
    "hyderabad": ("Hyderabad State", "Hyderabad State", "Hyderabad"),
    "mysore": ("Mysore State", "Mysore State", "Mysore"),
    "baroda": ("Baroda State", "Baroda State", "Baroda"),
    "jammuandkashmir": ("Jammu and Kashmir State", "Jammu and Kashmir State", "Jammu and Kashmir"),
    "travancore": ("Travancore State", "Travancore State", "Travancore"),
    "cochin": ("Cochin State", "Cochin State", "Cochin"),
    "gwalior": ("Gwalior State", "Gwalior State", "Gwalior"),
    "kalat": ("Kalat State", "Kalat", "Baluchistan States"),
    "makran": ("Kalat State", "Kalat", "Baluchistan States"),
    "kharan": ("Kalat State", "Kalat", "Baluchistan States"),
    "lasbela": ("Las Bela State", "Las Bela", "Baluchistan States"),
    "khairpur": ("Khairpur State", "Khairpur", "Bombay States"),
    "manipur": ("Manipur State", "Manipur", "Assam States"),
    "coochbehar": ("Cooch Behar State", "Cooch Behar", "Bengal States"),
    "tripura": ("Tripura State", "Tripura", "Bengal States"),
    "hilltippera": ("Tripura State", "Tripura", "Bengal States"),
    "sikkim": ("Sikkim State", "Sikkim State", "Sikkim"),
    "bhopal": ("Bhopal State", "Bhopal", "Central India Agency"),
    "indore": ("Indore State", "Indore", "Central India Agency"),
    "rewa": ("Rewa State", "Rewa", "Central India Agency"),
    "orchha": ("Orchha State", "Orchha", "Central India Agency"),
    "dhar": ("Dhar State", "Dhar", "Central India Agency"),
    "jaora": ("Jaora State", "Jaora", "Central India Agency"),
    "panna": ("Panna State", "Panna", "Central India Agency"),
    "datia": ("Datia State", "Datia", "Central India Agency"),
    "chhatarpur": ("Chhatarpur State", "Chhatarpur", "Central India Agency"),
    "dewas": ("Dewas State", "Dewas", "Central India Agency"),
    "ratlam": ("Ratlam State", "Ratlam", "Central India Agency"),
    "rajgarh": ("Rajgarh State", "Rajgarh", "Central India Agency"),
    "narsinghgarh": ("Narsinghgarh State", "Narsinghgarh", "Central India Agency"),
    "khilchipur": ("Khilchipur State", "Khilchipur", "Central India Agency"),
    "barwani": ("Barwani State", "Barwani", "Central India Agency"),
    "jhabua": ("Jhabua State", "Jhabua", "Central India Agency"),
    "alirajpur": ("Alirajpur State", "Alirajpur", "Central India Agency"),
    "samthar": ("Samthar State", "Samthar", "Central India Agency"),
    "bijawar": ("Bijawar State", "Bijawar", "Central India Agency"),
    "ajaigarh": ("Ajaigarh State", "Ajaigarh", "Central India Agency"),
    "maihar": ("Maihar State", "Maihar", "Central India Agency"),
    "nagod": ("Nagod State", "Nagod", "Central India Agency"),
    "charkhari": ("Charkhari State", "Charkhari", "Central India Agency"),
    "sitamau": ("Sitamau State", "Sitamau", "Central India Agency"),
    "piploda": ("Piploda State", "Piploda", "Central India Agency"),
    "bahawalpur": ("Bahawalpur State", "Bahawalpur", "Punjab States Agency"),
    "patiala": ("Patiala State", "Patiala", "Punjab States Agency"),
    "kapurthala": ("Kapurthala State", "Kapurthala", "Punjab States Agency"),
    "nabha": ("Nabha State", "Nabha", "Punjab States Agency"),
    "jind": ("Jind State", "Jind", "Punjab States Agency"),
    "faridkot": ("Faridkot State", "Faridkot", "Punjab States Agency"),
    "malerkotla": ("Malerkotla State", "Malerkotla", "Punjab States Agency"),
    "mandi": ("Mandi State", "Mandi", "Punjab States Agency"),
    "chamba": ("Chamba State", "Chamba", "Punjab States Agency"),
    "suket": ("Suket State", "Suket", "Punjab States Agency"),
    "sirmur": ("Sirmur State", "Sirmur", "Punjab States"),
    "bilaspur": ("Bilaspur State", "Bilaspur", "Punjab States"),
    "bushahr": ("Bushahr State", "Bashahr", "Punjab States"),
    "bikaner": ("Bikaner State", "Bikaner", "Rajputana Agency"),
    "jodhpur": ("Marwar (Jodhpur) State", "Marwar", "Rajputana Agency"),
    "marwar": ("Marwar (Jodhpur) State", "Marwar", "Rajputana Agency"),
    "jaipur": ("Jaipur State", "Jaipur", "Rajputana Agency"),
    "mewar": ("Mewar (Udaipur) State", "Mewar", "Rajputana Agency"),
    "alwar": ("Alwar State", "Alwar", "Rajputana Agency"),
    "bharatpur": ("Bharatpur State", "Bharatpur", "Rajputana Agency"),
    "kota": ("Kotah State", "Kotah", "Rajputana Agency"),
    "kotah": ("Kotah State", "Kotah", "Rajputana Agency"),
    "bundi": ("Bundi State", "Bundi", "Rajputana Agency"),
    "dholpur": ("Dholpur State", "Dholpur", "Rajputana Agency"),
    "tonk": ("Tonk State", "Tonk", "Rajputana Agency"),
    "jaisalmer": ("Jaisalmer State", "Jaisalmer", "Rajputana Agency"),
    "sirohi": ("Sirohi State", "Sirohi", "Rajputana Agency"),
    "karauli": ("Karauli State", "Karauli", "Rajputana Agency"),
    "dungarpur": ("Dungarpur State", "Dungarpur", "Rajputana Agency"),
    "banswara": ("Banswara State", "Banswara", "Rajputana Agency"),
    "pratapgarh": ("Pratapgarh State", "Partabgarh", "Rajputana Agency"),
    "partabgarh": ("Pratapgarh State", "Partabgarh", "Rajputana Agency"),
    "jhalawar": ("Jhalawar State", "Jhalawar", "Rajputana Agency"),
    "shahpura": ("Shahpura State", "Shahpura", "Rajputana Agency"),
    "kishangarh": ("Kishangarh State", "Kishangarh", "Rajputana Agency"),
    "mayurbhanj": ("Mayurbhanj State", "Mayurbhanj", "Bihar and Orissa States"),
    "keonjhar": ("Keonjhar State", "Keonjhar", "Bihar and Orissa States"),
    "dhenkanal": ("Dhenkanal State", "Dhenkanal", "Bihar and Orissa States"),
    "gangpur": ("Gangpur State", "Gangpur", "Bihar and Orissa States"),
    "sonepur": ("Sonepur State", "Sonepur", "Bihar and Orissa States"),
    "baudh": ("Baudh State", "Baudh", "Bihar and Orissa States"),
    "bamra": ("Bamra State", "Bamra", "Bihar and Orissa States"),
    "bonai": ("Bonai State", "Bonai", "Bihar and Orissa States"),
    "athmallik": ("Athmallik State", "Athmallik", "Bihar and Orissa States"),
    "nayagarh": ("Nayagarh State", "Nayagarh", "Bihar and Orissa States"),
    "bastar": ("Bastar State", "Bastar", "Central Provinces States"),
    "surguja": ("Surguja State", "Surguja", "Central Provinces States"),
    "jashpur": ("Jashpur State", "Jashpur", "Central Provinces States"),
    "raigarh": ("Raigarh State", "Raigarh", "Central Provinces States"),
    "kanker": ("Kanker State", "Kanker", "Central Provinces States"),
    "korea": ("Korea State", "Korea", "Central Provinces States"),
    "kawardha": ("Kawardha State", "Kawardha", "Central Provinces States"),
    "khairagarh": ("Khairagarh State", "Khairagarh", "Central Provinces States"),
    "nandgaon": ("Nandgaon State", "Nandgaon", "Central Provinces States"),
    "sarangarh": ("Sarangarh State", "Sarangarh", "Central Provinces States"),
    "kolhapur": ("Kolhapur State", "Kolhapur", "Bombay States"),
    "chhotaudaipur": ("Chhota Udaipur State", "Chhota Udepur", "Bombay States"),
    "rajpipla": ("Rajpipla State", "Rajpipla", "Bombay States"),
    "baria": ("Baria State", "Baria", "Bombay States"),
    "cambay": ("Cambay State", "Cambay", "Bombay States"),
    "balasinor": ("Balasinor State", "Balasinor", "Bombay States"),
    "sant": ("Sant State", "Sant", "Bombay States"),
    "lunavada": ("Lunavada State", "Lunavada", "Bombay States"),
    "sawantwadi": ("Sawantwadi State", "Sawantwadi", "Bombay States"),
    "bhor": ("Bhor State", "Bhor", "Bombay States"),
    "jath": ("Jath State", "Jath", "Bombay States"),
    "aundh": ("Aundh State", "Aundh", "Bombay States"),
    "akkalkot": ("Akkalkot State", "Akalkot", "Bombay States"),
    "akalkot": ("Akkalkot State", "Akalkot", "Bombay States"),
    "jamkhandi": ("Jamkhandi State", "Jamkhandi", "Bombay States"),
    "janjira": ("Janjira State", "Janjira", "Bombay States"),
    "cutch": ("Cutch State", "Cutch", "Western India States Agency"),
    "bhavnagar": ("Bhavnagar State", "Bhavanagar", "Western India States Agency"),
    "junagadh": ("Junagadh State", "Junagadh", "Western India States Agency"),
    "nawanagar": ("Nawanagar State", "Nawanagar", "Western India States Agency"),
    "palanpur": ("Palanpur State", "Palanpur", "Western India States Agency"),
    "idar": ("Idar State", "Idar", "Western India States Agency"),
    "radhanpur": ("Radhanpur State", "Radhanpur", "Western India States Agency"),
    "dhrangadhra": ("Dhrangadhra State", "Dhrangadhra", "Western India States Agency"),
    "gondal": ("Gondal State", "Gondal", "Western India States Agency"),
    "morvi": ("Morvi State", "Morvi", "Western India States Agency"),
    "porbandar": ("Porbandar State", "Porbandar", "Western India States Agency"),
    "limbdi": ("Limbdi State", "Limbdi", "Western India States Agency"),
    "wankaner": ("Wankaner State", "Wankaner", "Western India States Agency"),
    "rajkot": ("Rajkot State", "Rajkot", "Western India States Agency"),
    "dhrol": ("Dhrol State", "Dhrol", "Western India States Agency"),
    "palitana": ("Palitana State", "Palitana", "Western India States Agency"),
    "wadhwan": ("Wadhwan State", "Wadhwan", "Western India States Agency"),
    "danta": ("Danta State", "Danta", "Western India States Agency"),
    "pudukkottai": ("Pudukkottai State", "Pudukkottai", "Madras States Agency"),
    "banganapalle": ("Banganapalle State", "Banganapalle", "Madras States Agency"),
    "sandur": ("Sandur State", "Sandur", "Madras States Agency"),
    "rampur": ("Rampur State", "Rampur", "United Provinces States"),
    "tehrigarhwal": ("Tehri-Garhwal State", "Tehri-Garhwal", "United Provinces States"),
    "benares": ("Benares State", "Benares", "United Provinces States"),
  }

  princely_pols = []
  brit_geom = None
  for pol in defacto:
    nm = pol["name"]
    nk = norm_key(nm)
    if any(x in nk for x in [
      "persia", "afghanistan", "tibet", "gandenphodrang", "burma", "siam", "russia", "qing", "china", "oman", "pamir",
      "nepal", "bhutan", "ceylon", "srilanka", "maldives",
      "hsipaw", "hsenwi", "mongmit", "monghsu", "hsawnghsup", "singaling", "wuntho", "tawngpeng",
      "lawksawk", "manglon", "kehsi", "mongkung", "mongnawng", "chinesewarlords", "aceh", "langkat", "deli", "serdang",
      "mawkmai", "mongpan", "laihka", "yawnghwe", "mawstate", "hsatung", "mongpai", "samka", "mongpawn", "yengan",
      "hsamonghkam", "hopong", "wanyin", "loiai", "mongsit", "namhkom", "sakoi", "pangtara", "nawngwawn", "kyong",
      "namhkai", "mawson", "poila", "kyawkku", "pangmi", "loimaw", "mawnang", "namtok",
      "imperialstateofiran", "thailand", "indochina", "sovietunion", "kingdomofjeypore",
    ]) or nk == "iran":
      continue
    g = vsu.repair_polygon_geometry(pol["geometry"].intersection(arg4_dom_poly))
    if g is None or g.is_empty:
      continue
    if "britishindia" in nk or "eastindiacompany" in nk:
      brit_geom = g if brit_geom is None else unary_union([brit_geom, g]).buffer(0)
      continue
    princely_pols.append((nm, nk, g))

  # Resolve British India Provinces cleanly
  units = []
  src_tag = f"census_of_india_{cy}" if cy else "british_raj_hgis"
  if arg0_yr == 1860:
    prov_specs = [
      ("Bengal Presidency (Lower Provinces)", bp["bengal_pre1905"], 40852397.0),
      ("North-Western Provinces", bp["nwp_1860"], 30271885.0),
      ("Oudh", bp["oudh_1856"], None),
      ("Punjab Province", bp["punjab_1849_1901"], 12717821.0),
      ("Central Provinces", bp["cp_berar"], None),
      ("Bombay Presidency (incl. Sind)", bp["bombay_with_sind"], 11109067.0),
      ("Madras Presidency", bp["madras"], 22031697.0),
      ("Ajmer-Merwara", bp["ajmer_merwara"], None),
      ("Coorg", bp["coorg"], None),
    ]
  elif arg0_yr == 1870:
    prov_specs = [
      ("Bengal", bp["bengal_pre1905"], raj_pops.get("Bengal")),
      ("North-Western Provinces and Oudh", bp["united_provinces"], raj_pops.get("North-Western Provinces and Oudh")),
      ("Punjab", bp["punjab_1849_1901"], raj_pops.get("Punjab")),
      ("Central Provinces and Berar", bp["cp_berar"], raj_pops.get("Central Provinces and Berar")),
      ("Bombay (incl. Sind)", bp["bombay_with_sind"], raj_pops.get("Bombay (incl. Sind)")),
      ("Madras", bp["madras"], raj_pops.get("Madras")),
      ("Ajmer-Merwara", bp["ajmer_merwara"], raj_pops.get("Ajmer-Merwara")),
      ("Coorg", bp["coorg"], raj_pops.get("Coorg")),
      ("Andaman and Nicobar Islands", bp["andaman_nicobar"], raj_pops.get("Andaman and Nicobar Islands")),
    ]
  elif arg0_yr in (1880, 1890, 1900):
    bengal_comb = raj_pops.get("Bengal", 0) + raj_pops.get("Bihar and Orissa", 0)
    punjab_comb = (
      raj_pops.get("Punjab", 0)
      + raj_pops.get("North-West Frontier Province (Districts and Administered Territories)", 0)
      + raj_pops.get("Delhi", 0)
    )
    prov_specs = [
      ("Bengal", bp["bengal_pre1905"], bengal_comb),
      ("Assam", bp["assam_1874_1947"], raj_pops.get("Assam")),
      ("United Provinces of Agra and Oudh", bp["united_provinces"], raj_pops.get("United Provinces of Agra and Oudh")),
      ("Punjab", bp["punjab_1849_1901"], punjab_comb),
      ("Baluchistan (British Districts)", bp["baluchistan"], raj_pops.get("Baluchistan (Districts and Administered Territories)")),
      ("Central Provinces and Berar", bp["cp_berar"], raj_pops.get("Central Provinces and Berar")),
      ("Bombay (incl. Sind)", bp["bombay_with_sind"], raj_pops.get("Bombay")),
      ("Madras", bp["madras"], raj_pops.get("Madras")),
      ("Ajmer-Merwara", bp["ajmer_merwara"], raj_pops.get("Ajmer-Merwara")),
      ("Coorg", bp["coorg"], raj_pops.get("Coorg")),
      ("Andaman and Nicobar Islands", bp["andaman_nicobar"], raj_pops.get("Andaman and Nicobar Islands")),
    ]
  elif arg0_yr == 1910:
    # Curzon Partition of Bengal (1905-1911) - exact 1911 Census of India British Territory totals
    wb_bo = 52668269.0
    eb_assam = 34018527.0
    prov_specs = [
      ("Bengal (West Bengal, Bihar and Orissa)", bp["bengal_1905_1911"], wb_bo),
      ("Eastern Bengal and Assam", bp["eastern_bengal_assam_1905_1911"], eb_assam),
      ("United Provinces of Agra and Oudh", bp["united_provinces"], raj_pops.get("United Provinces of Agra and Oudh")),
      ("Punjab", bp["punjab_1901_1911"], raj_pops.get("Punjab", 0) + raj_pops.get("Delhi", 0)),
      ("North-West Frontier Province", bp["nwfp_1901_1947"], raj_pops.get("North-West Frontier Province (Districts and Administered Territories)")),
      ("Baluchistan (British Districts)", bp["baluchistan"], raj_pops.get("Baluchistan (Districts and Administered Territories)")),
      ("Central Provinces and Berar", bp["cp_berar"], raj_pops.get("Central Provinces and Berar")),
      ("Bombay (incl. Sind)", bp["bombay_with_sind"], raj_pops.get("Bombay")),
      ("Madras", bp["madras"], raj_pops.get("Madras")),
      ("Ajmer-Merwara", bp["ajmer_merwara"], raj_pops.get("Ajmer-Merwara")),
      ("Coorg", bp["coorg"], raj_pops.get("Coorg")),
      ("Andaman and Nicobar Islands", bp["andaman_nicobar"], raj_pops.get("Andaman and Nicobar Islands")),
    ]
  elif arg0_yr in (1920, 1930):
    prov_specs = [
      ("Bengal", bp["bengal_1912_1947"], raj_pops.get("Bengal")),
      ("Assam", bp["assam_1874_1947"], raj_pops.get("Assam")),
      ("Bihar and Orissa", bp["bihar_and_orissa_1912_1936"], raj_pops.get("Bihar and Orissa")),
      ("United Provinces of Agra and Oudh", bp["united_provinces"], raj_pops.get("United Provinces of Agra and Oudh")),
      ("Punjab", bp["punjab_1912_1947"], raj_pops.get("Punjab")),
      ("Delhi", bp["delhi"], raj_pops.get("Delhi")),
      ("North-West Frontier Province", bp["nwfp_1901_1947"], raj_pops.get("North-West Frontier Province (Districts and Administered Territories)")),
      ("Baluchistan (British Districts)", bp["baluchistan"], raj_pops.get("Baluchistan (Districts and Administered Territories)")),
      ("Central Provinces and Berar", bp["cp_berar"], raj_pops.get("Central Provinces and Berar")),
      ("Bombay (incl. Sind)", bp["bombay_with_sind"], raj_pops.get("Bombay")),
      ("Madras", bp["madras"], raj_pops.get("Madras")),
      ("Ajmer-Merwara", bp["ajmer_merwara"], raj_pops.get("Ajmer-Merwara")),
      ("Coorg", bp["coorg"], raj_pops.get("Coorg")),
      ("Andaman and Nicobar Islands", bp["andaman_nicobar"], raj_pops.get("Andaman and Nicobar Islands")),
    ]
  else:  # 1940
    prov_specs = [
      ("Bengal", bp["bengal_1912_1947"], raj_pops.get("Bengal")),
      ("Assam", bp["assam_1874_1947"], raj_pops.get("Assam")),
      ("Bihar", bp["bihar_1936_1947"], raj_pops.get("Bihar")),
      ("Orissa", bp["orissa_1936_1947"], raj_pops.get("Orissa")),
      ("United Provinces of Agra and Oudh", bp["united_provinces"], raj_pops.get("United Provinces of Agra and Oudh")),
      ("Punjab", bp["punjab_1912_1947"], raj_pops.get("Punjab")),
      ("Delhi", bp["delhi"], raj_pops.get("Delhi")),
      ("North-West Frontier Province", bp["nwfp_1901_1947"], raj_pops.get("North-West Frontier Province")),
      ("Baluchistan (British Districts)", bp["baluchistan"], raj_pops.get("Baluchistan")),
      ("Sind", bp["sind"], raj_pops.get("Sind")),
      ("Bombay", bp["bombay_no_sind"], raj_pops.get("Bombay")),
      ("Central Provinces and Berar", bp["cp_berar"], raj_pops.get("Central Provinces and Berar")),
      ("Madras", bp["madras"], raj_pops.get("Madras")),
      ("Ajmer-Merwara", bp["ajmer_merwara"], raj_pops.get("Ajmer-Merwara")),
      ("Coorg", bp["coorg"], raj_pops.get("Coorg")),
      ("Andaman and Nicobar Islands", bp["andaman_nicobar"], raj_pops.get("Andaman and Nicobar Islands")),
    ]

  # Subtract Princely States union from British provinces cleanly
  princely_union = unary_union([g for _, _, g in princely_pols]).buffer(0) if princely_pols else None
  for pname, pgeom, ppop in prov_specs:
    if pgeom is None:
      continue
    g_clean = pgeom
    if "andaman" not in pname.lower() and princely_union is not None:
      g_clean = vsu.repair_polygon_geometry(pgeom.difference(princely_union))
    if g_clean is not None and not g_clean.is_empty:
      units.append({
        "code": f"raj_{norm_key(pname)}_{arg0_yr}",
        "name": pname,
        "population": ppop,
        "source": src_tag,
        "source_year": cy or arg0_yr,
        "border_source": "border_pool_reconstructed",
        "is_island": "andaman" in pname.lower(),
        "is_city_state": pname == "Delhi",
        "historically_invariant_border": False,
        "geometry": g_clean,
      })

  # Named major Princely States (deduplicated BEFORE enumeration & summation) + Agency Remainders
  agency_minor = {}
  named_agency_sum = {}
  pr1931 = arg3_enums["principal_states_1931"]
  princely_1931 = arg3_enums.get("princely_1931", {})
  raj_t2 = arg3_enums["raj_t2"]

  def est_princely_pop(arg0_ps_key, arg1_agency_key):
    if cy is None:
      return None
    short_key = re.sub(r"\s+State$", "", arg0_ps_key).strip()
    rk = norm_key(short_key)
    rk_alt = norm_key(arg0_ps_key)
    if cy == 1872:
      if arg0_ps_key in raj_pops:
        return float(raj_pops[arg0_ps_key])
      if f"{short_key} State" in raj_pops:
        return float(raj_pops[f"{short_key} State"])
      if arg1_agency_key == "Rajputana Agency":
        rts = arg3_enums["rajputana_ts"].get(rk) or arg3_enums["rajputana_ts"].get(rk_alt)
        if rts and (1891 in rts or "1891" in rts):
          v91 = float(rts.get(1891) or rts.get("1891"))
          return round(v91 * (10102105.0 / 12153631.0) * (8981588.0 / 10102105.0))
      if arg1_agency_key == "Central India Agency":
        p31_val = pr1931.get(arg0_ps_key) or pr1931.get(short_key)
        if p31_val:
          return round(float(p31_val) * (6100405.0 / 6632790.0) * (5164954.0 / 6100405.0))
      if arg0_ps_key == "Gwalior State":
        return round(2993652.0 * (7699502.0 / 9094057.0))
      return None
    if arg0_ps_key in raj_pops:
      return float(raj_pops[arg0_ps_key])
    if short_key in raj_pops:
      return float(raj_pops[short_key])
    # Rajputana states exact 1891-1941 table (and 1881 ratio-scaled from 1891)
    rts = arg3_enums["rajputana_ts"].get(rk) or arg3_enums["rajputana_ts"].get(rk_alt)
    if rts:
      if cy in rts:
        return float(rts[cy])
      if str(cy) in rts:
        return float(rts[str(cy)])
      if cy == 1881 and (1891 in rts or "1891" in rts):
        v91 = float(rts.get(1891) or rts.get("1891"))
        return round(v91 * (10102105.0 / 12153631.0))
    # Scale 1931 Principal State or Princely-1931 figure by Agency ratio at census year `cy`
    p31_val = pr1931.get(arg0_ps_key) or pr1931.get(short_key)
    if not p31_val:
      if rk == "dewas":
        p31_val = (princely_1931.get("dewasjuniorbranch", {}).get("pop_1931", 0) or 0) + (princely_1931.get("dewasseniorbranch", {}).get("pop_1931", 0) or 0)
      elif rk == "bilaspur":
        p31_val = princely_1931.get("bilaspurkahlur", {}).get("pop_1931")
      elif rk == "wadhwan":
        p31_val = princely_1931.get("wadhwanvadhwan", {}).get("pop_1931")
      elif rk == "vijaynagar":
        p31_val = princely_1931.get("vijayanagar", {}).get("pop_1931")
      elif rk in princely_1931:
        p31_val = princely_1931[rk].get("pop_1931")
    if p31_val:
      if cy == 1931:
        return float(p31_val)
      ag_lookup = arg1_agency_key
      if cy == 1941 and arg1_agency_key in ("Bihar and Orissa States", "Central Provinces States"):
        ag_lookup = "Eastern States Agency"
      elif cy == 1941 and arg1_agency_key == "Punjab States":
        ag_lookup = "Punjab States Agency"
      if ag_lookup == "Eastern States Agency" and cy == 1941:
        ag_1931 = (raj_t2.get("Bihar and Orissa States", {}).get(1931, 0) or 0) + (raj_t2.get("Central Provinces States", {}).get(1931, 0) or 0)
        ag_cy = raj_pops.get("Eastern States Agency")
        if ag_1931 and ag_cy:
          return round(float(p31_val) * (float(ag_cy) / float(ag_1931)))
      if ag_lookup in raj_t2:
        ag_1931 = raj_t2[ag_lookup].get(1931) or raj_t2[ag_lookup].get("1931")
        ag_cy = raj_pops.get(ag_lookup)
        if ag_1931 and ag_cy:
          return round(float(p31_val) * (float(ag_cy) / float(ag_1931)))
    return None

  ip = arg2_geoms["ind_parts"]
  pak1 = arg2_geoms["pak_adm1"]
  rajasthan_g = ip["rajasthan"]
  gujarat_g = ip["gujarat"]
  mp_g = unary_union([ip["madhya_pradesh"], ip["madhya_bharat"], ip["vindhya_pradesh"], ip["bhopal"]]).buffer(0)
  baloch_g = pak1["Balochistan"]
  nwfp_g = unary_union([pak1["Khyber Pakhtunkhwa"], pak1["FATA"]]).buffer(0)
  punjab_g = unary_union([ip["punjab"], ip["haryana"], ip["himachal_pradesh"], pak1["Punjab"]]).buffer(0)
  orissa_g = unary_union([ip["odisha"], ip["jharkhand"]]).buffer(0)
  cg_g = ip["chhattisgarh"]
  mh_g = ip["maharashtra"]

  named_geoms = {}
  named_meta = {}
  for nm, nk, g in princely_pols:
    rp = g.representative_point()
    lat, lon = rp.y, rp.x
    if "stateofindia" in nk and lon < 75.5 and lat < 17.5:
      matched_spec = ("Goa (Portuguese India)", "Goa (Portuguese India)", "Portuguese India")
    elif "chhotaudaipur" in nk:
      matched_spec = ("Chhota Udaipur State", "Chhota Udepur", "Bombay States")
    elif "udaipur" in nk:
      if lon > 79.0:
        matched_spec = ("Udaipur State (Chhattisgarh)", "Udaipur", "Central Provinces States")
      else:
        matched_spec = ("Mewar (Udaipur) State", "Mewar", "Rajputana Agency")
    elif "patna" in nk and lat < 23.0 and lon > 81.5:
      matched_spec = ("Patna State", "Patna", "Bihar and Orissa States")
    elif "baroda" in nk or "gaekwad" in nk:
      matched_spec = princely_named_targets["baroda"]
    else:
      matched_spec = None
      for pat, spec in princely_named_targets.items():
        if pat in nk:
          matched_spec = spec
          break

    if matched_spec and g.area > 0.03:
      disp_name, ps_key, ag_key = matched_spec
      if cy == 1941 and ag_key in ("Bihar and Orissa States", "Central Provinces States"):
        ag_key = "Eastern States Agency"
      named_geoms.setdefault(disp_name, []).append(g)
      named_meta[disp_name] = (ps_key, ag_key)
    else:
      if baloch_g.contains(rp):
        ag = "Baluchistan States"
      elif nwfp_g.contains(rp) or (lat >= 34.0 and lon < 73.5):
        ag = "NWFP Agencies" if cy == 1941 else "North-West Frontier Province (Agencies and Tribal Areas)"
      elif rajasthan_g.contains(rp):
        ag = "Rajputana Agency"
      elif gujarat_g.contains(rp):
        ag = "Western India States Agency" if lon < 72.6 else "Bombay States"
      elif mp_g.contains(rp):
        ag = "Central India Agency"
      elif punjab_g.contains(rp) or (lat >= 29.5 and lon < 79.5):
        ag = "Punjab States Agency"
      elif orissa_g.contains(rp):
        ag = "Bihar and Orissa States" if arg0_yr < 1936 else "Eastern States Agency"
      elif cg_g.contains(rp):
        ag = "Eastern States Agency" if cy == 1941 else "Central Provinces States"
      elif mh_g.contains(rp) or (lat < 21.5 and lon <= 76.0):
        ag = "Bombay States"
      elif lat < 16.0:
        ag = "Madras States Agency"
      elif lon >= 89.5 and 24.5 <= lat <= 26.2:
        ag = "Assam States"
      elif lon >= 86.0 and lat >= 23.0:
        ag = "Bengal States"
      else:
        ag = "Eastern States Agency" if cy == 1941 else "Central Provinces States"
      agency_minor.setdefault(ag, []).append(g)

  for disp_name, gs in named_geoms.items():
    ps_key, ag_key = named_meta[disp_name]
    merged_g = unary_union(gs).buffer(0)
    pop = est_princely_pop(ps_key, ag_key)
    if pop is not None:
      named_agency_sum[ag_key] = named_agency_sum.get(ag_key, 0.0) + pop
    units.append({
      "code": f"ps_{norm_key(disp_name)}_{arg0_yr}",
      "name": disp_name,
      "population": pop,
      "source": "census_of_portuguese_india" if ag_key == "Portuguese India" else src_tag,
      "source_year": cy or arg0_yr,
      "border_source": "primary_hgis",
      "is_island": False,
      "is_city_state": False,
      "historically_invariant_border": False,
      "geometry": merged_g,
    })

  for ag_name, gs in agency_minor.items():
    merged_ag = unary_union(gs).buffer(0)
    if merged_ag.area < 0.03:
      continue
    rem_pop = None
    if cy and cy >= 1872:
      if ag_name == "Madras States Agency" and cy >= 1881:
        oms_raw = raj_pops.get("Other Madras States") or 0.0
        oms = 499054.0 if cy == 1941 else float(oms_raw)
        if oms > 0:
          sub_m = sum(
            est_princely_pop(princely_named_targets[k][1], "Madras States Agency") or 0.0
            for k in ("pudukkottai", "banganapalle", "sandur")
            if princely_named_targets[k][0] in named_geoms
          )
          diff_m = oms - sub_m
          if diff_m > 0:
            rem_pop = round(diff_m)
      else:
        ag_tot = raj_pops.get(ag_name)
        if ag_tot is None and cy == 1941 and ag_name == "Bihar and Orissa States":
          ag_tot = raj_pops.get("Eastern States Agency")
        if cy == 1872 and ag_name == "Central India Agency" and ag_tot is not None:
          ag_tot = float(ag_tot) - round(2993652.0 * (7699502.0 / 9094057.0))
        if ag_tot is not None:
          diff_r = float(ag_tot) - named_agency_sum.get(ag_name, 0.0)
          if diff_r > 0:
            rem_pop = round(diff_r)
    if rem_pop is None and ag_name in ("Bengal States", "Madras States Agency"):
      continue
    units.append({
      "code": f"ps_agency_{norm_key(ag_name)}_{arg0_yr}",
      "name": f"{ag_name} (Minor States)",
      "population": rem_pop,
      "source": src_tag,
      "source_year": cy or arg0_yr,
      "border_source": "primary_hgis",
      "is_island": False,
      "is_city_state": False,
      "historically_invariant_border": False,
      "geometry": merged_ag,
    })

  # Ceylon Provinces (1870..1940)
  if arg0_yr >= 1870:
    lka_p = arg2_geoms["lka_provs"]
    lka_enum = arg3_enums["lka_prov_ts"]
    if arg0_yr == 1870:
      # Before 1873/1886/1889 province splits
      prov_map = [
        ("Western Ceylon", unary_union([lka_p["Western"], lka_p["Sabaragamuwa"]]).buffer(0), interp_series(lka_enum["Western"], 1871)),
        ("Central Ceylon", unary_union([lka_p["Central"], lka_p["Uva"]]).buffer(0), interp_series(lka_enum["Central"], 1871)),
        ("Southern Ceylon", lka_p["Southern"], interp_series(lka_enum["Southern"], 1871)),
        ("Northern Ceylon", unary_union([lka_p["Northern"], lka_p["North Central"]]).buffer(0), interp_series(lka_enum["Northern"], 1871)),
        ("Eastern Ceylon", lka_p["Eastern"], interp_series(lka_enum["Eastern"], 1871)),
        ("North Western Ceylon", lka_p["North Western"], interp_series(lka_enum["North Western"], 1871)),
      ]
    elif arg0_yr == 1880:
      prov_map = [
        ("Western Ceylon", unary_union([lka_p["Western"], lka_p["Sabaragamuwa"]]).buffer(0), interp_series(lka_enum["Western"], 1881)),
        ("Central Ceylon", unary_union([lka_p["Central"], lka_p["Uva"]]).buffer(0), interp_series(lka_enum["Central"], 1881)),
        ("Southern Ceylon", lka_p["Southern"], interp_series(lka_enum["Southern"], 1881)),
        ("Northern Ceylon", lka_p["Northern"], interp_series(lka_enum["Northern"], 1881)),
        ("Eastern Ceylon", lka_p["Eastern"], interp_series(lka_enum["Eastern"], 1881)),
        ("North Western Ceylon", lka_p["North Western"], interp_series(lka_enum["North Western"], 1881)),
        ("North Central Ceylon", lka_p["North Central"], interp_series(lka_enum["North Central"], 1881)),
      ]
    else:
      prov_map = [(f"{k} Province (Ceylon)", g, interp_series(lka_enum[k], arg0_yr)) for k, g in lka_p.items()]
    for nm, g, pop in prov_map:
      units.append({
        "code": f"lka_{norm_key(nm)}_{arg0_yr}",
        "name": nm,
        "population": round(pop) if pop else None,
        "source": "census_of_ceylon",
        "source_year": arg0_yr,
        "border_source": "primary_hgis",
        "is_island": True,
        "is_city_state": False,
        "historically_invariant_border": True,
        "geometry": g,
      })
  else:
    units.append({
      "code": f"ceylon_{arg0_yr}",
      "name": "British Ceylon",
      "population": 1697975.0 if arg0_yr == 1860 else None,
      "source": "ceylon_blue_book_1857" if arg0_yr == 1860 else "atlas_dejure_ceylon",
      "source_year": arg0_yr,
      "border_source": "primary_hgis",
      "is_island": True,
      "is_city_state": False,
      "historically_invariant_border": True,
      "geometry": unary_union(list(arg2_geoms["lka_provs"].values())).buffer(0),
    })

  # Nepal, Bhutan, Maldives
  npl_pop = interp_series(arg3_enums["npl_national"], cy or arg0_yr) if arg0_yr >= 1910 else None
  units.append({
    "code": f"nepal_{arg0_yr}",
    "name": "Kingdom of Nepal",
    "population": round(npl_pop) if npl_pop else None,
    "source": "cbs_nepal_rana_census" if npl_pop else "treaty_of_sugauli_hgis",
    "source_year": arg0_yr,
    "border_source": "primary_hgis",
    "is_island": False,
    "is_city_state": False,
    "historically_invariant_border": True,
    "geometry": arg2_geoms["npl_whole"],
  })
  btn_pop = 300000 if arg0_yr == 1940 else None
  units.append({
    "code": f"bhutan_{arg0_yr}",
    "name": "Kingdom of Bhutan",
    "population": btn_pop,
    "source": "chamber_of_princes_return_1939" if btn_pop else "sinchula_hgis",
    "source_year": arg0_yr,
    "border_source": "primary_hgis",
    "is_island": False,
    "is_city_state": False,
    "historically_invariant_border": arg0_yr >= 1870,
    "geometry": arg2_geoms["btn_whole"],
  })
  mdv_pop = interp_series(arg3_enums["mdv_ts"], arg0_yr) if arg0_yr >= 1910 else None
  units.append({
    "code": f"maldives_{arg0_yr}",
    "name": "Sultanate of the Maldives",
    "population": round(mdv_pop) if mdv_pop else None,
    "source": "census_of_maldives" if mdv_pop else "maldives_hgis",
    "source_year": arg0_yr,
    "border_source": "primary_hgis",
    "is_island": True,
    "is_city_state": False,
    "historically_invariant_border": True,
    "geometry": arg2_geoms["mdv_whole"],
  })
  return units


FOREIGN_RE = re.compile(
  r"\b(persia|seljuq|sasanian|sassanian|abbasid|umayyad|seleucid|macedon|macedonian|"
  r"timurid|mongol|qing|han|tang|song|wei|ming|liao|jin|nanzhao|ganden phodrang|tibet|"
  r"burma|ava|konbaung|toungoo|pyu|thaton|dvaravati|lanna|siam|pamir|khotan|karakhanid|"
  r"khiva|bukhara|kokand|turkic|kyrgyz|russia|mrauku|mrauk[\s-]+u|arakan|karenni|shan|"
  r"mawkmai|pangtara|mongyang|hsenwi|kengtung|mogaung|samka|mawson|khorasan|warlord|warlords|"
  r"yettishar|haripunjaya|hariphunchai|srivijaya|malacca|khmer|lavo|beikthano|tagaung|sriksetra|sri ksetra|"
  r"binnaka|maingmaw|wa states|zhangzhung|monyul|margiana|funan|suren|tarim|"
  r"ilkhanate|moghulistan|afsharid|qajar|hotak|hsipaw|mongmit|monghsu|hsawnghsup|"
  r"singaling|wuntho|tawngpeng|lawksawk|manglon|kehsi|mongkung|mongnawng|"
  r"tuyuhun|protectorate of the western regions|pagan kingdom|kingdom of dali|dali kingdom|yuan dynasty|great yuan|myinsaing|"
  r"great zhou|great meng|mong mao|tsangpa|phagmodrupa|ngari khorsum|mangyul gungthang|"
  r"kingdom of guge|purang-guge|yumtan|osung|khoshut|yarkent|guarded domains of iran|"
  r"hanthawaddy|chiang mai|tambralinga|chenla|halin|xiongnu|chaghaniyan|khuttal|saffarid|farighunid|"
  r"aceh|langkat|deli|serdang|great britain military|netherlands military)\b",
  re.I,
)


def is_foreign_polity(arg0_name):
  return bool(FOREIGN_RE.search(str(arg0_name or "")))


def build_pre1860_year(arg0_yr, arg1_atlas, arg2_geoms, arg3_dom_poly):
  """Builds -600..1850 units from atlas_dejure + atlas_defacto + deduplicated historical subdivisions."""
  dej = active_atlas_at_year(arg1_atlas["atlas_dejure"], arg0_yr)
  dfc = active_atlas_at_year(arg1_atlas["atlas_defacto"], arg0_yr)

  def is_empire_to_subdivide(arg0_nm):
    nl = arg0_nm.lower()
    if -350 <= arg0_yr <= -180 and "maurya" in nl:
      return "maurya"
    if 350 <= arg0_yr <= 550 and "gupta" in nl:
      return "gupta"
    if 1250 <= arg0_yr <= 1390 and "delhi" in nl:
      return "delhi"
    if 1580 <= arg0_yr <= 1740 and "mughal" in nl:
      return "mughal"
    if 1730 <= arg0_yr <= 1818 and "maratha" in nl and "thanjavur" not in nl:
      return "maratha"
    if 1757 <= arg0_yr <= 1857 and ("east india company" in nl or "british" in nl):
      return "eic"
    return None

  emp_geoms = {}
  emp_names = {}
  dej_units = []
  dfc_units = []

  CANONICAL_PRE1860 = {
    "mediankingdom": "Median Empire",
    "janapadaofsurasena": "Surasena",
    "kingdomofsurasena": "Surasena",
    "janapadaofasmaka": "Asmaka",
    "asmakakingdom": "Asmaka",
    "janapadaofavanti": "Avanti",
    "kingdomofavanti": "Avanti",
    "janapadaofkasi": "Kashi",
    "kingdomofkashi": "Kashi",
    "janapadaofpancala": "Panchala",
    "panchalakingdom": "Panchala",
    "janapadaofcedi": "Chedi",
    "chedikingdom": "Chedi",
    "janapadaofkuru": "Kuru",
    "kurukingdom": "Kuru",
    "janapadaofkosala": "Kosala",
    "kosalakingdom": "Kosala",
    "janapadaofvajji": "Vajji",
    "vajjiconfederacy": "Vajji",
    "janapadaofmalla": "Malla",
    "mallarepublic": "Malla",
    "janapadaofvatsa": "Vatsa",
    "vatsakingdom": "Vatsa",
    "janapadaofgandhara": "Gandhara",
    "gandharakingdom": "Gandhara",
    "janapadaofmagadha": "Magadha",
    "magadhakingdom": "Magadha",
    "janapadaofmatsya": "Matsya",
    "matsyakingdom": "Matsya",
    "janapadaofkamboja": "Kamboja",
    "kingdomofkalinga": "Kalinga",
  }

  # Layer 2 (or fallback base in 1750-1850 for Princely States aggregate): atlas_dejure
  for pol in dej:
    # Skip corrupted Kanva Dynasty ID (11690872231) lingering at/past 0 AD
    if pol["gid"] == "11690872231" and arg0_yr >= 0:
      continue
    # Skip anachronistic Mahajanapadas macro-polygon covering South India/Sri Lanka in -300/-200 & redundant blob in -600
    if pol["gid"] == "57154763621" and arg0_yr >= -345:
      continue
    if pol["gid"] == "84371438789" and arg0_yr == -600:
      continue
    nk = norm_key(pol["name"])
    if is_foreign_polity(pol["name"]):
      continue
    ek = is_empire_to_subdivide(pol["name"])
    if ek:
      emp_geoms.setdefault(ek, []).append(pol["geometry"])
      emp_names[ek] = pol["name"]
      continue
    disp_dej = "Tripura State" if (arg0_yr >= 1750 and nk == "tripurakingdom") else CANONICAL_PRE1860.get(nk, pol["name"])
    if 1820 <= arg0_yr <= 1850 and nk in ("ceylon", "colonyofceylon", "britishceylon"):
      disp_dej = "British Ceylon"
    dej_units.append({
      "code": f"dej_{pol['gid']}",
      "name": disp_dej,
      "population": None,
      "source": "atlas_dejure_hgis",
      "source_year": arg0_yr,
      "border_source": "primary_hgis",
      "is_island": any(x in nk for x in ["ceylon", "lanka", "maldiv", "andaman"]),
      "is_city_state": False,
      "historically_invariant_border": any(x in nk for x in ["ceylon", "lanka", "maldiv"]),
      "geometry": pol["geometry"],
      "cache_key": f"dej_{pol['gid']}_{id(pol['geometry'])}",
      "area": pol["area"],
    })

  # Layer 1 (strictly z=1 lowest fallback for -600..1740 per Law 1): atlas_defacto
  for pol in dfc:
    # Skip anachronistic Sultanate of Bijapur gid 1971 pre-1490 (covered by Chalukya Dynasty in atlas_dejure)
    if pol["gid"] == "1971" and arg0_yr < 1490:
      continue
    nk = norm_key(pol["name"])
    if is_foreign_polity(pol["name"]):
      continue
    ek = is_empire_to_subdivide(pol["name"])
    if ek:
      emp_geoms.setdefault(ek, []).append(pol["geometry"])
      emp_names.setdefault(ek, pol["name"])
      continue
    if 1580 <= arg0_yr <= 1720 and pol["area"] < 0.35 and not any(x in nk for x in ["ceylon", "kandy", "jaffna", "cochin", "travancore", "maldiv"]):
      continue
    if pol["area"] < 0.04:
      continue
    disp_nm = CANONICAL_PRE1860.get(nk, pol["name"])
    if arg0_yr >= 1750 and nk == "tripurakingdom":
      disp_nm = "Tripura State"
    if 1820 <= arg0_yr <= 1850 and nk in ("ceylon", "colonyofceylon", "britishceylon"):
      disp_nm = "British Ceylon"
    if "stateofindia" in nk:
      rp = pol["geometry"].representative_point()
      if rp.x < 75.5 and rp.y < 17.5:
        disp_nm = "Goa (Portuguese India)"
    dfc_units.append({
      "code": f"dfc_{pol['gid']}",
      "name": disp_nm,
      "population": None,
      "source": "atlas_defacto_hgis",
      "source_year": arg0_yr,
      "border_source": "primary_hgis",
      "is_island": any(x in nk for x in ["ceylon", "lanka", "rajarata", "mayarata", "ruhuna", "kotte", "kandy", "jaffna", "maldiv", "andaman"]),
      "is_city_state": False,
      "historically_invariant_border": any(x in nk for x in ["ceylon", "lanka", "rajarata", "mayarata", "ruhuna", "kotte", "kandy", "maldiv"]),
      "geometry": pol["geometry"],
      "cache_key": f"dfc_{pol['gid']}_{id(pol['geometry'])}",
      "area": pol["area"],
    })

  # Subdivide collected giant empires ONCE per year
  sub_units = []
  for ek, gs in emp_geoms.items():
    emp_u = unary_union(gs).buffer(0)
    subs = build_empire_subdivisions(arg0_yr, emp_u, emp_names[ek], arg2_geoms)
    if subs:
      for sname, sg, ssrc, bsrc in subs:
        sub_units.append({
          "code": f"sub_{ek}_{norm_key(sname)}_{arg0_yr}",
          "name": sname,
          "population": None,
          "source": ssrc,
          "source_year": arg0_yr,
          "border_source": bsrc,
          "is_island": False,
          "is_city_state": False,
          "historically_invariant_border": False,
          "geometry": sg,
          "area": sg.area,
        })
    else:
      sub_units.append({
        "code": f"emp_{ek}_{arg0_yr}",
        "name": emp_names[ek],
        "population": None,
        "source": "atlas_dejure_hgis",
        "source_year": arg0_yr,
        "border_source": "primary_hgis",
        "is_island": False,
        "is_city_state": False,
        "historically_invariant_border": False,
        "geometry": emp_u,
        "area": emp_u.area,
      })

  # Strict Law 1 painter order: z=1 atlas_defacto lowest fallback, z=2 atlas_dejure, z=3 empire subdivisions
  dfc_units.sort(key=lambda x: x["area"], reverse=True)
  dej_units.sort(key=lambda x: x["area"], reverse=True)
  sub_units.sort(key=lambda x: x["area"], reverse=True)
  if arg0_yr <= 1740:
    combined = dfc_units + dej_units + sub_units
  else:
    # In 1750-1850, generic 'Princely States' macro-blob stays z=1 below named Princely States; EIC/Maratha/Ceylon stay on top
    ps_generic = [u for u in dej_units if norm_key(u["name"]) == "princelystates"]
    dej_named = [u for u in dej_units if norm_key(u["name"]) != "princelystates"]
    combined = ps_generic + dfc_units + dej_named + sub_units

  # Merge duplicate unit names within the same layer cleanly; higher z-layer takes precedence & order
  by_name = {}
  ordered_names = []
  for u in combined:
    nm = u["name"]
    if nm not in by_name:
      by_name[nm] = dict(u)
      ordered_names.append(nm)
    else:
      prev = by_name[nm]
      if arg0_yr == -600 and prev["source"] == "atlas_defacto_hgis" and u["source"] == "atlas_dejure_hgis" and u.get("area", 99) < 1.0:
        prev["geometry"] = unary_union([prev["geometry"], u["geometry"]]).buffer(0)
        prev.pop("cache_key", None)
      elif prev["source"] != u["source"] and u["source"] in ("atlas_dejure_hgis", "ashokan_edicts_arthashastra_hgis", "gupta_copperplate_inscriptions_hgis", "delhi_sultanate_tarikh_firoz_shahi_hgis", "ain_i_akbari_1595_habib_atlas"):
        ordered_names.remove(nm)
        ordered_names.append(nm)
        by_name[nm] = dict(u)
      else:
        prev["geometry"] = unary_union([prev["geometry"], u["geometry"]]).buffer(0)
        prev.pop("cache_key", None)

  units = [by_name[nm] for nm in ordered_names]
  # Attach attested 1820-1850 British Presidency & Ceylon enumerations where territorial match holds
  if 1820 <= arg0_yr <= 1850:
    early_enums = {
      1820: {"madraspresidency": (13476923, "madras_board_of_revenue_1822"), "britishceylon": (851940, "ceylon_census_1824")},
      1830: {"madraspresidency": (13967395, "madras_census_1836"), "britishceylon": (889584, "ceylon_census_1827")},
      1840: {"madraspresidency": (13967395, "madras_census_1836")},
      1850: {
        "madraspresidency": (22031697, "madras_quinquennial_1851"),
        "bombaypresidency": (11109067, "eic_parliamentary_return_1851"),
        "bengalpresidency": (40852397, "eic_parliamentary_return_1853"),
        "northwesternprovinces": (30271885, "nwp_census_1853"),
      },
    }.get(arg0_yr, {})
    for u in units:
      ek_nm = norm_key(u["name"])
      if ek_nm in early_enums:
        u["population"] = float(early_enums[ek_nm][0])
        u["source"] = early_enums[ek_nm][1]
  units.append({
    "code": f"mdv_anchor_{arg0_yr}",
    "name": "Maldives" if arg0_yr < 1153 else "Sultanate of the Maldives",
    "population": None,
    "source": "maldives_chronicle_hgis",
    "source_year": arg0_yr,
    "border_source": "primary_hgis",
    "is_island": True,
    "is_city_state": False,
    "historically_invariant_border": True,
    "geometry": arg2_geoms["mdv_whole"],
    "cache_key": "mdv_whole",
  })
  return units


def build_post1947_year(arg0_yr, arg1_geoms, arg2_enums):
  """Builds 1950..2026 units across India, Pakistan, East Pakistan/Bangladesh, Sri Lanka, Nepal, Bhutan, Maldives."""
  ip = arg1_geoms["ind_parts"]
  ist = arg2_enums["india_state_ts"]
  units = []

  def get_st_pop(arg0_st_key):
    return interp_series(ist.get(arg0_st_key, {}), arg0_yr)

  # --- 1. INDIA ---
  if arg0_yr == 1950:
    # 1950 Part A, B, C, D States + French & Portuguese India enclaves separated
    s51 = arg2_enums["india_1951_states"]
    scale_all = lambda k, base_k: s51[k] * (get_st_pop(base_k) / ist[base_k][1951]) if (base_k in ist and 1951 in ist[base_k]) else s51[k]
    part_states = [
      ("Uttar Pradesh", ip["uttar_pradesh_undiv"], scale_all("Uttar Pradesh", "uttarpradesh"), False, False),
      ("Bihar", ip["bihar_undiv"], scale_all("Bihar", "bihar"), False, False),
      ("West Bengal", ip["west_bengal"], scale_all("West Bengal", "westbengal"), False, False),
      ("Orissa", ip["odisha"], scale_all("Orissa", "odisha"), False, False),
      ("Assam", ip["assam_undiv"], scale_all("Assam", "assam"), False, False),
      ("Bombay", unary_union([ip["bombay_mh"], ip["bombay_gj"], ip["bombay_ka"]]).buffer(0), scale_all("Bombay", "maharashtra"), False, False),
      ("Madhya Pradesh", unary_union([ip["cp_mp"], ip["chhattisgarh"], ip["vidarbha"]]).buffer(0), scale_all("Madhya Pradesh", "madhyapradesh"), False, False),
      ("Madras", unary_union([ip["madras_tn"], ip["andhra_coastal"], ip["malabar"], ip["madras_ka"]]).buffer(0), scale_all("Madras", "tamilnadu"), False, False),
      ("Punjab", ip["east_punjab_1951"], scale_all("Punjab", "punjab"), False, False),
      ("PEPSU", ip["pepsu"], scale_all("PEPSU", "punjab"), False, False),
      ("Hyderabad", unary_union([ip["telangana"], ip["marathwada"], ip["hyd_kalyana"]]).buffer(0), scale_all("Hyderabad", "telangana"), False, False),
      ("Mysore", ip["old_mysore"], scale_all("Mysore", "karnataka"), False, False),
      ("Travancore-Cochin", ip["travancore_cochin"], scale_all("Travancore-Cochin", "kerala"), False, False),
      ("Madhya Bharat", ip["madhya_bharat"], scale_all("Madhya Bharat", "madhyapradesh"), False, False),
      ("Vindhya Pradesh", ip["vindhya_pradesh"], scale_all("Vindhya Pradesh", "madhyapradesh"), False, False),
      ("Bhopal", ip["bhopal"], scale_all("Bhopal", "madhyapradesh"), False, False),
      ("Saurashtra", ip["saurashtra"], scale_all("Saurashtra", "gujarat"), False, False),
      ("Kutch", ip["kutch"], scale_all("Kutch", "gujarat"), False, False),
      ("Rajasthan", ip["rajasthan_1951"], scale_all("Rajasthan", "rajasthan"), False, False),
      ("Ajmer", ip["ajmer"], scale_all("Ajmer", "rajasthan"), False, False),
      ("Coorg", ip["coorg"], scale_all("Coorg", "karnataka"), False, False),
      ("Himachal Pradesh", ip["old_hp"], scale_all("Himachal Pradesh", "himachalpradesh"), False, False),
      ("Bilaspur", ip["bilaspur"], scale_all("Bilaspur", "himachalpradesh"), False, False),
      ("Delhi", ip["delhi"], get_st_pop("delhi"), False, True),
      ("Manipur", ip["manipur"], get_st_pop("manipur"), False, False),
      ("Tripura", ip["tripura"], get_st_pop("tripura"), False, False),
      ("Sikkim (Protectorate)", ip["sikkim"], get_st_pop("sikkim"), False, False),
      ("Jammu and Kashmir", ip["jk_undiv"], get_st_pop("jammukashmir"), False, False),
      ("Andaman and Nicobar Islands", ip["andaman_nicobar"], get_st_pop("andamannicobarislands"), True, False),
      ("Laccadive, Minicoy and Amindivi Islands", ip["lakshadweep"], get_st_pop("lakshadweep"), True, False),
      ("Goa (Portuguese India)", ip["goa"], get_st_pop("goa"), False, False),
      ("Daman and Diu (Portuguese India)", ip["daman_diu"], get_st_pop("damananddiu"), False, True),
      ("Dadra and Nagar Haveli", ip["dnh"], get_st_pop("dadranagarhaveli"), False, False),
      ("Pondicherry (French India)", ip["puducherry"], get_st_pop("puducherry"), False, True),
    ]
    for nm, g, pop, is_isl, is_cs in part_states:
      units.append({
        "code": f"ind50_{norm_key(nm)}",
        "name": nm,
        "population": round(pop),
        "source": "census_of_india_1951",
        "source_year": arg0_yr,
        "border_source": "primary_hgis",
        "is_island": is_isl,
        "is_city_state": is_cs,
        "historically_invariant_border": False,
        "geometry": g,
      })

  elif 1951 <= arg0_yr <= 2000:
    # Contemporaneous dissolved Indian districts (1951/1961/1971/1981/1991 lineage) + Census A-2 series
    dec = 1951 if arg0_yr <= 1960 else (1961 if arg0_yr <= 1970 else (1971 if arg0_yr <= 1980 else (1981 if arg0_yr <= 1990 else 1991)))
    sd = arg2_enums["saket_dist_ts"]
    d2011 = arg2_enums["ind_dist_2011"]
    dk_aliases = {
      "north24parganas": "northtwentyfourparganas",
      "south24parganas": "southtwentyfourparganas",
      "bauda": "baudh",
      "chamrajnagar": "chamarajanagar",
      "eastnimar": "khandwaeastnimar",
      "westnimar": "khargonewestnimar",
      "garhchiroli": "gadchiroli",
      "kansiramnagar": "kanshiramnagar",
      "lawangtlai": "lawngtlai",
      "maharajganj": "mahrajganj",
      "marigaon": "morigaon",
      "pashchimmedinipur": "paschimmedinipur",
      "saranchhapra": "saran",
      "virudunagar": "virudhunagar",
      "nagappattinam": "nagapattinam",
      "nicobar": "nicobars",
    }

    def contemp_state_label(arg0_sn, arg1_dn):
      if arg0_yr <= 1955:
        if arg0_sn == "Andhra Pradesh" and arg1_dn in {"Adilabad", "Hyderabad", "Karimnagar", "Khammam", "Mahbubnagar", "Medak", "Nalgonda", "Nizamabad", "Rangareddy", "Warangal"}:
          return "Hyderabad State"
        if arg0_sn == "Maharashtra" and arg1_dn in {"Aurangabad", "Bid", "Hingoli", "Jalna", "Latur", "Nanded", "Osmanabad", "Parbhani"}:
          return "Hyderabad State"
        if arg0_sn == "Karnataka" and arg1_dn in {"Bidar", "Gulbarga", "Raichur", "Koppal", "Yadgir"}:
          return "Hyderabad State"
        if arg0_sn == "Gujarat" and arg1_dn in {"Amreli", "Bhavnagar", "Jamnagar", "Junagadh", "Porbandar", "Rajkot", "Surendranagar"}:
          return "Saurashtra"
        if arg0_sn == "Gujarat" and arg1_dn == "Kachchh":
          return "Kutch"
        if arg0_sn in ("Gujarat", "Maharashtra"):
          return "Bombay" if arg1_dn not in {"Akola", "Amravati", "Bhandara", "Buldana", "Chandrapur", "Garhchiroli", "Gondiya", "Nagpur", "Wardha", "Washim", "Yavatmal"} else "Madhya Pradesh"
        if arg0_sn == "Rajasthan" and arg1_dn == "Ajmer":
          return "Ajmer"
        if arg0_sn == "Karnataka" and arg1_dn == "Kodagu":
          return "Coorg"
        if arg0_sn == "Karnataka" and arg1_dn not in {"Bagalkot", "Belgaum", "Bijapur", "Dharwad", "Gadag", "Haveri", "Uttara Kannada", "Bellary", "Dakshina Kannada", "Udupi"}:
          return "Mysore"
        if arg0_sn == "Kerala" and arg1_dn not in {"Kannur", "Kasaragod", "Kozhikode", "Malappuram", "Palakkad", "Wayanad"}:
          return "Travancore-Cochin"
        if arg0_sn == "Tamil Nadu" and arg1_dn == "Kanniyakumari":
          return "Travancore-Cochin"
        if arg0_sn == "Punjab" and arg1_dn in {"Barnala", "Bathinda", "Faridkot", "Fatehgarh Sahib", "Kapurthala", "Mansa", "Patiala", "Sangrur"}:
          return "PEPSU"
        if arg0_sn == "Haryana" and arg1_dn in {"Jind", "Mahendragarh"}:
          return "PEPSU"
        if arg0_sn == "Himachal Pradesh" and arg1_dn == "Bilaspur":
          return "Bilaspur" if arg0_yr < 1955 else "Himachal Pradesh"
        if arg0_sn in ("Punjab", "Haryana", "Chandigarh"):
          return "Punjab"
        if arg0_sn == "Andhra Pradesh":
          return "Madras" if arg0_yr < 1954 else "Andhra State"
        if arg0_sn in ("Kerala", "Tamil Nadu"):
          return "Madras"
      if arg0_yr < 1960 and arg0_sn in ("Maharashtra", "Gujarat"):
        return "Bombay State"
      if arg0_yr < 1966 and arg0_sn in ("Punjab", "Haryana", "Chandigarh"):
        return "Punjab"
      if arg0_yr < 1963 and arg0_sn in ("Assam", "Nagaland", "Meghalaya", "Mizoram", "Arunanchal Pradesh"):
        return "Assam"
      if arg0_yr < 1972 and arg0_sn in ("Assam", "Meghalaya", "Mizoram", "Arunanchal Pradesh"):
        return "Assam"
      if arg0_yr < 2000 and arg0_sn == "Chhattisgarh":
        return "Madhya Pradesh"
      if arg0_yr < 2000 and arg0_sn == "Uttarakhand":
        return "Uttar Pradesh"
      if arg0_yr < 2000 and arg0_sn == "Jharkhand":
        return "Bihar"
      if arg0_sn == "Karnataka" and arg0_yr < 1973:
        return "Mysore State"
      if arg0_sn == "Tamil Nadu" and arg0_yr < 1969:
        return "Madras State"
      if arg0_sn == "Sikkim" and arg0_yr < 1975:
        return "Sikkim (Protectorate)"
      if arg0_sn == "Goa" and arg0_yr < 1962:
        return "Goa (Portuguese India)"
      if arg0_sn == "Daman & Diu" and arg0_yr < 1962:
        return "Daman and Diu (Portuguese India)"
      if arg0_sn == "Puducherry":
        return "Pondicherry (French India)" if arg0_yr < 1954 else "Pondicherry"
      if arg0_sn == "Arunanchal Pradesh":
        return "Arunachal Pradesh"
      if arg0_sn == "NCT of Delhi":
        return "Delhi"
      return arg0_sn

    ind_src_yr = min(2001, max(1951, ((arg0_yr + 4) // 10) * 10 + 1))
    ind_merged = {}
    for u in arg1_geoms["ind_dist_by_decade"][dec]:
      c0 = u["components"][0]
      st_lbl = contemp_state_label(c0["state"], c0["district"])
      tot_pop = 0.0
      if u["key"] == "sikkim_sikkim":
        tot_pop = get_st_pop("sikkim") or 0.0
      elif u["key"].startswith("lakshadweep_"):
        tot_pop = get_st_pop("lakshadweep") or 0.0
      elif u["district"] == "Delhi":
        tot_pop = get_st_pop("delhi") or 0.0
      elif u["district"] == "Greater Mumbai":
        m1 = interp_series(sd.get("maharashtra|mumbai"), arg0_yr) or 0.0
        m2 = interp_series(sd.get("maharashtra|mumbaisuburban"), arg0_yr) or 0.0
        tot_pop = m1 + m2
      elif u["district"] == "Puducherry":
        tot_pop = get_st_pop("puducherry") or 0.0
      elif u["district"] == "Daman and Diu":
        tot_pop = get_st_pop("damananddiu") or 0.0
      else:
        GENERIC_CARDINALS = {"east", "west", "north", "south", "eastdistrict", "westdistrict", "northdistrict", "southdistrict", "central", "newdelhi"}
        for c in u["components"]:
          dn, sn, cc = c["district"], c["state"], c["censuscode"]
          dk = dk_aliases.get(norm_key(dn), norm_key(dn))
          sk = norm_key("Andaman & Nicobar Islands" if "Andaman" in sn else ("Dadra & Nagar Haveli" if "Dadara" in sn else ("Arunachal Pradesh" if "Arunanchal" in sn else sn)))
          ser = sd.get(f"{sk}|{dk}") or sd.get(f"{sk}|{dk}t")
          if not ser and sk != "sikkim" and dk not in GENERIC_CARDINALS:
            ser = sd.get(f"*|{dk}") or sd.get(f"*|{dk}t")
          val = interp_series(ser, arg0_yr) if ser else None
          if not val:
            rec11 = d2011.get(cc) or d2011.get(str(cc))
            st11 = ist.get(sk, {}).get(2011)
            st_cur = get_st_pop(sk)
            if rec11 and st11 and st_cur:
              val = rec11["pop"] * (st_cur / st11)
            elif rec11:
              val = rec11["pop"]
          if val:
            tot_pop += val
      disp_nm = f"{u['district']} ({st_lbl})"
      if disp_nm not in ind_merged:
        ind_merged[disp_nm] = {
          "code": f"ind{dec}_{u['key']}",
          "name": disp_nm,
          "pop": tot_pop,
          "is_island": u["is_island"],
          "is_city_state": u["is_city_state"],
          "geoms": [u["geometry"]],
          "cache_key": f"ind{dec}_{u['key']}",
        }
      else:
        ind_merged[disp_nm]["pop"] += tot_pop
        ind_merged[disp_nm]["geoms"].append(u["geometry"])
        ind_merged[disp_nm]["cache_key"] = None
    for disp_nm, rec_m in ind_merged.items():
      g_m = rec_m["geoms"][0] if len(rec_m["geoms"]) == 1 else unary_union(rec_m["geoms"]).buffer(0)
      u_dict = {
        "code": rec_m["code"],
        "name": disp_nm,
        "population": round(rec_m["pop"]) if rec_m["pop"] > 0 else None,
        "source": f"census_of_india_{ind_src_yr}",
        "source_year": arg0_yr,
        "border_source": "border_pool_reconstructed",
        "is_island": rec_m["is_island"],
        "is_city_state": rec_m["is_city_state"],
        "historically_invariant_border": False,
        "geometry": g_m,
      }
      if rec_m["cache_key"]:
        u_dict["cache_key"] = rec_m["cache_key"]
      units.append(u_dict)

  elif 2001 <= arg0_yr <= 2010:
    # 2001 Census Districts (~582 consolidated districts)
    d2001_pops = arg2_enums["ind_dist_2001"]
    for d in arg1_geoms["ind2001"]:
      sc, dc = d["state_code"], d["district_code"]
      st_nm = d["state"]
      if d["district"] == "Delhi":
        pop = get_st_pop("delhi")
      elif d["district"] == "Greater Mumbai":
        pop = d2001_pops.get("27_22", 0) + d2001_pops.get("27_23", 0)
      elif d["district"] == "Pondicherry":
        pop = get_st_pop("puducherry")
      elif d["district"] == "Daman and Diu":
        pop = get_st_pop("damananddiu")
      else:
        p01 = d2001_pops.get(f"{sc:02d}_{dc:02d}")
        st_k = norm_key(st_nm)
        if st_k == "uttaranchal":
          st_k = "uttarakhand"
        elif st_k == "orissa":
          st_k = "odisha"
        elif st_k == "dadranagarhaveli":
          st_k = "dadranagarhaveli"
        st01 = ist.get(st_k, {}).get(2001)
        st_cur = get_st_pop(st_k)
        pop = (p01 * (st_cur / st01)) if (p01 and st01 and st_cur) else p01
      disp_d01 = "Leh" if d["district"] in ("Leh (Ladakh)", "Leh (ladakh)") else d["district"]
      units.append({
        "code": f"in01_{sc:02d}_{dc:02d}",
        "name": f"{disp_d01} ({st_nm})",
        "population": round(pop) if pop else None,
        "source": "census_of_india_2001",
        "source_year": arg0_yr,
        "border_source": "primary_hgis",
        "is_island": d["is_island"],
        "is_city_state": d["is_city_state"],
        "historically_invariant_border": False,
        "geometry": d["geometry"],
        "cache_key": f"in01_{sc:02d}_{dc:02d}",
      })

  else:  # 2011..2026: 2011 Census Districts + Telangana (2014+) + J&K/Ladakh (2019+) + DNHDD (2020+)
    d2011 = arg2_enums["ind_dist_2011"]
    dproj = arg2_enums["ind_dist_proj"]
    TELANGANA_DISTS = {"Adilabad", "Hyderabad", "Karimnagar", "Khammam", "Mahbubnagar", "Medak", "Nalgonda", "Nizamabad", "Rangareddy", "Warangal"}
    LADAKH_DISTS = {"Kargil", "Leh (ladakh)"}

    for d in arg1_geoms["ind2011"]:
      cc = d["censuscode"]
      st_nm = d["state"]
      d_nm = d["district"]
      # Contemporaneous state reassignment
      if arg0_yr >= 2014 and st_nm == "Andhra Pradesh" and d_nm in TELANGANA_DISTS:
        st_nm = "Telangana"
      if arg0_yr >= 2019 and st_nm == "Jammu & Kashmir" and d_nm in LADAKH_DISTS:
        st_nm = "Ladakh"
      if arg0_yr >= 2020 and st_nm in ("Dadara & Nagar Havelli", "Daman & Diu"):
        st_nm = "Dadra & Nagar Haveli and Daman & Diu"

      if d_nm == "Delhi":
        pop = get_st_pop("delhi")
      elif d_nm == "Greater Mumbai":
        p1 = interp_series(dproj.get("maharashtra|mumbai", {2011: 3085411}), arg0_yr)
        p2 = interp_series(dproj.get("maharashtra|mumbaisuburban", {2011: 9356962}), arg0_yr)
        pop = (p1 or 0) + (p2 or 0)
      elif d_nm == "Puducherry":
        pop = get_st_pop("puducherry")
      elif d_nm == "Daman and Diu":
        pop = get_st_pop("damananddiu")
      else:
        dk = norm_key(d_nm)
        sk = norm_key(st_nm)
        dk_aliases = {
          "north24parganas": "northtwentyfourparganas",
          "south24parganas": "southtwentyfourparganas",
          "bauda": "baudh",
          "chamrajnagar": "chamarajanagar",
          "eastnimar": "khandwaeastnimar",
          "westnimar": "khargonewestnimar",
          "garhchiroli": "gadchiroli",
          "kansiramnagar": "kanshiramnagar",
          "lawangtlai": "lawngtlai",
          "maharajganj": "mahrajganj",
          "marigaon": "morigaon",
          "pashchimmedinipur": "paschimmedinipur",
          "saranchhapra": "saran",
          "virudunagar": "virudhunagar",
          "nagappattinam": "nagapattinam",
          "nicobar": "nicobars",
        }
        dk = dk_aliases.get(dk, dk)
        GENERIC_CARDINALS = {"east", "west", "north", "south", "eastdistrict", "westdistrict", "northdistrict", "southdistrict", "central", "newdelhi"}
        series = dproj.get(f"{sk}|{dk}") or dproj.get(f"{sk}|{dk}district")
        if not series and sk != "sikkim" and dk not in GENERIC_CARDINALS:
          series = dproj.get(f"*|{dk}")
        if series:
          pop = interp_series(series, arg0_yr)
        else:
          rec = d2011.get(cc) or d2011.get(str(cc))
          if rec:
            st11 = ist.get(sk, {}).get(2011)
            st_cur = get_st_pop(sk)
            pop = rec["pop"] * (st_cur / st11) if (st11 and st_cur) else rec["pop"]
          else:
            pop = None

      disp_d_nm = "Leh" if d_nm == "Leh (ladakh)" else d_nm
      units.append({
        "code": f"in11_{cc}",
        "name": f"{disp_d_nm} ({st_nm})",
        "population": round(pop) if pop else None,
        "source": "census_of_india_2011_ncp_proj",
        "source_year": arg0_yr,
        "border_source": "primary_hgis",
        "is_island": d["is_island"],
        "is_city_state": d["is_city_state"],
        "historically_invariant_border": False,
        "geometry": d["geometry"],
        "cache_key": f"in11_{cc}",
      })

  # --- 2. PAKISTAN ---
  pak1 = arg1_geoms["pak_adm1"]
  pak_ts = arg2_enums["pak_prov_ts"]
  pak_ou = arg1_geoms["pak_one_unit_divs"]
  pak_ou_ts = arg2_enums["pak_one_unit_ts"]
  pak_divs = arg1_geoms["pak_divs"]
  pak_div_ts = arg2_enums["pak_div_ts"]

  if arg0_yr <= 1954:
    # 1950-1954 Provinces + Bahawalpur State + Khairpur State + Karachi FCA + Gilgit-Baltistan (252k)
    g_bwp = pak_ou["Bahawalpur"]
    g_khp = pak_divs["Khairpur"]
    g_khi = pak_divs["Karachi"]
    g_pb = vsu.repair_polygon_geometry(pak1["Punjab"].difference(g_bwp)) or pak1["Punjab"]
    g_sd = vsu.repair_polygon_geometry(pak1["Sindh"].difference(unary_union([g_khp, g_khi]).buffer(0))) or pak1["Sindh"]
    bwp_pop = interp_series({1951: 1823000, 1961: 1911127}, arg0_yr)
    khp_pop = interp_series({1951: 319000, 1961: 472137}, arg0_yr)
    khi_pop = interp_series({1951: 1126000, 1961: 2044610}, arg0_yr)
    pb_pop = (interp_series(pak_ts["Punjab"], arg0_yr) or 0) - bwp_pop
    sd_pop = max(4000000.0, (interp_series(pak_ts["Sindh"], arg0_yr) or 0) - khp_pop - khi_pop)
    pak_list = [
      ("Punjab (Pakistan)", g_pb, pb_pop, False, "pak51_punjab"),
      ("Bahawalpur State (Pakistan)", g_bwp, bwp_pop, False, "pak51_bwp"),
      ("Sindh", g_sd, sd_pop, False, "pak51_sindh"),
      ("Khairpur State (Pakistan)", g_khp, khp_pop, False, "pak51_khairpur"),
      ("Karachi Federal Capital Area", g_khi, khi_pop, True, "pak51_karachi"),
      ("Balochistan", pak1["Balochistan"], interp_series(pak_ts["Balochistan"], arg0_yr), False, "pak51_bal"),
      ("North-West Frontier Province", pak1.get("KPK_pre2018", pak1["Khyber Pakhtunkhwa"]), interp_series(pak_ts["Khyber Pakhtunkhwa"], arg0_yr), False, "pak51_nwfp"),
      ("Federally Administered Tribal Areas", pak1["FATA"], interp_series(pak_ts["FATA"], arg0_yr), False, "pak51_fata"),
      ("Azad Kashmir", pak1["Azad Kashmir"], interp_series(pak_ts["Azad Kashmir"], arg0_yr), False, "pak51_ajk"),
      ("Northern Areas (Gilgit-Baltistan)", pak1["Gilgit-Baltistan"], interp_series(pak_ts["Gilgit-Baltistan"], arg0_yr), False, "pak51_gb"),
    ]
    for nm, g, pop, is_cs, ck in pak_list:
      units.append({
        "code": ck,
        "name": nm,
        "population": round(pop) if pop else None,
        "source": "pakistan_census_1951",
        "source_year": arg0_yr,
        "border_source": "primary_hgis",
        "is_island": False,
        "is_city_state": is_cs,
        "historically_invariant_border": False,
        "geometry": g,
        "cache_key": ck,
      })

  elif arg0_yr <= 1970:
    # 1955-1970 One Unit West Pakistan (12 Administrative Divisions) + AJK + Northern Areas
    wp_1961 = 42880378.0
    wp_cur = sum((interp_series(pak_ts[p], arg0_yr) or 0) for p in ("Punjab", "Sindh", "Khyber Pakhtunkhwa", "FATA", "Balochistan"))
    ou_sum61 = sum(pak_ou_ts[k][1961] for k in pak_ou)
    for div_nm, g in pak_ou.items():
      base61 = pak_ou_ts[div_nm][1961]
      pop = base61 * (wp_cur / ou_sum61) if ou_sum61 > 0 else base61
      units.append({
        "code": f"pakou_{norm_key(div_nm)}",
        "name": f"{div_nm} Division (West Pakistan)",
        "population": round(pop),
        "source": "pakistan_census_1961",
        "source_year": arg0_yr,
        "border_source": "primary_hgis",
        "is_island": False,
        "is_city_state": div_nm == "Karachi",
        "historically_invariant_border": False,
        "geometry": g,
        "cache_key": f"pakou_{norm_key(div_nm)}",
      })
    units.append({
      "code": "pakou_ajk",
      "name": "Azad Kashmir",
      "population": round(interp_series(pak_ts["Azad Kashmir"], arg0_yr)),
      "source": "pakistan_census_1961",
      "source_year": arg0_yr,
      "border_source": "primary_hgis",
      "is_island": False,
      "is_city_state": False,
      "historically_invariant_border": False,
      "geometry": pak1["Azad Kashmir"],
      "cache_key": "pak51_ajk",
    })
    units.append({
      "code": "pakou_gb",
      "name": "Northern Areas (Gilgit-Baltistan)",
      "population": round(interp_series(pak_ts["Gilgit-Baltistan"], arg0_yr)),
      "source": "pakistan_census_1961",
      "source_year": arg0_yr,
      "border_source": "primary_hgis",
      "is_island": False,
      "is_city_state": False,
      "historically_invariant_border": False,
      "geometry": pak1["Gilgit-Baltistan"],
      "cache_key": "pak51_gb",
    })

  elif arg0_yr < 1998:
    # 1971-1997 Pakistan Administrative Divisions + FATA + Islamabad + AJK + Gilgit-Baltistan
    div_prov_fallback = {
      "Peshawar": "Khyber Pakhtunkhwa", "Mardan": "Khyber Pakhtunkhwa", "Hazara": "Khyber Pakhtunkhwa",
      "Malakand": "Khyber Pakhtunkhwa", "Kohat": "Khyber Pakhtunkhwa", "Bannu": "Khyber Pakhtunkhwa",
      "Dera Ismail Khan": "Khyber Pakhtunkhwa", "Rawalpindi": "Punjab", "Sargodha": "Punjab",
      "Faisalabad": "Punjab", "Gujranwala": "Punjab", "Lahore": "Punjab", "Sahiwal": "Punjab",
      "Multan": "Punjab", "Dera Ghazi Khan": "Punjab", "Bahawalpur": "Punjab",
      "Khairpur": "Sindh", "Sukkur": "Sindh", "Larkana": "Sindh", "Shaheed Benazirabad": "Sindh",
      "Hyderabad": "Sindh", "Mirpur Khas": "Sindh", "Karachi": "Sindh",
      "Quetta": "Balochistan", "Zhob": "Balochistan", "Sibi": "Balochistan",
      "Nasirabad": "Balochistan", "Kalat": "Balochistan", "Makran": "Balochistan",
    }
    fata_set = {"Bajaur", "Khyber", "Kurram", "Mohmand", "North Waziristan", "Orakzai", "South Waziristan"}
    fata_g = pak1["FATA"]
    pak_div_rows = []
    for div_nm, g in pak_divs.items():
      g_clean = vsu.repair_polygon_geometry(g.difference(fata_g)) if div_nm in ("Peshawar", "Malakand", "Kohat", "Bannu", "Dera Ismail Khan") else g
      if div_nm == "Rawalpindi" and arg0_yr >= 1972 and "Islamabad Capital Territory" in pak1:
        g_clean = vsu.repair_polygon_geometry((g_clean or g).difference(pak1["Islamabad Capital Territory"]))
      if g_clean is None or g_clean.is_empty:
        continue
      dk = norm_key(div_nm)
      pnm = div_prov_fallback.get(div_nm, "Punjab")
      ser = pak_div_ts.get(dk) or arg2_enums["pak_dist_ts"].get(dk)
      if ser:
        if arg0_yr < 1981 and 1972 not in ser:
          v81 = ser.get(1981) or ser.get(1998)
          pr_cur = interp_series(pak_ts[pnm], arg0_yr)
          pr_81 = pak_ts[pnm].get(1981 if 1981 in ser else 1998)
          pop = v81 * (pr_cur / pr_81) if (v81 and pr_cur and pr_81) else interp_series(ser, arg0_yr)
        else:
          pop = interp_series(ser, arg0_yr)
      else:
        pop = (interp_series(pak_ts[pnm], arg0_yr) or 0) * 0.08
      pak_div_rows.append((div_nm, dk, pnm, g_clean, pop or 0.0))
    # Reconcile divisional totals per province against PBS provincial census totals
    prov_div_sums = {}
    for _, _, pnm, _, pval in pak_div_rows:
      prov_div_sums[pnm] = prov_div_sums.get(pnm, 0.0) + pval
    for div_nm, dk, pnm, g_clean, pval in pak_div_rows:
      p_target = interp_series(pak_ts[pnm], arg0_yr)
      p_sum = prov_div_sums.get(pnm, 0.0)
      if p_target and p_sum > 0:
        pval = pval * (p_target / p_sum)
      units.append({
        "code": f"pakd_{dk}",
        "name": f"{div_nm} Division (Pakistan)",
        "population": round(pval) if pval else None,
        "source": "pakistan_census_1972_1998",
        "source_year": arg0_yr,
        "border_source": "primary_hgis",
        "is_island": False,
        "is_city_state": div_nm == "Karachi",
        "historically_invariant_border": False,
        "geometry": g_clean,
        "cache_key": f"pakd_{dk}",
      })
    for nm, g, pop, is_cs, ck in [
      ("Federally Administered Tribal Areas", pak1["FATA"], interp_series(pak_ts["FATA"], arg0_yr), False, "pak51_fata"),
      ("Azad Kashmir", pak1["Azad Kashmir"], interp_series(pak_ts["Azad Kashmir"], arg0_yr), False, "pak51_ajk"),
      ("Northern Areas (Gilgit-Baltistan)", pak1["Gilgit-Baltistan"], interp_series(pak_ts["Gilgit-Baltistan"], arg0_yr), False, "pak51_gb"),
    ]:
      units.append({
        "code": ck,
        "name": nm,
        "population": round(pop),
        "source": "pakistan_census_1972_1998",
        "source_year": arg0_yr,
        "border_source": "primary_hgis",
        "is_island": False,
        "is_city_state": is_cs,
        "historically_invariant_border": False,
        "geometry": g,
        "cache_key": ck,
      })
    if arg0_yr >= 1972:
      units.append({
        "code": "pak_ict",
        "name": "Islamabad Capital Territory",
        "population": round(interp_series(pak_ts["Islamabad Capital Territory"], arg0_yr)),
        "source": "pakistan_census_1972_1998",
        "source_year": arg0_yr,
        "border_source": "primary_hgis",
        "is_island": False,
        "is_city_state": True,
        "historically_invariant_border": False,
        "geometry": pak1["Islamabad Capital Territory"],
        "cache_key": "pak_ict",
      })

  else:
    # 1998-2026: 126 Pakistan Districts (using 1998, 2017 & 2023 censuses)
    p2017 = arg2_enums["pak_dist_2017"]
    pak_dts = arg2_enums["pak_dist_ts"]
    prov_norm_map = {"PUNJAB": "Punjab", "SINDH": "Sindh", "KP": "Khyber Pakhtunkhwa", "BALOCHISTAN": "Balochistan", "ISLAMABAD": "Islamabad Capital Territory", "AJK": "Azad Kashmir", "GB": "Gilgit-Baltistan", "FATA": "Khyber Pakhtunkhwa"}
    for u in arg1_geoms["pak_adm2"]:
      dk = norm_key(u["name"])
      ser = pak_dts.get(dk, {})
      rec = p2017.get(dk)
      pop = None
      if ser:
        # Keep 1998-2023 provincial alignment when a district lacks 1998 or 2023 row
        if arg0_yr < 2017 and 1998 not in ser and 2017 in ser and rec:
          pnm = prov_norm_map.get(rec["province"], "Punjab")
          p17 = pak_ts[pnm].get(2017)
          pcur = interp_series(pak_ts[pnm], arg0_yr)
          pop = ser[2017] * (pcur / p17) if (p17 and pcur) else ser[2017]
        elif arg0_yr > 2017 and 2023 not in ser and 2017 in ser and rec:
          pnm = prov_norm_map.get(rec["province"], "Punjab")
          p17 = pak_ts[pnm].get(2017)
          pcur = interp_series(pak_ts[pnm], arg0_yr)
          pop = ser[2017] * (pcur / p17) if (p17 and pcur) else ser[2017]
        else:
          pop = interp_series(ser, arg0_yr)
      elif rec:
        p17 = rec["pop_2017"]
        pnm = prov_norm_map.get(rec["province"], "Punjab")
        p_17 = pak_ts[pnm][2017]
        p_cur = interp_series(pak_ts[pnm], arg0_yr)
        pop = p17 * (p_cur / p_17) if (p_17 and p_cur) else p17
      fata_agencies = {"bajaur", "khyber", "kurram", "mohmand", "northwaziristan", "orakzai", "southwaziristan"}
      if dk in fata_agencies:
        pak_lbl = "FATA, Pakistan" if arg0_yr < 2018 else "Khyber Pakhtunkhwa, Pakistan"
      else:
        pak_lbl = "Pakistan"
      units.append({
        "code": f"pak2_{dk}",
        "name": f"{u['name']} ({pak_lbl})",
        "population": round(pop) if pop else None,
        "source": "pakistan_census_1998_2023",
        "source_year": arg0_yr,
        "border_source": "primary_hgis",
        "is_island": False,
        "is_city_state": "islamabad" in dk,
        "historically_invariant_border": False,
        "geometry": u["geometry"],
        "cache_key": f"pak2_{dk}",
      })

  # --- 3. EAST BENGAL / EAST PAKISTAN (1950-1970) -> BANGLADESH (1971-2026) ---
  bdivs = arg1_geoms["bgd_divs"]
  bts = arg2_enums["bgd_div_ts"]
  bregs = arg1_geoms.get("bgd_regions", {})
  brts = arg2_enums.get("bgd_region_ts", {})
  if arg0_yr < 1984:
    pfx = "East Pakistan" if arg0_yr < 1971 else "Bangladesh"
    if bregs and brts:
      for rname, g in bregs.items():
        pop = interp_series(brts.get(rname, {}), arg0_yr)
        units.append({
          "code": f"bgdr_{norm_key(rname)}",
          "name": f"{rname} District ({pfx})",
          "population": round(pop) if pop else None,
          "source": "pakistan_census_1951_1961" if arg0_yr < 1971 else "bbs_bangladesh_census_1974_1981",
          "source_year": arg0_yr,
          "border_source": "primary_hgis",
          "is_island": False,
          "is_city_state": rname == "Dhaka",
          "historically_invariant_border": False,
          "geometry": g,
          "cache_key": f"bgdr_{norm_key(rname)}",
        })
    else:
      divs = [
        ("Dhaka Division", unary_union([bdivs["Dhaka"], bdivs["Mymensingh"]]).buffer(0), interp_series(bts["Dhaka"], arg0_yr)),
        ("Chittagong Division", unary_union([bdivs["Chittagong"], bdivs["Sylhet"]]).buffer(0), interp_series(bts["Chittagong"], arg0_yr)),
        ("Rajshahi Division", unary_union([bdivs["Rajshahi"], bdivs["Rangpur"]]).buffer(0), interp_series(bts["Rajshahi"], arg0_yr)),
        ("Khulna Division", unary_union([bdivs["Khulna"], bdivs["Barisal"]]).buffer(0), interp_series(bts["Khulna"], arg0_yr)),
      ]
      for nm, g, pop in divs:
        units.append({
          "code": f"bgd_{norm_key(nm)}_{arg0_yr}",
          "name": f"{nm} ({pfx})",
          "population": round(pop),
          "source": "pakistan_census_1951_1961" if arg0_yr < 1971 else "bbs_bangladesh_census",
          "source_year": arg0_yr,
          "border_source": "primary_hgis",
          "is_island": False,
          "is_city_state": False,
          "historically_invariant_border": False,
          "geometry": g,
          "cache_key": f"bgd4_{norm_key(nm)}",
        })
  else:
    # 64 Zilas of Bangladesh (1984-2026) with 1991/2001/2011/2022 BBS censuses & contemporaneous Division tags
    zts = arg2_enums["bgd_zila_ts"]
    BGD_ZILA_PARENT = {
      "barguna": ("Khulna", "Barisal"), "barisal": ("Khulna", "Barisal"), "bhola": ("Khulna", "Barisal"),
      "jhalokati": ("Khulna", "Barisal"), "patuakhali": ("Khulna", "Barisal"), "pirojpur": ("Khulna", "Barisal"),
      "habiganj": ("Chittagong", "Sylhet"), "maulvibazar": ("Chittagong", "Sylhet"),
      "sunamganj": ("Chittagong", "Sylhet"), "sylhet": ("Chittagong", "Sylhet"),
      "dinajpur": ("Rajshahi", "Rangpur"), "gaibandha": ("Rajshahi", "Rangpur"), "kurigram": ("Rajshahi", "Rangpur"),
      "lalmonirhat": ("Rajshahi", "Rangpur"), "nilphamari": ("Rajshahi", "Rangpur"), "panchagarh": ("Rajshahi", "Rangpur"),
      "rangpur": ("Rajshahi", "Rangpur"), "thakurgaon": ("Rajshahi", "Rangpur"),
      "jamalpur": ("Dhaka", "Mymensingh"), "mymensingh": ("Dhaka", "Mymensingh"),
      "netrakona": ("Dhaka", "Mymensingh"), "sherpur": ("Dhaka", "Mymensingh"),
    }
    for u in arg1_geoms["bgd_adm2"]:
      zk = norm_key(u["name"])
      ser = zts.get(zk)
      if ser:
        if arg0_yr < 1991:
          base_div = BGD_ZILA_PARENT.get(zk, ("Dhaka", "Dhaka"))[0]
          v91 = ser.get(1991)
          d91 = bts[base_div].get(1991)
          dcur = interp_series(bts[base_div], arg0_yr)
          pop = v91 * (dcur / d91) if (v91 and d91 and dcur) else interp_series(ser, arg0_yr)
        else:
          pop = interp_series(ser, arg0_yr)
      else:
        pop = None
      div_tag = "Bangladesh"
      if zk in BGD_ZILA_PARENT:
        orig_d, new_d = BGD_ZILA_PARENT[zk]
        if (new_d == "Barisal" and arg0_yr >= 1993) or (new_d == "Sylhet" and arg0_yr >= 1995) or (new_d == "Rangpur" and arg0_yr >= 2010) or (new_d == "Mymensingh" and arg0_yr >= 2015):
          div_tag = f"{new_d} Division, Bangladesh"
        else:
          div_tag = f"{orig_d} Division, Bangladesh"
      units.append({
        "code": f"bgdz_{zk}",
        "name": f"{u['name']} Zila ({div_tag})",
        "population": round(pop) if pop else None,
        "source": "bbs_bangladesh_census_1991_2022",
        "source_year": arg0_yr,
        "border_source": "primary_hgis",
        "is_island": False,
        "is_city_state": zk == "dhaka",
        "historically_invariant_border": False,
        "geometry": u["geometry"],
        "cache_key": f"bgdz_{zk}",
      })

  # --- 4. SRI LANKA (CEYLON) ---
  if arg0_yr < 1981:
    lka_p = arg1_geoms["lka_provs"]
    lka_e = arg2_enums["lka_prov_ts"]
    for k, g in lka_p.items():
      pop = interp_series(lka_e[k], arg0_yr)
      units.append({
        "code": f"lka_{norm_key(k)}_{arg0_yr}",
        "name": f"{k} Province (Sri Lanka)",
        "population": round(pop) if pop else None,
        "source": "dcs_sri_lanka_census",
        "source_year": arg0_yr,
        "border_source": "primary_hgis",
        "is_island": True,
        "is_city_state": False,
        "historically_invariant_border": True,
        "geometry": g,
      })
  else:
    lka_d = arg2_enums["lka_dist_ts"]
    by_n = {u["name"]: u["geometry"] for u in arg1_geoms["lka_adm2"]}
    for u in arg1_geoms["lka_adm2"]:
      nm = u["name"]
      if arg0_yr < 1984 and nm == "Kilinochchi District":
        continue
      g = u["geometry"]
      if arg0_yr < 1984 and nm == "Jaffna District" and "Kilinochchi District" in by_n:
        g = unary_union([g, by_n["Kilinochchi District"]]).buffer(0)
      dk = norm_key(nm)
      pop = interp_series(lka_d.get(dk, {}), arg0_yr)
      units.append({
        "code": f"lkad_{dk}",
        "name": f"{nm} (Sri Lanka)",
        "population": round(pop) if pop else None,
        "source": "dcs_sri_lanka_census_1981_2024",
        "source_year": arg0_yr,
        "border_source": "primary_hgis",
        "is_island": True,
        "is_city_state": False,
        "historically_invariant_border": True,
        "geometry": g,
      })

  # --- 5. NEPAL ---
  if arg0_yr < 1971:
    pop = interp_series(arg2_enums["npl_national"], arg0_yr)
    units.append({
      "code": "npl_whole",
      "name": "Kingdom of Nepal",
      "population": round(pop),
      "source": "cbs_nepal_census_1952_1971",
      "source_year": arg0_yr,
      "border_source": "primary_hgis",
      "is_island": False,
      "is_city_state": False,
      "historically_invariant_border": True,
      "geometry": arg1_geoms["npl_whole"],
      "cache_key": "npl_whole",
    })
  else:
    # 75 Districts of Nepal (1971-2026)
    ndts = arg2_enums["npl_dist_ts"]
    npl_aliases = {"tanahun": "tanahu", "tehrathum": "terhathum"}
    n_src = "cbs_nepal_census_1971_2011" if arg0_yr < 2015 else "nso_nepal_census_2011_2021"
    for u in arg1_geoms["npl_adm2"]:
      dk = norm_key(u["name"])
      ser = ndts.get(npl_aliases.get(dk, dk), {})
      pop = interp_series(ser, arg0_yr) if ser else None
      units.append({
        "code": f"npld2_{dk}",
        "name": f"{u['name']} District (Nepal)",
        "population": round(pop) if pop else None,
        "source": n_src,
        "source_year": arg0_yr,
        "border_source": "primary_hgis",
        "is_island": False,
        "is_city_state": dk == "kathmandu",
        "historically_invariant_border": True,
        "geometry": u["geometry"],
        "cache_key": f"npld2_{dk}",
      })

  # --- 6. BHUTAN ---
  if arg0_yr < 2005:
    b_pop = interp_series(arg2_enums["btn_national_ts"], arg0_yr)
    units.append({
      "code": "btn_whole",
      "name": "Kingdom of Bhutan",
      "population": round(b_pop) if b_pop else None,
      "source": "un_wpp_nsb_bhutan",
      "source_year": arg0_yr,
      "border_source": "primary_hgis",
      "is_island": False,
      "is_city_state": False,
      "historically_invariant_border": True,
      "geometry": arg1_geoms["btn_whole"],
      "cache_key": "btn_whole",
    })
  else:
    bdict = arg2_enums["btn_dzong_2005_2017"]
    for u in arg1_geoms["btn_adm1"]:
      bk = norm_key(u["name"])
      pair = bdict.get(bk)
      pop = interp_series({2005: pair[0], 2017: pair[1]}, arg0_yr) if pair else None
      units.append({
        "code": f"btnd_{bk}",
        "name": f"{u['name']} Dzongkhag (Bhutan)",
        "population": round(pop) if pop else None,
        "source": "nsb_bhutan_census_2005_2017",
        "source_year": arg0_yr,
        "border_source": "primary_hgis",
        "is_island": False,
        "is_city_state": False,
        "historically_invariant_border": True,
        "geometry": u["geometry"],
        "cache_key": f"btnd_{bk}",
      })

  # --- 7. MALDIVES ---
  mdv_pop = interp_series(arg2_enums["mdv_ts"], arg0_yr)
  units.append({
    "code": "mdv_whole",
    "name": "Maldives",
    "population": round(mdv_pop),
    "source": "nbs_maldives_census",
    "source_year": arg0_yr,
    "border_source": "primary_hgis",
    "is_island": True,
    "is_city_state": False,
    "historically_invariant_border": True,
    "geometry": arg1_geoms["mdv_whole"],
    "cache_key": "mdv_whole",
  })

  return units


def render_contact_sheet(arg0_years, arg1_out_png, arg2_title):
  """Renders a 3x2 or 4x2 multi-year QA contact sheet from rasterised ID grids."""
  cols = 3
  rows = math.ceil(len(arg0_years) / cols)
  fig, axes = plt.subplots(rows, cols, figsize=(15, 4.4 * rows), dpi=130)
  axes_flat = np.atleast_1d(axes).ravel()

  for idx, yr in enumerate(arg0_years):
    ax = axes_flat[idx]
    png_p = RASTER_DIR / f"subadmin_id_{yr}.png"
    meta_p = RASTER_DIR / f"subadmin_meta_{yr}.json"
    if not png_p.exists():
      ax.axis("off")
      continue
    rgba = np.array(Image.open(png_p).convert("RGBA"))
    fg = rgba[:, :, 3] > 0
    id_grid = (rgba[:, :, 0].astype(np.int32) << 16) | (rgba[:, :, 1].astype(np.int32) << 8) | rgba[:, :, 2].astype(np.int32)
    id_grid[~fg] = 0
    ys, xs = np.where(id_grid > 0)
    r0, r1 = max(0, int(ys.min()) - 8), min(GRID_H, int(ys.max()) + 9)
    c0, c1 = max(0, int(xs.min()) - 8), min(GRID_W, int(xs.max()) + 9)
    crop = id_grid[r0:r1, c0:c1]
    palette = np.array([[0.94, 0.94, 0.93]] + [plt.cm.tab20(i % 20)[:3] for i in range(max(20, int(crop.max()) + 1))])
    mapped = np.where(crop > 0, (crop % (len(palette) - 1)) + 1, 0)
    ax.imshow(palette[mapped], interpolation="nearest")
    meta = json.load(open(meta_p, "r", encoding="utf-8"))
    tot_pop = sum(float(u["population"]) for u in meta["units"] if u.get("population"))
    pop_str = f" | pop={tot_pop/1e6:,.1f}M" if tot_pop > 0 else " | unenumerated"
    ax.set_title(f"{yr} ({meta['unit_count']} units{pop_str})", fontsize=9)
    ax.axis("off")

  for j in range(len(arg0_years), len(axes_flat)):
    axes_flat[j].axis("off")

  fig.suptitle(arg2_title, fontsize=11, fontweight="bold")
  plt.tight_layout()
  fig.savefig(arg1_out_png, bbox_inches="tight")
  plt.close(fig)


def normalize_int_keys(arg0_obj):
  if isinstance(arg0_obj, dict):
    out = {}
    for k, v in arg0_obj.items():
      nk = int(k) if isinstance(k, str) and re.fullmatch(r"-?\d+", k) else k
      out[nk] = normalize_int_keys(v)
    return out
  if isinstance(arg0_obj, list):
    return [normalize_int_keys(x) for x in arg0_obj]
  return arg0_obj


def main():
  print("[1] Loading caches & domain land mask...", flush=True)
  atlas = pickle.load(open(PARSED_DIR / "atlas_sa_cache.pkl", "rb"))
  geoms = pickle.load(open(PARSED_DIR / "modern_geoms.pkl", "rb"))
  enums = normalize_int_keys(json.load(open(ENUM_DIR / "indus_enumerations.json", "r", encoding="utf-8")))

  dm_raw = np.asarray(Image.open(DOMAIN_MASK_PNG).convert("RGBA"), dtype=np.uint8)
  land_mask = (dm_raw[:, :, 3] > 0) & (dm_raw[:, :, :3].sum(axis=2) > 0)
  # Heal tiny enclosed inland pinholes (<= 25 px) inside INDUS domain mask
  hole_lbl, hole_n = ndimage.label(~land_mask)
  border_ids = set(np.unique(hole_lbl[0, :])) | set(np.unique(hole_lbl[-1, :])) | set(np.unique(hole_lbl[:, 0])) | set(np.unique(hole_lbl[:, -1]))
  hole_counts = np.bincount(hole_lbl.ravel())
  for hid in range(1, hole_n + 1):
    if hid not in border_ids and hole_counts[hid] <= 25:
      land_mask[hole_lbl == hid] = True
  domain_poly = box(60.5, -1.0, 98.0, 37.5)

  # Build disconnected land-fill components so mainland never bleeds across ocean onto islands
  ys, xs = np.where(land_mask)
  lats = 90.0 - (ys + 0.5) * 180.0 / GRID_H
  lons = -180.0 + (xs + 0.5) * 360.0 / GRID_W
  lka_comp = np.zeros_like(land_mask)
  and_comp = np.zeros_like(land_mask)
  mdv_comp = np.zeros_like(land_mask)
  for r, c, la, lo in zip(ys, xs, lats, lons):
    if 5.5 <= la <= 10.0 and 79.4 <= lo <= 82.0:
      lka_comp[r, c] = True
    elif 6.5 <= la <= 14.2 and 92.0 <= lo <= 94.5:
      and_comp[r, c] = True
    elif la < 7.5 and 71.0 <= lo <= 75.0:
      mdv_comp[r, c] = True
  main_comp = land_mask & (~lka_comp) & (~and_comp) & (~mdv_comp)
  fill_components = [main_comp, lka_comp, and_comp, mdv_comp]

  hyde_years = vsu.get_canonical_hyde_years()
  print(f"[2] Canonical HYDE years count: {len(hyde_years)} ({hyde_years[0]}..{hyde_years[-1]})", flush=True)

  # Skip pre-state epochs -10000..-700
  skipped_rows = []
  for yr in hyde_years:
    if yr <= -700:
      if yr <= -3400:
        rsn = "Pre-state Palaeolithic, Mesolithic, and Neolithic South Asian communities lacked territorial sub-administrative divisions or cadastres."
      elif yr <= -1300:
        rsn = "Indus Valley Civilisation and Chalcolithic horizon lacked surviving contemporaneous territorial sub-administrative cadastres or enumerations."
      else:
        rsn = "Early and Middle Vedic tribal janapada phase prior to attested Sixteen Mahajanapada territorial divisions."
      skipped_rows.append({"year": yr, "reason": rsn, "attested_earliest_year": -600})
  vsu.write_skipped_years_json(str(SCRIPT_DIR), "INDUS", skipped_rows)
  print(f"[3] Logged {len(skipped_rows)} skipped pre-state years.", flush=True)

  RASTER_DIR.mkdir(parents=True, exist_ok=True)
  QA_DIR.mkdir(parents=True, exist_ok=True)

  attested_years = [y for y in hyde_years if y >= -600]
  for yr in attested_years:
    png_path = str(RASTER_DIR / f"subadmin_id_{yr}.png")
    meta_path = str(RASTER_DIR / f"subadmin_meta_{yr}.json")
    if yr <= 1850:
      units = build_pre1860_year(yr, atlas, geoms, domain_poly)
      fill_comps = fill_components
    elif yr <= 1940:
      units = build_british_raj_year(yr, atlas, geoms, enums, domain_poly)
      fill_comps = fill_components
    else:
      units = build_post1947_year(yr, geoms, enums)
      fill_comps = fill_components

    # Assign unique integer IDs 1..N
    for i, u in enumerate(units):
      u["id"] = i + 1

    id_grid = rasterise_units_cached(units, land_mask, fill_comps)
    sources = sorted(set(u["source"] for u in units))
    vsu.write_subadmin_raster_and_meta(id_grid, units, png_path, meta_path, "INDUS", yr, sources)
    if yr <= 1950 or yr % 10 == 0 or yr in (1955, 1956, 1960, 1966, 1971, 1972, 1975, 1984, 1987, 1998, 2014, 2019, 2026):
      print(f"  [{yr:5d}] units_rendered={len(np.unique(id_grid)) - 1:3d} sources={sources[:3]}", flush=True)

  print("[4] Rendering dual-panel QA visual crops & contact sheets...", flush=True)
  qa_years = [
    -600, -300, 0, 100, 400, 500, 1000, 1300, 1500, 1600, 1700, 1750, 1800, 1820, 1850,
    1870, 1880, 1890, 1900, 1910, 1920, 1930, 1940, 1950, 1951, 1955, 1956, 1960, 1966,
    1971, 1972, 1975, 1984, 1987, 1990, 1998, 2000, 2001, 2011, 2014, 2019, 2020, 2026,
  ]
  for yr in qa_years:
    png_p = str(RASTER_DIR / f"subadmin_id_{yr}.png")
    meta_p = str(RASTER_DIR / f"subadmin_meta_{yr}.json")
    out_p = str(QA_DIR / f"qa_indus_{yr}.png")
    vsu.render_subadmin_qa_visual("INDUS", yr, png_p, meta_p, out_p)

  render_contact_sheet([-600, -300, 400, 1000, 1300, 1600], str(QA_DIR / "contact_sheet_ancient_to_mughal.png"), "INDUS Subadmin HGIS: Classical, Medieval & Mughal Subahs (-600..1600)")
  render_contact_sheet([1700, 1750, 1800, 1880, 1910, 1940], str(QA_DIR / "contact_sheet_late_mughal_to_raj.png"), "INDUS Subadmin HGIS: Maratha, EIC & British Raj Provinces/States (1700..1940)")
  render_contact_sheet([1951, 1956, 1960, 1966, 1971, 1987], str(QA_DIR / "contact_sheet_post_independence.png"), "INDUS Subadmin HGIS: Partition & States Reorganisation (1951..1987)")
  render_contact_sheet([2000, 2001, 2011, 2014, 2019, 2026], str(QA_DIR / "contact_sheet_modern_districts.png"), "INDUS Subadmin HGIS: Modern Districts & Reorganisations (2000..2026)")
  print("[5] Done!", flush=True)


if __name__ == "__main__":
  main()
