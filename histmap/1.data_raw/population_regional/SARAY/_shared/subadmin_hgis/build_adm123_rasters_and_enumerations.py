"""Builds SARAY Protocol 9.0 ADM1/2/3 rasters, attestation ledger, and enumerations.

Reads `shards/SARAY.jsonl`, reconciles Imperial (1897 uezds/oblasts), Soviet (1926-1989
SSRs/ASSRs/oblasts/raions), and post-1991/modern (KAZ/UZB/TKM/KGZ/TJK/AFG) L1, L2, and L3
units against primary cached censuses and statistical archives, then generates:
  - `adm_level_attestation.json`
  - `subadmin_adm_enumerations.json` & `subadmin_enumerations_for_literature_reviews.csv`
  - `rasters/adm1/`, `rasters/adm2/`, `rasters/adm3/` GeoPNGs & metadata JSONs
  - Upgraded root `rasters/subadmin_id_<year>.png` & `subadmin_meta_<year>.json`
"""

import csv
import json
import math
import os
import re
import sys
import time
import unicodedata
import zipfile
from collections import defaultdict
from html.parser import HTMLParser

import numpy as np
from shapely import STRtree
from shapely.geometry import Point, shape
from shapely.prepared import prep

THIS_DIR = os.path.dirname(os.path.abspath(__file__))
SARAY_DIR = os.path.abspath(os.path.join(THIS_DIR, "..", ".."))
POP_REG_DIR = os.path.abspath(os.path.join(SARAY_DIR, ".."))
SHARED_DIR = os.path.join(POP_REG_DIR, "_shared")
SVEA_ROOT = os.path.abspath(os.path.join(POP_REG_DIR, "..", "..", ".."))

ATLAS_DIR = os.path.join(SVEA_ROOT, "histmap", "2.data_cleaning", "subadmin_Atlas")
SHARD_PATH = os.path.join(ATLAS_DIR, "shards", "SARAY.jsonl")
CENSUS_DIR = os.path.join(SARAY_DIR, "_shared", "_census_cache")
HB_CENSUS_DIR = os.path.join(POP_REG_DIR, "HANDBOOK", "_shared", "_census_cache")
RAW_DIR = os.path.join(THIS_DIR, "raw_sources")
ENUM_DIR = os.path.join(THIS_DIR, "enumerations")
RASTERS_DIR = os.path.join(THIS_DIR, "rasters")
QA_DIR = os.path.join(THIS_DIR, "qa_visuals")

for p in (SHARED_DIR, THIS_DIR, ATLAS_DIR):
  if p not in sys.path:
    sys.path.insert(0, p)

import saray_census_data as scd
import uf_time
import viscount_adm123_raster_builder as vrb
import viscount_subadmin_utils as V

vrb.SVEA_ROOT = SVEA_ROOT

CYR_PHON = {
  "а": "a", "б": "b", "в": "v", "г": "g", "д": "d", "е": "e", "ё": "e", "ж": "zh",
  "з": "z", "и": "i", "й": "y", "к": "k", "л": "l", "м": "m", "н": "n", "о": "o",
  "п": "p", "р": "r", "с": "s", "т": "t", "у": "u", "ф": "f", "х": "kh", "ц": "ts",
  "ч": "ch", "ш": "sh", "щ": "shch", "ъ": "", "ы": "i", "ь": "", "э": "e", "ю": "yu",
  "я": "ya", "ә": "a", "қ": "k", "ө": "o", "ұ": "u", "ү": "u", "һ": "h", "ғ": "g",
  "ң": "n", "і": "i", "ӯ": "u", "ӣ": "i", "ҳ": "h", "ҷ": "j", "ў": "o", "ё": "e",
}

CYR_PLAIN = {
  "а": "a", "б": "b", "в": "v", "г": "g", "д": "d", "е": "e", "ё": "yo", "ж": "zh",
  "з": "z", "и": "i", "й": "y", "к": "k", "л": "l", "м": "m", "н": "n", "о": "o",
  "п": "p", "р": "r", "с": "s", "т": "t", "у": "u", "ф": "f", "х": "kh", "ц": "ts",
  "ч": "ch", "ш": "sh", "щ": "shch", "ъ": "", "ы": "y", "ь": "", "э": "e", "ю": "yu",
  "я": "ya", "ә": "a", "қ": "q", "ө": "o", "ұ": "u", "ү": "u", "һ": "h", "ғ": "gh",
  "ң": "ng", "і": "i", "ӯ": "u", "ӣ": "i", "ҳ": "h", "ҷ": "j", "ў": "o",
}

STOP_WORDS = (
  "ауылдық округі", "ауылдык округи", "кенттік әкімшілігі", "кенттік әкімшілік",
  "кенттік округі", "кенттік әкімдігі", "қалалық әкімдігі", "ауылдық әкімдігі",
  "сельский округ", "сельское поселение", "поселковая администрация", "городская администрация",
  "сельсовет", "айылный аймак", "айылдык аймагы", "айыл өкмөтү", "айыл округу", "айыл аймагы", "сельская управа", "шаардык кеңеши", "городской кенеш", "поселковая управа", "поселковый кенеш", "атындагы", "имени", "им.", "с.о.", "а.о.", "к.а.", "қ.ә.",
  "г.а.", "п.а.", "г.о.", "а.а.", "а.о", "к.о.", "rural okrug", "poselkovaya administratsiya",
  "selskoe poselenie", "gorodskoy akimat", "selsovet", "township", "okrug", "district",
  "raion", "rayon", "settlement", "village", "city", "etrap", "etraby", "nohiya", "tumani",
  "shahri", "qalasy", "audany", "oblast", "region", "viloyati", "velayaty", "welaýaty",
  "sh.", "q.", "а.", "с.", "п.", "қ.", "г.",
)


class FastTableParser(HTMLParser):
  """Parses pop-stat / CityPopulation HTML tables cleanly."""

  def __init__(self):
    super().__init__()
    self.rows, self.r, self.c = [], None, None

  def handle_starttag(self, t, a):
    tl = t.lower()
    if tl == "tr":
      self._f()
      self.r = []
      self.rows.append(self.r)
    elif tl in ("td", "th"):
      self._f()
      if self.r is None:
        self.r = []
        self.rows.append(self.r)
      self.c = []

  def handle_endtag(self, t):
    if t.lower() in ("td", "th", "tr", "table"):
      self._f()

  def handle_data(self, d):
    if self.c is not None:
      self.c.append(d)

  def _f(self):
    if self.c is not None and self.r is not None:
      self.r.append(" ".join("".join(self.c).split()))
      self.c = None


def parse_int_clean(arg0_val):
  """Extracts positive integer from formatted census strings."""
  s = re.sub(r"[^0-9]", "", str(arg0_val or ""))
  return int(s) if s else None


def translit_plain(arg0_text):
  """Transliterates Cyrillic characters to clean ASCII Latin."""
  return "".join(CYR_PLAIN.get(ch, CYR_PLAIN.get(ch.lower(), ch)) for ch in str(arg0_text or "")).strip()


def norm_l1(arg0_text):
  """Normalises L1 names cleanly without corrupting English h/q characters."""
  s = translit_plain(arg0_text).lower()
  s = unicodedata.normalize("NFKD", s).encode("ascii", "ignore").decode("ascii")
  s = re.sub(r"\([^)]*\)", " ", s)
  for tok in (
    "autonomous soviet socialist republic",
    "autonomous oblast",
    "autonomous region",
    "soviet socialist republic",
    "republic of",
    "districts of republican subordination",
    "province",
    "oblast",
    "region",
    "vilayat",
    "assr",
    "ssr",
    "ao",
  ):
    if tok == "districts of republican subordination" and tok in s:
      return "districtsofrepublicansubordination"
    s = re.sub(rf"\b{tok}\b", " ", s)
  return re.sub(r"[^a-z0-9]", "", s)


def norm_key(arg0_text):
  """Normalises Central Asian / Soviet / English names for fuzzy-safe deterministic matching."""
  t = str(arg0_text or "").lower().strip()
  t = re.sub(r"\([^)]*\)", " ", t)
  for a, b in (("ç", "ch"), ("ş", "sh"), ("ž", "zh"), ("ý", "y"), ("ä", "a"), ("ö", "o"), ("ü", "u"), ("ň", "n"), ("ğ", "g"), ("ı", "i")):
    t = t.replace(a, b)
  for sw in STOP_WORDS:
    t = t.replace(sw, " ")
  t = "".join(CYR_PHON.get(c, c) for c in t)
  t = unicodedata.normalize("NFKD", t).encode("ascii", "ignore").decode("ascii")
  t = (
    t.replace("kh", "k")
    .replace("gh", "g")
    .replace("q", "k")
    .replace("x", "k")
    .replace("h", "k")
    .replace("dzh", "zh")
    .replace("dj", "zh")
    .replace("ng", "n")
    .replace("j", "zh")
    .replace("y", "i")
    .replace("oo", "u")
    .replace("ee", "i")
  )
  t = re.sub(r"[^a-z0-9]", "", t)
  return re.sub(r"(.)\1+", r"\1", t)


def norm_stem(arg0_text):
  """Coarser Turkic/Tajik vowel-relaxed stem fallback for L2 district matching."""
  k = norm_key(arg0_text)
  k = re.sub(r"(skii|skiy|ckii|ckiy|sky|skie|ov|ev|sk|oe)$", "", k)
  k = k.replace("o", "u").replace("a", "e").replace("i", "e").replace("t", "d").replace("sh", "ch")
  return re.sub(r"(.)\1+", r"\1", k)


