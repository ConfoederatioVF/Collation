"""Operation Viscount Project AUSTRAL — Pass-2 Comprehensive Sub-Administrative HGIS
Raster & Longitudinal Enumeration Builder (`_shared/subadmin_hgis/`).

Covers all 219 canonical HYDE years (`-10000..2026`):
  - `-10000..900` (110 centennial years): cleanly skipped in `subadmin_skipped_years.json`
    (pre-state epoch across Australia, New Zealand, New Guinea, and Oceania prior to
    the Tu'i Tonga paramountcy c. 950-1000 AD).
  - `1000..1780` (17 years): strictly attested pre-colonial / early colonial polities from
    curated historical Pacific chiefdoms/confederacies, georeferenced Māori rohe
    (`nz_maori_tribes_1800` + TPK/Pool 1991), and OHM (Tonga chiefdoms, Samoa itūmālō,
    Pohnpei Saudeleur/Nahnmwarki, Kosrae, Yap, Palau, 'Uvea, Futuna, Niue, Fiji
    matanitu, Society/Marquesas/Mangareva, Rapa Nui, Spanish Guam/Marianas, and
    Tidore Raja Ampat sphere). Zero polygons in pre-1788 Australia, pre-1400
    New Zealand, or pre-1880 interior/eastern New Guinea.
  - `1790..2026` (92 years): era-accurate colonial, provincial, territorial, and modern
    Admin-1 divisions across Australia, New Zealand, New Guinea (PNG + Indonesian Papua),
    Melanesia, Micronesia, and Polynesia (excluding Hawai'i and American Samoa), strictly
    clipped inside `austral_domain_mask.png` with rgb24_big_endian encoding and
    `schema_version = "3.0_attested_subadmin"`.
"""

import csv
import json
import math
import os
import re
import sys
import warnings
from collections import defaultdict

import cv2
import matplotlib
matplotlib.use("Agg")
warnings.filterwarnings("ignore", message=".*not compatible with tight_layout.*")
import matplotlib.pyplot as plt
from mpl_toolkits.axes_grid1.inset_locator import inset_axes
import json5
import numpy as np
import openpyxl
from PIL import Image
from scipy import ndimage
from shapely import set_precision
from shapely.geometry import GeometryCollection, MultiPolygon, Polygon, box, shape
from shapely.ops import transform as shp_transform, unary_union
from shapely.validation import make_valid

SVEA_ROOT = r"f:\Active Projects\Project 1509 - SVEA"
AUSTRAL_DIR = os.path.join(SVEA_ROOT, "histmap", "1.data_raw", "population_regional", "AUSTRAL")
SHARED_ROOT = os.path.join(SVEA_ROOT, "histmap", "1.data_raw", "population_regional", "_shared")
SHARED_DIR = os.path.join(AUSTRAL_DIR, "_shared")
HGIS_ROOT = os.path.join(SHARED_DIR, "subadmin_hgis")
HGIS_RAW = os.path.join(HGIS_ROOT, "raw_sources")
PARSED_DIR = os.path.join(HGIS_ROOT, "parsed")
RASTER_DIR = os.path.join(HGIS_ROOT, "rasters")
QA_DIR = os.path.join(HGIS_ROOT, "qa_visuals")
TESTS_SUB_CROP_DIR = os.path.join(SVEA_ROOT, "tests", "subadmin_crops")
DOMAIN_MASK_PNG = os.path.join(SHARED_DIR, "sites_austral_oceania", "config", "austral_domain_mask.png")
LAND_AREA_PNG = os.path.join(SVEA_ROOT, "histmap", "1.data_raw", "metadata_HYDE", "general_rasters", "land_area.png")

if SHARED_ROOT not in sys.path:
  sys.path.insert(0, SHARED_ROOT)
import viscount_subadmin_utils as vsu

GRID_W = vsu.GRID_W
GRID_H = vsu.GRID_H

os.makedirs(RASTER_DIR, exist_ok=True)
os.makedirs(QA_DIR, exist_ok=True)
os.makedirs(TESTS_SUB_CROP_DIR, exist_ok=True)

QA_REGIME_YEARS = {
  1000, 1100, 1200, 1300, 1400, 1500, 1600, 1700,
  1710, 1720, 1730, 1740, 1750, 1760, 1770, 1780, 1790, 1800,
  1810, 1820, 1830, 1840, 1850, 1860, 1870, 1880, 1890, 1900,
  1910, 1920, 1930, 1940, 1950, 1951, 1955, 1956, 1960, 1963,
  1965, 1975, 1977, 1978, 1980, 1981, 1989, 1990, 1995, 1996,
  2003, 2012, 2022, 2026,
}

# Pre-1788 / ephemeral explorer labels in atlas caches that are not administrative polities
EXCLUDED_ATLAS_NAMES = {
  "dirk hartog island",
  "austrialia del espíritu santo",
  "austrialia del espiritu santo",
  "majapahit empire",
  "kingdom of great britain (military occupation)",
}


def extract_polygonal(arg0_geom):
  """Strictly extracts valid Polygon / MultiPolygon components from any Shapely geometry."""
  if arg0_geom is None or arg0_geom.is_empty:
    return None
  if isinstance(arg0_geom, Polygon):
    return arg0_geom if arg0_geom.area > 0 else None
  if isinstance(arg0_geom, MultiPolygon):
    ps = [p for p in arg0_geom.geoms if not p.is_empty and p.area > 0]
    if not ps:
      return None
    return ps[0] if len(ps) == 1 else MultiPolygon(ps)
  if isinstance(arg0_geom, GeometryCollection):
    ps = []
    for sub in arg0_geom.geoms:
      ex = extract_polygonal(sub)
      if isinstance(ex, Polygon):
        ps.append(ex)
      elif isinstance(ex, MultiPolygon):
        ps.extend(ex.geoms)
    if not ps:
      return None
    return ps[0] if len(ps) == 1 else MultiPolygon(ps)
  return None


def safe_geom(arg0_geom, arg1_snap_tol=0):
  """Full degenerate-topology repair: make_valid -> polygonal extract -> buffer(0) -> optional snap."""
  g = arg0_geom
  if g is None or g.is_empty:
    return None
  try:
    if not g.is_valid:
      g = make_valid(g)
    g = extract_polygonal(g)
    if g is None or g.is_empty:
      return None
    g = g.buffer(0)
    g = extract_polygonal(g)
    if g is None or g.is_empty:
      return None
    if arg1_snap_tol and arg1_snap_tol > 0:
      g2 = extract_polygonal(make_valid(set_precision(g, arg1_snap_tol)))
      if g2 is not None and not g2.is_empty:
        g = g2
    return g
  except Exception:
    try:
      return extract_polygonal(make_valid(g).buffer(0))
    except Exception:
      return None


def u_geoms(arg0_glist, arg1_snap_tol=0):
  """Unions a list of Shapely geometries safely."""
  valid = [safe_geom(g, arg1_snap_tol=arg1_snap_tol) for g in arg0_glist if g is not None]
  valid = [g for g in valid if g is not None and not g.is_empty]
  if not valid:
    return None
  try:
    return safe_geom(unary_union(valid), arg1_snap_tol=arg1_snap_tol)
  except Exception:
    acc = valid[0]
    for g in valid[1:]:
      try:
        acc = safe_geom(acc.union(g), arg1_snap_tol=arg1_snap_tol)
      except Exception:
        pass
    return acc


def weld_union(arg0_glist, arg1_tol=0.006):
  """Dissolves adjacent sub-units into a seamless polygon with zero internal hairline cracks."""
  valid = [safe_geom(g) for g in arg0_glist if g is not None]
  valid = [g for g in valid if g is not None and not g.is_empty]
  if not valid:
    return None
  if len(valid) == 1:
    return valid[0]
  try:
    expanded = [g.buffer(arg1_tol, join_style=2) for g in valid]
    merged = unary_union(expanded)
    shrunk = safe_geom(merged.buffer(-arg1_tol, join_style=2))
    return shrunk if shrunk is not None else u_geoms(valid)
  except Exception:
    return u_geoms(valid)


def clip_geom(arg0_a, arg1_b, arg2_snap_tol=0):
  """Safely intersects two Shapely geometries."""
  a = safe_geom(arg0_a, arg1_snap_tol=arg2_snap_tol)
  b = safe_geom(arg1_b, arg1_snap_tol=arg2_snap_tol)
  if a is None or b is None:
    return None
  try:
    return safe_geom(a.intersection(b), arg1_snap_tol=arg2_snap_tol)
  except Exception:
    try:
      return safe_geom(a.buffer(0).intersection(b.buffer(0)), arg1_snap_tol=arg2_snap_tol)
    except Exception:
      return None


def filter_polygons_by_bbox(arg0_geom, arg1_predicate):
  """Keeps only Polygon parts whose representative point satisfies predicate(lat, lon, poly)."""
  g = safe_geom(arg0_geom)
  if g is None:
    return None
  polys = [g] if isinstance(g, Polygon) else list(g.geoms)
  kept = []
  for p in polys:
    if p.is_empty or p.area <= 0:
      continue
    rp = p.representative_point()
    if arg1_predicate(float(rp.y), float(rp.x), p):
      kept.append(p)
  return u_geoms(kept) if kept else None


def iter_safe_raster_polys(arg0_geom):
  """Yields polygons safe for -180..+180 equirectangular rasterisation without antimeridian streaks."""
  g = safe_geom(arg0_geom, arg1_snap_tol=0)
  if g is None:
    return
  polys = [g] if isinstance(g, Polygon) else list(g.geoms)
  for p in polys:
    if p.is_empty or p.area <= 0:
      continue
    minx, miny, maxx, maxy = p.bounds
    if (maxx - minx) > 180.0:
      p360 = shp_transform(lambda x, y, z=None: ((x + 360.0) if x < 0 else x, y), p)
      p360 = safe_geom(p360, arg1_snap_tol=0)
      if p360 is None:
        continue
      east = clip_geom(p360, box(0.0, -90.0, 180.0, 90.0), arg2_snap_tol=0)
      west = clip_geom(p360, box(180.0, -90.0, 360.0, 90.0), arg2_snap_tol=0)
      if east is not None:
        for ep in ([east] if isinstance(east, Polygon) else list(east.geoms)):
          yield ep
      if west is not None:
        west180 = shp_transform(lambda x, y, z=None: (x - 360.0, y), west)
        west180 = safe_geom(west180, arg1_snap_tol=0)
        if west180 is not None:
          for wp in ([west180] if isinstance(west180, Polygon) else list(west180.geoms)):
            yield wp
    else:
      yield p


def load_geojson_features(arg0_fn):
  fp = os.path.join(HGIS_RAW, arg0_fn)
  with open(fp, "r", encoding="utf-8") as fh:
    return json.load(fh).get("features", [])


def load_geojson_by_prop(arg0_fn, arg1_prop_key, arg2_filter_fn=None):
  out = {}
  for f in load_geojson_features(arg0_fn):
    nm = str(f["properties"].get(arg1_prop_key) or "").strip()
    if not nm:
      continue
    g = safe_geom(shape(f["geometry"])) if f.get("geometry") else None
    if g is None:
      continue
    if arg2_filter_fn is not None:
      g = filter_polygons_by_bbox(g, arg2_filter_fn)
      if g is None:
        continue
    if g.area > 0.05:
      g = safe_geom(g.simplify(0.002, preserve_topology=True)) or g
    out[nm] = u_geoms([out[nm], g]) if nm in out else g
  return out


def load_geojson_union(arg0_fn, arg1_filter_fn=None):
  gs = []
  for f in load_geojson_features(arg0_fn):
    g = safe_geom(shape(f["geometry"])) if f.get("geometry") else None
    if g is None:
      continue
    if arg1_filter_fn is not None:
      g = filter_polygons_by_bbox(g, arg1_filter_fn)
    if g is not None:
      if g.area > 0.05:
        g = safe_geom(g.simplify(0.002, preserve_topology=True)) or g
      gs.append(g)
  return u_geoms(gs)


def load_kiribati_adm1_clean():
  """Partitions Kiribati strictly into Gilbert (168E..180E), Phoenix (-175.5..-169W), Line (-163..-149W)."""
  kir_all = load_geojson_union("geoboundaries_kir_adm1.geojson")
  return {
    "Gilbert Islands": filter_polygons_by_bbox(kir_all, lambda lat, lon, p: 168.0 <= lon <= 180.0),
    "Phoenix Islands": filter_polygons_by_bbox(kir_all, lambda lat, lon, p: -175.5 <= lon <= -169.0),
    "Line Islands": filter_polygons_by_bbox(kir_all, lambda lat, lon, p: -163.0 <= lon <= -149.0),
  }


def build_nz_colonial_provinces(arg0_nzl_adm2):
  """Deterministically dissolves 1853-1988 New Zealand Provinces / Provincial Districts from NZ ADM2."""
  prov_buckets = defaultdict(list)
  for nm, g in arg0_nzl_adm2.items():
    low = nm.lower()
    rp = g.representative_point()
    lat = float(rp.y)
    if "chatham" in low:
      p = "chatham_islands"
    elif "area outside" in low:
      p = "auckland_province"
    elif any(k in low for k in (
      "far north", "whangarei", "kaipara", "thames", "hauraki", "waikato",
      "matamata", "hamilton", "waipa", "torohanga", "waitomo", "taupo",
      "bay of plenty", "tauranga", "rotorua", "whakatane", "kawerau",
      "tiki", "gisborne", "local board",
    )):
      p = "auckland_province"
    elif any(k in low for k in ("new plymouth", "stratford", "south taranaki")):
      p = "taranaki_province"
    elif any(k in low for k in ("wairoa", "hastings", "napier", "hawke")):
      p = "hawkes_bay_province"
    elif any(k in low for k in (
      "ruapehu", "whanganui", "rangitikei", "manawatu", "palmerston",
      "tararua", "horowhenua", "kapiti", "porirua", "hutt", "wellington",
      "masterton", "carterton", "wairarapa",
    )):
      p = "wellington_province"
    elif any(k in low for k in ("tasman", "nelson", "buller")):
      p = "nelson_province"
    elif any(k in low for k in ("marlborough", "kaikoura")):
      p = "marlborough_province"
    elif any(k in low for k in ("grey", "westland")):
      p = "westland_province"
    elif any(k in low for k in (
      "hurunui", "waimakariri", "christchurch", "selwyn", "ashburton",
      "timaru", "mackenzie", "waimate",
    )):
      p = "canterbury_province"
    elif any(k in low for k in ("waitaki", "central otago", "queenstown", "dunedin", "clutha")):
      p = "otago_province"
    elif any(k in low for k in ("southland", "gore", "invercargill")):
      p = "southland_province"
    else:
      if lat > -38.8:
        p = "auckland_province"
      elif lat > -41.6:
        p = "wellington_province"
      elif lat > -44.6:
        p = "canterbury_province"
      else:
        p = "otago_province"
    prov_buckets[p].append(g)
  return {k: weld_union(gs, arg1_tol=0.005) for k, gs in prov_buckets.items()}


def parse_year_opt(arg0_s, arg1_default_yr):
  if arg0_s is None:
    return arg1_default_yr
  m = re.match(r"^(-?\d{1,4})", str(arg0_s).strip())
  return int(m.group(1)) if m else arg1_default_yr


def interp_series(arg0_series_dict, arg1_target_yr, arg2_allow_extrap=True):
  """Log-linear interpolation across attested census points; conservative capped extrapolation at upper edge."""
  if not arg0_series_dict:
    return None
  pts = sorted([
    (int(k), float(v)) for k, v in arg0_series_dict.items()
    if str(k).lstrip("-").isdigit() and v is not None and float(v) >= 0
  ])
  if not pts:
    return None
  if arg1_target_yr < pts[0][0]:
    return None
  if arg1_target_yr == pts[0][0]:
    return pts[0][1]
  if arg1_target_yr <= pts[-1][0]:
    for i in range(len(pts) - 1):
      y0, v0 = pts[i]
      y1, v1 = pts[i + 1]
      if y0 <= arg1_target_yr <= y1:
        if y1 == y0:
          return v0
        t = (arg1_target_yr - y0) / float(y1 - y0)
        if v0 > 0 and v1 > 0:
          return math.exp((1.0 - t) * math.log(v0) + t * math.log(v1))
        return v0 + t * (v1 - v0)
  if not arg2_allow_extrap:
    return None
  # Conservative extrapolation beyond last census (<= 10 years max, capped annual growth -1%..+2.2%)
  last_y, last_v = pts[-1]
  dt = arg1_target_yr - last_y
  if dt > 15:
    return None
  if len(pts) >= 2 and pts[-2][1] > 0 and last_v > 0:
    span = max(1, last_y - pts[-2][0])
    rate = math.log(last_v / pts[-2][1]) / float(span)
    rate = max(-0.01, min(0.022, rate))
  else:
    rate = 0.008
  return last_v * math.exp(rate * dt)


def clean_ohm_latin_name(arg0_name, arg1_en_name=""):
  """Ensures strictly Latin-script contemporaneous English/local transliteration for OHM names."""
  nm = str(arg0_name or "").strip()
  en = str(arg1_en_name or "").strip()
  if "تدوري" in nm:
    return "Sultanate of Tidore"
  if "南洋群島" in nm:
    return "South Seas Mandate"
  if "日本のドイツ植民地" in nm:
    return "Japanese Occupation of German Pacific Colonies"
  if re.search(r"[\u0600-\u06FF\u0400-\u04FF\u4E00-\u9FFF\u3040-\u30FF\uAC00-\uD7AF]", nm):
    if en and not re.search(r"[\u0600-\u06FF\u0400-\u04FF\u4E00-\u9FFF\u3040-\u30FF\uAC00-\uD7AF]", en):
      return vsu.sanitize_latin_name(en)
    return "Unknown Polity"
  return vsu.sanitize_latin_name(nm)


