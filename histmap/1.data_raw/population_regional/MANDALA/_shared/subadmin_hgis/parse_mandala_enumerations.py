"""Parses all official census & colonial enumeration tables for Project MANDALA into
`enumerations/mandala_enumerations.json` with source provenance per country & year.
"""

import csv
import json
import os
import pathlib
import pickle
import re
import unicodedata
from html.parser import HTMLParser

import openpyxl
from shapely.geometry import Point
from shapely.prepared import prep

SCRIPT_DIR = pathlib.Path(__file__).resolve().parent
MANDALA_DIR = SCRIPT_DIR.parents[1]
REGIONAL_DIR = MANDALA_DIR.parent
RAW_DIR = SCRIPT_DIR / "raw_sources"
PARSED_DIR = SCRIPT_DIR / "parsed"
CP_DIR = RAW_DIR / "citypop"
ENUM_DIR = SCRIPT_DIR / "enumerations"
CENSUS_CACHE = MANDALA_DIR / "_shared/_census_cache"
INDUS_RAW = REGIONAL_DIR / "INDUS/_shared/subadmin_hgis/raw_sources"
ENUM_DIR.mkdir(parents=True, exist_ok=True)


class TableParser(HTMLParser):
  def __init__(self):
    super().__init__()
    self.tables = []
    self.cur_t = None
    self.cur_r = None
    self.cur_c = None

  def handle_starttag(self, tag, attrs):
    if tag == "table":
      self.cur_t = []
    elif tag == "tr" and self.cur_t is not None:
      self.cur_r = []
    elif tag in ("td", "th") and self.cur_r is not None:
      self.cur_c = []

  def handle_endtag(self, tag):
    if tag in ("td", "th") and self.cur_c is not None:
      self.cur_r.append(re.sub(r"\s+", " ", "".join(self.cur_c)).strip())
      self.cur_c = None
    elif tag == "tr" and self.cur_r is not None:
      if any(self.cur_r):
        self.cur_t.append(self.cur_r)
      self.cur_r = None
    elif tag == "table" and self.cur_t is not None:
      self.tables.append(self.cur_t)
      self.cur_t = None

  def handle_data(self, data):
    if self.cur_c is not None:
      self.cur_c.append(data)


def parse_html_tables(arg0_path):
  p = TableParser()
  p.feed(pathlib.Path(arg0_path).read_text(encoding="utf-8", errors="replace"))
  return p.tables


def clean_int(arg0_s):
  s = str(arg0_s or "").strip().replace(",", "").replace(" ", "")
  m = re.match(r"^(\d+)", s)
  return int(m.group(1)) if m else None


def norm_key(arg0_s):
  s = unicodedata.normalize("NFKD", str(arg0_s or "")).encode("ascii", "ignore").decode("ascii")
  return re.sub(r"[^a-z0-9]+", "", s.lower().strip())


def parse_statoids_country(arg0_fn, arg1_table_indices):
  tbls = parse_html_tables(RAW_DIR / arg0_fn)
  out = {}
  for ti in arg1_table_indices:
    if ti >= len(tbls):
      continue
    tb = tbls[ti]
    hdr = tb[0]
    yr_cols = []
    for ci, col in enumerate(hdr):
      m = re.search(r"(19\d{2}|20\d{2}|18\d{2})", col)
      if m:
        yr_cols.append((ci, int(m.group(1))))
    if not yr_cols:
      for ci, col in enumerate(hdr):
        if "population" in col.lower():
          yr_cols.append((ci, 0))
    for row in tb[1:]:
      if not row or len(row) < 2:
        continue
      nm = row[0].strip()
      if not nm or nm.lower().startswith(("total", "note", "source")) or re.match(r"^\d+\s+prov", nm.lower()):
        continue
      for ci, yr in yr_cols:
        if ci < len(row):
          v = clean_int(row[ci])
          if v and v > 0:
            out.setdefault(yr, {})[nm] = v
  return out


