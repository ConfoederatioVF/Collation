"""Builds VISCOUNT Protocol 9.0 ADM1/ADM2/ADM3 rasters, attestation, and enumerations for JAGUAR.

Reads `shards/JAGUAR.jsonl`, links spatial ADM3->ADM2->ADM1 parent hierarchies via STRtree,
attaches primary NSO censuses (INEGI ITER/EHM, US Census Puerto Rico, INSEE French Antilles,
INEC Panama, DIGESTYC/BCR El Salvador, INE Guatemala, ONEI Cuba, ONE Dominican Republic, IHSI Haiti,
STATIN Jamaica, HDX COD-PS) and HGIS de las Indias colonial padrones (`da_dem_territorios.csv`),
renders per-level GeoPNGs in `rasters/adm{1,2,3}/`, enriches root `rasters/subadmin_meta_<yr>.json`,
and emits `adm_level_attestation.json`, `subadmin_adm_enumerations.json`, and
`subadmin_enumerations_for_literature_reviews.csv`.
"""

import csv
from collections import defaultdict
import io
import json
import math
import os
from pathlib import Path
import re
import sys
import time
import unicodedata
import xml.etree.ElementTree as ET
import zipfile

import numpy as np
from shapely import STRtree
from shapely.geometry import Point, shape
from shapely.prepared import prep

THIS_DIR = Path(__file__).resolve().parent
JAGUAR_DIR = THIS_DIR.parent.parent
SVEA_ROOT = JAGUAR_DIR.parent.parent.parent.parent
SHARED_GLOBAL = JAGUAR_DIR.parent / "_shared"
ATLAS_DIR = SVEA_ROOT / "histmap" / "2.data_cleaning" / "subadmin_Atlas"

for _p in (str(SHARED_GLOBAL), str(ATLAS_DIR)):
  if _p not in sys.path:
    sys.path.insert(0, _p)

import uf_time
import viscount_adm123_raster_builder as R

V = R.V
SUBADMIN_DIR = JAGUAR_DIR / "_shared" / "subadmin_hgis"
RAW_H = SUBADMIN_DIR / "raw_sources"
PARSED_H = SUBADMIN_DIR / "parsed"
RASTERS_DIR = SUBADMIN_DIR / "rasters"
QA_DIR = SUBADMIN_DIR / "qa_visuals"
RAW_SS = JAGUAR_DIR / "_shared" / "settlement_sources" / "raw"
PARSED_SS = JAGUAR_DIR / "_shared" / "settlement_sources" / "parsed"
SHARD_PATH = SVEA_ROOT / "histmap" / "2.data_cleaning" / "subadmin_Atlas" / "shards" / "JAGUAR.jsonl"

ISLAND_TOKENS = (
  "island", "isla", "cay", "cayo", "roatan", "utila", "guanaja", "cozumel",
  "mujeres", "vieques", "culebra", "corn island", "san andres", "providencia",
  "bahamas", "barbados", "jamaica", "cuba", "puerto rico", "haiti", "dominican",
  "trinidad", "tobago", "guadeloupe", "martinique", "antigua", "barbuda",
  "dominica", "grenada", "st kitts", "saint kitts", "nevis", "st lucia",
  "saint lucia", "st vincent", "grenadines", "bermuda", "aruba", "curacao",
  "bonaire", "saba", "sint eustatius", "sint maarten", "saint martin",
  "saint barthelemy", "anguilla", "montserrat", "cayman", "turks", "caicos",
  "virgin islands", "marie-galante", "desirade", "saintes", "bocas del toro",
  "taboga", "contadora", "san blas", "guna yala",
)
CITY_TOKENS = (
  "ciudad de mexico", "mexico city", "distrito federal", "la habana", "havana",
  "ciudad de la habana", "san juan", "distrito nacional", "santo domingo",
  "guatemala city", "ciudad de guatemala", "san salvador", "tegucigalpa",
  "managua", "san jose", "ciudad de panama", "panama city", "kingston",
  "port-au-prince", "port au prince", "bridgetown", "nassau", "port of spain",
  "hamilton", "basse-terre", "fort-de-france", "tenochtitlan", "tlaxcala",
)


def _norm(arg0_text):
  """Normalises a toponym to accent-free lowercase ASCII tokens."""
  s = str(arg0_text or "").strip()
  if not s:
    return ""
  s = unicodedata.normalize("NFKD", s)
  s = "".join(ch for ch in s if not unicodedata.combining(ch))
  s = s.lower()
  s = re.sub(r"['`’\u2018\u2019]", "", s)
  s = re.sub(r"[^a-z0-9]+", " ", s).strip()
  return s


def _strip_prefix(arg0_norm):
  """Strips common administrative prefixes and trailing designations from a normalised unit name."""
  s = arg0_norm
  for pfx in (
    "estado de ", "departamento de ", "department of ", "provincia de ", "intendencia de ",
    "intendancy of ", "municipality of ", "municipio de ", "municipio ",
    "alcaldia mayor de ", "corregimiento de ", "corregimiento ", "partido de ",
    "partido ", "distrito de ", "distrito ", "canton de ", "canton ",
    "commune de ", "commune d ", "arrondissement de ", "arrondissement d ",
    "parish of ", "st ", "saint ",
  ):
    if s.startswith(pfx):
      s = s[len(pfx):].strip()
  s = re.sub(r"\s*\([^)]*\)\s*$", "", s).strip()
  s = re.sub(r"\s+(parish|quarter|comarca|department|departamento|municipality|municipio|province|provincia)$", "", s).strip()
  return s


_ISO_TO_COUNTRY = {
  "AIA": "anguilla",
  "ATG": "antigua and barbuda",
  "ABW": "aruba",
  "BHS": "the bahamas",
  "BRB": "barbados",
  "BES": "caribbean netherlands",
  "BLM": "saint barthelemy",
  "BLZ": "belize",
  "BMU": "bermuda",
  "CRI": "costa rica",
  "CUB": "cuba",
  "CUW": "curacao",
  "CYM": "cayman islands",
  "DMA": "dominica",
  "DOM": "dominican republic",
  "GLP": "guadeloupe",
  "GRD": "grenada",
  "GTM": "guatemala",
  "HND": "honduras",
  "HTI": "haiti",
  "JAM": "jamaica",
  "KNA": "saint kitts and nevis",
  "LCA": "saint lucia",
  "MAF": "saint martin",
  "MEX": "mexico",
  "MSR": "montserrat",
  "MTQ": "martinique",
  "MX": "mexico",
  "MX1824": "mexico",
  "MX1836": "mexico",
  "MX1900D": "mexico",
  "MX19C": "mexico",
  "NIC": "nicaragua",
  "PAN": "panama",
  "PRI": "puerto rico",
  "SLV": "el salvador",
  "SXM": "sint maarten",
  "TCA": "turks and caicos islands",
  "TTO": "trinidad and tobago",
  "VCT": "saint vincent and the grenadines",
  "VGB": "british virgin islands",
  "VIR": "united states virgin islands",
}

_ADM1_ALIASES = {
  ("mexico", "mexico city"): ("ciudad de mexico distrito federal", "ciudad de mexico", "distrito federal"),
  ("mexico", "federal district"): ("ciudad de mexico distrito federal", "ciudad de mexico", "distrito federal"),
  ("mexico", "state of mexico"): ("mexico", "estado de mexico"),
  ("mexico", "baja california north"): ("baja california",),
  ("mexico", "baja california norte"): ("baja california",),
  ("mexico", "northern territory of baja california"): ("baja california",),
  ("mexico", "southern territory of baja california"): ("baja california sur",),
  ("mexico", "territory of baja california"): ("territorio de baja california unified north south pre 1917", "baja california"),
  ("mexico", "territory of quintana roo"): ("quintana roo",),
  ("mexico", "territory of tepic"): ("nayarit",),
  ("honduras", "bay islands"): ("islas de la bahia",),
  ("nicaragua", "north caribbean coast autonomous region"): ("atlantico norte", "zelaya"),
  ("nicaragua", "south caribbean coast autonomous region"): ("atlantico sur", "zelaya"),
  ("panama", "embera wounaan"): ("embera",),
  ("panama", "guna yala"): ("guna yala san blas", "san blas"),
  ("panama", "ngabe bugle"): ("ngobe bugle guaymi", "ngabe bugle"),
  ("cuba", "havana"): ("la habana", "ciudad de la habana"),
  ("the bahamas", "biminis"): ("bimini",),
  ("the bahamas", "exuma"): ("exuma and cays",),
  ("antigua and barbuda", "saint philip"): ("st phillip", "saint philip"),
  ("grenada", "carriacou and petite martinique"): ("carriacou incl petite martinique", "carriacou"),
  ("cayman islands", "sister islands"): ("sister islands",),
  ("saint vincent and the grenadines", "saint andrew"): ("layou st andrew", "layou"),
  ("saint vincent and the grenadines", "saint david"): ("chateaubelair st david", "chateaubelair"),
  ("saint vincent and the grenadines", "saint patrick"): ("barrouallie st patrick", "barrouallie"),
  ("saint vincent and the grenadines", "grenadines"): ("grenadines",),
}


def _adm1_candidates(arg0_name, arg1_country):
  """Generates ordered normalised candidate keys for ADM1 enumeration matching."""
  raw_n = _norm(arg0_name)
  if not raw_n:
    return []
  no_paren = re.sub(r"\s*\([^)]*\)\s*$", "", raw_n).strip()
  no_suf = re.sub(r"\s+(parish|quarter|comarca|department|departamento|municipality|municipio|province|provincia)$", "", no_paren).strip()
  cands = []
  for base in (raw_n, no_paren, no_suf):
    if base:
      cands.append(base)
      st_form = re.sub(r"\bsaint\b", "st", base)
      if st_form != base:
        cands.append(st_form)
      saint_form = re.sub(r"\bst\b", "saint", base)
      if saint_form != base:
        cands.append(saint_form)
      cands.append(_strip_prefix(base))
  for al in _ADM1_ALIASES.get((arg1_country, no_suf), ()):
    cands.append(al)
  for al in _ADM1_ALIASES.get((arg1_country, raw_n), ()):
    cands.append(al)
  out = []
  seen = set()
  for c in cands:
    if c and c not in seen:
      seen.add(c)
      out.append(c)
  return out


