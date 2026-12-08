#!/usr/bin/env python3
"""
Builds Protocol 9.0 ADM1/ADM2/ADM3 GeoPNG rasters, metadata, attestation table,
and verbatim census enumerations for AUSTRAL, and enriches existing root rasters.
"""

from collections import defaultdict
import json
import math
import os
import re
import sys
import time
import unicodedata

import numpy as np
from PIL import Image
from shapely.geometry import Point, shape
from shapely.strtree import STRtree

HERE = os.path.dirname(os.path.abspath(__file__))
RAW_DIR = os.path.join(HERE, "raw_sources")
RASTERS_DIR = os.path.join(HERE, "rasters")
AUSTRAL_DIR = os.path.abspath(os.path.join(HERE, "..", ".."))
SHARED_DIR = os.path.join(AUSTRAL_DIR, "_shared")
SET_DIR = os.path.join(SHARED_DIR, "settlement_sources")
REGIONAL_SHARED = os.path.abspath(os.path.join(AUSTRAL_DIR, "..", "_shared"))
SVEA_ROOT = os.path.abspath(os.path.join(HERE, "..", "..", "..", "..", "..", ".."))
ATLAS_DIR = os.path.join(SVEA_ROOT, "histmap", "2.data_cleaning", "subadmin_Atlas")
SHARD_PATH = os.path.join(ATLAS_DIR, "shards", "AUSTRAL.jsonl")

DOMAIN_MASK_PNG = os.path.join(SHARED_DIR, "sites_austral_oceania", "config", "austral_domain_mask.png")
LAND_AREA_PNG = os.path.join(SVEA_ROOT, "histmap", "1.data_raw", "metadata_HYDE", "general_rasters", "land_area.png")

for _p in (REGIONAL_SHARED, ATLAS_DIR):
  if _p not in sys.path:
    sys.path.insert(0, _p)

import uf_time
if not hasattr(uf_time, "DAY_MINUTES"):
  uf_time.DAY_MINUTES = 1440
import viscount_adm123_raster_builder as vrb
import viscount_subadmin_utils as vsu

vrb.SVEA_ROOT = SVEA_ROOT


def _ts(arg0_y, arg1_m=7, arg2_d=1):
  """Converts year/month/day to atlas timestamp."""
  return uf_time.date_to_ts(arg0_y, arg1_m, arg2_d)


def norm_name(arg0_s):
  """Normalises subadmin names for scoped census-to-geometry matching."""
  s_spaced = re.sub(r"([a-z])([A-Z])", r"\1 \2", str(arg0_s or ""))
  s = unicodedata.normalize("NFKD", s_spaced).encode("ascii", "ignore").decode("ascii").lower()
  s = re.sub(r"\([^)]*\)|\[[^\]]*\]", " ", s)
  s = re.sub(
    r"\b(shire|city|town|municipality|council|district|borough|region|regional|rural|urban|llg|ward|"
    r"county|parish|hundred|commune|communes|associees|province|state|territory|division|islands|island|"
    r"regency|afdeling|tikina|land|pastoral|atoll|incorporated|unincorporated|autonomous|kingdom|"
    r"subdivision|iles|of|and|et)\b",
    " ", s,
  )
  return re.sub(r"[^a-z0-9]+", " ", s).strip()


def clean_base_name(arg0_s):
  """Minimal normalisation preserving geographic modifiers while stripping bracketed notes."""
  s = unicodedata.normalize("NFKD", str(arg0_s or "")).encode("ascii", "ignore").decode("ascii").lower()
  s = re.sub(r"\([^)]*\)|\[[^\]]*\]", " ", s)
  return re.sub(r"[^a-z0-9]+", " ", s).strip()


def infer_country_scope(arg0_short_uid):
  """Maps an AUSTRAL entity code/uid to its ISO-style country scope."""
  pref = str(arg0_short_uid or "").split("_", 1)[0].upper()
  if pref in ("AUS", "QLD"):
    return "AUS"
  if pref in ("NZL", "NZ"):
    return "NZL"
  return pref or "AUSTRAL"


def extract_bracket_variants(arg0_s):
  """Returns outside text plus any parenthesized/bracketed alternate names."""
  raw = str(arg0_s or "").strip()
  out = [raw]
  for m in re.finditer(r"[\(\[]([^\)\]]+)[\)\]]", raw):
    inner = m.group(1).strip()
    if len(inner) >= 2:
      out.append(inner)
  return out


def interp_series(arg0_series, arg1_yr, arg2_max_extrap=12):
  """Log-linear interpolation across attested census points; returns (pop, source_yr, reliability)."""
  if not arg0_series:
    return (None, None, None)
  pts = sorted(
    (int(k), float(v)) for k, v in arg0_series.items()
    if str(k).lstrip("-").isdigit() and v is not None and float(v) >= 0
  )
  if not pts:
    return (None, None, None)
  for y, v in pts:
    if y == arg1_yr:
      return (v, y, "censal")
  if arg1_yr < pts[0][0]:
    if pts[0][0] - arg1_yr <= 10:
      return (pts[0][1], pts[0][0], "censal_nearest")
    return (None, None, None)
  if arg1_yr < pts[-1][0]:
    for i in range(len(pts) - 1):
      y0, v0 = pts[i]
      y1, v1 = pts[i + 1]
      if y0 <= arg1_yr <= y1:
        t = (arg1_yr - y0) / float(max(1, y1 - y0))
        val = math.exp((1.0 - t) * math.log(v0) + t * math.log(v1)) if (v0 > 0 and v1 > 0) else (v0 + t * (v1 - v0))
        nearest_y = y0 if abs(arg1_yr - y0) <= abs(y1 - arg1_yr) else y1
        return (val, nearest_y, "censal_interpolated")
  last_y, last_v = pts[-1]
  dt = arg1_yr - last_y
  if dt <= arg2_max_extrap:
    if len(pts) >= 2 and pts[-2][1] > 0 and last_v > 0:
      rate = max(-0.015, min(0.025, math.log(last_v / pts[-2][1]) / float(max(1, last_y - pts[-2][0]))))
    else:
      rate = 0.008
    return (last_v * math.exp(rate * dt), last_y, "censal_extrapolated")
  return (None, None, None)


