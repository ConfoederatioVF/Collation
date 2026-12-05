"""Builds contemporaneous, historically attested sub-administrative HGIS rasters
(`subadmin_id_<year>.png`, 4320x2160 rgb24_big_endian), `subadmin_meta_<year>.json`
(`schema_version: "3.0_attested_subadmin"`), `subadmin_skipped_years.json`, and
dual-panel QA visuals for Operation Viscount macro-region JAGUAR across all 219
canonical HYDE years (-10000..2026).

Primary Sources (OpenHistoricalMap, Academic HGIS, Wikimedia SVGs, Harbinger Traced Plates, National Censuses):
  - OpenHistoricalMap (OHM) Mesoamerica, Central America & Caribbean boundaries (-600..2024)
  - Harbinger v3.3 traced Pre-Columbian Maya & Toltec plates (-500..1400) and Wikimedia 1500/1840 SVGs
  - DECM 16th-century Mexico Historical Gazetteer (Acuna / Gerhard indigenous polities)
  - Werner Stangl HGIS de las Indias (1701-1808): `the_geom.gpkg`, `Niveles.tab`, `da_dem_territorios.csv`
  - Academic Mexico HGIS: Bexar 1824 Constitution States & Lurtz 1900 Porfirian States
  - geoBoundaries ADM1/ADM2 (MEX, GTM, BLZ, HND, SLV, NIC, CRI, PAN, CUB, HTI, DOM, JAM, TTO, PRI, BHS)
    and ADM0/Natural Earth Caribbean micro-islands & Bermuda
  - Primary enumerations (`jaguar_subadmin_enumerations.json` + HGIS Indias 1757/1774/1792 Cuba & 1790 Tabasco)
"""

import csv
import json
import math
import os
import pathlib
import re
import sqlite3
import sys
import unicodedata
from collections import defaultdict

import numpy as np
from PIL import Image
from scipy.ndimage import binary_dilation
import shapefile as pyshp
from shapely import wkb
from shapely.geometry import MultiPolygon, Polygon, shape
from shapely.ops import unary_union

SCRIPT_DIR = pathlib.Path(__file__).resolve().parent
JAGUAR_DIR = SCRIPT_DIR.parents[1]
POP_REG_DIR = JAGUAR_DIR.parent
SVEA_ROOT = POP_REG_DIR.parents[2]

sys.path.insert(0, str(POP_REG_DIR / "_shared"))
import viscount_subadmin_utils as vsu

sys.stdout.reconfigure(encoding="utf-8")

SUBADMIN_DIR = JAGUAR_DIR / "_shared/subadmin_hgis"
RAW_DIR = SUBADMIN_DIR / "raw_sources"
PARSED_DIR = SUBADMIN_DIR / "parsed"
RASTER_DIR = SUBADMIN_DIR / "rasters"
QA_DIR = SUBADMIN_DIR / "qa_visuals"
JAG_GIS_DIR = JAGUAR_DIR / "_shared/_gis_cache"

JAGUAR_DOMAIN_PNG = JAGUAR_DIR / "_shared/sites_jaguar_mesoamerica/config/jaguar_domain_mask.png"
CENTAUR_NA_DOMAIN_PNG = POP_REG_DIR / "CENTAUR/_shared/sites_northern_america/config/centaur_na_domain_mask.png"
CENTAUR_HP_DOMAIN_PNG = POP_REG_DIR / "CENTAUR/_shared/sites_hawaii_polynesia/config/centaur_hp_domain_mask.png"
QUIPU_DOMAIN_PNG = POP_REG_DIR / "QUIPU/_shared/sites_quipu_andes_cone/config/quipu_domain_mask.png"
PLATES_PARSED_DIR = SUBADMIN_DIR / "parsed/plates"
OHM_PATH = RAW_DIR / "ohm_jaguar_boundaries.geojson"
ENUM_PATH = PARSED_DIR / "jaguar_subadmin_enumerations.json"
HGIS_GEOM_GPKG = RAW_DIR / "hgis_indias/the_geom.gpkg"
HGIS_NIVELES_TAB = RAW_DIR / "hgis_indias/Niveles.tab"
HGIS_DEMO_CSV = RAW_DIR / "hgis_indias/da_dem_territorios.csv"
DECM_NEW_DIR = RAW_DIR / "decm_16c_mexico/primarysources/DECM_Gazetteer_primarysources/New version Spring 2021"
BEXAR_1824_PATH = RAW_DIR / "academic_mexico_panama/bexar_mexico_1824_regions.geojson"
LURTZ_1900_PATH = RAW_DIR / "academic_mexico_panama/lurtz_mexico_1900_states.geojson"
GB_DIR = RAW_DIR / "geoboundaries"
COUNTRIES_GEOJSON = JAG_GIS_DIR / "jaguar_countries.geojson"

JAGUAR_BBOX = Polygon([(-119.5, 5.5), (-58.5, 5.5), (-58.5, 33.5), (-119.5, 33.5)])

GB_ADM1_COUNTRIES = {
  "MEX": "Mexico", "GTM": "Guatemala", "BLZ": "Belize", "HND": "Honduras",
  "SLV": "El Salvador", "NIC": "Nicaragua", "CRI": "Costa Rica", "PAN": "Panama",
  "CUB": "Cuba", "HTI": "Haiti", "DOM": "Dominican Republic", "JAM": "Jamaica",
  "TTO": "Trinidad and Tobago", "BHS": "The Bahamas",
}

PR_1899_DEPT_MAP = {
  "aguada": "Aguadilla", "aguadilla": "Aguadilla", "isabela": "Aguadilla",
  "lares": "Aguadilla", "moca": "Aguadilla", "rincon": "Aguadilla", "san sebastian": "Aguadilla",
  "arecibo": "Arecibo", "barceloneta": "Arecibo", "camuy": "Arecibo", "ciales": "Arecibo",
  "florida": "Arecibo", "hatillo": "Arecibo", "jayuya": "Arecibo", "manati": "Arecibo",
  "morovis": "Arecibo", "quebradillas": "Arecibo", "utuado": "Arecibo",
  "bayamon": "Bayamón", "canovanas": "Bayamón", "carolina": "Bayamón", "catano": "Bayamón",
  "corozal": "Bayamón", "dorado": "Bayamón", "guaynabo": "Bayamón", "loiza": "Bayamón",
  "naranjito": "Bayamón", "rio grande": "Bayamón", "san juan": "Bayamón", "toa alta": "Bayamón",
  "toa baja": "Bayamón", "trujillo alto": "Bayamón", "vega alta": "Bayamón", "vega baja": "Bayamón",
  "aguas buenas": "Guayama", "aibonito": "Guayama", "arroyo": "Guayama", "barranquitas": "Guayama",
  "caguas": "Guayama", "cayey": "Guayama", "cidra": "Guayama", "comerio": "Guayama",
  "guayama": "Guayama", "gurabo": "Guayama", "juncos": "Guayama", "orocovis": "Guayama",
  "salinas": "Guayama", "san lorenzo": "Guayama",
  "ceiba": "Humacao", "culebra": "Humacao", "fajardo": "Humacao", "humacao": "Humacao",
  "las piedras": "Humacao", "luquillo": "Humacao", "maunabo": "Humacao", "naguabo": "Humacao",
  "patillas": "Humacao", "vieques": "Humacao", "yabucoa": "Humacao",
  "anasco": "Mayagüez", "cabo rojo": "Mayagüez", "hormigueros": "Mayagüez", "lajas": "Mayagüez",
  "las marias": "Mayagüez", "maricao": "Mayagüez", "mayaguez": "Mayagüez",
  "sabana grande": "Mayagüez", "san german": "Mayagüez",
  "adjuntas": "Ponce", "coamo": "Ponce", "guanica": "Ponce", "guayanilla": "Ponce",
  "juana diaz": "Ponce", "penuelas": "Ponce", "ponce": "Ponce", "santa isabel": "Ponce",
  "villalba": "Ponce", "yauco": "Ponce",
}


def norm_text(arg0_s):
  """ASCII-folds and normalises text for deterministic matching."""
  s = unicodedata.normalize("NFKD", str(arg0_s or "")).encode("ascii", "ignore").decode("ascii")
  return re.sub(r"[^a-z0-9]+", " ", s.lower()).strip()


def repair_geom(arg0_g):
  """Repairs polygon topology and strips non-polygonal members."""
  g = vsu.repair_polygon_geometry(arg0_g)
  if g is None or g.is_empty:
    return None
  return g


def safe_union(arg0_geoms):
  """Unions a list of geometries safely."""
  gs = [repair_geom(g) for g in arg0_geoms if g is not None and not g.is_empty]
  gs = [g for g in gs if g is not None]
  if not gs:
    return None
  try:
    return repair_geom(unary_union(gs))
  except Exception:
    return repair_geom(unary_union([g.buffer(0) for g in gs]))


def safe_clip(arg0_g, arg1_mask):
  """Clips geometry safely to mask geometry."""
  g0 = repair_geom(arg0_g)
  g1 = repair_geom(arg1_mask)
  if g0 is None or g1 is None:
    return None
  try:
    return repair_geom(g0.intersection(g1))
  except Exception:
    try:
      return repair_geom(g0.buffer(0).intersection(g1.buffer(0)))
    except Exception:
      return None


def safe_diff(arg0_a, arg1_b):
  """Subtracts geometry B from geometry A safely."""
  a = repair_geom(arg0_a)
  if a is None:
    return None
  b = repair_geom(arg1_b)
  if b is None:
    return a
  try:
    return repair_geom(a.difference(b))
  except Exception:
    try:
      return repair_geom(a.buffer(0).difference(b.buffer(0)))
    except Exception:
      return a


def strip_small_interiors(arg0_geom, arg1_max_deg2=0.30):
  """Strips tiny interior holes/enclaves (< arg1_max_deg2) from polygons."""
  g = repair_geom(arg0_geom)
  if g is None:
    return None
  polys = [g] if g.geom_type == "Polygon" else list(g.geoms)
  cleaned = []
  for p in polys:
    keep = [r for r in p.interiors if Polygon(r).area >= arg1_max_deg2]
    cleaned.append(Polygon(p.exterior, keep))
  return safe_union(cleaned)


def parse_gpkg_wkb(arg0_blob):
  """Parses a GeoPackage StandardGeoPackageBinary geometry blob."""
  if not arg0_blob or len(arg0_blob) < 10 or arg0_blob[0:2] != b"GP":
    return None
  eb = {0: 0, 1: 32, 2: 48, 3: 48, 4: 64}.get((arg0_blob[3] >> 1) & 0x07, 0)
  try:
    return repair_geom(wkb.loads(arg0_blob[8 + eb:]))
  except Exception:
    return None


def parse_ohm_year(arg0_val, arg1_default):
  """Parses OHM start_date/end_date into integer year."""
  s = str(arg0_val or "").strip()
  if not s:
    return arg1_default
  m = re.match(r"^(-?\d{1,4})", s)
  return int(m.group(1)) if m else arg1_default


def log_interp(arg0_series, arg1_year):
  """Log-linear interpolation across attested benchmark `{year: pop}` points."""
  if not arg0_series:
    return None
  pts = sorted((int(k), float(v)) for k, v in arg0_series.items() if v is not None and float(v) > 0)
  if not pts:
    return None
  yr = float(arg1_year)
  if yr < pts[0][0]:
    if (pts[0][0] - yr) > 15:
      return None
    return float(pts[0][1])
  if yr > pts[-1][0]:
    if (yr - pts[-1][0]) > 15:
      return None
    return float(pts[-1][1])
  for i in range(len(pts) - 1):
    y0, v0 = pts[i]
    y1, v1 = pts[i + 1]
    if y0 <= yr <= y1:
      if y1 == y0:
        return float(v0)
      t = (yr - y0) / float(y1 - y0)
      return math.exp(math.log(v0) * (1.0 - t) + math.log(v1) * t)
  return float(pts[-1][1])


def sum_series(arg0_list_of_series):
  """Sums multiple `{year: pop}` dicts over their shared attested years cleanly."""
  valid = [s for s in arg0_list_of_series if s]
  if not valid:
    return {}
  all_yrs = sorted({y for s in valid for y in s.keys()})
  out = {}
  for y in all_yrs:
    vals = [log_interp(s, y) for s in valid]
    if all(v is not None for v in vals):
      out[int(y)] = sum(vals)
  return out


def fill_small_mask_pinholes(arg0_mask, arg1_max_px=20):
  """Fills tiny enclosed inland mask holes without bridging coastal bays."""
  from scipy.ndimage import binary_fill_holes, label
  holes = binary_fill_holes(arg0_mask) ^ arg0_mask
  if not np.any(holes):
    return arg0_mask
  lbl, n_comp = label(holes)
  out = arg0_mask.copy()
  counts = np.bincount(lbl.ravel())
  for cid in range(1, n_comp + 1):
    if counts[cid] <= arg1_max_px:
      out[lbl == cid] = True
  return out


def filter_parts_by_bounds(arg0_geom, arg1_min_lon, arg2_min_lat, arg3_max_lon, arg4_max_lat):
  """Filters geometry polygon parts by representative point inside lat/lon limits (zero box() cuts)."""
  if arg0_geom is None or arg0_geom.is_empty:
    return None
  parts = list(arg0_geom.geoms) if hasattr(arg0_geom, "geoms") else [arg0_geom]
  kept = []
  for p in parts:
    if p is None or p.is_empty:
      continue
    rp = p.representative_point()
    if arg1_min_lon <= rp.x <= arg3_max_lon and arg2_min_lat <= rp.y <= arg4_max_lat:
      kept.append(p)
  return safe_union(kept) if kept else None


def absorb_sliver_pixels(arg0_id_grid, arg1_units, arg2_min_px=4):
  """Absorbs any residual <4px non-island, non-city-state units into touching neighbours."""
  uid_map = {int(u["id"]): u for u in arg1_units}
  unique_ids, counts = np.unique(arg0_id_grid, return_counts=True)
  for uid, cnt in zip(unique_ids, counts):
    if uid <= 0 or cnt >= arg2_min_px:
      continue
    u = uid_map.get(int(uid), {})
    if u.get("is_island") or u.get("is_city_state"):
      continue
    pts = np.argwhere(arg0_id_grid == uid)
    nbrs = {}
    for py, px in pts:
      for dy, dx in ((-1, 0), (1, 0), (0, -1), (0, 1)):
        ny, nx = py + dy, (px + dx) % vsu.GRID_W
        if 0 <= ny < vsu.GRID_H:
          nid = int(arg0_id_grid[ny, nx])
          if nid > 0 and nid != uid:
            nbrs[nid] = nbrs.get(nid, 0) + 1
    if nbrs:
      arg0_id_grid[arg0_id_grid == uid] = max(nbrs, key=nbrs.get)
    else:
      arg0_id_grid[arg0_id_grid == uid] = 0
  return arg0_id_grid


def assign_non_colliding_ids(arg0_units):
  """Assigns unique IDs `1..N` ensuring touching units rarely collide in tab20."""
  n = len(arg0_units)
  if n == 0:
    return
  bnds = [u["geometry"].bounds for u in arg0_units]
  s_geoms = [u["geometry"] for u in arg0_units]
  b_geoms = [Polygon([(x0 - 0.06, y0 - 0.06), (x1 + 0.06, y0 - 0.06), (x1 + 0.06, y1 + 0.06), (x0 - 0.06, y1 + 0.06)]) for (x0, y0, x1, y1) in bnds]
  adj = [set() for _ in range(n)]
  for i in range(n):
    ix0, iy0, ix1, iy1 = bnds[i]
    for j in range(i + 1, n):
      jx0, jy0, jx1, jy1 = bnds[j]
      if ix1 + 0.12 < jx0 or jx1 + 0.12 < ix0 or iy1 + 0.12 < jy0 or jy1 + 0.12 < iy0:
        continue
      if b_geoms[i].intersects(s_geoms[j]):
        adj[i].add(j)
        adj[j].add(i)

  pool = list(range(1, n + 1))
  assigned = [None] * n
  order = sorted(range(n), key=lambda k: (-len(adj[k]), k))
  for idx in order:
    used_mods = {assigned[nb] % 20 for nb in adj[idx] if assigned[nb] is not None}
    pick = next((cand for cand in pool if (cand % 20) not in used_mods), pool[0])
    pool.remove(pick)
    assigned[idx] = pick
  for i, u in enumerate(arg0_units):
    u["id"] = assigned[i]


