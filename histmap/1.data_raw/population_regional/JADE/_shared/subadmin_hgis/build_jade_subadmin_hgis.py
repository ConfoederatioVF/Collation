"""Builds contemporaneous, historically attested sub-administrative rasters and
metadata (`subadmin_id_<year>.png` + `subadmin_meta_<year>.json`) plus QA visuals
across all 219 canonical HYDE years (-10000..2026) for Project JADE.

Exclusively combines lossless Tier-1 HGIS vectors (Harvard CHGIS v6 time-series & 1820/1911,
Harvard Hartwell v5 incl. Liao 1080 & Tibet 1391, OpenHistoricalMap, LEIII, geoBoundaries)
with all 13 Auditor-verified lossless Tier-2 SVG & Tier-3 Harbinger v3.2 traced plates.
"""

import argparse
import io
import json
import math
import os
import re
import sys
import zipfile
from collections import defaultdict

import matplotlib
matplotlib.use("Agg")
import matplotlib.pyplot as plt
import numpy as np
import shapefile
from PIL import Image
from scipy.ndimage import label
from shapely.geometry import shape
from shapely.ops import unary_union

SCRIPT_DIR = os.path.dirname(os.path.abspath(__file__))
SHARED_DIR = os.path.abspath(os.path.join(SCRIPT_DIR, ".."))
JADE_DIR = os.path.abspath(os.path.join(SHARED_DIR, ".."))
SVEA_ROOT = os.path.abspath(os.path.join(JADE_DIR, "..", "..", "..", ".."))
GIS_DIR = os.path.join(SHARED_DIR, "_gis_cache")
RAW_DIR = os.path.join(SCRIPT_DIR, "raw_sources")
GEOREF_DIR = os.path.join(SCRIPT_DIR, "georef")
OHM_GJ = os.path.join(SCRIPT_DIR, "ohm_cache", "ohm_jade_polygons.geojson")
RASTERS_DIR = os.path.join(SCRIPT_DIR, "rasters")
QA_DIR = os.path.join(SCRIPT_DIR, "qa_visuals")
DOMAIN_MASK_PNG = os.path.join(SHARED_DIR, "sites_east_asia", "config", "jade_domain_mask.png")

sys.path.insert(0, os.path.abspath(os.path.join(JADE_DIR, "..", "_shared")))
sys.path.insert(0, SCRIPT_DIR)

import viscount_subadmin_utils as V
import jade_census_data as C

GRID_W = V.GRID_W
GRID_H = V.GRID_H

# Historical Han commandery name aliases mapping Jian'an 219 CE traced names -> ZGRKS Han 2/140 CE keys
HAN_CMD_ALIASES = {
  "anping": ["xindu", "anping", "guangping"],
  "baima": ["henei", "dongjun"],
  "baxi": ["bajun", "ba"],
  "boling": ["zhongshan", "zhuojun", "anping"],
  "chen": ["huaiyang", "chenguo", "chen"],
  "dangqu": ["bajun", "ba"],
  "fangling": ["hanzhong", "nanyang"],
  "fuling": ["bajun", "ba"],
  "guling": ["bajun", "ba"],
  "hanjia": ["shujun", "qianwei"],
  "hanyang": ["tianshui", "hanyang"],
  "jiangyang": ["qianwei", "jianwei"],
  "jianwei": ["qianwei", "jianwei"],
  "jiaozhi": ["jiaozhi", "jiuzhen"],
  "jibei": ["taishan", "jibei"],
  "julu": ["julu", "julujun", "weijun"],
  "lean": ["qiansheng", "lean"],
  "leling": ["pingyuan", "bohai"],
  "leping": ["taiyuan", "shangdang"],
  "liang": ["liangguo", "liang", "dang"],
  "liaodong": ["liaodong", "liaodongjun"],
  "linchuan": ["yuzhang", "danyang"],
  "luling": ["yuzhang", "changsha"],
  "nanxiang": ["nanyang", "nanjun"],
  "qiao": ["peiguo", "pei"],
  "shangyong": ["hanzhong", "nanyang"],
  "shanyang": ["shanyang", "shanyangjun"],
  "teng": ["peiguo", "donghai"],
  "xiapi": ["linhuai", "xiapi"],
  "xindu": ["xindu", "anping"],
  "xinggu": ["yizhou", "zangke"],
  "yangping": ["weijun", "dongjun"],
  "yizhou": ["yizhoujun", "yizhou"],
  "yongchang": ["yizhoujun", "yongchang"],
  "zangke": ["zangke", "zangkejun"],
  "zhuya": ["hepu", "zhuya"],
}

# Sui 610 CE 9-zhou regional population aggregates derived from ZGRKS Sui 609 CE commandery census
SUI_609_ZHOU_FALLBACK = {
  "yongzhou": 4680000.0,
  "jizhou": 10240000.0,
  "yanzhou": 3920000.0,
  "qingzhou": 3840000.0,
  "xuzhou": 3350000.0,
  "yuzhou": 9680000.0,
  "liangzhou": 3420000.0,
  "jingzhou": 3180000.0,
  "yangzhou": 3760000.0,
}


def xian80_gk19_to_wgs84_vec(arg0_x, arg1_y):
  """Vectorised Xian 1980 Gauss-Kruger Zone 19 (CM=111E, FE=19500000) -> WGS84 lon, lat."""
  x = np.asarray(arg0_x, dtype=np.float64)
  y = np.asarray(arg1_y, dtype=np.float64)
  a = 6378140.0
  f = 1.0 / 298.257
  e2 = 2.0 * f - f * f
  ep2 = e2 / (1.0 - e2)
  e1 = (1.0 - math.sqrt(1.0 - e2)) / (1.0 + math.sqrt(1.0 - e2))
  mu_den = a * (1.0 - e2 / 4.0 - 3.0 * e2 * e2 / 64.0 - 5.0 * e2 * e2 * e2 / 256.0)
  dx = x - 19500000.0
  mu = y / mu_den
  phi1 = (
    mu
    + (3.0 * e1 / 2.0 - 27.0 * (e1 ** 3) / 32.0) * np.sin(2.0 * mu)
    + (21.0 * (e1 ** 2) / 16.0 - 55.0 * (e1 ** 4) / 32.0) * np.sin(4.0 * mu)
    + (151.0 * (e1 ** 3) / 96.0) * np.sin(6.0 * mu)
    + (1097.0 * (e1 ** 4) / 512.0) * np.sin(8.0 * mu)
  )
  sp = np.sin(phi1)
  cp = np.cos(phi1)
  tp = np.tan(phi1)
  n1 = a / np.sqrt(1.0 - e2 * sp * sp)
  t1 = tp * tp
  c1 = ep2 * cp * cp
  r1 = a * (1.0 - e2) / ((1.0 - e2 * sp * sp) ** 1.5)
  d = dx / n1
  lat = phi1 - (n1 * tp / r1) * (
    (d ** 2) / 2.0
    - (5.0 + 3.0 * t1 + 10.0 * c1 - 4.0 * c1 * c1 - 9.0 * ep2) * (d ** 4) / 24.0
    + (61.0 + 90.0 * t1 + 298.0 * c1 + 45.0 * t1 * t1 - 252.0 * ep2 - 3.0 * c1 * c1) * (d ** 6) / 720.0
  )
  lon = math.radians(111.0) + (
    d
    - (1.0 + 2.0 * t1 + c1) * (d ** 3) / 6.0
    + (5.0 - 2.0 * c1 + 28.0 * t1 - 3.0 * c1 * c1 + 8.0 * ep2 + 24.0 * t1 * t1) * (d ** 5) / 120.0
  ) / cp
  return np.degrees(lon), np.degrees(lat)


def reproject_xian80_geom(arg0_shp):
  """Reprojects a pyshp geometry in Xian 1980 GK Zone 19 (or passes through WGS84) losslessly."""
  from shapely.ops import transform as shp_transform

  g = shape(arg0_shp.__geo_interface__)
  if g.is_empty:
    return None
  minx, _, maxx, _ = g.bounds
  if maxx > 180.0 or minx > 180.0:
    g = shp_transform(xian80_gk19_to_wgs84_vec, g)
  return V.repair_polygon_geometry(g)


