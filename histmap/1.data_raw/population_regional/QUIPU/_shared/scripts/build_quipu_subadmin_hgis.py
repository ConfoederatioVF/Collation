"""Builds attested historical sub-administrative rasters and metadata for QUIPU (-10000..2026)."""

import csv
import io
import json
import math
import os
import re
import sqlite3
import struct
import sys
import unicodedata
import zipfile
from collections import defaultdict
from pathlib import Path

import numpy as np
import shapefile
from PIL import Image
from shapely.geometry import shape
from shapely.ops import unary_union

SCRIPT_DIR = Path(__file__).resolve().parent
QUIPU_DIR = SCRIPT_DIR.parent.parent
SHARED_DIR = QUIPU_DIR.parent / "_shared"
SVEA_ROOT = QUIPU_DIR.parent.parent.parent.parent
SUBADMIN_DIR = QUIPU_DIR / "_shared/subadmin_hgis"
RAW_DIR = SUBADMIN_DIR / "raw_sources"
RASTERS_DIR = SUBADMIN_DIR / "rasters"
QA_DIR = SUBADMIN_DIR / "qa_visuals"
QUIPU_MACRO_MASK = "histmap/1.data_raw/population_regional/QUIPU/_shared/sites_quipu_andes_cone/config/quipu_domain_mask.png"

sys.path.insert(0, str(SHARED_DIR))
import viscount_subadmin_utils as vsu

QA_YEARS = [
  100, 700, 1200, 1500, 1600, 1700, 1750, 1780, 1800, 1810, 1820,
  1840, 1870, 1880, 1890, 1900, 1920, 1940, 1950, 1954, 1960, 1966,
  1973, 1980, 2000, 2007, 2010, 2018, 2020, 2026,
]

BOLIVIA_ANDEAN_SERIES = {
  "Chuquisaca": {1825: 118000, 1846: 156041, 1882: 145000, 1900: 204434, 1950: 282980, 1976: 358488, 1992: 453756, 2001: 531522, 2012: 581347, 2024: 600132, 2026: 605000},
  "La Paz": {1825: 320000, 1846: 412867, 1882: 395000, 1900: 445616, 1950: 948446, 1976: 1465078, 1992: 1900786, 2001: 2350466, 2012: 2719344, 2024: 3022566, 2026: 3065000},
  "Cochabamba": {1825: 225000, 1846: 279048, 1882: 275000, 1900: 328163, 1950: 490475, 1976: 720952, 1992: 1110205, 2001: 1455711, 2012: 1762761, 2024: 2005373, 2026: 2042000},
  "Potosí": {1825: 215000, 1846: 243263, 1882: 255000, 1900: 325615, 1950: 534399, 1976: 657743, 1992: 645889, 2001: 709013, 2012: 828093, 2024: 856419, 2026: 862000},
  "Oruro": {1825: 76000, 1846: 95324, 1882: 92000, 1900: 86081, 1950: 210260, 1976: 310409, 1992: 340114, 2001: 391870, 2012: 494587, 2024: 570194, 2026: 582000},
  "Tarija": {1825: 44000, 1846: 63800, 1882: 72000, 1900: 102887, 1950: 126752, 1976: 187204, 1992: 291407, 2001: 391226, 2012: 483518, 2024: 534348, 2026: 544000},
}

CHILE_REGION_GROUPS_43 = {
  # Keyed by 43 IPUMS 1982-2017 province names -> modern region name
  "Arica, Parinacota": ("Arica y Parinacota", "Tarapacá"),
  "Iquique, Tamarugal": ("Tarapacá", "Tarapacá"),
  "Antofagasta": ("Antofagasta", "Antofagasta"),
  "El Loa": ("Antofagasta", "Antofagasta"),
  "Tocopilla": ("Antofagasta", "Antofagasta"),
  "Copiapó": ("Atacama", "Atacama"),
  "Chañaral": ("Atacama", "Atacama"),
  "Huasco": ("Atacama", "Atacama"),
  "Elqui": ("Coquimbo", "Coquimbo"),
  "Choapa": ("Coquimbo", "Coquimbo"),
  "Limarí": ("Coquimbo", "Coquimbo"),
  "Valparaíso, Quillota, Marga Marga, Isla de Pascua": ("Valparaíso", "Valparaíso"),
  "Los Andes": ("Valparaíso", "Valparaíso"),
  "Petorca": ("Valparaíso", "Valparaíso"),
  "San Antonio": ("Valparaíso", "Valparaíso"),
  "San Felipe de Aconcagua": ("Valparaíso", "Valparaíso"),
  "Santiago": ("Región Metropolitana de Santiago", "Región Metropolitana de Santiago"),
  "Cordillera": ("Región Metropolitana de Santiago", "Región Metropolitana de Santiago"),
  "Chacabuco": ("Región Metropolitana de Santiago", "Región Metropolitana de Santiago"),
  "Maipo": ("Región Metropolitana de Santiago", "Región Metropolitana de Santiago"),
  "Melipilla": ("Región Metropolitana de Santiago", "Región Metropolitana de Santiago"),
  "Talagante": ("Región Metropolitana de Santiago", "Región Metropolitana de Santiago"),
  "Cachapoal": ("O'Higgins", "O'Higgins"),
  "Cardenal Caro": ("O'Higgins", "O'Higgins"),
  "Colchagua": ("O'Higgins", "O'Higgins"),
  "Talca": ("Maule", "Maule"),
  "Cauquenes": ("Maule", "Maule"),
  "Curicó": ("Maule", "Maule"),
  "Linares": ("Maule", "Maule"),
  "Diguillín, Itata, Punilla": ("Ñuble", "Biobío"),
  "Concepcion": ("Biobío", "Biobío"),
  "Arauco": ("Biobío", "Biobío"),
  "Biobío": ("Biobío", "Biobío"),
  "Cautin": ("La Araucanía", "La Araucanía"),
  "Malleco": ("La Araucanía", "La Araucanía"),
  "Valdivia, Ranco": ("Los Ríos", "Los Lagos"),
  "Osorno": ("Los Lagos", "Los Lagos"),
  "Llanquihue": ("Los Lagos", "Los Lagos"),
  "Chiloe, Palena": ("Los Lagos", "Los Lagos"),
  "Coihaique": ("Aysén", "Aysén"),
  "Aisén, General Carrera, Capitan Prat": ("Aysén", "Aysén"),
  "Magallanes, Tierra del Fuego, Antártica Chilena": ("Magallanes", "Magallanes"),
  "Última Esperanza": ("Magallanes", "Magallanes"),
}

ARG_PROV_CODE_NAMES = {
  "02": "Ciudad Autónoma de Buenos Aires",
  "06": "Buenos Aires",
  "10": "Catamarca",
  "14": "Córdoba",
  "18": "Corrientes",
  "22": "Chaco",
  "26": "Chubut",
  "30": "Entre Ríos",
  "34": "Formosa",
  "38": "Jujuy",
  "42": "La Pampa",
  "46": "La Rioja",
  "50": "Mendoza",
  "54": "Misiones",
  "58": "Neuquén",
  "62": "Río Negro",
  "66": "Salta",
  "70": "San Juan",
  "74": "San Luis",
  "78": "Santa Cruz",
  "82": "Santa Fe",
  "86": "Santiago del Estero",
  "90": "Tucumán",
  "94": "Tierra del Fuego",
  "99": "Patagonia",
}


def norm_chl_prov(arg0_text):
  """Normalises Chilean province names across Statoids, IPUMS, and historical censuses."""
  nk = norm_key(arg0_text)
  if nk in ("bio bio", "biobio"):
    return "bio bio"
  if nk in ("aisen", "aysen"):
    return "aysen"
  if nk in ("o higgins", "ohiggins"):
    return "ohiggins"
  return nk


def norm_chl_reg(arg0_text):
  """Normalises Chilean modern region names to 16 canonical slugs."""
  nk = norm_key(arg0_text)
  if "arica" in nk:
    return "arica y parinacota"
  if "tarapaca" in nk:
    return "tarapaca"
  if "antofagasta" in nk:
    return "antofagasta"
  if "atacama" in nk:
    return "atacama"
  if "coquimbo" in nk:
    return "coquimbo"
  if "valparaiso" in nk:
    return "valparaiso"
  if "santiago" in nk:
    return "region metropolitana de santiago"
  if "higgins" in nk or "libertador" in nk:
    return "ohiggins"
  if "maule" in nk:
    return "maule"
  if "nuble" in nk:
    return "nuble"
  if "bio" in nk:
    return "biobio"
  if "araucania" in nk:
    return "la araucania"
  if "los rios" in nk:
    return "los rios"
  if "los lagos" in nk:
    return "los lagos"
  if "aysen" in nk or "aisen" in nk:
    return "aysen"
  if "magallanes" in nk:
    return "magallanes"
  return nk


def norm_key(arg0_text):
  """Returns lower-cased ASCII slug for fuzzy name matching across HGIS and census tables."""
  s = unicodedata.normalize("NFKD", str(arg0_text or "")).encode("ascii", "ignore").decode("ascii")
  s = re.sub(r"\([^)]*\)", " ", s)
  s = re.sub(r"[^a-z0-9]+", " ", s.lower()).strip()
  return s


def fix_mojibake(arg0_text):
  """Fixes double-encoded UTF-8 mojibake strings present in some geoBoundaries files."""
  s = str(arg0_text or "")
  if "Ã" in s or "Â" in s:
    try:
      return s.encode("latin-1").decode("utf-8")
    except Exception:
      return s
  return s


def parse_ohm_year(arg0_val, arg1_default):
  """Parses OHM ISO/BCE date strings into integer years."""
  if arg0_val is None or arg0_val == "":
    return arg1_default
  s = str(arg0_val).strip()
  if s.startswith("-"):
    try:
      return -int(s[1:].split("-")[0])
    except Exception:
      return arg1_default
  for sep in ("-", "/"):
    if sep in s:
      s = s.split(sep)[0]
      break
  try:
    return int(float(s))
  except Exception:
    return arg1_default


def _read_wkb_curve_ring(arg0_buf, arg1_off):
  """Reads WKB LineString(2), CircularString(8), or CompoundCurve(9) into coordinate list and next offset."""
  bo = "<" if arg0_buf[arg1_off] == 1 else ">"
  gt = struct.unpack(bo + "I", arg0_buf[arg1_off + 1:arg1_off + 5])[0]
  off = arg1_off + 5
  if gt in (2, 8):
    npts = struct.unpack(bo + "I", arg0_buf[off:off + 4])[0]
    off += 4
    coords = struct.unpack(bo + f"{2*npts}d", arg0_buf[off:off + 16 * npts])
    pts = [(coords[2 * i], coords[2 * i + 1]) for i in range(npts)]
    return pts, off + 16 * npts
  if gt == 9:
    cnt = struct.unpack(bo + "I", arg0_buf[off:off + 4])[0]
    off += 4
    pts = []
    for _ in range(cnt):
      sub_pts, off = _read_wkb_curve_ring(arg0_buf, off)
      pts.extend(sub_pts if not pts else sub_pts[1:])
    return pts, off
  raise ValueError(f"Unsupported curve WKB type {gt}")


def _linearise_multisurface(arg0_buf):
  """Converts WKB MultiSurface(12) / CurvePolygon(10) into a shapely Polygon or MultiPolygon."""
  from shapely.geometry import MultiPolygon, Polygon
  bo = "<" if arg0_buf[0] == 1 else ">"
  gt = struct.unpack(bo + "I", arg0_buf[1:5])[0]
  off = 5
  polys = []
  if gt == 12:
    n_surf = struct.unpack(bo + "I", arg0_buf[off:off + 4])[0]
    off += 4
  elif gt == 10:
    n_surf = 1
    off = 0
  else:
    raise ValueError(f"Unexpected nonlinear WKB type {gt}")
  for _ in range(n_surf):
    s_bo = "<" if arg0_buf[off] == 1 else ">"
    s_gt = struct.unpack(s_bo + "I", arg0_buf[off + 1:off + 5])[0]
    off += 5
    if s_gt == 10:
      n_rings = struct.unpack(s_bo + "I", arg0_buf[off:off + 4])[0]
      off += 4
      rings = []
      for _ in range(n_rings):
        pts, off = _read_wkb_curve_ring(arg0_buf, off)
        rings.append(pts)
      if rings and len(rings[0]) >= 3:
        polys.append(Polygon(rings[0], rings[1:]))
    elif s_gt == 3:
      from shapely import wkb
      p = wkb.loads(arg0_buf[off - 5:])
      polys.append(p)
      break
  if not polys:
    return None
  return polys[0] if len(polys) == 1 else MultiPolygon(polys)


