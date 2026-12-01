"""Clean, Strictly Non-Anachronistic, Academic-HGIS Sub-Administrative Division GeoPNG
& Longitudinal Enumeration Builder for Project HANDBOOK (`_shared/subadmin_hgis/`).

Uses `viscount_subadmin_utils.py` (`rgb24_big_endian`, `3.0_attested_subadmin` schema,
degenerate topology repair, enclosed interior hole filling <= 80 px, sliver absorption
< 4 px, strict HANDBOOK macro-domain clipping, `subadmin_skipped_years.json`, and
aspect-corrected dual-panel QA `.png` rendering into `_shared/subadmin_hgis/qa_visuals/`).

Strict exclusion of unattested hydrographic watersheds, ethnographic basemaps, or videogame maps,
ZERO cross-era Kiepert names > 650 CE, ZERO non-Latin unit names, ZERO future year tags.
"""

import csv
import glob
import json
import math
import os
import re
import sys
import unicodedata
from collections import defaultdict

import numpy as np
import shapely
from PIL import Image
from shapely.geometry import shape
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
DEJURE_DIR = os.path.join(HB_GIS_DIR, "atlas_dejure_mena")
DEFACTO_DIR = os.path.join(HB_GIS_DIR, "atlas_defacto_mena")
GB_DIR = os.path.join(HB_GIS_DIR, "historical_subadmin", "geoboundaries")
SHARED_GIS_DIR = os.path.join(SHARED_ROOT, "_gis_cache")

HGIS_ROOT = os.path.join(HB_DIR, "_shared", "subadmin_hgis")
RASTER_DIR = os.path.join(HGIS_ROOT, "rasters")
QA_DIR = os.path.join(HGIS_ROOT, "qa_visuals")
LAND_AREA_PNG = os.path.join(SVEA_ROOT, "histmap", "1.data_raw", "metadata_HYDE", "general_rasters", "land_area.png")

GRID_W, GRID_H = vsu.GRID_W, vsu.GRID_H
GRID_LATS = 90.0 - (np.arange(GRID_H, dtype=np.float64) + 0.5) * 180.0 / GRID_H
GRID_LONS = -180.0 + (np.arange(GRID_W, dtype=np.float64) + 0.5) * 360.0 / GRID_W

HANDBOOK_ADM0 = {
  "Afghanistan", "Algeria", "Armenia", "Azerbaijan", "Bahrain",
  "Cyprus", "Northern Cyprus", "Cyprus No Mans Area",
  "Akrotiri Sovereign Base Area", "Dhekelia Sovereign Base Area",
  "Egypt", "Georgia", "Iran", "Iraq", "Israel", "Jordan", "Kuwait", "Lebanon",
  "Libya", "Morocco", "Oman", "Palestine", "Qatar", "Saudi Arabia", "Syria",
  "Tunisia", "Turkey", "United Arab Emirates", "Western Sahara", "Yemen",
}

ISO3_LIST = [
  "TUR", "IRN", "EGY", "MAR", "DZA", "TUN", "LBY", "ESH", "IRQ", "SYR",
  "LBN", "JOR", "ISR", "PSE", "CYP", "SAU", "YEM", "OMN", "ARE", "QAT",
  "BHR", "KWT", "GEO", "ARM", "AZE", "AFG",
]

# Anchored Bronze/Iron Age years with distinct atlas_dejure/OHM/academic HGIS coverage;
# pre-state -10000..-3100 and intermediate Bronze Age gaps without distinct HGIS anchors are skipped cleanly.
BRONZE_IRON_ANCHORS = {-3000, -2500, -2000, -1500, -1000}

QA_YEARS = {
  -3000, -2000, -1000, -600, -400, -200, 0, 200, 400, 600, 800, 1100, 1400,
  1500, 1600, 1700, 1750, 1800, 1830, 1850, 1860, 1880, 1900, 1920, 1930, 1940,
  1950, 1960, 1975, 1990, 2000, 2014, 2015, 2026,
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


def clean_latin_name (arg0_name, arg1_fallback="Historical Division"):
  """Transliterates or strips any non-Latin characters so every unit name is valid Latin script."""
  raw = str(arg0_name or "").replace("\u200e", "").replace("\u200f", "").strip()
  if not raw:
    return arg1_fallback
  if raw in NON_LATIN_TRANSLIT:
    return NON_LATIN_TRANSLIT[raw]
  # Strip any embedded non-Latin characters while preserving Latin diacritics
  cleaned = re.sub(r"[\u0600-\u06FF\u0400-\u04FF\u0370-\u03FF\u0530-\u058F\u0590-\u05FF\u10A0-\u10FF\u4E00-\u9FFF\u3040-\u30FF\uAC00-\uD7AF]+", "", raw)
  cleaned = re.sub(r"\s+", " ", cleaned).strip(" /-|,;")
  if not cleaned or re.match(r"^\d+$", cleaned):
    return arg1_fallback
  return vsu.sanitize_latin_name(cleaned)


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
  """Loads HANDBOOK macro domain mask, academic HGIS layers, border pools, and census store."""
  print("[1] Loading HANDBOOK domain mask, census store & academic HGIS corpus...", flush=True)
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

  dejure_years = sorted([
    int(re.search(r"dejure_(-?\d+)\.geojson$", os.path.basename(p)).group(1))
    for p in glob.glob(os.path.join(DEJURE_DIR, "dejure_*.geojson"))
  ])
  defacto_years = sorted([
    int(re.search(r"defacto_(-?\d+)\.geojson$", os.path.basename(p)).group(1))
    for p in glob.glob(os.path.join(DEFACTO_DIR, "defacto_*.geojson"))
  ])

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
    "ram_egypt": s_load("worker_1_ancient/ramesses_stary_egypt_mena.geojson", 0.01),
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
    "darmc_632": s_load("worker_3_islamic_mediaeval/darmc_islamic_632_750.geojson", 0.01),
    "darmc_814": s_load("worker_3_islamic_mediaeval/darmc_kingdoms_814.geojson", 0.01),
    "darmc_1000": s_load("worker_3_islamic_mediaeval/darmc_kingdoms_1000.geojson", 0.01),
    "darmc_1200": s_load("worker_3_islamic_mediaeval/darmc_kingdoms_1200.geojson", 0.01),
    "darmc_1450": s_load("worker_3_islamic_mediaeval/darmc_kingdoms_1450.geojson", 0.01),
    "darmc_crus": s_load("worker_3_islamic_mediaeval/darmc_crusader_states.geojson", 0.005),
    "wm_umay": s_load("worker_3_islamic_mediaeval/worldmap_umayyad_caliphate.geojson", 0.01),
    "wm_ilkh": s_load("worker_3_islamic_mediaeval/worldmap_mongol_ilkhanate.geojson", 0.01),
    "wm_saman": s_load("worker_3_islamic_mediaeval/worldmap_samanid_dynasty.geojson", 0.01),
    "ohm_med": s_load("worker_3_islamic_mediaeval/ohm_mena_polities_632_1500.geojson", 0.01),
    # Early Modern & Late Imperial (1500..1918)
    "ohm_ott": s_load("worker_4_early_modern_imperial/ohm_ottoman_empire_1500_1918.geojson", 0.01),
    "ohm_eyal": s_load("worker_4_early_modern_imperial/ohm_ottoman_eyalets_vilayets_1517_1918.geojson", 0.01),
    "ohm_iran": s_load("worker_4_early_modern_imperial/ohm_iran_afsharid_zand_qajar_1736_1918.geojson", 0.01),
    "ohm_afg": s_load("worker_4_early_modern_imperial/ohm_afghanistan_transcaucasia_1736_1918.geojson", 0.01),
    "ohm_mag": s_load("worker_4_early_modern_imperial/ohm_maghreb_egypt_sudan_1500_1918.geojson", 0.01),
    "ohm_arab": s_load("worker_4_early_modern_imperial/ohm_arabia_gulf_1500_1918.geojson", 0.01),
    "hdv_pal43": s_load("worker_4_early_modern_imperial/hdv_palestine_1843_districts_1843.geojson", 0.001),
    "hdv_snj96": s_load("worker_4_early_modern_imperial/hdv_palestine_1896_sanjak_1896.geojson", 0.002),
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
    "are_195": s_load("worker_6_modern_evolution/gadm41_ARE_2.geojson", 0.0005),
    "bhr_180": s_load("worker_6_modern_evolution/hdx_codab_bhr_adm2.geojson", 0.0002),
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
    "dejure_years": dejure_years,
    "defacto_years": defacto_years,
    "layers": layers,
    "svea_med": svea_med,
    "gb_adm1": gb_adm1,
    "gb_adm2": gb_adm2,
    "adm2_parents": adm2_parents,
    "lineage": lineage,
    "census_store": census_store,
    "ips_vill_pops": ips_vill_pops,
  }