def _safe_float(arg0_val):
  """Parses a numeric population string safely, returning None on blanks/markers."""
  if arg0_val is None:
    return None
  s = str(arg0_val).strip().replace(",", "").replace(" ", "")
  if not s or s in ("...", "..", "-", "N/A", "ND", "*", "S", "null", "None"):
    return None
  try:
    v = float(s)
    return v if (math.isfinite(v) and v >= 0.0) else None
  except Exception:
    return None


def _log_interp(arg0_year_map, arg1_yr, arg2_max_back=5):
  """Log-linearly interpolates positive population series with bounded endpoint extrapolation."""
  pts = sorted((int(y), float(v)) for y, v in arg0_year_map.items() if v is not None and float(v) > 0.0)
  if not pts:
    return None
  yr = int(arg1_yr)
  for y, v in pts:
    if y == yr:
      return v, True, y
  if yr < pts[0][0]:
    if pts[0][0] - yr <= int(arg2_max_back):
      if int(arg2_max_back) > 5 and len(pts) >= 2 and pts[1][0] > pts[0][0] and pts[0][1] > 0.0:
        dt = float(pts[1][0] - pts[0][0])
        r = math.log(pts[1][1] / pts[0][1]) / dt
        r = max(-0.015, min(0.025, r))
        return pts[0][1] * math.exp(-r * float(pts[0][0] - yr)), False, pts[0][0]
      return pts[0][1], False, pts[0][0]
    return None
  if yr > pts[-1][0]:
    if yr - pts[-1][0] <= 21:
      if len(pts) >= 2 and pts[-1][0] > pts[-2][0] and pts[-2][1] > 0.0:
        dt = float(pts[-1][0] - pts[-2][0])
        r = math.log(pts[-1][1] / pts[-2][1]) / dt
        r = max(-0.025, min(0.035, r))
        return pts[-1][1] * math.exp(r * float(yr - pts[-1][0])), False, pts[-1][0]
      return pts[-1][1], False, pts[-1][0]
    return None
  for i in range(len(pts) - 1):
    y0, v0 = pts[i]
    y1, v1 = pts[i + 1]
    if y0 <= yr <= y1:
      frac = float(yr - y0) / float(y1 - y0)
      val = math.exp(math.log(v0) * (1.0 - frac) + math.log(v1) * frac)
      nearest_y = y0 if abs(yr - y0) <= abs(y1 - yr) else y1
      return val, (abs(yr - nearest_y) <= 2), nearest_y
  return None


def _read_xlsx_rows(arg0_path, arg1_sheet="xl/worksheets/sheet1.xml"):
  """Parses an `.xlsx` worksheet via stdlib `zipfile` + `ElementTree` without openpyxl."""
  ns = {"s": "http://schemas.openxmlformats.org/spreadsheetml/2006/main"}
  with zipfile.ZipFile(arg0_path) as zf:
    ss = []
    if "xl/sharedStrings.xml" in zf.namelist():
      root_ss = ET.fromstring(zf.read("xl/sharedStrings.xml"))
      ss = ["".join(t.itertext()) for t in root_ss]
    root_sh = ET.fromstring(zf.read(arg1_sheet))
    rows = []
    for tr in root_sh.findall(".//s:row", ns):
      row_vals = []
      for c in tr.findall("s:c", ns):
        v = c.find("s:v", ns)
        is_e = c.find("s:is", ns)
        if is_e is not None:
          val = "".join(is_e.itertext())
        elif v is not None:
          val = ss[int(v.text)] if c.get("t") == "s" else (v.text or "")
        else:
          val = "".join(c.itertext())
        row_vals.append(val)
      if any(str(x).strip() for x in row_vals):
        rows.append(row_vals)
  return rows


def _load_existing_legacy_rasters():
  """Reads existing root `rasters/subadmin_meta_<yr>.json` and centroid coordinates."""
  from PIL import Image
  by_yr = {}
  for fn in sorted(os.listdir(RASTERS_DIR)):
    m = re.match(r"^subadmin_meta_(-?\d+)\.json$", fn, re.I)
    if not m:
      continue
    yr = int(m.group(1))
    meta_p = RASTERS_DIR / fn
    meta = json.loads(meta_p.read_text(encoding="utf-8"))
    units = meta.get("units", [])
    if isinstance(units, dict):
      units = list(units.values())
    png_p = RASTERS_DIR / f"subadmin_id_{yr}.png"
    id_pts = {}
    if png_p.exists():
      arr = np.asarray(Image.open(png_p).convert("RGB"), dtype=np.int32)
      grid = (arr[:, :, 0] << 16) | (arr[:, :, 1] << 8) | arr[:, :, 2]
      h_g, w_g = grid.shape
      nz_y, nz_x = np.nonzero(grid)
      nz_id = grid[nz_y, nz_x]
      if len(nz_id) > 0:
        cnts = np.bincount(nz_id)
        sum_y = np.bincount(nz_id, weights=nz_y)
        sum_x = np.bincount(nz_id, weights=nz_x)
        for uid_int in range(1, len(cnts)):
          if cnts[uid_int] > 0:
            my = float(sum_y[uid_int] / cnts[uid_int])
            mx = float(sum_x[uid_int] / cnts[uid_int])
            id_pts[uid_int] = (-180.0 + (mx + 0.5) * 360.0 / float(w_g), 90.0 - (my + 0.5) * 180.0 / float(h_g))
    by_name = {}
    by_code = {}
    unit_list = []
    for u in units:
      if not isinstance(u, dict):
        continue
      uc = dict(u)
      if uc.get("id") is not None and int(uc["id"]) in id_pts:
        uc["_lonlat"] = id_pts[int(uc["id"])]
      unit_list.append(uc)
      if uc.get("population") is not None:
        nk = _norm(uc.get("name"))
        if nk and nk not in by_name:
          by_name[nk] = uc
        ck = str(uc.get("code") or "").strip().lower()
        if ck:
          by_code[ck] = uc
    by_yr[yr] = {
      "meta": meta,
      "units": unit_list,
      "by_name": by_name,
      "by_code": by_code,
    }
  return by_yr