def parse_citypop_table(arg0_fn, arg1_tidx=0, arg2_name_col=1):
  tbls = parse_html_tables(CP_DIR / arg0_fn)
  if arg1_tidx >= len(tbls):
    return {}
  tb = tbls[arg1_tidx]
  hdr = tb[0]
  yr_cols = []
  for ci, col in enumerate(hdr):
    m = re.search(r"(19\d{2}|20\d{2})", col)
    if m:
      yr_cols.append((ci, int(m.group(1))))
  out = {}
  for row in tb[1:]:
    if len(row) <= arg2_name_col:
      continue
    nm = row[arg2_name_col].strip()
    if not nm:
      continue
    bm = re.search(r"\[([^\]]+)\]", nm)
    clean_nm = re.sub(r"\s*[\(\[].*?[\)\]]", "", nm).strip()
    if bm and not re.search(r"[^\x00-\x7F]", bm.group(1)):
      clean_nm = bm.group(1).strip()
    for ci, yr in yr_cols:
      if ci < len(row):
        v = clean_int(row[ci])
        if v and v > 0:
          out.setdefault(yr, {})[clean_nm] = v
  return out


def parse_burma_1931_xlsx():
  fp = INDUS_RAW / "dv_census_1931_c1.xlsx"
  wb = openpyxl.load_workbook(fp, read_only=True, data_only=True)
  ws = wb["T20_Districts-Population"]
  dists_1921, dists_1931 = {}, {}
  divs_1921, divs_1931 = {}, {}
  for row in ws.iter_rows(values_only=True):
    if not row or len(row) <= 10 or row[5] != "Burma":
      continue
    name = str(row[2] or "").strip()
    lvl = str(row[3] or "").strip()
    p31 = row[7]
    p21 = row[10]
    if lvl in ("District", "State") and p31:
      dists_1931[name] = int(p31)
      if p21:
        dists_1921[name] = int(p21)
    elif lvl == "Division Subtotal" and p31:
      divs_1931[name] = int(p31)
      if p21:
        divs_1921[name] = int(p21)
  wb.close()
  return {
    "districts": {1921: dists_1921, 1931: dists_1931},
    "divisions": {1921: divs_1921, 1931: divs_1931},
  }


def parse_philippines_wd():
  """Aggregate Wikidata municipal/city censuses (1903..1980) cleanly without sea-crossing leakage."""
  g = pickle.load(open(PARSED_DIR / "modern_geoms.pkl", "rb"))
  # Use the 87 base provinces (exclude split Maguindanao del Norte/Sur when aggregating pre-2023)
  phl = {
    k: v for k, v in g["phl_adm2"].items()
    if k not in ("Maguindanao del Norte", "Maguindanao del Sur")
  }
  prep_phl = [(k, prep(v), prep(v.buffer(0.04)), v) for k, v in phl.items()]
  wb = openpyxl.load_workbook(CENSUS_CACHE / "hdx_phl_phl_adminboundaries_tabulardata.xlsx", read_only=True, data_only=True)
  ws = wb["Admin3"]
  hdr = next(ws.iter_rows(values_only=True))
  i3, i2 = hdr.index("admin3Name_en"), hdr.index("admin2Name_en")
  adm3_to_adm2 = {}
  for r in ws.iter_rows(min_row=2, values_only=True):
    if r[i3] and r[i2]:
      adm3_to_adm2.setdefault(norm_key(r[i3]), set()).add(str(r[i2]).strip())
  wb.close()

  item_prov = {}
  by_yr = {}
  for fn in ["wd_pop_philippines_munis.json", "wd_pop_philippines_cities.json"]:
    rows = json.load(open(CENSUS_CACHE / fn, encoding="utf-8"))
    for r in rows:
      uri = r["item"]["value"]
      lbl = (r.get("itemLabel") or {}).get("value", "")
      d = (r.get("date") or {}).get("value", "")
      m = re.match(r"^(\d{4})", d)
      if not m:
        continue
      yr = int(m.group(1))
      pop = int(float(r["pop"]["value"]))
      if uri not in item_prov:
        cm = re.search(r"Point\(([0-9.\-]+)\s+([0-9.\-]+)\)", (r.get("coord") or {}).get("value", ""))
        if not cm:
          item_prov[uri] = None
          continue
        pt = Point(float(cm.group(1)), float(cm.group(2)))
        prov = None
        for k, pg, _, _ in prep_phl:
          if pg.contains(pt):
            prov = k
            break
        if prov is None:
          cands = adm3_to_adm2.get(norm_key(lbl), set())
          if len(cands) == 1:
            cand = next(iter(cands))
            if cand in phl and phl[cand].distance(pt) <= 0.30:
              prov = cand
        if prov is None:
          bhits = [(k, raw_g.distance(pt)) for k, _, pbg, raw_g in prep_phl if pbg.contains(pt)]
          if bhits:
            prov = min(bhits, key=lambda t: t[1])[0]
        item_prov[uri] = prov
      if item_prov[uri] is not None:
        by_yr.setdefault(yr, {})[uri] = (item_prov[uri], pop)
  out = {}
  for yr, items in by_yr.items():
    provs = {}
    for _, (p, pop) in items.items():
      provs[p] = provs.get(p, 0) + pop
    if len(provs) >= 20:
      out[yr] = provs
  return out


