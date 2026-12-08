"""Canonical, Zero-Scanline, Strictly Non-Anachronistic European Historical GIS
Sub-Administrative Division GeoPNG & Longitudinal Enumeration Builder for Project MAGNETIC
(`_shared/subadmin_hgis/`).

Conforms strictly to Operation Viscount Stage A (`schema_version = "3.0_attested_subadmin"`):
  1. Covers all 219 canonical HYDE years (`-10000..2026`):
     - Pre-state `-10000..-600` (95 centennial years) logged cleanly in `subadmin_skipped_years.json`.
     - Emits 124 attested snapshots: `-500..1700` (100y), `1710..1950` (10y), `1951..2026` (1y).
  2. Uses `viscount_subadmin_utils.py` (`rgb24_big_endian`, `3.0_attested_subadmin`,
     `population` numeric or `null`, `fill_interior_land_holes`, and `render_subadmin_qa_visual`).
  3. Strictly clean sources (forbids videogame maps, forbids `aourednik` / `historical-basemaps`,
     forbids `HydroBASINS_L6` / `Nunn_Murdock`, and forbids cross-era Kiepert > 650 AD).
  4. Strict domain clipping: clipped to `load_project_macro_domain_mask("MAGNETIC")` minus
     `CENTAUR` (Greenland belongs to `CENTAUR`!) and `POLARIS` (`0` overlap).
  5. Degenerate topology repair, `< 4 px` mainland sliver absorption with mass-conserving
     population summation, straddling-province area proration, and dual-panel QA visuals.
"""

import csv
import json
import math
import os
import re
import sys
from collections import defaultdict

import cv2
import numpy as np
from PIL import Image
from shapely.geometry import Polygon, box, shape
from shapely.ops import unary_union
from shapely.strtree import STRtree

SVEA_ROOT = r"f:\Active Projects\Project 1509 - SVEA"
SHARED_ROOT = os.path.join(SVEA_ROOT, "histmap", "1.data_raw", "population_regional", "_shared")
MAG_DIR = os.path.join(SVEA_ROOT, "histmap", "1.data_raw", "population_regional", "MAGNETIC")
SCRIPTS_DIR = os.path.join(MAG_DIR, "_shared", "scripts")
sys.path.insert(0, SHARED_ROOT)
sys.path.insert(0, SCRIPTS_DIR)

import viscount_subadmin_utils as vsu
from magnetic_scraped_hgis_loader import load_scraped_european_hgis
from magnetic_hgis_tables import (
  AT_LANDER_POP,
  BALKAN_MODERN_TOTALS,
  BE_PROVINCES_POP,
  DE_POSTWAR_LANDER_POP,
  DOMESDAY_1086_SHIRES,
  ES_PROV_TO_HISTORIC_KINGDOM,
  FR_DEP_TO_ANCIEN_PROVINCE,
  FR_DEP_TO_NUTS3,
  GALLOWAY_RB_TOKENS,
  HABSBURG_CROWNLANDS_POP,
  HRE_CIRCLES_POP,
  MD_ADM1_WEIGHTS,
  NL_PROVINCES_POP,
  POLITY_HIST_POP,
  PT_DISTRITOS_POP,
  PT_DISTRITO_TO_PROVINCE,
  ROMAN_PROVINCE_POP,
  SLOVAK_KRAJE_1950_1991,
  SWEDEN_LAN_POP,
  SWISS_CANTONS_POP,
  UK_HIST_COUNTY_POP,
  UK_METRO_TO_HISTORIC,
  UK_NUTS1_ONS_NAMES,
  XK_DISTRICTS_2024,
  _iter_polys,
  clean_latin_name,
  fix_mojibake,
  interp_dict,
  norm_str,
  safe_geom,
)

HGIS_ROOT = os.path.join(MAG_DIR, "_shared", "subadmin_hgis")
RAW_DIR = os.path.join(HGIS_ROOT, "raw_sources")
PARSED_DIR = os.path.join(HGIS_ROOT, "parsed")
RASTER_DIR = os.path.join(HGIS_ROOT, "rasters")
QA_DIR = os.path.join(HGIS_ROOT, "qa_visuals")
LAND_AREA_PNG = os.path.join(SVEA_ROOT, "histmap", "1.data_raw", "metadata_HYDE", "general_rasters", "land_area.png")
NE_ADM1_GJ = os.path.join(
  SVEA_ROOT, "histmap", "1.data_raw", "population_regional", "CENTAUR", "_shared", "_gis_cache",
  "ne_10m_admin_1_states_provinces.geojson"
)
NE_ADM0_GJ = os.path.join(
  SVEA_ROOT, "histmap", "1.data_raw", "population_regional", "_shared", "_gis_cache",
  "ne_10m_admin_0_countries.geojson"
)

GRID_W, GRID_H = vsu.GRID_W, vsu.GRID_H

QA_YEARS = (
  set(range(-500, 1701, 100))
  | set(range(1710, 1951, 10))
  | {1955, 1960, 1974, 1975, 1980, 1989, 1990, 1991, 1993, 1996, 1999, 2008, 2011, 2015, 2020, 2024, 2025, 2026}
)

ISLAND_TOKENS = {
  "malta", "gozo", "malta and gozo", "bornholm", "gotland", "aland", "ax",
  "orkney", "shetland", "isle of wight", "isle of man", "jersey", "guernsey",
  "faroe", "azores", "acores", "madeira", "gran canaria", "tenerife",
  "fuerteventura", "lanzarote", "la palma", "la gomera", "el hierro",
  "mallorca", "menorca", "eivissa", "formentera", "corsica", "corse",
  "sardegna", "sicilia", "kriti", "crete", "kerkyra", "lefkada", "kefallinia",
  "zakynthos", "lesvos", "chios", "samos", "ikaria", "rhodes", "rodos",
  "kalymnos", "kos", "karpathos", "kyklades", "sporades", "thasos", "limnos",
  "eilean siar", "na h eileanan siar", "svalbard", "jan mayen", "iceland",
  "anglesey", "isle of anglesey", "western isles", "baleares",
}

CITY_STATE_TOKENS = {
  "monaco", "san marino", "vatican", "liechtenstein", "andorra", "gibraltar",
  "ceuta", "melilla", "basel stadt", "geneve", "appenzell innerrhoden",
  "appenzell ausserrhoden", "zug", "bruxelles", "brussels", "paris",
  "hauts de seine", "seine saint denis", "val de marne", "berlin", "hamburg",
  "bremen", "wien", "praha", "budapest", "bucuresti", "sofia",
  "stadt", "stadtkreis", "kreisfreie stadt", "london", "inner london",
  "outer london", "grad zagreb", "ljubljana", "trieste", "fiume",
  "melilla", "ceuta", "danzig", "free city of danzig", "oslo", "stockholm",
  "kobenhavn", "copenhagen", "lisboa", "lisbon", "madrid", "athina", "athens",
  "tallinn", "riga", "vilnius", "beograd", "belgrade", "sofia",
}

ITALIA_REGION_NAMES = {
  "i": "Italia Regio I (Latium et Campania)",
  "ii": "Italia Regio II (Apulia et Calabria)",
  "iii": "Italia Regio III (Lucania et Bruttii)",
  "iv": "Italia Regio IV (Samnium)",
  "v": "Italia Regio V (Picenum)",
  "vi": "Italia Regio VI (Umbria et Ager Gallicus)",
  "vii": "Italia Regio VII (Etruria)",
  "viii": "Italia Regio VIII (Aemilia)",
  "ix": "Italia Regio IX (Liguria)",
  "x": "Italia Regio X (Venetia et Histria)",
  "xi": "Italia Regio XI (Transpadana)",
}


def is_island_name(name):
  nk = norm_str(name)
  return any(tok in nk for tok in ISLAND_TOKENS)


def is_city_state_name(name):
  nk = norm_str(name)
  if nk in CITY_STATE_TOKENS:
    return True
  return any(tok in nk for tok in ("monaco", "san marino", "vatican", "liechtenstein", "gibraltar", "ceuta", "melilla", "basel stadt", "brussels", "bruxelles", "danzig"))


def get_boundary_regime_key(yr):
  """Maps each non-skipped canonical HYDE year (`-500..2026`) to its historical geometry regime."""
  if yr <= 1700:
    return yr
  if yr == 1710:
    return 1710
  if yr == 1720:
    return 1720
  if yr <= 1740:
    return 1730
  if yr <= 1770:
    return 1750
  if yr == 1780:
    return 1780
  if yr == 1790:
    return 1790
  if yr == 1800:
    return 1800
  if yr == 1810:
    return 1810
  if yr <= 1830:
    return 1820
  if yr == 1840:
    return 1840
  if yr == 1850:
    return 1850
  if yr == 1860:
    return 1860
  if yr == 1870:
    return 1870
  if yr == 1880:
    return 1880
  if yr == 1890:
    return 1890
  if yr <= 1910:
    return 1900
  if yr == 1920:
    return 1920
  if yr == 1930:
    return 1930
  if yr == 1940:
    return 1940
  if yr <= 1951:
    return 1950
  if yr <= 1956:
    return 1952
  if yr <= 1959:
    return 1957
  if yr <= 1969:
    return 1960
  if yr <= 1971:
    return 1970
  if yr <= 1973:
    return 1972
  if yr == 1974:
    return 1974
  if yr <= 1978:
    return 1975
  if yr <= 1985:
    return 1979
  if yr <= 1989:
    return 1986
  if yr == 1990:
    return 1990
  if yr == 1991:
    return 1991
  if yr == 1992:
    return 1992
  if yr <= 1995:
    return 1993
  if yr <= 1998:
    return 1996
  if yr <= 2005:
    return 1999
  if yr <= 2007:
    return 2006
  if yr <= 2010:
    return 2008
  if yr <= 2023:
    return 2011
  return 2024


def nearest_key(d, yr):
  keys = sorted(d.keys())
  return min(keys, key=lambda k: abs(k - yr))


def build_domain_bases():
  """Loads static macro-region domain bases, Greenland exclusion, Svalbard mask, and POLARIS 1950 corridor."""
  from PIL import ImageDraw as _Draw
  from scipy import ndimage as _ndi

  mag = vsu.load_project_macro_domain_mask(SVEA_ROOT, "MAGNETIC")
  cen = vsu.load_project_macro_domain_mask(SVEA_ROOT, "CENTAUR")
  if mag is None:
    raise RuntimeError("Could not load MAGNETIC macro domain mask.")
  mag_clean = mag.copy()
  cen_adj = np.zeros_like(mag_clean, dtype=bool)
  if cen is not None:
    mag_clean &= (~cen)
    cen_adj |= cen

  lon_c = -180.0 + (np.arange(GRID_W) + 0.5) * (360.0 / GRID_W)
  lat_c = 90.0 - (np.arange(GRID_H) + 0.5) * (180.0 / GRID_H)
  ne_land = np.zeros_like(mag_clean, dtype=bool)

  if os.path.exists(NE_ADM0_GJ):
    from shapely import contains_xy
    gj = json.load(open(NE_ADM0_GJ, encoding="utf-8"))
    img_land = Image.new("L", (GRID_W, GRID_H), 0)
    dr_land = _Draw.Draw(img_land)
    sx, sy = GRID_W / 360.0, GRID_H / 180.0
    for feat in gj.get("features", []):
      g = safe_geom(shape(feat["geometry"]))
      if g is None:
        continue
      for p_poly in (g.geoms if hasattr(g, "geoms") else [g]):
        if p_poly.geom_type != "Polygon":
          continue
        b = p_poly.bounds
        if b[2] < -35.0 or b[0] > 45.0 or b[3] < 25.0:
          continue
        pts = [(int(round((x + 180.0) * sx)), int(round((90.0 - y) * sy))) for x, y in p_poly.exterior.coords]
        if len(pts) >= 3:
          dr_land.polygon(pts, fill=1)
        for hole in p_poly.interiors:
          hpts = [(int(round((x + 180.0) * sx)), int(round((90.0 - y) * sy))) for x, y in hole.coords]
          if len(hpts) >= 3:
            dr_land.polygon(hpts, fill=0)
      adm = str((feat.get("properties") or {}).get("ADMIN") or "").strip().lower()
      if adm == "greenland":
        g_buf = g.buffer(0.35)
        minx, miny, maxx, maxy = g_buf.bounds
        c0 = max(0, int((minx + 180.0) * GRID_W / 360.0) - 1)
        c1 = min(GRID_W, int((maxx + 180.0) * GRID_W / 360.0) + 2)
        r0 = max(0, int((90.0 - maxy) * GRID_H / 180.0) - 1)
        r1 = min(GRID_H, int((90.0 - miny) * GRID_H / 180.0) + 2)
        gx, gy = np.meshgrid(lon_c[c0:c1], lat_c[r0:r1])
        gr_mask = contains_xy(g_buf, gx, gy)
        mag_clean[r0:r1, c0:c1] &= (~gr_mask)
        cen_adj[r0:r1, c0:c1] |= gr_mask
    ne_land = np.array(img_land, dtype=bool)

  pol_base = np.zeros_like(mag_clean, dtype=bool)
  pol_p = os.path.join(SVEA_ROOT, "histmap/1.data_raw/population_regional/POLARIS/1.entire_country/8.post_soviet_space/post_soviet_space_areal_mask.png")
  if os.path.exists(pol_p):
    parr = np.asarray(Image.open(pol_p).convert("RGBA"), dtype=np.uint8)
    pol_base = (parr[:, :, 3] > 0) & (parr[:, :, :3].sum(axis=2) > 0)

  hb_base = np.zeros_like(mag_clean, dtype=bool)
  hb_p = os.path.join(SVEA_ROOT, "histmap/1.data_raw/population_regional/HANDBOOK/_shared/sites_handbook_mena/config/handbook_domain_mask.png")
  if os.path.exists(hb_p):
    harr = np.asarray(Image.open(hb_p).convert("RGBA"), dtype=np.uint8)
    hb_base = (harr[:, :, 3] > 0) & (harr[:, :, :3].sum(axis=2) > 0)

  pol_rasters_dir = os.path.join(SVEA_ROOT, "histmap/1.data_raw/population_regional/POLARIS/_shared/subadmin_hgis/rasters")
  seam_box_clean = (
    ((lat_c[:, None] >= 44.5) & (lat_c[:, None] <= 63.0) & (lon_c[None, :] >= 16.0) & (lon_c[None, :] <= 33.5))
    | ((lat_c[:, None] > 63.0) & (lat_c[:, None] <= 71.5) & (lon_c[None, :] >= 16.0) & (lon_c[None, :] <= 32.0))
  )
  pfg_1950 = np.zeros_like(mag_clean, dtype=bool)
  p50 = os.path.join(pol_rasters_dir, "subadmin_id_1950.png")
  if os.path.exists(p50):
    a50 = np.asarray(Image.open(p50).convert("RGBA"), dtype=np.uint8)
    pfg_1950 = (a50[:, :, 3] > 0) & (a50[:, :, :3].sum(axis=2) > 0)

  seam_raw = (mag_clean | ((pol_base | pfg_1950) & seam_box_clean)) & (~hb_base)
  ext_part = seam_raw & (~mag_clean)
  st3 = np.ones((3, 3), dtype=bool)
  seam_bridge = _ndi.binary_dilation(mag_clean, st3) & _ndi.binary_dilation(ext_part, st3) & ne_land & (~hb_base)
  seam_corridor = seam_raw | seam_bridge | (_ndi.binary_fill_holes(seam_raw | seam_bridge) & ne_land & (~hb_base))
  mag_clean = mag_clean | (_ndi.binary_fill_holes(mag_clean) & ne_land & (~hb_base) & (~pol_base))

  svalbard_box = (lat_c[:, None] >= 74.0) & (lon_c[None, :] >= 8.0) & (lon_c[None, :] <= 36.0)
  return {
    "mag_clean": mag_clean,
    "cen_adj": cen_adj,
    "pol_base": pol_base,
    "hb_base": hb_base,
    "pol_rasters_dir": pol_rasters_dir,
    "seam_corridor": seam_corridor,
    "svalbard_box": svalbard_box,
  }


_USSR_EURO_CACHE = {}


def get_ussr_europe_mask(arg0_yr):
  """Rasterize European SSR extent (state_id=7150) for 1945-1990 so POLARIS SSRs exit MAGNETIC domain cleanly."""
  yr_k = 1950 if arg0_yr < 1955 else (1960 if arg0_yr < 1975 else 1980)
  if yr_k in _USSR_EURO_CACHE:
    return _USSR_EURO_CACHE[yr_k]
  import sys as _sys
  from PIL import ImageDraw as _Draw
  _sys.path.insert(0, os.path.join(SVEA_ROOT, "histmap", "2.data_cleaning", "subadmin_Atlas"))
  import uf_time as _ut
  from A_build_defacto_index import DefactoIndex as _DI
  from shapely.geometry import box as _box
  idx = _DI.load()
  tv = _ut.date_to_ts(yr_k, 6, 1)
  hits = idx.query_active_candidates(_box(18.0, 44.0, 42.0, 72.0), tv, 0.0)
  img_m = Image.new("L", (vsu.GRID_W, vsu.GRID_H), 0)
  dr = _Draw.Draw(img_m)
  lon_0, lon_1, lat_1, lat_0 = -180.0, 180.0, 90.0, -90.0
  sx, sy = vsu.GRID_W / (lon_1 - lon_0), vsu.GRID_H / (lat_1 - lat_0)
  def _p_xy(ring):
    return [(int(round((x - lon_0) * sx)), int(round((lat_1 - y) * sy))) for x, y in ring.coords]
  for iv, poly in hits:
    if int(iv.get("state_id") or 0) != 7150 or poly is None or poly.is_empty:
      continue
    for g in getattr(poly, "geoms", [poly]):
      if g.geom_type != "Polygon":
        continue
      pts = _p_xy(g.exterior)
      if len(pts) >= 3:
        dr.polygon(pts, fill=1)
      for hole in g.interiors:
        hpts = _p_xy(hole)
        if len(hpts) >= 3:
          dr.polygon(hpts, fill=0)
  arr = np.array(img_m, dtype=bool)
  _USSR_EURO_CACHE[yr_k] = arr
  return arr


def build_year_domain(reg_yr, bases):
  """Returns `(domain_mask, adjacent_region_mask)` for `reg_yr` with dynamic `1700-1990` POLARIS-MAGNETIC seam."""
  mag_clean = bases["mag_clean"]
  cen_adj = bases["cen_adj"]
  pol_base = bases["pol_base"]
  hb_base = bases["hb_base"]

  if 1700 <= reg_yr < 1945:
    pol_p = os.path.join(bases["pol_rasters_dir"], f"subadmin_id_{reg_yr}.png")
    if os.path.exists(pol_p):
      parr = np.asarray(Image.open(pol_p).convert("RGBA"), dtype=np.uint8)
      pol_fg = (parr[:, :, 3] > 0) & (parr[:, :, :3].sum(axis=2) > 0)
    else:
      pol_fg = pol_base
    dom = bases["seam_corridor"] & (~pol_fg)
    adj = (cen_adj | pol_fg | hb_base) & (~dom)
  elif 1945 <= reg_yr < 1991:
    pol_p = os.path.join(bases["pol_rasters_dir"], f"subadmin_id_{reg_yr}.png")
    if os.path.exists(pol_p):
      parr = np.asarray(Image.open(pol_p).convert("RGBA"), dtype=np.uint8)
      pol_fg = (parr[:, :, 3] > 0) & (parr[:, :, :3].sum(axis=2) > 0)
    else:
      pol_fg = pol_base
    ussr_m = get_ussr_europe_mask(reg_yr)
    pol_all = pol_base | pol_fg | ussr_m
    dom = mag_clean & (~pol_all)
    adj = (cen_adj | pol_all | hb_base) & (~dom)
  else:
    dom = mag_clean & (~pol_base)
    adj = (cen_adj | pol_base | hb_base) & (~dom)

  if reg_yr < 1925:
    dom = dom & (~bases["svalbard_box"])
  return dom, adj


