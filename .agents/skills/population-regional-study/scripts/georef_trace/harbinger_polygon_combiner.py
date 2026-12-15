"""Lossless polygon combiner & zoom-crop visual verifier for Harbinger.Segmentation and Tier-2 SVG atomic segments."""

import argparse
import glob
import json
import math
import os
import re
import subprocess
import sys
import tempfile

import cv2
import matplotlib
matplotlib.use("Agg")
import numpy as np
from PIL import Image
Image.MAX_IMAGE_PIXELS = None
from scipy import ndimage
from shapely.geometry import Polygon, box
from shapely.ops import unary_union

GRID_W = 4320
GRID_H = 2160
SOVEREIGN_UMBRELLA_RE = re.compile(
  r"\b(empire|kingdom|caliphate|sultanate|khanate|shogunate|dynasty|confederation|triple alliance|francia|tsardom|republic of)\b",
  re.I,
)
SVEA_ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), "../../../../.."))
TRACE_DIR = os.path.dirname(os.path.abspath(__file__))
if TRACE_DIR not in sys.path:
  sys.path.insert(0, TRACE_DIR)

import trace_segmentation_core as tsc  # noqa: E402
import guided_polygon_tracer as gpt  # noqa: E402
import render_side_by_side_qa as rqa  # noqa: E402
import verify_georef_env as vge  # noqa: E402

_AHIST_RE = re.compile(
  r"\b(unadministered|sertoes\s+interiores|terra\s+das\s+amazonas|wild\s+coast|epi-jomon|ezochi|jurchen\s+frontier|tupi-tapuia\s+frontier|frontier\s+sphere|tribal\s+interior|no\s+man'?s\s+land|terras\s+nao\s+distribuidas|terra\s+incognita)\b",
  re.I,
)


def _is_ahistorical_frontier_unit(arg0_unit):
  """Returns True iff unit is an unadministered frontier placeholder rather than an attested polity."""
  if not isinstance(arg0_unit, dict):
    return False
  if arg0_unit.get("is_unadministered") or arg0_unit.get("is_ahistorical") or arg0_unit.get("is_unadministered_frontier"):
    return True
  if arg0_unit.get("is_recognised_tribal_polity") or arg0_unit.get("is_attested_frontier_province"):
    return False
  return bool(_AHIST_RE.search(str(arg0_unit.get("name") or arg0_unit.get("id") or "")))


def _vectorise_mask_lossless(arg0_mask, arg1_bbox_grid, arg2_scale, arg3_simplify_tol_deg=0.0):
  """Vectorises a native-HR binary mask via `CHAIN_APPROX_NONE` without coarse simplification."""
  #Convert from parameters
  bbox_grid = [int(v) for v in arg1_bbox_grid]
  mask_u8 = (arg0_mask > 0).astype(np.uint8)
  scale = max(1, int(arg2_scale))
  simp_deg = max(0.0, min(0.0008, float(arg3_simplify_tol_deg)))

  #Guard clauses
  if not np.any(mask_u8):
    #Return statement
    return None

  #Function body
  r0, _, c0, c1 = bbox_grid
  dlon_hr = 360.0 / float(GRID_W * scale)
  dlat_hr = 180.0 / float(GRID_H * scale)
  contours, hierarchy = cv2.findContours(mask_u8, cv2.RETR_CCOMP, cv2.CHAIN_APPROX_NONE)
  if not contours or hierarchy is None:
    #Return statement
    return None
  hier = hierarchy[0]

  def _ring_lonlat(arg0_cnt):
    pts = arg0_cnt.reshape(-1, 2)
    if len(pts) < 3:
      return []
    coords = []
    for px, py in pts:
      lon = -180.0 + (c0 * scale + float(px) + 0.5) * dlon_hr
      lat = 90.0 - (r0 * scale + float(py) + 0.5) * dlat_hr
      coords.append((round(lon, 5), round(lat, 5)))
    coords.append(coords[0])
    return coords

  polys = []
  for idx, cnt in enumerate(contours):
    if int(hier[idx][3]) != -1:
      continue
    ext = _ring_lonlat(cnt)
    if len(ext) < 4:
      continue
    holes = []
    child = int(hier[idx][2])
    while child != -1:
      hring = _ring_lonlat(contours[child])
      if len(hring) >= 4:
        holes.append(hring)
      child = int(hier[child][0])
    p = gpt._repair_polygon_geometry(Polygon(ext, holes))
    if p is not None and not p.is_empty:
      polys.append(p)

  if not polys:
    #Return statement
    return None

  merged = gpt._repair_polygon_geometry(unary_union(polys))
  if merged is None or merged.is_empty:
    #Return statement
    return None

  if simp_deg > 0.0:
    merged = gpt._repair_polygon_geometry(merged.simplify(simp_deg, preserve_topology=True))
    if merged is None or merged.is_empty:
      #Return statement
      return None

  if c1 > GRID_W:
    from shapely.affinity import translate
    w_box = box(-180.0, -90.0, 180.0, 90.0)
    e_box = box(180.0, -90.0, 540.0, 90.0)
    parts = []
    pw = gpt._repair_polygon_geometry(merged.intersection(w_box))
    pe = gpt._repair_polygon_geometry(merged.intersection(e_box))
    if pw is not None and not pw.is_empty:
      parts.append(pw)
    if pe is not None and not pe.is_empty:
      parts.append(translate(pe, xoff=-360.0))
    if parts:
      merged = gpt._repair_polygon_geometry(unary_union(parts))

  #Return statement
  return merged


