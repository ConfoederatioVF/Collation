#!/usr/bin/env python3
"""Builds Protocol 9.0 ADM1/ADM2/ADM3 rasters, attestation, and enumerations for INDUS."""

import argparse
import csv
import glob
import hashlib
import json
import math
import os
import re
import sys
import time
import xml.etree.ElementTree as ET
import zipfile
from collections import defaultdict

import numpy as np
from shapely.geometry import shape
from shapely.strtree import STRtree

THIS_DIR = os.path.dirname(os.path.abspath(__file__))
INDUS_DIR = os.path.dirname(os.path.dirname(THIS_DIR))
REGIONAL_DIR = os.path.dirname(INDUS_DIR)
SHARED_DIR = os.path.join(REGIONAL_DIR, "_shared")
SVEA_ROOT = os.path.dirname(os.path.dirname(os.path.dirname(REGIONAL_DIR)))
ATLAS_DIR = os.path.join(SVEA_ROOT, "histmap", "2.data_cleaning", "subadmin_Atlas")
CENSUS_DIR = os.path.join(os.path.dirname(THIS_DIR), "_census_cache")
RAW_SRC_DIR = os.path.join(THIS_DIR, "raw_sources")
RASTERS_DIR = os.path.join(THIS_DIR, "rasters")
SHARD_PATH = os.path.join(ATLAS_DIR, "shards", "INDUS.jsonl")

sys.path.insert(0, SHARED_DIR)
sys.path.insert(0, ATLAS_DIR)

import viscount_subadmin_utils as V
import viscount_adm123_raster_builder as B
import subadmin_common as sc

B.SVEA_ROOT = SVEA_ROOT
uf_time = sc.uf_time


def build_attestation_ledger ():
  """Returns historically accurate ADM1/ADM2/ADM3 attestation entries (-10000..2026)."""
  #Return statement
  return [
    {
      "year_start": -10000, "year_end": -601,
      "adm1": "unattested", "adm2": "unattested", "adm3": "unattested",
      "reason": "Pre-state Palaeolithic, Neolithic, Chalcolithic, Indus Valley Civilisation, and Early/Middle Vedic horizons lacked surviving territorial sub-administrative boundary cadastres.",
    },
    {
      "year_start": -600, "year_end": -322,
      "adm1": "partially_attested", "adm2": "unattested", "adm3": "unattested",
      "reason": "Sixteen Mahajanapadas and Vedic/Nanda regional polities attested at ADM1 (Schwartzberg Plate III.B / Joppen); lower district/grama boundaries unmapped.",
    },
    {
      "year_start": -321, "year_end": 1555,
      "adm1": "attested", "adm2": "unattested", "adm3": "unattested",
      "reason": "Mauryan provinces, Gupta bhuktis, Chola mandalams, Delhi Sultanate iqtas, Vijayanagara rajyas, and Bahmani tarafs attested at ADM1 via Joppen & Schwartzberg plates; contiguous ADM2/ADM3 polygons unavailable.",
    },
    {
      "year_start": 1556, "year_end": 1737,
      "adm1": "attested", "adm2": "unattested", "adm3": "unattested",
      "reason": "Mughal imperial Subahs and Deccan/Rajput vassal domains attested at ADM1 per Ain-i-Akbari (1595) and Schwartzberg Plates 082a/083c; Sarkars and Parganas lack contiguous drawn boundary polygons on surviving historical plates.",
    },
    {
      "year_start": 1738, "year_end": 1871,
      "adm1": "attested", "adm2": "partially_attested", "adm3": "unattested",
      "reason": "Maratha Confederacy Subahs/Prants, EIC Pre-1872 Collectorates and Regulation Districts, Oudh/Durrani/Kalat divisions attested at ADM1-ADM2; interior Princely States unpartitioned prior to 1872 Imperial Census.",
    },
    {
      "year_start": 1872, "year_end": 1946,
      "adm1": "attested", "adm2": "attested", "adm3": "unattested",
      "reason": "British India Provinces & Princely State Agencies attested at ADM1, 225+ British & Ceylon Districts & multi-district Agencies at ADM2 (Census of India 1872-1941); contiguous taluk/tehsil ADM3 polygons unavailable.",
    },
    {
      "year_start": 1947, "year_end": 1983,
      "adm1": "attested", "adm2": "attested", "adm3": "unattested",
      "reason": "Post-Partition States/Provinces at ADM1 and full India/Pakistan/East Bengal/Bangladesh/Ceylon/Nepal/Bhutan districts/divisions at ADM2 across 1947-1983 (fixing the 1948-1950 gap); pre-1984 ADM3 vector cadastres absent.",
    },
    {
      "year_start": 1984, "year_end": 1997,
      "adm1": "attested", "adm2": "attested", "adm3": "partially_attested",
      "reason": "Full South Asia ADM1/ADM2 plus Bangladesh 544 Upazilas attested at ADM3 following the 1982-1984 Local Government Ordinance.",
    },
    {
      "year_start": 1998, "year_end": 2000,
      "adm1": "attested", "adm2": "attested", "adm3": "partially_attested",
      "reason": "Full South Asia ADM1/ADM2 plus Bangladesh Upazilas (544) and Pakistan Tehsils (554) attested at ADM3 (1998 PBS Census / geoBoundaries).",
    },
    {
      "year_start": 2001, "year_end": 2026,
      "adm1": "attested", "adm2": "attested", "adm3": "partially_attested",
      "reason": "Full South Asia ADM1/ADM2 plus modern ADM3 across India (6,820 sub-districts, Census 2011 / Saket), Pakistan (554 tehsils, PBS 1998/2017), and Bangladesh (544 upazilas, BBS 2001/2011/2022); Sri Lanka DS divisions, Nepal municipalities, and Bhutan gewogs lack polygon caches on disk.",
    },
  ]


import unicodedata

_NAME_ALIASES = {
  "orissa": "odisha",
  "pondicherry": "puducherry",
  "sind": "sindh",
  "northwestfrontier": "khyberpakhtunkhwa",
  "northwestfrontierprovince": "khyberpakhtunkhwa",
  "eastpakistan": "eastbengal",
  "northwesternprovincesoudh": "unitedprovincesagraoudh",
  "northwesternprovinces": "unitedprovincesagraoudh",
  "unitedprovincesofagraoudh": "unitedprovincesagraoudh",
  "dadranagarhavelidamandiu": "dadranagarhavelianddamandiu",
  "cuddapah": "kadapa",
  "kistna": "krishna",
  "vizagapatam": "visakhapatnam",
  "vizagapatnam": "visakhapatnam",
  "monghyr": "munger",
  "purnea": "purnia",
  "broach": "bharuch",
  "kaira": "kheda",
  "hissar": "hisar",
  "lahulspiti": "lahaulspiti",
  "nowgong": "nagaon",
  "ahmedabad": "ahmadabad",
  "baroda": "vadodara",
  "banares": "varanasi",
  "benares": "varanasi",
  "cawnpore": "kanpurnagar",
  "fyzabad": "faizabad",
  "muttra": "mathura",
  "partabgarh": "pratapgarh",
  "unao": "unnao",
  "amraoti": "amravati",
  "yeotmal": "yavatmal",
  "drug": "durg",
  "jubbulpore": "jabalpur",
  "saugor": "sagar",
  "narsinghpur": "narsimhapur",
  "madura": "madurai",
  "ramnad": "ramanathapuram",
  "tinnevelly": "tirunelveli",
  "trichinopoly": "tiruchirappalli",
  "manbhum": "purulia",
  "puruliya": "purulia",
  "burdwan": "barddhaman",
  "midnapore": "medinipur",
  "midnapur": "medinipur",
  "hooghly": "hugli",
  "howrah": "haora",
  "hazaribagh": "hazaribag",
  "poona": "pune",
  "sholapur": "solapur",
  "dharwar": "dharwad",
  "northkanara": "uttarakannada",
  "northcanara": "uttarakannada",
  "southkanara": "dakshinakannada",
  "southcanara": "dakshinakannada",
  "belagavi": "belgaum",
  "ballari": "bellary",
  "kalaburagi": "gulbarga",
  "shivamogga": "shimoga",
  "vijayapura": "bijapur",
  "beed": "bid",
  "chikkamagaluru": "chikmagalur",
  "chitaldrug": "chitradurga",
  "mysuru": "mysore",
  "thoothukkudi": "tuticorin",
  "kanyakumari": "kanniyakumari",
  "srpottisriramulunellore": "nellore",
  "spsrnellore": "nellore",
  "ysrkadapa": "kadapa",
  "jhaljhao": "jhaljao",
  "dalbadin": "dalbandin",
  "panchmahals": "panchmahals",
  "darjiling": "darjeeling",
  "kochbihar": "coochbehar",
  "maldah": "malda",
  "north24parganas": "northtwentyfourparganas",
  "south24parganas": "southtwentyfourparganas",
  "sheikhpura": "sheikhupura",
  "thimpu": "thimphu",
  "monggar": "mongar",
  "lhuentse": "lhuntse",
  "patialaeastpunjabunion": "pepsu",
  "patialaeastpunjabstatesunion": "pepsu",
  "rangareddi": "rangareddy",
  "dhuburi": "dhubri",
  "marigaon": "morigaon",
  "nawadah": "nawada",
  "rajauri": "rajouri",
  "kasargod": "kasaragod",
  "eastnimar": "khandwaeastnimar",
  "westnimar": "khargonewestnimar",
  "chengalpattumgr": "kancheepuram",
  "chengalpattu": "kancheepuram",
  "chidambaranar": "thoothukkudi",
  "dindigulanna": "dindigul",
  "kamarajar": "virudhunagar",
  "nilgiri": "thenilgiris",
  "northarcotambedkar": "vellore",
  "pasumponmuthuramalingathevar": "sivaganga",
  "periyar": "erode",
  "tiruchchirappalli": "tiruchirappalli",
  "tirunelvelikattabomman": "tirunelveli",
  "tiruvannamalaisambuvarayar": "tiruvannamalai",
  "maharajganj": "mahrajganj",
  "qilaabdullah": "qillaabdullah",
  "northcacharhills": "dimahasao",
  "mikirhills": "karbianglong",
  "kulu": "kullu",
  "buldhana": "buldana",
  "dhulia": "dhule",
  "alleppey": "alappuzha",
  "cannannore": "kannur",
  "cannanone": "kannur",
  "cannamore": "kannur",
  "palghat": "palakkad",
  "ropar": "rupnagar",
  "roypur": "raipur",
  "roypura": "raipura",
  "baniachong": "baniachang",
  "harinakunda": "harinakundu",
  "jhalokati": "jhalokathi",
  "netrokona": "netrakona",
  "cumillaadarsha": "comillaadarsha",
  "cumilladakshin": "comilladakshin",
  "unitedkhasiandjaintiahills": "unitedkhasijaintiahills",
  "khasiandjaintiahills": "khasijaintiahills",
  "unitedmikirandnorthcacharhills": "unitedmikirnorthcacharhills",
  "twentyfourparganas": "24parganas",
  "chidambaranar": "tuticorin",
  "chamrajnagar": "chamarajanagar",
  "garhchiroli": "gadchiroli",
  "lawangtlai": "lawngtlai",
  "nagappattinam": "nagapattinam",
  "virudunagar": "virudhunagar",
  "kansiramnagar": "kanshiramnagar",
  "pashchimmedinipur": "paschimmedinipur",
  "portuguesegoa": "goa",
  "federallyadministeredtribalareas": "fata",
  "adducity": "addu",
  "khanateofkalat": "kalat",
  "princelyofkharan": "kharan",
  "princelyofmakran": "makran",
  "princelyofhunza": "hunza",
  "princelyofnagar": "nagar",
  "princelystateofkharan": "kharan",
  "princelystateofmakran": "makran",
  "princelystateofhunza": "hunza",
  "princelystateofnagar": "nagar",
  "portuguesenagarhaveli": "dadranagarhaveli",
  "ysr": "kadapa",
  "sripottisriramulunellore": "nellore",
  "tiruchirapalli": "tiruchirappalli",
  "jhunjhunu": "jhunjhunun",
  "swaimadhopur": "sawaimadhopur",
  "jalore": "jalor",
  "chittorgarh": "chittaurgarh",
  "bhatinda": "bathinda",
  "ferozepur": "firozpur",
  "jullundur": "jalandhar",
  "bhir": "bid",
  "chanda": "chandrapur",
  "nasik": "nashik",
  "thana": "thane",
  "ahmednagar": "ahmadnagar",
  "bhilsa": "vidisha",
  "gird": "gwalior",
  "goona": "guna",
  "tanjore": "thanjavur",
  "chingleput": "kancheepuram",
  "nilgiris": "thenilgiris",
  "coorg": "kodagu",
  "mohindergarh": "mahendragarh",
  "simla": "shimla",
  "sirmoor": "sirmaur",
  "palamau": "palamu",
  "dangs": "thedangs",
  "kutch": "kachchh",
  "mehsana": "mahesana",
  "kanara": "uttarakannada",
  "trivandrum": "thiruvananthapuram",
  "trichur": "thrissur",
  "bauda": "baudh",
  "nicobar": "nicobars",
  "centralsaurashtra": "rajkot",
  "halar": "jamnagar",
  "zalawad": "surendranagar",
  "eastkhandesh": "jalgaon",
  "sataranorth": "satara",
  "satarasouth": "sangli",
  "shahpur": "sargodha",
  "lyallpur": "faisalabad",
  "montgomery": "sahiwal",
  "quettapishin": "quetta",
  "uppersindfrontier": "jacobabad",
  "dhawalagiri": "dhaulagiri",
  "unitedprovinces": "uttarpradesh",
  "punjabhillstatesunion": "himachalpradesh",
  "unionofbaghelkhandandbundelkhand": "vindhyapradesh",
  "koshi": "kosi",
  "sharankhola": "sarankhola",
  "dupchanchia": "dhupchanchia",
  "sonatala": "sonatola",
  "bancharampur": "banchharampur",
  "shantiganj": "dakshinsunamganj",
  "sammundri": "samundari",
  "kallarsayaddan": "kallarsayyedan",
  "liaquatpur": "liaqatpur",
  "nankanasahib": "nankanasahab",
  "quaidabad": "qaidabad",
  "uppermohmand": "uppermomand",
}


def _clean_text_norm (arg0_text):
  """Normalises administrative names for census dictionary lookup.

  @param arg0_text Input string.
  @return Lowercase alphanumeric lookup key.
  """
  s = unicodedata.normalize("NFKD", str(arg0_text or "")).encode("ascii", "ignore").decode("ascii")
  s = s.replace("&", " ")
  s = re.sub(r"\(.*?\)|\[.*?\]", "", s)
  s = re.sub(r"^thana\b", "thane", s, flags=re.I)
  s = re.sub(r"\b(and|district|zila|zilla|division|province|state|states|dzongkhag|tehsil|taluka|taluk|upazila|thana|sadar|sub-district|subdistrict|sub-division|sub division|sub-tehsil|subtehsil|sub|circle|mandal|block|c\.?d\.?\s*block|region|zone|anchal|atoll)\b", "", s, flags=re.I)
  k = re.sub(r"[^a-z0-9]", "", s.lower())
  #Return statement
  return _NAME_ALIASES.get(k, k)


