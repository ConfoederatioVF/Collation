"""Builds contemporaneous, historically attested sub-administrative divisions and
census enumerations across all 219 canonical HYDE years (-10000..2026) for Project SARAY
(Central Asia: KAZ, UZB, TKM, KGZ, TJK + Afghanistan: AFG).

Protocol 8.0 zero-grandfathering rebuild:
  - Uses ONLY our 9 audited Tier-2/Tier-3 historical plates (`achaemenid_satrapies_svg`,
    `tang_protectorates_660`, `al_muqaddasi_mashriq_svg`, `kazakh_juzes_svg`,
    `kokand_khanate_svg`, `bukhara_bekliks_1917`, `khiva_bekliks_1918`,
    `afghan_turkestan_khanates_19c`, `afghanistan_vilayets_1863`) plus Tier-1 HGIS
    (`hartwell_0741_wgs84.geojson`, `empire_boundaries_1897_census.geojson`,
    filtered OpenHistoricalMap, GADM 4.1 / geoBoundaries ADM1-ADM2, `AFG_ADM1.geojson`)
    and single-layer filtered `atlas_defacto` strictly for uncovered northern steppe.
  - Zero Voronoi/KDTree border synthesis; zero dual-atlas condominiums; zero interior
    skipped century gaps (uniform pre-state skip -10000..-600, earliest attested -500).
  - All outputs are written strictly under `_shared/subadmin_hgis/`:
      - `rasters/subadmin_id_<year>.png` (4320x2160 RGBA, rgb24_big_endian)
      - `rasters/subadmin_meta_<year>.json` (schema_version = "3.0_attested_subadmin")
      - `subadmin_skipped_years.json`
      - `qa_visuals/saray_subadmin_<year>.png`
"""

import argparse
import json
import pathlib
import re
import sys

import numpy as np
from shapely.geometry import box, shape
from shapely.ops import unary_union

SCRIPT_DIR = pathlib.Path(__file__).resolve().parent
SHARED_DIR = SCRIPT_DIR.parent
SARAY_DIR = SHARED_DIR.parent
SVEA_ROOT = SARAY_DIR.parent.parent.parent.parent
REGIONAL_SHARED = SARAY_DIR.parent / "_shared"

sys.path.insert(0, str(REGIONAL_SHARED))
sys.path.insert(0, str(SCRIPT_DIR))

import saray_census_data as C
import viscount_subadmin_utils as V

RASTERS_DIR = SCRIPT_DIR / "rasters"
QA_DIR = SCRIPT_DIR / "qa_visuals"
RAW_DIR = SCRIPT_DIR / "raw_sources"
GEOREF_DIR = SCRIPT_DIR / "georef"
OHM_GJ = SCRIPT_DIR / "ohm_cache" / "ohm_saray_polygons.geojson"
DEFACTO_DIR = SHARED_DIR / "_gis_cache" / "atlas_defacto_saray"
POLARIS_HIST_DIR = SARAY_DIR.parent / "POLARIS" / "_shared" / "_gis_cache" / "historical_layers"
JADE_RAW_DIR = SARAY_DIR.parent / "JADE" / "_shared" / "subadmin_hgis" / "raw_sources"
GLOBAL_MUNI_DIR = REGIONAL_SHARED / "_gis_cache" / "global_municipal_boundaries"
SESHAT_DIR = SVEA_ROOT / "saves" / ".cache" / "atlas_seshat"

RASTERS_DIR.mkdir(parents=True, exist_ok=True)
QA_DIR.mkdir(parents=True, exist_ok=True)

# Every attested century (-500..1700), every decade (1710..1950), and key post-1950 boundary/census years
QA_YEARS = sorted(set(
  list(range(-500, 1701, 100))
  + list(range(1710, 1951, 10))
  + [
    1951, 1959, 1963, 1964, 1970, 1974, 1977, 1979, 1982, 1988,
    1989, 1991, 1995, 2000, 2001, 2004, 2010, 2018, 2022, 2026,
  ]
))

# 1946 Statoids 10-province constant-scope mapping -> modern AFG_ADM1 province names
AFG_1946_GROUPS = {
  "afg_1946_kabul": ("Kabul Province", ["Kabul", "Ghazni", "Parwan", "Kapisa", "Panjshir", "Logar", "Wardak", "Bamyan"]),
  "afg_1946_kandahar": ("Kandahar Province", ["Kandahar", "Zabul", "Helmand", "Uruzgan", "Daykundi"]),
  "afg_1946_herat": ("Herat Province", ["Herat", "Badghis", "Ghor"]),
  "afg_1946_farah": ("Farah-Chakansur Province", ["Farah", "Nimruz"]),
  "afg_1946_maimana": ("Maimana Province", ["Faryab"]),
  "afg_1946_mazar": ("Mazar-i-Sharif Province", ["Balkh", "Jowzjan", "Sar-e Pol", "Samangan"]),
  "afg_1946_kataghan": ("Kataghan Province", ["Baghlan", "Kunduz", "Takhar"]),
  "afg_1946_badakhshan": ("Badakhshan Province", ["Badakhshan"]),
  "afg_1946_eastern": ("Eastern Province (Mashriqi)", ["Nangarhar", "Laghman", "Kunar", "Nuristan"]),
  "afg_1946_southern": ("Southern Province (Janubi)", ["Paktia", "Paktika", "Khost"]),
}

# 1979 Census 29-province constant-scope mapping -> modern AFG_ADM1 province names
AFG_1979_GROUPS = {
  "afg_1979_badakhshan": ("Badakhshan", ["Badakhshan"]),
  "afg_1979_badghis": ("Badghis", ["Badghis"]),
  "afg_1979_baghlan": ("Baghlan", ["Baghlan"]),
  "afg_1979_balkh": ("Balkh", ["Balkh"]),
  "afg_1979_bamyan": ("Bamyan", ["Bamyan"]),
  "afg_1979_farah": ("Farah", ["Farah"]),
  "afg_1979_faryab": ("Faryab", ["Faryab"]),
  "afg_1979_ghazni": ("Ghazni", ["Ghazni"]),
  "afg_1979_ghor": ("Ghor", ["Ghor"]),
  "afg_1979_helmand": ("Helmand", ["Helmand"]),
  "afg_1979_herat": ("Herat", ["Herat"]),
  "afg_1979_jowzjan": ("Jowzjan", ["Jowzjan", "Sar-e Pol"]),
  "afg_1979_kabul": ("Kabul", ["Kabul"]),
  "afg_1979_kandahar": ("Kandahar", ["Kandahar"]),
  "afg_1979_kapisa": ("Kapisa", ["Kapisa"]),
  "afg_1979_kunar": ("Kunar", ["Kunar", "Nuristan"]),
  "afg_1979_kunduz": ("Kunduz", ["Kunduz"]),
  "afg_1979_laghman": ("Laghman", ["Laghman"]),
  "afg_1979_logar": ("Logar", ["Logar"]),
  "afg_1979_nangarhar": ("Nangarhar", ["Nangarhar"]),
  "afg_1979_nimruz": ("Nimruz", ["Nimruz"]),
  "afg_1979_paktia": ("Paktia", ["Paktia", "Khost"]),
  "afg_1979_paktika": ("Paktika", ["Paktika"]),
  "afg_1979_parwan": ("Parwan", ["Parwan", "Panjshir"]),
  "afg_1979_samangan": ("Samangan", ["Samangan"]),
  "afg_1979_takhar": ("Takhar", ["Takhar"]),
  "afg_1979_uruzgan": ("Uruzgan", ["Uruzgan", "Daykundi"]),
  "afg_1979_wardak": ("Wardak", ["Wardak"]),
  "afg_1979_zabul": ("Zabul", ["Zabul"]),
}

AFG_PROV_TO_POST_KEY = {
  "Badakhshan": "post_afg_badakhshan",
  "Badghis": "post_afg_badghis",
  "Baghlan": "post_afg_baghlan",
  "Balkh": "post_afg_balkh",
  "Bamyan": "post_afg_bamyan",
  "Daykundi": "post_afg_daykundi",
  "Farah": "post_afg_farah",
  "Faryab": "post_afg_faryab",
  "Ghazni": "post_afg_ghazni",
  "Ghor": "post_afg_ghor",
  "Helmand": "post_afg_helmand",
  "Herat": "post_afg_herat",
  "Jowzjan": "post_afg_jowzjan",
  "Kabul": "post_afg_kabul",
  "Kandahar": "post_afg_kandahar",
  "Kapisa": "post_afg_kapisa",
  "Khost": "post_afg_khost",
  "Kunar": "post_afg_kunar",
  "Kunduz": "post_afg_kunduz",
  "Laghman": "post_afg_laghman",
  "Logar": "post_afg_logar",
  "Nangarhar": "post_afg_nangarhar",
  "Nimruz": "post_afg_nimruz",
  "Nuristan": "post_afg_nuristan",
  "Paktia": "post_afg_paktia",
  "Paktika": "post_afg_paktika",
  "Panjshir": "post_afg_panjshir",
  "Parwan": "post_afg_parwan",
  "Samangan": "post_afg_samangan",
  "Sar-e Pol": "post_afg_sar_e_pol",
  "Takhar": "post_afg_takhar",
  "Uruzgan": "post_afg_uruzgan",
  "Wardak": "post_afg_wardak",
  "Zabul": "post_afg_zabul",
}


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
    "Turkmen tribes": "Transcaspian Turkmen Oasis Domains",
    "Scythian Kingdom": "Northern Saka Steppe Domains",
    "Ghanzi": "Ghazni",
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
    "Il-khanate": "Ilkhanate",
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


def is_banned_or_anachronistic(arg0_name, arg1_year):
  """Filters severe anachronisms, out-of-region noise, and banned tribal/sovereign placeholders."""
  nm = str(arg0_name or "").strip().lower()
  if not nm:
    return True
  # Severe known anachronisms from legacy atlases
  if "great yuan" in nm and not (1271 <= arg1_year <= 1368):
    return True
  if "adil shahi" in nm and arg1_year < 1490:
    return True
  if "kanva" in nm and arg1_year > 0:
    return True
  if "golden horde" in nm and arg1_year > 1502:
    return True
  if ("achaemenid" in nm or "achaemnid" in nm) and arg1_year > -330:
    return True
  if "talpur" in nm and arg1_year >= 1843:
    return True
  if "soviet union" in nm and arg1_year < 1922:
    return True
  if "british india" in nm and arg1_year < 1858:
    return True
  if "mughal" in nm and arg1_year >= 1740:
    return True
  # Out-of-SARAY Caucasian/Tibetan/Tarim slivers that create tiny edge exclaves
  out_tokens = (
    "caucasian albania", "kingdom of armenia", "kingdom of iberia", "kingdom of kartli",
    "kingdom of kakheti", "kingdom of georgia", "kingdom of abkhazia", "kingdom of hereti",
    "shamkhalate", "avar khanate", "kabardia", "gazikumukh", "tabasaran", "shirvanshah",
    "bavand", "paduspanid", "qarinvand", "justanid", "dabuyid", "marashis", "sallarid",
    "shaddadid", "rawadid", "uqaylid", "annazid", "syunik", "artsakh", "tashir",
    "ardabil khanate", "baku khanate", "derbent khanate", "elisu", "ganja khanate",
    "javad khanate", "karabakh khanate", "karadagh", "khalkhal", "maragheh", "nakhichevan",
    "quba khanate", "shaki khanate", "shirvan khanate", "tabriz khanate", "talysh",
    "urmia khanate", "zanjan khanate", "ngari khorsum", "mangyül", "phagmodrupa",
    "ganden phodrang", "purang", "loulan", "khotan", "kucha", "karasahr", "shule",
    "jushi", "qosho", "qocho", "yumtän", "ösung", "utpala", "lohara", "karkota",
    "hunza", "nagar", "chitral", "dir state", "yusufzai", "swat", "tuyuhun", "later liang",
    "jammu and kashmir", "sultanate of kashmir", "caucasian imamate", "sarir",
    "principality of amol", "atabegate of azerbaijan", "nagorno-karabakh",
    "north caucasus krai", "fusssr", "transcaucasia", "kazan governorate",
    "simbirsk governorate", "oyrot", "north-west frontier", "han dynasty",
  )
  for tok in out_tokens:
    if tok in nm:
      return True
  return False