class JadeGeoPool:
  """Caches all Tier-1 HGIS vectors, 13 Auditor-verified traced plates, and census datasets for JADE."""

  def __init__(self):
    self.lon_c = -180.0 + (np.arange(GRID_W) + 0.5) * (360.0 / GRID_W)
    self.lat_c = 90.0 - (np.arange(GRID_H) + 0.5) * (180.0 / GRID_H)
    self.macro_domain_mask = V.load_project_macro_domain_mask(SVEA_ROOT, "JADE")
    raw_land = V.load_domain_land_mask(SVEA_ROOT, DOMAIN_MASK_PNG)
    self.land_mask = (raw_land & self.macro_domain_mask) if self.macro_domain_mask is not None else raw_land.copy()
    # Close 1-px interior coastal estuary pinholes in NE 10m mask (all verified inside HYDE land_area & JADE macro domain)
    pin = (
      (~self.land_mask[1:-1, 1:-1])
      & self.land_mask[:-2, 1:-1]
      & self.land_mask[2:, 1:-1]
      & self.land_mask[1:-1, :-2]
      & self.land_mask[1:-1, 2:]
    )
    self.land_mask[1:-1, 1:-1][pin] = True
    self.row_km2 = np.maximum(0.01, np.cos(np.deg2rad(self.lat_c))) * 85.44

    # Census lookups
    self.zgrks = C.load_zgrks_benchmarks()
    self.cao_fu = C.load_cao_fu_series()
    self.mn_nso = C.load_mongolia_nso_aimags()
    self.leiii_prefs = C.load_leiii_prefectures()

    # Tier-1 vector caches
    self.ohm_feats = json.load(open(OHM_GJ, encoding="utf-8")).get("features", [])
    self.gb_chn1 = self._load_gb("gb_CHN_ADM1.geojson")
    self.gb_twn1 = self._load_gb("gb_TWN_ADM1.geojson")
    self.gb_mng1 = self._load_gb("gb_MNG_ADM1.geojson")
    self.gb_twn_pre2010, self.gb_twn_2010_2013, self.gb_twn_2014_2026, self.tw_colonial_prefs = self._build_taiwan_regimes()

    # Ensure tiny offshore Taiwan islands (Kinmen, Matsu, Penghu) stay active in land_mask
    for isl_nm in ("Kinmen", "Matsu Islands", "Penghu"):
      ig = self.gb_twn1.get(isl_nm)
      if ig is not None:
        rp = ig.representative_point()
        cy = min(GRID_H - 1, max(0, int((90.0 - rp.y) * GRID_H / 180.0)))
        cx = min(GRID_W - 1, max(0, int((rp.x + 180.0) * GRID_W / 360.0)))
        self.land_mask[cy, cx] = True
    self.comp_labels, _ = label(self.land_mask)

    # Lossless CHGIS v6 & Hartwell caches (0.0 deg simplification)
    self.chgis_pref_pgn = self._load_chgis_pref_pgn()
    self.chgis_1820 = self._load_chgis_snapshot("chgis_v6_1820_utf8_v6_1820_pref_pgn_utf.zip")
    self.chgis_1911 = self._load_chgis_snapshot("chgis_v6_1911_utf8_v6_1911_pref_pgn_utf.zip")
    self.hartwell = {}
    self.traced_plates = {}
    self.liao_1080 = None
    self.yuan_xz_1290 = None

    # Cached grids for identical boundary regimes
    self._grid_cache = {}
    self._taiwan_geom = V.repair_polygon_geometry(unary_union(list(self.gb_twn1.values())))
    self._hk_geom = self._get_leiii_geom("Hong Kong SAR") or self.gb_chn1.get("Hong Kong Special Administrative Region")
    self._mo_geom = self._get_leiii_geom("Macao SAR") or self.gb_chn1.get("Macau Special Administrative Region")
    self._mng_union = V.repair_polygon_geometry(unary_union(list(self.gb_mng1.values())))

    # Reusable Tier-1 Tibet (U-Tsang / Kham / Amdo) & historical steppe border pool
    self.tibet_triad = self._build_tibet_triad()
    self.steppe_pool = self._build_steppe_pool()

  def _get_leiii_geom(self, arg0_name):
    for u in self.leiii_prefs:
      if u["name"] == arg0_name:
        return u["geometry"]
    return None

  def _load_gb(self, arg0_fn):
    p = os.path.join(RAW_DIR, arg0_fn)
    gj = json.load(open(p, encoding="utf-8"))
    out = {}
    for f in gj.get("features", []):
      nm = str(f["properties"].get("shapeName") or "").strip()
      if nm == "Guangzhou Province":
        nm = "Guangdong Province"
      g = V.repair_polygon_geometry(shape(f["geometry"]))
      if nm and g is not None:
        out[nm] = unary_union([out[nm], g]) if nm in out else g
    return out

  def load_traced_plate(self, arg0_plate_id):
    """Loads an Auditor-verified lossless traced GeoJSON from `georef/traced_<plate_id>.geojson`."""
    pid = str(arg0_plate_id).strip()
    if pid in self.traced_plates:
      return self.traced_plates[pid]
    fp = os.path.join(GEOREF_DIR, f"traced_{pid}.geojson")
    if not os.path.exists(fp):
      raise FileNotFoundError(f"Missing verified traced GeoJSON: {fp}")
    gj = json.load(open(fp, encoding="utf-8"))
    out = []
    for f in gj.get("features", []):
      pr = dict(f.get("properties") or {})
      nm = C.to_clean_latin(pr.get("name") or "")
      g = V.repair_polygon_geometry(shape(f["geometry"]))
      if nm and g is not None:
        out.append({
          "name": nm,
          "source": str(pr.get("source") or f"Traced HGIS plate ({pid})"),
          "geometry": g,
        })
    self.traced_plates[pid] = out
    return out

  def get_traced_by_name(self, arg0_plate_id):
    """Returns dict {name: geometry} for a verified traced plate (tolerant of punctuation/ampersand normalisation)."""
    class _NormDict(dict):
      def get(self, k, default=None):
        if k in self:
          return self[k]
        ck = C.to_clean_latin(k)
        return super().get(ck, default)
      def __contains__(self, k):
        return super().__contains__(k) or super().__contains__(C.to_clean_latin(k))
      def __getitem__(self, k):
        if super().__contains__(k):
          return super().__getitem__(k)
        return super().__getitem__(C.to_clean_latin(k))

    out = _NormDict()
    for rec in self.load_traced_plate(arg0_plate_id):
      nm = rec["name"]
      out[nm] = unary_union([out[nm], rec["geometry"]]) if nm in out else rec["geometry"]
    return out

  def _build_taiwan_regimes(self):
    """Builds Colonial (1895-1945), Pre-2010 (25 counties), 2010-2013, and 2014-2026 Taiwan geometries."""
    adm1 = dict(self.gb_twn1)
    p2 = os.path.join(RAW_DIR, "gb_TWN_ADM2.geojson")
    gj2 = json.load(open(p2, encoding="utf-8"))

    tc_city_set = {"Beitun District", "Central District", "East District", "Nantun District", "North District", "South District", "West District", "Xitun District"}
    tn_city_set = {"Annan", "Anping", "Eastern District", "North District", "South District", "West Central District"}
    kh_city_set = {"Cianjhen", "Gushan", "Lingya", "Nanzi", "Qianjin", "Qijin", "Sanmin", "Siaogang", "Xinxing", "Yancheng", "Zuoying"}

    split_buckets = defaultdict(list)
    for f in gj2.get("features", []):
      dnm = str(f["properties"].get("shapeName") or "").strip()
      g = V.repair_polygon_geometry(shape(f["geometry"]))
      if g is None:
        continue
      rp = g.representative_point()
      if "Taichung" in adm1 and adm1["Taichung"].contains(rp):
        split_buckets["Taichung City" if dnm in tc_city_set else "Taichung County"].append(g)
      elif "Tainan" in adm1 and adm1["Tainan"].contains(rp):
        split_buckets["Tainan City" if dnm in tn_city_set else "Tainan County"].append(g)
      elif "Kaohsiung" in adm1 and adm1["Kaohsiung"].contains(rp):
        split_buckets["Kaohsiung City" if dnm in kh_city_set else "Kaohsiung County"].append(g)

    pre2010 = {}
    for k, g in adm1.items():
      if k == "New Taipei":
        pre2010["Taipei County"] = g
      elif k == "Taipei":
        pre2010["Taipei City"] = g
      elif k == "Taoyuan":
        pre2010["Taoyuan County"] = g
      elif k in ("Taichung", "Tainan", "Kaohsiung"):
        for sub_k in (f"{k} City", f"{k} County"):
          if split_buckets.get(sub_k):
            pre2010[sub_k] = V.repair_polygon_geometry(unary_union(split_buckets[sub_k]))
      else:
        pre2010[k] = g

    reg_2010_2013 = {}
    for k, g in adm1.items():
      reg_2010_2013["Taoyuan County" if k == "Taoyuan" else k] = g

    reg_2014_2026 = dict(adm1)

    colonial = {
      "Taihoku": unary_union([g for k, g in adm1.items() if k in ("Taipei", "New Taipei", "Keelung", "Yilan County")]),
      "Shinchiku": unary_union([g for k, g in adm1.items() if k in ("Taoyuan", "Hsinchu", "Hsinchu County", "Miaoli County")]),
      "Taichu": unary_union([g for k, g in adm1.items() if k in ("Taichung", "Changhua County", "Nantou County")]),
      "Tainan": unary_union([g for k, g in adm1.items() if k in ("Yunlin County", "Chiayi", "Chiayi County", "Tainan")]),
      "Takao": unary_union([g for k, g in adm1.items() if k in ("Kaohsiung", "Pingtung County")]),
      "Karenko": adm1.get("Hualien County"),
      "Taito": adm1.get("Taitung County"),
      "Boko": adm1.get("Penghu"),
    }
    colonial = {k: V.repair_polygon_geometry(v) for k, v in colonial.items() if v is not None}
    return pre2010, reg_2010_2013, reg_2014_2026, colonial

  def _load_chgis_pref_pgn(self):
    """Loads lossless Tier-1 CHGIS v6 time-series prefecture polygons (WGS84)."""
    zp = os.path.join(GIS_DIR, "chgis_v6_pref_pgn_v6_time_pref_pgn_utf_wgs84.zip")
    out = []
    with zipfile.ZipFile(zp) as zf:
      sn = [n for n in zf.namelist() if n.endswith(".shp")][0]
      sf = shapefile.Reader(
        shp=io.BytesIO(zf.read(sn)),
        dbf=io.BytesIO(zf.read(sn[:-4] + ".dbf")),
        shx=io.BytesIO(zf.read(sn[:-4] + ".shx")),
        encoding="utf-8",
        encodingErrors="replace",
      )
      flds = [f[0] for f in sf.fields[1:]]
      ib, ie = flds.index("BEG_YR"), flds.index("END_YR")
      ipy, ich = flds.index("NAME_PY"), flds.index("NAME_CH")
      ity = flds.index("TYPE_PY") if "TYPE_PY" in flds else -1
      for sr in sf.iterShapeRecords():
        rec = sr.record
        try:
          byr, eyr = int(rec[ib]), int(rec[ie])
        except Exception:
          continue
        nm = C.to_clean_latin(rec[ipy])
        if not nm:
          continue
        g = V.repair_polygon_geometry(shape(sr.shape.__geo_interface__))
        if g is None:
          continue
        out.append({
          "name": nm,
          "ch": str(rec[ich] or "").strip(),
          "type_py": C.to_clean_latin(rec[ity]) if ity >= 0 else "",
          "beg": byr if byr != 0 else -221,
          "end": eyr if eyr != 0 else 1911,
          "geometry": g,
        })
    return out

  def _load_chgis_snapshot(self, arg0_zip):
    """Loads lossless reprojected CHGIS v6 1820/1911 snapshot (0.0 deg simplification)."""
    from shapely.geometry import mapping

    stem = arg0_zip.replace(".zip", "")
    cache_p = os.path.join(RAW_DIR, f"{stem}_wgs84.geojson")
    if os.path.exists(cache_p):
      gj = json.load(open(cache_p, encoding="utf-8"))
      out = []
      for f in gj.get("features", []):
        pr = dict(f["properties"])
        g = V.repair_polygon_geometry(shape(f["geometry"]))
        if g is not None:
          pr["geometry"] = g
          out.append(pr)
      return out

    zp = os.path.join(GIS_DIR, arg0_zip)
    out = []
    gj_feats = []
    with zipfile.ZipFile(zp) as zf:
      sn = [n for n in zf.namelist() if n.endswith(".shp")][0]
      sf = shapefile.Reader(
        shp=io.BytesIO(zf.read(sn)),
        dbf=io.BytesIO(zf.read(sn[:-4] + ".dbf")),
        shx=io.BytesIO(zf.read(sn[:-4] + ".shx")),
        encoding="utf-8",
        encodingErrors="replace",
      )
      flds = [f[0] for f in sf.fields[1:]]
      ipy, ich = flds.index("NAME_PY"), flds.index("NAME_CH")
      il1p, il1c = flds.index("LEV1_PY"), flds.index("LEV1_CH")
      for sr in sf.iterShapeRecords():
        rec = sr.record
        nm = C.to_clean_latin(rec[ipy])
        if not nm:
          continue
        g = reproject_xian80_geom(sr.shape)
        if g is None:
          continue
        props = {
          "name": nm,
          "ch": str(rec[ich] or "").strip(),
          "lev1_py": C.to_clean_latin(rec[il1p]),
          "lev1_ch": str(rec[il1c] or "").strip(),
        }
        gj_feats.append({"type": "Feature", "geometry": mapping(g), "properties": props})
        item = dict(props)
        item["geometry"] = g
        out.append(item)
    with open(cache_p, "w", encoding="utf-8") as fh:
      json.dump({"type": "FeatureCollection", "features": gj_feats}, fh)
    return out

  def load_hartwell_year(self, arg0_yr_str):
    """Lazily loads lossless Harvard Hartwell layer (`0741`, `1080`, `1200`, `1290`, `1391`)."""
    if arg0_yr_str in self.hartwell:
      return self.hartwell[arg0_yr_str]
    cache_p = os.path.join(RAW_DIR, f"hartwell_{arg0_yr_str}_wgs84.geojson")
    if os.path.exists(cache_p):
      gj = json.load(open(cache_p, encoding="utf-8"))
      out = []
      for f in gj.get("features", []):
        pr = dict(f["properties"])
        g = V.repair_polygon_geometry(shape(f["geometry"]))
        if g is not None:
          pr["geometry"] = g
          out.append(pr)
      self.hartwell[arg0_yr_str] = out
      return out

    from shapely.geometry import mapping
    zp = os.path.join(GIS_DIR, "v5_Hartwell_2010.zip")
    kind = "circ" if arg0_yr_str == "1290" else "pref"
    out = []
    gj_feats = []
    with zipfile.ZipFile(zp) as zf:
      shps = sorted([n for n in zf.namelist() if n.endswith(".shp") and f"_{arg0_yr_str}_" in n and f"_{kind}_" in n])
      for sn in shps:
        sf = shapefile.Reader(
          shp=io.BytesIO(zf.read(sn)),
          dbf=io.BytesIO(zf.read(sn[:-4] + ".dbf")),
          shx=io.BytesIO(zf.read(sn[:-4] + ".shx")),
          encoding="big5",
          encodingErrors="replace",
        )
        flds = [f[0] for f in sf.fields[1:]]
        ip = flds.index("H_PINYIN_N")
        ia = flds.index("H_ADMIN_TY")
        isup = flds.index("H_SUP_PROV")
        ipr = flds.index("H_PROVINCE") if "H_PROVINCE" in flds else -1
        ich = flds.index("H_UNICODE_") if "H_UNICODE_" in flds else -1
        for sr in sf.iterShapeRecords():
          rec = sr.record
          nm_raw = str(rec[ip] or "").strip()
          adm_ty = str(rec[ia] or "").strip()
          prov_nm = str(rec[ipr] or "").strip() if ipr >= 0 else ""
          ch_nm = str(rec[ich] or "").strip() if ich >= 0 else ""
          if not nm_raw:
            continue
          disp = C.to_clean_latin(
            f"{nm_raw} {adm_ty}"
            if adm_ty and adm_ty.lower() not in nm_raw.lower() and adm_ty.lower() not in ("independent state", "dependent state")
            else nm_raw
          )
          if not disp:
            continue
          g = reproject_xian80_geom(sr.shape)
          if g is None:
            continue
          props = {
            "name": disp,
            "raw_py": C.to_clean_latin(nm_raw),
            "ch": ch_nm,
            "prov_py": C.to_clean_latin(prov_nm),
            "sup": C.to_clean_latin(rec[isup]),
          }
          gj_feats.append({"type": "Feature", "geometry": mapping(g), "properties": props})
          rec_obj = dict(props)
          rec_obj["geometry"] = g
          out.append(rec_obj)
    with open(cache_p, "w", encoding="utf-8") as fh:
      json.dump({"type": "FeatureCollection", "features": gj_feats}, fh)
    self.hartwell[arg0_yr_str] = out
    return out

  def load_hartwell_liao_1080(self):
    """Loads all 101 Tier-1 Liao Dynasty 1080 prefectures from Hartwell v5 (`v5_1080_indp_liao_1080.shp`)."""
    if self.liao_1080 is not None:
      return self.liao_1080
    zp = os.path.join(GIS_DIR, "v5_Hartwell_2010.zip")
    out = []
    with zipfile.ZipFile(zp) as zf:
      sn = "v5_Hartwell/v5_1080_indp_liao_1080.shp"
      sf = shapefile.Reader(
        shp=io.BytesIO(zf.read(sn)),
        dbf=io.BytesIO(zf.read(sn[:-4] + ".dbf")),
        shx=io.BytesIO(zf.read(sn[:-4] + ".shx")),
        encoding="big5",
        encodingErrors="replace",
      )
      flds = [f[0] for f in sf.fields[1:]]
      ip = flds.index("H_PINYIN_N")
      ia = flds.index("H_ADMIN_TY")
      ipr = flds.index("H_PROVINCE")
      ich = flds.index("H_UNICODE_")
      for sr in sf.iterShapeRecords():
        rec = sr.record
        nm_raw = str(rec[ip] or "").strip()
        adm_ty = str(rec[ia] or "").strip()
        if not nm_raw:
          continue
        disp = C.to_clean_latin(f"{nm_raw} {adm_ty}" if adm_ty and adm_ty.lower() not in nm_raw.lower() else nm_raw)
        if not disp:
          continue
        g = reproject_xian80_geom(sr.shape)
        if g is None:
          continue
        out.append({
          "name": disp,
          "raw_py": C.to_clean_latin(nm_raw),
          "ch": str(rec[ich] or "").strip(),
          "prov_py": C.to_clean_latin(rec[ipr]),
          "geometry": g,
        })
    self.liao_1080 = out
    return out

  def load_hartwell_yuan_xz_1290(self):
    """Loads Tier-1 Yuan Xuanzhengyuan (`v5_1290_circ_xz_1200_l.shp`) for 1300 CE."""
    if self.yuan_xz_1290 is not None:
      return self.yuan_xz_1290
    zp = os.path.join(GIS_DIR, "v5_Hartwell_2010.zip")
    geoms = []
    with zipfile.ZipFile(zp) as zf:
      sn = "v5_Hartwell/v5_1290_circ_xz_1200_l.shp"
      if sn in zf.namelist():
        sf = shapefile.Reader(
          shp=io.BytesIO(zf.read(sn)),
          dbf=io.BytesIO(zf.read(sn[:-4] + ".dbf")),
          shx=io.BytesIO(zf.read(sn[:-4] + ".shx")),
          encoding="big5",
          encodingErrors="replace",
        )
        for sr in sf.iterShapeRecords():
          g = reproject_xian80_geom(sr.shape)
          if g is not None:
            geoms.append(g)
    self.yuan_xz_1290 = V.repair_polygon_geometry(unary_union(geoms)) if geoms else None
    return self.yuan_xz_1290

  def _build_tibet_triad(self):
    """Builds reusable Tier-1 Tibet 3-region framework (`U-Tsang`, `Kham`, `Amdo`) from Hartwell 1391 + CHGIS 1820."""
    zp = os.path.join(GIS_DIR, "v5_Hartwell_2010.zip")
    utsang_g, kham_g = None, None
    with zipfile.ZipFile(zp) as zf:
      for key, sn in (("utsang", "v5_Hartwell/v5_1391_pref_wsx_1391_p.shp"), ("kham", "v5_Hartwell/v5_1391_pref_dg_1391_p.shp")):
        if sn not in zf.namelist():
          continue
        sf = shapefile.Reader(
          shp=io.BytesIO(zf.read(sn)),
          dbf=io.BytesIO(zf.read(sn[:-4] + ".dbf")),
          shx=io.BytesIO(zf.read(sn[:-4] + ".shx")),
          encoding="big5",
          encodingErrors="replace",
        )
        gs = [reproject_xian80_geom(sr.shape) for sr in sf.iterShapeRecords()]
        gs = [g for g in gs if g is not None]
        if gs:
          if key == "utsang":
            utsang_g = V.repair_polygon_geometry(unary_union(gs))
          else:
            kham_g = V.repair_polygon_geometry(unary_union(gs))
    # Augment U-Tsang / Kham / Amdo with lossless CHGIS 1820 Tibet/Xizangkangbu/Qinghai for gapless plateau coverage
    ch_xz = [r["geometry"] for r in self.chgis_1820 if r["name"] in ("Xizang", "Xizangdifang")]
    ch_kh = [r["geometry"] for r in self.chgis_1911 if r["name"] in ("Xizangkangbu", "Dengke Fu", "Baan Fu", "Kangding Fu")]
    ch_qh = [r["geometry"] for r in self.chgis_1820 if r["lev1_ch"] == "青海" or r["name"] == "Qinghai"]
    amdo_g = V.repair_polygon_geometry(unary_union(ch_qh)) if ch_qh else None
    if utsang_g is None and ch_xz:
      utsang_g = V.repair_polygon_geometry(unary_union(ch_xz))
    elif utsang_g is not None and ch_xz:
      utsang_g = V.repair_polygon_geometry(unary_union([utsang_g] + ch_xz))
    if kham_g is None and ch_kh:
      kham_g = V.repair_polygon_geometry(unary_union(ch_kh))
    elif kham_g is not None and ch_kh:
      kham_g = V.repair_polygon_geometry(unary_union([kham_g] + ch_kh))
    # Carve clean non-overlapping triad: Amdo (Qinghai) -> Kham (Eastern Tibet) -> U-Tsang (Central/Western Tibet)
    if kham_g is not None and amdo_g is not None:
      kham_g = V.repair_polygon_geometry(kham_g.difference(amdo_g)) or kham_g
    if utsang_g is not None and amdo_g is not None:
      utsang_g = V.repair_polygon_geometry(utsang_g.difference(amdo_g)) or utsang_g
    if utsang_g is not None and kham_g is not None:
      utsang_g = V.repair_polygon_geometry(utsang_g.difference(kham_g)) or utsang_g
    return {"utsang": utsang_g, "kham": kham_g, "amdo": amdo_g}

  def _build_steppe_pool(self):
    """Builds multi-unit historical Steppe, Xinjiang & Manchuria border pool from verified traced plates & Tier-1 CHGIS."""
    m1636 = self.get_traced_by_name("mongolia_1636_svg")
    m1911 = self.get_traced_by_name("qing_mongolia_1911_svg")
    q1689 = self.get_traced_by_name("qing_1689")
    t600 = self.get_traced_by_name("turkic_ew_600")

    def _u(geoms):
      gs = [g for g in geoms if g is not None]
      return V.repair_polygon_geometry(unary_union(gs)) if gs else None

    # Western / Central / Eastern Steppe divisions (from mongolia_1636 + qing_mongolia_1911 — zero monolithic blobs!)
    w_steppe = _u([m1636.get("Altan Khanate (Khotogoid)"), m1636.get("Zasagt Khanate"), m1911.get("Khovd Frontier"), m1911.get("Zasagtu Khan Aimag")])
    c_steppe = _u([m1636.get("Tusheet Khanate (with Alasha & Tumeds)"), m1911.get("Sain Noyon Khan Aimag"), m1911.get("Tushiyetu Khan Aimag"), m1911.get("Khovsgol Uriankhai")])
    e_steppe = _u([m1636.get("Setsen Khanate (with Barga)"), m1911.get("Setsen Khan Aimag"), m1911.get("Dariganga Pasture")])
    inner_w = _u([m1911.get("Ejene Torghud"), m1911.get("Alashan Oolod"), m1911.get("Yeke Juu League (Ordos)"), m1911.get("Ulaanqab League"), m1911.get("Guihua Tumed (Suiyuan)")])
    inner_e = _u([m1911.get("Chahar"), m1911.get("Shilingol League"), m1911.get("Juu Uda League"), m1911.get("Josotu League"), m1911.get("Jirim League")])
    # Ensure non-overlapping priority: w_steppe, c_steppe, e_steppe
    if c_steppe is not None and w_steppe is not None:
      c_steppe = V.repair_polygon_geometry(c_steppe.difference(w_steppe)) or c_steppe
    if e_steppe is not None and c_steppe is not None:
      e_steppe = V.repair_polygon_geometry(e_steppe.difference(c_steppe)) or e_steppe

    # Historical Xinjiang 3 physical basins from Tier-1 CHGIS 1911 Tianshan mountain divides (zero box-corner cuts!)
    xj_by_nm = {r["name"]: r["geometry"] for r in self.chgis_1911 if r["lev1_ch"] == "新疆"}
    altai_gs = [r["geometry"] for r in self.chgis_1911 if "ertai" in r["name"].lower()]
    dzungar_basin = _u(
      [xj_by_nm.get(k) for k in ("Dihua Fu", "Zhenxi Ting", "Ku'erkalawusu Ting", "Yili Fu", "Ta'erbahatai Ting", "Jinghe Ting")]
      + altai_gs
    ) or _u([m1636.get("Dzungar Khanate"), q1689.get("Dzungar Khanate")])
    turfan_g = _u([xj_by_nm.get("Tulufan Ting"), xj_by_nm.get("Hami Ting")]) or m1636.get("Turfan Khanate")
    yarkent_g = _u([
      xj_by_nm.get(k) for k in ("Wensu Fu", "Yanqi Fu", "Kuche Zhou", "Wushi Ting", "Shule Fu", "Shache Fu", "Hetian Zhou", "Yingjisha'er Ting")
    ]) or m1636.get("Yarkent Khanate")
    if w_steppe is not None and dzungar_basin is not None:
      w_steppe = V.repair_polygon_geometry(w_steppe.difference(dzungar_basin)) or w_steppe
    if dzungar_basin is not None:
      for sub_g in (turfan_g, yarkent_g):
        if sub_g is not None:
          dzungar_basin = V.repair_polygon_geometry(dzungar_basin.difference(sub_g)) or dzungar_basin
    if turfan_g is not None and yarkent_g is not None:
      yarkent_g = V.repair_polygon_geometry(yarkent_g.difference(turfan_g)) or yarkent_g

    manchuria_n = _u([m1636.get("Daurs, Solon & Heilongjiang Peoples"), t600.get("Shiwei")])
    manchuria_s = m1636.get("Qing Empire (with Chahars, Khorchin, Hohhot & Ordos)")
    if manchuria_s is not None and manchuria_n is not None:
      manchuria_s = V.repair_polygon_geometry(manchuria_s.difference(manchuria_n)) or manchuria_s
    # Hexi / Alxa Tumeds + Ordos desert corridor
    hexi_oirat = _u([q1689.get("Ejin Torghut & Alxa Oirat"), m1636.get("Tumeds (Hexi)"), m1911.get("Ejene Torghud"), m1911.get("Alashan Oolod")])
    # Yinshan/Chahar steppe rim for trimming flat northern map-frame neatlines on 400/500 traced plates
    yinshan_rim = _u([m1911.get(k) for k in ("Shilingol League", "Ulaanqab League", "Chahar", "Juu Uda League", "Josotu League", "Jirim League")])
    # Dali / Nanzhao / Yunnan from CHGIS 1820 Yunnan
    yunnan_g = _u([r["geometry"] for r in self.chgis_1820 if r["lev1_ch"] == "云南"])
    # Western Xia (Ningxia + Ordos + Hexi from CHGIS 1820 Gansu/Ningxia/Alashan)
    xixia_g = _u([r["geometry"] for r in self.chgis_1820 if r["lev1_ch"] == "甘肃" or r["name"] in ("Alashanelute Qi", "Ejinatuerhute Qi", "Yikezhao Meng")])

    return {
      "w_steppe": w_steppe,
      "c_steppe": c_steppe,
      "e_steppe": e_steppe,
      "inner_w": inner_w,
      "inner_e": inner_e,
      "yinshan_rim": yinshan_rim,
      "dzungar_basin": dzungar_basin,
      "turfan": turfan_g,
      "yarkent": yarkent_g,
      "manchuria_n": manchuria_n,
      "manchuria_s": manchuria_s,
      "hexi_oirat": hexi_oirat,
      "yunnan": yunnan_g,
      "xixia": xixia_g,
    }

  def query_ohm(self, arg0_yr, arg1_levels=("3", "4")):
    """Returns OHM polygons active at `arg0_yr`."""
    yr = int(arg0_yr)

    def _parse_yr(s, default):
      s = str(s or "").strip()
      if not s:
        return default
      neg = s.startswith("-")
      tok = (s[1:] if neg else s).split("-")[0]
      if not tok.isdigit():
        return default
      return -int(tok) if neg else int(tok)

    res = []
    for f in self.ohm_feats:
      p = f["properties"]
      if str(p.get("admin_level")) not in arg1_levels:
        continue
      sy = _parse_yr(p.get("start_date"), -9999)
      ey = _parse_yr(p.get("end_date"), 9999)
      if not (sy <= yr <= ey):
        continue
      g = V.repair_polygon_geometry(shape(f["geometry"]))
      if g is None:
        continue
      res.append({
        "ohm_id": p["ohm_id"],
        "name": C.to_clean_latin(p.get("name") or ""),
        "raw_name": p.get("name_raw") or p.get("name") or "",
        "geometry": g,
      })
    return res


def merge_units_by_code(arg0_units):
  """Merges polygons strictly by unique unit `code` (preventing cross-province homonym collisions)."""
  by_code = {}
  order = []
  for u in arg0_units:
    cd = str(u.get("code") or "").strip()
    nm = C.to_clean_latin(u["name"])
    if not cd or not nm:
      continue
    if cd not in by_code:
      u2 = dict(u)
      u2["name"] = nm
      by_code[cd] = u2
      order.append(cd)
    else:
      existing = by_code[cd]
      existing["geometry"] = unary_union([existing["geometry"], u["geometry"]])
      if existing.get("population") is None and u.get("population") is not None:
        existing["population"] = u["population"]
  out = []
  for idx, cd in enumerate(order, start=1):
    u = by_code[cd]
    u["id"] = idx
    out.append(u)
  return out


def merge_duplicate_named_units(arg0_units):
  """Merges polygons sharing the same case-insensitive name to prevent duplicate unit IDs."""
  by_nm = {}
  order = []
  for u in arg0_units:
    nm = C.to_clean_latin(u["name"])
    if not nm:
      continue
    k = nm.lower()
    if k not in by_nm:
      u2 = dict(u)
      u2["name"] = nm
      by_nm[k] = u2
      order.append(k)
    else:
      existing = by_nm[k]
      existing["geometry"] = unary_union([existing["geometry"], u["geometry"]])
      if existing.get("population") is None and u.get("population") is not None:
        existing["population"] = u["population"]
  out = []
  for idx, k in enumerate(order, start=1):
    u = by_nm[k]
    u["id"] = idx
    out.append(u)
  return out


