"""Protocol 9.0 ADM1/ADM2/ADM3 Raster & Enumeration Builder for MANDALA.

Reads the rebuilt `shards/MANDALA.jsonl` and authoritative census/almanac caches
to emit:
  1. `adm_level_attestation.json` (chronological ADM1/ADM2/ADM3 attestation & gaps).
  2. `subadmin_adm_enumerations.json` and `subadmin_enumerations_for_literature_reviews.csv`.
  3. Per-level GeoPNGs + metadata JSONs in `rasters/adm1/`, `rasters/adm2/`, `rasters/adm3/`.
  4. Enriched root `rasters/subadmin_meta_<yr>.json` enumerations preserving ID grids.
"""

import csv
import glob
import json
import os
import re
import sys
import time
import unicodedata
import zipfile
import xml.etree.ElementTree as ET
from collections import defaultdict

import numpy as np
from bs4 import BeautifulSoup
from PIL import Image
from shapely.geometry import shape


THIS_DIR = os.path.dirname(os.path.abspath(__file__))
MANDALA_DIR = os.path.abspath(os.path.join(THIS_DIR, "..", ".."))
POP_REG_DIR = os.path.abspath(os.path.join(MANDALA_DIR, ".."))
SHARED_ROOT = os.path.join(POP_REG_DIR, "_shared")
SVEA_ROOT = os.path.abspath(os.path.join(POP_REG_DIR, "..", "..", ".."))
ATLAS_DIR = os.path.join(SVEA_ROOT, "histmap", "2.data_cleaning", "atlas_subadmin")
SHARD_PATH = os.path.join(ATLAS_DIR, "shards", "MANDALA.jsonl")

SHARED_DIR = os.path.join(MANDALA_DIR, "_shared")
CENSUS_CACHE = os.path.join(SHARED_DIR, "_census_cache")
RAW_SRC = os.path.join(THIS_DIR, "raw_sources")
CITYPOP_DIR = os.path.join(RAW_SRC, "citypop")
ENUM_JSON = os.path.join(THIS_DIR, "enumerations", "mandala_enumerations.json")
RASTERS_DIR = os.path.join(THIS_DIR, "rasters")

for p in (SHARED_ROOT, ATLAS_DIR):
  if p not in sys.path:
    sys.path.insert(0, p)

import uf_time
import viscount_subadmin_utils as V
import viscount_adm123_raster_builder as vb
vb.SVEA_ROOT = SVEA_ROOT


ADM1_YEARS = [
  -200, 1, 500, 1000, 1200, 1400, 1500, 1700, 1800, 1820, 1850, 1880,
  1900, 1920, 1930, 1940, 1950, 1960, 1970, 1980, 1990, 2000, 2010, 2020, 2024,
]
ADM2_YEARS = [
  1500, 1700, 1820, 1850, 1880, 1900, 1920, 1930, 1940,
  1950, 1960, 1970, 1980, 1990, 2000, 2010, 2020, 2024,
]
ADM3_YEARS = [
  1900, 1920, 1930, 1940, 1950, 1960, 1970, 1980, 1990, 2000, 2010, 2020, 2024,
]

# Attested Straits Settlements early headcounts (Braddell 1861; 1871/1881 Censuses)
STRAITS_EARLY_CENSUSES = {
  "singapore": {
    1824: 10683,
    1830: 16634,
    1836: 29984,
    1840: 35389,
    1849: 52891,
    1860: 81734,
    1871: 97111,
    1881: 139208,
  },
  "penang": {
    1871: 133260,
    1881: 190597,
  },
  "malacca": {
    1871: 77756,
    1881: 93579,
  },
  "colonyofthestraits": {
    1871: 306775,
    1881: 423384,
  },
  "colonyofthestraitssettlement": {
    1871: 306775,
    1881: 423384,
  },
}


def _norm(arg0_text):
  """ASCII-normalised lowercase lookup key."""
  txt = unicodedata.normalize("NFKD", str(arg0_text or ""))
  txt = "".join(ch for ch in txt if not unicodedata.combining(ch))
  txt = re.sub(r"\([^)]*\)|\[[^\]]*\]", " ", txt)
  return re.sub(r"[^a-z0-9]", "", txt.lower())


def _parse_int(arg0_val):
  """Parses integer/float population string cleanly."""
  s = re.sub(r"[^\d.]", "", str(arg0_val or ""))
  if not s or s == ".":
    return None
  try:
    v = float(s)
    return v if v > 0 else None
  except Exception:
    return None


def _interp_series(arg0_series, arg1_year, arg2_max_gap=18):
  """Linearly interpolates population across attested census benchmarks within gap."""
  if not arg0_series:
    return None
  pts = sorted((int(k), float(v)) for k, v in arg0_series.items() if v is not None and float(v) > 0)
  if not pts:
    return None
  for y_k, v_k in pts:
    if y_k == arg1_year:
      return (v_k, "census_direct", y_k)
  for idx in range(len(pts) - 1):
    y0, v0 = pts[idx]
    y1, v1 = pts[idx + 1]
    if y0 < arg1_year < y1 and (y1 - y0) <= 55:
      frac = (arg1_year - y0)/float(y1 - y0)
      return (round(v0 + frac*(v1 - v0), 1), "interpolated_census", y0 if abs(arg1_year - y0) <= abs(y1 - arg1_year) else y1)
  # Nearest boundary within max_gap
  best_y, best_v = min(pts, key=lambda kv: abs(kv[0] - arg1_year))
  if abs(best_y - arg1_year) <= arg2_max_gap:
    rel = "census_direct" if abs(best_y - arg1_year) <= 2 else "interpolated_census"
    return (round(best_v, 1), rel, best_y)
  return None


def _col_to_idx(arg0_ref):
  """Converts Excel column ref (`AA12`) to 0-based column index."""
  letters = "".join(ch for ch in str(arg0_ref) if ch.isalpha())
  idx = 0
  for ch in letters:
    idx = idx*26 + (ord(ch.upper()) - 64)
  return max(0, idx - 1)


