"""Prepares cached HGIS geometry border-pools for MANDALA under `_shared/subadmin_hgis/parsed/`:

  - `atlas_mandala_cache.pkl` (`atlas_defacto` MANDALA polities only, strict spillover filter)
  - `ohm_geoms.pkl` (repaired OpenHistoricalMap polygons with start/end year, strict MANDALA filter)
  - `vt1930_geoms.pkl` (1930 Volkstelling residencies/regencies excl. West New Guinea)
  - `modern_geoms.pkl` (GeoBoundaries ADM1/ADM2/ADM3 + NE Admin-1 + parent lookups)
"""

import csv
import json
import os
import pathlib
import pickle
import re
import sys
import unicodedata

import shapefile
from shapely.geometry import box, shape
from shapely.ops import unary_union

SCRIPT_DIR = pathlib.Path(__file__).resolve().parent
MANDALA_DIR = SCRIPT_DIR.parents[1]
REGIONAL_DIR = MANDALA_DIR.parent
SVEA_ROOT = REGIONAL_DIR.parent.parent.parent
sys.path.insert(0, str(REGIONAL_DIR / "_shared"))

import viscount_subadmin_utils as vsu

RAW_DIR = SCRIPT_DIR / "raw_sources"
PARSED_DIR = SCRIPT_DIR / "parsed"
OHM_CACHE = SCRIPT_DIR / "ohm_cache"
CENSUS_CACHE = MANDALA_DIR / "_shared/_census_cache"
JADE_GIS = REGIONAL_DIR / "JADE/_shared/_gis_cache"
SHARED_GB = REGIONAL_DIR / "_shared/_gis_cache/global_municipal_boundaries"
GB_ADM1_DIR = RAW_DIR / "geoboundaries"
ATLAS_DEFACTO_DIR = SVEA_ROOT / "saves/.cache/atlas_defacto"

PARSED_DIR.mkdir(parents=True, exist_ok=True)


def norm_key(arg0_text):
  t = str(arg0_text or "").replace("Đ", "D").replace("đ", "d").replace("\u00d0", "D").replace("\u00f0", "d")
  s = unicodedata.normalize("NFKD", t).encode("ascii", "ignore").decode("ascii")
  return re.sub(r"[^a-z0-9]+", "", s.lower().strip())


def to_ascii_latin(arg0_text):
  t = str(arg0_text or "").replace("Đ", "D").replace("đ", "d").replace("\u00d0", "D").replace("\u00f0", "d")
  s = unicodedata.normalize("NFKD", t).encode("ascii", "ignore").decode("ascii")
  return re.sub(r"\s+", " ", s).strip()


def is_leap_year(arg0_y):
  y = int(arg0_y)
  bc_leaps = {-45, -42, -39, -36, -33, -30, -27, -24, -21, -18, -15, -12, -9}
  if y < 0:
    return (y % 4 == 0) if y <= -46 else (y in bc_leaps)
  if y <= 45:
    return False
  return (y % 4 == 0 and y % 100 != 0) or (y % 400 == 0)


def ts_to_year_exact(arg0_ts):
  minutes = int(round(float(arg0_ts)))
  year = 0
  m400 = 210379680
  if minutes < 0:
    while True:
      py = year - 1
      ym = (366 if is_leap_year(py) else 365) * 1440
      if -minutes <= ym:
        break
      minutes += ym
      year -= 1
      if year == -46:
        k = (-minutes) // m400
        minutes += k * m400
        year -= k * 400
    year -= 1
  else:
    while True:
      ym = (366 if is_leap_year(year) else 365) * 1440
      if minutes < ym:
        break
      minutes -= ym
      year += 1
      if year == 46:
        k = minutes // m400
        minutes -= k * m400
        year += k * 400
  return year


def extract_polity_name(arg0_desc, arg1_layer):
  desc = str(arg0_desc or "").strip()
  first_line = desc.split("\n")[0].strip()
  m = re.match(
    r"^(.*?)(?:,\s*(?:historically|also|known|officially|commonly|widely|designated|recorded|recognised|recognized|established|meaning|universally)|"
    r"\s+(?:was|were|is|are|constituted|entered|governed|dominated|ruled|exercised|"
    r"experienced|fell|emerged|operated|consolidated|comprised|under\s+|became|"
    r"flourished|stood|occupied|ranked|formed|maintained|accepted|came\s+into|"
    r"existed|designates|refers\s+to|in\s+this\s+volatile|during\s+the\s+1410s|functioned)\b)",
    first_line,
  )
  nm = m.group(1).strip() if m else first_line[:45].strip()
  nm = re.sub(r"^The\s+", "", nm)
  nm = nm.rstrip(".,;:")
  return to_ascii_latin(nm)


