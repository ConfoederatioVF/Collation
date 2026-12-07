"""Protocol 9.0 multi-level ADM1/ADM2/ADM3 raster & enumeration builder for NICETHI.

Reads the rebuilt `histmap/2.data_cleaning/atlas_subadmin/shards/NICETHI.jsonl`,
matches multi-source colonial and postcolonial census series across 63 polities
(`nicethi_subadmin_enumerations.json`, Mitchell A1/A3/A5, and local Africa Research
Files tables), builds `rasters/adm1/`, `rasters/adm2/`, and `rasters/adm3/` across
all active canonical HYDE years, enriches all composite `rasters/subadmin_meta_*.json`,
and emits `adm_level_attestation.json`, `subadmin_adm_enumerations.json`, and
`subadmin_enumerations_for_literature_reviews.csv`.
"""

import json
import math
import os
import re
import sys
import time
import unicodedata
from collections import defaultdict

import numpy as np
from shapely.geometry import shape
from shapely.strtree import STRtree

SCRIPT_DIR = os.path.dirname(os.path.abspath(__file__))
NICETHI_ROOT = os.path.abspath(os.path.join(SCRIPT_DIR, "..", ".."))
SVEA_ROOT = os.path.abspath(os.path.join(NICETHI_ROOT, "..", "..", "..", ".."))
SHARED_DIR = os.path.join(SVEA_ROOT, "histmap", "1.data_raw", "population_regional", "_shared")
SUBADMIN_DIR = os.path.join(NICETHI_ROOT, "_shared", "subadmin_hgis")
RASTER_DIR = os.path.join(SUBADMIN_DIR, "rasters")
SHARD_PATH = os.path.join(SVEA_ROOT, "histmap", "2.data_cleaning", "atlas_subadmin", "shards", "NICETHI.jsonl")
ENUM_JSON = os.path.join(SUBADMIN_DIR, "enumerations", "nicethi_subadmin_enumerations.json")
ARF_EVIDENCE_JSON = os.path.join(NICETHI_ROOT, "_shared", "settlement_sources", "africa_research_files_extracted_evidence.json")
MITCHELL_DIR = r"F:\Preserves\br-mitchell\output\json\africa_asia_oceania"

for _p in (SHARED_DIR, os.path.join(SVEA_ROOT, "histmap", "2.data_cleaning", "atlas_subadmin")):
  if _p not in sys.path:
    sys.path.insert(0, _p)

import viscount_subadmin_utils as vsu
import viscount_adm123_raster_builder as rbuilder
import uf_time