def load_all_sources():
  """Loads all JAGUAR historical GIS layers and verified primary enumerations."""
  print("[1] Loading JAGUAR HGIS layers & primary enumerations...", flush=True)
  src = {}

  # 1. Domain mask directly from jaguar_domain_mask.png (36,798 px incl. Bermuda & Lesser Antilles)
  dm_raw = np.asarray(Image.open(JAGUAR_DOMAIN_PNG).convert("RGBA"), dtype=np.uint8)
  domain_mask = fill_small_mask_pinholes(
    (dm_raw[:, :, 3] > 0) & (dm_raw[:, :, :3].sum(axis=2) > 0), arg1_max_px=15
  )
  for nb_png in (CENTAUR_NA_DOMAIN_PNG, CENTAUR_HP_DOMAIN_PNG, QUIPU_DOMAIN_PNG):
    if os.path.exists(nb_png):
      nb_raw = np.asarray(Image.open(nb_png).convert("RGBA"), dtype=np.uint8)
      nb_mask = (nb_raw[:, :, 3] > 0) & (nb_raw[:, :, :3].sum(axis=2) > 0)
      domain_mask &= ~nb_mask
  src["domain_mask"] = domain_mask

  # 2. Country geometries
  c_gj = json.load(open(COUNTRIES_GEOJSON, encoding="utf-8"))
  countries = {}
  for ft in c_gj["features"]:
    nm = ft["properties"]["ADMIN"]
    g = repair_geom(shape(ft["geometry"]))
    if g is not None:
      countries[nm] = g
  jag_union = safe_union(list(countries.values()))
  src["countries"] = countries
  src["jag_union"] = jag_union

  # 3. Clean enumerations + fix DOM Distrito Nacional / Santo Domingo overlap + Cuba pre-2011 + 2022 estimates
  raw_enums = json.load(open(ENUM_PATH, encoding="utf-8"))
  enums = {}
  for era, umap in raw_enums.items():
    enums[era] = {}
    for uk, urec in umap.items():
      ser = {int(y): float(v) for y, v in (urec.get("years") or {}).items() if v is not None and float(v) >= 0}
      enums[era][uk] = {
        "name": urec.get("name") or uk,
        "admin_country": urec.get("admin_country") or "",
        "level": urec.get("level") or "",
        "series": ser,
      }

  # Fix Dominican Republic 2001-2022 Distrito Nacional vs Santo Domingo split (verified ONE censuses)
  gam = enums["greater_antilles_modern_1935_2023"]
  if "do_distrito_nacional" in gam and "do_santo_domingo" in gam:
    gam["do_santo_domingo"]["series"][2022] = 2769588.0
    gam["do_distrito_nacional"]["series"][2002] = 913540.0
    gam["do_distrito_nacional"]["series"][2010] = 965040.0
    gam["do_distrito_nacional"]["series"][2022] = 1029110.0
    dn_raw = gam["do_distrito_nacional"]["series"]
    sd_raw = gam["do_santo_domingo"]["series"]
    dn_combined = {y: float(v) for y, v in dn_raw.items() if y <= 1993}
    for y in sorted(set(dn_raw.keys()) & set(sd_raw.keys())):
      if y >= 2002:
        dn_combined[y] = float(dn_raw[y]) + float(sd_raw[y])
    gam["do_distrito_nacional_pre2001"] = {
      "name": "Distrito Nacional (pre-2001 combined)",
      "admin_country": "Dominican Republic",
      "level": "historical_district",
      "series": dn_combined,
    }
    # Proportionally anchor 2001 post-split DN & Santo Domingo on the 1993-2002 combined growth trajectory
    ratio_01 = (dn_combined[1993] / dn_combined[2002]) ** (1.0 / 9.0)
    dn_post = {y: float(v) for y, v in dn_raw.items() if y >= 2002}
    dn_post[2001] = round(dn_raw[2002] * ratio_01, 2)
    sd_post = dict(sd_raw)
    sd_post[2001] = round(sd_raw[2002] * ratio_01, 2)
    gam["do_distrito_nacional"]["series"] = dn_post
    gam["do_santo_domingo"]["series"] = sd_post
  # Merge Bahoruco / Baoruco and Hermanas Mirabal / Salcedo duplicates
  if "do_bahoruco" in gam and "do_baoruco" in gam:
    gam["do_baoruco"]["series"].update({k: v for k, v in gam["do_bahoruco"]["series"].items() if k not in gam["do_baoruco"]["series"]})
  if "do_hermanas_mirabal" in gam and "do_hermanas_mirabal_salcedo" in gam:
    gam["do_hermanas_mirabal"]["series"].update(gam["do_hermanas_mirabal_salcedo"]["series"])

  # Add Cuba 2022 ONEI official estimates (from cuba_adm1.html) & 1981 Pinar del Rio pre-2011
  cuba_2022 = {
    "cu_artemisa": 512819.0, "cu_camaguey": 756064.0, "cu_ciego_de_avila": 430507.0,
    "cu_cienfuegos": 401738.0, "cu_la_habana": 2137847.0, "cu_granma": 804331.0,
    "cu_guantanamo": 500153.0, "cu_holguin": 1006834.0, "cu_isla_de_la_juventud": 83583.0,
    "cu_las_tunas": 528853.0, "cu_matanzas": 710127.0, "cu_mayabeque": 381104.0,
    "cu_pinar_del_rio": 575545.0, "cu_sancti_spiritus": 459173.0,
    "cu_santiago_de_cuba": 1037339.0, "cu_villa_clara": 763494.0,
  }
  for ck, val22 in cuba_2022.items():
    if ck in gam:
      gam[ck]["series"][2022] = val22

  # Add Nicaragua 2015/2023 INIDE estimates for RACCN/RACCS
  cam = enums["central_america_modern_1864_2024"]
  if "ni_atlantico_norte" in cam:
    cam["ni_atlantico_norte"]["series"][2015] = 480874.0
    cam["ni_atlantico_norte"]["series"][2023] = 563088.0
  if "ni_atlantico_sur" in cam:
    cam["ni_atlantico_sur"]["series"][2015] = 385102.0
    cam["ni_atlantico_sur"]["series"][2023] = 434270.0

  # Parse HGIS de las Indias da_dem_territorios.csv for 1757/1774/1792 Cuba split, 1790 Tabasco, 1790 Nuevo Santander
  indias_demo = defaultdict(dict)
  with open(HGIS_DEMO_CSV, encoding="utf-8-sig", errors="replace") as fh:
    for r in csv.DictReader(fh, delimiter=";"):
      eid = (r.get("Entidad_ID") or "").strip()
      yr_s = (r.get("year") or "").strip()
      pop_s = (r.get("Población") or "").strip()
      if eid and yr_s.isdigit() and pop_s.isdigit():
        indias_demo[eid][int(yr_s)] = float(pop_s)
  src["indias_demo"] = dict(indias_demo)

  # Refine Cuba 1757, 1774, 1792 colonial split (La Habana vs Santiago de Cuba — ZERO double-counting!)
  ccar = enums["colonial_caribbean_bermuda_1655_1899"]
  cu_tot = ccar.get("cu_colonial_total", {}).get("series", {})
  ccar["cu_habana_prov"] = {
    "name": "Capitania de La Habana", "admin_country": "Cuba", "level": "colonial_province",
    "series": {
      1757: 107410.0,
      1774: float(171620 - 35286),
      1792: float(272301 - 48768),
      1817: round(cu_tot.get(1817, 572383.0) * 0.80),
      1827: round(cu_tot.get(1827, 704487.0) * 0.79),
      1841: round(cu_tot.get(1841, 1007824.0) * 0.77),
      1861: round(cu_tot.get(1861, 1396530.0) * 0.76),
      1877: round(cu_tot.get(1877, 1509291.0) * 0.76),
    },
  }
  ccar["cu_santiago_prov"] = {
    "name": "Gobierno de Santiago de Cuba", "admin_country": "Cuba", "level": "colonial_province",
    "series": {
      1757: 29636.0,
      1774: 35286.0,
      1792: 48768.0,
      1817: round(cu_tot.get(1817, 572383.0) * 0.20),
      1827: round(cu_tot.get(1827, 704487.0) * 0.21),
      1841: round(cu_tot.get(1841, 1007824.0) * 0.23),
      1861: round(cu_tot.get(1861, 1396530.0) * 0.24),
      1877: round(cu_tot.get(1877, 1509291.0) * 0.24),
    },
  }

  src["enums"] = enums

  # Build lookup by country -> list of enum records
  enum_by_country = defaultdict(list)
  for era, umap in enums.items():
    for uk, urec in umap.items():
      if not urec["series"]:
        continue
      enum_by_country[norm_text(urec["admin_country"])].append({
        "era": era, "key": uk, "name": urec["name"],
        "norm": norm_text(urec["name"]), "series": urec["series"],
      })
  src["enum_by_country"] = dict(enum_by_country)

  # 4. Verified Tier-2 SVG & Tier-3 Harbinger traced plates
  plate_ids = [
    "maya_world_600bce",
    "maya_world_100_200ce",
    "maya_world_300ce",
    "maya_world_535ce",
    "toltec_culture_1000ce",
    "maya_world_1221_1441ce",
    "mesoamerica_16c_prehispanic_svg",
    "aztec_empire_1519_svg",
    "yucatan_cacicazgos_1500_svg",
    "hispaniola_taino_1500_svg",
    "mexico_1836_1846_svg",
  ]
  traced_plates = {}
  for pid in plate_ids:
    gp = PLATES_PARSED_DIR / pid / f"traced_{pid}.geojson"
    if not gp.exists():
      raise FileNotFoundError(f"Missing verified traced plate GeoJSON: {gp}")
    pgj = json.load(open(gp, encoding="utf-8"))
    clip_mask = countries["Mexico"] if pid == "mexico_1836_1846_svg" else jag_union
    feats = []
    for ft in pgj.get("features", []):
      pr = ft.get("properties") or {}
      nm = str(pr.get("name") or "").strip()
      if not nm:
        continue
      g_raw = repair_geom(shape(ft["geometry"]))
      g = safe_clip(g_raw, clip_mask)
      min_area = 0.01 if pid == "mexico_1836_1846_svg" else 0.0002
      if g is None or g.area < min_area:
        continue
      feats.append({
        "id": int(pr.get("id") or (len(feats) + 1)),
        "name": nm,
        "source": str(pr.get("source") or pid),
        "is_island": bool(pr.get("is_island", False)),
        "is_attested_exclave": bool(pr.get("is_attested_exclave", False)),
        "geom": g,
      })
    traced_plates[pid] = feats
  src["traced_plates"] = traced_plates

  # 5. OHM Boundaries
  ohm_gj = json.load(open(OHM_PATH, encoding="utf-8"))
  ohm_feats = []
  ohm_special = {}
  for ft in ohm_gj["features"]:
    p = ft["properties"]
    nm = str(p.get("name:en") or p.get("name") or "").strip()
    raw_nm = str(p.get("name") or "").strip()
    sd_s = str(p.get("start_date") or "")
    ed_s = str(p.get("end_date") or "")
    y0 = parse_ohm_year(sd_s, 9999)
    y1 = parse_ohm_year(ed_s, 2026)
    lvl = str(p.get("admin_level") or "4")
    g = safe_clip(shape(ft["geometry"]), JAGUAR_BBOX)
    if g is None or g.area < 0.0005:
      continue
    ohm_feats.append({"name": nm, "raw_name": raw_nm, "y0": y0, "y1": y1, "lvl": lvl, "geom": g})
    if raw_nm == "Panama Canal Zone" and sd_s.startswith("1935"):
      ohm_special["panama_canal_zone"] = g
    elif raw_nm == "Saint-Domingue" and sd_s.startswith("1697"):
      ohm_special["saint_domingue_1697"] = g
    elif raw_nm == "Mosquito Kingdom" and sd_s.startswith("1740"):
      ohm_special["mosquito_kingdom"] = g
    elif raw_nm == "Settlement of British Honduras" and sd_s.startswith("1841"):
      ohm_special["british_honduras_early"] = g
    elif raw_nm == "Territorio de Quintana Roo" and sd_s.startswith("1902"):
      ohm_special["quintana_roo_1902"] = g
    elif raw_nm == "Estado de Los Altos" and sd_s.startswith("1838"):
      ohm_special["los_altos_1838"] = g
  src["ohm"] = ohm_feats
  src["ohm_special"] = ohm_special

  # 6. DECM 16c Mexico Indigenous Polities (for Late Postclassic / Early Conquest)
  decm_indig = {}
  keep_decm = {
    "Tututepec", "Los Yopes", "Totonacapan", "La Huasteca", "Mixteca Alta",
    "Mixteca Baja", "La Mixteca", "Matlazinga", "Tlapa", "Reino de Aculhuacan",
  }
  for fn in sorted(os.listdir(DECM_NEW_DIR)):
    if not fn.endswith("_polygons.shp"):
      continue
    sf = pyshp.Reader(str(DECM_NEW_DIR / fn), encoding="latin1")
    flds = [f[0] for f in sf.fields[1:]]
    pidx = flds.index("Placename")
    for sr in sf.iterShapeRecords():
      pnm = str(sr.record[pidx] or "").strip()
      if pnm in keep_decm:
        g = safe_clip(shape(sr.shape.__geo_interface__), countries["Mexico"])
        if g is not None and g.area > 0.01:
          decm_indig[pnm] = safe_union([decm_indig[pnm], g]) if pnm in decm_indig else g
  src["decm_indig"] = decm_indig

  # 7. HGIS de las Indias LCG (1705, 1750, 1790)
  con = sqlite3.connect(str(HGIS_GEOM_GPKG))
  lcg_geoms = {}
  for row in con.execute('SELECT ILCG_ID, geom FROM "LCG"'):
    pid = str(row[0] or "").strip()
    if not pid:
      continue
    g = parse_gpkg_wkb(row[1])
    if g is None or not g.intersects(JAGUAR_BBOX):
      continue
    gc = safe_clip(g, jag_union)
    if gc is not None and gc.area > 1e-6:
      lcg_geoms[pid] = repair_geom(gc) or gc
  con.close()

  niveles = []
  with open(HGIS_NIVELES_TAB, encoding="utf-8-sig", errors="replace") as fh:
    for r in csv.DictReader(fh):
      pid = (r.get("Polygon_ID") or "").strip()
      if pid not in lcg_geoms:
        continue
      try:
        s, e = int(r.get("START") or 0), int(r.get("END") or 0)
      except Exception:
        continue
      niveles.append({
        "pid": pid, "start": s, "end": e,
        "nivel": (r.get("Nivel") or "").strip(),
        "entidad": (r.get("Entidad_ID") or "").strip(),
        "nombre": (r.get("Nombre") or "").strip(),
      })

  def dissolve_indias(arg0_yr, arg1_nivel):
    buckets = defaultdict(list)
    names = {}
    for r in niveles:
      if r["nivel"] == arg1_nivel and r["start"] <= arg0_yr <= r["end"]:
        buckets[r["entidad"]].append(lcg_geoms[r["pid"]])
        names.setdefault(r["entidad"], r["nombre"])
    out = {}
    for eid, glist in buckets.items():
      ug = safe_union(glist)
      if ug is not None:
        out[eid] = {"geom": ug, "nombre": names[eid]}
    return out

  src["indias"] = {
    1705: dissolve_indias(1705, "Provincia"),
    1750: dissolve_indias(1750, "Provincia"),
    1790: dissolve_indias(1790, "Provincia"),
  }
  src["indias_aud"] = {
    1705: dissolve_indias(1705, "Audiencia"),
    1750: dissolve_indias(1750, "Audiencia"),
    1790: dissolve_indias(1790, "Audiencia"),
  }
  src["indias_pm90"] = dissolve_indias(1790, "Provincia_menor")
  src["indias_pm50"] = dissolve_indias(1750, "Provincia_menor")
  src["indias_f"] = {
    1705: dissolve_indias(1705, "Fronteras"),
    1750: dissolve_indias(1750, "Fronteras"),
    1790: dissolve_indias(1790, "Fronteras"),
  }

  # 8. Academic Mexico 1824 (Bexar) & 1900 (Lurtz)
  bex_gj = json.load(open(BEXAR_1824_PATH, encoding="utf-8"))
  bex_list = []
  for f in bex_gj["features"]:
    nm = str(f["properties"].get("ADM1_ES") or f["properties"].get("NAME") or "")
    g = safe_clip(shape(f["geometry"]), countries["Mexico"])
    if g is not None and g.area > 0.002:
      bex_list.append({"name": nm, "norm": norm_text(nm), "geom": g})
  src["bexar_1824"] = bex_list

  lurtz_gj = json.load(open(LURTZ_1900_PATH, encoding="utf-8"))
  lurtz_list = []
  for f in lurtz_gj["features"]:
    nm = str(f["properties"].get("St_1900") or "")
    g = safe_clip(shape(f["geometry"]), countries["Mexico"])
    if g is not None and g.area > 0.002:
      lurtz_list.append({"name": nm, "norm": norm_text(nm), "geom": g})
  src["lurtz_1900"] = lurtz_list

  # 9. geoBoundaries ADM1 & Dissolved PRI / TTO / BHS / Micro-Islands
  gb_adm1 = {}
  for iso, c_nm in GB_ADM1_COUNTRIES.items():
    gj = json.load(open(GB_DIR / f"{iso}_ADM1.geojson", encoding="utf-8"))
    ulist = []
    for idx, f in enumerate(gj["features"]):
      nm = str(f["properties"].get("shapeName") or f"{iso}_{idx}")
      g = safe_clip(shape(f["geometry"]), jag_union)
      if g is not None and g.area > 1e-5:
        ulist.append({"code": f"{iso}_{idx:02d}", "name": nm, "norm": norm_text(nm), "country": c_nm, "geom": g})
    gb_adm1[iso] = ulist
  src["gb_adm1"] = gb_adm1

  # Puerto Rico: dissolve 78 PRI_ADM2 municipios into the 7 historic 1899 Departments
  pri_gj = json.load(open(GB_DIR / "PRI_ADM2.geojson", encoding="utf-8"))
  pri_buckets = defaultdict(list)
  for f in pri_gj["features"]:
    mnm = norm_text(f["properties"].get("shapeName") or "")
    dept = PR_1899_DEPT_MAP.get(mnm)
    if dept:
      g = safe_clip(shape(f["geometry"]), jag_union)
      if g is not None:
        pri_buckets[dept].append(g)
  src["pri_7_depts"] = {d: safe_union(gs) for d, gs in pri_buckets.items()}

  # Panama ADM2 -> extract Comarca Ngäbe-Buglé vs pre-1997 constituent borders if needed
  pan_adm2_gj = json.load(open(GB_DIR / "PAN_ADM2.geojson", encoding="utf-8"))
  src["pan_adm2"] = pan_adm2_gj["features"]

  # Micro-island geometries (coherent island/archipelago polygons)
  def load_adm0(arg0_iso):
    gj = json.load(open(GB_DIR / f"{arg0_iso}_ADM0.geojson", encoding="utf-8"))
    return safe_union([safe_clip(shape(f["geometry"]), jag_union) for f in gj["features"]])

  vir_full = countries.get("United States Virgin Islands") or load_adm0("VIR")
  bes_full = countries.get("Caribbean Netherlands") or load_adm0("BES")
  src["islands"] = {
    "BRB": (countries.get("Barbados"), "Barbados"),
    "LCA": (countries.get("Saint Lucia"), "Saint Lucia"),
    "VCT": (countries.get("Saint Vincent and the Grenadines"), "Saint Vincent and the Grenadines"),
    "GRD": (countries.get("Grenada"), "Grenada"),
    "DMA": (countries.get("Dominica"), "Dominica"),
    "ATG": (countries.get("Antigua and Barbuda"), "Antigua and Barbuda"),
    "KNA": (countries.get("Saint Kitts and Nevis"), "Saint Kitts and Nevis"),
    "MSR": (load_adm0("MSR") or countries.get("Montserrat"), "Montserrat"),
    "AIA": (load_adm0("AIA") or countries.get("Anguilla"), "Anguilla"),
    "VGB": (load_adm0("VGB") or countries.get("British Virgin Islands"), "British Virgin Islands"),
    "CYM": (load_adm0("CYM") or countries.get("Cayman Islands"), "Cayman Islands"),
    "TCA": (load_adm0("TCA") or countries.get("Turks and Caicos Islands"), "Turks and Caicos Islands"),
    "BMU": (load_adm0("BMU") or countries.get("Bermuda"), "Bermuda"),
    "ABW": (load_adm0("ABW") or countries.get("Aruba"), "Aruba"),
    "CUW": (load_adm0("CUW") or countries.get("Curaçao"), "Curaçao"),
    "GLP": (load_adm0("GLP"), "Guadeloupe"),
    "MTQ": (load_adm0("MTQ"), "Martinique"),
    "BLM": (load_adm0("BLM") or countries.get("Saint Barthelemy"), "Saint Barthelemy"),
    "SXM_MAF": (safe_union([countries.get("Sint Maarten"), countries.get("Saint Martin")]), "Sint Maarten"),
    "VIR_STX": (filter_parts_by_bounds(vir_full, -65.5, 17.4, -64.3, 18.0), "United States Virgin Islands"),
    "VIR_STT_STJ": (filter_parts_by_bounds(vir_full, -65.5, 18.01, -64.3, 18.6), "United States Virgin Islands"),
    "BES_BON": (filter_parts_by_bounds(bes_full, -69.0, 11.8, -67.8, 12.6), "Caribbean Netherlands"),
    "BES_SSS": (filter_parts_by_bounds(bes_full, -63.6, 17.2, -62.7, 17.8), "Caribbean Netherlands"),
  }

  # Unified Baja California geometry
  src["baja_unified"] = safe_union([
    u["geom"] for u in gb_adm1["MEX"] if u["norm"] in ("baja california", "baja california sur")
  ])

  print(
    f"  Loaded: OHM={len(ohm_feats)}, DECM_indig={len(decm_indig)}, "
    f"Indias1790={len(src['indias'][1790])}, Lurtz1900={len(lurtz_list)}, "
    f"domain_px={int(domain_mask.sum()):,}",
    flush=True,
  )
  return src