def load_defacto_z1 (arg0_yr, arg1_src):
  """Strictly z_index = 1 fallback from coastal-complete `atlas_defacto` (skipping cartoon blobs)."""
  from shapely.geometry import box
  dys = arg1_src["defacto_years"]
  if not dys or arg0_yr < -3500:
    return []
  nearest = min(dys, key=lambda d: abs(d - arg0_yr))
  if abs(nearest - arg0_yr) > 250:
    return []
  # Avoid future-year tag (> yr + 15) inside source string
  tag_yr = min(nearest, arg0_yr)
  feats = load_geojson(os.path.join(DEFACTO_DIR, f"defacto_{nearest}.geojson"), arg1_clip_g=arg1_src["hb_union"], arg2_min_area=0.02)
  out = []
  for i, (pr, g) in enumerate(feats):
    nm = clean_latin_name(pr.get("name") or "")
    if not nm:
      continue
    # Remove synthetic cartoon Garamantes oval in Sahara & clip straight-corridor Ma'in above 18N
    if "garamant" in nm.lower() and g.geom_type == "Polygon" and len(g.exterior.coords) <= 32:
      continue
    if "ma'in" in nm.lower() or "main" == nm.lower():
      g = safe_geom(g.intersection(box(42.0, 12.0, 50.0, 18.2)))
      if g is None or g.area < 0.05:
        continue
    out.append({
      "code": f"df_{tag_yr}_{i:03d}",
      "name": nm,
      "country": "DEFACTO_Z1",
      "geom": g,
      "source": "atlas_defacto_hgis",
      "source_year": nearest,
      "border_source": "primary_hgis",
      "z_index": 1,
      "population": None,
    })
  return out


def load_dejure_z2 (arg0_yr, arg1_src):
  """Coastal-complete `atlas_dejure` at z_index = 2."""
  dys = arg1_src["dejure_years"]
  if not dys or arg0_yr < -3500:
    return []
  nearest = min(dys, key=lambda d: abs(d - arg0_yr))
  if abs(nearest - arg0_yr) > 250:
    return []
  feats = load_geojson(os.path.join(DEJURE_DIR, f"dejure_{nearest}.geojson"), arg1_clip_g=arg1_src["hb_union"], arg2_min_area=0.02)
  out = []
  for i, (pr, g) in enumerate(feats):
    nm = clean_latin_name(pr.get("name") or pr.get("Name") or f"Polity_{i}")
    out.append({
      "code": f"dj_{i:03d}",
      "name": nm,
      "country": nm[:18],
      "geom": g,
      "source": "atlas_dejure_hgis",
      "source_year": nearest,
      "border_source": "primary_hgis",
      "z_index": 2,
      "population": None,
    })
  return out


def features_to_units (arg0_feats, arg1_prefix, arg2_name_keys, arg3_source_label, arg4_source_year, arg5_z_index=3, arg6_country="HIST", arg7_yr_filter=None, arg8_pad=0, arg9_pop_key=None, arg10_is_island=False, arg11_border_src="primary_hgis", arg12_explicit_name=None):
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
      "is_island": arg10_is_island,
    })
  return out