# Historical polity-to-enumeration lookup overrides for colonial & composite units
UNIT_ENUM_ALIASES = {
  "french sudan (aof)": ("AOF", "Soudan Français (Mali)"),
  "french sudan (incl. upper volta, aof)": ("AOF", "Soudan Français (incl. parts of Haute-Volta)"),
  "upper senegal and niger (haut-senegal-niger, aof)": ("AOF", "Soudan Français (Mali)"),
  "ivory coast (aof)": ("AOF", "Côte d'Ivoire"),
  "ivory coast (incl. upper volta, aof)": ("AOF", "Côte d'Ivoire (incl. Upper Volta core)"),
  "dahomey (aof)": ("AOF", "Dahomey (Bénin)"),
  "french guinea (aof)": ("AOF", "Guinée Française"),
  "upper volta (aof)": ("AOF", "Haute-Volta (Burkina Faso)"),
  "mauritania (aof)": ("AOF", "Mauritanie"),
  "niger (aof)": ("AOF", "Niger"),
  "niger (incl. upper volta, aof)": ("AOF", "Niger (incl. Dori & Fada N'Gourma)"),
  "senegal (aof)": ("AOF", "Sénégal (incl. Dakar)"),
  "chad (aef)": ("AEF", "Tchad"),
  "ubangi-shari (aef)": ("AEF", "Oubangui-Chari (RCA)"),
  "middle congo (aef)": ("AEF", "Moyen-Congo"),
  "gabon (aef)": ("AEF", "Gabon"),
  "northern rhodesia": ("FRN", "Northern Rhodesia (Zambia)"),
  "nyasaland protectorate": ("FRN", "Nyasaland (Malawi)"),
  "southern rhodesia": ("FRN", "Southern Rhodesia (Zimbabwe)"),
  "orange free state": ("ZAF", "Orange Free State"),
  "orange river colony": ("ZAF", "Orange Free State"),
  "cape of good hope": ("ZAF", "Cape"),
  "cape colony": ("ZAF", "Cape"),
  "cape colony core (1879-1895)": ("ZAF_CAPE", "Cape Colony"),
  "colony of the cape of good hope": ("ZAF_CAPE", "Cape Colony"),
  "cape of good hope (voc)": ("ZAF_CAPE", "Cape Colony"),
  "natal": ("ZAF", "Natal"),
  "colony of natal": ("ZAF", "Natal"),
  "transvaal": ("ZAF", "Transvaal"),
  "south african republic (transvaal)": ("ZAF", "Transvaal"),
  "french colony of madagascar": ("MDG", "Madagascar (French Colony)"),
  "madagascar": ("MDG", "Madagascar (French Colony)"),
  "merina kingdom": ("MDG_MERINA", "Madagascar (Merina Unification Era Estimate)"),
  "merina kingdom (imerina and betsileo)": ("MDG_MERINA", "Madagascar (Merina Unification Era Estimate)"),
  "kingdom of imerina": ("MDG_MERINA", "Madagascar (Merina Unification Era Estimate)"),
  "ashanti protectorate": ("GHA", "Ashanti"),
  "gold coast colony": ("GHA", "Gold Coast Colony"),
  "northern territories (gold coast)": ("GHA", "Northern Territories"),
  "british togoland (mandate)": ("GHA", "British Togoland (Mandate)"),
  "buganda province": ("UGA", "Buganda"),
  "central region (uganda)": ("UGA", "Buganda"),
  "central region": ("UGA", "Buganda"),
  "eastern province (uganda protectorate)": ("UGA", "Eastern"),
  "eastern region": ("UGA", "Eastern"),
  "northern province (uganda protectorate)": ("UGA", "Northern"),
  "northern region": ("UGA", "Northern"),
  "western province (uganda protectorate)": ("UGA", "Western"),
  "western region": ("UGA", "Western"),
  "bechuanaland protectorate": ("BWA", "__SUM_ALL__"),
  "french cameroun (un trust)": ("CMR", "__SUM_ALL__"),
  "french cameroun mandate": ("CMR", "__SUM_ALL__"),
  "german kamerun": ("MITCHELL_A5", "cameroon"),
  "french togoland": ("TGO", "__SUM_ALL__"),
  "german togoland": ("TGO", "__SUM_ALL__"),
  "republic of liberia": ("LBR", "__SUM_ALL__"),
  "basutoland": ("LSO", "__SUM_ALL__"),
  "territory of basutoland": ("LSO", "__SUM_ALL__"),
  "swaziland protectorate": ("SWZ", "__SUM_ALL__"),
  "kingdom of swaziland": ("SWZ", "__SUM_ALL__"),
  "sierra leone colony and protectorate": ("SLE", "__SUM_ALL__"),
  "gambia colony and protectorate": ("GMB", "__SUM_ALL__"),
  "gambia colony (bathurst)": ("GMB", "__SUM_ALL__"),
  "portuguese guinea": ("GNB", "__SUM_ALL__"),
  "spanish guinea": ("GNQ", "__SUM_ALL__"),
  "cape verde": ("CPV", "__SUM_ALL__"),
  "sao tome and principe": ("STP", "__SUM_ALL__"),
  "seychelles": ("SYC", "__SUM_ALL__"),
  "comoros": ("COM", "__SUM_ALL__"),
  "zanzibar protectorate": ("ZNZ", "__SUM_ALL__"),
  "ruanda (ruanda-urundi)": ("RWA", "__SUM_ALL__"),
  "german east africa (ruanda)": ("RWA", "__SUM_ALL__"),
  "urundi (ruanda-urundi)": ("BDI", "__SUM_ALL__"),
  "german east africa (urundi)": ("BDI", "__SUM_ALL__"),
  "british somaliland protectorate": ("SOL", "__SUM_ALL__"),
  "french somaliland": ("DJI", "__SUM_ALL__"),
  "territory of the afars and the issas": ("DJI", "__SUM_ALL__"),
  "italian somaliland": ("SOM", "__SUM_ALL__"),
  "italian somaliland (afis)": ("SOM", "__SUM_ALL__"),
  "eritrea (italian colony)": ("ETH", "Eritrea"),
  "eritrea (british military adm.)": ("ETH", "Eritrea"),
  "upper nile": ("SDN", "Upper Nile"),
  "bahr el ghazal": ("SDN", "Bahr el Ghazal"),
  "equatoria": ("SDN", "Equatoria"),
  "manica e sofala (mozambique)": ("MOZ", "Manica e Sofala"),
  "sul do save (mozambique)": ("MOZ", "Sul do Save"),
  "abuja federal capital territory": ("NGA", "FCT Abuja"),
  "atlanique": ("BEN", "Atlantique"),
  "atakora": ("BEN", "Atacora"),
  "kouffo": ("BEN", "Couffo"),
  "south-west": ("CMR", "Sud-Ouest"),
  "caprivi": ("NAM", "Zambezi"),
  "east africa protectorate (kenya)": ("KEN", "__SUM_ALL__"),
  "french congo (congo francais)": ("AEF", "__SUM_ALL__"),
  "french congo": ("AEF", "__SUM_ALL__"),
  "northern nigeria protectorate": ("NGA", "Northern"),
  "northern provinces (nigeria)": ("NGA", "Northern"),
  "northern region (nigeria)": ("NGA", "Northern"),
  "southern nigeria colony and protectorate": ("NGA", "Southern"),
  "comite special du katanga": ("COD", "Élisabethville"),
  "katanga province (belgian congo)": ("COD", "Élisabethville"),
  "equateur and ubangi (congo free state)": ("COD", "Coquilhatville"),
  "equateur and ubangi (belgian congo)": ("COD", "Coquilhatville"),
  "kasai-lualaba (congo free state)": ("COD", "Lusambo"),
  "kasai-lualaba (belgian congo)": ("COD", "Lusambo"),
  "kivu-maniema (congo free state)": ("COD", "Costermansville"),
  "kivu-maniema (belgian congo)": ("COD", "Costermansville"),
  "leopoldville and bas-congo (congo free state)": ("COD", "Léopoldville"),
  "leopoldville and bas-congo (belgian congo)": ("COD", "Léopoldville"),
  "orientale and stanley falls (congo free state)": ("COD", "Stanleyville"),
  "orientale and stanley falls (belgian congo)": ("COD", "Stanleyville"),
  "northern and tanga provinces (tanganyika)": ("TZA", "Northern"),
  "northern frontier district (kenya colony)": ("KEN", "Northern Frontier"),
  "northern frontier district (kenya)": ("KEN", "Northern Frontier"),
  "arsi province": ("ETH", "Arsi"),
  "bale province": ("ETH", "Bale"),
  "begemder (gondar) province": ("ETH", "Gonder"),
  "gamo gofa province": ("ETH", "Gamo Gofa"),
  "gojjam province": ("ETH", "Gojam"),
  "hararghe province": ("ETH", "Harerge"),
  "illubabor province": ("ETH", "Ilubabor"),
  "kaffa province": ("ETH", "Kefa"),
  "shewa province": ("ETH", "Shewa"),
  "sidamo province": ("ETH", "Sidamo"),
  "tigray province": ("ETH", "Tigray"),
  "wollega province": ("ETH", "Welega"),
  "wollo province": ("ETH", "Welo"),
  "la reunion": ("REU", "__SUM_ALL__"),
  "mauritius": ("MUS", "__SUM_ALL__"),
  "mayotte": ("MYT", "__SUM_ALL__"),
  "saint helena, ascension and tristan da cunha": ("SHN", "__SUM_ALL__"),
  "chagos archipelago": ("IOT", "__SUM_ALL__"),
  "iles eparses": ("ATF", "__SUM_ALL__"),
}

# ISO aliases to prefix fallback matching
ISO_COUNTRY_NAMES = {
  "AGO": "angola", "BDI": "burundi", "BEN": "benin", "BFA": "burkina faso",
  "BWA": "botswana", "CAF": "central african republic", "CIV": "ivory coast",
  "CMR": "cameroon", "COD": "congo (democratic republic)", "COG": "congo",
  "COM": "comoros", "CPV": "cape verde islands", "DJI": "djibouti",
  "ERI": "eritrea", "ETH": "ethiopia", "GAB": "gabon", "GHA": "ghana",
  "GIN": "guinea", "GMB": "gambia", "GNB": "guinea bissau",
  "GNQ": "equatorial guinea", "KEN": "kenya", "LBR": "liberia",
  "LSO": "lesotho", "MDG": "madagascar", "MLI": "mali", "MOZ": "mozambique",
  "MRT": "mauritania", "MUS": "mauritius", "MWI": "malawi", "NAM": "namibia",
  "NER": "niger", "NGA": "nigeria", "REU": "reunion", "RWA": "rwanda",
  "SDN": "sudan", "SEN": "senegal", "SLE": "sierra leone", "SOM": "somalia",
  "SSD": "south sudan", "STP": "sao tome and principe", "SWZ": "swaziland",
  "SYC": "seychelles", "TCD": "chad", "TGO": "togo", "TZA": "tanzania",
  "UGA": "uganda", "ZAF": "south africa", "ZMB": "zambia", "ZWE": "zimbabwe",
}