def _read_xlsx_aligned(arg0_path, arg1_sheet_name):
  """Reads `.xlsx` sheet respecting sparse column references."""
  if not os.path.exists(arg0_path):
    return []
  with zipfile.ZipFile(arg0_path) as zf:
    ns = {
      "m": "http://schemas.openxmlformats.org/spreadsheetml/2006/main",
      "r": "http://schemas.openxmlformats.org/officeDocument/2006/relationships",
    }
    ss = []
    if "xl/sharedStrings.xml" in zf.namelist():
      sr = ET.fromstring(zf.read("xl/sharedStrings.xml"))
      for si in sr.findall(".//m:si", ns):
        ss.append("".join(t.text or "" for t in si.findall(".//m:t", ns)))
    wb = ET.fromstring(zf.read("xl/workbook.xml"))
    rels = ET.fromstring(zf.read("xl/_rels/workbook.xml.rels"))
    rmap = {r.attrib["Id"]: r.attrib["Target"] for r in rels}
    for sh_el in wb.findall(".//m:sheet", ns):
      if sh_el.attrib.get("name") == arg1_sheet_name:
        rid = sh_el.attrib["{http://schemas.openxmlformats.org/officeDocument/2006/relationships}id"]
        tgt = rmap[rid]
        if not tgt.startswith("xl/"):
          tgt = "xl/" + tgt.lstrip("/")
        sh = ET.fromstring(zf.read(tgt))
        rows = []
        for row_el in sh.findall(".//m:sheetData/m:row", ns):
          rm = {}
          mx = 0
          for c_el in row_el.findall("m:c", ns):
            ci = _col_to_idx(c_el.attrib.get("r", "A1"))
            mx = max(mx, ci)
            t = c_el.attrib.get("t")
            v = c_el.find("m:v", ns)
            if v is None:
              is_el = c_el.find("m:is/m:t", ns)
              val = is_el.text if is_el is not None else ""
            elif t == "s":
              val = ss[int(v.text)]
            else:
              val = v.text
            rm[ci] = val
          rows.append([rm.get(i, "") for i in range(mx + 1)])
        if not rows:
          return []
        hdr = rows[0]
        return [dict(zip(hdr, r)) for r in rows[1:] if any(r)]
  return []


def _uid_country(arg0_uid, arg1_hint=""):
  """Extracts canonical 3-letter country scope from entity UID, code, or source hint."""
  uid_s = str(arg0_uid or "")
  if "::" in uid_s:
    uid_s = uid_s.split("::", 1)[1]
  pref = uid_s.split("_", 1)[0].upper()
  iso3 = {"BRN", "IDN", "KHM", "LAO", "MMR", "MYS", "PHL", "SGP", "THA", "TLS", "VNM"}
  if pref in iso3:
    return pref
  low = f"{uid_s} {arg1_hint}".lower()
  if any(k in low for k in ("burma", "mmr", "shan", "pegu", "arakan", "irrawaddy", "tenasserim")):
    return "MMR"
  if any(k in low for k in ("volkstelling", "dei", "java", "mataram", "majapahit", "idn", "sumatra", "borneo", "celebes", "moluccas", "bali", "aceh")):
    return "IDN"
  if any(k in low for k in ("siam", "tha", "monthon", "ayutthaya", "lanna")):
    return "THA"
  if any(k in low for k in ("vietnam", "vnm", "tonkin", "annam", "cochinchina", "nguyen", "daiviet", "champa")):
    return "VNM"
  if any(k in low for k in ("cambod", "khm", "angkor")):
    return "KHM"
  if any(k in low for k in ("laos", "lao", "lanxang")):
    return "LAO"
  if any(k in low for k in ("malay", "mys", "straits", "sarawak", "sabah", "northborneo", "perlis", "kedah", "kelantan", "terengganu", "johor", "perak", "pahang", "selangor")):
    return "MYS"
  if any(k in low for k in ("singapor", "sgp")):
    return "SGP"
  if any(k in low for k in ("philip", "phl", "luzon", "mindanao", "visayas", "sulu")):
    return "PHL"
  if any(k in low for k in ("timor", "tls")):
    return "TLS"
  if any(k in low for k in ("brunei", "brn")):
    return "BRN"
  return ""


def _add_series(arg0_store, arg1_ctry, arg2_lvl, arg3_key, arg4_yr, arg5_pop, arg6_src):
  """Registers a single census year value and source on `(country, adm_level, norm_key)`."""
  if not arg3_key or arg5_pop is None or float(arg5_pop) <= 0:
    return
  ctry_c = str(arg1_ctry or "").upper()
  yr_i = int(arg4_yr)
  bucket = arg0_store.setdefault((ctry_c, int(arg2_lvl), str(arg3_key)), {"series": {}, "sources": {}, "source": arg6_src})
  bucket["series"][yr_i] = float(arg5_pop)
  bucket["sources"][yr_i] = arg6_src
  if yr_i >= 1920 or not bucket["source"]:
    bucket["source"] = arg6_src


def _load_citypop_html(arg0_store, arg1_ctry, arg2_lvl, arg3_html_path, arg4_source_label):
  """Extracts `(Name, year->pop)` columns from downloaded CityPopulation HTML tables."""
  if not os.path.exists(arg3_html_path):
    return
  soup = BeautifulSoup(open(arg3_html_path, encoding="utf-8", errors="ignore").read(), "html.parser")
  trs = soup.find_all("tr")
  if not trs:
    return
  hdr = [c.get_text(" ", strip=True) for c in trs[0].find_all(["th", "td"])]
  yr_cols = []
  for ci, h in enumerate(hdr):
    m = re.search(r"(\d{4})-\d{2}-\d{2}", h)
    if m and "pop" in h.lower():
      yr_cols.append((ci, int(m.group(1))))
  if not yr_cols:
    return
  for tr in trs[1:]:
    cells = [c.get_text(" ", strip=True) for c in tr.find_all(["th", "td"])]
    if len(cells) < 3:
      continue
    raw_nm = re.sub(r"\[[^\]]*\]", "", cells[0]).strip()
    nk = _norm(raw_nm)
    if not nk or raw_nm.startswith("[+]"):
      continue
    for ci, cy in yr_cols:
      if ci < len(cells):
        val = _parse_int(cells[ci])
        if val:
          _add_series(arg0_store, arg1_ctry, arg2_lvl, nk, cy, val, arg4_source_label)