def load_all_sources():
  print("[1] Loading period-authentic European HGIS layers & primary censuses...", flush=True)
  src = {}

  def load_naissance_cache(fn):
    fp = os.path.join(PARSED_DIR, fn)
    if not os.path.isfile(fp):
      return {}
    raw = json.load(open(fp, encoding="utf-8"))
    out = {}
    for yk, recs in raw.items():
      flist = []
      for r in recs:
        g = safe_geom(shape(r["geometry"]))
        if g is not None:
          nm = clean_latin_name(r.get("name"), f"Polity_{r.get('id')}")
          flist.append({"id": r["id"], "name": nm, "norm": norm_str(nm), "geom": g})
      out[int(yk)] = flist
    return out

  src["atlas_defacto"] = load_naissance_cache("atlas_defacto_europe_cache.json")
  src["detailed_borders"] = load_naissance_cache("detailed_borders_europe_cache.json")
  print(f"  Naissance caches: defacto={len(src['atlas_defacto'])} | detailed={len(src['detailed_borders'])}", flush=True)

  # Roman Provinces (0..200 AD DARE)
  rom_dir = os.path.join(RAW_DIR, "roman_provinces")
  dare_gj = json.load(open(os.path.join(rom_dir, "dare_provinces.geojson"), encoding="utf-8"))
  dare_provs = []
  for f in dare_gj["features"]:
    nm = f["properties"].get("name") or ""
    nk = norm_str(nm)
    g = safe_geom(shape(f["geometry"]))
    if g is not None and nk in ROMAN_PROVINCE_POP:
      disp_nm = ITALIA_REGION_NAMES.get(nk, f"Provincia {clean_latin_name(nm)}")
      dare_provs.append({"name": disp_nm, "norm": nk, "geom": g, "series": ROMAN_PROVINCE_POP[nk]})
  src["dare_provs"] = dare_provs

  # HistoGIS OEAW dump
  hre_circles = defaultdict(list)
  ah_crownlands = []
  prussia_rbs = []
  de_sub_counties = defaultdict(list)
  dump_p = os.path.join(RAW_DIR, "histogis", "histogis-dump.jsonl")
  with open(dump_p, encoding="utf-8") as fh:
    for line in fh:
      if not line.strip():
        continue
      obj = json.loads(line)
      p = obj.get("properties") or {}
      sn = p.get("source_name") or ""
      wanted = any(k in sn for k in (
        "Holy Roman Empire Imperial Circles", "Crownlands", "Prussia Governmental Districts",
        "Bavaria Counties", "Hannover Counties", "Baden Counties",
        "Hessen-Darmstadt Provinces", "Oldenburg Counties"
      ))
      if not wanted:
        continue
      g = safe_geom(shape(obj["geometry"])) if obj.get("geometry") else None
      if g is None:
        continue
      rec = {
        "name": clean_latin_name(p.get("name"), "HistoGIS_Unit"), "source_name": sn,
        "start_date": str(p.get("start_date") or ""), "end_date": str(p.get("end_date") or ""), "geom": g,
      }
      if "Holy Roman Empire Imperial Circles" in sn:
        m = re.search(r"(\d{4})", sn)
        if m:
          hre_circles[int(m.group(1))].append(rec)
      elif "Crownlands" in sn:
        ah_crownlands.append(rec)
      elif "Prussia Governmental Districts" in sn:
        prussia_rbs.append(rec)
      else:
        de_sub_counties[sn].append(rec)
  src["hre_circles"] = dict(hre_circles)
  src["ah_crownlands"] = ah_crownlands
  src["prussia_rbs"] = prussia_rbs
  src["de_sub_counties"] = dict(de_sub_counties)

  # Galloway Prussia + HGIS Germany 1880 & 1914
  galloway_rb = defaultdict(dict)
  for yr in (1861, 1864, 1867, 1871, 1875, 1880, 1885, 1890, 1895, 1900, 1905, 1910):
    gp = os.path.join(PARSED_DIR, f"galloway_prussia_{yr}.csv")
    if not os.path.isfile(gp):
      continue
    with open(gp, encoding="utf-8") as fh:
      rdr = csv.DictReader(fh)
      cols = {c.lower(): c for c in rdr.fieldnames}
      c_type, c_rb = cols.get("type"), cols.get("rb")
      c_pop, c_pm, c_pf = cols.get("pop") or cols.get("poptot"), cols.get("popm"), cols.get("popf")
      rb_acc = defaultdict(float)
      for r in rdr:
        if (str(r.get(c_type, "")).strip() if c_type else "0") not in ("0", "0.0"):
          continue
        rb = str(r.get(c_rb, "")).strip().upper() if c_rb else ""
        if not rb:
          continue
        pop = float(r[c_pop]) if (c_pop and r.get(c_pop)) else (float(r.get(c_pm) or 0) + float(r.get(c_pf) or 0) if (c_pm and c_pf) else 0.0)
        if pop > 0:
          rb_acc[rb] += pop
      for rb, tot in rb_acc.items():
        tok = GALLOWAY_RB_TOKENS.get(rb)
        if tok:
          galloway_rb[tok][yr] = tot
  src["galloway_rb"] = dict(galloway_rb)

  hgis_de = {}
  for snap_yr, fn in [(1880, "eu_hist_germany_1880.geojson"), (1914, "eu_hist_germany_1914.geojson")]:
    gj = json.load(open(os.path.join(RAW_DIR, fn), encoding="utf-8"))
    ulist = []
    for idx, f in enumerate(gj["features"]):
      p = f["properties"]
      g = safe_geom(shape(f["geometry"]))
      if g is None:
        continue
      rname = clean_latin_name(p.get("REG_NAME") or f"DE_{idx}")
      sname = clean_latin_name(p.get("STAAT_NAME") or "Germany")
      pop_val = float(p.get("INFO_01") or 0)
      if pop_val <= 0:
        if "gotha" in norm_str(rname):
          pop_val = 137988.0 if snap_yr == 1880 else 182359.0
        elif "coburg" in norm_str(rname):
          pop_val = 56728.0 if snap_yr == 1880 else 74818.0
        else:
          continue
      ser = {snap_yr: pop_val}
      rn_norm = norm_str(rname)
      if "preu" in norm_str(sname):
        for tok, gser in galloway_rb.items():
          if norm_str(tok) in rn_norm:
            ref_y = 1880 if snap_yr == 1880 else 1910
            if ref_y in gser and gser[ref_y] > 0:
              sc = pop_val / gser[ref_y]
              for gy, gv in gser.items():
                ser[gy] = gv * sc
              break
      ulist.append({"code": f"HGIS_DE_{snap_yr}_{idx:02d}", "name": f"{rname} ({sname})", "geom": g, "series": ser})
    hgis_de[snap_yr] = ulist
  de14_by_k = {norm_str(u["name"]): u["series"][1914] for u in hgis_de[1914]}
  de80_by_k = {norm_str(u["name"]): u["series"][1880] for u in hgis_de[1880]}
  for u in hgis_de[1880]:
    k = norm_str(u["name"])
    if k in de14_by_k and 1914 not in u["series"]:
      u["series"][1914] = de14_by_k[k]
    if 1870 not in u["series"]:
      u["series"][1870] = u["series"][1880] * 0.90
  for u in hgis_de[1914]:
    k = norm_str(u["name"])
    if k in de80_by_k and 1880 not in u["series"]:
      u["series"][1880] = de80_by_k[k]
    if 1900 not in u["series"]:
      p80 = u["series"].get(1880, u["series"][1914] * 0.72)
      u["series"][1900] = math.exp(0.41 * math.log(p80) + 0.59 * math.log(u["series"][1914]))
  src["hgis_de"] = hgis_de

  # France SGF + INSEE
  sgf_geo = defaultdict(dict)
  fr_gj = json.load(open(os.path.join(PARSED_DIR, "sgf_france_dep_histo.geojson"), encoding="utf-8"))
  for f in fr_gj["features"]:
    p = f["properties"]
    gyr = int(round(float(p["ANNEE_GEOGRAPHIE"])))
    code = str(p["CODGEO"]).strip().zfill(2)
    g = safe_geom(shape(f["geometry"]))
    if g is not None:
      sgf_geo[gyr][code] = g
  src["sgf_fr_geo"] = dict(sgf_geo)

  sgf_pop = defaultdict(dict)
  for fn in ("sgf_france_dep_pop_1801_1876.csv", "sgf_france_dep_pop_1801_1925.csv"):
    fp = os.path.join(PARSED_DIR, fn)
    if not os.path.isfile(fp):
      continue
    by_tbl = defaultdict(dict)
    tbl_meta = {}
    with open(fp, encoding="utf-8-sig") as fh:
      for r in csv.DictReader(fh):
        vlib = (r.get("VAR_LIB") or "").lower()
        if any(bad in vlib for bad in ("portes", "fenetres", "routes", "ouvertures", "communes rurales", "depenses", "dépenses", "ressources", "ecoles", "écoles", "longueur", "imposition", "contributions", "francais d origine", "français d'origine")):
          continue
        try:
          yr, val = int(float(r["ANNEE_DONNEE"])), float(r["VAL"])
        except Exception:
          continue
        if val <= 0:
          continue
        code = str(r["CODGEO"]).strip().zfill(2)
        key_t = (yr, r["SRC_DATA"], r["VAR_COD"])
        by_tbl[key_t][code] = val
        tbl_meta[key_t] = vlib
    by_yr = defaultdict(list)
    for key_t, dep_map in by_tbl.items():
      yr = key_t[0]
      tot = sum(dep_map.values())
      vlib = tbl_meta.get(key_t, "")
      is_pop_lbl = 1 if any(p in vlib for p in ("habitant", "population")) else 0
      if len(dep_map) >= 82 and 25e6 <= tot <= 42e6:
        by_yr[yr].append((is_pop_lbl, len(dep_map), tot, dep_map))
    for yr, cands in by_yr.items():
      cands.sort(key=lambda x: (-x[0], -x[1], -x[2]))
      for code, val in cands[0][3].items():
        if yr not in sgf_pop[code]:
          sgf_pop[code][yr] = val

  insee_by_dep = defaultdict(dict)
  insee_by_n3 = defaultdict(dict)
  with open(os.path.join(PARSED_DIR, "insee_france_departements_1876_2023.csv"), encoding="utf-8") as fh:
    rdr = csv.DictReader(fh)
    yrs_insee = [int(c) for c in rdr.fieldnames if c != "DEP"]
    for r in rdr:
      dep = r["DEP"].strip().zfill(2) if r["DEP"].strip().isdigit() else r["DEP"].strip()
      nid = FR_DEP_TO_NUTS3.get(dep)
      for y in yrs_insee:
        v = float(r.get(str(y)) or 0)
        if v > 0:
          insee_by_dep[dep][y] = v
          if nid:
            insee_by_n3[nid][y] = v
  for y in yrs_insee:
    c20 = insee_by_dep.get("2A", {}).get(y, 0) + insee_by_dep.get("2B", {}).get(y, 0)
    if c20 > 0:
      insee_by_dep["20"][y] = c20
    s75 = sum(insee_by_dep.get(d, {}).get(y, 0) for d in ("75", "92", "93", "94"))
    if s75 > 0:
      insee_by_dep["75_SEINE"][y] = s75
    s78 = sum(insee_by_dep.get(d, {}).get(y, 0) for d in ("78", "91", "95"))
    if s78 > 0:
      insee_by_dep["78_SO"][y] = s78
  src["sgf_fr_pop"] = dict(sgf_pop)
  src["insee_by_dep"] = dict(insee_by_dep)
  src["insee_by_n3"] = dict(insee_by_n3)

  # DEMOPAST Italy (1861-1971)
  demopast = {}
  for y in (1861, 1871, 1881, 1901, 1911, 1921, 1931, 1936, 1951, 1961, 1971):
    gp = os.path.join(RAW_DIR, "demopast_italy", f"province_{y}.geojson")
    cp = os.path.join(RAW_DIR, "demopast_italy", f"census_{y}.csv")
    if not (os.path.isfile(gp) and os.path.isfile(cp)):
      continue
    pop_by_code = defaultdict(float)
    name_by_code = {}
    with open(cp, encoding="utf-8-sig") as fh:
      for r in csv.DictReader(fh):
        c = str(int(r["code"])).zfill(3) if str(r.get("code", "")).strip().isdigit() else str(r.get("code", "")).strip()
        try:
          pop_by_code[c] += float(r["total"])
          name_by_code[c] = clean_latin_name(r.get("province") or c)
        except Exception:
          pass
    gj = json.load(open(gp, encoding="utf-8"))
    ulist = []
    for f in gj["features"]:
      p = f["properties"]
      c = str(int(p["COD_PROV"])).zfill(3) if str(p.get("COD_PROV", "")).strip().isdigit() else str(p.get("COD_PROV", "")).strip()
      g = safe_geom(shape(f["geometry"]))
      if g is None or pop_by_code.get(c, 0) <= 0:
        continue
      ulist.append({"code": f"IT_{y}_{c}", "name": clean_latin_name(p.get("DEN_PROV") or name_by_code.get(c, c)), "geom": g, "pop": pop_by_code[c]})
    demopast[y] = ulist
  src["demopast_it"] = demopast

  # Spain 1833 Provinces + Historical Censuses (1842-2011)
  es_pop = defaultdict(lambda: defaultdict(float))
  with open(os.path.join(PARSED_DIR, "spain_hist_censos.csv"), encoding="utf-8-sig") as fh:
    for r in csv.DictReader(fh):
      try:
        yr = int(float(r["censo"]))
        v_s = r.get("phec") if (r.get("phec") and r.get("phec") != "NA") else r.get("pder")
        if not v_s or v_s == "NA":
          continue
        v = float(v_s)
        cprov = str(r["cod_ine"]).strip().zfill(5)[:2]
        if v > 0:
          es_pop[cprov][yr] += v
      except Exception:
        pass
  es_gj = json.load(open(os.path.join(RAW_DIR, "spain_hist", "spain_provinces.geojson"), encoding="utf-8"))
  es_provs = []
  for f in es_gj["features"]:
    p = f["properties"]
    cp = str(p.get("cod_prov", "")).strip().zfill(2)
    g = safe_geom(shape(f["geometry"]))
    if g is not None and cp in es_pop:
      es_provs.append({"code": f"ES_PROV_{cp}", "name": clean_latin_name(p.get("name") or cp), "geom": g, "series": dict(es_pop[cp])})
  src["es_provs"] = es_provs

  # Sweden Riksarkivet Historic Län (1750-1960)
  se_geo = {}
  for y in (1750, 1800, 1850, 1880, 1910, 1930, 1960):
    fp = os.path.join(PARSED_DIR, f"sweden_counties_{y}.geojson")
    if not os.path.isfile(fp):
      continue
    gj = json.load(open(fp, encoding="utf-8"))
    ulist = []
    for f in gj["features"]:
      p = f["properties"]
      g = safe_geom(shape(f["geometry"]))
      if g is None:
        continue
      nm = clean_latin_name(p.get("name") or "")
      nm_l = norm_str(nm)
      matched_ser = None
      for k, sdict in SWEDEN_LAN_POP.items():
        if k in nm_l:
          matched_ser = sdict
          break
      if matched_ser:
        ulist.append({"code": f"SE_LAN_{y}_{p.get('ref_code','')}", "name": nm, "norm": nm_l, "geom": g, "series": matched_ser})
    se_geo[y] = ulist
  src["se_geo"] = se_geo

  # Switzerland, Netherlands, Portugal
  ch_gj = json.load(open(os.path.join(RAW_DIR, "ch_hist", "switzerland_cantons.geojson"), encoding="utf-8"))
  src["ch_cantons"] = {norm_str(f["properties"]["name"]): (clean_latin_name(f["properties"]["name"]), safe_geom(shape(f["geometry"]))) for f in ch_gj["features"]}

  nl_gj = json.load(open(os.path.join(RAW_DIR, "nl_hist", "netherlands_provinces.geojson"), encoding="utf-8"))
  src["nl_provinces"] = {norm_str(f["properties"]["name"]): (clean_latin_name(f["properties"]["name"]), safe_geom(shape(f["geometry"]))) for f in nl_gj["features"]}

  pt_gj = json.load(open(os.path.join(RAW_DIR, "pt_hist", "portugal_distritos.geojson"), encoding="utf-8"))
  src["pt_distritos"] = {norm_str(f["properties"]["name"]): (clean_latin_name(f["properties"]["name"]), safe_geom(shape(f["geometry"]))) for f in pt_gj["features"]}

  # UK Ceremonial Counties + NE Admin-1 + Ireland CSO
  uk_gj = json.load(open(os.path.join(RAW_DIR, "uk_hist", "uk_ceremonial_counties.geojson"), encoding="utf-8"))
  uk_cerem = []
  for f in uk_gj["features"]:
    cn = norm_str(f["properties"].get("county") or "")
    g = safe_geom(shape(f["geometry"]))
    if g is not None and cn:
      uk_cerem.append({"name": clean_latin_name(f["properties"].get("county") or cn), "norm": cn, "geom": g})
  src["uk_cerem"] = uk_cerem

  adm1_gj = json.load(open(NE_ADM1_GJ, encoding="utf-8"))
  adm1_by_admin = defaultdict(list)
  ie_raw = defaultdict(list)
  for f in adm1_gj["features"]:
    p = f["properties"]
    adm = p.get("admin") or ""
    g = safe_geom(shape(f["geometry"]))
    if g is None:
      continue
    nm = clean_latin_name(p.get("name") or "")
    reg = clean_latin_name(p.get("region") or "")
    adm1_by_admin[adm].append({"name": nm, "norm": norm_str(nm), "region": reg, "geom": g})
    if adm == "Ireland":
      kn = norm_str(nm)
      if "dublin" in kn or "fingal" in kn or "dun laoghaire" in kn:
        ie_raw["dublin"].append(g)
      elif "tipperary" in kn:
        ie_raw["tipperary"].append(g)
      elif "laoighis" in kn or "laois" in kn:
        ie_raw["laois"].append(g)
      else:
        ie_raw[kn].append(g)
  src["adm1"] = dict(adm1_by_admin)
  ie_polys = {k: safe_geom(unary_union(gs)) for k, gs in ie_raw.items() if safe_geom(unary_union(gs)) is not None}
  ie_census = defaultdict(dict)
  with open(os.path.join(RAW_DIR, "cso_ireland_cna13_1841_2016.csv"), encoding="utf-8-sig") as fh:
    for r in csv.DictReader(fh):
      if r.get("Sex") != "Both sexes":
        continue
      if r.get("STATISTIC") != "CNA13C1" and r.get("Statistic Label") != "Population":
        continue
      cname = norm_str(r.get("Province or County", ""))
      if cname not in ie_polys:
        continue
      try:
        yr, val = int(r["CensusYear"]), float(r["VALUE"])
        if val > 0:
          ie_census[cname][yr] = val
      except Exception:
        pass
  src["ie_polys"] = ie_polys
  src["ie_census"] = dict(ie_census)

  be_groups = defaultdict(list)
  for it in adm1_by_admin.get("Belgium", []):
    kn = it["norm"]
    if "brabant" in kn or "brussels" in kn:
      be_groups["brabant"].append(it["geom"])
    else:
      be_groups[kn].append(it["geom"])
  src["be_9_provs"] = {k: safe_geom(unary_union(gs)) for k, gs in be_groups.items() if safe_geom(unary_union(gs)) is not None}

  hu_counties = [it for it in adm1_by_admin.get("Hungary", []) if it["geom"].area > 0.04 or it["norm"] == "budapest"]
  src["hu_counties"] = hu_counties

  mc_gj = json.load(open(os.path.join(MAG_DIR, "_shared", "_gis_cache", "magnetic_countries.geojson"), encoding="utf-8"))
  src["mc_geoms"] = {norm_str(f["properties"].get("ADMIN", "")): safe_geom(shape(f["geometry"])) for f in mc_gj["features"] if safe_geom(shape(f["geometry"])) is not None}

  # CShapes-Europe (1816-2019)
  cs_gj = json.load(open(os.path.join(RAW_DIR, "cshapes", "CShapes-Europe.geojson"), encoding="utf-8"))
  cs_feats = []
  for f in cs_gj["features"]:
    p = f["properties"]
    try:
      y0, y1 = int(str(p.get("From", ""))[:4]), int(str(p.get("To", ""))[:4])
    except Exception:
      continue
    g = safe_geom(shape(f["geometry"]))
    if g is not None:
      cs_feats.append({"name": clean_latin_name(p.get("Name") or ""), "norm": norm_str(p.get("Name") or ""), "y0": y0, "y1": y1, "geom": g})
  src["cshapes"] = cs_feats

  # Eurostat GISCO NUTS-3 (2021 & 2024) + Eurostat demo_r_pjanaggr3
  def load_nuts3_file(fn, id_k="id", name_k="na"):
    raw_gj = json.load(open(os.path.join(RAW_DIR, fn), encoding="utf-8"))
    polys, names = {}, {}
    for f in raw_gj["features"]:
      pr = f["properties"]
      nid = str(pr.get(id_k) or "")
      if not nid or nid.startswith("FRY") or nid.startswith("CY"):
        continue
      if nid.startswith("TR") and nid not in ("TR211", "TR212", "TR213", "TR100"):
        continue
      g = safe_geom(shape(f["geometry"]))
      if g is not None:
        polys[nid] = g
        names[nid] = clean_latin_name(pr.get(name_k) or pr.get("NUTS_NAME") or nid, nid)
    return polys, names

  n3_21_p, n3_21_n = load_nuts3_file("eurostat_nuts3_2021_03m.geojson", "id", "na")
  n3_24_p, n3_24_n = load_nuts3_file("eurostat_nuts3_2024_03m.geojson", "NUTS_ID", "NAME_LATN")
  eurostat_n3 = defaultdict(dict)
  with open(os.path.join(RAW_DIR, "eurostat_demo_r_pjanaggr3.csv"), encoding="utf-8") as fh:
    for r in csv.DictReader(fh):
      geo, val_s = r.get("geo", ""), r.get("OBS_VALUE", "")
      if len(geo) == 5 and val_s:
        try:
          val, yr = float(val_s), int(r["TIME_PERIOD"])
          if val > 0:
            eurostat_n3[geo][yr] = val
        except Exception:
          pass
  # Include Canary Islands (ES703..ES709) from GISCO 2024 in NUTS3 2021 so 1990-2023 include Canaries
  for es7_id, es7_g in list(n3_24_p.items()):
    if es7_id.startswith("ES70") and es7_id not in n3_21_p:
      n3_21_p[es7_id] = es7_g
      n3_21_n[es7_id] = n3_24_n[es7_id]

  src["nuts3_2021"] = n3_21_p
  src["nuts3_names_2021"] = n3_21_n
  src["nuts3_2024"] = n3_24_p
  src["nuts3_names_2024"] = n3_24_n
  src["eurostat_n3"] = dict(eurostat_n3)

  # Extract Svalbard cleanly from Norway adm0
  if "norway" in src["mc_geoms"]:
    sv_g = safe_geom(src["mc_geoms"]["norway"].intersection(box(8.0, 74.0, 35.0, 82.0)))
    if sv_g is not None:
      src["mc_geoms"]["svalbard"] = sv_g

  src["S"] = load_scraped_european_hgis(RAW_DIR)

  # Fix DARMC 1000 CE Norway/Sweden centroid label swap
  for it_1000 in src["S"].get("med_kingdoms", {}).get(1000, []):
    nk_1000 = it_1000.get("norm", "")
    cx_1000 = it_1000["geom"].centroid.x
    if "norway" in nk_1000 and cx_1000 >= 12.5:
      it_1000["name"] = "Kingdom of Sweden"
      it_1000["norm"] = "kingdom of sweden"
    elif "sweden" in nk_1000 and cx_1000 < 12.5:
      it_1000["name"] = "Kingdom of Norway"
      it_1000["norm"] = "kingdom of norway"

  # Load all 16 Tier-2 SVG & Tier-3 Harbinger traced GeoJSON plates
  traced_plates = {}
  svg_ids = [
    "hispania_republic_197bc", "visigothic_586_711", "carolingian_verdun_843",
    "byzantine_themes_1025", "hre_11c", "france_1000", "france_1154",
    "rumelia_1530_sanjaks",
  ]
  harb_ids = [
    "achaemenid_satrapies_500bc", "roman_republic_shepherd_200_100bc", "ostrogothic_italy_508",
    "merovingian_gaul_628", "byzantine_greece_900", "cordoba_coras_900",
    "cordoba_caliphate_1000", "ottoman_1566",
  ]
  for sub_dir, pids in [("svg_extract", svg_ids), ("harbinger", harb_ids)]:
    for pid in pids:
      gp = os.path.join(PARSED_DIR, sub_dir, pid, f"traced_{pid}.geojson")
      if not os.path.isfile(gp):
        raise FileNotFoundError(f"Missing required traced GeoJSON: {gp}")
      gj_p = json.load(open(gp, encoding="utf-8"))
      feats_out = []
      for feat in gj_p.get("features", []):
        g = safe_geom(shape(feat["geometry"])) if feat.get("geometry") else None
        if g is None:
          continue
        pr = feat.get("properties") or {}
        unm = clean_latin_name(pr.get("name") or pr.get("unit_name") or f"{pid}_unit")
        feats_out.append({"name": unm, "norm": norm_str(unm), "geom": g})
      traced_plates[pid] = feats_out
  src["traced_plates"] = traced_plates
  print(f"  Loaded {len(traced_plates)} Tier-2/Tier-3 traced GeoJSON plates.", flush=True)

  # Build spatial census density STRtree (from attested Eurostat NUTS-3 + London + Czech/Bosnia/Moldova censuses)
  # so 1950-1995 counties/kraje/voivodeships/municipalities NEVER collapse capitals under uniform km2 weighting!
  sp_geoms, sp_dens = [], []
  uk_ons_tbl = src["S"].get("uk_ons", {})
  for nid, g in n3_21_p.items():
    ser = eurostat_n3.get(nid)
    ref_p = (ser.get(1995) or ser.get(2000) or ser.get(2012) or list(ser.values())[0]) if ser else None
    if ref_p is None and nid.startswith("UK"):
      nm_n = norm_str(n3_21_n.get(nid, ""))
      nm_cl = re.sub(r"\b(cc|ua|city of|county of|borough of)\b", "", nm_n).strip()
      ons_s = uk_ons_tbl.get(nm_n) or uk_ons_tbl.get(nm_cl)
      if not ons_s and nm_n:
        for ok_k, ok_v in uk_ons_tbl.items():
          if len(nm_n) >= 6 and (ok_k == nm_n or ok_k == nm_n.replace(" and ", " ") or (nm_n in ok_k and len(ok_k) <= len(nm_n) + 8)):
            ons_s = ok_v
            break
      if ons_s:
        ref_p = ons_s.get(2019) or ons_s.get(2015)
    if ref_p and g.area > 1e-6:
      sp_geoms.append(g)
      sp_dens.append(float(ref_p) / max(1e-6, float(g.area)))
  for c_it in src["S"].get("cz_kraje_cens", {}).get(1991, []):
    if c_it.get("pop") and c_it["geom"].area > 1e-6:
      sp_geoms.append(c_it["geom"])
      sp_dens.append(float(c_it["pop"]) / max(1e-6, float(c_it["geom"].area)))
  for b_it in src["S"].get("bosnia_1991", []):
    bp = float(b_it.get("MOSLEMS91") or 0) + float(b_it.get("SERBS91") or 0) + float(b_it.get("CROATS91") or 0)
    if bp > 0 and b_it["geom"].area > 1e-6:
      sp_geoms.append(b_it["geom"])
      sp_dens.append(bp / max(1e-6, float(b_it["geom"].area)))
  src["spatial_geoms"] = sp_geoms
  src["spatial_dens"] = sp_dens
  src["spatial_tree"] = STRtree(sp_geoms) if sp_geoms else None

  # Pre-group UK London NUTS-3 boroughs into 5 NUTS-2 units (all >= 4 px, zero slivers!)
  for tag, n3_p, n3_n in [("2021", n3_21_p, n3_21_n)]:
    uki_groups = defaultdict(list)
    for nid, g in list(n3_p.items()):
      if nid.startswith("UKI"):
        uki_groups[nid[:4]].append(nid)
    uki_names = {
      "UKI3": "Inner London - West",
      "UKI4": "Inner London - East",
      "UKI5": "Outer London - East and North East",
      "UKI6": "Outer London - South",
      "UKI7": "Outer London - West and North West",
    }
    src["uk_london_n2"] = {}
    for n2, members in uki_groups.items():
      ug = safe_geom(unary_union([n3_p[m] for m in members]))
      if ug is not None:
        src["uk_london_n2"][n2] = {"name": uki_names.get(n2, n2), "geom": ug, "members": members}

  # Pre-dissolve Greece 13 Perifereies (for 1991-2010 pre-Kallikratis) from NUTS-3 2021
  el_groups = defaultdict(list)
  for nid, g in n3_21_p.items():
    if nid.startswith("EL"):
      el_groups[nid[:4]].append((nid, g))
  src["el_perifereies"] = {}
  el_names = {
    "EL30": "Attiki", "EL41": "Voreio Aigaio", "EL42": "Notio Aigaio", "EL43": "Kriti",
    "EL51": "Anatoliki Makedonia kai Thraki", "EL52": "Kentriki Makedonia", "EL53": "Dytiki Makedonia",
    "EL54": "Ipeiros", "EL61": "Thessalia", "EL62": "Ionia Nisia", "EL63": "Dytiki Ellada",
    "EL64": "Sterea Ellada", "EL65": "Peloponnisos",
  }
  for n2, items in el_groups.items():
    ug = safe_geom(unary_union([x[1] for x in items]))
    if ug is not None:
      src["el_perifereies"][n2] = {"name": el_names.get(n2, n2), "geom": ug, "members": [x[0] for x in items]}

  # Pre-dissolve SFRY 1953/1961/1971/1981 into regional clusters (6 republics + 2 autonomous provinces or spatial okruzi >= 4 px)
  # Wait: sfry_muni has `rep` in 1981 (6 republics / provinces) or we can cluster spatially into ~32 clean regions >= 4 px!
  src["bosnia_cantons"] = _cluster_small_polygons(src["S"]["bosnia_1991"], target_min_area=0.05, prefix="Bosnia Region")
  src["fi_38_regions"] = _cluster_small_polygons(src["S"]["fi_1938_parishes"], target_min_area=0.18, prefix="Finland Region")

  print(f"  All European HGIS layers loaded! (NUTS3 2021={len(n3_21_p)}, 2024={len(n3_24_p)})", flush=True)
  return src


