"""Builds CASTLE Protocol 9.0 ADM1/ADM2/ADM3 rasters, enriched root rasters, attestation, and enumerations."""

import csv
import datetime
import io
import json
import math
import os
import re
import sys
import time
import unicodedata
import zipfile

from bs4 import BeautifulSoup
import numpy as np
from PIL import Image
import shapefile
from shapely import wkt
from shapely.geometry import shape
from shapely.strtree import STRtree

THIS_DIR = os.path.dirname(os.path.abspath(__file__))
CASTLE_DIR = os.path.abspath(os.path.join(THIS_DIR, "..", ".."))
SHARED_POP = os.path.abspath(os.path.join(CASTLE_DIR, "..", "_shared"))
SVEA_ROOT = os.path.abspath(os.path.join(SHARED_POP, "..", "..", "..", ".."))
CENSUS_CACHE = os.path.join(CASTLE_DIR, "_shared", "_census_cache")
RAW_SOURCES = os.path.join(THIS_DIR, "raw_sources")
ENUM_DIR = os.path.join(THIS_DIR, "enumerations")
RASTER_ROOT = os.path.join(THIS_DIR, "rasters")
SHARD_PATH = os.path.join(SVEA_ROOT, "histmap", "2.data_cleaning", "atlas_subadmin", "shards", "CASTLE.jsonl")

for _p in (
  SHARED_POP,
  os.path.join(SVEA_ROOT, "histmap", "2.data_cleaning", "atlas_subadmin"),
):
  if _p not in sys.path:
    sys.path.insert(0, _p)

import subadmin_common as sc
import viscount_adm123_raster_builder as vrb
import viscount_subadmin_utils as V

vrb.SVEA_ROOT = SVEA_ROOT

TARGET_YEARS = [
  -100, 1, 100, 200, 300, 400, 500, 600, 700, 800, 900, 1000,
  1100, 1200, 1300, 1400, 1500, 1600, 1650, 1670, 1700, 1710, 1720, 1750,
  1800, 1850, 1870, 1880, 1890, 1900, 1910, 1920, 1925, 1930, 1935, 1940, 1944, 1945,
  1950, 1955, 1960, 1965, 1970, 1975, 1980, 1985, 1990, 1995,
  2000, 2005, 2008, 2010, 2015, 2020, 2024, 2025, 2026,
]

#Canonical year -> minute offset helper (epoch = 1970-01-01 or 0 AD via uf_time)
import uf_time


def _year_to_ts(arg0_year):
  """Returns mid-year UF minute timestamp matching shard event timelines."""
  return int(uf_time.date_to_ts(int(arg0_year), 7, 1))


def _norm_key(arg0_text):
  """Normalises Latin name into lowercase alphanumeric comparison key."""
  s = str(arg0_text or "").strip().lower()
  for a, b in (("ō", "o"), ("ū", "u"), ("ā", "a"), ("ē", "e"), ("ī", "i"), ("ŏ", "o"), ("ŭ", "u"), ("·", "")):
    s = s.replace(a, b)
  return re.sub(r"[^a-z0-9]", "", s)


def _norm_kj(arg0_text):
  """Normalises CJK compatibility ideographs (e.g. U+FA10) into canonical NFKC form."""
  return unicodedata.normalize("NFKC", str(arg0_text or "").strip())


def _norm_kp_name(arg0_text):
  """Normalises McCune-Reischauer and Revised Romanization North Korean county names."""
  s = unicodedata.normalize("NFKD", str(arg0_text or "")).encode("ascii", "ignore").decode("ascii").lower()
  s = re.sub(r"\([^)]*\)|\[[^\]]*\]", "", s)
  s = re.sub(r"\s+(direct-controlled city|special city|metropolitan city|capital city|county|city|district|area)$", "", s.strip())
  s = re.sub(r"-(gun|si|kuyok|guyok|gu|kun|do)$", "", s.strip())
  s = re.sub(r"[^a-z0-9]", "", s)
  for a, b in (("ph", "p"), ("kh", "k"), ("th", "t"), ("ch", "j"), ("yeo", "yo"), ("eo", "o"), ("eu", "u")):
    s = s.replace(a, b)
  if s.startswith(("ry", "ny")):
    s = s[1:]
  for a, b in (("g", "k"), ("d", "t"), ("b", "p"), ("r", "n"), ("l", "n")):
    s = s.replace(a, b)
  return s


def _strip_type_suffix(arg0_name):
  """Strips parenthetical readings, bracket notes, and administrative suffixes cleanly."""
  s = str(arg0_name or "").strip()
  s = re.sub(r"\([^)]*\)", "", s)
  s = re.sub(r"\[[^\]]*\]", "", s)
  s = re.sub(r"-(si|gun|kun|gu|kuyok|ku|do|fu)$", "", s.strip(), flags=re.I)
  s = re.sub(
    r"\s+(Direct-Controlled City|Directly-Governed Municipality|Metropolitan City|Special Self-Governing Province|Special Self-Governing City|Special City|Province|Prefecture|City|District|County|Town|Village|Ward|Subprefecture|Area)$",
    "",
    s.strip(),
    flags=re.I,
  )
  return _norm_key(s)


def _load_shard_snapshots():
  """Loads `shards/CASTLE.jsonl` once and indexes active geometries per entity."""
  entities = []
  with open(SHARD_PATH, "r", encoding="utf-8") as fh:
    for ln in fh:
      rec = json.loads(ln)
      tl = sorted(rec.get("timeline", []), key=lambda e: e["ts"])
      parsed_tl = []
      prev_g = None
      for idx, ev in enumerate(tl):
        raw_g = ev.get("geom")
        if raw_g == "SAME":
          g = prev_g
        elif raw_g is not None:
          g = wkt.loads(raw_g) if isinstance(raw_g, str) else shape(raw_g)
        else:
          g = None
        prev_g = g
        parsed_tl.append({
          "ts": int(ev["ts"]),
          "name": ev.get("name"),
          "endonym": ev.get("endonym"),
          "adm_level": int(ev.get("adm_level") or rec.get("adm_level") or 1),
          "source": ev.get("source"),
          "state_id": ev.get("state_id"),
          "geom": g,
        })
      entities.append({
        "entity_uid": rec["entity_uid"],
        "adm_level": int(rec.get("adm_level") or 1),
        "is_island": bool(rec.get("is_island", False)),
        "timeline": parsed_tl,
      })
  return entities


def _active_features_at(arg0_entities, arg1_year, arg2_adm_level):
  """Returns list of active feature dicts at `arg1_year` and `arg2_adm_level` from shard."""
  ts = _year_to_ts(arg1_year)
  out = []
  for ent in arg0_entities:
    tl = ent["timeline"]
    if not tl:
      continue
    #Binary-scan latest event <= ts
    picked = None
    for ev in tl:
      if ev["ts"] <= ts:
        picked = ev
      else:
        break
    if picked is None or picked["geom"] is None or int(picked["adm_level"]) != int(arg2_adm_level):
      continue
    out.append({
      "entity_uid": ent["entity_uid"],
      "name": picked["name"],
      "endonym": picked.get("endonym") or "",
      "adm_level": int(arg2_adm_level),
      "source": picked.get("source") or "",
      "state_id": picked.get("state_id"),
      "is_island": ent["is_island"],
      "geometry": picked["geom"],
    })
  return out


def _interp_series(arg0_series, arg1_year):
  """Returns exact or interpolated `(value, method, source_year)` from `{year: pop}` dict."""
  if not arg0_series:
    return None
  pts = sorted((int(k), float(v)) for k, v in arg0_series.items() if v is not None and float(v) > 0)
  if not pts:
    return None
  if int(arg1_year) in dict(pts):
    return dict(pts)[int(arg1_year)], "exact", int(arg1_year)
  y_min, y_max = pts[0][0], pts[-1][0]
  if arg1_year < y_min or arg1_year > y_max:
    return None
  for i in range(len(pts) - 1):
    y0, p0 = pts[i]
    y1, p1 = pts[i + 1]
    if y0 < arg1_year < y1:
      f = (arg1_year - y0) / float(y1 - y0)
      val = round(p0 * ((p1 / p0) ** f) if (p0 > 0 and p1 > 0) else (p0 + f * (p1 - p0)))
      return float(val), "interpolated", (y0 if f <= 0.5 else y1)
  return None


def _parse_int_cell(arg0_val):
  """Parses comma-formatted primary integer string cell cleanly, ignoring bracketed/parenthetical footnotes or trailing numbers."""
  s = re.sub(r"\[[^\]]*\]|\([^)]*\)", " ", str(arg0_val or ""))
  m = re.search(r"([0-9][0-9,]*)", s)
  return float(int(m.group(1).replace(",", ""))) if m else None


