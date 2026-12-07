"""
Modular hierarchical demographic enumeration & parent-child mass reconciliation
for macroregion NICETHI (Sub-Saharan Africa) across ADM1, ADM2, ADM3 & composite rasters.
"""

import argparse
from collections import defaultdict
import glob
import json
import math
import os
import re
import sys
import unicodedata

import cv2
import numpy as np

REPO_ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", "..", "..", "..", "..", ".."))
SHARED_DIR = os.path.join(REPO_ROOT, "histmap", "1.data_raw", "population_regional", "_shared")
if SHARED_DIR not in sys.path:
  sys.path.insert(0, SHARED_DIR)

import viscount_adm123_raster_builder as rbuilder  # noqa: E402

NICETHI_HGIS_DIR = os.path.join(REPO_ROOT, "histmap", "1.data_raw", "population_regional", "NICETHI", "_shared", "subadmin_hgis")
ENUM_JSON = os.path.join(NICETHI_HGIS_DIR, "enumerations", "nicethi_subadmin_enumerations.json")
SHARD_JSONL = os.path.join(REPO_ROOT, "histmap", "2.data_cleaning", "atlas_subadmin", "shards", "NICETHI.jsonl")
UID_AREA_CACHE = os.path.join(NICETHI_HGIS_DIR, "enumerations", "nicethi_uid_area_km2.json")
ARF_EVIDENCE_JSON = os.path.join(REPO_ROOT, "histmap", "1.data_raw", "population_regional", "NICETHI", "_shared", "settlement_sources", "africa_research_files_extracted_evidence.json")
MITCHELL_DIR = r"F:\Preserves\br-mitchell\output\json\africa_asia_oceania"
RASTERS_DIR = os.path.join(NICETHI_HGIS_DIR, "rasters")

SURVEY_BORDER_UIDS = {"NI_NAM_2B_0020_KARAS", "NI_NAM_2B_0102_GROOTFONTEIN"}
STRAIGHT_PARALLEL_NAMES = {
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
}
ISLAND_NAME_RE = re.compile(r"\b(?:pemba|unguja|zanzibar|mafia|annob[oó]n|bioko|fernando po|santa isabel|pr[ií]ncipe|s[aã]o tom[eé]|bijag[oó]s|bolama|bubaque|gor[eé]e|bazaruto|inhaca|nosy be|sainte marie|moh[eé]li|anjouan|grande comore|ngazidja|mayotte|rodrigues|agal[eé]ga|ukerewe|idjwi|rusinga|lamu|pate|ilha de mo[cç]ambique)\b", re.I)
ISLAND_ISOS = {"CPV", "STP", "COM", "MYT", "MUS", "SYC", "REU", "SHN"}

NICETHI_ATTESTATION_ROWS = [
  {
    "year_start": -10000,
    "year_end": 999,
    "adm1": "unattested",
    "adm2": "unattested",
    "adm3": "unattested",
    "reason": "Pre-1000 CE Palaeolithic, Pastoral Neolithic, Nok/Early Iron Age, Aksumite, and pre-state horizons across Sub-Saharan Africa lack contiguous sub-administrative shard polygons; Stage A HYDE/KK10 kriged substrata are preserved unscaled.",
  },
  {
    "year_start": 1000,
    "year_end": 1799,
    "adm1": "attested",
    "adm2": "unattested",
    "adm3": "unattested",
    "reason": "Wagadu/Ghana, Takrur, Sosso, Diarra, Mali, Songhai, Kanem-Bornu, Hausa States, Jolof, Kaabu, Oyo, Benin, Kongo, Luba-Lunda, Rozwi, Maravi, Mutapa, Kilwa, Swahili city-states, Aksum/Zagwe/Solomonic Abyssinian provinces, Medri Bahri, Ifat/Adal, and Gumuz/Funj marches attested at ADM1 via Africa Research Files plates and OpenHistoricalMap; contiguous ADM2/ADM3 cadastres unmapped.",
  },
  {
    "year_start": 1800,
    "year_end": 1895,
    "adm1": "attested",
    "adm2": "partially_attested",
    "adm3": "unattested",
    "reason": "Pre-Partition ADM1 polities (Sokoto Caliphate emirates, Toucouleur/Massina, Asante, Abeokuta/Ibadan, Abyssinia/Ethiopia, Zanzibar, Merina Madagascar, Cape/Natal/Boer Republics) attested at ADM1, with genuine archival L2 provincial plates (Sokoto/West Africa 1850-1884, Abyssinia 1860-1880, South Africa 1885-1894) partially attested at ADM2 via local Africa Research Files plates.",
  },
  {
    "year_start": 1896,
    "year_end": 1959,
    "adm1": "attested",
    "adm2": "unattested",
    "adm3": "unattested",
    "reason": "Colonial-era ADM1 territories, provinces, and regions (AOF, AEF, Belgian Congo, British East/West/Central/Southern Africa, German/Italian territories, Portuguese Angola/Mozambique/Guinea, Ethiopia) attested at ADM1 with colonial census tabulations; contiguous colonial ADM2 cadastres lacking archival plate polygons are preserved unattested cleanly rather than back-projecting or clustering modern grids.",
  },
  {
    "year_start": 1960,
    "year_end": 1994,
    "adm1": "attested",
    "adm2": "attested",
    "adm3": "unattested",
    "reason": "Post-independence sovereign ADM1 provinces/regions/states and ADM2 districts/departements/counties/cercles attested across Sub-Saharan African polities via legislative lineages, geoBoundaries, GADM 4.1, and UN OCHA COD-AB; modern contemporary ADM3 datasets post-date 1994.",
  },
  {
    "year_start": 1995,
    "year_end": 2026,
    "adm1": "attested",
    "adm2": "attested",
    "adm3": "partially_attested",
    "reason": "Full post-independence ADM1 (~630 units) and ADM2 (~4,500+ units) across all 49 Sub-Saharan African polities paired with 28 contemporary census ADM3 datasets (woredas, communes, sous-prefectures, arrondissements, wards, sub-counties, chiefdoms, payams, collines, umurenge, postos, local municipalities) phased in cleanly from 1995 to 2013 with inland waterbodies excluded.",
  },
]

PREFIX_TO_ISO = {
  "ADA5913": "CMR", "AEF6289": "AEF", "AGO": "AGO", "AGO4591": "AGO", "AOF6792": "AOF",
  "AOI7211": "ERI", "ARO5063": "NGA", "BAG6835": "TCD", "BDI7487": "BDI", "BEN6666": "BEN",
  "BUN6484": "SEN", "BWA6684": "BWA", "CAF6780": "CAF", "CAPE1800": "ZAF", "CAPE5582": "ZAF",
  "CFS6688": "COD", "CIV6290": "CIV", "CMR6670": "CMR", "CMR6972": "CMR", "COG6289": "COG",
  "CPV4107": "CPV", "DJI6297": "DJI", "ERI6654": "ERI", "ETH3505": "ETH", "GAB6768": "GAB",
  "GEA6683": "TZA", "GHA4804": "GHA", "GIN6799": "GIN", "GIN7411": "GIN", "GMB4953": "GMB",
  "GNB4145": "GNB", "GNQ5494": "GNQ", "GNQ7177": "GNQ", "GNQ7498": "GNQ", "GSWA6661": "NAM", "GWA6824": "NER",
  "KEN6819": "KEN", "KEN7108": "KEN", "KUTI6834": "CAF", "LAG6529": "NGA", "LBR6331": "LBR",
  "LSO6308": "LSO", "MAT4413": "AGO", "MBA5085": "AGO", "MDG5472": "MDG", "MLI6792": "MLI",
  "MOZ4261": "MOZ", "MWI6800": "MWI", "NAM7085": "NAM", "NER7147": "NER", "NGA6795": "NGA",
  "NGA6871": "NGA", "OFS6877": "ZAF", "SAR6435": "ZAF", "SEN4942": "SEN", "SIL4725": "TCD",
  "SLE5537": "SLE", "SML6167": "SOM", "SOK5817": "NGA", "SOM6775": "SOM", "SOM6829": "SOM",
  "SSD6866": "SSD", "SWZ5320": "SWZ", "TCD6876": "TCD", "TGO6669": "TGO", "TZA7098": "TZA",
  "UBG6780": "CAF", "UGA6813": "UGA", "UV19": "BFA", "UV47": "BFA", "WAD4821": "TCD",
  "WUK6796": "NGA", "ZMB6870": "ZMB", "ZMB6873": "ZMB", "ZWE6784": "ZWE",
  "ANG4591": "AGO", "BAR4901": "ZMB", "BRN3856": "TCD", "GEL5113": "SOM", "KAA4440": "GNB",
  "KAZ5298": "COD", "MAH6652": "SSD", "MAR4161": "MWI", "MDB2871": "ERI", "MOR4785": "MLI",
  "MOZ4261_COL": "MOZ", "AGO4591_COL": "AGO", "AGO7373_COL": "AGO", "AGO7373": "AGO", "TGO6981": "TGO",
  "NRI2570": "NGA", "OMN2032": "TZA", "UUK4520": "NAM",
}

KW_TO_ISO = [
  ("northern rhodesia", "ZMB"), ("southern rhodesia", "ZWE"), ("nyasaland", "MWI"),
  ("northern cameroons", "NGA"), ("southern cameroons", "CMR"), ("br_scam", "CMR"),
  ("thembuland", "ZAF"), ("transkei", "ZAF"), ("griqualand", "ZAF"), ("pondoland", "ZAF"),
  ("port st", "ZAF"), ("kaffraria", "ZAF"), ("cape province", "ZAF"), ("cape colony", "ZAF"),
  ("cape of good hope", "ZAF"), ("natal", "ZAF"), ("orange free state", "ZAF"),
  ("transvaal", "ZAF"), ("stellaland", "ZAF"),
  ("walvis bay", "NAM"), ("upingtonia", "NAM"), ("south-west africa", "NAM"),
  ("bakwena", "BWA"), ("bakgatla", "BWA"), ("bangwaketse", "BWA"), ("barolong", "BWA"),
  ("ghanzi", "BWA"), ("bamangwato", "BWA"),
  ("middle congo", "COG"), ("french gabon", "GAB"), ("burundi", "BDI"), ("rwanda", "RWA"),
  ("lado", "SSD"), ("french sudan", "MLI"), ("upper senegal and niger", "MLI"),
  ("french chad", "TCD"), ("territory of chad", "TCD"), ("ubangi-shari", "CAF"),
  ("french upper volta", "BFA"), ("niger military", "NER"),
  ("mozambique company", "MOZ"), ("nyassa company", "MOZ"), ("zambezia", "MOZ"),
  ("northern captaincies", "MOZ"), ("southern captaincies", "MOZ"), ("sul do save", "MOZ"),
  ("manica e sofala", "MOZ"),
  ("kongo", "AGO"), ("kasanje", "AGO"), ("ovimbundu", "AGO"),
  ("ashanti", "GHA"), ("brong", "GHA"), ("anlo", "GHA"),
  ("gwandu", "NGA"), ("katsina", "NGA"), ("misau", "NGA"), ("oyo", "NGA"),
  ("ibadan", "NGA"), ("ilorin", "NGA"), ("old calabar", "NGA"), ("borno", "NGA"),
  ("italian ethiopia", "ETH"), ("waalo", "SEN"), ("baol", "SEN"), ("futa tooro", "SEN"),
  ("gajaaga", "SEN"), ("saloum", "SEN"), ("casamance", "SEN"), ("fuladu", "SEN"),
  ("imerina", "MDG"), ("sakalava", "MDG"), ("boina", "MDG"), ("madagascar", "MDG"),
  ("pemba", "TZA"), ("unguja", "TZA"), ("zanzibar", "TZA"),
  ("damagaram", "NER"), ("adar", "NER"), ("dinguiraye", "GIN"),
  ("wagadugu", "BFA"), ("yatenga", "BFA"), ("fada n'gurma", "BFA"),
  ("barotseland", "ZMB"), ("rift valley and masai", "KEN"),
  ("it_som", "SOM"), ("somalia governorate", "SOM"),
  ("ankole", "UGA"), ("nkore", "UGA"),
  ("moyen-congo", "COG"), ("haut-oubangui", "CAF"),
  ("kayes", "MLI"), ("bamako", "MLI"), ("segou", "MLI"), ("ségou", "MLI"),
  ("timbuktu", "MLI"), ("first military", "MLI"),
  ("second military", "BFA"), ("bobo-dioulasso", "BFA"),
  ("third military", "NER"), ("zinder", "NER"),
]