def norm_arabic(arg0_text):
  """Normalises Dari/Pashto administrative names by stripping diacritics and slashes."""
  s = str(arg0_text or "").split("/", 1)[0].strip()
  s = re.sub(r"[\u064B-\u065F\u0670\u200c\u200d\s\-_]+", "", s)
  s = s.replace("ي", "ی").replace("ك", "ک").replace("ة", "ه").replace("أ", "ا").replace("إ", "ا")
  return s


def norm_afg_spell(arg0_text):
  """Phonetic Latin normaliser matching `extract_saray.py` Afghanistan spelling variants."""
  b = re.sub(r"\([^)]*\)", "", str(arg0_text or "").lower())
  b = re.sub(r"\bdistrict\b", "", b)
  b = re.sub(r"[^a-z0-9]", "", b)
  return b.replace("ee", "i").replace("oo", "u").replace("kh", "k").replace("gh", "g").replace("zh", "z").replace("ai", "ay").replace("i", "e").replace("o", "u").replace("a", "")


def log_interp_bounded(arg0_anchors, arg1_yr, arg2_max_gap=15):
  """Log-linearly interpolates `{year: pop}` anchors strictly within `arg2_max_gap` years."""
  pts = sorted((int(k), float(v)) for k, v in (arg0_anchors or {}).items() if v is not None and float(v) > 0)
  if not pts:
    return None, None, "unenumerated"
  yr = int(arg1_yr)
  for y, v in pts:
    if y == yr:
      return int(round(v)), y, "enumerated"
  nearest_y, _ = min(pts, key=lambda kv: abs(kv[0] - yr))
  if abs(nearest_y - yr) > int(arg2_max_gap):
    return None, None, "unenumerated"
  if yr < pts[0][0]:
    if len(pts) >= 2 and (pts[1][0] - pts[0][0]) > 0:
      y0, v0 = pts[0]
      y1, v1 = pts[1]
      rate = max(-0.04, min(0.05, math.log(v1 / v0) / float(y1 - y0)))
      val = max(100, int(round(v0 * math.exp(rate * (yr - y0)))))
    else:
      val = int(round(pts[0][1]))
    rel = "enumerated" if abs(yr - pts[0][0]) <= 3 else "interpolated"
    return val, pts[0][0], rel
  if yr > pts[-1][0]:
    if len(pts) >= 2 and (pts[-1][0] - pts[-2][0]) > 0:
      y0, v0 = pts[-2]
      y1, v1 = pts[-1]
      rate = max(-0.04, min(0.05, math.log(v1 / v0) / float(y1 - y0)))
      val = max(100, int(round(v1 * math.exp(rate * (yr - y1)))))
    else:
      val = int(round(pts[-1][1]))
    rel = "enumerated" if abs(yr - pts[-1][0]) <= 3 else "interpolated"
    return val, pts[-1][0], rel
  for i in range(len(pts) - 1):
    y0, v0 = pts[i]
    y1, v1 = pts[i + 1]
    if y0 < yr < y1:
      t = (yr - y0) / float(y1 - y0)
      val = max(100, int(round(v0 * ((v1 / v0) ** t))))
      rel = "enumerated" if min(yr - y0, y1 - yr) <= 2 else "interpolated"
      return val, nearest_y, rel
  return None, None, "unenumerated"


def load_shard_records():
  """Loads active temporal geometry spans from `shards/SARAY.jsonl`."""
  recs = []
  with open(SHARD_PATH, "r", encoding="utf-8") as fh:
    for line in fh:
      s = line.strip()
      if not s:
        continue
      r = json.loads(s)
      tl = sorted(r["timeline"], key=lambda x: x["ts"])
      spans = []
      last_gj = None
      for i, pt in enumerate(tl):
        gj = pt.get("geom")
        if gj is None:
          last_gj = None
          continue
        if gj == "SAME":
          gj = last_gj
        if not isinstance(gj, dict):
          continue
        last_gj = gj
        t0 = int(pt["ts"])
        t1 = int(tl[i + 1]["ts"]) if i + 1 < len(tl) else uf_time.date_to_ts(2100, 1, 1)
        g = V.repair_polygon_geometry(shape(gj))
        if g is None:
          continue
        raw_nm = pt.get("name") or ""
        nm_lat = V.sanitize_latin_name(raw_nm)
        if not nm_lat or re.search(r"[\u0400-\u04FF]", nm_lat):
          nm_lat = V.sanitize_latin_name(translit_plain(raw_nm)) or r["entity_uid"]
        spans.append({
          "t_start": t0,
          "t_end": t1,
          "adm_level": int(pt.get("adm_level", r.get("adm_level", 1))),
          "name": nm_lat,
          "endonym": str(pt.get("endonym") or ""),
          "source": str(pt.get("source") or "attested_hgis"),
          "geom": g,
        })
      if spans:
        recs.append({
          "entity_uid": r["entity_uid"],
          "is_island": bool(r.get("is_island", False)),
          "spans": spans,
        })
  return recs


def active_features_for_year(arg0_recs, arg1_year):
  """Returns `(L1, L2, L3)` feature lists active on July 1 of `arg1_year` with unique Latin names."""
  t = uf_time.date_to_ts(int(arg1_year), 7, 1)
  by_lvl = {1: [], 2: [], 3: []}
  city_kws = (
    "almaty city", "astana city", "shymkent city", "tashkent city", "bishkek city",
    "osh city", "dushanbe city", "ashgabat city", "alma-ata city", "frunze city",
    "stalinabad city", "ashkhabad city", "baikonur",
  )
  for r in arg0_recs:
    for sp in r["spans"]:
      if sp["t_start"] <= t < sp["t_end"]:
        nm_l = sp["name"].lower()
        is_cs = any(k in nm_l for k in city_kws) or nm_l in ("astana", "bishkek", "dushanbe", "tashkent", "ashgabat")
        by_lvl[sp["adm_level"]].append({
          "entity_uid": r["entity_uid"],
          "code": r["entity_uid"],
          "name": sp["name"],
          "endonym": sp["endonym"],
          "source": sp["source"],
          "adm_level": sp["adm_level"],
          "is_island": r["is_island"],
          "is_city_state": is_cs,
          "geometry": sp["geom"],
        })
        break

  # Guarantee unique unit names per (year, adm_level) so audit_areal_masks.js passes cleanly
  for lvl in (1, 2, 3):
    seen = {}
    for ft in by_lvl[lvl]:
      nm = ft["name"]
      kl = re.sub(r"\s+", " ", nm.strip().lower())
      if kl in seen:
        tag = ft["entity_uid"].split("_")[-1]
        cand = V.sanitize_latin_name(f"{nm} ({tag})")
        while cand.lower() in seen:
          cand = V.sanitize_latin_name(f"{cand}_2")
        ft["name"] = cand
        kl = cand.lower()
      seen[kl] = True

  # Attach parent_unit_name to L2 (from L1) and L3 (from L2)
  for child_lvl, parent_lvl in ((2, 1), (3, 2)):
    parents = by_lvl[parent_lvl]
    children = by_lvl[child_lvl]
    if not parents or not children:
      continue
    p_geoms = [p["geometry"] for p in parents]
    p_preps = [prep(g) for g in p_geoms]
    p_tree = STRtree(p_geoms)
    for ch in children:
      rp = ch["geometry"].representative_point()
      for ci in p_tree.query(rp):
        if p_preps[int(ci)].contains(rp):
          ch["parent_unit_name"] = parents[int(ci)]["name"]
          break
  return by_lvl