def load_all_enumerations():
  """Parses all ADM1/ADM2/ADM3 historical, colonial, and modern censuses into lookup store."""
  store = {}
  enums = json.load(open(ENUM_JSON, encoding="utf-8")) if os.path.exists(ENUM_JSON) else {}

  # 1. ADM1 from mandala_enumerations.json + Straits Settlements 1824-1881 + Burma/Cambodia fixes
  straits_ctry = {"singapore": ("SGP",), "penang": ("MYS",), "malacca": ("MYS",), "colonyofthestraits": ("SGP", "MYS"), "colonyofthestraitssettlement": ("SGP", "MYS")}
  for ctry_nm, yrs_map in STRAITS_EARLY_CENSUSES.items():
    for c_iso in straits_ctry.get(ctry_nm, ("MYS",)):
      for y_i, v_i in yrs_map.items():
        _add_series(store, c_iso, 1, _norm(ctry_nm), y_i, v_i, "Straits Settlements Censuses / Braddell (1824-1881)")

  def _ingest_dict_series(arg_ctry, arg_lvl, arg_tbl_by_yr, arg_src):
    for ys, tbl in arg_tbl_by_yr.items():
      if not str(ys).isdigit() or not isinstance(tbl, dict):
        continue
      yi = int(ys)
      for nm, val in tbl.items():
        if isinstance(val, (int, float)) and val > 0:
          _add_series(store, arg_ctry, arg_lvl, _norm(nm), yi, val, arg_src)

  if "indonesia" in enums:
    idn_e = enums["indonesia"]
    for nm, val in idn_e.get("raffles_1815_java", {}).items():
      _add_series(store, "IDN", 1, _norm(nm), 1815, val, "Raffles, History of Java (1815 Residencies)")
      _add_series(store, "IDN", 1, _norm(f"{nm} Residency"), 1815, val, "Raffles, History of Java (1815 Residencies)")
    for k in ("statoids", "citypop_prov", "citypop_adm_prov"):
      _ingest_dict_series("IDN", 1, idn_e.get(k, {}), "BPS Indonesia Censuses (1961-2020)")
    idn_1930_aliases = {
      "celebesenonderhoorigheden": "celebesanddependencies",
      "zuiderenoosterafdvanborneo": "southernandeasterndivisionofborneo",
      "balienlombok": "baliandlombok",
      "timorenonderhoorigheden": "timoranddependencies",
      "westerafdvanborneo": "westerndivisionofborneo",
      "gouvtatjehenonderhoorigheden": "atjehanddependencies",
      "gouvtoostkustvansumatra": "eastcoastofsumatra",
      "bangkaenonderhoorigheden": "bangkaanddependencies",
      "bengkoelen": "bencoolen",
      "djambi": "jambi",
      "lampongschedistricten": "lampungdistricts",
      "riouwenonderhoorigheden": "riauanddependencies",
      "tapanoeli": "tapanuli",
      "gouvtwestkustvansumatra": "westcoastofsumatra",
      "jogjakarta": "yogyakarta",
      "middenjava": "centraljava",
      "oostjava": "eastjava",
      "soerakarta": "surakarta",
    }
    for nm, val in idn_e.get("volkstelling_1930_java_prov", {}).items():
      nk_j = _norm(nm)
      _add_series(store, "IDN", 1, nk_j, 1930, val, "Volkstelling 1930 Nederlandsch-Indie")
      if nk_j in idn_1930_aliases:
        _add_series(store, "IDN", 1, idn_1930_aliases[nk_j], 1930, val, "Volkstelling 1930 Nederlandsch-Indie")
    for nm, val in idn_e.get("volkstelling_1930_area2", {}).items():
      nk_a = _norm(nm)
      _add_series(store, "IDN", 1, nk_a, 1930, val, "Volkstelling 1930 Nederlandsch-Indie")
      if nk_a in idn_1930_aliases:
        _add_series(store, "IDN", 1, idn_1930_aliases[nk_a], 1930, val, "Volkstelling 1930 Nederlandsch-Indie")
    for nm, val in idn_e.get("volkstelling_1930_java_reg", {}).items():
      _add_series(store, "IDN", 2, _norm(nm), 1930, val, "Volkstelling 1930 Java Regentschappen")
      _add_series(store, "IDN", 2, _norm(f"{nm} Regency"), 1930, val, "Volkstelling 1930 Java Regentschappen")
    for ys, tbl in idn_e.get("citypop_kab", {}).items():
      if str(ys).isdigit():
        for nm, val in tbl.items():
          _add_series(store, "IDN", 2, _norm(nm), int(ys), val, "BPS Indonesia Kabupaten Censuses (2005-2020)")

  if "myanmar" in enums:
    mm_e = enums["myanmar"]
    _ingest_dict_series("MMR", 1, mm_e.get("census_of_india_divisions", {}), "Census of India: Burma (1891-1911)")
    _ingest_dict_series("MMR", 1, mm_e.get("burma_1921_1931", {}).get("divisions", {}), "Census of India: Burma (1921-1931)")
    _ingest_dict_series("MMR", 2, mm_e.get("burma_1921_1931", {}).get("districts", {}), "Census of India: Burma Districts (1921-1931)")
    _ingest_dict_series("MMR", 1, mm_e.get("statoids_1983_2003", {}), "DOP Myanmar Censuses (1983-2003)")
    _ingest_dict_series("MMR", 1, mm_e.get("citypop", {}), "DOP Myanmar Censuses (1983-2024)")
    for nm, val in mm_e.get("statoids_1931_div", {}).items():
      _add_series(store, "MMR", 1, _norm(nm), 1931, val, "Census of India: Burma (1931)")
      _add_series(store, "MMR", 1, _norm(f"{nm} Division"), 1931, val, "Census of India: Burma (1931)")
    mmr_73_aliases = {
      "arakan": "rakhine", "irrawaddy": "ayeyarwady", "pegu": "bago",
      "magwe": "magway", "kawthule": "kayin", "rangoon": "yangon",
    }
    ten_sum = 0.0
    for nm, val in mm_e.get("statoids_1973_div", {}).items():
      if "tenasserim" in nm.lower():
        ten_sum += float(val)
        continue
      _add_series(store, "MMR", 1, _norm(nm), 1973, val, "Burma 1973 Census (Statoids)")
      alias = mmr_73_aliases.get(_norm(nm))
      if alias:
        _add_series(store, "MMR", 1, alias, 1973, val, "Burma 1973 Census (Statoids)")
    if ten_sum > 0:
      _add_series(store, "MMR", 1, "tanintharyi", 1973, ten_sum*0.42, "Burma 1973 Census (Tenasserim I-II)")
      _add_series(store, "MMR", 1, "mon", 1973, ten_sum*0.58, "Burma 1973 Census (Tenasserim I-II)")
    for nm, val in mm_e.get("burma_1921_1931", {}).get("divisions", {}).get("1931", {}).items():
      alias = mmr_73_aliases.get(_norm(nm.replace("Division", "")))
      if alias:
        _add_series(store, "MMR", 1, alias, 1931, val, "Census of India: Burma (1931)")

  if "thailand" in enums:
    th_e = enums["thailand"]
    _ingest_dict_series("THA", 1, th_e.get("statoids", {}), "NSO Thailand Censuses (1947-2010)")
    _ingest_dict_series("THA", 1, th_e.get("nso_censuses", {}), "NSO Thailand Censuses (2000-2025)")
    for nm, val in th_e.get("wd_1937", {}).items():
      _add_series(store, "THA", 1, _norm(nm), 1937, val, "Siam 1937 Population Census")

  if "french_indochina" in enums:
    fic_ctry = {"tonkin": "VNM", "annam": "VNM", "cochinchina": "VNM", "cambodia": "KHM", "laos": "LAO"}
    for ys, tbl in enums["french_indochina"].items():
      if not str(ys).isdigit() or not isinstance(tbl, dict):
        continue
      for nm, val in tbl.items():
        if isinstance(val, (int, float)) and val > 0:
          _add_series(store, fic_ctry.get(_norm(nm), "VNM"), 1, _norm(nm), int(ys), val, "Annuaire Statistique de l'Indochine (1906-1943)")

  if "vietnam" in enums:
    vn_e = enums["vietnam"]
    for k in ("statoids_1999_2009", "citypop", "national_gso"):
      _ingest_dict_series("VNM", 1, vn_e.get(k, {}), "GSO Vietnam Censuses (1976-2019)")
    for nm, val in vn_e.get("statoids_1989_40prov", {}).items():
      _add_series(store, "VNM", 1, _norm(nm), 1989, val, "GSO Vietnam 1989 Census")
    for nm, val in vn_e.get("statoids_1993_53prov", {}).items():
      _add_series(store, "VNM", 1, _norm(nm), 1993, val, "GSO Vietnam 1993 Statistical Yearbook")
    for nm, val in vn_e.get("hdx_2024", {}).items():
      _add_series(store, "VNM", 1, _norm(nm), 2024, val, "GSO / HDX Vietnam Population 2024")

  if "cambodia" in enums:
    kh_e = enums["cambodia"]
    for k in ("statoids_1998_2008", "citypop"):
      _ingest_dict_series("KHM", 1, kh_e.get(k, {}), "NIS Cambodia Censuses (1998-2019)")
    for nm, val in kh_e.get("statoids_1962", {}).items():
      _add_series(store, "KHM", 1, _norm(nm), 1962, val, "Cambodia 1962 Census")
      _add_series(store, "KHM", 1, _norm(nm.replace("Kompong", "Kampong")), 1962, val, "Cambodia 1962 Census")
    for nm, val in kh_e.get("hdx_2024", {}).items():
      _add_series(store, "KHM", 1, _norm(nm), 2024, val, "NIS / HDX Cambodia Population 2024")
    # Alias Krong Preah Sihanouk <-> Preah Sihanouk, Mondul Kiri <-> Mondulkiri, Bantey <-> Banteay
    for (lvl, k_from), k_to in [
      ((1, "krongpreahsihanouk"), "preahsihanouk"),
      ((1, "sihanoukville"), "preahsihanouk"),
      ((1, "mondolkiri"), "mondulkiri"),
      ((1, "banteaymeanchey"), "banteymeanchey"),
      ((1, "svayrieng"), "svayrieng"),
      ((1, "soairieng"), "svayrieng"),
      ((1, "preahvihear"), "preahvihear"),
      ((1, "kandol"), "kandal"),
      ((1, "rotanakiri"), "ratanakiriprovince"),
      ((1, "ratanakkiri"), "ratanakiriprovince"),
    ]:
      if ("KHM", lvl, k_from) in store:
        src_b = store[("KHM", lvl, k_from)]
        if ("KHM", lvl, k_to) not in store:
          store[("KHM", lvl, k_to)] = {
            "series": dict(src_b["series"]),
            "sources": dict(src_b["sources"]),
            "source": src_b["source"],
          }
        else:
          dst_b = store[("KHM", lvl, k_to)]
          for y_k, v_k in src_b["series"].items():
            if y_k not in dst_b["series"]:
              dst_b["series"][y_k] = v_k
              dst_b["sources"][y_k] = src_b["sources"].get(y_k, src_b["source"])

  if "laos" in enums:
    la_e = enums["laos"]
    for k in ("statoids_1996_2005_2015", "citypop"):
      _ingest_dict_series("LAO", 1, la_e.get(k, {}), "LSB Laos Censuses (1985-2023)")
    for nm, val in la_e.get("hdx_2024", {}).items():
      _add_series(store, "LAO", 1, _norm(nm), 2024, val, "LSB / HDX Laos Population 2024")

  if "malaysia" in enums:
    my_e = enums["malaysia"]
    for k in ("colonial_censuses", "statoids", "citypop"):
      _ingest_dict_series("MYS", 1, my_e.get(k, {}), "British Malaya & DOSM Malaysia Censuses (1891-2023)")

  if "singapore" in enums:
    for ys, val in enums["singapore"].get("historical_censuses", {}).items():
      if str(ys).isdigit():
        _add_series(store, "SGP", 1, "singapore", int(ys), val, "SingStat Historical Censuses (1891-2025)")

  if "brunei" in enums:
    br_e = enums["brunei"]
    for k in ("statoids", "citypop"):
      _ingest_dict_series("BRN", 1, br_e.get(k, {}), "DEPS Brunei Censuses (1947-2021)")
    for nm, val in br_e.get("deps_2021", {}).items():
      _add_series(store, "BRN", 1, _norm(nm), 2021, val, "DEPS Brunei 2021 Census")

  if "timor_leste" in enums:
    tl_e = enums["timor_leste"]
    _ingest_dict_series("TLS", 1, tl_e.get("statoids_2004_2010", {}), "INETL Timor-Leste Censuses (2004-2022)")
    _ingest_dict_series("TLS", 1, tl_e.get("inetl_2015_2022", {}), "INETL Timor-Leste Censuses (2015-2022)")
    for nm, val in tl_e.get("hdx_2022", {}).items():
      _add_series(store, "TLS", 1, _norm(nm), 2022, val, "INETL / HDX Timor-Leste 2022")
    tls_1950_aliases = {"babonaro": "bobonaro", "bancau": "baucau", "saojudao": "liquica", "laulern": "lautem"}
    for nm, val in tl_e.get("statoids_portuguese", {}).items():
      nk = _norm(nm)
      _add_series(store, "TLS", 1, nk, 1950, val, "Portuguese Timor 1950 Census (Statoids)")
      if nk in tls_1950_aliases:
        _add_series(store, "TLS", 1, tls_1950_aliases[nk], 1950, val, "Portuguese Timor 1950 Census (Statoids)")

  if "philippines" in enums:
    ph_e = enums["philippines"]
    _ingest_dict_series("PHL", 2, ph_e.get("spanish_1877_1887", {}), "Censo de Poblacion de Filipinas (1876-1887)")
    _ingest_dict_series("PHL", 1, ph_e.get("spanish_1877_1887", {}), "Censo de Poblacion de Filipinas (1876-1887)")
    _ingest_dict_series("PHL", 2, ph_e.get("wd_provs_1903_2020", {}), "US Insular & PSA Philippines Censuses (1903-2020)")
    _ingest_dict_series("PHL", 1, ph_e.get("wd_provs_1903_2020", {}), "US Insular & PSA Philippines Censuses (1903-2020)")
    _ingest_dict_series("PHL", 2, ph_e.get("citypop_prov", {}), "PSA Philippines Censuses (1990-2024)")
    for nm, val in ph_e.get("official_1903", {}).items():
      _add_series(store, "PHL", 1, _norm(nm), 1903, val, "1903 Census of the Philippine Islands")
      _add_series(store, "PHL", 2, _norm(nm), 1903, val, "1903 Census of the Philippine Islands")
    phl_unified_parents = {
      "tayabas": ("quezon",),
      "mindoro": ("occidentalmindoro", "orientalmindoro"),
      "zamboanga": ("zamboangadelnorte", "zamboangadelsur", "zamboangasibugay"),
      "surigao": ("surigaodelnorte", "surigaodelsur"),
      "agusan": ("agusandelnorte", "agusandelsur"),
      "misamis": ("misamisoccidental", "misamisoriental"),
      "lanao": ("lanaodelnorte", "lanaodelsur"),
      "davao": ("davaodelnorte", "davaodelsur", "davaooriental", "davaooccidental", "davaodeoro", "compostelavalley"),
    }
    for parent_k, child_ks in phl_unified_parents.items():
      yr_sums = defaultdict(float)
      yr_srcs = {}
      for ck in child_ks:
        ent_c = store.get(("PHL", 1, ck))
        if not ent_c:
          continue
        for yc, vc in ent_c["series"].items():
          if yc <= 1970:
            yr_sums[yc] += float(vc)
            yr_srcs[yc] = ent_c["sources"].get(yc, ent_c["source"])
      for yc, vsum in yr_sums.items():
        if vsum > 0:
          _add_series(store, "PHL", 1, parent_k, yc, vsum, yr_srcs[yc])
          _add_series(store, "PHL", 2, parent_k, yc, vsum, yr_srcs[yc])

  # 2. Volkstelling 1930 DEI ADM1 / ADM2 / ADM3 (673 non-Papua units!)
  vt_csv = os.path.join(RAW_SRC, "vt1930_data_administrative_units.csv")
  wng_keys = ("nieuwguinee", "bovendigoel", "digoel", "jappengroep", "schouteneilanden", "manokwari", "fakfak", "mimika", "merauke", "hollandia", "sorong")
  if os.path.exists(vt_csv):
    with open(vt_csv, encoding="utf-8") as fh:
      for row in csv.DictReader(fh):
        pop = _parse_int(row.get("total"))
        if not pop:
          continue
        vt_txt = _norm(f"{row.get('adm1', '')} {row.get('adm2', '')} {row.get('adm3', '')} {row.get('NAME_2', '')}")
        if any(wk in vt_txt for wk in wng_keys):
          continue
        for col, lvl in (("adm1", 1), ("adm2", 2), ("adm3", 3)):
          nm = row.get(col) or row.get("NAME_2") or ""
          nk = _norm(nm)
          if nk and lvl == 3:
            cur3 = store.get(("IDN", 3, nk), {}).get("series", {}).get(1930, 0.0)
            _add_series(store, "IDN", 3, nk, 1930, cur3 + pop, "Volkstelling 1930 Nederlandsch-Indie")
        # Direct exact ADM2 Java Regency & Outer Onderafdeeling matches
        if row.get("adm0", "").startswith("JAVA") and row.get("regency"):
          rk = _norm(row["regency"])
          cur = store.get(("IDN", 2, rk), {}).get("series", {}).get(1930, 0.0)
          _add_series(store, "IDN", 2, rk, 1930, cur + pop, "Volkstelling 1930 Java Regentschappen")
          _add_series(store, "IDN", 2, _norm(f"{row['regency']} Regency"), 1930, cur + pop, "Volkstelling 1930 Java Regentschappen")
        elif not row.get("adm0", "").startswith("JAVA"):
          ok = _norm(row.get("adm3") or row.get("NAME_2") or "")
          if ok:
            cur_o = store.get(("IDN", 2, ok), {}).get("series", {}).get(1930, 0.0)
            _add_series(store, "IDN", 2, ok, 1930, cur_o + pop, "Volkstelling 1930 Nederlandsch-Indie")

  # 3. CityPopulation HTML & HDX CSV/XLSX ADM2 sources
  _load_citypop_html(store, "IDN", 2, os.path.join(CITYPOP_DIR, "idn_admin.html"), "BPS Indonesia Kabupaten Censuses (2005-2020)")
  _load_citypop_html(store, "THA", 2, os.path.join(CITYPOP_DIR, "tha_admin.html"), "NSO Thailand Amphoe Censuses (2000-2010)")
  _load_citypop_html(store, "VNM", 2, os.path.join(CITYPOP_DIR, "vnm_admin.html"), "GSO Vietnam Huyen Censuses (2009-2019)")
  _load_citypop_html(store, "SGP", 2, os.path.join(CITYPOP_DIR, "sgp_cities.html"), "SingStat URA Planning Areas (1990-2025)")

  for ctry_c, fn, ncol, yv, src_l in [
    ("IDN", "hdx_idn_idn_admpop_adm2_2020_v3.csv", "ADM2_EN", 2020, "BPS / HDX Indonesia ADM2 2020"),
    ("THA", "hdx_tha_tha_admpop_adm2_2023.csv", "ADM2_EN", 2023, "NSO / HDX Thailand ADM2 2023"),
    ("PHL", "hdx_phl_phl_admpop_adm2_2022_v2.csv", "ADM2_NAME", 2022, "PSA / HDX Philippines ADM2 2022"),
  ]:
    fp = os.path.join(CENSUS_CACHE, fn)
    if os.path.exists(fp):
      with open(fp, encoding="utf-8") as fh:
        for row in csv.DictReader(fh):
          val = _parse_int(row.get("T_TL"))
          nk = _norm(row.get(ncol))
          if nk and val:
            _add_series(store, ctry_c, 2, nk, yv, val, src_l)

  for sh_nm, yv in (("lao_admpop_adm2_2023", 2023), ("lao_admpop_adm2_2024", 2024)):
    for row in _read_xlsx_aligned(os.path.join(CENSUS_CACHE, "hdx_lao_lao_admpop_2024.xlsx"), sh_nm):
      val = _parse_int(row.get("T_TL"))
      nk = _norm(row.get("ADM2_EN"))
      if nk and val:
        _add_series(store, "LAO", 2, nk, yv, val, "LSB / HDX Laos ADM2 (2023-2024)")

  for sh_nm, yv in (("phl_admpop_adm2_2023", 2023), ("phl_admpop_adm2_2024", 2024), ("phl_admpop_adm2_2025", 2025)):
    for row in _read_xlsx_aligned(os.path.join(CENSUS_CACHE, "hdx_phl_phl_admpop_2022_2023_2024_2025_v2.xlsx"), sh_nm):
      val = _parse_int(row.get("T_TL"))
      nk = _norm(row.get("ADM2_NAME") or row.get("ADM2_EN"))
      if nk and val:
        _add_series(store, "PHL", 2, nk, yv, val, "PSA / HDX Philippines ADM2 (2022-2025)")

  # 4. Philippines Municipalities (ADM2 pre-1972 & ADM3 post-1972): 1903..2024
  ph_mun_p = os.path.join(CENSUS_CACHE, "wd_pop_philippines_munis.json")
  if os.path.exists(ph_mun_p):
    for row in json.load(open(ph_mun_p, encoding="utf-8")):
      lbl = _norm((row.get("itemLabel") or {}).get("value", ""))
      dt = (row.get("date") or {}).get("value", "")[:4]
      pop = _parse_int((row.get("pop") or {}).get("value"))
      if lbl and dt.isdigit() and pop:
        yi = int(dt)
        if yi < 1972:
          _add_series(store, "PHL", 2, lbl, yi, pop, "US Insular & PSA Philippines Municipal Censuses (1903-1970)")
        else:
          _add_series(store, "PHL", 3, lbl, yi, pop, "PSA Philippines Municipal Censuses (1975-2024)")

  # 5. Thailand Tambons Wikidata (2014-2018) & Timor-Leste Sucos Wikidata (2015-2022)
  th_wd_p = os.path.join(CENSUS_CACHE, "wd_pop_thailand.json")
  if os.path.exists(th_wd_p):
    for row in json.load(open(th_wd_p, encoding="utf-8")):
      lbl = _norm((row.get("itemLabel") or {}).get("value", ""))
      dt = (row.get("date") or {}).get("value", "")[:4]
      pop = _parse_int((row.get("pop") or {}).get("value"))
      if lbl and dt.isdigit() and pop and 2010 <= int(dt) <= 2025:
        _add_series(store, "THA", 3, lbl, int(dt), pop, "NSO / DOPA Thailand Subdistrict Registry (2014-2018)")

  tl_wd_p = os.path.join(CENSUS_CACHE, "wd_pop_timor_leste.json")
  if os.path.exists(tl_wd_p):
    for row in json.load(open(tl_wd_p, encoding="utf-8")):
      lbl = _norm((row.get("itemLabel") or {}).get("value", ""))
      dt = (row.get("date") or {}).get("value", "")[:4]
      pop = _parse_int((row.get("pop") or {}).get("value"))
      if lbl and dt.isdigit() and pop:
        _add_series(store, "TLS", 3, lbl, int(dt), pop, "INETL Timor-Leste Suco Censuses (2015-2022)")
        _add_series(store, "TLS", 2, lbl, int(dt), pop, "INETL Timor-Leste Posto Censuses (2015-2022)")

  # 6. GeoNames ADM1/ADM2/ADM3 national census attributes (KHM, MMR, THA, PHL, BRN, TLS, IDN, VNM)
  gn_yrs = {"BN": 2016, "ID": 2020, "KH": 2019, "LA": 2015, "MM": 2014, "MY": 2020, "PH": 2020, "TH": 2019, "TL": 2015, "VN": 2019}
  gn_iso3 = {"BN": "BRN", "ID": "IDN", "KH": "KHM", "LA": "LAO", "MM": "MMR", "MY": "MYS", "PH": "PHL", "TH": "THA", "TL": "TLS", "VN": "VNM"}
  for cc, cy in gn_yrs.items():
    zp = os.path.join(CENSUS_CACHE, f"geonames_{cc}.zip")
    if not os.path.exists(zp):
      continue
    ctry_iso = gn_iso3[cc]
    with zipfile.ZipFile(zp) as zf:
      with zf.open(f"{cc}.txt") as fh:
        for line in fh:
          parts = line.decode("utf-8", errors="ignore").split("\t")
          if len(parts) < 15 or parts[6] != "A":
            continue
          fc = parts[7]
          if fc not in ("ADM1", "ADM2", "ADM3"):
            continue
          pop = _parse_int(parts[14])
          if not pop:
            continue
          lvl = int(fc[-1])
          for cand in (parts[1], parts[2]):
            nk = _norm(cand)
            if nk and (ctry_iso, lvl, nk) not in store:
              _add_series(store, ctry_iso, lvl, nk, cy, pop, f"GeoNames Official {cc} {fc} Census ({cy})")

  # 7. Root subadmin_meta_*.json attested colonial/national L1 census alignments (1820-2025)
  for mp in sorted(glob.glob(os.path.join(RASTERS_DIR, "subadmin_meta_*.json"))):
    m_yr = re.search(r"subadmin_meta_(-?\d+)\.json$", mp)
    if not m_yr:
      continue
    yr_f = int(m_yr.group(1))
    if yr_f < 1820:
      continue
    meta_r = json.load(open(mp, encoding="utf-8"))
    shan_tot = 0.0
    karenni_tot = 0.0
    shan_src = "Census of India: Burma (1921-1931)"
    for u in meta_r.get("units", []):
      pop_u = u.get("population")
      if pop_u is None or float(pop_u) <= 0:
        continue
      src_u = str(u.get("enumeration_source") or u.get("source") or "attested_census")
      syr_u = int(u.get("enumeration_year") or u.get("source_year") or yr_f)
      ctry_u = _uid_country(u.get("entity_uid") or u.get("code") or "", f"{src_u} {u.get('name', '')}")
      nk_u = _norm(u.get("name", ""))
      if ctry_u and nk_u:
        if (ctry_u, 1, nk_u) not in store or yr_f not in store[(ctry_u, 1, nk_u)]["series"]:
          _add_series(store, ctry_u, 1, nk_u, syr_u, float(pop_u), src_u)
        if u.get("plate_source_id") == "burma_1931_shan_districts":
          nm_low = str(u.get("name", "")).lower()
          if "(karenni)" in nm_low:
            karenni_tot += float(pop_u)
          elif "shan)" in nm_low or "wa states" in nm_low:
            shan_tot += float(pop_u)
          for k2 in ({nk_u, nk_u[:-8]} if nk_u.endswith("district") and len(nk_u) > 10 else {nk_u}):
            if (ctry_u, 2, k2) not in store or yr_f not in store[(ctry_u, 2, k2)]["series"]:
              _add_series(store, ctry_u, 2, k2, syr_u, float(pop_u), src_u)
    if shan_tot > 0:
      _add_series(store, "MMR", 1, "federatedshanstates", yr_f, shan_tot, shan_src)
    if karenni_tot > 0:
      _add_series(store, "MMR", 1, "karennistates", yr_f, karenni_tot, shan_src)

  return store


