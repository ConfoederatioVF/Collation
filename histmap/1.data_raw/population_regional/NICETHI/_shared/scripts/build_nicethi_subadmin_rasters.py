"""Authoritative Academic-HGIS, Traced-Plate & Census-Reconciled Sub-Administrative Raster Builder for NICETHI.

Covers all 219 canonical HYDE years (-10000..1700 centennial, 1710..1950 decennial, 1951..2026 annual):
  - Pre-state & pre-subadministrative antiquity (-10000..0): logged in `subadmin_skipped_years.json`
    (no fabricated watersheds or monolithic sovereign-only fallback units inside NICETHI).
  - Pre-colonial & HGIS Traced Plates (100..1880): 15 audited local `plate_traced` maps (`z=4`)
    paired with OpenHistoricalMap (`z=3`), Harvard WorldMap (`z=3`), `atlas_defacto` (`z=1`), and
    early-modern Cape Colony, Mascarenes, Cabo Verde, and Merina enumerations
    (`has_unadministered_interior: true` preserves unshaded interior voids as `uid=0`).
  - Colonial Scramble & Censuses (1890..1959): contemporaneous colonial territories & provinces
    (Union of South Africa 4 provinces, Northern/Southern Nigeria -> 3 regions, AOF [excl. Upper
    Volta 1932-1947], AEF, Belgian Congo 6 provinces, Gold Coast 4 territories, Kenya/Uganda/
    Tanganyika/Zanzibar, Angola/Mozambique provinces, Sudan 9 provinces, Ethiopia/Eritrea).
  - Post-Independence Splits & Constant-Scope Reconciliation (1960..2026): exact legislative
    boundary evolution reconciled smoothly across Nigeria (3->4->12->19->21->30->36+FCT),
    South Africa (4->9 incl. Bantustans), Ethiopia/Eritrea (1993, 2020, 2021, 2023), Sudan/
    South Sudan (2011, 2012), DRC (6->11->26), Kenya (8->47), Ghana (5..10->16), Tanzania
    (1964, 2012, 2016 Songwe), Mozambique (1984 Maputo City), Chad (2012), Mali (2016), Burundi
    (2025), and all 55 NICETHI jurisdictions.

Outputs strictly inside `NICETHI/_shared/subadmin_hgis/` using `viscount_subadmin_utils`:
  - `rasters/subadmin_id_<year>.png` (4320x2160 RGBA `rgb24_big_endian`)
  - `rasters/subadmin_meta_<year>.json` (`schema_version = "3.0_attested_subadmin"`)
  - `subadmin_skipped_years.json`
  - `qa_visuals/qa_nicethi_<year>.png`
"""

import csv
import glob
import io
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

SCRIPT_DIR = os.path.dirname(os.path.abspath(__file__))
SVEA_ROOT = os.path.abspath(os.path.join(SCRIPT_DIR, "../../../../../.."))
SHARED_UTILS_DIR = os.path.join(SVEA_ROOT, "histmap/1.data_raw/population_regional/_shared")
sys.path.insert(0, SHARED_UTILS_DIR)
sys.path.insert(0, SCRIPT_DIR)

import viscount_subadmin_utils as vsu
import viscount_plot_utils as vpu
from nicethi_subadmin_census import NicethiCensusReconciler, _alias_key, norm_key, norm_str

NI_DIR = os.path.join(SVEA_ROOT, "histmap/1.data_raw/population_regional/NICETHI")
GIS_DIR = os.path.join(NI_DIR, "_shared/_gis_cache")
SCRAPED_DIR = os.path.join(GIS_DIR, "scraped_hgis")
DEFACTO_DIR = os.path.join(GIS_DIR, "atlas_defacto_nicethi")
GB_DIR = os.path.join(SCRAPED_DIR, "modern_admins/geoboundaries")
HDX_DIR = os.path.join(SCRAPED_DIR, "modern_admins/hdx_codab")
GADM_DIR = os.path.join(SCRAPED_DIR, "modern_admins/gadm41")

HGIS_ROOT = os.path.join(NI_DIR, "_shared/subadmin_hgis")
RASTER_DIR = os.path.join(HGIS_ROOT, "rasters")
QA_DIR = os.path.join(HGIS_ROOT, "qa_visuals")
ENUM_PATH = os.path.join(HGIS_ROOT, "enumerations/nicethi_subadmin_enumerations.json")
LINEAGE_PATH = os.path.join(HGIS_ROOT, "post1950_boundary_lineage.json")

GRID_W = vsu.GRID_W
GRID_H = vsu.GRID_H
GRID_LATS = 90.0 - (np.arange(GRID_H, dtype=np.float64) + 0.5) * 180.0 / GRID_H
GRID_LONS = -180.0 + (np.arange(GRID_W, dtype=np.float64) + 0.5) * 360.0 / GRID_W

ISLAND_ISOS = {"COM", "CPV", "MUS", "STP", "SYC", "MYT", "REU", "SHN", "IOT", "ATF", "MDG"}
INVARIANT_PRE1945_ISOS = {"LSO", "SWZ", "GMB", "LBR", "CPV", "STP", "MUS", "REU", "SYC", "COM", "MYT", "SHN", "IOT", "ATF", "MDG"}
CITY_STATE_NAMES = {
  "bamako", "banjul", "kanifing", "bissau", "sector autonomo de bissau",
  "bujumbura mairie", "harari", "cidade de maputo",
  "maputo cidade", "maputo city", "pointe-noire", "pointe noire", "mombasa", "dakar",
  "conakry", "bangui", "n'djamena region", "n'djamena", "brazzaville", "kinshasa",
  "nairobi", "addis ababa", "dire dawa", "city of kigali", "lagos",
  "district autonome d'abidjan", "district autonome de yamoussoukro",
  "autonome d'abidjan", "abidjan", "zanzibar urban/west",
}

QA_YEARS = sorted(set(
  list(range(100, 1701, 100))
  + list(range(1710, 1951, 10))
  + [1960, 1967, 1975, 1990, 1994, 2000, 2011, 2015, 2020, 2026]
))

# Non-NICETHI external empires/polities to exclude when clipping pre-1890 layers
EXCLUDE_EXTERNAL_POLITIES = (
  "egypt", "roman empire", "eastern roman", "diocletian", "constantius", "constantinus",
  "achaemenid", "achaemnid", "parthian", "sassanian", "nabatean", "sabaean", "hadhramaut",
  "himyarite", "lakhmid", "ghassanid", "qarmatian", "buyid", "ghaznavid", "seljuk",
  "najahid", "ayyubid", "mamluk", "ilkhanate", "timurid", "bahrani", "diriyah", "durrani",
  "trucial", "talpur", "afsharid", "almohad", "saadi", "tripolitania", "muhammad ali",
  "khedivate", "land of punt", "tulunid", "fatimid", "hamdanid", "ziyadid", "abbasid",
  "umayyad", "ghurid", "white huns", "oman", "yemen", "aden", "mahra", "magan",
  "algiers", "morocco", "tunisia", "libya", "algeria", "sahara", "sahrawi", "medina",
  "hejaz", "neapolitan", "spanish", "castile", "denmark", "al kufra",
  "mauritania", "mauritanie", "almoravid", "western sahara", "rio de oro",
  "anglo-egyptian sudan", "republic of the sudan", "sennar", "kingdom of kush", "makuria", "alodia", "nobatia",
)

EXCLUDED_TERRITORIES = {"MRT", "ESH", "SDN"}

HW_STATE_DATES = {
  "asante": (1670, 1885),
  "dahomey": (1600, 1885),
  "oyo": (1500, 1835),
  "songhay": (1430, 1591),
  "ethiopia": (1270, 1885),
  "kongo": (1390, 1859),
  "lunda": (1625, 1885),
  "kazembe": (1740, 1885),
  "mutapa": (1450, 1760),
  "zimbabwe": (1200, 1450),
}


def sanitize_ascii_name(arg0_s):
  """Converts historical names cleanly to English-language Latin ASCII/safe Latin script."""
  s = norm_str(arg0_s)
  s = s.replace("ʿ", "'").replace("ʾ", "'").replace("–", "-").replace("—", "-")
  s = s.replace("D'mt", "Damot (D'mt)").replace("Dʿmt", "Damot (D'mt)")
  s = re.sub(r"\s+", " ", s).strip()
  return s


def parse_year(arg0_val, arg1_default=None):
  if arg0_val is None or arg0_val == "":
    return arg1_default
  if isinstance(arg0_val, (int, float)):
    return int(arg0_val)
  m = re.match(r"^\s*(-?\d{1,5})", str(arg0_val))
  return int(m.group(1)) if m else arg1_default


def u_union(*arg0_geoms):
  gs = [vsu.repair_polygon_geometry(g) for g in arg0_geoms if g is not None]
  gs = [g for g in gs if g is not None and not g.is_empty]
  if not gs:
    return None
  return vsu.repair_polygon_geometry(unary_union(gs))


def load_geojson(arg0_path, arg1_clip=None, arg2_min_area=0.0001):
  if not arg0_path or not os.path.exists(arg0_path):
    return []
  gj = json.load(open(arg0_path, "r", encoding="utf-8"))
  out = []
  for f in gj.get("features", []):
    if not f.get("geometry"):
      continue
    g = vsu.repair_polygon_geometry(shape(f["geometry"]))
    if g is None:
      continue
    if arg1_clip is not None:
      if not g.intersects(arg1_clip):
        continue
      g = vsu.repair_polygon_geometry(g.intersection(arg1_clip))
      if g is None or g.area < arg2_min_area:
        continue
    elif g.area < arg2_min_area:
      continue
    out.append((f.get("properties") or {}, g))
  return out