# Macro attestation schedule covering -10000..2026
NICETHI_ATTESTATION_ROWS = [
  {
    "year_start": -10000,
    "year_end": 0,
    "adm1": "unattested",
    "adm2": "unattested",
    "adm3": "unattested",
    "reason": "Pre-state Palaeolithic, Pastoral Neolithic, Nok/Early Iron Age, and pre-subadministrative horizons across Sub-Saharan Africa lacked surviving territorial sub-administrative polygon cadastres; Stage A HYDE/KK10 kriged substrata are preserved unscaled.",
  },
  {
    "year_start": 1,
    "year_end": 999,
    "adm1": "unattested",
    "adm2": "unattested",
    "adm3": "unattested",
    "reason": "Pre-1000 CE horizons lack contiguous NICETHI shard polygons; Stage A HYDE/KK10 kriged substrata are preserved unscaled.",
  },
  {
    "year_start": 1000,
    "year_end": 1799,
    "adm1": "attested",
    "adm2": "unattested",
    "adm3": "unattested",
    "reason": "Aksum, Zagwe/Solomonic Abyssinian provinces, Medri Bahri, Ifat/Adal, Wagadu/Ghana, Takrur, Sosso, Diarra, Mali, Songhai, Kanem-Bornu, Hausa States, Jolof, Kaabu, Oyo, Benin, Kongo, Luba-Lunda, Rozwi, Maravi, Mutapa, Kilwa, and Swahili city-states attested at ADM1 via Africa Research Files plates and OpenHistoricalMap; contiguous ADM2/ADM3 cadastres unmapped.",
  },
  {
    "year_start": 1800,
    "year_end": 1895,
    "adm1": "attested",
    "adm2": "partially_attested",
    "adm3": "unattested",
    "reason": "Pre-colonial 19th-century states attested at ADM1 plus genuine archival L2 provincial plates across Sokoto Emirates, West Africa (1850-1884), Abyssinia (1860-1880), and South Africa (1885-1894); ADM3 unmapped.",
  },
  {
    "year_start": 1896,
    "year_end": 1959,
    "adm1": "attested",
    "adm2": "unattested",
    "adm3": "unattested",
    "reason": "Colonial partitions and late-colonial provinces (AOF, AEF, Belgian Congo, British Nigeria/Gold Coast/East/Central/Southern Africa, German Kamerun/DOA/SWA, Portuguese Angola/Mozambique/Guinea, Italian Eritrea/Somalia/AOI, Ethiopia) attested at ADM1; colonial ADM2 lacking archival cadastres preserved unattested cleanly.",
  },
  {
    "year_start": 1960,
    "year_end": 1994,
    "adm1": "attested",
    "adm2": "attested",
    "adm3": "unattested",
    "reason": "Post-independence Sub-Saharan Africa ADM1 and ADM2 attested across 49 countries; contemporary ADM3 datasets post-date 1994.",
  },
  {
    "year_start": 1995,
    "year_end": 2026,
    "adm1": "attested",
    "adm2": "attested",
    "adm3": "partially_attested",
    "reason": "Full post-independence Sub-Saharan Africa ADM1 (~630 units) and ADM2 (~4,500+ units) across 49 countries paired with 28 contemporary census ADM3 datasets phased in cleanly from 1995 to 2013 (waterbodies stripped).",
  },
]


def _norm_key(arg0_text):
  """Normalises territory/unit names to lowercase ASCII tokens for fuzzy matching."""
  s = unicodedata.normalize("NFKD", str(arg0_text or "")).encode("ascii", "ignore").decode("ascii")
  s = s.lower().strip()
  s = re.sub(r"\([^)]*\)", " ", s)
  s = re.sub(r"\b(province|region|state|district|territory|colony|protectorate|department|departement|municipality|prefecture|governorate|empire|kingdom|sultanate|republic|aof|aef|adm1|adm2|adm3|mandate|un trust)\b", " ", s)
  s = re.sub(r"[^a-z0-9]+", " ", s).strip()
  return s


def _strip_prefix_suffix(arg0_text):
  """Strips French/Portuguese/local ADM3 prefixes for matching census names."""
  s = _norm_key(arg0_text)
  s = re.sub(r"^(arrondissement d |arrondissement de |sous prefecture d |sous prefecture de |commune d |commune de |departement d |departement de |comuna de |posto administrativo de |kata ya |kaominina |colline |umurenge wa |payam |traditional authority )", "", s)
  s = re.sub(r" (woreda|ward|clan|chiefdom|local municipality|sub county|town council)$", "", s)
  return s.strip()


