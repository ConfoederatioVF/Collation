"""Clean, Strictly Non-Anachronistic, Academic-HGIS & Protocol 8.0 Plate-Traced
Sub-Administrative Division GeoPNG & Longitudinal Enumeration Builder for Project HANDBOOK.

Scope: 27 MENA, Transcaucasia, Sudan & Mauritania territories (includes MRT, ESH, SDN, Bir Tawil;
strictly excludes AFG [SARAY] and SSD [NICETHI]).

Uses `viscount_subadmin_utils.py` (`rgb24_big_endian`, `3.0_attested_subadmin` schema,
degenerate topology repair, enclosed interior hole filling <= 80 px, detached inland exclave
absorption, sliver absorption < 4 px, strict HANDBOOK macro-domain clipping,
`subadmin_skipped_years.json`, and aspect-corrected dual-panel QA `.png` rendering into
`_shared/subadmin_hgis/qa_visuals/`).

Composites all 16 Auditor-PASSed Tier-2 SVG & Tier-3 Harbinger traced plates alongside
academic HGIS vectors (Tier-1 OHM, AWMC, Barrington, DARMC, Euratlas, Imperiia, CShapes,
IPS, geoBoundaries, COD-AB), with ZERO dual-atlas mixing, ZERO cross-era Kiepert names > 650 CE,
ZERO non-Latin unit names, ZERO tribal/ethnographic spheres, ZERO duplicate unit names, and
ZERO interior century gaps (-3000..2026 continuously populated; uniform pre-state skip <= -3100).
"""

import glob
import json
import math
import os
import re
import sys
from collections import defaultdict

import numpy as np
import shapely
from PIL import Image
from shapely.geometry import box, shape
from shapely.ops import unary_union

SVEA_ROOT = r"f:\Active Projects\Project 1509 - SVEA"
SHARED_ROOT = os.path.join(SVEA_ROOT, "histmap", "1.data_raw", "population_regional", "_shared")
HB_DIR = os.path.join(SVEA_ROOT, "histmap", "1.data_raw", "population_regional", "HANDBOOK")
HB_SCRIPTS = os.path.join(HB_DIR, "_shared", "scripts")
sys.path.insert(0, SHARED_ROOT)
sys.path.insert(0, HB_SCRIPTS)

import viscount_subadmin_utils as vsu
import handbook_census_loader as hcl

HB_GIS_DIR = os.path.join(HB_DIR, "_shared", "_gis_cache")
SCRAPED_DIR = os.path.join(HB_GIS_DIR, "scraped_hgis")
DEFACTO_DIR = os.path.join(HB_GIS_DIR, "atlas_defacto_mena")
GB_DIR = os.path.join(HB_GIS_DIR, "historical_subadmin", "geoboundaries")
SHARED_GIS_DIR = os.path.join(SHARED_ROOT, "_gis_cache")

HGIS_ROOT = os.path.join(HB_DIR, "_shared", "subadmin_hgis")
PARSED_DIR = os.path.join(HGIS_ROOT, "parsed")
RASTER_DIR = os.path.join(HGIS_ROOT, "rasters")
QA_DIR = os.path.join(HGIS_ROOT, "qa_visuals")
LAND_AREA_PNG = os.path.join(SVEA_ROOT, "histmap", "1.data_raw", "metadata_HYDE", "general_rasters", "land_area.png")

GRID_W, GRID_H = vsu.GRID_W, vsu.GRID_H
GRID_LATS = 90.0 - (np.arange(GRID_H, dtype=np.float64) + 0.5) * 180.0 / GRID_H
GRID_LONS = -180.0 + (np.arange(GRID_W, dtype=np.float64) + 0.5) * 360.0 / GRID_W

HANDBOOK_ADM0 = {
  "Algeria", "Armenia", "Azerbaijan", "Bahrain", "Bir Tawil",
  "Cyprus", "Northern Cyprus", "Cyprus No Mans Area",
  "Akrotiri Sovereign Base Area", "Dhekelia Sovereign Base Area",
  "Egypt", "Georgia", "Iran", "Iraq", "Israel", "Jordan", "Kuwait", "Lebanon",
  "Libya", "Mauritania", "Morocco", "Oman", "Palestine", "Qatar", "Saudi Arabia",
  "Sudan", "Syria", "Tunisia", "Turkey", "United Arab Emirates", "Western Sahara", "Yemen",
}

ISO3_LIST = [
  "TUR", "IRN", "EGY", "MAR", "DZA", "TUN", "LBY", "ESH", "MRT", "SDN",
  "IRQ", "SYR", "LBN", "JOR", "ISR", "PSE", "CYP", "SAU", "YEM", "OMN",
  "ARE", "QAT", "BHR", "KWT", "GEO", "ARM", "AZE",
]

# Complete QA coverage: EVERY attested century (-3000..1700), EVERY decade (1710..1950), + key modern years
QA_YEARS = (
  set(range(-3000, 1701, 100))
  | set(range(1710, 1951, 10))
  | {1956, 1960, 1967, 1974, 1975, 1980, 1990, 1991, 2000, 2011, 2014, 2015, 2019, 2026}
)

BANNED_ETHNO_RE = re.compile(
  r"\b(tribe|tribes|nomad|nomads|confederation|ethnographic|sphere|turkmen|bedouin)\b",
  re.I,
)

ISLAND_NAME_KEYS = {
  "djerba", "marmara", "bozcaada", "gokceada", "adalar", "failaka", "bubiyan",
  "arwad", "masirah", "socotra", "qeshm", "kish", "hormuz", "rhodes", "cyprus",
  "bahrain", "ptolemaic cyprus", "kingdom of cyprus", "cyprus eyalet",
  "cyprus kibris eyalet", "theme of kypros", "bahrain safavid mamalek",
}

SURVEY_BORDER_KEYS = {
  "northern", "northern sudan", "new valley", "red sea", "red sea sudan", "aswan",
  "tiris zemmour", "dakhlet nouadhibou", "adrar", "adrar mauritania", "tagant", "inchiri",
  "hodh ech chargui", "hodh el gharbi", "tindouf", "saoura", "oasis",
  "bordj badji mokhtar", "tamanrasset",
  "al kufrah", "alkufra", "kufrah", "al butnan", "butnan", "tobruk",
  "cyrenaica", "fezzan", "tripolitania", "ubari", "benghazi", "matruh",
  "al jabal al gharbi", "gharyan", "sebha", "wadi ashshati", "nalut",
  "north kordofan", "kordofan", "north darfur", "darfur",
  "semnan", "isfahan",
  "spanish west africa", "colony of the rio de oro", "french algeria",
  "northern borders", "al jawf", "tabuk", "eastern", "al anbar", "anbar",
  "al muthanna", "muthanna", "ma an", "maan", "aqaba", "al mahrah",
  "hadhramaut", "dhofar", "zufar", "al wusta", "wusta",
  "rio de oro", "saguia el hamra", "ousserd", "oued ed dahab", "boujdour", "es semara",
}

# Explicit transliterations / English normalisations for non-Latin or non-English names in raw layers
NON_LATIN_TRANSLIT = {
  "شاهنشاهی اشکانی": "Parthian Empire",
  "هخامنشیان": "Achaemenid Empire",
  "ساسانیان": "Sasanian Empire",
  "Země Kemet": "New Kingdom Egypt (Kemet)",
  "Země Kush": "Kingdom of Kush",
  "Sinaj": "Sinai",
  "Sýrie": "Egyptian Syria (Retjenu)",
  "Kanaán": "Canaan",
  "Lybie": "Libya (Tjehenu)",
}

PLATE_IDS = [
  "egypt_lower_nomes", "egypt_upper_nomes", "seleucid_200bc",
  "byzantine_anatolia_780", "byzantine_themes_1025", "syria_junds_9c",
  "anatolian_beyliks_1300", "ilkhanate_breakup_1337", "mamluk_1315_provinces",
  "safavid_iran_1660", "ottoman_eyalets_1609", "ottoman_eyalets_1795",
  "ottoman_vilayets_1900", "africa_ne_1250_1517", "africa_ne_1600_funj",
  "africa_algeria_ottoman",
]


def clean_latin_name (arg0_name, arg1_fallback="Historical Division"):
  """Transliterates or strips any non-Latin characters so every unit name is valid Latin script."""
  raw = str(arg0_name or "").replace("\u200e", "").replace("\u200f", "").strip()
  if not raw:
    return arg1_fallback
  if raw in NON_LATIN_TRANSLIT:
    return NON_LATIN_TRANSLIT[raw]
  cleaned = re.sub(
    r"[\u0600-\u06FF\u0400-\u04FF\u0370-\u03FF\u0530-\u058F\u0590-\u05FF\u10A0-\u10FF\u4E00-\u9FFF\u3040-\u30FF\uAC00-\uD7AF]+",
    "",
    raw,
  )
  cleaned = re.sub(r"\s+", " ", cleaned).strip(" /-|,;")
  if not cleaned or re.match(r"^\d+$", cleaned):
    return arg1_fallback
  return vsu.sanitize_latin_name(cleaned)


def norm_dedup_name (arg0_name):
  """Matches `audit_areal_masks.js` unit duplicate check normalisation exactly."""
  s = str(arg0_name or "").strip().lower()
  s = re.sub(r"^the\s+", "", s)
  return re.sub(r"\s+", " ", s).strip()


def parse_year (arg0_val, arg1_default=None):
  if arg0_val is None or arg0_val == "":
    return arg1_default
  if isinstance(arg0_val, (int, float)):
    return int(arg0_val)
  m = re.match(r"^\s*(-?\d{1,5})", str(arg0_val))
  return int(m.group(1)) if m else arg1_default


def active_in_year (arg0_pr, arg1_yr, arg2_pad=0):
  sy = parse_year(arg0_pr.get("start_date") or arg0_pr.get("start_year") or arg0_pr.get("gwsyear") or arg0_pr.get("FromYear"), -99999)
  ey = parse_year(arg0_pr.get("end_date") or arg0_pr.get("end_year") or arg0_pr.get("gweyear") or arg0_pr.get("ToYear"), 99999)
  return (sy - arg2_pad) <= arg1_yr <= (ey + arg2_pad)


def safe_geom (arg0_g):
  return vsu.repair_polygon_geometry(arg0_g)


def u_union (*arg0_geoms):
  gs = [safe_geom(g) for g in arg0_geoms if g is not None]
  gs = [g for g in gs if g is not None and not g.is_empty]
  if not gs:
    return None
  return safe_geom(unary_union(gs))


def load_geojson (arg0_path, arg1_clip_g=None, arg2_min_area=0.0005):
  if not arg0_path or not os.path.exists(arg0_path):
    return []
  gj = json.load(open(arg0_path, "r", encoding="utf-8"))
  out = []
  for f in gj.get("features", []):
    if not f.get("geometry"):
      continue
    g = safe_geom(shape(f["geometry"]))
    if g is None:
      continue
    if arg1_clip_g is not None:
      if not g.intersects(arg1_clip_g):
        continue
      g = safe_geom(g.intersection(arg1_clip_g))
      if g is None or g.area < arg2_min_area:
        continue
    elif g.area < arg2_min_area:
      continue
    out.append((f.get("properties") or {}, g))
  return out


def latlon_to_rc (arg0_lat, arg1_lon):
  r = min(GRID_H - 1, max(0, int((90.0 - arg0_lat) * GRID_H / 180.0)))
  c = min(GRID_W - 1, max(0, int((arg1_lon + 180.0) * GRID_W / 360.0)))
  return r, c


def load_all_sources ():
  """Loads HANDBOOK macro domain mask, 16 audited traced plates, academic HGIS layers, and census store."""
  print("[1] Loading HANDBOOK domain mask, 16 traced plates, census store & academic HGIS corpus...", flush=True)
  domain_mask = vsu.load_project_macro_domain_mask(SVEA_ROOT, "HANDBOOK")
  la_raw = np.asarray(Image.open(LAND_AREA_PNG).convert("RGBA"), dtype=np.uint8)
  land_area = la_raw.reshape(-1, 4).copy().view(">u4").reshape(la_raw.shape[:2]).astype(np.float64)

  ne0 = json.load(open(os.path.join(SHARED_GIS_DIR, "ne_10m_admin_0_countries.geojson"), "r", encoding="utf-8"))
  adm0 = {}
  for f in ne0["features"]:
    adm = (f.get("properties") or {}).get("ADMIN")
    if adm in HANDBOOK_ADM0:
      g = safe_geom(shape(f["geometry"]))
      if g is not None:
        adm0[adm] = u_union(adm0[adm], g) if adm in adm0 else g
  hb_union = u_union(*adm0.values())
  esh_geom = adm0.get("Western Sahara")

  defacto_years = sorted([
    int(re.search(r"defacto_(-?\d+)\.geojson$", os.path.basename(p)).group(1))
    for p in glob.glob(os.path.join(DEFACTO_DIR, "defacto_*.geojson"))
  ])

  # Load all 16 Auditor-PASSed Tier-2 SVG & Tier-3 Harbinger traced plates, strictly clipped to hb_union
  traced_plates = {}
  for pid in PLATE_IDS:
    fp = os.path.join(PARSED_DIR, pid, f"{pid}.geojson")
    traced_plates[pid] = load_geojson(fp, arg1_clip_g=hb_union, arg2_min_area=0.0005)
    print(f"    plate {pid:26s}: {len(traced_plates[pid]):2d} clipped features", flush=True)

  def s_load (rel, min_area=0.001):
    return load_geojson(os.path.join(SCRAPED_DIR, rel), arg1_clip_g=hb_union, arg2_min_area=min_area)

  layers = {
    # Ancient (strictly pre-Classical & Classical)
    "kiepert_all": s_load("worker_1_ancient/tufts_kiepert_atlas_antiquus_mena.geojson", 0.01),
    "kiepert_sat": s_load("worker_1_ancient/tufts_kiepert_achaemenid_persian_satrapies_mena.geojson", 0.01),
    "hw_sumer": s_load("worker_1_ancient/harvard_worldmap_sumerians_mena.geojson", 0.01),
    "hw_babyl": s_load("worker_1_ancient/harvard_worldmap_babylonia_mena.geojson", 0.01),
    "hw_hitt": s_load("worker_1_ancient/harvard_worldmap_hittites_mena.geojson", 0.01),
    "ur_assyr": s_load("worker_1_ancient/harvard_jasonur_neo_assyrian_empire_mena.geojson", 0.01),
    "ohm_bc": s_load("worker_1_ancient/ohm_ancient_mena_all_bc.geojson", 0.01),
    "ohm_egypt_nomes": s_load("worker_1_ancient/ohm_ancient_egypt_predynastic_and_nomes.geojson", 0.005),
    # Classical & Late Antique (<= 632 CE)
    "hellenistic": s_load("worker_2_classical/harvard_cga_hellenistic_hellenistic_world.geojson", 0.01),
    "alex_emp": s_load("worker_1_ancient/awmc_alexanders_empire_mena.geojson", 0.01),
    "awmc_14": s_load("worker_2_classical/awmc_roman_ce14_provinces_polygonized.geojson", 0.01),
    "awmc_200": s_load("worker_2_classical/awmc_roman_ce_200_provinces_polygonized.geojson", 0.01),
    "darmc_117": s_load("worker_2_classical/darmc_roman_provinces_ce117.geojson", 0.01),
    "barrington_117": s_load("worker_2_classical/barrington_map100_roman_provinces_ce117.geojson", 0.01),
    "darmc_303": s_load("worker_2_classical/darmc_roman_provinces_ce303_324.geojson", 0.01),
    "nd_400": s_load("worker_2_classical/awmc_notitia_dignitatum_provinces_ce400.geojson", 0.01),
    "darmc_500": s_load("worker_2_classical/darmc_roman_provinces_ce500.geojson", 0.01),
    "byz_555": s_load("worker_2_classical/worldmap_byzantine_empire_ce555.geojson", 0.01),
    "ohm_class": s_load("worker_2_classical/ohm_mena_polities_bc247_ce632.geojson", 0.01),
    "ohm_roman": s_load("worker_2_classical/ohm_mena_roman_provinces_bc146_ce637.geojson", 0.01),
    # Islamic & Mediaeval (700..1500)
    "eur_700": s_load("worker_3_islamic_mediaeval/euratlas_svrgn_states_700.geojson", 0.01),
    "eur_900": s_load("worker_3_islamic_mediaeval/euratlas_svrgn_states_900.geojson", 0.01),
    "eur_1000": s_load("worker_3_islamic_mediaeval/euratlas_svrgn_states_1000.geojson", 0.01),
    "eur_1100": s_load("worker_3_islamic_mediaeval/euratlas_svrgn_states_1100.geojson", 0.01),
    "eur_1300": s_load("worker_3_islamic_mediaeval/euratlas_svrgn_states_1300.geojson", 0.01),
    "eur_1500": s_load("worker_3_islamic_mediaeval/euratlas_svrgn_states_1500.geojson", 0.01),
    "darmc_crus": s_load("worker_3_islamic_mediaeval/darmc_crusader_states.geojson", 0.005),
    "ohm_med": s_load("worker_3_islamic_mediaeval/ohm_mena_polities_632_1500.geojson", 0.01),
    # Early Modern & Late Imperial (1500..1918) — AFG layer intentionally excluded
    "ohm_ott": s_load("worker_4_early_modern_imperial/ohm_ottoman_empire_1500_1918.geojson", 0.01),
    "ohm_eyal": s_load("worker_4_early_modern_imperial/ohm_ottoman_eyalets_vilayets_1517_1918.geojson", 0.01),
    "ohm_iran": s_load("worker_4_early_modern_imperial/ohm_iran_afsharid_zand_qajar_1736_1918.geojson", 0.01),
    "ohm_mag": s_load("worker_4_early_modern_imperial/ohm_maghreb_egypt_sudan_1500_1918.geojson", 0.01),
    "ohm_arab": s_load("worker_4_early_modern_imperial/ohm_arabia_gulf_1500_1918.geojson", 0.01),
    "hdv_pal43": s_load("worker_4_early_modern_imperial/hdv_palestine_1843_districts_1843.geojson", 0.001),
    "imp_1820s": s_load("worker_4_early_modern_imperial/imperiia_transcaucasia_1820s_uezdy_khanates.geojson", 0.002),
    "imp_1856": s_load("worker_4_early_modern_imperial/imperiia_transcaucasia_1856_provinces.geojson", 0.005),
    "imp_1897": s_load("worker_4_early_modern_imperial/imperiia_transcaucasia_1897_guberniyas.geojson", 0.005),
    # Colonial & Mandate
    "cs_1890": s_load("worker_5_colonial_mandates/cshapes2_1890_mena.geojson", 0.01),
    "cs_1900": s_load("worker_5_colonial_mandates/cshapes2_1900_mena.geojson", 0.01),
    "cs_1910": s_load("worker_5_colonial_mandates/cshapes2_1910_mena.geojson", 0.01),
    "cs_1920": s_load("worker_5_colonial_mandates/cshapes2_1920_mena.geojson", 0.01),
    "cs_1930": s_load("worker_5_colonial_mandates/cshapes2_1930_mena.geojson", 0.01),
    "cs_1940": s_load("worker_5_colonial_mandates/cshapes2_1940_mena.geojson", 0.01),
    "ohm_1850": s_load("worker_5_colonial_mandates/ohm_mena_polities_1850.geojson", 0.01),
    "ohm_1885": s_load("worker_5_colonial_mandates/ohm_mena_polities_1885.geojson", 0.01),
    "ohm_1900": s_load("worker_5_colonial_mandates/ohm_mena_polities_1900.geojson", 0.01),
    "ohm_1910": s_load("worker_5_colonial_mandates/ohm_mena_polities_1910.geojson", 0.01),
    "ohm_1920": s_load("worker_5_colonial_mandates/ohm_mena_polities_1920.geojson", 0.01),
    "ohm_1930": s_load("worker_5_colonial_mandates/ohm_mena_polities_1930.geojson", 0.01),
    "ohm_1940": s_load("worker_5_colonial_mandates/ohm_mena_polities_1940.geojson", 0.01),
    "dv_syr26_snj": s_load("worker_5_colonial_mandates/dv_syria_lebanon_1926__sandjak_and_district.geojson", 0.002),
    "ips_pal16": s_load("worker_5_colonial_mandates/ips_mandate_palestine_16_subdistricts.geojson", 0.001),
    "cyp_brit6": s_load("worker_5_colonial_mandates/geoboundaries_cyprus_6_districts_1878_1960.geojson", 0.001),
    # Post-1950 Dedicated Historical Layers
    "sov_trans": s_load("worker_6_modern_evolution/soviet_transcaucasia_complete_1950_1991.geojson", 0.002),
    "ohm_lev_sin": s_load("worker_6_modern_evolution/ohm_levant_sinai_1949_2025.geojson", 0.002),
    "ohm_yem_gulf": s_load("worker_6_modern_evolution/ohm_yemen_gulf_arabia_1950_2025.geojson", 0.002),
    "cyp_part74": s_load("worker_6_modern_evolution/cyprus_partition_1974_2025.geojson", 0.001),
    "ws_berm": s_load("worker_6_modern_evolution/western_sahara_berm_1950_2025.geojson", 0.005),
    "lby_3prov": s_load("worker_6_modern_evolution/libya_three_provinces_1951_1963.geojson", 0.01),
    "lby_22": s_load("worker_6_modern_evolution/hdx_codab_lby_adm2.geojson", 0.005),
    "dza_58": s_load("worker_6_modern_evolution/algeria_58_wilayas_2019_2025.geojson", 0.002),
    "irq_19": s_load("worker_6_modern_evolution/iraq_19_governorates_2014_2025.geojson", 0.002),
    "esh_4": s_load("worker_6_modern_evolution/gadm41_ESH_1.geojson", 0.005),
    "aze_10": s_load("worker_6_modern_evolution/gadm41_AZE_1.geojson", 0.002),
    "aze_79": s_load("worker_6_modern_evolution/gadm41_AZE_2.geojson", 0.001),
    "omn_11": s_load("worker_6_modern_evolution/hdx_codab_omn_adm1.geojson", 0.002),
  }

  svea_med = {}
  for cy in (700, 800, 900, 1000, 1100, 1200, 1300, 1400):
    svea_med[cy] = s_load(f"worker_3_islamic_mediaeval/svea_naissance_mena_{cy}.geojson", 0.01)

  gb_adm1 = {}
  gb_adm2 = {}
  for iso3 in ISO3_LIST:
    p1 = os.path.join(GB_DIR, f"{iso3}_ADM1.geojson")
    p2 = os.path.join(GB_DIR, f"{iso3}_ADM2.geojson")
    if os.path.exists(p1):
      by_nm = defaultdict(list)
      for pr, g in load_geojson(p1, arg1_clip_g=hb_union, arg2_min_area=0.0003):
        nm = clean_latin_name(pr.get("shapeName") or pr.get("name") or f"{iso3}_ADM1")
        if iso3 == "MAR" and esh_geom is not None:
          g = safe_geom(g.difference(esh_geom))
          if g is None or g.area < 0.002:
            continue
        by_nm[nm].append(g)
      gb_adm1[iso3] = {nm: u_union(*gs) for nm, gs in by_nm.items() if u_union(*gs) is not None}
    else:
      gb_adm1[iso3] = {}
    if os.path.exists(p2):
      gb_adm2[iso3] = []
      for i, (pr, g) in enumerate(load_geojson(p2, arg1_clip_g=hb_union, arg2_min_area=0.0002)):
        nm = clean_latin_name(pr.get("shapeName") or pr.get("name") or f"{iso3}_ADM2_{i}")
        if iso3 == "MAR" and esh_geom is not None:
          g = safe_geom(g.difference(esh_geom))
          if g is None or g.area < 0.0005:
            continue
        gb_adm2[iso3].append((nm, g))
    else:
      gb_adm2[iso3] = []

  gb_adm1["AZE"] = {clean_latin_name(pr.get("NAME_1") or f"AZE_{i}"): g for i, (pr, g) in enumerate(layers["aze_10"])}
  gb_adm2["AZE"] = [(clean_latin_name(pr.get("NAME_2") or f"AZE2_{i}"), g) for i, (pr, g) in enumerate(layers["aze_79"])]
  gb_adm1["ESH"] = {clean_latin_name(pr.get("NAME_1") or f"ESH_{i}"): g for i, (pr, g) in enumerate(layers["esh_4"])}
  gb_adm1["LBY"] = {clean_latin_name(pr.get("adm2_name") or f"LBY_{i}"): g for i, (pr, g) in enumerate(layers["lby_22"])}
  gb_adm1["OMN"] = {clean_latin_name(pr.get("adm1_name") or f"OMN_{i}"): g for i, (pr, g) in enumerate(layers["omn_11"])}

  lineage = json.load(open(os.path.join(SCRAPED_DIR, "worker_6_modern_evolution", "post1950_boundary_lineage.json"), "r", encoding="utf-8"))
  census_store = hcl.load_handbook_census_store(SVEA_ROOT)

  # Aggregate 1922, 1931, 1945 British Mandate Palestine census subdistrict totals from IPS village statistics
  ips_vill_pops = {
    1922: {"beersheba": 71535.0},
    1931: {"beersheba": 51082.0},
    1945: {"beersheba": 62700.0},
  }
  ips_vp = os.path.join(SCRAPED_DIR, "worker_5_colonial_mandates", "ips_mandate_palestine_1945_village_statistics_pts.geojson")
  if os.path.exists(ips_vp):
    ips_alias = {"alramla": "ramle", "ramla": "ramle", "baysan": "beisan", "jinin": "jenin", "tulkarm": "tulkarem"}
    gj_v = json.load(open(ips_vp, "r", encoding="utf-8"))
    for feat in gj_v.get("features", []):
      pr = feat.get("properties") or {}
      sd_raw = hcl.norm_key(pr.get("SubDistrict") or "")
      if not sd_raw:
        continue
      sd_key = ips_alias.get(sd_raw.replace(" ", ""), sd_raw)
      if sd_key == "beersheba":
        continue
      for cyr, col in ((1922, "Population_1922"), (1931, "Population_1931"), (1945, "Population_1945")):
        v = pr.get(col)
        if v is not None:
          try:
            fv = float(v)
            if fv > 0:
              ips_vill_pops[cyr][sd_key] = ips_vill_pops[cyr].get(sd_key, 0.0) + fv
          except Exception:
            pass

  # Precompute spatial parent ADM1 mapping for every ADM2 feature (`{(iso3, idx): adm1_name}`)
  adm2_parents = {}
  for iso3, feats2 in gb_adm2.items():
    adm1_items = list(gb_adm1.get(iso3, {}).items())
    if not feats2 or not adm1_items:
      continue
    for idx, (_nm2, g2) in enumerate(feats2):
      rp = g2.representative_point()
      parent_nm = ""
      for nm1, g1 in adm1_items:
        if g1.contains(rp):
          parent_nm = nm1
          break
      if not parent_nm:
        best_area = 0.0
        for nm1, g1 in adm1_items:
          if g1.intersects(g2):
            ia = g1.intersection(g2).area
            if ia > best_area:
              best_area = ia
              parent_nm = nm1
      adm2_parents[(iso3, idx)] = parent_nm

  return {
    "domain_mask": domain_mask,
    "land_area": land_area,
    "adm0": adm0,
    "hb_union": hb_union,
    "defacto_years": defacto_years,
    "traced_plates": traced_plates,
    "layers": layers,
    "svea_med": svea_med,
    "gb_adm1": gb_adm1,
    "gb_adm2": gb_adm2,
    "adm2_parents": adm2_parents,
    "lineage": lineage,
    "census_store": census_store,
    "ips_vill_pops": ips_vill_pops,
  }