MITCHELL_KEYS = {
  "AGO": ["angola"], "BDI": ["burundi"], "BEN": ["benin"],
  "BFA": ["burkina_faso", "burkino_faso"], "BWA": ["botswana"],
  "CAF": ["central_african_republic", "central_african"],
  "CIV": ["ivory_coast"], "CMR": ["cameroon"], "COD": ["zaire"], "COG": ["congo"],
  "COM": ["comoros"], "CPV": ["cape_verde_islands"], "ETH": ["ethiopia"], "GAB": ["gabon"],
  "GHA": ["ghana"], "GIN": ["guinea"], "GMB": ["gambia"], "GNB": ["guinea_bissau"],
  "GNQ": ["equatorial_guinea"], "KEN": ["kenya"], "LBR": ["liberia"], "LSO": ["lesotho"],
  "MDG": ["madagascar"], "MLI": ["mali"], "MOZ": ["mozambique"],
  "MRT": ["mauritania", "mauritani"], "MUS": ["mauritius"], "MWI": ["malawi"],
  "NAM": ["namibia"], "NER": ["niger"], "NGA": ["nigeria"], "REU": ["reunion"],
  "RWA": ["rwanda", "rwandaurwndi"], "SDN": ["sudan"], "SEN": ["senegal"],
  "SHN": ["st_helena"], "SLE": ["sierra_leone"], "SOM": ["somalia"],
  "STP": ["sao_tome_e_principe"], "SWZ": ["swaziland"], "SYC": ["seychelles"],
  "TCD": ["chad"], "TGO": ["togo"], "TZA": ["tanzania", "zanzibar"],
  "UGA": ["uganda"], "ZAF": ["south_africa", "cape", "cape_of_good", "natal"],
  "ZMB": ["zambia"], "ZWE": ["zimbabwe"],
}

VALID_ISOS = set(MITCHELL_KEYS.keys()) | {"ATF", "DJI", "ERI", "IOT", "MYT", "SSD", "SOL", "AOF", "AEF"}

UNIT_ENUM_ALIASES = {
  "AGO": {
    "cuando cubango": ["kuando kubango"], "cuanza norte": ["kwanza norte"], "cuanza sul": ["kwanza sul"],
    "quissama": ["quicama", "quiçama"],
  },
  "BEN": {"atakora": ["atacora"], "kouffo": ["couffo"], "oueme": ["oueme"]},
  "BFA": {"komonjdjari": ["komondjari"], "oubritenga": ["oubritenga"], "kadiogo": ["kadiogo"]},
  "CMR": {
    "east": ["est"], "far north": ["extreme nord"], "north": ["nord"],
    "north west": ["nord ouest"], "south": ["sud"], "south west": ["sud ouest"],
    "west": ["ouest"], "centre cameroon": ["centre"], "littoral cameroon": ["littoral"],
    "british southern cameroons": ["sud ouest", "nord ouest"],
  },
  "COD": {
    "haut zaire": ["orientale", "haut congo"], "shaba": ["katanga"],
    "kivu": ["nord kivu", "sud kivu", "maniema"], "bas congo": ["kongo central"],
    "bandundu": ["kwango", "kwilu", "mai ndombe"],
  },
  "ERI": {
    "northern red sea": ["semenawi keyih bahri", "northen red sea"],
    "northen red sea": ["northern red sea", "semenawi keyih bahri"],
    "southern red sea": ["debubawi keyih bahri"], "maekel": ["ma akel"],
  },
  "ETH": {
    "hareri": ["harari", "harar"], "beneshangul gumu": ["benishangul gumuz", "benishangul gumz"],
    "snnpr": ["southern nations nationalities and peoples", "southern nations"],
    "begemder": ["gondar", "gonder"], "gemu gofa": ["gamo gofa"], "kaffa": ["kefa"],
    "illubabor": ["ilubabor"], "wollega": ["wellega"], "wollo": ["welo"],
    "shewa": ["shoa"], "tigray": ["tigre"], "awsa": ["afar"],
    "teltele": ["teletele"], "mena": ["dolo mena"], "selamgo": ["selamago"],
    "gnangatom": ["nyangatom"], "dugda dawa": ["dugida dawa"], "miyo": ["miyu"],
    "welkait": ["welkayit"], "akaki kalit": ["akaki kaliti"], "kolfe keran": ["kolfe keraniyo"],
    "nefas silk": ["nefas silk lafto"], "hawasa town": ["hawassa"], "dire dawa town": ["dire dawa"],
    "oromia special zone": ["oromia"], "segen area peoples": ["segen peoples"],
    "dirashe special woreda": ["derashe"], "dewa harewa": ["dawe harewa"],
  },
  "GHA": {"upper": ["upper east", "upper west"], "brong ahafo": ["brong ahafo"], "akyem mansa": ["akyemansa"]},
  "IOT": {"chagos archipelago": ["british indian ocean"]},
  "KEN": {"tharaka": ["tharaka nithi"], "elgeyo marakwet": ["elgeyo marakwet"]},
  "MDG": {"matsiatra ambony": ["haute matsiatra"], "antsiranana": ["diego suarez"], "mahajanga": ["majunga"], "toamasina": ["tamatave"], "toliana": ["toliara", "tulear"]},
  "MUS": {"agalega": ["agalega islands"]},
  "MYT": {"kani keli": ["kani keli"]},
  "NAM": {"kavango": ["kavango east", "kavango west"], "karas": ["karras"], "caprivi": ["zambezi"]},
  "NGA": {
    "abuja federal capital": ["abuja capital", "federal capital", "abuja"], "fct": ["abuja capital", "federal capital"],
    "gongola": ["adamawa", "taraba"], "bendel": ["edo", "delta"], "benue plateau": ["benue", "plateau", "nasarawa"],
    "east central": ["enugu", "anambra", "imo", "abia", "ebonyi"], "north central": ["kaduna", "katsina"],
    "north eastern": ["bauchi", "borno", "yobe", "gombe", "adamawa", "taraba"],
    "north western": ["sokoto", "kebbi", "zamfara", "niger"], "south eastern": ["cross river", "akwa ibom"], "kwanar": ["kwara"],
    "emohua": ["emuoha"], "isiukwuato": ["isuikwuato"], "atigbo": ["atisbo"],
    "zango kataf": ["zangon kataf"], "shagamu": ["sagamu"], "aiyedade": ["aiyedaade"],
    "birni kudu": ["birnin kudu"], "wamako": ["wamakko"],
  },
  "RWA": {"city of kigali": ["kigali", "kigali city"], "eastern": ["est"], "northern": ["nord"], "southern": ["sud"], "western": ["ouest"]},
  "SLE": {"western area": ["western"], "western area urban": ["western urban", "freetown"], "western area rural": ["western rural"]},
  "SOM": {"lower juba": ["jubbada hoose"], "middle juba": ["jubbada dhexe"], "lower shebelle": ["shabeellaha hoose"], "middle shebelle": ["shabeellaha dhexe"]},
  "SYC": {
    "bel ombre": ["belombre"], "pointe la": ["pointe larue"], "outer isla": ["outer islands"],
    "la digue a": ["la digue and inner islands"], "baie saint": ["baie sainte anne"], "baie lazar": ["baie lazare"],
    "anse royal": ["anse royale"], "anse etoil": ["anse etoile"], "anse aux p": ["anse aux pins"],
  },
  "TZA": {
    "north pemba": ["kaskazini pemba"], "south pemba": ["kusini pemba"],
    "pemba": ["north pemba", "south pemba"], "pemba island": ["north pemba", "south pemba"],
    "zanzibar urban west": ["mjini magharibi", "zanzibar urban west"], "north unguja": ["kaskazini unguja"], "south unguja": ["kusini unguja"],
  },
  "ZAF": {
    "northern transvaal": ["limpopo"], "eastern transvaal": ["mpumalanga"], "kwa zulu natal": ["kwazulu natal"],
    "pwv": ["gauteng"], "pwv pretoria witwatersrand vereeniging": ["gauteng"],
    "province of natal": ["natal"], "natal": ["natal"], "cape": ["cape", "cape of good hope"], "orange free": ["orange free", "orange river"],
  },
}

HISTORICAL_SYNTHETIC_MERGE_GROUPS = {
  "BEN": {
    "atacora": ["atacora", "donga"], "atlantique": ["atlantique", "littoral"],
    "borgou": ["borgou", "alibori"], "mono": ["mono", "couffo"],
    "oueme": ["oueme", "plateau"], "zou": ["zou", "collines"],
  },
  "CMR": {"littoral and west cameroon": ["littoral", "ouest", "west"], "coastal": ["littoral", "sud ouest"]},
  "ETH": {
    "shewa": ["north shewa", "east shewa", "west shewa", "southwest shewa", "addis ababa"],
    "harerghe": ["east harerghe", "west harerghe", "harari", "dire dawa"],
    "wellega": ["east wellega", "west wellega", "qelem wellega", "horo guduru wellega"],
    "gojjam": ["east gojam", "west gojam", "awi"],
    "tigray": ["central tigray", "eastern tigray", "north western tigray", "southern tigray", "western tigray"],
  },
  "GHA": {
    "upper": ["upper east", "upper west"], "northern": ["northern", "savannah", "north east"],
    "volta": ["volta", "oti"], "western": ["western", "western north"], "brong ahafo": ["bono", "bono east", "ahafo"],
  },
  "KEN": {"rift valley and masai": ["rift valley", "masai"]},
  "MLI": {"gao": ["gao", "kidal", "menaka", "taoudenni"]},
  "NAM": {"kavango": ["kavango east", "kavango west"]},
  "SDN": {
    "bahr el ghazal": ["northern bahr el ghazal", "western bahr el ghazal", "lakes", "warrap"],
    "equatoria": ["central equatoria", "eastern equatoria", "western equatoria"],
    "upper nile": ["jonglei", "unity", "upper nile"],
  },
  "SSD": {
    "bahr el ghazal": ["northern bahr el ghazal", "western bahr el ghazal", "lakes", "warrap"],
    "equatoria": ["central equatoria", "eastern equatoria", "western equatoria"],
    "upper nile": ["jonglei", "unity", "upper nile"],
  },
  "SEN": {
    "dakar": ["cap vert", "cap-vert", "dakar region"],
    "sine saloum": ["fatick", "kaolack", "kaffrine"], "casamance": ["ziguinchor", "kolda", "sedhiou"],
    "fleuve": ["saint louis", "matam"], "senegal oriental": ["tambacounda", "kedougou"],
  },
  "SLE": {
    "north west": ["kambia", "karene", "port loko"],
    "eastern": ["kailahun", "kenema", "kono"],
    "southern": ["bo", "bonthe", "moyamba", "pujehun"],
    "northern": ["bombali", "falaba", "koinadugu", "tonkolili"],
    "western area": ["western area rural", "western area urban"],
  },
  "ZMB": {"barotse": ["western"], "barotseland": ["western"]},
  "UGA": {
    "central": ["buganda", "kampala"], "eastern": ["bugisu", "bukedi", "busoga", "sebei", "teso"],
    "northern": ["acholi", "karamoja", "lango", "madi", "west nile"],
    "western": ["ankole", "bunyoro", "kigezi", "rwenzori", "tooro"],
  },
}