def _phonetic_norm (arg0_key):
  """Reduces South Asian Romanization spelling variants inside the same parent district."""
  s = str(arg0_key or "")
  if len(s) < 4:
    return s
  s = re.sub(r"(.)\1+", r"\1", s)
  for a_p, b_p in [("pally", "pale"), ("palle", "pale"), ("goan", "gaon"), ("chh", "ch"), ("kh", "k"), ("gh", "g"), ("bh", "b"), ("dh", "d"), ("th", "t"), ("ph", "f"), ("sh", "s"), ("oo", "u"), ("ee", "i"), ("aa", "a"), ("ou", "au")]:
    s = s.replace(a_p, b_p)
  s = re.sub(r"(.)\1+", r"\1", s)
  return s


def _extract_parent_hint (arg0_name, arg1_uid=""):
  """Extracts normalized parent district/state qualifier from name or UID.

  @param arg0_name Unit display name.
  @param arg1_uid Optional entity UID (`INDUS::adm3::ctry_dist_sub`).
  @return Normalized parent hint or empty string.
  """
  m = re.search(r"\(([^()]+)\)\s*(?:\[[^\]]*\])?\s*$", str(arg0_name or ""))
  if m:
    inner = m.group(1)
    if "," in inner:
      inner = inner.split(",")[0]
    return _clean_text_norm(inner)
  u = str(arg1_uid or "")
  if "::adm3::" in u:
    parts = u.split("::adm3::", 1)[1].split("_")
    if len(parts) >= 3:
      return parts[1]
  #Return statement
  return ""


def _interp_series (arg0_series, arg1_year):
  """Interpolates or looks up a yearly population figure from a census series.

  @param arg0_series Dict mapping int year -> float population.
  @param arg1_year Target calendar year.
  @return Tuple `(pop, method, src_year, uncertainty_pct)` or `(None, None, None, None)`.
  """
  if not arg0_series:
    return None, None, None, None
  clean_s = {int(y): float(v) for y, v in arg0_series.items() if v is not None and float(v) > 0}
  if not clean_s:
    return None, None, None, None
  yr = int(arg1_year)
  if yr in clean_s:
    return round(clean_s[yr], 1), "direct_census", yr, 2.0
  ys = sorted(clean_s.keys())
  if yr < ys[0]:
    if ys[0] - yr <= 12:
      return round(clean_s[ys[0]], 1), "nearest_census_backcast", ys[0], 6.0
    return None, None, None, None
  if yr > ys[-1]:
    if yr - ys[-1] <= 15:
      if len(ys) >= 2:
        y0, y1 = ys[-2], ys[-1]
        r = math.log(max(1.0, clean_s[y1])/max(1.0, clean_s[y0]))/max(1, y1 - y0)
        r = max(-0.02, min(0.035, r))
        val = clean_s[y1]*math.exp(r*(yr - y1))
        return round(val, 1), "census_trend_projection", y1, 5.0
      return round(clean_s[ys[-1]], 1), "nearest_census_hold", ys[-1], 6.0
    return None, None, None, None
  # Bracketing exponential interpolation
  y_lo = max(y for y in ys if y <= yr)
  y_hi = min(y for y in ys if y >= yr)
  if y_lo == y_hi:
    return round(clean_s[y_lo], 1), "direct_census", y_lo, 2.0
  if (y_hi - y_lo) > 30:
    if (y_hi - yr) <= 12:
      return round(clean_s[y_hi], 1), "nearest_census_backcast", y_hi, 6.0
    if (yr - y_lo) <= 12:
      return round(clean_s[y_lo], 1), "nearest_census_hold", y_lo, 6.0
    return None, None, None, None
  frac = (yr - y_lo)/float(y_hi - y_lo)
  v0, v1 = clean_s[y_lo], clean_s[y_hi]
  val = math.exp((1.0 - frac)*math.log(v0) + frac*math.log(v1))
  #Return statement
  return round(val, 1), "census_log_interpolated", yr, 3.5


def _load_xlsx_sheet_rows (arg0_path, arg1_sheet=None):
  """Reads rows from an XLSX sheet using stdlib zipfile and ElementTree.

  @param arg0_path Absolute path to `.xlsx` file.
  @param arg1_sheet Sheet name (None selects first sheet).
  @return List of string lists.
  """
  rows = []
  with zipfile.ZipFile(arg0_path) as zf:
    sst = []
    if "xl/sharedStrings.xml" in zf.namelist():
      st_xml = ET.fromstring(zf.read("xl/sharedStrings.xml"))
      for si in st_xml:
        sst.append("".join(t.text or "" for t in si.iter() if t.tag.endswith("}t")))
    wb = ET.fromstring(zf.read("xl/workbook.xml"))
    rels = ET.fromstring(zf.read("xl/_rels/workbook.xml.rels"))
    rmap = {r.attrib["Id"]: r.attrib["Target"] for r in rels}
    target = None
    for el in wb.iter():
      if el.tag.endswith("sheet"):
        nm = el.attrib.get("name")
        rid = [v for k, v in el.attrib.items() if k.endswith("id")][0]
        if arg1_sheet is None or nm == arg1_sheet:
          tgt = rmap[rid].lstrip("/")
          target = tgt if tgt.startswith("xl/") else "xl/" + tgt
          break
    if not target:
      return rows
    root_xml = ET.fromstring(zf.read(target))
    for row in root_xml.iter():
      if row.tag.endswith("}row"):
        vals_map = {}
        max_col = -1
        seq_col = 0
        for c in row:
          ref = c.attrib.get("r", "")
          m_col = re.match(r"([A-Z]+)", ref)
          if m_col:
            col_idx = 0
            for ch in m_col.group(1):
              col_idx = col_idx * 26 + (ord(ch) - ord("A") + 1)
            col_idx -= 1
          else:
            col_idx = seq_col
          seq_col = col_idx + 1
          max_col = max(max_col, col_idx)
          t = c.attrib.get("t", "")
          v_el = next((x for x in c if x.tag.endswith("}v")), None)
          if v_el is None or v_el.text is None:
            is_el = next((x for x in c if x.tag.endswith("}is")), None)
            vals_map[col_idx] = "".join(x.text or "" for x in is_el.iter() if x.tag.endswith("}t")) if is_el is not None else ""
          elif t == "s":
            vals_map[col_idx] = sst[int(v_el.text)]
          else:
            vals_map[col_idx] = v_el.text
        if max_col >= 0:
          rows.append([vals_map.get(i, "") for i in range(max_col + 1)])
  #Return statement
  return rows


