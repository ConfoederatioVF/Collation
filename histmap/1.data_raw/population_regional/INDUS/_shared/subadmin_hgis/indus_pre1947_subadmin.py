"""Pre-1947 contemporaneous historical sub-administrative compositing for Operation Viscount INDUS.

Strict Tier precedence across -600..1940:
  Tier 1 (OpenHistoricalMap vectors & official census enumerations)
  -> Tier 2 (Audited Wikimedia historical SVGs)
  -> Tier 3 (Audited Harbinger v3.2 raster-traced historical atlas plates)
  -> z=1 outer polity fallback (atlas_defacto only; zero banned de-jure layer).
"""

import json
import os
import re
import unicodedata

from shapely.geometry import LineString, Polygon, box, shape
from shapely.ops import linemerge, unary_union

_RIVER_HALVES_CACHE = None


def _load_river_halves(arg0_svea_root):
  """Builds clean west-east (north/south) and south-north (west/east) half-plane splitters from Natural Earth 10m rivers."""
  global _RIVER_HALVES_CACHE
  if _RIVER_HALVES_CACHE is not None:
    return _RIVER_HALVES_CACHE
  rp = os.path.join(arg0_svea_root, "histmap/1.data_raw/population_regional/_shared/_gis_cache/ne_10m_rivers_lake_centerlines.geojson")
  by_nm = {}
  if os.path.exists(rp):
    gj = json.loads(open(rp, "r", encoding="utf-8").read())
    for f in gj.get("features", []):
      nm = f.get("properties", {}).get("name") or ""
      if nm in ("Sutlej", "Banas", "Tungabhadra", "Penner", "Krishna", "Wainganga", "Son"):
        by_nm.setdefault(nm, []).append(shape(f["geometry"]))

  def best_line(arg0_nm):
    gs = by_nm.get(arg0_nm) or []
    if not gs:
      return None
    u = unary_union(gs)
    if u.geom_type == "LineString":
      return u
    try:
      lm = linemerge(u)
    except Exception:
      lm = u
    if lm.geom_type == "LineString":
      return lm
    lines = [g for g in lm.geoms if g.geom_type == "LineString"]
    return max(lines, key=lambda l: l.length) if lines else None

  def we_halves(arg0_pts):
    pts = list(arg0_pts)
    if pts[0][0] > pts[-1][0]:
      pts.reverse()
    x0, y0 = pts[0]
    xn, yn = pts[-1]
    nh = Polygon([(58.0, y0)] + pts + [(102.0, yn), (102.0, 42.0), (58.0, 42.0), (58.0, y0)]).buffer(0)
    sh = Polygon([(58.0, y0)] + pts + [(102.0, yn), (102.0, 0.0), (58.0, 0.0), (58.0, y0)]).buffer(0)
    return nh, sh

  def sn_halves(arg0_pts):
    pts = list(arg0_pts)
    if pts[0][1] > pts[-1][1]:
      pts.reverse()
    x0, y0 = pts[0]
    xn, yn = pts[-1]
    wh = Polygon([(x0, 0.0)] + pts + [(xn, 42.0), (58.0, 42.0), (58.0, 0.0), (x0, 0.0)]).buffer(0)
    eh = Polygon([(x0, 0.0)] + pts + [(xn, 42.0), (102.0, 42.0), (102.0, 0.0), (x0, 0.0)]).buffer(0)
    return wh, eh

  out = {}
  for nm in ("Sutlej", "Krishna"):
    ln = best_line(nm)
    if ln is not None:
      out[nm] = we_halves(ln.coords)
  # Tungabhadra-Penner natural river arc across 74.5..80.2E for 200 CE Satavahana-Chutu frontier
  pen = best_line("Penner")
  tb_pen_pts = [(74.5, 14.30), (75.55, 14.62), (76.32, 15.27), (76.95, 15.05), (77.60, 14.78)]
  if pen is not None:
    p_pts = sorted([(x, y) for x, y in pen.coords if x >= 77.75], key=lambda c: c[0])
    if p_pts:
      tb_pen_pts.extend(p_pts[::max(1, len(p_pts) // 25)])
  out["TungabhadraPenner"] = we_halves(tb_pen_pts)
  # Kaimur Scarp + Son River curve along 79.5..83.6E for 1600/1700-1730 Allahabad-Gondwana frontier
  son = best_line("Son")
  son_pts = [(79.40, 24.72), (80.15, 24.52), (80.85, 24.38), (81.30, 24.34)]
  if son is not None:
    s_pts = [(x, y) for x, y in son.coords if 81.35 <= x <= 83.80 and 24.10 <= y <= 24.95]
    if s_pts:
      s_pts.sort(key=lambda c: c[0])
      son_pts.extend(s_pts[::max(1, len(s_pts) // 30)])
  out["SonKaimur"] = we_halves(son_pts)
  bn = best_line("Banas")
  if bn is not None:
    pts = list(bn.coords)
    if pts[0][0] > pts[-1][0]:
      pts.reverse()
    # Extend Banas SW along Mount Abu / Luni divide toward Rann
    ext = [(71.2, 24.95), (72.1, 24.62), (72.75, 24.58), (73.15, 24.72)] + pts
    out["Banas"] = we_halves(ext)
  wg = best_line("Wainganga")
  if wg is not None:
    out["Wainganga"] = sn_halves(wg.coords)
  # Natural Takht-i-Sulaiman / Gomal watershed curve across 68.2..71.2E
  out["Sulaiman"] = we_halves([
    (67.8, 30.65), (68.45, 30.88), (69.05, 31.18), (69.55, 31.42),
    (69.92, 31.60), (70.32, 31.38), (70.72, 31.12), (71.15, 30.92),
  ])
  _RIVER_HALVES_CACHE = out
  return out


def _apply_physiographic_split(arg0_units, arg1_pat_a, arg2_pat_b, arg3_half_a, arg4_half_b, arg5_band, arg6_vsu):
  """Replaces a coarse straight-chord seam between two adjacent units strictly inside `arg5_band` using natural river/watershed halves."""
  idx_a = next((i for i, u in enumerate(arg0_units) if re.search(arg1_pat_a, u["name"], re.I)), None)
  idx_b = next((i for i, u in enumerate(arg0_units) if re.search(arg2_pat_b, u["name"], re.I)), None)
  if idx_a is None or idx_b is None:
    return
  ga = arg0_units[idx_a]["geometry"]
  gb = arg0_units[idx_b]["geometry"]
  band_u = arg6_vsu.repair_polygon_geometry(unary_union([ga, gb]).intersection(arg5_band))
  if band_u is None or band_u.is_empty:
    return
  ga_out = arg6_vsu.repair_polygon_geometry(ga.difference(arg5_band))
  gb_out = arg6_vsu.repair_polygon_geometry(gb.difference(arg5_band))
  ga_in = arg6_vsu.repair_polygon_geometry(band_u.intersection(arg3_half_a))
  gb_in = arg6_vsu.repair_polygon_geometry(band_u.intersection(arg4_half_b))
  new_a = arg6_vsu.repair_polygon_geometry(unary_union([x for x in (ga_out, ga_in) if x is not None and not x.is_empty]))
  new_b = arg6_vsu.repair_polygon_geometry(unary_union([x for x in (gb_out, gb_in) if x is not None and not x.is_empty]))
  if new_a is not None and not new_a.is_empty:
    arg0_units[idx_a]["geometry"] = new_a
    arg0_units[idx_a].pop("cache_key", None)
    arg0_units[idx_a]["area"] = new_a.area
  if new_b is not None and not new_b.is_empty:
    arg0_units[idx_b]["geometry"] = new_b
    arg0_units[idx_b].pop("cache_key", None)
    arg0_units[idx_b]["area"] = new_b.area


FOREIGN_RE = re.compile(
  r"\b(persia|afghanistan|seljuq|seljuk|sasanian|sassanian|abbasid|umayyad|seleucid|macedon|macedonian|"
  r"timurid|mongol|qing|han|tang|song|wei|ming|liao|jin|nanzhao|ganden phodrang|tibet|china|"
  r"burma|ava|konbaung|toungoo|pyu|thaton|dvaravati|lanna|siam|thailand|pamir|khotan|karakhanid|"
  r"khiva|bukhara|kokand|turkic|kyrgyz|russia|soviet|mrauku|mrauk[\s-]+u|arakan|karenni|shan|"
  r"mawkmai|pangtara|mongyang|hsenwi|kengtung|mogaung|samka|mawson|khorasan|warlord|warlords|"
  r"yettishar|haripunjaya|hariphunchai|srivijaya|malacca|khmer|lavo|beikthano|tagaung|sriksetra|sri ksetra|"
  r"binnaka|maingmaw|wa states|zhangzhung|monyul|margiana|funan|suren|tarim|iran|oman|indochina|"
  r"ilkhanate|moghulistan|afsharid|qajar|hotak|hsipaw|mongmit|monghsu|hsawnghsup|"
  r"singaling|wuntho|tawngpeng|lawksawk|manglon|kehsi|mongkung|mongnawng|"
  r"tuyuhun|protectorate of the western regions|pagan kingdom|kingdom of dali|dali kingdom|yuan dynasty|great yuan|myinsaing|"
  r"great zhou|great meng|mong mao|tsangpa|phagmodrupa|ngari khorsum|mangyul gungthang|"
  r"kingdom of guge|purang-guge|yumtan|osung|khoshut|yarkent|guarded domains of iran|"
  r"hanthawaddy|chiang mai|tambralinga|chenla|halin|xiongnu|chaghaniyan|khuttal|saffarid|farighunid|"
  r"aceh|langkat|deli|serdang|great britain military|netherlands military|dzungar|chagatai)\b",
  re.I,
)

CANONICAL_PRE1870 = {
  "mediankingdom": "Median Empire",
  "janapadaofsurasena": "Surasena",
  "kingdomofsurasena": "Surasena",
  "janapadaofasmaka": "Asmaka",
  "asmakakingdom": "Asmaka",
  "janapadaofavanti": "Avanti",
  "kingdomofavanti": "Avanti",
  "janapadaofkasi": "Kashi",
  "kingdomofkasi": "Kashi",
  "janapadaofpancala": "Panchala",
  "panchalakingdom": "Panchala",
  "janapadaofcedi": "Chedi",
  "chedikingdom": "Chedi",
  "janapadaofkuru": "Kuru",
  "kurukingdom": "Kuru",
  "janapadaofkosala": "Kosala",
  "kosalakingdom": "Kosala",
  "janapadaofvajji": "Vajji",
  "vajjiconfederacy": "Vajji",
  "janapadaofmalla": "Malla",
  "mallarepublic": "Malla",
  "janapadaofvatsa": "Vatsa",
  "vatsakingdom": "Vatsa",
  "janapadaofgandhara": "Gandhara",
  "gandharakingdom": "Gandhara",
  "janapadaofmagadha": "Magadha",
  "magadhakingdom": "Magadha",
  "janapadaofmatsya": "Matsya",
  "matsyakingdom": "Matsya",
  "janapadaofkamboja": "Kamboja",
  "kingdomofkalinga": "Kalinga",
}


def norm_key(arg0_text):
  """Returns lowercase ASCII alphanumeric normalisation key."""
  s = unicodedata.normalize("NFKD", str(arg0_text or "")).encode("ascii", "ignore").decode("ascii")
  return re.sub(r"[^a-z0-9]+", "", s.lower().strip())


def is_foreign_polity(arg0_name):
  """Returns True if polity belongs outside macro-region INDUS."""
  return bool(FOREIGN_RE.search(str(arg0_name or "")))


def find_ohm_geom(arg0_ohm_list, arg1_name_exact, arg2_yr, arg3_vsu):
  """Returns repaired unioned OHM polygon matching exact name active at `arg2_yr`, or None."""
  tgt = norm_key(arg1_name_exact)
  matches = [x["geometry"] for x in arg0_ohm_list if x["norm"] == tgt and x["start"] <= arg2_yr <= x["end"]]
  if not matches:
    return None
  return arg3_vsu.repair_polygon_geometry(unary_union(matches))


def make_plate_unit(arg0_feat, arg1_plate_id, arg2_yr, arg3_extra=None):
  """Converts a loaded audited plate feature into a standardised SVEA subadmin unit dict."""
  nm = arg0_feat["name"]
  nk = norm_key(nm)
  is_isl = any(x in nk for x in ("ceylon", "lanka", "anuradhapura", "andaman", "maldiv", "ilamandalam", "lakshadweep"))
  is_city = nk in ("delhiprovince", "delhi", "portuguesegoa", "goaportugueseindia")
  is_tribal = any(x in nk for x in ("protectedfrontiertribes", "gondwanaandeasterntribal"))
  rec = {
    "code": f"pl_{arg1_plate_id}_{nk}_{arg2_yr}",
    "name": nm,
    "population": None,
    "source": arg1_plate_id,
    "source_year": arg2_yr,
    "border_source": "plate_traced",
    "plate_source_id": arg1_plate_id,
    "is_island": is_isl,
    "is_city_state": is_city,
    "historically_invariant_border": is_isl,
    "geometry": arg0_feat["geometry"],
    "cache_key": f"pl_{arg1_plate_id}_{nk}",
    "area": arg0_feat["area"],
    "priority": 1.5,
  }
  if is_tribal:
    rec["is_recognised_tribal_polity"] = True
  if arg3_extra:
    rec.update(arg3_extra)
  return rec


def lookup_raj_census_year(arg0_enums, arg1_yr):
  """Maps 1870..1940 HYDE decennial years to Census of India 1871-72..1941."""
  cy = {1870: 1872, 1880: 1881, 1890: 1891, 1900: 1901, 1910: 1911, 1920: 1921, 1930: 1931, 1940: 1941}.get(arg1_yr)
  if cy is None:
    return None, {}
  if cy == 1872:
    return 1872, dict(arg0_enums.get("india_1871_prov", {}))
  if cy == 1941:
    return 1941, dict(arg0_enums["india_1941_prov"])
  out = {}
  for nm, d in arg0_enums["raj_t2"].items():
    val = d.get(cy) if cy in d else d.get(str(cy))
    if val is not None:
      out[nm] = float(val)
  return cy, out


def build_british_raj_year(arg0_yr, arg1_plates, arg2_ohm, arg3_geoms, arg4_enums, arg5_interp_fn, arg6_vsu):
  """Builds 1870..1940 British Raj Provinces + Princely States from audited british_india_1920_divisions + Tier 1 OHM + Census of India."""
  cy, raj_pops = lookup_raj_census_year(arg4_enums, arg0_yr)
  src_tag = f"census_of_india_{cy}" if cy else "british_india_1920_divisions"
  pl_feats = {f["name"]: f for f in arg1_plates["british_india_1920_divisions"]}
  bp = arg3_geoms["british_provinces"]
  pr1931 = arg4_enums.get("principal_states_1931", {})
  raj_t2 = arg4_enums.get("raj_t2", {})

  def rp_get(*arg0_keys):
    for k in arg0_keys:
      if k in raj_pops and raj_pops[k] is not None:
        return float(raj_pops[k])
    return None

  def scale_1931_state(arg0_state_key, arg1_agency_key):
    val31 = pr1931.get(arg0_state_key)
    if not val31 or abs(int(cy) - 1931) > 10:
      return None
    if cy == 1931:
      return float(val31)
    ag31 = raj_t2.get(arg1_agency_key, {}).get(1931) or raj_t2.get(arg1_agency_key, {}).get("1931")
    ag_cy = rp_get(arg1_agency_key)
    if ag31 and ag_cy:
      return round(float(val31) * (float(ag_cy) / float(ag31)))
    return None

  def g_of(arg0_name):
    return pl_feats[arg0_name]["geometry"]

  def union_of(*arg0_names):
    gs = [pl_feats[n]["geometry"] for n in arg0_names if n in pl_feats]
    return arg6_vsu.repair_polygon_geometry(unary_union(gs)) if gs else None

  units = []

  def add_raj_unit(arg0_name, arg1_geom, arg2_pop, arg3_src=None, arg4_bsrc="plate_traced", arg5_extra=None):
    if arg1_geom is None or arg1_geom.is_empty:
      return
    nk = norm_key(arg0_name)
    is_isl = any(x in nk for x in ("andaman", "ceylon", "maldiv"))
    is_city = nk in ("delhiprovince", "delhi", "portuguesegoa")
    rec = {
      "code": f"raj_{nk}_{arg0_yr}",
      "name": arg0_name,
      "population": None if arg2_pop is None else round(float(arg2_pop)),
      "source": arg3_src or src_tag,
      "source_year": cy or arg0_yr,
      "border_source": arg4_bsrc,
      "plate_source_id": "british_india_1920_divisions" if arg4_bsrc == "plate_traced" else None,
      "is_island": is_isl,
      "is_city_state": is_city,
      "historically_invariant_border": is_isl,
      "geometry": arg1_geom,
      "area": arg1_geom.area,
    }
    if arg5_extra:
      rec.update(arg5_extra)
    units.append(rec)

  # --- 1. British Provinces (historically adjusted by decade 1870..1940) ---
  if arg0_yr == 1870:
    add_raj_unit("Bengal Presidency", union_of("Bengal Presidency", "Bihar and Orissa Province", "Assam Province"), rp_get("Bengal"))
    add_raj_unit("North-Western Provinces and Oudh", g_of("United Provinces of Agra and Oudh"), rp_get("North-Western Provinces and Oudh"))
    add_raj_unit("Punjab Province", union_of("Punjab Province", "North-West Frontier Province (NWFP)", "Delhi Province"), rp_get("Punjab"))
    add_raj_unit("Bombay Presidency (incl. Sind)", union_of("Bombay Presidency", "Sind (Bombay Presidency)"), rp_get("Bombay (incl. Sind)", "Bombay"))
    add_raj_unit("Central Provinces and Berar", g_of("Central Provinces and Berar"), rp_get("Central Provinces and Berar"))
    add_raj_unit("Madras Presidency", g_of("Madras Presidency"), rp_get("Madras"))
    add_raj_unit("Ajmer-Merwara", g_of("Ajmer-Merwara"), rp_get("Ajmer-Merwara"))
    add_raj_unit("Coorg Province", g_of("Coorg Province"), rp_get("Coorg"))
    add_raj_unit("Andaman and Nicobar Islands", g_of("Andaman and Nicobar Islands"), rp_get("Andaman and Nicobar Islands"))
    add_raj_unit("British Baluchistan", g_of("British Baluchistan"), None)
  elif arg0_yr in (1880, 1890, 1900):
    beng_pop = (rp_get("Bengal") or 0.0) + (rp_get("Bihar and Orissa") or 0.0) + (rp_get("Bihar and Orissa States") or 0.0)
    punj_pop = (
      (rp_get("Punjab") or 0.0)
      + (rp_get("North-West Frontier Province (Districts and Administered Territories)") or 0.0)
      + (rp_get("North-West Frontier Province (Agencies and Tribal Areas)") or 0.0)
      + (rp_get("Delhi") or 0.0)
    )
    add_raj_unit("Bengal Presidency", union_of("Bengal Presidency", "Bihar and Orissa Province"), beng_pop or None)
    add_raj_unit("Assam Province", g_of("Assam Province"), (rp_get("Assam") or 0.0) + (rp_get("Assam States") or 0.0) or None)
    add_raj_unit("United Provinces of Agra and Oudh", g_of("United Provinces of Agra and Oudh"), (rp_get("United Provinces of Agra and Oudh") or 0.0) + (rp_get("United Provinces States") or 0.0) or None)
    add_raj_unit("Punjab Province", union_of("Punjab Province", "North-West Frontier Province (NWFP)", "Delhi Province"), punj_pop or None)
    add_raj_unit("Bombay Presidency (incl. Sind)", union_of("Bombay Presidency", "Sind (Bombay Presidency)"), rp_get("Bombay"))
    add_raj_unit("Central Provinces and Berar", g_of("Central Provinces and Berar"), (rp_get("Central Provinces and Berar") or 0.0) + (rp_get("Central Provinces States") or 0.0) or None)
    add_raj_unit("Madras Presidency", g_of("Madras Presidency"), (rp_get("Madras") or 0.0) + (rp_get("Other Madras States") or 0.0) or None)
    add_raj_unit("British Baluchistan", g_of("British Baluchistan"), rp_get("Baluchistan (Districts and Administered Territories)"))
    add_raj_unit("Ajmer-Merwara", g_of("Ajmer-Merwara"), rp_get("Ajmer-Merwara"))
    add_raj_unit("Coorg Province", g_of("Coorg Province"), rp_get("Coorg"))
    add_raj_unit("Andaman and Nicobar Islands", g_of("Andaman and Nicobar Islands"), rp_get("Andaman and Nicobar Islands"))
  elif arg0_yr == 1910:
    east_shell = union_of("Bengal Presidency", "Bihar and Orissa Province", "Assam Province")
    wb_bo_g = arg6_vsu.repair_polygon_geometry(east_shell.intersection(bp["bengal_1905_1911"]))
    eb_as_g = arg6_vsu.repair_polygon_geometry(east_shell.difference(wb_bo_g)) if wb_bo_g is not None else None
    add_raj_unit("Bengal (West Bengal, Bihar and Orissa)", wb_bo_g, 52668269.0 + (rp_get("Bihar and Orissa States") or 0.0))
    add_raj_unit("Eastern Bengal and Assam", eb_as_g, 34018527.0)
    add_raj_unit("United Provinces of Agra and Oudh", g_of("United Provinces of Agra and Oudh"), (rp_get("United Provinces of Agra and Oudh") or 0.0) + (rp_get("United Provinces States") or 0.0) or None)
    add_raj_unit("Punjab Province", union_of("Punjab Province", "Delhi Province"), (rp_get("Punjab") or 0.0) + (rp_get("Delhi") or 0.0) or None)
    nwfp_pop = (rp_get("North-West Frontier Province (Districts and Administered Territories)") or 0.0) + (rp_get("North-West Frontier Province (Agencies and Tribal Areas)") or 0.0)
    add_raj_unit("North-West Frontier Province (NWFP)", g_of("North-West Frontier Province (NWFP)"), nwfp_pop or None)
    add_raj_unit("Bombay Presidency (incl. Sind)", union_of("Bombay Presidency", "Sind (Bombay Presidency)"), rp_get("Bombay"))
    add_raj_unit("Central Provinces and Berar", g_of("Central Provinces and Berar"), (rp_get("Central Provinces and Berar") or 0.0) + (rp_get("Central Provinces States") or 0.0) or None)
    add_raj_unit("Madras Presidency", g_of("Madras Presidency"), (rp_get("Madras") or 0.0) + (rp_get("Other Madras States") or 0.0) or None)
    add_raj_unit("British Baluchistan", g_of("British Baluchistan"), rp_get("Baluchistan (Districts and Administered Territories)"))
    add_raj_unit("Ajmer-Merwara", g_of("Ajmer-Merwara"), rp_get("Ajmer-Merwara"))
    add_raj_unit("Coorg Province", g_of("Coorg Province"), rp_get("Coorg"))
    add_raj_unit("Andaman and Nicobar Islands", g_of("Andaman and Nicobar Islands"), rp_get("Andaman and Nicobar Islands"))
  elif arg0_yr in (1920, 1930):
    add_raj_unit("Bengal Presidency", g_of("Bengal Presidency"), rp_get("Bengal"))
    add_raj_unit("Assam Province", g_of("Assam Province"), rp_get("Assam"))
    add_raj_unit("Bihar and Orissa Province", g_of("Bihar and Orissa Province"), (rp_get("Bihar and Orissa") or 0.0) + (rp_get("Bihar and Orissa States") or 0.0) or None)
    add_raj_unit("United Provinces of Agra and Oudh", g_of("United Provinces of Agra and Oudh"), (rp_get("United Provinces of Agra and Oudh") or 0.0) + (rp_get("United Provinces States") or 0.0) or None)
    add_raj_unit("Punjab Province", g_of("Punjab Province"), rp_get("Punjab"))
    add_raj_unit("Delhi Province", g_of("Delhi Province"), rp_get("Delhi"))
    nwfp_pop = (rp_get("North-West Frontier Province (Districts and Administered Territories)") or 0.0) + (rp_get("North-West Frontier Province (Agencies and Tribal Areas)") or 0.0)
    add_raj_unit("North-West Frontier Province (NWFP)", g_of("North-West Frontier Province (NWFP)"), nwfp_pop or None)
    add_raj_unit("Bombay Presidency (incl. Sind)", union_of("Bombay Presidency", "Sind (Bombay Presidency)"), rp_get("Bombay"))
    add_raj_unit("Central Provinces and Berar", g_of("Central Provinces and Berar"), (rp_get("Central Provinces and Berar") or 0.0) + (rp_get("Central Provinces States") or 0.0) or None)
    add_raj_unit("Madras Presidency", g_of("Madras Presidency"), (rp_get("Madras") or 0.0) + (rp_get("Other Madras States") or 0.0) or None)
    add_raj_unit("British Baluchistan", g_of("British Baluchistan"), rp_get("Baluchistan (Districts and Administered Territories)"))
    add_raj_unit("Ajmer-Merwara", g_of("Ajmer-Merwara"), rp_get("Ajmer-Merwara"))
    add_raj_unit("Coorg Province", g_of("Coorg Province"), rp_get("Coorg"))
    add_raj_unit("Andaman and Nicobar Islands", g_of("Andaman and Nicobar Islands"), rp_get("Andaman and Nicobar Islands"))
  else:  # 1940 (post-1936 Sind & Bihar/Orissa separation via Tier 1 OHM)
    bo_shell = g_of("Bihar and Orissa Province")
    ohm_bih = find_ohm_geom(arg2_ohm, "Bihar Province", 1940, arg6_vsu)
    ohm_ori = find_ohm_geom(arg2_ohm, "Orissa", 1940, arg6_vsu)
    bih_g = arg6_vsu.repair_polygon_geometry(bo_shell.intersection(ohm_bih)) if ohm_bih is not None else arg6_vsu.repair_polygon_geometry(bo_shell.intersection(bp["bihar_1936_1947"]))
    ori_g = arg6_vsu.repair_polygon_geometry(bo_shell.difference(bih_g)) if bih_g is not None else (arg6_vsu.repair_polygon_geometry(bo_shell.intersection(ohm_ori)) if ohm_ori is not None else None)
    add_raj_unit("Bengal Presidency", g_of("Bengal Presidency"), rp_get("Bengal"))
    add_raj_unit("Assam Province", g_of("Assam Province"), rp_get("Assam"))
    add_raj_unit("Bihar Province", bih_g, rp_get("Bihar"), arg4_bsrc="primary_hgis")
    add_raj_unit("Orissa Province", ori_g, (rp_get("Orissa") or 0.0) + (rp_get("Eastern States Agency") or 0.0) or None, arg4_bsrc="primary_hgis")
    add_raj_unit("United Provinces of Agra and Oudh", g_of("United Provinces of Agra and Oudh"), (rp_get("United Provinces of Agra and Oudh") or 0.0) + (rp_get("United Provinces States") or 0.0) or None)
    add_raj_unit("Punjab Province", g_of("Punjab Province"), rp_get("Punjab"))
    add_raj_unit("Delhi Province", g_of("Delhi Province"), rp_get("Delhi"))
    nwfp_pop = (rp_get("North-West Frontier Province") or 0.0) + (rp_get("NWFP Agencies") or 0.0)
    add_raj_unit("North-West Frontier Province (NWFP)", g_of("North-West Frontier Province (NWFP)"), nwfp_pop or None)
    add_raj_unit("Bombay Presidency", g_of("Bombay Presidency"), rp_get("Bombay"))
    add_raj_unit("Sind Province", g_of("Sind (Bombay Presidency)"), rp_get("Sind"))
    add_raj_unit("Central Provinces and Berar", g_of("Central Provinces and Berar"), (rp_get("Central Provinces and Berar") or 0.0) + (rp_get("Central Provinces States") or 0.0) or None)
    add_raj_unit("Madras Presidency", g_of("Madras Presidency"), (rp_get("Madras") or 0.0) + (rp_get("Other Madras States") or 0.0) or None)
    add_raj_unit("British Baluchistan", g_of("British Baluchistan"), rp_get("Baluchistan"))
    add_raj_unit("Ajmer-Merwara", g_of("Ajmer-Merwara"), rp_get("Ajmer-Merwara"))
    add_raj_unit("Coorg Province", g_of("Coorg Province"), rp_get("Coorg"))
    add_raj_unit("Andaman and Nicobar Islands", g_of("Andaman and Nicobar Islands"), rp_get("Andaman and Nicobar Islands"))

  # --- 2. Named Princely States & Agencies (from audited british_india_1920_divisions) ---
  bah_pop = scale_1931_state("Bahawalpur", "Punjab States Agency")
  punj_st_tot = (rp_get("Punjab States Agency") or 0.0) + (rp_get("Punjab States") or 0.0)
  punj_st_rem = max(0.0, punj_st_tot - (bah_pop or 0.0)) if punj_st_tot > 0 else None

  wisa_tot = rp_get("Western India States Agency")
  kutch_pop = scale_1931_state("Cutch", "Western India States Agency")
  kath_pop = (wisa_tot - kutch_pop) if (wisa_tot and kutch_pop and wisa_tot > kutch_pop) else wisa_tot

  baroda_guj_pop = (rp_get("Baroda State", "Baroda") or 0.0) + (rp_get("Bombay States") or 0.0)
  cia_pop = (rp_get("Central India Agency") or 0.0) + (rp_get("Gwalior State", "Gwalior") or 0.0)
  cb_pop = scale_1931_state("Cooch Behar", "Bengal States")
  trp_pop = scale_1931_state("Tripura", "Bengal States")
  man_pop = rp_get("Manipur State") or scale_1931_state("Manipur", "Assam States")

  raj_agency_g = union_of("Rajputana Agency", "Banswara-Jhalawar Enclave", "Sironj Enclave (Tonk State)")
  add_raj_unit("Hyderabad State (Nizam Dominions)", g_of("Hyderabad State (Nizam Dominions)"), rp_get("Hyderabad State", "Hyderabad"))
  add_raj_unit("Mysore State", g_of("Mysore State"), rp_get("Mysore State", "Mysore"))
  add_raj_unit("Jammu and Kashmir", g_of("Jammu and Kashmir"), rp_get("Jammu and Kashmir State", "Jammu and Kashmir"))
  add_raj_unit("Rajputana Agency", raj_agency_g, rp_get("Rajputana Agency"), arg5_extra={"is_attested_exclave": True})
  add_raj_unit("Central India Agency", g_of("Central India Agency"), cia_pop or None)
  add_raj_unit("Baroda and Gujarat States", g_of("Baroda and Gujarat States"), baroda_guj_pop or None, arg5_extra={"is_attested_exclave": True})
  add_raj_unit("Kathiawar and Western India States", g_of("Kathiawar and Western India States"), kath_pop)
  add_raj_unit("Kutch State", g_of("Kutch State"), kutch_pop)
  add_raj_unit("Bahawalpur State", g_of("Bahawalpur State"), bah_pop)
  add_raj_unit("Punjab States (Patiala, Phulkian and Hill States)", g_of("Punjab States (Patiala, Phulkian and Hill States)"), punj_st_rem, arg5_extra={"is_attested_exclave": True})
  add_raj_unit("Baluchistan States (Kalat, Las Bela, Kharan)", g_of("Baluchistan States (Kalat, Las Bela, Kharan)"), rp_get("Baluchistan States"))
  add_raj_unit("Travancore State", g_of("Travancore State"), rp_get("Travancore State", "Travancore"))
  add_raj_unit("Cochin State", g_of("Cochin State"), rp_get("Cochin State", "Cochin"))
  add_raj_unit("Manipur State", g_of("Manipur State"), man_pop)
  add_raj_unit("Cooch Behar State", g_of("Cooch Behar State"), cb_pop)
  add_raj_unit("Tripura (Hill Tipperah)", g_of("Tripura (Hill Tipperah)"), trp_pop)
  add_raj_unit("Kingdom of Sikkim", g_of("Kingdom of Sikkim"), rp_get("Sikkim State", "Sikkim"))
  add_raj_unit("Portuguese Goa", g_of("Portuguese Goa"), rp_get("Goa (Portuguese India)"), arg3_src="census_of_portuguese_india")

  # --- 3. Ceylon Provinces (1870..1940, official Census of Ceylon) ---
  lka_p = arg3_geoms["lka_provs"]
  lka_enum = arg4_enums["lka_prov_ts"]
  if arg0_yr == 1870:
    prov_map = [
      ("Western Ceylon", unary_union([lka_p["Western"], lka_p["Sabaragamuwa"]]).buffer(0), arg5_interp_fn(lka_enum["Western"], 1871)),
      ("Central Ceylon", unary_union([lka_p["Central"], lka_p["Uva"]]).buffer(0), arg5_interp_fn(lka_enum["Central"], 1871)),
      ("Southern Ceylon", lka_p["Southern"], arg5_interp_fn(lka_enum["Southern"], 1871)),
      ("Northern Ceylon", unary_union([lka_p["Northern"], lka_p["North Central"]]).buffer(0), arg5_interp_fn(lka_enum["Northern"], 1871)),
      ("Eastern Ceylon", lka_p["Eastern"], arg5_interp_fn(lka_enum["Eastern"], 1871)),
      ("North Western Ceylon", lka_p["North Western"], arg5_interp_fn(lka_enum["North Western"], 1871)),
    ]
  elif arg0_yr == 1880:
    prov_map = [
      ("Western Ceylon", unary_union([lka_p["Western"], lka_p["Sabaragamuwa"]]).buffer(0), arg5_interp_fn(lka_enum["Western"], 1881)),
      ("Central Ceylon", unary_union([lka_p["Central"], lka_p["Uva"]]).buffer(0), arg5_interp_fn(lka_enum["Central"], 1881)),
      ("Southern Ceylon", lka_p["Southern"], arg5_interp_fn(lka_enum["Southern"], 1881)),
      ("Northern Ceylon", unary_union([lka_p["Northern"], lka_p["North Central"]]).buffer(0), arg5_interp_fn(lka_enum["Northern"], 1881)),
      ("Eastern Ceylon", lka_p["Eastern"], arg5_interp_fn(lka_enum["Eastern"], 1881)),
      ("North Western Ceylon", lka_p["North Western"], arg5_interp_fn(lka_enum["North Western"], 1881)),
      ("North Central Ceylon", lka_p["North Central"], arg5_interp_fn(lka_enum["North Central"], 1881)),
    ]
  else:
    prov_map = [(f"{k} Province (Ceylon)", g, arg5_interp_fn(lka_enum[k], arg0_yr)) for k, g in lka_p.items()]
  for nm, g, pop in prov_map:
    add_raj_unit(nm, g, pop, arg3_src="census_of_ceylon", arg4_bsrc="primary_hgis", arg5_extra={"is_island": True, "historically_invariant_border": True})

  # --- 4. Nepal, Bhutan, Maldives ---
  npl_pop = arg5_interp_fn(arg4_enums["npl_national"], cy or arg0_yr) if arg0_yr >= 1910 else None
  add_raj_unit("Kingdom of Nepal", g_of("Kingdom of Nepal"), npl_pop, arg3_src="cbs_nepal_rana_census" if npl_pop else "british_india_1920_divisions", arg5_extra={"historically_invariant_border": True})
  btn_pop = 300000.0 if arg0_yr == 1940 else None
  add_raj_unit("Kingdom of Bhutan", g_of("Kingdom of Bhutan"), btn_pop, arg3_src="chamber_of_princes_return_1939" if btn_pop else "british_india_1920_divisions", arg5_extra={"historically_invariant_border": True})
  mdv_pop = arg5_interp_fn(arg4_enums["mdv_ts"], arg0_yr) if arg0_yr >= 1910 else None
  add_raj_unit("Sultanate of the Maldives", arg3_geoms["mdv_whole"], mdv_pop, arg3_src="census_of_maldives" if mdv_pop else "maldives_hgis", arg4_bsrc="primary_hgis", arg5_extra={"is_island": True, "historically_invariant_border": True})

  units.sort(key=lambda x: x["area"], reverse=True)
  return units


def build_pre1870_year(arg0_yr, arg1_active_dfc, arg2_plates, arg3_ohm, arg4_geoms, arg5_vsu, arg6_svea_root=None):
  """Builds -600..1860 units via strict Tier precedence: audited plate_traced > OHM > atlas_defacto (z=1 fallback)."""
  plate_units = []
  suppress_dfc_re = None

  if -300 <= arg0_yr <= -200:
    for f in arg2_plates["maurya_250bce_joppen"]:
      extra = {"is_historically_straight_parallel": True} if "southern tamil" in f["name"].lower() else None
      plate_units.append(make_plate_unit(f, "maurya_250bce_joppen", arg0_yr, extra))
    suppress_dfc_re = re.compile(r"\b(maurya|kalinga|chola|pandya|chera|satiyaputra|anuradhapura|kashmir)\b", re.I)

  elif 400 <= arg0_yr <= 500:
    for f in arg2_plates["joppen_350ce_gupta"]:
      extra = {"is_historically_straight_parallel": True} if "protected frontier" in f["name"].lower() else None
      plate_units.append(make_plate_unit(f, "joppen_350ce_gupta", arg0_yr, extra))
    suppress_dfc_re = re.compile(r"\b(gupta|vakataka|western satrap|saka|kashmir|samatata|anuradhapura|madraka|yaudheya|malava|arjunayana)\b", re.I)

  elif 800 <= arg0_yr <= 900:
    for f in arg2_plates["kanauj_triangle_800_svg"]:
      plate_units.append(make_plate_unit(f, "kanauj_triangle_800_svg", arg0_yr))
    suppress_dfc_re = re.compile(r"\b(rashtrakuta|pratihara|pala)\b", re.I)

  elif 1000 <= arg0_yr <= 1200:
    for f in arg2_plates["chola_mandalams_11c_svg"]:
      if "ratta padi" in f["name"].lower():
        # Merge southern Chalukya fringe cleanly into Western Chalukya Empire in 1100
        plate_units.append(make_plate_unit(f, "chola_mandalams_11c_svg", arg0_yr, {"name": "Western Chalukya Empire", "priority": 0.5}))
        continue
      plate_units.append(make_plate_unit(f, "chola_mandalams_11c_svg", arg0_yr, {"priority": 2.0}))
    suppress_dfc_re = re.compile(r"\b(chola|chera|pandya|ay kingdom|rajarata)\b", re.I)

  elif arg0_yr == 1300:
    for f in arg2_plates["delhi_sultanate_1340_iqtas"]:
      plate_units.append(make_plate_unit(f, "delhi_sultanate_1340_iqtas", arg0_yr))
    suppress_dfc_re = re.compile(r"\b(sultanate of delhi|delhi sultanate)\b", re.I)

  elif arg0_yr == 1500:
    for f in arg2_plates["india_1525_joppen_svg"]:
      plate_units.append(make_plate_unit(f, "india_1525_joppen_svg", arg0_yr))
    suppress_dfc_re = re.compile(
      r"\b(delhi|kashmir|sind|multan|rajput|mewar|marwar|gujarat|malwa|khandesh|berar|ahmadnagar|bidar|bijapur|golconda|bahmani|gondwana|gajapati|orissa|bengal|vijayanagara)\b",
      re.I,
    )

  elif arg0_yr == 1600:
    for f in arg2_plates["india_1605_mughal_subahs_svg"]:
      if "mughal empire" in f["name"].lower():
        continue
      plate_units.append(make_plate_unit(f, "india_1605_mughal_subahs_svg", arg0_yr, {"priority": 1.0}))
    for f in arg2_plates["schwartzberg_083c_mughal_1707"]:
      if "gondwana" in f["name"].lower():
        plate_units.append(make_plate_unit(f, "schwartzberg_083c_mughal_1707", arg0_yr, {"priority": 1.5}))
    for f in arg2_plates["schwartzberg_082a_mughal_1605"]:
      plate_units.append(make_plate_unit(f, "schwartzberg_082a_mughal_1605", arg0_yr, {"priority": 2.0}))
    suppress_dfc_re = re.compile(
      r"\b(mughal|ahmadnagar|bidar|bijapur|golconda|vijayanagara|madurai|thanjavur|gingee|keladi|nayak|goa|state of india|mewar|orchha|kangra|kashmir|sind|gujarat|malwa|khandesh|berar|bengal|orissa|bihar|gondwana|garha|deogarh|chanda)\b",
      re.I,
    )

  elif 1700 <= arg0_yr <= 1730:
    for f in arg2_plates["schwartzberg_083c_mughal_1707"]:
      nl = f["name"].lower()
      # Core=1.0, Gondwana=1.5 (below 082a Subahs so Allahabad/Jharkhand keep crisp organic southern borders), Deccan Subahs=3.0
      prio = 1.0 if "mughal empire core" in nl else (1.5 if "gondwana" in nl else 3.0)
      plate_units.append(make_plate_unit(f, "schwartzberg_083c_mughal_1707", arg0_yr, {"priority": prio}))
    for f in arg2_plates["schwartzberg_082a_mughal_1605"]:
      if "ahmadnagar" in f["name"].lower():
        continue
      plate_units.append(make_plate_unit(f, "schwartzberg_082a_mughal_1605", arg0_yr, {"priority": 2.0}))
    suppress_dfc_re = re.compile(
      r"\b(mughal|maratha|bijapur|golconda|ahmadnagar|bidar|carnatic|mysore|keladi|madurai|travancore|cochin|thanjavur|hyderabad|bengal|awadh|oudh|sind|punjab|rajput|mewar|marwar|amber|jaipur|gondwana|garha|deogarh|chanda)\b",
      re.I,
    )

  elif 1740 <= arg0_yr <= 1770:
    # Keep Mysore, Travancore, and Hyderabad/Carnatic from 1760 SVG at priority=1.0 to fill Southern peninsula below Maratha plate crop
    for f in arg2_plates["india_1760_maratha_svg"]:
      nl = f["name"].lower()
      if any(x in nl for x in ("maratha confederacy", "awadh", "bengal", "durrani")):
        continue
      plate_units.append(make_plate_unit(f, "india_1760_maratha_svg", arg0_yr, {"priority": 1.0}))
    for f in arg2_plates["maratha_confederacy_1760_subas"]:
      nm_clean = "Durrani Punjab and Upper Indus" if "durrani empire" in f["name"].lower() else f["name"]
      plate_units.append(make_plate_unit(f, "maratha_confederacy_1760_subas", arg0_yr, {"priority": 2.0, "name": nm_clean}))
    suppress_dfc_re = re.compile(
      r"\b(mughal|maratha|peshwa|scindia|holkar|gaekwad|bhonsale|nagpur|gwalior|indore|baroda|hyderabad|nizam|carnatic|mysore|travancore|awadh|oudh|bengal|durrani|sikh|sind|thatta|multan|cutch|rajput|mewar|marwar|jaipur|bhopal|east india|british)\b",
      re.I,
    )

  elif 1780 <= arg0_yr <= 1820:
    for f in arg2_plates["india_1805_joppen_svg"]:
      nm_clean = "Durrani Indus Frontier" if "durrani empire" in f["name"].lower() else f["name"]
      plate_units.append(make_plate_unit(f, "india_1805_joppen_svg", arg0_yr, {"priority": 2.0, "name": nm_clean}))
    ohm_kutch = find_ohm_geom(arg3_ohm, "Kingdom of Kutch", arg0_yr, arg5_vsu)
    if ohm_kutch is not None:
      plate_units.append({
        "code": f"ohm_kutch_{arg0_yr}",
        "name": "Kingdom of Kutch",
        "population": None,
        "source": "ohm_indus_admin_vectors",
        "source_year": arg0_yr,
        "border_source": "primary_hgis",
        "is_island": False,
        "is_city_state": False,
        "historically_invariant_border": False,
        "geometry": ohm_kutch,
        "priority": 2.5,
        "area": ohm_kutch.area,
      })
    suppress_dfc_re = re.compile(
      r"\b(princely states|east india|british india|maratha|peshwa|scindia|holkar|gaekwad|bhonsale|nagpur|gwalior|indore|baroda|hyderabad|nizam|carnatic|mysore|travancore|cochin|awadh|oudh|bengal|durrani|sikh|sind|bahawalpur|rajput|mewar|marwar|jaipur|alwar|bharatpur|rampur|nepal|cooch behar|kurnool|goa|state of india|mughal)\b",
      re.I,
    )

  elif 1830 <= arg0_yr <= 1860:
    eic_enums_1850 = {
      "madraspresidency": (22031697.0, "madras_quinquennial_1851"),
      "bombaypresidency": (11109067.0, "eic_parliamentary_return_1851"),
      "bengalpresidency": (40852397.0, "eic_parliamentary_return_1853"),
      "northwesternprovinces": (30271885.0, "nwp_census_1853"),
    }
    eic_enums_1860 = dict(eic_enums_1850)
    eic_enums_1860["punjabprovincebritish"] = (12717821.0, "punjab_census_1855")
    eic_enums_1860["britishceylon"] = (1697975.0, "ceylon_blue_book_1857")
    enum_map = eic_enums_1850 if arg0_yr == 1850 else (eic_enums_1860 if arg0_yr == 1860 else {})
    for f in arg2_plates["schwartzberg_097a_admin_1857"]:
      nk = norm_key(f["name"])
      extra = {"priority": 2.0}
      if nk in enum_map:
        extra["population"] = enum_map[nk][0]
        extra["source"] = enum_map[nk][1]
      plate_units.append(make_plate_unit(f, "schwartzberg_097a_admin_1857", arg0_yr, extra))
    suppress_dfc_re = re.compile(r".*", re.I)

  # Strictly z=1 lowest outer polity fallback: atlas_defacto
  dfc_units = []
  for pol in arg1_active_dfc:
    if pol["gid"] == "11690872231" and arg0_yr >= 0:
      continue
    if pol["gid"] == "57154763621" and arg0_yr >= -345:
      continue
    if pol["gid"] == "84371438789" and arg0_yr == -600:
      continue
    if pol["gid"] == "1971" and arg0_yr < 1490:
      continue
    if is_foreign_polity(pol["name"]):
      continue
    if suppress_dfc_re is not None and suppress_dfc_re.search(pol["name"]):
      continue
    nk = norm_key(pol["name"])
    if nk == "princelystates" or "princelystates" in nk:
      continue
    if pol["area"] < 0.04:
      continue
    if 1580 <= arg0_yr <= 1770 and pol["area"] < 0.35 and not any(x in nk for x in ("ceylon", "kandy", "jaffna", "cochin", "travancore", "maldiv", "nepal", "bhutan", "sikkim")):
      continue
    disp_nm = CANONICAL_PRE1870.get(nk, pol["name"])
    if arg0_yr >= 1750 and nk == "tripurakingdom":
      disp_nm = "Tripura State"
    if 1820 <= arg0_yr <= 1860 and nk in ("ceylon", "colonyofceylon", "britishceylon"):
      disp_nm = "British Ceylon"
    if "stateofindia" in nk:
      rp = pol["geometry"].representative_point()
      if rp.x < 75.5 and rp.y < 17.5:
        disp_nm = "Goa (Portuguese India)"
    if "udaipur" in nk:
      rp = pol["geometry"].representative_point()
      disp_nm = "Udaipur State (Chhattisgarh)" if rp.x > 79.0 else "Mewar (Udaipur) State"
    is_rec_tribal = bool(re.search(r"\btribes\b", disp_nm, re.I))
    rec = {
      "code": f"dfc_{pol['gid']}",
      "name": disp_nm,
      "population": None,
      "source": "atlas_defacto_hgis",
      "source_year": arg0_yr,
      "border_source": "primary_hgis",
      "is_island": any(x in nk for x in ("ceylon", "lanka", "rajarata", "mayarata", "ruhuna", "kotte", "kandy", "jaffna", "maldiv", "andaman")),
      "is_city_state": False,
      "historically_invariant_border": any(x in nk for x in ("ceylon", "lanka", "rajarata", "mayarata", "ruhuna", "kotte", "kandy", "maldiv")),
      "geometry": pol["geometry"],
      "cache_key": f"dfc_{pol['gid']}_{id(pol['geometry'])}",
      "area": pol["area"],
      "priority": 2.5 if (1780 <= arg0_yr <= 1820 and "kalat" in nk) else 0.0,
    }
    if is_rec_tribal:
      rec["is_recognised_tribal_polity"] = True
    dfc_units.append(rec)

  dfc_units.sort(key=lambda x: (float(x.get("priority", 0.0)), -float(x["area"])))
  plate_units.sort(key=lambda x: (float(x.get("priority", 1.0)), -float(x["area"])))
  combined = sorted(dfc_units + plate_units, key=lambda x: (float(x.get("priority", 0.0)), -float(x["area"])))

  by_norm = {}
  ordered_keys = []
  for u in combined:
    nk = norm_key(u["name"])
    if nk not in by_norm:
      by_norm[nk] = dict(u)
      ordered_keys.append(nk)
    else:
      prev = by_norm[nk]
      if nk == "westernchalukyaempire" or (arg0_yr in (1740, 1750, 1760, 1770) and nk == "kingdomofmysore"):
        prev["geometry"] = unary_union([prev["geometry"], u["geometry"]]).buffer(0)
        prev.pop("cache_key", None)
        if float(u.get("priority", 0.0)) > float(prev.get("priority", 0.0)):
          prev["priority"] = u["priority"]
          prev["border_source"] = u["border_source"]
      elif u.get("border_source") == "plate_traced" and prev.get("border_source") != "plate_traced":
        ordered_keys.remove(nk)
        ordered_keys.append(nk)
        by_norm[nk] = dict(u)
      elif float(u.get("priority", 0.0)) > float(prev.get("priority", 0.0)):
        ordered_keys.remove(nk)
        ordered_keys.append(nk)
        by_norm[nk] = dict(u)
      else:
        prev["geometry"] = unary_union([prev["geometry"], u["geometry"]]).buffer(0)
        prev.pop("cache_key", None)

  units = [by_norm[nk] for nk in ordered_keys]

  # Refine coarse straight-chord seams onto authentic NE 10m river/watershed centerlines
  if arg6_svea_root and arg0_yr in (-100, 100, 200, 300, 500, 600, 700, 800, 900, 1600, 1700, 1710, 1720, 1730):
    rh = _load_river_halves(arg6_svea_root)
    if arg0_yr == -100 and "Sutlej" in rh:
      _apply_physiographic_split(units, r"indo-greek", r"yaudheya", rh["Sutlej"][0], rh["Sutlej"][1], box(73.5, 29.8, 78.2, 31.6), arg5_vsu)
    elif arg0_yr == 100 and "Banas" in rh:
      _apply_physiographic_split(units, r"indo-scythian", r"western satrap", rh["Banas"][0], rh["Banas"][1], box(71.2, 24.3, 75.8, 25.8), arg5_vsu)
    elif arg0_yr == 200 and "TungabhadraPenner" in rh:
      _apply_physiographic_split(units, r"satavahana", r"chutu", rh["TungabhadraPenner"][0], rh["TungabhadraPenner"][1], box(74.4, 11.0, 80.5, 16.5), arg5_vsu)
    elif arg0_yr == 300 and "Krishna" in rh:
      _apply_physiographic_split(units, r"ikshvaku", r"pallava", rh["Krishna"][0], rh["Krishna"][1], box(77.4, 15.4, 81.2, 16.9), arg5_vsu)
    elif arg0_yr in (500, 600) and "Sulaiman" in rh:
      _apply_physiographic_split(units, r"alchon", r"rai dynasty", rh["Sulaiman"][0], rh["Sulaiman"][1], box(68.0, 30.5, 71.2, 31.8), arg5_vsu)
    elif arg0_yr == 700 and "Sulaiman" in rh:
      _apply_physiographic_split(units, r"turk shahi", r"brahman", rh["Sulaiman"][0], rh["Sulaiman"][1], box(68.0, 30.5, 71.2, 31.8), arg5_vsu)
    elif arg0_yr == 800 and "Wainganga" in rh:
      _apply_physiographic_split(units, r"rashtrakuta", r"panduvamsh", rh["Wainganga"][0], rh["Wainganga"][1], box(79.2, 18.8, 80.4, 22.5), arg5_vsu)
    elif arg0_yr == 900 and "Wainganga" in rh:
      _apply_physiographic_split(units, r"rashtrakuta", r"somavamsh", rh["Wainganga"][0], rh["Wainganga"][1], box(79.2, 18.8, 80.4, 22.5), arg5_vsu)
    elif arg0_yr in (1600, 1700, 1710, 1720, 1730) and "SonKaimur" in rh:
      _apply_physiographic_split(units, r"subah allahabad", r"gondwana", rh["SonKaimur"][0], rh["SonKaimur"][1], box(79.5, 24.0, 83.6, 25.1), arg5_vsu)
      if arg0_yr >= 1700:
        # Absorb the thin 083c eastern neatline stub east of 082a Tippera (92.33E) into Tippera (Eastern Vassal)
        idx_tip = next((i for i, u in enumerate(units) if re.search(r"tippera", u["name"], re.I)), None)
        idx_core = next((i for i, u in enumerate(units) if re.search(r"mughal empire core", u["name"], re.I)), None)
        if idx_tip is not None and idx_core is not None:
          stub_box = box(92.15, 20.8, 93.4, 24.3)
          stub = arg5_vsu.repair_polygon_geometry(units[idx_core]["geometry"].intersection(stub_box))
          if stub is not None and not stub.is_empty:
            new_tip = arg5_vsu.repair_polygon_geometry(unary_union([units[idx_tip]["geometry"], stub]))
            new_core = arg5_vsu.repair_polygon_geometry(units[idx_core]["geometry"].difference(stub_box))
            if new_tip is not None and not new_tip.is_empty:
              units[idx_tip]["geometry"] = new_tip
              units[idx_tip].pop("cache_key", None)
              units[idx_tip]["area"] = new_tip.area
            if new_core is not None and not new_core.is_empty:
              units[idx_core]["geometry"] = new_core
              units[idx_core].pop("cache_key", None)
              units[idx_core]["area"] = new_core.area

  if not any("maldiv" in norm_key(u["name"]) for u in units):
    units.append({
      "code": f"mdv_anchor_{arg0_yr}",
      "name": "Maldives" if arg0_yr < 1153 else "Sultanate of the Maldives",
      "population": None,
      "source": "maldives_chronicle_hgis",
      "source_year": arg0_yr,
      "border_source": "primary_hgis",
      "is_island": True,
      "is_city_state": False,
      "historically_invariant_border": True,
      "geometry": arg4_geoms["mdv_whole"],
      "cache_key": "mdv_whole",
      "area": arg4_geoms["mdv_whole"].area,
    })

  return units