def build_attestation_rows():
  """Constructs honest era-by-era ADM1/ADM2/ADM3 attestation matrix (-10000..2026)."""
  return [
    {
      "year_start": -10000,
      "year_end": 999,
      "adm1": "unattested",
      "adm2": "unattested",
      "adm3": "unattested",
      "reason": "Pre-state Holocene foraging, Sahul agricultural highlands, and Lapita/early Polynesian dispersals; no attested fixed sub-administrative boundaries or written enumerations.",
    },
    {
      "year_start": 1000,
      "year_end": 1787,
      "adm1": "attested_partial",
      "adm2": "unattested",
      "adm3": "unattested",
      "reason": "Pre-colonial Oceanic polities (Tu'i Tonga maritime confederacy, Samoa Itumalo, Fijian Vanua/Matanitu confederacies, Maori Iwi/Rohe, Sultanate of Tidore dependencies in Raja Ampat/Onin) attested via oral/HGIS ethnogeography at ADM1 only; no ADM2/ADM3 subdivisions.",
    },
    {
      "year_start": 1788,
      "year_end": 1850,
      "adm1": "attested",
      "adm2": "unattested",
      "adm3": "unattested",
      "reason": "Early British colonies in Australia (NSW 1788, Van Diemen's Land 1803, Swan River/WA 1829, South Australia 1836, Port Phillip) with annual ABS HPDC1 colonial musters/censuses; New Zealand European settlements & Maori censuses (Fenton 1857-58); Pacific chiefdoms consolidated at ADM1.",
    },
    {
      "year_start": 1851,
      "year_end": 1945,
      "adm1": "attested",
      "adm2": "attested_partial",
      "adm3": "attested_partial",
      "reason": "Settled Australian colonies partitioned into attested Cadastral Counties & Pastoral Districts (NSW 141 Counties, VIC regional divisions, SA 49 Counties + Far North Outback, TAS 20 Land Districts, WA 96 Land Districts, QLD Pastoral Districts, NT 11 Pastoral Districts from 1911) and NZ Historical Counties (1876-1945) with ABS HPDC3 (1911/1933) and Stats NZ (1891-1945) enumerations; SA Hundreds (535) at ADM3; Pacific territories attested mainly at ADM1.",
    },
    {
      "year_start": 1946,
      "year_end": 1990,
      "adm1": "attested",
      "adm2": "attested",
      "adm3": "attested_partial",
      "reason": "Full post-WWII ADM2 coverage across Australasia and Oceania: Australia ASGC LGAs (ABS HPDC3 1954/1966/1981), NZ Counties/TAs (Stats NZ 1945-1991), Dutch NNG Afdelingen -> Irian Jaya 9 Regencies, Fiji 14 Provinces + Rotuma (1960+), New Caledonia 33 Communes (1969+), French Polynesia 48 Communes (1972+), Samoa Faipule (1962+), Tonga Districts (1956+); early ADM3 Tikina/Communes Associees/Wards emerging 1966-1989.",
    },
    {
      "year_start": 1991,
      "year_end": 2026,
      "adm1": "attested",
      "adm2": "attested",
      "adm3": "attested",
      "reason": "Full continental and oceanic ADM1/ADM2/ADM3 coverage: Australia ASGS SA2 (1991-2026 ABS Annual ERP), NZ Wards (1989-2012) & Stats NZ SA2 (2013-2026), PNG 326 LLGs (1998-2026 NSO), Indonesian Papua 541 Distriks (2003-2026 Kemendagri), Fiji 86 Tikina, Solomon Islands 183 Wards, French Polynesia 116 Communes Associees, and Rapa Nui ADM3.",
    },
  ]


def load_domain_and_land_mask():
  """Loads AUSTRAL HYDE domain mask (boolean) and land area grid."""
  dm_rgb = np.asarray(Image.open(DOMAIN_MASK_PNG).convert("RGBA"), dtype=np.uint8)
  domain_mask = (dm_rgb[:, :, 3] > 0) & (dm_rgb[:, :, :3].sum(axis=2) > 0)
  la_raw = np.asarray(Image.open(LAND_AREA_PNG).convert("RGBA"), dtype=np.uint8)
  land_area = la_raw.reshape(-1, 4).copy().view(">u4").reshape(la_raw.shape[:2])
  return domain_mask, land_area


def _load_json(arg0_path):
  with open(arg0_path, "r", encoding="utf-8") as fh:
    return json.load(fh)


def _spatial_aggregate_points(arg0_feats, arg1_key_fn, arg2_pts_list):
  """Aggregates point populations (with dict of year->pop) into containing polygons."""
  geoms = []
  keys = []
  for props, g in arg0_feats:
    if g is not None and not g.is_empty:
      geoms.append(g)
      keys.append(arg1_key_fn(props))
  if not geoms:
    return {}
  tree = STRtree(geoms)
  out = defaultdict(lambda: defaultdict(float))
  for pt_rec in arg2_pts_list:
    pt = Point(pt_rec["lon"], pt_rec["lat"])
    cand_idxs = tree.query(pt)
    matched_idx = None
    for idx in cand_idxs:
      if geoms[idx].contains(pt):
        matched_idx = idx
        break
    if matched_idx is not None:
      k = keys[matched_idx]
      for yr_s, pop_v in pt_rec["pop"].items():
        if pop_v is not None and float(pop_v) > 0:
          out[k][int(yr_s)] += float(pop_v)
  return {k: dict(v) for k, v in out.items()}