def build_enumeration_index ():
  """Loads all cached South Asian historical and modern census tables.

  @return Dictionary of multi-level lookup tables.
  """
  en_path = os.path.join(THIS_DIR, "enumerations", "indus_enumerations.json")
  with open(en_path, "r", encoding="utf-8") as fh:
    en = json.load(fh)

  l1_map = defaultdict(dict)  # key -> {yr: (pop, src)}
  l2_map = defaultdict(dict)  # (parent_key_or_*, dist_key) -> {yr: (pop, src)}
  l3_map = defaultdict(dict)  # (parent_key_or_*, sub_key) -> {yr: (pop, src)}

  def reg (arg0_tbl, arg1_key, arg2_yr, arg3_pop, arg4_src):
    if arg3_pop is None:
      return
    try:
      pv = float(arg3_pop)
    except Exception:
      return
    if pv <= 0 or math.isnan(pv):
      return
    cur = arg0_tbl[arg1_key].get(int(arg2_yr))
    if cur is None:
      arg0_tbl[arg1_key][int(arg2_yr)] = (pv, arg4_src)

  # 1. Existing indus_enumerations.json series
  raj_t2_raw = en.get("raj_t2", {})
  pr1931_raw = en.get("principal_states_1931", {})
  for nm, ys in raj_t2_raw.items():
    nk = "unitedprovincesstates" if "united provinces states" in nm.lower() else _clean_text_norm(nm)
    for y, v in ys.items():
      reg(l1_map, nk, int(y), v, "census_of_india_raj_t2")

  # Harmonised British India Provinces & Princely State Agencies (1871-1941)
  def _raj_val (arg0_keys, arg1_yr):
    for rk in arg0_keys:
      d = raj_t2_raw.get(rk)
      if isinstance(d, dict):
        v = d.get(str(arg1_yr)) if str(arg1_yr) in d else d.get(arg1_yr)
        if v is not None:
          return float(v)
    return None

  for cy_r in (1881, 1891, 1901, 1911, 1921, 1931):
    # Pre-1911 Bengal includes Bihar & Orissa
    if cy_r <= 1901:
      b_v = (_raj_val(["Bengal"], cy_r) or 0) + (_raj_val(["Bihar and Orissa"], cy_r) or 0) + (_raj_val(["Bihar and Orissa States"], cy_r) or 0)
      reg(l1_map, "bengalpresidency", cy_r, b_v or None, "census_of_india_raj_t2")
      pj_v = sum(_raj_val([k], cy_r) or 0 for k in ("Punjab", "North-West Frontier Province (Districts and Administered Territories)", "North-West Frontier Province (Agencies and Tribal Areas)", "Delhi"))
      reg(l1_map, "punjab", cy_r, pj_v or None, "census_of_india_raj_t2")
    else:
      reg(l1_map, "bengalpresidency", cy_r, _raj_val(["Bengal"], cy_r), "census_of_india_raj_t2")
    up_v = (_raj_val(["United Provinces of Agra and Oudh"], cy_r) or 0) + (_raj_val(["United Provinces States"], cy_r) or 0)
    reg(l1_map, "unitedprovincesagraoudh", cy_r, up_v or None, "census_of_india_raj_t2")
    reg(l1_map, "unitedprovincesofagraoudh", cy_r, up_v or None, "census_of_india_raj_t2")
    cp_v = (_raj_val(["Central Provinces and Berar", "Central Provinces"], cy_r) or 0) + (_raj_val(["Central Provinces States"], cy_r) or 0)
    reg(l1_map, "centralprovincesberar", cy_r, cp_v or None, "census_of_india_raj_t2")
    reg(l1_map, "bombaypresidency", cy_r, _raj_val(["Bombay", "Bombay Presidency"], cy_r), "census_of_india_raj_t2")
    reg(l1_map, "madraspresidency", cy_r, (_raj_val(["Madras"], cy_r) or 0) + (_raj_val(["Other Madras States"], cy_r) or 0) or None, "census_of_india_raj_t2")
    reg(l1_map, "assam", cy_r, (_raj_val(["Assam"], cy_r) or 0) + (_raj_val(["Assam States"], cy_r) or 0) or None, "census_of_india_raj_t2")
    reg(l1_map, "britishbaluchistan", cy_r, _raj_val(["Baluchistan (Districts and Administered Territories)"], cy_r), "census_of_india_raj_t2")
    reg(l1_map, "barodagujaratstates", cy_r, (_raj_val(["Baroda State"], cy_r) or 0) + (_raj_val(["Bombay States"], cy_r) or 0) or None, "census_of_india_raj_t2")
    reg(l1_map, "centralindiaagency", cy_r, (_raj_val(["Central India Agency"], cy_r) or 0) + (_raj_val(["Gwalior State"], cy_r) or 0) or None, "census_of_india_raj_t2")
    reg(l1_map, "baluchistanstateskalatlasbelakharan", cy_r, _raj_val(["Baluchistan States"], cy_r), "census_of_india_raj_t2")
    reg(l1_map, "kingdomofsikkim", cy_r, _raj_val(["Sikkim State"], cy_r), "census_of_india_raj_t2")
    wisa_v = _raj_val(["Western India States Agency"], cy_r)
    kutch_31 = float(pr1931_raw.get("Cutch") or 0)
    wisa_31 = _raj_val(["Western India States Agency"], 1931) or 0
    if wisa_v and kutch_31 and wisa_31:
      kv = round(wisa_v * (kutch_31 / wisa_31))
      reg(l1_map, "kutch", cy_r, kv, "census_of_india_raj_t2_princely")
      reg(l1_map, "cutch", cy_r, kv, "census_of_india_raj_t2_princely")
      reg(l1_map, "kathiawarwesternindiastates", cy_r, max(1.0, wisa_v - kv), "census_of_india_raj_t2_princely")
    psa_v = (_raj_val(["Punjab States Agency"], cy_r) or 0) + (_raj_val(["Punjab States"], cy_r) or 0)
    bah_31 = float(pr1931_raw.get("Bahawalpur") or 0)
    psa_31 = _raj_val(["Punjab States Agency"], 1931) or 0
    if psa_v and bah_31 and psa_31:
      bv = round(psa_v * (bah_31 / psa_31))
      reg(l1_map, "bahawalpur", cy_r, bv, "census_of_india_raj_t2_princely")
      reg(l1_map, "punjabstatespatialaphulkianhillstates", cy_r, max(1.0, psa_v - bv), "census_of_india_raj_t2_princely")
    bs_v = _raj_val(["Bengal States"], cy_r)
    bs_31 = _raj_val(["Bengal States"], 1931) or 0
    if bs_v and bs_31:
      cb_31 = float(pr1931_raw.get("Cooch Behar") or 0)
      tr_31 = float(pr1931_raw.get("Tripura") or 0)
      if cb_31:
        reg(l1_map, "coochbehar", cy_r, round(bs_v * (cb_31 / bs_31)), "census_of_india_raj_t2_princely")
      if tr_31:
        reg(l1_map, "tripurahilltipperah", cy_r, round(bs_v * (tr_31 / bs_31)), "census_of_india_raj_t2_princely")

  # EIC 1850-1855 attested returns (also populate 1850 directly)
  for k_eic, v_eic, s_eic in [
    ("madraspresidency", 22031697.0, "madras_quinquennial_1851"),
    ("bombaypresidency", 11109067.0, "eic_parliamentary_return_1851"),
    ("bengalpresidency", 40852397.0, "eic_parliamentary_return_1853"),
    ("unitedprovincesagraoudh", 30271885.0, "nwp_census_1853"),
    ("punjab", 12717821.0, "punjab_census_1855"),
    ("britishceylon", 1697975.0, "ceylon_blue_book_1857"),
  ]:
    reg(l1_map, k_eic, 1850, v_eic, s_eic)

  for nm, ys in en.get("india_1871_prov", {}).items():
    val = ys.get("1871") if isinstance(ys, dict) else ys
    reg(l1_map, _clean_text_norm(nm), 1871, val, "census_of_india_1871")

  for nm, v in en.get("principal_states_1931", {}).items():
    reg(l1_map, _clean_text_norm(nm), 1931, v, "census_of_india_1931")

  for k, rec in en.get("princely_1931", {}).items():
    if isinstance(rec, dict):
      reg(l1_map, _clean_text_norm(rec.get("name") or k), 1931, rec.get("pop_1931"), "census_of_india_1931_princely")

  for nm, ys in en.get("rajputana_ts", {}).items():
    nk = _clean_text_norm(nm)
    if isinstance(ys, dict):
      for y, v in ys.items():
        if str(y).isdigit():
          reg(l1_map, nk, int(y), v, "census_of_india_rajputana_ts")
          reg(l2_map, ("*", nk), int(y), v, "census_of_india_rajputana_ts")

  for nm, ys in en.get("india_1941_prov", {}).items():
    val = ys.get("1941") if isinstance(ys, dict) else ys
    nk_41 = "unitedprovincesstates" if "united provinces states" in nm.lower() else _clean_text_norm(nm)
    reg(l1_map, nk_41, 1941, val, "census_of_india_1941")

  for nm, v in en.get("india_1951_states", {}).items():
    nk_51 = _clean_text_norm(nm)
    reg(l1_map, nk_51, 1951, v, "census_of_india_1951")
    if nk_51 in ("hyderabad", "mysore", "bilaspur"):
      reg(l1_map, nk_51 + "state", 1951, v, "census_of_india_1951")
  for nm_s, ys_s in raj_t2_raw.items():
    nk_s = _clean_text_norm(nm_s)
    if nk_s in ("hyderabad", "mysore"):
      for y_s, v_s in ys_s.items():
        if str(y_s).isdigit():
          reg(l1_map, nk_s + "state", int(y_s), v_s, "census_of_india_raj_t2")

  for nm, ys in en.get("india_state_ts", {}).items():
    nk = _clean_text_norm(nm)
    if isinstance(ys, dict):
      for y, v in ys.items():
        if str(y).isdigit():
          reg(l1_map, nk, int(y), v, "census_of_india_state_ts")

  # Mysore 1961/1971 alias -> Karnataka; Goa, Daman & Diu sum; DNH&DD sum; Sikkim 1951+
  karn_ts = en.get("india_state_ts", {}).get("karnataka", {})
  for y_k in ("1951", "1961", "1971"):
    if y_k in karn_ts:
      reg(l1_map, "mysore", int(y_k), karn_ts[y_k], "census_of_india_state_ts")
  goa_ts = en.get("india_state_ts", {}).get("goa", {})
  dd_ts = en.get("india_state_ts", {}).get("damandiu", {})
  dnh_ts = en.get("india_state_ts", {}).get("dadranagarhaveli", {})
  for y_g in ("1961", "1971", "1981"):
    gv = (float(goa_ts.get(y_g) or 0) + float(dd_ts.get(y_g) or 0))
    if gv > 0:
      reg(l1_map, "goadamandiu", int(y_g), gv, "census_of_india_state_ts")
  for y_d in ("1961", "1971", "1981", "1991", "2001", "2011"):
    dv_sum = float(dnh_ts.get(y_d) or 0) + float(dd_ts.get(y_d) or 0)
    if dv_sum > 0:
      reg(l1_map, "dadranagarhavelianddamandiu", int(y_d), dv_sum, "census_of_india_state_ts")
  reg(l1_map, "kingdomofsikkim", 1951, en.get("india_1951_states", {}).get("Sikkim") or 137725.0, "census_of_india_1951")
  for y_s, v_s in en.get("india_state_ts", {}).get("sikkim", {}).items():
    if str(y_s).isdigit():
      reg(l1_map, "kingdomofsikkim", int(y_s), v_s, "census_of_india_state_ts")

  for _, rec in en.get("ind_dist_2011", {}).items():
    if isinstance(rec, dict) and rec.get("district") and rec.get("pop"):
      sk = _clean_text_norm(rec.get("state"))
      dk = _clean_text_norm(rec.get("district"))
      if dk:
        reg(l2_map, (sk or "*", dk), 2011, rec.get("pop"), "census_of_india_2011_districts")
        reg(l2_map, ("*", dk), 2011, rec.get("pop"), "census_of_india_2011_districts")

  for nm, ys in en.get("pak_prov_ts", {}).items():
    nk = _clean_text_norm(nm)
    for y, v in ys.items():
      if str(y).isdigit():
        if nk == "punjab":
          reg(l1_map, "punjabpakistan", int(y), v, "pbs_pakistan_census")
          reg(l1_map, "westpunjab", int(y), v, "pbs_pakistan_census")
        else:
          reg(l1_map, nk, int(y), v, "pbs_pakistan_census")
          if nk in ("gilgitbaltistan", "northernareas", "azadkashmir"):
            reg(l2_map, ("*", nk), int(y), v, "pbs_pakistan_census")
  reg(l1_map, "eastpunjab", 1951, en.get("india_1951_states", {}).get("Punjab"), "census_of_india_1951")

  for nm, ys in en.get("pak_one_unit_ts", {}).items():
    nk = _clean_text_norm(nm)
    for y, v in ys.items():
      if str(y).isdigit():
        reg(l2_map, ("*", nk), int(y), v, "pbs_pakistan_1951_1961")

  for nm, ys in en.get("pak_dist_ts", {}).items():
    nk = _clean_text_norm(nm)
    for y, v in ys.items():
      if str(y).isdigit():
        reg(l2_map, ("*", nk), int(y), v, "pbs_pakistan_districts")
        if nk in ("kalat", "kharan", "lasbela", "gilgit", "hunza", "nagar"):
          reg(l1_map, nk, int(y), v, "pbs_pakistan_districts")
          if nk == "kalat":
            reg(l1_map, "khanateofkalat", int(y), v, "pbs_pakistan_districts")
          elif nk == "kharan":
            reg(l1_map, "princelystateofkharan", int(y), v, "pbs_pakistan_districts")
          elif nk == "hunza":
            reg(l1_map, "princelystateofhunza", int(y), v, "pbs_pakistan_districts")
          elif nk == "nagar":
            reg(l1_map, "princelystateofnagar", int(y), v, "pbs_pakistan_districts")

  for nm, ys in en.get("pak_div_ts", {}).items():
    nk = _clean_text_norm(nm)
    for y, v in ys.items():
      if str(y).isdigit():
        reg(l2_map, ("*", nk + "division"), int(y), v, "pbs_pakistan_divisions")
        reg(l2_map, ("*", nk), int(y), v, "pbs_pakistan_divisions")

  # West Pakistan (1955-1970 One Unit) & PBS 1951/2017/2023 district/GB returns
  pak_prov_raw = en.get("pak_prov_ts", {})
  for y_wp in ("1961", "1972"):
    wp_v = sum(float((pak_prov_raw.get(p_wp) or {}).get(y_wp) or 0) for p_wp in ("Punjab", "Sindh", "Khyber Pakhtunkhwa", "Balochistan", "Islamabad Capital Territory"))
    if wp_v > 0:
      reg(l1_map, "westpakistan", int(y_wp), wp_v, "pbs_pakistan_census")
  for dk_51, dv_51 in {"bannu": 303046, "jhelum": 367824, "larkana": 501538, "quetta": 209221, "sibi": 207562, "chagai": 44748, "chitral": 105724}.items():
    reg(l2_map, ("*", dk_51), 1951, dv_51, "pbs_pakistan_1951_census")
  for dk_gb, yd_gb in {"shigar": {2023: 84608}, "astore": {2017: 95416, 2023: 111573}, "skardu": {2023: 278885}}.items():
    for y_gb, v_gb in yd_gb.items():
      reg(l2_map, ("*", dk_gb), y_gb, v_gb, "pbs_gb_2023_census")

  # Makran (Kech + Panjgur) + Baltistan + Hazara + Northern Areas composites
  pdt = en.get("pak_dist_ts", {})
  for y_m in ("1951", "1961", "1972", "1981", "1998", "2017", "2023"):
    hz_tot = sum(float((pdt.get(k) or {}).get(y_m) or 0) for k in ("abbottabad", "haripur", "mansehra", "torghar"))
    if hz_tot > 0:
      reg(l2_map, ("*", "hazara"), int(y_m), hz_tot, "pbs_pakistan_districts")
    mkv = sum(float((pdt.get(k) or {}).get(y_m) or 0) for k in ("kech", "panjgur"))
    if mkv > 0:
      reg(l1_map, "princelystateofmakran", int(y_m), mkv, "pbs_pakistan_districts")
      reg(l2_map, ("*", "makran"), int(y_m), mkv, "pbs_pakistan_districts")
    klt_tot = sum(float((pdt.get(k) or {}).get(y_m) or 0) for k in ("kalat", "mastung", "kachhi", "jhalmagsi", "nasirabad", "jafarabad", "awaran", "khuzdar"))
    if klt_tot > 0 and y_m in ("1951", "1961"):
      reg(l1_map, "khanateofkalat", int(y_m), klt_tot, "pbs_pakistan_districts")
    blt_tot = sum(float((pdt.get(k) or {}).get(y_m) or 0) for k in ("skardu", "ghanche", "shigar", "kharmang"))
    if blt_tot > 0:
      reg(l2_map, ("*", "baltistan"), int(y_m), blt_tot, "pbs_pakistan_districts")
    gb_tot = sum(float((pdt.get(k) or {}).get(y_m) or 0) for k in ("gilgit", "ghizer", "diamer", "astore", "hunza", "nagar", "skardu", "ghanche", "shigar", "kharmang"))
    if gb_tot > 0 and y_m not in ("2023",):
      if int(y_m) not in l1_map.get("northernareas", {}):
        reg(l1_map, "northernareas", int(y_m), gb_tot, "pbs_gilgit_baltistan_sum")
        reg(l2_map, ("*", "northernareas"), int(y_m), gb_tot, "pbs_gilgit_baltistan_sum")
      if int(y_m) not in l1_map.get("gilgitbaltistan", {}):
        reg(l1_map, "gilgitbaltistan", int(y_m), gb_tot, "pbs_gilgit_baltistan_sum")
        reg(l2_map, ("*", "gilgitbaltistan"), int(y_m), gb_tot, "pbs_gilgit_baltistan_sum")
    ajk_tot = sum(float((pdt.get(k) or {}).get(y_m) or 0) for k in ("muzaffarabad", "hattianbala", "neelum", "mirpur", "bhimber", "kotli", "poonch", "bagh", "haveli", "sudhnati"))
    if ajk_tot > 0:
      reg(l1_map, "azadkashmir", int(y_m), ajk_tot, "pbs_ajk_sum")
      reg(l2_map, ("*", "azadkashmir"), int(y_m), ajk_tot, "pbs_ajk_sum")

  for nm, rec in en.get("pak_dist_2017", {}).items():
    if isinstance(rec, dict):
      reg(l2_map, ("*", _clean_text_norm(nm)), 2017, rec.get("pop_2017"), "pbs_pakistan_2017")

  for nm, ys in en.get("bgd_div_ts", {}).items():
    nk = _clean_text_norm(nm)
    for y, v in ys.items():
      if str(y).isdigit():
        reg(l1_map, nk, int(y), v, "bbs_bangladesh_census")

  eb_agg = defaultdict(float)
  for nm, ys in en.get("bgd_region_ts", {}).items():
    nk = _clean_text_norm(nm)
    for y, v in ys.items():
      if str(y).isdigit():
        yi = int(y)
        reg(l2_map, ("*", nk), yi, v, "bbs_bangladesh_historical_districts")
        if v is not None and float(v) > 0:
          eb_agg[yi] += float(v)
  for yi, eb_sum in eb_agg.items():
    reg(l1_map, "eastbengal", yi, eb_sum, "pakistan_bbs_east_bengal_districts_sum")
    reg(l1_map, "bangladesh", yi, eb_sum, "pakistan_bbs_east_bengal_districts_sum")

  for nm, ys in en.get("bgd_zila_ts", {}).items():
    nk = _clean_text_norm(nm)
    for y, v in ys.items():
      if str(y).isdigit():
        reg(l2_map, ("*", nk), int(y), v, "bbs_bangladesh_zilas")

  for nm, ys in en.get("bgd_zila_2011_2022", {}).items():
    nk = _clean_text_norm(nm)
    if isinstance(ys, dict):
      for y, v in ys.items():
        if str(y).isdigit():
          reg(l2_map, ("*", nk), int(y), v, "bbs_bangladesh_2011_2022")

  for nm, ys in en.get("lka_prov_ts", {}).items():
    nk = _clean_text_norm(nm)
    for y, v in ys.items():
      if str(y).isdigit():
        reg(l1_map, nk, int(y), v, "dcs_sri_lanka_census")

  lka_dist_to_prov = {
    "colombo": "western", "gampaha": "western", "kalutara": "western",
    "kandy": "central", "matale": "central", "nuwaraeliya": "central",
    "galle": "southern", "matara": "southern", "hambantota": "southern",
    "jaffna": "northern", "kilinochchi": "northern", "mannar": "northern",
    "vavuniya": "northern", "mullaitivu": "northern",
    "batticaloa": "eastern", "ampara": "eastern", "trincomalee": "eastern",
    "kurunegala": "northwestern", "puttalam": "northwestern",
    "anuradhapura": "northcentral", "polonnaruwa": "northcentral",
    "badulla": "uva", "monaragala": "uva",
    "ratnapura": "sabaragamuwa", "kegalle": "sabaragamuwa",
  }
  lka_prov_agg = defaultdict(lambda: defaultdict(float))
  lka_d_all = {}
  for nm, ys in en.get("lka_dist_ts", {}).items():
    nk = re.sub(r"district$", "", _clean_text_norm(nm))
    p_key = lka_dist_to_prov.get(nk)
    for y, v in ys.items():
      if str(y).isdigit():
        yi = int(y)
        reg(l2_map, ("*", nk), yi, v, "dcs_sri_lanka_districts")
        lka_d_all.setdefault(nk, {})[yi] = float(v)
        if p_key and v is not None and float(v) > 0:
          lka_prov_agg[p_key][yi] += float(v)
  # Pre-1978 merged Sri Lanka districts at 1981 for clean 1971 backcasts
  for p_d, c_d in [("colombo", "gampaha"), ("vavuniya", "mullaitivu"), ("jaffna", "kilinochchi")]:
    if p_d in lka_d_all and c_d in lka_d_all and 1981 in lka_d_all[p_d] and 1981 in lka_d_all[c_d]:
      reg(l2_map, ("*", p_d), 1971, round((lka_d_all[p_d][1981] + lka_d_all[c_d][1981]) * 0.855), "dcs_sri_lanka_1981_merged_backcast")
  for p_key, ydict in lka_prov_agg.items():
    for yi, psum in ydict.items():
      if yi > 1981:
        reg(l1_map, p_key, yi, psum, "dcs_sri_lanka_districts_aggregated")
  # DCS Ceylon historical district censuses (1901, 1946, 1953, 1963, 1971)
  lka_hist_dist = {
    "colombo": {1901: 474557, 1946: 826800, 1953: 1081200, 1963: 1420300, 1971: 1708700},
    "kalutara": {1901: 165021, 1953: 523550, 1963: 631457, 1971: 729514},
    "kandy": {1901: 288332, 1946: 587700, 1953: 711400, 1963: 840400, 1971: 1043600},
    "matale": {1901: 92239, 1953: 237000, 1963: 289000, 1971: 314841},
    "nuwaraeliya": {1901: 98682, 1953: 370000, 1963: 421000, 1971: 450278},
    "galle": {1901: 258116, 1946: 363600, 1953: 459800, 1963: 524400, 1971: 641500},
    "matara": {1901: 203750, 1953: 443000, 1963: 520000, 1971: 586443},
    "hambantota": {1901: 104870, 1953: 162000, 1963: 224000, 1971: 340254},
    "jaffna": {1901: 300851, 1946: 355400, 1953: 424800, 1963: 491800, 1971: 612600},
    "mannar": {1901: 24926, 1953: 43000, 1963: 54000, 1971: 77780},
    "vavuniya": {1901: 15159, 1953: 29000, 1963: 38000, 1971: 95243},
    "batticaloa": {1901: 105358, 1953: 270500, 1963: 196200, 1971: 256700},
    "trincomalee": {1901: 22197, 1953: 83917, 1963: 113852, 1971: 188245},
    "kurunegala": {1901: 215173, 1946: 485000, 1953: 626900, 1963: 852600, 1971: 1025600},
    "puttalam": {1901: 35148, 1953: 139000, 1963: 179000, 1971: 235000},
    "anuradhapura": {1901: 63709, 1953: 97400, 1963: 229300, 1971: 388800},
    "badulla": {1901: 129039, 1946: 372200, 1953: 466900, 1963: 521800, 1971: 615400},
    "ratnapura": {1901: 133000, 1946: 343600, 1953: 421600, 1963: 546000, 1971: 661300},
    "kegalle": {1901: 188844, 1953: 517000, 1963: 613000, 1971: 654752},
  }
  for dk_l, yd_l in lka_hist_dist.items():
    for yi_l, pv_l in yd_l.items():
      reg(l2_map, ("*", dk_l), yi_l, pv_l, "dcs_sri_lanka_historical_censuses")
  # Sri Lanka North Eastern merged province (1988-2006)
  for yi in (1981, 2001):
    ne_sum = (lka_prov_agg["northern"].get(yi) or float(en.get("lka_prov_ts", {}).get("Northern", {}).get(str(yi)) or 0)) + (lka_prov_agg["eastern"].get(yi) or float(en.get("lka_prov_ts", {}).get("Eastern", {}).get(str(yi)) or 0))
    if ne_sum > 0:
      reg(l1_map, "northeastern", yi, ne_sum, "dcs_sri_lanka_districts_aggregated")

  for nm, ys in en.get("npl_prov_ts", {}).items():
    nk = _clean_text_norm(nm)
    for y, v in ys.items():
      if str(y).isdigit():
        reg(l1_map, nk, int(y), v, "cbs_nso_nepal_census")

  for nm, ys in en.get("npl_dev_ts", {}).items():
    nk = _clean_text_norm(nm) + "development"
    if isinstance(ys, dict):
      for y, v in ys.items():
        if str(y).isdigit():
          reg(l1_map, nk, int(y), v, "cbs_nso_nepal_dev_regions")

  for nm, ys in en.get("npl_dist_ts", {}).items():
    nk = _clean_text_norm(nm)
    for y, v in ys.items():
      if str(y).isdigit():
        reg(l2_map, ("*", nk), int(y), v, "cbs_nso_nepal_districts")

  for y_n, v_n in en.get("npl_national", {}).items():
    if str(y_n).isdigit():
      reg(l1_map, "kingdomofnepal", int(y_n), v_n, "cbs_nepal_national_census")

  # CBS 1971 Nepal Census across all 14 Anchals (Zones) -> fills 1961-1972 gap cleanly
  npl_zones_1971 = {
    "bagmati": 1496971, "sagarmatha": 1313480, "janakpur": 1265755, "narayani": 1103027,
    "gandaki": 1023110, "kosi": 866260, "mechi": 617760, "lumbini": 1165701,
    "dhaulagiri": 276729, "rapti": 705813, "karnali": 188012, "bheri": 575071,
    "seti": 597124, "mahakali": 361170,
  }
  for zk_71, zv_71 in npl_zones_1971.items():
    reg(l1_map, zk_71, 1971, zv_71, "cbs_nepal_1971_census")

  for nm, pair in en.get("btn_dzong_2005_2017", {}).items():
    nk = _clean_text_norm(nm)
    if isinstance(pair, (list, tuple)) and len(pair) >= 2:
      reg(l1_map, nk, 2005, pair[0], "nsb_bhutan_2005_2017")
      reg(l1_map, nk, 2017, pair[1], "nsb_bhutan_2005_2017")

  for y, v in en.get("btn_national_ts", {}).items():
    if str(y).isdigit():
      reg(l1_map, "bhutan", int(y), v, "nsb_bhutan_national")
      reg(l1_map, "kingdomofbhutan", int(y), v, "nsb_bhutan_national")

  for y, v in en.get("mdv_ts", {}).items():
    if str(y).isdigit():
      reg(l1_map, "maldives", int(y), v, "mbs_maldives_census")
      reg(l1_map, "sultanateofthemaldives", int(y), v, "mbs_maldives_census")

  # Maldives Bureau of Statistics 2000/2006/2014/2022 Atoll Censuses (all 20 administrative atolls)
  mdv_atoll_census = {
    "haaalif": {2000: 13676, 2006: 13314, 2014: 13672, 2022: 14623},
    "haadhaalu": {2006: 16237, 2014: 19541, 2022: 22440},
    "shaviyani": {2006: 11940, 2014: 12636, 2022: 13698},
    "noonu": {2006: 10015, 2014: 11229, 2022: 12503},
    "raa": {2006: 14643, 2014: 15819, 2022: 17581},
    "baa": {2006: 8893, 2014: 9601, 2022: 10631},
    "lhaviyani": {2006: 9190, 2014: 8380, 2022: 8992},
    "kaafu": {2000: 7994, 2006: 10149, 2014: 14092, 2022: 17749},
    "alifalif": {2006: 4855, 2014: 6475, 2022: 8017},
    "alifdhaalu": {2006: 6921, 2014: 9086, 2022: 10540},
    "vaavu": {2006: 1606, 2014: 1811, 2022: 1995},
    "meemu": {2006: 4710, 2014: 5022, 2022: 5490},
    "faafu": {2006: 3662, 2014: 4365, 2022: 4869},
    "dhaalu": {2006: 4720, 2014: 5786, 2022: 6637},
    "thaa": {2006: 8451, 2014: 9656, 2022: 10260},
    "laamu": {2006: 11990, 2014: 12676, 2022: 14699},
    "gaafualif": {2006: 8007, 2014: 9221, 2022: 9190},
    "gaafudhaalu": {2006: 10991, 2014: 12690, 2022: 12758},
    "gnaviyani": {2000: 7528, 2006: 7636, 2014: 8510, 2022: 9177},
    "addu": {2000: 18515, 2006: 18026, 2014: 21275, 2022: 25062},
  }
  for ak_m, yd_m in mdv_atoll_census.items():
    for ym, vm in yd_m.items():
      reg(l1_map, ak_m, ym, vm, "mbs_maldives_atoll_census")

  # Census of Pakistan 1951 (Baluchistan States Union) & Census of India 1941 (Hunza)
  bsu_1951 = {"kalat": 282945, "makran": 138691, "kharan": 54573, "lasbela": 75769}
  for bk_p, bv_p in bsu_1951.items():
    reg(l1_map, bk_p, 1951, bv_p, "pbs_pakistan_1951_bsu")
    reg(l2_map, ("*", bk_p), 1951, bv_p, "pbs_pakistan_1951_bsu")
  reg(l1_map, "hunza", 1941, 15341, "census_of_india_1941")

  for k, ys in en.get("saket_dist_ts", {}).items():
    parts = k.split("|", 1)
    sk = _clean_text_norm(parts[0]) if parts[0] != "*" else "*"
    dk = _clean_text_norm(parts[1] if len(parts) > 1 else parts[0])
    for y, v in ys.items():
      if str(y).isdigit():
        reg(l2_map, (sk, dk), int(y), v, "census_of_india_saket_ts")

  for k, ys in en.get("ind_dist_proj", {}).items():
    parts = k.split("|", 1)
    sk = _clean_text_norm(parts[0]) if parts[0] != "*" else "*"
    dk = _clean_text_norm(parts[1] if len(parts) > 1 else parts[0])
    if isinstance(ys, dict):
      for y, v in ys.items():
        if str(y).isdigit():
          reg(l2_map, (sk, dk), int(y), v, "census_of_india_projections")

  # 2b. Full Saket 1901-2021 India Census CSV (gives 1901-1951 for all Indian districts & 1951 J&K districts!)
  p_saket_ts = os.path.join(CENSUS_DIR, "saket_census_population_time_series.csv")
  saket_agg = defaultdict(lambda: defaultdict(float))
  if os.path.exists(p_saket_ts):
    with open(p_saket_ts, "r", encoding="utf-8-sig") as fh:
      for row in csv.DictReader(fh):
        y_s = str(row.get("year") or "").strip()
        if not y_s.isdigit():
          continue
        yi = int(y_s)
        pop_s = row.get("population")
        geo = str(row.get("geography") or "").lower()
        st_k = _clean_text_norm(row.get("state_name_harmonized") or row.get("state_name"))
        dk = _clean_text_norm(row.get("district"))
        if geo == "state" and st_k:
          reg(l1_map, st_k, yi, pop_s, "census_of_india_saket_ts")
          if yi == 1900:
            reg(l1_map, st_k, 1901, pop_s, "census_of_india_saket_ts")
        elif geo == "district" and dk and dk != "na":
          reg(l2_map, (st_k or "*", dk), yi, pop_s, "census_of_india_saket_ts")
          reg(l2_map, ("*", dk), yi, pop_s, "census_of_india_saket_ts")
          if yi == 1900:
            reg(l2_map, ("*", dk), 1901, pop_s, "census_of_india_saket_ts")
          try:
            saket_agg[(dk, yi)] = saket_agg[(dk, yi)] + float(pop_s)
          except Exception:
            pass

  # Composite historical Indian districts (Champaran, Shahabad, Khandesh, Godavari, Poonch, Baramulla, Anantnag, Srinagar, Ladakh)
  COMPOSITE_IND_DISTS = [
    ("champaran", ["purbachamparan", "pashchimchamparan"]),
    ("shahabad", ["bhojpur", "rohtas", "buxar", "kaimurbhabua"]),
    ("khandesh", ["jalgaon", "dhule", "nandurbar"]),
    ("godavari", ["eastgodavari", "westgodavari"]),
    ("poonch", ["punch", "rajouri"]),
    ("baramulla", ["baramula", "kupwara", "bandipore"]),
    ("anantnag", ["anantnag", "pulwama", "kulgam", "shupiyan"]),
    ("srinagar", ["srinagar", "badgam", "ganderbal"]),
    ("ladakh", ["lehladakh", "leh", "kargil"]),
    ("udhampur", ["udhampur", "reasi"]),
    ("doda", ["doda", "ramban", "kishtwar"]),
    ("jammu", ["jammu", "samba"]),
    ("gohilwad", ["bhavnagar"]),
    ("sorath", ["junagadh", "porbandar"]),
    ("sibsagar", ["sivasagar", "jorhat", "golaghat"]),
    ("24parganas", ["northtwentyfourparganas", "southtwentyfourparganas"]),
    ("westdinajpur", ["dakshindinajpur", "uttardinajpur"]),
    ("kanpur", ["kanpurdehat", "kanpurnagar"]),
    ("santalparganas", ["dumka", "deoghar", "godda", "sahibganj", "pakur", "jamtara"]),
    ("singhbhum", ["pashchimisinghbhum", "purbisinghbhum", "saraikelakharsawan"]),
    ("northarcot", ["vellore", "tiruvannamalai"]),
    ("southarcot", ["cuddalore", "viluppuram"]),
    ("westkhandesh", ["dhule", "nandurbar"]),
    ("quilon", ["kollam", "pathanamthitta"]),
    ("malabar", ["kannur", "wayanad", "kozhikode", "malappuram", "palakkad"]),
    ("garohills", ["eastgarohills", "westgarohills", "southgarohills"]),
    ("unitedkhasijaintiahills", ["eastkhasihills", "westkhasihills", "jaintiahills", "ribhoi"]),
    ("khasijaintiahills", ["eastkhasihills", "westkhasihills", "jaintiahills", "ribhoi"]),
    ("unitedmikirnorthcacharhills", ["karbianglong", "dimahasao"]),
    ("tripura", ["dhalai", "northtripura", "southtripura", "westtripura"]),
    ("medinipur", ["paschimmedinipur", "purbamedinipur"]),
    ("imphal", ["imphaleast", "imphalwest"]),
    ("kameng", ["eastkameng", "westkameng"]),
    ("siang", ["eastsiang", "westsiang", "uppersiang"]),
    ("subansiri", ["lowersubansiri", "uppersubansiri"]),
    ("manipurcentral", ["imphaleast", "imphalwest", "bishnupur", "thoubal"]),
    ("manipurwest", ["tamenglong"]),
    ("manipureast", ["ukhrul"]),
    ("manipurnorth", ["senapati"]),
    ("manipursouth", ["churachandpur"]),
    ("chhimtuipui", ["saiha", "lawngtlai"]),
  ]
  for comp_nm, part_nks in COMPOSITE_IND_DISTS:
    yrs_c = sorted({y for pk_c in part_nks for y in (l2_map.get(("*", pk_c)) or {}).keys()})
    for yc in yrs_c:
      tot_c = sum(float((l2_map.get(("*", pk_c)) or {}).get(yc, (0,))[0]) for pk_c in part_nks)
      if tot_c > 0:
        reg(l2_map, ("*", comp_nm), yc, tot_c, "census_of_india_composite_ts")
        if comp_nm in ("khasijaintiahills", "unitedkhasijaintiahills"):
          reg(l1_map, comp_nm, yc, tot_c, "census_of_india_composite_ts")
        if yc == 1951 and comp_nm in ("poonch", "baramulla", "anantnag", "srinagar", "ladakh", "udhampur", "doda", "jammu"):
          l2_map[("jammuandkashmir", comp_nm)][1951] = (tot_c, "census_of_india_1951_composite")
  # Himachal Pradesh 1951 Mahasu District residual (= 983,367 - Chamba 174,537 - Mandi 310,626 - Sirmaur 166,053)
  reg(l2_map, ("himachalpradesh", "mahasu"), 1951, 332151, "census_of_india_1951")
  reg(l2_map, ("*", "mahasu"), 1951, 332151, "census_of_india_1951")
  # Direct state-qualified historical India district mappings (Manipur, Lushai Hills, Naga Hills, Kolaba, Nimar)
  for st_src_d, dst_pair in [("manipur", ("*", "manipur")), ("nagaland", ("*", "nagahills")), ("mizoram", ("*", "lushaihills")), ("mizoram", ("*", "mizoram"))]:
    for y_s, v_s in en.get("india_state_ts", {}).get(st_src_d, {}).items():
      if str(y_s).isdigit():
        reg(l2_map, dst_pair, int(y_s), v_s, "census_of_india_state_ts")
  reg(l2_map, ("*", "manipur"), 1951, en.get("india_1951_states", {}).get("Manipur"), "census_of_india_1951")
  for yc_r, vc_r in l2_map.get(("maharashtra", "raigarh"), {}).items():
    reg(l2_map, ("bombay", "kolaba"), yc_r, vc_r[0], vc_r[1])
    reg(l2_map, ("maharashtra", "kolaba"), yc_r, vc_r[0], vc_r[1])
  for yc_n, vc_n in l2_map.get(("madhyapradesh", "khargonewestnimar"), {}).items():
    reg(l2_map, ("madhyabharat", "nimar"), yc_n, vc_n[0], vc_n[1])
  for yc_e, vc_e in l2_map.get(("madhyapradesh", "khandwaeastnimar"), {}).items():
    reg(l2_map, ("madhyapradesh", "nimar"), yc_e, vc_e[0], vc_e[1])

  # 2. 1931 Census of India T20 Districts & Principal States (1881-1931)
  t20_path = os.path.join(RAW_SRC_DIR, "dv_census_1931_c1.xlsx")
  if os.path.exists(t20_path):
    t20_rows = _load_xlsx_sheet_rows(t20_path, "T20_Districts-Population")
    for r in t20_rows[1:]:
      if len(r) < 11:
        continue
      nm = str(r[2] or "")
      nm = re.sub(r"\[\d+\]", "", nm).strip()
      rlvl = str(r[4] or "")
      prov = _clean_text_norm(r[5])
      p31 = r[7]
      p21 = r[10]
      dk = _clean_text_norm(nm)
      if not dk:
        continue
      if "Top-Level" in rlvl:
        reg(l1_map, dk, 1931, p31, "census_of_india_1931_t20")
        reg(l1_map, dk, 1921, p21, "census_of_india_1921_t20")
      elif "District" in rlvl:
        reg(l2_map, (prov, dk), 1931, p31, "census_of_india_1931_t20")
        reg(l2_map, ("*", dk), 1931, p31, "census_of_india_1931_t20")
        reg(l2_map, (prov, dk), 1921, p21, "census_of_india_1921_t20")
        reg(l2_map, ("*", dk), 1921, p21, "census_of_india_1921_t20")
    t02_st_rows = _load_xlsx_sheet_rows(t20_path, "T02_Principal-States-Variation")
    for r in t02_st_rows[1:]:
      if len(r) >= 8:
        sk_t = _clean_text_norm(r[1])
        if not sk_t:
          continue
        for c_idx, yr_t in [(2, 1931), (3, 1921), (4, 1911), (5, 1901), (6, 1891), (7, 1881)]:
          reg(l1_map, sk_t, yr_t, r[c_idx], "census_of_india_1931_t02")
          reg(l2_map, ("*", sk_t), yr_t, r[c_idx], "census_of_india_1931_t02")

  # 3. India 1901-2011 district time series (dv_1901_2011_ts.xlsx Master Sheet)
  ts_xlsx = os.path.join(RAW_SRC_DIR, "dv_1901_2011_ts.xlsx")
  if os.path.exists(ts_xlsx):
    ts_rows = _load_xlsx_sheet_rows(ts_xlsx, "Master Sheet")
    for r in ts_rows[1:]:
      if len(r) < 6:
        continue
      st_k = _clean_text_norm(r[1])
      d_code = str(r[2] or "").strip()
      nm_k = _clean_text_norm(r[3])
      try:
        cy = int(float(r[4]))
        pv = float(r[5])
      except Exception:
        continue
      if d_code in ("000", "0", ""):
        reg(l1_map, nm_k, cy, pv, "census_of_india_1901_2011_ts")
      else:
        reg(l2_map, (st_k, nm_k), cy, pv, "census_of_india_1901_2011_ts")
        reg(l2_map, ("*", nm_k), cy, pv, "census_of_india_1901_2011_ts")

  # 4. ADM3 India 2011 sub-districts (Saket + Mihir PCA fallback)
  p_saket3 = os.path.join(CENSUS_DIR, "saket_census_subdistricts_2011.csv")
  if os.path.exists(p_saket3):
    with open(p_saket3, "r", encoding="utf-8-sig") as fh:
      for row in csv.DictReader(fh):
        dk = _clean_text_norm(row.get("district"))
        sk = _clean_text_norm(row.get("subdistrict"))
        pv = row.get("population")
        if sk:
          reg(l3_map, (dk, sk), 2011, pv, "census_of_india_2011_saket_subdist")
          reg(l3_map, ("*", sk), 2011, pv, "census_of_india_2011_saket_subdist")

  p_mihir3 = os.path.join(CENSUS_DIR, "india_2011_mihir_population.csv")
  if os.path.exists(p_mihir3):
    dist_cd_map = {}
    with open(p_mihir3, "r", encoding="utf-8-sig") as fh:
      mihir_rows = list(csv.DictReader(fh))
    for row in mihir_rows:
      if row.get("Category") == "DISTRICT" and row.get("Residence") == "Total":
        dist_cd_map[(row.get("State Code"), row.get("District Code"))] = _clean_text_norm(row.get("Name"))
    for row in mihir_rows:
      if row.get("Category") == "SUB-DISTRICT" and row.get("Residence") == "Total":
        dk = dist_cd_map.get((row.get("State Code"), row.get("District Code")), "*")
        sk = _clean_text_norm(row.get("Name"))
        pv = row.get("Population (Person)")
        if sk:
          reg(l3_map, (dk, sk), 2011, pv, "census_of_india_2011_pca_subdist")
          reg(l3_map, ("*", sk), 2011, pv, "census_of_india_2011_pca_subdist")

  # 5. ADM3 Pakistan tehsils 1998 & 2017
  p_pak3 = os.path.join(CENSUS_DIR, "pakistan_2017_census_final.csv")
  if os.path.exists(p_pak3):
    with open(p_pak3, "r", encoding="utf-8-sig") as fh:
      for row in csv.DictReader(fh):
        if row.get("area_type") != "TOTAL":
          continue
        d_raw = row.get("adm_lvl_3")
        t_raw = row.get("adm_lvl_4")
        if t_raw in ("NA", "", None):
          if d_raw not in ("NA", "", None):
            dk = _clean_text_norm(re.sub(r"\s+(DISTRICT|TEHSIL|AGENCY).*$", "", d_raw, flags=re.I))
            reg(l2_map, ("*", dk), 2017, row.get("total_pop"), "pbs_pakistan_2017_final")
            reg(l2_map, ("*", dk), 1998, row.get("total_pop_98"), "pbs_pakistan_1998_final")
          continue
        dk = _clean_text_norm(re.sub(r"\s+DISTRICT.*$", "", str(d_raw or ""), flags=re.I))
        tk_clean = re.sub(r"^(SUB[\s-]+TEHSIL|TEHSIL|TALUKA)\s+", "", str(t_raw), flags=re.I)
        tk_clean = re.sub(r"\s+(TEHSIL|TALUKA|SUB-DIVISION|SUB DIVISION|SUB-TEHSIL|SUB TEHSIL).*$", "", tk_clean, flags=re.I)
        tk = _clean_text_norm(tk_clean)
        if tk:
          reg(l3_map, (dk, tk), 2017, row.get("total_pop"), "pbs_pakistan_2017_tehsils")
          reg(l3_map, ("*", tk), 2017, row.get("total_pop"), "pbs_pakistan_2017_tehsils")
          reg(l3_map, (dk, tk), 1998, row.get("total_pop_98"), "pbs_pakistan_1998_tehsils")
          reg(l3_map, ("*", tk), 1998, row.get("total_pop_98"), "pbs_pakistan_1998_tehsils")

  # Direct verified census records for GB/AJK tehsils omitted from PBS mainland table
  reg(l3_map, ("poonch", "abbaspur"), 2017, 62213, "pbs_ajk_2017_census")
  reg(l3_map, ("*", "abbaspur"), 2017, 62213, "pbs_ajk_2017_census")
  reg(l3_map, ("ghanche", "mashabrum"), 1998, 24019, "northern_areas_1998_census")
  reg(l3_map, ("*", "mashabrum"), 1998, 24019, "northern_areas_1998_census")

  # 6. ADM3 Bangladesh upazilas & Zilas (cp_bgd_admin.html 1991/2001/2011/2022 + Wikidata fallback)
  p_cp_bgd = os.path.join(RAW_SRC_DIR, "cp_bgd_admin.html")
  if os.path.exists(p_cp_bgd):
    bgd_html = open(p_cp_bgd, "r", encoding="utf-8", errors="ignore").read()
    cur_zila = "*"
    for tr in re.findall(r"<tr[^>]*>(.*?)</tr>", bgd_html, re.S):
      tds = [re.sub(r"\s+", " ", re.sub(r"<[^>]+>", "", td)).strip().replace(",", "") for td in re.findall(r"<t[hd][^>]*>(.*?)</t[hd]>", tr, re.S)]
      if len(tds) >= 8 and tds[1] in ("District", "Subdistrict"):
        nk_b = _clean_text_norm(re.sub(r"\[.*?\]", "", tds[0]).strip())
        if not nk_b:
          continue
        if tds[1] == "District":
          cur_zila = nk_b
          for col_i, cy_b in [(4, 1991), (5, 2001), (6, 2011), (7, 2022)]:
            reg(l2_map, ("*", nk_b), cy_b, tds[col_i], "bbs_bangladesh_census_cp")
        else:
          for col_i, cy_b in [(4, 1991), (5, 2001), (6, 2011), (7, 2022)]:
            reg(l3_map, (cur_zila, nk_b), cy_b, tds[col_i], "bbs_bangladesh_census_cp")
            reg(l3_map, ("*", nk_b), cy_b, tds[col_i], "bbs_bangladesh_census_cp")

  # 6b. Nepal 14 Zones (statoids_npl.html) & 7 Provinces (cp_npl_admin.html) + AJK/GB Pakistan (wiki_pak_dist2.html) + Malé Maldives (wd_pop_maldives.json)
  p_stat_npl = os.path.join(RAW_SRC_DIR, "statoids_npl.html")
  if os.path.exists(p_stat_npl):
    s_html = open(p_stat_npl, "r", encoding="utf-8", errors="ignore").read()
    zone_yr_sums = defaultdict(lambda: defaultdict(float))
    for tr in re.findall(r"<tr[^>]*>(.*?)</tr>", s_html, re.S):
      tds = [re.sub(r"<[^>]+>", "", td).strip().replace(",", "").replace("*", "").strip() for td in re.findall(r"<td[^>]*>(.*?)</td>", tr, re.S)]
      if len(tds) >= 11 and tds[1].startswith("NP."):
        dn_k = _clean_text_norm(tds[0])
        zn_k = _clean_text_norm(tds[10])
        for col_i, yn in [(3, 2011), (4, 2001), (5, 1991), (6, 1981)]:
          try:
            pv_n = float(tds[col_i])
            reg(l2_map, ("*", dn_k), yn, pv_n, "statoids_cbs_nepal")
            zone_yr_sums[zn_k][yn] += pv_n
          except Exception:
            pass
    for zn_k, yd in zone_yr_sums.items():
      for yn, pv_n in yd.items():
        reg(l1_map, zn_k, yn, pv_n, "cbs_nepal_zones_sum")

  p_cp_npl = os.path.join(RAW_SRC_DIR, "cp_npl_admin.html")
  if os.path.exists(p_cp_npl):
    n_html = open(p_cp_npl, "r", encoding="utf-8", errors="ignore").read()
    for tr in re.findall(r"<tr[^>]*>(.*?)</tr>", n_html, re.S):
      tds = [re.sub(r"\s+", " ", re.sub(r"<[^>]+>", "", td)).strip().replace(",", "") for td in re.findall(r"<t[hd][^>]*>(.*?)</t[hd]>", tr, re.S)]
      if len(tds) >= 8 and tds[1] in ("Province", "District"):
        nk_n = _clean_text_norm(tds[0])
        for col_i, yn in [(4, 1981), (5, 1991), (6, 2001), (7, 2011)]:
          if tds[1] == "Province":
            reg(l1_map, nk_n, yn, tds[col_i], "cbs_nso_nepal_census")
          else:
            reg(l2_map, ("*", nk_n), yn, tds[col_i], "cbs_nso_nepal_districts")

  p_wd_mdv = os.path.join(CENSUS_DIR, "wd_pop_maldives.json")
  if os.path.exists(p_wd_mdv):
    with open(p_wd_mdv, "r", encoding="utf-8") as fh:
      for row in json.load(fh):
        lbl = _clean_text_norm((row.get("itemLabel") or {}).get("value"))
        dt = str((row.get("date") or {}).get("value") or "")
        pv = (row.get("pop") or {}).get("value")
        if lbl and dt[:4].isdigit():
          reg(l1_map, lbl, int(dt[:4]), pv, "mbs_maldives_census")

  p_wiki_pak = os.path.join(RAW_SRC_DIR, "wiki_pak_dist2.html")
  if os.path.exists(p_wiki_pak):
    wp_html = open(p_wiki_pak, "r", encoding="utf-8", errors="ignore").read()
    for tr in re.findall(r"<tr[^>]*>(.*?)</tr>", wp_html, re.S):
      tds = [re.sub(r"\s+", " ", re.sub(r"<[^>]+>", "", td)).strip().replace(",", "") for td in re.findall(r"<t[hd][^>]*>(.*?)</t[hd]>", tr, re.S)]
      if not tds:
        continue
      dn_w = _clean_text_norm(tds[0])
      if dn_w in ("muzaffarabad", "hattian", "hattianbala", "neelum", "mirpur", "bhimber", "kotli", "poonch", "bagh", "haveli", "sudhnuti", "skardu", "gilgit", "ghizer", "ghanche", "diamer", "astore", "hunza", "nagar", "shigar", "kharmang"):
        nums = [int(x) for x in tds[1:] if x.isdigit() and 20000 <= int(x) <= 5000000]
        if nums:
          # Most AJK/GB tables list 2017/2023 population first, then 1998/earlier
          reg(l2_map, ("*", dn_w), 2017, nums[0], "pbs_ajk_gb_wiki")
          if len(nums) >= 2:
            reg(l2_map, ("*", dn_w), 1998, nums[-1], "pbs_ajk_gb_wiki")

  p_wd_bgd = os.path.join(CENSUS_DIR, "wd_pop_bangladesh.json")
  if os.path.exists(p_wd_bgd):
    with open(p_wd_bgd, "r", encoding="utf-8") as fh:
      rows_b = json.load(fh)
    bgd_raw = defaultdict(lambda: defaultdict(list))
    for row in rows_b:
      lbl = str((row.get("itemLabel") or {}).get("value") or "")
      dt = str((row.get("date") or {}).get("value") or "")
      pv_raw = (row.get("pop") or {}).get("value")
      if not lbl or not dt[:4].isdigit() or not pv_raw:
        continue
      try:
        pv = float(pv_raw)
      except Exception:
        continue
      if pv < 15000:
        continue
      is_exp = bool(re.search(r"\b(Upazila|Thana)\s*$", lbl, flags=re.I))
      uk_full = _clean_text_norm(re.sub(r"\s+(Upazila|Thana)$", "", lbl, flags=re.I))
      if uk_full:
        bgd_raw[uk_full][int(dt[:4])].append((is_exp, pv))
    for uk_full, by_yr in bgd_raw.items():
      all_vals = [pv for cands in by_yr.values() for _, pv in cands]
      max_pv = max(all_vals) if all_vals else 0.0
      for yr_b, cands in by_yr.items():
        exp_cands = [pv for is_e, pv in cands if is_e]
        chosen = max(exp_cands) if exp_cands else max(pv for _, pv in cands)
        if chosen >= max(15000.0, 0.25*max_pv):
          reg(l3_map, ("*", uk_full), yr_b, chosen, f"bbs_bangladesh_wd_{yr_b}")

  p_wd_pak = os.path.join(CENSUS_DIR, "wd_pop_pakistan.json")
  if os.path.exists(p_wd_pak):
    with open(p_wd_pak, "r", encoding="utf-8") as fh:
      for row in json.load(fh):
        lbl_p = str((row.get("itemLabel") or {}).get("value") or "")
        dt_p = str((row.get("date") or {}).get("value") or "")
        pv_p = (row.get("pop") or {}).get("value")
        if any(t_p in lbl_p.lower() for t_p in ("tehsil", "taluka", "subdivision", "sub-division")) and dt_p[:4].isdigit() and pv_p:
          tk_p = _clean_text_norm(lbl_p)
          if tk_p:
            reg(l3_map, ("*", tk_p), int(dt_p[:4]), pv_p, "pbs_pakistan_wd_tehsil")

  # Build district-scoped & unique-wildcards phonetic index for ADM3 spelling tolerances
  l3_phon = defaultdict(dict)
  phon_counts = defaultdict(set)
  for (p_3, s_3), ymap_3 in list(l3_map.items()):
    ph_3 = _phonetic_norm(s_3)
    if p_3 != "*":
      for yy_3, vv_3 in ymap_3.items():
        if yy_3 not in l3_phon[(p_3, ph_3)]:
          l3_phon[(p_3, ph_3)][yy_3] = vv_3
    phon_counts[ph_3].add(s_3)
  for (_, s_3), ymap_3 in list(l3_map.items()):
    ph_3 = _phonetic_norm(s_3)
    if len(phon_counts[ph_3]) == 1:
      for yy_3, vv_3 in ymap_3.items():
        if yy_3 not in l3_phon[("*", ph_3)]:
          l3_phon[("*", ph_3)][yy_3] = vv_3

  # 7. Existing root raster metadata enumerations (preserving all verified 1850..2026 numbers)
  root_meta_by_yr = {}
  for mf in sorted(glob.glob(os.path.join(RASTERS_DIR, "subadmin_meta_*.json"))):
    with open(mf, "r", encoding="utf-8") as fh:
      m = json.load(fh)
    yr_m = int(m["year"])
    by_nm = {}
    for u in m.get("units", []):
      pop = u.get("population")
      if pop is not None and float(pop) > 0:
        nk = _clean_text_norm(u.get("name"))
        by_nm[nk] = (float(pop), str(u.get("source") or "verified_root_raster"))
    root_meta_by_yr[yr_m] = by_nm

  #Return statement
  return {
    "l1": l1_map,
    "l2": l2_map,
    "l3": l3_map,
    "l3_phon": l3_phon,
    "root": root_meta_by_yr,
  }