ALLOW_L23_IN_L1_ISOS = {"BFA", "KEN", "MYT", "SHN", "CPV", "STP", "SYC"}


def _norm_key(arg0_text):
  """Normalises unit or territory names to lowercase ASCII tokens for matching."""
  s = unicodedata.normalize("NFKD", str(arg0_text or "")).encode("ascii", "ignore").decode("ascii")
  s = s.lower().strip().replace("'", "").replace("’", "")
  s = re.sub(r"\([^)]*\)", " ", s)
  s = re.sub(r"\b(province|provinces|region|regions|state|states|district|districts|territory|territories|colony|colonies|protectorate|department|departement|departments|municipality|municipalities|prefecture|prefectures|governorate|empire|kingdom|sultanate|republic|aof|aef|adm1|adm2|adm3|mandate|un trust|of|the|and|cercle|cercles)\b", " ", s)
  s = re.sub(r"[^a-z0-9]+", " ", s).strip()
  return s


def _strip_prefix_suffix(arg0_text):
  """Strips administrative prefixes and suffixes (Portuguese, French, English, local)."""
  s = _norm_key(arg0_text)
  s = re.sub(r"^(arrondissement d |arrondissement de |sous prefecture d |sous prefecture de |commune d |commune de |departement d |departement de |cidade da |cidade de |comuna de |distrito da |distrito de |distrito do |posto administrativo de |kata ya |kaominina |colline |umurenge wa |payam |traditional authority |residenza di )", "", s)
  s = re.sub(r" (woreda|ward|clan|chiefdom|local municipality|sub county|town council)$", "", s)
  return s.strip()


def resolve_uid_iso(arg0_uid, arg1_name=""):
  """Resolves an NICETHI unit_id & display name into a 3-letter ISO polity tag."""
  uid = str(arg0_uid or "")
  nm = str(arg1_name or "")
  parts = uid.split("_")
  if parts[0] == "NI" and len(parts) >= 2 and parts[1].upper() in VALID_ISOS:
    return parts[1].upper()
  if len(parts[0]) == 3 and parts[0].upper() in VALID_ISOS:
    return parts[0].upper()
  if parts[0] in ("AOF", "AEF") and len(parts) >= 2 and parts[1].upper() in VALID_ISOS:
    return parts[1].upper()
  low = (nm + " " + uid).lower()
  for kw, iso in KW_TO_ISO:
    if kw in low:
      return iso
  if parts[0] == "NI" and len(parts) >= 3 and parts[2] in PREFIX_TO_ISO:
    return PREFIX_TO_ISO[parts[2]]
  if "SUD" in uid:
    return "SDN"
  return None


def _add_series_point(arg0_series, arg1_year, arg2_val, arg3_src, arg4_rel, arg5_meth, arg6_adm="ADM1"):
  """Stores a demographic data point if finite positive pop and earlier-tier priority or census."""
  if arg2_val is None or not math.isfinite(float(arg2_val)) or float(arg2_val) <= 0.0:
    return
  cur = arg0_series.get(arg1_year)
  prio = {"official_census": 4, "interpolated_census": 3, "official_historical_estimate": 3, "scholarly_estimate": 2, "scholarly_historical_backcast": 1}
  new_p = prio.get(arg4_rel, 1)
  if cur is None or new_p >= prio.get(cur[2], 0):
    arg0_series[arg1_year] = (float(arg2_val), str(arg3_src), str(arg4_rel), str(arg5_meth), str(arg6_adm))


def _interp_series(arg0_yr, arg1_series, arg2_max_nearest=24):
  """Log-linearly interpolates between bracketing years or selects nearest within bound."""
  if not arg1_series:
    return None
  yr = int(arg0_yr)
  if yr in arg1_series:
    val, src, rel, _meth, _lvl = arg1_series[yr]
    return val, src, rel, yr, "exact_year_match", 2.0
  yrs = sorted(arg1_series.keys())
  before = [y for y in yrs if y < yr]
  after = [y for y in yrs if y > yr]
  if before and after:
    y1, y2 = before[-1], after[0]
    if (y2 - y1) <= max(35, arg2_max_nearest * 2):
      v1, s1, _r1, _m1, _l1 = arg1_series[y1]
      v2, _s2, _r2, _m2, _l2 = arg1_series[y2]
      if v1 > 0 and v2 > 0:
        t = (yr - y1) / float(y2 - y1)
        val = math.exp(math.log(v1) * (1.0 - t) + math.log(v2) * t)
        return val, s1, "interpolated_census", y1, "intercensal_log_linear", min(25.0, 5.0 + 0.4 * min(yr - y1, y2 - yr))
  nearest_y = min(yrs, key=lambda y: abs(y - yr))
  dist = abs(nearest_y - yr)
  if dist <= arg2_max_nearest:
    val, src, rel, _m, _l = arg1_series[nearest_y]
    return val, src, rel, nearest_y, "nearest_benchmark_match", min(30.0, 8.0 + 0.8 * dist)
  return None


def _build_fj_backcast_curve():
  """Loads Frankema & Jerven (2014) Table 10 Africa population curve (1850-1960)."""
  curve = {}
  if not os.path.exists(ARF_EVIDENCE_JSON):
    return curve
  arf = json.load(open(ARF_EVIDENCE_JSON, "r", encoding="utf-8"))
  for tbl in arf.get("regional_population_tables", []):
    if tbl.get("table_id") == "Frankema_Jerven_2014_Table_10_Africa_1850_1960":
      for row in tbl.get("rows", []):
        y = int(row.get("year", 0))
        v = row.get("fj_adj1950_m") or row.get("fj_m") or row.get("manning_m")
        if y > 0 and v:
          curve[y] = float(v) * 1e6
  return curve


def _interp_linear_curve(arg0_yr, arg1_curve):
  """Interpolates scalar curve cleanly across decadal points."""
  if not arg1_curve:
    return None
  yrs = sorted(arg1_curve.keys())
  if arg0_yr <= yrs[0]:
    return arg1_curve[yrs[0]]
  if arg0_yr >= yrs[-1]:
    return arg1_curve[yrs[-1]]
  for i in range(len(yrs) - 1):
    y1, y2 = yrs[i], yrs[i + 1]
    if y1 <= arg0_yr <= y2:
      t = (arg0_yr - y1) / float(y2 - y1)
      return arg1_curve[y1] * (1.0 - t) + arg1_curve[y2] * t
  return None


