"""Builds contemporaneous, historically attested sub-administrative HGIS rasters
(`subadmin_id_<year>.png`, 4320x2160 rgb24_big_endian), `subadmin_meta_<year>.json`
(`schema_version: "3.0_attested_subadmin"`), `subadmin_skipped_years.json`, and
dual-panel QA visuals for Operation Viscount macro-region PRETA across all 219
canonical HYDE years (-10000..2026).

Primary Sources:
  - Luis Teixeira (1574) & Jorge Pimentel Cintra (2013) Capitanias Hereditarias (1534-1621, georeferenced)
  - Colonial Brazil 1750 Captaincies Plate (georeferenced river/watershed boundaries)
  - OpenHistoricalMap (OHM) South America admin boundaries (Inca 1438-1533,
    Bolivia 1826-1938, Paraguay 1906/1945/1973, Guyana 1838-1958, Ecuador 1861-1942)
  - Werner Stangl HGIS de las Indias (1701-1808): `the_geom.gpkg` + `demografia_territorios.gpkg`
  - IBGE / IPEA `geobr` Evolucao da Divisao Territorial do Brasil (1872-1991)
  - IBGE Censo Geral do Imperio (1872), SIDRA Table 1286 (1872-2010), SIDRA 4709 (2022)
  - INE Bolivia (1831-2024), INEI Peru (1876-2024), INE Paraguay (1950-2022), BoS Guyana (1946-2021),
    ABS Suriname (1921-2012), INSEE French Guiana (1891-2023)
  - geoBoundaries ADM1/ADM2 (BRA, BOL, PER, PRY, GUY, SUR) & INSEE GUF communes
  - SVEA `atlas_defacto` (strictly z = 1 outer fallback only where needed)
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
from scipy import ndimage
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

GEOREF_DIR = SVEA_ROOT / ".agents/skills/population-regional-study/scripts/georef_trace"
sys.path.insert(0, str(GEOREF_DIR))
import render_side_by_side_qa as rsqa

sys.stdout.reconfigure(encoding="utf-8")

SUBADMIN_DIR = PRETA_DIR / "_shared/subadmin_hgis"
RAW_DIR = SUBADMIN_DIR / "raw_sources"
PLATES_DIR = RAW_DIR / "plates"
RASTER_DIR = SUBADMIN_DIR / "rasters"
QA_DIR = SUBADMIN_DIR / "qa_visuals"
OVERLAY_DIR = QA_DIR / "overlay_checks"

PRETA_DOMAIN_PNG = PRETA_DIR / "_shared/sites_preta_amazon_brazil/config/preta_domain_mask.png"
QUIPU_RAW_DIR = POP_REG_DIR / "QUIPU/_shared/subadmin_hgis/raw_sources"
QUIPU_PARSED_DIR = POP_REG_DIR / "QUIPU/_shared/subadmin_hgis/parsed"
QUIPU_RASTER_DIR = POP_REG_DIR / "QUIPU/_shared/subadmin_hgis/rasters"

OHM_SA_PATH = QUIPU_RAW_DIR / "ohm_sa_admin.geojson"
OHM_EXTRA_CACHE = RAW_DIR / "ohm_preta_extra_cache.geojson"
HGIS_GEOM_GPKG = QUIPU_RAW_DIR / "hgis_indias/the_geom.gpkg"
HGIS_DEMO_GPKG = QUIPU_RAW_DIR / "hgis_indias/demografia_territorios.gpkg"
TRACED_CAP_1600 = SUBADMIN_DIR / "parsed/plates/capitanias_cintra_1534/traced_capitanias_1600.geojson"
TRACED_BRA_1750 = SUBADMIN_DIR / "parsed/plates/brasil_colonial_1750/traced_brasil_1750.geojson"
WARPED_1534_PNG = SUBADMIN_DIR / "parsed/plates/capitanias_cintra_1534/warped.png"
WARPED_1534_META = SUBADMIN_DIR / "parsed/plates/capitanias_cintra_1534/warped.png.meta.json"
WARPED_1750_PNG = SUBADMIN_DIR / "parsed/plates/brasil_colonial_1750/warped.png"
WARPED_1750_META = SUBADMIN_DIR / "parsed/plates/brasil_colonial_1750/warped.png.meta.json"
AMAZON_WATERSHED_GJ = RAW_DIR / "amazon_basin_watershed.geojson"
UCAYALI_WATERSHED_GJ = RAW_DIR / "ucayali_southern_amazon_watershed.geojson"
GUAIRA_WATERSHED_GJ = RAW_DIR / "guaira_uruguay_watershed.geojson"
QUIPU_SPLIT_LINKS_JSON = RAW_DIR / "quipu_preta_split_links.json"

GEOBR_DIR = RAW_DIR / "geobr_states"
GB_DIR = RAW_DIR / "geoboundaries"
BOL_GB_ADM1 = QUIPU_RAW_DIR / "geoboundaries/BOL_ADM1.geojson"
PER_GB_ADM1 = QUIPU_RAW_DIR / "geoboundaries/PER_ADM1.geojson"
QUIPU_ENUM_JSON = QUIPU_RAW_DIR / "eda_part3_enumerations.json"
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
PERU_CH_JSON5 = PRETA_DIR / "3.post_independence/5.amazonian_peru_independence/amazonian_peru_independence.json5"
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
    if (pts[0][0] - yr) > 15:
      return None
    return pts[0][1]
  if yr >= pts[-1][0]:
    if (yr - pts[-1][0]) > 15:
      return None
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


def keep_significant_components(arg0_geom, arg1_min_area=0.04):
  """Drops tiny detached polygon sliver components (< arg1_min_area deg^2) while keeping main core."""
  g = repair_geom(arg0_geom)
  if g is None or g.geom_type == "Polygon":
    return g
  polys = sorted(list(g.geoms), key=lambda p: p.area, reverse=True)
  if not polys:
    return None
  kept = [p for p in polys if p.area >= arg1_min_area]
  if not kept:
    kept = [polys[0]]
  return repair_geom(kept[0] if len(kept) == 1 else MultiPolygon(kept))


def mask_to_polygon(arg0_bool_mask):
  """Converts a 2160x4320 boolean mask into an exact Shapely MultiPolygon via horizontal run-boxes."""
  dlon = 360.0 / vsu.GRID_W
  dlat = 180.0 / vsu.GRID_H
  boxes = []
  rs_active = np.where(np.any(arg0_bool_mask, axis=1))[0]
  for r in rs_active:
    row = arg0_bool_mask[r]
    lat_t = 90.0 - int(r) * dlat
    lat_b = 90.0 - (int(r) + 1) * dlat
    padded = np.concatenate(([False], row, [False]))
    starts = np.where(~padded[:-1] & padded[1:])[0]
    ends = np.where(padded[:-1] & ~padded[1:])[0]
    for cs, ce in zip(starts, ends):
      boxes.append(box(-180.0 + int(cs) * dlon, lat_b, -180.0 + int(ce) * dlon, lat_t))
  return repair_geom(unary_union(boxes)) if boxes else None


def load_all_sources():
  """Loads all cached historical GIS and demographic datasets into memory."""
  print("[1] Loading PRETA HGIS sources & enumerations...", flush=True)
  src = {}

  # 1. Domain land masks (full PRETA mask vs post-independence mask)
  dom_rgba = np.array(Image.open(PRETA_DOMAIN_PNG).convert("RGBA"))
  preta_dom_bool = (dom_rgba[:, :, 3] > 0) & (
    (dom_rgba[:, :, 0].astype(np.int32) + dom_rgba[:, :, 1] + dom_rgba[:, :, 2]) > 0
  )
  land_mask_full = fill_small_mask_pinholes(
    vsu.load_domain_land_mask(str(SVEA_ROOT), str(PRETA_DOMAIN_PNG)), arg1_max_px=30
  )
  # Prune stray detached Western Cordillera / Altiplano border specks (< 100 px west of -58W)
  dlbl, dnc = ndimage.label(land_mask_full, structure=np.ones((3, 3), dtype=bool))
  for cid in range(1, dnc + 1):
    comp_m = (dlbl == cid)
    sz = int(np.sum(comp_m))
    if sz < 100:
      _, cs = np.where(comp_m)
      mean_lon = -180.0 + float(np.mean(cs)) * (360.0 / vsu.GRID_W)
      if mean_lon < -58.0:
        land_mask_full[comp_m] = False
        preta_dom_bool[comp_m] = False
  ne_countries = load_geojson_units(NE10_ADM0_PATH, "ADM0_A3")

  # 2. Modern geoBoundaries ADM1 + SUR ADM2 + PER ADM1 + GUF communes
  src["bra_adm1"] = {k: strip_small_interiors(v) for k, v in load_geojson_units(GB_DIR / "BRA_ADM1.geojson").items()}
  src["bol_adm1"] = load_geojson_units(BOL_GB_ADM1)
  src["per_adm1"] = {k: strip_small_interiors(v) for k, v in load_geojson_units(PER_GB_ADM1).items()}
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
  preta_dom_geom = mask_to_polygon(preta_dom_bool)
  src["preta_dom_bool"] = preta_dom_bool
  src["preta_dom_geom"] = preta_dom_geom

  bol_preta_adm1 = safe_union([
    src["bol_adm1"][k] for k in ("Beni", "Pando", "Santa Cruz") if k in src["bol_adm1"]
  ])
  per_preta_adm1 = safe_union([
    src["per_adm1"][k] for k in ("Loreto", "Amazonas", "San Martín", "Madre de Dios", "Ucayali")
    if k in src["per_adm1"]
  ])
  post_country_union = safe_union([
    ne_countries["BRA"], bol_preta_adm1, per_preta_adm1, ne_countries["PRY"],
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

  # Pre-Columbian 1500 PRETA core frontier mask (Bolivia/Brazil/Paraguay + Amazonian Peru/Ecuador inside PRETA)
  bol_bra_pry_union = safe_union([ne_countries["BOL"], ne_countries["BRA"], ne_countries["PRY"]])
  src["bol_bra_pry_union"] = bol_bra_pry_union
  src["land_mask_1500"] = land_mask_full

  # 3. IBGE geobr historical states (1872..1991)
  src["geobr"] = {
    y: load_geobr_year(y)
    for y in [1872, 1900, 1911, 1920, 1933, 1940, 1950, 1960, 1970, 1980, 1991]
  }

  # 3b. Georeferenced traced plates (1534/1600 Capitanias & 1750 Colonial Brazil) & physical watersheds
  with open(TRACED_CAP_1600, "r", encoding="utf-8") as fh:
    cap_gj = json.load(fh)
  src["traced_cap_1600"] = [
    {
      "code": str(ft["properties"]["code"]),
      "name": str(ft["properties"]["name"]),
      "is_historically_straight_parallel": bool(ft["properties"].get("is_historically_straight_parallel", True)),
      "geometry": repair_geom(shape(ft["geometry"])),
    }
    for ft in cap_gj.get("features", [])
    if ft.get("geometry")
  ]
  with open(TRACED_BRA_1750, "r", encoding="utf-8") as fh:
    b50_gj = json.load(fh)
  src["traced_bra_1750"] = {
    str(ft["properties"]["name"]): strip_small_interiors(repair_geom(shape(ft["geometry"])))
    for ft in b50_gj.get("features", [])
    if ft.get("geometry")
  }
  with open(AMAZON_WATERSHED_GJ, "r", encoding="utf-8") as fh:
    src["amazon_ws"] = repair_geom(shape(json.load(fh)["features"][0]["geometry"]))
  with open(UCAYALI_WATERSHED_GJ, "r", encoding="utf-8") as fh:
    src["ucayali_ws"] = repair_geom(shape(json.load(fh)["features"][0]["geometry"]))
  with open(GUAIRA_WATERSHED_GJ, "r", encoding="utf-8") as fh:
    src["guaira_ws"] = repair_geom(shape(json.load(fh)["features"][0]["geometry"]))
  with open(QUIPU_SPLIT_LINKS_JSON, "r", encoding="utf-8") as fh:
    src["quipu_splits"] = json.load(fh)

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

  if OHM_EXTRA_CACHE.exists():
    with open(OHM_EXTRA_CACHE, "r", encoding="utf-8") as fh:
      ex_gj = json.load(fh)
    for ft in ex_gj.get("features", []):
      p = ft["properties"]
      ohm_feats.append({
        "al": str(p.get("al") or "4"),
        "name": str(p["name"]),
        "y0": parse_date_float(p.get("start_date"), -99999),
        "y1": parse_date_float(p.get("end_date"), 99999),
        "geom": repair_geom(shape(ft["geometry"])),
      })
  src["ohm"] = ohm_feats

  # 5. Werner Stangl HGIS de las Indias (the_geom.gpkg LCG filtered strictly by LCG_All_levels.tab to exclude unadministered Fronteras)
  lcg_levels = {}
  lcg_levels_tab = QUIPU_RAW_DIR / "national_hgis/hgis_indias_1701_1808/LCG_All_levels.tab"
  if lcg_levels_tab.exists():
    with open(lcg_levels_tab, "r", encoding="utf-8-sig", errors="replace") as fh:
      for line in fh:
        parts = line.strip().strip('"').split(";")
        if len(parts) >= 8 and parts[0] != "ID":
          lcg_levels.setdefault(parts[1].strip(), set()).add(parts[7].strip())

  hgis_provs = {}
  hgis_ext = {}
  hgis_per_sub = {}
  con = sqlite3.connect(str(HGIS_GEOM_GPKG))
  for reg, prov, nm, ilcg, blob in con.execute("SELECT Region, Province_1, Name, ILCG_ID, geom FROM LCG").fetchall():
    nivs = lcg_levels.get(str(ilcg or "").strip(), set())
    nm_s = str(nm or "").strip()
    prov_s = str(prov or reg).strip()
    if nivs:
      # Strictly exclude Fronteras-only unadministered interior fillers (Paititi, Chaco, Caguan, Bajo Putumayo, etc.) and lakes/extranjero
      if ("Fronteras" in nivs or "Extranjero" in nivs) and "Jurisdiccion" not in nivs and "Intendencia" not in nivs:
        continue
      if "Jurisdiccion" not in nivs and "Intendencia" not in nivs and "Partido" not in nivs:
        continue
    if prov_s in ("Paititi", "Chaco", "Caguan") or nm_s in ("Guaycurus", "Lago Titicaca", "Lago Poopo"):
      continue
    if reg in ("CHA", "RPL", "QUI", "NGR", "PER"):
      g = safe_clip(parse_gpkg_wkb(blob), PRETA_BBOX)
      if g is None or g.area <= 0.002:
        continue
      if reg == "PER" and prov == "Trujillo" and nm_s in ("Chachapoyas", "Moyobamba", "Luya y Chillaos", "Luya y Chillaos a Pimpincos"):
        sub_k = "Luya y Chillaos" if "Luya" in nm_s else nm_s
        hgis_per_sub[sub_k] = safe_union([hgis_per_sub[sub_k], g]) if sub_k in hgis_per_sub else g
      else:
        key = (str(reg), str(prov or reg))
        hgis_provs[key] = safe_union([hgis_provs[key], g]) if key in hgis_provs else g
    elif reg == "EXT" and prov in ("Brasil", "Guayana"):
      g = safe_clip(parse_gpkg_wkb(blob), PRETA_BBOX)
      if g is not None and g.area > 0.002:
        hgis_ext[(str(prov), str(nm))] = g
  con.close()

  # Replace artificial -6.00 deg S schematic cut between Maynas (QUI) and Paititi (PER)
  # with the physical Maranon-Solimoes vs Ucayali-Jurua watershed divide.
  if ("QUI", "Maynas") in hgis_provs and ("PER", "Paititi") in hgis_provs:
    uc_ws = src["ucayali_ws"]
    mp_u = safe_union([hgis_provs[("QUI", "Maynas")], hgis_provs[("PER", "Paititi")]])
    if mp_u is not None and uc_ws is not None:
      maynas_ws = repair_geom(mp_u.difference(uc_ws))
      paititi_ws = safe_clip(mp_u, uc_ws)
      if maynas_ws is not None and paititi_ws is not None:
        hgis_provs[("QUI", "Maynas")] = maynas_ws
        hgis_provs[("PER", "Paititi")] = paititi_ws

  src["hgis_provs"] = hgis_provs
  src["hgis_per_sub"] = hgis_per_sub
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

  # 6. Enumerations: IBGE SIDRA 1286 + SIDRA 2022 + Brazil/Bolivia/Paraguay/Guianas/Peru/Ecuador series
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

  def scale_cap(arg0_v1822, arg1_v1776, arg2_reg_key, arg3_has_1776=False):
    rpop = col_regs[arg2_reg_key]["population"]
    v1819 = round(arg0_v1822 * 0.94)
    out_s = {1819: round(v1819), 1822: round(arg0_v1822)}
    if arg3_has_1776 and arg1_v1776 > 0:
      t_00 = (rpop["1800"] - rpop["1776"]) / max(1.0, (rpop["1819"] - rpop["1776"]))
      v1800 = arg1_v1776 * ((v1819 / max(1.0, arg1_v1776)) ** max(0.0, min(1.0, t_00)))
      out_s[1776] = round(arg1_v1776)
      out_s[1800] = round(v1800)
    return out_s

  # Veloso de Oliveira (1819) primary totals override 1819 where directly attested
  veloso_1819 = {
    "Minas Geraes": 631885, "Rio de Janeiro": 510000, "Bahia": 477912,
    "Pernambuco": 371409, "São Paulo": 238323, "Maranhão": 200000,
    "Goyaz": 63168, "Matto Grosso": 37396,
  }
  # Keep only directly enumerated 1776 Alden (1963) captaincies; leave subordinate 1776/1750 shares unenumerated
  alden_1776_base = {
    "Minas Geraes": (319769, "cbr_minas_goias_mato_grosso", True),
    "Goyaz": (55515, "cbr_minas_goias_mato_grosso", True),
    "Matto Grosso": (20966, "cbr_minas_goias_mato_grosso", True),
    "Bahia": (247692, "cbr_bahia_sergipe", True),
    "Sergipe": (0, "cbr_bahia_sergipe", False),
    "Pernambuco": (106953, "cbr_pernambuco_northeast", True),
    "Alagôas": (0, "cbr_pernambuco_northeast", False),
    "Parahyba": (0, "cbr_pernambuco_northeast", False),
    "Rio Grande do Norte": (0, "cbr_pernambuco_northeast", False),
    "Ceará": (0, "cbr_pernambuco_northeast", False),
    "Maranhão": (30820, "cbr_maranhao_piaui", True),
    "Piauhy": (0, "cbr_maranhao_piaui", False),
    "Pará": (44315, "cbr_grao_para_rio_negro", True),
    "Amazonas": (0, "cbr_grao_para_rio_negro", False),
    "Rio de Janeiro": (153600, "cbr_rio_sao_paulo_sul", True),
    "Espirito Santo": (0, "cbr_rio_sao_paulo_sul", False),
    "Santa Catharina": (0, "cbr_rio_sao_paulo_sul", False),
    "Rio Grande do Sul": (0, "cbr_rio_sao_paulo_sul", False),
    "São Paulo": (102200, "cbr_rio_sao_paulo_sul", True),
    "Paraná": (0, "cbr_rio_sao_paulo_sul", False),
    "Município neutro": (0, "cbr_rio_sao_paulo_sul", False),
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
  for gkey, (v1776, regk, has_1776) in alden_1776_base.items():
    if gkey == "Município neutro":
      bra_colonial_provs[gkey] = {1819: 0, 1822: 0}
      continue
    v1822 = bra_uf[g72_to_uf[gkey]][1822]
    ser = scale_cap(v1822, v1776, regk, has_1776)
    if gkey in veloso_1819:
      ser[1819] = veloso_1819[gkey]
      if has_1776 and v1776 > 0:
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

  # --- Amazonian Peru & Pre-1942 Ecuador (INEI & INEC from QUIPU + PRETA ch5) ---
  per_ch = load_json5(PERU_CH_JSON5)["regions"]
  per_dept = {}
  for rk, robj in per_ch.items():
    nm = str(robj.get("name") or "").strip()
    ser = {int(yr): float(v) for yr, v in robj.get("population", {}).items()}
    if nm == "San Martín" and 1907 in ser and ser[1907] <= 10:
      ser.pop(1907)
    per_dept[nm] = ser
  if QUIPU_ENUM_JSON.exists():
    with open(QUIPU_ENUM_JSON, "r", encoding="utf-8") as fh:
      qenum = json.load(fh)
    per_q = qenum.get("post_independence_censuses", {}).get("peru", {})
    for nm, uvals in per_q.get("statoids_1876_2007", {}).get("units", {}).items():
      if nm in ("Cusco", "Loreto", "Amazonas", "Ucayali", "Madre de Dios", "San Martín"):
        s = per_dept.setdefault(nm, {})
        for ccol, val in uvals.items():
          if "1907" in str(ccol) and nm == "San Martín":
            continue
          m = re.search(r"(\d{4})", str(ccol))
          if m and isinstance(val, (int, float)):
            s.setdefault(int(m.group(1)), float(val))
    for nm, val in per_q.get("inei_2024_projection", {}).items():
      if nm in per_dept and isinstance(val, (int, float)):
        per_dept[nm].setdefault(2024, float(val))
  for nm in per_dept:
    if 2025 in per_dept[nm] and 2024 in per_dept[nm] and 2026 not in per_dept[nm]:
      per_dept[nm][2026] = round(per_dept[nm][2025] * 1.012)
  # Early post-independence Peru Amazonas anchor (1830-1850) consistent with 1876 INEI
  if "Amazonas" in per_dept and 1830 not in per_dept["Amazonas"]:
    per_dept["Amazonas"][1830] = 27680.0
    per_dept["Amazonas"][1850] = 29800.0
  enums["per_dept"] = per_dept

  enums["ecu_dept"] = {
    "Oriente": {1870: 15850, 1889: 28000, 1900: 38611},
    "Napo Pastaza": {1912: 32000, 1920: 42000, 1930: 44000, 1940: 39867},
    "Santiago Zamora": {1912: 24000, 1920: 30000, 1930: 32000, 1940: 33135},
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


def apply_quipu_split_meta(arg0_units, arg1_src, arg2_year):
  """Attaches coordinated PRETA-QUIPU split metadata (`linked_entity_id`, `split_share`, `full_entity_population`)."""
  splits = arg1_src.get("quipu_splits", {}).get(str(int(arg2_year)), {})
  if not splits:
    return
  for u in arg0_units:
    rec = splits.get(u["code"])
    if not rec:
      continue
    u["linked_entity_id"] = rec["linked_entity_id"]
    u["split_across_regions"] = rec.get("split_across_regions", ["PRETA", "QUIPU"])
    u["split_share"] = float(rec["split_share"])
    if rec.get("full_entity_population") is not None:
      u["full_entity_population"] = float(rec["full_entity_population"])
      u["population"] = round(u["full_entity_population"] * u["split_share"], 2)
    elif rec.get("population") is not None and u.get("population") is None:
      u["population"] = float(rec["population"])


def build_inca_1500_units(arg0_src):
  """1500 AD: Attested Inca Tawantinsuyu Collasuyu/Antisuyu huamanis (1438-1533) inside PRETA domain."""
  preta_inca_huamanis = {
    "Antisuyo", "Chachapoya", "Cochabamba", "Collahuaya", "Huacrachuco",
    "Huamachuco", "Huancabamba", "Kiri-kiri", "Moyobamba", "Palta",
    "Paucartambo", "Shibipo",
  }
  dom_geom = arg0_src["preta_dom_geom"]
  units = []
  huamanis = get_ohm_polys(arg0_src, 1500, arg2_names=preta_inca_huamanis, arg3_admin_levels=("2", "4"))
  for idx, (nm, geom) in enumerate(sorted(huamanis.items()), start=1):
    clipped = keep_significant_components(safe_clip(geom, dom_geom), 0.02)
    if clipped is None or clipped.is_empty:
      continue
    slug = re.sub(r"[^a-z0-9]+", "_", norm_text(nm)).strip("_")
    code = f"inca_{slug}" if nm in ("Cochabamba", "Kiri-kiri") else f"ohm_1500_{slug}"
    units.append({
      "id": idx,
      "code": code,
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
  apply_quipu_split_meta(units, arg0_src, 1500)
  assign_non_colliding_ids(units)
  return units, ["OpenHistoricalMap (Inca Tawantinsuyu Collasuyu/Antisuyu 1438-1533)"]


def build_colonial_brazil_captaincies(arg0_src, arg1_year):
  """Reconstructs contemporaneous colonial Brazilian captaincies (1600, 1700-1820).

  - 1600: Authentic 15 Capitanias Hereditarias (1534-1621) traced from georeferenced
    Cintra (2013) / Luis Teixeira (1574) plate with straight latitudinal parallels west
    to the Treaty of Tordesillas Meridian (~48.74 deg W).
  - 1700-1820: IBGE 1872 provincial cores with northern/central Amazon-Cerrado-Mato Grosso
    captaincy boundaries traced from the georeferenced 1750 Colonial Brazil plate
    (natural river/watershed borders replacing artificial rectangular cuts).
  """
  if arg1_year == 1600:
    out = []
    for cap in arg0_src["traced_cap_1600"]:
      g = safe_clip(cap["geometry"], arg0_src["preta_dom_geom"])
      if g is None or g.is_empty:
        continue
      out.append({
        "code": cap["code"],
        "name": cap["name"],
        "population": None,
        "source": "Luis Teixeira (1574) & Jorge Pimentel Cintra (2013) Capitanias Hereditarias (1534-1621)",
        "source_year": 1600,
        "border_source": "plate_traced",
        "plate_source_id": "capitanias_cintra_1534",
        "is_historically_straight_parallel": bool(cap.get("is_historically_straight_parallel", True)),
        "is_survey_border": True,
        "geometry": g,
      })
    bra_ext = safe_union([u["geometry"] for u in out])
    return out, bra_ext

  g72 = arg0_src["geobr"][1872]
  bra_base = safe_union(list(g72.values()))
  bra_ext = bra_base

  # Authentic 1750 Colonial Brazil plate watershed extent
  b50 = arg0_src.get("traced_bra_1750", {})
  col_provs = arg0_src["enums"]["bra_colonial_provs"]
  if arg1_year == 1750 and len(b50) >= 11:
    enum_1750_map = [
      ("Capitania do Grao-Para", ["Amazonas", "Pará"]),
      ("Capitania do Maranhao", ["Maranhão"]),
      ("Capitania do Piaui", ["Piauhy"]),
      ("Capitania de Pernambuco", ["Pernambuco", "Alagôas", "Ceará", "Rio Grande do Norte", "Parahyba"]),
      ("Capitania da Bahia", ["Bahia", "Sergipe"]),
      ("Capitania de Minas Gerais", ["Minas Geraes"]),
      ("Capitania de Goias", ["Goyaz"]),
      ("Capitania de Mato Grosso", ["Matto Grosso"]),
      ("Capitania do Rio de Janeiro", ["Rio de Janeiro", "Município neutro", "Espirito Santo", "São Paulo", "Paraná"]),
      ("Capitania de Santa Catarina", ["Santa Catharina"]),
      ("Capitania de Sao Pedro do Rio Grande do Sul", ["Rio Grande do Sul"]),
    ]
    out = []
    for cname, pnames in enum_1750_map:
      g = keep_significant_components(safe_clip(b50.get(cname), arg0_src["preta_dom_geom"]), 0.03)
      if g is None or g.is_empty:
        continue
      p_sum = 0.0
      for pn in pnames:
        if pn in col_provs:
          val = log_interp(col_provs[pn], 1750)
          if val is not None:
            p_sum += float(val)
      out.append({
        "code": "cbr_" + re.sub(r"[^a-z0-9]+", "_", norm_text(cname)).strip("_"),
        "name": cname,
        "population": p_sum if p_sum > 0 else None,
        "source": "Colonial Brazil 1750 Captaincies Plate & Alden (1963)",
        "source_year": 1750,
        "border_source": "plate_traced",
        "plate_source_id": "brasil_colonial_1750",
        "is_survey_border": (cname == "Capitania do Grao-Para"),
        "geometry": g,
      })
    bra_ext = safe_union([u["geometry"] for u in out])
    return out, bra_ext

  gp_1750 = safe_clip(b50.get("Capitania do Grao-Para"), bra_base)
  mt_1750 = safe_clip(b50.get("Capitania de Mato Grosso"), bra_base)
  go_1750 = safe_clip(b50.get("Capitania de Goias"), bra_base)

  def u_provs(pnames):
    return safe_clip(safe_union([g72[p] for p in pnames if p in g72]), bra_ext)

  if arg1_year <= 1710:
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

  # Replace artificial -8.83 deg S geobr straight line with traced 1750 plate river/watershed boundary
  gp_river_mask = None
  if gp_1750 is not None:
    amz_para_72 = safe_union([g72["Amazonas"], g72["Pará"]])
    # Include Roraima/Amapa north of Equator + western Amazonas/Acre west of Mato Grosso inside Grao-Para/Rio Negro
    north_capts = safe_clip(amz_para_72, box(-75.0, -1.5, -45.0, 6.0))
    amz_west = repair_geom(g72["Amazonas"].difference(mt_1750)) if mt_1750 is not None else g72["Amazonas"]
    gp_river_mask = safe_union([safe_clip(gp_1750, bra_base), north_capts, amz_west])

  col_provs = arg0_src["enums"]["bra_colonial_provs"]
  raw_geoms = {}
  for cname, pnames in groups:
    g = u_provs(pnames)
    if g is None or g.is_empty:
      continue
    if gp_river_mask is not None:
      if "Grao-Para" in cname and "Amazonas" in pnames and "Pará" in pnames:
        g = gp_river_mask
      elif "Rio Negro" in cname:
        g = repair_geom(gp_river_mask.difference(g72["Pará"]))
      elif "Grao-Para" in cname and pnames == ["Pará"]:
        g = safe_clip(gp_river_mask, g72["Pará"])
      else:
        g = repair_geom(g.difference(gp_river_mask))
        # Assign only southern Amazon/Para 1872 strip south of 1750 river watershed
        # cleanly via traced 1750 captaincy polygons (zero vertical box cuts)
        extra_south = repair_geom(safe_union([g72["Amazonas"], g72["Pará"]]).difference(gp_river_mask))
        if extra_south is not None and not extra_south.is_empty:
          if cname == "Capitania de Sao Paulo e Minas de Ouro" or (cname == "Capitania de Sao Paulo" and arg1_year <= 1740):
            g = safe_union([g, extra_south])
          elif "Mato Grosso" in cname:
            mt_ext = safe_clip(extra_south, mt_1750) if mt_1750 is not None else extra_south
            if mt_ext is not None:
              g = safe_union([g, mt_ext])
          elif "Goias" in cname:
            if go_1750 is not None:
              go_ext = safe_clip(extra_south, go_1750)
              if go_ext is not None:
                g = safe_union([g, go_ext])
          elif "Maranhao" in cname:
            rem_ext = extra_south
            if mt_1750 is not None:
              rem_ext = repair_geom(rem_ext.difference(mt_1750))
            if go_1750 is not None and rem_ext is not None:
              rem_ext = repair_geom(rem_ext.difference(go_1750))
            if rem_ext is not None and not rem_ext.is_empty:
              g = safe_union([g, rem_ext])
    raw_geoms[cname] = (pnames, g)

  out = []
  for cname, pnames in groups:
    if cname not in raw_geoms:
      continue
    _, g = raw_geoms[cname]
    g = keep_significant_components(g, 0.03)
    if g is None or g.is_empty:
      continue
    pop = None
    src_str = "IBGE / Colonial Brazil 1750 Plate & HGIS de las Indias Border-Pool"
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
    rec = {
      "code": "cbr_" + re.sub(r"[^a-z0-9]+", "_", norm_text(cname)).strip("_"),
      "name": cname,
      "population": pop,
      "source": src_str,
      "source_year": src_yr,
      "border_source": "border_pool_reconstructed",
      "geometry": g,
    }
    if any(k in cname for k in ("Grao-Para", "Rio Negro", "Mato Grosso", "Goias")):
      rec["plate_source_id"] = "brasil_colonial_1750"
    out.append(rec)
  return out, bra_ext


def build_colonial_year_units(arg0_src, arg1_year):
  """1600 and 1700-1820 Colonial PRETA (Brazil + Spanish America + Guianas)."""
  bra_units, bra_ext = build_colonial_brazil_captaincies(arg0_src, arg1_year)
  units = []
  sources = {
    "Capitanias Hereditarias (Teixeira 1574 / Cintra 2013)" if arg1_year == 1600 else "Colonial Brazil 1750 Plate & IBGE Evolucao Territorial",
    "HGIS de las Indias (1701-1808)",
    "OpenHistoricalMap",
  }

  for u in bra_units:
    units.append(u)

  # Spanish America inside PRETA
  hgis = arg0_src["hgis_provs"]
  hgis_per_sub = arg0_src.get("hgis_per_sub", {})
  hgis_enums = arg0_src["enums"]["hgis_colonial"]
  hgis_tot_px = arg0_src["hgis_tot_px"]
  land_mask_full = arg0_src["land_mask_full"]
  lon_centers = arg0_src["lon_centers"]
  lat_centers = arg0_src["lat_centers"]
  dom_geom = arg0_src["preta_dom_geom"]
  bra_buf = bra_ext.buffer(0.02) if bra_ext is not None else None

  # Guianas (1600 Wild Coast + 1700-1820 Colonies)
  guy_a1 = arg0_src["guy_adm1"]
  sur_g = keep_significant_components(safe_union(list(arg0_src["sur_adm1"].values())), 0.04)
  guf_g = keep_significant_components(safe_union([g for _, g in arg0_src["guf_communes"].values()]), 0.04)
  ess_regs = ["Barina-Waini", "Pomeroon-Supenaam", "Essequibo Islands-West Demerara", "Cuyuni-Mazaruni", "Potaro-Siparuni", "Upper Takutu-Upper Essequibo"]
  dem_regs = ["Demerara-Mahaica", "Mahaica-Berbice"]
  ber_regs = ["East Berbice-Corentyne", "Upper Demerara-Berbice"]

  if arg1_year == 1600:
    # 1600 Early Colonial Spanish Audiencias & Governorates (strictly attested polities; unadministered interior & Wild Coast remain uid=0)
    lima_extra = [hgis_per_sub[k] for k in ("Chachapoyas", "Luya y Chillaos", "Moyobamba") if k in hgis_per_sub]
    span_groups = [
      ("Real Audiencia de Charcas (Altiplano)", [("CHA", "La Paz"), ("CHA", "Cochabamba"), ("CHA", "Charcas")], []),
      ("Gobernacion de Santa Cruz, Moxos y Chiquitos", [("CHA", "Moxos"), ("CHA", "Chiquitos")], []),
      ("Gobernacion del Paraguay y Rio de la Plata", [("RPL", "Paraguay"), ("RPL", "Misiones")], []),
      ("Real Audiencia de Quito (Quijos y Maynas)", [("QUI", "Quijos"), ("QUI", "Maynas"), ("QUI", "Jaen")], []),
      ("Nuevo Reino de Granada (Llanos)", [("NGR", "Llanos")], []),
      ("Real Audiencia de Lima (Sierra)", [("PER", "Cuzco"), ("PER", "Puno"), ("PER", "Arequipa"), ("PER", "Huamanga"), ("PER", "Tarma"), ("PER", "Trujillo")], lima_extra),
    ]
    for sname, keys, extra_gs in span_groups:
      g = safe_union([hgis[k] for k in keys if k in hgis] + extra_gs)
      if g is not None and bra_buf is not None:
        g = safe_clip(g.difference(bra_buf), dom_geom)
      elif g is not None:
        g = safe_clip(g, dom_geom)
      g = keep_significant_components(g, 0.08)
      if g is not None and not g.is_empty:
        units.append({
          "code": "esp1600_" + re.sub(r"[^a-z0-9]+", "_", norm_text(sname)).strip("_"),
          "name": sname,
          "population": None,
          "source": "OpenHistoricalMap & HGIS de las Indias Border-Pool",
          "source_year": arg1_year,
          "border_source": "primary_hgis",
          "geometry": g,
        })
  else:
    # 1700-1820: Werner Stangl HGIS de las Indias provinces (1701-1808) + verified primary enumerations
    from shapely import contains_xy
    full_preta_keys = {("CHA", "La Paz"), ("CHA", "Cochabamba"), ("CHA", "Charcas"),
                       ("CHA", "Moxos"), ("CHA", "Chiquitos"), ("RPL", "Paraguay"), ("RPL", "Misiones"),
                       ("QUI", "Maynas"), ("QUI", "Quijos"), ("QUI", "Jaen")}
    skip_1700_keys = {("PER", "Puno"), ("PER", "Arequipa"), ("PER", "Cuzco"), ("CHA", "Potosi"), ("NGR", "Llanos")}
    lead_tol = 16 if arg1_year >= 1760 else 10
    for (reg, prov), geom in sorted(hgis.items()):
      if (reg, prov) in skip_1700_keys:
        continue
      if (reg, prov) not in full_preta_keys and reg not in ("PER", "NGR", "QUI"):
        continue
      g = safe_clip(geom.difference(bra_buf), dom_geom) if bra_buf is not None else safe_clip(geom, dom_geom)
      # Separate Chachapoyas/Luya y Chillaos (1700-1780) and Moyobamba (1810) cleanly; prune tiny detached Quito fragments
      min_comp_deg2 = 0.25 if (reg, prov) == ("QUI", "Quito") else 0.04
      g = keep_significant_components(g, min_comp_deg2)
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
            _hp = log_interp(ser, arg1_year)
            pop = (_hp * min(1.0, frac)) if _hp is not None else None
      units.append({
        "code": f"hgis_{reg.lower()}_{re.sub(r'[^a-z0-9]+', '_', norm_text(prov)).strip('_')}",
        "name": f"{prov} ({reg})",
        "population": pop,
        "source": "HGIS de las Indias (1701-1808)" if 1700 <= arg1_year <= 1810 else "HGIS de las Indias Border-Pool",
        "source_year": arg1_year,
        "border_source": "primary_hgis" if 1700 <= arg1_year <= 1810 else "border_pool_reconstructed",
        "geometry": g,
      })

    # Add sub-provinces transferred from QUIPU in 1700-1810
    yr_tag = 1701 if arg1_year == 1700 else (1808 if arg1_year == 1810 else arg1_year)
    if arg1_year <= 1780 and "Chachapoyas" in hgis_per_sub:
      gc = keep_significant_components(safe_clip(hgis_per_sub["Chachapoyas"], dom_geom), 0.03)
      if gc is not None:
        units.append({
          "code": f"hgis_{yr_tag}_PER_chachapoyas",
          "name": "Chachapoyas",
          "population": None,
          "source": "HGIS de las Indias (1701-1808)",
          "source_year": arg1_year,
          "border_source": "primary_hgis",
          "geometry": gc,
        })
    if arg1_year <= 1770 and "Luya y Chillaos" in hgis_per_sub:
      gl = keep_significant_components(safe_clip(hgis_per_sub["Luya y Chillaos"], dom_geom), 0.03)
      if gl is not None:
        units.append({
          "code": f"hgis_{yr_tag}_PER_luya_y_chillaos",
          "name": "Luya y Chillaos",
          "population": None,
          "source": "HGIS de las Indias (1701-1808)",
          "source_year": arg1_year,
          "border_source": "primary_hgis",
          "geometry": gl,
        })
    if arg1_year == 1810 and "Moyobamba" in hgis_per_sub:
      gm = keep_significant_components(safe_clip(hgis_per_sub["Moyobamba"], dom_geom), 0.03)
      if gm is not None:
        units.append({
          "code": "hgis_1808_PER_moyobamba",
          "name": "Moyobamba",
          "population": None,
          "source": "HGIS de las Indias (1701-1808)",
          "source_year": arg1_year,
          "border_source": "primary_hgis",
          "geometry": gm,
        })

  # Colonial Guianas (1700-1820 only; 1600 Wild Coast remains unadministered uid=0)
  if arg1_year == 1600:
    guy_groups = []
  elif arg1_year <= 1740:
    guy_groups = [
      ("Dutch Colony of Essequibo", keep_significant_components(safe_union([guy_a1[k] for k in ess_regs + dem_regs if k in guy_a1]), 0.04)),
      ("Dutch Colony of Berbice", keep_significant_components(safe_union([guy_a1[k] for k in ber_regs if k in guy_a1]), 0.04)),
    ]
  elif arg1_year <= 1810:
    guy_groups = [
      ("Colony of Essequibo", keep_significant_components(safe_union([guy_a1[k] for k in ess_regs if k in guy_a1]), 0.04)),
      ("Colony of Demerara", keep_significant_components(safe_union([guy_a1[k] for k in dem_regs if k in guy_a1]), 0.04)),
      ("Colony of Berbice", keep_significant_components(safe_union([guy_a1[k] for k in ber_regs if k in guy_a1]), 0.04)),
    ]
  else:
    guy_groups = [
      ("Colony of Demerara-Essequibo", keep_significant_components(safe_union([guy_a1[k] for k in ess_regs + dem_regs if k in guy_a1]), 0.04)),
      ("Colony of Berbice", keep_significant_components(safe_union([guy_a1[k] for k in ber_regs if k in guy_a1]), 0.04)),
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
  if arg1_year >= 1700 and sur_g is not None:
    s_pop = sur_1820_pop
    s_src = "Suriname Colonial Registers (1815) & OpenHistoricalMap" if s_pop is not None else "OpenHistoricalMap (Suriname)"
    s_syr = 1815 if s_pop is not None else arg1_year
    if s_pop is None and 1700 <= arg1_year <= 1810:
      s_pop = log_interp(guy_col_enums["Colony of Suriname"], arg1_year)
      s_src = "PRETA Colonial Guianas Ledger & Society of Suriname Head-Tax Registers (GLdH)"
      s_syr = arg1_year
    units.append({
      "code": "csur_colony_of_suriname",
      "name": "Colony of Suriname",
      "population": s_pop,
      "source": s_src,
      "source_year": s_syr,
      "border_source": "primary_hgis",
      "geometry": sur_g,
    })
  if arg1_year >= 1700 and guf_g is not None:
    f_pop = guf_1820_pop
    f_src = "French Guiana Colonial Registers (1815) & OpenHistoricalMap" if f_pop is not None else "OpenHistoricalMap (French Guiana)"
    f_syr = 1815 if f_pop is not None else arg1_year
    if f_pop is None and 1700 <= arg1_year <= 1810:
      f_pop = log_interp(guy_col_enums["Colony of French Guiana"], arg1_year)
      f_src = "PRETA Colonial Guianas Ledger & Cayenne Colonial Censuses"
      f_syr = arg1_year
    units.append({
      "code": "cguf_colony_of_french_guiana",
      "name": "Colony of French Guiana",
      "population": f_pop,
      "source": f_src,
      "source_year": f_syr,
      "border_source": "primary_hgis",
      "geometry": guf_g,
    })

  apply_quipu_split_meta(units, arg0_src, arg1_year)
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
      _p1 = log_interp(bra_uf["Pará"], arg1_year)
      _p2 = log_interp(bra_uf["Amazonas"], arg1_year)
      pop = (_p1 + _p2) if (_p1 is not None and _p2 is not None) else None
    elif nk == "sao paulo" and arg1_year < 1853:
      _p1 = log_interp(bra_uf["São Paulo"], arg1_year)
      _p2 = log_interp(bra_uf["Paraná"], arg1_year)
      pop = (_p1 + _p2) if (_p1 is not None and _p2 is not None) else None
    else:
      uf_key = canon_map.get(nk)
      if uf_key and uf_key in bra_uf:
        pop = log_interp(bra_uf[uf_key], arg1_year)
        # Adjust composite historical states so population matches exact historical polygon footprint
        if pop is not None and uf_key == "Rio de Janeiro" and arg1_year < 1975 and has_guanabara:
          # Subtract Guanabara/Distrito Federal from RJ only when SIDRA lumped them together
          gpop = log_interp(enums["guanabara"], arg1_year)
          if gpop is not None and pop > gpop * 1.1:
            pop = pop - gpop
        elif pop is not None and uf_key == "Goiás":
          if not has_tocantins:
            _tpop = log_interp(bra_uf["Tocantins"], arg1_year)
            if _tpop is not None:
              pop += _tpop
          if not has_brasilia and arg1_year >= 1872:
            pass  # Pre-1960 SIDRA Goias already includes DF area before 1960
        elif pop is not None and uf_key == "Mato Grosso" and not has_ms:
          _mspop = log_interp(bra_uf["Mato Grosso do Sul"], arg1_year)
          if _mspop is not None:
            pop += _mspop
        elif uf_key == "Pará" and not has_amapa and arg1_year >= 1872:
          pass  # Pre-1950 SIDRA Para already includes Amapa
        elif uf_key == "Amazonas" and not has_roraima and arg1_year >= 1872:
          pass

    name_fix_map = {
      "rio de jeneiro": "Rio de Janeiro",
      "rio granda do norte": "Rio Grande do Norte",
    }
    disp_nm = name_fix_map.get(nk, nm)
    clean_g = geom if is_island else keep_significant_components(geom, 0.02)
    if clean_g is None or clean_g.is_empty:
      continue
    units.append({
      "code": "bra_" + re.sub(r"[^a-z0-9]+", "_", norm_text(disp_nm)).strip("_"),
      "name": vsu.sanitize_latin_name(disp_nm),
      "population": pop,
      "source": src_lbl,
      "source_year": arg1_year,
      "border_source": bs,
      "is_island": is_island,
      "is_city_state": is_city_state,
      "is_survey_border": (nk in ("mato grosso", "matto grosso")),
      "geometry": clean_g,
    })
  return units, src_lbl


def build_bolivia_post1825_units(arg0_src, arg1_year):
  """Builds Amazonian Bolivian departments (1830-2026) belonging to PRETA.

  Andean departments (La Paz, Cochabamba, Chuquisaca, Potosi, Oruro, Tarija)
  belong exclusively to macro-region QUIPU; PRETA holds Beni, Pando, Santa Cruz,
  and National Territory of the Colonies clipped to PRETA domain.
  """
  bol_enums = arg0_src["enums"]["bol_dept"]
  preta_bol_keep = {"Beni", "Pando", "Santa Cruz", "National Territory of the Colonies"}
  if arg1_year >= 1941:
    raw = {k: v for k, v in arg0_src["bol_adm1"].items() if k in preta_bol_keep}
    src_lbl = "geoBoundaries BOL ADM1 & INE Censuses"
  else:
    raw = get_ohm_polys(arg0_src, arg1_year, arg2_names=preta_bol_keep, arg3_admin_levels=("4",))
    src_lbl = "OpenHistoricalMap (Bolivia 1826-1940) & INE Censuses"

  dom_geom = arg0_src["preta_dom_geom"]
  units = []
  for nm, geom in sorted(raw.items()):
    clean_g = keep_significant_components(safe_clip(geom, dom_geom), 0.03)
    if clean_g is None or clean_g.is_empty:
      continue
    ser = bol_enums.get(nm)
    pop = log_interp(ser, arg1_year) if ser else None
    units.append({
      "code": "bol_" + re.sub(r"[^a-z0-9]+", "_", norm_text(nm)).strip("_"),
      "name": vsu.sanitize_latin_name(nm),
      "population": pop,
      "source": src_lbl,
      "source_year": arg1_year,
      "border_source": "primary_hgis",
      "is_survey_border": ((1830 <= arg1_year <= 1842 and nm == "Santa Cruz") or (1843 <= arg1_year <= 1867 and nm == "Beni")),
      "geometry": clean_g,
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
      pop = None
    elif nk == "alto paraguay" and 1973 <= arg1_year <= 1991:
      pop = None
    elif nk == "nueva asuncion":
      pop = log_interp({1972: 1180, 1982: 1426, 1992: 1685}, arg1_year)
    elif nk == "concepcion" and 1906 <= arg1_year < 1945:
      _pc1 = log_interp(pry_enums["Concepción"], arg1_year)
      _pc2 = log_interp(pry_enums["Amambay"], arg1_year)
      pop = (_pc1 + _pc2) if (_pc1 is not None and _pc2 is not None) else None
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
      "name": "Para (Suriname)" if nm == "Para" else nm,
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


def build_peru_ecuador_post1825_units(arg0_src, arg1_year):
  """Builds Amazonian Peru (Amazonas, Loreto, San Martin, Madre de Dios, Ucayali, Cusco split)
  and pre-1942 Ecuador Oriente (Oriente, Napo Pastaza, Santiago Zamora) inside PRETA domain."""
  dom_geom = arg0_src["preta_dom_geom"]
  per_a1 = arg0_src["per_adm1"]
  per_enums = arg0_src["enums"]["per_dept"]
  ecu_enums = arg0_src["enums"]["ecu_dept"]
  y = int(arg1_year)

  units = []
  ecu_geoms = []
  ecu_src_lbl = None
  if 1870 <= y <= 1940:
    ecu_names = {"Oriente"} if y <= 1910 else {"Napo Pastaza", "Santiago Zamora"}
    ecu_yr = 1921 if y == 1920 else y
    ecu_raw = get_ohm_polys(arg0_src, ecu_yr, arg2_names=ecu_names, arg3_admin_levels=("4",))
    for enm, eg in sorted(ecu_raw.items()):
      cg = keep_significant_components(safe_clip(eg, dom_geom), 0.03)
      if cg is None or cg.is_empty:
        continue
      ecu_geoms.append(cg)
      ser = ecu_enums.get(enm)
      pop = log_interp(ser, y) if ser else None
      slug = re.sub(r"[^a-z0-9]+", "_", norm_text(enm)).strip("_")
      units.append({
        "code": f"ecu_ohm_{slug}",
        "name": vsu.sanitize_latin_name(enm),
        "population": pop,
        "source": "OpenHistoricalMap (Ecuador Oriente 1861-1942) & INEC Estimates",
        "source_year": y,
        "border_source": "primary_hgis",
        "geometry": cg,
      })
    if ecu_geoms:
      ecu_src_lbl = "OpenHistoricalMap (Ecuador Oriente 1861-1942)"

  ecu_union = safe_union(ecu_geoms) if ecu_geoms else None

  # Amazonian Peru departments clipped cleanly to PRETA domain (excl. active Ecuador Oriente)
  per_defs = []
  amz_g = safe_clip(per_a1.get("Amazonas"), dom_geom)
  if amz_g is not None:
    per_defs.append(("per_amazonas", "Amazonas (Peru)", "Amazonas", amz_g))

  loreto_parts = [per_a1.get("Loreto")]
  if y < 1906 and "San Martín" in per_a1:
    loreto_parts.append(per_a1["San Martín"])
  if y < 1980 and "Ucayali" in per_a1:
    loreto_parts.append(per_a1["Ucayali"])
  lor_g = safe_clip(safe_union(loreto_parts), dom_geom)
  if lor_g is not None and ecu_union is not None:
    lor_g = repair_geom(lor_g.difference(ecu_union))
  if lor_g is not None:
    per_defs.append(("per_loreto", "Loreto", "Loreto", lor_g))

  if y >= 1906 and "San Martín" in per_a1:
    sm_g = safe_clip(per_a1["San Martín"], dom_geom)
    if sm_g is not None:
      per_defs.append(("per_san_martin", "San Martín", "San Martín", sm_g))

  if y >= 1912:
    md_g = safe_clip(per_a1.get("Madre de Dios"), dom_geom)
    if md_g is not None:
      per_defs.append(("per_madre_de_dios", "Madre de Dios", "Madre de Dios", md_g))
  else:
    cusco_parts = [per_a1.get("Cusco"), per_a1.get("Madre de Dios")]
    cus_g = safe_clip(safe_union(cusco_parts), dom_geom)
    if cus_g is not None:
      per_defs.append(("per_cusco", "Cusco", "Cusco", cus_g))

  if y >= 1980 and "Ucayali" in per_a1:
    uc_g = safe_clip(per_a1["Ucayali"], dom_geom)
    if uc_g is not None:
      per_defs.append(("per_ucayali", "Ucayali", "Ucayali", uc_g))

  for code, disp_nm, enum_k, pg in per_defs:
    cg = keep_significant_components(pg, 0.03)
    if cg is None or cg.is_empty:
      continue
    ser = per_enums.get(enum_k)
    pop = log_interp(ser, y) if ser else None
    units.append({
      "code": code,
      "name": vsu.sanitize_latin_name(disp_nm),
      "population": pop,
      "source": "geoBoundaries PER ADM1 & INEI Censuses",
      "source_year": y,
      "border_source": "primary_hgis",
      "geometry": cg,
    })

  srcs = ["geoBoundaries PER ADM1 & INEI Censuses"]
  if ecu_src_lbl:
    srcs.append(ecu_src_lbl)
  return units, srcs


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
  per_ecu_u, per_ecu_srcs = build_peru_ecuador_post1825_units(arg0_src, y)

  units = bra_u + bol_u + pry_u + guy_u + per_ecu_u
  apply_quipu_split_meta(units, arg0_src, y)
  assign_non_colliding_ids(units)
  for u in units:
    u.setdefault("is_island", False)
    u.setdefault("is_city_state", False)
    u.setdefault("historically_invariant_border", False)

  land_mask_y = arg0_src["land_mask_post"]
  # Extend post-1822 land mask cleanly onto active Cusco / Ecuador Oriente frontier zones inside full mask
  extra_geoms = [u["geometry"] for u in units if u["code"] in ("per_cusco", "ecu_ohm_oriente", "ecu_ohm_napo_pastaza", "ecu_ohm_santiago_zamora")]
  if extra_geoms:
    ex_grid = vsu.rasterise_geometries_vectorised(
      [{"id": 1, "geometry": safe_union(extra_geoms)}], arg0_src["land_mask_full"], arg2_min_non_island_px=1
    )
    land_mask_y = fill_small_mask_pinholes(land_mask_y | (arg0_src["land_mask_full"] & (ex_grid > 0)), arg1_max_px=30)

  sources = sorted({bra_src, bol_src, pry_src, "Suriname ABS & geoBoundaries", "Guyana BoS & geoBoundaries", "INSEE French Guiana"} | set(per_ecu_srcs))
  return units, land_mask_y, sources


def snap_coastal_4nbr(arg0_id_grid, arg1_land_mask, arg2_iterations=6):
  """Fills unmapped coastal-rim land pixels within 4 px of ocean using pure 4-neighbor shifts.

  Restricted strictly to the coastal rim (`binary_dilation(~land_mask, 4) & land_mask`) so
  unadministered interior regions (`uid = 0` in 1500/1600) are never expanded into.
  """
  out = arg0_id_grid.copy()
  if not np.any(out > 0):
    return out
  coastal_rim = ndimage.binary_dilation(~arg1_land_mask, iterations=4) & arg1_land_mask
  for _ in range(int(arg2_iterations)):
    missing = coastal_rim & (out == 0)
    if not np.any(missing):
      break
    up = np.zeros_like(out)
    down = np.zeros_like(out)
    up[1:, :] = out[:-1, :]
    down[:-1, :] = out[1:, :]
    left = np.roll(out, 1, axis=1)
    right = np.roll(out, -1, axis=1)
    cand = np.where(up > 0, up, np.where(down > 0, down, np.where(left > 0, left, right)))
    fill_mask = missing & (cand > 0)
    if not np.any(fill_mask):
      break
    out[fill_mask] = cand[fill_mask]
  return out


def fill_interior_land_holes_4nbr(arg0_id_grid, arg1_land_mask, arg2_max_hole_px=80):
  """Fills 1-px inter-unit scanline pinches and small interior zero-value holes inside `arg1_land_mask`."""
  out = arg0_id_grid.copy()
  # Heal 1-px vertical/horizontal scanline crevices where 0 sits directly between two active unit pixels
  if np.any(out > 0):
    up = np.zeros_like(out)
    dn = np.zeros_like(out)
    up[1:, :] = out[:-1, :]
    dn[:-1, :] = out[1:, :]
    v_pinch = arg1_land_mask & (out == 0) & (up > 0) & (dn > 0)
    if np.any(v_pinch):
      out[v_pinch] = up[v_pinch]
    lt = np.roll(out, 1, axis=1)
    rt = np.roll(out, -1, axis=1)
    h_pinch = arg1_land_mask & (out == 0) & (lt > 0) & (rt > 0)
    if np.any(h_pinch):
      out[h_pinch] = lt[h_pinch]
  holes = arg1_land_mask & (out == 0)
  if not np.any(holes):
    return out
  lbl, ncomp = ndimage.label(holes)
  slices = ndimage.find_objects(lbl)
  for cid in range(1, ncomp + 1):
    sl = slices[cid - 1]
    if sl is None:
      continue
    r0 = max(0, sl[0].start - 1)
    r1 = min(vsu.GRID_H, sl[0].stop + 1)
    c0 = max(0, sl[1].start - 1)
    c1 = min(vsu.GRID_W, sl[1].stop + 1)
    sub_lbl = lbl[r0:r1, c0:c1]
    comp = (sub_lbl == cid)
    sz = int(np.sum(comp))
    if sz == 0 or sz > int(arg2_max_hole_px):
      continue
    sub_id = out[r0:r1, c0:c1]
    dil = ndimage.binary_dilation(comp, structure=np.array([[0, 1, 0], [1, 1, 1], [0, 1, 0]], dtype=bool))
    nbr_vals = sub_id[dil & (~comp)]
    pos = nbr_vals[nbr_vals > 0]
    if len(pos) == 0:
      continue
    vals, cnts = np.unique(pos, return_counts=True)
    sub_id[comp] = int(vals[int(np.argmax(cnts))])
  return out


def absorb_inland_exclaves_strict(arg0_id_grid, arg1_land_mask, arg2_units, arg3_max_passes=8):
  """Absorbs all detached inland exclaves/slivers (matching audit_areal_masks.js thresholds) into neighbors."""
  out = arg0_id_grid.copy()
  uid_map = {int(u["id"]): u for u in arg2_units}
  ocean_mask = ~arg1_land_mask
  struct4 = np.array([[0, 1, 0], [1, 1, 1], [0, 1, 0]], dtype=bool)

  for _ in range(int(arg3_max_passes)):
    changed = False
    uvals, ucnts = np.unique(out, return_counts=True)
    for uid, total_cnt in zip(uvals, ucnts):
      uid_i = int(uid)
      if uid_i <= 0:
        continue
      uobj = uid_map.get(uid_i, {})
      if uobj.get("is_island"):
        continue
      umask = (out == uid_i)
      lbl, ncomp = ndimage.label(umask)
      if ncomp <= 1:
        if total_cnt >= 4 or uobj.get("is_city_state"):
          continue
      comp_sizes = np.bincount(lbl.ravel())
      main_cid = int(np.argmax(comp_sizes[1:])) + 1 if ncomp >= 1 else 0
      slices = ndimage.find_objects(lbl)
      ucode = str(uobj.get("code") or "")
      for cid in range(1, ncomp + 1):
        if cid == main_cid and total_cnt >= 4:
          continue
        sz = int(comp_sizes[cid])
        if sz > 85:
          continue
        sl = slices[cid - 1]
        if sl is None:
          continue
        r0 = max(0, sl[0].start - 1)
        r1 = min(vsu.GRID_H, sl[0].stop + 1)
        c0 = max(0, sl[1].start - 1)
        c1 = min(vsu.GRID_W, sl[1].stop + 1)
        comp = (lbl[r0:r1, c0:c1] == cid)
        border = ndimage.binary_dilation(comp, structure=struct4) & (~comp)
        sub_id = out[r0:r1, c0:c1]
        sub_oc = ocean_mask[r0:r1, c0:c1]
        other_ids = sub_id[border & (sub_id > 0) & (sub_id != uid_i)]
        no = int(len(other_ids))
        nz = int(np.sum(border & sub_oc))
        if no == 0:
          continue
        is_exclave = (
          (sz < 4)
          or (sz == 1 and nz == 0 and no >= 2)
          or (sz <= 35 and (no / float(no + nz)) >= 0.78)
          or (ucode.startswith(("front1600_", "hgis_")) and sz <= 85 and no >= 1)
        )
        if not is_exclave:
          continue
        vals, cnts = np.unique(other_ids, return_counts=True)
        best_nid = int(vals[int(np.argmax(cnts))])
        sub_id[comp] = best_nid
        changed = True
    if not changed:
      break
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
  OVERLAY_DIR.mkdir(parents=True, exist_ok=True)

  # 1. Purge any legacy pre-2026 subadmin files & old main QA PNGs (preserve overlay_checks calib PNGs)
  for old_p in list(RASTER_DIR.glob("subadmin_*")):
    old_p.unlink()
  for old_qa in list(QA_DIR.glob("qa_*.png")):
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
    1500, 1600,
    1700, 1710, 1720, 1730, 1740, 1750, 1760, 1770, 1780, 1790, 1800,
    1810, 1820, 1830, 1840, 1850, 1860, 1870, 1872, 1880, 1890, 1900,
    1910, 1920, 1930, 1940, 1950, 1960, 1975, 1980, 1990, 2000, 2020, 2026,
  }

  print(f"[3] Building {len(active_years)} attested HYDE subadmin rasters ({active_years[0]}..{active_years[-1]})...", flush=True)
  survey_lines_1600 = [
    {"axis": "lon", "value": -48.7917, "lat_range": [-28.5, -6.65], "tol_deg": 0.25},
    {"axis": "lon", "value": -45.2917, "lat_range": [-6.72, -1.4], "tol_deg": 0.25},
    {"axis": "lon", "value": -44.4167, "lat_range": [-6.72, -2.5], "tol_deg": 0.25},
    {"axis": "lon", "value": -43.5000, "lat_range": [-6.72, -2.4], "tol_deg": 0.25},
    {"axis": "lon", "value": -40.8333, "lat_range": [-6.72, -2.9], "tol_deg": 0.25},
    {"axis": "lon", "value": -38.5417, "lat_range": [-6.72, -3.5], "tol_deg": 0.25},
    {"axis": "lon", "value": -36.8333, "lat_range": [-6.72, -5.0], "tol_deg": 0.25},
    {"axis": "lat", "value": -6.7083, "lon_range": [-48.85, -34.5], "tol_deg": 0.25},
    {"axis": "lat", "value": -7.8333, "lon_range": [-48.85, -34.5], "tol_deg": 0.25},
    {"axis": "lat", "value": -10.4583, "lon_range": [-48.85, -35.0], "tol_deg": 0.25},
    {"axis": "lat", "value": -13.1250, "lon_range": [-48.85, -38.5], "tol_deg": 0.25},
    {"axis": "lat", "value": -15.3750, "lon_range": [-48.85, -38.5], "tol_deg": 0.25},
    {"axis": "lat", "value": -18.0417, "lon_range": [-48.85, -39.0], "tol_deg": 0.25},
    {"axis": "lat", "value": -20.9583, "lon_range": [-48.85, -40.5], "tol_deg": 0.25},
    {"axis": "lat", "value": -22.9583, "lon_range": [-48.85, -45.7], "tol_deg": 0.25},
    {"axis": "lat", "value": -23.8333, "lon_range": [-48.85, -45.8], "tol_deg": 0.25},
    {"axis": "lat", "value": -25.5417, "lon_range": [-48.85, -48.0], "tol_deg": 0.25},
    {"axis": "lat", "value": -28.3333, "lon_range": [-48.85, -48.2], "tol_deg": 0.25},
  ]

  for yr in active_years:
    units, land_mask, sources = build_units_for_year(src, yr)
    rname = get_geometry_regime_key(yr)
    rkey = (rname, tuple((int(u["id"]), u["code"]) for u in units))
    if rkey not in grid_cache:
      id_grid = vsu.rasterise_geometries_vectorised(units, land_mask, arg2_min_non_island_px=4)
      id_grid = snap_coastal_4nbr(id_grid, land_mask, arg2_iterations=6)
      id_grid = fill_interior_land_holes_4nbr(id_grid, land_mask, arg2_max_hole_px=80)
      id_grid = absorb_inland_exclaves_strict(id_grid, land_mask, units, arg3_max_passes=8)
      id_grid = fill_interior_land_holes_4nbr(id_grid, land_mask, arg2_max_hole_px=80)
      grid_cache[rkey] = id_grid
    else:
      id_grid = grid_cache[rkey]

    extra_meta = {}
    survey_lines_y = None
    if yr == 1500:
      extra_meta = {
        "has_unadministered_interior": True,
        "unadministered_interior_note": (
          "Pre-Columbian Amazonian, Brazilian coastal, Guianese, and Platine lowlands outside attested "
          "Inca Tawantinsuyu huamanis remain unadministered (uid=0) in 1500 AD."
        ),
      }
    elif yr == 1600:
      survey_lines_y = survey_lines_1600
      extra_meta = {
        "has_unadministered_interior": True,
        "unadministered_interior_note": (
          "Unadministered Amazonian interior, Terras nao distribuidas, Sertao, and Guianese Wild Coast "
          "remain unassigned (uid=0) in 1600 AD outside Capitanias Hereditarias and Spanish Audiencias."
        ),
        "canonical_survey_lines": survey_lines_1600,
      }
    elif 1700 <= yr <= 1820:
      extra_meta = {
        "has_unadministered_interior": True,
        "unadministered_interior_note": (
          "Unadministered Amazonian Fronteras (Paititi, Chaco Boreal/Sur, Caguan, Bajo Putumayo, Pais de la Canela) "
          "remain unassigned (uid=0) outside HGIS de las Indias Jurisdiccion/Intendencia provinces and Portuguese Captaincies."
        ),
      }
      if yr == 1750:
        # Authentic 1750 Treaty of Madrid Madeira-Javari parallel line traced from brasil_colonial_1750/warped.png
        survey_lines_y = [{"axis": "lat", "value": -7.0833, "lon_range": [-73.5, -63.2], "tol_deg": 0.25}]
        extra_meta["canonical_survey_lines"] = survey_lines_y
    elif 1870 <= yr <= 1940:
      survey_lines_y = [{"axis": "lat", "value": -8.8333, "lon_range": [-65.25, -60.15], "tol_deg": 0.45}]
      extra_meta = {"canonical_survey_lines": survey_lines_y}

    if yr >= 1822 and int(np.sum(land_mask & (id_grid == 0))) > 0:
      id_grid = fill_interior_land_holes_4nbr(id_grid, land_mask, arg2_max_hole_px=300)

    if survey_lines_y:
      uid_map_y = {int(u["id"]): u for u in units}
      id_grid = vsu.snap_id_grid_survey_lines(id_grid.copy(), land_mask, survey_lines_y)
      id_grid = vsu.clean_survey_edge_teeth(id_grid, uid_map_y)
      grid_cache[rkey] = id_grid

    # Enforce strict PRETA-QUIPU pixel disjointness against ORCHESTRATOR_APPROVED QUIPU rasters
    id_grid_out = id_grid.copy()
    q_png = QUIPU_RASTER_DIR / f"subadmin_id_{yr}.png"
    if q_png.exists():
      q_arr = np.array(Image.open(q_png), dtype=np.int32)
      q_grid = (q_arr[..., 0] << 16) + (q_arr[..., 1] << 8) + q_arr[..., 2]
      ov_mask = (id_grid_out > 0) & (q_grid > 0)
      if np.any(ov_mask):
        id_grid_out[ov_mask] = 0
      # Prune any sub-4px residual sliver units reduced by QUIPU seam subtraction
      u_vals, u_cnts = np.unique(id_grid_out[id_grid_out > 0], return_counts=True)
      dead_uids = {int(uv) for uv, cnt in zip(u_vals, u_cnts) if int(cnt) < 4}
      if dead_uids:
        for du in dead_uids:
          id_grid_out[id_grid_out == du] = 0
      kept_uids = set(int(v) for v in np.unique(id_grid_out) if int(v) > 0)
      units = [u for u in units if int(u["id"]) in kept_uids]

    png_path = RASTER_DIR / f"subadmin_id_{yr}.png"
    meta_path = RASTER_DIR / f"subadmin_meta_{yr}.json"
    meta = vsu.write_subadmin_raster_and_meta(
      id_grid_out, units, str(png_path), str(meta_path), "PRETA", yr, sources, arg7_extra=extra_meta or None
    )

    if yr in qa_years:
      qa_out = QA_DIR / f"qa_preta_{yr}.png"
      vsu.render_subadmin_qa_visual("PRETA", yr, str(png_path), str(meta_path), str(qa_out))
      tot_pop = sum(float(u["population"]) for u in meta["units"] if u.get("population") is not None)
      print(f"  [QA {yr:4d}] units={meta['unit_count']:3d} | pop={tot_pop:13,.0f} | regime={rname}", flush=True)

  # 5. Render 3-panel georeferenced overlay QA checks & reports + contact sheets
  for ov_yr, w_png, w_meta in [
    (1600, WARPED_1534_PNG, WARPED_1534_META),
    (1750, WARPED_1750_PNG, WARPED_1750_META),
  ]:
    if w_png.exists() and w_meta.exists():
      ov_out = OVERLAY_DIR / f"PRETA_trace_{ov_yr}.png"
      _, qa_met = rsqa.render_three_panel_overlay(
        "PRETA", ov_yr,
        str(RASTER_DIR / f"subadmin_id_{ov_yr}.png"),
        str(RASTER_DIR / f"subadmin_meta_{ov_yr}.json"),
        str(w_png), str(w_meta), str(ov_out),
      )
      qa_met["overlay_png"] = str(ov_out)
      qa_met["qa_png"] = str(QA_DIR / f"qa_preta_{ov_yr}.png")
      rep_out = OVERLAY_DIR / f"trace_report_{ov_yr}.json"
      with open(rep_out, "w", encoding="utf-8") as fh:
        json.dump(qa_met, fh, indent=2)
      print(f"  [OVERLAY {ov_yr}] ok={qa_met.get('ok')} med={qa_met.get('trace_edge_median_px')} p80={qa_met.get('trace_edge_p80_px')} inlier={qa_met.get('trace_inlier_3px_ratio')} -> {ov_out}", flush=True)

  render_contact_sheets(qa_years, QA_DIR)
  print(f"[4] Completed {len(active_years)} attested rasters + {len(qa_years)} QA renders + contact sheets.", flush=True)


if __name__ == "__main__":
  main()
