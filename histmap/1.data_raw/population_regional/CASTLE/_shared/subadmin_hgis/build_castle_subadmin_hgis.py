"""Builds contemporaneous, historically attested sub-administrative rasters (subadmin_id_<year>.png +
subadmin_meta_<year>.json) and dual-panel QA visuals for macro-region CASTLE (-10000..2026).

Sources:
  - OpenHistoricalMap (OHM) administrative & historical relations (333+ polygons across Korea & Japan)
  - Harvard CHGIS Japan Tokugawa Historical GIS (doi:10.7910/DVN/2CVTR0: 68 kuni + Ezochi)
  - Natural Earth 10m Admin-1 (modern 47 JP prefectures, 17 ROK provinces/metro cities, 11 DPRK provinces)
  - HydroBASINS Asia Level 6 (used strictly as historical watershed dividers for reconstructed pre-modern borders)
  - Official enumerations: Hanshu (2 AD), Joseon Hogu Chongsu (1789), Tokugawa Bakufu Kunibetsu (1721-1846),
    Meiji Jinshin Koseki (1872-1873) & Cabinet Bureau of Statistics (1880-1918), Statistics Bureau of Japan
    Kokusei Chosa (1920-2025) & SSDSE-B (2012-2023), USCAR Ryukyu Censuses (1950-1970),
    Government-General of Chosen Censuses (1925-1944), KOSIS ROK Censuses (1949-2025), DPRK Censuses (1993, 2008).
"""

import io
import json
import math
import pathlib
import re
import sys
import zipfile

import matplotlib
matplotlib.use("Agg")
import matplotlib.pyplot as plt
import numpy as np
from PIL import Image
from scipy.ndimage import binary_closing, label
import shapefile
from shapely.geometry import MultiPolygon, Polygon, box, shape
from shapely.ops import unary_union
from shapely.validation import make_valid

SCRIPT_DIR = pathlib.Path(__file__).resolve().parent
CASTLE_DIR = SCRIPT_DIR.parents[1]
SHARED_ROOT = CASTLE_DIR.parent / "_shared"
SVEA_ROOT = CASTLE_DIR.parents[3]
JADE_GIS = CASTLE_DIR.parent / "JADE" / "_shared" / "_gis_cache"

sys.path.insert(0, str(SHARED_ROOT))
import viscount_subadmin_utils as V

RAW_DIR = SCRIPT_DIR / "raw_sources"
OHM_CACHE = SCRIPT_DIR / "ohm_cache"
ENUM_DIR = SCRIPT_DIR / "enumerations"
GEOREF_DIR = SCRIPT_DIR / "georef"
RASTERS_DIR = SCRIPT_DIR / "rasters"
QA_DIR = SCRIPT_DIR / "qa_visuals"

GRID_W = V.GRID_W
GRID_H = V.GRID_H

CJK_RE = re.compile(r"[\u3040-\u30FF\u3400-\u4DBF\u4E00-\u9FFF\uAC00-\uD7AF]")


def clean_latin(arg0_name):
  s = V.sanitize_latin_name(arg0_name)
  s = CJK_RE.sub("", s).strip(" -/|")
  s = re.sub(r"\s+", " ", s)
  return s


def repair(arg0_geom):
  return V.repair_polygon_geometry(arg0_geom)


def diff_clean(arg0_geom, arg1_sub):
  if arg0_geom is None:
    return None
  if arg1_sub is None:
    return repair(arg0_geom)
  try:
    res = arg0_geom.difference(arg1_sub)
  except Exception:
    res = make_valid(arg0_geom).difference(make_valid(arg1_sub))
  return repair(res)


def union_clean(arg0_list):
  valid = [repair(g) for g in arg0_list if g is not None]
  valid = [g for g in valid if g is not None and not g.is_empty]
  if not valid:
    return None
  return repair(unary_union(valid))


def load_domain_masks():
  geo_path = SVEA_ROOT / "histmap" / "1.data_raw" / "admin_modern" / "geocodes.png"
  geo = np.asarray(Image.open(geo_path).convert("RGBA"), dtype=np.uint8)
  jpn = (geo[:, :, 0] == 221) & (geo[:, :, 1] == 122) & (geo[:, :, 2] == 122)
  kor = (geo[:, :, 0] == 69) & (geo[:, :, 1] == 184) & (geo[:, :, 2] == 215)
  prk = (geo[:, :, 0] == 165) & (geo[:, :, 1] == 108) & (geo[:, :, 2] == 160)
  dm_path = CASTLE_DIR / "_shared" / "sites_korea_japan" / "config" / "castle_domain_mask.png"
  dm = np.asarray(Image.open(dm_path).convert("RGBA"), dtype=np.uint8)
  castle = (dm[:, :, 3] > 0) & ((dm[:, :, 0].astype(int) + dm[:, :, 1] + dm[:, :, 2]) > 0)
  return castle, jpn & castle, (kor | prk) & castle, kor & castle, prk & castle