def union_gb_kw (arg0_src, arg1_iso3, arg2_kws):
  """Unions geoBoundaries ADM1 polygons in `arg1_iso3` matching any normalised keyword."""
  gb1 = arg0_src["gb_adm1"].get(arg1_iso3, {})
  gs = [g for nm, g in gb1.items() if any(k in hcl.norm_key(nm) for k in arg2_kws)]
  return u_union(*gs)


def plate_to_units (arg0_src, arg1_plate_id, arg2_yr, arg3_z_index=5, arg4_country="PLATE", arg5_drop_sub=None, arg6_keep_sub=None, arg7_rename=None, arg8_bind_ottoman=False):
  """Emits units from an Auditor-PASSed Tier-2 SVG or Tier-3 Harbinger plate GeoJSON."""
  feats = arg0_src["traced_plates"].get(arg1_plate_id, [])
  drop_s = [s.lower() for s in (arg5_drop_sub or [])]
  keep_s = [s.lower() for s in (arg6_keep_sub or [])]
  ren_map = arg7_rename or {}
  out = []
  for i, (pr, g) in enumerate(feats):
    raw_nm = clean_latin_name(pr.get("name") or pr.get("shapeName") or pr.get("NAME") or f"{arg1_plate_id}_{i}")
    nm = ren_map.get(raw_nm, raw_nm)
    nl = nm.lower()
    if drop_s and any(d in nl for d in drop_s):
      continue
    if keep_s and not any(k in nl for k in keep_s):
      continue
    pop_val = None
    src_lbl = f"plate_{arg1_plate_id}"
    src_yr = arg2_yr
    if arg8_bind_ottoman:
      pv, sy, osrc = hcl.lookup_ottoman_plate_pop(arg1_plate_id, nm, arg2_yr)
      if pv is not None:
        pop_val = float(pv)
        src_yr = sy or arg2_yr
        src_lbl = f"plate_{arg1_plate_id}__{osrc}"
    is_isl = (hcl.norm_key(nm) in ISLAND_NAME_KEYS) or any(k in nl for k in ("cyprus", "kypros", "rhodes", "bahrain"))
    out.append({
      "code": f"pl_{arg1_plate_id[:10]}_{i:02d}",
      "name": nm,
      "country": arg4_country,
      "geom": g,
      "source": src_lbl,
      "source_year": src_yr,
      "border_source": "plate_traced",
      "plate_source_id": arg1_plate_id,
      "z_index": arg3_z_index,
      "population": pop_val,
      "is_island": is_isl,
    })
  return out


def load_defacto_z1 (arg0_yr, arg1_src):
  """Strictly z_index = 1 fallback from coastal-complete `atlas_defacto` (skipping cartoon blobs & duplicates)."""
  dys = arg1_src["defacto_years"]
  if not dys or arg0_yr < -3500:
    return []
  nearest = min(dys, key=lambda d: abs(d - arg0_yr))
  if abs(nearest - arg0_yr) > 250:
    return []
  tag_yr = min(nearest, arg0_yr)
  feats = load_geojson(os.path.join(DEFACTO_DIR, f"defacto_{nearest}.geojson"), arg1_clip_g=arg1_src["hb_union"], arg2_min_area=0.02)
  out = []
  kush_egy_700 = []
  for i, (pr, g) in enumerate(feats):
    nm = clean_latin_name(pr.get("name") or "")
    nl = nm.lower()
    if not nm or BANNED_ETHNO_RE.search(nm):
      continue
    if "garamant" in nl and g.geom_type == "Polygon" and len(g.exterior.coords) <= 32:
      continue
    # Drop post-330 BCE Achaemenid Empire remnant in -300
    if arg0_yr >= -330 and "achaemenid" in nl:
      continue
    # In 0..600 CE, AWMC/DARMC/Notitia Dignitatum cover all Roman provinces (prevents Nubian Sudan dip & straight desert borders)
    if 0 <= arg0_yr <= 600 and "roman empire" in nl:
      continue
    # In 1600..1830, Algeria plate owns Regency of Algiers; in >= 1800, Egypt mudiriyas & Sudan own Egypt Eyalet
    if 1600 <= arg0_yr <= 1830 and "regency of algiers" in nl:
      continue
    if arg0_yr >= 1800 and "egypt eyalet" in nl:
      continue
    if "ma'in" in nl or "main" == nl:
      g = safe_geom(g.intersection(box(42.0, 12.0, 50.0, 18.2)))
      if g is None or g.area < 0.05:
        continue
    # In -700 BCE, the 25th (Kushite) Dynasty ruled unified Egypt & Nubia (eliminates schematic 23.92N desert line)
    if arg0_yr == -700 and nl in ("kingdom of egypt", "kingdom of kush"):
      kush_egy_700.append(g)
      continue
    # In -600 BCE, separate Saite Egypt & Kush along a natural curved Western Oasis / First Cataract line (not ruler-straight 23.92N)
    if arg0_yr == -600 and nl in ("kingdom of egypt", "kingdom of kush"):
      from shapely.geometry import Polygon as _Poly
      saite_curve = _Poly([
        (22.0, 33.5), (37.5, 33.5), (37.5, 22.8),
        (34.6, 23.3), (33.3, 23.9), (32.2, 24.1), (31.0, 24.4),
        (29.8, 24.8), (28.6, 25.1), (27.2, 25.6), (25.5, 26.2), (22.0, 27.0),
      ])
      if nl == "kingdom of egypt":
        g = safe_geom(g.intersection(saite_curve))
      else:
        g = safe_geom(g.difference(saite_curve))
      if g is None or g.area < 0.05:
        continue
    # In 600..700 CE, smooth Alodia's 22px flat border with Aksum along the natural Atbara/Eritrean hills curve
    if arg0_yr in (600, 700) and nl in ("alodia", "kingdom of aksum"):
      from shapely.geometry import Polygon as _Poly
      aksum_curve = _Poly([
        (33.5, 21.0), (44.0, 21.0), (44.0, 10.5),
        (39.0, 10.5), (37.8, 13.5), (37.3, 17.02), (36.3, 17.52),
        (35.4, 17.05), (34.4, 17.8), (33.5, 18.5),
      ])
      if nl == "kingdom of aksum":
        g = safe_geom(g.intersection(aksum_curve))
      else:
        g = safe_geom(g.difference(aksum_curve))
      if g is None or g.area < 0.05:
        continue
    # In 1700..1820, clip Emirate of Tagant north edge to natural Dhar Tagant plateau curve (not anachronistic colonial 19.75N)
    if 1700 <= arg0_yr <= 1820 and "tagant" in nl:
      from shapely.geometry import Polygon as _Poly
      tagant_env = _Poly([
        (-13.5, 16.5), (-7.0, 16.5), (-7.0, 18.7),
        (-8.2, 18.9), (-9.4, 19.2), (-10.6, 19.55), (-11.8, 19.3), (-13.5, 19.0),
      ])
      g = safe_geom(g.intersection(tagant_env))
      if g is None or g.area < 0.05:
        continue
    out.append({
      "code": f"df_{tag_yr}_{i:03d}",
      "name": nm,
      "country": "DEFACTO_Z1",
      "geom": g,
      "source": "atlas_defacto_hgis",
      "source_year": tag_yr,
      "border_source": "primary_hgis",
      "z_index": 1,
      "population": None,
    })
  if kush_egy_700:
    ug_ke = u_union(*kush_egy_700)
    if ug_ke is not None:
      out.append({
        "code": "df_-700_kush25",
        "name": "25th Dynasty Kushite Egypt & Nubia",
        "country": "DEFACTO_Z1",
        "geom": ug_ke,
        "source": "atlas_defacto_hgis",
        "source_year": -700,
        "border_source": "primary_hgis",
        "z_index": 1,
        "population": None,
      })
  return out


def features_to_units (arg0_feats, arg1_prefix, arg2_name_keys, arg3_source_label, arg4_source_year, arg5_z_index=3, arg6_country="HIST", arg7_yr_filter=None, arg8_pad=0, arg9_pop_key=None, arg10_is_island=False, arg11_border_src="primary_hgis", arg12_explicit_name=None, arg13_drop_sub=None):
  drop_s = [s.lower() for s in (arg13_drop_sub or [])]
  out = []
  for i, (pr, g) in enumerate(arg0_feats):
    if arg7_yr_filter is not None and not active_in_year(pr, arg7_yr_filter, arg8_pad):
      continue
    nm = ""
    if arg12_explicit_name:
      nm = arg12_explicit_name
    else:
      for k in arg2_name_keys:
        val = pr.get(k)
        if val and str(val).strip() not in ("<Null>", "Null", "None"):
          nm = clean_latin_name(val)
          if nm:
            break
    if not nm or nm.lower().startswith("unmatched"):
      continue
    if BANNED_ETHNO_RE.search(nm):
      continue
    if drop_s and any(d in nm.lower() for d in drop_s):
      continue
    pop_val = None
    if arg9_pop_key and pr.get(arg9_pop_key) is not None:
      try:
        pv = float(pr.get(arg9_pop_key))
        if pv > 0:
          pop_val = pv
      except Exception:
        pass
    out.append({
      "code": f"{arg1_prefix}_{i:03d}",
      "name": nm,
      "country": arg6_country,
      "geom": g,
      "source": arg3_source_label,
      "source_year": arg4_source_year,
      "border_source": arg11_border_src,
      "z_index": arg5_z_index,
      "population": pop_val,
      "is_island": arg10_is_island or (hcl.norm_key(nm) in ISLAND_NAME_KEYS),
    })
  return out


def build_upper_egypt_nome_reaches (arg0_src, arg1_yr, arg2_z_index=4, arg3_country="EGYPT"):
  """Groups narrow Upper Egypt nomes into 7 contiguous >= 8 px Nile reaches so zero sliver gaps appear at 5 arcmin."""
  feats = arg0_src["traced_plates"].get("egypt_upper_nomes", [])
  groups = [
    ("Upper Egypt Nomes 1-3 (Elephantine, Edfu & Nekhen)", ("nome 1", "nome 2", "nome 3")),
    ("Upper Egypt Nomes 4-6 (Thebes, Koptos & Dendera)", ("nome 4", "nome 5", "nome 6")),
    ("Upper Egypt Nomes 7-9 (Thinis, Abydos & Akhmim)", ("nome 7", "nome 8", "nome 9")),
    ("Upper Egypt Nomes 10-14 (Qau, Asyut & Cusae)", ("nome 10", "nome 11", "nome 13", "nome 14")),
    ("Upper Egypt Nomes 15-17 (Hermopolis & Cynopolis)", ("nome 15", "nome 16", "nome 17")),
    ("Upper Egypt Nomes 18-19 (Oxyrhynchus)", ("nome 18",)),
    ("Kharga Oasis", ("kharga oasis",)),
  ]
  out = []
  for idx, (grp_nm, kws) in enumerate(groups):
    gs = []
    for pr, g in feats:
      nm = clean_latin_name(pr.get("name") or "").lower()
      if "faiyum" in nm:
        continue
      if any(k in nm for k in kws):
        gs.append(g)
    ug = u_union(*gs)
    if ug is not None and not ug.is_empty:
      out.append({
        "code": f"pl_egy_up_r{idx:02d}",
        "name": grp_nm,
        "country": arg3_country,
        "geom": ug,
        "source": "plate_egypt_upper_nomes",
        "source_year": arg1_yr,
        "border_source": "plate_traced",
        "plate_source_id": "egypt_upper_nomes",
        "z_index": arg2_z_index,
        "population": None,
        "is_island": False,
      })
  return out


def get_nile_oasis_envelope ():
  """Curved historical Nile Valley + Delta + Western Oases + Red Sea corridor envelope (trims empty Great Sand Sea ruler bars)."""
  from shapely.geometry import Polygon as _Poly
  return _Poly([
    (24.6, 32.2), (39.5, 32.2), (39.5, 22.0),
    (36.8, 22.0), (35.5, 23.2), (34.4, 24.4), (33.5, 25.4),
    (32.8, 26.5), (32.4, 27.6), (31.8, 28.6), (31.4, 29.2),
    (30.4, 29.4), (29.4, 29.2), (28.3, 28.7), (27.4, 27.6),
    (28.0, 26.4), (28.6, 25.3), (29.8, 24.4), (31.0, 23.8),
    (31.8, 23.0), (31.2, 23.0), (29.8, 23.8), (28.2, 24.8),
    (27.0, 26.2), (26.5, 27.6), (25.2, 28.8), (24.6, 30.2),
  ]).buffer(0)


def get_egypt_inhabited_nile_clip ():
  """Simple non-self-intersecting polygon covering Nile Delta, Valley, Fayyum, Western Oases (Siwa-Kharga) & Eastern Desert."""
  from shapely.geometry import Polygon as _Poly
  return _Poly([
    (24.8, 32.5), (41.0, 32.5), (41.0, 22.5), (35.8, 22.5),
    (33.2, 23.2), (31.8, 23.8), (30.5, 24.3), (29.4, 24.9),
    (28.3, 25.6), (27.5, 26.5), (27.4, 27.6), (27.8, 28.4),
    (27.0, 29.1), (25.6, 29.5), (24.8, 30.8),
  ])


def get_roman_saharan_limes_clip ():
  """Curved North African Roman Limes / Oasis southern limit (trims schematic DARMC/AWMC deep-Sahara straight rectangles)."""
  from shapely.geometry import Polygon as _Poly
  return _Poly([
    (-10.0, 44.0), (65.0, 44.0), (65.0, 12.0), (37.5, 12.0),
    (35.8, 22.8), (33.5, 23.5), (31.6, 24.1), (30.2, 24.8),
    (29.0, 25.6), (28.4, 26.6), (28.2, 27.7), (27.4, 28.6),
    (26.2, 29.3), (25.1, 30.0), (23.6, 30.85), (22.4, 31.18),
    (20.8, 30.4), (19.5, 29.6), (18.2, 29.4), (16.5, 29.7),
    (14.5, 30.1), (12.0, 30.4), (9.8, 31.4), (8.2, 32.8),
    (6.2, 33.8), (4.0, 34.4), (1.8, 34.2), (-0.5, 33.8),
    (-3.0, 33.2), (-6.0, 32.8), (-10.0, 32.0),
  ])