def load_all_enum_tables():
  """Loads and merges ENUM_JSON, Mitchell A1/A3/A5, ARF tables, and conditional merges."""
  raw = json.load(open(ENUM_JSON, "r", encoding="utf-8"))
  by_pol_l1 = defaultdict(dict)
  by_pol_l23 = defaultdict(dict)
  pol_national = defaultdict(dict)
  fj_curve = _build_fj_backcast_curve()

  # 1. Parse nicethi_subadmin_enumerations.json (ADM1, ADM2/3, ADM0 aggregates)
  for ptag, yr_map in raw.items():
    if not isinstance(yr_map, dict):
      continue
    iso = ptag.upper()
    if iso == "SOL":
      iso = "SOM"
    for yr_str, items in yr_map.items():
      if not str(yr_str).isdigit() or not isinstance(items, list):
        continue
      yr = int(yr_str)
      adm1_sum_by_src = defaultdict(float)
      seen_unit_src = set()
      cp_nat_pop = None
      cp_nat_src = None
      for rec in items:
        uname = rec.get("unit_name") or rec.get("unit") or ""
        pop = rec.get("population")
        if not uname or pop is None or float(pop) <= 0:
          continue
        src = rec.get("source") or f"Official census archive ({iso})"
        notes = str(rec.get("notes") or "")
        alvl = str(rec.get("admin_level") or "ADM1").upper()
        n1 = _norm_key(uname)
        n2 = _strip_prefix_suffix(uname)
        nl = uname.lower().strip()
        # Skip wildly inflated Liberia 1947 pre-census estimate (2.66M vs 741k Mitchell)
        if iso == "LBR" and yr == 1947 and "1947 estimates" in notes:
          continue
        # Detect national total rows tagged ADM2 in CityPopulation scrapes (e.g. 'Ethiopia Federal Democratic Republic')
        if alvl == "ADM2" and re.search(r"status=(?:Federal Democratic Republic|United Republic|Republic|Kingdom|Commonwealth)\b", notes, re.I):
          cp_nat_pop = float(pop)
          cp_nat_src = src
          _add_series_point(pol_national[iso], yr, pop, src, "official_census", "census_adm0", "ADM0")
          continue
        if alvl in ("ADM0", "ADM0_TERRITORY", "NATIONAL", "COLONY_AGG", "KINGDOM_EST"):
          _add_series_point(pol_national[iso], yr, pop, src, "official_census", "census_adm0", "ADM0")
          if iso in ("IOT", "ATF", "SHN", "MYT"):
            for cand in {nl, n1, n2, n1.replace(" ", "")}:
              if cand:
                _add_series_point(by_pol_l1[(iso, cand)], yr, pop, src, "official_census", "census_direct", alvl)
          continue
        # Route CMR 'status=Department' rows stored as ADM1 into ADM2 pool so they do not double-sum 10 Provinces
        if iso == "CMR" and alvl == "ADM1" and "status=Department" in notes:
          alvl = "ADM2"
        if alvl in ("ADM1", "ADM1_AGG", "BANTUSTAN"):
          if alvl == "ADM1":
            st_tag = notes.split("status=")[-1].strip() if "status=" in notes else notes.strip()
            sum_src = src
            if (iso == "SLE" and yr in (1901, 1921)) or (iso == "NGA" and yr in (1911, 1921)):
              sum_src = "__COLONY_PLUS_PROT__"
              st_tag = "__COLONY_PLUS_PROT__"
            if (sum_src, st_tag, nl) not in seen_unit_src:
              seen_unit_src.add((sum_src, st_tag, nl))
              if "CityPopulation" in src and st_tag in ("Region", "Chartered City", "City", "Province", "Capital District", "State", "Territory", "District"):
                adm1_sum_by_src[(sum_src, "CP_TOP")] += float(pop)
              else:
                adm1_sum_by_src[(sum_src, st_tag)] += float(pop)
          dst = by_pol_l1
          if alvl == "BANTUSTAN":
            for cand in {nl, n1, n2, n1.replace(" ", "")}:
              if cand:
                _add_series_point(by_pol_l23[(iso, cand)], yr, pop, src, "official_census", "census_direct", alvl)
        else:
          dst = by_pol_l23
        for cand in {nl, n1, n2, n1.replace(" ", "")}:
          if cand:
            _add_series_point(dst[(iso, cand)], yr, pop, src, "official_census", "census_direct", alvl)
        # Keep parenthetical alias if present e.g. 'Limpopo (Northern Transvaal)'
        m_par = re.search(r"\(([^)]+)\)", uname)
        if m_par:
          p_norm = _norm_key(m_par.group(1))
          if p_norm:
            _add_series_point(dst[(iso, p_norm)], yr, pop, src, "official_census", "census_direct", alvl)
      if cp_nat_pop is not None:
        _add_series_point(pol_national[iso], yr, cp_nat_pop, cp_nat_src or f"Official census ({iso})", "official_census", "census_adm0", "ADM0")
      elif adm1_sum_by_src and yr not in pol_national[iso]:
        cp_top = [v for (s, st), v in adm1_sum_by_src.items() if st == "CP_TOP"]
        if cp_top:
          best_sum = max(cp_top)
        else:
          stat_srcs = [v for (s, st), v in adm1_sum_by_src.items() if "statoids" in s.lower()]
          best_sum = max(stat_srcs) if stat_srcs else max(adm1_sum_by_src.values())
        _add_series_point(pol_national[iso], yr, best_sum, f"Sum of enumerated ADM1 censuses ({iso})", "official_census", "adm1_census_sum", "ADM0")

  # 1b. Merge Rural + Urban ADM2 units (e.g. ZWE Beitbridge Rural + Beitbridge Urban -> Beitbridge)
  rural_pairs = defaultdict(lambda: defaultdict(dict))
  for (iso, key), ser in list(by_pol_l23.items()):
    if key.endswith(" rural") or key.endswith(" urban"):
      base = key.rsplit(" ", 1)[0].strip()
      for yr, val_t in ser.items():
        rural_pairs[(iso, base)][yr][key.rsplit(" ", 1)[1]] = val_t
  for (iso, base), yr_sides in rural_pairs.items():
    if (iso, base) in by_pol_l23:
      continue
    for yr, sides in yr_sides.items():
      tot = sum(v[0] for v in sides.values())
      s0 = next(iter(sides.values()))
      _add_series_point(by_pol_l23[(iso, base)], yr, tot, f"{s0[1]} (Rural+Urban merged)", s0[2], "rural_urban_merge", "ADM2")

  # 1c. Populate ETH ADM3 orthographic variants & aggregate ETH ADM2 Zones bottom-up from constituent woredas
  try:
    import difflib
    from shapely.geometry import shape as _shp
    from shapely.strtree import STRtree as _STRtree
    eth2_p = os.path.join(NICETHI_HGIS_DIR, "..", "_gis_cache", "scraped_hgis", "modern_admins", "geoboundaries", "ETH_ADM2.geojson")
    eth3_p = os.path.join(NICETHI_HGIS_DIR, "..", "_gis_cache", "scraped_hgis", "modern_admins", "geoboundaries", "ETH_ADM3.geojson")
    if os.path.exists(eth2_p) and os.path.exists(eth3_p):
      e2_gj = json.load(open(eth2_p, "r", encoding="utf-8"))["features"]
      e3_gj = json.load(open(eth3_p, "r", encoding="utf-8"))["features"]
      cp_e_keys = sorted({k for (pi, k) in by_pol_l23.keys() if pi == "ETH" and k != "ethiopia"})
      def _eth_canon(arg_s):
        return re.sub(r"\b(sp woreda|special woreda|woreda|town|zuria|zuriya|city|ketema)\b", " ", _norm_key(arg_s)).strip()
      cp_can_map = {_eth_canon(k): k for k in cp_e_keys if _eth_canon(k)}
      woreda_alias = {}
      for f3 in e3_gj:
        wnm = str(f3["properties"].get("shapeName") or "")
        n1 = _norm_key(wnm)
        if not n1 or ("ETH", n1) in by_pol_l23:
          continue
        hit_k = None
        for al_cand in UNIT_ENUM_ALIASES.get("ETH", {}).get(n1, []):
          if ("ETH", al_cand) in by_pol_l23:
            hit_k = al_cand
            break
        if not hit_k:
          c1 = _eth_canon(wnm)
          if c1 in cp_can_map:
            hit_k = cp_can_map[c1]
        if not hit_k:
          m_dl = difflib.get_close_matches(n1, cp_e_keys, n=1, cutoff=0.84)
          if m_dl:
            hit_k = m_dl[0]
        if hit_k:
          woreda_alias[n1] = hit_k
          for yr_w, tpl_w in by_pol_l23[("ETH", hit_k)].items():
            _add_series_point(by_pol_l23[("ETH", n1)], yr_w, tpl_w[0], tpl_w[1], tpl_w[2], tpl_w[3], tpl_w[4])
      # Aggregate 2007 and 2022 ETH ADM3 census values into ETH ADM2 zones
      e2_geoms = [_shp(f["geometry"]) for f in e2_gj]
      e2_names = [str(f["properties"].get("shapeName") or "") for f in e2_gj]
      t2 = _STRtree(e2_geoms)
      zone_sums = defaultdict(lambda: defaultdict(float))
      seen_w_in_z = set()
      for f3 in e3_gj:
        wnm = str(f3["properties"].get("shapeName") or "")
        n1 = _norm_key(wnm)
        ser = by_pol_l23.get(("ETH", n1))
        if not ser:
          continue
        g3 = _shp(f3["geometry"])
        pt = g3.representative_point()
        zname = None
        for hi in t2.query(pt):
          if e2_geoms[int(hi)].contains(pt):
            zname = e2_names[int(hi)]
            break
        if not zname:
          best_a = 0.0
          for hi in t2.query(g3):
            ia = g3.intersection(e2_geoms[int(hi)]).area
            if ia > best_a:
              best_a = ia
              zname = e2_names[int(hi)]
        if zname and (zname, n1) not in seen_w_in_z:
          seen_w_in_z.add((zname, n1))
          for cy_z in (2007, 2022):
            if cy_z in ser:
              zone_sums[zname][cy_z] += float(ser[cy_z][0])
      for zname, ymap in zone_sums.items():
        zn1 = _norm_key(zname)
        if ("ETH", zn1) in by_pol_l23:
          continue
        for cy_z, zpop in ymap.items():
          if zpop > 0:
            _add_series_point(by_pol_l23[("ETH", zn1)], cy_z, zpop, "CityPopulation official census mirror (ETH; Zone woreda aggregate)", "official_census", "adm3_zone_aggregate", "ADM2")
  except Exception as exc_eth:
    print(f"[reconcile] WARN ETH zone aggregate skipped: {exc_eth}", flush=True)

  # 2. Populate AOF/AEF colony totals into respective ISOs
  aof_map = {
    "cote d ivoire": "CIV", "dahomey": "BEN", "guinee francaise": "GIN",
    "haute volta": "BFA", "mauritanie": "MRT", "niger": "NER",
    "soudan francais": "MLI", "senegal": "SEN",
  }
  aef_map = {"gabon": "GAB", "moyen congo": "COG", "oubanguichari": "CAF", "tchad": "TCD"}
  for ptag, mp in [("AOF", aof_map), ("AEF", aef_map)]:
    for yr_str, items in (raw.get(ptag) or {}).items():
      if not str(yr_str).isdigit():
        continue
      yr = int(yr_str)
      for rec in items:
        nk = _norm_key(rec.get("unit_name") or "")
        pop = rec.get("population")
        if not pop or float(pop) <= 0:
          continue
        for ksub, dst_iso in mp.items():
          if ksub.replace(" ", "") in nk.replace(" ", ""):
            _add_series_point(pol_national[dst_iso], yr, pop, rec.get("source") or f"{ptag} colonial census", "official_census", f"{ptag.lower()}_census", "ADM0")

  # 3. Parse Mitchell A1 & A5 (with anomaly guards & Tanganyika priority for TZA)
  mit_tables = []
  for fn in ("A1.json", "A5.json"):
    fp = os.path.join(MITCHELL_DIR, fn)
    if os.path.exists(fp):
      obj = json.load(open(fp, "r", encoding="utf-8"))
      mit_tables.append((fn.split(".")[0], obj.get(fn.split(".")[0], obj)))
  for iso, keys in MITCHELL_KEYS.items():
    for tbl_name, inner in mit_tables:
      for ck in keys:
        if iso == "TZA" and ck == "zanzibar":
          continue
        row = inner.get(ck)
        if not isinstance(row, dict):
          continue
        for rk, rv in row.items():
          if rv is None:
            continue
          if iso == "TZA" and rk.startswith("zanzibar_"):
            continue
          m = re.match(r"^(?:population_estimates|census|estimate|pop|tanganyika|of_congo)_(\d{4})$", rk)
          if m:
            cy = int(m.group(1))
            val = float(rv) * 1000.0
            if iso == "GIN" and cy in (1910, 1921) and float(rv) > 4000.0:
              continue
            if iso == "CMR" and cy == 1949 and float(rv) < 1000.0:
              continue
            if iso == "RWA" and cy <= 1949:
              continue
            if iso == "NGA" and cy <= 1920:
              continue
            if iso == "ZWE" and cy in (1931, 1933) and float(rv) < 500.0:
              continue
            if val > 0:
              _add_series_point(pol_national[iso], cy, val, f"Mitchell, International Historical Statistics, Table {tbl_name}", "official_historical_estimate", "mitchell_table", "ADM0")

  # 4. Parse ARF Table 7 (NGA) & Table 8 (GHA) & Zimbabwe 1600-1922 & FJ backcast
  if os.path.exists(ARF_EVIDENCE_JSON):
    arf = json.load(open(ARF_EVIDENCE_JSON, "r", encoding="utf-8"))
    for tbl in arf.get("regional_population_tables", []):
      tid = tbl.get("table_id")
      if tid == "Frankema_Jerven_2014_Table_8_Ghana_1871_2010":
        for r in tbl.get("rows", []):
          y = int(r["year"])
          v = (r.get("revised_k") or r.get("census_k"))
          if v:
            _add_series_point(pol_national["GHA"], y, float(v) * 1000.0, "Frankema & Jerven (2014) Table 8 (Gold Coast/Ghana)", "scholarly_estimate", "fj_table8", "ADM0")
      elif tid == "Zimbabwe_Historical_Population_1600_1922":
        for r in tbl.get("rows", []):
          y = int(r["year"])
          v = r.get("zimbabwe_mid") or r.get("zimbabwe_colonial_est")
          if v:
            _add_series_point(pol_national["ZWE"], y, float(v), "Chirikure et al. (2017) / Frankema & Jerven (2014)", "scholarly_estimate", "arf_zwe", "ADM0")

  # 5. Backcast 1880..1959 missing national years using FJ Table 10 curve from earliest attested anchor >= 1880
  if fj_curve:
    for iso in set(list(MITCHELL_KEYS.keys()) + ["DJI", "ERI", "SSD"]):
      ser = pol_national[iso]
      # For ERI pre-1993 and SSD pre-2008, attach proportional share if missing
      anchor_yrs = [y for y in sorted(ser.keys()) if y >= 1880]
      if not anchor_yrs:
        continue
      y0 = anchor_yrs[0]
      if y0 <= 1890:
        continue
      v0 = ser[y0][0]
      fj_anchor = _interp_linear_curve(y0, fj_curve)
      if not fj_anchor or fj_anchor <= 0:
        continue
      for by in (1880, 1885, 1890, 1900, 1910, 1920, 1930, 1940, 1950):
        if by < y0:
          fj_by = _interp_linear_curve(by, fj_curve)
          if fj_by:
            val = v0 * (fj_by / fj_anchor)
            _add_series_point(ser, by, val, f"Frankema & Jerven (2014) Table 10 back-projection from {y0} census ({iso})", "scholarly_historical_backcast", "fj_table10_backcast", "ADM0")

  # 6. Conditional parent merge series (e.g. BEN 6->12 depts, ZMB Barotse, UGA 17->4 regions, SDN->SSD)
  for iso, groups in HISTORICAL_SYNTHETIC_MERGE_GROUPS.items():
    for parent_key, child_keys in groups.items():
      child_yrs = set()
      for ck in child_keys:
        child_yrs.update(by_pol_l1.get((iso, ck), {}).keys())
      for cy in sorted(child_yrs):
        if cy in by_pol_l1.get((iso, parent_key), {}):
          continue
        vals = [by_pol_l1[(iso, ck)][cy][0] for ck in child_keys if cy in by_pol_l1.get((iso, ck), {})]
        if len(vals) == len(child_keys):
          _add_series_point(by_pol_l1[(iso, parent_key)], cy, sum(vals), f"Aggregated official census divisions ({iso})", "official_census", "conditional_parent_merge", "ADM1")

  iso_ref_px = defaultdict(int)
  ref_p = os.path.join(RASTERS_DIR, "adm1", "subadmin_adm1_meta_2000.json")
  if os.path.exists(ref_p):
    with open(ref_p, "r", encoding="utf-8") as ref_fh:
      for u in json.load(ref_fh).get("units", []):
        iso_r = resolve_uid_iso(u.get("entity_uid") or u.get("code") or "", u.get("name") or "")
        if iso_r:
          iso_ref_px[iso_r] += max(1, int(u.get("pixel_count", 1)))

  uid_area_km2 = {}
  if os.path.exists(SHARD_JSONL):
    rebuild_cache = (not os.path.exists(UID_AREA_CACHE)) or (os.path.getmtime(UID_AREA_CACHE) < os.path.getmtime(SHARD_JSONL))
    if not rebuild_cache:
      try:
        uid_area_km2 = json.load(open(UID_AREA_CACHE, "r", encoding="utf-8"))
      except Exception:
        rebuild_cache = True
    if rebuild_cache:
      from shapely.geometry import shape as _shp_area
      with open(SHARD_JSONL, "r", encoding="utf-8") as sh_fh:
        for line in sh_fh:
          rec = json.loads(line)
          uid_s = str(rec.get("entity_uid") or "")
          best_a = 0.0
          for kf in rec.get("timeline", []):
            gm = kf.get("geom")
            if isinstance(gm, dict):
              try:
                g = _shp_area(gm)
                if not g.is_empty:
                  cy = g.representative_point().y
                  a_km2 = float(g.area) * max(0.2, math.cos(math.radians(cy))) * 12365.0
                  if a_km2 > best_a:
                    best_a = a_km2
              except Exception:
                pass
          if uid_s and best_a > 0.0:
            uid_area_km2[uid_s] = round(best_a, 4)
      os.makedirs(os.path.dirname(UID_AREA_CACHE), exist_ok=True)
      with open(UID_AREA_CACHE, "w", encoding="utf-8") as out_afh:
        json.dump(uid_area_km2, out_afh)

  return {
    "by_pol_l1": by_pol_l1,
    "by_pol_l23": by_pol_l23,
    "pol_national": pol_national,
    "iso_ref_px": dict(iso_ref_px),
    "uid_area_km2": uid_area_km2,
  }


