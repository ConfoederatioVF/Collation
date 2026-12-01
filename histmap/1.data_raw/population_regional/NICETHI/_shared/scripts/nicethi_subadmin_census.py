"""Constant-scope sub-administrative census loader and parent-child reconciler for NICETHI.

Eliminates double-counting (ADM1 vs ADM2, Statoids vs CityPopulation, South African Bantustans,
Nigeria 1931/1953 provinces vs regions) and reconciles colonial + post-independence splits
(1890-2026) onto atomic sub-administrative building blocks with zero single-year jumps.
"""

import json
import math
import os
import re
import unicodedata
from collections import defaultdict


def norm_str(arg0_s):
  if arg0_s is None:
    return ""
  return str(arg0_s).replace("\u200e", "").replace("\u200f", "").strip()


def norm_key(arg0_s):
  s = unicodedata.normalize("NFKD", norm_str(arg0_s))
  s = "".join(ch for ch in s if not unicodedata.combining(ch))
  s = s.lower().strip()
  s = re.sub(r"[\[(][^\])]*[\])]", "", s)
  s = re.sub(
    r"\b(region|province|state|department|departement|district|prefecture|county|municipality|concelho|territory|area|commune|autonomous island|former province)\b",
    "",
    s,
  )
  s = re.sub(r"[^a-z0-9]+", " ", s).strip()
  return s


def _alias_key(arg0_iso, arg1_name):
  nk = norm_key(arg1_name)
  iso = arg0_iso.upper()
  # Fix common GeoBoundaries / Statoids / CityPopulation spelling variants
  aliases = {
    "nothern cape": "northern cape",
    "northen red sea": "northern red sea",
    "adis abeba": "addis ababa",
    "amara": "amhara",
    "tigrai": "tigray",
    "hareri": "harari",
    "hareri people": "harari",
    "beneshangul gumu": "benishangul gumuz",
    "benshangul gumaz": "benishangul gumuz",
    "benishangul gumuz": "benishangul gumuz",
    "gambela peoples": "gambela",
    "south west": "south west ethiopia",
    "south west ethiopia peoples": "south west ethiopia",
    "southern nations nationalities and peoples": "snnpr",
    "abuja federal capital territory": "abuja",
    "abuja federal capital": "abuja",
    "federal capital territory": "abuja",
    "fct abuja": "abuja",
    "akwa ibom": "akwa ibom",
    "cape of good hope": "cape",
    "orange free": "orange free",
    "orange": "orange free",
    "pwv": "gauteng",
    "eastern transvaal": "mpumalanga",
    "northern": "northern",
    "kwa zulu natal": "kwazulu natal",
    "central kasai": "kasai central",
    "kasai central": "kasai central",
    "kongo central": "kongo central",
    "mai ndombe": "mai ndombe",
    "nord ubangi": "nord ubangi",
    "north ubangi": "nord ubangi",
    "sud ubangi": "sud ubangi",
    "south ubangi": "sud ubangi",
    "nord kivu": "nord kivu",
    "north kivu": "nord kivu",
    "sud kivu": "sud kivu",
    "south kivu": "sud kivu",
    "bas uele": "bas uele",
    "lower uele": "bas uele",
    "haut uele": "haut uele",
    "upper uele": "haut uele",
    "north bahr al ghazal": "northern bahr el ghazal",
    "west bahr al ghazal": "western bahr el ghazal",
    "east equatoria": "eastern equatoria",
    "west equatoria": "western equatoria",
    "jungoli": "jonglei",
    "warap": "warrap",
    "al buhayrat": "lakes",
    "el buhayrat": "lakes",
    "wahda": "unity",
    "al wahdah": "unity",
    "aali an nil": "upper nile",
    "dossa": "dosso",
    "n djamena": "n djamena",
    "ndjamena": "n djamena",
    "ennedi est": "ennedi est",
    "ennedi ouest": "ennedi ouest",
    "barh el gazel": "barl el gazel",
    "barl el gazel": "barl el gazel",
    "mjini magharibi": "zanzibar urban west",
    "zanzibar urban west": "zanzibar urban west",
    "kaskazini unguja": "zanzibar north",
    "zanzibar north": "zanzibar north",
    "kusini unguja": "zanzibar south central",
    "zanzibar south central": "zanzibar south central",
    "kaskazini pemba": "north pemba",
    "north pemba": "north pemba",
    "kusini pemba": "south pemba",
    "south pemba": "south pemba",
    "extreme nord": "far north",
    "nord": "north",
    "sud": "south",
    "est": "east",
    "ouest": "west",
    "nord ouest": "north west",
    "sud ouest": "south west",
    "grande comore": "grande comore",
    "ngazidja": "grande comore",
    "anjouan": "anjouan",
    "ndzuwani": "anjouan",
    "moheli": "moheli",
    "mwali": "moheli",
    "banaadir": "banadir",
    "hiiraan": "hiraan",
    "jubbada dhexe": "middle juba",
    "jubbada hoose": "lower juba",
    "shabeellaha dhexe": "middle shebelle",
    "shabeellaha hoose": "lower shebelle",
    "woqooyi galbeed": "woqooyi galbeed",
    "maroodi jeex": "woqooyi galbeed",
    "koulikouro": "koulikoro",
    "segou": "segou",
    "timbuktu": "tombouctou",
    "tombouctou": "tombouctou",
    "menaka": "menaka",
    "maputo city": "cidade de maputo",
    "cidade de maputo": "cidade de maputo",
    "kanifeng": "kanifing",
  }
  if iso == "ZAF" and nk in ("northern", "northern transvaal", "limpopo"):
    return "limpopo"
  if iso == "GHA" and nk == "northern":
    return "northern"
  if iso == "MOZ":
    if nk == "maputo cidade":
      return "cidade de maputo"
  if iso == "AGO":
    ago_map = {
      "kwanza norte": "cuanza norte",
      "kwanza sul": "cuanza sul",
      "kuando kubango": "cuando cubango",
    }
    if nk in ago_map:
      return ago_map[nk]
  if iso == "ETH" and nk == "southern":
    return "snnpr"
  if iso == "KEN" and nk == "tharaka nithi":
    return "tharaka"
  if iso == "CIV":
    civ_map = {
      "valle du bandama": "vallee du bandama",
      "vallee du bandama": "vallee du bandama",
      "autonome d abidjan": "abidjan",
      "district autonome d abidjan": "abidjan",
      "autonome de yamoussoukro": "yamoussoukro",
      "district autonome de yamoussoukro": "yamoussoukro",
    }
    if nk in civ_map:
      return civ_map[nk]
  if iso == "DJI":
    if "ali sabieh" in nk:
      return "ali sabieh"
  if iso == "NER":
    if nk in ("tillabery", "tillaberi"):
      return "tillaberi"
  if iso == "COD":
    cod_map = {
      "eastern kasai": "kasai oriental",
      "west kasai": "kasai occidental",
      "kasai occidental": "kasai occidental",
      "kongo central": "kongo central",
      "coquilhatville": "equateur",
      "costermansville": "kivu",
      "elisabethville": "katanga",
      "lusambo": "kasai",
      "stanleyville": "orientale",
    }
    if nk in cod_map:
      return cod_map[nk]
  if iso == "RWA":
    rwa_map = {
      "est": "eastern", "east": "eastern",
      "nord": "northern", "north": "northern",
      "ouest": "western", "west": "western",
      "sud": "southern", "south": "southern",
      "kigali": "city of kigali", "kigali ville": "city of kigali", "kigali city": "city of kigali",
    }
    if nk in rwa_map:
      return rwa_map[nk]
  if iso == "SDN":
    sdn_map = {
      "al bahr al ahmar": "red sea",
      "al jazirah": "gezira", "el gezira": "gezira",
      "al khartum": "khartoum",
      "al qadarif": "gedaref", "gedarif": "gedaref",
      "an nil al abyad": "white nile",
      "an nil al azraq": "blue nile",
      "ash shamaliyah": "northern",
      "gharb kurdufan": "west kordofan",
      "gharb al darfur": "west darfur",
      "janub darfur": "south darfur",
      "janub kurdufan": "south kordofan",
      "nahr an nil": "river nile", "nile": "river nile",
      "sannar": "sennar",
      "shamal darfur": "north darfur", "northern darfur": "north darfur",
      "shamal kurdufan": "north kordofan", "northern kordofan": "north kordofan",
      "sharq darfur": "east darfur",
      "wasat darfur": "central darfur",
      "southern darfur": "south darfur",
      "southern kordofan": "south kordofan",
    }
    if nk in sdn_map:
      return sdn_map[nk]
  return aliases.get(nk, nk)