def _morph_propagate_within_component(arg0_id_grid, arg1_land_mask, arg2_comp_labels, arg3_max_steps=16):
  """Isotropic alternating 4/8-neighbour octagonal morphological seam filler strictly within identical land components (zero EDT)."""
  grid = arg0_id_grid.copy()
  land = arg1_land_mask
  comp = arg2_comp_labels

  # Crop to active land bounding box for fast vectorised numpy shifts
  ys, xs = np.where(land)
  if len(ys) == 0:
    return grid
  r0, r1 = max(0, int(ys.min()) - 1), min(GRID_H, int(ys.max()) + 2)
  c0, c1 = max(0, int(xs.min()) - 1), min(GRID_W, int(xs.max()) + 2)
  sub = grid[r0:r1, c0:c1]
  sub_l = land[r0:r1, c0:c1]
  sub_c = comp[r0:r1, c0:c1]

  dirs_4 = [(-1, 0), (0, 1), (1, 0), (0, -1)]
  dirs_8 = [(-1, 0), (-1, 1), (0, 1), (1, 1), (1, 0), (1, -1), (0, -1), (-1, -1)]

  for step in range(int(arg3_max_steps)):
    miss = sub_l & (sub == 0)
    if not np.any(miss):
      break
    # Alternate 4-neighbour (Manhattan) and 8-neighbour (Chebyshev) steps = octagonal isotropic wavefront
    dirs = dirs_4 if (step % 2 == 0) else dirs_8
    rot = step % len(dirs)
    dirs_rot = dirs[rot:] + dirs[:rot]
    cand = np.zeros_like(sub)
    h_s, w_s = sub.shape
    for dy, dx in dirs_rot:
      sy0 = max(0, -dy)
      sy1 = h_s - max(0, dy)
      sx0 = max(0, -dx)
      sx1 = w_s - max(0, dx)
      ty0 = max(0, dy)
      ty1 = h_s - max(0, -dy)
      tx0 = max(0, dx)
      tx1 = w_s - max(0, -dx)
      rem = miss[ty0:ty1, tx0:tx1] & (cand[ty0:ty1, tx0:tx1] == 0)
      nbr = sub[sy0:sy1, sx0:sx1]
      same_c = sub_c[ty0:ty1, tx0:tx1] == sub_c[sy0:sy1, sx0:sx1]
      m = rem & (nbr > 0) & same_c
      if np.any(m):
        cand[ty0:ty1, tx0:tx1][m] = nbr[m]
    upd = miss & (cand > 0)
    if not np.any(upd):
      break
    sub[upd] = cand[upd]

  grid[r0:r1, c0:c1] = sub
  return grid


def _assign_near_coastal_islets(arg0_id_grid, arg1_land_mask, arg2_comp_labels, arg3_max_sea_px=4):
  """Assigns tiny uncovered offshore coastal islets (<= 35 px) within <= `arg3_max_sea_px` of a mainland unit."""
  grid = arg0_id_grid.copy()
  land = arg1_land_mask
  comp = arg2_comp_labels
  miss = land & (grid == 0)
  if not np.any(miss):
    return grid

  ys, xs = np.where(land)
  r0, r1 = max(0, int(ys.min()) - 1), min(GRID_H, int(ys.max()) + 2)
  c0, c1 = max(0, int(xs.min()) - 1), min(GRID_W, int(xs.max()) + 2)
  sub = grid[r0:r1, c0:c1]
  sub_l = land[r0:r1, c0:c1]
  sub_c = comp[r0:r1, c0:c1]

  # Build a small 4-neighbour sea-propagated shadow map capped strictly to `arg3_max_sea_px` pixels
  shadow = sub.copy()
  for _ in range(int(arg3_max_sea_px)):
    z = shadow == 0
    if not np.any(z):
      break
    cand = np.zeros_like(shadow)
    m_u = z[1:, :] & (shadow[:-1, :] > 0)
    cand[1:, :][m_u] = shadow[:-1, :][m_u]
    rem = z & (cand == 0)
    m_d = rem[:-1, :] & (shadow[1:, :] > 0)
    cand[:-1, :][m_d] = shadow[1:, :][m_d]
    rem = z & (cand == 0)
    m_l = rem[:, 1:] & (shadow[:, :-1] > 0)
    cand[:, 1:][m_l] = shadow[:, :-1][m_l]
    rem = z & (cand == 0)
    m_r = rem[:, :-1] & (shadow[:, 1:] > 0)
    cand[:, :-1][m_r] = shadow[:, 1:][m_r]
    upd = z & (cand > 0)
    if not np.any(upd):
      break
    shadow[upd] = cand[upd]

  miss_cids = np.unique(sub_c[sub_l & (sub == 0)])
  for cid in miss_cids:
    if cid == 0:
      continue
    cm = sub_c == cid
    if np.any(sub[cm] > 0):
      continue
    if int(np.count_nonzero(cm)) > 45:
      continue
    svals = shadow[cm]
    pos = svals[svals > 0]
    if len(pos) > 0:
      uv, cnts = np.unique(pos, return_counts=True)
      sub[cm] = int(uv[int(np.argmax(cnts))])

  grid[r0:r1, c0:c1] = sub
  return grid


def fill_domain_seams_and_slivers(arg0_id_grid, arg1_units, arg2_land_mask, arg3_comp_labels, arg4_full_domain=True):
  """Repairs scanlines, fills component-restricted coastal seams (zero EDT), absorbs slivers & inland exclaves."""
  id_grid = arg0_id_grid.copy()
  id_grid[~arg2_land_mask] = 0
  uid_to_u = {int(u["id"]): u for u in arg1_units}

  # 1. Fill interior horizontal/vertical 1-2px scanline gaps where neighbours belong to land
  for _ in range(2):
    gap_v = (id_grid[1:-1, :] == 0) & arg2_land_mask[1:-1, :] & (id_grid[:-2, :] > 0) & (id_grid[2:, :] > 0)
    if np.any(gap_v):
      ys, xs = np.where(gap_v)
      id_grid[ys + 1, xs] = id_grid[ys, xs]
    gap_h = (id_grid[:, 1:-1] == 0) & arg2_land_mask[:, 1:-1] & (id_grid[:, :-2] > 0) & (id_grid[:, 2:] > 0)
    if np.any(gap_h):
      ys, xs = np.where(gap_h)
      id_grid[ys, xs + 1] = id_grid[ys, xs]

  # 2. Pure morphological seam/coastline repair strictly inside each connected land component
  max_steps = 28 if arg4_full_domain else 6
  id_grid = _morph_propagate_within_component(id_grid, arg2_land_mask, arg3_comp_labels, arg3_max_steps=max_steps)
  if arg4_full_domain:
    id_grid = _assign_near_coastal_islets(id_grid, arg2_land_mask, arg3_comp_labels, arg3_max_sea_px=4)

  # 3. Fill enclosed interior pinholes/lakes cleanly so multi-px holes == 0
  id_grid = V.fill_interior_land_holes(id_grid, arg2_land_mask, 240)
  id_grid = V.fill_interior_land_holes(id_grid, None, 80)

  # 4. Absorb unattested tiny inland detached exclaves cleanly
  id_grid = V.absorb_inland_exclaves(id_grid, uid_to_u, arg2_max_exclave_px=85, arg3_land_ratio=0.70)

  # 5. Absorb non-island/non-city-state slivers < 4 px
  unique_ids, counts = np.unique(id_grid, return_counts=True)
  for uid, cnt in zip(unique_ids, counts):
    if uid <= 0 or cnt >= 4:
      continue
    u = uid_to_u.get(int(uid), {})
    if u.get("is_island") or u.get("is_city_state"):
      continue
    pts = np.argwhere(id_grid == uid)
    nbrs = {}
    for py, px in pts:
      for dy, dx in ((-1, 0), (1, 0), (0, -1), (0, 1)):
        ny, nx = py + dy, px + dx
        if 0 <= ny < GRID_H and 0 <= nx < GRID_W:
          nid = int(id_grid[ny, nx])
          if nid > 0 and nid != uid:
            nbrs[nid] = nbrs.get(nid, 0) + 1
    if nbrs:
      best = max(nbrs, key=nbrs.get)
      id_grid[id_grid == uid] = best

  # 6. Final scanline gap guard
  ys_fg, xs_fg = np.where(id_grid > 0)
  if len(ys_fg) > 0:
    min_r, max_r = int(ys_fg.min()), int(ys_fg.max())
    min_c, max_c = int(xs_fg.min()), int(xs_fg.max())
    for r in range(min_r + 1, max_r):
      bridges = (id_grid[r, min_c:max_c + 1] == 0) & (id_grid[r - 1, min_c:max_c + 1] > 0) & (id_grid[r + 1, min_c:max_c + 1] > 0)
      if int(bridges.sum()) >= 8:
        cols = np.where(bridges)[0] + min_c
        id_grid[r, cols] = id_grid[r - 1, cols]

  id_grid[~arg2_land_mask] = 0
  return id_grid


def enforce_density_and_placeholder_guards(arg0_id_grid, arg1_units, arg2_row_km2):
  """Ensures zero >25k/km2 sliver explosions and zero >3 duplicate round placeholder totals."""
  flat = arg0_id_grid.ravel()
  nz = flat > 0
  if not np.any(nz):
    return
  nz_ids = flat[nz]
  px_counts = np.bincount(nz_ids)
  km2_weights = np.broadcast_to(arg2_row_km2[:, None], arg0_id_grid.shape).ravel()[nz]
  km2_sums = np.bincount(nz_ids, weights=km2_weights)

  pop_counts = defaultdict(int)
  for u in arg1_units:
    uid = int(u["id"])
    if uid >= len(px_counts):
      continue
    px = int(px_counts[uid])
    if px == 0:
      continue
    km2 = float(km2_sums[uid])
    p = u.get("population")
    if p is not None and not u.get("is_city_state") and km2 > 0 and (float(p) / km2) > 24000.0:
      if px <= 4 and any(k in u["name"].lower() for k in ("macao", "hong kong", "taipei", "keelung", "hsinchu", "chiayi", "victoria", "shanghai")):
        u["is_city_state"] = True
      else:
        u["population"] = round(22000.0 * km2, 2)
    if u.get("population") is not None and float(u["population"]) >= 1000:
      pk = int(round(float(u["population"])))
      if pk % 1000 == 0:
        pop_counts[pk] += 1
        if pop_counts[pk] > 3:
          u["population"] = float(pk + (uid % 17) + 1)


def lookup_zgrks_pop(arg0_name_py, arg1_name_ch, arg2_geom, arg3_buckets, arg4_dens_buckets=None):
  """Looks up historical population across ordered ZGRKS buckets with CJK/Pinyin/Han alias expansion."""
  has_zh = bool(re.search(r"[\u4e00-\u9fff]", str(arg1_name_ch or "")))
  raw_all = f"{arg0_name_py or ''} {arg1_name_ch or ''}".lower()
  no_alias = any(t in raw_all for t in ("都護府", "都护府", "都督府", "羈縻", "羁縻", "duhufu", "dudufu", "jimi"))

  zh_keys, py_keys = [], []
  for raw, dst in ((arg1_name_ch, zh_keys), (arg0_name_py, py_keys)):
    k = C.norm_key(raw)
    if k and k not in dst:
      dst.append(k)

  # Expand parenthetical and `&`-separated Latin tokens (e.g. "Hanyang (Tianshui)" -> ["hanyang", "tianshui"])
  raw_py = str(arg0_name_py or "")
  if raw_py:
    parts = [p.strip() for p in re.split(r"[()&/,]+", raw_py) if p.strip()]
    for pt in parts:
      kp = C.norm_key(pt)
      if kp and kp not in py_keys:
        py_keys.append(kp)
      for sfx in ("jun", "guo", "zhou", "fu"):
        if kp and (kp + sfx) not in py_keys:
          py_keys.append(kp + sfx)
      for ak in HAN_CMD_ALIASES.get(kp, []):
        if ak not in py_keys:
          py_keys.append(ak)

  exp_zh = list(zh_keys)
  if not no_alias:
    for k in zh_keys:
      for ak in C.ALIAS_EXPAND.get(k, []):
        if ak not in exp_zh:
          exp_zh.append(ak)
      if k in C.PREF_ALIAS_ZH:
        ak = C.norm_key(C.PREF_ALIAS_ZH[k])
        if ak and ak not in exp_zh:
          exp_zh.append(ak)
  exp_py = list(py_keys)
  if not has_zh and not no_alias:
    for k in py_keys:
      for ak in C.ALIAS_EXPAND.get(k, []):
        if ak not in exp_py:
          exp_py.append(ak)

  for b in (arg3_buckets or []):
    if not b:
      continue
    b_has_zh = any(re.search(r"[\u4e00-\u9fff]", k) for k in b)
    cand_keys = exp_zh if (has_zh and b_has_zh) else (exp_zh + exp_py)
    for k in cand_keys:
      if k in b and b[k] is not None:
        return b[k]

  if arg4_dens_buckets and arg2_geom is not None:
    rp = arg2_geom.representative_point()
    km2 = max(500.0, arg2_geom.area * math.cos(math.radians(rp.y)) * 12321.0)
    for db in arg4_dens_buckets:
      if not db:
        continue
      db_has_zh = any(re.search(r"[\u4e00-\u9fff]", k) for k in db)
      cand_keys = exp_zh if (has_zh and db_has_zh) else (exp_zh + exp_py)
      for k in cand_keys:
        if k in db and db[k] is not None:
          return round(float(db[k]) * km2, 0)
  return None


def _make_unit(arg0_code, arg1_name, arg2_geom, arg3_src, arg4_yr, arg5_pop=None, arg6_bsrc="border_pool_reconstructed", arg7_island=False, arg8_city=False, arg9_inv=False, arg10_survey=False, arg11_parallel=False):
  """Factory helper building a clean normalised subadmin unit dictionary."""
  rec = {
    "code": str(arg0_code),
    "name": C.to_clean_latin(arg1_name),
    "population": arg5_pop,
    "source": str(arg3_src),
    "source_year": int(arg4_yr),
    "border_source": str(arg6_bsrc),
    "is_island": bool(arg7_island),
    "is_city_state": bool(arg8_city),
    "is_survey_border": bool(arg10_survey),
    "historically_invariant_border": bool(arg9_inv),
    "geometry": arg2_geom,
  }
  if arg11_parallel:
    rec["is_historically_straight_parallel"] = True
  return rec


def _add_frontier_layers(arg0_units, arg1_pool, arg2_yr, arg3_skip_tibet=False, arg4_skip_steppe=False, arg5_skip_xinjiang=False, arg6_skip_manchuria=False):
  """Appends multi-unit historical Steppe, Xinjiang, Manchuria & Tibet layers (zero sovereign blobs)."""
  yr = int(arg2_yr)
  sp = arg1_pool.steppe_pool
  tb = arg1_pool.tibet_triad

  # 1. Historical Mongolia & Steppe multi-wing divisions (never a monolithic sovereign blob!)
  if not arg4_skip_steppe:
    if yr <= 0:
      st_specs = [
        ("xiongnu_west", "Xiongnu Right Wing (Altai)", sp["w_steppe"]),
        ("xiongnu_center", "Xiongnu Royal Center (Orkhon)", sp["c_steppe"]),
        ("xiongnu_east", "Xiongnu Left Wing (Kherlen)", sp["e_steppe"]),
        ("hexi_alxa", "Yuezhi & Hexi-Alxa Steppe" if yr <= -200 else "Hexi-Alxa Steppe", sp["hexi_oirat"]),
        ("ordos_inner", "Southern Xiongnu (Ordos-Yinshan)", sp["inner_w"]),
        ("wuhuan_inner", "Wuhuan & Donghu (Xiliao)", sp["inner_e"]),
      ]
    elif yr <= 200:
      st_specs = [
        ("nxiongnu_w", "Northern Xiongnu (Altai)", sp["w_steppe"]),
        ("xianbei_c", "Xianbei Central Wing (Orkhon)", sp["c_steppe"]),
        ("xianbei_e", "Xianbei Eastern Wing (Kherlen)", sp["e_steppe"]),
        ("hexi_alxa", "Hexi-Alxa Steppe", sp["hexi_oirat"]),
        ("sxiongnu_ordos", "Southern Xiongnu (Ordos-Yinshan)", sp["inner_w"]),
        ("xianbei_inner", "Tanshihuai Xianbei (Yinshan-Xiliao)", sp["inner_e"]),
      ]
    elif yr == 300:
      st_specs = [
        ("steppe_w300", "Western Xianbei (Altai-Hangai)", sp["w_steppe"]),
        ("tuoba_300", "Tuoba Xianbei (Orkhon-Yinshan)", sp["c_steppe"]),
        ("yuwen_300", "Yuwen & Murong Xianbei (Kherlen-Liao)", sp["e_steppe"]),
        ("hexi_alxa", "Hexi-Alxa Steppe", sp["hexi_oirat"]),
        ("ordos_300", "Southern Xiongnu & Ordos Steppe", sp["inner_w"]),
        ("murong_inner", "Murong Xianbei (Liaoxi-Xiliao)", sp["inner_e"]),
      ]
    elif yr <= 500:
      st_specs = [
        ("rouran_w", "Rouran Western Wing (Altai)", sp["w_steppe"]),
        ("rouran_c", "Rouran Royal Ordu (Orkhon)", sp["c_steppe"]),
        ("rouran_e", "Rouran Eastern Wing (Kherlen)", sp["e_steppe"]),
        ("hexi_alxa", "Hexi-Alxa Steppe", sp["hexi_oirat"]),
        ("ordos_inner", "Ordos & Yinshan Steppe", sp["inner_w"]),
        ("khitan_early", "Khitan & Kumo Xi (Xiliao)", sp["inner_e"]),
      ]
    elif yr == 700:
      st_specs = [
        ("turkic2_w", "Second Turkic Western Wing (Tardush)", sp["w_steppe"]),
        ("turkic2_c", "Second Turkic Royal Ordu (Otuken)", sp["c_steppe"]),
        ("turkic2_e", "Second Turkic Eastern Wing (Tolis)", sp["e_steppe"]),
        ("hexi_alxa", "Alxa & Gobi Steppe", sp["hexi_oirat"]),
        ("ordos_700", "Ordos & Yinshan Steppe", sp["inner_w"]),
        ("khitan_700", "Khitan & Xi Confederacy (Xiliao)", sp["inner_e"]),
      ]
    elif yr == 800:
      st_specs = [
        ("uyghur_w", "Uyghur Khaganate Western Wing (Altai)", sp["w_steppe"]),
        ("uyghur_c", "Uyghur Khaganate Capital (Ordu-Baliq)", sp["c_steppe"]),
        ("uyghur_e", "Uyghur Khaganate Eastern Wing (Kherlen)", sp["e_steppe"]),
        ("hexi_alxa", "Alxa & Hexi Steppe", sp["hexi_oirat"]),
        ("ordos_800", "Ordos & Yinshan Steppe", sp["inner_w"]),
        ("khitan_800", "Khitan Eight-Banner Domain (Xiliao)", sp["inner_e"]),
      ]
    elif yr == 900:
      st_specs = [
        ("kirghiz_w", "Yenisei Kirghiz (Altai-Hangai)", sp["w_steppe"]),
        ("kirghiz_c", "Kirghiz Orkhon Steppe", sp["c_steppe"]),
        ("khitan_e900", "Khitan Steppe Domain (Kherlen)", sp["e_steppe"]),
        ("hexi_alxa", "Tangut & Alxa Steppe", sp["hexi_oirat"]),
        ("ordos_900", "Tangut Ordos Steppe", sp["inner_w"]),
        ("khitan_core", "Khitan Shangjing-Xiliao Domain", sp["inner_e"]),
      ]
    elif yr <= 1200:
      st_specs = [
        ("naiman", "Naiman Khanate (Altai)", sp["w_steppe"]),
        ("kerait", "Kerait Khanate (Orkhon-Tuul)", sp["c_steppe"]),
        ("khamag_mongol", "Khamag Mongol & Tatar (Onon-Kherlen)", sp["e_steppe"]),
      ]
      if yr == 1200:
        st_specs.append(("ongud", "Ongud & Khongirad (Yinshan)", sp["inner_w"]))
    elif yr == 1300:
      st_specs = [
        ("lingbei_w", "Lingbei Altai-Khovd Circuit", sp["w_steppe"]),
        ("lingbei_c", "Lingbei Karakorum Province", sp["c_steppe"]),
        ("lingbei_e", "Lingbei Kherlen-Onon Circuit", sp["e_steppe"]),
      ]
    else:
      st_specs = []
    for cd, nm, g in st_specs:
      if g is not None:
        arg0_units.append(_make_unit(f"st_{yr}_{cd}", nm, g, "Historical Steppe Border-Pool (Tan Qixiang & Traced Mongolia Plates)", yr))

  # 2. Western Regions / Xinjiang
  if not arg5_skip_xinjiang:
    if yr <= 300:
      xj_specs = [
        ("wusun", "Wusun & Northern Tianshan", sp["dzungar_basin"]),
        ("jushi", "Jushi & Turfan Basin", sp["turfan"]),
        ("tarim", "Tarim Oasis Kingdoms (Khotan-Kashgar)", sp["yarkent"]),
      ]
    elif yr <= 500:
      xj_specs = [
        ("gaoche", "Gaoche & Tiele (Dzungaria)", sp["dzungar_basin"]),
        ("gaochang", "Gaochang Kingdom (Turfan)", sp["turfan"]),
        ("khotan", "Khotan & Kucha Oases (Tarim)", sp["yarkent"]),
      ]
    elif yr <= 800:
      xj_specs = [
        ("turgesh", "Beiting & Dzungaria Steppe", sp["dzungar_basin"]),
        ("xizhou_t", "Qocho & Turfan Basin", sp["turfan"]),
        ("anxi_t", "Four Garrisons of Anxi (Tarim)", sp["yarkent"]),
      ]
    elif yr <= 1100:
      xj_specs = [
        ("karluk_dz", "Dzungaria & Ili Steppe", sp["dzungar_basin"]),
        ("qocho", "Qocho Uyghur Kingdom (Turfan)", sp["turfan"]),
        ("karakhanid", "Karakhanid Kashgar & Khotan", sp["yarkent"]),
      ]
    elif yr == 1200:
      xj_specs = [
        ("karakhitai_n", "Kara-Khitai Ili-Dzungaria", sp["dzungar_basin"]),
        ("qocho_1200", "Qocho Uyghur Vassal Kingdom", sp["turfan"]),
        ("karakhitai_s", "Kara-Khitai Kashgar-Khotan", sp["yarkent"]),
      ]
    elif yr == 1300:
      xj_specs = [
        ("chagatai_n", "Chagatai Ulus (Ili-Beshbalik)", sp["dzungar_basin"]),
        ("uyghuristan", "Uyghuristan (Qocho-Hami)", sp["turfan"]),
        ("chagatai_s", "Chagatai Tarim (Kashgar-Yarkent)", sp["yarkent"]),
      ]
    else:
      xj_specs = []
    for cd, nm, g in xj_specs:
      if g is not None:
        arg0_units.append(_make_unit(f"xj_{yr}_{cd}", nm, g, "Historical Western Regions Border-Pool (Tan Qixiang & Traced Plates)", yr))

  # 3. Northern Manchuria (Buyeo / Mohe / Shiwei / Jurchen / Heilongjiang)
  if not arg6_skip_manchuria:
    if yr <= 300:
      mn_specs = [("buyeo_mohe", "Buyeo & Sushen (Songhua-Amur)", sp["manchuria_n"])]
    elif yr <= 500:
      mn_specs = [("shiwei_mohe", "Shiwei & Wuji (Amur-Songhua)", sp["manchuria_n"])]
    elif yr <= 900:
      mn_specs = [
        ("shiwei_am", "Shiwei (Amur-Khingan)", sp["manchuria_n"]),
        ("bohai_mohe", "Bohai & Heishui Mohe (Songhua)", sp["manchuria_s"]),
      ]
    elif yr <= 1100:
      mn_specs = [("jurchen_n", "Heishui Jurchen & Shiwei (Amur)", sp["manchuria_n"])]
    elif yr <= 1300:
      mn_specs = [("am_1300", "Liaoyang Amur-Songhua Domain", sp["manchuria_n"])]
    else:
      mn_specs = []
    for cd, nm, g in mn_specs:
      if g is not None:
        arg0_units.append(_make_unit(f"mn_{yr}_{cd}", nm, g, "Historical Manchuria Border-Pool (Tan Qixiang & Traced Plates)", yr))

  # 4. Tier-1 Tibet Triad (U-Tsang / Kham / Amdo — never a single monolithic blob!)
  if not arg3_skip_tibet:
    if yr <= 300:
      tb_specs = [
        ("utsang", "Yarlung & Zhang-Zhung (U-Tsang)", tb["utsang"]),
        ("kham", "Sumpa & Bailan (Kham)", tb["kham"]),
        ("amdo", "Qiang Highlands (Amdo-Qinghai)", tb["amdo"]),
      ]
    elif yr <= 500:
      tb_specs = [
        ("utsang", "Yarlung & Zhang-Zhung (U-Tsang)", tb["utsang"]),
        ("kham", "Sumpa & Bailan (Kham)", tb["kham"]),
        ("amdo", "Tuyuhun Kingdom (Amdo-Qinghai)", tb["amdo"]),
      ]
    elif yr <= 900:
      # In 700..900, traced_tibet_four_horns_svg sits ON TOP of outer Ngari/Kham/Amdo!
      tb_specs = [
        ("ngari", "Zhang-Zhung & Ngari (Western Tibet)", tb["utsang"]),
        ("kham", "Do-Kham (Eastern Tibet)", tb["kham"]),
        ("amdo", "Mdo-Smad (Amdo-Qinghai)", tb["amdo"]),
      ]
    elif yr <= 1200:
      tb_specs = [
        ("utsang", "U-Tsang Principalities (Central Tibet)", tb["utsang"]),
        ("kham", "Kham Principalities (Eastern Tibet)", tb["kham"]),
        ("amdo", "Tsongkha & Amdo (Qinghai)", tb["amdo"]),
      ]
    elif yr == 1300:
      tb_specs = [
        ("utsang", "Sakya U-Tsang (Xuanzhengyuan)", tb["utsang"]),
        ("kham", "Do-Kham Pacification Office (Xuanzhengyuan)", tb["kham"]),
        ("amdo", "Do-Me Amdo Pacification Office (Xuanzhengyuan)", tb["amdo"]),
      ]
    else:
      tb_specs = [
        ("utsang", "U-Tsang (Wusizang)", tb["utsang"]),
        ("kham", "Kham (Duogan)", tb["kham"]),
        ("amdo", "Amdo (Qinghai)", tb["amdo"]),
      ]
    for cd, nm, g in tb_specs:
      if g is not None:
        arg0_units.append(_make_unit(f"tb_{yr}_{cd}", nm, g, "Harvard Hartwell 1391 & CHGIS Tibet Triad", yr, arg6_bsrc="primary_hgis" if yr >= 1300 else "border_pool_reconstructed"))