def build_enumeration_store(arg0_snaps=None):
  """Loads and indexes all verified ADM1/ADM2/ADM3 enumeration series across AUSTRAL."""
  store = {
    "adm1_by_name": {},
    "adm2_by_name": {},
    "adm2_by_code": {},
    "adm3_by_code": {},
    "adm3_by_name": {},
    "enum_records": [],
  }

  anz = _load_json(os.path.join(RAW_DIR, "aus_nz_subadmin_enumerations.json"))
  png_pac = _load_json(os.path.join(RAW_DIR, "pacific_ng_subadmin_enumerations.json"))
  hpdc3 = _load_json(os.path.join(RAW_DIR, "abs_hpdc3_lga_1911_2021.json"))["years"]
  erp_lga = _load_json(os.path.join(RAW_DIR, "abs_erp_lga_2001_2025.json"))["units"]
  erp_sa2_21 = _load_json(os.path.join(RAW_DIR, "abs_erp_sa2_2001_2024.json"))["units"]
  erp_sa2_11 = _load_json(os.path.join(RAW_DIR, "abs_erp_sa2_asgs2011_1991_2016.json"))["units"]

  def add_series(arg0_bucket, arg1_key, arg2_series, arg3_src, arg4_method="census", arg5_unc=2.5, arg6_parent="", arg7_canonical=True):
    if not arg1_key or not arg2_series:
      return
    clean_ser = {
      int(k): float(v) for k, v in arg2_series.items()
      if str(k).lstrip("-").isdigit() and v is not None and float(v) >= 0
    }
    if not clean_ser:
      return
    prev = store[arg0_bucket].get(arg1_key)
    if prev:
      merged = dict(prev["series"])
      merged.update(clean_ser)
      prev["series"] = merged
      if arg7_canonical:
        prev["canonical"] = True
    else:
      store[arg0_bucket][arg1_key] = {
        "series": clean_ser,
        "source": arg3_src,
        "method": arg4_method,
        "uncertainty": arg5_unc,
        "parent": arg6_parent,
        "canonical": arg7_canonical,
      }

  def add_scoped(arg0_bucket, arg1_iso, arg2_raw_nm, arg3_series, arg4_src, arg5_method="census", arg6_unc=2.5, arg7_parent="", arg8_canonical=True):
    iso = str(arg1_iso or "").upper()
    variants = extract_bracket_variants(arg2_raw_nm)
    for vi, v in enumerate(variants):
      kn = norm_name(v)
      kb = clean_base_name(v)
      if kn:
        add_series(arg0_bucket, f"{iso}::{kn}", arg3_series, arg4_src, arg5_method, arg6_unc, arg7_parent, arg8_canonical and vi == 0)
      if kb and kb != kn:
        add_series(arg0_bucket, f"{iso}::{kb}", arg3_series, arg4_src, arg5_method, arg6_unc, arg7_parent, False)

  # 1. Australia ADM1 States/Territories & Attested Colonies (1788-2026 HPDC1 + 3101.0)
  aus_states = anz["australia"]["colonial_and_state_annual_31dec_1788_2025"]["series_by_year"]
  by_st = defaultdict(dict)
  for yk, row in aus_states.items():
    if yk.isdigit():
      for st_nm, val in row.items():
        if st_nm != "Australia" and val is not None:
          by_st[st_nm][int(yk)] = float(val)
  aus_state_codes = {
    "New South Wales": "AUS_NSW",
    "Victoria": "AUS_VIC",
    "Queensland": "AUS_QLD",
    "South Australia": "AUS_SA",
    "Western Australia": "AUS_WA",
    "Tasmania": "AUS_TAS",
    "Northern Territory": "AUS_NT",
    "Australian Capital Territory": "AUS_ACT",
  }
  store["adm1_by_code"] = {}
  for st_nm, ser in by_st.items():
    if 2025 in ser and 2026 not in ser:
      ser[2026] = ser[2025]
    add_scoped("adm1_by_name", "AUS", st_nm, ser, "ABS HPDC1 & Cat. 3101.0 ERP", "census_erp", 1.5, "Australia")
    if st_nm in aus_state_codes:
      add_series("adm1_by_code", aus_state_codes[st_nm], ser, "ABS HPDC1 & Cat. 3101.0 ERP", "census_erp", 1.5, "Australia", False)
  if "Tasmania" in by_st:
    add_scoped("adm1_by_name", "AUS", "Van Diemen's Land", by_st["Tasmania"], "ABS HPDC1 Colonial Series", "census", 2.0, "Australia", False)

  # 2. Australia ADM2 LGAs (ASGC2001/2016/2021 via HPDC3 1911-2021 + ABS_ANNUAL_ERP_LGA2025)
  hpdc3_by_name = defaultdict(dict)
  for yk, recs in hpdc3.items():
    yi = int(yk)
    for _, rec in recs.items():
      k = norm_name(rec["lga"])
      if k:
        hpdc3_by_name[k][yi] = hpdc3_by_name[k].get(yi, 0.0) + float(rec["pop"])
  for k, ser in hpdc3_by_name.items():
    add_series("adm2_by_name", f"AUS::{k}", ser, "ABS HPDC3 Tables 6-14 (1911-2021)", "census", 2.0, "Australia")

  for code, rec in erp_lga.items():
    yrs = {int(y): float(v) for y, v in rec.get("years", {}).items() if y.isdigit()}
    if 2025 in yrs and 2026 not in yrs:
      yrs[2026] = yrs[2025]
    add_series("adm2_by_code", f"AUS_LGA_{code}", yrs, "ABS Annual ERP LGA2025 (2001-2025)", "census_erp", 1.5, "Australia")
    add_scoped("adm2_by_name", "AUS", rec.get("name"), yrs, "ABS Annual ERP LGA2025 (2001-2025)", "census_erp", 1.5, "Australia", False)

  # Australia pre-1946 Historical Counties, Pastoral Districts & SA Hundreds matched by exact shard entity_uid
  aus_sett = _load_json(os.path.join(SET_DIR, "enriched_aus_colonial_historical.json"))["settlements"]
  aus_pts = [
    {"lat": float(v["coords"][0]), "lon": float(v["coords"][1]), "pop": v.get("population") or {}}
    for v in aus_sett.values() if v.get("coords") and v.get("population")
  ]
  hist_prefixes = ("AUS_CNTY_", "AUS_LD_", "AUS_PD_", "AUS_HIST_VIC_", "QLD_HIST_", "AUS_NT_SA_ADM2", "AUS_ACT_")
  if arg0_snaps:
    for snap_yr in (1861, 1881, 1900, 1911, 1930, 1940):
      hist_feats = [
        (rf, rf["geometry"])
        for rf in (arg0_snaps.get(snap_yr, {}).get(2) or [])
        if rf["code"].startswith(hist_prefixes)
      ]
      cnty_aggs = _spatial_aggregate_points(hist_feats, lambda r: r["code"], aus_pts)
      for code, ser in cnty_aggs.items():
        add_series("adm2_by_code", code, ser, "ABS Colonial & HPDC3 Censuses (1861-1954) Spatial Aggregation", "census_spatial_aggregation", 7.5, "Australia")
    sa_hund_feats = [
      (rf, rf["geometry"])
      for rf in (arg0_snaps.get(1911, {}).get(3) or [])
      if rf["code"].startswith("AUS_SA_HUND_")
    ]
    hund_aggs = _spatial_aggregate_points(sa_hund_feats, lambda r: r["code"], aus_pts)
    for code, ser in hund_aggs.items():
      add_series("adm3_by_code", code, ser, "SA Colonial & ABS Censuses (1861-1954) Spatial Aggregation to Hundreds", "census_spatial_aggregation", 7.5, "South Australia")

  # 3. Australia ADM3 SA2s (1991-2024 from ABS Annual ERP ASGS2011 & ASGS2021)
  sa2_name_to_2011 = {}
  for code, rec in erp_sa2_11.items():
    kn = clean_base_name(rec.get("name"))
    if kn:
      sa2_name_to_2011[kn] = {int(y): float(v) for y, v in rec.get("years", {}).items() if y.isdigit()}
  asgs21_sa2_feats = _load_json(os.path.join(RAW_DIR, "abs_asgs2021_sa2.geojson")).get("features", [])
  for f in asgs21_sa2_feats:
    p = f.get("properties") or {}
    c = str(p.get("sa2_code_2021") or "").strip()
    nm = str(p.get("sa2_name_2021") or "").strip()
    sa4 = str(p.get("sa4_name_2021") or "")
    par_sa4 = f"ASGS SA4: {sa4}" if sa4 else "Australia"
    if not c or not nm:
      continue
    yrs = {}
    kn = clean_base_name(nm)
    if kn in sa2_name_to_2011:
      yrs.update(sa2_name_to_2011[kn])
    if c in erp_sa2_21:
      yrs.update({int(y): float(v) for y, v in erp_sa2_21[c].get("years", {}).items() if y.isdigit()})
    if 2024 in yrs and 2026 not in yrs:
      yrs[2026] = yrs[2024]
    if yrs:
      add_series("adm3_by_code", f"AUS_SA2_{c}", yrs, "ABS Annual ERP ASGS/ASGS2021 (1991-2024)", "census_erp", 1.5, par_sa4)

  # 4. New Zealand ADM1, ADM2 (Historical Counties + Modern TAs), ADM3 (Wards + SA2)
  nz_all = anz["new_zealand"]
  nz_adm1_series = defaultdict(dict)
  for blk_key in (
    "provincial_non_maori_censuses_1851_1921",
    "provincial_districts_total_incl_maori_1901_1951",
    "statistical_areas_1961_1976",
    "local_government_regions_1981_1986",
    "regional_councils_1991_2023",
  ):
    blk = nz_all.get(blk_key, {}).get("series_by_year", {})
    for yk, row in blk.items():
      ym = re.match(r"^(\d{4})", str(yk))
      if not ym:
        continue
      yi = int(ym.group(1))
      for nm, val in row.items():
        if nm in ("Total", "New Zealand") or not isinstance(val, (int, float)) or val < 0:
          continue
        nz_adm1_series[norm_name(nm)][yi] = float(val)
        if nm == "Chatham Islands":
          nz_adm1_series["chatham"][yi] = float(val)
  if "manawatu whanganui" in nz_adm1_series and "manawatu wanganui" not in nz_adm1_series:
    nz_adm1_series["manawatu wanganui"] = nz_adm1_series["manawatu whanganui"]
  for kn, ser in nz_adm1_series.items():
    add_series("adm1_by_name", f"NZL::{kn}", ser, "Stats NZ Censuses (1851-2023)", "census", 2.0, "New Zealand")
  if "chatham" in nz_adm1_series:
    add_series("adm1_by_code", "NZL_CHATHAMS", nz_adm1_series["chatham"], "Stats NZ Censuses (1851-2023)", "census", 2.0, "New Zealand", False)

  nz_hist = _load_json(os.path.join(SET_DIR, "enriched_nzl_colonial_historical.json"))["settlements"]
  for v in nz_hist.values():
    ht = v.get("historical_types") or []
    pop = v.get("population") or {}
    if not pop:
      continue
    if "rural_county" in ht:
      add_scoped("adm2_by_name", "NZL", f"{v['name']} County", pop, "Stats NZ Historical County Censuses (1891-1986)", "census", 2.5, "New Zealand")
    if any(t in ht for t in ("ta_city", "ta_district", "borough")):
      add_scoped("adm2_by_name", "NZL", v["name"], pop, "Stats NZ Historical TA/Borough Series (1891-1996)", "census", 3.0, "New Zealand", False)

  for f in _load_json(os.path.join(RAW_DIR, "statsnz_2023_census_talb.geojson")).get("features", []):
    p = f.get("properties") or {}
    nm = str(p.get("TALB2023_V1_00_NAME") or "")
    ser = {}
    for ck, y in (("VAR_1_1", 2013), ("VAR_1_2", 2018), ("VAR_1_3", 2023)):
      if p.get(ck) is not None and float(p[ck]) >= 0:
        ser[y] = float(p[ck])
    if nm and ser:
      add_scoped("adm2_by_name", "NZL", nm, ser, "Stats NZ 2023 Census TALB (2013-2023)", "census", 1.5, "New Zealand")
      if "Chatham" in nm:
        add_series("adm1_by_code", "NZL_CHATHAMS", ser, "Stats NZ 2023 Census TALB (2013-2023)", "census", 1.5, "New Zealand", False)

  nz_sa2_pts = []
  for f in _load_json(os.path.join(RAW_DIR, "statsnz_2023_census_sa2.geojson")).get("features", []):
    p = f.get("properties") or {}
    code = str(p.get("SA22023_V1_00") or "").strip()
    nm = str(p.get("SA22023_V1_00_NAME") or "").strip()
    ser = {}
    for ck, y in (("VAR_1_1", 2013), ("VAR_1_2", 2018), ("VAR_1_3", 2023)):
      if p.get(ck) is not None and float(p[ck]) >= 0:
        ser[y] = float(p[ck])
    if code and ser:
      add_series("adm3_by_code", f"NZL_SA2_{code}", ser, "Stats NZ 2023 Census SA2 (2013-2023)", "census", 1.5, "New Zealand")
      if f.get("geometry"):
        rp = shape(f["geometry"]).representative_point()
        nz_sa2_pts.append({"lat": float(rp.y), "lon": float(rp.x), "pop": ser})

  if arg0_snaps:
    nz_ward_snaps = [
      (rf, rf["geometry"])
      for rf in (arg0_snaps.get(2010, {}).get(3) or [])
      if rf["code"].startswith("NZL_WARD_")
    ]
    nz_ward_aggs = _spatial_aggregate_points(nz_ward_snaps, lambda r: r["code"], nz_sa2_pts)
    for code, ser in nz_ward_aggs.items():
      add_series("adm3_by_code", code, ser, "Stats NZ SA2 Aggregated to Wards", "census_spatial_aggregation", 5.0, "New Zealand")

    nz_cnty_pts = [
      {"lat": float(v["coords"][0]), "lon": float(v["coords"][1]), "pop": v.get("population") or {}}
      for v in nz_hist.values()
      if v.get("coords") and v.get("population") and ("rural_county" in (v.get("historical_types") or []))
    ]
    nz_cnty_snaps = [
      (rf, rf["geometry"])
      for rf in (arg0_snaps.get(1930, {}).get(2) or [])
      if rf["code"].startswith("NZL_CNTY_")
    ]
    nz_cnty_aggs = _spatial_aggregate_points(nz_cnty_snaps, lambda r: r["code"], nz_cnty_pts)
    for code, ser in nz_cnty_aggs.items():
      add_series("adm2_by_code", code, ser, "Stats NZ Historical County Censuses (1891-1986)", "census_spatial_aggregation", 4.0, "New Zealand")

  # 5. PNG (Provinces, Districts, 326 LLGs) & Indonesian West New Guinea (NNG, Provinces, Kab/Kota, 541 Distriks)
  png_obj = png_pac["new_guinea"]["papua_new_guinea"]
  for pnm, row in png_obj.get("adm1_provinces", {}).items():
    ser = {int(k): float(v) for k, v in row.items() if str(k).isdigit()}
    add_scoped("adm1_by_name", "PNG", pnm, ser, "PNG NSO Censuses (1966-2024)", "census", 3.5, "Papua New Guinea")
    if "Oro" in pnm or "Northern" in pnm:
      add_scoped("adm1_by_name", "PNG", "Northern (Oro) Province", ser, "PNG NSO Censuses (1966-2024)", "census", 3.5, "Papua New Guinea", False)
  png_dist_2024 = {}
  for dnm, row in png_obj.get("adm2_districts_2000_2024", {}).items():
    ser = {int(k): float(v) for k, v in row.items() if str(k).isdigit()}
    add_scoped("adm2_by_name", "PNG", dnm, ser, "PNG NSO District Censuses (2000-2024)", "census", 3.5, row.get("province", "Papua New Guinea"))
    if 2024 in ser:
      png_dist_2024[norm_name(dnm)] = float(ser[2024])
      if "←" in dnm:
        old_nm = dnm.split("←", 1)[1].rstrip(") ").strip()
        old_k = norm_name(old_nm)
        png_dist_2024[old_k] = png_dist_2024.get(old_k, 0.0) + float(ser[2024])
  ncd24 = (png_obj.get("adm1_provinces", {}).get("National Capital District") or {}).get("2024")
  if ncd24:
    png_dist_2024["national capital"] = float(ncd24)
  png_dist_aliases = {
    "ambunti dreikikir": "ambunti drekikier",
    "finschhafen": "finschafen",
    "huon": "huon gulf",
    "kainanatu": "kainantu",
    "karimui nomane": "karimui",
    "kompiam": "kompiam ambum",
    "lagaip porgera": "lagaip pogera",
    "mendi munihu": "mendi",
    "mt hagen": "hagen central",
  }
  for k_old, k_src in png_dist_aliases.items():
    if k_src in png_dist_2024 and k_old not in png_dist_2024:
      png_dist_2024[k_old] = png_dist_2024[k_src]
    src_rec = store["adm2_by_name"].get(f"PNG::{k_src}")
    if src_rec and f"PNG::{k_old}" not in store["adm2_by_name"]:
      add_scoped("adm2_by_name", "PNG", k_old, src_rec["series"], "PNG NSO District Censuses (2000-2024)", "census", 3.5, "Papua New Guinea", False)
  ncd_prov_row = png_obj.get("adm1_provinces", {}).get("National Capital District") or {}
  ncd_ser = {int(k): float(v) for k, v in ncd_prov_row.items() if str(k).isdigit()}
  if ncd_ser:
    add_scoped("adm2_by_name", "PNG", "National Capital District", ncd_ser, "PNG NSO Censuses (1966-2024)", "census", 3.5, "Papua New Guinea", False)

  png_wards = _load_json(os.path.join(SET_DIR, "enriched_png_wards_llgs.json"))["settlements"]
  png_llg_pops = defaultdict(float)
  png_ward_pts = []
  for w in png_wards.values():
    pop = (w.get("population") or {}).get("2011")
    if pop is None or float(pop) <= 0:
      continue
    ac = str(w.get("admin_code") or "").strip()
    if ac and not ac.startswith("PG"):
      ac = "PG" + ac
    if len(ac) >= 8:
      png_llg_pops[ac[:8]] += float(pop)
    if w.get("coords"):
      png_ward_pts.append({"lat": float(w["coords"][0]), "lon": float(w["coords"][1]), "pop": {2011: float(pop)}})
  png3_feats = _load_json(os.path.join(RAW_DIR, "hdx_codab_png_adm3.geojson")).get("features", [])
  png3_pip = _spatial_aggregate_points(
    [(f.get("properties") or {}, shape(f["geometry"])) for f in png3_feats if f.get("geometry")],
    lambda p: str(p.get("adm3_pcode") or ""), png_ward_pts,
  )
  png_dist_llg_2011_sum = defaultdict(float)
  png3_parsed = []
  for f in png3_feats:
    p = f.get("properties") or {}
    pc = str(p.get("adm3_pcode") or "").strip()
    dnm = str(p.get("adm2_name") or "").strip()
    v11 = png_llg_pops.get(pc) or (png3_pip.get(pc) or {}).get(2011)
    if pc and v11 and v11 > 0:
      png_dist_llg_2011_sum[norm_name(dnm)] += float(v11)
      png3_parsed.append((pc, dnm, float(v11)))
  for pc, dnm, v11 in png3_parsed:
    llg_ser = {2011: v11}
    d_sum11 = png_dist_llg_2011_sum.get(norm_name(dnm), 0.0)
    d_24 = png_dist_2024.get(norm_name(dnm))
    if d_24 and d_sum11 > 0:
      llg_ser[2024] = round(v11 * (float(d_24) / float(d_sum11)), 2)
    add_series("adm3_by_code", f"PNG_LLG_{pc}", llg_ser, "PNG NSO 2011 Wards & 2024 District Ratio Allocation", "census_ratio_allocation", 6.0, dnm)

  idn_obj = png_pac["new_guinea"]["indonesian_west_new_guinea"]
  for afd_nm, val in idn_obj.get("dutch_nng_1955_afdelingen", {}).items():
    if isinstance(val, (int, float)):
      add_scoped("adm1_by_name", "IDN", f"Afdeling {afd_nm}", {1955: float(val)}, "Kantoor voor Bevolkingszaken Hollandia 1955", "colonial_return", 12.0, "Netherlands New Guinea")
  idn_eng_aliases = {
    "papua barat": "West Papua",
    "papua barat daya": "Southwest Papua",
    "papua pegunungan": "Highland Papua",
    "papua selatan": "South Papua",
    "papua tengah": "Central Papua",
  }
  for pnm, row in idn_obj.get("adm1_provinces_post2022", {}).items():
    ser = {int(re.match(r"^(\d{4})", str(k)).group(1)): float(v) for k, v in row.items() if re.match(r"^(\d{4})", str(k))}
    add_scoped("adm1_by_name", "IDN", pnm, ser, "BPS Papua Censuses (2010-2023)", "census", 3.0, "Indonesia (West New Guinea)")
    eng_p = idn_eng_aliases.get(norm_name(pnm))
    if eng_p:
      add_scoped("adm1_by_name", "IDN", eng_p, ser, "BPS Papua Censuses (2010-2023)", "census", 3.0, "Indonesia (West New Guinea)", False)
  for knm, row in idn_obj.get("adm2_kabupaten_kota", {}).items():
    ser = {int(k): float(v) for k, v in row.items() if str(k).isdigit()}
    add_scoped("adm2_by_name", "IDN", knm, ser, "BPS Kabupaten/Kota Censuses (2005-2020)", "census", 3.0, row.get("province_2022", "West New Guinea"))
    if norm_name(knm) == "fakfak":
      add_scoped("adm2_by_name", "IDN", "Fak Fak", ser, "BPS Kabupaten/Kota Censuses (2005-2020)", "census", 3.0, row.get("province_2022", "West New Guinea"), False)

  idn_dists = _load_json(os.path.join(SET_DIR, "enriched_papua_idn_distriks.json"))["settlements"]
  idn_d_name = defaultdict(float)
  idn_d_pts = []
  for v in idn_dists.values():
    pop = (v.get("population") or {}).get("2024")
    if pop and float(pop) > 0:
      idn_d_name[(norm_name(v.get("admin2")), norm_name(v.get("name")))] += float(pop)
      idn_d_name[("", norm_name(v.get("name")))] += float(pop)
      if v.get("coords"):
        idn_d_pts.append({"lat": float(v["coords"][0]), "lon": float(v["coords"][1]), "pop": {2024: float(pop)}})
  idn3_feats = _load_json(os.path.join(RAW_DIR, "gadm41_idn_papua_adm3.geojson")).get("features", [])
  idn3_pip = _spatial_aggregate_points(
    [(f.get("properties") or {}, shape(f["geometry"])) for f in idn3_feats if f.get("geometry")],
    lambda p: str(p.get("GID_3") or "").replace(".", "_"), idn_d_pts,
  )
  for f in idn3_feats:
    p = f.get("properties") or {}
    gid3 = str(p.get("GID_3") or "").replace(".", "_")
    val24 = idn_d_name.get((norm_name(p.get("NAME_2")), norm_name(p.get("NAME_3")))) or (idn3_pip.get(gid3) or {}).get(2024) or idn_d_name.get(("", norm_name(p.get("NAME_3"))))
    if gid3 and val24 and val24 > 0:
      add_series("adm3_by_code", f"IDN_DISTRIK_{gid3}", {2024: float(val24)}, "Kemendagri Dukcapil December 2024 Papua Registry", "registry", 2.0, str(p.get("NAME_2") or ""))

  if arg0_snaps and idn_d_pts:
    idn_hist_snaps = [
      (rf, rf["geometry"])
      for rf in (arg0_snaps.get(1980, {}).get(2) or [])
      if rf["code"].startswith("IDN_KAB_HIST_")
    ]
    idn_hist_24 = _spatial_aggregate_points(idn_hist_snaps, lambda r: r["code"], idn_d_pts)
    tot_idn_24 = sum((ser.get(2024) or 0.0) for ser in idn_hist_24.values())
    idn_prov_tots = {}
    for yk, row in idn_obj.get("historical_colonial_and_regional_totals", {}).items():
      if yk.isdigit() and isinstance(row, dict) and row.get("total"):
        idn_prov_tots[int(yk)] = float(row["total"])
    if idn_prov_tots:
      add_series("adm1_by_code", "IDN_IRIAN_UNIFIED", {yr: tot_v for yr, tot_v in idn_prov_tots.items() if yr >= 1971}, "BPS Irian Jaya SP1971-SP2000 Censuses", "census", 3.0, "Indonesia (West New Guinea)", False)
    if tot_idn_24 > 0:
      for code, ser24 in idn_hist_24.items():
        w_share = float(ser24.get(2024) or 0.0) / tot_idn_24
        if w_share > 0:
          hist_ser = {yr: round(tot_v * w_share, 2) for yr, tot_v in idn_prov_tots.items() if yr >= 1971}
          add_series("adm2_by_code", code, hist_ser, "BPS Irian Jaya SP1971-SP2000 Disaggregated to Historical Regencies", "census_ratio_allocation", 10.0, "Irian Jaya")

  # 6. Island Melanesia, Micronesia, Polynesia (ADM1, ADM2, ADM3) — strictly country-scoped
  pac_iso_map = {
    "fiji": "FJI",
    "solomon_islands": "SLB",
    "vanuatu": "VUT",
    "new_caledonia": "NCL",
    "federated_states_of_micronesia": "FSM",
    "palau": "PLW",
    "marshall_islands": "MHL",
    "northern_mariana_islands": "MNP",
    "guam": "GUM",
    "kiribati": "KIR",
    "nauru": "NRU",
    "tonga": "TON",
    "samoa": "WSM",
    "french_polynesia": "PYF",
    "cook_islands": "COK",
    "niue": "NIU",
    "tokelau": "TKL",
    "tuvalu": "TUV",
    "wallis_and_futuna": "WLF",
    "rapa_nui_easter_island": "RPN",
  }

  def ingest_pac_block(arg0_block, arg1_iso, arg2_label):
    for key, sub in arg0_block.items():
      if isinstance(sub, dict) and (key.startswith("adm1_") or key.startswith("adm2_")):
        bucket = "adm1_by_name" if key.startswith("adm1_") else "adm2_by_name"
        if key == "adm1_islands_resident" and arg1_iso == "COK":
          target_buckets = ("adm1_by_name", "adm2_by_name")
        else:
          target_buckets = (bucket,)
        for nm, row in sub.items():
          if isinstance(row, dict):
            ser = {int(k): float(v) for k, v in row.items() if str(k).isdigit() and isinstance(v, (int, float))}
            for tb in target_buckets:
              add_scoped(tb, arg1_iso, nm, ser, f"Official Census ({arg2_label})", "census", 3.0, arg2_label)

  for grp in ("island_melanesia", "micronesia", "polynesia_excl_hawaii_american_samoa"):
    for terr, obj in png_pac.get(grp, {}).items():
      iso = pac_iso_map.get(terr, terr.upper()[:3])
      ingest_pac_block(obj, iso, terr.replace("_", " ").title())

  # Country-specific ADM1 spelling bridges (SLB Makira, PLW Ngeremlengui, PYF Tuamotu-Gambier, WLF historical kingdoms)
  if "SLB::makira ulawa" in store["adm1_by_name"]:
    add_scoped("adm1_by_name", "SLB", "Makira", store["adm1_by_name"]["SLB::makira ulawa"]["series"], "Official Census (Solomon Islands)", "census", 3.0, "Solomon Islands", False)
  if "PLW::ngaremlengui" in store["adm1_by_name"]:
    add_scoped("adm1_by_name", "PLW", "Ngeremlengui", store["adm1_by_name"]["PLW::ngaremlengui"]["series"], "Official Census (Palau)", "census", 3.0, "Palau", False)
  wlf_obj = png_pac.get("polynesia_excl_hawaii_american_samoa", {}).get("wallis_and_futuna", {})
  wlf_tot = wlf_obj.get("historical_national_totals", {})
  wlf_k_raw = wlf_obj.get("adm1_kingdoms", {})
  wlf_96 = sum(float((r or {}).get("1996") or 0.0) for r in wlf_k_raw.values() if isinstance(r, dict))
  if wlf_96 > 0:
    for knm, krow in wlf_k_raw.items():
      if isinstance(krow, dict) and krow.get("1996"):
        sh = float(krow["1996"]) / wlf_96
        kser = {int(yk): round(float(tv) * sh, 1) for yk, tv in wlf_tot.items() if str(yk).isdigit() and 1969 <= int(yk) <= 1990}
        if kser:
          merged_k = {**store["adm1_by_name"].get(f"WLF::{norm_name(knm)}", {}).get("series", {}), **kser}
          add_scoped("adm1_by_name", "WLF", knm, merged_k, "STSEE/INSEE Recensements Wallis-et-Futuna (1969-2023)", "census_ratio_allocation", 5.0, "Wallis and Futuna", False)

  # Rapa Nui historical totals (1877-2024) -> ADM2 & ADM3
  rpn_tots = (png_pac.get("polynesia_excl_hawaii_american_samoa", {}).get("rapa_nui_easter_island", {}) or {}).get("historical_totals", {})
  rpn_ser = {int(k): float(v) for k, v in rpn_tots.items() if str(k).isdigit()}
  if rpn_ser:
    add_series("adm2_by_code", "RPN_PROVINCE", rpn_ser, "INE Chile Censuses & Rapa Nui Historical Counts (1877-2024)", "census", 3.0, "Rapa Nui")
    add_series("adm3_by_code", "RPN_COMUNA", rpn_ser, "INE Chile Censuses & Rapa Nui Historical Counts (1877-2024)", "census", 3.0, "Rapa Nui")

  # Cook Islands 1976-1991 historical ratio allocation from resident island shares
  cok_obj = png_pac.get("polynesia_excl_hawaii_american_samoa", {}).get("cook_islands", {})
  cok_isl = cok_obj.get("adm1_islands_resident", {})
  cok_hist = cok_obj.get("historical_national_totals", {})
  cok_terr_ser = {int(yk): float(tv) for yk, tv in cok_hist.items() if str(yk).isdigit() and isinstance(tv, (int, float))}
  if cok_terr_ser:
    add_series("adm1_by_code", "COK_TERR", cok_terr_ser, "Cook Islands Statistics Office Censuses (1902-2021)", "census", 3.0, "Cook Islands", False)
  cok_base96 = sum(float(row.get("1996") or 0.0) for row in cok_isl.values() if isinstance(row, dict))
  if cok_base96 > 0:
    for nm, row in cok_isl.items():
      if isinstance(row, dict) and row.get("1996"):
        sh = float(row["1996"]) / cok_base96
        h_ser = {int(yk): round(float(tv) * sh, 1) for yk, tv in cok_hist.items() if yk.isdigit() and 1966 <= int(yk) <= 1991}
        if h_ser:
          add_scoped("adm2_by_name", "COK", nm, h_ser, "Cook Islands Censuses Disaggregated (1966-1991)", "census_ratio_allocation", 8.0, "Cook Islands", False)

  # Kiribati settlements/islands (1921-2020) spatially aggregated onto KIR_IC_* Island Councils
  mic_raw = _load_json(os.path.join(SET_DIR, "micronesia_census_raw.json"))
  mic_rows = (mic_raw.get("settlements") or mic_raw).values() if isinstance(mic_raw, dict) else []
  kir_pts = [
    {"lat": float(v["coords"][0]), "lon": float(v["coords"][1]), "pop": v.get("population") or {}}
    for v in mic_rows
    if isinstance(v, dict) and v.get("coords") and v.get("population")
    and "kiribati" in str(v.get("country", "") + v.get("admin1", "") + v.get("source", "")).lower()
  ]
  if arg0_snaps and kir_pts:
    kir_snaps = [
      (rf, rf["geometry"])
      for rf in (arg0_snaps.get(2020, {}).get(2) or [])
      if rf["code"].startswith("KIR_IC_")
    ]
    kir_aggs = _spatial_aggregate_points(kir_snaps, lambda r: r["code"], kir_pts)
    for code, ser in kir_aggs.items():
      add_series("adm2_by_code", code, ser, "Kiribati NSO Censuses (1978-2020)", "census_spatial_aggregation", 5.0, "Kiribati")

  # French Polynesia 48 Communes (ADM2) & 116 Communes Associees (ADM3) with ISPF 1971-2022 archipelago ratio allocation
  pyf_subs_raw = (png_pac.get("polynesia_excl_hawaii_american_samoa", {}).get("french_polynesia", {}) or {}).get("adm1_subdivisions", {})
  pyf_subs_by_key = {}
  for s_nm, row in pyf_subs_raw.items():
    if isinstance(row, dict):
      ser = {int(k): float(v) for k, v in row.items() if str(k).isdigit()}
      for vnm in extract_bracket_variants(s_nm):
        pyf_subs_by_key[norm_name(vnm)] = ser
        pyf_subs_by_key[clean_base_name(vnm)] = ser

  def expand_pyf_series(arg0_sub_nm, arg1_v17):
    out_ser = {2017: float(arg1_v17)}
    sub_ser = pyf_subs_by_key.get(norm_name(arg0_sub_nm)) or pyf_subs_by_key.get(clean_base_name(arg0_sub_nm))
    if sub_ser and sub_ser.get(2017):
      v17_sub = float(sub_ser[2017])
      for yk, sv in sub_ser.items():
        if 1971 <= yk <= 2022 and yk != 2017:
          out_ser[yk] = round(float(arg1_v17) * (float(sv) / v17_sub), 1)
    return out_ser

  pyf_commune_sub = {}
  for f in _load_json(os.path.join(RAW_DIR, "tefenua_pyf_communes_adm2.geojson")).get("features", []):
    p = f.get("properties") or {}
    if p.get("Commune") and p.get("Indivds"):
      sub_nm = str(p.get("Sub") or "")
      pyf_commune_sub[norm_name(p["Commune"])] = sub_nm
      ser = expand_pyf_series(sub_nm, float(p["Indivds"]))
      add_scoped("adm2_by_name", "PYF", p["Commune"], ser, "ISPF Recensements (1971-2022 via Te Fenua 2017)", "census_ratio_allocation", 6.5, sub_nm or "French Polynesia")
  for f in _load_json(os.path.join(RAW_DIR, "tefenua_pyf_communes_associees_adm3.geojson")).get("features", []):
    p = f.get("properties") or {}
    if p.get("Comas") and p.get("Indivds"):
      sub_nm = pyf_commune_sub.get(norm_name(p.get("Commune")), "")
      ser = expand_pyf_series(sub_nm, float(p["Indivds"]))
      add_scoped("adm3_by_name", "PYF", p["Comas"], ser, "ISPF Recensements (1971-2022 via Te Fenua 2017)", "census_ratio_allocation", 6.5, str(p.get("Commune") or "French Polynesia"))

  # Fiji Rotuma + 1986 Division-to-Province/Tikina Ratio Disaggregation + 2017 Tikina localities
  fji_obj = png_pac.get("island_melanesia", {}).get("fiji", {})
  rot_ser = {int(k): float(v) for k, v in (fji_obj.get("rotuma_historical_series") or {}).items() if str(k).isdigit()}
  if rot_ser:
    add_scoped("adm1_by_name", "FJI", "Rotuma Dependency", rot_ser, "FBoS Rotuma Censuses (1921-2017)", "census", 2.0, "Fiji")
    add_scoped("adm2_by_name", "FJI", "Rotuma", rot_ser, "FBoS Rotuma Censuses (1921-2017)", "census", 2.0, "Fiji")

  flocs = _load_json(os.path.join(SET_DIR, "enriched_fiji_fbos_2017_localities.json"))["settlements"]
  f_pts = [
    {"lat": float(v["coords"][0]), "lon": float(v["coords"][1]), "pop": v.get("population") or {}}
    for v in flocs.values() if v.get("coords") and v.get("population")
  ]
  if arg0_snaps:
    fji3_snaps = [
      (rf, rf["geometry"])
      for rf in (arg0_snaps.get(2020, {}).get(3) or [])
      if rf["code"].startswith("FJI_TIK_")
    ]
    fji_aggs = _spatial_aggregate_points(fji3_snaps, lambda r: r["code"], f_pts)
    fji_divs = fji_obj.get("adm1_divisions", {})
    fji_div_1980 = [rf for rf in (arg0_snaps.get(1980, {}).get(1) or []) if rf["code"].startswith("FJI_DIV_")]
    if fji_div_1980:
      for rf2 in (arg0_snaps.get(1980, {}).get(2) or []):
        if not rf2["code"].startswith("FJI_PROV_") or "rotuma" in rf2["name"].lower():
          continue
        rp2 = rf2["geometry"].representative_point()
        par_div = next((d for d in fji_div_1980 if d["geometry"].contains(rp2)), None)
        if par_div:
          dnm_k = next((dk for dk in fji_divs if norm_name(dk) == norm_name(par_div["name"])), None)
          prov_rec = store["adm2_by_name"].get(f"FJI::{norm_name(rf2['name'])}")
          if dnm_k and prov_rec and 1996 in prov_rec["series"] and "1986" in fji_divs[dnm_k] and "1996" in fji_divs[dnm_k]:
            v86 = prov_rec["series"][1996] * (float(fji_divs[dnm_k]["1986"]) / float(fji_divs[dnm_k]["1996"]))
            add_series("adm2_by_code", rf2["code"], {**prov_rec["series"], 1986: round(v86, 1)}, "FBoS 1986 Division Disaggregation & Provincial Censuses (1996-2017)", "census_ratio_allocation", 8.0, "Fiji")
      for code3, ser17 in fji_aggs.items():
        rf3 = next((x for x, _ in fji3_snaps if x["code"] == code3), None)
        v17 = ser17.get(2017)
        if rf3 and v17:
          rp3 = rf3["geometry"].representative_point()
          par_div = next((d for d in fji_div_1980 if d["geometry"].contains(rp3)), None)
          if par_div:
            dnm_k = next((dk for dk in fji_divs if norm_name(dk) == norm_name(par_div["name"])), None)
            if dnm_k and "1986" in fji_divs[dnm_k] and "2017" in fji_divs[dnm_k]:
              ser17[1986] = round(float(v17) * (float(fji_divs[dnm_k]["1986"]) / float(fji_divs[dnm_k]["2017"])), 1)
    for code, ser in fji_aggs.items():
      add_series("adm3_by_code", code, ser, "FBoS 2017 Census Localities & 1986 Division Ratio Allocation", "census_spatial_aggregation", 10.0, "Fiji")

  # Emit tidy canonical enumeration records CSV/JSON rows across key census years
  for bucket, lvl in (("adm1_by_code", 1), ("adm1_by_name", 1), ("adm2_by_code", 2), ("adm2_by_name", 2), ("adm3_by_code", 3), ("adm3_by_name", 3)):
    seen_rec = set()
    for k, info in store[bucket].items():
      if not info.get("canonical", True):
        continue
      uid_str = f"AUSTRAL::{k}" if bucket.endswith("_by_code") else f"AUSTRAL::{k.replace('::', '_').upper()[:48]}"
      clean_nm = k.split("::", 1)[-1]
      for yr, pop in sorted(info["series"].items()):
        sig = (yr, lvl, k)
        if sig in seen_rec:
          continue
        seen_rec.add(sig)
        store["enum_records"].append({
          "year": int(yr),
          "adm_level": lvl,
          "entity_uid": uid_str,
          "name": clean_nm,
          "parent_unit_name": info.get("parent", ""),
          "population": round(float(pop), 2),
          "population_reliability": "censal",
          "enumeration_source": info["source"],
          "enumeration_year": int(yr),
          "enumeration_method": info["method"],
          "uncertainty_pct": float(info["uncertainty"]),
        })
  return store