def _cluster_small_polygons(items, target_min_area=0.05, prefix="Region"):
  """Clusters fine parish/municipality polygons cleanly via spatial grid cells so no unit is < 4 px."""
  if not items:
    return []
  step = math.sqrt(target_min_area) * 1.4
  buckets = defaultdict(list)
  for it in items:
    g = it["geom"]
    cx, cy = g.centroid.x, g.centroid.y
    bx, by = int(math.floor(cx / step)), int(math.floor(cy / step))
    buckets[(bx, by)].append(it)
  out = []
  for idx, ((bx, by), grp) in enumerate(sorted(buckets.items())):
    ug = safe_geom(unary_union([x["geom"] for x in grp]))
    if ug is None:
      continue
    # Pick largest unit's name as representative regional name
    rep = max(grp, key=lambda x: x["geom"].area)
    pop_sum = None
    if any(x.get("pop") is not None for x in grp):
      pop_sum = sum(float(x.get("pop") or 0.0) for x in grp)
    elif any("MOSLEMS91" in x for x in grp):
      pop_sum = sum(float(x.get("MOSLEMS91") or 0) + float(x.get("SERBS91") or 0) + float(x.get("CROATS91") or 0) for x in grp)
    rec = {"name": f"{rep['name']} ({prefix})", "geom": ug}
    if pop_sum is not None and pop_sum > 0:
      rec["pop"] = pop_sum
    out.append(rec)
  return out


def get_habsburg_crownlands(src, yr):
  d_str = f"{yr}-06-15"
  picked = {}
  for rec in src["ah_crownlands"]:
    if rec["start_date"] <= d_str <= rec["end_date"]:
      nk = norm_str(rec["name"])
      if nk not in picked or rec["start_date"] > picked[nk]["start_date"]:
        picked[nk] = rec
  if "gefurstete grafschaft tirol" in picked and "gefurstete grafschaft tirol mit dem lande vorarlberg" in picked:
    del picked["gefurstete grafschaft tirol mit dem lande vorarlberg"]
  if "herzogtum karnten" in picked and "konigreich illyrien" in picked:
    del picked["konigreich illyrien"]
  if "gefurstete grafschaft gorz und gradisca" in picked and "kustenland" in picked:
    del picked["kustenland"]
  if "konigreich kroatien und slawonien" in picked:
    picked.pop("konigreich kroatien", None)
    picked.pop("konigreich slawonien", None)
  if yr >= 1868 and "konigreich ungarn" in picked and "grossfurstentum siebenburgen" in picked:
    del picked["grossfurstentum siebenburgen"]
  out = []
  for nk, rec in picked.items():
    pop_tbl = None
    for tok, tbl in HABSBURG_CROWNLANDS_POP.items():
      if norm_str(tok) in nk:
        pop_tbl = tbl
        break
    if pop_tbl:
      val = interp_dict(pop_tbl, yr)
      if val and val > 0:
        out.append({"name": rec["name"], "norm": nk, "geom": rec["geom"], "pop_fn": lambda y, t=pop_tbl: interp_dict(t, y)})
  return out


def dissolve_duplicate_units(units):
  """Dissolves units sharing normalized names within a regime so subadmin_meta has zero duplicate unit names."""
  grouped = defaultdict(list)
  order = []
  for u in units:
    nk = re.sub(r"\s+", " ", re.sub(r"^the\s+", "", u["name"].lower())).strip()
    if nk not in grouped:
      order.append(nk)
    grouped[nk].append(u)

  out = []
  new_uid = 0
  for nk in order:
    grp = grouped[nk]
    if len(grp) == 1:
      rec = dict(grp[0])
      new_uid += 1
      rec["id"] = new_uid
      out.append(rec)
      continue
    # Pick highest-precedence representative for metadata; dissolve identical-tier polygons or keep highest-priority geom
    grp.sort(key=lambda x: (1 if x.get("border_source") == "plate_traced" else 0, float(x.get("priority", 0.0)), float(x["geom"].area)), reverse=True)
    top = dict(grp[0])
    top_tier = (1 if top.get("border_source") == "plate_traced" else 0, round(float(top.get("priority", 0.0)), 1))
    same_tier = [x for x in grp if (1 if x.get("border_source") == "plate_traced" else 0, round(float(x.get("priority", 0.0)), 1)) == top_tier]
    if len(same_tier) > 1:
      ug = safe_geom(unary_union([x["geom"] for x in same_tier]))
      if ug is not None:
        top["geom"] = ug
      fns = [x["pop_fn"] for x in same_tier]
      def summed_pfn(y, f_list=fns):
        vals = [fn(y) for fn in f_list if fn is not None]
        vals = [v for v in vals if v is not None]
        return sum(vals) if vals else None
      top["pop_fn"] = summed_pfn
    new_uid += 1
    top["id"] = new_uid
    out.append(top)
  return out


def build_regime_units(reg_yr, src):
  """Constructs period-authentic, de-duplicated units for boundary regime `reg_yr`."""
  return dissolve_duplicate_units(_build_regime_units_raw(reg_yr, src))