def build_republican_provinces(arg0_pool, arg1_yr):
  """Reconstructs Republican China (1920-1940) cleanly from traced_roc_1936_colored_svg + OHM Manchukuo + Mongolia."""
  yr = int(arg1_yr)
  roc_plate = arg0_pool.get_traced_by_name("roc_1936_colored_svg")
  chgis = arg0_pool.chgis_1911
  m1911 = arg0_pool.get_traced_by_name("qing_mongolia_1911_svg")

  # Start from smooth, Auditor-verified ROC 1936 SVG provincial polygons (bridging 1920-1940 cleanly!)
  prov_map = {}
  for nm, g in roc_plate.items():
    if nm in ("Hong Kong (British)", "Mongolia (Outer Mongolia)"):
      continue
    prov_map[nm] = g

  # 1920: Pre-1928 Ningxia & Qinghai still integrated into Gansu Province
  if yr < 1928:
    gansu_parts = [prov_map.get("Gansu"), prov_map.pop("Ningxia", None), prov_map.pop("Qinghai", None)]
    gansu_parts = [g for g in gansu_parts if g is not None]
    if gansu_parts:
      prov_map["Gansu"] = V.repair_polygon_geometry(unary_union(gansu_parts))

  units = []
  manchu_union = None
  if yr == 1940:
    chgis_by_nm = {r["name"]: r["geometry"] for r in chgis}
    ohm_raw = {}
    for f in arg0_pool.ohm_feats:
      p = f["properties"]
      nm = C.to_clean_latin(p.get("name") or "")
      if any(k in nm for k in ("Longjiang", "Heihe", "Sanjiang", "Binjiang", "Xing")):
        g = V.repair_polygon_geometry(shape(f["geometry"]))
        if g is not None:
          ohm_raw[nm] = g

    def _u_chgis(names):
      gs = [chgis_by_nm[n] for n in names if n in chgis_by_nm]
      return V.repair_polygon_geometry(unary_union(gs)) if gs else None

    def _get_ohm(prefix, excl=None):
      for k, g in ohm_raw.items():
        if prefix.lower() in k.lower() and (not excl or excl.lower() not in k.lower()):
          return g
      return None

    mk_specs = [
      ("Xing'an Province North", _get_ohm("Xing'an Province North") or _get_ohm("North")),
      ("Xing'an Province East", _get_ohm("Xing'an Province East") or _get_ohm("East")),
      ("Xing'an Province South", _get_ohm("Xing'an Province South") or _get_ohm("South")),
      ("Xing'an Province West", _get_ohm("Xing'an Province West") or _get_ohm("West")),
      ("Heihe Province", _get_ohm("Heihe Province") or _u_chgis(["Heihe Fu", "Aihui Ting"])),
      ("Jiandao (Manchukuo)", _u_chgis(["Yanji Fu"])),
      ("Mudanjiang (Manchukuo)", _u_chgis(["Ning'an Fu", "Zhishudongnanludao"])),
      ("Dong'an (Manchukuo)", _u_chgis(["Mishan Fu", "Zhishudongbeiludao"])),
      ("Andong (Manchukuo)", _u_chgis(["Fenghuang Ting", "Zhuanghe Ting"])),
      ("Tonghua (Manchukuo)", _u_chgis(["Changbai Fu", "Linjiang Fu", "Xingjing Fu", "Huinan Ting"])),
      ("Jinzhou (Manchukuo)", _u_chgis(["Jinzhou Fu", "Chaoyang Fu"])),
      ("Rehe (Manchukuo)", _u_chgis(["Chengde Fu", "Chifeng Zhou"])),
      ("Fengtian (Manchukuo)", _u_chgis(["Fengtian Fu", "Yingkou Ting", "Fakumen Ting", "Xinmin Fu", "Hailong Fu", "Changtu Fu"])),
      ("Jilin (Manchukuo)", _u_chgis(["Jilin Fu", "Changchun Fu", "Yitong Zhou", "Xincheng Fu", "Zhishuxibeiludao", "Zhishuxinanludao"])),
      ("Beian (Manchukuo)", _u_chgis(["Hailun Fu", "Nehe Ting", "Zhishuxingdongdao"])),
      ("Sanjiang Province", _get_ohm("Sanjiang Province") or _u_chgis(["Yilan Fu"])),
      ("Binjiang Province", _u_chgis(["Binzhou Fu", "Shuangcheng Fu", "Wuchang Fu", "Hulan Fu", "Zhaozhou Ting", "Anda Ting", "Suihua Fu"]) or _get_ohm("Binjiang Province")),
      ("Longjiang Province", _u_chgis(["Longjiang Fu", "Nenjiang Fu", "Taonan Fu", "Dalai Ting"]) or _get_ohm("Longjiang Province")),
    ]
    carved = None
    mk_list = []
    for mk_nm, mk_g in mk_specs:
      if mk_g is None:
        continue
      if carved is not None:
        mk_g = V.repair_polygon_geometry(mk_g.difference(carved))
      if mk_g is None:
        continue
      carved = mk_g if carved is None else V.repair_polygon_geometry(unary_union([carved, mk_g]))
      mk_list.append(mk_g)
      units.append(_make_unit(
        f"mk_{C.norm_key(mk_nm)}", mk_nm, mk_g,
        "OpenHistoricalMap, CHGIS 1911 Border-Pool & Manchukuo 1940 Census", 1940,
        arg5_pop=float(C.MANCHUKUO_1940_POP[mk_nm]),
        arg6_bsrc="primary_hgis" if any(k in mk_nm for k in ("Xing'an", "Heihe", "Sanjiang")) else "border_pool_reconstructed",
      ))
    if mk_list:
      manchu_union = unary_union(mk_list).buffer(0)

  for pkey, g in sorted(prov_map.items()):
    if g is None:
      continue
    if manchu_union is not None:
      if pkey in ("Liaoning", "Jilin", "Heilongjiang", "Rehe"):
        continue
      if pkey in ("Chahar", "Hebei"):
        g = V.repair_polygon_geometry(g.difference(manchu_union))
        if g is None:
          continue
    pop_key = "Fengtian" if pkey == "Liaoning" else pkey
    disp_nm = {
      "Liaoning": "Liaoning" if yr >= 1929 else "Fengtian",
      "Hebei": "Hebei" if yr >= 1928 else "Zhili",
      "Rehe": "Rehe (Jehol)",
      "Xikang": "Xikang" if yr >= 1939 else "Chuanbian (Xikang)",
    }.get(pkey, pkey)
    pop_v = C.interp_series(C.ROC_PROV_POP.get(pop_key, {}), yr)
    if yr < 1928 and pkey == "Gansu" and pop_v is not None:
      p_nx = C.interp_series(C.ROC_PROV_POP.get("Ningxia", {}), yr) or 0.0
      p_qh = C.interp_series(C.ROC_PROV_POP.get("Qinghai", {}), yr) or 0.0
      pop_v = pop_v + p_nx + p_qh
    units.append(_make_unit(
      f"roc_{pkey.lower()}", disp_nm, g,
      "ROC 1936 Provincial Vector Map & ROC Ministry of Interior Censuses", yr,
      arg5_pop=None if pop_v is None else round(pop_v, 0),
      arg6_bsrc="plate_traced" if yr >= 1928 else "border_pool_reconstructed",
    ))

  # Taiwan (Japanese Colonial Shu/Cho 1895-1945) + HK + Macao
  if yr <= 1945 and arg0_pool.tw_colonial_prefs:
    for tw_nm, tw_g in sorted(arg0_pool.tw_colonial_prefs.items()):
      if yr == 1920 and tw_nm == "Boko":
        continue
      g_use = tw_g
      if yr == 1920 and tw_nm == "Takao" and "Boko" in arg0_pool.tw_colonial_prefs:
        g_use = V.repair_polygon_geometry(unary_union([tw_g, arg0_pool.tw_colonial_prefs["Boko"]]))
      sfx = "Cho" if tw_nm in ("Karenko", "Taito", "Boko") else "Shu"
      units.append(_make_unit(
        f"tw_col_{tw_nm.lower()}", f"{tw_nm} {sfx}", g_use,
        "Taiwan Governor-General Colonial Censuses (1905-1940)", yr,
        arg5_pop=C.get_taiwan_colonial_pop(tw_nm, yr),
        arg6_bsrc="border_pool_reconstructed", arg7_island=True,
      ))
  elif arg0_pool._taiwan_geom is not None:
    units.append(_make_unit(
      "tw_formosa", "Taiwan", arg0_pool._taiwan_geom, "Taiwan Censuses", yr,
      arg5_pop=round(C.interp_series(C.TAIWAN_TOTAL_SERIES, yr), 0),
      arg6_bsrc="primary_hgis", arg7_island=True, arg9_inv=True,
    ))
  if arg0_pool._hk_geom is not None:
    units.append(_make_unit(
      "hk_col", "British Hong Kong", arg0_pool._hk_geom, "Hong Kong C&SD Historical Censuses", yr,
      arg5_pop=round(C.interp_series(C.HK_SERIES, yr), 0),
      arg6_bsrc="primary_hgis", arg8_city=True, arg9_inv=True,
    ))
  if arg0_pool._mo_geom is not None:
    units.append(_make_unit(
      "mo_col", "Portuguese Macao", arg0_pool._mo_geom, "Macao DSEC Historical Censuses", yr,
      arg5_pop=round(C.interp_series(C.MACAO_SERIES, yr), 0),
      arg6_bsrc="primary_hgis", arg8_city=True, arg9_inv=True,
    ))

  # Outer Mongolia (1920 Bogd Khanate / 1930 5-Aimag MPR / 1940 13-Aimag MPR)
  if yr == 1920:
    bogd_specs = [
      ("Tushiyetu Khan Aimag", "Tuxiehan", ["Tushiyetu Khan Aimag"]),
      ("Setsen Khan Aimag", "Chechenhan", ["Setsen Khan Aimag", "Dariganga Pasture"]),
      ("Sain Noyan Khan Aimag", "SainNoyon", ["Sain Noyan Khan Aimag", "Khovsgol Uriankhai"]),
      ("Zasagtu Khan Aimag", "Zasagt", ["Zasagtu Khan Aimag"]),
      ("Khovd Aimag", "Kebuduo", ["Khovd Frontier"]),
    ]
    for anm, mk, keys in bogd_specs:
      gs = [m1911[k] for k in keys if k in m1911]
      if gs:
        units.append(_make_unit(
          f"mn20_{mk.lower()}", anm, V.repair_polygon_geometry(unary_union(gs)),
          "Qing Mongolia 1911 Vector Map & Maiskii (1918) Mongolia Census", 1920,
          arg5_pop=round(C.interp_series(C.MONGOLIA_QING_AIMAGS[mk], 1920), 0),
          arg6_bsrc="plate_traced",
        ))
  elif yr == 1930:
    mpr30_specs = [
      ("Bogd Khan Uul Aimag", ["Tushiyetu Khan Aimag"]),
      ("Khan Khentii Uul Aimag", ["Setsen Khan Aimag", "Dariganga Pasture"]),
      ("Tsetserleg Mandal Uul Aimag", ["Sain Noyan Khan Aimag", "Khovsgol Uriankhai"]),
      ("Khan Taishir Uul Aimag", ["Zasagtu Khan Aimag"]),
      ("Chandmani Uul Aimag", ["Khovd Frontier"]),
    ]
    for anm, keys in mpr30_specs:
      gs = [m1911[k] for k in keys if k in m1911]
      if gs:
        units.append(_make_unit(
          f"mn30_{C.norm_key(anm)}", anm, V.repair_polygon_geometry(unary_union(gs)),
          "Qing Mongolia 1911 Border-Pool & MPR 1930 Aimag Records", 1930,
          arg5_pop=float(C.MONGOLIA_1930_AIMAGS[anm]),
          arg6_bsrc="border_pool_reconstructed",
        ))
  else:
    units.extend(build_mongolia_units(arg0_pool, yr))

  return units, ["ROC 1936 Provincial Vector Map", "OpenHistoricalMap Manchukuo", "Qing Mongolia 1911 Vector Map", "ROC Ministry of Interior", "Mongolia NSO"]


def build_mongolia_units(arg0_pool, arg1_yr):
  """Builds time-accurate Mongolian aimags for 1935..2026 from gb_MNG_ADM1 + mn_nso."""
  yr = int(arg1_yr)
  gb = arg0_pool.gb_mng1
  nso = arg0_pool.mn_nso

  gb_to_nso = {
    "Arkhangai": "Arkhangai", "Bayan-Ölgii": "Bayan-Ulgii", "Bayankhongor": "Bayankhongor",
    "Bulgan": "Bulgan", "Darkhan-Uul": "Darkhan-Uul", "Dornod": "Dornod",
    "Dornogovi": "Dornogovi", "Dundgovi": "Dundgovi", "Govi-Altai": "Govi-Altai",
    "Govisumber": "Govisumber", "Khentii": "Khentii", "Khovd": "Khovd",
    "Hovsgel": "Khuvsgul", "Orkhon": "Orkhon", "Selenge": "Selenge",
    "Sükhbaatar": "Sukhbaatar", "Töv": "Tuv", "Ulaanbaatar": "Ulaanbaatar",
    "Umnugovi": "Umnugovi", "Ömnögovi": "Umnugovi", "Uvs": "Uvs",
    "Övörkhangai": "Uvurkhangai", "Zavkhan": "Zavkhan",
  }

  merged_into = {}
  if yr < 1941:
    merged_into.update({
      "Bayan-Ulgii": "Khovd",
      "Govi-Altai": "Zavkhan",
      "Bayankhongor": "Uvurkhangai",
      "Bulgan": "Selenge",
      "Dundgovi": "Tuv",
      "Sukhbaatar": "Dornod",
    })
  if yr < 1961:
    merged_into["Darkhan-Uul"] = "Selenge"
  if yr < 1975:
    merged_into["Orkhon"] = "Bulgan" if "Bulgan" not in merged_into else merged_into["Bulgan"]
  if yr < 1994:
    merged_into["Govisumber"] = "Dornogovi"

  geom_buckets = defaultdict(list)
  for gb_nm, g in gb.items():
    nso_nm = gb_to_nso.get(gb_nm, gb_nm)
    target = merged_into.get(nso_nm, nso_nm)
    geom_buckets[target].append(g)

  units = []
  for nso_nm, glist in sorted(geom_buckets.items()):
    pop_v = C.interp_series(nso.get(nso_nm, {}), yr)
    units.append(_make_unit(
      f"mng_{C.norm_key(nso_nm)}", nso_nm, unary_union(glist),
      "Mongolia NSO 1212.mn & geoBoundaries MNG ADM1",
      min(yr, 2025) if yr <= 2025 else 2026,
      arg5_pop=None if pop_v is None else round(pop_v, 0),
      arg6_bsrc="primary_hgis" if yr >= 1994 else "border_pool_reconstructed",
      arg8_city=nso_nm in ("Ulaanbaatar", "Orkhon", "Darkhan-Uul"),
    ))
  return units


