"""Comprehensive European historical and modern census loader for MAGNETIC.

Reads primary Eurostat, INSEE, ONS, CSO Ireland, SCB, SSB, StatBank DK,
StatFin, Hagstofa, STATEC, ISTAT DEMOPAST, GISta Hungarorum, CTU Prague,
BKG/Weimar/GDR, IH PAN, ROHGIS, and Dataverse census sources to populate
ADM1, ADM2, and ADM3 units with full mass reconciliation.
"""

from collections import defaultdict
from functools import lru_cache
import csv
import json
import math
import os
import re
import sqlite3
import sys
import unicodedata
import xml.etree.ElementTree as ET
import zipfile

from shapely.geometry import Point, shape


SVEA_ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", "..", "..", "..", "..", ".."))
MAG_SHARED = os.path.join(SVEA_ROOT, "histmap", "1.data_raw", "population_regional", "MAGNETIC", "_shared")
RAW_SRC = os.path.join(MAG_SHARED, "subadmin_hgis", "raw_sources")
PARSED_DIR = os.path.join(MAG_SHARED, "subadmin_hgis", "parsed")
SETT_SRC = os.path.join(MAG_SHARED, "settlement_sources")
SCRIPTS_DIR = os.path.join(MAG_SHARED, "scripts")
ATLAS_SUBADMIN_DIR = os.path.join(SVEA_ROOT, "histmap", "2.data_cleaning", "atlas_subadmin")
REGIONS_DIR = os.path.join(ATLAS_SUBADMIN_DIR, "regions")
for _p in (SCRIPTS_DIR, ATLAS_SUBADMIN_DIR, REGIONS_DIR):
  if _p not in sys.path:
    sys.path.insert(0, _p)

from magnetic_hgis_tables import (
  AT_LANDER_POP,
  BALKAN_MODERN_TOTALS,
  BE_PROVINCES_POP,
  DE_POSTWAR_LANDER_POP,
  DOMESDAY_1086_SHIRES,
  ES_PROV_TO_HISTORIC_KINGDOM,
  FR_DEP_TO_NUTS3,
  GALLOWAY_RB_TOKENS,
  HABSBURG_CROWNLANDS_POP,
  HRE_CIRCLES_POP,
  NL_PROVINCES_POP,
  POLITY_HIST_POP,
  PT_DISTRITOS_POP,
  ROMAN_PROVINCE_POP,
  SLOVAK_KRAJE_1950_1991,
  SWEDEN_LAN_POP,
  SWISS_CANTONS_POP,
  UK_HIST_COUNTY_POP,
  XK_DISTRICTS_2024,
)

ITALY_PROV_TO_REGION = {
  "Alessandria": "Piedmont", "Asti": "Piedmont", "Cuneo": "Piedmont", "Novara": "Piedmont", "Torino": "Piedmont", "Vercelli": "Piedmont",
  "Valle d'Aosta": "Aosta Valley",
  "Bergamo": "Lombardy", "Brescia": "Lombardy", "Como": "Lombardy", "Cremona": "Lombardy", "Mantova": "Lombardy", "Milano": "Lombardy", "Pavia": "Lombardy", "Sondrio": "Lombardy", "Varese": "Lombardy",
  "Bolzano - Bozen": "Trentino-Alto Adige", "Trento": "Trentino-Alto Adige", "Venezia Tridentina": "Trentino-Alto Adige",
  "Belluno": "Veneto", "Padova": "Veneto", "Rovigo": "Veneto", "Treviso": "Veneto", "Venezia": "Veneto", "Verona": "Veneto", "Vicenza": "Veneto",
  "Gorizia": "Friuli-Venezia Giulia", "Pordenone": "Friuli-Venezia Giulia", "Provincia del Friuli": "Friuli-Venezia Giulia", "Trieste": "Friuli-Venezia Giulia", "Udine": "Friuli-Venezia Giulia", "Venezia Giulia": "Friuli-Venezia Giulia",
  "Genova": "Liguria", "Imperia": "Liguria", "La Spezia": "Liguria", "Porto Maurizio": "Liguria", "Savona": "Liguria",
  "Bologna": "Emilia-Romagna", "Ferrara": "Emilia-Romagna", "Forli'": "Emilia-Romagna", "Forlì": "Emilia-Romagna", "Modena": "Emilia-Romagna", "Parma": "Emilia-Romagna", "Piacenza": "Emilia-Romagna", "Ravenna": "Emilia-Romagna", "Reggio nell'Emilia": "Emilia-Romagna",
  "Arezzo": "Tuscany", "Firenze": "Tuscany", "Grosseto": "Tuscany", "Livorno": "Tuscany", "Lucca": "Tuscany", "Massa e Carrara": "Tuscany", "Massa-Carrara": "Tuscany", "Pisa": "Tuscany", "Pistoia": "Tuscany", "Siena": "Tuscany",
  "Perugia": "Umbria", "Terni": "Umbria", "Umbria": "Umbria",
  "Ancona": "Marche", "Ascoli Piceno": "Marche", "Macerata": "Marche", "Pesaro Urbino": "Marche", "Pesaro e Urbino": "Marche",
  "Frosinone": "Lazio", "Latina": "Lazio", "Rieti": "Lazio", "Roma": "Lazio", "Viterbo": "Lazio",
  "Abruzzo Citeriore": "Abruzzo", "Abruzzo Ulteriore I": "Abruzzo", "Abruzzo Ulteriore II": "Abruzzo", "Aquila degli Abruzzi": "Abruzzo", "Chieti": "Abruzzo", "L'Aquila": "Abruzzo", "Pescara": "Abruzzo", "Teramo": "Abruzzo",
  "Campobasso": "Molise", "Isernia": "Molise", "Molise": "Molise",
  "Avellino": "Campania", "Benevento": "Campania", "Caserta": "Campania", "Napoli": "Campania", "Principato Citeriore": "Campania", "Principato Ulteriore": "Campania", "Salerno": "Campania", "Terra del Lavoro": "Campania",
  "Bari": "Apulia", "Bari delle Puglie": "Apulia", "Brindisi": "Apulia", "Capitanata": "Apulia", "Foggia": "Apulia", "Ionio": "Apulia", "Lecce": "Apulia", "Taranto": "Apulia", "Terra d'Otranto": "Apulia", "Terra di Bari": "Apulia",
  "Basilicata": "Basilicata", "Matera": "Basilicata", "Potenza": "Basilicata",
  "Calabria Citeriore": "Calabria", "Calabria Ulteriore I": "Calabria", "Calabria Ulteriore II": "Calabria", "Catanzaro": "Calabria", "Cosenza": "Calabria", "Reggio di Calabria": "Calabria",
  "Agrigento": "Sicily", "Caltanissetta": "Sicily", "Catania": "Sicily", "Enna": "Sicily", "Girgenti": "Sicily", "Messina": "Sicily", "Noto": "Sicily", "Palermo": "Sicily", "Ragusa": "Sicily", "Siracusa": "Sicily", "Trapani": "Sicily",
  "Cagliari": "Sardinia", "Nuoro": "Sardinia", "Sassari": "Sardinia",
}


SUFFIX_WORDS = (
  "county", "counties", "province", "provinces", "prov", "region", "regions", "district", "districts",
  "okres", "kraj", "powiat", "bezirk", "gmina", "municipio", "comune", "commune",
  "departement", "arrondissement", "canton", "obcina", "opstina", "municipality",
  "city", "stadt", "landkreis", "kreisfreie", "stadtkreis", "regierungsbezirk",
  "judetul", "tinutul", "plasa", "eyalet", "vilayet", "sanjak", "voivodeship",
  "wojewodztwo", "laani", "maakunta", "fylke", "amt", "herred", "sogn", "parish",
  "hundred", "harad", "tingslag", "lan", "kommun", "kunta", "obshtina", "bashki",
  "zupanija", "okrug", "qarku", "megye", "varmegye", "jaras", "kotar", "urban",
  "subdelegation", "generalite", "principality", "duchy", "kingdom", "republic",
  "free", "autonomous", "greater", "of", "de", "di", "du", "des", "del", "della",
)


@lru_cache(maxsize=65536)
def norm_name(arg0_text):
  """Normalise a European place name to lowercase ASCII without accents."""
  txt = unicodedata.normalize("NFKD", str(arg0_text or ""))
  txt = "".join(ch for ch in txt if not unicodedata.combining(ch))
  txt = txt.lower().replace("ß", "ss").replace("æ", "ae").replace("ø", "o").replace("ł", "l").replace("đ", "d")
  txt = re.sub(r"\([^)]*\)", " ", txt)
  txt = re.sub(r"[^a-z0-9]+", " ", txt).strip()
  return txt


@lru_cache(maxsize=65536)
def stem_name(arg0_text):
  """Return stripped stem without administrative type tokens."""
  toks = [t for t in norm_name(arg0_text).split() if t not in SUFFIX_WORDS]
  return " ".join(toks) if toks else norm_name(arg0_text)


def read_xlsx_rows(arg0_path, arg1_sheet_idx=0):
  """Stream-parse XLSX worksheet rows using stdlib zipfile + ET.iterparse."""
  ns = "{http://schemas.openxmlformats.org/spreadsheetml/2006/main}"
  row_tag = f"{ns}row"
  c_tag = f"{ns}c"
  v_tag = f"{ns}v"
  is_tag = f"{ns}is"
  t_tag = f"{ns}t"
  si_tag = f"{ns}si"
  with zipfile.ZipFile(arg0_path) as zf:
    shared = []
    if "xl/sharedStrings.xml" in zf.namelist():
      with zf.open("xl/sharedStrings.xml") as sf:
        for _ev, elem in ET.iterparse(sf, events=("end",)):
          if elem.tag == si_tag:
            shared.append("".join(t.text or "" for t in elem.iter(t_tag)))
            elem.clear()
    wb = ET.fromstring(zf.read("xl/workbook.xml"))
    rels = ET.fromstring(zf.read("xl/_rels/workbook.xml.rels"))
    rmap = {r.attrib["Id"]: r.attrib["Target"] for r in rels}
    sheets = wb.findall(f".//{ns}sheet")
    if arg1_sheet_idx >= len(sheets):
      return []
    rid = sheets[arg1_sheet_idx].attrib.get("{http://schemas.openxmlformats.org/officeDocument/2006/relationships}id")
    tgt = "xl/" + rmap[rid].lstrip("/")
    if tgt.startswith("xl/xl/"):
      tgt = tgt[3:]
    rows_out = []
    with zf.open(tgt) as wf:
      for _ev, elem in ET.iterparse(wf, events=("end",)):
        if elem.tag == row_tag:
          row_vals = {}
          max_col = -1
          for c in elem.findall(c_tag):
            ref = c.attrib.get("r", "")
            col_str = "".join(ch for ch in ref if ch.isalpha())
            col_i = 0
            for ch in col_str:
              col_i = col_i * 26 + (ord(ch.upper()) - 64)
            col_i -= 1
            if col_i < 0:
              col_i = max_col + 1
            max_col = max(max_col, col_i)
            t = c.attrib.get("t")
            v = c.find(v_tag)
            is_el = c.find(is_tag)
            if v is not None and v.text is not None:
              row_vals[col_i] = shared[int(v.text)] if t == "s" else v.text
            elif is_el is not None:
              row_vals[col_i] = "".join(x.text or "" for x in is_el.iter(t_tag))
          if row_vals:
            rows_out.append([row_vals.get(i, "") for i in range(max_col + 1)])
          elem.clear()
    return rows_out