def get_mediaeval_egypt_split_north ():
  """Natural curved Beni Suef / Fayyum-to-Gulf-of-Suez watershed separating Lower Egypt (Al-Rif) from Upper Egypt (Al-Sa'id)."""
  from shapely.geometry import Polygon as _Poly
  return _Poly([
    (24.0, 33.0), (36.0, 33.0), (35.2, 29.5), (34.4, 28.0),
    (33.2, 28.4), (32.0, 28.6), (31.1, 28.8), (30.2, 29.15),
    (29.0, 29.3), (27.5, 29.0), (26.0, 29.3), (24.0, 29.8),
  ])


def curve_mamluk_egypt_units (arg0_units):
  """Curves the uninhabited desert wings of Mamluk Egyptian Nile a'mal & Tabuk frontier without moving Nile cities."""
  from shapely.geometry import Polygon as _Poly
  egy_clip = get_egypt_inhabited_nile_clip()
  # Curved desert-wing dividers preserving exact Nile-city latitudes (Beni Suef 29.07, Ashmunayn 27.78, Asyut 27.18, Qus 25.92)
  div_alex_bahn = _Poly([
    (24.0, 33.0), (36.0, 33.0), (36.0, 28.5),
    (31.2, 28.78), (30.2, 29.12), (29.2, 29.30), (28.1, 28.95), (27.0, 28.65), (24.0, 29.1),
  ])
  div_mid_asyut = _Poly([
    (24.0, 33.0), (36.0, 33.0), (36.0, 26.8),
    (33.8, 27.15), (32.7, 27.58), (31.6, 27.45), (30.8, 27.32),
    (29.7, 27.60), (28.6, 27.25), (27.4, 26.95), (24.0, 27.2),
  ])
  div_asyut_qus = _Poly([
    (24.0, 33.0), (36.0, 33.0), (36.0, 26.1),
    (34.2, 26.45), (33.0, 26.85), (32.0, 26.98), (31.2, 26.75),
    (30.0, 26.45), (28.5, 26.15), (24.0, 26.3),
  ])
  div_karak_medina = _Poly([
    (28.0, 34.5), (43.0, 34.5), (43.0, 26.2),
    (39.4, 26.55), (38.3, 27.05), (37.2, 27.15), (36.2, 26.68), (34.0, 26.8), (28.0, 26.8),
  ])
  div_medina_mecca = _Poly([
    (36.0, 34.5), (44.0, 34.5), (44.0, 22.5),
    (42.2, 22.62), (41.1, 23.02), (40.0, 22.98), (39.0, 22.68), (36.0, 22.7),
  ])
  # Build full contiguous Egyptian union first (healing 30.92E concave notch!) so desert-wing shifts leave ZERO gaps!
  egy_names = ("alexandria", "bahnasawiyya", "ashmunayn", "asyutiyya", "qusiyya")
  egy_union = u_union(*[
    safe_geom(u["geom"].intersection(egy_clip))
    for u in arg0_units if any(k in u["name"].lower() for k in egy_names)
  ])
  if egy_union is not None:
    egy_union = safe_geom(egy_union.buffer(0.18).buffer(-0.18).intersection(egy_clip))
  hejaz_names = ("sharqiyya", "medina", "mecca")
  hejaz_u = u_union(*[u["geom"] for u in arg0_units if any(k in u["name"].lower() for k in hejaz_names)])
  if hejaz_u is not None:
    hejaz_u = safe_geom(hejaz_u.buffer(0.15).buffer(-0.15))
  out = []
  for u in arg0_units:
    nl = u["name"].lower()
    if any(k in nl for k in egy_names) and egy_union is not None:
      g = safe_geom(u["geom"].intersection(egy_clip))
      if "alexandria" in nl:
        g = safe_geom(egy_union.intersection(div_alex_bahn).intersection(box(24.0, 28.0, 31.6, 32.5)))
      elif "bahnasawiyya" in nl:
        g = safe_geom(egy_union.difference(div_alex_bahn).intersection(div_mid_asyut).intersection(box(24.0, 26.5, 30.85, 30.0)))
      elif "ashmunayn" in nl:
        g = safe_geom(egy_union.difference(div_alex_bahn).intersection(div_mid_asyut).intersection(box(30.80, 26.5, 35.0, 30.0)))
      elif "asyutiyya" in nl:
        g = safe_geom(egy_union.difference(div_mid_asyut).intersection(div_asyut_qus))
      elif "qusiyya" in nl:
        g = safe_geom(egy_union.difference(div_asyut_qus))
      if g is not None and g.area > 0.05:
        u = dict(u)
        u["geom"] = g
    elif "sharqiyya" in nl and hejaz_u is not None:
      g = safe_geom(hejaz_u.intersection(div_karak_medina))
      if g is not None and g.area > 0.05:
        u = dict(u)
        u["geom"] = g
    elif "medina" in nl and hejaz_u is not None:
      g = safe_geom(hejaz_u.difference(div_karak_medina).intersection(div_medina_mecca))
      if g is not None and g.area > 0.05:
        u = dict(u)
        u["geom"] = g
    elif "mecca" in nl and hejaz_u is not None:
      g = safe_geom(hejaz_u.difference(div_medina_mecca))
      if g is not None and g.area > 0.05:
        u = dict(u)
        u["geom"] = g
    elif "al fadl" in nl:
      alfadl_e = _Poly([
        (35.0, 36.0), (38.75, 36.0), (38.58, 34.4),
        (38.30, 33.65), (38.58, 32.8), (38.75, 29.0), (35.0, 29.0),
      ])
      g = safe_geom(u["geom"].intersection(alfadl_e))
      if g is not None and g.area > 0.05:
        u = dict(u)
        u["geom"] = g
    out.append(u)
  return out


def build_caliphate_provinces_700_1200 (arg0_yr, arg1_src):
  """Cross-border historical Umayyad/Abbasid/Fatimid/Seljuk provincial subdivisions (700-1200 CE).

  Uses genuine mediaeval administrative geography (Al-Jazira spanning N Iraq & NE Syria,
  Adharbayjan & Arran spanning NW Iran & Azerbaijan, Ifriqiya spanning Tunisia, E Algeria &
  Tripolitania, and curved mediaeval Nile-valley Egypt from traced Mamluk a'mal) without
  mimicking modern Admin-0 borders or modern surveyed desert straight lines.
  """
  out = []

  def add_p (code, nm, geom, z_idx=4):
    if geom is not None and not geom.is_empty and geom.area > 0.05:
      out.append({
        "code": code,
        "name": nm,
        "country": "CALIPHATE",
        "geom": geom,
        "source": "caliphate_mediaeval_provinces_hgis",
        "source_year": arg0_yr,
        "border_source": "border_pool_reconstructed",
        "z_index": z_idx,
        "population": None,
      })

  # Iraq & Upper Mesopotamia (Al-Jazira crosses modern IRQ-SYR frontier historically!)
  sawad = union_gb_kw(arg1_src, "IRQ", ["baghdad", "diyala", "babil", "wasit", "karbala", "najaf", "qadisiyah", "muthanna", "dhi qar", "maysan", "basrah", "anbar"])
  jazira = u_union(
    union_gb_kw(arg1_src, "IRQ", ["ninawa", "dohuk", "erbil", "kirkuk", "sulaimaniyah", "salah"]),
    union_gb_kw(arg1_src, "SYR", ["hasakah", "raqqa", "deir"]),
  )
  add_p("cal_sawad", "Al-Sawad (Lower Iraq)", sawad)
  add_p("cal_jazira", "Al-Jazira (Upper Mesopotamia)", jazira)

  # Mediaeval Iranian Provinces (Semnan/Qumis grouped with Jibal/Rayy to avoid modern 34.25N Semnan-Isfahan line!)
  adhar_arran = u_union(
    union_gb_kw(arg1_src, "IRN", ["east azerbaijan", "west azerbaijan", "ardabil", "zanjan"]),
    u_union(*arg1_src["gb_adm1"].get("AZE", {}).values()),
  )
  add_p("cal_adhar", "Adharbayjan & Arran", adhar_arran)
  add_p("cal_tabar", "Tabaristan & Daylam (Caspian)", union_gb_kw(arg1_src, "IRN", ["gilan", "mazandaran", "golestan"]))
  add_p("cal_jibal", "Jibal, Rayy & Qumis (Media)", union_gb_kw(arg1_src, "IRN", ["tehran", "alborz", "qazvin", "qom", "markazi", "hamadan", "kermanshah", "kurdistan", "ilam", "lorestan", "isfahan", "chaharmahal", "semnan"]))
  add_p("cal_khuz", "Khuzestan (Al-Ahwaz)", union_gb_kw(arg1_src, "IRN", ["khuzestan", "kohgiluyeh"]))
  add_p("cal_fars", "Fars (Persis)", union_gb_kw(arg1_src, "IRN", ["fars", "bushehr", "yazd"]))
  add_p("cal_kerm", "Kerman & Makran", union_gb_kw(arg1_src, "IRN", ["kerman", "hormozgan", "sistan"]))
  add_p("cal_khor", "Western Khorasan (Nishapur)", union_gb_kw(arg1_src, "IRN", ["khorasan"]))

  # Mediaeval Egypt from curved Nile-Valley Mamluk a'mal (ZERO straight 28.75N / 34.4E / 30.9E cuts!)
  egy_clip = get_egypt_inhabited_nile_clip()
  split_n = get_mediaeval_egypt_split_north()
  mam_feats = arg1_src["traced_plates"].get("mamluk_1315_provinces", [])
  egy_all_gs = []
  for pr, g in mam_feats:
    nm_m = clean_latin_name(pr.get("name") or "").lower()
    if any(k in nm_m for k in ("alexandria", "sharqiyya", "bahnasawiyya", "ashmunayn", "asyutiyya", "qusiyya")):
      gc = safe_geom(g.intersection(egy_clip))
      if gc is not None and gc.area > 0.05:
        egy_all_gs.append(gc)
  # Smooth Sinai eastern boundary along natural Aqaba/Arish curve (not flat 34.4E!)
  from shapely.geometry import Polygon as _Poly
  egy_west_sinai = _Poly([
    (24.0, 33.0), (34.25, 31.6), (34.7, 30.4), (34.95, 29.5),
    (34.3, 28.1), (36.0, 22.0), (24.0, 22.0),
  ])
  egy_u = u_union(*egy_all_gs)
  if egy_u is not None:
    egy_u = safe_geom(egy_u.intersection(egy_west_sinai))
  if egy_u is not None:
    # Fill tiny interior concave bay at 30.9E between Ashmunayn & Qusiyya so Upper Egypt is contiguous
    egy_u = safe_geom(egy_u.buffer(0.18).buffer(-0.18).intersection(egy_clip).intersection(egy_west_sinai))
    add_p("cal_egy_l", "Lower Egypt (Al-Rif & Fustat)", safe_geom(egy_u.intersection(split_n)))
    add_p("cal_egy_u", "Upper Egypt (Al-Sa'id)", safe_geom(egy_u.difference(split_n)))

  # Mediaeval Maghreb: Ifriqiya (Tunisia + E Algeria + coastal Tripolitania north of curved Hamada escarpment)
  from shapely.geometry import Polygon as _Poly
  nafusa_clip = _Poly([
    (8.0, 35.0), (20.0, 35.0), (20.0, 29.8),
    (17.5, 29.4), (15.5, 29.1), (13.8, 29.5), (12.2, 29.8), (10.5, 30.2), (8.0, 31.0),
  ])
  trip_g = u_union(*[safe_geom(g.intersection(nafusa_clip)) for pr, g in arg1_src["layers"]["lby_3prov"] if "tripolit" in str(pr.get("name") or "").lower()])
  ifriqiya = u_union(
    u_union(*arg1_src["gb_adm1"].get("TUN", {}).values()),
    union_gb_kw(arg1_src, "DZA", ["constantine", "annaba", "skikda", "guelma", "souk ahras", "tarf", "tebessa", "khenchela", "oum bouaghi", "batna", "biskra", "setif", "mila", "jijel", "bejaia", "bordj"]),
    trip_g,
  )
  c_maghreb = union_gb_kw(arg1_src, "DZA", ["algiers", "alger", "blida", "tipaza", "boumerdes", "tizi ouzou", "bouira", "medea", "chlef", "ain defla", "djelfa", "msila", "oran", "tlemcen", "ain temouchent", "sidi bel abbes", "mostaganem", "relizane", "mascara", "saida", "naama", "bayadh", "tiaret", "tissemsilt"])
  mar_n = union_gb_kw(arg1_src, "MAR", ["tangier", "tanger", "oriental", "fez", "fes", "rabat", "beni mellal", "casablanca"])
  mar_s = union_gb_kw(arg1_src, "MAR", ["marrakech", "marrakesh", "draa", "souss", "guelmim"])
  add_p("cal_ifriq", "Ifriqiya (Kairouan & Tripolitania)", ifriqiya)
  add_p("cal_cmag", "Central Maghreb (Tahert & Tlemcen)", c_maghreb)
  add_p("cal_marn", "Northern Maghreb al-Aqsa (Fez & Rif)", mar_n)
  add_p("cal_mars", "Southern Maghreb al-Aqsa (Marrakech & Souss)", mar_s)

  return out


def build_qajar_iran_units (arg0_yr, arg1_src, arg2_z_index=4):
  """Historical 12 Qajar Iran eyalat & velayat (1800-1930) with Schindler/Issawi/Bharier enumerations (1868-1910)."""
  specs = [
    ("Azerbaijan Eyalat (Qajar)", ["east azerbaijan", "west azerbaijan", "ardabil"]),
    ("Khorasan Eyalat (Qajar)", ["razavi khorasan", "north khorasan", "south khorasan"]),
    ("Fars Eyalat (Qajar)", ["fars", "bushehr"]),
    ("Kerman & Baluchestan Eyalat (Qajar)", ["kerman", "hormozgan", "sistan"]),
    ("Isfahan Velayat (Qajar)", ["isfahan", "chaharmahal"]),
    ("Tehran & Qazvin Velayat (Qajar)", ["tehran", "alborz", "qazvin", "qom", "markazi", "semnan"]),
    ("Gilan Velayat (Qajar)", ["gilan"]),
    ("Mazandaran & Astarabad Velayat (Qajar)", ["mazandaran", "golestan"]),
    ("Kermanshah & Kurdistan Velayat (Qajar)", ["kermanshah", "kurdistan", "ilam"]),
    ("Arabestan (Khuzestan) & Lorestan (Qajar)", ["khuzestan", "lorestan", "kohgiluyeh"]),
    ("Yazd Velayat (Qajar)", ["yazd"]),
    ("Hamadan & Zanjan Velayat (Qajar)", ["hamadan", "zanjan"]),
  ]
  q_tbl = hcl.HISTORICAL_SUBADMIN_TABLES["QAJAR_IRAN_1868_1910"]
  out = []
  for idx, (nm, kws) in enumerate(specs):
    g = union_gb_kw(arg1_src, "IRN", kws)
    if g is None:
      continue
    pv, sy = None, arg0_yr
    if 1860 <= arg0_yr <= 1920 and nm in q_tbl:
      pv, sy = hcl.interpolate_series(q_tbl[nm], arg0_yr, arg2_max_extrap_years=12)
    out.append({
      "code": f"qajar_{idx:02d}",
      "name": nm,
      "country": "IRN",
      "geom": g,
      "source": "qajar_iran_eyalat_schindler_issawi" if pv is not None else "qajar_iran_eyalat_hgis",
      "source_year": sy or arg0_yr,
      "border_source": "border_pool_reconstructed",
      "z_index": arg2_z_index,
      "population": pv,
    })
  return out


def build_sudan_historical_units (arg0_yr, arg1_src, arg2_z_index=5):
  """Sudan provincial subdivisions for 1830-1940 (Turco-Egyptian, Mahdist, Anglo-Egyptian 6 Northern Provinces)."""
  out = []
  if 1830 <= arg0_yr <= 1870:
    specs = [
      ("Dongola & Berber (Turco-Egyptian Sudan)", ["northern", "river nile"]),
      ("Khartoum & Sennar (Turco-Egyptian Sudan)", ["khartoum", "gezira", "blue nile", "sennar", "white nile"]),
      ("Kordofan (Turco-Egyptian Sudan)", ["north kordofan", "south kordofan", "west kordofan", "abyei"]),
      ("Taka & Suakin (Turco-Egyptian Red Sea)", ["kassala", "gedaref", "red sea"]),
    ]
    for idx, (nm, kws) in enumerate(specs):
      g = union_gb_kw(arg1_src, "SDN", kws)
      if g is not None:
        out.append({
          "code": f"sdn_te_{idx:02d}", "name": nm, "country": "SDN", "geom": g,
          "source": "turco_egyptian_sudan_mudiriyas", "source_year": arg0_yr,
          "border_source": "border_pool_reconstructed", "z_index": arg2_z_index, "population": None,
          "is_survey_border": ("Dongola" in nm or "Kordofan" in nm),
        })
    # Independent Sultanate of Darfur (until 1874) from local Africa Research Files plate
    out += plate_to_units(arg1_src, "africa_ne_1600_funj", arg0_yr, arg3_z_index=arg2_z_index, arg4_country="SDN", arg6_keep_sub=["darfur"])
    return out

  if arg0_yr in (1880, 1890):
    specs = [
      ("Omdurman, Gezira & Sennar (Mahdist State)" if arg0_yr == 1890 else "Khartoum & Blue Nile (Egyptian Sudan)", ["khartoum", "gezira", "blue nile", "sennar", "white nile"]),
      ("Dongola & Berber (Mahdist North)" if arg0_yr == 1890 else "Dongola & Berber (Egyptian Sudan)", ["northern", "river nile"]),
      ("Kordofan (Mahdist State)" if arg0_yr == 1890 else "Kordofan (Egyptian Sudan)", ["north kordofan", "south kordofan", "west kordofan", "abyei"]),
      ("Darfur (Mahdist West)" if arg0_yr == 1890 else "Darfur (Egyptian Sudan)", ["darfur"]),
      ("Kassala & Eastern Sudan (Mahdist / Suakin)" if arg0_yr == 1890 else "Kassala & Suakin (Egyptian Sudan)", ["kassala", "gedaref", "red sea"]),
    ]
    for idx, (nm, kws) in enumerate(specs):
      g = union_gb_kw(arg1_src, "SDN", kws)
      if g is not None:
        out.append({
          "code": f"sdn_mh_{idx:02d}", "name": nm, "country": "SDN", "geom": g,
          "source": "mahdist_turco_egyptian_sudan_hgis", "source_year": arg0_yr,
          "border_source": "border_pool_reconstructed", "z_index": arg2_z_index, "population": None,
          "is_survey_border": ("Dongola" in nm or "Kordofan" in nm or "Darfur" in nm),
        })
    return out

  # 1900..1940: Anglo-Egyptian Sudan 6 Northern Provinces (Darfur restored sultanate 1898-1916, Anglo-Egyptian province 1916+)
  specs_ae = [
    ("Blue Nile", ["gezira", "blue nile", "sennar", "white nile"]),
    ("Sultanate of Darfur (Autonomous)" if arg0_yr <= 1915 else "Darfur", ["darfur"]),
    ("Kassala", ["kassala", "gedaref", "red sea"]),
    ("Khartoum", ["khartoum"]),
    ("Kordofan", ["north kordofan", "south kordofan", "west kordofan", "abyei"]),
    ("Northern", ["northern", "river nile"]),
  ]
  for idx, (nm, kws) in enumerate(specs_ae):
    g = union_gb_kw(arg1_src, "SDN", kws)
    if g is not None:
      pv, sy = (hcl.lookup_sdn_epoch_pop(nm, arg0_yr) if arg0_yr >= 1920 else (None, arg0_yr))
      out.append({
        "code": f"sdn_ae_{idx:02d}",
        "name": nm,
        "country": "SDN",
        "geom": g,
        "source": "anglo_egyptian_sudan_almanac_provinces",
        "source_year": sy or arg0_yr,
        "border_source": "border_pool_reconstructed",
        "z_index": arg2_z_index,
        "population": pv,
        "is_survey_border": (nm in ("Northern", "Kordofan", "Darfur") or "Darfur" in nm),
      })
  return out