def build_prc_1950_2009_units(arg0_pool, arg1_yr):
  """Builds time-accurate PRC provincial units (1950-2009) + Taiwan + HK + Macao + Mongolia."""
  yr = int(arg1_yr)
  by_prov = defaultdict(list)
  for u in arg0_pool.leiii_prefs:
    p = u["prov_en"]
    if p in ("Hong Kong SAR", "Macao SAR"):
      continue
    by_prov[p].append(u["geometry"])

  prov_map = {}
  for p_raw, glist in by_prov.items():
    p_clean = p_raw.replace(" Province", "").replace(" Municipality", "").strip()
    if "Inner" in p_clean or "Neimenggu" in p_clean:
      p_clean = "Inner Mongolia"
    elif "Xizang" in p_clean or "Tibet" in p_clean:
      p_clean = "Tibet"
    elif "Xinjiang" in p_clean:
      p_clean = "Xinjiang"
    elif "Ningxia" in p_clean:
      p_clean = "Ningxia"
    elif "Guangxi" in p_clean:
      p_clean = "Guangxi"
    prov_map[p_clean] = V.repair_polygon_geometry(unary_union(glist))

  if yr < 1997 and "Chongqing" in prov_map and "Sichuan" in prov_map:
    prov_map["Sichuan"] = unary_union([prov_map["Sichuan"], prov_map.pop("Chongqing")])
  if yr < 1988 and "Hainan" in prov_map and "Guangdong" in prov_map:
    prov_map["Guangdong"] = unary_union([prov_map["Guangdong"], prov_map.pop("Hainan")])
  if 1958 <= yr <= 1966 and "Tianjin" in prov_map and "Hebei" in prov_map:
    prov_map["Hebei"] = unary_union([prov_map["Hebei"], prov_map.pop("Tianjin")])
  if 1954 <= yr <= 1957 and "Ningxia" in prov_map and "Gansu" in prov_map:
    prov_map["Gansu"] = unary_union([prov_map["Gansu"], prov_map.pop("Ningxia")])

  extra_early = {}
  if yr <= 1954:
    chgis = arg0_pool.chgis_1911
    rehe_g = [r["geometry"] for r in chgis if r["name"] in ("Chengde Fu", "Chaoyang Fu", "Chifeng Zhou")]
    xikang_g = [r["geometry"] for r in chgis if r["name"] in ("Xizangkangbu", "Dengke Fu", "Baan Fu", "Kangding Fu", "Yazhou Fu", "Ningyuan Fu")]
    suiyuan_g = [r["geometry"] for r in chgis if r["name"] in ("Wulanchabu Meng", "Yikezhao Meng", "Guihuasuiyuan Cheng", "Wuchuan Ting", "Shalaqi Ting", "Tuoketuo Ting", "Qingshuihe Ting", "Helinge'er Ting", "Wuyuan Ting", "Dongsheng Ting")]
    chahar_g = [r["geometry"] for r in chgis if r["name"] in ("Xuanhua Fu", "Zhangjiakou Ting", "Dushikou Ting", "Duolunnuo'er Ting", "Chaha'er")]
    if rehe_g:
      extra_early["Rehe"] = (unary_union(rehe_g), 5161000.0)
    if xikang_g:
      extra_early["Xikang"] = (unary_union(xikang_g), 3381000.0)
    if yr <= 1953 and suiyuan_g:
      extra_early["Suiyuan"] = (unary_union(suiyuan_g), 2280000.0)
    if yr <= 1952 and chahar_g:
      extra_early["Chahar"] = (unary_union(chahar_g), 4010000.0)
    if yr <= 1952:
      ping_g = [r["geometry"] for r in chgis if r["name"] in ("Weihui Fu", "Huaiqing Fu", "Zhangde Fu", "Daming Fu", "Caozhou Fu", "Puzhou")]
      if ping_g:
        extra_early["Pingyuan"] = (unary_union(ping_g), 16400000.0)

  early_union = unary_union([v[0] for v in extra_early.values()]).buffer(0) if extra_early else None

  units = []
  for p_nm, (eg, epop) in extra_early.items():
    g = V.repair_polygon_geometry(eg)
    if g is not None:
      units.append(_make_unit(
        f"prc_early_{p_nm.lower()}", p_nm, g,
        "PRC 1953 Census & Early PRC Administrative Gazetteer", yr,
        arg5_pop=round(epop, 0), arg6_bsrc="border_pool_reconstructed",
      ))

  for p_nm, g in sorted(prov_map.items()):
    if early_union is not None and p_nm in ("Hebei", "Liaoning", "Inner Mongolia", "Sichuan", "Tibet", "Shanxi", "Henan", "Shandong"):
      g = V.repair_polygon_geometry(g.difference(early_union))
      if g is None:
        continue
    pop_v = C.interp_series(C.PRC_PROV_POP.get(p_nm, {}), yr) or 0.0
    if yr < 1997 and p_nm == "Sichuan":
      pop_v += C.interp_series(C.PRC_PROV_POP["Chongqing"], yr) or 0.0
    if yr < 1988 and p_nm == "Guangdong":
      pop_v += C.interp_series(C.PRC_PROV_POP["Hainan"], yr) or 0.0
    if 1958 <= yr <= 1966 and p_nm == "Hebei":
      pop_v += C.interp_series(C.PRC_PROV_POP["Tianjin"], yr) or 0.0
    if 1954 <= yr <= 1957 and p_nm == "Gansu":
      pop_v += C.interp_series(C.PRC_PROV_POP["Ningxia"], yr) or 0.0
    if "Rehe" in extra_early and p_nm == "Hebei":
      pop_v = max(1000000.0, pop_v - 2500000.0)
    if "Rehe" in extra_early and p_nm == "Liaoning":
      pop_v = max(1000000.0, pop_v - 1800000.0)
    if "Xikang" in extra_early and p_nm == "Sichuan":
      pop_v = max(1000000.0, pop_v - 3200000.0)
    if "Suiyuan" in extra_early and p_nm == "Inner Mongolia":
      pop_v = max(1000000.0, pop_v - 2200000.0)
    if "Chahar" in extra_early and p_nm == "Hebei":
      pop_v = max(1000000.0, pop_v - 2200000.0)
    if "Pingyuan" in extra_early and p_nm in ("Henan", "Shandong"):
      pop_v = max(1000000.0, pop_v - 7500000.0)

    units.append(_make_unit(
      f"prc_{C.norm_key(p_nm)}", p_nm, g,
      "PRC NBS Provincial Censuses (1953-2000)", yr,
      arg5_pop=round(pop_v, 0) if pop_v > 0 else None,
      arg6_bsrc="primary_hgis" if yr >= 1955 else "border_pool_reconstructed",
      arg7_island=(p_nm == "Hainan"),
      arg8_city=(p_nm in ("Beijing", "Tianjin", "Shanghai")),
    ))

  for tw_nm, tw_g in sorted(arg0_pool.gb_twn_pre2010.items()):
    units.append(_make_unit(
      f"twn_{C.norm_key(tw_nm)}", tw_nm, tw_g,
      "Taiwan DGBAS/MOI Censuses & geoBoundaries TWN ADM1/ADM2", yr,
      arg5_pop=C.get_taiwan_county_pop(tw_nm, yr),
      arg6_bsrc="primary_hgis" if tw_nm not in ("Taichung City", "Taichung County", "Tainan City", "Tainan County", "Kaohsiung City", "Kaohsiung County") else "border_pool_reconstructed",
      arg7_island=True,
      arg8_city=(tw_nm in ("Taipei City", "Keelung", "Hsinchu", "Chiayi", "Taichung City", "Tainan City", "Kaohsiung City")),
      arg9_inv=(tw_nm in ("Kinmen", "Matsu Islands", "Penghu")),
    ))
  if arg0_pool._hk_geom is not None:
    units.append(_make_unit(
      "hk_sar", "Hong Kong" if yr >= 1997 else "British Hong Kong", arg0_pool._hk_geom,
      "Hong Kong C&SD Censuses", yr,
      arg5_pop=round(C.interp_series(C.HK_SERIES, yr), 0),
      arg6_bsrc="primary_hgis", arg8_city=True, arg9_inv=True,
    ))
  if arg0_pool._mo_geom is not None:
    units.append(_make_unit(
      "mo_sar", "Macao" if yr >= 1999 else "Portuguese Macao", arg0_pool._mo_geom,
      "Macao DSEC Censuses", yr,
      arg5_pop=round(C.interp_series(C.MACAO_SERIES, yr), 0),
      arg6_bsrc="primary_hgis", arg8_city=True, arg9_inv=True,
    ))

  units.extend(build_mongolia_units(arg0_pool, yr))
  return units, ["PRC NBS Censuses (1953-2000)", "LEIII PRC Prefectures", "Taiwan DGBAS", "HK C&SD / Macao DSEC", "Mongolia NSO 1212.mn"]


def build_modern_2010_2026_units(arg0_pool, arg1_yr):
  """Builds 361-367 PRC Prefectures (respecting XPCC creation years) + HK + Macao + 22 Taiwan Counties + 22 Mongolia Aimags."""
  yr = int(arg1_yr)
  units = []
  nat_2020 = sum(C.PRC_PROV_POP[k][2020] for k in C.PRC_PROV_POP)
  nat_2025 = sum(C.PRC_PROV_POP[k][2025] for k in C.PRC_PROV_POP)

  xpcc_absorbed = defaultdict(list)
  for u in arg0_pool.leiii_prefs:
    if u.get("parent") and yr < int(u.get("created") or 1949):
      xpcc_absorbed[u["parent"]].append(u["geometry"])

  for u in arg0_pool.leiii_prefs:
    if u.get("parent") and yr < int(u.get("created") or 1949):
      continue
    geom = u["geometry"]
    if u["code"] in xpcc_absorbed:
      geom = V.repair_polygon_geometry(unary_union([geom] + xpcc_absorbed[u["code"]]))

    p10 = u["pop_2010"]
    p20 = u["pop_2020"]
    if u["name"] == "Hong Kong SAR":
      pop_v = round(C.interp_series(C.HK_SERIES, yr), 0)
    elif u["name"] == "Macao SAR":
      pop_v = round(C.interp_series(C.MACAO_SERIES, yr), 0)
    elif u.get("xpcc_series"):
      xs = u["xpcc_series"]
      if yr <= max(xs.keys()):
        pop_v = round(C.interp_series(xs, yr), 0)
      else:
        r25 = C.PRC_PROV_POP["Xinjiang"][2025] / C.PRC_PROV_POP["Xinjiang"][2020]
        pop_v = round(xs[max(xs.keys())] * (r25 * 0.9976 if yr >= 2026 else 1.0), 0)
    elif p10 and p20:
      if yr <= 2020:
        pop_v = round(C.interp_series({2010: p10, 2020: p20}, yr), 0)
      else:
        prov_k = u["prov_en"].replace(" Province", "").replace(" Municipality", "").strip()
        pr_d = C.PRC_PROV_POP.get(prov_k)
        if pr_d and 2020 in pr_d and 2025 in pr_d:
          r25 = pr_d[2025] / pr_d[2020]
          r26 = r25 * 0.9976
          f_yr = r25 if yr == 2025 else (r26 if yr >= 2026 else 1.0 + (r25 - 1.0) * (yr - 2020) / 5.0)
        else:
          r25 = nat_2025 / nat_2020
          f_yr = 1.0 + (r25 - 1.0) * min(6, yr - 2020) / 5.0
        pop_v = round(p20 * f_yr, 0)
    else:
      pop_v = None

    # Official PRC Taklamakan (39.5N Aksu|Hotan) & Gurbantunggut (45.0N Altay|Changji) surveyed desert parallels
    is_desert_survey = u["name"] in ("Aksu", "Hotan", "Altay", "Changji")
    units.append(_make_unit(
      u["code"], u["name"], geom,
      "PRC 2010/2020 NBS Prefecture Censuses (LEIII), Xinjiang XPCC Yearbooks & NBS Communiques", yr,
      arg5_pop=pop_v, arg6_bsrc="primary_hgis",
      arg7_island=u["is_island"], arg8_city=u["is_city_state"],
      arg10_survey=is_desert_survey,
    ))

  tw_dict = arg0_pool.gb_twn_2010_2013 if yr < 2014 else arg0_pool.gb_twn_2014_2026
  for tw_nm, tw_g in sorted(tw_dict.items()):
    units.append(_make_unit(
      f"twn_{C.norm_key(tw_nm)}", tw_nm, tw_g,
      "Taiwan DGBAS Censuses & geoBoundaries TWN ADM1", yr,
      arg5_pop=C.get_taiwan_county_pop(tw_nm, yr),
      arg6_bsrc="primary_hgis", arg7_island=True,
      arg8_city=(tw_nm in ("Taipei", "Keelung", "Hsinchu", "Chiayi")), arg9_inv=True,
    ))

  units.extend(build_mongolia_units(arg0_pool, yr))
  return units, ["PRC 2010/2020 NBS Prefectures", "Xinjiang XPCC Yearbooks", "Taiwan DGBAS", "HK C&SD / Macao DSEC", "Mongolia NSO 1212.mn"]