def _load_all_sources():
  """Loads all JAGUAR primary census series, INEGI ITER zips, HDX COD-PS, AGOL NSO, and colonial padrones."""
  t0 = time.time()
  sources = {}

  # 1. Existing legacy L1 rasters
  sources["legacy"] = _load_existing_legacy_rasters()

  # 2. Parsed JAGUAR comprehensive subadmin enumerations (551 units across 37 jurisdictions)
  enum_j = json.loads((PARSED_H / "jaguar_subadmin_enumerations.json").read_text(encoding="utf-8"))
  enum_src_meta = json.loads((PARSED_H / "jaguar_enum_sources.json").read_text(encoding="utf-8")).get("sources", {})
  regimes = {}
  by_country_name = defaultdict(list)
  for rkey, rdict in enum_j.items():
    if not isinstance(rdict, dict):
      continue
    regimes[rkey] = rdict
    for uk, uobj in rdict.items():
      if not isinstance(uobj, dict) or not isinstance(uobj.get("years"), dict):
        continue
      yrs = {int(y): float(v) for y, v in uobj["years"].items() if _safe_float(v) is not None}
      if not yrs:
        continue
      skeys = uobj.get("source_keys") or []
      src_str = "; ".join(str(enum_src_meta.get(sk, {}).get("title") or sk) for sk in skeys[:2]) or "JAGUAR Subadmin Enumerations"
      rec = {
        "key": uk,
        "regime": rkey,
        "name": str(uobj.get("name") or ""),
        "norm": _norm(uobj.get("name")),
        "short": _strip_prefix(_norm(uobj.get("name"))),
        "country": _norm(uobj.get("admin_country") or ""),
        "level": str(uobj.get("level") or ""),
        "years": yrs,
        "source": src_str,
      }
      by_country_name[(rec["country"], rec["norm"])].append(rec)
      if rec["short"] and rec["short"] != rec["norm"]:
        by_country_name[(rec["country"], rec["short"])].append(rec)
        if len(rec["short"]) >= 4:
          by_country_name[("", rec["short"])].append(rec)
      by_country_name[("", rec["norm"])].append(rec)
      for sl_part in re.split(r"[/—–]", str(uobj.get("name") or "")):
        pn = _strip_prefix(_norm(sl_part))
        if len(pn) >= 4 and pn != rec["norm"]:
          by_country_name[(rec["country"], pn)].append(rec)
          by_country_name[("", pn)].append(rec)
  sources["j_enum"] = by_country_name

  # 3. HGIS de las Indias colonial padrones (`da_dem_territorios.csv`) — strictly scoped by Nivel
  ind_by_eid_lvl = defaultdict(dict)
  ind_by_name_lvl = defaultdict(dict)
  ind_src_eid = {}
  dt_p = RAW_H / "hgis_indias" / "da_dem_territorios.csv"
  if dt_p.exists():
    with open(dt_p, "r", encoding="utf-8-sig") as fh:
      for r in csv.DictReader(fh, delimiter=";"):
        pop = _safe_float(r.get("Población"))
        yr_d = _safe_float(r.get("year") or r.get("START_"))
        if pop is None or pop <= 0.0 or yr_d is None:
          continue
        yi = int(round(yr_d))
        eid = str(r.get("Entidad_ID") or "").strip().upper()
        nvl_c = str(r.get("Nivel") or "").strip().lower()
        lvl_ind = None
        if nvl_c == "partido":
          lvl_ind = 3
        elif nvl_c in ("jurisdiccion", "provincia_menor"):
          lvl_ind = 2
        elif nvl_c in ("provincia", "intendencia", "provincia_mayor"):
          lvl_ind = 1
        if lvl_ind is None:
          continue
        lbl = _norm(r.get("Label") or "")
        fuente = str(r.get("Fuente") or "HGIS de las Indias (da_dem_territorios)").strip()
        if eid:
          ind_by_eid_lvl[(eid, lvl_ind)].setdefault(yi, pop)
          ind_src_eid.setdefault(eid, f"HGIS de las Indias ({fuente[:65]})")
        if lbl:
          ind_by_name_lvl[(lbl, lvl_ind)].setdefault(yi, pop)
          sl = _strip_prefix(lbl)
          if sl and len(sl) >= 4:
            ind_by_name_lvl[(sl, lvl_ind)].setdefault(yi, pop)
  sources["ind_by_eid_lvl"] = ind_by_eid_lvl
  sources["ind_by_name_lvl"] = ind_by_name_lvl
  sources["ind_src_eid"] = ind_src_eid

  # 4. Mexico INEGI ITER 1990/2000/2010/2020 (loc == '0000') + HDX 2024 ADM1/ADM2
  mex_mun_by_ent_name = defaultdict(dict)
  mex_mun_by_name = defaultdict(dict)
  iter_specs = [
    (1990, "mexico_inegi_iter_1990_txt.zip", "ITER_NALTXT90.txt", "latin-1", "\t", "entidad", "nom_ent", "mun", "nom_mun", "loc", "p_total"),
    (2000, "mexico_inegi_iter_2000_csv.zip", "cgpv2000_iter_00/conjunto_de_datos/cgpv2000_iter_00.csv", "utf-8-sig", ",", "entidad", "nom_ent", "mun", "nom_mun", "loc", "pobtot"),
    (2010, "mexico_inegi_iter_2010_csv.zip", "iter_00_cpv2010/conjunto_de_datos/iter_00_cpv2010.csv", "utf-8-sig", ",", "entidad", "nom_ent", "mun", "nom_mun", "loc", "pobtot"),
    (2020, "mexico_inegi_iter_2020_csv.zip", "iter_00_cpv2020/conjunto_de_datos/conjunto_de_datos_iter_00CSV20.csv", "utf-8-sig", ",", "ENTIDAD", "NOM_ENT", "MUN", "NOM_MUN", "LOC", "POBTOT"),
  ]
  for yr_i, zfn, member, enc, delim, c_ent, c_nent, c_mun, c_nmun, c_loc, c_pop in iter_specs:
    zp = RAW_SS / zfn
    if not zp.exists():
      continue
    with zipfile.ZipFile(zp) as zf:
      with zf.open(member) as mf:
        rdr = csv.DictReader(io.TextIOWrapper(mf, enc, errors="replace"), delimiter=delim)
        for r in rdr:
          if str(r.get(c_loc) or "").strip() != "0000":
            continue
          mun_c = str(r.get(c_mun) or "").strip()
          if not mun_c or mun_c == "000":
            continue
          pop = _safe_float(r.get(c_pop))
          if pop is None or pop <= 0.0:
            continue
          ne = _norm(r.get(c_nent))
          nm = _norm(r.get(c_nmun))
          if ne and nm:
            mex_mun_by_ent_name[(ne, nm)][yr_i] = pop
            mex_mun_by_ent_name[(ne, _strip_prefix(nm))][yr_i] = pop
            mex_mun_by_name[nm][yr_i] = pop

  hdx_mex2 = RAW_SS / "hdx_cod_ps" / "mexico_mex_mex_admpop_adm2_2024.csv"
  if hdx_mex2.exists():
    with open(hdx_mex2, "r", encoding="utf-8-sig") as fh:
      for r in csv.DictReader(fh):
        pop = _safe_float(r.get("T_TL"))
        ne = _norm(r.get("ADM1_ES"))
        nm = _norm(r.get("ADM2_ES"))
        if pop and pop > 0.0 and ne and nm:
          mex_mun_by_ent_name[(ne, nm)][2024] = pop
          mex_mun_by_ent_name[(ne, _strip_prefix(nm))][2024] = pop
          mex_mun_by_name[nm][2024] = pop

  mex_st_2024 = {}
  hdx_mex1 = RAW_SS / "hdx_cod_ps" / "mexico_mex_mex_admpop_adm1_2024.csv"
  if hdx_mex1.exists():
    with open(hdx_mex1, "r", encoding="utf-8-sig") as fh:
      for r in csv.DictReader(fh):
        pop = _safe_float(r.get("T_TL"))
        ne = _norm(r.get("ADM1_ES"))
        if pop and ne:
          mex_st_2024[ne] = pop
  sources["mex_mun"] = mex_mun_by_ent_name
  sources["mex_mun_flat"] = mex_mun_by_name
  sources["mex_st_2024"] = mex_st_2024

  # 5. Central America HDX ADM2/ADM3 + PAN AGOL Corregimientos 2023
  ca_adm2 = defaultdict(dict)  # (iso3, norm_name) -> {yr: pop}
  ca_adm3 = defaultdict(dict)  # (iso3, norm_parent, norm_name) -> {yr: pop}
  hdx_ca_specs = [
    ("GTM", 2, 2024, "central_america_gtm_gtm_admpop_adm2_2024.csv", "ADM1_ES", "ADM2_ES", None),
    ("SLV", 2, 2024, "central_america_slv_slv_admpop_adm2_2024.csv", "ADM1_ES", "ADM2_ES", None),
    ("SLV", 3, 2024, "central_america_slv_slv_admpop_adm3_2024.csv", "ADM2_ES", "ADM3_ES", None),
    ("HND", 2, 2024, "central_america_hnd_hnd_admpop_adm2_2024.csv", "ADM1_ES", "ADM2_ES", None),
    ("NIC", 2, 2020, "central_america_nic_nic_admpop_adm2_2020.csv", "ADM1_NAME", "ADM2_NAME", None),
    ("CRI", 2, 2021, "central_america_cri_cri_admpop_adm2_unfpa2021.csv", "ADM1_ES", "ADM2_ES", None),
    ("CRI", 3, 2021, "central_america_cri_cri_admpop_adm3_unfpa2021.csv", "ADM2_ES", "ADM3_ES", None),
  ]
  for iso3, lvl_c, yr_c, fn_c, col_par, col_nm, _ in hdx_ca_specs:
    fp_c = RAW_SS / "hdx_cod_ps" / fn_c
    if not fp_c.exists():
      continue
    with open(fp_c, "r", encoding="utf-8-sig") as fh:
      for r in csv.DictReader(fh):
        pop = _safe_float(r.get("T_TL"))
        nm = _norm(r.get(col_nm))
        par = _norm(r.get(col_par))
        if pop is None or pop <= 0.0 or not nm:
          continue
        if lvl_c == 2:
          ca_adm2[(iso3, nm)][yr_c] = pop
          ca_adm2[(iso3, _strip_prefix(nm))][yr_c] = pop
          if par:
            ca_adm3[(iso3, par, nm)][yr_c] = pop
        else:
          if par:
            ca_adm3[(iso3, par, nm)][yr_c] = pop
          ca_adm3[(iso3, "", nm)][yr_c] = pop

  # Panama INEC 2023 Corregimientos -> both ADM3 & aggregated ADM2
  pan_agol_p = RAW_SS / "nso_open_data" / "agol_pan_corr_2023.json"
  if pan_agol_p.exists():
    raw_pan = json.loads(pan_agol_p.read_text(encoding="utf-8"))
    feats_pan = raw_pan.get("features", raw_pan) if isinstance(raw_pan, dict) else raw_pan
    pan_dist_sums = defaultdict(float)
    for ft in feats_pan:
      at = ft.get("attributes", ft.get("properties", ft))
      pop = _safe_float(at.get("Total_Poblacion"))
      if pop is None:
        h_v = _safe_float(at.get("Hombre")) or 0.0
        m_v = _safe_float(at.get("Mujer")) or 0.0
        pop = h_v + m_v if (h_v + m_v) > 0.0 else None
      corr = _norm(re.sub(r"^corregimiento\s+", "", str(at.get("LMCO_NOMB") or ""), flags=re.I))
      corr = re.sub(r"\s*\(cabecera\)\s*$", "", corr).strip()
      dist = _norm(re.sub(r"^distrito\s+de\s+", "", str(at.get("LMDI_NOMB") or ""), flags=re.I))
      dist = re.sub(r"\s*\(.*?\)\s*", "", dist).strip()
      if pop and pop > 0.0 and corr:
        if dist:
          ca_adm3[("PAN", dist, corr)][2023] = pop
          pan_dist_sums[dist] += pop
        ca_adm3[("PAN", "", corr)][2023] = pop
    for dist, tot in pan_dist_sums.items():
      if tot > 0.0:
        ca_adm2[("PAN", dist)][2023] = tot
        ca_adm2[("PAN", _strip_prefix(dist))][2023] = tot

  sources["ca_adm2"] = ca_adm2
  sources["ca_adm3"] = ca_adm3

  # 6. Caribbean ADM1/ADM2/ADM3: Puerto Rico (1910-2024), Haiti (2024), INSEE GLP/MTQ (1982-2023), Jamaica (2022)
  pri_mun = defaultdict(dict)
  pri_bar = defaultdict(dict)
  pr_csv = PARSED_SS / "caribbean_pr_uscensus_2010_2020_full.csv"
  if pr_csv.exists():
    with open(pr_csv, "r", encoding="utf-8-sig") as fh:
      for r in csv.DictReader(fh):
        pop = _safe_float(r.get("population"))
        yr_p = _safe_float(r.get("year"))
        sl = str(r.get("sumlev") or "").strip()
        nm = str(r.get("name") or "").strip()
        if pop is None or yr_p is None or not nm:
          continue
        yi = int(yr_p)
        if sl == "050":
          mn = _norm(re.sub(r"\s+municipio$", "", nm, flags=re.I))
          if mn:
            pri_mun[mn][yi] = pop
        elif sl == "060":
          # Format often "<Barrio> barrio, <Municipio> Municipio" or "<Barrio> barrio-pueblo"
          parts = [p.strip() for p in nm.split(",")]
          bn_raw = re.sub(r"\s+(barrio-pueblo|barrio|pueblo)$", "", parts[0], flags=re.I)
          bn = _norm(bn_raw)
          mn = _norm(re.sub(r"\s+municipio$", "", parts[1], flags=re.I)) if len(parts) >= 2 else ""
          if bn:
            if mn:
              pri_bar[(mn, bn)][yi] = pop
            pri_bar[("", bn)][yi] = pop

  pr_x = RAW_SS / "caribbean_pr_uscensus_prm-est2024-pop.xlsx"
  if pr_x.exists():
    rows_x = _read_xlsx_rows(pr_x, "xl/worksheets/sheet1.xml")
    for r in rows_x:
      if not r or not str(r[0]).startswith("."):
        continue
      mn = _norm(re.sub(r"\s+municipio.*$", "", str(r[0]).lstrip("."), flags=re.I))
      if not mn:
        continue
      for idx_c, yr_c in ((2, 2020), (3, 2021), (4, 2022), (5, 2023), (6, 2024)):
        if idx_c < len(r):
          pv = _safe_float(r[idx_c])
          if pv and pv > 0.0:
            pri_mun[mn][yr_c] = pv

  st_path = RAW_H / "statoids_jaguar_parsed.json"
  if st_path.exists():
    st_j = json.loads(st_path.read_text(encoding="utf-8"))
    pr_rows = st_j.get("pr", {}).get("tables", [{}, {}, {}])[2].get("rows", [])
    clean_pr_keys = sorted(set(pri_mun.keys()) | {"rio piedras"})
    if pr_rows:
      hdrs = [str(c).strip()[:4] for c in pr_rows[0].get("cells", [])]
      for r in pr_rows[1:]:
        cells = r.get("cells", [])
        if not cells:
          continue
        raw_nm = str(cells[0] or "").strip()
        if "\ufffd" in raw_nm:
          toks = re.sub(r"[^a-z0-9\ufffd]+", " ", raw_nm.lower()).strip()
          rx = re.compile("^" + "".join("[a-z]" if c == "\ufffd" else re.escape(c) for c in toks) + "$")
          hits_pr = [k for k in clean_pr_keys if rx.match(k)]
          mn = hits_pr[0] if len(hits_pr) == 1 else _norm(raw_nm)
        else:
          mn = _norm(raw_nm)
        if not mn or "total" in mn or "puerto rico" in mn:
          continue
        for idx_c in range(1, min(len(hdrs), len(cells))):
          if hdrs[idx_c].isdigit():
            pv = _safe_float(cells[idx_c])
            if pv and pv > 0.0:
              pri_mun[mn].setdefault(int(hdrs[idx_c]), pv)

  sources["pri_mun"] = pri_mun
  sources["pri_bar"] = pri_bar

  # Haiti 140 Communes -> ADM3 (2024) + Arrondissements ADM2 (2024)
  hti_com = defaultdict(dict)
  hti_arr = defaultdict(dict)
  hti_p = RAW_SS / "hdx_cod_ps" / "caribbean_hti_hti_admpop_adm2_2024.csv"
  if hti_p.exists():
    arr_sums = defaultdict(float)
    with open(hti_p, "r", encoding="utf-8-sig") as fh:
      for r in csv.DictReader(fh):
        pop = _safe_float(r.get("T_TL"))
        if not pop or pop <= 0.0:
          continue
        com = _norm(r.get("ADM2_FR") or r.get("ADM2_EN"))
        dep = _norm(r.get("ADM1_FR") or r.get("ADM1_EN"))
        if com:
          hti_com[(dep, com)][2024] = pop
          hti_com[("", com)][2024] = pop
        # Note PCODE HT0111 -> arrondissement is HT011 (first 5 chars) or wait for spatial aggregation
    # Arrondissements will be summed cleanly from spatial child Communes!
  sources["hti_com"] = hti_com

  # INSEE Guadeloupe & Martinique Communes + Arrondissements (1982-2023)
  insee_2022_ref = {}
  insee_p = PARSED_SS / "caribbean_insee_french_antilles_2022.csv"
  if insee_p.exists():
    with open(insee_p, "r", encoding="utf-8-sig") as fh:
      for r in csv.DictReader(fh):
        iso_f = "GLP" if "guadeloupe" in str(r.get("territory") or "").lower() else "MTQ"
        nm = _norm(r.get("name"))
        pv = _safe_float(r.get("pop_municipale_2022") or r.get("pop_totale_2022"))
        if nm and pv and pv > 0.0:
          insee_2022_ref[(iso_f, nm)] = pv

  fr_com = defaultdict(dict)  # (iso3, norm_commune) -> {yr: pop}
  for iso_f, fn_f in (("GLP", "caribbean_guadeloupe_communes_census.csv"), ("MTQ", "caribbean_martinique_communes_census.csv")):
    fp_f = RAW_SS / "official_census_tables" / fn_f
    if not fp_f.exists():
      continue
    with open(fp_f, "r", encoding="utf-8-sig") as fh:
      for r in csv.DictReader(fh):
        nm = _norm(r.get("Name"))
        if not nm:
          continue
        ref_22 = insee_2022_ref.get((iso_f, nm))
        p23 = _safe_float(r.get("PopulationEstimate (E)2023-01-01"))
        if ref_22 and p23 and abs(p23 - ref_22) / ref_22 > 0.25:
          continue
        for k, v in r.items():
          m_y = re.search(r"\)\s*(\d{4})-", str(k))
          if m_y:
            pv = _safe_float(v)
            if pv and pv > 0.0:
              fr_com[(iso_f, nm)][int(m_y.group(1))] = pv
  for (iso_f, nm), pv in insee_2022_ref.items():
    fr_com[(iso_f, nm)][2022] = pv
  sources["fr_com"] = fr_com

  # Jamaica Communities 2022 (STATIN / AGOL)
  jam_comm = defaultdict(dict)
  jam_p = RAW_SS / "nso_open_data" / "agol_jam_2022_comm.json"
  if jam_p.exists():
    raw_j = json.loads(jam_p.read_text(encoding="utf-8"))
    feats_j = raw_j.get("features", raw_j) if isinstance(raw_j, dict) else raw_j
    for ft in feats_j:
      at = ft.get("attributes", ft.get("properties", ft))
      pv = _safe_float(at.get("SUM_Popula"))
      cn = _norm(at.get("COMM_NAME_"))
      pr = _norm(at.get("PARISH"))
      if pv and pv > 0.0 and cn:
        if pr:
          jam_comm[(pr, cn)][2022] = pv
        jam_comm[("", cn)][2022] = pv
  sources["jam_comm"] = jam_comm

  # Cuba 2024 ADM1 + DOM 2023 ADM1
  extra_adm1 = defaultdict(dict)  # (country_norm, unit_norm) -> {yr: pop}
  cub_x = RAW_SS / "hdx_cod_ps" / "caribbean_cub_cub_admpop_2024.xlsx"
  if cub_x.exists():
    rows_c = _read_xlsx_rows(cub_x, "xl/worksheets/sheet4.xml")
    if len(rows_c) > 1:
      hdr = rows_c[0]
      i_nm = hdr.index("ADM1_ES") if "ADM1_ES" in hdr else 4
      i_tl = hdr.index("T_TL") if "T_TL" in hdr else 8
      for r in rows_c[1:]:
        if len(r) > max(i_nm, i_tl):
          pv = _safe_float(r[i_tl])
          if pv:
            extra_adm1[("cuba", _norm(r[i_nm]))][2024] = pv

  dom_p = RAW_SS / "hdx_cod_ps" / "caribbean_dom_dom_admpop_adm2_2023.csv"
  if dom_p.exists():
    with open(dom_p, "r", encoding="utf-8-sig") as fh:
      for r in csv.DictReader(fh):
        pv = _safe_float(r.get("T_TL"))
        nm = _norm(r.get("ADM2_ES") or r.get("ADM2_NAME"))
        if pv and nm:
          extra_adm1[("dominican republic", nm)][2023] = pv

  blz_x = RAW_SS / "hdx_cod_ps" / "central_america_blz_blz_admpop_v2.xlsx"
  if blz_x.exists():
    rows_b = _read_xlsx_rows(blz_x, "xl/worksheets/sheet2.xml")
    if len(rows_b) > 1:
      hdr = rows_b[0]
      i_nm = hdr.index("ADM1_ES") if "ADM1_ES" in hdr else 2
      i_tl = hdr.index("T_TL") if "T_TL" in hdr else 4
      for r in rows_b[1:]:
        if len(r) > max(i_nm, i_tl):
          pv = _safe_float(r[i_tl])
          if pv:
            extra_adm1[("belize", _norm(r[i_nm]))][2022] = pv

  # Comprehensive CA + Caribbean parish/province series (with adm_parent == '')
  comp_p = PARSED_SS / "jaguar_comprehensive_ca_carib_censuses.json"
  comp_srcs = {}
  if comp_p.exists():
    for rec in json.loads(comp_p.read_text(encoding="utf-8")):
      if str(rec.get("adm_parent") or "").strip():
        continue
      ctry = _norm(rec.get("country"))
      nm = _norm(rec.get("name"))
      pops = {int(y): float(v) for y, v in (rec.get("pops") or {}).items() if _safe_float(v) is not None and float(v) > 0.0}
      if ctry and nm and pops:
        for y, pv in pops.items():
          extra_adm1[(ctry, nm)].setdefault(y, pv)
        comp_srcs[(ctry, nm)] = str(rec.get("source") or "NSO Census")
  for ne_k, ne_v in mex_st_2024.items():
    extra_adm1[("mexico", ne_k)][2024] = ne_v
    comp_srcs[("mexico", ne_k)] = "HDX COD-PS / CONAPO Mexico (2024)"
  sources["extra_adm1"] = extra_adm1
  sources["comp_srcs"] = comp_srcs

  print(f"[build_jaguar_adm123] Loaded all enumeration sources in {time.time() - t0:.1f}s", flush=True)
  return sources