def build_interwar_arabia_yemen_mrt (arg0_yr, arg1_src, arg2_z_index=3):
  """Subdivides Saudi Arabia, Yemen, and Mauritania in 1920-1940 into historical regions/protectorates."""
  out = []
  # Saudi Arabia 4 historical regions (Hejaz, Najd & Ha'il, Al-Hasa, Asir & Najran)
  sau_specs = [
    ("Hejaz (Kingdom of Hejaz)" if arg0_yr <= 1925 else "Hejaz Province (Saudi Arabia)", ["makkah", "madinah", "tabuk"]),
    ("Sultanate of Nejd & Ha'il" if arg0_yr <= 1930 else "Najd & Northern Arabia", ["riyadh", "qassim", "hayel", "northern borders", "jawf"]),
    ("Al-Hasa (Eastern Arabia)", ["eastern"]),
    ("Emirate of Asir & Najran" if arg0_yr <= 1930 else "Asir & Najran Province", ["asir", "bahah", "jazan", "najran"]),
  ]
  for idx, (nm, kws) in enumerate(sau_specs):
    g = union_gb_kw(arg1_src, "SAU", kws)
    if g is not None:
      out.append({
        "code": f"sau_iw_{idx:02d}", "name": nm, "country": "SAU", "geom": g,
        "source": "interwar_arabia_historical_regions", "source_year": arg0_yr,
        "border_source": "border_pool_reconstructed", "z_index": arg2_z_index, "population": None,
      })

  # Yemen 3 historical units (Mutawakkilite Kingdom of North Yemen, Western Aden, Eastern Aden / Hadhramaut)
  yem_specs = [
    ("Mutawakkilite Kingdom of Yemen (North Yemen)", ["sana", "amran", "bayda", "hudaydah", "jawf", "mahwit", "dhamar", "hajjah", "ibb", "marib", "raymah", "sadah", "taizz"]),
    ("Aden Colony & Western Aden Protectorate", ["adan", "lahij", "dali", "abyan", "shabwah"]),
    ("Eastern Aden Protectorate (Hadhramaut & Mahra)", ["hadhramaut", "socotra", "mahrah"]),
  ]
  for idx, (nm, kws) in enumerate(yem_specs):
    g = union_gb_kw(arg1_src, "YEM", kws)
    if g is not None:
      out.append({
        "code": f"yem_iw_{idx:02d}", "name": nm, "country": "YEM", "geom": g,
        "source": "interwar_yemen_aden_hgis", "source_year": arg0_yr,
        "border_source": "border_pool_reconstructed", "z_index": arg2_z_index, "population": None,
      })

  # Mauritania AOF 4 historical cercle groups (1920-1940)
  mrt_specs = [
    ("Trarza & Brakna (Western Mauritania AOF)", ["trarza", "brakna", "nouakchott", "inchiri"]),
    ("Gorgol, Assaba & Guidimaka (Southern Mauritania AOF)", ["gorgol", "assaba", "guidimaka"]),
    ("Adrar, Tagant & Tiris (Northern Mauritania AOF)", ["adrar", "tagant", "tiris", "nouadhibou"]),
    ("Hodh (Eastern Mauritania AOF)", ["hodh"]),
  ]
  for idx, (nm, kws) in enumerate(mrt_specs):
    g = union_gb_kw(arg1_src, "MRT", kws)
    if g is not None:
      out.append({
        "code": f"mrt_iw_{idx:02d}", "name": nm, "country": "MRT", "geom": g,
        "source": "aof_mauritania_cercles_hgis", "source_year": arg0_yr,
        "border_source": "border_pool_reconstructed", "z_index": arg2_z_index, "population": None,
        "is_survey_border": ("Adrar" in nm or "Hodh" in nm),
      })

  return out


def build_reconstructed_historical_units (arg0_yr, arg1_src, arg2_iso3_filter=None, arg3_z_index=6):
  """Emits Egypt mudiriyas (1800-1930), Colonial Algeria departments (1860-1940), and Maghreb historical census units."""
  store = arg1_src["census_store"]
  out = []

  # 1. Early Modern & Late Imperial Egypt 3 mudiriya macro-regions (1800-1930, keeping Upper Egypt intact!)
  if 1800 <= arg0_yr <= 1930 and (arg2_iso3_filter is None or "EGY" in arg2_iso3_filter):
    for e_nm in (
      "Cairo, Alexandria & Suez Canal Muhafazas",
      "Lower Egypt (Nile Delta Mudiriyas)",
      "Upper Egypt (Sa'id & Frontier Mudiriyas)",
    ):
      rec = store["hist"].get(e_nm)
      if rec:
        pop_v, src_yr = hcl.interpolate_series(rec["pops"], arg0_yr, arg2_max_extrap_years=15)
        g = safe_geom(shape(rec["geometry"]))
        if pop_v is not None and g is not None:
          out.append({
            "code": f"egy_em_{len(out):02d}",
            "name": clean_latin_name(e_nm),
            "country": "EGY",
            "geom": g,
            "source": "egypt_mudiriyas_1800_1937_censuses",
            "source_year": src_yr or arg0_yr,
            "border_source": "border_pool_reconstructed",
            "z_index": arg3_z_index,
            "population": pop_v,
            "is_survey_border": (arg0_yr >= 1800 and "Upper Egypt" in e_nm),
          })

  # 2. French Algeria 3 Departments (1860-1870)
  if arg0_yr in (1860, 1870) and (arg2_iso3_filter is None or "DZA" in arg2_iso3_filter):
    alg_specs = [
      ("Departement d'Alger", {1857: 902800, 1862: 974500, 1872: 758000}, ["algiers", "alger", "blida", "tipaza", "boumerdes", "tizi ouzou", "bouira", "medea", "chlef", "ain defla", "djelfa", "msila", "laghouat"]),
      ("Departement d'Oran", {1857: 1181500, 1862: 1402000, 1872: 513000}, ["oran", "tlemcen", "ain temouchent", "sidi bel abbes", "mostaganem", "relizane", "mascara", "saida", "naama", "bayadh", "tiaret", "tissemsilt"]),
      ("Departement de Constantine", {1857: 593700, 1862: 622600, 1872: 953000}, ["constantine", "annaba", "skikda", "jijel", "bejaia", "setif", "bordj", "batna", "khenchela", "tebessa", "oum bouaghi", "guelma", "souk ahras", "tarf", "mila", "biskra"]),
    ]
    for idx, (nm, p_series, kws) in enumerate(alg_specs):
      g = union_gb_kw(arg1_src, "DZA", kws)
      pv, sy = hcl.interpolate_series(p_series, arg0_yr, arg2_max_extrap_years=5)
      if g is not None and pv is not None:
        out.append({
          "code": f"dza_em_{idx:02d}",
          "name": nm,
          "country": "DZA",
          "geom": g,
          "source": "recensement_algerie_1857_1872",
          "source_year": sy or arg0_yr,
          "border_source": "border_pool_reconstructed",
          "z_index": arg3_z_index,
          "population": pv,
        })

  # 3. Colonial Algeria 4 space-filling departments (1880-1940)
  if 1880 <= arg0_yr <= 1940 and (arg2_iso3_filter is None or "DZA" in arg2_iso3_filter):
    dz_col_specs = [
      ("Département d'Alger (Central Algeria)", ["algiers", "alger", "blida", "tipaza", "boumerdes", "tizi ouzou", "bouira", "medea", "chlef", "ain defla", "djelfa", "msila"]),
      ("Département d'Oran (Western Algeria)", ["oran", "tlemcen", "ain temouchent", "sidi bel abbes", "mostaganem", "relizane", "mascara", "saida", "naama", "bayadh", "tiaret", "tissemsilt"]),
      ("Département de Constantine (Eastern Algeria)", ["constantine", "annaba", "skikda", "jijel", "bejaia", "setif", "bordj", "batna", "khenchela", "tebessa", "oum bouaghi", "guelma", "souk ahras", "tarf", "mila", "biskra"]),
      ("Territoires du Sud (Algerian Sahara)", ["tamanrasset", "adrar", "bechar", "tindouf", "ouargla", "ghardaia", "oued", "illizi", "laghouat"]),
    ]
    for idx, (dnm, kws) in enumerate(dz_col_specs):
      rec = store["hist"].get(dnm)
      gu = union_gb_kw(arg1_src, "DZA", kws)
      if rec and gu is not None:
        pop_v, src_yr = hcl.interpolate_series(rec["pops"], arg0_yr, arg2_max_extrap_years=12)
        if pop_v is not None:
          out.append({
            "code": f"hist_dza_{idx:02d}",
            "name": clean_latin_name(dnm),
            "country": "DZA",
            "geom": gu,
            "source": "recensement_general_algerie",
            "source_year": src_yr or arg0_yr,
            "border_source": "border_pool_reconstructed",
            "z_index": arg3_z_index,
            "population": pop_v,
          })

  # 4. Morocco / Tunisia / Libya historical census units (1880-1940; Tunisia/Libya skipped when Ottoman Vilayets cover them 1880-1910)
  if 1880 <= arg0_yr <= 1940:
    allowed_hist = {"MAR"} if arg0_yr <= 1910 else {"MAR", "TUN", "LBY"}
    if arg2_iso3_filter is not None:
      allowed_hist = allowed_hist & set(arg2_iso3_filter)
    for nm, rec in store["hist"].items():
      iso3 = rec["iso3"]
      if iso3 not in allowed_hist:
        continue
      pop_v, src_yr = hcl.interpolate_series(rec["pops"], arg0_yr, arg2_max_extrap_years=12)
      if pop_v is None:
        continue
      g = safe_geom(shape(rec["geometry"]))
      if iso3 == "MAR" and arg1_src["adm0"].get("Western Sahara") is not None and g is not None:
        g = safe_geom(g.difference(arg1_src["adm0"]["Western Sahara"]))
      if g is None or g.area < 0.05:
        continue
      disp_nm = clean_latin_name(nm)
      if arg0_yr <= 1911 and "Morocco (French" in disp_nm:
        disp_nm = "Sultanate of Morocco (Alawi Regions)"
      out.append({
        "code": f"hist_{iso3.lower()}_{len(out):02d}",
        "name": disp_nm,
        "country": iso3,
        "geom": g,
        "source": clean_latin_name(rec["source"] or "historical_census_archive").lower().replace(" ", "_"),
        "source_year": src_yr or arg0_yr,
        "border_source": "border_pool_reconstructed",
        "z_index": arg3_z_index - 1,
        "population": pop_v,
      })

  return out


def apply_lineage_adm1 (arg0_iso3, arg1_yr, arg2_src):
  """Reconstructs exact year-Y ADM1 polygons for `arg0_iso3` via `post1950_boundary_lineage.json`."""
  lin_all = arg2_src["lineage"]["territories"]
  gb1 = arg2_src["gb_adm1"].get(arg0_iso3, {})
  store = arg2_src["census_store"]
  if not gb1:
    return []

  def lookup_pop (iso_c, unit_nm, yr_c, extrap_c):
    if iso_c == "SDN":
      return hcl.lookup_sdn_epoch_pop(unit_nm, yr_c)
    return hcl.lookup_adm1_pop(store, iso_c, unit_nm, yr_c, arg4_max_extrap=extrap_c)

  # Algeria pre-1974 (15 wilayas 1962-1973; 4 colonial departments 1950-1961)
  if arg0_iso3 == "DZA" and arg1_yr <= 1961:
    dz_4 = [
      ("Departement d'Alger", 3103205.0 if arg1_yr >= 1951 else 2765898.0, ["algiers", "alger", "blida", "tipaza", "boumerdes", "tizi ouzou", "bouira", "medea", "chlef", "ain defla", "djelfa", "msila"]),
      ("Departement d'Oran", 2178835.0 if arg1_yr >= 1951 else 1990729.0, ["oran", "tlemcen", "ain temouchent", "sidi bel abbes", "mostaganem", "relizane", "mascara", "saida", "naama", "bayadh", "tiaret", "tissemsilt"]),
      ("Departement de Constantine", 3424217.0 if arg1_yr >= 1951 else 3108165.0, ["constantine", "annaba", "skikda", "jijel", "bejaia", "setif", "bordj", "batna", "khenchela", "tebessa", "oum bouaghi", "guelma", "souk ahras", "tarf", "mila", "biskra"]),
      ("Territoires du Sud", 822413.0 if arg1_yr >= 1951 else 816993.0, ["tamanrasset", "adrar", "bechar", "tindouf", "ouargla", "ghardaia", "oued", "illizi", "laghouat"]),
    ]
    out = []
    for i, (nm, pv, kws) in enumerate(dz_4):
      gu = u_union(*[g for gnm, g in gb1.items() if any(k in hcl.norm_key(gnm) for k in kws)])
      if gu is not None:
        out.append({
          "code": f"dza54_{i:02d}", "name": nm, "country": "DZA", "geom": gu,
          "source": "recensement_algerie_1954", "source_year": 1954 if arg1_yr >= 1951 else 1948,
          "border_source": "border_pool_reconstructed", "z_index": 4, "population": pv,
        })
    return out

  if arg0_iso3 == "DZA" and 1962 <= arg1_yr <= 1973:
    dz_15 = {
      "Alger": ["algiers", "alger", "blida", "tipaza", "boumerdes"],
      "Medea": ["medea", "djelfa"],
      "Orleansville": ["chlef", "ain defla"],
      "Tizi-Ouzou": ["tizi ouzou", "bouira"],
      "Batna": ["batna", "biskra", "khenchela", "tebessa", "oum bouaghi"],
      "Bone": ["annaba", "tarf", "guelma", "souk ahras"],
      "Constantine": ["constantine", "mila", "jijel", "skikda"],
      "Setif": ["setif", "bejaia", "bordj", "msila"],
      "Mostaganem": ["mostaganem", "mascara", "relizane"],
      "Oran": ["oran", "sidi bel abbes", "ain temouchent"],
      "Saida": ["saida", "bayadh", "naama"],
      "Tiaret": ["tiaret", "tissemsilt"],
      "Tlemcen": ["tlemcen"],
      "Oasis": ["ouargla", "laghouat", "ghardaia", "oued", "illizi", "tamanrasset"],
      "Saoura": ["bechar", "adrar", "tindouf"],
    }
    out = []
    for i, (nm, kws) in enumerate(dz_15.items()):
      gu = u_union(*[g for gnm, g in gb1.items() if any(k in hcl.norm_key(gnm) for k in kws)])
      if gu is not None:
        pv, sy = lookup_pop("DZA", nm, arg1_yr, 14)
        out.append({
          "code": f"dza62_{i:02d}", "name": nm, "country": "DZA", "geom": gu,
          "source": "census_algeria_1960_1966", "source_year": sy or arg1_yr,
          "border_source": "border_pool_reconstructed", "z_index": 4, "population": pv,
        })
    return out

  if arg0_iso3 == "DZA" and arg1_yr >= 2019:
    dz_new10 = hcl.HISTORICAL_SUBADMIN_TABLES["ALGERIA_2019_NEW_10"]
    parent_deduct = defaultdict(float)
    for pr_c, _g_c in arg2_src["layers"]["dza_58"]:
      nm_c = clean_latin_name(pr_c.get("name") or "")
      nk_c = hcl.norm_key(nm_c)
      if nk_c in dz_new10:
        par_k, ch_pop = dz_new10[nk_c]
        parent_deduct[par_k] += float(ch_pop)
    out = []
    for i, (pr, g) in enumerate(arg2_src["layers"]["dza_58"]):
      nm = clean_latin_name(pr.get("name") or f"Wilaya_{i}")
      nk = hcl.canonical_unit_key("DZA", nm)
      nk_raw = hcl.norm_key(nm)
      if nk_raw in dz_new10:
        pv, sy = float(dz_new10[nk_raw][1]), 2008
      elif nk in dz_new10:
        pv, sy = float(dz_new10[nk][1]), 2008
      else:
        pv, sy = lookup_pop("DZA", nm, arg1_yr, 18)
        if pv is not None and nk in parent_deduct:
          pv = max(1000.0, float(pv) - parent_deduct[nk])
      out.append({
        "code": f"dza58_{i:02d}", "name": nm, "country": "DZA", "geom": g,
        "source": "census_ons_algeria", "source_year": sy or arg1_yr,
        "border_source": "primary_hgis", "z_index": 4, "population": pv,
      })
    return out

  if arg0_iso3 == "IRQ" and arg1_yr >= 2014:
    out = []
    for i, (pr, g) in enumerate(arg2_src["layers"]["irq_19"]):
      nm = clean_latin_name(pr.get("adm1_name") or f"Gov_{i}")
      pv, sy = lookup_pop("IRQ", nm, arg1_yr, 12)
      out.append({
        "code": f"irq19_{i:02d}", "name": nm, "country": "IRQ", "geom": g,
        "source": "census_cso_iraq", "source_year": sy or arg1_yr,
        "border_source": "primary_hgis", "z_index": 4, "population": pv,
      })
    return out

  if arg0_iso3 == "LBY" and arg1_yr <= 1962:
    out = []
    for i, (pr, g) in enumerate(arg2_src["layers"]["lby_3prov"]):
      nm = clean_latin_name(pr.get("name") or f"Prov_{i}")
      pv, sy = lookup_pop("LBY", nm, arg1_yr, 12)
      out.append({
        "code": f"lby3_{i:02d}", "name": nm, "country": "LBY", "geom": g,
        "source": "census_libya_1954", "source_year": sy or arg1_yr,
        "border_source": "primary_hgis", "z_index": 4, "population": pv,
      })
    return out

  t_cfg = lin_all.get(arg0_iso3, {})
  for eg_key, eg in (t_cfg.get("epoch_groups") or {}).items():
    eg_end = 1983 if (arg0_iso3 == "LBY" and eg_key == "1963_1973_ten_muhafazat") else eg["end_year"]
    if eg["start_year"] <= arg1_yr <= eg_end:
      out = []
      claimed = set()
      for i, (grp_nm, members) in enumerate(eg["groups"].items()):
        gs = []
        for m in members:
          mc = clean_latin_name(m)
          if mc in gb1:
            gs.append(gb1[mc])
            claimed.add(mc)
        gu = u_union(*gs)
        if gu is not None:
          pv, sy = lookup_pop(arg0_iso3, grp_nm, arg1_yr, 15)
          if pv is None:
            m_par = re.search(r"\(([^)]+)\)", grp_nm)
            if m_par:
              pv, sy = lookup_pop(arg0_iso3, m_par.group(1), arg1_yr, 15)
          if pv is None and len(members) == 1:
            pv, sy = lookup_pop(arg0_iso3, members[0], arg1_yr, 15)
          out.append({
            "code": f"{arg0_iso3.lower()}_eg_{i:02d}",
            "name": clean_latin_name(grp_nm),
            "country": arg0_iso3,
            "geom": gu,
            "source": f"lineage_{arg0_iso3.lower()}_{eg_key}",
            "source_year": sy or arg1_yr,
            "border_source": "border_pool_reconstructed",
            "z_index": 4,
            "population": pv,
          })
      for nm, g in gb1.items():
        if nm not in claimed:
          pv, sy = lookup_pop(arg0_iso3, nm, arg1_yr, 15)
          out.append({
            "code": f"{arg0_iso3.lower()}_egx_{len(out):02d}",
            "name": clean_latin_name(nm),
            "country": arg0_iso3,
            "geom": g,
            "source": f"lineage_{arg0_iso3.lower()}_{eg_key}",
            "source_year": sy or arg1_yr,
            "border_source": "border_pool_reconstructed",
            "z_index": 4,
            "population": pv,
          })
      return out

  splits = list(t_cfg.get("splits") or [])
  if arg0_iso3 in ("EGY", "SYR", "JOR", "LBN"):
    splits = list((lin_all.get("LEVANT_EGY_ISR_PSE_JOR_SYR_LBN") or {}).get(f"{arg0_iso3}_splits") or [])
    if arg0_iso3 == "EGY":
      splits.extend([
        {"child": "Kafr el-Sheikh Governorate", "parent": "Gharbiyya Governorate", "split_year": 1949},
        {"child": "Ismailia Governorate", "parent": "Sharqiyya Governorate", "split_year": 1960},
      ])
  elif arg0_iso3 == "OMN":
    splits = list((lin_all.get("GULF_SAU_OMN_ARE_BHR_QAT_KWT") or {}).get("OMN_splits_from_11_to_7") or [])

  parent_of = {}
  for sp in splits:
    if int(sp["split_year"]) > arg1_yr:
      parent_of[clean_latin_name(sp["child"])] = clean_latin_name(sp["parent"])
  for tm in (t_cfg.get("temporary_mergers") or []):
    if int(tm["start_year"]) <= arg1_yr <= int(tm["end_year"]):
      parent_of[clean_latin_name(tm["province"])] = clean_latin_name(tm["merged_into"])

  def resolve_root (nm):
    seen = set()
    cur = nm
    while cur in parent_of and cur not in seen:
      seen.add(cur)
      cur = parent_of[cur]
    return cur

  groups = defaultdict(list)
  for nm, g in gb1.items():
    groups[resolve_root(nm)].append(g)

  yem_s = set(clean_latin_name(x) for x in ((lin_all.get("YEM") or {}).get("pre_1990_sovereignty_partition") or {}).get("south_yemen_pdry", []))
  extrap_win = 18 if arg0_iso3 in ("DZA", "LBY", "MRT") else 12

  out = []
  for i, (nm, gs) in enumerate(sorted(groups.items())):
    gu = u_union(*gs)
    if gu is None:
      continue
    ctag = arg0_iso3
    if arg0_iso3 == "YEM" and arg1_yr < 1990:
      ctag = "YEM_S" if nm in yem_s else "YEM_N"
    lookup_nm = nm
    if arg0_iso3 == "OMN" and arg1_yr < 2011:
      if nm == "Al Batinah South":
        lookup_nm = "Al Batinah"
      elif nm == "Ash Sharqiyah South":
        lookup_nm = "Ash Sharqiyah"
    pv, sy = lookup_pop(arg0_iso3, lookup_nm, arg1_yr, extrap_win)
    # Disambiguate colliding ADM1 names across HANDBOOK countries (e.g. Adrar in DZA & MRT, Red Sea in EGY & SDN, Northern in ISR & SDN)
    disp_nm = clean_latin_name(lookup_nm)
    if arg0_iso3 == "MRT" and disp_nm == "Adrar":
      disp_nm = "Adrar (Mauritania)"
    elif arg0_iso3 == "SDN" and disp_nm in ("Northern", "Red Sea"):
      disp_nm = f"{disp_nm} (Sudan)"
    elif arg0_iso3 == "LBN" and disp_nm in ("North", "South"):
      disp_nm = f"{disp_nm} Lebanon"
    out.append({
      "code": f"{ctag.lower()}_l_{i:03d}",
      "name": disp_nm,
      "country": ctag,
      "geom": gu,
      "source": f"census_{arg0_iso3.lower()}_adm1",
      "source_year": sy or arg1_yr,
      "border_source": "primary_hgis",
      "z_index": 4,
      "population": pv,
    })
  return out