class SarayCensusReconciler:
  """Matches SARAY L1, L2, and L3 polygons against primary cached censuses."""

  def __init__(self):
    with open(os.path.join(ENUM_DIR, "saray_enumerations.json"), "r", encoding="utf-8") as fh:
      self.series = json.load(fh)
    # Normalise integer year keys in series
    self.series_int = {
      k: {int(y): float(v) for y, v in d.items() if v is not None and float(v) > 0}
      for k, d in self.series.items()
    }
    # Add republic-level 1926 USSR Census anchors from `saray_census_data` / `popstat_ussr-ethnic1926-*`
    self.series_int.setdefault("1926_kaz_assr", {1926: 6503006.0})
    self.series_int.setdefault("1926_uzb_ssr", {1926: float(5272801 - self.series_int.get("1926_tajik_ssr_1929", {}).get(1926, 1032216))})
    self.series_int.setdefault("1926_tkm_ssr", {1926: 1000914.0})
    if "1926_kirghiz_assr" in self.series_int:
      self.series_int["ussr_kg_republic"] = self.series_int["1926_kirghiz_assr"]

    # Preload legacy subadmin_meta_<yr>.json L1 values + centroids for historical/modern reconciliation
    self.legacy_by_yr = {}
    for fn in os.listdir(RASTERS_DIR):
      m = re.match(r"^subadmin_meta_(-?\d+)\.json$", fn, re.I)
      if not m:
        continue
      yr = int(m.group(1))
      with open(os.path.join(RASTERS_DIR, fn), "r", encoding="utf-8") as fh:
        d = json.load(fh)
      units = d.get("units", [])
      if isinstance(units, dict):
        units = list(units.values())
      id_pts = {}
      png_p = os.path.join(RASTERS_DIR, f"subadmin_id_{yr}.png")
      if os.path.exists(png_p) and 1870 <= yr <= 1991:
        try:
          grid = V.read_id_png(png_p)
          ys, xs = np.where(grid > 0)
          vals = grid[ys, xs]
          if vals.size:
            max_i = int(vals.max()) + 1
            cnts = np.bincount(vals, minlength=max_i)
            sum_y = np.bincount(vals, weights=ys, minlength=max_i)
            sum_x = np.bincount(vals, weights=xs, minlength=max_i)
            for uid_v in np.where(cnts > 0)[0]:
              if uid_v == 0:
                continue
              my = float(sum_y[uid_v] / cnts[uid_v])
              mx = float(sum_x[uid_v] / cnts[uid_v])
              id_pts[int(uid_v)] = (-180.0 + (mx + 0.5) * (360.0 / grid.shape[1]), 90.0 - (my + 0.5) * (180.0 / grid.shape[0]))
        except Exception:
          pass
      valid_u = []
      for u in units:
        if isinstance(u, dict) and u.get("population") is not None and float(u["population"]) > 0:
          u2 = dict(u)
          if int(u2.get("id", -1)) in id_pts:
            u2["_lonlat"] = id_pts[int(u2["id"])]
          valid_u.append(u2)
      if valid_u:
        self.legacy_by_yr[yr] = valid_u

    # Build normalized index over saray_enumerations keys for direct L1 matching
    self.imp_oblast_to_key = {
      "syr_darya_oblast": "imp_syr_darya",
      "samarkand_oblast": "imp_samarkand",
      "fergana_oblast": "imp_fergana",
      "semirechye_oblast": "imp_semirechye",
      "transcaspian_oblast": "imp_transcaspia",
      "akmolinsk_oblast": "imp_akmolinsk",
      "semipalatinsk_oblast": "imp_semipalatinsk",
      "turgay_oblast": "imp_turgay",
      "ural_oblast": "imp_uralsk",
      "astrakhan_governorate_bukey_inner_horde": "imp_bukey_horde",
    }

    self.sov_l1_series_map = self._build_sov_l1_map()
    self.afg_l1_series_map = self._build_afg_l1_map()
    self.uezds_1897 = self._load_1897_uezds()
    self.ussr_1939_raions = self._load_1939_raions()
    self.div_raions = self._load_division_raions()
    self.uzb_mod_adm2 = self._load_uzb_modern_adm2()
    self.afg_mod_adm2 = self._load_afg_modern_adm2()
    self.kgz_adm3 = self._load_kgz_adm3()
    self.kaz_adm3 = self._load_kaz_adm3()

  def _build_sov_l1_map(self):
    """Maps normalised Soviet/modern SARAY L1 names/endonyms to `saray_enumerations.json` keys."""
    pairs = [
      ("almaty city", "ussr_kz_almaty_city", "post_kz_almaty_city"),
      ("alma-ata city", "ussr_kz_almaty_city", "post_kz_almaty_city"),
      ("astana city", "post_kz_astana_city", "post_kz_astana_city"),
      ("astana", "post_kz_astana_city", "post_kz_astana_city"),
      ("tselinograd city", "post_kz_astana_city", "post_kz_astana_city"),
      ("shymkent city", "post_kz_shymkent_city", "post_kz_shymkent_city"),
      ("akmola", "ussr_kz_akmola", "post_kz_akmola"),
      ("akmolinsk", "ussr_kz_akmola", "post_kz_akmola"),
      ("tselinograd", "ussr_kz_akmola", "post_kz_akmola"),
      ("aktobe", "ussr_kz_aktobe", "post_kz_aktobe"),
      ("aktyubinsk", "ussr_kz_aktobe", "post_kz_aktobe"),
      ("almaty", "ussr_kz_almaty", "post_kz_almaty"),
      ("alma-ata", "ussr_kz_almaty", "post_kz_almaty"),
      ("atyrau", "ussr_kz_guryev", "post_kz_atyrau"),
      ("guryev", "ussr_kz_guryev", "post_kz_atyrau"),
      ("mangystau", "ussr_kz_mangystau", "post_kz_mangystau"),
      ("mangyshlak", "ussr_kz_mangystau", "post_kz_mangystau"),
      ("east kazakhstan", "ussr_kz_east_kazakhstan", "post_kz_east_kazakhstan"),
      ("zhambyl", "ussr_kz_zhambyl", "post_kz_zhambyl"),
      ("jambyl", "ussr_kz_zhambyl", "post_kz_zhambyl"),
      ("dzhambul", "ussr_kz_zhambyl", "post_kz_zhambyl"),
      ("west kazakhstan", "ussr_kz_west_kazakhstan", "post_kz_west_kazakhstan"),
      ("uralsk", "ussr_kz_west_kazakhstan", "post_kz_west_kazakhstan"),
      ("karaganda", "ussr_kz_karaganda", "post_kz_karaganda"),
      ("kyzylorda", "ussr_kz_kyzylorda", "post_kz_kyzylorda"),
      ("kzyl-orda", "ussr_kz_kyzylorda", "post_kz_kyzylorda"),
      ("kostanay", "ussr_kz_kostanay", "post_kz_kostanay"),
      ("kustanay", "ussr_kz_kostanay", "post_kz_kostanay"),
      ("pavlodar", "ussr_kz_pavlodar", "post_kz_pavlodar"),
      ("north kazakhstan", "ussr_kz_north_kazakhstan", "post_kz_north_kazakhstan"),
      ("semipalatinsk", "ussr_kz_semipalatinsk", "ussr_kz_semipalatinsk"),
      ("semey", "ussr_kz_semipalatinsk", "post_kz_abai"),
      ("abay", "post_kz_abai", "post_kz_abai"),
      ("south kazakhstan", "ussr_kz_south_kazakhstan", "post_kz_turkistan"),
      ("chimkent", "ussr_kz_south_kazakhstan", "post_kz_turkistan"),
      ("turkistan", "ussr_kz_south_kazakhstan", "post_kz_turkistan"),
      ("taldykorgan", "ussr_kz_taldykorgan", "ussr_kz_taldykorgan"),
      ("taldy-kurgan", "ussr_kz_taldykorgan", "ussr_kz_taldykorgan"),
      ("jetisu", "post_kz_jetisu", "post_kz_jetisu"),
      ("kokshetau", "ussr_kz_kokshetau", "ussr_kz_kokshetau"),
      ("kokchetav", "ussr_kz_kokshetau", "ussr_kz_kokshetau"),
      ("turgay", "ussr_kz_turgay", "ussr_kz_turgay"),
      ("zhezkazgan", "ussr_kz_zhezkazgan", "ussr_kz_zhezkazgan"),
      ("dzhezkazgan", "ussr_kz_zhezkazgan", "ussr_kz_zhezkazgan"),
      ("ulytau", "post_kz_ulytau", "post_kz_ulytau"),
      # UZB
      ("tashkent city", "ussr_uz_tashkent_city", "post_uz_tashkent_city"),
      ("tashkent", "ussr_uz_tashkent", "post_uz_tashkent"),
      ("andijan", "ussr_uz_andijan", "post_uz_andijan"),
      ("bukhara", "ussr_uz_bukhara", "post_uz_bukhara"),
      ("fergana", "ussr_uz_fergana", "post_uz_fergana"),
      ("jizzakh", "ussr_uz_jizzakh", "post_uz_jizzakh"),
      ("dzhizak", "ussr_uz_jizzakh", "post_uz_jizzakh"),
      ("karakalpak", "ussr_uz_karakalpakstan", "post_uz_karakalpakstan"),
      ("karakalpakstan", "ussr_uz_karakalpakstan", "post_uz_karakalpakstan"),
      ("kara-kalpak", "ussr_uz_karakalpakstan", "post_uz_karakalpakstan"),
      ("kashkadarya", "ussr_uz_kashkadarya", "post_uz_kashkadarya"),
      ("khorezm", "ussr_uz_khorezm", "post_uz_khorezm"),
      ("namangan", "ussr_uz_namangan", "post_uz_namangan"),
      ("navoi", "ussr_uz_navoi", "post_uz_navoi"),
      ("samarqand", "ussr_uz_samarkand", "post_uz_samarkand"),
      ("samarkand", "ussr_uz_samarkand", "post_uz_samarkand"),
      ("syrdarya", "ussr_uz_syrdarya", "post_uz_syrdarya"),
      ("sirdaryo", "ussr_uz_syrdarya", "post_uz_syrdarya"),
      ("surkhandarya", "ussr_uz_surkhandarya", "post_uz_surkhandarya"),
      # KGZ
      ("bishkek city", "ussr_kg_bishkek_city", "post_kg_bishkek_city"),
      ("frunze city", "ussr_kg_bishkek_city", "post_kg_bishkek_city"),
      ("osh city", "post_kg_osh_city", "post_kg_osh_city"),
      ("chuy", "ussr_kg_rrp_chuy", "post_kg_chuy"),
      ("frunze", "ussr_kg_rrp_chuy", "post_kg_chuy"),
      ("issyk-kul", "ussr_kg_issyk_kul", "post_kg_issyk_kul"),
      ("naryn", "ussr_kg_naryn", "post_kg_naryn"),
      ("tien-shan", "ussr_kg_naryn", "post_kg_naryn"),
      ("talas", "ussr_kg_talas", "post_kg_talas"),
      ("jalal-abad", "ussr_kg_jalal_abad", "post_kg_jalal_abad"),
      ("dzhalal-abad", "ussr_kg_jalal_abad", "post_kg_jalal_abad"),
      ("osh", "ussr_kg_osh", "post_kg_osh"),
      ("batken", "post_kg_batken", "post_kg_batken"),
      # TJK
      ("dushanbe city", "ussr_tj_dushanbe_city", "post_tj_dushanbe_city"),
      ("stalinabad city", "ussr_tj_dushanbe_city", "post_tj_dushanbe_city"),
      ("sughd", "ussr_tj_sughd", "post_tj_sughd"),
      ("leninabad", "ussr_tj_sughd", "post_tj_sughd"),
      ("gorno-badakhshan", "ussr_tj_gbao", "post_tj_gbao"),
      ("districtsofrepublicansubordination", "ussr_tj_rrp", "post_tj_rrp"),
      ("stalinabad", "ussr_tj_rrp", "post_tj_rrp"),
      ("khatlon", "post_tj_khatlon", "post_tj_khatlon"),
      ("kulyab", "ussr_tj_kulyab", "ussr_tj_kulyab"),
      ("kurgan-tyube", "ussr_tj_kurgan_tyube", "ussr_tj_kurgan_tyube"),
      ("garm", "ussr_tj_garm", "ussr_tj_garm"),
      # TKM
      ("ashgabat city", "ussr_tm_ashgabat_city", "post_tm_ashgabat_city"),
      ("ashkhabad city", "ussr_tm_ashgabat_city", "post_tm_ashgabat_city"),
      ("ahal", "ussr_tm_ahal", "post_tm_ahal"),
      ("ashkhabad", "ussr_tm_ahal", "post_tm_ahal"),
      ("turkmen", "ussr_tm_ahal", "post_tm_ahal"),
      ("kirghiz", "ussr_kg_rrp_chuy", "post_kg_chuy"),
      ("balkan", "ussr_tm_balkan", "post_tm_balkan"),
      ("krasnovodsk", "ussr_tm_balkan", "post_tm_balkan"),
      ("dashoguz", "ussr_tm_dashoguz", "post_tm_dashoguz"),
      ("tashauz", "ussr_tm_dashoguz", "post_tm_dashoguz"),
      ("lebap", "ussr_tm_lebap", "post_tm_lebap"),
      ("chardzhou", "ussr_tm_lebap", "post_tm_lebap"),
      ("mary", "ussr_tm_mary", "post_tm_mary"),
    ]
    return {norm_l1(k): (sv, pv) for k, sv, pv in pairs}

  def _build_afg_l1_map(self):
    """Maps normalised Afghanistan L1 names to ordered candidate `saray_enumerations.json` keys."""
    m = defaultdict(list)
    for k in self.series_int:
      if k.startswith(("afg_1946_", "afg_1979_", "post_afg_")):
        slug = k.split("_", 2)[2].replace("_", "")
        m[slug].append(k)
    extra = {
      "maidanwardak": ["post_afg_wardak", "afg_1979_wardak"],
      "wardak": ["post_afg_wardak", "afg_1979_wardak"],
      "sarepol": ["post_afg_sar_e_pol"],
      "jowzjanprovincepre1988": ["afg_1979_jowzjan"],
      "paktia": ["afg_1979_paktia", "post_afg_paktia"],
      "paktikaprovinces": ["post_afg_paktika"],
      "paktiyaprovincepre1979": ["afg_1979_paktia"],
      "paktiaprovince": ["afg_1979_paktia", "post_afg_paktia"],
      "paktikauruzgan": ["post_afg_paktika"],
      "kunarwithnuristan": ["afg_1979_kunar"],
      "kunarprovincewithnuristan": ["afg_1979_kunar"],
      "uruzganwithdaykundi": ["afg_1979_uruzgan"],
      "uruzganprovincewithdaykundi": ["afg_1979_uruzgan"],
      "parwanwithpanjshir": ["afg_1979_parwan"],
      "parwanprovincewithpanjshir": ["afg_1979_parwan"],
      "easternmashriqi": ["afg_1946_eastern"],
      "southernloyapaktia": ["afg_1946_southern"],
      "kandahargreaterkandahar": ["afg_1946_kandahar"],
      "kabulgreaterkabul": ["afg_1946_kabul"],
      "heratgreaterherat": ["afg_1946_herat"],
      "farahchakhansur": ["afg_1946_farah"],
      "maimana": ["afg_1946_maimana"],
      "mazarisharif": ["afg_1946_mazar"],
      "qataghan": ["afg_1946_kataghan"],
      "badakhshan": ["afg_1946_badakhshan", "afg_1979_badakhshan", "post_afg_badakhshan"],
      "ghazni": ["afg_1979_ghazni", "post_afg_ghazni"],
      "kabul": ["afg_1946_kabul", "afg_1979_kabul", "post_afg_kabul"],
      "balkh": ["afg_1979_balkh", "post_afg_balkh"],
      "samangan": ["afg_1979_samangan", "post_afg_samangan"],
      "laghman": ["afg_1979_laghman", "post_afg_laghman"],
    }
    for k, lst in extra.items():
      for sk in lst:
        if sk not in m[k]:
          m[k].append(sk)
    return dict(m)

  def _load_1897_uezds(self):
    """Loads 1897 Imperiia uezds with exact 1897 pop and parent oblast series."""
    out = {}
    p = os.path.join(RAW_DIR, "imperiia_1897_uezds_saray.geojson")
    if not os.path.exists(p):
      return out
    gj = json.load(open(p, "r", encoding="utf-8"))
    for ft in gj.get("features", []):
      pr = ft["properties"]
      slug = re.sub(r"[^a-z0-9]+", "_", pr["name"].lower()).strip("_")
      uid = f"SARAY_IMP1897_UEZD_{slug}"
      p_obl = pr.get("parent_oblast", "")
      p_slug = re.sub(r"[^a-z0-9]+", "_", p_obl.lower()).strip("_")
      # Map parent_oblast string to series key
      obl_map = {
        "Syr-Daryinskaya oblast": "imp_syr_darya",
        "Samarkandskaya oblast": "imp_samarkand",
        "Ferganskaya oblast": "imp_fergana",
        "Semirechenskaya oblast": "imp_semirechye",
        "Zakaspyskaya oblast": "imp_transcaspia",
        "Akmolinskaya oblast": "imp_akmolinsk",
        "Semipalatinskaya oblast": "imp_semipalatinsk",
        "Turgayskaya oblast": "imp_turgay",
        "Uralskaya oblast": "imp_uralsk",
        "Astrakhanskaya guberniya": "imp_bukey_horde",
      }
      out[uid] = {
        "pop_1897": float(pr["pop_1897"]),
        "parent_key": obl_map.get(p_obl) or obl_map.get(p_slug),
      }
    return out

  def _load_1939_raions(self):
    """Parses 1939 USSR Census Central Asian districts from `popstat_ussr-ethnic1939-districts.htm`."""
    p = os.path.join(CENSUS_DIR, "popstat_ussr-ethnic1939-districts.htm")
    out = {}
    if not os.path.exists(p):
      return out
    txt = open(p, "r", encoding="utf-8", errors="replace").read()
    p0 = txt.find("Казахская ССР")
    if p0 < 0:
      return out
    p1 = txt.find("Закавказ", p0)
    tp = FastTableParser()
    tp.feed(txt[max(0, p0 - 500):(p1 if p1 > 0 else p0 + 5_000_000)])
    for r in tp.rows:
      if len(r) < 2:
        continue
      val = parse_int_clean(r[1])
      if not val:
        continue
      raw0 = str(r[0] or "").strip()
      rl = raw0.lower()
      # Exclude village/settlement/district-center sub-rows ("с. Аксу (рц)", "пгт ...") and summary totals,
      # while KEEPING true raion headers ("Самаркандский (рц в г. Самарканде)") and cities ("г. Самарканд")
      if "(рц)" in rl or rl.startswith(("с. ", "п. ", "пгт ", "ст. ", "аул ", "к. ")) or any(
        skip in rl for skip in ("село", "прочие", "городские ", "сельские ", "райцентры", "итого", "всего")
      ):
        continue
      nm0 = re.sub(r"\([^)]*\)", "", raw0).strip()
      k1 = norm_key(nm0)
      if k1:
        out.setdefault(k1, val)
        k2 = re.sub(r"(uiskii|iiskii|skii|skiy|ckii|ckiy|sky|ovskii|evskii|nskii)$", "", k1)
        if k2:
          out.setdefault(k2, val)
      ks = norm_stem(nm0)
      if ks and len(ks) >= 4:
        out.setdefault(f"__stem__:{ks}", val)
    return out

  def _load_division_raions(self):
    """Loads multi-year rayon population series for KAZ, KGZ, TJK, TKM from pop-stat."""
    out = {}
    def _prefer_insert(d, key, yv, is_city_row):
      if not key:
        return
      prev = d.get(key)
      if prev is None:
        d[key] = (dict(yv), is_city_row)
      else:
        pyv, pcity = prev
        # Prefer non-city district rows over town-only rows, and richer/longer time spans
        if (pcity and not is_city_row) or (pcity == is_city_row and len(yv) > len(pyv)):
          d[key] = (dict(yv), is_city_row)

    for cc, fn in (
      ("KAZ", "popstat_kazakhstan-division.htm"),
      ("KGZ", "popstat_kyrgyzstan-division.htm"),
      ("TJK", "popstat_tajikistan-division.htm"),
      ("TKM", "popstat_turkmenistan-division.htm"),
    ):
      raw_key = {}
      raw_stem = {}
      _, rays = scd.load_popstat_division(fn)
      for _, cyr, lat, yv in rays:
        if not yv:
          continue
        is_c = any(s.strip().endswith((" ş.", " ш.", " г.", " қ.ә.", "ш.")) or s.strip().startswith(("г. ", "ш. ")) for s in (cyr, lat))
        for raw_s in (cyr, lat):
          k1 = norm_key(raw_s)
          if k1:
            _prefer_insert(raw_key, k1, yv, is_c)
            k2 = re.sub(r"(skii|skiy|ckii|ckiy|sky|ov|ev|sk)$", "", k1)
            _prefer_insert(raw_key, k2, yv, is_c)
          ks = norm_stem(raw_s)
          if ks and len(ks) >= 4:
            _prefer_insert(raw_stem, ks, yv, is_c)
      by_key = {k: v[0] for k, v in raw_key.items()}
      by_stem = {k: v[0] for k, v in raw_stem.items()}
      if cc == "TKM":
        for src_k, dst_k in (("gurbansoltanezheadindaki", "andalip"), ("tukmenala", "turkmenala"), ("koneurgenck", "konieurgenck")):
          if src_k in by_key:
            by_key[dst_k] = by_key[src_k]
      if cc == "KGZ" and "ozgon" in by_key:
        by_key["uzgen"] = by_key["ozgon"]
      if cc == "TJK" and "faizabod" in by_key:
        by_key["faizobod"] = by_key["faizabod"]
      out[cc] = (by_key, by_stem)
    return out

  def _load_uzb_modern_adm2(self):
    """Loads 2015/2020/2023/2025 Stat.uz district series from cached CityPop HTML + GeoNames."""
    out = {}
    p = os.path.join(CENSUS_DIR, "citypop_uzbekistan_admin_full.html")
    if os.path.exists(p):
      tp = FastTableParser()
      tp.feed(open(p, "r", encoding="utf-8", errors="replace").read())
      for r in tp.rows:
        if len(r) >= 6 and r[1] in ("District", "City"):
          anc = {}
          for ci, yr in ((2, 2015), (3, 2020), (4, 2023), (5, 2025)):
            v = parse_int_clean(r[ci])
            if v:
              anc[yr] = v
          if not anc:
            continue
          for part in re.split(r"[\[\]()/]", r[0]):
            k = norm_key(part)
            if k:
              out[k] = anc
    # Manual transliteration bridges for 4 spelling pairs
    for src_k, tgt_k in (("bagdod", "bogdod"), ("kasim", "kosim")):
      if tgt_k in out and src_k not in out:
        out[src_k] = out[tgt_k]
    return out

  def _load_afg_modern_adm2(self):
    """Loads NSIA/HDX COD-PS 398-district populations indexed by Dari/Pashto and phonetic Latin."""
    by_ar = {}
    by_lat = {}
    p = os.path.join(HB_CENSUS_DIR, "scraped_hdx_zenodo", "hdx_cod-ps-afg_afg_estimated_population_2027_dwg_202607_admin2.csv")
    if not os.path.exists(p):
      return by_ar, by_lat
    with open(p, "r", encoding="utf-8-sig") as fh:
      for row in csv.DictReader(fh):
        val = parse_int_clean(row.get("Total Estimated Population 2027"))
        if not val:
          continue
        ar = norm_arabic(row.get("adm2_name1"))
        if ar:
          by_ar[ar] = val
        lat = norm_afg_spell(row.get("adm2_name"))
        if lat:
          by_lat[lat] = val
    # Two spelling bridges between geoBoundaries AFG_ADM2 and HDX COD-PS
    if norm_afg_spell("Reg") in by_lat:
      by_lat[norm_afg_spell("Registan")] = by_lat[norm_afg_spell("Reg")]
    if norm_afg_spell("Yaftal-i-Sufla") in by_lat:
      val_y = by_lat[norm_afg_spell("Yaftal-i-Sufla")]
      by_lat[norm_afg_spell("Yaftal-e Sufla")] = val_y
      by_lat["yeftlesufle"] = val_y
    return by_ar, by_lat

  def _load_kgz_adm3(self):
    """Loads 2009 and 2022 KGZ aiyl aimak census populations from `popstat_kyrgyzstan-census.htm`."""
    out = {}
    p = os.path.join(CENSUS_DIR, "popstat_kyrgyzstan-census.htm")
    if not os.path.exists(p):
      return out
    tp = FastTableParser()
    tp.feed(open(p, "r", encoding="utf-8", errors="replace").read())
    for r in tp.rows:
      if len(r) < 4:
        continue
      p09, p22 = parse_int_clean(r[2]), parse_int_clean(r[3])
      anc = {}
      if p09:
        anc[2009] = p09
      if p22:
        anc[2022] = p22
      if not anc:
        continue
      for col in (r[0], r[1]):
        k = norm_key(col)
        if k:
          out.setdefault(k, anc)
          ks = norm_stem(col)
          if ks and len(ks) >= 4:
            out.setdefault(f"__stem__:{ks}", anc)
        # Also index last word for eponymous patronymics (e.g. "А. Дуйшеев")
        toks = [x for x in re.split(r"[\s.]+", col.strip()) if len(x) >= 4]
        if toks:
          kt = norm_key(toks[-1])
          if kt:
            out.setdefault(kt, anc)
          kts = norm_stem(toks[-1])
          if kts and len(kts) >= 4:
            out.setdefault(f"__stem__:{kts}", anc)
    return out

  def _load_kaz_adm3(self):
    """Loads 1989/1999/2009/2021 KAZ rural okrug census series from `popstat_kazakhstan-census*.htm`."""
    out = {}
    spec = (
      ("popstat_kazakhstan-census1999.htm", 1989, 1999),
      ("popstat_kazakhstan-census2009.htm", 1999, 2009),
      ("popstat_kazakhstan-census2021.htm", 2009, 2021),
    )
    for fn, y1, y2 in spec:
      p = os.path.join(CENSUS_DIR, fn)
      if not os.path.exists(p):
        continue
      tp = FastTableParser()
      tp.feed(open(p, "r", encoding="utf-8", errors="replace").read())
      for r in tp.rows:
        if len(r) < 3:
          continue
        v1, v2 = parse_int_clean(r[1]), parse_int_clean(r[2])
        if not (v1 or v2):
          continue
        k = norm_key(r[0])
        if not k:
          continue
        anc = out.setdefault(k, {})
        if v1:
          anc[y1] = v1
        if v2:
          anc[y2] = v2
        ks = norm_stem(r[0])
        if ks and len(ks) >= 4:
          out.setdefault(f"__stem__:{ks}", anc)
    return out

  def lookup_l1(self, arg0_ft, arg1_yr):
    """Resolves credible ADM1 population `(pop, rel, src, enum_yr, method, uncert)`."""
    yr = int(arg1_yr)
    uid = str(arg0_ft.get("entity_uid") or "")
    nm = str(arg0_ft.get("name") or "")
    endo = str(arg0_ft.get("endonym") or "")

    # 1. Russian Empire Oblasts (1870..1924)
    if uid.startswith("SARAY_IMP1897_") and 1870 <= yr <= 1924:
      slug = uid[len("SARAY_IMP1897_"):]
      sk = self.imp_oblast_to_key.get(slug)
      if sk and sk in self.series_int:
        pop, sy, rel = log_interp_bounded(self.series_int[sk], yr, arg2_max_gap=28)
        if pop is not None:
          return pop, rel, "1897_imperial_census_and_1913_yearbook", sy, "primary_census", (5.0 if rel == "enumerated" else 10.0)

    # 2. Afghanistan Provinces (1940..2026)
    if uid.startswith(("SARAY_AFG_A1_", "SARAY_AFG_", "SARAY_AFG63_")) and yr >= 1925:
      nk = norm_l1(nm)
      cands = self.afg_l1_series_map.get(nk, [])
      if cands:
        # Select era-appropriate series key first, falling back to merged compatible series
        merged = {}
        for sk in cands:
          if sk not in self.series_int:
            continue
          if yr <= 1963 and sk.startswith("afg_1946_"):
            merged.update(self.series_int[sk])
          elif yr >= 1964 and not sk.startswith("afg_1946_"):
            merged.update(self.series_int[sk])
        if not merged:
          for sk in cands:
            merged.update(self.series_int.get(sk, {}))
        pop, sy, rel = log_interp_bounded(merged, yr, arg2_max_gap=22)
        if pop is not None:
          return pop, rel, "afghanistan_cso_nsia_statoids_hdx", sy, "primary_census_or_nsia", (8.0 if rel == "enumerated" else 12.0)

    # 3. Early Soviet SSRs / ASSRs / AOs (1920..1940)
    if 1918 <= yr <= 1940:
      if uid == "SARAY_KAZ_ASSR":
        rep_key = "1926_kaz_assr"
      elif uid == "SARAY_TURK_ASSR":
        rep_key = "1920_turkestan_assr"
      elif uid in ("SARAY_KIRG_ASSR", "SARAY_KIRG_ASSR_20", "SARAY_ALASH"):
        rep_key = "1926_kaz_assr"
      elif uid.startswith("SARAY_UZB_SSR"):
        rep_key = "1926_uzb_ssr"
      elif uid in ("SARAY_TKM_SSR_24", "SARAY_TKM_SSR"):
        rep_key = "1926_tkm_ssr"
      elif uid.startswith("SARAY_KGZ_SSR_") and uid in ("SARAY_KGZ_SSR_24", "SARAY_KGZ_SSR_26"):
        rep_key = "1926_kirghiz_assr"
      elif uid == "SARAY_KGZ_SSR" and yr <= 1938:
        rep_key = "1926_kirghiz_assr"
      elif uid.startswith("SARAY_TJK_SSR"):
        rep_key = "1926_tajik_ssr_1929"
      elif uid == "SARAY_SOV_KARAKALPAK":
        rep_key = "1926_karakalpak_ao"
      else:
        rep_key = None
      if rep_key and rep_key in self.series_int:
        pop, sy, rel = log_interp_bounded(self.series_int[rep_key], yr, arg2_max_gap=18)
        if pop is not None:
          src_tag = "1920_all_russian_census" if rep_key == "1920_turkestan_assr" else "1926_all_union_ussr_census"
          return pop, rel, src_tag, sy, "direct_census", 6.0

    # 4. Soviet & Modern Central Asian L1 (1920..2026)
    if yr >= 1918:
      k_clean = norm_l1(nm)
      k_endo = norm_l1(endo)
      for cand in (k_clean, k_endo):
        if cand in self.sov_l1_series_map:
          sk_sov, sk_post = self.sov_l1_series_map[cand]
          sk = sk_post if (yr >= 1991 and sk_post in self.series_int) else sk_sov
          anc = dict(self.series_int.get(sk, {}))
          # Bridge USSR series cleanly across 1990-1991 transition when post series overlaps 1989
          if yr <= 1991 and sk_post in self.series_int:
            for py, pv in self.series_int[sk_post].items():
              if py <= 1995 and py not in anc:
                anc[py] = pv
          pop, sy, rel = log_interp_bounded(anc, yr, arg2_max_gap=18)
          if pop is not None:
            src = "ussr_all_union_censuses_1926_1989" if yr <= 1991 else "central_asia_national_statistics_1991_2026"
            return pop, rel, src, sy, "direct_census", (5.0 if rel == "enumerated" else 8.0)

    # 4. Legacy root subadmin_meta_<yr>.json spatial/name fallback (1870..2026)
    leg_units = self.legacy_by_yr.get(yr, [])
    if leg_units:
      nk_target = norm_key(nm)
      for lu in leg_units:
        if norm_key(lu.get("name")) == nk_target:
          return float(lu["population"]), "enumerated", str(lu.get("source") or "saray_census_data"), int(lu.get("source_year") or yr), "primary_census_reconciled", 6.0
      g_ft = arg0_ft.get("geometry")
      if g_ft is not None:
        for lu in leg_units:
          ll = lu.get("_lonlat")
          if ll and g_ft.contains(Point(ll[0], ll[1])):
            return float(lu["population"]), "enumerated", str(lu.get("source") or "saray_census_data"), int(lu.get("source_year") or yr), "legacy_meta_spatial_reconciled", 8.0

    return None, "unenumerated", str(arg0_ft.get("source") or "attested_hgis"), yr, "unenumerated", None

  def lookup_l2(self, arg0_ft, arg1_yr):
    """Resolves credible ADM2 population `(pop, rel, src, enum_yr, method, uncert)`."""
    yr = int(arg1_yr)
    uid = str(arg0_ft.get("entity_uid") or "")
    nm = str(arg0_ft.get("name") or "")
    endo = str(arg0_ft.get("endonym") or "")

    # 1. 1897 Russian Empire Uezds (1867..1924)
    if uid.startswith("SARAY_IMP1897_UEZD_") and uid in self.uezds_1897:
      info = self.uezds_1897[uid]
      pop97 = info["pop_1897"]
      pkey = info.get("parent_key")
      if yr == 1897:
        return round(pop97), "enumerated", "1897_russian_empire_census_imperiia", 1897, "direct_census", 5.0
      if pkey and pkey in self.series_int and 1897 in self.series_int[pkey]:
        p_anc = self.series_int[pkey]
        p_yr, _, _ = log_interp_bounded(p_anc, yr, arg2_max_gap=28)
        if p_yr:
          scaled = max(500, int(round(pop97 * (p_yr / p_anc[1897]))))
          rel = "enumerated" if abs(yr - 1897) <= 5 else "interpolated"
          return scaled, rel, "1897_russian_empire_census_ratio_1913", 1897, "ratio_scaled_census", (6.0 if rel == "enumerated" else 10.0)
      if abs(yr - 1897) <= 15:
        rel = "enumerated" if abs(yr - 1897) <= 5 else "interpolated"
        return round(pop97), rel, "1897_russian_empire_census_imperiia", 1897, "direct_census", 8.0

    # 2. Soviet & Modern KAZ/KGZ/TJK/TKM ADM2
    m_cc = re.match(r"^SARAY_(?:SOV_RAION_)?(KAZ|KGZ|TJK|TKM)_", uid)
    if m_cc:
      cc = m_cc.group(1)
      by_key, by_stem = self.div_raions.get(cc, ({}, {}))
      anc = None
      for raw_s in (endo, nm):
        k = norm_key(raw_s)
        k2 = re.sub(r"(skii|skiy|ckii|ckiy|sky|ov|ev|sk)$", "", k)
        anc = by_key.get(k) or by_key.get(k2)
        if anc:
          break
      if anc is None:
        for raw_s in (endo, nm):
          ks = norm_stem(raw_s)
          if ks in by_stem:
            anc = by_stem[ks]
            break
      if anc:
        pop, sy, rel = log_interp_bounded(anc, yr, arg2_max_gap=15)
        if pop is not None:
          src = f"popstat_{cc.lower()}_division_census"
          return pop, rel, src, sy, "direct_census", (5.0 if rel == "enumerated" else 8.0)

      # 1939 USSR Census Raions fallback for early Soviet period (1945..1954)
      if 1935 <= yr <= 1954:
        for raw_s in (endo, nm):
          k = norm_key(raw_s)
          k2 = re.sub(r"(uiskii|iiskii|skii|skiy|ckii|ckiy|sky)$", "", k)
          ks = norm_stem(raw_s)
          val39 = self.ussr_1939_raions.get(k) or self.ussr_1939_raions.get(k2) or (self.ussr_1939_raions.get(f"__stem__:{ks}") if ks and len(ks) >= 4 else None)
          if val39:
            return val39, "interpolated", "1939_ussr_census_districts", 1939, "direct_census", 9.0

    # 3. Uzbekistan Soviet (1939) & Modern (2000..2026 Stat.uz/CityPopulation)
    if uid.startswith("SARAY_SOV_RAION_UZB_") and 1935 <= yr <= 1954:
      for raw_s in (endo, nm):
        k = norm_key(raw_s)
        k2 = re.sub(r"(uiskii|iiskii|skii|skiy|ckii|ckiy|sky)$", "", k)
        ks = norm_stem(raw_s)
        val39 = self.ussr_1939_raions.get(k) or self.ussr_1939_raions.get(k2) or (self.ussr_1939_raions.get(f"__stem__:{ks}") if ks and len(ks) >= 4 else None)
        if val39:
          return val39, "interpolated", "1939_ussr_census_districts", 1939, "direct_census", 9.0

    if uid.startswith("SARAY_UZB_A2_") and yr >= 2000:
      for raw_s in (nm, endo):
        k = norm_key(raw_s)
        anc = self.uzb_mod_adm2.get(k)
        if anc:
          pop, sy, rel = log_interp_bounded(anc, yr, arg2_max_gap=15)
          if pop is not None:
            return pop, rel, "stat_uz_citypopulation_admin2", sy, "official_statistical_series", (5.0 if rel == "enumerated" else 9.0)

    # 4. Afghanistan Modern ADM2 (2012..2026 NSIA / HDX COD-PS)
    if uid.startswith("SARAY_AFG_A2_") and yr >= 2012:
      by_ar, by_lat = self.afg_mod_adm2
      ar_k = norm_arabic(endo)
      lat_k = norm_afg_spell(nm)
      val26 = by_ar.get(ar_k) or by_lat.get(lat_k)
      if val26:
        # Scale by provincial/national ratio when parent AFG L1 series exists
        p_nm = str(arg0_ft.get("parent_unit_name") or "")
        p_cands = self.afg_l1_series_map.get(norm_l1(p_nm), [])
        p_slug = next((sk for sk in p_cands if sk.startswith("post_afg_") and sk in self.series_int and 2026 in self.series_int[sk]), None)
        if p_slug and p_slug in self.series_int and 2026 in self.series_int[p_slug]:
          p_anc = self.series_int[p_slug]
          p_yr, _, _ = log_interp_bounded(p_anc, yr, arg2_max_gap=15)
          if p_yr:
            scaled = max(500, int(round(val26 * (p_yr / p_anc[2026]))))
            rel = "enumerated" if abs(yr - 2026) <= 4 else "interpolated"
            return scaled, rel, "afg_nsia_hdx_cod_ps_admin2", 2026, "nsia_district_projection", (8.0 if rel == "enumerated" else 12.0)
        rel = "enumerated" if abs(yr - 2026) <= 4 else "interpolated"
        return val26, rel, "afg_nsia_hdx_cod_ps_admin2", 2026, "nsia_district_projection", 10.0

    return None, "unenumerated", str(arg0_ft.get("source") or "attested_hgis"), yr, "unenumerated", None

  def lookup_l3(self, arg0_ft, arg1_yr):
    """Resolves credible ADM3 population for KGZ aiyl aimaks and KAZ rural okrugs."""
    yr = int(arg1_yr)
    uid = str(arg0_ft.get("entity_uid") or "")
    nm = str(arg0_ft.get("name") or "")
    endo = str(arg0_ft.get("endonym") or "")

    if uid.startswith("SARAY_KGZ_A3_") and yr >= 1994:
      for raw_s in (endo, nm):
        k = norm_key(raw_s)
        anc = self.kgz_adm3.get(k) or self.kgz_adm3.get(re.sub(r"(nskii|skii|skiy)$", "", k))
        if not anc:
          toks = [x for x in re.split(r"[\s.()]+", raw_s) if len(x) >= 4]
          if toks:
            kt = norm_key(toks[-1])
            anc = self.kgz_adm3.get(kt) or self.kgz_adm3.get(f"__stem__:{norm_stem(toks[-1])}")
        if not anc:
          ks = norm_stem(raw_s)
          if ks and len(ks) >= 4:
            anc = self.kgz_adm3.get(f"__stem__:{ks}")
        if anc:
          pop, sy, rel = log_interp_bounded(anc, yr, arg2_max_gap=15)
          if pop is not None:
            return pop, rel, "kyrgyzstan_nsc_census_2009_2022_adm3", sy, "direct_census", (5.0 if rel == "enumerated" else 9.0)

    if uid.startswith("SARAY_KAZ_A3_") and yr >= 1991:
      for raw_s in (endo, nm):
        k = norm_key(raw_s)
        anc = self.kaz_adm3.get(k) or self.kaz_adm3.get(f"__stem__:{norm_stem(raw_s)}")
        if anc:
          pop, sy, rel = log_interp_bounded(anc, yr, arg2_max_gap=15)
          if pop is not None:
            return pop, rel, "kazakhstan_bns_census_1999_2009_2021_adm3", sy, "direct_census", (5.0 if rel == "enumerated" else 9.0)

    return None, "unenumerated", str(arg0_ft.get("source") or "attested_hgis"), yr, "unenumerated", None