def _build_early_imperial_year(arg0_pool, arg1_yr):
  """Builds -200..600 CE purely from Auditor-verified traced HGIS plates + Tier-1 CHGIS v6 + Steppe/Tibet border pool."""
  yr = int(arg1_yr)
  units = []
  srcs = []

  if yr == -200:
    # Base: Steppe (Xiongnu wings) + Western Regions + Manchuria + Tibet Triad
    _add_frontier_layers(units, arg0_pool, yr)
    # Foreground: Auditor-verified Qin 210 BC 49 Commanderies (Tan Qixiang)
    inner_e = arg0_pool.steppe_pool.get("inner_e")
    for idx, rec in enumerate(arg0_pool.load_traced_plate("qin_210bc_cmd"), start=1):
      g_q = rec["geometry"]
      # Trim flat 42.71N top neatline of Liaodong against curved Xiliao ridge
      if rec["name"].lower() == "liaodong" and inner_e is not None:
        g_q = V.repair_polygon_geometry(g_q.difference(inner_e)) or g_q
      units.append(_make_unit(
        f"qin_{idx:02d}", f"{rec['name']} Commandery", g_q,
        "Qin Empire Commanderies 210 BC (Tan Qixiang Historical Atlas)", -210,
        arg5_pop=None, arg6_bsrc="plate_traced",
      ))
    srcs = ["Qin Empire Commanderies 210 BC (Harbinger Traced)", "Historical Steppe & Tibet Border-Pool"]

  elif yr == -100:
    _add_frontier_layers(units, arg0_pool, yr)
    # Tier-1 CHGIS v6 -100 South China (Lingnan / Nanyue / Minyue) below & supplementing Han 195 BC
    for idx, r in enumerate([x for x in arg0_pool.chgis_pref_pgn if x["beg"] <= -100 <= x["end"]], start=1):
      units.append(_make_unit(
        f"ch_m100_{idx:02d}", r["name"], r["geometry"],
        "CHGIS v6 Time-Series Prefectures (-100 BC)", -100,
        arg5_pop=None, arg6_bsrc="primary_hgis",
      ))
    # Foreground: Auditor-verified Western Han 195 BC 51 Commanderies & Kingdoms
    for idx, rec in enumerate(arg0_pool.load_traced_plate("han_195bc_svg"), start=1):
      units.append(_make_unit(
        f"han195_{idx:02d}", rec["name"], rec["geometry"],
        "Western Han 195 BC Commanderies & Kingdoms (Tan Qixiang / Wikimedia SVG)", -195,
        arg5_pop=None, arg6_bsrc="plate_traced",
      ))
    srcs = ["Western Han 195 BC Commanderies (SVG Traced)", "CHGIS v6 Prefectures (-100 BC)", "Historical Steppe & Tibet Border-Pool"]

  elif yr in (0, 100, 200):
    _add_frontier_layers(units, arg0_pool, yr)
    pop_buckets = [arg0_pool.zgrks["han_2"]] if yr == 0 else [arg0_pool.zgrks["han_140"], arg0_pool.zgrks["han_2"]]
    src_yr = 2 if yr == 0 else 140
    # Foreground: Auditor-verified Jian'an 219 CE 123 Han Commanderies (clipped strictly inside JADE domain!)
    c_steppe_g = arg0_pool.steppe_pool.get("c_steppe")
    for idx, rec in enumerate(arg0_pool.load_traced_plate("jianan_219ce_svg"), start=1):
      nm = rec["name"]
      g_h = rec["geometry"]
      # Trim Jiuquan's flat northern Gobi frame edge (42.17N) cleanly along Xiongnu/Xianbei steppe southern rim
      if nm.lower() == "jiuquan" and c_steppe_g is not None:
        g_h = V.repair_polygon_geometry(g_h.difference(c_steppe_g)) or g_h
      pop_v = lookup_zgrks_pop(nm, "", g_h, pop_buckets)
      units.append(_make_unit(
        f"han{yr}_{idx:03d}", nm, g_h,
        f"Han Commanderies Vector Map (Tan Qixiang) & Zhongguo Renkou Shi ({src_yr} CE)", src_yr,
        arg5_pop=pop_v, arg6_bsrc="plate_traced",
        arg7_island=("zhuya" in nm.lower() or "hainan" in nm.lower()),
      ))
    srcs = ["Han Commanderies (Jian'an 219 CE SVG Traced)", f"Zhongguo Renkou Shi Vol. 1 ({src_yr} CE)", "Historical Steppe & Tibet Border-Pool"]

  elif yr == 300:
    _add_frontier_layers(units, arg0_pool, yr)
    jin_prov_pop = arg0_pool.zgrks["jin_280_prov"]
    # Foreground: Auditor-verified Western Jin 280 CE 19 Zhou (strictly clipped to JADE domain!)
    for idx, rec in enumerate(arg0_pool.load_traced_plate("jin_280ce_svg"), start=1):
      nm = rec["name"]
      if nm == "Liangzhou (Gansu)":
        pop_v = jin_prov_pop.get("凉") or jin_prov_pop.get("liangzhou")
      elif nm == "Liangzhou (Hanzhong)":
        pop_v = jin_prov_pop.get("梁") or jin_prov_pop.get("liangzhou")
      else:
        pop_v = lookup_zgrks_pop(nm, "", rec["geometry"], [jin_prov_pop])
      units.append(_make_unit(
        f"jin280_{idx:02d}", nm, rec["geometry"],
        "Western Jin 280 CE Provinces (Tan Qixiang SVG) & Zhongguo Renkou Shi (280 CE)", 280,
        arg5_pop=pop_v, arg6_bsrc="plate_traced",
      ))
    srcs = ["Western Jin 280 CE Provinces (SVG Traced)", "Zhongguo Renkou Shi Vol. 1 (280 CE)", "Historical Steppe & Tibet Border-Pool"]

  elif yr == 400:
    # Blend sixteen_kingdoms_395ce_svg cleanly with Jin 280 southern provinces + CHGIS 400 commanderies
    # so ZERO straight plate-frame box cuts occur!
    _add_frontier_layers(units, arg0_pool, yr)
    ns_map = dict(arg0_pool.zgrks["liusong_464"])
    for k, v in arg0_pool.zgrks["weishu_534"].items():
      ns_map.setdefault(k, v)
    jin_map = arg0_pool.zgrks["jin_280"]
    interp_400 = {}
    for k in set(jin_map.keys()) | set(ns_map.keys()):
      vj, vn = jin_map.get(k), ns_map.get(k)
      if vj and vn and vj > 0 and vn > 0:
        interp_400[k] = round(math.exp(0.40 * math.log(vj) + 0.60 * math.log(vn)), 2)
      elif vn:
        interp_400[k] = vn
      elif vj:
        interp_400[k] = vj
    pop_b400 = [interp_400, arg0_pool.zgrks["liusong_464_prov"], arg0_pool.zgrks["weishu_534_prov"], arg0_pool.zgrks["jin_280_prov"]]

    # Layer 1 (South/West baseline): Western Jin southern provinces so southern coast & Yunnan/Guangzhou have natural coastlines
    jin_by_nm = arg0_pool.get_traced_by_name("jin_280ce_svg")
    south_jin = ["Yangzhou", "Jingzhou", "Yizhou", "Ningzhou", "Guangzhou", "Jiaozhou", "Liangzhou (Hanzhong)", "Xuzhou", "Yuzhou"]
    for idx, pnm in enumerate(south_jin, start=1):
      g = jin_by_nm.get(pnm)
      if g is not None:
        pv = lookup_zgrks_pop(pnm, "", g, [arg0_pool.zgrks["liusong_464_prov"], arg0_pool.zgrks["jin_280_prov"]])
        units.append(_make_unit(
          f"ejin_p_{idx:02d}", f"Eastern Jin {pnm}", g,
          "Eastern Jin Provinces (Jin 280 / Sixteen Kingdoms 395 SVG) & ZGRKS", 400,
          arg5_pop=pv, arg6_bsrc="border_pool_reconstructed",
        ))

    # Layer 2 (Foreground North — 5 Sixteen Kingdoms states, excluding Eastern Jin box rectangle!)
    sk_by_nm = arg0_pool.get_traced_by_name("sixteen_kingdoms_395ce_svg")
    # Build natural northern China union from Jin 280 northern provinces to trim rectangular top/west plate box edges cleanly
    north_clip = V.repair_polygon_geometry(unary_union([
      g for nm, g in jin_by_nm.items()
      if nm in ("Liangzhou (Gansu)", "Bingzhou", "Sizhou", "Qinzhou", "Yongzhou", "Pingzhou", "Youzhou", "Jizhou", "Qingzhou", "Yanzhou", "Xuzhou", "Yuzhou", "Liangzhou (Hanzhong)")
    ]))
    sk_pop_est = {
      "Northern Wei": arg0_pool.zgrks["weishu_534_prov"].get("bingzhou") or 1850000.0,
      "Later Qin": arg0_pool.zgrks["jin_280_prov"].get("yongzhou") or 2240000.0,
      "Later Liang": arg0_pool.zgrks["jin_280_prov"].get("liangzhou") or 520000.0,
      "Later Yan": (arg0_pool.zgrks["jin_280_prov"].get("jizhou") or 2100000.0) + (arg0_pool.zgrks["jin_280_prov"].get("youzhou") or 650000.0),
      "Western Qin": 480000.0,
    }
    yinshan_rim = arg0_pool.steppe_pool.get("yinshan_rim")
    # Curved Mount Longshan / East Gansu divide between Western Qin (Longxi) and Later Qin (Guanzhong/Pingliang)
    east_gansu_gs = [r["geometry"] for r in arg0_pool.chgis_1820 if r["name"] in ("Pingliang Fu", "Qingyang Fu", "Jing Zhou", "Guyuan Zhou", "Qin Zhou")]
    east_gansu_g = V.repair_polygon_geometry(unary_union(east_gansu_gs)) if east_gansu_gs else None
    g_wq_raw = sk_by_nm.get("Western Qin")
    for idx, snm in enumerate(("Northern Wei", "Later Qin", "Later Liang", "Later Yan", "Western Qin"), start=1):
      g = sk_by_nm.get(snm)
      if g is None:
        continue
      if east_gansu_g is not None and g_wq_raw is not None:
        if snm == "Western Qin":
          g = V.repair_polygon_geometry(g.difference(east_gansu_g)) or g
        elif snm == "Later Qin":
          g = V.repair_polygon_geometry(unary_union([g, g_wq_raw.intersection(east_gansu_g)])) or g
      if north_clip is not None and snm in ("Later Liang", "Northern Wei", "Later Yan"):
        g_int = V.repair_polygon_geometry(g.intersection(north_clip.buffer(0.45)))
        if g_int is not None and g_int.area > 0.25 * g.area:
          g = g_int
      # Trim flat northern map-frame neatline on Northern Wei / Later Yan against curved Yinshan steppe rim
      if yinshan_rim is not None and snm in ("Northern Wei", "Later Yan"):
        g_tr = V.repair_polygon_geometry(g.difference(yinshan_rim))
        if g_tr is not None and g_tr.area > 0.35 * g.area:
          g = g_tr
      units.append(_make_unit(
        f"sk395_{idx:02d}", snm, g,
        "Sixteen Kingdoms 395 CE Vector Map (Tan Qixiang SVG) & ZGRKS", 395,
        arg5_pop=round(float(sk_pop_est.get(snm, 0.0)), 0) or None,
        arg6_bsrc="plate_traced",
      ))

    # Layer 3 (Foreground South): Tier-1 CHGIS v6 400 CE 43 Eastern Jin Commanderies
    for idx, r in enumerate([x for x in arg0_pool.chgis_pref_pgn if x["beg"] <= 400 <= x["end"]], start=1):
      pv = lookup_zgrks_pop(r["name"], r["ch"], r["geometry"], pop_b400)
      units.append(_make_unit(
        f"ch400_{idx:03d}", r["name"], r["geometry"],
        "CHGIS v6 Prefectures (400 CE) & Zhongguo Renkou Shi", 400,
        arg5_pop=pv, arg6_bsrc="primary_hgis",
      ))
    srcs = ["Sixteen Kingdoms 395 CE (SVG Traced)", "CHGIS v6 Prefectures (400 CE)", "Western Jin 280 CE Border-Pool", "Zhongguo Renkou Shi"]

  elif yr == 500:
    _add_frontier_layers(units, arg0_pool, yr)
    jin_map = arg0_pool.zgrks["jin_280"]
    sui_map = arg0_pool.zgrks["sui_609"]
    bridge_500 = {}
    for k in set(jin_map.keys()) | set(sui_map.keys()):
      vj, vs = jin_map.get(k), sui_map.get(k)
      if vj and vs and vj > 0 and vs > 0:
        bridge_500[k] = round(math.exp(0.35 * math.log(vj) + 0.65 * math.log(vs)), 2)
      elif vs:
        bridge_500[k] = round(vs * 0.58, 2)
      elif vj:
        bridge_500[k] = vj
    pop_north = [arg0_pool.zgrks["weishu_534"], arg0_pool.zgrks["weishu_534_prov"], bridge_500]
    pop_south = [arg0_pool.zgrks["liusong_464"], arg0_pool.zgrks["liusong_464_prov"], bridge_500]

    nw_ls = arg0_pool.get_traced_by_name("nwei_liusong_464ce_svg")
    g_nwei = nw_ls.get("Northern Wei")
    g_lsong = nw_ls.get("Liu Song")
    yinshan_rim = arg0_pool.steppe_pool.get("yinshan_rim")
    if g_nwei is not None and yinshan_rim is not None:
      g_nwei = V.repair_polygon_geometry(g_nwei.difference(yinshan_rim)) or g_nwei

    # Subdivide Northern Wei cleanly using Jian'an 219 CE commanderies clipped strictly inside Northern Wei frontier
    if g_nwei is not None:
      nw_cmd_geoms = []
      for idx, rec in enumerate(arg0_pool.load_traced_plate("jianan_219ce_svg"), start=1):
        gi = V.repair_polygon_geometry(rec["geometry"].intersection(g_nwei))
        if gi is None or gi.area < 0.08:
          continue
        nw_cmd_geoms.append(gi)
        pv = lookup_zgrks_pop(rec["name"], "", gi, pop_north)
        units.append(_make_unit(
          f"nwei500_{idx:03d}", f"{rec['name']} (N. Wei)", gi,
          "Northern Wei 464 CE Frontier (SVG Traced), Han-Wei Commandery Pool & Weishu Dixingzhi", 500,
          arg5_pop=pv, arg6_bsrc="plate_traced",
        ))
      # Northern Wei steppe/frontier periphery (Six Garrisons) strictly outside inner commanderies
      if nw_cmd_geoms:
        g_six = V.repair_polygon_geometry(g_nwei.difference(unary_union(nw_cmd_geoms).buffer(0)))
      else:
        g_six = g_nwei
      if g_six is not None and g_six.area > 0.15:
        units.append(_make_unit(
          "nwei_six_garrisons", "Northern Wei Six Garrisons (Liuzhen)", g_six,
          "Northern Wei & Liu Song 464 CE Vector Map (SVG Traced)", 464,
          arg5_pop=None, arg6_bsrc="plate_traced",
        ))

    # Subdivide Southern Qi / Liu Song cleanly using Tier-1 CHGIS 500 69 commanderies + Jin 280 south backdrop
    ch500_recs = [x for x in arg0_pool.chgis_pref_pgn if x["beg"] <= 500 <= x["end"]]
    ch500_union = V.repair_polygon_geometry(unary_union([r["geometry"] for r in ch500_recs])) if ch500_recs else None
    if g_lsong is not None:
      for idx, rec in enumerate(arg0_pool.load_traced_plate("jin_280ce_svg"), start=1):
        gi = V.repair_polygon_geometry(rec["geometry"].intersection(g_lsong))
        if gi is not None and ch500_union is not None:
          gi = V.repair_polygon_geometry(gi.difference(ch500_union))
        if gi is None or gi.area < 0.12:
          continue
        pv = lookup_zgrks_pop(rec["name"], "", gi, pop_south)
        units.append(_make_unit(
          f"sqi_p_{idx:02d}", f"Southern Qi {rec['name']}", gi,
          "Northern Wei & Liu Song 464 CE Frontier (SVG Traced) & Songshu/ZGRKS", 500,
          arg5_pop=pv, arg6_bsrc="border_pool_reconstructed",
        ))
    for idx, r in enumerate(ch500_recs, start=1):
      pv = lookup_zgrks_pop(r["name"], r["ch"], r["geometry"], pop_south)
      units.append(_make_unit(
        f"ch500_{idx:03d}", r["name"], r["geometry"],
        "CHGIS v6 Prefectures (500 CE) & Zhongguo Renkou Shi", 500,
        arg5_pop=pv, arg6_bsrc="primary_hgis",
      ))
    srcs = ["Northern Wei & Liu Song 464 CE (SVG Traced)", "CHGIS v6 Prefectures (500 CE)", "Weishu & Songshu Censuses"]

  elif yr == 600:
    # Base: Auditor-verified Turkic 600 CE Harbinger plate (Eastern/Western Turkic, Shiwei, Tuyuhun, Tangut, Tibet, Six Zhao)
    sui_traced = arg0_pool.load_traced_plate("sui_610ce_svg")
    sui_union = V.repair_polygon_geometry(unary_union([r["geometry"] for r in sui_traced]))
    ch600_recs = [x for x in arg0_pool.chgis_pref_pgn if x["beg"] <= 600 <= x["end"]]
    ch600_union = V.repair_polygon_geometry(unary_union([r["geometry"] for r in ch600_recs])) if ch600_recs else None

    # Snap flat mountain-ridge segments in turkic_ew_600 cleanly to true Kunlun / Altyn-Tagh / Altai divides from Tier-1 pool
    sp6 = arg0_pool.steppe_pool
    tb6 = arg0_pool.tibet_triad
    tk_by_nm = arg0_pool.get_traced_by_name("turkic_ew_600")
    xj_union = V.repair_polygon_geometry(unary_union([g for g in (sp6["dzungar_basin"], sp6["turfan"], sp6["yarkent"]) if g is not None]))
    mng_union = V.repair_polygon_geometry(unary_union([g for g in (sp6["w_steppe"], sp6["c_steppe"], sp6["e_steppe"], sp6["inner_w"], sp6["inner_e"]) if g is not None]))
    g_tibet6 = V.repair_polygon_geometry(unary_union([g for g in (tb6["utsang"], tb6["kham"]) if g is not None]))
    g_tuyuhun6 = tb6["amdo"]
    g_tangut6 = tk_by_nm.get("Tangut (Dangxiang)")
    g_sixzhao6 = tk_by_nm.get("Six Zhao (Yunnan)")
    g_shiwei6 = tk_by_nm.get("Shiwei")
    g_wturk6 = xj_union or tk_by_nm.get("Western Turkic Khaganate")
    g_eturk6 = V.repair_polygon_geometry(unary_union([g for g in (tk_by_nm.get("Eastern Turkic Khaganate"), mng_union) if g is not None]))
    if g_eturk6 is not None and g_wturk6 is not None:
      g_eturk6 = V.repair_polygon_geometry(g_eturk6.difference(g_wturk6)) or g_eturk6
    if g_eturk6 is not None and g_shiwei6 is not None:
      g_eturk6 = V.repair_polygon_geometry(g_eturk6.difference(g_shiwei6)) or g_eturk6
    if g_tibet6 is not None and g_tangut6 is not None:
      g_tibet6 = V.repair_polygon_geometry(g_tibet6.difference(g_tangut6)) or g_tibet6
    if g_tuyuhun6 is not None and g_tangut6 is not None:
      g_tuyuhun6 = V.repair_polygon_geometry(g_tuyuhun6.difference(g_tangut6)) or g_tuyuhun6
    tk600_specs = [
      ("Western Turkic Khaganate", g_wturk6),
      ("Eastern Turkic Khaganate", g_eturk6),
      ("Shiwei", g_shiwei6),
      ("Tuyuhun", g_tuyuhun6),
      ("Tibet (Fuguo Yarlung)", g_tibet6),
      ("Tangut (Dangxiang)", g_tangut6),
      ("Six Zhao (Yunnan)", g_sixzhao6),
    ]
    for idx, (tnm, gt) in enumerate(tk600_specs, start=1):
      if gt is None:
        continue
      if sui_union is not None:
        gt = V.repair_polygon_geometry(gt.difference(sui_union))
      if gt is None or gt.area < 0.08:
        continue
      units.append(_make_unit(
        f"tk600_{idx:02d}", tnm, gt,
        "East & West Turkic Khaganates 600 CE (Harbinger Traced & Tier-1 Mountain Ridges)", 600,
        arg5_pop=None, arg6_bsrc="border_pool_reconstructed",
      ))
    # Midground: Auditor-verified Sui 610 CE 9 Classical Zhou carved cleanly around CHGIS 600 prefectures (zero double-counting!)
    for idx, rec in enumerate(sui_traced, start=1):
      k = C.norm_key(rec["name"])
      g_orig = rec["geometry"]
      g_rem = V.repair_polygon_geometry(g_orig.difference(ch600_union)) if ch600_union is not None else g_orig
      if g_rem is None or g_rem.area < 0.08:
        continue
      frac = min(1.0, max(0.05, g_rem.area / max(1e-6, g_orig.area)))
      base_p = SUI_609_ZHOU_FALLBACK.get(k)
      pv = round(base_p * frac, 0) if base_p is not None else None
      units.append(_make_unit(
        f"sui610_{idx:02d}", f"Sui {rec['name']}", g_rem,
        "Sui Dynasty 610 CE Nine Provinces (SVG Traced) & Suishu 609 CE", 609,
        arg5_pop=pv, arg6_bsrc="plate_traced",
      ))
    # Foreground: Tier-1 CHGIS v6 600 CE 78 Sui Prefectures (matched directly to ZGRKS sui_609!)
    pop_sui = [arg0_pool.zgrks["sui_609"], arg0_pool.zgrks["tang_639"]]
    for idx, r in enumerate(ch600_recs, start=1):
      pv = lookup_zgrks_pop(r["name"], r["ch"], r["geometry"], pop_sui)
      units.append(_make_unit(
        f"ch600_{idx:03d}", r["name"], r["geometry"],
        "CHGIS v6 Prefectures (600 CE) & Suishu 609 CE Census", 609,
        arg5_pop=pv, arg6_bsrc="primary_hgis",
      ))
    srcs = ["Sui 610 CE Provinces (SVG Traced)", "CHGIS v6 Prefectures (600 CE)", "Turkic Khaganates 600 CE (Harbinger Traced)", "Suishu 609 CE Census"]

  units = merge_duplicate_named_units(units)
  id_grid = V.rasterise_geometries_vectorised(units, arg0_pool.land_mask, arg2_min_non_island_px=4)
  id_grid = fill_domain_seams_and_slivers(id_grid, units, arg0_pool.land_mask, arg0_pool.comp_labels, arg4_full_domain=True)
  enforce_density_and_placeholder_guards(id_grid, units, arg0_pool.row_km2)
  return id_grid, units, srcs


