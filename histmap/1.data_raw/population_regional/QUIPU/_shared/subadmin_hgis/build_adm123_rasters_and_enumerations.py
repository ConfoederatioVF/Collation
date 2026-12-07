"""Protocol 9.0 ADM1/ADM2/ADM3 GeoPNG, attestation, and enumeration builder for QUIPU."""

import csv
import datetime
import io
import json
import lzma
import math
import os
import re
import sqlite3
import struct
import sys
import unicodedata
import xml.etree.ElementTree as ET
import zipfile
from collections import defaultdict

import numpy as np
import pandas as pd
import shapefile
from shapely import contains_xy
from shapely.geometry import shape
from shapely.ops import unary_union

SUBADMIN_DIR = os.path.dirname(os.path.abspath(__file__))
QUIPU_DIR = os.path.abspath(os.path.join(SUBADMIN_DIR, "..", ".."))
REGIONAL_DIR = os.path.abspath(os.path.join(QUIPU_DIR, ".."))
SHARED_DIR = os.path.join(REGIONAL_DIR, "_shared")
SVEA_ROOT = os.path.abspath(os.path.join(REGIONAL_DIR, "..", "..", ".."))

sys.path.insert(0, SHARED_DIR)
sys.path.insert(0, os.path.join(SVEA_ROOT, "histmap", "2.data_cleaning", "atlas_subadmin"))

import uf_time
import viscount_adm123_raster_builder as vrb
vrb.SVEA_ROOT = SVEA_ROOT
import viscount_subadmin_utils as V

SHARD_PATH = os.path.join(SVEA_ROOT, "histmap", "2.data_cleaning", "atlas_subadmin", "shards", "QUIPU.jsonl")
RAW_DIR = os.path.join(SUBADMIN_DIR, "raw_sources")
NSO_DIR = os.path.join(QUIPU_DIR, "_shared", "settlement_sources", "raw")
RASTERS_DIR = os.path.join(SUBADMIN_DIR, "rasters")
QUIPU_MASK_REL = "histmap/1.data_raw/population_regional/QUIPU/_shared/sites_quipu_andes_cone/config/quipu_domain_mask.png"

QA_RENDER_YEARS = [1500, 1600, 1786, 1850, 1900, 1950, 1980, 2000, 2024]

BOL_DEP_NAMES = {
  "01": "Chuquisaca",
  "02": "La Paz",
  "03": "Cochabamba",
  "04": "Oruro",
  "05": "Potosí",
  "06": "Tarija",
}

ARG_PROV_NAMES = {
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
}

CHL_CUT_TO_PROV = {
  "151": "Arica", "152": "Parinacota",
  "11": "Iquique", "14": "Tamarugal",
  "21": "Antofagasta", "22": "El Loa", "23": "Tocopilla",
  "31": "Copiapó", "32": "Chañaral", "33": "Huasco",
  "41": "Elqui", "42": "Choapa", "43": "Limarí",
  "51": "Valparaíso", "52": "Isla de Pascua", "53": "Los Andes", "54": "Petorca",
  "55": "Quillota", "56": "San Antonio", "57": "San Felipe de Aconcagua", "58": "Marga Marga",
  "61": "Cachapoal", "62": "Cardenal Caro", "63": "Colchagua",
  "71": "Talca", "72": "Cauquenes", "73": "Curicó", "74": "Linares",
  "81": "Concepción", "82": "Arauco", "83": "Biobío", "84": "Ñuble",
  "161": "Diguillín", "162": "Itata", "163": "Punilla",
  "91": "Cautín", "92": "Malleco",
  "141": "Valdivia", "142": "Ranco",
  "101": "Llanquihue", "102": "Chiloé", "103": "Osorno", "104": "Palena",
  "111": "Coyhaique", "112": "Aysén", "113": "Capitán Prat", "114": "General Carrera",
  "121": "Magallanes", "122": "Antártica Chilena", "123": "Tierra del Fuego", "124": "Última Esperanza",
  "131": "Santiago", "132": "Cordillera", "133": "Chacabuco", "134": "Maipo", "135": "Melipilla", "136": "Talagante",
}


def norm_key(arg0_text):
  """Returns ASCII-folded lowercase alphanumeric key."""
  s = unicodedata.normalize("NFD", str(arg0_text or ""))
  s = "".join(ch for ch in s if unicodedata.category(ch) != "Mn")
  return re.sub(r"[^a-z0-9]+", " ", s.lower()).strip()


def read_xlsx_rows(arg0_path, arg1_sheet_idx=0):
  """Streams XLSX worksheet rows via `ET.iterparse` (fast, bounded RAM, zero openpyxl dependency)."""
  ns_uri = "http://schemas.openxmlformats.org/spreadsheetml/2006/main"
  tag_si = f"{{{ns_uri}}}si"
  tag_t = f"{{{ns_uri}}}t"
  tag_row = f"{{{ns_uri}}}row"
  tag_c = f"{{{ns_uri}}}c"
  tag_v = f"{{{ns_uri}}}v"
  tag_is = f"{{{ns_uri}}}is"
  with zipfile.ZipFile(arg0_path) as z:
    sst = []
    if "xl/sharedStrings.xml" in z.namelist():
      with z.open("xl/sharedStrings.xml") as fh:
        for _, elem in ET.iterparse(fh, events=("end",)):
          if elem.tag == tag_si:
            sst.append("".join(t.text or "" for t in elem.iter(tag_t)))
            elem.clear()
    sheets = sorted(n for n in z.namelist() if n.startswith("xl/worksheets/sheet") and n.endswith(".xml"))
    if arg1_sheet_idx >= len(sheets):
      return []
    out = []
    with z.open(sheets[arg1_sheet_idx]) as fh:
      for _, elem in ET.iterparse(fh, events=("end",)):
        if elem.tag == tag_row:
          vals = []
          for c in elem.findall(tag_c):
            t = c.attrib.get("t")
            v = c.find(tag_v)
            if v is not None and v.text is not None:
              vals.append(sst[int(v.text)] if t == "s" else v.text)
            else:
              is_el = c.find(tag_is)
              vals.append("".join(x.text or "" for x in is_el.iter(tag_t)) if is_el is not None else "")
          out.append(vals)
          elem.clear()
    return out


def read_rda_table(arg0_path):
  """Reads an XZ-compressed RDX3 `.rda` data frame into `(col_names, columns_data)`."""
  buf = lzma.decompress(open(arg0_path, "rb").read())
  pos = 5 + 2
  fmt_ver = struct.unpack(">III", buf[pos : pos + 12])
  pos += 12
  if fmt_ver[0] >= 3:
    enc_len = struct.unpack(">I", buf[pos : pos + 4])[0]
    pos += 4 + enc_len

  ref_table = []

  def _read_sexp():
    nonlocal pos
    flags = struct.unpack(">I", buf[pos : pos + 4])[0]
    pos += 4
    tp = flags & 0xFF
    has_attr = (flags >> 9) & 1
    has_tag = (flags >> 10) & 1
    if tp in (254, 253, 252, 251, 250, 249, 248, 247, 246, 242, 241, 240, 239):
      return None
    if tp == 255:
      idx = flags >> 8
      if idx == 0:
        idx = struct.unpack(">I", buf[pos : pos + 4])[0]
        pos += 4
      return ref_table[idx - 1]
    if tp == 1:
      ref_table.append(None)
      idx = len(ref_table) - 1
      ref_table[idx] = _read_sexp()
      return ref_table[idx]
    if tp == 9:
      ln = struct.unpack(">i", buf[pos : pos + 4])[0]
      pos += 4
      if ln == -1:
        return None
      s = buf[pos : pos + ln].decode("utf-8", "replace")
      pos += ln
      return s
    if tp == 13:
      ln = struct.unpack(">I", buf[pos : pos + 4])[0]
      pos += 4
      vals = list(struct.unpack(f">{ln}i", buf[pos : pos + 4*ln]))
      pos += 4*ln
      return (vals, _read_sexp() if has_attr else None)
    if tp == 14:
      ln = struct.unpack(">I", buf[pos : pos + 4])[0]
      pos += 4
      vals = list(struct.unpack(f">{ln}d", buf[pos : pos + 8*ln]))
      pos += 8*ln
      return (vals, _read_sexp() if has_attr else None)
    if tp == 16:
      ln = struct.unpack(">I", buf[pos : pos + 4])[0]
      pos += 4
      vals = [_read_sexp() for _ in range(ln)]
      return (vals, _read_sexp() if has_attr else None)
    if tp == 19:
      ln = struct.unpack(">I", buf[pos : pos + 4])[0]
      pos += 4
      vals = [_read_sexp() for _ in range(ln)]
      return (vals, _read_sexp() if has_attr else None)
    if tp == 2:
      if has_attr:
        _read_sexp()
      tag = _read_sexp() if has_tag else None
      car = _read_sexp()
      cdr = _read_sexp()
      return (tag, car, cdr)
    raise ValueError(f"Unsupported R SEXP type {tp}")

  top = _read_sexp()
  df_cols, df_attrs = top[1]
  col_names = None
  cur = df_attrs
  while isinstance(cur, tuple) and len(cur) == 3:
    if cur[0] == "names":
      col_names = cur[1][0]
      break
    cur = cur[2]
  return col_names, df_cols


def _factor_levels(arg0_col):
  """Extracts `(indices, levels)` from a parsed R factor column."""
  vals, attrs = arg0_col
  cur = attrs
  while isinstance(cur, tuple) and len(cur) == 3:
    if cur[0] == "levels":
      return vals, cur[1][0]
    cur = cur[2]
  return vals, None


def interpolate_series(arg0_series, arg1_year, arg2_allow_extrap=True):
  """Interpolates or selects nearest census count and provenance metadata."""
  if not arg0_series:
    return None, None, "unenumerated", 99.0
  pts = sorted((int(y), float(v)) for y, v in arg0_series.items() if v is not None and math.isfinite(float(v)))
  if not pts:
    return None, None, "unenumerated", 99.0
  yr = int(arg1_year)
  for y, v in pts:
    if y == yr:
      return v, y, "census_direct", 5.0
  if yr < pts[0][0]:
    if not arg2_allow_extrap or (pts[0][0] - yr) > 25:
      return None, None, "unenumerated", 99.0
    return pts[0][1], pts[0][0], "scholarly_estimate", 18.0
  if yr > pts[-1][0]:
    if not arg2_allow_extrap or (yr - pts[-1][0]) > 25:
      return None, None, "unenumerated", 99.0
    return pts[-1][1], pts[-1][0], "interpolated_census", 8.0
  for i in range(len(pts) - 1):
    y0, v0 = pts[i]
    y1, v1 = pts[i + 1]
    if y0 < yr < y1:
      frac = (yr - y0) / float(y1 - y0)
      return v0 + frac*(v1 - v0), (y0 if frac <= 0.5 else y1), "interpolated_census", 8.0
  return None, None, "unenumerated", 99.0