_ORIG_RASTERISE_GEOM = V.rasterise_geometries_vectorised


def fast_absorb_inland_exclaves(arg0_id_grid, arg1_uid_to_unit=None, arg2_max_exclave_px=35, arg3_land_ratio=0.70):
  """Slice-bounded O(N) variant of `V.absorb_inland_exclaves`."""
  from scipy import ndimage

  fg = arg0_id_grid > 0
  if not np.any(fg):
    return arg0_id_grid
  ys, xs = np.where(fg)
  r0 = max(0, int(ys.min()) - 1)
  r1 = min(V.GRID_H, int(ys.max()) + 2)
  c0 = max(0, int(xs.min()) - 1)
  c1 = min(V.GRID_W, int(xs.max()) + 2)
  sub = arg0_id_grid[r0:r1, c0:c1]
  sh, sw = sub.shape
  uid_meta = arg1_uid_to_unit if isinstance(arg1_uid_to_unit, dict) else {}

  slices = ndimage.find_objects(sub)
  uids = np.unique(sub)
  uids = uids[uids > 0]
  for uid in uids:
    uid_int = int(uid)
    u = uid_meta.get(uid_int, {})
    if u.get("is_attested_exclave") or u.get("is_island"):
      continue
    if uid_int - 1 >= len(slices):
      continue
    usl = slices[uid_int - 1]
    if usl is None:
      continue
    ur0, ur1 = max(0, usl[0].start - 1), min(sh, usl[0].stop + 1)
    uc0, uc1 = max(0, usl[1].start - 1), min(sw, usl[1].stop + 1)
    sub_u = sub[ur0:ur1, uc0:uc1]
    ush, usw = sub_u.shape
    mask = (sub_u == uid_int)
    lbl, n_comp = ndimage.label(mask)
    if n_comp <= 1:
      continue
    sizes = np.bincount(lbl.ravel())
    main_cid = int(np.argmax(sizes[1:])) + 1
    comp_slices = ndimage.find_objects(lbl)
    for cid in range(1, n_comp + 1):
      if cid == main_cid or int(sizes[cid]) > int(arg2_max_exclave_px):
        continue
      csl = comp_slices[cid - 1]
      if csl is None:
        continue
      sr0, sr1 = max(0, csl[0].start - 1), min(ush, csl[0].stop + 1)
      sc0, sc1 = max(0, csl[1].start - 1), min(usw, csl[1].stop + 1)
      win_lbl = lbl[sr0:sr1, sc0:sc1]
      win_ids = sub_u[sr0:sr1, sc0:sc1]
      cm = (win_lbl == cid)
      pts = np.argwhere(cm)
      nbr_counts = {}
      nbr_zero = 0
      nbr_other = 0
      for py, px in pts:
        for dy, dx in ((-1, 0), (1, 0), (0, -1), (0, 1)):
          ny, nx = py + dy, px + dx
          if 0 <= ny < win_ids.shape[0] and 0 <= nx < win_ids.shape[1]:
            if cm[ny, nx]:
              continue
            nid = int(win_ids[ny, nx])
            if nid == 0:
              nbr_zero += 1
            elif nid != uid_int:
              nbr_other += 1
              nbr_counts[nid] = nbr_counts.get(nid, 0) + 1
      tot_b = nbr_other + nbr_zero
      if tot_b > 0 and (nbr_other / float(tot_b)) >= float(arg3_land_ratio) and nbr_counts:
        best_nbr = max(nbr_counts, key=nbr_counts.get)
        win_ids[cm] = best_nbr
  return arg0_id_grid