def parse_wkb_from_gpkg(arg0_blob):
  """Strips the GeoPackage GP header and returns a shapely geometry."""
  from shapely import wkb
  b = bytes(arg0_blob)
  if len(b) < 8 or b[:2] != b"GP":
    return wkb.loads(b)
  flags = b[3]
  env_ind = (flags >> 1) & 0x07
  env_sizes = {0: 0, 1: 32, 2: 48, 3: 48, 4: 64}
  hdr_len = 8 + env_sizes.get(env_ind, 0)
  w = b[hdr_len:]
  try:
    return wkb.loads(w)
  except NotImplementedError:
    return _linearise_multisurface(w)


def fast_clean_geom(arg0_geom, arg1_tol=0.0):
  """Repairs only invalid geometries for fast rasterisation."""
  if arg0_geom is None or arg0_geom.is_empty:
    return None
  g = arg0_geom if arg0_geom.is_valid else vsu.repair_polygon_geometry(arg0_geom)
  if g is None or g.is_empty:
    return None
  return g


def dissolve_geoms(arg0_geoms):
  """Collects polygon parts cleanly without expensive full-topology unioning."""
  from shapely.geometry import MultiPolygon
  polys = []
  for g in arg0_geoms:
    rg = fast_clean_geom(g, arg1_tol=0.0)
    if rg is None or rg.is_empty:
      continue
    if rg.geom_type == "Polygon":
      polys.append(rg)
    elif rg.geom_type == "MultiPolygon":
      polys.extend(rg.geoms)
    elif hasattr(rg, "geoms"):
      for sub in rg.geoms:
        if sub.geom_type == "Polygon":
          polys.append(sub)
        elif sub.geom_type == "MultiPolygon":
          polys.extend(sub.geoms)
  if not polys:
    return None
  return polys[0] if len(polys) == 1 else MultiPolygon(polys)


def interpolate_series(arg0_series, arg1_year, arg2_allow_extrap=True):
  """Interpolates (log-linearly when > 0, else linearly) from an attested {year: val} dict."""
  clean = {}
  for k, v in (arg0_series or {}).items():
    if v is None:
      continue
    try:
      fv = float(v)
      if math.isfinite(fv) and fv >= 0:
        clean[int(k)] = fv
    except Exception:
      continue
  if not clean:
    return None, None
  if arg1_year in clean:
    return clean[arg1_year], arg1_year
  ys = sorted(clean.keys())
  if arg1_year < ys[0]:
    if not arg2_allow_extrap:
      return None, None
    return clean[ys[0]], ys[0]
  if arg1_year > ys[-1]:
    if not arg2_allow_extrap:
      return None, None
    if len(ys) >= 2 and clean[ys[-2]] > 0 and clean[ys[-1]] > 0 and (arg1_year - ys[-1]) <= 20:
      r = math.log(clean[ys[-1]] / clean[ys[-2]]) / max(1, ys[-1] - ys[-2])
      r = max(-0.03, min(0.04, r))
      return clean[ys[-1]] * math.exp(r * (arg1_year - ys[-1])), ys[-1]
    return clean[ys[-1]], ys[-1]
  lo = max(y for y in ys if y < arg1_year)
  hi = min(y for y in ys if y > arg1_year)
  t = (arg1_year - lo) / float(hi - lo)
  v0, v1 = clean[lo], clean[hi]
  if v0 > 0 and v1 > 0:
    return math.exp(math.log(v0) * (1.0 - t) + math.log(v1) * t), lo
  return v0 * (1.0 - t) + v1 * t, lo


def read_geojson_shapes(arg0_path, arg1_name_prop="shapeName", arg2_fix_mojibake=False):
  """Reads GeoJSON polygons keyed by cleaned name -> shapely geometry."""
  gj = json.loads(Path(arg0_path).read_text(encoding="utf-8"))
  groups = defaultdict(list)
  for f in gj.get("features", []):
    props = f.get("properties") or {}
    nm = props.get(arg1_name_prop) or props.get("name") or props.get("NAME_1")
    if not nm or not f.get("geometry"):
      continue
    if arg2_fix_mojibake:
      nm = fix_mojibake(nm)
    g = fast_clean_geom(shape(f["geometry"]))
    if g is not None and not g.is_empty:
      groups[str(nm).strip()].append(g)
  return {k: dissolve_geoms(v) for k, v in groups.items() if v}


def read_zip_shapefile_groups(arg0_zip_path, arg1_shp_substr, arg2_key_col, arg3_skip_vals=None, arg4_filter_fn=None):
  """Reads a shapefile inside a zip archive and groups geometries by `arg2_key_col`."""
  skip = {norm_key(s) for s in (arg3_skip_vals or ())}
  groups = defaultdict(list)
  with zipfile.ZipFile(arg0_zip_path) as zf:
    matches = [n for n in zf.namelist() if n.endswith(".shp") and arg1_shp_substr in n]
    if not matches:
      raise FileNotFoundError(f"No shapefile matching {arg1_shp_substr} in {arg0_zip_path}")
    shp_name = matches[0]
    dbf_name = shp_name[:-4] + ".dbf"
    shp_bytes = zf.read(shp_name)
    dbf_bytes = zf.read(dbf_name)
    rdr = shapefile.Reader(
      shp=io.BytesIO(shp_bytes),
      dbf=io.BytesIO(dbf_bytes),
      encoding="utf-8",
      encodingErrors="replace",
    )
    fields = [f[0] for f in rdr.fields[1:]]
    idx = fields.index(arg2_key_col)
    if any("\ufffd" in str(rec[idx] or "") for rec in rdr.records()):
      rdr = shapefile.Reader(
        shp=io.BytesIO(shp_bytes),
        dbf=io.BytesIO(dbf_bytes),
        encoding="cp1252",
        encodingErrors="replace",
      )
    for rec, sr in zip(rdr.records(), rdr.shapes()):
      rec_dict = dict(zip(fields, rec))
      if arg4_filter_fn is not None and not arg4_filter_fn(rec_dict, sr):
        continue
      raw_k = str(rec[idx] or "").strip()
      if not raw_k or norm_key(raw_k) in skip:
        continue
      try:
        g = fast_clean_geom(shape(sr.__geo_interface__))
      except Exception:
        g = None
      if g is not None and not g.is_empty:
        groups[raw_k].append(g)
  return {k: dissolve_geoms(v) for k, v in groups.items() if v}


def extract_census_year_col(arg0_col_name):
  """Extracts 4-digit year integer from Statoids/CityPopulation date strings."""
  m = re.search(r"(\d{4})", str(arg0_col_name))
  return int(m.group(1)) if m else None