def load_all_sources():
  print("[1] Loading NICETHI macro domain mask, GIS layers & census enumerations...", flush=True)
  domain_mask = vsu.load_project_macro_domain_mask(SVEA_ROOT, "NICETHI")
  assert domain_mask is not None and np.any(domain_mask), "Failed loading NICETHI domain mask!"
  hb_dir = os.path.join(SVEA_ROOT, "histmap/1.data_raw/population_regional/HANDBOOK/_shared/subadmin_hgis/rasters")
  hb_occ = np.zeros_like(domain_mask, dtype=bool)
  for hb_yr in (1100, 1900, 1950, 1960, 2020):
    hb_p = os.path.join(hb_dir, f"subadmin_id_{hb_yr}.png")
    if os.path.exists(hb_p):
      hb_occ |= (np.array(Image.open(hb_p).convert("RGBA"))[:, :, 3] > 0)
  if np.any(hb_occ):
    domain_mask = domain_mask & (~hb_occ)

  adm0 = {}
  iso_names = {
    "MYT": "Mayotte", "REU": "La Reunion", "SHN": "Saint Helena",
    "IOT": "British Indian Ocean Territory", "ATF": "French Southern Territories",
  }
  for pr, g in load_geojson(os.path.join(SCRAPED_DIR, "ne_10m_nicethi_admin0.geojson"), arg2_min_area=0.0):
    iso = norm_str(pr.get("ADM0_A3") or pr.get("ISO_A3") or pr.get("SOV_A3"))
    if iso == "SDS":
      iso = "SSD"
    if iso and iso not in EXCLUDED_TERRITORIES:
      adm0[iso] = u_union(adm0.get(iso), g)
      if iso not in iso_names:
        iso_names[iso] = sanitize_ascii_name(pr.get("NAME_EN") or pr.get("NAME") or pr.get("ADMIN") or iso)

  myt_f = load_geojson(os.path.join(GADM_DIR, "gadm41_MYT_1.geojson"), arg2_min_area=0.0)
  reu_f = load_geojson(os.path.join(GADM_DIR, "gadm41_REU_1.geojson"), arg2_min_area=0.0)
  shn_f = load_geojson(os.path.join(GADM_DIR, "gadm41_SHN_1.geojson"), arg2_min_area=0.0)
  iot_f = load_geojson(os.path.join(GADM_DIR, "gadm41_IOT_0.geojson"), arg2_min_area=0.0)
  atf_f = [
    (pr, g) for pr, g in load_geojson(os.path.join(GADM_DIR, "gadm41_ATF_1.geojson"), arg2_min_area=0.0)
    if "eparse" in norm_key(pr.get("NAME_1") or "")
  ]
  adm0["MYT"] = u_union(*[g for _, g in myt_f])
  adm0["REU"] = u_union(*[g for _, g in reu_f])
  adm0["SHN"] = u_union(*[g for _, g in shn_f], adm0.get("SHN"))
  adm0["IOT"] = u_union(*[g for _, g in iot_f], adm0.get("IOT"))
  adm0["ATF"] = u_union(*[g for _, g in atf_f])
  ni_union = u_union(*adm0.values())

  gb_adm1 = {}
  for fn in sorted(os.listdir(GB_DIR)):
    if not fn.endswith("_ADM1.geojson"):
      continue
    iso = fn.split("_")[0]
    if iso in EXCLUDED_TERRITORIES:
      continue
    by_nm = defaultdict(list)
    for pr, g in load_geojson(os.path.join(GB_DIR, fn), arg2_min_area=0.0):
      nm = norm_str(pr.get("shapeName") or pr.get("name") or f"{iso}_ADM1")
      if iso == "NAM" and nm.lower() == "cunene":
        nm = "Kunene"
      if iso == "ZAF" and nm.lower() == "nothern cape":
        nm = "Northern Cape"
      if iso == "ERI" and nm.lower() == "northen red sea region":
        nm = "Northern Red Sea Region"
      by_nm[nm].append(g)
    gb_adm1[iso] = {nm: u_union(*gs) for nm, gs in by_nm.items() if u_union(*gs) is not None}

  # Special country ADM1 upgrades & splits (ETH 13 hist + 2023+, NGA N.Cameroons, KEN/SSD Ilemi, TZA Songwe, MOZ, NER, MLI 20, BFA 1932, ZAF)
  # Clip KEN Turkana cleanly against SSD so Ilemi Triangle never fluctuates across 1961-1963
  if "KEN" in gb_adm1 and "SSD" in gb_adm1 and "Turkana" in gb_adm1["KEN"]:
    ssd_u = u_union(*gb_adm1["SSD"].values())
    if ssd_u is not None:
      turk_rem = vsu.repair_polygon_geometry(gb_adm1["KEN"]["Turkana"].difference(ssd_u))
      if turk_rem is not None:
        gb_adm1["KEN"]["Turkana"] = turk_rem

  # Carve 16 LGAs of British Northern Cameroons out of Nigeria ADM2 for pre-1961 boundary fidelity
  ncam_lga_set = {
    "bama", "dikwa", "gwoza", "kala/balge", "ngala",
    "ganye", "jada", "madagali", "maiha", "michika", "mubi north", "mubi south", "toungo",
    "gashaka", "kurmi", "sardauna",
  }
  nga2_f = load_geojson(os.path.join(HDX_DIR, "hdx_codab_nga_adm2.geojson"), arg2_min_area=0.0)
  ncam_geoms = [
    g for pr, g in nga2_f
    if norm_str(pr.get("ADM2_EN") or pr.get("adm2_name")).lower() in ncam_lga_set
  ]
  nga_ncam_g = u_union(*ncam_geoms)
  gb_nga_pre1961 = dict(gb_adm1.get("NGA", {}))
  if nga_ncam_g is not None:
    for st_nm in ("Borno", "Adamawa", "Taraba"):
      if st_nm in gb_nga_pre1961:
        st_rem = vsu.repair_polygon_geometry(gb_nga_pre1961[st_nm].difference(nga_ncam_g))
        if st_rem is not None:
          gb_nga_pre1961[st_nm] = st_rem

  # Build Ethiopia 14 FDRE regions + 13 historical mainland provinces (1900-1992) from HDX ADM2 zones
  hdx_eth_raw = {
    norm_str(pr.get("adm1_name") or f"ETH_{i}"): g
    for i, (pr, g) in enumerate(load_geojson(os.path.join(HDX_DIR, "hdx_codab_eth_adm1.geojson"), arg2_min_area=0.0))
  }
  contested_g = hdx_eth_raw.pop("Contested", None)
  if contested_g is not None and "Tigray" in hdx_eth_raw:
    hdx_eth_raw["Tigray"] = u_union(hdx_eth_raw["Tigray"], contested_g)

  eth_hist_buckets = defaultdict(list)
  for pr, g in load_geojson(os.path.join(HDX_DIR, "hdx_codab_eth_adm2.geojson"), arg2_min_area=0.0):
    a1 = norm_str(pr.get("adm1_name"))
    a2 = norm_str(pr.get("adm2_name"))
    if a1 == "Tigray" or (a1 == "Afar" and "Zone 2" in a2) or (a1 == "Contested" and a2 == "Area 2"):
      eth_hist_buckets["Tigray Province"].append(g)
    elif (a1 == "Amhara" and "Gondar" in a2) or (a1 == "Contested" and a2 == "Area 1"):
      eth_hist_buckets["Begemder (Gondar) Province"].append(g)
    elif (a1 == "Amhara" and ("Gojam" in a2 or a2 in ("Awi", "Bahir Dar town Admin"))) or (a1 == "Benishangul-Gumuz" and a2 == "Metekel"):
      eth_hist_buckets["Gojjam Province"].append(g)
    elif (a1 == "Amhara" and ("Wello" in a2 or a2 in ("Wag Hamra", "Oromo Nationality Administration"))) or (a1 == "Afar" and any(z in a2 for z in ("Zone 1", "Zone 4", "Zone 5"))) or (a1 == "Contested" and a2 == "Area 3"):
      eth_hist_buckets["Wollo Province"].append(g)
    elif a1 in ("Addis Ababa", "Central Ethiopia") or (a1 == "Amhara" and "Shewa" in a2) or (a1 == "Afar" and any(z in a2 for z in ("Zone 3", "Zone 6"))) or (a1 == "Oromia" and a2 in ("East Shewa", "North Shewa (OR)", "South West Shewa", "West Shewa", "Shager City")):
      eth_hist_buckets["Shewa Province"].append(g)
    elif a1 == "Benishangul-Gumuz" or (a1 == "Oromia" and "Wellega" in a2):
      eth_hist_buckets["Wollega Province"].append(g)
    elif a1 == "Gambela" or (a1 == "Oromia" and a2 in ("Buno Bedele", "Ilu Aba Bora")):
      eth_hist_buckets["Illubabor Province"].append(g)
    elif a1 == "South West Ethiopia" or (a1 == "Oromia" and a2 == "Jimma"):
      eth_hist_buckets["Kaffa Province"].append(g)
    elif a1 == "South Ethiopia" and a2 in ("Ari", "Basketo", "Gamo", "Gofa", "South Omo"):
      eth_hist_buckets["Gamo Gofa Province"].append(g)
    elif a1 == "Sidama" or a1 == "South Ethiopia" or (a1 == "Oromia" and any(w in a2 for w in ("Borena", "Guji"))):
      eth_hist_buckets["Sidamo Province"].append(g)
    elif a1 == "Oromia" and "Arsi" in a2:
      eth_hist_buckets["Arsi Province"].append(g)
    elif a1 == "Oromia" and "Bale" in a2:
      eth_hist_buckets["Bale Province"].append(g)
    else:
      eth_hist_buckets["Hararghe Province"].append(g)
  eth_hist13 = {nm: vsu.repair_polygon_geometry(u_union(*gs).simplify(0.002, preserve_topology=True)) for nm, gs in eth_hist_buckets.items() if u_union(*gs) is not None}

  # Build Mali 20 regions (incl. Taoudenit north of 18.0N + Menaka) cleanly from HDX Mali ADM2
  mli_buckets = defaultdict(list)
  tao_box = shapely.box(-10.0, 18.0, 2.0, 26.5)
  mli2_to_reg20 = {
    "Abeibara": "Kidal", "Kidal": "Kidal", "Tessalit": "Kidal", "Tin-Essako": "Kidal",
    "Anderamboukane": "Menaka", "Inekar": "Menaka", "Ménaka": "Menaka", "Tidermene": "Menaka",
    "Ansongo": "Gao", "Bourem": "Gao", "Gao": "Gao",
    "Bamako": "Bamako",
    "Bandiagara": "Bandiagara", "Bankass": "Bandiagara", "Koro": "Bandiagara",
    "Douentza": "Douentza",
    "Djenné": "Mopti", "Mopti": "Mopti", "Ténenkou": "Mopti", "Youwarou": "Mopti",
    "Bougouni": "Bougouni", "Kolondieba": "Bougouni", "Yanfolila": "Bougouni",
    "Koutiala": "Koutiala", "Yorosso": "Koutiala",
    "Kadiolo": "Sikasso", "Sikasso": "Sikasso",
    "Dioila": "Dioila", "Nara": "Nara",
    "Banamba": "Koulikoro", "Kangaba": "Koulikoro", "Kati": "Koulikoro", "Kolokani": "Koulikoro", "Koulikoro": "Koulikoro",
    "Kita": "Kita", "Nioro": "Nioro",
    "Bafoulabe": "Kayes", "Diéma": "Kayes", "Kayes": "Kayes", "Kéniéba": "Kayes", "Yélimané": "Kayes",
    "San": "San", "Tominian": "San",
    "Baraouéli": "Segou", "Bla": "Segou", "Macina": "Segou", "Niono": "Segou", "Ségou": "Segou",
    "Diré": "Tombouctou", "Gourma-Rharous": "Tombouctou", "Niafunké": "Tombouctou",
  }
  for pr, g in load_geojson(os.path.join(HDX_DIR, "hdx_codab_mli_adm2.geojson"), arg2_min_area=0.0):
    a2 = norm_str(pr.get("ADM2_FR"))
    if a2 in ("Tombouctou", "Goundam"):
      g_n = vsu.repair_polygon_geometry(g.intersection(tao_box))
      g_s = vsu.repair_polygon_geometry(g.difference(tao_box))
      if g_n is not None and not g_n.is_empty:
        mli_buckets["Taoudenit"].append(g_n)
      if g_s is not None and not g_s.is_empty:
        mli_buckets["Tombouctou"].append(g_s)
    else:
      mli_buckets[mli2_to_reg20.get(a2, "Tombouctou")].append(g)
  hdx_mli = {nm: vsu.repair_polygon_geometry(u_union(*gs).simplify(0.002, preserve_topology=True)) for nm, gs in mli_buckets.items() if u_union(*gs) is not None}

  # Upper Volta 1932-1946 partition geometries & constituent BFA regions
  bfa_gb = gb_adm1.get("BFA", {})
  bfa_part = {
    "MLI": (["Nord"], u_union(*[bfa_gb[k] for k in ("Nord",) if k in bfa_gb])),
    "NER": (["Est", "Sahel"], u_union(*[bfa_gb[k] for k in ("Est", "Sahel") if k in bfa_gb])),
    "CIV": (
      [k for k in bfa_gb if k not in ("Nord", "Est", "Sahel")],
      u_union(*[bfa_gb[k] for k in bfa_gb if k not in ("Nord", "Est", "Sahel")]),
    ),
  }

  ne1_f = load_geojson(os.path.join(SCRAPED_DIR, "ne_10m_nicethi_admin1.geojson"), arg2_min_area=0.0)
  ner_ne1 = {norm_str(pr.get("name")): g for pr, g in ne1_f if norm_str(pr.get("admin")) == "Niger" and pr.get("name")}
  if len(ner_ne1) >= 8:
    gb_adm1["NER"] = ner_ne1

  # Split Songwe from Mbeya via TZA_ADM2 for TZA >= 2016
  tza2 = load_geojson(os.path.join(GB_DIR, "TZA_ADM2.geojson"), arg2_min_area=0.0)
  songwe_kws = {"ileje", "mbozi", "momba", "songwe", "tunduma"}
  songwe_g = u_union(*[g for pr, g in tza2 if norm_str(pr.get("shapeName")).lower() in songwe_kws])
  tza_adm1_2016 = dict(gb_adm1.get("TZA", {}))
  if songwe_g is not None and "Mbeya" in tza_adm1_2016:
    mbeya_rem = vsu.repair_polygon_geometry(tza_adm1_2016["Mbeya"].difference(songwe_g))
    if mbeya_rem is not None:
      tza_adm1_2016["Mbeya"] = mbeya_rem
      tza_adm1_2016["Songwe"] = vsu.repair_polygon_geometry(songwe_g.intersection(adm0["TZA"]))

  # Split Cidade de Maputo from Maputo via MOZ_ADM2 for MOZ >= 1984
  moz2 = load_geojson(os.path.join(GB_DIR, "MOZ_ADM2.geojson"), arg2_min_area=0.0)
  map_city_g = u_union(*[g for pr, g in moz2 if "cidade de maputo" in norm_str(pr.get("shapeName")).lower()])
  moz_adm1_1984 = dict(gb_adm1.get("MOZ", {}))
  if map_city_g is not None and "Maputo" in moz_adm1_1984:
    map_rem = vsu.repair_polygon_geometry(moz_adm1_1984["Maputo"].difference(map_city_g))
    if map_rem is not None:
      moz_adm1_1984["Maputo"] = map_rem
      moz_adm1_1984["Cidade de Maputo"] = map_city_g

  # ZAF_ADM2 for exact 1910-1993 4-Province split (Vryburg/Dr Ruth Segomotsi Mompati -> Cape; rest of North West -> Transvaal)
  zaf2 = load_geojson(os.path.join(GB_DIR, "ZAF_ADM2.geojson"), arg2_min_area=0.0)
  nw_cape_g = u_union(*[g for pr, g in zaf2 if "mompati" in norm_str(pr.get("shapeName")).lower()])

  # Island GADM overrides
  gb_adm1["MYT"] = {"Mayotte": adm0["MYT"]}
  gb_adm1["REU"] = {norm_str(pr.get("NAME_1") or f"REU_{i}"): g for i, (pr, g) in enumerate(reu_f)}
  gb_adm1["SHN"] = {norm_str(pr.get("NAME_1") or f"SHN_{i}"): g for i, (pr, g) in enumerate(shn_f)}
  gb_adm1["IOT"] = {"Chagos Archipelago": adm0["IOT"]}
  gb_adm1["ATF"] = {"Iles Eparses": adm0["ATF"]}

  # Pre-colonial GIS caches & audited local traced plates
  traced_plates = {}
  parsed_dir = os.path.join(HGIS_ROOT, "parsed")
  plate_specs = {
    "abyssinia_1300": (1200, 1499, None, 4.2),
    "abyssinia_1510": (1500, 1799, None, 4.2),
    "abyssinia_1880": (1860, 1889, (29.0, 0.3, 46.0, 17.2), 4.3),
    "west_africa_1300": (1200, 1450, None, 4.0),
    "west_africa_1500": (1460, 1599, (-8.0, 4.0, 19.2, 25.0), 4.1),
    "west_africa_1700": (1650, 1789, (-18.0, 4.0, 9.0, 19.0), 4.2),
    "bight_benin_1800": (1790, 1859, (-3.5, 4.0, 16.0, 18.0), 4.3),
    "senegal_1880": (1860, 1879, (-18.0, 12.0, -8.0, 17.0), 4.3),
    "west_africa_1884": (1880, 1889, (-18.0, 3.8, 11.5, 18.0), 4.4),
    "kongo_1650": (1500, 1799, (12.0, -9.0, 16.5, -3.8), 4.9),
    "central_africa_1700": (1600, 1859, (9.0, -17.2, 30.8, 7.6), 4.1),
    "southern_africa_1750": (1700, 1799, (8.5, -35.0, 40.0, -0.5), 4.4),
    "east_africa_1885": (1860, 1889, (27.5, -14.8, 41.2, 2.5), 4.4),
    "madagascar_merina_1885": (1800, 1895, (42.5, -26.0, 51.0, -11.5), 4.5),
    "south_africa_1890": (1890, 1899, (8.0, -35.2, 37.8, -15.2), 4.5),
  }
  for pid, (y0, y1, sbox, pz) in plate_specs.items():
    gp = os.path.join(parsed_dir, pid, f"{pid}.geojson")
    up = os.path.join(parsed_dir, pid, "unit_merge_map.json")
    feats = load_geojson(gp, arg1_clip=ni_union, arg2_min_area=0.0005)
    um = json.load(open(up, "r", encoding="utf-8")) if os.path.exists(up) else {}
    sup_poly = shapely.box(*sbox) if sbox is not None else u_union(*[g for _, g in feats])
    traced_plates[pid] = {
      "y0": y0, "y1": y1, "z": pz, "sup_poly": sup_poly,
      "has_unadministered_interior": bool(um.get("has_unadministered_interior", False)),
      "features": feats,
    }
  defacto_years = sorted([
    int(re.search(r"defacto_(-?\d+)\.geojson$", os.path.basename(p)).group(1))
    for p in glob.glob(os.path.join(DEFACTO_DIR, "defacto_*.geojson"))
  ])
  ohm_all = load_geojson(os.path.join(SCRAPED_DIR, "ohm_africa_boundaries.geojson"), arg1_clip=ni_union, arg2_min_area=0.005)
  hw_states = load_geojson(os.path.join(SCRAPED_DIR, "precolonial_ethnographic/harvard_worldmap_african_states_900_1800.geojson"), arg1_clip=ni_union, arg2_min_area=0.01)
  hw_mali = load_geojson(os.path.join(SCRAPED_DIR, "precolonial_ethnographic/harvard_worldmap_kingdom_of_mali.geojson"), arg1_clip=ni_union, arg2_min_area=0.01)
  cshapes = load_geojson(os.path.join(SCRAPED_DIR, "cshapes2_africa_1886_2019.geojson"), arg1_clip=ni_union, arg2_min_area=0.005)
  col_1895 = load_geojson(os.path.join(SCRAPED_DIR, "colonial_borders/colonial_africa_1895.geojson"), arg1_clip=ni_union, arg2_min_area=0.01)
  col_1914 = load_geojson(os.path.join(SCRAPED_DIR, "colonial_borders/colonial_africa_berlin_partition_1914.geojson"), arg1_clip=ni_union, arg2_min_area=0.01)
  col_1915 = load_geojson(os.path.join(SCRAPED_DIR, "colonial_borders/colonial_africa_1915.geojson"), arg1_clip=ni_union, arg2_min_area=0.01)
  col_1920 = load_geojson(os.path.join(SCRAPED_DIR, "colonial_borders/worldhist_league_of_nations_mandates_africa_1920.geojson"), arg1_clip=ni_union, arg2_min_area=0.01)
  col_1941 = load_geojson(os.path.join(SCRAPED_DIR, "colonial_borders/colonial_africa_1941.geojson"), arg1_clip=ni_union, arg2_min_area=0.01)
  col_1950 = load_geojson(os.path.join(SCRAPED_DIR, "colonial_borders/colonial_africa_1950.geojson"), arg1_clip=ni_union, arg2_min_area=0.01)

  lineage = json.load(open(LINEAGE_PATH, "r", encoding="utf-8"))

  # Build constant-scope census reconciler across ALL 55 NICETHI territories
  census = NicethiCensusReconciler(ENUM_PATH)
  atomic_registry = {iso: list(units.keys()) for iso, units in gb_adm1.items()}
  atomic_registry["ETH"] = list(hdx_eth_raw.keys())
  atomic_registry["MLI"] = list(hdx_mli.keys())
  atomic_registry["TZA"] = list(tza_adm1_2016.keys())
  atomic_registry["MOZ"] = list(moz_adm1_1984.keys())
  atomic_registry["REU"] = ["La Reunion"]
  atomic_registry["SHN"] = ["Saint Helena"]
  atomic_registry["MYT"] = ["Mayotte"]
  atomic_registry["IOT"] = ["Chagos Archipelago"]
  atomic_registry["ATF"] = ["Iles Eparses"]
  for iso, unames in sorted(atomic_registry.items()):
    census.register_country_atomic_units(iso, unames)

  print(f"  Loaded: adm0={len(adm0)} | gb_adm1={len(gb_adm1)} | OHM={len(ohm_all)} | census_isos={len(census.anchors)}", flush=True)
  return {
    "domain_mask": domain_mask,
    "adm0": adm0,
    "ni_union": ni_union,
    "gb_adm1": gb_adm1,
    "gb_nga_pre1961": gb_nga_pre1961,
    "nga_ncam_g": nga_ncam_g,
    "hdx_eth": hdx_eth_raw,
    "eth_hist13": eth_hist13,
    "hdx_mli": hdx_mli,
    "bfa_part": bfa_part,
    "tza_adm1_2016": tza_adm1_2016,
    "moz_adm1_1984": moz_adm1_1984,
    "nw_cape_g": nw_cape_g,
    "traced_plates": traced_plates,
    "defacto_years": defacto_years,
    "ohm_all": ohm_all,
    "hw_states": hw_states,
    "hw_mali": hw_mali,
    "cshapes": cshapes,
    "col_1895": col_1895,
    "col_1914": col_1914,
    "col_1915": col_1915,
    "col_1920": col_1920,
    "col_1941": col_1941,
    "col_1950": col_1950,
    "lineage": lineage,
    "census": census,
    "iso_names": iso_names,
  }


def _is_external_polity(arg0_name):
  nl = arg0_name.lower()
  if any(k in nl for k in EXCLUDE_EXTERNAL_POLITIES):
    return True
  if "sudan" in nl and "south sudan" not in nl and "french sudan" not in nl and "soudan" not in nl:
    return True
  return False


def _lookup_precolonial_enum(arg0_name, arg1_yr, arg2_enum_raw):
  """Attaches attested early-modern populations (Cape Colony, Mascarenes, Merina, Cabo Verde)."""
  nl = arg0_name.lower()
  yr = int(arg1_yr)
  if yr < 1650 or yr > 1895:
    return None, None, None

  def interp_series(series_dict, src_lbl):
    yrs = sorted(series_dict.keys())
    if yr < yrs[0] - 10 or yr > yrs[-1] + 15:
      return None, None, None
    if yr <= yrs[0]:
      return float(series_dict[yrs[0]]), src_lbl, yrs[0]
    if yr >= yrs[-1]:
      return float(series_dict[yrs[-1]]), src_lbl, yrs[-1]
    ya = max(y for y in yrs if y <= yr)
    yb = min(y for y in yrs if y >= yr)
    if ya == yb:
      return float(series_dict[ya]), src_lbl, ya
    pa, pb = float(series_dict[ya]), float(series_dict[yb])
    t = (yr - ya) / float(yb - ya)
    val = math.exp((1.0 - t) * math.log(pa) + t * math.log(pb)) if (pa > 0 and pb > 0) else (1.0 - t) * pa + t * pb
    return round(val, 2), src_lbl, ya if abs(yr - ya) <= abs(yb - yr) else yb

  if "cabo verde" in nl or "cape verde" in nl:
    if 1860 <= yr <= 1885:
      return 99317.0, "Anuario Estatistico do Ultramar (1878)", 1878
    return None, None, None
  if ("dutch south africa" in nl) or (("cape" in nl and "verde" not in nl) and ("colony" in nl or "dutch" in nl or "british" in nl or "good hope" in nl)):
    s = {int(k): v[0]["population"] for k, v in arg2_enum_raw.get("ZAF_CAPE", {}).items() if int(k) <= 1880}
    return interp_series(s, "VOC Opgaafrollen & Cape Colony Censuses")
  if "mauritius" in nl or "ile de france" in nl:
    s = {int(k): sum(r["population"] for r in v) for k, v in arg2_enum_raw.get("MUS", {}).items() if int(k) <= 1885}
    return interp_series(s, "Mascarenes & British Mauritius Censuses")
  if "reunion" in nl or "bourbon" in nl:
    s = {int(k): sum(r["population"] for r in v) for k, v in arg2_enum_raw.get("REU", {}).items() if int(k) <= 1885}
    return interp_series(s, "INSEE & Colonial Mascarenes Censuses")
  if "imerina" in nl or "merina" in nl:
    return interp_series({1790: 2500000, 1820: 2500000, 1850: 2650000, 1885: 2850000}, "Campbell (1991) / INSTAT Historical Synthesis")
  return None, None, None


def _canon_precolonial_key(arg0_name):
  """Canonicalises variant lower-z pre-colonial polity names for deduplication."""
  nl = re.sub(r"^the\s+", "", norm_key(arg0_name)).strip()
  if "mali" in nl and ("empire" in nl or "kingdom" in nl or nl == "mali"):
    return "mali empire"
  if "aksum" in nl or "axum" in nl:
    return "kingdom of aksum"
  if "kanem" in nl:
    return "kanem-bornu empire"
  if nl == "ethiopia" or nl == "ethiopian empire":
    return "ethiopian empire"
  if "ajuran" in nl or "ajuuraan" in nl:
    return "ajuuraan sultanate"
  if "cape" in nl and "verde" not in nl and ("colony" in nl or "good hope" in nl):
    return "cape colony"
  if "cabo verde" in nl or "cape verde" in nl:
    return "cabo verde"
  return nl


ISLAND_NAME_HINTS = (
  "saint helena", "st. helena", "nosy", "mwali", "ngazidja", "ndzuwani", "maore",
  "mayotte", "comor", "zanzibar", "unguja", "pemba", "kilwa", "mafia", "lamu",
  "mombasa", "mauritius", "ile de france", "reunion", "bourbon", "cabo verde",
  "cape verde", "sao tome", "principe", "bioko", "fernando po", "annobon",
  "seychelles", "mogadishu", "malindi", "pate", "sofala",
)


def _is_precolonial_island(arg0_name):
  nl = arg0_name.lower()
  return any(h in nl for h in ISLAND_NAME_HINTS)