def _load_all_enumeration_tables():
  """Loads `nicethi_subadmin_enumerations.json`, Mitchell A1/A3/A5, and ARF regional tables."""
  enum_raw = json.load(open(ENUM_JSON, "r", encoding="utf-8"))
  polities = enum_raw.get("polities", enum_raw)

  # Build separate L1 vs L2/L3 series to prevent parent-child name collisions (e.g. Huambo ADM1 vs Huambo ADM2)
  by_pol_name = defaultdict(dict)
  by_pol_name_l23 = defaultdict(dict)
  pol_sum_all = defaultdict(dict)

  for pol, yrs_map in polities.items():
    if not isinstance(yrs_map, dict):
      continue
    for yr_str, rows in yrs_map.items():
      try:
        cy = int(yr_str)
      except Exception:
        continue
      if not isinstance(rows, list):
        continue
      # Aggregate non-duplicate ADM1/all sums carefully
      adm1_seen = {}
      all_seen = {}
      src_first = None
      for r in rows:
        pop = r.get("population")
        if pop is None or float(pop) <= 0:
          continue
        pop_f = float(pop)
        unm = str(r.get("unit_name") or "").strip()
        src = str(r.get("source") or f"Official Census ({pol})")
        if not src_first:
          src_first = src
        lvl_tag = str(r.get("admin_level") or "ADM1").upper()
        r_notes = str(r.get("notes") or "")
        if lvl_tag == "ADM2" and re.search(r"status=(?:Federal Democratic Republic|United Republic|Republic|Kingdom|Commonwealth)\b", r_notes, re.I):
          pol_sum_all[pol][cy] = (pop_f, src, "census_direct", "direct_primary_tabulation", "ADM0")
          continue
        if pol == "CMR" and lvl_tag == "ADM1" and "status=Department" in r_notes:
          lvl_tag = "ADM2"
        n1 = _norm_key(unm)
        n2 = _strip_prefix_suffix(unm)
        is_l1_tag = lvl_tag in ("ADM1", "TERRITORY", "COLONY_AGG", "BANTUSTAN", "ADM1_MACRO", "ADM1_PRE2011", "ADM0_TERRITORY", "COLONY_ISLAND", "ISLAND", "ADM0_CENSUS", "KINGDOM_EST", "COMMUNE", "COLONY_REGION", "ADM1_AGG")
        target_map = by_pol_name if is_l1_tag else by_pol_name_l23
        if not is_l1_tag and unm.lower().strip() == ISO_COUNTRY_NAMES.get(pol, ""):
          continue
        for kname in {unm.lower().strip(), n1, n2}:
          if kname:
            target_map[(pol, kname)].setdefault(cy, (pop_f, src, "census_direct" if cy >= 1880 else "scholarly_estimate", "direct_primary_tabulation", lvl_tag))
        if lvl_tag in ("ADM1", "TERRITORY", "COLONY_AGG", "ADM1_PRE2011", "ADM0_TERRITORY", "COLONY_ISLAND", "ISLAND", "ADM0_CENSUS", "KINGDOM_EST"):
          if n1 and n1 not in adm1_seen:
            adm1_seen[n1] = pop_f
        elif n1 and n1 not in all_seen:
          all_seen[n1] = pop_f
      if adm1_seen:
        pol_sum_all[pol][cy] = (sum(adm1_seen.values()), src_first or f"Census ({pol})", "census_direct", "direct_primary_tabulation", "AGG")
      elif all_seen:
        pol_sum_all[pol][cy] = (sum(all_seen.values()), src_first or f"Census ({pol})", "census_direct", "direct_primary_tabulation", "AGG")
      if pol == "NGA" and (pol, "southern") not in by_pol_name:
        s_parts = [by_pol_name[(pol, p)].get(cy) for p in ("eastern", "western", "colony")]
        if all(x is not None for x in s_parts):
          by_pol_name[(pol, "southern")][cy] = (sum(x[0] for x in s_parts), s_parts[0][1], "census_direct", "direct_primary_tabulation", "ADM1")

  # Add Mitchell A3 South Africa Provinces (1904-1995) in thousands
  mitchell_series = defaultdict(dict)
  a3_path = os.path.join(MITCHELL_DIR, "A3.json")
  if os.path.exists(a3_path):
    a3 = json.load(open(a3_path, "r", encoding="utf-8")).get("A3", {})
    sa_tbl = a3.get("south_africa_provinces_and_homelands", {})
    sa_map = {
      "cape_province": "cape", "natal": "natal",
      "orange_free_state": "orange free state", "transvaal": "transvaal",
      "eastern_cape": "eastern cape", "free_state": "free state",
      "gauteng": "gauteng", "kwazulu_natal": "kwazulu natal",
      "mpumalanga": "mpumalanga", "northern_cape": "northern cape",
      "northern_province": "limpopo", "north_west": "north west",
      "western_cape": "western cape",
    }
    for k, v in sa_tbl.items():
      m = re.match(r"^(.*)_(\d{4})$", k)
      if not m or v is None:
        continue
      pref, cy = m.group(1), int(m.group(2))
      nm = sa_map.get(pref, pref.replace("_", " "))
      by_pol_name[("ZAF", nm)].setdefault(cy, (float(v) * 1000.0, "Mitchell, International Historical Statistics: Africa, Asia & Oceania, Table A3", "census_direct", "direct_primary_tabulation", "ADM1"))

  # Add Mitchell A1 & A5 national estimates (in thousands) for single-territory colonies/nations
  a1_path = os.path.join(MITCHELL_DIR, "A1.json")
  if os.path.exists(a1_path):
    a1 = json.load(open(a1_path, "r", encoding="utf-8")).get("A1", {})
    for ckey, row in a1.items():
      if not isinstance(row, dict):
        continue
      yrs_m = {}
      yrs_f = {}
      for rk, rv in row.items():
        if rv is None:
          continue
        m_tot = re.match(r"^total_(\d{4})", rk)
        m_m = re.match(r"^m_(\d{4})$", rk)
        m_f = re.match(r"^f_(\d{4})$", rk)
        if m_tot:
          mitchell_series[ckey][int(m_tot.group(1))] = (float(rv) * 1000.0, "Mitchell, International Historical Statistics: Africa, Asia & Oceania, Table A1", "census_direct", "direct_primary_tabulation", "ADM0")
        elif m_m:
          yrs_m[int(m_m.group(1))] = float(rv)
        elif m_f:
          yrs_f[int(m_f.group(1))] = float(rv)
      for cy, mv in yrs_m.items():
        if cy in yrs_f and cy not in mitchell_series[ckey]:
          mitchell_series[ckey][cy] = ((mv + yrs_f[cy]) * 1000.0, "Mitchell, International Historical Statistics: Africa, Asia & Oceania, Table A1", "census_direct", "direct_primary_tabulation", "ADM0")

  a5_path = os.path.join(MITCHELL_DIR, "A5.json")
  if os.path.exists(a5_path):
    a5 = json.load(open(a5_path, "r", encoding="utf-8")).get("A5", {})
    for ckey, row in a5.items():
      if not isinstance(row, dict):
        continue
      if ckey == "zanzibar":
        continue
      for rk, rv in row.items():
        if rk.startswith("zanzibar_"):
          continue
        m = re.match(r"^(?:population_estimates|tanganyika|of_congo)_(\d{4})$", rk)
        if m and rv is not None:
          cy = int(m.group(1))
          if ckey == "guinea" and cy in (1910, 1921) and float(rv) > 4000.0:
            continue
          if ckey == "cameroon" and cy == 1949 and float(rv) < 1000.0:
            continue
          if ckey == "rwanda" and cy <= 1949:
            continue
          if ckey == "nigeria" and cy <= 1920:
            continue
          if ckey == "zimbabwe" and cy in (1931, 1933) and float(rv) < 500.0:
            continue
          mitchell_series[ckey].setdefault(cy, (float(rv) * 1000.0, "Mitchell, International Historical Statistics: Africa, Asia & Oceania, Table A5", "scholarly_estimate", "official_historical_estimate", "ADM0"))

  # Add Africa Research Files extracted regional benchmarks (Zimbabwe 1600-1922, Ghana 1871-1960, Cape Khoikhoi)
  if os.path.exists(ARF_EVIDENCE_JSON):
    arf = json.load(open(ARF_EVIDENCE_JSON, "r", encoding="utf-8"))
    for tbl in arf.get("regional_population_tables", []):
      tid = tbl.get("table_id", "")
      if "Zimbabwe" in tid:
        for r in tbl.get("rows", []):
          cy = int(r["year"])
          val = r.get("zimbabwe_colonial_est") or r.get("zimbabwe_mid")
          if not val and r.get("zimbabwe_low") and r.get("zimbabwe_high"):
            val = 0.5 * (r["zimbabwe_low"] + r["zimbabwe_high"])
          if val:
            pol_sum_all["ZWE"][cy] = (float(val), "Chirikure et al. (2017) / Frankema & Jerven (2014)", "scholarly_estimate", "regional_historical_synthesis", "ADM0")
      elif "Ghana" in tid:
        for r in tbl.get("rows", []):
          cy = int(r["year"])
          val = r.get("revised_k") or r.get("census_k")
          if val:
            pol_sum_all["GHA"][cy] = (float(val) * 1000.0, "Frankema & Jerven (2014), Ghana Historical Population Table 8", "census_direct" if r.get("census_k") else "scholarly_estimate", "revised_colonial_census", "ADM0")

  return by_pol_name, by_pol_name_l23, pol_sum_all, mitchell_series


