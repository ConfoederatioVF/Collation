"""Fast lightweight metadata and enumeration exporter for the Node.js MAGNETIC raster engine.

Preserves 100% of `build_magnetic_adm123_v9.py`'s census parsing, spatial parent
linking, disambiguation, and land/adjacency domain masks while skipping all
Python rasterisation, PNG encoding, and Matplotlib QA rendering.
"""

import argparse
import hashlib
import json
import os
import pickle
import sys
import time

import numpy as np
from shapely.geometry import shape

SCRIPTS_DIR = os.path.dirname(os.path.abspath(__file__))
if SCRIPTS_DIR not in sys.path:
  sys.path.insert(0, SCRIPTS_DIR)

import build_magnetic_adm123_v9 as bm
import subadmin_common as sc
from build_magnetic_subadmin_hgis import build_domain_bases, build_year_domain
from A_build_defacto_index import DefactoIndex

CACHE_ROOT = os.path.join(bm.MAG_SHARED, "_gis_cache", "node_specs")
LAND_MASK_DIR = os.path.join(CACHE_ROOT, "land_masks")
PKL_DIR = os.path.join(CACHE_ROOT, "pkl")
QA_YEARS_REQ = set(
  list(range(-500, 1701, 100))
  + list(range(1710, 1951, 10))
  + [1960, 1970, 1974, 1980, 1990, 2000, 2010, 2020, 2024, 2025, 2026]
)


def load_or_cache_cstore(arg0_meta):
  """Load `MagneticCensusStore` with mtime-keyed pickle cache."""
  os.makedirs(PKL_DIR, exist_ok=True)
  src_py = os.path.join(SCRIPTS_DIR, "magnetic_census_loader.py")
  meta_p = os.path.join(bm.SVEA_ROOT, "histmap", "2.data_cleaning", "subadmin_Atlas", "config", "regions", "magnetic_metadata.json5")
  sig = f"{os.path.getmtime(src_py):.3f}_{os.path.getmtime(meta_p):.3f}_{os.path.getsize(src_py)}"
  pkl_p = os.path.join(PKL_DIR, "cstore_cache.pkl")
  if os.path.isfile(pkl_p):
    try:
      with open(pkl_p, "rb") as fh:
        payload = pickle.load(fh)
      if payload.get("sig") == sig:
        return payload["cstore"]
    except Exception:
      pass
  cstore = bm.MagneticCensusStore(arg0_meta)
  try:
    tmp_p = f"{pkl_p}.tmp.{os.getpid()}"
    with open(tmp_p, "wb") as fh:
      pickle.dump({"sig": sig, "cstore": cstore}, fh, protocol=pickle.HIGHEST_PROTOCOL)
    os.replace(tmp_p, pkl_p)
  except Exception:
    pass
  return cstore


def load_indexed_shard_records():
  """Load `shards/MAGNETIC.jsonl` with WKB-cached Shapely geometries + `_ev_idx`."""
  os.makedirs(PKL_DIR, exist_ok=True)
  shard_p = os.path.join(bm.SUBADMIN_CLEAN_DIR, "shards", "MAGNETIC.jsonl")
  st = os.stat(shard_p)
  sig = f"{st.st_mtime:.3f}_{st.st_size}"
  pkl_p = os.path.join(PKL_DIR, "shard_geom_cache.pkl")
  if os.path.isfile(pkl_p):
    try:
      with open(pkl_p, "rb") as fh:
        payload = pickle.load(fh)
      if payload.get("sig") == sig:
        return payload["records"], st.st_mtime, st.st_size
    except Exception:
      pass

  records = []
  with open(shard_p, "r", encoding="utf-8") as fh:
    for line in fh:
      rec = json.loads(line)
      for ev_idx, ev in enumerate(rec.get("timeline", [])):
        ev["_ev_idx"] = ev_idx
        gj = ev.get("geom")
        if gj is not None and gj != "SAME":
          g = shape(gj)
          ev["_shape"] = g
          ev["_area"] = bm.approx_poly_km2(g)
          pt = g.representative_point() if not g.is_empty else None
          ev["_pt"] = pt
          ev["_rep_xy"] = [round(float(pt.x), 5), round(float(pt.y), 5)] if pt is not None else [0.0, 0.0]
          ev["geom"] = None
      records.append(rec)

  try:
    tmp_p = f"{pkl_p}.tmp.{os.getpid()}"
    with open(tmp_p, "wb") as fh:
      pickle.dump({"sig": sig, "records": records}, fh, protocol=pickle.HIGHEST_PROTOCOL)
    os.replace(tmp_p, pkl_p)
  except Exception:
    pass
  return records, st.st_mtime, st.st_size