def _load_shard_spans():
  """Loads JAGUAR shard entities as flattened temporal polygon spans."""
  recs = []
  with open(SHARD_PATH, "r", encoding="utf-8") as fh:
    for line in fh:
      s = line.strip()
      if not s:
        continue
      r = json.loads(s)
      tl = r.get("timeline") or []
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
        if g is None or g.is_empty:
          continue
        nm = str(pt.get("name") or "")
        nl = _norm(nm)
        is_isl = bool(r.get("is_island", False)) or any(tok in nl for tok in ISLAND_TOKENS)
        is_city = any(tok in nl for tok in CITY_TOKENS)
        spans.append({
          "t_start": t0,
          "t_end": t1,
          "adm_level": int(pt.get("adm_level", r.get("adm_level", 1))),
          "name": V.sanitize_latin_name(nm),
          "raw_name": nm,
          "endonym": str(pt.get("endonym") or ""),
          "source": str(pt.get("source") or "attested_hgis"),
          "geom": g,
          "is_island": is_isl,
          "is_city_state": is_city,
        })
      if spans:
        recs.append({
          "entity_uid": r["entity_uid"],
          "spans": spans,
        })
  return recs


def _snapshot_year(arg0_recs, arg1_year):
  """Returns active `(L1, L2, L3)` feature dicts with spatially linked `parent_unit_name`."""
  t = uf_time.date_to_ts(int(arg1_year), 7, 1)
  by_lvl = {1: [], 2: [], 3: []}
  for r in arg0_recs:
    for sp in r["spans"]:
      if sp["t_start"] <= t < sp["t_end"]:
        by_lvl[sp["adm_level"]].append({
          "entity_uid": r["entity_uid"],
          "code": r["entity_uid"],
          "name": sp["name"],
          "raw_name": sp["raw_name"],
          "endonym": sp["endonym"],
          "source": sp["source"],
          "adm_level": sp["adm_level"],
          "is_island": sp["is_island"],
          "is_city_state": sp["is_city_state"],
          "geometry": sp["geom"],
        })
        break

  for ch_lvl, par_lvl in ((2, 1), (3, 2)):
    parents = by_lvl[par_lvl]
    children = by_lvl[ch_lvl]
    if not parents or not children:
      continue
    p_geoms = [p["geometry"] for p in parents]
    p_preps = [prep(g) for g in p_geoms]
    tree = STRtree(p_geoms)
    for ch in children:
      cg = ch["geometry"]
      rp = cg.representative_point()
      best_p = None
      for ci in tree.query(rp):
        if p_preps[int(ci)].contains(rp):
          best_p = parents[int(ci)]
          break
      if best_p is None:
        best_area = -1.0
        for ci in tree.query(cg):
          try:
            ia = p_geoms[int(ci)].intersection(cg).area
            if ia > best_area:
              best_area = ia
              best_p = parents[int(ci)]
          except Exception:
            pass
      if best_p is not None:
        ch["parent_unit_name"] = best_p["name"]
        ch["parent_entity_uid"] = best_p["entity_uid"]
  return by_lvl