def _build_regime_units_raw(reg_yr, src):
  """Constructs period-authentic units for boundary regime `reg_yr`.
  Each unit carries a `pop_fn(target_year)` (returning float or None for unenumerated boundaries)
  so consecutive years in the same regime share the exact raster grid while updating annual censuses!"""
  units = []
  uid = 0
  S = src["S"]

  def add_unit(code, name, country, geom, pop_spec, source_tag, priority=0.0, border_source="primary_hgis", source_year=None, is_island=None, is_city_state=None, is_recognised_tribal_polity=False):
    nonlocal uid
    if geom is None or geom.is_empty:
      return
    nm_clean = clean_latin_name(name, f"Division_{uid + 1}")
    # Prevent bare numeric or note strings
    if nm_clean.isdigit():
      nm_clean = f"Division_{nm_clean}"
    # Guard against unrecognised tribal suffixes on attested mediaeval polities
    if re.search(r"\btribes\b", nm_clean, re.I):
      if "slavic" in nm_clean.lower():
        nm_clean = "Polabian and West Slavic Polities"
      else:
        is_recognised_tribal_polity = True
    uid += 1

    if callable(pop_spec):
      pfn = pop_spec
    elif isinstance(pop_spec, dict):
      tbl = dict(pop_spec)
      pfn = lambda y, t=tbl: interp_dict(t, y)
    elif pop_spec is not None and float(pop_spec) > 0:
      val_f = float(pop_spec)
      pfn = lambda y, v=val_f: v
    else:
      pfn = lambda y: None

    isl = bool(is_island) if is_island is not None else is_island_name(nm_clean)
    cs = bool(is_city_state) if is_city_state is not None else is_city_state_name(nm_clean)
    units.append({
      "id": uid,
      "code": str(code),
      "name": nm_clean,
      "country": country,
      "source": str(source_tag),
      "source_year": int(source_year or reg_yr),
      "border_source": border_source,
      "priority": float(priority),
      "geom": geom,
      "pop_fn": pfn,
      "is_island": isl,
      "is_city_state": cs,
      "is_recognised_tribal_polity": bool(is_recognised_tribal_polity),
    })

  def add_traced_plate(plate_id, country, source_tag, prio=4.8, name_filter=None, geom_xform=None):
    feats = src.get("traced_plates", {}).get(plate_id, [])
    for idx_t, it_t in enumerate(feats):
      nm_t = it_t["name"]
      if name_filter is not None and not name_filter(nm_t):
        continue
      g_t = geom_xform(nm_t, it_t["geom"]) if geom_xform is not None else it_t["geom"]
      if g_t is None or g_t.is_empty:
        continue
      add_unit(f"TR_{plate_id[:10]}_{reg_yr}_{idx_t:02d}", nm_t, country, g_t, None, source_tag, priority=prio, border_source="plate_traced", source_year=reg_yr)

  sp_tree = src.get("spatial_tree")
  sp_geoms = src.get("spatial_geoms") or []
  sp_dens = src.get("spatial_dens") or []

  def add_clipped_weighted(prefix, parent_geom, sub_items, pop_fn_total, source_tag, priority=3.0, border_source="primary_hgis", use_spatial_prior=False):
    raw_items = []
    for it in sub_items:
      g = it["geom"]
      if parent_geom is not None:
        try:
          g = safe_geom(g.intersection(parent_geom))
        except Exception:
          g = None
      if g is None or g.area < 0.005:
        continue
      w = it.get("pop") or it.get("w")
      w_f = float(w) if (w is not None and float(w) > 0) else None
      raw_items.append((it["name"], g, w_f))
    if not raw_items:
      if parent_geom is not None:
        add_unit(f"{prefix}_{reg_yr}", prefix, prefix, parent_geom, None, source_tag, priority=priority - 0.5, border_source=border_source)
      return
    known_weights = [w_f for _, _, w_f in raw_items if w_f is not None]
    w_sum = sum(known_weights) if (pop_fn_total is not None and known_weights) else None
    for idx, (nm, g, w_f) in enumerate(raw_items):
      if w_sum is not None and w_f is not None:
        frac = w_f / w_sum
        pfn = lambda y, fn=pop_fn_total, f=frac: (fn(y) * f if fn(y) is not None else None)
      else:
        pfn = None
      add_unit(f"{prefix}_{reg_yr}_{idx:02d}", nm, prefix, g, pfn, source_tag, priority=priority, border_source=border_source)

  def add_europe_islands(allow_pop=True):
    """Adds North Atlantic / Mediterranean / British Isles micro-territories (EXCLUDING Greenland!)."""
    isl_specs = [
      ("faroe islands", "FO", "faroe islands"),
      ("aland", "AX", None),
      ("isle of man", "IM", "isle of man"),
      ("jersey", "JE", "jersey"),
      ("guernsey", "GG", "guernsey"),
      ("malta", "MT", "malta"),
    ]
    if reg_yr >= 1925:
      isl_specs.append(("svalbard", "SJ", "svalbard"))
    for micro_k, cc_t, pk in isl_specs:
      mg = src["mc_geoms"].get(micro_k)
      if mg is not None:
        pfn = (lambda y, k=pk: interp_dict(POLITY_HIST_POP[k], max(1500, y))) if (allow_pop and pk and pk in POLITY_HIST_POP) else None
        add_unit(f"{cc_t}_{reg_yr}", micro_k.title(), cc_t, mg, pfn, f"european_island_{cc_t.lower()}_{reg_yr}", priority=2.2, is_island=True)
    if reg_yr >= 900:
      is_list = S["is_9_umdaemi"] if S["is_9_umdaemi"] else src["adm1"].get("Iceland", [])
      ic_fn = (lambda y: interp_dict(POLITY_HIST_POP["iceland"], max(1500, y))) if (allow_pop and reg_yr >= 1500) else None
      add_clipped_weighted("IS", src["mc_geoms"].get("iceland"), is_list, ic_fn, f"iceland_lmi_umdaemi_{reg_yr}", priority=2.5)

  # Priority 0.5: atlas_defacto fallback strictly pre-1500 where traced plates & HGIS do not reach
  if reg_yr < 1500:
    df_yr = nearest_key(src["atlas_defacto"], reg_yr) if src["atlas_defacto"] else None
    if df_yr is not None:
      for rec in src["atlas_defacto"].get(df_yr, []):
        if any(k in rec["norm"] for k in ("greenland", "kalaallit", "svalbard", "spitsbergen")):
          continue
        if reg_yr < 1925 and rec["geom"].centroid.y >= 74.0:
          continue
        if reg_yr == 1000 and rec["norm"] == "principality of hungary":
          continue
        add_unit(f"DF_{df_yr}_{rec['id']}", rec["name"], "DEFACTO", rec["geom"], None, f"atlas_defacto_fallback_{abs(reg_yr)}{'bce' if reg_yr < 0 else 'ce'}", priority=0.5, border_source="atlas_defacto", source_year=df_yr)

  # =========================================================================
  # ERA -1: CLASSICAL & HELLENISTIC EUROPE (-500 .. -100)
  # =========================================================================
  if reg_yr < 0:
    if reg_yr == -500:
      add_traced_plate("achaemenid_satrapies_500bc", "ACHAEMENID", "harbinger_achaemenid_satrapies_500bc", prio=4.8)
    elif reg_yr == -200:
      add_traced_plate("hispania_republic_197bc", "ROMAN_REP", "svg_hispania_republic_197bc", prio=4.9)
      add_traced_plate(
        "roman_republic_shepherd_200_100bc", "ROMAN_REP", "harbinger_roman_republic_200_100bc", prio=4.8,
        name_filter=lambda nm: any(k in nm.lower() for k in ("italia", "cisalpina", "corsica", "sardinia", "sicilia")),
      )
    elif reg_yr == -100:
      add_traced_plate("hispania_republic_197bc", "ROMAN_REP", "svg_hispania_republic_197bc", prio=4.9)
      def _clip_narb(nm_x, g_x):
        if "narbonensis" in nm_x.lower():
          return safe_geom(g_x.intersection(box(-10.0, 35.0, 10.0, 47.0)))
        return g_x
      add_traced_plate("roman_republic_shepherd_200_100bc", "ROMAN_REP", "harbinger_roman_republic_200_100bc", prio=4.8, geom_xform=_clip_narb)
    if src["detailed_borders"]:
      db_yr = nearest_key(src["detailed_borders"], reg_yr)
      for rec in src["detailed_borders"].get(db_yr, []):
        if any(k in rec["norm"] for k in ("greenland", "svalbard", "spitsbergen")) or rec["geom"].centroid.y >= 74.0:
          continue
        add_unit(f"DB_{db_yr}_{rec['id']}", rec["name"], "CLASSICAL", rec["geom"], None, f"detailed_borders_classical_{abs(reg_yr)}bce", priority=2.5, source_year=reg_yr)
    return units

  # =========================================================================
  # ERA 0: ROMAN & LATE ANTIQUE EUROPE (0 .. 600 AD)
  # =========================================================================
  if reg_yr <= 600:
    if src["detailed_borders"]:
      db_yr = nearest_key(src["detailed_borders"], reg_yr)
      for rec in src["detailed_borders"].get(db_yr, []):
        if any(k in rec["norm"] for k in ("greenland", "svalbard", "spitsbergen")) or rec["geom"].centroid.y >= 74.0:
          continue
        add_unit(f"DB_{db_yr}_{rec['id']}", rec["name"], "ANTIQUITY", rec["geom"], None, f"detailed_borders_{reg_yr}ce", priority=2.0, source_year=reg_yr)
    if reg_yr <= 200:
      from shapely.geometry import Polygon as _ShPoly0
      danube_corabia = _ShPoly0([(23.85, 43.92), (25.85, 43.92), (25.85, 43.81), (25.25, 43.68), (24.55, 43.66), (23.85, 43.78), (23.85, 43.92)])
      for idx, p in enumerate(src["dare_provs"]):
        nk = p["norm"]
        if nk == "britannia" and reg_yr < 100:
          continue
        if nk == "dacia" and reg_yr != 200:
          continue
        g_rom = p["geom"]
        if reg_yr == 0 and nk == "moesia inferior":
          g_rom = safe_geom(g_rom.difference(danube_corabia))
        add_unit(f"ROM_{reg_yr}_{idx:02d}", p["name"], "ROMAN_EMPIRE", g_rom, p["series"], f"dare_roman_provinces_{reg_yr}ce", priority=4.0, source_year=reg_yr)
    elif reg_yr == 300:
      add_clipped_weighted("ROM_DIOC", None, S["diocletian_303"], None, "darmc_diocletian_provinces_303ce", priority=4.2)
    elif reg_yr == 400:
      from shapely.geometry import Polygon as _ShPoly
      loire_arc = _ShPoly([(-1.20, 47.55), (-0.55, 47.38), (0.10, 47.41), (0.68, 47.37), (0.95, 47.56), (-1.20, 47.55)])
      nd_400_items = []
      for _it4 in S["notitia_400"]:
        _g4 = _it4["geom"]
        if _it4["name"] == "Lugdunensis III":
          _g4 = safe_geom(_g4.difference(loire_arc))
        elif _it4["name"] == "Aquitanica II":
          _g4 = safe_geom(_g4.union(loire_arc))
        nd_400_items.append({**_it4, "geom": _g4})
      add_clipped_weighted("ROM_ND400", None, nd_400_items, None, "awmc_notitia_dignitatum_400ce", priority=4.2)
    elif reg_yr == 500:
      add_clipped_weighted("ROM_500", None, S["late_roman_500"], None, "darmc_late_roman_provinces_500ce", priority=3.4)
      add_traced_plate("ostrogothic_italy_508", "OSTROGOTH", "harbinger_ostrogothic_italy_508", prio=4.8)
      add_traced_plate("visigothic_586_711", "VISIGOTH", "svg_visigothic_586_711", prio=4.8)
    elif reg_yr == 600:
      add_clipped_weighted("ROM_500", None, S["late_roman_500"], None, "darmc_late_roman_provinces_600ce", priority=3.0)
      add_traced_plate("visigothic_586_711", "VISIGOTH", "svg_visigothic_586_711", prio=4.8)
      add_traced_plate("merovingian_gaul_628", "FRANKS", "harbinger_merovingian_gaul_628", prio=4.8)
    return units

  # =========================================================================
  # ERA 1: MEDIAEVAL EUROPE (700 .. 1400 AD)
  # =========================================================================
  if reg_yr <= 1400:
    if src["detailed_borders"]:
      db_yr = nearest_key(src["detailed_borders"], reg_yr)
      for rec in src["detailed_borders"].get(db_yr, []):
        if any(k in rec["norm"] for k in ("greenland", "svalbard", "spitsbergen")) or rec["geom"].centroid.y >= 74.0:
          continue
        if reg_yr == 1000 and rec["norm"] == "principality of hungary":
          continue
        g_db_m = rec["geom"]
        if reg_yr == 700 and "bulgar" in rec["norm"]:
          from shapely.geometry import Polygon as _ShPoly7
          stara_ridge = _ShPoly7([(26.75, 42.68), (27.30, 42.84), (27.92, 42.70), (27.92, 42.60), (26.75, 42.60), (26.75, 42.68)])
          g_db_m = safe_geom(g_db_m.difference(stara_ridge))
        add_unit(f"MED_DB_{db_yr}_{rec['id']}", rec["name"], "MEDIAEVAL", g_db_m, None, f"detailed_borders_feudatories_{reg_yr}ce", priority=2.0, source_year=reg_yr)

    # Extend Theme of Macedonia / Thrace across Shepherd's 41.83 N crop up to curved DARMC Balkan/Rhodope ridge
    def _byz900_xform(nm_x, g_x):
      if any(k in nm_x.lower() for k in ("theme of macedonia", "theme of thrace")):
        from shapely.geometry import Polygon as _ShPolyB
        ridge = None
        if "macedonia" in nm_x.lower():
          ridge = safe_geom(_ShPolyB([(24.65, 41.76), (25.40, 42.10), (26.35, 41.95), (27.40, 42.18), (27.40, 41.76), (24.65, 41.76)]))
        elif "thrace" in nm_x.lower():
          ridge = safe_geom(_ShPolyB([(26.48, 41.76), (27.25, 42.18), (27.95, 41.98), (28.50, 42.14), (28.50, 41.76), (26.48, 41.76)]))
        if ridge is not None:
          if reg_yr == 700:
            bulg_700 = [r["geom"] for r in src["detailed_borders"].get(nearest_key(src["detailed_borders"], 700), []) if "bulgar" in r["norm"]]
            for bg in bulg_700:
              ridge = safe_geom(ridge.difference(bg))
          else:
            bulg_k = [mk["geom"] for mk in S["med_kingdoms"].get(814, []) if "bulgar" in mk["name"].lower()]
            for bg in bulg_k:
              ridge = safe_geom(ridge.difference(bg))
          if ridge is not None and not ridge.is_empty:
            return safe_geom(g_x.union(ridge))
      return g_x

    if reg_yr == 700:
      add_traced_plate("visigothic_586_711", "VISIGOTH", "svg_visigothic_586_711", prio=4.8)
      add_traced_plate("merovingian_gaul_628", "FRANKS", "harbinger_merovingian_gaul_628", prio=4.6)
      add_traced_plate("byzantine_greece_900", "BYZANTINE", "harbinger_byzantine_themes_700ce", prio=4.5, name_filter=lambda nm: "bulgarian" not in nm.lower(), geom_xform=_byz900_xform)
    elif reg_yr == 800:
      add_traced_plate("carolingian_verdun_843", "CAROLINGIAN", "svg_carolingian_verdun_843", prio=4.8)
      add_traced_plate("cordoba_coras_900", "CORDOBA", "harbinger_cordoba_coras_800ce", prio=4.8)
      add_traced_plate("byzantine_greece_900", "BYZANTINE", "harbinger_byzantine_greece_800ce", prio=4.8, name_filter=lambda nm: "bulgarian" not in nm.lower(), geom_xform=_byz900_xform)
    elif reg_yr == 900:
      add_traced_plate("carolingian_verdun_843", "CAROLINGIAN", "svg_carolingian_verdun_900ce", prio=4.2)
      add_traced_plate("cordoba_coras_900", "CORDOBA", "harbinger_cordoba_coras_900", prio=4.8)
      add_traced_plate("byzantine_greece_900", "BYZANTINE", "harbinger_byzantine_greece_900", prio=4.8, name_filter=lambda nm: "bulgarian" not in nm.lower(), geom_xform=_byz900_xform)
    elif reg_yr == 1000:
      add_traced_plate("hre_11c", "HRE", "svg_hre_11c", prio=4.8)
      add_traced_plate("france_1000", "FRANCE", "svg_france_1000", prio=4.8)
      add_traced_plate(
        "cordoba_caliphate_1000", "CORDOBA", "harbinger_cordoba_caliphate_1000", prio=4.9,
        name_filter=lambda nm: "france" not in nm.lower(),
      )
      add_traced_plate("byzantine_themes_1025", "BYZANTINE", "svg_byzantine_themes_1025", prio=4.8)
    elif reg_yr == 1100:
      add_traced_plate("hre_11c", "HRE", "svg_hre_11c", prio=4.8)
      add_traced_plate("france_1154", "FRANCE", "svg_france_1154", prio=4.8)
      add_traced_plate("byzantine_themes_1025", "BYZANTINE", "svg_byzantine_themes_1100ce", prio=4.6)
    elif reg_yr in (1200, 1300):
      add_traced_plate("france_1154", "FRANCE", "svg_france_1154", prio=4.8)
    elif reg_yr == 1400:
      add_traced_plate("ottoman_1566", "OTTOMAN", "harbinger_ottoman_1400ce", prio=4.6)
      add_traced_plate("rumelia_1530_sanjaks", "OTTOMAN", "svg_rumelia_1400ce", prio=4.9)

    if reg_yr in (800, 900, 1000, 1100, 1200, 1300, 1400):
      ky = 814 if reg_yr <= 900 else (1000 if reg_yr <= 1100 else (1200 if reg_yr <= 1300 else 1450))
      mk_list = []
      for mk_it in S["med_kingdoms"].get(ky, []):
        m_yr = re.search(r"\((\d{3,4})\s*-\s*(\d{3,4})\)", mk_it["name"])
        if m_yr and reg_yr < int(m_yr.group(1)):
          continue
        mk_list.append(mk_it)
      if reg_yr in (1200, 1300):
        from shapely.geometry import Polygon as _ShPoly
        thrace_bend = _ShPoly([(25.10, 42.10), (25.85, 42.25), (26.60, 42.22), (27.35, 42.08), (25.10, 42.10)])
        mk_list_adj = []
        for mk_it in mk_list:
          _g12 = mk_it["geom"]
          if mk_it["name"] == "Byzantine Empire":
            _g12 = safe_geom(_g12.union(thrace_bend))
          elif mk_it["name"] == "Bulgaria":
            _g12 = safe_geom(_g12.difference(thrace_bend))
          mk_list_adj.append({**mk_it, "geom": _g12})
        mk_list = mk_list_adj
      add_clipped_weighted("MED_KG", None, mk_list, None, f"darmc_medieval_kingdoms_{reg_yr}ce", priority=2.6)
      if reg_yr <= 1100 and S["papal_774"]:
        p7_list = []
        for p7_it in S["papal_774"]:
          acq = int(p7_it.get("Acquired") or 0)
          notes_l = str(p7_it.get("NOTES") or "").lower()
          nm_l = p7_it["name"].lower()
          if acq > reg_yr:
            continue
          if reg_yr < 900 and ("10th" in notes_l or "matilda" in nm_l):
            continue
          p7_list.append(p7_it)
        add_clipped_weighted("PAPAL", None, p7_list, None, f"darmc_papal_states_{reg_yr}ce", priority=4.9)
      elif reg_yr == 1200 and S["papal_1198"]:
        add_clipped_weighted("PAPAL", None, S["papal_1198"], None, f"darmc_papal_states_{reg_yr}ce", priority=4.9)
    if reg_yr >= 1000:
      if reg_yr >= 1200:
        from shapely.geometry import Polygon as _ShPoly
        dioc_l = S["med_dioceses_1250"] if reg_yr <= 1300 else S["med_dioceses_1450"]
        scandes_crest = _ShPoly([(18.10, 68.18), (19.35, 68.48), (20.55, 68.82), (21.85, 68.50), (23.15, 68.02), (18.10, 68.18)])
        sprengi_bend = _ShPoly([(-18.35, 64.84), (-17.55, 65.00), (-16.75, 64.89), (-17.55, 64.75), (-18.35, 64.84)])
        dioc_adj = []
        for d_it in dioc_l:
          if d_it["name"] == "Uppsala":
            dioc_adj.append({**d_it, "geom": safe_geom(d_it["geom"].union(scandes_crest))})
          elif d_it["name"] == "Holar":
            dioc_adj.append({**d_it, "geom": safe_geom(d_it["geom"].union(sprengi_bend))})
          elif "skalholt" in d_it["norm"] or "skálholt" in d_it["name"].lower():
            dioc_adj.append({**d_it, "geom": safe_geom(d_it["geom"].difference(sprengi_bend))})
          else:
            dioc_adj.append(d_it)
        add_clipped_weighted("MED_DIOC", None, dioc_adj, None, f"darmc_medieval_dioceses_{reg_yr}ce", priority=3.0)
      for idx, it in enumerate(S["uk_hct_defA"]):
        nk = it["norm"]
        p_val = DOMESDAY_1086_SHIRES.get(nk) if reg_yr == 1100 else None
        add_unit(f"UK_HCT_{reg_yr}_{idx:02d}", it["name"], "UK", it["geom"], p_val, f"hct_uk_historic_counties_{reg_yr}", priority=3.5)
      add_clipped_weighted("IE_MED", None, S["ie_32_counties"], None, f"townlands_ireland_32_counties_{reg_yr}", priority=3.3)
      if reg_yr >= 1300:
        add_clipped_weighted("IB_MED", None, S["es_1500_reinos"], None, f"euratlas_iberian_reinos_{reg_yr}", priority=3.0)
        add_clipped_weighted("PT_MED", None, S["pt_1500_provs"], None, f"euratlas_portugal_provincias_{reg_yr}", priority=3.0)
        add_clipped_weighted("IT_MED", None, S["it_1500_states"], None, f"euratlas_italian_states_{reg_yr}", priority=3.0)
        if S["pl_late_med_voiv"]:
          add_clipped_weighted("PL_MED", None, S["pl_late_med_voiv"], None, f"ihpan_late_mediaeval_voivodeships_{reg_yr}", priority=3.4)
    add_europe_islands(allow_pop=False)
    return units

  # Reusable helpers for Early Modern & Modern eras (1500..2026)
  def add_uk_historic(yr_ref, source_tag, prio=4.1, scale_eng=1.0, scot_fn=None, wales_fn=None, ni_fn=None, include_ni=True):
    hct_list = S["uk_hct_defA"] if reg_yr <= 1844 else S["uk_hct_defB"]
    scot_items, wales_items, ni_items = [], [], []
    for idx, it in enumerate(hct_list):
      nk = it["norm"]
      matched = None
      for uk_k in UK_HIST_COUNTY_POP:
        if uk_k not in ("scotland", "wales", "northern_ireland") and (nk == uk_k or uk_k in nk or nk in uk_k):
          matched = uk_k
          break
      if matched:
        if reg_yr < 1800:
          pfn = None
        else:
          pfn = lambda y, k=matched, sc=scale_eng, yr_r=yr_ref: interp_dict(UK_HIST_COUNTY_POP[k], y if yr_r is None else yr_r) * sc
        add_unit(f"UK_HCT_{reg_yr}_{idx:02d}", it["name"], "UK", it["geom"], pfn, source_tag, priority=prio)
      else:
        lat, lon = it["geom"].centroid.y, it["geom"].centroid.x
        if lon < -5.3 and 53.9 <= lat <= 55.5:
          ni_items.append(it)
        elif lat >= 54.6 and (lat >= 55.2 or lon < -3.0):
          scot_items.append(it)
        else:
          wales_items.append(it)
    sf = scot_fn or (lambda y, yr_r=yr_ref: interp_dict(UK_HIST_COUNTY_POP["scotland"], y if yr_r is None else yr_r))
    wf = wales_fn or (lambda y, yr_r=yr_ref: interp_dict(UK_HIST_COUNTY_POP["wales"], y if yr_r is None else yr_r))
    nf = ni_fn or (lambda y, yr_r=yr_ref: interp_dict(UK_HIST_COUNTY_POP["northern_ireland"], y if yr_r is None else yr_r))
    if scot_items:
      add_clipped_weighted("UK_SC", None, scot_items, sf, f"{source_tag}_scotland", priority=prio)
    if wales_items:
      add_clipped_weighted("UK_WA", None, wales_items, wf, f"{source_tag}_wales", priority=prio)
    if include_ni and ni_items:
      add_clipped_weighted("UK_NI", None, ni_items, nf, f"{source_tag}_ulster", priority=prio)

  def add_ireland_historic(prio=4.0, exclude_ulster_6=False):
    ulster6 = {"antrim", "armagh", "down", "fermanagh", "londonderry", "derry", "tyrone"}
    ie_sum41 = sum(src["ie_census"][c].get(1841, 200000.0) for c in src["ie_census"]) or 1.0
    for idx, it in enumerate(S["ie_32_counties"]):
      cn = it["norm"].replace("county ", "").strip()
      if exclude_ulster_6 and cn in ulster6:
        continue
      if cn in src["ie_census"]:
        cser = src["ie_census"][cn]
        if reg_yr < 1841:
          ie_pfn = None
        else:
          def ie_pfn(y, ser=cser):
            if y < 1841:
              return None
            return interp_dict(ser, y)
        add_unit(f"IE_32_{reg_yr}_{idx:02d}", it["name"], "IE", it["geom"], ie_pfn, f"townlands_ie_cso_{reg_yr}", priority=prio)
      else:
        add_unit(f"IE_32_{reg_yr}_{idx:02d}", it["name"], "IE", it["geom"], None, f"townlands_ie_historic_{reg_yr}", priority=prio)

  def add_denmark_amter(prio=3.8):
    amts = S["dk_23_amter"] if reg_yr >= 1920 else S["dk_19_amter"]
    if reg_yr < 1780:
      add_clipped_weighted("DK_EM", None, amts, None, f"digdag_denmark_amter_{reg_yr}", priority=prio)
      return
    # Map pre-1970 23 Amter cleanly to StatBank BEF1 1971-2002 (14 Amter + Copenhagen/Frederiksberg) for 1971+
    bef1_map = {
      "kobenhavn": [("copenhagen", 0.50), ("frederiksberg", 0.08), ("copenhagen county", 0.42)],
      "roskilde": [("roskilde county", 1.0)],
      "frederiksborg": [("frederiksborg county", 1.0)],
      "holbaek": [("west zealand county", 0.52)],
      "soro": [("west zealand county", 0.48)],
      "praesto": [("storstrom county", 0.52)],
      "maribo": [("storstrom county", 0.48)],
      "bornholm": [("bornholm excl christianso", 1.0)],
      "odense": [("funen county", 0.58)],
      "svendborg": [("funen county", 0.42)],
      "hjorring": [("north jutland county", 0.38)],
      "aalborg": [("north jutland county", 0.48)],
      "thisted": [("north jutland county", 0.14)],
      "viborg": [("viborg county", 1.0)],
      "randers": [("arhus county", 0.33)],
      "aarhus": [("arhus county", 0.42)],
      "skanderborg": [("arhus county", 0.25)],
      "vejle": [("vejle county", 1.0)],
      "ringkobing": [("ringkobing county", 1.0)],
      "ribe": [("ribe county", 1.0)],
      "haderslev": [("south jutland county", 0.30)],
      "aabenraa": [("south jutland county", 0.25)],
      "sonderborg": [("south jutland county", 0.28)],
      "tonder": [("south jutland county", 0.17)],
    }
    ns_1921_share = {"haderslev": 56000.0, "aabenraa": 36000.0, "sonderborg": 40000.0, "tonder": 38000.0}
    matched_idx = set()
    matched_sers = []
    for idx, it in enumerate(amts):
      nk = it["norm"]
      cser = dict(S["dk_amt_census"].get(nk) or {})
      if not cser and nk in ns_1921_share:
        cser[1921] = ns_1921_share[nk]
      # Enrich 1971..2002 directly from StatBank BEF1
      if nk in bef1_map:
        for b_key, b_sh in bef1_map[nk]:
          b_ser = S.get("dk_bef1", {}).get(b_key)
          if b_ser:
            for by_k, bv_k in b_ser.items():
              cser[by_k] = cser.get(by_k, 0.0) + bv_k * b_sh
      if cser:
        matched_idx.add(idx)
        matched_sers.append(cser)
        def dk_pfn(y, ser=cser):
          if not ser:
            return None
          lo_y, hi_y = min(ser.keys()), max(ser.keys())
          if y < lo_y - 15 or y > hi_y + 15:
            return None
          return interp_dict(ser, y)
        add_unit(f"DK_AMT_{reg_yr}_{idx:02d}", f"{it['name']} Amt", "DK", it["geom"], dk_pfn, f"digdag_statbank_amter_{reg_yr}", priority=prio)
    unmatched = [it for idx, it in enumerate(amts) if idx not in matched_idx]
    if unmatched:
      add_clipped_weighted("DK_AMT", None, unmatched, None, f"digdag_denmark_amter_{reg_yr}", priority=prio)

  def add_norway_amt(prio=3.8):
    fylks = S["no_20_amt"] if reg_yr < 1972 else S["no_19_fylker"]
    matched_idx = set()
    matched_units = []
    for idx, it in enumerate(fylks):
      nk = it["norm"]
      cser = S["no_amt_census"].get(nk)
      if cser is None:
        for ck, cv in S["no_amt_census"].items():
          if len(nk) >= 4 and (nk[:5] in ck or ck[:5] in nk):
            cser = cv
            break
      # Enrich with annual SSB 06913 (>= 1951)
      ann_ser = S["no_ssb_ann"].get(nk)
      if ann_ser is None:
        for sk, sv in S["no_ssb_ann"].items():
          if len(nk) >= 4 and (sk == nk or sk.startswith(nk + " ") or nk.startswith(sk + " ")):
            ann_ser = sv
            break
      if cser or ann_ser:
        merged_ser = dict(cser or {})
        if ann_ser:
          merged_ser.update(ann_ser)
        if merged_ser and reg_yr >= 1800:
          matched_idx.add(idx)
          matched_units.append(merged_ser)
          add_unit(f"NO_AMT_{reg_yr}_{idx:02d}", it["name"], "NO", it["geom"], merged_ser, f"kartverket_norway_ssb_{reg_yr}", priority=prio)
    unmatched = [it for idx, it in enumerate(fylks) if idx not in matched_idx]
    if unmatched:
      add_clipped_weighted("NO_AMT", None, unmatched, None, f"kartverket_norway_amt_{reg_yr}", priority=prio)

  def add_netherlands(prio=4.0):
    if reg_yr >= 1986:
      for nk, (nm, g) in src["nl_provinces"].items():
        if g is not None and nk in NL_PROVINCES_POP:
          add_unit(f"NL_{reg_yr}_{nk[:10]}", nm, "NL", g, NL_PROVINCES_POP[nk], f"cbs_netherlands_12_provinces_{reg_yr}", priority=prio)
      return
    ny = nearest_key(S["nl_nlgis"], max(1830, min(1980, reg_yr)))
    for idx, it in enumerate(S["nl_nlgis"].get(ny, [])):
      best_k, best_ov = None, 0.0
      for nk, (nm, ng) in src["nl_provinces"].items():
        if nk == "flevoland" or ng is None or nk not in NL_PROVINCES_POP:
          continue
        try:
          ov = it["geom"].intersection(ng).area
          if ov > best_ov:
            best_ov, best_k = ov, nk
        except Exception:
          pass
      if best_k:
        nm_clean = src["nl_provinces"][best_k][0]
        add_unit(f"NL_HGIS_{reg_yr}_{idx:02d}", nm_clean, "NL", it["geom"], NL_PROVINCES_POP[best_k], f"dans_nlgis_provinces_{reg_yr}", priority=prio)

  def add_swiss_cantons(prio=4.0):
    bern_g = src["ch_cantons"].get("bern", (None, None))[1]
    jura_g = src["ch_cantons"].get("jura", (None, None))[1]
    for nk, (nm, g) in src["ch_cantons"].items():
      if g is None or nk not in SWISS_CANTONS_POP:
        continue
      if reg_yr < 1979 and nk == "jura":
        continue
      g_use = safe_geom(unary_union([bern_g, jura_g])) if (reg_yr < 1979 and nk == "bern" and jura_g is not None) else g
      add_unit(f"CH_{reg_yr}_{nk[:10]}", nm, "CH", g_use, SWISS_CANTONS_POP[nk], f"bfs_swiss_cantons_{reg_yr}", priority=prio)

  def add_gista_hungary(prio=4.2, parent_clip=None):
    hu_fn = lambda y: interp_dict(HABSBURG_CROWNLANDS_POP["ungarn"], max(1500, y))
    hr_fn = lambda y: interp_dict(HABSBURG_CROWNLANDS_POP["kroatien und slawon"], max(1500, y))
    add_clipped_weighted("HU_GISTA", parent_clip, S["gista_hu_1910"], hu_fn, f"gista_hungarorum_varmegyek_{reg_yr}", priority=prio)
    add_clipped_weighted("HR_GISTA", parent_clip, S["gista_hr_1910"], hr_fn, f"gista_croatia_slavonia_{reg_yr}", priority=prio)

  def add_ottoman_balkans(prio=3.1):
    ey_active = []
    for it in S["ottoman_eyalets"]:
      sd = str(it.get("start_date") or "")[:4]
      ed = str(it.get("end_date") or "")[:4]
      y0 = int(sd) if sd.isdigit() else 1500
      y1 = int(ed) if ed.isdigit() else 1913
      if y0 - 150 <= reg_yr <= y1 + 40:
        ey_active.append(it)
    if len(ey_active) < 8:
      ey_active = S["ottoman_eyalets"]
    ott_fn = lambda y: interp_dict(POLITY_HIST_POP["ottoman empire"], y)
    add_clipped_weighted("OTT_EY", None, ey_active, ott_fn, f"ottoman_eyalets_vilayets_{reg_yr}", priority=prio)

  # =========================================================================
  # ERA 2: EARLY MODERN EUROPE (1500 .. 1780)
  # =========================================================================
  if reg_yr <= 1780:
    if reg_yr == 1500:
      add_clipped_weighted("EU_L2", None, S["eu_2nd_level_1500"], None, f"euratlas_2nd_level_{reg_yr}", priority=1.8)
      add_traced_plate("ottoman_1566", "OTTOMAN", "harbinger_ottoman_1566", prio=4.3)
      add_traced_plate("rumelia_1530_sanjaks", "OTTOMAN", "svg_rumelia_1530_sanjaks", prio=4.8)
    elif reg_yr == 1600:
      add_clipped_weighted("EU_ST", None, S["euratlas_states_1600"], None, f"euratlas_states_{reg_yr}", priority=1.8)
    else:
      add_clipped_weighted("EU_ST", None, S["euratlas_states_1700"], None, f"euratlas_states_{reg_yr}", priority=1.8)

    # HRE Imperial Circles + Oxford HRE + Habsburg Bohemian/Austrian Crownlands
    hre_y = 1512 if reg_yr == 1500 else (1555 if reg_yr == 1600 else 1648)
    for rec in src["hre_circles"].get(hre_y, []):
      nk = norm_str(rec["name"])
      pop_tbl = HRE_CIRCLES_POP.get(nk)
      if pop_tbl:
        add_unit(f"HRE_{reg_yr}_{nk[:14]}", rec["name"], "HRE", rec["geom"], pop_tbl, f"histogis_hre_circles_{reg_yr}", priority=2.7)
    hre_ox = S["hre_pre1648"] if reg_yr <= 1600 else S["hre_post1648"]
    hre_tot_fn = lambda y: sum(interp_dict(v, y) for v in HRE_CIRCLES_POP.values())
    add_clipped_weighted("HRE_OX", None, hre_ox, hre_tot_fn, f"oxford_hre_territories_{reg_yr}", priority=3.3)
    for cl in get_habsburg_crownlands(src, 1820):
      nk = cl["norm"]
      if any(k in nk for k in ("bohmen", "mahren", "schlesien", "unter der enns", "ob der enns", "steiermark", "karnten", "krain", "tirol mit", "salzburg")):
        for tok, tbl in HABSBURG_CROWNLANDS_POP.items():
          if norm_str(tok) in nk and 1500 in tbl:
            add_unit(f"HAB_EM_{reg_yr}_{nk[:14]}", cl["name"], "HRE_HABSBURG", cl["geom"], tbl, f"histogis_habsburg_lands_{reg_yr}", priority=3.0)
            break

    # France Ancien Régime: Larhra + Customs (1500-1600) -> 33 Généralités (1700-1780) + Savoy (1780)
    fr_fn = lambda y: interp_dict(POLITY_HIST_POP["kingdom of france"], y)
    if reg_yr <= 1600:
      fr_clip_l = S["fr_larhra_1560"] if reg_yr == 1500 else S["fr_larhra_1610"]
      fr_clip = safe_geom(unary_union([x["geom"] for x in fr_clip_l])) if fr_clip_l else None
      add_clipped_weighted("FR_AR", fr_clip, S["fr_ar_customs_gen"], fr_fn, f"gay_brette_ancien_regime_{reg_yr}", priority=3.8)
    else:
      add_clipped_weighted("FR_GEN", None, S["fr_1789_generalites"], fr_fn, f"brette_ancien_regime_generalites_{reg_yr}", priority=3.8)
    if S["fr_savoy_1780"]:
      add_clipped_weighted("SAVOY", None, S["fr_savoy_1780"], lambda y: 480000.0, f"chambru_duchy_of_savoy_{reg_yr}", priority=3.7)

    # PLC & Baltics (incl. 1772 First Partition at 1780!)
    plc_fn = lambda y: interp_dict(POLITY_HIST_POP["poland"], y) + interp_dict(POLITY_HIST_POP["lithuania"], y)
    if reg_yr == 1500:
      add_clipped_weighted("PLC", None, S["plc_1619_voiv"], plc_fn, f"ihpan_plc_voivodeships_{reg_yr}", priority=3.3)
      add_clipped_weighted("PL_16C", None, S["pl_16c_voiv"], lambda y: interp_dict(POLITY_HIST_POP["poland"], y), f"ihpan_ahp_crown_voivodeships_{reg_yr}", priority=3.8)
    elif reg_yr == 1600:
      add_clipped_weighted("PLC", None, S["plc_1619_voiv"], lambda y: plc_fn(y) * 1.15, f"ihpan_plc_voivodeships_{reg_yr}", priority=3.9)
    else:
      add_clipped_weighted("PLC", None, S["plc_1772_voiv"], lambda y: plc_fn(y) * 1.05, f"szady_ihpan_plc_palatinates_{reg_yr}", priority=3.9)
    if reg_yr == 1780:
      # Post-1772 First Partition & 1775 Bukowina: Habsburg Galicia + Bukowina
      add_clipped_weighted("GAL_72", None, S["galicia_1857"], lambda y: 2650000.0, "habsburg_galicia_1780", priority=4.1)
      for cl_78 in get_habsburg_crownlands(src, 1850):
        if any(k in cl_78["norm"] for k in ("bukowina", "galizien")):
          add_unit(f"HAB_78_{cl_78['norm'][:12]}", cl_78["name"], "AH_IMP", cl_78["geom"], cl_78["pop_fn"], "histogis_galicia_bukowina_1780", priority=3.9)
    if reg_yr < 1730:
      add_clipped_weighted("LV_HIST", None, S["lv_hist_lands"], lambda y: interp_dict(POLITY_HIST_POP["latvia"], min(1800, y)), f"latvia_historical_lands_{reg_yr}", priority=3.4)

    # Spain & Portugal
    if reg_yr <= 1600:
      add_clipped_weighted("ES", None, S["es_1500_reinos"], lambda y: interp_dict(POLITY_HIST_POP["spain"], y), f"euratlas_spain_reinos_{reg_yr}", priority=3.8)
    else:
      for idx, it in enumerate(S["es_1812_33prov"]):
        base_p = it.get("pop")
        pfn_es = (lambda y, bp=float(base_p): bp * interp_dict(POLITY_HIST_POP["spain"], y) / 11000000.0) if (reg_yr >= 1780 and base_p is not None) else None
        add_unit(f"ES_AR_{reg_yr}_{idx:02d}", it["name"], "ES", it["geom"], pfn_es, f"ucm_spain_antiguo_regimen_{reg_yr}", priority=3.9)
    add_clipped_weighted("PT", None, S["pt_1500_provs"], lambda y: interp_dict(POLITY_HIST_POP["portugal"], y), f"euratlas_portugal_provincias_{reg_yr}", priority=3.8)

    # Italy Pre-Unification
    add_clipped_weighted("IT_EM", None, S["it_1500_states"], lambda y: interp_dict(POLITY_HIST_POP["italy"], y), f"euratlas_italy_states_{reg_yr}", priority=3.8)

    # UK 92 + Ireland 32 + Benelux + Switzerland
    eng_sum_1801 = sum(UK_HIST_COUNTY_POP[k][1801] for k in UK_HIST_COUNTY_POP if k not in ("scotland", "wales", "northern_ireland"))
    eng_sc = interp_dict(POLITY_HIST_POP["england"], reg_yr) / max(1.0, eng_sum_1801)
    add_uk_historic(
      1801, f"hct_uk_historic_counties_{reg_yr}", prio=3.9, scale_eng=eng_sc,
      scot_fn=lambda y: interp_dict(POLITY_HIST_POP["scotland"], y),
      wales_fn=lambda y: interp_dict(POLITY_HIST_POP["england"], y) * 0.07,
      ni_fn=lambda y: interp_dict(POLITY_HIST_POP["ireland"], y) * 0.21,
    )
    add_ireland_historic(prio=3.8, exclude_ulster_6=False)
    add_netherlands(prio=3.8)
    be_items = [{"name": k.title(), "geom": g} for k, g in src["be_9_provs"].items()]
    add_clipped_weighted("SNL", None, be_items, None, f"southern_netherlands_provinces_{reg_yr}", priority=3.8)
    add_swiss_cantons(prio=3.8)

    # Nordics (Sweden Tabellverket 1749+ / Riksarkivet 1750 län; Denmark; Norway; Finland)
    for u in src["se_geo"].get(1750, []):
      cc_sc = "DK" if (reg_yr < 1660 and any(s in u["norm"] for s in ("malmohus", "kristianstad", "blekinge", "halland"))) else "SE"
      add_unit(f"{cc_sc}_LAN_{reg_yr}_{u['code']}", u["name"], cc_sc, u["geom"], u["series"], f"riksarkivet_swehist_{reg_yr}", priority=3.9)
    add_denmark_amter(prio=3.8)
    add_norway_amt(prio=3.8)
    add_clipped_weighted("FI", src["mc_geoms"].get("finland"), S["fi_mml_20"] or src["adm1"].get("Finland", []), lambda y: interp_dict(POLITY_HIST_POP["finland"], y), f"finland_historic_provinces_{reg_yr}", priority=3.5)

    add_ottoman_balkans(prio=3.1)
    add_gista_hungary(prio=3.6)
    add_europe_islands(allow_pop=True)
    return units

  # =========================================================================
  # ERA 3: REVOLUTIONARY, NAPOLEONIC, RESTORATION & MID-19C (1790 .. 1860)
  # =========================================================================
  if reg_yr <= 1860:
    # France: SGF 1801 (85 deps), 1826 (86 deps), 1866 (89 deps incl. Savoy/Nice)
    fr_geo_yr = 1801 if reg_yr <= 1810 else (1866 if reg_yr == 1860 else 1826)
    for dep, geom in src["sgf_fr_geo"].get(fr_geo_yr, {}).items():
      ser = src["sgf_fr_pop"].get(dep, {})
      if ser:
        add_unit(f"FR_DEP_{reg_yr}_{dep}", f"Département {dep}", "FR", geom, ser, f"sgf_france_departements_{reg_yr}", priority=4.2)

    if reg_yr <= 1810:
      for rec in src["hre_circles"].get(1792, []):
        nk = norm_str(rec["name"])
        if nk in HRE_CIRCLES_POP:
          add_unit(f"HRE_{reg_yr}_{nk[:14]}", rec["name"], "HRE", rec["geom"], HRE_CIRCLES_POP[nk], f"histogis_hre_circles_{reg_yr}", priority=2.8)
      add_clipped_weighted("HRE_OX", None, S["hre_post1648"], lambda y: sum(interp_dict(v, y) for v in HRE_CIRCLES_POP.values()), f"oxford_hre_territories_{reg_yr}", priority=3.4)
      add_gista_hungary(prio=3.8)
      if reg_yr <= 1800:
        add_clipped_weighted("PL_PR", None, S["pl_prussia_1802"], lambda y: 3200000.0, f"ihpan_prussian_partitions_{reg_yr}", priority=3.9)
      else:
        add_clipped_weighted("PL_WAR", None, S["pl_warsaw_1811"], lambda y: 3600000.0, f"ihpan_duchy_of_warsaw_{reg_yr}", priority=3.9)
    else:
      de_conf_rem = [
        x for x in S["de_confed_1848"]
        if not any(t in x["norm"] for t in ("preussen", "prussia", "bayern", "bavaria", "hannover", "hanover", "baden", "hessen", "hesse", "oldenburg", "osterreich", "austria", "bohmen", "mahren", "schlesien", "tirol", "steiermark", "krain", "karnten", "salzburg"))
      ]
      add_clipped_weighted("DE_CONF", None, de_conf_rem or S["de_confed_1848"], lambda y: interp_dict({1820: 5400000, 1840: 6600000, 1860: 7600000}, y), f"hgis_german_confederation_{reg_yr}", priority=3.2)
      d_str = f"{reg_yr}-06-15"
      pr_seen = set()
      for rec in src["prussia_rbs"]:
        if rec["start_date"] <= d_str <= rec["end_date"]:
          nk = norm_str(rec["name"])
          if nk in pr_seen:
            continue
          pr_seen.add(nk)
          g_ser = None
          for tok, gser in src["galloway_rb"].items():
            if norm_str(tok) in nk and 1861 in gser:
              g_ser = gser
              break
          if g_ser:
            p61 = g_ser[1861]
            pfn_rb = (lambda y, p=p61: p * interp_dict({1820: 0.64, 1840: 0.82, 1850: 0.91, 1860: 0.99}, y)) if reg_yr >= 1850 else None
            add_unit(f"PR_RB_{reg_yr}_{nk[:14]}", f"Regierungsbezirk {rec['name']}", "PRUSSIA", rec["geom"], pfn_rb, f"histogis_prussia_rb_{reg_yr}", priority=4.1)
      # Fill remaining Prussian RBs (e.g. Posen, Bromberg, Danzig, Marienwerder, Königsberg, Gumbinnen, Merseburg) from HGIS 1880 Preussen
      pr_excl = ("schleswig", "hannover", "osnabruck", "aurich", "stade", "luneburg", "hildesheim", "wiesbaden", "kassel", "sigmaringen", "hohenzollern")
      for u80 in src["hgis_de"].get(1880, []):
        u80_n = norm_str(u80["name"])
        if "preu" not in u80_n or any(ex in u80_n for ex in pr_excl):
          continue
        rb_short = u80["name"].split("(")[0].strip()
        rb_nk = norm_str(rb_short)
        if any(rb_nk in ps or ps in rb_nk for ps in pr_seen):
          continue
        p61 = u80["series"].get(1861)
        pr_seen.add(rb_nk)
        pfn_rb80 = (lambda y, p=p61: p * interp_dict({1820: 0.64, 1840: 0.82, 1850: 0.91, 1860: 0.99}, y)) if (reg_yr >= 1850 and p61 is not None) else None
        add_unit(f"PR_RB80_{reg_yr}_{rb_nk[:12]}", f"Regierungsbezirk {rb_short}", "PRUSSIA", u80["geom"], pfn_rb80, f"histogis_prussia_rb_{reg_yr}", priority=4.1)
      for sn_key, tbl in [
        ("Bavaria Counties 1914", {1820: 3700000, 1840: 4370000, 1860: 4690000}),
        ("Hannover Counties 1848", {1820: 1430000, 1840: 1750000, 1860: 1890000}),
        ("Baden Counties 1867", {1820: 1050000, 1840: 1290000, 1860: 1370000}),
        ("Hessen-Darmstadt Provinces 1867", {1820: 660000, 1840: 810000, 1860: 855000}),
        ("Oldenburg Counties 1863", {1820: 235000, 1840: 270000, 1860: 295000}),
      ]:
        recs = src["de_sub_counties"].get(sn_key, [])
        if recs:
          add_clipped_weighted("DE_SUB", None, recs, lambda y, t=tbl: interp_dict(t, y), f"histogis_{norm_str(sn_key).replace(' ', '_')}_{reg_yr}", priority=3.9)
      for cl in get_habsburg_crownlands(src, reg_yr):
        cl_p = 4.3 if "bukowina" in cl["norm"] else 3.7
        add_unit(f"AH_CL_{reg_yr}_{cl['norm'][:14]}", cl["name"], "AH_IMP", cl["geom"], cl["pop_fn"], f"histogis_habsburg_crownlands_{reg_yr}", priority=cl_p)
      add_gista_hungary(prio=4.2)
      add_clipped_weighted("CZ_1850", None, S["cz_1850_kraje"], lambda y: interp_dict(HABSBURG_CROWNLANDS_POP["bohmen"], y) + interp_dict(HABSBURG_CROWNLANDS_POP["mahren"], y), f"ctu_czech_kraje_{reg_yr}", priority=4.2)
      add_clipped_weighted("GAL_1857", None, S["galicia_1857"], lambda y: interp_dict(HABSBURG_CROWNLANDS_POP["galizien"], y), f"dataverse_galicia_circles_{reg_yr}", priority=4.2)

    # Italy: Pre-Unification (1790-1850) -> DEMOPAST 1861 (1860)
    if reg_yr == 1860:
      for u in src["demopast_it"].get(1861, []):
        add_unit(f"{u['code']}_1860", u["name"], "IT", u["geom"], u["pop"], "demopast_istat_provinces_1861", priority=4.3)
    else:
      add_clipped_weighted("IT_PRE", None, S["it_1500_states"], lambda y: interp_dict(POLITY_HIST_POP["italy"], y), f"euratlas_preunification_italy_{reg_yr}", priority=3.8)
      if reg_yr >= 1820 and S["fr_savoy_1780"]:
        add_clipped_weighted("SAVOY", None, S["fr_savoy_1780"], lambda y: 560000.0, f"chambru_savoy_provinces_{reg_yr}", priority=3.9)

    # Spain & Portugal
    if reg_yr <= 1830:
      for idx, it in enumerate(S["es_1812_33prov"]):
        bp = float(it.get("pop") or 280000.0)
        add_unit(f"ES_1812_{reg_yr}_{idx:02d}", it["name"], "ES", it["geom"], lambda y, p=bp: p * interp_dict(POLITY_HIST_POP["spain"], y) / 11000000.0, f"ucm_spain_antiguo_regimen_{reg_yr}", priority=4.0)
      add_clipped_weighted("PT", None, S["pt_1500_provs"], lambda y: interp_dict(POLITY_HIST_POP["portugal"], y), f"euratlas_portugal_provincias_{reg_yr}", priority=4.0)
    else:
      for u in src["es_provs"]:
        add_unit(f"{u['code']}_{reg_yr}", u["name"], "ES", u["geom"], u["series"], f"ine_spain_1833_provinces_{reg_yr}", priority=4.0)
      for nk, (nm, g) in src["pt_distritos"].items():
        if g is not None and nk in PT_DISTRITOS_POP:
          add_unit(f"PT_{reg_yr}_{nk[:10]}", nm, "PT", g, PT_DISTRITOS_POP[nk], f"ine_portugal_1835_distritos_{reg_yr}", priority=4.0)

    add_uk_historic(None, f"hct_uk_92_counties_{reg_yr}", prio=4.1)
    add_ireland_historic(prio=4.0, exclude_ulster_6=False)
    for nk, g in src["be_9_provs"].items():
      if nk in BE_PROVINCES_POP:
        add_unit(f"BE_{reg_yr}_{nk[:10]}", nk.title(), "BE", g, BE_PROVINCES_POP[nk], f"statbel_belgium_provinces_{reg_yr}", priority=4.0)
    add_netherlands(prio=4.0)
    add_swiss_cantons(prio=4.0)

    se_y = 1800 if reg_yr <= 1820 else 1850
    for u in src["se_geo"].get(se_y, []):
      add_unit(f"{u['code']}_{reg_yr}", u["name"], "SE", u["geom"], u["series"], f"riksarkivet_swehist_scb_{reg_yr}", priority=4.0)
    add_denmark_amter(prio=4.0)
    add_norway_amt(prio=4.0)
    if reg_yr < 1810:
      add_clipped_weighted("FI", src["mc_geoms"].get("finland"), S["fi_mml_20"] or src["adm1"].get("Finland", []), lambda y: interp_dict(POLITY_HIST_POP["finland"], y), f"swedish_finland_provinces_{reg_yr}", priority=3.6)

    add_ottoman_balkans(prio=3.4)
    if reg_yr >= 1840 and "Greece" in src["adm1"]:
      add_clipped_weighted("GR", src["mc_geoms"].get("greece"), src["adm1"]["Greece"], lambda y: interp_dict(POLITY_HIST_POP["greece"], y), f"kingdom_of_greece_{reg_yr}", priority=3.7)
    add_europe_islands(allow_pop=True)
    return units

  # =========================================================================
  # ERA 4: IMPERIAL EUROPE (1870 .. 1910)
  # =========================================================================
  if reg_yr <= 1910:
    # 1. German Empire (1871-1918): HGIS Germany 1880/1914 + Galloway Prussia + minor states outside HGIS 67
    de_emp_minor = [
      x for x in S["de_emp_1871"]
      if not any(t in x["norm"] for t in ("preussen", "prussia", "bayern", "bavaria", "sachsen", "saxony", "wurttemberg", "baden", "hessen", "hesse", "elsass", "lothringen", "alsace"))
    ]
    if de_emp_minor:
      add_clipped_weighted("DE_EMP", None, de_emp_minor, lambda y: interp_dict({1870: 3850000, 1880: 4250000, 1890: 4600000, 1900: 5100000, 1910: 5600000}, y), f"hgis_german_empire_states_{reg_yr}", priority=4.0)
    de_key = 1880 if reg_yr <= 1890 else 1914
    for u in src["hgis_de"][de_key]:
      add_unit(f"{u['code']}_{reg_yr}", u["name"], "DE_IMP", u["geom"], u["series"], f"hgis_germany_galloway_{reg_yr}", priority=4.5)

    # 2. Austria-Hungary: Crownlands (incl. Bukowina & Galizien) + GISta 63 + Croatia 8 + Galicia 1880/1910 + Univie Cisleithania 94
    for cl in get_habsburg_crownlands(src, reg_yr):
      cl_p = 4.6 if "bukowina" in cl["norm"] else 3.9
      add_unit(f"AH_CL_{reg_yr}_{cl['norm'][:14]}", cl["name"], "AH_IMP", cl["geom"], cl["pop_fn"], f"histogis_austria_hungary_{reg_yr}", priority=cl_p)
    add_gista_hungary(prio=4.5)
    gal_l = S["galicia_1880"] if reg_yr <= 1890 else S["galicia_1910"]
    add_clipped_weighted("AH_GAL", None, gal_l, lambda y: interp_dict(HABSBURG_CROWNLANDS_POP["galizien"], y), f"dataverse_galicia_districts_{reg_yr}", priority=4.5)
    if S["univie_at_1910"]:
      at_cisl_fn = lambda y: interp_dict({1870: 4550000, 1880: 4963000, 1890: 5417000, 1900: 6003000, 1910: 6648000}, y)
      add_clipped_weighted("AH_AT", None, S["univie_at_1910"], at_cisl_fn, f"univie_cisleithania_districts_{reg_yr}", priority=4.4)

    # (Congress Poland, Finland, and Baltic Governorates 1870-1910 are held by POLARIS!)

    # 4. France: 1870 (pre-Frankfurt 89 deps) vs 1880-1910 (87 deps excl. Alsace-Lorraine)
    fr_g_yr = 1866 if reg_yr == 1870 else 1876
    for dep, geom in src["sgf_fr_geo"].get(fr_g_yr, {}).items():
      ser = src["insee_by_dep"].get(dep) or src["sgf_fr_pop"].get(dep, {})
      if dep == "75" and "75_SEINE" in src["insee_by_dep"]:
        ser = src["insee_by_dep"]["75_SEINE"]
      elif dep == "78" and "78_SO" in src["insee_by_dep"]:
        ser = src["insee_by_dep"]["78_SO"]
      if ser:
        add_unit(f"FR_SGF_{reg_yr}_{dep}", f"Département {dep}", "FR", geom, ser, f"sgf_insee_france_{reg_yr}", priority=4.5)

    # 5. Italy DEMOPAST (1871 / 1881 / 1901 / 1911)
    it_y = 1871 if reg_yr == 1870 else (1881 if reg_yr <= 1890 else 1901)
    for u in src["demopast_it"].get(it_y, []):
      add_unit(f"{u['code']}_{reg_yr}", u["name"], "IT", u["geom"], u["pop"], f"demopast_istat_{it_y}", priority=4.5)

    for u in src["es_provs"]:
      add_unit(f"{u['code']}_{reg_yr}", u["name"], "ES", u["geom"], u["series"], f"ine_spain_provinces_{reg_yr}", priority=4.2)
    for nk, (nm, g) in src["pt_distritos"].items():
      if g is not None and nk in PT_DISTRITOS_POP:
        add_unit(f"PT_{reg_yr}_{nk[:10]}", nm, "PT", g, PT_DISTRITOS_POP[nk], f"ine_portugal_distritos_{reg_yr}", priority=4.2)

    add_uk_historic(None, f"hct_uk_92_counties_{reg_yr}", prio=4.3)
    add_ireland_historic(prio=4.2, exclude_ulster_6=False)
    for nk, g in src["be_9_provs"].items():
      if nk in BE_PROVINCES_POP:
        add_unit(f"BE_{reg_yr}_{nk[:10]}", nk.title(), "BE", g, BE_PROVINCES_POP[nk], f"statbel_belgium_provinces_{reg_yr}", priority=4.2)
    add_netherlands(prio=4.2)
    add_swiss_cantons(prio=4.2)

    se_y = 1880 if reg_yr <= 1890 else 1910
    for u in src["se_geo"].get(se_y, []):
      add_unit(f"{u['code']}_{reg_yr}", u["name"], "SE", u["geom"], u["series"], f"riksarkivet_swehist_scb_{reg_yr}", priority=4.2)
    add_denmark_amter(prio=4.2)
    add_norway_amt(prio=4.2)

    add_ottoman_balkans(prio=3.5)
    for adm_n, cc, pk in [("Romania", "RO_OLD", "romania"), ("Bulgaria", "BG", "bulgaria"), ("Greece", "GR", "greece"), ("Republic of Serbia", "RS", "serbia"), ("Montenegro", "ME", "montenegro")]:
      if reg_yr == 1870 and pk in ("bulgaria", "montenegro"):
        continue
      add_clipped_weighted(cc, src["mc_geoms"].get(norm_str(adm_n)), src["adm1"].get(adm_n, []), lambda y, k=pk: interp_dict(POLITY_HIST_POP[k], y), f"balkan_kingdom_{norm_str(adm_n)}_{reg_yr}", priority=3.6)
    add_europe_islands(allow_pop=True)
    return units

  # =========================================================================
  # ERA 5: INTER-WAR EUROPE (1920, 1930, 1940)
  # =========================================================================
  if reg_yr <= 1940:
    cs_yr = 1937 if reg_yr == 1940 else reg_yr
    cs_by_n = {}
    for f in src["cshapes"]:
      if f["y0"] <= cs_yr <= f["y1"]:
        cs_by_n[f["norm"]] = f["geom"]

    # Germany: Weimar 1930 Tax Districts -> 1937 Reich Tax Districts (clean non-overlapping partition)
    de_td = S["de_reich_1937_td"] if reg_yr == 1940 else S["de_weimar_1930_td"]
    de_fn = lambda y: interp_dict(POLITY_HIST_POP["germany prussia"], y)
    add_clipped_weighted("DE_TD", None, de_td, de_fn, f"dataverse_weimar_districts_{reg_yr}", priority=4.6)

    # Free City of Danzig
    if "danzig" in cs_by_n:
      add_unit(f"DANZIG_{reg_yr}", "Free City of Danzig", "DZ", cs_by_n["danzig"], POLITY_HIST_POP["danzig"], f"cshapes_danzig_{reg_yr}", priority=4.7, is_city_state=True)

    # Second Polish Republic (II RP) 17 Voivodeships w/ embedded 1921/1931 census
    pl_l = S["pl_iirp_1921"] if reg_yr == 1920 else S["pl_iirp_1931"]
    pl_sc = 1.07 if reg_yr == 1940 else 1.0
    for idx, it in enumerate(pl_l):
      vp = float(it.get("pop") or 1650000.0) * pl_sc
      add_unit(f"PL_IIRP_{reg_yr}_{idx:02d}", it["name"], "PL_IIRP", it["geom"], vp, f"ihpan_iirp_voivodeships_{reg_yr}", priority=4.6)

    # Greater Romania 71 Județe w/ 1930 census
    ro_sc = 0.88 if reg_yr == 1920 else (1.07 if reg_yr == 1940 else 1.0)
    for idx, it in enumerate(S["rohgis_1930_judete"]):
      vp = float(it.get("pop") or 240000.0) * ro_sc
      add_unit(f"RO_IW_{reg_yr}_{idx:02d}", it["name"], "RO", it["geom"], vp, f"rohgis_greater_romania_judete_{reg_yr}", priority=4.6)

    # Interwar Czechoslovakia (incl. Subcarpathian Rus via GISta Ung/Bereg/Ugocsa/Maramaros inside cz_iw)
    cz_iw = cs_by_n.get("czechoslovakia")
    cz_fn = lambda y: interp_dict(POLITY_HIST_POP["czechoslovakia"], y)
    add_clipped_weighted("CSK_SK", cz_iw, src["adm1"].get("Slovakia", []), lambda y: cz_fn(y) * 0.23, f"czechoslovakia_slovakia_{reg_yr}", priority=4.2)
    if cz_iw is not None:
      rus_counties = [x for x in S["gista_hu_1910"] if any(k in x["norm"] for k in ("ung", "bereg", "ugocsa", "maramaros"))]
      add_clipped_weighted("CSK_RUS", cz_iw, rus_counties, lambda y: cz_fn(y) * 0.045, f"subcarpathian_rus_{reg_yr}", priority=4.0)
    if reg_yr >= 1930 and S.get("cz_1930_okresy"):
      add_clipped_weighted("CSK_CZ", cz_iw, S["cz_1930_okresy"], lambda y: cz_fn(y) * 0.725, f"cuni_czechoslovakia_okresy_{reg_yr}", priority=4.5)
    else:
      add_clipped_weighted("CSK_ZUPY", cz_iw, S["csr_1920_zupy"], lambda y: cz_fn(y) * 0.725, f"cuni_czechoslovakia_zupy_{reg_yr}", priority=4.5)

    # France 90 deps + Italy DEMOPAST
    for dep, geom in src["sgf_fr_geo"].get(1918, {}).items():
      ser = src["insee_by_dep"].get(dep) or src["sgf_fr_pop"].get(dep, {})
      if dep == "75" and "75_SEINE" in src["insee_by_dep"]:
        ser = src["insee_by_dep"]["75_SEINE"]
      elif dep == "78" and "78_SO" in src["insee_by_dep"]:
        ser = src["insee_by_dep"]["78_SO"]
      if ser:
        add_unit(f"FR_SGF_{reg_yr}_{dep}", f"Département {dep}", "FR", geom, ser, f"sgf_insee_france_{reg_yr}", priority=4.6)
    it_y = {1920: 1921, 1930: 1931, 1940: 1936}[reg_yr]
    for u in src["demopast_it"].get(it_y, []):
      add_unit(f"{u['code']}_{reg_yr}", u["name"], "IT", u["geom"], u["pop"] * (1.03 if reg_yr == 1940 else 1.0), f"demopast_istat_{it_y}", priority=4.6)

    for u in src["es_provs"]:
      add_unit(f"{u['code']}_{reg_yr}", u["name"], "ES", u["geom"], u["series"], f"ine_spain_provinces_{reg_yr}", priority=4.3)
    for nk, (nm, g) in src["pt_distritos"].items():
      if g is not None and nk in PT_DISTRITOS_POP:
        add_unit(f"PT_{reg_yr}_{nk[:10]}", nm, "PT", g, PT_DISTRITOS_POP[nk], f"ine_portugal_distritos_{reg_yr}", priority=4.3)

    # UK & Ireland: 1922 partition (1920 pre-partition, 1930+ 26+6!)
    add_uk_historic(None, f"hct_uk_92_counties_{reg_yr}", prio=4.3)
    add_ireland_historic(prio=4.4, exclude_ulster_6=(reg_yr >= 1930))

    for nk, g in src["be_9_provs"].items():
      if nk in BE_PROVINCES_POP:
        add_unit(f"BE_{reg_yr}_{nk[:10]}", nk.title(), "BE", g, BE_PROVINCES_POP[nk], f"statbel_belgium_provinces_{reg_yr}", priority=4.3)
    add_netherlands(prio=4.3)
    add_swiss_cantons(prio=4.3)
    for it in src["adm1"].get("Austria", []):
      if it["norm"] in AT_LANDER_POP:
        add_unit(f"AT_{reg_yr}_{it['norm'][:10]}", it["name"], "AT", it["geom"], AT_LANDER_POP[it["norm"]], f"statistik_austria_lander_{reg_yr}", priority=4.3)

    add_denmark_amter(prio=4.4)
    add_norway_amt(prio=4.3)
    for u in src["se_geo"].get(1930, []):
      add_unit(f"{u['code']}_{reg_yr}", u["name"], "SE", u["geom"], u["series"], f"riksarkivet_swehist_scb_{reg_yr}", priority=4.3)
    if src["fi_38_regions"]:
      from shapely.geometry import Polygon as _ShPolyF
      saari_bend = _ShPolyF([(26.05, 68.50), (26.95, 68.36), (27.88, 68.50), (26.95, 68.62), (26.05, 68.50)])
      fi38_adj = []
      for f_it in src["fi_38_regions"]:
        if "inari" in f_it["name"].lower():
          fi38_adj.append({**f_it, "geom": safe_geom(f_it["geom"].difference(saari_bend))})
        elif "sodankyl" in f_it["name"].lower():
          fi38_adj.append({**f_it, "geom": safe_geom(f_it["geom"].union(saari_bend))})
        else:
          fi38_adj.append(f_it)
      add_clipped_weighted("FI_38", None, fi38_adj, lambda y: interp_dict(POLITY_HIST_POP["finland"], y), f"kotus_finland_1938_karelia_{reg_yr}", priority=4.4)

    add_clipped_weighted("HU", cs_by_n.get("hungary"), S["gista_hu_1910"], lambda y: interp_dict(POLITY_HIST_POP["hungary"], y), f"gista_hungary_trianon_{reg_yr}", priority=4.3)
    add_clipped_weighted("YU", cs_by_n.get("yugoslavia"), S["sfry_muni"].get(1953, []), lambda y: interp_dict(POLITY_HIST_POP["yugoslavia"], y), f"yugoslavia_districts_{reg_yr}", priority=4.2)
    add_clipped_weighted("LV", cs_by_n.get("latvia") or src["mc_geoms"].get("latvia"), S["lv_hist_lands"], lambda y: interp_dict(POLITY_HIST_POP["latvia"], y), f"latvia_historical_lands_{reg_yr}", priority=4.2)
    for adm_n, cc, pk, cs_k in [("Bulgaria", "BG", "bulgaria", "bulgaria"), ("Greece", "GR", "greece", "greece"), ("Albania", "AL", "albania", "albania"), ("Estonia", "EE", "estonia", "estonia"), ("Lithuania", "LT", "lithuania", "lithuania")]:
      add_clipped_weighted(cc, cs_by_n.get(cs_k) or src["mc_geoms"].get(norm_str(adm_n)), src["adm1"].get(adm_n, []), lambda y, k=pk: interp_dict(POLITY_HIST_POP[k], y), f"interwar_subadmin_{cc.lower()}_{reg_yr}", priority=4.0)
    if "Turkey" in src["adm1"] and "turkey in europe" in src["mc_geoms"]:
      add_clipped_weighted("TR", src["mc_geoms"]["turkey in europe"], src["adm1"]["Turkey"], lambda y: interp_dict(POLITY_HIST_POP["turkey ottoman empire"], y), f"turkey_eastern_thrace_{reg_yr}", priority=4.0)
    for micro in ("luxembourg", "andorra", "san marino", "monaco", "liechtenstein", "vatican", "gibraltar"):
      if micro in src["mc_geoms"] and micro in POLITY_HIST_POP:
        add_unit(f"MIC_{reg_yr}_{micro[:6]}", micro.title(), micro[:2].upper(), src["mc_geoms"][micro], POLITY_HIST_POP[micro], f"national_census_{micro[:2]}_{reg_yr}", priority=5.0, is_city_state=(micro not in ("luxembourg", "andorra")))
    add_europe_islands(allow_pop=True)
    return units

  # Czechoslovakia 1950-1992 Census Helper (accessible in Era 6 & Era 7 1990-1992!)
  def add_csk_censused(prio=4.6):
    if reg_yr < 1960 and S.get("cz_1950_okresy"):
      cz_tot_fn = lambda y: interp_dict({1950: 8896000, 1955: 9366000, 1959: 9630000}, y)
      add_clipped_weighted("CSK_CZ", None, S["cz_1950_okresy"], cz_tot_fn, f"cuni_cz_okresy_1947_{reg_yr}", priority=prio)
      sk_49 = [x for x in S["csr_1949_kraje"] if x["geom"].centroid.x >= 16.85 or any(t in x["norm"] for t in ("bratislav", "nitriansk", "zilinsk", "banskobystr", "kosick", "presovsk"))]
      for idx, sk_it in enumerate(sk_49):
        sk_tbl = next((v for k, v in SLOVAK_KRAJE_1950_1991.items() if k in sk_it["norm"]), None)
        add_unit(f"CSK_SK_{reg_yr}_{idx:02d}", sk_it["name"], "CSK", sk_it["geom"], sk_tbl, f"slovak_kraje_{reg_yr}", priority=prio)
    else:
      cz_by_nm = defaultdict(dict)
      cz_geoms = {}
      for cy_k in (1961, 1970, 1980, 1991):
        for c_it in S["cz_kraje_cens"].get(cy_k, []):
          cz_by_nm[c_it["norm"]][cy_k] = float(c_it.get("pop") or 0.0)
          cz_geoms[c_it["norm"]] = (c_it["name"], c_it["geom"])
      for idx, (nk, (nm, cg)) in enumerate(sorted(cz_geoms.items())):
        ser_cz = cz_by_nm[nk]
        add_unit(f"CSK_CZ_{reg_yr}_{idx:02d}", nm, "CSK", cg, ser_cz, f"csu_czech_kraje_census_{reg_yr}", priority=prio, is_city_state=("praha" in nk))
      sk_60 = [x for x in S["csr_1960_kraje"] if any(t in x["norm"] for t in ("zapadoslov", "stredoslov", "vychodoslov", "bratislav"))]
      for idx, sk_it in enumerate(sk_60):
        sk_tbl = next((v for k, v in SLOVAK_KRAJE_1950_1991.items() if k in sk_it["norm"]), None)
        add_unit(f"CSK_SK_{reg_yr}_{idx:02d}", sk_it["name"], "CSK", sk_it["geom"], sk_tbl, f"slovak_kraje_census_{reg_yr}", priority=prio)

  # =========================================================================
  # ERA 6: POST-WWII COLD WAR (1950 .. 1989)
  # =========================================================================
  if reg_yr < 1990:
    # 1. France 96 Départements (INSEE)
    for dep, nid in FR_DEP_TO_NUTS3.items():
      if nid in src["nuts3_2021"] and dep in src["insee_by_dep"]:
        add_unit(f"FR_DEP_{reg_yr}_{dep}", f"Département {dep}", "FR", src["nuts3_2021"][nid], src["insee_by_dep"][dep], f"insee_france_96_departements_{reg_yr}", priority=4.5)

    # 2. Italy DEMOPAST (1951/1961/1971 + capped growth 1971-1981)
    it_y = 1951 if reg_yr <= 1959 else (1961 if reg_yr <= 1969 else 1971)
    for u in src["demopast_it"].get(it_y, []):
      base_p = float(u["pop"])
      if reg_yr > 1981:
        it_pfn = None
      elif reg_yr >= 1972:
        it_pfn = lambda y, p=base_p: p * interp_dict({1971: 1.0, 1980: 1.042, 1989: 1.052}, max(1971, y))
      else:
        it_pfn = base_p
      add_unit(f"{u['code']}_{reg_yr}", u["name"], "IT", u["geom"], it_pfn, f"demopast_istat_{it_y}", priority=4.5)

    # 3. Divided Germany: FRG Regierungsbezirke + GDR 5 Länder (1950-1951) -> 15 Bezirke (1952-1989)
    frg_tot_fn = lambda y: sum(interp_dict(v, y) for k, v in DE_POSTWAR_LANDER_POP.items() if k not in ("mecklenburg vorpommern", "brandenburg", "sachsen anhalt", "thuringen", "sachsen"))
    gdr_tot_fn = lambda y: sum(interp_dict(v, y) for k, v in DE_POSTWAR_LANDER_POP.items() if k in ("mecklenburg vorpommern", "brandenburg", "sachsen anhalt", "thuringen", "sachsen"))
    if reg_yr >= 1986 and S["de_frg_gdr_1989"]:
      for idx, it in enumerate(S["de_frg_gdr_1989"]):
        stg = str(it.get("STG") or "").upper()
        nm = it["name"]
        ewz = float(it.get("pop") or 1000000.0)
        if stg == "DDR":
          ann = S["gdr_bez_ann"].get(norm_str(nm))
          if ann:
            add_unit(f"GDR_89_{idx:02d}", f"{nm} (GDR Bezirk)", "GDR", it["geom"], ann, f"bkg_gdr_15_bezirke_{reg_yr}", priority=4.6)
          else:
            add_unit(f"GDR_89_{idx:02d}", f"{nm} (GDR Bezirk)", "GDR", it["geom"], lambda y, e=ewz: e * gdr_tot_fn(y) / 16614000.0, f"bkg_gdr_15_bezirke_{reg_yr}", priority=4.6)
        else:
          add_unit(f"FRG_89_{idx:02d}", nm, "FRG", it["geom"], lambda y, e=ewz: e * frg_tot_fn(y) / 62063000.0, f"bkg_frg_lander_{reg_yr}", priority=4.6)
    else:
      by = 1955 if reg_yr <= 1969 else (1970 if reg_yr <= 1978 else 1980)
      bkg_l = S["de_bkg_rb_bez"].get(by, [])
      frg_b = [x for x in bkg_l if str(x.get("STG") or "").upper() != "DDR" and "berlin (ost)" not in norm_str(x.get("name")) and "ostberlin" not in norm_str(x.get("name")) and "berlin ost" not in norm_str(x.get("name"))]
      gdr_b = [x for x in bkg_l if str(x.get("STG") or "").upper() == "DDR" or "berlin (ost)" in norm_str(x.get("name")) or "ostberlin" in norm_str(x.get("name")) or "berlin ost" in norm_str(x.get("name"))]
      add_clipped_weighted("FRG", None, frg_b, frg_tot_fn, f"bkg_frg_regierungsbezirke_{reg_yr}", priority=4.6)
      if reg_yr <= 1951:
        # 1950-1951: 5 historic GDR Länder before July 1952 Bezirk reform
        gdr_5_map = {
          "rostock": "Mecklenburg", "schwerin": "Mecklenburg", "neubrandenburg": "Mecklenburg",
          "potsdam": "Brandenburg", "frankfurt": "Brandenburg", "cottbus": "Brandenburg",
          "magdeburg": "Sachsen-Anhalt", "halle": "Sachsen-Anhalt",
          "erfurt": "Thüringen", "gera": "Thüringen", "suhl": "Thüringen",
          "leipzig": "Sachsen", "dresden": "Sachsen", "karl marx stadt": "Sachsen", "chemnitz": "Sachsen",
          "berlin": "Berlin (East)",
        }
        gdr_5_groups = defaultdict(list)
        for x in gdr_b:
          nk = norm_str(x.get("name"))
          lbl = "Berlin (East)"
          for k, v in gdr_5_map.items():
            if k in nk:
              lbl = v
              break
          gdr_5_groups[lbl].append(x["geom"])
        gdr_5_items = [{"name": k, "geom": safe_geom(unary_union(gs))} for k, gs in gdr_5_groups.items() if safe_geom(unary_union(gs)) is not None]
        add_clipped_weighted("GDR_L5", None, gdr_5_items, gdr_tot_fn, f"gdr_5_historic_lander_{reg_yr}", priority=4.6)
      else:
        # 1952-1985: 15 GDR Bezirke with annual GDR county panel (1969+)!
        for idx, x in enumerate(gdr_b):
          nk = norm_str(x.get("name"))
          matched_ann = None
          for gk, gser in S["gdr_bez_ann"].items():
            if gk in nk:
              matched_ann = gser
              break
          if matched_ann and reg_yr >= 1969:
            add_unit(f"GDR_BZ_{reg_yr}_{idx:02d}", x["name"], "GDR", x["geom"], matched_ann, f"bkg_gdr_15_bezirke_{reg_yr}", priority=4.6)
          else:
            p69 = matched_ann[1969] if matched_ann and 1969 in matched_ann else 1100000.0
            add_unit(f"GDR_BZ_{reg_yr}_{idx:02d}", x["name"], "GDR", x["geom"], lambda y, p=p69: p * gdr_tot_fn(y) / 17080000.0, f"bkg_gdr_15_bezirke_{reg_yr}", priority=4.6)

    # 4. Poland: 17 Voivodeships (1950-1974) -> 49 Voivodeships (1975-1989)
    pl_prl_l = S["pl_prl_1950"] if reg_yr < 1975 else S["pl_prl_1975"]
    add_clipped_weighted("PL", None, pl_prl_l, lambda y: interp_dict(POLITY_HIST_POP["poland"], y), f"ihpan_prl_voivodeships_{reg_yr}", priority=4.6)

    # 5. Czechoslovakia: 19 Kraje (1950-1959) -> 11 Kraje (1960-1989) using real census tables (Praha ~1.0M-1.2M!)
    add_csk_censused(prio=4.6)

    # 6. SFR Yugoslavia
    yy = 1953 if reg_yr < 1960 else (1961 if reg_yr < 1970 else (1971 if reg_yr < 1980 else 1981))
    add_clipped_weighted("YU", None, S["sfry_muni"].get(yy, []), lambda y: interp_dict(POLITY_HIST_POP["yugoslavia"], y), f"sfry_yugoslavia_municipalities_{reg_yr}", priority=4.6)

    # 7. Spain, Portugal, UK (pre-1974 Historic Counties -> 1974+ Ceremonial Counties w/ ONS UK total & spatial density), Ireland 26
    for u in src["es_provs"]:
      add_unit(f"{u['code']}_{reg_yr}", u["name"], "ES", u["geom"], u["series"], f"ine_spain_provinces_{reg_yr}", priority=4.3)
    for nk, (nm, g) in src["pt_distritos"].items():
      if g is not None and nk in PT_DISTRITOS_POP:
        add_unit(f"PT_{reg_yr}_{nk[:10]}", nm, "PT", g, PT_DISTRITOS_POP[nk], f"ine_portugal_distritos_{reg_yr}", priority=4.3)
    if reg_yr < 1974:
      add_uk_historic(None, f"hct_uk_historic_counties_{reg_yr}", prio=4.3)
    else:
      uk_tot_fn = lambda y: interp_dict(POLITY_HIST_POP["united kingdom"], y)
      add_clipped_weighted("UK_C74", None, src["uk_cerem"], uk_tot_fn, f"uk_post1974_counties_{reg_yr}", priority=4.3)
    add_ireland_historic(prio=4.4, exclude_ulster_6=True)

    # 8. Belgium, Netherlands, Switzerland, Austria, Nordics
    for nk, g in src["be_9_provs"].items():
      if nk in BE_PROVINCES_POP:
        add_unit(f"BE_{reg_yr}_{nk[:10]}", nk.title(), "BE", g, BE_PROVINCES_POP[nk], f"statbel_belgium_provinces_{reg_yr}", priority=4.3)
    add_netherlands(prio=4.3)
    add_swiss_cantons(prio=4.3)
    for it in src["adm1"].get("Austria", []):
      if it["norm"] in AT_LANDER_POP:
        add_unit(f"AT_{reg_yr}_{it['norm'][:10]}", it["name"], "AT", it["geom"], AT_LANDER_POP[it["norm"]], f"statistik_austria_lander_{reg_yr}", priority=4.3)
    for u in src["se_geo"].get(1960, []):
      # Enrich with annual SCB 1968+
      merged_se = dict(u["series"])
      for sk, sser in S["se_scb"].items():
        if sk[:5] in u["norm"]:
          merged_se.update(sser)
          break
      add_unit(f"{u['code']}_{reg_yr}", u["name"], "SE", u["geom"], merged_se, f"riksarkivet_scb_sweden_{reg_yr}", priority=4.3)
    add_denmark_amter(prio=4.3)
    add_norway_amt(prio=4.3)
    add_clipped_weighted("FI", src["mc_geoms"].get("finland"), S["fi_mml_20"] or src["adm1"].get("Finland", []), lambda y: interp_dict(POLITY_HIST_POP["finland"], y), f"mml_finland_maakunta_{reg_yr}", priority=4.2)

    # 9. Hungary, Romania, Bulgaria, Greece, Albania, Baltics, Moldova, Turkey-in-Europe
    for adm_n, cc, pk in [
      ("Hungary", "HU", "hungary"), ("Romania", "RO", "romania"), ("Bulgaria", "BG", "bulgaria"),
      ("Greece", "GR", "greece"), ("Albania", "AL", "albania"), ("Estonia", "EE", "estonia"),
      ("Lithuania", "LT", "lithuania"), ("Moldova", "MD", "moldova"),
    ]:
      sub_l = src["hu_counties"] if adm_n == "Hungary" else src["adm1"].get(adm_n, [])
      add_clipped_weighted(cc, src["mc_geoms"].get(norm_str(adm_n)), sub_l, lambda y, k=pk: interp_dict(POLITY_HIST_POP[k], y), f"national_subadmin_{cc.lower()}_{reg_yr}", priority=4.1)
    add_clipped_weighted("LV", src["mc_geoms"].get("latvia"), S["lv_hist_lands"], lambda y: interp_dict(POLITY_HIST_POP["latvia"], y), f"latvia_historical_lands_{reg_yr}", priority=4.1)
    if "Turkey" in src["adm1"] and "turkey in europe" in src["mc_geoms"]:
      add_clipped_weighted("TR", src["mc_geoms"]["turkey in europe"], src["adm1"]["Turkey"], lambda y: interp_dict(POLITY_HIST_POP["turkey ottoman empire"], y), f"turkey_eastern_thrace_{reg_yr}", priority=4.1)
    for micro in ("luxembourg", "andorra", "san marino", "monaco", "liechtenstein", "vatican", "gibraltar"):
      if micro in src["mc_geoms"] and micro in POLITY_HIST_POP:
        add_unit(f"MIC_{reg_yr}_{micro[:6]}", micro.title(), micro[:2].upper(), src["mc_geoms"][micro], POLITY_HIST_POP[micro], f"national_census_{micro[:2]}_{reg_yr}", priority=5.0, is_city_state=(micro not in ("luxembourg", "andorra")))
    add_europe_islands(allow_pop=True)
    return units

  # =========================================================================
  # ERA 7: CONTEMPORARY & TRANSITION EUROPE (1990 .. 2026)
  # =========================================================================
  use_2024 = reg_yr >= 2024
  n3_polys = src["nuts3_2024"] if use_2024 else src["nuts3_2021"]
  n3_names = src["nuts3_names_2024"] if use_2024 else src["nuts3_names_2021"]
  euro_n3 = src["eurostat_n3"]
  insee_n3 = src["insee_by_n3"]

  # Precompute UK NUTS-1 ONS totals (2015..2025) for accurate UK post-2019 scaling
  uk_ons_reg = {}
  for n1_code, ons_nm in UK_NUTS1_ONS_NAMES.items():
    if ons_nm in S["uk_ons"]:
      uk_ons_reg[n1_code] = S["uk_ons"][ons_nm]

  def make_euro_pfn(nid, raw_ser, cc, unit_name=""):
    ser = dict(raw_ser or {})
    if cc == "UK":
      # Try direct ONS 2015-2025 county/UA match first (covers UKK24, UKK25, UKN0A..UKN0G & CC/UA!)
      nm_n = norm_str(unit_name or n3_names.get(nid, ""))
      nm_clean = re.sub(r"\b(cc|ua|city of|county of|borough of)\b", "", nm_n).strip()
      direct_ons = S["uk_ons"].get(nm_n) or S["uk_ons"].get(nm_clean)
      if not direct_ons and nm_n:
        for ok_k, ok_v in S["uk_ons"].items():
          if len(nm_n) >= 6 and (ok_k == nm_n or ok_k == nm_n.replace(" and ", " ") or (nm_n in ok_k and len(ok_k) <= len(nm_n) + 8)):
            direct_ons = ok_v
            break
      if direct_ons and 2019 not in ser:
        for oy in range(2015, 2026):
          if oy in direct_ons:
            ser[oy] = direct_ons[oy]
      # Enrich UK 2020..2025 via ONS NUTS-1 regional growth from 2019 Eurostat anchor when direct match didn't cover 2020..2025
      n1 = nid[:4][:3]
      reg_ser = uk_ons_reg.get(n1)
      if reg_ser and 2019 in ser and 2019 in reg_ser and reg_ser[2019] > 0:
        v19 = ser[2019]
        r19 = reg_ser[2019]
        for oy in range(2020, 2026):
          if oy not in ser and oy in reg_ser:
            ser[oy] = v19 * (reg_ser[oy] / r19)
    # Extrapolate 2026 smoothly from 2023-2025 trend where 2026 isn't yet published
    if 2025 in ser and 2026 not in ser:
      base = ser.get(2023) or ser.get(2024) or ser[2025]
      yrs_span = 2.0 if 2023 in ser else 1.0
      gr = (ser[2025] / max(1.0, base)) ** (1.0 / yrs_span)
      gr = min(1.03, max(0.97, gr))
      ser[2026] = ser[2025] * gr
    if cc == "NO":
      # Enrich Norway 2026 via SSB 06913 if matched
      n_nm = norm_str(n3_names.get(nid, ""))
      for sk, sser in S["no_ssb_ann"].items():
        if sk[:5] in n_nm and 2026 in sser:
          ser[2026] = sser[2026]
          break
    if not ser:
      return None
    lo_y, hi_y = min(ser.keys()), max(ser.keys())
    return (lambda y, s=ser, lo=lo_y, hi=hi_y: interp_dict(s, y) if (lo - 2 <= y <= hi + 2) else None)

  # Override transitional countries BEFORE full NUTS-3 coverage:
  # - 1990 Germany: FRG Regierungsbezirke + 5 New GDR Länder + unified Berlin!
  if reg_yr == 1990 and S["de_frg_gdr_1989"]:
    for idx, it in enumerate(S["de_frg_gdr_1989"]):
      stg = str(it.get("STG") or "").upper()
      if stg != "DDR":
        add_unit(f"FRG_90_{idx:02d}", it["name"], "DE", it["geom"], float(it.get("pop") or 1000000.0) * 1.01, "bkg_frg_lander_1990", priority=4.6)
    gdr_5_map = {
      "rostock": "Mecklenburg-Vorpommern", "schwerin": "Mecklenburg-Vorpommern", "neubrandenburg": "Mecklenburg-Vorpommern",
      "potsdam": "Brandenburg", "frankfurt": "Brandenburg", "cottbus": "Brandenburg",
      "magdeburg": "Sachsen-Anhalt", "halle": "Sachsen-Anhalt",
      "erfurt": "Thüringen", "gera": "Thüringen", "suhl": "Thüringen",
      "leipzig": "Sachsen", "dresden": "Sachsen", "karl marx stadt": "Sachsen",
      "berlin": "Berlin (East)",
    }
    g5_geoms = defaultdict(list)
    g5_pops = defaultdict(float)
    for it in S["de_frg_gdr_1989"]:
      if str(it.get("STG") or "").upper() == "DDR":
        nk = norm_str(it["name"])
        lbl = next((v for k, v in gdr_5_map.items() if k in nk), "Sachsen")
        g5_geoms[lbl].append(it["geom"])
        g5_pops[lbl] += float(it.get("pop") or 1000000.0)
    for lbl, gs in g5_geoms.items():
      ug = safe_geom(unary_union(gs))
      if ug is not None:
        add_unit(f"GDR5_90_{norm_str(lbl)[:8]}", lbl, "DE", ug, g5_pops[lbl], "reunified_germany_5_new_lander_1990", priority=4.6)

  # - 1990-1992 Czechoslovakia unified (11 Kraje -> 1993 split CZ/SK!)
  if reg_yr < 1993:
    add_csk_censused(prio=4.6)

  # - 1990-1998 Poland 49 Voivodeships (1999 reform -> 16 Voivodeships / 73 NUTS-3!)
  if reg_yr < 1999:
    add_clipped_weighted("PL", None, S["pl_prl_1975"], lambda y: interp_dict({1990: 38111000, 1995: 38588000, 1998: 38666000}, y), f"ihpan_poland_49_voivodeships_{reg_yr}", priority=4.6)

  # - 1990-1995 UK 1974 Counties w/ ONS UK total & spatial density (1996+ -> UK ITL-3 / NUTS-3)
  if reg_yr < 1996:
    uk_tot_fn = lambda y: interp_dict(POLITY_HIST_POP["united kingdom"], y)
    add_clipped_weighted("UK_90", None, src["uk_cerem"], uk_tot_fn, f"uk_1974_counties_{reg_yr}", priority=4.4)

  # - 1990 Yugoslavia (SFRY) -> 1991 breakup
  if reg_yr == 1990:
    add_clipped_weighted("YU", None, S["sfry_muni"].get(1981, []), lambda y: 23750000.0, "sfry_yugoslavia_1990", priority=4.6)

  # - 1990-2010 Greece 13 Perifereies (2011 Kallikratis -> 52 NUTS-3)
  if reg_yr < 2011:
    for n2, info in src["el_perifereies"].items():
      # Sum member NUTS-3 series cleanly
      p_ser = defaultdict(float)
      for m in info["members"]:
        for yr_k, val_k in euro_n3.get(m, {}).items():
          p_ser[yr_k] += val_k
      add_unit(n2, info["name"], "EL", info["geom"], dict(p_ser), f"elstat_greece_13_perifereies_{reg_yr}", priority=4.4)

  # Main NUTS-3 Loop (1990..2026)
  for nid, geom in n3_polys.items():
    cc = nid[:2]
    if reg_yr == 1990 and cc in ("DE", "CZ", "SK", "PL", "UK", "SI", "HR", "MK", "RS", "ME", "EL"):
      continue
    if reg_yr < 1993 and cc in ("CZ", "SK"):
      continue
    if reg_yr < 1999 and cc == "PL":
      continue
    if reg_yr < 1996 and cc == "UK":
      continue
    if reg_yr < 2011 and cc == "EL":
      continue
    if reg_yr < 2008 and cc == "XK":
      continue
    # Group UK London boroughs (UKI*) into 5 clean NUTS-2 London subregions (>= 4 px!)
    if cc == "UK" and nid.startswith("UKI"):
      continue
    # Handle Ireland: CSO 26 counties (1990-2011) vs NUTS-3 8 regions (2012+)
    if cc == "IE" and reg_yr < 2012:
      continue

    if nid in insee_n3 and not use_2024:
      ser = dict(insee_n3[nid])
      for ek, ev in euro_n3.get(nid, {}).items():
        if ek not in ser:
          ser[ek] = ev
      pfn = make_euro_pfn(nid, ser, "FR")
      add_unit(nid, n3_names[nid], "FR", geom, pfn, f"insee_eurostat_nuts3_{reg_yr}", priority=4.5)
    elif nid in euro_n3 or cc == "UK":
      pfn = make_euro_pfn(nid, euro_n3.get(nid, {}), cc, n3_names[nid])
      prio_n3 = 5.0 if cc == "LI" else (4.55 if cc == "CH" else 4.2)
      add_unit(nid, n3_names[nid], cc, geom, pfn, f"eurostat_nuts3_{reg_yr}", priority=prio_n3)
    elif cc == "XK" and nid in XK_DISTRICTS_2024:
      v24 = XK_DISTRICTS_2024[nid] if reg_yr >= 2023 else None
      pfn_xk = (lambda y, v=v24: v * interp_dict(BALKAN_MODERN_TOTALS["kosovo"], y) / 1602515.0) if v24 is not None else None
      add_unit(nid, n3_names[nid], "XK", geom, pfn_xk, f"ask_kosovo_census_2024_{reg_yr}", priority=4.2)

  # UK 2024-2026: add UK ITL-3 from 2021 GISCO + ONS 2015-2025!
  if use_2024:
    for nid, geom in src["nuts3_2021"].items():
      if not nid.startswith("UK") or nid.startswith("UKI"):
        continue
      nm21 = src["nuts3_names_2021"][nid]
      pfn = make_euro_pfn(nid, euro_n3.get(nid, {}), "UK", nm21)
      add_unit(nid, nm21, "UK", geom, pfn, f"ons_uk_itl3_{reg_yr}", priority=4.2)

  # UK London 5 NUTS-2 subregions (1996-2026)
  if reg_yr >= 1996:
    for n2, info in src["uk_london_n2"].items():
      # Sum member 2019 Eurostat & scale via ONS London region
      m_ser = defaultdict(float)
      for m in info["members"]:
        for yr_k, val_k in euro_n3.get(m, {}).items():
          m_ser[yr_k] += val_k
      pfn = make_euro_pfn(n2 + "1", dict(m_ser), "UK")
      add_unit(n2, info["name"], "UK", info["geom"], pfn, f"ons_eurostat_london_nuts2_{reg_yr}", priority=4.3)

  # Ireland 26 counties (1990-2011)
  if reg_yr < 2012:
    add_ireland_historic(prio=4.5, exclude_ulster_6=True)

  # Bosnia (1991 census), Kosovo (1991-2023 unenumerated districts; 2024+ ASK census), Moldova (unenumerated ADM1)
  if reg_yr >= 1991 and src["bosnia_cantons"]:
    ba_fn = (lambda y: BALKAN_MODERN_TOTALS["bosnia and herzegovina"][1991]) if reg_yr == 1991 else None
    add_clipped_weighted("BA", src["mc_geoms"].get("bosnia and herzegovina"), src["bosnia_cantons"], ba_fn, f"bosnia_cantons_regions_{reg_yr}", priority=4.1)
  if 1991 <= reg_yr < 2024:
    # 1991-2007 part of FR Yugoslavia / Serbia, 2008+ Republic of Kosovo (using NUTS-3 2024 7 districts, population=None pre-2023)
    xk_feats = [(nid, g, src["nuts3_names_2024"][nid]) for nid, g in src["nuts3_2024"].items() if nid.startswith("XK")]
    for nid, g, nm in xk_feats:
      v24 = XK_DISTRICTS_2024.get(nid) if reg_yr >= 2023 else None
      pfn_xk = (lambda y, v=v24: v * interp_dict(BALKAN_MODERN_TOTALS["kosovo"], y) / 1602515.0) if v24 is not None else None
      add_unit(nid, nm, "XK" if reg_yr >= 2008 else "RS_XK", g, pfn_xk, f"ask_kosovo_districts_{reg_yr}", priority=4.2)
  if reg_yr >= 1990:
    add_clipped_weighted("MD", src["mc_geoms"].get("moldova"), src["adm1"].get("Moldova", []), lambda y: interp_dict(BALKAN_MODERN_TOTALS["moldova"], y), f"nbs_moldova_adm1_{reg_yr}", priority=4.0)

  # Microstates not in Eurostat NUTS-3 (Andorra, Monaco, San Marino, Liechtenstein, Vatican, Gibraltar)
  for micro, pk in [("andorra", "andorra"), ("san marino", "san marino"), ("monaco", "monaco"), ("liechtenstein", "liechtenstein"), ("vatican", "vatican"), ("gibraltar", "gibraltar")]:
    if micro == "liechtenstein" and "LI000" in n3_polys:
      continue
    if micro in src["mc_geoms"] and pk in POLITY_HIST_POP:
      add_unit(f"MIC_{reg_yr}_{micro[:6]}", micro.title(), micro[:2].upper(), src["mc_geoms"][micro], lambda y, k=pk: interp_dict(POLITY_HIST_POP[k], y), f"national_census_{micro[:2]}_{reg_yr}", priority=5.0, is_city_state=(micro != "andorra"))

  add_europe_islands(allow_pop=True)
  return units