def build_epoch_units (arg0_yr, arg1_src):
  """Assembles strictly contemporaneous, non-anachronistic HGIS & plate-traced units for `arg0_yr`."""
  L = arg1_src["layers"]
  store = arg1_src["census_store"]

  # 1. BRONZE & EARLY IRON AGE CONTINUOUS HORIZON (-3000..-700: ALL 24 CENTURIES!)
  if arg0_yr <= -700:
    units = load_defacto_z1(arg0_yr, arg1_src)
    bc_pad = 80 if arg0_yr <= -1000 else 40
    units += features_to_units(
      L["ohm_bc"], "ohm_bc", ["name"], "ohm_ancient_bc", arg0_yr, 2, "ANCIENT",
      arg7_yr_filter=arg0_yr, arg8_pad=bc_pad, arg13_drop_sub=["indus valley", "kulli", "massylii"],
    )
    if arg0_yr <= -1900:
      units += features_to_units(L["hw_sumer"], "sumer", ["Name", "NAME"], "harvard_worldmap_sumerians", arg0_yr, 3, "MESOP")
    if -2200 <= arg0_yr <= -1200:
      units += features_to_units(L["hw_babyl"], "babyl", ["Name", "NAME"], "harvard_worldmap_babylonia", arg0_yr, 3, "MESOP")
      units += features_to_units(L["hw_hitt"], "hitt", ["Name", "NAME"], "harvard_worldmap_hittites", arg0_yr, 3, "ANATOLIA")
    if -1000 <= arg0_yr <= -700:
      # Trim Harvard Jason Ur Neo-Assyrian straight 34.33N Syrian Desert clip line to curved Euphrates/Palmyra frontier
      from shapely.geometry import Polygon as _Poly
      assyr_curve = _Poly([
        (33.0, 41.0), (50.0, 41.0), (50.0, 29.0),
        (43.0, 29.0), (41.2, 33.4), (40.2, 34.1), (39.3, 34.6),
        (38.4, 34.9), (37.2, 34.4), (35.5, 33.5), (33.0, 33.0),
      ])
      ur_curved = [(pr, safe_geom(g.intersection(assyr_curve))) for pr, g in L["ur_assyr"]]
      ur_curved = [(pr, g) for pr, g in ur_curved if g is not None and g.area > 0.1]
      units += features_to_units(ur_curved, "assyr", ["Name", "NAME", "Empire"], "harvard_neo_assyria", arg0_yr, 3, "ASSYRIA", arg12_explicit_name="Neo-Assyrian Empire")
    # Continuous Pharaonic Egyptian Nomes (7 contiguous Upper Egypt reaches z=4 + Lower Egypt nomes z=5)
    units += build_upper_egypt_nome_reaches(arg1_src, arg0_yr, arg2_z_index=4, arg3_country="EGYPT")
    units += plate_to_units(arg1_src, "egypt_lower_nomes", arg0_yr, arg3_z_index=5, arg4_country="EGYPT")
    return units

  # 2. ACHAEMENID / MEDIAN SATRAPIES (-600..-400)
  if -600 <= arg0_yr <= -400:
    units = load_defacto_z1(arg0_yr, arg1_src)
    # Tighten ohm_bc pad=40 (drops anachronistic Massylii in -500); in -400 clip Massylii to curved Tell Atlas ridge
    bc_feats = []
    from shapely.geometry import Polygon as _Poly
    atlas_ridge = _Poly([
      (4.5, 33.0), (10.5, 33.0), (10.5, 35.8),
      (9.3, 36.1), (8.2, 36.45), (7.1, 36.2), (6.1, 35.9), (4.5, 35.5),
    ])
    for pr, g in L["ohm_bc"]:
      nm_b = clean_latin_name(pr.get("name") or "")
      if "massylii" in nm_b.lower():
        g = safe_geom(g.intersection(atlas_ridge))
        if g is None or g.area < 0.1:
          continue
      bc_feats.append((pr, g))
    units += features_to_units(
      bc_feats, "ohm_bc", ["name"], "ohm_ancient_bc", arg0_yr, 2, "ANCIENT",
      arg7_yr_filter=arg0_yr, arg8_pad=40, arg13_drop_sub=["indus valley", "kulli"],
    )
    # Merge Kiepert Bithynia + Phrygia into Hellespontine Phrygia & Bithynia (eliminates 34px straight cut!)
    sat_cleaned = []
    bith_phryg = []
    for pr, g in L["kiepert_sat"]:
      nm_s = clean_latin_name(pr.get("Name") or pr.get("Persia_satrapy") or "")
      nl = nm_s.lower()
      if nl in ("egyptus", "aegyptus", "thebais"):
        continue
      if nl in ("bithynia", "phrygia"):
        bith_phryg.append(g)
      else:
        sat_cleaned.append((pr, g))
    units += features_to_units(sat_cleaned, "satr", ["Name", "Persia_satrapy"], "tufts_kiepert_achaemenid_satrapies", arg0_yr, 3, "ACHAEMENID")
    if bith_phryg:
      bp_g = u_union(*bith_phryg)
      if bp_g is not None:
        units.append({
          "code": "satr_bith_phryg", "name": "Phrygia & Bithynia (Hellespontine Satrapy)",
          "country": "ACHAEMENID", "geom": bp_g, "source": "tufts_kiepert_achaemenid_satrapies",
          "source_year": arg0_yr, "border_source": "primary_hgis", "z_index": 3, "population": None,
        })
    units += build_upper_egypt_nome_reaches(arg1_src, arg0_yr, arg2_z_index=4, arg3_country="EGYPT")
    units += plate_to_units(arg1_src, "egypt_lower_nomes", arg0_yr, arg3_z_index=5, arg4_country="EGYPT")
    return units

  # 3. HELLENISTIC / SELEUCID SATRAPIES & PTOLEMAIC NOMES (-300..-100)
  if -300 <= arg0_yr <= -100:
    units = load_defacto_z1(arg0_yr, arg1_src)
    # Exclude Egyptian Thebais/Aegyptus (eliminates 25-26px cut!) and anachronistic Caesariensis (< 42 CE)
    units += features_to_units(
      L["kiepert_all"], "cls_reg", ["Name"], "tufts_kiepert_atlas_antiquus", arg0_yr, 2, "HELLENISTIC",
      arg13_drop_sub=["thebais", "aegyptus", "egyptus", "caesariensis", "bithynia", "phrygia", "iberi"],
    )
    units += features_to_units(L["ohm_class"], "ohm_cl", ["name"], "ohm_classical_polities", arg0_yr, 2, "HELLENISTIC", arg7_yr_filter=arg0_yr, arg8_pad=40)
    units += features_to_units(L["hellenistic"], "hell", ["KINGDOM_NAME"], "harvard_cga_hellenistic", arg0_yr, 3, "HELLENISTIC")
    # Auditor-PASSed Tier-2 SVG Seleucid Satrapies & Anatolian/Iranian Kingdoms (z=4)
    sel_units = plate_to_units(arg1_src, "seleucid_200bc", arg0_yr, arg3_z_index=4, arg4_country="HELLENISTIC")
    if arg0_yr == -300:
      # Kingdom of Pergamon was not founded until 281 BCE: merge into Western Anatolian Diadochi Phrygia & Mysia
      perg_gs = [u["geom"] for u in sel_units if u["name"] in ("Kingdom of Pergamon", "Seleucid Phrygia & Pamphylia")]
      sel_units = [u for u in sel_units if u["name"] not in ("Kingdom of Pergamon", "Seleucid Phrygia & Pamphylia")]
      if perg_gs:
        sel_units.append({
          "code": "pl_sel_diad_w", "name": "Phrygia, Mysia & Pamphylia (Diadochi)",
          "country": "HELLENISTIC", "geom": u_union(*perg_gs), "source": "plate_seleucid_200bc",
          "source_year": -300, "border_source": "plate_traced", "plate_source_id": "seleucid_200bc",
          "z_index": 4, "population": None, "is_island": False,
        })
    elif arg0_yr == -200:
      # Follow natural Hermus/Gediz river meander so the gentle SVG arch does not quantise onto 1 flat 5-arcmin pixel row
      from shapely.geometry import Polygon as _Poly
      hermus_north = _Poly([
        (25.5, 41.2), (31.0, 41.2), (31.0, 38.75),
        (29.8, 38.68), (29.1, 38.80), (28.4, 38.50), (27.8, 38.34), (27.1, 38.72), (25.5, 38.55),
      ])
      for u in sel_units:
        if u["name"] == "Kingdom of Pergamon":
          ug = safe_geom(u["geom"].intersection(hermus_north))
          if ug is not None:
            u["geom"] = ug
        elif u["name"] == "Seleucid Phrygia & Pamphylia":
          u["geom"] = safe_geom(u["geom"].union(u["geom"].buffer(0.24).difference(hermus_north).intersection(box(26.7, 38.1, 30.2, 38.9))))
    units += sel_units
    # Subdivide Seleucid Mesopotamia/Commagene/Media using Kiepert satrapies clipped strictly inside that polygon (z=5)
    mesop_g = u_union(*[u["geom"] for u in sel_units if "mesopotamia" in u["name"].lower()])
    if mesop_g is not None:
      for k_nm in ("Mesopotamia", "Assyria", "Babylonia", "Media"):
        k_gs = [g for pr, g in L["kiepert_all"] if clean_latin_name(pr.get("Name") or "").lower() == k_nm.lower()]
        if k_gs:
          inter = safe_geom(u_union(*k_gs).intersection(mesop_g))
          if inter is not None and inter.area > 0.2:
            units.append({
              "code": f"sel_sub_{k_nm.lower()}", "name": f"Seleucid {k_nm}",
              "country": "HELLENISTIC", "geom": inter, "source": "tufts_kiepert_seleucid_satrapies",
              "source_year": arg0_yr, "border_source": "primary_hgis", "z_index": 5, "population": None,
            })
    # Ptolemaic Egyptian Nomes (7 contiguous Upper Egypt reaches z=5 + Lower Egypt nomes z=6)
    units += build_upper_egypt_nome_reaches(arg1_src, arg0_yr, arg2_z_index=5, arg3_country="PTOLEMAIC")
    units += plate_to_units(arg1_src, "egypt_lower_nomes", arg0_yr, arg3_z_index=6, arg4_country="PTOLEMAIC")
    if arg0_yr == -100:
      units += features_to_units(
        L["ohm_roman"], "ohm_rm", ["name"], "ohm_roman_provinces", arg0_yr, 6, "ROMAN",
        arg7_yr_filter=arg0_yr, arg8_pad=50, arg13_drop_sub=["caesariensis", "egypt"],
      )
      # Roman Province of Asia (bequeathed 133 BCE by Attalus III of Pergamon -> supersedes 200 BCE Pergamon!)
      asia_100 = [(pr, g) for pr, g in L["awmc_14"] if clean_latin_name(pr.get("inferred_province") or pr.get("Name") or "").lower() == "asia"]
      units += features_to_units(asia_100, "rm_asia100", ["inferred_province", "Name"], "awmc_roman_provinces_ce14", -100, 6, "ROMAN", arg12_explicit_name="Roman Province of Asia")
    return units

  # 4. ROMAN & LATE ANTIQUE PROVINCES (0..600 CE): Kiepert permitted strictly <= 600 CE!
  if 0 <= arg0_yr <= 600:
    units = load_defacto_z1(arg0_yr, arg1_src)
    limes_clip = get_roman_saharan_limes_clip()
    drop_k = ["thebais", "egyptus", "aegyptus", "iberi", "tingitana", "arabia patraea"]
    if arg0_yr < 42:
      drop_k.append("caesariensis")
    if arg0_yr in (100, 200):
      drop_k.extend(["mesopotamia", "assyria"])
    from shapely.geometry import Polygon as _Poly
    taurus_n = _Poly([
      (38.0, 42.0), (47.0, 42.0), (47.0, 36.6),
      (42.5, 37.15), (41.4, 37.48), (40.3, 37.22), (38.0, 37.5),
    ])
    kiep_clean = []
    for pr, g in L["kiepert_all"]:
      knm = clean_latin_name(pr.get("Name") or "")
      kl = knm.lower()
      if kl == "assyria":
        g = safe_geom(g.intersection(box(38.0, 32.5, 48.0, 39.0)))
        if g is None or g.area < 0.1:
          continue
      elif kl == "amenia":
        pr = dict(pr)
        pr["Name"] = "Armenia"
        g = safe_geom(g.intersection(taurus_n))
        if g is None or g.area < 0.1:
          continue
      kiep_clean.append((pr, g))
    units += features_to_units(kiep_clean, "cls_reg", ["Name"], "tufts_kiepert_atlas_antiquus", arg0_yr, 2, "CLASSICAL", arg13_drop_sub=drop_k)

    def clip_limes (feats):
      res = []
      for pr, g in feats:
        gc = safe_geom(g.intersection(limes_clip))
        if gc is not None and gc.area > 0.01:
          res.append((pr, gc))
      return res

    if arg0_yr == 0:
      units += features_to_units(clip_limes(L["awmc_14"]), "awmc14", ["inferred_province", "Name", "name", "id"], "awmc_roman_provinces_ce14", 14, 3, "ROMAN", arg13_drop_sub=["caesariensis"])
      units += features_to_units(L["ohm_roman"], "ohm_rm", ["name"], "ohm_roman_provinces", 0, 4, "ROMAN", arg7_yr_filter=0, arg8_pad=30, arg13_drop_sub=["caesariensis", "province of egypt"])
    elif arg0_yr in (100, 200):
      units += features_to_units(clip_limes(L["barrington_117"]), "bar117", ["Roman_Province"], "barrington_map100_ce117", 117, 3, "ROMAN")
      sinjar_n = _Poly([
        (38.0, 42.5), (48.0, 42.5), (48.0, 34.6),
        (42.9, 34.95), (41.9, 35.38), (41.0, 35.02), (38.0, 35.1),
      ])
      d117_clean = []
      for pr, g in clip_limes(L["darmc_117"]):
        pnm = clean_latin_name(pr.get("PROV_NAME") or pr.get("DIOCESE") or "").lower()
        if "armenia and mesopotamia" in pnm:
          g = safe_geom(g.intersection(sinjar_n))
        if g is not None and g.area > 0.01:
          d117_clean.append((pr, g))
      units += features_to_units(d117_clean, "darmc117", ["PROV_NAME", "DIOCESE"], "harvard_darmc_roman_ce117", 117, 3, "ROMAN")
      if arg0_yr == 200:
        units += features_to_units(clip_limes(L["awmc_200"]), "awmc200", ["inferred_province", "Name", "name", "id"], "awmc_roman_severan_ce200", 200, 4, "ROMAN")
    elif arg0_yr == 300:
      units += features_to_units(clip_limes(L["darmc_303"]), "darmc303", ["PROV_NAME", "DIOCESE"], "harvard_darmc_diocletian_ce303", 303, 3, "ROMAN")
    elif arg0_yr == 400:
      units += features_to_units(clip_limes(L["nd_400"]), "nd400", ["Name", "diocese"], "awmc_notitia_dignitatum_ce400", 400, 3, "ROMAN")
    else:  # 500, 600
      units += features_to_units(clip_limes(L["nd_400"]), "nd400", ["Name", "diocese"], "awmc_notitia_dignitatum_ce400", 400, 3, "BYZANTINE")
      # Trim DARMC 500 schematic desert bars in Thebais to curved Nile Valley & Wadi Hammamat contour
      egy_clip = get_egypt_inhabited_nile_clip()
      theb_north = _Poly([
        (25.0, 33.0), (37.0, 33.0), (37.0, 26.2),
        (33.2, 26.52), (32.2, 26.78), (31.4, 26.95), (30.5, 27.18), (29.2, 26.88), (25.0, 27.0),
      ])
      d500_limes = clip_limes(L["darmc_500"])
      theb_u = u_union(*[
        safe_geom(g.intersection(egy_clip)) for pr, g in d500_limes
        if "thebais" in clean_latin_name(pr.get("PROV_NAME") or pr.get("DIOCESE") or "").lower()
      ])
      d500_clean = []
      for pr, g in d500_limes:
        pnm = clean_latin_name(pr.get("PROV_NAME") or pr.get("DIOCESE") or "").lower()
        if "thebais engista" in pnm and theb_u is not None:
          g = safe_geom(theb_u.intersection(theb_north))
        elif "thebais ano" in pnm and theb_u is not None:
          g = safe_geom(theb_u.difference(theb_north))
        elif "thebais" in pnm or "arkadia" in pnm:
          g = safe_geom(g.intersection(egy_clip))
        if g is None or g.area < 0.05:
          continue
        d500_clean.append((pr, g))
      units += features_to_units(d500_clean, "darmc500", ["PROV_NAME", "DIOCESE"], "harvard_darmc_hierokles_ce500", 500, 4, "BYZANTINE")
      if arg0_yr == 600:
        units += features_to_units(clip_limes(L["byz_555"]), "byz555", ["Name"], "worldmap_byzantine_ce555", 555, 2, "BYZANTINE", arg12_explicit_name="Byzantine Empire")
        units += features_to_units(L["ohm_roman"], "ohm_rm", ["name"], "ohm_byzantine_provinces", 600, 4, "BYZANTINE", arg7_yr_filter=600, arg8_pad=25, arg13_drop_sub=["province of egypt"])
    return units

  # 5. EARLY ISLAMIC CALIPHATES, BYZANTINE THEMES & SYRIAN JUNDS (700..1200 CE) — ZERO Kiepert!
  if 700 <= arg0_yr <= 1200:
    units = load_defacto_z1(arg0_yr, arg1_src)
    drop_med = []
    if arg0_yr >= 1000:
      drop_med.append("abbasid caliphate")
    if arg0_yr >= 1200:
      drop_med.extend(["seljuk empire", "fatimid"])
    units += features_to_units(L["ohm_med"], "ohm_md", ["name"], "ohm_mediaeval_polities", arg0_yr, 2, "MEDIAEVAL", arg7_yr_filter=arg0_yr, arg8_pad=10, arg13_drop_sub=drop_med)
    svea_f = arg1_src["svea_med"].get(arg0_yr, [])
    if arg0_yr == 700:
      from shapely.geometry import Polygon as _Poly
      aksum_700 = _Poly([
        (33.5, 21.0), (44.0, 21.0), (44.0, 10.5),
        (39.0, 10.5), (37.8, 13.5), (37.3, 17.02), (36.3, 17.52),
        (35.4, 17.05), (34.4, 17.8), (33.5, 18.5),
      ])
      svea_f = [
        (pr, safe_geom(g.intersection(aksum_700)) if "aksum" in str(pr.get("name") or "").lower() else (safe_geom(g.difference(aksum_700)) if "alodia" in str(pr.get("name") or "").lower() else g))
        for pr, g in svea_f
      ]
      svea_f = [(pr, g) for pr, g in svea_f if g is not None and g.area > 0.01]
    if arg0_yr == 1000:
      from shapely.geometry import Polygon as _Poly
      tur_abdin_n = _Poly([
        (38.0, 40.0), (43.5, 40.0), (43.5, 36.6),
        (41.4, 36.78), (40.5, 37.02), (39.6, 36.75), (38.0, 36.9),
      ])
      mh_u = u_union(*[g for pr, g in svea_f if any(k in str(pr.get("name") or "").lower() for k in ("marwanid", "hamdanid"))])
      svea_adj = []
      for pr, g in svea_f:
        snl = str(pr.get("name") or "").lower()
        if "marwanid" in snl and mh_u is not None:
          g = safe_geom(mh_u.intersection(tur_abdin_n))
        elif "hamdanid" in snl and mh_u is not None:
          g = safe_geom(mh_u.difference(tur_abdin_n))
        if g is not None and g.area > 0.01:
          svea_adj.append((pr, g))
      svea_f = svea_adj
    units += features_to_units(svea_f, f"svea{arg0_yr}", ["name"], f"svea_detailed_borders_{arg0_yr}", arg0_yr, 3, "MEDIAEVAL")
    eur_key = {700: "eur_700", 800: "eur_700", 900: "eur_900", 1000: "eur_1000", 1100: "eur_1100", 1200: "eur_1100"}[arg0_yr]
    # Filter BOTH eastern (50.7E) AND southern (19.8N) Euratlas canvas edges to eliminate 19.67N frame-cut artifacts!
    eur_clean = [(pr, g) for pr, g in L[eur_key] if g.bounds[2] < 50.7 and g.bounds[1] > 19.8]
    eur_drop = ["roman empire", "fatimid"] if arg0_yr >= 1200 else (["roman empire"] if arg0_yr >= 1100 else [])
    units += features_to_units(eur_clean, f"eur{arg0_yr}", ["SHORT_NAME", "LONG_NAME"], f"euratlas_{eur_key}", arg0_yr, 3, "MEDIAEVAL", arg13_drop_sub=eur_drop)
    # Multi-province historical Caliphate/Iran/Iraq/Egypt/Maghreb divisions (z=4)
    units += build_caliphate_provinces_700_1200(arg0_yr, arg1_src)
    # Bilad al-Sham Junds (700..1000, z=5) — curve eastern Palmyrene desert step so Hims|Dimashq reflects Palmyra watershed!
    if arg0_yr <= 1000:
      from shapely.geometry import Polygon as _Poly
      hims_n = _Poly([
        (35.0, 38.0), (41.0, 38.0), (41.0, 34.8),
        (38.6, 34.58), (37.8, 34.48), (37.1, 34.25), (36.4, 34.42), (35.0, 34.4),
      ])
      jund_u = plate_to_units(arg1_src, "syria_junds_9c", arg0_yr, arg3_z_index=5, arg4_country="CALIPHATE")
      hd_u = u_union(*[u["geom"] for u in jund_u if "hims" in u["name"].lower() or "dimashq" in u["name"].lower()])
      if hd_u is not None:
        for ju in jund_u:
          if "hims" in ju["name"].lower():
            ju["geom"] = safe_geom(hd_u.intersection(hims_n))
          elif "dimashq" in ju["name"].lower():
            ju["geom"] = safe_geom(hd_u.difference(hims_n))
      units += jund_u
    # Byzantine Anatolian Themes (700..900 -> 780 plate; 1000 -> 1025 full plate; 1100 -> Komnenian coastal themes)
    if arg0_yr <= 900:
      units += plate_to_units(arg1_src, "byzantine_anatolia_780", arg0_yr, arg3_z_index=5, arg4_country="BYZANTINE")
    elif arg0_yr == 1000:
      units += plate_to_units(arg1_src, "byzantine_themes_1025", arg0_yr, arg3_z_index=5, arg4_country="BYZANTINE")
    elif arg0_yr == 1100:
      komn_keep = ["thrace", "macedonia", "optimatoi", "opsikion", "thrakesion", "samos", "aigaion", "kibyrrhaiotai", "paphlagonia", "chaldia", "kypros"]
      units += plate_to_units(arg1_src, "byzantine_themes_1025", arg0_yr, arg3_z_index=5, arg4_country="BYZANTINE", arg6_keep_sub=komn_keep)
    # Mediaeval Christian Nubia across ALL 700..1200 from local Africa Research Files plate (replaces boxy Euratlas Makuria!)
    units += plate_to_units(arg1_src, "africa_ne_1250_1517", arg0_yr, arg3_z_index=5, arg4_country="NUBIA", arg6_keep_sub=["maris", "makuria", "alodia"])
    # Strictly contemporaneous Levantine Crusader States (NO post-1204 Latin Empire, Nicaea, or Trebizond!)
    if arg0_yr == 1100:
      from shapely.geometry import Polygon as _Poly
      taurus_ed = _Poly([
        (35.5, 35.5), (41.0, 35.5), (41.0, 37.65),
        (39.0, 37.72), (38.1, 38.04), (37.3, 37.82), (36.5, 37.98), (35.5, 37.8),
      ])
      crus_1100 = []
      for pr, g in L["darmc_crus"]:
        cnm = str(pr.get("Name") or pr.get("NAME") or "").lower()
        if any(k in cnm for k in ("edessa", "antioch", "jerusalem")):
          if "edessa" in cnm:
            g = safe_geom(g.intersection(taurus_ed))
          if g is not None and g.area > 0.01:
            crus_1100.append((pr, g))
      units += features_to_units(crus_1100, "crus", ["Name", "NAME"], "harvard_darmc_crusader_states", 1100, 6, "CRUSADER")
    elif arg0_yr == 1200:
      crus_1200 = []
      for pr, g in L["darmc_crus"]:
        cnm = str(pr.get("Name") or pr.get("NAME") or "").lower()
        if any(k in cnm for k in ("antioch", "tripolis", "jerusalem", "armenia")):
          pr2 = dict(pr)
          if "tripolis" in cnm:
            pr2["Name"] = "County of Tripoli"
          crus_1200.append((pr2, g))
      units += features_to_units(crus_1200, "crus", ["Name", "NAME"], "harvard_darmc_crusader_states", 1200, 6, "CRUSADER")
    return units

  # 6. MAMLUK NIYABAT, ANATOLIAN BEYLIKS, ILKHANID/POST-ILKHANID & NUBIA (1300..1500)
  if 1300 <= arg0_yr <= 1500:
    units = load_defacto_z1(arg0_yr, arg1_src)
    units += features_to_units(L["ohm_med"], "ohm_md", ["name"], "ohm_mediaeval_polities", arg0_yr, 2, "MEDIAEVAL", arg7_yr_filter=arg0_yr, arg8_pad=15)
    if arg0_yr in (1300, 1400):
      units += features_to_units(arg1_src["svea_med"].get(arg0_yr, []), f"svea{arg0_yr}", ["name"], f"svea_detailed_borders_{arg0_yr}", arg0_yr, 3, "MEDIAEVAL")
    eur_key = "eur_1300" if arg0_yr <= 1400 else "eur_1500"
    eur_clean = [(pr, g) for pr, g in L[eur_key] if g.bounds[2] < 50.7 and g.bounds[1] > 19.8]
    units += features_to_units(eur_clean, f"eur{arg0_yr}", ["SHORT_NAME", "LONG_NAME"], f"euratlas_{eur_key}", arg0_yr, 3, "MEDIAEVAL")
    # Eastern Iran / Maghreb / Iraq provincial base at z=3 (overlaid by traced Ilkhanate & Mamluk plates!)
    cal_base = build_caliphate_provinces_700_1200(arg0_yr, arg1_src)
    units += [{**u, "z_index": 3} for u in cal_base if not any(k in u["name"].lower() for k in ("egypt",))]
    if arg0_yr in (1300, 1400):
      from shapely.geometry import Polygon as _Poly
      bey_u = plate_to_units(
        arg1_src, "anatolian_beyliks_1300", arg0_yr, arg3_z_index=4, arg4_country="ANATOLIA",
        arg5_drop_sub=["mamluk sultanate", "kingdom of cyprus", "ilkhanate"],
        arg7_rename={"Anatolian Turkmen Beyliks (Unconsolidated)": "Western Anatolian March Beyliks"},
      )
      devrez_n = _Poly([
        (32.5, 42.5), (36.0, 42.5), (36.0, 40.3),
        (35.0, 40.52), (34.2, 40.72), (33.4, 40.48), (32.5, 40.6),
      ])
      wm_rum = u_union(*[u["geom"] for u in bey_u if u["name"] in ("Western Anatolian March Beyliks", "Sultanate of Rum (Seljuk)")])
      if wm_rum is not None:
        for bu in bey_u:
          if bu["name"] == "Western Anatolian March Beyliks":
            gc = safe_geom(bu["geom"].union(wm_rum.intersection(devrez_n).intersection(box(32.9, 40.3, 35.3, 40.9))))
            gc = safe_geom(gc.intersection(devrez_n.union(box(25.0, 35.0, 33.1, 42.5)).union(box(25.0, 35.0, 36.0, 40.35))))
            if gc is not None:
              bu["geom"] = gc
          elif bu["name"] == "Sultanate of Rum (Seljuk)":
            gc = safe_geom(bu["geom"].difference(devrez_n.intersection(box(32.9, 40.3, 35.3, 40.9))))
            if gc is not None:
              bu["geom"] = gc
      units += bey_u
      units += plate_to_units(arg1_src, "ilkhanate_breakup_1337", arg0_yr, arg3_z_index=4, arg4_country="ILKHANATE")
    else:  # 1500: Early Ottoman Anatolian core eyalets (Bayezid II) + Aq Qoyunlu / Safavid transition
      ott_1500_keep = ["rumelia", "anadolu", "karaman", "rum (sivas)", "trabzon", "archipelago"]
      units += plate_to_units(arg1_src, "ottoman_eyalets_1609", 1500, arg3_z_index=4, arg4_country="OTTOMAN", arg6_keep_sub=ott_1500_keep)
    # Nubia from local Africa Research Files plate (z=4, strictly Nubian polities only!)
    units += plate_to_units(arg1_src, "africa_ne_1250_1517", arg0_yr, arg3_z_index=4, arg4_country="NUBIA", arg6_keep_sub=["maris", "makuria", "alodia"])
    # Mamluk Niyabat & Syrian/Egyptian/Hejaz provinces (z=5; curved Egyptian Nile a'mal & Tabuk frontier!)
    mam_units = plate_to_units(arg1_src, "mamluk_1315_provinces", arg0_yr, arg3_z_index=5, arg4_country="MAMLUK", arg5_drop_sub=["makuria", "alodia", "banu kanz"])
    units += curve_mamluk_egypt_units(mam_units)
    return units

  # 7. EARLY MODERN OTTOMAN EYALETS, SAFAVID/QAJAR IRAN, FUNJ/DARFUR & ALGERIA (1600..1860)
  if 1600 <= arg0_yr <= 1860:
    from shapely.geometry import Polygon as _Poly
    units = load_defacto_z1(arg0_yr, arg1_src)
    ott_north_curve = _Poly([
      (-15.0, 48.0), (65.0, 48.0), (65.0, 22.5),
      (36.0, 22.7), (34.8, 23.15), (33.5, 23.45), (31.0, 23.2), (-15.0, 23.0),
    ])
    for key, tag in (("ohm_ott", "OTT"), ("ohm_iran", "IRN"), ("ohm_mag", "MAG"), ("ohm_arab", "ARA")):
      feats_k = L[key]
      if key == "ohm_ott":
        # Ottoman Lower Nubia & Suakin owned by local africa_ne_1600_funj plate; use curved Nubian desert line!
        feats_k = [(pr, safe_geom(g.intersection(ott_north_curve))) for pr, g in feats_k]
        feats_k = [(pr, g) for pr, g in feats_k if g is not None and g.area > 0.05]
      drop_k = ["turco-egyptian sudan"] if (key == "ohm_mag" and arg0_yr <= 1820) else None
      units += features_to_units(feats_k, f"ohm_{tag.lower()}", ["name"], f"ohm_polities_{tag.lower()}", arg0_yr, 2, tag, arg7_yr_filter=arg0_yr, arg8_pad=10, arg13_drop_sub=drop_k)
    if arg0_yr >= 1850:
      units += features_to_units(L["ohm_1850"], "ohm50", ["name"], "ohm_mena_polities", 1850, 2, "EMOD", arg7_yr_filter=arg0_yr, arg8_pad=20)
    # Iran: Safavid Mamalek & Velayats (1600-1790, excl. AFG) -> Qajar 12 Eyalat (1800-1860)
    if arg0_yr <= 1790:
      units += plate_to_units(arg1_src, "safavid_iran_1660", arg0_yr, arg3_z_index=4, arg4_country="SAFAVID")
    else:
      units += build_qajar_iran_units(arg0_yr, arg1_src, arg2_z_index=4)
    # Sudan & Nubia: Funj/Darfur/Taqali/Habesh/Berberistan (1600-1820) -> Turco-Egyptian Sudan + Darfur (1830-1860)
    if arg0_yr <= 1820:
      taq_n = _Poly([
        (27.0, 16.0), (33.0, 16.0), (33.0, 11.4),
        (30.8, 11.55), (29.9, 11.82), (29.0, 11.62), (27.0, 11.8),
      ])
      funj_u = plate_to_units(arg1_src, "africa_ne_1600_funj", arg0_yr, arg3_z_index=4, arg4_country="SUDAN", arg5_drop_sub=["egypt & hijaz"])
      for fu in funj_u:
        if "taqali" in fu["name"].lower():
          gc = safe_geom(fu["geom"].intersection(taq_n))
          if gc is not None and gc.area > 0.05:
            fu["geom"] = gc
      units += funj_u
    else:
      units += build_sudan_historical_units(arg0_yr, arg1_src, arg2_z_index=5)
    # Ottoman Regency of Algiers 4 Beyliks (1600-1830) from local Africa Research Files plate, clipped cleanly to Saharan Atlas wilayas!
    if arg0_yr <= 1830:
      atlas_dza = union_gb_kw(arg1_src, "DZA", [
        "algiers", "alger", "blida", "tipaza", "boumerdes", "tizi ouzou", "bouira", "medea", "chlef",
        "ain defla", "djelfa", "msila", "oran", "tlemcen", "ain temouchent", "sidi bel abbes",
        "mostaganem", "relizane", "mascara", "saida", "naama", "tiaret", "tissemsilt",
        "constantine", "annaba", "skikda", "jijel", "bejaia", "setif", "bordj", "batna",
        "khenchela", "tebessa", "oum bouaghi", "guelma", "souk ahras", "tarf", "mila", "biskra",
      ])
      alg_units = plate_to_units(arg1_src, "africa_algeria_ottoman", arg0_yr, arg3_z_index=5, arg4_country="ALGERIA")
      if atlas_dza is not None:
        for au in alg_units:
          gc = safe_geom(au["geom"].intersection(atlas_dza))
          if gc is not None and gc.area > 0.05:
            au["geom"] = gc
      units += alg_units
    # Ottoman Eyalets: 1609 plate (1600-1700, 22 Barkan/avariz enumerations!) -> 1795 plate (1710-1860, 24-25 enumerations incl. 1831 Karpat!)
    if arg0_yr <= 1700:
      sarawat_n = _Poly([
        (36.0, 28.0), (44.0, 28.0), (44.0, 20.4),
        (42.2, 20.52), (41.3, 20.88), (40.4, 20.65), (36.0, 20.7),
      ])
      ott1609 = plate_to_units(arg1_src, "ottoman_eyalets_1609", arg0_yr, arg3_z_index=5, arg4_country="OTTOMAN", arg8_bind_ottoman=True)
      for ou in ott1609:
        if "mecca" in ou["name"].lower() or "hejaz" in ou["name"].lower():
          gc = safe_geom(ou["geom"].intersection(sarawat_n))
          if gc is not None and gc.area > 0.05:
            ou["geom"] = gc
      units += ott1609
    else:
      drop_1795 = ["egypt (misir)"] if arg0_yr >= 1800 else []
      ott1795 = plate_to_units(arg1_src, "ottoman_eyalets_1795", arg0_yr, arg3_z_index=5, arg4_country="OTTOMAN", arg5_drop_sub=drop_1795, arg8_bind_ottoman=True)
      if arg0_yr < 1800:
        egy_nub_curve = _Poly([
          (24.0, 33.0), (38.0, 33.0), (38.0, 22.8),
          (35.0, 23.05), (33.5, 23.22), (32.4, 22.82), (31.0, 22.98), (29.5, 23.25), (24.0, 23.1),
        ])
        for ou in ott1795:
          if "egypt" in ou["name"].lower():
            gc = safe_geom(ou["geom"].intersection(egy_nub_curve))
            if gc is not None and gc.area > 0.1:
              ou["geom"] = gc
      units += ott1795
    # Transcaucasia Russian Imperiia (1810-1860, z=6)
    if 1810 <= arg0_yr <= 1845:
      units += features_to_units(L["imp_1820s"], "imp20", ["Name_trs", "Admin_2nd"], "harvard_imperiia_transcaucasia_1820s", 1825, 6, "RUS_IMP")
    elif arg0_yr >= 1850:
      units += features_to_units(L["imp_1856"], "imp56", ["Name_eng", "Name_trs", "NAMEENG", "Name", "name"], "harvard_imperiia_transcaucasia_1856", 1856, 6, "RUS_IMP")
    # Egypt 3 mudiriya macro-regions (1800-1860, z=6 -> Upper Egypt 100% intact!) & French Algeria 1860 (z=6)
    units += build_reconstructed_historical_units(arg0_yr, arg1_src, arg3_z_index=6)
    return units

  # 8. LATE IMPERIAL OTTOMAN VILAYETS & CENSUS ERA (1870..1910)
  if 1870 <= arg0_yr <= 1910:
    units = load_defacto_z1(arg0_yr, arg1_src)
    if arg0_yr >= 1880:
      cs_key = "cs_1890" if arg0_yr < 1895 else ("cs_1900" if arg0_yr < 1905 else "cs_1910")
      ohm_key = "ohm_1885" if arg0_yr < 1895 else ("ohm_1900" if arg0_yr < 1905 else "ohm_1910")
      units += features_to_units(L[cs_key], f"cs{arg0_yr}", ["cntry_name"], "cshapes2_hgis", arg0_yr, 2, "IMP", arg13_drop_sub=["egypt"])
      units += features_to_units(L[ohm_key], f"ohm{arg0_yr}", ["name"], "ohm_mena_polities", arg0_yr, 2, "IMP", arg13_drop_sub=["cyprus", "egypt"])
    else:
      for key, tag in (("ohm_ott", "OTT"), ("ohm_iran", "IRN"), ("ohm_mag", "MAG"), ("ohm_arab", "ARA")):
        units += features_to_units(L[key], f"ohm_{tag.lower()}", ["name"], f"ohm_polities_{tag.lower()}", arg0_yr, 2, tag, arg7_yr_filter=arg0_yr, arg8_pad=10)
    # Qajar Iran 12 Eyalat (z=4, with Schindler/Issawi 1868-1910 counts)
    units += build_qajar_iran_units(arg0_yr, arg1_src, arg2_z_index=4)
    # Sudan (1870 Turco-Egyptian + Darfur; 1880-1890 Mahdist; 1900-1910 Anglo-Egyptian 6 northern provinces)
    units += build_sudan_historical_units(arg0_yr, arg1_src, arg2_z_index=4)
    # Ottoman Libya interior (Fezzan + southern Cyrenaica south of 27.5N plate frame edge!)
    lby_fezz = u_union(*[g for pr, g in L["lby_3prov"] if "fezzan" in str(pr.get("name") or "").lower()])
    lby_cyrn = u_union(*[g for pr, g in L["lby_3prov"] if "cyrenaic" in str(pr.get("name") or "").lower()])
    if lby_fezz is not None:
      units.append({
        "code": "ott_lby_fezz", "name": "Mutasarrifate of Fezzan (Ottoman Tripolitania)",
        "country": "OTTOMAN", "geom": lby_fezz, "source": "ottoman_tripolitania_fezzan_hgis",
        "source_year": arg0_yr, "border_source": "border_pool_reconstructed", "z_index": 5, "population": None,
        "is_survey_border": True,
      })
    # Auditor-PASSed Tier-2 SVG Ottoman Vilayets 1900 (z=5, individual Karpat/McCarthy/Cuinet censuses!)
    drop_vil = ["khedivate of egypt", "cyprus"] if arg0_yr >= 1880 else ["khedivate of egypt"]
    vil_units = plate_to_units(arg1_src, "ottoman_vilayets_1900", arg0_yr, arg3_z_index=5, arg4_country="OTTOMAN", arg5_drop_sub=drop_vil, arg8_bind_ottoman=True)
    for vu in vil_units:
      if "tripolitania" in vu["name"].lower() and lby_cyrn is not None:
        # Extend Ottoman Cyrenaica/Tripolitania smoothly over southern Cyrenaica (eliminates 27.5N frame edge & Egypt Sarra leak!)
        vu["geom"] = u_union(vu["geom"], lby_cyrn)
        vu["is_survey_border"] = True
    units += vil_units
    # Egypt 3 mudiriya macro-regions (z=6 -> Upper Egypt 100% intact!), French Algeria (z=6), Morocco (z=5)
    units += build_reconstructed_historical_units(arg0_yr, arg1_src, arg3_z_index=6)
    # Transcaucasia Russian Imperiia (1856 for 1870; 1897 exact POPALL for 1880-1910)
    if arg0_yr == 1870:
      units += features_to_units(L["imp_1856"], "imp56", ["Name_eng", "Name_trs", "NAMEENG", "Name", "name"], "harvard_imperiia_transcaucasia_1856", 1856, 6, "RUS_IMP")
    else:
      units += features_to_units(L["imp_1897"], "imp97", ["NAMEENG", "NAMERUS"], "harvard_imperiia_1897_census", 1897, 6, "RUS_IMP", arg9_pop_key="POPALL")
      # British Cyprus 6 Districts (1881, 1891, 1901, 1911 censuses)
      for u in features_to_units(L["cyp_brit6"], "cypb", ["shapeName", "name"], "census_cyprus_colonial", arg0_yr, 6, "CYP", arg10_is_island=True):
        pv, sy = hcl.lookup_adm1_pop(store, "CYP", u["name"], arg0_yr, arg4_max_extrap=10)
        u["population"] = pv
        u["source_year"] = sy or arg0_yr
        units.append(u)
    return units

  # 9. INTERWAR & MANDATE ERA (1920, 1930, 1940)
  if arg0_yr in (1920, 1930, 1940):
    units = load_defacto_z1(arg0_yr, arg1_src)
    cs_key = {1920: "cs_1920", 1930: "cs_1930", 1940: "cs_1940"}[arg0_yr]
    ohm_key = {1920: "ohm_1920", 1930: "ohm_1930", 1940: "ohm_1940"}[arg0_yr]
    units += features_to_units(L[cs_key], f"cs{arg0_yr}", ["cntry_name"], "cshapes2_hgis", arg0_yr, 2, "INT")
    units += features_to_units(L[ohm_key], f"ohm{arg0_yr}", ["name"], "ohm_mena_polities", arg0_yr, 2, "INT")

    # Turkey provinces (63 provinces, Hatay in Mandate Syria < 1939, Turkey 1940; TurkStat 1927/1935/1940)
    for u in apply_lineage_adm1("TUR", 1950, arg1_src):
      if arg0_yr < 1939 and "hatay" in u["name"].lower():
        continue
      pv, sy = hcl.lookup_adm1_pop(store, "TUR", u["name"], arg0_yr, arg4_max_extrap=10)
      units.append({**u, "z_index": 3, "population": pv, "source": "census_turkstat_1927_1940", "source_year": sy or arg0_yr})

    # Iraq 14 liwas (ALWAYS subdivided 1920-1940 with Populstat 1920/1932/1935/1947 censuses!)
    for u in apply_lineage_adm1("IRQ", 1950, arg1_src):
      pv, sy = hcl.lookup_adm1_pop(store, "IRQ", u["name"], arg0_yr, arg4_max_extrap=15)
      units.append({**u, "z_index": 3, "population": pv, "source": "interwar_census_irq", "source_year": sy or arg0_yr})

    # Iran: Qajar 12 Eyalat (1920-1930) -> Reza Shah 10 Ostans (1940)
    if arg0_yr <= 1930:
      units += build_qajar_iran_units(arg0_yr, arg1_src, arg2_z_index=3)
    else:
      for u in apply_lineage_adm1("IRN", 1950, arg1_src):
        units.append({**u, "z_index": 3, "population": None, "source": "iran_ten_ostans_1937_hgis", "source_year": arg0_yr})

    # Arabia (4 regions), Yemen (3 divisions), Mauritania (4 AOF cercle groups), Sudan (6 Northern Provinces!)
    units += build_interwar_arabia_yemen_mrt(arg0_yr, arg1_src, arg2_z_index=3)
    units += build_sudan_historical_units(arg0_yr, arg1_src, arg2_z_index=3)

    # Egypt (1920-1930: 3 mudiriya macro-regions; 1940: full ADM1 mudiriyas with 1937/1947 censuses)
    if arg0_yr == 1940:
      for u in apply_lineage_adm1("EGY", 1950, arg1_src):
        pv, sy = hcl.lookup_adm1_pop(store, "EGY", u["name"], arg0_yr, arg4_max_extrap=10)
        units.append({**u, "z_index": 3, "population": pv, "source": "interwar_census_egy", "source_year": sy or arg0_yr})
      hist_isos = {"DZA", "MAR", "TUN"}
    else:
      hist_isos = {"EGY", "DZA", "MAR", "TUN"}
    # Libya 3 historical provinces (Tripolitania, Cyrenaica, Fezzan) with 1931/1936 Italian colonial censuses
    for i, (pr, g) in enumerate(L["lby_3prov"]):
      nm = clean_latin_name(pr.get("name") or f"Libya_{i}")
      pv, sy = hcl.lookup_adm1_pop(store, "LBY", nm, arg0_yr, arg4_max_extrap=15)
      units.append({
        "code": f"lby_iw_{i:02d}", "name": nm, "country": "LBY", "geom": g,
        "source": "interwar_census_lby", "source_year": sy or arg0_yr,
        "border_source": "primary_hgis", "z_index": 3, "population": pv,
      })
    units += build_reconstructed_historical_units(arg0_yr, arg1_src, arg2_iso3_filter=hist_isos, arg3_z_index=4)

    # Mandate Syria & Lebanon 1926 Sanjaks grouped into Mandate States (1920-1940)
    hatay_g = u_union(*[u["geom"] for u in apply_lineage_adm1("TUR", 1950, arg1_src) if "hatay" in u["name"].lower()]) if arg0_yr >= 1940 else None
    mand_groups = defaultdict(list)
    for idx, (pr, g) in enumerate(L["dv_syr26_snj"]):
      snj_nm = str(pr.get("name") or "")
      sl = snj_nm.lower()
      gc = safe_geom(g.difference(hatay_g)) if hatay_g is not None else g
      if gc is None or gc.area <= 0.01:
        continue
      if "alexandrette" in sl:
        if arg0_yr <= 1930:
          mand_groups["Autonomous Sanjak of Alexandretta"].append(gc)
      elif "lattaquie" in sl or idx == 10:
        mand_groups["Alawite State (Latakia)"].append(gc)
      elif any(k in sl for k in ("damas", "homs", "hama", "hauran")) or idx == 18:
        mand_groups["State of Syria"].append(gc)
      else:
        mand_groups["State of Greater Lebanon"].append(gc)
    for st_idx, (st_name, geoms) in enumerate(sorted(mand_groups.items())):
      ug = u_union(*geoms)
      if ug is not None and ug.area > 0.01:
        pv, sy = hcl.lookup_adm1_pop(store, "MAND_SYR", st_name, arg0_yr, arg4_max_extrap=15)
        units.append({
          "code": f"syr_m_{arg0_yr}_{st_idx:02d}", "name": st_name, "country": "MAND_SYR", "geom": ug,
          "source": "mandate_syria_lebanon_1926_states", "source_year": sy or arg0_yr,
          "border_source": "primary_hgis", "z_index": 4, "population": pv,
        })

    # IPS Mandate Palestine 16 Sub-Districts (1922, 1931 & 1945 Village Statistics censuses)
    pal_c_yr = 1922 if arg0_yr <= 1925 else (1931 if arg0_yr <= 1936 else 1945)
    pal_pop_map = arg1_src.get("ips_vill_pops", {}).get(pal_c_yr, {})
    pal_pop_key = "SUM_TotalPopulation" if arg0_yr >= 1937 else None
    for pu in features_to_units(L["ips_pal16"], "pal16", ["Sub_d_nm", "District"], "ips_mandate_palestine_16", pal_c_yr, 4, "MAND_PAL", arg9_pop_key=pal_pop_key):
      if pu["population"] is None:
        nk = hcl.norm_key(pu["name"])
        if nk in pal_pop_map:
          pu["population"] = float(pal_pop_map[nk])
      units.append(pu)

    # British Cyprus 6 Districts (1921, 1931, 1946 censuses)
    for u in features_to_units(L["cyp_brit6"], "cypc", ["shapeName", "name"], "census_cyprus_colonial", arg0_yr, 4, "CYP", arg10_is_island=True):
      pv, sy = hcl.lookup_adm1_pop(store, "CYP", u["name"], arg0_yr, arg4_max_extrap=10)
      u["population"] = pv
      u["source_year"] = sy or arg0_yr
      units.append(u)

    # Soviet Transcaucasia (1926 & 1939 USSR Censuses)
    ussr_tbl = hcl.HISTORICAL_SUBADMIN_TABLES["USSR_TRANSCAUCASIA_1926" if arg0_yr <= 1930 else "USSR_TRANSCAUCASIA_1939"]
    ussr_pop_map = {hcl.norm_key(nm): float(pv) for nm, pv, _src in ussr_tbl}
    for i, (pr, g) in enumerate(L["sov_trans"]):
      if not active_in_year(pr, max(arg0_yr, 1937), arg2_pad=15):
        continue
      lvl = int(pr.get("admin_level") or 3)
      if lvl == 2:
        continue
      nm = clean_latin_name(pr.get("name"), f"Transcaucasia Unit {i + 1}")
      pv = ussr_pop_map.get(hcl.norm_key(nm))
      if pv is None:
        for uk, uv in ussr_pop_map.items():
          if uk in hcl.norm_key(nm) or hcl.norm_key(nm) in uk:
            pv = uv
            break
      units.append({
        "code": f"sovt_{i:02d}", "name": nm, "country": "USSR_TC", "geom": g,
        "source": "ussr_transcaucasia_census", "source_year": 1926 if arg0_yr <= 1930 else 1939,
        "border_source": "primary_hgis", "z_index": 5 if lvl >= 4 else 4, "population": pv,
      })
    return units

  # 10. MODERN & CONTEMPORARY EVOLUTION (1950..2026 — ALL 77 HYDE YEARS, 27 TERRITORIES!)
  units = []
  lineage_isos = [
    "TUR", "IRN", "DZA", "IRQ", "YEM", "LBY", "EGY", "SYR", "JOR", "LBN",
    "TUN", "OMN", "MAR", "SAU", "KWT", "QAT", "BHR", "ARE", "SDN", "MRT",
  ]
  for iso3 in lineage_isos:
    units += apply_lineage_adm1(iso3, arg0_yr, arg1_src)

  # Cyprus: Unified 6 districts (1950-1973) -> Partitioned 13 units (1974-2026)
  if arg0_yr <= 1973:
    for u in features_to_units(L["cyp_brit6"], "cyp_u", ["shapeName", "name"], "census_cyprus", arg0_yr, 4, "CYP", arg10_is_island=True):
      pv, sy = hcl.lookup_adm1_pop(store, "CYP", u["name"], arg0_yr, arg4_max_extrap=10)
      u["population"] = pv
      u["source_year"] = sy or arg0_yr
      units.append(u)
  else:
    for i, (pr, g) in enumerate(L["cyp_part74"]):
      nm = clean_latin_name(pr.get("name") or pr.get("entity") or f"Cyprus_{i}")
      ent = str(pr.get("entity") or "")
      pv, sy = None, arg0_yr
      cyp_iso = "CYP_TRNC" if "TRNC" in ent else "CYP"
      if "Republic of Cyprus" in ent or "TRNC" in ent:
        pv, sy = hcl.lookup_adm1_pop(store, cyp_iso, nm, arg0_yr, arg4_max_extrap=15)
      units.append({
        "code": f"cyp_p_{i:02d}", "name": nm, "country": cyp_iso, "geom": g,
        "source": "cyprus_partition_hgis_census", "source_year": sy or arg0_yr,
        "border_source": "primary_hgis", "z_index": 4, "population": pv, "is_island": True,
      })

  # Transcaucasia: Soviet SSRs + ASSRs/AOs (1950-1991) -> Independent GEO/ARM/AZE (1992-2026)
  if arg0_yr <= 1991:
    ussr_pw = hcl.HISTORICAL_SUBADMIN_TABLES["USSR_TRANSCAUCASIA_POSTWAR"]
    for i, (pr, g) in enumerate(L["sov_trans"]):
      if not active_in_year(pr, arg0_yr, arg2_pad=0):
        continue
      lvl = int(pr.get("admin_level") or 3)
      if lvl == 2:
        continue
      nm = clean_latin_name(pr.get("name"), f"Transcaucasia_{i}")
      pv, sy = None, arg0_yr
      for k_nm, p_dict in ussr_pw.items():
        if hcl.norm_key(k_nm) == hcl.norm_key(nm) or hcl.norm_key(k_nm) in hcl.norm_key(nm):
          pv, sy = hcl.interpolate_series(p_dict, arg0_yr, arg2_max_extrap_years=10)
          break
      units.append({
        "code": f"sov_{i:02d}", "name": nm, "country": "USSR_TC", "geom": g,
        "source": "ussr_transcaucasia_censuses", "source_year": sy or arg0_yr,
        "border_source": "primary_hgis", "z_index": 5 if lvl >= 4 else 4, "population": pv,
      })
  else:
    for iso_tc in ("GEO", "ARM"):
      for i, (nm, g) in enumerate(sorted(arg1_src["gb_adm1"].get(iso_tc, {}).items())):
        pv, sy = hcl.lookup_adm1_pop(store, iso_tc, nm, arg0_yr, arg4_max_extrap=10)
        units.append({
          "code": f"{iso_tc.lower()}_m_{i:02d}", "name": clean_latin_name(nm), "country": iso_tc, "geom": g,
          "source": f"census_{iso_tc.lower()}", "source_year": sy or arg0_yr,
          "border_source": "primary_hgis", "z_index": 4, "population": pv,
        })
    for i, (nm, g) in enumerate(arg1_src["gb_adm2"].get("AZE", [])):
      pv, sy = hcl.lookup_adm2_pop(store, "AZE", nm, arg0_yr, arg4_max_extrap=10)
      units.append({
        "code": f"aze_r_{i:02d}", "name": clean_latin_name(nm), "country": "AZE", "geom": g,
        "source": "census_azstat_rayons", "source_year": sy or arg0_yr,
        "border_source": "primary_hgis", "z_index": 4, "population": pv,
      })

  # Israel & Palestine
  for i, (nm, g) in enumerate(sorted(arg1_src["gb_adm1"].get("ISR", {}).items())):
    pv, sy = hcl.lookup_adm1_pop(store, "ISR", nm, arg0_yr, arg4_max_extrap=10)
    disp_isr = clean_latin_name(nm)
    if disp_isr.lower() == "northern":
      disp_isr = "Northern District (Israel)"
    units.append({
      "code": f"isr_a1_{i:02d}", "name": disp_isr, "country": "ISR", "geom": g,
      "source": "census_cbs_israel", "source_year": sy or arg0_yr,
      "border_source": "primary_hgis", "z_index": 4, "population": pv,
    })
  if arg0_yr >= 1995 and arg1_src["gb_adm2"].get("PSE"):
    for i, (nm, g) in enumerate(arg1_src["gb_adm2"]["PSE"]):
      pv, sy = hcl.lookup_adm2_pop(store, "PSE", nm, arg0_yr, arg4_max_extrap=10)
      if pv is None:
        pv, sy = hcl.lookup_adm1_pop(store, "PSE", nm, arg0_yr, arg4_max_extrap=10)
      units.append({
        "code": f"pse_a2_{i:02d}", "name": clean_latin_name(nm), "country": "PSE", "geom": g,
        "source": "census_pcbs_palestine", "source_year": sy or arg0_yr,
        "border_source": "primary_hgis", "z_index": 4, "population": pv,
      })
  else:
    for i, (nm, g) in enumerate(sorted(arg1_src["gb_adm1"].get("PSE", {}).items())):
      pv, sy = hcl.lookup_adm1_pop(store, "PSE", nm, arg0_yr, arg4_max_extrap=10)
      units.append({
        "code": f"pse_a1_{i:02d}", "name": clean_latin_name(nm), "country": "PSE", "geom": g,
        "source": "census_pcbs_palestine", "source_year": sy or arg0_yr,
        "border_source": "primary_hgis", "z_index": 4, "population": pv,
      })

  for i, (pr, g) in enumerate(L["ohm_lev_sin"]):
    if not active_in_year(pr, arg0_yr, arg2_pad=0):
      continue
    nm = clean_latin_name(pr.get("name"))
    nl = nm.lower()
    lvl = int(pr.get("admin_level") or 4)
    if lvl <= 2 or "northern region" in nl:
      continue
    if arg0_yr >= 1987 and ("west bank" in nl or "gaza strip" in nl):
      continue
    if "sinai" in nl and not (1967 <= arg0_yr <= 1981):
      continue
    if any(k in nl for k in ("district", "tel aviv", "haifa", "jerusalem")) and not any(k in nl for k in ("west bank", "gaza", "golan", "sinai")):
      continue
    units.append({
      "code": f"lev_{i:02d}", "name": nm, "country": "LEVANT", "geom": g,
      "source": "ohm_levant_sinai_hgis", "source_year": arg0_yr,
      "border_source": "primary_hgis", "z_index": 5, "population": None,
    })

  # Western Sahara: Spanish Sahara + Ifni (1950-1975) -> Berm Partition + 4 Provinces (1976-2026)
  if arg0_yr <= 1975:
    for i, (pr, g) in enumerate(L["ws_berm"]):
      if not active_in_year(pr, arg0_yr, arg2_pad=0):
        continue
      nm = clean_latin_name(pr.get("name"))
      if any(k in nm.lower() for k in ("moroccan", "polisario", "sahrawi")):
        continue
      if g.area > 8.0:
        for j, (enm, eg) in enumerate(sorted(arg1_src["gb_adm1"].get("ESH", {}).items())):
          inter = safe_geom(g.intersection(eg))
          if inter is not None and inter.area > 0.05:
            units.append({
              "code": f"sp_sah_{j:02d}", "name": f"Spanish Sahara {clean_latin_name(enm)}", "country": "ESH",
              "geom": inter, "source": "spanish_sahara_hgis", "source_year": arg0_yr,
              "border_source": "primary_hgis", "z_index": 5, "population": None,
            })
      else:
        units.append({
          "code": f"sp_ifni_{i:02d}", "name": nm, "country": "ESH", "geom": g,
          "source": "spanish_west_africa_hgis", "source_year": arg0_yr,
          "border_source": "primary_hgis", "z_index": 5, "population": None,
        })
  else:
    for i, (nm, g) in enumerate(sorted(arg1_src["gb_adm1"].get("ESH", {}).items())):
      pv, sy = hcl.lookup_adm1_pop(store, "ESH", nm, arg0_yr, arg4_max_extrap=10)
      units.append({
        "code": f"esh_p_{i:02d}", "name": clean_latin_name(nm), "country": "ESH", "geom": g,
        "source": "census_esh_provinces", "source_year": sy or arg0_yr,
        "border_source": "primary_hgis", "z_index": 4, "population": pv,
      })
    for i, (pr, g) in enumerate(L["ws_berm"]):
      nm = clean_latin_name(pr.get("name"))
      if "berm" in nm.lower():
        tag = "ESH_MAR" if "west of berm" in nm.lower() else "ESH_SADR"
        for j, (enm, eg) in enumerate(sorted(arg1_src["gb_adm1"].get("ESH", {}).items())):
          inter = safe_geom(g.intersection(eg))
          if inter is not None and inter.area > 0.05:
            pv = None
            sy = arg0_yr
            if tag == "ESH_MAR":
              pv, sy = hcl.lookup_adm1_pop(store, "ESH", enm, arg0_yr, arg4_max_extrap=10)
            units.append({
              "code": f"{tag.lower()}_{j:02d}", "name": f"{clean_latin_name(enm)} ({tag})", "country": tag,
              "geom": inter, "source": "western_sahara_berm_hgis", "source_year": sy or arg0_yr,
              "border_source": "primary_hgis", "z_index": 5, "population": pv,
            })

  # High-Resolution ADM2 Detail (2015..2026) per-ADM1 completeness gate (AFG removed!)
  if arg0_yr >= 2015:
    adm2_countries = ["TUR", "IRN", "EGY", "GEO", "SAU", "OMN", "MAR", "ISR", "LBN"]
    adm1_pop_by_key = defaultdict(float)
    adm1_has_pop = set()
    for u in units:
      if u.get("country") in adm2_countries and int(u.get("z_index", 4)) == 4 and u.get("population") is not None:
        ck = (u["country"], hcl.canonical_unit_key(u["country"], u["name"]))
        adm1_pop_by_key[ck] += float(u["population"])
        adm1_has_pop.add(ck)

    upgraded_adm1_keys = set()
    for iso3 in adm2_countries:
      feats2 = arg1_src["gb_adm2"].get(iso3, [])
      if not feats2:
        continue
      by_parent = defaultdict(list)
      dup_counts = defaultdict(int)
      for i, (nm, g) in enumerate(feats2):
        pnm = arg1_src["adm2_parents"].get((iso3, i), "")
        pv, sy = hcl.lookup_adm2_pop(store, iso3, nm, arg0_yr, arg4_max_extrap=10, arg5_parent_name=pnm)
        if pv is not None and pv > 5000.0:
          dup_counts[(round(float(pv), 1), sy)] += 1
        by_parent[pnm].append((i, nm, g, pv, sy))

      for pnm, items in by_parent.items():
        if not pnm or not items:
          continue
        valid_items = [
          (i, nm, g, pv, sy) for (i, nm, g, pv, sy) in items
          if pv is not None and not (pv > 5000.0 and dup_counts[(round(float(pv), 1), sy)] >= 2)
        ]
        if len(valid_items) != len(items):
          continue
        min_km2 = min(
          max(1.0, g.area * 12321.0 * max(0.25, math.cos(math.radians(g.representative_point().y))))
          for _, _, g, _, _ in valid_items
        )
        if min_km2 < 380.0:
          continue
        pkey = hcl.canonical_unit_key(iso3, pnm)
        sum_a2 = sum(float(pv) for _, _, _, pv, _ in valid_items)
        if (iso3, pkey) in adm1_has_pop:
          a1_pop = adm1_pop_by_key[(iso3, pkey)]
          if a1_pop > 0 and not (0.78 <= (sum_a2 / a1_pop) <= 1.25):
            continue
        upgraded_adm1_keys.add((iso3, pkey))
        for i, nm, g, pv, sy in valid_items:
          rp_lat = g.representative_point().y
          approx_km2 = max(1.0, g.area * 12321.0 * max(0.25, math.cos(math.radians(rp_lat))))
          is_dense_core = (pv / approx_km2) > 20000.0
          units.append({
            "code": f"{iso3.lower()}_a2_{i:04d}", "name": f"{clean_latin_name(nm)} ({clean_latin_name(pnm)})" if iso3 in ("TUR", "IRN") else clean_latin_name(nm),
            "country": iso3, "geom": g, "source": f"census_{iso3.lower()}_adm2", "source_year": sy or arg0_yr,
            "border_source": "primary_hgis", "z_index": 5, "population": pv, "is_city_state": is_dense_core,
          })

    if upgraded_adm1_keys:
      units = [
        u for u in units
        if not (
          u.get("country") in adm2_countries
          and int(u.get("z_index", 4)) == 4
          and (u["country"], hcl.canonical_unit_key(u["country"], u["name"])) in upgraded_adm1_keys
        )
      ]

  return units