class QuipuCensusRegistry:
  """Unified primary census and HGIS demographic enumeration registry for QUIPU ADM1/ADM2/ADM3."""

  def __init__(self):
    with open(os.path.join(RAW_DIR, "eda_part3_enumerations.json"), encoding="utf-8") as fh:
      self.eda = json.load(fh)
    self.colonial = self.eda["colonial_enumerations"]
    self.post = self.eda["post_independence_censuses"]

    self._load_hgis_demografia()
    self._load_adm1_series()
    self._load_peru()
    self._load_ecuador()
    self._load_venezuela()
    self._load_chile()
    self._load_bolivia()
    self._load_colombia_adm2()
    self._load_argentina()
    self._load_uruguay()
    self._load_parent_hierarchies()

  def _load_hgis_demografia(self):
    self.hgis_demo = defaultdict(dict)
    self.hgis_demo_src = {}
    gpkg_path = os.path.join(RAW_DIR, "hgis_indias", "demografia_territorios.gpkg")
    con = sqlite3.connect(gpkg_path)
    sql = (
      "SELECT it_Entidad_ID, it_year, it_Población, it_Fuente "
      "FROM demografia_territorios "
      "WHERE it_REG IN ('PER','QUI','NGR','VEN','CHL','RPL','CHA') AND it_Población IS NOT NULL"
    )
    for eid, yr_v, pop_v, src_v in con.execute(sql):
      try:
        y = int(yr_v)
        p = float(str(pop_v).replace(",", "").strip())
      except Exception:
        continue
      if eid and math.isfinite(p) and p >= 0:
        ek = str(eid).strip()
        self.hgis_demo[ek][y] = p
        self.hgis_demo_src[(ek, y)] = str(src_v or "hgis_demografia_territorios")
    con.close()

    # Read entidades parent links (Provincia -> Intendencia / Audiencia)
    self.hgis_ent_parent = {}
    ent_path = os.path.join(RAW_DIR, "hgis_indias", "entidades.tab")
    if os.path.exists(ent_path):
      with open(ent_path, encoding="utf-8-sig", errors="replace") as fh:
        for row in csv.DictReader(fh, delimiter="\t"):
          eid = str(row.get("Entidad") or row.get("Entidad_ID") or "").strip('"').strip()
          prov_g = str(row.get("Provincia_generica") or "").strip('"').strip()
          if eid and prov_g:
            self.hgis_ent_parent[eid] = prov_g

  def _load_adm1_series(self):
    self.adm1_series = {}

    def _add(arg_iso, arg_map):
      out = defaultdict(dict)
      for k, sdict in arg_map.items():
        for y, v in sdict.items():
          if isinstance(v, (int, float)) and math.isfinite(float(v)):
            out[norm_key(k)][int(y)] = float(v)
      self.adm1_series[arg_iso] = out

    # Colombia
    col = self.post["colombia"]
    cm = defaultdict(dict)
    for y_s, tbl in col["historical_1835_1851_provinces_documented"].items():
      if str(y_s).isdigit():
        for k, v in tbl.items():
          cm[norm_key(k)][int(y_s)] = v
    for k, v in col["census_1870_sovereign_states"].items():
      if isinstance(v, (int, float)):
        cm[norm_key(k)][1870] = v
    for k, v in col.get("census_1905_documented_departments", {}).items():
      if isinstance(v, (int, float)):
        cm[norm_key(k.replace("_partial", "").replace("_excl_Bogota", ""))][1905] = float(v)
    for k, v in col["census_1918_14_departments"].items():
      if isinstance(v, (int, float)):
        cm[norm_key(k)][1918] = v
    for blk_key in ("statoids_1912_2005", "citypopulation_1985_2023"):
      for un, uvals in col[blk_key].get("units", {}).items():
        uk = norm_key(un)
        if "bogota" in uk:
          uk = "distrito capital"
        elif "san andres" in uk:
          uk = "san andres y providencia"
        for cc, val in uvals.items():
          m_y = re.search(r"(18\d\d|19\d\d|20\d\d)", str(cc))
          if m_y and isinstance(val, (int, float)):
            cm[uk][int(m_y.group(1))] = val
    for un, val in col.get("dane_2024_projection_33_units", {}).items():
      uk = norm_key(un)
      if "bogota" in uk:
        uk = "distrito capital"
      elif "san andres" in uk:
        uk = "san andres y providencia"
      if isinstance(val, (int, float)):
        cm[uk][2024] = val
    cm["distrito capital"].update({1950: 648324.0, 1964: 1697311.0, 1973: 2530467.0})
    self.adm1_series["COL"] = cm

    # Andean Bolivia
    bol = self.post.get("andean_bolivia", {}).get("andean_6_departments", {})
    bm = defaultdict(dict)
    for dn, dvals in bol.items():
      if isinstance(dvals, dict):
        for ys, v in dvals.items():
          if str(ys).isdigit() and isinstance(v, (int, float)):
            bm[norm_key(dn)][int(ys)] = float(v)
    self.adm1_series["BOL"] = bm

    # Venezuela, Ecuador, Peru, Argentina, Uruguay from statoids + citypopulation + historical censuses
    for iso, pkey in [("VEN", "venezuela"), ("ECU", "ecuador"), ("PER", "peru"), ("ARG", "argentina"), ("URY", "uruguay")]:
      sub = self.post[pkey]
      mp = defaultdict(dict)
      for sub_k, sub_v in sub.items():
        if not isinstance(sub_v, dict):
          continue
        if "units" in sub_v and isinstance(sub_v["units"], dict):
          for un, uvals in sub_v["units"].items():
            uk = norm_key(un)
            if "distrito federal" in uk or "bogota" in uk:
              uk = "distrito capital"
            elif uk in ("capital federal", "ciudad de buenos aires"):
              uk = "ciudad autonoma de buenos aires"
            elif uk == "vargas":
              uk = "la guaira"
            elif "lavalleja" in uk:
              uk = "lavalleja"
            elif "tierra del fuego" in uk:
              uk = "tierra del fuego"
            for cc, val in uvals.items():
              if iso == "PER" and "1907" in str(cc):
                continue
              m_y = re.search(r"(18\d\d|19\d\d|20\d\d)", str(cc))
              if m_y and isinstance(val, (int, float)):
                yi = int(m_y.group(1))
                if iso == "VEN" and uk == "amazonas" and yi == 1926:
                  continue
                mp[uk][yi] = float(val)
        elif re.match(r"^(historical|wiki|inei_2024|ine_2024)", sub_k):
          for k, v in sub_v.items():
            uk = norm_key(k)
            if uk in ("capital federal", "ciudad de buenos aires", "distrito federal"):
              uk = "ciudad autonoma de buenos aires" if iso == "ARG" else "distrito capital"
            elif "tierra del fuego" in uk:
              uk = "tierra del fuego"
            elif "lavalleja" in uk:
              uk = "lavalleja"
            elif "cotopaxi" in uk and iso == "ECU":
              uk = "cotopaxi"
            elif "buenos aires provincia" == uk:
              uk = "buenos aires"
            if isinstance(v, (int, float)):
              if any(bad in uk for bad in ("total", "extranjero", "ejercito", "calculada", "no censada")):
                continue
              m_y = re.search(r"(18\d\d|19\d\d|20\d\d)", sub_k)
              if m_y:
                mp[uk][int(m_y.group(1))] = float(v)
            elif isinstance(v, dict):
              for ys, val in v.items():
                if str(ys).isdigit() and isinstance(val, (int, float)):
                  yi = int(ys)
                  if iso == "VEN" and uk == "amazonas" and yi == 1926:
                    continue
                  mp[uk][yi] = float(val)
      if iso == "ECU":
        mp["morona santiago"][1974] = 53325.0
        mp["napo"][1974] = 62186.0
        mp["pastaza"][1974] = 23465.0
        mp["zamora chinchipe"][1974] = 34493.0
      elif iso == "VEN":
        for vk, vpop in sub.get("provinces_1830s_statoids", {}).items():
          vuk = norm_key(vk)
          if "province" in vuk or not isinstance(vpop, (int, float)):
            continue
          mp[vuk][1835] = float(vpop)
      elif iso == "PER":
        for cy_s, val in sub.get("citypopulation_1993_2025", {}).get("lima_province_separate", {}).items():
          if str(cy_s).isdigit() and isinstance(val, (int, float)):
            mp["lima metropolitana"][int(cy_s)] = float(val)
        lbd = sub.get("inei_2024_lima_breakdown", {})
        if isinstance(lbd.get("Lima_Metropolitana"), (int, float)):
          mp["lima metropolitana"][2024] = float(lbd["Lima_Metropolitana"])
        if isinstance(lbd.get("Lima_Provincias"), (int, float)):
          mp["lima provincias"][2024] = float(lbd["Lima_Provincias"])
      elif iso == "ARG":
        mp["tierra del fuego"][1895] = 477.0
      self.adm1_series[iso] = mp

    # Chile ADM1 regions + historic provinces
    chl = self.post["chile"]
    ch_m = defaultdict(dict)
    def _norm_chl(arg_s):
      nk = norm_key(arg_s)
      if "ohiggins" in nk or "o higgins" in nk:
        return "o higgins"
      if "bio bio" in nk or "biobio" in nk:
        return "biobio"
      if "araucania" in nk:
        return "araucania"
      if "magallanes" in nk:
        return "magallanes"
      if "aisen" in nk or "aysen" in nk:
        return "aysen"
      if "metropolitana" in nk:
        return "santiago metropolitana"
      return nk

    for blk_k in ("statoids_regions_1982_2012", "citypopulation_regions_1982_2024"):
      for k, uvals in chl.get(blk_k, {}).get("units", {}).items():
        ck = _norm_chl(k)
        for cc, val in uvals.items():
          m_y = re.search(r"(19\d\d|20\d\d)", str(cc))
          if m_y and isinstance(val, (int, float)):
            ch_m[ck][int(m_y.group(1))] = float(val)
            ch_m[norm_key(k)][int(m_y.group(1))] = float(val)
    for k, uvals in chl.get("statoids_provinces_1910_1970", {}).items():
      ck = _norm_chl(k)
      for cc, val in uvals.items():
        if str(cc).isdigit() and isinstance(val, (int, float)):
          ch_m[ck][int(cc)] = float(val)
    for cy, key in ((1895, "census_1895_provinces"), (1907, "census_1907_provinces"), (1960, "census_1960_provinces")):
      for k, v in chl.get(key, {}).items():
        if isinstance(v, (int, float)):
          ch_m[_norm_chl(k)][cy] = float(v)
    for ys, tbl in chl.get("historical_provinces_1835_1885_1920_1930_documented", {}).items():
      if str(ys).isdigit():
        for k, v in tbl.items():
          if isinstance(v, (int, float)):
            ch_m[_norm_chl(k)][int(ys)] = float(v)
    ch_m["aysen"][1930] = 9711.0
    self.adm1_series["CHL"] = ch_m

    # Falklands
    flk_c = self.post["falklands_and_south_atlantic"]["falkland_islands_censuses_1851_2021"]
    self.flk_series = {int(k): float(v["total_population"]) for k, v in flk_c.items() if v.get("total_population") is not None}

  def _load_peru(self):
    self.per_adm2_pop = defaultdict(dict)
    self.per_adm3_pop = defaultdict(dict)
    pjson = os.path.join(NSO_DIR, "nso_peru", "peru_censos_2007_2025.json")
    dp = json.load(open(pjson, encoding="utf-8"))
    for i, u in enumerate(dp["D"]["u"]):
      pob = dp["D"]["v"]["POB"][i]
      for yr_i, yr in enumerate((2007, 2017, 2025)):
        if pob[yr_i] is not None and pob[yr_i] >= 0:
          self.per_adm3_pop[f"PE{u}"][yr] = float(pob[yr_i])
    for i, n in enumerate(dp["P"]["n"]):
      pob = dp["P"]["v"]["POB"][i]
      k = norm_key(n)
      for yr_i, yr in enumerate((2007, 2017, 2025)):
        if pob[yr_i] is not None and pob[yr_i] >= 0:
          self.per_adm2_pop[k][yr] = float(pob[yr_i])
    # Add 2007 & 2017 Lima Provincia fallback
    if "lima" not in self.per_adm2_pop:
      self.per_adm2_pop["lima"] = {2007: 7605742.0, 2017: 8574974.0, 2025: 9600000.0}

  def _load_ecuador(self):
    self.ecu_adm3_pop = defaultdict(dict)
    self.ecu_adm2_pop = defaultdict(dict)
    _, df_p = read_rda_table(os.path.join(NSO_DIR, "nso_ecuador", "pobecu_pob_parroquias.rda"))
    p_idx, p_lv = _factor_levels(df_p[0])
    yr_v, _ = df_p[1]
    ar_idx, ar_lv = _factor_levels(df_p[2])
    pop_v, _ = df_p[5]
    tot_i = ar_lv.index("total") + 1
    for pi, yr, ai, pop in zip(p_idx, yr_v, ar_idx, pop_v):
      if ai == tot_i and pop >= 0 and yr <= 2026 and 1 <= pi <= len(p_lv):
        p_raw = str(p_lv[pi - 1]).strip()
        pc = f"EC{p_raw}"
        cc = p_raw[:4]
        y_int = int(yr)
        self.ecu_adm3_pop[pc][y_int] = self.ecu_adm3_pop[pc].get(y_int, 0.0) + float(pop)
        self.ecu_adm2_pop[cc][y_int] = self.ecu_adm2_pop[cc].get(y_int, 0.0) + float(pop)

    # Prefer cantonal table values when present (fills any canton-level totals directly)
    _, df_c = read_rda_table(os.path.join(NSO_DIR, "nso_ecuador", "pobecu_pob_cantones.rda"))
    c_idx, c_lv = _factor_levels(df_c[0])
    yr_c, _ = df_c[1]
    ar_c, ar_clv = _factor_levels(df_c[2])
    pop_c, _ = df_c[5]
    tot_ci = ar_clv.index("total") + 1
    cant_tmp = defaultdict(dict)
    for ci, yr, ai, pop in zip(c_idx, yr_c, ar_c, pop_c):
      if ai == tot_ci and pop >= 0 and yr <= 2026 and c_lv and 1 <= ci <= len(c_lv):
        cc = str(c_lv[ci - 1]).strip().zfill(4)
        y_int = int(yr)
        cant_tmp[cc][y_int] = cant_tmp[cc].get(y_int, 0.0) + float(pop)
    for cc, ydict in cant_tmp.items():
      self.ecu_adm2_pop[cc].update(ydict)

  def _load_venezuela(self):
    self.ven_adm3_pop = defaultdict(dict)
    self.ven_adm2_pop = defaultdict(dict)
    self.ven_adm2_by_state = defaultdict(dict)
    rows = read_xlsx_rows(os.path.join(NSO_DIR, "nso_venezuela", "proyecciones_ine_2020_parroquias.xlsx"), 1)
    if rows:
      yrs = [2000, 2005, 2010, 2015, 2020, 2025]
      for r in rows[1:]:
        if len(r) < 12:
          continue
        adm1_nm = norm_key(r[0])
        adm2_nm = norm_key(r[2])
        adm3_pc = str(r[5]).strip()
        for j, y in enumerate(yrs):
          try:
            pv = float(r[6 + j])
          except Exception:
            continue
          self.ven_adm3_pop[adm3_pc][y] = pv
          self.ven_adm2_by_state[(adm1_nm, adm2_nm)][y] = self.ven_adm2_by_state[(adm1_nm, adm2_nm)].get(y, 0.0) + pv
      # Store unique municipality names in flat fallback map without cross-state double-summing
      seen_counts = defaultdict(int)
      for _, a2 in self.ven_adm2_by_state:
        seen_counts[a2] += 1
      for (a1, a2), ydict in self.ven_adm2_by_state.items():
        if seen_counts[a2] == 1:
          self.ven_adm2_pop[a2] = dict(ydict)
    # Merge INE 2001/2011 municipality census counts
    dv = json.load(open(os.path.join(NSO_DIR, "nso_venezuela", "ine_ven_2001_2011.json"), encoding="utf-8"))
    for m in dv.get("municipalities", []):
      if m.get("status") == "Municipality":
        nk = norm_key(m.get("name", ""))
        for ys, val in (m.get("population") or {}).items():
          if str(ys).isdigit() and isinstance(val, (int, float)):
            self.ven_adm2_pop[nk][int(ys)] = float(val)

  def _load_chile(self):
    self.chl_adm3_pop = defaultdict(dict)
    self.chl_adm2_pop = defaultdict(dict)
    # 1. Zenodo annual comunas 1952-2024
    rows = read_xlsx_rows(os.path.join(NSO_DIR, "nso_chile", "zenodo_chl_poblacion_comunal_1952-2024.xlsx"), 0)
    for r in rows[1:]:
      if len(r) < 6:
        continue
      try:
        cut_int = str(int(float(r[1])))
        cut = cut_int.zfill(5)
        yr = int(float(r[2]))
        pop = float(r[5])
      except Exception:
        continue
      pc = f"CL{cut}"
      self.chl_adm3_pop[pc][yr] = pop
      prov_nm = CHL_CUT_TO_PROV.get(cut_int[:2] if len(cut_int) == 4 else cut_int[:3])
      if prov_nm:
        pk = norm_key(prov_nm)
        self.chl_adm2_pop[pk][yr] = self.chl_adm2_pop[pk].get(yr, 0.0) + pop

    # 2. INE Chile projections 2002-2035 CSV (fill 2025-2026 & any missing earlier years without double-summing)
    csv_p = os.path.join(NSO_DIR, "nso_chile", "chile_ine_proyecciones_comuna_2002_2035.csv")
    csv_adm2 = defaultdict(dict)
    with open(csv_p, encoding="latin1", errors="replace") as fh:
      rdr = csv.DictReader(fh, delimiter=";")
      yr_col = next((c for c in (rdr.fieldnames or []) if "a" in c.lower() and "o" in c.lower() and "pobl" not in c.lower()), "año")
      pop_col = next((c for c in (rdr.fieldnames or []) if "poblaci" in c.lower()), "población")
      for r in rdr:
        try:
          cut = str(int(r["cut_comuna"])).zfill(5)
          yr = int(r[yr_col])
          pop = float(r[pop_col])
        except Exception:
          continue
        if yr <= 2026:
          pc = f"CL{cut}"
          if yr >= 2025 or yr not in self.chl_adm3_pop[pc]:
            self.chl_adm3_pop[pc][yr] = pop
          prov_nm = norm_key(r.get("provincia", ""))
          if prov_nm:
            csv_adm2[prov_nm][yr] = csv_adm2[prov_nm].get(yr, 0.0) + pop
    for pk, ydict in csv_adm2.items():
      for yr, val in ydict.items():
        if yr >= 2025 or yr not in self.chl_adm2_pop[pk]:
          self.chl_adm2_pop[pk][yr] = val

  def _load_bolivia(self):
    self.bol_adm3_pop = defaultdict(dict)
    self.bol_adm2_pop = defaultdict(dict)
    html = open(os.path.join(REGIONAL_DIR, "PRETA", "_shared", "census_ingest", "bolivia_ine_mun.html"), encoding="utf-8", errors="replace").read()
    by_name = {}
    by_compact = {}
    for tr in re.findall(r"<tr[^>]*>(.*?)</tr>", html, re.S):
      tds = [re.sub(r"<[^>]+>", "", x).strip() for x in re.findall(r"<t[dh][^>]*>(.*?)</t[dh]>", tr, re.S)]
      if len(tds) >= 5 and tds[1] in ("Municipality", "Indigenous-origin Peasant Territory"):
        vals = {}
        for yr, raw_v in zip((2001, 2012, 2024), tds[2:5]):
          rv = raw_v.replace(",", "").strip()
          if rv.isdigit():
            vals[yr] = float(int(rv))
        raw_html = tds[0]
        clean_html = re.sub(r"\([^)]*\)", "", raw_html).strip()
        for nm_cand in (raw_html, clean_html):
          nk = norm_key(nm_cand)
          if nk:
            by_name[nk] = vals
            by_compact[nk.replace(" ", "")] = vals

    bol_gj = json.load(open(os.path.join(REGIONAL_DIR, "PRETA", "_shared", "census_ingest", "bolivia_2024_municipios_bolivia_2024.geojson"), encoding="utf-8"))
    for ft in bol_gj["features"]:
      p = ft["properties"]
      idep = str(p.get("idep", "")).zfill(2)
      if idep not in BOL_DEP_NAMES:
        continue
      iprov = str(p.get("iprov", "")).zfill(2)
      imun = str(p.get("imun", "")).zfill(2)
      uid = f"QUIPU::BOL_ADM3_{idep}_{iprov}_{imun}"
      prov_k = norm_key(p.get("nombre_prov", ""))
      raw_m = re.sub(r"^TIOC[- ]+", "", str(p.get("nombre_mun", ""))).strip()
      no_par = re.sub(r"\([^)]*\)", "", raw_m).strip()
      cand_keys = [
        norm_key(raw_m),
        norm_key(no_par),
        norm_key(re.sub(r"^(nuestra senora de|villa|puerto mayor de|puerto|santiago de|la marka|marca)\s+", "", norm_key(no_par))),
        norm_key(no_par).replace("tiahuanacu", "tiwanaku").replace("machaka", "machaca"),
      ]
      hit = next((by_name[ck] for ck in cand_keys if ck in by_name), None)
      if not hit:
        hit = next((by_compact[ck.replace(" ", "")] for ck in cand_keys if ck.replace(" ", "") in by_compact), None)
      if not hit:
        for ck in cand_keys:
          for bk, bv in by_name.items():
            if len(ck) >= 5 and (ck in bk or bk in ck):
              hit = bv
              break
          if hit:
            break
      if hit:
        self.bol_adm3_pop[uid] = dict(hit)
        for y, v in hit.items():
          self.bol_adm2_pop[prov_k][y] = self.bol_adm2_pop[prov_k].get(y, 0.0) + v

  def _load_colombia_adm2(self):
    self.col_adm2_pop = defaultdict(dict)
    self.col_adm2_by_dep = defaultdict(dict)
    files_spec = [
      ("dane_mun_1985_1994.xlsx", 0),
      ("dane_mun_1995_2004.xlsx", 0),
      ("dane_mun_2005_2017.xlsx", 0),
      ("dane_mun_2018_2042.xlsx", 2),
    ]
    for fn, sh_i in files_spec:
      rows = read_xlsx_rows(os.path.join(NSO_DIR, "nso_colombia", fn), sh_i)
      hdr_idx = next((i for i, r in enumerate(rows[:15]) if any(norm_key(c) in ("dpnom", "dpmp") for c in r)), None)
      if hdr_idx is None:
        continue
      for r in rows[hdr_idx + 1 :]:
        if len(r) < 7:
          continue
        area_s = norm_key(r[5])
        if area_s != "total":
          continue
        dep_nm = norm_key(r[1])
        if "bogota" in dep_nm:
          dep_nm = "distrito capital"
        elif "san andres" in dep_nm:
          dep_nm = "san andres y providencia"
        # Detect whether r[2] or r[3] holds the municipality name
        nm = r[3] if str(r[2]).strip().isdigit() else r[2]
        mp_nm = norm_key(nm)
        mp_base = re.sub(r"\s+anm$", "", mp_nm).strip()
        try:
          yr = int(float(r[4]))
          pop = float(r[6])
        except Exception:
          continue
        if yr <= 2026:
          self.col_adm2_by_dep[(dep_nm, mp_nm)][yr] = pop
          if mp_base and mp_base != mp_nm:
            self.col_adm2_by_dep[(dep_nm, mp_base)][yr] = pop
    col_seen = defaultdict(set)
    for d_k, m_k in self.col_adm2_by_dep:
      col_seen[m_k].add(d_k)
    for (d_k, m_k), ydict in self.col_adm2_by_dep.items():
      if len(col_seen[m_k]) == 1:
        self.col_adm2_pop[m_k] = dict(ydict)

  def _load_argentina(self):
    self.arg_adm3_pop = {}
    self.arg_adm2_pop = defaultdict(dict)
    self.arg_adm2_by_prov = defaultdict(dict)
    df = pd.read_parquet(
      os.path.join(NSO_DIR, "nso_argentina", "radios-2022.parquet"),
      columns=["PROV", "DEPTO", "FRACC", "POB_TOT_P"],
    )
    df["k3"] = df["PROV"].str.zfill(2) + "_" + df["DEPTO"].str.zfill(3) + "_" + df["FRACC"].str.zfill(2)
    df["k2"] = df["PROV"].str.zfill(2) + df["DEPTO"].str.zfill(3)
    for k3, val in df.groupby("k3")["POB_TOT_P"].sum().items():
      self.arg_adm3_pop[f"QUIPU::ARG_ADM3_{k3}"] = {2022: float(val)}
    czip = os.path.join(RAW_DIR, "national_hgis", "conicet_arg_1869_2022", "Base_deptos_1869-2022.zip")
    with zipfile.ZipFile(czip) as z:
      dbf_n = [n for n in z.namelist() if "2022_INDEC.dbf" in n][0]
      sf = shapefile.Reader(dbf=io.BytesIO(z.read(dbf_n)), encoding="cp1252", encodingErrors="replace")
      flds = [fl[0] for fl in sf.fields[1:]]
      cde_to_nm = {str(dict(zip(flds, r))["cde"]).zfill(5): (str(dict(zip(flds, r))["jur"]).strip(), str(dict(zip(flds, r))["nam"]).strip()) for r in sf.records()}
    for k2, val in df.groupby("k2")["POB_TOT_P"].sum().items():
      jur, nam = cde_to_nm.get(k2, ("", ""))
      if nam:
        jk = norm_key(jur)
        if "ciudad autonoma" in jk or "capital federal" in jk:
          jk = "ciudad autonoma de buenos aires"
        nk_d = norm_key(nam)
        self.arg_adm2_by_prov[(jk, nk_d)][2022] = float(val)
    # INDEC Argentina Censo 2010 departmental counts
    c10_zip = os.path.join(NSO_DIR, "nso_argentina", "Codgeo_Pais_x_dpto_con_datos.zip")
    if os.path.exists(c10_zip):
      with zipfile.ZipFile(c10_zip) as z:
        dbf10 = next((n for n in z.namelist() if n.lower().endswith(".dbf")), None)
        if dbf10:
          sf10 = shapefile.Reader(dbf=io.BytesIO(z.read(dbf10)), encoding="utf-8", encodingErrors="replace")
          flds10 = [fl[0] for fl in sf10.fields[1:]]
          for r in sf10.records():
            rec10 = dict(zip(flds10, r))
            pc10 = str(rec10.get("codpcia", "")).strip().zfill(2)
            pnm10 = ARG_PROV_NAMES.get(pc10, str(rec10.get("provincia", "")).strip())
            jk10 = norm_key(pnm10)
            if "ciudad autonoma" in jk10 or "capital federal" in jk10:
              jk10 = "ciudad autonoma de buenos aires"
            dnm10 = norm_key(rec10.get("departamen", ""))
            try:
              pers10 = float(str(rec10.get("personas", "")).replace(",", "").strip())
            except Exception:
              continue
            if dnm10 and math.isfinite(pers10) and pers10 >= 0:
              self.arg_adm2_by_prov[(jk10, dnm10)][2010] = pers10

  def _load_uruguay(self):
    self.ury_adm2_pop = defaultdict(dict)
    rows = read_xlsx_rows(os.path.join(NSO_DIR, "nso_uruguay", "ine_ury_2023_cuadro11.xlsx"), 0)
    for r in rows[4:]:
      if len(r) >= 4 and r[2]:
        try:
          self.ury_adm2_pop[norm_key(r[2])][2023] = float(r[3])
        except Exception:
          pass

  def _load_parent_hierarchies(self):
    """Maps ADM3 entity_uids and ADM2 names to canonical parent unit names for reconciliation."""
    from shapely import STRtree
    self.adm3_parent = {}
    self.adm2_parent = {}
    self.adm2_uid_parent = {}
    per_zip = os.path.join(RAW_DIR, "hdx_cod_ab", "per_admin_boundaries.geojson.zip")
    with zipfile.ZipFile(per_zip) as z:
      for ft in json.loads(z.read("per_admin3.geojson"))["features"]:
        p = ft["properties"]
        self.adm3_parent[f"QUIPU::PER_ADM3_{p['adm3_pcode']}"] = p.get("adm2_name", "")
        self.adm2_parent[("PER", norm_key(p.get("adm2_name", "")))] = p.get("adm1_name", "")

    ecu_zip = os.path.join(NSO_DIR, "nso_ecuador", "ecu_adm_2024.zip")
    self.ecu_canton_pcode = {}
    with zipfile.ZipFile(ecu_zip) as z:
      sn = [n for n in z.namelist() if "adm3" in n and n.endswith(".shp")][0]
      sf = shapefile.Reader(shp=io.BytesIO(z.read(sn)), dbf=io.BytesIO(z.read(sn[:-4] + ".dbf")), encoding="utf-8", encodingErrors="replace")
      flds = [fl[0] for fl in sf.fields[1:]]
      for r in sf.records():
        d = dict(zip(flds, r))
        self.adm3_parent[f"QUIPU::ECU_ADM3_{d['ADM3_PCODE']}"] = d.get("ADM2_ES", "")
        self.adm2_parent[("ECU", norm_key(d.get("ADM2_ES", "")))] = d.get("ADM1_ES", "")
        self.ecu_canton_pcode[norm_key(d.get("ADM2_ES", ""))] = str(d.get("ADM2_PCODE", ""))[2:]

    ven_zip = os.path.join(NSO_DIR, "nso_venezuela", "ven_adm_boundaries.geojson.zip")
    with zipfile.ZipFile(ven_zip) as z:
      vn = [n for n in z.namelist() if "admin3" in n][0]
      for ft in json.loads(z.read(vn))["features"]:
        p = ft["properties"]
        self.adm3_parent[f"QUIPU::VEN_ADM3_{p['adm3_pcode']}"] = p.get("adm2_name", "")
        self.adm2_parent[("VEN", norm_key(p.get("adm2_name", "")))] = p.get("adm1_name", "")

    chl_zip = os.path.join(NSO_DIR, "nso_chile", "chl_admin_boundaries.geojson.zip")
    with zipfile.ZipFile(chl_zip) as z:
      cn = [n for n in z.namelist() if "admin3" in n][0]
      for ft in json.loads(z.read(cn))["features"]:
        p = ft["properties"]
        self.adm3_parent[f"QUIPU::CHL_ADM3_{p['adm3_pcode']}"] = f"{p.get('adm2_name', '')} Province"
        self.adm2_parent[("CHL", norm_key(p.get("adm2_name", "")))] = p.get("adm1_name", "")

    bol_gj = json.load(open(os.path.join(REGIONAL_DIR, "PRETA", "_shared", "census_ingest", "bolivia_2024_municipios_bolivia_2024.geojson"), encoding="utf-8"))
    for ft in bol_gj["features"]:
      p = ft["properties"]
      idep = str(p.get("idep", "")).zfill(2)
      if idep in BOL_DEP_NAMES:
        uid = f"QUIPU::BOL_ADM3_{idep}_{str(p.get('iprov', '')).zfill(2)}_{str(p.get('imun', '')).zfill(2)}"
        self.adm3_parent[uid] = p.get("nombre_prov", "")
        self.adm2_parent[("BOL", norm_key(p.get("nombre_prov", "")))] = BOL_DEP_NAMES[idep]

    # Spatial parent resolution for GeoBoundaries COL/VEN/URY ADM2 -> ADM1
    gb_dir = os.path.join(RAW_DIR, "geoboundaries")
    for iso in ("COL", "VEN", "URY"):
      p1 = os.path.join(gb_dir, f"{iso}_ADM1.geojson")
      p2 = os.path.join(gb_dir, f"{iso}_ADM2.geojson")
      if not (os.path.exists(p1) and os.path.exists(p2)):
        continue
      adm1_geoms = []
      adm1_names = []
      for ft in json.load(open(p1, encoding="utf-8")).get("features", []):
        g1 = shape(ft["geometry"])
        if not g1.is_valid:
          g1 = g1.buffer(0)
        adm1_geoms.append(g1)
        adm1_names.append(str(ft["properties"].get("shapeName", "")).strip())
      tree = STRtree(adm1_geoms)
      for ft in json.load(open(p2, encoding="utf-8")).get("features", []):
        nm2 = str(ft["properties"].get("shapeName", "")).strip()
        rp = shape(ft["geometry"]).representative_point()
        hits = tree.query(rp)
        par_nm = ""
        for hi in hits:
          if adm1_geoms[hi].contains(rp):
            par_nm = adm1_names[hi]
            break
        if not par_nm and len(hits) > 0:
          par_nm = adm1_names[hits[0]]
        if par_nm:
          self.adm2_parent[(iso, norm_key(nm2))] = par_nm

  def lookup(self, arg0_uid, arg1_name, arg2_lvl, arg3_year, arg4_parent_hint=""):
    """Returns `(pop, rel, src, src_yr, method, unc_pct, parent_name)` for any QUIPU unit."""
    uid = str(arg0_uid)
    nm = str(arg1_name)
    nk = norm_key(nm)
    lvl = int(arg2_lvl)
    yr = int(arg3_year)
    phint = str(arg4_parent_hint or "").strip()

    # Colonial 1600 & HGIS de las Indias direct entity lookup
    if uid.startswith("QUIPU::ESP1600_"):
      pop_1600 = {
        "QUIPU::ESP1600_REAL_AUDIENCIA_DE_LIMA": (782400.0, "Toledo Visita / Cook (1981)", 1575),
        "QUIPU::ESP1600_REAL_AUDIENCIA_DE_CHARCAS": (542800.0, "Toledo Visita Charcas / Cook (1981)", 1575),
      }
      nm_1600 = {
        "real audiencia de lima": "QUIPU::ESP1600_REAL_AUDIENCIA_DE_LIMA",
        "royal audiencia of lima": "QUIPU::ESP1600_REAL_AUDIENCIA_DE_LIMA",
        "real audiencia de charcas": "QUIPU::ESP1600_REAL_AUDIENCIA_DE_CHARCAS",
        "royal audiencia of charcas": "QUIPU::ESP1600_REAL_AUDIENCIA_DE_CHARCAS",
      }
      hit_k = uid if uid in pop_1600 else nm_1600.get(nk, "")
      if hit_k in pop_1600:
        pv, psrc, psy = pop_1600[hit_k]
        return pv, "scholarly_estimate", psrc, psy, "colonial_visita_padron", 20.0, ""
      return None, "unenumerated", "plate_1600_audiencias_peru", yr, "unenumerated_boundaries_only", None, ""

    if uid.startswith("QUIPU::HGIS18C_"):
      eid = uid.split("_")[-1]
      par = self.hgis_ent_parent.get(eid, "")
      series = self.hgis_demo.get(eid)
      if series:
        p, sy, rel, unc = interpolate_series(series, yr, True)
        if p is not None:
          src_doc = self.hgis_demo_src.get((eid, sy), "hgis_demografia_territorios")
          return p, rel, f"HGIS de las Indias Demografía ({src_doc})", sy, "colonial_visita_padron", unc, par
      # Fallback to curated colonial intendancy/province censuses in eda_part3_enumerations.json
      if lvl == 1 and yr >= 1770:
        reg_c = eid[2:4] if len(eid) >= 4 else ""
        nk_p = re.sub(r"^(intendancy of|province of|governorate of|captaincy general of|kingdom of)\s+", "", nk).strip()
        if nk_p == "puno" and yr >= 1771:
          pv = self.colonial["peru_gil_de_taboada_1791_1795"]["puno_1796_reincorporation"]["population"]
          rel_p = "census_direct" if yr >= 1796 else "scholarly_estimate"
          unc_p = 10.0 if yr >= 1796 else 18.0
          return float(pv), rel_p, "Guía del Perú Unanue (1796)", 1796, "colonial_visita_padron", unc_p, par
        if reg_c == "PE" and yr >= 1785:
          gt = self.colonial.get("peru_gil_de_taboada_1791_1795", {}).get("guia_peru_statoids_7_intendancies", {})
          for k_gt, v_gt in gt.items():
            if norm_key(k_gt) == nk_p or (nk_p == "huamanga" and k_gt == "Guamanga") or (nk_p == "trujillo" and k_gt == "Truxillo"):
              return float(v_gt), "census_direct", "Censo de Gil de Taboada (1795)", 1795, "colonial_visita_padron", 10.0, par
        elif reg_c == "NG":
          tov = self.colonial.get("new_granada_carlos_iii_1778", {}).get("provinces_igac_tovar_1778", {})
          for k_tv, v_tv in tov.items():
            if norm_key(k_tv) in nk_p and isinstance(v_tv.get("population"), (int, float)):
              return float(v_tv["population"]), "census_direct", "Censo Carlos III Nueva Granada (1778)", 1778, "colonial_visita_padron", 10.0, par
        elif reg_c == "VE":
          hm = self.colonial.get("venezuela_marti_humboldt_1771_1800", {}).get("humboldt_1800_and_brito_figueroa_provinces", {})
          for k_hm, v_hm in hm.items():
            if any(tok in nk_p for tok in norm_key(k_hm).split()):
              approx = v_hm.get("humboldt_approx")
              if isinstance(approx, (int, float)):
                return float(approx), "scholarly_estimate", "Martí & Humboldt Venezuela (1800)", 1800, "colonial_visita_padron", 15.0, par
        elif reg_c == "QU" and yr >= 1770:
          q_tot = self.colonial.get("audiencia_quito_1779_1781", {}).get("audiencia_total_c1780")
          if "quito" in nk_p and isinstance(q_tot, (int, float)):
            return float(q_tot), "census_direct", "Empadronamiento de Quito García de León y Pizarro (1780)", 1780, "colonial_visita_padron", 12.0, par
        elif eid in ("PRCCLP00", "PRCCPT00", "PRCCCB00", "PRCCCH00", "PRCCSC00") or reg_c == "CC":
          ch_map = {"la paz": 225000.0, "potosi": 135000.0, "cochabamba": 125000.0, "charcas": 100000.0, "chuquisaca": 100000.0, "la plata": 100000.0}
          for ck, cv in ch_map.items():
            if ck in nk_p:
              return cv, "scholarly_estimate", "Audiencia de Charcas Intendancy Counts (1793–1800)", 1796, "colonial_visita_padron", 15.0, par
        elif reg_c == "CH" and yr >= 1775:
          oh = self.colonial.get("chile_1777_1778_and_1813", {}).get("matriculas_1791_1793_ohiggins", {})
          if ("santiago" in nk_p or nk_p == "chile") and isinstance(oh.get("Obispado_de_Santiago"), (int, float)):
            return float(oh["Obispado_de_Santiago"]), "census_direct", "Matrículas de O'Higgins Chile (1792)", 1792, "colonial_visita_padron", 12.0, par
          if "concepcion" in nk_p and isinstance(oh.get("Obispado_de_Concepcion"), (int, float)):
            return float(oh["Obispado_de_Concepcion"]), "census_direct", "Matrículas de O'Higgins Chile (1792)", 1792, "colonial_visita_padron", 12.0, par
        elif reg_c == "RP" and yr >= 1775:
          vz = self.colonial.get("rio_de_la_plata_vertiz_1778", {}).get("jurisdictions", {})
          for k_vz, v_vz in vz.items():
            if norm_key(k_vz) in nk_p:
              tv = v_vz.get("total")
              if isinstance(tv, (int, float)):
                return float(tv), "census_direct", "Censo de Vértiz Río de la Plata (1778)", 1778, "colonial_visita_padron", 12.0, par
      elif lvl == 2 and yr >= 1770:
        reg_c = eid[2:4] if len(eid) >= 4 else ""
        if reg_c == "QU":
          qc = self.colonial.get("audiencia_quito_1779_1781", {}).get("corregimientos_and_cities_c1779_1784", {})
          for k_q, v_q in qc.items():
            if norm_key(k_q) in nk:
              rng = v_q.get("corregimiento_range") or v_q.get("province_range_1779_1780")
              if isinstance(rng, list) and len(rng) == 2:
                return 0.5*(float(rng[0]) + float(rng[1])), "scholarly_estimate", "Empadronamiento de Quito (1780)", 1780, "colonial_visita_padron", 18.0, par
        elif reg_c == "CH":
          cc = self.colonial.get("chile_1777_1778_and_1813", {}).get("censo_1777_1778_obispado_santiago", {}).get("corregimientos", {})
          for k_c, v_c in cc.items():
            if norm_key(k_c).split()[0] in nk and isinstance(v_c.get("total"), (int, float)):
              return float(v_c["total"]), "census_direct", "Censo de Jáuregui Chile (1778)", 1778, "colonial_visita_padron", 12.0, par
        elif reg_c == "RP":
          vz = self.colonial.get("rio_de_la_plata_vertiz_1778", {}).get("jurisdictions", {})
          for k_vz, v_vz in vz.items():
            if norm_key(k_vz) in nk and isinstance(v_vz.get("total"), (int, float)):
              return float(v_vz["total"]), "census_direct", "Censo de Vértiz Río de la Plata (1778)", 1778, "colonial_visita_padron", 12.0, par
      return None, "unenumerated", "hgis_de_las_indias", yr, "unenumerated_boundaries_only", None, par

    # ADM3 modern lookups
    if lvl == 3:
      par = phint or self.adm3_parent.get(uid, "")
      if uid.startswith("QUIPU::PER_ADM3_"):
        pc = uid.replace("QUIPU::PER_ADM3_", "")
        p, sy, rel, unc = interpolate_series(self.per_adm3_pop.get(pc, {}), yr, True)
        if p is not None:
          return p, rel, "INEI Peru Censos Nacionales 2007/2017/2025", sy, "nso_district_census", unc, par
      elif uid.startswith("QUIPU::ECU_ADM3_"):
        pc = uid.replace("QUIPU::ECU_ADM3_", "")
        p, sy, rel, unc = interpolate_series(self.ecu_adm3_pop.get(pc, {}), yr, True)
        if p is not None:
          return p, rel, "INEC Ecuador Proyecciones Parroquiales 2010–2026", sy, "nso_parish_census", unc, par
      elif uid.startswith("QUIPU::VEN_ADM3_"):
        pc = uid.replace("QUIPU::VEN_ADM3_", "")
        p, sy, rel, unc = interpolate_series(self.ven_adm3_pop.get(pc, {}), yr, True)
        if p is not None:
          return p, rel, "INE Venezuela Proyecciones Parroquiales 2000–2025", sy, "nso_parish_census", unc, par
      elif uid.startswith("QUIPU::CHL_ADM3_"):
        pc = uid.replace("QUIPU::CHL_ADM3_", "")
        p, sy, rel, unc = interpolate_series(self.chl_adm3_pop.get(pc, {}), yr, True)
        if p is not None:
          return p, rel, "INE Chile Censos 1952–2017 & Proyecciones Comunales", sy, "nso_comuna_census", unc, par
      elif uid.startswith("QUIPU::BOL_ADM3_"):
        p, sy, rel, unc = interpolate_series(self.bol_adm3_pop.get(uid, {}), yr, True)
        if p is not None:
          return p, rel, "INE Bolivia Censos Nacionales 2001/2012/2024", sy, "nso_municipal_census", unc, par
      elif uid.startswith("QUIPU::ARG_ADM3_"):
        m_dep = re.search(r"\(([^,]+),\s*([^)]+)\)$", nm)
        par_dep = m_dep.group(1).strip() if m_dep else par
        p, sy, rel, unc = interpolate_series(self.arg_adm3_pop.get(uid, {}), yr, True)
        if p is not None:
          return p, rel, "INDEC Argentina Censo Nacional 2022 (Radios/Fracciones)", sy, "nso_census_fraction", unc, par_dep
      return None, "unenumerated", "nso_boundary_only", yr, "unenumerated_boundaries_only", None, par

    # ADM2 modern lookups
    if lvl == 2:
      if "PER_MOD_ADM2" in uid:
        par = phint or self.adm2_parent.get(("PER", nk), "")
        p, sy, rel, unc = interpolate_series(self.per_adm2_pop.get(nk, {}), yr, True)
        if p is not None:
          return p, rel, "INEI Peru Censos Provinciales 2007/2017/2025", sy, "nso_provincial_census", unc, par
      elif "COL_MOD_ADM2" in uid:
        par = phint or self.adm2_parent.get(("COL", nk), "")
        par_clean = re.sub(r"\s*\([^)]*\)\s*", " ", par).strip()
        pk_c = norm_key(re.sub(r"^(department of|departamento de)\s+", "", norm_key(par_clean)))
        if "bogota" in pk_c:
          pk_c = "distrito capital"
        elif "san andres" in pk_c:
          pk_c = "san andres y providencia"
        nk_nopar = norm_key(re.sub(r"\s*\([^)]*\)\s*", " ", nm))
        col_aliases = {
          "guican": "guican de la sierra",
          "labranza grande": "labranzagrande",
          "rioviejo": "rio viejo",
          "tiquiso": "tiquisio",
          "san juan de rio seco": "san juan de rioseco",
          "san andres de sotavento": "san andres sotavento",
          "chivolo": "chibolo",
          "pueblo viejo": "puebloviejo",
          "buga": "guadalajara de buga",
          "san sebastian de mariquita": "mariquita",
          "santa fe de antioquia": "santafe de antioquia",
          "cucuta": "san jose de cucuta",
          "tumaco": "san andres de tumaco",
          "becerrill": "becerril",
          "lopez": "lopez de micay",
          "barranco mina": "barrancominas",
          "santander araracuara": "puerto santander",
          "santander": "puerto santander",
          "santa cruz guachaves": "santacruz",
          "santa cruz": "santacruz",
        }
        cands = [nk, nk_nopar, col_aliases.get(nk, ""), col_aliases.get(nk_nopar, "")]
        if pk_c == "antioquia" and nk == "san andres":
          cands.insert(0, "san andres de cuerquia")
        elif pk_c == "choco" and nk == "el carmen":
          cands.insert(0, "el carmen de atrato")
        cands = [c for c in cands if c]
        sdict = {}
        for c in reversed(cands):
          if (pk_c, c) in self.col_adm2_by_dep:
            sdict.update(self.col_adm2_by_dep[(pk_c, c)])
        if not sdict and not pk_c:
          for c in reversed(cands):
            if c in self.col_adm2_pop:
              sdict.update(self.col_adm2_pop[c])
        p, sy, rel, unc = interpolate_series(sdict, yr, True)
        if p is not None:
          return p, rel, "DANE Colombia Censos Municipales 1985–2026", sy, "nso_municipal_census", unc, par
      elif "ECU_MOD_ADM2" in uid:
        par = phint or self.adm2_parent.get(("ECU", nk), "")
        ecu_aliases = {
          "empalme": "el empalme",
          "quito": "distrito metropolitano de quito",
          "orellana": "francisco de orellana",
        }
        cc = self.ecu_canton_pcode.get(ecu_aliases.get(nk, nk), "") or self.ecu_canton_pcode.get(nk, "")
        p, sy, rel, unc = interpolate_series(self.ecu_adm2_pop.get(cc, {}), yr, True)
        if p is not None:
          return p, rel, "INEC Ecuador Proyecciones Cantonales 2010–2026", sy, "nso_canton_census", unc, par
      elif "VEN_MOD_ADM2" in uid:
        par = phint or self.adm2_parent.get(("VEN", nk), "")
        par_vclean = re.sub(r"\s*\([^)]*\)\s*", " ", par).strip()
        pk_v = norm_key(re.sub(r"^(state of|estado)\s+", "", norm_key(par_vclean)))
        if "capital" in pk_v:
          pk_v = "distrito capital"
        elif "vargas" in pk_v or "guaira" in pk_v:
          pk_v = "la guaira"
        ven_aliases = {
          "autonomo manapiare": "manapiare",
          "raul leoni": "bolivariano angostura",
          "zaraza": "pedro zaraza",
          "sir arthur mac gregor": "sir arthur mc gregor",
        }
        nk_ven = ven_aliases.get(nk, nk)
        if pk_v == "cojedes" and nk == "san carlos":
          nk_ven = "ezequiel zamora"
        sdict = self.ven_adm2_by_state.get((pk_v, nk_ven)) or self.ven_adm2_by_state.get((pk_v, nk)) or (self.ven_adm2_pop.get(nk_ven, {}) or self.ven_adm2_pop.get(nk, {}))
        p, sy, rel, unc = interpolate_series(sdict, yr, True)
        if p is not None:
          return p, rel, "INE Venezuela Censos y Proyecciones Municipales", sy, "nso_municipal_census", unc, par
      elif "CHL_MOD_ADM2" in uid or "CHL_IPUMS" in uid:
        nk_clean = re.sub(r"\s+province$", "", nk).strip()
        chl_aliases = {"andes": "los andes", "chilean antarctica": "antartica chilena"}
        nk_clean = chl_aliases.get(nk_clean, nk_clean)
        par = phint or self.adm2_parent.get(("CHL", nk_clean), "")
        p, sy, rel, unc = interpolate_series(self.chl_adm2_pop.get(nk_clean, self.chl_adm2_pop.get(nk, {})), yr, True)
        if p is not None:
          return p, rel, "INE Chile Censos Provinciales 1952–2024", sy, "nso_provincial_census", unc, par
      elif "BOL_MOD_ADM2" in uid:
        par = phint or self.adm2_parent.get(("BOL", nk), "")
        bol_aliases = {
          "aviles": "avilez",
          "general bilbao": "general bernardino bilbao",
          "sud yungas": "sur yungas",
          "sur cinti": "sud cinti",
        }
        nk_bol = bol_aliases.get(nk, nk)
        p, sy, rel, unc = interpolate_series(self.bol_adm2_pop.get(nk_bol, {}), yr, True)
        if p is not None:
          return p, rel, "INE Bolivia Censos Nacionales 2001/2012/2024", sy, "nso_provincial_census", unc, par
      elif "ARG_CONICET" in uid:
        m_p = re.match(r"^QUIPU::ARG_CONICET_\d+_(\d+)_", uid)
        pc_a = m_p.group(1) if m_p else ""
        prov_nm = ARG_PROV_NAMES.get(pc_a, "") or phint
        pk_a = norm_key(re.sub(r"^(province of|provincia de)\s+", "", norm_key(prov_nm)))
        if "ciudad autonoma" in pk_a or "capital federal" in pk_a:
          pk_a = "ciudad autonoma de buenos aires"
        nk_dep = re.sub(r"\s*\([^)]*\)\s*$", "", nm).strip()
        nk_dep = norm_key(re.sub(r"^department\s+[ivxlcdm]+\s*[-–]?\s*", "", nk_dep, flags=re.I))
        m_comm = re.match(r"^commune\s+(\d+)$", nk_dep)
        if m_comm:
          nk_dep = f"comuna {int(m_comm.group(1))}"
        arg_aliases = {
          ("buenos aires", "bartolome mitre"): "arrecifes",
          ("buenos aires", "coronel de marina l rosales"): "coronel de marina leonardo rosales",
          ("chubut", "paso de los indios"): "paso de indios",
          ("jujuy", "doctor manuel belgrano"): "dr manuel belgrano",
          ("la rioja", "coronel felipe varela"): "general felipe varela",
          ("la rioja", "general angel v penaloza"): "angel vicente penaloza",
          ("la rioja", "general juan f quiroga"): "general juan facundo quiroga",
          ("la rioja", "general ocampo"): "general ortiz de ocampo",
          ("misiones", "el dorado"): "eldorado",
          ("santiago del estero", "juan f ibarra"): "juan felipe ibarra",
          ("tucuman", "famalla"): "famailla",
          ("tucuman", "juan b alberdi"): "juan bautista alberdi",
        }
        cands_a = [nk_dep, nk, arg_aliases.get((pk_a, nk_dep), ""), arg_aliases.get((pk_a, nk), "")]
        cands_a = [c for c in cands_a if c]
        sdict = {}
        for c in reversed(cands_a):
          if (pk_a, c) in self.arg_adm2_by_prov:
            sdict.update(self.arg_adm2_by_prov[(pk_a, c)])
        p, sy, rel, unc = interpolate_series(sdict, yr, True)
        if p is not None:
          return p, rel, "INDEC Argentina Censos 2010/2022", sy, "nso_departmental_census", unc, prov_nm
        return None, "unenumerated", "conicet_indec_boundaries", yr, "unenumerated_boundaries_only", None, prov_nm
      elif "URY_MOD_ADM2" in uid:
        par = phint or self.adm2_parent.get(("URY", nk), "")
        ury_aliases = {
          "soca": "dr francisco soca",
          "villa del carmen": "ciudad del carmen",
          "villa constitucion": "constitucion",
          "enrique martinez": "gral enrique martinez",
        }
        nk_ury = ury_aliases.get(nk, nk)
        p, sy, rel, unc = interpolate_series(self.ury_adm2_pop.get(nk_ury, self.ury_adm2_pop.get(nk, {})), yr, True)
        if p is not None:
          return p, rel, "INE Uruguay Censo 2023", sy, "nso_municipal_census", unc, par

    # ADM1 post-independence & colonial 1600
    if lvl == 1:
      if uid.startswith("QUIPU::FLK_ADM1"):
        p, sy, rel, unc = interpolate_series(self.flk_series, yr, True)
        if p is not None:
          return round(0.5*p, 2), "scholarly_estimate", "Falkland Islands Censuses 1851–2021 (East/West split)", sy, "direct_census", unc, ""
      for pfx, iso in [
        ("QUIPU::COL_", "COL"), ("QUIPU::VEN_", "VEN"), ("QUIPU::ECU_", "ECU"),
        ("QUIPU::PER_", "PER"), ("QUIPU::BOL_", "BOL"), ("QUIPU::CHL", "CHL"),
        ("QUIPU::ARG", "ARG"), ("QUIPU::URY_", "URY"),
      ]:
        if uid.startswith(pfx):
          nk_nopar = norm_key(re.sub(r"\s*\([^)]*\)\s*$", "", nm))
          nk_clean = re.sub(
            r"^(department of|departamento de|province of|provincia de|intendancy of|commissariate of|national territory of|territorio nacional de|estado soberano de|estado de|region de los|region de la|region del|region de)\s+",
            "",
            nk_nopar,
          ).strip()
          nk_clean = re.sub(r"\s+region$", "", nk_clean).strip()
          if "cordoba" in nk_clean and iso == "ARG":
            nk_clean = "cordoba"
          elif iso == "ARG" and any(k in nk_clean for k in ("capital federal", "ciudad autonoma", "autonomous city of buenos aires")):
            nk_clean = "ciudad autonoma de buenos aires"
          elif iso == "PER" and "lima metropolitan" in nk_clean:
            nk_clean = "lima metropolitana"
          elif iso == "ECU" and "leon" in nk_clean:
            nk_clean = "cotopaxi"
          elif iso == "CHL" and ("ohiggins" in nk_clean or "o higgins" in nk_clean):
            nk_clean = "o higgins"
          elif iso == "CHL" and ("bio bio" in nk_clean or "biobio" in nk_clean):
            nk_clean = "biobio"
          elif iso == "CHL" and "araucania" in nk_clean:
            nk_clean = "araucania"
          elif iso == "CHL" and "magallanes" in nk_clean:
            nk_clean = "magallanes"
          elif iso == "CHL" and ("aisen" in nk_clean or "aysen" in nk_clean):
            nk_clean = "aysen"
          elif iso == "CHL" and "metropolitan" in nk_clean:
            nk_clean = "santiago metropolitana"
          elif iso == "CHL" and " and " in nk_clean:
            nk_clean = nk_clean.replace(" and ", " y ")
          elif iso == "URY" and nk_clean == "minas":
            nk_clean = "lavalleja"
          elif "bogota" in nk_clean or nk_clean in ("federal district", "capital district"):
            nk_clean = "distrito capital"
          elif "san andres" in nk_clean:
            nk_clean = "san andres y providencia"
          elif "federal dependencies" in nk_clean:
            nk_clean = "dependencias federales"
          sdict = self.adm1_series.get(iso, {}).get(nk_clean) or self.adm1_series.get(iso, {}).get(nk_nopar) or self.adm1_series.get(iso, {}).get(nk, {})
          p, sy, rel, unc = interpolate_series(sdict, yr, True)
          if p is not None:
            return p, rel, f"National Statistical Office / Statoids ({iso})", sy, "nso_departmental_census", unc, ""

    return None, "unenumerated", "hgis_boundary_only", yr, "unenumerated_boundaries_only", None, ""