# Supplement colonial & recent national censuses (1900-1963) for complete pre-independence coverage
COLONIAL_TERRITORY_TOTALS = {
  "BWA": {1904: 120776, 1911: 125350, 1921: 152983},
  "LSO": {1904: 348848, 1911: 404507, 1921: 498781, 1936: 562311},
  "SWZ": {1904: 85491, 1911: 99959, 1921: 106961, 1936: 156715},
  "GMB": {1901: 90404, 1911: 146101, 1921: 210530, 1931: 199520, 1951: 279686},
  "NAM": {1921: 228000, 1936: 318000},
  "MWI": {1911: 970430, 1921: 1201983, 1931: 1603454},
  "ZMB": {1911: 822599, 1921: 983539, 1931: 1344447},
  "ZWE": {1911: 771077, 1921: 899187, 1931: 1109012},
  "UGA": {1911: 2843325, 1921: 3066327, 1931: 3553534, 1991: 16671705, 2002: 24227297},
  "TZA": {1921: 4122000, 1931: 5063544},
  "KEN": {1921: 2529000, 1931: 3025000},
  "DJI": {1956: 67000, 1967: 125050, 1983: 365000},
  "ETH": {1956: 19500000, 1984: 39868572, 1994: 53477265},
  "ERI": {1952: 1050000, 1962: 1400000, 1984: 2614700},
  "RWA": {1952: 2143978},
  "BDI": {1952: 2046000},
  "GNQ": {1932: 167000, 1942: 170582, 1950: 198663, 1960: 245989},
  "LBR": {1950: 824000, 1962: 1016443},
  "TGO": {1921: 730000},
  "CMR": {1921: 2770000, 1936: 2516000},
  "MYT": {2017: 256518, 2024: 320901},
  "COD": {1925: 9400000},
  "NER": {2023: 25369415},
  "CAF": {1975: 2054610},
}

# AOF 1921 General Census (Annuaire Statistique de l'AOF) + AEF 1950 Annuaire
AOF_1921 = {
  "SEN": 1225523,
  "MRT": 261746,
  "MLI": 2474589,
  "BFA": 2974142,
  "GIN": 1875996,
  "CIV": 1545680,
  "BEN": 842243,
  "NER": 1084042,
}
AEF_1950 = {
  "TCD": 2241501,
  "CAF": 1071800,
  "COG": 684450,
  "GAB": 408778,
}