def filter_and_dedup_units (arg0_units, arg1_yr):
  """Purges tribal/ahistorical units, anachronistic Caesariensis, and case-insensitive duplicate names."""
  # 1. Filter invalid/banned/anachronistic units & tag island / surveyed-border flags
  clean = []
  for u in arg0_units:
    g = u.get("geom")
    if g is None or g.is_empty:
      continue
    nm = clean_latin_name(u.get("name") or "")
    if not nm or BANNED_ETHNO_RE.search(nm) or vsu.is_ahistorical_frontier_unit(u):
      continue
    if arg1_yr < 42 and "caesariensis" in nm.lower():
      continue
    u = dict(u)
    u["name"] = nm
    nk = hcl.norm_key(nm)
    if nk in ISLAND_NAME_KEYS:
      u["is_island"] = True
    if arg1_yr >= 1800 and (
      nk in SURVEY_BORDER_KEYS
      or any(sk in nk for sk in (
        "upper egypt", "new valley", "northern sudan", "dongola", "north kordofan", "north darfur",
        "fezzan", "cyrenaica", "tripolitania", "ubari", "benghazi", "kufrah",
        "jabal al gharbi", "gharyan", "sebha", "wadi ashshati", "nalut",
        "tiris zemmour", "nouadhibou", "adrar", "tagant", "inchiri", "hodh",
        "saoura", "oasis", "bordj badji mokhtar", "tamanrasset",
        "spanish west africa", "rio de oro", "rio oro", "de oro", "saguia", "french algeria", "isfahan", "semnan",
        "western sahara", "spanish sahara", "esh_", "northern borders",
      ))
      or (arg1_yr >= 1920 and any(sk in nk for sk in ("khorasan eyalat", "second ostan", "tenth ostan")))
    ):
      u["is_survey_border"] = True
    clean.append(u)

  # 2. Merge identical (z_index, norm_dedup_name) units; then across z_index levels keep highest z_index!
  by_name = defaultdict(list)
  for u in clean:
    by_name[norm_dedup_name(u["name"])].append(u)

  deduped = []
  for _nk, grp in by_name.items():
    if len(grp) == 1:
      deduped.append(grp[0])
      continue
    max_z = max(int(x.get("z_index", 2)) for x in grp)
    top = [x for x in grp if int(x.get("z_index", 2)) == max_z]
    if len(top) == 1:
      # If top is not plate_traced and shares same country/era with another non-plate, keep top cleanly
      deduped.append(top[0])
    else:
      # Union same-z duplicates (e.g., Kiepert duplicate Assyria/Mesopotamia polygons)
      best = max(top, key=lambda x: (1 if x.get("population") is not None else 0, float(x["geom"].area)))
      merged_g = u_union(*[x["geom"] for x in top])
      if merged_g is not None:
        rec = dict(best)
        rec["geom"] = merged_g
        deduped.append(rec)

  return deduped