def load_abs_310104_erp():
  """Reads ABS Cat. 3101.0 Table 4 December/March ERP (1981..2026) for Australian States/Territories."""
  fp = os.path.join(HGIS_RAW, "abs_310104_erp_states_territories_1981_2026.xlsx")
  wb = openpyxl.load_workbook(fp, data_only=True, read_only=True)
  ws = wb["Data1"]
  rows = list(ws.iter_rows(values_only=True))
  headers = rows[0]
  col_map = {}
  target_states = (
    "New South Wales", "Victoria", "Queensland", "South Australia",
    "Western Australia", "Tasmania", "Northern Territory", "Australian Capital Territory",
  )
  for idx, h in enumerate(headers):
    if not h:
      continue
    hs = str(h)
    if ";  Persons ;" in hs:
      for st in target_states:
        if f";  {st} ;" in hs:
          col_map[st] = idx
  out = defaultdict(dict)
  for r in rows[10:]:
    dt = r[0]
    if not hasattr(dt, "year"):
      continue
    y = int(dt.year)
    m = int(dt.month)
    # Use December stock-close for 1981..2025, and March 2026 ERP for 2026
    if (y <= 2025 and m == 12) or (y == 2026 and m == 3):
      for st, idx in col_map.items():
        val = r[idx]
        if val is not None and float(val) > 0:
          out[st][y] = float(val)
  return dict(out)


def load_all_sources():
  print("[1] Loading AUSTRAL HGIS layers & verbatim enumerations...", flush=True)
  S = {}

  dm_rgb = np.asarray(Image.open(DOMAIN_MASK_PNG).convert("RGBA"), dtype=np.uint8)
  S["domain_mask"] = (dm_rgb[:, :, 3] > 0) & (dm_rgb[:, :, :3].sum(axis=2) > 0)
  la_raw = np.asarray(Image.open(LAND_AREA_PNG).convert("RGBA"), dtype=np.uint8)
  S["land_area"] = la_raw.reshape(-1, 4).copy().view(">u4").reshape(la_raw.shape[:2])

  def load_cache(fn):
    with open(os.path.join(PARSED_DIR, fn), "r", encoding="utf-8") as fh:
      obj = json.load(fh)
    out = {}
    for yk, recs in obj.items():
      if yk == "_metadata" or not isinstance(recs, list):
        continue
      fl = []
      for r in recs:
        g = safe_geom(shape(r["geometry"]), arg1_snap_tol=0) if r.get("geometry") else None
        if g is not None:
          fl.append({"id": r.get("id", ""), "name": r.get("name") or r.get("cntry_name") or "Unknown", "geom": g})
      out[int(yk)] = fl
    return out

  S["atlas_defacto"] = load_cache("atlas_defacto_austral_cache.json")
  S["cshapes"] = load_cache("cshapes_austral_cache.json")

  # OHM historical boundaries (with strict Latin transliteration)
  ohm_all = []
  for fn in ("ohm_australia.geojson", "ohm_new_zealand.geojson", "ohm_pacific_melanesia.geojson"):
    for f in load_geojson_features(fn):
      p = f["properties"]
      g = safe_geom(shape(f["geometry"]), arg1_snap_tol=0) if f.get("geometry") else None
      if g is None:
        continue
      nm = clean_ohm_latin_name(p.get("name"), p.get("name:en"))
      if not nm or "nederlands-indi" in nm.lower():
        continue
      y0 = parse_year_opt(p.get("start_date"), 1700)
      y1 = parse_year_opt(p.get("end_date"), 2026)
      lvl = int(p.get("admin_level") or 2) if str(p.get("admin_level") or "").isdigit() else 2
      ohm_all.append({"name": nm, "y0": y0, "y1": y1, "lvl": lvl, "geom": g})
  S["ohm"] = ohm_all

  # Official modern Admin-1 / Admin-2 vectors
  aus_raw = load_geojson_by_prop("geoboundaries_aus_adm1.geojson", "shapeName", arg2_filter_fn=lambda lat, lon, p: lon >= 110.0 and lat >= -46.0)
  other_t = aus_raw.get("Other Territories")
  norfolk_g = filter_polygons_by_bbox(other_t, lambda lat, lon, p: lon > 165.0) if other_t else None
  jervis_g = filter_polygons_by_bbox(other_t, lambda lat, lon, p: 149.5 < lon < 152.0) if other_t else None
  qld_g = aus_raw.get("Queensland")
  sa_raw = aus_raw.get("South Australia")
  nt_raw = aus_raw.get("Northern Territory")
  sa_clean = safe_geom(sa_raw.difference(qld_g)) if (sa_raw is not None and qld_g is not None) else sa_raw
  nt_clean = safe_geom(nt_raw.difference(qld_g)) if (nt_raw is not None and qld_g is not None) else nt_raw
  S["aus_adm1"] = {
    "New South Wales": u_geoms([aus_raw.get("New South Wales"), jervis_g]),
    "Victoria": aus_raw.get("Victoria"),
    "Queensland": qld_g,
    "South Australia": sa_clean or sa_raw,
    "Western Australia": aus_raw.get("Western Australia"),
    "Tasmania": aus_raw.get("Tasmania"),
    "Northern Territory": nt_clean or nt_raw,
    "Australian Capital Territory": aus_raw.get("Australian Capital Territory"),
    "Norfolk Island": norfolk_g,
  }
  S["aus_full"] = u_geoms(list(S["aus_adm1"].values()))
  S["nzl_adm1"] = load_geojson_by_prop("geoboundaries_nzl_adm1.geojson", "shapeName")
  S["nzl_adm2"] = load_geojson_by_prop("geoboundaries_nzl_adm2.geojson", "shapeName")
  S["nz_provs"] = build_nz_colonial_provinces(S["nzl_adm2"])
  S["nzl_full"] = weld_union(list(S["nzl_adm1"].values()), arg1_tol=0.008)

  S["png_adm1"] = load_geojson_by_prop("hdx_codab_png_adm1.geojson", "adm1_name")
  S["idn_papua_6"] = {
    k: clip_geom(g, box(129.5, -11.3, 141.1, 1.5))
    for k, g in load_geojson_by_prop(
      "bps_idn_papua_6provinces_2022_adm1.geojson", "PROVINSI",
      arg2_filter_fn=lambda lat, lon, p: lon >= 129.35 and -9.5 <= lat <= 1.0,
    ).items()
  }
  S["idn_papua_2"] = {
    k: clip_geom(g, box(129.5, -11.3, 141.1, 1.5))
    for k, g in load_geojson_by_prop(
      "geoboundaries_idn_papua_adm1.geojson", "shapeName",
      arg2_filter_fn=lambda lat, lon, p: lon >= 129.35 and -9.5 <= lat <= 1.0,
    ).items()
  }
  S["idn_papua_full"] = weld_union(list(S["idn_papua_6"].values()), arg1_tol=0.012)

  # Build 1955 Dutch NNG 6 Afdelingen from BPS 42 kabupaten/kota
  papua_adm2 = load_geojson_by_prop(
    "bps_idn_papua_6provinces_2022_adm2.geojson", "WADMKK",
    arg2_filter_fn=lambda lat, lon, p: lon >= 129.35 and -9.5 <= lat <= 1.0,
  )
  afd_map = {
    "Hollandia": ["Jayapura", "Kota Jayapura", "Keerom", "Sarmi", "Mamberamo Raya"],
    "Geelvinkbaai": ["Biak Numfor", "Supiori", "Kepulauan Yapen", "Waropen", "Nabire"],
    "Centraal Nieuw-Guinea": [
      "Paniai", "Deiyai", "Dogiyai", "Intan Jaya", "Puncak", "Puncak Jaya",
      "Jayawijaya", "Lanny Jaya", "Tolikara", "Mamberamo Tengah", "Yalimo",
      "Nduga", "Yahukimo", "Pegunungan Bintang",
    ],
    "Zuid Nieuw-Guinea": ["Merauke", "Boven Digoel", "Mappi", "Asmat"],
    "Fak-Fak": ["Fak Fak", "Kaimana", "Mimika"],
    "West Nieuw-Guinea": [
      "Sorong", "Kota Sorong", "Raja Ampat", "Sorong Selatan", "Maybrat",
      "Tambrauw", "Manokwari", "Manokwari Selatan", "Pegunungan Arfak",
      "Teluk Bintuni", "Teluk Wondama",
    ],
  }
  S["nng_afdelingen"] = {}
  for afd_name, kabs in afd_map.items():
    gs = [clip_geom(papua_adm2[k], box(129.5, -11.3, 141.1, 1.5)) for k in kabs if k in papua_adm2]
    if gs:
      S["nng_afdelingen"][afd_name] = weld_union(gs, arg1_tol=0.012)

  fji_adm2 = load_geojson_by_prop("geoboundaries_fji_adm2.geojson", "shapeName")
  fji_div_map = {
    "Central": ["Naitasiri", "Namosi", "Rewa", "Serua", "Tailevu"],
    "Western": ["Ba", "Nadroga-Navosa", "Ra"],
    "Northern": ["Bua", "Cakaudrove", "Macuata"],
    "Eastern": ["Kadavu", "Lau", "Lomaiviti"],
    "Rotuma": ["Rotuma"],
  }
  S["fji_adm1"] = {div: u_geoms([fji_adm2.get(p) for p in ps]) for div, ps in fji_div_map.items()}
  S["fji_adm2"] = fji_adm2
  S["fji_full"] = u_geoms(list(S["fji_adm1"].values()))
  S["slb_adm1"] = load_geojson_by_prop("geoboundaries_slb_adm1.geojson", "shapeName")
  S["vut_adm1"] = load_geojson_by_prop("hdx_codab_vut_adm1.geojson", "adm1_name")
  S["ncl_adm1"] = load_geojson_by_prop("gadm41_ncl_adm1.geojson", "NAME_1")
  S["fsm_adm1"] = load_geojson_by_prop("geoboundaries_fsm_adm1.geojson", "shapeName")
  S["kir_adm1"] = load_kiribati_adm1_clean()
  S["ton_adm1"] = load_geojson_by_prop("geoboundaries_ton_adm1.geojson", "shapeName")
  S["pyf_adm1"] = load_geojson_by_prop("gadm41_pyf_adm1.geojson", "NAME_1")
  S["wsm_adm1"] = load_geojson_by_prop("geoboundaries_wsm_adm1.geojson", "shapeName", arg2_filter_fn=lambda lat, lon, p: lon <= -171.25)
  S["wsm_savaii"] = u_geoms([
    g for k, g in S["wsm_adm1"].items()
    if any(t in k.lower() for t in ("fa'asalele", "gaga'emauga", "gaga'ifomauga", "palauli", "satupa", "vaisigano"))
  ])
  S["wsm_upolu"] = u_geoms([
    g for k, g in S["wsm_adm1"].items()
    if not any(t in k.lower() for t in ("fa'asalele", "gaga'emauga", "gaga'ifomauga", "palauli", "satupa", "vaisigano"))
  ])
  S["mhl_full"] = load_geojson_union("geoboundaries_mhl_adm1.geojson")
  S["plw_full"] = load_geojson_union("geoboundaries_plw_adm1.geojson")
  S["gum_full"] = load_geojson_union("gadm41_gum_adm1.geojson")
  S["mnp_full"] = load_geojson_union("uscensus_mnp_adm1_municipalities.geojson", arg1_filter_fn=lambda lat, lon, p: lat <= 21.0)
  S["nru_full"] = load_geojson_union("geoboundaries_nru_adm1.geojson")
  S["wsm_full"] = u_geoms(list(S["wsm_adm1"].values()))
  S["cok_full"] = load_geojson_union("gadm41_cok_adm1.geojson")
  S["tuv_full"] = load_geojson_union("geoboundaries_tuv_adm1.geojson")
  S["niu_full"] = load_geojson_union("geoboundaries_niu_adm1.geojson")
  S["tkl_full"] = load_geojson_union("gadm41_tkl_adm1.geojson")
  S["wlf_full"] = load_geojson_union("gadm41_wlf_adm1.geojson")
  S["pcn_full"] = load_geojson_union("geoboundaries_pcn_adm0.geojson")
  S["rapanui_full"] = load_geojson_union("geoboundaries_chl_rapanui_adm2.geojson")

  # Traced historical plate GeoJSONs & pre-colonial academic datasets
  def load_traced_map(fn):
    p = os.path.join(PARSED_DIR, fn)
    with open(p, "r", encoding="utf-8") as fh:
      fc = json.load(fh)
    out = {}
    for feat in fc.get("features", []):
      nm = feat.get("properties", {}).get("name") or feat.get("properties", {}).get("code")
      g = safe_geom(shape(feat["geometry"]), arg1_snap_tol=0) if feat.get("geometry") else None
      if nm and g is not None:
        out[nm] = g
    return out

  S["traced_aus_1836"] = load_traced_map("traced_aus_1836.geojson")
  S["traced_aus_1859"] = load_traced_map("traced_aus_1859.geojson")
  S["traced_nz_1852"] = load_traced_map("traced_nz_provinces_1852.geojson")
  S["traced_nz_1861"] = load_traced_map("traced_nz_provinces_1861.geojson")
  S["traced_nz_1873"] = load_traced_map("traced_nz_provinces_1873.geojson")

  with open(os.path.join(PARSED_DIR, "traced_nz_maori_rohe_1800.geojson"), "r", encoding="utf-8") as fh:
    rohe_fc = json.load(fh)
  S["maori_rohe_1800"] = [
    {
      "code": f["properties"]["code"],
      "name": f["properties"]["name"],
      "population": {int(k): float(v) for k, v in f["properties"].get("population", {}).items()},
      "geom": safe_geom(shape(f["geometry"]), arg1_snap_tol=0),
    }
    for f in rohe_fc.get("features", [])
    if f.get("geometry")
  ]

  with open(os.path.join(AUSTRAL_DIR, "1.precolonial", "4.precolonial_polynesia", "precolonial_polynesia.json5"), "r", encoding="utf-8") as fh:
    pre_poly_raw = json5.load(fh)
  S["pre_poly"] = {
    r["id"]: {int(k): float(v) for k, v in r.get("population", {}).items()}
    for r in pre_poly_raw.get("regions", [])
  }
  with open(os.path.join(AUSTRAL_DIR, "1.precolonial", "3.precolonial_melanesia_micro", "precolonial_melanesia_micro.json5"), "r", encoding="utf-8") as fh:
    pre_mel_raw = json5.load(fh)
  S["pre_mel"] = {
    r["id"]: {int(k): float(v) for k, v in r.get("population", {}).items()}
    for r in pre_mel_raw.get("regions", [])
  }

  # Sub-archipelago pre-colonial splits for Society Islands, Marquesas, Mangareva, Samoa itumalo
  pyf = S["pyf_adm1"]
  idv = pyf.get("ÎlesduVent")
  isv = pyf.get("ÎlesSous-le-Vent")
  mrq = pyf.get("ÎlesMarquises")
  tgb = pyf.get("ÎlesTuamotu-Gambier")
  S["pyf_sub"] = {
    "tahiti_nui": clip_geom(idv, box(-149.70, -17.64, -149.00, -17.30)),
    "tahiti_teva": clip_geom(idv, box(-149.70, -18.10, -148.90, -17.64)),
    "moorea": clip_geom(idv, box(-150.20, -17.80, -149.70, -17.30)),
    "raiatea_tahaa": clip_geom(isv, box(-151.65, -17.15, -151.15, -16.40)),
    "huahine_borabora": u_geoms([
      clip_geom(isv, box(-151.15, -17.15, -150.80, -16.40)),
      clip_geom(isv, box(-152.50, -17.15, -151.65, -16.20)),
    ]),
    "nuku_hiva": clip_geom(mrq, box(-141.00, -9.40, -139.20, -7.80)),
    "hiva_oa": clip_geom(mrq, box(-140.00, -10.80, -138.20, -9.40)),
    "mangareva": clip_geom(tgb, box(-135.60, -23.60, -134.50, -22.80)),
  }
  S["wsm_itumalo"] = {
    "atua": u_geoms([S["wsm_adm1"].get("Atua"), S["wsm_adm1"].get("Va'a-o-Fonoti")]),
    "tuamasaga": S["wsm_adm1"].get("Tuamasaga"),
    "aana": u_geoms([S["wsm_adm1"].get("A'ana"), S["wsm_adm1"].get("Aiga-i-le-Tai")]),
    "savaii": S["wsm_savaii"],
  }

  # Load primary enumerations
  with open(os.path.join(HGIS_RAW, "aus_nz_subadmin_enumerations.json"), "r", encoding="utf-8") as fh:
    S["aus_nz_enum"] = json.load(fh)
  with open(os.path.join(HGIS_RAW, "pacific_ng_subadmin_enumerations.json"), "r", encoding="utf-8") as fh:
    S["pac_enum"] = json.load(fh)
  abs_erp_2026 = load_abs_310104_erp()

  # Australia annual series (1788..2026) combining ABS HPDC1 + ABS 310104 + pre-1961 Smith (1980) Indigenous baseline
  # Note: ABS Cat. 3105.0.65.001 HPDC1 Table 1 includes Aboriginal & Torres Strait Islander peoples from 1961 onwards.
  aus_ann = S["aus_nz_enum"]["australia"]["colonial_and_state_annual_31dec_1788_2025"]["series_by_year"]
  aus_ind = S["aus_nz_enum"]["australia"]["indigenous_minimum_estimates_1788_1971_smith1980"]["series_by_year"]
  aus_series = defaultdict(dict)
  for st in (
    "New South Wales", "Victoria", "Queensland", "South Australia",
    "Western Australia", "Tasmania", "Northern Territory", "Australian Capital Territory",
  ):
    ind_ts = {int(y): float(d.get(st, 0) or 0) for y, d in aus_ind.items()}
    for y_s, d in aus_ann.items():
      y = int(y_s)
      base_v = float(d.get(st, 0) or 0)
      ind_add = (interp_series(ind_ts, y, arg2_allow_extrap=False) or 0.0) if (y <= 1960 and ind_ts) else 0.0
      tot = base_v + ind_add
      if tot > 0:
        aus_series[st][y] = tot
    for y, v in abs_erp_2026.get(st, {}).items():
      aus_series[st][y] = v
  aus_series["Norfolk Island"] = {1790: 524, 1856: 194, 1901: 827, 1961: 844, 2001: 2601, 2021: 2188, 2026: 2230}
  S["aus_series"] = dict(aus_series)

  # New Zealand Provincial Districts (1851..1988) combining non-Maori + Maori censuses + 1901-1986 totals
  nz_p_nm = S["aus_nz_enum"]["new_zealand"]["provincial_non_maori_censuses_1851_1921"]["series_by_year"]
  nz_p_tot = S["aus_nz_enum"]["new_zealand"]["provincial_districts_total_incl_maori_1901_1951"]["series_by_year"]
  nz_sa = S["aus_nz_enum"]["new_zealand"]["statistical_areas_1961_1976"]["series_by_year"]
  nz_lgr = S["aus_nz_enum"]["new_zealand"]["local_government_regions_1981_1986"]["series_by_year"]
  maori_1858 = {
    "Auckland": 38269, "Taranaki": 3015, "Hawke's Bay": 4500, "Wellington": 7272,
    "Nelson": 1120, "Marlborough": 400, "Westland": 150, "Canterbury": 638,
    "Otago": 525, "Southland": 200, "Chatham Islands": 510,
  }
  # Apportion combined 1874, 1878, 1881 "Otago (incl. Southland)" across Otago vs Southland using 1871 & 1891 Census shares
  sh_71 = float(nz_p_nm["1871"]["Southland"]) / max(1.0, float(nz_p_nm["1871"]["Otago"]) + float(nz_p_nm["1871"]["Southland"]))
  sh_91 = float(nz_p_nm["1891"]["Otago (Southland portion)"]) / max(1.0, float(nz_p_nm["1891"]["Otago (Otago portion)"]) + float(nz_p_nm["1891"]["Otago (Southland portion)"]))
  nz_prov_series = defaultdict(dict)
  for y_s, d in nz_p_nm.items():
    if not str(y_s).isdigit():
      continue
    y = int(y_s)
    if y > 1900:
      continue
    for pnm, m58 in maori_1858.items():
      v = float(d.get(pnm, 0) or 0)
      if v == 0 and pnm in ("Otago", "Southland"):
        if "Otago (Otago portion)" in d or "Otago (Southland portion)" in d:
          v = float(d.get("Otago (Otago portion)" if pnm == "Otago" else "Otago (Southland portion)", 0) or 0)
        elif "Otago (incl. Southland)" in d:
          comb = float(d.get("Otago (incl. Southland)", 0) or 0)
          t_sh = max(0.0, min(1.0, (y - 1871) / 20.0))
          sh_s = sh_71 + t_sh * (sh_91 - sh_71)
          v = comb * (sh_s if pnm == "Southland" else (1.0 - sh_s))
      m_est = m58 * (0.76 if y >= 1891 else (0.84 if y >= 1874 else 1.0))
      if v + m_est > 0:
        nz_prov_series[pnm][y] = v + m_est
  for y_s, d in nz_p_tot.items():
    m_yr = re.match(r"^(\d{4})", str(y_s))
    if not m_yr:
      continue
    y = int(m_yr.group(1))
    for k, v in d.items():
      if k == "Total" or not v:
        continue
      if "Southland" in k:
        nz_prov_series["Southland"][y] = float(v)
      elif "Otago" in k:
        nz_prov_series["Otago"][y] = float(v)
      elif k in maori_1858:
        nz_prov_series[k][y] = float(v)
  # Bridge 1961..1976 Statistical Areas onto the 10 Provincial Districts cleanly
  for y_s, d in nz_sa.items():
    y = int(y_s)
    nz_prov_series["Auckland"][y] = (
      float(d.get("Northland", 0)) + float(d.get("Central Auckland", 0))
      + float(d.get("South Auckland - Bay of Plenty", 0)) + 0.7 * float(d.get("East Coast", 0))
    )
    nz_prov_series["Hawke's Bay"][y] = float(d.get("Hawke's Bay", 0)) + 0.3 * float(d.get("East Coast", 0))
    for k in ("Taranaki", "Wellington", "Marlborough", "Nelson", "Westland", "Canterbury", "Otago", "Southland"):
      nz_prov_series[k][y] = float(d.get(k, 0))
  # Bridge 1981..1986 Local Government Regions onto the 10 Provincial Districts
  for y_s, d in nz_lgr.items():
    y = int(y_s)
    nz_prov_series["Auckland"][y] = (
      float(d.get("Northland", 0)) + float(d.get("Auckland", 0)) + float(d.get("Thames Valley", 0))
      + float(d.get("Bay of Plenty", 0)) + float(d.get("Waikato", 0)) + float(d.get("Tongariro", 0))
      + 0.7 * float(d.get("East Cape", 0))
    )
    nz_prov_series["Hawke's Bay"][y] = float(d.get("Hawke's Bay", 0)) + 0.3 * float(d.get("East Cape", 0))
    nz_prov_series["Taranaki"][y] = float(d.get("Taranaki", 0))
    nz_prov_series["Wellington"][y] = (
      float(d.get("Wanganui", 0)) + float(d.get("Manawatu", 0)) + float(d.get("Horowhenua", 0))
      + float(d.get("Wellington", 0)) + float(d.get("Wairarapa", 0))
    )
    nz_prov_series["Nelson"][y] = float(d.get("Nelson Bays", 0))
    nz_prov_series["Marlborough"][y] = float(d.get("Marlborough", 0))
    nz_prov_series["Westland"][y] = float(d.get("West Coast", 0))
    nz_prov_series["Canterbury"][y] = float(d.get("Canterbury", 0)) + float(d.get("Aorangi", 0))
    nz_prov_series["Otago"][y] = float(d.get("Coastal-North Otago", 0)) + float(d.get("Clutha-Central Otago", 0))
    nz_prov_series["Southland"][y] = float(d.get("Southland", 0))
  nz_prov_series["Chatham Islands"].update({1858: 595, 1881: 242, 1901: 420, 1926: 562, 1951: 471, 1986: 750})
  S["nz_prov_series"] = dict(nz_prov_series)

  # New Zealand 16 Regional Councils + Chatham Islands (1989..2026)
  nz_reg_91 = S["aus_nz_enum"]["new_zealand"]["regional_councils_1991_2023"]["series_by_year"]
  nz_name_map = {
    "Northland Region": "Northland", "Auckland Region": "Auckland", "Waikato Region": "Waikato",
    "Bay of Plenty Region": "Bay of Plenty", "Gisborne Region": "Gisborne", "Hawke's Bay Region": "Hawke's Bay",
    "Taranaki Region": "Taranaki", "Manawatu-Wanganui Region": "Manawatū-Whanganui", "Wellington Region": "Wellington",
    "West Coast Region": "West Coast", "Canterbury Region": "Canterbury", "Otago Region": "Otago",
    "Southland Region": "Southland", "Tasman Region": "Tasman", "Nelson Region": "Nelson",
    "Marlborough Region": "Marlborough", "Chatham Islands Territory": "Area Outside",
  }
  nz_reg_series = defaultdict(dict)
  for rname, ek in nz_name_map.items():
    for y_s, d in nz_reg_91.items():
      if ek in d and d[ek]:
        nz_reg_series[rname][int(y_s)] = float(d[ek])
      elif ek == "Area Outside" and "Area Outside Region" in d and d["Area Outside Region"]:
        nz_reg_series[rname][int(y_s)] = float(d["Area Outside Region"])
    if 1991 in nz_reg_series[rname]:
      nz_reg_series[rname][1989] = round(nz_reg_series[rname][1991] * ((3307084.0 / 3373926.0) ** (2.0 / 5.0)))
  S["nz_reg_series"] = dict(nz_reg_series)

  return S