class QuipuDataStore:
  """Caches all raw HGIS polygons, OHM extracts, HGIS de las Indias, CONICET, IPUMS, and census tables."""

  def __init__(self):
    print("Loading census archive and OHM cache...", flush=True)
    self.enum_data = json.loads((RAW_DIR / "eda_part3_enumerations.json").read_text(encoding="utf-8"))
    self.colonial = self.enum_data["colonial_enumerations"]
    self.post = self.enum_data["post_independence_censuses"]

    # Load OHM South America features
    ohm_cache = RAW_DIR / "ohm_sa_admin.geojson"
    self.ohm_feats = json.loads(ohm_cache.read_text(encoding="utf-8")).get("features", [])
    self.ohm_parsed = []
    for f in self.ohm_feats:
      p = f.get("properties") or {}
      g_raw = f.get("geometry")
      if not g_raw:
        continue
      sd = parse_ohm_year(p.get("start_date"), -99999)
      ed = parse_ohm_year(p.get("end_date"), 99999)
      al = str(p.get("admin_level") or "")
      nm = str(p.get("name:en") or p.get("name") or "").strip()
      if not nm:
        continue
      g = fast_clean_geom(shape(g_raw))
      if g is None or g.is_empty:
        continue
      self.ohm_parsed.append((sd, ed, al, nm, g, str(p.get("id") or nm)))

    print("Loading HGIS de las Indias...", flush=True)
    # Load HGIS de las Indias tables & geometries
    self._init_hgis_indias()

    print("Loading geoBoundaries & IPUMS...", flush=True)
    # Load geoBoundaries
    self.gb_col = read_geojson_shapes(RAW_DIR / "geoboundaries/COL_ADM1.geojson")
    self.gb_ven = read_geojson_shapes(RAW_DIR / "geoboundaries/VEN_ADM1.geojson")
    self.gb_ecu = read_geojson_shapes(RAW_DIR / "geoboundaries/ECU_ADM1.geojson")
    self.gb_per = read_geojson_shapes(RAW_DIR / "geoboundaries/PER_ADM1.geojson")
    self.gb_bol = read_geojson_shapes(RAW_DIR / "geoboundaries/BOL_ADM1.geojson")
    self.gb_chl = read_geojson_shapes(RAW_DIR / "geoboundaries/CHL_ADM1.geojson", arg2_fix_mojibake=True)
    self.gb_ury = read_geojson_shapes(RAW_DIR / "geoboundaries/URY_ADM1.geojson")
    self.gb_flk = read_geojson_shapes(RAW_DIR / "geoboundaries/FLK_ADM0.geojson", arg1_name_prop="shapeName")

    # Load IPUMS historical polygons
    ipums_dir = RAW_DIR / "national_hgis/ipums_international"
    self.ipums_cl1960 = read_zip_shapefile_groups(
      ipums_dir / "geo1_cl1960.zip", "geo1_cl1960", "ADMIN_NAME", arg3_skip_vals=["Waterbodies"]
    )
    self.ipums_cl1982 = read_zip_shapefile_groups(
      ipums_dir / "geo1_cl1982_2017.zip", "geo1_cl1982_2017", "ADMIN_NAME", arg3_skip_vals=["Waterbodies"]
    )
    self.ipums_ar1970 = read_zip_shapefile_groups(
      ipums_dir / "geo1_ar1970_2010.zip", "geo1_ar1970_2010", "ADMIN_NAME"
    )
    self.sgs_geom = self.ipums_ar1970.get("South Georgia and South Sandwich Islands")

    print("Loading CONICET Argentina historical shapes...", flush=True)
    # Load CONICET Argentina historical censal polygons
    conicet_zip = RAW_DIR / "national_hgis/conicet_arg_1869_2022/Base_deptos_1869-2022.zip"
    no_malv = lambda rec, sr: "malvinas" not in str(rec.get("DEPTO", "")).lower() and sr.bbox[1] > -60.0
    self.arg_1869 = read_zip_shapefile_groups(conicet_zip, "Departamentos_1869.shp", "PROV_COD", arg4_filter_fn=no_malv)
    self.arg_1895 = read_zip_shapefile_groups(conicet_zip, "Departamentos_1895.shp", "PROV_COD", arg4_filter_fn=no_malv)
    self.arg_1914 = read_zip_shapefile_groups(conicet_zip, "Departamentos_1914.shp", "PROV_COD", arg4_filter_fn=no_malv)
    self.arg_1947 = read_zip_shapefile_groups(conicet_zip, "Departamentos_1947_2026v2.shp", "PROV_COD", arg4_filter_fn=no_malv)

    # Precompile national population series
    self._init_census_series()
    print("QuipuDataStore ready.", flush=True)

  def _init_hgis_indias(self):
    hdir = RAW_DIR / "national_hgis/hgis_indias_1701_1808"
    self.hgis_entidades = {}
    with open(hdir / "entidades.tab", encoding="utf-8-sig", errors="replace") as f:
      for row in csv.DictReader(f, delimiter="\t"):
        eid = row["Entidad"].strip('"')
        self.hgis_entidades[eid] = {
          "nombre": row["Nombre"].strip('"'),
          "tipo": row["tipo"].strip('"'),
          "prov": row["Provincia_generica"].strip('"'),
          "reg": row["Reg"].strip('"'),
        }

    self.hgis_lcg_links = []
    lines = (hdir / "LCG_All_levels.tab").read_text(encoding="utf-8-sig", errors="replace").splitlines()
    hdr = [x.strip('"') for x in lines[0].strip('"').split(";")]
    for ln in lines[1:]:
      parts = [x.strip('"') for x in ln.strip('"').split(";")]
      if len(parts) < 8:
        continue
      row = dict(zip(hdr, parts))
      try:
        s_yr = int(row["START"])
        e_yr = int(row["END"])
      except Exception:
        continue
      eid = row["Entidad"]
      ent = self.hgis_entidades.get(eid)
      if not ent or ent["reg"] not in ("PER", "QUI", "NGR", "VEN", "CHL", "RPL", "CHA"):
        continue
      self.hgis_lcg_links.append((row["Polygon"], eid, s_yr, e_yr, row["Nivel"]))

    needed_ilcgs = {row[0] for row in self.hgis_lcg_links}
    con_geom = sqlite3.connect(str(hdir / "the_geom.gpkg"))
    self.hgis_poly_geom = {}
    for ilcg_id, reg, prov1, blob in con_geom.execute("SELECT ILCG_ID, Region, Province_1, geom FROM LCG"):
      if ilcg_id not in needed_ilcgs:
        continue
      g = fast_clean_geom(parse_wkb_from_gpkg(blob))
      if g is None:
        continue
      if ilcg_id in self.hgis_poly_geom:
        prev_r, prev_p, prev_g = self.hgis_poly_geom[ilcg_id]
        self.hgis_poly_geom[ilcg_id] = (prev_r, prev_p, dissolve_geoms([prev_g, g]))
      else:
        self.hgis_poly_geom[ilcg_id] = (reg, prov1, g)
    con_geom.close()

    # Load demografia_territorios.gpkg counts by Entidad_ID
    self.hgis_demo_by_ent = defaultdict(dict)
    con_dem = sqlite3.connect(str(RAW_DIR / "hgis_indias/demografia_territorios.gpkg"))
    sql = "SELECT it_Entidad_ID, it_year, it_Población FROM demografia_territorios WHERE it_REG IN ('PER','QUI','NGR','VEN','CHL','RPL','CHA') AND it_Población IS NOT NULL"
    for eid, yr_val, pop_val in con_dem.execute(sql):
      try:
        y = int(yr_val)
        p = float(str(pop_val).replace(",", "").strip())
      except Exception:
        continue
      if eid and math.isfinite(p) and p >= 0:
        self.hgis_demo_by_ent[str(eid)][y] = p
    con_dem.close()

  def _init_census_series(self):
    # --- COLOMBIA ---
    col = self.post["colombia"]
    self.col_series = defaultdict(dict)
    for k, v in col["historical_1835_1851_provinces_documented"].get("1835", {}).items():
      self.col_series[norm_key(k)][1835] = v
    for k, v in col["historical_1835_1851_provinces_documented"].get("1851", {}).items():
      self.col_series[norm_key(k)][1851] = v
    for k, v in col["census_1870_sovereign_states"].items():
      self.col_series[norm_key(k)][1870] = v
    for k, v in col["census_1918_14_departments"].items():
      if k != "notes" and isinstance(v, (int, float)):
        self.col_series[norm_key(k)][1918] = v
    for uname, uvals in col["statoids_1912_2005"].get("units", {}).items():
      nk = norm_key(uname)
      for ccol, val in uvals.items():
        cy = extract_census_year_col(ccol)
        if cy and isinstance(val, (int, float)) and val >= 1000:
          self.col_series[nk][cy] = val
    for uname, uvals in col["citypopulation_1985_2023"].get("units", {}).items():
      nk = norm_key(uname)
      if "bogota" in nk:
        nk = "distrito capital"
      elif "san andres" in nk:
        nk = "san andres y providencia"
      for ccol, val in uvals.items():
        cy = extract_census_year_col(ccol)
        if cy and isinstance(val, (int, float)):
          self.col_series[nk][cy] = val
    for uname, val in col.get("dane_2024_projection_33_units", {}).items():
      nk = norm_key(uname)
      if "bogota" in nk:
        nk = "distrito capital"
      elif "san andres" in nk:
        nk = "san andres y providencia"
      if isinstance(val, (int, float)):
        self.col_series[nk][2024] = val
    # Reconcile Bogotá D.E. vs Cundinamarca excl. Bogotá across 1951-1985
    self.col_cundinamarca_combined = {
      1870: 409602, 1912: 715610, 1918: 773072, 1938: 1174607, 1950: 1624044, 1964: 2817436,
    }
    self.col_series["distrito capital"][1950] = 648324
    self.col_series["distrito capital"][1964] = 1697311
    self.col_series["distrito capital"][1973] = 2530467
    self.col_series["cundinamarca"][1950] = 1624044 - 648324
    self.col_series["cundinamarca"][1964] = 1120125
    self.col_series["cundinamarca"][1973] = 1125642
    # Harmonised pre-split / post-split bridge dict for Caldas, Bolívar, Magdalena, Boyacá, Vaupés
    self.col_split_bridge = {
      "caldas_combined_1973": 650325 + 300075 + 431925,
      "caldas_1964_excl": 1455872 * 650325 / (650325 + 300075 + 431925),
      "quindio_1964": 1455872 * 300075 / (650325 + 300075 + 431925),
      "risaralda_1964": 1455872 * 431925 / (650325 + 300075 + 431925),
      "bolivar_combined_1973": 758400 + 355925,
      "bolivar_1964_excl": 1006347 * 758400 / (758400 + 355925),
      "sucre_1964": 1006347 * 355925 / (758400 + 355925),
      "magdalena_combined_1973": 510475 + 321850,
      "magdalena_1964_excl": 789410 * 510475 / (510475 + 321850),
      "cesar_1964": 789410 * 321850 / (510475 + 321850),
      "boyaca_combined_1985": 1209739 + 147472,
      "boyaca_1973_excl": 1054475 * 1209739 / (1209739 + 147472),
      "casanare_1973": 1054475 * 147472 / (1209739 + 147472),
      "vaupes_combined_1985": 26178 + 47073,
      "vaupes_1973_excl": 17700 * 26178 / (26178 + 47073),
      "guaviare_1973": 17700 * 47073 / (26178 + 47073),
    }

    # --- ANDEAN BOLIVIA (PRETA-harmonised 6 departments) ---
    self.bol_series = {}
    bol_eda = self.post.get("andean_bolivia", {}).get("andean_6_departments", {})
    for dname, dvals in (bol_eda or BOLIVIA_ANDEAN_SERIES).items():
      self.bol_series[dname] = {int(k): v for k, v in dvals.items() if str(k).isdigit() and isinstance(v, (int, float))}

    # --- VENEZUELA ---
    ven = self.post["venezuela"]
    self.ven_series = defaultdict(dict)
    for uname, uvals in ven.get("historical_1873_1936_ula_ine", {}).items():
      nk = norm_key(uname)
      for cy_str, val in uvals.items():
        if cy_str.isdigit() and isinstance(val, (int, float)):
          # Skip documented 1926 indigenous-inclusion spike on Amazonas
          if nk == "amazonas" and int(cy_str) == 1926:
            continue
          self.ven_series[nk][int(cy_str)] = val
    for uname, uvals in ven["statoids_1926_2011"].get("units", {}).items():
      nk = norm_key(uname)
      if nk == "distrito federal":
        nk = "distrito capital"
      elif nk == "vargas":
        nk = "la guaira"
      for ccol, val in uvals.items():
        cy = extract_census_year_col(ccol)
        if cy and isinstance(val, (int, float)):
          if nk == "amazonas" and cy == 1926:
            continue
          self.ven_series[nk][cy] = val
    for uname, uvals in ven["citypopulation_2001_2019"].get("units", {}).items():
      nk = norm_key(uname)
      if nk == "vargas":
        nk = "la guaira"
      for ccol, val in uvals.items():
        cy = extract_census_year_col(ccol)
        if cy and isinstance(val, (int, float)):
          self.ven_series[nk][cy] = val
    for uname, val in ven.get("ine_2024_projection", {}).items():
      if isinstance(val, (int, float)):
        self.ven_series[norm_key(uname)][2024] = val

    # --- ECUADOR ---
    ecu = self.post["ecuador"]
    self.ecu_series = defaultdict(dict)
    for uname, uvals in ecu.get("historical_provinces_1889_1909", {}).items():
      nk = norm_key(uname)
      if "cotopaxi" in nk:
        nk = "cotopaxi"
      for cy_str, val in uvals.items():
        if cy_str.isdigit() and isinstance(val, (int, float)):
          self.ecu_series[nk][int(cy_str)] = val
    for uname, uvals in ecu["statoids_1933_2010"].get("units", {}).items():
      nk = norm_key(uname)
      if "disputed" in nk:
        continue
      for ccol, val in uvals.items():
        cy = extract_census_year_col(ccol)
        if cy and isinstance(val, (int, float)):
          self.ecu_series[nk][cy] = val
    # Verified INEC III Censo 1974 Oriente split
    self.ecu_series["morona santiago"][1974] = 53325
    self.ecu_series["napo"][1974] = 62186
    self.ecu_series["pastaza"][1974] = 23465
    self.ecu_series["zamora chinchipe"][1974] = 34493
    for uname, uvals in ecu["citypopulation_1990_2022"].get("units", {}).items():
      nk = norm_key(uname)
      for ccol, val in uvals.items():
        cy = extract_census_year_col(ccol)
        if cy and isinstance(val, (int, float)):
          self.ecu_series[nk][cy] = val

    # --- PERU ---
    per = self.post["peru"]
    self.per_series = defaultdict(dict)
    for uname, uvals in per["statoids_1876_2007"].get("units", {}).items():
      nk = norm_key(uname)
      for ccol, val in uvals.items():
        if "1907" in str(ccol):
          continue
        cy = extract_census_year_col(ccol)
        if cy and isinstance(val, (int, float)):
          self.per_series[nk][cy] = val
    for uname, uvals in per["citypopulation_1993_2025"].get("units", {}).items():
      nk = norm_key(uname)
      for ccol, val in uvals.items():
        cy = extract_census_year_col(ccol)
        if cy and isinstance(val, (int, float)):
          self.per_series[nk][cy] = val
    for uname, val in per.get("inei_2024_projection", {}).items():
      if isinstance(val, (int, float)):
        self.per_series[norm_key(uname)][2024] = val
    lima_sep = per.get("citypopulation_1993_2025", {}).get("lima_province_separate", {})
    for cy_str, val in lima_sep.items():
      if str(cy_str).isdigit() and isinstance(val, (int, float)):
        self.per_series["lima metropolitana"][int(cy_str)] = val
    lima_bd = per.get("inei_2024_lima_breakdown", {})
    if "Lima_Metropolitana" in lima_bd:
      self.per_series["lima metropolitana"][2024] = lima_bd["Lima_Metropolitana"]
    if "Lima_Provincias" in lima_bd:
      self.per_series["lima provincias"][2024] = lima_bd["Lima_Provincias"]

    # --- CHILE ---
    chl = self.post["chile"]
    self.chl_hist_prov = defaultdict(dict)
    for cy_str, udict in chl["historical_provinces_1835_1885_1920_1930_documented"].items():
      cy = int(cy_str)
      for uname, val in udict.items():
        if isinstance(val, (int, float)):
          self.chl_hist_prov[norm_chl_prov(uname)][cy] = val
    for cy, key in ((1895, "census_1895_provinces"), (1907, "census_1907_provinces")):
      for uname, val in chl.get(key, {}).items():
        if isinstance(val, (int, float)):
          self.chl_hist_prov[norm_chl_prov(uname)][cy] = val
    # Load Statoids 1940, 1952, 1970 province censuses (skipping *_est approximations)
    for uname, uvals in chl.get("statoids_provinces_1910_1970", {}).items():
      nk = norm_chl_prov(uname)
      for ccol, val in uvals.items():
        if str(ccol).isdigit() and isinstance(val, (int, float)):
          self.chl_hist_prov[nk][int(ccol)] = val
    for uname, val in chl.get("census_1960_provinces", {}).items():
      if isinstance(val, (int, float)):
        self.chl_hist_prov[norm_chl_prov(uname)][1960] = val
    # Attested X Censo Nacional de Chile 1930: Territorio de Aysén (created Dec 1927)
    self.chl_hist_prov["aysen"][1930] = 9711

    self.chl_reg_16 = defaultdict(dict)
    for uname, uvals in chl["citypopulation_regions_1982_2024"].get("units", {}).items():
      nk = norm_chl_reg(uname)
      for ccol, val in uvals.items():
        cy = extract_census_year_col(ccol)
        if cy and isinstance(val, (int, float)):
          self.chl_reg_16[nk][cy] = val
    # Compute 1970 and 1982 anchors for pre-2018 historical region groupings
    self.chl_reg_statoids = defaultdict(dict)
    for uname, uvals in chl["statoids_regions_1982_2012"].get("units", {}).items():
      nk = norm_chl_reg(uname)
      for ccol, val in uvals.items():
        cy = extract_census_year_col(ccol)
        if cy and isinstance(val, (int, float)):
          self.chl_reg_statoids[nk][cy] = val
    self.chl_reg_1970 = {
      "tarapaca": self.chl_hist_prov["tarapaca"].get(1970, 174981),
      "antofagasta": self.chl_hist_prov["antofagasta"].get(1970, 251906),
      "atacama": self.chl_hist_prov["atacama"].get(1970, 152616),
      "coquimbo": self.chl_hist_prov["coquimbo"].get(1970, 340215),
      "valparaiso": self.chl_hist_prov["aconcagua"].get(1970, 0) + self.chl_hist_prov["valparaiso"].get(1970, 0),
      "region metropolitana de santiago": self.chl_hist_prov["santiago"].get(1970, 3230790),
      "ohiggins": self.chl_hist_prov["ohiggins"].get(1970, 0) + self.chl_hist_prov["colchagua"].get(1970, 0),
      "maule": sum(self.chl_hist_prov[k].get(1970, 0) for k in ("curico", "talca", "maule", "linares")),
      "biobio": sum(self.chl_hist_prov[k].get(1970, 0) for k in ("nuble", "concepcion", "arauco", "bio bio")),
      "la araucania": self.chl_hist_prov["malleco"].get(1970, 0) + self.chl_hist_prov["cautin"].get(1970, 0),
      "los lagos": sum(self.chl_hist_prov[k].get(1970, 0) for k in ("valdivia", "osorno", "llanquihue", "chiloe")),
      "aysen": self.chl_hist_prov["aysen"].get(1970, 48858),
      "magallanes": self.chl_hist_prov["magallanes"].get(1970, 89443),
    }

    # --- ARGENTINA ---
    arg = self.post["argentina"]
    self.arg_series = defaultdict(dict)
    arg_alias = {
      "buenos aires provincia": "buenos aires",
      "capital federal": "ciudad autonoma de buenos aires",
      "ciudad de buenos aires": "ciudad autonoma de buenos aires",
      "territorio nacional de la tierra del fuego": "tierra del fuego",
    }
    for cy, wkey in ((1869, "wiki_1869"), (1895, "wiki_1895"), (1914, "wiki_1914"), (1947, "wiki_1947")):
      for uname, val in arg.get(wkey, {}).items():
        if not isinstance(val, (int, float)) or "total" in uname.lower() or "extranjero" in uname.lower() or "ejercito" in uname.lower() or "calculada" in uname.lower() or "no censada" in uname.lower():
          continue
        nk = arg_alias.get(norm_key(uname), norm_key(uname))
        self.arg_series[nk][cy] = val
    # Verified 1895 Tierra del Fuego count = 477
    self.arg_series["tierra del fuego"][1895] = 477
    for uname, uvals in arg["statoids_1895_2010"].get("units", {}).items():
      nk = arg_alias.get(norm_key(uname), norm_key(uname))
      if "federal" in nk or "ciudad" in nk:
        nk = "ciudad autonoma de buenos aires"
      for ccol, val in uvals.items():
        cy = extract_census_year_col(ccol)
        if cy and isinstance(val, (int, float)):
          if nk == "tierra del fuego" and cy == 1895:
            val = 477
          self.arg_series[nk][cy] = val
    for uname, uvals in arg["citypopulation_1991_2022"].get("units", {}).items():
      nk = norm_key(uname)
      for ccol, val in uvals.items():
        cy = extract_census_year_col(ccol)
        if cy and isinstance(val, (int, float)):
          self.arg_series[nk][cy] = val

    # --- URUGUAY ---
    ury = self.post["uruguay"]
    self.ury_series = defaultdict(dict)
    for uname, uvals in ury["historical_1852_1860_1908"].items():
      if uname == "National_total":
        continue
      nk = "lavalleja" if "lavalleja" in uname.lower() else norm_key(uname)
      for cy_str, val in uvals.items():
        if cy_str.isdigit() and isinstance(val, (int, float)):
          self.ury_series[nk][int(cy_str)] = val
    for uname, uvals in ury["statoids_1908_2011"].get("units", {}).items():
      nk = norm_key(uname)
      for ccol, val in uvals.items():
        cy = extract_census_year_col(ccol)
        if cy and isinstance(val, (int, float)):
          self.ury_series[nk][cy] = val
    for uname, uvals in ury["citypopulation_1975_2026"].get("units", {}).items():
      nk = norm_key(uname)
      for ccol, val in uvals.items():
        cy = extract_census_year_col(ccol)
        if cy and isinstance(val, (int, float)):
          self.ury_series[nk][cy] = val

    # --- FALKLANDS & SOUTH GEORGIA ---
    flk_c = self.post["falklands_and_south_atlantic"]["falkland_islands_censuses_1851_2021"]
    self.flk_series = {int(k): v["total_population"] for k, v in flk_c.items() if v.get("total_population") is not None}


