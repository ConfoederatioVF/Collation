"""Builds contemporaneous, historically attested sub-administrative divisions and
census enumerations across all 219 canonical HYDE years (-10000..2026) for Project SARAY.

All outputs are written strictly under `_shared/subadmin_hgis/`:
  - `rasters/subadmin_id_<year>.png` (4320x2160 RGBA, rgb24_big_endian unit IDs)
  - `rasters/subadmin_meta_<year>.json` (schema_version = "3.0_attested_subadmin")
  - `subadmin_skipped_years.json` (justified pre-state skips -10000..-600)
  - `qa_visuals/saray_subadmin_<year>.png` (dual-panel aspect-corrected QA renders)
"""

import argparse
import json
import math
import os
import pathlib
import re
import sys

import numpy as np
from PIL import Image
from scipy import ndimage
from shapely.geometry import Point, shape
from shapely.ops import unary_union

SCRIPT_DIR = pathlib.Path(__file__).resolve().parent
SHARED_DIR = SCRIPT_DIR.parent
SARAY_DIR = SHARED_DIR.parent
SVEA_ROOT = SARAY_DIR.parent.parent.parent.parent
REGIONAL_SHARED = SARAY_DIR.parent / "_shared"

sys.path.insert(0, str(REGIONAL_SHARED))
sys.path.insert(0, str(SCRIPT_DIR))

import viscount_subadmin_utils as V
import saray_census_data as C

RASTERS_DIR = SCRIPT_DIR / "rasters"
QA_DIR = SCRIPT_DIR / "qa_visuals"
RAW_DIR = SCRIPT_DIR / "raw_sources"
OHM_GJ = SCRIPT_DIR / "ohm_cache" / "ohm_saray_polygons.geojson"
DEJURE_DIR = SHARED_DIR / "_gis_cache" / "atlas_dejure_saray"
DEFACTO_DIR = SHARED_DIR / "_gis_cache" / "atlas_defacto_saray"
POLARIS_HIST_DIR = SARAY_DIR.parent / "POLARIS" / "_shared" / "_gis_cache" / "historical_layers"
HANDBOOK_GIS_DIR = SARAY_DIR.parent / "HANDBOOK" / "_shared" / "_gis_cache"
GLOBAL_MUNI_DIR = REGIONAL_SHARED / "_gis_cache" / "global_municipal_boundaries"

RASTERS_DIR.mkdir(parents=True, exist_ok=True)
QA_DIR.mkdir(parents=True, exist_ok=True)

GRID_W = V.GRID_W
GRID_H = V.GRID_H

CITY_STATE_KEYS = {
  "kz_almaty_city", "kz_astana_city", "kz_shymkent_city",
  "uz_tashkent_city", "kg_bishkek_city", "kg_osh_city",
  "tj_dushanbe_city", "tm_ashgabat_city",
}

QA_YEARS = [
  -500, -200, 100, 500, 900, 1200, 1400, 1600, 1800, 1860,
  1890, 1900, 1910, 1920, 1930, 1940, 1950, 1959, 1963, 1970,
  1977, 1979, 1982, 1989, 1995, 2000, 2010, 2018, 2022, 2026,
]


def parse_ohm_year(arg0_val, arg1_default, is_end=False):
  """Parses OHM ISO date string (including negative BC years) into decimal year."""
  s = str(arg0_val or "").strip()
  if not s:
    return float(arg1_default)
  neg = s.startswith("-")
  s2 = s[1:] if neg else s
  parts = s2.split("-")
  try:
    yr = int(parts[0])
    v = -yr if neg else yr
    if len(parts) >= 2:
      mo = max(1, min(12, int(parts[1])))
      dy = max(1, min(31, int(parts[2]))) if len(parts) >= 3 else (28 if is_end else 1)
      return float(v) + ((mo - 1) * 30.5 + (dy - 1)) / 366.0
    return float(v) + (0.99 if is_end else 0.0)
  except Exception:
    return float(arg1_default)


def clean_name(arg0_raw):
  """Normalises historical polity/division labels to clean English-language Latin transliteration."""
  s = str(arg0_raw or "").strip()
  s = re.sub(r"\s+", " ", s)
  repl = {
    "Achaemnid Empire": "Achaemenid Empire",
    "Parthi": "Parthia",
    "Russia (Soviet Union)": "Russian Empire",
    "Almata-Ata Region": "Alma-Ata Oblast",
    "Jambulskaya Oblast": "Dzhambul Oblast",
    "Jambyl Region": "Zhambyl Region",
    "Kustanay Oblast": "Kostanay Oblast",
    "Shimkent Oblast": "Chimkent Oblast",
    "Uralsk Oblast": "Uralsk Oblast",
    "Guryev Oblast": "Guryev Oblast",
    "Qara Khitai": "Qara Khitai",
    "Kara-Khitans": "Qara Khitai",
    "Khwarezmid Dynasty": "Khwarazmian Empire",
    "Syr-Daryinskaya oblast": "Syr-Darya Oblast",
    "Ferganskaya oblast": "Fergana Oblast",
    "Samarkandskaya oblast": "Samarkand Oblast",
    "Semirechenskaya oblast": "Semirechye Oblast",
    "Zakaspyskaya oblast": "Transcaspian Oblast",
    "Akmolinskaya oblast": "Akmolinsk Oblast",
    "Semipalatinskaya oblast": "Semipalatinsk Oblast",
    "Turgayskaya oblast": "Turgay Oblast",
    "Uralskaya oblast": "Uralsk Oblast",
    "Bukhara emirate": "Emirate of Bukhara",
    "Khiva khanate": "Khanate of Khiva",
    "Biškek": "Bishkek City",
    "Osh(city)": "Osh City",
    "Aşgabat": "Ashgabat City",
    "ToshkentShahri": "Tashkent City",
    "DistrictsofRepublicanSubordin": "Districts of Republican Subordination",
    "Qaraqalpaqstan": "Karakalpakstan",
    "Gorno-Badakhshan": "Gorno-Badakhshan AO",
    "EastKazakhstan": "East Kazakhstan Region",
    "NorthKazakhstan": "North Kazakhstan Region",
    "WestKazakhstan": "West Kazakhstan Region",
    "SouthKazakhstan": "South Kazakhstan Region",
    "Samarqand'": "Samarkand Region",
    "Farg'ona": "Fergana Region",
    "Qashqadaryo": "Kashkadarya Region",
    "Surxondaryo": "Surkhandarya Region",
    "Xorazm": "Khorezm Region",
    "Buxoro": "Bukhara Region",
    "Andijon": "Andijan Region",
    "Jizzax": "Jizzakh Region",
    "Navoiy": "Navoi Region",
    "Sirdaryo": "Syrdarya Region",
    "Toshkent": "Tashkent Region",
    "Chüy": "Chuy Region",
    "Ysyk-Köl": "Issyk-Kul Region",
    "Daşoguz": "Dashoguz Region",
  }
  return V.sanitize_latin_name(repl.get(s, s))


def interp_share(arg0_anchors, arg1_year):
  """Linearly interpolates a bounded ratio/share between anchor years, clamping outside endpoints."""
  pts = sorted((int(k), float(v)) for k, v in arg0_anchors.items())
  if arg1_year <= pts[0][0]:
    return pts[0][1]
  if arg1_year >= pts[-1][0]:
    return pts[-1][1]
  for i in range(len(pts) - 1):
    y0, v0 = pts[i]
    y1, v1 = pts[i + 1]
    if y0 <= arg1_year <= y1:
      t = (arg1_year - y0) / float(y1 - y0)
      return v0 + t * (v1 - v0)
  return pts[-1][1]