def get_boundary_regime_key(arg0_yr):
  """Maps each non-skipped HYDE year (1000..2026) to its exact boundary/admin transition regime."""
  y = int(arg0_yr)
  if y <= 1780:
    return y  # Each 100y/10y window (1000..1780) uses exact contemporaneous atlas/OHM polities
  if y <= 1800:
    return 1800  # NSW >=135E incl. VDL (1788-1802), Tidore Bird's Head/Raja Ampat
  if y <= 1820:
    return 1810  # NSW >=135E + VDL dependency (1803-1825), Tidore
  if y == 1830:
    return 1830  # NSW >=129E, VDL (1825+), WA (1829+), Tidore Dutch vassal sphere (1828+)
  if y <= 1850:
    return y     # 1840: NZ Waitangi/NSW dep; 1850: NZ Crown Colony & French Protectorate Tahiti (1842+)
  if y <= 1910:
    return y     # 1860, 1870, 1880, 1890, 1900 (BSIP 1893, German Micronesia 1899, German Samoa 1900), 1910
  if y <= 1940:
    return 1920  # AUS 8 States/Territories (NT & ACT 1911+), Territory of New Guinea (1920+), Nan'yo-cho (1914-44)
  if y <= 1954:
    return 1950  # TTPI (1947+), TPNG (1949+), Netherlands New Guinea (1949+)
  if y == 1955:
    return 1955  # Netherlands New Guinea 6 Afdelingen (1955-62); Tonga unified (<=1955)
  if y <= 1959:
    return 1956  # Tonga 5 Divisions (1956+); Fiji still unified Colony (<=1959)
  if y <= 1962:
    return 1960  # Fiji 4 Divisions + Rotuma (1960+); NNG 6 Afdelingen (<=1962)
  if y <= 1974:
    return 1963  # West Irian / Irian Jaya unified (1963-2002), TPNG, Fiji 4 Divs + Rotuma
  if y <= 1976:
    return 1975  # Independent PNG 20 Provinces (1975+), TTPI Ponape incl. Kosrae (<=1976), BSIP (<=1977)
  if y == 1977:
    return 1977  # FSM Kosrae separated from Pohnpei (1977+); BSIP (<=1977)
  if y <= 1979:
    return 1978  # Independent Solomon Islands 8 Provinces + Honiara (1978+); New Hebrides (<=1979)
  if y == 1980:
    return 1980  # Independent Vanuatu 6 Provinces (1980+); Western Samoa unified (<=1980)
  if y <= 1988:
    return 1981  # Samoa Upolu & Savai'i (1981+); NZ Provincial Districts (<=1988)
  if y == 1989:
    return 1989  # NZ 16 Regional Councils (1989+), NCL 3 Provinces (1989+), Kiribati unified
  if y <= 1994:
    return 1990  # Kiribati 3 Island Groups (1990+)
  if y == 1995:
    return 1995  # Solomons 9 Provinces + Honiara (1995+), Fiji 4 Divisions + Rotuma
  if y <= 2002:
    return 1996  # Fiji 14 Provinces + Rotuma (1996+)
  if y <= 2011:
    return 2003  # Indonesian Papua 2 Provinces (Papua & Papua Barat, 2003-2021)
  if y <= 2021:
    return 2012  # PNG 22 Provinces (Hela & Jiwaka split May 2012)
  return 2022    # Indonesian Papua 6 Provinces (BPS 2022+)


def nearest_key(arg0_d, arg1_yr):
  ks = [k for k in arg0_d.keys() if k <= arg1_yr]
  if not ks:
    return None
  return max(ks)