def build_quipu_attestation():
  """Returns QUIPU chronological ADM1/ADM2/ADM3 attestation ledger (-10000..2026)."""
  return [
    {
      "year_start": -10000,
      "year_end": 399,
      "adm1": "unattested",
      "adm2": "unattested",
      "adm3": "unattested",
      "reason": "Pre-Tiwanaku/Wari Formative horizons across the Andes and Southern Cone lack attested sub-administrative territorial provinces.",
    },
    {
      "year_start": 400,
      "year_end": 1438,
      "adm1": "partially_attested",
      "adm2": "unattested",
      "adm3": "unattested",
      "reason": "Pre-Inca Andean polities (Tiwanaku 400–1000, Wari 500–1100, Chimor 1000–1438) attested at regional ADM1 scale; lower administrative divisions and Southern Cone/Orinoco chiefdoms lack cartographic boundary attestation.",
    },
    {
      "year_start": 1439,
      "year_end": 1533,
      "adm1": "attested",
      "adm2": "attested",
      "adm3": "unattested",
      "reason": "Tawantinsuyu (Inca Empire) four Suyus and Cusco core at ADM1 with 114 Huamanis at ADM2, alongside the Muisca Zipazgo and Zacazgo (1451–1538); Araucanía, Chaco, and Patagonia lie outside state territories.",
    },
    {
      "year_start": 1534,
      "year_end": 1541,
      "adm1": "partially_attested",
      "adm2": "unattested",
      "adm3": "unattested",
      "reason": "Spanish Conquest transition prior to the 1542 establishment of the Viceroyalty of Peru and Real Audiencias.",
    },
    {
      "year_start": 1542,
      "year_end": 1700,
      "adm1": "attested",
      "adm2": "partially_attested",
      "adm3": "unattested",
      "reason": "Six Real Audiencias and colonial governorates (Lima, Charcas, Quito, Santa Fe de Bogotá, Chile, Venezuela) at ADM1, with OHM-attested corregimientos and governorates in Peru, Charcas, Chile, and Venezuela at ADM2.",
    },
    {
      "year_start": 1701,
      "year_end": 1825,
      "adm1": "attested",
      "adm2": "attested",
      "adm3": "unattested",
      "reason": "HGIS de las Indias Provincias and Bourbon Intendencias at ADM1 and Corregimientos/Jurisdicciones/Partidos at ADM2 across Peru, Charcas, New Granada, Quito, Venezuela, Chile, and Río de la Plata, paired with Demografía Territorios visitas/padrones.",
    },
    {
      "year_start": 1826,
      "year_end": 1868,
      "adm1": "attested",
      "adm2": "unattested",
      "adm3": "unattested",
      "reason": "Post-independence republican provinces and departments (1821 Argentina, 1824 Gran Colombia, OHM Andean republics) attested at ADM1; systematic republic-wide ADM2 boundary surveys begin with the 1869 Argentine census.",
    },
    {
      "year_start": 1869,
      "year_end": 1959,
      "adm1": "attested",
      "adm2": "attested_partial",
      "adm3": "unattested",
      "reason": "Full ADM1 departmental/provincial coverage across all QUIPU republics; CONICET–INDEC Argentina Departamentos/Partidos continuous at ADM2 (boundaries attested 1869–1984; INDEC departmental census counts 1985–2026) while Andean republics lack pre-1960 digital ADM2 polygons.",
    },
    {
      "year_start": 1960,
      "year_end": 1973,
      "adm1": "attested",
      "adm2": "attested",
      "adm3": "partially_attested",
      "reason": "Full ADM1 and ADM2 coverage (Bolivia 1960+, Chile IPUMS 1960/1970, Peru 1961+, Venezuela 1961+, Ecuador 1962+, Colombia 1964+, Argentina CONICET); Peru Distritos attested at ADM3 from 1961.",
    },
    {
      "year_start": 1974,
      "year_end": 2009,
      "adm1": "attested",
      "adm2": "attested",
      "adm3": "attested_partial",
      "reason": "Complete ADM1/ADM2 hierarchy across continental republics plus ADM3 Distritos (Peru), Comunas (Chile 1974+), Parroquias (Venezuela 1989+, Ecuador 1990+), and Andean Municipios (Bolivia Law 1551 1994+).",
    },
    {
      "year_start": 2010,
      "year_end": 2026,
      "adm1": "attested",
      "adm2": "attested",
      "adm3": "attested_partial",
      "reason": "Full ADM1/ADM2 coverage incl. Uruguay 124 Municipios at ADM2 (two-tier constitutional system) plus ADM3 across Peru, Ecuador, Venezuela, Chile, Andean Bolivia, and Argentina (6,559 INDEC Fracciones Censales 2018+); Colombia omits 32,130 sub-pixel Veredas below 5-arcmin resolution without Vereda-level DANE census totals.",
    },
  ]