def resolve_unit_enumeration (arg0_idx, arg1_year, arg2_lvl, arg3_name, arg4_parent_hint=""):
  """Resolves population and provenance for one `(year, adm_level, unit)` record.

  @param arg0_idx Enumeration index built by `build_enumeration_index`.
  @param arg1_year Target year.
  @param arg2_lvl Administrative level (`1`, `2`, or `3`).
  @param arg3_name Unit display name.
  @param arg4_parent_hint Normalized parent unit hint.
  @return Dict of enrichment fields or empty dict if unenumerated.
  """
  yr = int(arg1_year)
  lvl = int(arg2_lvl)
  nk = _clean_text_norm(arg3_name)
  pk = arg4_parent_hint or _extract_parent_hint(arg3_name)

  # Pre-1850 South Asian polities: only cite root raster values if already attested
  if yr < 1850:
    rm = arg0_idx["root"].get(yr, {})
    if nk in rm:
      pv, src = rm[nk]
      return {
        "population": round(pv, 1),
        "population_reliability": "low_hist_estimate",
        "enumeration_source": src,
        "enumeration_year": yr,
        "enumeration_method": "historical_estimate",
        "uncertainty_pct": 30.0,
      }
    return {}

  if lvl == 1:
    nm_low = str(arg3_name or "").lower()
    cands_tbl = []
    if "punjab states" in nm_low:
      cands_tbl.append(arg0_idx["l1"].get("punjabstatespatialaphulkianhillstates"))
    elif "baluchistan states" in nm_low:
      cands_tbl.append(arg0_idx["l1"].get("baluchistanstateskalatlasbelakharan"))
    elif "hyderabad" in nm_low and "berar" not in nm_low:
      cands_tbl.append(arg0_idx["l1"].get("hyderabadstate"))
    elif "mysore" in nm_low:
      cands_tbl.append(arg0_idx["l1"].get("mysorestate"))
    elif "bilaspur" in nm_low:
      cands_tbl.append(arg0_idx["l1"].get("bilaspurstate"))
    elif nk == "punjab" and "(pakistan)" in nm_low:
      cands_tbl.append(arg0_idx["l1"].get("punjabpakistan"))
    cands_tbl.append(arg0_idx["l1"].get(nk))
    if 1872 <= yr <= 1947 and nk not in ("hyderabad", "mysore", "bilaspur", "punjab", "baluchistan"):
      cands_tbl.extend([arg0_idx["l2"].get((pk, nk)), arg0_idx["l2"].get(("*", nk))])
  elif lvl == 2:
    # Check Pakistan Division key first when name explicitly denotes a Division (1970-1998)
    cands_tbl = []
    if "division" in str(arg3_name or "").lower():
      div_tbl = arg0_idx["l2"].get(("*", nk + "division"))
      if div_tbl:
        cands_tbl.append(div_tbl)
    # Check parent-scoped census match first to avoid cross-state district collisions (Bilaspur, Aurangabad, Hamirpur, Bijapur, Pratapgarh, Raigarh)
    pk_tbl = None if cands_tbl else arg0_idx["l2"].get((pk, nk))
    if pk_tbl:
      yr_vals_pk = {y: v[0] for y, v in pk_tbl.items()}
      p_pk, m_pk, sy_pk, u_pk = _interp_series(yr_vals_pk, yr)
      if p_pk is not None:
        closest_y = min(pk_tbl.keys(), key=lambda y: abs(y - yr))
        return {
          "population": p_pk,
          "population_reliability": "high_census" if m_pk == "direct_census" else ("medium_interpolated" if yr >= 1947 else "medium_hist_estimate"),
          "enumeration_source": pk_tbl[closest_y][1],
          "enumeration_year": sy_pk,
          "enumeration_method": m_pk,
          "uncertainty_pct": u_pk,
        }
    if not cands_tbl:
      cands_tbl = [arg0_idx["l2"].get(("*", nk))]
  else:
    cands_tbl = [arg0_idx["l3"].get((pk, nk)), arg0_idx["l3"].get(("*", nk))]
    if pk == nk:
      cands_tbl.extend([arg0_idx["l3"].get((pk, nk + "sadar")), arg0_idx["l3"].get((pk, nk + "saddar"))])
    if nk.endswith("y") and len(nk) > 3:
      alt_k = nk[:-1] + "i"
      cands_tbl.extend([arg0_idx["l3"].get((pk, alt_k)), arg0_idx["l3"].get(("*", alt_k))])
    elif nk.endswith("i") and len(nk) > 3:
      alt_k = nk[:-1] + "y"
      cands_tbl.extend([arg0_idx["l3"].get((pk, alt_k)), arg0_idx["l3"].get(("*", alt_k))])
    ph_nk = _phonetic_norm(nk)
    if ph_nk:
      l3p = arg0_idx.get("l3_phon", {})
      cands_tbl.extend([l3p.get((pk, ph_nk)), l3p.get(("*", ph_nk))])

  tbl = None
  pop = method = src_yr = unc = None
  for cand_tbl in cands_tbl:
    if not cand_tbl:
      continue
    yr_vals_c = {y: v[0] for y, v in cand_tbl.items()}
    p_c, m_c, sy_c, u_c = _interp_series(yr_vals_c, yr)
    if p_c is not None:
      tbl = cand_tbl
      pop, method, src_yr, unc = p_c, m_c, sy_c, u_c
      break

  if tbl is None or pop is None:
    if lvl == 1 and yr < 1951:
      rm = arg0_idx["root"].get(yr, {})
      if nk in rm and nk not in ("hyderabad", "mysore", "bilaspur", "uttarpradesh", "punjab"):
        pv, src = rm[nk]
        return {
          "population": round(pv, 1),
          "population_reliability": "high_census" if yr >= 1872 else "medium_hist_estimate",
          "enumeration_source": src,
          "enumeration_year": yr,
          "enumeration_method": "direct_census",
          "uncertainty_pct": 5.0 if yr >= 1872 else 18.0,
        }
    return {}

  # Pick representative source citation closest to target year
  closest_y = min(tbl.keys(), key=lambda y: abs(y - yr))
  src_s = tbl[closest_y][1]
  rel = "high_census" if method == "direct_census" else ("medium_interpolated" if yr >= 1947 else "medium_hist_estimate")
  #Return statement
  return {
    "population": pop,
    "population_reliability": rel,
    "enumeration_source": src_s,
    "enumeration_year": src_yr,
    "enumeration_method": method,
    "uncertainty_pct": unc,
  }


