"""Step 7A: Pre-Rekrige Same-Level Sub-Administrative Vector Overlap Resolver.

Scans every `(region, adm_level, year)` snapshot across all 14 Viscount macroregions,
joins units in `subadmin_adm<L>_meta_<year>.json` to vector timelines in
`histmap/2.data_cleaning/subadmin_Atlas/shards/<REGION>.jsonl`, resolves pairwise
overlaps deterministically via Shapely `STRtree`:
  - Nested independent-city enclaves (>= 80% containment): carved out of enclosing outer unit
  - Boundary slivers / cross-source overlaps (< 80% containment): deterministic tie-break by
    `(source_reliability_rank DESC, vertex_precision DESC, entity_uid ASC)`

Verifies strictly 0 unresolved overlaps (intersection area > 1e-10 deg^2), writes clean
resolved geometries to per-region compressed cache `subadmin_hgis/cache/disjoint_adm<L>_<year>.pkl.gz`,
and emits `subadmin_hgis/subadmin_overlap_audit.json`.
"""

from concurrent.futures import ProcessPoolExecutor, as_completed
import gzip
import json
import os
import pickle
import re
import sys
import time

from shapely import set_precision, wkb
from shapely.geometry import GeometryCollection, MultiPolygon, Polygon, shape
from shapely.strtree import STRtree
from shapely.validation import make_valid

SHARED_DIR = os.path.dirname(os.path.abspath(__file__))
SVEA_ROOT = os.path.abspath(os.path.join(SHARED_DIR, "..", "..", "..", ".."))
ATLAS_DIR = os.path.join(SVEA_ROOT, "histmap", "2.data_cleaning", "subadmin_Atlas")
SHARDS_DIR = os.path.join(ATLAS_DIR, "shards")
if ATLAS_DIR not in sys.path:
  sys.path.insert(0, ATLAS_DIR)

import uf_time

REGIONS = [
  "MAGNETIC", "CENTAUR", "NICETHI", "PRETA", "JADE", "MANDALA", "QUIPU",
  "INDUS", "POLARIS", "HANDBOOK", "JAGUAR", "AUSTRAL", "CASTLE", "SARAY",
]

_UNPARSED = object()

RELIABILITY_RANK = {
  "census_direct": 5,
  "fiscal_enumeration": 4,
  "interpolated_census": 3,
  "scholarly_estimate": 2,
  "attested_hgis": 2,
  "unenumerated": 1,
}

OVERLAP_AREA_EPS = 1e-10


def _repair_polygonal(arg0_geom):
  if arg0_geom is None or arg0_geom.is_empty:
    return None
  g = arg0_geom
  if not g.is_valid:
    try:
      g = make_valid(g)
    except Exception:
      try:
        g = g.buffer(0)
      except Exception:
        return None
  if g.is_empty:
    return None
  if isinstance(g, (Polygon, MultiPolygon)):
    return g
  if isinstance(g, GeometryCollection):
    polys = []
    for sub in g.geoms:
      if isinstance(sub, Polygon) and not sub.is_empty:
        polys.append(sub)
      elif isinstance(sub, MultiPolygon):
        for p in sub.geoms:
          if not p.is_empty:
            polys.append(p)
    if not polys:
      return None
    return polys[0] if len(polys) == 1 else MultiPolygon(polys)
  return None


def _count_vertices(arg0_geom):
  if arg0_geom is None or arg0_geom.is_empty:
    return 0
  if isinstance(arg0_geom, Polygon):
    n = len(arg0_geom.exterior.coords)
    for ring in arg0_geom.interiors:
      n += len(ring.coords)
    return n
  if isinstance(arg0_geom, MultiPolygon):
    return sum(_count_vertices(p) for p in arg0_geom.geoms)
  return 0


def _build_norm_timeline(arg0_timeline):
  """Resolves delta `"SAME"` geometry entries once per timeline into `[(ts_int, box_or_None)]`."""
  tl_sorted = []
  for idx, kf in enumerate(arg0_timeline):
    kf_ts = kf.get("ts")
    if kf_ts is None:
      continue
    tl_sorted.append((int(kf_ts), idx, kf))
  tl_sorted.sort(key=lambda t: (t[0], t[1]))

  out = []
  last_box = None
  last_nm = ""
  for ts_int, _, kf in tl_sorted:
    g_raw = kf.get("geom")
    nm = str(kf.get("name") or "").strip().lower() or last_nm
    if nm:
      last_nm = nm
    if isinstance(g_raw, str) and g_raw.upper() == "SAME":
      box_entry = last_box
    elif isinstance(g_raw, dict):
      box_entry = [g_raw, _UNPARSED, 0]
      last_box = box_entry
    else:
      box_entry = None
      last_box = None
    out.append((ts_int, box_entry, nm))
  return out