def _load_adm1_supplement_series():
  """Loads provincial/regional reconstruction & census series for Korea, DPRK, and Japan."""
  series = {
    "jp": {}, "jp_hist": {}, "kr": {}, "kp": {}, "chosen_13": {},
    "joseon_paldo": {}, "kuni_1700_1721": {}, "kuni_kokudaka_1697": {},
  }

  # 1. Tokugawa Kuni 1600..1873 (closes 1650/1670/1710 Japan interpolation gaps cleanly)
  p1600 = os.path.join(ENUM_DIR, "jp_tokugawa_kuni_1600_1700.json")
  p1721 = os.path.join(ENUM_DIR, "jp_tokugawa_kuni_1721_1873.json")
  d16 = json.load(open(p1600, "r", encoding="utf-8"))
  d17 = json.load(open(p1721, "r", encoding="utf-8"))
  for k, v in d16.items():
    if k != "_metadata" and isinstance(v, dict):
      if v.get("kokudaka_1697"):
        series["kuni_kokudaka_1697"][_norm_key(k)] = float(v["kokudaka_1697"])
      for yr_s in ("1600", "1700"):
        if v.get(yr_s):
          series["kuni_1700_1721"].setdefault(_norm_key(k), {})[int(yr_s)] = float(v[yr_s])
  for k, v in d17.items():
    if k != "_metadata" and isinstance(v, dict):
      for yr_s, pop in v.items():
        if str(yr_s).isdigit() and pop:
          series["kuni_1700_1721"].setdefault(_norm_key(k), {})[int(yr_s)] = float(pop)

  # 1a. Attested Amami Islands (Michinoshima) survey series from wp_jp_edo_ja.html (1670..1852)
  amami_series = {1670: 31377.0, 1706: 49472.0, 1725: 62304.0, 1772: 74910.0, 1800: 74593.0, 1826: 77667.0, 1852: 85125.0}
  for ak in ("amami", "amamiislands", "amamiislandssatsuma", "amamidistrict"):
    series["kuni_1700_1721"][ak] = amami_series

  # 1b. Japan Prefectures 1873..2025 & Chosen 13 Provinces 1910..1944 (including 1925, 1935, 1944)
  jp_hist = json.load(open(os.path.join(ENUM_DIR, "jp_prefectures_1873_2025.json"), "r", encoding="utf-8"))
  for k, v in jp_hist.items():
    if k != "_metadata" and isinstance(v, dict):
      pops = {int(yr_s): float(pop) for yr_s, pop in v.items() if str(yr_s).isdigit() and pop}
      if pops:
        series["jp_hist"][_strip_type_suffix(k)] = pops
        series["jp_hist"][_norm_key(k)] = pops

  kr_hist = json.load(open(os.path.join(ENUM_DIR, "kr_kp_enumerations_1789_2025.json"), "r", encoding="utf-8"))
  kr_prov_aliases = {
    "northchungcheong": ("chungcheongbuk", "chungbuk"),
    "southchungcheong": ("chungcheongnam", "chungnam"),
    "northjeolla": ("jeollabuk", "jeonbuk", "jeonbukstate"),
    "southjeolla": ("jeollanam", "jeonnam"),
    "northgyeongsang": ("gyeongsangbuk", "gyeongbuk"),
    "southgyeongsang": ("gyeongsangnam", "gyeongnam"),
    "kangwon": ("gangwon", "gangwonstate"),
    "gangwon": ("kangwon", "gangwonstate"),
    "jeju": ("jejudo", "jejuspecialselfgoverningprovince"),
  }
  for k, v in kr_hist.get("chosen_13_1925_1944", {}).items():
    if isinstance(v, dict):
      pops = {int(yr_s): float(pop) for yr_s, pop in v.items() if str(yr_s).isdigit() and pop}
      if pops:
        st = _strip_type_suffix(k)
        series["chosen_13"][st] = pops
        series["chosen_13"][_norm_key(k)] = pops
        for al in kr_prov_aliases.get(st, ()):
          series["chosen_13"][al] = pops
  for yr_s, pmap in kr_hist.get("joseon_paldo_1669_1882", {}).items():
    if str(yr_s).isdigit() and isinstance(pmap, dict):
      for prov, pop in pmap.items():
        if pop:
          series["joseon_paldo"].setdefault(_strip_type_suffix(prov), {})[int(yr_s)] = float(pop)
          series["joseon_paldo"].setdefault(_norm_key(prov), {})[int(yr_s)] = float(pop)
  # Bridge 1519..1657 Joseon national Hojeok totals (bridging 1600 AD) using 1669 Paldo shares
  paldo_1669 = kr_hist.get("joseon_paldo_1669_1882", {}).get("1669", {})
  paldo_1669_tot = sum(float(v) for v in paldo_1669.values() if v)
  if paldo_1669_tot > 0:
    for yr_s, nat_pop in kr_hist.get("joseon_national_1519_1657", {}).items():
      if str(yr_s).isdigit() and nat_pop:
        for prov, p69 in paldo_1669.items():
          if p69:
            val = round(float(nat_pop) * (float(p69) / paldo_1669_tot))
            series["joseon_paldo"].setdefault(_strip_type_suffix(prov), {})[int(yr_s)] = float(val)
            series["joseon_paldo"].setdefault(_norm_key(prov), {})[int(yr_s)] = float(val)

  # 2. Modern Japan Prefectures (1945..2026 including Okinawa USCAR 1945..1972)
  jp_j5 = sc.load_json5(os.path.join(CASTLE_DIR, "4.modern_censuses", "1.japan_after_1945", "japan_after_1945.json5"))
  for rk, rv in jp_j5.get("regions", {}).items():
    nm = re.sub(r"^\d+\.\s*", "", rv.get("name", ""))
    pops = {int(y): float(p) for y, p in rv.get("population", {}).items()}
    series["jp"][_strip_type_suffix(nm)] = pops
    series["jp"][_norm_key(nm)] = pops

  # 3. South Korea Provinces (1953..2026)
  kr_j5 = sc.load_json5(os.path.join(CASTLE_DIR, "4.modern_censuses", "2.south_korea_after_1953", "south_korea_after_1953.json5"))
  for rk, rv in kr_j5.get("regions", {}).items():
    nm = re.sub(r"^\d+\.\s*", "", rv.get("name", ""))
    pops = {int(y): float(p) for y, p in rv.get("population", {}).items()}
    st = _strip_type_suffix(nm)
    series["kr"][st] = pops
    series["kr"][_norm_key(nm)] = pops
    for al in kr_prov_aliases.get(st, ()):
      series["kr"][al] = pops

  # 4. North Korea Provinces (1953..2026 UN/CSB/Eberstadt-Banister series closing 1953..1979)
  kp_j5 = sc.load_json5(os.path.join(CASTLE_DIR, "4.modern_censuses", "3.north_korea_after_1953", "north_korea_after_1953.json5"))
  kp_alias = {
    "chagangdo": ("chagang", "chagangprovince"),
    "hamgyongbukto": ("northhamgyong", "northhamgyongprovince", "hamgyongbuk"),
    "hamgyongnamdo": ("southhamgyong", "southhamgyongprovince", "hamgyongnam"),
    "hwanghaebukto": ("northhwanghae", "northhwanghaeprovince", "hwanghaebuk"),
    "hwanghaenamdo": ("southhwanghae", "southhwanghaeprovince", "hwanghaenam"),
    "kangwondo": ("kangwon", "kangwonprovince"),
    "pyonganbukto": ("northpyongan", "northpyonganprovince", "pyonganbuk"),
    "pyongannamdo": ("southpyongan", "southpyonganprovince", "pyongannam"),
    "pyongyang": ("pyongyang", "pyongyangspecialcity", "pyongyangdirectcontrolled", "pyongyangdirectcontrolledcity"),
    "rason": ("rason", "rasonspecialcity", "rajinsonbong", "rajinsonbongspecialcity"),
    "ryanggang": ("ryanggang", "ryanggangprovince", "ryanggangdo"),
    "nampo": ("nampo", "nampho", "nampometropolitancity", "nampodirectcontrolled", "nampospecialcity"),
    "kaesong": ("kaesong", "kaesongspecialcity"),
  }
  for rk, rv in kp_j5.get("regions", {}).items():
    nm = re.sub(r"^\d+\.\s*", "", rv.get("name", ""))
    nk = _norm_key(nm)
    st = _strip_type_suffix(nm)
    pops = {int(y): float(p) for y, p in rv.get("population", {}).items()}
    series["kp"][nk] = pops
    series["kp"][st] = pops
    for al in kp_alias.get(nk, ()) + kp_alias.get(st, ()):
      series["kp"][al] = pops
  if "northhwanghae" in series["kp"] and "southhwanghae" in series["kp"]:
    nhw, shw = series["kp"]["northhwanghae"], series["kp"]["southhwanghae"]
    series["kp"]["hwanghae"] = {y: nhw[y] + shw[y] for y in nhw if y in shw}
  # Supplement DPRK 1980..1987 (Eberstadt-Banister) & 2008 subcities (Nampo, Kaesong)
  for yr_s, eb_map in kr_hist.get("dprk_1980_1987_eb1992", {}).items():
    if str(yr_s).isdigit() and isinstance(eb_map, dict):
      y_int = int(yr_s)
      for pnm, val in eb_map.items():
        if val:
          st_p = _strip_type_suffix(pnm)
          for ak in (st_p, _norm_key(pnm)) + kp_alias.get(st_p, ()):
            series["kp"].setdefault(ak, {}).setdefault(y_int, float(val))
  for pnm, val in kr_hist.get("dprk_2008_subcities", {}).items():
    if val:
      st_p = _strip_type_suffix(pnm)
      for ak in (st_p, _norm_key(pnm)) + kp_alias.get(st_p, ()):
        series["kp"].setdefault(ak, {}).setdefault(2008, float(val))
  ezo_s = series["kuni_1700_1721"].get("ezochi", {1600: 24802.0, 1700: 13800.0, 1721: 15615.0})
  ryu_s = series["kuni_1700_1721"].get("ryukyu", {1600: 98158.0, 1700: 141187.0, 1721: 167671.0})
  for ek in ("matsumaedomainoshima", "matsumaedomain", "matsumae", "ezomagistracy", "hokkaidokaitakushi", "andokakizakiezo"):
    series["kuni_1700_1721"][ek] = ezo_s
  for rk in ("ryukyukingdom", "ryukyudomain", "ryukyu"):
    series["kuni_1700_1721"][rk] = ryu_s
  return series


def _parse_wp_edo_han_tables():
  """Parses all attested Shumon-aratame-cho Han domain population tables from wp_jp_edo_ja.html."""
  p = os.path.join(RAW_SOURCES, "wp_jp_edo_ja.html")
  if not os.path.exists(p):
    return {}
  soup = BeautifulSoup(open(p, "r", encoding="utf-8", errors="replace").read(), "html.parser")
  han_hdr_keys = {
    "金沢藩": [("kanazawadomain", 2)],
    "仙台藩": [("sendaidomain", 2), ("ichinosekidomain", 3)],
    "熊本藩": [("kumamotodomain", 2)],
    "萩藩": [("hagidomain", 2)],
    "佐賀藩": [("sagadomain", 2)],
    "岡山藩": [("okayamadomain", 2)],
    "若松藩": [("wakamatsudomain", 2)],
    "高知藩": [("kochidomain", 2)],
    "久保田藩": [("kubotadomain", 2)],
    "盛岡藩": [("moriokadomain", 2)],
    "米沢藩": [("yonezawadomain", 2)],
    "宇和島藩": [("uwajimadomain", 2)],
    "弘前藩": [("hirosakidomain", 2)],
    "津和野藩": [("tsuwanodomain", 2)],
  }
  out = {}
  cur_h = ""
  for el in soup.find_all(["h2", "h3", "h4", "table"]):
    if el.name in ("h2", "h3", "h4"):
      cur_h = el.get_text(" ", strip=True)
    elif el.name == "table":
      matched = None
      for hkw, specs in han_hdr_keys.items():
        if hkw in cur_h:
          matched = specs
          break
      if not matched:
        continue
      trs = el.find_all("tr")
      if len(trs) < 5:
        continue
      hdr = [c.get_text(" ", strip=True) for c in trs[0].find_all(["th", "td"])]
      if "西暦" not in hdr or "15歳以上" in str(hdr) or "男子" in str(hdr):
        continue
      #Find all (yr_col, pop_col, domain_key) groups in multi-column side-by-side tables
      yr_cols = [i for i, h in enumerate(hdr) if h == "西暦"]
      for tr in trs[1:]:
        cs = [c.get_text(" ", strip=True) for c in tr.find_all(["th", "td"])]
        if len(cs) < 3:
          continue
        for bi, yc in enumerate(yr_cols):
          if yc >= len(cs):
            continue
          ym = re.search(r"(1[678]\d{2})", cs[yc])
          if not ym:
            continue
          yr_v = int(ym.group(1))
          if len(yr_cols) > 1 and bi > 0:
            #Multi-block side-by-side table (e.g., Sendai/Ichinoseki, Kochi, Wakamatsu, Yonezawa)
            if "仙台藩" in cur_h:
              for off, dk in ((1, "sendaidomain"), (2, "ichinosekidomain")):
                if yc + off < len(cs):
                  pv = _parse_int_cell(cs[yc + off])
                  if pv and pv > 2000000:
                    raise ValueError(f"Implausible Tokugawa domain pop for {dk} ({yr_v}): {pv} from {cs[yc + off]!r}")
                  if pv and pv > 5000:
                    out.setdefault(dk, {}).setdefault(yr_v, float(pv))
            else:
              dk = matched[0][0]
              if yc + 1 < len(cs):
                pv = _parse_int_cell(cs[yc + 1])
                if pv and pv > 2000000:
                  raise ValueError(f"Implausible Tokugawa domain pop for {dk} ({yr_v}): {pv} from {cs[yc + 1]!r}")
                if pv and pv > 5000:
                  out.setdefault(dk, {}).setdefault(yr_v, float(pv))
          else:
            for dk, col_idx in matched:
              ci = yc + (col_idx - 1) if col_idx > 1 else yc + 1
              if ci < len(cs):
                pv = _parse_int_cell(cs[ci])
                if pv and pv > 2000000:
                  raise ValueError(f"Implausible Tokugawa domain pop for {dk} ({yr_v}): {pv} from {cs[ci]!r}")
                if pv and pv > 5000:
                  out.setdefault(dk, {}).setdefault(yr_v, float(pv))
  if "wakamatsudomain" in out:
    out["aizudomain"] = out["wakamatsudomain"]
  if "kochidomain" in out:
    out["tosadomain"] = out["kochidomain"]
  if "kubotadomain" in out:
    out["akitadomain"] = out["kubotadomain"]
  if "hirosakidomain" in out:
    out["tsugarudomain"] = out["hirosakidomain"]
  return out