def load_shard_geoms():
  """Loads all entity timelines from `shards/QUIPU.jsonl` with pre-parsed Shapely geometries cached once."""
  print("Loading QUIPU.jsonl shard...", flush=True)
  ents = []
  with open(SHARD_PATH, encoding="utf-8") as fh:
    for line in fh:
      s = line.strip()
      if not s:
        continue
      rec = json.loads(s)
      parsed_tl = []
      last_g = None
      for ev in rec.get("timeline", []):
        g_raw = ev.get("geom")
        if g_raw is None:
          parsed_tl.append((int(ev["ts"]), None))
          last_g = None
          continue
        if g_raw == "SAME":
          g_obj = last_g
        else:
          g_obj = shape(g_raw)
          last_g = g_obj
        parsed_tl.append((
          int(ev["ts"]),
          {
            "geom": g_obj,
            "name": ev.get("name"),
            "endonym": ev.get("endonym"),
            "adm_level": int(ev.get("adm_level", rec.get("adm_level", 1))),
            "source": ev.get("source"),
          },
        ))
      ents.append({
        "uid": rec["entity_uid"],
        "adm_level": int(rec.get("adm_level", 1)),
        "is_island": bool(rec.get("is_island", False)),
        "timeline": parsed_tl,
      })
  print(f"Loaded {len(ents)} entities from QUIPU.jsonl.", flush=True)
  return ents


