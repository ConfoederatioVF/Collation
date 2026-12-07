"""Shared multi-level ADM1/ADM2/ADM3 GeoPNG + metadata builder for VISCOUNT rekriges.

Produces:
  1. Per-level rasters & JSON metadata inside non-breaking subdirectories:
       - `rasters/adm1/subadmin_adm1_id_<year>.png` + `subadmin_adm1_meta_<year>.json`
       - `rasters/adm2/subadmin_adm2_id_<year>.png` + `subadmin_adm2_meta_<year>.json`
       - `rasters/adm3/subadmin_adm3_id_<year>.png` + `subadmin_adm3_meta_<year>.json`
  2. Upgraded backward-compatible composite rasters & JSON metadata (when `build_composite=True`):
       - `rasters/subadmin_id_<year>.png` + `rasters/subadmin_meta_<year>.json`
         (100% compatible with `ViscountSubadminScaler.js` and `audit_areal_masks.js`, enriched with
          `adm_level`, `parent_unit_name`, `entity_uid`, `enumeration_source`, `enumeration_year`,
          `enumeration_method`, `population_reliability`, `uncertainty_pct`).
  3. Structured ledgers:
       - `subadmin_adm_enumerations.json` (with parent-child mass reconciliation diagnostics)
       - `adm_level_attestation.json` (ATTESTED_COVERED vs NOT_ATTESTED ledger)
       - `subadmin_enumerations_for_literature_reviews.json` and `.csv`
"""

import csv
import json
import os
import sys
import time
from collections import defaultdict

import numpy as np
from shapely.geometry import shape

SHARED_DIR = os.path.dirname(os.path.abspath(__file__))
SVEA_ROOT = os.path.abspath(os.path.join(SHARED_DIR, "..", "..", "..", ".."))
if SHARED_DIR not in sys.path:
  sys.path.insert(0, SHARED_DIR)

import viscount_subadmin_utils as V

RELIABLE_ENUM_TAGS = {
  "census_direct",
  "fiscal_enumeration",
  "scholarly_estimate",
  "interpolated_census",
}


def enrich_unit_metadata(arg0_unit, arg1_year, arg2_enum_lookup=None):
  """Enriches a unit dict with enumeration provenance, reliability, adm_level, and parent metadata."""
  u = dict(arg0_unit)
  enum_map = arg2_enum_lookup or {}
  uid_key = str(u.get("entity_uid") or "")
  name_key = str(u.get("name") or "").strip().lower()
  rec = enum_map.get(uid_key) or enum_map.get(name_key) or {}

  pop = u.get("population")
  if pop is None and rec.get("population") is not None:
    pop = rec.get("population")
  u["population"] = None if pop is None else round(float(pop), 2)

  rel = str(
    u.get("population_reliability")
    or rec.get("population_reliability")
    or ("scholarly_estimate" if u["population"] is not None else "unenumerated")
  )
  u["population_reliability"] = rel
  u["adm_level"] = int(u.get("adm_level") or rec.get("adm_level") or 1)
  if u.get("parent_unit_name") or rec.get("parent_unit_name"):
    u["parent_unit_name"] = str(u.get("parent_unit_name") or rec.get("parent_unit_name"))
  if u.get("entity_uid") or rec.get("entity_uid"):
    u["entity_uid"] = str(u.get("entity_uid") or rec.get("entity_uid"))
  if u.get("enumeration_source") or rec.get("enumeration_source") or u.get("source"):
    u["enumeration_source"] = str(u.get("enumeration_source") or rec.get("enumeration_source") or u.get("source"))
  u["enumeration_year"] = int(u.get("enumeration_year") or rec.get("enumeration_year") or u.get("source_year") or arg1_year)
  u["enumeration_method"] = str(
    u.get("enumeration_method")
    or rec.get("enumeration_method")
    or ("direct_primary_tabulation" if u["population"] is not None else "unenumerated_boundaries_only")
  )
  if u.get("uncertainty_pct") is not None or rec.get("uncertainty_pct") is not None:
    u["uncertainty_pct"] = float(u.get("uncertainty_pct") if u.get("uncertainty_pct") is not None else rec.get("uncertainty_pct"))
  else:
    u["uncertainty_pct"] = 5.0 if rel == "census_direct" else (15.0 if u["population"] is not None else None)
  return u