def _resolve_enum_for_unit(arg0_store, arg1_lvl, arg2_name, arg3_year, arg4_ctry="", arg5_uid=""):
  """Looks up attested population scoped strictly by `(country, adm_level, name, year)`."""
  nk = _norm(arg2_name)
  if not nk:
    return None
  ctry = str(arg4_ctry or "").upper()
  uid_s = str(arg5_uid or "")
  cands = [nk]
  for pfx in ("stateof", "settlementof"):
    if nk.startswith(pfx) and len(nk) > len(pfx) + 2:
      cands.append(nk[len(pfx):])
  if nk == "negrisembilan":
    cands.append("negerisembilan")
  for sfx in ("province", "district", "regency", "residency", "governorate", "division", "state", "region", "kingdom", "sultanate", "city", "municipality", "township", "mukim", "tambon", "kecamatan"):
    if nk.endswith(sfx) and len(nk) > len(sfx) + 2:
      cands.append(nk[:-len(sfx)])
  lvl_i = int(arg1_lvl)
  lvls_try = [lvl_i]
  if lvl_i == 2 and (uid_s.startswith("MANDALA::THA_ADM1_") or uid_s.startswith("MANDALA::VNM_NGUYEN_")):
    lvls_try.append(1)
  for try_l in lvls_try:
    for ck in cands:
      if ctry:
        entry = arg0_store.get((ctry, try_l, ck))
        entries = [entry] if entry else []
      else:
        entries = [v for (c_k, l_k, k_k), v in arg0_store.items() if l_k == try_l and k_k == ck]
      for ent in entries:
        res = _interp_series(ent["series"], int(arg3_year))
        if res is not None:
          src_yr = ent.get("sources", {}).get(res[2], ent["source"])
          return (res[0], res[1], res[2], src_yr)
  return None