class CastleDataPool:
  def __init__(self):
    self.castle_mask, self.jpn_mask, self.korea_mask, self.kor_mask, self.prk_mask = load_domain_masks()
    self.jp_adm1, self.kr_adm1, self.kp_adm1 = self._load_ne1()
    self.kuni, self.ezochi = self._load_chgis_japan()
    self.ohm = self._load_ohm()
    self.hybas_kr = self._load_hybas_korea()

    self.tokugawa_kuni = json.loads((ENUM_DIR / "jp_tokugawa_kuni_1721_1873.json").read_text(encoding="utf-8"))
    self.tokugawa_1600_1700 = json.loads((ENUM_DIR / "jp_tokugawa_kuni_1600_1700.json").read_text(encoding="utf-8"))
    self.jp_prefs = json.loads((ENUM_DIR / "jp_prefectures_1873_2025.json").read_text(encoding="utf-8"))
    self.jp_1880 = json.loads((ENUM_DIR / "jp_1880_transitional.json").read_text(encoding="utf-8"))
    self.kr_kp_enums = json.loads((ENUM_DIR / "kr_kp_enumerations_1789_2025.json").read_text(encoding="utf-8"))
    self.traced = self._load_traced_geojsons()
    self.ohm_ritsuryo_kuni = self._load_ohm_ritsuryo_kuni()

    self._build_premodern_korea_anchors()
    self._build_modern_japan_1880_geoms()

  def _load_traced_geojsons(self):
    out = {}
    for p in GEOREF_DIR.glob("traced_*.geojson"):
      gj = json.loads(p.read_text(encoding="utf-8"))
      tag = p.stem.replace("traced_", "")
      out[tag] = []
      for ft in gj.get("features", []):
        props = ft.get("properties") or {}
        g = repair(shape(ft["geometry"]))
        if g is not None and not g.is_empty:
          out[tag].append({"name": props.get("name", ""), "source": props.get("source", f"georef_{tag}"), "is_island": bool(props.get("is_island", False)), "geometry": g})
    return out

  def _load_ohm_ritsuryo_kuni(self):
    """Loads the 53 Japanese Ritsuryo kuni polygons available in Tier 1 OHM relations."""
    OHM_JP_KUNI = {
      2687314: "Yamashiro", 2687319: "Yamato", 2687320: "Kawachi", 2687321: "Izumi", 2687322: "Settsu",
      2687364: "Iga", 2687365: "Ise", 2687367: "Shima", 2687366: "Owari", 2687368: "Mikawa",
      2687369: "Totomi", 2687373: "Suruga", 2687374: "Izu", 2687382: "Kai", 2687383: "Sagami",
      2687385: "Musashi", 2687387: "Awa (Kanto)", 2687392: "Kazusa", 2687391: "Shimosa", 2687394: "Hitachi",
      2796631: "Omi",
      2687341: "Tamba", 2687342: "Tango", 2687340: "Tajima", 2687339: "Inaba",
      2687338: "Hoki", 2687337: "Izumo", 2687336: "Iwami",
      2687324: "Harima", 2687326: "Mimasaka", 2687325: "Bizen", 2687327: "Bitchu",
      2687328: "Bingo", 2687329: "Aki", 2687330: "Suo", 2687331: "Nagato",
      2687344: "Kii", 2687345: "Awaji", 2687348: "Awa (Shikoku)", 2687347: "Sanuki",
      2687349: "Iyo", 2687350: "Tosa",
      2687360: "Chikuzen", 2687357: "Chikugo", 2687359: "Buzen", 2687356: "Bungo",
      2687358: "Hizen", 2687355: "Higo", 2687354: "Hyuga", 2687353: "Osumi",
      2687352: "Satsuma", 2687361: "Iki", 2889931: "Tsushima",
    }
    out = {}
    for oid, nm in OHM_JP_KUNI.items():
      if oid in self.ohm:
        out[nm] = self.ohm[oid][1]
    return out

  def _load_ne1(self):
    ne1 = json.loads((JADE_GIS / "ne_10m_admin_1_states_provinces.geojson").read_text(encoding="utf-8"))
    jp, kr, kp = {}, {}, {}
    NORM_JP = {
      "Hokkaidō": "Hokkaido", "Tōkyō": "Tokyo", "Tokyo": "Tokyo", "Kyōto": "Kyoto",
      "Ōsaka": "Osaka", "Hyōgo": "Hyogo", "Kōchi": "Kochi", "Ōita": "Oita",
    }
    for f in ne1["features"]:
      adm = f["properties"].get("admin")
      nm = f["properties"].get("name")
      if not nm:
        continue
      g = repair(shape(f["geometry"]))
      if g is None:
        continue
      if adm == "Japan":
        jp[NORM_JP.get(nm, nm)] = g
      elif adm == "South Korea":
        kr[nm] = g
      elif adm == "North Korea":
        kp[nm] = g
    # Natural Earth places Amami Islands (27.04..28.5 N, >=128.2 E) inside Okinawa instead of Kagoshima.
    # Split Amami cleanly out of jp["Okinawa"] into jp["Kagoshima"] (and cache self.amami_geom for pre-1609 Ryukyu).
    self.amami_geom = None
    if "Okinawa" in jp and "Kagoshima" in jp:
      ok_parts = list(jp["Okinawa"].geoms) if hasattr(jp["Okinawa"], "geoms") else [jp["Okinawa"]]
      is_amami = lambda p: p.centroid.y >= 27.15 or (p.centroid.y >= 27.0 and p.centroid.x >= 128.2)
      amami_parts = [p for p in ok_parts if is_amami(p)]
      oki_only = [p for p in ok_parts if not is_amami(p)]
      if amami_parts and oki_only:
        self.amami_geom = union_clean(amami_parts)
        jp["Okinawa"] = union_clean(oki_only)
        jp["Kagoshima"] = union_clean([jp["Kagoshima"], self.amami_geom])
    return jp, kr, kp

  def _load_chgis_japan(self):
    zp_kuni = RAW_DIR / "harvard_japan_hgis" / "2CVTR0_jp_toku_kuni_pgn.ZIP"
    kuni = {}
    SPELL = {
      "Shimoosa": "Shimosa", "Koozuke": "Kozuke", "Tootoomi": "Totomi",
      "Etchizen": "Echizen", "Oomi": "Omi", "Bitchuu": "Bitchu",
      "Suoo": "Suo", "Hyuuga": "Hyuga", "Oosumi": "Osumi",
    }
    with zipfile.ZipFile(zp_kuni) as zf:
      sf = shapefile.Reader(
        shp=io.BytesIO(zf.read("jp_toku_kuni_pgn.shp")),
        dbf=io.BytesIO(zf.read("jp_toku_kuni_pgn.dbf")),
        encoding="utf-8",
      )
      for sr in sf.iterShapeRecords():
        pref = sr.record[1].strip()
        cir = sr.record[2].strip()
        if pref == "Matsumae":
          continue
        nm = SPELL.get(pref, pref)
        if nm == "Awa":
          nm = "Awa (Kanto)" if cir == "Tookaidoo" else "Awa (Shikoku)"
        g = repair(shape(sr.shape.__geo_interface__))
        if g is not None:
          kuni[nm] = union_clean([kuni[nm], g]) if nm in kuni else g

    zp_doo = RAW_DIR / "harvard_japan_hgis" / "2CVTR0_jp_toku_doo_pgn.ZIP"
    ezochi = None
    with zipfile.ZipFile(zp_doo) as zf:
      sf = shapefile.Reader(
        shp=io.BytesIO(zf.read("jp_toku_doo_pgn.shp")),
        dbf=io.BytesIO(zf.read("jp_toku_doo_pgn.dbf")),
        encoding="utf-8",
      )
      for sr in sf.iterShapeRecords():
        if sr.record[0].strip() == "ezochi":
          ezochi = repair(shape(sr.shape.__geo_interface__))
    return kuni, ezochi

  def _load_ohm(self):
    by_id = {}
    for fn in ["ohm_castle_polygons.geojson", "samhan_daifang.geojson"]:
      p = OHM_CACHE / fn
      if not p.exists():
        continue
      gj = json.loads(p.read_text(encoding="utf-8"))
      for f in gj["features"]:
        g = repair(shape(f["geometry"]))
        if g is not None:
          by_id[int(f["properties"]["ohm_id"])] = (f["properties"], g)
    return by_id

  def _load_hybas_korea(self):
    basins = []
    with zipfile.ZipFile(JADE_GIS / "hybas_as_lev06_v1c.zip") as zf:
      sn = [n for n in zf.namelist() if n.endswith(".shp")][0]
      sf = shapefile.Reader(shp=io.BytesIO(zf.read(sn)), dbf=io.BytesIO(zf.read(sn[:-4] + ".dbf")))
      for sr in sf.iterShapeRecords():
        bb = sr.shape.bbox
        if bb[2] >= 124.0 and bb[0] <= 131.5 and bb[3] >= 33.0 and bb[1] <= 43.2:
          g = repair(shape(sr.shape.__geo_interface__))
          if g is not None:
            rp = g.representative_point()
            basins.append((sr.record[0], float(rp.x), float(rp.y), g))
    return basins

  def _build_premodern_korea_anchors(self):
    """Builds exact pre-1945 Korean provincial polygons from OHM historical layers + HydroBASINS dividers."""
    o = self.ohm
    self.jeolla_hist = o[2958613][1]
    self.gyeongsang_hist = o[2949322][1]
    self.hamgyong_hist = o[2958432][1]
    self.north_hamgyong_1896 = o[2958418][1]
    self.south_hamgyong_1896 = o[2958446][1]
    self.north_chungcheong_hist = o[2958620][1]
    self.south_chungcheong_hist = diff_clean(o[2861709][1], self.jeolla_hist)
    self.chungcheong_hist = union_clean([self.north_chungcheong_hist, self.south_chungcheong_hist])
    self.north_jeolla_1896 = o[2893608][1]
    self.south_jeolla_1896 = o[2893609][1]  # includes Jeju until 1946
    self.north_gyeongsang_1896 = o[2949324][1]
    self.south_gyeongsang_1896 = o[2949326][1]

    self.gangwon_hist = diff_clean(
      union_clean([o[2949327][1], o[2912377][1]]),
      union_clean([self.hamgyong_hist, self.gyeongsang_hist]),
    )
    self.hwanghae_hist = diff_clean(
      union_clean([o[2911927][1], o[2912426][1]]),
      union_clean([o[2911932][1], self.gangwon_hist]),
    )
    self.hanseong_bu = o[2735298][1].buffer(0.055)
    self.gyeonggi_hist = diff_clean(
      union_clean([o[2888598][1], o[2911932][1], self.hanseong_bu]),
      union_clean([self.gangwon_hist, self.chungcheong_hist, self.hwanghae_hist]),
    )
    pyongan_all = union_clean([o[2912617][1], o[2912618][1], o[2912566][1], o[2912434][1], o[2912427][1], o[2912563][1]])
    self.pyongan_hist = diff_clean(
      pyongan_all,
      union_clean([self.hamgyong_hist, self.hwanghae_hist, self.gangwon_hist]),
    )

    # Reconstruct 1896-1948 North Pyongan vs South Pyongan using Chongchon/Amnok vs Taedong watersheds
    amnok_chongchon = union_clean([g for _id, x, y, g in self.hybas_kr if y >= 39.85 or (y >= 39.5 and x <= 126.2)])
    n_pyongan_part = diff_clean(
      union_clean([o[2912617][1], o[2912618][1].intersection(amnok_chongchon) if amnok_chongchon else o[2912618][1]]),
      union_clean([self.hamgyong_hist, self.hwanghae_hist]),
    )
    self.north_pyongan_1896 = union_clean([o[2912617][1], diff_clean(n_pyongan_part, o[2912434][1])])
    self.south_pyongan_1896 = diff_clean(self.pyongan_hist, self.north_pyongan_1896)

    self.korea_full_union = union_clean([
      self.gyeonggi_hist, self.chungcheong_hist, self.jeolla_hist, self.gyeongsang_hist,
      self.gangwon_hist, self.hwanghae_hist, self.pyongan_hist, self.hamgyong_hist,
    ])

  def _build_modern_japan_1880_geoms(self):
    """Dissolves 47 prefectures back to exact 1880-01-01 Meiji transitional boundaries."""
    jp = self.jp_adm1
    self.jp_1880_groups = {
      "開拓使": ("Hokkaido (Kaitakushi)", jp["Hokkaido"], True),
      "青森県": ("Aomori Prefecture", jp["Aomori"], False),
      "岩手県/盛岡県": ("Iwate Prefecture", jp["Iwate"], False),
      "宮城県/仙台県": ("Miyagi Prefecture", jp["Miyagi"], False),
      "秋田県": ("Akita Prefecture", jp["Akita"], False),
      "山形県": ("Yamagata Prefecture", jp["Yamagata"], False),
      "福島県": ("Fukushima Prefecture", jp["Fukushima"], False),
      "茨城県": ("Ibaraki Prefecture", jp["Ibaraki"], False),
      "栃木県": ("Tochigi Prefecture", jp["Tochigi"], False),
      "群馬県": ("Gunma Prefecture", jp["Gunma"], False),
      "埼玉県": ("Saitama Prefecture", jp["Saitama"], False),
      "千葉県": ("Chiba Prefecture", jp["Chiba"], False),
      "東京府": ("Tokyo-fu", jp["Tokyo"], False),
      "神奈川県": ("Kanagawa Prefecture", jp["Kanagawa"], False),
      "新潟県": ("Niigata Prefecture", jp["Niigata"], False),
      "石川県/金沢県": ("Ishikawa Prefecture (incl. Toyama & Fukui)", union_clean([jp["Ishikawa"], jp["Toyama"], jp["Fukui"]]), False),
      "山梨県": ("Yamanashi Prefecture", jp["Yamanashi"], False),
      "長野県": ("Nagano Prefecture", jp["Nagano"], False),
      "岐阜県": ("Gifu Prefecture", jp["Gifu"], False),
      "静岡県": ("Shizuoka Prefecture", jp["Shizuoka"], False),
      "愛知県": ("Aichi Prefecture", jp["Aichi"], False),
      "三重県/安濃津県": ("Mie Prefecture", jp["Mie"], False),
      "滋賀県/大津県": ("Shiga Prefecture", jp["Shiga"], False),
      "京都府": ("Kyoto-fu", jp["Kyoto"], False),
      "大阪府": ("Osaka-fu (incl. Nara & Sakai)", union_clean([jp["Osaka"], jp["Nara"]]), False),
      "兵庫県": ("Hyogo Prefecture", jp["Hyogo"], False),
      "和歌山県": ("Wakayama Prefecture", jp["Wakayama"], False),
      "島根県": ("Shimane Prefecture (incl. Tottori)", union_clean([jp["Shimane"], jp["Tottori"]]), False),
      "岡山県": ("Okayama Prefecture", jp["Okayama"], False),
      "広島県": ("Hiroshima Prefecture", jp["Hiroshima"], False),
      "山口県": ("Yamaguchi Prefecture", jp["Yamaguchi"], False),
      "高知県": ("Kochi Prefecture (incl. Tokushima)", union_clean([jp["Kochi"], jp["Tokushima"]]), False),
      "愛媛県": ("Ehime Prefecture (incl. Kagawa)", union_clean([jp["Ehime"], jp["Kagawa"]]), False),
      "福岡県": ("Fukuoka Prefecture", jp["Fukuoka"], False),
      "長崎県": ("Nagasaki Prefecture (incl. Saga)", union_clean([jp["Nagasaki"], jp["Saga"]]), False),
      "熊本県/白川県": ("Kumamoto Prefecture", jp["Kumamoto"], False),
      "大分県": ("Oita Prefecture", jp["Oita"], False),
      "鹿児島県": ("Kagoshima Prefecture (incl. Miyazaki)", union_clean([jp["Kagoshima"], jp["Miyazaki"]]), False),
      "沖縄県/琉球藩": ("Okinawa Prefecture", jp["Okinawa"], True),
    }
    # Split NE1 (Osaka + Nara) cleanly into Osaka-fu (northern Settsu) vs Sakai-ken (Kawachi + Izumi + Yamato/Nara)
    # Clipping inside NE1 Osaka+Nara prevents CHGIS/NE1 tripoint slivers along Kii (Mie/Wakayama) and Awaji borders.
    osaka_nara = union_clean([jp["Osaka"], jp["Nara"]])
    settsu_clip = repair(jp["Osaka"].intersection(self.kuni["Settsu"].buffer(0.015)))
    if settsu_clip is not None and hasattr(settsu_clip, "geoms"):
      settsu_clip = max(settsu_clip.geoms, key=lambda g: g.area)
    sakai_clean = diff_clean(osaka_nara, settsu_clip) if (settsu_clip is not None and not settsu_clip.is_empty) else None
    if sakai_clean is not None and settsu_clip is not None and not settsu_clip.is_empty:
      self.jp_1880_groups["大阪府"] = ("Osaka-fu", settsu_clip, False)
      self.jp_1880_groups["堺県"] = ("Sakai Prefecture (Kawachi-Izumi-Yamato)", sakai_clean, False)

  def _interp_series(self, arg0_dict, arg1_year):
    """Linearly interpolates integer population from {year_str: val} dict; returns (val, src_year)."""
    if not arg0_dict:
      return None, arg1_year
    pts = sorted((int(k), float(v)) for k, v in arg0_dict.items() if v is not None)
    if not pts:
      return None, arg1_year
    for y, v in pts:
      if y == arg1_year:
        return int(round(v)), y
    if arg1_year < pts[0][0]:
      return None, arg1_year
    if arg1_year > pts[-1][0]:
      # Allow gentle 1-year extrapolation ONLY for 2026 from 2020..2025
      if arg1_year == 2026 and len(pts) >= 2 and pts[-1][0] >= 2020:
        y0, v0 = pts[-2]
        y1, v1 = pts[-1]
        r = (v1 / max(1.0, v0)) ** (1.0 / max(1, y1 - y0))
        return int(round(v1 * r)), 2025
      return None, arg1_year
    for i in range(len(pts) - 1):
      y0, v0 = pts[i]
      y1, v1 = pts[i + 1]
      if y0 <= arg1_year <= y1:
        t = (arg1_year - y0) / float(y1 - y0)
        return int(round(v0 * (1.0 - t) + v1 * t)), (y0 if t < 0.5 else y1)
    return None, arg1_year

  def get_japan_units(self, arg0_year):
    y = int(arg0_year)
    units = []
    sources = []

    if y <= 100:
      return [], []

    if y in (200, 300):
      # Wei Zhi / Yayoi period: only OHM Tsushima & Ikikoku + Ryukyu islands are sub-administratively mapped;
      # mainland Wa confederacies lack contemporaneous mapped sub-admin polygons (left uid=0 with explicit skip note).
      if 2805382 in self.ohm:
        units.append({"code": "JP_TSUSHIMA", "name": "Tsushima State (Wei Zhi)", "geometry": self.ohm[2805382][1], "population": None, "source": f"ohm_weizhi_{y}", "source_year": y, "border_source": "primary_hgis", "is_island": True})
      if 2805383 in self.ohm:
        units.append({"code": "JP_IKI", "name": "Ikikoku (Wei Zhi)", "geometry": self.ohm[2805383][1], "population": None, "source": f"ohm_weizhi_{y}", "source_year": y, "border_source": "primary_hgis", "is_island": True})
      ryu_pre = union_clean([self.jp_adm1["Okinawa"], self.amami_geom]) if self.amami_geom else self.jp_adm1["Okinawa"]
      units.append({"code": "JP_RYUKYU", "name": "Ryukyu Shellmound Arc", "geometry": ryu_pre, "population": None, "source": "ryukyu_archipelago", "source_year": y, "border_source": "border_pool_reconstructed", "is_island": True})
      return units, ["ohm_weizhi_tsushima_iki", "pre_state_mainland_wa_unadministered"]

    if 400 <= y <= 600:
      # Kofun period: Tier 2 Wikimedia SVG Yamato Kingship vs Emishi (northern Honshu) & Kumaso/Hayato (southern Kyushu) + Ryukyu
      yamato_feats = self.traced.get("jp_yamato_svg", [])
      jp_mainland = union_clean([g for k, g in self.jp_adm1.items() if k not in ("Hokkaido", "Okinawa")])
      if self.amami_geom is not None and jp_mainland is not None:
        jp_mainland = diff_clean(jp_mainland, self.amami_geom)
      yamato_raw = union_clean([ft["geometry"] for ft in yamato_feats])
      yamato_g = repair(yamato_raw.intersection(jp_mainland)) if (yamato_raw is not None and jp_mainland is not None) else yamato_raw
      rem_main = diff_clean(jp_mainland, yamato_g)
      emishi_parts, hayato_parts, inner_parts = [], [], []
      if rem_main is not None and not rem_main.is_empty:
        emishi_zone = box(138.85, 36.25, 146.0, 42.0)
        hayato_zone = box(128.0, 29.8, 132.5, 33.0)
        emishi_cand = repair(rem_main.intersection(emishi_zone))
        hayato_cand = repair(rem_main.intersection(hayato_zone))
        if emishi_cand is not None and not emishi_cand.is_empty:
          for gp in (list(emishi_cand.geoms) if hasattr(emishi_cand, "geoms") else [emishi_cand]):
            if not gp.is_empty and gp.area >= 0.02:
              emishi_parts.append(gp)
        if hayato_cand is not None and not hayato_cand.is_empty:
          for gp in (list(hayato_cand.geoms) if hasattr(hayato_cand, "geoms") else [hayato_cand]):
            if not gp.is_empty and gp.area >= 0.01:
              hayato_parts.append(gp)
        taken_rem = union_clean(emishi_parts + hayato_parts)
        leftover = diff_clean(rem_main, taken_rem) if taken_rem is not None else rem_main
        if leftover is not None and not leftover.is_empty:
          inner_parts.append(leftover)
      if inner_parts:
        yamato_g = union_clean([yamato_g] + inner_parts)
      if yamato_g is not None and not yamato_g.is_empty:
        units.append({"code": "JP_YAMATO_KINGSHIP", "name": "Yamato Kingship", "geometry": yamato_g, "population": None, "source": "svg_yamato_kingship_kofun", "source_year": y, "border_source": "primary_hgis", "is_island": False})
      emishi_g = union_clean(emishi_parts)
      if emishi_g is not None and not emishi_g.is_empty:
        units.append({"code": "JP_EMISHI_KOFUN", "name": "Emishi Polities (Northern Honshu)", "geometry": emishi_g, "population": None, "source": "svg_yamato_kingship_kofun", "source_year": y, "border_source": "primary_hgis", "is_island": False, "is_recognised_tribal_polity": True})
      hayato_g = union_clean(hayato_parts)
      if hayato_g is not None and not hayato_g.is_empty:
        units.append({"code": "JP_KUMASO_HAYATO", "name": "Kumaso-Hayato Polities (Southern Kyushu)", "geometry": hayato_g, "population": None, "source": "svg_yamato_kingship_kofun", "source_year": y, "border_source": "primary_hgis", "is_island": False, "is_recognised_tribal_polity": True})
      ryu_pre = union_clean([self.jp_adm1["Okinawa"], self.amami_geom]) if self.amami_geom else self.jp_adm1["Okinawa"]
      units.append({"code": "JP_RYUKYU", "name": "Ryukyu Shellmound Arc", "geometry": ryu_pre, "population": None, "source": "ryukyu_archipelago", "source_year": y, "border_source": "border_pool_reconstructed", "is_island": True})
      return units, ["svg_yamato_kingship_kofun"]

    if 700 <= y <= 1870:
      # Ritsuryo (700-1500: Tier 1 OHM 53 kuni + Tier 2 SVG 15 kuni + Tier 3 Emishi 7c/8c) vs Edo Tokugawa (1600-1870: Harvard CHGIS 1828)
      NORM_SVG = {
        "Bitchū": "Bitchu", "Hyūga": "Hyuga", "Hōki": "Hoki", "Shimōsa": "Shimosa",
        "Suō": "Suo", "Tōtōmi": "Totomi", "Ōmi": "Omi", "Ōsumi": "Osumi",
      }
      if y <= 1500:
        k_geoms = dict(self.ohm_ritsuryo_kuni)
        k_src_map = {nm: "ohm_ritsuryo_kuni" for nm in k_geoms.keys()}
        ohm_union = union_clean(list(k_geoms.values()))
        for ft in self.traced.get("jp_provinces_svg", []):
          nm = NORM_SVG.get(ft["name"], ft["name"])
          if nm == "Ezo" or nm in k_geoms:
            continue
          svg_g = diff_clean(ft["geometry"], ohm_union) if nm != "Oki" else ft["geometry"]
          if svg_g is not None and not svg_g.is_empty:
            k_geoms[nm] = svg_g
            k_src_map[nm] = "svg_provinces_of_japan_ritsuryo"
      else:
        k_geoms = dict(self.kuni)
        k_src_map = {nm: "chgis_tokugawa_kuni_1828" for nm in k_geoms.keys()}

      merged_into = {}
      if y == 700:
        merged_into = {
          "Dewa": "Echigo", "Noto": "Echizen", "Kaga": "Echizen",
          "Awa (Kanto)": "Kazusa", "Mimasaka": "Bizen", "Osumi": "Hyuga",
          "Tango": "Tamba", "Izumi": "Kawachi",
        }
      elif y == 800:
        merged_into = {"Kaga": "Echizen"}
      for src_k, dst_k in merged_into.items():
        if src_k in k_geoms and dst_k in k_geoms:
          k_geoms[dst_k] = union_clean([k_geoms[dst_k], k_geoms[src_k]])
          del k_geoms[src_k]

      # Progressive Asuka/Nara-Heian Yamato-Emishi northern Tohoku frontier (700..800 AD)
      emishi_tag = "jp_emishi_7c" if y == 700 else ("jp_emishi_8c" if y == 800 else None)
      if emishi_tag and emishi_tag in self.traced:
        emishi_clip = next((ft["geometry"] for ft in self.traced[emishi_tag] if "Emishi" in ft["name"]), None)
        if emishi_clip is not None:
          tohoku_pool = [k_geoms[k] for k in ("Mutsu", "Dewa", "Echigo") if k in k_geoms]
          emishi_geom = repair(union_clean(tohoku_pool).intersection(emishi_clip)) if tohoku_pool else None
          for k_sub in ("Mutsu", "Dewa", "Echigo"):
            if k_sub in k_geoms:
              k_geoms[k_sub] = diff_clean(k_geoms[k_sub], emishi_clip)
          if emishi_geom is not None and not emishi_geom.is_empty:
            units.append({
              "code": "JP_EMISHI",
              "name": "Emishi Polities (Northern Tohoku)",
              "geometry": emishi_geom,
              "population": None,
              "source": f"harbinger_{emishi_tag}",
              "source_year": y,
              "border_source": "primary_hgis",
              "is_island": False,
              "is_recognised_tribal_polity": True,
            })

      ISLAND_KUNI = {"Iki", "Tsushima", "Awaji", "Sado", "Oki"}
      for nm in sorted(k_geoms.keys()):
        g = k_geoms[nm]
        if g is None or g.is_empty:
          continue
        pop, sy = None, y
        src = k_src_map.get(nm, "ohm_ritsuryo_kuni")
        if y in (1600, 1700):
          rec16 = self.tokugawa_1600_1700.get(nm, {})
          if str(y) in rec16:
            pop = rec16[str(y)]
            sy = y
            src = "taiko_kenchi_1598_kito_calibrated" if y == 1600 else "genroku_gocho_1697_kito_calibrated"
        elif 1720 <= y <= 1850:
          rec = self.tokugawa_kuni.get(nm, {})
          # Restrict Tokugawa interpolation strictly to 1721..1846
          rec_edo = {k: v for k, v in rec.items() if int(k) <= 1846}
          if y == 1720 and "1721" in rec_edo:
            pop, sy = rec_edo["1721"], 1721
          elif y == 1850 and "1846" in rec_edo:
            pop, sy = rec_edo["1846"], 1846
          else:
            pop, sy = self._interp_series(rec_edo, y)
          src = f"tokugawa_bakufu_kunibetsu_{sy}"
        elif y == 1860:
          rec = self.tokugawa_kuni.get(nm, {})
          rec_bridge = {k: v for k, v in rec.items() if k in ("1846", "1872")}
          pop, sy = self._interp_series(rec_bridge, 1860)
          if pop is not None:
            src = "tokugawa_meiji_kuni_bridge_1846_1872"
        elif y == 1870:
          rec = self.tokugawa_kuni.get(nm, {})
          if "1872" in rec:
            pop, sy = rec["1872"], 1872
            src = "meiji_jinshin_koseki_1872"
        units.append({
          "code": f"JP_KUNI_{nm.upper().replace(' ', '_').replace('(', '').replace(')', '')}",
          "name": f"{nm} Province",
          "geometry": g,
          "population": pop,
          "source": src,
          "source_year": sy,
          "border_source": "primary_hgis",
          "is_island": nm in ISLAND_KUNI,
        })

      # Hokkaido: pre-1590 unadministered (uid=0); 1600-1790 attested Matsumae Domain on Oshima Peninsula (northern Ezo uid=0); 1800-1860 Bakufu Ezo Magistracy; 1870 Kaitakushi
      if y >= 1600:
        ezo_pop, ezo_sy = None, y
        ezo_src = "chgis_matsumae_wajinchi" if y <= 1790 else "chgis_ezo_magistracy"
        if y in (1600, 1700):
          ezo_pop = self.tokugawa_1600_1700.get("Ezochi", {}).get(str(y))
          ezo_sy = y
          ezo_src = "tokugawa_matsumae_1600_1700"
        elif 1720 <= y <= 1850:
          rec_e = {k: v for k, v in self.tokugawa_kuni.get("Ezochi", {}).items() if int(k) <= 1846}
          if y == 1720 and "1721" in rec_e:
            ezo_pop, ezo_sy = rec_e["1721"], 1721
          elif y == 1850 and "1846" in rec_e:
            ezo_pop, ezo_sy = rec_e["1846"], 1846
          else:
            ezo_pop, ezo_sy = self._interp_series(rec_e, y)
          ezo_src = f"tokugawa_matsumae_ezo_{ezo_sy}"
        elif y == 1860:
          rec_e = {k: v for k, v in self.tokugawa_kuni.get("Ezochi", {}).items() if k in ("1846", "1872")}
          ezo_pop, ezo_sy = self._interp_series(rec_e, 1860)
          if ezo_pop is not None:
            ezo_src = "matsumae_kaitakushi_bridge_1846_1872"
        elif y == 1870:
          ezo_pop, ezo_sy = self.tokugawa_kuni.get("Ezochi", {}).get("1872"), 1872
          ezo_src = "meiji_kaitakushi_1872"
        if y <= 1790:
          wajinchi_poly = Polygon([(139.0, 41.30), (141.35, 41.30), (141.35, 42.18), (140.45, 42.08), (139.85, 42.18), (139.0, 42.18)])
          ezo_g = repair(self.ezochi.intersection(wajinchi_poly))
          units.append({
            "code": "JP_MATSUMAE",
            "name": "Matsumae Domain (Oshima)",
            "geometry": ezo_g,
            "population": ezo_pop,
            "source": ezo_src,
            "source_year": ezo_sy,
            "border_source": "primary_hgis",
            "is_island": True,
          })
        else:
          units.append({
            "code": "JP_EZOCHI",
            "name": "Hokkaido (Kaitakushi)" if y == 1870 else "Ezo Magistracy (Bakufu)",
            "geometry": self.ezochi,
            "population": ezo_pop,
            "source": ezo_src,
            "source_year": ezo_sy,
            "border_source": "primary_hgis",
            "is_island": True,
          })

      # Ryukyu (canonical single Ryukyu unit across all centuries; pre-1609 includes Amami; 1610-1878 Okinawa + Sakishima only)
      ryu_base = self.ohm[2890079][1] if (y >= 1500 and 2890079 in self.ohm) else self.jp_adm1["Okinawa"]
      if y <= 1600:
        ryu_g = union_clean([ryu_base, self.amami_geom]) if self.amami_geom else ryu_base
      else:
        # 1610-1878: strictly Okinawa + Sakishima (Miyako & Yaeyama); Amami goes to Satsuma Province
        is_amami = lambda p: p.centroid.y >= 27.15 or (p.centroid.y >= 27.0 and p.centroid.x >= 128.2)
        ryu_parts = [p for p in (ryu_base.geoms if hasattr(ryu_base, "geoms") else [ryu_base]) if not is_amami(p)]
        ryu_g = union_clean(ryu_parts) if ryu_parts else self.jp_adm1["Okinawa"]
      ryu_pop, ryu_sy = None, y
      ryu_src = "ohm_ryukyu" if y >= 1500 else "ryukyu_archipelago"
      if y in (1600, 1700):
        ryu_pop = self.tokugawa_1600_1700.get("Ryukyu", {}).get(str(y))
        ryu_sy = 1699 if y == 1700 else 1600
        ryu_src = f"satsuma_ryukyu_survey_{ryu_sy}"
      elif 1720 <= y <= 1850:
        rec_r = {k: v for k, v in self.tokugawa_kuni.get("Ryukyu", {}).items() if int(k) <= 1852}
        if y == 1720 and "1721" in rec_r:
          ryu_pop, ryu_sy = rec_r["1721"], 1721
        else:
          ryu_pop, ryu_sy = self._interp_series(rec_r, y)
        if ryu_pop is not None:
          ryu_src = f"satsuma_honryukyu_survey_{ryu_sy}"
      elif y == 1860:
        rec_r = {k: v for k, v in self.tokugawa_kuni.get("Ryukyu", {}).items() if k in ("1852", "1872")}
        ryu_pop, ryu_sy = self._interp_series(rec_r, 1860)
        if ryu_pop is not None:
          ryu_src = "ryukyu_meiji_bridge_1852_1872"
      elif y == 1870:
        ryu_pop, ryu_sy = self.tokugawa_kuni.get("Ryukyu", {}).get("1872"), 1872
        ryu_src = "meiji_ryukyu_1872"
      units.append({
        "code": "JP_RYUKYU",
        "name": "Ryukyu Kingdom" if y >= 1430 else "Ryukyu Islands",
        "geometry": ryu_g,
        "population": ryu_pop,
        "source": ryu_src,
        "source_year": ryu_sy,
        "border_source": "primary_hgis",
        "is_island": True,
      })
      sources = ["ohm_ritsuryo_kuni", "svg_provinces_of_japan_ritsuryo"] if y <= 1500 else ["harvard_chgis_tokugawa_kuni_1828"]
      if y in (700, 800):
        sources.append(f"harbinger_jp_emishi_{7 if y == 700 else 8}c")
      if y >= 1500:
        sources.append("ohm_ryukyu")
      if y in (1600, 1700):
        sources.append("taiko_kenchi_genroku_kokudaka_kito_calibrated")
      elif 1720 <= y <= 1850:
        sources.append("tokugawa_bakufu_kunibetsu_1721_1846")
      elif y == 1860:
        sources.extend(["tokugawa_bakufu_kunibetsu_1846", "meiji_jinshin_koseki_1872"])
      elif y == 1870:
        sources.append("meiji_jinshin_koseki_1872")
      return units, sources

    if y == 1880:
      # Transitional 1880 Meiji prefectures
      for ja_key, (en_nm, geom, isl) in sorted(self.jp_1880_groups.items()):
        pop = self.jp_1880.get(ja_key)
        # Note: if Sakai-ken was split out of Osaka-fu, lookup 堺県 in jp_1880
        units.append({
          "code": f"JP_1880_{clean_latin(en_nm).upper().replace(' ', '_')[:20]}",
          "name": clean_latin(en_nm),
          "geometry": geom,
          "population": pop,
          "source": "meiji_cabinet_stats_1880",
          "source_year": 1880,
          "border_source": "border_pool_reconstructed",
          "is_island": isl,
        })
      return units, ["meiji_cabinet_stats_1880", "ne_10m_admin1_meiji_dissolved"]

    # 1890..2026: All 47 Japanese prefectures
    for pnm in sorted(self.jp_adm1.keys()):
      rec = self.jp_prefs.get(pnm, {})
      if y < 1945:
        rec_sub = {k: v for k, v in rec.items() if int(k) <= 1944}
      else:
        rec_sub = {k: v for k, v in rec.items() if int(k) >= 1945}
      pop, sy = self._interp_series(rec_sub, y)
      if pnm == "Okinawa" and 1945 <= y <= 1949:
        pop, sy = None, y
      src = "uscar_ryukyu_census" if (pnm == "Okinawa" and 1950 <= y <= 1971) else (
        "japan_stat_bureau_ssdse_b" if (2012 <= y <= 2023 and y not in (2015, 2020)) else (
          f"japan_stat_bureau_{sy}" if y >= 1920 else f"meiji_cabinet_stats_{sy}"
        )
      )
      units.append({
        "code": f"JP_PREF_{pnm.upper()}",
        "name": f"{pnm} Prefecture" if pnm not in ("Hokkaido", "Tokyo", "Osaka", "Kyoto") else (
          "Hokkaido" if pnm == "Hokkaido" else (
            f"{pnm}-fu" if (y < 1943 and pnm == "Tokyo") or pnm in ("Osaka", "Kyoto") else "Tokyo Metropolis"
          )
        ),
        "geometry": self.jp_adm1[pnm],
        "population": pop,
        "source": src,
        "source_year": sy,
        "border_source": "primary_hgis",
        "is_island": pnm in ("Hokkaido", "Okinawa"),
        "historically_invariant_border": False,
      })
    srcs = ["japan_statistics_bureau_1920_2025"] if y >= 1920 else ["meiji_cabinet_statistics_1884_1918"]
    if y >= 2012:
      srcs.append("japan_ssdse_b_2026")
    return units, srcs

  def _kr_watershed_partition(self, arg0_zone_specs, arg1_clip_poly=None):
    """Partitions Korea (or a clipped sub-polygon) using HydroBASINS watersheds so zero straight cuts occur."""
    out = {}
    for zcode, zname, pred in arg0_zone_specs:
      gs = [g for _bid, x, y, g in self.hybas_kr if pred(x, y)]
      ug = union_clean(gs)
      if ug is not None:
        if arg1_clip_poly is not None:
          ug = repair(ug.intersection(arg1_clip_poly))
        if ug is not None and not ug.is_empty:
          out[zcode] = (zname, ug)
    return out

  def get_korea_units(self, arg0_year):
    y = int(arg0_year)
    o = self.ohm
    units = []
    sources = []

    if y == -100:
      for ft in self.traced.get("kr_4cmd", []):
        g = repair(ft["geometry"].intersection(self.korea_full_union))
        if g and not g.is_empty:
          units.append({
            "code": f"KR_M100_{ft['name'].upper().replace(' ', '_').replace('(', '').replace(')', '')}",
            "name": ft["name"], "geometry": g, "population": None,
            "source": ft["source"], "source_year": -100, "border_source": "primary_hgis",
            "is_island": ft["is_island"],
          })
      return units, ["harbinger_four_commanderies_of_han", "han_four_commanderies_samhan"]

    if y in (0, 100):
      for ft in self.traced.get("kr_001", []):
        g = repair(ft["geometry"].intersection(self.korea_full_union))
        if g and not g.is_empty:
          is_lelang = (ft["name"] == "Lelang Commandery")
          pop_val = 406748 if (y == 0 and is_lelang) else None
          src_val = "hanshu_dili_2ad" if (y == 0 and is_lelang) else ft["source"]
          sy_val = 2 if (y == 0 and is_lelang) else y
          units.append({
            "code": f"KR_{y}_{ft['name'].upper().replace(' ', '_').replace('(', '').replace(')', '')}",
            "name": ft["name"], "geometry": g, "population": pop_val,
            "source": src_val, "source_year": sy_val, "border_source": "primary_hgis",
            "is_island": ft["is_island"],
          })
      return units, ["harbinger_history_of_korea_001", "hanshu_dili_2ad"]

    if y in (200, 300):
      tag = "kr_204" if y == 200 else "kr_300"
      for ft in self.traced.get(tag, []):
        g = repair(ft["geometry"].intersection(self.korea_full_union))
        if g and not g.is_empty:
          units.append({
            "code": f"KR_{y}_{ft['name'].upper().replace(' ', '_').replace('(', '').replace(')', '')}",
            "name": ft["name"], "geometry": g, "population": None,
            "source": ft["source"], "source_year": y, "border_source": "primary_hgis",
            "is_island": ft["is_island"],
          })
      return units, [f"harbinger_history_of_korea_{204 if y == 200 else 300}"]

    if y in (400, 500, 600):
      tag = "kr_375_svg" if y == 400 else ("kr_500_svg" if y == 500 else "kr_576_svg")
      for ft in self.traced.get(tag, []):
        g = repair(ft["geometry"].intersection(self.korea_full_union))
        if g and not g.is_empty:
          units.append({
            "code": f"KR_{y}_{ft['name'].upper().replace(' ', '_').replace('(', '').replace(')', '')}",
            "name": ft["name"], "geometry": g, "population": None,
            "source": ft["source"], "source_year": y, "border_source": "primary_hgis",
            "is_island": ft["is_island"],
          })
      return units, [f"svg_korea_{375 if y == 400 else (500 if y == 500 else 576)}ce"]

    if y in (700, 800):
      for ft in self.traced.get("kr_9ju", []):
        g = repair(ft["geometry"].intersection(self.korea_full_union))
        if g and not g.is_empty:
          units.append({
            "code": f"KR_{y}_{ft['name'].upper().replace(' ', '_').replace('(', '').replace(')', '')}",
            "name": ft["name"], "geometry": g, "population": None,
            "source": ft["source"], "source_year": y, "border_source": "primary_hgis",
            "is_island": ft["is_island"],
          })
      return units, ["harbinger_unified_silla_9ju_balhae"]

    if y == 900:
      # Later Three Kingdoms (OHM Later Baekje + Later Goguryeo/Taebong + Yeongnam Silla + Balhae + Tamna + Usanguk)
      tamna, usanguk = o[2859641][1], o[2879780][1]
      isl_excl = union_clean([tamna, usanguk])
      l_baekje = diff_clean(repair(o[2861534][1].intersection(self.korea_full_union)), isl_excl)
      l_gog = diff_clean(repair((o[2861506][1] if 2861506 in o else o[2861505][1]).intersection(self.korea_full_union)), isl_excl)
      taken = [tamna, usanguk, l_baekje, l_gog]
      units.append({"code": "KR_TAMNA", "name": "Tamna (Jeju)", "geometry": tamna, "population": None, "source": "ohm_tamna", "source_year": 900, "border_source": "primary_hgis", "is_island": True})
      units.append({"code": "KR_USANGUK", "name": "Usanguk (Ulleungdo)", "geometry": usanguk, "population": None, "source": "ohm_usanguk", "source_year": 900, "border_source": "primary_hgis", "is_island": True})
      rem = diff_clean(self.korea_full_union, union_clean(taken))
      balhae_parts, silla_parts, taebong_ext = [], [], []
      if rem:
        geoms_r = list(rem.geoms) if hasattr(rem, "geoms") else [rem]
        for gp in geoms_r:
          if gp.is_empty:
            continue
          rp = gp.representative_point()
          if rp.y >= 38.0:
            balhae_parts.append(gp)
          elif rp.x >= 127.6 and rp.y < 37.5:
            silla_parts.append(gp)
          else:
            taebong_ext.append(gp)
      if taebong_ext:
        l_gog = union_clean([l_gog] + taebong_ext)
      if l_baekje:
        units.append({"code": "KR_LATER_BAEKJE", "name": "Later Baekje", "geometry": l_baekje, "population": None, "source": "ohm_900", "source_year": 900, "border_source": "primary_hgis"})
      if l_gog:
        units.append({"code": "KR_TAEBONG", "name": "Later Goguryeo (Taebong)", "geometry": l_gog, "population": None, "source": "ohm_900", "source_year": 900, "border_source": "primary_hgis"})
      balhae_g = union_clean(balhae_parts)
      silla_g = union_clean(silla_parts)
      if balhae_g:
        units.append({"code": "KR_BALHAE", "name": "Balhae (Northern Korea)", "geometry": balhae_g, "population": None, "source": "ohm_later_three_kingdoms", "source_year": 900, "border_source": "border_pool_reconstructed"})
      if silla_g:
        units.append({"code": "KR_SILLA", "name": "Silla Kingdom", "geometry": silla_g, "population": None, "source": "ohm_later_three_kingdoms", "source_year": 900, "border_source": "primary_hgis"})
      return units, ["ohm_later_three_kingdoms_900"]

    if 1000 <= y <= 1300:
      # Goryeo Odo Yanggye (5 Provinces + 2 Border Regions + Gyeonggi + Tamna) with georeferenced northern border
      if y <= 1200:
        fr_list = self.traced.get("kr_1020", [])
        frontier_traced = next((ft["geometry"] for ft in fr_list if "Jurchen" in ft["name"]), None)
        goryeo_bound = diff_clean(self.korea_full_union, frontier_traced) if frontier_traced is not None else o[2861414][1]
      else:
        fr_list = self.traced.get("kr_1270", [])
        yuan_manch = next((ft["geometry"] for ft in fr_list if "Yuan Empire" in ft["name"]), None)
        yuan_prefs = [ft for ft in fr_list if "Prefecture" in ft["name"]]
        pref_union = union_clean([ft["geometry"] for ft in yuan_prefs]) if yuan_prefs else None
        frontier_traced = yuan_manch
        goryeo_bound = diff_clean(self.korea_full_union, union_clean([g for g in (yuan_manch, pref_union) if g is not None])) if (yuan_manch is not None or pref_union is not None) else o[2861421][1]
        for pft in yuan_prefs:
          pg = repair(pft["geometry"].intersection(self.korea_full_union))
          if yuan_manch is not None and pg is not None:
            pg = diff_clean(pg, yuan_manch)
          if pg is not None and hasattr(pg, "geoms"):
            p_keep = [p for p in pg.geoms if p.area >= 0.04]
            pg = union_clean(p_keep) if p_keep else max(pg.geoms, key=lambda p: p.area)
          if pg is not None and not pg.is_empty:
            units.append({"code": f"KR_YUAN_{pft['name'].split()[0].upper()}", "name": pft["name"], "geometry": pg, "population": None, "source": "harbinger_kr_1270", "source_year": y, "border_source": "primary_hgis", "is_island": False})
      jeolla_g = repair(o[2958607][1].intersection(goryeo_bound))
      gyeongsang_g = repair(self.gyeongsang_hist.intersection(goryeo_bound))
      yanggwang_g = repair(self.chungcheong_hist.intersection(goryeo_bound))
      gyoju_g = repair(self.gangwon_hist.intersection(goryeo_bound))
      seohae_g = repair(self.hwanghae_hist.intersection(goryeo_bound))
      gyeonggi_g = repair(self.gyeonggi_hist.intersection(goryeo_bound))
      bukgye_g = repair(self.pyongan_hist.intersection(goryeo_bound))
      donggye_g = repair(self.hamgyong_hist.intersection(goryeo_bound))
      # Keep strictly main contiguous mainland components for northern frontier provinces (eliminates detached Jurchen-border slivers)
      if bukgye_g is not None and hasattr(bukgye_g, "geoms"):
        b_keep = [p for p in bukgye_g.geoms if p.area >= 0.08]
        bukgye_g = union_clean(b_keep) if b_keep else max(bukgye_g.geoms, key=lambda p: p.area)
      if donggye_g is not None and hasattr(donggye_g, "geoms"):
        d_keep = [p for p in donggye_g.geoms if p.area >= 0.08]
        donggye_g = union_clean(d_keep) if d_keep else max(donggye_g.geoms, key=lambda p: p.area)
      if y >= 1300:
        # In 1258-1356 AD, Yuan Ssangseong Prefecture subsumed Donggye (Dongbuk-myeon)
        donggye_g = None
        if bukgye_g is not None and bukgye_g.area < 0.25:
          bukgye_g = None
      # Northern frontier outside Goryeo (Jurchen / Dongbuk frontier)
      frontier_g = repair(self.korea_full_union.intersection(frontier_traced)) if frontier_traced is not None else diff_clean(self.korea_full_union, goryeo_bound)
      if y <= 1000 and 2859642 in o:
        jeolla_g = diff_clean(jeolla_g, o[2859642][1])
        units.append({"code": "KR_TAMNA", "name": "Tamna Kingdom", "geometry": o[2859642][1], "population": None, "source": "ohm_tamna", "source_year": y, "border_source": "primary_hgis", "is_island": True})
      for code, nm, g in [
        ("GYEONGGI", "Gyeonggi-Gaegyeong (Goryeo)", gyeonggi_g),
        ("YANGGWANG", "Yanggwang-do (Goryeo)", yanggwang_g),
        ("JEOLLA", "Jeolla-do (Goryeo)", jeolla_g),
        ("GYEONGSANG", "Gyeongsang-do (Goryeo)", gyeongsang_g),
        ("GYOJU", "Gyoju-do (Goryeo)", gyoju_g),
        ("SEOHAE", "Seohae-do (Goryeo)", seohae_g),
        ("BUKGYE", "Bukgye (Seobuk-myeon)", bukgye_g),
        ("DONGGYE", "Donggye (Dongbuk-myeon)", donggye_g),
      ]:
        if g is not None and not g.is_empty:
          units.append({"code": f"KR_GORYEO_{code}", "name": nm, "geometry": g, "population": None, "source": "ohm_goryeo_provinces", "source_year": y, "border_source": "border_pool_reconstructed"})
      # Unadministered northern Jurchen area outside Goryeo Cheonri Jangseong remains uid=0
      return units, ["ohm_goryeo", "goryeo_odo_yanggye_reconstructed"]

    if 1400 <= y <= 1890:
      # Joseon Eight Provinces (Paldo) + Hanseong-bu
      sejong_1454 = self.kr_kp_enums["joseon_1454_sejong_jiriji"]
      nat_1519_1657 = self.kr_kp_enums["joseon_national_1519_1657"]
      paldo_tbl = self.kr_kp_enums["joseon_paldo_1669_1882"]
      p1669 = paldo_tbl["1669"]
      sum_1669 = float(sum(p1669.values()))
      # Compute 8-province shares strictly among the 8 provinces (excluding Hanseong-bu) because
      # 1426/1428 Hanseong-bu (109,372) is a complete urban headcount whereas 1454 Jiriji 8 provinces (702,870)
      # capture only ~15% of rural population; mixing them directly inflates Hanseong-bu to ~13.5%.
      prov_keys = [k for k in sejong_1454.keys() if k != "Hanseong-bu"]
      sum_8_1454 = float(sum(sejong_1454[k] for k in prov_keys))
      sum_8_1669 = float(sum(p1669[k] for k in prov_keys))
      hanseong_share_1669 = p1669["Hanseong-bu"] / sum_1669  # 194,000 / 5,018,000 = 3.866%

      gyeonggi_only = diff_clean(self.gyeonggi_hist, self.hanseong_bu)
      paldo = [
        ("HANSEONG", "Hanseong-bu", self.hanseong_bu, True),
        ("GYEONGGI", "Gyeonggi-do", gyeonggi_only, False),
        ("CHUNGCHEONG", "Chungcheong-do", self.chungcheong_hist, False),
        ("JEOLLA", "Jeolla-do", self.jeolla_hist, False),
        ("GYEONGSANG", "Gyeongsang-do", self.gyeongsang_hist, False),
        ("GANGWON", "Gangwon-do", self.gangwon_hist, False),
        ("HWANGHAE", "Hwanghae-do", self.hwanghae_hist, False),
        ("PYONGAN", "Pyongan-do", self.pyongan_hist, False),
        ("HAMGYONG", "Hamgyong-do", self.hamgyong_hist, False),
      ]
      used_srcs = set(["ohm_joseon_provinces"])
      for code, nm, g, is_cs in paldo:
        hkey = nm.replace("-do", "")
        pop, sy = None, y
        src_tag = "ohm_joseon_paldo"
        if 1450 <= y <= 1668:
          s_series = {"1454": sejong_1454[hkey], "1669": p1669[hkey]}
          for ny_s, ntot in nat_1519_1657.items():
            h_est = ntot * hanseong_share_1669
            if hkey == "Hanseong-bu":
              s_series[ny_s] = int(round(h_est))
            else:
              w = (int(ny_s) - 1454) / float(1669 - 1454)
              sh_1454 = sejong_1454[hkey] / sum_8_1454
              sh_1669 = p1669[hkey] / sum_8_1669
              sh = sh_1454 * (1.0 - w) + sh_1669 * w
              s_series[ny_s] = int(round((ntot - h_est) * sh))
          if y < 1454:
            pop, sy = sejong_1454[hkey], 1454
            src_tag = "sejong_sillok_jiriji_1454"
          else:
            pop, sy = self._interp_series(s_series, y)
            src_tag = f"joseon_sillok_hojeok_bridge_{sy}"
          used_srcs.add(src_tag)
        elif y >= 1669:
          unit_series = {yr_s: tbl[hkey] for yr_s, tbl in paldo_tbl.items() if hkey in tbl}
          pop, sy = self._interp_series(unit_series, y)
          if sy == 1789:
            src_tag = "joseon_hogu_chongsu_1789"
          elif sy in (1717, 1780, 1783, 1786):
            src_tag = f"joseon_wangjo_sillok_{sy}"
          elif sy == 1882:
            src_tag = "joseon_almanach_gotha_1882"
          elif sy == 1899:
            src_tag = "korean_empire_gwangmu_hojeok_1899"
          else:
            src_tag = f"jeungbo_munheon_bigo_{sy}"
          used_srcs.add(src_tag)
        units.append({
          "code": f"KR_JOSEON_{code}",
          "name": nm,
          "geometry": g,
          "population": pop,
          "source": src_tag,
          "source_year": sy,
          "border_source": "primary_hgis" if code in ("HANSEONG", "JEOLLA", "GYEONGSANG", "HAMGYONG") else "border_pool_reconstructed",
          "is_city_state": is_cs,
        })
      return units, sorted(used_srcs)

    if 1900 <= y <= 1940:
      # 13 Provinces of Korea (1896-1945): zero 1945 DMZ, zero Jeju/Jagang/Ryanggang splits
      ch13 = self.kr_kp_enums["chosen_13_1925_1944"]
      ke1899 = self.kr_kp_enums["korean_empire_1899_gwangmu"]
      provs_13 = [
        ("GYEONGGI", "Gyeonggi-do", self.gyeonggi_hist, "Gyeonggi"),
        ("N_CHUNGCHEONG", "North Chungcheong", self.north_chungcheong_hist, "North Chungcheong"),
        ("S_CHUNGCHEONG", "South Chungcheong", self.south_chungcheong_hist, "South Chungcheong"),
        ("N_JEOLLA", "North Jeolla", self.north_jeolla_1896, "North Jeolla"),
        ("S_JEOLLA", "South Jeolla (incl. Jeju)", self.south_jeolla_1896, "South Jeolla"),
        ("N_GYEONGSANG", "North Gyeongsang", self.north_gyeongsang_1896, "North Gyeongsang"),
        ("S_GYEONGSANG", "South Gyeongsang", self.south_gyeongsang_1896, "South Gyeongsang"),
        ("GANGWON", "Gangwon-do", self.gangwon_hist, "Gangwon"),
        ("HWANGHAE", "Hwanghae-do", self.hwanghae_hist, "Hwanghae"),
        ("S_PYONGAN", "South Pyongan", self.south_pyongan_1896, "South Pyongan"),
        ("N_PYONGAN", "North Pyongan", self.north_pyongan_1896, "North Pyongan"),
        ("S_HAMGYONG", "South Hamgyong", self.south_hamgyong_1896, "South Hamgyong"),
        ("N_HAMGYONG", "North Hamgyong", self.north_hamgyong_1896, "North Hamgyong"),
      ]
      for code, nm, g, ekey in provs_13:
        if y == 1900:
          pop = ke1899.get(ekey)
          sy_out = 1899
          src_tag = "korean_empire_gwangmu_hojeok_1899"
        else:
          pop = ch13[ekey].get(str(y)) if y in (1910, 1920, 1930, 1940) else None
          sy_out = y
          if y in (1910, 1920):
            src_tag = f"chosen_sotokufu_tokei_nenpo_{y}"
          elif y in (1930, 1940):
            src_tag = f"chosen_census_{y}"
          else:
            src_tag = "ohm_korea_13provinces"
        units.append({
          "code": f"KR_13DO_{code}",
          "name": nm,
          "geometry": g,
          "population": pop,
          "source": src_tag,
          "source_year": sy_out,
          "border_source": "primary_hgis" if "PYONGAN" not in code else "border_pool_reconstructed",
        })
      top_src = (
        "korean_empire_gwangmu_hojeok_1899" if y == 1900
        else (f"chosen_sotokufu_tokei_nenpo_{y}" if y in (1910, 1920)
        else (f"chosen_census_{y}" if y in (1930, 1940) else None))
      )
      return units, (["ohm_korea_13provinces", top_src] if top_src else ["ohm_korea_13provinces"])

    # 1950..2026: Divided Korea with exact OHM administrative date evolution
    return self._get_korea_post1945(y)

  def _get_korea_post1945(self, y):
    o = self.ohm
    rok = self.kr_kp_enums["rok_1949_2025"]
    dprk = self.kr_kp_enums["dprk_1993_2008"]
    dprk_sub = self.kr_kp_enums["dprk_2008_subcities"]
    units = []

    # --- SOUTH KOREA (ROK) ---
    # 1950..1952: 38th parallel borders; 1953..2026: Armistice borders
    if y <= 1952:
      g_seoul = o[2860024][1]
      g_gyeonggi = o[2888600][1]
      g_gangwon = o[2949327][1]
      g_cb = o[2958620][1]
      g_cn = o[2861709][1]
      g_jb = o[2893608][1]
      g_jn = o[2893611][1]
      g_jeju = o[2893463][1]
      g_kb = o[2949324][1]
      g_kn = o[2949326][1]
      rok_geoms = [
        ("Seoul", g_seoul, True, False),
        ("Gyeonggi", g_gyeonggi, False, False),
        ("Gangwon", g_gangwon, False, False),
        ("North Chungcheong", g_cb, False, False),
        ("South Chungcheong", g_cn, False, False),
        ("North Jeolla", g_jb, False, False),
        ("South Jeolla", g_jn, False, False),
        ("Jeju", g_jeju, False, True),
        ("North Gyeongsang", g_kb, False, False),
        ("South Gyeongsang", g_kn, False, False),
      ]
      for nm, g, is_cs, is_isl in rok_geoms:
        units.append({
          "code": f"ROK_{nm.upper().replace(' ', '_')}",
          "name": nm,
          "geometry": g,
          "population": rok["1949"].get(nm),
          "source": "rok_census_1949",
          "source_year": 1949,
          "border_source": "primary_hgis",
          "is_city_state": is_cs,
          "is_island": is_isl,
        })
    else:
      # Post-Armistice ROK boundaries by year (1953..2026)
      g_seoul = o[2860024][1] if y <= 1962 else (o[2735308][1] if y <= 1972 else o[2735307][1])
      g_gyeonggi = (
        o[2888593][1] if y <= 1962 else
        o[2888594][1] if y <= 1972 else
        o[2888595][1] if y <= 1977 else
        o[2889868][1] if y <= 1980 else
        o[2888596][1] if y <= 1988 else
        o[2888585][1] if y <= 1994 else
        o[2795418][1]
      )
      g_gangwon = o[2949328][1] if y <= 1962 else (o[2741610][1] if y <= 1977 else o[2889795][1])
      g_cb = o[2958620][1] if y <= 2011 else o[2888642][1]
      g_cn = (
        o[2861709][1] if y <= 1962 else
        o[2861710][1] if y <= 1988 else
        o[2861711][1] if y <= 2011 else
        o[2861712][1]
      )
      g_jb = o[2893608][1] if y <= 1962 else (o[2893607][1] if y <= 1977 else o[2880054][1])
      g_jn = (
        o[2893611][1] if y <= 1977 else
        o[2893610][1] if y <= 1985 else
        o[2893612][1] if y <= 1987 else
        o[2884569][1]
      )
      g_jeju = o[2893463][1] if y <= 1977 else (o[2795704][1] if y <= 2005 else o[2795705][1])
      g_kb = (
        o[2949324][1] if y <= 1962 else
        o[2888648][1] if y <= 1977 else
        o[2911929][1] if y <= 1980 else
        o[2888646][1] if y <= 1994 else
        o[2888645][1] if y <= 2022 else
        o[2888644][1]
      )
      g_kn = (
        o[2949326][1] if y <= 1962 else
        o[2893466][1] if y <= 1977 else
        o[2893468][1] if y <= 1988 else
        o[2893469][1] if y <= 1994 else
        o[2860125][1] if y <= 1996 else
        o[2860123][1]
      )
      rok_geoms = [
        ("Seoul", g_seoul, True, False),
        ("Gyeonggi", g_gyeonggi, False, False),
        ("Gangwon", g_gangwon, False, False),
        ("North Chungcheong", g_cb, False, False),
        ("South Chungcheong", g_cn, False, False),
        ("North Jeolla", g_jb, False, False),
        ("South Jeolla", g_jn, False, False),
        ("Jeju", g_jeju, False, True),
        ("North Gyeongsang", g_kb, False, False),
        ("South Gyeongsang", g_kn, False, False),
      ]
      if y >= 1963:
        g_busan = o[2893464][1] if y <= 1977 else (o[2888658][1] if y <= 1988 else (o[2888657][1] if y <= 1994 else o[2795935][1]))
        rok_geoms.append(("Busan", g_busan, True, False))
      if y >= 1981:
        g_incheon = o[2795665][1] if y <= 1988 else (o[2795423][1] if y <= 1994 else o[2795212][1])
        g_daegu = o[2795675][1] if y <= 1994 else (o[2795420][1] if y <= 2022 else o[2795421][1])
        rok_geoms.append(("Incheon", g_incheon, True, False))
        rok_geoms.append(("Daegu", g_daegu, True, False))
      if y >= 1986:
        g_gwangju = o[2884567][1] if y <= 1987 else (o[2884566][1] if y <= 1994 else o[2884565][1])
        rok_geoms.append(("Gwangju", g_gwangju, True, False))
      if y >= 1989:
        g_daejeon = o[2860091][1] if y <= 1994 else o[2860090][1]
        rok_geoms.append(("Daejeon", g_daejeon, True, False))
      if y >= 1997:
        rok_geoms.append(("Ulsan", o[2860030][1], True, False))
      if y >= 2012:
        rok_geoms.append(("Sejong", o[2739955][1], True, False))

      # Interpolate ROK census totals using exact same-scope boundaries (zero double-counting at metro city splits)
      adj = self.kr_kp_enums.get("rok_split_adjustments", {})
      census_yrs = sorted(int(k) for k in rok.keys())
      for nm, g, is_cs, is_isl in rok_geoms:
        if nm == "Busan" and y < 1963:
          continue
        pts = {}
        for cy in census_yrs:
          cd = rok[str(cy)]
          val = cd.get(nm)
          if nm == "South Gyeongsang":
            if y < 1963:
              if cy == 1960 and "Busan" in cd:
                val = cd["South Gyeongsang"] + cd["Busan"]
              elif cy == 1966 and "Busan" in cd:
                val = cd["South Gyeongsang"] + cd["Busan"]
            elif 1963 <= y < 1997:
              if cy == 2000 and "Ulsan" in cd:
                val = cd["South Gyeongsang"] + cd["Ulsan"]
            else:
              if cy == 1995:
                val = cd["South Gyeongsang"] - adj["1995_ulsan_from_south_gyeongsang"]
          elif nm == "Ulsan":
            if cy == 1995:
              val = adj["1995_ulsan_from_south_gyeongsang"]
          elif nm == "Gyeonggi":
            if y < 1981:
              if cy == 1985 and "Incheon" in cd:
                val = cd["Gyeonggi"] + cd["Incheon"]
            else:
              if cy == 1980:
                val = cd["Gyeonggi"] - adj["1980_incheon_from_gyeonggi"]
          elif nm == "Incheon":
            if cy == 1980:
              val = adj["1980_incheon_from_gyeonggi"]
          elif nm == "North Gyeongsang":
            if 1981 <= y < 2023:
              if cy == 1980:
                val = cd["North Gyeongsang"] - adj["1980_daegu_from_north_gyeongsang"]
              elif cy == 2025:
                val = cd["North Gyeongsang"] + adj["2020_gunwi_north_gyeongsang_to_daegu"]
            elif y >= 2023:
              if cy == 1980:
                val = cd["North Gyeongsang"] - adj["1980_daegu_from_north_gyeongsang"]
              elif cy == 2020:
                val = cd["North Gyeongsang"] - adj["2020_gunwi_north_gyeongsang_to_daegu"]
          elif nm == "Daegu":
            if cy == 1980:
              val = adj["1980_daegu_from_north_gyeongsang"]
            elif y < 2023 and cy == 2025:
              val = cd["Daegu"] - adj["2020_gunwi_north_gyeongsang_to_daegu"]
            elif y >= 2023 and cy == 2020:
              val = cd["Daegu"] + adj["2020_gunwi_north_gyeongsang_to_daegu"]
          elif nm == "South Jeolla":
            if y < 1986:
              if cy == 1990 and "Gwangju" in cd:
                val = cd["South Jeolla"] + cd["Gwangju"]
            else:
              if cy == 1985:
                val = cd["South Jeolla"] - adj["1985_gwangju_from_south_jeolla"]
          elif nm == "Gwangju":
            if cy == 1985:
              val = adj["1985_gwangju_from_south_jeolla"]
          elif nm == "South Chungcheong":
            if y < 1989:
              if cy == 1990 and "Daejeon" in cd:
                val = cd["South Chungcheong"] + cd["Daejeon"]
            elif 1989 <= y < 2012:
              if cy == 1985:
                val = cd["South Chungcheong"] - adj["1985_daejeon_from_south_chungcheong"]
              elif cy == 2015 and "Sejong" in cd:
                val = cd["South Chungcheong"] + int(round(cd["Sejong"] * 0.87))
            else:
              if cy == 1985:
                val = cd["South Chungcheong"] - adj["1985_daejeon_from_south_chungcheong"]
              elif cy == 2010:
                val = cd["South Chungcheong"] - adj["2010_sejong_from_south_chungcheong"]
          elif nm == "Daejeon":
            if cy == 1985:
              val = adj["1985_daejeon_from_south_chungcheong"]
          elif nm == "North Chungcheong":
            if y < 2012:
              if cy == 2015 and "Sejong" in cd:
                val = cd["North Chungcheong"] + int(round(cd["Sejong"] * 0.13))
            else:
              if cy == 2010:
                val = cd["North Chungcheong"] - adj["2010_sejong_from_north_chungcheong"]
          elif nm == "Sejong":
            if cy == 2010:
              val = adj["2010_sejong_from_south_chungcheong"] + adj["2010_sejong_from_north_chungcheong"]
          if val is not None:
            pts[str(cy)] = val

        pop, sy = self._interp_series(pts, y)
        if y in (1953, 1954):
          src_tag = "kosis_rok_census_1949_1955_interp"
        else:
          src_tag = f"kosis_rok_census_{sy}"
        units.append({
          "code": f"ROK_{nm.upper().replace(' ', '_')}",
          "name": nm,
          "geometry": g,
          "population": pop,
          "source": src_tag,
          "source_year": sy,
          "border_source": "primary_hgis",
          "is_city_state": is_cs,
          "is_island": is_isl,
        })

    # --- NORTH KOREA (DPRK) ---
    # 1950..1953: Jagang created 1949; Hwanghae undivided until Oct 1954; South/North Hamgyong undivided until Oct 1954 (Ryanggang created Oct 1954)
    if y <= 1953:
      g_kangwon = o[2912377][1] if y <= 1952 else o[2912378][1]
      g_hwanghae = self.hwanghae_hist if y <= 1952 else union_clean([o[2911927][1], o[2912426][1], o[2911932][1]])
      g_nh = o[2958418][1] if y <= 1952 else o[2958447][1]
      g_sh = o[2958446][1] if y <= 1952 else o[2958445][1]
      # North Pyongan & Chagang & South Pyongan & Pyongyang
      g_np = o[2912617][1]
      g_cg = o[2912618][1]
      g_py = o[2912427][1]
      g_sp = union_clean([o[2912434][1], o[2912563][1]])
      dprk_geoms = [
        ("Pyongyang", g_py, True),
        ("South Pyongan", g_sp, False),
        ("North Pyongan", g_np, False),
        ("Chagang", g_cg, False),
        ("Hwanghae", g_hwanghae, False),
        ("Kangwon", g_kangwon, False),
        ("South Hamgyong", g_sh, False),
        ("North Hamgyong", g_nh, False),
      ]
      for nm, g, is_cs in dprk_geoms:
        units.append({
          "code": f"DPRK_{nm.upper().replace(' ', '_')}",
          "name": nm,
          "geometry": g,
          "population": None,
          "source": f"ohm_dprk_{y}",
          "source_year": y,
          "border_source": "primary_hgis",
          "is_city_state": is_cs,
        })
    else:
      # 1954..2026: Ryanggang + North/South Hwanghae split Oct 1954; Nampo 1979-2003 & 2010..; Rason 1993..; Kaesong 2019..
      g_kangwon = o[2912378][1] if y == 1954 else o[2912379][1]
      g_ryanggang = o[2958433][1] if y <= 1964 else o[2912566][1]
      g_nh = (
        o[2958417][1] if y == 1954 else
        o[2958416][1] if y <= 1992 else
        o[2912565][1]
      )
      g_sh = (
        o[2958437][1] if y == 1954 else
        o[2958435][1] if y <= 1959 else
        o[2958434][1] if y <= 1964 else
        o[2958436][1] if y <= 1970 else
        o[2912567][1]
      )
      g_py = (
        o[2912611][1] if y <= 1962 else
        o[2912430][1] if y <= 1971 else
        o[2912612][1] if y <= 1982 else
        o[2912427][1] if y <= 2009 else
        o[2912428][1] if y <= 2011 else
        o[2912616][1] if y <= 2017 else
        o[2912413][1]
      )
      nampo_sep = (1979 <= y <= 2003) or (y >= 2010)
      if nampo_sep:
        g_nampo = o[2912562][1] if y <= 1987 else (o[2912563][1] if y <= 2003 else o[2911928][1])
        g_sp = o[2912434][1] if y <= 2003 else o[2912435][1]
      else:
        g_nampo = None
        g_sp = union_clean([o[2912432][1], o[2911928][1]]) if y >= 2004 else union_clean([o[2912434][1], o[2912563][1]])

      g_np = o[2912617][1]
      g_cg = o[2912618][1]
      g_shw = o[2911927][1] if y <= 1987 else o[2912564][1]
      if y >= 2019:
        g_kaesong = o[2907531][1] if y <= 2022 else o[2911932][1]
        g_nhw = o[2912419][1] if y <= 2022 else o[2912262][1]
      else:
        g_kaesong = None
        g_nhw = (
          o[2912426][1] if y <= 2009 else
          o[2912261][1] if y <= 2011 else
          o[2912417][1]
        )
      g_rason = (o[2912568][1] if y <= 1999 else o[2912569][1]) if y >= 1993 else None

      dprk_geoms = [
        ("Pyongyang", g_py, True),
        ("South Pyongan", g_sp, False),
        ("North Pyongan", g_np, False),
        ("Chagang", g_cg, False),
        ("Ryanggang", g_ryanggang, False),
        ("South Hwanghae", g_shw, False),
        ("North Hwanghae", g_nhw, False),
        ("Kangwon", g_kangwon, False),
        ("South Hamgyong", g_sh, False),
        ("North Hamgyong", g_nh, False),
      ]
      if g_nampo is not None:
        dprk_geoms.append(("Nampo", g_nampo, True))
      if g_rason is not None:
        dprk_geoms.append(("Rason", g_rason, True))
      if g_kaesong is not None:
        dprk_geoms.append(("Kaesong", g_kaesong, True))

      # DPRK enumerations: unenumerated pre-1980 (CSB statistical embargo 1963-1989);
      # 1980-1987 provincial households & 1987 civilian pop from Eberstadt & Banister (1992, Tables 3-5, 11);
      # 1993 & 2008 censuses (and smooth 2008..2026 UN growth).
      dprk_eb = self.kr_kp_enums.get("dprk_1980_1987_eb1992", {})
      for nm, g, is_cs in dprk_geoms:
        pop, sy = None, y
        src = f"ohm_dprk_{y}"
        if 1980 <= y <= 1992:
          series_80_93 = {yr_s: tbl[nm] for yr_s, tbl in dprk_eb.items() if nm in tbl}
          v93 = dprk["1993"].get(nm)
          if nm == "Nampo":
            v93 = 731448
          elif nm == "North Hwanghae":
            v93 = dprk["1993"]["North Hwanghae"] + 334433
          elif nm == "North Hamgyong":
            # Rason separated from North Hamgyong in Sept 1993
            v93 = dprk["1993"]["North Hamgyong"] + 135000
          if v93:
            series_80_93["1993"] = v93
          pop, sy = self._interp_series(series_80_93, y)
          if pop is not None:
            src = f"dprk_csb_eb1992_{sy}" if y <= 1987 else "dprk_csb_eb1992_1993_bridge"
        elif y >= 1993:
          # Build 1993 & 2008 anchors on matching boundary scope
          v93 = dprk["1993"].get(nm)
          v08 = dprk["2008"].get(nm)
          if nm == "Nampo":
            v08 = dprk_sub["Nampo"]
            v93 = 731448
          elif nm == "South Pyongan" and nampo_sep:
            v08 = dprk["2008"]["South Pyongan"] - dprk_sub["Nampo"]
          elif nm == "South Pyongan" and not nampo_sep:
            v93 = dprk["1993"]["South Pyongan"] + 731448
          elif nm == "Kaesong":
            v08 = dprk_sub["Kaesong"]
            v93 = 334433
          elif nm == "North Hwanghae" and g_kaesong is not None:
            v08 = dprk["2008"]["North Hwanghae"] - dprk_sub["Kaesong"]
          elif nm == "North Hwanghae" and g_kaesong is None:
            v93 = dprk["1993"]["North Hwanghae"] + 334433
          elif nm == "Rason":
            v93 = 135000
            v08 = dprk["2008"]["Rason"]
          if y <= 2008 and v93 and v08:
            t = (y - 1993) / 15.0
            pop = int(round(v93 * (1.0 - t) + v08 * t))
            sy = 1993 if t < 0.5 else 2008
          elif v08:
            # Post-2008 UN/DPRK national growth factor (24,052,231 -> 26,650,000 in 2026)
            g_fac = 1.0 + (y - 2008) * ((26650000.0 / 24052231.0 - 1.0) / 18.0)
            pop = int(round(v08 * g_fac))
            sy = 2008
          src = f"dprk_census_{sy}"
        units.append({
          "code": f"DPRK_{nm.upper().replace(' ', '_')}",
          "name": nm,
          "geometry": g,
          "population": pop,
          "source": src,
          "source_year": sy,
          "border_source": "primary_hgis",
          "is_city_state": is_cs,
        })

    kr_out_srcs = ["ohm_korea_post1945", "kosis_rok_censuses"]
    if y >= 1980:
      kr_out_srcs.append("eberstadt_banister_1992_dprk_csb")
    if y >= 1988:
      kr_out_srcs.append("dprk_censuses_1993_2008")
    return units, kr_out_srcs


