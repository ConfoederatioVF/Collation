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
from shapely.geometry import box, shape
from shapely.ops import unary_union

SCRIPT_DIR = pathlib.Path(__file__).resolve().parent
INDUS_DIR = SCRIPT_DIR.parents[1]
REGIONAL_DIR = INDUS_DIR.parent
SVEA_ROOT = REGIONAL_DIR.parent.parent.parent
sys.path.insert(0, str(REGIONAL_DIR / "_shared"))
sys.path.insert(0, str(SCRIPT_DIR))

import indus_pre1947_subadmin as ipre
import viscount_subadmin_utils as vsu

GEOREF_DIR = SCRIPT_DIR / "georef"
OHM_GEOJSON = SCRIPT_DIR / "ohm_cache" / "ohm_indus_polygons.geojson"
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
    if (pts[0][0] - y) > 15:
      return None
    if len(pts) == 1:
      return pts[0][1]
    y0, p0 = pts[0]
    y1, p1 = pts[1]
    rate = max(-0.015, min(arg2_max_cagr, math.log(p1 / p0) / max(1, y1 - y0)))
    return p0 * math.exp(rate * (y - y0))
  if y > pts[-1][0]:
    if (y - pts[-1][0]) > 15:
      return None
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


def snap_coastal_border_2px(arg0_id_grid, arg1_land_mask, arg2_components):
  """Heals <= 2 px coastline rasterisation mismatch cleanly via bounded 4-neighbour dilation inside each island component."""
  id_grid = arg0_id_grid
  for comp in arg2_components:
    for _step in range(2):
      need = comp & arg1_land_mask & (id_grid == 0)
      if not np.any(need):
        break
      fg = comp & (id_grid > 0)
      if not np.any(fg):
        break
      ring = need & ndimage.binary_dilation(fg, iterations=1)
      if not np.any(ring):
        break
      ys, xs = np.where(ring)
      updates = []
      for py, px in zip(ys, xs):
        nbrs = {}
        for dy, dx in ((-1, 0), (1, 0), (0, -1), (0, 1)):
          ny, nx = py + dy, px + dx
          if 0 <= ny < GRID_H and 0 <= nx < GRID_W:
            nid = int(id_grid[ny, nx])
            if nid > 0 and comp[ny, nx]:
              nbrs[nid] = nbrs.get(nid, 0) + 1
        if nbrs:
          updates.append((py, px, max(nbrs, key=nbrs.get)))
      for py, px, best_id in updates:
        id_grid[py, px] = best_id
  return id_grid


def detect_large_interior_void(arg0_id_grid, arg1_land_mask, arg2_min_void_px=81):
  """Returns max enclosed unassigned land void size (px) > 0, to flag legitimate unadministered interiors."""
  fg = arg0_id_grid > 0
  if not np.any(fg):
    return 0
  filled = ndimage.binary_fill_holes(fg)
  enclosed = filled & (~fg) & arg1_land_mask
  if not np.any(enclosed):
    return 0
  lbl, n_comp = ndimage.label(enclosed)
  if n_comp == 0:
    return 0
  counts = np.bincount(lbl.ravel())
  max_c = int(counts[1:].max()) if len(counts) > 1 else 0
  return max_c if max_c >= int(arg2_min_void_px) else 0