def geom_intersects_mandala_bbox(arg0_geom_dict):
  coords = arg0_geom_dict.get("coordinates")
  if not coords:
    return False
  stack = [coords]
  while stack:
    cur = stack.pop()
    if isinstance(cur, (list, tuple)) and cur:
      if isinstance(cur[0], (int, float)) and len(cur) >= 2:
        lon, lat = cur[0], cur[1]
        if 91.5 <= lon <= 136.0 and -11.5 <= lat <= 29.0:
          return True
      else:
        stack.extend(cur)
  return False


def parse_atlas_cache():
  out_pkl = PARSED_DIR / "atlas_mandala_cache.pkl"
  if out_pkl.exists():
    print(f"[cache] Reusing {out_pkl}", flush=True)
    return pickle.load(open(out_pkl, "rb"))

  sea_clip = box(91.5, -11.5, 136.0, 29.0)
  skip_tokens = (
    "zhou", "state of chu", "state of shu", "state of ba", "state of yue", "state of luo",
    "state of gumie", "state of qin", "minyue", "dong'ou", "yelang", "dian kingdom",
    "pragjyotisha", "magadha", "maurya", "shunga", "kanva", "satavahana", "gupta",
    "kamarupa", "manipur", "ahom", "bengal", "sultanate of delhi", "mughal", "british raj",
    "bhutan", "tibet", "ganden phodrang", "japan", "tokugawa", "ryukyu", "chuzan",
    "hokuzan", "nanzan", "australia", "new guinea", "papua", "russia", "soviet",
    "great ming", "ming dynasty", "great qing", "qing dynasty", "great yuan", "yuan dynasty",
    " song ", "song dynasty", "liu song", "dali kingdom", "nanzhao", "great meng", "dachanghe",
    "khoshut", "dzungar", "phagmodrupa", "rinpungpa", "tsangpa", "sakya", "yumtan",
    "east india company", "british india", "dominion of india",
    "republic of india", "state of india", "danish india", "tripura", "kangleipak",
    "trashigang", "kingdom of siang", "sena dynasty", "chandra dynasty", "deva dynasty",
    "new south wales", "southern qi", "liang dynasty", "western liang", "later liang",
    "chen dynasty", "cheng han", "shu han", "former qin", "former shu", "later shu",
    "western shu", "southern tang", "later tang", "northern wei", "eastern wu", " wei ",
    " wu ", "shu,", "qi,", "qin,", "chiefdom of shuidong", "chinese warlords",
    "military occupation", "jingnan", "wuyue", "wuping circuit", "qingyuan circuit",
    "kingdom of hanzhong", "kingdom of hengshan", "great qi", "great jin", "great han",
    "kingdom of chu", "liu zhang", "sun quan", "cao wei", "northern song", "southern song",
    "southern han", "min kingdom", "ma chu", "kamarupa", "pala empire", "gauda",
  )

  result = {}
  for layer_name, folder in [("atlas_defacto", ATLAS_DEFACTO_DIR)]:
    polities = []
    for fn in sorted(os.listdir(folder)):
      if not fn.endswith(".ndjson"):
        continue
      with open(folder / fn, "r", encoding="utf-8") as fh:
        for line in fh:
          line = line.strip()
          if not line:
            continue
          obj = json.loads("{" + line + "}")
          gid, val = next(iter(obj.items()))
          desc = ((val.get("metadata") or {}).get("description") or "")
          name = extract_polity_name(desc, layer_name)
          name_low = f" {name.lower()} "
          if any(tok in name_low for tok in skip_tokens):
            continue
          hist = val.get("history", {})
          if not hist:
            continue
          kfs = []
          in_sea = False
          for ts, entries in hist.items():
            yr = ts_to_year_exact(ts)
            ents = entries if isinstance(entries, list) else [entries]
            geom_obj = None
            for ent in ents:
              if not isinstance(ent, dict):
                continue
              g = ent.get("feature", {}).get("geometry") if "feature" in ent else ent
              if isinstance(g, dict) and g.get("coordinates"):
                if geom_intersects_mandala_bbox(g):
                  in_sea = True
                  try:
                    raw_g = shape(g)
                    if not raw_g.is_valid:
                      raw_g = raw_g.buffer(0)
                    clipped = raw_g.intersection(sea_clip)
                    geom_obj = vsu.repair_polygon_geometry(clipped)
                  except Exception:
                    geom_obj = None
                break
            kfs.append((yr, geom_obj))
          if not in_sea:
            continue
          kfs.sort(key=lambda x: x[0])
          if not name:
            name = f"Polity_{gid}"
          polities.append({"gid": str(gid), "name": name, "layer": layer_name, "keyframes": kfs})
    result[layer_name] = polities
    print(f"[atlas] Parsed {layer_name}: {len(polities)} MANDALA polities", flush=True)

  with open(out_pkl, "wb") as fh:
    pickle.dump(result, fh, protocol=pickle.HIGHEST_PROTOCOL)
  return result