def parse_years_arg(arg0_years_str):
  """Parse optional `--years` filter (e.g. `1900,1920-1940`)."""
  if not arg0_years_str:
    return None
  out = set()
  for tok in str(arg0_years_str).split(","):
    tok = tok.strip()
    if not tok:
      continue
    if "-" in tok and not (tok.startswith("-") and tok.count("-") == 1):
      idx = tok.find("-", 1 if tok.startswith("-") else 0)
      a = int(tok[:idx])
      b = int(tok[idx + 1:])
      lo, hi = min(a, b), max(a, b)
      for yr in bm.BUILD_YEARS:
        if lo <= yr <= hi:
          out.add(yr)
    else:
      out.add(int(tok))
  return out


def ensure_land_mask_saved(arg0_land_mask, arg1_written_hashes):
  """Hash boolean `2160x4320` land mask and persist raw uint8 buffer if new."""
  raw_u8 = np.ascontiguousarray(arg0_land_mask.astype(np.uint8))
  h12 = hashlib.sha1(raw_u8.tobytes()).hexdigest()[:12]
  if h12 not in arg1_written_hashes:
    out_p = os.path.join(LAND_MASK_DIR, f"{h12}.bin")
    if not os.path.isfile(out_p) or os.path.getsize(out_p) != raw_u8.size:
      tmp_p = f"{out_p}.tmp.{os.getpid()}"
      with open(tmp_p, "wb") as fh:
        fh.write(raw_u8.tobytes())
      os.replace(tmp_p, out_p)
    arg1_written_hashes.add(h12)
  return h12, int(raw_u8.sum())