def _get_geom_and_verts(arg0_box):
  if arg0_box is None:
    return None, 0
  if arg0_box[1] is _UNPARSED:
    g_raw = arg0_box[0]
    g = _repair_polygonal(shape(g_raw)) if isinstance(g_raw, dict) else None
    v = _count_vertices(g) if g is not None else 0
    arg0_box[1] = g
    arg0_box[2] = v
    arg0_box[0] = None
  return arg0_box[1], arg0_box[2]


def _select_active_box(arg0_norm_timeline, arg1_ts):
  best_box = None
  found_le = False
  for ts_int, box_entry, _ in arg0_norm_timeline:
    if ts_int <= arg1_ts:
      best_box = box_entry
      found_le = True
    else:
      break
  if found_le:
    return best_box
  for _, box_entry, _ in arg0_norm_timeline:
    if box_entry is not None:
      return box_entry
  return None


def _safe_intersection(arg0_ga, arg1_gb):
  if arg0_ga is None or arg1_gb is None or arg0_ga.is_empty or arg1_gb.is_empty:
    return None
  try:
    return arg0_ga.intersection(arg1_gb)
  except Exception:
    try:
      ga = _repair_polygonal(set_precision(arg0_ga, 1e-6))
      gb = _repair_polygonal(set_precision(arg1_gb, 1e-6))
      if ga is None or gb is None:
        return None
      return ga.intersection(gb)
    except Exception:
      return None


def _safe_difference(arg0_ga, arg1_gb):
  if arg0_ga is None or arg0_ga.is_empty:
    return None
  if arg1_gb is None or arg1_gb.is_empty:
    return arg0_ga
  try:
    return _repair_polygonal(arg0_ga.difference(arg1_gb))
  except Exception:
    try:
      ga = _repair_polygonal(set_precision(arg0_ga, 1e-6))
      gb = _repair_polygonal(set_precision(arg1_gb, 1e-6))
      if ga is None or gb is None:
        return ga
      return _repair_polygonal(ga.difference(gb))
    except Exception:
      return arg0_ga


