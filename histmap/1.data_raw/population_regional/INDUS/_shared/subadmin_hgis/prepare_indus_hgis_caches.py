"""Prepares cached HGIS geometry border-pools and census enumerations for INDUS.

Outputs under `_shared/subadmin_hgis/`:
  - `parsed/atlas_sa_cache.pkl` (atlas_dejure & atlas_defacto South Asia polities)
  - `parsed/modern_geoms.pkl` (repaired modern & historical state/province/district polygons)
  - `enumerations/indus_enumerations.json` (Census of India 1881-2026, Pakistan, Bangladesh,
    Sri Lanka, Nepal, Bhutan, Maldives official enumerations & projections)
"""

import csv
import json
import os
import pathlib
import pickle
import re
import sys
import unicodedata

import openpyxl
import shapefile
from shapely.geometry import shape
from shapely.ops import unary_union

SCRIPT_DIR = pathlib.Path(__file__).resolve().parent
INDUS_DIR = SCRIPT_DIR.parents[1]
REGIONAL_DIR = INDUS_DIR.parent
SVEA_ROOT = REGIONAL_DIR.parent.parent.parent
sys.path.insert(0, str(REGIONAL_DIR / "_shared"))

import viscount_subadmin_utils as vsu

RAW_DIR = SCRIPT_DIR / "raw_sources"
PARSED_DIR = SCRIPT_DIR / "parsed"
ENUM_DIR = SCRIPT_DIR / "enumerations"
CENSUS_CACHE = INDUS_DIR / "_shared/_census_cache"
SHARED_GB = REGIONAL_DIR / "_shared/_gis_cache/global_municipal_boundaries"
ATLAS_DEJURE_DIR = SVEA_ROOT / "saves/.cache/atlas_dejure"
ATLAS_DEFACTO_DIR = SVEA_ROOT / "saves/.cache/atlas_defacto"

PARSED_DIR.mkdir(parents=True, exist_ok=True)
ENUM_DIR.mkdir(parents=True, exist_ok=True)


def norm_key(arg0_text):
  """Normalises administrative names for deterministic dictionary matching."""
  s = unicodedata.normalize("NFKD", str(arg0_text or "")).encode("ascii", "ignore").decode("ascii")
  s = s.lower().strip()
  s = re.sub(r"[^a-z0-9]+", "", s)
  return s


def to_ascii_latin(arg0_text):
  """Converts Latin diacritics cleanly into ASCII Latin transliteration."""
  s = unicodedata.normalize("NFKD", str(arg0_text or "")).encode("ascii", "ignore").decode("ascii")
  return re.sub(r"\s+", " ", s).strip()


def is_leap_year(arg0_y):
  y = int(arg0_y)
  bc_leaps = {-45, -42, -39, -36, -33, -30, -27, -24, -21, -18, -15, -12, -9}
  if y < 0:
    if y <= -46:
      return (y % 4 == 0)
    return y in bc_leaps
  if y <= 45:
    return False
  return (y % 4 == 0 and y % 100 != 0) or (y % 400 == 0)


def ts_to_year_exact(arg0_ts):
  """Exact conversion of SVEA minute-epoch timestamps to calendar year."""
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
  """Extracts a clean short Latin polity name from atlas metadata description."""
  desc = str(arg0_desc or "").strip()
  first_line = desc.split("\n")[0].strip()
  if arg1_layer == "atlas_dejure":
    nm = re.sub(r"^Simplified Polity:\s*", "", first_line, flags=re.I).strip()
    nm = re.sub(r"\s*\([^)]*\)$", "", nm).strip() or nm
    return to_ascii_latin(nm)
  m = re.match(
    r"^(.*?)(?:,\s*(?:historically|also|known)|"
    r"\s+(?:was|were|is|are|constituted|entered|governed|dominated|ruled|exercised|"
    r"experienced|fell|emerged|operated|consolidated|comprised|under\s+British|became)\b)",
    first_line,
  )
  nm = m.group(1).strip() if m else first_line[:45].strip()
  nm = re.sub(r"^The\s+", "", nm)
  nm = nm.rstrip(".,;:")
  return to_ascii_latin(nm)


def geom_intersects_indus_bbox(arg0_geom_dict):
  """Fast bbox prefilter for South Asia (lon 60..99, lat -1..38)."""
  coords = arg0_geom_dict.get("coordinates")
  if not coords:
    return False
  stack = [coords]
  while stack:
    cur = stack.pop()
    if isinstance(cur, (list, tuple)) and cur:
      if isinstance(cur[0], (int, float)) and len(cur) >= 2:
        lon, lat = cur[0], cur[1]
        if 60.0 <= lon <= 99.0 and -1.0 <= lat <= 38.0:
          return True
      else:
        stack.extend(cur)
  return False


def parse_atlas_cache():
  """Parses atlas_dejure and atlas_defacto South Asia polities into fast pickle."""
  out_pkl = PARSED_DIR / "atlas_sa_cache.pkl"
  if out_pkl.exists():
    print(f"[cache] Reusing {out_pkl}", flush=True)
    return pickle.load(open(out_pkl, "rb"))

  from shapely.geometry import box
  sa_clip = box(60.0, -1.5, 99.0, 38.0)
  skip_tokens = (
    "abbasid", "umayyad", "sasanian", "seleucid", "macedon", "mongol", "timurid",
    "persia", "qajar", "safavid", "qing", "han ", "tang ", "russia", "soviet",
    "khiva", "bukhara", "kokand", "khotan", "kara-khanid", "turkic", "dutch east indies",
    "ganden phodrang", "tibet", "toungoo", "konbaung", "ava kingdom", "pyu ", "thaton",
    "dvaravati", "lan na", "siam", "oman", "srivijaya", "malacca", "shan state",
  )

  result = {}
  for layer_name, folder in [("atlas_dejure", ATLAS_DEJURE_DIR), ("atlas_defacto", ATLAS_DEFACTO_DIR)]:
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
          in_sa = False
          for ts, entries in hist.items():
            yr = ts_to_year_exact(ts)
            ents = entries if isinstance(entries, list) else [entries]
            geom_obj = None
            for ent in ents:
              if not isinstance(ent, dict):
                continue
              g = ent.get("feature", {}).get("geometry") if "feature" in ent else ent
              if isinstance(g, dict) and g.get("coordinates"):
                if geom_intersects_indus_bbox(g):
                  in_sa = True
                  try:
                    raw_g = shape(g)
                    if not raw_g.is_valid:
                      raw_g = raw_g.buffer(0)
                    clipped = raw_g.intersection(sa_clip)
                    geom_obj = vsu.repair_polygon_geometry(clipped)
                  except Exception:
                    geom_obj = None
                break
            kfs.append((yr, geom_obj))
          if not in_sa:
            continue
          kfs.sort(key=lambda x: x[0])
          if not name:
            name = f"Polity_{gid}"
          polities.append({
            "gid": str(gid),
            "name": name,
            "layer": layer_name,
            "keyframes": kfs,
          })
    result[layer_name] = polities
    print(f"[atlas] Parsed {layer_name}: {len(polities)} South Asia polities", flush=True)

  with open(out_pkl, "wb") as fh:
    pickle.dump(result, fh, protocol=pickle.HIGHEST_PROTOCOL)
  return result


def load_consolidated_india_2011():
  """Loads dm_2011_Dist.shp and merges tiny urban sub-districts to avoid <4px slivers."""
  sf = shapefile.Reader(str(RAW_DIR / "dm_2011_Dist.shp"))
  delhi_geoms = []
  mumbai_geoms = []
  pudu_geoms = []
  daman_diu_geoms = []
  dists = []

  for sr in sf.iterShapeRecords():
    dname = str(sr.record[0]).strip()
    sname = str(sr.record[1]).strip()
    ccode = int(sr.record[4]) if sr.record[4] else 0
    if dname == "Data Not Available":
      continue
    g = vsu.repair_polygon_geometry(shape(sr.shape.__geo_interface__))
    if g is None:
      continue
    if sname == "NCT of Delhi":
      delhi_geoms.append(g)
    elif sname == "Maharashtra" and dname in ("Mumbai", "Mumbai Suburban"):
      mumbai_geoms.append(g)
    elif sname == "Puducherry":
      pudu_geoms.append(g)
    elif sname == "Daman & Diu":
      daman_diu_geoms.append(g)
    else:
      dists.append({
        "censuscode": ccode,
        "district": dname,
        "state": sname,
        "geometry": g,
        "is_city_state": dname in ("Chennai", "Hyderabad", "Kolkata", "Chandigarh"),
        "is_island": sname in ("Andaman & Nicobar Island", "Lakshadweep"),
      })

  dists.append({
    "censuscode": 9007,
    "district": "Delhi",
    "state": "NCT of Delhi",
    "geometry": unary_union(delhi_geoms).buffer(0),
    "is_city_state": True,
    "is_island": False,
  })
  dists.append({
    "censuscode": 9519,
    "district": "Greater Mumbai",
    "state": "Maharashtra",
    "geometry": unary_union(mumbai_geoms).buffer(0),
    "is_city_state": True,
    "is_island": False,
  })
  dists.append({
    "censuscode": 9034,
    "district": "Puducherry",
    "state": "Puducherry",
    "geometry": unary_union(pudu_geoms).buffer(0),
    "is_city_state": True,
    "is_island": False,
  })
  dists.append({
    "censuscode": 9025,
    "district": "Daman and Diu",
    "state": "Daman & Diu",
    "geometry": unary_union(daman_diu_geoms).buffer(0),
    "is_city_state": True,
    "is_island": False,
  })
  return dists


def load_consolidated_india_2001():
  """Loads dm_2001_Dist.shp and merges tiny urban sub-districts cleanly."""
  sf = shapefile.Reader(str(RAW_DIR / "dm_2001_Dist.shp"))
  delhi_geoms = []
  mumbai_geoms = []
  pudu_geoms = []
  daman_diu_geoms = []
  dists = []

  for sr in sf.iterShapeRecords():
    dname = str(sr.record[3]).strip()
    sname = str(sr.record[0]).strip()
    sc = str(sr.record[1]).strip()
    dc = str(sr.record[2]).strip()
    if not sc.isdigit() or sc == "99" or dc == "99" or "Not Available" in dname:
      continue
    g = vsu.repair_polygon_geometry(shape(sr.shape.__geo_interface__))
    if g is None:
      continue
    sci, dci = int(sc), int(dc)
    if "delhi" in sname.lower():
      delhi_geoms.append(g)
    elif sname == "Maharashtra" and "Mumbai" in dname:
      mumbai_geoms.append(g)
    elif sname in ("Pondicherry", "Puducherry"):
      pudu_geoms.append(g)
    elif sname == "Daman & Diu":
      daman_diu_geoms.append(g)
    else:
      dists.append({
        "state_code": sci,
        "district_code": dci,
        "district": dname,
        "state": sname,
        "geometry": g,
        "is_city_state": dname in ("Chennai", "Hyderabad", "Kolkata", "Chandigarh"),
        "is_island": "Andaman" in sname or "Lakshadweep" in sname,
      })

  dists.append({
    "state_code": 7,
    "district_code": 999,
    "district": "Delhi",
    "state": "Delhi",
    "geometry": unary_union(delhi_geoms).buffer(0),
    "is_city_state": True,
    "is_island": False,
  })
  dists.append({
    "state_code": 27,
    "district_code": 999,
    "district": "Greater Mumbai",
    "state": "Maharashtra",
    "geometry": unary_union(mumbai_geoms).buffer(0),
    "is_city_state": True,
    "is_island": False,
  })
  dists.append({
    "state_code": 34,
    "district_code": 999,
    "district": "Pondicherry",
    "state": "Pondicherry",
    "geometry": unary_union(pudu_geoms).buffer(0),
    "is_city_state": True,
    "is_island": False,
  })
  dists.append({
    "state_code": 25,
    "district_code": 999,
    "district": "Daman and Diu",
    "state": "Daman & Diu",
    "geometry": unary_union(daman_diu_geoms).buffer(0),
    "is_city_state": True,
    "is_island": False,
  })
  return dists