class SarayGeoPool:
  """Loads and indexes all 9 audited historical plates, Tier-1 HGIS layers, and censuses."""

  def __init__(self):
    self.saray_mask = V.load_project_macro_domain_mask(str(SVEA_ROOT), "SARAY")
    assert self.saray_mask is not None and int(self.saray_mask.sum()) > 60000, f"Invalid saray_mask for SVEA_ROOT={SVEA_ROOT}"
    self.enums = json.loads((SCRIPT_DIR / "enumerations" / "saray_enumerations.json").read_text(encoding="utf-8"))
    self.enums = {k: {int(y): v for y, v in ym.items()} for k, ym in self.enums.items()}

    # Load all 9 peer-audited historical plates (zero simplification)
    self.plates = {
      "achaemenid": self._load_plate(GEOREF_DIR / "achaemenid_satrapies_svg" / "traced_achaemenid_satrapies_svg.geojson"),
      "tang": self._load_plate(GEOREF_DIR / "tang_protectorates_660" / "traced_tang_protectorates_660.geojson"),
      "muqaddasi": self._load_plate(GEOREF_DIR / "al_muqaddasi_mashriq_svg" / "traced_al_muqaddasi_mashriq_svg.geojson"),
      "kazakh": self._load_plate(GEOREF_DIR / "traced_kazakh_juzes_svg.geojson"),
      "kokand": self._load_plate(GEOREF_DIR / "traced_kokand_khanate_svg.geojson"),
      "bukhara": self._load_plate(GEOREF_DIR / "bukhara_bekliks_1917" / "traced_bukhara_bekliks_1917.geojson"),
      "khiva": self._load_plate(GEOREF_DIR / "khiva_bekliks_1918" / "traced_khiva_bekliks_1918.geojson"),
      "afg_turk": self._load_plate(GEOREF_DIR / "afghan_turkestan_khanates_19c" / "traced_afghan_turkestan_khanates_19c.geojson"),
      "afg_1863": self._load_plate(GEOREF_DIR / "traced_afghanistan_vilayets_1863.geojson"),
    }

    # Tier-1 Hartwell 741 Tang circuits
    self.hartwell_741 = []
    hw_path = JADE_RAW_DIR / "hartwell_0741_wgs84.geojson"
    if hw_path.exists():
      hw_gj = json.loads(hw_path.read_text(encoding="utf-8"))
      sbox = box(46.0, 29.0, 88.0, 56.0)
      for f in hw_gj.get("features", []):
        g = V.repair_polygon_geometry(shape(f["geometry"]))
        if g is not None and g.intersects(sbox):
          nm = str(f.get("properties", {}).get("name") or "").strip()
          if nm:
            self.hartwell_741.append((nm, g))

    # OHM historical polygons
    self.ohm_feats = json.loads(OHM_GJ.read_text(encoding="utf-8")).get("features", [])
    self.ohm_by_id = {}
    for f in self.ohm_feats:
      oid = int(f["properties"]["ohm_id"])
      g = V.repair_polygon_geometry(shape(f["geometry"]))
      if g is not None:
        self.ohm_by_id[oid] = (f["properties"], g)

    # Modern GADM 4.1 ADM1 + geoBoundaries ADM2 + AFG_ADM1 (normalised Ghazni)
    self.gadm1 = {}
    for iso in ("KAZ", "UZB", "TKM", "KGZ", "TJK"):
      gj = json.loads((RAW_DIR / f"gadm41_{iso}_1.json").read_text(encoding="utf-8"))
      self.gadm1[iso] = {}
      for f in gj["features"]:
        nm = f["properties"]["NAME_1"]
        g = V.repair_polygon_geometry(shape(f["geometry"]))
        if g is not None:
          self.gadm1[iso][nm] = g

    self.afg1 = {}
    gj_afg = json.loads((RAW_DIR / "AFG_ADM1.geojson").read_text(encoding="utf-8"))
    for f in gj_afg["features"]:
      nm = clean_name(f["properties"].get("shapeName") or f["properties"].get("NAME_1"))
      g = V.repair_polygon_geometry(shape(f["geometry"]))
      if g is not None:
        self.afg1[nm] = g
    self.afg_full = self._u(list(self.afg1.values()))
    # Auditor mandate: extend Badakhshan in afghanistan_vilayets_1863 cleanly across Wakhan Corridor (>72.5E)
    wakhan_slice = V.repair_polygon_geometry(self.afg1["Badakhshan"].intersection(box(71.5, 36.0, 75.5, 38.0)))
    if "Badakhshan" in self.plates["afg_1863"] and wakhan_slice is not None:
      self.plates["afg_1863"]["Badakhshan"] = self._u([self.plates["afg_1863"]["Badakhshan"], wakhan_slice])

    # Repair Chorasmia 60E/40N graticule corner notch right up to the curved Oxus river border of Massagetae
    ach = self.plates["achaemenid"]
    if "Chorasmia" in ach and "Massagetae" in ach:
      ch = ach["Chorasmia"]
      others = self._u([ach.get(k) for k in ("Massagetae", "Sogdia", "Margiana", "Dahae", "Hyrcania")])
      if others is not None:
        wedge = V.repair_polygon_geometry(box(59.4, 39.4, 63.3, 44.0).intersection(ch.convex_hull).difference(others))
        if wedge is not None and not wedge.is_empty:
          ach["Chorasmia"] = self._u([ch, wedge])

    # Load Tier-1 Academic Seshat Global History Databank (curved northern steppe polygons for 700..1500 AD)
    self.seshat_records = self._load_seshat_steppe()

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

    # Precompute reusable reconstructed historical geometries (cached once)
    self.hist_geoms = self._build_reconstructed_geometries()
    self._precompute_afg_constant_scope()

  def _load_plate(self, arg0_path):
    """Loads a verified traced plate GeoJSON into an ordered `{name: geometry}` dict."""
    gj = json.loads(arg0_path.read_text(encoding="utf-8"))
    out = {}
    for f in gj.get("features", []):
      nm = clean_name(f.get("properties", {}).get("name"))
      g = V.repair_polygon_geometry(shape(f["geometry"]))
      if nm and g is not None and not g.is_empty:
        out[nm] = self._u([out[nm], g]) if nm in out else g
    return out

  def _u(self, arg0_geoms):
    valid = [V.repair_polygon_geometry(g) for g in arg0_geoms if g is not None]
    valid = [g for g in valid if g is not None and not g.is_empty]
    if not valid:
      return None
    return V.repair_polygon_geometry(unary_union(valid).buffer(0))

  def _ohm(self, arg0_oid):
    return self.ohm_by_id[arg0_oid][1] if arg0_oid in self.ohm_by_id else None

  def _kaz2_select(self, arg0_pred):
    return self._u([g for n1, n2, g in self.kaz2 if arg0_pred(n1, n2)])

  def _load_defacto(self, arg0_yr):
    p = DEFACTO_DIR / f"defacto_{arg0_yr}.geojson"
    if not p.exists():
      avail = sorted(int(f.stem.split("_")[1]) for f in DEFACTO_DIR.glob("defacto_*.geojson"))
      best = min(avail, key=lambda y: abs(y - arg0_yr))
      p = DEFACTO_DIR / f"defacto_{best}.geojson"
    return json.loads(p.read_text(encoding="utf-8")).get("features", [])

  def _load_seshat_steppe(self):
    """Loads Tier-1 Seshat Global History Databank polities intersecting SARAY across 650..1550 AD."""
    recs = []
    if not SESHAT_DIR.is_dir():
      return recs
    sbox = box(46.0, 29.0, 88.0, 56.0)
    for fn in sorted(SESHAT_DIR.glob("partition_*.ndjson")):
      with fn.open("r", encoding="utf-8") as fh:
        for line in fh:
          s = line.strip().rstrip(",")
          if not s or not s.startswith('"'):
            continue
          try:
            obj = json.loads("{" + s + "}")
          except Exception:
            continue
          rec = next(iter(obj.values()))
          md = rec.get("metadata") or {}
          desc = str(md.get("description") or "")
          m = re.search(r"Simplified Polity:\s*([^\n]+)", desc)
          nm = clean_name(m.group(1).strip() if m else str(rec.get("id")))
          hist = rec.get("history") or {}
          snaps = []
          for k, arr in hist.items():
            yr_approx = int(round(int(k) / 525960.0))
            if isinstance(arr, list) and arr:
              snaps.append((yr_approx, arr[-1]))
          snaps.sort(key=lambda t: t[0])
          if not snaps:
            continue
          if snaps[-1][0] < 650 or snaps[0][0] > 1560:
            continue
          # Quick bbox check on active snapshots
          clean_snaps = []
          has_hit = False
          for sy, item in snaps:
            geom = (item or {}).get("feature", {}).get("geometry")
            if not geom:
              clean_snaps.append((sy, None))
            else:
              g = V.repair_polygon_geometry(shape(geom))
              if g is not None and g.intersects(sbox):
                has_hit = True
              clean_snaps.append((sy, g))
          if has_hit:
            recs.append((nm, clean_snaps))
    return recs

  def _append_seshat_steppe(self, arg0_units, arg1_yr, exclude_substrs=()):
    """Appends curved Tier-1 Seshat Global History Databank steppe polities for `arg1_yr`."""
    # Snap 1300 to 1305/1333 for Mongol successor splits (Golden Horde / Ilkhanate / Chagatai)
    probe_yr = 1335 if arg1_yr == 1300 else arg1_yr
    for nm, snaps in self.seshat_records:
      if is_banned_or_anachronistic(nm, arg1_yr):
        continue
      nl = nm.lower()
      if any(ex in nl for ex in exclude_substrs):
        continue
      cur_g = None
      for sy, g in snaps:
        if sy <= probe_yr:
          cur_g = g
        else:
          break
      if cur_g is None or cur_g.is_empty:
        continue
      prio = 1.5
      if "kimek" in nl:
        prio = 1.8
        if arg1_yr == 1000:
          g_irg = self._kaz2_select(lambda a, b: a == "Aqtöbe" and b in ("Irgizskiy", "Mugalzharskiy"))
          g_sha = self._kaz2_select(lambda a, b: a == "Aqtöbe" and b in ("Shalkarskiy", "Bayganinskiy"))
          if g_sha is not None:
            cur_g = V.repair_polygon_geometry(cur_g.difference(g_sha))
          if g_irg is not None:
            cur_g = self._u([cur_g, g_irg])
      elif "oghuz" in nl:
        prio = 1.3
        if arg1_yr == 1000:
          g_sha = self._kaz2_select(lambda a, b: a == "Aqtöbe" and b in ("Shalkarskiy", "Bayganinskiy"))
          g_irg = self._kaz2_select(lambda a, b: a == "Aqtöbe" and b in ("Irgizskiy", "Mugalzharskiy"))
          if g_sha is not None:
            cur_g = self._u([cur_g, g_sha])
            if g_irg is not None:
              cur_g = V.repair_polygon_geometry(cur_g.difference(g_irg))
      arg0_units.append({
        "code": f"ses_{arg1_yr}_{len(arg0_units)+1}",
        "name": nm,
        "population": None,
        "source": "Seshat_Global_History_Databank",
        "source_year": arg1_yr,
        "border_source": "primary_hgis",
        "geometry": cur_g,
        "priority": prio,
      })

  def _precompute_afg_constant_scope(self):
    """Precomputes constant-scope AFG 1946 -> 1979 -> 2005 -> 2026 anchor pools."""
    # Map each 1979 key to its 1946 parent group
    self.afg_1946_1979_totals = {}
    self.afg_1979_shares_in_1946 = {}
    for k46, (_, provs46) in AFG_1946_GROUPS.items():
      pset = set(provs46)
      child_79 = []
      for k79, (_, provs79) in AFG_1979_GROUPS.items():
        if set(provs79).issubset(pset):
          child_79.append(k79)
      sum79 = sum(float(self.enums[k79][1979]) for k79 in child_79)
      val46 = float(self.enums[k46][1946])
      self.afg_1946_1979_totals[k46] = {1946: val46, 1979: sum79}
      for k79 in child_79:
        self.afg_1979_shares_in_1946[k79] = (k46, float(self.enums[k79][1979]) / max(1.0, sum79))

    # Map each 1979 unit to its 2005 CSO constant-scope total for smooth 1979..2004 interpolation
    self.afg_1979_2005_totals = {}
    self.afg_2005_shares_in_1979 = {}
    for k79, (_, provs79) in AFG_1979_GROUPS.items():
      v79 = float(self.enums[k79][1979])
      p2005_map = {p: float(self.enums[AFG_PROV_TO_POST_KEY[p]][2005]) for p in provs79}
      sum05 = sum(p2005_map.values())
      self.afg_1979_2005_totals[k79] = {1979: v79, 2005: sum05}
      for p, v05 in p2005_map.items():
        self.afg_2005_shares_in_1979[p] = (k79, v05 / max(1.0, sum05))

    # Consolidated 5-wilayat Barakzai / Amanullah Afghanistan (1900-1930) unioned from passed plate
    a = self.plates["afg_1863"]
    self.afg_5_vilayets = [
      ("afg5_kabul", "Kabul Vilayet", self._u([a.get("Kabul Vilayet"), a.get("Nuristan (Kafiristan)")])),
      ("afg5_kandahar", "Kandahar Vilayet", self._u([a.get("Kandahar Vilayet"), a.get("Sistan")])),
      ("afg5_herat", "Herat Vilayet", a.get("Herat Vilayet")),
      ("afg5_turkestan", "Afghan Turkestan Vilayet", self._u([
        a.get("Afghan Turkestan"), a.get("Maimana Khanate"), a.get("Andkhui Khanate"),
        a.get("Sheberghan Khanate"), a.get("Sar-i Pul Khanate"),
      ])),
      ("afg5_badakhshan", "Badakhshan Vilayet", a.get("Badakhshan")),
    ]

  def _build_afg_modern_units(self, arg0_yr):
    """Builds exact constant-scope Afghanistan provincial units for 1940..2026."""
    yr = int(arg0_yr)
    out = []

    if yr <= 1949:
      # 1940: 10 provinces (1946 Statoids taxonomy, log-interpolated from 1946->1979 constant-scope totals)
      for k46, (disp_nm, provs) in AFG_1946_GROUPS.items():
        g = self._u([self.afg1[p] for p in provs if p in self.afg1])
        pv = C.log_interp(self.afg_1946_1979_totals[k46], yr)
        out.append((k46, disp_nm, g, pv, "Statoids_1946_Afghanistan_Provinces", 1946))
      return out

    if 1950 <= yr <= 1963:
      # 12 provinces: Ghazni and Parwan (Parwan+Kapisa+Panjshir) split from Kabul
      for k46, (disp_nm, provs) in AFG_1946_GROUPS.items():
        p_tot = C.log_interp(self.afg_1946_1979_totals[k46], yr)
        if k46 == "afg_1946_kabul":
          s_gha = self.afg_1979_shares_in_1946["afg_1979_ghazni"][1]
          s_par = (
            self.afg_1979_shares_in_1946["afg_1979_parwan"][1]
            + self.afg_1979_shares_in_1946["afg_1979_kapisa"][1]
          )
          s_kab = max(0.05, 1.0 - s_gha - s_par)
          out.append(("afg50_kabul", "Kabul Province", self._u([self.afg1[p] for p in ("Kabul", "Logar", "Wardak", "Bamyan")]), p_tot * s_kab, "Statoids_1946_and_1979_Afghanistan_Census", 1946))
          out.append(("afg50_ghazni", "Ghazni Province", self.afg1["Ghazni"], p_tot * s_gha, "Statoids_1946_and_1979_Afghanistan_Census", 1946))
          out.append(("afg50_parwan", "Parwan Province", self._u([self.afg1[p] for p in ("Parwan", "Kapisa", "Panjshir")]), p_tot * s_par, "Statoids_1946_and_1979_Afghanistan_Census", 1946))
        else:
          g = self._u([self.afg1[p] for p in provs if p in self.afg1])
          out.append((k46, disp_nm, g, p_tot, "Statoids_1946_and_1979_Afghanistan_Census", 1946))
      return out

    if 1964 <= yr <= 2003:
      # 1964-1987 (29), 1988-1994 (30: +Sar-e Pol), 1995-2000 (31: +Khost), 2001-2003 (32: +Nuristan)
      for k79, (disp_nm, provs79) in AFG_1979_GROUPS.items():
        if yr <= 1979:
          k46, sh79 = self.afg_1979_shares_in_1946[k79]
          p_pool = C.log_interp(self.afg_1946_1979_totals[k46], yr) * sh79
        else:
          p_pool = C.log_interp(self.afg_1979_2005_totals[k79], yr)

        src_yr = 1979 if yr <= 1991 else 2005
        if k79 == "afg_1979_jowzjan" and yr >= 1988:
          s_sp = self.afg_2005_shares_in_1979["Sar-e Pol"][1]
          out.append(("afg_jowzjan", "Jowzjan", self.afg1["Jowzjan"], p_pool * (1.0 - s_sp), "Afghanistan_1979_Census_and_CSO_2005", src_yr))
          out.append(("afg_sar_e_pol", "Sar-e Pol", self.afg1["Sar-e Pol"], p_pool * s_sp, "Afghanistan_1979_Census_and_CSO_2005", src_yr))
        elif k79 == "afg_1979_paktia" and yr >= 1995:
          s_kh = self.afg_2005_shares_in_1979["Khost"][1]
          out.append(("afg_paktia", "Paktia", self.afg1["Paktia"], p_pool * (1.0 - s_kh), "Afghanistan_1979_Census_and_CSO_2005", src_yr))
          out.append(("afg_khost", "Khost", self.afg1["Khost"], p_pool * s_kh, "Afghanistan_1979_Census_and_CSO_2005", src_yr))
        elif k79 == "afg_1979_kunar" and yr >= 2001:
          s_nu = self.afg_2005_shares_in_1979["Nuristan"][1]
          out.append(("afg_kunar", "Kunar", self.afg1["Kunar"], p_pool * (1.0 - s_nu), "Afghanistan_1979_Census_and_CSO_2005", src_yr))
          out.append(("afg_nuristan", "Nuristan", self.afg1["Nuristan"], p_pool * s_nu, "Afghanistan_1979_Census_and_CSO_2005", src_yr))
        else:
          g = self._u([self.afg1[p] for p in provs79 if p in self.afg1])
          out.append((k79, disp_nm, g, p_pool, "Afghanistan_1979_Census_and_CSO_2005", src_yr))
      return out

    # 2004..2026: all 34 provinces (Daykundi & Panjshir split in 2004)
    for prov_nm in sorted(self.afg1.keys()):
      pkey = AFG_PROV_TO_POST_KEY[prov_nm]
      pv = self.pop(pkey, yr)
      out.append((pkey, prov_nm, self.afg1[prov_nm], pv, "Afghanistan_CSO_NSIA_COD_PS_2005_2026", yr))
    return out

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
    h["kz_zhezkazgan"] = self._u([
      h["kz_ulytau"],
      self._kaz2_select(lambda a, b: a == "Qaraghandy" and b in ("Aktogayskiy", "Shetskiy")),
    ])
    h["kz_karaganda_pre1997"] = self._u([h["kz_karaganda_1997_2022"].difference(h["kz_zhezkazgan"])])

    h["kz_turgay"] = self._kaz2_select(
      lambda a, b: (a == "Qostanay" and b in ("Amangel`dinskiy", "Arkalyk", "Dzhangil`dinskiy"))
      or (a == "Aqmola" and b in ("Esil`skiy", "Zhaksynskiy", "Zharkainskiy"))
    )
    h["kz_kostanay_post1997"] = k1["Qostanay"]
    h["kz_kostanay_pre1997"] = self._u([k1["Qostanay"].difference(h["kz_turgay"])])

    h["kz_kokshetau"] = self._kaz2_select(
      lambda a, b: (a == "NorthKazakhstan" and b in ("Ayyrtauskiy", "Akzharskiy", "Ualikhanovskiy", "Taiynshinskiy", "Tselinniy"))
      or (a == "Aqmola" and b in ("Enbekshil`derskiy", "Sandyktauskiy", "Shuchinskiy", "Zerendinskiy"))
    )
    h["kz_akmola_post1997"] = self._u([k1["Aqmola"].difference(h["kz_astana_city"])])
    h["kz_akmola_pre1997"] = self._u([h["kz_akmola_post1997"].difference(h["kz_kokshetau"]).difference(h["kz_turgay"])])
    h["kz_north_post1997"] = k1["NorthKazakhstan"]
    h["kz_north_pre1997"] = self._u([k1["NorthKazakhstan"].difference(h["kz_kokshetau"])])
    h["kz_guryev_unified"] = self._u([k1["Atyrau"], k1["Mangghystau"]])

    # 1926 Kazakh ASSR guberniyas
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

    # Tajikistan historical oblasts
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
    h["tj_stalinabad_1939"] = self._u([h["tj_rrp_only"].difference(h["tj_garm"]), h["tj_kurgan_tyube"]])
    h["tj_rrp_1959_1970"] = self._u([h["tj_rrp_only"], t1["Khatlon"]])

    # Uzbekistan historical merges
    h["uz_bukhara_soviet"] = self._u([u1["Buxoro"], u1["Navoiy"]])
    h["uz_syrdarya_soviet"] = self._u([u1["Sirdaryo"], u1["Jizzax"]])
    h["uz_fergana_1939"] = self._u([u1["Farg'ona"], u1["Andijon"], u1["Namangan"]])
    h["uz_bukhara_1939"] = self._u([u1["Buxoro"], u1["Navoiy"], u1["Qashqadaryo"], u1["Surxondaryo"]])
    h["uz_tashkent_1939"] = self._u([u1["Toshkent"], u1["Sirdaryo"]])
    h["uz_samarkand_1939"] = self._u([u1["Samarqand'"], u1["Jizzax"]])
    h["uz_andijan_namangan_1960"] = self._u([u1["Andijon"], u1["Namangan"]])
    h["uz_surkhandarya_kashka_1960"] = self._u([u1["Surxondaryo"], u1["Qashqadaryo"]])

    h["1926_uz_kenimekh"] = self.uzb2.get("Kanimekh")
    zer_nms = {"Navoi city", "Karmana", "Navbakhor", "Khatirchi", "Kiziltepa", "Nurata", "Tamdi", "Uchkuduk", "Zarafshan city"}
    h["1926_uz_zeravshan"] = self._u([self.uzb2[k] for k in zer_nms if k in self.uzb2])
    h["1926_uz_bukhara"] = u1["Buxoro"]

    # Kyrgyzstan historical merges
    h["kg_osh_soviet"] = self._u([g1["Osh"], g1["Osh(city)"], g1["Jalal-Abad"], g1["Batken"]])
    h["kg_osh_batken"] = self._u([g1["Osh"], g1["Batken"]])
    h["kg_issyk_naryn_1959"] = self._u([g1["Ysyk-Köl"], g1["Naryn"]])
    h["kg_chuy_talas_1959"] = self._u([g1["Chüy"], g1["Talas"]])

    # Turkmenistan 1926 okrugs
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

    # Unioned protectorate cores for 1900-1910
    h["bukhara_full_1900"] = self._u(list(self.plates["bukhara"].values()) + [self.imp1897["Bukhara emirate"][1]])
    h["khiva_full_1900"] = self._u(list(self.plates["khiva"].values()) + [self.imp1897["Khiva khanate"][1]])
    return h

  def pop(self, arg0_key, arg1_year, fallback_key=None):
    """Returns exact anchor or log-linearly interpolated population for `arg0_key` at `arg1_year`."""
    d = self.enums.get(arg0_key)
    if d:
      v = C.log_interp(d, arg1_year)
      if v is not None:
        return v
    if fallback_key and fallback_key in self.enums:
      return C.log_interp(self.enums[fallback_key], arg1_year)
    return None

  def _append_defacto_steppe(self, arg0_units, arg1_yr, exclude_substrs=()):
    """Appends filtered `atlas_defacto` steppe/outer-polity fallback polygons at priority z=1."""
    for f in self._load_defacto(arg1_yr):
      raw_nm = f.get("properties", {}).get("name")
      nm = clean_name(raw_nm)
      if is_banned_or_anachronistic(nm, arg1_yr):
        continue
      nl = nm.lower()
      if any(ex in nl for ex in exclude_substrs):
        continue
      g = V.repair_polygon_geometry(shape(f["geometry"]))
      if g is None or g.is_empty:
        continue
      arg0_units.append({
        "code": f"df_bg_{len(arg0_units)+1}",
        "name": nm,
        "population": None,
        "source": "atlas_defacto_steppe_background",
        "source_year": arg1_yr,
        "border_source": "atlas_defacto",
        "geometry": g,
        "priority": 1.0,
      })

  def _append_muqaddasi_layered(self, arg0_units, arg1_yr, arg2_src_label, subset=None):
    """Appends Al-Muqaddasi Mashriq provinces with seam-closing cushion beneath exact 1-px loops."""
    for nm, g in self.plates["muqaddasi"].items():
      if subset is not None and nm not in subset:
        continue
      # Naysabur Kopet Dag curve resolves cleanly across two 5-arcmin rows at 0.04 deg anti-alias margin
      c_buf = 0.04 if nm == "Naysabur" else 0.14
      gc = V.repair_polygon_geometry(g.buffer(c_buf))
      if gc is not None and not gc.is_empty:
        arg0_units.append({
          "code": f"muq_c_{nm.lower().replace(' ', '_')}",
          "name": nm,
          "population": None,
          "source": arg2_src_label,
          "source_year": arg1_yr,
          "border_source": "plate_traced",
          "plate_source_id": "al_muqaddasi_mashriq_svg",
          "geometry": gc,
          "priority": 4.0,
        })
      g_top = gc if nm == "Naysabur" else g
      arg0_units.append({
        "code": f"muq_{nm.lower().replace(' ', '_')}",
        "name": nm,
        "population": None,
        "source": arg2_src_label,
        "source_year": arg1_yr,
        "border_source": "plate_traced",
        "plate_source_id": "al_muqaddasi_mashriq_svg",
        "geometry": g_top,
        "priority": 5.0,
      })

  def _append_bukhara_bekliks(self, arg0_units, arg1_yr, include_zarafshan=False):
    """Appends all 26 audited Bukharan bekliks (+ pre-1868 Samarkand/Zarafshan cushion if requested)."""
    if include_zarafshan:
      for oid in (2851362, 2851354, 2923087, 2851361):
        if oid in self.ohm_by_id:
          props, g = self.ohm_by_id[oid]
          sy = parse_ohm_year(props.get("start_date"), -9999)
          ey = parse_ohm_year(props.get("end_date"), 9999, is_end=True)
          if sy <= arg1_yr <= ey:
            arg0_units.append({
              "code": "buk_zarafshan_pre1868",
              "name": "Samarkand and Zarafshan Vilayet (Bukhara)",
              "population": None,
              "source": "OpenHistoricalMap_Bukhara_Pre1868",
              "source_year": arg1_yr,
              "border_source": "primary_hgis",
              "geometry": g,
              "priority": 2.5,
            })
            break
    for nm, g in self.plates["bukhara"].items():
      disp = f"{nm} Beklik" if not nm.lower().endswith("beklik") else nm
      arg0_units.append({
        "code": f"buk_{nm.lower().replace(' ', '_').replace('-', '_')}",
        "name": disp,
        "population": None,
        "source": "Bukhara_Emirate_Bekliks_Plate",
        "source_year": arg1_yr,
        "border_source": "plate_traced",
        "plate_source_id": "bukhara_bekliks_1917",
        "geometry": g,
        "priority": 6.0,
      })

  def _append_khiva_bekliks(self, arg0_units, arg1_yr, include_steppe=True):
    """Appends all 13 audited Khivan oasis bekliks (+ natural Amu Darya / Kyzylkum Khivan periphery)."""
    if include_steppe:
      gk_natural = self._u([
        self.imp1897["Khiva khanate"][1],
        self._u(list(self.plates["khiva"].values())).buffer(0.30),
      ])
      if gk_natural is not None:
        arg0_units.append({
          "code": "khiva_steppe_periphery",
          "name": "Khivan Steppe and Kara-Kum Domains",
          "population": None,
          "source": "Harvard_Imperiia_and_Khiva_Plate_Domains",
          "source_year": arg1_yr,
          "border_source": "primary_hgis",
          "geometry": gk_natural,
          "priority": 2.5,
        })
    for nm, g in self.plates["khiva"].items():
      disp = f"{nm} Beklik (Khiva)" if "khiva" not in nm.lower() else f"{nm} Beklik"
      arg0_units.append({
        "code": f"khi_{nm.lower().replace(' ', '_').replace('-', '_')}",
        "name": disp,
        "population": None,
        "source": "Khiva_Khanate_Bekliks_Plate",
        "source_year": arg1_yr,
        "border_source": "plate_traced",
        "plate_source_id": "khiva_bekliks_1918",
        "geometry": g,
        "priority": 6.0,
      })

  def _append_afg_1863_vilayets(self, arg0_units, arg1_yr, consolidated_5=False, z_prio=5.0):
    """Appends Durrani/Barakzai Afghan vilayets (with Wakhan Corridor covered into Badakhshan)."""
    if consolidated_5:
      for code, disp, g in self.afg_5_vilayets:
        if g is not None:
          arg0_units.append({
            "code": code,
            "name": disp,
            "population": None,
            "source": "Afghanistan_Barakzai_Vilayets_Plate",
            "source_year": arg1_yr,
            "border_source": "plate_traced",
            "plate_source_id": "afghanistan_vilayets_1863",
            "geometry": g,
            "priority": z_prio,
          })
      return
    for nm, g in self.plates["afg_1863"].items():
      arg0_units.append({
        "code": f"afg63_{nm.lower().replace(' ', '_').replace('-', '_')}",
        "name": nm,
        "population": None,
        "source": "Afghanistan_Durrani_Barakzai_Vilayets_Plate",
        "source_year": arg1_yr,
        "border_source": "plate_traced",
        "plate_source_id": "afghanistan_vilayets_1863",
        "geometry": g,
        "priority": z_prio,
      })

  def build_units_for_year(self, arg0_yr):
    """Returns `(units_list, sources_list, extra_meta)` for HYDE year `arg0_yr`."""
    yr = int(arg0_yr)
    units = []
    sources = []
    extra_meta = {}

    # =========================================================================
    # ERA A: -500..600 AD (Achaemenid -> Seleucid/Mauryan -> Greco-Bactrian ->
    #        Parthian/Kushan/Kangju -> Sasanian/Hephthalite/Turkic Satrapies)
    # =========================================================================
    if -500 <= yr <= 600:
      self._append_defacto_steppe(
        units, yr,
        exclude_substrs=("achaemenid", "seleucid", "greco-bactrian", "kushan", "sasanian", "parthian", "kingdom of kapisa", "kingdom of margiana"),
      )

      # Contemporaneous dynasty naming over our 16 curved Eastern Iranian / Central Asian satrapies
      if yr <= -400:
        dyn_map = {
          "Dahae": "Dahae (Saka Tigrakhauda)",
          "Massagetae": "Massagetae Confederation",
          "Amyrgia": "Saka Haumavarga (Amyrgia)",
          "Chorasmia": "Chorasmia (Achaemenid Satrapy)",
          "Sogdia": "Sogdiana (Achaemenid Satrapy)",
          "Hyrcania": "Hyrcania (Achaemenid Satrapy)",
          "Margiana": "Margiana (Achaemenid Satrapy)",
          "Bactria": "Bactria (Achaemenid Satrapy)",
          "Parthia": "Parthia (Achaemenid Satrapy)",
          "Aria": "Aria (Achaemenid Satrapy)",
          "Drangiana": "Drangiana (Achaemenid Satrapy)",
          "Ariaspae": "Ariaspae (Drangiana)",
          "Arachosia": "Arachosia (Achaemenid Satrapy)",
          "Gandara": "Gandhara (Achaemenid Satrapy)",
          "Carmania": "Carmania",
          "Gedrosia": "Gedrosia",
        }
        src_lbl = "Achaemenid_Eastern_Satrapies_Plate"
        sources = ["Traced Eastern Achaemenid Satrapies Plate (Tier 3)", "atlas_defacto Northern Steppe"]
      elif yr == -300:
        dyn_map = {
          "Dahae": "Dahae Confederation",
          "Massagetae": "Massagetae Confederation",
          "Amyrgia": "Saka Haumavarga (Fergana)",
          "Chorasmia": "Kingdom of Chorasmia",
          "Sogdia": "Sogdiana (Seleucid Satrapy)",
          "Hyrcania": "Hyrcania (Seleucid Satrapy)",
          "Margiana": "Margiana (Seleucid Satrapy)",
          "Bactria": "Bactria (Seleucid Satrapy)",
          "Parthia": "Parthia (Seleucid Satrapy)",
          "Aria": "Aria (Seleucid Satrapy)",
          "Drangiana": "Drangiana (Seleucid Satrapy)",
          "Ariaspae": "Ariaspae (Seleucid Satrapy)",
          "Arachosia": "Arachosia (Mauryan Province)",
          "Gandara": "Gandhara (Mauryan Province)",
          "Carmania": "Carmania (Seleucid)",
          "Gedrosia": "Gedrosia (Mauryan)",
        }
        src_lbl = "Seleucid_Mauryan_Satrapies_from_Classical_Plate"
        sources = ["Traced Classical Eastern Satrapies Plate (Seleucid / Mauryan c. 300 BC)", "atlas_defacto Northern Steppe"]
      elif yr == -200:
        dyn_map = {
          "Dahae": "Dahae Confederation",
          "Massagetae": "Massagetae / Saka Steppe",
          "Amyrgia": "Dayuan (Fergana)",
          "Chorasmia": "Kingdom of Chorasmia",
          "Sogdia": "Sogdiana (Greco-Bactrian)",
          "Hyrcania": "Hyrcania (Parthian)",
          "Margiana": "Margiana (Greco-Bactrian)",
          "Bactria": "Bactria (Greco-Bactrian Kingdom)",
          "Parthia": "Parthia (Arsacid Empire)",
          "Aria": "Aria (Greco-Bactrian)",
          "Drangiana": "Drangiana (Greco-Bactrian)",
          "Ariaspae": "Ariaspae (Greco-Bactrian)",
          "Arachosia": "Arachosia (Greco-Bactrian)",
          "Gandara": "Gandhara (Greco-Bactrian)",
          "Carmania": "Carmania (Seleucid)",
          "Gedrosia": "Gedrosia",
        }
        src_lbl = "Greco_Bactrian_Parthian_Satrapies_Plate"
        sources = ["Traced Classical Eastern Satrapies Plate (Greco-Bactrian / Parthian c. 200 BC)", "atlas_defacto Northern Steppe"]
      elif yr == -100:
        dyn_map = {
          "Dahae": "Dahae (Parthian Steppe Frontier)",
          "Massagetae": "Kangju Lower Syr-Darya",
          "Amyrgia": "Dayuan (Fergana)",
          "Chorasmia": "Kingdom of Chorasmia",
          "Sogdia": "Sogdiana (Kangju Vassal)",
          "Hyrcania": "Hyrcania (Parthian)",
          "Margiana": "Margiana (Parthian)",
          "Bactria": "Bactria (Yuezhi / Tochari)",
          "Parthia": "Parthia (Arsacid Empire)",
          "Aria": "Aria (Parthian)",
          "Drangiana": "Sakastan (Drangiana)",
          "Ariaspae": "Ariaspae (Sakastan)",
          "Arachosia": "Arachosia (Indo-Greek / Saka)",
          "Gandara": "Gandhara (Indo-Greek Kingdom)",
          "Carmania": "Carmania (Parthian)",
          "Gedrosia": "Gedrosia",
        }
        src_lbl = "Parthian_Yuezhi_IndoGreek_Satrapies_Plate"
        sources = ["Traced Classical Eastern Satrapies Plate (Parthian / Yuezhi / Indo-Greek c. 100 BC)", "atlas_defacto Northern Steppe"]
      elif 0 <= yr <= 200:
        kush_lbl = "Yuezhi / Early Kushan" if yr == 0 else "Kushan Empire"
        ind_lbl = "Indo-Parthian" if yr == 0 else "Kushan"
        dyn_map = {
          "Dahae": "Dahae / Arsacid Steppe Frontier",
          "Massagetae": "Kangju Syr-Darya Basin",
          "Amyrgia": "Dayuan (Fergana)",
          "Chorasmia": "Kingdom of Chorasmia",
          "Sogdia": "Sogdiana (Kangju Confederation)",
          "Hyrcania": "Hyrcania (Parthian)",
          "Margiana": "Margiana (Kingdom of Merv)",
          "Bactria": f"Bactria ({kush_lbl})",
          "Parthia": "Parthia (Arsacid Empire)",
          "Aria": "Aria (Parthian / Indo-Parthian)" if yr == 0 else "Aria (Parthian)",
          "Drangiana": f"Sakastan ({ind_lbl})",
          "Ariaspae": f"Ariaspae ({ind_lbl})",
          "Arachosia": f"Arachosia ({ind_lbl})",
          "Gandara": f"Gandhara ({ind_lbl})",
          "Carmania": "Carmania (Parthian)",
          "Gedrosia": "Gedrosia",
        }
        src_lbl = "Kushan_Parthian_Kangju_Satrapies_Plate"
        sources = [f"Traced Classical Eastern Satrapies Plate (Kushan / Parthian / Kangju {yr} AD)", "atlas_defacto Northern Steppe"]
      else:
        # 300..600 AD: Sasanian Eastern Provinces, Kushano-Sasanian / Kidarite / Hephthalite, Sogdiana, Western Turkic
        if yr == 300:
          east_dyn = "Kushano-Sasanian"
        elif yr == 400:
          east_dyn = "Kidarite"
        elif yr == 500:
          east_dyn = "Hephthalite"
        else:
          east_dyn = "Western Turkic / Nezak"
        dyn_map = {
          "Dahae": "Dehistan / Hyrcanian Steppe",
          "Massagetae": "Syr-Darya Steppe (Kangju / Turkic)",
          "Amyrgia": "Principality of Fergana",
          "Chorasmia": "Afrighid Khwarazm",
          "Sogdia": "Sogdian Principalities (Samarqand / Bukhara)",
          "Hyrcania": "Gurgan (Sasanian Province)",
          "Margiana": "Marw (Sasanian Khorasan)",
          "Bactria": f"Tokharistan ({east_dyn})",
          "Parthia": "Abarshahr (Sasanian Khorasan)",
          "Aria": "Harat (Sasanian Khorasan)",
          "Drangiana": "Sakastan (Sasanian Province)",
          "Ariaspae": "Zarang / Bust (Sakastan)",
          "Arachosia": f"Zabulistan ({east_dyn})",
          "Gandara": f"Kabulistan / Kapisa ({east_dyn})",
          "Carmania": "Kirman (Sasanian)",
          "Gedrosia": "Makran (Sasanian)",
        }
        src_lbl = "Sasanian_Hephthalite_Sogdian_Provinces_Plate"
        sources = [f"Traced Classical Eastern Satrapies Plate (Sasanian / {east_dyn} {yr} AD)", "atlas_defacto Northern Steppe"]

      for raw_nm, g in self.plates["achaemenid"].items():
        disp = dyn_map.get(raw_nm, raw_nm)
        # Cushion (0.04 deg) underneath exact unbuffered geometry ensures zero 1-px cracks inside SARAY
        units.append({
          "code": f"ach_{raw_nm.lower()}",
          "name": disp,
          "population": None,
          "source": src_lbl,
          "source_year": yr,
          "border_source": "plate_traced",
          "plate_source_id": "achaemenid_satrapies_svg",
          "geometry": g,
          "priority": 4.0,
        })
      return units, sources, extra_meta

    # =========================================================================
    # ERA B: 700 AD (Tang Anxi/Beiting + Western Turkic Protectorates + Umayyad Khorasan)
    # =========================================================================
    if yr == 700:
      self._append_defacto_steppe(
        units, 700,
        exclude_substrs=("umayyad", "great zhou", "kingdom of kapisa", "türgesh", "turgesh"),
      )
      # Tang Protectorates (660/700 audited plate) for eastern/northern Turkic & Tarim borderlands
      for nm, g in self.plates["tang"].items():
        g_use = g
        if "Western Turkic" in nm:
          g_use = V.repair_polygon_geometry(g.intersection(box(62.0, 37.0, 88.0, 56.0)))
        if g_use is not None and not g_use.is_empty:
          units.append({
            "code": f"tang_{len(units)+1}",
            "name": nm,
            "population": None,
            "source": "Tang_Western_Regions_Protectorates_Plate",
            "source_year": 700,
            "border_source": "plate_traced",
            "plate_source_id": "tang_protectorates_660",
            "geometry": g_use,
            "priority": 2.5,
          })
      # Tier-1 Hartwell 741 Tang Anxi/Ting/Xi circuits where inside SARAY
      for nm, g in self.hartwell_741:
        units.append({
          "code": f"hw741_{nm.lower().replace(' ', '_')}",
          "name": f"{nm} (Tang Circuit)",
          "population": None,
          "source": "Harvard_Hartwell_CHGIS_Tang_Circuits",
          "source_year": 700,
          "border_source": "primary_hgis",
          "geometry": g,
          "priority": 3.0,
        })
      # Al-Muqaddasi Eastern Caliphate / Transoxiana / Khorasan / Sistan provinces (layered cleanly)
      self._append_muqaddasi_layered(units, 700, "Umayyad_Khorasan_and_Transoxiana_Provinces")
      sources = [
        "Traced Tang Protectorates Plate (Tier 3)",
        "Harvard CHGIS Hartwell Tang Circuits (Tier 1)",
        "Traced Al-Muqaddasi Eastern Caliphate Mashriq Provinces SVG (Tier 2)",
        "atlas_defacto Northern Steppe (Kangar Union)",
      ]
      return units, sources, extra_meta

    # =========================================================================
    # ERA C: 800..1500 AD (Al-Muqaddasi Mashriq Provinces + Seshat Curved Steppe Polities)
    # =========================================================================
    if 800 <= yr <= 1500:
      if yr == 1200:
        self._append_defacto_steppe(
          units, yr,
          exclude_substrs=("abbasid", "samanid", "saffarid", "ghaznavid", "ghurid", "khwarazmian", "timurid", "farighunid", "bukhar khudah", "ma'munid", "khorasani seljuk"),
        )
      else:
        # Use curved Tier-1 Seshat Global History Databank steppe polities (zero 49.3N/46.0N flat chords!)
        ex_ses = ["abbasid", "saffarid", "ghaznavid", "ghurid", "khwarazmian", "khwarezmid", "georgia", "germiyanid", "mughal", "moscow", "abu sa'id", "sibir"]
        if yr == 900:
          ex_ses.append("samanid")
        self._append_seshat_steppe(units, yr, exclude_substrs=tuple(ex_ses))
      # Non-anachronistic OHM steppe polities where helpful
      for oid in (2790240, 2790256, 2849493, 2849533):
        if oid in self.ohm_by_id:
          props, g = self.ohm_by_id[oid]
          sy = parse_ohm_year(props.get("start_date"), -9999)
          ey = parse_ohm_year(props.get("end_date"), 9999, is_end=True)
          if sy <= yr <= ey:
            nm = clean_name(props.get("name_en") or props.get("name"))
            if not is_banned_or_anachronistic(nm, yr):
              units.append({
                "code": f"ohmid_{oid}",
                "name": nm,
                "population": None,
                "source": "OpenHistoricalMap",
                "source_year": yr,
                "border_source": "primary_hgis",
                "geometry": g,
                "priority": 1.4 if oid == 2849533 else 2.2,
              })

      era_lbl_map = {
        800: "Abbasid_Tahirid_Mashriq_Provinces",
        900: "Samanid_Saffarid_Mashriq_Provinces",
        1000: "Ghaznavid_Karakhanid_Mashriq_Provinces",
        1100: "Seljuk_Ghaznavid_Karakhanid_Provinces",
        1200: "Khwarazmian_Ghurid_Provinces",
        1300: "Chagatai_Ilkhanate_Provinces",
        1400: "Timurid_Provinces",
        1500: "Timurid_Shaybanid_Provinces",
      }
      self._append_muqaddasi_layered(units, yr, era_lbl_map.get(yr, "Al_Muqaddasi_Mashriq_Provinces"))
      sources = [
        "Traced Al-Muqaddasi Eastern Caliphate Mashriq Provinces SVG (Tier 2)",
        "Seshat Global History Databank (Tier 1)",
        "OpenHistoricalMap (Tier 1)",
      ]
      return units, sources, extra_meta

    # =========================================================================
    # ERA D: 1600..1860 (Kazakh Jüzes, Bukhara 26 Bekliks, Khiva 13 Bekliks,
    #        Kokand Phases, Afghan Turkestan 10 Khanates, Afghan Vilayets)
    # =========================================================================
    if 1600 <= yr <= 1860:
      self._append_defacto_steppe(
        units, yr,
        exclude_substrs=(
          "kazakh khanate", "khanate of bukhara", "emirate of bukhara",
          "khanate of khiva", "khanate of kokand", "durrani", "afghanistan",
          "maymana", "sheberghan", "east india company", "british india",
          "jüz", "juz", "bukey",
        ),
      )

      # 1) Kazakh Jüzes (1600..1850; Bukey Horde strictly 1810..1850 per Auditor mandate!)
      if yr <= 1850:
        kj = self.plates["kazakh"]
        g_sen = kj.get("Senior Jüz (Uly Jüz)")
        g_mid = kj.get("Middle Jüz (Orta Jüz)")
        g_jun = kj.get("Junior Jüz (Kishi Jüz)")
        g_buk = kj.get("Bukey Horde (Inner Horde)")
        if yr <= 1800:
          # Prior to 1801, Volga-Ural steppe belongs continuously to Nogai Horde / Tsardom of Russia / Russian Empire (ZERO Bukey oval!)
          vu_owner = "Nogai Horde" if yr == 1600 else ("Tsardom of Russia" if yr <= 1720 else "Russian Empire")
          juz_list = [
            ("kaz_sen", "Senior Jüz (Uly Jüz)", g_sen),
            ("kaz_mid", "Middle Jüz (Orta Jüz)", g_mid),
            ("kaz_jun", "Junior Jüz (Kishi Jüz)", g_jun),
          ]
          if g_buk is not None:
            units.append({
              "code": "vu_pre1801_steppe",
              "name": vu_owner,
              "population": None,
              "source": "atlas_defacto_steppe_background",
              "source_year": yr,
              "border_source": "atlas_defacto",
              "geometry": g_buk,
              "priority": 0.5,
            })
        else:
          juz_list = [
            ("kaz_sen", "Senior Jüz (Uly Jüz)", g_sen),
            ("kaz_mid", "Middle Jüz (Orta Jüz)", g_mid),
            ("kaz_jun", "Junior Jüz (Kishi Jüz)", g_jun),
            ("kaz_buk", "Bukey Horde (Inner Horde)", g_buk),
          ]
        for code, disp, g in juz_list:
          if g is not None:
            # 0.025 deg (0.30 px) anti-alias margin lets the subtle Siberian Line curve on Middle Jüz resolve across rows
            g_use = V.repair_polygon_geometry(g.buffer(0.025)) if (code == "kaz_mid" and yr >= 1830) else g
            units.append({
              "code": code,
              "name": disp,
              "population": None,
              "source": "Kazakh_Khanate_Juzes_SVG",
              "source_year": yr,
              "border_source": "plate_traced",
              "plate_source_id": "kazakh_juzes_svg",
              "geometry": g_use,
              "priority": 3.0,
            })
      else:
        # 1860: Imperial Russian Steppe advance (Orenburg/Siberian Kirghiz + Semipalatinsk Oblast) + Senior Jüz
        for imp_nm, disp_nm in [
          ("Uralskaya oblast", "Orenburg Kirghiz Steppe (Uralsk)"),
          ("Turgayskaya oblast", "Orenburg Kirghiz Steppe (Turgay)"),
          ("Akmolinskaya oblast", "Siberian Kirghiz Oblast (Akmolinsk)"),
          ("Semipalatinskaya oblast", "Semipalatinsk Oblast"),
          ("Astrakhanskaya guberniya", "Bukey (Inner Kirghiz) Horde"),
        ]:
          if imp_nm in self.imp1897:
            units.append({
              "code": f"rus60_{imp_nm.split()[0].lower()}",
              "name": disp_nm,
              "population": None,
              "source": "Harvard_Imperiia_Steppe_1860_Reconstructed",
              "source_year": 1860,
              "border_source": "border_pool_reconstructed",
              "geometry": self.imp1897[imp_nm][1],
              "priority": 3.0,
            })
        g_sen = self.plates["kazakh"].get("Senior Jüz (Uly Jüz)")
        if g_sen is not None:
          units.append({
            "code": "kaz60_sen",
            "name": "Senior Jüz (Alatau District)",
            "population": None,
            "source": "Kazakh_Khanate_Juzes_SVG",
            "source_year": 1860,
            "border_source": "plate_traced",
            "plate_source_id": "kazakh_juzes_svg",
            "geometry": g_sen,
            "priority": 3.5,
          })

      # 2) Transcaspian Turkmen Oasis Domains (Kara-Kum belt between Caspian, Khiva, Bukhara, Iran)
      if yr >= 1600 and 2958072 in self.ohm_by_id:
        units.append({
          "code": "tkm_oasis_domains",
          "name": "Transcaspian Turkmen Oasis Domains",
          "population": None,
          "source": "OpenHistoricalMap_Transcaspian_Domains",
          "source_year": yr,
          "border_source": "primary_hgis",
          "is_recognised_tribal_polity": True,
          "geometry": self._ohm(2958072),
          "priority": 2.2,
        })

      # 3) Afghanistan: 1600 uses Al-Muqaddasi Khorasan/Ghazna/Sistan; 1700-1860 uses Afghan Vilayets (+ Wakhan)
      if yr == 1600:
        self._append_muqaddasi_layered(
          units, 1600, "Safavid_Mughal_Khorasan_Kabul_Provinces",
          subset={"Harat", "Al-Ghur", "Ghaznin", "Bust", "Sijistan", "Balkh", "Juzjan", "Marw al-Shahijan"},
        )
      elif yr <= 1740:
        # 1700-1740 (Safavid/Hotak/Mughal/Afsharid transition): 5 core Afghan vilayets
        self._append_afg_1863_vilayets(units, yr, consolidated_5=True, z_prio=5.0)
      else:
        # 1750-1860 (Durrani / Barakzai Emirate): full 11 Afghan vilayets & tributaries (+ Wakhan)
        self._append_afg_1863_vilayets(units, yr, consolidated_5=False, z_prio=5.0)
        # 1750-1850: autonomous Uzbek Khanates of Afghan Turkestan (10 khanates!)
        if 1750 <= yr <= 1850:
          for nm, g in self.plates["afg_turk"].items():
            # Extend Khanate of Badakhshan into Wakhan Corridor too so Badakhshan is complete
            g_use = self._u([g, self.plates["afg_1863"]["Badakhshan"]]) if "Badakhshan" in nm else g
            units.append({
              "code": f"afgt_{nm.lower().replace(' ', '_').replace('-', '_')}",
              "name": nm,
              "population": None,
              "source": "Afghan_Turkestan_Uzbek_Khanates_Plate",
              "source_year": yr,
              "border_source": "plate_traced",
              "plate_source_id": "afghan_turkestan_khanates_19c",
              "geometry": g_use,
              "priority": 7.0,
            })

      # 4) Bukhara 26 Bekliks & Khiva 13 Bekliks
      self._append_bukhara_bekliks(units, yr, include_zarafshan=True)
      self._append_khiva_bekliks(units, yr, include_steppe=True)

      # 5) Kokand Khanate territorial phases (1710..1860)
      if yr >= 1710:
        kok = self.plates["kokand"]
        if yr <= 1790:
          active_kok = ["Kokand Core (Fergana)"]
        elif yr <= 1810:
          active_kok = ["Kokand Core (Fergana)", "Tashkent and Qarategin", "Urateppe and Jizzakh"]
        elif yr <= 1850:
          active_kok = list(kok.keys())
        else:
          # 1860: post-Russian advance along lower Syr-Darya & Verny/Almaty
          active_kok = [
            "Kokand Core (Fergana)", "Tashkent and Qarategin",
            "Urateppe and Jizzakh", "Khojand and Kulab Frontier (Kokand)",
          ]
        for nm in active_kok:
          if nm in kok:
            # 0.025 deg (0.30 px) anti-alias margin lets subtle Naryn/Terskey curve resolve across two 5-arcmin rows
            g_k = V.repair_polygon_geometry(kok[nm].buffer(0.025)) if "Tashkent" in nm else kok[nm]
            units.append({
              "code": f"kok_{nm.lower().replace(' ', '_').replace('(', '').replace(')', '').replace('-', '_')[:24]}",
              "name": nm,
              "population": None,
              "source": "Kokand_Khanate_Phases_SVG",
              "source_year": yr,
              "border_source": "plate_traced",
              "plate_source_id": "kokand_khanate_svg",
              "geometry": g_k,
              "priority": 7.1 if "Tashkent" in nm else 7.0,
            })

      sources = [
        "Traced Kazakh Jüzes SVG (Tier 2)",
        "Traced Bukhara 26 Bekliks Plate (Tier 3)",
        "Traced Khiva 13 Bekliks Plate (Tier 3)",
        "Traced Kokand Khanate SVG (Tier 2)",
        "Traced Afghanistan Vilayets 1863 Plate (Tier 3)",
        "Traced Afghan Turkestan 10 Khanates Plate (Tier 3)",
        "OpenHistoricalMap (Tier 1)",
      ]
      return units, sources, extra_meta

    # =========================================================================
    # ERA E: 1870, 1880, 1890 (Imperial Russian Turkestan & Steppe Oblasts +
    #        Protectorate Bukhara 26 Bekliks & Khiva 13 Bekliks + Barakzai AFG 11 Vilayets)
    # =========================================================================
    if yr in (1870, 1880, 1890):
      # Base Russian Steppe & Turkestan oblasts from 1897 Imperiia + OHM reforms (zero Talpur, zero Soviet Union!)
      if yr in (1870, 1880):
        steppe_spec = [
          ("Akmolinskaya oblast", "Akmolinsk Oblast"),
          ("Semipalatinskaya oblast", "Semipalatinsk Oblast"),
          ("Turgayskaya oblast", "Turgay Oblast"),
          ("Uralskaya oblast", "Uralsk Oblast"),
          ("Astrakhanskaya guberniya", "Bukey (Inner Kirghiz) Horde"),
          ("Semirechenskaya oblast", "Semirechye Oblast"),
          ("Syr-Daryinskaya oblast", "Syr-Darya Oblast"),
          ("Samarkandskaya oblast", "Zeravshan Okrug"),
          ("Samarskaya guberniya", "Samara Steppe Fringe"),
          ("Orenburgskaya guberniya", "Orenburg Steppe Fringe"),
          ("Tomskaya guberniya", "Tomsk Steppe Fringe"),
        ]
        for imp_nm, disp_nm in steppe_spec:
          if imp_nm in self.imp1897:
            units.append({
              "code": f"rus_{yr}_{imp_nm.split()[0].lower()}",
              "name": disp_nm,
              "population": None,
              "source": "Harvard_Imperiia_Russian_Turkestan_Steppe",
              "source_year": yr,
              "border_source": "border_pool_reconstructed",
              "geometry": self.imp1897[imp_nm][1],
              "priority": 2.0,
            })
        if yr == 1870:
          # Fergana is still independent Khanate of Kokand (annexed Feb 1876)
          if "Kokand Core (Fergana)" in self.plates["kokand"]:
            units.append({
              "code": "kok_1870_fergana",
              "name": "Khanate of Kokand (Fergana)",
              "population": None,
              "source": "Kokand_Khanate_Phases_SVG",
              "source_year": 1870,
              "border_source": "plate_traced",
              "plate_source_id": "kokand_khanate_svg",
              "geometry": self.plates["kokand"]["Kokand Core (Fergana)"],
              "priority": 5.0,
            })
          # Transcaspian Turkmen oasis domains still independent before Geok-Tepe (1881) & Merv (1884)
          if "Zakaspyskaya oblast" in self.imp1897:
            units.append({
              "code": "tkm_1870_oasis",
              "name": "Transcaspian Turkmen Oasis Domains",
              "population": None,
              "source": "Harvard_Imperiia_Transcaspian_PreConquest",
              "source_year": 1870,
              "border_source": "border_pool_reconstructed",
              "is_recognised_tribal_polity": True,
              "geometry": self.imp1897["Zakaspyskaya oblast"][1],
              "priority": 2.0,
            })
        else:
          # 1880: Fergana Oblast (created 1876!) + Transcaspian Military Dept (west) & Merv/Akhal-Teke Oasis Domains (east)
          if "Ferganskaya oblast" in self.imp1897:
            units.append({
              "code": "rus_1880_fergana",
              "name": "Fergana Oblast",
              "population": None,
              "source": "Harvard_Imperiia_Russian_Turkestan_Steppe",
              "source_year": 1880,
              "border_source": "border_pool_reconstructed",
              "geometry": self.imp1897["Ferganskaya oblast"][1],
              "priority": 3.0,
            })
          g_zaka = self.imp1897["Zakaspyskaya oblast"][1]
          g_tkm_oh = self._ohm(2958072)
          if g_tkm_oh is not None:
            g_west = V.repair_polygon_geometry(g_zaka.difference(g_tkm_oh))
            g_east = V.repair_polygon_geometry(g_zaka.intersection(g_tkm_oh))
            if g_west is not None and not g_west.is_empty:
              units.append({
                "code": "rus_1880_transcaspian_dept",
                "name": "Transcaspian Military Department",
                "population": None,
                "source": "Harvard_Imperiia_and_OHM_Transcaspia",
                "source_year": 1880,
                "border_source": "border_pool_reconstructed",
                "geometry": g_west,
                "priority": 2.0,
              })
            if g_east is not None and not g_east.is_empty:
              units.append({
                "code": "tkm_1880_akhal_merv",
                "name": "Merv and Akhal-Teke Oasis Domains",
                "population": None,
                "source": "OpenHistoricalMap_Transcaspian_Domains",
                "source_year": 1880,
                "border_source": "primary_hgis",
                "is_recognised_tribal_polity": True,
                "geometry": g_east,
                "priority": 2.5,
              })
          else:
            units.append({
              "code": "rus_1880_transcaspian",
              "name": "Transcaspian Military Department",
              "population": None,
              "source": "Harvard_Imperiia_Russian_Turkestan_Steppe",
              "source_year": 1880,
              "border_source": "border_pool_reconstructed",
              "geometry": g_zaka,
              "priority": 2.0,
            })
      else:
        # 1890: Full 1897 Census Russian Imperial oblasts (enumerated!)
        spec_1890 = [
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
          ("Samarskaya guberniya", "Samara Steppe Fringe", None, 1.0),
          ("Orenburgskaya guberniya", "Orenburg Steppe Fringe", None, 1.0),
          ("Tomskaya guberniya", "Tomsk Steppe Fringe", None, 1.0),
        ]
        for raw_nm, disp_nm, ekey, saray_frac in spec_1890:
          if raw_nm not in self.imp1897:
            continue
          pop_val = None
          if ekey is not None:
            base = self.pop(ekey, 1890)
            if base is not None:
              pop_val = int(round(base * saray_frac))
          units.append({
            "code": f"imp97_{raw_nm.split()[0].lower()}",
            "name": disp_nm,
            "population": pop_val,
            "source": "1897_Russian_Imperial_Census",
            "source_year": 1897,
            "border_source": "primary_hgis",
            "geometry": self.imp1897[raw_nm][1],
            "priority": 2.0,
          })

      # Protectorate Bukhara (26 bekliks) + Protectorate Khiva (13 bekliks) + Barakzai Afghanistan (11 vilayets + Wakhan)
      self._append_bukhara_bekliks(units, yr, include_zarafshan=False)
      self._append_khiva_bekliks(units, yr, include_steppe=True)
      self._append_afg_1863_vilayets(units, yr, consolidated_5=False, z_prio=5.0)

      sources = [
        "Harvard Imperiia 1897 Census Boundaries (Tier 1)",
        "Traced Bukhara 26 Bekliks Plate (Tier 3)",
        "Traced Khiva 13 Bekliks Plate (Tier 3)",
        "Traced Afghanistan Vilayets 1863 Plate (Tier 3)",
      ]
      if yr == 1890:
        sources.insert(0, "1897 First All-Russian Empire Census")
      return units, sources, extra_meta

    # =========================================================================
    # ERA F: 1900, 1910 (Imperial Russian Census/Yearbook Oblasts + Protectorates +
    #        5 Consolidated Barakzai Afghan Vilayets; >= 50% enumerated!)
    # =========================================================================
    if yr in (1900, 1910):
      spec_imp = [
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
        ("Samarskaya guberniya", "Samara Steppe Fringe", None, 1.0),
        ("Orenburgskaya guberniya", "Orenburg Steppe Fringe", None, 1.0),
        ("Tomskaya guberniya", "Tomsk Steppe Fringe", None, 1.0),
      ]
      for raw_nm, disp_nm, ekey, saray_frac in spec_imp:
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
          "source_year": 1897 if yr == 1900 else 1913,
          "border_source": "primary_hgis",
          "geometry": self.imp1897[raw_nm][1],
          "priority": 2.0,
        })
      units.append({
        "code": "prot_bukhara",
        "name": "Emirate of Bukhara",
        "population": None,
        "source": "Bukhara_Emirate_Bekliks_Plate",
        "source_year": yr,
        "border_source": "plate_traced",
        "plate_source_id": "bukhara_bekliks_1917",
        "geometry": self.hist_geoms["bukhara_full_1900"],
        "priority": 3.0,
      })
      units.append({
        "code": "prot_khiva",
        "name": "Khanate of Khiva",
        "population": None,
        "source": "Khiva_Khanate_Bekliks_Plate",
        "source_year": yr,
        "border_source": "plate_traced",
        "plate_source_id": "khiva_bekliks_1918",
        "geometry": self.hist_geoms["khiva_full_1900"],
        "priority": 3.0,
      })
      self._append_afg_1863_vilayets(units, yr, consolidated_5=True, z_prio=4.0)
      sources = [
        "1897 First All-Russian Empire Census",
        "1913 Russian Empire Statistical Yearbook",
        "Harvard Imperiia 1897 Census Boundaries (Tier 1)",
        "Traced Bukhara, Khiva, and Afghanistan Vilayets Plates (Tier 3)",
      ]
      return units, sources, extra_meta

    # =========================================================================
    # ERA G: 1920, 1930 (Civil War -> National Delimitation + Amanullah AFG 5 Vilayets)
    # =========================================================================
    if yr == 1920:
      # Kirghiz ASSR (1920 RSFSR Census) + Turkestan ASSR 5 Oblasts (exact 1920 total 5,221,963 weighted by 1913 CSK)
      t_weights = {
        "Syr-Daryinskaya oblast": float(self.pop("imp_syr_darya", 1913) or 1.0),
        "Samarkandskaya oblast": float(self.pop("imp_samarkand", 1913) or 1.0),
        "Ferganskaya oblast": float(self.pop("imp_fergana", 1913) or 1.0) * 0.978,
        "Semirechenskaya oblast": float(self.pop("imp_semirechye", 1913) or 1.0) * 0.966,
        "Zakaspyskaya oblast": float(self.pop("imp_transcaspia", 1913) or 1.0) * 0.967,
      }
      t_wsum = sum(t_weights.values())
      t_tot20 = float(self.pop("1920_turkestan_assr", 1920) or 5221963.0)

      spec_1920 = [
        ("1920_bukey", "Bukey Guberniya", self.hist_geoms["1920_bukey"], self.pop("1920_bukey", 1920), "primary_hgis"),
        ("1920_uralsk", "Uralsk Guberniya", self.hist_geoms["1920_uralsk"], None, "border_pool_reconstructed"),
        ("1920_turgay", "Turgay Guberniya", self.hist_geoms["1920_turgay"], self.pop("1920_turgay", 1920), "primary_hgis"),
        ("1920_akmolinsk", "Akmolinsk Guberniya (Kazakh Uezds)", self.hist_geoms["1920_akmolinsk"], self.pop("1920_akmolinsk_4uezds", 1920), "border_pool_reconstructed"),
        ("1920_semipalatinsk", "Semipalatinsk Guberniya", self.hist_geoms["1920_semipalatinsk"], self.pop("1920_semipalatinsk", 1920), "border_pool_reconstructed"),
        ("1920_turk_syr", "Syr-Darya Oblast (Turkestan ASSR)", self.imp1897["Syr-Daryinskaya oblast"][1], round(t_tot20 * t_weights["Syr-Daryinskaya oblast"] / t_wsum), "border_pool_reconstructed"),
        ("1920_turk_sam", "Samarkand Oblast (Turkestan ASSR)", self.imp1897["Samarkandskaya oblast"][1], round(t_tot20 * t_weights["Samarkandskaya oblast"] / t_wsum), "border_pool_reconstructed"),
        ("1920_turk_fer", "Fergana Oblast (Turkestan ASSR)", self.imp1897["Ferganskaya oblast"][1], round(t_tot20 * t_weights["Ferganskaya oblast"] / t_wsum), "border_pool_reconstructed"),
        ("1920_turk_sem", "Semirechye Oblast (Turkestan ASSR)", self.imp1897["Semirechenskaya oblast"][1], round(t_tot20 * t_weights["Semirechenskaya oblast"] / t_wsum), "border_pool_reconstructed"),
        ("1920_turk_zak", "Transcaspian Oblast (Turkestan ASSR)", self.imp1897["Zakaspyskaya oblast"][1], round(t_tot20 * t_weights["Zakaspyskaya oblast"] / t_wsum), "border_pool_reconstructed"),
        ("1920_khorezm", "Khorezm People's Soviet Republic", self._ohm(2851346) or self.hist_geoms["khiva_full_1900"], None, "primary_hgis"),
        ("1920_bukhara", "Bukharan People's Soviet Republic", self._ohm(2851359) or self.hist_geoms["bukhara_full_1900"], None, "primary_hgis"),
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
            "priority": 2.0,
          })
      self._append_afg_1863_vilayets(units, 1920, consolidated_5=True, z_prio=4.0)
      sources = [
        "1920 RSFSR Census (Kirghiz ASSR)",
        "1920 Turkestan ASSR Census (5,221,963 across 5 oblasts)",
        "OpenHistoricalMap (1920)",
        "Traced Afghanistan Vilayets Plate (Amanullah 5-Wilayat System)",
      ]
      return units, sources, extra_meta

    if yr == 1930:
      k1, u1, g1, t1, m1 = self.gadm1["KAZ"], self.gadm1["UZB"], self.gadm1["KGZ"], self.gadm1["TJK"], self.gadm1["TKM"]
      spec_1930 = [
        ("26_kz_akm", "Akmolinsk Guberniya", self.hist_geoms["1926_kz_akmolinsk"], self.pop("1926_kz_akmolinsk", 1926), "border_pool_reconstructed"),
        ("26_kz_sem", "Semipalatinsk Guberniya", self.hist_geoms["1926_kz_semipalatinsk"], self.pop("1926_kz_semipalatinsk", 1926), "border_pool_reconstructed"),
        ("26_kz_kus", "Kustanay Okrug", self.hist_geoms["1926_kz_kustanay"], self.pop("1926_kz_kustanay", 1926), "border_pool_reconstructed"),
        ("26_kz_akt", "Aktyubinsk Guberniya", self.hist_geoms["1926_kz_aktyubinsk"], self.pop("1926_kz_aktyubinsk", 1926), "border_pool_reconstructed"),
        ("26_kz_ura", "Uralsk Guberniya", self.hist_geoms["1926_kz_uralsk"], self.pop("1926_kz_uralsk", 1926), "border_pool_reconstructed"),
        ("26_kz_ada", "Adayev Uyezd", self.hist_geoms["1926_kz_adayev"], self.pop("1926_kz_adayev", 1926), "border_pool_reconstructed"),
        ("26_kz_dze", "Dzhetysu Guberniya", self.hist_geoms["1926_kz_dzhetysu"], self.pop("1926_kz_dzhetysu", 1926), "border_pool_reconstructed"),
        ("26_kz_syr", "Syr-Darya Guberniya", self.hist_geoms["1926_kz_syr_darya"], self.pop("1926_kz_syr_darya", 1926), "border_pool_reconstructed"),
        ("26_kz_kk", "Kara-Kalpak AO (Kazakh ASSR)", self.hist_geoms["1926_karakalpak_ao"], self.pop("1926_karakalpak_ao", 1926), "primary_hgis"),
        ("26_kg", "Kirghiz ASSR", self._u(list(g1.values())), self.pop("1926_kirghiz_assr", 1926), "border_pool_reconstructed"),
        ("26_tj", "Tajik SSR", self._ohm(2697964) or self._u(list(t1.values())), self.pop("1926_tajik_ssr_1929", 1926), "primary_hgis"),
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
            "is_survey_border": code in ("26_kz_kk", "26_kz_akm"),
            "priority": 2.0,
          })
      self._append_afg_1863_vilayets(units, 1930, consolidated_5=True, z_prio=4.0)
      sources = [
        "1926 All-Union Soviet Census",
        "OpenHistoricalMap (1925-1930)",
        "Traced Afghanistan Vilayets Plate (Kingdom of Afghanistan 5-Wilayat System)",
      ]
      return units, sources, extra_meta

    # =========================================================================
    # ERA H: 1940 (1939 USSR Census Oblasts + 10 Kingdom of Afghanistan Provinces)
    # =========================================================================
    if yr == 1940:
      k1, u1, g1, t1, m1 = self.gadm1["KAZ"], self.gadm1["UZB"], self.gadm1["KGZ"], self.gadm1["TJK"], self.gadm1["TKM"]
      spec_1940 = [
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
        ("39_kg_fru_c", "Frunze City", g1["Biškek"], self.pop("ussr_kg_bishkek_city", 1939), "primary_hgis", True),
        ("39_kg_fru", "Frunze Oblast", self.hist_geoms["kg_chuy_talas_1959"], self.pop("ussr_kg_rrp_chuy", 1939), "border_pool_reconstructed", False),
        ("39_kg_iss", "Issyk-Kul Oblast", g1["Ysyk-Köl"], self.pop("ussr_kg_issyk_kul", 1939), "border_pool_reconstructed", False),
        ("39_kg_tia", "Tian-Shan Oblast", g1["Naryn"], self.pop("ussr_kg_naryn", 1939), "border_pool_reconstructed", False),
        ("39_kg_dza", "Dzhalal-Abad Oblast", g1["Jalal-Abad"], self.pop("ussr_kg_jalal_abad", 1939), "border_pool_reconstructed", False),
        ("39_kg_osh", "Osh Oblast", self._u([g1["Osh"], g1["Osh(city)"], g1["Batken"]]), self.pop("ussr_kg_osh", 1939), "border_pool_reconstructed", False),
        ("39_tj_sta_c", "Stalinabad City", t1["Dushanbe"], self.pop("ussr_tj_dushanbe_city", 1939), "primary_hgis", True),
        ("39_tj_sta", "Stalinabad Oblast", self.hist_geoms["tj_stalinabad_1939"], self.pop("ussr_tj_rrp", 1939), "border_pool_reconstructed", False),
        ("39_tj_len", "Leninabad Oblast", t1["Sughd"], self.pop("ussr_tj_sughd", 1939), "border_pool_reconstructed", False),
        ("39_tj_kul", "Kulyab Oblast", self.hist_geoms["tj_kulyab"], self.pop("ussr_tj_kulyab", 1939), "border_pool_reconstructed", False),
        ("39_tj_gar", "Garm Oblast", self.hist_geoms["tj_garm"], self.pop("ussr_tj_garm", 1939), "border_pool_reconstructed", False),
        ("39_tj_gba", "Gorno-Badakhshan AO", t1["Gorno-Badakhshan"], self.pop("ussr_tj_gbao", 1939), "primary_hgis", False),
        ("39_tm_ash_c", "Ashkhabad City", m1["Aşgabat"], self.pop("ussr_tm_ashgabat_city", 1939), "primary_hgis", True),
        ("39_tm_ash", "Ashkhabad Oblast", m1["Ahal"], self.pop("ussr_tm_ahal", 1939), "border_pool_reconstructed", False),
        ("39_tm_kra", "Krasnovodsk Oblast", m1["Balkan"], self.pop("ussr_tm_balkan", 1939), "border_pool_reconstructed", False),
        ("39_tm_mar", "Mary Oblast", m1["Mary"], self.pop("ussr_tm_mary", 1939), "border_pool_reconstructed", False),
        ("39_tm_tas", "Tashauz Oblast", m1["Daşoguz"], self.pop("ussr_tm_dashoguz", 1939), "border_pool_reconstructed", False),
        ("39_tm_cha", "Chardzhou Oblast", m1["Lebap"], self.pop("ussr_tm_lebap", 1939), "border_pool_reconstructed", False),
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
            "is_survey_border": code in ("39_kz_kar", "39_uz_kk"),
            "geometry": g,
            "priority": 2.0,
          })
      for code, nm, g, pv, src, syr in self._build_afg_modern_units(1940):
        if g is not None:
          units.append({
            "code": code,
            "name": nm,
            "population": pv,
            "source": src,
            "source_year": syr,
            "border_source": "border_pool_reconstructed",
            "geometry": g,
            "priority": 2.0,
          })
      sources = [
        "1939 All-Union Soviet Census",
        "Statoids 1946 Afghanistan 10-Province Enumeration",
        "OpenHistoricalMap (1939-1940)",
        "GADM 4.1 / geoBoundaries / AFG ADM1 Border Pool",
      ]
      return units, sources, extra_meta

    # =========================================================================
    # ERA I: 1950..1991 (Post-War Soviet Central Asia + Afghanistan 12->29->30)
    # =========================================================================
    if 1950 <= yr <= 1991:
      k1, u1, g1, t1, m1 = self.gadm1["KAZ"], self.gadm1["UZB"], self.gadm1["KGZ"], self.gadm1["TJK"], self.gadm1["TKM"]
      h = self.hist_geoms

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

      p_alm_tot = C.log_interp({1939: 568215, 1959: 946144, 1970: 1322194, 1979: 1514807, 1989: 1699054, 1999: 1558534}, yr)
      if has_tkg:
        s_alm = interp_share({1950: 712148 / 1322194, 1970: 712148 / 1322194, 1979: 850218 / 1513017, 1989: 977373 / 1693449}, yr)
        kz_units.append(("kz_alm", "Alma-Ata Oblast", h["kz_almaty_pre1997"], p_alm_tot * s_alm, False))
        kz_units.append(("kz_tkg", "Taldy-Kurgan Oblast", h["kz_taldykorgan"], p_alm_tot * (1.0 - s_alm), False))
      else:
        kz_units.append(("kz_alm", "Alma-Ata Oblast", h["kz_almaty_1997_2022"], p_alm_tot, False))

      p_kar_tot = C.log_interp({1939: 418316, 1959: 1018661, 1970: 1552056, 1979: 1715502, 1989: 1848157, 1999: 1410218}, yr)
      if has_zhez:
        s_zhez = interp_share({1973: 449153 / 1703917, 1979: 449153 / 1703917, 1989: 493601 / 1841237, 1999: 391203 / 1410218}, yr)
        kz_units.append(("kz_kar", "Karaganda Oblast", h["kz_karaganda_pre1997"], p_kar_tot * (1.0 - s_zhez), False))
        kz_units.append(("kz_zhe", "Zhezkazgan Oblast", h["kz_zhezkazgan"], p_kar_tot * s_zhez, False))
      else:
        kz_units.append(("kz_kar", "Karaganda Oblast", h["kz_karaganda_1997_2022"], p_kar_tot, False))

      p_gur_tot = C.log_interp({1939: 268104, 1959: 287803, 1970: 499577, 1979: 622099, 1989: 755015, 1999: 754806}, yr)
      if has_mgy:
        p_aty_p = self.pop("post_kz_atyrau", yr)
        p_mgy_p = self.pop("post_kz_mangystau", yr)
        s_mgy = p_mgy_p / max(1.0, p_aty_p + p_mgy_p)
        kz_units.append(("kz_gur", "Guryev Oblast", k1["Atyrau"], p_gur_tot * (1.0 - s_mgy), False))
        kz_units.append(("kz_mgy", "Mangyshlak Oblast", k1["Mangghystau"], p_gur_tot * s_mgy, False))
      else:
        kz_units.append(("kz_gur", "Guryev Oblast", h["kz_guryev_unified"], p_gur_tot, False))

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

      # --- Uzbekistan ---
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
        uz_units.append(("uz_and_nam", "Andijan Oblast", h["uz_andijan_namangan_1960"], self.pop("ussr_uz_andijan", yr) + self.pop("ussr_uz_namangan", yr), False))
      else:
        uz_units.append(("uz_and", "Andijan Oblast", u1["Andijon"], uz_series("ussr_uz_andijan", "post_uz_andijan", 767658), False))
        uz_units.append(("uz_nam", "Namangan Oblast", u1["Namangan"], uz_series("ussr_uz_namangan", "post_uz_namangan", 595170), False))

      if 1960 <= yr <= 1963:
        uz_units.append(("uz_sur_kas", "Surkhandarya Oblast", h["uz_surkhandarya_kashka_1960"], self.pop("ussr_uz_surkhandarya", yr) + self.pop("ussr_uz_kashkadarya", yr), False))
      else:
        uz_units.append(("uz_sur", "Surkhandarya Oblast", u1["Surxondaryo"], uz_series("ussr_uz_surkhandarya", "post_uz_surkhandarya", 422270), False))
        uz_units.append(("uz_kas", "Kashkadarya Oblast", u1["Qashqadaryo"], uz_series("ussr_uz_kashkadarya", "post_uz_kashkadarya", 507787), False))

      p_uz_b = (574101 * uz_pre59) if yr < 1959 else C.log_interp({1959: 574101, 1970: 933656, 1979: 1263156, 1989: 1784000, 2000: 2202600}, yr)
      if 1982 <= yr <= 1987:
        s_nav = 643000.0 / 1784000.0
        uz_units.append(("uz_bux", "Bukhara Oblast", u1["Buxoro"], p_uz_b * (1.0 - s_nav), False))
        uz_units.append(("uz_nav", "Navoi Oblast", u1["Navoiy"], p_uz_b * s_nav, False))
      else:
        uz_units.append(("uz_bux", "Bukhara Oblast", h["uz_bukhara_soviet"], p_uz_b, False))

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
        w_t, w_s, w_y, w_j = self.pop("post_uz_tashkent", yr), self.pop("post_uz_samarkand", yr), self.pop("post_uz_syrdarya", yr), self.pop("post_uz_jizzakh", yr)
        w_tot = max(1.0, w_t + w_s + w_y + w_j)
        uz_units.append(("uz_tas", "Tashkent Oblast", u1["Toshkent"], p_uz_a * (w_t / w_tot), False))
        uz_units.append(("uz_sam", "Samarkand Oblast", u1["Samarqand'"], p_uz_a * (w_s / w_tot), False))
        uz_units.append(("uz_syr", "Syrdarya Oblast", u1["Sirdaryo"], p_uz_a * (w_y / w_tot), False))
        uz_units.append(("uz_jiz", "Jizzakh Oblast", u1["Jizzax"], p_uz_a * (w_j / w_tot), False))
      else:
        w_t, w_s = self.pop("post_uz_tashkent", yr), self.pop("post_uz_samarkand", yr)
        w_yj = self.pop("post_uz_syrdarya", yr) + self.pop("post_uz_jizzakh", yr)
        w_tot = max(1.0, w_t + w_s + w_yj)
        uz_units.append(("uz_tas", "Tashkent Oblast", u1["Toshkent"], p_uz_a * (w_t / w_tot), False))
        uz_units.append(("uz_sam", "Samarkand Oblast", u1["Samarqand'"], p_uz_a * (w_s / w_tot), False))
        uz_units.append(("uz_syr", "Syrdarya Oblast", h["uz_syrdarya_soviet"], p_uz_a * (w_yj / w_tot), False))

      # --- Kyrgyzstan ---
      kg_pre59 = (1458213.0 / 2065837.0) ** ((1959 - yr) / 20.0) if yr < 1959 else 1.0
      kg_y = max(yr, 1959)
      p_kg_fru = self.pop("post_kg_bishkek_city", kg_y) * kg_pre59
      p_kg_chu = self.pop("post_kg_chuy", kg_y) * kg_pre59
      p_kg_tal = self.pop("post_kg_talas", kg_y) * kg_pre59
      p_kg_iss = self.pop("post_kg_issyk_kul", kg_y) * kg_pre59
      p_kg_nar = self.pop("post_kg_naryn", kg_y) * kg_pre59
      p_kg_osh_all = (self.pop("post_kg_osh_batken", kg_y) + self.pop("post_kg_osh_city", kg_y) + self.pop("post_kg_jalal_abad", kg_y)) * kg_pre59

      kg_units = [("kg_fru_c", "Frunze City", g1["Biškek"], p_kg_fru, True)]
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

      # --- Tajikistan ---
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
        p_kul = p_tj_khat * s_kul
        tj_units.append(("tj_rrp", "Districts of Republican Subordination", self._u([h["tj_rrp_only"], h["tj_kurgan_tyube"]]), p_tj_rrp + (p_tj_khat - p_kul), False))
        tj_units.append(("tj_kul", "Kulyab Oblast", h["tj_kulyab"], p_kul, False))
      elif yr in (1988, 1989):
        tj_units.append(("tj_rrp", "Districts of Republican Subordination", h["tj_rrp_only"], p_tj_rrp, False))
        tj_units.append(("tj_kha", "Khatlon Oblast", t1["Khatlon"], p_tj_khat, False))
      else:
        p_kul = p_tj_khat * s_kul
        tj_units.append(("tj_rrp", "Districts of Republican Subordination", h["tj_rrp_only"], p_tj_rrp, False))
        tj_units.append(("tj_kul", "Kulyab Oblast", h["tj_kulyab"], p_kul, False))
        tj_units.append(("tj_kur", "Kurgan-Tyube Oblast", h["tj_kurgan_tyube"], p_tj_khat - p_kul, False))

      # --- Turkmenistan ---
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
            "is_survey_border": code in ("uz_kk", "kz_kar", "kz_zhe"),
            "geometry": g,
            "priority": 2.0,
          })
      for code, nm, g, pv, src, syr in self._build_afg_modern_units(yr):
        if g is not None:
          units.append({
            "code": code,
            "name": nm,
            "population": pv,
            "source": src,
            "source_year": syr,
            "border_source": "primary_hgis",
            "geometry": g,
            "priority": 2.0,
          })
      sources = [
        "All-Union Soviet Censuses (1959, 1970, 1979, 1989)",
        "Afghanistan Primary Censuses (1946 Statoids / 1979 Census / 2005 CSO)",
        "OpenHistoricalMap & GADM 4.1 / geoBoundaries / AFG ADM1",
      ]
      return units, sources, extra_meta

    # =========================================================================
    # ERA J: 1992..2026 (Post-Independence Central Asian Republics + Afghanistan 30->34)
    # =========================================================================
    k1, u1, g1, t1, m1 = self.gadm1["KAZ"], self.gadm1["UZB"], self.gadm1["KGZ"], self.gadm1["TJK"], self.gadm1["TKM"]
    h = self.hist_geoms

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
          "is_survey_border": code in ("uz_kk", "kz_kar", "kz_zhe", "kz_uly"),
          "geometry": g,
          "priority": 2.0,
        })
    for code, nm, g, pv, src, syr in self._build_afg_modern_units(yr):
      if g is not None:
        units.append({
          "code": code,
          "name": nm,
          "population": pv,
          "source": src,
          "source_year": syr,
          "border_source": "primary_hgis",
          "geometry": g,
          "priority": 2.0,
        })
    sources = [
      "National Censuses (KAZ/UZB/KGZ/TJK/TKM)",
      "Afghanistan CSO / NSIA / HDX COD-PS (2005-2026)",
      "OpenHistoricalMap (2018-2024) & GADM 4.1 / geoBoundaries / AFG ADM1",
    ]
    return units, sources, extra_meta


