"""Builds contemporaneous, historically attested sub-administrative HGIS rasters
(`subadmin_id_<year>.png`, 4320x2160 rgb24_big_endian), `subadmin_meta_<year>.json`
(`schema_version: "3.0_attested_subadmin"`), `subadmin_skipped_years.json`, and
dual-panel QA visuals for Operation Viscount macro-region PRETA across all 219
canonical HYDE years (-10000..2026).

Primary Sources:
  - OpenHistoricalMap (OHM) South America admin boundaries (Inca 1438-1533,
    Bolivia 1826-1938, Paraguay 1906/1945/1973, Guyana 1838-1958, Brazil 1809-1988)
  - Werner Stangl HGIS de las Indias (1701-1808): `the_geom.gpkg` + `demografia_territorios.gpkg`
  - IBGE / IPEA `geobr` Evolucao da Divisao Territorial do Brasil (1872-1991)
  - IBGE Censo Geral do Imperio (1872), SIDRA Table 1286 (1872-2010), SIDRA 4709 (2022)
  - INE Bolivia (1831-2024), INE Paraguay (1950-2022), BoS Guyana (1946-2021),
    ABS Suriname (1921-2012), INSEE French Guiana (1891-2023)
  - geoBoundaries ADM1/ADM2 (BRA, BOL, PRY, GUY, SUR) & INSEE GUF communes
  - SVEA `atlas_dejure` / `atlas_defacto` (strictly z = 1 / border-pool reconstruction)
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

import matplotlib
matplotlib.use("Agg")
import matplotlib.pyplot as plt
import numpy as np
from PIL import Image
from scipy.spatial import cKDTree
from shapely import wkb
from shapely.geometry import MultiPolygon, Polygon, box, shape
from shapely.ops import unary_union
from shapely.validation import make_valid

SCRIPT_DIR = pathlib.Path(__file__).resolve().parent
PRETA_DIR = SCRIPT_DIR.parents[1]
POP_REG_DIR = PRETA_DIR.parent
SVEA_ROOT = POP_REG_DIR.parents[2]

sys.path.insert(0, str(POP_REG_DIR / "_shared"))
import viscount_subadmin_utils as vsu

sys.stdout.reconfigure(encoding="utf-8")

SUBADMIN_DIR = PRETA_DIR / "_shared/subadmin_hgis"
RAW_DIR = SUBADMIN_DIR / "raw_sources"
RASTER_DIR = SUBADMIN_DIR / "rasters"
QA_DIR = SUBADMIN_DIR / "qa_visuals"

PRETA_DOMAIN_PNG = PRETA_DIR / "_shared/sites_preta_amazon_brazil/config/preta_domain_mask.png"
QUIPU_RAW_DIR = POP_REG_DIR / "QUIPU/_shared/subadmin_hgis/raw_sources"
QUIPU_PARSED_DIR = POP_REG_DIR / "QUIPU/_shared/subadmin_hgis/parsed"

OHM_SA_PATH = QUIPU_RAW_DIR / "ohm_sa_admin.geojson"
HGIS_GEOM_GPKG = QUIPU_RAW_DIR / "hgis_indias/the_geom.gpkg"
HGIS_DEMO_GPKG = QUIPU_RAW_DIR / "hgis_indias/demografia_territorios.gpkg"
ATLAS_DEJURE_CACHE = QUIPU_PARSED_DIR / "atlas_dejure_quipu_cache.json"
ATLAS_DEFACTO_CACHE = QUIPU_PARSED_DIR / "atlas_defacto_quipu_cache.json"

GEOBR_DIR = RAW_DIR / "geobr_states"
GB_DIR = RAW_DIR / "geoboundaries"
BOL_GB_ADM1 = QUIPU_RAW_DIR / "geoboundaries/BOL_ADM1.geojson"
GUF_COMMUNES_JSON = RAW_DIR / "guf_communes.geojson"
SIDRA_1286_JSON = RAW_DIR / "ibge_sidra_1286_all.json"
SIDRA_2022_JSON = PRETA_DIR / "_shared/census_ingest/ibge_sidra_pop_2022.json"
CENSO_1872_CSV = PRETA_DIR / "_shared/census_ingest/brazil_censo_1872.csv"
BRAZIL_CH_JSON5 = PRETA_DIR / "3.post_independence/1.brazil_after_independence/brazil_after_independence.json5"
COLONIAL_BRA_CH_JSON5 = PRETA_DIR / "2.colonial/1.colonial_brazil/colonial_brazil.json5"
COLONIAL_GUYANA_JSON5 = PRETA_DIR / "2.colonial/2.colonial_guyana/colonial_guyana.json5"
BOLIVIA_CH_JSON5 = PRETA_DIR / "3.post_independence/2.bolivia_after_independence/bolivia_after_independence.json5"
PARAGUAY_CH_JSON5 = PRETA_DIR / "3.post_independence/3.paraguay_after_independence/paraguay_after_independence.json5"
GUIANAS_CH_JSON5 = PRETA_DIR / "3.post_independence/4.guianas_post_1815/guianas_post_1815.json5"
NE10_ADM0_PATH = POP_REG_DIR / "_shared/_gis_cache/ne_10m_admin_0_countries.geojson"

PRETA_BBOX = box(-81.5, -34.5, -34.0, 9.2)
EARLIEST_ATTESTED_YEAR = 1500


def load_json5(arg0_path):
  """Loads JSON5 safely by stripping line comments and trailing commas."""
  with open(arg0_path, "r", encoding="utf-8") as fh:
    txt = fh.read()
  txt = re.sub(r"//.*", "", txt)
  txt = re.sub(r",\s*([}\]])", r"\1", txt)
  return json.loads(txt)


def fill_small_mask_pinholes(arg0_mask, arg1_max_px=30):
  """Fills tiny enclosed inland reservoir/river pinholes (<= arg1_max_px) while preserving natural lakes."""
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


def strip_small_interiors(arg0_geom, arg1_max_deg2=0.15):
  """Strips tiny interior reservoir rings from polygon geometries cleanly."""
  from shapely.geometry import MultiPolygon, Polygon
  g = repair_geom(arg0_geom)
  if g is None:
    return None
  polys = [g] if g.geom_type == "Polygon" else list(g.geoms)
  cleaned = []
  for p in polys:
    keep_rings = [r for r in p.interiors if Polygon(r).area > arg1_max_deg2]
    cleaned.append(Polygon(p.exterior, keep_rings))
  return repair_geom(cleaned[0] if len(cleaned) == 1 else MultiPolygon(cleaned))


def norm_text(arg0_s):
  """Normalises text to lowercase ASCII for reliable matching."""
  s = unicodedata.normalize("NFKD", str(arg0_s or "")).encode("ascii", "ignore").decode("ascii")
  return re.sub(r"\s+", " ", s.lower()).strip()


def repair_geom(arg0_g):
  """Repairs topology and strips non-polygonal members."""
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
  return repair_geom(unary_union(gs))


def safe_clip(arg0_g, arg1_mask):
  """Clips geometry safely to mask geometry."""
  if arg0_g is None or arg1_mask is None:
    return None
  try:
    out = arg0_g.intersection(arg1_mask)
    return repair_geom(out)
  except Exception:
    g0, g1 = repair_geom(arg0_g), repair_geom(arg1_mask)
    if g0 is None or g1 is None:
      return None
    return repair_geom(g0.intersection(g1))


def parse_gpkg_wkb(arg0_blob):
  """Parses GeoPackage WKB geometry blobs."""
  if not arg0_blob or len(arg0_blob) < 12:
    return None
  eb = {0: 0, 1: 32, 2: 48, 3: 48, 4: 64}.get((arg0_blob[3] >> 1) & 0x07, 0)
  try:
    return repair_geom(wkb.loads(arg0_blob[8 + eb:]))
  except Exception:
    return None


def parse_date_float(arg0_str, arg1_default):
  """Parses ISO date string (`YYYY` or `YYYY-MM-DD`) into decimal year."""
  s = str(arg0_str or "").strip()
  if not s:
    return float(arg1_default)
  m = re.match(r"^(-?\d{1,4})(?:-(\d{1,2}))?(?:-(\d{1,2}))?", s)
  if not m:
    return float(arg1_default)
  yr = int(m.group(1))
  mo = int(m.group(2)) if m.group(2) else 1
  dy = int(m.group(3)) if m.group(3) else 1
  return float(yr) + (mo - 1) / 12.0 + (dy - 1) / 365.25


def log_interp(arg0_series, arg1_year):
  """Log-linear interpolation across attested benchmark `{year: pop}` points."""
  pts = sorted((int(k), float(v)) for k, v in arg0_series.items() if v is not None and float(v) > 0)
  if not pts:
    return None
  yr = float(arg1_year)
  if yr <= pts[0][0]:
    return pts[0][1]
  if yr >= pts[-1][0]:
    return pts[-1][1]
  for i in range(len(pts) - 1):
    y0, v0 = pts[i]
    y1, v1 = pts[i + 1]
    if y0 <= yr <= y1:
      if y1 == y0:
        return v0
      t = (yr - y0) / float(y1 - y0)
      return math.exp(math.log(v0) * (1.0 - t) + math.log(v1) * t)
  return pts[-1][1]


def load_geobr_year(arg0_year):
  """Loads IBGE geobr historical state GeoPackage for `arg0_year`."""
  fp = GEOBR_DIR / f"ststate_{arg0_year}.gpkg"
  con = sqlite3.connect(str(fp))
  cur = con.cursor()
  tbl = [
    x[0] for x in cur.execute("SELECT name FROM sqlite_master WHERE type='table'").fetchall()
    if not x[0].startswith(("gpkg_", "rtree_", "sqlite_"))
  ][0]
  cols = [c[1] for c in cur.execute(f"PRAGMA table_info({tbl})").fetchall()]
  nm_col = [c for c in cols if "name" in c.lower()][0]
  out = {}
  for nm, blob in cur.execute(f"SELECT {nm_col}, geom FROM {tbl}").fetchall():
    g = parse_gpkg_wkb(blob)
    if g is None:
      continue
    key = str(nm).strip()
    out[key] = safe_union([out[key], g]) if key in out else g
  con.close()
  return out


def load_geojson_units(arg0_path, arg1_name_prop="shapeName"):
  """Loads polygons grouped by `arg1_name_prop` from a GeoJSON file."""
  with open(arg0_path, "r", encoding="utf-8") as fh:
    gj = json.load(fh)
  out = {}
  for ft in gj.get("features", []):
    p = ft.get("properties") or {}
    nm = str(p.get(arg1_name_prop) or "").strip()
    g = repair_geom(shape(ft["geometry"])) if ft.get("geometry") else None
    if g is not None and nm:
      out[nm] = safe_union([out[nm], g]) if nm in out else g
  return out


def load_all_sources():
  """Loads all cached historical GIS and demographic datasets into memory."""
  print("[1] Loading PRETA HGIS sources & enumerations...", flush=True)
  src = {}

  # 1. Domain land masks (full PRETA mask vs post-independence 6-country mask)
  land_mask_full = fill_small_mask_pinholes(
    vsu.load_domain_land_mask(str(SVEA_ROOT), str(PRETA_DOMAIN_PNG)), arg1_max_px=30
  )
  ne_countries = load_geojson_units(NE10_ADM0_PATH, "ADM0_A3")

  # 2. Modern geoBoundaries ADM1 + SUR ADM2 + GUF communes
  src["bra_adm1"] = {k: strip_small_interiors(v) for k, v in load_geojson_units(GB_DIR / "BRA_ADM1.geojson").items()}
  src["bol_adm1"] = load_geojson_units(BOL_GB_ADM1)
  src["pry_adm1"] = load_geojson_units(GB_DIR / "PRY_ADM1.geojson")
  src["guy_adm1"] = load_geojson_units(GB_DIR / "GUY_ADM1.geojson")
  src["guy_adm2"] = load_geojson_units(GB_DIR / "GUY_ADM2.geojson")
  src["sur_adm1"] = load_geojson_units(GB_DIR / "SUR_ADM1.geojson")
  src["sur_adm2"] = load_geojson_units(GB_DIR / "SUR_ADM2.geojson")
  with open(GUF_COMMUNES_JSON, "r", encoding="utf-8") as fh:
    guf_gj = json.load(fh)
  src["guf_communes"] = {
    str(ft["properties"]["code"]): (
      str(ft["properties"]["nom"]),
      repair_geom(shape(ft["geometry"])),
    )
    for ft in guf_gj.get("features", [])
    if ft.get("geometry")
  }

  guf_union = safe_union([g for _, g in src["guf_communes"].values()])
  post_country_union = safe_union([
    ne_countries["BRA"], ne_countries["BOL"], ne_countries["PRY"],
    ne_countries["GUY"], ne_countries["SUR"], guf_union,
  ])
  src["ne_countries"] = ne_countries
  src["post_country_union"] = post_country_union
  src["land_mask_full"] = land_mask_full

  # Rasterise post_country_union onto grid & intersect with land_mask_full
  post_grid = vsu.rasterise_geometries_vectorised(
    [{"id": 1, "geometry": post_country_union}], land_mask_full, arg2_min_non_island_px=1
  )
  src["land_mask_post"] = fill_small_mask_pinholes(land_mask_full & (post_grid > 0), arg1_max_px=30)

  # Pre-Columbian 1500 PRETA core frontier mask (Bolivia/Brazil/Paraguay inside PRETA, excluding QUIPU Peru/Ecuador/Colombia/Chile/Argentina)
  bol_bra_pry_union = safe_union([ne_countries["BOL"], ne_countries["BRA"], ne_countries["PRY"]])
  src["bol_bra_pry_union"] = bol_bra_pry_union
  bbp_grid = vsu.rasterise_geometries_vectorised(
    [{"id": 1, "geometry": bol_bra_pry_union}], land_mask_full, arg2_min_non_island_px=1
  )
  src["land_mask_1500"] = fill_small_mask_pinholes(land_mask_full & (bbp_grid > 0), arg1_max_px=30)

  # 3. IBGE geobr historical states (1872..1991)
  src["geobr"] = {
    y: load_geobr_year(y)
    for y in [1872, 1900, 1911, 1920, 1933, 1940, 1950, 1960, 1970, 1980, 1991]
  }

  # 4. OHM South America admin_level=4 features intersecting PRETA (cached for fast re-runs)
  ohm_cache_path = RAW_DIR / "ohm_preta_al4_cache.geojson"
  ohm_feats = []
  if ohm_cache_path.exists():
    with open(ohm_cache_path, "r", encoding="utf-8") as fh:
      ohm_gj = json.load(fh)
    for ft in ohm_gj.get("features", []):
      p = ft["properties"]
      ohm_feats.append({
        "al": str(p["al"]),
        "name": str(p["name"]),
        "y0": float(p["y0"]),
        "y1": float(p["y1"]),
        "geom": repair_geom(shape(ft["geometry"])),
      })
  else:
    with open(OHM_SA_PATH, "r", encoding="utf-8") as fh:
      ohm_gj = json.load(fh)
    cache_feats = []
    from shapely.geometry import mapping as shp_mapping
    for ft in ohm_gj.get("features", []):
      p = ft.get("properties") or {}
      al = str(p.get("admin_level") or "")
      if al != "4":
        continue
      g_raw = shape(ft["geometry"]) if ft.get("geometry") else None
      if g_raw is None or not g_raw.intersects(PRETA_BBOX):
        continue
      g = safe_clip(g_raw, PRETA_BBOX)
      if g is None or g.area < 0.002:
        continue
      nm = str(p.get("name:en") or p.get("name") or "").strip()
      if not nm:
        continue
      y0 = parse_date_float(p.get("start_date"), -99999)
      y1 = parse_date_float(p.get("end_date"), 99999)
      ohm_feats.append({"al": al, "name": nm, "y0": y0, "y1": y1, "geom": g})
      cache_feats.append({
        "type": "Feature",
        "properties": {"al": al, "name": nm, "y0": y0, "y1": y1},
        "geometry": shp_mapping(g),
      })
    RAW_DIR.mkdir(parents=True, exist_ok=True)
    with open(ohm_cache_path, "w", encoding="utf-8") as fh:
      json.dump({"type": "FeatureCollection", "features": cache_feats}, fh)
  src["ohm"] = ohm_feats

  # 5. Werner Stangl HGIS de las Indias (the_geom.gpkg LCG)
  hgis_provs = {}
  hgis_ext = {}
  con = sqlite3.connect(str(HGIS_GEOM_GPKG))
  for reg, prov, nm, blob in con.execute("SELECT Region, Province_1, Name, geom FROM LCG").fetchall():
    if reg in ("CHA", "RPL", "QUI", "NGR", "PER"):
      g = safe_clip(parse_gpkg_wkb(blob), PRETA_BBOX)
      if g is not None and g.area > 0.002:
        key = (str(reg), str(prov or reg))
        hgis_provs[key] = safe_union([hgis_provs[key], g]) if key in hgis_provs else g
    elif reg == "EXT" and prov in ("Brasil", "Guayana"):
      g = safe_clip(parse_gpkg_wkb(blob), PRETA_BBOX)
      if g is not None and g.area > 0.002:
        hgis_ext[(str(prov), str(nm))] = g
  con.close()
  src["hgis_provs"] = hgis_provs
  src["hgis_ext"] = hgis_ext

  # Compute exact unclipped pixel-grid count of each HGIS province (for post-clip fraction scaling)
  hgis_tot_px = {}
  lon_centers = -180.0 + (np.arange(vsu.GRID_W) + 0.5) * (360.0 / vsu.GRID_W)
  lat_centers = 90.0 - (np.arange(vsu.GRID_H) + 0.5) * (180.0 / vsu.GRID_H)
  from shapely import contains_xy
  for key, g in hgis_provs.items():
    minx, miny, maxx, maxy = g.bounds
    c0 = max(0, int(math.floor((minx + 180.0) * vsu.GRID_W / 360.0)) - 1)
    c1 = min(vsu.GRID_W, int(math.ceil((maxx + 180.0) * vsu.GRID_W / 360.0)) + 1)
    r0 = max(0, int(math.floor((90.0 - maxy) * vsu.GRID_H / 180.0)) - 1)
    r1 = min(vsu.GRID_H, int(math.ceil((90.0 - miny) * vsu.GRID_H / 180.0)) + 1)
    if c1 > c0 and r1 > r0:
      gx, gy = np.meshgrid(lon_centers[c0:c1], lat_centers[r0:r1])
      hit = contains_xy(g, gx, gy)
      hgis_tot_px[key] = int(np.sum(hit))
    else:
      hgis_tot_px[key] = 0
  src["hgis_tot_px"] = hgis_tot_px
  src["lon_centers"] = lon_centers
  src["lat_centers"] = lat_centers

  # 6. Naissance border-pool cache (only 1700 Portugal extent needed for pre-Madrid frontier)
  with open(ATLAS_DEJURE_CACHE, "r", encoding="utf-8") as fh:
    dj_raw = json.load(fh)
  src["atlas_dejure"] = {
    1700: [
      {"name": r.get("name", ""), "geom": safe_clip(shape(r["geometry"]), PRETA_BBOX)}
      for r in dj_raw.get("1700", [])
      if "Portugal" in str(r.get("name", ""))
    ]
  }

  # 7. Enumerations: IBGE SIDRA 1286 + SIDRA 2022 + Brazil/Bolivia/Paraguay/Guianas chapter series
  src["enums"] = build_enumeration_tables()
  print(
    f"  Loaded: geobr={len(src['geobr'])} yrs, ohm={len(ohm_feats)} feats, "
    f"hgis_provs={len(hgis_provs)}, domain_px_full={int(land_mask_full.sum()):,}, "
    f"domain_px_post={int(src['land_mask_post'].sum()):,}",
    flush=True,
  )
  return src


def build_enumeration_tables():
  """Compiles verified primary-census & academic enumeration tables per region/jurisdiction."""
  enums = {}

  # --- Brazil 1872-2026 from IBGE SIDRA 1286 + SIDRA 2022 + 2026 IBGE projections ---
  with open(SIDRA_1286_JSON, "r", encoding="utf-8") as fh:
    s1286 = json.load(fh)
  bra_uf = {}
  for row in s1286[1:]:
    if row.get("D2C") != "606":
      continue
    val = str(row.get("V") or "")
    if val in ("-", "...", ""):
      continue
    uf = str(row.get("D1N") or "").strip()
    yr = int(row["D3C"])
    bra_uf.setdefault(uf, {})[yr] = float(val)

  with open(SIDRA_2022_JSON, "r", encoding="utf-8") as fh:
    s2022 = json.load(fh)
  # Aggregate 2022 municipalities by UF prefix code (2-digit D1C prefix)
  uf_code_to_name = {
    "11": "Rondônia", "12": "Acre", "13": "Amazonas", "14": "Roraima", "15": "Pará",
    "16": "Amapá", "17": "Tocantins", "21": "Maranhão", "22": "Piauí", "23": "Ceará",
    "24": "Rio Grande do Norte", "25": "Paraíba", "26": "Pernambuco", "27": "Alagoas",
    "28": "Sergipe", "29": "Bahia", "31": "Minas Gerais", "32": "Espírito Santo",
    "33": "Rio de Janeiro", "35": "São Paulo", "41": "Paraná", "42": "Santa Catarina",
    "43": "Rio Grande do Sul", "50": "Mato Grosso do Sul", "51": "Mato Grosso",
    "52": "Goiás", "53": "Distrito Federal",
  }
  for row in s2022[1:]:
    mc = str(row.get("D1C") or "")
    v = str(row.get("V") or "")
    if len(mc) == 7 and v not in ("-", "...", ""):
      ufn = uf_code_to_name.get(mc[:2])
      if ufn:
        bra_uf[ufn][2022] = bra_uf[ufn].get(2022, 0.0) + float(v)

  bra_ch = load_json5(BRAZIL_CH_JSON5)
  for _, reg in bra_ch["regions"].items():
    ufn = reg["name"]
    if ufn in bra_uf:
      if "1822" in reg["population"]:
        bra_uf[ufn][1822] = float(reg["population"]["1822"])
      if "1850" in reg["population"]:
        bra_uf[ufn][1850] = float(reg["population"]["1850"])
      if "2026" in reg["population"]:
        bra_uf[ufn][2026] = float(reg["population"]["2026"])

  # Colonial Brazil (1750-1822) per-province canonical trajectories:
  # Anchored to Alden (1963) 1776 captaincy counts, Santa Apolonia (1798) / colonial_brazil.json5 ratios,
  # Veloso de Oliveira (1819) bishopric/captaincy counts, and 1822 IBGE/Balbi benchmarks.
  col_bra_ch = load_json5(COLONIAL_BRA_CH_JSON5)
  col_regs = col_bra_ch["regions"]

  def scale_cap(arg0_v1822, arg1_v1776, arg2_reg_key):
    rpop = col_regs[arg2_reg_key]["population"]
    v1750 = arg1_v1776 * (rpop["1750"] / rpop["1776"])
    # 1800 interpolated between 1776 and 1819 guided by macro growth rate
    v1819 = round(arg0_v1822 * 0.94)
    t_00 = (rpop["1800"] - rpop["1776"]) / max(1.0, (rpop["1819"] - rpop["1776"]))
    v1800 = arg1_v1776 * ((v1819 / max(1.0, arg1_v1776)) ** max(0.0, min(1.0, t_00)))
    return {1750: round(v1750), 1776: round(arg1_v1776), 1800: round(v1800), 1819: round(v1819), 1822: round(arg0_v1822)}

  # Veloso de Oliveira (1819) primary totals override 1819 where directly attested
  veloso_1819 = {
    "Minas Geraes": 631885, "Rio de Janeiro": 510000, "Bahia": 477912,
    "Pernambuco": 371409, "São Paulo": 238323, "Maranhão": 200000,
    "Goyaz": 63168, "Matto Grosso": 37396,
  }
  # 1776 Alden (1963) captaincy enumerations + subordinate 1776 shares proportional to 1822
  alden_1776_base = {
    "Minas Geraes": (319769, "cbr_minas_goias_mato_grosso"),
    "Goyaz": (55515, "cbr_minas_goias_mato_grosso"),
    "Matto Grosso": (20966, "cbr_minas_goias_mato_grosso"),
    "Bahia": (247692, "cbr_bahia_sergipe"),
    "Sergipe": (41156, "cbr_bahia_sergipe"),
    "Pernambuco": (106953, "cbr_pernambuco_northeast"),
    "Alagôas": (33351, "cbr_pernambuco_northeast"),
    "Parahyba": (29901, "cbr_pernambuco_northeast"),
    "Rio Grande do Norte": (21160, "cbr_pernambuco_northeast"),
    "Ceará": (53371, "cbr_pernambuco_northeast"),
    "Maranhão": (30820, "cbr_maranhao_piaui"),
    "Piauhy": (16590, "cbr_maranhao_piaui"),
    "Pará": (44315, "cbr_grao_para_rio_negro"),
    "Amazonas": (11000, "cbr_grao_para_rio_negro"),
    "Rio de Janeiro": (153600, "cbr_rio_sao_paulo_sul"),
    "Espirito Santo": (14600, "cbr_rio_sao_paulo_sul"),
    "Santa Catharina": (15200, "cbr_rio_sao_paulo_sul"),
    "Rio Grande do Sul": (32278, "cbr_rio_sao_paulo_sul"),
    "São Paulo": (102200, "cbr_rio_sao_paulo_sul"),
    "Paraná": (14775, "cbr_rio_sao_paulo_sul"),
    "Município neutro": (0, "cbr_rio_sao_paulo_sul"),
  }
  g72_to_uf = {
    "Minas Geraes": "Minas Gerais", "Goyaz": "Goiás", "Matto Grosso": "Mato Grosso",
    "Bahia": "Bahia", "Sergipe": "Sergipe", "Pernambuco": "Pernambuco",
    "Alagôas": "Alagoas", "Parahyba": "Paraíba", "Rio Grande do Norte": "Rio Grande do Norte",
    "Ceará": "Ceará", "Maranhão": "Maranhão", "Piauhy": "Piauí",
    "Pará": "Pará", "Amazonas": "Amazonas", "Rio de Janeiro": "Rio de Janeiro",
    "Espirito Santo": "Espírito Santo", "Santa Catharina": "Santa Catarina",
    "Rio Grande do Sul": "Rio Grande do Sul", "São Paulo": "São Paulo", "Paraná": "Paraná",
  }
  bra_colonial_provs = {}
  for gkey, (v1776, regk) in alden_1776_base.items():
    if gkey == "Município neutro":
      bra_colonial_provs[gkey] = {1750: 0, 1776: 0, 1800: 0, 1819: 0, 1822: 0}
      continue
    v1822 = bra_uf[g72_to_uf[gkey]][1822]
    ser = scale_cap(v1822, v1776, regk)
    if gkey in veloso_1819:
      ser[1819] = veloso_1819[gkey]
      rpop = col_regs[regk]["population"]
      t_00 = (rpop["1800"] - rpop["1776"]) / max(1.0, (rpop["1819"] - rpop["1776"]))
      ser[1800] = round(v1776 * ((ser[1819] / max(1.0, v1776)) ** max(0.0, min(1.0, t_00))))
    bra_colonial_provs[gkey] = ser
  enums["bra_colonial_provs"] = bra_colonial_provs

  # Guanabara / Municipio Neutro / Distrito Federal (Rio de Janeiro City) separate census totals
  guanabara_series = {
    1834: 135000, 1850: 205000, 1872: 274972, 1890: 522651,
    1900: 811443, 1920: 1157873, 1940: 1764141, 1950: 2377451,
    1960: 3307163, 1970: 4315746, 1974: 4720000,
  }
  # Serra dos Aimores disputed zone (IBGE 1940-1960 censuses)
  serra_aimores_series = {1940: 66994, 1950: 160072, 1960: 384297}
  # Fernando de Noronha Federal Territory (IBGE 1950-1980 censuses)
  noronha_series = {1950: 1484, 1960: 1139, 1970: 1241, 1980: 1375}
  # Estado Novo Federal Territories (IBGE 1940-1950 retrospective)
  ponta_pora_1943 = {1943: 108000}
  iguacu_1943 = {1943: 116000}

  # Dauril Alden (1963) 1776 captaincy enumerations (verified primary totals)
  bra_colonial_1776 = {
    "Minas Gerais": 319769,
    "Bahia": 288848,
    "São Paulo": 116975,
    "Rio de Janeiro": 215678,
    "Pernambuco": 244736,
    "Maranhão": 47410,
    "Pará": 55315,
    "Goiás": 55515,
    "Mato Grosso": 20966,
  }

  enums["bra_uf"] = bra_uf
  enums["guanabara"] = guanabara_series
  enums["serra_aimores"] = serra_aimores_series
  enums["noronha"] = noronha_series
  enums["bra_colonial_1776"] = bra_colonial_1776
  enums["ponta_pora_1943"] = ponta_pora_1943
  enums["iguacu_1943"] = iguacu_1943

  # --- Bolivia 1831-2026 (INE censuses + Dalence 1846 + Territorio de Colonias 1900) ---
  bol_dept = {
    "Chuquisaca": {1831: 112590, 1835: 94990, 1846: 156041, 1882: 123347, 1900: 204434, 1950: 260479, 1976: 358488, 1992: 453756, 2001: 531522, 2012: 581347, 2024: 600132, 2026: 605000},
    "La Paz":     {1831: 348142, 1835: 373587, 1846: 412867, 1882: 346139, 1900: 445616, 1950: 854079, 1976: 1465370, 1992: 1900786, 2001: 2350466, 2012: 2719344, 2024: 3022566, 2026: 3065000},
    "Cochabamba": {1831: 226727, 1835: 162401, 1846: 279048, 1882: 166760, 1900: 328163, 1950: 452145, 1976: 720831, 1992: 1110205, 2001: 1455711, 2012: 1762761, 2024: 2005373, 2026: 2042000},
    "Potosí":     {1831: 192155, 1835: 226320, 1846: 243263, 1882: 237755, 1900: 325615, 1950: 509087, 1976: 657533, 1992: 645889, 2001: 709013, 2012: 828093, 2024: 856419, 2026: 862000},
    "Oruro":      {1831: 84100, 1835: 111000, 1846: 95324, 1882: 111372, 1900: 86081, 1950: 192356, 1976: 310409, 1992: 340114, 2001: 391870, 2012: 494587, 2024: 570194, 2026: 582000},
    "Santa Cruz": {1831: 43775, 1835: 54381, 1846: 75627, 1882: 97185, 1900: 209592, 1950: 244658, 1976: 710724, 1992: 1364389, 2001: 2029471, 2012: 2657762, 2024: 3115386, 2026: 3210000},
    "Tarija":     {1831: 36215, 1835: 32975, 1846: 63800, 1882: 62854, 1900: 102887, 1950: 103441, 1976: 187204, 1992: 291407, 2001: 391226, 2012: 483518, 2024: 534348, 2026: 544000},
    "Beni":       {1846: 48406, 1882: 32180, 1900: 32180, 1950: 71636, 1976: 168367, 1992: 276174, 2001: 362521, 2012: 422008, 2024: 477441, 2026: 488000},
    "Pando":      {1938: 15500, 1950: 16284, 1976: 34493, 1992: 38072, 2001: 52525, 2012: 110436, 2024: 130761, 2026: 135000},
    "National Territory of the Colonies": {1900: 31883, 1910: 16500, 1920: 15000, 1930: 15500},
  }
  enums["bol_dept"] = bol_dept

  # --- Paraguay 1811-2026 (1846-1936 Historical Censuses + 1950-2026 DGEEC/INE Censuses) ---
  pry_ch = load_json5(PARAGUAY_CH_JSON5)
  pry_hist_ch = {
    reg["name"]: {int(yr): float(v) for yr, v in reg["population"].items() if int(yr) <= 1936}
    for reg in pry_ch["regions"].values()
  }
  pry_dept = {
    "Asunción":         {1950: 206634, 1962: 288882, 1972: 388958, 1982: 454881, 1992: 500938, 2002: 512112, 2012: 529433, 2022: 477346, 2026: 468000},
    "Concepción":       {1950: 62326, 1962: 85690, 1972: 108130, 1982: 133977, 1992: 167289, 2002: 179450, 2012: 207406, 2022: 204536, 2026: 207000},
    "San Pedro":        {1950: 64534, 1962: 91804, 1972: 138018, 1982: 191002, 1992: 280336, 2002: 318698, 2012: 355175, 2022: 341895, 2026: 348000},
    "Cordillera":       {1950: 145232, 1962: 188313, 1972: 194218, 1982: 193706, 1992: 198701, 2002: 233854, 2012: 282981, 2022: 271475, 2026: 278000},
    "Guairá":           {1950: 90308, 1962: 114949, 1972: 124799, 1982: 143510, 1992: 161991, 2002: 178650, 2012: 198532, 2022: 180121, 2026: 182000},
    "Caaguazú":         {1950: 71699, 1962: 137609, 1972: 179776, 1982: 299437, 1992: 386412, 2002: 435357, 2012: 483048, 2022: 430142, 2026: 436000},
    "Caazapá":          {1950: 73051, 1962: 92401, 1972: 103139, 1982: 109452, 1992: 129352, 2002: 139517, 2012: 153495, 2022: 140060, 2026: 142000},
    "Itapúa":           {1950: 111424, 1962: 149821, 1972: 201411, 1982: 262680, 1992: 377536, 2002: 453692, 2012: 511338, 2022: 436966, 2026: 444000},
    "Misiones":         {1950: 43449, 1962: 59441, 1972: 69246, 1982: 77475, 1992: 89018, 2002: 101783, 2012: 118798, 2022: 114542, 2026: 117000},
    "Paraguarí":        {1950: 159161, 1962: 203012, 1972: 211977, 1982: 203012, 1992: 208527, 2002: 221932, 2012: 248461, 2022: 199430, 2026: 201000},
    "Alto Paraná":      {1950: 9531, 1962: 24067, 1972: 88607, 1982: 199644, 1992: 406584, 2002: 558672, 2012: 737092, 2022: 784839, 2026: 822000},
    "Central":          {1950: 167805, 1962: 229073, 1972: 310390, 1982: 495498, 1992: 866856, 2002: 1362893, 2012: 1855241, 2022: 1866562, 2026: 1945000},
    "Ñeembucú":         {1950: 50861, 1962: 57878, 1972: 73098, 1982: 70338, 1992: 69770, 2002: 76348, 2012: 86180, 2022: 85749, 2026: 87000},
    "Amambay":          {1950: 18160, 1962: 34505, 1972: 65111, 1982: 68395, 1992: 99860, 2002: 114917, 2012: 151779, 2022: 173770, 2026: 181000},
    "Canindeyú":        {1973: 28000, 1982: 66409, 1992: 103785, 2002: 140137, 2012: 191447, 2022: 189128, 2026: 195000},
    "Presidente Hayes": {1950: 23490, 1962: 29870, 1972: 38439, 1982: 33021, 1992: 64417, 2002: 82493, 2012: 106826, 2022: 126880, 2026: 132000},
    "Boquerón":         {1950: 28082, 1962: 40405, 1972: 26190, 1982: 14790, 1992: 29060, 2002: 41106, 2012: 56440, 2022: 68595, 2026: 72000},
    "Alto Paraguay":    {1950: 2705, 1962: 3854, 1972: 5366, 1982: 9021, 1992: 12156, 2002: 11587, 2012: 15682, 2022: 17608, 2026: 18500},
  }
  for dk, hser in pry_hist_ch.items():
    if dk in pry_dept:
      pry_dept[dk].update(hser)
  enums["pry_dept"] = pry_dept

  # --- Guyana: 3 Counties (1815-1957 via 1851/1891/1931/1946), 9 Districts (1960, 1970), 10 Regions (1980-2026) ---
  guy_ch = load_json5(GUIANAS_CH_JSON5)["regions"]
  ess_ch_keys = [
    "guy_barima_waini", "guy_pomeroon_supenaam", "guy_essequibo_islands_west_demerara",
    "guy_cuyuni_mazaruni", "guy_potaro_siparuni", "guy_upper_takutu_upper_essequibo",
  ]
  dem_ch_keys = ["guy_demerara_mahaica", "guy_mahaica_berbice"]
  ber_ch_keys = ["guy_east_berbice_corentyne", "guy_upper_demerara_berbice"]
  def sum_guy_ch(arg0_keys, arg1_yr):
    return sum(float(guy_ch[k]["population"][str(arg1_yr)]) for k in arg0_keys)

  enums["guy_counties"] = {
    "Demerara":  {1815: sum_guy_ch(dem_ch_keys, 1815), 1851: sum_guy_ch(dem_ch_keys, 1851), 1891: sum_guy_ch(dem_ch_keys, 1891), 1931: sum_guy_ch(dem_ch_keys, 1931), 1946: 220639, 1957: 305000},
    "Berbice":   {1815: sum_guy_ch(ber_ch_keys, 1815), 1851: sum_guy_ch(ber_ch_keys, 1851), 1891: sum_guy_ch(ber_ch_keys, 1891), 1931: sum_guy_ch(ber_ch_keys, 1931), 1946: 96623,  1957: 130000},
    "Essequibo": {1815: sum_guy_ch(ess_ch_keys, 1815), 1851: sum_guy_ch(ess_ch_keys, 1851), 1891: sum_guy_ch(ess_ch_keys, 1891), 1931: sum_guy_ch(ess_ch_keys, 1931), 1946: 58439,  1957: 78000},
  }
  enums["guy_districts_1958"] = {
    "East Demerara":     {1960: 256908, 1970: 337991},
    "West Demerara":     {1960: 81061,  1970: 78309},
    "East Berbice":      {1960: 115511, 1970: 132468},
    "West Berbice":      {1960: 26524,  1970: 50757},
    "Essequibo":         {1960: 29729,  1970: 36500},
    "Essequibo Islands": {1960: 15728,  1970: 20680},
    "North West":        {1960: 12809,  1970: 16269},
    "Mazaruni-Potaro":   {1960: 12029,  1970: 12682},
    "Rupununi":          {1960: 10031,  1970: 14192},
  }
  enums["guy_regions"] = {
    "Barima-Waini":                    {1980: 18329, 1991: 18428, 2002: 24275, 2012: 26941, 2021: 29810, 2026: 31200},
    "Pomeroon-Supenaam":               {1980: 42341, 1991: 43455, 2002: 49253, 2012: 46810, 2021: 42511, 2026: 44000},
    "Essequibo Islands-West Demerara": {1980: 104750, 1991: 95975, 2002: 103061, 2012: 107416, 2021: 121174, 2026: 125000},
    "Demerara-Mahaica":                {1980: 317475, 1991: 296924, 2002: 310320, 2012: 313429, 2021: 325000, 2026: 342000},
    "Mahaica-Berbice":                 {1980: 53898, 1991: 51280, 2002: 52428, 2012: 49723, 2021: 51000, 2026: 52500},
    "East Berbice-Corentyne":          {1980: 152386, 1991: 142541, 2002: 123695, 2012: 109431, 2021: 112000, 2026: 114000},
    "Cuyuni-Mazaruni":                 {1980: 14390, 1991: 14794, 2002: 17597, 2012: 20280, 2021: 21500, 2026: 22800},
    "Potaro-Siparuni":                 {1980: 4485, 1991: 5615, 2002: 10095, 2012: 10190, 2021: 10900, 2026: 11500},
    "Upper Takutu-Upper Essequibo":    {1980: 12873, 1991: 15058, 2002: 19387, 2012: 24212, 2021: 26000, 2026: 27500},
    "Upper Demerara-Berbice":          {1980: 38641, 1991: 39608, 2002: 41112, 2012: 39452, 2021: 41500, 2026: 43200},
  }

  # --- Suriname 1815-2026 (Colonial Registers 1815-1891 + ABS Censuses 1921-2026) ---
  enums["sur_10"] = {
    "Paramaribo": {1815: 19500, 1851: 17500, 1891: 29000, 1921: 44772, 1950: 78000, 1964: 110867, 1980: 167798, 2004: 242946, 2012: 240924, 2026: 256000},
    "Wanica":     {1980: 60725, 2004: 85986, 2012: 118222, 2026: 138000},
    "Nickerie":   {1815: 4200, 1851: 4500, 1891: 6800, 1921: 9800, 1950: 16800, 1964: 29800, 1980: 34480, 2004: 36639, 2012: 34233, 2026: 36500},
    "Coronie":    {1815: 2200, 1851: 2500, 1891: 2800, 1921: 3100, 1950: 3900, 1964: 3762, 1980: 2777, 2004: 2887, 2012: 3391, 2026: 3500},
    "Saramacca":  {1815: 4800, 1851: 5200, 1891: 6200, 1921: 7500, 1950: 9800, 1964: 11100, 1980: 10335, 2004: 15980, 2012: 17480, 2026: 19200},
    "Commewijne": {1815: 13500, 1851: 12000, 1891: 14500, 1921: 18200, 1950: 23900, 1964: 21500, 1971: 19000, 1980: 20063, 2004: 24649, 2012: 31420, 2026: 36500},
    "Para":       {1971: 18000, 1980: 12027, 2004: 18749, 2012: 24700, 2026: 29500},
    "Marowijne":  {1815: 3800, 1851: 4200, 1891: 5500, 1921: 5200, 1950: 7300, 1964: 19500, 1971: 26000, 1980: 16125, 2004: 16642, 2012: 18294, 2026: 21500},
    "Brokopondo": {1964: 13500, 1971: 17000, 1980: 6621, 2004: 14215, 2012: 15909, 2026: 18500},
    "Sipaliwini": {1985: 25000, 2004: 34136, 2012: 37065, 2026: 43800},
  }
  enums["sur_district_pre1985"] = {
    1815: 24700, 1851: 27100, 1891: 33200,
    1921: 23000, 1950: 55000, 1958: 72000, 1959: 60000, 1964: 79000, 1966: 65000, 1971: 68000, 1980: 60725, 1984: 64000,
  }

  # --- French Guiana (INSEE & Colonial Registers 1815-2026) ---
  enums["guf_total"] = {
    1815: 24000, 1851: 21500, 1891: 29650, 1921: 44202, 1936: 36975, 1946: 28506, 1954: 27863,
    1961: 33505, 1967: 44392, 1974: 55125, 1982: 73022, 1990: 114678,
    1999: 157213, 2010: 229040, 2020: 285133, 2023: 293996, 2026: 312000,
  }
  enums["guf_inini"] = {1930: 3000, 1936: 3800, 1946: 5024, 1954: 3234, 1961: 3000, 1967: 4200}

  # --- Colonial Guianas (1700-1810): PRETA/2.colonial_guyana ledger + 1762 Gravesande / 1774/1795 GLdH / 1807 Pouliquen ---
  col_guy_ch = load_json5(COLONIAL_GUYANA_JSON5)["regions"]
  ess_dem_col = {int(yr): float(v) for yr, v in col_guy_ch["cguy_essequibo_demerara"]["population"].items() if 1700 <= int(yr) <= 1800}
  ber_col = {int(yr): float(v) for yr, v in col_guy_ch["cguy_berbice_interior"]["population"].items() if 1700 <= int(yr) <= 1800}
  sur_col = {int(yr): float(v) for yr, v in col_guy_ch["cguy_dutch_suriname"]["population"].items() if 1700 <= int(yr) <= 1800}
  guf_col = {int(yr): float(v) for yr, v in col_guy_ch["cguy_french_guiana"]["population"].items() if 1700 <= int(yr) <= 1815}
  ess_1815 = enums["guy_counties"]["Essequibo"][1815]
  dem_1815 = enums["guy_counties"]["Demerara"][1815]
  ber_1815 = enums["guy_counties"]["Berbice"][1815]
  sur_1815 = sum(s[1815] for s in enums["sur_10"].values() if 1815 in s) + enums["sur_district_pre1985"][1815]

  # Split Essequibo vs Demerara 1750-1815 using 1762 Gravesande plantation declaration (2,571 vs 1,648 enslaved = 60.9%/39.1%) -> 1815 county split
  ess_col_split = {
    1750: round(ess_dem_col[1750] * 0.70),
    1762: round(log_interp(ess_dem_col, 1762) * (2571.0 / (2571.0 + 1648.0))),
    1780: round(ess_dem_col[1780] * 0.52),
    1800: round(ess_dem_col[1800] * (ess_1815 / (ess_1815 + dem_1815))),
    1815: ess_1815,
  }
  dem_col_split = {
    1750: round(ess_dem_col[1750] * 0.30),
    1762: round(log_interp(ess_dem_col, 1762) * (1648.0 / (2571.0 + 1648.0))),
    1780: round(ess_dem_col[1780] * 0.48),
    1800: round(ess_dem_col[1800] * (dem_1815 / (ess_1815 + dem_1815))),
    1815: dem_1815,
  }
  ber_col[1815] = ber_1815
  sur_col[1815] = float(sur_1815)

  enums["guyana_colonial"] = {
    "Dutch Colony of Essequibo": {1700: ess_dem_col[1700], 1750: ess_dem_col[1750]},
    "Dutch Colony of Berbice": {1700: ber_col[1700], 1750: ber_col[1750]},
    "Colony of Essequibo": ess_col_split,
    "Colony of Demerara": dem_col_split,
    "Colony of Berbice": ber_col,
    "Colony of Suriname": sur_col,
    "Colony of French Guiana": guf_col,
  }

  # --- HGIS de las Indias & verified colonial enumerations (1700-1820) ---
  # Sources:
  #   - Stangl, W. HGIS de las Indias (demografia_territorios.gpkg: Viedma 1793, Vollmer/Gil de Taboada 1792,
  #     Aguirre 1782, Azara 1792, Wilde 1761, Convocatoria/AMM Quito 1778-1789)
  #   - Maeder & Bolsi (1980, 1984) & Jesuit Cartas Anuas (Misiones Guaranies 1702-1767)
  #   - Block (1994) & Lazaro de Ribera (1790) (Moxos 1720, 1767, 1790; Chiquitos 1767)
  #   - Grohs (1974) & Maroni/Chantre (Maynas 1719, 1740, 1745, 1768)
  #   - Alto Peru 1796 Intendancy & Ecclesiastical Censuses (Klein 1993; INE Bolivia; Unanue 1797 Puno)
  #   - Governor Lazaro de Ribera / Azara (1799) Paraguay census (97,480)
  #   - Tovar Pinzon (1994) Censo de Carlos III (New Granada 1778, incl. Neiva)
  enums["hgis_colonial"] = {
    ("RPL", "Paraguay"):     {1761: 38575, 1782: 77515, 1792: 80682, 1799: 97480},
    ("RPL", "Misiones"):     {1702: 89500, 1717: 121168, 1732: 141182, 1740: 73910, 1750: 95089, 1762: 102988, 1767: 88796, 1792: 51084},
    ("CHA", "La Paz"):       {1796: 225000},
    ("CHA", "Potosi"):       {1796: 135000},
    ("CHA", "Charcas"):      {1796: 100000},
    ("CHA", "Cochabamba"):   {1793: 172496},
    ("CHA", "Chiquitos"):    {1767: 23788, 1793: 21010},
    ("CHA", "Moxos"):        {1720: 30000, 1767: 32227, 1790: 19499},
    ("QUI", "Maynas"):       {1719: 7966, 1740: 11036, 1745: 12909, 1768: 11281, 1780: 9770, 1782: 9270, 1789: 12000},
    ("QUI", "Quijos"):       {1781: 3122, 1782: 3264, 1825: 2976},
    ("QUI", "Jaen"):         {1778: 6608, 1789: 6861},
    ("QUI", "Quito"):        {1779: 305925, 1782: 335748, 1783: 313145},
    ("QUI", "Guayaquil"):    {1778: 30161, 1789: 42437},
    ("QUI", "Popayan"):      {1779: 100364, 1780: 100192},
    ("NGR", "Llanos"):       {1778: 20892, 1779: 21954, 1780: 24501, 1825: 19080},
    ("NGR", "Neiva"):        {1778: 11390, 1825: 47157},
    ("PER", "Arequipa"):     {1792: 136299},
    ("PER", "Cuzco"):        {1792: 216282},
    ("PER", "Huamanga"):     {1792: 111634},
    ("PER", "Huancavelica"): {1792: 30917},
    ("PER", "Lima"):         {1792: 150159},
    ("PER", "Puno"):         {1796: 156000},
    ("PER", "Tarma"):        {1792: 201259},
    ("PER", "Trujillo"):     {1792: 231122},
  }
  return enums


def get_ohm_polys(arg0_src, arg1_year, arg2_names=None, arg3_admin_levels=("4",), arg4_bbox=None):
  """Selects OHM polygons active at mid-year `arg1_year + 0.45`."""
  t = float(arg1_year) + 0.45
  out = {}
  for f in arg0_src["ohm"]:
    if f["al"] not in arg3_admin_levels:
      continue
    if not (f["y0"] <= t <= f["y1"]):
      continue
    if arg2_names is not None and f["name"] not in arg2_names:
      continue
    if arg4_bbox is not None and not arg4_bbox.contains(f["geom"].centroid):
      continue
    nm = f["name"]
    out[nm] = safe_union([out[nm], f["geom"]]) if nm in out else f["geom"]
  return out


def build_inca_1500_units(arg0_src):
  """1500 AD: Attested Inca Tawantinsuyu Collasuyu/Antisuyu huamanis (1438-1533) inside PRETA domain."""
  preta_inca_huamanis = {
    "Charca", "Chicha", "Cochabamba", "Collahuaya", "Karanka", "Kiri-kiri",
    "Loa", "Lupaca", "Lupe", "Omasuyo", "Pacajes", "Quillaca", "Uru", "Yampara",
  }
  bbp_union = arg0_src["bol_bra_pry_union"]
  units = []
  huamanis = get_ohm_polys(arg0_src, 1500, arg2_names=preta_inca_huamanis, arg3_admin_levels=("4",))
  for idx, (nm, geom) in enumerate(sorted(huamanis.items()), start=1):
    clipped = safe_clip(geom, bbp_union)
    if clipped is None or clipped.is_empty:
      continue
    units.append({
      "id": idx,
      "code": "inca_" + re.sub(r"[^a-z0-9]+", "_", norm_text(nm)).strip("_"),
      "name": vsu.sanitize_latin_name(nm),
      "population": None,
      "source": "OpenHistoricalMap (Inca Tawantinsuyu Collasuyu/Antisuyu 1438-1533)",
      "source_year": 1500,
      "border_source": "primary_hgis",
      "is_island": False,
      "is_city_state": False,
      "historically_invariant_border": False,
      "geometry": clipped,
    })
  return units, ["OpenHistoricalMap (Inca Tawantinsuyu Collasuyu/Antisuyu 1438-1533)"]


def build_colonial_brazil_captaincies(arg0_src, arg1_year):
  """Reconstructs contemporaneous colonial Brazilian captaincies (1600, 1700-1820)
  from IBGE 1872 provincial cores clipped to historical Tordesillas (1600/1700)
  or Treaty of Madrid (1750-1820) Portuguese-Spanish frontiers."""
  g72 = arg0_src["geobr"][1872]
  ext = arg0_src["hgis_ext"]
  bra_base = safe_union(list(g72.values()))

  # Historical external frontier clip for Brazil by era (zero rectangular cuts)
  if arg1_year == 1600:
    # 1600 Coastal & plateau captaincies along the Atlantic; interior left to Spanish HGIS + Sertoes/Amazonia partition
    coastal_1600 = [
      "Pernambuco", "Parahyba", "Rio Grande do Norte", "Alagôas", "Ceará",
      "Bahia", "Sergipe", "Rio de Janeiro", "Município neutro", "Espirito Santo",
      "São Paulo", "Santa Catharina", "Maranhão", "Piauhy",
    ]
    bra_ext = safe_union([g72[p] for p in coastal_1600 if p in g72])
  else:
    # 1700-1820: Full Brazil captaincy/mission extent (geobr 1872 excl. Acre) abutting HGIS Spanish provinces cleanly
    bra_ext = bra_base

  # Group 1872 provinces into contemporaneous captaincies for year arg1_year
  def u_provs(pnames):
    return safe_clip(safe_union([g72[p] for p in pnames if p in g72]), bra_ext)

  if arg1_year == 1600:
    groups = [
      ("Capitania do Maranhao e Piaui (Costa Norte)", ["Maranhão", "Piauhy"]),
      ("Capitania de Pernambuco", ["Pernambuco", "Parahyba", "Rio Grande do Norte", "Alagôas", "Ceará"]),
      ("Capitania da Bahia de Todos os Santos", ["Bahia", "Sergipe"]),
      ("Capitania do Rio de Janeiro e Espirito Santo", ["Rio de Janeiro", "Município neutro", "Espirito Santo"]),
      ("Capitania de Sao Vicente", ["São Paulo", "Santa Catharina"]),
    ]
  elif arg1_year <= 1710:
    groups = [
      ("Capitania do Grao-Para", ["Amazonas", "Pará"]),
      ("Capitania do Maranhao", ["Maranhão", "Piauhy"]),
      ("Capitania do Ceara", ["Ceará"]),
      ("Capitania do Rio Grande", ["Rio Grande do Norte"]),
      ("Capitania da Paraiba", ["Parahyba"]),
      ("Capitania de Pernambuco", ["Pernambuco", "Alagôas"]),
      ("Capitania da Bahia", ["Bahia", "Sergipe"]),
      ("Capitania do Espirito Santo", ["Espirito Santo"]),
      ("Capitania do Rio de Janeiro", ["Rio de Janeiro", "Município neutro"]),
      ("Capitania de Sao Paulo e Minas de Ouro", ["São Paulo", "Minas Geraes", "Goyaz", "Matto Grosso", "Paraná", "Santa Catharina", "Rio Grande do Sul"]),
    ]
  elif arg1_year <= 1740:
    groups = [
      ("Capitania do Grao-Para", ["Amazonas", "Pará"]),
      ("Capitania do Maranhao", ["Maranhão", "Piauhy"]),
      ("Capitania do Ceara", ["Ceará"]),
      ("Capitania do Rio Grande", ["Rio Grande do Norte"]),
      ("Capitania da Paraiba", ["Parahyba"]),
      ("Capitania de Pernambuco", ["Pernambuco", "Alagôas"]),
      ("Capitania da Bahia", ["Bahia", "Sergipe"]),
      ("Capitania do Espirito Santo", ["Espirito Santo"]),
      ("Capitania do Rio de Janeiro", ["Rio de Janeiro", "Município neutro"]),
      ("Capitania de Minas Gerais", ["Minas Geraes"]),
      ("Capitania de Sao Paulo", ["São Paulo", "Paraná", "Goyaz", "Matto Grosso"] + ([] if arg1_year >= 1740 else ["Santa Catharina", "Rio Grande do Sul"])),
    ]
    if arg1_year >= 1740:
      groups.append(("Capitania de Santa Catarina", ["Santa Catharina"]))
      groups.append(("Comandancia do Rio Grande de Sao Pedro", ["Rio Grande do Sul"]))
  elif arg1_year == 1750:
    groups = [
      ("Capitania do Grao-Para", ["Amazonas", "Pará"]),
      ("Capitania do Maranhao", ["Maranhão", "Piauhy"]),
      ("Capitania do Ceara", ["Ceará"]),
      ("Capitania do Rio Grande do Norte", ["Rio Grande do Norte"]),
      ("Capitania da Paraiba", ["Parahyba"]),
      ("Capitania de Pernambuco", ["Pernambuco", "Alagôas"]),
      ("Capitania da Bahia", ["Bahia", "Sergipe"]),
      ("Capitania do Espirito Santo", ["Espirito Santo"]),
      ("Capitania do Rio de Janeiro", ["Rio de Janeiro", "Município neutro"]),
      ("Capitania de Minas Gerais", ["Minas Geraes"]),
      ("Capitania de Goias", ["Goyaz"]),
      ("Capitania de Mato Grosso", ["Matto Grosso"]),
      ("Capitania de Sao Paulo", ["São Paulo", "Paraná"]),
      ("Capitania de Santa Catarina", ["Santa Catharina"]),
      ("Capitania de Sao Pedro do Rio Grande do Sul", ["Rio Grande do Sul"]),
    ]
  elif arg1_year <= 1810:
    groups = [
      ("Capitania de Sao Jose do Rio Negro", ["Amazonas"]),
      ("Capitania do Grao-Para", ["Pará"]),
      ("Capitania do Maranhao", ["Maranhão"]),
      ("Capitania do Piaui", ["Piauhy"]),
      ("Capitania do Ceara", ["Ceará"]),
      ("Capitania do Rio Grande do Norte", ["Rio Grande do Norte"]),
      ("Capitania da Paraiba", ["Parahyba"]),
      ("Capitania de Pernambuco", ["Pernambuco", "Alagôas"]),
      ("Capitania da Bahia", ["Bahia", "Sergipe"]),
      ("Capitania do Espirito Santo", ["Espirito Santo"]),
      ("Capitania do Rio de Janeiro", ["Rio de Janeiro", "Município neutro"]),
      ("Capitania de Minas Gerais", ["Minas Geraes"]),
      ("Capitania de Goias", ["Goyaz"]),
      ("Capitania de Mato Grosso", ["Matto Grosso"]),
      ("Capitania de Sao Paulo", ["São Paulo", "Paraná"]),
      ("Capitania de Santa Catarina", ["Santa Catharina"]),
      ("Capitania de Sao Pedro do Rio Grande do Sul", ["Rio Grande do Sul"]),
    ]
  else:
    # 1820 Kingdom of Brazil (Alagoas split 1817, Sergipe split 1820)
    groups = [
      ("Provincia do Grao-Para", ["Amazonas", "Pará"]),
      ("Provincia do Maranhao", ["Maranhão"]),
      ("Provincia do Piaui", ["Piauhy"]),
      ("Provincia do Ceara", ["Ceará"]),
      ("Provincia do Rio Grande do Norte", ["Rio Grande do Norte"]),
      ("Provincia da Paraiba", ["Parahyba"]),
      ("Provincia de Pernambuco", ["Pernambuco"]),
      ("Provincia das Alagoas", ["Alagôas"]),
      ("Provincia de Sergipe", ["Sergipe"]),
      ("Provincia da Bahia", ["Bahia"]),
      ("Provincia do Espirito Santo", ["Espirito Santo"]),
      ("Provincia do Rio de Janeiro", ["Rio de Janeiro", "Município neutro"]),
      ("Provincia de Minas Gerais", ["Minas Geraes"]),
      ("Provincia de Goias", ["Goyaz"]),
      ("Provincia de Mato Grosso", ["Matto Grosso"]),
      ("Provincia de Sao Paulo", ["São Paulo", "Paraná"]),
      ("Provincia de Santa Catarina", ["Santa Catharina"]),
      ("Provincia de Sao Pedro do Rio Grande do Sul", ["Rio Grande do Sul"]),
    ]

  col_provs = arg0_src["enums"]["bra_colonial_provs"]
  out = []
  for cname, pnames in groups:
    g = u_provs(pnames)
    if g is None or g.is_empty:
      continue
    pop = None
    src_str = "IBGE / HGIS de las Indias Border-Pool"
    src_yr = arg1_year
    if 1750 <= arg1_year <= 1820:
      p_sum = 0.0
      for pn in pnames:
        if pn in col_provs:
          val = log_interp(col_provs[pn], arg1_year)
          if val is not None:
            p_sum += float(val)
      if p_sum > 0:
        pop = p_sum
        src_str = "Alden (1963), Veloso de Oliveira (1819) & IBGE"
        src_yr = 1776 if 1770 <= arg1_year <= 1790 else (1819 if arg1_year >= 1810 else arg1_year)
    out.append({
      "code": "cbr_" + re.sub(r"[^a-z0-9]+", "_", norm_text(cname)).strip("_"),
      "name": cname,
      "population": pop,
      "source": src_str,
      "source_year": src_yr,
      "border_source": "border_pool_reconstructed",
      "geometry": g,
    })
  return out, bra_ext


def build_colonial_year_units(arg0_src, arg1_year):
  """1600 and 1700-1820 Colonial PRETA (Brazil + Spanish America + Guianas)."""
  bra_units, bra_ext = build_colonial_brazil_captaincies(arg0_src, arg1_year)
  units = []
  sources = {"IBGE Evolucao Territorial (border-pool)", "HGIS de las Indias (1701-1808)", "OpenHistoricalMap"}

  for u in bra_units:
    units.append(u)

  # Spanish America inside PRETA
  hgis = arg0_src["hgis_provs"]
  hgis_enums = arg0_src["enums"]["hgis_colonial"]
  hgis_tot_px = arg0_src["hgis_tot_px"]
  land_mask_full = arg0_src["land_mask_full"]
  lon_centers = arg0_src["lon_centers"]
  lat_centers = arg0_src["lat_centers"]
  bra_buf = bra_ext.buffer(0.03) if bra_ext is not None else None

  if arg1_year == 1600:
    # 1600 Early Colonial Spanish Audiencias & Governorates (border-pool reconstructed)
    span_groups = [
      ("Real Audiencia de Charcas (Altiplano)", [("CHA", "La Paz"), ("CHA", "Cochabamba"), ("CHA", "Charcas"), ("CHA", "Potosi")]),
      ("Gobernacion de Santa Cruz, Moxos y Chiquitos", [("CHA", "Moxos"), ("CHA", "Chiquitos")]),
      ("Gobernacion del Paraguay y Rio de la Plata", [("RPL", "Paraguay"), ("RPL", "Misiones"), ("RPL", "Chaco")]),
      ("Real Audiencia de Quito (Quijos y Maynas)", [("QUI", "Quijos"), ("QUI", "Maynas"), ("QUI", "Quito"), ("QUI", "Jaen"), ("QUI", "Popayan")]),
      ("Nuevo Reino de Granada (Llanos y Caguan)", [("NGR", "Caguan"), ("NGR", "Llanos")]),
      ("Real Audiencia de Lima (Sierra y Paititi)", [("PER", "Cuzco"), ("PER", "Puno"), ("PER", "Arequipa"), ("PER", "Huamanga"), ("PER", "Tarma"), ("PER", "Trujillo"), ("PER", "Paititi")]),
    ]
    for sname, keys in span_groups:
      g = safe_union([hgis[k] for k in keys if k in hgis])
      if g is not None and bra_buf is not None:
        g = safe_clip(g.difference(bra_buf), PRETA_BBOX)
      if g is not None and not g.is_empty:
        units.append({
          "code": "esp1600_" + re.sub(r"[^a-z0-9]+", "_", norm_text(sname)).strip("_"),
          "name": sname,
          "population": None,
          "source": "OpenHistoricalMap & HGIS de las Indias Border-Pool",
          "source_year": arg1_year,
          "border_source": "border_pool_reconstructed",
          "geometry": g,
        })

    # Reconstruct 1600 interior Amazonia / Sertoes / Guaira-Xarayes frontiers west of Tordesillas
    g72 = arg0_src["geobr"][1872]
    bra_all = safe_union(list(g72.values()))
    covered_1600 = safe_union([u["geometry"] for u in units])
    rem_1600 = bra_all.difference(covered_1600) if covered_1600 is not None else bra_all
    interior_1600 = [
      ("Amazonia e Rio Negro (Terra das Amazonas)", ["Amazonas", "Pará"]),
      ("Sertoes Interiores (Unadministered Tupi-Tapuia Frontier)", ["Minas Geraes", "Goyaz", "Matto Grosso"]),
      ("Guaira, Xarayes e Alto Paraguai (Sertao)", ["Paraná", "Rio Grande do Sul"]),
    ]
    for fname, pkeys in interior_1600:
      fg = safe_clip(rem_1600, safe_union([g72[k] for k in pkeys if k in g72]))
      if fg is not None and not fg.is_empty and fg.area > 0.05:
        units.append({
          "code": "front1600_" + re.sub(r"[^a-z0-9]+", "_", norm_text(fname)).strip("_"),
          "name": fname,
          "population": None,
          "source": "Treaty of Tordesillas & HGIS Interior Frontier Border-Pool",
          "source_year": arg1_year,
          "border_source": "border_pool_reconstructed",
          "geometry": fg,
        })
  else:
    # 1700-1820: Werner Stangl HGIS de las Indias provinces (1701-1808) + verified primary enumerations
    from shapely import contains_xy
    full_preta_keys = {("CHA", "La Paz"), ("CHA", "Cochabamba"), ("CHA", "Charcas"), ("CHA", "Potosi"),
                       ("CHA", "Moxos"), ("CHA", "Chiquitos"), ("RPL", "Paraguay"), ("RPL", "Misiones"),
                       ("RPL", "Chaco"), ("QUI", "Maynas"), ("QUI", "Quijos"), ("QUI", "Jaen")}
    lead_tol = 16 if arg1_year >= 1760 else 10
    for (reg, prov), geom in sorted(hgis.items()):
      if (reg, prov) not in full_preta_keys and reg not in ("PER", "NGR", "QUI"):
        continue
      g = safe_clip(geom.difference(bra_buf), PRETA_BBOX) if bra_buf is not None else geom
      if g is None or g.is_empty:
        continue
      pop = None
      if (reg, prov) in hgis_enums and 1700 <= arg1_year <= 1820:
        ser = hgis_enums[(reg, prov)]
        valid_yrs = [sy for sy in ser if sy <= arg1_year + lead_tol]
        if valid_yrs and arg1_year <= max(ser) + 45:
          tot_px = int(hgis_tot_px.get((reg, prov), 0))
          frac = 0.0
          if tot_px > 0:
            minx, miny, maxx, maxy = g.bounds
            c0 = max(0, int(math.floor((minx + 180.0) * vsu.GRID_W / 360.0)) - 1)
            c1 = min(vsu.GRID_W, int(math.ceil((maxx + 180.0) * vsu.GRID_W / 360.0)) + 1)
            r0 = max(0, int(math.floor((90.0 - maxy) * vsu.GRID_H / 180.0)) - 1)
            r1 = min(vsu.GRID_H, int(math.ceil((90.0 - miny) * vsu.GRID_H / 180.0)) + 1)
            if c1 > c0 and r1 > r0:
              gx, gy = np.meshgrid(lon_centers[c0:c1], lat_centers[r0:r1])
              hit = contains_xy(g, gx, gy) & land_mask_full[r0:r1, c0:c1]
              frac = float(np.sum(hit)) / float(tot_px)
          if frac > 0.005:
            pop = log_interp(ser, arg1_year) * min(1.0, frac)
      units.append({
        "code": f"hgis_{reg.lower()}_{re.sub(r'[^a-z0-9]+', '_', norm_text(prov)).strip('_')}",
        "name": f"{prov} ({reg})",
        "population": pop,
        "source": "HGIS de las Indias (1701-1808)" if 1700 <= arg1_year <= 1810 else "HGIS de las Indias Border-Pool",
        "source_year": arg1_year,
        "border_source": "primary_hgis" if 1700 <= arg1_year <= 1810 else "border_pool_reconstructed",
        "geometry": g,
      })

  # Guianas (1600 Wild Coast + 1700-1820 Colonies)
  guy_a1 = arg0_src["guy_adm1"]
  sur_g = safe_union(list(arg0_src["sur_adm1"].values()))
  guf_g = safe_union([g for _, g in arg0_src["guf_communes"].values()])
  ess_regs = ["Barina-Waini", "Pomeroon-Supenaam", "Essequibo Islands-West Demerara", "Cuyuni-Mazaruni", "Potaro-Siparuni", "Upper Takutu-Upper Essequibo"]
  dem_regs = ["Demerara-Mahaica", "Mahaica-Berbice"]
  ber_regs = ["East Berbice-Corentyne", "Upper Demerara-Berbice"]

  if arg1_year == 1600:
    guy_groups = [
      ("Wild Coast (Essequibo-Demerara-Berbice)", safe_union([guy_a1[k] for k in ess_regs + dem_regs + ber_regs if k in guy_a1])),
    ]
    sur_1600_name = "Suriname Wild Coast"
    guf_1600_name = "Cayenne (Equinoctial Frontier)"
  elif arg1_year <= 1740:
    guy_groups = [
      ("Dutch Colony of Essequibo", safe_union([guy_a1[k] for k in ess_regs + dem_regs if k in guy_a1])),
      ("Dutch Colony of Berbice", safe_union([guy_a1[k] for k in ber_regs if k in guy_a1])),
    ]
  elif arg1_year <= 1810:
    guy_groups = [
      ("Colony of Essequibo", safe_union([guy_a1[k] for k in ess_regs if k in guy_a1])),
      ("Colony of Demerara", safe_union([guy_a1[k] for k in dem_regs if k in guy_a1])),
      ("Colony of Berbice", safe_union([guy_a1[k] for k in ber_regs if k in guy_a1])),
    ]
  else:
    guy_groups = [
      ("Colony of Demerara-Essequibo", safe_union([guy_a1[k] for k in ess_regs + dem_regs if k in guy_a1])),
      ("Colony of Berbice", safe_union([guy_a1[k] for k in ber_regs if k in guy_a1])),
    ]

  guy_col_enums = arg0_src["enums"]["guyana_colonial"]
  guy_1820_pops = {}
  sur_1820_pop = None
  guf_1820_pop = None
  if arg1_year == 1820:
    gc = arg0_src["enums"]["guy_counties"]
    dem_p = gc.get("Demerara", {}).get(1815)
    ess_p = gc.get("Essequibo", {}).get(1815)
    ber_p = gc.get("Berbice", {}).get(1815)
    if dem_p is not None and ess_p is not None:
      guy_1820_pops["Colony of Demerara-Essequibo"] = dem_p + ess_p
    if ber_p is not None:
      guy_1820_pops["Colony of Berbice"] = ber_p
    sur_10_vals = [s[1815] for s in arg0_src["enums"]["sur_10"].values() if 1815 in s]
    sur_pre_val = arg0_src["enums"]["sur_district_pre1985"].get(1815)
    if sur_10_vals and sur_pre_val is not None:
      sur_1820_pop = sum(sur_10_vals) + sur_pre_val
    guf_1820_pop = arg0_src["enums"]["guf_total"].get(1815)

  for nm, g in guy_groups:
    if g is not None:
      g_pop = guy_1820_pops.get(nm)
      g_src = "British Guiana Colonial Registers (1815) & OpenHistoricalMap" if g_pop is not None else "OpenHistoricalMap & Colonial Guiana Border-Pool"
      g_syr = 1815 if g_pop is not None else arg1_year
      if g_pop is None and 1700 <= arg1_year <= 1810 and nm in guy_col_enums:
        g_pop = log_interp(guy_col_enums[nm], arg1_year)
        g_src = "PRETA Colonial Guianas Ledger & Dutch/British Colonial Tax Registers"
        g_syr = arg1_year
      units.append({
        "code": "cguy_" + re.sub(r"[^a-z0-9]+", "_", norm_text(nm)).strip("_"),
        "name": nm,
        "population": g_pop,
        "source": g_src,
        "source_year": g_syr,
        "border_source": "border_pool_reconstructed",
        "geometry": g,
      })
  if sur_g is not None:
    s_pop = sur_1820_pop
    s_src = "Suriname Colonial Registers (1815) & OpenHistoricalMap" if s_pop is not None else ("OpenHistoricalMap (Suriname)" if arg1_year >= 1700 else "OpenHistoricalMap & Wild Coast Border-Pool")
    s_syr = 1815 if s_pop is not None else arg1_year
    if s_pop is None and 1700 <= arg1_year <= 1810:
      s_pop = log_interp(guy_col_enums["Colony of Suriname"], arg1_year)
      s_src = "PRETA Colonial Guianas Ledger & Society of Suriname Head-Tax Registers (GLdH)"
      s_syr = arg1_year
    units.append({
      "code": "csur_colony_of_suriname",
      "name": sur_1600_name if arg1_year == 1600 else "Colony of Suriname",
      "population": s_pop,
      "source": s_src,
      "source_year": s_syr,
      "border_source": "primary_hgis" if arg1_year >= 1700 else "border_pool_reconstructed",
      "geometry": sur_g,
    })
  if guf_g is not None:
    f_pop = guf_1820_pop
    f_src = "French Guiana Colonial Registers (1815) & OpenHistoricalMap" if f_pop is not None else ("OpenHistoricalMap (French Guiana)" if arg1_year >= 1700 else "OpenHistoricalMap & Wild Coast Border-Pool")
    f_syr = 1815 if f_pop is not None else arg1_year
    if f_pop is None and 1700 <= arg1_year <= 1810:
      f_pop = log_interp(guy_col_enums["Colony of French Guiana"], arg1_year)
      f_src = "PRETA Colonial Guianas Ledger & Cayenne Colonial Censuses"
      f_syr = arg1_year
    units.append({
      "code": "cguf_colony_of_french_guiana",
      "name": guf_1600_name if arg1_year == 1600 else "Colony of French Guiana",
      "population": f_pop,
      "source": f_src,
      "source_year": f_syr,
      "border_source": "primary_hgis" if arg1_year >= 1700 else "border_pool_reconstructed",
      "geometry": guf_g,
    })

  assign_non_colliding_ids(units)
  for u in units:
    u.setdefault("is_island", False)
    u.setdefault("is_city_state", False)
    u.setdefault("historically_invariant_border", False)
  return units, sorted(sources)


def build_brazil_post1822_units(arg0_src, arg1_year):
  """Builds historical Brazilian states/provinces (1830-2026) from IBGE geobr & geoBoundaries."""
  enums = arg0_src["enums"]
  bra_uf = enums["bra_uf"]
  units = []

  # Select boundary snapshot
  if arg1_year <= 1890:
    raw = dict(arg0_src["geobr"][1872])
    src_lbl = "IBGE Evolucao da Divisao Territorial (1872)"
    bs = "primary_hgis" if arg1_year >= 1872 else "border_pool_reconstructed"
    # Before 1850-09-05: Grao-Para = Para + Amazonas
    if arg1_year < 1850:
      raw["Grão-Pará"] = safe_union([raw.pop("Pará"), raw.pop("Amazonas")])
    # Before 1853-08-29: Sao Paulo = Sao Paulo + Parana
    if arg1_year < 1853:
      raw["São Paulo"] = safe_union([raw.pop("São Paulo"), raw.pop("Paraná")])
    # Before 1834: Municipio Neutro still inside Rio de Janeiro
    if arg1_year < 1834 and "Município neutro" in raw:
      raw["Rio de Janeiro"] = safe_union([raw["Rio de Janeiro"], raw.pop("Município neutro")])
  elif arg1_year < 1910:
    raw = dict(arg0_src["geobr"][1900])
    src_lbl = "IBGE Evolucao da Divisao Territorial (1900)"
    bs = "primary_hgis"
  elif arg1_year < 1920:
    raw = dict(arg0_src["geobr"][1911])
    src_lbl = "IBGE Evolucao da Divisao Territorial (1911)"
    bs = "primary_hgis"
  elif arg1_year < 1930:
    raw = dict(arg0_src["geobr"][1920])
    src_lbl = "IBGE Evolucao da Divisao Territorial (1920)"
    bs = "primary_hgis"
  elif arg1_year < 1940:
    raw = dict(arg0_src["geobr"][1933])
    src_lbl = "IBGE Evolucao da Divisao Territorial (1933)"
    bs = "primary_hgis"
  elif arg1_year < 1950:
    raw = dict(arg0_src["geobr"][1940])
    src_lbl = "IBGE Evolucao da Divisao Territorial (1940)"
    bs = "primary_hgis"
  elif arg1_year < 1960:
    raw = dict(arg0_src["geobr"][1950])
    src_lbl = "IBGE Evolucao da Divisao Territorial (1950)"
    bs = "primary_hgis"
    if arg1_year >= 1956 and "Território do Guaporé" in raw:
      raw["Território de Rondônia"] = raw.pop("Território do Guaporé")
  elif arg1_year < 1970:
    raw = dict(arg0_src["geobr"][1960])
    src_lbl = "IBGE Evolucao da Divisao Territorial (1960)"
    bs = "primary_hgis"
    if arg1_year >= 1962:
      if "Território de Roraima" not in raw and "Território do Rio Branco" in raw:
        raw["Território de Roraima"] = raw.pop("Território do Rio Branco")
      if "Território do Acre" in raw:
        raw["Acre"] = raw.pop("Território do Acre")
    if arg1_year >= 1964 and "Litígio MG/ES" in raw:
      raw["Minas Gerais"] = safe_union([raw["Minas Gerais"], raw.pop("Litígio MG/ES")])
  elif arg1_year < 1977:
    raw = dict(arg0_src["geobr"][1970])
    src_lbl = "IBGE Evolucao da Divisao Territorial (1970)"
    bs = "primary_hgis"
    if arg1_year >= 1975 and "Guanabara" in raw:
      raw["Rio de Janeiro"] = safe_union([raw["Rio de Janeiro"], raw.pop("Guanabara")])
  elif arg1_year < 1989:
    raw = dict(arg0_src["geobr"][1980])
    src_lbl = "IBGE Evolucao da Divisao Territorial (1980)"
    bs = "primary_hgis"
  elif arg1_year <= 1991:
    raw = dict(arg0_src["geobr"][1991])
    src_lbl = "IBGE Evolucao da Divisao Territorial (1991)"
    bs = "primary_hgis"
  else:
    raw = dict(arg0_src["bra_adm1"])
    src_lbl = "geoBoundaries BRA ADM1 & IBGE SIDRA"
    bs = "primary_hgis"

  # Canonical name normalisation map for SIDRA lookup
  canon_map = {
    "alagoas": "Alagoas", "amazonas": "Amazonas", "acre": "Acre", "territorio do acre": "Acre",
    "amapa": "Amapá", "territorio do amapa": "Amapá", "bahia": "Bahia",
    "brasilia": "Distrito Federal", "distrito federal": "Distrito Federal",
    "ceara": "Ceará", "espirito santo": "Espírito Santo", "goyaz": "Goiás", "goias": "Goiás",
    "maranhao": "Maranhão", "matto grosso": "Mato Grosso", "mato grosso": "Mato Grosso",
    "mato grosso do sul": "Mato Grosso do Sul", "minas geraes": "Minas Gerais", "minas gerais": "Minas Gerais",
    "para": "Pará", "parahyba": "Paraíba", "parahyba do norte": "Paraíba", "paraiba": "Paraíba",
    "parana": "Paraná", "pernambuco": "Pernambuco", "piauhy": "Piauí", "piaui": "Piauí",
    "rio granda do norte": "Rio Grande do Norte", "rio grande do norte": "Rio Grande do Norte",
    "rio grande do sul": "Rio Grande do Sul", "rio de janeiro": "Rio de Janeiro",
    "rio de jeneiro": "Rio de Janeiro",
    "rondonia": "Rondônia", "territorio do guapore": "Rondônia", "territorio de rondonia": "Rondônia",
    "roraima": "Roraima", "territorio do rio branco": "Roraima", "territorio de roraima": "Roraima",
    "santa catharina": "Santa Catarina", "santa catarina": "Santa Catarina",
    "sao paulo": "São Paulo", "sergipe": "Sergipe", "tocantins": "Tocantins",
  }

  has_guanabara = (arg1_year < 1975) and any(
    norm_text(k) in ("municipio neutro", "districto federal", "guanabara")
    or (norm_text(k) == "distrito federal" and arg1_year < 1960)
    for k in raw
  )
  has_brasilia = any(norm_text(k) in ("brasilia", "distrito federal") for k in raw) and arg1_year >= 1960
  has_tocantins = "Tocantins" in raw
  has_ms = "Mato Grosso do Sul" in raw
  has_rondonia = any("guapor" in norm_text(k) or "rondon" in norm_text(k) for k in raw)
  has_roraima = any("branco" in norm_text(k) or "roraima" in norm_text(k) for k in raw)
  has_amapa = any("amapa" in norm_text(k) for k in raw)
  has_noronha = any("noronha" in norm_text(k) for k in raw)

  for nm, geom in sorted(raw.items()):
    nk = norm_text(nm)
    pop = None
    is_island = False
    is_city_state = False

    if "litigio mg/es" in nk:
      pop = log_interp(enums["serra_aimores"], arg1_year) if 1940 <= arg1_year <= 1963 else None
    elif "litigio pi/ce" in nk:
      pop = None
    elif "noronha" in nk:
      is_island = True
      pop = log_interp(enums["noronha"], arg1_year) if 1942 <= arg1_year <= 1988 else None
    elif nk in ("municipio neutro", "districto federal") or (nk == "distrito federal" and arg1_year < 1960) or nk == "guanabara":
      is_city_state = True
      pop = log_interp(enums["guanabara"], arg1_year)
    elif nk == "grao-para":
      pop = log_interp(bra_uf["Pará"], arg1_year) + log_interp(bra_uf["Amazonas"], arg1_year)
    elif nk == "sao paulo" and arg1_year < 1853:
      pop = log_interp(bra_uf["São Paulo"], arg1_year) + log_interp(bra_uf["Paraná"], arg1_year)
    else:
      uf_key = canon_map.get(nk)
      if uf_key and uf_key in bra_uf:
        pop = log_interp(bra_uf[uf_key], arg1_year)
        # Adjust composite historical states so population matches exact historical polygon footprint
        if uf_key == "Rio de Janeiro" and arg1_year < 1975 and has_guanabara:
          # Subtract Guanabara/Distrito Federal from RJ only when SIDRA lumped them together
          gpop = log_interp(enums["guanabara"], arg1_year)
          if pop > gpop * 1.1:
            pop = pop - gpop
        elif uf_key == "Goiás":
          if not has_tocantins:
            pop += log_interp(bra_uf["Tocantins"], arg1_year)
          if not has_brasilia and arg1_year >= 1872:
            pass  # Pre-1960 SIDRA Goias already includes DF area before 1960
        elif uf_key == "Mato Grosso" and not has_ms:
          pop += log_interp(bra_uf["Mato Grosso do Sul"], arg1_year)
        elif uf_key == "Pará" and not has_amapa and arg1_year >= 1872:
          pass  # Pre-1950 SIDRA Para already includes Amapa
        elif uf_key == "Amazonas" and not has_roraima and arg1_year >= 1872:
          pass

    name_fix_map = {
      "rio de jeneiro": "Rio de Janeiro",
      "rio granda do norte": "Rio Grande do Norte",
    }
    disp_nm = name_fix_map.get(nk, nm)
    units.append({
      "code": "bra_" + re.sub(r"[^a-z0-9]+", "_", norm_text(disp_nm)).strip("_"),
      "name": vsu.sanitize_latin_name(disp_nm),
      "population": pop,
      "source": src_lbl,
      "source_year": arg1_year,
      "border_source": bs,
      "is_island": is_island,
      "is_city_state": is_city_state,
      "geometry": geom,
    })
  return units, src_lbl


def build_bolivia_post1825_units(arg0_src, arg1_year):
  """Builds historical Bolivian departments (1830-2026) from OHM + BOL_ADM1 + INE censuses."""
  bol_enums = arg0_src["enums"]["bol_dept"]
  if arg1_year >= 1941:
    raw = dict(arg0_src["bol_adm1"])
    src_lbl = "geoBoundaries BOL ADM1 & INE Censuses"
  else:
    bol_names = {
      "La Paz", "Cochabamba", "Chuquisaca", "Potosí", "Oruro",
      "Santa Cruz", "Tarija", "Beni", "Pando", "National Territory of the Colonies",
    }
    raw = get_ohm_polys(arg0_src, arg1_year, arg2_names=bol_names, arg3_admin_levels=("4",))
    src_lbl = "OpenHistoricalMap (Bolivia 1826-1940) & INE Censuses"

  units = []
  for nm, geom in sorted(raw.items()):
    ser = bol_enums.get(nm)
    pop = log_interp(ser, arg1_year) if ser else None
    units.append({
      "code": "bol_" + re.sub(r"[^a-z0-9]+", "_", norm_text(nm)).strip("_"),
      "name": vsu.sanitize_latin_name(nm),
      "population": pop,
      "source": src_lbl,
      "source_year": arg1_year,
      "border_source": "primary_hgis",
      "geometry": geom,
    })
  return units, src_lbl


def build_paraguay_post1811_units(arg0_src, arg1_year):
  """Builds historical Paraguay units (1830-2026) across 1906, 1945, 1973, and 1992 laws."""
  pry_enums = arg0_src["enums"]["pry_dept"]
  pry_adm1 = arg0_src["pry_adm1"]
  pry_modern_union = safe_union(list(pry_adm1.values()))

  if arg1_year >= 1992:
    raw = dict(pry_adm1)
    src_lbl = "geoBoundaries PRY ADM1 (Law 71/92) & INE Censuses"
    bs = "primary_hgis"
  elif arg1_year >= 1974:
    # 1973 Law 426 (enacted Dec 7, 1973; effective 1974-1991, 19 departments + Asuncion) from OHM anchor 1975
    pbox = box(-62.8, -27.7, -54.2, -19.2)
    ohm73 = get_ohm_polys(arg0_src, 1975, arg3_admin_levels=("4",), arg4_bbox=pbox)
    keep = {
      "Alto Paraguay", "Alto Paraná", "Amambay", "Boquerón", "Caaguazú", "Caazapá",
      "Canindeyu", "Capital District", "Central", "Chaco", "Concepción", "Cordillera",
      "Guairá", "Itapúa", "Misiones", "Nueva Asuncion", "Paraguarí", "Presidente Hayes",
      "San Pedro", "Ñeembucú",
    }
    raw = {("Asunción" if k == "Capital District" else ("Canindeyú" if k == "Canindeyu" else ("Nueva Asunción" if k == "Nueva Asuncion" else k))): v for k, v in ohm73.items() if k in keep}
    src_lbl = "OpenHistoricalMap (Paraguay Law 426/1973) & DGEEC Censuses"
    bs = "primary_hgis"
  elif arg1_year >= 1945:
    pbox = box(-62.8, -27.7, -54.2, -19.2)
    ohm45 = get_ohm_polys(arg0_src, 1950 if arg1_year < 1960 else 1965, arg3_admin_levels=("4",), arg4_bbox=pbox)
    keep = {
      "Alto Paraná", "Amambay", "Boquerón", "Caaguazú", "Caazapá", "Capital District",
      "Central", "Concepción", "Cordillera", "Guairá", "Itapúa", "Misiones",
      "Paraguarí", "Pilar", "Presidente Hayes", "San Pedro",
    }
    raw = {("Asunción" if k == "Capital District" else ("Ñeembucú" if k == "Pilar" else k)): v for k, v in ohm45.items() if k in keep}
    # Olimpo (later Alto Paraguay) sits in northeastern Chaco where Boqueron/Presidente Hayes don't cover
    if "ALTO PARAGUAY" in pry_adm1:
      covered = safe_union(list(raw.values()))
      olimpo = safe_clip(pry_modern_union.difference(covered), pry_modern_union)
      if olimpo is not None and olimpo.area > 0.05:
        raw["Olimpo"] = olimpo
    src_lbl = "OpenHistoricalMap (Paraguay Decree-Law 9484/1945) & DGEEC Censuses"
    bs = "primary_hgis"
  elif arg1_year >= 1906:
    pbox = box(-62.8, -27.7, -54.2, -19.2)
    ohm06 = get_ohm_polys(arg0_src, arg1_year, arg3_admin_levels=("4",), arg4_bbox=pbox)
    keep = {
      "Caazapá", "Caraguatay", "Concepción", "Encarnación", "Guairá",
      "Pilar", "Presidente Hayes", "San Ignacio", "San Pedro", "Yhú",
    }
    raw = {k: v for k, v in ohm06.items() if k in keep}
    # Fill Paraguari, Central/Villeta, Asuncion, and Northern Chaco (Olimpo/Boqueron) from 1945/modern border-pool
    for k, src_k in [("Asunción", "ASUNCION"), ("Central", "CENTRAL"), ("Paraguarí", "PARAGUARI")]:
      if src_k in pry_adm1:
        raw[k] = pry_adm1[src_k]
    covered = safe_union(list(raw.values()))
    chaco_adm = safe_union([pry_adm1["PRESIDENTE HAYES"], pry_adm1["BOQUERON"], pry_adm1["ALTO PARAGUAY"]])
    if arg1_year < 1938:
      ohm_disp = get_ohm_polys(arg0_src, arg1_year, arg2_names={"Chaco territorial dispute"}, arg3_admin_levels=("4",))
      chaco_src = safe_union([chaco_adm] + list(ohm_disp.values()))
      rem_chaco = safe_clip(chaco_src.difference(covered), chaco_src)
    else:
      rem_chaco = safe_clip(pry_modern_union.difference(covered), chaco_adm)
    if rem_chaco is not None and rem_chaco.area > 0.1:
      raw["Región Occidental (Chaco Boreal)"] = rem_chaco
    src_lbl = "OpenHistoricalMap (Paraguay Law 1906) & Border-Pool"
    bs = "border_pool_reconstructed"
  else:
    # 1830-1900 Pre-1906 historical Paraguayan comarcas/partidos (pre-1870 includes Formosa/Misiones borderlands via OHM)
    ohm_disp = get_ohm_polys(arg0_src, arg1_year, arg2_names={"Chaco territorial dispute", "Formosa territorial dispute", "South Rio Verde territorial dispute"}, arg3_admin_levels=("4",))
    raw = {
      "Asunción y Central": safe_union([pry_adm1["ASUNCION"], pry_adm1["CENTRAL"]]),
      "Cordillera y Paraguarí": safe_union([pry_adm1["CORDILLERA"], pry_adm1["PARAGUARI"]]),
      "Guairá, Caaguazú y Caazapá": safe_union([pry_adm1["GUAIRA"], pry_adm1["CAAGUAZU"], pry_adm1["CAAZAPA"], pry_adm1["ALTO PARANA"], pry_adm1["CANINDEYU"]]),
      "Concepción y San Pedro": safe_union([pry_adm1["CONCEPCION"], pry_adm1["SAN PEDRO"], pry_adm1["AMAMBAY"]]),
      "Misiones, Itapúa y Pilar": safe_union([pry_adm1["MISIONES"], pry_adm1["ITAPUA"], pry_adm1["ÑEEMBUCU"]]),
      "Gran Chaco Boreal": safe_union([pry_adm1["PRESIDENTE HAYES"], pry_adm1["BOQUERON"], pry_adm1["ALTO PARAGUAY"]] + list(ohm_disp.values())),
    }
    src_lbl = "OpenHistoricalMap & Pre-1906 Paraguay Border-Pool"
    bs = "border_pool_reconstructed"

  # Name matching into pry_dept enumerations (1846-1936 historical censuses + 1950-2026 DGEEC/INE)
  pry_norm = {norm_text(k): k for k in pry_enums}
  group_map = {
    "asuncion y central": ["Asunción", "Central"],
    "cordillera y paraguari": ["Cordillera", "Paraguarí"],
    "guaira, caaguazu y caazapa": ["Guairá", "Caaguazú", "Caazapá", "Alto Paraná", "Canindeyú"],
    "concepcion y san pedro": ["Concepción", "San Pedro", "Amambay"],
    "misiones, itapua y pilar": ["Misiones", "Itapúa", "Ñeembucú"],
    "gran chaco boreal": ["Presidente Hayes", "Boquerón", "Alto Paraguay"],
    "region occidental (chaco boreal)": ["Boquerón", "Alto Paraguay"],
    "caraguatay": ["Cordillera"],
    "encarnacion": ["Itapúa"],
    "pilar": ["Ñeembucú"],
    "san ignacio": ["Misiones"],
    "yhu": ["Caaguazú", "Alto Paraná", "Canindeyú"],
  }
  units = []
  for nm, geom in sorted(raw.items()):
    if geom is None or geom.is_empty:
      continue
    nk = norm_text(nm)
    pop = None
    if nk == "olimpo":
      pop = log_interp(pry_enums["Alto Paraguay"], arg1_year)
    elif nk == "chaco":
      pop = log_interp(pry_enums["Alto Paraguay"], arg1_year) * 0.45
    elif nk == "alto paraguay" and 1973 <= arg1_year <= 1991:
      pop = log_interp(pry_enums["Alto Paraguay"], arg1_year) * 0.55
    elif nk == "nueva asuncion":
      pop = log_interp({1972: 1180, 1982: 1426, 1992: 1685}, arg1_year)
    elif nk == "concepcion" and 1906 <= arg1_year < 1945:
      pop = log_interp(pry_enums["Concepción"], arg1_year) + log_interp(pry_enums["Amambay"], arg1_year)
    elif nk in group_map:
      pop = sum((log_interp(pry_enums[d], arg1_year) or 0.0) for d in group_map[nk] if d in pry_enums)
    elif nk in pry_norm:
      pop = log_interp(pry_enums[pry_norm[nk]], arg1_year)
    units.append({
      "code": "pry_" + re.sub(r"[^a-z0-9]+", "_", nk).strip("_"),
      "name": vsu.sanitize_latin_name(nm.title() if nm.isupper() else nm),
      "population": pop,
      "source": src_lbl,
      "source_year": arg1_year,
      "border_source": bs,
      "is_city_state": (nk == "asuncion"),
      "geometry": geom,
    })
  return units, src_lbl


def build_guianas_post1815_units(arg0_src, arg1_year):
  """Builds historical Guyana, Suriname, and French Guiana units (1830-2026)."""
  enums = arg0_src["enums"]
  units = []

  # 1. Guyana: 1838-1957 3 Counties (OHM), 1958-1979 9 Districts (ADM2/ADM1), 1980-2026 10 Regions (ADM1)
  guy_a1 = arg0_src["guy_adm1"]
  if arg1_year < 1958:
    ohm_guy = get_ohm_polys(arg0_src, max(1840, arg1_year), arg2_names={"Essequibo", "Demerara", "Berbice"}, arg3_admin_levels=("4",))
    if len(ohm_guy) < 3:
      ess_regs = ["Barina-Waini", "Pomeroon-Supenaam", "Essequibo Islands-West Demerara", "Cuyuni-Mazaruni", "Potaro-Siparuni", "Upper Takutu-Upper Essequibo"]
      dem_regs = ["Demerara-Mahaica", "Mahaica-Berbice"]
      ber_regs = ["East Berbice-Corentyne", "Upper Demerara-Berbice"]
      ohm_guy = {
        "Essequibo": safe_union([guy_a1[k] for k in ess_regs if k in guy_a1]),
        "Demerara": safe_union([guy_a1[k] for k in dem_regs if k in guy_a1]),
        "Berbice": safe_union([guy_a1[k] for k in ber_regs if k in guy_a1]),
      }
    for nm, g in sorted(ohm_guy.items()):
      pop = log_interp(enums["guy_counties"][nm], arg1_year)
      units.append({
        "code": "guy_cnty_" + norm_text(nm),
        "name": f"{nm} (British Guiana)",
        "population": pop,
        "source": "OpenHistoricalMap (British Guiana Counties) & Censuses 1851-1946",
        "source_year": arg1_year,
        "border_source": "primary_hgis",
        "geometry": g,
      })
  elif arg1_year < 1980:
    guy_a2 = arg0_src["guy_adm2"]
    reg3 = guy_a1["Essequibo Islands-West Demerara"]
    ei_g = safe_clip(safe_union([guy_a2["III-1 Essequibo Islands"], guy_a2["Essequibo I./L.B.E.River"]]), reg3)
    wd_g = safe_clip(reg3.difference(ei_g), reg3) if ei_g is not None else reg3
    d9 = {
      "North West": guy_a1["Barina-Waini"],
      "Essequibo": guy_a1["Pomeroon-Supenaam"],
      "Essequibo Islands": ei_g,
      "West Demerara": wd_g,
      "East Demerara": safe_union([guy_a1["Demerara-Mahaica"], guy_a1["Upper Demerara-Berbice"]]),
      "West Berbice": guy_a1["Mahaica-Berbice"],
      "East Berbice": guy_a1["East Berbice-Corentyne"],
      "Mazaruni-Potaro": safe_union([guy_a1["Cuyuni-Mazaruni"], guy_a1["Potaro-Siparuni"]]),
      "Rupununi": guy_a1["Upper Takutu-Upper Essequibo"],
    }
    for nm, g in sorted(d9.items()):
      pop = log_interp(enums["guy_districts_1958"][nm], arg1_year)
      units.append({
        "code": "guy_dist_" + re.sub(r"[^a-z0-9]+", "_", norm_text(nm)).strip("_"),
        "name": nm,
        "population": pop,
        "source": "British Guiana 1958 Districts Border-Pool & BoS 1960/1970",
        "source_year": arg1_year,
        "border_source": "border_pool_reconstructed",
        "geometry": g,
      })
  else:
    for nm, g in sorted(guy_a1.items()):
      fix_nm = "Barima-Waini" if nm == "Barina-Waini" else nm
      pop = log_interp(enums["guy_regions"][fix_nm], arg1_year)
      units.append({
        "code": "guy_" + re.sub(r"[^a-z0-9]+", "_", norm_text(fix_nm)).strip("_"),
        "name": fix_nm,
        "population": pop,
        "source": "geoBoundaries GUY ADM1 & BoS Censuses",
        "source_year": arg1_year,
        "border_source": "primary_hgis",
        "geometry": g,
      })

  # 2. Suriname: 1830-1958 7 Districts, 1959-1965 8 Districts, 1966-1984 9 Districts, 1985-2026 10 Districts
  sur1 = arg0_src["sur_adm1"]
  sur2 = arg0_src["sur_adm2"]
  sip_g = sur1["Sipaliwini"]
  kab_coe = safe_clip(safe_union([sur2["Kabalebo"], sur2["Coeroeni"]]), sip_g)
  bov_cop_sar = safe_clip(safe_union([sur2["Boven Coppename"], sur2["Boven Saramacca"]]), sip_g)
  bov_sur = safe_clip(sur2["Boven Suriname"], sip_g)
  tap_g = safe_clip(sur2["Tapanahony"], sip_g)

  if arg1_year < 1985:
    sur_units = {
      "Paramaribo": sur1["Paramaribo"],
      "Coronie": sur1["Coronie"],
      "Commewijne": sur1["Commewijne"],
      "Nickerie": safe_union([sur1["Nickerie"], kab_coe]),
      "Saramacca": safe_union([sur1["Saramacca"], bov_cop_sar]),
      "Marowijne": safe_union([sur1["Marowijne"], tap_g]),
    }
    if arg1_year < 1959:
      sur_units["Suriname District"] = safe_union([sur1["Wanica"], sur1["Para"], sur1["Brokopondo"], bov_sur])
    elif arg1_year < 1966:
      sur_units["Brokopondo"] = safe_union([sur1["Brokopondo"], bov_sur])
      sur_units["Suriname District"] = safe_union([sur1["Wanica"], sur1["Para"]])
    else:
      sur_units["Brokopondo"] = safe_union([sur1["Brokopondo"], bov_sur])
      sur_units["Para"] = sur1["Para"]
      sur_units["Suriname District"] = sur1["Wanica"]
    sur_src = "Suriname Pre-1985 Districts (ADM2 Resorts) & ABS Censuses"
    sur_bs = "border_pool_reconstructed"
  else:
    sur_units = dict(sur1)
    sur_src = "geoBoundaries SUR ADM1 & ABS Censuses"
    sur_bs = "primary_hgis"

  for nm, g in sorted(sur_units.items()):
    if nm == "Suriname District":
      pop = log_interp(enums["sur_district_pre1985"], arg1_year)
    else:
      pop = log_interp(enums["sur_10"][nm], arg1_year)
    units.append({
      "code": "sur_" + re.sub(r"[^a-z0-9]+", "_", norm_text(nm)).strip("_"),
      "name": nm,
      "population": pop,
      "source": sur_src,
      "source_year": arg1_year,
      "border_source": sur_bs,
      "is_city_state": (nm == "Paramaribo"),
      "geometry": g,
    })

  # 3. French Guiana: 1830-1929 Colony, 1930-1968 Cayenne + Territoire de l'Inini, 1969-2026 Arrondissements
  guf_c = arg0_src["guf_communes"]
  inini_codes = {"97352", "97353", "97356", "97357", "97358", "97360", "97362"}
  slm_codes = {"97306", "97311", "97352", "97353", "97357", "97360", "97361", "97362"}
  sg_codes = {"97301", "97308", "97314", "97356"}

  if arg1_year < 1930:
    guf_g = safe_union([g for _, g in guf_c.values()])
    pop = log_interp(enums["guf_total"], arg1_year)
    units.append({
      "code": "guf_colony",
      "name": "French Guiana",
      "population": pop,
      "source": "OpenHistoricalMap & INSEE Censuses",
      "source_year": arg1_year,
      "border_source": "primary_hgis",
      "geometry": guf_g,
    })
  elif arg1_year < 1969:
    g_inini = safe_union([g for c, (_, g) in guf_c.items() if c in inini_codes])
    g_cay = safe_union([g for c, (_, g) in guf_c.items() if c not in inini_codes])
    tot = log_interp(enums["guf_total"], arg1_year)
    p_inini = log_interp(enums["guf_inini"], arg1_year)
    units.append({
      "code": "guf_cayenne_coast",
      "name": "Cayenne (Coastal Guyane)",
      "population": max(1000.0, tot - p_inini),
      "source": "INSEE & Territoire de l'Inini Border-Pool",
      "source_year": arg1_year,
      "border_source": "border_pool_reconstructed",
      "geometry": g_cay,
    })
    units.append({
      "code": "guf_inini",
      "name": "Territoire de l'Inini",
      "population": p_inini,
      "source": "INSEE & Territoire de l'Inini Border-Pool",
      "source_year": arg1_year,
      "border_source": "border_pool_reconstructed",
      "geometry": g_inini,
    })
  elif arg1_year < 2022:
    g_slm = safe_union([g for c, (_, g) in guf_c.items() if c in slm_codes])
    g_cay = safe_union([g for c, (_, g) in guf_c.items() if c not in slm_codes])
    tot = log_interp(enums["guf_total"], arg1_year)
    # Historical SLM share ~22% in 1970 rising to ~34% in 2020 (INSEE)
    t_share = min(0.35, max(0.20, 0.20 + 0.14 * (arg1_year - 1969) / 52.0))
    units.append({
      "code": "guf_arr_cayenne",
      "name": "Arrondissement de Cayenne",
      "population": tot * (1.0 - t_share),
      "source": "INSEE French Guiana Communes & Censuses",
      "source_year": arg1_year,
      "border_source": "primary_hgis",
      "geometry": g_cay,
    })
    units.append({
      "code": "guf_arr_slm",
      "name": "Arrondissement de Saint-Laurent-du-Maroni",
      "population": tot * t_share,
      "source": "INSEE French Guiana Communes & Censuses",
      "source_year": arg1_year,
      "border_source": "primary_hgis",
      "geometry": g_slm,
    })
  else:
    g_slm = safe_union([g for c, (_, g) in guf_c.items() if c in slm_codes])
    g_sg = safe_union([g for c, (_, g) in guf_c.items() if c in sg_codes])
    g_cay = safe_union([g for c, (_, g) in guf_c.items() if c not in slm_codes and c not in sg_codes])
    tot = log_interp(enums["guf_total"], arg1_year)
    units.append({
      "code": "guf_arr_cayenne",
      "name": "Arrondissement de Cayenne",
      "population": tot * 0.625,
      "source": "INSEE French Guiana Communes (2022 Arrondissements)",
      "source_year": arg1_year,
      "border_source": "primary_hgis",
      "geometry": g_cay,
    })
    units.append({
      "code": "guf_arr_slm",
      "name": "Arrondissement de Saint-Laurent-du-Maroni",
      "population": tot * 0.345,
      "source": "INSEE French Guiana Communes (2022 Arrondissements)",
      "source_year": arg1_year,
      "border_source": "primary_hgis",
      "geometry": g_slm,
    })
    units.append({
      "code": "guf_arr_saint_georges",
      "name": "Arrondissement de Saint-Georges",
      "population": tot * 0.030,
      "source": "INSEE French Guiana Communes (2022 Arrondissements)",
      "source_year": arg1_year,
      "border_source": "primary_hgis",
      "geometry": g_sg,
    })

  return units


def get_geometry_regime_key(arg0_year):
  """Returns canonical geometry-snapshot key so identical boundary epochs share cached id_grid."""
  y = int(arg0_year)
  if y == 1500:
    return "1500_inca"
  if y == 1600:
    return "1600_early_colonial"
  if y <= 1710:
    return "1700_pre_minas_split"
  if y <= 1730:
    return "1720_minas_split"
  if y == 1740:
    return "1740_south_capts"
  if y == 1750:
    return "1750_madrid_goias_mt"
  if y <= 1810:
    return "1760_1810_pombal_bourbon"
  if y == 1820:
    return "1820_kingdom_brazil"
  if y == 1830:
    return "1830_imperial_pre_mn"
  if y == 1840:
    return "1840_imperial_tarija"
  if y == 1850:
    return "1850_imperial_beni"
  if y <= 1860:
    return "1860_imperial_parana_am"
  if y <= 1890:
    return "1870_1890_post_triple_all"
  if y == 1900:
    return "1900_pre_acre_colonias"
  if y == 1910:
    return "1910_post_acre_pry1906"
  if y == 1920:
    return "1920_bra1920"
  if y == 1930:
    return "1930_bra1933_inini"
  if y == 1940:
    return "1940_bra1940_pando_chaco"
  if y <= 1955:
    return "1950_1955_fed_terr"
  if y <= 1957:
    return "1956_1957_rondonia"
  if y == 1958:
    return "1958_guy_9dist"
  if y == 1959:
    return "1959_sur_brokopondo"
  if y <= 1961:
    return "1960_1961_brasilia_gb"
  if y <= 1963:
    return "1962_1963_acre_roraima"
  if y <= 1965:
    return "1964_1965_no_litigio_mges"
  if y <= 1968:
    return "1966_1968_sur_para"
  if y == 1969:
    return "1969_guf_arrond"
  if y <= 1973:
    return "1970_1973_bra1970"
  if y == 1974:
    return "1974_pry1973"
  if y <= 1976:
    return "1975_1976_rj_merged"
  if y <= 1979:
    return "1977_1979_ms_split"
  if y <= 1984:
    return "1980_1984_guy10"
  if y <= 1988:
    return "1985_1988_sur10"
  if y <= 1991:
    return "1989_1991_tocantins"
  if y <= 2021:
    return "1992_2021_modern"
  return "2022_2026_guf3"


def assign_non_colliding_ids(arg0_units):
  """Assigns contiguous IDs `1..N` (preserving list rasterisation order) so touching polygons never share `id % 20`."""
  n = len(arg0_units)
  if n == 0:
    return
  bnds = [u["geometry"].bounds for u in arg0_units]
  s_geoms = [u["geometry"].simplify(0.04, preserve_topology=True) for u in arg0_units]
  b_geoms = [sg.buffer(0.06) for sg in s_geoms]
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
  # Assign largest/most-connected units first across the 20 tab20 buckets
  order = sorted(range(n), key=lambda k: (-len(adj[k]), k))
  for idx in order:
    used_mods = {assigned[nb] % 20 for nb in adj[idx] if assigned[nb] is not None}
    pick = next((cand for cand in pool if (cand % 20) not in used_mods), pool[0])
    pool.remove(pick)
    assigned[idx] = pick
  for i, u in enumerate(arg0_units):
    u["id"] = assigned[i]


def build_units_for_year(arg0_src, arg1_year):
  """Constructs complete unit list + land mask + sources for HYDE year `arg1_year`."""
  y = int(arg1_year)
  if y == 1500:
    units, sources = build_inca_1500_units(arg0_src)
    return units, arg0_src["land_mask_1500"], sources

  if 1600 <= y <= 1820:
    units, sources = build_colonial_year_units(arg0_src, y)
    return units, arg0_src["land_mask_full"], sources

  bra_u, bra_src = build_brazil_post1822_units(arg0_src, y)
  bol_u, bol_src = build_bolivia_post1825_units(arg0_src, y)
  pry_u, pry_src = build_paraguay_post1811_units(arg0_src, y)
  guy_u = build_guianas_post1815_units(arg0_src, y)

  units = bra_u + bol_u + pry_u + guy_u
  assign_non_colliding_ids(units)
  for u in units:
    u.setdefault("is_island", False)
    u.setdefault("is_city_state", False)
    u.setdefault("historically_invariant_border", False)
  sources = sorted({bra_src, bol_src, pry_src, "Suriname ABS & geoBoundaries", "Guyana BoS & geoBoundaries", "INSEE French Guiana"})
  return units, arg0_src["land_mask_post"], sources


def snap_coastal_and_fill(arg0_id_grid, arg1_land_mask, arg2_units):
  """Snaps any remaining unmapped land pixels within 4 px of active units so coastal & frontier borders are clean."""
  if not np.any(arg0_id_grid > 0):
    return arg0_id_grid
  # Only snap missing land pixels that lie within 4 pixels of a rasterised unit
  from scipy.ndimage import binary_dilation
  near_fg = binary_dilation(arg0_id_grid > 0, iterations=4)
  missing = arg1_land_mask & (arg0_id_grid == 0) & near_fg
  if not np.any(missing):
    return arg0_id_grid
  sr, sc = np.where(arg0_id_grid > 0)
  mr, mc = np.where(missing)
  tree = cKDTree(np.column_stack([sr, sc]))
  _, nn_idx = tree.query(np.column_stack([mr, mc]))
  out = arg0_id_grid.copy()
  out[mr, mc] = arg0_id_grid[sr[nn_idx], sc[nn_idx]]
  return out


def render_contact_sheets(arg0_qa_years, arg1_out_dir):
  """Renders 3x2 multi-year contact sheets into `qa_visuals/` for rapid visual verification."""
  batches = [
    ("qa_contact_sheet_colonial_early.png", [1500, 1600, 1700, 1750, 1800, 1820]),
    ("qa_contact_sheet_republican.png", [1850, 1880, 1900, 1910, 1940, 1950]),
    ("qa_contact_sheet_modern.png", [1960, 1975, 1980, 1990, 2000, 2026]),
  ]
  for fn, yrs in batches:
    fig, axes = plt.subplots(2, 3, figsize=(16, 10), dpi=130)
    for ax, yr in zip(axes.flat, yrs):
      p = arg1_out_dir / f"qa_preta_{yr}.png"
      if p.exists():
        ax.imshow(Image.open(p))
      ax.set_title(f"PRETA {yr}", fontsize=10)
      ax.axis("off")
    plt.tight_layout()
    fig.savefig(arg1_out_dir / fn, bbox_inches="tight")
    plt.close(fig)


def main():
  RASTER_DIR.mkdir(parents=True, exist_ok=True)
  QA_DIR.mkdir(parents=True, exist_ok=True)

  # 1. Purge any legacy pre-2026 subadmin files & old QA PNGs
  for old_p in list(RASTER_DIR.glob("subadmin_*")):
    old_p.unlink()
  for old_qa in list(QA_DIR.glob("*.png")):
    old_qa.unlink()

  # 2. Write skipped years JSON for pre-state / unattested millennia (-10000..1400)
  all_hyde = vsu.get_canonical_hyde_years()
  skipped_rows = []
  active_years = []
  for y in all_hyde:
    if y < EARLIEST_ATTESTED_YEAR:
      skipped_rows.append({
        "year": int(y),
        "reason": (
          "Pre-state Holocene and Formative/Regional horizons prior to attested Inca "
          "Tawantinsuyu huamanis (1438 AD) and Iberian colonial captaincies/governorates (1534-1595 AD)."
        ),
        "attested_earliest_year": EARLIEST_ATTESTED_YEAR,
      })
    else:
      active_years.append(y)

  skip_path = vsu.write_skipped_years_json(str(SUBADMIN_DIR), "PRETA", skipped_rows)
  print(f"[2] Wrote {len(skipped_rows)} skipped years to {skip_path}", flush=True)

  # 3. Load all HGIS & demographic sources
  src = load_all_sources()

  # 4. Rasterise by cached geometry regime and write all 104 attested HYDE years
  grid_cache = {}
  qa_years = {
    1500, 1600, 1700, 1750, 1780, 1800, 1820, 1850, 1870,
    1900, 1920, 1940, 1960, 1975, 2000, 2026,
  }

  print(f"[3] Building {len(active_years)} attested HYDE subadmin rasters ({active_years[0]}..{active_years[-1]})...", flush=True)
  for yr in active_years:
    units, land_mask, sources = build_units_for_year(src, yr)
    rname = get_geometry_regime_key(yr)
    rkey = (rname, tuple((int(u["id"]), u["code"]) for u in units))
    if rkey not in grid_cache:
      id_grid = vsu.rasterise_geometries_vectorised(units, land_mask, arg2_min_non_island_px=4)
      id_grid = snap_coastal_and_fill(id_grid, land_mask, units)
      id_grid = vsu.fill_interior_land_holes(id_grid, land_mask, arg2_max_hole_px=80)
      # Re-absorb any sliver < 4px after coastal fill
      unique_ids, counts = np.unique(id_grid, return_counts=True)
      uid_map = {int(u["id"]): u for u in units}
      for uid, cnt in zip(unique_ids, counts):
        if uid <= 0 or cnt >= 4:
          continue
        u = uid_map.get(int(uid), {})
        if u.get("is_island") or u.get("is_city_state"):
          continue
        pts = np.argwhere(id_grid == uid)
        nbrs = {}
        for py, px in pts:
          for dy, dx in ((-1, 0), (1, 0), (0, -1), (0, 1)):
            ny, nx = py + dy, (px + dx) % vsu.GRID_W
            if 0 <= ny < vsu.GRID_H:
              nid = int(id_grid[ny, nx])
              if nid > 0 and nid != uid:
                nbrs[nid] = nbrs.get(nid, 0) + 1
        if nbrs:
          id_grid[id_grid == uid] = max(nbrs, key=nbrs.get)
      grid_cache[rkey] = id_grid
    else:
      id_grid = grid_cache[rkey]

    png_path = RASTER_DIR / f"subadmin_id_{yr}.png"
    meta_path = RASTER_DIR / f"subadmin_meta_{yr}.json"
    meta = vsu.write_subadmin_raster_and_meta(
      id_grid, units, str(png_path), str(meta_path), "PRETA", yr, sources
    )

    if yr in qa_years:
      qa_out = QA_DIR / f"qa_preta_{yr}.png"
      vsu.render_subadmin_qa_visual("PRETA", yr, str(png_path), str(meta_path), str(qa_out))
      tot_pop = sum(float(u["population"]) for u in meta["units"] if u.get("population") is not None)
      print(f"  [QA {yr:4d}] units={meta['unit_count']:3d} | pop={tot_pop:13,.0f} | regime={rname}", flush=True)

  print(f"[4] Completed {len(active_years)} attested rasters + {len(qa_years)} QA renders.", flush=True)


if __name__ == "__main__":
  main()
