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
ATLAS_SUBADMIN_DIR = os.path.join(SVEA_ROOT, "histmap", "2.data_cleaning", "subadmin_Atlas")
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
  "subdelegation", "generalite", "principality", "duchy", "grand", "kingdom", "republic",
  "margraviate", "landgraviate", "electorate", "imperial", "archduchy", "crownland",
  "apskritis", "free", "autonomous", "greater", "of", "de", "di", "du", "des", "del", "della",
)


@lru_cache(maxsize=65536)
def norm_name(arg0_text):
  """Normalise a European place name to lowercase ASCII without accents."""
  txt = unicodedata.normalize("NFKD", str(arg0_text or "").replace("\x8d", "").replace("\x8f", "a"))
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
    self.nuts_cc_lvl_name_to_code = {}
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
            nlvl = {2: 0, 3: 1, 4: 2, 5: 3}.get(len(nid), 3)
            nf_n = norm_name(nm)
            ns_n = stem_name(nm)
            self.nuts_cc_name_to_code[(cc_n, nf_n)] = nid
            self.nuts_cc_name_to_code.setdefault((cc_n, ns_n), nid)
            self.nuts_cc_lvl_name_to_code[(cc_n, nlvl, nf_n)] = nid
            self.nuts_cc_lvl_name_to_code.setdefault((cc_n, nlvl, ns_n), nid)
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
      "cz_sk_nuts3_english",
    ):
      mp = self.meta.get(mkey, {})
      for k, v in mp.items():
        if isinstance(v, dict) and "name" in v:
          en_raw = v["name"]
        elif isinstance(v, str):
          en_raw = v
        else:
          continue
        en_n = norm_name(en_raw)
        en_s = stem_name(en_raw)
        k_n = norm_name(k)
        if len(k) <= 5 and k[:2].isupper():
          nid = k
        elif k_n in self.nuts_name_to_code:
          nid = self.nuts_name_to_code[k_n]
        else:
          nid = None
        if nid:
          cc_n = nid[:2]
          nlvl = {2: 0, 3: 1, 4: 2, 5: 3}.get(len(nid), 3)
          for nm_alias in ({en_n, en_s} - {""}):
            self.nuts_name_to_code[nm_alias] = nid
            self.nuts_cc_name_to_code[(cc_n, nm_alias)] = nid
            self.nuts_cc_lvl_name_to_code[(cc_n, nlvl, nm_alias)] = nid

    extra_nuts_aliases = [
      ("FI", "FI1B1", "Uusimaa"), ("FI", "FI1B1", "Itä-Uusimaa"),
      ("FI", "FI200", "Åland"), ("FI", "FI200", "Åland Islands"), ("FI", "FI200", "Ahvenanmaa"),
      ("HU", "HU11", "Budapest"), ("HU", "HU12", "Pest"),
      ("HU", "HU21", "Central Transdanubia"), ("HU", "HU22", "Western Transdanubia"),
      ("HU", "HU23", "Southern Transdanubia"), ("HU", "HU31", "Northern Hungary"),
      ("HU", "HU32", "Northern Great Plain"), ("HU", "HU33", "Southern Great Plain"),
      ("BG", "BG31", "Northwestern Bulgaria"), ("BG", "BG32", "North Central Bulgaria"),
      ("BG", "BG33", "Northeastern Bulgaria"), ("BG", "BG34", "Southeastern Bulgaria"),
      ("BG", "BG41", "Southwestern Bulgaria"), ("BG", "BG42", "South Central Bulgaria"),
      ("DE", "region hannover", "Hanover Region"),
      ("AT", "wien", "Vienna"), ("AT", "niederosterreich", "Lower Austria"),
      ("AT", "oberosterreich", "Upper Austria"), ("AT", "westliche obersteiermark", "Western Upper Styria"),
      ("AT", "ostliche obersteiermark", "Eastern Upper Styria"), ("AT", "west und sudsteiermark", "West and South Styria"),
      ("AT", "oststeiermark", "East Styria"), ("AT", "unterkarnten", "Lower Carinthia"),
      ("AT", "oberkarnten", "Upper Carinthia"), ("AT", "osttirol", "East Tyrol"),
      ("AT", "nordburgenland", "North Burgenland"), ("AT", "mittelburgenland", "Central Burgenland"),
      ("AT", "sudburgenland", "South Burgenland"), ("AT", "wiener umland nordteil", "Vienna Surroundings North"),
      ("AT", "wiener umland sudteil", "Vienna Surroundings South"), ("AT", "salzburg und umgebung", "Salzburg and Surroundings"),
      ("AT", "AT13", "Vienna"), ("AT", "AT130", "Vienna"),
      ("BE", "BE2", "Flemish Region"), ("BE", "BE3", "Walloon Region"),
      ("DK", "DK01", "Capital Region of Denmark"), ("DK", "DK03", "Region of Southern Denmark"),
      ("DK", "DK04", "Central Denmark Region"), ("DK", "DK05", "North Denmark Region"), ("DK", "DK02", "Region Zealand"),
      ("PT", "PT30", "Madeira"),
      ("ES", "ES61", "Andalusia"), ("ES", "ES53", "Balearic Islands"), ("ES", "ES70", "Canary Islands"),
      ("ES", "ES41", "Castile and León"), ("ES", "ES51", "Catalonia"), ("ES", "ES30", "Community of Madrid"),
      ("ES", "ES22", "Navarre"), ("ES", "ES21", "Basque Country"), ("ES", "ES52", "Valencian Community"),
      ("ES", "ES211", "Álava"), ("ES", "ES521", "Alicante"), ("ES", "ES522", "Castellón"),
      ("ES", "ES220", "Navarre"), ("ES", "ES213", "Biscay"), ("ES", "ES70_LP", "Las Palmas"),
      ("EL", "EL632", "Achaea"), ("EL", "EL631", "Aetolia-Acarnania"), ("EL", "EL651", "Argolis and Arcadia"),
      ("EL", "EL541", "Arta and Preveza"), ("EL", "EL641", "Boeotia"), ("EL", "EL303", "Central Athens"),
      ("EL", "EL622", "Corfu"), ("EL", "EL652", "Corinthia"), ("EL", "EL422", "Cyclades"),
      ("EL", "EL421", "Dodecanese"), ("EL", "EL305", "East Attica"), ("EL", "EL633", "Elis"),
      ("EL", "EL642", "Euboea"), ("EL", "EL531", "Grevena and Kozani"), ("EL", "EL431", "Heraklion"),
      ("EL", "EL412", "Ikaria and Samos"), ("EL", "EL623", "Ithaca and Cephalonia"), ("EL", "EL611", "Karditsa and Trikala"),
      ("EL", "EL653", "Laconia and Messenia"), ("EL", "EL612", "Larissa"), ("EL", "EL411", "Lesbos and Lemnos"),
      ("EL", "EL613", "Magnesia and Sporades"), ("EL", "EL301", "North Athens"), ("EL", "EL645", "Phocis"),
      ("EL", "EL644", "Phthiotis"), ("EL", "EL307", "Piraeus and Islands"), ("EL", "EL433", "Rethymno"),
      ("EL", "EL513", "Rhodope"), ("EL", "EL304", "South Athens"), ("EL", "EL515", "Thasos and Kavala"),
      ("EL", "EL302", "West Athens"), ("EL", "EL306", "West Attica"),
      ("BE", "BE1", "Brussels-Capital Region"), ("BE", "BE10", "Brussels-Capital Region"), ("BE", "BE100", "Brussels-Capital Region"),
      ("BE", "BE21", "Antwerp"), ("BE", "BE22", "Limburg"), ("BE", "BE23", "East Flanders"),
      ("BE", "BE24", "Flemish Brabant"), ("BE", "BE25", "West Flanders"),
      ("BE", "BE31", "Walloon Brabant"), ("BE", "BE32", "Hainaut"), ("BE", "BE33", "Liège"),
      ("BE", "BE34", "Luxembourg"), ("BE", "BE35", "Namur"),
      ("AT", "AT12", "Lower Austria"), ("AT", "AT21", "Carinthia"), ("AT", "AT22", "Styria"),
      ("AT", "AT31", "Upper Austria"), ("AT", "AT33", "Tyrol"),
      ("FI", "FI1B1", "Uusimaa"), ("FI", "FI1B1", "Helsinki-Uusimaa"),
      ("FI", "FI1C1", "Southwest Finland"), ("FI", "FI196", "Satakunta"),
      ("FI", "FI1C2", "Kanta-Häme"), ("FI", "FI1C2", "Tavastia Proper"),
      ("FI", "FI197", "Pirkanmaa"), ("FI", "FI1C3", "Päijät-Häme"), ("FI", "FI1C3", "Päijänne Tavastia"),
      ("FI", "FI1C4", "Kymenlaakso"), ("FI", "FI1C5", "South Karelia"), ("FI", "FI1D1", "South Savo"),
      ("FI", "FI1D2", "North Savo"), ("FI", "FI1D3", "North Karelia"), ("FI", "FI193", "Central Finland"),
      ("FI", "FI194", "South Ostrobothnia"), ("FI", "FI195", "Ostrobothnia"),
      ("FI", "FI1D5", "Central Ostrobothnia"), ("FI", "FI1D9", "North Ostrobothnia"),
      ("FI", "FI1D8", "Kainuu"), ("FI", "FI1D7", "Lapland"), ("FI", "FI200", "Åland"),
    ]
    for cc_a, key_or_nid, en_a in extra_nuts_aliases:
      nid_a = key_or_nid if (len(key_or_nid) <= 5 and key_or_nid[:2].isupper()) else self.nuts_cc_name_to_code.get((cc_a, key_or_nid))
      if nid_a:
        nlvl_a = {2: 0, 3: 1, 4: 2, 5: 3}.get(len(nid_a), 3)
        for nm_a in ({norm_name(en_a), stem_name(en_a)} - {""}):
          self.nuts_name_to_code[nm_a] = nid_a
          self.nuts_cc_name_to_code[(cc_a, nm_a)] = nid_a
          self.nuts_cc_lvl_name_to_code[(cc_a, nlvl_a, nm_a)] = nid_a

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

    # Synthesise Las Palmas NUTS-3 island aggregate (Fuerteventura ES704 + Gran Canaria ES705 + Lanzarote ES708)
    for yr_lp in sorted(set(self.by_code.get("ES705", {}))):
      if yr_lp in self.by_code.get("ES704", {}) and yr_lp in self.by_code.get("ES708", {}):
        self.by_code["ES70_LP"][yr_lp] = self.by_code["ES704"][yr_lp] + self.by_code["ES705"][yr_lp] + self.by_code["ES708"][yr_lp]
        self.src_label[("ES70_LP", yr_lp)] = "Eurostat DEMO_R_PJANAGGR3 (Island Sum)"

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
      target_dict = self.by_country_sub_name["DE"] if kfld == "REG_NAME" else self.by_country_name["DE"]
      with open(os.path.join(RAW_SRC, rel), encoding="utf-8", errors="replace") as fh:
        for ft in json.load(fh).get("features", []):
          pr = ft.get("properties", {})
          nm = _unmoj(pr.get(kfld, ""))
          pop = pr.get("INFO_01")
          if nm and pop and float(pop) > 0:
            n_k = stem_name(nm)
            if kfld == "PROV_NAME" and n_k == "sachsen":
              for pk_sax in ("province of saxony", "prussian saxony", "provinz sachsen"):
                target_dict[pk_sax][yr] = float(pop)
                self.src_label[(pk_sax, yr)] = "HGIS Germany (IEG Mainz)"
            else:
              target_dict[n_k][yr] = float(pop)
              if kfld != "REG_NAME":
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

    # Register English<->German state, Prussian province, and Regierungsbezirk aliases cleanly
    de_state_aliases = [
      ("bayern", ("bavaria", "kingdom of bavaria")),
      ("preussen", ("prussia", "kingdom of prussia")),
      ("wurttemberg", ("wurttemberg", "kingdom of wurttemberg")),
      ("baden", ("baden", "grand duchy of baden")),
      ("hessen darmstadt", ("hesse", "hesse darmstadt", "grand duchy of hesse")),
      ("hessen", ("hesse",)),
      ("sachsen", ("saxony", "kingdom of saxony")),
      ("elsass lothringen", ("alsace lorraine", "imperial territory of alsace lorraine", "reichsland elsass lothringen")),
      ("schlesien", ("silesia", "prussian silesia", "province of silesia")),
      ("ostpreussen", ("east prussia", "province of east prussia")),
      ("westpreussen", ("west prussia", "province of west prussia")),
      ("pommern", ("pomerania", "province of pomerania")),
      ("westfalen", ("westphalia", "province of westphalia")),
      ("rheinprovinz", ("rhine province", "rhineland")),
      ("hannover", ("hanover", "kingdom of hanover", "province of hanover")),
      ("schleswig holstein", ("schleswig holstein", "province of schleswig holstein")),
      ("brandenburg", ("brandenburg", "province of brandenburg")),
      ("posen", ("posen", "province of posen", "grand duchy of posen")),
      ("hessen nassau", ("hesse nassau", "province of hesse nassau")),
      ("hohenzollern", ("hohenzollern", "province of hohenzollern")),
      ("hohenzollernsche lande", ("hohenzollern", "province of hohenzollern")),
      ("nordrhein westfalen", ("north rhine westphalia",)),
      ("niedersachsen", ("lower saxony",)),
      ("rheinland pfalz", ("rhineland palatinate",)),
      ("baden wurttemberg", ("baden wurttemberg",)),
      ("thuringen", ("thuringia",)),
      ("mecklenburg vorpommern", ("mecklenburg western pomerania", "mecklenburg vorpommern")),
      ("braunschweig", ("brunswick", "duchy of brunswick")),
      ("mecklenburg schwerin", ("grand duchy of mecklenburg schwerin",)),
      ("mecklenburg strelitz", ("grand duchy of mecklenburg strelitz",)),
      ("oldenburg", ("grand duchy of oldenburg",)),
      ("anhalt", ("duchy of anhalt",)),
      ("sachsen coburg und gotha", ("saxe coburg and gotha", "sachsen coburg gotha")),
      ("sachsen weimar eisenach", ("saxe weimar eisenach",)),
      ("sachsen meiningen", ("saxe meiningen",)),
      ("sachsen altenburg", ("saxe altenburg",)),
      ("hamburg", ("free and hanseatic city of hamburg",)),
      ("bremen", ("free hanseatic city of bremen",)),
      ("lubeck", ("free and hanseatic city of lubeck",)),
    ]
    for src_k, dst_ks in de_state_aliases:
      ymap_d = self.by_country_name["DE"].get(src_k) or self.by_country_sub_name["DE"].get(src_k)
      if ymap_d:
        for dk in dst_ks:
          for yr, val in ymap_d.items():
            self.by_country_name["DE"][dk].setdefault(yr, val)
            self.src_label.setdefault((dk, yr), self.src_label.get((src_k, yr), "HGIS Germany (IEG Mainz)"))

    de_sub_aliases = [
      ("oberbayern", ("upper bavaria",)), ("niederbayern", ("lower bavaria",)),
      ("pfalz", ("palatinate", "bavarian palatinate")), ("oberpfalz und regensburg", ("upper palatinate",)),
      ("oberfranken", ("upper franconia",)), ("mittelfranken", ("middle franconia",)),
      ("unterfranken und aschaffenburg", ("lower franconia",)), ("schwaben und neuburg", ("swabia", "swabia and neuburg")),
      ("oberelsass", ("upper alsace",)), ("unterelsass", ("lower alsace",)), ("lothringen", ("lorraine",)),
      ("konigsberg", ("koenigsberg",)), ("danzig", ("danzig",)), ("marienwerder", ("marienwerder",)),
      ("frankfurt oder", ("frankfurt oder", "frankfurt",)), ("kassel", ("cassel",)),
      ("koln", ("cologne",)), ("dusseldorf", ("dusseldorf",)), ("munster", ("munster",)),
      ("neckarkreis", ("neckar circle",)), ("schwarzwaldkreis", ("black forest circle",)),
      ("jagstkreis", ("jagst circle",)), ("donaukreis", ("danube circle",)),
      ("oberhessen h darmstadt", ("upper hesse",)), ("oberhessen", ("upper hesse",)),
      ("rheinhessen", ("rhenish hesse",)),
      ("hannover", ("hanover landdrostei",)), ("hildesheim", ("hildesheim landdrostei",)),
      ("luneburg", ("luneburg landdrostei",)), ("stade", ("stade landdrostei",)),
      ("osnabruck", ("osnabruck landdrostei",)), ("aurich", ("aurich landdrostei",)),
    ]
    for src_k, dst_ks in de_sub_aliases:
      ymap_s = self.by_country_sub_name["DE"].get(src_k)
      if ymap_s:
        for dk in dst_ks:
          for yr, val in ymap_s.items():
            self.by_country_sub_name["DE"][dk].setdefault(yr, val)
            self.src_label.setdefault((dk, yr), self.src_label.get((src_k, yr), "HGIS Germany (IEG Mainz)"))

    # Weimar 1925 & 1933 Volkszählung Länder populations (Statistisches Jahrbuch für das Deutsche Reich)
    weimar_lander = {
      ("prussia", "preussen"): {1925: 38175989.0, 1933: 39934011.0},
      ("bavaria", "bayern"): {1925: 7379594.0, 1933: 7681584.0},
      ("saxony", "sachsen"): {1925: 4992320.0, 1933: 5196652.0},
      ("wurttemberg",): {1925: 2580235.0, 1933: 2696324.0},
      ("baden",): {1925: 2312462.0, 1933: 2412951.0},
      ("hesse darmstadt", "hesse", "hessen", "hessen darmstadt"): {1925: 1347279.0, 1933: 1429048.0},
      ("oldenburg",): {1925: 545172.0, 1933: 573853.0},
      ("thuringia", "thuringen"): {1925: 1609300.0, 1933: 1659510.0},
      ("hamburg",): {1925: 1152523.0, 1933: 1218447.0},
      ("mecklenburg schwerin",): {1925: 674045.0},
      ("brunswick", "braunschweig"): {1925: 501875.0, 1933: 512989.0},
      ("anhalt",): {1925: 351045.0, 1933: 364415.0},
      ("bremen",): {1925: 338846.0, 1933: 371558.0},
      ("lippe",): {1925: 163648.0, 1933: 175538.0},
      ("lubeck",): {1925: 127971.0, 1933: 136413.0},
      ("mecklenburg strelitz",): {1925: 110269.0},
      ("schaumburg lippe",): {1925: 48046.0, 1933: 49955.0},
    }
    for l_keys, ymap_w in weimar_lander.items():
      for lk in l_keys:
        for yr_w, val_w in ymap_w.items():
          self.by_country_name["DE"][lk][yr_w] = val_w
          self.src_label[(lk, yr_w)] = f"Statistisches Reichsamt Volkszählung ({yr_w})"

    # Weimar 1926-1938 Kreise (level 2 only; keep bare city/kreis stems in lau_name so Regierungsbezirke are never poisoned)
    with open(os.path.join(RAW_SRC, "scraped_central_de_cz/de_weimar_1926_1938_tax_revenues.tsv"), encoding="utf-8", errors="replace") as fh:
      for row in csv.DictReader(fh, delimiter="\t"):
        if str(row.get("level", "")).strip() != "2":
          continue
        dnm = row.get("district", "")
        yr_s = row.get("year", "")
        pop_s = row.get("population", "")
        if dnm and yr_s.isdigit() and pop_s:
          try:
            v = float(pop_s)
            if v > 0:
              yr_k = int(yr_s)
              k_full = norm_name(dnm)
              k_stem = stem_name(dnm)
              src_w = "Statistisches Reichsamt (1926-1938)"
              for kk in ({k_full, k_stem} - {""}):
                self.by_country_lau_name["DE"][kk][yr_k] = v
                self.src_label[(kk, yr_k)] = src_w
              for pk in {f"kreis {k_stem}", f"landkreis {k_stem}", f"stadtkreis {k_stem}"}:
                self.by_country_sub_name["DE"][pk][yr_k] = v
                self.src_label[(pk, yr_k)] = src_w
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
                self.by_country_sub_name["DE"][k][yr] = v
                self.src_label[(k, yr)] = "GDR Statistical Yearbook County Panel (1969-1989)"
              if st:
                bez_sum[stem_name(st)][yr] += v
          except ValueError:
            pass
    for bnm, ymap in bez_sum.items():
      for yr, val in ymap.items():
        self.by_country_sub_name["DE"][bnm][yr] = val
        self.by_country_name["DE"][bnm].setdefault(yr, val)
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

    # England & Wales ONS Regions (Table 1 SSR 1971-1990 for consistent boundaries; Table 3 GOR 1981-1990 for 1980s NUTS1)
    ew_xlsx = os.path.join(RAW_SRC, "scraped_nordics_uk/england_wales_ons_regional_population_1971_2018.xlsx")
    ssr_keep = {"east midlands": ("east midlands",), "west midlands": ("west midlands",), "south west": ("south west england",), "wales": ("wales",)}
    cur_yr = None
    for r in read_xlsx_rows(ew_xlsx, 3):  # Table 1 SSR
      if r and re.fullmatch(r"(19\d\d|20\d\d)", str(r[0]).strip()):
        cur_yr = int(str(r[0]).strip())
      elif cur_yr and len(r) >= 3 and r[1] and r[2]:
        try:
          v = float(r[2])
          if v > 1000:
            rk = norm_name(r[1])
            for tk in ssr_keep.get(rk, (rk,)):
              self.by_country_name["UK"][tk][cur_yr] = v
              self.src_label[(tk, cur_yr)] = "ONS Regional Population Estimates (1971-2018)"
        except ValueError:
          pass
    gor_map = {
      "north east": ("north east england", "north east"),
      "north west": ("north west england", "north west"),
      "yorkshire and the humber": ("yorkshire and the humber",),
      "east midlands": ("east midlands",),
      "west midlands": ("west midlands",),
      "east": ("east of england",),
      "london": ("london",),
      "south east": ("south east england",),
      "south west": ("south west england",),
      "wales": ("wales",),
    }
    cur_yr = None
    for r in read_xlsx_rows(ew_xlsx, 5):  # Table 3 GOR (1981-1990)
      if r and re.fullmatch(r"(19\d\d|20\d\d)", str(r[0]).strip()):
        cur_yr = int(str(r[0]).strip())
      elif cur_yr and len(r) >= 3 and r[1] and r[2]:
        try:
          v = float(r[2])
          if v > 1000:
            rk = norm_name(r[1])
            for tk in gor_map.get(rk, (rk,)):
              self.by_country_name["UK"][tk][cur_yr] = v
              self.src_label[(tk, cur_yr)] = "ONS GOR Population Estimates (1981-1990)"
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

    # Norway SSB 1951-2026 (latin-1) & HistStat 3.2 (1801-2001, values in thousands)
    no_hist_yrs = [1801, 1845, 1875, 1900, 1930, 1970, 2001]
    no_hist_aliases = {
      "ostfold": ("ostfold", "smaalenene", "smaalenenes"),
      "hedmark": ("hedmark", "hedemarken"),
      "oppland": ("oppland", "kristians", "christians"),
      "buskerud": ("buskerud",),
      "vestfold": ("vestfold", "jarlsberg and larvik", "jarlsberg og larvik"),
      "telemark": ("telemark", "bratsberg"),
      "aust agder": ("aust agder", "nedenes"),
      "vest agder": ("vest agder", "lister and mandal", "lister og mandal"),
      "rogaland": ("rogaland", "stavanger"),
      "sogn og fjordane": ("sogn og fjordane", "north bergenhus", "nordre bergenhus"),
      "more og romsdal": ("more og romsdal", "romsdal"),
      "sor trondelag": ("sor trondelag", "south trondhjem", "sondre trondhjem"),
      "nord trondelag": ("nord trondelag", "north trondhjem", "nordre trondhjem"),
      "nordland": ("nordland",),
      "troms romsa": ("troms", "tromso"),
      "finnmark finnmarku": ("finnmark", "finmarken"),
    }
    no_hist_p = os.path.join(RAW_SRC, "scraped_nordics_uk/norway_ssb_histstat_3_2_county_population_1801_2001.csv")
    if os.path.isfile(no_hist_p):
      with open(no_hist_p, encoding="utf-8-sig", errors="replace") as fh:
        for r in csv.reader(fh):
          if not r or len(r) < 8:
            continue
          rk_n = norm_name(r[0])
          if rk_n in ("county", "total", ""):
            continue
          keys_n = no_hist_aliases.get(rk_n, (stem_name(r[0]),))
          for idx_y, yr_n in enumerate(no_hist_yrs, start=1):
            s_val = str(r[idx_y] or "").replace(" ", "").replace(",", ".")
            try:
              v_n = float(s_val) * 1000.0
            except ValueError:
              continue
            if v_n > 0:
              for kn in keys_n:
                self.by_country_name["NO"][kn][yr_n] = v_n
                self.src_label[(kn, yr_n)] = f"Statistics Norway HistStat 3.2 ({yr_n})"
    with open(os.path.join(RAW_SRC, "scraped_nordics_uk/norway_ssb_06913_county_population_1951_2026.csv"), encoding="latin-1", errors="replace") as fh:
      for r in csv.reader(fh):
        if len(r) >= 4 and r[1].isdigit() and r[3].isdigit():
          v_ssb = float(r[3])
          if v_ssb <= 0:
            continue
          nm = stem_name(re.sub(r"^\d+\s+", "", r[0]))
          if nm:
            self.by_country_name["NO"][nm][int(r[1])] = v_ssb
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
            self.by_country_lau_name["FI"][k][yr] = float(r[ci])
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
            self.by_country_lau_name["IS"][k][yr] = float(r[ci])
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
          p_sp = re.sub(r"([a-z])([A-Z])", r"\1 \2", p)
          k = stem_name(p_sp)
          self.by_country_name["IT"][k][yr] = tot
          self.src_label[(k, yr)] = f"ISTAT DEMOPAST Census {yr}"
          if k == "terra lavoro":
            self.by_country_name["IT"]["terra del lavoro"][yr] = tot
            self.src_label[("terra del lavoro", yr)] = f"ISTAT DEMOPAST Census {yr}"
          it_aliases = {
            "reggio emilia": "reggio nell emilia",
            "pesaro urbino": "pesaro e urbino",
            "massa carrara": "massa e carrara",
            "bari": "bari delle puglie",
            "reggio calabria": "reggio di calabria",
          }
          if k in it_aliases:
            ak_it = it_aliases[k]
            self.by_country_name["IT"][ak_it][yr] = tot
            self.src_label[(ak_it, yr)] = f"ISTAT DEMOPAST Census {yr}"
          reg = ITALY_PROV_TO_REGION.get(p) or ITALY_PROV_TO_REGION.get(p_sp)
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
          self.by_country_lau_name["NL"][nm][yr] = val
          self.src_label[(nm, yr)] = "NLGIS HDNG Municipal Census"

    # Belgium UCLouvain 1832-2025
    be_rows = read_xlsx_rows(os.path.join(RAW_SRC, "scraped_fr_benelux/be_population_regions_1832_2025_uclouvain.xlsx"), 0)
    for r in be_rows[2:]:
      if len(r) >= 4 and str(r[0]).isdigit():
        yr = int(r[0])
        for ci, rk_list in [(1, ("flanders", "flemish")), (2, ("wallonia", "walloon")), (3, ("brussels",))]:
          if ci < len(r) and r[ci]:
            try:
              v_be = float(r[ci])
              for rk in rk_list:
                self.by_country_name["BE"][rk][yr] = v_be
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

    pl_voi_aliases = {
      "bialostockie": ("bialystok",), "kieleckie": ("kielce",), "krakowskie": ("krakow",),
      "lubelskie": ("lublin",), "lwowskie": ("lwow", "lviv"), "m st warszawa": ("warsaw city", "warsaw"),
      "nowogrodzkie": ("nowogrodek",), "poleskie": ("polesie",), "pomorskie": ("pomerania", "pomeranian"),
      "poznanskie": ("poznan",), "stanislawowskie": ("stanislawow",), "tarnopolskie": ("tarnopol",),
      "warszawskie": ("warsaw",), "wilenskie": ("wilno", "vilnius"), "wolynskie": ("volhynia",),
      "lodzkie": ("lodz",), "slaskie": ("silesia", "silesian"),
    }
    for src_p, dst_ps in pl_voi_aliases.items():
      ymap_p = self.by_country_name["PL"].get(src_p)
      if ymap_p:
        for dp in dst_ps:
          for yr_p, val_p in ymap_p.items():
            self.by_country_name["PL"][dp].setdefault(yr_p, val_p)
            self.by_global_name[dp].setdefault(yr_p, val_p)
            self.src_label.setdefault((dp, yr_p), self.src_label.get((src_p, yr_p), f"IH PAN Poland {yr_p} Census"))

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
          self.by_country_sub_name["RO"][k][1930] = float(pr["Pop_1930"])
          self.src_label[(k, 1930)] = "ROHGIS Plasi 1930 Census"

    # Yugoslavia 1921 (aggregated provinces + district table) & Bosnia 1991
    yu21_reg_sums = defaultdict(float)
    with open(os.path.join(RAW_SRC, "scraped_balkans_ottoman/yugoslavia_1921_census_districts_demography_dataverse.tsv"), encoding="utf-8-sig", errors="replace") as fh:
      for row in csv.DictReader(fh, delimiter="\t"):
        if str(row.get("year") or "").strip() not in ("", "1920", "1921"):
          continue
        if row.get("total_population"):
          try:
            v = float(row["total_population"])
            if v > 0:
              reg_y = str(row.get("country") or "").strip()
              if reg_y:
                yu21_reg_sums[reg_y] += v
              if row.get("county"):
                k = stem_name(row["county"])
                self.by_country_sub_name["YU"][k][1921] = v
                self.src_label[(k, 1921)] = "Kingdom of SCS 1921 Census"
          except ValueError:
            pass
    yu21_prov_map = {
      ("slovenia", "dravska slovenija"): yu21_reg_sums.get("Slovenia", 0.0),
      ("croatia slavonia and dalmatia", "hrvatska slavonija i dalmacija"): yu21_reg_sums.get("Croatia", 0.0) + yu21_reg_sums.get("Dalmacija", 0.0),
      ("bosnia and herzegovina", "bosna i hercegovina"): yu21_reg_sums.get("Bosnia", 0.0) + yu21_reg_sums.get("Bosnia_cro", 0.0),
      ("montenegro", "crna gora"): yu21_reg_sums.get("Crna Gora", 0.0),
      ("southern serbia vardar", "southern serbia", "juzna srbija makedonija"): yu21_reg_sums.get("Macedonia", 0.0) + yu21_reg_sums.get("Južna Srbija_b", 0.0),
      ("northern serbia", "severna srbija"): yu21_reg_sums.get("Serbia", 0.0),
      ("banat backa and baranja",): yu21_reg_sums.get("Vojvodina", 0.0),
      ("old serbia kosovo metohija", "old serbia", "stara srbija kosovo"): yu21_reg_sums.get("Kosovo", 0.0),
    }
    for y_keys, y_val in yu21_prov_map.items():
      if y_val > 0:
        for yk in y_keys:
          self.by_country_name["YU"][yk][1921] = y_val
          self.by_global_name[yk].setdefault(1921, y_val)
          self.src_label[(yk, 1921)] = "Kingdom of SCS 1921 Census (Dataverse District Sum)"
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

    for xk_code, xk_pop in XK_DISTRICTS_2024.items():
      self.by_code[xk_code][2024] = float(xk_pop)
      self.src_label[(xk_code, 2024)] = "ASK Kosovo 2024 Census"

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

    for src_r, dst_rs in (
      ("lugdunensis", ("gallia lugdunensis",)),
      ("belgica", ("gallia belgica",)),
      ("aquitania", ("gallia aquitania",)),
      ("narbonensis", ("gallia narbonensis",)),
      ("tarraconensis", ("hispania tarraconensis",)),
      ("baetica", ("hispania baetica",)),
      ("alpes graiae et poeninae", ("alpes graiae and poeninae",)),
      ("creta et cyrene", ("creta", "crete and cyrenaica")),
      ("sardinia et corsica", ("sardinia and corsica",)),
    ):
      ymap_r = ROMAN_PROVINCE_POP.get(src_r)
      if isinstance(ymap_r, dict):
        for dr in dst_rs:
          for yr_r, val_r in ymap_r.items():
            self.by_global_name[dr].setdefault(int(yr_r), float(val_r))
            self.src_label.setdefault((dr, int(yr_r)), "Scheidel 2007 / Frier 2000 (Roman Provincial Estimates)")

    it_roman_keys = ("i", "ii", "iii", "iv", "v", "vi", "vii", "viii", "ix", "x", "xi")
    for yr_r in (0, 100, 200, 300, 400):
      it_sum = sum(float(ROMAN_PROVINCE_POP.get(rk, {}).get(yr_r, 0) or 0) for rk in it_roman_keys)
      if it_sum > 0:
        for ik in ("italia", "italy"):
          self.by_global_name[ik].setdefault(yr_r, it_sum)
          self.src_label.setdefault((ik, yr_r), "Scheidel 2007 / Frier 2000 (Roman Provincial Estimates)")

    for shire, val in DOMESDAY_1086_SHIRES.items():
      for nm_key in {norm_name(shire.replace("_", " ")), stem_name(shire.replace("_", " "))}:
        if not nm_key:
          continue
        self.by_country_name["UK"][nm_key].setdefault(1086, float(val))
        self.src_label.setdefault((nm_key, 1086), "Domesday Book (1086, Darby 1977)")

    global_tables = (
      (HRE_CIRCLES_POP, "HRE Reichskreise Historical Demography"),
      (HABSBURG_CROWNLAND_POP, "Habsburg Cisleithania & Transleithania Censuses"),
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

    early_aliases = [
      ("osterreichischer kreis", "austrian circle"),
      ("bayerischer kreis", "bavarian circle"),
      ("schwabischer kreis", "swabian circle"),
      ("frankischer kreis", "franconian circle"),
      ("kurrheinischer kreis", "electoral rhenish circle"),
      ("oberrheinischer kreis", "upper rhenish circle"),
      ("niederrheinisch westfalischer kreis", "lower rhenish westphalian circle"),
      ("niedersachsischer kreis", "lower saxon circle"),
      ("obersachsischer kreis", "upper saxon circle"),
      ("burgundischer kreis", "burgundian circle"),
      ("unter der enns", "lower austria"),
      ("ob der enns", "upper austria"),
      ("steiermark", "styria"),
      ("karnten", "carinthia"),
      ("krain", "carniola"),
      ("kustenland", "austrian littoral"),
      ("gorz", "gorizia and gradisca"),
      ("istrien", "istria"),
      ("triest", "trieste"),
      ("tirol mit", "tyrol"),
      ("bohmen", "bohemia"),
      ("mahren", "moravia"),
      ("schlesien", "austrian silesia"),
      ("galizien", "galicia and lodomeria"),
      ("bukowina", "bukovina"),
      ("dalmatien", "dalmatia"),
      ("croatia slavonia", "croatia and slavonia"),
      ("kroatien und slawon", "croatia and slavonia"),
      ("ungarn", "hungary"),
      ("siebenburgen", "transylvania"),
      ("lombardei", "lombardy"),
      ("venetien", "venetia"),
    ]
    for src_k, en_k in early_aliases:
      ymap_e = self.by_global_name.get(src_k)
      if ymap_e:
        for yr, val in ymap_e.items():
          self.by_global_name[en_k].setdefault(yr, val)
          self.src_label.setdefault((en_k, yr), self.src_label.get((src_k, yr), "Historical Census / Scholarly Synthesis"))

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
          keys_c = {norm_name(nm), stem_name(nm)}
          if cc == "SE":
            keys_c |= {k[:-1] for k in list(keys_c) if len(k) > 4 and k.endswith("s")}
          elif cc == "NL":
            keys_c |= {k.replace("noord ", "north ").replace("zuid ", "south ") for k in list(keys_c)}
          elif cc == "CH":
            ch_en = {"graubunden": "grisons", "luzern": "lucerne", "geneve": "geneva"}
            keys_c |= {ch_en[k] for k in list(keys_c) if k in ch_en}
          for nm_key in keys_c:
            if not nm_key:
              continue
            for yr, val in ymap.items():
              self.by_country_name[cc][nm_key].setdefault(int(yr), float(val))
              self.src_label.setdefault((nm_key, int(yr)), src)

    # Re-register postwar German Länder English aliases (after DE_POSTWAR_LANDER_POP load!)
    for src_k, dst_k in (
      ("bayern", "bavaria"), ("nordrhein westfalen", "north rhine westphalia"),
      ("niedersachsen", "lower saxony"), ("rheinland pfalz", "rhineland palatinate"),
      ("hessen", "hesse"), ("thuringen", "thuringia"), ("sachsen", "saxony"),
      ("sachsen anhalt", "saxony anhalt"), ("mecklenburg vorpommern", "mecklenburg western pomerania"),
    ):
      ymap_pw = self.by_country_name["DE"].get(src_k)
      if ymap_pw:
        for yr, val in ymap_pw.items():
          self.by_country_name["DE"][dst_k].setdefault(yr, val)
          self.src_label.setdefault((dst_k, yr), self.src_label.get((src_k, yr), "Statistisches Bundesamt / GDR Bundesländer Series"))

    for nm, ymap in BALKAN_MODERN_TOTALS.items():
      if isinstance(ymap, dict):
        keys_b = {norm_name(nm), stem_name(nm)}
        for k_b in list(keys_b):
          if k_b in ("serbia", "montenegro", "bosnia and herzegovina"):
            keys_b.add(f"sr {k_b}")
          elif k_b == "kosovo":
            keys_b.add("sap kosovo")
        for nm_key in keys_b:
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
            k_keys = (f"{k_norm} stadtkreis", f"stadtkreis {k_norm}", f"kreisfreie stadt {k_norm}", f"{k_norm} urban district")
          elif tp in ("1", "1.0"):
            k_keys = (f"{k_norm} landkreis", f"landkreis {k_norm}", f"kreis {k_norm}")
          else:
            k_keys = (f"kreis {k_norm}", f"{k_norm} kreis", f"{k_norm} landkreis")
          src_kr = f"Galloway Prussia Database ({yr} Census)"
          for cc_kr in ("DE", "PL"):
            self.by_country_lau_name[cc_kr][k_norm].setdefault(yr, pop)
            self.src_label.setdefault((k_norm, yr), src_kr)
            for kk in k_keys:
              self.by_country_sub_name[cc_kr][kk].setdefault(yr, pop)
              self.src_label.setdefault((kk, yr), src_kr)
      for rb in set(rb_acc) | set(rb_tot):
        tot = rb_tot.get(rb) or rb_acc.get(rb, 0.0)
        tok = GALLOWAY_RB_TOKENS.get(rb)
        if tok and tot > 0:
          tn = norm_name(tok)
          for rk in {f"regierungsbezirk {tn}", f"{tn} regierungsbezirk", f"{tn} government region", f"{tn} region"}:
            self.by_country_sub_name["DE"][rk].setdefault(yr, tot)
            self.by_country_name["DE"][rk].setdefault(yr, tot)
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
              s_dec = raw_s
              if any(ch in s_dec for ch in ("Ã", "Â")):
                try:
                  s_dec = s_dec.encode("latin-1").decode("utf-8")
                except Exception:
                  pass
              kn = norm_name(s_dec)
              ncache[raw_s] = kn
            if kn and kn != "na":
              tgt_d[kn][yr] += val
      es_prov_aliases = {
        "balears": ("balearic islands", "illes balears"),
        "palmas": ("las palmas",),
        "coruna": ("a coruna", "la coruna"),
        "rioja": ("la rioja",),
        "logrono": ("la rioja",),
        "navarra": ("navarre",),
        "bizkaia": ("biscay", "vizcaya"),
        "araba alava": ("alava",),
        "alicante alacant": ("alicante", "alacant"),
        "castellon castello": ("castellon", "castello"),
        "valencia valencia": ("valencia",),
      }
      for nm_d, fmt_list, dst_dict in (
        (es_prov, ("{k}", "provincia de {k}"), self.by_country_name["ES"]),
        (es_prov, ("{k}", "provincia de {k}"), self.by_country_sub_name["ES"]),
        (es_pj, ("partido judicial de {k}",), self.by_country_sub_name["ES"]),
        (es_pj, ("{k}",), self.by_country_lau_name["ES"]),
        (es_mun, ("{k}",), self.by_country_lau_name["ES"]),
      ):
        for k_es, ymap in nm_d.items():
          keys_out = [k_es] + (list(es_prov_aliases.get(k_es, ())) if nm_d is es_prov else [])
          for yr, tot in ymap.items():
            src_es = f"INE Spain Historical Censuses ({yr})"
            for kv in keys_out:
              for pat in fmt_list:
                ek = pat.format(k=kv)
                dst_dict[ek].setdefault(yr, tot)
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
              if "counties_ua" in rel_uk:
                self.by_country_lau_name["UK"][uk][yr] = val
              self.src_label[(uk, yr)] = f"{src_uk} ({yr})"

  def lookup_direct(self, arg0_unit_name, arg1_year, arg2_cntr_hint=None, arg3_adm_level=None, arg4_uid=""):
    """Attempt direct or log-linearly interpolated census lookup for one unit."""
    n_full = norm_name(arg0_unit_name)
    n_stem = stem_name(arg0_unit_name)

    uid_s = str(arg4_uid or "")
    is_lau_unit = uid_s.startswith((
      "MAG_LAU_", "MAG_UK_LAD", "MAG_AT_GEM", "MAG_CH_GEM", "MAG_SK_OBC", "MAG_PL_GMI",
      "MAG_PT_CONC", "MAG_EL_DIM", "MAG_NO_KOM", "MAG_FI_KUN", "MAG_LU_COM", "MAG_NL_MUN",
    ))

    # 1. Eurostat NUTS code match (country- and level-scoped to prevent NUTS2/NUTS3 & BE/LU/NL collisions)
    if arg1_year >= 1988 and not is_lau_unit:
      if arg3_adm_level == 3:
        nlvl_order = (3,)
      elif arg3_adm_level == 2:
        nlvl_order = (2, 3)
      elif arg3_adm_level == 1:
        small_adm1_ccs = {"AL", "AT", "BG", "CH", "CY", "CZ", "DK", "EE", "FI", "HR", "HU", "IE", "IS", "LI", "LT", "LU", "LV", "ME", "MK", "MT", "NO", "PT", "RO", "RS", "SI", "SK", "XK"}
        nlvl_order = (1, 2, 3) if arg2_cntr_hint in small_adm1_ccs else (1, 2)
      else:
        nlvl_order = (1, 2, 3)
      for nm_try in (n_full, n_stem):
        nid = None
        if arg2_cntr_hint:
          for nlvl in nlvl_order:
            nid = self.nuts_cc_lvl_name_to_code.get((arg2_cntr_hint, nlvl, nm_try))
            if nid:
              break
        else:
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
    n_full_l = str(n_full or "").lower()
    is_non_lau_l3 = bool(uid_s) and not is_lau_unit
    is_sub_hierarchy = is_non_lau_l3 or any(kw in n_full_l for kw in (
      "arrondissement", "concelho", "comarca", "bezirk", "okres", "powiat",
      "kreis", "canton", "jaras", "járás", "srez", "plasa", "kotar",
    ))
    if uid_s.startswith(("MAG_PT_CONC", "MAG_EL_DIM")):
      dict_order = (self.by_country_sub_name, self.by_country_lau_name)
    elif uid_s.startswith("MAG_NL_MUN"):
      dict_order = (self.by_country_lau_name, self.by_country_name)
    elif uid_s.startswith(("MAG_DE30_KR", "MAG_ES_PJ")):
      dict_order = (self.by_country_lau_name, self.by_country_sub_name)
    elif is_lau_unit:
      dict_order = (self.by_country_lau_name, self.by_country_sub_name)
    elif arg3_adm_level == 3 and not is_sub_hierarchy:
      dict_order = (self.by_country_lau_name, self.by_country_sub_name, self.by_country_name)
    elif arg3_adm_level == 2:
      dict_order = (self.by_country_sub_name, self.by_country_name)
    elif arg3_adm_level == 3:
      dict_order = (self.by_country_sub_name, self.by_country_lau_name, self.by_country_name)
    elif arg3_adm_level == 1:
      dict_order = (self.by_country_name,)
    else:
      dict_order = (self.by_country_name, self.by_country_sub_name, self.by_country_lau_name)
    for dmap in dict_order:
      for idx_nm, nm_try in enumerate((n_full, n_stem)):
        if not nm_try:
          continue
        if idx_nm == 1 and nm_try == n_stem and is_sub_hierarchy and dmap is self.by_country_lau_name:
          continue
        for cc in cands:
          cmap = dmap.get(cc, {})
          if nm_try in cmap:
            max_gap = 6 if dmap is self.by_country_lau_name else (18 if arg1_year >= 1850 else (110 if arg1_year <= 1780 else 35))
            val, tag = interp_series(cmap[nm_try], arg1_year, max_gap)
            if val is not None:
              rel = "scholarly_estimate" if arg1_year <= 1780 else ("census_direct" if tag[0] == "direct" else "interpolated_census")
              src = self.src_label.get((nm_try, tag[1]), f"National Census Series ({cc})")
              return val, rel, src, (20.0 if arg1_year <= 1780 else (4.0 if rel == "census_direct" else 9.0))

    # 3. Global historical lookup (never apply to modern LAU municipal units)
    if not is_lau_unit:
      g_gap = 18 if arg1_year >= 1850 else (110 if arg1_year <= 1780 else 35)
      for nm_try in (n_full, n_stem):
        if nm_try in self.by_global_name:
          val, tag = interp_series(self.by_global_name[nm_try], arg1_year, g_gap)
          if val is not None:
            rel = "scholarly_estimate" if arg1_year <= 1780 else ("census_direct" if tag[0] == "direct" else "interpolated_census")
            src = self.src_label.get((nm_try, tag[1]), "Historical Census / Scholarly Synthesis")
            return val, rel, src, (25.0 if arg1_year <= 1780 else 10.0)

    return None, "unenumerated", "", 100.0