def _direct_lookup(arg0_unit, arg1_yr, arg2_lvl, arg3_tables):
  """Looks up direct census/historical enumeration for a single polygon unit."""
  uid = arg0_unit.get("entity_uid") or arg0_unit.get("code") or ""
  nm = arg0_unit.get("name") or ""
  iso = resolve_uid_iso(uid, nm)
  if not iso:
    return None
  # Federation of Rhodesia & Nyasaland (`NI_FRN_*`) are whole-territory units: resolve straight to national series
  if arg2_lvl == 1 and str(uid).startswith("NI_FRN_"):
    nat_ser = arg3_tables.get("pol_national", {}).get(iso, {})
    res_frn = _interp_series(arg1_yr, nat_ser, 28)
    if res_frn:
      return res_frn
    return None
  max_near = 28 if arg1_yr >= 1980 else (20 if arg1_yr >= 1880 else 15)

  # Pre-1850: strictly guard against leaking post-1850 modern data backward
  by_l1 = arg3_tables["by_pol_l1"]
  by_l23 = arg3_tables["by_pol_l23"]

  def search_iso_pool(target_iso, allow_l23=False):
    pools = [by_l1] if arg2_lvl == 1 else [by_l23]
    if arg2_lvl == 1 and (allow_l23 or target_iso in ALLOW_L23_IN_L1_ISOS):
      pools.append(by_l23)
    nl = nm.lower().strip()
    n1 = _norm_key(nm)
    n2 = _strip_prefix_suffix(nm)
    cands = [nl, n1, n2, n1.replace(" ", "")]
    for alias_list_key in (nl, n1, n2):
      for al in UNIT_ENUM_ALIASES.get(target_iso, {}).get(alias_list_key, []):
        cands.append(al)
    # Try exact candidate keys
    for pool in pools:
      for cand in cands:
        if not cand:
          continue
        ser = pool.get((target_iso, cand))
        if ser:
          # Enforce pre-1850 cutoff: never use >= 1860 census for yr < 1850
          filtered = {k: v for k, v in ser.items() if (arg1_yr >= 1850 or k <= 1855)}
          res = _interp_series(arg1_yr, filtered, max_near)
          if res:
            return res
      # Truncated prefix fallback (SYC 10-char GIS names or unnumbered long administrative names only)
      if (target_iso == "SYC" and len(nl) >= 8) or (len(nl) >= 12 and not re.search(r"\d", nl)):
        for (p_i, p_k), ser in pool.items():
          if p_i == target_iso and p_k.startswith(nl[:8] if target_iso == "SYC" else nl):
            filtered = {k: v for k, v in ser.items() if (arg1_yr >= 1850 or k <= 1855)}
            res = _interp_series(arg1_yr, filtered, max_near)
            if res:
              return res
    return None

  res = search_iso_pool(iso)
  if res:
    return res
  # Cross-polity fallback for ZNZ/TZA, SSD/SDN, MDG_MERINA, ZAF_CAPE, ZAF_BANTUSTANS
  extra = {
    "TZA": ["ZNZ"], "SSD": ["SDN"], "SDN": ["SSD"], "MDG": ["MDG_MERINA"],
    "ZAF": ["ZAF_CAPE", "ZAF_BANTUSTANS"], "NAM": ["ZAF_CAPE"], "SEN": ["SEN_COMMUNES"],
  }.get(iso, [])
  for alt_iso in extra:
    res = search_iso_pool(alt_iso)
    if res:
      return res
  # Allow AOF/AEF/FRN level-1 lookup
  if arg2_lvl == 1:
    for fed in ("AOF", "AEF", "FRN"):
      res = search_iso_pool(fed)
      if res:
        return res
  return None


def _compute_spatial_parents(arg0_yr, arg1_child_lvl, arg2_parent_lvl):
  """Computes child_id -> majority overlapping parent_id using rgb24 rasters."""
  c_path = os.path.join(RASTERS_DIR, f"adm{arg1_child_lvl}", f"subadmin_adm{arg1_child_lvl}_id_{arg0_yr}.png")
  p_path = os.path.join(RASTERS_DIR, f"adm{arg2_parent_lvl}", f"subadmin_adm{arg2_parent_lvl}_id_{arg0_yr}.png")
  if not (os.path.exists(c_path) and os.path.exists(p_path)):
    return {}
  c_img = cv2.imread(c_path, cv2.IMREAD_UNCHANGED)
  p_img = cv2.imread(p_path, cv2.IMREAD_UNCHANGED)
  if c_img is None or p_img is None or c_img.shape[:2] != p_img.shape[:2]:
    return {}
  c_ids = (c_img[:, :, 2].astype(np.int64) << 16) | (c_img[:, :, 1].astype(np.int64) << 8) | c_img[:, :, 0].astype(np.int64)
  p_ids = (p_img[:, :, 2].astype(np.int64) << 16) | (p_img[:, :, 1].astype(np.int64) << 8) | p_img[:, :, 0].astype(np.int64)
  mask = (c_ids > 0) & (p_ids > 0)
  if not np.any(mask):
    return {}
  pairs = (c_ids[mask] << 24) | p_ids[mask]
  uniq, counts = np.unique(pairs, return_counts=True)
  best = {}
  for pair_val, cnt in zip(uniq, counts):
    cid = int(pair_val >> 24)
    pid = int(pair_val & 0xFFFFFF)
    if cid not in best or cnt > best[cid][1]:
      best[cid] = (pid, int(cnt))
  return {cid: pid for cid, (pid, _) in best.items()}


def _apply_enum(arg0_unit, arg1_pop, arg2_src, arg3_rel, arg4_eyr, arg5_meth, arg6_unc=15.0):
  """Applies enumeration fields consistently onto a unit dictionary."""
  arg0_unit["population"] = round(max(1.0, float(arg1_pop)), 2)
  arg0_unit["enumeration_source"] = str(arg2_src)
  arg0_unit["population_reliability"] = str(arg3_rel)
  arg0_unit["enumeration_year"] = int(arg4_eyr)
  arg0_unit["enumeration_method"] = str(arg5_meth)
  arg0_unit["uncertainty_pct"] = float(arg6_unc)