class SarayGeoPool:
  """Loads and indexes all contemporaneous HGIS polygons and primary enumerations for SARAY."""

  def __init__(self):
    self.saray_mask = V.load_project_macro_domain_mask(str(SVEA_ROOT), "SARAY")
    assert self.saray_mask is not None and int(self.saray_mask.sum()) > 60000, f"Invalid saray_mask for SVEA_ROOT={SVEA_ROOT}"
    self.enums = json.loads((SCRIPT_DIR / "enumerations" / "saray_enumerations.json").read_text(encoding="utf-8"))
    self.enums = {k: {int(y): v for y, v in ym.items()} for k, ym in self.enums.items()}

    self.ohm_feats = json.loads(OHM_GJ.read_text(encoding="utf-8")).get("features", [])
    self.ohm_by_id = {}
    for f in self.ohm_feats:
      oid = int(f["properties"]["ohm_id"])
      g = V.repair_polygon_geometry(shape(f["geometry"]))
      if g is not None:
        self.ohm_by_id[oid] = (f["properties"], g)

    # Modern GADM 4.1 ADM1/ADM2 + geoBoundaries ADM2 (pure WGS84)
    self.gadm1 = {}
    for iso in ("KAZ", "UZB", "TKM", "KGZ", "TJK"):
      gj = json.loads((RAW_DIR / f"gadm41_{iso}_1.json").read_text(encoding="utf-8"))
      self.gadm1[iso] = {}
      for f in gj["features"]:
        nm = f["properties"]["NAME_1"]
        g = V.repair_polygon_geometry(shape(f["geometry"]))
        if g is not None:
          self.gadm1[iso][nm] = g

    gj_kaz2 = json.loads((RAW_DIR / "gadm41_KAZ_2.json").read_text(encoding="utf-8"))
    self.kaz2 = []
    for f in gj_kaz2["features"]:
      g = V.repair_polygon_geometry(shape(f["geometry"]))
      if g is not None:
        self.kaz2.append((f["properties"]["NAME_1"], f["properties"]["NAME_2"], g))

    gj_tjk2 = json.loads((RAW_DIR / "gb_TJK_ADM2.geojson").read_text(encoding="utf-8"))
    self.tjk2 = {
      f["properties"]["shapeName"]: V.repair_polygon_geometry(shape(f["geometry"]))
      for f in gj_tjk2["features"]
      if f["properties"].get("shapeName")
    }

    gj_uzb2 = json.loads((GLOBAL_MUNI_DIR / "gb_UZB_ADM2.geojson").read_text(encoding="utf-8"))
    self.uzb2 = {
      f["properties"]["shapeName"]: V.repair_polygon_geometry(shape(f["geometry"]))
      for f in gj_uzb2["features"]
      if f["properties"].get("shapeName")
    }

    gj_tkm2 = json.loads((RAW_DIR / "gb_TKM_ADM2.geojson").read_text(encoding="utf-8"))
    self.tkm2 = []
    for f in gj_tkm2["features"]:
      g = V.repair_polygon_geometry(shape(f["geometry"]))
      if g is not None:
        self.tkm2.append((f["properties"].get("shapeName") or "", g))

    # 1897 Russian Imperial boundaries
    gj97 = json.loads((POLARIS_HIST_DIR / "empire_boundaries_1897_census.geojson").read_text(encoding="utf-8"))
    self.imp1897 = {}
    for f in gj97["features"]:
      nm = f["properties"].get("NAMEENG", "")
      g = V.repair_polygon_geometry(shape(f["geometry"]))
      if g is not None:
        self.imp1897[nm] = (f["properties"], g)

    # Academic ancient & mediaeval layers from HANDBOOK cache
    self.kiepert_ach = self._load_hb("scraped_hgis/worker_1_ancient/tufts_kiepert_achaemenid_persian_satrapies_mena.geojson")
    self.awmc_alex = self._load_hb("historical_epochs/awmc_alexanders_empire.geojson")
    self.samanid = self._load_hb("scraped_hgis/worker_3_islamic_mediaeval/worldmap_samanid_dynasty.geojson")
    self.chagatai = self._load_hb("scraped_hgis/worker_3_islamic_mediaeval/worldmap_mongol_chagatai.geojson")
    self.golden_horde = self._load_hb("scraped_hgis/worker_3_islamic_mediaeval/worldmap_mongol_golden_horde.geojson")
    self.darmc_isl = self._load_hb("scraped_hgis/worker_3_islamic_mediaeval/darmc_islamic_632_750.geojson")

    # Precompute reusable reconstructed historical geometries (cached once!)
    self.hist_geoms = self._build_reconstructed_geometries()

  def _load_hb(self, rel):
    p = HANDBOOK_GIS_DIR / rel
    if not p.exists():
      return []
    return json.loads(p.read_text(encoding="utf-8")).get("features", [])

  def _u(self, geoms):
    valid = [V.repair_polygon_geometry(g) for g in geoms if g is not None]
    valid = [g for g in valid if g is not None and not g.is_empty]
    if not valid:
      return None
    return V.repair_polygon_geometry(unary_union(valid).buffer(0))

  def _ohm(self, oid):
    return self.ohm_by_id[oid][1] if oid in self.ohm_by_id else None

  def _kaz2_select(self, pred):
    return self._u([g for n1, n2, g in self.kaz2 if pred(n1, n2)])

  def _build_reconstructed_geometries(self):
    """Prebuilds exact historical oblast/okrug unions from ADM2/OHM/1897 anchor pools."""
    h = {}
    k1 = self.gadm1["KAZ"]
    u1 = self.gadm1["UZB"]
    g1 = self.gadm1["KGZ"]
    t1 = self.gadm1["TJK"]
    m1 = self.gadm1["TKM"]

    # Kazakhstan pre-2018 & post-2022 splits
    h["kz_almaty_city"] = self._ohm(2959793) or self._kaz2_select(lambda a, b: "Almaty(Alma-Ata)" in b)
    h["kz_astana_city"] = self._ohm(2959796)
    h["kz_shymkent_city"] = self._ohm(2959792) or self._kaz2_select(lambda a, b: b == "Shymkent")
    h["kz_turkistan_post2018"] = self._ohm(2960298) or self._u([k1["SouthKazakhstan"].difference(h["kz_shymkent_city"])])
    h["kz_south_pre2018"] = self._ohm(2960294) or k1["SouthKazakhstan"]

    h["kz_abai"] = self._ohm(2959802)
    h["kz_east_post2022"] = self._ohm(2959810)
    h["kz_east_1997_2022"] = self._ohm(2959808) or k1["EastKazakhstan"]
    h["kz_semipalatinsk"] = self._ohm(2959809) or h["kz_abai"]
    h["kz_east_pre1997"] = self._ohm(2959801) or h["kz_east_post2022"]

    h["kz_jetisu"] = self._ohm(2959803)
    h["kz_almaty_post2022"] = self._ohm(2960188)
    h["kz_almaty_1997_2022"] = self._ohm(2959854) or self._u([k1["Almaty"].difference(h["kz_almaty_city"])])
    h["kz_taldykorgan"] = h["kz_jetisu"]
    h["kz_almaty_pre1997"] = self._u([h["kz_almaty_1997_2022"].difference(h["kz_taldykorgan"])])

    h["kz_ulytau"] = self._ohm(2959794)
    h["kz_karaganda_post2022"] = self._ohm(2960310)
    h["kz_karaganda_1997_2022"] = self._ohm(2960311) or k1["Qaraghandy"]
    # Zhezkazgan (1973-1997) = Ulytau + Aktogayskiy + Shetskiy
    h["kz_zhezkazgan"] = self._u([
      h["kz_ulytau"],
      self._kaz2_select(lambda a, b: a == "Qaraghandy" and b in ("Aktogayskiy", "Shetskiy")),
    ])
    h["kz_karaganda_pre1997"] = self._u([h["kz_karaganda_1997_2022"].difference(h["kz_zhezkazgan"])])

    # Turgay (1970-1988, 1990-1997)
    h["kz_turgay"] = self._kaz2_select(
      lambda a, b: (a == "Qostanay" and b in ("Amangel`dinskiy", "Arkalyk", "Dzhangil`dinskiy"))
      or (a == "Aqmola" and b in ("Esil`skiy", "Zhaksynskiy", "Zharkainskiy"))
    )
    h["kz_kostanay_post1997"] = k1["Qostanay"]
    h["kz_kostanay_pre1997"] = self._u([k1["Qostanay"].difference(h["kz_turgay"])])

    # Kokshetau (1944-1997)
    h["kz_kokshetau"] = self._kaz2_select(
      lambda a, b: (a == "NorthKazakhstan" and b in ("Ayyrtauskiy", "Akzharskiy", "Ualikhanovskiy", "Taiynshinskiy", "Tselinniy"))
      or (a == "Aqmola" and b in ("Enbekshil`derskiy", "Sandyktauskiy", "Shuchinskiy", "Zerendinskiy"))
    )
    h["kz_akmola_post1997"] = self._u([k1["Aqmola"].difference(h["kz_astana_city"])])
    h["kz_akmola_pre1997"] = self._u([h["kz_akmola_post1997"].difference(h["kz_kokshetau"]).difference(h["kz_turgay"])])
    h["kz_north_post1997"] = k1["NorthKazakhstan"]
    h["kz_north_pre1997"] = self._u([k1["NorthKazakhstan"].difference(h["kz_kokshetau"])])

    h["kz_guryev_unified"] = self._u([k1["Atyrau"], k1["Mangghystau"]])

    # 1926 Kazakh ASSR guberniyas (border_pool_reconstructed from KAZ_2 & 1897)
    h["1926_kz_akmolinsk"] = self._u([k1["NorthKazakhstan"], k1["Aqmola"], k1["Qaraghandy"], h["kz_astana_city"]])
    h["1926_kz_semipalatinsk"] = self._u([k1["EastKazakhstan"], k1["Pavlodar"]])
    h["1926_kz_kustanay"] = k1["Qostanay"]
    h["1926_kz_aktyubinsk"] = self._u([k1["Aqtöbe"], self._kaz2_select(lambda a, b: a == "Qyzylorda" and b == "Aral`skiy")])
    h["1926_kz_uralsk"] = self._u([k1["WestKazakhstan"], k1["Atyrau"]])
    h["1926_kz_adayev"] = k1["Mangghystau"]
    h["1926_kz_dzhetysu"] = self._u([k1["Almaty"], h["kz_almaty_city"], k1["Zhambyl"]])
    h["1926_kz_syr_darya"] = self._u([
      k1["SouthKazakhstan"],
      self._kaz2_select(lambda a, b: a == "Qyzylorda" and b != "Aral`skiy"),
    ])
    h["1926_karakalpak_ao"] = self._ohm(2851587) or u1["Qaraqalpaqstan"]

    # Tajikistan historical oblasts (Kulyab, Kurgan-Tyube, Garm, Stalinabad)
    kulyab_nms = {
      "Kulob District", "Muminobod District", "Temurmalik District", "Hamadoni District",
      "Shuro-obod District", "Vose' District", "Khovaling District", "Baljuvon District",
      "Danghara District", "Farkhor District",
    }
    garm_nms = {"Rasht District", "Jirgatol District", "Tojikobod District", "Nurobod District", "Tavildara District"}
    h["tj_kulyab"] = self._u([self.tjk2[k] for k in kulyab_nms if k in self.tjk2])
    h["tj_kurgan_tyube"] = self._u([t1["Khatlon"].difference(h["tj_kulyab"])])
    h["tj_garm"] = self._u([self.tjk2[k] for k in garm_nms if k in self.tjk2])
    h["tj_rrp_only"] = t1["DistrictsofRepublicanSubordin"]
    h["tj_stalinabad_1939"] = self._u([
      h["tj_rrp_only"].difference(h["tj_garm"]),
      h["tj_kurgan_tyube"],
    ])
    h["tj_rrp_1959_1970"] = self._u([h["tj_rrp_only"], t1["Khatlon"]])

    # Uzbekistan historical merges (Bukhara+Navoi, Syrdarya+Jizzakh, 1939 Tashkent/Fergana/Samarkand/Bukhara, 1926 okrugs)
    h["uz_bukhara_soviet"] = self._u([u1["Buxoro"], u1["Navoiy"]])
    h["uz_syrdarya_soviet"] = self._u([u1["Sirdaryo"], u1["Jizzax"]])
    h["uz_fergana_1939"] = self._u([u1["Farg'ona"], u1["Andijon"], u1["Namangan"]])
    h["uz_bukhara_1939"] = self._u([u1["Buxoro"], u1["Navoiy"], u1["Qashqadaryo"], u1["Surxondaryo"]])
    h["uz_tashkent_1939"] = self._u([u1["Toshkent"], u1["Sirdaryo"]])
    h["uz_samarkand_1939"] = self._u([u1["Samarqand'"], u1["Jizzax"]])
    h["uz_andijan_namangan_1960"] = self._u([u1["Andijon"], u1["Namangan"]])
    h["uz_surkhandarya_kashka_1960"] = self._u([u1["Surxondaryo"], u1["Qashqadaryo"]])

    # 1926 Uzbek okrugs
    h["1926_uz_kenimekh"] = self.uzb2.get("Kanimekh")
    zer_nms = {"Navoi city", "Karmana", "Navbakhor", "Khatirchi", "Kiziltepa", "Nurata", "Tamdi", "Uchkuduk", "Zarafshan city"}
    h["1926_uz_zeravshan"] = self._u([self.uzb2[k] for k in zer_nms if k in self.uzb2])
    h["1926_uz_bukhara"] = u1["Buxoro"]

    # Kyrgyzstan historical merges
    h["kg_osh_soviet"] = self._u([g1["Osh"], g1["Osh(city)"], g1["Jalal-Abad"], g1["Batken"]])
    h["kg_osh_batken"] = self._u([g1["Osh"], g1["Batken"]])
    h["kg_issyk_naryn_1959"] = self._u([g1["Ysyk-Köl"], g1["Naryn"]])
    h["kg_chuy_talas_1959"] = self._u([g1["Chüy"], g1["Talas"]])

    # Turkmenistan 1926 okrugs (from TKM ADM1 + TKM2 Lebap split for Kerki vs Chardzhou)
    kerki_pts = self._u([g for nm, g in self.tkm2 if m1["Lebap"].contains(g.representative_point()) and g.representative_point().y < 38.6])
    h["1926_tm_kerki"] = kerki_pts or self._u([m1["Lebap"]])
    h["1926_tm_chardzhou"] = self._u([m1["Lebap"].difference(h["1926_tm_kerki"])]) if kerki_pts else None
    h["1926_tm_poltoratsk"] = self._u([m1["Ahal"], m1["Aşgabat"], m1["Balkan"]])
    h["1926_tm_merv"] = m1["Mary"]
    h["1926_tm_tashauz"] = m1["Daşoguz"]

    # 1920 Kirghiz ASSR guberniyas inside SARAY
    h["1920_bukey"] = self._u([self.imp1897["Astrakhanskaya guberniya"][1]])
    h["1920_uralsk"] = self._u([self.imp1897["Uralskaya oblast"][1]])
    h["1920_turgay"] = self._ohm(2898167) or self._u([self.imp1897["Turgayskaya oblast"][1]])
    h["1920_akmolinsk"] = self._u([self.imp1897["Akmolinskaya oblast"][1]])
    h["1920_semipalatinsk"] = self._u([self.imp1897["Semipalatinskaya oblast"][1]])
    return h

  def pop(self, key, year, fallback_key=None):
    """Returns exact anchor or log-linearly interpolated population for `key` at `year`."""
    d = self.enums.get(key)
    if d:
      v = C.log_interp(d, year)
      if v is not None:
        return v
    if fallback_key and fallback_key in self.enums:
      return C.log_interp(self.enums[fallback_key], year)
    return None

  def _load_dejure(self, yr):
    # Snap centennial/decennial to nearest dejure snapshot if exact year absent
    p = DEJURE_DIR / f"dejure_{yr}.geojson"
    if not p.exists():
      avail = sorted(int(f.stem.split("_")[1]) for f in DEJURE_DIR.glob("dejure_*.geojson"))
      best = min(avail, key=lambda y: abs(y - yr))
      p = DEJURE_DIR / f"dejure_{best}.geojson"
    return json.loads(p.read_text(encoding="utf-8")).get("features", [])

  def _load_defacto(self, yr):
    p = DEFACTO_DIR / f"defacto_{yr}.geojson"
    if not p.exists():
      avail = sorted(int(f.stem.split("_")[1]) for f in DEFACTO_DIR.glob("defacto_*.geojson"))
      best = min(avail, key=lambda y: abs(y - yr))
      p = DEFACTO_DIR / f"defacto_{best}.geojson"
    return json.loads(p.read_text(encoding="utf-8")).get("features", [])

  def build_units_for_year(self, yr):
    """Returns `(units_list, sources_list, full_domain_cover)` for HYDE year `yr`."""
    units = []
    sources = []

    # =========================================================================
    # ERA A: -500..600 AD (Achaemenid, Seleucid, Greco-Bactrian, Parthian, Kangju, Kushan, Sasanian, Hephthalite, Turkic)
    # =========================================================================
    if -500 <= yr <= 600:
      # z = 1 lowest fallback: atlas_defacto
      for f in self._load_defacto(yr):
        nm = clean_name(f["properties"].get("name"))
        g = V.repair_polygon_geometry(shape(f["geometry"]))
        if g is not None:
          units.append({
            "code": f"df_{yr}_{len(units)+1}",
            "name": nm,
            "population": None,
            "source": "atlas_defacto_fallback",
            "source_year": yr,
            "border_source": "atlas_defacto",
            "geometry": g,
            "z": 1,
          })
      # z = 2: coastal-complete atlas_dejure
      for f in self._load_dejure(yr):
        nm = clean_name(f["properties"].get("name"))
        g = V.repair_polygon_geometry(shape(f["geometry"]))
        if g is not None:
          units.append({
            "code": f"dj_{yr}_{len(units)+1}",
            "name": nm,
            "population": None,
            "source": "atlas_dejure_coastal_complete",
            "source_year": yr,
            "border_source": "primary_hgis",
            "geometry": g,
            "z": 2,
          })
      # z = 3: OHM & period academic HGIS (Kiepert <= 650 AD, AWMC Alexander, OHM Parthian)
      for props, g in self.ohm_by_id.values():
        if str(props.get("admin_level")) == "2":
          sy = parse_ohm_year(props.get("start_date"), -9999)
          ey = parse_ohm_year(props.get("end_date"), 9999, is_end=True)
          if sy <= yr <= ey:
            units.append({
              "code": f"ohmid_{props['ohm_id']}",
              "name": clean_name(props.get("name_en") or props.get("name")),
              "population": None,
              "source": "OpenHistoricalMap",
              "source_year": yr,
              "border_source": "primary_hgis",
              "geometry": g,
              "z": 3,
            })
      if -500 <= yr <= -400:
        kp_sog = None
        for f in self.kiepert_ach:
          props = f.get("properties") or {}
          if props.get("OBJECTID") == 38 or not props.get("Name"):
            kp_sog = V.repair_polygon_geometry(shape(f["geometry"]))
        for f in self.kiepert_ach:
          props = f.get("properties") or {}
          raw_nm = props.get("Name")
          nm = "Sogdiana / Bactria" if (props.get("OBJECTID") == 38 or not raw_nm) else clean_name(raw_nm)
          g = V.repair_polygon_geometry(shape(f["geometry"]))
          if g is not None and props.get("OBJECTID") == 36 and kp_sog is not None:
            g = V.repair_polygon_geometry(g.difference(kp_sog))
          if g is not None:
            units.append({
              "code": f"kp_ach_{len(units)+1}",
              "name": nm,
              "population": None,
              "source": "Tufts_Kiepert_Achaemenid_Satrapies",
              "source_year": yr,
              "border_source": "primary_hgis",
              "geometry": g,
              "z": 4 if nm == "Sogdiana / Bactria" else 3,
            })
        sources = ["Tufts Kiepert Achaemenid Satrapies", "atlas_dejure.naissance", "atlas_defacto.naissance"]
      elif yr == -300:
        for f in self.awmc_alex:
          g = V.repair_polygon_geometry(shape(f["geometry"]))
          if g is not None:
            units.append({
              "code": f"awmc_{len(units)+1}",
              "name": "Hellenistic Successor Domains",
              "population": None,
              "source": "AWMC_Alexanders_Empire",
              "source_year": yr,
              "border_source": "primary_hgis",
              "geometry": g,
              "z": 3,
            })
        sources = ["AWMC Hellenistic Empire", "atlas_dejure.naissance", "atlas_defacto.naissance"]
      else:
        sources = ["OpenHistoricalMap", "atlas_dejure.naissance", "atlas_defacto.naissance"]
      units.sort(key=lambda u: u["z"])
      return units, sources, False

    # =========================================================================
    # ERA B: 700..1850 AD (Islamic Caliphate, Samanid, Karakhanid, Khwarazm, Mongol, Timurid, Uzbek Khanates, Kazakh Khanate)
    # =========================================================================
    if 700 <= yr <= 1850:
      for f in self._load_defacto(yr):
        nm = clean_name(f["properties"].get("name"))
        g = V.repair_polygon_geometry(shape(f["geometry"]))
        if g is not None:
          units.append({
            "code": f"df_{yr}_{len(units)+1}",
            "name": nm,
            "population": None,
            "source": "atlas_defacto_fallback",
            "source_year": yr,
            "border_source": "atlas_defacto",
            "geometry": g,
            "z": 1,
          })
      for f in self._load_dejure(yr):
        nm = clean_name(f["properties"].get("name"))
        g = V.repair_polygon_geometry(shape(f["geometry"]))
        if g is not None:
          units.append({
            "code": f"dj_{yr}_{len(units)+1}",
            "name": nm,
            "population": None,
            "source": "atlas_dejure_coastal_complete",
            "source_year": yr,
            "border_source": "primary_hgis",
            "geometry": g,
            "z": 2,
          })
      if yr == 700:
        for f in self.darmc_isl:
          g = V.repair_polygon_geometry(shape(f["geometry"]))
          if g is not None:
            units.append({
              "code": f"darmc_{len(units)+1}",
              "name": clean_name((f.get("properties") or {}).get("Conquered") or "Umayyad Caliphate"),
              "population": None,
              "source": "Harvard_DARMC_Islamic_632_750",
              "source_year": yr,
              "border_source": "primary_hgis",
              "geometry": g,
              "z": 3,
            })
      if yr == 900:
        for f in self.samanid:
          g = V.repair_polygon_geometry(shape(f["geometry"]))
          if g is not None:
            units.append({
              "code": "wm_samanid",
              "name": "Samanid Empire",
              "population": None,
              "source": "Harvard_WorldMap_Samanid",
              "source_year": yr,
              "border_source": "primary_hgis",
              "geometry": g,
              "z": 3,
            })
      if yr == 1300:
        for f, nm in [(self.chagatai, "Chagatai Khanate"), (self.golden_horde, "Golden Horde")]:
          for ft in f:
            g = V.repair_polygon_geometry(shape(ft["geometry"]))
            if g is not None:
              units.append({
                "code": f"wm_{nm.lower().replace(' ', '_')}",
                "name": nm,
                "population": None,
                "source": "Harvard_WorldMap_Mongol",
                "source_year": yr,
                "border_source": "primary_hgis",
                "geometry": g,
                "z": 3,
              })
      for props, g in self.ohm_by_id.values():
        if str(props.get("admin_level")) in ("2", "3", "4"):
          sy = parse_ohm_year(props.get("start_date"), -9999)
          ey = parse_ohm_year(props.get("end_date"), 9999, is_end=True)
          if sy <= yr <= ey:
            nm = clean_name(props.get("name_en") or props.get("name"))
            units.append({
              "code": f"ohmid_{props['ohm_id']}",
              "name": nm,
              "population": None,
              "source": "OpenHistoricalMap",
              "source_year": yr,
              "border_source": "primary_hgis",
              "geometry": g,
              "z": 4 if str(props.get("admin_level")) in ("3", "4") else 3,
            })
      sources = ["OpenHistoricalMap", "Harvard WorldMap / DARMC", "atlas_dejure.naissance", "atlas_defacto.naissance"]
      units.sort(key=lambda u: u["z"])
      return units, sources, False

    # =========================================================================
    # ERA C: 1860..1910 (Russian Conquest -> Imperial Turkestan & Steppe Oblasts)
    # =========================================================================
    if yr in (1860, 1870, 1880):
      for f in self._load_dejure(yr):
        g = V.repair_polygon_geometry(shape(f["geometry"]))
        if g is not None:
          units.append({
            "code": f"dj_{yr}_{len(units)+1}",
            "name": clean_name(f["properties"].get("name")),
            "population": None,
            "source": "atlas_dejure_coastal_complete",
            "source_year": yr,
            "border_source": "primary_hgis",
            "geometry": g,
            "z": 1,
          })
      for props, g in self.ohm_by_id.values():
        sy = parse_ohm_year(props.get("start_date"), -9999)
        ey = parse_ohm_year(props.get("end_date"), 9999, is_end=True)
        if sy <= yr <= ey:
          nm = clean_name(props.get("name_en") or props.get("name"))
          if "Russian Empire" in nm and yr >= 1870:
            continue
          units.append({
            "code": f"ohmid_{props['ohm_id']}",
            "name": nm,
            "population": None,
            "source": "OpenHistoricalMap",
            "source_year": yr,
            "border_source": "primary_hgis",
            "geometry": g,
            "z": 3 if str(props.get("admin_level")) in ("3", "4") else 2,
          })
      if yr >= 1870:
        for imp_nm, disp_nm in [
          ("Akmolinskaya oblast", "Akmolinsk Oblast"),
          ("Semipalatinskaya oblast", "Semipalatinsk Oblast"),
          ("Uralskaya oblast", "Uralsk Oblast"),
          ("Semirechenskaya oblast", "Semirechye Oblast"),
        ]:
          if imp_nm in self.imp1897:
            units.append({
              "code": f"bp_{imp_nm[:8].lower()}",
              "name": disp_nm,
              "population": None,
              "source": "Harvard_Imperiia_Steppe_1868_Reconstructed",
              "source_year": yr,
              "border_source": "border_pool_reconstructed",
              "geometry": self.imp1897[imp_nm][1],
              "z": 3,
            })
        if yr == 1880 and "Samarkandskaya oblast" in self.imp1897:
          units.append({
            "code": "bp_zeravshan_1880",
            "name": "Zeravshan Okrug",
            "population": None,
            "source": "Harvard_Imperiia_Turkestan_Reconstructed",
            "source_year": yr,
            "border_source": "border_pool_reconstructed",
            "geometry": self.imp1897["Samarkandskaya oblast"][1],
            "z": 4,
          })
      units.sort(key=lambda u: u["z"])
      return units, ["OpenHistoricalMap", "Harvard Imperiia / Border Pool", "atlas_dejure.naissance"], (yr >= 1870)

    if yr in (1890, 1900, 1910):
      # Full 1897 Russian Imperial Census boundaries (clipped strictly to SARAY mask!)
      # Cross-border Russian guberniyas (Samara, Orenburg, Tomsk, Tobolsk) keep `population: null`
      # because POLARIS owns those full guberniyas; Bukey Horde (Astrakhan inside SARAY) has exact 1897 count!
      spec_1897 = [
        ("Syr-Daryinskaya oblast", "Syr-Darya Oblast", "imp_syr_darya", 1.0),
        ("Samarkandskaya oblast", "Samarkand Oblast", "imp_samarkand", 1.0),
        ("Ferganskaya oblast", "Fergana Oblast", "imp_fergana", 0.978),
        ("Semirechenskaya oblast", "Semirechye Oblast", "imp_semirechye", 0.966),
        ("Zakaspyskaya oblast", "Transcaspian Oblast", "imp_transcaspia", 0.967),
        ("Akmolinskaya oblast", "Akmolinsk Oblast", "imp_akmolinsk", 0.909),
        ("Semipalatinskaya oblast", "Semipalatinsk Oblast", "imp_semipalatinsk", 0.968),
        ("Turgayskaya oblast", "Turgay Oblast", "imp_turgay", 0.926),
        ("Uralskaya oblast", "Uralsk Oblast", "imp_uralsk", 0.947),
        ("Astrakhanskaya guberniya", "Bukey (Inner Kirghiz) Horde", "imp_bukey_horde", 1.0),
        ("Bukhara emirate", "Emirate of Bukhara", None, 1.0),
        ("Khiva khanate", "Khanate of Khiva", None, 1.0),
        ("Samarskaya guberniya", "Samara Steppe Fringe", None, 1.0),
        ("Orenburgskaya guberniya", "Orenburg Steppe Fringe", None, 1.0),
        ("Tomskaya guberniya", "Tomsk Steppe Fringe", None, 1.0),
      ]
      for raw_nm, disp_nm, ekey, saray_frac in spec_1897:
        if raw_nm not in self.imp1897:
          continue
        pop_val = None
        if ekey is not None:
          base = self.pop(ekey, yr)
          if base is not None:
            pop_val = int(round(base * saray_frac))
        units.append({
          "code": f"imp97_{raw_nm.split()[0].lower()}",
          "name": disp_nm,
          "population": pop_val,
          "source": "1897_Russian_Imperial_Census_and_1913_Yearbook",
          "source_year": 1897 if yr <= 1900 else 1913,
          "border_source": "primary_hgis",
          "geometry": self.imp1897[raw_nm][1],
          "z": 1,
        })
      if yr == 1890:
        g_pamir = self.gadm1["TJK"].get("Gorno-Badakhshan")
        if g_pamir is not None:
          for f in self._load_defacto(1890):
            rnm = str((f.get("properties") or {}).get("name") or "")
            if any(k in rnm for k in ("Afghanistan", "Qing", "British India")):
              gp = V.repair_polygon_geometry(shape(f["geometry"]).intersection(g_pamir))
              if gp is not None and not gp.is_empty and gp.area >= 0.02:
                dnm = (
                  "Afghan Pamirs (Shughnan / Wakhan)" if "Afghanistan" in rnm
                  else ("Qing Eastern Pamirs" if "Qing" in rnm else "Pamir Neutral / Contested Zone")
                )
                units.append({
                  "code": f"pamir90_{len(units)+1}",
                  "name": dnm,
                  "population": None,
                  "source": "atlas_defacto_1890_pre_pamir_commission",
                  "source_year": 1890,
                  "border_source": "atlas_defacto",
                  "geometry": gp,
                  "z": 3,
                })
      units.sort(key=lambda u: u["z"])
      return units, ["Harvard Imperiia 1897 Census Boundaries", "1897 First All-Russian Empire Census", "1913 Russian Empire Statistical Yearbook"], True

    # =========================================================================
    # ERA D: 1920, 1930, 1940 (Civil War -> National Delimitation -> 1939 USSR Census)
    # =========================================================================
    if yr == 1920:
      # Kirghiz ASSR (1920 RSFSR Census guberniyas) + Turkestan ASSR (1920 Census) + Khorezm PSR + Bukharan PSR
      spec_1920 = [
        ("1920_bukey", "Bukey Guberniya", self.hist_geoms["1920_bukey"], self.pop("1920_bukey", 1920), "primary_hgis"),
        ("1920_uralsk", "Uralsk Guberniya", self.hist_geoms["1920_uralsk"], None, "border_pool_reconstructed"),
        ("1920_turgay", "Turgay Guberniya", self.hist_geoms["1920_turgay"], self.pop("1920_turgay", 1920), "primary_hgis"),
        ("1920_akmolinsk", "Akmolinsk Guberniya (Kazakh Uezds)", self.hist_geoms["1920_akmolinsk"], self.pop("1920_akmolinsk_4uezds", 1920), "border_pool_reconstructed"),
        ("1920_semipalatinsk", "Semipalatinsk Guberniya", self.hist_geoms["1920_semipalatinsk"], self.pop("1920_semipalatinsk", 1920), "border_pool_reconstructed"),
        ("1920_turkestan", "Turkestan ASSR", self._ohm(2851588), self.pop("1920_turkestan_assr", 1920), "primary_hgis"),
        ("1920_khorezm", "Khorezm People's Soviet Republic", self._ohm(2851346), None, "primary_hgis"),
        ("1920_bukhara", "Bukharan People's Soviet Republic", self._ohm(2851359), None, "primary_hgis"),
      ]
      for code, nm, g, pv, bs in spec_1920:
        if g is not None:
          units.append({
            "code": code,
            "name": nm,
            "population": pv,
            "source": "OpenHistoricalMap_and_1920_RSFSR_Turkestan_Censuses",
            "source_year": 1920,
            "border_source": bs,
            "geometry": g,
          })
      return units, ["OpenHistoricalMap (1920)", "1920 RSFSR Census (Kirghiz ASSR)", "1920 Turkestan ASSR Census"], True

    if yr == 1930:
      # Post-1924/1929 National-Territorial Delimitation (1926 Soviet Census okrugs & guberniyas)
      k1, u1, g1, t1, m1 = self.gadm1["KAZ"], self.gadm1["UZB"], self.gadm1["KGZ"], self.gadm1["TJK"], self.gadm1["TKM"]
      spec_1930 = [
        # Kazakh ASSR (9 guberniyas/okrugs + Kara-Kalpak AO)
        ("26_kz_akm", "Akmolinsk Guberniya", self.hist_geoms["1926_kz_akmolinsk"], self.pop("1926_kz_akmolinsk", 1926), "border_pool_reconstructed"),
        ("26_kz_sem", "Semipalatinsk Guberniya", self.hist_geoms["1926_kz_semipalatinsk"], self.pop("1926_kz_semipalatinsk", 1926), "border_pool_reconstructed"),
        ("26_kz_kus", "Kustanay Okrug", self.hist_geoms["1926_kz_kustanay"], self.pop("1926_kz_kustanay", 1926), "border_pool_reconstructed"),
        ("26_kz_akt", "Aktyubinsk Guberniya", self.hist_geoms["1926_kz_aktyubinsk"], self.pop("1926_kz_aktyubinsk", 1926), "border_pool_reconstructed"),
        ("26_kz_ura", "Uralsk Guberniya", self.hist_geoms["1926_kz_uralsk"], self.pop("1926_kz_uralsk", 1926), "border_pool_reconstructed"),
        ("26_kz_ada", "Adayev Uyezd", self.hist_geoms["1926_kz_adayev"], self.pop("1926_kz_adayev", 1926), "border_pool_reconstructed"),
        ("26_kz_dze", "Dzhetysu Guberniya", self.hist_geoms["1926_kz_dzhetysu"], self.pop("1926_kz_dzhetysu", 1926), "border_pool_reconstructed"),
        ("26_kz_syr", "Syr-Darya Guberniya", self.hist_geoms["1926_kz_syr_darya"], self.pop("1926_kz_syr_darya", 1926), "border_pool_reconstructed"),
        ("26_kz_kk", "Kara-Kalpak AO (Kazakh ASSR)", self.hist_geoms["1926_karakalpak_ao"], self.pop("1926_karakalpak_ao", 1926), "primary_hgis"),
        # Kirghiz ASSR
        ("26_kg", "Kirghiz ASSR", self._u(list(g1.values())), self.pop("1926_kirghiz_assr", 1926), "border_pool_reconstructed"),
        # Tajik SSR (created Dec 1929 including Khujand Okrug)
        ("26_tj", "Tajik SSR", self._ohm(2697964) or self._u(list(t1.values())), self.pop("1926_tajik_ssr_1929", 1926), "primary_hgis"),
        # Uzbek SSR (9 okrugs + Kenimekh)
        ("26_uz_and", "Andijan Okrug", self._u([u1["Andijon"], u1["Namangan"]]), self.pop("1926_uz_andijan", 1926), "border_pool_reconstructed"),
        ("26_uz_fer", "Fergana Okrug", u1["Farg'ona"], self.pop("1926_uz_fergana", 1926), "border_pool_reconstructed"),
        ("26_uz_tas", "Tashkent Okrug", self._u([u1["Toshkent"], u1["ToshkentShahri"], u1["Sirdaryo"]]), self.pop("1926_uz_tashkent", 1926), "border_pool_reconstructed"),
        ("26_uz_sam", "Samarkand Okrug", self._u([u1["Samarqand'"], u1["Jizzax"]]), self.pop("1926_uz_samarkand", 1926), "border_pool_reconstructed"),
        ("26_uz_bux", "Bukhara Okrug", self.hist_geoms["1926_uz_bukhara"], self.pop("1926_uz_bukhara", 1926), "border_pool_reconstructed"),
        ("26_uz_zer", "Zeravshan Okrug", self.hist_geoms["1926_uz_zeravshan"], self.pop("1926_uz_zeravshan", 1926), "border_pool_reconstructed"),
        ("26_uz_ken", "Kenimekh Rayon", self.hist_geoms["1926_uz_kenimekh"], self.pop("1926_uz_kenimekh_rem", 1926), "border_pool_reconstructed"),
        ("26_uz_kas", "Kashka-Darya Okrug", u1["Qashqadaryo"], self.pop("1926_uz_kashkadarya", 1926), "border_pool_reconstructed"),
        ("26_uz_sur", "Surkhan-Darya Okrug", u1["Surxondaryo"], self.pop("1926_uz_surkhandarya", 1926), "border_pool_reconstructed"),
        ("26_uz_kho", "Khorezm Okrug", u1["Xorazm"], self.pop("1926_uz_khorezm", 1926), "border_pool_reconstructed"),
        # Turkmen SSR (5 okrugs)
        ("26_tm_pol", "Poltoratsk Okrug", self.hist_geoms["1926_tm_poltoratsk"], self.pop("1926_tm_poltoratsk", 1926), "border_pool_reconstructed"),
        ("26_tm_mer", "Merv Okrug", self.hist_geoms["1926_tm_merv"], self.pop("1926_tm_merv", 1926), "border_pool_reconstructed"),
        ("26_tm_tas", "Tashauz Okrug", self.hist_geoms["1926_tm_tashauz"], self.pop("1926_tm_tashauz", 1926), "border_pool_reconstructed"),
        ("26_tm_ker", "Kerki Okrug", self.hist_geoms["1926_tm_kerki"], self.pop("1926_tm_kerki", 1926), "border_pool_reconstructed"),
        ("26_tm_cha", "Chardzhou Okrug", self.hist_geoms["1926_tm_chardzhou"], self.pop("1926_tm_chardzhou", 1926), "border_pool_reconstructed"),
      ]
      for code, nm, g, pv, bs in spec_1930:
        if g is not None:
          units.append({
            "code": code,
            "name": nm,
            "population": pv,
            "source": "1926_All_Union_Soviet_Census_and_OHM",
            "source_year": 1926,
            "border_source": bs,
            "geometry": g,
            "historically_invariant_border": code in ("26_kg", "26_tj"),
          })
      return units, ["1926 All-Union Soviet Census", "OpenHistoricalMap (1925-1930)", "Reconstructed Okrug/Guberniya Border Pool"], True

    if yr == 1940:
      # Exact 1939 Soviet Census oblasts across all 5 SSRs
      k1, u1, g1, t1, m1 = self.gadm1["KAZ"], self.gadm1["UZB"], self.gadm1["KGZ"], self.gadm1["TJK"], self.gadm1["TKM"]
      spec_1940 = [
        # Kazakh SSR (14 oblasts + Alma-Ata City; no Kokchetav/Taldy-Kurgan until 1944)
        ("39_kz_alm_c", "Alma-Ata City", self.hist_geoms["kz_almaty_city"], self.pop("ussr_kz_almaty_city", 1939), "primary_hgis", True),
        ("39_kz_alm", "Alma-Ata Oblast", self._ohm(2959804) or k1["Almaty"], self.pop("ussr_kz_almaty", 1939), "primary_hgis", False),
        ("39_kz_akm", "Akmolinsk Oblast", self._ohm(2959797) or k1["Aqmola"], self.pop("ussr_kz_akmola", 1939), "primary_hgis", False),
        ("39_kz_akt", "Aktyubinsk Oblast", self._ohm(2960291) or k1["Aqtöbe"], self.pop("ussr_kz_aktobe", 1939), "primary_hgis", False),
        ("39_kz_eka", "East Kazakhstan Oblast", self._ohm(2959801) or k1["EastKazakhstan"], self.pop("ussr_kz_east_kazakhstan", 1939), "primary_hgis", False),
        ("39_kz_sem", "Semipalatinsk Oblast", self._ohm(2959809), self.pop("ussr_kz_semipalatinsk", 1939), "primary_hgis", False),
        ("39_kz_gur", "Guryev Oblast", self._ohm(2960301) or self.hist_geoms["kz_guryev_unified"], self.pop("ussr_kz_guryev", 1939), "primary_hgis", False),
        ("39_kz_zha", "Dzhambul Oblast", self._ohm(2959805) or k1["Zhambyl"], self.pop("ussr_kz_zhambyl", 1939), "primary_hgis", False),
        ("39_kz_wka", "West Kazakhstan Oblast", self._ohm(2960307) or k1["WestKazakhstan"], self.pop("ussr_kz_west_kazakhstan", 1939), "primary_hgis", False),
        ("39_kz_kar", "Karaganda Oblast", self._ohm(2960313) or k1["Qaraghandy"], self.pop("ussr_kz_karaganda", 1939), "primary_hgis", False),
        ("39_kz_kyz", "Kzyl-Orda Oblast", self._ohm(2960292) or k1["Qyzylorda"], self.pop("ussr_kz_kyzylorda", 1939), "primary_hgis", False),
        ("39_kz_kos", "Kustanay Oblast", self._ohm(2960584) or k1["Qostanay"], self.pop("ussr_kz_kostanay", 1939), "primary_hgis", False),
        ("39_kz_pav", "Pavlodar Oblast", self._ohm(2960302) or k1["Pavlodar"], self.pop("ussr_kz_pavlodar", 1939), "primary_hgis", False),
        ("39_kz_nka", "North Kazakhstan Oblast", self._ohm(2960303) or k1["NorthKazakhstan"], self.pop("ussr_kz_north_kazakhstan", 1939), "primary_hgis", False),
        ("39_kz_ska", "South Kazakhstan Oblast", self._ohm(2960296) or k1["SouthKazakhstan"], self.pop("ussr_kz_south_kazakhstan", 1939), "primary_hgis", False),
        # Kirghiz SSR (5 oblasts + Frunze City)
        ("39_kg_fru_c", "Frunze City", g1["Biškek"], self.pop("ussr_kg_bishkek_city", 1939), "primary_hgis", True),
        ("39_kg_fru", "Frunze Oblast", self.hist_geoms["kg_chuy_talas_1959"], self.pop("ussr_kg_rrp_chuy", 1939), "border_pool_reconstructed", False),
        ("39_kg_iss", "Issyk-Kul Oblast", g1["Ysyk-Köl"], self.pop("ussr_kg_issyk_kul", 1939), "border_pool_reconstructed", False),
        ("39_kg_tia", "Tian-Shan Oblast", g1["Naryn"], self.pop("ussr_kg_naryn", 1939), "border_pool_reconstructed", False),
        ("39_kg_dza", "Dzhalal-Abad Oblast", g1["Jalal-Abad"], self.pop("ussr_kg_jalal_abad", 1939), "border_pool_reconstructed", False),
        ("39_kg_osh", "Osh Oblast", self._u([g1["Osh"], g1["Osh(city)"], g1["Batken"]]), self.pop("ussr_kg_osh", 1939), "border_pool_reconstructed", False),
        # Tajik SSR (4 oblasts + GBAO)
        ("39_tj_sta_c", "Stalinabad City", t1["Dushanbe"], self.pop("ussr_tj_dushanbe_city", 1939), "primary_hgis", True),
        ("39_tj_sta", "Stalinabad Oblast", self.hist_geoms["tj_stalinabad_1939"], self.pop("ussr_tj_rrp", 1939), "border_pool_reconstructed", False),
        ("39_tj_len", "Leninabad Oblast", t1["Sughd"], self.pop("ussr_tj_sughd", 1939), "border_pool_reconstructed", False),
        ("39_tj_kul", "Kulyab Oblast", self.hist_geoms["tj_kulyab"], self.pop("ussr_tj_kulyab", 1939), "border_pool_reconstructed", False),
        ("39_tj_gar", "Garm Oblast", self.hist_geoms["tj_garm"], self.pop("ussr_tj_garm", 1939), "border_pool_reconstructed", False),
        ("39_tj_gba", "Gorno-Badakhshan AO", t1["Gorno-Badakhshan"], self.pop("ussr_tj_gbao", 1939), "primary_hgis", False),
        # Turkmen SSR (5 oblasts + Ashkhabad City)
        ("39_tm_ash_c", "Ashkhabad City", m1["Aşgabat"], self.pop("ussr_tm_ashgabat_city", 1939), "primary_hgis", True),
        ("39_tm_ash", "Ashkhabad Oblast", m1["Ahal"], self.pop("ussr_tm_ahal", 1939), "border_pool_reconstructed", False),
        ("39_tm_kra", "Krasnovodsk Oblast", m1["Balkan"], self.pop("ussr_tm_balkan", 1939), "border_pool_reconstructed", False),
        ("39_tm_mar", "Mary Oblast", m1["Mary"], self.pop("ussr_tm_mary", 1939), "border_pool_reconstructed", False),
        ("39_tm_tas", "Tashauz Oblast", m1["Daşoguz"], self.pop("ussr_tm_dashoguz", 1939), "border_pool_reconstructed", False),
        ("39_tm_cha", "Chardzhou Oblast", m1["Lebap"], self.pop("ussr_tm_lebap", 1939), "border_pool_reconstructed", False),
        # Uzbek SSR (5 oblasts + Tashkent City + Karakalpak ASSR)
        ("39_uz_tas_c", "Tashkent City", u1["ToshkentShahri"], self.pop("ussr_uz_tashkent_city", 1939), "primary_hgis", True),
        ("39_uz_tas", "Tashkent Oblast", self.hist_geoms["uz_tashkent_1939"], self.pop("ussr_uz_tashkent", 1939), "border_pool_reconstructed", False),
        ("39_uz_fer", "Fergana Oblast", self.hist_geoms["uz_fergana_1939"], self.pop("ussr_uz_fergana", 1939), "border_pool_reconstructed", False),
        ("39_uz_sam", "Samarkand Oblast", self.hist_geoms["uz_samarkand_1939"], self.pop("ussr_uz_samarkand", 1939), "border_pool_reconstructed", False),
        ("39_uz_bux", "Bukhara Oblast", self.hist_geoms["uz_bukhara_1939"], self.pop("ussr_uz_bukhara", 1939), "border_pool_reconstructed", False),
        ("39_uz_kho", "Khorezm Oblast", u1["Xorazm"], self.pop("ussr_uz_khorezm", 1939), "border_pool_reconstructed", False),
        ("39_uz_kk", "Karakalpak ASSR", self._ohm(2957468) or u1["Qaraqalpaqstan"], self.pop("ussr_uz_karakalpakstan", 1939), "primary_hgis", False),
      ]
      for code, nm, g, pv, bs, is_cs in spec_1940:
        if g is not None:
          units.append({
            "code": code,
            "name": nm,
            "population": pv,
            "source": "1939_All_Union_Soviet_Census_and_OHM",
            "source_year": 1939,
            "border_source": bs,
            "is_city_state": is_cs,
            "geometry": g,
          })
      return units, ["1939 All-Union Soviet Census", "OpenHistoricalMap (1939-1940)", "GADM/geoBoundaries Border Pool"], True

    # =========================================================================
    # ERA E: 1950..1991 (Post-War Soviet Central Asian Republics)
    # =========================================================================
    if 1950 <= yr <= 1991:
      k1, u1, g1, t1, m1 = self.gadm1["KAZ"], self.gadm1["UZB"], self.gadm1["KGZ"], self.gadm1["TJK"], self.gadm1["TKM"]
      h = self.hist_geoms

      # --- Kazakhstan Soviet Constant-Scope Topology ---
      has_tkg = (1950 <= yr <= 1958) or (yr >= 1968)
      has_tur = (1970 <= yr <= 1987) or (yr == 1991)
      has_zhez = (yr >= 1973)
      has_mgy = (1973 <= yr <= 1987) or (yr == 1991)

      if yr >= 1970:
        p_alm_c = self.pop("post_kz_almaty_city", yr)
        p_akt = self.pop("post_kz_aktobe", yr)
        p_zha = self.pop("post_kz_zhambyl", yr)
        p_wka = self.pop("post_kz_west_kazakhstan", yr)
        p_kyz = self.pop("post_kz_kyzylorda", yr)
        p_pav = self.pop("post_kz_pavlodar", yr)
        p_ska = self.pop("post_kz_south_pre2018", yr)
        p_eka_tot = self.pop("post_kz_east_kazakhstan", yr)
        s_sem = interp_share({1970: 713827 / 1559078, 1979: 773489 / 1652370, 1989: 834417 / 1765684, 1999: 739447 / 1531024}, yr)
        p_sem = p_eka_tot * s_sem
        p_eka = p_eka_tot - p_sem
      else:
        p_alm_c = self.pop("ussr_kz_almaty_city", yr)
        p_akt = self.pop("ussr_kz_aktobe", yr)
        p_zha = self.pop("ussr_kz_zhambyl", yr)
        p_wka = self.pop("ussr_kz_west_kazakhstan", yr)
        p_kyz = self.pop("ussr_kz_kyzylorda", yr)
        p_pav = self.pop("ussr_kz_pavlodar", yr)
        p_ska = self.pop("ussr_kz_south_kazakhstan", yr)
        p_eka = self.pop("ussr_kz_east_kazakhstan", yr)
        p_sem = self.pop("ussr_kz_semipalatinsk", yr)

      kz_units = [
        ("kz_alm_c", "Alma-Ata City", h["kz_almaty_city"], p_alm_c, True),
        ("kz_akt", "Aktyubinsk Oblast", k1["Aqtöbe"], p_akt, False),
        ("kz_zha", "Dzhambul Oblast", k1["Zhambyl"], p_zha, False),
        ("kz_wka", "Uralsk Oblast", k1["WestKazakhstan"], p_wka, False),
        ("kz_kyz", "Kzyl-Orda Oblast", k1["Qyzylorda"], p_kyz, False),
        ("kz_pav", "Pavlodar Oblast", k1["Pavlodar"], p_pav, False),
        ("kz_ska", "Chimkent / South Kazakhstan Oblast", h["kz_south_pre2018"], p_ska, False),
        ("kz_eka", "East Kazakhstan Oblast", h["kz_east_pre1997"], p_eka, False),
        ("kz_sem", "Semipalatinsk Oblast", h["kz_semipalatinsk"], p_sem, False),
      ]

      # Alma-Ata + Taldy-Kurgan constant-scope pool
      p_alm_tot = C.log_interp({1939: 568215, 1959: 946144, 1970: 1322194, 1979: 1514807, 1989: 1699054, 1999: 1558534}, yr)
      if has_tkg:
        s_alm = interp_share({1950: 712148 / 1322194, 1970: 712148 / 1322194, 1979: 850218 / 1513017, 1989: 977373 / 1693449}, yr)
        kz_units.append(("kz_alm", "Alma-Ata Oblast", h["kz_almaty_pre1997"], p_alm_tot * s_alm, False))
        kz_units.append(("kz_tkg", "Taldy-Kurgan Oblast", h["kz_taldykorgan"], p_alm_tot * (1.0 - s_alm), False))
      else:
        kz_units.append(("kz_alm", "Alma-Ata Oblast", h["kz_almaty_1997_2022"], p_alm_tot, False))

      # Karaganda + Zhezkazgan constant-scope pool
      p_kar_tot = C.log_interp({1939: 418316, 1959: 1018661, 1970: 1552056, 1979: 1715502, 1989: 1848157, 1999: 1410218}, yr)
      if has_zhez:
        s_zhez = interp_share({1973: 449153 / 1703917, 1979: 449153 / 1703917, 1989: 493601 / 1841237, 1999: 391203 / 1410218}, yr)
        kz_units.append(("kz_kar", "Karaganda Oblast", h["kz_karaganda_pre1997"], p_kar_tot * (1.0 - s_zhez), False))
        kz_units.append(("kz_zhe", "Zhezkazgan Oblast", h["kz_zhezkazgan"], p_kar_tot * s_zhez, False))
      else:
        kz_units.append(("kz_kar", "Karaganda Oblast", h["kz_karaganda_1997_2022"], p_kar_tot, False))

      # Guryev + Mangyshlak constant-scope pool
      p_gur_tot = C.log_interp({1939: 268104, 1959: 287803, 1970: 499577, 1979: 622099, 1989: 755015, 1999: 754806}, yr)
      if has_mgy:
        p_aty_p = self.pop("post_kz_atyrau", yr)
        p_mgy_p = self.pop("post_kz_mangystau", yr)
        s_mgy = p_mgy_p / max(1.0, p_aty_p + p_mgy_p)
        kz_units.append(("kz_gur", "Guryev Oblast", k1["Atyrau"], p_gur_tot * (1.0 - s_mgy), False))
        kz_units.append(("kz_mgy", "Mangyshlak Oblast", k1["Mangghystau"], p_gur_tot * s_mgy, False))
      else:
        kz_units.append(("kz_gur", "Guryev Oblast", h["kz_guryev_unified"], p_gur_tot, False))

      # Kokshetau + North Kazakhstan + Akmola/Tselinograd + Kustanay + Turgay constant-scope pool
      if yr < 1959:
        p_akm_nka_kok = C.log_interp({1939: 1000036, 1959: 1587433}, yr)
        p_kok = p_akm_nka_kok * (493319 / 1587433)
        p_akm = p_akm_nka_kok * (637115 / 1587433)
        p_nka = p_akm_nka_kok * (456999 / 1587433)
        p_kos = C.log_interp({1939: 367852, 1959: 710690}, yr)
      elif yr <= 1969:
        p_kok = C.log_interp({1959: 493319, 1970: 589204}, yr)
        p_tkn = C.log_interp({1959: 1804804, 1970: 2421847}, yr)
        s_kos = interp_share({1959: 710690 / 1804804, 1970: 984551 / 2421847}, yr)
        s_nka = interp_share({1959: 456999 / 1804804, 1970: 555830 / 2421847}, yr)
        p_kos = p_tkn * s_kos
        p_nka = p_tkn * s_nka
        p_akm = p_tkn - p_kos - p_nka
      else:
        p_kok = self.pop("ussr_kz_kokshetau", yr)
        p_tkn = (
          self.pop("post_kz_kostanay", yr) + self.pop("post_kz_akmola", yr)
          + self.pop("post_kz_astana_city", yr) + self.pop("post_kz_north_kazakhstan", yr) - p_kok
        )
        s_nka = interp_share({1970: 555830 / 2421847, 1979: 572709 / 2595201, 1989: 599696 / 2825194, 1999: (921416 - 350000) / 2342315}, yr)
        s_tur = interp_share({1970: 221441 / 2421847, 1979: 270185 / 2595201, 1989: 298000 / 2825194, 1999: 197941 / 2342315}, yr)
        s_kos = interp_share({1970: 889621 / 2421847, 1979: 942938 / 2595201, 1989: 1052000 / 2825194}, yr)
        if has_tur:
          p_tur = p_tkn * s_tur
          p_nka = p_tkn * s_nka
          p_kos = p_tkn * s_kos
          p_akm = max(1000.0, p_tkn - p_tur - p_nka - p_kos)
        else:
          p_nka = p_tkn * s_nka
          p_kos = p_tkn * (s_kos + 0.56 * s_tur)
          p_akm = max(1000.0, p_tkn - p_nka - p_kos)

      kz_units.append(("kz_kok", "Kokshetau Oblast", h["kz_kokshetau"], p_kok, False))
      kz_units.append(("kz_nka", "North Kazakhstan Oblast", h["kz_north_pre1997"], p_nka, False))
      if has_tur:
        kz_units.append(("kz_tur", "Turgay Oblast", h["kz_turgay"], p_tur, False))
        kz_units.append(("kz_kos", "Kustanay Oblast", h["kz_kostanay_pre1997"], p_kos, False))
        kz_units.append(("kz_akm", "Tselinograd Oblast", h["kz_akmola_pre1997"], p_akm, False))
      else:
        t_kos = self._kaz2_select(lambda a, b: a == "Qostanay" and b in ("Amangel`dinskiy", "Arkalyk", "Dzhangil`dinskiy"))
        t_akm = self._kaz2_select(lambda a, b: a == "Aqmola" and b in ("Esil`skiy", "Zhaksynskiy", "Zharkainskiy"))
        kz_units.append(("kz_kos", "Kustanay Oblast", self._u([h["kz_kostanay_pre1997"], t_kos]), p_kos, False))
        kz_units.append(("kz_akm", "Tselinograd Oblast", self._u([h["kz_akmola_pre1997"], t_akm]), p_akm, False))

      # --- Uzbekistan Soviet Constant-Scope Topology ---
      # For 1950..1958 scale from exact 1959 post-split oblasts toward 1939 total (6271269 / 8105704)
      uz_pre59 = (6271269.0 / 8105704.0) ** ((1959 - yr) / 20.0) if yr < 1959 else 1.0

      def uz_series(ussr_key, post_key, val_1959):
        if yr < 1959:
          return val_1959 * uz_pre59
        if yr >= 1979 and post_key:
          return self.pop(post_key, yr)
        return self.pop(ussr_key, yr)

      uz_units = [
        ("uz_tas_c", "Tashkent City", u1["ToshkentShahri"], uz_series("ussr_uz_tashkent_city", "post_uz_tashkent_city", 911930), True),
        ("uz_fer", "Fergana Oblast", u1["Farg'ona"], uz_series("ussr_uz_fergana", "post_uz_fergana", 938922), False),
        ("uz_kho", "Khorezm Oblast", u1["Xorazm"], uz_series("ussr_uz_khorezm", "post_uz_khorezm", 380583), False),
        ("uz_kk", "Karakalpak ASSR", u1["Qaraqalpaqstan"], uz_series("ussr_uz_karakalpakstan", "post_uz_karakalpakstan", 510101), False),
      ]
      if 1960 <= yr <= 1967:
        p_and = self.pop("ussr_uz_andijan", yr)
        p_nam = self.pop("ussr_uz_namangan", yr)
        uz_units.append(("uz_and_nam", "Andijan Oblast", h["uz_andijan_namangan_1960"], p_and + p_nam, False))
      else:
        uz_units.append(("uz_and", "Andijan Oblast", u1["Andijon"], uz_series("ussr_uz_andijan", "post_uz_andijan", 767658), False))
        uz_units.append(("uz_nam", "Namangan Oblast", u1["Namangan"], uz_series("ussr_uz_namangan", "post_uz_namangan", 595170), False))

      if 1960 <= yr <= 1963:
        p_sur = self.pop("ussr_uz_surkhandarya", yr)
        p_kas = self.pop("ussr_uz_kashkadarya", yr)
        uz_units.append(("uz_sur_kas", "Surkhandarya Oblast", h["uz_surkhandarya_kashka_1960"], p_sur + p_kas, False))
      else:
        uz_units.append(("uz_sur", "Surkhandarya Oblast", u1["Surxondaryo"], uz_series("ussr_uz_surkhandarya", "post_uz_surkhandarya", 422270), False))
        uz_units.append(("uz_kas", "Kashkadarya Oblast", u1["Qashqadaryo"], uz_series("ussr_uz_kashkadarya", "post_uz_kashkadarya", 507787), False))

      # Bukhara + Navoi constant-scope pool (Navoi created April 1982, merged 1988-1991)
      p_uz_b = (574101 * uz_pre59) if yr < 1959 else C.log_interp({1959: 574101, 1970: 933656, 1979: 1263156, 1989: 1784000, 2000: 2202600}, yr)
      if 1982 <= yr <= 1987:
        s_nav = 643000.0 / 1784000.0
        uz_units.append(("uz_bux", "Bukhara Oblast", u1["Buxoro"], p_uz_b * (1.0 - s_nav), False))
        uz_units.append(("uz_nav", "Navoi Oblast", u1["Navoiy"], p_uz_b * s_nav, False))
      else:
        uz_units.append(("uz_bux", "Bukhara Oblast", h["uz_bukhara_soviet"], p_uz_b, False))

      # Tashkent + Samarkand + Syrdarya + Jizzakh constant-scope pool
      p_uz_a = (2497182 * uz_pre59) if yr < 1959 else C.log_interp({1959: 2497182, 1970: 3683283, 1979: 4536284, 1989: 5608000, 2000: 6429600}, yr)
      if yr <= 1962:
        s_tas = 1348951.0 / 2497182.0
        uz_units.append(("uz_tas", "Tashkent Oblast", h["uz_tashkent_1939"], p_uz_a * s_tas, False))
        uz_units.append(("uz_sam", "Samarkand Oblast", h["uz_samarkand_1939"], p_uz_a * (1.0 - s_tas), False))
      elif yr <= 1973:
        s_tas = interp_share({1963: 1478785 / 3683283, 1970: 1478785 / 3683283, 1979: 1792469 / 4536284}, yr)
        s_sam = interp_share({1963: 1468884 / 3683283, 1970: 1468884 / 3683283, 1979: 1783930 / 4536284}, yr)
        uz_units.append(("uz_tas", "Tashkent Oblast", u1["Toshkent"], p_uz_a * s_tas, False))
        uz_units.append(("uz_sam", "Samarkand Oblast", u1["Samarqand'"], p_uz_a * s_sam, False))
        uz_units.append(("uz_syr", "Syrdarya Oblast", h["uz_syrdarya_soviet"], max(1000.0, p_uz_a * (1.0 - s_tas - s_sam)), False))
      elif (1974 <= yr <= 1987) or (yr >= 1990):
        # Jizzakh created Dec 1973, merged Sept 1988, restored Feb 1990
        w_t = self.pop("post_uz_tashkent", yr)
        w_s = self.pop("post_uz_samarkand", yr)
        w_y = self.pop("post_uz_syrdarya", yr)
        w_j = self.pop("post_uz_jizzakh", yr)
        w_tot = max(1.0, w_t + w_s + w_y + w_j)
        uz_units.append(("uz_tas", "Tashkent Oblast", u1["Toshkent"], p_uz_a * (w_t / w_tot), False))
        uz_units.append(("uz_sam", "Samarkand Oblast", u1["Samarqand'"], p_uz_a * (w_s / w_tot), False))
        uz_units.append(("uz_syr", "Syrdarya Oblast", u1["Sirdaryo"], p_uz_a * (w_y / w_tot), False))
        uz_units.append(("uz_jiz", "Jizzakh Oblast", u1["Jizzax"], p_uz_a * (w_j / w_tot), False))
      else:
        # 1988-1989: Jizzakh temporarily merged into Syrdarya
        w_t = self.pop("post_uz_tashkent", yr)
        w_s = self.pop("post_uz_samarkand", yr)
        w_yj = self.pop("post_uz_syrdarya", yr) + self.pop("post_uz_jizzakh", yr)
        w_tot = max(1.0, w_t + w_s + w_yj)
        uz_units.append(("uz_tas", "Tashkent Oblast", u1["Toshkent"], p_uz_a * (w_t / w_tot), False))
        uz_units.append(("uz_sam", "Samarkand Oblast", u1["Samarqand'"], p_uz_a * (w_s / w_tot), False))
        uz_units.append(("uz_syr", "Syrdarya Oblast", h["uz_syrdarya_soviet"], p_uz_a * (w_yj / w_tot), False))

      # --- Kyrgyzstan Soviet Constant-Scope Topology (exact post_kg_ series back to 1959) ---
      kg_pre59 = (1458213.0 / 2065837.0) ** ((1959 - yr) / 20.0) if yr < 1959 else 1.0
      kg_y = max(yr, 1959)
      p_kg_fru = self.pop("post_kg_bishkek_city", kg_y) * kg_pre59
      p_kg_chu = self.pop("post_kg_chuy", kg_y) * kg_pre59
      p_kg_tal = self.pop("post_kg_talas", kg_y) * kg_pre59
      p_kg_iss = self.pop("post_kg_issyk_kul", kg_y) * kg_pre59
      p_kg_nar = self.pop("post_kg_naryn", kg_y) * kg_pre59
      p_kg_osh_all = (self.pop("post_kg_osh_batken", kg_y) + self.pop("post_kg_osh_city", kg_y) + self.pop("post_kg_jalal_abad", kg_y)) * kg_pre59

      kg_units = [
        ("kg_fru_c", "Frunze City", g1["Biškek"], p_kg_fru, True),
      ]
      if yr <= 1989:
        kg_units.append(("kg_osh", "Osh Oblast", h["kg_osh_soviet"], p_kg_osh_all, False))
        if yr <= 1958:
          kg_units.append(("kg_rrp", "Frunze / RRP Region", h["kg_chuy_talas_1959"], p_kg_chu + p_kg_tal, False))
          kg_units.append(("kg_iss", "Issyk-Kul Oblast", g1["Ysyk-Köl"], p_kg_iss, False))
          kg_units.append(("kg_nar", "Tian-Shan Oblast", g1["Naryn"], p_kg_nar, False))
        elif yr <= 1962:
          kg_units.append(("kg_rrp", "RRP (Chuy-Talas-Issyk-Kul)", self._u([h["kg_chuy_talas_1959"], g1["Ysyk-Köl"]]), p_kg_chu + p_kg_tal + p_kg_iss, False))
          kg_units.append(("kg_nar", "Tian-Shan Oblast", g1["Naryn"], p_kg_nar, False))
        elif yr <= 1970:
          # Issyk-Kul (Jan 1959) and Naryn (Dec 1962) abolished under RRP until Dec 1970
          kg_units.append(("kg_rrp", "RRP (Chuy-Talas-Issyk-Kul-Naryn)", self._u([h["kg_chuy_talas_1959"], g1["Ysyk-Köl"], g1["Naryn"]]), p_kg_chu + p_kg_tal + p_kg_iss + p_kg_nar, False))
        elif yr <= 1980:
          kg_units.append(("kg_rrp", "RRP (Chuy-Talas)", h["kg_chuy_talas_1959"], p_kg_chu + p_kg_tal, False))
          kg_units.append(("kg_iss", "Issyk-Kul Oblast", g1["Ysyk-Köl"], p_kg_iss, False))
          kg_units.append(("kg_nar", "Naryn Oblast", g1["Naryn"], p_kg_nar, False))
        elif yr <= 1987:
          kg_units.append(("kg_rrp", "RRP (Chuy)", g1["Chüy"], p_kg_chu, False))
          kg_units.append(("kg_tal", "Talas Oblast", g1["Talas"], p_kg_tal, False))
          kg_units.append(("kg_iss", "Issyk-Kul Oblast", g1["Ysyk-Köl"], p_kg_iss, False))
          kg_units.append(("kg_nar", "Naryn Oblast", g1["Naryn"], p_kg_nar, False))
        else:
          kg_units.append(("kg_rrp", "RRP (Chuy-Talas)", h["kg_chuy_talas_1959"], p_kg_chu + p_kg_tal, False))
          kg_units.append(("kg_iss", "Issyk-Kul Oblast", self._u([g1["Ysyk-Köl"], g1["Naryn"]]), p_kg_iss + p_kg_nar, False))
      else:
        kg_units.extend([
          ("kg_chu", "Chuy Region", g1["Chüy"], p_kg_chu, False),
          ("kg_tal", "Talas Region", g1["Talas"], p_kg_tal, False),
          ("kg_iss", "Issyk-Kul Region", g1["Ysyk-Köl"], p_kg_iss, False),
          ("kg_nar", "Naryn Region", g1["Naryn"], p_kg_nar, False),
          ("kg_jal", "Jalal-Abad Region", g1["Jalal-Abad"], self.pop("post_kg_jalal_abad", yr), False),
          ("kg_osh_c", "Osh City", g1["Osh(city)"], self.pop("post_kg_osh_city", yr), True),
          ("kg_osh", "Osh Oblast", h["kg_osh_batken"], self.pop("post_kg_osh_batken", yr), False),
        ])

      # --- Tajikistan Soviet Constant-Scope Topology ---
      tj_y = max(yr, 1970)
      tj_pre70 = (1484440.0 / 1980897.0) ** ((1959 - yr) / 20.0) if yr < 1959 else 1.0
      if yr < 1970:
        p_tj_dus = self.pop("ussr_tj_dushanbe_city", max(yr, 1959)) * tj_pre70
        p_tj_sughd = self.pop("ussr_tj_sughd", max(yr, 1959)) * tj_pre70
        p_tj_gbao = self.pop("ussr_tj_gbao", max(yr, 1959)) * tj_pre70
        p_tj_rk = self.pop("ussr_tj_rrp", max(yr, 1959)) * tj_pre70
        p_tj_rrp = p_tj_rk
        p_tj_khat = 0.0
      else:
        p_tj_dus = self.pop("post_tj_dushanbe_city", tj_y)
        p_tj_sughd = self.pop("post_tj_sughd", tj_y)
        p_tj_gbao = self.pop("post_tj_gbao", tj_y)
        p_tj_rrp = self.pop("post_tj_rrp", tj_y)
        p_tj_khat = self.pop("post_tj_khatlon", tj_y)
        p_tj_rk = p_tj_rrp + p_tj_khat

      tj_units = [
        ("tj_dus_c", "Dushanbe City", t1["Dushanbe"], p_tj_dus, True),
        ("tj_len", "Leninabad Oblast", t1["Sughd"], p_tj_sughd, False),
        ("tj_gba", "Gorno-Badakhshan AO", t1["Gorno-Badakhshan"], p_tj_gbao, False),
      ]
      s_kul = interp_share({1974: 491702 / (491702 + 703006), 1979: 491702 / (491702 + 703006), 1989: 619066 / (619066 + 1044920)}, yr)
      if yr <= 1973:
        tj_units.append(("tj_rrp", "Districts of Republican Subordination", h["tj_rrp_1959_1970"], p_tj_rk, False))
      elif yr <= 1976:
        # Kulyab restored Dec 1973; Kurgan-Tyube still under RRP until April 1977
        p_kul = p_tj_khat * s_kul
        tj_units.append(("tj_rrp", "Districts of Republican Subordination", self._u([h["tj_rrp_only"], h["tj_kurgan_tyube"]]), p_tj_rrp + (p_tj_khat - p_kul), False))
        tj_units.append(("tj_kul", "Kulyab Oblast", h["tj_kulyab"], p_kul, False))
      elif yr in (1988, 1989):
        # Sept 1988 - 1990 temporary merger into Khatlon Oblast
        tj_units.append(("tj_rrp", "Districts of Republican Subordination", h["tj_rrp_only"], p_tj_rrp, False))
        tj_units.append(("tj_kha", "Khatlon Oblast", t1["Khatlon"], p_tj_khat, False))
      else:
        # 1977..1987 and 1990..1991: RRP + Kulyab + Kurgan-Tyube
        p_kul = p_tj_khat * s_kul
        tj_units.append(("tj_rrp", "Districts of Republican Subordination", h["tj_rrp_only"], p_tj_rrp, False))
        tj_units.append(("tj_kul", "Kulyab Oblast", h["tj_kulyab"], p_kul, False))
        tj_units.append(("tj_kur", "Kurgan-Tyube Oblast", h["tj_kurgan_tyube"], p_tj_khat - p_kul, False))

      # --- Turkmenistan Soviet Constant-Scope Topology (exact post_tm_ series back to 1959) ---
      tm_pre59 = (1251883.0 / 1516375.0) ** ((1959 - yr) / 20.0) if yr < 1959 else 1.0
      tm_y = max(yr, 1959)
      p_tm_ash_c = self.pop("post_tm_ashgabat_city", tm_y) * tm_pre59
      p_tm_aha = self.pop("post_tm_ahal", tm_y) * tm_pre59
      p_tm_bal = self.pop("post_tm_balkan", tm_y) * tm_pre59
      p_tm_das = self.pop("post_tm_dashoguz", tm_y) * tm_pre59
      p_tm_leb = self.pop("post_tm_lebap", tm_y) * tm_pre59
      p_tm_mar = self.pop("post_tm_mary", tm_y) * tm_pre59

      tm_units = [
        ("tm_ash_c", "Ashkhabad City", m1["Aşgabat"], p_tm_ash_c, True),
        ("tm_tas", "Tashauz Oblast", m1["Daşoguz"], p_tm_das, False),
        ("tm_cha", "Chardzhou Oblast", m1["Lebap"], p_tm_leb, False),
        ("tm_mar", "Mary Oblast", m1["Mary"], p_tm_mar, False),
      ]
      # Krasnovodsk Oblast existed 1950-1951 (abolished Apr 1952), restored Dec 1973 -> 1987, abolished May 1988, restored Jan 1991
      if yr <= 1951 or (1974 <= yr <= 1987) or yr >= 1991:
        tm_units.append(("tm_ash", "Ashkhabad / RRP Oblast", m1["Ahal"], p_tm_aha, False))
        tm_units.append(("tm_kra", "Krasnovodsk Oblast", m1["Balkan"], p_tm_bal, False))
      else:
        tm_units.append(("tm_ash", "Ashkhabad / RRP Oblast", self._u([m1["Ahal"], m1["Balkan"]]), p_tm_aha + p_tm_bal, False))

      for code, nm, g, pv, is_cs in (kz_units + uz_units + kg_units + tj_units + tm_units):
        if g is not None:
          units.append({
            "code": code,
            "name": nm,
            "population": pv,
            "source": "All_Union_Soviet_Censuses_1959_1989_and_OHM",
            "source_year": min([1959, 1970, 1979, 1989], key=lambda cy: abs(cy - yr)),
            "border_source": "primary_hgis",
            "is_city_state": is_cs,
            "geometry": g,
          })
      return units, ["All-Union Soviet Censuses (1959, 1970, 1979, 1989)", "OpenHistoricalMap", "GADM 4.1 / geoBoundaries Border Pool"], True

    # =========================================================================
    # ERA F: 1992..2026 (Post-Independence National Republics)
    # =========================================================================
    k1, u1, g1, t1, m1 = self.gadm1["KAZ"], self.gadm1["UZB"], self.gadm1["KGZ"], self.gadm1["TJK"], self.gadm1["TKM"]
    h = self.hist_geoms

    # --- Kazakhstan Post-Independence Reforms (1992-96 -> 1997-2017 -> 2018-2021 -> 2022-2026) ---
    kz_units = [
      ("kz_alm_c", "Almaty City", h["kz_almaty_city"], self.pop("post_kz_almaty_city", yr), True),
      ("kz_akt", "Aktobe Region", k1["Aqtöbe"], self.pop("post_kz_aktobe", yr), False),
      ("kz_aty", "Atyrau Region", k1["Atyrau"], self.pop("post_kz_atyrau", yr), False),
      ("kz_mgy", "Mangystau Region", k1["Mangghystau"], self.pop("post_kz_mangystau", yr), False),
      ("kz_zha", "Zhambyl Region", k1["Zhambyl"], self.pop("post_kz_zhambyl", yr), False),
      ("kz_wka", "West Kazakhstan Region", k1["WestKazakhstan"], self.pop("post_kz_west_kazakhstan", yr), False),
      ("kz_kyz", "Kyzylorda Region", k1["Qyzylorda"], self.pop("post_kz_kyzylorda", yr), False),
      ("kz_pav", "Pavlodar Region", k1["Pavlodar"], self.pop("post_kz_pavlodar", yr), False),
    ]
    if yr >= 1997:
      kz_units.append(("kz_ast_c", "Astana", h["kz_astana_city"], self.pop("post_kz_astana_city", yr), True))
    if yr <= 1996:
      p_zhez = self.pop("ussr_kz_zhezkazgan", yr)
      p_sem = self.pop("ussr_kz_semipalatinsk", yr)
      p_tal = self.pop("ussr_kz_taldykorgan", yr)
      p_kok = self.pop("ussr_kz_kokshetau", yr)
      p_tur = self.pop("ussr_kz_turgay", yr)
      p_kar = max(1000.0, self.pop("post_kz_karaganda", yr) - p_zhez)
      p_eka = max(1000.0, self.pop("post_kz_east_kazakhstan", yr) - p_sem)
      p_alm = max(1000.0, self.pop("post_kz_almaty", yr) - p_tal)
      rem_north = max(1000.0, (
        self.pop("post_kz_akmola", yr) + self.pop("post_kz_astana_city", yr)
        + self.pop("post_kz_north_kazakhstan", yr) + self.pop("post_kz_kostanay", yr)
        - p_kok - p_tur
      ))
      b_akm, b_nka, b_kos = self.pop("ussr_kz_akmola", 1989), self.pop("ussr_kz_north_kazakhstan", 1989), self.pop("ussr_kz_kostanay", 1989)
      b_sum = max(1.0, b_akm + b_nka + b_kos)
      kz_units.extend([
        ("kz_akm", "Akmola Region", self._u([h["kz_akmola_pre1997"], h["kz_astana_city"]]), rem_north * (b_akm / b_sum), False),
        ("kz_kok", "Kokshetau Region", h["kz_kokshetau"], p_kok, False),
        ("kz_nka", "North Kazakhstan Region", h["kz_north_pre1997"], rem_north * (b_nka / b_sum), False),
        ("kz_kos", "Kostanay Region", h["kz_kostanay_pre1997"], rem_north * (b_kos / b_sum), False),
        ("kz_tur", "Turgay Region", h["kz_turgay"], p_tur, False),
        ("kz_kar", "Karaganda Region", h["kz_karaganda_pre1997"], p_kar, False),
        ("kz_zhe", "Zhezkazgan Region", h["kz_zhezkazgan"], p_zhez, False),
        ("kz_alm", "Almaty Region", h["kz_almaty_pre1997"], p_alm, False),
        ("kz_tal", "Taldykorgan Region", h["kz_taldykorgan"], p_tal, False),
        ("kz_eka", "East Kazakhstan Region", h["kz_east_pre1997"], p_eka, False),
        ("kz_sem", "Semipalatinsk Region", h["kz_semipalatinsk"], p_sem, False),
        ("kz_ska", "South Kazakhstan Region", h["kz_south_pre2018"], self.pop("post_kz_south_pre2018", yr), False),
      ])
    elif yr <= 2017:
      kz_units.extend([
        ("kz_akm", "Akmola Region", h["kz_akmola_post1997"], self.pop("post_kz_akmola", yr), False),
        ("kz_nka", "North Kazakhstan Region", h["kz_north_post1997"], self.pop("post_kz_north_kazakhstan", yr), False),
        ("kz_kos", "Kostanay Region", h["kz_kostanay_post1997"], self.pop("post_kz_kostanay", yr), False),
        ("kz_kar", "Karaganda Region", h["kz_karaganda_1997_2022"], self.pop("post_kz_karaganda", yr), False),
        ("kz_alm", "Almaty Region", h["kz_almaty_1997_2022"], self.pop("post_kz_almaty", yr), False),
        ("kz_eka", "East Kazakhstan Region", h["kz_east_1997_2022"], self.pop("post_kz_east_kazakhstan", yr), False),
        ("kz_ska", "South Kazakhstan Region", h["kz_south_pre2018"], self.pop("post_kz_south_pre2018", yr), False),
      ])
    elif yr <= 2021:
      kz_units.extend([
        ("kz_akm", "Akmola Region", h["kz_akmola_post1997"], self.pop("post_kz_akmola", yr), False),
        ("kz_nka", "North Kazakhstan Region", h["kz_north_post1997"], self.pop("post_kz_north_kazakhstan", yr), False),
        ("kz_kos", "Kostanay Region", h["kz_kostanay_post1997"], self.pop("post_kz_kostanay", yr), False),
        ("kz_kar", "Karaganda Region", h["kz_karaganda_1997_2022"], self.pop("post_kz_karaganda", yr), False),
        ("kz_alm", "Almaty Region", h["kz_almaty_1997_2022"], self.pop("post_kz_almaty", yr), False),
        ("kz_eka", "East Kazakhstan Region", h["kz_east_1997_2022"], self.pop("post_kz_east_kazakhstan", yr), False),
        ("kz_shy_c", "Shymkent City", h["kz_shymkent_city"], self.pop("post_kz_shymkent_city", yr), True),
        ("kz_turk", "Turkistan Region", h["kz_turkistan_post2018"], self.pop("post_kz_turkistan", yr), False),
      ])
    else:
      # 2022-2026: Abai, Jetisu, Ulytau split!
      # Note: popstat_kazakhstan-division.htm reports 2021-10-01 under pre-2022 oblasts and 2023..2026 under post-2022 oblasts.
      pop_yr = max(yr, 2023) if yr == 2022 else yr
      kz_units.extend([
        ("kz_akm", "Akmola Region", h["kz_akmola_post1997"], self.pop("post_kz_akmola", yr), False),
        ("kz_nka", "North Kazakhstan Region", h["kz_north_post1997"], self.pop("post_kz_north_kazakhstan", yr), False),
        ("kz_kos", "Kostanay Region", h["kz_kostanay_post1997"], self.pop("post_kz_kostanay", yr), False),
        ("kz_kar", "Karaganda Region", h["kz_karaganda_post2022"], self.pop("post_kz_karaganda", pop_yr), False),
        ("kz_uly", "Ulytau Region", h["kz_ulytau"], self.pop("post_kz_ulytau", pop_yr), False),
        ("kz_alm", "Almaty Region", h["kz_almaty_post2022"], self.pop("post_kz_almaty", pop_yr), False),
        ("kz_jet", "Jetisu Region", h["kz_jetisu"], self.pop("post_kz_jetisu", pop_yr), False),
        ("kz_eka", "East Kazakhstan Region", h["kz_east_post2022"], self.pop("post_kz_east_kazakhstan", pop_yr), False),
        ("kz_aba", "Abai Region", h["kz_abai"], self.pop("post_kz_abai", pop_yr), False),
        ("kz_shy_c", "Shymkent City", h["kz_shymkent_city"], self.pop("post_kz_shymkent_city", yr), True),
        ("kz_turk", "Turkistan Region", h["kz_turkistan_post2018"], self.pop("post_kz_turkistan", yr), False),
      ])

    # --- Uzbekistan (14 units) ---
    uz_units = [
      ("uz_tas_c", "Tashkent City", u1["ToshkentShahri"], self.pop("post_uz_tashkent_city", yr), True),
      ("uz_tas", "Tashkent Region", u1["Toshkent"], self.pop("post_uz_tashkent", yr), False),
      ("uz_and", "Andijan Region", u1["Andijon"], self.pop("post_uz_andijan", yr), False),
      ("uz_bux", "Bukhara Region", u1["Buxoro"], self.pop("post_uz_bukhara", yr), False),
      ("uz_fer", "Fergana Region", u1["Farg'ona"], self.pop("post_uz_fergana", yr), False),
      ("uz_jiz", "Jizzakh Region", u1["Jizzax"], self.pop("post_uz_jizzakh", yr), False),
      ("uz_kk", "Karakalpakstan", u1["Qaraqalpaqstan"], self.pop("post_uz_karakalpakstan", yr), False),
      ("uz_kas", "Kashkadarya Region", u1["Qashqadaryo"], self.pop("post_uz_kashkadarya", yr), False),
      ("uz_kho", "Khorezm Region", u1["Xorazm"], self.pop("post_uz_khorezm", yr), False),
      ("uz_nam", "Namangan Region", u1["Namangan"], self.pop("post_uz_namangan", yr), False),
      ("uz_nav", "Navoi Region", u1["Navoiy"], self.pop("post_uz_navoi", yr), False),
      ("uz_sam", "Samarkand Region", u1["Samarqand'"], self.pop("post_uz_samarkand", yr), False),
      ("uz_syr", "Syrdarya Region", u1["Sirdaryo"], self.pop("post_uz_syrdarya", yr), False),
      ("uz_sur", "Surkhandarya Region", u1["Surxondaryo"], self.pop("post_uz_surkhandarya", yr), False),
    ]

    # --- Kyrgyzstan (Batken split Oct 1999) ---
    kg_units = [
      ("kg_bis_c", "Bishkek City", g1["Biškek"], self.pop("post_kg_bishkek_city", yr), True),
      ("kg_osh_c", "Osh City", g1["Osh(city)"], self.pop("post_kg_osh_city", yr), True),
      ("kg_chu", "Chuy Region", g1["Chüy"], self.pop("post_kg_chuy", yr), False),
      ("kg_iss", "Issyk-Kul Region", g1["Ysyk-Köl"], self.pop("post_kg_issyk_kul", yr), False),
      ("kg_nar", "Naryn Region", g1["Naryn"], self.pop("post_kg_naryn", yr), False),
      ("kg_tal", "Talas Region", g1["Talas"], self.pop("post_kg_talas", yr), False),
      ("kg_jal", "Jalal-Abad Region", g1["Jalal-Abad"], self.pop("post_kg_jalal_abad", yr), False),
    ]
    if yr <= 1998:
      kg_units.append(("kg_osh", "Osh Region", h["kg_osh_batken"], self.pop("post_kg_osh_batken", yr), False))
    else:
      kg_units.append(("kg_osh", "Osh Region", g1["Osh"], self.pop("post_kg_osh", yr), False))
      kg_units.append(("kg_bat", "Batken Region", g1["Batken"], self.pop("post_kg_batken", yr), False))

    # --- Tajikistan (Kulyab+Kurgan-Tyube merged into Khatlon Dec 1992) ---
    tj_units = [
      ("tj_dus_c", "Dushanbe City", t1["Dushanbe"], self.pop("post_tj_dushanbe_city", yr), True),
      ("tj_sug", "Sughd Region", t1["Sughd"], self.pop("post_tj_sughd", yr), False),
      ("tj_gba", "Gorno-Badakhshan AO", t1["Gorno-Badakhshan"], self.pop("post_tj_gbao", yr), False),
      ("tj_rrp", "Districts of Republican Subordination", t1["DistrictsofRepublicanSubordin"], self.pop("post_tj_rrp", yr), False),
    ]
    if yr == 1992:
      tj_units.append(("tj_kul", "Kulyab Oblast", h["tj_kulyab"], self.pop("ussr_tj_kulyab", yr), False))
      tj_units.append(("tj_kur", "Kurgan-Tyube Oblast", h["tj_kurgan_tyube"], self.pop("ussr_tj_kurgan_tyube", yr), False))
    else:
      tj_units.append(("tj_kha", "Khatlon Region", t1["Khatlon"], self.pop("post_tj_khatlon", yr), False))

    # --- Turkmenistan (6 units) ---
    tm_units = [
      ("tm_ash_c", "Ashgabat City", m1["Aşgabat"], self.pop("post_tm_ashgabat_city", yr), True),
      ("tm_aha", "Ahal Region", m1["Ahal"], self.pop("post_tm_ahal", yr), False),
      ("tm_bal", "Balkan Region", m1["Balkan"], self.pop("post_tm_balkan", yr), False),
      ("tm_das", "Dashoguz Region", m1["Daşoguz"], self.pop("post_tm_dashoguz", yr), False),
      ("tm_leb", "Lebap Region", m1["Lebap"], self.pop("post_tm_lebap", yr), False),
      ("tm_mar", "Mary Region", m1["Mary"], self.pop("post_tm_mary", yr), False),
    ]

    for code, nm, g, pv, is_cs in (kz_units + uz_units + kg_units + tj_units + tm_units):
      if g is not None:
        units.append({
          "code": code,
          "name": nm,
          "population": pv,
          "source": "National_Censuses_and_Statistical_Agencies_1992_2026",
          "source_year": yr,
          "border_source": "primary_hgis",
          "is_city_state": is_cs,
          "geometry": g,
        })
    return units, ["National Censuses (KAZ/UZB/KGZ/TJK/TKM)", "OpenHistoricalMap (2018-2024)", "GADM 4.1 / geoBoundaries"], True