def _fj_cumulative_rate(arg0_y0, arg1_y1):
  """Computes cumulative Sub-Saharan growth integral using Frankema & Jerven (2014) Appendix Table 3b."""
  y0, y1 = int(arg0_y0), int(arg1_y1)
  if y1 <= y0:
    return 0.0
  tot = 0.0
  for y in range(y0, y1):
    if y <= 1900:
      r = 0.0065
    elif y <= 1910:
      r = 0.0065
    elif y <= 1920:
      r = 0.0060
    elif y <= 1930:
      r = 0.0150
    elif y <= 1940:
      r = 0.0140
    elif y <= 1950:
      r = 0.0175
    elif y <= 1960:
      r = 0.0245
    else:
      r = 0.0265
    tot += r
  return tot


def _interp_series(arg0_yr, arg1_series, arg2_max_nearest=16, arg3_allow_fj=True):
  """Matches or interpolates a temporal population series around `arg0_yr` cleanly."""
  yr = int(arg0_yr)
  ser = arg1_series
  if not ser:
    return None
  if yr in ser:
    pop, src, rel, mth, _ = ser[yr]
    return {"population": pop, "source": src, "year": yr, "reliability": rel, "method": mth, "uncertainty": 5.0 if rel == "census_direct" else 15.0}

  yrs = sorted(ser.keys())
  # Check +/- 2 years direct snap first
  near2 = [y for y in yrs if abs(y - yr) <= 2]
  if near2:
    yb = min(near2, key=lambda y: abs(y - yr))
    pop, src, rel, mth, _ = ser[yb]
    return {"population": pop, "source": src, "year": yb, "reliability": rel, "method": mth, "uncertainty": 6.0 if rel == "census_direct" else 15.0}

  # Bracketed log-linear interpolation
  lo = [y for y in yrs if y < yr]
  hi = [y for y in yrs if y > yr]
  if lo and hi:
    y0, y1 = lo[-1], hi[0]
    span = y1 - y0
    if span <= 45:
      p0, s0, _, _, _ = ser[y0]
      p1, s1, _, _, _ = ser[y1]
      if p0 > 0 and p1 > 0:
        w = (yr - y0) / float(span)
        pop = math.exp((1.0 - w) * math.log(p0) + w * math.log(p1))
        src = s0 if abs(yr - y0) <= abs(y1 - yr) else s1
        y_ref = y0 if abs(yr - y0) <= abs(y1 - yr) else y1
        return {"population": pop, "source": src, "year": y_ref, "reliability": "interpolated_census", "method": "intercensal_log_linear", "uncertainty": 10.0}

  # Nearest enumeration within `max_gap` or Frankema & Jerven (2014) back-projection for modern/colonial era
  yb = min(yrs, key=lambda y: abs(y - yr))
  gap = abs(yr - yb)
  if gap <= arg2_max_nearest:
    pop, src, rel, _, _ = ser[yb]
    if yr < yb and yr < 1940 and gap > 5:
      pop = pop * math.exp(-_fj_cumulative_rate(yr, yb))
      rel_use = "scholarly_estimate"
      mth = "frankema_jerven_2014_backprojection"
      unc = 18.0
    else:
      rel_use = rel if gap <= 4 else "interpolated_census"
      mth = "nearest_census_tabulation"
      unc = 8.0 if gap <= 4 else 14.0
    return {"population": pop, "source": src, "year": yb, "reliability": rel_use, "method": mth, "uncertainty": unc}

  # Back-project earliest 20th-century census across 1890-1959 using Frankema & Jerven (2014) Appendix Table 3b
  if arg3_allow_fj and 1890 <= yr < yrs[0] and yrs[0] <= 2010:
    y_anc = yrs[0]
    pop, src, _, _, _ = ser[y_anc]
    pop_bp = pop * math.exp(-_fj_cumulative_rate(yr, y_anc))
    return {
      "population": pop_bp,
      "source": f"{src}; Frankema & Jerven (2014) Table 3b back-projection",
      "year": y_anc,
      "reliability": "scholarly_estimate",
      "method": "frankema_jerven_2014_backprojection",
      "uncertainty": 20.0,
    }
  return None