def load_shard_features_index ():
  """Reads `shards/INDUS.jsonl` once and parses segment timeline index cleanly.

  @return List of entity records with raw GeoJSON strings left deferred until needed.
  """
  ents = []
  with open(SHARD_PATH, "r", encoding="utf-8") as fh:
    for line in fh:
      if line.strip():
        ents.append(json.loads(line))
  #Return statement
  return ents


def active_features_for_year (arg0_ents, arg1_year, arg2_lvl, arg3_geom_cache, arg4_l2_parent_lookup=None):
  """Extracts active features for `(year, adm_level)` with unique names.

  @param arg0_ents Loaded shard entities.
  @param arg1_year Calendar year.
  @param arg2_lvl Administrative level (`1`, `2`, `3`).
  @param arg3_geom_cache Dict caching Shapely geometries keyed by `sha1(json_str)`.
  @param arg4_l2_parent_lookup Optional dict mapping normalized L2 key -> L2 display `.name`.
  @return Tuple `(features_list, geom_signature)` for fast id_grid caching.
  """
  t_chk = uf_time.date_to_ts(int(arg1_year), 7, 1)
  lvl = int(arg2_lvl)
  raw_items = []
  sig_parts = []
  for e in arg0_ents:
    if int(e.get("adm_level", 1)) != lvl:
      continue
    active_seg = None
    active_geom = None
    for seg in e.get("timeline", []):
      if seg["ts"] <= t_chk:
        g_seg = seg.get("geom")
        if isinstance(g_seg, str) and g_seg.lower() == "same":
          if active_geom is not None:
            active_seg = seg
        elif isinstance(g_seg, dict):
          active_seg = seg
          active_geom = g_seg
        else:
          active_seg = None
          active_geom = None
      else:
        break
    if not active_seg or not active_geom:
      continue
    uid = e["entity_uid"]
    g_key = f"{uid}@{id(active_geom)}"
    geom_obj = arg3_geom_cache.get(g_key)
    if geom_obj is None:
      geom_obj = V.repair_polygon_geometry(shape(active_geom))
      if geom_obj is None:
        continue
      arg3_geom_cache[g_key] = geom_obj
    raw_nm = str(active_seg.get("name") or uid)
    # Strip any non-ASCII safely if accidental (shard already audited, safety guard)
    raw_nm = re.sub(r"[^\x20-\x7E\u00C0-\u024F]", " ", raw_nm).strip()
    raw_items.append((uid, raw_nm, active_seg, geom_obj, g_key))

  # Disambiguate any duplicate names cleanly
  nm_counts = defaultdict(int)
  for _, raw_nm, _, _, _ in raw_items:
    nm_counts[raw_nm.lower()] += 1

  seen_nm = set()
  features = []
  for idx_u, (uid, raw_nm, seg, geom_obj, g_key) in enumerate(sorted(raw_items, key=lambda x: x[0])):
    nm = raw_nm
    if nm_counts[nm.lower()] > 1 or nm.lower() in seen_nm:
      # Append unambiguous short token from entity_uid
      suf = uid.split("::")[-1].replace("_", " ").strip()[:18]
      nm = f"{raw_nm} [{suf}]"
      while nm.lower() in seen_nm:
        nm = f"{raw_nm} [{idx_u}]"
    seen_nm.add(nm.lower())
    sig_parts.append(f"{uid}:{g_key}")
    phint = _extract_parent_hint(raw_nm, uid) if lvl > 1 else ""
    pname = arg4_l2_parent_lookup.get(phint, phint) if (lvl > 1 and arg4_l2_parent_lookup) else phint
    features.append({
      "code": uid,
      "entity_uid": uid,
      "name": nm,
      "geometry": geom_obj,
      "parent_hint": phint,
      "parent_unit_name": pname,
      "source": str(seg.get("source") or "attested_hgis"),
      "source_year": int(arg1_year),
      "border_source": "primary_hgis",
      "is_island": bool("island" in raw_nm.lower() or "andaman" in raw_nm.lower() or "nicobar" in raw_nm.lower() or "lakshadweep" in raw_nm.lower() or "ceylon" in raw_nm.lower() or "sri lanka" in uid.lower() or "lka_" in uid.lower() or "maldiv" in raw_nm.lower()),
    })
  sig = hashlib.sha1("|".join(sig_parts).encode("utf-8")).hexdigest()[:20]
  #Return statement
  return features, sig