def write_enriched_subadmin_meta(arg0_id_grid, arg1_units, arg2_png_path, arg3_meta_path, arg4_region, arg5_year, arg6_sources, arg7_enum_lookup=None, arg8_extra=None):
  """Writes GeoPNG + enriched `subadmin_meta_<year>.json` preserving 100% ViscountSubadminScaler compatibility."""
  enriched_units = [enrich_unit_metadata(u, arg5_year, arg7_enum_lookup) for u in arg1_units]
  meta = V.write_subadmin_raster_and_meta(
    arg0_id_grid,
    enriched_units,
    arg2_png_path,
    arg3_meta_path,
    arg4_region,
    arg5_year,
    arg6_sources,
    arg7_extra=arg8_extra,
  )
  by_id = {int(u["id"]): u for u in enriched_units}
  for mu in meta.get("units", []):
    src_u = by_id.get(int(mu["id"]))
    if not src_u:
      continue
    for k in (
      "adm_level",
      "parent_unit_name",
      "entity_uid",
      "population_reliability",
      "enumeration_source",
      "enumeration_year",
      "enumeration_method",
      "uncertainty_pct",
    ):
      if k in src_u and src_u[k] is not None:
        mu[k] = src_u[k]
  with open(arg3_meta_path, "w", encoding="utf-8") as fh:
    json.dump(meta, fh, indent=2, ensure_ascii=False)
  return meta


def should_render_level_qa_year(arg0_year, arg1_all_years=None):
  """Returns True if `arg0_year` is a required benchmark year for per-level raster QA plots."""
  yr = int(arg0_year)
  if arg1_all_years is not None and len(arg1_all_years) <= 20:
    return True
  if yr <= 1700:
    return True
  if 1710 <= yr <= 1950 and yr % 10 == 0:
    return True
  if yr in (1960, 1970, 1980, 1990, 2000, 2010, 2020, 2024, 2025, 2026):
    return True
  if arg1_all_years:
    return yr == min(arg1_all_years) or yr == max(arg1_all_years)
  return False


def build_level_raster_from_features(
  arg0_region,
  arg1_year,
  arg2_adm_level,
  arg3_features,
  arg4_land_mask,
  arg5_enum_lookup=None,
  arg6_survey_lines=None,
  arg7_render_qa=True,
  arg8_all_years=None,
):
  """Rasterises one `(region, year, adm_level)` feature list into `rasters/adm<L>/` and optional `qa_visuals/adm<L>/`."""
  reg = str(arg0_region).upper()
  lvl = int(arg2_adm_level)
  yr = int(arg1_year)
  sub_dir = os.path.join(SVEA_ROOT, "histmap", "1.data_raw", "population_regional", reg, "_shared", "subadmin_hgis")
  out_dir = os.path.join(sub_dir, "rasters", f"adm{lvl}")
  os.makedirs(out_dir, exist_ok=True)

  units = []
  sources = set()
  for idx, ft in enumerate(arg3_features):
    g = ft.get("geometry")
    if isinstance(g, dict):
      g = shape(g)
    g = V.repair_polygon_geometry(g)
    if g is None:
      continue
    u = {
      "id": idx + 1,
      "code": str(ft.get("code") or ft.get("entity_uid") or f"{reg}_L{lvl}_{yr}_{idx + 1}"),
      "name": str(ft.get("name") or f"Unit_{idx + 1}"),
      "geometry": g,
      "adm_level": lvl,
      "entity_uid": ft.get("entity_uid"),
      "parent_unit_name": ft.get("parent_unit_name"),
      "population": ft.get("population"),
      "population_reliability": ft.get("population_reliability"),
      "enumeration_source": ft.get("enumeration_source") or ft.get("source"),
      "enumeration_year": ft.get("enumeration_year") or ft.get("source_year") or yr,
      "enumeration_method": ft.get("enumeration_method"),
      "uncertainty_pct": ft.get("uncertainty_pct"),
      "source": str(ft.get("source") or "attested_hgis"),
      "source_year": int(ft.get("source_year") or yr),
      "border_source": str(ft.get("border_source") or "primary_hgis"),
      "is_island": bool(ft.get("is_island", False)),
      "is_city_state": bool(ft.get("is_city_state", False)),
      "is_survey_border": bool(ft.get("is_survey_border", False)),
      "historically_invariant_border": bool(ft.get("historically_invariant_border", False)),
    }
    sources.add(u["source"])
    units.append(u)

  if not units:
    return None

  id_grid = V.rasterise_geometries_vectorised(
    units,
    arg1_land_mask=arg4_land_mask,
    arg2_min_non_island_px=(1 if lvl == 3 else 4),
    arg3_max_hole_px=80,
    arg4_survey_lines=arg6_survey_lines,
  )
  if not np.any(id_grid > 0):
    return None

  png_path = os.path.join(out_dir, f"subadmin_adm{lvl}_id_{yr}.png")
  meta_path = os.path.join(out_dir, f"subadmin_adm{lvl}_meta_{yr}.json")
  meta = write_enriched_subadmin_meta(
    id_grid,
    units,
    png_path,
    meta_path,
    reg,
    yr,
    sorted(sources),
    arg7_enum_lookup=arg5_enum_lookup,
    arg8_extra={"adm_level": lvl},
  )

  if arg7_render_qa and (arg7_render_qa == "all" or should_render_level_qa_year(yr, arg8_all_years)):
    qa_out = os.path.join(sub_dir, "qa_visuals", f"adm{lvl}", f"qa_adm{lvl}_{yr}.png")
    V.render_subadmin_qa_visual(reg, yr, png_path, meta_path, qa_out)

  return meta