def get_canonical_survey_lines (arg0_yr):
  """Returns canonical colonial/modern surveyed desert parallels & meridians active in `arg0_yr`."""
  lines = []
  if 1800 <= arg0_yr <= 1820:
    lines.append({"axis": "lon", "value": 25.0, "lat_range": [26.8, 29.1], "tol_deg": 0.35})
  if arg0_yr >= 1830:
    lines.append({"axis": "lat", "value": 22.0, "lon_range": [25.5, 31.0], "tol_deg": 0.35})
    lines.append({"axis": "lat", "value": 16.5, "lon_range": [27.8, 31.2], "tol_deg": 0.35})
  if 1920 <= arg0_yr <= 1962:
    lines.append({"axis": "lon", "value": 19.167, "lat_range": [22.4, 27.8], "tol_deg": 0.35})
  elif 1963 <= arg0_yr <= 1973:
    lines.append({"axis": "lon", "value": 19.167, "lat_range": [22.4, 25.6], "tol_deg": 0.35})
  if arg0_yr >= 1950:
    lines.append({"axis": "lat", "value": 19.75, "lon_range": [-10.8, -8.3], "tol_deg": 0.35})
    lines.append({"axis": "lat", "value": 34.25, "lon_range": [53.1, 55.2], "tol_deg": 0.35})
  return lines