def _resolve_indias_eid(arg0_uid):
  """Extracts HGIS de las Indias Entidad_ID from a shard `entity_uid` when present."""
  u = str(arg0_uid or "")
  for pfx in (
    "JAGUAR::INDPROV_", "JAGUAR::INDINT_", "JAGUAR::INT1786_", "JAGUAR::PROV1786_",
    "JAGUAR::INDPM_", "JAGUAR::INDJUR90_", "JAGUAR::INDJUR_", "JAGUAR::INDPART_",
    "JAGUAR::IND1600_", "JAGUAR::IND18C_", "JAGUAR::CUB_DEMO_",
  ):
    if u.startswith(pfx):
      tail = u[len(pfx):]
      tok = tail.split("_")[0]
      if len(tok) >= 6 and tok.isalnum():
        return tok.upper()
  return ""


def _attach_year_populations(arg0_yr, arg1_snap, arg2_sources):
  """Attaches L3 -> L2 -> L1 enumerations cleanly using primary censuses & colonial padrones."""
  yr = int(arg0_yr)
  leg = arg2_sources["legacy"].get(yr, {})
  leg_by_name = leg.get("by_name", {})
  leg_by_code = leg.get("by_code", {})

  # Helper for HGIS Indias colonial padrones (1700-1820), strictly scoped to feature adm_level
  def try_indias(ft):
    if not (1700 <= yr <= 1820):
      return None
    lvl_f = int(ft["adm_level"])
    eid = _resolve_indias_eid(ft["entity_uid"])
    ym_eid = arg2_sources["ind_by_eid_lvl"].get((eid, lvl_f)) if eid else None
    if eid and ym_eid:
      res = _log_interp(ym_eid, yr)
      if res is None:
        best_y = min(ym_eid.keys(), key=lambda y: abs(y - yr))
        if abs(best_y - yr) <= 35:
          return ym_eid[best_y], False, best_y, arg2_sources["ind_src_eid"].get(eid, "HGIS de las Indias")
      else:
        return res[0], res[1], res[2], arg2_sources["ind_src_eid"].get(eid, "HGIS de las Indias")
    for cand in (ft["name"], ft["raw_name"], ft["endonym"]):
      nk = _norm(cand)
      for k in (nk, _strip_prefix(nk)):
        if k and (k, lvl_f) in arg2_sources["ind_by_name_lvl"]:
          ym = arg2_sources["ind_by_name_lvl"][(k, lvl_f)]
          best_y = min(ym.keys(), key=lambda y: abs(y - yr))
          if abs(best_y - yr) <= 35:
            return ym[best_y], (abs(best_y - yr) <= 3), best_y, "HGIS de las Indias (da_dem_territorios)"
    return None

  # Track child sums by parent_name for bottom-up reconciliation
  l3_child_sums = defaultdict(float)
  l3_child_counts = defaultdict(int)
  l3_child_src = {}

  # 1. ADM3 pass
  for u in arg1_snap[3]:
    uid = u["entity_uid"]
    par_nm = _norm(u.get("parent_unit_name") or "")
    par_s = _strip_prefix(par_nm)
    nm = _norm(u["name"])
    nm_s = _strip_prefix(nm)
    pop_val = None
    rel = "unenumerated"
    esrc = u["source"]
    eyr = yr
    emeth = "unenumerated"
    unc = None

    if uid.startswith("JAGUAR::INDPART_") and "_RESIDUAL" not in uid and 1700 <= yr <= 1820:
      hit = try_indias(u)
      if hit:
        pop_val, exact, eyr, esrc = hit
        rel = "census_direct" if exact else "interpolated_census"
        emeth = "colonial_padron_hgis_indias"
        unc = 15.0

    elif uid.startswith("JAGUAR::OAX_ADM3_") and yr >= 1985:
      ym = arg2_sources["mex_mun"].get(("oaxaca", nm)) or arg2_sources["mex_mun"].get(("oaxaca", nm_s)) or arg2_sources["mex_mun_flat"].get(nm)
      if ym:
        res = _log_interp(ym, yr)
        if res:
          pop_val, exact, eyr = res
          rel = "census_direct" if exact else "interpolated_census"
          esrc = "INEGI Censos Generales / ITER (1990-2020) & HDX CONAPO (2024)"
          emeth = "inegi_municipal_total"
          unc = 2.0 if exact else 5.0

    elif uid.startswith("JAGUAR::SLV_ADM3_") and yr >= 2020:
      ym = arg2_sources["ca_adm3"].get(("SLV", par_nm, nm)) or arg2_sources["ca_adm3"].get(("SLV", "", nm)) or arg2_sources["ca_adm3"].get(("SLV", "", nm_s))
      if ym:
        res = _log_interp(ym, yr)
        if res:
          pop_val, exact, eyr = res
          rel = "census_direct" if exact else "interpolated_census"
          esrc = "BCR / DIGESTYC El Salvador & HDX COD-PS (2024)"
          emeth = "hdx_nso_adm3_total"
          unc = 3.0

    elif uid.startswith("JAGUAR::CRI_ADM3_") and yr >= 2010:
      ym = arg2_sources["ca_adm3"].get(("CRI", par_nm, nm)) or arg2_sources["ca_adm3"].get(("CRI", par_s, nm)) or arg2_sources["ca_adm3"].get(("CRI", "", nm))
      if ym:
        res = _log_interp(ym, yr)
        if res:
          pop_val, exact, eyr = res
          rel = "census_direct" if exact else "interpolated_census"
          esrc = "INEC Costa Rica / UNFPA & HDX COD-PS (2021)"
          emeth = "hdx_nso_adm3_total"
          unc = 4.0

    elif uid.startswith("JAGUAR::PAN_ADM3_") and yr >= 2012:
      ym = arg2_sources["ca_adm3"].get(("PAN", par_s, nm)) or arg2_sources["ca_adm3"].get(("PAN", "", nm)) or arg2_sources["ca_adm3"].get(("PAN", "", nm_s))
      if ym:
        res = _log_interp(ym, yr)
        if res:
          pop_val, exact, eyr = res
          rel = "census_direct" if exact else "interpolated_census"
          esrc = "INEC Panama Censo Nacional de Poblacion (2023)"
          emeth = "inec_corregimiento_census"
          unc = 3.0

    elif uid.startswith("JAGUAR::HTI_ADM3_") and yr >= 2015:
      ym = arg2_sources["hti_com"].get(("", nm)) or arg2_sources["hti_com"].get(("", nm_s))
      if ym:
        res = _log_interp(ym, yr)
        if res:
          pop_val, exact, eyr = res
          rel = "census_direct" if exact else "interpolated_census"
          esrc = "IHSI Haiti & HDX COD-PS Projections (2024)"
          emeth = "ihsi_commune_projection"
          unc = 6.0

    if pop_val is not None:
      pop_val = round(pop_val, 1)
      p_uid = u.get("parent_entity_uid") or ""
      if p_uid:
        l3_child_sums[p_uid] += pop_val
        l3_child_counts[p_uid] += 1
        l3_child_src[p_uid] = esrc

    u["population"] = pop_val
    u["population_reliability"] = rel
    u["enumeration_source"] = esrc
    u["enumeration_year"] = eyr
    u["enumeration_method"] = emeth
    if unc is not None:
      u["uncertainty_pct"] = unc

  # 2. ADM2 pass
  l2_child_sums = defaultdict(float)
  l2_child_counts = defaultdict(int)
  l2_child_src = {}

  for u in arg1_snap[2]:
    uid = u["entity_uid"]
    par_nm = _norm(u.get("parent_unit_name") or "")
    par_s = _strip_prefix(par_nm)
    nm = _norm(u["name"])
    nm_s = _strip_prefix(nm)
    pop_val = None
    rel = "unenumerated"
    esrc = u["source"]
    eyr = yr
    emeth = "unenumerated"
    unc = None

    # Direct colonial HGIS de las Indias Jurisdicciones/Provincias Menores take priority over partial child Partido sums
    if uid.startswith(("JAGUAR::INDJUR90_", "JAGUAR::INDJUR_", "JAGUAR::INDPM_", "JAGUAR::CUB_DEMO_", "JAGUAR::CUB_COL_", "JAGUAR::PRI_COL_")) and "_RESIDUAL" not in uid and 1700 <= yr <= 1820:
      hit = try_indias(u)
      if hit:
        pop_val, exact, eyr, esrc = hit
        rel = "census_direct" if exact else "interpolated_census"
        emeth = "colonial_padron_hgis_indias"
        unc = 14.0
      elif 1765 <= yr <= 1810:
        for cand_r in arg2_sources["j_enum"].get(("", nm), []) + arg2_sources["j_enum"].get(("", nm_s), []):
          if "colonial_" in cand_r["regime"]:
            best_y = min(cand_r["years"].keys(), key=lambda y: abs(y - yr))
            if abs(best_y - yr) <= 25:
              pop_val = cand_r["years"][best_y]
              rel = "census_direct" if abs(best_y - yr) <= 3 else "interpolated_census"
              esrc = cand_r["source"]
              eyr = best_y
              emeth = "colonial_subadmin_enumeration"
              unc = 15.0
              break

    # Child ADM3 aggregation for modern districts/municipios or unenumerated colonial residuals with >=2 enumerated partidos
    if pop_val is None and uid in l3_child_sums and (l3_child_counts[uid] >= 2 if yr < 1898 else l3_child_counts[uid] > 0):
      pop_val = round(l3_child_sums[uid], 1)
      rel = "interpolated_census" if yr not in (2020, 2021, 2023, 2024) else "census_direct"
      esrc = l3_child_src.get(uid, u["source"])
      eyr = yr
      emeth = "adm3_child_aggregation"
      unc = 3.0 if yr >= 1898 else 12.0

    elif (uid.startswith("JAGUAR::MEX_ADM2_") or uid.startswith("JAGUAR::MEX_MUN_")) and yr >= 1985:
      ym = (
        arg2_sources["mex_mun"].get((par_nm, nm))
        or arg2_sources["mex_mun"].get((par_s, nm))
        or arg2_sources["mex_mun"].get((par_nm, nm_s))
        or arg2_sources["mex_mun_flat"].get(nm)
      )
      if ym:
        res = _log_interp(ym, yr)
        if res:
          pop_val, exact, eyr = res
          rel = "census_direct" if exact else "interpolated_census"
          esrc = "INEGI Censos Generales / ITER (1990-2020) & HDX CONAPO (2024)"
          emeth = "inegi_municipal_total"
          unc = 2.0 if exact else 5.0

    elif uid.startswith("JAGUAR::PRI_BARRIO_") and yr >= 2005:
      ym = arg2_sources["pri_bar"].get((par_nm, nm)) or arg2_sources["pri_bar"].get((par_s, nm)) or arg2_sources["pri_bar"].get(("", nm))
      if ym:
        res = _log_interp(ym, yr)
        if res:
          pop_val, exact, eyr = res
          rel = "census_direct" if exact else "interpolated_census"
          esrc = "US Census Bureau Decennial Censuses (Puerto Rico Barrios 2010-2020)"
          emeth = "us_census_barrio_total"
          unc = 2.5

    elif uid.startswith("JAGUAR::PRI_") and 1898 <= yr <= 1952:
      ym = arg2_sources["pri_mun"].get(nm) or arg2_sources["pri_mun"].get(nm_s)
      if ym:
        res = _log_interp(ym, yr, arg2_max_back=12)
        if res:
          pop_val, exact, eyr = res
          rel = "census_direct" if exact else "interpolated_census"
          esrc = "US Census Bureau Puerto Rico Censuses (1910-1950)"
          emeth = "us_census_municipio"
          unc = 2.5 if exact else 5.0

    elif uid.startswith("JAGUAR::JAM_ADM2_") and yr >= 2010:
      ym = arg2_sources["jam_comm"].get((par_nm, nm)) or arg2_sources["jam_comm"].get(("", nm))
      if ym:
        res = _log_interp(ym, yr)
        if res:
          pop_val, exact, eyr = res
          rel = "census_direct" if exact else "interpolated_census"
          esrc = "STATIN Jamaica Population Communities (2022)"
          emeth = "statin_community_census"
          unc = 4.0

    elif any(uid.startswith(f"JAGUAR::{iso}_") for iso in ("GTM", "SLV", "HND", "NIC", "CRI", "PAN")):
      iso = uid.split("::")[1].split("_")[0]
      ym = arg2_sources["ca_adm2"].get((iso, nm)) or arg2_sources["ca_adm2"].get((iso, nm_s))
      if not ym and iso == "SLV" and yr < 2024:
        ym = arg2_sources["ca_adm3"].get(("SLV", "", nm)) or arg2_sources["ca_adm3"].get(("SLV", "", nm_s))
      if ym:
        res = _log_interp(ym, yr)
        if res:
          pop_val, exact, eyr = res
          rel = "census_direct" if exact else "interpolated_census"
          esrc = f"HDX COD-PS / {iso} National Statistical Institute"
          emeth = "hdx_nso_adm2"
          unc = 4.0

    elif (uid.startswith("JAGUAR::GLP_ADM2_") or uid.startswith("JAGUAR::MTQ_ADM2_") or uid.startswith("JAGUAR::GLP_COM_") or uid.startswith("JAGUAR::MTQ_COM_")) and yr >= 1978:
      iso_f = "GLP" if "GLP_" in uid else "MTQ"
      ym = arg2_sources["fr_com"].get((iso_f, nm)) or arg2_sources["fr_com"].get((iso_f, nm_s))
      if ym:
        res = _log_interp(ym, yr)
        if res:
          pop_val, exact, eyr = res
          rel = "census_direct" if exact else "interpolated_census"
          esrc = "INSEE Recensements de la Population / Populations legales (1982-2023)"
          emeth = "insee_commune_census"
          unc = 2.0 if exact else 4.0

    if pop_val is not None:
      pop_val = round(pop_val, 1)
      p_uid = u.get("parent_entity_uid") or ""
      if p_uid:
        l2_child_sums[p_uid] += pop_val
        l2_child_counts[p_uid] += 1
        l2_child_src[p_uid] = esrc

    u["population"] = pop_val
    u["population_reliability"] = rel
    u["enumeration_source"] = esrc
    u["enumeration_year"] = eyr
    u["enumeration_method"] = emeth
    if unc is not None:
      u["uncertainty_pct"] = unc

  # 3. ADM1 pass (preserve verified legacy populations, supplement with JAGUAR subadmin enums / US Census / HDX / child sums)
  for u in arg1_snap[1]:
    uid = u["entity_uid"]
    nm = _norm(u["name"])
    nm_s = _strip_prefix(nm)
    pop_val = None
    rel = "unenumerated"
    esrc = u["source"]
    eyr = yr
    emeth = "unenumerated"
    unc = None

    # A. Direct Puerto Rico Municipios (L1 post-1952)
    if uid.startswith("JAGUAR::PRI_MUN_L1_") and yr >= 1950:
      ym = arg2_sources["pri_mun"].get(nm) or arg2_sources["pri_mun"].get(nm_s)
      if ym:
        res = _log_interp(ym, yr)
        if res:
          pop_val, exact, eyr = res
          rel = "census_direct" if exact else "interpolated_census"
          esrc = "US Census Bureau Puerto Rico Censuses & PopEst (1910-2024)"
          emeth = "us_census_municipio"
          unc = 2.0

    # B. GLP / MTQ Arrondissements aggregated from child Communes (when full children active)
    elif uid in l2_child_sums and ("ARR_" in uid or "FR_GLP_" in uid or "FR_MTQ_" in uid or "PRI_DEPT_" in uid) and l2_child_counts[uid] >= 2:
      pop_val = round(l2_child_sums[uid], 1)
      rel = "interpolated_census"
      esrc = l2_child_src.get(uid, u["source"])
      eyr = yr
      emeth = "adm2_child_aggregation"
      unc = 3.0

    # C. Legacy L1 raster matched by name or code
    if pop_val is None and leg:
      lu = leg_by_name.get(nm) or leg_by_name.get(_norm(u["raw_name"])) or leg_by_code.get(uid.replace("JAGUAR::", "").lower())
      if lu is None:
        # Spatial containment check with centroid from legacy PNG
        g_u = u["geometry"]
        for cand_lu in leg.get("by_name", {}).values():
          ll = cand_lu.get("_lonlat")
          if ll and g_u.contains(Point(ll[0], ll[1])) and cand_lu.get("population") is not None:
            if _norm(cand_lu.get("name")) == nm or nm_s == _strip_prefix(_norm(cand_lu.get("name"))):
              lu = cand_lu
              break
      if lu is not None and lu.get("population") is not None:
        pop_val = float(lu["population"])
        eyr = int(lu.get("source_year") or yr)
        esrc = str(lu.get("source") or u["source"])
        rel = "scholarly_estimate" if yr < 1790 else ("census_direct" if abs(eyr - yr) <= 3 else "interpolated_census")
        emeth = "legacy_l1_verified_census"
        unc = 15.0 if yr < 1790 else 4.0

    # C2. Direct HGIS de las Indias colonial Provincia / Intendencia padrones before any child aggregation
    if pop_val is None and 1700 <= yr <= 1820:
      hit = try_indias(u)
      if hit:
        pop_val, exact, eyr, esrc = hit
        rel = "census_direct" if exact else "interpolated_census"
        emeth = "colonial_padron_hgis_indias"
        unc = 14.0

    # D. jaguar_subadmin_enumerations.json & extra_adm1 (country-scoped first to prevent island parish collisions)
    iso_u = uid.replace("JAGUAR::", "").split("_")[0] if "::" in uid else ""
    u_ctry = _ISO_TO_COUNTRY.get(iso_u, "")
    cands = _adm1_candidates(u["name"], u_ctry) + _adm1_candidates(u["endonym"], u_ctry)

    if pop_val is None and yr >= 1550:
      best_h = None
      best_dist = 9999
      for cand in cands:
        hits = []
        if u_ctry:
          hits.extend(arg2_sources["j_enum"].get((u_ctry, cand), []))
        if not hits and not u_ctry:
          hits.extend(arg2_sources["j_enum"].get(("", cand), []))
        for h in hits:
          if u_ctry and h["country"] and h["country"] != u_ctry:
            continue
          if yr <= 1821 and "colonial_" not in h["regime"] and "early_" not in h["regime"]:
            continue
          if yr >= 1920 and "colonial_" in h["regime"]:
            continue
          res = _log_interp(h["years"], yr)
          if res:
            dist = abs(res[2] - yr)
            if dist < best_dist:
              best_dist = dist
              best_h = (res[0], res[1], res[2], h["source"])
        if best_h and best_dist <= 3:
          break
      if best_h:
        pop_val, exact, eyr, esrc = best_h
        rel = "scholarly_estimate" if yr < 1790 else ("census_direct" if exact else "interpolated_census")
        emeth = "jaguar_subadmin_enum_series"
        unc = 12.0 if yr < 1821 else 4.0

    # Check extra_adm1 (ONEI Cuba 2024, STATIN/NSO 1970-2025, HDX CONAPO 2024) whenever country matches or missing/closer
    if yr >= 1970 and (pop_val is None or abs(eyr - yr) > 5):
      for cand in cands:
        if u_ctry and (u_ctry, cand) in arg2_sources["extra_adm1"]:
          res = _log_interp(arg2_sources["extra_adm1"][(u_ctry, cand)], yr)
          if res and (pop_val is None or abs(res[2] - yr) < abs(eyr - yr)):
            pop_val, exact, eyr = res
            rel = "census_direct" if exact else "interpolated_census"
            esrc = arg2_sources["comp_srcs"].get((u_ctry, cand), "National Statistical Office / HDX COD-PS")
            emeth = "nso_adm1_series"
            unc = 3.0
            break
        elif not u_ctry:
          for (ctry, unm), ym in arg2_sources["extra_adm1"].items():
            if unm == cand:
              res = _log_interp(ym, yr)
              if res and (pop_val is None or abs(res[2] - yr) < abs(eyr - yr)):
                pop_val, exact, eyr = res
                rel = "census_direct" if exact else "interpolated_census"
                esrc = arg2_sources["comp_srcs"].get((ctry, unm), "National Statistical Office / HDX COD-PS")
                emeth = "nso_adm1_series"
                unc = 3.0
                break

    # E. Fallback child ADM2 aggregation strictly for modern statistical periods (never partial colonial ADM2s)
    if pop_val is None and yr >= 1898 and uid in l2_child_sums and l2_child_counts[uid] >= 2:
      pop_val = round(l2_child_sums[uid], 1)
      rel = "interpolated_census"
      esrc = l2_child_src.get(uid, u["source"])
      eyr = yr
      emeth = "adm2_child_aggregation"
      unc = 4.0

    if pop_val is not None:
      pop_val = round(pop_val, 1)

    u["population"] = pop_val
    u["population_reliability"] = rel
    u["enumeration_source"] = esrc
    u["enumeration_year"] = eyr
    u["enumeration_method"] = emeth
    if unc is not None:
      u["uncertainty_pct"] = unc