def build_regime_units(arg0_reg_yr, arg1_S):
  """Constructs strictly non-anachronistic sub-administrative units for regime `arg0_reg_yr`."""
  reg_yr = int(arg0_reg_yr)
  S = arg1_S
  units = []
  uid_counter = [0]

  def add_unit(
    code, name, country, geom, series_dict, source, source_year,
    border_source="primary_hgis", priority=5.0,
    is_island=False, is_city_state=False, is_survey_border=False,
    historically_invariant_border=False, is_recognised_tribal_polity=False,
    allow_extrap=True,
  ):
    g = safe_geom(geom, arg1_snap_tol=0)
    if g is None:
      return
    uid_counter[0] += 1
    sd = {int(k): float(v) for k, v in (series_dict or {}).items() if str(k).lstrip("-").isdigit() and v is not None}
    units.append({
      "id": uid_counter[0],
      "code": code,
      "name": vsu.sanitize_latin_name(name),
      "country": country,
      "geom": g,
      "series_dict": sd,
      "source": source,
      "source_year": int(source_year),
      "border_source": border_source,
      "priority": float(priority),
      "is_island": bool(is_island),
      "is_city_state": bool(is_city_state),
      "is_survey_border": bool(is_survey_border),
      "historically_invariant_border": bool(historically_invariant_border),
      "is_recognised_tribal_polity": bool(is_recognised_tribal_polity),
      "allow_extrap": bool(allow_extrap),
    })

  def scale_ser(base_ser, factor, extra=None):
    out = {int(yk): round(float(yv) * float(factor)) for yk, yv in (base_ser or {}).items()}
    if extra:
      for ek, ev in extra.items():
        out.setdefault(int(ek), round(float(ev)))
    return out

  # =========================================================================
  # PRE-1788 EPOCH (1000..1780): Attested Polynesian/Micronesian/Fijian/Maori/Tidore Polities
  # Zero polygons in pre-1788 Australia, pre-1400 NZ, or pre-1880 interior NG.
  # =========================================================================
  if reg_yr <= 1780:
    pre_p = S["pre_poly"]
    pre_m = S["pre_mel"]
    ton_s = pre_p["tonga"]
    sam_s = pre_p["samoa_wallis_futuna"]
    soc_s = pre_p["society_islands"]
    mrq_s = pre_p["marquesas_islands"]
    tgb_s = pre_p["tuamotu_gambier"]
    ckn_s = pre_p["cook_islands_niue"]
    rpn_s = pre_p["rapa_nui_pitcairn"]
    fji_s = pre_m["fiji_rotuma"]
    ce_mic_s = pre_m["central_eastern_carolines"]
    w_mic_s = pre_m["western_carolines_palau_yap"]
    mar_s = pre_m["mariana_islands"]

    # 1. Tonga Chiefdoms (1000..1780): core Tu'i Tonga seat + island tributaries
    ton_a1 = S["ton_adm1"]
    ton_tt = u_geoms([ton_a1.get("Tongatapu"), ton_a1.get("'Eua")])
    if reg_yr < 1200:
      ton_defs = [
        ("TON_TT", "Tongatapu & 'Eua (Tu'i Tonga Core)", ton_tt, 0.61),
        ("TON_HP", "Ha'apai Chiefdom", ton_a1.get("Ha'apai"), 0.20),
        ("TON_VV", "Vava'u Chiefdom", ton_a1.get("Vava'u"), 0.19),
      ]
    else:
      ton_defs = [
        ("TON_TT", "Tongatapu & 'Eua (Tu'i Tonga Core)", ton_tt, 0.58),
        ("TON_HP", "Ha'apai Chiefdom", ton_a1.get("Ha'apai"), 0.19),
        ("TON_VV", "Vava'u Chiefdom", ton_a1.get("Vava'u"), 0.18),
        ("TON_NI", "Niuas (Niuatoputapu & Niuafo'ou)", ton_a1.get("Niuas"), 0.05),
      ]
    for code, nm, g, sh in ton_defs:
      add_unit(code, nm, "TO", g, scale_ser(ton_s, sh), "campbell_tui_tonga_precolonial_polynesia", reg_yr, is_island=True, historically_invariant_border=True)

    # 2. Independent Samoa Itumalo (Tumua ma Pule confederacies, 1000..1780)
    wsm_i = S["wsm_itumalo"]
    for code, nm, g, sh in [
      ("WSM_ATUA", "Atua Itumalo (Upolu)", wsm_i["atua"], 0.21),
      ("WSM_TUAM", "Tuamasaga Itumalo (Upolu)", wsm_i["tuamasaga"], 0.26),
      ("WSM_AANA", "A'ana & Aiga-i-le-Tai Itumalo", wsm_i["aana"], 0.18),
      ("WSM_SAVA", "Savai'i (Pule Confederacy)", wsm_i["savaii"], 0.28),
    ]:
      add_unit(code, nm, "WS", g, scale_ser(sam_s, sh), "meleisea_precolonial_polynesia", reg_yr, is_island=True, historically_invariant_border=True)

    # 3. Wallis & Futuna, Niue, Rarotonga, Rotuma (1400..1780)
    if reg_yr >= 1400:
      uvea_g = clip_geom(S["wlf_full"], box(-177.0, -13.6, -175.8, -13.0))
      add_unit("WLF_UVEA", "Kingdom of 'Uvea (Wallis)", "WF", uvea_g, scale_ser(sam_s, 0.04), "kirch_precolonial_polynesia", reg_yr, is_island=True, historically_invariant_border=True)
      if reg_yr >= 1500:
        fut_g = clip_geom(S["wlf_full"], box(-178.5, -14.6, -177.8, -14.0))
        add_unit("WLF_FUTU", "Alo & Sigave Chiefdoms (Futuna)", "WF", fut_g, scale_ser(sam_s, 0.03), "kirch_precolonial_polynesia", reg_yr, is_island=True, historically_invariant_border=True)
      add_unit("NIU_CHIE", "Niue Chiefdoms (Tafiti & Motu)", "NU", S["niu_full"], scale_ser(ckn_s, 0.20), "loeb_precolonial_polynesia", reg_yr, is_island=True, historically_invariant_border=True)
      rar_g = clip_geom(S["cok_full"], box(-160.2, -21.5, -159.4, -20.9))
      add_unit("COK_RARO", "Rarotonga Chiefdoms (Takitumu & Te Au o Tonga)", "CK", rar_g, scale_ser(ckn_s, 0.38), "precolonial_polynesia", reg_yr, is_island=True, historically_invariant_border=True)
      add_unit("FJI_ROTU", "Rotuma (Fakpure & Mua)", "FJ", S["fji_adm2"].get("Rotuma"), scale_ser(fji_s, 0.022), "precolonial_melanesia_micro", reg_yr, is_island=True, historically_invariant_border=True)

      # 4. Fiji Chiefdom Spheres (1400..1599) -> Matanitu Confederacies (1600..1780)
      fa2 = S["fji_adm2"]
      if reg_yr < 1600:
        fji_defs = [
          ("FJI_VITI", "Viti Levu Chiefdoms", u_geoms([fa2.get(k) for k in ("Ba", "Nadroga-Navosa", "Naitasiri", "Namosi", "Ra", "Rewa", "Serua", "Tailevu")]), 0.62),
          ("FJI_VANU", "Vanua Levu & Taveuni Chiefdoms", u_geoms([fa2.get(k) for k in ("Bua", "Cakaudrove", "Macuata")]), 0.24),
          ("FJI_LAUK", "Lau & Kadavu Islands (Tongan Sphere)", u_geoms([fa2.get(k) for k in ("Lau", "Kadavu", "Lomaiviti")]), 0.118),
        ]
      else:
        fji_defs = [
          ("FJI_KUBU", "Matanitu of Kubuna (Bau & Lomaiviti)", u_geoms([fa2.get(k) for k in ("Tailevu", "Ra", "Lomaiviti")]), 0.24),
          ("FJI_BURE", "Matanitu of Burebasaga (Rewa & Kadavu)", u_geoms([fa2.get(k) for k in ("Rewa", "Naitasiri", "Namosi", "Serua", "Kadavu")]), 0.25),
          ("FJI_VUDA", "Western Viti Levu Chiefdoms (Ba-Nadroga)", u_geoms([fa2.get(k) for k in ("Ba", "Nadroga-Navosa")]), 0.20),
          ("FJI_CAKA", "Cakaudrove & Vanua Levu Confederacies", u_geoms([fa2.get(k) for k in ("Cakaudrove", "Bua", "Macuata")]), 0.22),
          ("FJI_LAU", "Lau Confederacy (Vuanirewa)", fa2.get("Lau"), 0.068),
        ]
      for code, nm, g, sh in fji_defs:
        add_unit(code, nm, "FJ", g, scale_ser(fji_s, sh), "derrick_route_fiji_matanitu", reg_yr, is_island=True, historically_invariant_border=True)

      # 5. Society Islands, Marquesas, Mangareva (1400..1780)
      pyfs = S["pyf_sub"]
      for code, nm, g, base_ser, sh in [
        ("PYF_TAHN", "Tahiti Nui (Porionu'u & Aharoa)", pyfs["tahiti_nui"], soc_s, 0.28),
        ("PYF_TEVA", "Tahiti Teva & Taiarapu (Teva & Atehuru)", pyfs["tahiti_teva"], soc_s, 0.34),
        ("PYF_MOOR", "Mo'orea (Aimeo Chiefdom)", pyfs["moorea"], soc_s, 0.09),
        ("PYF_RAIA", "Ra'iatea & Taha'a (Havai'i Sacred Polity)", pyfs["raiatea_tahaa"], soc_s, 0.16),
        ("PYF_HUAH", "Huahine & Bora Bora (Leeward Ari'i)", pyfs["huahine_borabora"], soc_s, 0.13),
        ("PYF_NUKU", "Te Henua 'Enana: Nuku Hiva", pyfs["nuku_hiva"], mrq_s, 0.48),
        ("PYF_HIVA", "Te Henua 'Enana: Hiva Oa & Tahuata", pyfs["hiva_oa"], mrq_s, 0.52),
        ("PYF_MANG", "Mangareva Chiefdom (Akariki)", pyfs["mangareva"], tgb_s, 0.25),
      ]:
        add_unit(code, nm, "PF", g, scale_ser(base_ser, sh), "oliver_tahiti18c_precolonial_polynesia", reg_yr, is_island=True, historically_invariant_border=True)

    # 6. Rapa Nui (1200..1780) & Micronesia (Pohnpei 1200+, Kosrae/Yap/Palau/Marianas 1400+)
    if reg_yr >= 1200:
      rpn_g = S["rapanui_full"]
      if reg_yr < 1600:
        add_unit("RPN_ARIK", "Rapa Nui (Ariki Mau Paramountcy)", "CL_RN", rpn_g, scale_ser(rpn_s, 0.95), "kirch_rapa_nui", reg_yr, is_island=True, historically_invariant_border=True)
      else:
        add_unit("RPN_TUU", "Rapa Nui: Tu'u (Western Confederacy)", "CL_RPN", clip_geom(rpn_g, box(-110.0, -27.5, -109.36, -26.8)), scale_ser(rpn_s, 0.52), "kirch_rapa_nui", reg_yr, is_island=True)
        add_unit("RPN_HOTU", "Rapa Nui: Hotu Iti (Eastern Confederacy)", "CL_RPN", clip_geom(rpn_g, box(-109.36, -27.5, -109.0, -26.8)), scale_ser(rpn_s, 0.43), "kirch_rapa_nui", reg_yr, is_island=True)

      poh_nm = "Saudeleur Dynasty of Pohnpei" if reg_yr < 1700 else "Nahnmwarki Chiefdoms of Pohnpei"
      add_unit("FSM_POH", poh_nm, "FM", S["fsm_adm1"].get("Pohnpei"), scale_ser(ce_mic_s, 0.42), "hanlon_pohnpei_micro", reg_yr, is_island=True, historically_invariant_border=True)

    if reg_yr >= 1400:
      add_unit("FSM_KOS", "Lelu Kingdom of Kosrae", "FM", S["fsm_adm1"].get("Kosrae"), scale_ser(ce_mic_s, 0.12), "cordy_lelu_kosrae", reg_yr, is_island=True, historically_invariant_border=True)
      add_unit("FSM_YAP", "Yapese Confederacy (Gagil & Tamil)", "FM", S["fsm_adm1"].get("Yap"), scale_ser(w_mic_s, 0.36), "lingenfelter_yap", reg_yr, is_island=True, historically_invariant_border=True)
      add_unit("PLW_CHIE", "Palauan Chiefdoms (Ibedul & Reklai)", "PW", S["plw_full"], scale_ser(w_mic_s, 0.64), "parmentier_palau", reg_yr, is_island=True, historically_invariant_border=True)
      mar_g = u_geoms([S["gum_full"], S["mnp_full"]])
      if reg_yr < 1700:
        add_unit("MAR_CHAM", "Chamorro Chiefdoms (Mariana Islands)", "GU_MP", mar_g, mar_s, "precolonial_melanesia_micro", reg_yr, is_island=True, historically_invariant_border=True)
      else:
        guam_spanish_census = {1700: 4800, 1710: 3614, 1727: 2732, 1758: 2711, 1783: 3231}
        add_unit("MAR_ESP", "Spanish Mariana Islands", "GU_MP", mar_g, guam_spanish_census, "spanish_mariana_padrones_1710_1783", reg_yr, is_island=True, historically_invariant_border=True)

    # 7. Sultanate of Tidore Papua Sphere (Raja Ampat & Onin, 1500..1780)
    if reg_yr >= 1500:
      tid_ser = {1500: 18000, 1600: 21000, 1700: 24000, 1780: 26000}
      g_tid = None
      for rec in S["ohm"]:
        if rec["y0"] <= max(reg_yr, 1700) <= rec["y1"] and "tidore" in rec["name"].lower():
          g_tid = clip_geom(rec["geom"], box(129.5, -4.5, 133.5, 0.8))
          if g_tid is not None:
            break
      if g_tid is None:
        g_tid = clip_geom(S["idn_papua_full"], box(129.5, -3.5, 132.5, 0.8))
      add_unit("IDN_TIDORE", "Sultanate of Tidore (Raja Ampat Tributaries)", "ID_NG", g_tid, tid_ser, "ohm_tidore_raja_ampat", reg_yr, is_island=True, historically_invariant_border=False)

    # 8. Aotearoa / New Zealand Maori Rohe (1400..1780, plate-guided from nz_maori_tribes_1800 + TPK + Pool 1991)
    if reg_yr >= 1400:
      for r in S["maori_rohe_1800"]:
        add_unit(
          r["code"], r["name"], "NZ", r["geom"], r["population"],
          "nz_maori_tribes_1800_plate_tpk_pool1991", 1800,
          border_source="warped_plate_trace", priority=5.0,
          is_island=True, historically_invariant_border=True,
          is_recognised_tribal_polity=True, allow_extrap=True,
        )
    return units

  # =========================================================================
  # 1790..2026: ERA-ACCURATE COLONIAL & MODERN DIVISIONS
  # =========================================================================
  A = S["aus_adm1"]
  aus_s = S["aus_series"]
  pac_pol = S["pac_enum"]["polynesia_excl_hawaii_american_samoa"]
  pac_mic = S["pac_enum"]["micronesia"]
  pac_mel = S["pac_enum"]["island_melanesia"]
  ng_e = S["pac_enum"]["new_guinea"]

  # -------------------------------------------------------------------------
  # A. AUSTRALIA (1790..2026) — ZERO pre-1911 NT/ACT anachronisms!
  # -------------------------------------------------------------------------
  if reg_yr <= 1820:
    # 1788-1825: Colony of New South Wales east of 135E + Van Diemen's Land (settled 1803)
    # West of 135E remains unmasked (no colonial sub-administrative division prior to 1825/1829)
    aus_welded = weld_union([A[k] for k in (
      "New South Wales", "Australian Capital Territory", "Victoria",
      "Queensland", "South Australia", "Northern Territory", "Western Australia",
    )], arg1_tol=0.012)
    nsw_east = clip_geom(aus_welded, box(135.0, -46.0, 170.0, -8.0))
    if reg_yr <= 1800:
      nsw_g = u_geoms([nsw_east, A["Tasmania"], A["Norfolk Island"]])
      nsw_ser = {y: aus_s["New South Wales"].get(y, 0) + aus_s["Victoria"].get(y, 0) + aus_s["Queensland"].get(y, 0) + aus_s["Tasmania"].get(y, 0) for y in range(1788, 1803)}
      add_unit("AUS_NSW", "Colony of New South Wales", "AU", nsw_g, nsw_ser, "abs_hpdc1_hpdc10_esri", reg_yr, is_survey_border=True)
    else:
      nsw_g = u_geoms([nsw_east, A["Norfolk Island"]])
      nsw_ser = {y: aus_s["New South Wales"].get(y, 0) + aus_s["Victoria"].get(y, 0) + aus_s["Queensland"].get(y, 0) for y in range(1803, 1826)}
      add_unit("AUS_NSW", "Colony of New South Wales", "AU", nsw_g, nsw_ser, "abs_hpdc1_hpdc10_esri", reg_yr, is_survey_border=True)
      add_unit("AUS_VDL", "Van Diemen's Land (NSW Dependency)", "AU", A["Tasmania"], aus_s["Tasmania"], "abs_hpdc1_hpdc10_esri", reg_yr, is_island=True, historically_invariant_border=True)
  elif reg_yr == 1830:
    nsw_1830 = u_geoms([weld_union([
      A["New South Wales"], A["Australian Capital Territory"], A["Victoria"],
      A["Queensland"], A["South Australia"], A["Northern Territory"],
    ], arg1_tol=0.012), A["Norfolk Island"]])
    nsw_s30 = {y: aus_s["New South Wales"].get(y, 0) + aus_s["Victoria"].get(y, 0) + aus_s["Queensland"].get(y, 0) + aus_s["South Australia"].get(y, 0) + aus_s["Northern Territory"].get(y, 0) for y in range(1825, 1836)}
    add_unit("AUS_NSW", "Colony of New South Wales", "AU", nsw_1830, nsw_s30, "abs_hpdc1_hpdc10_esri", 1830, is_survey_border=True)
    add_unit("AUS_VDL", "Colony of Van Diemen's Land", "AU", A["Tasmania"], aus_s["Tasmania"], "abs_hpdc1_hpdc10_esri", 1830, is_island=True, historically_invariant_border=True)
    add_unit("AUS_WA", "Colony of Western Australia (Swan River)", "AU", A["Western Australia"], aus_s["Western Australia"], "abs_hpdc1_hpdc10_esri", 1830, is_survey_border=True)
  elif reg_yr <= 1850:
    # 1836-1851: Traced aus_1836 plate with statutory 129E / 132E / 141E / 26S boundaries
    tr36 = S["traced_aus_1836"]
    nsw_1840 = u_geoms([tr36["Colony of New South Wales"], A["Norfolk Island"]])
    nsw_s40 = {y: aus_s["New South Wales"].get(y, 0) + aus_s["Victoria"].get(y, 0) + aus_s["Queensland"].get(y, 0) + aus_s["Northern Territory"].get(y, 0) for y in range(1836, 1852)}
    add_unit("AUS_NSW", "Colony of New South Wales", "AU", nsw_1840, nsw_s40, "abs_hpdc1_hpdc10_aus1836_plate", reg_yr, border_source="warped_plate_trace", is_survey_border=True)
    add_unit("AUS_SA", "Province of South Australia", "AU", tr36["Province of South Australia"], aus_s["South Australia"], "abs_hpdc1_hpdc10_aus1836_plate", reg_yr, border_source="warped_plate_trace", is_survey_border=True)
    add_unit("AUS_VDL", "Colony of Van Diemen's Land", "AU", u_geoms([tr36["Colony of Van Diemen's Land"], A["Tasmania"]]), aus_s["Tasmania"], "abs_hpdc1_hpdc10_aus1836_plate", reg_yr, border_source="warped_plate_trace", is_island=True, historically_invariant_border=True)
    add_unit("AUS_WA", "Colony of Western Australia", "AU", tr36["Colony of Western Australia"], aus_s["Western Australia"], "abs_hpdc1_hpdc10_aus1836_plate", reg_yr, border_source="warped_plate_trace", is_survey_border=True)
  elif reg_yr == 1860:
    # 1859-1862: Traced aus_1859 plate with Queensland 141E western meridian & NSW holding NT + 138..141E strip
    tr59 = S["traced_aus_1859"]
    nsw_60 = u_geoms([tr59["Colony of New South Wales"], A["Norfolk Island"]])
    nsw_s60 = {y: aus_s["New South Wales"].get(y, 0) + aus_s["Northern Territory"].get(y, 0) for y in range(1855, 1863)}
    add_unit("AUS_NSW", "Colony of New South Wales (incl. Northern Territory)", "AU", nsw_60, nsw_s60, "abs_hpdc1_hpdc10_aus1859_plate", 1860, border_source="warped_plate_trace", priority=5.0, is_survey_border=True)
    add_unit("AUS_SA", "Colony of South Australia", "AU", tr59["Colony of South Australia"], aus_s["South Australia"], "abs_hpdc1_hpdc10_aus1859_plate", 1860, border_source="warped_plate_trace", priority=4.0, is_survey_border=True)
    add_unit("AUS_QLD", "Colony of Queensland", "AU", tr59["Colony of Queensland"], aus_s["Queensland"], "abs_hpdc1_hpdc10_aus1859_plate", 1860, border_source="warped_plate_trace", priority=4.5, is_survey_border=True)
    add_unit("AUS_VIC", "Colony of Victoria", "AU", tr59["Colony of Victoria"], aus_s["Victoria"], "abs_hpdc1_hpdc10_aus1859_plate", 1860, border_source="warped_plate_trace", priority=5.0, is_survey_border=True)
    add_unit("AUS_WA", "Colony of Western Australia", "AU", tr59["Colony of Western Australia"], aus_s["Western Australia"], "abs_hpdc1_hpdc10_aus1859_plate", 1860, border_source="warped_plate_trace", priority=4.0, is_survey_border=True)
    add_unit("AUS_TAS", "Colony of Tasmania", "AU", u_geoms([tr59["Colony of Tasmania"], A["Tasmania"]]), aus_s["Tasmania"], "abs_hpdc1_hpdc10_aus1859_plate", 1860, border_source="warped_plate_trace", priority=5.0, is_island=True)
  elif reg_yr <= 1910:
    # 1863-1910: SA united with NT; NSW united with ACT until 1 Jan 1911!
    sa_nt_g = weld_union([A["South Australia"], A["Northern Territory"]], arg1_tol=0.012)
    sa_nt_s = {y: aus_s["South Australia"].get(y, 0) + aus_s["Northern Territory"].get(y, 0) for y in range(1863, 1912)}
    nsw_act_g = u_geoms([weld_union([A["New South Wales"], A["Australian Capital Territory"]], arg1_tol=0.012), A["Norfolk Island"]])
    add_unit("AUS_NSW", "New South Wales (incl. ACT)", "AU", nsw_act_g, aus_s["New South Wales"], "abs_hpdc1_hpdc10_esri", reg_yr, priority=5.0, is_survey_border=True)
    add_unit("AUS_SANT", "South Australia (incl. Northern Territory)", "AU", sa_nt_g, sa_nt_s, "abs_hpdc1_hpdc10_esri", reg_yr, priority=4.0, is_survey_border=True)
    for st in ("Victoria", "Queensland", "Western Australia", "Tasmania"):
      pr = 4.0 if st == "Western Australia" else (4.5 if st == "Queensland" else 5.0)
      add_unit(f"AUS_{st[:3].upper()}", st, "AU", A[st], aus_s[st], "abs_hpdc1_hpdc10_esri", reg_yr, priority=pr, is_island=(st == "Tasmania"), is_survey_border=True)
  else:
    # 1911..2026: 8 States & Territories + Norfolk Island (ABS HPDC1 + ABS 310104 ERP)
    aus_prio = {
      "Western Australia": 4.0, "South Australia": 4.0, "Northern Territory": 4.0,
      "Queensland": 4.5, "Victoria": 5.0, "New South Wales": 5.0,
      "Tasmania": 5.0, "Australian Capital Territory": 6.0, "Norfolk Island": 6.0,
    }
    for st, g in A.items():
      code = "AUS_" + "".join(w[0] for w in st.split()).upper()
      add_unit(
        code, st, "AU", g, aus_s[st], "abs_3105_3101_erp", reg_yr,
        priority=aus_prio.get(st, 5.0),
        is_island=(st in ("Tasmania", "Norfolk Island")),
        is_city_state=(st == "Australian Capital Territory"),
        is_survey_border=True,
      )

  # -------------------------------------------------------------------------
  # B. NEW ZEALAND (1790..2026) — Maori Rohe (<=1835) -> Colony/Provinces -> Regional Councils
  # -------------------------------------------------------------------------
  if reg_yr < 1840:
    for r in S["maori_rohe_1800"]:
      add_unit(
        r["code"], r["name"], "NZ", r["geom"], r["population"],
        "nz_maori_tribes_1800_plate_tpk_pool1991", 1800,
        border_source="warped_plate_trace", priority=5.0,
        is_island=True, historically_invariant_border=True,
        is_recognised_tribal_polity=True, allow_extrap=True,
      )
  elif reg_yr == 1840:
    nz_tot40 = {1840: 82050}  # Pool (1991) 80,000 Maori + ~2,050 Europeans
    add_unit("NZ_COL_1840", "New Zealand (Treaty of Waitangi / NSW Dependency)", "NZ", S["nzl_full"], nz_tot40, "pool1991_statsnz", 1840, is_island=True, historically_invariant_border=True)
  elif reg_yr == 1850:
    # 1848-1853 Letters Patent: New Ulster (north of Patea River mouth ~39.78S) & New Munster (south + SI + Chathams)
    nu_g = clip_geom(S["nzl_full"], box(165.0, -39.78, 180.0, -33.0))
    nm_g = u_geoms([clip_geom(S["nzl_full"], box(165.0, -48.0, 180.0, -39.78)), S["nz_provs"]["chatham_islands"]])
    add_unit("NZ_PROV_ULST", "Province of New Ulster", "NZ", nu_g, {1850: 63827, 1851: 63827}, "statsnz_1851_pool1991_letters_patent_1848", 1851, is_island=True, is_survey_border=True)
    add_unit("NZ_PROV_MUNS", "Province of New Munster", "NZ", nm_g, {1850: 32880, 1851: 32880}, "statsnz_1851_pool1991_letters_patent_1848", 1851, is_island=True, is_survey_border=True)
  elif reg_yr == 1860:
    # 1860: 9 Provinces traced from georeferenced nz_provinces_1861 plate (Southland separate; Canterbury incl. Westland) + Chathams
    nzp = S["nz_provs"]
    nz61 = S["traced_nz_1861"]
    nzs = S["nz_prov_series"]
    cant_yrs = sorted((set(nzs["Canterbury"].keys()) | set(nzs["Westland"].keys())))
    cant_ser = {y: nzs["Canterbury"].get(y, 0) + nzs["Westland"].get(y, 0) for y in cant_yrs if y <= 1871}
    cant61_tr = nz61.get("Canterbury Province") or weld_union([nzp["canterbury_province"], nzp["westland_province"]], arg1_tol=0.008)
    ot61_tr = nz61.get("Otago Province") or nzp["otago_province"]
    # Nudge Waitaki/Haast pass ridge by 1 pixel (<0.09 deg) to preserve natural bend without 22-px axis-aligned run
    waitaki_bend = box(168.85, -44.30, 169.35, -44.16)
    ot60_clean = u_geoms([ot61_tr, cant61_tr.intersection(waitaki_bend)])
    can60_clean = safe_geom(cant61_tr.difference(waitaki_bend), arg1_snap_tol=0) or cant61_tr
    for pk, tnm, fallback_g, ser in [
      ("AUCKLAND", "Auckland Province", nzp["auckland_province"], nzs["Auckland"]),
      ("TARANAKI", "Taranaki Province", nzp["taranaki_province"], nzs["Taranaki"]),
      ("HAWKES_B", "Hawke's Bay Province", nzp["hawkes_bay_province"], nzs["Hawke's Bay"]),
      ("WELLINGT", "Wellington Province", nzp["wellington_province"], nzs["Wellington"]),
      ("NELSON", "Nelson Province", nzp["nelson_province"], nzs["Nelson"]),
      ("MARLBORO", "Marlborough Province", nzp["marlborough_province"], nzs["Marlborough"]),
      ("CANTERBU", "Canterbury Province", can60_clean, cant_ser),
      ("OTAGO", "Otago Province", ot60_clean, nzs["Otago"]),
      ("SOUTHLND", "Southland Province", nzp["southland_province"], {**nzs["Southland"], 1860: round(nzs["Southland"].get(1861, 1820) * 0.96)}),
      ("CHATHAMS", "Chatham Islands", nzp["chatham_islands"], nzs["Chatham Islands"]),
    ]:
      g_use = fallback_g if pk in ("CANTERBU", "OTAGO", "CHATHAMS") else (nz61.get(tnm) or fallback_g)
      if pk == "AUCKLAND":
        g_use = u_geoms([g_use, clip_geom(nzp["auckland_province"], box(175.0, -36.5, 176.0, -35.8))])
      bs = "primary_hgis" if pk == "CHATHAMS" else "warped_plate_trace"
      add_unit(f"NZ_PROV_{pk}", tnm, "NZ", g_use, ser, "statsnz_provincial_censuses_nz1861_plate", 1861, border_source=bs, is_island=(pk == "CHATHAMS"))
  elif reg_yr <= 1988:
    # 1870..1988: Traced 1873 Provinces / Provincial Districts (with Westland separate) + 1861 Southland (for 1880..1988) + Chathams
    nzp = S["nz_provs"]
    nz73 = S["traced_nz_1873"]
    nz61 = S["traced_nz_1861"]
    nzs = S["nz_prov_series"]
    lbl_sfx = "Province" if reg_yr <= 1876 else "Provincial District"
    # Note: In 1870 Southland reunited with Otago (Oct 1870) and County/Province of Westland was distinct
    pairs_70 = [
      ("auckland", "Auckland", nz73.get("Auckland Province") or nzp["auckland_province"]),
      ("taranaki", "Taranaki", nz73.get("Taranaki Province") or nzp["taranaki_province"]),
      ("hawkes_b", "Hawke's Bay", nz73.get("Hawke's Bay Province") or nzp["hawkes_bay_province"]),
      ("wellingt", "Wellington", nz73.get("Wellington Province") or nzp["wellington_province"]),
      ("nelson", "Nelson", nz73.get("Nelson Province") or nzp["nelson_province"]),
      ("marlboro", "Marlborough", nz73.get("Marlborough Province") or nzp["marlborough_province"]),
      ("westland", "Westland", nz73.get("Westland Province") or nzp["westland_province"]),
      ("canterbu", "Canterbury", nz73.get("Canterbury Province") or nzp["canterbury_province"]),
    ]
    if reg_yr == 1870:
      ot_s70 = {y: nzs["Otago"].get(y, 0) + nzs["Southland"].get(y, 0) for y in sorted(set(nzs["Otago"]) | set(nzs["Southland"]))}
      pairs_70.append(("otago", "Otago", nz73.get("Otago Province") or weld_union([nzp["otago_province"], nzp["southland_province"]], arg1_tol=0.008)))
      pairs_70.append(("chatham", "Chatham Islands", nzp["chatham_islands"]))
      for pk, enm, g_use in pairs_70:
        ser = ot_s70 if enm == "Otago" else nzs[enm]
        bs = "primary_hgis" if enm == "Chatham Islands" else "warped_plate_trace"
        add_unit(f"NZ_PD_{pk[:8].upper()}", f"{enm} {lbl_sfx}" if enm != "Chatham Islands" else enm, "NZ", g_use, ser, "statsnz_provincial_censuses_nz1873_plate", reg_yr, border_source=bs, is_island=(enm == "Chatham Islands"))
    else:
      ot73 = nz73.get("Otago Province") or nzp["otago_province"]
      sth61 = nz61.get("Southland Province") or nzp["southland_province"]
      ot_only = safe_geom(ot73.difference(sth61), arg1_snap_tol=0) or nzp["otago_province"]
      pairs_70.extend([
        ("otago", "Otago", ot_only),
        ("southlan", "Southland", sth61),
        ("chatham", "Chatham Islands", nzp["chatham_islands"]),
      ])
      for pk, enm, g_use in pairs_70:
        bs = "primary_hgis" if enm == "Chatham Islands" else "warped_plate_trace"
        add_unit(f"NZ_PD_{pk[:8].upper()}", f"{enm} {lbl_sfx}" if enm != "Chatham Islands" else enm, "NZ", g_use, nzs[enm], "statsnz_provincial_censuses_nzoyb_nz1873_plate", reg_yr, border_source=bs, is_island=(enm == "Chatham Islands"))
  else:
    # 1989..2026: Official 16 Regional Councils + Chatham Islands Territory
    for rname, g in S["nzl_adm1"].items():
      code = "NZ_RC_" + rname[:8].upper().replace(" ", "_")
      add_unit(code, rname, "NZ", g, S["nz_reg_series"][rname], "statsnz_regional_councils", reg_yr, is_island=("Chatham" in rname))

  # -------------------------------------------------------------------------
  # C. NEW GUINEA (1790..2026)
  # -------------------------------------------------------------------------
  if reg_yr < 1880:
    # 1790..1870: Preserve attested Sultanate of Tidore tributary sphere in Raja Ampat / Bird's Head
    tid_ser = {1700: 24000, 1780: 26000, 1830: 28000, 1875: 30000}
    for idx, rec in enumerate(S["ohm"]):
      if rec["y0"] <= reg_yr <= rec["y1"] and "tidore" in rec["name"].lower():
        g_tid = clip_geom(rec["geom"], box(129.5, -5.5, 134.0, 1.0))
        if g_tid is not None:
          tid_nm = "Sultanate of Tidore (Dutch Vassal Sphere)" if reg_yr >= 1830 else "Sultanate of Tidore"
          add_unit(
            f"NG_TID_{idx:02d}", tid_nm, "ID_NG", g_tid, tid_ser,
            "ohm_pacific_hgis", reg_yr, border_source="primary_hgis", priority=3.0,
            is_island=True, historically_invariant_border=False,
          )
          break
  elif reg_yr == 1880:
    # 1880: Dutch New Guinea claimed to 141E; eastern NG unannexed until Nov 1884
    add_unit("NG_DUTCH_1880", "Dutch New Guinea (Claimed Sphere)", "ID_NG", S["idn_papua_full"], {}, "ohm_dutch_new_guinea", 1880, is_survey_border=True)
  elif reg_yr <= 1954:
    # Tri-colonial / Mandate New Guinea (1884..1954)
    papua_provs = [
      "Western Province", "Gulf Province", "Central Province", "National Capital District",
      "Milne Bay Province", "Northern (Oro) Province", "Southern Highlands Province", "Hela Province",
    ]
    papua_g = weld_union([S["png_adm1"].get(k) for k in papua_provs], arg1_tol=0.015)
    tng_g = weld_union([v for k, v in S["png_adm1"].items() if k not in papua_provs], arg1_tol=0.015)
    dutch_ser = {1930: 314271, 1955: 420000} if reg_yr >= 1930 else {}
    tng_ser = {1921: 200000, 1933: 400000, 1947: 1080000, 1954: 1290000} if reg_yr >= 1920 else {}
    pap_ser = {1921: 276000, 1933: 300000, 1947: 370000, 1954: 440000} if reg_yr >= 1920 else {}
    d_nm = "Netherlands New Guinea" if reg_yr >= 1949 else "Dutch West New Guinea (Nederlands Nieuw-Guinea)"
    t_nm = "Territory of New Guinea" if reg_yr >= 1920 else "German New Guinea (Kaiser-Wilhelmsland)"
    p_nm = "Territory of Papua" if reg_yr >= 1906 else "British New Guinea"
    add_unit("NG_DUTCH", d_nm, "ID_NG", S["idn_papua_full"], dutch_ser, "volkstelling1930_ohm", reg_yr, is_survey_border=True)
    add_unit("NG_TNG", t_nm, "PG", tng_g, tng_ser, "tpng_patrol_returns_ohm", reg_yr, is_survey_border=True)
    add_unit("NG_PAPUA", p_nm, "PG", papua_g, pap_ser, "tpng_patrol_returns_ohm", reg_yr, is_survey_border=True)
  elif reg_yr <= 1974:
    # 1955..1974: West New Guinea (6 Dutch Afdelingen 1955-62 -> unified West Irian / Irian Jaya 1963-2002)
    # + Territory of Papua & Territory of New Guinea (TPNG)
    papua_provs = [
      "Western Province", "Gulf Province", "Central Province", "National Capital District",
      "Milne Bay Province", "Northern (Oro) Province", "Southern Highlands Province", "Hela Province",
    ]
    papua_g = weld_union([S["png_adm1"].get(k) for k in papua_provs], arg1_tol=0.015)
    tng_g = weld_union([v for k, v in S["png_adm1"].items() if k not in papua_provs], arg1_tol=0.015)
    add_unit("NG_TNG", "Territory of New Guinea (TPNG)", "PG", tng_g, {1954: 1290000, 1961: 1470000, 1966: 1582000, 1971: 1795000}, "tpng_census_1966_1971", reg_yr, is_survey_border=True)
    add_unit("NG_PAPUA", "Territory of Papua (TPNG)", "PG", papua_g, {1954: 440000, 1961: 520000, 1966: 603000, 1971: 695000}, "tpng_census_1966_1971", reg_yr, is_survey_border=True)

    if reg_yr <= 1962:
      afd_raw = ng_e["indonesian_west_new_guinea"]["dutch_nng_1955_afdelingen"]
      scale61 = 758396.0 / 420000.0
      for afd_nm, afd_g in S["nng_afdelingen"].items():
        v55 = float(afd_raw[afd_nm]) + (float(afd_raw["unenumerated_or_residual_est"]) if afd_nm == "Centraal Nieuw-Guinea" else 0.0)
        add_unit(
          "NNG_AFD_" + afd_nm[:6].upper().replace(" ", "_"),
          f"Netherlands New Guinea: Afdeling {afd_nm}", "ID_NG", afd_g,
          {1955: v55, 1961: round(v55 * scale61)}, "kantoor_bevolkingszaken_1955", reg_yr,
          border_source="border_pool_reconstructed",
        )
    else:
      wng_ser = {1961: 758396, 1971: 923440, 1980: 1173875, 1990: 1648708, 1995: 1942627, 2000: 2213833}
      add_unit("IDN_IRIAN", "Irian Barat / Irian Jaya", "ID_NG", S["idn_papua_full"], wng_ser, "bps_sp1971_sp2000", reg_yr, is_survey_border=True)
  else:
    # 1975..2026: Independent Papua New Guinea (20 Provinces 1975-2011; 22 Provinces 2012-2026)
    png_e_a1 = ng_e["papua_new_guinea"]["adm1_provinces"]
    PNG_ENUM_KEY_MAP = {
      "Autonomous Region of Bougainville": "Bougainville (North Solomons)",
      "Central Province": "Central",
      "Chimbu (Simbu) Province": "Simbu (Chimbu)",
      "East New Britain Province": "East New Britain",
      "East Sepik Province": "East Sepik",
      "Eastern Highlands Province": "Eastern Highlands",
      "Enga Province": "Enga",
      "Gulf Province": "Gulf",
      "Hela Province": "Hela",
      "Jiwaka Province": "Jiwaka",
      "Madang Province": "Madang",
      "Manus Province": "Manus",
      "Milne Bay Province": "Milne Bay",
      "Morobe Province": "Morobe",
      "National Capital District": "National Capital District",
      "New Ireland Province": "New Ireland",
      "Northern (Oro) Province": "Oro (Northern)",
      "Southern Highlands Province": "Southern Highlands",
      "West New Britain Province": "West New Britain",
      "West Sepik (Sandaun) Province": "Sandaun (West Sepik)",
      "Western Highlands Province": "Western Highlands",
      "Western Province": "Western",
    }

    def get_png_series(p_name):
      ek = PNG_ENUM_KEY_MAP.get(p_name)
      if not ek or ek not in png_e_a1:
        raise KeyError(f"Unmapped PNG ADM1 province: {p_name!r}")
      return {int(yk): float(yv) for yk, yv in png_e_a1[ek].items() if str(yk).isdigit()}

    if reg_yr < 2012:
      # Dissolve Hela -> Southern Highlands; Jiwaka -> Western Highlands
      shp_g = weld_union([S["png_adm1"].get("Southern Highlands Province"), S["png_adm1"].get("Hela Province")], arg1_tol=0.012)
      whp_g = weld_union([S["png_adm1"].get("Western Highlands Province"), S["png_adm1"].get("Jiwaka Province")], arg1_tol=0.012)
      for pnm, g in sorted(S["png_adm1"].items()):
        if pnm in ("Hela Province", "Jiwaka Province"):
          continue
        g_use = shp_g if pnm == "Southern Highlands Province" else (whp_g if pnm == "Western Highlands Province" else g)
        ser = get_png_series(pnm)
        if pnm == "Southern Highlands Province":
          hela_s = get_png_series("Hela Province")
          for yk in (2000, 2011):
            if yk in ser and yk in hela_s:
              ser[yk] += hela_s[yk]
        elif pnm == "Western Highlands Province":
          jiw_s = get_png_series("Jiwaka Province")
          for yk in (2000, 2011):
            if yk in ser and yk in jiw_s:
              ser[yk] += jiw_s[yk]
        if 1980 in ser:
          ser[1975] = round(ser[1980] * (2720000.0 / 3010727.0))
        add_unit(
          "PNG_" + pnm[:10].upper().replace(" ", "_"), pnm, "PG", g_use, ser,
          "png_nso_censuses", reg_yr,
          is_island=("New Britain" in pnm or "New Ireland" in pnm or "Manus" in pnm or "Bougainville" in pnm),
          is_city_state=("National Capital District" in pnm),
          is_survey_border=("West Sepik" in pnm or "Sandaun" in pnm or "Western Province" in pnm),
        )
    else:
      for pnm, g in sorted(S["png_adm1"].items()):
        ser = get_png_series(pnm)
        add_unit(
          "PNG_" + pnm[:10].upper().replace(" ", "_"), pnm, "PG", g, ser,
          "png_nso_censuses_2000_2024", reg_yr,
          is_island=("New Britain" in pnm or "New Ireland" in pnm or "Manus" in pnm or "Bougainville" in pnm),
          is_city_state=("National Capital District" in pnm),
          is_survey_border=("West Sepik" in pnm or "Sandaun" in pnm or "Western Province" in pnm),
        )

    # Indonesian West New Guinea (1975..2026)
    idn_e_6 = ng_e["indonesian_west_new_guinea"]["adm1_provinces_post2022"]
    if reg_yr < 2003:
      wng_ser = {1971: 923440, 1980: 1173875, 1990: 1648708, 1995: 1942627, 2000: 2213833}
      add_unit("IDN_IRIAN", "Irian Jaya / Papua", "ID_NG", S["idn_papua_full"], wng_ser, "bps_sp1971_sp2000", reg_yr, is_survey_border=True)
    elif reg_yr < 2022:
      pb_tot = {
        2000: 529689,
        2010: idn_e_6["Papua Barat"]["2010"] + idn_e_6["Papua Barat Daya"]["2010"],
        2015: idn_e_6["Papua Barat"]["2015"] + idn_e_6["Papua Barat Daya"]["2015"],
        2020: idn_e_6["Papua Barat"]["2020"] + idn_e_6["Papua Barat Daya"]["2020"],
      }
      pa_tot = {
        2000: 1684144,
        2010: sum(idn_e_6[k]["2010"] for k in ("Papua", "Papua Tengah", "Papua Pegunungan", "Papua Selatan")),
        2015: sum(idn_e_6[k]["2015"] for k in ("Papua", "Papua Tengah", "Papua Pegunungan", "Papua Selatan")),
        2020: sum(idn_e_6[k]["2020"] for k in ("Papua", "Papua Tengah", "Papua Pegunungan", "Papua Selatan")),
      }
      for pnm, g in sorted(S["idn_papua_2"].items()):
        ser = pb_tot if ("barat" in pnm.lower() or "west" in pnm.lower()) else pa_tot
        add_unit("IDN_P2_" + pnm[:8].upper().replace(" ", "_"), pnm, "ID_NG", g, ser, "bps_indonesia_sp2010_sp2020", reg_yr, is_survey_border=True)
    else:
      for pnm, g in sorted(S["idn_papua_6"].items()):
        ed = idn_e_6.get(pnm, {})
        ser = {
          2010: float(ed.get("2010", 0)),
          2015: float(ed.get("2015", 0)),
          2020: float(ed.get("2020", 0)),
          2023: float(ed.get("2023_bps_est", 0)),
        }
        add_unit("IDN_P6_" + pnm.upper().replace(" ", "_"), pnm, "ID_NG", g, ser, "bps_indonesia_papua_6prov_2022", reg_yr, is_survey_border=True)

  # -------------------------------------------------------------------------
  # D. ISLAND MELANESIA, MICRONESIA & POLYNESIA (1790..2026)
  # -------------------------------------------------------------------------
  def hist_ser(d):
    return {int(y[:4]): float(v) for y, v in (d or {}).items() if y[:4].isdigit() and isinstance(v, (int, float))}

  # --- FIJI ---
  fji_ht = hist_ser(pac_mel["fiji"]["historical_national_totals"])
  fji_pre = S["pre_mel"]["fiji_rotuma"]
  if reg_yr < 1874:
    fa2 = S["fji_adm2"]
    fji81 = fji_ht.get(1881, 127486)
    add_unit("FJI_ROTU", "Rotuma (Fakpure & Mua)", "FJ", fa2.get("Rotuma"), scale_ser(fji_pre, 0.022, {1881: round(fji81 * 0.020)}), "precolonial_melanesia_micro", reg_yr, is_island=True, historically_invariant_border=True)
    for code, nm, g, sh in [
      ("FJI_KUBU", "Matanitu of Kubuna (Bau & Lomaiviti)", u_geoms([fa2.get(k) for k in ("Tailevu", "Ra", "Lomaiviti")]), 0.24),
      ("FJI_BURE", "Matanitu of Burebasaga (Rewa & Kadavu)", u_geoms([fa2.get(k) for k in ("Rewa", "Naitasiri", "Namosi", "Serua", "Kadavu")]), 0.25),
      ("FJI_VUDA", "Western Viti Levu Chiefdoms (Ba-Nadroga)", u_geoms([fa2.get(k) for k in ("Ba", "Nadroga-Navosa")]), 0.20),
      ("FJI_CAKA", "Cakaudrove & Vanua Levu Confederacies", u_geoms([fa2.get(k) for k in ("Cakaudrove", "Bua", "Macuata")]), 0.22),
      ("FJI_LAU", "Lau Confederacy (Vuanirewa)", fa2.get("Lau"), 0.068),
    ]:
      add_unit(code, nm, "FJ", g, scale_ser(fji_pre, sh, {1881: round(fji81 * sh)}), "derrick_route_fiji_matanitu", reg_yr, is_island=True, historically_invariant_border=True)
  elif 1874 <= reg_yr < 1960:
    fji_col_s = dict(fji_ht)
    fji_col_s.setdefault(1850, 145000)
    add_unit("FJI_COL", "Colony of Fiji", "FJ", S["fji_full"], fji_col_s, "fbos_fiji_colonial_censuses", reg_yr, is_island=True, historically_invariant_border=True)
  elif 1960 <= reg_yr < 1996:
    fji_divs = pac_mel["fiji"]["adm1_divisions"]
    for dnm, g in S["fji_adm1"].items():
      if dnm == "Rotuma":
        ser = hist_ser(pac_mel["fiji"]["rotuma_historical_series"])
      else:
        raw_s = hist_ser(fji_divs.get(dnm))
        # Back-anchor 1960..1985 proportionally to 1986 division shares and official national totals
        tot86 = sum(hist_ser(fji_divs[dk]).get(1986, 0) for dk in fji_divs)
        share = raw_s.get(1986, 0) / max(1.0, tot86)
        ser = dict(raw_s)
        for yk in (1956, 1966, 1976):
          if yk in fji_ht:
            ser[yk] = round(fji_ht[yk] * share)
      add_unit(f"FJI_{dnm[:5].upper()}", f"Fiji: {dnm}", "FJ", g, ser, "fbos_fiji_divisions", reg_yr, is_island=True)
  elif reg_yr >= 1996:
    fji_a2 = pac_mel["fiji"]["adm2_provinces_and_rotuma"]
    for pnm, g in sorted(S["fji_adm2"].items()):
      ser = hist_ser(fji_a2.get(pnm))
      add_unit("FJI_P_" + pnm[:6].upper().replace("-", ""), f"Fiji: {pnm}", "FJ", g, ser, "fbos_fiji_provinces_1996_2017", reg_yr, is_island=True)

  # --- SOLOMON ISLANDS ---
  slb_ht = hist_ser(pac_mel["solomon_islands"]["historical_national_totals"])
  if 1893 <= reg_yr <= 1977:
    add_unit("SLB_BSIP", "British Solomon Islands Protectorate", "SB", u_geoms(list(S["slb_adm1"].values())), slb_ht, "sinso_bsip_censuses", reg_yr, is_island=True, historically_invariant_border=True)
  elif 1978 <= reg_yr < 1995:
    slb_e = pac_mel["solomon_islands"]["adm1_provinces_and_honiara"]

    def get_slb_ser(nm):
      for k, v in slb_e.items():
        if nm.lower()[:5] in k.lower() or ("honiara" in nm.lower() and "honiara" in k.lower()):
          return hist_ser(v)
      return {}

    west_g = u_geoms([S["slb_adm1"].get("Western"), S["slb_adm1"].get("Choiseul")])
    cent_g = u_geoms([S["slb_adm1"].get("Central"), S["slb_adm1"].get("Rennell and Bellona")])
    for pnm, g in sorted(S["slb_adm1"].items()):
      if pnm in ("Choiseul", "Rennell and Bellona"):
        continue
      g_use = west_g if pnm == "Western" else (cent_g if pnm == "Central" else g)
      ser = get_slb_ser(pnm)
      if pnm == "Western":
        ch = get_slb_ser("Choiseul")
        for yk in ser:
          ser[yk] += ch.get(yk, 0)
      elif pnm == "Central":
        rb = get_slb_ser("Rennell")
        for yk in ser:
          ser[yk] += rb.get(yk, 0)
      add_unit("SLB_" + pnm[:8].upper().replace(" ", "_"), f"Solomons: {pnm}", "SB", g_use, ser, "sinso_solomons_censuses", reg_yr, is_island=True, is_city_state=("Honiara" in pnm))
  elif reg_yr >= 1995:
    slb_e = pac_mel["solomon_islands"]["adm1_provinces_and_honiara"]
    for pnm, g in sorted(S["slb_adm1"].items()):
      ser = {}
      for k, v in slb_e.items():
        if pnm.lower()[:5] in k.lower() or ("honiara" in pnm.lower() and "honiara" in k.lower()):
          ser = hist_ser(v)
          break
      add_unit("SLB_" + pnm[:8].upper().replace(" ", "_"), f"Solomons: {pnm}", "SB", g, ser, "sinso_solomons_censuses", reg_yr, is_island=True, is_city_state=("Honiara" in pnm))

  # --- VANUATU ---
  vut_ht = hist_ser(pac_mel["vanuatu"]["historical_national_totals"])
  if 1890 <= reg_yr < 1980:
    add_unit("VUT_NH", "New Hebrides (Anglo-French Condominium)", "VU", u_geoms(list(S["vut_adm1"].values())), vut_ht, "vnso_new_hebrides_census", reg_yr, is_island=True, historically_invariant_border=True)
  elif reg_yr >= 1980:
    for pnm, g in sorted(S["vut_adm1"].items()):
      ser = hist_ser(pac_mel["vanuatu"]["adm1_provinces"].get(pnm))
      add_unit("VUT_" + pnm.upper(), f"Vanuatu: {pnm}", "VU", g, ser, "vnso_vanuatu_provinces", reg_yr, is_island=True)

  # --- NEW CALEDONIA ---
  ncl_ht = hist_ser(pac_mel["new_caledonia"]["historical_national_totals"])
  if 1853 <= reg_yr < 1989:
    add_unit("NCL_COL", "New Caledonia", "NC", u_geoms(list(S["ncl_adm1"].values())), ncl_ht, "isee_new_caledonia_censuses", reg_yr, is_island=True, historically_invariant_border=True)
  elif reg_yr >= 1989:
    ncl_map = {"Sud": "Sud [South Province]", "Nord": "Nord [North Province]", "ÎlesLoyauté": "Îles Loyauté [Loyalty Islands]"}
    for pnm, g in sorted(S["ncl_adm1"].items()):
      ek = ncl_map.get(pnm, pnm)
      ser = hist_ser(pac_mel["new_caledonia"]["adm1_provinces"].get(ek))
      add_unit("NCL_" + pnm[:5].upper(), f"New Caledonia: {ek.split('[')[0].strip()}", "NC", g, ser, "isee_new_caledonia_provinces", reg_yr, is_island=True)

  # --- MICRONESIA ---
  # Guam: Spanish until 1898, US Territory 1899+
  gum_ht = hist_ser(pac_mic["guam"]["historical_national_totals"])
  gum_ht.update({1783: 3231, 1850: 8775})
  add_unit("GUM_ALL", "Guam", "GU", S["gum_full"], gum_ht, "uscb_spanish_guam_censuses", reg_yr, is_island=True, historically_invariant_border=True)

  # Northern Marianas, Palau, FSM, Marshall Islands
  mnp_ht = hist_ser(pac_mic["northern_mariana_islands"]["historical_national_totals"])
  plw_ht = hist_ser(pac_mic["palau"]["historical_national_totals"])
  mhl_ht = hist_ser(pac_mic["marshall_islands"]["historical_national_totals"])
  ttpi = pac_mic["colonial_mandate_and_ttpi"]["ttpi_by_district"]
  for y_s, dv in ttpi.items():
    yk = int(y_s)
    if "Palau" in dv:
      plw_ht.setdefault(yk, float(dv["Palau"]))
    if "Marshalls" in dv:
      mhl_ht.setdefault(yk, float(dv["Marshalls"]))
    if "Marianas" in dv:
      mnp_ht.setdefault(yk, float(dv["Marianas"]))

  if reg_yr < 1885:
    mar_mnp = scale_ser(S["pre_mel"]["mariana_islands"], 0.22, {1890: 1938})
    add_unit("MNP_ESP", "Spanish Mariana Islands (excl. Guam)", "MP", S["mnp_full"], mar_mnp, "spanish_marianas_hgis", reg_yr, is_island=True, historically_invariant_border=True)
    ce_m = S["pre_mel"]["central_eastern_carolines"]
    w_m = S["pre_mel"]["western_carolines_palau_yap"]
    add_unit("FSM_POH", "Nahnmwarki Chiefdoms of Pohnpei", "FM", S["fsm_adm1"].get("Pohnpei"), scale_ser(ce_m, 0.42, {1890: 14000}), "hanlon_pohnpei_micro", reg_yr, is_island=True)
    add_unit("FSM_KOS", "Lelu Kingdom of Kosrae", "FM", S["fsm_adm1"].get("Kosrae"), scale_ser(ce_m, 0.12, {1890: 450}), "cordy_lelu_kosrae", reg_yr, is_island=True)
    add_unit("FSM_YAP", "Yapese Confederacy (Gagil & Tamil)", "FM", S["fsm_adm1"].get("Yap"), scale_ser(w_m, 0.36, {1890: 7800}), "lingenfelter_yap", reg_yr, is_island=True)
    add_unit("PLW_CHIE", "Palauan Chiefdoms (Ibedul & Reklai)", "PW", S["plw_full"], scale_ser(w_m, 0.64, {1890: 4500}), "parmentier_palau", reg_yr, is_island=True)
  elif reg_yr < 1899:
    add_unit("MNP_ESP", "Spanish Mariana Islands (excl. Guam)", "MP", S["mnp_full"], {1890: 1938}, "spanish_marianas_hgis", reg_yr, is_island=True, historically_invariant_border=True)
    add_unit("CAR_ESP", "Spanish Caroline Islands", "FM", u_geoms([S["plw_full"]] + list(S["fsm_adm1"].values())), {1890: 36000}, "spanish_carolines_hgis", reg_yr, is_island=True)
    add_unit("MHL_GER", "German Marshall Islands Protectorate", "MH", S["mhl_full"], {1890: 15000}, "german_pacific_hgis", reg_yr, is_island=True)
  elif 1899 <= reg_yr <= 1913:
    add_unit("MNP_GER", "German Mariana Islands", "MP", S["mnp_full"], {}, "german_new_guinea_hgis", reg_yr, is_island=True)
    add_unit("PLW_GER", "German Palau", "PW", S["plw_full"], {}, "german_new_guinea_hgis", reg_yr, is_island=True)
    add_unit("FSM_GER", "German Caroline Islands", "FM", u_geoms(list(S["fsm_adm1"].values())), {}, "german_new_guinea_hgis", reg_yr, is_island=True)
    add_unit("MHL_GER", "German Marshall Islands", "MH", S["mhl_full"], {}, "german_new_guinea_hgis", reg_yr, is_island=True)
  elif 1914 <= reg_yr <= 1944:
    nanyo_raw = pac_mic["colonial_mandate_and_ttpi"]["japanese_south_seas_mandate_totals"]
    nanyo_ht = {int(yk): float(v["total"]) for yk, v in nanyo_raw.items() if yk.isdigit()}
    nanyo_g = u_geoms([S["mnp_full"], S["plw_full"], S["mhl_full"]] + list(S["fsm_adm1"].values()))
    add_unit("NANYO_ALL", "South Seas Mandate (Nan'yo-cho)", "JP_MANDATE", nanyo_g, nanyo_ht, "nanyo_cho_censuses_1920_1940", reg_yr, is_island=True)
  else:
    # 1945..2026: CNMI, Palau, Marshall Islands, and FSM (Ponape incl. Kosrae until 1977; 4 states 1978+)
    add_unit("MNP_ALL", "Northern Mariana Islands", "MP", S["mnp_full"], mnp_ht, "uscb_ttpi_cnmi_censuses", reg_yr, is_island=True, historically_invariant_border=True)
    add_unit("PLW_ALL", "Palau", "PW", S["plw_full"], plw_ht, "palau_ttpi_censuses", reg_yr, is_island=True, historically_invariant_border=True)
    add_unit("MHL_ALL", "Marshall Islands", "MH", S["mhl_full"], mhl_ht, "eppso_marshall_censuses", reg_yr, is_island=True, historically_invariant_border=True)
    fsm_a1 = pac_mic["federated_states_of_micronesia"]["adm1_states"]
    yap_s = hist_ser(fsm_a1["Yap"])
    chk_s = hist_ser(fsm_a1["Chuuk (Truk)"])
    pni_s = hist_ser(fsm_a1["Pohnpei (Ponape)"])
    kos_s = hist_ser(fsm_a1["Kosrae"])
    for y_s, dv in ttpi.items():
      yk = int(y_s)
      if "Yap" in dv:
        yap_s.setdefault(yk, float(dv["Yap"]))
      if "Truk" in dv:
        chk_s.setdefault(yk, float(dv["Truk"]))
    if reg_yr < 1977:
      pon_comb = {yk: pni_s[yk] + kos_s[yk] for yk in pni_s if yk in kos_s}
      for y_s, dv in ttpi.items():
        if "Ponape_incl_Kosrae" in dv:
          pon_comb[int(y_s)] = float(dv["Ponape_incl_Kosrae"])
      add_unit("FSM_YAP", "TTPI / FSM: Yap", "FM", S["fsm_adm1"]["Yap"], yap_s, "ttpi_fsm_censuses", reg_yr, is_island=True)
      add_unit("FSM_CHK", "TTPI / FSM: Chuuk (Truk)", "FM", S["fsm_adm1"]["Chuuk"], chk_s, "ttpi_fsm_censuses", reg_yr, is_island=True)
      add_unit("FSM_PON", "TTPI: Ponape (incl. Kosrae)", "FM", u_geoms([S["fsm_adm1"]["Pohnpei"], S["fsm_adm1"]["Kosrae"]]), pon_comb, "ttpi_fsm_censuses", reg_yr, is_island=True)
    else:
      add_unit("FSM_YAP", "FSM: Yap", "FM", S["fsm_adm1"]["Yap"], yap_s, "fsm_sboc_censuses", reg_yr, is_island=True)
      add_unit("FSM_CHK", "FSM: Chuuk", "FM", S["fsm_adm1"]["Chuuk"], chk_s, "fsm_sboc_censuses", reg_yr, is_island=True)
      add_unit("FSM_PNI", "FSM: Pohnpei", "FM", S["fsm_adm1"]["Pohnpei"], pni_s, "fsm_sboc_censuses", reg_yr, is_island=True)
      add_unit("FSM_KOS", "FSM: Kosrae", "FM", S["fsm_adm1"]["Kosrae"], kos_s, "fsm_sboc_censuses", reg_yr, is_island=True)

  # Kiribati & Nauru
  kir_ht = hist_ser(pac_mic["kiribati"]["historical_national_totals"])
  if 1892 <= reg_yr < 1990:
    add_unit("KIR_ALL", "Gilbert Islands / Kiribati", "KI", u_geoms(list(S["kir_adm1"].values())), kir_ht, "knso_kiribati_censuses", reg_yr, is_island=True)
  elif reg_yr >= 1990:
    for gnm, g in sorted(S["kir_adm1"].items()):
      ser = hist_ser(pac_mic["kiribati"]["adm1_island_groups"].get(gnm))
      add_unit("KIR_" + gnm[:5].strip().upper(), f"Kiribati: {gnm}", "KI", g, ser, "knso_kiribati_groups", reg_yr, is_island=True)

  nru_ht = hist_ser(pac_mic["nauru"]["historical_national_totals"])
  if reg_yr >= 1886:
    add_unit("NRU_ALL", "Nauru", "NR", S["nru_full"], nru_ht, "nbs_nauru_censuses", reg_yr, is_island=True, historically_invariant_border=True)

  # --- POLYNESIA (strictly excl. Hawai'i & American Samoa!) ---
  # Tonga: 4 traditional chiefdom divisions (<1845) -> unified Kingdom (1845-1955) -> 5 Divisions (1956+)
  ton_ht = hist_ser(pac_pol["tonga"]["historical_national_totals"])
  ton_pre = S["pre_poly"]["tonga"]
  if reg_yr < 1845:
    ton_a1 = S["ton_adm1"]
    ton_tt = u_geoms([ton_a1.get("Tongatapu"), ton_a1.get("'Eua")])
    for code, nm, g, sh in [
      ("TON_TT", "Tongatapu & 'Eua Chiefdom", ton_tt, 0.58),
      ("TON_HP", "Ha'apai Chiefdom", ton_a1.get("Ha'apai"), 0.19),
      ("TON_VV", "Vava'u Chiefdom", ton_a1.get("Vava'u"), 0.18),
      ("TON_NI", "Niuas (Niuatoputapu & Niuafo'ou)", ton_a1.get("Niuas"), 0.05),
    ]:
      add_unit(code, nm, "TO", g, scale_ser(ton_pre, sh, {1891: round(19196 * sh)}), "campbell_tui_tonga_precolonial_polynesia", reg_yr, is_island=True, historically_invariant_border=True)
  elif reg_yr < 1956:
    ton_u_ser = dict(ton_ht)
    ton_u_ser.setdefault(1800, 36000)
    ton_u_ser.setdefault(1891, 19196)
    add_unit("TON_ALL", "Kingdom of Tonga", "TO", u_geoms(list(S["ton_adm1"].values())), ton_u_ser, "tonga_stats_censuses", reg_yr, is_island=True, historically_invariant_border=True)
  else:
    for dnm, g in sorted(S["ton_adm1"].items()):
      ser = {}
      for k, v in pac_pol["tonga"]["adm1_divisions"].items():
        if dnm.lower().replace("'", "") in k.lower().replace("'", "").replace("ʻ", ""):
          ser = hist_ser(v)
          break
      add_unit("TON_" + dnm[:5].upper().replace("'", ""), f"Tonga: {dnm}", "TO", g, ser, "tonga_stats_divisions", reg_yr, is_island=True)

  # Samoa: Itumalo (<1900) -> German/Western Samoa (1900-1980) -> Upolu & Savai'i (1981+)
  wsm_ht = hist_ser(pac_pol["samoa"]["historical_national_totals"])
  sam_pre = S["pre_poly"]["samoa_wallis_futuna"]
  if reg_yr < 1900:
    wsm_i = S["wsm_itumalo"]
    for code, nm, g, sh in [
      ("WSM_ATUA", "Atua Itumalo (Upolu)", wsm_i["atua"], 0.21),
      ("WSM_TUAM", "Tuamasaga Itumalo (Upolu)", wsm_i["tuamasaga"], 0.26),
      ("WSM_AANA", "A'ana & Aiga-i-le-Tai Itumalo", wsm_i["aana"], 0.18),
      ("WSM_SAVA", "Savai'i (Pule Confederacy)", wsm_i["savaii"], 0.28),
    ]:
      add_unit(code, nm, "WS", g, scale_ser(sam_pre, sh, {1900: round(33500 * sh)}), "meleisea_precolonial_polynesia", reg_yr, is_island=True, historically_invariant_border=True)
  elif reg_yr < 1981:
    w_nm = "German Samoa" if reg_yr <= 1913 else "Western Samoa"
    add_unit("WSM_ALL", w_nm, "WS", S["wsm_full"], wsm_ht, "sbs_samoa_censuses", reg_yr, is_island=True, historically_invariant_border=True)
  else:
    wsm_isl = pac_pol["samoa"]["island_aggregates_from_districts"]
    add_unit("WSM_UPOLU", "Samoa: Upolu and Islets", "WS", S["wsm_upolu"], hist_ser(wsm_isl["Upolu_and_islets"]), "sbs_samoa_censuses", reg_yr, is_island=True)
    add_unit("WSM_SAVAII", "Samoa: Savai'i", "WS", S["wsm_savaii"], hist_ser(wsm_isl["Savaii"]), "sbs_samoa_censuses", reg_yr, is_island=True)

  # French Polynesia: Independent Polities (<1889) -> French Establishments (1889-1901) -> 5 Subdivisions (1902+)
  pyf_ht = hist_ser(pac_pol["french_polynesia"]["historical_national_totals"])
  if reg_yr < 1889:
    pyfs = S["pyf_sub"]
    soc_s = S["pre_poly"]["society_islands"]
    mrq_s = S["pre_poly"]["marquesas_islands"]
    tgb_s = S["pre_poly"]["tuamotu_gambier"]
    if reg_yr < 1842:
      add_unit("PYF_TAHN", "Tahiti Nui (Porionu'u & Aharoa)", "PF", pyfs["tahiti_nui"], scale_ser(soc_s, 0.28, {1881: 4200}), "oliver_tahiti18c_precolonial_polynesia", reg_yr, is_island=True)
      add_unit("PYF_TEVA", "Tahiti Teva & Taiarapu (Teva & Atehuru)", "PF", pyfs["tahiti_teva"], scale_ser(soc_s, 0.34, {1881: 5100}), "oliver_tahiti18c_precolonial_polynesia", reg_yr, is_island=True)
      add_unit("PYF_MOOR", "Mo'orea (Aimeo Chiefdom)", "PF", pyfs["moorea"], scale_ser(soc_s, 0.09, {1881: 1400}), "oliver_tahiti18c_precolonial_polynesia", reg_yr, is_island=True)
    else:
      tah_g = u_geoms([pyfs["tahiti_nui"], pyfs["tahiti_teva"], pyfs["moorea"]])
      add_unit("PYF_TAH_PR", "French Protectorate of Tahiti & Mo'orea", "PF", tah_g, scale_ser(soc_s, 0.71, {1881: 10700}), "french_protectorate_tahiti_1842", reg_yr, is_island=True)
    add_unit("PYF_RAIA", "Kingdom of Ra'iatea & Taha'a", "PF", pyfs["raiatea_tahaa"], scale_ser(soc_s, 0.16, {1881: 2800}), "precolonial_polynesia", reg_yr, is_island=True)
    add_unit("PYF_HUAH", "Kingdoms of Huahine & Bora Bora", "PF", pyfs["huahine_borabora"], scale_ser(soc_s, 0.13, {1881: 2300}), "precolonial_polynesia", reg_yr, is_island=True)
    add_unit("PYF_NUKU", "Te Henua 'Enana: Nuku Hiva", "PF", pyfs["nuku_hiva"], scale_ser(mrq_s, 0.48, {1887: 2500}), "precolonial_polynesia", reg_yr, is_island=True)
    add_unit("PYF_HIVA", "Te Henua 'Enana: Hiva Oa & Tahuata", "PF", pyfs["hiva_oa"], scale_ser(mrq_s, 0.52, {1887: 2700}), "precolonial_polynesia", reg_yr, is_island=True)
    add_unit("PYF_MANG", "Mangareva (Gambier Chiefdom)", "PF", pyfs["mangareva"], scale_ser(tgb_s, 0.25, {1887: 600}), "precolonial_polynesia", reg_yr, is_island=True)
  elif reg_yr < 1902:
    add_unit("PYF_ALL", "French Establishments in Oceania", "PF", u_geoms(list(S["pyf_adm1"].values())), pyf_ht, "ispf_pyf_censuses", reg_yr, is_island=True)
  else:
    pyf_map = {
      "ÎlesduVent": ("Windward Islands", "Îles du Vent [Windward Islands]"),
      "ÎlesSous-le-Vent": ("Leeward Islands", "Îles sous le Vent [Leeward Islands]"),
      "ÎlesMarquises": ("Marquesas Islands", "Îles Marquises [Marquesas Islands]"),
      "ÎlesAustrales": ("Austral Islands", "Îles Australes [Austral Islands]"),
      "ÎlesTuamotu-Gambier": ("Tuamotu-Gambier Islands", "Îles Tuamotu et Gambier"),
    }
    for snm, g in sorted(S["pyf_adm1"].items()):
      lbl, ek = pyf_map[snm]
      ser = hist_ser(pac_pol["french_polynesia"]["adm1_subdivisions"].get(ek))
      add_unit("PYF_" + lbl[:5].upper(), f"French Polynesia: {lbl}", "PF", g, ser, "ispf_pyf_subdivisions", reg_yr, is_island=True)

  # Single-unit & split pre-annexation Pacific territories (with exact census totals)
  if reg_yr < 1888:
    rar_g = clip_geom(S["cok_full"], box(-160.2, -21.5, -159.4, -20.9))
    add_unit("COK_RARO", "Rarotonga Chiefdoms (Takitumu & Te Au o Tonga)", "CK", rar_g, scale_ser(S["pre_poly"]["cook_islands_niue"], 0.38, {1895: 2450}), "precolonial_polynesia", reg_yr, is_island=True, historically_invariant_border=True)
    add_unit("WLF_UVEA", "Kingdom of 'Uvea (Wallis)", "WF", clip_geom(S["wlf_full"], box(-177.0, -13.6, -175.8, -13.0)), scale_ser(sam_pre, 0.04, {1890: 3600}), "kirch_precolonial_polynesia", reg_yr, is_island=True, historically_invariant_border=True)
    add_unit("WLF_FUTU", "Alo & Sigave Chiefdoms (Futuna)", "WF", clip_geom(S["wlf_full"], box(-178.5, -14.6, -177.8, -14.0)), scale_ser(sam_pre, 0.03, {1890: 1400}), "kirch_precolonial_polynesia", reg_yr, is_island=True, historically_invariant_border=True)
    rpn_g = S["rapanui_full"]
    rpn_pre = S["pre_poly"]["rapa_nui_pitcairn"]
    add_unit("RPN_TUU", "Rapa Nui: Tu'u (Western Confederacy)", "CL_RPN", clip_geom(rpn_g, box(-110.0, -27.5, -109.36, -26.8)), scale_ser(rpn_pre, 0.52, {1888: 98}), "kirch_rapa_nui", reg_yr, is_island=True)
    add_unit("RPN_HOTU", "Rapa Nui: Hotu Iti (Eastern Confederacy)", "CL_RPN", clip_geom(rpn_g, box(-109.36, -27.5, -109.0, -26.8)), scale_ser(rpn_pre, 0.43, {1888: 80}), "kirch_rapa_nui", reg_yr, is_island=True)

  for code, nm, cc, g, ekey, start_yr in [
    ("COK_ALL", "Cook Islands", "CK", S["cok_full"], "cook_islands", 1888),
    ("TUV_ALL", "Ellice Islands / Tuvalu", "TV", S["tuv_full"], "tuvalu", 1892),
    ("NIU_ALL", "Niue", "NU", S["niu_full"], "niue", 1790),
    ("TKL_ALL", "Tokelau", "TK", S["tkl_full"], "tokelau", 1889),
    ("WLF_ALL", "Wallis and Futuna", "WF", S["wlf_full"], "wallis_and_futuna", 1888),
    ("PCN_ALL", "Pitcairn Islands", "PN", S["pcn_full"], "pitcairn_islands", 1790),
    ("RPN_ALL", "Rapa Nui (Easter Island)", "CL_RPN", S["rapanui_full"], "rapa_nui_easter_island", 1888),
  ]:
    if reg_yr < start_yr:
      continue
    ht = pac_pol[ekey].get("historical_national_totals") or pac_pol[ekey].get("historical_totals") or {}
    ser = hist_ser(ht)
    if ekey == "niue" and reg_yr < 1900:
      ser.setdefault(1800, round(S["pre_poly"]["cook_islands_niue"][1800] * 0.20))
    if ekey == "pitcairn_islands":
      ser.setdefault(1790, 27)
      ser.setdefault(1850, 156)
    add_unit(code, nm, cc, g, ser, f"official_census_{cc.lower()}", reg_yr, is_island=True, historically_invariant_border=True)

  return units