def _heal_enclosed_unit_pinholes(arg0_unit_grid, arg1_land_mask, arg2_max_hole_px=2):
  """Fills tiny 1..max_hole_px enclosed interior holes inside a single unit without altering outer borders."""
  #Convert from parameters
  grid = arg0_unit_grid.copy()
  land_mask = arg1_land_mask > 0
  max_hole = max(1, int(arg2_max_hole_px))

  #Function body
  empty_land = land_mask & (grid == 0)
  if not np.any(empty_land):
    #Return statement
    return grid

  nl, lbl, stats, _ = cv2.connectedComponentsWithStats(empty_land.astype(np.uint8), connectivity=4)
  ch, cw = grid.shape[:2]
  for hi in range(1, nl):
    area = int(stats[hi, cv2.CC_STAT_AREA])
    if area > max_hole * max_hole:
      continue
    x, y, w, h = int(stats[hi, cv2.CC_STAT_LEFT]), int(stats[hi, cv2.CC_STAT_TOP]), int(stats[hi, cv2.CC_STAT_WIDTH]), int(stats[hi, cv2.CC_STAT_HEIGHT])
    ya, yb = max(0, y - 1), min(ch, y + h + 1)
    xa, xb = max(0, x - 1), min(cw, x + w + 1)
    sub_lbl = lbl[ya:yb, xa:xb]
    hm = sub_lbl == hi
    dil = ndimage.binary_dilation(hm, iterations=1) & (~hm)
    nbr_vals = grid[ya:yb, xa:xb][dil]
    pos = nbr_vals[nbr_vals > 0]
    if len(pos) > 0 and len(np.unique(pos)) == 1 and not np.any((~land_mask[ya:yb, xa:xb]) & dil):
      grid[ya:yb, xa:xb][hm] = int(pos[0])

  #Return statement
  return grid


def _absorb_enclosed_speckles(arg0_atomic_id, arg1_unit_grid, arg2_max_speck_px):
  """Absorbs unassigned atomic segments < max_speck_px ONLY when 100% surrounded by a single assigned unit."""
  #Convert from parameters
  atomic_id = arg0_atomic_id
  max_px = int(arg2_max_speck_px)
  unit_grid = arg1_unit_grid.copy()

  #Guard clauses
  if max_px <= 0:
    #Return statement
    return unit_grid

  #Function body
  unassigned_sids = np.unique(atomic_id[unit_grid == 0])
  for sid in unassigned_sids:
    if sid <= 0:
      continue
    m = atomic_id == sid
    if int(np.count_nonzero(m)) >= max_px:
      continue
    ys, xs = np.where(m)
    ya, yb = max(0, int(ys.min()) - 1), min(unit_grid.shape[0], int(ys.max()) + 2)
    xa, xb = max(0, int(xs.min()) - 1), min(unit_grid.shape[1], int(xs.max()) + 2)
    sub_m = m[ya:yb, xa:xb]
    dil = ndimage.binary_dilation(sub_m, iterations=1) & (~sub_m)
    nbrs = unit_grid[ya:yb, xa:xb][dil]
    pos = nbrs[nbrs > 0]
    if len(pos) > 0 and len(np.unique(pos)) == 1 and int(np.count_nonzero(nbrs == 0)) == 0:
      unit_grid[m] = int(pos[0])

  #Return statement
  return unit_grid