def _country_tag_from_uid (arg0_uid):
  """Extracts rough country prefix (`IND`, `PAK`, `BGD`, `LKA`, `NPL`, `BTN`) from UID."""
  tok = str(arg0_uid or "").split("::")[-1].lower()
  if "east_pakistan" in tok or "east_bengal" in tok or tok.startswith(("bgd_", "raj_bgd")):
    return "BGD"
  if tok.startswith(("in_", "in0", "in1", "ind_", "raj_ind", "french_", "port_")):
    return "IND"
  if tok.startswith(("pak_", "raj_pak")):
    return "PAK"
  if tok.startswith("lka_"):
    return "LKA"
  if tok.startswith("npl_"):
    return "NPL"
  if tok.startswith("btn_"):
    return "BTN"
  return ""


def resolve_spatial_parents (arg0_children, arg1_parents):
  """Assigns exact parent display name (`parent_unit_name`) and lookup key (`parent_hint`) via hint + STRtree.

  @param arg0_children Child feature dicts (`lvl=2` or `lvl=3`).
  @param arg1_parents Active parent feature dicts (`lvl=1` or `lvl=2`).
  """
  if not arg0_children or not arg1_parents:
    return
  p_by_norm = {}
  p_geoms = []
  p_names = []
  p_ctrys = []
  for p in arg1_parents:
    pn = p["name"]
    nk = _clean_text_norm(pn)
    p_by_norm.setdefault(nk, []).append(p)
    p_geoms.append(p["geometry"])
    p_names.append(pn)
    p_ctrys.append(_country_tag_from_uid(p["entity_uid"]))
  p_tree = STRtree(p_geoms)

  for ch in arg0_children:
    c_ctry = _country_tag_from_uid(ch["entity_uid"])
    ph = ch.get("parent_hint", "")
    matched_name = ""
    cands = p_by_norm.get(ph, []) if ph else []
    if c_ctry:
      same_c = [p for p in cands if not _country_tag_from_uid(p["entity_uid"]) or _country_tag_from_uid(p["entity_uid"]) == c_ctry]
      if same_c:
        matched_name = same_c[0]["name"]
    elif len(cands) == 1:
      matched_name = cands[0]["name"]

    if not matched_name:
      ch_g = ch["geometry"]
      ch_area = max(1e-9, ch_g.area)
      best_nm = ""
      best_ratio = -1.0
      best_inter = -1.0
      for idx in p_tree.query(ch_g):
        if c_ctry and p_ctrys[idx] and p_ctrys[idx] != c_ctry:
          continue
        pg = p_geoms[idx]
        if pg.intersects(ch_g):
          inter = pg.intersection(ch_g).area
          ratio = inter / ch_area
          if ratio > best_ratio + 1e-6 or (abs(ratio - best_ratio) <= 1e-6 and inter > best_inter):
            best_ratio = ratio
            best_inter = inter
            best_nm = p_names[idx]
      matched_name = best_nm if best_ratio >= 0.25 else ""

    if matched_name:
      ch["parent_unit_name"] = matched_name
      ch["parent_hint"] = _clean_text_norm(matched_name)