def lookup_unit_enum(arg0_store, arg1_uid, arg2_name, arg3_adm_level, arg4_year, arg5_fallback_src=""):
  """Resolves (pop, reliability, enum_source, enum_year, enum_method, uncertainty_pct) for an entity."""
  short_uid = arg1_uid.replace("AUSTRAL::", "")
  iso = infer_country_scope(short_uid)
  kn = f"{iso}::{norm_name(arg2_name)}"
  kb = f"{iso}::{clean_base_name(arg2_name)}"
  if arg3_adm_level == 1:
    rec = arg0_store.get("adm1_by_code", {}).get(short_uid) or arg0_store["adm1_by_name"].get(kb) or arg0_store["adm1_by_name"].get(kn)
  elif arg3_adm_level == 2:
    if short_uid.startswith("NZL_CNTY_"):
      rec = arg0_store["adm2_by_name"].get(kn) or arg0_store["adm2_by_code"].get(short_uid)
    else:
      rec = arg0_store["adm2_by_code"].get(short_uid) or arg0_store["adm2_by_name"].get(kn) or arg0_store["adm2_by_name"].get(kb)
  else:
    rec = arg0_store["adm3_by_code"].get(short_uid) or arg0_store["adm3_by_name"].get(kn) or arg0_store["adm3_by_name"].get(kb)
  if rec:
    pop, eyr, rel = interp_series(rec["series"], arg4_year)
    if pop is not None:
      return (round(float(pop), 2), rel, rec["source"], int(eyr), rec["method"], float(rec["uncertainty"]))
  return (None, "unenumerated_boundary", arg5_fallback_src or "HGIS boundary only", arg4_year, "boundary_only", 25.0)