def reconcile_year_metas(arg0_yr, arg1_metas, arg2_tables, arg3_dry_run=False):
  """Re-enriches ADM1, ADM2, ADM3 unit lists for a year with hierarchical reconciliation."""
  l1_units = arg1_metas.get(1, {}).get("units", [])
  l2_units = arg1_metas.get(2, {}).get("units", [])
  l3_units = arg1_metas.get(3, {}).get("units", [])
  pol_nat = arg2_tables["pol_national"]

  # 1. Direct enumeration on L1, L2, L3
  direct_flags = {1: set(), 2: set(), 3: set()}
  for lvl, units in [(1, l1_units), (2, l2_units), (3, l3_units)]:
    for u in units:
      u["adm_level"] = lvl
      u_iso = resolve_uid_iso(u.get("entity_uid") or u.get("code") or "", u.get("name") or "")
      res = _direct_lookup(u, arg0_yr, lvl, arg2_tables)
      if res:
        val, src, rel, eyr, meth, unc = res
        _apply_enum(u, val, src, rel, eyr, meth, unc)
        direct_flags[lvl].add(u["id"])
      else:
        u["population"] = None
        u["population_reliability"] = "unenumerated"
        u["enumeration_method"] = "unenumerated_boundaries_only"

  # Pre-1885: keep strict historical integrity (no Mitchell/FJ backcast before 1885 except direct censuses & ZAF_CAPE)
  if arg0_yr < 1885:
    cape_units = [u for u in l1_units if "CAPE1800" in (u.get("entity_uid") or "") or "CAPE5582" in (u.get("entity_uid") or "")]
    if cape_units and (arg0_yr >= 1790):
      c_nat = _interp_series(arg0_yr, pol_nat.get("ZAF_CAPE", {}), 35)
      if c_nat:
        c_px = sum(max(1, int(u.get("pixel_count", 1))) for u in cape_units)
        for u in cape_units:
          share = c_nat[0] * (max(1, int(u.get("pixel_count", 1))) / float(max(1, c_px)))
          _apply_enum(u, share, c_nat[1], c_nat[2], c_nat[3], "cape_colony_census_disaggregation", 18.0)
    if arg0_yr >= 1800:
      # Still link parent->child for 1800..1884 where parent was directly enumerated
      _reconcile_child_level(arg0_yr, l2_units, l1_units, 2, 1, direct_flags[2])
    return

  # 2. National disaggregation for unenumerated ADM1 units (1885..2026)
  by_iso_l1 = defaultdict(list)
  for u in l1_units:
    iso = resolve_uid_iso(u.get("entity_uid") or u.get("code") or "", u.get("name") or "")
    if iso:
      by_iso_l1[iso].append(u)
  for iso, units in by_iso_l1.items():
    unenum = [u for u in units if (u.get("population") or 0) <= 0]
    if not unenum:
      continue
    nat = _interp_series(arg0_yr, pol_nat.get(iso, {}), 35)
    if nat:
      nat_pop, nat_src, nat_rel, nat_eyr, nat_meth, _ = nat
      enum_sum = sum(float(u["population"]) for u in units if (u.get("population") or 0) > 0)
      rem = max(0.0, nat_pop - enum_sum)
      px_sum = sum(max(1, int(u.get("pixel_count", 1))) for u in unenum)
      tot_px_all = sum(max(1, int(u.get("pixel_count", 1))) for u in units)
      ref_px = (arg2_tables.get("iso_ref_px") or {}).get(iso, 0)
      partial_cov = ref_px > 0 and tot_px_all < 0.75 * float(ref_px)
      if rem > 0 and px_sum > 0:
        for u in unenum:
          u_px = max(1, int(u.get("pixel_count", 1)))
          share = rem * (u_px / float(px_sum))
          if partial_cov:
            share = min(share, nat_pop * (u_px / float(ref_px)))
          _apply_enum(u, share, f"{nat_src} (pixel-weighted remainder)", nat_rel, nat_eyr, "national_residual_pixel_disaggregation", 22.0)
      else:
        # Enumerated units already exceed nat_pop: allocate via mean country pixel density, then normalize or preserve direct
        tot_px_all = sum(max(1, int(u.get("pixel_count", 1))) for u in units)
        for u in units:
          if u in unenum:
            share = nat_pop * (max(1, int(u.get("pixel_count", 1))) / float(max(1, tot_px_all)))
            _apply_enum(u, share, f"{nat_src} (density disaggregation)", nat_rel, nat_eyr, "national_pixel_disaggregation", 25.0)
    else:
      # Federation / cross-territory fallback (e.g. AOF / AEF colonies without standalone year)
      enum_u = [u for u in units if (u.get("population") or 0) > 0]
      if enum_u:
        avg_dens = sum(u["population"] for u in enum_u) / float(sum(max(1, int(u.get("pixel_count", 1))) for u in enum_u))
        for u in unenum:
          _apply_enum(u, avg_dens * max(1, int(u.get("pixel_count", 1))), f"Regional density extrapolation ({iso})", "scholarly_estimate", arg0_yr, "iso_density_fallback", 28.0)

  # 3. Parent -> Child mass-conserving reconciliation: ADM1 -> ADM2
  area_map = arg2_tables.get("uid_area_km2") or {}
  if l2_units and l1_units:
    _reconcile_child_level(arg0_yr, l2_units, l1_units, 2, 1, direct_flags[2], arg6_area_map=area_map)

  # 3b. Fill any remaining unlinked L2 units BEFORE L2->L3 using own-level national remainder/density
  _fill_unlinked_level(arg0_yr, l2_units, l1_units, pol_nat, 2, arg5_area_map=area_map)

  # 4. Parent -> Child mass-conserving reconciliation: ADM2 -> ADM3 (all L2 parents now populated)
  if l3_units and l2_units:
    _reconcile_child_level(arg0_yr, l3_units, l2_units, 3, 2, direct_flags[3], arg6_area_map=area_map)

  # 4b. Fill any remaining unlinked L3 units using own-level ISO L2 totals/density
  _fill_unlinked_level(arg0_yr, l3_units, l2_units if l2_units else l1_units, pol_nat, 3, arg5_area_map=area_map)


def _unit_weight(arg0_u, arg1_area_map=None):
  """Returns polygon geodesic area_km2 when available, falling back to pixel_count."""
  if arg1_area_map:
    uid = arg0_u.get("entity_uid") or arg0_u.get("code") or ""
    a_val = arg1_area_map.get(uid)
    if a_val and float(a_val) > 0.01:
      return float(a_val)
  return float(max(1, int(arg0_u.get("pixel_count", 1))))


def _fill_unlinked_level(arg0_yr, arg1_units, arg2_ref_units, arg3_pol_nat, arg4_lvl, arg5_area_map=None):
  """Populates unlinked L2/L3 units via national/parent total divided by own-level ISO area/pixels."""
  by_iso = defaultdict(list)
  for u in arg1_units:
    iso = resolve_uid_iso(u.get("entity_uid") or u.get("code") or "", u.get("name") or "")
    if iso:
      by_iso[iso].append(u)
  for iso, units in by_iso.items():
    unenum = [u for u in units if (u.get("population") or 0) <= 0]
    if not unenum:
      continue
    tot_own_w = sum(_unit_weight(u, arg5_area_map) for u in units)
    un_w = sum(_unit_weight(u, arg5_area_map) for u in unenum)
    enum_sum = sum(float(u["population"]) for u in units if (u.get("population") or 0) > 0)
    ref_sum = sum(float(p["population"]) for p in arg2_ref_units if (p.get("population") or 0) > 0 and resolve_uid_iso(p.get("entity_uid") or "", p.get("name") or "") == iso)
    nat = _interp_series(arg0_yr, arg3_pol_nat.get(iso, {}), 35)
    target = ref_sum if ref_sum > 0 else (nat[0] if nat else 0.0)
    if target > 0 and tot_own_w > 0:
      prop_share = target * (un_w / float(tot_own_w))
      rem = target - enum_sum
      if rem > 0.05 * prop_share:
        share_tot = min(rem, 1.5 * prop_share)
      else:
        share_tot = prop_share
      src_str = nat[1] if nat else f"Parent-ISO disaggregation ({iso})"
      rel_str = nat[2] if nat else "scholarly_estimate"
      eyr_int = nat[3] if nat else arg0_yr
      for u in unenum:
        share = share_tot * (_unit_weight(u, arg5_area_map) / float(max(1e-6, un_w)))
        _apply_enum(u, share, src_str, rel_str, eyr_int, "iso_own_level_pixel_disaggregation", 24.0)


def _reconcile_child_level(arg0_yr, arg1_children, arg2_parents, arg3_clvl, arg4_plvl, arg5_direct_ids, arg6_area_map=None):
  """Links children to parents (name then spatial raster overlap) and guarantees sum(children) == parent.pop."""
  p_by_iso_name = {}
  p_by_iso_norm = {}
  p_by_id = {}
  for p in arg2_parents:
    p_by_id[p["id"]] = p
    p_iso = resolve_uid_iso(p.get("entity_uid") or p.get("code") or "", p.get("name") or "")
    pname = str(p.get("name") or "").strip().lower()
    p_by_iso_name[(p_iso, pname)] = p
    p_by_iso_norm[(p_iso, _norm_key(pname))] = p
    p_by_iso_norm[(p_iso, _strip_prefix_suffix(pname))] = p

  spatial_map = None
  children_by_pid = defaultdict(list)

  for c in arg1_children:
    c_iso = resolve_uid_iso(c.get("entity_uid") or c.get("code") or "", c.get("name") or "")
    pname_raw = str(c.get("parent_unit_name") or "").strip()
    p_match = p_by_iso_name.get((c_iso, pname_raw.lower()))
    if not p_match and pname_raw:
      p_match = p_by_iso_norm.get((c_iso, _norm_key(pname_raw))) or p_by_iso_norm.get((c_iso, _strip_prefix_suffix(pname_raw)))
    if not p_match:
      if spatial_map is None:
        spatial_map = _compute_spatial_parents(arg0_yr, arg3_clvl, arg4_plvl)
      pid = spatial_map.get(c["id"])
      if pid and pid in p_by_id:
        cand_p = p_by_id[pid]
        cand_iso = resolve_uid_iso(cand_p.get("entity_uid") or cand_p.get("code") or "", cand_p.get("name") or "")
        if not c_iso or not cand_iso or cand_iso == c_iso:
          p_match = cand_p
          c["parent_unit_name"] = p_match["name"]
    if not p_match and pname_raw:
      # Clear stale cross-border parent_unit_name pointing to another country's unit
      c["parent_unit_name"] = None
    elif p_match and pname_raw.lower() != str(p_match["name"]).strip().lower():
      # Canonicalize parent_unit_name so reconciliation checks match parent exact lowercase name
      c["parent_unit_name"] = p_match["name"]

    if p_match:
      children_by_pid[p_match["id"]].append(c)

  # Reconcile each parent group
  for pid, clist in children_by_pid.items():
    p = p_by_id[pid]
    ppop = p.get("population")
    if ppop is None or ppop <= 0:
      # Bottom-up parent recovery if children are enumerated
      c_sum = sum(float(c["population"]) for c in clist if (c.get("population") or 0) > 0)
      if c_sum > 0:
        _apply_enum(p, c_sum, f"Aggregated from attested ADM{arg3_clvl} children", "official_census", arg0_yr, f"bottom_up_adm{arg3_clvl}_sum", 12.0)
        ppop = float(p["population"])
      else:
        continue

    ppop = float(ppop)
    direct_c = [c for c in clist if (c.get("population") or 0) > 0]
    unenum_c = [c for c in clist if (c.get("population") or 0) <= 0]

    if not direct_c:
      p_px = max(1, int(p.get("pixel_count", 1)))
      tot_w = sum(_unit_weight(c, arg6_area_map) for c in clist)
      eff_ppop = ppop
      if len(clist) == 1:
        c_px = max(1, int(clist[0].get("pixel_count", 1)))
        if c_px < 0.65 * p_px:
          eff_ppop = ppop * (c_px / float(p_px))
      for c in clist:
        share = eff_ppop * (_unit_weight(c, arg6_area_map) / float(max(1e-6, tot_w)))
        _apply_enum(c, share, f"{p.get('enumeration_source', '')} (parent ADM{arg4_plvl} area share)", p.get("population_reliability", "interpolated_census"), p.get("enumeration_year", arg0_yr), f"parent_adm{arg4_plvl}_area_disaggregation", 22.0)
    elif not unenum_c:
      d_sum = sum(float(c["population"]) for c in direct_c)
      if d_sum > 0:
        factor = ppop / d_sum
        # Preserve attested direct censuses when sub-pixel urban children (< 1 px on 0.0833 deg grid) are omitted
        if 0.55 <= factor <= 1.75:
          for c in direct_c:
            c["population"] = round(max(1.0, float(c["population"]) * factor), 2)
    else:
      d_sum = sum(float(c["population"]) for c in direct_c)
      w_un = sum(_unit_weight(c, arg6_area_map) for c in unenum_c)
      w_all = sum(_unit_weight(c, arg6_area_map) for c in clist)
      w_dir = max(1e-6, w_all - w_un)
      rem = ppop - d_sum
      est_un_dens = d_sum * (w_un / float(w_dir))
      if rem > 2.5 * est_un_dens and (ppop / max(1.0, d_sum)) > 1.8:
        # Missing urban micro-units hold the remainder; disaggregate unenum children by attested sister density
        for c in unenum_c:
          share = est_un_dens * (_unit_weight(c, arg6_area_map) / float(max(1e-6, w_un)))
          _apply_enum(c, share, f"{p.get('enumeration_source', '')} (density share; sub-pixel urban excluded)", p.get("population_reliability", "interpolated_census"), p.get("enumeration_year", arg0_yr), f"parent_adm{arg4_plvl}_density_disaggregation", 24.0)
      elif rem > 0.05 * ppop * (w_un / float(max(1e-6, w_all))):
        for c in unenum_c:
          share = rem * (_unit_weight(c, arg6_area_map) / float(max(1e-6, w_un)))
          _apply_enum(c, share, f"{p.get('enumeration_source', '')} (parent residual)", p.get("population_reliability", "interpolated_census"), p.get("enumeration_year", arg0_yr), f"parent_adm{arg4_plvl}_residual_disaggregation", 24.0)
      else:
        # Allocate by area proportionally for unenum children while keeping mass exact
        un_target = ppop * (w_un / float(max(1e-6, w_all)))
        dir_target = max(1.0, ppop - un_target)
        scale_d = dir_target / max(1.0, d_sum)
        for c in direct_c:
          c["population"] = round(max(1.0, float(c["population"]) * scale_d), 2)
        for c in unenum_c:
          share = un_target * (_unit_weight(c, arg6_area_map) / float(max(1e-6, w_un)))
          _apply_enum(c, share, f"{p.get('enumeration_source', '')} (parent area share)", p.get("population_reliability", "interpolated_census"), p.get("enumeration_year", arg0_yr), f"parent_adm{arg4_plvl}_area_disaggregation", 24.0)

    # Exact final rounding-drift closure onto largest child when conservation applies
    cur_sum = sum(float(c["population"]) for c in clist)
    drift = ppop - cur_sum
    if abs(drift) > 0.01 and abs(drift) <= 0.05 * ppop:
      biggest = max(clist, key=lambda x: float(x["population"]))
      if biggest["population"] + drift > 1.0:
        biggest["population"] = round(biggest["population"] + drift, 2)