def _find_unit_id(arg0_units, arg1_prefixes=None, arg2_codes=None):
  if arg2_codes:
    for u in arg0_units:
      if u.get("code") in arg2_codes:
        return int(u["id"])
  if arg1_prefixes:
    for pref in arg1_prefixes:
      for u in arg0_units:
        if str(u.get("name", "")).lower().startswith(pref.lower()):
          return int(u["id"])
  return None


def snap_coastal_fringes(arg0_id_grid, arg1_country_mask, arg2_units_list, arg3_year=None, arg4_pool=None):
  """Fills coastal/island pixels inside arg1_country_mask cleanly without Voronoi/KDTree/distance_transform_edt."""
  sub_mask = arg1_country_mask
  unclaimed = sub_mask & (arg0_id_grid == 0)
  if not unclaimed.any() or not (arg0_id_grid[sub_mask] > 0).any():
    return arg0_id_grid

  lats = 90.0 - (np.arange(GRID_H) + 0.5) / 12.0
  lons = -180.0 + (np.arange(GRID_W) + 0.5) / 12.0

  def _fill_box(lat0, lat1, lon0, lon1, uid):
    nonlocal unclaimed
    if uid is None or not unclaimed.any():
      return
    m = np.outer((lats >= lat0) & (lats <= lat1), (lons >= lon0) & (lons <= lon1)) & unclaimed
    if m.any():
      arg0_id_grid[m] = uid
      unclaimed = sub_mask & (arg0_id_grid == 0)

  # Explicit archipelagic island attributions so distant oceanic islands never depend on coastal dilation
  ryu_id = _find_unit_id(arg2_units_list, ["Ryukyu", "Okinawa"], ["JP_RYUKYU"])
  sat_id = _find_unit_id(arg2_units_list, ["Satsuma", "Kagoshima", "Kumaso"], ["JP_KUNI_SATSUMA"])
  ezo_id = _find_unit_id(arg2_units_list, ["Ezo Magistracy", "Hokkaido"], ["JP_EZOCHI", "JP_EZO"])
  izu_id = _find_unit_id(arg2_units_list, ["Izu Province", "Tokyo", "Owari-Nobi"], ["JP_KUNI_IZU"])
  oki_id = _find_unit_id(arg2_units_list, ["Oki Province", "Shimane", "Izumo"], ["JP_KUNI_OKI"])
  sado_id = _find_unit_id(arg2_units_list, ["Sado Province", "Niigata", "Koshi"], ["JP_KUNI_SADO"])
  tsu_id = _find_unit_id(arg2_units_list, ["Tsushima", "Nagasaki", "Tsukushi"], ["JP_KUNI_TSUSHIMA"])
  iki_id = _find_unit_id(arg2_units_list, ["Iki Province", "Nagasaki", "Tsukushi"], ["JP_KUNI_IKI"])
  hyu_id = _find_unit_id(arg2_units_list, ["Osumi", "Hyuga", "Kagoshima", "Kumaso"], ["JP_KUNI_OSUMI", "JP_KUNI_HYUGA"])

  if arg3_year is not None and arg3_year <= 1600:
    _fill_box(27.0, 29.5, 128.0, 131.0, ryu_id)
  elif arg3_year is not None and 1610 <= arg3_year <= 1878:
    _fill_box(27.15, 29.9, 128.0, 131.0, sat_id)
    _fill_box(27.0, 27.15, 128.2, 131.0, sat_id)
  else:
    _fill_box(27.0, 29.9, 128.0, 131.0, sat_id)

  _fill_box(23.5, 27.15, 122.0, 132.0, ryu_id)
  _fill_box(24.0, 34.8, 138.8, 143.5, izu_id)
  _fill_box(35.8, 36.6, 132.8, 133.6, oki_id)
  _fill_box(37.6, 38.5, 138.1, 138.8, sado_id)
  _fill_box(34.0, 34.8, 129.0, 129.7, tsu_id)
  _fill_box(33.6, 34.0, 129.5, 130.0, iki_id)
  _fill_box(30.1, 31.0, 130.0, 131.2, hyu_id)
  _fill_box(42.5, 46.0, 144.5, 149.5, ezo_id)

  # Korea distant islands (Jeju/Chuja & Ulleungdo/Dokdo)
  jeju_id = _find_unit_id(arg2_units_list, ["Tamna", "Jeju", "Jeolla-do", "South Jeolla"], ["KR_TAMNA"])
  ulleung_id = _find_unit_id(arg2_units_list, ["Usanguk", "Myeongju", "Gyoju-do", "Gangwon", "North Gyeongsang", "Goguryeo", "Silla", "Dongye", "Lintun"])
  _fill_box(33.0, 34.0, 125.8, 127.3, jeju_id)
  _fill_box(37.0, 37.8, 130.4, 132.2, ulleung_id)

  # Iterative 8-neighbour morphological propagation inside sub_mask (no Voronoi / no EDT)
  if unclaimed.any():
    shifts = [(-1, 0), (1, 0), (0, -1), (0, 1), (-1, -1), (-1, 1), (1, -1), (1, 1)]
    work = np.where(sub_mask, arg0_id_grid, 0)
    for _it in range(36):
      target = sub_mask & (work == 0)
      if not target.any():
        break
      nxt = work.copy()
      for dr, dc in shifts:
        src = np.zeros_like(work)
        r_src_0, r_src_1 = max(0, -dr), GRID_H - max(0, dr)
        r_dst_0, r_dst_1 = max(0, dr), GRID_H - max(0, -dr)
        c_src_0, c_src_1 = max(0, -dc), GRID_W - max(0, dc)
        c_dst_0, c_dst_1 = max(0, dc), GRID_W - max(0, -dc)
        src[r_dst_0:r_dst_1, c_dst_0:c_dst_1] = work[r_src_0:r_src_1, c_src_0:c_src_1]
        fill_m = target & (nxt == 0) & (src > 0)
        if fill_m.any():
          nxt[fill_m] = src[fill_m]
      if np.array_equal(nxt, work):
        break
      work = nxt
    arg0_id_grid[sub_mask] = work[sub_mask]
  return arg0_id_grid