def fill_full_domain_gaps(arg0_id_grid, arg1_domain_mask):
  """Assigns residual unowned pixels inside `arg1_domain_mask` to nearest valid unit ID cleanly."""
  fg = arg0_id_grid > 0
  if not np.any(fg):
    return arg0_id_grid
  missing = arg1_domain_mask & (~fg)
  if not np.any(missing):
    return arg0_id_grid
  _, indices = ndimage.distance_transform_edt(~fg, return_indices=True)
  ys, xs = np.where(missing)
  arg0_id_grid[ys, xs] = arg0_id_grid[indices[0, ys, xs], indices[1, ys, xs]]
  return arg0_id_grid


def deduplicate_units_by_name(arg0_id_grid, arg1_units):
  """Merges stacked unenumerated units sharing the same polity name into one canonical ID."""
  present_ids = set(np.unique(arg0_id_grid).tolist()) - {0}
  by_name = {}
  kept = []
  max_id = max((u["id"] for u in arg1_units), default=0)
  lut = np.arange(max_id + 1, dtype=np.int32)
  # Iterate highest-z first so primary OHM/academic metadata wins as canonical entry
  ordered = sorted(arg1_units, key=lambda u: (u.get("z", 0), int(u["id"])), reverse=True)
  for u in ordered:
    uid = int(u["id"])
    if uid not in present_ids:
      continue
    key = (u["name"].strip().lower(), u.get("population") is None)
    if u.get("population") is None and key in by_name:
      lut[uid] = by_name[key]
    else:
      by_name[key] = uid
      kept.append(u)
  remapped = lut[arg0_id_grid]
  # Compact IDs cleanly 1..M preserving original order
  kept.sort(key=lambda u: int(u["id"]))
  compact_lut = np.zeros(max_id + 1, dtype=np.int32)
  final_units = []
  for new_id, u in enumerate(kept, 1):
    old_id = int(u["id"])
    compact_lut[old_id] = new_id
    u2 = dict(u)
    u2["id"] = new_id
    final_units.append(u2)
  return compact_lut[remapped], final_units