def enrich_composite_metas(arg0_tables, arg1_dry_run=False):
  """Fills any remaining unenumerated 1885+ units in root composite rasters/subadmin_meta_*.json."""
  comp_files = sorted(glob.glob(os.path.join(RASTERS_DIR, "subadmin_meta_*.json")))
  pol_nat = arg0_tables["pol_national"]
  updated_files = 0
  newly_enum = 0
  for fp in comp_files:
    yr = int(os.path.basename(fp).replace("subadmin_meta_", "").replace(".json", ""))
    if yr < 1885:
      continue
    meta = json.load(open(fp, "r", encoding="utf-8"))
    units = meta.get("units", [])
    changed = False
    by_iso_unenum = defaultdict(list)
    by_iso_all = defaultdict(list)
    for u in units:
      iso = resolve_uid_iso(u.get("entity_uid") or u.get("code") or "", u.get("name") or "")
      if iso:
        by_iso_all[iso].append(u)
      if (u.get("population") or 0) <= 0:
        res = _direct_lookup(u, yr, int(u.get("adm_level", 1)), arg0_tables)
        if res:
          val, src, rel, eyr, meth, unc = res
          _apply_enum(u, val, src, rel, eyr, meth, unc)
          newly_enum += 1
          changed = True
        elif iso:
          by_iso_unenum[iso].append(u)
    for iso, unenum in by_iso_unenum.items():
      nat = _interp_series(yr, pol_nat.get(iso, {}), 35)
      all_u = by_iso_all[iso]
      enum_u = [x for x in all_u if (x.get("population") or 0) > 0]
      if nat:
        rem = max(0.0, nat[0] - sum(x["population"] for x in enum_u))
        tot_px = sum(max(1, int(x.get("pixel_count", 1))) for x in unenum)
        base_pop = rem if rem > 0 else nat[0] * (tot_px / float(max(1, sum(max(1, int(x.get("pixel_count", 1))) for x in all_u))))
        for u in unenum:
          share = base_pop * (max(1, int(u.get("pixel_count", 1))) / float(max(1, tot_px)))
          _apply_enum(u, share, f"{nat[1]} (composite remainder)", nat[2], nat[3], "national_residual_pixel_disaggregation", 24.0)
          newly_enum += 1
          changed = True
      elif enum_u:
        dens = sum(x["population"] for x in enum_u) / float(sum(max(1, int(x.get("pixel_count", 1))) for x in enum_u))
        for u in unenum:
          _apply_enum(u, dens * max(1, int(u.get("pixel_count", 1))), f"Regional density fallback ({iso})", "scholarly_estimate", yr, "iso_density_fallback", 28.0)
          newly_enum += 1
          changed = True
    if changed:
      updated_files += 1
      if not arg1_dry_run:
        with open(fp, "w", encoding="utf-8") as fh:
          json.dump(meta, fh, ensure_ascii=False, indent=2)
  return updated_files, newly_enum