def render_contact_sheet(arg0_items, arg1_out_png, arg2_title):
  """Renders a tight-aspect multi-year contact sheet from single-year QA PNGs."""
  cols = 3
  rows = math.ceil(len(arg0_items) / cols)
  imgs = []
  ars = []
  for yr, p in arg0_items:
    im = Image.open(p)
    imgs.append((yr, im))
    ars.append(im.width / max(1.0, im.height))
  avg_ar = sum(ars) / max(1, len(ars))
  fig_w = 18.0
  cell_w = fig_w / cols
  cell_h = cell_w / max(0.8, avg_ar)
  fig_h = max(6.0, cell_h * rows + 0.55)
  fig, axes = plt.subplots(
    rows, cols, figsize=(fig_w, fig_h), dpi=120,
    gridspec_kw={"wspace": 0.03, "hspace": 0.14},
    facecolor="#eef1f6",
  )
  axes = np.atleast_2d(axes)
  for idx in range(rows * cols):
    r, c = divmod(idx, cols)
    ax = axes[r, c]
    ax.set_facecolor("#eef1f6")
    if idx < len(imgs):
      yr, im = imgs[idx]
      ax.imshow(im)
      ax.set_title(f"CASTLE {yr}", fontsize=10, fontweight="bold", pad=3)
    ax.axis("off")
  fig.suptitle(arg2_title, fontsize=13, fontweight="bold", y=0.995)
  fig.savefig(arg1_out_png, facecolor="#eef1f6", bbox_inches="tight", pad_inches=0.12)
  plt.close(fig)