def rasterise_units_cached(arg0_units, arg1_land_mask, arg2_fill_components=None, arg3_snap_coast=False):
  """Fast vectorised rasterisation with strict tier precedence, interior hole healing, and zero synthetic border fill."""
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

  # Strictly bounded 2-px coastline snap (only for full-coverage modern/Raj vectors)
  if arg3_snap_coast and arg2_fill_components is not None:
    id_grid = snap_coastal_border_2px(id_grid, arg1_land_mask, arg2_fill_components)

  # Heal enclosed <= 80 px interior land pinholes cleanly without filling unadministered frontiers
  id_grid = vsu.fill_interior_land_holes(id_grid, arg1_land_mask, arg2_max_hole_px=80)

  # Repair 1-row interior horizontal scanline gaps
  gap_rows = (id_grid[1:-1, :] == 0) & (id_grid[:-2, :] > 0) & (id_grid[2:, :] > 0) & (id_grid[:-2, :] == id_grid[2:, :])
  if np.any(gap_rows):
    ys, xs = np.where(gap_rows)
    for ry, rx in zip(ys, xs):
      if arg1_land_mask[ry + 1, rx]:
        id_grid[ry + 1, rx] = id_grid[ry, rx]

  # Absorb unattested detached inland exclaves cleanly (pass 1)
  id_grid = vsu.absorb_inland_exclaves(id_grid, uid_to_unit, arg2_max_exclave_px=35, arg3_land_ratio=0.70)

  # Absorb tiny non-island/non-city-state slivers (< 4 px) into highest-contact valid neighbour
  for _pass in range(2):
    unique_ids, counts = np.unique(id_grid, return_counts=True)
    changed = False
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
        changed = True
      else:
        id_grid[id_grid == uid] = 0
        changed = True
    if not changed:
      break

  # Absorb any residual detached inland exclave specks created by sliver snapping (pass 2)
  id_grid = vsu.absorb_inland_exclaves(id_grid, uid_to_unit, arg2_max_exclave_px=35, arg3_land_ratio=0.70)

  return id_grid


def load_traced_plates():
  """Loads all 14 audited Tier 2 SVG & Tier 3 Harbinger GeoJSON plates from `georef/traced_*.geojson`."""
  plates = {}
  for gj_p in sorted(GEOREF_DIR.glob("traced_*.geojson")):
    pid = gj_p.stem[len("traced_"):]
    gj = json.loads(gj_p.read_text(encoding="utf-8"))
    feats = []
    for f in gj.get("features", []):
      g = vsu.repair_polygon_geometry(shape(f["geometry"])) if f.get("geometry") else None
      if g is None or g.is_empty:
        continue
      pr = dict(f.get("properties") or {})
      feats.append({
        "name": vsu.sanitize_latin_name(pr.get("name") or f"Unit_{pr.get('id', 0)}"),
        "geometry": g,
        "area": g.area,
        "props": pr,
      })
    plates[pid] = feats
  return plates


def load_ohm_polygons():
  """Loads Tier 1 OpenHistoricalMap South Asia historical administrative polygons keyed by (name, start, end)."""
  if not OHM_GEOJSON.exists():
    return []
  gj = json.loads(OHM_GEOJSON.read_text(encoding="utf-8"))
  out = []
  for f in gj.get("features", []):
    pr = f.get("properties") or {}
    nm = vsu.sanitize_latin_name(pr.get("name") or "")
    if not nm:
      continue
    sd_raw = str(pr.get("start_date") or "")[:4]
    ed_raw = str(pr.get("end_date") or "9999")[:4]
    try:
      sd = int(sd_raw)
    except ValueError:
      sd = -9999
    try:
      ed = int(ed_raw)
    except ValueError:
      ed = 9999
    g = vsu.repair_polygon_geometry(shape(f["geometry"])) if f.get("geometry") else None
    if g is None or g.is_empty:
      continue
    out.append({
      "name": nm,
      "norm": norm_key(nm),
      "start": sd,
      "end": ed,
      "admin_level": str(pr.get("admin_level") or ""),
      "geometry": g,
      "area": g.area,
    })
  return out