def build_precolumbian_units(arg0_store, arg1_year):
  """Builds attested Pre-Columbian Andean polities from OHM (100..1500)."""
  units = []
  al2_list = []
  al4_list = []
  for sd, ed, al, nm, g, fid in arg0_store.ohm_parsed:
    if not (sd <= arg1_year <= ed):
      continue
    if "viceroyalty of the indies" in nm.lower():
      continue
    if al == "2":
      al2_list.append((nm, g, fid))
    elif al == "4" and arg1_year == 1500:
      al4_list.append((nm, g, fid))

  if arg1_year == 1500:
    # Base suyu layer first, then 116 wamani on top so no interior hole forms
    for nm, g, fid in al2_list:
      if nm in ("Inca Empire",):
        continue
      units.append({
        "code": f"ohm_{arg1_year}_{norm_key(nm).replace(' ', '_')}",
        "name": nm,
        "geometry": g,
        "population": None,
        "source": "ohm_andean_hgis",
        "source_year": arg1_year,
        "border_source": "ohm_historical_suyu",
        "is_island": False,
        "is_city_state": False,
        "is_survey_border": False,
        "historically_invariant_border": False,
        "priority": 1,
      })
    for nm, g, fid in al4_list:
      units.append({
        "code": f"ohm_{arg1_year}_{norm_key(nm).replace(' ', '_')}",
        "name": nm,
        "geometry": g,
        "population": None,
        "source": "ohm_inca_wamani",
        "source_year": arg1_year,
        "border_source": "ohm_historical_wamani",
        "is_island": False,
        "is_city_state": False,
        "is_survey_border": False,
        "historically_invariant_border": False,
        "priority": 2,
      })
  else:
    # Sort largest first so smaller overlapping cores stay visible
    al2_list.sort(key=lambda item: item[1].area, reverse=True)
    for nm, g, fid in al2_list:
      units.append({
        "code": f"ohm_{arg1_year}_{norm_key(nm).replace(' ', '_')}",
        "name": nm,
        "geometry": g,
        "population": None,
        "source": "ohm_andean_hgis",
        "source_year": arg1_year,
        "border_source": "ohm_historical_polity",
        "is_island": False,
        "is_city_state": False,
        "is_survey_border": False,
        "historically_invariant_border": False,
        "priority": 1,
      })
  return units


def build_colonial_1600_units(arg0_store):
  """Builds 1600 early Spanish Habsburg Viceroyalty of Peru & frontier units from OHM."""
  units = []
  al2_list = []
  al4_list = []
  for sd, ed, al, nm, g, fid in arg0_store.ohm_parsed:
    if not (sd <= 1600 <= ed):
      continue
    if nm in ("Barbados", "Spanish Trinidad", "Viceroyalty of New Spain"):
      continue
    if al == "2":
      al2_list.append((nm, g))
    elif al == "4":
      if nm in ("Margarita", "Margarita Province"):
        nm = "Isla Margarita"
      elif nm == "Caracas":
        nm = "Province of Caracas"
      al4_list.append((nm, g))
  for nm, g in al2_list:
    units.append({
      "code": f"ohm_1600_{norm_key(nm).replace(' ', '_')}",
      "name": nm,
      "geometry": g,
      "population": None,
      "source": "ohm_colonial_hgis",
      "source_year": 1600,
      "border_source": "ohm_historical_audiencia",
      "is_island": False,
      "is_city_state": False,
      "is_survey_border": False,
      "historically_invariant_border": False,
      "priority": 1,
    })
  by_name = defaultdict(list)
  for nm, g in al4_list:
    by_name[nm].append(g)
  for nm, glist in by_name.items():
    units.append({
      "code": f"ohm_1600_{norm_key(nm).replace(' ', '_')}",
      "name": nm,
      "geometry": dissolve_geoms(glist),
      "population": None,
      "source": "ohm_colonial_hgis",
      "source_year": 1600,
      "border_source": "ohm_historical_province",
      "is_island": "margarita" in nm.lower(),
      "is_city_state": False,
      "is_survey_border": False,
      "historically_invariant_border": False,
      "priority": 2,
    })
  return units


def lookup_hgis_colonial_pop(arg0_store, arg1_year, arg2_reg, arg3_level_name, arg4_ent_ids):
  """Looks up attested late-colonial enumeration for HGIS de las Indias units."""
  col = arg0_store.colonial
  nk = norm_key(arg3_level_name)
  if arg1_year >= 1785 and arg2_reg == "PER":
    gt = col["peru_gil_de_taboada_1791_1795"]["guia_peru_statoids_7_intendancies"]
    alias = {
      "cuzco": "Cuzco", "huamanga": "Guamanga", "huancavelica": "Guancavelica",
      "lima": "Lima", "tarma": "Tarma", "trujillo": "Truxillo", "arequipa": "Arequipa",
    }
    if nk in alias and alias[nk] in gt:
      return gt[alias[nk]], "gil_de_taboada_1795", 1795
    if nk == "puno" and arg1_year >= 1796:
      return col["peru_gil_de_taboada_1791_1795"]["puno_1796_reincorporation"]["population"], "unanue_1796", 1796
  if arg1_year >= 1785 and arg2_reg == "CHA":
    if nk == "puno":
      return 156000, "charcas_puno_1796", 1796
    if nk == "la paz":
      return 225000, "charcas_viedma_est", 1796
    if nk == "cochabamba":
      return 190000, "viedma_1793", 1793
    if nk == "potosi":
      return 210000, "charcas_late_colonial", 1796
    if nk == "charcas":
      return 135000, "charcas_late_colonial", 1796
  if arg1_year >= 1775 and arg2_reg == "CHL":
    if arg1_year < 1785:
      c77 = col["chile_1777_1778_and_1813"]["censo_1777_1778_obispado_santiago"]["corregimientos"]
      for cname, cinfo in c77.items():
        if norm_key(cname) == nk and isinstance(cinfo.get("total"), (int, float)):
          return cinfo["total"], "censo_jauregui_1778", 1778
    else:
      oh = col["chile_1777_1778_and_1813"]["matriculas_1791_1793_ohiggins"]
      if arg1_year >= 1808 and "santiago" in nk:
        return 520000, "censo_egana_1813_est", 1813
      if arg1_year >= 1808 and "concepcion" in nk:
        return 260000, "censo_egana_1813_est", 1813
      if "santiago" in nk:
        return oh["Obispado_de_Santiago"], "matriculas_ohiggins_1792", 1792
      if "concepcion" in nk:
        return oh["Obispado_de_Concepcion"], "matriculas_ohiggins_1792", 1792
  if arg1_year >= 1775 and arg2_reg == "NGR":
    tov = col["new_granada_carlos_iii_1778"]["provinces_igac_tovar_1778"]
    for tname, tinfo in tov.items():
      if norm_key(tname) == nk and isinstance(tinfo.get("population"), (int, float)):
        return tinfo["population"], "censo_carlos_iii_1778", 1778
    if nk == "popayan":
      return 100192, "censo_carlos_iii_1779", 1779
  if arg1_year >= 1775 and arg2_reg == "RPL":
    if arg1_year >= 1785:
      if "salta" in nk:
        return 117354 if arg1_year < 1795 else 127071, "rpl_intendencia_census", 1789 if arg1_year < 1795 else 1795
      if "cordoba" in nk:
        return 73613, "rpl_intendencia_census", 1785
    else:
      if nk == "salta":
        return 11565, "vertiz_1778_partido", 1778
      if nk == "cordoba":
        return 40203, "hgis_vertiz_1778_partido", 1778
    if "buenos aires" in nk:
      return 72000, "vertiz_1778_viceroyalty_est", 1778
  if arg1_year >= 1780 and arg2_reg == "QUI" and nk == "maynas":
    maynas_val, maynas_sy = interpolate_series({1780: 9770, 1782: 9270, 1789: 12000, 1814: 25641}, arg1_year)
    return maynas_val, "padron_sanchez_rangel_hgis", min(arg1_year, 1814) if arg1_year >= 1795 else (maynas_sy or 1789)
  if arg1_year >= 1780 and arg2_reg == "CHL" and nk == "chiloe":
    return 26703, "padron_hurtado_hgis_1784", 1784
  if arg1_year >= 1770 and arg2_reg == "VEN":
    hm = col["venezuela_marti_humboldt_1771_1800"]["humboldt_1800_and_brito_figueroa_provinces"]
    if "caracas" in nk:
      return 389000 if arg1_year >= 1795 else 333010, "marti_humboldt_venezuela", 1787 if arg1_year < 1795 else 1800
    if "maracaibo" in nk:
      rng = hm["Maracaibo"].get("with_merida_trujillo_range") or hm["Maracaibo"].get("humboldt_range", [45000, 65000])
      return 0.5 * (rng[0] + rng[1]), "humboldt_1800", 1800
    if "cumana" in nk or "andalusia" in nk:
      return hm["Cumana_Nueva_Andalucia"].get("humboldt_approx", 60000), "humboldt_1800", 1800
    if "barcelona" in nk:
      return hm["Barcelona"].get("humboldt_approx", 50000), "humboldt_1800", 1800
    if "guayana" in nk:
      return hm["Guayana"].get("humboldt_approx", 40000), "humboldt_1800", 1800
    if "barinas" in nk:
      rng = hm["Barinas"].get("scholarly_range") or hm["Barinas"].get("humboldt_range", [70000, 75000])
      return 0.5 * (rng[0] + rng[1]), "humboldt_1800", 1800
    if "margarita" in nk:
      return hm["Margarita"].get("humboldt_approx", 18000), "humboldt_1800", 1800

  # Fallback: direct demografia_territorios.gpkg match within +-20 years
  best_pop, best_yr, best_diff = None, None, 99
  for eid in arg4_ent_ids:
    for dy, dp in arg0_store.hgis_demo_by_ent.get(eid, {}).items():
      diff = abs(dy - arg1_year)
      if diff <= 20 and diff < best_diff:
        best_pop, best_yr, best_diff = dp, dy, diff
  if best_pop is not None:
    return best_pop, "hgis_demografia_territorios", best_yr
  return None, "hgis_de_las_indias", arg1_year