# Explicit aliases for geoBoundaries / Lurtz / Bexar names -> enumeration keys
UNIT_ALIASES = {
  ("Honduras", "bay islands"): "hn_islas_de_la_bahia",
  ("Nicaragua", "north carribean coast autonomous region"): "ni_atlantico_norte",
  ("Nicaragua", "south atlantic autonomous region"): "ni_atlantico_sur",
  ("Nicaragua", "matagalpa departemento"): "ni_matagalpa",
  ("Nicaragua", "jinotega departamento"): "ni_jinotega",
  ("Panama", "comarca guna yala"): "pa_guna_yala_san_blas",
  ("Panama", "comarca embera wounaan"): "pa_embera",
  ("Panama", "comarca ngabe bugle"): "pa_ngabe_bugle",
  ("Panama", "provincia de panama"): "pa_panama",
  ("Panama", "provincia de panama oeste"): "pa_panama_oeste",
  ("Cuba", "isle of youth"): "cu_isla_de_la_juventud",
  ("Cuba", "havana"): "cu_ciudad_de_la_habana",
  ("Haiti", "departement de la grande anse"): "ht_grand_anse",
  ("Haiti", "departement des nippes"): "ht_nippes",
  ("Haiti", "departement du nord est"): "ht_nord_est",
  ("Haiti", "departement du nord"): "ht_nord",
  ("Haiti", "nord ouest department"): "ht_nord_ouest",
  ("Haiti", "departement du sud est"): "ht_sud_est",
  ("Haiti", "sud department"): "ht_sud",
  ("Haiti", "departement de l ouest"): "ht_ouest",
  ("Haiti", "artibonite department"): "ht_artibonite",
  ("Haiti", "centre department"): "ht_centre",
  ("Dominican Republic", "la estrelleta"): "do_elias_pina",
  ("Dominican Republic", "el seybo"): "do_el_seibo",
  ("Dominican Republic", "hermanas"): "do_hermanas_mirabal",
  ("Mexico", "distrito federal"): "mx_distrito_federal",
  ("Mexico", "queretaro de arteaga"): "mx_queretaro",
  ("Mexico", "coahuila y tejas"): "mx_coahuila_de_zaragoza",
  ("Mexico", "coahuila"): "mx_coahuila_de_zaragoza",
  ("Mexico", "michoacan"): "mx_michoacan_de_ocampo",
  ("Mexico", "veracruz"): "mx_veracruz_de_ignacio_de_la_llave",
  ("Mexico", "territorio de tepic"): "mx_nayarit",
  ("Mexico", "sonora y sinaloa"): "mx_sonora",
}


def lookup_series(arg0_src, arg1_country, arg2_unit_name, arg3_preferred_eras=None, arg4_strict_eras=False):
  """Matches a unit to its verified census dictionary `{year: pop}` cleanly."""
  alias_k = UNIT_ALIASES.get((arg1_country, norm_text(arg2_unit_name)))
  if alias_k:
    pools = arg3_preferred_eras if arg3_preferred_eras else list(arg0_src["enums"].keys())
    for ek in pools:
      if alias_k in arg0_src["enums"].get(ek, {}):
        return arg0_src["enums"][ek][alias_k]["series"]
    if not arg4_strict_eras:
      for ek, umap in arg0_src["enums"].items():
        if alias_k in umap:
          return umap[alias_k]["series"]

  cands = arg0_src["enum_by_country"].get(norm_text(arg1_country), [])
  if not cands:
    return None
  u_norm = norm_text(arg2_unit_name)
  pools = []
  if arg3_preferred_eras:
    pref = [c for c in cands if c["era"] in arg3_preferred_eras]
    if pref or arg4_strict_eras:
      pools.append(pref)
  if not arg4_strict_eras or not arg3_preferred_eras:
    pools.append(cands)

  strip_words = {
    "de", "del", "la", "las", "los", "el", "y", "province", "provincia",
    "departamento", "departement", "department", "state", "district", "comarca",
  }
  for pool in pools:
    for c in pool:
      if c["norm"] == u_norm:
        return c["series"]
    # Clean token strip exact match
    u_clean = " ".join(w for w in u_norm.split() if w not in strip_words)
    for c in pool:
      c_clean = " ".join(w for w in c["norm"].split() if w not in strip_words)
      if u_clean and u_clean == c_clean:
        return c["series"]
    # Substring match (longest matching candidate)
    best, best_sc = None, 0
    for c in pool:
      if u_clean and c["norm"] and (u_clean in c["norm"] or c["norm"] in u_clean):
        sc = min(len(u_clean), len(c["norm"]))
        if sc > best_sc:
          best_sc, best = sc, c
    if best is not None:
      return best["series"]
  return None


def make_unit(
  arg0_code, arg1_name, arg2_geom, arg3_pop, arg4_source, arg5_source_year,
  arg6_border_source="primary_hgis", arg7_is_island=False,
  arg8_is_city_state=False, arg9_invariant=False
):
  """Creates a validated unit dictionary compatible with `viscount_subadmin_utils`."""
  return {
    "code": str(arg0_code),
    "name": vsu.sanitize_latin_name(arg1_name),
    "geometry": arg2_geom,
    "population": None if arg3_pop is None else round(float(arg3_pop), 2),
    "source": str(arg4_source),
    "source_year": int(arg5_source_year),
    "border_source": str(arg6_border_source),
    "is_island": bool(arg7_is_island),
    "is_city_state": bool(arg8_is_city_state),
    "historically_invariant_border": bool(arg9_invariant),
  }


def build_precolumbian_units(arg0_src, arg1_year):
  """Constructs Pre-Columbian polities strictly from verified Tier-2/3 traced plates + OHM + DECM."""
  yr = int(arg1_year)
  units = []
  seen_norms = set()
  claimed_geoms = []
  sources = []

  def add_unit_disjoint(arg0_code, arg1_nm, arg2_geom, arg3_src_txt, arg4_bsrc, arg5_plate_id="", arg6_isl=False, arg7_prio=0.0):
    nm_n = norm_text(arg1_nm)
    if not nm_n or nm_n in seen_norms:
      return
    g = repair_geom(arg2_geom)
    if g is None or g.area < 0.0002:
      return
    u = make_unit(arg0_code, arg1_nm, g, None, arg3_src_txt, yr, arg4_bsrc, arg7_is_island=arg6_isl)
    u["priority"] = float(arg7_prio)
    if arg5_plate_id:
      u["plate_source_id"] = arg5_plate_id
    units.append(u)
    seen_norms.add(nm_n)
    claimed_geoms.append(g)

  # 1. Select active Tier-2 SVG & Tier-3 Harbinger traced plates in strict descending precedence
  plate_stack = []
  if yr <= -300:
    plate_stack = [("maya_world_600bce", 15.0)]
  elif yr <= 200:
    plate_stack = [("maya_world_100_200ce", 15.0)]
  elif yr <= 400:
    plate_stack = [("maya_world_300ce", 15.0)]
  elif yr <= 800:
    plate_stack = [("maya_world_535ce", 15.0)]
  elif yr <= 1100:
    plate_stack = [("toltec_culture_1000ce", 15.0)]
  elif yr <= 1300:
    plate_stack = [("maya_world_1221_1441ce", 15.0)]
  else:
    if yr >= 1480:
      plate_stack.append(("aztec_empire_1519_svg", 30.0))
    if yr >= 1450:
      plate_stack.append(("yucatan_cacicazgos_1500_svg", 30.0))
    plate_stack.append(("hispaniola_taino_1500_svg", 30.0))
    plate_stack.append(("mesoamerica_16c_prehispanic_svg", 20.0))

  claimed_union = None
  for pid, prio in plate_stack:
    feats = arg0_src["traced_plates"].get(pid, [])
    if feats:
      sources.append(f"Viscount Traced Plate: {pid}")
    prev_union = claimed_union
    layer_geoms = []
    for f in feats:
      g = f["geom"]
      if prev_union is not None:
        g_diff = safe_diff(g, prev_union)
        if g_diff is None or g_diff.area < 0.003 or (g.area > 0 and g_diff.area / g.area < 0.08):
          continue
        g = g_diff
      is_isl = bool(f["is_island"] or pid == "hispaniola_taino_1500_svg")
      add_unit_disjoint(
        f"plt_{pid}_{f['id']:03d}", f["name"], g, f["source"], "plate_traced",
        arg5_plate_id=pid, arg6_isl=is_isl, arg7_prio=prio,
      )
      layer_geoms.append(g)
    if layer_geoms:
      claimed_union = safe_union(([claimed_union] if claimed_union is not None else []) + layer_geoms)

  # 2. Late Postclassic (1200..1500) DECM indigenous polities strictly outside traced plates
  if 1200 <= yr <= 1500:
    decm_geoms = []
    for nm, g in sorted(arg0_src["decm_indig"].items()):
      g_rem = safe_diff(g, claimed_union) if claimed_union is not None else g
      if g_rem is None or g_rem.area < 0.01:
        continue
      add_unit_disjoint(
        f"decm_{norm_text(nm).replace(' ', '_')}", nm, g_rem,
        "DECM 16c Mexico Indigenous Polities (Murrieta-Flores et al. 2023)",
        "primary_hgis", arg7_prio=8.0,
      )
      decm_geoms.append(g_rem)
    if decm_geoms:
      claimed_union = safe_union(([claimed_union] if claimed_union is not None else []) + decm_geoms)
    sources.append("DECM Historical Gazetteer (Murrieta-Flores et al. 2023)")

  # 3. OHM polities active in yr strictly outside traced plates & DECM
  ohm_active = [o for o in arg0_src["ohm"] if o["y0"] <= yr <= o["y1"]]
  ohm_active.sort(key=lambda o: (int(o["lvl"]) if o["lvl"].isdigit() else 4, -o["geom"].area))
  ohm_added = False
  for idx, o in enumerate(ohm_active):
    nm = o["name"]
    g_rem = safe_diff(o["geom"], claimed_union) if claimed_union is not None else o["geom"]
    if g_rem is None or g_rem.area < 0.004:
      continue
    is_isl = any(k in nm.lower() for k in ("bahamas", "santiago", "guadalupe", "santo domingo", "indias"))
    add_unit_disjoint(
      f"ohm_{yr}_{idx:03d}", nm, g_rem,
      "OpenHistoricalMap Mesoamerica & Caribbean", "primary_hgis",
      arg6_isl=is_isl, arg7_prio=4.0,
    )
    ohm_added = True
  if ohm_added or not sources:
    sources.append("OpenHistoricalMap Mesoamerica & Caribbean")

  assign_non_colliding_ids(units)
  return units, sources