def build_modern_and_historical_geoms():
  """Builds clean dissolved geometries for modern & historical regional units."""
  out_pkl = PARSED_DIR / "modern_geoms.pkl"

  ind2011 = load_consolidated_india_2011()
  ind2001 = load_consolidated_india_2001()

  # District lookup helper on raw dm_2011_Dist for exact state/province dissolutions
  sf11 = shapefile.Reader(str(RAW_DIR / "dm_2011_Dist.shp"))
  raw_ind_by_st_dist = {}
  raw_ind_by_st = {}
  for sr in sf11.iterShapeRecords():
    dname = str(sr.record[0]).strip()
    sname = str(sr.record[1]).strip()
    if dname == "Data Not Available":
      continue
    g = vsu.repair_polygon_geometry(shape(sr.shape.__geo_interface__))
    if g is None:
      continue
    raw_ind_by_st_dist[(sname, dname)] = g
    raw_ind_by_st.setdefault(sname, []).append(g)

  def union_ind_dists(arg0_state, arg1_dist_names=None):
    if arg1_dist_names is None:
      gs = raw_ind_by_st.get(arg0_state, [])
    else:
      gs = [raw_ind_by_st_dist[(arg0_state, d)] for d in arg1_dist_names if (arg0_state, d) in raw_ind_by_st_dist]
    return vsu.repair_polygon_geometry(unary_union(gs).buffer(0)) if gs else None

  # Exact regional sub-components of India for 1947-2026 & British India
  TELANGANA_DISTS = [
    "Adilabad", "Hyderabad", "Karimnagar", "Khammam", "Mahbubnagar",
    "Medak", "Nalgonda", "Nizamabad", "Rangareddy", "Warangal",
  ]
  ANDHRA_COASTAL_DISTS = [d for d, _ in [(k[1], k[0]) for k in raw_ind_by_st_dist if k[0] == "Andhra Pradesh"] if d not in TELANGANA_DISTS]
  VIDARBHA_DISTS = [
    "Akola", "Amravati", "Bhandara", "Buldana", "Chandrapur",
    "Garhchiroli", "Gondiya", "Nagpur", "Wardha", "Washim", "Yavatmal",
  ]
  MARATHWADA_DISTS = [
    "Aurangabad", "Bid", "Hingoli", "Jalna", "Latur", "Nanded", "Osmanabad", "Parbhani",
  ]
  BOMBAY_MH_DISTS = [d for d, _ in [(k[1], k[0]) for k in raw_ind_by_st_dist if k[0] == "Maharashtra"] if d not in VIDARBHA_DISTS and d not in MARATHWADA_DISTS]
  SAURASHTRA_DISTS = [
    "Amreli", "Bhavnagar", "Jamnagar", "Junagadh", "Porbandar", "Rajkot", "Surendranagar",
  ]
  KUTCH_DISTS = ["Kachchh"]
  BOMBAY_GJ_DISTS = [d for d, _ in [(k[1], k[0]) for k in raw_ind_by_st_dist if k[0] == "Gujarat"] if d not in SAURASHTRA_DISTS and d not in KUTCH_DISTS]
  HYD_KALYANA_DISTS = ["Bidar", "Gulbarga", "Raichur", "Koppal", "Yadgir"]
  BOMBAY_KA_DISTS = ["Bagalkot", "Belgaum", "Bijapur", "Dharwad", "Gadag", "Haveri", "Uttara Kannada"]
  MADRAS_KA_DISTS = ["Bellary", "Dakshina Kannada", "Udupi"]
  COORG_DISTS = ["Kodagu"]
  OLD_MYSORE_DISTS = [d for d, _ in [(k[1], k[0]) for k in raw_ind_by_st_dist if k[0] == "Karnataka"] if d not in (HYD_KALYANA_DISTS + BOMBAY_KA_DISTS + MADRAS_KA_DISTS + COORG_DISTS)]
  MALABAR_KL_DISTS = ["Kannur", "Kasaragod", "Kozhikode", "Malappuram", "Palakkad", "Wayanad"]
  TRAVANCORE_COCHIN_DISTS = [d for d, _ in [(k[1], k[0]) for k in raw_ind_by_st_dist if k[0] == "Kerala"] if d not in MALABAR_KL_DISTS]
  PEPSU_PB_DISTS = ["Barnala", "Bathinda", "Faridkot", "Fatehgarh Sahib", "Kapurthala", "Mansa", "Patiala", "Sangrur"]
  PEPSU_HR_DISTS = ["Jind", "Mahendragarh"]
  EAST_PUNJAB_PB_DISTS = [d for d, _ in [(k[1], k[0]) for k in raw_ind_by_st_dist if k[0] == "Punjab"] if d not in PEPSU_PB_DISTS]
  EAST_PUNJAB_HR_DISTS = [d for d, _ in [(k[1], k[0]) for k in raw_ind_by_st_dist if k[0] == "Haryana"] if d not in PEPSU_HR_DISTS]
  KANGRA_HP_DISTS = ["Hamirpur", "Kangra", "Kullu", "Lahul & Spiti", "Una"]
  BILASPUR_HP_DISTS = ["Bilaspur"]
  OLD_HP_DISTS = [d for d, _ in [(k[1], k[0]) for k in raw_ind_by_st_dist if k[0] == "Himachal Pradesh"] if d not in KANGRA_HP_DISTS and d not in BILASPUR_HP_DISTS]
  VINDHYA_DISTS = ["Chhatarpur", "Datia", "Panna", "Rewa", "Satna", "Shahdol", "Sidhi", "Singrauli", "Tikamgarh", "Umaria", "Anuppur"]
  BHOPAL_DISTS = ["Bhopal", "Raisen", "Sehore"]
  MADHYA_BHARAT_DISTS = [
    "Alirajpur", "Ashoknagar", "Barwani", "Bhind", "Dewas", "Dhar", "Guna", "Gwalior",
    "Indore", "Jhabua", "Mandsaur", "Morena", "Neemuch", "Rajgarh", "Ratlam", "Shajapur",
    "Sheopur", "Shivpuri", "Ujjain", "Vidisha", "West Nimar",
  ]
  CP_MP_DISTS = [d for d, _ in [(k[1], k[0]) for k in raw_ind_by_st_dist if k[0] == "Madhya Pradesh"] if d not in (VINDHYA_DISTS + BHOPAL_DISTS + MADHYA_BHARAT_DISTS)]
  LADAKH_DISTS = ["Kargil", "Leh (ladakh)"]
  JK_VALLEY_DISTS = [d for d, _ in [(k[1], k[0]) for k in raw_ind_by_st_dist if k[0] == "Jammu & Kashmir"] if d not in LADAKH_DISTS]
  KANYAKUMARI_DISTS = ["Kanniyakumari"]
  MADRAS_TN_DISTS = [d for d, _ in [(k[1], k[0]) for k in raw_ind_by_st_dist if k[0] == "Tamil Nadu"] if d not in KANYAKUMARI_DISTS]
  AJMER_DISTS = ["Ajmer"]
  RAJ_REST_DISTS = [d for d, _ in [(k[1], k[0]) for k in raw_ind_by_st_dist if k[0] == "Rajasthan"] if d not in AJMER_DISTS]

  ind_parts = {
    "telangana": union_ind_dists("Andhra Pradesh", TELANGANA_DISTS),
    "andhra_coastal": union_ind_dists("Andhra Pradesh", ANDHRA_COASTAL_DISTS),
    "andhra_pradesh_undiv": union_ind_dists("Andhra Pradesh"),
    "vidarbha": union_ind_dists("Maharashtra", VIDARBHA_DISTS),
    "marathwada": union_ind_dists("Maharashtra", MARATHWADA_DISTS),
    "bombay_mh": union_ind_dists("Maharashtra", BOMBAY_MH_DISTS),
    "maharashtra": union_ind_dists("Maharashtra"),
    "saurashtra": union_ind_dists("Gujarat", SAURASHTRA_DISTS),
    "kutch": union_ind_dists("Gujarat", KUTCH_DISTS),
    "bombay_gj": union_ind_dists("Gujarat", BOMBAY_GJ_DISTS),
    "gujarat": union_ind_dists("Gujarat"),
    "hyd_kalyana": union_ind_dists("Karnataka", HYD_KALYANA_DISTS),
    "bombay_ka": union_ind_dists("Karnataka", BOMBAY_KA_DISTS),
    "madras_ka": union_ind_dists("Karnataka", MADRAS_KA_DISTS),
    "coorg": union_ind_dists("Karnataka", COORG_DISTS),
    "old_mysore": union_ind_dists("Karnataka", OLD_MYSORE_DISTS),
    "karnataka": union_ind_dists("Karnataka"),
    "malabar": union_ind_dists("Kerala", MALABAR_KL_DISTS),
    "travancore_cochin": unary_union([g for g in [union_ind_dists("Kerala", TRAVANCORE_COCHIN_DISTS), union_ind_dists("Tamil Nadu", KANYAKUMARI_DISTS)] if g]).buffer(0),
    "kerala": union_ind_dists("Kerala"),
    "madras_tn": union_ind_dists("Tamil Nadu", MADRAS_TN_DISTS),
    "tamil_nadu": union_ind_dists("Tamil Nadu"),
    "pepsu": unary_union([g for g in [union_ind_dists("Punjab", PEPSU_PB_DISTS), union_ind_dists("Haryana", PEPSU_HR_DISTS)] if g]).buffer(0),
    "east_punjab_1951": unary_union([g for g in [union_ind_dists("Punjab", EAST_PUNJAB_PB_DISTS), union_ind_dists("Haryana", EAST_PUNJAB_HR_DISTS), union_ind_dists("Himachal Pradesh", KANGRA_HP_DISTS), union_ind_dists("Chandigarh")] if g]).buffer(0),
    "punjab_1956": unary_union([g for g in [union_ind_dists("Punjab"), union_ind_dists("Haryana"), union_ind_dists("Himachal Pradesh", KANGRA_HP_DISTS), union_ind_dists("Chandigarh")] if g]).buffer(0),
    "punjab": union_ind_dists("Punjab"),
    "haryana": union_ind_dists("Haryana"),
    "chandigarh": union_ind_dists("Chandigarh"),
    "bilaspur": union_ind_dists("Himachal Pradesh", BILASPUR_HP_DISTS),
    "old_hp": union_ind_dists("Himachal Pradesh", OLD_HP_DISTS),
    "hp_1954": unary_union([g for g in [union_ind_dists("Himachal Pradesh", OLD_HP_DISTS), union_ind_dists("Himachal Pradesh", BILASPUR_HP_DISTS)] if g]).buffer(0),
    "himachal_pradesh": union_ind_dists("Himachal Pradesh"),
    "vindhya_pradesh": union_ind_dists("Madhya Pradesh", VINDHYA_DISTS),
    "bhopal": union_ind_dists("Madhya Pradesh", BHOPAL_DISTS),
    "madhya_bharat": union_ind_dists("Madhya Pradesh", MADHYA_BHARAT_DISTS),
    "cp_mp": union_ind_dists("Madhya Pradesh", CP_MP_DISTS),
    "madhya_pradesh_undiv": unary_union([g for g in [union_ind_dists("Madhya Pradesh"), union_ind_dists("Chhattisgarh")] if g]).buffer(0),
    "madhya_pradesh": union_ind_dists("Madhya Pradesh"),
    "chhattisgarh": union_ind_dists("Chhattisgarh"),
    "ajmer": union_ind_dists("Rajasthan", AJMER_DISTS),
    "rajasthan_1951": union_ind_dists("Rajasthan", RAJ_REST_DISTS),
    "rajasthan": union_ind_dists("Rajasthan"),
    "uttar_pradesh_undiv": unary_union([g for g in [union_ind_dists("Uttar Pradesh"), union_ind_dists("Uttarakhand")] if g]).buffer(0),
    "uttar_pradesh": union_ind_dists("Uttar Pradesh"),
    "uttarakhand": union_ind_dists("Uttarakhand"),
    "bihar_undiv": unary_union([g for g in [union_ind_dists("Bihar"), union_ind_dists("Jharkhand")] if g]).buffer(0),
    "bihar": union_ind_dists("Bihar"),
    "jharkhand": union_ind_dists("Jharkhand"),
    "west_bengal": union_ind_dists("West Bengal"),
    "odisha": union_ind_dists("Odisha"),
    "assam_undiv": unary_union([g for g in [union_ind_dists("Assam"), union_ind_dists("Meghalaya"), union_ind_dists("Mizoram"), union_ind_dists("Nagaland"), union_ind_dists("Arunanchal Pradesh")] if g]).buffer(0),
    "assam_1963": unary_union([g for g in [union_ind_dists("Assam"), union_ind_dists("Meghalaya"), union_ind_dists("Mizoram"), union_ind_dists("Arunanchal Pradesh")] if g]).buffer(0),
    "assam": union_ind_dists("Assam"),
    "nagaland": union_ind_dists("Nagaland"),
    "meghalaya": union_ind_dists("Meghalaya"),
    "mizoram": union_ind_dists("Mizoram"),
    "arunachal_pradesh": union_ind_dists("Arunanchal Pradesh"),
    "manipur": union_ind_dists("Manipur"),
    "tripura": union_ind_dists("Tripura"),
    "sikkim": union_ind_dists("Sikkim"),
    "delhi": union_ind_dists("NCT of Delhi"),
    "goa": union_ind_dists("Goa"),
    "daman_diu": union_ind_dists("Daman & Diu"),
    "dnh": union_ind_dists("Dadara & Nagar Havelli"),
    "goa_daman_diu": unary_union([g for g in [union_ind_dists("Goa"), union_ind_dists("Daman & Diu")] if g]).buffer(0),
    "dnh_dd": unary_union([g for g in [union_ind_dists("Dadara & Nagar Havelli"), union_ind_dists("Daman & Diu")] if g]).buffer(0),
    "puducherry": union_ind_dists("Puducherry"),
    "andaman_nicobar": union_ind_dists("Andaman & Nicobar Island"),
    "lakshadweep": union_ind_dists("Lakshadweep"),
    "oudh_1856": union_ind_dists("Uttar Pradesh", ["Kheri", "Sitapur", "Hardoi", "Unnao", "Lucknow", "Bara Banki", "Rae Bareli", "Bahraich", "Shrawasti", "Balrampur", "Gonda", "Faizabad", "Ambedkar Nagar", "Sultanpur", "Pratapgarh"]),
    "jk_undiv": union_ind_dists("Jammu & Kashmir"),
    "jk_ut": union_ind_dists("Jammu & Kashmir", JK_VALLEY_DISTS),
    "ladakh_ut": union_ind_dists("Jammu & Kashmir", LADAKH_DISTS),
  }

  # Pakistan ADM2 + ADM1
  gj_pak2 = json.load(open(RAW_DIR / "gb_PAK_ADM2.geojson", "r", encoding="utf-8"))
  pak_adm2 = []
  for f in gj_pak2["features"]:
    g = vsu.repair_polygon_geometry(shape(f["geometry"]))
    if g:
      pak_adm2.append({"name": f["properties"]["shapeName"], "geometry": g})

  gj_pak1 = json.load(open(RAW_DIR / "gb_PAK_ADM1.geojson", "r", encoding="utf-8"))
  pak_adm1 = {}
  for f in gj_pak1["features"]:
    nm = f["properties"]["shapeName"]
    g = vsu.repair_polygon_geometry(shape(f["geometry"]))
    if g:
      pak_adm1[nm] = g

  # Split FATA out of gb_PAK_ADM2 cleanly for pre-2018 Pakistan
  FATA_NAMES = {"Bajaur", "Khyber", "Kurram", "Mohmand", "North Waziristan", "Orakzai", "South Waziristan"}
  fata_geom = unary_union([u["geometry"] for u in pak_adm2 if u["name"] in FATA_NAMES]).buffer(0)
  pak_adm1["FATA"] = fata_geom
  if "Khyber Pakhtunkhwa" in pak_adm1:
    kp_no_fata = vsu.repair_polygon_geometry(pak_adm1["Khyber Pakhtunkhwa"].difference(fata_geom))
    if kp_no_fata:
      pak_adm1["KPK_pre2018"] = kp_no_fata

  # Bangladesh ADM2 (64 Zilas) + Historical Divisions
  gj_bgd2 = json.load(open(RAW_DIR / "gb_BGD_ADM2.geojson", "r", encoding="utf-8"))
  bgd_adm2 = []
  bgd_by_name = {}
  for f in gj_bgd2["features"]:
    nm = f["properties"]["shapeName"]
    g = vsu.repair_polygon_geometry(shape(f["geometry"]))
    if g:
      bgd_adm2.append({"name": nm, "geometry": g})
      bgd_by_name[nm] = g

  BGD_DIV_ZILA = {
    "Barisal": ["Barguna", "Barisal", "Bhola", "Jhalokati", "Patuakhali", "Pirojpur"],
    "Chittagong": ["Bandarban", "Brahamanbaria", "Chandpur", "Chittagong", "Comilla", "Cox's Bazar", "Feni", "Khagrachhari", "Lakshmipur", "Noakhali", "Rangamati"],
    "Sylhet": ["Habiganj", "Maulvibazar", "Sunamganj", "Sylhet"],
    "Dhaka": ["Dhaka", "Faridpur", "Gazipur", "Gopalganj", "Kishoreganj", "Madaripur", "Manikganj", "Munshiganj", "Narayanganj", "Narsingdi", "Rajbari", "Shariatpur", "Tangail"],
    "Mymensingh": ["Jamalpur", "Mymensingh", "Netrakona", "Sherpur"],
    "Khulna": ["Bagerhat", "Chuadanga", "Jessore", "Jhenaidah", "Khulna", "Kushtia", "Magura", "Meherpur", "Narail", "Satkhira"],
    "Rajshahi": ["Bogra", "Joypurhat", "Naogaon", "Natore", "Nawabganj", "Pabna", "Rajshahi", "Sirajganj"],
    "Rangpur": ["Dinajpur", "Gaibandha", "Kurigram", "Lalmonirhat", "Nilphamari", "Panchagarh", "Rangpur", "Thakurgaon"],
  }
  bgd_divs = {k: unary_union([bgd_by_name[z] for z in zs if z in bgd_by_name]).buffer(0) for k, zs in BGD_DIV_ZILA.items()}

  BGD_HIST_REGIONS = {
    "Barisal": ["Barguna", "Barisal", "Bhola", "Jhalokati", "Pirojpur"],
    "Patuakhali": ["Patuakhali"],
    "Bogra": ["Bogra", "Joypurhat"],
    "Chittagong": ["Chittagong", "Cox's Bazar"],
    "Chittagong Hill Tracts": ["Bandarban", "Khagrachhari", "Rangamati"],
    "Comilla": ["Brahamanbaria", "Chandpur", "Comilla"],
    "Dhaka": ["Dhaka", "Gazipur", "Manikganj", "Munshiganj", "Narayanganj", "Narsingdi"],
    "Dinajpur": ["Dinajpur", "Panchagarh", "Thakurgaon"],
    "Faridpur": ["Faridpur", "Gopalganj", "Madaripur", "Rajbari", "Shariatpur"],
    "Jessore": ["Jessore", "Jhenaidah", "Magura", "Narail"],
    "Khulna": ["Bagerhat", "Khulna", "Satkhira"],
    "Kushtia": ["Chuadanga", "Kushtia", "Meherpur"],
    "Mymensingh": ["Jamalpur", "Kishoreganj", "Mymensingh", "Netrakona", "Sherpur"],
    "Noakhali": ["Feni", "Lakshmipur", "Noakhali"],
    "Pabna": ["Pabna", "Sirajganj"],
    "Rajshahi": ["Naogaon", "Natore", "Nawabganj", "Rajshahi"],
    "Rangpur": ["Gaibandha", "Kurigram", "Lalmonirhat", "Nilphamari", "Rangpur"],
    "Sylhet": ["Habiganj", "Maulvibazar", "Sunamganj", "Sylhet"],
    "Tangail": ["Tangail"],
  }
  bgd_regions = {k: unary_union([bgd_by_name[z] for z in zs if z in bgd_by_name]).buffer(0) for k, zs in BGD_HIST_REGIONS.items()}

  # Sri Lanka ADM2 (25 districts) + 9 Provinces
  gj_lka2 = json.load(open(SHARED_GB / "gb_LKA_ADM2.geojson", "r", encoding="utf-8"))
  lka_adm2 = []
  lka_by_name = {}
  for f in gj_lka2["features"]:
    nm = f["properties"]["shapeName"]
    g = vsu.repair_polygon_geometry(shape(f["geometry"]))
    if g:
      lka_adm2.append({"name": nm, "geometry": g})
      lka_by_name[nm] = g

  LKA_PROV_DIST = {
    "Western": ["Colombo District", "Gampaha District", "Kalutara District"],
    "Central": ["Kandy District", "Matale District", "Nuwara Eliya District"],
    "Southern": ["Galle District", "Matara District", "Hambantota District"],
    "Northern": ["Jaffna District", "Kilinochchi District", "Mannar District", "Vavuniya District", "Mullaitivu District"],
    "Eastern": ["Batticaloa District", "Ampara District", "Trincomalee District"],
    "North Western": ["Kurunegala District", "Puttalam District"],
    "North Central": ["Anuradhapura District", "Polonnaruwa District"],
    "Uva": ["Badulla District", "Monaragala District"],
    "Sabaragamuwa": ["Ratnapura District", "Kegalle District"],
  }
  lka_provs = {k: unary_union([lka_by_name[d] for d in ds if d in lka_by_name]).buffer(0) for k, ds in LKA_PROV_DIST.items()}

  # Nepal 7 Provinces & 5 Development Regions (dissolved from 75 canonical districts)
  # Fix 5 mislabeled features in geoBoundaries gb_NPL_ADM2.geojson verified against GeoNames ADM2 centroids
  gj_npl2 = json.load(open(RAW_DIR / "gb_NPL_ADM2.geojson", "r", encoding="utf-8"))
  npl_by_dist = {}
  for f in gj_npl2["features"]:
    nm = f["properties"]["shapeName"]
    g = vsu.repair_polygon_geometry(shape(f["geometry"]))
    if g is None:
      continue
    cx = g.centroid.x
    if nm == "Saptari" and cx < 86.5:
      nm = "Siraha"
    elif nm == "Bara" and cx < 84.9:
      nm = "Parsa"
    elif nm == "Nawalapur" and cx < 83.55:
      nm = "Rupandehi"
    elif nm == "Jajarkot" and cx < 81.95:
      nm = "Dailekh"
    elif nm == "Rukum_W" and cx < 82.35:
      nm = "Jajarkot"
    elif nm == "Rukum_E":
      nm = "Rukum"
    npl_disp_fix = {
      "Synagja": "Syangja",
      "Dadeidhura": "Dadeldhura",
      "Baijura": "Bajura",
      "Kabherepalanchok": "Kavrepalanchok",
      "Chitawan": "Chitwan",
      "Makawanpur": "Makwanpur",
      "Kapilbastu": "Kapilvastu",
      "Dhanusha": "Dhanusa",
      "Tanahu": "Tanahun",
      "Terhathum": "Tehrathum",
    }
    nm = npl_disp_fix.get(nm, nm)
    npl_by_dist[nm] = g

  NPL_DEV_DISTS = {
    "Eastern": ["Bhojpur", "Dhankuta", "Ilam", "Jhapa", "Khotang", "Morang", "Okhaldhunga", "Panchthar", "Sankhuwasabha", "Saptari", "Siraha", "Solukhumbu", "Sunsari", "Taplejung", "Tehrathum", "Udayapur"],
    "Central": ["Bara", "Bhaktapur", "Chitwan", "Dhading", "Dhanusa", "Dolakha", "Kathmandu", "Kavrepalanchok", "Lalitpur", "Mahottari", "Makwanpur", "Nuwakot", "Parsa", "Ramechhap", "Rasuwa", "Rautahat", "Sarlahi", "Sindhuli", "Sindhupalchok"],
    "Western": ["Arghakhanchi", "Baglung", "Gorkha", "Gulmi", "Kapilvastu", "Kaski", "Lamjung", "Manang", "Mustang", "Myagdi", "Nawalparasi", "Palpa", "Parbat", "Rupandehi", "Syangja", "Tanahun"],
    "Mid-Western": ["Banke", "Bardiya", "Dailekh", "Dang", "Dolpa", "Humla", "Jajarkot", "Jumla", "Kalikot", "Mugu", "Pyuthan", "Rolpa", "Rukum", "Salyan", "Surkhet"],
    "Far-Western": ["Achham", "Baitadi", "Bajhang", "Bajura", "Dadeldhura", "Darchula", "Doti", "Kailali", "Kanchanpur"],
  }
  npl_dev = {k: unary_union([npl_by_dist[d] for d in ds if d in npl_by_dist]).buffer(0) for k, ds in NPL_DEV_DISTS.items()}

  NPL_PROV_DISTS = {
    "Koshi": ["Bhojpur", "Dhankuta", "Ilam", "Jhapa", "Khotang", "Morang", "Okhaldhunga", "Panchthar", "Sankhuwasabha", "Solukhumbu", "Sunsari", "Taplejung", "Tehrathum", "Udayapur"],
    "Madhesh": ["Bara", "Dhanusa", "Mahottari", "Parsa", "Rautahat", "Saptari", "Sarlahi", "Siraha"],
    "Bagmati": ["Bhaktapur", "Chitwan", "Dhading", "Dolakha", "Kathmandu", "Kavrepalanchok", "Lalitpur", "Makwanpur", "Nuwakot", "Ramechhap", "Rasuwa", "Sindhuli", "Sindhupalchok"],
    "Gandaki": ["Baglung", "Gorkha", "Kaski", "Lamjung", "Manang", "Mustang", "Myagdi", "Parbat", "Syangja", "Tanahun"],
    "Lumbini": ["Arghakhanchi", "Banke", "Bardiya", "Dang", "Gulmi", "Kapilvastu", "Nawalparasi", "Palpa", "Pyuthan", "Rolpa", "Rukum", "Rupandehi"],
    "Karnali": ["Dailekh", "Dolpa", "Humla", "Jajarkot", "Jumla", "Kalikot", "Mugu", "Salyan", "Surkhet"],
    "Sudurpashchim": ["Achham", "Baitadi", "Bajhang", "Bajura", "Dadeldhura", "Darchula", "Doti", "Kailali", "Kanchanpur"],
  }
  npl_provs = {k: unary_union([npl_by_dist[d] for d in ds if d in npl_by_dist]).buffer(0) for k, ds in NPL_PROV_DISTS.items()}
  npl_whole = unary_union(list(npl_by_dist.values())).buffer(0)
  npl_adm2 = [{"name": k, "geometry": g} for k, g in sorted(npl_by_dist.items())]

  # Pakistan Divisions (1955-1970 One Unit & 1971-1997 Divisions) built from pak_adm2
  pak_d_norm = {norm_key(u["name"]): u["geometry"] for u in pak_adm2}
  PAK_DIV_MAP = {
    "Peshawar": ["Peshawar", "Charsadda", "Nowshera", "Khyber"],
    "Mardan": ["Mardan", "Swabi"],
    "Hazara": ["Abbottabad", "Battagram", "Haripur", "Kohistan", "Mansehra", "Torghar"],
    "Malakand": ["Buner", "Chitral", "Lower Dir", "Malakand", "Shangla", "Swat", "Upper Dir", "Bajaur"],
    "Kohat": ["Hangu", "Karak", "Kohat", "Kurram", "Orakzai"],
    "Bannu": ["Bannu", "Lakki Marwat", "North Waziristan"],
    "Dera Ismail Khan": ["Dera Ismail Khan", "Tank", "South Waziristan"],
    "Rawalpindi": ["Attock", "Chakwal", "Jhelum", "Rawalpindi"],
    "Sargodha": ["Bhakkar", "Khushab", "Mianwali", "Sargodha"],
    "Faisalabad": ["Chiniot", "Faisalabad", "Jhang", "Toba Tek Singh"],
    "Gujranwala": ["Gujranwala", "Gujrat", "Hafizabad", "Mandi Bahauddin", "Narowal", "Sialkot"],
    "Lahore": ["Kasur", "Lahore", "Nankana Sahib", "Sheikhpura"],
    "Sahiwal": ["Okara", "Pakpattan", "Sahiwal"],
    "Multan": ["Khanewal", "Lodhran", "Multan", "Vihari"],
    "Dera Ghazi Khan": ["Dera Ghazi Khan", "Layyah", "Muzaffargarh", "Rajanpur"],
    "Bahawalpur": ["Bahawalnagar", "Bahawalpur", "Rahim Yar Khan"],
    "Khairpur": ["Khairpur"],
    "Sukkur": ["Ghotki", "Sukkur"],
    "Larkana": ["Jacobabad", "Kashmore", "Larkana", "Qambar Shahdadkot", "Shikarpur"],
    "Shaheed Benazirabad": ["Naushehro Feroze", "Nawabshah", "Sanghar"],
    "Hyderabad": ["Badin", "Dadu", "Hyderabad", "Jamshoro", "Matiari", "Sujawal", "Tando Allahyar", "Tando Muhammad Khan", "Thatta"],
    "Mirpur Khas": ["Mirpurkhas", "Tharparkar", "Umerkot"],
    "Karachi": ["Karachi"],
    "Quetta": ["Chagai", "Nushki", "Pishin", "Qilla Abdullah", "Quetta", "Ziarat"],
    "Zhob": ["Loralai", "Musakhel", "Qilla Saifullah", "Zhob", "Barkhan", "Sherani"],
    "Sibi": ["Dera Bugti", "Kohlu", "Sibi", "Harnai"],
    "Nasirabad": ["Jafarabad", "Jhal Magsi", "Kachhi", "Nasirabad", "Sohbatpur"],
    "Kalat": ["Awaran", "Kalat", "Kharan", "Khuzdar", "Lasbela", "Mastung", "Washuk"],
    "Makran": ["Gwadar", "Kech", "Panjgur"],
  }
  pak_divs = {}
  for div_nm, dlist in PAK_DIV_MAP.items():
    gs = [pak_d_norm[norm_key(d)] for d in dlist if norm_key(d) in pak_d_norm]
    if gs:
      pak_divs[div_nm] = unary_union(gs).buffer(0)

  PAK_ONE_UNIT_MAP = {
    "Peshawar": ["Peshawar", "Mardan", "Hazara", "Malakand", "Kohat"],
    "Dera Ismail Khan": ["Dera Ismail Khan", "Bannu"],
    "Rawalpindi": ["Rawalpindi"],
    "Sargodha": ["Sargodha", "Faisalabad"],
    "Lahore": ["Lahore", "Gujranwala"],
    "Multan": ["Multan", "Sahiwal", "Dera Ghazi Khan"],
    "Bahawalpur": ["Bahawalpur"],
    "Khairpur": ["Khairpur", "Sukkur", "Larkana", "Shaheed Benazirabad"],
    "Hyderabad": ["Hyderabad", "Mirpur Khas"],
    "Karachi": ["Karachi"],
    "Quetta": ["Quetta", "Zhob", "Sibi", "Nasirabad"],
    "Kalat": ["Kalat", "Makran"],
  }
  pak_one_unit_divs = {}
  for div_nm, sub_divs in PAK_ONE_UNIT_MAP.items():
    gs = [pak_divs[sd] for sd in sub_divs if sd in pak_divs]
    if gs:
      pak_one_unit_divs[div_nm] = unary_union(gs).buffer(0)

  # India contemporaneous dissolved districts for 1951, 1961, 1971, 1981, 1991
  wb_prolif = openpyxl.load_workbook(RAW_DIR / "dv_dist_prolif_1951_2024.xlsx", read_only=True, data_only=True)
  prolif_edges = {}
  for i, r in enumerate(wb_prolif["Data"].iter_rows(values_only=True)):
    if i == 0 or not r or len(r) < 5 or not r[0] or not r[1]:
      continue
    s_d, d_d, sy, dy, st = str(r[0]).strip(), str(r[1]).strip(), int(r[2]), int(r[3]), str(r[4]).strip()
    prolif_edges.setdefault(dy, {})[(norm_key(st), norm_key(d_d))] = (st, s_d)
    prolif_edges.setdefault(dy, {}).setdefault(("*", norm_key(d_d)), (st, s_d))

  st_alias = {
    "nctofdelhi": "delhi",
    "andamannicobarisland": "andamannicobarislands",
    "dadaranagarhavelli": "dadraandnagarhaveli",
    "arunanchalpradesh": "arunachalpradesh",
    "odisha": "orissa",
  }
  dist_alias = {
    "bauda": "baudh", "chamrajnagar": "chamarajanagar", "eastnimar": "khandwa",
    "westnimar": "khargone", "garhchiroli": "gadchiroli", "kansiramnagar": "kanshiramnagar",
    "kasaragod": "kasargod", "lawangtlai": "lawngtlai", "maharajganj": "mahrajganj",
    "marigaon": "morigaon", "north24parganas": "northtwentyfourparganas",
    "south24parganas": "southtwentyfourparganas", "pashchimmedinipur": "paschimmedinipur",
    "saranchhapra": "saran", "virudunagar": "virudhunagar", "nagappattinam": "nagapattinam",
    "anuppur": "shahdol", "nicobar": "nicobars", "southandaman": "andamans", "northmiddleandaman": "andamans",
  }
  TELANGANA_SET = set(TELANGANA_DISTS)

  cur_lineage = {}
  for d in ind2011:
    dn, sn, cc = d["district"], d["state"], d["censuscode"]
    if dn in ("Delhi", "Greater Mumbai", "Puducherry", "Daman and Diu"):
      cur_lineage[(cc, dn, sn)] = (norm_key(sn), norm_key(dn), dn)
      continue
    sk = st_alias.get(norm_key(sn), norm_key(sn))
    if sn == "Andhra Pradesh" and dn in TELANGANA_SET:
      sk = "telangana"
    dk = dist_alias.get(norm_key(dn), norm_key(dn))
    cur_lineage[(cc, dn, sn)] = (sk, dk, dn)

  ind_dist_by_decade = {}
  for target_dec in [2001, 1991, 1981, 1971, 1961, 1951]:
    nxt_lineage = {}
    for key, (sk, dk, disp_d) in cur_lineage.items():
      if key[1] in ("Delhi", "Greater Mumbai", "Puducherry", "Daman and Diu"):
        nxt_lineage[key] = (sk, dk, disp_d)
        continue
      lookup_yr = target_dec + 10
      hit = prolif_edges.get(lookup_yr, {}).get((sk, dk))
      if not hit and sk == "andamannicobarislands":
        hit = prolif_edges.get(lookup_yr, {}).get(("andamanandnicobar", dk))
      if hit:
        nxt_lineage[key] = (st_alias.get(norm_key(hit[0]), norm_key(hit[0])), norm_key(hit[1]), hit[1])
      else:
        nxt_lineage[key] = (sk, dk, disp_d)
    cur_lineage = nxt_lineage
    if target_dec <= 1991:
      groups = {}
      d2011_by_cc = {(d["censuscode"], d["district"], d["state"]): d for d in ind2011}
      for key, (g_sk, g_dk, g_dist) in cur_lineage.items():
        rec = d2011_by_cc[key]
        gk = (g_sk, g_dk)
        groups.setdefault(gk, {"dist_name": g_dist, "geoms": [], "components": [], "is_island": rec["is_island"], "is_city_state": rec["is_city_state"]})
        groups[gk]["geoms"].append(rec["geometry"])
        groups[gk]["components"].append({"censuscode": rec["censuscode"], "state": rec["state"], "district": rec["district"]})
        if rec["is_city_state"]:
          groups[gk]["is_city_state"] = True
      ind_dist_by_decade[target_dec] = [
        {
          "key": f"{gk[0]}_{gk[1]}",
          "district": v["dist_name"],
          "components": v["components"],
          "is_island": v["is_island"],
          "is_city_state": v["is_city_state"],
          "geometry": unary_union(v["geoms"]).buffer(0),
        }
        for gk, v in groups.items()
      ]
      print(f"[geoms] India {target_dec} dissolved districts: {len(ind_dist_by_decade[target_dec])}", flush=True)

  # Bhutan 20 Dzongkhags & whole Kingdom
  gj_btn1 = json.load(open(RAW_DIR / "gb_BTN_ADM1.geojson", "r", encoding="utf-8"))
  btn_adm1 = []
  for f in gj_btn1["features"]:
    g = vsu.repair_polygon_geometry(shape(f["geometry"]))
    if g:
      btn_adm1.append({"name": f["properties"]["shapeName"], "geometry": g})
  btn_whole = unary_union([u["geometry"] for u in btn_adm1]).buffer(0)

  # Maldives whole archipelago
  gj_mdv1 = json.load(open(RAW_DIR / "gb_MDV_ADM1.geojson", "r", encoding="utf-8"))
  mdv_geoms = [vsu.repair_polygon_geometry(shape(f["geometry"])) for f in gj_mdv1["features"]]
  mdv_whole = unary_union([g for g in mdv_geoms if g]).buffer(0)

  # Pre-1947 British Provinces & Mughal Subahs reconstructed from non-1947-leaking district sets
  pak_punjab_g = pak_adm1["Punjab"]
  pak_sind_g = pak_adm1["Sindh"]
  pak_kp_g = pak_adm1.get("KPK_pre2018", pak_adm1.get("Khyber Pakhtunkhwa"))
  pak_bal_g = pak_adm1["Balochistan"]
  pak_ict_g = pak_adm1.get("Islamabad Capital Territory")
  pak_ajk_g = pak_adm1.get("Azad Kashmir")
  pak_gb_g = pak_adm1.get("Gilgit-Baltistan")
  bgd_whole = unary_union(list(bgd_by_name.values())).buffer(0)
  bgd_sylhet = bgd_divs["Sylhet"]
  bgd_excl_sylhet = vsu.repair_polygon_geometry(bgd_whole.difference(bgd_sylhet))

  british_provinces = {
    "bengal_pre1905": unary_union([g for g in [ind_parts["west_bengal"], bgd_whole, ind_parts["bihar_undiv"], ind_parts["odisha"]] if g]).buffer(0),
    "bengal_1905_1911": unary_union([g for g in [ind_parts["west_bengal"], ind_parts["bihar_undiv"], ind_parts["odisha"]] if g]).buffer(0),
    "eastern_bengal_assam_1905_1911": unary_union([g for g in [bgd_whole, ind_parts["assam_undiv"]] if g]).buffer(0),
    "bengal_1912_1947": unary_union([g for g in [ind_parts["west_bengal"], bgd_excl_sylhet] if g]).buffer(0),
    "assam_1874_1947": unary_union([g for g in [ind_parts["assam_undiv"], bgd_sylhet] if g]).buffer(0),
    "bihar_and_orissa_1912_1936": unary_union([g for g in [ind_parts["bihar_undiv"], ind_parts["odisha"]] if g]).buffer(0),
    "bihar_1936_1947": ind_parts["bihar_undiv"],
    "orissa_1936_1947": ind_parts["odisha"],
    "united_provinces": ind_parts["uttar_pradesh_undiv"],
    "nwp_1860": vsu.repair_polygon_geometry(ind_parts["uttar_pradesh_undiv"].difference(ind_parts["oudh_1856"])),
    "oudh_1856": ind_parts["oudh_1856"],
    "punjab_1849_1901": unary_union([g for g in [pak_punjab_g, pak_ict_g, pak_kp_g, fata_geom, ind_parts["punjab_1956"], ind_parts["himachal_pradesh"], ind_parts["delhi"]] if g]).buffer(0),
    "punjab_1901_1911": unary_union([g for g in [pak_punjab_g, pak_ict_g, ind_parts["punjab_1956"], ind_parts["himachal_pradesh"], ind_parts["delhi"]] if g]).buffer(0),
    "punjab_1912_1947": unary_union([g for g in [pak_punjab_g, pak_ict_g, ind_parts["punjab_1956"], ind_parts["himachal_pradesh"]] if g]).buffer(0),
    "nwfp_1901_1947": unary_union([g for g in [pak_kp_g, fata_geom] if g]).buffer(0),
    "baluchistan": pak_bal_g,
    "bombay_with_sind": unary_union([g for g in [pak_sind_g, ind_parts["gujarat"], ind_parts["bombay_mh"], ind_parts["bombay_ka"]] if g]).buffer(0),
    "bombay_no_sind": unary_union([g for g in [ind_parts["gujarat"], ind_parts["bombay_mh"], ind_parts["bombay_ka"]] if g]).buffer(0),
    "sind": pak_sind_g,
    "cp_berar": unary_union([g for g in [ind_parts["madhya_pradesh_undiv"], ind_parts["vidarbha"]] if g]).buffer(0),
    "madras": unary_union([g for g in [ind_parts["tamil_nadu"], ind_parts["andhra_coastal"], ind_parts["malabar"], ind_parts["madras_ka"]] if g]).buffer(0),
    "ajmer_merwara": ind_parts["ajmer"],
    "coorg": ind_parts["coorg"],
    "delhi": ind_parts["delhi"],
    "andaman_nicobar": ind_parts["andaman_nicobar"],
  }

  # Mughal Subahs (1595-1740) - Irfan Habib An Atlas of the Mughal Empire border-pool masks
  pak_d = {u["name"]: u["geometry"] for u in pak_adm2}
  multan_pak = unary_union([pak_d[k] for k in ["Multan", "Bahawalpur", "Bahawalnagar", "Rahim Yar Khan", "Dera Ghazi Khan", "Muzaffargarh", "Lodhran", "Khanewal", "Vehari", "Vihari", "Layyah", "Rajanpur", "Bhakkar"] if k in pak_d]).buffer(0)
  lahore_pak = vsu.repair_polygon_geometry(pak_punjab_g.difference(multan_pak))
  mughal_subahs = {
    "Kabul (Peshawar)": unary_union([g for g in [pak_kp_g, fata_geom] if g]).buffer(0),
    "Kashmir": unary_union([g for g in [ind_parts["jk_undiv"], pak_ajk_g, pak_gb_g] if g]).buffer(0),
    "Lahore": unary_union([g for g in [lahore_pak, pak_ict_g, ind_parts["punjab"], ind_parts["himachal_pradesh"]] if g]).buffer(0),
    "Multan": unary_union([g for g in [multan_pak, union_ind_dists("Rajasthan", ["Ganganagar", "Hanumangarh"])] if g]).buffer(0),
    "Thatta (Sindh)": pak_sind_g,
    "Delhi": unary_union([g for g in [ind_parts["delhi"], ind_parts["haryana"], ind_parts["chandigarh"], ind_parts["uttarakhand"], union_ind_dists("Uttar Pradesh", ["Saharanpur", "Muzaffarnagar", "Baghpat", "Meerut", "Ghaziabad", "Gautam Buddha Nagar", "Bulandshahr", "Bijnor", "Moradabad", "Jyotiba Phule Nagar", "Rampur", "Budaun", "Bareilly", "Pilibhit", "Shahjahanpur"])] if g]).buffer(0),
    "Agra": unary_union([g for g in [union_ind_dists("Uttar Pradesh", ["Mathura", "Aligarh", "Mahamaya Nagar", "Agra", "Firozabad", "Etah", "Kansiram Nagar", "Mainpuri", "Etawah", "Auraiya", "Farrukhabad", "Kannauj", "Kanpur Dehat", "Kanpur Nagar", "Jalaun", "Jhansi", "Lalitpur", "Hamirpur", "Mahoba"]), union_ind_dists("Rajasthan", ["Bharatpur", "Dhaulpur", "Karauli"]), union_ind_dists("Madhya Pradesh", ["Morena", "Bhind", "Gwalior", "Datia", "Sheopur", "Shivpuri"])] if g]).buffer(0),
    "Awadh": union_ind_dists("Uttar Pradesh", ["Kheri", "Sitapur", "Hardoi", "Unnao", "Lucknow", "Bara Banki", "Rae Bareli", "Bahraich", "Shrawasti", "Balrampur", "Gonda", "Faizabad", "Ambedkar Nagar", "Sultanpur", "Basti", "Siddharth Nagar", "Sant Kabir Nagar", "Gorakhpur", "Maharajganj", "Kushinagar", "Deoria"]),
    "Allahabad": unary_union([g for g in [union_ind_dists("Uttar Pradesh", ["Allahabad", "Kaushambi", "Fatehpur", "Pratapgarh", "Jaunpur", "Varanasi", "Chandauli", "Sant Ravi Das Nagar(bhadohi)", "Mirzapur", "Sonbhadra", "Ghazipur", "Ballia", "Azamgarh", "Mau", "Banda", "Chitrakoot"]), union_ind_dists("Madhya Pradesh", ["Rewa", "Satna", "Sidhi", "Singrauli", "Panna", "Chhatarpur", "Tikamgarh"])] if g]).buffer(0),
    "Bihar": ind_parts["bihar_undiv"],
    "Bengal": unary_union([g for g in [ind_parts["west_bengal"], bgd_whole, ind_parts["tripura"], ind_parts["meghalaya"]] if g]).buffer(0),
    "Orissa": ind_parts["odisha"],
    "Ajmer": ind_parts["rajasthan"],
    "Gujarat": unary_union([g for g in [ind_parts["gujarat"], ind_parts["dnh_dd"]] if g]).buffer(0),
    "Malwa": unary_union([g for g in [ind_parts["madhya_pradesh"], ind_parts["chhattisgarh"]] if g]).buffer(0),
    "Khandesh": union_ind_dists("Maharashtra", ["Dhule", "Nandurbar", "Jalgaon"]),
    "Berar": ind_parts["vidarbha"],
    "Ahmadnagar (Aurangabad)": unary_union([g for g in [ind_parts["bombay_mh"], ind_parts["marathwada"], ind_parts["goa"]] if g]).buffer(0),
    "Bidar": ind_parts["hyd_kalyana"],
    "Bijapur": unary_union([g for g in [ind_parts["bombay_ka"], ind_parts["old_mysore"]] if g]).buffer(0),
    "Golconda (Hyderabad)": unary_union([g for g in [ind_parts["telangana"], ind_parts["andhra_coastal"]] if g]).buffer(0),
  }

  out = {
    "ind2011": ind2011,
    "ind2001": ind2001,
    "ind_dist_by_decade": ind_dist_by_decade,
    "ind_parts": ind_parts,
    "pak_adm2": pak_adm2,
    "pak_adm1": pak_adm1,
    "pak_divs": pak_divs,
    "pak_one_unit_divs": pak_one_unit_divs,
    "bgd_adm2": bgd_adm2,
    "bgd_divs": bgd_divs,
    "bgd_regions": bgd_regions,
    "bgd_whole": bgd_whole,
    "lka_adm2": lka_adm2,
    "lka_provs": lka_provs,
    "npl_adm2": npl_adm2,
    "npl_dev": npl_dev,
    "npl_provs": npl_provs,
    "npl_whole": npl_whole,
    "btn_adm1": btn_adm1,
    "btn_whole": btn_whole,
    "mdv_whole": mdv_whole,
    "british_provinces": british_provinces,
    "mughal_subahs": mughal_subahs,
  }
  with open(out_pkl, "wb") as fh:
    pickle.dump(out, fh, protocol=pickle.HIGHEST_PROTOCOL)
  print(f"[geoms] Built & saved {out_pkl}")
  return out