def build_hgis_colonial_units(arg0_store, arg1_year):
  """Builds 1700..1810 colonial units from HGIS de las Indias (1701..1808) + colonial censuses."""
  hgis_yr = min(1808, max(1701, arg1_year))
  poly_by_level = defaultdict(dict)
  for poly_id, eid, s_yr, e_yr, nivel in arg0_store.hgis_lcg_links:
    if s_yr <= hgis_yr <= e_yr and poly_id in arg0_store.hgis_poly_geom:
      poly_by_level[poly_id][nivel] = eid

  grouped = defaultdict(lambda: {"geoms": [], "eids": set(), "reg": None, "nivel": None, "nombre": None})
  for poly_id, (p_reg, p_prov1, geom) in arg0_store.hgis_poly_geom.items():
    lvls = poly_by_level.get(poly_id)
    if not lvls:
      continue
    # Choose canonical historical tier: Intendencia >= 1785 for Bourbon regions, else Provincia/Jurisdiccion, else Fronteras
    chosen_eid = None
    chosen_nivel = None
    reg_hint = None
    for cand_niv in ("Intendencia", "Jurisdiccion", "Provincia", "Fronteras", "Audiencia"):
      if cand_niv in lvls:
        reg_hint = arg0_store.hgis_entidades[lvls[cand_niv]]["reg"]
        break
    if arg1_year >= 1785 and reg_hint in ("PER", "CHA", "RPL", "CHL", "VEN") and "Intendencia" in lvls:
      chosen_nivel = "Intendencia"
      chosen_eid = lvls["Intendencia"]
    elif arg1_year == 1780 and reg_hint in ("NGR",) and "Provincia" in lvls:
      chosen_nivel = "Provincia"
      chosen_eid = lvls["Provincia"]
    elif "Jurisdiccion" in lvls:
      chosen_nivel = "Jurisdiccion"
      chosen_eid = lvls["Jurisdiccion"]
    elif "Provincia" in lvls:
      chosen_nivel = "Provincia"
      chosen_eid = lvls["Provincia"]
    elif "Fronteras" in lvls:
      chosen_nivel = "Fronteras"
      chosen_eid = lvls["Fronteras"]
    elif "Audiencia" in lvls:
      chosen_nivel = "Audiencia"
      chosen_eid = lvls["Audiencia"]
    else:
      continue

    ent = arg0_store.hgis_entidades[chosen_eid]
    uname = ent["nombre"]
    reg = ent["reg"]
    if chosen_nivel in ("Jurisdiccion", "Provincia"):
      if "popayan" in norm_key(uname):
        uname = "Popayán"
      elif "tunja" in norm_key(uname):
        uname = "Tunja"
      elif norm_key(uname) == "santa fe":
        uname = "Santa Fe"
    key = (reg, uname)
    grouped[key]["geoms"].append(geom)
    grouped[key]["eids"].add(chosen_eid)
    grouped[key]["reg"] = reg
    if grouped[key]["nivel"] is None or chosen_nivel in ("Jurisdiccion", "Intendencia", "Provincia"):
      grouped[key]["nivel"] = chosen_nivel
    grouped[key]["nombre"] = uname

  reg_labels = {"NGR": "New Granada", "RPL": "Río de la Plata", "PER": "Peru", "VEN": "Venezuela", "CHA": "Charcas", "CHL": "Chile", "QUI": "Quito"}
  name_reg_counts = defaultdict(set)
  for (reg, uname) in grouped:
    name_reg_counts[norm_key(uname)].add(reg)

  units = []
  for (reg, uname), info in sorted(grouped.items()):
    nivel = info["nivel"]
    dg = dissolve_geoms(info["geoms"])
    if dg is None:
      continue
    pop_val = None
    pop_src = f"hgis_de_las_indias_{hgis_yr}"
    pop_yr = hgis_yr
    if nivel != "Fronteras":
      lookup_nm = "Santafe" if (reg == "NGR" and norm_key(uname) == "santa fe") else uname
      pop_val, pop_src, pop_yr = lookup_hgis_colonial_pop(arg0_store, arg1_year, reg, lookup_nm, info["eids"])
    disp_nm = f"{uname} ({reg_labels.get(reg, reg)})" if len(name_reg_counts[norm_key(uname)]) > 1 else uname
    prio = 1 if nivel == "Fronteras" else (2 if nivel in ("Audiencia", "Intendencia") else 3)
    units.append({
      "code": f"hgis_{hgis_yr}_{reg}_{norm_key(uname).replace(' ', '_')}",
      "name": disp_nm,
      "geometry": dg,
      "population": pop_val,
      "source": pop_src,
      "source_year": min(arg1_year, pop_yr) if pop_yr else hgis_yr,
      "border_source": f"hgis_de_las_indias_{hgis_yr}",
      "is_island": any(k in norm_key(uname) for k in ("margarita", "chiloe", "juan fernandez", "malvinas", "falkland")),
      "is_city_state": "callao" in norm_key(uname),
      "is_survey_border": False,
      "historically_invariant_border": False,
      "priority": prio,
    })

  if arg1_year >= 1764 and "Falkland Islands" in arg0_store.gb_flk:
    units.append({
      "code": f"flk_{arg1_year}",
      "name": "Falkland Islands",
      "geometry": arg0_store.gb_flk["Falkland Islands"],
      "population": None,
      "source": "colonial_atlantic_record",
      "source_year": arg1_year,
      "border_source": "primary_hgis_flk",
      "is_island": True,
      "is_city_state": False,
      "is_survey_border": False,
      "historically_invariant_border": True,
      "priority": 4,
    })
  if arg1_year >= 1775 and arg0_store.sgs_geom is not None:
    units.append({
      "code": f"sgs_{arg1_year}",
      "name": "South Georgia",
      "geometry": arg0_store.sgs_geom,
      "population": None,
      "source": "colonial_atlantic_record",
      "source_year": arg1_year,
      "border_source": "primary_hgis_sgs",
      "is_island": True,
      "is_city_state": False,
      "is_survey_border": False,
      "historically_invariant_border": True,
      "priority": 4,
    })
  return units


def build_ohm_1820_units(arg0_store):
  """Builds 1820 independence-era South American divisions from OHM + Falklands."""
  units = []
  by_name = defaultdict(list)
  for sd, ed, al, nm, g, fid in arg0_store.ohm_parsed:
    if not (sd <= 1820 <= ed):
      continue
    if al not in ("4", "2"):
      continue
    if (
      nm in ("Barbados", "Colony of Barbados", "Colony of Trinidad", "Colony of Tobago", "Kingdom of Brazil", "Capitania de Rio Grande de São Pedro do Sul")
      or "panama" in norm_key(nm)
      or "istmo" in norm_key(nm)
      or "isthmus" in norm_key(nm)
    ):
      continue
    prio = 1 if al == "2" else 2
    by_name[(prio, nm)].append(g)
  for (prio, nm), glist in by_name.items():
    units.append({
      "code": f"ohm_1820_{norm_key(nm).replace(' ', '_')}",
      "name": nm,
      "geometry": dissolve_geoms(glist),
      "population": None,
      "source": "ohm_independence_1820",
      "source_year": 1820,
      "border_source": "ohm_historical_1820",
      "is_island": "falkland" in nm.lower() or "margarita" in nm.lower(),
      "is_city_state": "callao" in nm.lower(),
      "is_survey_border": False,
      "historically_invariant_border": False,
      "priority": prio,
    })
  return units