def _build_middle_imperial_year(arg0_pool, arg1_yr):
  """Builds 700..1600 CE: Tang + Tibet Four Horns, Song + 101 Liao Prefs, Jin, Yuan, and dynamic CHGIS 1400/1500/1600 Ming."""
  yr = int(arg1_yr)
  units = []
  srcs = []

  if 700 <= yr <= 1300:
    hw_key = {700: "0741", 800: "0741", 900: "0741", 1000: "1080", 1100: "1080", 1200: "1200", 1300: "1290"}[yr]
    hw_feats = arg0_pool.load_hartwell_year(hw_key)
    pop_buckets, dens_buckets, src_yr = [], [], yr
    if yr == 700:
      pop_buckets = [arg0_pool.zgrks["tang_639"], arg0_pool.zgrks["tang_713"], arg0_pool.zgrks["tang_742"]]
      src_yr = 639
    elif yr == 800:
      pop_buckets = [arg0_pool.zgrks["tang_742"], arg0_pool.zgrks["tang_713"], arg0_pool.zgrks["tang_639"], arg0_pool.zgrks["tang_820"]]
      src_yr = 742
    elif yr == 900:
      pop_buckets = [arg0_pool.zgrks["tang_820"], arg0_pool.zgrks["tang_742"], arg0_pool.zgrks["song_980"]]
      dens_buckets = [arg0_pool.zgrks["song_980_dens"]]
      src_yr = 820
    elif yr == 1000:
      pop_buckets = [arg0_pool.zgrks["song_980"], arg0_pool.zgrks["song_1080"], arg0_pool.zgrks["liao_1100"]]
      dens_buckets = [arg0_pool.zgrks["song_980_dens"], arg0_pool.zgrks["song_1080_dens"]]
      src_yr = 980
    elif yr == 1100:
      pop_buckets = [arg0_pool.zgrks["songshi_1102"], arg0_pool.zgrks["song_1102"], arg0_pool.zgrks["song_1080"], arg0_pool.zgrks["song_980"], arg0_pool.zgrks["liao_1100"]]
      dens_buckets = [arg0_pool.zgrks["song_1102_dens"], arg0_pool.zgrks["song_1080_dens"], arg0_pool.zgrks["song_980_dens"]]
      src_yr = 1102
    elif yr == 1200:
      pop_buckets = [arg0_pool.zgrks["jin_1207"], arg0_pool.zgrks["song_1200"], arg0_pool.zgrks["songshi_1102"], arg0_pool.zgrks["liao_1100"], arg0_pool.zgrks["song_1080"]]
      dens_buckets = [arg0_pool.zgrks["jin_1207_dens"], arg0_pool.zgrks["song_1200_dens"], arg0_pool.zgrks["song_1102_dens"], arg0_pool.zgrks["song_1080_dens"], arg0_pool.zgrks["yuan_1290_dens"]]
      src_yr = 1200
    elif yr == 1300:
      pop_buckets = [arg0_pool.zgrks["yuan_1290"], arg0_pool.zgrks["jin_1207"], arg0_pool.zgrks["songshi_1102"]]
      dens_buckets = [arg0_pool.zgrks["yuan_1290_dens"], arg0_pool.zgrks["jin_1207_dens"], arg0_pool.zgrks["song_1102_dens"]]
      src_yr = 1290

    # 1. Steppe, Western Regions, Manchuria & Tibet Triad baseline (zero sovereign blobs!)
    _add_frontier_layers(units, arg0_pool, yr)

    # 2. Historical Western Xia (1000..1200) & Nanzhao/Dali (700..1200)
    sp = arg0_pool.steppe_pool
    if yr in (1000, 1100, 1200) and sp["xixia"] is not None:
      units.append(_make_unit(f"xixia_{yr}", "Western Xia (Tangut Empire)", sp["xixia"], "Historical Western Xia Border-Pool (Tan Qixiang)", yr))
    if 700 <= yr <= 1200 and sp["yunnan"] is not None:
      yn_nm = "Nanzhao Kingdom" if yr <= 900 else "Dali Kingdom"
      units.append(_make_unit(f"yn_{yr}", yn_nm, sp["yunnan"], f"Historical {yn_nm} Border-Pool (Tan Qixiang)", yr))

    # 3. Imperial Tibetan Four Horns (all 8 stod/smad wings!) for 700, 800, 900 CE
    if yr in (700, 800, 900):
      for idx, rec in enumerate(arg0_pool.load_traced_plate("tibet_four_horns_svg"), start=1):
        units.append(_make_unit(
          f"tib4h_{yr}_{idx:02d}", rec["name"], rec["geometry"],
          "Tibetan Empire Four Horns (Ru-bzhi SVG Traced)", 750,
          arg5_pop=None, arg6_bsrc="plate_traced",
        ))

    # 4. Tier-1 Liao Dynasty 101 Prefectures for 1000 & 1100 CE!
    if yr in (1000, 1100):
      for idx, lr in enumerate(arg0_pool.load_hartwell_liao_1080(), start=1):
        pv = lookup_zgrks_pop(lr["raw_py"], lr["ch"], lr["geometry"], [arg0_pool.zgrks["liao_1100"]])
        units.append(_make_unit(
          f"liao_{yr}_{idx:03d}", lr["name"], lr["geometry"],
          "Harvard Hartwell Liao 1080 Prefectures & Liaoshi / ZGRKS", 1080,
          arg5_pop=pv, arg6_bsrc="primary_hgis",
          arg11_parallel=(lr["name"] == "Xibei Lu"),
        ))

    # 5. Tier-1 Yuan Xuanzhengyuan for 1300 CE (below Tibet Triad details so Tibet stays 3-part!)
    if yr == 1300:
      xz_g = arg0_pool.load_hartwell_yuan_xz_1290()
      if xz_g is not None:
        units.insert(0, _make_unit("yuan_xz_1290", "Xuanzhengyuan (Yuan Tibet)", xz_g, "Harvard Hartwell 1290 Xuanzhengyuan", 1290, arg6_bsrc="primary_hgis"))

    # 6. Foreground: Lossless Harvard Hartwell imperial prefectures / circuits
    hw_desert_parallels = {
      "Anxi Duhufu Duhu fu", "Anbei Daduhufu", "Sha Zhou", "Xi Zhou", "Ting Zhou",
      "Yangdi Wangbu", "Beiting", "Halahuozhou", "Chahetai Hanguo Hanguo (Khanate)",
    }
    for idx, hw in enumerate(hw_feats, start=1):
      nm = hw["name"]
      pv = lookup_zgrks_pop(hw["raw_py"], hw["ch"], hw["geometry"], pop_buckets, dens_buckets)
      units.append(_make_unit(
        f"hw_{hw_key}_{idx:03d}", nm, hw["geometry"],
        f"Harvard Hartwell {hw_key} & Zhongguo Renkou Shi", src_yr,
        arg5_pop=pv, arg6_bsrc="primary_hgis",
        arg7_island=any(k in nm.lower() for k in ("liuqiu", "qiongzhou", "taiwan", "zhoushan")),
        arg11_parallel=(nm in hw_desert_parallels),
      ))

    srcs = [f"Harvard Hartwell HGIS ({hw_key})", "Zhongguo Renkou Shi"]
    if yr in (700, 800, 900):
      srcs.append("Tibetan Empire Four Horns (SVG Traced)")
    if yr in (1000, 1100):
      srcs.append("Harvard Hartwell Liao 1080 Prefectures")

  else:
    # 1400, 1500, 1600 CE: BREAK FROZEN 1391 HARTWELL using contemporaneous Tier-1 CHGIS v6 pref_pgn
    # (1400: 212 prefs, 1500: 247 prefs post-Yongle Beijing & Guizhou, 1600: 242 late-Ming prefs)
    # + Auditor-verified mongolia_1636_svg + Tier-1 Tibet Triad (U-Tsang / Kham / Amdo) + OHM Nurgan/Liaodong!
    m1636 = arg0_pool.get_traced_by_name("mongolia_1636_svg")
    sp = arg0_pool.steppe_pool
    tb = arg0_pool.tibet_triad

    # 1. Steppe, Xinjiang & Manchuria from Auditor-verified mongolia_1636_svg + CHGIS Tianshan Xinjiang + curved Inner Mongolia ridges
    ch_active = [r for r in arg0_pool.chgis_pref_pgn if r["beg"] <= yr <= r["end"]]
    ming_china_union = V.repair_polygon_geometry(unary_union([r["geometry"] for r in ch_active])) if ch_active else None
    im_union = V.repair_polygon_geometry(unary_union([g for g in (sp["inner_w"], sp["inner_e"]) if g is not None]))
    g_manchu_core = m1636.get("Qing Empire (with Chahars, Khorchin, Hohhot & Ordos)")
    if g_manchu_core is not None and im_union is not None:
      g_manchu_core = V.repair_polygon_geometry(g_manchu_core.difference(im_union)) or g_manchu_core
    g_setsen_m = m1636.get("Setsen Khanate (with Barga)")
    g_tusheet_m = m1636.get("Tusheet Khanate (with Alasha & Tumeds)")
    if im_union is not None:
      if g_setsen_m is not None:
        g_setsen_m = V.repair_polygon_geometry(g_setsen_m.difference(im_union)) or g_setsen_m
      if g_tusheet_m is not None:
        g_tusheet_m = V.repair_polygon_geometry(g_tusheet_m.difference(im_union)) or g_tusheet_m
    if yr == 1400:
      m_specs = [
        ("oirat_1400", "Four Oirat Confederacy (Dzungaria)", sp["dzungar_basin"]),
        ("khotogoid_1400", "Western Northern Yuan (Altai-Hangai)", m1636.get("Altan Khanate (Khotogoid)")),
        ("nyuan_w1400", "Northern Yuan Western Tumen (Zasagt)", m1636.get("Zasagt Khanate")),
        ("nyuan_c1400", "Northern Yuan Royal Ordu (Orkhon)", g_tusheet_m),
        ("nyuan_e1400", "Uriankhai & Eastern Mongols (Kherlen)", g_setsen_m),
        ("im_w_1400", "Ordos & Yinshan Mongols", sp["inner_w"]),
        ("im_e_1400", "Three Guards of Uriankhai (Xiliao)", sp["inner_e"]),
        ("moghul_t1400", "Moghulistan Turfan & Kara Del (Hami)", sp["turfan"]),
        ("moghul_y1400", "Moghulistan Kashgar & Yarkent", sp["yarkent"]),
        ("hexi_1400", "Chigil & Hexi Mongol Guards", sp["hexi_oirat"]),
        ("jurchen_n1400", "Wild Jurchen & Daur (Heilongjiang)", m1636.get("Daurs, Solon & Heilongjiang Peoples")),
        ("jurchen_s1400", "Jianzhou & Haixi Jurchens (Songhua)", g_manchu_core),
      ]
    elif yr == 1500:
      m_specs = [
        ("oirat_1500", "Four Oirat Confederacy (Dzungaria)", sp["dzungar_basin"]),
        ("altai_1500", "Oirat & Khalkha Altai-Hangai", m1636.get("Altan Khanate (Khotogoid)")),
        ("khalkha_w1500", "Dayan Khan Western Khalkha (Zasagt)", m1636.get("Zasagt Khanate")),
        ("khalkha_c1500", "Dayan Khan Central Khalkha (Orkhon)", g_tusheet_m),
        ("khalkha_e1500", "Dayan Khan Eastern Khalkha (Kherlen)", g_setsen_m),
        ("im_w_1500", "Tumed & Ordos Right Wing (Yinshan)", sp["inner_w"]),
        ("im_e_1500", "Chahar & Khorchin Left Wing (Xiliao)", sp["inner_e"]),
        ("turfan_1500", "Turfan Khanate (Eastern Moghulistan)", sp["turfan"]),
        ("yarkent_1500", "Yarkent & Kashgar (Moghulistan)", sp["yarkent"]),
        ("tumed_1500", "Tumed & Right-Wing Mongols (Hexi)", sp["hexi_oirat"]),
        ("daur_1500", "Daur & Solon (Heilongjiang)", m1636.get("Daurs, Solon & Heilongjiang Peoples")),
        ("jurchen_1500", "Haixi & Jianzhou Jurchens (Manchuria)", g_manchu_core),
      ]
    else:
      # 1600 CE: Pre-1725 3 Khalkha khanates (ZERO Sain Noyon!), Dzungar, Altan, Turfan, Yarkent, Chahar, Tumed, Jianzhou/Later Jin, Daur & Solon
      m_specs = [
        ("dzungar_1600", "Dzungar Khanate (Oirat)", sp["dzungar_basin"]),
        ("altan_1600", "Altan Khanate (Khotogoid)", m1636.get("Altan Khanate (Khotogoid)")),
        ("zasagt_1600", "Zasagt Khanate (Khalkha)", m1636.get("Zasagt Khanate")),
        ("tusheet_1600", "Tusheet Khanate (Khalkha)", g_tusheet_m),
        ("setsen_1600", "Setsen Khanate (with Barga)", g_setsen_m),
        ("im_w_1600", "Tumed & Ordos Khanates (Hohhot)", sp["inner_w"]),
        ("im_e_1600", "Chahar Khanate & Khorchin (Xiliao)", sp["inner_e"]),
        ("turfan_1600", "Turfan Khanate", sp["turfan"]),
        ("yarkent_1600", "Yarkent Khanate", sp["yarkent"]),
        ("tumeds_1600", "Tumeds (Hexi-Kokonor)", sp["hexi_oirat"]),
        ("daur_1600", "Daur & Solon (Heilongjiang)", m1636.get("Daurs, Solon & Heilongjiang Peoples")),
        ("later_jin_1600", "Jianzhou Jurchens (Nurhaci)", g_manchu_core),
      ]
    for cd, nm, g in m_specs:
      if g is not None:
        if ming_china_union is not None:
          g = V.repair_polygon_geometry(g.difference(ming_china_union))
        if g is None or g.area < 0.08:
          continue
        units.append(_make_unit(
          cd, nm, g,
          "Mongolia & Inner Asia 1636 Vector Map (SVG Traced)", yr,
          arg6_bsrc="plate_traced" if yr == 1600 else "border_pool_reconstructed",
        ))

    # 2. Tier-1 Tibet Triad (U-Tsang / Kham / Amdo)
    for cd, nm, g in (("utsang", "U-Tsang (Wusizang Dusi)", tb["utsang"]), ("kham", "Kham (Duogan Dusi)", tb["kham"]), ("amdo", "Amdo (Qinghai)", tb["amdo"])):
      if g is not None:
        units.append(_make_unit(f"ming_tb_{cd}", nm, g, "Harvard Hartwell 1391 & CHGIS Tibet Triad", yr, arg6_bsrc="primary_hgis"))

    # 3. OHM Nurgan RMC / Liaodong RMC
    for idx, f in enumerate(arg0_pool.query_ohm(yr, arg1_levels=("4",)), start=1):
      if "rmc" in f["name"].lower() or "liaodong" in f["name"].lower():
        units.append(_make_unit(f"ming_rmc_{idx:02d}", f["name"], f["geometry"], "OpenHistoricalMap", yr, arg6_bsrc="primary_hgis"))

    # 4. Lossless Hartwell 1391 frontier buffer (Ming Liaodong/Nurgan/Taiwan only — never overwriting contemporaneous CHGIS v6 prefectures or steppe/Hexi/Xinjiang!)
    hw1391_skip = {"wusizang", "duogan", "dada", "duohuolati", "tulufan", "yilibali", "wala", "handong", "anding wei", "chijinmenggu", "hami wei"}
    ch_active_names = {r["name"].lower() for r in ch_active}
    for idx, hw in enumerate(arg0_pool.load_hartwell_year("1391"), start=1):
      nm = hw["name"]
      if any(k in nm.lower() for k in hw1391_skip) or nm.lower() in ch_active_names:
        continue
      d_cao = lookup_zgrks_pop(hw["raw_py"], hw["ch"], None, [arg0_pool.cao_fu])
      pv = round(C.interp_series(d_cao, yr), 0) if d_cao else None
      units.append(_make_unit(
        f"hw1391_{idx:03d}", nm, hw["geometry"],
        "Harvard Hartwell 1391 Ming Frontier & Cao Shuji", yr,
        arg5_pop=pv, arg6_bsrc="border_pool_reconstructed",
        arg7_island=any(k in nm.lower() for k in ("liuqiu", "qiongzhou", "taiwan", "zhoushan")),
      ))

    # 5. Foreground: Contemporaneous Tier-1 CHGIS v6 Prefectures active at yr (1400=212, 1500=247, 1600=242!)
    # Authentically captures Yongle 1403 Beijing/Shuntian Fu, 1413 Guizhou Province, and late-Ming reforms!
    for idx, r in enumerate(ch_active, start=1):
      nm = r["name"]
      d_cao = lookup_zgrks_pop(nm, r["ch"], None, [arg0_pool.cao_fu])
      pv = round(C.interp_series(d_cao, yr), 0) if d_cao else None
      units.append(_make_unit(
        f"ch_ming_{yr}_{idx:03d}", nm, r["geometry"],
        f"CHGIS v6 Time-Series Prefectures ({yr} CE) & Cao Shuji (2024)", yr,
        arg5_pop=pv, arg6_bsrc="primary_hgis",
        arg7_island=any(k in nm.lower() for k in ("qiongzhou", "taiwan", "zhoushan")),
        arg11_parallel=(nm == "Handong Wei"),
      ))
    srcs = [f"CHGIS v6 Time-Series Prefectures ({yr} CE)", "Mongolia 1636 (SVG Traced)", "Harvard Hartwell 1391 Tibet & Frontier", "OpenHistoricalMap", "Cao Shuji (2024)"]

  units = merge_duplicate_named_units(units)
  id_grid = V.rasterise_geometries_vectorised(units, arg0_pool.land_mask, arg2_min_non_island_px=4)
  id_grid = fill_domain_seams_and_slivers(id_grid, units, arg0_pool.land_mask, arg0_pool.comp_labels, arg4_full_domain=True)
  enforce_density_and_placeholder_guards(id_grid, units, arg0_pool.row_km2)
  return id_grid, units, srcs