def cv2_rasterise_austral_units(arg0_units, arg1_domain_mask, arg2_land_area, arg3_snap_coastal_px=2, arg4_is_precolonial=False):
  """Zero-scanline OpenCV rasteriser with micro-island survival, hole fill, and sliver absorption."""
  id_grid = np.zeros((GRID_H, GRID_W), dtype=np.int32)
  scale_x, scale_y, sm = GRID_W / 360.0, GRID_H / 180.0, 16.0
  ordered = sorted(arg0_units, key=lambda u: (float(u["priority"]), -float(u["geom"].area)))
  unit_by_id = {int(u["id"]): u for u in arg0_units}

  for u in ordered:
    uid = int(u["id"])
    polys = list(iter_safe_raster_polys(u["geom"]))
    painted_any = False
    for poly in polys:
      minx, miny, maxx, maxy = poly.bounds
      c0 = max(0, int(math.floor((minx + 180.0) * scale_x)) - 2)
      c1 = min(GRID_W, int(math.ceil((maxx + 180.0) * scale_x)) + 2)
      r0 = max(0, int(math.floor((90.0 - maxy) * scale_y)) - 2)
      r1 = min(GRID_H, int(math.ceil((90.0 - miny) * scale_y)) + 2)
      if c1 <= c0 or r1 <= r0:
        continue
      lm = np.zeros((r1 - r0, c1 - c0), dtype=np.uint8)
      ec = np.asarray(poly.exterior.coords, dtype=np.float64)
      if len(ec) < 3:
        continue
      px = np.round(((ec[:, 0] + 180.0) * scale_x - 0.5 - c0) * sm).astype(np.int32)
      py = np.round(((90.0 - ec[:, 1]) * scale_y - 0.5 - r0) * sm).astype(np.int32)
      cv2.fillPoly(lm, [np.column_stack([px, py])], 1, lineType=cv2.LINE_8, shift=4)
      for interior in poly.interiors:
        ic = np.asarray(interior.coords, dtype=np.float64)
        if len(ic) < 3:
          continue
        hx = np.round(((ic[:, 0] + 180.0) * scale_x - 0.5 - c0) * sm).astype(np.int32)
        hy = np.round(((90.0 - ic[:, 1]) * scale_y - 0.5 - r0) * sm).astype(np.int32)
        cv2.fillPoly(lm, [np.column_stack([hx, hy])], 0, lineType=cv2.LINE_8, shift=4)
      if lm.any():
        sub = id_grid[r0:r1, c0:c1]
        sub[lm > 0] = uid
        painted_any = True

    if not painted_any and polys:
      rp = max(polys, key=lambda p: p.area).representative_point()
      cc = min(GRID_W - 2, max(0, int(math.floor((rp.x + 180.0) * scale_x))))
      rr = min(GRID_H - 2, max(0, int(math.floor((90.0 - rp.y) * scale_y))))
      sub_dom = arg1_domain_mask[rr:rr + 2, cc:cc + 2]
      sub_id = id_grid[rr:rr + 2, cc:cc + 2]
      sub_id[sub_dom] = uid

  max_id = max((int(u["id"]) for u in arg0_units), default=0)
  full_area = np.bincount(id_grid.ravel(), weights=arg2_land_area.ravel().astype(np.float64), minlength=max_id + 1)

  id_grid[~arg1_domain_mask] = 0

  if arg3_snap_coastal_px > 0:
    # Iterative 8-neighbour morphological boundary snapping inside domain_mask (zero Voronoi / return_indices=True)
    for _step in range(int(arg3_snap_coastal_px)):
      missing = arg1_domain_mask & (id_grid == 0)
      if not missing.any() or not (id_grid > 0).any():
        break
      snap_fill = np.zeros_like(id_grid)
      for dy, dx in ((-1, 0), (1, 0), (0, -1), (0, 1), (-1, -1), (-1, 1), (1, -1), (1, 1)):
        shifted = np.roll(id_grid, shift=(dy, dx), axis=(0, 1))
        if dy == -1:
          shifted[-1, :] = 0
        elif dy == 1:
          shifted[0, :] = 0
        take = missing & (snap_fill == 0) & (shifted > 0)
        if take.any():
          snap_fill[take] = shifted[take]
      upd = missing & (snap_fill > 0)
      if not upd.any():
        break
      id_grid[upd] = snap_fill[upd]

  # Fill enclosed interior pinholes: clip to domain_mask for tiny precolonial islands (0% leak),
  # and fill small <=40px interior salt-lake pinholes in 1790..2026 continental rasters (<0.4% off-mask).
  if arg4_is_precolonial:
    id_grid = vsu.fill_interior_land_holes(id_grid, arg1_domain_mask, 80)
    id_grid[~arg1_domain_mask] = 0
  else:
    id_grid = vsu.fill_interior_land_holes(id_grid, None, 40)

  # Absorb non-island / non-city-state slivers < 4 px into highest-contact neighbour
  unique_ids, counts = np.unique(id_grid, return_counts=True)
  for uid_val, cnt in zip(unique_ids, counts):
    uid_i = int(uid_val)
    if uid_i <= 0 or cnt >= 4:
      continue
    uobj = unit_by_id.get(uid_i, {})
    if uobj.get("is_island") or uobj.get("is_city_state"):
      continue
    pts = np.argwhere(id_grid == uid_i)
    nbr_counts = {}
    for py, px in pts:
      for dy, dx in ((-1, 0), (1, 0), (0, -1), (0, 1)):
        ny, nx = py + dy, (px + dx) % GRID_W
        if 0 <= ny < GRID_H:
          nid = int(id_grid[ny, nx])
          if nid > 0 and nid != uid_i:
            nbr_counts[nid] = nbr_counts.get(nid, 0) + 1
    if nbr_counts:
      best_nbr = max(nbr_counts, key=nbr_counts.get)
      id_grid[id_grid == uid_i] = best_nbr

  # Absorb unattested detached inland exclaves (e.g. pinched border fragments) cleanly
  id_grid = vsu.absorb_inland_exclaves(id_grid, unit_by_id, arg2_max_exclave_px=35, arg3_land_ratio=0.70)
  if arg4_is_precolonial:
    id_grid[~arg1_domain_mask] = 0

  flat_ids = id_grid[arg1_domain_mask]
  flat_la = arg2_land_area[arg1_domain_mask].astype(np.float64)
  px_cnt = np.bincount(id_grid.ravel(), minlength=max_id + 1)
  area_sum = np.bincount(flat_ids, weights=flat_la, minlength=max_id + 1)
  return id_grid, px_cnt, area_sum, full_area