def _load_adm2_enumerations():
  """Parses Japan (1995..2025), South Korea (1980..2025), North Korea (2008), and Tokugawa Han enumerations."""
  # 1. Japan ADM2 from citypop_japan_admin.html WITH parent Prefecture disambiguation
  jp_soup = BeautifulSoup(open(os.path.join(CENSUS_CACHE, "citypop_japan_admin.html"), "r", encoding="utf-8").read(), "html.parser")
  jp_tbl = jp_soup.find_all("table")[0]
  jp_hdr = [th.get_text(" ", strip=True) for th in jp_tbl.find_all("tr")[0].find_all(["th", "td"])]
  jp_yr_cols = []
  for ci, h in enumerate(jp_hdr):
    m = re.search(r"(\d{4})-\d{2}-\d{2}", h)
    if m:
      jp_yr_cols.append((ci, int(m.group(1))))

  jp_adm2_by_p1_kj = {}
  jp_adm2_by_p1_nm = {}
  jp_adm2_by_kj_list = {}
  jp_adm2_by_nm = {}
  cur_p1_jp = ""
  for tr in jp_tbl.find_all("tr")[1:]:
    tds = [td.get_text(" ", strip=True) for td in tr.find_all(["th", "td"])]
    if len(tds) < 10:
      continue
    nm, st, native = tds[0], tds[1], _norm_kj(tds[2])
    if any(k in st for k in ("Prefecture", "Metropolis", "Circuit")) and "Subprefecture" not in st:
      p_clean = nm.replace("ō", "o").replace("Ō", "O").split("[")[0].strip()
      if p_clean.lower() == "gumma":
        p_clean = "Gunma"
      cur_p1_jp = _strip_type_suffix(p_clean)
      continue
    if not any(k in st for k in ("City", "District", "Subprefecture", "Special Wards")):
      continue
    pops = {}
    for ci, yr in jp_yr_cols:
      val = _parse_int_cell(tds[ci])
      if val is not None:
        pops[yr] = val
    if pops:
      jp_adm2_by_p1_kj[(cur_p1_jp, native)] = pops
      jp_adm2_by_p1_nm[(cur_p1_jp, _strip_type_suffix(nm))] = pops
      jp_adm2_by_kj_list.setdefault(native, []).append(pops)
      jp_adm2_by_nm.setdefault(_strip_type_suffix(nm), []).append((cur_p1_jp, st, native, pops))
  jp_adm2_by_kj_unique = {k: v[0] for k, v in jp_adm2_by_kj_list.items() if len(v) == 1}
  if ("tokyo", "東京都区部") in jp_adm2_by_p1_kj:
    jp_adm2_by_p1_kj[("tokyo", "特別区部")] = jp_adm2_by_p1_kj[("tokyo", "東京都区部")]
    jp_adm2_by_kj_unique["特別区部"] = jp_adm2_by_p1_kj[("tokyo", "東京都区部")]
  if ("fukuoka", "筑紫郡") in jp_adm2_by_p1_kj:
    jp_adm2_by_p1_kj[("fukuoka", "那珂川市")] = jp_adm2_by_p1_kj[("fukuoka", "筑紫郡")]

  # 2. South Korea ADM2 from citypop_southkorea_admin.html (grouped by parent ADM1 + bracket aliases)
  kr_soup = BeautifulSoup(open(os.path.join(CENSUS_CACHE, "citypop_southkorea_admin.html"), "r", encoding="utf-8").read(), "html.parser")
  kr_tbl = kr_soup.find_all("table")[0]
  kr_hdr = [th.get_text(" ", strip=True) for th in kr_tbl.find_all("tr")[0].find_all(["th", "td"])]
  kr_yr_cols = []
  for ci, h in enumerate(kr_hdr):
    m = re.search(r"(\d{4})-\d{2}-\d{2}", h)
    if m:
      kr_yr_cols.append((ci, int(m.group(1))))

  kr_p1_alias = {
    "chungcheongbuk": "northchungcheong",
    "chungcheongnam": "southchungcheong",
    "gyeongsangbuk": "northgyeongsang",
    "gyeongsangnam": "southgyeongsang",
    "jeollabuk": "northjeolla",
    "jeollanam": "southjeolla",
  }
  kr_adm1_statuses = {
    "Metropolitan City", "Province", "Special City",
    "Special Self-Governing City", "Special Self-Governing Province",
    "Special Autonomous City", "Special Autonomous Province",
  }
  kr_adm2_by_ko = {}
  kr_adm2_by_p1_ko = {}
  kr_adm2_by_nm = {}
  kr_true_p1_by_ko = {}
  kr_true_p1_by_nm = {}
  cur_p1 = ""
  for tr in kr_tbl.find_all("tr")[1:]:
    tds = [td.get_text(" ", strip=True) for td in tr.find_all(["th", "td"])]
    if len(tds) < 10:
      continue
    nm, st, native = tds[0], tds[1], _norm_kj(tds[2])
    pops = {}
    for ci, yr in kr_yr_cols:
      val = _parse_int_cell(tds[ci])
      if val is not None:
        pops[yr] = val
    if st == "Republic":
      cur_p1 = ""
      continue
    if st in kr_adm1_statuses:
      cur_p1 = _strip_type_suffix(nm)
      cur_p1 = kr_p1_alias.get(cur_p1, cur_p1)
      if nm.startswith("Sejong") and pops:
        kr_adm2_by_ko.setdefault(native, []).append((st, nm, pops))
        kr_adm2_by_p1_ko.setdefault((cur_p1, native), pops)
        kr_adm2_by_nm.setdefault(_strip_type_suffix(nm), []).append((cur_p1, native, pops))
        kr_adm2_by_nm.setdefault("yeongi", []).append((cur_p1, native, pops))
      continue
    if pops:
      kr_adm2_by_ko.setdefault(native, []).append((cur_p1, nm, pops))
      kr_adm2_by_p1_ko[(cur_p1, native)] = pops
      kr_adm2_by_nm.setdefault(_strip_type_suffix(nm), []).append((cur_p1, native, pops))
      kr_true_p1_by_ko.setdefault(native, set()).add(cur_p1)
      kr_true_p1_by_nm.setdefault(_strip_type_suffix(nm), set()).add(cur_p1)
      for bm in re.findall(r"\[([^\]]+)\]", nm):
        bkey = _strip_type_suffix(bm)
        if bkey:
          kr_adm2_by_nm.setdefault(bkey, []).append((cur_p1, native, pops))
          kr_adm2_by_p1_ko.setdefault((cur_p1, bkey), pops)
          kr_true_p1_by_nm.setdefault(bkey, set()).add(cur_p1)

  # 3. North Korea ADM2 2008 Census from citypop_northkorea_admin.html (grouped by parent ADM1 + MR/RR normaliser)
  kp_soup = BeautifulSoup(open(os.path.join(CENSUS_CACHE, "citypop_northkorea_admin.html"), "r", encoding="utf-8").read(), "html.parser")
  kp_tbl = kp_soup.find_all("table")[0]
  kp_adm1_statuses = {"Province", "Centrally Governed City", "Special City", "Metropolitan City", "Capital City"}
  kp_adm2_by_ko = {}
  kp_adm2_by_p1_ko = {}
  kp_adm2_by_nm = {}
  kp_adm2_by_mr = {}
  kp_adm2_by_p1_mr = {}
  kp_2008_prov_sums = {}
  cur_p1_kp = ""
  for tr in kp_tbl.find_all("tr")[1:]:
    tds = [td.get_text(" ", strip=True) for td in tr.find_all(["th", "td"])]
    if len(tds) < 4:
      continue
    nm, st, native = tds[0], tds[1], _norm_kj(tds[2])
    val = _parse_int_cell(tds[3])
    if st in kp_adm1_statuses or "rname" in str(tr.get("class", [])):
      cur_p1_kp = _strip_type_suffix(nm)
      if cur_p1_kp in ("nampo", "nampho", "pyongyang", "rason") and val is not None:
        kp_adm2_by_ko.setdefault(native, []).append((cur_p1_kp, nm, {2008: val}))
        kp_adm2_by_p1_ko[(cur_p1_kp, native)] = {2008: val}
        kp_adm2_by_mr.setdefault(_norm_kp_name(nm), []).append((cur_p1_kp, native, {2008: val}))
        kp_adm2_by_p1_mr[(cur_p1_kp, _norm_kp_name(nm))] = {2008: val}
        kp_2008_prov_sums[cur_p1_kp] = kp_2008_prov_sums.get(cur_p1_kp, 0.0) + val
      continue
    if val is not None:
      kp_adm2_by_ko.setdefault(native, []).append((cur_p1_kp, nm, {2008: val}))
      kp_adm2_by_p1_ko[(cur_p1_kp, native)] = {2008: val}
      kp_adm2_by_nm.setdefault(_strip_type_suffix(nm), []).append((cur_p1_kp, native, {2008: val}))
      kp_adm2_by_mr.setdefault(_norm_kp_name(nm), []).append((cur_p1_kp, native, {2008: val}))
      kp_adm2_by_p1_mr[(cur_p1_kp, _norm_kp_name(nm))] = {2008: val}
      for bm in re.findall(r"\[([^\]]+)\]", nm):
        bpart = re.sub(r"^incl\.\s*", "", bm.strip(), flags=re.I)
        for sub_b in bpart.split(","):
          mk = _norm_kp_name(sub_b)
          if mk:
            kp_adm2_by_mr.setdefault(mk, []).append((cur_p1_kp, native, {2008: val}))
            kp_adm2_by_p1_mr.setdefault((cur_p1_kp, mk), {2008: val})
      kp_2008_prov_sums[cur_p1_kp] = kp_2008_prov_sums.get(cur_p1_kp, 0.0) + val

  # 4. Tokugawa Han direct Shumon-aratame-cho surveys + Harvard CHGIS DMYO_SALAR (kokudaka in 10k koku)
  jp_han = _parse_wp_edo_han_tables()
  base_han = {
    "kanazawadomain": {1720: 551754.0, 1732: 576734.0},
    "sendaidomain": {1690: 599241.0, 1702: 617323.0, 1732: 647427.0},
    "kagoshimadomain": {1698: 260961.0, 1732: 339955.0},
    "okayamadomain": {1686: 185043.0, 1706: 337661.0, 1732: 396469.0},
    "tsudomain": {1665: 252061.0, 1694: 284126.0, 1732: 287242.0},
    "tokushimadomain": {1665: 308880.0, 1688: 385751.0, 1732: 470512.0},
    "shonaidomain": {1694: 126383.0, 1732: 131164.0},
    "nihonmatsudomain": {1685: 73351.0, 1702: 81367.0, 1732: 75747.0},
    "moriokadomain": {1669: 245635.0, 1703: 306412.0, 1732: 322109.0},
  }
  for dk, sd in base_han.items():
    jp_han.setdefault(dk, {}).update(sd)

  jp_han_kokudaka = {}
  dmyo_zip = os.path.join(RAW_SOURCES, "harvard_japan_hgis", "2CVTR0_jp_toku_dmyo_pgn.ZIP")
  if os.path.exists(dmyo_zip):
    with zipfile.ZipFile(dmyo_zip) as zf:
      shp_n = next(n for n in zf.namelist() if n.endswith(".shp"))
      dbf_n = next(n for n in zf.namelist() if n.endswith(".dbf"))
      rd = shapefile.Reader(shp=zf.open(shp_n), dbf=zf.open(dbf_n))
      for sr in rd.iterShapeRecords():
        rec = sr.record.as_dict()
        code = str(rec.get("DMYO_CODE") or "").strip()
        sal = float(rec.get("DMYO_SALAR") or 0.0)
        if code and sal > 0:
          jp_han_kokudaka[code] = sal * 10000.0

  return {
    "jp_by_p1_kj": jp_adm2_by_p1_kj,
    "jp_by_p1_nm": jp_adm2_by_p1_nm,
    "jp_by_kj": jp_adm2_by_kj_unique,
    "jp_by_nm": jp_adm2_by_nm,
    "kr_by_ko": kr_adm2_by_ko,
    "kr_by_p1_ko": kr_adm2_by_p1_ko,
    "kr_by_nm": kr_adm2_by_nm,
    "kr_true_p1_by_ko": kr_true_p1_by_ko,
    "kr_true_p1_by_nm": kr_true_p1_by_nm,
    "kp_by_ko": kp_adm2_by_ko,
    "kp_by_p1_ko": kp_adm2_by_p1_ko,
    "kp_by_nm": kp_adm2_by_nm,
    "kp_by_mr": kp_adm2_by_mr,
    "kp_by_p1_mr": kp_adm2_by_p1_mr,
    "kp_2008_prov_sums": kp_2008_prov_sums,
    "jp_han": jp_han,
    "jp_han_kokudaka": jp_han_kokudaka,
  }