def fast_rasterise_adm3(arg0_features, arg1_land_mask):
  """Fast vectorised bounding-box rasterisation for 10,950+ ADM3 polygons onto 4320x2160 grid."""
  id_grid = np.zeros((V.GRID_H, V.GRID_W), dtype=np.int32)
  lon_centers = -180.0 + (np.arange(V.GRID_W) + 0.5) * (360.0 / V.GRID_W)
  lat_centers = 90.0 - (np.arange(V.GRID_H) + 0.5) * (180.0 / V.GRID_H)

  # Paint largest area polygons first so smaller urban districts/fractions claim their centers cleanly
  feats = sorted(arg0_features, key=lambda ft: -float(ft["geometry"].area))
  units = []
  sources = set()
  for idx, ft in enumerate(feats, start=1):
    g = ft["geometry"]
    u = dict(ft)
    u["id"] = idx
    u["code"] = ft["entity_uid"]
    u["source_year"] = int(ft.get("enumeration_year") or ft.get("source_year") or 2020)
    u["border_source"] = "primary_hgis"
    sources.add(str(u.get("source") or "attested_hgis"))
    units.append(u)

    minx, miny, maxx, maxy = g.bounds
    c0 = max(0, int(math.floor((minx + 180.0) * V.GRID_W / 360.0)) - 1)
    c1 = min(V.GRID_W, int(math.ceil((maxx + 180.0) * V.GRID_W / 360.0)) + 1)
    r0 = max(0, int(math.floor((90.0 - maxy) * V.GRID_H / 180.0)) - 1)
    r1 = min(V.GRID_H, int(math.ceil((90.0 - miny) * V.GRID_H / 180.0)) + 1)
    if c1 <= c0 or r1 <= r0:
      continue
    gx, gy = np.meshgrid(lon_centers[c0:c1], lat_centers[r0:r1])
    hit = contains_xy(g, gx, gy)
    if arg1_land_mask is not None:
      hit &= arg1_land_mask[r0:r1, c0:c1]
    if np.any(hit):
      id_grid[r0:r1, c0:c1][hit] = idx
    else:
      rp = g.representative_point()
      cy_i = min(V.GRID_H - 1, max(0, int((90.0 - rp.y) * V.GRID_H / 180.0)))
      cx_i = min(V.GRID_W - 1, max(0, int((rp.x + 180.0) * V.GRID_W / 360.0)))
      if arg1_land_mask is None or arg1_land_mask[cy_i, cx_i]:
        id_grid[cy_i, cx_i] = idx

  return id_grid, units, sorted(sources)