def build_colonial_caribbean(arg0_src, arg1_year, arg2_unified_hisp=False):
  """Builds Colonial Caribbean & Bermuda units (1600..1890) with primary census series."""
  yr = int(arg1_year)
  C = arg0_src["countries"]
  ISL = arg0_src["islands"]
  ccar = arg0_src["enums"]["colonial_caribbean_bermuda_1655_1899"]
  units = []

  # Cuba: split La Habana vs Santiago de Cuba using 1757/1774/1792/1817+ series (zero double counting!)
  cuba_full = safe_union([C.get("Cuba"), C.get("US Naval Base Guantanamo Bay")])
  p90 = arg0_src["indias"][1790]
  if yr >= 1750 and "PRSDLH00" in p90 and "PRSDCU00" in p90 and yr < 1880:
    g_lh = safe_clip(p90["PRSDLH00"]["geom"], cuba_full)
    g_cu = safe_diff(cuba_full, g_lh)
    p_lh = log_interp(ccar["cu_habana_prov"]["series"], yr) if yr >= 1757 else None
    p_cu = log_interp(ccar["cu_santiago_prov"]["series"], yr) if yr >= 1757 else None
    units.append(make_unit("cu_col_lh", "Gobierno de La Habana", g_lh, p_lh, "HGIS de las Indias & Cuba Colonial Censuses", yr, "primary_hgis", arg7_is_island=True, arg9_invariant=True))
    units.append(make_unit("cu_col_sc", "Gobierno de Santiago de Cuba", g_cu, p_cu, "HGIS de las Indias & Cuba Colonial Censuses", yr, "primary_hgis", arg7_is_island=True, arg9_invariant=True))
  elif yr >= 1880:
    # 1880/1890: 6 historic provinces of Cuba (1899 US War Dept Census / ONEI)
    gam = arg0_src["enums"]["greater_antilles_historic_1899_1979"]
    cub_map = {u["norm"]: u["geom"] for u in arg0_src["gb_adm1"]["CUB"]}
    cub_6 = [
      ("cu_hist_pr", "Pinar del Rio", cub_map.get("pinar del rio"), "cu_hist_pinar_del_rio"),
      ("cu_hist_lh", "La Habana", safe_union([cub_map.get(k) for k in ("havana", "artemisa", "mayabeque", "isle of youth")]), "cu_hist_la_habana"),
      ("cu_hist_mt", "Matanzas", cub_map.get("matanzas"), "cu_hist_matanzas"),
      ("cu_hist_lv", "Las Villas (Santa Clara)", safe_union([cub_map.get(k) for k in ("villa clara", "cienfuegos", "sancti spiritus")]), "cu_hist_las_villas"),
      ("cu_hist_cm", "Camaguey (Puerto Principe)", safe_union([cub_map.get(k) for k in ("camaguey", "ciego de avila")]), "cu_hist_camaguey"),
      ("cu_hist_or", "Oriente (Santiago de Cuba)", safe_union([cub_map.get(k) for k in ("las tunas", "holguin", "granma", "santiago de cuba", "guantanamo")]), "cu_hist_oriente"),
    ]
    for ck, cnm, cg, ek in cub_6:
      if cg is not None:
        ser = gam.get(ek, {}).get("series")
        pop = log_interp(ser, yr) if (ser and yr >= 1890) else None
        units.append(make_unit(ck, cnm, cg, pop, "US War Dept Cuba Census (1899) & ONEI", yr, "border_pool_reconstructed", arg7_is_island=True, arg9_invariant=True))
  else:
    units.append(make_unit("cu_col", "Capitania General de Cuba", cuba_full, None, "OHM & HGIS de las Indias", yr, "primary_hgis", arg7_is_island=True, arg9_invariant=True))

  # Hispaniola
  hisp = safe_union([C.get("Haiti"), C.get("Dominican Republic")])
  if arg2_unified_hisp or yr < 1697:
    units.append(make_unit("hisp_col", "Santo Domingo (Hispaniola)", hisp, None, "OHM Capitania General de Santo Domingo", yr, "primary_hgis", arg7_is_island=True, arg9_invariant=True))
  elif yr <= 1800:
    sd_fr = safe_clip(arg0_src["ohm_special"].get("saint_domingue_1697"), hisp)
    sd_es = safe_diff(hisp, sd_fr)
    p_ht = 523803.0 if yr >= 1785 else None
    p_do = log_interp(ccar["do_colonial_santo_domingo"]["series"], yr) if yr >= 1740 else None
    if yr < 1740:
      p_do = arg0_src["indias_demo"].get("PRSDSD00", {}).get(1740)
    units.append(make_unit("ht_sd_fr", "Saint-Domingue", sd_fr, p_ht, "OHM Saint-Domingue (1697) & Moreau de Saint-Mery (1789)", yr, "primary_hgis", arg7_is_island=True))
    units.append(make_unit("do_sd_es", "Santo Domingo", sd_es, p_do if yr >= 1740 else None, "HGIS de las Indias & Moya Pons (1995)", yr, "primary_hgis", arg7_is_island=True))
  else:
    p_ht = log_interp({1805: 380000.0, 1850: 850000.0, 1900: 1280000.0}, yr)
    p_do = log_interp({1819: 63000.0, 1850: 180000.0, 1900: 600000.0}, yr)
    units.append(make_unit("ht_19c", "Haiti", C.get("Haiti"), p_ht, "Dessalines 1805 & Nicholls (1979)", yr, "primary_hgis", arg7_is_island=True, arg9_invariant=True))
    units.append(make_unit("do_19c", "Dominican Republic", C.get("Dominican Republic"), p_do, "Moya Pons (1995) & Dominican Archives", yr, "primary_hgis", arg7_is_island=True, arg9_invariant=True))

  # Puerto Rico
  pr_g = safe_union(list(arg0_src["pri_7_depts"].values()))
  pr_ser = ccar["pr_colonial_total"]["series"]
  p_pr = log_interp(pr_ser, yr) if yr >= 1760 else None
  units.append(make_unit("pr_col", "Capitania General de Puerto Rico", pr_g, p_pr, "US War Dept Porto Rico (1899) & HGIS Indias", yr, "primary_hgis", arg7_is_island=True, arg9_invariant=True))

  # Jamaica + Cayman
  jm_ser = ccar["jm_colonial_total"]["series"]
  p_jm = log_interp(jm_ser, yr) if yr >= 1670 else None
  units.append(make_unit("jm_col", "Jamaica", C.get("Jamaica"), p_jm, "Roberts (1957) & Higman (1984)", yr, "primary_hgis", arg7_is_island=True, arg9_invariant=True))
  units.append(make_unit("ky_col", "Cayman Islands", ISL["CYM"][0], None if yr < 1840 else log_interp({1840: 1800.0, 1911: 5564.0}, yr), "OHM & ESO Cayman Censuses", yr, "primary_hgis", arg7_is_island=True, arg9_invariant=True))

  # Bahamas + Turks & Caicos
  bs_ser = ccar["bs_colonial_total"]["series"]
  p_bs = log_interp(bs_ser, yr) if yr >= 1770 else None
  units.append(make_unit("bs_col", "Bahamas", C.get("The Bahamas"), p_bs, "OHM & NSI Bahamas / Higman (1984)", yr, "primary_hgis", arg7_is_island=True, arg9_invariant=True))
  units.append(make_unit("tc_col", "Turks and Caicos Islands", ISL["TCA"][0], None if yr < 1850 else log_interp({1850: 3250.0, 1901: 5287.0}, yr), "OHM & DEPS Turks-Caicos Censuses", yr, "primary_hgis", arg7_is_island=True, arg9_invariant=True))

  # Bermuda
  bm_ser = ccar["bm_colonial_total"]["series"]
  p_bm = log_interp(bm_ser, yr) if yr >= 1695 else None
  units.append(make_unit("bm_col", "Bermuda", ISL["BMU"][0], p_bm, "OHM Bermuda & Kuczynski (1953)", yr, "primary_hgis", arg7_is_island=True, arg9_invariant=True))

  # Trinidad & Tobago
  tt_ser = ccar["tt_colonial_trinidad"]["series"]
  p_tt = log_interp(tt_ser, yr) if yr >= 1780 else None
  units.append(make_unit("tt_col", "Trinidad and Tobago", C.get("Trinidad and Tobago"), p_tt, "OHM & CSO Trinidad / Higman (1984)", yr, "primary_hgis", arg7_is_island=True, arg9_invariant=True))

  # Barbados
  bb_ser = ccar["bb_colonial_total"]["series"]
  p_bb = log_interp(bb_ser, yr) if yr >= 1650 else None
  units.append(make_unit("bb_col", "Barbados", ISL["BRB"][0], p_bb, "OHM Barbados & BSS / Higman (1984)", yr, "primary_hgis", arg7_is_island=True, arg9_invariant=True))

  # French Antilles: Guadeloupe (+St Martin/St Barts), Martinique
  gp_ser = ccar["gp_colonial_total"]["series"]
  mq_ser = ccar["mq_colonial_total"]["series"]
  glp_g = safe_union([ISL["GLP"][0], ISL["BLM"][0]])
  units.append(make_unit("gp_col", "Guadeloupe", glp_g, log_interp(gp_ser, yr) if yr >= 1670 else None, "OHM & INSEE DOM / Engerman & Higman (1997)", yr, "primary_hgis", arg7_is_island=True, arg9_invariant=True))
  units.append(make_unit("mq_col", "Martinique", ISL["MTQ"][0], log_interp(mq_ser, yr) if yr >= 1670 else None, "OHM & INSEE DOM / Engerman & Higman (1997)", yr, "primary_hgis", arg7_is_island=True, arg9_invariant=True))

  # Danish West Indies (USVI): St Croix vs St Thomas+St John
  stx_ser = ccar["dwi_st_croix"]["series"]
  stj_ser = sum_series([ccar["dwi_st_thomas"]["series"], ccar["dwi_st_john"]["series"]])
  units.append(make_unit("vi_stx_col", "Saint Croix (Danish West Indies)", ISL["VIR_STX"][0], log_interp(stx_ser, yr) if yr >= 1770 else None, "Statistics Denmark DWI Censuses", yr, "primary_hgis", arg7_is_island=True, arg9_invariant=True))
  units.append(make_unit("vi_stt_col", "Saint Thomas and Saint John", ISL["VIR_STT_STJ"][0], log_interp(stj_ser, yr) if yr >= 1770 else None, "Statistics Denmark DWI Censuses", yr, "primary_hgis", arg7_is_island=True, arg9_invariant=True))

  # Dutch Antilles (ABC + SSS)
  nl_g = safe_union([ISL["ABW"][0], ISL["CUW"][0], ISL["BES_BON"][0], ISL["BES_SSS"][0], ISL["SXM_MAF"][0]])
  p_nl = 32756.0 if 1860 <= yr <= 1880 else None
  units.append(make_unit("nl_col", "Curacao and Dependencies (Dutch Antilles)", nl_g, p_nl, "OHM & CBS Netherlands Antilles (1863)", yr, "primary_hgis", arg7_is_island=True, arg9_invariant=True))

  # British Windward & Leeward Islands (19th c. censuses start 1871 cleanly in ccar; leave pre-1870 unattested null or known)
  wl_defs = [
    ("gd_col", "Grenada", ISL["GRD"][0], "gd_colonial_19c"),
    ("lc_col", "Saint Lucia", ISL["LCA"][0], "lc_colonial_19c"),
    ("vc_col", "Saint Vincent and the Grenadines", ISL["VCT"][0], "vc_colonial_19c"),
    ("dm_col", "Dominica", ISL["DMA"][0], "dm_colonial_19c"),
    ("ag_col", "Antigua and Barbuda", ISL["ATG"][0], "ag_colonial_19c"),
    ("kn_col", "Saint Kitts and Nevis", safe_union([ISL["KNA"][0], ISL["AIA"][0]]), "kn_colonial_19c"),
    ("ms_col", "Montserrat", ISL["MSR"][0], "ms_colonial_19c"),
    ("vg_col", "British Virgin Islands", ISL["VGB"][0], None),
  ]
  for wcode, wnm, wg, wek in wl_defs:
    if wg is None:
      continue
    p_w = log_interp(ccar[wek]["series"], yr) if (wek and wek in ccar and yr >= 1870) else None
    units.append(make_unit(wcode, wnm, wg, p_w, "OHM & Kuczynski (1953) Colonial Censuses", yr, "primary_hgis", arg7_is_island=True, arg9_invariant=True))

  return units