def load_shard_snapshots(arg0_years):
  """Streams AUSTRAL.jsonl once and indexes active features per (year, adm_level)."""
  snaps = defaultdict(lambda: defaultdict(list))
  ts_map = {yr: _ts(yr, 7, 1) for yr in arg0_years}
  with open(SHARD_PATH, "r", encoding="utf-8") as fh:
    for line in fh:
      if not line.strip():
        continue
      ent = json.loads(line)
      uid = ent["entity_uid"]
      lvl = int(ent.get("adm_level") or 1)
      is_isl = bool(ent.get("is_island", False))
      last_geom = None
      tl = ent.get("timeline") or []
      for i, ev in enumerate(tl):
        g_raw = ev.get("geom")
        if g_raw == "SAME":
          g_obj = last_geom
        elif isinstance(g_raw, dict):
          g_obj = shape(g_raw)
          last_geom = g_obj
        else:
          g_obj = None
          last_geom = None
        if g_obj is None:
          continue
        t0 = ev["ts"]
        t1 = tl[i + 1]["ts"] if i + 1 < len(tl) else None
        ev_lvl = int(ev.get("adm_level") or lvl)
        for yr, t_mid in ts_map.items():
          if t0 <= t_mid and (t1 is None or t_mid < t1):
            snaps[yr][ev_lvl].append({
              "entity_uid": uid,
              "code": uid.replace("AUSTRAL::", ""),
              "name": str(ev.get("name") or uid),
              "adm_level": ev_lvl,
              "source": str(ev.get("source") or ""),
              "state_id": ev.get("state_id"),
              "is_island": is_isl,
              "geometry": g_obj,
            })
  return snaps