def render_zoom_crops(arg0_orig_rgb_u8, arg1_crop_ids, arg2_units, arg3_land_eval, arg4_bbox_lonlat, arg5_out_path, arg6_n_crops=4):
  """Delegates high-DPI side-by-side zoom crop rendering to `render_side_by_side_qa.render_zoom_crops`."""
  return rqa.render_zoom_crops(arg0_orig_rgb_u8, arg1_crop_ids, arg2_units, arg3_land_eval, arg4_bbox_lonlat, arg5_out_path, arg6_n_crops)


def _downsample_hr_to_svea_grid(arg0_hr_ids, arg1_bbox_grid, arg2_scale, arg3_land_1x):
  """Downsamples native HR unit IDs to the 4320x2160 global grid via exact majority pooling per 1x cell."""
  #Convert from parameters
  bbox_grid = [int(v) for v in arg1_bbox_grid]
  hr_ids = arg0_hr_ids
  land_1x = arg3_land_1x > 0
  scale = max(1, int(arg2_scale))

  #Declare local instance variables.
  r0, r1, c0, c1 = bbox_grid
  ch1 = r1 - r0
  cw1 = c1 - c0
  full_grid = np.zeros((GRID_H, GRID_W), dtype=np.int32)

  #Function body
  if scale == 1:
    crop_1x = hr_ids.copy()
  else:
    blocks = hr_ids.reshape(ch1, scale, cw1, scale).transpose(0, 2, 1, 3).reshape(ch1, cw1, scale * scale)
    crop_1x = np.zeros((ch1, cw1), dtype=np.int32)
    has_any = np.any(blocks > 0, axis=2)
    ys, xs = np.where(has_any)
    for ry, cx in zip(ys, xs):
      vals = blocks[ry, cx]
      pos = vals[vals > 0]
      u_v, cnts = np.unique(pos, return_counts=True)
      crop_1x[ry, cx] = int(u_v[int(np.argmax(cnts))])

  cols = np.arange(c0, c1, dtype=np.int32) % GRID_W
  for local_c, global_c in enumerate(cols):
    full_grid[r0:r1, global_c] = crop_1x[:, local_c]
  full_grid[~land_1x] = 0

  #Return statement
  return full_grid, crop_1x


def write_draft_merge_map(arg0_catalog_path, arg1_out_path, arg2_region, arg3_year):
  """Emits an OCR-assisted draft unit_merge_map.json skeleton for iterative VLM curation."""
  with open(arg0_catalog_path, "r", encoding="utf-8-sig") as fh:
    cat = json.load(fh)
  units = []
  for seg in cat.get("segments", []):
    lbls = [x["text"] for x in seg.get("ocr_labels", []) if x.get("text")]
    name = " / ".join(lbls[:2]) if lbls else f"Segment_{seg['segment_id']}"
    units.append({
      "id": int(seg["segment_id"]),
      "name": name,
      "population": None,
      "segment_ids": [int(seg["segment_id"])],
      "source": "harbinger_draft",
    })
  payload = {
    "_policy_reminder": "Preserve EVERY depicted sub-administrative division as its own unit even when population is null; NEVER collapse internal provinces into a single sovereign Empire/Kingdom/Caliphate blob.",
    "absorb_enclosed_specks_px": 30,
    "canonical_survey_lines": [],
    "region": str(arg2_region).upper(),
    "simplify_tol_deg": 0.0,
    "unassigned_segment_ids": [],
    "units": units,
    "year": int(arg3_year),
  }
  os.makedirs(os.path.dirname(os.path.abspath(arg1_out_path)), exist_ok=True)
  with open(arg1_out_path, "w", encoding="utf-8") as fh:
    json.dump(payload, fh, indent=2)
  return os.path.abspath(arg1_out_path)