def build_reconstructed_historical_units (arg0_yr, arg1_src, arg2_iso3_filter=None, arg3_clip_map=None):
  """Emits historical sub-administrative divisions from attested census polygons (`handbook_historical_subadmin_matched`)
  and 1831 Mahmud II / 1575 Barkan Ottoman surveys with `border_source='border_pool_reconstructed'`."""
  store = arg1_src["census_store"]
  gb1 = arg1_src["gb_adm1"]
  out = []

  def union_kw (iso3, kws):
    gs = [g for nm, g in gb1.get(iso3, {}).items() if any(k in hcl.norm_key(nm) for k in kws)]
    return u_union(*gs)

  # 1. 1575 Barkan Anadolu Eyalet (used for 1600)
  if arg0_yr == 1600:
    anadolu_g = union_kw("TUR", ["istanbul", "kocaeli", "sakarya", "bursa", "balikesir", "canakkale", "bilecik", "kutahya", "eskisehir", "afyon", "izmir", "aydin", "manisa", "denizli", "mugla", "usak", "antalya", "isparta", "burdur", "ankara", "kirikkale", "cankiri", "bolu", "duzce", "zonguldak", "karabuk", "bartin", "kastamonu", "sinop", "corum"])
    if anadolu_g is not None:
      out.append({
        "code": "ott_1575_anadolu",
        "name": "Anadolu Eyalet",
        "country": "OTT",
        "geom": anadolu_g,
        "source": "barkan_1953_ottoman_tahrir_1570_1580",
        "source_year": 1575,
        "border_source": "border_pool_reconstructed",
        "z_index": 3,
        "population": 3362560.0,
      })
    return out

  # 2. 1831 Mahmud II Ottoman Census (Karpat 1985) for yr == 1830
  if arg0_yr == 1830:
    specs_1831 = [
      ("Eyalet of Anadolu", 4767752.0, ["istanbul", "kocaeli", "sakarya", "bursa", "balikesir", "canakkale", "bilecik", "kutahya", "eskisehir", "afyon", "izmir", "aydin", "manisa", "denizli", "mugla", "usak", "antalya", "isparta", "burdur", "ankara", "kirikkale", "cankiri", "bolu", "duzce", "zonguldak", "karabuk", "bartin", "kastamonu", "sinop"]),
      ("Eyalet of Karaman", 527406.0, ["konya", "karaman", "aksaray", "nigde", "nevsehir", "kirsehir", "kayseri", "yozgat"]),
      ("Eyalet of Sivas", 655380.0, ["sivas", "tokat", "amasya", "corum", "samsun", "ordu"]),
      ("Eyalet of Adana", 183700.0, ["adana", "mersin", "icel", "osmaniye", "hatay"]),
      ("Eyalet of Trabzon", 273104.0, ["trabzon", "rize", "giresun", "gumushane", "bayburt", "artvin"]),
      ("Eyalet of Childir", 156720.0, ["ardahan", "erzurum"]),
      ("Eyalet of Kars", 39482.0, ["kars", "igdir"]),
    ]
    for idx, (nm, pop_v, kws) in enumerate(specs_1831):
      g = union_kw("TUR", kws)
      if g is not None:
        out.append({
          "code": f"ott1831_{idx:02d}",
          "name": nm,
          "country": "OTT",
          "geom": g,
          "source": "karpat_1985_ottoman_census_1831",
          "source_year": 1831,
          "border_source": "border_pool_reconstructed",
          "z_index": 3,
          "population": pop_v,
        })

  # 3. Early Modern 1800..1870 Egypt (1800 Description de l'Egypte & 1846 Muhammad Ali Census -> 1882) & 1857-1872 Algeria
  if 1800 <= arg0_yr <= 1870:
    # Egypt 3 mudiriya macro-regions (Cairo/Alexandria, Lower Egypt, Upper Egypt)
    for e_nm in ("Cairo, Alexandria & Suez Canal Muhafazas", "Lower Egypt (Nile Delta Mudiriyas)", "Upper Egypt (Sa'id & Frontier Mudiriyas)"):
      rec = store["hist"].get(e_nm)
      if rec:
        pop_v, src_yr = hcl.interpolate_series(rec["pops"], arg0_yr, arg2_max_extrap_years=5)
        g = safe_geom(shape(rec["geometry"]))
        if pop_v is not None and g is not None:
          out.append({
            "code": f"egy_em_{len(out):02d}",
            "name": clean_latin_name(e_nm),
            "country": "EGY",
            "geom": g,
            "source": "description_de_legypte_1800_and_muhammad_ali_1846",
            "source_year": src_yr or arg0_yr,
            "border_source": "border_pool_reconstructed",
            "z_index": 3,
            "population": pop_v,
          })
    # French Algeria 1857, 1862, 1872 Departments (1860-1870)
    if arg0_yr in (1860, 1870):
      alg_specs = [
        ("Departement d'Alger", {1857: 902800, 1862: 974500, 1872: 758000}, ["algiers", "alger", "blida", "tipaza", "boumerdes", "tizi ouzou", "bouira", "medea", "chlef", "ain defla", "djelfa", "msila", "laghouat"]),
        ("Departement d'Oran", {1857: 1181500, 1862: 1402000, 1872: 513000}, ["oran", "tlemcen", "ain temouchent", "sidi bel abbes", "mostaganem", "relizane", "mascara", "saida", "naama", "bayadh", "tiaret", "tissemsilt"]),
        ("Departement de Constantine", {1857: 593700, 1862: 622600, 1872: 953000}, ["constantine", "annaba", "skikda", "jijel", "bejaia", "setif", "bordj", "batna", "khenchela", "tebessa", "oum bouaghi", "guelma", "souk ahras", "tarf", "mila", "biskra"]),
      ]
      for idx, (nm, p_series, kws) in enumerate(alg_specs):
        g = union_kw("DZA", kws)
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
            "z_index": 3,
            "population": pv,
          })
    return out
  if arg0_yr < 1880:
    return out

  # 4. 1880..1940 historical matched divisions
  # Use space-filling DZA 48-wilaya unions for colonial Algeria departments (zero interior grey holes!)
  if arg2_iso3_filter is None or "DZA" in arg2_iso3_filter:
    dz_col_specs = [
      ("Département d'Alger (Central Algeria)", ["algiers", "alger", "blida", "tipaza", "boumerdes", "tizi ouzou", "bouira", "medea", "chlef", "ain defla", "djelfa", "msila"]),
      ("Département d'Oran (Western Algeria)", ["oran", "tlemcen", "ain temouchent", "sidi bel abbes", "mostaganem", "relizane", "mascara", "saida", "naama", "bayadh", "tiaret", "tissemsilt"]),
      ("Département de Constantine (Eastern Algeria)", ["constantine", "annaba", "skikda", "jijel", "bejaia", "setif", "bordj", "batna", "khenchela", "tebessa", "oum bouaghi", "guelma", "souk ahras", "tarf", "mila", "biskra"]),
      ("Territoires du Sud (Algerian Sahara)", ["tamanrasset", "adrar", "bechar", "tindouf", "ouargla", "ghardaia", "oued", "illizi", "laghouat"]),
    ]
    for idx, (dnm, kws) in enumerate(dz_col_specs):
      rec = store["hist"].get(dnm)
      gu = union_kw("DZA", kws)
      if rec and gu is not None:
        pop_v, src_yr = hcl.interpolate_series(rec["pops"], arg0_yr, arg2_max_extrap_years=12)
        if pop_v is not None:
          out.append({
            "code": f"hist_dza_{idx:02d}",
            "name": clean_latin_name(dnm),
            "country": "DZA",
            "geom": gu,
            "source": clean_latin_name(rec["source"] or "recensement_general_algerie").lower().replace(" ", "_"),
            "source_year": src_yr or arg0_yr,
            "border_source": "border_pool_reconstructed",
            "z_index": 3,
            "population": pop_v,
          })

  for nm, rec in store["hist"].items():
    iso3 = rec["iso3"]
    if arg2_iso3_filter is not None and iso3 not in arg2_iso3_filter:
      continue
    if iso3 in ("CYP", "DZA"):
      continue  # CYP handled by 6 colonial districts; DZA handled by space-filling union above
    pop_v, src_yr = hcl.interpolate_series(rec["pops"], arg0_yr, arg2_max_extrap_years=12)
    if pop_v is None:
      continue
    g = safe_geom(shape(rec["geometry"]))
    if g is None:
      continue
    if arg3_clip_map and iso3 in arg3_clip_map and arg3_clip_map[iso3] is not None:
      g = safe_geom(g.intersection(arg3_clip_map[iso3]))
      if g is None or g.area < 0.01:
        continue
    # Strictly epoch-appropriate contemporaneous nomenclature (zero post-1912/1920 anachronisms in 1880-1910!)
    disp_nm = clean_latin_name(nm)
    if arg0_yr <= 1911:
      if "Morocco (French" in disp_nm:
        disp_nm = "Sultanate of Morocco (Alawi Regions)"
      elif "Italian Libya" in disp_nm:
        disp_nm = "Ottoman Tripolitania, Cyrenaica & Fezzan"
    if arg0_yr <= 1917:
      if "Northern, Coastal & Negev" in disp_nm:
        disp_nm = "Ottoman Sanjaks of Akka & Nablus (Beirut Vilayet)"
      elif "Jerusalem, Hebron, Nablus" in disp_nm:
        disp_nm = "Mutasarrifate of Jerusalem (Ottoman)"
      elif "Transjordan" in disp_nm:
        disp_nm = "Ottoman Sanjaks of Karak & Balqa (Syria Vilayet)"
    out.append({
      "code": f"hist_{iso3.lower()}_{len(out):02d}",
      "name": disp_nm,
      "country": iso3,
      "geom": g,
      "source": clean_latin_name(rec["source"] or "historical_census_archive").lower().replace(" ", "_"),
      "source_year": src_yr or arg0_yr,
      "border_source": "border_pool_reconstructed",
      "z_index": 3,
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
        pv, sy = hcl.lookup_adm1_pop(store, "DZA", nm, arg1_yr, arg4_max_extrap=14)
        out.append({
          "code": f"dza62_{i:02d}", "name": nm, "country": "DZA", "geom": gu,
          "source": "census_algeria_1960_1966", "source_year": sy or arg1_yr,
          "border_source": "border_pool_reconstructed", "z_index": 4, "population": pv,
        })
    return out

  if arg0_iso3 == "DZA" and arg1_yr >= 2019:
    # 58 wilayas: bind 10 new 2019 Saharan wilayas' 2008 RGPH commune sums and subtract from 1984 parent wilayas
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
        pv, sy = hcl.lookup_adm1_pop(store, "DZA", nm, arg1_yr, arg4_max_extrap=18)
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
      pv, sy = hcl.lookup_adm1_pop(store, "IRQ", nm, arg1_yr, arg4_max_extrap=12)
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
      pv, sy = hcl.lookup_adm1_pop(store, "LBY", nm, arg1_yr, arg4_max_extrap=12)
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
          # Try exact group name or parenthetical or sum of member pops
          pv, sy = hcl.lookup_adm1_pop(store, arg0_iso3, grp_nm, arg1_yr, arg4_max_extrap=15)
          if pv is None:
            m_par = re.search(r"\(([^)]+)\)", grp_nm)
            if m_par:
              pv, sy = hcl.lookup_adm1_pop(store, arg0_iso3, m_par.group(1), arg1_yr, arg4_max_extrap=15)
          if pv is None and len(members) == 1:
            pv, sy = hcl.lookup_adm1_pop(store, arg0_iso3, members[0], arg1_yr, arg4_max_extrap=15)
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
          pv, sy = hcl.lookup_adm1_pop(store, arg0_iso3, nm, arg1_yr, arg4_max_extrap=15)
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
  extrap_win = 18 if arg0_iso3 in ("DZA", "LBY") else 12

  out = []
  for i, (nm, gs) in enumerate(sorted(groups.items())):
    gu = u_union(*gs)
    if gu is None:
      continue
    ctag = arg0_iso3
    if arg0_iso3 == "YEM" and arg1_yr < 1990:
      ctag = "YEM_S" if nm in yem_s else "YEM_N"
    # Handle OMN pre-2011 merged names ("Al Batinah", "Ash Sharqiyah")
    lookup_nm = nm
    if arg0_iso3 == "OMN" and arg1_yr < 2011:
      if nm == "Al Batinah South":
        lookup_nm = "Al Batinah"
      elif nm == "Ash Sharqiyah South":
        lookup_nm = "Ash Sharqiyah"
    pv, sy = hcl.lookup_adm1_pop(store, arg0_iso3, lookup_nm, arg1_yr, arg4_max_extrap=extrap_win)
    out.append({
      "code": f"{ctag.lower()}_l_{i:03d}",
      "name": clean_latin_name(lookup_nm),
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
  """Assembles strictly contemporaneous, non-anachronistic HGIS units & enumerations for `arg0_yr`."""
  L = arg1_src["layers"]
  store = arg1_src["census_store"]

  # 1. BRONZE & IRON AGE ANCHORS (-3000, -2500, -2000, -1500, -1000)
  if arg0_yr <= -1000:
    units = load_defacto_z1(arg0_yr, arg1_src) + load_dejure_z2(arg0_yr, arg1_src)
    units += features_to_units(L["ohm_bc"], "ohm_bc", ["name"], "ohm_ancient_bc", arg0_yr, 2, "ANCIENT", arg7_yr_filter=arg0_yr, arg8_pad=300)
    units += features_to_units(L["ohm_egypt_nomes"], "egyn", ["name"], "ohm_egypt_nomes", arg0_yr, 3, "EGYPT", arg7_yr_filter=arg0_yr, arg8_pad=300)
    if arg0_yr <= -2000:
      units += features_to_units(L["hw_sumer"], "sumer", ["Name", "NAME"], "harvard_worldmap_sumerians", arg0_yr, 3, "MESOP")
    if -2200 <= arg0_yr <= -1500:
      units += features_to_units(L["hw_babyl"], "babyl", ["Name", "NAME"], "harvard_worldmap_babylonia", arg0_yr, 3, "MESOP")
      units += features_to_units(L["hw_hitt"], "hitt", ["Name", "NAME"], "harvard_worldmap_hittites", arg0_yr, 3, "ANATOLIA")
    if -1500 <= arg0_yr <= -1000:
      units += features_to_units(L["ram_egypt"], "ram2", ["Name", "name", "Uzemi", "Region"], "ramesses_ii_egypt", arg0_yr, 3, "EGYPT")
    if arg0_yr == -1000:
      units += features_to_units(L["ur_assyr"], "assyr", ["Name", "NAME", "Empire"], "harvard_neo_assyria", arg0_yr, 3, "ASSYRIA", arg12_explicit_name="Neo-Assyrian Empire")
    return units

  # 2. CLASSICAL & LATE ANTIQUE (-600..600 CE): Kiepert permitted strictly <= 600 CE!
  if -600 <= arg0_yr <= 600:
    units = load_defacto_z1(arg0_yr, arg1_src) + load_dejure_z2(arg0_yr, arg1_src)
    if arg0_yr < 0:
      units += features_to_units(L["ohm_bc"], "ohm_bc", ["name"], "ohm_ancient_bc", arg0_yr, 2, "ANCIENT", arg7_yr_filter=arg0_yr, arg8_pad=150)
    if arg0_yr == -600:
      units += features_to_units(L["ohm_egypt_nomes"], "egyn", ["name"], "ohm_egypt_nomes", arg0_yr, 3, "EGYPT", arg7_yr_filter=arg0_yr, arg8_pad=200)
      units += features_to_units(L["ur_assyr"], "assyr", ["Name", "NAME", "Empire"], "harvard_neo_assyria", arg0_yr, 3, "ASSYRIA", arg12_explicit_name="Neo-Assyrian Empire")
      units += features_to_units(L["kiepert_sat"], "satr", ["Name", "Persia_satrapy"], "tufts_kiepert_near_east", arg0_yr, 2, "ANE")
    elif -550 <= arg0_yr <= -350:
      units += features_to_units(L["kiepert_sat"], "satr", ["Name", "Persia_satrapy"], "tufts_kiepert_achaemenid_satrapies", arg0_yr, 3, "ACHAEMENID")
      units += features_to_units(L["ohm_egypt_nomes"], "egyn", ["name"], "ohm_egypt_nomes", arg0_yr, 3, "EGYPT", arg7_yr_filter=arg0_yr, arg8_pad=200)
    elif -300 <= arg0_yr <= -100:
      units += features_to_units(L["kiepert_all"], "cls_reg", ["Name"], "tufts_kiepert_atlas_antiquus", arg0_yr, 2, "HELLENISTIC")
      units += features_to_units(L["ohm_class"], "ohm_cl", ["name"], "ohm_classical_polities", arg0_yr, 2, "HELLENISTIC", arg7_yr_filter=arg0_yr, arg8_pad=50)
      if arg0_yr == -300:
        units += features_to_units(L["alex_emp"], "alex", ["NEWDIO_", "ID"], "awmc_alexanders_empire", arg0_yr, 3, "HELLENISTIC")
      else:
        units += features_to_units(L["hellenistic"], "hell", ["KINGDOM_NAME"], "harvard_cga_hellenistic", arg0_yr, 3, "HELLENISTIC")
      if arg0_yr == -100:
        units += features_to_units(L["ohm_roman"], "ohm_rm", ["name"], "ohm_roman_provinces", arg0_yr, 3, "ROMAN", arg7_yr_filter=arg0_yr, arg8_pad=50)
    elif arg0_yr == 0:
      units += features_to_units(L["kiepert_all"], "cls_reg", ["Name"], "tufts_kiepert_atlas_antiquus", arg0_yr, 2, "CLASSICAL")
      units += features_to_units(L["awmc_14"], "awmc14", ["inferred_province", "Name", "name", "id"], "awmc_roman_provinces_ce14", 14, 3, "ROMAN")
      units += features_to_units(L["ohm_roman"], "ohm_rm", ["name"], "ohm_roman_provinces", arg0_yr, 3, "ROMAN", arg7_yr_filter=0, arg8_pad=30)
    elif arg0_yr in (100, 200):
      units += features_to_units(L["kiepert_all"], "cls_reg", ["Name"], "tufts_kiepert_atlas_antiquus", arg0_yr, 2, "CLASSICAL")
      units += features_to_units(L["barrington_117"], "bar117", ["Roman_Province"], "barrington_map100_ce117", 117, 3, "ROMAN")
      units += features_to_units(L["darmc_117"], "darmc117", ["PROV_NAME", "DIOCESE"], "harvard_darmc_roman_ce117", 117, 3, "ROMAN")
      if arg0_yr == 200:
        units += features_to_units(L["awmc_200"], "awmc200", ["inferred_province", "Name", "name", "id"], "awmc_roman_severan_ce200", 200, 3, "ROMAN")
    elif arg0_yr == 300:
      units += features_to_units(L["kiepert_all"], "cls_reg", ["Name"], "tufts_kiepert_atlas_antiquus", arg0_yr, 2, "CLASSICAL")
      units += features_to_units(L["darmc_303"], "darmc303", ["PROV_NAME", "DIOCESE"], "harvard_darmc_diocletian_ce303", 303, 3, "ROMAN")
    elif arg0_yr == 400:
      units += features_to_units(L["kiepert_all"], "cls_reg", ["Name"], "tufts_kiepert_atlas_antiquus", arg0_yr, 2, "LATE_ANTIQUE")
      units += features_to_units(L["nd_400"], "nd400", ["Name", "diocese"], "awmc_notitia_dignitatum_ce400", 400, 3, "ROMAN")
    else:  # 500, 600
      units += features_to_units(L["kiepert_all"], "cls_reg", ["Name"], "tufts_kiepert_atlas_antiquus", arg0_yr, 2, "LATE_ANTIQUE")
      units += features_to_units(L["nd_400"], "nd400", ["Name", "diocese"], "awmc_notitia_dignitatum_ce400", 400, 3, "BYZANTINE")
      units += features_to_units(L["darmc_500"], "darmc500", ["PROV_NAME", "DIOCESE"], "harvard_darmc_hierokles_ce500", 500, 3, "BYZANTINE")
      if arg0_yr == 600:
        units += features_to_units(L["byz_555"], "byz555", ["Name"], "worldmap_byzantine_ce555", 555, 3, "BYZANTINE", arg12_explicit_name="Byzantine Empire")
        units += features_to_units(L["ohm_roman"], "ohm_rm", ["name"], "ohm_byzantine_provinces", 600, 3, "BYZANTINE", arg7_yr_filter=600, arg8_pad=25)
    return units

  # 3. ISLAMIC & MEDIAEVAL ERAS (700..1400): ZERO Kiepert!
  if 700 <= arg0_yr <= 1400:
    units = load_defacto_z1(arg0_yr, arg1_src) + load_dejure_z2(arg0_yr, arg1_src)
    units += features_to_units(L["ohm_med"], "ohm_md", ["name"], "ohm_mediaeval_polities", arg0_yr, 2, "MEDIAEVAL", arg7_yr_filter=arg0_yr, arg8_pad=30)
    units += features_to_units(arg1_src["svea_med"].get(arg0_yr, []), f"svea{arg0_yr}", ["name"], f"svea_detailed_borders_{arg0_yr}", arg0_yr, 3, "MEDIAEVAL")
    eur_key = {700: "eur_700", 800: "eur_700", 900: "eur_900", 1000: "eur_1000", 1100: "eur_1100", 1200: "eur_1100", 1300: "eur_1300", 1400: "eur_1300"}[arg0_yr]
    eur_clean = [(pr, g) for pr, g in L[eur_key] if g.bounds[2] < 50.7]
    units += features_to_units(eur_clean, f"eur{arg0_yr}", ["SHORT_NAME", "LONG_NAME"], f"euratlas_{eur_key}", arg0_yr, 3, "MEDIAEVAL")
    if arg0_yr in (1100, 1200):
      units += features_to_units(L["darmc_crus"], "crus", ["Name", "NAME"], "harvard_darmc_crusader_states", arg0_yr, 3, "CRUSADER")
    return units

  # 4. EARLY MODERN & IMPERIAL ERA (1500..1870)
  if 1500 <= arg0_yr <= 1870:
    units = load_defacto_z1(arg0_yr, arg1_src) + load_dejure_z2(arg0_yr, arg1_src)
    if arg0_yr == 1500:
      eur15_clean = [(pr, g) for pr, g in L["eur_1500"] if g.bounds[2] < 50.7]
      units += features_to_units(eur15_clean, "eur1500", ["SHORT_NAME", "LONG_NAME"], "euratlas_1500", 1500, 3, "EARLY_MOD")

    for key, tag in (("ohm_ott", "OTT"), ("ohm_iran", "IRN"), ("ohm_afg", "AFG"), ("ohm_mag", "MAG"), ("ohm_arab", "ARA")):
      units += features_to_units(L[key], f"ohm_{tag.lower()}", ["name"], f"ohm_polities_{tag.lower()}", arg0_yr, 2, tag, arg7_yr_filter=arg0_yr, arg8_pad=10)
    if arg0_yr >= 1840:
      units += features_to_units(L["ohm_1850"], "ohm50", ["name"], "ohm_mena_polities", 1850, 2, "EMOD", arg7_yr_filter=arg0_yr, arg8_pad=20)

    units += features_to_units(L["ohm_eyal"], "eyal", ["name"], "ohm_ottoman_eyalets", arg0_yr, 2, "OTTOMAN", arg7_yr_filter=arg0_yr, arg8_pad=15)
    if 1810 <= arg0_yr <= 1845:
      units += features_to_units(L["imp_1820s"], "imp20", ["Name_trs", "Admin_2nd"], "harvard_imperiia_transcaucasia_1820s", 1825, 3, "RUS_IMP")
    elif arg0_yr >= 1850:
      units += features_to_units(L["imp_1856"], "imp56", ["Name_eng", "Name_trs", "NAMEENG", "Name", "name"], "harvard_imperiia_transcaucasia_1856", 1856, 3, "RUS_IMP")
    if arg0_yr >= 1840:
      units += features_to_units(L["hdv_pal43"], "pal43", ["name", "Name"], "harvard_dataverse_palestine_1843", 1843, 3, "OTTOMAN")
    # Attested historical enumerations (1575 Barkan Anadolu in 1600; 1831 Mahmud II in 1830; 1872 Algeria)
    units += build_reconstructed_historical_units(arg0_yr, arg1_src)
    return units

  # 5. LATE IMPERIAL CENSUS ERA (1880..1910)
  if 1880 <= arg0_yr <= 1910:
    units = load_defacto_z1(arg0_yr, arg1_src) + load_dejure_z2(arg0_yr, arg1_src)
    cs_key = "cs_1890" if arg0_yr < 1895 else ("cs_1900" if arg0_yr < 1905 else "cs_1910")
    ohm_key = "ohm_1885" if arg0_yr < 1895 else ("ohm_1900" if arg0_yr < 1905 else "ohm_1910")
    units += features_to_units(L[cs_key], f"cs{arg0_yr}", ["cntry_name"], "cshapes2_hgis", arg0_yr, 2, "IMP")
    ohm_mena_clean = [(pr, g) for pr, g in L[ohm_key] if "cyprus" not in str(pr.get("name") or "").lower()]
    units += features_to_units(ohm_mena_clean, f"ohm{arg0_yr}", ["name"], "ohm_mena_polities", arg0_yr, 2, "IMP")
    ohm_eyal_clean = [(pr, g) for pr, g in L["ohm_eyal"] if "cyprus" not in str(pr.get("name") or "").lower()]
    units += features_to_units(ohm_eyal_clean, "eyal", ["name"], "ohm_ottoman_vilayets", arg0_yr, 2, "OTTOMAN", arg7_yr_filter=arg0_yr, arg8_pad=15)

    # Reconstructed Ottoman, Egypt, Maghreb historical census units (z=3)
    units += build_reconstructed_historical_units(arg0_yr, arg1_src)
    # Imperiia 1897 Transcaucasia Guberniyas with exact POPALL
    units += features_to_units(L["imp_1897"], "imp97", ["NAMEENG", "NAMERUS"], "harvard_imperiia_1897_census", 1897, 3, "RUS_IMP", arg9_pop_key="POPALL")
    # British Cyprus 6 Districts with exact decennial census (1881, 1891, 1901, 1911)
    for u in features_to_units(L["cyp_brit6"], "cypb", ["shapeName", "name"], "census_cyprus_colonial", arg0_yr, 3, "CYP", arg10_is_island=True):
      pv, sy = hcl.lookup_adm1_pop(store, "CYP", u["name"], arg0_yr, arg4_max_extrap=10)
      u["population"] = pv
      u["source_year"] = sy or arg0_yr
      units.append(u)
    return units

  # 6. INTERWAR & MANDATE ERA (1920, 1930, 1940)
  if arg0_yr in (1920, 1930, 1940):
    units = load_defacto_z1(arg0_yr, arg1_src)
    cs_key = {1920: "cs_1920", 1930: "cs_1930", 1940: "cs_1940"}[arg0_yr]
    ohm_key = {1920: "ohm_1920", 1930: "ohm_1930", 1940: "ohm_1940"}[arg0_yr]
    units += features_to_units(L[cs_key], f"cs{arg0_yr}", ["cntry_name"], "cshapes2_hgis", arg0_yr, 2, "INT")
    units += features_to_units(L[ohm_key], f"ohm{arg0_yr}", ["name"], "ohm_mena_polities", arg0_yr, 2, "INT")

    # Turkey provinces (popstat_turkey-division starts 1927; Hatay in Mandate Syria for 1920/1930, Turkey in 1940)
    for u in apply_lineage_adm1("TUR", 1950, arg1_src):
      if arg0_yr < 1939 and "hatay" in u["name"].lower():
        continue
      pv, sy = hcl.lookup_adm1_pop(store, "TUR", u["name"], arg0_yr, arg4_max_extrap=10)
      units.append({**u, "z_index": 3, "population": pv, "source": "census_turkstat_1927_1940", "source_year": sy or arg0_yr})

    # Egypt, Iraq, Iran, Afghanistan, Tunisia, Libya interwar provincial divisions (only when attested censuses exist at arg0_yr)
    populated_interwar = set()
    for iso_i in ("EGY", "IRQ", "IRN", "AFG", "TUN", "LBY"):
      iso_units = []
      for u in apply_lineage_adm1(iso_i, 1950, arg1_src):
        pv, sy = hcl.lookup_adm1_pop(store, iso_i, u["name"], arg0_yr, arg4_max_extrap=15)
        iso_units.append({**u, "z_index": 3, "population": pv, "source": f"interwar_census_{iso_i.lower()}"})
      if sum(1 for u in iso_units if u["population"] is not None) >= max(2, len(iso_units) // 3):
        units += iso_units
        populated_interwar.add(iso_i)

    # Historical matched units for Algeria, Morocco, Tunisia, Libya, Egypt, Iraq (1920-1930)
    hist_isos = {"DZA", "MAR", "TUN", "LBY", "EGY", "IRQ"} - populated_interwar
    units += build_reconstructed_historical_units(arg0_yr, arg1_src, arg2_iso3_filter=hist_isos)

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
          "border_source": "primary_hgis", "z_index": 3, "population": pv,
        })

    # IPS Mandate Palestine 16 Sub-Districts (1922, 1931 & 1945 Village Statistics censuses)
    pal_c_yr = 1922 if arg0_yr <= 1925 else (1931 if arg0_yr <= 1936 else 1945)
    pal_pop_map = arg1_src.get("ips_vill_pops", {}).get(pal_c_yr, {})
    pal_pop_key = "SUM_TotalPopulation" if arg0_yr >= 1937 else None
    for pu in features_to_units(L["ips_pal16"], "pal16", ["Sub_d_nm", "District"], "ips_mandate_palestine_16", pal_c_yr, 3, "MAND_PAL", arg9_pop_key=pal_pop_key):
      if pu["population"] is None:
        nk = hcl.norm_key(pu["name"])
        if nk in pal_pop_map:
          pu["population"] = float(pal_pop_map[nk])
      units.append(pu)

    # British Cyprus 6 Districts (1921, 1931, 1946 censuses)
    for u in features_to_units(L["cyp_brit6"], "cypc", ["shapeName", "name"], "census_cyprus_colonial", arg0_yr, 3, "CYP", arg10_is_island=True):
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
        "border_source": "primary_hgis", "z_index": 4 if lvl >= 4 else 3, "population": pv,
      })
    return units

  # 7. MODERN & CONTEMPORARY EVOLUTION (1950..2026 — ALL 77 HYDE YEARS!)
  units = []
  lineage_isos = ["TUR", "IRN", "DZA", "IRQ", "YEM", "LBY", "AFG", "EGY", "SYR", "JOR", "LBN", "TUN", "OMN", "MAR", "SAU", "KWT", "QAT", "BHR", "ARE"]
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
    # Azerbaijan: use 79 rayons (78/79 matched!) cleanly inside post-Soviet AZE
    for i, (nm, g) in enumerate(arg1_src["gb_adm2"].get("AZE", [])):
      pv, sy = hcl.lookup_adm2_pop(store, "AZE", nm, arg0_yr, arg4_max_extrap=10)
      units.append({
        "code": f"aze_r_{i:02d}", "name": clean_latin_name(nm), "country": "AZE", "geom": g,
        "source": "census_azstat_rayons", "source_year": sy or arg0_yr,
        "border_source": "primary_hgis", "z_index": 4, "population": pv,
      })

  # Israel & Palestine (1949 Armistice, 1967-1981 Sinai, 1995-2026 governorates)
  for i, (nm, g) in enumerate(sorted(arg1_src["gb_adm1"].get("ISR", {}).items())):
    pv, sy = hcl.lookup_adm1_pop(store, "ISR", nm, arg0_yr, arg4_max_extrap=10)
    units.append({
      "code": f"isr_a1_{i:02d}", "name": clean_latin_name(nm), "country": "ISR", "geom": g,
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
    if lvl <= 2:
      continue
    if "northern region" in nl:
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

  # High-Resolution ADM2 Detail (2015..2026) per-ADM1 completeness gate:
  # Only upgrade a parent ADM1 to its ADM2 children when 100% of its ADM2 children have unique
  # non-duplicated enumerations reconciling with the parent ADM1 total (prevents grey ADM2 holes
  # and eliminates the -56.2M 2015 population collapse).
  if arg0_yr >= 2015:
    adm2_countries = ["TUR", "IRN", "EGY", "AFG", "GEO", "SAU", "OMN", "MAR", "ISR", "LBN"]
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
            "code": f"{iso3.lower()}_a2_{i:04d}", "name": clean_latin_name(nm), "country": iso3,
            "geom": g, "source": f"census_{iso3.lower()}_adm2", "source_year": sy or arg0_yr,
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


def rasterise_z_stack_clean (arg0_units, arg1_domain_mask, arg2_land_area, arg3_fill_coast=True, arg4_fill_holes=80):
  """Zero-scanline vectorised rasterisation obeying z-order, enclosed-hole filling, and sliver absorption."""
  id_grid = np.zeros((GRID_H, GRID_W), dtype=np.int32)
  ordered = sorted(
    [u for u in arg0_units if u.get("geom") is not None and not u["geom"].is_empty],
    key=lambda u: (int(u.get("z_index", 2)), -float(u["geom"].area))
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

  # Pin representative points of starved z >= 4 units (small island/enclave)
  present = set(np.unique(id_grid).tolist())
  for u in ordered:
    uid = u["id"]
    if uid in present or int(u.get("z_index", 2)) < 4:
      continue
    rp = u["geom"].representative_point()
    rr, cc = latlon_to_rc(rp.y, rp.x)
    if arg1_domain_mask[rr, cc]:
      id_grid[rr, cc] = uid

  # Heal 1-row scanline bridges
  gap_rows = (id_grid[1:-1, :] == 0) & (id_grid[:-2, :] > 0) & (id_grid[2:, :] > 0) & (id_grid[:-2, :] == id_grid[2:, :])
  if np.any(gap_rows):
    ys, xs = np.where(gap_rows)
    for ry, rx in zip(ys, xs):
      if arg1_domain_mask[ry + 1, rx]:
        id_grid[ry + 1, rx] = id_grid[ry, rx]

  # Fill enclosed interior holes
  vsu.fill_interior_land_holes(id_grid, arg1_domain_mask, arg4_fill_holes)

  # For full-coverage modern/imperial eras (>= 1880), dilate 1-4 px coastal/gap pixels inside domain_mask
  if arg3_fill_coast:
    for _ in range(6):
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
    vsu.fill_interior_land_holes(id_grid, arg1_domain_mask, 160)

  # Absorb tiny non-island/non-city-state slivers (< 4 px) into touching neighbour (8-conn, else nearest <= 6px or clear isolated)
  island_names = {"djerba", "marmara", "bozcaada", "gokceada", "adalar", "failaka", "bubiyan", "arwad", "masirah", "socotra", "qeshm", "kish", "hormuz"}
  unique_ids, counts = np.unique(id_grid, return_counts=True)
  for uid, cnt in zip(unique_ids, counts):
    if uid <= 0 or cnt >= 4:
      continue
    u = uid_to_unit.get(int(uid), {})
    if hcl.norm_key(u.get("name", "")) in island_names:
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
      # Check within 6 pixels for nearest foreground territory on coastal peninsula fragments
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
          or any(k in u["name"].lower() for k in ("cairo", "qahirah", "alexandria", "beirut", "damascus", "gaza", "tel aviv", "bahrain", "capital", "hawalli"))
        ):
          u["is_city_state"] = True
        else:
          u["population"] = None

  return id_grid, ordered, km2_map


def main ():
  # Optional `--years` allows incremental regeneration of specific years without re-rendering unchanged epochs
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
        "reason": "Pre-state Palaeolithic, Mesolithic, and Neolithic/Chalcolithic societies in MENA, Anatolia, Iran, and Caucasia lacked territorial sub-administrative divisions or cadastres.",
        "attested_earliest_year": -3000,
      })
    elif yr < -600 and yr not in BRONZE_IRON_ANCHORS:
      skipped_rows.append({
        "year": yr,
        "reason": "Intermediate Bronze/Early Iron Age century lacking distinct attested HGIS sub-administrative boundary snapshots outside anchored -3000/-2500/-2000/-1500/-1000 horizons.",
        "attested_earliest_year": -3000,
      })
    else:
      emitted_years.append(yr)

  vsu.write_skipped_years_json(HGIS_ROOT, "HANDBOOK", skipped_rows)
  print(f"[2] Canonical HYDE years: total={len(all_hyde)}, emitted={len(emitted_years)}, skipped={len(skipped_rows)}", flush=True)

  # Structural geometry cache across identical post-1950 boundary epochs (rebinds per-year census pops!)
  post1950_breaks = [
    1950, 1953, 1954, 1957, 1958, 1960, 1962, 1963, 1964, 1966, 1967, 1969,
    1972, 1973, 1974, 1975, 1976, 1977, 1979, 1980, 1981, 1982, 1983, 1984,
    1985, 1988, 1989, 1990, 1991, 1992, 1993, 1994, 1995, 1996, 1997, 1998,
    1999, 2000, 2001, 2003, 2004, 2006, 2009, 2010, 2011, 2013, 2014, 2015,
    2017, 2019,
  ]
  island_names = {"djerba", "marmara", "bozcaada", "gokceada", "adalar", "failaka", "bubiyan", "arwad", "masirah", "socotra", "qeshm", "kish", "hormuz"}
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
    units = build_epoch_units(yr, src)
    for u in units:
      if hcl.norm_key(u.get("name", "")) in island_names:
        u["is_island"] = True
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
          if hcl.norm_key(u_copy.get("name", "")) in island_names:
            u_copy["is_island"] = True
          pop_v = u_copy.get("population")
          if pop_v is not None and km2_map.get(uid_i, 0.0) > 0:
            dens = pop_v / km2_map[uid_i]
            if dens > 23000.0:
              if (
                (int(u_copy.get("z_index", 0)) >= 4 and km2_map[uid_i] <= 5000.0 and dens <= 180000.0)
                or any(k in u_copy["name"].lower() for k in ("cairo", "qahirah", "alexandria", "beirut", "damascus", "gaza", "tel aviv", "bahrain", "capital", "hawalli"))
              ):
                u_copy["is_city_state"] = True
              else:
                u_copy["population"] = None
          ordered.append(u_copy)
    else:
      id_grid, ordered, km2_map = rasterise_z_stack_clean(
        units, domain_mask, land_area, arg3_fill_coast=(yr >= 1880), arg4_fill_holes=(2500 if 1500 <= yr < 1880 else (800 if yr >= 1500 else 80))
      )
      if ep_key is not None:
        geom_cache[ep_key] = (id_grid, [(u["id"], u["code"]) for u in ordered], km2_map)
    srcs_used = sorted({u["source"] for u in ordered if u.get("source")})
    png_p = os.path.join(RASTER_DIR, f"subadmin_id_{yr}.png")
    meta_p = os.path.join(RASTER_DIR, f"subadmin_meta_{yr}.json")
    meta = vsu.write_subadmin_raster_and_meta(
      id_grid, ordered, png_p, meta_p, "HANDBOOK", yr, srcs_used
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