def enrich_existing_root_metas(arg0_registry, arg1_ents):
  """Upgrades root `rasters/subadmin_meta_<yr>.json` files with Protocol 9.0 provenance fields."""
  name_to_uid_lvl = {}
  for e in arg1_ents:
    for _, ev in e["timeline"]:
      if ev and ev.get("name"):
        name_to_uid_lvl[(norm_key(ev["name"]), int(ev["adm_level"]))] = e["uid"]

  cnt = 0
  for fn in sorted(os.listdir(RASTERS_DIR)):
    m = re.match(r"^subadmin_meta_(-?\d+)\.json$", fn)
    if not m:
      continue
    yr = int(m.group(1))
    mp = os.path.join(RASTERS_DIR, fn)
    meta = json.load(open(mp, encoding="utf-8"))
    for u in meta.get("units", []):
      if u.get("adm_level") is None:
        code_s = str(u.get("code") or "")
        nm = str(u.get("name") or "")
        nk = norm_key(nm)
        # Assign exact ADM tier by known code/year structure
        lvl = 1
        if yr >= 1710 and yr <= 1810 and ("jurisdic" in code_s or "partido" in str(u.get("source", "")).lower()):
          lvl = 2
        elif yr >= 1960 and any(k in code_s for k in ("_adm2", "conicet", "ipums")):
          lvl = 2
        u["adm_level"] = lvl
        if not u.get("entity_uid"):
          u["entity_uid"] = name_to_uid_lvl.get((nk, lvl), code_s or f"QUIPU::{nk}")
      pop = u.get("population")
      if pop is None:
        p, rel, src, sy, mth, unc, par = arg0_registry.lookup(u.get("entity_uid", ""), u.get("name", ""), u["adm_level"], yr)
        if p is not None:
          u["population"] = round(float(p), 2)
          u["population_reliability"] = rel
          u["enumeration_source"] = src
          u["enumeration_year"] = int(sy)
          u["enumeration_method"] = mth
          u["uncertainty_pct"] = unc
          if par and not u.get("parent_unit_name"):
            u["parent_unit_name"] = par
          continue
      if not u.get("population_reliability"):
        u["population_reliability"] = "census_direct" if (pop is not None and yr >= 1869) else ("scholarly_estimate" if pop is not None else "unenumerated")
      if not u.get("enumeration_source"):
        u["enumeration_source"] = str(u.get("source") or "attested_hgis")
      if not u.get("enumeration_year"):
        u["enumeration_year"] = int(u.get("source_year") or yr)
      if not u.get("enumeration_method"):
        u["enumeration_method"] = "direct_primary_tabulation" if pop is not None else "unenumerated_boundaries_only"
      if u.get("uncertainty_pct") is None:
        u["uncertainty_pct"] = 5.0 if u["population_reliability"] == "census_direct" else (15.0 if pop is not None else None)
    with open(mp, "w", encoding="utf-8") as fh:
      json.dump(meta, fh, indent=2, ensure_ascii=False)
    cnt += 1
  print(f"Enriched {cnt} root subadmin_meta_*.json files.", flush=True)