# Official benchmark series where subnational micro-tables omit pre-1990 / wartime years
NATIONAL_CENSUS_BENCHMARKS = {
  "Albania": {1923: 803959, 1930: 1003097, 1945: 1122044, 1950: 1218945, 1955: 1391499, 1960: 1626315, 1969: 2068155, 1979: 2590600, 1989: 3182417},
  "Austria": {1869: 4497880, 1880: 4963528, 1890: 5417360, 1900: 6003845, 1910: 6648310, 1923: 6534742, 1934: 6760233, 1951: 6933905, 1961: 7073807, 1971: 7491526, 1981: 7555338, 1991: 7795786},
  "Bulgaria": {1887: 3154375, 1900: 3744283, 1910: 4337513, 1920: 4846971, 1926: 5478741, 1934: 6077939, 1946: 7029349, 1956: 7613709, 1965: 8227866, 1975: 8727771, 1985: 8948649},
  "FRG": {1950: 50798000, 1961: 56185000, 1970: 60651000, 1980: 61566000, 1987: 61077000},
  "GDR": {1950: 18388172, 1964: 17003655, 1971: 17068318, 1981: 16705635, 1989: 16433796},
  "Hungary": {1920: 7986875, 1930: 8685109, 1941: 9316074, 1949: 9204799, 1960: 9961044, 1970: 10322099, 1980: 10709463, 1990: 10374823},
  "Poland": {1946: 23930000, 1950: 25008179, 1960: 29775508, 1970: 32642270, 1978: 35061450, 1988: 37878641},
  "Romania": {1948: 15872624, 1956: 17489450, 1966: 19103163, 1977: 21559910, 1992: 22810035},
  "Portugal": {1864: 4188410, 1878: 4550699, 1890: 5049729, 1900: 5423132, 1911: 5960056, 1920: 6032991, 1930: 6825883, 1940: 7722152, 1950: 8510240, 1960: 8889392, 1970: 8611125, 1981: 9833014, 1991: 9867147},
  "Spain": {1857: 15464340, 1877: 16634345, 1887: 17565632, 1900: 18618086, 1910: 19995686, 1920: 21389842, 1930: 23677794, 1940: 25877971, 1950: 27976755, 1960: 30430698, 1970: 33823918, 1981: 37683362},
  "Switzerland": {1850: 2392740, 1860: 2510494, 1870: 2655001, 1880: 2831787, 1888: 2917754, 1900: 3315443, 1910: 3753293, 1920: 3880320, 1930: 4066400, 1941: 4265703, 1950: 4714992, 1960: 5429061, 1970: 6269783, 1980: 6365960},
  "Greece": {1879: 1679470, 1889: 2187208, 1896: 2433806, 1907: 2631952, 1920: 5531474, 1928: 6204684, 1940: 7344860, 1951: 7632801, 1961: 8388553, 1971: 8768641, 1981: 9740417},
  "Croatia_SR": {1948: 3779858, 1953: 3936022, 1961: 4159696, 1971: 4426221, 1981: 4601469, 1991: 4784265},
  "Slovenia_SR": {1948: 1439800, 1953: 1504427, 1961: 1591523, 1971: 1727137, 1981: 1891864, 1991: 1965986},
  "Bosnia_SR": {1948: 2563767, 1953: 2847459, 1961: 3277948, 1971: 3746111, 1981: 4124256, 1991: 4377033, 2013: 3531159},
  "Serbia_SR": {1948: 6527966, 1953: 6979154, 1961: 7642227, 1971: 8446591, 1981: 9313676, 1991: 9778991},
  "Macedonia_SR": {1948: 1152986, 1953: 1304514, 1961: 1406003, 1971: 1647308, 1981: 1909136, 1991: 2033964},
  "Montenegro_SR": {1948: 377189, 1953: 419873, 1961: 471894, 1971: 529604, 1981: 584310, 1991: 615035},
  "EasternThrace_TR": {1927: 1190000, 1935: 1350000, 1950: 1780000, 1960: 2580000, 1970: 3650000, 1980: 5300000, 1990: 7850000, 2000: 10600000},
}

# Habsburg Crownlands 1869-1910 (Austrian Statistische Zentralkommission)
HABSBURG_CROWNLAND_POP = {
  "bohemia": {1869: 5140544, 1880: 5560819, 1890: 5843094, 1900: 6318697, 1910: 6769548},
  "moravia": {1869: 2017274, 1880: 2153407, 1890: 2276870, 1900: 2437706, 1910: 2622271},
  "silesia": {1869: 513352, 1880: 565475, 1890: 605649, 1900: 680422, 1910: 756949},
  "galicia": {1869: 5444689, 1880: 5958907, 1890: 6607816, 1900: 7315939, 1910: 8025675},
  "bukovina": {1869: 513404, 1880: 571671, 1890: 646591, 1900: 730195, 1910: 800098},
  "lower austria": {1869: 1990708, 1880: 2330621, 1890: 2661799, 1900: 3100493, 1910: 3531814},
  "upper austria": {1869: 736557, 1880: 759620, 1890: 785831, 1900: 810246, 1910: 853006},
  "salzburg": {1869: 153159, 1880: 163570, 1890: 173510, 1900: 192763, 1910: 214737},
  "styria": {1869: 1137990, 1880: 1213597, 1890: 1282708, 1900: 1356494, 1910: 1444157},
  "carinthia": {1869: 337694, 1880: 348730, 1890: 361008, 1900: 367324, 1910: 396200},
  "carniola": {1869: 466334, 1880: 481243, 1890: 498958, 1900: 508150, 1910: 525995},
  "tyrol": {1869: 782753, 1880: 805176, 1890: 812696, 1900: 852712, 1910: 946613},
  "vorarlberg": {1869: 102624, 1880: 107373, 1890: 116073, 1900: 129237, 1910: 145408},
  "austrian littoral": {1869: 600525, 1880: 647934, 1890: 695384, 1900: 756546, 1910: 893797},
  "dalmatia": {1869: 456961, 1880: 476101, 1890: 527426, 1900: 593784, 1910: 645666},
  "croatia slavonia": {1869: 1838198, 1880: 1892499, 1890: 2186410, 1900: 2416304, 1910: 2621954},
  "bosnia herzegovina": {1879: 1158164, 1885: 1336091, 1895: 1568092, 1910: 1898044},
}


def interp_series(arg0_series, arg1_year, arg2_max_dist=30):
  """Interpolate log-linearly between bracketing years in a dict `{yr: val}`."""
  if not arg0_series:
    return None, None
  if arg1_year in arg0_series and arg0_series[arg1_year] and arg0_series[arg1_year] > 0:
    return float(arg0_series[arg1_year]), ("direct", arg1_year)
  yrs = sorted(y for y, v in arg0_series.items() if v and v > 0)
  if not yrs:
    return None, None
  lo = max((y for y in yrs if y <= arg1_year), default=None)
  hi = min((y for y in yrs if y >= arg1_year), default=None)
  if lo is not None and hi is not None and lo != hi and (hi - lo) <= arg2_max_dist * 2:
    w = (arg1_year - lo) / float(hi - lo)
    val = math.exp((1.0 - w) * math.log(arg0_series[lo]) + w * math.log(arg0_series[hi]))
    return val, ("interp", lo if abs(arg1_year - lo) <= abs(hi - arg1_year) else hi)
  nearest = min(yrs, key=lambda y: abs(y - arg1_year))
  if abs(nearest - arg1_year) <= arg2_max_dist:
    return float(arg0_series[nearest]), ("nearest", nearest)
  return None, None