def main():
  parser = argparse.ArgumentParser()
  parser.add_argument("--years", nargs="*", type=int, default=None)
  parser.add_argument("--qa-only", action="store_true")
  args = parser.parse_args()

  pool = SarayGeoPool()
  all_hyde = V.get_canonical_hyde_years()

  # Write justified pre-state skipped years (-10000..-600)
  skipped = []
  for y in all_hyde:
    if y <= -600:
      skipped.append({
        "year": int(y),
        "reason": "Pre-state Palaeolithic, Neolithic (Jeitun/Kelteminar), Eneolithic/Bronze Age (BMAC/Andronovo/Botai), and early nomadic Iron Age horizons in Central Asia prior to attested Achaemenid satrapal administration (~530 BC).",
        "attested_earliest_year": -500,
      })
  V.write_skipped_years_json(str(SCRIPT_DIR), "SARAY", skipped)
  print(f"Wrote {len(skipped)} justified skipped years (-10000..-600) -> subadmin_skipped_years.json")

  target_years = args.years if args.years else [y for y in all_hyde if y >= -500]
  if args.qa_only:
    target_years = [y for y in QA_YEARS if y in target_years]

  for idx, yr in enumerate(target_years, 1):
    units, sources, full_cov = pool.build_units_for_year(yr)
    for ui, u in enumerate(units, 1):
      u["id"] = ui

    id_grid = V.rasterise_geometries_vectorised(
      units,
      arg1_land_mask=pool.saray_mask,
      arg2_min_non_island_px=4,
      arg3_max_hole_px=150,
    )
    id_grid = fill_full_domain_gaps(id_grid, pool.saray_mask)
    id_grid = V.fill_interior_land_holes(id_grid, None, 80)
    id_grid, units = deduplicate_units_by_name(id_grid, units)

    png_path = str(RASTERS_DIR / f"subadmin_id_{yr}.png")
    meta_path = str(RASTERS_DIR / f"subadmin_meta_{yr}.json")
    meta = V.write_subadmin_raster_and_meta(id_grid, units, png_path, meta_path, "SARAY", yr, sources)

    if yr in QA_YEARS or args.qa_only:
      qa_path = str(QA_DIR / f"saray_subadmin_{yr}.png")
      V.render_subadmin_qa_visual("SARAY", yr, png_path, meta_path, qa_path)

    enum_cnt = sum(1 for u in meta["units"] if u["population"] is not None)
    tot_pop = sum(u["population"] for u in meta["units"] if u["population"] is not None)
    if idx % 15 == 0 or yr in QA_YEARS or idx == len(target_years):
      print(f"[{idx:3d}/{len(target_years)}] year={yr:5d}: units={meta['unit_count']:2d} (enum={enum_cnt:2d}), pop={tot_pop:,.0f}")

  print("=== DONE SARAY SUBADMIN HGIS BUILD ===")


if __name__ == "__main__":
  main()