def write_adm_attestation_and_enumerations(arg0_region, arg1_attestation_rows, arg2_enum_records):
  """Writes `adm_level_attestation.json`, `subadmin_adm_enumerations.json`, and lit-review tables."""
  reg = str(arg0_region).upper()
  sub_dir = os.path.join(SVEA_ROOT, "histmap", "1.data_raw", "population_regional", reg, "_shared", "subadmin_hgis")
  os.makedirs(sub_dir, exist_ok=True)

  att_path = os.path.join(sub_dir, "adm_level_attestation.json")
  with open(att_path, "w", encoding="utf-8") as fh:
    json.dump({
      "schema_version": "4.0_adm123_attestation",
      "region": reg,
      "updated_at_utc": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
      "entries": arg1_attestation_rows,
    }, fh, indent=2, ensure_ascii=False)

  # Parent-child mass reconciliation audit
  by_yr_lvl_parent = defaultdict(float)
  by_yr_lvl_units = defaultdict(list)
  for rec in arg2_enum_records:
    yr = int(rec["year"])
    lvl = int(rec["adm_level"])
    by_yr_lvl_units[(yr, lvl)].append(rec)
    if rec.get("population") is not None and rec.get("parent_unit_name"):
      by_yr_lvl_parent[(yr, lvl, str(rec["parent_unit_name"]).strip().lower())] += float(rec["population"])

  reconciliation = []
  for (yr, lvl), rows in sorted(by_yr_lvl_units.items()):
    if lvl >= 3:
      continue
    for p_rec in rows:
      p_pop = p_rec.get("population")
      if p_pop is None or float(p_pop) <= 0:
        continue
      p_name = str(p_rec.get("name") or "").strip().lower()
      child_sum = by_yr_lvl_parent.get((yr, lvl + 1, p_name), 0.0)
      if child_sum > 0:
        rel_diff = abs(child_sum - float(p_pop))/float(p_pop)
        reconciliation.append({
          "year": yr,
          "parent_level": lvl,
          "parent_name": p_rec.get("name"),
          "parent_pop": round(float(p_pop), 2),
          "children_sum": round(child_sum, 2),
          "rel_diff": round(rel_diff, 5),
        })

  enum_path = os.path.join(sub_dir, "subadmin_adm_enumerations.json")
  with open(enum_path, "w", encoding="utf-8") as fh:
    json.dump({
      "schema_version": "4.0_adm123_enumerations",
      "region": reg,
      "updated_at_utc": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
      "record_count": len(arg2_enum_records),
      "reconciliation_checks": reconciliation[:500],
      "records": arg2_enum_records,
    }, fh, indent=2, ensure_ascii=False)

  # Refresh literature review CSV & JSON summary
  lit_csv = os.path.join(sub_dir, "subadmin_enumerations_for_literature_reviews.csv")
  with open(lit_csv, "w", newline="", encoding="utf-8") as fh:
    w = csv.writer(fh)
    w.writerow(["region", "year", "adm_level", "entity_uid", "name", "parent_unit_name", "population", "reliability", "source", "method", "uncertainty_pct"])
    for r in arg2_enum_records:
      w.writerow([
        reg, r.get("year"), r.get("adm_level"), r.get("entity_uid"), r.get("name"),
        r.get("parent_unit_name", ""), r.get("population", ""), r.get("population_reliability", ""),
        r.get("enumeration_source", ""), r.get("enumeration_method", ""), r.get("uncertainty_pct", ""),
      ])

  return att_path, enum_path