class MagneticCensusStore:
  """Unified historical and modern census repository for MAGNETIC."""

  def __init__(self, arg0_meta):
    """Load all primary census datasets into normalised lookup structures."""
    self.meta = arg0_meta
    self.by_code = defaultdict(dict)
    self.by_country_name = defaultdict(lambda: defaultdict(dict))
    self.by_country_sub_name = defaultdict(lambda: defaultdict(dict))
    self.by_country_lau_name = defaultdict(lambda: defaultdict(dict))
    self.by_global_name = defaultdict(dict)
    self.src_label = {}
    self.nuts_name_to_code = {}
    self.nuts_cc_name_to_code = {}
    self.code_to_cntr = {}

    self._load_eurostat()
    self._load_lau_censuses()
    self._load_france_insee()
    self._load_germany_censuses()
    self._load_austria_hungary_cz()
    self._load_uk_ireland()
    self._load_nordics()
    self._load_italy_iberia_benelux()
    self._load_poland_romania_balkans()
    self._load_roman_and_early()
    self._load_parsed_hgis_censuses()

  def _add_obs(self, arg0_dict, arg1_key, arg2_year, arg3_val, arg4_src, arg5_cntr=None):
    """Store a valid positive census observation."""
    if arg3_val is None or arg3_val <= 0 or not arg1_key:
      return
    k = str(arg1_key)
    arg0_dict[k][int(arg2_year)] = float(arg3_val)
    if arg5_cntr:
      self.by_country_name[arg5_cntr][k][int(arg2_year)] = float(arg3_val)
    self.src_label[(k, int(arg2_year))] = arg4_src

  def _load_eurostat(self):
    """Load Eurostat NUTS-0/1/2/3 demographics 1990-2025."""
    for gj_fn in ("eurostat_nuts2_2021_10m.geojson", "eurostat_nuts3_2021_03m.geojson", "eurostat_nuts3_2024_03m.geojson"):
      with open(os.path.join(RAW_SRC, gj_fn), encoding="utf-8") as fh:
        for ft in json.load(fh).get("features", []):
          pr = ft.get("properties", {})
          nid = str(pr.get("NUTS_ID") or pr.get("id") or "")
          nm = str(pr.get("NUTS_NAME") or pr.get("na") or "")
          if nid and nm:
            cc_n = nid[:2]
            nf_n = norm_name(nm)
            ns_n = stem_name(nm)
            self.nuts_cc_name_to_code[(cc_n, nf_n)] = nid
            self.nuts_cc_name_to_code.setdefault((cc_n, ns_n), nid)
            self.nuts_name_to_code[nf_n] = nid
            self.nuts_name_to_code.setdefault(ns_n, nid)
            self.code_to_cntr[nid] = cc_n

    # Add English exonyms from metadata
    for mkey in (
      "at_laender_en", "german_modern_laender", "italy_regioni", "spain_ccaa",
      "french_regions_2016", "fr_regions_82_en", "poland_voivodeships_modern",
      "greece_perifereies", "el_nuts3_english", "bulgaria_oblasti", "serbia_okruzi",
      "north_macedonia_regions", "albania_qarku", "slovenia_regions", "kosovo_districts",
      "uk_nuts1_regions", "se_counties_en", "norway_nuts3_clean", "fi_maakunta_en",
      "lv_regions_en", "be_provinces_en", "nl_provinces_en", "ch_cantons_en",
    ):
      mp = self.meta.get(mkey, {})
      for k, v in mp.items():
        if isinstance(v, dict) and "name" in v:
          en_n = norm_name(v["name"])
          k_n = norm_name(k)
          if len(k) <= 5 and k[:2].isupper():
            self.nuts_name_to_code[en_n] = k
            self.nuts_name_to_code[stem_name(v["name"])] = k
          elif k_n in self.nuts_name_to_code:
            nid = self.nuts_name_to_code[k_n]
            self.nuts_name_to_code[en_n] = nid
            self.nuts_name_to_code[stem_name(v["name"])] = nid

    with open(os.path.join(RAW_SRC, "eurostat_demo_r_pjanaggr3.csv"), encoding="utf-8") as fh:
      rdr = csv.DictReader(fh)
      for row in rdr:
        if row.get("sex") != "T" or row.get("age") != "TOTAL":
          continue
        geo = row.get("geo", "")
        yr_s = row.get("TIME_PERIOD", "")
        val_s = row.get("OBS_VALUE", "")
        if not geo or not yr_s.isdigit() or not val_s:
          continue
        try:
          val = float(val_s)
        except ValueError:
          continue
        if val > 0:
          self.by_code[geo][int(yr_s)] = val
          self.src_label[(geo, int(yr_s))] = "Eurostat DEMO_R_PJANAGGR3"

    # Back-scale missing 1990-1999 subnational codes using country ratio
    for geo, ser in list(self.by_code.items()):
      if len(geo) < 3 or not ser:
        continue
      cc = geo[:2]
      cc_ser = self.by_code.get(cc, {})
      y_min = min(ser.keys())
      if y_min > 1990 and y_min in cc_ser and cc_ser[y_min] > 0:
        for yr in range(1990, y_min):
          if yr in cc_ser and cc_ser[yr] > 0:
            ser[yr] = ser[y_min] * (cc_ser[yr] / cc_ser[y_min])
            self.src_label[(geo, yr)] = f"Eurostat DEMO_R_PJANAGGR3 ({y_min} subnational share)"

  def _load_lau_censuses(self):
    """Load LAU 2019, 2021, 2024 municipal populations & aggregated ADM2/ADM3."""
    lau24 = {}
    with open(os.path.join(SETT_SRC, "eurostat_lau_2024.csv"), encoding="utf-8", errors="replace") as fh:
      for row in csv.DictReader(fh):
        gid = row.get("GISCO_ID", "")
        p24 = row.get("POP_2024", "")
        if gid and p24:
          try:
            v = float(p24)
            if v > 0:
              lau24[gid] = v
          except ValueError:
            pass

    from magnetic_adm23_layers import load_geonames_admin_lookup, to_latin_name
    gn = load_geonames_admin_lookup()
    best_nm = gn["best_name"]

    con19 = sqlite3.connect(os.path.join(SETT_SRC, "LAU_RG_01M_2019_4326.gpkg"))
    for cc, lid, lnm, p19 in con19.execute('SELECT CNTR_CODE, LAU_ID, LAU_NAME, POP_2019 FROM "LAU_RG_01M_2019_4326.gpkg"').fetchall():
      if p19 and p19 > 0:
        nm_lat = norm_name(to_latin_name(lnm))
        self.by_country_lau_name[cc][nm_lat][2019] = float(p19)
        self.src_label[(nm_lat, 2019)] = "Eurostat LAU 2019"
    con19.close()

    agg_groups = defaultdict(lambda: defaultdict(float))
    first_nm = {}
    con21 = sqlite3.connect(os.path.join(SETT_SRC, "LAU_RG_01M_2021_4326.gpkg"))
    for gid, cc, lid, lnm, p21 in con21.execute("SELECT GISCO_ID, CNTR_CODE, LAU_ID, LAU_NAME, POP_2021 FROM LAU_RG_01M_2021_4326").fetchall():
      nm_lat = norm_name(to_latin_name(lnm))
      v21 = float(p21) if (p21 and p21 > 0) else 0.0
      v24 = lau24.get(gid, 0.0)
      if v21 > 0:
        self.by_country_lau_name[cc][nm_lat][2021] = v21
        self.src_label[(nm_lat, 2021)] = "Eurostat LAU 2021"
      if v24 > 0:
        self.by_country_lau_name[cc][nm_lat][2024] = v24
        self.src_label[(nm_lat, 2024)] = "Eurostat LAU 2024"

      if cc == "PT" and lid:
        k = best_nm.get(("PT", lid[:4])) or lnm
        if k:
          kn = norm_name(to_latin_name(k))
          if v21 > 0: agg_groups[("PT", kn)][2021] += v21
          if v24 > 0: agg_groups[("PT", kn)][2024] += v24
      elif cc == "AT" and lid:
        gk = ("AT", lid[:3])
        first_nm.setdefault(gk, norm_name(f"{to_latin_name(lnm)} District"))
        if v21 > 0: agg_groups[("AT", first_nm[gk])][2021] += v21
        if v24 > 0: agg_groups[("AT", first_nm[gk])][2024] += v24
      elif cc == "PL" and lid:
        pk = lid[4:6] + lid[9:11] if len(lid) >= 11 else lid[:4]
        gk = ("PL", pk)
        first_nm.setdefault(gk, norm_name(f"{to_latin_name(lnm)} County"))
        if v21 > 0: agg_groups[("PL", first_nm[gk])][2021] += v21
        if v24 > 0: agg_groups[("PL", first_nm[gk])][2024] += v24
      elif cc == "EL" and lid:
        gk = ("EL", lid[:4])
        first_nm.setdefault(gk, nm_lat)
        if v21 > 0: agg_groups[("EL", first_nm[gk])][2021] += v21
        if v24 > 0: agg_groups[("EL", first_nm[gk])][2024] += v24
      elif cc == "FR" and lid:
        a3 = gn["fr_a4_to_a3"].get(lid)
        if a3:
          fnm = best_nm.get(("FR", a3)) or a3
          if v21 > 0: agg_groups[("FR", norm_name(f"arrondissement of {fnm}"))][2021] += v21
          if v24 > 0: agg_groups[("FR", norm_name(f"arrondissement of {fnm}"))][2024] += v24
      elif cc == "CH" and lid:
        bfs = lid[2:].lstrip("0") if lid.startswith("CH") else lid.lstrip("0")
        bez = gn["ch_bfs_to_bez"].get(bfs)
        if bez:
          cnm = best_nm.get(("CH", bez)) or bez
          if v21 > 0: agg_groups[("CH", norm_name(f"{cnm} district"))][2021] += v21
          if v24 > 0: agg_groups[("CH", norm_name(f"{cnm} district"))][2024] += v24
      elif cc == "SK" and lid:
        okr = gn["sk_a3_to_a2"].get(lid)
        if okr:
          snm = best_nm.get(("SK", okr)) or okr
          if v21 > 0: agg_groups[("SK", norm_name(f"{snm} district"))][2021] += v21
          if v24 > 0: agg_groups[("SK", norm_name(f"{snm} district"))][2024] += v24
    con21.close()

    for (cc_tag, gkey), ymap in agg_groups.items():
      cc = cc_tag.split("_")[0]
      for yr, val in ymap.items():
        if val > 0:
          self.by_country_sub_name[cc][gkey][yr] = val
          self.src_label[(gkey, yr)] = "Eurostat LAU Aggregated"

  def _load_france_insee(self):
    """Load INSEE 1876-2023 commune populations aggregated to Dep/Reg/Arr."""
    insee_p = os.path.join(RAW_SRC, "insee_pop_hist_1876_2023.xlsx")
    rows = read_xlsx_rows(insee_p, 0)
    if len(rows) < 7:
      return
    hdr = rows[5]
    yr_cols = []
    for ci, col in enumerate(hdr):
      m = re.search(r"(18\d\d|19\d\d|20\d\d)", str(col))
      if m:
        yr_cols.append((ci, int(m.group(1))))

    from magnetic_adm23_layers import load_geonames_admin_lookup
    gn = load_geonames_admin_lookup()
    best_nm = gn["best_name"]

    dep_tot = defaultdict(lambda: defaultdict(float))
    arr_tot = defaultdict(lambda: defaultdict(float))
    for r in rows[6:]:
      if len(r) < 5:
        continue
      codgeo = str(r[0]).strip()
      dep = str(r[2]).strip().zfill(2)
      a3 = gn["fr_a4_to_a3"].get(codgeo)
      for ci, yr in yr_cols:
        if ci < len(r) and r[ci]:
          try:
            v = float(r[ci])
          except ValueError:
            continue
          if v > 0:
            dep_tot[dep][yr] += v
            if a3:
              arr_tot[a3][yr] += v

    sgf_codes = self.meta.get("french_sgf_codes", {})
    for dep, ymap in dep_tot.items():
      if dep in sgf_codes:
        nm_d = norm_name(sgf_codes[dep]["name"])
        for yr, val in ymap.items():
          self.by_country_name["FR"][nm_d][yr] = val
          self.src_label[(nm_d, yr)] = "INSEE Historical Census Series (1876-2023)"
    if "75" in dep_tot:
      for yr, val in dep_tot["75"].items():
        self.by_country_name["FR"]["paris"][yr] = val
        self.src_label[("paris", yr)] = "INSEE Historical Census Series (1876-2023)"
      for yr in dep_tot["75"]:
        seine_v = sum(dep_tot[d].get(yr, 0.0) for d in ("75", "92", "93", "94"))
        if seine_v > 0:
          self.by_country_name["FR"]["seine"][yr] = seine_v
          self.src_label[("seine", yr)] = "INSEE Historical Census Series (Seine 75+92+93+94)"
    if "78" in dep_tot:
      for yr in dep_tot["78"]:
        so_v = sum(dep_tot[d].get(yr, 0.0) for d in ("78", "91", "95"))
        if so_v > 0:
          self.by_country_name["FR"]["seine et oise"][yr] = so_v
          self.src_label[("seine et oise", yr)] = "INSEE Historical Census Series (Seine-et-Oise 78+91+95)"
    if "2A" in dep_tot or "2B" in dep_tot:
      for yr in set(dep_tot.get("2A", {})) | set(dep_tot.get("2B", {})):
        co_v = dep_tot.get("2A", {}).get(yr, 0.0) + dep_tot.get("2B", {}).get(yr, 0.0)
        if co_v > 0:
          self.by_country_name["FR"]["corse"][yr] = co_v
          self.src_label[("corse", yr)] = "INSEE Historical Census Series (Corse 2A+2B)"
    for a3, ymap in arr_tot.items():
      snm = best_nm.get(("FR", a3))
      if snm:
        nm_a = norm_name(f"arrondissement of {snm}")
        for yr, val in ymap.items():
          self.by_country_name["FR"][nm_a][yr] = val
          self.src_label[(nm_a, yr)] = "INSEE Historical Census Series (Arrondissement sum)"

  def _load_germany_censuses(self):
    """Load German Confederation 1848, Empire 1871-1914, Weimar/Reich 1926-1938, GDR 1969-1989."""
    def _unmoj(s):
      txt = str(s or "")
      if any(ch in txt for ch in ("Ã", "Â", "Ä", "Å")):
        try:
          return txt.encode("latin-1").decode("utf-8")
        except Exception:
          pass
      return txt

    for rel, yr, kfld in [
      ("scraped_central_de_cz/hgis_german_confederation_1848_states.geojson", 1848, "STAAT_NAME"),
      ("scraped_central_de_cz/hgis_german_empire_1871_states.geojson", 1871, "STAAT_NAME"),
      ("scraped_central_de_cz/hgis_prussian_provinces_1890.geojson", 1890, "PROV_NAME"),
      ("eu_hist_germany_1880.geojson", 1880, "REG_NAME"),
      ("eu_hist_germany_1914.geojson", 1910, "REG_NAME"),
    ]:
      staat_sum = defaultdict(float)
      with open(os.path.join(RAW_SRC, rel), encoding="utf-8", errors="replace") as fh:
        for ft in json.load(fh).get("features", []):
          pr = ft.get("properties", {})
          nm = _unmoj(pr.get(kfld, ""))
          pop = pr.get("INFO_01")
          if nm and pop and float(pop) > 0:
            n_k = stem_name(nm)
            self.by_country_name["DE"][n_k][yr] = float(pop)
            self.by_global_name[n_k][yr] = float(pop)
            self.src_label[(n_k, yr)] = "HGIS Germany (IEG Mainz)"
          st_nm = _unmoj(pr.get("STAAT_NAME", ""))
          if st_nm and pop and float(pop) > 0 and kfld == "REG_NAME":
            staat_sum[stem_name(st_nm)] += float(pop)
      for s_k, s_val in staat_sum.items():
        if s_k and s_val > 0:
          self.by_country_name["DE"][s_k][yr] = s_val
          self.by_global_name[s_k][yr] = s_val
          self.src_label[(s_k, yr)] = f"HGIS Germany State Census Sum ({yr})"

    # Weimar 1926-1938 Kreise
    with open(os.path.join(RAW_SRC, "scraped_central_de_cz/de_weimar_1926_1938_tax_revenues.tsv"), encoding="utf-8", errors="replace") as fh:
      for row in csv.DictReader(fh, delimiter="\t"):
        dnm = row.get("district", "")
        yr_s = row.get("year", "")
        pop_s = row.get("population", "")
        if dnm and yr_s.isdigit() and pop_s:
          try:
            v = float(pop_s)
            if v > 0:
              k = stem_name(dnm)
              self.by_country_name["DE"][k][int(yr_s)] = v
              self.src_label[(k, int(yr_s))] = "Statistisches Reichsamt (1926-1938)"
          except ValueError:
            pass

    # GDR 1969-1989 Kreise & Bezirke
    bez_sum = defaultdict(lambda: defaultdict(float))
    with open(os.path.join(RAW_SRC, "scraped_central_de_cz/de_gdr_1989_county_panel.tsv"), encoding="utf-8", errors="replace") as fh:
      for row in csv.DictReader(fh, delimiter="\t"):
        st = row.get("state", "")
        cty = row.get("county", "")
        yr_s = row.get("year", "")
        pop_s = row.get("pop_total", "")
        if yr_s.isdigit() and pop_s:
          try:
            v = float(pop_s)
            if v > 0:
              yr = int(yr_s)
              if cty:
                k = stem_name(cty)
                self.by_country_name["DE"][k][yr] = v
                self.src_label[(k, yr)] = "GDR Statistical Yearbook County Panel (1969-1989)"
              if st:
                bez_sum[stem_name(st)][yr] += v
          except ValueError:
            pass
    for bnm, ymap in bez_sum.items():
      for yr, val in ymap.items():
        self.by_country_name["DE"][bnm][yr] = val
        self.src_label[(bnm, yr)] = "GDR Statistical Yearbook Bezirk Sum (1969-1989)"

  def _load_austria_hungary_cz(self):
    """Load GISta Hungary 1869/1880/1910, Austrian Silesia 1910, and Czech 1921-1991 censuses."""
    # Hungary GISta 1910 jarasok -> IDMegye map
    jar_to_megye = {}
    with open(os.path.join(RAW_SRC, "scraped_balkans_ottoman/gista_hungary_1910_jarasok_districts_wgs84.geojson"), encoding="utf-8") as fh:
      for ft in json.load(fh).get("features", []):
        pr = ft.get("properties", {})
        if pr.get("IDJaras") and pr.get("IDMegye"):
          jar_to_megye[pr["IDJaras"]] = pr["IDMegye"]
    megye_id_to_name = {}
    with open(os.path.join(RAW_SRC, "scraped_balkans_ottoman/gista_hungary_1910_varmegyek_counties_wgs84.geojson"), encoding="utf-8") as fh:
      for ft in json.load(fh).get("features", []):
        pr = ft.get("properties", {})
        if pr.get("IDMegye") and pr.get("Megye_1910"):
          megye_id_to_name[pr["IDMegye"]] = norm_name(pr["Megye_1910"])

    hu_xlsx = os.path.join(RAW_SRC, "scraped_balkans_ottoman/gista_hungary_1910_jaras_census_data.xlsx")
    s1 = read_xlsx_rows(hu_xlsx, 0)
    s2 = read_xlsx_rows(hu_xlsx, 1)
    s4 = read_xlsx_rows(hu_xlsx, 3)

    megye_sums = defaultdict(lambda: defaultdict(float))
    if s1:
      h1 = s1[0]
      idx_jnm = next((i for i, c in enumerate(h1) if "Jaras_1910" in c), 0)
      idx_jid = next((i for i, c in enumerate(h1) if "IDJaras1910" in c), 1)
      idx_p10 = next((i for i, c in enumerate(h1) if "jelen_nep" in c), -1)
      if idx_p10 >= 0:
        for r in s1[1:]:
          if idx_p10 < len(r) and r[idx_p10]:
            try:
              v = float(r[idx_p10])
              jnm = stem_name(r[idx_jnm])
              jid = str(r[idx_jid]).strip()
              if v > 0 and jnm:
                self.by_country_name["AH"][jnm][1910] = v
                self.src_label[(jnm, 1910)] = "GISta Hungarorum 1910 Census"
                mid = jar_to_megye.get(jid)
                if mid in megye_id_to_name:
                  megye_sums[megye_id_to_name[mid]][1910] += v
            except ValueError:
              pass
    if s4:
      h4 = s4[0]
      idx_p80 = next((i for i, c in enumerate(h4) if "1880" in c and "NEPESSEG" in c), -1)
      if idx_p80 >= 0:
        for r in s4[1:]:
          if idx_p80 < len(r) and r[idx_p80]:
            try:
              v = float(r[idx_p80])
              jnm = stem_name(r[0])
              jid = str(r[1]).strip()
              if v > 0 and jnm:
                self.by_country_name["AH"][jnm][1880] = v
                self.src_label[(jnm, 1880)] = "GISta Hungarorum 1880 Census"
                mid = jar_to_megye.get(jid)
                if mid in megye_id_to_name:
                  megye_sums[megye_id_to_name[mid]][1880] += v
            except ValueError:
              pass
    for mnm, ymap in megye_sums.items():
      for yr, val in ymap.items():
        self.by_country_name["AH"][mnm][yr] = val
        self.by_global_name[mnm][yr] = val
        self.src_label[(mnm, yr)] = f"GISta Hungarorum {yr} County Sum"

    # Austrian Silesia 1910
    with open(os.path.join(RAW_SRC, "scraped_central_de_cz/ah_austrian_silesia_1910_court_districts.geojson"), encoding="utf-8") as fh:
      for ft in json.load(fh).get("features", []):
        pr = ft.get("properties", {})
        if pr.get("Nger_10DL") and pr.get("P_10DL"):
          k = stem_name(pr["Nger_10DL"])
          self.by_global_name[k][1910] = float(pr["P_10DL"])
          self.src_label[(k, 1910)] = "Harvard Dataverse Austrian Silesia 1910 Census"

    # Czech censuses from URRLAB GeoJSONs (keep Kraje at ADM1, Okresy at ADM2/3)
    cz_kraj_aliases = {
      "prazsky": ["praha", "prague"],
      "ceskobudejovicky": ["ceske budejovice"],
      "plzensky": ["plzen"],
      "karlovarsky": ["karlovy vary"],
      "ustecky": ["usti nad labem"],
      "liberecky": ["liberec"],
      "hradecky": ["hradec kralove"],
      "pardubicky": ["pardubice"],
      "jihlavsky": ["jihlava"],
      "brnensky": ["brno"],
      "olomoucky": ["olomouc"],
      "gottwaldovsky": ["gottwaldov", "zlin"],
      "ostravsky": ["ostrava"],
    }
    for rel, yr, fld in [
      ("scraped_central_de_cz/cz_1921_soudni_okresy.geojson", 1921, "o_po"),
      ("scraped_central_de_cz/cz_1930_soudni_okresy.geojson", 1930, "o_po"),
      ("scraped_central_de_cz/cz_1947_pol_okresy.geojson", 1947, "o_po"),
      ("scraped_central_de_cz/cz_1950_kraje.geojson", 1950, "o_po"),
      ("scraped_central_de_cz/cz_1950_okresy.geojson", 1950, "o_po"),
      ("scraped_central_de_cz/cz_1961_okresy.geojson", 1961, "o_bo"),
      ("scraped_central_de_cz/cz_1980_okresy.geojson", 1980, "o_po"),
      ("scraped_central_de_cz/cz_1991_kraje.geojson", 1991, "o_po"),
      ("scraped_central_de_cz/cz_1991_okresy.geojson", 1991, "o_po"),
    ]:
      is_kraj = "_kraje." in rel
      with open(os.path.join(RAW_SRC, rel), encoding="utf-8") as fh:
        for ft in json.load(fh).get("features", []):
          pr = ft.get("properties", {})
          if pr.get("NAZEV") and pr.get(fld):
            v = float(pr[fld])
            if v > 0:
              k = stem_name(pr["NAZEV"])
              if is_kraj:
                self.by_country_name["CZ"][k][yr] = v
                self.by_global_name[k][yr] = v
                self.src_label[(k, yr)] = f"Czech Statistical Office {yr} Census"
                for ak in cz_kraj_aliases.get(k, ()):
                  self.by_country_name["CZ"][ak][yr] = v
                  self.src_label[(ak, yr)] = f"Czech Statistical Office {yr} Census"
              else:
                self.by_country_sub_name["CZ"][k][yr] = v
                self.src_label[(k, yr)] = f"Czech Statistical Office {yr} Census"

  def _load_uk_ireland(self):
    """Load UK historic counties (1801-1971), EW 1831, ONS nations/regions, and CSO Ireland."""
    for cty, ymap in UK_HIST_COUNTY_POP.items():
      k = stem_name(cty)
      for yr, val in ymap.items():
        self.by_country_name["UK"][k][yr] = float(val)
        self.by_global_name[k][yr] = float(val)
        self.src_label[(k, yr)] = "UK Census Historical Series (1801-1971)"

    with open(os.path.join(RAW_SRC, "scraped_nordics_uk/england_wales_historic_counties_1831_zenodo24134590.geojson"), encoding="utf-8") as fh:
      for ft in json.load(fh).get("features", []):
        pr = ft.get("properties", {})
        if pr.get("county") and pr.get("pop1831"):
          k = stem_name(pr["county"])
          self.by_country_name["UK"][k][1831] = float(pr["pop1831"])
          self.src_label[(k, 1831)] = "1831 Census of Great Britain"

    # England & Wales ONS Regions 1971-2018 (Table 1-4 -> Table 1 has Standard Statistical Regions)
    ew_xlsx = os.path.join(RAW_SRC, "scraped_nordics_uk/england_wales_ons_regional_population_1971_2018.xlsx")
    ew_rows = read_xlsx_rows(ew_xlsx, 3)  # Table 1
    cur_yr = None
    for r in ew_rows:
      if r and re.fullmatch(r"(19\d\d|20\d\d)", str(r[0]).strip()):
        cur_yr = int(str(r[0]).strip())
      elif cur_yr and len(r) >= 3 and r[1] and r[2]:
        try:
          v = float(r[2])
          if v > 1000:
            k = stem_name(r[1])
            self.by_country_name["UK"][k][cur_yr] = v
            self.src_label[(k, cur_yr)] = "ONS Regional Population Estimates (1971-2018)"
        except ValueError:
          pass

    # UK ONS Nations (Table 1=UK [3], Table 7=England & Wales [9], Table 10=England [12], Table 12=Wales [14], Table 14=Scotland [16], Table 17=Northern Ireland [19])
    uk_xlsx = os.path.join(RAW_SRC, "scraped_nordics_uk/uk_ons_population_estimates_1838_2018.xlsx")
    for s_idx, nat_key in [(3, "united kingdom"), (12, "england"), (14, "wales"), (16, "scotland"), (19, "northern ireland")]:
      rows = read_xlsx_rows(uk_xlsx, s_idx)
      for r in rows:
        if len(r) >= 2 and "Mid-" in str(r[0]):
          m = re.search(r"(\d{4})", str(r[0]))
          if m:
            try:
              v = float(r[1])
              if v > 1000:
                self.by_country_name["UK"][nat_key][int(m.group(1))] = v
                self.src_label[(nat_key, int(m.group(1)))] = "ONS Mid-Year Population Estimates"
            except ValueError:
              pass
    # Backfill England 1838-1970 from Table 7 (England and Wales) minus Wales series
    ew_rows = read_xlsx_rows(uk_xlsx, 9)
    wales_map = self.by_country_name["UK"].get("wales", {})
    for r in ew_rows:
      if len(r) >= 2 and "Mid-" in str(r[0]):
        m = re.search(r"(\d{4})", str(r[0]))
        if m:
          yr_ew = int(m.group(1))
          if yr_ew < 1971:
            try:
              v_ew = float(r[1])
              w_val, _ = interp_series(wales_map, yr_ew, 30)
              if v_ew > 1000 and w_val and v_ew > w_val:
                self.by_country_name["UK"]["england"][yr_ew] = v_ew - w_val
                self.src_label[("england", yr_ew)] = "ONS Historical Series (England & Wales minus Wales)"
            except ValueError:
              pass

    # CSO Ireland 1841-2016
    with open(os.path.join(RAW_SRC, "cso_ireland_cna13_1841_2016.csv"), encoding="utf-8-sig") as fh:
      for row in csv.DictReader(fh):
        if row.get("Sex") != "Both sexes" or row.get("STATISTIC") != "CNA13C1":
          continue
        cty = row.get("Province or County", "")
        yr_s = row.get("CensusYear", "")
        val_s = row.get("VALUE", "")
        if cty and yr_s.isdigit() and val_s:
          try:
            v = float(val_s)
            if v > 0:
              k = stem_name(cty.replace(" (part of)", ""))
              self.by_country_name["IE"][k][int(yr_s)] = v
              self.by_global_name[k][int(yr_s)] = v
              self.src_label[(k, int(yr_s))] = f"CSO Ireland Census {yr_s}"
          except ValueError:
            pass

  def _load_nordics(self):
    """Load SCB Sweden, SSB Norway, StatBank/DigDag Denmark, StatFin Finland, Hagstofa Iceland."""
    # Sweden 1968-2024
    with open(os.path.join(RAW_SRC, "scraped_nordics_uk/sweden_scb_lan_population_1968_2024.csv"), encoding="utf-8-sig", errors="replace") as fh:
      rdr = csv.reader(fh)
      hdr = next(rdr, [])
      yr_cols = [(i, int(c[:4])) for i, c in enumerate(hdr) if len(c) >= 4 and c[:4].isdigit()]
      for r in rdr:
        if not r:
          continue
        nm = stem_name(re.sub(r"^\d+\s+", "", r[0]))
        for ci, yr in yr_cols:
          if ci < len(r) and r[ci].isdigit():
            self.by_country_name["SE"][nm][yr] = float(r[ci])
            self.src_label[(nm, yr)] = "Statistics Sweden (SCB 1968-2024)"

    # Norway SSB 1951-2026 & HistStat 1801-2001
    with open(os.path.join(RAW_SRC, "scraped_nordics_uk/norway_ssb_06913_county_population_1951_2026.csv"), encoding="utf-8-sig", errors="replace") as fh:
      for r in csv.reader(fh):
        if len(r) >= 4 and r[1].isdigit() and r[3].isdigit():
          nm = stem_name(re.sub(r"^\d+\s+", "", r[0]))
          self.by_country_name["NO"][nm][int(r[1])] = float(r[3])
          self.src_label[(nm, int(r[1]))] = "Statistics Norway (SSB 06913)"

    # Denmark Amter 1787-1921 & Parishes 1787-1901 & StatBank 1971-2002
    with open(os.path.join(RAW_SRC, "scraped_nordics_uk/denmark_historic_amter_census_1787_1921_digdag.csv"), encoding="utf-8") as fh:
      for row in csv.DictReader(fh):
        if row.get("amt") and row.get("year", "").isdigit() and row.get("population"):
          k = stem_name(row["amt"])
          self.by_country_name["DK"][k][int(row["year"])] = float(row["population"])
          self.src_label[(k, int(row["year"]))] = "DigDag Danish Historical Census"

    # Finland StatFin municipalities 1972-2025 & national 1750-2025
    with open(os.path.join(RAW_SRC, "scraped_nordics_uk/finland_statfin_11re_municipalities_1972_2025.csv"), encoding="utf-8-sig", errors="replace") as fh:
      rdr = csv.reader(fh)
      hdr = next(rdr, [])
      yr_cols = [(i, int(re.search(r"(\d{4})", c).group(1))) for i, c in enumerate(hdr) if re.search(r"(\d{4})", c)]
      for r in rdr:
        if not r:
          continue
        k = stem_name(r[0])
        for ci, yr in yr_cols:
          if ci < len(r) and r[ci].isdigit():
            self.by_country_name["FI"][k][yr] = float(r[ci])
            self.src_label[(k, yr)] = "Statistics Finland (StatFin 11re)"

    with open(os.path.join(RAW_SRC, "scraped_nordics_uk/finland_statfin_11rb_national_1750_2025.csv"), encoding="utf-8-sig", errors="replace") as fh:
      rdr = csv.reader(fh)
      next(rdr, None)
      for r in rdr:
        if len(r) >= 2 and r[0].isdigit() and r[1].isdigit():
          self.by_country_name["FI"]["finland_total"][int(r[0])] = float(r[1])

    # Iceland 1901-1990
    with open(os.path.join(RAW_SRC, "scraped_nordics_uk/iceland_hagstofa_municipalities_census_1901_1990.csv"), encoding="utf-8-sig", errors="replace") as fh:
      rdr = csv.reader(fh)
      hdr = next(rdr, [])
      yr_cols = [(i, int(c[:4])) for i, c in enumerate(hdr) if len(c) >= 4 and c[:4].isdigit()]
      for r in rdr:
        if not r:
          continue
        k = stem_name(r[0])
        for ci, yr in yr_cols:
          if ci < len(r) and r[ci].isdigit():
            self.by_country_name["IS"][k][yr] = float(r[ci])
            self.src_label[(k, yr)] = "Statistics Iceland (Hagstofa)"

  def _load_italy_iberia_benelux(self):
    """Load Italy DEMOPAST 1861-1971, Spain 1812, NL HDNG 1830-1960, BE UCLouvain, LU STATEC."""
    for yr in (1861, 1871, 1881, 1901, 1911, 1921, 1931, 1936, 1951, 1961, 1971):
      prov_sums = defaultdict(float)
      reg_sums = defaultdict(float)
      with open(os.path.join(RAW_SRC, f"demopast_italy/census_{yr}.csv"), encoding="utf-8-sig") as fh:
        for row in csv.DictReader(fh):
          p = row.get("province", "").strip()
          t_s = row.get("total", "")
          if p and t_s:
            try:
              v = float(t_s)
              prov_sums[p] += v
            except ValueError:
              pass
      for p, tot in prov_sums.items():
        if tot > 0:
          k = stem_name(p)
          self.by_country_name["IT"][k][yr] = tot
          self.src_label[(k, yr)] = f"ISTAT DEMOPAST Census {yr}"
          reg = ITALY_PROV_TO_REGION.get(p)
          if reg:
            reg_sums[stem_name(reg)] += tot
      for reg_k, rtot in reg_sums.items():
        self.by_country_name["IT"][reg_k][yr] = rtot
        self.src_label[(reg_k, yr)] = f"ISTAT DEMOPAST Regional Sum {yr}"

    # Spain 1812
    with open(os.path.join(RAW_SRC, "scraped_south_ancient/spain_antiguo_regimen/spain_provincias_1812_antiguo_regimen_poblacion.csv"), encoding="utf-8-sig") as fh:
      for row in csv.DictReader(fh):
        nm = row.get("provincia") or row.get("Provincia") or row.get("nombre") or ""
        pop = row.get("poblacion") or row.get("Poblacion") or row.get("total") or ""
        if nm and pop:
          try:
            self.by_country_name["ES"][stem_name(nm)][1812] = float(pop)
          except ValueError:
            pass

    # Netherlands HDNG (amsterdamcode -> name via nl_1880_municipalities_nlgis.geojson)
    am_to_name = {}
    for nl_fn in ("scraped_fr_benelux/nl_1880_municipalities_nlgis.geojson", "scraped_fr_benelux/nl_1985_municipalities_nlgis.geojson"):
      with open(os.path.join(RAW_SRC, nl_fn), encoding="utf-8") as fh:
        for ft in json.load(fh).get("features", []):
          pr = ft.get("properties", {})
          if pr.get("amsterdamcode") and pr.get("name"):
            am_to_name[str(pr["amsterdamcode"])] = stem_name(pr["name"])
    nl_tot = defaultdict(lambda: defaultdict(float))
    for fn_g in ("scraped_fr_benelux/nl_nlgis_population_male_hdng.tsv", "scraped_fr_benelux/nl_nlgis_population_female_hdng.tsv"):
      with open(os.path.join(RAW_SRC, fn_g), encoding="utf-8") as fh:
        for row in csv.DictReader(fh, delimiter="\t"):
          yr_s = row.get("year", "")
          ac = str(row.get("amsterdam_code", "")).strip()
          vs = row.get("value", "")
          if yr_s.isdigit() and ac in am_to_name and vs:
            try:
              nl_tot[am_to_name[ac]][int(yr_s)] += float(vs)
            except ValueError:
              pass
    for nm, ymap in nl_tot.items():
      for yr, val in ymap.items():
        if val > 0:
          self.by_country_name["NL"][nm][yr] = val
          self.src_label[(nm, yr)] = "NLGIS HDNG Municipal Census"

    # Belgium UCLouvain 1832-2025
    be_rows = read_xlsx_rows(os.path.join(RAW_SRC, "scraped_fr_benelux/be_population_regions_1832_2025_uclouvain.xlsx"), 0)
    for r in be_rows[2:]:
      if len(r) >= 4 and str(r[0]).isdigit():
        yr = int(r[0])
        for ci, rk in [(1, "flanders"), (2, "wallonia"), (3, "brussels")]:
          if ci < len(r) and r[ci]:
            try:
              self.by_country_name["BE"][rk][yr] = float(r[ci])
              self.src_label[(rk, yr)] = "UCLouvain Regional Population Series (1832-2025)"
            except ValueError:
              pass

    # Luxembourg STATEC 1821-2026
    with open(os.path.join(RAW_SRC, "scraped_fr_benelux/lu_population_cantons_communes_1821_2026_statec.csv"), encoding="utf-8-sig") as fh:
      for row in csv.DictReader(fh):
        nm = row.get("Canton", "")
        yr_s = row.get("TIME_PERIOD", "")
        vs = row.get("OBS_VALUE", "")
        if nm and yr_s.isdigit() and vs:
          try:
            v = float(vs)
            if v > 0:
              k = stem_name(nm)
              self.by_country_name["LU"][k][int(yr_s)] = v
              self.src_label[(k, int(yr_s))] = "STATEC Luxembourg"
          except ValueError:
            pass

  def _load_poland_romania_balkans(self):
    """Load Poland 1900/1921/1931, Romania 1930, Yugoslavia 1921 & Bosnia 1991, Baltics."""
    for rel, yr, kfld, pfld in [
      ("scraped_plc_baltics/ihpan_poland_1900_powiaty_stats.geojson", 1900, "nazwa_pow", "P1_tab1_stat_D"),
      ("scraped_plc_baltics/ihpan_poland_1900_gubernias_stats.geojson", 1900, "GR_stat_B", "GR_tab1_stat_C"),
      ("scraped_plc_baltics/ihpan_iirp_1921_powiaty_stats.geojson", 1921, "nazwa", "P2_tab2_stat_D"),
      ("scraped_plc_baltics/ihpan_iirp_1921_voivodeships_stats.geojson", 1921, "w_stat_b", "w_tab1_stat_c"),
      ("scraped_plc_baltics/ihpan_iirp_1931_powiaty_stats.geojson", 1931, "nazwa", "P2_tab2_stat_Q"),
      ("scraped_plc_baltics/ihpan_iirp_1931_voivodeships_stats.geojson", 1931, "W_stat_B", "W_tab1_stat_P"),
    ]:
      is_powiat = "_powiaty_" in rel
      with open(os.path.join(RAW_SRC, rel), encoding="utf-8") as fh:
        for ft in json.load(fh).get("features", []):
          pr = ft.get("properties", {})
          if pr.get(kfld) and pr.get(pfld):
            try:
              v = float(pr[pfld])
              if v > 0:
                k = stem_name(pr[kfld])
                if is_powiat:
                  self.by_country_sub_name["PL"][k][yr] = v
                else:
                  self.by_country_name["PL"][k][yr] = v
                  self.by_global_name[k][yr] = v
                self.src_label[(k, yr)] = f"IH PAN Poland {yr} Census"
            except (ValueError, TypeError):
              pass

    # Romania 1930 Judete & Plasi
    with open(os.path.join(RAW_SRC, "scraped_balkans_ottoman/dalsuk_ottoman_romania__data_ro_1930.tsv"), encoding="utf-8") as fh:
      for row in csv.DictReader(fh, delimiter="\t"):
        if row.get("nume") and row.get("pop_tot"):
          k = stem_name(row["nume"])
          self.by_country_name["RO"][k][1930] = float(row["pop_tot"])
          self.src_label[(k, 1930)] = "ROHGIS 1930 Census"
    with open(os.path.join(RAW_SRC, "scraped_balkans_ottoman/rohgis_rohgis_plasi_1929_1933_wgs84.geojson"), encoding="utf-8") as fh:
      for ft in json.load(fh).get("features", []):
        pr = ft.get("properties", {})
        if pr.get("Nume") and pr.get("Pop_1930"):
          k = stem_name(pr["Nume"])
          self.by_country_name["RO"][k][1930] = float(pr["Pop_1930"])
          self.src_label[(k, 1930)] = "ROHGIS Plasi 1930 Census"

    # Yugoslavia 1921 & Bosnia 1991
    with open(os.path.join(RAW_SRC, "scraped_balkans_ottoman/yugoslavia_1921_census_districts_demography_dataverse.tsv"), encoding="utf-8") as fh:
      for row in csv.DictReader(fh, delimiter="\t"):
        if row.get("county") and row.get("total_population"):
          try:
            v = float(row["total_population"])
            if v > 0:
              k = stem_name(row["county"])
              self.by_country_name["YU"][k][1921] = v
              self.src_label[(k, 1921)] = "Kingdom of SCS 1921 Census"
          except ValueError:
            pass
    with open(os.path.join(RAW_SRC, "scraped_balkans_ottoman/dataverse_bosnia_1991_municipalities__municipalities_wgs84.geojson"), encoding="utf-8") as fh:
      for ft in json.load(fh).get("features", []):
        pr = ft.get("properties", {})
        if pr.get("Municip"):
          v = sum(float(pr.get(c) or 0) for c in ("MOSLEMS91", "SERBS91", "CROATS91"))
          if v > 0:
            v *= 1.075  # account for Yugoslavs/Others ~7.5% in 1991 Bosnia census
            k = stem_name(pr["Municip"])
            self.by_country_name["BA"][k][1991] = v
            self.src_label[(k, 1991)] = "Bosnia 1991 Census"

    # Estonia censuses 1881-2021 & annual series 1919-2026
    with open(os.path.join(RAW_SRC, "scraped_plc_baltics/estonia_stat_censuses_1881_2021.csv"), encoding="utf-8-sig") as fh:
      rdr = csv.reader(fh)
      hdr = next(rdr, [])
      for r in rdr:
        if len(r) >= 3 and r[0] == "Age total" and r[1] == "Males and females":
          for ci in range(2, len(hdr)):
            if hdr[ci].isdigit() and ci < len(r) and r[ci].isdigit():
              yr = int(hdr[ci])
              self.by_global_name["estonia"][yr] = float(r[ci])
              self.src_label[("estonia", yr)] = "Statistics Estonia Censuses (1881-2021)"
    with open(os.path.join(RAW_SRC, "scraped_plc_baltics/estonia_stat_population_1919_2026.csv"), encoding="utf-8-sig") as fh:
      for row in csv.DictReader(fh):
        if row.get("Sex") == "Males and females" and str(row.get("Year", "")).isdigit():
          vs = row.get("Age groups total", "")
          if str(vs).isdigit():
            yr = int(row["Year"])
            self.by_global_name["estonia"][yr] = float(vs)
            self.src_label[("estonia", yr)] = "Statistics Estonia Population Series (1919-2026)"

    # Latvia CSB 1967-2022
    with open(os.path.join(RAW_SRC, "scraped_plc_baltics/latvia_csb_subnational_population_1967_2022.csv"), encoding="utf-8-sig") as fh:
      rdr = csv.reader(fh)
      hdr = next(rdr, [])
      yr_cols = [(i, int(c)) for i, c in enumerate(hdr) if c.isdigit()]
      for r in rdr:
        if r and len(r) > 2:
          k = stem_name(r[1])
          for ci, yr in yr_cols:
            if ci < len(r) and r[ci].isdigit():
              self.by_country_name["LV"][k][yr] = float(r[ci])
              self.src_label[(k, yr)] = "CSB Latvia"

  def _load_roman_and_early(self):
    """Load Roman, medieval, early-modern, and HGIS benchmark census tables."""
    for pnm, ymap in ROMAN_PROVINCE_POP.items():
      if isinstance(ymap, dict):
        for nm_key in {norm_name(pnm), stem_name(pnm)}:
          if not nm_key:
            continue
          for yr, val in ymap.items():
            self.by_global_name[nm_key].setdefault(int(yr), float(val))
            self.src_label.setdefault((nm_key, int(yr)), "Scheidel 2007 / Frier 2000 (Roman Provincial Estimates)")

    for shire, val in DOMESDAY_1086_SHIRES.items():
      for nm_key in {norm_name(shire.replace("_", " ")), stem_name(shire.replace("_", " "))}:
        if not nm_key:
          continue
        self.by_country_name["UK"][nm_key].setdefault(1086, float(val))
        self.src_label.setdefault((nm_key, 1086), "Domesday Book (1086, Darby 1977)")

    global_tables = (
      (HRE_CIRCLES_POP, "HRE Reichskreise Historical Demography"),
      (HABSBURG_CROWNLANDS_POP, "Habsburg Cisleithania & Transleithania Censuses"),
      (POLITY_HIST_POP, "Historical National Demography (McEvedy-Jones / Maddison / Mitchell)"),
    )
    for tbl, src in global_tables:
      for nm, ymap in tbl.items():
        if isinstance(ymap, dict):
          for nm_key in {norm_name(nm), stem_name(nm)}:
            if not nm_key:
              continue
            for yr, val in ymap.items():
              self.by_global_name[nm_key].setdefault(int(yr), float(val))
              self.src_label.setdefault((nm_key, int(yr)), src)

    country_tables = (
      ("SE", SWEDEN_LAN_POP, "SCB / Tabellverket Historical County Series"),
      ("CH", SWISS_CANTONS_POP, "BFS / HLS Swiss Cantonal Censuses"),
      ("NL", NL_PROVINCES_POP, "CBS / HDNG Dutch Provincial Censuses"),
      ("BE", BE_PROVINCES_POP, "Statbel / INS Belgian Provincial Censuses"),
      ("AT", AT_LANDER_POP, "Statistik Austria Bundesländer Series"),
      ("DE", DE_POSTWAR_LANDER_POP, "Statistisches Bundesamt / GDR Bundesländer Series"),
      ("PT", PT_DISTRITOS_POP, "INE Portugal Historical District Censuses"),
      ("SK", SLOVAK_KRAJE_1950_1991, "Czechoslovak / Slovak Kraj Censuses"),
      ("UK", UK_HIST_COUNTY_POP, "GB Census 1801-1989 (BPP / Vision of Britain)"),
    )
    for cc, tbl, src in country_tables:
      for nm, ymap in tbl.items():
        if isinstance(ymap, dict):
          for nm_key in {norm_name(nm), stem_name(nm)}:
            if not nm_key:
              continue
            for yr, val in ymap.items():
              self.by_country_name[cc][nm_key].setdefault(int(yr), float(val))
              self.src_label.setdefault((nm_key, int(yr)), src)

    for nm, ymap in BALKAN_MODERN_TOTALS.items():
      if isinstance(ymap, dict):
        for nm_key in {norm_name(nm), stem_name(nm)}:
          for yr, val in ymap.items():
            self.by_global_name[nm_key].setdefault(int(yr), float(val))
            self.src_label.setdefault((nm_key, int(yr)), "National Statistical Offices (Balkans / Moldova)")

    for xk_code, val in XK_DISTRICTS_2024.items():
      self.by_code[xk_code].setdefault(2024, float(val))
      self.src_label.setdefault((xk_code, 2024), "ASK Kosovo 2024 Census")

  def _load_parsed_hgis_censuses(self):
    """Load parsed Prussian (Galloway 1861-1910), French SGF (1801-1925), and Spanish (1842-2011) census tables."""
    # 1. Galloway Prussia Kreise & Regierungsbezirke (1861-1910)
    for yr in (1861, 1864, 1867, 1871, 1875, 1880, 1885, 1890, 1895, 1900, 1905, 1910):
      gp = os.path.join(PARSED_DIR, f"galloway_prussia_{yr}.csv")
      if not os.path.isfile(gp):
        continue
      rb_acc = defaultdict(float)
      rb_tot = {}
      with open(gp, encoding="utf-8", errors="replace") as fh:
        rdr = csv.DictReader(fh)
        cols = {c.lower(): c for c in (rdr.fieldnames or [])}
        c_rb = cols.get("rb")
        c_kr = cols.get("kreis")
        c_type = cols.get("type")
        c_pop = cols.get("pop") or cols.get("poptot")
        c_pm, c_pf = cols.get("popm"), cols.get("popf")
        for r in rdr:
          rb = str(r.get(c_rb, "")).strip().upper() if c_rb else ""
          kr = str(r.get(c_kr, "")).strip() if c_kr else ""
          tp = str(r.get(c_type, "")).strip() if c_type else "0"
          try:
            pop = float(r[c_pop]) if (c_pop and r.get(c_pop)) else (
              float(r.get(c_pm) or 0) + float(r.get(c_pf) or 0) if (c_pm and c_pf) else 0.0
            )
          except ValueError:
            continue
          if pop <= 0 or kr.upper() in ("", "TOTAL", "SUM MINUS PRU TOTAL") or rb in ("PRU", "RB", "KR"):
            if kr.upper() == "TOTAL" and rb in GALLOWAY_RB_TOKENS and pop > 0:
              rb_tot[rb] = pop
            continue
          if rb:
            rb_acc[rb] += pop
          k_norm = norm_name(kr)
          if not k_norm:
            continue
          if tp in ("2", "2.0"):
            k_keys = (f"{k_norm} stadtkreis", f"stadtkreis {k_norm}", f"kreisfreie stadt {k_norm}", f"{k_norm} urban district", f"{k_norm} city")
          elif tp in ("1", "1.0"):
            k_keys = (f"{k_norm} landkreis", f"landkreis {k_norm}", f"kreis {k_norm}")
          else:
            k_keys = (k_norm, f"kreis {k_norm}", f"{k_norm} district")
          src_kr = f"Galloway Prussia Database ({yr} Census)"
          for kk in k_keys:
            for cc_kr in ("DE", "PL"):
              self.by_country_name[cc_kr][kk].setdefault(yr, pop)
              self.src_label.setdefault((kk, yr), src_kr)
            self.by_global_name[kk].setdefault(yr, pop)
      for rb in set(rb_acc) | set(rb_tot):
        tot = rb_tot.get(rb) or rb_acc.get(rb, 0.0)
        tok = GALLOWAY_RB_TOKENS.get(rb)
        if tok and tot > 0:
          tn = norm_name(tok)
          for rk in {f"regierungsbezirk {tn}", f"{tn} regierungsbezirk", f"{tn} government region"}:
            self.by_country_name["DE"][rk].setdefault(yr, tot)
            self.by_global_name[rk].setdefault(yr, tot)
            self.src_label.setdefault((rk, yr), f"Galloway Prussia Database ({yr} Census)")

    # 2. French SGF Départements (1801-1925, backfilling pre-1876 INSEE gap)
    sgf_bad = (
      "portes", "fenetres", "routes", "ouvertures", "communes rurales", "depenses", "dépenses",
      "ressources", "ecoles", "écoles", "longueur", "imposition", "contributions",
      "francais d origine", "français d'origine", "rurale", "urbaine", "militaire", "comptee a part", "comptée à part",
    )
    for fn in ("sgf_france_dep_pop_1801_1876.csv", "sgf_france_dep_pop_1801_1925.csv"):
      fp = os.path.join(PARSED_DIR, fn)
      if not os.path.isfile(fp):
        continue
      by_tbl = defaultdict(dict)
      dep_names = {}
      with open(fp, encoding="utf-8-sig", errors="replace") as fh:
        for r in csv.DictReader(fh):
          vlib = (r.get("VAR_LIB") or "").lower()
          if "population" not in vlib or any(bad in vlib for bad in sgf_bad):
            continue
          try:
            yr = int(float(r["ANNEE_DONNEE"]))
            val = float(r["VAL"])
          except (KeyError, ValueError, TypeError):
            continue
          if val <= 0 or yr < 1800 or yr > 1930:
            continue
          code = str(r.get("CODGEO") or "").strip().zfill(2)
          lib = norm_name(r.get("LIBGEO") or "")
          if not code:
            continue
          if lib:
            dep_names[code] = lib
          by_tbl[(yr, r.get("SRC_DATA", ""), r.get("VAR_COD", ""))][code] = val
      best_yr = {}
      for (yr, _sd, _vc), cmap in by_tbl.items():
        score = (len(cmap), sum(cmap.values()))
        if yr not in best_yr or score > best_yr[yr][0]:
          best_yr[yr] = (score, cmap)
      for yr, (_sc_t, cmap) in best_yr.items():
        src_sgf = f"Statistique Générale de la France ({yr} Census)"
        for code, val in cmap.items():
          nid = FR_DEP_TO_NUTS3.get(code)
          if nid:
            self.by_code[nid].setdefault(yr, val)
            self.src_label.setdefault((nid, yr), src_sgf)
          dnm = dep_names.get(code, "")
          for fk in ({dnm, stem_name(dnm), f"departement {code}"} - {""}):
            self.by_country_name["FR"][fk].setdefault(yr, val)
            self.src_label.setdefault((fk, yr), src_sgf)

    # 3. Spain INE Historical Censuses (1842-2011: provincias, partidos judiciales, municipios)
    es_p = os.path.join(PARSED_DIR, "spain_hist_censos.csv")
    if os.path.isfile(es_p):
      es_prov = defaultdict(lambda: defaultdict(float))
      es_pj = defaultdict(lambda: defaultdict(float))
      es_mun = defaultdict(lambda: defaultdict(float))
      ncache = {}
      with open(es_p, encoding="utf-8-sig", errors="replace") as fh:
        for r in csv.DictReader(fh):
          try:
            yr = int(float(r["censo"]))
            v_s = r.get("phec") if (r.get("phec") and r.get("phec") != "NA") else r.get("pder")
            if not v_s or v_s == "NA":
              continue
            val = float(v_s)
          except (KeyError, ValueError, TypeError):
            continue
          if val <= 0:
            continue
          for raw_s, tgt_d in ((r.get("prov") or "", es_prov), (r.get("PJ") or "", es_pj), (r.get("municipio") or "", es_mun)):
            if not raw_s or raw_s == "NA":
              continue
            kn = ncache.get(raw_s)
            if kn is None:
              kn = norm_name(raw_s)
              ncache[raw_s] = kn
            if kn and kn != "na":
              tgt_d[kn][yr] += val
      for nm_d, fmt_list in ((es_prov, ("{k}", "provincia de {k}")), (es_pj, ("{k}", "partido judicial de {k}")), (es_mun, ("{k}",))):
        for k_es, ymap in nm_d.items():
          for yr, tot in ymap.items():
            src_es = f"INE Spain Historical Censuses ({yr})"
            for pat in fmt_list:
              ek = pat.format(k=k_es)
              self.by_country_name["ES"][ek].setdefault(yr, tot)
              self.src_label.setdefault((ek, yr), src_es)

    # 4. Denmark StatBank BEF1 Amter (1971-2002) & England/Wales 1831-1841 Counties
    dk_bef = os.path.join(RAW_SRC, "scraped_nordics_uk/denmark_statbank_bef1_amter_1971_2002.csv")
    if os.path.isfile(dk_bef):
      with open(dk_bef, encoding="utf-8-sig", errors="replace") as fh:
        for r in csv.DictReader(fh):
          try:
            yr = int(r["year"])
            val = float(r["population"])
          except (KeyError, ValueError, TypeError):
            continue
          amt = (r.get("amt") or "").replace("(excl. Christiansø)", "").strip()
          if not amt or amt.lower().startswith("all denmark") or val <= 0:
            continue
          for ak in ({norm_name(amt), stem_name(amt)} - {""}):
            self.by_country_name["DK"][ak].setdefault(yr, val)
            self.src_label.setdefault((ak, yr), f"Statistics Denmark BEF1 ({yr})")

    ew_1831 = os.path.join(RAW_SRC, "scraped_nordics_uk/england_wales_counties_1831_zenodo24134590.csv")
    if os.path.isfile(ew_1831):
      with open(ew_1831, encoding="utf-8-sig", errors="replace") as fh:
        for r in csv.DictReader(fh):
          cty = norm_name(r.get("county") or "")
          if not cty:
            continue
          for col, yr in (("pop1831", 1831), ("pop1841", 1841)):
            try:
              val = float(r.get(col) or 0)
            except ValueError:
              continue
            if val > 0:
              for uk in ({cty, stem_name(cty)} - {""}):
                self.by_country_name["UK"][uk].setdefault(yr, val)
                self.src_label.setdefault((uk, yr), f"UK Census {yr} (England & Wales Counties)")

    # 5. UK ONS Mid-Year Estimates (2015-2025 post-Brexit counties, UAs, council areas, NI LGDs, and regions)
    for rel_uk, src_uk in (
      ("uk_hist/uk_ons_counties_ua_2015_2025.csv", "ONS UK Mid-Year Estimates"),
      ("uk_hist/uk_ons_regions_2015_2025.csv", "ONS England Regions Mid-Year Estimates"),
    ):
      uk_p = os.path.join(RAW_SRC, rel_uk)
      if os.path.isfile(uk_p):
        with open(uk_p, encoding="utf-8-sig", errors="replace") as fh:
          for r in csv.DictReader(fh):
            try:
              yr = int(str(r.get("DATE_NAME") or "").strip())
              val = float(r.get("OBS_VALUE") or 0)
            except ValueError:
              continue
            nm_u = r.get("GEOGRAPHY_NAME") or ""
            if val <= 0 or not nm_u:
              continue
            for uk in ({norm_name(nm_u), stem_name(nm_u)} - {""}):
              self.by_country_name["UK"][uk][yr] = val
              self.src_label[(uk, yr)] = f"{src_uk} ({yr})"

  def lookup_direct(self, arg0_unit_name, arg1_year, arg2_cntr_hint=None, arg3_adm_level=None):
    """Attempt direct or log-linearly interpolated census lookup for one unit."""
    n_full = norm_name(arg0_unit_name)
    n_stem = stem_name(arg0_unit_name)

    # 1. Eurostat NUTS code match (country-scoped first to prevent BE/LU/NL/AT/IT collisions)
    if arg1_year >= 1988:
      for nm_try in (n_full, n_stem):
        nid = self.nuts_cc_name_to_code.get((arg2_cntr_hint, nm_try)) if arg2_cntr_hint else None
        if not nid and not arg2_cntr_hint:
          nid = self.nuts_name_to_code.get(nm_try)
        if nid and nid in self.by_code:
          val, tag = interp_series(self.by_code[nid], arg1_year, 12)
          if val is not None:
            rel = "census_direct" if tag[0] == "direct" else "interpolated_census"
            src = self.src_label.get((nid, tag[1]), "Eurostat DEMO_R_PJANAGGR3")
            return val, rel, src, (3.0 if rel == "census_direct" else 8.0)

    # 2. Country-scoped name lookup (restrict cross-country fallback to historical successor groups)
    hist_empire_map = {
      "HU": ("HU", "AH"), "SK": ("SK", "AH", "CS"), "CZ": ("CZ", "AH", "CS"),
      "HR": ("HR", "AH", "YU"), "SI": ("SI", "AH", "YU"), "AT": ("AT", "AH"),
      "BA": ("BA", "AH", "YU"), "RS": ("RS", "YU"), "ME": ("ME", "YU"), "MK": ("MK", "YU"), "XK": ("XK", "YU", "RS"),
      "PL": ("PL", "AH", "DE"), "RO": ("RO", "AH"), "IT": ("IT", "AH"), "FR": ("FR", "DE"),
    }
    if arg2_cntr_hint:
      cands = list(hist_empire_map.get(arg2_cntr_hint, (arg2_cntr_hint,)))
    else:
      cands = list(self.by_country_name.keys())
    if arg3_adm_level == 3:
      dict_order = (self.by_country_lau_name, self.by_country_sub_name, self.by_country_name)
    elif arg3_adm_level == 2:
      dict_order = (self.by_country_sub_name, self.by_country_name, self.by_country_lau_name)
    elif arg3_adm_level == 1:
      dict_order = (self.by_country_name,)
    else:
      dict_order = (self.by_country_name, self.by_country_sub_name, self.by_country_lau_name)
    for dmap in dict_order:
      for cc in cands:
        cmap = dmap.get(cc, {})
        for nm_try in (n_full, n_stem):
          if nm_try in cmap:
            max_gap = 12 if dmap is self.by_country_lau_name else (18 if arg1_year >= 1850 else (110 if arg1_year <= 1780 else 35))
            val, tag = interp_series(cmap[nm_try], arg1_year, max_gap)
            if val is not None:
              rel = "scholarly_estimate" if arg1_year <= 1780 else ("census_direct" if tag[0] == "direct" else "interpolated_census")
              src = self.src_label.get((nm_try, tag[1]), f"National Census Series ({cc})")
              return val, rel, src, (20.0 if arg1_year <= 1780 else (4.0 if rel == "census_direct" else 9.0))

    # 3. Global historical lookup
    for nm_try in (n_full, n_stem):
      if nm_try in self.by_global_name:
        val, tag = interp_series(self.by_global_name[nm_try], arg1_year, 110 if arg1_year <= 1780 else 35)
        if val is not None:
          rel = "scholarly_estimate" if arg1_year <= 1780 else ("census_direct" if tag[0] == "direct" else "interpolated_census")
          src = self.src_label.get((nm_try, tag[1]), "Historical Census / Scholarly Synthesis")
          return val, rel, src, (25.0 if arg1_year <= 1780 else 10.0)

    return None, "unenumerated", "", 100.0