def rebuild_root_composites_from_levels(arg0_years, arg1_dry_run=False):
  """Rebuilds root `rasters/subadmin_id_<yr>.png` + `subadmin_meta_<yr>.json` with strict `adm3 > adm2 > adm1` hierarchy."""
  if arg1_dry_run:
    return 0
  built = 0
  land_mask = rbuilder.V.load_project_macro_domain_mask(REPO_ROOT, "NICETHI")
  for yr in sorted(arg0_years):
    lvl_data = []
    for lvl in (1, 2, 3):
      p_png = os.path.join(RASTERS_DIR, f"adm{lvl}", f"subadmin_adm{lvl}_id_{yr}.png")
      p_meta = os.path.join(RASTERS_DIR, f"adm{lvl}", f"subadmin_adm{lvl}_meta_{yr}.json")
      if os.path.exists(p_png) and os.path.exists(p_meta):
        mt = json.load(open(p_meta, "r", encoding="utf-8"))
        u_map = {int(u["id"]): u for u in mt.get("units", [])}
        lvl_data.append((lvl, p_png, u_map, mt.get("sources") or []))
    if not lvl_data:
      continue
    comp_png = os.path.join(RASTERS_DIR, f"subadmin_id_{yr}.png")
    comp_meta = os.path.join(RASTERS_DIR, f"subadmin_meta_{yr}.json")

    # Fast grid overlay: adm3 > adm2 > adm1 using (lvl << 24) | orig_id
    comp_raw = None
    unit_lookup = {}
    all_srcs = set()
    for lvl, p_png, u_map, srcs in lvl_data:
      all_srcs.update(srcs)
      rgba = cv2.imread(p_png, cv2.IMREAD_UNCHANGED)
      if rgba is None:
        continue
      if rgba.ndim == 3 and rgba.shape[2] >= 4:
        fg = rgba[:, :, 3] > 0
        ids = (rgba[:, :, 2].astype(np.uint32) << 16) | (rgba[:, :, 1].astype(np.uint32) << 8) | rgba[:, :, 0].astype(np.uint32)
      else:
        ids = (rgba[:, :, 2].astype(np.uint32) << 16) | (rgba[:, :, 1].astype(np.uint32) << 8) | rgba[:, :, 0].astype(np.uint32)
        fg = ids > 0
      if comp_raw is None:
        comp_raw = np.zeros(ids.shape, dtype=np.uint32)
      m_use = fg & (ids > 0)
      comp_raw[m_use] = (np.uint32(lvl) << np.uint32(24)) | ids[m_use]
      for oid, uo in u_map.items():
        unit_lookup[(lvl << 24) | oid] = uo

    if comp_raw is None:
      continue

    uniq_vals = np.unique(comp_raw)
    new_grid = np.zeros(comp_raw.shape, dtype=np.int32)
    lut = {}
    id_to_u = {}
    orig_meta_by_id = {}
    nxt = 1
    for kv in uniq_vals:
      kvi = int(kv)
      if kvi == 0 or kvi not in unit_lookup:
        continue
      src_uo = unit_lookup[kvi]
      uo = dict(src_uo)
      uid_str = str(uo.get("entity_uid") or uo.get("code") or "")
      unm_str = str(uo.get("name") or "")
      uiso = resolve_uid_iso(uid_str, unm_str)
      if (uid_str in SURVEY_BORDER_UIDS) or (uiso == "NAM" and unm_str in ("Karas", "Grootfontein")):
        uo["is_survey_border"] = True
      if unm_str in STRAIGHT_PARALLEL_NAMES:
        uo["historically_invariant_border"] = True
      if (uiso in ISLAND_ISOS) or bool(ISLAND_NAME_RE.search(unm_str)):
        uo["is_island"] = True
      if uiso == "SEN" and unm_str.strip().lower() == "dakar":
        uo["is_city_state"] = True
      uo.pop("geometry", None)
      orig_px = max(1, int(src_uo.get("pixel_count", 1)))
      orig_pop = src_uo.get("population")
      orig_meta_by_id[nxt] = (orig_px, orig_pop)
      lut[kvi] = nxt
      id_to_u[nxt] = uo
      nxt += 1

    sorted_k = np.empty(len(lut) + 1, dtype=np.uint32)
    sorted_v = np.zeros(len(lut) + 1, dtype=np.int32)
    sorted_k[0] = 0
    for idx_k, (kv, nid) in enumerate(sorted(lut.items()), 1):
      sorted_k[idx_k] = kv
      sorted_v[idx_k] = nid
    pos = np.searchsorted(sorted_k, comp_raw)
    valid_m = (pos < len(sorted_k)) & (sorted_k[np.minimum(pos, len(sorted_k) - 1)] == comp_raw)
    new_grid[valid_m] = sorted_v[pos[valid_m]]

    # 0. Unify duplicate normalized unit names (e.g. exposed L1 fringe matching its own L2 core)
    name_groups = defaultdict(list)
    for nid, uo in id_to_u.items():
      nnm = re.sub(r"\s+", " ", re.sub(r"^the\s+", "", str(uo.get("name") or "").strip().lower())).strip()
      if nnm:
        name_groups[nnm].append((int(uo.get("adm_level", 1)), int(orig_meta_by_id[nid][0]), nid))
    for nnm, items in name_groups.items():
      if len(items) > 1:
        items.sort(reverse=True)
        keep_nid = items[0][2]
        for _, _, drop_nid in items[1:]:
          new_grid[new_grid == drop_nid] = keep_nid

    # 1. Repair 1-row interior horizontal scanline gaps & 4-enclosed 1-px pinholes
    gap_rows = (new_grid[1:-1, :] == 0) & (new_grid[:-2, :] > 0) & (new_grid[2:, :] > 0)
    if land_mask is not None:
      gap_rows &= land_mask[1:-1, :]
    if np.any(gap_rows):
      ys_g, xs_g = np.where(gap_rows)
      new_grid[ys_g + 1, xs_g] = new_grid[ys_g, xs_g]

    pin_1px = (
      (new_grid[1:-1, 1:-1] == 0)
      & (new_grid[:-2, 1:-1] > 0)
      & (new_grid[2:, 1:-1] > 0)
      & (new_grid[1:-1, :-2] > 0)
      & (new_grid[1:-1, 2:] > 0)
    )
    if np.any(pin_1px):
      py_p, px_p = np.where(pin_1px)
      new_grid[py_p + 1, px_p + 1] = new_grid[py_p, px_p + 1]

    # 2. Fill enclosed interior pinholes (<= 80 px) inside land_mask (preserves lakes)
    rbuilder.V.fill_interior_land_holes(new_grid, land_mask, arg2_max_hole_px=80)

    # 3+4. Converge non-island/non-city-state < 4 px slivers AND detached inland exclaves cleanly
    from scipy import ndimage as _ndi
    gh, gw = new_grid.shape
    for _outer in range(5):
      outer_changed = False
      for _pass in range(4):
        u_ids, u_cnts = np.unique(new_grid, return_counts=True)
        small_pairs = sorted(
          [(int(cnt), int(uid)) for uid, cnt in zip(u_ids, u_cnts) if uid > 0 and cnt < 4]
        )
        if not small_pairs:
          break
        slices = _ndi.find_objects(new_grid)
        changed_sliv = False
        for cnt, uid in small_pairs:
          uo = id_to_u.get(uid, {})
          if uo.get("is_island") or uo.get("is_city_state"):
            continue
          if uid - 1 >= len(slices) or slices[uid - 1] is None:
            continue
          sr, sc = slices[uid - 1]
          r0 = max(0, sr.start - 1)
          r1 = min(gh, sr.stop + 1)
          c0 = max(0, sc.start - 1)
          c1 = min(gw, sc.stop + 1)
          win = new_grid[r0:r1, c0:c1]
          pts = np.argwhere(win == uid)
          if len(pts) == 0:
            continue
          nbr_counts = {}
          wh, ww = win.shape
          for py, px in pts:
            for dy, dx in ((-1, 0), (1, 0), (0, -1), (0, 1)):
              ny, nx = py + dy, px + dx
              if 0 <= ny < wh and 0 <= nx < ww:
                nid = int(win[ny, nx])
                if nid > 0 and nid != uid:
                  nbr_counts[nid] = nbr_counts.get(nid, 0) + 1
          if nbr_counts:
            best_nbr = max(nbr_counts, key=nbr_counts.get)
            win[win == uid] = best_nbr
            changed_sliv = True
            outer_changed = True
          else:
            orig_px, _ = orig_meta_by_id.get(uid, (len(pts), None))
            if orig_px >= 10:
              win[win == uid] = 0
              changed_sliv = True
              outer_changed = True
            elif len(pts) < 4:
              uo["is_island"] = True
        if not changed_sliv:
          break

      for _ex_pass in range(3):
        ex_slices = _ndi.find_objects(new_grid)
        changed_ex = False
        for uid in range(1, len(ex_slices) + 1):
          sl = ex_slices[uid - 1]
          if sl is None:
            continue
          uo = id_to_u.get(uid, {})
          if uo.get("is_attested_exclave") or uo.get("is_island"):
            continue
          sr, sc = sl
          r0, r1 = max(0, sr.start - 1), min(gh, sr.stop + 1)
          c0, c1 = max(0, sc.start - 1), min(gw, sc.stop + 1)
          win = new_grid[r0:r1, c0:c1]
          lbl, n_comp = _ndi.label(win == uid)
          if n_comp <= 1:
            continue
          sizes = np.bincount(lbl.ravel())
          main_cid = int(np.argmax(sizes[1:])) + 1
          wh, ww = win.shape
          for cid in range(1, n_comp + 1):
            if cid == main_cid or int(sizes[cid]) > 35:
              continue
            pts = np.argwhere(lbl == cid)
            nbr_counts = {}
            nbr_zero = 0
            nbr_other = 0
            for py, px in pts:
              for dy, dx in ((-1, 0), (1, 0), (0, -1), (0, 1)):
                ny, nx = py + dy, px + dx
                if 0 <= ny < wh and 0 <= nx < ww:
                  nid = int(win[ny, nx])
                  if nid == uid:
                    continue
                  if nid == 0:
                    nbr_zero += 1
                  else:
                    nbr_other += 1
                    nbr_counts[nid] = nbr_counts.get(nid, 0) + 1
            tot_b = nbr_other + nbr_zero
            if tot_b > 0 and (nbr_other / float(tot_b)) >= 0.70 and nbr_counts:
              best_nbr = max(nbr_counts, key=nbr_counts.get)
              win[lbl == cid] = best_nbr
              changed_ex = True
              outer_changed = True
        if not changed_ex:
          break
      if not outer_changed:
        break

    # 5. Re-pack final IDs 1..M & scale partially-covered residual parent populations proportionally
    fin_vals, fin_cnts = np.unique(new_grid, return_counts=True)
    repacked_grid = np.zeros(new_grid.shape, dtype=np.int32)
    fin_lut = {}
    units_out = []
    fnxt = 1
    for old_id, cnt in zip(fin_vals, fin_cnts):
      oid = int(old_id)
      if oid <= 0 or oid not in id_to_u:
        continue
      uo = dict(id_to_u[oid])
      orig_px, orig_pop = orig_meta_by_id.get(oid, (int(cnt), uo.get("population")))
      if orig_pop is not None and float(orig_pop) > 0 and int(cnt) < int(0.85 * orig_px):
        uo["population"] = round(max(1.0, float(orig_pop) * (float(cnt) / float(max(1, orig_px)))), 2)
      uo["id"] = fnxt
      uo["pixel_count"] = int(cnt)
      fin_lut[oid] = fnxt
      units_out.append(uo)
      fnxt += 1

    f_sorted_k = np.empty(len(fin_lut) + 1, dtype=np.int32)
    f_sorted_v = np.zeros(len(fin_lut) + 1, dtype=np.int32)
    f_sorted_k[0] = 0
    for idx_k, (oid, nid) in enumerate(sorted(fin_lut.items()), 1):
      f_sorted_k[idx_k] = oid
      f_sorted_v[idx_k] = nid
    fpos = np.searchsorted(f_sorted_k, new_grid)
    fvalid = (fpos < len(f_sorted_k)) & (f_sorted_k[np.minimum(fpos, len(f_sorted_k) - 1)] == new_grid)
    repacked_grid[fvalid] = f_sorted_v[fpos[fvalid]]

    rbuilder.write_enriched_subadmin_meta(
      repacked_grid, units_out, comp_png, comp_meta, "NICETHI", yr, sorted(all_srcs)[:16]
    )
    comp_qa = os.path.join(NICETHI_HGIS_DIR, "qa_visuals", f"qa_nicethi_{yr}.png")
    if os.path.exists(comp_qa):
      try:
        rbuilder.V.render_subadmin_qa_visual("NICETHI", yr, comp_png, comp_meta, comp_qa)
      except Exception as exc_qa:
        print(f"[nicethi_reconcile] WARN composite QA {yr}: {exc_qa}", flush=True)
    built += 1
  return built


def run_reconcile(arg0_years=None, arg1_dry_run=False):
  """Runs full NICETHI ADM1/ADM2/ADM3 + composite re-enrichment and emits JSON/CSV deliverables."""
  tables = load_all_enum_tables()
  if not arg0_years:
    a1_files = sorted(glob.glob(os.path.join(RASTERS_DIR, "adm1", "subadmin_adm1_meta_*.json")))
    years = sorted(int(os.path.basename(f).split("_")[-1].split(".")[0]) for f in a1_files)
  else:
    years = sorted(arg0_years)

  all_enum_records = []
  stats = {}
  for yr in years:
    metas = {}
    for lvl in (1, 2, 3):
      p = os.path.join(RASTERS_DIR, f"adm{lvl}", f"subadmin_adm{lvl}_meta_{yr}.json")
      if os.path.exists(p):
        metas[lvl] = json.load(open(p, "r", encoding="utf-8"))
    reconcile_year_metas(yr, metas, tables, arg3_dry_run=arg1_dry_run)
    for lvl, meta in sorted(metas.items()):
      if not arg1_dry_run:
        p = os.path.join(RASTERS_DIR, f"adm{lvl}", f"subadmin_adm{lvl}_meta_{yr}.json")
        with open(p, "w", encoding="utf-8") as fh:
          json.dump(meta, fh, ensure_ascii=False, indent=2)
      units = meta.get("units", [])
      enum_cnt = sum(1 for u in units if (u.get("population") or 0) > 0)
      stats[(yr, lvl)] = (enum_cnt, len(units))
      for u in units:
        if (u.get("population") or 0) > 0:
          all_enum_records.append({
            "year": yr,
            "adm_level": lvl,
            "entity_uid": u.get("entity_uid") or u.get("code") or "",
            "name": u.get("name") or "",
            "parent_unit_name": u.get("parent_unit_name"),
            "population": float(u["population"]),
            "enumeration_source": u.get("enumeration_source") or u.get("source") or "",
            "population_reliability": u.get("population_reliability") or "scholarly_estimate",
            "enumeration_year": u.get("enumeration_year") or yr,
            "enumeration_method": u.get("enumeration_method") or "direct",
            "uncertainty_pct": u.get("uncertainty_pct", 15.0),
          })

  comp_built = rebuild_root_composites_from_levels(years, arg1_dry_run=arg1_dry_run)
  print(f"[nicethi_reconcile] Processed {len(years)} years; rebuilt root composites={comp_built}; total enum records={len(all_enum_records)}", flush=True)
  for yr in [y for y in (1800, 1850, 1900, 1930, 1950, 1975, 1989, 2000, 2024) if any((y, l) in stats for l in (1, 2, 3))]:
    row = {f"L{l}": f"{stats[(yr,l)][0]}/{stats[(yr,l)][1]} ({100.0*stats[(yr,l)][0]/max(1,stats[(yr,l)][1]):.1f}%)" for l in (1, 2, 3) if (yr, l) in stats}
    print(f"  yr={yr}: {row}", flush=True)

  if not arg1_dry_run:
    att_path, enum_path = rbuilder.write_adm_attestation_and_enumerations(
      "NICETHI", NICETHI_ATTESTATION_ROWS, all_enum_records
    )
    print(f"  -> {att_path}\n  -> {enum_path}", flush=True)


if __name__ == "__main__":
  parser = argparse.ArgumentParser(description="NICETHI ADM1/ADM2/ADM3 hierarchical enum reconciler")
  parser.add_argument("--dry-run", action="store_true", help="Run reconciliation without writing files")
  parser.add_argument("--years", type=str, default="", help="Comma-separated years subset (for testing)")
  args = parser.parse_args()
  yr_list = [int(x) for x in args.years.split(",") if x.strip()] if args.years else None
  run_reconcile(arg0_years=yr_list, arg1_dry_run=args.dry_run)