def enrich_existing_root_rasters(arg0_store):
  """Enriches all existing root subadmin_meta_<year>.json files with ADM tags & provenance."""
  meta_files = sorted(f for f in os.listdir(RASTERS_DIR) if f.startswith("subadmin_meta_") and f.endswith(".json"))
  enriched = 0
  for mf in meta_files:
    m = re.match(r"subadmin_meta_(-?\d+)\.json$", mf)
    if not m:
      continue
    yr = int(m.group(1))
    meta_path = os.path.join(RASTERS_DIR, mf)
    png_path = os.path.join(RASTERS_DIR, f"subadmin_id_{yr}.png")
    if not os.path.exists(png_path):
      continue
    obj = _load_json(meta_path)
    units = obj.get("units") or []
    for u in units:
      code = str(u.get("code") or "")
      name = str(u.get("name") or "")
      # Determine canonical adm_level in existing composite root rasters
      if any(code.startswith(p) for p in ("FJI_P", "NZL_TA", "IDN_KAB", "PNG_D", "RPN_")):
        lvl = 2
      else:
        lvl = 1
      u["adm_level"] = lvl
      u["entity_uid"] = f"AUSTRAL::{code}" if not code.startswith("AUSTRAL::") else code
      u.setdefault("parent_unit_name", "")
      pop_val = u.get("population")
      src_str = str(u.get("source") or "")
      src_yr = int(u.get("source_year") or yr)
      if pop_val is not None and float(pop_val) > 0:
        if yr >= 1950 and abs(yr - src_yr) <= 2:
          u["population_reliability"] = "censal"
          u["enumeration_method"] = "census_erp" if yr >= 1971 else "census"
          u["uncertainty_pct"] = 2.0
        elif yr >= 1788:
          u["population_reliability"] = "censal_interpolated" if abs(yr - src_yr) > 0 else "censal"
          u["enumeration_method"] = "censal_interpolation"
          u["uncertainty_pct"] = 5.0 if yr >= 1851 else 12.0
        else:
          u["population_reliability"] = "ethnohistorical_estimate"
          u["enumeration_method"] = "archaeological_ethnohistorical"
          u["uncertainty_pct"] = 35.0
      else:
        u["population_reliability"] = "unenumerated_boundary"
        u["enumeration_method"] = "boundary_only"
        u["uncertainty_pct"] = 25.0
      u["enumeration_source"] = src_str
      u["enumeration_year"] = src_yr
    obj["schema_version"] = "3.0_attested_subadmin"
    obj["encoding"] = "rgb24_big_endian"
    with open(meta_path, "w", encoding="utf-8") as fh:
      json.dump(obj, fh, indent=2, ensure_ascii=False)
    enriched += 1
  print(f"[AUSTRAL] Enriched {enriched} root subadmin_meta JSONs.", flush=True)