def build_colonial_mainland_units(arg0_src, arg1_year):
  """Builds 1600..1820 Spanish New Spain, Guatemala & Panama sub-administrative units."""
  yr = int(arg1_year)
  C = arg0_src["countries"]
  ns_en = arg0_src["enums"]["colonial_new_spain_1570_1810"]
  cgg_en = arg0_src["enums"]["colonial_central_america_1778_1816"]
  units = []

  if yr == 1600:
    # 1600: Early Viceroyalty Reinos, Audiencias & Gobernaciones (OHM + HGIS Indias 1705/1750 Audiencia boundaries)
    p90 = arg0_src["indias"][1790]
    pm90 = arg0_src["indias_pm90"]
    f90 = arg0_src["indias_f"][1790]
    def g90(k):
      return p90[k]["geom"] if k in p90 else None
    tab_g = pm90.get("JUNETBTB", {}).get("geom")

    aud_1600 = [
      ("aud1600_mex", "Audiencia de Mexico (Central New Spain)", safe_union([g90(k) for k in ("PRNEMX00", "PRNEPU00", "PRNEVC00", "PRNEOA00", "PRNEMI00", "PRNEGJ00", "PRNESL00")]), None),
      ("aud1600_ngal", "Reino de Nueva Galicia", safe_union([g90(k) for k in ("PRGDGD00", "PRGDNA00", "PRGDZA00")]), None),
      ("aud1600_nviz", "Gobernacion de Nueva Vizcaya & Northern Frontier", safe_union([g90(k) for k in ("PRGDDU00", "PRGDSS00", "PRGDCO00", "PRGDNL00", "PRGDNS00")]), None),
      ("aud1600_yuc", "Gobernacion de Yucatan & Tabasco", safe_union([g90("PRNEYU00"), tab_g]), None),
      ("aud1600_baja", "Baja California Peninsula", arg0_src["baja_unified"], None),
      ("aud1600_gua", "Audiencia de Guatemala, Chiapas & San Salvador", safe_union([g90("PRGUGU00"), g90("PRGUCH00"), g90("PRGUSS00"), f90.get("FRGUMOCH", {}).get("geom"), C.get("Belize")]), None),
      ("aud1600_hon", "Gobernacion de Honduras & Taguzgalpa", safe_union([g90("PRGUCY00"), f90.get("FRGUCYTA", {}).get("geom"), C.get("Honduras")]), None),
      ("aud1600_nic", "Gobernacion de Nicaragua & Tologalpa", safe_union([g90("PRGUNI00"), f90.get("FRGUNITO", {}).get("geom"), C.get("Nicaragua")]), None),
      ("aud1600_cr", "Gobernacion de Costa Rica", safe_union([g90("PRGUCR00"), C.get("Costa Rica")]), None),
      ("aud1600_pan", "Audiencia de Panama, Veraguas & Darien", safe_union([g90("PRNGPA00"), g90("PRNGVE00"), g90("PRNGDA00"), C.get("Panama")]), None),
    ]
    for code, nm, g, pop in aud_1600:
      if g is not None:
        units.append(make_unit(code, nm, strip_small_interiors(g, 0.45), pop, "OpenHistoricalMap & HGIS de las Indias Audiencias", 1600, "border_pool_reconstructed"))
    return units

  # 1700..1820: Period-exact HGIS de las Indias (1705, 1750, 1790) — ZERO cross-era future tags!
  ind_yr = 1705 if yr <= 1739 else (1750 if yr <= 1784 else 1790)
  p_ind = arg0_src["indias"][ind_yr]
  pm_ind = arg0_src["indias_pm50"] if ind_yr <= 1750 else arg0_src["indias_pm90"]
  f_ind = arg0_src["indias_f"][ind_yr]
  p90 = arg0_src["indias"][1790]
  f90 = arg0_src["indias_f"][1790]

  def gi(k):
    if k in p_ind:
      return p_ind[k]["geom"]
    return p90[k]["geom"] if k in p90 else None

  # Mosquito Kingdom (Taguzgalpa & Tologalpa) from OHM + HGIS Indias Fronteras
  mosq_g = None
  if yr >= 1740:
    mosq_g = safe_union([
      arg0_src["ohm_special"].get("mosquito_kingdom"),
      f_ind.get("FRGUCYTA", {}).get("geom") or f90.get("FRGUCYTA", {}).get("geom"),
      f_ind.get("FRGUNITO", {}).get("geom") or f90.get("FRGUNITO", {}).get("geom"),
    ])
    mosq_g = safe_clip(mosq_g, safe_union([C["Honduras"], C["Nicaragua"]]))

  # British Honduras (1763/1783+ Belize settlement)
  bh_g = arg0_src["ohm_special"].get("british_honduras_early") if yr >= 1760 else None

  # Assemble New Spain provinces / intendancies
  # Note: PRNESL00 + PRGDCO00 + PRGDNL00 + PRGDNS00 combined under Intendencia de San Luis Potosi in 1786+
  # so Revillagigedo 1793 (242,280) & Humboldt 1803 (334,900) match without double-counting!
  if yr >= 1785:
    slp_g = safe_union([gi("PRNESL00"), gi("PRGDCO00"), gi("PRGDNL00"), gi("PRGDNS00")])
    gdj_g = safe_union([gi("PRGDGD00"), gi("PRGDNA00")])
    yuc_g = safe_union([gi("PRNEYU00"), pm_ind.get("JUNETBTB", {}).get("geom")])
    pue_g = gi("PRNEPU00")
    pue_ser = sum_series([ns_en["int_puebla"]["series"], ns_en["gov_tlaxcala"]["series"]]) if yr <= 1795 else ns_en["int_puebla"]["series"]
    pue_ser = {1793: 566443.0 + 59177.0, 1803: 813300.0}
    ns_specs = [
      ("ns_mex", "Intendencia de Mexico", gi("PRNEMX00"), ns_en["int_mexico"]["series"]),
      ("ns_pue", "Intendencia de Puebla & Tlaxcala", pue_g, pue_ser),
      ("ns_ver", "Intendencia de Veracruz", gi("PRNEVC00"), ns_en["int_veracruz"]["series"]),
      ("ns_oax", "Intendencia de Oaxaca", gi("PRNEOA00"), ns_en["int_oaxaca"]["series"]),
      ("ns_mic", "Intendencia de Valladolid (Michoacan)", gi("PRNEMI00"), ns_en["int_valladolid_michoacan"]["series"]),
      ("ns_gto", "Intendencia de Guanajuato", gi("PRNEGJ00"), ns_en["int_guanajuato"]["series"]),
      ("ns_gdj", "Intendencia de Guadalajara", gdj_g, ns_en["int_guadalajara"]["series"]),
      ("ns_zac", "Intendencia de Zacatecas", gi("PRGDZA00"), ns_en["int_zacatecas"]["series"]),
      ("ns_slp", "Intendencia de San Luis Potosi & Provincias de Oriente", slp_g, ns_en["int_san_luis_potosi"]["series"]),
      ("ns_yuc", "Intendencia de Merida (Yucatan & Tabasco)", yuc_g, ns_en["int_merida_yucatan"]["series"]),
      ("ns_dur", "Intendencia de Durango (Nueva Vizcaya)", gi("PRGDDU00"), ns_en["int_durango"]["series"]),
      ("ns_son", "Intendencia de Arizpe (Sonora & Sinaloa)", gi("PRGDSS00"), ns_en["int_sonora"]["series"]),
      ("ns_cal", "Provincia de Antigua California", safe_union([gi("PRNECL00"), arg0_src["baja_unified"]]), ns_en["prov_antigua_california"]["series"]),
    ]
  else:
    # Pre-Intendancy (1700..1784): HGIS de las Indias 1705/1750 Provincias & Reinos
    ns_specs = [
      ("ns_mex", "Provincia de Mexico", gi("PRNEMX00"), None),
      ("ns_pue", "Provincia de Puebla & Tlaxcala", gi("PRNEPU00"), None),
      ("ns_ver", "Provincia de Veracruz", gi("PRNEVC00"), None),
      ("ns_oax", "Provincia de Oaxaca", gi("PRNEOA00"), None),
      ("ns_mic", "Provincia de Michoacan", gi("PRNEMI00"), None),
      ("ns_gto", "Provincia de Guanajuato", gi("PRNEGJ00"), None),
      ("ns_slp", "Provincia de San Luis Potosi", gi("PRNESL00"), None),
      ("ns_gdj", "Reino de Nueva Galicia (Guadalajara)", safe_union([gi("PRGDGD00"), gi("PRGDNA00")]), None),
      ("ns_zac", "Provincia de Zacatecas", gi("PRGDZA00"), None),
      ("ns_dur", "Reino de Nueva Vizcaya (Durango)", gi("PRGDDU00"), None),
      ("ns_son", "Gobernacion de Sonora y Sinaloa", gi("PRGDSS00"), None),
      ("ns_coa", "Provincia de Coahuila", gi("PRGDCO00"), None),
      ("ns_nl", "Nuevo Reino de Leon", gi("PRGDNL00"), None),
      ("ns_ns", "Colonia de Nuevo Santander", gi("PRGDNS00"), None),
      ("ns_yuc", "Capitania General de Yucatan & Tabasco", safe_union([gi("PRNEYU00"), pm_ind.get("JUNETBTB", {}).get("geom")]), None),
      ("ns_cal", "Las Californias (Baja California)", safe_union([gi("PRNECL00"), arg0_src["baja_unified"]]), None),
    ]

  for code, nm, g, ser in ns_specs:
    if g is not None:
      pop = log_interp(ser, yr) if ser else None
      if pop is not None:
        src_yr = 1793 if yr <= 1797 else 1803
        src_txt = f"HGIS de las Indias ({ind_yr}) & Revillagigedo (1793) / Humboldt (1803)"
      else:
        src_yr = ind_yr if ind_yr <= yr else yr
        src_txt = f"HGIS_de_las_Indias_{ind_yr}"
      units.append(make_unit(code, nm, strip_small_interiors(g, 0.35), pop, src_txt, src_yr, "primary_hgis"))

  # Captaincy General of Guatemala + Panama
  gua_g = safe_union([gi("PRGUGU00"), f_ind.get("FRGUMOCH", {}).get("geom") or f90.get("FRGUMOCH", {}).get("geom"), C.get("Belize")])
  if bh_g is not None:
    gua_g = safe_diff(gua_g, bh_g)
  chi_g = gi("PRGUCH00")
  ss_g = gi("PRGUSS00")
  hon_g = safe_diff(safe_union([gi("PRGUCY00"), C.get("Honduras")]), mosq_g)
  nic_g = safe_diff(safe_union([gi("PRGUNI00"), C.get("Nicaragua")]), mosq_g)
  cr_g = safe_union([gi("PRGUCR00"), C.get("Costa Rica")])
  pan_g = safe_union([gi("PRNGPA00"), gi("PRNGVE00"), gi("PRNGDA00"), C.get("Panama")])

  # Bourbon Intendencias in Central America were established in 1785-1787 (San Salvador 1785, Chiapas/Comayagua/Leon 1786)
  is_cgg_int = yr >= 1786
  cgg_specs = [
    ("cgg_gua", "Provincia de Guatemala", gua_g, cgg_en["cgg_guatemala_prov"]["series"] if yr >= 1770 else None),
    ("cgg_chi", "Intendencia de Ciudad Real de Chiapas" if is_cgg_int else "Alcaldia Mayor de Ciudad Real de Chiapas", chi_g, cgg_en["cgg_chiapas_prov"]["series"] if yr >= 1770 else None),
    ("cgg_ss", "Intendencia de San Salvador & Sonsonate" if is_cgg_int else "Alcaldia Mayor de San Salvador & Sonsonate", ss_g, cgg_en["cgg_el_salvador_prov"]["series"] if yr >= 1770 else None),
    ("cgg_hon", "Intendencia de Comayagua (Honduras)" if is_cgg_int else "Gobernacion de Comayagua (Honduras)", hon_g, cgg_en["cgg_honduras_prov"]["series"] if yr >= 1770 else None),
    ("cgg_nic", "Intendencia de Leon (Nicaragua)" if is_cgg_int else "Gobernacion de Leon (Nicaragua)", nic_g, cgg_en["cgg_nicaragua_prov"]["series"] if yr >= 1770 else None),
    ("cgg_cr", "Gobernacion de Costa Rica", cr_g, cgg_en["cgg_costa_rica_prov"]["series"] if yr >= 1770 else None),
    ("cgg_pan", "Gobernaciones de Panama, Veraguas & Darien", pan_g, sum_series([cgg_en["pa_1778_panama"]["series"], cgg_en["pa_1778_veraguas"]["series"], cgg_en["pa_1778_darien"]["series"]]) if yr >= 1770 else None),
  ]
  for code, nm, g, ser in cgg_specs:
    if g is not None:
      pop = log_interp(ser, yr) if ser else None
      if pop is not None:
        src_yr = 1778
        src_txt = f"HGIS de las Indias ({ind_yr}) & Royal Census of Guatemala/Panama (1778)"
      else:
        src_yr = ind_yr if ind_yr <= yr else yr
        src_txt = f"HGIS_de_las_Indias_{ind_yr}"
      units.append(make_unit(code, nm, strip_small_interiors(g, 0.35), pop, src_txt, src_yr, "primary_hgis"))

  if mosq_g is not None:
    units.append(make_unit("cgg_mosq", "Mosquito Kingdom (Taguzgalpa & Tologalpa)", mosq_g, None, "OHM Mosquito Kingdom & HGIS Indias Fronteras", yr, "primary_hgis"))
  if bh_g is not None:
    bz_ser = cgg_en["bz_colonial_settlement"]["series"]
    units.append(make_unit("cgg_bh", "British Honduras Settlement", bh_g, log_interp(bz_ser, yr), "OHM British Honduras & SIB Censuses", yr, "primary_hgis"))

  return units