def add_post_colombia(arg0_store, arg1_year, arg2_units):
  """Adds Colombia historical departments/states for 1830..2026."""
  gb = arg0_store.gb_col
  if arg1_year < 1886:
    # Use OHM Sovereign States (1857-1885) / New Granada provinces (1830-1856)
    col_ohm_names = {
      "antioquia", "bolivar", "boyaca", "cauca", "cundinamarca", "magdalena",
      "santander", "tolima", "cartagena", "mompos", "bogota", "tunja",
      "santa marta", "riohacha", "socorro", "pamplona", "mariquita", "popayan",
      "neiva", "choco", "casanare", "panama",
    }
    matched = []
    for sd, ed, al, nm, g, fid in arg0_store.ohm_parsed:
      if sd <= arg1_year <= ed and al == "4":
        clean_nm = re.sub(r"^(Departamento de |Estado Soberano de |State of |Province of )", "", nm, flags=re.I).strip()
        if any(k in norm_key(clean_nm) for k in col_ohm_names):
          if "panama" in norm_key(clean_nm):
            continue
          matched.append((clean_nm, g))
    if len(matched) >= 6:
      by_nm = defaultdict(list)
      for nm, g in matched:
        by_nm[nm].append(g)
      for nm, glist in by_nm.items():
        nk = norm_key(nm).replace("departamento de ", "")
        pop, sy = interpolate_series(arg0_store.col_series.get(nk, {}), arg1_year)
        arg2_units.append({
          "code": f"col_ohm_{nk.replace(' ', '_')}",
          "name": nm,
          "geometry": dissolve_geoms(glist),
          "population": pop,
          "source": "dane_historical_census",
          "source_year": sy or arg1_year,
          "border_source": f"ohm_colombia_{arg1_year}",
          "is_island": False,
          "is_city_state": False,
          "is_survey_border": False,
          "historically_invariant_border": False,
          "priority": 3,
        })
      return

  # 1886..2026 (plus 1830..1856 fallback): reconstruct chronological pre-split departments from COL_ADM1
  groups = defaultdict(list)
  for uname, g in gb.items():
    target = uname
    if arg1_year < 1978 and target == "Guaviare":
      target = "Vaupés"
    if arg1_year <= 1973 and target == "Casanare":
      target = "Boyacá"
    if arg1_year < 1967 and target == "Cesar":
      target = "Magdalena"
    if arg1_year < 1966 and target in ("Quindío", "Risaralda"):
      target = "Caldas"
    if arg1_year < 1966 and target == "Sucre":
      target = "Bolívar"
    if arg1_year < 1963 and target == "Guainía":
      target = "Vaupés"
    if arg1_year < 1954 and target == "Bogota Capital District":
      target = "Cundinamarca"
    elif target == "Bogota Capital District":
      target = "Distrito Capital"
    if arg1_year < 1951 and target == "Córdoba":
      target = "Bolívar"
    if arg1_year < 1913 and target == "Vichada":
      target = "Meta"
    if arg1_year < 1912 and target == "La Guajira":
      target = "Magdalena"
    if arg1_year < 1912 and "San Andrés" in target:
      target = "Bolívar"
    if arg1_year < 1912 and target in ("Caquetá", "Putumayo", "Amazonas", "Vaupés"):
      target = "Cauca"
    if arg1_year < 1911 and target == "Arauca":
      target = "Boyacá"
    if arg1_year < 1910 and target == "Norte de Santander":
      target = "Santander"
    if arg1_year < 1910 and target == "Valle del Cauca":
      target = "Cauca"
    if arg1_year < 1909 and target == "Meta":
      target = "Cundinamarca"
    if arg1_year < 1906 and target == "Chocó":
      target = "Cauca"
    if arg1_year < 1905 and target == "Caldas":
      target = "Antioquia"
    if arg1_year < 1905 and target == "Huila":
      target = "Tolima"
    if arg1_year < 1905 and target == "Atlántico":
      target = "Bolívar"
    if arg1_year < 1904 and target == "Nariño":
      target = "Cauca"
    groups[target].append(g)

  br = arg0_store.col_split_bridge
  for uname, glist in groups.items():
    nk = norm_key(uname)
    if "san andres" in nk:
      nk = "san andres y providencia"
    if nk == "cundinamarca" and arg1_year < 1954:
      series = dict(arg0_store.col_cundinamarca_combined)
    elif nk == "caldas" and arg1_year < 1966:
      series = {k: v for k, v in arg0_store.col_series.get("caldas", {}).items() if k < 1973}
      series[1973] = br["caldas_combined_1973"]
    elif nk == "caldas" and 1966 <= arg1_year < 1973:
      series = dict(arg0_store.col_series.get("caldas", {}))
      series[1964] = br["caldas_1964_excl"]
    elif nk == "quindio" and 1966 <= arg1_year < 1973:
      series = dict(arg0_store.col_series.get("quindio", {}))
      series[1964] = br["quindio_1964"]
    elif nk == "risaralda" and 1966 <= arg1_year < 1973:
      series = dict(arg0_store.col_series.get("risaralda", {}))
      series[1964] = br["risaralda_1964"]
    elif nk == "bolivar" and arg1_year < 1966:
      series = {k: v for k, v in arg0_store.col_series.get("bolivar", {}).items() if k < 1973}
      series[1973] = br["bolivar_combined_1973"]
    elif nk == "bolivar" and 1966 <= arg1_year < 1973:
      series = dict(arg0_store.col_series.get("bolivar", {}))
      series[1964] = br["bolivar_1964_excl"]
    elif nk == "sucre" and 1966 <= arg1_year < 1973:
      series = dict(arg0_store.col_series.get("sucre", {}))
      series[1964] = br["sucre_1964"]
    elif nk == "magdalena" and arg1_year < 1967:
      series = {k: v for k, v in arg0_store.col_series.get("magdalena", {}).items() if k < 1973}
      series[1973] = br["magdalena_combined_1973"]
    elif nk == "magdalena" and 1967 <= arg1_year < 1973:
      series = dict(arg0_store.col_series.get("magdalena", {}))
      series[1964] = br["magdalena_1964_excl"]
    elif nk == "cesar" and 1967 <= arg1_year < 1973:
      series = dict(arg0_store.col_series.get("cesar", {}))
      series[1964] = br["cesar_1964"]
    elif nk == "boyaca" and arg1_year <= 1973:
      series = {k: v for k, v in arg0_store.col_series.get("boyaca", {}).items() if k < 1985}
      series[1985] = br["boyaca_combined_1985"]
    elif nk == "boyaca" and 1974 <= arg1_year < 1985:
      series = dict(arg0_store.col_series.get("boyaca", {}))
      series[1973] = br["boyaca_1973_excl"]
    elif nk == "casanare" and 1974 <= arg1_year < 1985:
      series = dict(arg0_store.col_series.get("casanare", {}))
      series[1973] = br["casanare_1973"]
    elif nk == "vaupes" and arg1_year < 1978:
      series = {k: v for k, v in arg0_store.col_series.get("vaupes", {}).items() if k < 1985}
      series[1985] = br["vaupes_combined_1985"]
    elif nk == "vaupes" and 1978 <= arg1_year < 1985:
      series = dict(arg0_store.col_series.get("vaupes", {}))
      series[1973] = br["vaupes_1973_excl"]
    elif nk == "guaviare" and 1978 <= arg1_year < 1985:
      series = dict(arg0_store.col_series.get("guaviare", {}))
      series[1973] = br["guaviare_1973"]
    else:
      series = arg0_store.col_series.get(nk, {})
    pop, sy = interpolate_series(series, arg1_year)
    disp_name = "Bogotá, D.C." if nk == "distrito capital" else uname
    arg2_units.append({
      "code": f"col_{nk.replace(' ', '_')}",
      "name": disp_name,
      "geometry": dissolve_geoms(glist),
      "population": pop,
      "source": "dane_statoids_census",
      "source_year": sy or arg1_year,
      "border_source": "primary_hgis_col_adm1",
      "is_island": "san andres" in nk,
      "is_city_state": "distrito capital" in nk,
      "is_survey_border": False,
      "historically_invariant_border": arg1_year < 1945 and nk in ("antioquia", "cundinamarca", "huila", "tolima", "boyaca", "santander", "caldas"),
      "priority": 3,
    })


def add_post_venezuela(arg0_store, arg1_year, arg2_units):
  """Adds Venezuela states/territories for 1830..2026."""
  groups = defaultdict(list)
  for uname, g in arg0_store.gb_ven.items():
    target = uname
    if arg1_year < 1999 and uname == "La Guaira":
      target = "Distrito Capital"
    groups[target].append(g)
  for uname, glist in groups.items():
    nk = norm_key(uname)
    pop, sy = interpolate_series(arg0_store.ven_series.get(nk, {}), arg1_year)
    arg2_units.append({
      "code": f"ven_{nk.replace(' ', '_')}",
      "name": uname if (arg1_year >= 1999 or nk != "distrito capital") else "Distrito Federal",
      "geometry": dissolve_geoms(glist),
      "population": pop,
      "source": "ine_ula_census",
      "source_year": sy or arg1_year,
      "border_source": "primary_hgis_ven_adm1",
      "is_island": nk in ("nueva esparta", "dependencias federales"),
      "is_city_state": nk in ("distrito capital", "la guaira"),
      "is_survey_border": False,
      "historically_invariant_border": False,
      "priority": 3,
    })


def add_post_ecuador(arg0_store, arg1_year, arg2_units):
  """Adds Ecuador provinces tracking 1941/1942 Rio Protocol and 1953/1959/1989/1998/2007 splits."""
  if arg1_year <= 1941:
    ecu_ohm = []
    ecu_names = {
      "esmeraldas", "imbabura", "carchi", "pichincha", "manabi", "leon", "cotopaxi",
      "tungurahua", "chimborazo", "guayas", "el oro", "los rios", "bolivar",
      "azuay", "canar", "loja", "oriente", "napo pastaza", "santiago zamora",
    }
    by_nm = defaultdict(list)
    for sd, ed, al, nm, g, fid in arg0_store.ohm_parsed:
      if sd <= arg1_year <= ed and al == "4":
        nk = norm_key(nm)
        # Disambiguate Bolívar (COL vs VEN vs ECU) via centroid
        if nk == "bolivar" and g.representative_point().y > 0:
          continue
        if nk in ecu_names:
          by_nm[nm].append(g)
    for nm, glist in by_nm.items():
      nk = norm_key(nm)
      if nk == "leon":
        nk = "cotopaxi"
      pop, sy = interpolate_series(arg0_store.ecu_series.get(nk, {}), arg1_year)
      if pop is None and "oriente" in nk:
        pop, sy = interpolate_series(arg0_store.ecu_series.get("oriente", {}), arg1_year)
      elif pop is None and nk == "napo pastaza":
        p1, s1 = interpolate_series(arg0_store.ecu_series.get("napo", {}), arg1_year)
        p2, _ = interpolate_series(arg0_store.ecu_series.get("pastaza", {}), arg1_year)
        po, so = interpolate_series(arg0_store.ecu_series.get("oriente", {}), arg1_year)
        if arg1_year <= 1925 and po is not None:
          pop, sy = po * 0.55, so
        elif p1 is not None:
          pop, sy = p1 + (p2 or 0), s1
      elif pop is None and nk == "santiago zamora":
        p1, s1 = interpolate_series(arg0_store.ecu_series.get("morona santiago", {}), arg1_year)
        p2, _ = interpolate_series(arg0_store.ecu_series.get("zamora chinchipe", {}), arg1_year)
        po, so = interpolate_series(arg0_store.ecu_series.get("oriente", {}), arg1_year)
        if arg1_year <= 1925 and po is not None:
          pop, sy = po * 0.45, so
        elif p1 is not None:
          pop, sy = p1 + (p2 or 0), s1
      arg2_units.append({
        "code": f"ecu_ohm_{nk.replace(' ', '_')}",
        "name": nm,
        "geometry": dissolve_geoms(glist),
        "population": pop,
        "source": "inec_ecuador_historical",
        "source_year": sy or arg1_year,
        "border_source": f"ohm_ecuador_{arg1_year}",
        "is_island": False,
        "is_city_state": False,
        "is_survey_border": False,
        "historically_invariant_border": False,
        "priority": 4,
      })
    # Ensure Galápagos if not in OHM
    if "Galápagos" in arg0_store.gb_ecu:
      pop_g, sy_g = interpolate_series(arg0_store.ecu_series.get("galapagos", {}), arg1_year)
      arg2_units.append({
        "code": "ecu_galapagos",
        "name": "Galápagos",
        "geometry": arg0_store.gb_ecu["Galápagos"],
        "population": pop_g,
        "source": "inec_ecuador",
        "source_year": sy_g or arg1_year,
        "border_source": "primary_hgis_ecu_adm1",
        "is_island": True,
        "is_city_state": False,
        "is_survey_border": False,
        "historically_invariant_border": True,
        "priority": 4,
      })
    return

  # 1942..2026: post-Rio Protocol chronological splits
  groups = defaultdict(list)
  for uname, g in arg0_store.gb_ecu.items():
    target = uname
    if arg1_year < 1953 and uname in ("Morona Santiago", "Zamora Chinchipe"):
      target = "Santiago-Zamora"
    if arg1_year < 1959 and uname in ("Napo", "Pastaza", "Sucumbios", "Orellana"):
      target = "Napo-Pastaza"
    elif arg1_year < 1989 and uname in ("Sucumbios", "Orellana"):
      target = "Napo"
    elif arg1_year < 1998 and uname == "Orellana":
      target = "Napo"
    if arg1_year < 2007 and uname == "Santa Elena":
      target = "Guayas"
    if arg1_year < 2007 and uname == "Santo Domingo de los Tsáchilas":
      target = "Pichincha"
    groups[target].append(g)

  for uname, glist in groups.items():
    nk = norm_key(uname)
    pop, sy = interpolate_series(arg0_store.ecu_series.get(nk, {}), arg1_year)
    if pop is None and nk == "santiago zamora":
      p1, s1 = interpolate_series(arg0_store.ecu_series.get("morona santiago", {}), arg1_year)
      p2, _ = interpolate_series(arg0_store.ecu_series.get("zamora chinchipe", {}), arg1_year)
      pop = (p1 or 0) + (p2 or 0) if (p1 or p2) else None
      sy = s1
    elif pop is None and nk == "napo pastaza":
      p1, s1 = interpolate_series(arg0_store.ecu_series.get("napo", {}), arg1_year)
      p2, _ = interpolate_series(arg0_store.ecu_series.get("pastaza", {}), arg1_year)
      pop = (p1 or 0) + (p2 or 0) if (p1 or p2) else None
      sy = s1
    arg2_units.append({
      "code": f"ecu_{nk.replace(' ', '_')}",
      "name": uname,
      "geometry": dissolve_geoms(glist),
      "population": pop,
      "source": "inec_ecuador_census",
      "source_year": sy or arg1_year,
      "border_source": "primary_hgis_ecu_adm1",
      "is_island": nk == "galapagos",
      "is_city_state": False,
      "is_survey_border": False,
      "historically_invariant_border": False,
      "priority": 4,
    })