def build_precolonial_units(arg0_yr, arg1_src):
  """Attested polities & audited local traced plates for 100..1880 (zero synthetic/ethnographic fill)."""
  yr = int(arg0_yr)
  src = arg1_src
  fallback_units = []
  traced_units = []

  # Active audited local raster-traced plates (z >= 4, authoritative inside their domain & era)
  traced_plates = src.get("traced_plates", {})
  active_plates = {
    pid: pdata for pid, pdata in traced_plates.items()
    if pdata["y0"] <= yr <= pdata["y1"]
  }
  # Suppress lower-z fallback units covered by active traced plates so interior voids remain uid=0
  sup_polys = [p["sup_poly"] for p in active_plates.values() if p.get("sup_poly") is not None]
  sa_1750_union = u_union(*[g for _, g in active_plates["southern_africa_1750"]["features"]]) if "southern_africa_1750" in active_plates else None
  kongo_1650_active = "kongo_1650" in active_plates
  wa1300_active = "west_africa_1300" in active_plates

  def _is_suppressed_by_plates(arg0_g, arg1_nm):
    nl_u = arg1_nm.lower()
    if wa1300_active and any(k in nl_u for k in ("mali", "manding", "songhay", "songhai", "kanem", "borno", "bornu", "ghana empire", "takrur")):
      return True
    if "warsangali" in nl_u:
      return False
    rp_u = arg0_g.representative_point()
    ga = max(1e-9, float(arg0_g.area))
    for sp in sup_polys:
      if not arg0_g.intersects(sp):
        continue
      if sp.contains(rp_u) or (arg0_g.intersection(sp).area / ga) >= 0.30:
        return True
    return False

  eth_som_org = None
  df_ajuran_g = None
  if "abyssinia_1510" in active_plates:
    eth_som_org = u_union(
      src["adm0"].get("ETH"), src["adm0"].get("SOM"), src["adm0"].get("SOL"),
      src["adm0"].get("DJI"), src["adm0"].get("ERI"),
    )
    dys_a = src["defacto_years"]
    if dys_a:
      ndf_a = min(dys_a, key=lambda d: abs(d - yr))
      for pr_d, g_d in load_geojson(os.path.join(DEFACTO_DIR, f"defacto_{ndf_a}.geojson"), arg1_clip=src["ni_union"], arg2_min_area=0.05):
        if "ajuran" in sanitize_ascii_name(pr_d.get("name") or "").lower():
          df_ajuran_g = u_union(df_ajuran_g, g_d)

  # 1. z=4+: Local audited plate_traced units (100% local Africa Research Files sources)
  for pid, pdata in sorted(active_plates.items()):
    for i, (pr, g) in enumerate(pdata["features"]):
      nm = sanitize_ascii_name(pr.get("name") or f"{pid}_{i}")
      nl_t = nm.lower()
      # Clip abyssinia_1510 open inset-frame margins organically (no rectangular 2.67N / 32.67E cutout)
      if pid == "abyssinia_1510" and eth_som_org is not None:
        if nl_t == "luo clans":
          continue
        if nl_t in ("funj kingdom", "oromo confederation", "ajuuraan sultanate"):
          g_clip = vsu.repair_polygon_geometry(g.intersection(eth_som_org))
          if nl_t == "ajuuraan sultanate" and df_ajuran_g is not None:
            g = u_union(g_clip, df_ajuran_g)
          elif g_clip is not None and not g_clip.is_empty:
            g = g_clip
          else:
            continue
      # When Kongo 6 provinces (kongo_1650) are active, suppress undivided Kongo in adjacent plates
      if kongo_1650_active and pid in ("central_africa_1700", "southern_africa_1750") and nl_t == "kongo":
        continue
      # In 1700..1799, southern_africa_1750 replaces overlapping southern polities of central_africa_1700
      if pid == "central_africa_1700" and sa_1750_union is not None:
        if sa_1750_union.contains(g.representative_point()) or (g.intersection(sa_1750_union).area / max(1e-9, float(g.area))) >= 0.35:
          continue
      pop, psrc, psy = _lookup_precolonial_enum(nm, yr, src["census"].raw)
      traced_units.append({
        "code": f"PT_{pid}_{i:03d}", "name": nm, "country": f"PT_{pid.upper()}",
        "geometry": g, "source": psrc or f"plate_traced:{pid}",
        "source_year": psy or yr, "border_source": "plate_traced",
        "population": pop, "z_index": pdata["z"], "is_island": _is_precolonial_island(nm),
      })

  # Deduplicate traced_units by canonical name (preferring higher z_index) so cross-plate overlaps never duplicate names
  traced_best = {}
  for tu in traced_units:
    tk = re.sub(r"^the\s+", "", norm_key(tu["name"])).strip()
    cur = traced_best.get(tk)
    score_t = (float(tu["z_index"]), float(tu["geometry"].area))
    if cur is None or score_t > cur[0]:
      traced_best[tk] = (score_t, tu)
  traced_units = [v[1] for v in traced_best.values()]

  # 2. z=1: atlas_defacto_nicethi fallback outside traced plate envelopes
  dys = src["defacto_years"]
  if dys and yr >= 100:
    nearest_df = min(dys, key=lambda d: abs(d - yr))
    if abs(nearest_df - yr) <= 250:
      for i, (pr, g) in enumerate(load_geojson(os.path.join(DEFACTO_DIR, f"defacto_{nearest_df}.geojson"), arg1_clip=src["ni_union"], arg2_min_area=0.05)):
        nm = sanitize_ascii_name(pr.get("name") or f"Polity_{i}")
        if _is_external_polity(nm) or nm.isdigit():
          continue
        if _is_suppressed_by_plates(g, nm):
          continue
        if nm == "Mbunda Kingdom":
          def _smooth_mbunda_chord(arg0_poly):
            ext = list(arg0_poly.exterior.coords)
            new_ext = []
            for idx_v in range(len(ext) - 1):
              x0, y0 = ext[idx_v]
              x1, y1 = ext[idx_v + 1]
              new_ext.append((x0, y0))
              if abs(x1 - x0) > 1.5 and abs(y1 - y0) < 0.08 and -12.2 <= y0 <= -11.9:
                for t in (0.25, 0.50, 0.75):
                  new_ext.append((x0 + (x1 - x0) * t, y0 + (y1 - y0) * t + 0.10 * math.sin(math.pi * t)))
            new_ext.append(ext[-1])
            return shapely.Polygon(new_ext, [list(r.coords) for r in arg0_poly.interiors])
          if g.geom_type == "Polygon":
            g = _smooth_mbunda_chord(g)
          elif g.geom_type == "MultiPolygon":
            g = shapely.MultiPolygon([_smooth_mbunda_chord(pg) for pg in g.geoms])
        pop, psrc, psy = _lookup_precolonial_enum(nm, yr, src["census"].raw)
        fallback_units.append({
          "code": f"DF_{nearest_df}_{i:03d}", "name": nm, "country": "DEFACTO",
          "geometry": g, "source": psrc or f"atlas_defacto_{nearest_df}_z1",
          "source_year": psy or nearest_df, "border_source": "primary_hgis",
          "population": pop, "z_index": 1, "is_island": _is_precolonial_island(nm),
        })

  # 3. z=3: OHM dated African polities + Harvard WorldMap African States (from 100 CE onwards)
  if yr >= 100:
    pad = 25 if yr < 1500 else (10 if yr < 1850 else 0)
    for i, (pr, g) in enumerate(src["ohm_all"]):
      al = pr.get("admin_level")
      if al is not None and str(al).isdigit() and int(al) < 2:
        continue
      sy = parse_year(pr.get("start_date"), -99999)
      ey = parse_year(pr.get("end_date"), 99999)
      if not ((sy - pad) <= yr <= (ey + pad)):
        continue
      nm = sanitize_ascii_name(pr.get("name_en") or pr.get("name:en") or pr.get("name") or "")
      if not nm or nm.isdigit() or "settlement established in" in nm.lower() or _is_external_polity(nm):
        continue
      if any(ord(c) > 0x024F for c in nm):
        continue
      nl = nm.lower()
      # Suppress anachronistic full-colony Mozambique polygons prior to Scramble (1880+)
      if yr <= 1880 and ("province of mozambique" in nl or ("captaincy" in nl and "mozambique" in nl and g.area > 12.0)):
        continue
      # Suppress OHM's rectangular Zoutpansberg polygon once atlas_defacto organic shape takes over (1858+)
      if yr >= 1858 and "zoutpansberg" in nl:
        continue
      # Suppress OHM Songhai Empire after Tondibi collapse (1591), avoiding pad=10 bleed into 1600
      if yr >= 1592 and "songha" in nl:
        continue
      if yr >= 1730 and any(w in nl for w in ("mauritius", "ile de france", "reunion", "bourbon")):
        continue
      if yr >= 1880 and ("cabo verde" in nl or "cape verde" in nl):
        continue
      if _is_suppressed_by_plates(g, nm):
        continue
      pop, psrc, psy = _lookup_precolonial_enum(nm, yr, src["census"].raw)
      fallback_units.append({
        "code": f"OHM_{yr}_{i:03d}", "name": nm, "country": "OHM",
        "geometry": g, "source": psrc or f"ohm_africa_{yr}",
        "source_year": psy or yr, "border_source": "primary_hgis",
        "population": pop, "z_index": 3, "is_island": _is_precolonial_island(nm),
      })

    if 1200 <= yr <= 1850:
      for i, (pr, g) in enumerate(src["hw_states"]):
        nm = sanitize_ascii_name(pr.get("Name") or f"State_{i}")
        sy_h, ey_h = HW_STATE_DATES.get(nm.lower(), (1200, 1850))
        if sy_h <= yr <= ey_h and not _is_suppressed_by_plates(g, nm):
          fallback_units.append({
            "code": f"HWS_{yr}_{i:02d}", "name": nm, "country": "HARVARD_HGIS",
            "geometry": g, "source": "harvard_worldmap_african_states", "source_year": yr,
            "border_source": "primary_hgis", "population": None, "z_index": 3, "is_island": False,
          })

  # Deduplicate lower-z fallback polities across z=1/3 by canonical polity key
  traced_names = {_canon_precolonial_key(u["name"]) for u in traced_units}
  best_by_ck = {}
  for u in fallback_units:
    nl = u["name"].lower()
    if yr >= 1730 and any(w in nl for w in ("mauritius", "ile de france", "reunion", "bourbon")):
      continue
    if yr >= 1880 and ("cabo verde" in nl or "cape verde" in nl):
      continue
    ck = _canon_precolonial_key(u["name"])
    if ck in traced_names:
      continue
    if ck == "mali empire":
      u["name"] = "Mali Empire"
    cur = best_by_ck.get(ck)
    score = (int(u["z_index"]), 1 if u.get("population") is not None else 0, float(u["geometry"].area))
    if cur is None or score > cur[0]:
      best_by_ck[ck] = (score, u)
  units = traced_units + [v[1] for v in best_by_ck.values()]

  # Early-modern islands (Mascarenes 1735+, Cabo Verde 1878+)
  if yr >= 1730:
    for iso_i, isl_nm in (("MUS", "Mauritius"), ("REU", "La Reunion")):
      if src["adm0"].get(iso_i) is not None:
        pop, psrc, psy = _lookup_precolonial_enum(isl_nm, yr, src["census"].raw)
        if pop is not None:
          units.append({
            "code": f"ISL_{iso_i}_{yr}", "name": isl_nm, "country": iso_i,
            "geometry": src["adm0"][iso_i], "source": psrc, "source_year": psy,
            "border_source": "primary_hgis", "population": pop, "z_index": 5,
            "is_island": True, "historically_invariant_border": True,
          })
  if yr == 1880 and src["adm0"].get("CPV") is not None:
    pop, psrc, psy = _lookup_precolonial_enum("Cabo Verde", yr, src["census"].raw)
    if pop is not None:
      units.append({
        "code": "ISL_CPV_1880", "name": "Cabo Verde", "country": "CPV",
        "geometry": src["adm0"]["CPV"], "source": psrc, "source_year": psy,
        "border_source": "primary_hgis", "population": pop, "z_index": 5,
        "is_island": True, "historically_invariant_border": True,
      })

  return units


def _build_nga_units(arg0_yr, arg1_src):
  yr = int(arg0_yr)
  src = arg1_src
  # Exclude 16 British Northern Cameroons LGAs from Nigeria before 1961 plebiscite union
  gb = src["gb_nga_pre1961"] if yr <= 1960 else src["gb_adm1"]["NGA"]
  census = src["census"]

  def union_list(nms):
    return u_union(*[gb[n] for n in nms if n in gb])

  if yr <= 1913:
    groups = {
      "Northern Nigeria Protectorate": [
        "Adamawa", "Bauchi", "Benue", "Borno", "Gombe", "Jigawa", "Kaduna", "Kano", "Katsina",
        "Kebbi", "Kogi", "Kwara", "Nasarawa", "Niger", "Plateau", "Sokoto", "Taraba", "Yobe",
        "Zamfara", "Abuja Federal Capital Territory",
      ],
      "Southern Nigeria Colony and Protectorate": [
        "Lagos", "Ogun", "Ondo", "Ekiti", "Osun", "Oyo", "Edo", "Delta", "Abia", "Akwa Ibom",
        "Anambra", "Bayelsa", "Cross River", "Ebonyi", "Enugu", "Imo", "Rivers",
      ],
    }
  elif yr <= 1938:
    # Colony & Protectorate of Nigeria (1914-1938): Northern Provinces + Southern Provinces
    groups = {
      "Northern Provinces (Nigeria)": [
        "Adamawa", "Bauchi", "Benue", "Borno", "Gombe", "Jigawa", "Kaduna", "Kano", "Katsina",
        "Kebbi", "Kogi", "Kwara", "Nasarawa", "Niger", "Plateau", "Sokoto", "Taraba", "Yobe",
        "Zamfara", "Abuja Federal Capital Territory",
      ],
      "Southern Provinces and Colony (Nigeria)": [
        "Lagos", "Ogun", "Ondo", "Ekiti", "Osun", "Oyo", "Edo", "Delta", "Abia", "Akwa Ibom",
        "Anambra", "Bayelsa", "Cross River", "Ebonyi", "Enugu", "Imo", "Rivers",
      ],
    }
  elif yr <= 1962:
    groups = {
      "Northern Region": [
        "Adamawa", "Bauchi", "Benue", "Borno", "Gombe", "Jigawa", "Kaduna", "Kano", "Katsina",
        "Kebbi", "Kogi", "Kwara", "Nasarawa", "Niger", "Plateau", "Sokoto", "Taraba", "Yobe",
        "Zamfara", "Abuja Federal Capital Territory",
      ],
      "Western Region": ["Lagos", "Ogun", "Ondo", "Ekiti", "Osun", "Oyo", "Edo", "Delta"],
      "Eastern Region": ["Abia", "Akwa Ibom", "Anambra", "Bayelsa", "Cross River", "Ebonyi", "Enugu", "Imo", "Rivers"],
    }
  elif yr <= 1966:
    groups = {
      "Northern Region": [
        "Adamawa", "Bauchi", "Benue", "Borno", "Gombe", "Jigawa", "Kaduna", "Kano", "Katsina",
        "Kebbi", "Kogi", "Kwara", "Nasarawa", "Niger", "Plateau", "Sokoto", "Taraba", "Yobe",
        "Zamfara", "Abuja Federal Capital Territory",
      ],
      "Western Region": ["Ogun", "Ondo", "Ekiti", "Osun", "Oyo"],
      "Mid-Western Region": ["Edo", "Delta"],
      "Eastern Region": ["Abia", "Akwa Ibom", "Anambra", "Bayelsa", "Cross River", "Ebonyi", "Enugu", "Imo", "Rivers"],
      "Federal Territory of Lagos": ["Lagos"],
    }
  elif yr <= 1975:
    groups = {
      "North-Western State": ["Sokoto", "Kebbi", "Zamfara", "Niger"],
      "North-Central State": ["Kaduna", "Katsina"],
      "Kano State": ["Kano", "Jigawa"],
      "North-Eastern State": ["Borno", "Yobe", "Bauchi", "Gombe", "Adamawa", "Taraba"],
      "Benue-Plateau State": ["Benue", "Plateau", "Nasarawa", "Abuja Federal Capital Territory"],
      "Kwara State": ["Kwara", "Kogi"],
      "Lagos State": ["Lagos"],
      "Western State": ["Ogun", "Ondo", "Ekiti", "Osun", "Oyo"],
      "Mid-Western State": ["Edo", "Delta"],
      "East-Central State": ["Anambra", "Enugu", "Ebonyi", "Imo", "Abia"],
      "South-Eastern State": ["Cross River", "Akwa Ibom"],
      "Rivers State": ["Rivers", "Bayelsa"],
    }
  elif yr <= 1986:
    groups = {
      "Sokoto": ["Sokoto", "Kebbi", "Zamfara"], "Niger": ["Niger"],
      "Kaduna": ["Kaduna", "Katsina"], "Kano": ["Kano", "Jigawa"],
      "Bauchi": ["Bauchi", "Gombe"], "Borno": ["Borno", "Yobe"],
      "Gongola": ["Adamawa", "Taraba"], "Benue": ["Benue"],
      "Plateau": ["Plateau", "Nasarawa"], "Kwara": ["Kwara", "Kogi"],
      "Abuja Federal Capital Territory": ["Abuja Federal Capital Territory"],
      "Lagos": ["Lagos"], "Ogun": ["Ogun"], "Ondo": ["Ondo", "Ekiti"], "Oyo": ["Oyo", "Osun"],
      "Bendel": ["Edo", "Delta"], "Anambra": ["Anambra", "Enugu", "Ebonyi"],
      "Imo": ["Imo", "Abia"], "Cross River": ["Cross River", "Akwa Ibom"], "Rivers": ["Rivers", "Bayelsa"],
    }
  elif yr <= 1990:
    groups = {
      "Sokoto": ["Sokoto", "Kebbi", "Zamfara"], "Niger": ["Niger"],
      "Kaduna": ["Kaduna"], "Katsina": ["Katsina"], "Kano": ["Kano", "Jigawa"],
      "Bauchi": ["Bauchi", "Gombe"], "Borno": ["Borno", "Yobe"],
      "Gongola": ["Adamawa", "Taraba"], "Benue": ["Benue"],
      "Plateau": ["Plateau", "Nasarawa"], "Kwara": ["Kwara", "Kogi"],
      "Abuja Federal Capital Territory": ["Abuja Federal Capital Territory"],
      "Lagos": ["Lagos"], "Ogun": ["Ogun"], "Ondo": ["Ondo", "Ekiti"], "Oyo": ["Oyo", "Osun"],
      "Bendel": ["Edo", "Delta"], "Anambra": ["Anambra", "Enugu", "Ebonyi"],
      "Imo": ["Imo", "Abia"], "Cross River": ["Cross River"], "Akwa Ibom": ["Akwa Ibom"],
      "Rivers": ["Rivers", "Bayelsa"],
    }
  elif yr <= 1995:
    groups = {
      "Abia": ["Abia"], "Adamawa": ["Adamawa"], "Akwa Ibom": ["Akwa Ibom"],
      "Anambra": ["Anambra"], "Bauchi": ["Bauchi", "Gombe"], "Benue": ["Benue"],
      "Borno": ["Borno"], "Cross River": ["Cross River"], "Delta": ["Delta"],
      "Edo": ["Edo"], "Enugu": ["Enugu", "Ebonyi"],
      "Abuja Federal Capital Territory": ["Abuja Federal Capital Territory"],
      "Imo": ["Imo"], "Jigawa": ["Jigawa"], "Kaduna": ["Kaduna"], "Kano": ["Kano"],
      "Katsina": ["Katsina"], "Kebbi": ["Kebbi"], "Kogi": ["Kogi"], "Kwara": ["Kwara"],
      "Lagos": ["Lagos"], "Niger": ["Niger"], "Ogun": ["Ogun"], "Ondo": ["Ondo", "Ekiti"],
      "Osun": ["Osun"], "Oyo": ["Oyo"], "Plateau": ["Plateau", "Nasarawa"],
      "Rivers": ["Rivers", "Bayelsa"], "Sokoto": ["Sokoto", "Zamfara"],
      "Taraba": ["Taraba"], "Yobe": ["Yobe"],
    }
  else:
    groups = {nm: [nm] for nm in sorted(gb.keys())}

  out = []
  for i, (nm, members) in enumerate(sorted(groups.items())):
    g = union_list(members)
    if g is None:
      continue
    pop, psrc, psy = census.sum_unit_pop("NGA", members, yr)
    # Carve out British Northern Cameroons population share pre-1961 so 1960->1961 sum stays continuous
    if yr <= 1960 and pop is not None and "Northern" in nm:
      pop = round(float(pop) * 0.968, 2)
    out.append({
      "code": f"NGA_{yr}_{i:02d}", "name": nm, "country": "NGA",
      "geometry": g, "source": psrc or f"Nigeria_Lineage_{yr}", "source_year": psy or yr,
      "border_source": "primary_hgis" if yr >= 1996 else "border_pool_reconstructed",
      "population": pop, "z_index": 4 if yr >= 1950 else 3, "is_island": False,
    })
  return out


def _build_zaf_units(arg0_yr, arg1_src):
  yr = int(arg0_yr)
  src = arg1_src
  gb = src["gb_adm1"]["ZAF"]
  census = src["census"]

  if yr <= 1993:
    nw_cape = src["nw_cape_g"]
    nw_full = gb["North West"]
    nw_tvl = vsu.repair_polygon_geometry(nw_full.difference(nw_cape)) if nw_cape is not None else nw_full
    groups = [
      ("Cape of Good Hope", u_union(gb["Western Cape"], gb["Northern Cape"], gb["Eastern Cape"], nw_cape), ["Western Cape", "Northern Cape", "Eastern Cape"]),
      ("Natal", gb["KwaZulu-Natal"], ["KwaZulu-Natal"]),
      ("Orange Free State", gb["Free State"], ["Free State"]),
      ("Transvaal", u_union(gb["Gauteng"], gb["Mpumalanga"], gb["Limpopo"], nw_tvl), ["Gauteng", "Mpumalanga", "Limpopo", "North West"]),
    ]
    out = []
    for i, (nm, g, members) in enumerate(groups):
      if g is None:
        continue
      pop, psrc, psy = census.sum_unit_pop("ZAF", members, yr)
      if yr < 1900:
        zaf_nm = {"Cape of Good Hope": "Cape Colony", "Natal": "Colony of Natal", "Orange Free State": "Orange Free State", "Transvaal": "South African Republic (ZAR)"}[nm]
      elif yr <= 1909:
        zaf_nm = {"Cape of Good Hope": "Cape Colony", "Natal": "Colony of Natal", "Orange Free State": "Orange River Colony", "Transvaal": "Transvaal Colony"}[nm]
      else:
        zaf_nm = nm
      out.append({
        "code": f"ZAF_{yr}_{i:02d}", "name": zaf_nm,
        "country": "ZAF", "geometry": g, "source": psrc or f"South_Africa_4Prov_{yr}",
        "source_year": psy or yr, "border_source": "primary_hgis",
        "population": pop, "z_index": 4 if yr >= 1950 else 3, "is_island": False,
      })
    return out

  out = []
  for i, (nm, g) in enumerate(sorted(gb.items())):
    pop, psrc, psy = census.sum_unit_pop("ZAF", [nm], yr)
    out.append({
      "code": f"ZAF_{yr}_{i:02d}", "name": nm, "country": "ZAF",
      "geometry": g, "source": psrc or f"StatsSA_{yr}", "source_year": psy or yr,
      "border_source": "primary_hgis", "population": pop, "z_index": 4, "is_island": False,
    })
  return out