def _build_attestation_rows():
  """Returns canonical Protocol 9.0 ADM1/ADM2/ADM3 attestation rows for JAGUAR."""
  return [
    {
      "polity": "Archaic & Early/Middle Formative Mesoamerica and Caribbean",
      "year_start": -10000, "year_end": -501,
      "adm1_status": "NOT_ATTESTED", "adm2_status": "NOT_ATTESTED", "adm3_status": "NOT_ATTESTED",
      "primary_sources": ["Evans (2013)", "Pool (2007) Olmec Archaeology"],
      "notes": "Pre-500 BCE Olmec and Formative horizons lack contiguous sub-administrative boundary cartography.",
    },
    {
      "polity": "Preclassic & Classic Mesoamerica (Maya Polities, Teotihuacan, Monte Alban)",
      "year_start": -500, "year_end": 899,
      "adm1_status": "PARTIAL", "adm2_status": "NOT_ATTESTED", "adm3_status": "NOT_ATTESTED",
      "primary_sources": ["Martin & Grube (2008)", "Sharpes & Traxler (2006) Maya Polities"],
      "notes": "Major Classic Maya, Zapotec, and Central Mexican regional spheres attested at ADM1; lower districts unattested.",
    },
    {
      "polity": "Postclassic Mesoamerica (Toltec Sphere, Maya Confederations)",
      "year_start": 900, "year_end": 1440,
      "adm1_status": "ATTESTED", "adm2_status": "NOT_ATTESTED", "adm3_status": "NOT_ATTESTED",
      "primary_sources": ["Barlow (1949)", "Roys (1957) Political Geography of the Yucatan Maya"],
      "notes": "Toltec-era Mesoamerican spheres and Yucatan/Maya regional polities attested at ADM1.",
    },
    {
      "polity": "Triple Alliance (Excan Tlatoloyan), Tarascan, Maya Kuchkabalob & Taino Cacicazgos",
      "year_start": 1441, "year_end": 1518,
      "adm1_status": "ATTESTED", "adm2_status": "PARTIAL", "adm3_status": "NOT_ATTESTED",
      "primary_sources": ["Codex Mendoza / Berdan & Anawalt (1992)", "Roys (1957)", "Vega (1980) Cacicazgos de la Espanola"],
      "notes": "38 Triple Alliance tribute provinces, Yucatan kuchkabalob, Purepecha Tzintzuntzan, and 5 Hispaniola Taino cacicazgos attested.",
    },
    {
      "polity": "Early Colonial New Spain, Guatemala, Panama & Caribbean",
      "year_start": 1519, "year_end": 1686,
      "adm1_status": "ATTESTED", "adm2_status": "PARTIAL", "adm3_status": "NOT_ATTESTED",
      "primary_sources": ["DECM (Acuna 1577-1585 / Gerhard 1972-1993)", "HGIS de las Indias (Stangl 2019)", "Colonial Jamaica Parishes (1655)"],
      "notes": "Audiencias/Provincias at ADM1; Provincias Menores, Relaciones Geograficas jurisdictions, and 1655 Jamaica parishes attested at ADM2.",
    },
    {
      "polity": "Late Colonial New Spain Intendencias, Central America & Caribbean",
      "year_start": 1687, "year_end": 1820,
      "adm1_status": "ATTESTED", "adm2_status": "ATTESTED", "adm3_status": "PARTIAL",
      "primary_sources": ["HGIS de las Indias (1701-1808 LCG + da_dem_territorios)", "Revillagigedo 1793", "Juarros 1808"],
      "notes": "Provincias/Bourbon Intendencias at ADM1, Jurisdicciones/Provincias Menores/Parishes at ADM2, and sub-jurisdictional Partidos at ADM3.",
    },
    {
      "polity": "Post-Independence Republics of Mexico, Central America & Caribbean",
      "year_start": 1821, "year_end": 1883,
      "adm1_status": "ATTESTED", "adm2_status": "PARTIAL", "adm3_status": "NOT_ATTESTED",
      "primary_sources": ["Bexar 1824 Mexico", "Siete Leyes 1836", "OpenHistoricalMap", "Statoids / Early Republican Censuses"],
      "notes": "Mexican states/departments, Federal Republic of Central America, Haiti, Dominican Republic 1844 provinces, and Caribbean colonies attested.",
    },
    {
      "polity": "Porfirian Mexico, Central America & Caribbean Colonies/Republics",
      "year_start": 1884, "year_end": 1919,
      "adm1_status": "ATTESTED", "adm2_status": "ATTESTED", "adm3_status": "NOT_ATTESTED",
      "primary_sources": ["Lurtz (2024) 1900 States & 326 Districts", "INEGI Censuses (1895-1910)", "US War Dept 1899/1910 PR & Cuba"],
      "notes": "Porfirian Mexican states & 326 distritos/partidos, Central American departments, and 7 PR departments / 78 municipios attested.",
    },
    {
      "polity": "20th-Century Mexico, Central America & Caribbean Decolonisation",
      "year_start": 1920, "year_end": 1969,
      "adm1_status": "ATTESTED", "adm2_status": "ATTESTED", "adm3_status": "PARTIAL",
      "primary_sources": ["INEGI & geoBoundaries MEX ADM1/2 + Oaxaca 30 Distritos", "US Census PR (1950-1960)", "Panama 1950 & Jamaica 1962"],
      "notes": "Mexico 32 federal entities, 30 Oaxaca Distritos + 1,888 Municipios at ADM2 and 570 Oaxaca Municipios at ADM3; PR Municipios + Barrios; Jamaica Communities.",
    },
    {
      "polity": "Contemporary JAGUAR ADM1/ADM2/ADM3 Hierarchy",
      "year_start": 1970, "year_end": 2026,
      "adm1_status": "ATTESTED", "adm2_status": "ATTESTED", "adm3_status": "ATTESTED",
      "primary_sources": ["INEGI ITER 1990-2020 & HDX CONAPO 2024", "HDX COD-PS CA/HTI", "INEC Panama 2023", "US Census PR 2010-2024", "INSEE 1982-2023"],
      "notes": "Full ADM1/ADM2/ADM3 across Oaxaca Municipios, Costa Rica 492 Distritos, Panama 628 Corregimientos, Haiti 140 Communes, and El Salvador 262 Distritos (2024+).",
    },
  ]