def _load_shard_snapshots(arg0_years):
  """Extracts active `(year, adm_level) -> feature_list` snapshots from `MANDALA.jsonl`."""
  yr_ts = {yr: uf_time.date_to_ts(yr, 7, 1) for yr in arg0_years}
  snaps = {yr: {1: [], 2: [], 3: []} for yr in arg0_years}
  print(f"[build_mandala_adm123] Reading shard {SHARD_PATH} across {len(arg0_years)} years...", flush=True)

  with open(SHARD_PATH, encoding="utf-8") as fh:
    for line in fh:
      rec = json.loads(line)
      tl = rec.get("timeline") or []
      if not tl:
        continue
      last_gj = None
      last_shp = None
      idx = 0
      n_ev = len(tl)
      cur_ev = None
      for yr in sorted(arg0_years):
        ts = yr_ts[yr]
        while idx < n_ev and tl[idx]["ts"] <= ts:
          cur_ev = tl[idx]
          if cur_ev.get("geom") not in (None, "SAME"):
            last_gj = cur_ev["geom"]
            last_shp = shape(last_gj)
          elif cur_ev.get("geom") is None:
            last_gj = None
            last_shp = None
          idx += 1
        if cur_ev is not None and cur_ev.get("geom") is not None and last_shp is not None:
          lvl = int(cur_ev["adm_level"])
          snaps[yr][lvl].append({
            "entity_uid": rec["entity_uid"],
            "name": cur_ev["name"],
            "adm_level": lvl,
            "source": cur_ev.get("source", "attested_hgis"),
            "source_year": yr,
            "is_island": bool(rec.get("is_island", False)),
            "geometry": last_shp,
          })
  return snaps