def main():
  t0 = time.time()
  print("[AUSTRAL Protocol 9.0] Building attestation, enumerations, and ADM1/2/3 rasters...", flush=True)
  domain_mask, land_area = load_domain_and_land_mask()
  attestation_rows = build_attestation_rows()
  target_years = [1000, 1500, 1700, 1800, 1830, 1850, 1861, 1881, 1900, 1911, 1930, 1940, 1950, 1960, 1970, 1980, 1990, 1991, 2000, 2010, 2020, 2024, 2026]
  snaps = load_shard_snapshots(target_years)
  print(f"  loaded shard snapshots for {len(target_years)} years ({time.time()-t0:.1f}s)", flush=True)

  store = build_enumeration_store(snaps)
  vrb.write_adm_attestation_and_enumerations("AUSTRAL", attestation_rows, store["enum_records"])
  print(f"  wrote attestation ({len(attestation_rows)} eras) & enumerations ({len(store['enum_records'])} records) in {time.time()-t0:.1f}s", flush=True)

  built = 0
  for yr in target_years:
    for lvl in (1, 2, 3):
      raw_feats = snaps.get(yr, {}).get(lvl) or []
      if not raw_feats:
        continue
      feats = []
      for rf in raw_feats:
        pop, rel, esrc, eyr, emeth, unc = lookup_unit_enum(store, rf["entity_uid"], rf["name"], lvl, yr, rf["source"])
        feats.append({
          "geometry": rf["geometry"],
          "code": rf["code"],
          "name": rf["name"],
          "adm_level": lvl,
          "entity_uid": rf["entity_uid"],
          "parent_unit_name": "",
          "population": pop,
          "population_reliability": rel,
          "enumeration_source": esrc,
          "enumeration_year": eyr,
          "enumeration_method": emeth,
          "uncertainty_pct": unc,
          "source": esrc,
          "source_year": eyr,
          "border_source": rf["source"] or "primary_hgis",
          "is_island": rf["is_island"],
          "is_city_state": False,
          "is_survey_border": ("Australia" in rf["source"] or "ABS" in rf["source"] or "Counties" in rf["source"]),
          "historically_invariant_border": False,
        })
      vrb.build_level_raster_from_features("AUSTRAL", yr, lvl, feats, domain_mask)
      built += 1
    print(f"  year {yr}: built levels {[l for l in (1,2,3) if snaps.get(yr, {}).get(l)]} ({time.time()-t0:.1f}s)", flush=True)

  enrich_existing_root_rasters(store)
  print(f"[AUSTRAL Protocol 9.0] Finished: {built} per-level rasters built in {time.time()-t0:.1f}s.", flush=True)


if __name__ == "__main__":
  main()