def build_mexico_post1821_units(arg0_src, arg1_year):
  """Builds era-exact Mexican states & territories for 1821..2026."""
  yr = int(arg1_year)
  mx_adm1 = {u["norm"]: u for u in arg0_src["gb_adm1"]["MEX"]}
  mx_19c = arg0_src["enums"]["mexico_republic_19c_1820_1889"]
  mx_mod = arg0_src["enums"]["mexico_inegi_1895_2020"]

  def get_ser(arg0_key):
    s = {}
    if arg0_key in mx_19c:
      s.update(mx_19c[arg0_key]["series"])
    if arg0_key in mx_mod:
      s.update(mx_mod[arg0_key]["series"])
    return s

  # 1824-1835 (1830 snapshot): Bexar 1824 Federal Republic
  if yr <= 1835:
    units = []
    for idx, b in enumerate(arg0_src["bexar_1824"]):
      if norm_text(b["name"]) == "territorio de baja california":
        ser = mx_19c["mx_baja_california"]["series"]
      else:
        ser = lookup_series(arg0_src, "Mexico", b["name"], {"mexico_republic_19c_1820_1889"}, arg4_strict_eras=True)
      pop = log_interp(ser, yr) if ser else None
      units.append(make_unit(f"mx24_{idx:02d}", b["name"], b["geom"], pop, "Bexar Mexico 1824 Constitution States & EHM 2014", yr, "primary_hgis"))
    return units

  # 1836-1846 (1840 snapshot): Tier-2 Wikimedia Centralist Republic Departments SVG
  if 1836 <= yr <= 1846:
    units = []
    for f in arg0_src["traced_plates"].get("mexico_1836_1846_svg", []):
      nm = f["name"]
      nm_n = norm_text(nm)
      if "nuevo mexico" in nm_n:
        continue
      if "californias" in nm_n:
        ser = mx_19c["mx_baja_california"]["series"]
      elif "yucatan" in nm_n:
        ser = get_ser("mx_yucatan")
      elif nm_n == "departamento de mexico":
        ser = get_ser("mx_mexico")
      elif "distrito federal" in nm_n:
        ser = mx_19c["mx_distrito_federal"]["series"]
      else:
        ser = lookup_series(arg0_src, "Mexico", nm, {"mexico_republic_19c_1820_1889"}, arg4_strict_eras=True)
      pop = log_interp(ser, yr) if ser else None
      u = make_unit(
        f"mx40_{f['id']:02d}", nm, f["geom"], pop,
        "Wikimedia Mexico Centralist Republic 1836-1846 SVG & EHM 2014", yr, "plate_traced",
        arg9_invariant=(nm_n in ("departamento de chihuahua", "departamento de durango")),
      )
      u["plate_source_id"] = "mexico_1836_1846_svg"
      units.append(u)
    return units

  # 1836-1884 (1850, 1860, 1870, 1880): Era-exact Mexican federal states assembled from MEX_ADM1 / Lurtz 1900
  if yr <= 1884:
    lurtz = {u["norm"]: u["geom"] for u in arg0_src["lurtz_1900"]}
    units = []
    # Merge rules by year:
    # - Jalisco includes Tepic until Dec 1884
    # - Yucatan includes Campeche until 1858, and always includes Quintana Roo until 1902
    # - Mexico includes Guerrero until 1849, Hidalgo & Morelos until 1869
    # - Nuevo Leon & Coahuila united 1856-1864 (1860 snapshot)
    # - Baja California unified
    skip_norms = {"territorio de tepic"}
    if yr < 1858:
      skip_norms.add("campeche")
    if yr < 1849:
      skip_norms.add("guerrero")
    if yr < 1869:
      skip_norms.update({"hidalgo", "morelos"})
    if 1856 <= yr <= 1864:
      skip_norms.add("coahuila")

    for idx, u in enumerate(arg0_src["lurtz_1900"]):
      nm_n = u["norm"]
      if nm_n in skip_norms:
        continue
      g = u["geom"]
      nm = u["name"]
      if nm_n == "jalisco":
        g = safe_union([g, lurtz.get("territorio de tepic")])
      elif nm_n == "yucatan" and yr < 1858:
        g = safe_union([g, lurtz.get("campeche")])
      elif nm_n == "mexico":
        parts = [g]
        if yr < 1849:
          parts.append(lurtz.get("guerrero"))
        if yr < 1869:
          parts.extend([lurtz.get("hidalgo"), lurtz.get("morelos")])
        g = safe_union(parts)
      elif nm_n == "nuevo leon" and 1856 <= yr <= 1864:
        g = safe_union([g, lurtz.get("coahuila")])
        nm = "Nuevo Leon y Coahuila"
      elif nm_n == "baja california":
        nm = "Territorio de Baja California"

      if nm_n == "nuevo leon" and 1856 <= yr <= 1864:
        ser = sum_series([get_ser("mx_nuevo_leon"), get_ser("mx_coahuila_de_zaragoza")])
      elif nm_n == "yucatan" and yr < 1858:
        ser = get_ser("mx_yucatan")  # EHM 1835..1857 Yucatan already includes Campeche!
      elif nm_n == "mexico":
        ser = get_ser("mx_mexico")   # EHM 1825..1868 Mexico already includes Guerrero/Hidalgo/Morelos!
      elif nm_n == "baja california":
        ser = mx_19c["mx_baja_california"]["series"]
      elif nm_n == "distrito federal":
        ser = mx_19c["mx_distrito_federal"]["series"]
      else:
        ser = lookup_series(arg0_src, "Mexico", u["name"], {"mexico_republic_19c_1820_1889"}, arg4_strict_eras=True)
      pop = log_interp(ser, yr) if ser else None
      units.append(make_unit(f"mx19c_{idx:02d}", nm, g, pop, "Lurtz 1900 Dissolved Historical States & INEGI EHM 2014", yr, "border_pool_reconstructed"))
    return units

  # 1885-1916 (1890, 1900, 1910): Lurtz 1900 + Quintana Roo (1902+)
  if yr <= 1916:
    qroo_g = arg0_src["ohm_special"].get("quintana_roo_1902")
    units = []
    for idx, u in enumerate(arg0_src["lurtz_1900"]):
      g = u["geom"]
      nm = u["name"]
      if yr >= 1902 and u["norm"] == "yucatan" and qroo_g is not None:
        g = safe_diff(g, qroo_g)
      if u["norm"] == "baja california":
        ser = {1884: mx_19c["mx_baja_california"]["series"][1884], **mx_mod["mx_territorio_baja_california_unified"]["series"]}
        nm = "Territorio de Baja California"
      else:
        ser = lookup_series(arg0_src, "Mexico", nm, {"mexico_inegi_1895_2020", "mexico_republic_19c_1820_1889"})
        if u["norm"] == "distrito federal":
          ser = get_ser("mx_distrito_federal")
      pop = log_interp(ser, yr) if ser else None
      units.append(make_unit(f"mx_lurtz_{idx:02d}", nm, g, pop, "Lurtz Mexico 1900 States & INEGI Censuses", yr, "primary_hgis"))
    if yr >= 1902 and qroo_g is not None:
      qr_ser = get_ser("mx_quintana_roo")
      units.append(make_unit("mx_qroo_1902", "Territorio de Quintana Roo", qroo_g, log_interp(qr_ser, yr), "OHM Territorio de Quintana Roo (1902) & INEGI", yr, "primary_hgis"))
    return units

  # 1917-2026: Modern 32 Mexican federal entities (Nayarit 1917, BC & BCS separate 1921+ INEGI)
  units = []
  for u in arg0_src["gb_adm1"]["MEX"]:
    nm = u["name"]
    if nm == "Distrito Federal":
      nm = "Ciudad de Mexico (Distrito Federal)" if yr >= 2016 else "Distrito Federal"
    elif nm == "Baja California" and yr < 1952:
      nm = "Territorio Norte de Baja California"
    elif nm == "Baja California Sur" and yr < 1974:
      nm = "Territorio Sur de Baja California"
    elif nm == "Quintana Roo" and yr < 1974:
      nm = "Territorio de Quintana Roo"
    ser = lookup_series(arg0_src, "Mexico", u["name"], {"mexico_inegi_1895_2020"})
    pop = log_interp(ser, yr) if ser else None
    units.append(make_unit(u["code"], nm, u["geom"], pop, "geoBoundaries MEX ADM1 & INEGI Censuses (1895-2020)", yr, "primary_hgis"))
  return units


def build_central_america_post1821_units(arg0_src, arg1_year):
  """Builds era-exact Central American divisions (1821..2026)."""
  yr = int(arg1_year)
  C = arg0_src["countries"]
  cam = arg0_src["enums"]["central_america_modern_1864_2024"]
  gb = arg0_src["gb_adm1"]
  units = []

  # 1821-1849 (1830, 1840): Federal Republic of Central America / Early Republics + British Honduras + Mosquitia + Panama
  if yr <= 1849:
    mosq_g = safe_clip(arg0_src["ohm_special"].get("mosquito_kingdom"), safe_union([C["Honduras"], C["Nicaragua"]]))
    bh_g = arg0_src["ohm_special"].get("british_honduras_early") or C["Belize"]
    ca_early_reg = arg0_src["enums"]["central_america_early_republic_1778_1940"]
    ca_early = [
      ("ca_gt", "Guatemala", C["Guatemala"], ca_early_reg["ca_early_guatemala"]["series"]),
      ("ca_sv", "El Salvador", C["El Salvador"], ca_early_reg["ca_early_el_salvador"]["series"]),
      ("ca_hn", "Honduras", safe_diff(C["Honduras"], mosq_g), ca_early_reg["ca_early_honduras"]["series"]),
      ("ca_ni", "Nicaragua", safe_diff(C["Nicaragua"], mosq_g), ca_early_reg["ca_early_nicaragua"]["series"]),
      ("ca_cr", "Costa Rica", C["Costa Rica"], ca_early_reg["ca_early_costa_rica"]["series"]),
      ("ca_pa", "Departamento del Istmo (Panama)", C["Panama"], ca_early_reg["ca_early_panama"]["series"]),
      ("ca_bz", "British Honduras Settlement", bh_g, ca_early_reg["ca_early_belize"]["series"]),
    ]
    for code, nm, g, ser in ca_early:
      units.append(make_unit(code, nm, g, log_interp(ser, yr), "OHM, Juarros/Jaen Suarez (1778) & Early National Censuses", yr, "primary_hgis", arg9_invariant=(code == "ca_gt")))
    if mosq_g is not None:
      units.append(make_unit("ca_mosq", "Mosquito Kingdom / Protectorate", mosq_g, None, "OHM Mosquito Kingdom (1740-1860)", yr, "primary_hgis"))
    return units

  # 1850-2026: Department / Province level per country with exact historical boundary splits
  # 1. Guatemala (22 depts; El Progreso created 1908 -> merged into Guatemala prior to 1908)
  gt_map = {u["norm"]: u for u in gb["GTM"]}
  for u in gb["GTM"]:
    if yr < 1908 and u["norm"] == "el progreso":
      continue
    g = u["geom"]
    if yr < 1908 and u["norm"] == "guatemala":
      g = safe_union([g, gt_map["el progreso"]["geom"]])
    ser = lookup_series(arg0_src, "Guatemala", u["name"], {"central_america_modern_1864_2024"})
    pop = log_interp(ser, yr) if (ser and yr >= 1890) else None
    units.append(make_unit(u["code"], u["name"], g, pop, "geoBoundaries GTM ADM1 & INE Guatemala Censuses", yr, "primary_hgis" if yr >= 1908 else "border_pool_reconstructed", arg9_invariant=(u["norm"] == "peten")))

  # 2. Belize (Colony 1850..1900 -> 6 districts 1910..2026)
  if yr <= 1900:
    bz_ser = arg0_src["enums"]["colonial_caribbean_bermuda_1655_1899"]["bz_colonial_19c"]["series"]
    units.append(make_unit("bz_col", "British Honduras", C["Belize"], log_interp(bz_ser, yr), "OHM & Colonial Office British Honduras Censuses", yr, "primary_hgis"))
  else:
    for u in gb["BLZ"]:
      ser = lookup_series(arg0_src, "Belize", u["name"], {"central_america_modern_1864_2024"})
      units.append(make_unit(u["code"], u["name"], u["geom"], log_interp(ser, yr) if ser else None, "geoBoundaries BLZ ADM1 & SIB Belize Censuses", yr, "primary_hgis"))

  # 3. El Salvador (14 departments; 1930-2024 censuses)
  for u in gb["SLV"]:
    ser = lookup_series(arg0_src, "El Salvador", u["name"], {"central_america_modern_1864_2024"})
    pop = log_interp(ser, yr) if (ser and yr >= 1890) else None
    units.append(make_unit(u["code"], u["name"], u["geom"], pop, "geoBoundaries SLV ADM1 & DIGESTYC/BCR Censuses", yr, "primary_hgis"))

  # 4. Honduras (18 depts; Gracias a Dios created 1957 -> merged into Colon pre-1957; Atlantida 1902 -> Colon)
  hn_map = {u["norm"]: u for u in gb["HND"]}
  for u in gb["HND"]:
    if yr < 1957 and u["norm"] == "gracias a dios":
      continue
    if yr < 1902 and u["norm"] == "atlantida":
      continue
    g = u["geom"]
    if u["norm"] == "colon":
      parts = [g]
      if yr < 1957:
        parts.append(hn_map["gracias a dios"]["geom"])
      if yr < 1902:
        parts.append(hn_map["atlantida"]["geom"])
      g = safe_union(parts)
    ser = lookup_series(arg0_src, "Honduras", u["name"], {"central_america_modern_1864_2024"})
    pop = log_interp(ser, yr) if (ser and yr >= 1880) else None
    units.append(make_unit(u["code"], u["name"], g, pop, "geoBoundaries HND ADM1 & INE Honduras Censuses", yr, "primary_hgis" if yr >= 1957 else "border_pool_reconstructed"))

  # 5. Nicaragua (15 depts + Zelaya pre-1986 vs RACCN/RACCS 1986+)
  ni_map = {u["norm"]: u for u in gb["NIC"]}
  raccn_n = "north carribean coast autonomous region"
  raccs_n = "south atlantic autonomous region"
  for u in gb["NIC"]:
    if yr < 1986 and u["norm"] in (raccn_n, raccs_n):
      continue
    if yr < 1949 and u["norm"] == "rio san juan":
      continue
    g = u["geom"]
    if yr < 1949 and u["norm"] == "chontales":
      g = safe_union([g, ni_map["rio san juan"]["geom"]])
    ser = lookup_series(arg0_src, "Nicaragua", u["name"], {"central_america_modern_1864_2024"})
    pop = log_interp(ser, yr) if (ser and yr >= 1900) else None
    units.append(make_unit(u["code"], u["name"], g, pop, "geoBoundaries NIC ADM1 & INIDE Nicaragua Censuses", yr, "primary_hgis"))
  if yr < 1986:
    zel_g = safe_union([ni_map[raccn_n]["geom"], ni_map[raccs_n]["geom"]])
    zel_raw = cam.get("ni_zelaya_historical_department_pre_1986", {}).get("series") or {}
    zel_ser = dict(zel_raw)
    if 1995 in cam.get("ni_atlantico_norte", {}).get("series", {}) and 1995 in cam.get("ni_atlantico_sur", {}).get("series", {}):
      zel_ser[1995] = cam["ni_atlantico_norte"]["series"][1995] + cam["ni_atlantico_sur"]["series"][1995]
    zel_nm = "Mosquito Reserve" if yr < 1894 else "Departamento de Zelaya"
    units.append(make_unit("ni_zelaya", zel_nm, zel_g, log_interp(zel_ser, yr) if (zel_ser and yr >= 1900) else None, "INIDE Historical Zelaya & 1995 RACCN+RACCS Anchor", yr, "primary_hgis"))

  # 6. Costa Rica (Limon split from Cartago 1870; 1864..2022 censuses)
  cr_map = {u["norm"]: u for u in gb["CRI"]}
  for u in gb["CRI"]:
    if yr < 1870 and u["norm"] == "provincia limon":
      continue
    g = u["geom"]
    if yr < 1870 and u["norm"] == "provincia cartago":
      g = safe_union([g, cr_map["provincia limon"]["geom"]])
    ser = lookup_series(arg0_src, "Costa Rica", u["name"], {"central_america_modern_1864_2024"})
    pop = log_interp(ser, yr) if ser else None
    units.append(make_unit(u["code"], u["name"], g, pop, "geoBoundaries CRI ADM1 & INEC Costa Rica Censuses", yr, "primary_hgis"))

  # 7. Panama:
  # - 1903..1979: Panama Canal Zone active
  # - < 2014: Panama Oeste merged into Provincia de Panama
  # - < 1983: Comarca Embera-Wounaan merged into Darien
  # - < 1997: Comarca Ngabe-Bugle merged back into Bocas del Toro/Chiriqui/Veraguas via PAN_ADM2 districts
  pan_map = {u["norm"]: u for u in gb["PAN"]}
  pcz_g = arg0_src["ohm_special"].get("panama_canal_zone") if (1903 <= yr <= 1979) else None

  # Reconstruct pre-1997 Ngabe-Bugle absorption cleanly by nearest-province centroid for its ADM2 districts
  ngb_g = pan_map["comarca ngabe bugle"]["geom"]
  ngb_to_bocas, ngb_to_chir, ngb_to_ver = [], [], []
  if yr < 1997:
    # Split Ngabe-Bugle geometry by district longitude/latitude into Bocas del Toro (NW), Chiriqui (SW), Veraguas (E)
    for pf in arg0_src["pan_adm2"]:
      g_d = repair_geom(shape(pf["geometry"]))
      if g_d is None or not g_d.intersects(ngb_g):
        continue
      ov = safe_clip(g_d, ngb_g)
      if ov is None or ov.area < 0.005:
        continue
      rp = ov.representative_point()
      if rp.x < -81.7 and rp.y >= 8.75:
        ngb_to_bocas.append(ov)
      elif rp.x < -81.65:
        ngb_to_chir.append(ov)
      else:
        ngb_to_ver.append(ov)

  for u in gb["PAN"]:
    nm_n = u["norm"]
    if yr < 2014 and nm_n == "provincia de panama oeste":
      continue
    if yr < 1983 and nm_n == "comarca embera wounaan":
      continue
    if yr < 1997 and nm_n == "comarca ngabe bugle":
      continue
    g = u["geom"]
    if yr < 2014 and nm_n == "provincia de panama":
      g = safe_union([g, pan_map["provincia de panama oeste"]["geom"]])
    if yr < 1983 and nm_n == "provincia de darien":
      g = safe_union([g, pan_map["comarca embera wounaan"]["geom"]])
    if yr < 1997:
      if nm_n == "provincia de bocas del toro" and ngb_to_bocas:
        g = safe_union([g] + ngb_to_bocas)
      elif nm_n == "provincia de chiriqui" and ngb_to_chir:
        g = safe_union([g] + ngb_to_chir)
      elif nm_n == "provincia de veraguas" and ngb_to_ver:
        g = safe_union([g] + ngb_to_ver)
    if pcz_g is not None:
      g = safe_diff(g, pcz_g)

    if nm_n == "provincia de panama" and yr < 2014:
      ser = sum_series([cam["pa_panama"]["series"], cam["pa_panama_oeste"]["series"]])
    else:
      ser = lookup_series(arg0_src, "Panama", u["name"], {"central_america_modern_1864_2024"})
    pop = log_interp(ser, yr) if (ser and yr >= 1900) else None
    units.append(make_unit(u["code"], u["name"], g, pop, "geoBoundaries PAN ADM1 & INEC Panama Censuses", yr, "primary_hgis" if yr >= 1997 else "border_pool_reconstructed"))

  if pcz_g is not None:
    pcz_ser = cam["pa_canal_zone"]["series"]
    units.append(make_unit("pa_canal_zone", "Panama Canal Zone", pcz_g, log_interp(pcz_ser, yr), "OHM Panama Canal Zone & US Census Bureau", yr, "primary_hgis"))

  return units