def _regime_sig(arg0_feats):
  """Returns a geometry signature for fast per-level raster grid caching across unchanged boundary years."""
  return tuple((f["entity_uid"], f["name"], round(f["geometry"].area, 6)) for f in arg0_feats)


def _write_cached_level_raster(arg0_lvl, arg1_yr, arg2_feats, arg3_land_mask, arg4_grid_cache):
  """Rasterises or reuses cached id_grid for `arg0_lvl`, writing `rasters/adm<L>/` PNG + JSON."""
  sig = (arg0_lvl, _regime_sig(arg2_feats))
  if sig not in arg4_grid_cache:
    units_tmpl = []
    for idx, f in enumerate(arg2_feats, start=1):
      units_tmpl.append({
        "id": idx,
        "code": f["entity_uid"],
        "entity_uid": f["entity_uid"],
        "name": f["name"],
        "adm_level": arg0_lvl,
        "geometry": f["geometry"],
        "is_island": f["is_island"],
        "is_city_state": f["is_city_state"],
        "border_source": "primary_hgis",
        "is_survey_border": False,
        "historically_invariant_border": (arg1_yr >= 1945),
      })
    min_px = 1 if arg0_lvl >= 2 else 4
    id_grid = V.rasterise_geometries_vectorised(units_tmpl, arg1_land_mask=arg3_land_mask, arg2_min_non_island_px=min_px, arg3_max_hole_px=80)
    arg4_grid_cache[sig] = (id_grid, units_tmpl)

  id_grid, units_tmpl = arg4_grid_cache[sig]
  if not np.any(id_grid > 0):
    return
  out_dir = RASTERS_DIR / f"adm{arg0_lvl}"
  out_dir.mkdir(parents=True, exist_ok=True)
  png_p = out_dir / f"subadmin_adm{arg0_lvl}_id_{arg1_yr}.png"
  meta_p = out_dir / f"subadmin_adm{arg0_lvl}_meta_{arg1_yr}.json"

  units_out = []
  for idx, u_t in enumerate(units_tmpl):
    f = arg2_feats[idx]
    u_copy = {k: v for k, v in u_t.items() if k != "geometry"}
    u_copy["parent_unit_name"] = f.get("parent_unit_name") or ""
    u_copy["population"] = f.get("population")
    u_copy["population_reliability"] = f.get("population_reliability", "unenumerated")
    u_copy["enumeration_source"] = f.get("enumeration_source", f["source"])
    u_copy["enumeration_year"] = f.get("enumeration_year", arg1_yr)
    u_copy["enumeration_method"] = f.get("enumeration_method", "unenumerated")
    u_copy["source"] = f["source"]
    u_copy["source_year"] = f.get("enumeration_year", arg1_yr)
    u_copy["historically_invariant_border"] = (arg1_yr >= 1945)
    if f.get("uncertainty_pct") is not None:
      u_copy["uncertainty_pct"] = f["uncertainty_pct"]
    units_out.append(u_copy)

  srcs = sorted({u["source"] for u in units_out if u.get("source")})[:8]
  extra_l = {"adm_level": arg0_lvl}
  void_px = int(np.sum((arg3_land_mask > 0) & (id_grid == 0)))
  if void_px > 80:
    extra_l["has_unadministered_interior"] = True
    if arg1_yr < 1550:
      extra_l["unadministered_interior_note"] = "Pre-Columbian and early conquest unadministered northern/interior frontiers preserved strictly as uid=0."
    elif arg0_lvl == 1:
      extra_l["unadministered_interior_note"] = "Unadministered frontier tracts or northern borderlands preserved strictly as uid=0."
    else:
      extra_l["unadministered_interior_note"] = f"ADM{arg0_lvl} coverage restricted strictly to historically attested divisions ({len(units_out)} units); unattested territories left unsubdivided as uid=0."
  R.write_enriched_subadmin_meta(id_grid, units_out, str(png_p), str(meta_p), "JAGUAR", arg1_yr, srcs, None, extra_l)