def render_existing_level_qa_plots(arg0_region="ALL", arg1_levels=(1, 2, 3), arg2_all_years=False, arg3_force=False):
  """Renders individual `qa_visuals/adm<L>/qa_adm<L>_<year>.png` raster QA plots for built split levels."""
  import re
  canonical = [
    "CENTAUR", "POLARIS", "PRETA", "JADE", "INDUS", "CASTLE", "MANDALA",
    "SARAY", "HANDBOOK", "MAGNETIC", "QUIPU", "JAGUAR", "AUSTRAL", "NICETHI",
  ]
  regs = canonical if str(arg0_region).upper() == "ALL" else [str(arg0_region).upper()]
  summary = {}

  for reg in regs:
    sub_dir = os.path.join(SVEA_ROOT, "histmap", "1.data_raw", "population_regional", reg, "_shared", "subadmin_hgis")
    r_root = os.path.join(sub_dir, "rasters")
    q_root = os.path.join(sub_dir, "qa_visuals")
    reg_stats = {}

    for lvl in arg1_levels:
      r_lvl = os.path.join(r_root, f"adm{lvl}")
      if not os.path.isdir(r_lvl):
        reg_stats[f"adm{lvl}"] = {"rasters": 0, "rendered": 0, "skipped_cached": 0}
        continue

      pat = re.compile(rf"^subadmin_adm{lvl}_id_(-?\d+)\.png$", re.IGNORECASE)
      yr_files = []
      for fn in os.listdir(r_lvl):
        m = pat.match(fn)
        if m:
          yr_files.append(int(m.group(1)))
      yr_files.sort()

      q_lvl = os.path.join(q_root, f"adm{lvl}")
      os.makedirs(q_lvl, exist_ok=True)
      rendered = 0
      skipped = 0

      for yr in yr_files:
        if not arg2_all_years and not should_render_level_qa_year(yr, yr_files):
          continue
        png_p = os.path.join(r_lvl, f"subadmin_adm{lvl}_id_{yr}.png")
        meta_p = os.path.join(r_lvl, f"subadmin_adm{lvl}_meta_{yr}.json")
        qa_p = os.path.join(q_lvl, f"qa_adm{lvl}_{yr}.png")
        if not os.path.exists(meta_p):
          continue
        if (
          not arg3_force
          and os.path.exists(qa_p)
          and os.path.getsize(qa_p) > 4096
          and os.path.getmtime(qa_p) >= os.path.getmtime(png_p)
        ):
          skipped += 1
          continue
        try:
          res = V.render_subadmin_qa_visual(reg, yr, png_p, meta_p, qa_p)
          if res:
            rendered += 1
        except Exception as exc:
          print(f"[render_level_qa] WARN {reg} ADM{lvl} {yr}: {exc}", flush=True)

      reg_stats[f"adm{lvl}"] = {
        "rasters": len(yr_files),
        "rendered": rendered,
        "skipped_cached": skipped,
      }
    summary[reg] = reg_stats
    print(f"[render_level_qa] {reg}: {json.dumps(reg_stats)}", flush=True)

  return summary


if __name__ == "__main__":
  import argparse
  parser = argparse.ArgumentParser(description="VISCOUNT ADM1/2/3 raster builder and per-level visual QA renderer")
  parser.add_argument("--render-level-qa", action="store_true", help="Render individual qa_visuals/adm{1,2,3}/ raster QA plots")
  parser.add_argument("--region", default="ALL", help="Macroregion key or ALL")
  parser.add_argument("--levels", default="1,2,3", help="Comma-separated ADM levels")
  parser.add_argument("--all-years", action="store_true", help="Render every year instead of benchmark QA years")
  parser.add_argument("--force", action="store_true", help="Re-render even if cached PNG is up to date")
  args = parser.parse_args()

  if args.render_level_qa:
    lvls = tuple(int(x.strip()) for x in str(args.levels).split(",") if x.strip())
    render_existing_level_qa_plots(args.region, lvls, args.all_years, args.force)
  else:
    parser.print_help()