def _resolve_snapshot_pairs(arg0_items):
  """Resolves pairwise overlaps deterministically inside a single (region, level, year) snapshot.
  arg0_items: list of dicts { id, uid_str, reliability_rank, geom, verts }
  """
  n = len(arg0_items)
  if n < 2:
    return arg0_items, 0, 0, 0

  geoms = [it["geom"] for it in arg0_items]
  areas = [float(g.area) for g in geoms]
  verts = [int(it.get("verts") if it.get("verts") is not None else _count_vertices(g)) for it, g in zip(arg0_items, geoms)]

  tree = STRtree(geoms)
  enclave_carves = 0
  sliver_subtractions = 0

  # Find candidate overlapping pairs cleanly across Shapely 2.x / 1.x
  pairs = []
  res = tree.query(geoms, predicate="intersects")
  if hasattr(res, "shape") and len(res.shape) == 2 and res.shape[0] == 2:
    # Shapely 2.x bulk query returns (2, M) indices [src_idx, tree_idx]
    srcs = res[0].tolist()
    dsts = res[1].tolist()
    seen_p = set()
    for a_i, b_i in zip(srcs, dsts):
      if a_i >= b_i:
        continue
      k = (a_i, b_i)
      if k not in seen_p:
        seen_p.add(k)
        pairs.append(k)
  else:
    id_map = {id(g): idx for idx, g in enumerate(geoms)}
    for a_i, ga in enumerate(geoms):
      for cand in tree.query(ga):
        b_i = cand if isinstance(cand, (int,)) else id_map.get(id(cand), -1)
        if b_i > a_i and ga.intersects(geoms[b_i]):
          pairs.append((a_i, b_i))

  # Sort pairs larger-area-first / deterministic so enclave carves happen cleanly
  pairs.sort(key=lambda t: (-min(areas[t[0]], areas[t[1]]), arg0_items[t[0]]["uid_str"], arg0_items[t[1]]["uid_str"]))

  for a_i, b_i in pairs:
    ga = geoms[a_i]
    gb = geoms[b_i]
    if ga is None or gb is None or ga.is_empty or gb.is_empty:
      continue
    inter = _safe_intersection(ga, gb)
    if inter is None or inter.is_empty:
      continue

    inter_area = float(inter.area)
    if inter_area <= OVERLAP_AREA_EPS:
      continue

    min_area = max(1e-12, min(float(ga.area), float(gb.area)))
    containment = inter_area / min_area

    if containment >= 0.80:
      # Enclave carve: smaller unit carves out of surrounding larger enclosing unit
      if float(ga.area) <= float(gb.area):
        inner_idx, outer_idx = a_i, b_i
      else:
        inner_idx, outer_idx = b_i, a_i
      geoms[outer_idx] = _safe_difference(geoms[outer_idx], geoms[inner_idx])
      enclave_carves += 1
    else:
      # Cross-source / boundary sliver: rank (reliability DESC, vertex_precision DESC, entity_uid ASC)
      ka = (arg0_items[a_i]["reliability_rank"], verts[a_i], "" if not arg0_items[a_i]["uid_str"] else arg0_items[a_i]["uid_str"])
      kb = (arg0_items[b_i]["reliability_rank"], verts[b_i], "" if not arg0_items[b_i]["uid_str"] else arg0_items[b_i]["uid_str"])
      # Compare tuple: higher rel, higher verts, lexicographically smaller uid wins
      a_wins = (ka[0], ka[1]) > (kb[0], kb[1]) or ((ka[0], ka[1]) == (kb[0], kb[1]) and ka[2] < kb[2])
      hi_idx, lo_idx = (a_i, b_i) if a_wins else (b_i, a_i)
      geoms[lo_idx] = _safe_difference(geoms[lo_idx], geoms[hi_idx])
      sliver_subtractions += 1

  # Final strict verification pass to guarantee 0 unresolved overlaps > OVERLAP_AREA_EPS
  active_indices = [idx for idx, g in enumerate(geoms) if g is not None and not g.is_empty]
  unresolved = 0
  if len(active_indices) >= 2:
    act_geoms = [geoms[idx] for idx in active_indices]
    tree2 = STRtree(act_geoms)
    res2 = tree2.query(act_geoms, predicate="intersects")
    if hasattr(res2, "shape") and len(res2.shape) == 2 and res2.shape[0] == 2:
      for r_a, r_b in zip(res2[0].tolist(), res2[1].tolist()):
        if r_a >= r_b:
          continue
        ia = active_indices[r_a]
        ib = active_indices[r_b]
        ga, gb = geoms[ia], geoms[ib]
        if ga is None or gb is None:
          continue
        inter2 = _safe_intersection(ga, gb)
        ov_a = float(inter2.area) if inter2 is not None and not inter2.is_empty else 0.0
        if ov_a > OVERLAP_AREA_EPS:
          # Deterministic fallback carve
          if float(ga.area) >= float(gb.area):
            geoms[ia] = _safe_difference(ga, gb)
          else:
            geoms[ib] = _safe_difference(gb, ga)
          ga2, gb2 = geoms[ia], geoms[ib]
          inter3 = _safe_intersection(ga2, gb2)
          if inter3 is not None and not inter3.is_empty and float(inter3.area) > OVERLAP_AREA_EPS:
            unresolved += 1

  for i in range(n):
    arg0_items[i]["geom"] = geoms[i]

  return arg0_items, enclave_carves, sliver_subtractions, unresolved