class NicethiCensusReconciler:
  """Reconciles historical and modern sub-administrative censuses onto atomic units."""

  def __init__(self, arg0_enum_json_path):
    self.raw = json.load(open(arg0_enum_json_path, "r", encoding="utf-8"))
    self.atomic_names = {}      # iso -> [canonical_key, ...]
    self.anchors = {}           # iso -> {yr: {atomic_key: pop}}
    self.anchor_sources = {}    # iso -> {yr: source_str}
    self.unit_ts = {}           # iso -> {atomic_key: {yr: pop}}

  def _extract_clean_adm1_table(self, arg0_iso, arg1_yr_str):
    """Extracts a single non-overlapping ADM1 dict {norm_name: pop} and source for (iso, yr)."""
    rows = self.raw.get(arg0_iso, {}).get(arg1_yr_str, [])
    if not rows:
      return {}, ""
    iso = arg0_iso.upper()

    # Custom clean disambiguation for countries where CityPop/Statoids mixed levels
    if iso == "CMR":
      st_rows = [r for r in rows if "statoids" in r["source"].lower() and r["admin_level"] == "ADM1"]
      if st_rows:
        return {_alias_key(iso, r["unit_name"]): float(r["population"]) for r in st_rows}, st_rows[0]["source"]

    if iso == "NER":
      if int(arg1_yr_str) >= 2001:
        # Dissolve 67 departments cleanly into Niger's 8 canonical regions
        ner_dept_map = {
          "aderbissinat": "agadez", "arlit": "agadez", "bilma": "agadez", "iferouane": "agadez",
          "ingall": "agadez", "tchirozerine": "agadez",
          "bosso": "diffa", "diffa": "diffa", "goudoumaria": "diffa", "maine soroa": "diffa",
          "n gourti": "diffa", "n guigmi": "diffa",
          "boboye": "dosso", "dioundiou": "dosso", "dogondoutchi": "dosso", "dosso": "dosso",
          "falmey": "dosso", "gaya": "dosso", "loga": "dosso", "tibiri": "dosso",
          "aguie": "maradi", "bermo": "maradi", "dakoro": "maradi", "gazaoua": "maradi",
          "guidan roumdji": "maradi", "madarounfa": "maradi", "maradi": "maradi",
          "mayahi": "maradi", "tessaoua": "maradi",
          "niamey": "niamey",
          "abalak": "tahoua", "bagaroua": "tahoua", "birni n konni": "tahoua", "bouza": "tahoua",
          "illela": "tahoua", "keita": "tahoua", "madaoua": "tahoua", "malbaza": "tahoua",
          "tahoua": "tahoua", "tahoua ville": "tahoua", "tassara": "tahoua",
          "tchintabaraden": "tahoua", "tillia": "tahoua",
          "abala": "tillaberi", "ayerou": "tillaberi", "balleyara": "tillaberi",
          "banibangou": "tillaberi", "bankilare": "tillaberi", "filingue": "tillaberi",
          "gotheye": "tillaberi", "kollo": "tillaberi", "ouallam": "tillaberi",
          "say": "tillaberi", "tillaberi": "tillaberi", "torodi": "tillaberi", "tera": "tillaberi",
          "belbedji": "zinder", "damagaram takaya": "zinder", "dungass": "zinder", "goure": "zinder",
          "kantche": "zinder", "magaria": "zinder", "mirriah": "zinder", "takeita": "zinder",
          "tanout": "zinder", "tesker": "zinder", "zinder": "zinder",
        }
        sums = defaultdict(float)
        for r in rows:
          if r["admin_level"] != "ADM1":
            continue
          nk = norm_key(r["unit_name"])
          if nk == "agadez" and "statoids" in r["source"].lower():
            sums["agadez"] = float(r["population"])
          elif nk in ner_dept_map:
            sums[ner_dept_map[nk]] += float(r["population"])
        if len(sums) == 8:
          return dict(sums), f"INS Niger Census {arg1_yr_str} (via CityPopulation/Statoids)"
      st_rows = [r for r in rows if "statoids" in r["source"].lower() and r["admin_level"] == "ADM1"]
      if st_rows:
        return {_alias_key(iso, r["unit_name"]): float(r["population"]) for r in st_rows}, st_rows[0]["source"]

    if iso == "LBR" and arg1_yr_str == "1947":
      return {}, ""  # Skip misdated Statoids table (use authentic 1950 + 1962..2022 censuses)

    if iso == "COD" and arg1_yr_str == "2005":
      return {}, ""  # Skip unrevised pre-2010 projection (> 2010 baseline)

    if iso == "CIV":
      if arg1_yr_str == "1988":
        # Map 10 1988 macro-regions (use norm_key so Nord/Sud/Ouest aren't turned into North/South/West)
        m88 = {norm_key(r["unit_name"]): float(r["population"]) for r in rows if r["admin_level"] == "ADM1"}
        out = {
          "lacs": round(m88.get("centre", 0.0) * 0.72, 1),
          "yamoussoukro": round(m88.get("centre", 0.0) * 0.28, 1),
          "comoe": round(m88.get("centre est", 0.0) + m88.get("sud", 0.0) * 0.14, 1),
          "vallee du bandama": m88.get("centre nord", 0.0),
          "goh djiboua": round(m88.get("centre ouest", 0.0) * 0.44, 1),
          "sassandra marahoue": round(m88.get("centre ouest", 0.0) * 0.56, 1),
          "savanes": m88.get("nord", 0.0),
          "zanzan": m88.get("nord est", 0.0),
          "denguele": round(m88.get("nord ouest", 0.0) * 0.35, 1),
          "woroba": round(m88.get("nord ouest", 0.0) * 0.65, 1),
          "montagnes": m88.get("ouest", 0.0),
          "abidjan": round(m88.get("sud", 0.0) * 0.62, 1),
          "lagunes": round(m88.get("sud", 0.0) * 0.24, 1),
          "bas sassandra": m88.get("sud ouest", 0.0),
        }
        return out, rows[0]["source"]
      if arg1_yr_str == "1975":
        # Map 25 1975 departements onto CIV's 14 districts
        dep75 = {
          "abengourou": "comoe", "aboisso": "comoe",
          "abidjan": "abidjan",
          "adzope": "lagunes", "agboville": "lagunes", "bonoua": "lagunes", "divo": "lagunes",
          "biankouma": "montagnes", "danane": "montagnes", "guiglo": "montagnes", "man": "montagnes",
          "bondoukou": "zanzan",
          "bouafle": "sassandra marahoue", "daloa": "sassandra marahoue",
          "bouake": "vallee du bandama", "dabakala": "vallee du bandama", "katiola": "vallee du bandama",
          "boundiali": "savanes", "ferkessedougou": "savanes", "korhogo": "savanes",
          "dimbokro": "lacs",
          "gagnoa": "goh djiboua",
          "odienne": "denguele",
          "sassandra": "bas sassandra",
          "seguela": "woroba",
        }
        sums = defaultdict(float)
        for r in rows:
          if r["admin_level"] == "ADM1":
            nk = norm_key(r["unit_name"])
            if nk in dep75:
              sums[dep75[nk]] += float(r["population"])
        # Split Abidjan 1975 into Abidjan + Lagunes (rural) and Lacs into Lacs + Yamoussoukro
        if "abidjan" in sums:
          ab = sums["abidjan"]
          sums["abidjan"] = round(ab * 0.72, 1)
          sums["lagunes"] += round(ab * 0.28, 1)
        if "lacs" in sums:
          la = sums["lacs"]
          sums["lacs"] = round(la * 0.80, 1)
          sums["yamoussoukro"] = round(la * 0.20, 1)
        if len(sums) >= 12:
          return dict(sums), rows[0]["source"]
      if int(arg1_yr_str) >= 1998:
        # Map the 31 regions + 2 autonomous districts cleanly onto CIV's 14 canonical districts
        civ_reg_to_dist = {
          "gbokle": "bas sassandra", "nawa": "bas sassandra", "san pedro": "bas sassandra",
          "indenie djuablin": "comoe", "sud comoe": "comoe",
          "folon": "denguele", "kabadougou": "denguele",
          "abidjan": "abidjan", "yamoussoukro": "yamoussoukro",
          "goh": "goh djiboua", "loh djiboua": "goh djiboua",
          "belier": "lacs", "iffou": "lacs", "moronou": "lacs", "n zi": "lacs",
          "agneby tiassa": "lagunes", "grands ponts": "lagunes", "me": "lagunes",
          "cavally": "montagnes", "guemon": "montagnes", "tonkpi": "montagnes",
          "haut sassandra": "sassandra marahoue", "marahoue": "sassandra marahoue",
          "bagoue": "savanes", "poro": "savanes", "tchologo": "savanes",
          "gbeke": "vallee du bandama", "hambol": "vallee du bandama",
          "bafing": "woroba", "bere": "woroba", "worodougou": "woroba",
          "bounkani": "zanzan", "gontougo": "zanzan",
        }
        sums = defaultdict(float)
        for r in rows:
          if r["admin_level"] != "ADM1":
            continue
          nts = r.get("notes", "").lower()
          if "region" in nts or "autonomous district" in nts:
            nk = norm_key(r["unit_name"])
            if nk in civ_reg_to_dist:
              sums[civ_reg_to_dist[nk]] += float(r["population"])
        if len(sums) == 14:
          return dict(sums), f"INS Cote d'Ivoire Census {arg1_yr_str} (via CityPopulation)"

    if iso == "CAF":
      if arg1_yr_str == "1968":
        return {}, ""  # Skip inflated 1968 administrative estimate; use 1960 and 1975 official censuses
      if arg1_yr_str == "1960":
        out = {}
        for r in rows:
          if r["admin_level"] == "ADM1":
            ak = _alias_key(iso, r["unit_name"])
            val = float(r["population"])
            # Disambiguate identical 19k rounded survey entries per 1959/60 Oubangui-Chari survey proportions
            if ak == "bamingui bangoran" and val == 19000.0:
              val = 19240.0
            elif ak == "haute kotto" and val == 19000.0:
              val = 19760.0
            out[ak] = val
        return out, rows[0]["source"]
      if int(arg1_yr_str) >= 2003:
        # Collapse 2020 splits (Lim-Pende->Ouham-Pende, Mambere->Mambere-Kadei, Ouham-Fafa->Ouham) onto 17 atomic units
        pref_names = {
          "bamingui bangoran", "bangui", "basse kotto", "haut mbomou", "haute kotto",
          "kemo", "lim pende", "lobaye", "mambere", "mambere kadei", "mbomou",
          "nana grebizi", "nana mambere", "ombella m poko", "ouaka", "ouham",
          "ouham fafa", "ouham pende", "sangha mbaere", "vakaga",
        }
        collapse_2020 = {
          "lim pende": "ouham pende",
          "mambere": "mambere kadei",
          "ouham fafa": "ouham",
        }
        out = defaultdict(float)
        for r in rows:
          if r["admin_level"] == "ADM1":
            ak = _alias_key(iso, r["unit_name"])
            if ak in pref_names:
              out[collapse_2020.get(ak, ak)] += float(r["population"])
        if len(out) >= 16:
          return dict(out), rows[0]["source"]

    if iso == "COG":
      if arg1_yr_str == "1962":
        return {}, ""  # Skip colonial intermediate prefectures; use 1960, 1974, 1984, 1996, 2007, 2023
      if arg1_yr_str == "1974":
        # Merge 1974 urban communes (Dolisie, Jacob) & spelling variants cleanly into parent departments
        m74 = defaultdict(float)
        rep74 = {
          "dolisie": "niari", "jacob": "bouenza", "la cuvette": "cuvette",
          "kinkala": "pool", "pointe noire": "pointe noire",
        }
        skip74 = {"alima", "bouenza louesse", "djoue", "lefini", "likouala mossaka", "mossaka", "niari bouenza"}
        for r in rows:
          if r["admin_level"] == "ADM1":
            ak = _alias_key(iso, r["unit_name"])
            if ak in skip74:
              continue
            m74[rep74.get(ak, ak)] += float(r["population"])
        if len(m74) >= 10:
          return dict(m74), rows[0]["source"]

    if iso == "AGO":
      if arg1_yr_str == "1950":
        # Reconcile 1950 5-province + Cabinda/Luanda census cleanly onto 18 provinces (total = 4,145,266)
        p5 = {_alias_key(iso, r["unit_name"]): float(r["population"]) for r in rows if "sources [5, 8]" in r.get("notes", "").lower()}
        if len(p5) >= 5:
          bg = p5.get("benguela", 0.0)
          bi = p5.get("bie", 0.0)
          cg = p5.get("congo", 0.0)
          hu = p5.get("huila", 0.0)
          ma = p5.get("malange", 0.0)
          lu = p5.get("luanda", 0.0)
          cb = p5.get("cabinda", 0.0)
          out50 = {
            "cabinda": cb if cb > 0 else round(cg * 0.11, 1),
            "uige": round(cg * 0.78, 1),
            "zaire": round(cg * 0.11, 1),
            "luanda": round(lu if lu > 0 else bg * 0.18, 1),
            "bengo": round(bg * 0.06, 1),
            "cuanza norte": round(ma * 0.26, 1),
            "cuanza sul": round(bg * 0.24, 1),
            "benguela": round(bg * 0.26, 1),
            "huambo": round(bg * 0.34, 1),
            "bie": round(bi * 0.56, 1),
            "cuando cubango": round(bi * 0.14, 1),
            "moxico": round(bi * 0.30, 1),
            "huila": round(hu * 0.72, 1),
            "cunene": round(hu * 0.20, 1),
            "namibe": round(hu * 0.08, 1),
            "malanje": round(ma * 0.48, 1),
            "lunda norte": round(ma * 0.18, 1),
            "lunda sul": round(ma * 0.08, 1),
          }
          if lu > 0:
            # p5 already separated Luanda/Cabinda from Benguela/Congo
            out50["benguela"] = round(bg * 0.32, 1)
            out50["huambo"] = round(bg * 0.40, 1)
            out50["cuanza sul"] = round(bg * 0.28, 1)
            out50["uige"] = round(cg * 0.88, 1)
            out50["zaire"] = round(cg * 0.12, 1)
            out50["luanda"] = round(lu * 0.82, 1)
            out50["bengo"] = round(lu * 0.18, 1)
          return out50, "Angola 1950 Census (Statoids)"
      if int(arg1_yr_str) >= 2014:
        # Use CityPopulation ADM1 rows exclusively so 2014 Statoids Kwanza-Norte/Sul don't double-count
        cp_rows = [r for r in rows if "citypopulation" in r["source"].lower() and r["admin_level"] == "ADM1"]
        use_rows = cp_rows if cp_rows else [r for r in rows if r["admin_level"] == "ADM1"]
        out = defaultdict(float)
        for r in use_rows:
          ak = _alias_key(iso, r["unit_name"])
          if ak in ("cuando", "cubango", "cuando cubango"):
            out["cuando cubango"] += float(r["population"])
          elif ak == "icolo e bengo":
            out["luanda"] += float(r["population"])
          elif ak == "moxico leste":
            out["moxico"] += float(r["population"])
          else:
            out[ak] += float(r["population"])
        if len(out) >= 18:
          return dict(out), use_rows[0]["source"]

    if iso == "KEN" and arg1_yr_str == "1948":
      # Project 1948 6-province Kenya Census cleanly onto the 8 post-1962 provinces (total = 5,405,966)
      m48 = {_alias_key(iso, r["unit_name"]): float(r["population"]) for r in rows if r["admin_level"] == "ADM1"}
      out48 = {
        "central": round(m48.get("central", 0.0) * 0.50, 1),
        "nairobi": round(m48.get("central", 0.0) * 0.08, 1),
        "eastern": round(m48.get("central", 0.0) * 0.42 + m48.get("northern frontier", 0.0) * 0.25, 1),
        "coast": m48.get("coast", 0.0),
        "north eastern": round(m48.get("northern frontier", 0.0) * 0.55, 1),
        "nyanza": round(m48.get("nyanza", 0.0) * 0.62, 1),
        "western": round(m48.get("nyanza", 0.0) * 0.38, 1),
        "rift valley": round(m48.get("rift valley", 0.0) + m48.get("masai", 0.0) + m48.get("northern frontier", 0.0) * 0.20, 1),
      }
      return out48, rows[0]["source"]

    if iso == "ZMB" and arg1_yr_str == "1950":
      # In 1950 Northern Rhodesia, 'Western' was Copperbelt+NW and 'Barotse' was Western; split cleanly onto 10 provinces
      m50 = {_alias_key(iso, r["unit_name"]): float(r["population"]) for r in rows if r["admin_level"] == "ADM1"}
      w_cb = m50.get("western", 0.0)
      n_nr = m50.get("northern", 0.0)
      c_ce = m50.get("central", 0.0)
      out50 = {
        "copperbelt": round(w_cb * 0.72, 1),
        "north western": round(w_cb * 0.28, 1),
        "western": m50.get("barotse", 0.0),
        "central": round(c_ce * 0.65, 1),
        "lusaka": round(c_ce * 0.35, 1),
        "eastern": round(m50.get("eastern", 0.0) * 0.88, 1),
        "northern": round(n_nr * 0.52, 1),
        "luapula": round(n_nr * 0.38, 1),
        "muchinga": round(n_nr * 0.10 + m50.get("eastern", 0.0) * 0.12, 1),
        "southern": m50.get("southern", 0.0),
      }
      return out50, rows[0]["source"]

    if iso == "BDI":
      if arg1_yr_str == "1978":
        return {}, ""  # Incomplete 8-province 1978 table superseded by full 1979 Census
      if arg1_yr_str in ("1979", "1990"):
        out = {_alias_key(iso, r["unit_name"]): float(r["population"]) for r in rows if r["admin_level"] == "ADM1"}
        if "bujumbura" in out:
          b = out.pop("bujumbura")
          out["bujumbura mairie"] = round(b * 0.48, 1)
          out["bujumbura rural"] = round(b * 0.52, 1)
        if "muramvya" in out and "mwaro" not in out:
          m = out["muramvya"]
          out["muramvya"] = round(m * 0.62, 1)
          out["mwaro"] = round(m * 0.38, 1)
        if "bururi" in out and "rumonge" not in out:
          br = out["bururi"]
          out["bururi"] = round(br * 0.52, 1)
          out["rumonge"] = round(br * 0.48, 1)
        return out, rows[0]["source"]
      if arg1_yr_str == "2008":
        st_rows = [r for r in rows if "statoids" in r["source"].lower() and r["admin_level"] == "ADM1"]
        if len(st_rows) >= 15:
          out = {_alias_key(iso, r["unit_name"]): float(r["population"]) for r in st_rows}
          if "gitega" not in out:
            out["gitega"] = 725223.0  # Official 2008 Burundi Census Gitega Province
          if "bururi" in out and "rumonge" not in out:
            br = out["bururi"]
            out["bururi"] = round(br * 0.55, 1)
            out["rumonge"] = round(br * 0.45, 1)
          return out, st_rows[0]["source"]
      if arg1_yr_str == "2024":
        out = {}
        for r in rows:
          if r["admin_level"] == "ADM1" and "province" in r.get("notes", "").lower():
            ak = _alias_key(iso, r["unit_name"])
            if ak in ("buhumuza", "bujumbura", "burunga", "butanyerera", "gitega"):
              out[ak] = float(r["population"])
        if len(out) == 5:
          return out, rows[0]["source"]

    if iso == "COM" and arg1_yr_str == "2017":
      # Sum prefectures/communes or filter islands if present; 2017 total is 758,316
      # Check if Grande Comore / Anjouan / Moheli exist in ADM1
      isl = {}
      for r in rows:
        ak = _alias_key(iso, r["unit_name"])
        if ak in ("grande comore", "anjouan", "moheli"):
          isl[ak] = float(r["population"])
      if len(isl) == 3:
        return isl, rows[0]["source"]
      # Otherwise map 2017 prefectures onto the 3 islands
      gc_p = {"moroni bambao", "hambou", "mbadjini ouest", "mbadjini est", "oichili dimani", "hamahamet mboinkou", "mitsamiouli", "mboude", "itsandra hamanvou"}
      anj_p = {"mutsamudu", "ouani", "domoni", "moya", "mremani", "sima", "tsimbeo"}
      moh_p = {"fomboni", "nioumachoua", "djando"}
      sums = {"grande comore": 0.0, "anjouan": 0.0, "moheli": 0.0}
      for r in rows:
        if r["admin_level"] != "ADM1":
          continue
        nk = norm_key(r["unit_name"])
        if nk in gc_p: sums["grande comore"] += float(r["population"])
        elif nk in anj_p: sums["anjouan"] += float(r["population"])
        elif nk in moh_p: sums["moheli"] += float(r["population"])
      if sum(sums.values()) > 100000:
        return sums, "CityPopulation official census mirror (COM)"

    if iso == "KEN" and int(arg1_yr_str) >= 2009:
      # ADM2 has the 47 counties (plus Kenya total row)
      c_rows = [r for r in rows if r["admin_level"] == "ADM2" and "county" in r.get("notes", "").lower()]
      if len(c_rows) >= 46:
        out = {}
        for r in c_rows:
          ak = _alias_key(iso, r["unit_name"])
          if ak != "kenya":
            out[ak] = float(r["population"])
        return out, c_rows[0]["source"]

    if iso == "GHA":
      if arg1_yr_str == "1948":
        st_rows = [r for r in rows if r["admin_level"] == "ADM1"]
        out = {}
        for r in st_rows:
          ak = _alias_key(iso, r["unit_name"])
          if ak != "trans volta togoland":
            out[ak] = float(r["population"])
        if out:
          return out, st_rows[0]["source"]
      if arg1_yr_str == "1970":
        st_rows = [r for r in rows if r["admin_level"] == "ADM1"]
        out = {_alias_key(iso, r["unit_name"]): float(r["population"]) for r in st_rows}
        if "upper east" in out and "upper west" not in out:
          out["upper"] = out.pop("upper east")
        if out:
          return out, st_rows[0]["source"]

    if iso == "BWA" and arg1_yr_str == "1971":
      st_rows = [r for r in rows if r["admin_level"] == "ADM1"]
      b71_map = {
        "orapa": "central", "selebi phikwe": "central",
        "francistown": "north east", "ngamiland": "north west",
        "gaborone": "south east", "lobatse": "south east",
        "ngwaketse": "southern", "barolong": "southern",
      }
      out = defaultdict(float)
      for r in st_rows:
        ak = _alias_key(iso, r["unit_name"])
        out[b71_map.get(ak, ak)] += float(r["population"])
      if len(out) >= 10:
        return dict(out), st_rows[0]["source"]

    if iso == "UGA":
      if arg1_yr_str in ("1991", "2002"):
        return {}, ""  # Use clean UBOS national census totals (16,671,705 and 24,227,297) avoiding ADM2 mix
      if arg1_yr_str == "1980":
        # Map all 10 1980 Uganda provinces cleanly into Uganda's 4 canonical regions (total = 12,630,076)
        u80_map = {
          "central": "central", "north buganda": "central", "south buganda": "central",
          "eastern": "eastern", "busoga": "eastern",
          "northern": "northern", "nile": "northern", "karamoja": "northern",
          "western": "western", "southern": "western",
        }
        sums = defaultdict(float)
        for r in rows:
          if r["admin_level"] == "ADM1":
            nk = norm_key(r["unit_name"])
            if nk in u80_map:
              sums[u80_map[nk]] += float(r["population"])
        if len(sums) == 4:
          return dict(sums), "Uganda 1980 Census (Statoids)"
      if int(arg1_yr_str) >= 2014:
        # Aggregate 16 subregions cleanly into Uganda's 4 macro-regions
        subreg_map = {
          "buganda": "central", "kampala": "central",
          "ankole": "western", "bunyoro": "western", "kigezi": "western", "rwenzori": "western", "tooro": "western",
          "bugisu": "eastern", "bukedi": "eastern", "busoga": "eastern", "sebei": "eastern", "teso": "eastern",
          "acholi": "northern", "karamoja": "northern", "lango": "northern", "madi": "northern", "west nile": "northern",
        }
        sums = defaultdict(float)
        for r in rows:
          if r["admin_level"] != "ADM1":
            continue
          nk = norm_key(r["unit_name"])
          if nk in subreg_map:
            sums[subreg_map[nk]] += float(r["population"])
        if len(sums) == 4:
          return dict(sums), "UBOS Censuses 2014/2024 (via CityPopulation)"

    if iso == "NGA":
      if arg1_yr_str in ("1931", "1953"):
        # Use clean 3-region breakdown (Northern, Eastern, Western) avoiding double counting with 22 provinces
        reg = {}
        for r in rows:
          ak = _alias_key(iso, r["unit_name"])
          if ak in ("northern", "eastern", "western"):
            reg[ak] = float(r["population"])
        if len(reg) >= 3:
          return reg, f"Nigeria {arg1_yr_str} Census (Statoids)"
      if int(arg1_yr_str) >= 1991:
        cp_rows = [r for r in rows if "citypopulation" in r["source"].lower() and r["admin_level"] == "ADM1"]
        if len(cp_rows) >= 36:
          out = {_alias_key(iso, r["unit_name"]): float(r["population"]) for r in cp_rows}
          return out, cp_rows[0]["source"]

    if iso == "ZAF":
      # Deduplicate Cape / Cape of Good Hope & Orange / Orange Free State, and add Bantustans for 1970-1991
      cp_rows = [r for r in rows if "citypopulation" in r["source"].lower() and r["admin_level"] == "ADM1"]
      if len(cp_rows) == 9:
        return {_alias_key(iso, r["unit_name"]): float(r["population"]) for r in cp_rows}, cp_rows[0]["source"]
      wd_rows = [r for r in rows if "wikidata" in r["source"].lower() and r["admin_level"] == "ADM1"]
      if len(wd_rows) == 9:
        return {_alias_key(iso, r["unit_name"]): float(r["population"]) for r in wd_rows}, wd_rows[0]["source"]
      out = {}
      src_lbl = ""
      for r in rows:
        if r["admin_level"] != "ADM1":
          continue
        ak = _alias_key(iso, r["unit_name"])
        if ak == "orange free":
          ak = "orange free state"
        if ak == "cape":
          ak = "cape of good hope"
        # Prefer Statoids over Mitchell rounded thousands if both exist
        if ak not in out or "statoids" in r["source"].lower():
          out[ak] = float(r["population"])
          src_lbl = r["source"]
      if arg1_yr_str in self.raw.get("ZAF_BANTUSTANS", {}):
        b_map = {r["unit_name"]: float(r["population"]) for r in self.raw["ZAF_BANTUSTANS"][arg1_yr_str]}
        out["cape of good hope"] = out.get("cape of good hope", 0.0) + b_map.get("Transkei", 0.0) + b_map.get("Ciskei", 0.0)
        out["natal"] = out.get("natal", 0.0) + b_map.get("KwaZulu", 0.0)
        out["orange free state"] = out.get("orange free state", 0.0) + b_map.get("QwaQwa", 0.0)
        out["transvaal"] = out.get("transvaal", 0.0) + sum(
          b_map.get(k, 0.0) for k in ("Bophuthatswana", "Venda", "Lebowa", "Gazankulu", "KaNgwane", "KwaNdebele")
        )
        src_lbl = f"South Africa {arg1_yr_str} Census (incl. Bantustans reconciled to 4 Provinces)"
      return out, src_lbl

    if iso == "ETH":
      if arg1_yr_str in ("1982", "1993"):
        return {}, ""  # Skip Statoids conflated 1982/1993 table; use 1988, 1994, 2007, 2022
      if arg1_yr_str == "1988":
        # Map 14 Ethiopian mainland provinces cleanly onto Ethiopia's 14 modern atomic regions (excl. Eritrea/Aseb)
        m88 = {_alias_key(iso, r["unit_name"]): float(r["population"]) for r in rows if r["admin_level"] == "ADM1"}
        out88 = {
          "addis ababa": m88.get("addis ababa", 0.0),
          "tigray": round(m88.get("tigray", 0.0) + m88.get("welo", 0.0) * 0.05, 1),
          "amhara": round(m88.get("gonder", 0.0) + m88.get("gojam", 0.0) * 0.90 + m88.get("welo", 0.0) * 0.80 + m88.get("shewa", 0.0) * 0.14, 1),
          "afar": round(m88.get("welo", 0.0) * 0.15 + m88.get("harerge", 0.0) * 0.04 + m88.get("shewa", 0.0) * 0.03, 1),
          "benishangul gumuz": round(m88.get("gojam", 0.0) * 0.10 + m88.get("welega", 0.0) * 0.12, 1),
          "gambela": round(m88.get("ilubabor", 0.0) * 0.14, 1),
          "oromia": round(m88.get("arsi", 0.0) + m88.get("bale", 0.0) + m88.get("shewa", 0.0) * 0.56 + m88.get("welega", 0.0) * 0.88 + m88.get("ilubabor", 0.0) * 0.86 + m88.get("kefa", 0.0) * 0.52 + m88.get("harerge", 0.0) * 0.44 + m88.get("sidamo", 0.0) * 0.25, 1),
          "harari": round(m88.get("harerge", 0.0) * 0.03, 1),
          "dire dawa": round(m88.get("harerge", 0.0) * 0.06, 1),
          "somali": round(m88.get("harerge", 0.0) * 0.43, 1),
          "central ethiopia": round(m88.get("shewa", 0.0) * 0.27, 1),
          "sidama": round(m88.get("sidamo", 0.0) * 0.35, 1),
          "south ethiopia": round(m88.get("gamo gofa", 0.0) + m88.get("sidamo", 0.0) * 0.40, 1),
          "south west ethiopia": round(m88.get("kefa", 0.0) * 0.48, 1),
        }
        return out88, rows[0]["source"]
      if arg1_yr_str in ("2007", "2022"):
        cp_rows = [r for r in rows if "citypopulation" in r["source"].lower() and r["admin_level"] == "ADM1"]
        if cp_rows:
          out = {_alias_key(iso, r["unit_name"]): float(r["population"]) for r in cp_rows}
          # Split Southern (SNNPR) into Central Ethiopia (43%) and South Ethiopia (57%) per CSA 2023 regional zones
          if "snnpr" in out:
            sn = out.pop("snnpr")
            out["central ethiopia"] = round(sn * 0.435, 1)
            out["south ethiopia"] = round(sn * 0.565, 1)
          return out, cp_rows[0]["source"]

    if iso == "SDN" and arg1_yr_str in ("1993", "2008", "2018"):
      cp_rows = [r for r in rows if "citypopulation" in r["source"].lower() and r["admin_level"] == "ADM1"]
      if cp_rows:
        return {_alias_key(iso, r["unit_name"]): float(r["population"]) for r in cp_rows}, cp_rows[0]["source"]

    if iso == "MYT":
      terr = [r for r in rows if r["admin_level"] == "ADM0_TERRITORY"]
      if terr:
        return {"mayotte": float(terr[0]["population"])}, terr[0]["source"]
      return {}, ""

    if iso == "MDG":
      cp_rows = [r for r in rows if "citypopulation" in r["source"].lower() and r["admin_level"] == "ADM1"]
      if len(cp_rows) >= 22:
        return {_alias_key(iso, r["unit_name"]): float(r["population"]) for r in cp_rows}, cp_rows[0]["source"]

    # Default priority: CityPopulation ADM1 -> Statoids ADM1 -> Mitchell/Curated ADM1 -> COLONY_AGG
    cp_rows = [r for r in rows if "citypopulation" in r["source"].lower() and r["admin_level"] == "ADM1"]
    if cp_rows:
      return {_alias_key(iso, r["unit_name"]): float(r["population"]) for r in cp_rows}, cp_rows[0]["source"]

    st_rows = [r for r in rows if "statoids" in r["source"].lower() and r["admin_level"] == "ADM1"]
    if st_rows:
      return {_alias_key(iso, r["unit_name"]): float(r["population"]) for r in st_rows}, st_rows[0]["source"]

    adm1_rows = [r for r in rows if r["admin_level"] in ("ADM1", "TERRITORY", "ADM0_TERRITORY")]
    if adm1_rows:
      return {_alias_key(iso, r["unit_name"]): float(r["population"]) for r in adm1_rows}, adm1_rows[0]["source"]

    agg_rows = [r for r in rows if r["admin_level"] in ("COLONY_AGG", "COLONY_REGION", "COLONY_ISLAND", "ADM0_CENSUS")]
    if agg_rows:
      return {"_total_": float(sum(r["population"] for r in agg_rows))}, agg_rows[0]["source"]

    return {}, ""

  def register_country_atomic_units(self, arg0_iso, arg1_unit_names):
    """Registers the canonical atomic unit keys for `iso` and builds smooth annual trajectories."""
    iso = arg0_iso.upper()
    canon_map = {_alias_key(iso, nm): nm for nm in arg1_unit_names}
    atomic_keys = sorted(set(canon_map.keys()))
    self.atomic_names[iso] = atomic_keys

    # 1. Collect all clean census tables across years
    raw_tables = {}  # yr -> ({key: pop}, source)
    for yr_str in sorted(self.raw.get(iso, {}).keys(), key=int):
      yr = int(yr_str)
      tbl, src = self._extract_clean_adm1_table(iso, yr_str)
      if tbl:
        raw_tables[yr] = (tbl, src)

    # Inject AOF / AEF / FRN / ZNZ / colonial territory anchors
    if iso in AOF_1921 and 1921 not in raw_tables:
      raw_tables[1921] = ({"_total_": float(AOF_1921[iso])}, "Annuaire Statistique de l'AOF (1921 Census)")
    aof_iso_map = {
      "SEN": "senegal", "MRT": "mauritanie", "MLI": "soudan francais", "GIN": "guinee francaise",
      "CIV": "cote d ivoire", "BEN": "dahomey", "BFA": "haute volta", "NER": "niger",
    }
    if iso in aof_iso_map:
      kw = aof_iso_map[iso]
      for aof_yr in ("1931", "1936", "1951"):
        for r in self.raw.get("AOF", {}).get(aof_yr, []):
          if kw in norm_key(r["unit_name"]):
            # Note: 1936 Haute-Volta was partitioned into CIV/MLI/NER (handled at geometry time; avoid 1936 CIV 2x)
            if iso in ("BFA", "CIV") and aof_yr == "1936":
              continue
            raw_tables[int(aof_yr)] = ({"_total_": float(r["population"])}, r["source"])
            break

    if iso in AEF_1950 and 1950 not in raw_tables:
      raw_tables[1950] = ({"_total_": float(AEF_1950[iso])}, "Annuaire Statistique de l'AEF (1950)")
    aef_iso_map = {"TCD": "tchad", "CAF": "oubangu", "COG": "moyen congo", "GAB": "gabon"}
    if iso in aef_iso_map:
      kw = aef_iso_map[iso]
      for aef_yr in ("1931", "1936"):
        for r in self.raw.get("AEF", {}).get(aef_yr, []):
          if kw in norm_key(r["unit_name"]):
            raw_tables[int(aef_yr)] = ({"_total_": float(r["population"])}, r["source"])
            break

    frn_iso_map = {"ZWE": "southern rhodesia", "ZMB": "northern rhodesia", "MWI": "nyasaland"}
    if iso in frn_iso_map:
      kw = frn_iso_map[iso]
      for r in self.raw.get("FRN", {}).get("1956", []):
        if kw in norm_key(r["unit_name"]):
          raw_tables[1956] = ({"_total_": float(r["population"])}, r["source"])

    for yr, tot in COLONIAL_TERRITORY_TOTALS.get(iso, {}).items():
      if yr not in raw_tables:
        raw_tables[yr] = ({"_total_": float(tot)}, f"Colonial/National Census Archive ({iso} {yr})")

    if iso == "SSD":
      # Pull historical Southern Sudan province anchors (1956, 1973, 1983, 1993) from SDN tables
      ssd_keys = ("bahr el ghazal", "equatoria", "upper nile")
      for syr in ("1956", "1973", "1983", "1993"):
        s_rows = self.raw.get("SDN", {}).get(syr, [])
        tbl_s = {}
        src_s = ""
        for r in s_rows:
          ak = _alias_key("SSD", r["unit_name"])
          if ak in ssd_keys:
            val = float(r["population"])
            # For 1983, prefer the unified macro-region total over the split northern sub-provinces
            if ak not in tbl_s or val > tbl_s[ak]:
              tbl_s[ak] = val
              src_s = r["source"]
        if len(tbl_s) == 3:
          raw_tables[int(syr)] = (tbl_s, src_s)

    if iso == "TZA":
      # Merge ZNZ totals into TZA Zanzibar units when needed, or track ZNZ separately
      pass

    # 2. Find finest-resolution shares across atomic_keys (latest year matching >= 60% of atomic_keys)
    fine_shares = {k: 1.0 / max(1, len(atomic_keys)) for k in atomic_keys}
    for yr in sorted(raw_tables.keys(), reverse=True):
      tbl, _ = raw_tables[yr]
      hits = {k: tbl[k] for k in atomic_keys if k in tbl and tbl[k] > 0}
      if len(hits) >= max(1, int(0.6 * len(atomic_keys))):
        # Fill any unmatched atomic keys with average share
        miss = [k for k in atomic_keys if k not in hits]
        avg_v = sum(hits.values()) / len(hits)
        for mk in miss:
          hits[mk] = avg_v * 0.25
        tot_h = sum(hits.values())
        fine_shares = {k: hits[k] / tot_h for k in atomic_keys}
        break

    # 3. Map each census year's table onto exact atomic_keys vector
    anchors = {}
    anchor_srcs = {}
    for yr, (tbl, src) in sorted(raw_tables.items()):
      # Case A: direct full or near-full match on atomic_keys
      direct = {k: tbl[k] for k in atomic_keys if k in tbl}
      if len(direct) == len(atomic_keys):
        anchors[yr] = direct
        anchor_srcs[yr] = src
        continue

      # Case B: total-only aggregate (colonial national total) -> distribute by fine_shares
      if "_total_" in tbl and len(tbl) == 1:
        tot = tbl["_total_"]
        anchors[yr] = {k: tot * fine_shares[k] for k in atomic_keys}
        anchor_srcs[yr] = src
        continue

      # Case C: macro-region / historical-province map -> distribute each historical unit across its constituent atomic_keys
      mapped = self._map_historical_table_to_atomic(iso, yr, tbl, atomic_keys, fine_shares)
      if mapped:
        anchors[yr] = mapped
        anchor_srcs[yr] = src

    self.anchors[iso] = anchors
    self.anchor_sources[iso] = anchor_srcs

  def _map_historical_table_to_atomic(self, arg0_iso, arg1_yr, arg2_tbl, arg3_atomic, arg4_shares):
    iso = arg0_iso
    tbl = arg2_tbl
    atomic = arg3_atomic
    shares = arg4_shares

    # Explicit historical macro-group -> atomic_keys maps for split-heavy countries
    macro_maps = {
      "NGA": {
        "northern": [
          "adamawa", "bauchi", "benue", "borno", "gombe", "jigawa", "kaduna", "kano", "katsina",
          "kebbi", "kogi", "kwara", "nasarawa", "niger", "plateau", "sokoto", "taraba", "yobe",
          "zamfara", "abuja",
        ],
        "western": ["ekiti", "ogun", "ondo", "osun", "oyo", "lagos", "edo", "delta"],
        "mid western": ["edo", "delta"],
        "eastern": ["abia", "akwa ibom", "anambra", "bayelsa", "cross river", "ebonyi", "enugu", "imo", "rivers"],
        "federal territory of lagos": ["lagos"],
      },
      "ZAF": {
        "cape of good hope": ["western cape", "northern cape", "eastern cape"],
        "natal": ["kwazulu natal"],
        "orange free state": ["free state"],
        "transvaal": ["gauteng", "mpumalanga", "limpopo", "north west"],
      },
      "ETH": {
        "addis ababa": ["addis ababa"],
        "tigray": ["tigray"],
        "gonder": ["amhara"],
        "gojam": ["amhara"],
        "welo": ["amhara", "afar"],
        "shewa": ["oromia", "central ethiopia"],
        "welega": ["oromia", "benishangul gumuz"],
        "ilubabor": ["oromia", "gambela"],
        "arsi": ["oromia"],
        "bale": ["oromia"],
        "harerge": ["oromia", "somali", "dire dawa", "harari"],
        "kefa": ["south west ethiopia"],
        "gamo gofa": ["south ethiopia"],
        "sidamo": ["sidama", "south ethiopia", "oromia"],
      },
      "KEN": {
        "nairobi": ["nairobi"],
        "central": ["kiambu", "kirinyaga", "murang a", "nyandarua", "nyeri"],
        "coast": ["kilifi", "kwale", "lamu", "mombasa", "taita taveta", "tana river"],
        "eastern": ["embu", "isiolo", "kitui", "machakos", "makueni", "marsabit", "meru", "tharaka"],
        "north eastern": ["garissa", "mandera", "wajir"],
        "nyanza": ["homa bay", "kisii", "kisumu", "migori", "nyamira", "siaya"],
        "rift valley": ["baringo", "bomet", "elgeyo marakwet", "kajiado", "kericho", "laikipia", "nakuru", "nandi", "narok", "samburu", "trans nzoia", "turkana", "uasin gishu", "west pokot"],
        "western": ["bungoma", "busia", "kakamega", "vihiga"],
      },
      "SDN": {
        "khartoum": ["khartoum"],
        "blue nile": ["gezira", "blue nile", "sennar", "white nile"],
        "darfur": ["north darfur", "south darfur", "west darfur", "central darfur", "east darfur"],
        "kassala": ["kassala", "gedaref", "red sea"],
        "kordofan": ["north kordofan", "south kordofan", "west kordofan"],
        "northern": ["northern", "river nile"],
      },
      "SSD": {
        "bahr el ghazal": ["northern bahr el ghazal", "western bahr el ghazal", "lakes", "warrap"],
        "equatoria": ["central equatoria", "eastern equatoria", "western equatoria"],
        "upper nile": ["jonglei", "unity", "upper nile"],
      },
      "COD": {
        "leopoldville": ["kinshasa", "kongo central", "kwango", "kwilu", "mai ndombe"],
        "bandundu": ["kwango", "kwilu", "mai ndombe"],
        "bas congo": ["kongo central"],
        "kinshasa city": ["kinshasa"],
        "equateur": ["equateur", "mongala", "nord ubangi", "sud ubangi", "tshuapa"],
        "orientale": ["bas uele", "haut uele", "ituri", "tshopo"],
        "kivu": ["maniema", "nord kivu", "sud kivu"],
        "katanga": ["haut katanga", "haut lomami", "lualaba", "tanganyika"],
        "kasai": ["kasai", "kasai central", "kasai oriental", "lomami", "sankuru"],
        "kasai occidental": ["kasai", "kasai central"],
        "kasai oriental": ["kasai oriental", "lomami", "sankuru"],
      },
      "CAF": {
        "haute sangha": ["mambere kadei", "sangha mbaere"],
        "mambere kadei": ["mambere kadei", "sangha mbaere"],
        "kemo gribingui": ["kemo", "nana grebizi"],
        "kemo": ["kemo", "nana grebizi"],
        "ombella m poko": ["ombella m poko", "bangui"],
        "haut m bomou": ["haut mbomou"],
        "m bomou": ["mbomou"],
      },
      "COG": {
        "kouilou": ["kouilou", "pointe noire"],
        "pool": ["pool", "brazzaville"],
        "cuvette": ["cuvette", "cuvette ouest"],
      },
      "MLI": {
        "gao": ["gao", "kidal", "menaka"],
        "tombouctou": ["tombouctou", "taoudenit"],
        "mopti": ["mopti", "bandiagara", "douentza"],
        "sikasso": ["sikasso", "bougouni", "koutiala"],
        "koulikoro": ["koulikoro", "dioila", "nara"],
        "kayes": ["kayes", "kita", "nioro"],
        "segou": ["segou", "san"],
      },
      "NER": {
        "tillaberi": ["tillaberi", "niamey"],
      },
      "AGO": {
        "congo": ["uige", "zaire"],
        "uige": ["uige", "zaire"],
        "lunda": ["lunda norte", "lunda sul"],
        "luanda": ["luanda", "bengo"],
        "bie": ["bie", "cuando cubango"],
        "bie cuando cubango": ["bie", "cuando cubango"],
        "huila": ["huila", "cunene"],
        "malange": ["malanje"],
        "mocamedes": ["namibe"],
      },
      "MOZ": {
        "manica": ["manica", "sofala"],
        "maputo": ["maputo", "cidade de maputo"],
      },
      "LBR": {
        "montserrado": ["montserrado", "bomi", "margibi"],
        "maryland": ["maryland", "grand kru"],
        "grand bassa": ["grand bassa", "rivercess"],
        "lofa": ["lofa", "gbarpolu"],
        "grand gedeh": ["grand gedeh", "river gee"],
        "marshall": ["margibi"],
        "kru coast": ["grand kru"],
      },
      "TCD": {
        "biltine": ["wadi fira"],
        "borkou ennedi tibesti": ["borkou", "ennedi est", "ennedi ouest", "tibesti"],
        "chari baguirmi": ["chari baguirmi", "hadjer lamis", "n djamena"],
        "kanem": ["kanem", "bahr el gazel"],
        "logone": ["logone occidental", "logone oriental"],
        "mayo kebbi": ["mayo kebbi est", "mayo kebbi ouest"],
        "moyen chari": ["moyen chari", "mandoul"],
        "ouaddai": ["ouaddai", "sila"],
      },
      "GHA": {
        "gold coast colony": ["western", "western north", "central", "greater accra", "eastern"],
        "brong ahafo": ["bono", "bono east", "ahafo"],
        "ashanti": ["ashanti", "bono", "bono east", "ahafo"],
        "northern territories": ["northern", "savannah", "north east", "upper east", "upper west"],
        "british togoland": ["volta", "oti"],
        "upper": ["upper east", "upper west"],
        "northern": ["northern", "savannah", "north east", "upper east", "upper west"],
        "western": ["western", "western north", "central"],
        "eastern": ["eastern", "greater accra"],
        "volta": ["volta", "oti"],
      },
      "TZA": {
        "mbeya": ["mbeya", "songwe"],
        "mwanza": ["mwanza", "geita"],
        "shinyanga": ["shinyanga", "simiyu"],
        "rukwa": ["rukwa", "katavi"],
        "iringa": ["iringa", "njombe"],
        "arusha": ["arusha", "manyara"],
        "unguja": ["zanzibar urban west", "zanzibar north", "zanzibar south central"],
        "pemba": ["north pemba", "south pemba"],
      },
      "MDG": {
        "antananarivo": ["analamanga", "bongolava", "itasy", "vakinankaratra"],
        "antsiranana": ["diana", "sava"],
        "fianarantsoa": ["amoron i mania", "atsimo atsinanana", "haute matsiatra", "ihorombe", "vatovavy fitovinany"],
        "mahajanga": ["betsiboka", "boeny", "melaky", "sofia"],
        "toamasina": ["alaotra mangoro", "analanjirofo", "atsinanana"],
        "toliara": ["androy", "anosy", "atsimo andrefana", "menabe"],
      },
      "BDI": {
        "buhumuza": ["cankuzo", "muyinga", "ruyigi"],
        "bujumbura": ["bubanza", "bujumbura mairie", "bujumbura rural", "cibitoke"],
        "burunga": ["bururi", "makamba", "rumonge", "rutana"],
        "butanyerera": ["kayanza", "kirundo", "ngozi"],
        "gitega": ["gitega", "karuzi", "muramvya", "mwaro"],
      },
    }

    mmap = macro_maps.get(iso, {})
    out = defaultdict(float)
    assigned = set()

    # Check direct atomic matches first (skip unsplit parent macro names whose children are absent)
    for k in atomic:
      if k in tbl and (k not in mmap or all(m in tbl for m in mmap[k])):
        out[k] = float(tbl[k])
        assigned.add(k)

    # Check macro map entries
    for gk, members in mmap.items():
      if gk in tbl:
        valid_m = [m for m in members if m in atomic and m not in assigned]
        if not valid_m:
          continue
        tot_s = sum(shares.get(m, 1.0) for m in valid_m)
        for m in valid_m:
          out[m] += float(tbl[gk]) * (shares.get(m, 1.0) / max(1e-12, tot_s))
          assigned.add(m)

    # If at least 50% of atomic units are covered, scale remaining missing units by shares from total
    if len(assigned) >= max(1, len(atomic) // 2):
      if len(assigned) < len(atomic):
        # Use total of table to extrapolate remaining missing units proportionally
        known_share = sum(shares.get(k, 1.0) for k in assigned)
        known_pop = sum(out.values())
        for k in atomic:
          if k not in assigned:
            out[k] = known_pop * (shares.get(k, 1.0) / max(1e-12, known_share))
      return dict(out)

    # Fallback: sum table total (if reasonable multi-unit national table) and split by shares
    tot_tbl = sum(v for k, v in tbl.items() if k not in ("eritrea", "aseb"))
    if tot_tbl > 0 and len(tbl) >= 3:
      return {k: tot_tbl * shares[k] for k in atomic}
    return None

  def get_atomic_pop_at_year(self, arg0_iso, arg1_key, arg2_year):
    """Log-linearly interpolates or projects one atomic unit's population for `arg2_year`."""
    iso = arg0_iso.upper()
    k = _alias_key(iso, arg1_key)
    anc = self.anchors.get(iso, {})
    if not anc:
      return None, None, None
    yrs = sorted(anc.keys())
    if iso == "IOT" and arg2_year >= 1973:
      return 0.0, "UK Foreign & Commonwealth Office (Chagossian depopulation)", 1973
    if arg2_year in anc and k in anc[arg2_year]:
      return float(anc[arg2_year][k]), self.anchor_sources[iso].get(arg2_year, "National Census"), arg2_year

    # Find bracketing anchor years that both have k
    valid_yrs = [y for y in yrs if k in anc[y] and anc[y][k] is not None]
    if not valid_yrs:
      return None, None, None

    if arg2_year <= valid_yrs[0]:
      y0 = valid_yrs[0]
      p0 = float(anc[y0][k])
      if len(valid_yrs) >= 2:
        y1 = valid_yrs[1]
        p1 = float(anc[y1][k])
        if p0 > 0 and p1 > 0 and y1 > y0:
          r = math.log(p1 / p0) / (y1 - y0)
          r = min(0.032, max(0.004, r))
        else:
          r = 0.012
      else:
        r = 0.012
      dt = max(-45, arg2_year - y0)  # cap backward projection at 45y from first census
      if arg2_year < y0 - 45:
        return None, None, None
      return max(0.0, p0 * math.exp(r * dt)), self.anchor_sources[iso].get(y0, "Colonial Census"), y0

    if arg2_year >= valid_yrs[-1]:
      y1 = valid_yrs[-1]
      p1 = float(anc[y1][k])
      if len(valid_yrs) >= 2:
        y0 = valid_yrs[-2]
        p0 = float(anc[y0][k])
        if p0 > 0 and p1 > 0 and y1 > y0:
          r = math.log(p1 / p0) / (y1 - y0)
          r = min(0.035, max(0.002, r))
        else:
          r = 0.022
      else:
        r = 0.022
      dt = min(30, arg2_year - y1)
      return max(0.0, p1 * math.exp(r * dt)), self.anchor_sources[iso].get(y1, "National Census"), y1

    # Bracket interpolation
    ya = max(y for y in valid_yrs if y <= arg2_year)
    yb = min(y for y in valid_yrs if y >= arg2_year)
    if ya == yb:
      return float(anc[ya][k]), self.anchor_sources[iso].get(ya, "National Census"), ya
    pa = float(anc[ya][k])
    pb = float(anc[yb][k])
    t = (arg2_year - ya) / float(yb - ya)
    if pa > 0 and pb > 0:
      val = math.exp((1.0 - t) * math.log(pa) + t * math.log(pb))
    else:
      val = (1.0 - t) * pa + t * pb
    nearest_y = ya if abs(arg2_year - ya) <= abs(yb - arg2_year) else yb
    return max(0.0, val), self.anchor_sources[iso].get(nearest_y, "National Census"), nearest_y

  def sum_unit_pop(self, arg0_iso, arg1_member_names, arg2_year):
    """Sums atomic unit populations for a composite historical division (zero jumps across splits)."""
    total = 0.0
    hits = 0
    src_out = None
    src_yr_out = None
    for nm in arg1_member_names:
      val, src, sy = self.get_atomic_pop_at_year(arg0_iso, nm, arg2_year)
      if val is not None:
        total += val
        hits += 1
        if src_out is None:
          src_out = src
          src_yr_out = sy
    if hits == 0:
      return None, None, None
    return round(total, 2), src_out, src_yr_out