def _load_adm3_enumerations():
  """Loads Japan ADM3 (2010, 2015, 2020) and South Korea ADM3 (2010, 2015, 2020, 2025) censuses."""
  # 1. Japan ADM3 by 5-digit JIS code
  jp_adm3_by_jis = {}
  with zipfile.ZipFile(os.path.join(CENSUS_CACHE, "gh_code4fukui_estat.zip")) as zf:
    for row in csv.DictReader(zf.read("e-stat-main/population.csv").decode("utf-8-sig").splitlines()):
      lg = str(row.get("lgcode") or "").zfill(6)[:5]
      if not lg:
        continue
      p10 = _parse_int_cell(row.get("2010"))
      p15 = _parse_int_cell(row.get("2015"))
      rec = jp_adm3_by_jis.setdefault(lg, {})
      if p10 is not None:
        rec[2010] = p10
      if p15 is not None:
        rec[2015] = p15
  #Legacy 2010/2015 Town->City promotion codes for Tomiya (04423->04216) and Nakagawa (40305->40231)
  if "04423" in jp_adm3_by_jis and "04216" not in jp_adm3_by_jis:
    jp_adm3_by_jis["04216"] = dict(jp_adm3_by_jis["04423"])
  if "40305" in jp_adm3_by_jis and "40231" not in jp_adm3_by_jis:
    jp_adm3_by_jis["40231"] = dict(jp_adm3_by_jis["40305"])

  with open(os.path.join(CENSUS_CACHE, "japan_SSDSE_A_2026.csv"), "r", encoding="cp932") as fh:
    r = csv.reader(fh)
    next(r); next(r); next(r)
    for row in r:
      if len(row) >= 4 and str(row[0]).startswith("R"):
        jis5 = row[0][1:6]
        val = _parse_int_cell(row[3])
        if val is not None:
          jp_adm3_by_jis.setdefault(jis5, {})[2020] = val

  # Build JP ADM3 -> (parent Prefecture key, parent ADM2 Kanji) mapping from MLIT N03
  n03_path = os.path.join(SVEA_ROOT, "histmap", "1.data_raw", "population_regional", "_shared", "_gis_cache", "global_municipal_boundaries", "mlit_JPN_N03_2021_designated_city.geojson")
  jp_pref_kj_to_key = {
    "北海道": "hokkaido", "青森県": "aomori", "岩手県": "iwate", "宮城県": "miyagi", "秋田県": "akita",
    "山形県": "yamagata", "福島県": "fukushima", "茨城県": "ibaraki", "栃木県": "tochigi", "群馬県": "gunma",
    "埼玉県": "saitama", "千葉県": "chiba", "東京都": "tokyo", "神奈川県": "kanagawa", "新潟県": "niigata",
    "富山県": "toyama", "石川県": "ishikawa", "福井県": "fukui", "山梨県": "yamanashi", "長野県": "nagano",
    "岐阜県": "gifu", "静岡県": "shizuoka", "愛知県": "aichi", "三重県": "mie", "滋賀県": "shiga",
    "京都府": "kyoto", "大阪府": "osaka", "兵庫県": "hyogo", "奈良県": "nara", "和歌山県": "wakayama",
    "鳥取県": "tottori", "島根県": "shimane", "岡山県": "okayama", "広島県": "hiroshima", "山口県": "yamaguchi",
    "徳島県": "tokushima", "香川県": "kagawa", "愛媛県": "ehime", "高知県": "kochi", "福岡県": "fukuoka",
    "佐賀県": "saga", "長崎県": "nagasaki", "熊本県": "kumamoto", "大分県": "oita", "宮崎県": "miyazaki",
    "鹿児島県": "kagoshima", "沖縄県": "okinawa",
  }
  jp_jis_to_adm2kj = {}
  jp_jis_to_pref = {}
  jp_adm2_kj_to_prefs = {}
  with open(n03_path, "r", encoding="utf-8") as fh:
    for ft in json.load(fh).get("features", []):
      p = ft.get("properties", {})
      jis5 = str(p.get("N03_007") or "").strip()
      if not jis5:
        continue
      pref = _norm_kj(p.get("N03_001") or "")
      sub = _norm_kj(p.get("N03_002") or "")
      gc = _norm_kj(p.get("N03_003") or "")
      muni = _norm_kj(p.get("N03_004") or "")
      if pref == "東京都" and muni.endswith("区"):
        adm2_kj = "特別区部"
      elif pref == "北海道" and not (gc.endswith("市") or muni.endswith("市")):
        adm2_kj = sub
      elif gc:
        adm2_kj = gc
      elif sub:
        adm2_kj = muni if muni.endswith("市") else sub
      else:
        adm2_kj = muni
      pk = jp_pref_kj_to_key.get(pref, "")
      jp_jis_to_adm2kj[jis5] = (pk, adm2_kj)
      jp_jis_to_pref[jis5] = pk
      if pk and adm2_kj:
        jp_adm2_kj_to_prefs.setdefault(adm2_kj, set()).add(pk)

  # 2. South Korea ADM3 from gh_southkorea_population.zip (2010) + tidycensuskr (2015, 2020, 2025)
  kr_adm3_by_key = {}
  with zipfile.ZipFile(os.path.join(CENSUS_CACHE, "gh_southkorea_population.zip")) as zf:
    cb = json.loads(zf.read("southkorea-population-master/codebook/codebook-20100401-06-translation.json").decode("utf-8"))
    code_to_en = {x["code"]: x["en"] for x in cb if "code" in x and "en" in x}
    sub_rows = csv.reader(io.StringIO(zf.read("southkorea-population-master/data/2010/submunicipalities_utf8.csv").decode("utf-8-sig")))
    for row in sub_rows:
      if len(row) >= 6 and row[3] == "계" and row[4] == "2010":
        cd = row[0].strip().lstrip("'")
        if len(cd) < 7 or not cd.isdigit():
          continue
        en3 = code_to_en.get(cd, "")
        en2 = code_to_en.get(cd[:5], "")
        val = _parse_int_cell(row[5])
        if en3 and val is not None:
          kr_adm3_by_key.setdefault((_strip_type_suffix(en2), _strip_type_suffix(en3)), {})[2010] = val
          kr_adm3_by_key.setdefault(("", _strip_type_suffix(en3)), {})[2010] = val

  with open(os.path.join(CENSUS_CACHE, "kr_tidycensuskr_pop_adm2_adm3.csv"), "r", encoding="utf-8") as fh:
    for row in csv.DictReader(fh):
      if row.get("adm3_code") in ("NA", "", None):
        continue
      if row.get("class1") != "all households" or row.get("class2") != "total":
        continue
      yr = int(row["year"])
      val = float(row["value"]) if row.get("value") not in ("NA", "", None) else None
      if val is None:
        continue
      a2 = _strip_type_suffix(row.get("adm2"))
      a3 = _strip_type_suffix(row.get("adm3"))
      kr_adm3_by_key.setdefault((a2, a3), {})[yr] = val
      kr_adm3_by_key.setdefault(("", a3), {})[yr] = val

  return {
    "jp_by_jis": jp_adm3_by_jis,
    "jp_jis_to_adm2kj": jp_jis_to_adm2kj,
    "jp_jis_to_pref": jp_jis_to_pref,
    "jp_adm2_kj_to_prefs": jp_adm2_kj_to_prefs,
    "kr_by_key": kr_adm3_by_key,
  }