def main():
  import argparse
  ap = argparse.ArgumentParser()
  ap.add_argument("--years", type=str, default="", help="Optional comma-separated HYDE years to rebuild without wiping existing rasters.")
  args = ap.parse_args()
  only_years = {int(tok.strip()) for tok in args.years.split(",") if tok.strip()} if args.years.strip() else None

  RASTERS_DIR.mkdir(parents=True, exist_ok=True)
  QA_DIR.mkdir(parents=True, exist_ok=True)

  pool = CastleDataPool()
  all_hyde = V.get_canonical_hyde_years()
  print(f"Total canonical HYDE years: {len(all_hyde)} ({all_hyde[0]}..{all_hyde[-1]})")

  if only_years is None:
    # Sanity check: ensure no old stale subadmin_* files remain
    for old_p in RASTERS_DIR.glob("subadmin_*"):
      old_p.unlink()

  skipped_rows = []
  built_years = []

  QA_ANCHORS = {
    -100, 0, 100, 200, 300, 400, 500, 600, 700, 800, 900, 1000, 1100, 1200, 1300, 1400, 1500, 1600, 1700,
    1710, 1720, 1730, 1740, 1750, 1760, 1770, 1780, 1790, 1800, 1810, 1820, 1830, 1840, 1850, 1860, 1870,
    1880, 1890, 1900, 1910, 1920, 1930, 1940, 1950,
    1953, 1955, 1963, 1981, 1985, 1995, 2012, 2020, 2026,
  }

  for y in all_hyde:
    if only_years is not None and y not in only_years:
      continue
    if y <= -200:
      skipped_rows.append({
        "year": y,
        "reason": "Pre-state Palaeolithic, Jomon/Chulmun Neolithic, Mumun Bronze Age, and Wiman Joseon/Early Yayoi societies across the Korean Peninsula and Japanese Archipelago lack attested contemporaneous sub-administrative divisions.",
        "attested_earliest_year": -100,
      })
      continue

    jp_units, jp_srcs = pool.get_japan_units(y)
    kr_units, kr_srcs = pool.get_korea_units(y)

    # Assign sequential RGB IDs across combined units
    combined = []
    uid = 1
    jp_ids = set()
    kr_ids = set()
    for u in jp_units:
      u = dict(u)
      u["id"] = uid
      u["name"] = clean_latin(u["name"])
      jp_ids.add(uid)
      combined.append(u)
      uid += 1
    for u in kr_units:
      u = dict(u)
      u["id"] = uid
      u["name"] = clean_latin(u["name"])
      kr_ids.add(uid)
      combined.append(u)
      uid += 1

    def _geom_mask(arg_poly):
      m = np.zeros((GRID_H, GRID_W), dtype=bool)
      if arg_poly is None or arg_poly.is_empty:
        return m
      minx, miny, maxx, maxy = arg_poly.bounds
      c0 = max(0, int(math.floor((minx + 180.0) * GRID_W / 360.0)) - 1)
      c1 = min(GRID_W, int(math.ceil((maxx + 180.0) * GRID_W / 360.0)) + 1)
      r0 = max(0, int(math.floor((90.0 - maxy) * GRID_H / 180.0)) - 1)
      r1 = min(GRID_H, int(math.ceil((90.0 - miny) * GRID_H / 180.0)) + 1)
      if c1 > c0 and r1 > r0:
        lon_c = -180.0 + (np.arange(c0, c1) + 0.5) * (360.0 / GRID_W)
        lat_c = 90.0 - (np.arange(r0, r1) + 0.5) * (180.0 / GRID_H)
        gx, gy = np.meshgrid(lon_c, lat_c)
        m[r0:r1, c0:c1] = V.contains_xy(arg_poly, gx, gy)
      return m

    # Compute administered submasks so unadministered pre-Edo Hokkaido and northern Jurchen frontier remain strictly uid=0
    jp_admin_mask = pool.jpn_mask
    kr_admin_mask = pool.korea_mask
    has_unadmin = False
    unadmin_notes = []
    if y <= 100:
      has_unadmin = True
      unadmin_notes.append("Pre-state Yayoi Japan remains unadministered (uid=0) prior to Yamato centralization")
    elif y in (200, 300):
      lats_1d = 90.0 - (np.arange(GRID_H) + 0.5) * (180.0 / GRID_H)
      lons_1d = -180.0 + (np.arange(GRID_W) + 0.5) * (360.0 / GRID_W)
      tsushima_iki_box = np.outer((lats_1d >= 33.5) & (lats_1d <= 34.9), (lons_1d >= 129.0) & (lons_1d <= 130.1))
      ryukyu_box = np.outer(lats_1d <= 29.7, lons_1d <= 132.0)
      jp_admin_mask = pool.jpn_mask & (tsushima_iki_box | ryukyu_box)
      has_unadmin = True
      unadmin_notes.append("Mainland Japanese Archipelago remains unadministered (uid=0) during pre-state Wei Zhi Wa confederacies; Tsushima, Ikikoku, and Ryukyu Islands are mapped")
    elif 400 <= y <= 1500:
      # Exclude all of Hokkaido & Kurils (pre-1590 Wajinchi)
      lats_1d = 90.0 - (np.arange(GRID_H) + 0.5) * (180.0 / GRID_H)
      lons_1d = -180.0 + (np.arange(GRID_W) + 0.5) * (360.0 / GRID_W)
      ezo_m = _geom_mask(pool.ezochi) | np.outer(lats_1d >= 41.40, lons_1d >= 139.0)
      jp_admin_mask = pool.jpn_mask & (~ezo_m)
      has_unadmin = True
      unadmin_notes.append("Pre-Edo Hokkaido remains unadministered (uid=0) prior to Matsumae Domain")
    elif 1600 <= y <= 1790:
      wajinchi_poly = Polygon([(139.0, 41.30), (141.35, 41.30), (141.35, 42.18), (140.45, 42.08), (139.85, 42.18), (139.0, 42.18)])
      north_ezo_poly = diff_clean(pool.ezochi, wajinchi_poly)
      lats_1d = 90.0 - (np.arange(GRID_H) + 0.5) * (180.0 / GRID_H)
      lons_1d = -180.0 + (np.arange(GRID_W) + 0.5) * (360.0 / GRID_W)
      kuril_m = np.outer(lats_1d >= 42.18, lons_1d >= 139.0)
      ezo_north_m = _geom_mask(north_ezo_poly) | kuril_m
      jp_admin_mask = pool.jpn_mask & (~ezo_north_m)
      has_unadmin = True
      unadmin_notes.append("Northern and eastern Hokkaido outside Matsumae Wajinchi remain unadministered prior to the 1799 Bakufu Ezo Magistracy (uid=0)")
    if 1000 <= y <= 1300:
      fr_list = pool.traced.get("kr_1020" if y <= 1200 else "kr_1270", [])
      frontier_traced = next((ft["geometry"] for ft in fr_list if ("Jurchen" in ft["name"] or "Yuan Empire" in ft["name"])), None)
      if frontier_traced is not None:
        kr_admin_mask = pool.korea_mask & (~_geom_mask(frontier_traced))
        has_unadmin = True
        unadmin_notes.append("Northern Amnok-Tumen lands outside Goryeo/Yuan-frontier borders remain unadministered (uid=0)")

    # Rasterise Japan & Korea separately on their respective administered masks so coastlines never cross-bleed!
    id_grid = np.zeros((GRID_H, GRID_W), dtype=np.int32)
    if jp_units:
      jp_list = [u for u in combined if u["id"] in jp_ids]
      jp_map = {int(u["id"]): u for u in jp_list}
      g_jp = V.rasterise_geometries_vectorised(jp_list, jp_admin_mask, arg2_min_non_island_px=4)
      g_jp = snap_coastal_fringes(g_jp, jp_admin_mask, jp_list, y)
      g_jp = V.absorb_inland_exclaves(g_jp, jp_map, arg2_max_exclave_px=35, arg3_land_ratio=0.72)
      g_jp = V.fill_interior_land_holes(g_jp, jp_admin_mask)
      id_grid = np.where(jp_admin_mask & (g_jp > 0), g_jp, id_grid)
    if kr_units:
      kr_list = [u for u in combined if u["id"] in kr_ids]
      kr_map = {int(u["id"]): u for u in kr_list}
      g_kr = V.rasterise_geometries_vectorised(kr_list, kr_admin_mask, arg2_min_non_island_px=4)
      g_kr = snap_coastal_fringes(g_kr, kr_admin_mask, kr_list, y)
      if y >= 2023:
        daegu_uid = next((int(u["id"]) for u in kr_list if u.get("name") == "Daegu"), None)
        if daegu_uid is not None:
          closed_dg = binary_closing(g_kr == daegu_uid, structure=np.ones((3, 3), dtype=bool))
          bridge_dg = closed_dg & (g_kr > 0) & (g_kr != daegu_uid)
          if 0 < int(bridge_dg.sum()) <= 4:
            g_kr[bridge_dg] = daegu_uid
      g_kr = V.absorb_inland_exclaves(g_kr, kr_map, arg2_max_exclave_px=35, arg3_land_ratio=0.72)
      g_kr = V.fill_interior_land_holes(g_kr, kr_admin_mask)
      if 1000 <= y <= 1300:
        for u_f in kr_list:
          if u_f.get("code") in ("KR_GORYEO_BUKGYE", "KR_GORYEO_DONGGYE"):
            uid_f = int(u_f["id"])
            lbl_f, nf = label(g_kr == uid_f, structure=np.ones((3, 3), dtype=bool))
            if nf > 1:
              areas_f = np.bincount(lbl_f.ravel())
              keep_c = int(np.argmax(areas_f[1:]) + 1)
              for ci in range(1, nf + 1):
                if ci != keep_c and areas_f[ci] < 15:
                  g_kr[lbl_f == ci] = 0
      id_grid = np.where(kr_admin_mask & (g_kr > 0), g_kr, id_grid)

    # Repair any 1-row scanline gaps strictly inside administered masks
    admin_union = (jp_admin_mask if jp_units else False) | (kr_admin_mask if kr_units else False)
    gap_rows = (id_grid[1:-1, :] == 0) & (id_grid[:-2, :] > 0) & (id_grid[2:, :] > 0) & (id_grid[:-2, :] == id_grid[2:, :])
    if np.any(gap_rows):
      ys, xs = np.where(gap_rows)
      for ry, rx in zip(ys, xs):
        if admin_union[ry + 1, rx]:
          id_grid[ry + 1, rx] = id_grid[ry, rx]

    png_path = RASTERS_DIR / f"subadmin_id_{y}.png"
    meta_path = RASTERS_DIR / f"subadmin_meta_{y}.json"
    all_srcs = sorted(set(jp_srcs + kr_srcs))
    extra_meta = None
    if has_unadmin:
      extra_meta = {
        "has_unadministered_interior": True,
        "unadministered_interior_note": "; ".join(unadmin_notes) + ".",
      }
    meta = V.write_subadmin_raster_and_meta(
      id_grid, combined, str(png_path), str(meta_path), "CASTLE", y, all_srcs, arg7_extra=extra_meta
    )
    built_years.append(y)

    if y in QA_ANCHORS:
      qa_p = QA_DIR / f"qa_CASTLE_{y}.png"
      V.render_subadmin_qa_visual("CASTLE", y, str(png_path), str(meta_path), str(qa_p))

    if y in QA_ANCHORS or y % 500 == 0:
      tot_pop = sum(u["population"] for u in meta["units"] if u.get("population") is not None)
      print(f"  [YEAR {y:5d}] units={meta['unit_count']:3d}, tot_pop={tot_pop:>12,.0f}, srcs={all_srcs[:3]}")

  if only_years is None:
    V.write_skipped_years_json(str(SCRIPT_DIR), "CASTLE", skipped_rows)
  print(f"\nBuilt {len(built_years)} rasters, skipped {len(skipped_rows)} prehistoric years.")

  # Render affected (or all) multi-year contact sheets covering all epochs
  sheet1 = [(y, QA_DIR / f"qa_CASTLE_{y}.png") for y in [-100, 0, 200, 400, 600, 700, 900, 1100, 1400]]
  sheet2 = [(y, QA_DIR / f"qa_CASTLE_{y}.png") for y in [1600, 1700, 1750, 1790, 1840, 1870, 1880, 1900, 1930]]
  sheet3 = [(y, QA_DIR / f"qa_CASTLE_{y}.png") for y in [1940, 1950, 1953, 1963, 1981, 1995, 2012, 2020, 2026]]
  if only_years is None or any(y in only_years for y, _p in sheet1):
    render_contact_sheet(sheet1, QA_DIR / "contact_sheet_1_ancient_medieval.png", "CASTLE Sub-Administrative Regimes: -100 to 1400 AD")
  if only_years is None or any(y in only_years for y, _p in sheet2):
    render_contact_sheet(sheet2, QA_DIR / "contact_sheet_2_earlymodern_colonial.png", "CASTLE Sub-Administrative Regimes: 1600 to 1930 AD")
  if only_years is None or any(y in only_years for y, _p in sheet3):
    render_contact_sheet(sheet3, QA_DIR / "contact_sheet_3_modern_2026.png", "CASTLE Sub-Administrative Regimes: 1940 to 2026 AD")
  print("[DONE] Rendered all QA visuals and contact sheets!")


if __name__ == "__main__":
  main()