def build_enumerations():
  """Parses all official censuses & projections into harmonised JSON."""
  out_json = ENUM_DIR / "indus_enumerations.json"

  # 1. British India 1881-1931 (from dv_census_1931_c1.xlsx T02 + T01_Principal-States)
  wb31 = openpyxl.load_workbook(RAW_DIR / "dv_census_1931_c1.xlsx", read_only=True, data_only=True)
  ws_t2 = wb31["T02_Population-1881-1931"]
  raj_t2 = {}
  for i, r in enumerate(ws_t2.iter_rows(values_only=True)):
    if i == 0 or not r or not r[1]:
      continue
    nm = str(r[1]).strip()
    if r[2] in ("T", "S"):
      continue
    raj_t2[nm] = {
      1931: r[3] if len(r) > 3 else None,
      1921: r[4] if len(r) > 4 else None,
      1911: r[5] if len(r) > 5 else None,
      1901: r[6] if len(r) > 6 else None,
      1891: r[7] if len(r) > 7 else None,
      1881: r[8] if len(r) > 8 else None,
    }

  # Attested 1881 & 1891 additions from Census of India / Imperial Gazetteer / Portuguese India Census
  if "Gwalior State" in raj_t2:
    raj_t2["Gwalior State"][1881] = 2993652.0
    raj_t2["Gwalior State"][1891] = 3378774.0
  if "Central India Agency" in raj_t2:
    # T02 1881 & 1891 Central India Agency totals included Gwalior State; subtract to avoid double-counting
    if raj_t2["Central India Agency"].get(1881):
      raj_t2["Central India Agency"][1881] = float(raj_t2["Central India Agency"][1881]) - 2993652.0
    if raj_t2["Central India Agency"].get(1891):
      raj_t2["Central India Agency"][1891] = float(raj_t2["Central India Agency"][1891]) - 3378774.0
  if "Bombay" in raj_t2:
    # Subtract Aden (outside INDUS macro-region) from Bombay total for 1881-1931
    aden_by_yr = {1881: 34860.0, 1891: 44079.0, 1901: 43974.0, 1911: 46165.0, 1921: 56500.0, 1931: 51478.0}
    for ay, aval in aden_by_yr.items():
      if raj_t2["Bombay"].get(ay):
        raj_t2["Bombay"][ay] = float(raj_t2["Bombay"][ay]) - aval
  if "Jammu and Kashmir State" in raj_t2:
    raj_t2["Jammu and Kashmir State"][1881] = 1534972.0
  if "Baluchistan (Districts and Administered Territories)" in raj_t2:
    raj_t2["Baluchistan (Districts and Administered Territories)"][1891] = 171752.0
  raj_t2["Goa (Portuguese India)"] = {1881: 413727.0, 1891: 494836.0, 1901: 475513.0, 1911: 486752.0, 1921: 469494.0, 1931: 505281.0}

  # 1871-72 Census of British India (Waterfield 1875 Memorandum) + 1871-75 Formal Princely Censuses
  india_1871_prov = {
    "Bengal": 66856859.0,
    "North-Western Provinces and Oudh": 42001436.0,
    "Punjab": 17611498.0,
    "Central Provinces and Berar": 10429173.0,
    "Bombay (incl. Sind)": 16349206.0,
    "Madras": 31281177.0,
    "Ajmer-Merwara": 426068.0,
    "Coorg": 168312.0,
    "Andaman and Nicobar Islands": 13908.0,
    "Mysore State": 5055412.0,
    "Travancore State": 2311379.0,
    "Cochin State": 598353.0,
    "Baroda State": 2000225.0,
    "Hyderabad State": 10666080.0,
    "Rajputana Agency": 8981588.0,
    "Central India Agency": 7699502.0,
    "Manipur State": 126000.0,
  }

  ws_ps = wb31["T01_Principal-States"]
  principal_states_1931 = {}
  for i, r in enumerate(ws_ps.iter_rows(values_only=True)):
    if i <= 1 or not r or len(r) < 6 or not r[1]:
      continue
    if r[5] and isinstance(r[5], (int, float)):
      principal_states_1931[str(r[1]).strip()] = float(r[5])
  wb31.close()

  # Princely states 1939 (1931 census) & Rajputana 1891-1941
  wb39 = openpyxl.load_workbook(RAW_DIR / "dv_princely_states_1939.xlsx", read_only=True, data_only=True)
  ws39 = wb39["Data"]
  princely_1931 = {}
  for i, r in enumerate(ws39.iter_rows(values_only=True)):
    if i == 0 or not r or len(r) < 5 or not r[2]:
      continue
    pop = r[4]
    if isinstance(pop, (int, float)) and pop > 0:
      princely_1931[norm_key(r[2])] = {"name": str(r[2]).strip(), "agency": str(r[0]).strip(), "pop_1931": float(pop)}
  wb39.close()

  wb_raj = openpyxl.load_workbook(RAW_DIR / "dv_rajputana_1891_1941.xlsx", read_only=True, data_only=True)
  ws_raj = wb_raj["Sheet1"]
  rajputana_ts = {}
  for i, r in enumerate(ws_raj.iter_rows(values_only=True)):
    if i == 0 or not r or len(r) < 6 or not r[2]:
      continue
    loc = norm_key(r[2])
    yr = int(r[4])
    pop = float(r[5])
    rajputana_ts.setdefault(loc, {})[str(yr)] = pop
  wb_raj.close()

  # 1941 Census of India (Provinces + Major Princely States)
  india_1941_prov = {
    "Bengal": 60306525,
    "United Provinces of Agra and Oudh": 55020617,
    "Madras": 49341810,
    "Bihar": 36340151,
    "Punjab": 28418819,
    "Bombay": 20849840,
    "Central Provinces and Berar": 16813584,
    "Assam": 10204733,
    "Orissa": 8728544,
    "Sind": 4535008,
    "North-West Frontier Province": 3038067,
    "Delhi": 917939,
    "Ajmer-Merwara": 583693,
    "Baluchistan": 501631,
    "Coorg": 168726,
    "Andaman and Nicobar Islands": 33768,
    "Hyderabad": 16338534,
    "Rajputana Agency": 13670208,
    "Central India Agency": 7506427,
    "Mysore": 7329140,
    "Travancore": 6070018,
    "Cochin": 1422875,
    "Jammu and Kashmir": 4021616,
    "Gwalior": 4006159,
    "Baroda": 2855010,
    "Punjab States Agency": 5503554,
    "Western India States Agency": 4904156,
    "Bombay States": 5402000,
    "Eastern States Agency": 8080000,
    "Baluchistan States": 356204,
    "Bengal States": 1153852,
    "Assam States": 725655,
    "Sikkim": 121520,
    "United Provinces States": 928470,
    "NWFP Agencies": 2377599,
    "Bastar": 634025,
    "Mayurbhanj": 984741,
    "Surguja": 551752,
    "Pudukkottai": 438648,
    "Other Madras States": 60406,
    "Madras States Agency": 7991947,
    "Central Provinces States": 2824000,
    "Goa (Portuguese India)": 540925,
  }

  # 2. India 1951 Census (Part A, B, C, D + Sikkim + French/Portuguese India)
  india_1951_states = {
    "Uttar Pradesh": 63215742,
    "Madras": 57016002,
    "Bihar": 40225947,
    "Bombay": 35956150,
    "West Bengal": 26299980,
    "Madhya Pradesh": 21247533,
    "Hyderabad": 18655108,
    "Rajasthan": 15290797,
    "Orissa": 14645946,
    "Punjab": 12641205,
    "Travancore-Cochin": 9280425,
    "Mysore": 9074972,
    "Assam": 9043707,
    "Madhya Bharat": 7954154,
    "Saurashtra": 4137359,
    "Vindhya Pradesh": 3574690,
    "PEPSU": 3493685,
    "Jammu and Kashmir": 3253852,
    "Delhi": 1744072,
    "Himachal Pradesh": 983367,
    "Bhopal": 836474,
    "Ajmer": 693372,
    "Tripura": 639029,
    "Manipur": 577635,
    "Kutch": 567606,
    "Coorg": 229405,
    "Sikkim": 137725,
    "Bilaspur": 126099,
    "Andaman and Nicobar Islands": 30971,
    "Goa, Daman and Diu": 596880,
    "Dadra and Nagar Haveli": 42486,
    "Pondicherry": 317363,
  }

  # 3. India harmonized state time series (1901-2011) + 1961/1971/1981 contemporaneous + 2011-2026 projections
  india_state_ts = {}
  with open(CENSUS_CACHE / "saket_census_population_time_series.csv", "r", encoding="utf-8") as fh:
    for r in csv.DictReader(fh):
      if r["geography"] == "state" and r["population"] not in ("", "NA", "None"):
        india_state_ts.setdefault(norm_key(r["state_name_harmonized"]), {})[int(r["year"])] = float(r["population"])

  # Add Mizoram, Sikkim, Goa, Daman & Diu, DNH, Puducherry, Arunachal Pradesh, Lakshadweep 1951-2011
  extra_states = {
    "mizoram": {1951: 196074, 1961: 266063, 1971: 332390, 1981: 493757, 1991: 689756, 2001: 888573, 2011: 1097206},
    "sikkim": {1951: 137725, 1961: 162189, 1971: 209843, 1981: 316385, 1991: 406457, 2001: 540851, 2011: 610577},
    "goa": {1951: 547448, 1961: 589997, 1971: 795120, 1981: 1007749, 1991: 1169793, 2001: 1347668, 2011: 1458545},
    "damananddiu": {1951: 49432, 1961: 36939, 1971: 62669, 1981: 78981, 1991: 101586, 2001: 158204, 2011: 243247},
    "dadranagarhaveli": {1951: 42486, 1961: 57938, 1971: 74170, 1981: 103676, 1991: 138477, 2001: 220490, 2011: 343709},
    "puducherry": {1951: 317363, 1961: 369079, 1971: 471707, 1981: 604471, 1991: 807785, 2001: 974345, 2011: 1247953},
    "arunachalpradesh": {1961: 336558, 1971: 467511, 1981: 631839, 1991: 864558, 2001: 1097968, 2011: 1383727},
    "telangana": {1951: 10849690, 1961: 12711785, 1971: 15817895, 1981: 20181085, 1991: 26089074, 2001: 30987271, 2011: 35003674},
    "ladakh": {1951: 82340, 1961: 88651, 1971: 105291, 1981: 134372, 1991: 185000, 2001: 236539, 2011: 274289},
    "lakshadweep": {1951: 21035, 1961: 24108, 1971: 31810, 1981: 40249, 1991: 51707, 2001: 60650, 2011: 64473},
  }
  for k, d in extra_states.items():
    india_state_ts.setdefault(k, {}).update(d)

  with open(CENSUS_CACHE / "saket_population_projections_state.csv", "r", encoding="utf-8") as fh:
    for r in csv.DictReader(fh):
      yr = int(r["year"])
      if 2011 <= yr <= 2026:
        india_state_ts.setdefault(norm_key(r["state_name_harmonized"]), {})[yr] = float(r["population"])

  # 4. India 1951-2011 district time series + 2001 & 2011 & 2011-2026 district tables
  saket_dist_ts = {}
  with open(CENSUS_CACHE / "saket_census_population_time_series.csv", "r", encoding="utf-8") as fh:
    for r in csv.DictReader(fh):
      if r["geography"] == "district" and r["population"] not in ("", "NA", "None"):
        yr = int(r["year"])
        if 1951 <= yr <= 2011:
          sk = norm_key(r["state_name_harmonized"])
          dk = norm_key(r["district"])
          pop = float(r["population"])
          saket_dist_ts.setdefault(f"{sk}|{dk}", {})[yr] = pop
          saket_dist_ts.setdefault(f"*|{dk}", {})[yr] = pop
  # Populate exact Sikkim 1951-2011 district series (avoiding Delhi East/North/South/West wildcard collisions)
  sikkim_dist_anchors = {
    "eastdistrict": {1981: 138762.0, 2001: 245040.0, 2011: 283583.0},
    "northdistrict": {1981: 26455.0, 2001: 41030.0, 2011: 43709.0},
    "southdistrict": {1981: 75976.0, 2001: 131525.0, 2011: 146850.0},
    "westdistrict": {1981: 75192.0, 2001: 123256.0, 2011: 136435.0},
  }
  sikkim_1991_raw = {k: (v[1981] * v[2001]) ** 0.5 for k, v in sikkim_dist_anchors.items()}
  sikkim_1991_tot = sum(sikkim_1991_raw.values())
  for dkey, dser in sikkim_dist_anchors.items():
    dser[1991] = round(sikkim_1991_raw[dkey] * (406457.0 / sikkim_1991_tot))
    saket_dist_ts[f"sikkim|{dkey}"] = dict(dser)
    saket_dist_ts[f"sikkim|{dkey.replace('district', '')}"] = dict(dser)
  saket_dist_ts["sikkim|sikkim"] = {1951: 137725.0, 1961: 162189.0, 1971: 209843.0}

  ind_dist_2001 = {}
  with open(CENSUS_CACHE / "saket_census_2001_pca_full.csv", "r", encoding="utf-8") as fh:
    for r in csv.DictReader(fh):
      if r.get("sector") == "total" and r.get("district_code") not in ("", "NA"):
        ind_dist_2001[f"{int(r['state_code']):02d}_{int(r['district_code']):02d}"] = float(r["population"])

  ind_dist_2011 = {}
  with open(CENSUS_CACHE / "saket_census_2011_pca.csv", "r", encoding="utf-8") as fh:
    for r in csv.DictReader(fh):
      dc = r.get("district_code")
      if dc and dc != "NA":
        ind_dist_2011[str(int(dc))] = {
          "state": r["state_name_harmonized"],
          "district": r["district"],
          "pop": float(r["population"]),
        }

  ind_dist_proj = {}
  with open(CENSUS_CACHE / "saket_population_projections_district.csv", "r", encoding="utf-8") as fh:
    for r in csv.DictReader(fh):
      dk = norm_key(r["district"])
      sk = norm_key(r["state_name_harmonized"])
      yr = int(r["year"])
      if 2011 <= yr <= 2031:
        ind_dist_proj.setdefault(f"{sk}|{dk}", {})[yr] = float(r["population"])
        ind_dist_proj.setdefault(f"*|{dk}", {})[yr] = float(r["population"])

  # 5. Pakistan Provincial (1951-2026), One-Unit Divisions, Divisions (1971-1997) & Districts (1951-2023)
  pak_prov_ts = {
    "Punjab": {1951: 20651000, 1961: 25488000, 1972: 37610159, 1981: 47292441, 1998: 73621290, 2017: 109989655, 2023: 127688922},
    "Sindh": {1951: 6048000, 1961: 8367000, 1972: 14155909, 1981: 19028666, 1998: 30439893, 2017: 47854510, 2023: 55696147},
    "Khyber Pakhtunkhwa": {1951: 4587000, 1961: 5731000, 1972: 8388551, 1981: 11061328, 1998: 17743645, 2017: 30508920, 2023: 40856097},
    "FATA": {1951: 1332000, 1961: 1847000, 1972: 2491230, 1981: 2198547, 1998: 3176331, 2017: 4993044},
    "Balochistan": {1951: 1167000, 1961: 1353000, 1972: 2428678, 1981: 4332376, 1998: 6565885, 2017: 12335129, 2023: 14894402},
    "Islamabad Capital Territory": {1972: 234813, 1981: 340286, 1998: 805235, 2017: 2003368, 2023: 2363863},
    "Azad Kashmir": {1951: 886000, 1961: 1065000, 1972: 1573000, 1981: 1983000, 1998: 2972500, 2017: 4045367, 2023: 4460000},
    "Gilgit-Baltistan": {1951: 252000, 1961: 308000, 1972: 416000, 1981: 574000, 1998: 870347, 2017: 1492924, 2023: 1710000},
  }
  pak_one_unit_ts = {
    "Peshawar": {1961: 2823296 + 1847000},  # Peshawar settled + Malakand/Khyber/Kurram/Mohmand/Orakzai agencies
    "Dera Ismail Khan": {1961: 331000 + 390000},
    "Rawalpindi": {1961: 3974754},
    "Sargodha": {1961: 4903543},
    "Lahore": {1961: 5271489},
    "Multan": {1961: 5341276},
    "Bahawalpur": {1951: 1823000, 1961: 1911127},
    "Khairpur": {1951: 319000, 1961: 1708607},
    "Hyderabad": {1961: 1974400},
    "Karachi": {1951: 1126000, 1961: 984610 + 1060000},
    "Quetta": {1961: 378000},
    "Kalat": {1961: 530893},
  }

  from html.parser import HTMLParser
  class TableParser(HTMLParser):
    def __init__(self):
      super().__init__()
      self.t, self.r, self.c, self.cur = [], [], [], []
      self.in_t = self.in_r = self.in_c = False
    def handle_starttag(self, tag, attrs):
      if tag == "table": self.in_t = True; self.cur = []
      elif tag == "tr" and self.in_t: self.in_r = True; self.r = []
      elif tag in ("td", "th") and self.in_r: self.in_c = True; self.c = []
    def handle_endtag(self, tag):
      if tag in ("td", "th") and self.in_c: self.in_c = False; self.r.append(" ".join("".join(self.c).split()))
      elif tag == "tr" and self.in_r:
        self.in_r = False
        if self.r: self.cur.append(self.r)
      elif tag == "table" and self.in_t:
        self.in_t = False; self.t.append(self.cur)
    def handle_data(self, d):
      if self.in_c: self.c.append(d)

  def parse_num(arg0_s):
    s = re.sub(r"[^0-9]", "", str(arg0_s or ""))
    return float(s) if s else None

  # Parse Wikipedia Divisions & Districts of Pakistan (1951-2023)
  tp_pdiv = TableParser()
  tp_pdiv.feed(open(RAW_DIR / "wiki_pak_divisions.html", "r", encoding="utf-8").read())
  pak_div_ts = {}
  div_years = [2023, 2017, 1998, 1981, 1972, 1961, 1951]
  for row in tp_pdiv.t[8][1:]:
    dname = row[0].strip()
    ser = {}
    for ci, yr in enumerate(div_years, 1):
      if ci < len(row):
        val = parse_num(row[ci])
        if val and val > 1000:
          ser[yr] = val
    if ser:
      pak_div_ts[norm_key(dname)] = ser

  tp_pdist = TableParser()
  tp_pdist.feed(open(RAW_DIR / "wiki_pak_dist2.html", "r", encoding="utf-8").read())
  pak_dist_ts = {}
  for row in tp_pdist.t[10][1:]:
    dname = row[0].strip()
    ser = {}
    for ci, yr in enumerate(div_years, 1):
      if ci < len(row):
        val = parse_num(row[ci])
        if val and val > 1000:
          ser[yr] = val
    if ser:
      pak_dist_ts[norm_key(dname)] = ser
  pak_dist_2017 = {}
  karachi_sum = 0.0
  with open(CENSUS_CACHE / "pakistan_2017_census_final.csv", "r", encoding="utf-8") as fh:
    for r in csv.DictReader(fh):
      if r["area_type"] == "TOTAL" and r["adm_lvl_4"] == "NA" and r["adm_lvl_3"] != "NA":
        dk = norm_key(r["adm_lvl_3"])
        pop = float(r["total_pop"])
        pak_dist_2017[dk] = {"province": r["adm_lvl_1"], "pop_2017": pop}
        if "KARACHI" in r["adm_lvl_2"] or "KARACHI" in r["adm_lvl_3"]:
          karachi_sum += pop
  pak_dist_2017["karachi"] = {"province": "SINDH", "pop_2017": 16051521.0 if karachi_sum == 0 else karachi_sum}
  pak_dist_2017["islamabadcapitalterritory"] = {"province": "ISLAMABAD", "pop_2017": 2003368.0}
  pak_dist_2017["azadkashmir"] = {"province": "AJK", "pop_2017": 4045367.0}
  gb_2017 = {
    "gilgit": 285236, "skardu": 260836, "diamer": 269772, "ghizer": 172696, "ghanche": 156697,
    "astore": 95416, "hunza": 51372, "nagar": 71746, "shigar": 74540, "kharmang": 54613,
  }
  for k, v in gb_2017.items():
    pak_dist_2017[k] = {"province": "GB", "pop_2017": float(v)}
  # Spelling aliases for gb_PAK_ADM2
  pak_aliases = {
    "sheikhpura": "sheikhupura", "qillaabdullah": "killaabdullah", "qillasaifullah": "killasaifullah",
    "jafarabad": "jaffarabad", "nawabshah": "shaheedbenazirabad", "naushehroferoze": "naushahroferoze",
    "qambarshahdadkot": "kambarshahdadkot", "vihari": "vehari", "battagram": "batagram",
    "kachhi": "kachhi", "malakand": "malakandprotectedarea",
    "bajaur": "bajauragency", "khyber": "khyberagency", "kurram": "kurramagency",
    "mohmand": "mohmandagency", "northwaziristan": "northwaziristanagency",
    "orakzai": "orakzaiagency", "southwaziristan": "southwaziristanagency",
  }
  for alias, target in pak_aliases.items():
    if target in pak_dist_2017 and alias not in pak_dist_2017:
      pak_dist_2017[alias] = pak_dist_2017[target]
    if target in pak_dist_ts and alias not in pak_dist_ts:
      pak_dist_ts[alias] = pak_dist_ts[target]
  if "karachi" in pak_div_ts:
    pak_dist_ts["karachi"] = pak_div_ts["karachi"]
  if "islamabadcapitalterritory" not in pak_dist_ts and "islamabad" in pak_div_ts:
    pak_dist_ts["islamabadcapitalterritory"] = pak_div_ts["islamabad"]
  if "azadkashmir" not in pak_dist_ts:
    pak_dist_ts["azadkashmir"] = pak_prov_ts["Azad Kashmir"]
  if "lowerchitral" in pak_dist_ts and "upperchitral" in pak_dist_ts:
    pak_dist_ts["chitral"] = {yr: pak_dist_ts["lowerchitral"].get(yr, 0) + pak_dist_ts["upperchitral"].get(yr, 0) for yr in (1998, 2017, 2023) if (pak_dist_ts["lowerchitral"].get(yr) and pak_dist_ts["upperchitral"].get(yr))}
  if "lowerkohistan" in pak_dist_ts and "upperkohistan" in pak_dist_ts:
    pak_dist_ts["kohistan"] = {yr: pak_dist_ts["lowerkohistan"].get(yr, 0) + pak_dist_ts["upperkohistan"].get(yr, 0) + pak_dist_ts.get("kolaipalas", {}).get(yr, 0) for yr in (1998, 2017, 2023) if pak_dist_ts["lowerkohistan"].get(yr)}
  for k, v in pak_dist_2017.items():
    pak_dist_ts.setdefault(k, {})[2017] = v["pop_2017"]
  # Ensure Karachi 2017 reflects all 6 Karachi districts (16,051,521) instead of partial division figure
  if "karachi" in pak_dist_ts:
    pak_dist_ts["karachi"][2017] = pak_dist_2017["karachi"]["pop_2017"]
  # Reconcile post-2004 district splits enclosed within gb_PAK_ADM2 parent polygons
  pak_parent_children = [
    ("qambarshahdadkot", ["larkana"]),
    ("jhang", ["chiniot"]),
    ("sheikhpura", ["nankanasahib"]),
    ("thatta", ["sujawal"]),
    ("mansehra", ["torghar"]),
    ("sibi", ["harnai"]),
    ("zhob", ["sherani"]),
    ("jafarabad", ["sohbatpur"]),
    ("kharan", ["washuk"]),
    ("peshawar", ["frpeshawar"]),
    ("kohat", ["frkohat"]),
    ("bannu", ["frbannu"]),
    ("lakkimarwat", ["frlakkimarwat"]),
    ("tank", ["frtank"]),
    ("deraismailkhan", ["frdikhan"]),
  ]
  for par, kids in pak_parent_children:
    par_ser = pak_dist_ts.get(par, {})
    for yr in (1998, 2017, 2023):
      base_v = par_ser.get(yr)
      if not base_v:
        continue
      add_v = 0.0
      for kd in kids:
        kd_ser = pak_dist_ts.get(kd, {})
        kv = kd_ser.get(yr)
        if kv:
          add_v += kv
        elif kd == "nankanasahib" and 2017 in kd_ser and 2017 in par_ser:
          add_v += base_v * (kd_ser[2017] / par_ser[2017])
        elif kd == "sohbatpur" and 2017 in kd_ser and 2017 in par_ser:
          add_v += base_v * (kd_ser[2017] / par_ser[2017])
      if add_v > 0:
        par_ser[yr] = round(base_v + add_v)
    if par in pak_dist_2017 and 2017 in par_ser:
      pak_dist_2017[par]["pop_2017"] = float(par_ser[2017])

  # Parse statoids_bgd.html T2 (1951-1981 historic regions of East Pakistan / Bangladesh)
  tp_bgd_reg = TableParser()
  tp_bgd_reg.feed(open(RAW_DIR / "statoids_bgd.html", "r", encoding="utf-8").read())
  bgd_region_ts = {}
  cht_ser = {}
  for row in tp_bgd_reg.t[2][1:]:
    if not row or len(row) < 9 or row[0] == "Totals" or "Column headings" in row[0]:
      continue
    rname = row[0].strip()
    ser = {}
    for ci, yr in enumerate([1951, 1961, 1974, 1981], 6):
      if ci < len(row):
        v = parse_num(row[ci])
        if v:
          ser[yr] = v
    if rname in ("Bandarban", "Khagrachari", "Rangamati"):
      for yr, v in ser.items():
        cht_ser[yr] = cht_ser.get(yr, 0.0) + v
    elif ser:
      bgd_region_ts[rname] = ser
  if cht_ser:
    bgd_region_ts["Chittagong Hill Tracts"] = cht_ser

  # 6. Bangladesh Divisions (1951-2022) & 64 Zilas (2011, 2022)
  bgd_div_ts = {
    "Dhaka": {1951: 12568000, 1961: 15293600, 1974: 21316100, 1981: 27091000, 1991: 32665975, 2001: 39044716, 2011: 47424418, 2022: 44444723},
    "Mymensingh": {2022: 12221295},
    "Chittagong": {1951: 11309000, 1961: 13629700, 1974: 18636200, 1981: 23322000, 1991: 20522908, 2001: 24290384, 2011: 28423019, 2022: 33202326},
    "Sylhet": {1991: 6751204, 2001: 7939343, 2011: 9910219, 2022: 11067164},
    "Rajshahi": {1951: 9302000, 1961: 11850100, 1974: 17331600, 1981: 21804000, 1991: 24272376, 2001: 28632595, 2011: 18484858, 2022: 20794023},
    "Rangpur": {2011: 15787758, 2022: 17610956},
    "Khulna": {1951: 8370000, 1961: 10066900, 1974: 14195300, 1981: 17695000, 1991: 12688833, 2001: 14705223, 2011: 15563000, 2022: 17478231},
    "Barisal": {1991: 7462643, 2001: 8173718, 2011: 8325666, 2022: 9325818},
  }
  bgd_zila_2011_2022 = {
    "barguna": (848550, 1035595), "barisal": (2325942, 2634207), "bhola": (1776795, 1980447),
    "jhalokati": (682669, 710041), "patuakhali": (1535854, 1729598), "pirojpur": (1113257, 1225930),
    "bandarban": (388335, 495255), "brahamanbaria": (2840498, 3403782), "chandpur": (2416018, 2713247),
    "chittagong": (7616352, 9439076), "comilla": (5387288, 6394875), "coxsbazar": (2289990, 2906278),
    "feni": (1437371, 1649023), "khagrachhari": (613917, 715235), "lakshmipur": (1729188, 1938111),
    "noakhali": (3108083, 3625055), "rangamati": (595979, 647587),
    "dhaka": (12043977, 14734163), "faridpur": (1912969, 2162876), "gazipur": (3403912, 5268147),
    "gopalganj": (1172931, 1304189), "kishoreganj": (2911907, 3375198), "madaripur": (1165952, 1293027),
    "manikganj": (1392867, 1558920), "munshiganj": (1445660, 1625419), "narayanganj": (2948217, 3996342),
    "narsingdi": (2224944, 2582302), "rajbari": (951505, 1053499), "shariatpur": (1155824, 1290314),
    "tangail": (3605083, 4037408),
    "bagerhat": (1461101, 1649877), "chuadanga": (1129015, 1262218), "jessore": (2764547, 3076122),
    "jhenaidah": (1771304, 2017137), "khulna": (2318527, 2641330), "kushtia": (1946838, 2255541),
    "magura": (918419, 1040156), "meherpur": (655392, 733353), "narail": (721668, 788695),
    "satkhira": (1985959, 2196575),
    "jamalpur": (2292674, 2507609), "mymensingh": (5110963, 5956737), "netrokona": (2229642, 2429276),
    "sherpur": (1358325, 1527673),
    "bogra": (3400874, 3815195), "joypurhat": (918573, 1027561), "naogaon": (2600157, 2794316),
    "natore": (1706673, 1856125), "nawabganj": (1647521, 1875290), "pabna": (2523179, 2913005),
    "rajshahi": (2595197, 3025066), "sirajganj": (3097489, 3578014),
    "dinajpur": (2990128, 3356444), "gaibandha": (2379255, 2595285), "kurigram": (2069273, 2331697),
    "lalmonirhat": (1256099, 1431666), "nilphamari": (1834231, 2096692), "panchagarh": (987644, 1111883),
    "rangpur": (2881086, 3257855), "thakurgaon": (1390042, 1558534),
    "habiganj": (2089001, 2367002), "maulvibazar": (1919062, 2123445), "sunamganj": (2467968, 2695495),
    "sylhet": (3434188, 3881222),
  }
  tp_bgd = TableParser()
  tp_bgd.feed(open(RAW_DIR / "cp_bgd_admin.html", "r", encoding="utf-8").read())
  bgd_zila_ts = {}
  for row in tp_bgd.t[0][1:]:
    if len(row) >= 8 and row[1] == "District":
      zk = norm_key(row[0])
      ser = {}
      for ci, yr in enumerate([1991, 2001, 2011, 2022], 4):
        v = parse_num(row[ci])
        if v:
          ser[yr] = v
      if ser:
        bgd_zila_ts[zk] = ser
  bgd_aliases = {
    "barisal": "barishal", "brahamanbaria": "brahmanbaria",
    "jhalokati": "jhalakatijhalokati", "joypurhat": "jaipurhatjoypurhat",
    "maulvibazar": "maulvibazarmoulvibazar", "nawabganj": "chapainawabganj",
    "netrakona": "netrakonanetrokona", "netrokona": "netrakonanetrokona",
  }
  for al, tg in bgd_aliases.items():
    if tg in bgd_zila_ts and al not in bgd_zila_ts:
      bgd_zila_ts[al] = bgd_zila_ts[tg]

  # 7. Sri Lanka Provinces (1871-1971) & 25 Districts (1981-2024)
  lka_prov_ts = {
    "Western": {1871: 575721, 1901: 920683, 1921: 1170942, 1946: 1737562, 1963: 2467238, 1971: 2931235, 1981: 3919807},
    "Central": {1871: 495296, 1901: 620064, 1921: 751466, 1946: 993445, 1963: 1401775, 1971: 1635979, 1981: 2009248},
    "Southern": {1871: 399577, 1901: 498642, 1921: 629189, 1946: 925665, 1963: 1331098, 1971: 1566363, 1981: 1882661},
    "Northern": {1871: 277155, 1901: 341996, 1921: 373345, 1946: 478574, 1963: 694766, 1971: 849435, 1981: 1109404},
    "Eastern": {1871: 94653, 1901: 174288, 1921: 192821, 1946: 266488, 1963: 451195, 1971: 561661, 1981: 975251},
    "North Western": {1871: 276033, 1901: 353845, 1921: 520683, 1946: 617389, 1963: 1018482, 1971: 1234775, 1981: 1704334},
    "North Central": {1901: 79110, 1921: 96548, 1946: 139534, 1963: 279723, 1971: 444489, 1981: 849492},
    "Uva": {1901: 192072, 1921: 233864, 1946: 372238, 1963: 596554, 1971: 808639, 1981: 914522},
    "Sabaragamuwa": {1901: 321755, 1921: 471814, 1946: 745382, 1963: 1189435, 1971: 1487399, 1981: 1482031},
  }
  lka_dist_ts = {
    "colombodistrict": {1981: 1699241, 2001: 2251274, 2012: 2324349, 2024: 2375415},
    "gampahadistrict": {1981: 1390862, 2001: 2063684, 2012: 2304833, 2024: 2436142},
    "kalutaradistrict": {1981: 829704, 2001: 1066239, 2012: 1221948, 2024: 1305784},
    "kandydistrict": {1981: 1048317, 2001: 1279028, 2012: 1375382, 2024: 1461895},
    "mataledistrict": {1981: 357354, 2001: 441328, 2012: 484531, 2024: 526870},
    "nuwaraeliyadistrict": {1981: 603577, 2001: 703610, 2012: 711644, 2024: 725280},
    "galledistrict": {1981: 851620, 2001: 1056664, 2012: 1063334, 2024: 1114849},
    "mataradistrict": {1981: 643304, 2001: 761364, 2012: 809344, 2024: 834124},
    "hambantotadistrict": {1981: 387737, 2001: 460243, 2012: 596607, 2024: 657706},
    "jaffnadistrict": {1981: 830555, 2001: 587494, 2012: 583378, 2024: 598392},
    "mannardistrict": {1981: 106235, 2001: 35420, 2012: 99051, 2024: 115487},
    "vavuniyadistrict": {1981: 95490, 2001: 145961, 2012: 172115, 2024: 203799},
    "mullaitivudistrict": {1981: 77512, 2001: 22039, 2012: 91947, 2024: 103506},
    "kilinochchidistrict": {2001: 127263, 2012: 112875, 2024: 128964},
    "batticaloadistrict": {1981: 330333, 2001: 486447, 2012: 526567, 2024: 595918},
    "amparadistrict": {1981: 388970, 2001: 592997, 2012: 649402, 2024: 744551},
    "trincomaleedistrict": {1981: 255948, 2001: 340158, 2012: 379541, 2024: 442745},
    "kurunegaladistrict": {1981: 1211801, 2001: 1460215, 2012: 1618465, 2024: 1768156},
    "puttalamdistrict": {1981: 492533, 2001: 709677, 2012: 762396, 2024: 818816},
    "anuradhapuradistrict": {1981: 587929, 2001: 745693, 2012: 860575, 2024: 960080},
    "polonnaruwadistrict": {1981: 261563, 2001: 358984, 2012: 406088, 2024: 447530},
    "badulladistrict": {1981: 615396, 2001: 779983, 2012: 815405, 2024: 896450},
    "monaragaladistrict": {1981: 299126, 2001: 397375, 2012: 451058, 2024: 503442},
    "ratnapuradistrict": {1981: 897453, 2001: 1082106, 2012: 1088293, 2024: 1142397},
    "kegalledistrict": {1981: 584578, 2001: 719225, 2012: 837032, 2024: 873502},
  }

  # 8. Nepal, Bhutan, Maldives
  npl_national = {1911: 5638749, 1920: 5573788, 1930: 5532574, 1941: 6283649, 1953: 8256625, 1961: 9412996, 1971: 11555983}
  tp_npl_st = TableParser()
  tp_npl_st.feed(open(RAW_DIR / "statoids_npl.html", "r", encoding="utf-8").read())
  npl_dist_ts = {}
  for tb in tp_npl_st.t:
    if tb and tb[0] and tb[0][0] == "District":
      for r in tb[1:]:
        if len(r) >= 7 and "districts" not in r[0].lower():
          dk = norm_key(r[0])
          ser = {}
          for ci, yr in enumerate([2011, 2001, 1991, 1981], 3):
            v = parse_num(r[ci])
            if v:
              ser[yr] = v
          if ser:
            npl_dist_ts[dk] = ser

  tp_npl_wk = TableParser()
  tp_npl_wk.feed(open(RAW_DIR / "wiki_npl_districts.html", "r", encoding="utf-8").read())
  npl_2021_raw = {}
  for ti in range(7, 14):
    for r in tp_npl_wk.t[ti][1:]:
      if len(r) >= 5 and "province" not in r[0].lower():
        dk = norm_key(re.sub(r"\s+District$", "", r[0]))
        v = parse_num(r[4])
        if v:
          npl_2021_raw[dk] = v
  # Reconcile 2015 splits (Eastern/Western Rukum & Nawalpur/Parasi) back to 75 ADM2 districts
  if "easternrukum" in npl_2021_raw or "westernrukum" in npl_2021_raw:
    npl_2021_raw["rukum"] = npl_2021_raw.get("easternrukum", 0) + npl_2021_raw.get("westernrukum", 0)
  if "nawalpurnawalparasieast" in npl_2021_raw or "parasinawalparasiwest" in npl_2021_raw or "nawalparasieast" in npl_2021_raw:
    e_val = next((v for k, v in npl_2021_raw.items() if "nawalpur" in k or "nawalparasieast" in k), 0)
    w_val = next((v for k, v in npl_2021_raw.items() if "parasi" in k and "nawalpur" not in k), 0)
    if e_val + w_val > 0:
      npl_2021_raw["nawalparasi"] = e_val + w_val
  if "kavrepalanchowk" in npl_2021_raw and "kavrepalanchok" not in npl_2021_raw:
    npl_2021_raw["kavrepalanchok"] = npl_2021_raw["kavrepalanchowk"]
  if "dhanusha" in npl_2021_raw and "dhanusa" not in npl_2021_raw:
    npl_2021_raw["dhanusa"] = npl_2021_raw["dhanusha"]
  if "chitawan" in npl_2021_raw and "chitwan" not in npl_2021_raw:
    npl_2021_raw["chitwan"] = npl_2021_raw["chitawan"]
  if "makawanpur" in npl_2021_raw and "makwanpur" not in npl_2021_raw:
    npl_2021_raw["makwanpur"] = npl_2021_raw["makawanpur"]
  if "tehrathum" in npl_2021_raw and "terhathum" not in npl_2021_raw:
    npl_2021_raw["terhathum"] = npl_2021_raw["tehrathum"]
  if "tanahun" in npl_2021_raw and "tanahu" not in npl_2021_raw:
    npl_2021_raw["tanahu"] = npl_2021_raw["tanahun"]
  if "dang" in npl_2021_raw and "dangdeokhuri" not in npl_2021_raw:
    npl_2021_raw["dangdeokhuri"] = npl_2021_raw["dang"]
  npl_aliases = {
    "synagja": "syangja", "kapilbastu": "kapilvastu",
    "dang": "dangdeokhuri",
    "baijura": "bajura", "dadeidhura": "dadeldhura", "chitawan": "chitwan",
    "makawanpur": "makwanpur", "kabherepalanchok": "kavrepalanchok", "dhanusha": "dhanusa",
    "terhathum": "tehrathum", "kavrepalanchok": "kavrepalanchowk", "tanahu": "tanahun",
  }
  for dk, v in npl_2021_raw.items():
    if dk in npl_dist_ts:
      npl_dist_ts[dk][2021] = v
  for al, tg in npl_aliases.items():
    if tg in npl_dist_ts and al not in npl_dist_ts:
      npl_dist_ts[al] = dict(npl_dist_ts[tg])
    if tg in npl_2021_raw and al in npl_dist_ts:
      npl_dist_ts[al][2021] = npl_2021_raw[tg]
  # Proportional 1971 CBS Nepal anchor (11,555,983 / sum_1981)
  sum_npl_81 = sum(v[1981] for k, v in npl_dist_ts.items() if 1981 in v and k not in npl_aliases)
  if sum_npl_81 > 0:
    ratio71 = 11555983.0 / sum_npl_81
    for dk, ser in npl_dist_ts.items():
      if 1981 in ser and 1971 not in ser:
        ser[1971] = round(ser[1981] * ratio71)
  npl_dev_ts = {
    "Eastern": {1981: 3708923, 1991: 4446749, 2001: 5344476, 2011: 5811555},
    "Central": {1981: 4909357, 1991: 6183955, 2001: 8031629, 2011: 9656985},
    "Western": {1981: 3128859, 1991: 3770678, 2001: 4571013, 2011: 4926765},
    "Mid-Western": {1981: 1955611, 1991: 2410414, 2001: 3012975, 2011: 3546682},
    "Far-Western": {1981: 1320089, 1991: 1679301, 2001: 2191330, 2011: 2552517},
  }
  npl_prov_ts = {
    "Koshi": {2011: 4534943, 2021: 4961412},
    "Madhesh": {2011: 5404145, 2021: 6114600},
    "Bagmati": {2011: 5529452, 2021: 6116866},
    "Gandaki": {2011: 2403757, 2021: 2466427},
    "Lumbini": {2011: 4499272, 2021: 5122078},
    "Karnali": {2011: 1570418, 2021: 1688412},
    "Sudurpashchim": {2011: 2552517, 2021: 2694783},
  }
  btn_national_ts = {
    1939: 300000, 1950: 169982, 1955: 194748, 1960: 224084, 1965: 261200,
    1970: 308528, 1975: 365790, 1980: 433404, 1985: 508392, 1990: 589287,
    1995: 547989, 2000: 596863, 2005: 634982,
  }
  btn_dzong_2005_2017 = {
    "bumthang": (16116, 17820), "chhukha": (74682, 68966), "chukha": (74682, 68966),
    "dagana": (22375, 24965), "gasa": (3116, 3952), "haa": (12764, 13655),
    "lhuentse": (15395, 14437), "lhuntse": (15395, 14437),
    "mongar": (37069, 37150), "monggar": (37069, 37150),
    "paro": (35260, 46316), "pemagatshel": (22287, 23632), "pema gatshel": (22287, 23632),
    "punakha": (23462, 28740), "samdrupjongkhar": (33889, 35079), "samtse": (59003, 62590),
    "sarpang": (37191, 46004), "thimphu": (94102, 138736), "thimpu": (94102, 138736),
    "trashigang": (48783, 45518), "trashiyangtse": (17740, 17300),
    "trongsa": (13344, 19960), "tsirang": (18667, 22376),
    "wangduephodrang": (31120, 42186), "zhemgang": (18636, 17763),
  }
  mdv_ts = {
    1911: 72237, 1921: 70413, 1931: 79281, 1946: 82068, 1953: 77273,
    1977: 142832, 1985: 180088, 1990: 213215, 1995: 244814, 2000: 270101,
    2006: 298968, 2014: 416738, 2022: 515122,
  }

  payload = {
    "raj_t2": raj_t2,
    "india_1871_prov": india_1871_prov,
    "principal_states_1931": principal_states_1931,
    "princely_1931": princely_1931,
    "rajputana_ts": rajputana_ts,
    "india_1941_prov": india_1941_prov,
    "india_1951_states": india_1951_states,
    "india_state_ts": india_state_ts,
    "saket_dist_ts": saket_dist_ts,
    "ind_dist_2001": ind_dist_2001,
    "ind_dist_2011": ind_dist_2011,
    "ind_dist_proj": ind_dist_proj,
    "pak_prov_ts": pak_prov_ts,
    "pak_one_unit_ts": pak_one_unit_ts,
    "pak_div_ts": pak_div_ts,
    "pak_dist_ts": pak_dist_ts,
    "pak_dist_2017": pak_dist_2017,
    "bgd_div_ts": bgd_div_ts,
    "bgd_region_ts": bgd_region_ts,
    "bgd_zila_ts": bgd_zila_ts,
    "bgd_zila_2011_2022": bgd_zila_2011_2022,
    "lka_prov_ts": lka_prov_ts,
    "lka_dist_ts": lka_dist_ts,
    "npl_national": npl_national,
    "npl_dist_ts": npl_dist_ts,
    "npl_dev_ts": npl_dev_ts,
    "npl_prov_ts": npl_prov_ts,
    "btn_national_ts": btn_national_ts,
    "btn_dzong_2005_2017": btn_dzong_2005_2017,
    "mdv_ts": mdv_ts,
  }
  with open(out_json, "w", encoding="utf-8") as fh:
    json.dump(payload, fh, indent=2, ensure_ascii=False)
  print(f"[enum] Wrote {out_json}")
  return payload


if __name__ == "__main__":
  parse_atlas_cache()
  build_modern_and_historical_geoms()
  build_enumerations()