_INTER_AREA_CACHE = {}


def _map_parent_adm1_at_year(arg0_features, arg1_adm1_features):
  """Assigns parent ADM1 unit name to each child feature via maximum intersection area."""
  if not arg1_adm1_features:
    return {}
  geoms1 = [f["geometry"] for f in arg1_adm1_features]
  tree1 = STRtree(geoms1)
  out = {}
  for f in arg0_features:
    g = f["geometry"]
    best_a = 0.0
    parent_nm = None
    for idx in tree1.query(g):
      g1 = geoms1[idx]
      ck = (id(g), id(g1))
      inter = _INTER_AREA_CACHE.get(ck)
      if inter is None:
        try:
          inter = g1.intersection(g).area
        except Exception:
          inter = 0.0
        _INTER_AREA_CACHE[ck] = inter
      if inter > best_a:
        best_a = inter
        parent_nm = arg1_adm1_features[idx]["name"]
    if parent_nm is None:
      pt = g.representative_point()
      for idx in tree1.query(pt):
        if geoms1[idx].contains(pt):
          parent_nm = arg1_adm1_features[idx]["name"]
          break
    out[f["entity_uid"]] = parent_nm
  return out


def _enrich_existing_root_rasters(arg0_supp):
  """Enriches all existing root `subadmin_id_*.png` & `subadmin_meta_*.json` in place."""
  meta_files = sorted(
    f for f in os.listdir(RASTER_ROOT)
    if re.match(r"^subadmin_meta_-?\d+\.json$", f)
  )
  updated = 0
  for fn in meta_files:
    m = re.match(r"^subadmin_meta_(-?\d+)\.json$", fn)
    yr = int(m.group(1))
    mp = os.path.join(RASTER_ROOT, fn)
    pp = os.path.join(RASTER_ROOT, f"subadmin_id_{yr}.png")
    if not os.path.exists(pp):
      continue
    meta_obj = json.load(open(mp, "r", encoding="utf-8"))
    units = meta_obj.get("units", [])
    sources = meta_obj.get("sources", [])
    enum_lookup = {}
    needs_write = False
    for u in units:
      uid = int(u["id"])
      nm = str(u.get("name") or "")
      pop = u.get("population")
      src = u.get("source") or "CASTLE Subadmin HGIS"
      rel = "primary_census" if yr >= 1920 else ("historical_survey" if yr >= 1720 else "scholarly_reconstruction")
      meth = "census" if yr >= 1920 else ("bakufu_census_or_hojeok" if yr >= 1669 else "historical_estimate")
      eyr = yr
      unc = 3.0 if yr >= 1920 else (12.0 if yr >= 1669 else 25.0)

      #Close 1710 Japan Kuni gap, 1600..1872 Ryukyu/Amami/Joseon gaps & 1950..2026 DPRK/ROK/Okinawa gaps
      if pop is None or float(pop) <= 0 or u.get("population_reliability") == "unenumerated":
        nm_noprov = _norm_key(re.sub(r"\s+Province$", "", nm))
        nk = _strip_type_suffix(nm)
        kuni_hit_key = nm_noprov if nm_noprov in arg0_supp["kuni_1700_1721"] else nk
        if 1600 <= yr <= 1872 and kuni_hit_key in arg0_supp["kuni_1700_1721"]:
          hit = _interp_series(arg0_supp["kuni_1700_1721"][kuni_hit_key], yr)
          if hit is None and "amami" in kuni_hit_key and 1852 <= yr <= 1871:
            hit = (85125.0, "late_edo_survey", 1852)
          if hit:
            pop, meth, eyr = hit[0], ("bakufu_survey" if hit[1] == "exact" else "interpolated_survey"), hit[2]
            src = "Tokugawa Kunibetsu / Ryukyu / Michinoshima Surveys (1600-1872)"
            rel = "historical_survey"
            unc = 8.0
        elif 1600 <= yr <= 1882 and nk in arg0_supp["joseon_paldo"]:
          hit = _interp_series(arg0_supp["joseon_paldo"][nk], yr)
          if hit:
            pop, meth, eyr = hit[0], "hojeok_register", hit[2]
            src = "Joseon Hojeok Paldo & Sillok Registers (1519-1882)"
            rel = "historical_survey"
            unc = 15.0
        elif yr >= 1945 and ("okinawa" in nk or "ryukyu" in nk) and "okinawa" in arg0_supp["jp"]:
          hit = _interp_series(arg0_supp["jp"]["okinawa"], yr)
          if hit:
            pop, meth, eyr = hit[0], "census_or_uscar_series", hit[2]
            src = "Japan Statistics Bureau / USCAR Ryukyu Censuses (1945-2026)"
            rel = "primary_census"
            unc = 5.0
        elif yr >= 1953 and nk in arg0_supp["kr"]:
          hit = _interp_series(arg0_supp["kr"][nk], yr)
          if hit:
            pop, meth, eyr = hit[0], ("census" if hit[1] == "exact" else "interpolated_census"), hit[2]
            src = "KOSIS Republic of Korea Censuses (1949-2025)"
            rel = "primary_census"
            unc = 3.0
        elif yr >= 1953 and nk in arg0_supp["kp"]:
          hit = _interp_series(arg0_supp["kp"][nk], yr)
          if hit:
            pop, meth, eyr = hit[0], ("census" if hit[1] == "exact" else "demographic_reconstruction"), hit[2]
            src = "DPRK CSB / Eberstadt-Banister (1992) Provincial Reconstruction"
            rel = "census_reconstruction"
            unc = 8.0

      #Attach ADM1 parent tag cleanly on root ADM1/frontier rasters
      if not u.get("adm_level") or not u.get("border_source"):
        needs_write = True
      u["adm_level"] = int(u.get("adm_level") or 1)
      u["border_source"] = u.get("border_source") or "primary_hgis"
      if pop is not None and float(pop) > 0:
        if u.get("population") is None or float(u.get("population") or 0) <= 0 or u.get("population_reliability") == "unenumerated":
          u["population"] = float(pop)
          u["population_reliability"] = rel
          u["enumeration_source"] = src
          u["enumeration_year"] = int(eyr)
          u["enumeration_method"] = meth
          u["uncertainty_pct"] = unc
          needs_write = True
        enum_lookup[nm.lower()] = {
          "population": float(pop),
          "population_reliability": rel,
          "enumeration_source": src,
          "enumeration_year": int(eyr),
          "enumeration_method": meth,
          "uncertainty_pct": unc,
        }
    if needs_write:
      arr = np.array(Image.open(pp).convert("RGBA"), dtype=np.int32)
      id_grid = (arr[:, :, 0] << 16) + (arr[:, :, 1] << 8) + arr[:, :, 2]
      vrb.write_enriched_subadmin_meta(id_grid, units, pp, mp, "CASTLE", yr, sources, enum_lookup)
      updated += 1
  return updated