def _build_attestation_entries():
  """Returns honest chronological ADM1/ADM2/ADM3 attestation ledger entries for MANDALA."""
  return [
    {
      "year_start": -10000,
      "year_end": -201,
      "adm1_attested": False,
      "adm2_attested": False,
      "adm3_attested": False,
      "status": "unattested_pre_state_archaeological_horizons",
      "notes": "Prehistoric Southeast Asian archaeological complexes (Dong Son, Sa Huynh, Ban Chiang, Tabon); no formal subadministrative divisions existed.",
    },
    {
      "year_start": -200,
      "year_end": 899,
      "adm1_attested": True,
      "adm2_attested": False,
      "adm3_attested": False,
      "status": "partial_early_state_l1_only",
      "notes": "Classical and Han-Tang commanderies/regional polities attested in L1 (Jiaozhi, Jiuzhen, Rinan, Champa, Funan, Chenla, Pyu, Dvaravati, Hariphunchai, Srivijaya, Tarumanagara, Mataram, Kutai); ADM2 and ADM3 unattested in surviving epigraphy.",
    },
    {
      "year_start": 900,
      "year_end": 1814,
      "adm1_attested": True,
      "adm2_attested": "partial_shan_and_malay_only",
      "adm3_attested": False,
      "status": "full_polity_l1_partial_l2",
      "notes": "Full L1 provinces/principalities across Pagan, Dai Viet, Angkor, Ayutthaya, Majapahit, Mataram, Aceh, Brunei, Sulu, Spanish Philippines; ADM2 attested for Cis/Trans-Salween Shan Sawbwa states (1287+) and Malay/Perak districts (1782+); ADM3 unattested.",
    },
    {
      "year_start": 1815,
      "year_end": 1944,
      "adm1_attested": True,
      "adm2_attested": True,
      "adm3_attested": "dei_volkstelling_1900_1949",
      "status": "colonial_adm123",
      "notes": "L2 expands across Java Regencies (1815+), British Burma Districts (1872/1886+), Siam Changwats under Monthons (1909+ treaty borders), Vietnam Tinh (1862/1887+), DEI Outer Onderafdeelingen (1900+, excl. West New Guinea), Brunei Mukim (1906+), and Portuguese Timor Postos (1913+); modern KHM/LAO/PHL/THA post-1945 districts are NOT projected pre-independence. ADM3 covers DEI Volkstelling 425 Java Districten + 248 non-Papua Outer Onderafdeelingen (1900-1949, excl. West New Guinea).",
    },
    {
      "year_start": 1945,
      "year_end": 2026,
      "adm1_attested": True,
      "adm2_attested": True,
      "adm3_attested": "complete_except_laos_brunei_singapore",
      "status": "independence_and_modern_national_statistical_systems",
      "notes": "Full ADM1/ADM2/ADM3 across Thailand (Amphoe 1945+, Tambon 1960+), Philippines (Municipalities/Cities ADM2 1946-1972 -> ADM3 1972+), Myanmar (330 Townships: Burma Proper 1948+, Shan/Kayah/Kachin 1959+, Naypyidaw 2006+), Cambodia (Srok 1953+, Khum), Laos (Muang 1953+), Vietnam (Huyen ADM3 1954-1976 -> ADM2 1976+; Xa/Phuong ADM3 1976+), Indonesia (Kecamatan, excl. West New Guinea which belongs to AUSTRAL), Malaysia (Mukim), Timor-Leste (Suco). Laos (Ban), Brunei (Kampong), and Singapore Planning Areas terminate at ADM2 due to unavailable/unattested polygonal ADM3.",
    },
  ]