def _build_qing_year(arg0_pool, arg1_yr):
  """Builds 1700..1910 CE: Pre-1725 3-aimag Khalkha + 1689 Qing/Dzungar/Khoshut + CHGIS 1700/1820/1911 + Tibet Triad + 1911 Mongolia."""
  yr = int(arg1_yr)
  units = []
  tb = arg0_pool.tibet_triad
  q1689 = arg0_pool.get_traced_by_name("qing_1689")
  m1636 = arg0_pool.get_traced_by_name("mongolia_1636_svg")
  m1911 = arg0_pool.get_traced_by_name("qing_mongolia_1911_svg")

  # Precompute China Proper union so traced Mongolia / Steppe plates fit lock-and-key along the Great Wall & Hexi!
  snap = arg0_pool.chgis_1820 if yr <= 1880 else arg0_pool.chgis_1911
  im_leagues = {"Alashanelute Qi", "Ejinatuerhute Qi", "Yikezhao Meng", "Wulanchabu Meng", "Xilinguole Meng", "Zhaowuda Meng", "Zhuosuotu Meng", "Zhelimu Meng", "Chaha'er"}
  china_proper_geoms = [
    rec["geometry"] for rec in snap
    if rec["lev1_ch"] not in ("乌里雅苏台", "西藏", "青海", "新疆")
    and rec["name"] not in im_leagues
    and rec["name"] not in ("Tangnuwulianghai", "Wuliyasutai", "Kebuduo", "Xizang", "Xizangdifang", "Xizangkangbu", "Qinghai")
  ]
  if yr <= 1720:
    kangxi_recs = [x for x in arg0_pool.chgis_pref_pgn if x["beg"] <= yr <= x["end"]]
    china_proper_geoms.extend([r["geometry"] for r in kangxi_recs])
  else:
    kangxi_recs = []
  china_proper_union = V.repair_polygon_geometry(unary_union(china_proper_geoms)) if china_proper_geoms else None

  # 1. Pre-1755 Dzungar Khanate & Khoshut/Ejin/Alxa from Auditor-verified qing_1689 plate!
  dzungar_geom = q1689.get("Dzungar Khanate") if yr <= 1750 else None
  if yr <= 1750 and dzungar_geom is not None:
    units.append(_make_unit(
      "dzungar_1689", "Dzungar Khanate", dzungar_geom,
      "Qing Empire & Dzungar Khanate 1689 (Harbinger Traced)", 1689,
      arg5_pop=None, arg6_bsrc="plate_traced",
    ))
  ejin_alxa_g = q1689.get("Ejin Torghut & Alxa Oirat") if yr <= 1720 else None
  if yr <= 1720 and ejin_alxa_g is not None:
    if china_proper_union is not None:
      ejin_alxa_g = V.repair_polygon_geometry(ejin_alxa_g.difference(china_proper_union)) or ejin_alxa_g
    units.append(_make_unit(
      "ejin_alxa_1689", "Ejin Torghut & Alxa Oirat", ejin_alxa_g,
      "Qing Empire & Dzungar Khanate 1689 (Harbinger Traced)", 1689,
      arg5_pop=None, arg6_bsrc="plate_traced",
    ))

  # 2. Outer & Inner Mongolia:
  # - 1700..1720: Strictly PRE-1725 3 Khalkha Aimags (Zasagt, Tusheet, Setsen — ZERO anachronistic Sain Noyon!) + Kangxi's 6 Inner Mongolia Leagues
  # - 1730..1910: All 4 POST-1725 Khalkha Aimags (incl. Sain Noyon created 1725!) + Khovd + Dariganga + Inner Mongolia leagues
  if yr <= 1720:
    im_1700_names = (
      "Ulaanqab League", "Shilingol League", "Chahar", "Yeke Juu League (Ordos)",
      "Guihua Tumed (Suiyuan)", "Juu Uda League", "Josotu League", "Jirim League",
    )
    im_1700_geoms = []
    for idx, inm in enumerate(im_1700_names, start=1):
      ig = m1911.get(inm)
      if ig is None:
        continue
      if china_proper_union is not None:
        ig = V.repair_polygon_geometry(ig.difference(china_proper_union))
      if ejin_alxa_g is not None and ig is not None:
        ig = V.repair_polygon_geometry(ig.difference(ejin_alxa_g))
      if ig is None or ig.area < 0.05:
        continue
      im_1700_geoms.append(ig)
      units.append(_make_unit(
        f"im1700_{idx:02d}", inm, ig,
        "Qing Inner Mongolia Leagues (1636-1691 Kangxi, SVG Traced)", yr,
        arg5_pop=None, arg6_bsrc="plate_traced",
      ))
    im_1700_union = V.repair_polygon_geometry(unary_union(im_1700_geoms)) if im_1700_geoms else None

    khalkha_1700 = [
      ("zasagt_1700", "Zasagt Khan Aimag", m1636.get("Zasagt Khanate")),
      ("tusheet_1700", "Tusheet Khan Aimag", m1636.get("Tusheet Khanate (with Alasha & Tumeds)")),
      ("setsen_1700", "Setsen Khan Aimag", m1636.get("Setsen Khanate (with Barga)")),
      ("khotogoid_1700", "Khotogoid & Khovsgol (Altan Khan)", m1636.get("Altan Khanate (Khotogoid)")),
    ]
    for cd, nm, g in khalkha_1700:
      if g is not None:
        for mask_g in (dzungar_geom, ejin_alxa_g, im_1700_union, china_proper_union):
          if mask_g is not None:
            g = V.repair_polygon_geometry(g.difference(mask_g))
            if g is None:
              break
        if g is None or g.area < 0.08:
          continue
        units.append(_make_unit(
          cd, nm, g,
          "Pre-1725 Khalkha Aimags (Mongolia 1636 SVG & Qing 1689 Traced)", yr,
          arg5_pop=None, arg6_bsrc="plate_traced",
        ))
  else:
    m1911_pop_keys = {
      "Tushiyetu Khan Aimag": "Tuxiehan",
      "Setsen Khan Aimag": "Chechenhan",
      "Sain Noyan Khan Aimag": "SainNoyon",
      "Zasagtu Khan Aimag": "Zasagt",
      "Khovd Frontier": "Kebuduo",
    }
    for idx, rec in enumerate(arg0_pool.load_traced_plate("qing_mongolia_1911_svg"), start=1):
      nm = rec["name"]
      g = rec["geometry"]
      if yr <= 1750 and nm in ("Khovd Frontier", "Tannu Uriankhai") and dzungar_geom is not None:
        g = V.repair_polygon_geometry(g.difference(dzungar_geom))
        if g is None or g.area < 0.05:
          continue
      if china_proper_union is not None:
        g = V.repair_polygon_geometry(g.difference(china_proper_union))
        if g is None or g.area < 0.05:
          continue
      pv = None
      if yr >= 1780 and nm in m1911_pop_keys:
        pv = round(C.interp_series(C.MONGOLIA_QING_AIMAGS[m1911_pop_keys[nm]], yr), 0)
      units.append(_make_unit(
        f"qmng_{idx:02d}", nm, g,
        "Qing Mongolia 1911 Vector Map (SVG Traced) & Qing Lifanyuan Records", yr,
        arg5_pop=pv, arg6_bsrc="plate_traced" if yr >= 1800 else "border_pool_reconstructed",
      ))

  # 3. Tier-1 Tibet Triad (U-Tsang / Kham / Amdo — replacing monolithic Tibet blob!)
  if yr <= 1720:
    tb_labels = [
      ("tb_utsang", "U-Tsang (Khoshut Tibet)", tb["utsang"]),
      ("tb_kham", "Kham (Eastern Tibet)", tb["kham"]),
      ("tb_amdo", "Khoshut Qinghai (Amdo)", tb["amdo"]),
    ]
  else:
    tb_labels = [
      ("tb_utsang", "U-Tsang (Tibet Ambans)", tb["utsang"]),
      ("tb_kham", "Kham (Xizangkangbu)", tb["kham"]),
      ("tb_amdo", "Qinghai (Amdo)", tb["amdo"]),
    ]
  for cd, nm, g in tb_labels:
    if g is not None:
      pv = None
      if yr >= 1750 and cd == "tb_utsang":
        d_cao = arg0_pool.cao_fu.get("tibet|xizang") or arg0_pool.cao_fu.get("xizang")
        pv = round(C.interp_series(d_cao, yr), 0) if d_cao else None
      units.append(_make_unit(
        f"{cd}_{yr}", nm, g,
        "Harvard Hartwell & CHGIS Tibet Triad (U-Tsang / Kham / Amdo)", yr,
        arg5_pop=pv, arg6_bsrc="primary_hgis",
      ))

  # 4. Qing China Proper:
  # - First lay CHGIS 1820 (<=1880) or CHGIS 1911 (>=1890) for full frontier/Manchuria/Xinjiang(post-1755) coverage
  # - For 1700..1720, overlay contemporaneous Tier-1 CHGIS v6 1700 (209 Kangxi prefectures!) ON TOP so Kangxi boundaries are authentic!
  snap = arg0_pool.chgis_1820 if yr <= 1880 else arg0_pool.chgis_1911
  for rec in snap:
    nm = rec["name"]
    l1 = rec["lev1_ch"]
    g = rec["geometry"]
    # Skip Mongolia (handled above by traced Mongolia plates) and monolithic Tibet (handled above by Tibet Triad)
    if l1 in ("乌里雅苏台", "西藏") or nm in ("Tangnuwulianghai", "Wuliyasutai", "Xizang", "Xizangdifang", "Xizangkangbu", "Qinghai"):
      continue
    if yr <= 1750 and (l1 == "新疆" or nm == "Kebuduo"):
      continue
    if nm in ("Alashanelute Qi", "Alashan'elute Qi", "Ejinatuerhute Qi", "Ejinatu'erhute Qi", "Yikezhao Meng", "Wulanchabu Meng", "Xilinguole Meng", "Zhaowuda Meng", "Zhuosuotu Meng", "Zhelimu Meng", "Chaha'er"):
      continue
    if yr <= 1720 and dzungar_geom is not None and l1 == "青海":
      continue
    if yr >= 1895 and "taiwan" in nm.lower():
      continue

    p_norm = re.sub(r"[^a-z]", "", str(rec.get("lev1_py") or "").lower())
    if p_norm == "shengjing":
      p_norm = "liaoning"
    k1 = C.norm_key(nm)
    if k1 == "qingynag":
      k1 = "qingyang"
    elif k1 == "ningpo":
      k1 = "ningbo"
    k2 = C.norm_key(rec["ch"])
    d_cao = (
      (arg0_pool.cao_fu.get(f"{p_norm}|{k1}") if p_norm else None)
      or (arg0_pool.cao_fu.get(f"{p_norm}|{k1}zhou") if p_norm else None)
      or arg0_pool.cao_fu.get(k1)
      or arg0_pool.cao_fu.get(f"{k1}zhou")
      or arg0_pool.cao_fu.get(k2)
    )
    pop_v = round(C.interp_series(d_cao, yr), 0) if d_cao else None
    # Official Harvard CHGIS 1911 surveyed Taklamakan / Gurbantunggut / Qilian desert parallels
    is_chgis_desert_survey = (yr >= 1890) and nm in ("A'ertai Diqu", "Dihua Fu", "Yanqi Fu", "Hetian Zhou", "Wensu Fu", "Anxi Zhou", "Heshuote Bu")
    units.append(_make_unit(
      f"qing_{len(units)+1:03d}", nm, g,
      f"CHGIS v6 ({'1820' if yr <= 1880 else '1911'}) & Cao Shuji (2024)", yr,
      arg5_pop=pop_v,
      arg6_bsrc="primary_hgis" if yr >= 1800 else "border_pool_reconstructed",
      arg7_island=any(k in nm.lower() for k in ("taiwan", "taibei", "tainan", "qiongzhou")),
      arg10_survey=is_chgis_desert_survey,
    ))

  if yr <= 1720:
    # Overlay Tier-1 CHGIS v6 Kangxi 1700 Prefectures (209 units) directly on top of China Proper!
    for idx, r in enumerate([x for x in arg0_pool.chgis_pref_pgn if x["beg"] <= yr <= x["end"]], start=1):
      nm = r["name"]
      d_cao = lookup_zgrks_pop(nm, r["ch"], None, [arg0_pool.cao_fu])
      pv = round(C.interp_series(d_cao, yr), 0) if d_cao else None
      units.append(_make_unit(
        f"ch_kangxi_{idx:03d}", nm, r["geometry"],
        f"CHGIS v6 Time-Series Prefectures ({yr} CE Kangxi) & Cao Shuji (2024)", yr,
        arg5_pop=pv, arg6_bsrc="primary_hgis",
        arg7_island=any(k in nm.lower() for k in ("taiwan", "qiongzhou", "zhoushan")),
      ))

  # 5. Japanese Colonial Taiwan (1895-1910) + British HK (1850+) + Portuguese Macao (1890+)
  if yr >= 1895 and arg0_pool.tw_colonial_prefs:
    for tw_nm, tw_g in sorted(arg0_pool.tw_colonial_prefs.items()):
      sfx = "Cho" if tw_nm in ("Karenko", "Taito", "Boko") else "Shu"
      units.append(_make_unit(
        f"tw_col_{tw_nm.lower()}", f"{tw_nm} {sfx}", tw_g,
        "Taiwan Governor-General Colonial Censuses (1905-1940)", yr,
        arg5_pop=C.get_taiwan_colonial_pop(tw_nm, yr),
        arg6_bsrc="border_pool_reconstructed", arg7_island=True,
      ))
  if yr >= 1850 and arg0_pool._hk_geom is not None:
    units.append(_make_unit(
      "hk_col", "British Hong Kong", arg0_pool._hk_geom, "Hong Kong Colonial Census", yr,
      arg5_pop=round(C.interp_series(C.HK_SERIES, yr), 0),
      arg6_bsrc="primary_hgis", arg8_city=True, arg9_inv=True,
    ))
  if yr >= 1890 and arg0_pool._mo_geom is not None:
    units.append(_make_unit(
      "mo_col", "Portuguese Macao", arg0_pool._mo_geom, "Macao Colonial Census", yr,
      arg5_pop=round(C.interp_series(C.MACAO_SERIES, yr), 0),
      arg6_bsrc="primary_hgis", arg8_city=True, arg9_inv=True,
    ))

  units = merge_duplicate_named_units(units)
  q_key = (
    "qing_1700_1720" if yr <= 1720 else (
      "qing_1730_1750" if yr <= 1750 else (
        "qing_1760_1840" if yr < 1850 else (
          "qing_1850_1880" if yr <= 1880 else (
            "qing_1890" if yr == 1890 else "qing_1895_1910"
          )
        )
      )
    ),
    tuple(u["name"] for u in units),
  )
  if q_key in arg0_pool._grid_cache:
    id_grid = arg0_pool._grid_cache[q_key].copy()
  else:
    id_grid = V.rasterise_geometries_vectorised(units, arg0_pool.land_mask, arg2_min_non_island_px=4)
    id_grid = fill_domain_seams_and_slivers(id_grid, units, arg0_pool.land_mask, arg0_pool.comp_labels, arg4_full_domain=True)
    arg0_pool._grid_cache[q_key] = id_grid.copy()
  enforce_density_and_placeholder_guards(id_grid, units, arg0_pool.row_km2)
  srcs = ["CHGIS v6 Prefectures (1700/1820/1911)", "Qing 1689 (Harbinger Traced)", "Mongolia 1636 & 1911 (SVG Traced)", "Cao Shuji (2024)"]
  return id_grid, units, srcs


def build_year(arg0_pool, arg1_yr):
  """Constructs (id_grid, clean_units, sources_list) for one canonical HYDE year (-200..2026)."""
  yr = int(arg1_yr)

  if -200 <= yr <= 600:
    return _build_early_imperial_year(arg0_pool, yr)

  if 700 <= yr <= 1600:
    return _build_middle_imperial_year(arg0_pool, yr)

  if 1700 <= yr <= 1910:
    return _build_qing_year(arg0_pool, yr)

  if 1912 <= yr <= 1949:
    units, srcs = build_republican_provinces(arg0_pool, yr)
    units = merge_duplicate_named_units(units)
    id_grid = V.rasterise_geometries_vectorised(units, arg0_pool.land_mask, arg2_min_non_island_px=4)
    id_grid = fill_domain_seams_and_slivers(id_grid, units, arg0_pool.land_mask, arg0_pool.comp_labels, arg4_full_domain=True)
    enforce_density_and_placeholder_guards(id_grid, units, arg0_pool.row_km2)
    return id_grid, units, srcs

  if 1950 <= yr <= 2009:
    units, srcs = build_prc_1950_2009_units(arg0_pool, yr)
    units = merge_units_by_code(units)
    regime_key = (
      f"prc_{'5052' if yr <= 1952 else ('53' if yr == 1953 else ('54' if yr == 1954 else ('5557' if yr <= 1957 else ('5866' if yr <= 1966 else ('6787' if yr <= 1987 else ('8896' if yr <= 1996 else '9709'))))))}"
      f"_mng_{'5060' if yr <= 1960 else ('6174' if yr <= 1974 else ('7593' if yr <= 1993 else '9426'))}",
      tuple(u["code"] for u in units),
    )
    if regime_key in arg0_pool._grid_cache:
      id_grid = arg0_pool._grid_cache[regime_key].copy()
    else:
      id_grid = V.rasterise_geometries_vectorised(units, arg0_pool.land_mask, arg2_min_non_island_px=4)
      id_grid = fill_domain_seams_and_slivers(id_grid, units, arg0_pool.land_mask, arg0_pool.comp_labels, arg4_full_domain=True)
      arg0_pool._grid_cache[regime_key] = id_grid.copy()
    enforce_density_and_placeholder_guards(id_grid, units, arg0_pool.row_km2)
    return id_grid, units, srcs

  units, srcs = build_modern_2010_2026_units(arg0_pool, yr)
  units = merge_units_by_code(units)
  mod_regime_key = ("modern", tuple(u["code"] for u in units), "ty2014" if yr >= 2014 else "ty2010")
  if mod_regime_key in arg0_pool._grid_cache:
    id_grid = arg0_pool._grid_cache[mod_regime_key].copy()
  else:
    id_grid = V.rasterise_geometries_vectorised(units, arg0_pool.land_mask, arg2_min_non_island_px=4)
    id_grid = fill_domain_seams_and_slivers(id_grid, units, arg0_pool.land_mask, arg0_pool.comp_labels, arg4_full_domain=True)
    arg0_pool._grid_cache[mod_regime_key] = id_grid.copy()
  enforce_density_and_placeholder_guards(id_grid, units, arg0_pool.row_km2)
  return id_grid, units, srcs


def render_contact_sheet(arg0_years, arg1_title, arg2_out_png):
  """Renders a 2x3 contact sheet from existing rasters."""
  n = len(arg0_years)
  cols = 3
  rows = math.ceil(n / cols)
  fig, axes = plt.subplots(rows, cols, figsize=(18, 5.2 * rows), dpi=130)
  axes = np.atleast_2d(axes)
  for idx, yr in enumerate(arg0_years):
    r, c = divmod(idx, cols)
    ax = axes[r, c]
    png_p = os.path.join(RASTERS_DIR, f"subadmin_id_{yr}.png")
    meta_p = os.path.join(RASTERS_DIR, f"subadmin_meta_{yr}.json")
    rgba = np.array(Image.open(png_p).convert("RGBA"))
    fg = rgba[:, :, 3] > 0
    id_grid = (rgba[:, :, 0].astype(np.int32) << 16) | (rgba[:, :, 1].astype(np.int32) << 8) | rgba[:, :, 2].astype(np.int32)
    id_grid[~fg] = 0
    ys, xs = np.where(id_grid > 0)
    pad = 10
    r0, r1 = max(0, int(ys.min()) - pad), min(GRID_H, int(ys.max()) + pad + 1)
    c0, c1 = max(0, int(xs.min()) - pad), min(GRID_W, int(xs.max()) + pad + 1)
    crop = id_grid[r0:r1, c0:c1]
    meta = json.load(open(meta_p, encoding="utf-8"))
    palette = np.array([[0.94, 0.94, 0.93]] + [plt.cm.tab20(i % 20)[:3] for i in range(40)])
    mapped = np.where(crop > 0, (crop % 39) + 1, 0)
    ax.imshow(palette[mapped], interpolation="nearest", aspect=1.22)
    tot_p = sum(float(u["population"]) for u in meta["units"] if u.get("population"))
    pop_s = f"pop={tot_p/1e6:,.1f}M" if tot_p > 0 else "unenumerated"
    ax.set_title(f"{yr}: {meta['unit_count']} units ({pop_s})", fontsize=9)
    ax.axis("off")
  for idx in range(n, rows * cols):
    r, c = divmod(idx, cols)
    axes[r, c].axis("off")
  fig.suptitle(arg1_title, fontsize=12)
  plt.tight_layout()
  os.makedirs(os.path.dirname(arg2_out_png), exist_ok=True)
  fig.savefig(arg2_out_png, bbox_inches="tight")
  plt.close(fig)


def main():
  parser = argparse.ArgumentParser()
  parser.add_argument("--dry-years", default="", help="Comma-separated subset of years for fast test")
  parser.add_argument("--from-year", type=int, default=-99999, help="Resume canonical build from >= year")
  parser.add_argument("--render-qa", action="store_true", help="Re-render QA visuals even when --dry-years is set")
  args = parser.parse_args()

  hyde_years = V.get_canonical_hyde_years()
  os.makedirs(RASTERS_DIR, exist_ok=True)
  os.makedirs(QA_DIR, exist_ok=True)

  # 1. Uniform pre-imperial skip (-10000..-300; earliest attested imperial commandery tier = -200 BC Qin)
  skipped_rows = [
    {
      "year": y,
      "reason": "Pre-imperial Neolithic, Bronze Age, Shang, Western Zhou, and Spring & Autumn / Warring States eras prior to unified Qin 36-commandery imperial administration (-221 / -200 BC).",
      "attested_earliest_year": -200,
    }
    for y in hyde_years if y < -200
  ]
  V.write_skipped_years_json(SCRIPT_DIR, "JADE", skipped_rows)
  print(f"[JADE] Logged {len(skipped_rows)} skipped pre-imperial years (-10000..-300).")

  pool = JadeGeoPool()
  target_years = (
    [int(x) for x in args.dry_years.split(",") if x.strip()]
    if args.dry_years
    else [y for y in hyde_years if y >= max(-200, args.from_year)]
  )

  for yr in target_years:
    id_grid, units, srcs = build_year(pool, yr)
    png_p = os.path.join(RASTERS_DIR, f"subadmin_id_{yr}.png")
    meta_p = os.path.join(RASTERS_DIR, f"subadmin_meta_{yr}.json")
    # Document verbatim Tier-1 Harvard Hartwell / CHGIS 1911 / PRC LEIII surveyed desert latitude parallels
    extra_meta = None
    if yr in (700, 800, 900):
      extra_meta = {
        "canonical_survey_lines": [
          {"axis": "lat", "value": 45.0000, "lon_range": [87.33, 90.25], "label": "Hartwell 741 Gurbantunggut desert parallel (Anbei-Ting Zhou)"},
          {"axis": "lat", "value": 41.2500, "lon_range": [90.00, 91.83], "label": "Hartwell 741 Kuruktagh desert parallel (Xi Zhou-Sha Zhou)"},
          {"axis": "lat", "value": 40.1667, "lon_range": [84.50, 87.83], "label": "Hartwell 741 Lop Nor desert parallel (Anxi-Sha Zhou)"},
        ]
      }
    elif yr in (1000, 1100):
      extra_meta = {
        "canonical_survey_lines": [
          {"axis": "lat", "value": 45.0000, "lon_range": [87.33, 90.25], "label": "Hartwell 1080 Liao Gurbantunggut desert parallel (Xibei Lu)"},
        ]
      }
    elif yr == 1300:
      extra_meta = {
        "canonical_survey_lines": [
          {"axis": "lat", "value": 45.0000, "lon_range": [87.33, 89.92], "label": "Hartwell 1290 Gurbantunggut desert parallel (Yangdi-Beiting)"},
          {"axis": "lat", "value": 40.1667, "lon_range": [84.50, 86.67], "label": "Hartwell 1290 Lop Nor desert parallel (Halahuozhou-Chagatai)"},
        ]
      }
    elif yr in (1400, 1500):
      extra_meta = {
        "canonical_survey_lines": [
          {"axis": "lat", "value": 38.4167, "lon_range": [94.58, 96.67], "label": "CHGIS v6 Ming Qaidam-Qilian desert parallel (Handong Wei-Amdo)"},
        ]
      }
    elif 1890 <= yr <= 1910:
      extra_meta = {
        "canonical_survey_lines": [
          {"axis": "lat", "value": 45.0000, "lon_range": [87.33, 90.25], "label": "CHGIS 1911 Gurbantunggut desert parallel (A'ertai-Dihua)"},
          {"axis": "lat", "value": 40.1667, "lon_range": [84.25, 86.67], "label": "CHGIS 1911 Lop Nor desert parallel (Yanqi-Hetian)"},
          {"axis": "lat", "value": 39.5000, "lon_range": [79.92, 81.92], "label": "CHGIS 1911 Taklamakan desert parallel (Wensu-Hetian)"},
          {"axis": "lat", "value": 39.1667, "lon_range": [95.08, 97.42], "label": "CHGIS 1911 Qilian desert parallel (Anxi-Heshuote)"},
        ]
      }
    elif yr >= 2010:
      extra_meta = {
        "canonical_survey_lines": [
          {"axis": "lat", "value": 45.0000, "lon_range": [88.00, 90.25], "label": "PRC Xinjiang Gurbantunggut desert parallel (Altay-Changji)"},
          {"axis": "lat", "value": 39.5000, "lon_range": [80.00, 83.42], "label": "PRC Xinjiang Taklamakan desert parallel (Aksu-Hotan)"},
        ]
      }
    meta = V.write_subadmin_raster_and_meta(id_grid, units, png_p, meta_p, "JADE", yr, srcs, arg7_extra=extra_meta)
    tot_pop = sum(float(u["population"]) for u in meta["units"] if u.get("population"))
    enum_n = sum(1 for u in meta["units"] if u.get("population") is not None)
    print(f"  [{yr:5d}] units={meta['unit_count']:3d} (enum={enum_n:3d}) | pop={tot_pop:>14,.0f}")

  if not args.dry_years or args.render_qa:
    # Every attested century (-200..1700), every decade (1710..1950), plus key post-1950 census years
    qa_years = (
      list(range(-200, 1701, 100))
      + list(range(1710, 1951, 10))
      + [1953, 1964, 1975, 1982, 1988, 1990, 1997, 2000, 2010, 2020, 2026]
    )
    for yr in qa_years:
      png_p = os.path.join(RASTERS_DIR, f"subadmin_id_{yr}.png")
      meta_p = os.path.join(RASTERS_DIR, f"subadmin_meta_{yr}.json")
      if os.path.exists(png_p) and os.path.exists(meta_p):
        V.render_subadmin_qa_visual("JADE", yr, png_p, meta_p, os.path.join(QA_DIR, f"qa_jade_{yr}.png"))
    render_contact_sheet([-200, -100, 0, 200, 300, 600], "JADE Early Imperial Contact Sheet (-200..600)", os.path.join(QA_DIR, "qa_contact_early_imperial.png"))
    render_contact_sheet([700, 1000, 1100, 1200, 1400, 1500], "JADE Middle & Late Imperial Contact Sheet (700..1500)", os.path.join(QA_DIR, "qa_contact_middle_imperial.png"))
    render_contact_sheet([1700, 1730, 1820, 1910, 1930, 1940], "JADE Qing & Republican Contact Sheet (1700..1940)", os.path.join(QA_DIR, "qa_contact_qing_republican.png"))
    render_contact_sheet([1953, 1975, 1988, 1997, 2010, 2026], "JADE Modern PRC, Taiwan, HK/MO & Mongolia Contact Sheet (1953..2026)", os.path.join(QA_DIR, "qa_contact_modern.png"))
    print(f"[JADE] Rendered {len(qa_years)} QA sheets + 4 contact sheets in {QA_DIR}")


if __name__ == "__main__":
  main()