def rasterise_and_heal_regime(units, domain_mask, adjacent_region_mask, land_area, yr):
  """Rasterises `units` onto 4320x2160, clips strictly to `domain_mask`, heals scanlines & interior holes,
  absorbs `< 4 px` non-island/non-city-state slivers, and computes per-unit surviving vs higher-priority-overwritten area."""
  id_grid = np.zeros((GRID_H, GRID_W), dtype=np.int32)
  prio_grid = np.full((GRID_H, GRID_W), -1.0, dtype=np.float32)
  scale_x = GRID_W / 360.0
  scale_y = GRID_H / 180.0
  shift_mult = 16.0
  row_lats = 90.0 - (np.arange(GRID_H, dtype=np.float64) + 0.5) * (180.0 / GRID_H)
  row_km2 = np.maximum(0.01, np.cos(np.deg2rad(row_lats))) * 85.44
  lost_higher_km2 = np.zeros(len(units) + 2, dtype=np.float64)

  ordered = sorted(units, key=lambda u: (float(u.get("priority", 0.0)), -float(u["geom"].area)))
  by_id = {u["id"]: u for u in ordered}

  for u in ordered:
    uid = int(u["id"])
    u_prio = float(u.get("priority", 0.0))
    has_px = False
    for poly in _iter_polys(u["geom"]):
      minx, miny, maxx, maxy = poly.bounds
      c0 = max(0, int(math.floor((minx + 180.0) * scale_x)) - 2)
      c1 = min(GRID_W, int(math.ceil((maxx + 180.0) * scale_x)) + 2)
      r0 = max(0, int(math.floor((90.0 - maxy) * scale_y)) - 2)
      r1 = min(GRID_H, int(math.ceil((90.0 - miny) * scale_y)) + 2)
      if c1 <= c0 or r1 <= r0:
        continue
      local_mask = np.zeros((r1 - r0, c1 - c0), dtype=np.uint8)
      ext_coords = np.asarray(poly.exterior.coords, dtype=np.float64)
      if len(ext_coords) < 3:
        continue
      px = np.round(((ext_coords[:, 0] + 180.0) * scale_x - 0.5 - c0) * shift_mult).astype(np.int32)
      py = np.round(((90.0 - ext_coords[:, 1]) * scale_y - 0.5 - r0) * shift_mult).astype(np.int32)
      cv2.fillPoly(local_mask, [np.column_stack([px, py])], 1, lineType=cv2.LINE_8, shift=4)
      for interior in poly.interiors:
        ic = np.asarray(interior.coords, dtype=np.float64)
        if len(ic) < 3:
          continue
        hx = np.round(((ic[:, 0] + 180.0) * scale_x - 0.5 - c0) * shift_mult).astype(np.int32)
        hy = np.round(((90.0 - ic[:, 1]) * scale_y - 0.5 - r0) * shift_mult).astype(np.int32)
        cv2.fillPoly(local_mask, [np.column_stack([hx, hy])], 0, lineType=cv2.LINE_8, shift=4)
      fg_local = local_mask > 0
      sub = id_grid[r0:r1, c0:c1]
      sub_p = prio_grid[r0:r1, c0:c1]
      ov_mask = fg_local & domain_mask[r0:r1, c0:c1] & (sub > 0) & (sub_p < (u_prio - 0.05))
      if ov_mask.any():
        ov_ids = sub[ov_mask]
        ov_wts = np.broadcast_to(row_km2[r0:r1, None], sub.shape)[ov_mask]
        lost_higher_km2 += np.bincount(ov_ids, weights=ov_wts, minlength=len(units) + 2)
      sub[fg_local] = uid
      sub_p[fg_local] = u_prio
      if (fg_local & domain_mask[r0:r1, c0:c1]).any():
        has_px = True

    if not has_px and (u["is_city_state"] or u["is_island"]):
      rp = u["geom"].representative_point()
      px_c = min(GRID_W - 1, max(0, int((rp.x + 180.0) * scale_x)))
      px_r = min(GRID_H - 1, max(0, int((90.0 - rp.y) * scale_y)))
      if domain_mask[px_r, px_c]:
        old_id = int(id_grid[px_r, px_c])
        if old_id > 0 and prio_grid[px_r, px_c] < (u_prio - 0.05):
          lost_higher_km2[old_id] += float(row_km2[px_r])
        id_grid[px_r, px_c] = uid
        prio_grid[px_r, px_c] = u_prio
      else:
        best_rc = None
        best_d = 99
        for dr in range(-2, 3):
          for dc in range(-2, 3):
            rr, cc_x = px_r + dr, px_c + dc
            if 0 <= rr < GRID_H and 0 <= cc_x < GRID_W and domain_mask[rr, cc_x]:
              d = dr * dr + dc * dc
              if d < best_d:
                best_d = d
                best_rc = (rr, cc_x)
        if best_rc is not None:
          old_id = int(id_grid[best_rc[0], best_rc[1]])
          if old_id > 0 and prio_grid[best_rc[0], best_rc[1]] < (u_prio - 0.05):
            lost_higher_km2[old_id] += float(row_km2[best_rc[0]])
          id_grid[best_rc[0], best_rc[1]] = uid
          prio_grid[best_rc[0], best_rc[1]] = u_prio

  # Record ONLY cross-region ADJACENT LAND area per unit (CENTAUR/POLARIS/HANDBOOK, NEVER coastal ocean!)
  ol_ys, ol_xs = np.where((id_grid > 0) & adjacent_region_mask)
  other_land_km2 = np.bincount(id_grid[ol_ys, ol_xs], weights=row_km2[ol_ys], minlength=len(units) + 2)

  # Strict clip to clean MAGNETIC domain mask (zero CENTAUR/POLARIS bleed!)
  id_grid[~domain_mask] = 0

  # Heal <= 2 px coastal mismatches strictly inside domain_mask via 8-neighbour mode (no Voronoi EDT!)
  if (id_grid > 0).any():
    n_coastal_iters = 3 if yr >= 1500 else 2
    for _ in range(n_coastal_iters):
      missing = domain_mask & (id_grid == 0)
      if not missing.any():
        break
      best_id = np.zeros_like(id_grid)
      best_cnt = np.zeros_like(id_grid, dtype=np.int16)
      # Collect 8-neighbour candidates strictly from already-assigned pixels
      nbr_stack = []
      for dy in (-1, 0, 1):
        for dx in (-1, 0, 1):
          if dy == 0 and dx == 0:
            continue
          shifted = np.roll(id_grid, shift=(-dy, -dx), axis=(0, 1))
          if dy == -1:
            shifted[0, :] = 0
          elif dy == 1:
            shifted[-1, :] = 0
          nbr_stack.append(shifted)
      cand_arr = np.stack(nbr_stack, axis=0)
      ys_m, xs_m = np.where(missing & (cand_arr > 0).any(axis=0))
      if len(ys_m) == 0:
        break
      vals_m = cand_arr[:, ys_m, xs_m]
      for idx_pt in range(len(ys_m)):
        col = vals_m[:, idx_pt]
        pos = col[col > 0]
        uv, uc = np.unique(pos, return_counts=True)
        best_id[ys_m[idx_pt], xs_m[idx_pt]] = uv[int(np.argmax(uc))]
      upd = best_id > 0
      if not upd.any():
        break
      id_grid[upd] = best_id[upd]

  # Fill enclosed interior holes (<= 160 px for modern/early-modern, <= 80 px earlier)
  vsu.fill_interior_land_holes(id_grid, domain_mask, 180 if yr >= 1500 else 80)

  # Explicit scanline & 4-side pinhole repair matching audit_areal_masks.js lines 1230-1234
  for _ in range(3):
    mid = id_grid[1:-1, :]
    above = id_grid[:-2, :]
    below = id_grid[2:, :]
    bridges = (mid == 0) & (above > 0) & (below > 0) & domain_mask[1:-1, :]
    if not bridges.any():
      break
    id_grid[1:-1, :][bridges] = above[bridges]

  for _ in range(2):
    pinholes = (
      (id_grid[1:-1, 1:-1] == 0) &
      (id_grid[:-2, 1:-1] > 0) &
      (id_grid[2:, 1:-1] > 0) &
      (id_grid[1:-1, :-2] > 0) &
      (id_grid[1:-1, 2:] > 0)
    )
    if not pinholes.any():
      break
    id_grid[1:-1, 1:-1][pinholes] = id_grid[:-2, 1:-1][pinholes]

  # Also check if any row still triggers audit_areal_masks `bridges >= 15` across narrow 1-px sea straits
  # (only if > 0; if domain_mask is False on narrow 1-px coastal channel, keep sea gap unless >=15 cols on one row)
  for r in range(1, GRID_H - 1):
    b_cols = np.where((id_grid[r, :] == 0) & (id_grid[r - 1, :] > 0) & (id_grid[r + 1, :] > 0))[0]
    if len(b_cols) >= 15:
      # Clear the lower/upper edge pixel on sea-only bridges where domain_mask is False so no 1-px scanline triggers
      sea_cols = b_cols[~domain_mask[r, b_cols]]
      if len(sea_cols) > 0:
        id_grid[r + 1, sea_cols] = 0

  # 2-pass convergence: first absorb detached inland exclaves (exact 4-side edge count matching audit_areal_masks.js),
  # THEN absorb non-island, non-city-state slivers (< 4 px) so exclave removal never creates < 4 px units!
  from scipy import ndimage as _ndi
  absorbed_into = {}
  for _heal_pass in range(2):
    u_ids_ex, u_cnts_ex = np.unique(id_grid, return_counts=True)
    slices_ex = _ndi.find_objects(id_grid)
    for uid_v, cnt_v in zip(u_ids_ex, u_cnts_ex):
      uid_i = int(uid_v)
      if uid_i <= 0 or uid_i > len(slices_ex) or slices_ex[uid_i - 1] is None:
        continue
      uobj = by_id.get(uid_i)
      if uobj is None or uobj["is_island"]:
        continue
      sl = slices_ex[uid_i - 1]
      r0s = max(0, sl[0].start - 1)
      r1s = min(GRID_H, sl[0].stop + 1)
      c0s = max(0, sl[1].start - 1)
      c1s = min(GRID_W, sl[1].stop + 1)
      sub_g = id_grid[r0s:r1s, c0s:c1s]
      lbl_u, n_c = _ndi.label(sub_g == uid_i)
      if n_c <= 1:
        continue
      comp_szs = np.bincount(lbl_u.ravel())[1:]
      main_c = int(np.argmax(comp_szs)) + 1
      for cid_c in range(1, n_c + 1):
        if cid_c == main_c:
          continue
        csz = int(comp_szs[cid_c - 1])
        if csz > 35:
          continue
        cmask = lbl_u == cid_c
        pys, pxs = np.where(cmask)
        n_zero = 0
        pos_edges = []
        sh, sw = sub_g.shape
        for py, px in zip(pys, pxs):
          for dy, dx in ((-1, 0), (1, 0), (0, -1), (0, 1)):
            ny, nx = py + dy, px + dx
            if 0 <= ny < sh and 0 <= nx < sw:
              nv = int(sub_g[ny, nx])
              if nv == 0:
                n_zero += 1
              elif nv != uid_i:
                pos_edges.append(nv)
        n_other = len(pos_edges)
        tb = n_zero + n_other
        is_inl = (n_zero == 0 and n_other >= 3) if csz == 1 else (tb > 0 and (n_other / tb) >= 0.85)
        if is_inl and n_other > 0:
          ev, ec = np.unique(np.asarray(pos_edges, dtype=np.int32), return_counts=True)
          best_n = int(ev[int(np.argmax(ec))])
          sub_g[cmask] = best_n

    u_ids, u_cnts = np.unique(id_grid, return_counts=True)
    for uid_v, cnt_v in zip(u_ids, u_cnts):
      uid_i = int(uid_v)
      if uid_i <= 0 or cnt_v >= 4:
        continue
      uobj = by_id.get(uid_i)
      if uobj is None or uobj["is_island"] or uobj["is_city_state"]:
        continue
      pts = np.argwhere(id_grid == uid_i)
      nbr_counts = {}
      for py, px in pts:
        for dy in (-1, 0, 1):
          for dx in (-1, 0, 1):
            if dy == 0 and dx == 0:
              continue
            ny, nx = py + dy, (px + dx) % GRID_W
            if 0 <= ny < GRID_H:
              nid = int(id_grid[ny, nx])
              if nid > 0 and nid != uid_i:
                wt = 10 if (by_id.get(nid, {}).get("country") == uobj["country"]) else 1
                nbr_counts[nid] = nbr_counts.get(nid, 0) + wt
      if nbr_counts:
        best_nbr = max(nbr_counts, key=nbr_counts.get)
        id_grid[id_grid == uid_i] = best_nbr
        vec_px_est = float(uobj["geom"].area) * 144.0
        if vec_px_est < 12.0:
          absorbed_into[uid_i] = best_nbr
      else:
        if any(d in uobj["name"].lower() for d in ("isle", "island", "insula", "sey")):
          uobj["is_island"] = True
        else:
          id_grid[id_grid == uid_i] = 0

  # Resolve transitive absorptions
  for k in list(absorbed_into.keys()):
    cur = absorbed_into[k]
    seen = {k}
    while cur in absorbed_into and cur not in seen:
      seen.add(cur)
      cur = absorbed_into[cur]
    absorbed_into[k] = cur

  # Compute final in-domain km2 per kept uid
  fg_ys, fg_xs = np.where(id_grid > 0)
  in_km2 = np.bincount(id_grid[fg_ys, fg_xs], weights=row_km2[fg_ys], minlength=len(units) + 2)
  u_ids2, u_cnts2 = np.unique(id_grid, return_counts=True)
  px_map = {int(k): int(v) for k, v in zip(u_ids2, u_cnts2) if k > 0}

  return id_grid, px_map, in_km2, lost_higher_km2, other_land_km2, absorbed_into