def _audit_sovereign_collapse(arg0_units, arg1_atomic_id, arg2_land_hr):
  """Flags units that collapse multiple substantial depicted sub-administrative polygons into one sovereign or compound blob."""
  #Convert from parameters
  atomic_id = arg1_atomic_id
  land_hr = arg2_land_hr > 0
  units = arg0_units or []

  #Declare local instance variables.
  area_map = {}
  collapsed = []
  min_sub_12 = 2500
  min_sub_15 = 3000

  #Guard clauses
  if not units or not np.any(land_hr):
    #Return statement
    return collapsed

  #Function body
  vals, cnts = np.unique(atomic_id[land_hr & (atomic_id > 0)], return_counts=True)
  for sv, sc in zip(vals, cnts):
    area_map[int(sv)] = int(sc)
  assigned_ids = {int(sid) for u in units for sid in (u.get("segment_ids") or []) if int(sid) > 0}
  tot_assigned = max(1, sum(area_map.get(sid, 0) for sid in assigned_ids))
  min_sub_12 = max(2500, int(0.012 * tot_assigned))
  min_sub_15 = max(3000, int(0.015 * tot_assigned))

  for u in units:
    if bool(u.get("allow_sovereign_merge", False)) and len(str(u.get("sovereign_merge_justification") or "").strip()) >= 35:
      continue
    name = str(u.get("name") or u.get("id") or "")
    sids = [int(v) for v in (u.get("segment_ids") or []) if int(v) > 0]
    if not sids:
      continue
    sub_12 = [sid for sid in sids if area_map.get(sid, 0) >= min_sub_12]
    sub_15 = [sid for sid in sids if area_map.get(sid, 0) >= min_sub_15]
    clean_name = re.sub(r"\([^)]*\)", "", name).strip()
    compound_parts = [p.strip() for p in re.split(r"\s*(?:,|&|\band\b)\s*", clean_name, flags=re.I) if p.strip()]
    reason = ""
    if SOVEREIGN_UMBRELLA_RE.search(name) and len(sub_12) >= 3:
      reason = "SOVEREIGN_MULTI_PROVINCE_COLLAPSE"
    elif len(compound_parts) >= 3 and len(sub_12) >= 2:
      reason = "COMPOUND_MULTI_UNIT_COLLAPSE"
    elif len(units) <= 8 and len(sub_15) >= 6:
      reason = "SUBADMIN_OVER_MERGE"
    if reason:
      collapsed.append({
        "name": name,
        "reason": reason,
        "segment_count": len(sids),
        "substantial_segment_count": len(sub_12),
      })

  #Return statement
  return collapsed


def _find_pre_merge_overview(arg0_atomic_npy, arg1_merge_map_path):
  """Locates the pre-merge numbered overview PNG next to atomic_id_hr.npy or unit_merge_map.json."""
  #Convert from parameters
  atomic_dir = os.path.dirname(os.path.abspath(arg0_atomic_npy)) if arg0_atomic_npy else ""
  merge_dir = os.path.dirname(os.path.abspath(arg1_merge_map_path)) if arg1_merge_map_path else ""

  #Declare local instance variables.
  cands = []

  #Function body
  for d in [atomic_dir, merge_dir, os.path.join(merge_dir, "seg")]:
    if d and os.path.isdir(d):
      cands.extend(glob.glob(os.path.join(d, "*numbered_overview*.png")))
  if not cands:
    #Return statement
    return ""

  def _iter_key(arg0_path):
    m = re.search(r"iter_(\d+)_", os.path.basename(arg0_path))
    return (int(m.group(1)) if m else 0, os.path.getmtime(arg0_path))

  #Return statement
  return os.path.abspath(max(set(cands), key=_iter_key))