def add_post_peru(arg0_store, arg1_year, arg2_units):
  """Adds Peru departments tracking 1883/1929 War of the Pacific, 1942 Rio Protocol, and 1980/2002 splits."""
  groups = defaultdict(list)
  for uname, g in arg0_store.gb_per.items():
    target = uname
    if arg1_year < 2002 and uname in ("Lima", "Municipalidad Metropolitana de Lima"):
      target = "Lima"
    elif uname == "Municipalidad Metropolitana de Lima":
      target = "Lima Metropolitana"
    elif uname == "Lima":
      target = "Lima Provincias"
    if arg1_year < 1980 and uname == "Ucayali":
      target = "Loreto"
    if arg1_year < 1944 and uname == "Pasco":
      target = "Junín"
    if arg1_year < 1942 and uname == "Tumbes":
      target = "Piura"
    if arg1_year < 1912 and uname == "Madre de Dios":
      target = "Cusco"
    if arg1_year < 1906 and uname == "San Martín":
      target = "Loreto"
    # 1884..1928: Tacna under Chilean administration -> added in Chile instead
    if 1884 <= arg1_year <= 1928 and uname == "Tacna":
      continue
    groups[target].append(g)

  for uname, glist in groups.items():
    nk = norm_key(uname)
    pop_nk = "callao" if nk == "el callao" else nk
    pop, sy = interpolate_series(arg0_store.per_series.get(pop_nk, {}), arg1_year)
    if pop is None and nk == "lima provincias":
      tot, s1 = interpolate_series(arg0_store.per_series.get("lima", {}), arg1_year)
      met, _ = interpolate_series(arg0_store.per_series.get("lima metropolitana", {}), arg1_year)
      if tot is not None and met is not None:
        pop, sy = max(0.0, tot - met), s1
    arg2_units.append({
      "code": f"per_{nk.replace(' ', '_')}",
      "name": uname,
      "geometry": dissolve_geoms(glist),
      "population": pop,
      "source": "inei_peru_census",
      "source_year": sy or arg1_year,
      "border_source": "primary_hgis_per_adm1",
      "is_island": False,
      "is_city_state": "callao" in nk or "metropolitana" in nk,
      "is_survey_border": False,
      "historically_invariant_border": False,
      "priority": 3,
    })

  # Pre-1883: Peruvian Tarapaca (+ Arica) from OHM / IPUMS northern Chile
  if arg1_year <= 1883:
    tara = arg0_store.ipums_cl1960.get("Tarapaca")
    if tara is not None:
      tara_series = {1836: 12000, 1850: 16000, 1862: 22000, 1876: 38225}
      pop_t, sy_t = interpolate_series(tara_series, arg1_year)
      arg2_units.append({
        "code": "per_tarapaca_pre1883",
        "name": "Tarapacá (Peru)",
        "geometry": tara,
        "population": pop_t,
        "source": "peru_1876_census",
        "source_year": sy_t or 1876,
        "border_source": "ipums_pre1883_tarapaca",
        "is_island": False,
        "is_city_state": False,
        "is_survey_border": False,
        "historically_invariant_border": False,
        "priority": 4,
      })


def add_post_bolivia_andean(arg0_store, arg1_year, arg2_units):
  """Adds the 6 Andean Bolivia departments (+ pre-1883 Bolivian Litoral)."""
  for uname in ("Chuquisaca", "Cochabamba", "La Paz", "Oruro", "Potosí", "Tarija"):
    g = arg0_store.gb_bol.get(uname)
    if g is None:
      continue
    pop, sy = interpolate_series(arg0_store.bol_series.get(uname, BOLIVIA_ANDEAN_SERIES[uname]), arg1_year)
    arg2_units.append({
      "code": f"bol_{norm_key(uname).replace(' ', '_')}",
      "name": uname,
      "geometry": g,
      "population": pop,
      "source": "ine_bolivia_harmonised",
      "source_year": sy or arg1_year,
      "border_source": "primary_hgis_bol_adm1",
      "is_island": False,
      "is_city_state": False,
      "is_survey_border": False,
      "historically_invariant_border": False,
      "priority": 3,
    })

  if arg1_year <= 1883:
    anto = arg0_store.ipums_cl1960.get("Antofagasta")
    if anto is not None:
      arg2_units.append({
        "code": "bol_litoral_pre1883",
        "name": "Departamento del Litoral (Bolivia)",
        "geometry": anto,
        "population": 15000 if arg1_year >= 1870 else 5500,
        "source": "bolivia_litoral_historical",
        "source_year": arg1_year,
        "border_source": "ohm_pre1883_litoral",
        "is_island": False,
        "is_city_state": False,
        "is_survey_border": False,
        "historically_invariant_border": False,
        "priority": 4,
      })


def add_post_chile(arg0_store, arg1_year, arg2_units):
  """Adds Chile provinces (1830-1973), 13 regions (1974-2006), 15 (2007-2017), and 16 (2018-2026)."""
  if arg1_year < 1974:
    groups = defaultdict(list)
    for pname, g in arg0_store.ipums_cl1960.items():
      if arg1_year <= 1883 and pname in ("Tarapaca", "Antofagasta"):
        continue
      target = pname
      if arg1_year < 1940 and pname == "Osorno":
        target = "Valdivia"
      if arg1_year < 1928 and pname == "Aysen":
        target = "Chiloe"
      if arg1_year < 1887 and pname in ("Malleco", "Cautin"):
        target = "Arauco" if arg1_year >= 1852 else "Concepcion"
      if arg1_year < 1884 and pname == "O'Higgins":
        target = "Santiago"
      if arg1_year < 1875 and pname == "Linares":
        target = "Maule"
      if arg1_year < 1875 and pname == "Bio Bio":
        target = "Concepcion"
      if arg1_year < 1865 and pname == "Curico":
        target = "Colchagua"
      if arg1_year < 1861 and pname == "Llanquihue":
        target = "Valdivia"
      if arg1_year < 1848 and pname == "Nuble":
        target = "Concepcion"
      groups[target].append(g)
    if 1884 <= arg1_year <= 1928 and "Tacna" in arg0_store.gb_per:
      groups["Tacna"].append(arg0_store.gb_per["Tacna"])
    for pname, glist in groups.items():
      nk = norm_chl_prov(pname)
      pop, sy = interpolate_series(arg0_store.chl_hist_prov.get(nk, {}), arg1_year)
      arg2_units.append({
        "code": f"chl_prov_{nk.replace(' ', '_')}",
        "name": pname,
        "geometry": dissolve_geoms(glist),
        "population": pop,
        "source": "ine_chile_province_census",
        "source_year": sy or arg1_year,
        "border_source": "ipums_chile_1960",
        "is_island": "chiloe" in nk,
        "is_city_state": False,
        "is_survey_border": False,
        "historically_invariant_border": False,
        "priority": 4,
      })
    return

  if arg1_year < 2018:
    tier_idx = 1 if arg1_year < 2007 else 0
    groups = defaultdict(list)
    for pname, g in arg0_store.ipums_cl1982.items():
      if pname not in CHILE_REGION_GROUPS_43:
        continue
      reg_name = CHILE_REGION_GROUPS_43[pname][tier_idx]
      # Ñuble split occurred in 2018; keep Diguillín/Itata/Punilla inside Biobío for 1974-2017
      if reg_name == "Ñuble":
        reg_name = "Biobío"
      groups[reg_name].append(g)
    for rname, glist in groups.items():
      nk = norm_chl_reg(rname)
      series = dict(arg0_store.chl_reg_16.get(nk, {}))
      if nk in arg0_store.chl_reg_1970:
        series[1970] = arg0_store.chl_reg_1970[nk]
      if nk == "biobio":
        # Pre-2018 Biobío includes Ñuble
        for cy in (1992, 2002, 2017, 2024):
          b_val = arg0_store.chl_reg_16["biobio"].get(cy)
          n_val = arg0_store.chl_reg_16["nuble"].get(cy)
          if b_val is not None and n_val is not None:
            series[cy] = b_val + n_val
        if 1982 in arg0_store.chl_reg_statoids.get("biobio", {}):
          series[1982] = arg0_store.chl_reg_statoids["biobio"][1982]
      elif arg1_year < 2007 and nk == "tarapaca":
        for cy in (1982, 1992, 2002, 2017):
          t_val = arg0_store.chl_reg_16["tarapaca"].get(cy)
          a_val = arg0_store.chl_reg_16["arica y parinacota"].get(cy)
          if t_val is not None and a_val is not None:
            series[cy] = t_val + a_val
      elif arg1_year < 2007 and nk == "los lagos":
        for cy in (1982, 1992, 2002, 2017):
          l_val = arg0_store.chl_reg_16["los lagos"].get(cy)
          r_val = arg0_store.chl_reg_16["los rios"].get(cy)
          if l_val is not None and r_val is not None:
            series[cy] = l_val + r_val
      pop, sy = interpolate_series(series, arg1_year)
      arg2_units.append({
        "code": f"chl_reg_{nk.replace(' ', '_')}",
        "name": rname,
        "geometry": dissolve_geoms(glist),
        "population": pop,
        "source": "ine_chile_regional_census",
        "source_year": sy or arg1_year,
        "border_source": "ipums_chile_1982_2017",
        "is_island": False,
        "is_city_state": False,
        "is_survey_border": False,
        "historically_invariant_border": False,
        "priority": 4,
      })
    return

  # 2018..2026: 16 modern regions including Ñuble (using post-split INE 2017 & 2024 censuses)
  for rname, g in arg0_store.gb_chl.items():
    clean_nm = rname.replace("Región de ", "").replace("Región del ", "").strip()
    nk = norm_chl_reg(clean_nm)
    pop, sy = interpolate_series(arg0_store.chl_reg_16.get(nk, {}), arg1_year)
    arg2_units.append({
      "code": f"chl_reg_{nk.replace(' ', '_')}",
      "name": clean_nm,
      "geometry": g,
      "population": pop,
      "source": "ine_chile_2017_2024",
      "source_year": sy or arg1_year,
      "border_source": "primary_hgis_chl_adm1",
      "is_island": False,
      "is_city_state": False,
      "is_survey_border": False,
      "historically_invariant_border": False,
      "priority": 4,
    })


def add_post_argentina(arg0_store, arg1_year, arg2_units):
  """Adds Argentina provinces/territories from CONICET historical shapes (1869-1954) & IPUMS (1955-2026)."""
  if arg1_year < 1869:
    src_map = arg0_store.arg_1869
  elif arg1_year < 1884:
    src_map = arg0_store.arg_1869
  elif arg1_year < 1910:
    src_map = arg0_store.arg_1895
  elif arg1_year < 1944:
    src_map = arg0_store.arg_1914
  elif arg1_year < 1955:
    src_map = arg0_store.arg_1947
  else:
    src_map = None

  if src_map is not None:
    for pc, g in src_map.items():
      pname = ARG_PROV_CODE_NAMES.get(pc, f"Provincia_{pc}")
      nk = norm_key(pname)
      pop, sy = interpolate_series(arg0_store.arg_series.get(nk, {}), arg1_year)
      arg2_units.append({
        "code": f"arg_{pc}_{nk.replace(' ', '_')}",
        "name": pname,
        "geometry": g,
        "population": pop,
        "source": "indec_conicet_census",
        "source_year": sy or arg1_year,
        "border_source": f"conicet_arg_{arg1_year}",
        "is_island": False,
        "is_city_state": pc == "02",
        "is_survey_border": False,
        "historically_invariant_border": False,
        "priority": 3,
      })
    # Overlay OHM Territorio Nacional de Los Andes for 1900..1942
    if 1900 <= arg1_year <= 1942:
      for sd, ed, al, nm, g, fid in arg0_store.ohm_parsed:
        if sd <= arg1_year <= ed and "los andes" in norm_key(nm):
          arg2_units.append({
            "code": "arg_los_andes",
            "name": "Territorio Nacional de Los Andes",
            "geometry": g,
            "population": 2500 if arg1_year >= 1914 else 1150,
            "source": "indec_los_andes_1914",
            "source_year": 1914 if arg1_year >= 1914 else 1900,
            "border_source": "ohm_los_andes",
            "is_island": False,
            "is_city_state": False,
            "is_survey_border": False,
            "historically_invariant_border": False,
            "priority": 4,
          })
          break
    return

  # 1955..2026: clean 24 IPUMS provinces
  for uname, g in arg0_store.ipums_ar1970.items():
    if "Falkland" in uname or "South Georgia" in uname:
      continue
    clean_nm = "Ciudad Autónoma de Buenos Aires" if "City of Buenos Aires" in uname else ("Buenos Aires" if "Buenos Aires province" in uname else uname)
    nk = norm_key(clean_nm)
    pop, sy = interpolate_series(arg0_store.arg_series.get(nk, {}), arg1_year)
    arg2_units.append({
      "code": f"arg_{nk.replace(' ', '_')}",
      "name": clean_nm,
      "geometry": g,
      "population": pop,
      "source": "indec_census",
      "source_year": sy or arg1_year,
      "border_source": "ipums_arg_1970_2010",
      "is_island": False,
      "is_city_state": "autonoma" in nk,
      "is_survey_border": False,
      "historically_invariant_border": False,
      "priority": 3,
    })