def fast_rasterise_geometries_vectorised(
  arg0_units,
  arg1_land_mask=None,
  arg2_min_non_island_px=4,
  arg3_max_hole_px=80,
  arg4_survey_lines=None,
):
  """Preserves compact urban districts at L2/L3 while keeping rasterisation fast."""
  min_px = 1 if (arg0_units and len(arg0_units) > 200) else arg2_min_non_island_px
  return _ORIG_RASTERISE_GEOM(
    arg0_units,
    arg1_land_mask=arg1_land_mask,
    arg2_min_non_island_px=min_px,
    arg3_max_hole_px=arg3_max_hole_px,
    arg4_survey_lines=arg4_survey_lines,
  )


V.absorb_inland_exclaves = fast_absorb_inland_exclaves
V.rasterise_geometries_vectorised = fast_rasterise_geometries_vectorised


def build_attestation_ledger():
  """Builds honest SARAY ADM1/2/3 attestation ledger across -10000..2026."""
  return [
    {
      "year_start": -10000,
      "year_end": -600,
      "adm1": "unattested",
      "adm2": "unattested",
      "adm3": "unattested",
      "reason": "Pre-state Palaeolithic, Jeitun/Kelteminar Neolithic, BMAC/Andronovo Bronze Age, and early nomadic Iron Age horizons across Central Asia and Afghanistan lack attested sub-administrative divisions prior to Achaemenid satrapal administration.",
    },
    {
      "year_start": -500,
      "year_end": 650,
      "adm1": "attested",
      "adm2": "unattested",
      "adm3": "unattested",
      "reason": "Achaemenid satrapies, Seleucid/Greco-Bactrian eparchies, Kushan/Sasanian provinces, and Saka/Kangju steppe domains attested at ADM1 from Barrington/Tarn/Briant/HGIS plates; local districts lack primary boundary geometry.",
    },
    {
      "year_start": 651,
      "year_end": 999,
      "adm1": "attested",
      "adm2": "unattested",
      "adm3": "unattested",
      "reason": "Tang Anxi/Beiting protectorates (CHGIS 741 CE), Abbasid/Samanid Khurasan & Transoxiana provinces (Al-Muqaddasi 985 CE), and Oghuz/Kimek steppe domains attested at ADM1.",
    },
    {
      "year_start": 1000,
      "year_end": 1709,
      "adm1": "attested",
      "adm2": "unattested",
      "adm3": "unattested",
      "reason": "Al-Muqaddasi rustaqs/provinces, Qarakhanid/Khwarazmian/Chagatai/Timurid uluses, early Kazakh Juzes, and Mughal Kabul/Qandahar subahs attested at ADM1; lower districts lack complete contemporaneous cartography.",
    },
    {
      "year_start": 1710,
      "year_end": 1866,
      "adm1": "attested",
      "adm2": "attested_partial",
      "adm3": "unattested",
      "reason": "Kazakh Three Juzes + Bukey Horde, Kokand, Bukhara, Khiva, and Durrani/Barakzai Afghan provinces attested at ADM1; Kokand/Bukhara/Khiva/Afghan Turkestan bekstvos & vilayats attested at ADM2 from Bregel (2003), Becker (1968), and Lee (1996); nomadic Kazakh steppe and early Afghanistan districts lack ADM2/ADM3 polygons.",
    },
    {
      "year_start": 1867,
      "year_end": 1924,
      "adm1": "attested",
      "adm2": "attested",
      "adm3": "unattested",
      "reason": "Russian Turkestan & Steppe General-Governorate oblasts (Imperiia 1897 HGIS) + Bukhara/Khiva/Afghanistan provinces at ADM1; 45 Russian Empire uezds (georeferenced Wikimedia 1897 SVG clipped to Imperiia 1897 oblasts with exact 1897 Census totals) plus Bukhara beks & Khiva bekstvos at ADM2; rural volosti (ADM3) lack complete vector boundaries.",
    },
    {
      "year_start": 1925,
      "year_end": 1944,
      "adm1": "attested",
      "adm2": "unattested",
      "adm3": "unattested",
      "reason": "Early Soviet National Delimitation SSRs, ASSRs, AOs, and okrugs (Kazakh, Uzbek, Turkmen, Kirghiz, Tajik, Karakalpak) plus Afghan provinces attested at ADM1; frequent 1925-1944 okrug/raion boundary reorganisations preclude complete ADM2/ADM3 vector reconstruction.",
    },
    {
      "year_start": 1945,
      "year_end": 1991,
      "adm1": "attested",
      "adm2": "unattested",
      "adm3": "unattested",
      "reason": "Full Soviet Central Asia ADM1 hierarchy (republic oblasts, ASSRs, AOs, RRP, republican cities across KAZ/UZB/TKM/KGZ/TJK plus Afghan provinces) attested from USSR 1939/1959/1970/1979/1989 censuses and Afghan 1946/1979 estimates; historical 1945-1991 Soviet raion (ADM2) and selsoviet (ADM3) polygon GIS is unavailable (modern 2022/2023 GADM4.1/geoBoundaries and post-2004 Afghan districts are not back-projected).",
    },
    {
      "year_start": 1992,
      "year_end": 2026,
      "adm1": "attested",
      "adm2": "attested",
      "adm3": "attested_partial",
      "reason": "Complete ADM1 (77-85 regions/provinces) & post-Soviet ADM2 across KAZ, UZB, TKM, KGZ, TJK (1992-2026) and Afghanistan (398 districts attested 2004-2026) with Bureau of National Statistics, Stat.uz, NSC KGZ, TajStat, and NSIA Afghanistan populations. Attested ADM3 covers 1,497 polygons across KGZ aiyl aimaks (NSC/HDX COD-AB + 2009/2022 census), KAZ rural okrugs (OSM + 1999/2009/2021 census), UZB mahallas/QFYs (OSM partial), and TJK jamoats (OSM 29 named jamoats; GADM4.1 TJK_3 excluded due to 360 unnamed 'n.a.' features). Turkmenistan and Afghanistan have no comprehensive public ADM3 boundary GIS; KGZ high-mountain uninhabited state parcels lack aiyl aimak names.",
    },
  ]