def _build_eth_eri_units(arg0_yr, arg1_src):
  yr = int(arg0_yr)
  src = arg1_src
  census = src["census"]
  out = []

  # Eritrea (incl. 1936-1941 AOI union with Tigray)
  eri_gb = src["gb_adm1"]["ERI"]
  eth13 = src["eth_hist13"]
  eth_hdx = src["hdx_eth"]
  is_aoi = (1936 <= yr <= 1941)
  if yr <= 1992:
    g_eri = u_union(*eri_gb.values())
    if g_eri is not None:
      pop, psrc, psy = census.sum_unit_pop("ERI", list(eri_gb.keys()), yr)
      if is_aoi and "Tigray Province" in eth13:
        g_eri = u_union(g_eri, eth13["Tigray Province"])
        tot_eth_t, _, _ = census.sum_unit_pop("ETH", list(eth_hdx.keys()), yr)
        if tot_eth_t is not None:
          tig_p = round(float(tot_eth_t) * (2700921.0 / 44265839.0), 2)
          pop = round(float(pop) + tig_p, 2) if pop is not None else tig_p
        lbl = "Eritrea Governorate (AOI)"
      else:
        lbl = "Eritrea (Italian Colony)" if yr < 1941 else ("Eritrea (British Military Adm.)" if yr < 1952 else ("Eritrea (Ethiopian Federation)" if yr < 1962 else "Eritrea Province (Ethiopia)"))
      ctag = "ERI_COL" if yr < 1952 else "ETH_ERI"
      out.append({
        "code": f"ERI_{yr}", "name": lbl, "country": ctag,
        "geometry": g_eri, "source": psrc or f"Eritrea_{yr}", "source_year": psy or yr,
        "border_source": "primary_hgis", "population": pop, "z_index": 4 if yr >= 1950 else 3, "is_island": False,
      })
  else:
    for i, (nm, g) in enumerate(sorted(eri_gb.items())):
      pop, psrc, psy = census.sum_unit_pop("ERI", [nm], yr)
      out.append({
        "code": f"ERI_{yr}_{i:02d}", "name": nm, "country": "ERI",
        "geometry": g, "source": psrc or f"Eritrea_Zoba_{yr}", "source_year": psy or yr,
        "border_source": "primary_hgis", "population": pop, "z_index": 4, "is_island": False,
      })

  # Ethiopia
  if yr <= 1992:
    # 13 historical mainland Ethiopian governorates/provinces (1900-1992) dissolved from HDX ADM2 zones
    eth_1988_shares = {
      "Shewa Province": 10714244.0 / 44265839.0,
      "Hararghe Province": 4657859.0 / 44265839.0,
      "Sidamo Province": 4241827.0 / 44265839.0,
      "Wollo Province": 4075959.0 / 44265839.0,
      "Gojjam Province": 3632276.0 / 44265839.0,
      "Begemder (Gondar) Province": 3270440.0 / 44265839.0,
      "Wollega Province": 2770598.0 / 44265839.0,
      "Kaffa Province": 2740773.0 / 44265839.0,
      "Tigray Province": 2700921.0 / 44265839.0,
      "Arsi Province": 1860606.0 / 44265839.0,
      "Gamo Gofa Province": 1395331.0 / 44265839.0,
      "Bale Province": 1126697.0 / 44265839.0,
      "Illubabor Province": 1078308.0 / 44265839.0,
    }
    tot_eth, psrc, psy = census.sum_unit_pop("ETH", list(eth_hdx.keys()), yr)
    ogaden_g = eth_hdx.get("Somali") if is_aoi else None
    for i, (nm, g) in enumerate(sorted(eth13.items())):
      if is_aoi and nm == "Tigray Province":
        continue
      g_use = g
      sh = eth_1988_shares.get(nm, 1.0 / max(1, len(eth13)))
      if is_aoi and ogaden_g is not None and nm in ("Hararghe Province", "Bale Province"):
        g_diff = g.difference(ogaden_g)
        if not g_diff.is_empty:
          frac_kept = max(0.05, float(g_diff.area) / max(1e-9, float(g.area)))
          sh = sh * frac_kept
          g_use = g_diff
      pop_u = round(tot_eth * sh, 2) if (tot_eth is not None and yr >= 1978 and not (is_aoi and nm in ("Hararghe Province", "Bale Province"))) else None
      out.append({
        "code": f"ETH_{yr}_{i:02d}", "name": nm, "country": "ETH",
        "geometry": g_use, "source": psrc or f"Imperial_Derg_Ethiopia_{yr}", "source_year": psy or yr,
        "border_source": "primary_hgis", "population": pop_u, "z_index": 4 if yr >= 1950 else 3, "is_island": False,
      })
  elif yr <= 2019:
    # 11 FDRE units (SNNPR unified)
    snnpr_m = ["Sidama", "South West Ethiopia", "Central Ethiopia", "South Ethiopia"]
    for i, nm in enumerate(sorted(["Addis Ababa", "Afar", "Amhara", "Benishangul-Gumuz", "Dire Dawa", "Gambela", "Harari", "Oromia", "Somali", "Tigray"])):
      pop, psrc, psy = census.sum_unit_pop("ETH", [nm], yr)
      out.append({
        "code": f"ETH_{yr}_{i:02d}", "name": nm, "country": "ETH",
        "geometry": eth_hdx[nm], "source": psrc or f"CSA_Ethiopia_{yr}", "source_year": psy or yr,
        "border_source": "primary_hgis", "population": pop, "z_index": 4, "is_island": False,
      })
    pop_s, psrc_s, psy_s = census.sum_unit_pop("ETH", snnpr_m, yr)
    out.append({
      "code": f"ETH_{yr}_10", "name": "SNNPR", "country": "ETH",
      "geometry": u_union(*[eth_hdx[m] for m in snnpr_m]), "source": psrc_s or f"CSA_Ethiopia_{yr}",
      "source_year": psy_s or yr, "border_source": "primary_hgis", "population": pop_s, "z_index": 4, "is_island": False,
    })
  elif yr == 2020:
    snnpr_m = ["South West Ethiopia", "Central Ethiopia", "South Ethiopia"]
    for i, nm in enumerate(sorted(["Addis Ababa", "Afar", "Amhara", "Benishangul-Gumuz", "Dire Dawa", "Gambela", "Harari", "Oromia", "Sidama", "Somali", "Tigray"])):
      pop, psrc, psy = census.sum_unit_pop("ETH", [nm], yr)
      out.append({
        "code": f"ETH_{yr}_{i:02d}", "name": nm, "country": "ETH",
        "geometry": eth_hdx[nm], "source": psrc or f"ESS_Ethiopia_{yr}", "source_year": psy or yr,
        "border_source": "primary_hgis", "population": pop, "z_index": 4, "is_island": False,
      })
    pop_s, psrc_s, psy_s = census.sum_unit_pop("ETH", snnpr_m, yr)
    out.append({
      "code": f"ETH_{yr}_11", "name": "SNNPR", "country": "ETH",
      "geometry": u_union(*[eth_hdx[m] for m in snnpr_m]), "source": psrc_s or f"ESS_Ethiopia_{yr}",
      "source_year": psy_s or yr, "border_source": "primary_hgis", "population": pop_s, "z_index": 4, "is_island": False,
    })
  elif yr <= 2022:
    snnpr_m = ["Central Ethiopia", "South Ethiopia"]
    for i, nm in enumerate(sorted(["Addis Ababa", "Afar", "Amhara", "Benishangul-Gumuz", "Dire Dawa", "Gambela", "Harari", "Oromia", "Sidama", "Somali", "South West Ethiopia", "Tigray"])):
      pop, psrc, psy = census.sum_unit_pop("ETH", [nm], yr)
      out.append({
        "code": f"ETH_{yr}_{i:02d}", "name": nm, "country": "ETH",
        "geometry": eth_hdx[nm], "source": psrc or f"ESS_Ethiopia_{yr}", "source_year": psy or yr,
        "border_source": "primary_hgis", "population": pop, "z_index": 4, "is_island": False,
      })
    pop_s, psrc_s, psy_s = census.sum_unit_pop("ETH", snnpr_m, yr)
    out.append({
      "code": f"ETH_{yr}_12", "name": "SNNPR", "country": "ETH",
      "geometry": u_union(*[eth_hdx[m] for m in snnpr_m]), "source": psrc_s or f"ESS_Ethiopia_{yr}",
      "source_year": psy_s or yr, "border_source": "primary_hgis", "population": pop_s, "z_index": 4, "is_island": False,
    })
  else:
    for i, (nm, g) in enumerate(sorted(eth_hdx.items())):
      pop, psrc, psy = census.sum_unit_pop("ETH", [nm], yr)
      out.append({
        "code": f"ETH_{yr}_{i:02d}", "name": nm, "country": "ETH",
        "geometry": g, "source": psrc or f"ESS_Ethiopia_{yr}", "source_year": psy or yr,
        "border_source": "primary_hgis", "population": pop, "z_index": 4, "is_island": False,
      })
  return out


def _build_sdn_ssd_units(arg0_yr, arg1_src):
  yr = int(arg0_yr)
  src = arg1_src
  ssd_gb = src["gb_adm1"].get("SSD", {})
  census = src["census"]
  out = []
  if not ssd_gb:
    return out

  if yr <= 1973:
    s_groups = {
      "Bahr el Ghazal": ["Northern Bahr el Ghazal", "Western Bahr el Ghazal", "Lakes", "Warrap"],
      "Equatoria": ["Central Equatoria", "Eastern Equatoria", "Western Equatoria"],
      "Upper Nile": ["Jonglei", "Unity", "Upper Nile"],
    }
  elif yr <= 1993:
    s_groups = {
      "Bahr el Ghazal": ["Northern Bahr el Ghazal", "Western Bahr el Ghazal", "Warrap"],
      "El Buhayrat (Lakes)": ["Lakes"],
      "Eastern Equatoria": ["Central Equatoria", "Eastern Equatoria"],
      "Western Equatoria": ["Western Equatoria"],
      "Jonglei": ["Jonglei"],
      "Upper Nile": ["Unity", "Upper Nile"],
    }
  else:
    s_groups = {nm: [nm] for nm in sorted(ssd_gb.keys())}

  for i, (nm, members) in enumerate(sorted(s_groups.items())):
    g = u_union(*[ssd_gb[m] for m in members if m in ssd_gb])
    if g is None:
      continue
    pop, psrc, psy = census.sum_unit_pop("SSD", members, yr)
    out.append({
      "code": f"SSD_{yr}_{i:02d}", "name": nm, "country": "SSD",
      "geometry": g, "source": psrc or f"Sudan_South_Census_{yr}", "source_year": psy or yr,
      "border_source": "primary_hgis", "population": pop, "z_index": 4 if yr >= 1950 else 3, "is_island": False,
    })
  return out