def _enrich_existing_root_rasters(arg0_store):
  """Adds missing historical/modern enumerations to root `rasters/subadmin_meta_<yr>.json`."""
  paths = sorted(glob.glob(os.path.join(RASTERS_DIR, "subadmin_meta_*.json")))
  updated = 0
  for mp in paths:
    m = re.search(r"subadmin_meta_(-?\d+)\.json$", mp)
    if not m:
      continue
    yr = int(m.group(1))
    if yr < 1820:
      continue
    meta = json.load(open(mp, encoding="utf-8"))
    units = meta.get("units", [])
    changed = False
    for u in units:
      if u.get("population") is not None:
        if not u.get("population_reliability"):
          u["population_reliability"] = "census_direct" if yr >= 1900 else "interpolated_census"
          changed = True
        continue
      hit = _resolve_enum_for_unit(arg0_store, 1, u.get("name", ""), yr, _uid_country(u.get("entity_uid") or u.get("code") or "", u.get("source") or ""))
      if hit is not None:
        pop_v, rel, eyr, esrc = hit
        u["population"] = round(float(pop_v), 2)
        u["population_reliability"] = rel
        u["enumeration_source"] = esrc
        u["enumeration_year"] = eyr
        u["enumeration_method"] = "exact_census_or_interp"
        changed = True
    if changed:
      meta["enumerated_unit_count"] = sum(1 for u in units if u.get("population") is not None)
      with open(mp, "w", encoding="utf-8") as fh:
        json.dump(meta, fh, indent=2, ensure_ascii=False)
      updated += 1
  print(f"[build_mandala_adm123] Enriched {updated}/{len(paths)} root raster metadata JSONs", flush=True)