def main():
  """Executes full SARAY Protocol 9.0 ADM1/2/3 enumeration & rasterisation pipeline."""
  t0 = time.time()
  enums_only = ("--enums-only" in sys.argv)
  print("[SARAY_ADM123] Loading shard & land mask...", flush=True)
  recs = load_shard_records()
  land_mask = None if enums_only else V.load_domain_land_mask(SVEA_ROOT)
  reconciler = SarayCensusReconciler()
  print(f"[SARAY_ADM123] Loaded {len(recs)} shard entities in {time.time() - t0:.1f}s", flush=True)

  canon_l1_years = [y for y in V.get_canonical_hyde_years() if y >= -500]
  # L2 attested epochs: 1750..1920 (Khanate beks & 1897 uezds) + 1992..2026 (post-Soviet & 2004+ AFG ADM2)
  canon_l2_years = [1750, 1800, 1820, 1830, 1840, 1850, 1860, 1870, 1880, 1890, 1900, 1910, 1920, 1992, 1995, 1999, 2000, 2005, 2009, 2010, 2015, 2020, 2021, 2022, 2024, 2026]
  # L3 attested epochs: post-independence 1992..2026
  canon_l3_years = [1992, 1999, 2000, 2005, 2009, 2010, 2015, 2020, 2021, 2022, 2024, 2026]
  # Rebuild root rasters for all updated epochs (1000..2026) alongside rasters/adm1/
  rebuild_root_years = {y for y in canon_l1_years if 1000 <= y <= 2026}

  enum_records = []
  all_eval_years = sorted(set(canon_l1_years) | set(canon_l2_years) | set(canon_l3_years))

  for yr in all_eval_years:
    by_lvl = active_features_for_year(recs, yr)
    for lvl, feats in by_lvl.items():
      if not feats:
        continue
      lookup_fn = reconciler.lookup_l1 if lvl == 1 else (reconciler.lookup_l2 if lvl == 2 else reconciler.lookup_l3)
      for ft in feats:
        pop, rel, src, eyr, method, uncert = lookup_fn(ft, yr)
        ft["population"] = pop
        ft["population_reliability"] = rel
        ft["enumeration_source"] = src
        ft["enumeration_year"] = eyr
        ft["enumeration_method"] = method
        ft["uncertainty_pct"] = uncert
        if pop is not None and (lvl in (1, 2) or yr in (1999, 2009, 2021, 2022, 2024)):
          enum_records.append({
            "year": yr,
            "adm_level": lvl,
            "entity_uid": ft["entity_uid"],
            "name": ft["name"],
            "parent_unit_name": ft.get("parent_unit_name", ""),
            "population": round(float(pop), 2),
            "population_reliability": rel,
            "enumeration_source": src,
            "enumeration_year": eyr,
            "enumeration_method": method,
            "uncertainty_pct": uncert,
          })

    # Write L1 raster in rasters/adm1/ + upgraded root raster for 1870..2026
    if not enums_only and yr in canon_l1_years and by_lvl[1]:
      units_l1 = []
      for idx, ft in enumerate(by_lvl[1], 1):
        units_l1.append({
          "id": idx,
          "code": ft["entity_uid"],
          "name": ft["name"],
          "geometry": ft["geometry"],
          "adm_level": 1,
          "entity_uid": ft["entity_uid"],
          "population": ft["population"],
          "population_reliability": ft["population_reliability"],
          "enumeration_source": ft["enumeration_source"],
          "enumeration_year": ft["enumeration_year"],
          "enumeration_method": ft["enumeration_method"],
          "uncertainty_pct": ft["uncertainty_pct"],
          "source": ft["source"],
          "source_year": ft["enumeration_year"],
          "border_source": "primary_hgis",
          "is_island": ft["is_island"],
          "is_city_state": ft["is_city_state"],
          "is_survey_border": False,
          "historically_invariant_border": (yr >= 1936),
        })
      id_grid = V.rasterise_geometries_vectorised(units_l1, arg1_land_mask=land_mask, arg2_min_non_island_px=4, arg3_max_hole_px=80)
      if np.any(id_grid > 0):
        srcs = sorted({u["source"] for u in units_l1})
        adm1_dir = os.path.join(RASTERS_DIR, "adm1")
        os.makedirs(adm1_dir, exist_ok=True)
        vrb.write_enriched_subadmin_meta(
          id_grid, units_l1,
          os.path.join(adm1_dir, f"subadmin_adm1_id_{yr}.png"),
          os.path.join(adm1_dir, f"subadmin_adm1_meta_{yr}.json"),
          "SARAY", yr, srcs, arg8_extra={"adm_level": 1},
        )
        if yr in rebuild_root_years:
          png_r = os.path.join(RASTERS_DIR, f"subadmin_id_{yr}.png")
          meta_r = os.path.join(RASTERS_DIR, f"subadmin_meta_{yr}.json")
          vrb.write_enriched_subadmin_meta(id_grid, units_l1, png_r, meta_r, "SARAY", yr, srcs)
          if yr in (1000, 1500, 1800, 1880, 1900, 1930, 1950, 1980, 2000, 2024):
            qa_out = os.path.join(QA_DIR, f"saray_subadmin_{yr}.png")
            V.render_subadmin_qa_visual("SARAY", yr, png_r, meta_r, qa_out)

    if not enums_only and yr in canon_l2_years and by_lvl[2]:
      vrb.build_level_raster_from_features("SARAY", yr, 2, by_lvl[2], land_mask)

    if not enums_only and yr in canon_l3_years and by_lvl[3]:
      vrb.build_level_raster_from_features("SARAY", yr, 3, by_lvl[3], land_mask)

    if yr in (-500, 660, 1000, 1500, 1800, 1900, 1930, 1950, 1980, 2000, 2024):
      l1_pop = sum(1 for u in by_lvl[1] if u.get("population") is not None)
      l2_pop = sum(1 for u in by_lvl[2] if u.get("population") is not None)
      l3_pop = sum(1 for u in by_lvl[3] if u.get("population") is not None)
      print(f"  [yr={yr:5d}] L1={len(by_lvl[1]):3d} (enum={l1_pop}) | L2={len(by_lvl[2]):4d} (enum={l2_pop}) | L3={len(by_lvl[3]):5d} (enum={l3_pop})", flush=True)

  # Enrich all existing root subadmin_meta_<yr>.json (-500..2026) with entity_uid + vrb provenance tags
  for yr in ([] if enums_only else [y for y in V.get_canonical_hyde_years() if y >= -500]):
    meta_p = os.path.join(RASTERS_DIR, f"subadmin_meta_{yr}.json")
    if not os.path.exists(meta_p):
      continue
    with open(meta_p, "r", encoding="utf-8") as fh:
      md = json.load(fh)
    units = md.get("units", [])
    by_lvl = active_features_for_year(recs, yr)
    sh_by_l1 = {norm_l1(f["name"]): f for f in by_lvl[1]}
    sh_by_k = {norm_key(f["name"]): f for f in by_lvl[1]}
    used_names = set()
    enriched_units = []
    for u in sorted([x for x in units if isinstance(x, dict)], key=lambda x: -(x.get("pixel_count") or 0)):
      raw_nm = str(u.get("name") or "")
      match = sh_by_l1.get(norm_l1(raw_nm)) or sh_by_k.get(norm_key(raw_nm))
      if match:
        u["entity_uid"] = match["entity_uid"]
        if u.get("population") is not None:
          _, rel, src_e, eyr_e, meth_e, unc_e = reconciler.lookup_l1(match, yr)
          if rel != "unenumerated":
            u["population_reliability"] = rel
            u["enumeration_source"] = src_e
            u["enumeration_year"] = eyr_e
            u["enumeration_method"] = meth_e
            u["uncertainty_pct"] = unc_e
      cand = V.sanitize_latin_name(raw_nm)
      if cand in used_names:
        cand = V.sanitize_latin_name(f"{cand} ({u.get('code') or u.get('id')})")
      used_names.add(cand)
      u["name"] = cand
      u["adm_level"] = 1
      enriched_units.append(vrb.enrich_unit_metadata(u, yr))
    enriched_units.sort(key=lambda x: int(x.get("id") or 0))
    md["units"] = enriched_units
    with open(meta_p, "w", encoding="utf-8") as fh:
      json.dump(md, fh, indent=2, ensure_ascii=False)

  att_rows = build_attestation_ledger()
  att_path, enum_path = vrb.write_adm_attestation_and_enumerations("SARAY", att_rows, enum_records)
  print(f"[SARAY_ADM123] Done in {time.time() - t0:.1f}s -> {att_path}, {enum_path} ({len(enum_records)} enum records)", flush=True)


if __name__ == "__main__":
  main()