def add_post_uruguay(arg0_store, arg1_year, arg2_units):
  """Adds Uruguay departments (OHM 1830-1884 -> 19 URY_ADM1 departments 1885-2026)."""
  if arg1_year < 1885:
    ury_names = set(arg0_store.ury_series.keys()) | {"minas"}
    by_nm = defaultdict(list)
    for sd, ed, al, nm, g, fid in arg0_store.ohm_parsed:
      if sd <= arg1_year <= ed and al == "4":
        nk = "lavalleja" if norm_key(nm) == "minas" else norm_key(nm)
        if nk in ury_names and g.representative_point().y < -30.0:
          by_nm[nm].append(g)
    if len(by_nm) >= 6:
      for nm, glist in by_nm.items():
        nk = "lavalleja" if norm_key(nm) == "minas" else norm_key(nm)
        pop, sy = interpolate_series(arg0_store.ury_series.get(nk, {}), arg1_year)
        arg2_units.append({
          "code": f"ury_ohm_{nk.replace(' ', '_')}",
          "name": nm,
          "geometry": dissolve_geoms(glist),
          "population": pop,
          "source": "ine_uruguay_historical",
          "source_year": sy or arg1_year,
          "border_source": f"ohm_uruguay_{arg1_year}",
          "is_island": False,
          "is_city_state": False,
          "is_survey_border": False,
          "historically_invariant_border": False,
          "priority": 4,
        })
      return

  for uname, g in arg0_store.gb_ury.items():
    disp_name = "Minas" if (arg1_year < 1927 and uname == "Lavalleja") else uname
    nk = norm_key(uname)
    pop, sy = interpolate_series(arg0_store.ury_series.get(nk, {}), arg1_year)
    arg2_units.append({
      "code": f"ury_{nk.replace(' ', '_')}",
      "name": disp_name,
      "geometry": g,
      "population": pop,
      "source": "ine_uruguay_census",
      "source_year": sy or arg1_year,
      "border_source": "primary_hgis_ury_adm1",
      "is_island": False,
      "is_city_state": False,
      "is_survey_border": False,
      "historically_invariant_border": False,
      "priority": 4,
    })


def add_post_falklands(arg0_store, arg1_year, arg2_units):
  """Adds Falkland Islands & South Georgia (1830..2026)."""
  if "Falkland Islands" in arg0_store.gb_flk:
    pop_f, sy_f = interpolate_series(arg0_store.flk_series, arg1_year) if arg1_year >= 1851 else (None, None)
    arg2_units.append({
      "code": "flk_falklands",
      "name": "Falkland Islands",
      "geometry": arg0_store.gb_flk["Falkland Islands"],
      "population": pop_f,
      "source": "flk_census",
      "source_year": sy_f or arg1_year,
      "border_source": "primary_hgis_flk",
      "is_island": True,
      "is_city_state": False,
      "is_survey_border": False,
      "historically_invariant_border": True,
      "priority": 5,
    })
  if arg0_store.sgs_geom is not None:
    sgs_pop = None
    if 1904 <= arg1_year <= 1965:
      sgs_pop = 400
    elif arg1_year >= 1966:
      sgs_pop = 30
    arg2_units.append({
      "code": "sgs_south_georgia",
      "name": "South Georgia",
      "geometry": arg0_store.sgs_geom,
      "population": sgs_pop,
      "source": "sgs_station_record",
      "source_year": arg1_year,
      "border_source": "primary_hgis_sgs",
      "is_island": True,
      "is_city_state": False,
      "is_survey_border": False,
      "historically_invariant_border": True,
      "priority": 5,
    })


def build_post_independence_units(arg0_store, arg1_year):
  """Builds 1830..2026 units across all 9 QUIPU post-independence jurisdictions."""
  units = []
  add_post_colombia(arg0_store, arg1_year, units)
  add_post_venezuela(arg0_store, arg1_year, units)
  add_post_ecuador(arg0_store, arg1_year, units)
  add_post_peru(arg0_store, arg1_year, units)
  add_post_bolivia_andean(arg0_store, arg1_year, units)
  add_post_chile(arg0_store, arg1_year, units)
  add_post_argentina(arg0_store, arg1_year, units)
  add_post_uruguay(arg0_store, arg1_year, units)
  add_post_falklands(arg0_store, arg1_year, units)
  return units


def assign_ids_and_rasterise(arg0_units, arg1_land_mask):
  """Assigns deterministic non-colliding IDs, sorts by priority/area, rasterises, and cleans slivers."""
  # Paint lower priority first, larger polygons before smaller within same priority
  ordered = sorted(
    [u for u in arg0_units if u.get("geometry") is not None and not u["geometry"].is_empty],
    key=lambda u: (int(u.get("priority", 1)), -float(u["geometry"].area)),
  )
  for idx, u in enumerate(ordered, start=1):
    u["id"] = idx
  id_grid = vsu.rasterise_geometries_vectorised(
    ordered,
    arg1_land_mask=arg1_land_mask,
    arg2_min_non_island_px=4,
    arg3_max_hole_px=2500,
  )

  # Absorb or zero any remaining isolated < 4 px non-island/non-city-state edge fragments
  uid_map = {u["id"]: u for u in ordered}
  unique_ids, counts = np.unique(id_grid, return_counts=True)
  for uid, cnt in zip(unique_ids, counts):
    if uid <= 0 or cnt >= 4:
      continue
    u = uid_map.get(int(uid), {})
    if u.get("is_island") or u.get("is_city_state"):
      continue
    pts = np.argwhere(id_grid == uid)
    best_nbr = 0
    for py, px in pts:
      for r_off in range(-3, 4):
        for c_off in range(-3, 4):
          ny, nx = py + r_off, px + c_off
          if 0 <= ny < vsu.GRID_H and 0 <= nx < vsu.GRID_W:
            nid = int(id_grid[ny, nx])
            if nid > 0 and nid != uid:
              best_nbr = nid
              break
        if best_nbr:
          break
      if best_nbr:
        break
    id_grid[id_grid == uid] = best_nbr

  return id_grid, ordered


def export_literature_summary(arg0_years_built):
  """Exports consolidated summary CSV of all built QUIPU subadmin years."""
  out_csv = SUBADMIN_DIR / "subadmin_enumerations_for_literature_reviews.csv"
  rows = []
  for yr in arg0_years_built:
    mpath = RASTERS_DIR / f"subadmin_meta_{yr}.json"
    if not mpath.exists():
      continue
    meta = json.loads(mpath.read_text(encoding="utf-8"))
    for u in meta.get("units", []):
      rows.append({
        "year": yr,
        "id": u["id"],
        "code": u["code"],
        "name": u["name"],
        "population": "" if u["population"] is None else u["population"],
        "source": u["source"],
        "source_year": u["source_year"],
        "pixel_count": u["pixel_count"],
      })
  with open(out_csv, "w", newline="", encoding="utf-8") as f:
    w = csv.DictWriter(f, fieldnames=["year", "id", "code", "name", "population", "source", "source_year", "pixel_count"])
    w.writeheader()
    w.writerows(rows)


def main():
  """Rebuilds all 219 HYDE sub-administrative epochs for QUIPU (`-10000..2026`)."""
  os.makedirs(RASTERS_DIR, exist_ok=True)
  os.makedirs(QA_DIR, exist_ok=True)

  all_years = vsu.get_canonical_hyde_years()
  skip_years = [y for y in all_years if y <= 0]
  build_years = [y for y in all_years if y > 0]

  # Remove stale rasters/metas outside attested range (e.g. legacy 0 CE)
  keep_png = {f"subadmin_id_{y}.png" for y in build_years}
  keep_meta = {f"subadmin_meta_{y}.json" for y in build_years}
  for p in RASTERS_DIR.iterdir():
    if p.name.startswith("subadmin_id_") and p.name not in keep_png:
      p.unlink()
    elif p.name.startswith("subadmin_meta_") and p.name not in keep_meta:
      p.unlink()

  skipped_rows = [
    {
      "year": y,
      "reason": "Pre-state Holocene/Formative Andean & Southern Cone era lacking attested territorial borders prior to c. 100 CE Moche emergence.",
      "attested_earliest_year": 100,
    }
    for y in skip_years
  ]
  vsu.write_skipped_years_json(str(SUBADMIN_DIR), "QUIPU", skipped_rows)

  land_mask = vsu.load_domain_land_mask(SVEA_ROOT, QUIPU_MACRO_MASK)
  store = QuipuDataStore()
  regime_raster_cache = {}

  for yr in build_years:
    if yr <= 1500:
      units = build_precolumbian_units(store, yr)
      srcs = ["openhistoricalmap_andean_hgis"]
    elif yr == 1600:
      units = build_colonial_1600_units(store)
      srcs = ["openhistoricalmap_colonial_hgis"]
    elif yr <= 1810:
      units = build_hgis_colonial_units(store, yr)
      srcs = ["hgis_de_las_indias_1701_1808", "colonial_censuses_1776_1813"]
    elif yr == 1820:
      units = build_ohm_1820_units(store)
      srcs = ["openhistoricalmap_independence_1820"]
    else:
      units = build_post_independence_units(store, yr)
      srcs = [
        "dane_colombia_censuses",
        "ine_venezuela_censuses",
        "inec_ecuador_censuses",
        "inei_peru_censuses",
        "ine_bolivia_andean_harmonised",
        "ine_chile_censuses",
        "indec_conicet_argentina_censuses",
        "ine_uruguay_censuses",
        "falklands_censuses",
      ]

    # Cache identical border regimes (normalising year suffix in border_source for post-1820)
    def _regime_bs(arg0_u):
      bs = str(arg0_u.get("border_source") or "")
      if yr >= 1830 and bs.startswith(("conicet_arg_", "ohm_colombia_", "ohm_ecuador_", "ohm_uruguay_")):
        return re.sub(r"_\d{4}$", "", bs)
      return bs

    if yr <= 1950:
      regime_sig = (yr, tuple((u["code"], _regime_bs(u), int(u.get("priority", 1))) for u in units))
    else:
      regime_sig = tuple((u["code"], _regime_bs(u), int(u.get("priority", 1))) for u in units)

    if regime_sig in regime_raster_cache:
      id_grid, cached_ids = regime_raster_cache[regime_sig]
      ordered_units = []
      for u in units:
        if u["code"] in cached_ids:
          u_copy = dict(u)
          u_copy["id"] = cached_ids[u["code"]]
          ordered_units.append(u_copy)
      ordered_units.sort(key=lambda u: u["id"])
    else:
      id_grid, ordered_units = assign_ids_and_rasterise(units, land_mask)
      cached_ids = {u["code"]: u["id"] for u in ordered_units}
      regime_raster_cache[regime_sig] = (id_grid, cached_ids)

    png_path = str(RASTERS_DIR / f"subadmin_id_{yr}.png")
    meta_path = str(RASTERS_DIR / f"subadmin_meta_{yr}.json")
    vsu.write_subadmin_raster_and_meta(
      id_grid, ordered_units, png_path, meta_path, "QUIPU", yr, srcs
    )

    if yr in QA_YEARS:
      qa_path = str(QA_DIR / f"qa_quipu_{yr}.png")
      vsu.render_subadmin_qa_visual("QUIPU", yr, png_path, meta_path, qa_path)
    print(f"Built QUIPU {yr}: {int((id_grid > 0).sum())} fg px", flush=True)

  export_literature_summary(build_years)
  print(f"Completed QUIPU rebuild: {len(build_years)} rasters, {len(skipped_rows)} skipped.")


if __name__ == "__main__":
  main()