def deduplicate_units_by_name(arg0_id_grid, arg1_units):
  """Merges stacked unenumerated units sharing the same normalised name into one canonical ID."""
  present_ids = set(np.unique(arg0_id_grid).tolist()) - {0}
  by_name = {}
  kept = []
  max_id = max((int(u["id"]) for u in arg1_units), default=0)
  lut = np.arange(max_id + 1, dtype=np.int32)
  ordered = sorted(arg1_units, key=lambda u: (float(u.get("priority", 0.0)), int(u["id"])), reverse=True)
  for u in ordered:
    uid = int(u["id"])
    if uid not in present_ids:
      continue
    norm = re.sub(r"^the\s+", "", re.sub(r"\s+", " ", str(u["name"]).strip().lower())).strip()
    key = (norm, u.get("population") is None)
    if u.get("population") is None and key in by_name:
      lut[uid] = by_name[key]
    else:
      by_name[key] = uid
      kept.append(u)
  remapped = lut[arg0_id_grid]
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

  # Write uniform justified pre-state skipped years (-10000..-600; earliest attested = -500)
  skipped = []
  for y in all_hyde:
    if y <= -600:
      skipped.append({
        "year": int(y),
        "reason": "Pre-state Palaeolithic, Neolithic (Jeitun/Kelteminar), Eneolithic/Bronze Age (BMAC/Andronovo/Botai), and early nomadic Iron Age horizons in Central Asia and Afghanistan prior to attested Achaemenid satrapal administration (~530 BC).",
        "attested_earliest_year": -500,
      })
  V.write_skipped_years_json(str(SCRIPT_DIR), "SARAY", skipped)
  print(f"Wrote {len(skipped)} justified skipped years (-10000..-600) -> subadmin_skipped_years.json")

  target_years = args.years if args.years else [y for y in all_hyde if y >= -500]
  if args.qa_only:
    target_years = [y for y in QA_YEARS if y in target_years]

  for idx, yr in enumerate(target_years, 1):
    units, sources, extra_meta = pool.build_units_for_year(yr)
    for ui, u in enumerate(units, 1):
      u["id"] = ui

    id_grid = V.rasterise_geometries_vectorised(
      units,
      arg1_land_mask=pool.saray_mask,
      arg2_min_non_island_px=4,
      arg3_max_hole_px=150,
    )
    id_grid, units = deduplicate_units_by_name(id_grid, units)
    uid_map = {int(u["id"]): u for u in units}
    # Fill 1-px NE 10m steppe salt-pan/lake pinholes (<= 80 px) while preserving large lakes (Aral, Balkhash, Issyk-Kul)
    id_grid = V.fill_interior_land_holes(id_grid, None, 80)
    id_grid = V.absorb_inland_exclaves(id_grid, uid_map, arg2_max_exclave_px=35, arg3_land_ratio=0.70)
    # Absorb or drop any residual non-island, non-city-state slivers (< 4 px)
    u_ids, u_cnts = np.unique(id_grid, return_counts=True)
    for uid, cnt in zip(u_ids, u_cnts):
      if uid <= 0 or cnt >= 4:
        continue
      u_obj = uid_map.get(int(uid), {})
      if u_obj.get("is_island") or u_obj.get("is_city_state"):
        continue
      pts = np.argwhere(id_grid == uid)
      nbr_cnt = {}
      for py, px in pts:
        for dy, dx in ((-1, 0), (1, 0), (0, -1), (0, 1)):
          ny, nx = py + dy, px + dx
          if 0 <= ny < V.GRID_H and 0 <= nx < V.GRID_W:
            nid = int(id_grid[ny, nx])
            if nid > 0 and nid != int(uid):
              nbr_cnt[nid] = nbr_cnt.get(nid, 0) + 1
      id_grid[id_grid == uid] = max(nbr_cnt, key=nbr_cnt.get) if nbr_cnt else 0

    # Flag genuine enclosed >80px unadministered steppe/desert interiors (e.g. Kyzylkum / Ustyurt pre-1870)
    if yr <= 1860:
      from scipy import ndimage as _ndi
      _fg = id_grid > 0
      _enc = _ndi.binary_fill_holes(_fg) & (~_fg) & pool.saray_mask
      if np.any(_enc):
        _lbl, _nc = _ndi.label(_enc)
        if _nc > 0 and int(np.bincount(_lbl.ravel())[1:].max()) > 80:
          extra_meta["has_unadministered_interior"] = True
          extra_meta["unadministered_interior_note"] = (
            "Unadministered Kyzylkum/Ustyurt desert and nomadic steppe interior outside attested oasis provincial boundaries."
          )

    png_path = str(RASTERS_DIR / f"subadmin_id_{yr}.png")
    meta_path = str(RASTERS_DIR / f"subadmin_meta_{yr}.json")
    meta = V.write_subadmin_raster_and_meta(
      id_grid, units, png_path, meta_path, "SARAY", yr, sources, arg7_extra=extra_meta or None
    )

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