def _lookup_unit_enum(arg0_name, arg1_uid, arg2_year, arg3_tables, arg4_country_unit_count=1, arg5_allow_fj=True, arg6_adm_level=1):
  """Resolves an attested census enumeration for `(unit_name, entity_uid, year)`."""
  nm = str(arg0_name or "").strip()
  uid = str(arg1_uid or "").strip()
  yr = int(arg2_year)
  by_pol_name, by_pol_name_l23, pol_sum_all, mitchell_series = arg3_tables
  nl = nm.lower().strip()
  lvl = int(arg6_adm_level)

  # 1. Explicit historical alias table (ADM1 only)
  if lvl == 1 and nl in UNIT_ENUM_ALIASES:
    pol, key = UNIT_ENUM_ALIASES[nl]
    if pol == "MITCHELL_A5":
      res = _interp_series(yr, mitchell_series.get(key, {}), arg2_max_nearest=18)
      if res:
        return res
    elif key == "__SUM_ALL__":
      res = _interp_series(yr, pol_sum_all.get(pol, {}), arg2_max_nearest=22)
      if res:
        return res
      iso_m = ISO_COUNTRY_NAMES.get(pol)
      if iso_m:
        res = _interp_series(yr, mitchell_series.get(iso_m, {}), arg2_max_nearest=20)
        if res:
          return res
    else:
      for cand in (key.lower().strip(), _norm_key(key)):
        res = _interp_series(yr, by_pol_name.get((pol, cand), {}), arg2_max_nearest=22)
        if res:
          return res

  # 2. Extract ISO via modular resolver (`NI_C1900_*`, `NI_COL_*`, `NI_OHM_*`, `NI_<ISO>_*`)
  import nicethi_adm_enum_reconcile as rec  # noqa: E402

  iso = rec.resolve_uid_iso(uid, nm)

  n1 = _norm_key(nm)
  n2 = _strip_prefix_suffix(nm)

  src_map = by_pol_name if lvl == 1 else by_pol_name_l23

  if iso:
    for cand in (nl, n1, n2):
      if not cand:
        continue
      ser = src_map.get((iso, cand))
      if ser:
        res = _interp_series(yr, ser, arg2_max_nearest=16, arg3_allow_fj=arg5_allow_fj)
        if res:
          return res
    if lvl == 1:
      # Also check AOF/AEF if francophone West/Equatorial Africa
      for fed in ("AOF", "AEF", "FRN", "ZNZ"):
        for cand in (nl, n1, n2):
          ser = by_pol_name.get((fed, cand))
          if ser:
            res = _interp_series(yr, ser, arg2_max_nearest=20, arg3_allow_fj=arg5_allow_fj)
            if res:
              return res
      # Single-unit country fallback ONLY when country has 1 active unit at that level/year
      if arg4_country_unit_count == 1:
        res = _interp_series(yr, pol_sum_all.get(iso, {}), arg2_max_nearest=22, arg3_allow_fj=arg5_allow_fj)
        if res:
          return res
        m_key = ISO_COUNTRY_NAMES.get(iso)
        if m_key:
          res = _interp_series(yr, mitchell_series.get(m_key, {}), arg2_max_nearest=20, arg3_allow_fj=arg5_allow_fj)
          if res:
            return res

  # 3. Direct name match across ZAF_CAPE / MDG_MERINA / SEN_COMMUNES / AOF / AEF
  if lvl == 1:
    for pol in ("ZAF_CAPE", "MDG_MERINA", "SEN_COMMUNES", "AOF", "AEF", "FRN"):
      for cand in (nl, n1, n2):
        if cand and (pol, cand) in by_pol_name:
          res = _interp_series(yr, by_pol_name[(pol, cand)], arg2_max_nearest=22, arg3_allow_fj=arg5_allow_fj)
          if res:
            return res

  return None


def _load_shard_entities():
  """Loads `NICETHI.jsonl` records and pre-parses timeline keyframes & geometries."""
  entities = []
  print(f"[build_nicethi_adm123_v9] Loading shard {SHARD_PATH}...", flush=True)
  with open(SHARD_PATH, "r", encoding="utf-8") as fh:
    for idx, line in enumerate(fh):
      rec = json.loads(line)
      tl = sorted(rec.get("timeline", []), key=lambda x: int(x["ts"]))
      if not tl:
        continue
      parsed_tl = []
      cur_g = None
      for kf in tl:
        gm = kf.get("geom")
        if gm is None:
          cur_g = None
        elif gm != "SAME":
          cur_g = shape(gm)
        parsed_tl.append({
          "ts": int(kf["ts"]),
          "geom": cur_g,
          "rep_pt": cur_g.representative_point() if (cur_g is not None and not cur_g.is_empty) else None,
          "name": str(kf.get("name") or rec.get("entity_uid")),
          "endonym": str(kf.get("endonym") or kf.get("name") or rec.get("entity_uid")),
          "adm_level": int(kf.get("adm_level") or rec.get("adm_level") or 1),
          "source": str(kf.get("source") or "attested_hgis"),
        })
      entities.append({
        "entity_uid": str(rec["entity_uid"]),
        "adm_level": int(rec.get("adm_level") or 1),
        "is_island": bool(rec.get("is_island", False)),
        "timeline": parsed_tl,
        "t_min": parsed_tl[0]["ts"],
      })
      if idx > 0 and idx % 5000 == 0:
        print(f"  loaded {idx} shard entities...", flush=True)
  print(f"[build_nicethi_adm123_v9] Loaded {len(entities)} shard entities.", flush=True)
  return entities


def _active_at_ts(arg0_entities, arg1_tq):
  """Returns active feature dicts grouped by `adm_level` (`{1: [...], 2: [...], 3: [...]}`) at timestamp `tq`."""
  tq = int(arg1_tq)
  by_lvl = {1: [], 2: [], 3: []}
  for ent in arg0_entities:
    if ent["t_min"] > tq:
      continue
    tl = ent["timeline"]
    chosen = None
    for kf in tl:
      if kf["ts"] <= tq:
        chosen = kf
      else:
        break
    if chosen is None or chosen["geom"] is None or chosen["geom"].is_empty:
      continue
    lvl = int(chosen["adm_level"])
    if lvl not in (1, 2, 3):
      lvl = 1
    by_lvl[lvl].append({
      "entity_uid": ent["entity_uid"],
      "code": ent["entity_uid"],
      "name": chosen["name"],
      "endonym": chosen["endonym"],
      "geometry": chosen["geom"],
      "geom_id": id(chosen["geom"]),
      "rep_pt": chosen.get("rep_pt"),
      "adm_level": lvl,
      "source": chosen["source"],
      "is_island": ent["is_island"],
      "is_survey_border": ent["entity_uid"] in ("NI_NAM_2B_0020_KARAS", "NI_NAM_2B_0102_GROOTFONTEIN", "NI_NAM_A2_0015", "NI_NAM_A2_0022") or ("NI_NAM_" in ent["entity_uid"] and chosen["name"] in ("Karas", "Grootfontein")),
      "historically_invariant_border": chosen["name"] in (
        "Great Namaqualand",
        "Southern Police Zone (Namaqualand and Keetmanshoop)",
        "Northern Communal Reserves (Ovambo, Kavango, Caprivi)",
        "Distrito do Bié e Moxico",
        "Katanga (CSK)",
        "Ghanzi Crown Lands",
        "Ghanzi",
        "Northern Territories of the Gold Coast",
        "Eastern and Saharan Niger (Agadez, Diffa and Bilma)",
        "Bilma",
        "Iférouane",
        "Tesker",
        "Timia",
        "Fada",
        "Am-Djarass",
        "Kivu",
        "Katanga",
        "Olukonda",
        "Tsumkwe",
        "Endola",
        "Northern Frontier District (Kenya)",
        "Upper and Lower Juba (Oltre Giuba)",
        "Governatorato della Somalia",
        "Northern Region",
        "Upper Nile (Southern Sudan)",
        "Equatoria (Southern Sudan)",
        "Tibesti Est",
        "Borkou Yala",
        "Arlit",
        "Ingall",
        "Tin-Essako",
        "Ménaka",
        "Upper Senegal and Niger",
        "Niger Military Territory",
        "Mopti, Timbuktu and Hodh Command",
        "French Sudan (Interior)",
        "First Military Territory (Timbuktu and Hodh)",
        "Third Military Territory (Zinder and Say)",
        "Kanem, Batha and Chari-Baguirmi",
        "Ouaddaï, Wadi Fira and Salamat",
        "Uele",
        "Amboland and Caprivi",
        "Damaraland (Windhuk)",
        "Ovimbundu Highlands",
      ),
      "border_source": "plate_traced" if "PL" in ent["entity_uid"] else "primary_hgis",
    })
  return by_lvl