def main():
  t0 = time.time()
  store = load_all_enumerations()
  print(f"[build_mandala_adm123] Loaded {len(store)} (level, name) enumeration series", flush=True)

  all_yrs = sorted(set(ADM1_YEARS + ADM2_YEARS + ADM3_YEARS))
  snaps = _load_shard_snapshots(all_yrs)
  land_mask = V.load_domain_land_mask(SVEA_ROOT)

  enum_records = []
  yr_lvl_targets = (
    [(y, 1) for y in ADM1_YEARS]
    + [(y, 2) for y in ADM2_YEARS]
    + [(y, 3) for y in ADM3_YEARS]
  )

  for yr, lvl in yr_lvl_targets:
    feats = snaps.get(yr, {}).get(lvl, [])
    if not feats:
      continue
    for ft in feats:
      hit = _resolve_enum_for_unit(store, lvl, ft["name"], yr, _uid_country(ft["entity_uid"], ft.get("source", "")), ft["entity_uid"])
      if hit is not None:
        pop_v, rel, eyr, esrc = hit
        ft["population"] = round(float(pop_v), 2)
        ft["population_reliability"] = rel
        ft["enumeration_source"] = esrc
        ft["enumeration_year"] = eyr
        ft["enumeration_method"] = "direct_or_intercensal_match"
        ft["uncertainty_pct"] = 2.0 if rel == "census_direct" else 8.0
        enum_records.append({
          "year": yr,
          "adm_level": lvl,
          "entity_uid": ft["entity_uid"],
          "name": ft["name"],
          "parent_unit_name": "",
          "population": round(float(pop_v), 2),
          "population_reliability": rel,
          "enumeration_source": esrc,
          "enumeration_method": ft["enumeration_method"],
          "uncertainty_pct": ft["uncertainty_pct"],
        })
      else:
        ft["population"] = None
        ft["population_reliability"] = "unenumerated"
        ft["enumeration_source"] = ft["source"]
        ft["enumeration_year"] = yr
        ft["enumeration_method"] = "unenumerated"

    t_r = time.time()
    meta_out = vb.build_level_raster_from_features("MANDALA", yr, lvl, feats, land_mask)
    cnt_out = meta_out.get("unit_count", 0) if meta_out else 0
    en_out = sum(1 for ft in feats if ft.get("population") is not None)
    print(f"  [L{lvl} {yr:5d}] features={len(feats):5d} enum={en_out:5d} raster_units={cnt_out:5d} ({time.time() - t_r:.1f}s)", flush=True)

  att_rows = _build_attestation_entries()
  att_p, en_p = vb.write_adm_attestation_and_enumerations("MANDALA", att_rows, enum_records)
  print(f"[build_mandala_adm123] Wrote {att_p} and {en_p} ({len(enum_records)} enum records)", flush=True)

  _enrich_existing_root_rasters(store)
  print(f"[build_mandala_adm123] Completed in {time.time() - t0:.1f}s", flush=True)


if __name__ == "__main__":
  main()