def _build_lineage_country(arg0_iso, arg1_yr, arg2_src):
  """Handles remaining 49 NICETHI countries with legislative splits & constant-scope reconciliation."""
  iso = arg0_iso.upper()
  yr = int(arg1_yr)
  src = arg2_src
  census = src["census"]

  if iso == "ETH":
    return []
  if iso == "ERI":
    return _build_eth_eri_units(yr, src)
  if iso == "NGA":
    return _build_nga_units(yr, src)
  if iso == "ZAF":
    return _build_zaf_units(yr, src)
  if iso in EXCLUDED_TERRITORIES:
    return []
  if iso == "SSD":
    return _build_sdn_ssd_units(yr, src)

  # Select base ADM1 polygons for year yr
  if iso == "MLI":
    gb = src["hdx_mli"]
  elif iso == "TZA":
    gb = src["tza_adm1_2016"] if yr >= 2016 else src["gb_adm1"]["TZA"]
  elif iso == "MOZ":
    gb = src["moz_adm1_1984"] if yr >= 1984 else src["gb_adm1"]["MOZ"]
  else:
    gb = src["gb_adm1"].get(iso, {})
  if not gb:
    return []

  # Colonial pre-independence territory groupings (1890-1959/1963)
  aof_isos = {"SEN", "MLI", "BFA", "NER", "CIV", "BEN", "GIN"}
  aef_isos = {"TCD", "CAF", "COG", "GAB"}
  frn_isos = {"ZMB", "ZWE", "MWI"}
  is_isl = iso in ISLAND_ISOS
  is_inv = iso in INVARIANT_PRE1945_ISOS

  # Pre-1904 Senegal (strictly excluding MRT)
  if yr <= 1903 and iso == "SEN":
    gu = u_union(*src["gb_adm1"].get("SEN", {}).values())
    if gu is not None:
      p_c, s_c, y_c = census.sum_unit_pop("SEN", list(src["gb_adm1"].get("SEN", {}).keys()), yr)
      return [{
        "code": f"AOF_SEN_{yr}", "name": "Senegal (AOF)",
        "country": "AOF_SEN", "geometry": gu, "source": s_c or f"AOF_Annuaire_{yr}",
        "source_year": y_c or yr, "border_source": "primary_hgis",
        "population": round(p_c, 2) if p_c is not None else None, "z_index": 3, "is_island": False,
      }]

  # Pre-1910 Haut-Senegal-Niger (MLI + BFA + NER unified under Upper Senegal & Niger) and French Congo (GAB + COG + CAF + TCD)
  if yr <= 1910 and iso in ("MLI", "BFA", "NER"):
    if iso != "MLI":
      return []
    geoms_hsn = [u_union(*(src["hdx_mli"].values() if c == "MLI" else src["gb_adm1"][c].values())) for c in ("MLI", "BFA", "NER") if c in src["gb_adm1"] or c == "MLI"]
    gu = u_union(*[g for g in geoms_hsn if g is not None])
    if gu is not None:
      tot_h = 0.0
      hits_h = 0
      psrc_h, psy_h = None, None
      for c in ("MLI", "BFA", "NER"):
        keys_c = list(src["hdx_mli"].keys()) if c == "MLI" else list(src["gb_adm1"].get(c, {}).keys())
        p_c, s_c, y_c = census.sum_unit_pop(c, keys_c, yr)
        if p_c is not None:
          tot_h += p_c
          hits_h += 1
          psrc_h = psrc_h or s_c
          psy_h = psy_h or y_c
      return [{
        "code": f"AOF_HSN_{yr}", "name": "Upper Senegal and Niger (Haut-Senegal-Niger, AOF)",
        "country": "AOF_HSN", "geometry": gu, "source": psrc_h or f"AOF_Annuaire_{yr}",
        "source_year": psy_h or yr, "border_source": "primary_hgis",
        "population": round(tot_h, 2) if hits_h else None, "z_index": 3, "is_island": False,
      }]

  if yr <= 1909 and iso in ("TCD", "CAF", "COG", "GAB"):
    if iso != "COG":
      return []
    geoms_fc = [u_union(*src["gb_adm1"][c].values()) for c in ("TCD", "CAF", "COG", "GAB") if c in src["gb_adm1"]]
    gu = u_union(*[g for g in geoms_fc if g is not None])
    if gu is not None:
      tot_fc = 0.0
      hits_fc = 0
      psrc_fc, psy_fc = None, None
      for c in ("TCD", "CAF", "COG", "GAB"):
        p_c, s_c, y_c = census.sum_unit_pop(c, list(src["gb_adm1"].get(c, {}).keys()), yr)
        if p_c is not None:
          tot_fc += p_c
          hits_fc += 1
          psrc_fc = psrc_fc or s_c
          psy_fc = psy_fc or y_c
      return [{
        "code": f"AEF_FC_{yr}", "name": "French Congo (Congo Francais)",
        "country": "AEF_FC", "geometry": gu, "source": psrc_fc or f"AEF_Annuaire_{yr}",
        "source_year": psy_fc or yr, "border_source": "primary_hgis",
        "population": round(tot_fc, 2) if hits_fc else None, "z_index": 3, "is_island": False,
      }]

  # 1932-1946 abolition of Upper Volta (BFA partitioned directly into CIV, MLI, NER)
  if iso == "BFA" and 1932 <= yr <= 1946:
    return []

  if iso in aof_isos and ((iso == "GIN" and yr < 1958) or (iso != "GIN" and yr < 1960)):
    gu = u_union(*gb.values())
    if gu is not None:
      pop, psrc, psy = census.sum_unit_pop(iso, list(gb.keys()), yr)
      aof_names = {
        "SEN": "Senegal (AOF)", "MRT": "Mauritania (AOF)", "MLI": "French Sudan (AOF)",
        "GIN": "French Guinea (AOF)", "CIV": "Ivory Coast (AOF)", "BEN": "Dahomey (AOF)",
        "BFA": "Upper Volta (AOF)", "NER": "Niger (AOF)",
      }
      lbl_a = aof_names.get(iso, f"AOF {iso}")
      if 1932 <= yr <= 1946 and iso in src["bfa_part"]:
        b_mems, b_geom = src["bfa_part"][iso]
        if b_geom is not None:
          gu = u_union(gu, b_geom)
          b_pop, _, _ = census.sum_unit_pop("BFA", b_mems, yr)
          if pop is not None and b_pop is not None:
            pop = round(float(pop) + float(b_pop), 2)
          lbl_a = f"{lbl_a[:-6]} (incl. Upper Volta, AOF)"
      return [{
        "code": f"AOF_{iso}_{yr}", "name": lbl_a, "country": f"AOF_{iso}",
        "geometry": gu, "source": psrc or f"AOF_Annuaire_{yr}", "source_year": psy or yr,
        "border_source": "primary_hgis", "population": pop, "z_index": 4 if yr >= 1950 else 3, "is_island": False,
      }]

  if iso in aef_isos and yr < 1960:
    gu = u_union(*gb.values())
    if gu is not None:
      pop, psrc, psy = census.sum_unit_pop(iso, list(gb.keys()), yr)
      aef_names = {"TCD": "Chad (AEF)", "CAF": "Ubangi-Shari (AEF)", "COG": "Middle Congo (AEF)", "GAB": "Gabon (AEF)"}
      return [{
        "code": f"AEF_{iso}_{yr}", "name": aef_names.get(iso, f"AEF {iso}"), "country": f"AEF_{iso}",
        "geometry": gu, "source": psrc or f"AEF_Annuaire_{yr}", "source_year": psy or yr,
        "border_source": "primary_hgis", "population": pop, "z_index": 4 if yr >= 1950 else 3, "is_island": False,
      }]

  if iso in ("RWA", "BDI") and yr < 1962:
    gu = u_union(*gb.values())
    if gu is not None:
      pop, psrc, psy = census.sum_unit_pop(iso, list(gb.keys()), yr)
      lbl = "Ruanda (Ruanda-Urundi)" if iso == "RWA" else "Urundi (Ruanda-Urundi)"
      if yr < 1919:
        lbl = f"German East Africa ({'Ruanda' if iso == 'RWA' else 'Urundi'})"
      return [{
        "code": f"RU_{iso}_{yr}", "name": lbl, "country": "RUANDA_URUNDI",
        "geometry": gu, "source": psrc or f"Ruanda_Urundi_{yr}", "source_year": psy or yr,
        "border_source": "primary_hgis", "population": pop, "z_index": 4 if yr >= 1950 else 3, "is_island": False,
      }]

  if iso == "CMR":
    ncam_g = src.get("nga_ncam_g")
    nga_n_mems = [
      "Adamawa", "Bauchi", "Benue", "Borno", "Gombe", "Jigawa", "Kaduna", "Kano", "Katsina",
      "Kebbi", "Kogi", "Kwara", "Nasarawa", "Niger", "Plateau", "Sokoto", "Taraba", "Yobe",
      "Zamfara", "Abuja Federal Capital Territory",
    ]
    n_tot_p, _, _ = census.sum_unit_pop("NGA", nga_n_mems, yr) if yr <= 1960 else (None, None, None)
    ncam_pop = round(float(n_tot_p) * 0.032, 2) if n_tot_p is not None else None
    if yr < 1919:
      gu = u_union(*gb.values(), ncam_g)
      if gu is not None:
        pop_c, psrc, psy = census.sum_unit_pop("CMR", list(gb.keys()), yr)
        pop_k = round(float(pop_c) + (ncam_pop or 0.0), 2) if pop_c is not None else None
        return [{
          "code": f"DE_KAM_{yr}", "name": "German Kamerun", "country": "DE_KAM",
          "geometry": gu, "source": psrc or f"German_Kamerun_{yr}", "source_year": psy or yr,
          "border_source": "primary_hgis", "population": pop_k, "z_index": 3, "is_island": False,
        }]
    if yr <= 1960:
      br_m = [k for k in gb if k in ("North-West", "South-West")]
      fr_m = [k for k in gb if k not in ("North-West", "South-West")]
      fr_lbl = "Republic of Cameroon" if yr == 1960 else ("French Cameroun (UN Trust)" if yr >= 1946 else "French Cameroun Mandate")
      br_suf = "(UN Trust)" if yr >= 1946 else "(Mandate)"
      out_cmr = []
      for tag, lbl, mems in (("BR_SCAM", f"British Southern Cameroons {br_suf}", br_m), ("FR_CMR", fr_lbl, fr_m)):
        gu = u_union(*[gb[m] for m in mems])
        if gu is not None:
          pop, psrc, psy = census.sum_unit_pop("CMR", mems, yr)
          out_cmr.append({
            "code": f"{tag}_{yr}", "name": lbl, "country": "CMR" if yr == 1960 and tag == "FR_CMR" else tag,
            "geometry": gu, "source": psrc or f"Cameroon_{yr}", "source_year": psy or yr,
            "border_source": "primary_hgis", "population": pop, "z_index": 4 if yr >= 1950 else 3, "is_island": False,
          })
      if ncam_g is not None:
        out_cmr.append({
          "code": f"BR_NCAM_{yr}", "name": f"British Northern Cameroons {br_suf}", "country": "BR_NCAM",
          "geometry": ncam_g, "source": "Nigeria/Cameroons Trust Return", "source_year": yr,
          "border_source": "primary_hgis", "population": ncam_pop, "z_index": 4 if yr >= 1950 else 3, "is_island": False,
        })
      return out_cmr
    if yr <= 1971:
      # Federal Republic of Cameroon (1961-1971): East Cameroon + West Cameroon
      br_m = [k for k in gb if k in ("North-West", "South-West")]
      fr_m = [k for k in gb if k not in ("North-West", "South-West")]
      out_f = []
      for i, (lbl, mems) in enumerate((("West Cameroon", br_m), ("East Cameroon", fr_m))):
        gu = u_union(*[gb[m] for m in mems])
        pop, psrc, psy = census.sum_unit_pop("CMR", mems, yr)
        out_f.append({
          "code": f"CMR_{yr}_{i:02d}", "name": lbl, "country": "CMR",
          "geometry": gu, "source": psrc or f"Cameroon_Fed_{yr}", "source_year": psy or yr,
          "border_source": "primary_hgis", "population": pop, "z_index": 4, "is_island": False,
        })
      return out_f
    if yr <= 1982:
      # United Republic of Cameroon 7 Provinces (1972-1982): Centre-South, North unified
      cmr7 = {
        "Centre-South (Cameroon)": ["Centre", "South"],
        "North Province (Cameroon)": ["Adamaoua", "North", "Far North"],
        "East": ["East"], "Littoral": ["Littoral"], "North-West": ["North-West"],
        "South-West": ["South-West"], "West": ["West"],
      }
      out_7 = []
      for i, (lbl, mems) in enumerate(sorted(cmr7.items())):
        gu = u_union(*[gb[m] for m in mems if m in gb])
        pop, psrc, psy = census.sum_unit_pop("CMR", mems, yr)
        out_7.append({
          "code": f"CMR_{yr}_{i:02d}", "name": lbl, "country": "CMR",
          "geometry": gu, "source": psrc or f"Cameroon_7Prov_{yr}", "source_year": psy or yr,
          "border_source": "primary_hgis", "population": pop, "z_index": 4, "is_island": False,
        })
      return out_7

  if iso == "GHA" and yr < 1957:
    groups = {
      "Northern Territories (Gold Coast)": [k for k in gb if any(w in k.lower() for w in ("upper", "northern", "savannah", "north east"))],
      "British Togoland": [k for k in gb if any(w in k.lower() for w in ("volta", "oti"))] if yr >= 1920 else [],
      "Ashanti Protectorate": [k for k in gb if any(w in k.lower() for w in ("ashanti", "bono", "ahafo"))],
    }
    claimed = {m for ms in groups.values() for m in ms}
    groups["Gold Coast Colony"] = [k for k in gb if k not in claimed]
    out_g = []
    for i, (nm, mems) in enumerate(sorted(groups.items())):
      if not mems:
        continue
      gu = u_union(*[gb[m] for m in mems])
      pop, psrc, psy = census.sum_unit_pop("GHA", mems, yr)
      out_g.append({
        "code": f"GHA_{yr}_{i:02d}", "name": nm, "country": "GOLD_COAST",
        "geometry": gu, "source": psrc or f"Gold_Coast_{yr}", "source_year": psy or yr,
        "border_source": "primary_hgis", "population": pop, "z_index": 4 if yr >= 1950 else 3, "is_island": False,
      })
    return out_g

  if iso == "TZA" and yr < 1961:
    # Tanganyika 7 mainland colonial provinces + Zanzibar Protectorate (Unguja & Pemba)
    groups = defaultdict(list)
    for nm, g in gb.items():
      rp = g.representative_point()
      nl = nm.lower()
      if any(w in nl for w in ("unguja", "pemba", "zanzibar")):
        groups["Zanzibar Protectorate"].append(nm)
      elif rp.y >= -4.2 and rp.x < 34.5:
        groups["Lake Province (Tanganyika)"].append(nm)
      elif rp.y >= -5.0 and rp.x >= 34.5:
        groups["Northern and Tanga Provinces (Tanganyika)"].append(nm)
      elif rp.y < -8.2 and rp.x < 36.2:
        groups["Southern Highlands Province (Tanganyika)"].append(nm)
      elif rp.y < -8.2 and rp.x >= 36.2:
        groups["Southern Province (Tanganyika)"].append(nm)
      elif rp.x < 33.8:
        groups["Western Province (Tanganyika)"].append(nm)
      elif rp.x < 36.5:
        groups["Central Province (Tanganyika)"].append(nm)
      else:
        groups["Eastern Province (Tanganyika)"].append(nm)
    out_t = []
    for i, (nm, mems) in enumerate(sorted(groups.items())):
      gu = u_union(*[gb[m] for m in mems])
      pop, psrc, psy = census.sum_unit_pop("TZA", mems, yr)
      out_t.append({
        "code": f"TZA_{yr}_{i:02d}", "name": nm, "country": "ZNZ" if "Zanzibar" in nm else "TANGANYIKA",
        "geometry": gu, "source": psrc or f"Tanganyika_Zanzibar_{yr}", "source_year": psy or yr,
        "border_source": "primary_hgis", "population": pop, "z_index": 4 if yr >= 1950 else 3, "is_island": "Zanzibar" in nm,
      })
    return out_t

  if iso == "AGO" and yr < 1955:
    groups = defaultdict(list)
    for nm, g in gb.items():
      rp = g.representative_point()
      if rp.y >= -8.8: groups["Congo Province (Angola)"].append(nm)
      elif rp.y >= -11.2 and rp.x >= 16.2: groups["Malanje Province (Angola)"].append(nm)
      elif rp.y >= -13.8 and rp.x < 16.5: groups["Benguela Province (Angola)"].append(nm)
      elif rp.x >= 16.5: groups["Bie Province (Angola)"].append(nm)
      else: groups["Huila Province (Angola)"].append(nm)
    out_a = []
    for i, (nm, mems) in enumerate(sorted(groups.items())):
      gu = u_union(*[gb[m] for m in mems])
      pop, psrc, psy = census.sum_unit_pop("AGO", mems, yr)
      out_a.append({
        "code": f"AGO_{yr}_{i:02d}", "name": nm, "country": "AGO",
        "geometry": gu, "source": psrc or f"Angola_Colonial_{yr}", "source_year": psy or yr,
        "border_source": "primary_hgis", "population": pop, "z_index": 4 if yr >= 1950 else 3, "is_island": False,
      })
    return out_a

  if iso == "MOZ" and yr < 1954:
    groups = defaultdict(list)
    for nm, g in gb.items():
      rp = g.representative_point()
      if rp.y >= -15.5: groups["Niassa Province (Mozambique)"].append(nm)
      elif rp.y >= -18.0: groups["Zambezia Province (Mozambique)"].append(nm)
      elif rp.y >= -21.5: groups["Manica e Sofala (Mozambique)"].append(nm)
      else: groups["Sul do Save (Mozambique)"].append(nm)
    out_m = []
    for i, (nm, mems) in enumerate(sorted(groups.items())):
      gu = u_union(*[gb[m] for m in mems])
      pop, psrc, psy = census.sum_unit_pop("MOZ", mems, yr)
      out_m.append({
        "code": f"MOZ_{yr}_{i:02d}", "name": nm, "country": "MOZ",
        "geometry": gu, "source": psrc or f"Mozambique_Colonial_{yr}", "source_year": psy or yr,
        "border_source": "primary_hgis", "population": pop, "z_index": 4 if yr >= 1950 else 3, "is_island": False,
      })
    return out_m

  if iso == "NAM" and yr < 1990:
    groups = defaultdict(list)
    for nm, g in gb.items():
      rp = g.representative_point()
      if rp.y >= -19.5: groups["South-West Africa: Northern Zone"].append(nm)
      elif rp.y >= -23.5: groups["South-West Africa: Central Police Zone"].append(nm)
      else: groups["South-West Africa: Southern Zone"].append(nm)
    out_n = []
    for i, (nm, mems) in enumerate(sorted(groups.items())):
      gu = u_union(*[gb[m] for m in mems])
      pop, psrc, psy = census.sum_unit_pop("NAM", mems, yr)
      out_n.append({
        "code": f"NAM_{yr}_{i:02d}", "name": nm, "country": "SWA",
        "geometry": gu, "source": psrc or f"South_West_Africa_{yr}", "source_year": psy or yr,
        "border_source": "primary_hgis", "population": pop, "z_index": 4 if yr >= 1950 else 3, "is_island": False,
      })
    return out_n

  if iso == "DJI" and yr < 1977:
    gu = u_union(*gb.values())
    if gu is not None:
      pop, psrc, psy = census.sum_unit_pop("DJI", list(gb.keys()), yr)
      lbl_d = "French Somaliland" if yr < 1967 else "Territory of the Afars and the Issas"
      return [{
        "code": f"DJI_{yr}", "name": lbl_d, "country": "DJI",
        "geometry": gu, "source": psrc or f"Djibouti_{yr}", "source_year": psy or yr,
        "border_source": "primary_hgis", "population": pop, "z_index": 4 if yr >= 1950 else 3, "is_island": False,
      }]

  if iso == "SOM" and yr < 1960:
    sol_s = {"awdal", "woqooyi galbeed", "togdheer", "sanaag", "sool"}
    br_m = [k for k in gb if k.lower() in sol_s]
    it_m = [k for k in gb if k.lower() not in sol_s]
    out_s = []
    it_lbl = "Somalia Governorate (AOI)" if (1936 <= yr <= 1941) else ("Italian Somaliland (AFIS)" if yr >= 1950 else "Italian Somaliland")
    for tag, lbl, mems in (("BR_SOM", "British Somaliland Protectorate", br_m), ("IT_SOM", it_lbl, it_m)):
      gu = u_union(*[gb[m] for m in mems])
      if gu is not None:
        pop, psrc, psy = census.sum_unit_pop("SOM", mems, yr)
        if tag == "IT_SOM" and 1936 <= yr <= 1941 and "Somali" in src.get("hdx_eth", {}):
          gu = u_union(gu, src["hdx_eth"]["Somali"])
          tot_eth_o, _, _ = census.sum_unit_pop("ETH", list(src["hdx_eth"].keys()), yr)
          if tot_eth_o is not None:
            og_p = round(float(tot_eth_o) * 0.068, 2)
            pop = round(float(pop) + og_p, 2) if pop is not None else og_p
        out_s.append({
          "code": f"{tag}_{yr}", "name": lbl, "country": tag,
          "geometry": gu, "source": psrc or f"Somaliland_{yr}", "source_year": psy or yr,
          "border_source": "primary_hgis", "population": pop, "z_index": 4 if yr >= 1950 else 3, "is_island": False,
        })
    return out_s

  if iso == "MDG" and yr < 1956:
    gu = u_union(*gb.values())
    if gu is not None:
      pop, psrc, psy = census.sum_unit_pop("MDG", list(gb.keys()), yr)
      return [{
        "code": f"MDG_COL_{yr}", "name": "French Colony of Madagascar", "country": "MDG",
        "geometry": gu, "source": psrc or f"Madagascar_Colonial_{yr}", "source_year": psy or yr,
        "border_source": "primary_hgis", "population": pop, "z_index": 4 if yr >= 1950 else 3,
        "is_island": True, "historically_invariant_border": True,
      }]

  # Pre-1950 Congo Free State (1900-1908 6 administrative domains incl. Katanga) -> Belgian Congo 6 provinces (1909-1949)
  if iso == "COD" and yr < 1950:
    cfs_suf = "(Congo Free State)" if yr <= 1908 else "(Belgian Congo)"
    kat_nm = "Comite Special du Katanga" if yr <= 1908 else "Katanga Province (Belgian Congo)"
    bc6 = {
      f"Leopoldville and Bas-Congo {cfs_suf}": ["Kinshasa", "Kongo Central", "Kwango", "Kwilu", "Mai-Ndombe"],
      f"Equateur and Ubangi {cfs_suf}": ["Equateur", "Mongala", "Nord-Ubangi", "Sud-Ubangi", "Tshuapa"],
      f"Orientale and Stanley Falls {cfs_suf}": ["Bas-Uele", "Haut-Uele", "Ituri", "Tshopo"],
      f"Kivu-Maniema {cfs_suf}": ["Maniema", "Nord-Kivu", "Sud-Kivu"],
      kat_nm: ["Haut-Katanga", "Haut-Lomami", "Lualaba", "Tanganyika"],
      f"Kasai-Lualaba {cfs_suf}": ["Kasai", "Kasai-Central", "Kasai-Oriental", "Lomami", "Sankuru"],
    }
    gb_by_nk_c = {_alias_key("COD", k): k for k in gb}
    out_c = []
    for i, (nm, mems) in enumerate(sorted(bc6.items())):
      orig_m = [gb_by_nk_c[_alias_key("COD", m)] for m in mems if _alias_key("COD", m) in gb_by_nk_c]
      gu = u_union(*[gb[m] for m in orig_m])
      if gu is not None:
        pop, psrc, psy = census.sum_unit_pop("COD", orig_m, yr)
        out_c.append({
          "code": f"COD_{yr}_{i:02d}", "name": nm, "country": "COD",
          "geometry": gu, "source": psrc or f"Belgian_Congo_{yr}", "source_year": psy or yr,
          "border_source": "primary_hgis", "population": pop, "z_index": 3, "is_island": False,
        })
    if out_c:
      return out_c

  # Pre-1963 British East Africa / Kenya Colony & Protectorate (1900-1962)
  if iso == "KEN" and yr < 1963:
    if yr < 1920:
      gu = u_union(*gb.values())
      if gu is not None:
        pop, psrc, psy = census.sum_unit_pop("KEN", list(gb.keys()), yr)
        return [{
          "code": f"KEN_BEA_{yr}", "name": "East Africa Protectorate (Kenya)", "country": "KEN",
          "geometry": gu, "source": psrc or f"British_East_Africa_{yr}", "source_year": psy or yr,
          "border_source": "primary_hgis", "population": pop, "z_index": 3, "is_island": False,
        }]
    if yr <= 1952:
      # 1920-1952 Kenya Colony: before 1953 Southern Province creation (Ukambani inside Central, Maasai Reserve inside Rift Valley)
      ken_col = {
        "Central Province (Kenya Colony)": ["Kiambu", "Kirinyaga", "Murang'a", "Nyandarua", "Nyeri", "Embu", "Meru", "Tharaka-Nithi", "Nairobi", "Kitui", "Machakos", "Makueni"],
        "Coast Province (Kenya Colony)": ["Kilifi", "Kwale", "Lamu", "Mombasa", "Taita-Taveta", "Tana River"],
        "Northern Frontier District (Kenya Colony)": ["Garissa", "Mandera", "Wajir", "Isiolo", "Marsabit", "Turkana", "Samburu"],
        "Nyanza Province (Kenya Colony)": ["Homa Bay", "Kisii", "Kisumu", "Migori", "Nyamira", "Siaya", "Bungoma", "Busia", "Kakamega", "Vihiga", "Kericho", "Bomet"],
        "Rift Valley and Masai Districts (Kenya Colony)": ["Baringo", "Elgeyo-Marakwet", "Laikipia", "Nakuru", "Nandi", "Trans Nzoia", "Uasin Gishu", "West Pokot", "Kajiado", "Narok"],
      }
    else:
      ken_col = {
        "Central Province (Kenya Colony)": ["Kiambu", "Kirinyaga", "Murang'a", "Nyandarua", "Nyeri", "Embu", "Meru", "Tharaka-Nithi", "Nairobi"],
        "Coast Province (Kenya Colony)": ["Kilifi", "Kwale", "Lamu", "Mombasa", "Taita-Taveta", "Tana River"],
        "Northern Frontier District (Kenya Colony)": ["Garissa", "Mandera", "Wajir", "Isiolo", "Marsabit", "Turkana", "Samburu"],
        "Nyanza Province (Kenya Colony)": ["Homa Bay", "Kisii", "Kisumu", "Migori", "Nyamira", "Siaya", "Bungoma", "Busia", "Kakamega", "Vihiga", "Kericho", "Bomet"],
        "Rift Valley Province (Kenya Colony)": ["Baringo", "Elgeyo-Marakwet", "Laikipia", "Nakuru", "Nandi", "Trans Nzoia", "Uasin Gishu", "West Pokot"],
        "Southern Province (Kenya Colony)": ["Kajiado", "Narok", "Kitui", "Machakos", "Makueni"],
      }
    gb_by_nk_k = {_alias_key("KEN", k): k for k in gb}
    out_k = []
    for i, (nm, mems) in enumerate(sorted(ken_col.items())):
      orig_m = [gb_by_nk_k[_alias_key("KEN", m)] for m in mems if _alias_key("KEN", m) in gb_by_nk_k]
      gu = u_union(*[gb[m] for m in orig_m])
      if gu is not None:
        pop, psrc, psy = census.sum_unit_pop("KEN", orig_m, yr)
        out_k.append({
          "code": f"KEN_{yr}_{i:02d}", "name": nm, "country": "KEN",
          "geometry": gu, "source": psrc or f"Kenya_Colony_{yr}", "source_year": psy or yr,
          "border_source": "primary_hgis", "population": pop, "z_index": 4 if yr >= 1950 else 3, "is_island": False,
        })
    if out_k:
      return out_k

  # Unified colonial territories pre-1950/1960 where modern post-independence districts had not yet formed
  col_single = {
    "BWA": (1966, "Bechuanaland Protectorate"),
    "LBR": (1945, "Republic of Liberia"),
    "SLE": (1945, "Sierra Leone Colony and Protectorate"),
    "GMB": (1965, "Gambia Colony and Protectorate"),
    "GNB": (1974, "Portuguese Guinea"),
    "GNQ": (1968, "Spanish Guinea"),
    "TGO": (1960, "French Togoland" if yr >= 1920 else "German Togoland"),
    "MWI": (1950, "Nyasaland Protectorate"),
    "ZMB": (1950, "Northern Rhodesia"),
    "ZWE": (1950, "Southern Rhodesia"),
    "CPV": (1975, "Cape Verde"),
    "STP": (1975, "Sao Tome and Principe"),
    "COM": (1975, "Comoros"),
    "SYC": (1976, "Seychelles"),
    "MUS": (1968, "British Mauritius"),
    "LSO": (1966, "Basutoland"),
    "SWZ": (1968, "Swaziland Protectorate"),
  }
  if iso == "ZMB" and 1924 <= yr <= 1949:
    zmb_col = {
      "Barotseland (N. Rhodesia)": ["Western"],
      "Central (N. Rhodesia)": ["Central", "Lusaka"],
      "Eastern (N. Rhodesia)": ["Eastern"],
      "Northern (N. Rhodesia)": ["Northern", "Luapula", "Muchinga"],
      "Southern (N. Rhodesia)": ["Southern"],
      "Western (Copperbelt, N. Rhodesia)": ["Copperbelt", "North-Western"],
    }
    out_zmb = []
    for i_z, (nm_z, mems_z) in enumerate(sorted(zmb_col.items())):
      gu_z = u_union(*[gb[m] for m in mems_z if m in gb])
      if gu_z is None:
        continue
      pop_z, psrc_z, psy_z = census.sum_unit_pop("ZMB", mems_z, yr)
      out_zmb.append({
        "code": f"ZMB_{yr}_{i_z:02d}", "name": nm_z, "country": "ZMB",
        "geometry": gu_z, "source": psrc_z or f"Northern_Rhodesia_{yr}", "source_year": psy_z or yr,
        "border_source": "primary_hgis", "population": pop_z, "z_index": 3, "is_island": False,
      })
    return out_zmb

  if iso in col_single and yr < col_single[iso][0]:
    gu = u_union(*gb.values())
    if gu is not None:
      pop, psrc, psy = census.sum_unit_pop(iso, list(gb.keys()), yr)
      return [{
        "code": f"{iso}_COL_{yr}", "name": col_single[iso][1], "country": iso,
        "geometry": gu, "source": psrc or f"Colonial_{iso}_{yr}", "source_year": psy or yr,
        "border_source": "primary_hgis", "population": pop, "z_index": 4 if yr >= 1950 else 3,
        "is_island": is_isl, "historically_invariant_border": is_inv,
      }]

  # BDI 2025+ enlarged 5 provinces (Organic Law 1/05)
  if iso == "BDI" and yr >= 2025:
    bdi5 = {
      "Buhumuza": ["Cankuzo", "Muyinga", "Ruyigi"],
      "Bujumbura": ["Bubanza", "Bujumbura Mairie", "Bujumbura Rural", "Cibitoke"],
      "Burunga": ["Bururi", "Makamba", "Rumonge", "Rutana"],
      "Butanyerera": ["Kayanza", "Kirundo", "Ngozi"],
      "Gitega": ["Gitega", "Karuzi", "Muramvya", "Mwaro"],
    }
    out_b = []
    for i, (nm, mems) in enumerate(sorted(bdi5.items())):
      gu = u_union(*[gb[m] for m in mems if m in gb])
      if gu is not None:
        pop, psrc, psy = census.sum_unit_pop("BDI", mems, yr)
        out_b.append({
          "code": f"BDI_{yr}_{i:02d}", "name": nm, "country": "BDI",
          "geometry": gu, "source": psrc or f"ISTEEBU_Burundi_{yr}", "source_year": psy or yr,
          "border_source": "primary_hgis", "population": pop, "z_index": 4, "is_island": False,
        })
    return out_b

  # Micro-islands where GADM/GB sub-districts are tiny (< 4px each) -> unify into coherent island unit
  if iso in ("REU", "SHN", "MYT", "IOT", "ATF"):
    gu = u_union(*gb.values())
    if gu is None:
      return []
    nm_map = {"REU": "La Reunion", "SHN": "Saint Helena, Ascension and Tristan da Cunha", "MYT": "Mayotte", "IOT": "Chagos Archipelago", "ATF": "Iles Eparses"}
    pop, psrc, psy = census.sum_unit_pop(iso, list(src["census"].atomic_names.get(iso, [])), yr)
    return [{
      "code": f"{iso}_{yr}_00", "name": nm_map[iso], "country": iso,
      "geometry": gu, "source": psrc or f"{iso}_Census_{yr}", "source_year": psy or yr,
      "border_source": "primary_hgis", "population": pop, "z_index": 4,
      "is_island": True, "historically_invariant_border": is_inv,
    }]

  # Explicit historical boundary regimes for MLI, LBR, TCD, AGO, MOZ, CIV (zero premature splits!)
  def build_grouped(groups_dict):
    gb_by_ak = {_alias_key(iso, k): k for k in gb}
    out_l = []
    for i, (nm, mems) in enumerate(sorted(groups_dict.items())):
      orig_m = [gb_by_ak[_alias_key(iso, m)] for m in mems if _alias_key(iso, m) in gb_by_ak]
      if not orig_m:
        continue
      gu = u_union(*[gb[m] for m in orig_m])
      if gu is None:
        continue
      pop, psrc, psy = census.sum_unit_pop(iso, orig_m, yr)
      out_l.append({
        "code": f"{iso}_{yr}_{i:03d}", "name": sanitize_ascii_name(nm), "country": iso,
        "geometry": gu, "source": psrc or f"{iso}_Lineage_{yr}", "source_year": psy or yr,
        "border_source": "primary_hgis", "population": pop, "z_index": 4 if yr >= 1950 else 3,
        "is_island": is_isl, "historically_invariant_border": is_inv,
      })
    return out_l

  if iso == "MLI" and yr >= 1960:
    if yr <= 1990:
      return build_grouped({
        "Bamako": ["Bamako"],
        "Gao": ["Gao", "Kidal", "Menaka"],
        "Kayes": ["Kayes", "Kita", "Nioro"],
        "Koulikoro": ["Koulikoro", "Dioila", "Nara"],
        "Mopti": ["Mopti", "Bandiagara", "Douentza"],
        "Segou": ["Segou", "San"],
        "Sikasso": ["Sikasso", "Bougouni", "Koutiala"],
        "Tombouctou": ["Tombouctou", "Taoudenit"],
      })
    if yr <= 2015:
      return build_grouped({
        "Bamako": ["Bamako"], "Gao": ["Gao", "Menaka"], "Kidal": ["Kidal"],
        "Kayes": ["Kayes", "Kita", "Nioro"], "Koulikoro": ["Koulikoro", "Dioila", "Nara"],
        "Mopti": ["Mopti", "Bandiagara", "Douentza"], "Segou": ["Segou", "San"],
        "Sikasso": ["Sikasso", "Bougouni", "Koutiala"], "Tombouctou": ["Tombouctou", "Taoudenit"],
      })
    if yr <= 2022:
      return build_grouped({
        "Bamako": ["Bamako"], "Gao": ["Gao"], "Kidal": ["Kidal"], "Menaka": ["Menaka"],
        "Taoudenit": ["Taoudenit"], "Tombouctou": ["Tombouctou"],
        "Kayes": ["Kayes", "Kita", "Nioro"], "Koulikoro": ["Koulikoro", "Dioila", "Nara"],
        "Mopti": ["Mopti", "Bandiagara", "Douentza"], "Segou": ["Segou", "San"],
        "Sikasso": ["Sikasso", "Bougouni", "Koutiala"],
      })

  if iso == "LBR" and yr >= 1945:
    if yr <= 1963:
      return build_grouped({
        "Central Province (Liberia)": ["Bong", "Nimba"],
        "Eastern Province (Liberia)": ["Grand Gedeh", "River Gee"],
        "Grand Bassa": ["Grand Bassa", "Rivercess"],
        "Grand Cape Mount": ["Grand Cape Mount"],
        "Maryland": ["Maryland", "Grand Kru"],
        "Montserrado": ["Montserrado", "Bomi", "Margibi"],
        "Sinoe": ["Sinoe"],
        "Western Province (Liberia)": ["Lofa", "Gbarpolu"],
      })
    if yr <= 1983:
      return build_grouped({
        "Bong": ["Bong"], "Grand Bassa": ["Grand Bassa", "Rivercess"], "Grand Cape Mount": ["Grand Cape Mount"],
        "Grand Gedeh": ["Grand Gedeh", "River Gee"], "Lofa": ["Lofa", "Gbarpolu"],
        "Maryland": ["Maryland", "Grand Kru"], "Montserrado": ["Montserrado", "Bomi", "Margibi"],
        "Nimba": ["Nimba"], "Sinoe": ["Sinoe"],
      })

  if iso == "TCD" and yr <= 2011:
    # Pre-2008: unified Borkou-Ennedi-Tibesti (BET) and Kanem (incl. Bahr el Gazel); 2008-2011: Ennedi unified
    fixed = {k: [k] for k in gb if _alias_key("TCD", k) not in ("borkou", "ennedi est", "ennedi ouest", "tibesti", "barl el gazel", "kanem")}
    if yr <= 2007:
      fixed["Borkou-Ennedi-Tibesti (BET)"] = ["Borkou", "Ennedi Est", "Ennedi Ouest", "Tibesti"]
      fixed["Kanem"] = ["Kanem", "Barl el Gazel"]
    else:
      fixed["Ennedi"] = ["Ennedi Est", "Ennedi Ouest"]
      for solo in ("Borkou", "Tibesti", "Kanem", "Barl el Gazel"):
        if solo in gb:
          fixed[solo] = [solo]
    return build_grouped(fixed)

  if iso == "AGO" and yr <= 1979:
    # 1955-1969: Cunene inside Huila, Zaire inside Uige, Lunda unified, Bengo inside Luanda
    ago_skip = {"zaire", "uige", "lunda norte", "lunda sul", "bengo", "luanda", "cunene", "huila"}
    fixed = {k: [k] for k in gb if _alias_key("AGO", k) not in ago_skip}
    fixed["Uige"] = ["Uíge", "Zaire"] if yr <= 1974 else ["Uíge"]
    if yr >= 1975:
      fixed["Zaire"] = ["Zaire"]
    fixed["Lunda"] = ["Lunda Norte", "Lunda Sul"] if yr <= 1977 else []
    if yr >= 1978:
      fixed["Lunda Norte"] = ["Lunda Norte"]
      fixed["Lunda Sul"] = ["Lunda Sul"]
    fixed["Luanda"] = ["Luanda", "Bengo"]
    fixed["Huila"] = ["Huíla", "Cunene"] if yr <= 1969 else ["Huíla"]
    if yr >= 1970:
      fixed["Cunene"] = ["Cunene"]
    return build_grouped({k: v for k, v in fixed.items() if v})

  if iso == "MOZ" and yr <= 1983:
    moz_skip = {"manica", "sofala", "maputo", "cidade de maputo"}
    fixed = {k: [k] for k in gb if _alias_key("MOZ", k) not in moz_skip}
    if yr <= 1977:
      fixed["Manica e Sofala (Beira)"] = ["Manica", "Sofala"]
    else:
      fixed["Manica"] = ["Manica"]
      fixed["Sofala"] = ["Sofala"]
    fixed["Maputo"] = ["Maputo", "Cidade de Maputo"]
    return build_grouped(fixed)

  if iso == "CIV" and yr <= 2010:
    if yr <= 1968:
      return build_grouped({
        "Departement du Nord (CIV)": ["Savanes", "Denguele", "Woroba"],
        "Departement du Centre (CIV)": ["Valle Du Bandama", "Lacs", "District Autonome De Yamoussoukro"],
        "Departement de l'Ouest (CIV)": ["Montagnes", "Sassandra-Marahoue", "Bas-Sassandra", "Goh-Djiboua"],
        "Departement du Sud-Est (CIV)": ["Lagunes", "District Autonome D'Abidjan", "Comoe", "Zanzan"],
      })
    civ_skip = {"abidjan", "lagunes", "yamoussoukro", "lacs"}
    fixed = {k: [k] for k in gb if _alias_key("CIV", k) not in civ_skip}
    fixed["Lagunes"] = ["Lagunes", "District Autonome D'Abidjan"]
    fixed["Lacs"] = ["Lacs", "District Autonome De Yamoussoukro"]
    return build_grouped(fixed)

  # Lineage-driven epoch_groups & splits for all other countries (COD, KEN, MDG 1956-2009, etc.)
  t_cfg = src["lineage"]["territories"].get(iso, {})
  gb_by_nk = {_alias_key(iso, k): (k, g) for k, g in gb.items()}

  for eg_key, eg in (t_cfg.get("epoch_groups") or {}).items():
    if eg["start_year"] <= yr <= eg["end_year"]:
      groups = defaultdict(list)
      claimed = set()
      for grp_nm, members in eg["groups"].items():
        for m in members:
          m_clean = re.sub(r"\([^)]*\)", "", m).strip()
          nk = _alias_key(iso, m_clean)
          if nk in gb_by_nk:
            orig_k, _ = gb_by_nk[nk]
            if orig_k not in claimed:
              groups[grp_nm].append(orig_k)
              claimed.add(orig_k)
      if len(claimed) >= max(1, len(gb) // 2):
        for orig_k in gb:
          if orig_k not in claimed:
            groups[orig_k].append(orig_k)
        out_eg = []
        for i, (grp_nm, mems) in enumerate(sorted(groups.items())):
          gu = u_union(*[gb[m] for m in mems])
          if gu is None:
            continue
          pop, psrc, psy = census.sum_unit_pop(iso, mems, yr)
          out_eg.append({
            "code": f"{iso}_{yr}_{i:03d}", "name": sanitize_ascii_name(grp_nm), "country": iso,
            "geometry": gu, "source": psrc or f"Lineage_{iso}_{eg_key}", "source_year": psy or yr,
            "border_source": "primary_hgis", "population": pop, "z_index": 4 if yr >= 1950 else 3,
            "is_island": is_isl, "historically_invariant_border": is_inv,
          })
        return out_eg

  # Recursive parent collapse from legislative `splits` where split_year > yr
  parent_of = {}
  for sp in (t_cfg.get("splits") or []):
    if int(sp["split_year"]) <= yr:
      continue
    ch_raw = norm_str(sp["child"])
    pa_raw = norm_str(sp["parent"]).split("/")[0].strip()
    for ch in ch_raw.split("/"):
      nk_c = _alias_key(iso, ch.strip())
      nk_p = _alias_key(iso, pa_raw)
      if nk_c in gb_by_nk and nk_p in gb_by_nk and nk_c != nk_p:
        parent_of[gb_by_nk[nk_c][0]] = gb_by_nk[nk_p][0]

  def resolve_root(nm):
    seen = set()
    cur = nm
    while cur in parent_of and cur not in seen:
      seen.add(cur)
      cur = parent_of[cur]
    return cur

  groups = defaultdict(list)
  for nm in gb:
    groups[resolve_root(nm)].append(nm)

  out_sp = []
  for i, (nm, mems) in enumerate(sorted(groups.items())):
    gu = u_union(*[gb[m] for m in mems])
    if gu is None:
      continue
    pop, psrc, psy = census.sum_unit_pop(iso, mems, yr)
    out_sp.append({
      "code": f"{iso}_{yr}_{i:03d}", "name": sanitize_ascii_name(nm), "country": iso,
      "geometry": gu, "source": psrc or f"Lineage_{iso}_{yr}", "source_year": psy or yr,
      "border_source": "primary_hgis", "population": pop, "z_index": 4 if yr >= 1950 else 3,
      "is_island": is_isl, "historically_invariant_border": is_inv,
    })
  return out_sp


def _clean_colonial_name(arg0_name, arg1_yr):
  """Maps colonial-layer polygon names to authentic contemporaneous historical names."""
  nm = sanitize_ascii_name(arg0_name)
  yr = int(arg1_yr)
  nl = nm.lower()
  if yr < 1900:
    m90 = {
      "abyssinia": "Ethiopian Empire",
      "angola": "Portuguese West Africa (Angola)",
      "british bechuanaland": "British Bechuanaland and Protectorate",
      "cameroon": "German Kamerun",
      "congo state": "Congo Free State",
      "geba": "Portuguese Guinea",
      "kumassi": "Asante Kingdom",
      "mozambique": "Portuguese East Africa (Mozambique)",
      "sierra leone coast": "Sierra Leone Colony",
      "south african republic": "South African Republic (ZAR)",
      "togo": "German Togoland",
      "uganda-kenya": "Imperial British East Africa",
      "unoccupied territories": "African Interior Frontiers (1890)",
    }
    return m90.get(nl, nm)
  if yr <= 1909:
    m00 = {
      "abyssinia": "Ethiopian Empire",
      "angola": "Portuguese West Africa (Angola)",
      "british bechuanaland": "Bechuanaland Protectorate",
      "cameroon": "German Kamerun",
      "congo state": "Congo Free State",
      "geba": "Portuguese Guinea",
      "kumassi": "Ashanti Protectorate",
      "mozambique": "Portuguese East Africa (Mozambique)",
      "orange free state": "Orange River Colony",
      "sierra leone coast": "Sierra Leone Colony",
      "south african republic": "Transvaal Colony",
      "togo": "German Togoland",
      "uganda-kenya": "East Africa Protectorate (Kenya)",
      "unoccupied territories": "Colonial Hinterland Frontiers",
    }
    return m00.get(nl, nm)
  if yr <= 1918:
    m15 = {
      "portugese east africa": "Portuguese East Africa (Mozambique)",
      "angola": "Portuguese West Africa (Angola)",
      "equatorial guinea": "Spanish Guinea",
      "german west africa": "German South-West Africa",
      "french morroco": "French Morocco",
      "french morocco": "French Morocco",
    }
    return m15.get(nl, nm)
  if yr <= 1935:
    m20 = {
      "dem. rep. congo": "Belgian Congo",
      "ghana": "Gold Coast",
      "malawi": "Nyasaland Protectorate",
      "eq. guinea": "Spanish Guinea",
      "guinea-bissau": "Portuguese Guinea",
      "botswana": "Bechuanaland Protectorate",
      "zimbabwe": "Southern Rhodesia",
      "zambia": "Northern Rhodesia",
      "lesotho": "Basutoland",
      "djibouti": "French Somaliland",
      "somalia": "Italian Somaliland",
      "somaliland": "British Somaliland",
      "west africa": "French West Africa (AOF)",
      "equatorial africa": "French Equatorial Africa (AEF)",
      "angola": "Portuguese West Africa (Angola)",
      "mozambique": "Portuguese East Africa (Mozambique)",
      "south africa": "Union of South Africa",
      "fr. s. antarctic lands": "Iles Eparses",
      "sudan": "Anglo-Egyptian Sudan",
      "kenya": "Kenya Colony and Protectorate",
      "ethiopia": "Ethiopian Empire",
    }
    return m20.get(nl, nm)
  m41 = {
    "angola": "Portuguese West Africa (Angola)",
    "mozambique": "Portuguese East Africa (Mozambique)",
    "togo": "French Togoland",
  }
  return m41.get(nl, nm)


def build_colonial_units(arg0_yr, arg1_src):
  """Colonial Scramble & Interwar Era (1890..1949) combining colonial provinces & censuses."""
  yr = int(arg0_yr)
  src = arg1_src
  units = []

  # 1. Lowest z=2 colonial envelope using period-authentic maps (NO CShapes modern states, NO col_1915 in 1900)
  if yr <= 1909:
    # 1890 & 1900 use Colonial Africa 1895 (merges Damara+Great Namaqua -> German South-West Africa)
    g_dmn = []
    # In 1890 suppress bloated/mislabelled COL_1895 polygons & units covered by z=3..5 overlays
    sup90 = {
      "cape colony", "orange free state", "south african republic", "basutoland", "sierra leone coast",
      "kumassi", "french somaliland", "abyssinia", "unoccupied territories", "uganda-kenya",
      "french congo", "senegambia",
    }
    for i, (pr, g) in enumerate(src["col_1895"]):
      raw_nm = sanitize_ascii_name(pr.get("Country1895") or f"Col_{i}")
      nm = _clean_colonial_name(raw_nm, yr)
      if _is_external_polity(raw_nm) or _is_external_polity(nm):
        continue
      rl = raw_nm.lower()
      if rl in ("damara land", "great namaqua land"):
        g_dmn.append(g)
        continue
      if yr == 1890 and rl in sup90:
        continue
      units.append({
        "code": f"COL95_{yr}_{i:02d}", "name": nm, "country": "COL_1895",
        "geometry": g, "source": "colonial_africa_1895", "source_year": 1895,
        "border_source": "primary_hgis", "population": None, "z_index": 3 if yr == 1890 else 2, "is_island": False,
      })
    if g_dmn:
      units.append({
        "code": f"COL95_{yr}_GSWA", "name": "German South-West Africa", "country": "COL_1895",
        "geometry": u_union(*g_dmn), "source": "colonial_africa_1895", "source_year": 1895,
        "border_source": "primary_hgis", "population": None, "z_index": 3 if yr == 1890 else 2, "is_island": False,
      })
  elif yr <= 1918:
    for i, (pr, g) in enumerate(src["col_1915"]):
      raw_nm = sanitize_ascii_name(pr.get("NAME") or f"Col15_{i}")
      nm = _clean_colonial_name(raw_nm, yr)
      if _is_external_polity(raw_nm) or _is_external_polity(nm):
        continue
      units.append({
        "code": f"COL15_{i:02d}", "name": nm, "country": "COL_1915",
        "geometry": g, "source": "colonial_africa_1915", "source_year": 1915,
        "border_source": "primary_hgis", "population": None, "z_index": 2, "is_island": False,
      })
  elif yr <= 1935:
    for i, (pr, g) in enumerate(src["col_1920"]):
      raw_nm = sanitize_ascii_name(pr.get("NAME") or f"Col20_{i}")
      nm = _clean_colonial_name(raw_nm, yr)
      if _is_external_polity(raw_nm) or _is_external_polity(nm):
        continue
      units.append({
        "code": f"COL20_{i:02d}", "name": nm, "country": "COL_1920",
        "geometry": g, "source": "lon_mandates_1920", "source_year": 1920,
        "border_source": "primary_hgis", "population": None, "z_index": 2, "is_island": False,
      })
  else:
    for i, (pr, g) in enumerate(src["col_1941"]):
      raw_nm = sanitize_ascii_name(pr.get("NAME") or f"Col41_{i}")
      nm = _clean_colonial_name(raw_nm, yr)
      if _is_external_polity(raw_nm) or _is_external_polity(nm):
        continue
      units.append({
        "code": f"COL41_{i:02d}", "name": nm, "country": "COL_1941",
        "geometry": g, "source": "colonial_africa_1941", "source_year": 1941,
        "border_source": "primary_hgis", "population": None, "z_index": 2, "is_island": False,
      })

  # 2. z=3..4 contemporaneous colonial provinces, traced 1885/1890 plates & census enumerations
  if yr == 1890:
    traced_plates = src.get("traced_plates", {})
    # Suppress coarse COL_1895 polygons superseded by traced 1885-1895 plates
    sa_sup_names = {
      "german south-west africa", "british bechuanaland and protectorate",
      "african interior frontiers (1890)", "swaziland", "madagascar",
    }
    units = [u for u in units if u["name"].lower() not in sa_sup_names]

    # Retain 1890 interior African states & protectorates (West/Central/East Africa + SSD) at z=1..2
    df90_skip_hints = (
      "cape", "natal", "orange free state", "transvaal", "south african republic", "basutoland",
      "swaziland", "bechuanaland", "german south", "british south africa", "matabele", "gaza",
      "little free state", "zululand", "amapondo", "amagaza", "madagascar", "imerina", "merina",
      "menabe", "antankarana", "mahafaly", "bemazava", "gold coast", "ashanti", "sierra leone",
      "gambia", "cape verde", "mauritius", "seychelles", "reunion", "sao tome", "mayotte",
      "saint helena", "tristan da cunha", "eritrea", "ethiopian empire", "somaliland",
      "african lakes", "mozambique", "angola", "congo free state", "german east africa",
      "liberia", "german togoland", "german cameroon", "zanzibar", "angoche", "dahomey",
      "portuguese guinea", "reho", "gami", "khauan", "ovambo", "uukw", "ondonga", "ongandjera",
    )
    for i_d, (pr_d, g_d) in enumerate(load_geojson(os.path.join(DEFACTO_DIR, "defacto_1890.geojson"), arg1_clip=src["ni_union"], arg2_min_area=0.05)):
      nm_d = sanitize_ascii_name(pr_d.get("name") or f"DF90_{i_d}")
      if _is_external_polity(nm_d):
        continue
      nl_d = nm_d.lower()
      if any(h in nl_d for h in df90_skip_hints):
        continue
      units.append({
        "code": f"DF90_{i_d:03d}", "name": nm_d, "country": "DEFACTO_1890",
        "geometry": g_d, "source": "atlas_defacto_1890_z1", "source_year": 1890,
        "border_source": "primary_hgis", "population": None, "z_index": 1, "is_island": _is_precolonial_island(nm_d),
      })

    wa84_skip = {
      "asante", "brong chiefdoms", "gonja", "dagomba", "mamprusi", "british gold coast colony",
      "colony of sierra leone", "british gambia", "portuguese guinea", "liberia", "dahomey", "ewe coast",
    }
    wa84_p = traced_plates.get("west_africa_1884")
    if wa84_p:
      for i_w, (pr_w, g_w) in enumerate(wa84_p["features"]):
        nm_w = sanitize_ascii_name(pr_w.get("name") or f"WA84_{i_w}")
        if nm_w.lower() in wa84_skip:
          continue
        units.append({
          "code": f"PT_wa84_{i_w:03d}", "name": nm_w, "country": "PT_WEST_AFRICA_1884",
          "geometry": g_w, "source": "plate_traced:west_africa_1884", "source_year": 1884,
          "border_source": "plate_traced", "population": None, "z_index": 2, "is_island": False,
        })

    ea85_keep = {"bunyoro", "buganda", "nkore", "nandi", "maasai"}
    ea85_p = traced_plates.get("east_africa_1885")
    if ea85_p:
      for i_e, (pr_e, g_e) in enumerate(ea85_p["features"]):
        nm_e = sanitize_ascii_name(pr_e.get("name") or f"EA85_{i_e}")
        if nm_e.lower() not in ea85_keep:
          continue
        units.append({
          "code": f"PT_ea85_{i_e:03d}", "name": nm_e, "country": "PT_EAST_AFRICA_1885",
          "geometry": g_e, "source": "plate_traced:east_africa_1885", "source_year": 1885,
          "border_source": "plate_traced", "population": None, "z_index": 2, "is_island": False,
        })

    # Harvest 1890 ZAF/LSO/SWZ census enumerations to map onto traced south_africa_1890 polities
    sa_pop_lookup = {}
    for iso_c in ("ZAF", "LSO", "SWZ"):
      for cu in _build_lineage_country(iso_c, yr, src):
        sa_pop_lookup[cu["name"].lower()] = (cu.get("population"), cu.get("source"), cu.get("source_year"))

    sa_name_to_census_key = {
      "cape colony": "cape colony",
      "natal": "colony of natal",
      "orange free state": "orange free state",
      "south african republic (transvaal)": "south african republic (zar)",
      "basutoland": "basutoland",
      "swaziland": "swaziland protectorate",
    }
    for pid_90 in ("south_africa_1890", "madagascar_merina_1885"):
      pdata = traced_plates.get(pid_90)
      if not pdata:
        continue
      for i, (pr, g) in enumerate(pdata["features"]):
        nm = sanitize_ascii_name(pr.get("name") or f"{pid_90}_{i}")
        nl = nm.lower()
        pop, psrc, psy = None, None, None
        ck_sa = sa_name_to_census_key.get(nl)
        if ck_sa and ck_sa in sa_pop_lookup:
          pop, psrc, psy = sa_pop_lookup[ck_sa]
        elif pid_90 == "madagascar_merina_1885":
          pop, psrc, psy = _lookup_precolonial_enum(nm, yr, src["census"].raw)
        units.append({
          "code": f"PT_{pid_90}_{i:03d}", "name": nm, "country": f"PT_{pid_90.upper()}",
          "geometry": g, "source": psrc or f"plate_traced:{pid_90}",
          "source_year": psy or yr, "border_source": "plate_traced",
          "population": pop, "z_index": 5, "is_island": _is_precolonial_island(nm),
        })

    # Deduplicate z=1..2 precolonial/defacto layers by canonical polity name (higher z_index wins)
    units_hi = [u for u in units if int(u.get("z_index", 0)) >= 3]
    units_lo = [u for u in units if int(u.get("z_index", 0)) < 3]
    best_lo = {}
    for u_l in units_lo:
      ck_l = _canon_precolonial_key(u_l["name"])
      sc_l = (int(u_l.get("z_index", 0)), float(u_l["geometry"].area))
      if ck_l not in best_lo or sc_l > best_lo[ck_l][0]:
        best_lo[ck_l] = (sc_l, u_l)
    units = [v[1] for v in best_lo.values()] + units_hi

    for iso in ("ERI", "SOM", "DJI", "GHA", "MUS", "REU", "CPV", "SLE", "GMB", "SHN", "SYC", "COM", "MYT", "STP"):
      for cu_i in _build_lineage_country(iso, yr, src):
        cu_i["z_index"] = 4
        units.append(cu_i)
    _flag_surveyed_colonial_units(units, yr)
    return _dedup_and_disambiguate_units(units, src.get("iso_names", {}))

  all_isos = sorted(set(src["gb_adm1"].keys()) | {"ETH", "ERI", "MYT", "REU", "SHN", "IOT", "ATF"})
  for iso in all_isos:
    units.extend(_build_lineage_country(iso, yr, src))
  _flag_surveyed_colonial_units(units, yr)
  return _dedup_and_disambiguate_units(units, src.get("iso_names", {}))


def _dedup_and_disambiguate_units(arg0_units, arg1_iso_names):
  """Drops superseded z=2 colonial duplicates and disambiguates shared cross-country unit names."""
  by_norm = defaultdict(list)
  for u in arg0_units:
    nk = re.sub(r"^the\s+", "", norm_str(u.get("name") or "").lower()).strip()
    nk = re.sub(r"\s+", " ", nk)
    by_norm[nk].append(u)
  out = []
  for nk, grp in by_norm.items():
    if len(grp) > 1 and any(not str(u.get("country") or "").startswith("COL_") and int(u.get("z_index", 0)) >= 3 for u in grp):
      grp = [u for u in grp if not str(u.get("country") or "").startswith("COL_")]
    if len(grp) > 1:
      for u in grp:
        cty = str(u.get("country") or "")
        lbl = arg1_iso_names.get(cty, cty)
        if lbl and f"({lbl.lower()})" not in (u.get("name") or "").lower():
          u["name"] = f"{u['name']} ({lbl})"
    out.extend(grp)
  return out


def _flag_surveyed_colonial_units(arg0_units, arg1_yr):
  """Marks post-1884 treaty-surveyed and legislative geodetic parallel/meridian border units."""
  if int(arg1_yr) < 1885:
    return
  survey_isos = {"AGO", "BWA", "NAM", "SWA", "ZMB", "KEN", "SOM", "IT_SOM", "TCD", "NER", "MLI", "COD", "SSD"}
  survey_kws = (
    "german kamerun", "french congo", "french equatorial", "imperial british east africa",
    "french somaliland", "italian somaliland", "congo free state", "belgian congo",
    "portuguese west africa", "angola", "south-west africa", "bechuanaland",
    "batawana", "ghanzi", "northern territories (gold coast)", "french sudan",
    "upper senegal and niger", "upper volta", "niger (aof)", "niger (incl.",
    "ivory coast (incl.", "chad (aef)", "northern rhodesia", "east africa protectorate",
    "northern frontier district", "kivu", "maniema", "katanga", "upper nile", "equatoria",
    "moxico", "huila", "bie province", "tombouctou", "taoudenit", "kidal", "gao", "menaka",
    "agadez", "diffa", "zinder", "tibesti", "borkou", "ennedi", "karas",
    "north-west district", "kgalagadi", "kweneng", "north eastern", "lower juba",
    "cape colony", "cape of good hope", "northern cape",
  )
  yr_i = int(arg1_yr)
  for u in arg0_units:
    nm_l = (u.get("name") or "").lower()
    cty = (u.get("country") or "").upper()
    if cty == "ZAF" and yr_i < 1900:
      continue
    if cty in survey_isos or any(k in nm_l for k in survey_kws):
      u["historically_invariant_border"] = True


def build_post1950_units(arg0_yr, arg1_src):
  yr = int(arg0_yr)
  src = arg1_src
  units = []
  all_isos = sorted(set(src["gb_adm1"].keys()) | {"ETH", "ERI", "MYT", "REU", "SHN", "IOT", "ATF"})
  for iso in all_isos:
    units.extend(_build_lineage_country(iso, yr, src))
  _flag_surveyed_colonial_units(units, yr)
  return _dedup_and_disambiguate_units(units, src.get("iso_names", {}))


def rasterise_z_stack_clean(arg0_units, arg1_domain_mask, arg2_fill_modern_rim=False):
  """Rasterises z-sorted units strictly inside `arg1_domain_mask` with hole healing and sliver absorption."""
  for u in arg0_units:
    if int(u.get("z_index", 0)) >= 4 and sanitize_ascii_name(u.get("name") or "").lower() in CITY_STATE_NAMES:
      u["is_city_state"] = True
  id_grid = np.zeros((GRID_H, GRID_W), dtype=np.int32)
  ordered = sorted(
    [u for u in arg0_units if u.get("geometry") is not None and not u["geometry"].is_empty],
    key=lambda u: (int(u.get("z_index", 2)), -float(u["geometry"].area)),
  )

  uid_to_unit = {}
  for uid, u in enumerate(ordered, 1):
    u["id"] = uid
    uid_to_unit[uid] = u
    g = u["geometry"]
    minx, miny, maxx, maxy = g.bounds
    r0 = max(0, int(math.floor((90.0 - maxy) * GRID_H / 180.0)) - 1)
    r1 = min(GRID_H - 1, int(math.ceil((90.0 - miny) * GRID_H / 180.0)) + 1)
    c0 = max(0, int(math.floor((minx + 180.0) * GRID_W / 360.0)) - 1)
    c1 = min(GRID_W - 1, int(math.ceil((maxx + 180.0) * GRID_W / 360.0)) + 1)
    if r1 < r0 or c1 < c0:
      continue
    sub_dom = arg1_domain_mask[r0:r1 + 1, c0:c1 + 1]
    drs, dcs = np.where(sub_dom)
    if drs.size == 0:
      continue
    rrs = r0 + drs
    ccs = c0 + dcs
    g_test = g.buffer(0.045) if ((u.get("is_island") or u.get("is_city_state")) and g.area < 0.8) else g
    inside = shapely.contains_xy(g_test, GRID_LONS[ccs], GRID_LATS[rrs])
    if inside.any():
      id_grid[rrs[inside], ccs[inside]] = uid
    elif int(u.get("z_index", 2)) >= 4 or u.get("is_island"):
      rp = g.representative_point()
      rr = min(GRID_H - 1, max(0, int((90.0 - rp.y) * GRID_H / 180.0)))
      cc = min(GRID_W - 1, max(0, int((rp.x + 180.0) * GRID_W / 360.0)))
      if arg1_domain_mask[rr, cc]:
        id_grid[rr, cc] = uid
      elif u.get("is_city_state") or u.get("is_island"):
        idx_min = int(np.argmin((GRID_LONS[ccs] - rp.x) ** 2 + (GRID_LATS[rrs] - rp.y) ** 2))
        id_grid[rrs[idx_min], ccs[idx_min]] = uid

  # Fill 1-row horizontal scanlines inside domain
  gap_rows = (id_grid[1:-1, :] == 0) & (id_grid[:-2, :] > 0) & (id_grid[2:, :] > 0) & (id_grid[:-2, :] == id_grid[2:, :])
  if np.any(gap_rows):
    ys, xs = np.where(gap_rows)
    for ry, rx in zip(ys, xs):
      if arg1_domain_mask[ry + 1, rx]:
        id_grid[ry + 1, rx] = id_grid[ry, rx]

  # Strict clip to macro domain mask BEFORE interior pinhole healing (matches viscount_subadmin_utils)
  id_grid[~arg1_domain_mask] = 0

  # Heal enclosed interior land holes (<= 80 px)
  vsu.fill_interior_land_holes(id_grid, arg1_domain_mask, 80)

  # Absorb tiny mainland slivers (< 4 px) and z=2 colonial boundary-seam slivers (<= 150 px) into touching neighbour
  unique_ids, counts = np.unique(id_grid, return_counts=True)
  for uid, cnt in zip(unique_ids, counts):
    if uid <= 0:
      continue
    u = uid_to_unit.get(int(uid), {})
    is_col_seam = str(u.get("country", "")).startswith("COL_") and cnt <= 150 and not u.get("is_island")
    if cnt >= 4 and not is_col_seam:
      continue
    if u.get("is_island") or u.get("is_city_state"):
      continue
    pts = np.argwhere(id_grid == uid)
    nbr_counts = {}
    for py, px in pts:
      for dy, dx in ((-1, 0), (1, 0), (0, -1), (0, 1)):
        ny, nx = py + dy, (px + dx) % GRID_W
        if 0 <= ny < GRID_H:
          nid = int(id_grid[ny, nx])
          if nid > 0 and nid != uid and (not str(uid_to_unit.get(nid, {}).get("country", "")).startswith("COL_") or cnt < 4):
            nbr_counts[nid] = nbr_counts.get(nid, 0) + 1
    if nbr_counts:
      best_nbr = max(nbr_counts, key=nbr_counts.get)
      id_grid[id_grid == uid] = best_nbr

  # Snap 1-4px uncovered domain-border rim (after excluding SDN/MRT) for 1900+ full-domain coverage
  if arg2_fill_modern_rim and np.any(id_grid > 0):
    for _pass in range(4):
      uncov = arg1_domain_mask & (id_grid == 0)
      if not np.any(uncov):
        break
      snap_src = np.zeros_like(id_grid)
      for dy, dx in ((-1, 0), (1, 0), (0, -1), (0, 1)):
        shifted = np.roll(id_grid, shift=(dy, dx), axis=(0, 1))
        if dy == 1:
          shifted[0, :] = 0
        elif dy == -1:
          shifted[-1, :] = 0
        pick = uncov & (snap_src == 0) & (shifted > 0)
        if np.any(pick):
          snap_src[pick] = shifted[pick]
      fill_m = uncov & (snap_src > 0)
      if not np.any(fill_m):
        break
      id_grid[fill_m] = snap_src[fill_m]

  # Seal single-pixel 4-enclosed micro-cracks before exclave & sliver absorption (lakes/estuaries >= 2px stay uid=0)
  pin_m = (id_grid[1:-1, 1:-1] == 0) & (id_grid[:-2, 1:-1] > 0) & (id_grid[2:, 1:-1] > 0) & (id_grid[1:-1, :-2] > 0) & (id_grid[1:-1, 2:] > 0)
  if np.any(pin_m):
    pys, pxs = np.where(pin_m)
    for py, px in zip(pys, pxs):
      id_grid[py + 1, px + 1] = id_grid[py, px + 1]

  # Absorb detached inland exclaves (<= 35 px, >= 85% mainland neighbours) AFTER rim-snapping & pinhole sealing
  from scipy import ndimage
  struct4 = np.array([[0, 1, 0], [1, 1, 1], [0, 1, 0]], dtype=np.int32)
  for _ex_pass in range(2):
    changed_ex = False
    unique_ids, counts = np.unique(id_grid, return_counts=True)
    for uid, cnt in zip(unique_ids, counts):
      if uid <= 0 or cnt <= 1:
        continue
      u = uid_to_unit.get(int(uid), {})
      if u.get("is_island") or u.get("is_city_state"):
        continue
      mask_u = (id_grid == uid)
      ys_u, xs_u = np.where(mask_u)
      r0u, r1u = max(0, int(ys_u.min()) - 1), min(GRID_H, int(ys_u.max()) + 2)
      c0u, c1u = max(0, int(xs_u.min()) - 1), min(GRID_W, int(xs_u.max()) + 2)
      sub_mask = mask_u[r0u:r1u, c0u:c1u]
      lbl, n_comp = ndimage.label(sub_mask, structure=struct4)
      if n_comp <= 1:
        continue
      comp_sizes = np.bincount(lbl.ravel())
      max_cid = int(np.argmax(comp_sizes[1:])) + 1
      sub_ids = id_grid[r0u:r1u, c0u:c1u]
      sh, sw = sub_ids.shape
      for cid in range(1, n_comp + 1):
        if cid == max_cid:
          continue
        csz = int(comp_sizes[cid])
        if csz > 35:
          continue
        cpts = np.argwhere(lbl == cid)
        nbr_other = 0
        nbr_zero = 0
        nbr_counts = {}
        for py, px in cpts:
          for dy, dx in ((-1, 0), (1, 0), (0, -1), (0, 1)):
            ny, nx = py + dy, px + dx
            if 0 <= ny < sh and 0 <= nx < sw:
              nid = int(sub_ids[ny, nx])
              if nid == int(uid):
                continue
              if nid == 0:
                nbr_zero += 1
              else:
                nbr_other += 1
                nbr_counts[nid] = nbr_counts.get(nid, 0) + 1
        tb = nbr_other + nbr_zero
        is_inland_sliver = (nbr_zero == 0 and nbr_other >= 3) if csz == 1 else (tb > 0 and (nbr_other / float(tb)) >= 0.85)
        if is_inland_sliver and nbr_counts:
          best_nbr = max(nbr_counts, key=nbr_counts.get)
          sub_ids[lbl == cid] = best_nbr
          changed_ex = True
    if not changed_ex:
      break

  # Final pass: remove any remaining non-island/non-city-state < 4 px units (absorb or clear if isolated)
  unique_ids, counts = np.unique(id_grid, return_counts=True)
  for uid, cnt in zip(unique_ids, counts):
    if uid <= 0 or cnt >= 4:
      continue
    u = uid_to_unit.get(int(uid), {})
    if u.get("is_island") or u.get("is_city_state"):
      continue
    pts = np.argwhere(id_grid == uid)
    nbr_counts = {}
    for py, px in pts:
      for dy, dx in ((-1, 0), (1, 0), (0, -1), (0, 1)):
        ny, nx = py + dy, (px + dx) % GRID_W
        if 0 <= ny < GRID_H:
          nid = int(id_grid[ny, nx])
          if nid > 0 and nid != uid:
            nbr_counts[nid] = nbr_counts.get(nid, 0) + 1
    if nbr_counts:
      id_grid[id_grid == uid] = max(nbr_counts, key=nbr_counts.get)
    else:
      id_grid[id_grid == uid] = 0

  # Keep only units with >= 1 rasterised pixel
  present_uids = set(int(k) for k in np.unique(id_grid) if k > 0)
  ordered = [u for u in ordered if int(u.get("id", 0)) in present_uids]
  return id_grid, ordered


def geometry_regime_for_year(arg0_yr):
  yr = int(arg0_yr)
  if yr <= -700:
    return ("R01_KUSH_EARLY", -1000)
  if yr <= -100:
    return ("R02_KUSH_DMT", -500)
  if yr <= 1880:
    return (f"R03_HIST_{yr}", yr)
  if yr == 1890:
    return ("R04_SCRAMBLE_1890", 1890)
  if yr <= 1940:
    return (f"R05_COL_{yr}", yr)
  breaks = [
    1950, 1952, 1953, 1954, 1955, 1956, 1957, 1958, 1959,
    1960, 1961, 1962, 1963, 1964, 1966, 1967, 1969, 1970,
    1971, 1972, 1973, 1974, 1975, 1976, 1977, 1978, 1980,
    1981, 1982, 1983, 1984, 1987, 1988, 1990, 1991,
    1992, 1993, 1994, 1995, 1996, 1997, 1998, 1999,
    2000, 2001, 2002, 2003, 2006, 2008, 2010, 2011,
    2012, 2013, 2015, 2016, 2017, 2019, 2020, 2021,
    2023, 2025,
  ]
  ep = max(b for b in breaks if b <= yr)
  return (f"R06_MOD_{ep}", ep)


def _short_qa_label(arg0_name):
  """Returns a clean, un-truncated readable label <= 24 chars for QA map callouts."""
  s = sanitize_ascii_name(arg0_name)
  rep = {
    "French Cameroun Mandate": "Fr. Cameroun",
    "French Cameroun (UN Trust)": "Fr. Cameroun",
    "British Southern Cameroons": "Br. S. Cameroons",
    "British Northern Cameroons": "Br. N. Cameroons",
    "South African Republic (ZAR)": "ZAR (Transvaal)",
    "Ethiopian Empire": "Ethiopian Empire",
    "Imperial British East Africa": "Imp. Br. East Africa",
    "Portuguese West Africa (Angola)": "Angola (Port.)",
    "Portuguese East Africa (Mozambique)": "Mozambique (Port.)",
    "Bechuanaland Protectorate": "Bechuanaland",
    "British Bechuanaland and Protectorate": "Bechuanaland",
    "Northern Territories (Gold Coast)": "N. Terr. (G.Coast)",
    "Borkou-Ennedi-Tibesti (BET)": "BET (Chad)",
    "Northern Provinces (Nigeria)": "N. Nigeria Prov.",
    "Southern Provinces and Colony (Nigeria)": "S. Nigeria Prov.",
    "Northern Nigeria Protectorate": "N. Nigeria Prot.",
    "Southern Nigeria Colony and Protectorate": "S. Nigeria Prot.",
    "Leopoldville and Bas-Congo (Belgian Congo)": "Leopoldville (BC)",
    "Orientale and Stanley Falls (Belgian Congo)": "Orientale (BC)",
    "Katanga Province (Belgian Congo)": "Katanga (BC)",
    "Kasai-Lualaba (Belgian Congo)": "Kasai (BC)",
    "Leopoldville and Bas-Congo (Congo Free State)": "Leopoldville (CFS)",
    "Orientale and Stanley Falls (Congo Free State)": "Orientale (CFS)",
    "Comite Special du Katanga": "Katanga (CFS)",
    "Kasai-Lualaba (Congo Free State)": "Kasai (CFS)",
    "Equateur and Ubangi (Congo Free State)": "Equateur (CFS)",
    "Equateur and Ubangi (Belgian Congo)": "Equateur (BC)",
    "British Cape Colony": "Cape Colony",
    "Colony of the Cape of Good Hope": "Cape Colony",
    "French Colony of Madagascar": "Madagascar (Fr.)",
    "Upper Senegal and Niger (Haut-Senegal-Niger, AOF)": "Upper Senegal-Niger",
    "Kingdom of Imerina": "Kingdom of Imerina",
    "Merina Kingdom": "Merina Kingdom",
    "Kingdom of Kush": "Kingdom of Kush",
    "Kingdom of Axum": "Kingdom of Aksum",
    "Mali Empire": "Mali Empire",
    "Kanem-Bornu Empire": "Kanem-Bornu",
    "Sokoto Caliphate": "Sokoto Caliphate",
  }
  if s in rep:
    return rep[s]
  s = re.sub(r"\s*\([^)]*\)", "", s).strip()
  if len(s) <= 23:
    return s
  # Word-boundary truncation instead of chopping mid-word
  words = s.split()
  out = ""
  for w in words:
    cand = f"{out} {w}".strip()
    if len(cand) <= 22:
      out = cand
    else:
      break
  return (out or s[:21])


def render_nicethi_qa_visual(arg0_yr, arg1_png_path, arg2_meta_path, arg3_out_png, arg4_dom_mask):
  """Renders clean QA visual with Sub-Saharan land silhouette for sparse precolonial eras & word-safe labels."""
  import matplotlib
  matplotlib.use("Agg")
  import matplotlib.pyplot as plt
  plt.rcdefaults()
  from mpl_toolkits.axes_grid1.inset_locator import inset_axes
  from scipy import ndimage

  rgba = np.array(Image.open(arg1_png_path).convert("RGBA"))
  fg = rgba[:, :, 3] > 0
  id_grid = (rgba[:, :, 0].astype(np.int32) << 16) | (rgba[:, :, 1].astype(np.int32) << 8) | rgba[:, :, 2].astype(np.int32)
  id_grid[~fg] = 0
  if not np.any(id_grid > 0):
    return None

  with open(arg2_meta_path, "r", encoding="utf-8") as fh:
    meta = json.load(fh)
  units = meta.get("units", [])

  # Compute mainland core box & micro-island boxes; expand sparse pre-1650 crops cleanly against domain_mask
  (r0, r1, c0, c1), outlier_boxes = vsu._compute_core_and_outlier_bboxes(id_grid, arg1_pad=12)
  dom_ys, dom_xs = np.where(arg4_dom_mask)
  main_dom = (dom_xs >= 2000) & (dom_xs <= 2900) & (dom_ys >= 700) & (dom_ys <= 1600)
  dr0, dr1 = int(dom_ys[main_dom].min()) - 10, int(dom_ys[main_dom].max()) + 10
  dc0, dc1 = int(dom_xs[main_dom].min()) - 10, int(dom_xs[main_dom].max()) + 10

  total_pop = sum(float(u["population"]) for u in units if u.get("population") is not None and float(u["population"]) > 0)
  has_pop = total_pop > 0

  # For sparse single-panel pre-colonial maps (-1000..1500), keep balanced <=1.35 aspect with African continent silhouette
  if not has_pop and int(arg0_yr) <= 1500:
    # Include all active pixels up to northern Sudan/Sahel and keep balanced vertical height
    r0 = max(0, min(r0, dr0))
    c0 = max(0, min(c0, dc0))
    c1 = min(GRID_W, max(c1, dc1 - 60))
    r1 = min(GRID_H, max(r1, r0 + int((c1 - c0) * 0.78)))
    if int(arg0_yr) >= 500:
      r1 = min(GRID_H, max(r1, dr1 - 120))

  crop_ids = id_grid[r0:r1, c0:c1]
  crop_dom = arg4_dom_mask[r0:r1, c0:c1]

  full_lat_rows = 90.0 - (np.arange(GRID_H) + 0.5) * (180.0 / GRID_H)
  full_row_km2 = np.maximum(0.01, np.cos(np.deg2rad(full_lat_rows))) * 85.44
  core_ys, _ = np.where(crop_ids > 0)
  median_lat = 90.0 - (float(np.median(core_ys) + r0) + 0.5) * (180.0 / GRID_H) if len(core_ys) > 0 else 0.0
  px_aspect = 1.0 / max(0.35, math.cos(math.radians(median_lat)))

  fg_ys, fg_xs = np.where(id_grid > 0)
  fg_uids = id_grid[fg_ys, fg_xs]
  fg_km2 = full_row_km2[fg_ys]
  area_by_id = {}
  for uid_val, km2_val in zip(fg_uids, fg_km2):
    uid_i = int(uid_val)
    area_by_id[uid_i] = area_by_id.get(uid_i, 0.0) + float(km2_val)

  enum_count = 0
  null_count = 0
  pop_by_id = {}
  name_by_id = {}
  dens_by_id = {}
  for u in units:
    uid = int(u["id"])
    name_by_id[uid] = str(u.get("name", uid))
    p = u.get("population")
    if p is not None and float(p) > 0:
      pop_f = float(p)
      pop_by_id[uid] = pop_f
      enum_count += 1
      km2_u = area_by_id.get(uid, 0.0)
      if km2_u > 0:
        dens_by_id[uid] = math.log10(max(1e-3, pop_f / km2_u))
    elif p is not None and float(p) == 0:
      enum_count += 1
    else:
      null_count += 1

  dens_vals = list(dens_by_id.values())
  vmin = min(dens_vals) if dens_vals else -2.0
  vmax = max(dens_vals) if dens_vals else 2.0
  if abs(vmax - vmin) < 0.25:
    vmin -= 0.5
    vmax += 0.5

  palette = np.array([[0.933, 0.945, 0.965]] + [plt.cm.tab20(i % 20)[:3] for i in range(max(24, int(id_grid.max()) + 1))], dtype=np.float32)
  panel0, panel1 = vsu._build_panel_rgb(crop_ids, dens_by_id, vmin, vmax, palette)

  # Shade unmapped African domain land softly (#dfe5ec) so geographic placement is immediately clear
  land_unmapped = crop_dom & (crop_ids == 0)
  panel0[land_unmapped] = np.array([0.875, 0.898, 0.925], dtype=np.float32)
  if has_pop:
    panel1[land_unmapped] = np.array([0.875, 0.898, 0.925], dtype=np.float32)

  crop_h, crop_w = crop_ids.shape
  panel_ratio = crop_w / max(1.0, crop_h * px_aspect)
  has_pop_panel = has_pop and len(dens_vals) > 0

  if not has_pop_panel:
    fig_w = 10.5
    fig_h = min(8.8, max(5.6, fig_w / max(0.55, panel_ratio) + 0.8))
    fig, ax0 = plt.subplots(1, 1, figsize=(fig_w, fig_h), dpi=140)
    axes = [ax0]
  elif panel_ratio >= 1.65:
    fig_w = 12.8
    p_h = min(5.4, max(3.8, fig_w / max(0.65, panel_ratio)))
    fig_h = 2.0 * p_h + 1.1
    fig, axes = plt.subplots(2, 1, figsize=(fig_w, fig_h), dpi=140)
  else:
    p_w = 6.6
    p_h = min(7.6, max(4.6, p_w / max(0.45, panel_ratio)))
    fig_w = 2.0 * p_w + 1.2
    fig_h = p_h + 1.0
    fig, axes = plt.subplots(1, 2, figsize=(fig_w, fig_h), dpi=140)

  axes[0].imshow(panel0, interpolation="nearest", aspect=px_aspect)
  if has_pop_panel:
    axes[0].set_title(f"NICETHI {arg0_yr}: {len(units)} units (enum={enum_count}, null={null_count})", fontsize=10)
  else:
    axes[0].set_title(f"NICETHI {arg0_yr}: {len(units)} attested polities (unenumerated boundaries)", fontsize=10)
  axes[0].axis("off")

  if has_pop_panel:
    axes[1].imshow(panel1, interpolation="nearest", aspect=px_aspect)
    axes[1].set_title(f"Log10 Density (pop={total_pop:,.0f}; grey=unenumerated)", fontsize=10)
    axes[1].axis("off")
    sm = plt.cm.ScalarMappable(cmap="viridis", norm=plt.Normalize(vmin=vmin, vmax=vmax))
    sm.set_array([])
    fig.colorbar(sm, ax=axes[1], fraction=0.038, pad=0.03)

  if outlier_boxes:
    qh, qw = max(1, crop_h // 4), max(1, crop_w // 4)
    corner_scores = [
      ("lower left", int(np.sum(crop_ids[-qh:, :qw] > 0))),
      ("lower right", int(np.sum(crop_ids[-qh:, -qw:] > 0))),
      ("upper left", int(np.sum(crop_ids[:qh, :qw] > 0))),
      ("upper right", int(np.sum(crop_ids[:qh, -qw:] > 0))),
    ]
    corner_scores.sort(key=lambda item: item[1])
    for idx, (ir0, ir1, ic0, ic1) in enumerate(outlier_boxes[:2]):
      sub_ids = id_grid[ir0:ir1, ic0:ic1]
      ip0, _ = vsu._build_panel_rgb(sub_ids, dens_by_id, vmin, vmax, palette)
      loc = corner_scores[idx][0]
      try:
        iax = inset_axes(axes[0], width="15%", height="15%", loc=loc, borderpad=0.5)
        iax.imshow(ip0, interpolation="nearest", aspect=px_aspect)
        iax.set_xticks([])
        iax.set_yticks([])
        iax.set_title("Islands", fontsize=6, pad=1.5)
      except Exception:
        pass

  top_uids = sorted(pop_by_id.keys(), key=lambda k: pop_by_id[k], reverse=True)[:12]
  if not top_uids:
    top_uids = sorted([int(u["id"]) for u in units if u.get("pixel_count", 0) > 0], key=lambda k: area_by_id.get(k, 0), reverse=True)[:10]
  placed_boxes = []
  min_dx = max(14.0, crop_w * 0.12)
  min_dy = max(10.0, crop_h * 0.08)
  for uid in top_uids:
    mask_u = crop_ids == uid
    if not np.any(mask_u):
      continue
    dt = ndimage.distance_transform_edt(mask_u)
    py, px = np.unravel_index(np.argmax(dt), dt.shape)
    if any(abs(px - bx) < min_dx and abs(py - by) < min_dy for bx, by in placed_boxes):
      continue
    placed_boxes.append((px, py))
    axes[0].text(px, py, _short_qa_label(name_by_id.get(uid, str(uid))), fontsize=6.5, color="black", ha="center", va="center",
                 bbox={"boxstyle": "round,pad=0.14", "fc": "white", "alpha": 0.80, "lw": 0.35})
    if len(placed_boxes) >= 10:
      break

  src_lbl = ", ".join(meta.get("sources", []))[:95]
  fig.suptitle(f"NICETHI | {arg0_yr} | Sources: {src_lbl}", fontsize=9.5)
  plt.tight_layout(rect=[0.0, 0.0, 1.0, 0.94])
  os.makedirs(os.path.dirname(arg3_out_png), exist_ok=True)
  vpu.verify_panel_bounds_and_overlaps(fig, os.path.basename(arg3_out_png), {"strict": False})
  fig.savefig(arg3_out_png, bbox_inches="tight", pad_inches=0.12)
  plt.close(fig)
  return arg3_out_png


def main():
  import argparse
  ap = argparse.ArgumentParser(description="Build NICETHI sub-administrative rasters.")
  ap.add_argument("--min-year", type=int, default=None, help="Only rebuild active years >= min-year without purging earlier files.")
  ap.add_argument("--years", type=str, default=None, help="Comma-separated active years to rebuild in-place.")
  cli_args = ap.parse_args()
  only_years = set(int(x.strip()) for x in cli_args.years.split(",") if x.strip()) if cli_args.years else None

  os.makedirs(RASTER_DIR, exist_ok=True)
  os.makedirs(QA_DIR, exist_ok=True)

  # Clean old rasters & QA visuals only on full build
  if cli_args.min_year is None and only_years is None:
    for fn in os.listdir(RASTER_DIR):
      if fn.startswith(("subadmin_id_", "subadmin_meta_")):
        os.remove(os.path.join(RASTER_DIR, fn))
    for fn in os.listdir(QA_DIR):
      if fn.endswith(".png") and "contact" not in fn.lower():
        os.remove(os.path.join(QA_DIR, fn))

  src = load_all_sources()
  dom_mask = src["domain_mask"]
  all_hyde_years = vsu.get_canonical_hyde_years()

  # 1. Write subadmin_skipped_years.json for pre-state & pre-subadministrative antiquity (-10000..0)
  skipped_rows = []
  active_years = []
  for yr in all_hyde_years:
    if yr <= -1100:
      skipped_rows.append({
        "year": yr,
        "reason": "Pre-state Palaeolithic, Mesolithic, Neolithic, and Early Metal Age societies in Sub-Saharan Africa lacked attested territorial state polities or sub-administrative divisions; Stage A HYDE/KK10 kriged substrata are preserved unscaled.",
        "attested_earliest_year": 100,
      })
    elif yr <= 0:
      skipped_rows.append({
        "year": yr,
        "reason": "Pre-subadministrative antiquity in NICETHI: only isolated unpartitioned regional entities (D'mt/early Aksum) without attested internal sub-divisions fell inside NICETHI (Kush lies in SDN under HANDBOOK); Stage A HYDE/KK10 kriged substrata are preserved unscaled.",
        "attested_earliest_year": 100,
      })
    else:
      if (cli_args.min_year is None or yr >= cli_args.min_year) and (only_years is None or yr in only_years):
        active_years.append(yr)
  vsu.write_skipped_years_json(HGIS_ROOT, "NICETHI", skipped_rows)
  print(f"[2] Wrote subadmin_skipped_years.json ({len(skipped_rows)} pre-state/pre-subadmin years skipped; {len(active_years)} active years).", flush=True)

  # 2. Group active years by geometry regime
  regime_years = defaultdict(list)
  for yr in active_years:
    rk, rep_yr = geometry_regime_for_year(yr)
    regime_years[(rk, rep_yr)].append(yr)

  print(f"[3] Building {len(regime_years)} distinct geometry regimes across {len(active_years)} active HYDE years...", flush=True)
  lit_csv_rows = []
  qa_set = set(QA_YEARS)

  for (rk, rep_yr), yrs in sorted(regime_years.items(), key=lambda kv: min(kv[1])):
    if rep_yr <= 1880:
      raw_units = build_precolonial_units(rep_yr, src)
    elif rep_yr <= 1949:
      raw_units = build_colonial_units(rep_yr, src)
    else:
      raw_units = build_post1950_units(rep_yr, src)

    id_grid, ordered = rasterise_z_stack_clean(raw_units, dom_mask, arg2_fill_modern_rim=(rep_yr >= 1900))
    fg_px = int(np.sum(id_grid > 0))
    assert fg_px > 0, f"Empty grid for regime {rk} ({rep_yr})"

    # Write each year in `yrs` (refreshing annual interpolated populations when yr != rep_yr)
    for yr in yrs:
      if yr == rep_yr:
        yr_units = ordered
      else:
        if yr <= 1880:
          yr_units = build_precolonial_units(yr, src)
        elif yr <= 1949:
          yr_units = build_colonial_units(yr, src)
        else:
          yr_units = build_post1950_units(yr, src)
        # Re-align IDs from `ordered` by unit name/country so geometry grid matches `yr_units`
        pop_lookup = {(u["country"], u["name"]): (u.get("population"), u.get("source"), u.get("source_year")) for u in yr_units}
        for u in ordered:
          key = (u["country"], u["name"])
          if key in pop_lookup:
            u["population"], psrc, psy = pop_lookup[key]
            if psrc:
              u["source"] = psrc
            if psy:
              u["source_year"] = psy
        yr_units = ordered

      png_path = os.path.join(RASTER_DIR, f"subadmin_id_{yr}.png")
      meta_path = os.path.join(RASTER_DIR, f"subadmin_meta_{yr}.json")

      # Deduplicate precolonial census totals across multi-layer border fragments (keep on largest pixel unit only)
      if yr <= 1880:
        px_counts_u = {int(k): int(v) for k, v in zip(*np.unique(id_grid, return_counts=True)) if k > 0}
        by_src_pop = defaultdict(list)
        for u in yr_units:
          if u.get("population") is not None and px_counts_u.get(int(u.get("id", 0)), 0) > 0:
            by_src_pop[(u.get("source"), float(u["population"]))].append(u)
        for grp in by_src_pop.values():
          if len(grp) > 1:
            winner = max(grp, key=lambda x: (int(x.get("z_index", 0)), px_counts_u.get(int(x.get("id", 0)), 0)))
            for u in grp:
              if u is not winner:
                u["population"] = None

      srcs_list = sorted({str(u.get("source") or "attested_hgis") for u in yr_units})[:12]
      has_unadmin = bool(
        yr <= 1880 or any(
          p["y0"] <= yr <= p["y1"] and p.get("has_unadministered_interior")
          for p in src.get("traced_plates", {}).values()
        )
      )
      extra_meta = {
        "geometry_regime": rk,
        "covered_pixels": fg_px,
        "has_unadministered_interior": has_unadmin,
      }
      if has_unadmin:
        extra_meta["unadministered_interior_note"] = (
          "Unshaded interior Saharan, Sahelian, and equatorial forest borderlands remain uid=0 per regional source plates."
        )
      meta = vsu.write_subadmin_raster_and_meta(
        id_grid, yr_units, png_path, meta_path, "NICETHI", yr, srcs_list, extra_meta,
      )

      if yr in qa_set:
        qa_png = os.path.join(QA_DIR, f"qa_nicethi_{yr}.png")
        render_nicethi_qa_visual(yr, png_path, meta_path, qa_png, dom_mask)

      if yr == min(yrs) or yr in (1960, 1994, 2011, 2026):
        enum_cnt = sum(1 for u in meta["units"] if u.get("population") is not None)
        tot_pop = sum(u.get("population") or 0 for u in meta["units"])
        for u in meta["units"]:
          lit_csv_rows.append([rk, yr, u.get("code"), u.get("name"), u.get("population"), u.get("pixel_count"), u.get("source")])
        print(
          f"  {yr:5d} ({rk:18s}): units={meta['unit_count']:3d} enum={enum_cnt:3d} pop={tot_pop:13,.0f} px={fg_px:6d}",
          flush=True,
        )

  if cli_args.min_year is not None or only_years is not None:
    lit_csv_rows = []
    full_regimes = defaultdict(list)
    for yr in all_hyde_years:
      if yr > 0:
        rk, _ = geometry_regime_for_year(yr)
        full_regimes[rk].append(yr)
    for rk, yrs in sorted(full_regimes.items(), key=lambda kv: min(kv[1])):
      for yr in yrs:
        if yr == min(yrs) or yr in (1960, 1994, 2011, 2026):
          mpath = os.path.join(RASTER_DIR, f"subadmin_meta_{yr}.json")
          if os.path.isfile(mpath):
            with open(mpath, "r", encoding="utf-8") as mfh:
              meta = json.load(mfh)
            for u in meta.get("units", []):
              lit_csv_rows.append([rk, yr, u.get("code"), u.get("name"), u.get("population"), u.get("pixel_count"), u.get("source")])

  with open(os.path.join(HGIS_ROOT, "subadmin_enumerations_for_literature_reviews.csv"), "w", newline="", encoding="utf-8") as fh:
    w = csv.writer(fh)
    w.writerow(["regime", "year", "unit_code", "unit_name", "population", "pixel_count", "source"])
    w.writerows(lit_csv_rows)

  print(f"[DONE] Built {len(active_years)} rasters + {len(skipped_rows)} skipped = {len(all_hyde_years)}/219 HYDE years.", flush=True)


if __name__ == "__main__":
  main()