def _attach_parent_names(arg0_children, arg1_parents):
  """Assigns `parent_unit_name` to child features via centroid-in-polygon STRtree."""
  if not arg0_children or not arg1_parents:
    return
  p_geoms = [p["geometry"] for p in arg1_parents]
  p_names = [p["name"] for p in arg1_parents]
  tree = STRtree(p_geoms)
  for ch in arg0_children:
    rp = ch.get("rep_pt") or ch["geometry"].representative_point()
    hits = tree.query(rp)
    assigned = None
    for hi in hits:
      if p_geoms[hi].contains(rp):
        assigned = p_names[hi]
        break
    if assigned is None:
      c_hits = tree.query(ch["geometry"])
      best_a = 0.0
      for hi in c_hits:
        try:
          ia = ch["geometry"].intersection(p_geoms[hi]).area
          if ia > best_a:
            best_a = ia
            assigned = p_names[hi]
        except Exception:
          pass
    if assigned:
      ch["parent_unit_name"] = assigned


def _count_units_by_iso(arg0_feats):
  """Counts units per ISO prefix to avoid assigning national totals to individual provinces."""
  cnt = defaultdict(int)
  for f in arg0_feats:
    parts = str(f.get("entity_uid") or f.get("code") or "").split("_")
    if parts[0] == "NI" and len(parts) >= 2 and len(parts[1]) == 3:
      cnt[parts[1].upper()] += 1
    elif len(parts[0]) == 3 and parts[0].isalpha():
      cnt[parts[0].upper()] += 1
  return cnt


def _enrich_feature_populations(arg0_feats, arg1_year, arg2_tables):
  """Attaches matched census/historical populations to active feature dicts."""
  iso_counts = _count_units_by_iso(arg0_feats)
  for f in arg0_feats:
    parts = str(f.get("entity_uid") or "").split("_")
    iso = parts[1].upper() if parts[0] == "NI" and len(parts) >= 2 else (parts[0].upper() if len(parts[0]) == 3 else "")
    res = _lookup_unit_enum(
      f["name"], f["entity_uid"], arg1_year, arg2_tables,
      arg4_country_unit_count=iso_counts.get(iso, 2),
      arg5_allow_fj=(int(f.get("adm_level", 1)) == 1),
      arg6_adm_level=int(f.get("adm_level", 1)),
    )
    if res:
      f["population"] = res["population"]
      f["population_reliability"] = res["reliability"]
      f["enumeration_source"] = res["source"]
      f["enumeration_year"] = res["year"]
      f["enumeration_method"] = res["method"]
      f["uncertainty_pct"] = res["uncertainty"]
    else:
      f["population"] = None
      f["population_reliability"] = "unenumerated"
      f["enumeration_source"] = f["source"]
      f["enumeration_year"] = int(arg1_year)
      f["enumeration_method"] = "unenumerated_boundaries_only"
      f["uncertainty_pct"] = None


def _enrich_composite_rasters(arg0_tables):
  """Enriches all existing `rasters/subadmin_meta_<yr>.json` with Protocol 9.0 metadata & colonial/AOF/AEF enums."""
  meta_files = sorted(fn for fn in os.listdir(RASTER_DIR) if fn.startswith("subadmin_meta_") and fn.endswith(".json"))
  enriched_cnt = 0
  newly_populated = 0
  for fn in meta_files:
    mpath = os.path.join(RASTER_DIR, fn)
    meta = json.load(open(mpath, "r", encoding="utf-8"))
    yr = int(meta["year"])
    units = meta.get("units", [])
    iso_counts = _count_units_by_iso(units)
    for u in units:
      code = str(u.get("code") or "")
      name = str(u.get("name") or "")
      parts = code.split("_")
      iso = parts[1].upper() if parts[0] == "NI" and len(parts) >= 2 else (parts[0].upper() if len(parts[0]) == 3 else "")
      u["adm_level"] = int(u.get("adm_level") or 1)
      u["entity_uid"] = str(u.get("entity_uid") or code)

      cur_pop = u.get("population")
      # Repair obvious partial single-district undercounts on territory-wide units
      needs_fix = (
        cur_pop is None
        or (code.startswith("BWA_COL_") and float(cur_pop) < 120000)
        or (code.startswith("FR_CMR_") and float(cur_pop) < 500000)
      )
      if needs_fix:
        res = _lookup_unit_enum(name, code, yr, arg0_tables, arg4_country_unit_count=iso_counts.get(iso, 1), arg6_adm_level=u["adm_level"])
        if res:
          u["population"] = round(float(res["population"]), 2)
          u["source"] = res["source"]
          u["source_year"] = int(res["year"])
          u["population_reliability"] = res["reliability"]
          u["enumeration_source"] = res["source"]
          u["enumeration_year"] = int(res["year"])
          u["enumeration_method"] = res["method"]
          u["uncertainty_pct"] = res["uncertainty"]
          if cur_pop is None:
            newly_populated += 1
        elif cur_pop is None:
          u["population_reliability"] = "unenumerated"
          u["enumeration_source"] = str(u.get("source") or "attested_hgis")
          u["enumeration_year"] = int(u.get("source_year") or yr)
          u["enumeration_method"] = "unenumerated_boundaries_only"
      else:
        src_u = str(u.get("source") or "attested_census")
        is_schol = any(k in src_u.lower() for k in ("estimate", "synthesis", "frankema", "campbell"))
        u["population_reliability"] = str(u.get("population_reliability") or ("scholarly_estimate" if is_schol else "census_direct"))
        u["enumeration_source"] = str(u.get("enumeration_source") or src_u)
        u["enumeration_year"] = int(u.get("enumeration_year") or u.get("source_year") or yr)
        u["enumeration_method"] = str(u.get("enumeration_method") or ("intercensal_log_linear" if int(u.get("source_year") or yr) != yr else "direct_primary_tabulation"))
        u["uncertainty_pct"] = float(u.get("uncertainty_pct") or (5.0 if u["enumeration_year"] == yr else 10.0))

    meta["sources"] = sorted({str(u.get("source") or "") for u in units if u.get("source")})[:16]
    with open(mpath, "w", encoding="utf-8") as fh:
      json.dump(meta, fh, indent=2, ensure_ascii=False)
    enriched_cnt += 1
  print(f"[build_nicethi_adm123_v9] Enriched {enriched_cnt} composite meta JSONs (+{newly_populated} newly enumerated unit-years).", flush=True)