def build_caribbean_post1890_units(arg0_src, arg1_year):
  """Builds 1890..2026 Caribbean & Bermuda sub-administrative units with full island conservation."""
  yr = int(arg1_year)
  C = arg0_src["countries"]
  ISL = arg0_src["islands"]
  gb = arg0_src["gb_adm1"]
  gah = arg0_src["enums"]["greater_antilles_historic_1899_1979"]
  gam = arg0_src["enums"]["greater_antilles_modern_1935_2023"]
  lab = arg0_src["enums"]["lesser_antilles_bahamas_bermuda_1900_2025"]
  units = []

  # 1. Cuba: 6 historic provinces (<1976) -> 14 provinces + Isla (1976-2010) -> 15 + Isla (2011+)
  cub_map = {u["norm"]: u for u in gb["CUB"]}
  if yr < 1976:
    cu_1981_by_hist = {
      "cu_hist_pinar_del_rio": gam["cu_pinar_del_rio"]["series"][1981],
      "cu_hist_la_habana": (
        gam["cu_ciudad_de_la_habana"]["series"][1981]
        + gam["cu_la_habana_outer_province_pre_2011"]["series"][1981]
        + gam["cu_isla_de_la_juventud"]["series"][1981]
      ),
      "cu_hist_matanzas": gam["cu_matanzas"]["series"][1981],
      "cu_hist_las_villas": (
        gam["cu_villa_clara"]["series"][1981]
        + gam["cu_cienfuegos"]["series"][1981]
        + gam["cu_sancti_spiritus"]["series"][1981]
      ),
      "cu_hist_camaguey": (
        gam["cu_camaguey"]["series"][1981]
        + gam["cu_ciego_de_avila"]["series"][1981]
      ),
      "cu_hist_oriente": (
        gam["cu_las_tunas"]["series"][1981]
        + gam["cu_holguin"]["series"][1981]
        + gam["cu_granma"]["series"][1981]
        + gam["cu_santiago_de_cuba"]["series"][1981]
        + gam["cu_guantanamo"]["series"][1981]
      ),
    }
    cub_6 = [
      ("cu_hist_pr", "Pinar del Rio", cub_map["pinar del rio"]["geom"], "cu_hist_pinar_del_rio"),
      ("cu_hist_lh", "La Habana", safe_union([cub_map[k]["geom"] for k in ("havana", "artemisa", "mayabeque", "isle of youth")]), "cu_hist_la_habana"),
      ("cu_hist_mt", "Matanzas", cub_map["matanzas"]["geom"], "cu_hist_matanzas"),
      ("cu_hist_lv", "Las Villas", safe_union([cub_map[k]["geom"] for k in ("villa clara", "cienfuegos", "sancti spiritus")]), "cu_hist_las_villas"),
      ("cu_hist_cm", "Camaguey", safe_union([cub_map[k]["geom"] for k in ("camaguey", "ciego de avila")]), "cu_hist_camaguey"),
      ("cu_hist_or", "Oriente", safe_union([cub_map[k]["geom"] for k in ("las tunas", "holguin", "granma", "santiago de cuba", "guantanamo")]), "cu_hist_oriente"),
    ]
    for ck, cnm, cg, ek in cub_6:
      cu_ser = {**gah[ek]["series"], 1981: cu_1981_by_hist[ek]}
      units.append(make_unit(ck, cnm, cg, log_interp(cu_ser, yr), "US War Dept 1899 & ONEI Cuba Historic Censuses (1899-1981)", yr, "border_pool_reconstructed", arg7_is_island=True))
  else:
    for u in gb["CUB"]:
      if yr < 2011 and u["norm"] in ("artemisa", "mayabeque"):
        continue
      nm = u["name"]
      if u["norm"] == "havana":
        nm = "Ciudad de La Habana" if yr < 2011 else "La Habana"
      ser = lookup_series(arg0_src, "Cuba", u["name"], {"greater_antilles_modern_1935_2023"})
      units.append(make_unit(u["code"], nm, u["geom"], log_interp(ser, yr), "geoBoundaries CUB ADM1 & ONEI Cuba Censuses", yr, "primary_hgis", arg7_is_island=True))
    if yr < 2011:
      outer_lh = safe_union([cub_map["artemisa"]["geom"], cub_map["mayabeque"]["geom"]])
      ser_olh = gam["cu_la_habana_outer_province_pre_2011"]["series"]
      units.append(make_unit("cu_la_habana_outer", "La Habana (Outer Province)", outer_lh, log_interp(ser_olh, yr), "ONEI Cuba Censuses (1970-2002)", yr, "primary_hgis", arg7_is_island=True))

  # 2. Haiti: 5 historic depts (<1971) -> 9 depts (1971-2002) -> 10 depts (2003+)
  hti_map = {u["norm"]: u for u in gb["HTI"]}
  if yr < 1971:
    ht_5 = [
      ("ht5_no", "Nord-Ouest", hti_map["nord ouest department"]["geom"], "ht_hist_nord_ouest"),
      ("ht5_nd", "Nord", safe_union([hti_map["departement du nord"]["geom"], hti_map["nord est department"]["geom"]]), "ht_hist_nord"),
      ("ht5_ar", "Artibonite", safe_union([hti_map["artibonite department"]["geom"], hti_map["centre department"]["geom"]]), "ht_hist_l_artibonite"),
      ("ht5_ou", "Ouest", safe_union([hti_map["departement de l ouest"]["geom"], hti_map["departement du sud est"]["geom"]]), "ht_hist_ouest"),
      ("ht5_su", "Sud", safe_union([hti_map["sud department"]["geom"], hti_map["departement de la grande anse"]["geom"], hti_map["departement des nippes"]["geom"]]), "ht_hist_sud"),
    ]
    for hk, hnm, hg, ek in ht_5:
      ser = gah[ek]["series"]
      pop = log_interp(ser, yr) if yr >= 1945 else None
      units.append(make_unit(hk, hnm, hg, pop, "IHSI Haiti Historic Departments (1950-1971)", yr, "border_pool_reconstructed", arg7_is_island=True))
  else:
    for u in gb["HTI"]:
      if yr < 2003 and u["norm"] == "departement des nippes":
        continue
      g = u["geom"]
      if yr < 2003 and u["norm"] == "departement de la grande anse":
        g = safe_union([g, hti_map["departement des nippes"]["geom"]])
        ser = sum_series([gam["ht_grand_anse"]["series"], gam["ht_nippes"]["series"]])
      else:
        ser = lookup_series(arg0_src, "Haiti", u["name"], {"greater_antilles_modern_1935_2023"})
      units.append(make_unit(u["code"], u["name"], g, log_interp(ser, yr), "geoBoundaries HTI ADM1 & IHSI Haiti Censuses", yr, "primary_hgis", arg7_is_island=True))

  # 3. Dominican Republic: pre-1935 colony/1920 -> 32 provinces (pre-2001 Santo Domingo merged into Distrito Nacional)
  dom_map = {u["norm"]: u for u in gb["DOM"]}
  if yr < 1935:
    p_do = log_interp({1890: 420000.0, 1920: 894665.0, 1935: 1479417.0}, yr)
    units.append(make_unit("do_early", "Dominican Republic", C["Dominican Republic"], p_do, "ONE Dominican Republic 1920 Census", yr, "primary_hgis", arg7_is_island=True, arg9_invariant=True))
  else:
    for u in gb["DOM"]:
      if yr < 2001 and u["norm"] == "santo domingo":
        continue
      if yr < 2000 and u["norm"] == "san jose de ocoa":
        continue
      if yr < 1984 and u["norm"] == "hato mayor":
        continue
      if yr < 1982 and u["norm"] in ("monte plata", "monsenor nouel"):
        continue
      g = u["geom"]
      if yr < 2001 and u["norm"] == "distrito nacional":
        g = safe_union([g, dom_map["santo domingo"]["geom"]])
      if yr < 2000 and u["norm"] == "peravia":
        g = safe_union([g, dom_map["san jose de ocoa"]["geom"]])
      if yr < 1984 and u["norm"] == "el seybo":
        g = safe_union([g, dom_map["hato mayor"]["geom"]])
      if yr < 1982 and u["norm"] == "san cristobal":
        g = safe_union([g, dom_map["monte plata"]["geom"]])
      if yr < 1982 and u["norm"] == "la vega":
        g = safe_union([g, dom_map["monsenor nouel"]["geom"]])

      if yr < 2001 and u["norm"] == "distrito nacional":
        ser = gam["do_distrito_nacional_pre2001"]["series"]  # Pre-2001 combined DN + Santo Domingo!
      else:
        ser = lookup_series(arg0_src, "Dominican Republic", u["name"], {"greater_antilles_modern_1935_2023"})
      is_cs = (u["norm"] == "distrito nacional")
      units.append(make_unit(u["code"], u["name"], g, log_interp(ser, yr), "geoBoundaries DOM ADM1 & ONE Censuses", yr, "primary_hgis", arg7_is_island=True, arg8_is_city_state=is_cs))

  # 4. Puerto Rico: 7 historic 1899 Departments dissolved from PRI_ADM2 (1899..2026)
  for dnm, dg in sorted(arg0_src["pri_7_depts"].items()):
    ek = f"pr_dept_{norm_text(dnm).replace(' ', '_')}"
    ser = gah[ek]["series"]
    units.append(make_unit(ek, f"Departamento de {dnm}", dg, log_interp(ser, yr), "US War Dept 1899 & US Census Bureau Puerto Rico", yr, "primary_hgis", arg7_is_island=True))

  # 5. Jamaica: Island total (<1943) -> 14 parishes (1943+)
  if yr < 1943:
    jm_early = {1891: 639491.0, 1911: 831383.0, 1921: 858118.0, 1943: 1237063.0}
    units.append(make_unit("jm_early", "Colony of Jamaica", C["Jamaica"], log_interp(jm_early, yr), "STATIN Jamaica & Roberts (1957)", yr, "primary_hgis", arg7_is_island=True, arg9_invariant=True))
  else:
    for u in gb["JAM"]:
      ser = lookup_series(arg0_src, "Jamaica", u["name"], {"greater_antilles_modern_1935_2023"})
      units.append(make_unit(u["code"], u["name"], u["geom"], log_interp(ser, yr), "geoBoundaries JAM ADM1 & STATIN Jamaica Censuses", yr, "primary_hgis", arg7_is_island=True, arg8_is_city_state=(u["norm"] == "kingston")))

  # 6. The Bahamas: Archipelago total (<1980) -> 17 dissolved island groups matching NSI Bahamas censuses (1980+)
  if yr < 1980:
    bs_ser = {**arg0_src["enums"]["colonial_caribbean_bermuda_1655_1899"]["bs_colonial_total"]["series"], **lab["bs_national_1901_1970"]["series"]}
    units.append(make_unit("bs_early", "Bahamas", C["The Bahamas"], log_interp(bs_ser, yr), "NSI Bahamas Historical Censuses", yr, "primary_hgis", arg7_is_island=True, arg9_invariant=True))
  else:
    bhs_map = {u["norm"]: u["geom"] for u in gb["BHS"]}
    bhs_groups = [
      ("bs_abaco", "Abaco", ["north abaco", "central abaco", "south abaco", "hope town", "moore s island", "grand cay"], ["bs_abaco"]),
      ("bs_acklins", "Acklins", ["acklins"], ["bs_acklins"]),
      ("bs_andros", "Andros", ["north andros", "central andros", "south andros", "mangrove cay"], ["bs_andros"]),
      ("bs_berry", "Berry Islands", ["berry islands"], ["bs_berry_islands"]),
      ("bs_bimini", "Bimini", ["biminis"], ["bs_bimini"]),
      ("bs_cat", "Cat Island", ["cat island"], ["bs_cat_island"]),
      ("bs_crooked", "Crooked Island", ["crooked island"], ["bs_crooked_island_incl_long_cay"]),
      ("bs_eleuthera", "Eleuthera & Harbour Island", ["north eleuthera", "central eleuthera", "south eleuthera", "harbour island", "spanish wells"], ["bs_eleuthera", "bs_harbour_island", "bs_spanish_wells"]),
      ("bs_exuma", "Exuma and Cays", ["exuma", "black point"], ["bs_exuma_and_cays"]),
      ("bs_gb", "Grand Bahama", ["east grand bahama", "west grand bahama", "city of freeport"], ["bs_grand_bahama"]),
      ("bs_inagua", "Inagua", ["inagua"], ["bs_inagua"]),
      ("bs_long", "Long Island", ["long island"], ["bs_long_island"]),
      ("bs_mayaguana", "Mayaguana", ["mayaguana"], ["bs_mayaguana"]),
      ("bs_np", "New Providence", ["new providence"], ["bs_new_providence"]),
      ("bs_ragged", "Ragged Island", ["ragged island"], ["bs_ragged_islands"]),
      ("bs_rum", "Rum Cay", ["rum cay"], ["bs_rum_cay"]),
      ("bs_ss", "San Salvador", ["san salvador"], ["bs_san_salvador"]),
    ]
    for bk, bnm, g_keys, e_keys in bhs_groups:
      bg = safe_union([bhs_map.get(k) for k in g_keys])
      bser = sum_series([lab[ek]["series"] for ek in e_keys if ek in lab])
      if bg is not None:
        units.append(make_unit(bk, bnm, bg, log_interp(bser, yr), "geoBoundaries BHS ADM1 & NSI Bahamas Censuses", yr, "primary_hgis", arg7_is_island=True))

  # 7. Trinidad & Tobago: Colony total (<2000) -> 5 coherent regions (2000+, conserving Arima & Point Fortin!)
  if yr < 2000:
    tt_ser = lab["tt_national_1901_1990"]["series"]
    units.append(make_unit("tt_early", "Trinidad and Tobago", C["Trinidad and Tobago"], log_interp(tt_ser, yr), "CSO Trinidad and Tobago Censuses", yr, "primary_hgis", arg7_is_island=True, arg9_invariant=True))
  else:
    tto_map = {u["norm"]: u["geom"] for u in gb["TTO"]}
    tto_5 = [
      ("tt_nw", "North-West Trinidad", ["port of spain", "diego martin", "san juan laventille"], ["tt_port_of_spain", "tt_diego_martin", "tt_san_juan_laventille"]),
      ("tt_ne", "North-East Trinidad", ["tunapuna piarco", "sangre grande"], ["tt_tunapuna_piarco", "tt_arima", "tt_sangre_grande"]),
      ("tt_ce", "Central Trinidad", ["chaguanas", "couva tabaquite talparo"], ["tt_chaguanas", "tt_couva_tabaquite_talparo"]),
      ("tt_so", "South Trinidad", ["san fernando", "princes town", "rio claro mayaro", "penal debe", "siparia", "point fortin"], ["tt_san_fernando", "tt_princes_town", "tt_mayaro_rio_claro", "tt_penal_debe", "tt_siparia", "tt_point_fortin"]),
      ("tt_tb", "Tobago", ["tobago"], ["tt_tobago"]),
    ]
    for tk, tnm, g_keys, e_keys in tto_5:
      tg = safe_union([tto_map.get(k) for k in g_keys])
      tser = sum_series([lab[ek]["series"] for ek in e_keys if ek in lab])
      units.append(make_unit(tk, tnm, tg, log_interp(tser, yr), "geoBoundaries TTO ADM1 & CSO Censuses", yr, "primary_hgis", arg7_is_island=True))

  # 8. Netherlands Antilles (pre-1986 unified -> 1986 Aruba Status Aparte -> 2010 dissolution!)
  abw_ser = sum_series([lab[k]["series"] for k in lab if k.startswith("aw_") and k != "aw_aruba_total_1960_1981"])
  if 1960 not in abw_ser:
    abw_ser.update(lab["aw_aruba_total_1960_1981"]["series"])
  cuw_ser = lab["cw_curacao"]["series"]
  sxm_ser = lab["sx_sint_maarten"]["series"]
  maf_ser = lab["mf_saint_martin"]["series"]
  bon_ser = lab["bq_bonaire"]["series"]
  sss_ser = sum_series([lab["bq_sint_eustatius"]["series"], lab["bq_saba"]["series"]])

  if yr < 1986:
    na_g = safe_union([ISL["ABW"][0], ISL["CUW"][0], ISL["BES_BON"][0], ISL["BES_SSS"][0], ISL["SXM_MAF"][0]])
    na_ser = sum_series([abw_ser, cuw_ser, sxm_ser, bon_ser, sss_ser])
    na_ser[1863] = 32756.0
    units.append(make_unit("na_pre1986", "Netherlands Antilles (incl. Aruba)", na_g, log_interp(na_ser, yr), "CBS Netherlands Antilles Censuses", yr, "primary_hgis", arg7_is_island=True, arg9_invariant=True))
  elif yr < 2010:
    units.append(make_unit("aw_1986", "Aruba", ISL["ABW"][0], log_interp(abw_ser, yr), "CBS Aruba Censuses", yr, "primary_hgis", arg7_is_island=True, arg9_invariant=True))
    na_g = safe_union([ISL["CUW"][0], ISL["BES_BON"][0], ISL["BES_SSS"][0], ISL["SXM_MAF"][0]])
    na_ser = sum_series([cuw_ser, sxm_ser, bon_ser, sss_ser])
    units.append(make_unit("na_post1986", "Netherlands Antilles", na_g, log_interp(na_ser, yr), "CBS Netherlands Antilles Censuses", yr, "primary_hgis", arg7_is_island=True, arg9_invariant=True))
  else:
    units.append(make_unit("aw_2010", "Aruba", ISL["ABW"][0], log_interp(abw_ser, yr), "CBS Aruba Censuses", yr, "primary_hgis", arg7_is_island=True, arg9_invariant=True))
    units.append(make_unit("cw_2010", "Curacao", ISL["CUW"][0], log_interp(cuw_ser, yr), "CBS Curacao Censuses", yr, "primary_hgis", arg7_is_island=True, arg9_invariant=True))
    units.append(make_unit("bq_bon", "Bonaire (Caribbean Netherlands)", ISL["BES_BON"][0], log_interp(bon_ser, yr), "CBS Netherlands StatLine 83698ENG", yr, "primary_hgis", arg7_is_island=True, arg9_invariant=True))
    units.append(make_unit("bq_sss", "Sint Eustatius and Saba", ISL["BES_SSS"][0], log_interp(sss_ser, yr), "CBS Netherlands StatLine 83698ENG", yr, "primary_hgis", arg7_is_island=True, arg9_invariant=True))
    sxm_maf_ser = sum_series([sxm_ser, maf_ser])
    units.append(make_unit("sxm_maf", "Sint Maarten and Saint-Martin", ISL["SXM_MAF"][0], log_interp(sxm_maf_ser, yr), "STAT Sint Maarten & INSEE Saint-Martin", yr, "primary_hgis", arg7_is_island=True, arg9_invariant=True))

  # 9. Remaining Caribbean Micro-Islands & Bermuda (coherent island/territory units, 100% enumerated!)
  def island_series(arg0_prefix, arg1_extra_key=None):
    parts = [lab[k]["series"] for k in lab if k.startswith(arg0_prefix) and k != arg1_extra_key and "colony" not in k and "early" not in k and "total" not in k and "territory" not in k and "island_" not in k]
    s = sum_series(parts) if parts else {}
    if arg1_extra_key and arg1_extra_key in lab:
      for ky, kv in lab[arg1_extra_key]["series"].items():
        s.setdefault(ky, kv)
    return s

  micro_specs = [
    ("brb_isl", "Barbados", ISL["BRB"][0], island_series("bb_", "bb_island_total_extra")),
    ("bmu_isl", "Bermuda", ISL["BMU"][0], island_series("bm_", "bm_island_1901_1931")),
    ("glp_isl", "Guadeloupe", ISL["GLP"][0], sum_series([lab["gp_basse_terre"]["series"], lab["gp_pointe_a_pitre"]["series"]]) | lab["gp_1901_1961"]["series"]),
    ("mtq_isl", "Martinique", ISL["MTQ"][0], sum_series([lab[k]["series"] for k in ("mq_fort_de_france", "mq_le_marin", "mq_la_trinite", "mq_saint_pierre")]) | lab["mq_island_1901_1990"]["series"]),
    ("blm_isl", "Saint-Barthelemy", ISL["BLM"][0], lab["bl_saint_barthelemy"]["series"]),
    ("vir_stx", "Saint Croix (USVI)", ISL["VIR_STX"][0], lab["vi_saint_croix"]["series"]),
    ("vir_stt", "Saint Thomas and Saint John (USVI)", ISL["VIR_STT_STJ"][0], sum_series([lab["vi_saint_thomas"]["series"], lab["vi_saint_john"]["series"]])),
    ("vgb_isl", "British Virgin Islands", ISL["VGB"][0], island_series("vg_", "vg_territory_early")),
    ("aia_isl", "Anguilla", ISL["AIA"][0], island_series("ai_") | {1901: 3890.0, 1921: 4230.0, 1946: 5037.0, 1960: 5810.0}),
    ("atg_isl", "Antigua and Barbuda", ISL["ATG"][0], island_series("ag_", "ag_colony_1901_1921")),
    ("kna_isl", "Saint Kitts and Nevis", ISL["KNA"][0], island_series("kn_", "kn_colony_1901_1921")),
    ("msr_isl", "Montserrat", ISL["MSR"][0], lab["ms_territory_total"]["series"]),
    ("dma_isl", "Dominica", ISL["DMA"][0], island_series("dm_", "dm_colony_1901_1921")),
    ("lca_isl", "Saint Lucia", ISL["LCA"][0], island_series("lc_", "lc_colony_1901_1960")),
    ("vct_isl", "Saint Vincent and the Grenadines", ISL["VCT"][0], sum_series([lab[k]["series"] for k in ("vc_bridgetown", "vc_calliaqua", "vc_colonarie", "vc_georgetown", "vc_kingstown", "vc_marriaqua", "vc_northern_grenadines", "vc_sandy_bay", "vc_southern_grenadines", "vc_suburbs_of_kingstown", "vc_barrouallie_st_patrick", "vc_chateaubelair_st_david", "vc_layou_st_andrew")]) | lab["vc_colony_1901_1960"]["series"]),
    ("grd_isl", "Grenada", ISL["GRD"][0], island_series("gd_", "gd_colony_1901_1960")),
    ("cym_isl", "Cayman Islands", ISL["CYM"][0], island_series("ky_")),
    ("tca_isl", "Turks and Caicos Islands", ISL["TCA"][0], island_series("tc_", "tc_territory_early")),
  ]
  for mcode, mnm, mg, mser in micro_specs:
    if mg is not None:
      pop = log_interp(mser, yr) if mser else None
      units.append(make_unit(mcode, mnm, mg, pop, "geoBoundaries & National Caribbean Censuses", yr, "primary_hgis", arg7_is_island=True, arg9_invariant=True))

  return units