def export_specs(arg0_years_filter=None):
  """Compute all per-year enumerations and geometry-keyed feature specs."""
  t0 = time.perf_counter()
  os.makedirs(CACHE_ROOT, exist_ok=True)
  os.makedirs(LAND_MASK_DIR, exist_ok=True)

  meta = sc.load_json5(os.path.join(bm.SVEA_ROOT, "histmap", "2.data_cleaning", "subadmin_Atlas", "config", "regions", "magnetic_metadata.json5"))
  records, shard_mtime, shard_size = load_indexed_shard_records()
  cstore = load_or_cache_cstore(meta)
  lau_anchor = bm.build_lau_spatial_anchor()
  bases = build_domain_bases()
  d_idx = DefactoIndex.load()
  state_names = {int(p["state_id"]): p.get("name", "") for p in d_idx.polities}
  print(f"[export_specs] Loaded {len(records)} shard records + census + domains in {time.perf_counter() - t0:.2f}s", flush=True)

  written_masks = set()
  year_domain_cache_p = os.path.join(PKL_DIR, "year_domain_cache.json")
  year_domain_cache = {}
  if os.path.isfile(year_domain_cache_p):
    try:
      with open(year_domain_cache_p, "r", encoding="utf-8") as fh:
        year_domain_cache = json.load(fh)
    except Exception:
      year_domain_cache = {}
  dom_post91_cache = None
  skipped_rows = [
    {
      "year": yr,
      "reason": "Pre-state Palaeolithic, Mesolithic, Neolithic, Bronze Age, and Early Iron Age European societies lacked territorial sub-administrative divisions or cadastres.",
      "attested_earliest_year": -500,
    }
    for yr in range(-10000, -500, 100)
  ]
  emitted_years = []

  for yr in bm.BUILD_YEARS:
    if arg0_years_filter is not None and yr not in arg0_years_filter:
      continue
    by_level = bm.extract_active_features_at_year(records, yr)
    if not any(by_level.get(lvl) for lvl in (1, 2, 3)):
      skipped_rows.append({
        "year": int(yr),
        "reason": "Transitional classical antiquity gap between Achaemenid Thrace (-513..-479) and Roman provincial expansion (-241 onward).",
        "attested_earliest_year": -500,
      })
      continue

    bm.link_parents_spatial(by_level[2], by_level[1])
    bm.link_parents_spatial(by_level[3], by_level[2])
    unlinked_3 = [f for f in by_level[3] if f.get("_parent_ref") is None]
    if unlinked_3 and by_level[1]:
      bm.link_parents_spatial(unlinked_3, by_level[1])
    bm.populate_enumerations_for_year(by_level, yr, cstore, lau_anchor, state_names)

    for lvl in (1, 2, 3):
      bm.disambiguate_names(by_level.get(lvl, []))
    for lvl in (2, 3):
      for f in by_level.get(lvl, []):
        if f.get("_parent_ref") is not None:
          f["parent_unit_name"] = f["_parent_ref"]["name"]

    yr_key = str(yr)
    cached_dm = year_domain_cache.get(yr_key)
    if cached_dm and os.path.isfile(os.path.join(LAND_MASK_DIR, f"{cached_dm[0]}.bin")):
      land_hash, land_px = cached_dm[0], int(cached_dm[1])
    elif yr >= 1991:
      if dom_post91_cache is None:
        dm91, am91 = build_year_domain(yr, bases)
        lm91 = dm91 & (~am91)
        dom_post91_cache = ensure_land_mask_saved(lm91, written_masks)
      land_hash, land_px = dom_post91_cache
      year_domain_cache[yr_key] = [land_hash, land_px]
    else:
      dom_m, adj_m = build_year_domain(yr, bases)
      lm = dom_m & (~adj_m)
      land_hash, land_px = ensure_land_mask_saved(lm, written_masks)
      year_domain_cache[yr_key] = [land_hash, land_px]

    levels_payload = {}
    for lvl in (1, 2, 3):
      feats = by_level.get(lvl, [])
      if not feats:
        continue
      u_rows = []
      for f in feats:
        ev_ref = f.get("_ev_ref") or {}
        pop = f.get("population")
        u_rows.append({
          "entity_uid": f["entity_uid"],
          "ev_idx": int(ev_ref.get("_ev_idx", 0)),
          "name": bm.vsu.sanitize_latin_name(f["name"]),
          "endonym": f.get("endonym") or f["name"],
          "parent_unit_name": f.get("parent_unit_name") or "",
          "population": None if pop is None else int(pop),
          "population_reliability": f.get("population_reliability") or "unenumerated",
          "enumeration_source": f.get("enumeration_source") or ("Unenumerated historical boundaries" if pop is None else ""),
          "enumeration_year": int(yr),
          "enumeration_method": f.get("enumeration_method") or ("unenumerated_boundaries_only" if pop is None else ""),
          "uncertainty_pct": f.get("uncertainty_pct"),
          "source": f.get("source") or "attested_hgis",
          "source_year": int(yr),
          "border_source": f.get("border_source") or "primary_hgis",
          "priority": float(f.get("priority", 0.0)),
          "is_island": bool(f.get("is_island", False)),
          "is_city_state": bool(f.get("is_city_state", False)),
          "is_survey_border": bool(f.get("is_survey_border", False)),
          "historically_invariant_border": bool(f.get("historically_invariant_border", False)),
          "rep_xy": ev_ref.get("_rep_xy") or [0.0, 0.0],
        })
      levels_payload[str(lvl)] = u_rows

    yr_spec = {
      "year": int(yr),
      "land_hash": land_hash,
      "land_px": land_px,
      "render_comp_qa": bool(yr in QA_YEARS_REQ),
      "render_lvl_qa": bool(bm.varb.should_render_level_qa_year(yr, bm.BUILD_YEARS)),
      "levels": levels_payload,
    }
    yr_p = os.path.join(CACHE_ROOT, f"year_{yr}.json")
    with open(yr_p, "w", encoding="utf-8") as fh:
      json.dump(yr_spec, fh, separators=(",", ":"), ensure_ascii=False)
    emitted_years.append(int(yr))

  manifest_p = os.path.join(CACHE_ROOT, "specs_manifest.json")
  if arg0_years_filter is not None and os.path.isfile(manifest_p):
    with open(manifest_p, "r", encoding="utf-8") as fh:
      old_mf = json.load(fh)
    emitted_years = sorted(set(old_mf.get("emitted_years", [])) | set(emitted_years))
    old_skip = {int(row["year"]): row for row in old_mf.get("skipped_rows", []) if isinstance(row, dict) and "year" in row}
    for row in skipped_rows:
      old_skip[int(row["year"])] = row
    skipped_rows = [old_skip[k] for k in sorted(old_skip.keys())]
    written_masks_count = max(int(old_mf.get("land_mask_count", 0)), len(written_masks))
  else:
    written_masks_count = len(written_masks)

  manifest = {
    "shard_mtime": shard_mtime,
    "shard_size": shard_size,
    "build_years": list(bm.BUILD_YEARS),
    "emitted_years": emitted_years,
    "skipped_rows": skipped_rows,
    "land_mask_count": written_masks_count,
  }
  with open(year_domain_cache_p, "w", encoding="utf-8") as fh:
    json.dump(year_domain_cache, fh, indent=2)
  with open(manifest_p, "w", encoding="utf-8") as fh:
    json.dump(manifest, fh, indent=2, ensure_ascii=False)
  print(f"[export_specs] Exported {len(emitted_years)} year specs ({len(written_masks)} unique land masks) in {time.perf_counter() - t0:.2f}s", flush=True)


if __name__ == "__main__":
  ap = argparse.ArgumentParser()
  ap.add_argument("--years", default=None, help="Optional comma/range years filter")
  args = ap.parse_args()
  export_specs(arg0_years_filter=parse_years_arg(args.years))