def main():
  t0_wall = time.time()
  dom_m = vsu.load_project_macro_domain_mask(SVEA_ROOT, "NICETHI")
  land_m = vsu.load_domain_land_mask(SVEA_ROOT)
  land_mask = (dom_m & land_m) if (dom_m is not None and land_m is not None) else land_m

  tables = _load_all_enumeration_tables()

  entities = _load_shard_entities()
  all_hyde_years = [int(y) for y in vsu.get_canonical_hyde_years() if int(y) >= 100]

  grid_cache = {}
  parent_cache = {}
  all_enum_records = []
  level_counts = {1: 0, 2: 0, 3: 0}

  for yr in all_hyde_years:
    tq = uf_time.date_to_ts(yr, 7, 1)
    by_lvl = _active_at_ts(entities, tq)

    # Spatial parent resolution with signature cache (L2 -> L1, L3 -> L2 or L1)
    for clvl, pars in ((2, by_lvl[1]), (3, by_lvl[2] if by_lvl[2] else by_lvl[1])):
      ch_list = by_lvl[clvl]
      if not ch_list or not pars:
        continue
      pkey = (clvl, tuple((c["entity_uid"], c["geom_id"]) for c in ch_list), tuple((p["entity_uid"], p["geom_id"]) for p in pars))
      if pkey in parent_cache:
        pmap = parent_cache[pkey]
        for c in ch_list:
          if c["entity_uid"] in pmap:
            c["parent_unit_name"] = pmap[c["entity_uid"]]
      else:
        _attach_parent_names(ch_list, pars)
        parent_cache[pkey] = {c["entity_uid"]: c["parent_unit_name"] for c in ch_list if "parent_unit_name" in c}
        if len(parent_cache) > 16:
          del parent_cache[next(iter(parent_cache))]

    for lvl in (1, 2, 3):
      feats = by_lvl[lvl]
      if not feats:
        continue
      if lvl == 2 and (yr < 1800 or (1896 <= yr < 1960)):
        continue
      if lvl == 3 and yr < 1995:
        continue

      _enrich_feature_populations(feats, yr, tables)
      feats.sort(key=lambda f: f["entity_uid"])
      sig = (lvl, tuple((f["entity_uid"], f["geom_id"]) for f in feats))

      out_dir = os.path.join(RASTER_DIR, f"adm{lvl}")
      os.makedirs(out_dir, exist_ok=True)
      png_path = os.path.join(out_dir, f"subadmin_adm{lvl}_id_{yr}.png")
      meta_path = os.path.join(out_dir, f"subadmin_adm{lvl}_meta_{yr}.json")

      if sig not in grid_cache and os.environ.get("VISCOUNT_REUSE_LVL23") == "1" and lvl in (2, 3) and os.path.exists(png_path) and os.path.exists(meta_path):
        try:
          with open(meta_path, "r", encoding="utf-8") as mf_old:
            meta_old = json.load(mf_old)
          old_ids = {str(u.get("entity_uid") or u["code"]): int(u["id"]) for u in meta_old.get("units", [])}
          feat_uids = {str(ft["entity_uid"]) for ft in feats}
          if old_ids and set(old_ids.keys()).issubset(feat_uids):
            from PIL import Image
            rgba = np.array(Image.open(png_path).convert("RGBA"))
            fg = rgba[:, :, 3] > 0
            ig = (rgba[:, :, 0].astype(np.int32) << 16) | (rgba[:, :, 1].astype(np.int32) << 8) | rgba[:, :, 2].astype(np.int32)
            ig[~fg] = 0
            grid_cache[sig] = (ig, old_ids)
        except Exception:
          pass

      if sig in grid_cache:
        cached_grid, cached_ids = grid_cache[sig]
        units_use = []
        for idx, ft in enumerate(feats):
          uid_i = cached_ids.get(ft["entity_uid"])
          if uid_i is None:
            continue
          u = dict(ft)
          u["id"] = uid_i
          u["source_year"] = int(ft.get("enumeration_year") or yr)
          u.pop("geometry", None)
          u.pop("geom_id", None)
          u.pop("rep_pt", None)
          units_use.append(u)
        srcs = sorted({u["source"] for u in units_use})
        meta_out = rbuilder.write_enriched_subadmin_meta(
          cached_grid, units_use, png_path, meta_path, "NICETHI", yr, srcs, arg8_extra={"adm_level": lvl}
        )
      else:
        meta_out = rbuilder.build_level_raster_from_features(
          "NICETHI", yr, lvl, feats, land_mask, arg7_render_qa=False
        )
        if meta_out is not None:
          from PIL import Image
          rgba = np.array(Image.open(png_path).convert("RGBA"))
          fg = rgba[:, :, 3] > 0
          ig = (rgba[:, :, 0].astype(np.int32) << 16) | (rgba[:, :, 1].astype(np.int32) << 8) | rgba[:, :, 2].astype(np.int32)
          ig[~fg] = 0
          id_map = {str(u.get("entity_uid") or u["code"]): int(u["id"]) for u in meta_out.get("units", [])}
          grid_cache[sig] = (ig, id_map)
          if len(grid_cache) > 24:
            # Keep memory bounded while holding active regimes
            oldest = next(iter(grid_cache))
            if oldest[0] != 3 or yr > 2010:
              del grid_cache[oldest]

      if meta_out is None:
        continue
      level_counts[lvl] += 1

      for mu in meta_out.get("units", []):
        if mu.get("population") is not None:
          all_enum_records.append({
            "year": yr,
            "adm_level": lvl,
            "entity_uid": str(mu.get("entity_uid") or mu.get("code")),
            "name": mu["name"],
            "parent_unit_name": mu.get("parent_unit_name", ""),
            "population": mu["population"],
            "population_reliability": mu.get("population_reliability", "census_direct"),
            "enumeration_source": mu.get("enumeration_source", mu.get("source")),
            "enumeration_year": mu.get("enumeration_year", yr),
            "enumeration_method": mu.get("enumeration_method", "direct_primary_tabulation"),
            "uncertainty_pct": mu.get("uncertainty_pct", 10.0),
          })

    if yr in (100, 1500, 1800, 1900, 1930, 1950, 1975, 2000, 2024, 2026):
      print(f"  [yr={yr}] L1={len(by_lvl[1])} L2={len(by_lvl[2])} L3={len(by_lvl[3])} elapsed={time.time()-t0_wall:.1f}s", flush=True)

  import nicethi_adm_enum_reconcile as rec  # noqa: E402

  rec.run_reconcile()
  print(f"[build_nicethi_adm123_v9] Done in {time.time()-t0_wall:.1f}s: rasters L1={level_counts[1]} L2={level_counts[2]} L3={level_counts[3]}", flush=True)


if __name__ == "__main__":
  if "--re-enrich-only" in sys.argv:
    import nicethi_adm_enum_reconcile as rec  # noqa: E402

    rec.run_reconcile()
  else:
    main()