def parse_ohm_year(arg0_s, arg1_default):
  s = str(arg0_s or "").strip()
  if not s:
    return arg1_default
  m = re.match(r"^(-?\d+)", s)
  return int(m.group(1)) if m else arg1_default


def parse_ohm_geoms():
  out_pkl = PARSED_DIR / "ohm_geoms.pkl"
  if out_pkl.exists():
    print(f"[cache] Reusing {out_pkl}", flush=True)
    return pickle.load(open(out_pkl, "rb"))

  gj = json.loads((OHM_CACHE / "ohm_mandala_polygons.geojson").read_text(encoding="utf-8"))
  sea_clip = box(91.5, -11.5, 136.0, 29.0)
  feats = []
  for f in gj.get("features", []):
    p = f.get("properties", {})
    g = vsu.repair_polygon_geometry(shape(f["geometry"]))
    if g is None:
      continue
    rp = g.representative_point()
    if not (91.5 <= rp.x <= 136.0 and -11.5 <= rp.y <= 29.0):
      g = vsu.repair_polygon_geometry(g.intersection(sea_clip))
      if g is None or g.area < 0.002:
        continue
    raw_nm = p.get("name_en") or p.get("int_name") or p.get("name") or ""
    nm = to_ascii_latin(re.sub(r"\s*\(\d{4}-\d{4}\)$", "", raw_nm))
    # Strip leading CJK / non-Latin glyphs when bilingual e.g. "大瞿越 Đại Cồ Việt"
    nm = re.sub(r"^[\u4e00-\u9fff\u3040-\u30ff\s]+", "", nm).strip() or nm
    if not nm or re.search(r"[\u4e00-\u9fff]", nm):
      # Keep clean fallback transliteration for well-known Chinese tags in Vietnam
      if "靜海軍" in raw_nm:
        nm = "Jinghai Circuit (Annam)"
      elif "大瞿越" in raw_nm:
        nm = "Dai Co Viet"
      elif "茹後黎" in raw_nm or "大越" in raw_nm:
        nm = "Dai Viet (Later Le)"
      else:
        continue
    nm_low = f" {nm.lower()} "
    if nm.lower().strip() == "qi" or any(tok in nm_low for tok in (
      "australia", "new south wales", "tibet", "british raj", "british india",
      "east india company", "great ming", "ming dynasty", "great qing", "qing dynasty",
      "great yuan", "song dynasty", "dali kingdom", "nanzhao", "manipur", "assam",
      "bengal", "bhutan", "new guinea", "papua", "china", "republic of india",
      "phagmodrupa", "khoshut", "dzungar", "yumtan", "rinpungpa", "tsangpa", "sakya",
    )):
      continue
    feats.append({
      "ohm_id": int(p.get("ohm_id", 0)),
      "name": nm,
      "admin_level": str(p.get("admin_level") or ""),
      "start_year": parse_ohm_year(p.get("start_date"), -9999),
      "end_year": parse_ohm_year(p.get("end_date"), 9999),
      "geometry": g,
      "area": float(g.area),
    })
  print(f"[ohm] Parsed {len(feats)} clean OHM features inside MANDALA", flush=True)
  with open(out_pkl, "wb") as fh:
    pickle.dump(feats, fh, protocol=pickle.HIGHEST_PROTOCOL)
  return feats