def process_region(arg0_region):
  reg = arg0_region
  t0 = time.time()
  shard_path = os.path.join(SHARDS_DIR, f"{reg}.jsonl")
  sub_dir = os.path.join(SVEA_ROOT, "histmap", "1.data_raw", "population_regional", reg, "_shared", "subadmin_hgis")
  rasters_dir = os.path.join(sub_dir, "rasters")
  cache_dir = os.path.join(sub_dir, "cache")
  os.makedirs(cache_dir, exist_ok=True)

  audit_path = os.path.join(sub_dir, "subadmin_overlap_audit.json")
  if os.path.exists(audit_path):
    try:
      with open(audit_path, "r", encoding="utf-8") as fh:
        prev_audit = json.load(fh)
      if int(prev_audit.get("unresolved_overlaps", 1)) == 0 and int(prev_audit.get("snapshots_checked", 0)) > 0:
        n_pkls = sum(1 for fn in os.listdir(cache_dir) if fn.endswith(".pkl.gz"))
        if n_pkls >= int(prev_audit.get("snapshots_checked", 0)):
          return prev_audit
    except Exception:
      pass

  uid_timelines = {}
  name_lvl_timelines = {}
  if os.path.exists(shard_path):
    with open(shard_path, "r", encoding="utf-8") as fh:
      for line in fh:
        line = line.strip()
        if not line:
          continue
        rec = json.loads(line)
        uid = str(rec.get("entity_uid") or "")
        tl = rec.get("timeline") or []
        if not tl:
          continue
        norm_tl = _build_norm_timeline(tl)
        if not norm_tl:
          continue
        if uid:
          uid_timelines[uid] = norm_tl
        lvl = int(rec.get("adm_level") or 1)
        seen_names = set()
        for _, _, nm in norm_tl:
          if nm and nm not in seen_names:
            seen_names.add(nm)
            key = (lvl, nm)
            if key not in name_lvl_timelines:
              name_lvl_timelines[key] = norm_tl

  snapshots_checked = 0
  total_units = 0
  matched_units = 0
  total_enclaves = 0
  total_slivers = 0
  total_unresolved = 0
  snapshot_reports = []

  meta_re = re.compile(r"^subadmin_adm([123])_meta_(-?\d+)\.json$")
  for lvl in (3, 2, 1):
    ldir = os.path.join(rasters_dir, f"adm{lvl}")
    if not os.path.isdir(ldir):
      continue
    for fn in sorted(os.listdir(ldir)):
      m = meta_re.match(fn)
      if not m:
        continue
      yr = int(m.group(2))
      ts_yr = int(uf_time.date_to_ts(yr, 7, 1))
      meta_path = os.path.join(ldir, fn)
      with open(meta_path, "r", encoding="utf-8") as fh:
        meta = json.load(fh)
      units = meta.get("units") or []
      if not units:
        continue

      items = []
      for u in units:
        uid_num = int(u.get("id") or u.get("rgb_id") or 0)
        if uid_num <= 0:
          continue
        euid = str(u.get("entity_uid") or "")
        code = str(u.get("code") or "")
        nm = str(u.get("name") or "").strip().lower()
        tl = uid_timelines.get(euid) or uid_timelines.get(code) or name_lvl_timelines.get((lvl, nm))
        total_units += 1
        if tl is None:
          continue
        box_entry = _select_active_box(tl, ts_yr)
        g, v_cnt = _get_geom_and_verts(box_entry)
        if g is None:
          continue
        matched_units += 1
        rel_str = str(u.get("population_reliability") or "scholarly_estimate").lower()
        rel_rank = RELIABILITY_RANK.get(rel_str, 2)
        items.append({
          "id": uid_num,
          "uid_str": euid or code or f"{uid_num}",
          "reliability_rank": rel_rank,
          "geom": g,
          "verts": v_cnt,
        })

      resolved_items, enclaves, slivers, unresolved = _resolve_snapshot_pairs(items)
      snapshots_checked += 1
      total_enclaves += enclaves
      total_slivers += slivers
      total_unresolved += unresolved

      out_dict = {}
      for it in resolved_items:
        g = it["geom"]
        if g is not None and not g.is_empty:
          out_dict[int(it["id"])] = wkb.dumps(g)

      cache_path = os.path.join(cache_dir, f"disjoint_adm{lvl}_{yr}.pkl.gz")
      with gzip.open(cache_path, "wb", compresslevel=1) as fh:
        pickle.dump(out_dict, fh, protocol=pickle.HIGHEST_PROTOCOL)

      if enclaves > 0 or slivers > 0 or unresolved > 0:
        snapshot_reports.append({
          "adm_level": lvl,
          "year": yr,
          "matched_units": len(items),
          "enclave_carves": enclaves,
          "sliver_subtractions": slivers,
          "unresolved_overlaps": unresolved,
        })

  match_pct = (100.0 * matched_units / total_units) if total_units > 0 else 100.0
  audit = {
    "schema_version": "1.0_subadmin_overlap_audit",
    "region": reg,
    "snapshots_checked": snapshots_checked,
    "total_units": total_units,
    "matched_vector_units": matched_units,
    "vector_match_pct": round(match_pct, 2),
    "enclave_carves": total_enclaves,
    "sliver_subtractions": total_slivers,
    "unresolved_overlaps": total_unresolved,
    "elapsed_sec": round(time.time() - t0, 2),
    "nonzero_snapshots": snapshot_reports,
  }
  audit_path = os.path.join(sub_dir, "subadmin_overlap_audit.json")
  with open(audit_path, "w", encoding="utf-8") as fh:
    json.dump(audit, fh, indent=2, ensure_ascii=False)
  return audit


def main():
  t0 = time.time()
  results = []
  with ProcessPoolExecutor(max_workers=8) as ex:
    futs = {ex.submit(process_region, r): r for r in REGIONS}
    for fut in as_completed(futs):
      res = fut.result()
      results.append(res)
      print(
        f"[A_resolve_subadmin_overlaps] {res['region']}: snaps={res['snapshots_checked']}, "
        f"match={res['matched_vector_units']}/{res['total_units']} ({res['vector_match_pct']}%), "
        f"enclaves={res['enclave_carves']}, slivers={res['sliver_subtractions']}, "
        f"unresolved={res['unresolved_overlaps']} ({res['elapsed_sec']}s)",
        flush=True,
      )
  total_unres = sum(r["unresolved_overlaps"] for r in results)
  print(f"[A_resolve_subadmin_overlaps] COMPLETE all 14 regions in {time.time() - t0:.1f}s (total unresolved={total_unres}).")
  if total_unres > 0:
    sys.exit(1)


if __name__ == "__main__":
  main()