def main():
  data = {}

  # 1. Indonesia
  data["indonesia"] = {
    "statoids": parse_statoids_country("statoids_idn.html", [3]),
    "citypop_prov": parse_citypop_table("idn_cities.html", 0, 1),
    "raffles_1815_java": {
      "Bantam": 231604, "Batavia": 332015, "Preanger": 727154, "Cheribon": 292934,
      "Tegal": 403852, "Pekalongan": 232226, "Semarang": 612027, "Kedu": 354377,
      "Yogyakarta": 500000, "Surakarta": 392887, "Japara": 105580, "Rembang": 162421,
      "Gresik": 115806, "Surabaya": 312975, "Pasuruan": 109882, "Probolinggo": 105789,
      "Banyuwangi": 9192, "Bangkalan": 95235, "Sumenep": 123424,
    },
    "volkstelling_1920_macro": {
      "Java en Madoera": 34984171,
      "Buitengewesten": 14365829,
    },
  }
  idn_adm_tbl = parse_html_tables(CP_DIR / "idn_admin.html")[0]
  idn_hdr = idn_adm_tbl[0]
  idn_yrs = [(ci, int(re.search(r"(20\d{2})", c).group(1))) for ci, c in enumerate(idn_hdr) if re.search(r"(20\d{2})", c)]
  idn_prov_cp, idn_kab_cp = {}, {}
  for row in idn_adm_tbl[1:]:
    nm = re.sub(r"\s*[\(\[].*?[\)\]]", "", row[0]).strip()
    st = row[1].strip()
    target = idn_prov_cp if st in ("Province", "Special Region", "Capital Region") else idn_kab_cp
    for ci, yr in idn_yrs:
      v = clean_int(row[ci]) if ci < len(row) else None
      if v:
        target.setdefault(yr, {})[nm] = v
  data["indonesia"]["citypop_adm_prov"] = idn_prov_cp
  data["indonesia"]["citypop_kab"] = idn_kab_cp

  wng = {"westnieuwguinee", "sorong", "manokwari", "jappengroep", "hollandia", "schouteneilanden", "zuidnieuwguinee", "bovendigoel"}
  vt_area2, vt_java_prov, vt_java_reg = {}, {}, {}
  with open(RAW_DIR / "vt1930_data_administrative_units.csv", encoding="utf-8") as fh:
    for r in csv.DictReader(fh):
      if norm_key(r.get("NAME_2")) in wng:
        continue
      p = int(r["total"]) if r.get("total") and r["total"].isdigit() else 0
      a2 = r.get("AREA_2", "").strip()
      vt_area2[a2] = vt_area2.get(a2, 0) + p
      if a2 == "JAVA EN MADOERA":
        jp = r.get("province", "").strip()
        jr = r.get("regency", "").strip() or r.get("NAME_2", "").strip()
        vt_java_prov[jp] = vt_java_prov.get(jp, 0) + p
        vt_java_reg[jr] = vt_java_reg.get(jr, 0) + p
  data["indonesia"]["volkstelling_1930_area2"] = vt_area2
  data["indonesia"]["volkstelling_1930_java_prov"] = vt_java_prov
  data["indonesia"]["volkstelling_1930_java_reg"] = vt_java_reg

  # 2. Myanmar (Census of India Burma 1891-1931 + DOP 1973-2024)
  data["myanmar"] = {
    "statoids_1983_2003": parse_statoids_country("statoids_mmr.html", [1]),
    "statoids_1931_div": parse_statoids_country("statoids_mmr.html", [2]).get(0, {}),
    "statoids_1973_div": parse_statoids_country("statoids_mmr.html", [3]).get(0, {}),
    "citypop": parse_citypop_table("mmr_cities.html", 0, 0),
    "burma_1921_1931": parse_burma_1931_xlsx(),
    "census_of_india_divisions": {
      1891: {"Arakan Division": 671899, "Pegu Division": 1456489, "Irrawaddy Division": 1552166, "Tenasserim Division": 978073},
      1901: {
        "Arakan Division": 762102, "Pegu Division": 1620638, "Irrawaddy Division": 1663669,
        "Tenasserim Division": 1159558, "Magwe Division": 1076280, "Mandalay Division": 777338,
        "Sagaing Division": 1000483, "Federated Shan States": 1136359,
      },
      1911: {
        "Arakan Division": 839896, "Pegu Division": 2073737, "Irrawaddy Division": 1869485,
        "Tenasserim Division": 1359574, "Magwe Division": 1161199, "Mandalay Division": 892120,
        "Sagaing Division": 1071607, "Federated Shan States": 1348740,
      },
    },
  }

  # 3. Thailand (Statoids 1947-2010 + NSO tha_prov_admin 2000/2010/2025 + 1937 Wikidata + 1919/1929 regions)
  st_tha = parse_statoids_country("statoids_tha.html", [2])
  for cy in (1947, 1960, 1970, 1980, 1990, 2000, 2010):
    tbl = st_tha.get(cy, {})
    bm = tbl.pop("Bangkok Metropolis", 0)
    tb = tbl.pop("Thon Buri", 0)
    if bm + tb > 0:
      tbl["Bangkok"] = bm + tb
  data["thailand"] = {
    "statoids": st_tha,
    "regions_1919_1929": {
      1919: {"Central": 2409602, "Northern": 2014845, "Northeastern": 3092117, "Southern": 1253497},
      1929: {"Central": 2897873, "Northern": 2521311, "Northeastern": 3887275, "Southern": 1486364},
    },
  }
  tha_tbl = parse_html_tables(CP_DIR / "tha_prov_admin.html")[0]
  tha_hdr = tha_tbl[0]
  tha_yrs = [(ci, int(re.search(r"(19\d{2}|20\d{2})", c).group(1))) for ci, c in enumerate(tha_hdr) if re.search(r"(19\d{2}|20\d{2})", c)]
  tha_nso = {}
  for row in tha_tbl[1:]:
    if len(row) >= 5 and row[1].strip() in ("Province", "Province-level City"):
      raw_nm = row[0].strip()
      bm = re.search(r"\[([^\]]+)\]", raw_nm)
      if bm and "Bangkok" in bm.group(1):
        nm = "Bangkok"
      else:
        nm = re.sub(r"\s*[\(\[].*?[\)\]]", "", raw_nm).strip()
      for ci, yr in tha_yrs:
        v = clean_int(row[ci]) if ci < len(row) else None
        if v:
          tha_nso.setdefault(yr, {})[nm] = v
  data["thailand"]["nso_censuses"] = tha_nso
  wd_th = json.load(open(CENSUS_CACHE / "wd_pop_thailand.json", encoding="utf-8"))
  th37 = {}
  for r in wd_th:
    if (r.get("date") or {}).get("value", "").startswith("1937"):
      lbl = r["itemLabel"]["value"].replace(" Province", "").strip()
      val = int(float(r["pop"]["value"]))
      if lbl not in th37 or val > th37[lbl]:
        th37[lbl] = val
  if "Thonburi" in th37:
    th37["Bangkok"] = th37.get("Bangkok", 0) + th37.pop("Thonburi")
  data["thailand"]["wd_1937"] = th37

  # 4. French Indochina (1906-1943) + Vietnam, Cambodia, Laos
  data["french_indochina"] = {
    1906: {"Tonkin": 5500000, "Annam": 4500000, "Cochinchina": 3000000, "Cambodia": 1400000, "Laos": 620000},
    1921: {"Tonkin": 6854000, "Annam": 4933000, "Cochinchina": 3795000, "Cambodia": 2403000, "Laos": 819000},
    1931: {"Tonkin": 8096000, "Annam": 5122000, "Cochinchina": 4484000, "Cambodia": 2806000, "Laos": 944000},
    1936: {"Tonkin": 8700000, "Annam": 5656000, "Cochinchina": 4616000, "Cambodia": 3046000, "Laos": 1012000},
    1943: {"Tonkin": 9851000, "Annam": 7183000, "Cochinchina": 5579000, "Cambodia": 3250000, "Laos": 1180000},
  }
  vnm_adm_tbl = parse_html_tables(CP_DIR / "vnm_admin.html")[0]
  vnm_hdr = vnm_adm_tbl[0]
  vnm_yrs = [(ci, int(re.search(r"(20\d{2})", c).group(1))) for ci, c in enumerate(vnm_hdr) if re.search(r"(20\d{2})", c)]
  vnm_cp = {}
  for row in vnm_adm_tbl[1:]:
    if len(row) >= 4 and row[1].strip() in ("Province", "Municipality"):
      nm = re.sub(r"\s*[\(\[].*?[\)\]]", "", row[0]).strip()
      for ci, yr in vnm_yrs:
        v = clean_int(row[ci]) if ci < len(row) else None
        if v:
          vnm_cp.setdefault(yr, {})[nm] = v
  data["vietnam"] = {
    "statoids_1999_2009": parse_statoids_country("statoids_vnm.html", [1]),
    "statoids_1989_40prov": parse_statoids_country("statoids_vnm.html", [2]).get(0, {}),
    "statoids_1993_53prov": parse_statoids_country("statoids_vnm.html", [3]).get(0, {}),
    "citypop": vnm_cp,
    "gso_1999_split": {"Ha Noi": 2672122, "Ha Tay": 2386770},
    "national_gso": {1976: 49160000, 1979: 52741766},
  }
  with open(CENSUS_CACHE / "hdx_vnm_vnm_admpop_adm1_2024.csv", encoding="utf-8-sig") as fh:
    data["vietnam"]["hdx_2024"] = {r["ADM1_EN"].strip(): int(float(r["T_TL"])) for r in csv.DictReader(fh) if r.get("T_TL")}

  data["cambodia"] = {
    "statoids_1998_2008": parse_statoids_country("statoids_khm.html", [1]),
    "statoids_1962": parse_statoids_country("statoids_khm.html", [2]).get(0, {}),
    "statoids_1980s": parse_statoids_country("statoids_khm.html", [3]).get(0, {}),
    "citypop": parse_citypop_table("khm_cities.html", 0, 1),
  }
  with open(CENSUS_CACHE / "hdx2_khm_adm2_khm_admpop_adm1_2024.csv", encoding="utf-8-sig") as fh:
    data["cambodia"]["hdx_2024"] = {r["ADM1_EN"].strip(): int(float(r["T_TL"])) for r in csv.DictReader(fh) if r.get("T_TL")}

  data["laos"] = {
    "statoids_1996_2005_2015": parse_statoids_country("statoids_lao.html", [1, 2]),
    "citypop": parse_citypop_table("lao_cities.html", 0, 1),
  }
  with open(CENSUS_CACHE / "hdx2_lao_adm2_lao_admpop_adm1_2024.csv", encoding="utf-8-sig") as fh:
    data["laos"]["hdx_2024"] = {r["ADM1_EN"].strip(): int(float(r["T_TL"])) for r in csv.DictReader(fh) if r.get("T_TL")}

  # 5. Malaysia, Singapore, Brunei (+ North Borneo, Sarawak)
  st_mys = parse_statoids_country("statoids_mys.html", [2])
  # Fix Statoids 1947 Labuan typo (77,672 -> actual 1947 census 8,759)
  if 1947 in st_mys and "Labuan" in st_mys[1947]:
    st_mys[1947]["Labuan"] = 8759
  data["malaysia"] = {
    "statoids": st_mys,
    "citypop": parse_citypop_table("mys_cities.html", 0, 1),
    "colonial_censuses": {
      1891: {"Singapore": 184554, "Penang": 235618, "Malacca": 92170, "Perak": 214254, "Selangor": 81592, "Negeri Sembilan": 65219, "Pahang": 57444},
      1901: {"Singapore": 228555, "Penang": 248207, "Malacca": 95487, "Perak": 329665, "Selangor": 168789, "Negeri Sembilan": 96028, "Pahang": 84113},
      1911: {"Singapore": 303321, "Penang": 278003, "Malacca": 124081, "Perak": 494057, "Selangor": 294035, "Negeri Sembilan": 130199, "Pahang": 118708, "Johor": 180412, "Kedah": 245986, "Kelantan": 286751, "Terengganu": 154073, "Sabah": 208183},
      1921: {"Singapore": 418358, "Penang": 304335, "Malacca": 153522, "Perak": 599055, "Selangor": 401009, "Negeri Sembilan": 178762, "Pahang": 146064, "Johor": 282234, "Kedah": 338558, "Kelantan": 309300, "Terengganu": 153092, "Sabah": 257804},
      1939: {"Sarawak": 490585},
    },
  }
  data["singapore"] = {
    "statoids": parse_statoids_country("statoids_sgp.html", [3]),
    "citypop_regions": parse_citypop_table("sgp_cities.html", 0, 0),
    "historical_censuses": {
      1891: 184554, 1901: 228555, 1911: 303321, 1921: 418358, 1931: 557745,
      1947: 940756, 1957: 1448548, 1970: 2074507, 1980: 2413945, 1990: 3047132,
      2000: 4027887, 2010: 5076732, 2015: 5535002, 2020: 5685807, 2025: 6036900,
    },
  }
  data["brunei"] = {
    "statoids": parse_statoids_country("statoids_brn.html", [2]),
    "citypop": parse_citypop_table("brn_cities.html", 0, 1),
    "deps_2021": {"Brunei-Muara": 318530, "Belait": 65531, "Tutong": 47210, "Temburong": 9444},
  }

  # 6. Timor-Leste
  data["timor_leste"] = {
    "statoids_2004_2010": parse_statoids_country("statoids_tls.html", [1]),
    "statoids_portuguese": parse_statoids_country("statoids_tls.html", [2]).get(0, {}),
    "hdx_2022": {r["ADM1_NAME"].strip(): int(float(r["T_TL"])) for r in csv.DictReader(open(CENSUS_CACHE / "hdx_tls_tls_admpop_adm1_2022.csv", encoding="utf-8-sig")) if r.get("T_TL")},
    "inetl_2015_2022": {
      2015: {"Aileu": 48837, "Ainaro": 63136, "Baucau": 123203, "Bobonaro": 97762, "Covalima": 65301, "Dili": 268005, "Ermera": 125702, "Lautem": 65240, "Liquica": 71927, "Manatuto": 46619, "Manufahi": 53691, "Oecusse": 68913, "Viqueque": 76033},
      2022: {"Aileu": 54324, "Ainaro": 73115, "Atauro": 10295, "Baucau": 134878, "Bobonaro": 106639, "Covalima": 73933, "Dili": 324738, "Ermera": 137750, "Lautem": 70022, "Liquica": 83658, "Manatuto": 50859, "Manufahi": 60665, "Oecusse": 80685, "Viqueque": 80176},
    },
  }

  # 7. Philippines (PSA 1990-2024 + clean WD 1918-1980 + Official 1903/1887/1876 Vol. II)
  phl_tbl = parse_html_tables(CP_DIR / "phl_admin.html")[0]
  phl_hdr = phl_tbl[0]
  phl_yrs = [(ci, int(re.search(r"(19\d{2}|20\d{2})", c).group(1))) for ci, c in enumerate(phl_hdr) if re.search(r"(19\d{2}|20\d{2})", c)]
  phl_prov_cp = {}
  for row in phl_tbl[1:]:
    raw_nm = row[0].strip()
    st = row[1].strip()
    is_metro = (st == "Region" and "Metro Manila" in raw_nm)
    is_isabela_city = (st == "City" and raw_nm == "City of Isabela")
    if st in ("Province", "Capital Region") or is_metro or is_isabela_city:
      nm = "Metro Manila" if is_metro else re.sub(r"\s*[\(\[].*?[\)\]]", "", raw_nm).strip()
      for ci, yr in phl_yrs:
        v = clean_int(row[ci]) if ci < len(row) else None
        if v:
          phl_prov_cp.setdefault(yr, {})[nm] = v
          if "Compostela Valley" in raw_nm:
            phl_prov_cp[yr]["Compostela Valley"] = v

  # Official US Bureau of the Census 1903 Vol. II (Total = Civilized + Wild, sum = 7,635,426)
  # and 1887 / 1876 Spanish Censuses from Comparison Table (Vol. II pp. 16-21)
  phl_1903_official = {
    "Cebu": 653727, "Iloilo": 410315, "Pangasinan": 397902, "Leyte": 388922,
    "Negros Occidental": 308272, "Bohol": 269223, "Samar": 266237, "Batangas": 257715,
    "Albay": 240326, "Camarines Sur": 239405, "Capiz": 230721, "Pampanga": 223754,
    "Bulacan": 223742, "Metro Manila": 219928, "Negros Oriental": 201494,
    "Ilocos Sur": 187411, "Ilocos Norte": 178995, "Misamis Oriental": 175683,
    "Cagayan": 156239, "Quezon": 153065, "Rizal": 150923, "Laguna": 148606,
    "La Union": 137839, "Tarlac": 135107, "Cavite": 134779, "Antique": 134166,
    "Nueva Ecija": 134147, "Cotabato": 125875, "Sorsogon": 120495, "Surigao del Norte": 115112,
    "Zambales": 104549, "Isabela": 76431, "Mountain Province": 72750, "Davao del Norte": 65496,
    "Nueva Vizcaya": 62541, "Romblon": 52848, "Abra": 51860, "Marinduque": 51674,
    "Sulu": 86051, "Bataan": 46787, "Zamboanga del Sur": 67899, "Masbate": 43675,
    "Oriental Mindoro": 39582, "Basilan": 30179, "Palawan": 35696, "Benguet": 22745,
    "Tawi-Tawi": 14638,
  }
  spanish_1876 = {
    "Abra": 28192, "Albay": 259025, "Camarines Sur": 186196, "Antique": 108241,
    "Bataan": 50979, "Batangas": 331874, "Bohol": 233790, "Bulacan": 247277,
    "Cagayan": 90274, "Capiz": 213159, "Cavite": 131658, "Cebu": 417643,
    "Ilocos Norte": 170039, "Ilocos Sur": 200788, "Iloilo": 435896, "Isabela": 35365,
    "Laguna": 141146, "La Union": 100772, "Leyte": 239123, "Metro Manila": 93595,
    "Marinduque": 38122, "Masbate": 17093, "Oriental Mindoro": 19728,
    "Misamis Oriental": 81004, "Negros Occidental": 201047, "Nueva Ecija": 117208,
    "Nueva Vizcaya": 27208, "Pampanga": 207916, "Pangasinan": 269262,
    "Palawan": 16403, "Rizal": 191859, "Romblon": 31024, "Samar": 180190,
    "Surigao del Norte": 58995, "Tarlac": 92196, "Quezon": 121331, "Zambales": 90691,
  }
  spanish_1887 = {
    "Abra": 41318, "Albay": 206689, "Camarines Sur": 194022, "Antique": 115434,
    "Bataan": 50781, "Batangas": 311180, "Bohol": 216522, "Bulacan": 239221,
    "Cagayan": 114667, "Capiz": 194809, "Cavite": 135053, "Cebu": 504081,
    "Ilocos Norte": 163349, "Ilocos Sur": 178256, "Iloilo": 423412, "Isabela": 48302,
    "Laguna": 169983, "La Union": 110064, "Leyte": 270491, "Metro Manila": 176777,
    "Marinduque": 42502, "Masbate": 23044, "Oriental Mindoro": 25154,
    "Misamis Oriental": 116024, "Negros Occidental": 148137, "Negros Oriental": 122754,
    "Nueva Ecija": 166610, "Nueva Vizcaya": 19379, "Pampanga": 223902,
    "Pangasinan": 302181, "Palawan": 30276, "Rizal": 188434, "Romblon": 34828,
    "Samar": 184386, "Sorsogon": 87090, "Surigao del Norte": 67760,
    "Tarlac": 89439, "Quezon": 121078, "Zambales": 87275,
  }
  data["philippines"] = {
    "citypop_prov": phl_prov_cp,
    "wd_provs_1903_2020": parse_philippines_wd(),
    "official_1903": phl_1903_official,
    "spanish_1877_1887": {1876: spanish_1876, 1887: spanish_1887},
  }

  out_p = ENUM_DIR / "mandala_enumerations.json"
  out_p.write_text(json.dumps(data, indent=2, ensure_ascii=False), encoding="utf-8")
  print(f"Wrote {out_p} ({out_p.stat().st_size:,} B)", flush=True)


if __name__ == "__main__":
  main()