def rebuild_composite_roots (arg0_target_yrs, arg1_land_mask=None, arg2_meta_only=False, arg3_pixel_yrs=None):
  """Rebuilds root composite `subadmin_id_<yr>.png` and `subadmin_meta_<yr>.json` strictly enforcing adm3 > adm2 > adm1."""
  import cv2
  for yr in arg0_target_yrs:
    out_png = os.path.join(RASTERS_DIR, f"subadmin_id_{yr}.png")
    out_meta = os.path.join(RASTERS_DIR, f"subadmin_meta_{yr}.json")
    if arg2_meta_only and (arg3_pixel_yrs is None or yr not in arg3_pixel_yrs) and os.path.exists(out_png) and os.path.exists(out_meta):
      # Fast metadata-only sync when composite pixels already exist cleanly on disk
      with open(out_meta, "r", encoding="utf-8") as fh:
        old_m = json.load(fh)
      lvl_units = {}
      for lvl in (3, 2, 1):
        if lvl == 3 and yr < 1984:
          continue
        mp = os.path.join(RASTERS_DIR, f"adm{lvl}", f"subadmin_adm{lvl}_meta_{yr}.json")
        if os.path.exists(mp):
          with open(mp, "r", encoding="utf-8") as fh:
            lvl_units[lvl] = {u.get("entity_uid") or u.get("code") or "": u for u in json.load(fh).get("units", [])}
      changed_m = False
      for u in old_m.get("units", []):
        uid = u.get("entity_uid") or u.get("code") or ""
        lu = u.get("adm_level")
        src_u = (lvl_units.get(lu) or {}).get(uid) if lu else None
        if src_u is None:
          for l_try in (3, 2, 1):
            src_u = (lvl_units.get(l_try) or {}).get(uid)
            if src_u is not None:
              break
        if src_u is not None:
          for fld in ("parent_unit_name", "population", "population_reliability", "enumeration_source", "enumeration_year", "enumeration_method", "uncertainty_pct"):
            if fld in src_u:
              u[fld] = src_u[fld]
            elif fld in u:
              u.pop(fld, None)
          changed_m = True
      if changed_m:
        with open(out_meta, "w", encoding="utf-8") as fh:
          json.dump(old_m, fh, indent=2, ensure_ascii=False)
      continue
    comp_grid = None
    g1_mask = None
    comp_units = []
    srcs = set()
    next_id = 1
    for lvl in (3, 2, 1):
      if lvl == 3 and yr < 1984:
        continue
      png_p = os.path.join(RASTERS_DIR, f"adm{lvl}", f"subadmin_adm{lvl}_id_{yr}.png")
      meta_p = os.path.join(RASTERS_DIR, f"adm{lvl}", f"subadmin_adm{lvl}_meta_{yr}.json")
      if not os.path.exists(png_p) or not os.path.exists(meta_p):
        continue
      bgr = cv2.imread(png_p, cv2.IMREAD_UNCHANGED)
      if bgr is None:
        continue
      g = (bgr[:, :, 2].astype(np.uint32) << 16) | (bgr[:, :, 1].astype(np.uint32) << 8) | bgr[:, :, 0].astype(np.uint32)
      if lvl == 1:
        g1_mask = g > 0
      if comp_grid is None:
        comp_grid = np.zeros_like(g, dtype=np.int32)
      mask = (comp_grid == 0) & (g > 0)
      if not np.any(mask):
        continue
      with open(meta_p, "r", encoding="utf-8") as fh:
        m = json.load(fh)
      by_id = {int(u["id"]): u for u in m.get("units", [])}
      tot_ids, tot_cnts = np.unique(g[g > 0], return_counts=True)
      tot_map = {int(k): int(v) for k, v in zip(tot_ids, tot_cnts)}
      rem_ids, rem_cnts = np.unique(g[mask], return_counts=True)
      used_ids = []
      for oid_np, cnt_np in zip(rem_ids, rem_cnts):
        oid = int(oid_np)
        cnt = int(cnt_np)
        if oid <= 0 or oid not in by_id:
          continue
        u_obj = by_id[oid]
        if lvl < 3 and (cnt/float(max(1, tot_map.get(oid, cnt)))) < 0.45:
          continue
        is_special = bool(u_obj.get("is_island") or u_obj.get("is_city_state"))
        if not is_special and cnt < 4:
          continue
        used_ids.append(oid)
      if not used_ids:
        continue
      max_id = max(used_ids)
      lut = np.zeros(max_id + 1, dtype=np.int32)
      for oid in used_ids:
        u_copy = dict(by_id[oid])
        u_copy["id"] = next_id
        u_copy["adm_level"] = lvl
        comp_units.append(u_copy)
        srcs.add(str(u_copy.get("source") or "attested_hgis"))
        lut[oid] = next_id
        next_id += 1
      valid_mask = mask & (g <= max_id)
      mapped = lut[g[valid_mask]]
      nz = mapped > 0
      if np.any(nz):
        ys_m, xs_m = np.where(valid_mask)
        comp_grid[ys_m[nz], xs_m[nz]] = mapped[nz]
    if comp_grid is not None and g1_mask is not None and np.any(comp_grid > 0):
      for _ in range(6):
        seam = g1_mask & (comp_grid == 0)
        if not np.any(seam):
          break
        filled = np.zeros_like(comp_grid)
        filled[1:, :] = np.where(seam[1:, :] & (comp_grid[:-1, :] > 0), comp_grid[:-1, :], filled[1:, :])
        filled[:-1, :] = np.where((filled[:-1, :] == 0) & seam[:-1, :] & (comp_grid[1:, :] > 0), comp_grid[1:, :], filled[:-1, :])
        filled[:, 1:] = np.where((filled[:, 1:] == 0) & seam[:, 1:] & (comp_grid[:, :-1] > 0), comp_grid[:, :-1], filled[:, 1:])
        filled[:, :-1] = np.where((filled[:, :-1] == 0) & seam[:, :-1] & (comp_grid[:, 1:] > 0), comp_grid[:, 1:], filled[:, :-1])
        nz_f = filled > 0
        if not np.any(nz_f):
          break
        comp_grid[nz_f] = filled[nz_f]
    if comp_grid is not None and np.any(comp_grid > 0) and comp_units:
      uid_map = {int(u["id"]): u for u in comp_units}
      if arg1_land_mask is not None:
        V.fill_interior_land_holes(comp_grid, arg1_land_mask, 80)
      V.absorb_inland_exclaves(comp_grid, uid_map)
      for _ in range(3):
        pin_m = (
          (comp_grid[1:-1, 1:-1] == 0) & (comp_grid[:-2, 1:-1] > 0) &
          (comp_grid[2:, 1:-1] > 0) & (comp_grid[1:-1, :-2] > 0) & (comp_grid[1:-1, 2:] > 0)
        )
        if not np.any(pin_m):
          break
        pr, pc = np.where(pin_m)
        comp_grid[pr + 1, pc + 1] = comp_grid[pr, pc + 1]
      # Absorb any remaining <4 px non-island/non-city-state slivers into highest-contact neighbour
      u_vals, u_cnts = np.unique(comp_grid, return_counts=True)
      for s_uid, s_cnt in zip(u_vals, u_cnts):
        if s_uid <= 0 or s_cnt >= 4:
          continue
        su = uid_map.get(int(s_uid), {})
        if su.get("is_island") or su.get("is_city_state"):
          continue
        pts = np.argwhere(comp_grid == s_uid)
        nbr_cnts = {}
        gh, gw = comp_grid.shape
        for py, px in pts:
          for dy, dx in ((-1, 0), (1, 0), (0, -1), (0, 1)):
            ny, nx = py + dy, (px + dx) % gw
            if 0 <= ny < gh:
              nid = int(comp_grid[ny, nx])
              if nid > 0 and nid != s_uid:
                nbr_cnts[nid] = nbr_cnts.get(nid, 0) + 1
        if nbr_cnts:
          comp_grid[comp_grid == s_uid] = max(nbr_cnts, key=nbr_cnts.get)
      out_png = os.path.join(RASTERS_DIR, f"subadmin_id_{yr}.png")
      out_meta = os.path.join(RASTERS_DIR, f"subadmin_meta_{yr}.json")
      extra_meta = {}
      if os.path.exists(out_meta):
        try:
          with open(out_meta, "r", encoding="utf-8") as fh:
            old_m = json.load(fh)
          for ek in ("has_unadministered_interior", "unadministered_interior_note", "canonical_survey_lines"):
            if ek in old_m and old_m[ek] is not None:
              extra_meta[ek] = old_m[ek]
        except Exception:
          pass
      B.write_enriched_subadmin_meta(comp_grid, comp_units, out_png, out_meta, "INDUS", yr, sorted(srcs), arg8_extra=extra_meta or None)


def enrich_root_rasters (arg0_idx):
  """Adds Protocol 9.0 `adm_level` & enumeration metadata fields to existing root rasters.

  @param arg0_idx Enumeration index built by `build_enumeration_index`.
  """
  meta_paths = sorted(glob.glob(os.path.join(RASTERS_DIR, "subadmin_meta_*.json")))
  for mf in meta_paths:
    with open(mf, "r", encoding="utf-8") as fh:
      m = json.load(fh)
    yr = int(m["year"])
    changed = False
    for u in m.get("units", []):
      code = str(u.get("code") or "")
      if "adm_level" not in u or u.get("adm_level") not in (1, 2, 3):
        if yr < 1951 or code.startswith(("raj_", "dfc_", "mar_", "mughal", "maurya", "gupta", "chola", "delhi", "ind50_", "btn_", "mdv_")):
          u["adm_level"] = 1
        elif code.startswith(("in11_", "in01_", "ind19", "ind20", "pak_", "bgd_", "lka_", "npl_")) or ("district" in str(u.get("name", "")).lower() and yr >= 1951):
          u["adm_level"] = 2
        else:
          u["adm_level"] = 1 if yr <= 1950 else 2
        changed = True
      if yr >= 1872 and (u.get("population") is None or float(u.get("population") or 0) <= 0):
        en_fill = resolve_unit_enumeration(arg0_idx, yr, int(u["adm_level"]), u.get("name", ""), "")
        if en_fill and en_fill.get("population"):
          u.update(en_fill)
          changed = True
      if "enumeration_source" not in u:
        u["enumeration_source"] = str(u.get("source") or "attested_hgis")
        changed = True
      if "enumeration_year" not in u:
        u["enumeration_year"] = int(u.get("source_year") or yr)
        changed = True
      if "population_reliability" not in u:
        has_pop = u.get("population") is not None and float(u["population"]) > 0
        if has_pop:
          u["population_reliability"] = "high_census" if yr >= 1872 else "medium_hist_estimate"
        else:
          u["population_reliability"] = "unenumerated"
        changed = True
      if "enumeration_method" not in u:
        u["enumeration_method"] = "direct_census" if (u.get("population") is not None and float(u["population"]) > 0) else "unenumerated"
        changed = True
    if changed:
      with open(mf, "w", encoding="utf-8") as fh:
        json.dump(m, fh, indent=2, ensure_ascii=False)
  print(f"[build_adm123] Enriched {len(meta_paths)} root raster metadata files.", flush=True)


def _reconcile_l3_children (arg0_feats, arg1_year, arg2_l2_pop_map):
  """Proportionally reconciles single-census held/backcast ADM3 children against parent ADM2 totals."""
  yr = int(arg1_year)
  if not arg2_l2_pop_map:
    return
  by_ph = defaultdict(list)
  for ft in arg0_feats:
    if ft.get("population") and ft.get("enumeration_method") in ("nearest_census_backcast", "nearest_census_hold"):
      if int(ft.get("enumeration_year") or yr) != yr:
        by_ph[_clean_text_norm(ft.get("parent_unit_name") or ft.get("parent_hint") or "")].append(ft)
  for ph, grp in by_ph.items():
    p_pop = arg2_l2_pop_map.get(ph)
    if not p_pop:
      continue
    csum = sum(float(f["population"]) for f in grp)
    if csum > 0:
      ratio = p_pop/csum
      if 0.65 <= ratio <= 1.65:
        for ft in grp:
          ft["population"] = round(float(ft["population"])*ratio, 1)
          ft["enumeration_method"] = "census_district_reconciled"
          ft["population_reliability"] = "medium_interpolated"
          ft["uncertainty_pct"] = 5.0