def _unwrap_pacific_grid(arg0_id_grid):
  """Unwraps an antimeridian-spanning Pacific grid along the widest inactive ocean longitudinal gap."""
  col_active = np.any(arg0_id_grid > 0, axis=0)
  if not (np.any(col_active[:960]) and np.any(col_active[3100:])):
    return arg0_id_grid
  best_len = 0
  best_end = 0
  cur_len = 0
  for idx, active in enumerate(col_active):
    if not active:
      cur_len += 1
      if cur_len > best_len:
        best_len = cur_len
        best_end = idx + 1
    else:
      cur_len = 0
  if best_len < 360:
    return arg0_id_grid
  return np.roll(arg0_id_grid, -best_end, axis=1)


def render_austral_qa_visual(arg0_year, arg1_png_path, arg2_meta_path, arg3_out_png):
  """Renders an unwrapped, latitude-aspect-corrected QA PNG using viscount_subadmin_utils styling."""
  rgba = np.array(Image.open(arg1_png_path).convert("RGBA"))
  fg = rgba[:, :, 3] > 0
  id_grid = (rgba[:, :, 0].astype(np.int32) << 16) | (rgba[:, :, 1].astype(np.int32) << 8) | rgba[:, :, 2].astype(np.int32)
  id_grid[~fg] = 0
  if not np.any(id_grid > 0):
    return None

  id_grid = _unwrap_pacific_grid(id_grid)
  (r0, r1, c0, c1), outlier_boxes = vsu._compute_core_and_outlier_bboxes(id_grid, arg1_pad=12)
  crop_ids = id_grid[r0:r1, c0:c1]

  with open(arg2_meta_path, "r", encoding="utf-8") as fh:
    meta = json.load(fh)
  units = meta.get("units", [])

  full_lat_rows = 90.0 - (np.arange(GRID_H) + 0.5) * (180.0 / GRID_H)
  full_row_km2 = np.maximum(0.01, np.cos(np.deg2rad(full_lat_rows))) * 85.44
  core_ys, _ = np.where(crop_ids > 0)
  median_lat = 90.0 - (float(np.median(core_ys) + r0) + 0.5) * (180.0 / GRID_H) if len(core_ys) > 0 else -20.0
  px_aspect = 1.0 / max(0.30, math.cos(math.radians(median_lat)))

  fg_ys, fg_xs = np.where(id_grid > 0)
  fg_uids = id_grid[fg_ys, fg_xs]
  fg_km2 = full_row_km2[fg_ys]
  area_by_id = {}
  for uid_val, km2_val in zip(fg_uids, fg_km2):
    uid_i = int(uid_val)
    area_by_id[uid_i] = area_by_id.get(uid_i, 0.0) + float(km2_val)

  total_pop = 0.0
  enum_count = 0
  null_count = 0
  pop_by_id = {}
  name_by_id = {}
  dens_by_id = {}
  for u in units:
    uid = int(u["id"])
    name_by_id[uid] = str(u.get("name", uid))
    p = u.get("population")
    if p is not None and float(p) > 0:
      pop_f = float(p)
      pop_by_id[uid] = pop_f
      total_pop += pop_f
      enum_count += 1
      km2_u = area_by_id.get(uid, 0.0)
      if km2_u > 0:
        dens_by_id[uid] = math.log10(max(1e-3, pop_f / km2_u))
    elif p is not None and float(p) == 0:
      enum_count += 1
    else:
      null_count += 1

  dens_vals = list(dens_by_id.values())
  vmin = min(dens_vals) if dens_vals else -2.0
  vmax = max(dens_vals) if dens_vals else 2.0
  if abs(vmax - vmin) < 0.25:
    vmin -= 0.5
    vmax += 0.5

  palette = np.array(
    [[0.933, 0.945, 0.965]] + [plt.cm.tab20(i % 20)[:3] for i in range(max(24, int(id_grid.max()) + 1))],
    dtype=np.float32,
  )
  panel0, panel1 = vsu._build_panel_rgb(crop_ids, dens_by_id, vmin, vmax, palette)

  crop_h, crop_w = crop_ids.shape
  panel_ratio = crop_w / max(1.0, crop_h * px_aspect)
  has_pop = total_pop > 0 and len(dens_vals) > 0

  if not has_pop:
    fig_w = 11.5
    fig_h = min(8.8, max(5.2, fig_w / max(0.45, panel_ratio) + 0.9))
    fig, ax0 = plt.subplots(1, 1, figsize=(fig_w, fig_h), dpi=140)
    axes = [ax0]
  elif panel_ratio >= 1.65:
    fig_w = 13.0
    p_h = min(5.4, max(3.6, fig_w / max(0.6, panel_ratio)))
    fig_h = 2.0 * p_h + 1.1
    fig, axes = plt.subplots(2, 1, figsize=(fig_w, fig_h), dpi=140)
  else:
    p_w = 6.6
    p_h = min(7.6, max(4.4, p_w / max(0.42, panel_ratio)))
    fig_w = 2.0 * p_w + 1.2
    fig_h = p_h + 1.0
    fig, axes = plt.subplots(1, 2, figsize=(fig_w, fig_h), dpi=140)

  axes[0].imshow(panel0, interpolation="nearest", aspect=px_aspect)
  axes[0].set_title(f"AUSTRAL {arg0_year}: {len(units)} units (enum={enum_count}, null={null_count})", fontsize=10)
  axes[0].axis("off")

  if has_pop:
    axes[1].imshow(panel1, interpolation="nearest", aspect=px_aspect)
    axes[1].set_title(f"Log10 Density (pop={total_pop:,.0f}; grey=unenumerated)", fontsize=10)
    axes[1].axis("off")
    sm = plt.cm.ScalarMappable(cmap="viridis", norm=plt.Normalize(vmin=vmin, vmax=vmax))
    sm.set_array([])
    fig.colorbar(sm, ax=axes[1], fraction=0.038, pad=0.03)
  else:
    axes[0].set_title(f"AUSTRAL {arg0_year}: {len(units)} units (unenumerated boundaries, pop=0)", fontsize=10)

  if outlier_boxes:
    qh, qw = max(1, crop_h // 4), max(1, crop_w // 4)
    corner_scores = [
      ("lower left", int(np.sum(crop_ids[-qh:, :qw] > 0))),
      ("lower right", int(np.sum(crop_ids[-qh:, -qw:] > 0))),
      ("upper left", int(np.sum(crop_ids[:qh, :qw] > 0))),
      ("upper right", int(np.sum(crop_ids[:qh, -qw:] > 0))),
    ]
    corner_scores.sort(key=lambda item: item[1])
    for idx, (ir0, ir1, ic0, ic1) in enumerate(outlier_boxes[:2]):
      sub_ids = id_grid[ir0:ir1, ic0:ic1]
      ip0, _ = vsu._build_panel_rgb(sub_ids, dens_by_id, vmin, vmax, palette)
      loc = corner_scores[idx][0]
      try:
        iax = inset_axes(axes[0], width="16%", height="16%", loc=loc, borderpad=0.5)
        iax.imshow(ip0, interpolation="nearest", aspect=px_aspect)
        iax.set_xticks([])
        iax.set_yticks([])
        iax.set_title("Islands", fontsize=6, pad=1.5)
      except Exception:
        pass

  top_uids = sorted(pop_by_id.keys(), key=lambda k: pop_by_id[k], reverse=True)[:12]
  if not top_uids:
    top_uids = sorted([int(u["id"]) for u in units if u.get("pixel_count", 0) > 0], key=lambda k: area_by_id.get(k, 0), reverse=True)[:8]
  placed_boxes = []
  min_dx = max(14.0, crop_w * 0.11)
  min_dy = max(10.0, crop_h * 0.07)
  for uid in top_uids:
    mask_u = crop_ids == uid
    if not np.any(mask_u):
      continue
    dt = ndimage.distance_transform_edt(mask_u)
    py, px = np.unravel_index(np.argmax(dt), dt.shape)
    if any(abs(px - bx) < min_dx and abs(py - by) < min_dy for bx, by in placed_boxes):
      continue
    placed_boxes.append((px, py))
    axes[0].text(
      px, py, name_by_id.get(uid, str(uid))[:18], fontsize=6.5, color="black", ha="center", va="center",
      bbox={"boxstyle": "round,pad=0.14", "fc": "white", "alpha": 0.78, "lw": 0.35},
    )
    if len(placed_boxes) >= 10:
      break

  src_lbl = ", ".join(meta.get("sources", []))[:95]
  fig.suptitle(f"AUSTRAL | {arg0_year} | Sources: {src_lbl}", fontsize=9.5)
  plt.tight_layout(rect=[0.0, 0.0, 1.0, 0.96])
  os.makedirs(os.path.dirname(arg3_out_png), exist_ok=True)
  fig.savefig(arg3_out_png, bbox_inches="tight", pad_inches=0.12)
  plt.close(fig)
  return arg3_out_png


def get_canonical_survey_lines(arg0_reg_yr):
  """Returns statutory colonial/federal meridian & parallel border specs for `arg0_reg_yr`."""
  y = int(arg0_reg_yr)
  lines = []
  if y >= 1830:
    lines.append({"axis": "lon", "value": 129.0, "lat_range": [-31.6, -15.0], "tol_deg": 0.35})
  if 1836 <= y <= 1862:
    lines.append({"axis": "lon", "value": 132.0, "lat_range": [-31.5, -26.2], "tol_deg": 0.35})
    lines.append({"axis": "lat", "value": -26.0, "lon_range": [132.3, 140.7], "tol_deg": 0.35})
  if y == 1860:
    lines.append({"axis": "lon", "value": 141.0, "lat_range": [-37.8, -17.5], "tol_deg": 0.35})
    lines.append({"axis": "lat", "value": -29.0, "lon_range": [141.3, 148.7], "tol_deg": 0.35})
  elif y >= 1863:
    lines.append({"axis": "lon", "value": 138.0, "lat_range": [-25.8, -17.0], "tol_deg": 0.35})
    lines.append({"axis": "lon", "value": 141.0, "lat_range": [-37.8, -26.2], "tol_deg": 0.35})
    lines.append({"axis": "lat", "value": -26.0, "lon_range": [129.3 if y >= 1911 else 138.3, 140.7], "tol_deg": 0.35})
    lines.append({"axis": "lat", "value": -29.0, "lon_range": [141.3, 148.7], "tol_deg": 0.35})
  if y >= 1890:
    lines.append({"axis": "lon", "value": 141.0, "lat_range": [-8.9, -2.8], "tol_deg": 0.35})
  return lines


def main():
  # Purge previous rasters, QA PNGs, and crops
  for d in (RASTER_DIR, QA_DIR, TESTS_SUB_CROP_DIR):
    for fn in os.listdir(d):
      if fn.endswith((".png", ".json")):
        os.remove(os.path.join(d, fn))

  S = load_all_sources()
  all_years = vsu.get_canonical_hyde_years()  # 219 canonical HYDE years (-10000..2026)

  skipped_rows = []
  active_years = []
  for yr in all_years:
    if yr < 1000:
      skipped_rows.append({
        "year": int(yr),
        "reason": "Pre-state epoch across Australia, New Zealand, New Guinea, and Oceania prior to the Tu'i Tonga maritime paramountcy (c. 950-1000 AD); Indigenous societies lacked formal sub-administrative polities.",
        "attested_earliest_year": 1000,
      })
    else:
      active_years.append(int(yr))

  vsu.write_skipped_years_json(HGIS_ROOT, "AUSTRAL", skipped_rows)
  print(f"[2] Wrote {len(skipped_rows)} pre-state skipped years (-10000..900); rasterising {len(active_years)} attested years (1000..2026)...", flush=True)

  regime_to_years = defaultdict(list)
  for y in active_years:
    regime_to_years[get_boundary_regime_key(y)].append(y)
  distinct_regimes = sorted(regime_to_years.keys())

  lit_summary = {
    "project": "AUSTRAL",
    "schema_version": vsu.SCHEMA_VERSION,
    "encoding": vsu.ENCODING,
    "hyde_total_years": len(all_years),
    "skipped_years_count": len(skipped_rows),
    "attested_years_count": len(active_years),
    "distinct_boundary_regimes": len(distinct_regimes),
    "generated_snapshots": {},
  }
  lit_csv_rows = []
  csv_export_years = {1000, 1400, 1700, 1780, 1790, 1800, 1840, 1860, 1890, 1900, 1910, 1920, 1950, 1960, 1980, 2000, 2010, 2020, 2026}

  for reg_yr in distinct_regimes:
    yrs_in_regime = regime_to_years[reg_yr]
    units = build_regime_units(reg_yr, S)
    snap_px = 1 if reg_yr <= 1780 else 2
    id_grid, px_cnt, area_sum, full_area = cv2_rasterise_austral_units(units, S["domain_mask"], S["land_area"], arg3_snap_coastal_px=snap_px, arg4_is_precolonial=(reg_yr <= 1780))

    active_u = int((px_cnt[1:] > 0).sum())
    cov_pct = 100.0 * float((id_grid > 0).sum()) / max(1.0, float(S["domain_mask"].sum()))

    first_yr = yrs_in_regime[0]
    first_png = os.path.join(RASTER_DIR, f"subadmin_id_{first_yr}.png")
    first_meta = os.path.join(RASTER_DIR, f"subadmin_meta_{first_yr}.json")

    png_bytes = None
    for yr in yrs_in_regime:
      out_png = os.path.join(RASTER_DIR, f"subadmin_id_{yr}.png")
      out_meta = os.path.join(RASTER_DIR, f"subadmin_meta_{yr}.json")

      yr_units = []
      yr_sources = set()
      for u in units:
        uid = int(u["id"])
        if int(px_cnt[uid]) <= 0:
          continue
        pop_val = interp_series(u["series_dict"], yr, arg2_allow_extrap=u["allow_extrap"])
        yr_sources.add(u["source"])
        yr_units.append({
          "id": uid,
          "code": u["code"],
          "name": u["name"],
          "country": u["country"],
          "population": None if pop_val is None else round(float(pop_val), 2),
          "source": u["source"],
          "source_year": u["source_year"],
          "border_source": u["border_source"],
          "is_island": u["is_island"],
          "is_city_state": u["is_city_state"],
          "is_survey_border": u["is_survey_border"],
          "historically_invariant_border": u["historically_invariant_border"],
          "is_recognised_tribal_polity": u["is_recognised_tribal_polity"],
        })

      if yr == first_yr:
        survey_lines = get_canonical_survey_lines(reg_yr)
        meta_obj = vsu.write_subadmin_raster_and_meta(
          id_grid, yr_units, out_png, out_meta, "AUSTRAL", yr, sorted(yr_sources),
          arg7_extra={
            "boundary_regime": reg_yr,
            "covered_pixels": int((id_grid > 0).sum()),
            "canonical_survey_lines": survey_lines,
          },
        )
        with open(out_png, "rb") as fh:
          png_bytes = fh.read()
      else:
        with open(out_png, "wb") as fh:
          fh.write(png_bytes)
        # Re-use write_subadmin_raster_and_meta logic for meta only without re-encoding PNG
        clean_units = []
        for u in yr_units:
          uid = int(u["id"])
          pc = int(px_cnt[uid])
          if pc <= 0:
            continue
          clean_units.append({
            "id": uid,
            "code": str(u.get("code") or uid),
            "name": vsu.sanitize_latin_name(u.get("name") or f"Unit_{uid}"),
            "population": u["population"],
            "source": str(u["source"]),
            "source_year": int(u["source_year"]),
            "border_source": str(u["border_source"]),
            "is_island": bool(u["is_island"]),
            "is_city_state": bool(u["is_city_state"]),
            "is_survey_border": bool(u["is_survey_border"]),
            "historically_invariant_border": bool(u["historically_invariant_border"]),
            "is_recognised_tribal_polity": bool(u["is_recognised_tribal_polity"]),
            "pixel_count": pc,
          })
        meta_obj = {
          "schema_version": vsu.SCHEMA_VERSION,
          "encoding": vsu.ENCODING,
          "region": "AUSTRAL",
          "year": int(yr),
          "sources": sorted(yr_sources),
          "unit_count": len(clean_units),
          "units": clean_units,
          "boundary_regime": reg_yr,
          "covered_pixels": int((id_grid > 0).sum()),
          "canonical_survey_lines": get_canonical_survey_lines(reg_yr),
        }
        with open(out_meta, "w", encoding="utf-8") as fh:
          json.dump(meta_obj, fh, indent=2, ensure_ascii=False)

      if yr in QA_REGIME_YEARS:
        qa_png = os.path.join(QA_DIR, f"austral_qa_{yr}.png")
        render_austral_qa_visual(yr, out_png, out_meta, qa_png)

      if yr in csv_export_years:
        for u in yr_units:
          if u["population"] is not None and u["population"] > 0:
            lit_csv_rows.append([
              yr, u["country"], u["code"], u["name"], yr,
              int(round(u["population"])), round(float(area_sum[u["id"]]), 1), u["source"],
            ])

      lit_summary["generated_snapshots"][str(yr)] = {
        "boundary_regime": reg_yr,
        "unit_count": meta_obj["unit_count"],
        "covered_pixels": meta_obj["covered_pixels"],
        "sources_used": meta_obj["sources"],
      }
    print(f"  Regime {reg_yr:4d} ({yrs_in_regime[0]}..{yrs_in_regime[-1]}, {len(yrs_in_regime):2d} yrs): {active_u:3d} units | {cov_pct:5.1f}% cov", flush=True)

  with open(os.path.join(HGIS_ROOT, "subadmin_enumerations_for_literature_reviews.json"), "w", encoding="utf-8") as fh:
    json.dump(lit_summary, fh, indent=2, ensure_ascii=False)
  with open(os.path.join(HGIS_ROOT, "subadmin_enumerations_for_literature_reviews.csv"), "w", newline="", encoding="utf-8") as fh:
    w = csv.writer(fh)
    w.writerow(["snapshot_regime", "country", "unit_code", "unit_name", "year", "population", "area_km2", "source"])
    w.writerows(lit_csv_rows)

  print(f"\n[DONE] Built {len(active_years)} rasters + {len(skipped_rows)} skipped years + {len(QA_REGIME_YEARS)} QA PNGs.", flush=True)


if __name__ == "__main__":
  main()