def parse_vt1930():
  out_pkl = PARSED_DIR / "vt1930_geoms.pkl"
  if out_pkl.exists() and out_pkl.stat().st_size > 10000:
    chk = pickle.load(open(out_pkl, "rb"))
    if sum(u.get("pop_1930", 0) for u in chk) > 0:
      print(f"[cache] Reusing {out_pkl}", flush=True)
      return chk

  wng_subdivs = {
    "westnieuwguinee", "sorong", "manokwari", "jappengroep", "hollandia",
    "schouteneilanden", "zuidnieuwguinee", "bovendigoel",
  }
  csv_rows = list(csv.DictReader(open(RAW_DIR / "vt1930_data_administrative_units.csv", encoding="utf-8")))
  csv_by_key = {}
  for r in csv_rows:
    a2 = norm_key(r.get("AREA_2"))
    n2 = norm_key(r.get("NAME_2"))
    c2 = str(r.get("CODE_2") or "").strip()
    csv_by_key[(a2, n2)] = r
    csv_by_key[(a2, c2)] = r

  sf = shapefile.Reader(str(RAW_DIR / "vt1930_map1930.shp"), encoding="latin1")
  by_unit = {}
  for sr in sf.iterShapeRecords():
    rec = sr.record.as_dict()
    area2 = str(rec.get("AREA_2") or "").strip()
    code2 = str(rec.get("CODE_2") or "").strip()
    name2 = str(rec.get("NAME_2") or "").strip()
    nk = norm_key(name2)
    if nk in wng_subdivs:
      continue
    g = vsu.repair_polygon_geometry(shape(sr.shape.__geo_interface__))
    if g is None:
      continue
    row = csv_by_key.get((norm_key(area2), nk)) or csv_by_key.get((norm_key(area2), code2))
    if area2 == "JAVA EN MADOERA" and row:
      # Dissolve Java into Residencies / Regencies cleanly: use province + regency so ~76 regencies (or 5 provinces)
      reg_nm = (row.get("regency") or name2).strip()
      prov_nm = (row.get("province") or "Java").strip()
      group_key = f"JAVA::{prov_nm}::{reg_nm}"
    else:
      group_key = f"OUTER::{area2}"
    pop = int(row["total"]) if (row and row.get("total") and row["total"].isdigit()) else 0
    if group_key not in by_unit:
      by_unit[group_key] = {
        "area2": area2,
        "province": (row.get("province") if row else "") or area2,
        "regency": (row.get("regency") if row else "") or name2,
        "geoms": [],
        "pop": 0,
        "seen_subdivs": set(),
      }
    by_unit[group_key]["geoms"].append(g)
    sub_sig = (norm_key(area2), nk)
    if sub_sig not in by_unit[group_key]["seen_subdivs"]:
      by_unit[group_key]["seen_subdivs"].add(sub_sig)
      by_unit[group_key]["pop"] += pop

  units = []
  for gk, info in sorted(by_unit.items()):
    ug = vsu.repair_polygon_geometry(unary_union(info["geoms"]))
    if ug is None:
      continue
    units.append({
      "key": gk,
      "area2": info["area2"],
      "province": info["province"],
      "regency": info["regency"],
      "name": info["regency"] if gk.startswith("JAVA::") else info["area2"],
      "pop_1930": info["pop"],
      "geometry": ug,
    })
  print(f"[vt1930] Dissolved into {len(units)} clean units (total 1930 pop excl. WNG = {sum(u['pop_1930'] for u in units):,})", flush=True)
  with open(out_pkl, "wb") as fh:
    pickle.dump(units, fh, protocol=pickle.HIGHEST_PROTOCOL)
  return units