def main ():
  """Main entry point building ADM1/2/3 rasters, attestation, and enumerations."""
  parser = argparse.ArgumentParser(description="Build INDUS ADM1/2/3 rasters, attestation, and enumerations.")
  parser.add_argument("--refresh-enums-only", action="store_true", help="Refresh parent hierarchy & enumerations on existing ADM1/2/3 JSONs without re-rasterising PNGs.")
  parser.add_argument("--rebuild-subset", action="store_true", help="Surgically re-rasterise only updated shard years (ADM1 1948-1949 & ADM3 1984-2026) and refresh all enums.")
  args = parser.parse_args()

  t0 = time.time()
  print("[build_adm123] Loading enumeration index and shard...", flush=True)
  enum_idx = build_enumeration_index()
  ents = load_shard_features_index()

  root_yrs = sorted(int(re.search(r"subadmin_meta_(-?\d+)\.json$", p).group(1)) for p in glob.glob(os.path.join(RASTERS_DIR, "subadmin_meta_*.json")))
  # Guarantee Mughal 1595 and canonical audit years are generated cleanly
  target_yrs = sorted(set(root_yrs) | {1595, 1605, 1707, 1857, 1947, 1948, 1949, 1950, 1951, 1971, 2000, 2024})

  geom_cache = {}
  all_enum_records = []
  l1_feats_by_yr = {}
  l2_feats_by_yr = {}
  l2_pop_by_yr = defaultdict(dict)

  if args.refresh_enums_only:
    p1_cache = {}
    p2_cache = {}
    for idx_y, yr in enumerate(target_yrs):
      f1, s1 = active_features_for_year(ents, yr, 1, geom_cache)
      f2, s2 = active_features_for_year(ents, yr, 2, geom_cache)
      l1_feats_by_yr[yr] = f1
      l2_feats_by_yr[yr] = f2
      p1_key = (s1, s2)
      if p1_key in p1_cache:
        p1_map = p1_cache[p1_key]
      else:
        p1_map = {}
        if f1 and f2:
          resolve_spatial_parents(f2, f1)
          p1_map = {x["entity_uid"]: x.get("parent_unit_name", "") for x in f2}
        p1_cache[p1_key] = p1_map

      p2_map = {}
      if f2 and yr >= 1984:
        f3, s3 = active_features_for_year(ents, yr, 3, geom_cache)
        p2_key = (s2, s3)
        if p2_key in p2_cache:
          p2_map = p2_cache[p2_key]
        else:
          if f3:
            resolve_spatial_parents(f3, f2)
            p2_map = {x["entity_uid"]: x.get("parent_unit_name", "") for x in f3}
          p2_cache[p2_key] = p2_map
      if (idx_y + 1) % 30 == 0:
        print(f"  [refresh] processed {idx_y + 1}/{len(target_yrs)} yrs (yr={yr}, {time.time() - t0:.1f}s)", flush=True)

      for lvl in (1, 2, 3):
        if lvl == 3 and yr < 1984:
          continue
        meta_p = os.path.join(RASTERS_DIR, f"adm{lvl}", f"subadmin_adm{lvl}_meta_{yr}.json")
        if not os.path.exists(meta_p):
          continue
        with open(meta_p, "r", encoding="utf-8") as fh:
          m = json.load(fh)
        units = m.get("units", [])
        for u in units:
          uid = u.get("entity_uid") or u.get("code") or ""
          if lvl == 2 and uid in p1_map:
            u["parent_unit_name"] = p1_map[uid]
          elif lvl == 3 and uid in p2_map:
            u["parent_unit_name"] = p2_map[uid]
          ph = _clean_text_norm(u.get("parent_unit_name", ""))
          en_info = resolve_unit_enumeration(enum_idx, yr, lvl, u.get("name", ""), ph)
          if en_info:
            u.update(en_info)
            if lvl == 2:
              l2_pop_by_yr[yr][_clean_text_norm(u.get("name", ""))] = float(en_info["population"])
          else:
            u["population"] = None
            u["population_reliability"] = "unenumerated"
            u["enumeration_source"] = u.get("source") or "attested_hgis"
            u["enumeration_year"] = yr
            u["enumeration_method"] = "unenumerated_boundaries_only"
            u.pop("uncertainty_pct", None)
        if lvl == 3:
          _reconcile_l3_children(units, yr, l2_pop_by_yr.get(yr))
        for u in units:
          if u.get("population") is not None:
            all_enum_records.append({
              "year": yr,
              "adm_level": lvl,
              "entity_uid": u.get("entity_uid") or u.get("code"),
              "name": u.get("name"),
              "parent_unit_name": u.get("parent_unit_name", ""),
              "population": u["population"],
              "population_reliability": u.get("population_reliability"),
              "enumeration_source": u.get("enumeration_source"),
              "enumeration_method": u.get("enumeration_method"),
              "uncertainty_pct": u.get("uncertainty_pct"),
            })
        with open(meta_p, "w", encoding="utf-8") as fh:
          json.dump(m, fh, indent=2, ensure_ascii=False)
    att_rows = build_attestation_ledger()
    att_p, enum_p = B.write_adm_attestation_and_enumerations("INDUS", att_rows, all_enum_records)
    rebuild_composite_roots(target_yrs, arg2_meta_only=True)
    enrich_root_rasters(enum_idx)
    print(f"[build_adm123] Refreshed enums & hierarchy -> {att_p}, {enum_p} ({len(all_enum_records)} records) in {time.time() - t0:.1f}s.", flush=True)
    return

  global_land = V.load_domain_land_mask(SVEA_ROOT)
  indus_dom = V.load_project_macro_domain_mask(SVEA_ROOT, "INDUS")
  land_mask = (global_land & indus_dom) if indus_dom is not None else global_land
  print(f"[build_adm123] Land mask active pixels: {int(land_mask.sum())}", flush=True)

  if args.rebuild_subset:
    # Rebuild ADM1 & ADM2 (preserving untouched ADM3) and regenerate all composite root PNGs cleanly
    subset_specs = [(1, list(target_yrs)), (2, list(target_yrs))]
    changed_comp_yrs = set(target_yrs)
    for lvl_s, yrs_s in subset_specs:
      last_sig_s = None
      last_grid_s = None
      for yr_s in yrs_s:
        feats_s, sig_s = active_features_for_year(ents, yr_s, lvl_s, geom_cache)
        if not feats_s:
          continue
        if sig_s == last_sig_s and last_grid_s is not None:
          out_dir_s = os.path.join(RASTERS_DIR, f"adm{lvl_s}")
          units_s = []
          srcs_s = set()
          for idx_u, ft in enumerate(feats_s):
            u = {"id": idx_u + 1, "code": ft["code"], "name": ft["name"], "geometry": ft["geometry"], "adm_level": lvl_s, "entity_uid": ft["entity_uid"], "parent_unit_name": "", "source": ft["source"], "source_year": yr_s, "border_source": ft["border_source"], "is_island": ft["is_island"], "is_city_state": False, "is_survey_border": False, "historically_invariant_border": False}
            srcs_s.add(u["source"])
            units_s.append(u)
          B.write_enriched_subadmin_meta(last_grid_s, units_s, os.path.join(out_dir_s, f"subadmin_adm{lvl_s}_id_{yr_s}.png"), os.path.join(out_dir_s, f"subadmin_adm{lvl_s}_meta_{yr_s}.json"), "INDUS", yr_s, sorted(srcs_s), arg8_extra={"adm_level": lvl_s})
        else:
          res_s = B.build_level_raster_from_features("INDUS", yr_s, lvl_s, feats_s, land_mask)
          if res_s is not None:
            import cv2
            bgr_s = cv2.imread(os.path.join(RASTERS_DIR, f"adm{lvl_s}", f"subadmin_adm{lvl_s}_id_{yr_s}.png"), cv2.IMREAD_UNCHANGED)
            if bgr_s is not None:
              last_grid_s = (bgr_s[:, :, 2].astype(np.uint32) << 16) | (bgr_s[:, :, 1].astype(np.uint32) << 8) | bgr_s[:, :, 0].astype(np.uint32)
              last_sig_s = sig_s
      print(f"[build_adm123] Subset rebuilt lvl={lvl_s} ({len(yrs_s)} yrs, {time.time() - t0:.1f}s)", flush=True)
    # Now sync all 132 years' parent hierarchy & enumerations + composite roots (pixels for changed_comp_yrs only!)
    p1_cache, p2_cache = {}, {}
    all_enum_records = []
    l2_pop_by_yr = defaultdict(dict)
    for idx_y, yr in enumerate(target_yrs):
      f1, s1 = active_features_for_year(ents, yr, 1, geom_cache)
      f2, s2 = active_features_for_year(ents, yr, 2, geom_cache)
      p1_key = (s1, s2)
      if p1_key in p1_cache:
        p1_map = p1_cache[p1_key]
      else:
        p1_map = {}
        if f1 and f2:
          resolve_spatial_parents(f2, f1)
          p1_map = {x["entity_uid"]: x.get("parent_unit_name", "") for x in f2}
        p1_cache[p1_key] = p1_map
      p2_map = {}
      if f2 and yr >= 1984:
        f3, s3 = active_features_for_year(ents, yr, 3, geom_cache)
        p2_key = (s2, s3)
        if p2_key in p2_cache:
          p2_map = p2_cache[p2_key]
        else:
          if f3:
            resolve_spatial_parents(f3, f2)
            p2_map = {x["entity_uid"]: x.get("parent_unit_name", "") for x in f3}
          p2_cache[p2_key] = p2_map
      for lvl in (1, 2, 3):
        if lvl == 3 and yr < 1984:
          continue
        meta_p = os.path.join(RASTERS_DIR, f"adm{lvl}", f"subadmin_adm{lvl}_meta_{yr}.json")
        if not os.path.exists(meta_p):
          continue
        with open(meta_p, "r", encoding="utf-8") as fh:
          m = json.load(fh)
        units = m.get("units", [])
        for u in units:
          uid = u.get("entity_uid") or u.get("code") or ""
          if lvl == 2 and uid in p1_map:
            u["parent_unit_name"] = p1_map[uid]
          elif lvl == 3 and uid in p2_map:
            u["parent_unit_name"] = p2_map[uid]
          ph = _clean_text_norm(u.get("parent_unit_name", ""))
          en_info = resolve_unit_enumeration(enum_idx, yr, lvl, u.get("name", ""), ph)
          if en_info:
            u.update(en_info)
            if lvl == 2:
              l2_pop_by_yr[yr][_clean_text_norm(u.get("name", ""))] = float(en_info["population"])
          else:
            u["population"] = None
            u["population_reliability"] = "unenumerated"
            u["enumeration_source"] = u.get("source") or "attested_hgis"
            u["enumeration_year"] = yr
            u["enumeration_method"] = "unenumerated_boundaries_only"
            u.pop("uncertainty_pct", None)
        if lvl == 3:
          _reconcile_l3_children(units, yr, l2_pop_by_yr.get(yr))
        for u in units:
          if u.get("population") is not None:
            all_enum_records.append({"year": yr, "adm_level": lvl, "entity_uid": u.get("entity_uid") or u.get("code"), "name": u.get("name"), "parent_unit_name": u.get("parent_unit_name", ""), "population": u["population"], "population_reliability": u.get("population_reliability"), "enumeration_source": u.get("enumeration_source"), "enumeration_method": u.get("enumeration_method"), "uncertainty_pct": u.get("uncertainty_pct")})
        with open(meta_p, "w", encoding="utf-8") as fh:
          json.dump(m, fh, indent=2, ensure_ascii=False)
    att_rows = build_attestation_ledger()
    att_p, enum_p = B.write_adm_attestation_and_enumerations("INDUS", att_rows, all_enum_records)
    rebuild_composite_roots(target_yrs, land_mask, arg2_meta_only=True, arg3_pixel_yrs=changed_comp_yrs)
    enrich_root_rasters(enum_idx)
    print(f"[build_adm123] Subset rebuild + full enum sync -> {att_p}, {enum_p} ({len(all_enum_records)} records) in {time.time() - t0:.1f}s.", flush=True)
    return

  for lvl in (1, 2, 3):
    out_dir = os.path.join(RASTERS_DIR, f"adm{lvl}")
    os.makedirs(out_dir, exist_ok=True)
    lvl_yrs = [y for y in target_yrs if (lvl < 3 or y >= 1984)]
    last_sig = None
    last_grid = None
    built_cnt = 0
    for yr in lvl_yrs:
      feats, sig = active_features_for_year(ents, yr, lvl, geom_cache)
      if not feats:
        continue
      if lvl == 1:
        l1_feats_by_yr[yr] = feats
      elif lvl == 2:
        resolve_spatial_parents(feats, l1_feats_by_yr.get(yr, []))
        l2_feats_by_yr[yr] = feats
      elif lvl == 3:
        resolve_spatial_parents(feats, l2_feats_by_yr.get(yr, []))

      for ft in feats:
        en_info = resolve_unit_enumeration(enum_idx, yr, lvl, ft["name"], ft.get("parent_hint", ""))
        if en_info:
          ft.update(en_info)
          if lvl == 2:
            l2_pop_by_yr[yr][_clean_text_norm(ft["name"])] = float(en_info["population"])

      if lvl == 3:
        _reconcile_l3_children(feats, yr, l2_pop_by_yr.get(yr))

      for ft in feats:
        if ft.get("population") is not None:
          all_enum_records.append({
            "year": yr,
            "adm_level": lvl,
            "entity_uid": ft["entity_uid"],
            "name": ft["name"],
            "parent_unit_name": ft.get("parent_unit_name", ""),
            "population": ft["population"],
            "population_reliability": ft["population_reliability"],
            "enumeration_source": ft["enumeration_source"],
            "enumeration_method": ft["enumeration_method"],
            "uncertainty_pct": ft["uncertainty_pct"],
          })
      if sig == last_sig and last_grid is not None:
        id_grid = last_grid
        units_copy = []
        srcs = set()
        for idx_u, ft in enumerate(feats):
          u = {
            "id": idx_u + 1,
            "code": ft["code"],
            "name": ft["name"],
            "geometry": ft["geometry"],
            "adm_level": lvl,
            "entity_uid": ft["entity_uid"],
            "parent_unit_name": ft.get("parent_unit_name", ""),
            "population": ft.get("population"),
            "population_reliability": ft.get("population_reliability"),
            "enumeration_source": ft.get("enumeration_source") or ft["source"],
            "enumeration_year": ft.get("enumeration_year") or yr,
            "enumeration_method": ft.get("enumeration_method"),
            "uncertainty_pct": ft.get("uncertainty_pct"),
            "source": ft["source"],
            "source_year": yr,
            "border_source": ft["border_source"],
            "is_island": ft["is_island"],
            "is_city_state": False,
            "is_survey_border": False,
            "historically_invariant_border": False,
          }
          srcs.add(u["source"])
          units_copy.append(u)
        png_p = os.path.join(out_dir, f"subadmin_adm{lvl}_id_{yr}.png")
        meta_p = os.path.join(out_dir, f"subadmin_adm{lvl}_meta_{yr}.json")
        B.write_enriched_subadmin_meta(id_grid, units_copy, png_p, meta_p, "INDUS", yr, sorted(srcs), arg8_extra={"adm_level": lvl})
      else:
        res = B.build_level_raster_from_features("INDUS", yr, lvl, feats, land_mask)
        if res is not None:
          png_p = os.path.join(out_dir, f"subadmin_adm{lvl}_id_{yr}.png")
          # Reload exact grid produced for geometry-unchanged subsequent years
          import cv2
          bgr = cv2.imread(png_p, cv2.IMREAD_UNCHANGED)
          if bgr is not None:
            r_ch = bgr[:, :, 2].astype(np.uint32)
            g_ch = bgr[:, :, 1].astype(np.uint32)
            b_ch = bgr[:, :, 0].astype(np.uint32)
            last_grid = (r_ch << 16) | (g_ch << 8) | b_ch
            last_sig = sig
      built_cnt += 1
      if built_cnt % 20 == 0:
        print(f"  [build_adm123] lvl={lvl} yr={yr} ({built_cnt}/{len(lvl_yrs)}, {time.time() - t0:.1f}s)", flush=True)
    print(f"[build_adm123] Level {lvl}: built {built_cnt} raster years ({time.time() - t0:.1f}s elapsed)", flush=True)

  att_rows = build_attestation_ledger()
  att_p, enum_p = B.write_adm_attestation_and_enumerations("INDUS", att_rows, all_enum_records)
  rebuild_composite_roots(target_yrs, land_mask)
  enrich_root_rasters(enum_idx)
  print(f"[build_adm123] Wrote {att_p}, {enum_p} ({len(all_enum_records)} enum records) in {time.time() - t0:.1f}s.", flush=True)


if __name__ == "__main__":
  main()