def main():
  reg = QuipuCensusRegistry()
  ents = load_shard_geoms()
  land_mask = V.load_domain_land_mask(SVEA_ROOT, QUIPU_MASK_REL)

  hyde_yrs = [y for y in V.get_canonical_hyde_years() if y >= 1000]
  adm1_years = sorted(set(hyde_yrs) | set(QA_RENDER_YEARS))
  adm2_years = sorted({y for y in adm1_years if y == 1500 or (1710 <= y <= 1810) or y >= 1870})
  adm3_years = sorted({y for y in adm1_years if y >= 1961})

  enum_records = []
  enum_years = sorted(set(adm1_years))
  parent_trees_by_yr = {}
  parent_sig_cache = {}
  parent_res_cache = {}

  # 1. Build rasters/adm1, rasters/adm2, rasters/adm3 with cross-year geometry caching
  for lvl, target_yrs in [(1, adm1_years), (2, adm2_years), (3, adm3_years)]:
    print(f"Building rasters/adm{lvl} across {len(target_yrs)} years...", flush=True)
    lvl_ents = [e for e in ents if e["adm_level"] == lvl]
    cache = {}
    out_dir = os.path.join(RASTERS_DIR, f"adm{lvl}")
    os.makedirs(out_dir, exist_ok=True)
    for yr in target_yrs:
      ts = uf_time.date_to_ts(yr, 7, 1)
      feats = []
      sig_parts = []
      yr_ptree = parent_trees_by_yr.get((lvl - 1, yr))
      cur_p_geoms = []
      cur_p_names = []
      for e in lvl_ents:
        cur = None
        for ets, ev in e["timeline"]:
          if ets > ts:
            break
          cur = ev
        if cur is None or cur["geom"] is None:
          continue
        par_hint = ""
        if yr_ptree is not None:
          p_sig, g_list, n_list, p_tree = yr_ptree
          ck = (p_sig, e["uid"])
          if ck in parent_res_cache:
            par_hint = parent_res_cache[ck]
          else:
            rp = cur["geom"].representative_point()
            hits = p_tree.query(rp)
            for hi in hits:
              if g_list[hi].contains(rp):
                par_hint = n_list[hi]
                break
            if not par_hint and len(hits) > 0:
              par_hint = n_list[hits[0]]
            parent_res_cache[ck] = par_hint
        pop, rel, esrc, eyr, emth, unc, par = reg.lookup(e["uid"], cur["name"], lvl, yr, par_hint)
        if lvl in (1, 2):
          cur_p_geoms.append(cur["geom"])
          cur_p_names.append(cur["name"])
        feats.append({
          "code": e["uid"],
          "entity_uid": e["uid"],
          "name": cur["name"],
          "geometry": cur["geom"],
          "adm_level": lvl,
          "parent_unit_name": par,
          "population": pop,
          "population_reliability": rel,
          "enumeration_source": esrc,
          "enumeration_year": eyr,
          "enumeration_method": emth,
          "uncertainty_pct": unc,
          "source": str(cur.get("source") or "attested_hgis"),
          "source_year": eyr or yr,
          "is_island": e["is_island"],
        })
        if pop is not None and yr in enum_years:
          enum_records.append({
            "year": yr,
            "adm_level": lvl,
            "entity_uid": e["uid"],
            "name": cur["name"],
            "parent_unit_name": par,
            "population": round(float(pop), 2),
            "population_reliability": rel,
            "enumeration_source": esrc,
            "enumeration_year": int(eyr or yr),
            "enumeration_method": emth,
            "uncertainty_pct": unc,
          })
        sig_parts.append((e["uid"], round(float(cur["geom"].area), 4)))

      if lvl in (1, 2) and cur_p_geoms:
        p_sig = (lvl, tuple((g.area, n) for g, n in zip(cur_p_geoms, cur_p_names)))
        if p_sig not in parent_sig_cache:
          from shapely import STRtree
          parent_sig_cache[p_sig] = (p_sig, cur_p_geoms, cur_p_names, STRtree(cur_p_geoms))
        parent_trees_by_yr[(lvl, yr)] = parent_sig_cache[p_sig]

      if not feats:
        continue
      sig = tuple(sig_parts)
      png_path = os.path.join(out_dir, f"subadmin_adm{lvl}_id_{yr}.png")
      meta_path = os.path.join(out_dir, f"subadmin_adm{lvl}_meta_{yr}.json")
      if sig in cache:
        id_grid, ordered_units, srcs = cache[sig]
        # Attach this year's populations onto cached unit geometry IDs
        by_uid = {f["entity_uid"]: f for f in feats}
        upd_units = []
        for u in ordered_units:
          fu = by_uid.get(u["entity_uid"])
          uc = dict(u)
          if fu:
            for k in ("population", "population_reliability", "enumeration_source", "enumeration_year", "enumeration_method", "uncertainty_pct", "parent_unit_name"):
              uc[k] = fu.get(k)
          upd_units.append(uc)
        vrb.write_enriched_subadmin_meta(id_grid, upd_units, png_path, meta_path, "QUIPU", yr, srcs, arg8_extra={"adm_level": lvl})
      else:
        if lvl == 3:
          id_grid, ordered_units, srcs = fast_rasterise_adm3(feats, land_mask)
          vrb.write_enriched_subadmin_meta(id_grid, ordered_units, png_path, meta_path, "QUIPU", yr, srcs, arg8_extra={"adm_level": lvl})
          cache[sig] = (id_grid, ordered_units, srcs)
        else:
          meta_res = vrb.build_level_raster_from_features("QUIPU", yr, lvl, feats, land_mask)
          if meta_res is not None:
            from PIL import Image
            arr = np.asarray(Image.open(png_path).convert("RGB"), dtype=np.int32)
            id_grid = (arr[:, :, 0] << 16) | (arr[:, :, 1] << 8) | arr[:, :, 2]
            by_uid = {u["entity_uid"]: u["id"] for u in meta_res.get("units", []) if u.get("entity_uid")}
            cached_units = []
            for ft in feats:
              if ft["entity_uid"] in by_uid:
                uc = dict(ft)
                uc["id"] = int(by_uid[ft["entity_uid"]])
                uc["code"] = ft["entity_uid"]
                cached_units.append(uc)
            cache[sig] = (id_grid, cached_units, meta_res.get("sources", []))

  # 2. Enrich existing root subadmin_meta_*.json files & write attestation + enumerations ledger
  enrich_existing_root_metas(reg, ents)
  att_rows = build_quipu_attestation()
  att_p, enum_p = vrb.write_adm_attestation_and_enumerations("QUIPU", att_rows, enum_records)
  print(f"Wrote {att_p} and {enum_p} ({len(enum_records)} enumeration records).", flush=True)


if __name__ == "__main__":
  main()