def combine_atomic_polygons(
  arg0_atomic_npy,
  arg1_warped_plate,
  arg2_warped_meta,
  arg3_region,
  arg4_year,
  arg5_merge_map_path,
  arg6_options=None,
):
  """Combines overshattered HR atomic IDs into lossless target administrative polygons & legible blind/zoom overlays."""
  #Convert from parameters
  atomic_npy = str(arg0_atomic_npy)
  merge_map_path = str(arg5_merge_map_path)
  opts = dict(arg6_options or {})
  region = str(arg3_region).upper()
  warped_meta_path = str(arg2_warped_meta)
  warped_plate = str(arg1_warped_plate)
  year = int(arg4_year)

  #Declare local instance variables.
  atomic_id = np.load(atomic_npy).astype(np.int32)
  with open(merge_map_path, "r", encoding="utf-8-sig") as fh:
    mmap = json.load(fh)
  with open(warped_meta_path, "r", encoding="utf-8-sig") as fh:
    wmeta = json.load(fh)

  r0, r1, c0, c1 = [int(v) for v in wmeta["bbox_grid"]]
  bbox_lonlat = wmeta["bbox_lonlat"]
  hr_path = str(wmeta.get("hr_warped_path") or "").strip()
  scale = max(1, int(wmeta.get("hr_scale") or 1))
  img_used = hr_path if (hr_path and os.path.exists(hr_path)) else warped_plate
  hr_rgb = np.array(Image.open(img_used).convert("RGB"), dtype=np.uint8)
  ch, cw = atomic_id.shape[:2]
  if hr_rgb.shape[:2] != (ch, cw):
    hr_rgb = cv2.resize(hr_rgb, (cw, ch), interpolation=cv2.INTER_LINEAR)

  #Function body
  dom_mask = gpt._load_project_macro_domain_mask(SVEA_ROOT, region)
  peer_reg = mmap.get("allow_peer_domain")
  if peer_reg:
    pm = gpt._load_project_macro_domain_mask(SVEA_ROOT, str(peer_reg).upper())
    if pm is not None:
      dom_mask = pm if dom_mask is None else (dom_mask | pm)
  if not mmap.get("clip_to_domain_mask", False):
    dom_mask = None

  land_hr = tsc.load_hr_ne_land_mask(SVEA_ROOT, [r0, r1, c0, c1], scale, arg3_domain_mask=dom_mask)
  if land_hr.shape != (ch, cw):
    land_hr = cv2.resize(land_hr.astype(np.uint8), (cw, ch), interpolation=cv2.INTER_NEAREST) > 0

  unit_grid = np.zeros((ch, cw), dtype=np.int32)
  raw_units = mmap.get("units") or []
  units = []
  for idx, u in enumerate(raw_units):
    u_copy = dict(u)
    if not u_copy.get("id"):
      u_copy["id"] = idx + 1
    uid = int(u_copy["id"])
    sids = [int(v) for v in (u_copy.get("segment_ids") or []) if int(v) > 0]
    if sids:
      m_u = np.isin(atomic_id, sids) & land_hr
      unit_grid[m_u] = uid
    units.append(u_copy)

  unassigned_sids = [int(v) for v in (mmap.get("unassigned_segment_ids") or []) if int(v) > 0]
  if unassigned_sids:
    unit_grid[np.isin(atomic_id, unassigned_sids)] = 0

  absorb_px = int(mmap.get("absorb_enclosed_specks_px", 30))
  unit_grid = _absorb_enclosed_speckles(atomic_id, unit_grid, absorb_px)
  if unassigned_sids:
    unit_grid[np.isin(atomic_id, unassigned_sids)] = 0
  max_pinhole_px = max(2, int(mmap.get("max_enclosed_pinhole_px", 2)))
  unit_grid = _heal_enclosed_unit_pinholes(unit_grid, land_hr, arg2_max_hole_px=max_pinhole_px)

  survey_lines = mmap.get("canonical_survey_lines") or []
  if survey_lines:
    unit_grid = gpt.snap_ws_to_survey_lines(unit_grid, land_hr, [r0, r1, c0, c1], survey_lines, arg4_scale=scale)

  simp_deg = max(0.0, min(0.0008, float(mmap.get("simplify_tol_deg", 0.0))))
  features = []
  final_units = []
  exclave_units = []
  for u in units:
    uid = int(u["id"])
    u_mask = (unit_grid == uid) & land_hr
    if not np.any(u_mask):
      continue
    #Check inland disconnected exclaves (> 1 component separated by other assigned land, ignoring sea islands)
    if not u.get("is_attested_exclave"):
      nl_u, lbl_u, st_u, _ = cv2.connectedComponentsWithStats(u_mask.astype(np.uint8), connectivity=4)
      if nl_u > 2:
        main_idx = 1 + int(np.argmax(st_u[1:, cv2.CC_STAT_AREA]))
        for ci in range(1, nl_u):
          if ci == main_idx:
            continue
          cm = lbl_u == ci
          dil = ndimage.binary_dilation(cm, iterations=1) & (~cm)
          touches_sea = bool(np.any((~land_hr) & dil))
          if not touches_sea and int(st_u[ci, cv2.CC_STAT_AREA]) <= max(16, 4 * scale * scale):
            #Snap tiny unassigned inland speckle to dominant neighbour
            nbr_vals = unit_grid[dil]
            pos = nbr_vals[(nbr_vals > 0) & (nbr_vals != uid)]
            if len(pos) > 0:
              uv, cnts = np.unique(pos, return_counts=True)
              unit_grid[cm] = int(uv[int(np.argmax(cnts))])
              u_mask = (unit_grid == uid) & land_hr
            elif mmap.get("has_unadministered_interior") and int(st_u[ci, cv2.CC_STAT_AREA]) <= max(8, scale):
              unit_grid[cm] = 0
              u_mask = (unit_grid == uid) & land_hr
            else:
              exclave_units.append(str(u.get("name") or uid))
    geom = _vectorise_mask_lossless(u_mask, [r0, r1, c0, c1], scale, arg3_simplify_tol_deg=simp_deg)
    if geom is None or geom.is_empty:
      continue
    if survey_lines:
      geom = gpt.snap_polygon_to_survey_lines(geom, survey_lines)
      if gpt.unit_touches_survey_line(geom, survey_lines):
        u.setdefault("is_survey_border", True)
        u.setdefault("is_historically_straight_parallel", True)
    u["geometry"] = geom
    final_units.append(u)
    props = {k: v for k, v in u.items() if k != "geometry"}
    features.append({
      "geometry": json.loads(json.dumps(geom.__geo_interface__)),
      "properties": props,
      "type": "Feature",
    })

  out_geojson = opts.get("out_geojson")
  if out_geojson:
    os.makedirs(os.path.dirname(os.path.abspath(out_geojson)), exist_ok=True)
    with open(out_geojson, "w", encoding="utf-8") as fh:
      json.dump({"features": features, "type": "FeatureCollection"}, fh)

  blind_abs = None
  if opts.get("out_blind_overlay"):
    blind_abs = rqa.render_blind_blended_overlay(hr_rgb, unit_grid, final_units, land_hr, bbox_lonlat, opts["out_blind_overlay"])

  zoom_abs = None
  if opts.get("out_zoom_crops"):
    zoom_abs = render_zoom_crops(hr_rgb, unit_grid, final_units, land_hr, bbox_lonlat, opts["out_zoom_crops"], arg6_n_crops=int(opts.get("n_zoom_crops", 4)))

  land_1x = gpt._load_domain_land_mask(SVEA_ROOT)
  if dom_mask is not None:
    land_1x = land_1x & dom_mask
  full_1x, crop_1x = _downsample_hr_to_svea_grid(unit_grid, [r0, r1, c0, c1], scale, land_1x)

  out_raster = opts.get("out_raster")
  out_meta = opts.get("out_meta")
  if out_raster and out_meta:
    sources = mmap.get("sources") or sorted({str(u.get("source") or "harbinger_segmentation_cv") for u in final_units})
    extra_meta = {}
    for k_ex in ("has_unadministered_interior", "unadministered_interior_note", "unadministered_regions"):
      if k_ex in mmap:
        extra_meta[k_ex] = mmap[k_ex]
    if survey_lines:
      extra_meta["canonical_survey_lines"] = survey_lines
    serial_units = [{k: v for k, v in u.items() if k != "geometry"} for u in final_units]
    with tempfile.TemporaryDirectory() as tmpd:
      gb_p = os.path.join(tmpd, "grid.bin")
      un_p = os.path.join(tmpd, "units.json")
      sr_p = os.path.join(tmpd, "sources.json")
      ex_p = os.path.join(tmpd, "extra_meta.json")
      with open(gb_p, "wb") as fh:
        fh.write(np.ascontiguousarray(full_1x.astype(np.uint32)).tobytes())
      with open(un_p, "w", encoding="utf-8") as fh:
        json.dump(serial_units, fh)
      with open(sr_p, "w", encoding="utf-8") as fh:
        json.dump(sources, fh)
      with open(ex_p, "w", encoding="utf-8") as fh:
        json.dump(extra_meta, fh)
      subprocess.run([
        "node", os.path.join(TRACE_DIR, "harbinger_polygon_combiner.js"),
        "--grid-bin", gb_p, "--units-json", un_p,
        "--out-raster", out_raster, "--out-meta", out_meta,
        "--region", str(region), "--year", str(year),
        "--sources-json", sr_p, "--extra-meta-json", ex_p,
      ], check=True)

  decim = tsc.measure_polygon_decimation(out_geojson) if out_geojson else {"heavy_decimation_count": 0, "min_verts_per_deg": 99.0, "worst_p75_chord_deg": 0.0, "flagged_units": []}
  ahist_names = [str(u.get("name") or u.get("id")) for u in final_units if _is_ahistorical_frontier_unit(u)]
  collapsed_units = _audit_sovereign_collapse(units, atomic_id, land_hr)
  pre_overview_png = _find_pre_merge_overview(atomic_npy, merge_map_path)
  wobble_px, worst_pair = rqa._compute_survey_wobble(crop_1x, final_units, survey_lines, [r0, r1, c0, c1], (GRID_H, GRID_W))
  land_px = max(1, int(np.count_nonzero(land_hr)))
  unassigned_ratio = round(float(np.count_nonzero(land_hr & (unit_grid == 0))) / float(land_px), 4)
  base_max = max(1, int(r1 - r0), int(c1 - c0))
  cap_max_scale = max(1, 2400//base_max)
  capped_at_2400 = bool(scale >= 2 and scale >= cap_max_scale and base_max*(scale + 1) > 2400)
  native_ratio = float(wmeta.get("native_src_px_per_grid_px") or scale)
  req_native_min = min(4, max(2, int(round(native_ratio)))) if native_ratio >= 1.5 else 1
  all_straight = len(final_units) > 0 and all(bool(u.get("is_survey_border") or u.get("is_historically_straight_parallel")) for u in final_units)
  native_norm = bool(scale >= req_native_min or all_straight or max(ch, cw) >= 2200 or capped_at_2400)

  fail_reasons = []
  if ahist_names:
    fail_reasons.append("AHISTORICAL_FRONTIER_FILL")
  if collapsed_units:
    fail_reasons.append("SUBADMIN_SOVEREIGN_COLLAPSE")
  if wobble_px > 2.0:
    fail_reasons.append("SURVEY_EDGE_WOBBLE")
  if decim["heavy_decimation_count"] > 0:
    fail_reasons.append("HEAVY_POLYGON_DECIMATION")
  if simp_deg > 0.0008:
    fail_reasons.append("SIMPLIFICATION_EXCEEDED")
  if not native_norm:
    fail_reasons.append("NOT_NATIVE_RESOLUTION")
  if exclave_units:
    fail_reasons.append("INLAND_EXCLAVE_DETECTED")

  report = {
    "acquisition_tier": str(opts.get("acquisition_tier") or "raster_traced"),
    "ahistorical_unit_count": len(ahist_names),
    "ahistorical_units": ahist_names,
    "blind_overlay_png": blind_abs,
    "engine": "harbinger_segmentation_cv",
    "exclave_units": exclave_units,
    "fail_reasons": fail_reasons,
    "feature_count": len(features),
    "flagged_decimated_units": decim["flagged_units"],
    "geojson_path": os.path.abspath(out_geojson) if out_geojson else "",
    "harbinger_params_path": os.path.abspath(opts["harbinger_params"]) if opts.get("harbinger_params") else "",
    "heavy_decimation_count": decim["heavy_decimation_count"],
    "hr_scale": scale,
    "inland_exclave_count": len(exclave_units),
    "merge_map_path": os.path.abspath(merge_map_path),
    "min_verts_per_deg": decim["min_verts_per_deg"],
    "native_hr_resolution": [int(cw), int(ch)],
    "native_resolution_normalised": native_norm,
    "native_src_px_per_grid_px": round(native_ratio, 3),
    "ok": len(fail_reasons) == 0,
    "pre_merge_overview_png": pre_overview_png,
    "simplify_tol_deg": simp_deg,
    "sovereign_collapse_count": len(collapsed_units),
    "sovereign_collapse_units": collapsed_units,
    "survey_max_wobble_px": round(float(wobble_px), 3),
    "survey_straight_only": all_straight,
    "survey_worst_pair": worst_pair,
    "unassigned_land_ratio": unassigned_ratio,
    "worst_p75_chord_deg": decim["worst_p75_chord_deg"],
    "zoom_crops_png": zoom_abs,
  }

  if opts.get("out_report"):
    os.makedirs(os.path.dirname(os.path.abspath(opts["out_report"])), exist_ok=True)
    with open(opts["out_report"], "w", encoding="utf-8") as fh:
      json.dump(report, fh, indent=2)

  #Return statement
  return report


def main():
  """CLI entrypoint combining Harbinger/SVG atomic segments losslessly into administrative polygons & plots."""
  vge.assert_standardised_runtime()
  parser = argparse.ArgumentParser(description="Combine overshattered Harbinger/SVG atomic segments into lossless admin masks + blind/zoom overlays.")
  parser.add_argument("--atomic-npy", default="", help="Path to atomic_id_hr.npy.")
  parser.add_argument("--warped-plate", default="")
  parser.add_argument("--warped-meta", default="")
  parser.add_argument("--region", required=True)
  parser.add_argument("--year", type=int, required=True)
  parser.add_argument("--merge-map", default="", help="Path to unit_merge_map.json.")
  parser.add_argument("--out-geojson", default="")
  parser.add_argument("--out-blind-overlay", default="")
  parser.add_argument("--out-zoom-crops", default="")
  parser.add_argument("--out-raster", default="")
  parser.add_argument("--out-meta", default="")
  parser.add_argument("--out-report", default="")
  parser.add_argument("--harbinger-params", default="")
  parser.add_argument("--acquisition-tier", default="raster_traced")
  parser.add_argument("--n-zoom-crops", type=int, default=4)
  parser.add_argument("--suggest-draft", default="", help="Optional path: given --catalog <atomic_catalog.json>, writes draft merge map and exits.")
  parser.add_argument("--catalog", default="", help="Path to atomic_catalog.json for --suggest-draft.")
  args = parser.parse_args()

  if args.suggest_draft:
    if not args.catalog or not os.path.exists(args.catalog):
      raise FileNotFoundError("--suggest-draft requires valid --catalog <atomic_catalog.json>")
    out_p = write_draft_merge_map(args.catalog, args.suggest_draft, args.region, args.year)
    print(json.dumps({"draft_merge_map": out_p, "ok": True}))
    return

  if not args.atomic_npy or not args.warped_plate or not args.warped_meta or not args.merge_map:
    raise RuntimeError("Combining requires --atomic-npy, --warped-plate, --warped-meta, and --merge-map.")

  rep = combine_atomic_polygons(
    args.atomic_npy,
    args.warped_plate,
    args.warped_meta,
    args.region,
    args.year,
    args.merge_map,
    arg6_options={
      "acquisition_tier": args.acquisition_tier,
      "harbinger_params": args.harbinger_params,
      "n_zoom_crops": args.n_zoom_crops,
      "out_blind_overlay": args.out_blind_overlay,
      "out_geojson": args.out_geojson,
      "out_meta": args.out_meta,
      "out_raster": args.out_raster,
      "out_report": args.out_report,
      "out_zoom_crops": args.out_zoom_crops,
    },
  )
  print(json.dumps(rep))
  if not rep.get("ok"):
    sys.exit(2)


if __name__ == "__main__":
  main()