def parse_modern_geoms():
  out_pkl = PARSED_DIR / "modern_geoms.pkl"
  if out_pkl.exists():
    print(f"[cache] Reusing {out_pkl}", flush=True)
    return pickle.load(open(out_pkl, "rb"))

  geoms = {"gb_adm1": {}, "ne_adm1": {}, "idn_adm2": {}, "mmr_adm3": {}, "vnm_adm2": {}, "tha_adm2": {}, "phl_adm2": {}}

  # 1. GeoBoundaries ADM1 for all 11 countries
  for iso in ["IDN", "MMR", "THA", "VNM", "KHM", "LAO", "MYS", "SGP", "BRN", "PHL", "TLS"]:
    gj = json.loads((GB_ADM1_DIR / f"gb_{iso}_ADM1.geojson").read_text(encoding="utf-8"))
    d = {}
    for f in gj["features"]:
      nm = to_ascii_latin(f["properties"].get("shapeName") or "")
      if iso == "IDN" and ("papua" in nm.lower()):
        continue
      if iso == "VNM" and nm.lower().startswith("con dao"):
        nm = "Ba Ria-Vung Tau"
      if iso == "VNM" and nm == "Ba RiaVung Tau":
        nm = "Ba Ria-Vung Tau"
      g = vsu.repair_polygon_geometry(shape(f["geometry"]))
      if g is not None:
        d[nm] = unary_union([d[nm], g]).buffer(0) if nm in d else g
    geoms["gb_adm1"][iso] = d
    print(f"  gb_{iso}_ADM1: {len(d)} units", flush=True)

  # 2. Natural Earth 10m Admin-1 (gives Myanmar 14 states/regions cleanly)
  ne_gj = json.loads((JADE_GIS / "ne_10m_admin_1_states_provinces.geojson").read_text(encoding="utf-8"))
  countries = {"Myanmar", "Thailand", "Laos", "Cambodia", "Vietnam", "Malaysia", "Singapore", "Brunei", "Indonesia", "Philippines", "East Timor"}
  for f in ne_gj["features"]:
    p = f["properties"]
    c = p.get("admin") or p.get("geonunit")
    if c not in countries:
      continue
    nm = to_ascii_latin(p.get("name") or p.get("name_en") or "")
    if c == "Indonesia" and nm in ("Papua", "Papua Barat"):
      continue
    g = vsu.repair_polygon_geometry(shape(f["geometry"]))
    if g is not None:
      geoms["ne_adm1"].setdefault(c, {})
      geoms["ne_adm1"][c][nm] = unary_union([geoms["ne_adm1"][c][nm], g]).buffer(0) if nm in geoms["ne_adm1"][c] else g

  # 3. Myanmar 330 townships (gb_MMR_ADM3 + mm_gh_myanmar-townships.csv parent Region/Division)
  mm_parent = {}
  with open(CENSUS_CACHE / "mm_gh_myanmar-townships.csv", encoding="utf-8") as fh:
    for r in csv.DictReader(fh):
      twn = norm_key(r.get(" Township") or r.get("Township"))
      reg = (r.get("Region") or "").strip()
      div = (r.get(" Division") or r.get("Division") or "").strip()
      mm_parent[twn] = (reg, div)
  mm_gj = json.loads((SHARED_GB / "gb_MMR_ADM3.geojson").read_text(encoding="utf-8"))
  for f in mm_gj["features"]:
    nm = to_ascii_latin(f["properties"].get("shapeName") or "")
    g = vsu.repair_polygon_geometry(shape(f["geometry"]))
    if g is not None:
      reg, div = mm_parent.get(norm_key(nm), ("", ""))
      if not reg:
        rp = g.representative_point()
        for rnm, rg in geoms["ne_adm1"].get("Myanmar", {}).items():
          if rg.contains(rp):
            reg = rnm
            break
        if not reg:
          reg = min(geoms["ne_adm1"].get("Myanmar", {}).items(), key=lambda t: t[1].distance(rp))[0]
      geoms["mmr_adm3"][nm] = {"geometry": g, "region": reg, "district": div}
  print(f"  mmr_adm3: {len(geoms['mmr_adm3'])} townships", flush=True)

  # 4. Vietnam 708 districts (gb_VNM_ADM2 + spatial parent ADM1 from gb_adm1 VNM)
  vn_gj = json.loads((SHARED_GB / "gb_VNM_ADM2.geojson").read_text(encoding="utf-8"))
  for f in vn_gj["features"]:
    nm = to_ascii_latin(f["properties"].get("shapeName") or "")
    g = vsu.repair_polygon_geometry(shape(f["geometry"]))
    if g is not None:
      rp = g.representative_point()
      adm1 = ""
      for vnm_k, vg in geoms["gb_adm1"]["VNM"].items():
        if vg.contains(rp):
          adm1 = vnm_k
          break
      if not adm1:
        adm1 = min(geoms["gb_adm1"]["VNM"].items(), key=lambda t: t[1].distance(rp))[0]
      key_use = f"{nm} ({adm1})" if nm in geoms["vnm_adm2"] else nm
      geoms["vnm_adm2"][key_use] = {"geometry": g, "adm1": adm1, "raw_name": nm}
  print(f"  vnm_adm2: {len(geoms['vnm_adm2'])} districts", flush=True)

  # 5. Philippines 87 Admin-2 units directly from clean gb_PHL_ADM2.geojson
  #    + split Maguindanao into del Norte (incl. Cotabato City) & del Sur for 2023+
  ph2_gj = json.loads((GB_ADM1_DIR / "gb_PHL_ADM2.geojson").read_text(encoding="utf-8"))
  for f in ph2_gj["features"]:
    nm = to_ascii_latin(f["properties"].get("shapeName") or "")
    g = vsu.repair_polygon_geometry(shape(f["geometry"]))
    if g is not None and nm:
      geoms["phl_adm2"][nm] = unary_union([geoms["phl_adm2"][nm], g]).buffer(0) if nm in geoms["phl_adm2"] else g

  if "Maguindanao" in geoms["phl_adm2"]:
    mag_g = geoms["phl_adm2"]["Maguindanao"]
    norte_munis = {
      "barira", "buldon", "datublahtsinsuat", "datuodinsinsuat", "kabuntalan",
      "matanog", "northernkabuntalan", "parang", "northupi", "upi",
      "sultankudarat", "sultanmastura", "talitay", "cotabatocity",
    }
    ph3_gj = json.loads((SHARED_GB / "gb_PHL_ADM3.geojson").read_text(encoding="utf-8"))
    n_parts, s_parts = [], []
    if "Cotabato City" in geoms["phl_adm2"]:
      n_parts.append(geoms["phl_adm2"]["Cotabato City"])
    for f in ph3_gj["features"]:
      mnm = to_ascii_latin(f["properties"].get("shapeName") or "")
      mg = vsu.repair_polygon_geometry(shape(f["geometry"]))
      if mg is None:
        continue
      rp = mg.representative_point()
      if mag_g.buffer(0.01).contains(rp):
        if norm_key(mnm) in norte_munis:
          n_parts.append(mg)
        else:
          s_parts.append(mg)
    if n_parts and s_parts:
      geoms["phl_adm2"]["Maguindanao del Norte"] = vsu.repair_polygon_geometry(unary_union(n_parts))
      geoms["phl_adm2"]["Maguindanao del Sur"] = vsu.repair_polygon_geometry(unary_union(s_parts))
  print(f"  phl_adm2: {len(geoms['phl_adm2'])} clean GeoBoundaries ADM2 provinces/districts", flush=True)

  # 6. Indonesia 519 kab/kota (excl. Papua)
  import openpyxl
  id_parent = {}
  wb = openpyxl.load_workbook(CENSUS_CACHE / "hdx_idn_idn_adminboundaries_tabulardata.xlsx", read_only=True, data_only=True)
  ws = wb["ADM2"]
  for row in list(ws.iter_rows(values_only=True))[1:]:
    if row and len(row) > 5 and row[0] and row[5]:
      id_parent[norm_key(row[0])] = to_ascii_latin(row[5])
  wb.close()
  id_gj = json.loads((SHARED_GB / "gb_IDN_ADM2.geojson").read_text(encoding="utf-8"))
  for f in id_gj["features"]:
    nm = to_ascii_latin(f["properties"].get("shapeName") or "")
    adm1 = id_parent.get(norm_key(nm), "")
    if "papua" in adm1.lower():
      continue
    g = vsu.repair_polygon_geometry(shape(f["geometry"]))
    if g is not None:
      geoms["idn_adm2"][nm] = {"geometry": g, "adm1": adm1}
  print(f"  idn_adm2: {len(geoms['idn_adm2'])} regencies/cities", flush=True)

  with open(out_pkl, "wb") as fh:
    pickle.dump(geoms, fh, protocol=pickle.HIGHEST_PROTOCOL)
  return geoms


if __name__ == "__main__":
  parse_atlas_cache()
  parse_ohm_geoms()
  parse_vt1930()
  parse_modern_geoms()
  print("=== ALL MANDALA HGIS CACHES BUILT ===", flush=True)