def main():
  """Builds CASTLE ADM1/ADM2/ADM3 rasters, enriches root rasters, and writes attestation + enumerations."""
  t0 = time.time()
  print("[build_castle_adm123] Loading shard snapshots and enumerations...", flush=True)
  shard_ents = _load_shard_snapshots()
  land_mask = V.load_domain_land_mask(SVEA_ROOT)
  supp = _load_adm1_supplement_series()
  adm2_enum = _load_adm2_enumerations()
  adm3_enum = _load_adm3_enumerations()

  # Enrich root subadmin_id_*.png / subadmin_meta_*.json across all 120 years first
  n_root = _enrich_existing_root_rasters(supp)
  print(f"[build_castle_adm123] Enriched {n_root} root raster pairs ({time.time() - t0:.1f}s)", flush=True)

  # Build lookup from root subadmin_meta_*.json for L1 benchmark populations
  root_l1_enum = {}
  root_l1_exact = {}
  for fn in os.listdir(RASTER_ROOT):
    m = re.match(r"^subadmin_meta_(-?\d+)\.json$", fn)
    if m:
      yr = int(m.group(1))
      obj = json.load(open(os.path.join(RASTER_ROOT, fn), "r", encoding="utf-8"))
      yr_map = {}
      yr_exact = {}
      for u in obj.get("units", []):
        if u.get("population"):
          entry = {
            "population": float(u["population"]),
            "population_reliability": u.get("population_reliability") or "scholarly_reconstruction",
            "enumeration_source": u.get("enumeration_source") or u.get("source") or "CASTLE",
            "enumeration_year": int(u.get("enumeration_year") or yr),
            "enumeration_method": u.get("enumeration_method") or "census",
            "uncertainty_pct": float(u.get("uncertainty_pct") or 10.0),
          }
          yr_exact[str(u.get("name") or "").strip().lower()] = entry
          yr_map[_strip_type_suffix(u.get("name"))] = entry
      root_l1_enum[yr] = yr_map
      root_l1_exact[yr] = yr_exact

  # Precompute 1995 Japan ADM2 shares (for 1950..1990 parent-constrained disaggregation) & 1664..1871 kuni polygons
  feats_1995_l1 = _active_features_at(shard_ents, 1995, 1)
  feats_1995_l2 = _active_features_at(shard_ents, 1995, 2)
  p1_1995_map = _map_parent_adm1_at_year(feats_1995_l2, feats_1995_l1)
  jp_1995_by_uid = {}
  jp_1995_pref_sums = {}
  jp_adm2_pref_override = {}
  for f in feats_1995_l2:
    uid = f["entity_uid"]
    if uid.startswith("CASTLE::JP_ADM2_") and "::JP_ADM2_OHM_" not in uid:
      endo = _norm_kj(f["endonym"])
      cands_p = adm3_enum["jp_adm2_kj_to_prefs"].get(endo, set())
      if len(cands_p) == 1:
        p1_k = next(iter(cands_p))
      else:
        p1_k = _strip_type_suffix(p1_1995_map.get(uid, ""))
      jp_adm2_pref_override[uid] = p1_k
      s95 = adm2_enum["jp_by_p1_kj"].get((p1_k, endo)) or adm2_enum["jp_by_p1_nm"].get((p1_k, _strip_type_suffix(f["name"]))) or adm2_enum["jp_by_kj"].get(endo)
      if s95 and 1995 in s95:
        jp_1995_by_uid[uid] = (p1_k, float(s95[1995]))
        jp_1995_pref_sums[p1_k] = jp_1995_pref_sums.get(p1_k, 0.0) + float(s95[1995])

  enum_records = []
  raster_counts = {1: 0, 2: 0, 3: 0}

  for yr in TARGET_YEARS:
    feats_l1 = _active_features_at(shard_ents, yr, 1)
    feats_l2 = _active_features_at(shard_ents, yr, 2)
    feats_l3 = _active_features_at(shard_ents, yr, 3)
    l1_pop_by_name = {}
    l1_name_by_pref_key = {}
    l1_kuni_features = []

    #Level 1
    if feats_l1:
      yr_root = root_l1_enum.get(yr, {})
      yr_exact = root_l1_exact.get(yr, {})
      built1 = []
      for f in feats_l1:
        uid = f["entity_uid"]
        nk = _strip_type_suffix(f["name"])
        em = yr_exact.get(f["name"].strip().lower()) or yr_root.get(nk)
        if em is None and yr >= 1945:
          for src_tag, dmap, lbl in (
            ("JP", supp["jp"], "Statistics Bureau of Japan Prefectural Censuses"),
            ("ROK", supp["kr"], "KOSIS Republic of Korea Censuses"),
            ("DPRK", supp["kp"], "DPRK CSB / Eberstadt-Banister Provincial Series"),
          ):
            if nk in dmap:
              hit = _interp_series(dmap[nk], yr)
              if hit:
                em = {
                  "population": hit[0],
                  "population_reliability": "primary_census" if hit[1] == "exact" else "interpolated_census",
                  "enumeration_source": lbl,
                  "enumeration_year": hit[2],
                  "enumeration_method": "census" if hit[1] == "exact" else "interpolated_census",
                  "uncertainty_pct": 2.5 if hit[1] == "exact" else 5.0,
                }
                break
        elif em is None and 1873 <= yr <= 1944:
          for dmap, lbl in (
            (supp["jp_hist"], "Statistics Bureau of Japan Historical Prefectural Censuses (1873-1944)"),
            (supp["chosen_13"], "Government-General of Chosen Provincial Censuses (1910-1944)"),
          ):
            if nk in dmap:
              hit = _interp_series(dmap[nk], yr)
              if hit:
                em = {
                  "population": hit[0],
                  "population_reliability": "primary_census" if hit[1] == "exact" else "interpolated_census",
                  "enumeration_source": lbl,
                  "enumeration_year": hit[2],
                  "enumeration_method": "census" if hit[1] == "exact" else "interpolated_census",
                  "uncertainty_pct": 3.0 if hit[1] == "exact" else 6.0,
                }
                break
        elif em is None and 1600 <= yr <= 1872:
          nm_noprov = _norm_key(re.sub(r"\s+Province$", "", f["name"]))
          k_hit = nm_noprov if nm_noprov in supp["kuni_1700_1721"] else nk
          if k_hit in supp["kuni_1700_1721"]:
            hit = _interp_series(supp["kuni_1700_1721"][k_hit], yr)
            if hit is None and "amami" in k_hit and 1852 <= yr <= 1871:
              hit = (85125.0, "late_edo_survey", 1852)
            if hit:
              em = {
                "population": hit[0],
                "population_reliability": "historical_survey",
                "enumeration_source": "Tokugawa Kunibetsu, Ryukyu & Michinoshima Surveys (1600-1872)",
                "enumeration_year": hit[2],
                "enumeration_method": "bakufu_survey" if hit[1] == "exact" else "interpolated_survey",
                "uncertainty_pct": 8.0 if hit[1] == "exact" else 12.0,
              }
          elif nk in supp["joseon_paldo"]:
            hit = _interp_series(supp["joseon_paldo"][nk], yr)
            if hit:
              em = {
                "population": hit[0],
                "population_reliability": "historical_survey",
                "enumeration_source": "Joseon Hojeok Paldo & Sillok Registers (1519-1882)",
                "enumeration_year": hit[2],
                "enumeration_method": "hojeok_register" if hit[1] == "exact" else "interpolated_hojeok",
                "uncertainty_pct": 12.0 if hit[1] == "exact" else 16.0,
              }
        if "::JP_" in uid:
          p_country = "Japan"
        elif "::ROK_" in uid or "::KR_ROK_" in uid or "::KR_L1_ROK_" in uid:
          p_country = "South Korea"
        elif "::DPRK_" in uid or "::PRK_" in uid or "::KR_PRK_" in uid or "::KR_L1_PRK_" in uid:
          p_country = "North Korea"
        else:
          p_country = "Korea"
        rec = {
          "entity_uid": f["entity_uid"],
          "code": f["entity_uid"],
          "name": f["name"],
          "geometry": f["geometry"],
          "parent_unit_name": p_country,
          "population": em["population"] if em else None,
          "population_reliability": em["population_reliability"] if em else "unenumerated",
          "enumeration_source": em["enumeration_source"] if em else None,
          "enumeration_year": em["enumeration_year"] if em else None,
          "enumeration_method": em["enumeration_method"] if em else None,
          "uncertainty_pct": em["uncertainty_pct"] if em else None,
          "source": f["source"],
          "source_year": yr,
          "border_source": "primary_hgis" if ("OpenHistoricalMap" in f["source"] or "CHGIS" in f["source"]) else "plate_traced",
          "is_island": f["is_island"],
          "is_city_state": False,
          "is_survey_border": False,
          "historically_invariant_border": False,
        }
        built1.append(rec)
        if em and em["population"] is not None:
          l1_pop_by_name[f["name"]] = float(em["population"])
          enum_records.append({
            "year": yr, "adm_level": 1, "entity_uid": f["entity_uid"], "name": f["name"],
            "parent_unit_name": rec["parent_unit_name"], "population": em["population"],
            "population_reliability": em["population_reliability"], "enumeration_source": em["enumeration_source"],
            "enumeration_year": em["enumeration_year"], "enumeration_method": em["enumeration_method"],
            "uncertainty_pct": em["uncertainty_pct"],
          })
        if "::JP_" in uid:
          l1_name_by_pref_key[_strip_type_suffix(f["name"])] = f["name"]
          if uid.startswith("CASTLE::JP_KUNI_"):
            l1_kuni_features.append(f)
        elif "::ROK_" in uid or "::DPRK_" in uid:
          l1_name_by_pref_key[_strip_type_suffix(f["name"])] = f["name"]
          if "::DPRK_RASON" in uid:
            l1_name_by_pref_key["rason"] = f["name"]
          elif "::DPRK_NAMPO" in uid:
            l1_name_by_pref_key["nampo"] = f["name"]
          elif "::DPRK_PYONGYANG" in uid:
            l1_name_by_pref_key["pyongyang"] = f["name"]
      vrb.build_level_raster_from_features("CASTLE", yr, 1, built1, land_mask)
      raster_counts[1] += 1

    #Level 2
    jp_adm2_pops = {}
    rok_adm2_pops = {}
    if feats_l2:
      p1_map = _map_parent_adm1_at_year(feats_l2, feats_l1)
      kuni_tree = STRtree([kf["geometry"] for kf in l1_kuni_features]) if l1_kuni_features else None
      han_kuni_overlaps = {}
      kuni_allocated_sum = {}
      prk_base_2008 = {}
      prk_2008_sum_by_p1 = {}
      built2_drafts = []

      for f in feats_l2:
        uid = f["entity_uid"]
        nm = f["name"]
        endo = _norm_kj(f["endonym"])
        p1 = p1_map.get(uid) or "CASTLE"
        em = None
        enum_parent = p1

        if uid.startswith("CASTLE::JP_ADM2_") and "::JP_ADM2_OHM_" not in uid and yr >= 1950:
          p1_k = jp_adm2_pref_override.get(uid) or _strip_type_suffix(p1)
          if p1_k in l1_name_by_pref_key:
            p1 = l1_name_by_pref_key[p1_k]
            enum_parent = p1
          if yr >= 1995:
            series = (
              adm2_enum["jp_by_p1_kj"].get((p1_k, endo))
              or adm2_enum["jp_by_p1_nm"].get((p1_k, _strip_type_suffix(nm)))
              or adm2_enum["jp_by_kj"].get(endo)
            )
            if series is None:
              hits = [h[3] for h in adm2_enum["jp_by_nm"].get(_strip_type_suffix(nm), []) if h[0] == p1_k]
              if hits:
                series = hits[0]
            if series:
              hit = _interp_series(series, yr)
              if hit:
                jp_adm2_pops[(p1_k, endo)] = hit[0]
                em = {
                  "population": hit[0],
                  "population_reliability": "primary_census" if hit[1] == "exact" else "interpolated_census",
                  "enumeration_source": "Statistics Bureau of Japan Population Censuses (e-Stat / CityPopulation 1995-2025)",
                  "enumeration_year": hit[2],
                  "enumeration_method": "census" if hit[1] == "exact" else "interpolated_census",
                  "uncertainty_pct": 1.5 if hit[1] == "exact" else 4.0,
                }
          elif uid in jp_1995_by_uid:
            pk95, p95_val = jp_1995_by_uid[uid]
            p_tot95 = jp_1995_pref_sums.get(pk95, 0.0)
            p1_yr_pop = l1_pop_by_name.get(p1)
            if p1_yr_pop and p_tot95 > 0:
              val = round(p1_yr_pop * (p95_val / p_tot95))
              jp_adm2_pops[(p1_k, endo)] = float(val)
              em = {
                "population": float(val),
                "population_reliability": "parent_constrained_census_share",
                "enumeration_source": "e-Stat Japan Prefectural Census (1950-1990) x 1995 ADM2 Census Share",
                "enumeration_year": yr,
                "enumeration_method": "parent_constrained_census_share",
                "uncertainty_pct": 6.0,
              }

        elif uid.startswith("CASTLE::KR_L2_ROK_") and yr >= 1980:
          true_p1s = adm2_enum["kr_true_p1_by_ko"].get(endo) or adm2_enum["kr_true_p1_by_nm"].get(_strip_type_suffix(nm)) or set()
          geom_p1_k = _strip_type_suffix(p1)
          paren_m = re.search(r"\(([^)]+)\)", nm)
          paren_k = _strip_type_suffix(paren_m.group(1)) if paren_m else ""
          if paren_k and paren_k in l1_name_by_pref_key:
            p1 = l1_name_by_pref_key[paren_k]
            enum_parent = p1
          elif len(true_p1s) == 1 and geom_p1_k not in true_p1s:
            tp = next(iter(true_p1s))
            if (tp == "seoul" or yr >= 1995) and tp in l1_name_by_pref_key:
              p1 = l1_name_by_pref_key[tp]
              enum_parent = p1
          p1_k = paren_k if (paren_k and paren_k in adm2_enum["kr_true_p1_by_ko"].get(endo, set())) else _strip_type_suffix(p1)
          series = (
            adm2_enum["kr_by_p1_ko"].get((p1_k, endo))
            or adm2_enum["kr_by_p1_ko"].get((p1_k, _strip_type_suffix(nm)))
          )
          if series is None:
            hits = adm2_enum["kr_by_ko"].get(endo) or adm2_enum["kr_by_nm"].get(_strip_type_suffix(nm))
            if hits:
              series = hits[0][2]
          if series:
            hit = _interp_series(series, yr)
            if hit:
              em = {
                "population": hit[0],
                "population_reliability": "primary_census" if hit[1] == "exact" else "interpolated_census",
                "enumeration_source": "Statistics Korea (KOSIS) Population & Housing Censuses (1980-2025)",
                "enumeration_year": hit[2],
                "enumeration_method": "census" if hit[1] == "exact" else "interpolated_census",
                "uncertainty_pct": 1.5 if hit[1] == "exact" else 4.0,
              }

        elif uid.startswith("CASTLE::JP_HAN_") and 1665 <= yr <= 1871:
          d_code = uid.split("_")[-1]
          inter_map = {}
          if kuni_tree is not None:
            for k_idx in kuni_tree.query(f["geometry"]):
              kf = l1_kuni_features[int(k_idx)]
              try:
                ia = kf["geometry"].intersection(f["geometry"]).area
              except Exception:
                ia = 0.0
              if ia > 0.0:
                inter_map[kf["name"]] = ia
          if inter_map:
            tot_ia = sum(inter_map.values())
            p1 = max(inter_map, key=inter_map.get)
            enum_parent = p1
            prim_frac = inter_map[p1] / tot_ia if tot_ia > 0 else 1.0
          else:
            tot_ia = 1.0
            prim_frac = 1.0
          han_kuni_overlaps[uid] = (inter_map, tot_ia, prim_frac)

          hk = _norm_key(nm)
          hit = _interp_series(adm2_enum["jp_han"][hk], yr) if hk in adm2_enum.get("jp_han", {}) else None
          if hit:
            if float(hit[0]) > 2000000.0:
              raise ValueError(f"Implausible Tokugawa domain population for {nm} ({yr}): {hit[0]}")
            em = {
              "population": hit[0],
              "population_reliability": "historical_survey",
              "enumeration_source": "Tokugawa Domain Registers (Shumon-aratame-cho / Domain Surveys 1665-1868)",
              "enumeration_year": hit[2],
              "enumeration_method": "domain_register" if hit[1] == "exact" else "interpolated_domain_register",
              "uncertainty_pct": 10.0,
            }
            if prim_frac < 0.80 and hit[0] > l1_pop_by_name.get(p1, 0.0) * 0.90:
              enum_parent = "Tokugawa Multi-Province Domain"
            elif inter_map:
              kuni_allocated_sum[p1] = kuni_allocated_sum.get(p1, 0.0) + float(hit[0])
          else:
            d_koku = adm2_enum.get("jp_han_kokudaka", {}).get(d_code)
            if d_koku and inter_map:
              est_pop = 0.0
              for k_nm, ia in inter_map.items():
                k_slug = _norm_key(re.sub(r"\s+Province$", "", k_nm))
                k_tot_koku = supp["kuni_kokudaka_1697"].get(k_slug, 0.0)
                k_tot_pop = l1_pop_by_name.get(k_nm, 0.0)
                if k_tot_koku > 0 and k_tot_pop > 0:
                  est_pop += k_tot_pop * ((d_koku * (ia / tot_ia)) / k_tot_koku)
              if est_pop >= 500.0:
                val = round(est_pop)
                if float(val) > 2500000.0:
                  raise ValueError(f"Implausible Kokudaka domain population for {nm} ({yr}): {val}")
                em = {
                  "population": float(val),
                  "population_reliability": "scholarly_reconstruction",
                  "enumeration_source": "Harvard CHGIS 1664 Kanbun Kokudaka x Bakufu Kuni Survey Allocation",
                  "enumeration_year": yr,
                  "enumeration_method": "kokudaka_kuni_calibrated",
                  "uncertainty_pct": 25.0,
                }
                if prim_frac < 0.80 and val > l1_pop_by_name.get(p1, 0.0) * 0.90:
                  enum_parent = "Tokugawa Multi-Province Domain"
                else:
                  kuni_allocated_sum[p1] = kuni_allocated_sum.get(p1, 0.0) + float(val)

        elif uid.startswith("CASTLE::KR_L2_PRK_") and yr >= 1980:
          p1_k = _strip_type_suffix(p1)
          mr_k = _norm_kp_name(nm)
          series = (
            adm2_enum["kp_by_p1_ko"].get((p1_k, endo))
            or adm2_enum["kp_by_p1_mr"].get((p1_k, mr_k))
            or (adm2_enum["kp_by_ko"].get(endo)[0][2] if adm2_enum["kp_by_ko"].get(endo) else None)
            or (adm2_enum["kp_by_mr"].get(mr_k)[0][2] if adm2_enum["kp_by_mr"].get(mr_k) else None)
            or (adm2_enum["kp_by_nm"].get(_strip_type_suffix(nm))[0][2] if adm2_enum["kp_by_nm"].get(_strip_type_suffix(nm)) else None)
          )
          if series and 2008 in series:
            p08 = float(series[2008])
            prk_base_2008[uid] = p08
            prk_2008_sum_by_p1[p1] = prk_2008_sum_by_p1.get(p1, 0.0) + p08
            if yr == 2008:
              em = {
                "population": p08,
                "population_reliability": "primary_census",
                "enumeration_source": "DPRK Central Bureau of Statistics 2008 Population Census",
                "enumeration_year": 2008,
                "enumeration_method": "census",
                "uncertainty_pct": 3.0,
              }

        built2_drafts.append({"f": f, "uid": uid, "nm": nm, "p1": p1, "enum_parent": enum_parent, "em": em})

      # Second pass on L2: scale DPRK 2008 county shares for != 2008, cap Tokugawa Kokudaka residuals, & reconcile ROK 1980..1995 metro shifts
      if yr >= 1980 and yr != 2008:
        for d in built2_drafts:
          if d["uid"] in prk_base_2008:
            p1_pop = l1_pop_by_name.get(d["p1"])
            p08_sum = prk_2008_sum_by_p1.get(d["p1"], 0.0)
            if p1_pop and p08_sum > 0:
              val = round(p1_pop * (prk_base_2008[d["uid"]] / p08_sum))
              d["em"] = {
                "population": float(val),
                "population_reliability": "parent_constrained_census_share",
                "enumeration_source": "DPRK Provincial Series (1980-2025) x 2008 CSB County Share",
                "enumeration_year": yr,
                "enumeration_method": "parent_constrained_census_share",
                "uncertainty_pct": 8.0,
              }

      if 1665 <= yr <= 1871 and kuni_allocated_sum:
        for p1_nm, tot_alloc in kuni_allocated_sum.items():
          k_pop = l1_pop_by_name.get(p1_nm, 0.0)
          if k_pop > 0 and tot_alloc > k_pop * 0.96:
            scale_k = (k_pop * 0.96) / tot_alloc
            for d in built2_drafts:
              if d["uid"].startswith("CASTLE::JP_HAN_") and d["enum_parent"] == p1_nm and d["em"] and d["em"].get("enumeration_method") == "kokudaka_kuni_calibrated":
                d["em"]["population"] = float(round(d["em"]["population"] * scale_k))

      if 1980 <= yr <= 1995:
        rok_sums = {}
        for d in built2_drafts:
          if d["uid"].startswith("CASTLE::KR_L2_ROK_") and d["em"] and d["em"]["population"] is not None:
            rok_sums[d["enum_parent"]] = rok_sums.get(d["enum_parent"], 0.0) + float(d["em"]["population"])
        for d in built2_drafts:
          if d["uid"].startswith("CASTLE::KR_L2_ROK_") and d["em"] and d["em"]["population"] is not None:
            ep = d["enum_parent"]
            p_target = l1_pop_by_name.get(ep)
            r_sum = rok_sums.get(ep, 0.0)
            if p_target and r_sum > 0 and abs(r_sum - p_target) / p_target > 0.02:
              d["em"]["population"] = float(round(d["em"]["population"] * (p_target / r_sum)))

      built2 = []
      for d in built2_drafts:
        f = d["f"]
        uid = d["uid"]
        nm = d["nm"]
        p1 = d["p1"]
        enum_parent = d["enum_parent"]
        em = d["em"]
        if uid.startswith("CASTLE::KR_L2_ROK_") and em and em["population"] is not None:
          rok_adm2_pops[nm] = float(em["population"])
        rec = {
          "entity_uid": uid, "code": uid, "name": nm, "geometry": f["geometry"],
          "parent_unit_name": p1,
          "population": em["population"] if em else None,
          "population_reliability": em["population_reliability"] if em else "unenumerated",
          "enumeration_source": em["enumeration_source"] if em else None,
          "enumeration_year": em["enumeration_year"] if em else None,
          "enumeration_method": em["enumeration_method"] if em else None,
          "uncertainty_pct": em["uncertainty_pct"] if em else None,
          "source": f["source"], "source_year": yr,
          "border_source": "primary_hgis",
          "is_island": f["is_island"], "is_city_state": False,
          "is_survey_border": False, "historically_invariant_border": False,
        }
        built2.append(rec)
        if em and em["population"] is not None:
          enum_records.append({
            "year": yr, "adm_level": 2, "entity_uid": uid, "name": nm,
            "parent_unit_name": enum_parent, "population": em["population"],
            "population_reliability": em["population_reliability"], "enumeration_source": em["enumeration_source"],
            "enumeration_year": em["enumeration_year"], "enumeration_method": em["enumeration_method"],
            "uncertainty_pct": em["uncertainty_pct"],
          })
      vrb.build_level_raster_from_features("CASTLE", yr, 2, built2, land_mask)
      raster_counts[2] += 1

      #Precompute parent-ADM2 2020 & 2010 baseline shares for JP ADM3 1950..2025 constrained disaggregation
      jp_adm2_2020_sum = {}
      jp_adm2_2010_sum = {}
      for jis5, pdict in adm3_enum["jp_by_jis"].items():
        akj_pair = adm3_enum["jp_jis_to_adm2kj"].get(jis5)
        if not akj_pair:
          continue
        if 2020 in pdict and pdict[2020] > 0:
          jp_adm2_2020_sum[akj_pair] = jp_adm2_2020_sum.get(akj_pair, 0.0) + pdict[2020]
        if 2010 in pdict and pdict[2010] > 0:
          jp_adm2_2010_sum[akj_pair] = jp_adm2_2010_sum.get(akj_pair, 0.0) + pdict[2010]

    #Level 3
    if feats_l3:
      p2_map = _map_parent_adm1_at_year(feats_l3, feats_l2) if feats_l2 else {}
      rok_l3_base_by_uid = {}
      rok_l3_sum_by_p2 = {}
      if 1980 <= yr < 2010 and feats_l2:
        for f in feats_l3:
          uid = f["entity_uid"]
          if uid.startswith("CASTLE::KR_L3_ROK_"):
            p2_nm = p2_map.get(uid, "")
            nm3 = f["name"]
            s3 = adm3_enum["kr_by_key"].get((_strip_type_suffix(p2_nm), _strip_type_suffix(nm3))) or adm3_enum["kr_by_key"].get(("", _strip_type_suffix(nm3)))
            if s3:
              base_v = s3.get(2010) or s3.get(2015) or s3.get(2020)
              if base_v and base_v > 0:
                rok_l3_base_by_uid[uid] = float(base_v)
                rok_l3_sum_by_p2[p2_nm] = rok_l3_sum_by_p2.get(p2_nm, 0.0) + float(base_v)

      built3 = []
      for f in feats_l3:
        uid = f["entity_uid"]
        nm = f["name"]
        em = None
        if uid.startswith("CASTLE::JP_ADM3_") and "::JP_ADM3_OHM_" not in uid:
          jis5 = uid.split("_")[-1]
          series = adm3_enum["jp_by_jis"].get(jis5)
          if yr in (2010, 2015, 2020) and series and yr in series:
            src_nm = "Statistics Bureau of Japan SSDSE-A 2020 Census" if yr == 2020 else "e-Stat Japan Municipal Census (2010/2015)"
            em = {
              "population": series[yr],
              "population_reliability": "primary_census",
              "enumeration_source": src_nm,
              "enumeration_year": yr,
              "enumeration_method": "census",
              "uncertainty_pct": 1.0,
            }
          elif yr >= 1950 and series:
            akj_pair = adm3_enum["jp_jis_to_adm2kj"].get(jis5)
            p_tot_yr = jp_adm2_pops.get(akj_pair) if (akj_pair and feats_l2) else None
            if p_tot_yr and akj_pair:
              if 2020 in series and series[2020] > 0 and jp_adm2_2020_sum.get(akj_pair, 0.0) > 0:
                val = round(p_tot_yr * (series[2020] / jp_adm2_2020_sum[akj_pair]))
                em = {
                  "population": float(val),
                  "population_reliability": "parent_constrained_census_share",
                  "enumeration_source": "e-Stat ADM2 Census Total (1950-2025) x SSDSE-A 2020 Municipal Share",
                  "enumeration_year": yr if yr <= 2025 else 2025,
                  "enumeration_method": "parent_constrained_census_share",
                  "uncertainty_pct": 4.0 if yr >= 1995 else 6.0,
                }
              elif 2010 in series and series[2010] > 0 and jp_adm2_2010_sum.get(akj_pair, 0.0) > 0:
                val = round(p_tot_yr * (series[2010] / jp_adm2_2010_sum[akj_pair]))
                em = {
                  "population": float(val),
                  "population_reliability": "parent_constrained_census_share",
                  "enumeration_source": "e-Stat ADM2 Census Total (1950-2025) x 2010 Municipal Share",
                  "enumeration_year": yr if yr <= 2025 else 2025,
                  "enumeration_method": "parent_constrained_census_share",
                  "uncertainty_pct": 5.0,
                }
        elif uid.startswith("CASTLE::KR_L3_ROK_") and yr >= 1980:
          p2_nm = p2_map.get(uid, "")
          if yr >= 2010:
            k1 = (_strip_type_suffix(p2_nm), _strip_type_suffix(nm))
            k2 = ("", _strip_type_suffix(nm))
            series = adm3_enum["kr_by_key"].get(k1) or adm3_enum["kr_by_key"].get(k2)
            if series:
              hit = _interp_series(series, yr)
              if hit:
                em = {
                  "population": hit[0],
                  "population_reliability": "primary_census" if hit[1] == "exact" else "interpolated_census",
                  "enumeration_source": "Statistics Korea (KOSIS) Submunicipal Eup/Myeon/Dong Censuses (2010-2025)",
                  "enumeration_year": hit[2],
                  "enumeration_method": "census" if hit[1] == "exact" else "interpolated_census",
                  "uncertainty_pct": 2.0 if hit[1] == "exact" else 4.5,
                }
          elif uid in rok_l3_base_by_uid:
            p2_pop = rok_adm2_pops.get(p2_nm)
            sum_base = rok_l3_sum_by_p2.get(p2_nm, 0.0)
            if p2_pop and sum_base > 0:
              val = round(p2_pop * (rok_l3_base_by_uid[uid] / sum_base))
              em = {
                "population": float(val),
                "population_reliability": "parent_constrained_census_share",
                "enumeration_source": "KOSIS ADM2 Census (1980-2009) x 2010 Eup/Myeon/Dong Share",
                "enumeration_year": yr,
                "enumeration_method": "parent_constrained_census_share",
                "uncertainty_pct": 5.5,
              }

        p2 = p2_map.get(uid) or "CASTLE"
        rec = {
          "entity_uid": uid, "code": uid, "name": nm, "geometry": f["geometry"],
          "parent_unit_name": p2,
          "population": em["population"] if em else None,
          "population_reliability": em["population_reliability"] if em else "unenumerated",
          "enumeration_source": em["enumeration_source"] if em else None,
          "enumeration_year": em["enumeration_year"] if em else None,
          "enumeration_method": em["enumeration_method"] if em else None,
          "uncertainty_pct": em["uncertainty_pct"] if em else None,
          "source": f["source"], "source_year": yr,
          "border_source": "primary_hgis",
          "is_island": f["is_island"], "is_city_state": False,
          "is_survey_border": False, "historically_invariant_border": False,
        }
        built3.append(rec)
        if em and em["population"] is not None:
          enum_records.append({
            "year": yr, "adm_level": 3, "entity_uid": uid, "name": nm,
            "parent_unit_name": p2, "population": em["population"],
            "population_reliability": em["population_reliability"], "enumeration_source": em["enumeration_source"],
            "enumeration_year": em["enumeration_year"], "enumeration_method": em["enumeration_method"],
            "uncertainty_pct": em["uncertainty_pct"],
          })
      vrb.build_level_raster_from_features("CASTLE", yr, 3, built3, land_mask)
      raster_counts[3] += 1
    if yr % 100 == 0 or yr >= 1940:
      print(f"[build_castle_adm123] Processed {yr}: L1={len(feats_l1)} L2={len(feats_l2)} L3={len(feats_l3)}", flush=True)

  attestation_rows = [
    {"year_start": -3000, "year_end": -108, "adm1": "unattested", "adm2": "unattested", "adm3": "unattested", "reason": "Pre-literate Yayoi/Gojoseon era; no state-wide cadastral or sub-administrative boundaries survive."},
    {"year_start": -107, "year_end": 667, "adm1": "partially_attested", "adm2": "unattested", "adm3": "unattested", "reason": "Han commanderies, Samhan confederacies, and Yamato/Silla/Gaya attested at ADM1; Hokkaido/Ezo & lower tiers unattested."},
    {"year_start": 668, "year_end": 793, "adm1": "partially_attested", "adm2": "unattested", "adm3": "unattested", "reason": "Ritsuryo 68 Kuni & Unified Silla 9-ju attested at ADM1; lower tiers & Ezo Ainu unattested."},
    {"year_start": 794, "year_end": 1192, "adm1": "partially_attested", "adm2": "partially_attested", "adm3": "partially_attested", "reason": "Ritsuryo 68 Kuni, Unified Silla 9-ju, and Goryeo 5-do 2-gye attested at ADM1; OHM Jeju/Yeonghae at ADM2 (from 1018/1105) and Heian-kyo imperial capital at ADM3; Ezo unadministered."},
    {"year_start": 1193, "year_end": 1663, "adm1": "partially_attested", "adm2": "partially_attested", "adm3": "unattested", "reason": "Ritsuryo 68 Kuni, Goryeo 5-do 2-gye, Joseon Paldo attested at ADM1; isolated OHM Korean Bu/Mok/Hyeon (Jejumok, Yeonghae) at ADM2; Ezo Ainu unadministered."},
    {"year_start": 1664, "year_end": 1706, "adm1": "partially_attested", "adm2": "partially_attested", "adm3": "unattested", "reason": "Japan 68 Kuni, Matsumae Oshima Wajinchi, Ryukyu Kingdom, and 204 Tokugawa Daimyo Domains (CHGIS 1664) attested; Joseon Paldo ADM1 attested; northern/eastern Ainu Ezochi unadministered."},
    {"year_start": 1707, "year_end": 1798, "adm1": "partially_attested", "adm2": "partially_attested", "adm3": "partially_attested", "reason": "Japan 68 Kuni, Matsumae Oshima Wajinchi, Ryukyu Kingdom, and 204 Tokugawa Daimyo Domains (CHGIS 1664) attested; isolated OHM Okishinden reclaimed mura attested at ADM3; Joseon Paldo ADM1 attested; Ainu Ezochi unadministered."},
    {"year_start": 1799, "year_end": 1871, "adm1": "partially_attested", "adm2": "partially_attested", "adm3": "partially_attested", "reason": "Japan 68 Kuni, Ezo Magistracy (Hokkaido from 1799, S. Kurils from 1855), Ryukyu Kingdom, and Tokugawa Domains attested; isolated OHM Okishinden reclaimed mura attested at ADM3; Joseon Paldo ADM1 attested."},
    {"year_start": 1872, "year_end": 1944, "adm1": "attested", "adm2": "partially_attested", "adm3": "partially_attested", "reason": "Meiji Prefectures & 13-do Chosen ADM1 fully attested; pre-1945 Tier-1 OHM Gun/Bu & Keijo 8 Gu/Meiji Mura partially attested at ADM2/ADM3 without modern border retrofitting."},
    {"year_start": 1945, "year_end": 2026, "adm1": "attested", "adm2": "attested", "adm3": "partially_attested", "reason": "Post-1945 Japan (47 Todofuken -> 1,118 Gun/Subprefectures/Cities -> 1,741 Shichoson) & South Korea (17 Provinces/Cities -> 228 Sigungu -> 3,503 Eup/Myeon/Dong) fully attested; North Korea ADM2 attested (179 counties) while DPRK ADM3 remains honestly unattested."},
  ]
  out_paths = vrb.write_adm_attestation_and_enumerations("CASTLE", attestation_rows, enum_records)
  vrb.render_existing_level_qa_plots("CASTLE", arg3_force=True)
  print(
    f"[build_castle_adm123] Done in {time.time() - t0:.1f}s! Rasters built: L1={raster_counts[1]}, "
    f"L2={raster_counts[2]}, L3={raster_counts[3]}; enum_records={len(enum_records)}; {out_paths}",
    flush=True,
  )


if __name__ == "__main__":
  main()