def build_all():
  """Executes complete JAGUAR ADM1/ADM2/ADM3 enumeration, rasterisation, and attestation pipeline."""
  t_start = time.time()
  print("[build_jaguar_adm123] Loading shard spans & sources...", flush=True)
  recs = _load_shard_spans()
  sources = _load_all_sources()
  from scipy import ndimage as _ndimage
  land_mask = V.load_project_macro_domain_mask(str(SVEA_ROOT), "JAGUAR")
  if land_mask is None:
    land_mask = V.load_domain_land_mask(str(SVEA_ROOT))
  else:
    _inv = ~land_mask
    _lbl, _nc = _ndimage.label(_inv)
    if _nc > 0:
      _sz = np.bincount(_lbl.ravel())
      _bg = int(np.argmax(_sz[1:])) + 1
      for _cid in range(1, _nc + 1):
        if _cid != _bg and _sz[_cid] <= 15:
          land_mask[_lbl == _cid] = True
    for _nb_reg in ("CENTAUR", "QUIPU"):
      _nb_mask = V.load_project_macro_domain_mask(str(SVEA_ROOT), _nb_reg)
      if _nb_mask is not None:
        land_mask = land_mask & (~_nb_mask)
  canon_years = sorted(y for y in V.get_canonical_hyde_years() if -500 <= y <= 2026)

  enum_records = []
  grid_cache = {}

  for yr in canon_years:
    snap = _snapshot_year(recs, yr)
    _attach_year_populations(yr, snap, sources)

    # Record all active ADM1/ADM2/ADM3 units in subadmin_adm_enumerations.json
    for lvl in (1, 2, 3):
      feats = snap[lvl]
      if not feats:
        continue
      for f in feats:
        rec = {
          "entity_uid": f["entity_uid"],
          "name": f["name"],
          "unit_name": f["name"],
          "year": yr,
          "adm_level": lvl,
          "parent_unit_name": f.get("parent_unit_name") or "",
          "population": f.get("population"),
          "population_reliability": f.get("population_reliability", "unenumerated"),
          "enumeration_source": f.get("enumeration_source") or f["source"],
          "enumeration_year": f.get("enumeration_year", yr),
          "enumeration_method": f.get("enumeration_method", "unenumerated"),
          "source": f["source"],
        }
        if f.get("uncertainty_pct") is not None:
          rec["uncertainty_pct"] = f["uncertainty_pct"]
        enum_records.append(rec)

      _write_cached_level_raster(lvl, yr, feats, land_mask, grid_cache)

    # Enrich root `rasters/subadmin_id_<yr>.png` + `subadmin_meta_<yr>.json` preserving verified geometry & populations
    leg = sources["legacy"].get(yr)
    if leg is not None:
      from PIL import Image
      png_r = RASTERS_DIR / f"subadmin_id_{yr}.png"
      meta_r = RASTERS_DIR / f"subadmin_meta_{yr}.json"
      if png_r.exists():
        arr = np.asarray(Image.open(png_r).convert("RGB"), dtype=np.int32)
        id_grid_r = (arr[:, :, 0] << 16) | (arr[:, :, 1] << 8) | arr[:, :, 2]
        l1_by_name = {_norm(f["name"]): f for f in snap[1]}
        l1_by_code = {f["entity_uid"].replace("JAGUAR::", "").lower(): f for f in snap[1]}
        units_r = []
        for u in leg["units"]:
          uc = {k: v for k, v in u.items() if k != "_lonlat"}
          nk = _norm(uc.get("name"))
          ck = str(uc.get("code") or "").strip().lower()
          match = l1_by_name.get(nk) or l1_by_code.get(ck)
          if match is not None:
            uc["entity_uid"] = match["entity_uid"]
            uc["parent_unit_name"] = match.get("parent_unit_name") or ""
          uc["adm_level"] = int(uc.get("adm_level") or 1)
          if uc.get("population") is None and match is not None and match.get("population") is not None:
            uc["population"] = match["population"]
            uc["source"] = match.get("enumeration_source") or uc.get("source")
            uc["source_year"] = match.get("enumeration_year") or yr
          uc["population_reliability"] = (
            "unenumerated" if uc.get("population") is None
            else ("scholarly_estimate" if yr < 1790 else ("census_direct" if abs(int(uc.get("source_year") or yr) - yr) <= 3 else "interpolated_census"))
          )
          uc["enumeration_source"] = uc.get("source") or "attested_hgis"
          uc["enumeration_year"] = int(uc.get("source_year") or yr)
          uc["enumeration_method"] = "legacy_l1_verified_census" if uc.get("population") is not None else "unenumerated"
          units_r.append(uc)
        old_m = leg["meta"]
        extra = {k: old_m[k] for k in ("canonical_survey_lines", "has_unadministered_interior", "unadministered_interior_note") if k in old_m}
        R.write_enriched_subadmin_meta(id_grid_r, units_r, str(png_r), str(meta_r), "JAGUAR", yr, old_m.get("sources", []), None, extra or None)

    if yr in (-500, 1000, 1500, 1700, 1790, 1900, 1950, 2000, 2024):
      c1 = sum(1 for u in snap[1] if u.get("population") is not None)
      c2 = sum(1 for u in snap[2] if u.get("population") is not None)
      c3 = sum(1 for u in snap[3] if u.get("population") is not None)
      print(f"  [yr={yr:5d}] L1={len(snap[1]):3d} (enum={c1:3d}) | L2={len(snap[2]):4d} (enum={c2:4d}) | L3={len(snap[3]):4d} (enum={c3:4d})", flush=True)

  att_rows = _build_attestation_rows()
  paths = R.write_adm_attestation_and_enumerations("JAGUAR", att_rows, enum_records)
  print(f"[build_jaguar_adm123] Complete in {time.time() - t_start:.1f}s -> {paths}", flush=True)


if __name__ == "__main__":
  build_all()