def rasterise_z_stack_clean (arg0_units, arg1_domain_mask, arg2_land_area, arg3_fill_coast=True, arg4_fill_holes=80, arg5_survey_lines=None):
  """Zero-scanline vectorised rasterisation obeying z-order, hole filling, exclave absorption & sliver absorption."""
  id_grid = np.zeros((GRID_H, GRID_W), dtype=np.int32)
  ordered = sorted(
    [u for u in arg0_units if u.get("geom") is not None and not u["geom"].is_empty],
    key=lambda u: (int(u.get("z_index", 2)), -float(u["geom"].area)),
  )

  uid_to_unit = {}
  for uid, u in enumerate(ordered, 1):
    u["id"] = uid
    uid_to_unit[uid] = u
    g = u["geom"]
    minx, miny, maxx, maxy = g.bounds
    r0, c0 = latlon_to_rc(maxy, minx)
    r1, c1 = latlon_to_rc(miny, maxx)
    r0, c0 = max(0, r0 - 1), max(0, c0 - 1)
    r1, c1 = min(GRID_H - 1, r1 + 1), min(GRID_W - 1, c1 + 1)
    sub_dom = arg1_domain_mask[r0:r1 + 1, c0:c1 + 1]
    drs, dcs = np.where(sub_dom)
    if drs.size == 0:
      continue
    rrs = r0 + drs
    ccs = c0 + dcs
    inside = shapely.contains_xy(g, GRID_LONS[ccs], GRID_LATS[rrs])
    if inside.any():
      id_grid[rrs[inside], ccs[inside]] = uid

  # Pin representative points of starved z >= 4 island/enclave units
  present = set(np.unique(id_grid).tolist())
  for u in ordered:
    uid = u["id"]
    if uid in present or int(u.get("z_index", 2)) < 4:
      continue
    if not (u.get("is_island") or u.get("is_city_state")):
      continue
    rp = u["geom"].representative_point()
    rr, cc = latlon_to_rc(rp.y, rp.x)
    if arg1_domain_mask[rr, cc]:
      id_grid[rr, cc] = uid

  # Heal 1-row scanline bridges (including inter-unit 1-px seams such as 1400 Medina|Mecca!)
  gap_rows = (id_grid[1:-1, :] == 0) & (id_grid[:-2, :] > 0) & (id_grid[2:, :] > 0)
  if np.any(gap_rows):
    row_counts = gap_rows.sum(axis=1)
    ys, xs = np.where(gap_rows)
    for ry, rx in zip(ys, xs):
      if arg1_domain_mask[ry + 1, rx] or row_counts[ry] >= 10:
        id_grid[ry + 1, rx] = id_grid[ry, rx]

  # Fill enclosed interior holes
  vsu.fill_interior_land_holes(id_grid, arg1_domain_mask, arg4_fill_holes)

  # For full-coverage modern/imperial eras (>= 1880), dilate coastal/gap pixels inside domain_mask
  if arg3_fill_coast:
    for _ in range(8):
      unc = arg1_domain_mask & (id_grid == 0)
      if not unc.any():
        break
      urs, ucs = np.where(unc)
      for dr, dc in ((-1, 0), (1, 0), (0, -1), (0, 1), (-1, -1), (1, 1), (-1, 1), (1, -1)):
        nr = np.clip(urs + dr, 0, GRID_H - 1)
        nc = np.clip(ucs + dc, 0, GRID_W - 1)
        nbr = id_grid[nr, nc]
        ok = (id_grid[urs, ucs] == 0) & (nbr > 0)
        if ok.any():
          id_grid[urs[ok], ucs[ok]] = nbr[ok]
    vsu.fill_interior_land_holes(id_grid, arg1_domain_mask, 240)

  # Absorb detached inland exclaves (2 convergence passes) + clean survey edge teeth
  for _ in range(2):
    vsu.absorb_inland_exclaves(id_grid, uid_to_unit, arg2_max_exclave_px=35, arg3_land_ratio=0.70)
  vsu.clean_survey_edge_teeth(id_grid, uid_to_unit)
  vsu.fill_interior_land_holes(id_grid, arg1_domain_mask, arg4_fill_holes)

  # Absorb tiny non-island/non-city-state slivers (< 4 px) into touching neighbour
  unique_ids, counts = np.unique(id_grid, return_counts=True)
  for uid, cnt in zip(unique_ids, counts):
    if uid <= 0 or cnt >= 4:
      continue
    u = uid_to_unit.get(int(uid), {})
    if hcl.norm_key(u.get("name", "")) in ISLAND_NAME_KEYS:
      u["is_island"] = True
    if u.get("is_island") or u.get("is_city_state"):
      continue
    pts = np.argwhere(id_grid == uid)
    nbr_counts = {}
    for py, px in pts:
      for dy, dx in ((-1, 0), (1, 0), (0, -1), (0, 1), (-1, -1), (1, 1), (-1, 1), (1, -1)):
        ny, nx = py + dy, (px + dx) % GRID_W
        if 0 <= ny < GRID_H:
          nid = int(id_grid[ny, nx])
          if nid > 0 and nid != uid:
            nbr_counts[nid] = nbr_counts.get(nid, 0) + 1
    if not nbr_counts and arg3_fill_coast:
      for rad in range(2, 7):
        for py, px in pts:
          for dy in range(-rad, rad + 1):
            for dx in range(-rad, rad + 1):
              ny, nx = py + dy, (px + dx) % GRID_W
              if 0 <= ny < GRID_H:
                nid = int(id_grid[ny, nx])
                if nid > 0 and nid != uid:
                  nbr_counts[nid] = nbr_counts.get(nid, 0) + 1
        if nbr_counts:
          break
    if nbr_counts:
      best_nbr = max(nbr_counts, key=nbr_counts.get)
      id_grid[id_grid == uid] = best_nbr
    elif not arg3_fill_coast:
      id_grid[id_grid == uid] = 0

  # Final exclave pass after sliver absorption + canonical survey-line snap + 1-px pinhole & scanline sweep
  if arg5_survey_lines:
    vsu.snap_id_grid_survey_lines(id_grid, arg1_domain_mask, arg5_survey_lines)
  for _ in range(2):
    pin = (
      (id_grid[1:-1, 1:-1] == 0)
      & (id_grid[:-2, 1:-1] > 0)
      & (id_grid[2:, 1:-1] > 0)
      & (id_grid[1:-1, :-2] > 0)
      & (id_grid[1:-1, 2:] > 0)
    )
    if not np.any(pin):
      break
    pys, pxs = np.where(pin)
    for py, px in zip(pys + 1, pxs + 1):
      nbrs = (int(id_grid[py - 1, px]), int(id_grid[py + 1, px]), int(id_grid[py, px - 1]), int(id_grid[py, px + 1]))
      id_grid[py, px] = max(set(nbrs), key=nbrs.count)
  gap_rows2 = (id_grid[1:-1, :] == 0) & (id_grid[:-2, :] > 0) & (id_grid[2:, :] > 0)
  row_counts2 = gap_rows2.sum(axis=1)
  bad_rows2 = np.where(row_counts2 >= 12)[0]
  for ry in bad_rows2:
    xs = np.where(gap_rows2[ry])[0]
    id_grid[ry + 1, xs] = id_grid[ry, xs]
  vsu.absorb_inland_exclaves(id_grid, uid_to_unit, arg2_max_exclave_px=35, arg3_land_ratio=0.70)

  # Guard against pixel-level density spikes (> 23,000/km2) on non-city-states
  row_lats = 90.0 - (np.arange(GRID_H) + 0.5) * (180.0 / GRID_H)
  row_km2 = np.maximum(0.01, np.cos(np.deg2rad(row_lats))) * 85.44
  fg_ys, fg_xs = np.where(id_grid > 0)
  fg_uids = id_grid[fg_ys, fg_xs]
  km2_map = defaultdict(float)
  for uid_i, km2_v in zip(fg_uids, row_km2[fg_ys]):
    km2_map[int(uid_i)] += float(km2_v)
  for u in ordered:
    uid = u["id"]
    pop_v = u.get("population")
    if pop_v is not None and km2_map.get(uid, 0.0) > 0:
      dens = pop_v / km2_map[uid]
      if dens > 23000.0:
        if (
          (int(u.get("z_index", 0)) >= 4 and km2_map[uid] <= 5000.0 and dens <= 180000.0)
          or any(k in u["name"].lower() for k in ("cairo", "qahirah", "alexandria", "beirut", "damascus", "gaza", "tel aviv", "bahrain", "capital", "hawalli", "nouakchott"))
        ):
          u["is_city_state"] = True
        else:
          u["population"] = None

  return id_grid, ordered, km2_map


def main ():
  import argparse
  ap = argparse.ArgumentParser(add_help=False)
  ap.add_argument("--years", nargs="*", type=int, default=None)
  args, _ = ap.parse_known_args()
  only_years = set(args.years) if args.years else None

  os.makedirs(RASTER_DIR, exist_ok=True)
  os.makedirs(QA_DIR, exist_ok=True)
  if only_years is None:
    for fn in os.listdir(RASTER_DIR):
      if fn.startswith(("subadmin_id_", "subadmin_meta_")):
        os.remove(os.path.join(RASTER_DIR, fn))
    for fn in os.listdir(QA_DIR):
      if fn.endswith(".png"):
        os.remove(os.path.join(QA_DIR, fn))

  src = load_all_sources()
  domain_mask = src["domain_mask"]
  land_area = src["land_area"]
  all_hyde = vsu.get_canonical_hyde_years()

  skipped_rows = []
  emitted_years = []
  for yr in all_hyde:
    if yr <= -3100:
      skipped_rows.append({
        "year": yr,
        "reason": "Pre-state Palaeolithic, Mesolithic, and Neolithic/Chalcolithic societies in MENA, Anatolia, Iran, Caucasia, Nubia, and Western Sahara lacked territorial sub-administrative divisions or cadastres.",
        "attested_earliest_year": -3000,
      })
    else:
      emitted_years.append(yr)

  vsu.write_skipped_years_json(HGIS_ROOT, "HANDBOOK", skipped_rows)
  print(f"[2] Canonical HYDE years: total={len(all_hyde)}, emitted={len(emitted_years)}, skipped={len(skipped_rows)}", flush=True)

  post1950_breaks = [
    1950, 1953, 1954, 1957, 1958, 1960, 1962, 1963, 1964, 1966, 1967, 1969,
    1972, 1973, 1974, 1975, 1976, 1977, 1979, 1980, 1981, 1982, 1983, 1984,
    1985, 1988, 1989, 1990, 1991, 1992, 1993, 1994, 1995, 1996, 1997, 1998,
    1999, 2000, 2001, 2003, 2004, 2005, 2006, 2009, 2010, 2011, 2012, 2013,
    2014, 2015, 2017, 2019,
  ]
  geom_cache = {}
  summary_rows = []
  for yr in emitted_years:
    if only_years is not None and yr not in only_years:
      meta_p = os.path.join(RASTER_DIR, f"subadmin_meta_{yr}.json")
      if os.path.exists(meta_p):
        m_ex = json.load(open(meta_p, "r", encoding="utf-8"))
        summary_rows.append({
          "year": yr,
          "units": m_ex.get("unit_count", len(m_ex.get("units", []))),
          "enumerated": sum(1 for u in m_ex.get("units", []) if u.get("population") is not None),
          "total_pop": round(sum(float(u["population"]) for u in m_ex.get("units", []) if u.get("population") is not None)),
        })
        continue

    raw_units = build_epoch_units(yr, src)
    units = filter_and_dedup_units(raw_units, yr)

    ep_key = None
    if yr >= 1950:
      ep = max(b for b in post1950_breaks if b <= yr)
      sig = tuple(u["code"] for u in units)
      ep_key = (ep, sig)
    if ep_key is not None and ep_key in geom_cache:
      id_grid, cached_codes, km2_map = geom_cache[ep_key]
      by_code = {u["code"]: u for u in units}
      ordered = []
      for uid_i, code_s in cached_codes:
        if code_s in by_code:
          u_copy = dict(by_code[code_s])
          u_copy["id"] = uid_i
          pop_v = u_copy.get("population")
          if pop_v is not None and km2_map.get(uid_i, 0.0) > 0:
            dens = pop_v / km2_map[uid_i]
            if dens > 23000.0:
              if (
                (int(u_copy.get("z_index", 0)) >= 4 and km2_map[uid_i] <= 5000.0 and dens <= 180000.0)
                or any(k in u_copy["name"].lower() for k in ("cairo", "qahirah", "alexandria", "beirut", "damascus", "gaza", "tel aviv", "bahrain", "capital", "hawalli", "nouakchott"))
              ):
                u_copy["is_city_state"] = True
              else:
                u_copy["population"] = None
          ordered.append(u_copy)
    else:
      survey_lines = get_canonical_survey_lines(yr)
      id_grid, ordered, km2_map = rasterise_z_stack_clean(
        units,
        domain_mask,
        land_area,
        arg3_fill_coast=(yr >= 1880),
        arg4_fill_holes=(2500 if 1500 <= yr < 1880 else (800 if yr >= 1500 else 80)),
        arg5_survey_lines=survey_lines,
      )
      if ep_key is not None:
        geom_cache[ep_key] = (id_grid, [(u["id"], u["code"]) for u in ordered], km2_map)

    srcs_used = sorted({u["source"] for u in ordered if u.get("source")})
    extra_meta = {}
    if yr < 1880:
      extra_meta["has_unadministered_interior"] = True
      extra_meta["unadministered_interior_note"] = "Unadministered Saharan, Nubian, and Rub al-Khali desert interiors remain unassigned (uid=0) outside attested historical provincial jurisdictions."
    c_survey_lines = get_canonical_survey_lines(yr)
    if c_survey_lines:
      extra_meta["canonical_survey_lines"] = c_survey_lines
    if not extra_meta:
      extra_meta = None
    png_p = os.path.join(RASTER_DIR, f"subadmin_id_{yr}.png")
    meta_p = os.path.join(RASTER_DIR, f"subadmin_meta_{yr}.json")
    meta = vsu.write_subadmin_raster_and_meta(
      id_grid, ordered, png_p, meta_p, "HANDBOOK", yr, srcs_used, arg7_extra=extra_meta
    )
    enum_n = sum(1 for u in meta["units"] if u.get("population") is not None)
    tot_pop = sum(float(u["population"]) for u in meta["units"] if u.get("population") is not None)
    summary_rows.append({
      "year": yr,
      "units": meta["unit_count"],
      "enumerated": enum_n,
      "total_pop": round(tot_pop),
    })

    if yr in QA_YEARS:
      qa_p = os.path.join(QA_DIR, f"qa_handbook_{yr}.png")
      vsu.render_subadmin_qa_visual("HANDBOOK", yr, png_p, meta_p, qa_p)

    if yr <= 1950 or yr % 10 == 0 or yr in (2025, 2026):
      print(f"  Year {yr:6d}: units={meta['unit_count']:4d} | enum={enum_n:4d} | pop={tot_pop:12,.0f}", flush=True)

  with open(os.path.join(HGIS_ROOT, "subadmin_enumerations_for_literature_reviews.json"), "w", encoding="utf-8") as fh:
    json.dump({"region": "HANDBOOK", "schema_version": vsu.SCHEMA_VERSION, "years": summary_rows}, fh, indent=2)

  print(f"\n[DONE] Emitted {len(emitted_years)} rasters + {len(skipped_rows)} skipped entries + {len(QA_YEARS)} QA PNGs.", flush=True)


if __name__ == "__main__":
  main()