def find_ohm_geom(arg0_ohm_list, arg1_name_exact, arg2_yr):
  """Returns unioned OHM polygon matching exact name active at `arg2_yr`, or None."""
  tgt = norm_key(arg1_name_exact)
  matches = [x["geometry"] for x in arg0_ohm_list if x["norm"] == tgt and x["start"] <= arg2_yr <= x["end"]]
  if not matches:
    return None
  return vsu.repair_polygon_geometry(unary_union(matches))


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
    _ajk_p = interp_series(pak_ts["Azad Kashmir"], arg0_yr)
    units.append({
      "code": "pakou_ajk",
      "name": "Azad Kashmir",
      "population": round(_ajk_p) if _ajk_p is not None else None,
      "source": "pakistan_census_1961",
      "source_year": arg0_yr,
      "border_source": "primary_hgis",
      "is_island": False,
      "is_city_state": False,
      "historically_invariant_border": False,
      "geometry": pak1["Azad Kashmir"],
      "cache_key": "pak51_ajk",
    })
    _gb_p = interp_series(pak_ts["Gilgit-Baltistan"], arg0_yr)
    units.append({
      "code": "pakou_gb",
      "name": "Northern Areas (Gilgit-Baltistan)",
      "population": round(_gb_p) if _gb_p is not None else None,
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
      _ict_p = interp_series(pak_ts["Islamabad Capital Territory"], arg0_yr)
      units.append({
        "code": "pak_ict",
        "name": "Islamabad Capital Territory",
        "population": round(_ict_p) if _ict_p is not None else None,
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
  if arg0_yr < 1981:
    pop = interp_series(arg2_enums["npl_national"], arg0_yr)
    units.append({
      "code": "npl_whole",
      "name": "Kingdom of Nepal",
      "population": round(pop) if pop is not None else None,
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
    # 75 Districts of Nepal (1981-2026)
    ndts = arg2_enums["npl_dist_ts"]
    npl_aliases = {"tanahun": "tanahu", "tehrathum": "terhathum"}
    n_src = "cbs_nepal_census_1981_2011" if arg0_yr < 2015 else "nso_nepal_census_2011_2021"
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

  plt.rcdefaults()
  fig.suptitle(arg2_title, fontsize=11, fontweight="bold")
  plt.tight_layout(rect=[0, 0, 1, 0.94])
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
  print("[1] Loading caches, 14 audited plates, OHM vectors & domain land mask...", flush=True)
  atlas = pickle.load(open(PARSED_DIR / "atlas_sa_cache.pkl", "rb"))
  geoms = pickle.load(open(PARSED_DIR / "modern_geoms.pkl", "rb"))
  enums = normalize_int_keys(json.load(open(ENUM_DIR / "indus_enumerations.json", "r", encoding="utf-8")))
  plates = load_traced_plates()
  ohm_polys = load_ohm_polygons()
  print(f"    Loaded {len(plates)} audited plates and {len(ohm_polys)} OHM vectors.", flush=True)

  dm_raw = np.asarray(Image.open(DOMAIN_MASK_PNG).convert("RGBA"), dtype=np.uint8)
  land_mask = (dm_raw[:, :, 3] > 0) & (dm_raw[:, :, :3].sum(axis=2) > 0)
  hole_lbl, hole_n = ndimage.label(~land_mask)
  border_ids = set(np.unique(hole_lbl[0, :])) | set(np.unique(hole_lbl[-1, :])) | set(np.unique(hole_lbl[:, 0])) | set(np.unique(hole_lbl[:, -1]))
  hole_counts = np.bincount(hole_lbl.ravel())
  for hid in range(1, hole_n + 1):
    if hid not in border_ids and hole_counts[hid] <= 25:
      land_mask[hole_lbl == hid] = True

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
  max_yr_filter = None
  if len(sys.argv) >= 3 and sys.argv[1] == "--max-year":
    max_yr_filter = int(sys.argv[2])
  else:
    for old_qa in QA_DIR.glob("*.png"):
      old_qa.unlink()

  run_years = [y for y in attested_years if (max_yr_filter is None or y <= max_yr_filter)]
  for yr in run_years:
    png_path = str(RASTER_DIR / f"subadmin_id_{yr}.png")
    meta_path = str(RASTER_DIR / f"subadmin_meta_{yr}.json")
    if yr <= 1860:
      active_dfc = active_atlas_at_year(atlas["atlas_defacto"], yr)
      units = ipre.build_pre1870_year(yr, active_dfc, plates, ohm_polys, geoms, vsu, str(SVEA_ROOT))
      snap_coast = yr >= 1830
    elif yr <= 1940:
      units = ipre.build_british_raj_year(yr, plates, ohm_polys, geoms, enums, interp_series, vsu)
      snap_coast = True
    else:
      units = build_post1947_year(yr, geoms, enums)
      snap_coast = True

    for i, u in enumerate(units):
      u["id"] = i + 1

    id_grid = rasterise_units_cached(units, land_mask, fill_components, arg3_snap_coast=snap_coast)
    large_void = detect_large_interior_void(id_grid, land_mask, arg2_min_void_px=81)
    extra_meta = None
    if large_void > 0:
      extra_meta = {
        "has_unadministered_interior": True,
        "unadministered_interior_note": (
          f"Year {yr} leaves unadministered Himalayan, Gondwana/central forest, Thar desert, or western frontier tracts as uid=0 rather than synthesising ahistorical boundaries."
        ),
      }
    sources = sorted(set(u["source"] for u in units))
    vsu.write_subadmin_raster_and_meta(id_grid, units, png_path, meta_path, "INDUS", yr, sources, arg7_extra=extra_meta)
    if yr <= 1950 or yr % 10 == 0 or yr in (1955, 1956, 1960, 1966, 1971, 1972, 1975, 1984, 1987, 1998, 2014, 2019, 2026):
      vtag = f" [void={large_void}px]" if large_void > 0 else ""
      print(f"  [{yr:5d}] units_rendered={len(np.unique(id_grid)) - 1:3d} sources={sources[:3]}{vtag}", flush=True)

  print("[4] Rendering QA visual PNGs for EVERY attested century (<=1700), EVERY decade (1710..1950) & key post-1950 years...", flush=True)
  qa_years = sorted(set(
    list(range(-600, 1701, 100))
    + list(range(1710, 1951, 10))
    + [1951, 1955, 1956, 1960, 1966, 1971, 1972, 1975, 1984, 1987, 1990, 1998, 2000, 2001, 2011, 2014, 2019, 2020, 2026]
  ))
  for yr in qa_years:
    if max_yr_filter is not None and yr > max_yr_filter:
      continue
    png_p = str(RASTER_DIR / f"subadmin_id_{yr}.png")
    meta_p = str(RASTER_DIR / f"subadmin_meta_{yr}.json")
    out_p = str(QA_DIR / f"qa_indus_{yr}.png")
    vsu.render_subadmin_qa_visual("INDUS", yr, png_p, meta_p, out_p)

  render_contact_sheet([-600, -300, 400, 800, 1100, 1300], str(QA_DIR / "contact_sheet_ancient_to_delhi.png"), "INDUS Subadmin HGIS: Classical & Medieval Realms (-600..1300)")
  render_contact_sheet([1500, 1600, 1700, 1750, 1800, 1850], str(QA_DIR / "contact_sheet_mughal_to_eic.png"), "INDUS Subadmin HGIS: Sultanates, Mughal Subahs, Maratha & EIC (1500..1850)")
  render_contact_sheet([1870, 1890, 1910, 1920, 1930, 1940], str(QA_DIR / "contact_sheet_british_raj.png"), "INDUS Subadmin HGIS: British Raj Provinces & Princely States (1870..1940)")
  render_contact_sheet([1951, 1956, 1960, 1971, 2001, 2026], str(QA_DIR / "contact_sheet_post_independence.png"), "INDUS Subadmin HGIS: Partition, Reorganisation & Modern Districts (1951..2026)")
  print("[5] Done!", flush=True)


if __name__ == "__main__":
  main()