def get_regime_key(arg0_yr):
  """Groups years sharing identical polygon boundaries to reuse rasterised grids cleanly."""
  yr = int(arg0_yr)
  if yr <= 1700:
    return yr
  if yr <= 1739:
    return 1720
  if yr <= 1759:
    return 1750
  if yr <= 1784:
    return 1770
  if yr <= 1820:
    return 1790
  if yr <= 1835:
    return 1830
  if yr <= 1848:
    return 1840
  if yr <= 1849:
    return 1849
  if yr <= 1855:
    return 1850
  if yr <= 1857:
    return 1856
  if yr <= 1864:
    return 1860
  if yr <= 1868:
    return 1865
  if yr <= 1869:
    return 1869
  if yr <= 1879:
    return 1870
  if yr <= 1884:
    return 1880
  if yr <= 1889:
    return 1885
  if yr <= 1901:
    return 1890 if yr < 1900 else 1900
  if yr == 1902:
    return 1902
  if yr <= 1907:
    return 1903
  if yr <= 1916:
    return 1908
  if yr <= 1942:
    return 1920
  if yr <= 1948:
    return 1943
  if yr <= 1956:
    return 1950
  if yr <= 1970:
    return 1957
  if yr <= 1975:
    return 1971
  if yr <= 1979:
    return 1976
  if yr <= 1982:
    return 1980
  if yr <= 1985:
    return 1983
  if yr <= 1996:
    return 1986
  if yr <= 1999:
    return 1997
  if yr <= 2002:
    return 2000
  if yr <= 2009:
    return 2003
  if yr <= 2010:
    return 2010
  if yr <= 2013:
    return 2011
  return 2014


def build_units_for_year(arg0_src, arg1_year):
  """Constructs full unit list and sources for one attested HYDE year."""
  yr = int(arg1_year)
  if yr <= 1500:
    return build_precolumbian_units(arg0_src, yr)

  if yr <= 1820:
    main_u = build_colonial_mainland_units(arg0_src, yr)
    car_u = build_colonial_caribbean(arg0_src, yr, arg2_unified_hisp=(yr <= 1650))
    units = [u for u in (main_u + car_u) if u.get("geometry") is not None and not u["geometry"].is_empty]
    assign_non_colliding_ids(units)
    sources = [
      "HGIS de las Indias (Stangl 2019)" if yr >= 1700 else "OpenHistoricalMap & HGIS de las Indias",
      "Revillagigedo 1793 / Humboldt 1811 / Guatemala 1778 / Caribbean Colonial Censuses",
    ]
    return units, sources

  mx_u = build_mexico_post1821_units(arg0_src, yr)
  ca_u = build_central_america_post1821_units(arg0_src, yr)
  if yr <= 1889:
    car_u = build_colonial_caribbean(arg0_src, yr, arg2_unified_hisp=False)
  else:
    car_u = build_caribbean_post1890_units(arg0_src, yr)

  units = [u for u in (mx_u + ca_u + car_u) if u.get("geometry") is not None and not u["geometry"].is_empty]
  assign_non_colliding_ids(units)
  sources = [
    "OpenHistoricalMap & Academic Mexico HGIS (Bexar 1824 / Lurtz 1900)" if yr <= 1916 else "geoBoundaries ADM1/ADM2 & OpenHistoricalMap",
    "INEGI Mexico / Central American & Caribbean National Statistical Institutes",
  ]
  return units, sources


def main():
  RASTER_DIR.mkdir(parents=True, exist_ok=True)
  QA_DIR.mkdir(parents=True, exist_ok=True)

  # 1. Purge old rasters & QA visuals cleanly
  for p in list(RASTER_DIR.glob("subadmin_*")):
    p.unlink()
  for p in list(QA_DIR.glob("*.png")):
    p.unlink()

  # 2. Write skipped years JSON across all 219 canonical HYDE years (-10000..2026)
  all_hyde = vsu.get_canonical_hyde_years()
  skipped_rows = []
  active_years = []
  for y in all_hyde:
    if y <= -600:
      skipped_rows.append({
        "year": int(y),
        "reason": "Pre-state Archaic and Early/Middle Formative Mesoamerican & Caribbean horizons prior to attested Olmec, Zapotec, and Maya territorial polities (-500 BCE onward).",
        "attested_earliest_year": -500,
      })
    else:
      active_years.append(y)

  skip_path = vsu.write_skipped_years_json(str(SUBADMIN_DIR), "JAGUAR", skipped_rows)
  print(f"[2] Wrote {len(skipped_rows)} skipped years -> {skip_path} (active={len(active_years)})", flush=True)

  src = load_all_sources()
  domain_mask = src["domain_mask"]
  grid_cache = {}
  qa_years = (
    {y for y in active_years if y <= 1700 and y % 100 == 0}
    | {y for y in active_years if 1710 <= y <= 1950 and y % 10 == 0}
    | {1960, 1975, 1985, 2000, 2001, 2010, 2014, 2020, 2026}
  )

  print(f"[3] Rasterising {len(active_years)} attested HYDE years...", flush=True)
  sample_audit = {}
  audit_years = {-500, 0, 1200, 1500, 1600, 1700, 1750, 1790, 1810, 1830, 1850, 1870, 1900, 1930, 1950, 1975, 1985, 2000, 2001, 2010, 2020, 2026}
  for yr in active_years:
    units, sources = build_units_for_year(src, yr)
    rname = get_regime_key(yr)
    rkey = (rname, tuple((int(u["id"]), u["code"]) for u in units))
    if rkey not in grid_cache:
      id_grid = vsu.rasterise_geometries_vectorised(
        units, domain_mask, arg2_min_non_island_px=4, arg3_max_hole_px=80
      )
      id_grid = vsu.fill_interior_land_holes(id_grid, domain_mask, arg2_max_hole_px=80)
      id_grid = absorb_sliver_pixels(id_grid, units, arg2_min_px=4)
      id_grid[~domain_mask] = 0
      grid_cache[rkey] = id_grid
    else:
      id_grid = grid_cache[rkey]

    extra_meta = None
    if yr <= 1500 or np.any(domain_mask & (id_grid == 0)):
      extra_meta = {
        "has_unadministered_interior": True,
        "unadministered_interior_note": "Unadministered Pre-Columbian frontier zones, decorative map margins, and sparsely inhabited tracts preserved strictly as uid=0.",
      }
    png_path = RASTER_DIR / f"subadmin_id_{yr}.png"
    meta_path = RASTER_DIR / f"subadmin_meta_{yr}.json"
    meta = vsu.write_subadmin_raster_and_meta(
      id_grid, units, str(png_path), str(meta_path), "JAGUAR", yr, sources, arg7_extra=extra_meta
    )

    if yr in audit_years:
      enum_u = sum(1 for u in meta["units"] if u.get("population") is not None)
      tot_u = sum(float(u["population"]) for u in meta["units"] if u.get("population") is not None)
      sample_audit[str(yr)] = {
        "schema_version": "3.0_attested_subadmin",
        "snapshot_year": int(yr),
        "active_units": int(meta["unit_count"]),
        "enumerated_units": int(enum_u),
        "null_units": int(meta["unit_count"]) - int(enum_u),
        "total_enumerated_pop": round(tot_u, 2),
        "raster_land_px": int(sum(int(u["pixel_count"]) for u in meta["units"])),
      }

    if yr in qa_years:
      qa_out = QA_DIR / f"qa_jaguar_{yr}.png"
      vsu.render_subadmin_qa_visual("JAGUAR", yr, str(png_path), str(meta_path), str(qa_out))
      tot_pop = sum(float(u["population"]) for u in meta["units"] if u.get("population") is not None)
      enum_n = sum(1 for u in meta["units"] if u.get("population") is not None)
      print(
        f"  [QA {yr:5d}] units={meta['unit_count']:3d} (enum={enum_n:3d}) | pop={tot_pop:14,.0f} | regime={rname}",
        flush=True,
      )

  audit_out = SUBADMIN_DIR / "subadmin_mass_conservation_audit.json"
  with open(audit_out, "w", encoding="utf-8") as fh:
    json.dump({
      "project": "JAGUAR",
      "schema_version": "3.0_attested_subadmin",
      "active_hyde_years": len(active_years),
      "skipped_hyde_years": len(skipped_rows),
      "sample_years": sample_audit,
    }, fh, ensure_ascii=False, indent=2)

  print(f"[4] Completed {len(active_years)} rasters + {len(skipped_rows)} skipped = {len(all_hyde)} HYDE years.", flush=True)


if __name__ == "__main__":
  main()