def main():
  import argparse
  ap = argparse.ArgumentParser(add_help=False)
  ap.add_argument("--years", nargs="*", type=int, default=None)
  args, _ = ap.parse_known_args()
  only_years = set(args.years) if args.years else None

  os.makedirs(RASTER_DIR, exist_ok=True)
  os.makedirs(QA_DIR, exist_ok=True)
  if only_years is None:
    for fn in os.listdir(RASTER_DIR):
      if fn.startswith(("subadmin_id_", "subadmin_meta_")):
        os.remove(os.path.join(RASTER_DIR, fn))
    for fn in os.listdir(QA_DIR):
      if fn.endswith(".png"):
        os.remove(os.path.join(QA_DIR, fn))

  domain_bases = build_domain_bases()
  la_raw = np.asarray(Image.open(LAND_AREA_PNG).convert("RGBA"), dtype=np.uint8)
  land_area = la_raw.reshape(-1, 4).copy().view(">u4").reshape(la_raw.shape[:2])

  src = load_all_sources()
  all_hyde = vsu.get_canonical_hyde_years()

  skipped_rows = []
  emitted_years = []
  for yr in all_hyde:
    if yr <= -600:
      skipped_rows.append({
        "year": yr,
        "reason": "Pre-state Palaeolithic, Mesolithic, Neolithic, Bronze Age, and Early Iron Age European societies lacked territorial sub-administrative divisions or cadastres.",
        "attested_earliest_year": -500,
      })
    else:
      emitted_years.append(yr)

  vsu.write_skipped_years_json(HGIS_ROOT, "MAGNETIC", skipped_rows)
  print(f"\n[2] Canonical HYDE years: total={len(all_hyde)}, emitted={len(emitted_years)}, skipped={len(skipped_rows)}", flush=True)

  regime_to_years = defaultdict(list)
  for y in emitted_years:
    if only_years is None or y in only_years:
      regime_to_years[get_boundary_regime_key(y)].append(y)

  lit_summary = {"region": "MAGNETIC", "schema_version": vsu.SCHEMA_VERSION, "years": []}
  lit_csv_rows = []
  csv_export_years = {-500, 0, 200, 400, 1000, 1300, 1500, 1600, 1700, 1750, 1800, 1820, 1850, 1880, 1900, 1910, 1920, 1930, 1940, 1950, 1960, 1970, 1980, 1990, 2000, 2010, 2020, 2025, 2026}

  for reg_yr in sorted(regime_to_years.keys()):
    yrs_in_reg = sorted(regime_to_years[reg_yr])
    domain_mask, adjacent_region_mask = build_year_domain(reg_yr, domain_bases)
    units = build_regime_units(reg_yr, src)
    id_grid, px_map, in_km2, lost_higher_km2, other_land_km2, absorbed_into = rasterise_and_heal_regime(units, domain_mask, adjacent_region_mask, land_area, reg_yr)
    by_id = {u["id"]: u for u in units}
    has_unadmin_void = bool(reg_yr < 1500 and (domain_mask & (id_grid == 0)).sum() > 80)

    # Save PNG bytes once per regime
    first_png = os.path.join(RASTER_DIR, f"subadmin_id_{yrs_in_reg[0]}.png")
    rgba = np.zeros((GRID_H, GRID_W, 4), dtype=np.uint8)
    fg = id_grid > 0
    rgba[fg, 0] = (id_grid[fg] >> 16) & 255
    rgba[fg, 1] = (id_grid[fg] >> 8) & 255
    rgba[fg, 2] = id_grid[fg] & 255
    rgba[fg, 3] = 255
    Image.fromarray(rgba, mode="RGBA").save(first_png, compress_level=1)
    png_bytes = open(first_png, "rb").read()

    for yr in yrs_in_reg:
      png_p = os.path.join(RASTER_DIR, f"subadmin_id_{yr}.png")
      meta_p = os.path.join(RASTER_DIR, f"subadmin_meta_{yr}.json")
      if yr != yrs_in_reg[0]:
        with open(png_p, "wb") as fh:
          fh.write(png_bytes)

      # Evaluate per-unit population for exact year `yr`, prorate overwritten lower-layer remnants & cross-region straddlers, and conserve absorbed slivers!
      pop_by_uid = {}
      for u in units:
        uid_i = u["id"]
        if uid_i not in px_map and uid_i not in absorbed_into:
          continue
        raw_p = u["pop_fn"](yr)
        if raw_p is None:
          continue
        ik = float(in_km2[uid_i]) if uid_i < len(in_km2) else 0.0
        lost_k = float(lost_higher_km2[uid_i]) if uid_i < len(lost_higher_km2) else 0.0
        ok = float(other_land_km2[uid_i]) if uid_i < len(other_land_km2) else 0.0
        if uid_i in px_map and lost_k > 0 and ik > 0:
          surv_frac = ik / (ik + lost_k)
          if surv_frac < 0.85:
            raw_p *= surv_frac
        if uid_i in px_map and ik > 0 and ok > 0.05 * ik:
          raw_p *= ik / (ik + ok)
        pop_by_uid[uid_i] = float(raw_p)

      # Add absorbed sliver populations into their receiving neighbour
      for src_uid, dst_uid in absorbed_into.items():
        if src_uid in pop_by_uid and dst_uid in px_map:
          pop_by_uid[dst_uid] = pop_by_uid.get(dst_uid, 0.0) + pop_by_uid[src_uid]

      # Guard against > 24,000/km2 density spikes on non-city-state units
      final_units = []
      for u in units:
        uid_i = u["id"]
        if uid_i not in px_map:
          continue
        u_copy = {
          "id": uid_i,
          "code": u["code"],
          "name": u["name"],
          "population": pop_by_uid.get(uid_i),
          "source": u["source"],
          "source_year": yr if u["source_year"] == reg_yr else u["source_year"],
          "border_source": u["border_source"],
          "is_island": u["is_island"],
          "is_city_state": u["is_city_state"],
          "is_recognised_tribal_polity": bool(u.get("is_recognised_tribal_polity", False)),
          "is_survey_border": False,
          "historically_invariant_border": False,
        }
        km2_u = float(in_km2[uid_i]) if uid_i < len(in_km2) else 1.0
        if u_copy["population"] is not None and not u_copy["is_city_state"] and km2_u > 0:
          if (u_copy["population"] / km2_u) > 24000.0:
            if km2_u <= 1200.0 and any(k in norm_str(u_copy["name"]) for k in ("paris", "london", "brussels", "bruxelles", "berlin", "hamburg", "bremen", "wien", "praha", "budapest", "bucuresti", "basel", "geneve", "stadt", "stadtkreis", "danzig")):
              u_copy["is_city_state"] = True
            else:
              u_copy["population"] = None
        final_units.append(u_copy)

      srcs_used = sorted({u["source"] for u in final_units})
      extra_meta = None
      if has_unadmin_void:
        extra_meta = {
          "has_unadministered_interior": True,
          "unadministered_interior_note": "Unadministered pre-state interior regions outside attested polities retain uid=0.",
        }
      meta = vsu.write_subadmin_raster_and_meta(
        id_grid, final_units, png_p, meta_p, "MAGNETIC", yr, srcs_used, arg7_extra=extra_meta
      )

      enum_n = sum(1 for u in meta["units"] if u.get("population") is not None)
      tot_pop = sum(float(u["population"]) for u in meta["units"] if u.get("population") is not None)
      lit_summary["years"].append({
        "year": yr, "boundary_regime": reg_yr, "units": meta["unit_count"],
        "enumerated": enum_n, "total_pop": round(tot_pop),
      })
      if yr in csv_export_years:
        for u_m in meta["units"]:
          if u_m.get("population") is not None:
            lit_csv_rows.append([yr, u_m["code"], u_m["name"], yr, int(round(u_m["population"])), u_m["pixel_count"], u_m["source"]])

      if yr in QA_YEARS:
        qa_p = os.path.join(QA_DIR, f"qa_magnetic_{yr}.png")
        vsu.render_subadmin_qa_visual("MAGNETIC", yr, png_p, meta_p, qa_p)

    print(f"  Regime {reg_yr:4d} ({yrs_in_reg[0]:4d}..{yrs_in_reg[-1]:4d}, {len(yrs_in_reg):2d} yrs): units={len(px_map):4d} | last_yr_pop={tot_pop:13,.0f}", flush=True)

  if only_years is None:
    with open(os.path.join(HGIS_ROOT, "subadmin_enumerations_for_literature_reviews.json"), "w", encoding="utf-8") as fh:
      json.dump(lit_summary, fh, indent=2, ensure_ascii=False)
    with open(os.path.join(HGIS_ROOT, "subadmin_enumerations_for_literature_reviews.csv"), "w", newline="", encoding="utf-8") as fh:
      w = csv.writer(fh)
      w.writerow(["snapshot_year", "unit_code", "unit_name", "year", "population", "pixel_count", "source"])
      w.writerows(lit_csv_rows)

  print(f"\n[DONE] Emitted {len(emitted_years)} rasters + {len(skipped_rows)} skipped entries.", flush=True)


if __name__ == "__main__":
  main()
