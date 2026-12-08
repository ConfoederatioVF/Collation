"""Vector/plate-guided sub-administrative polygon tracer & rasteriser (Trace v5).

Supports deterministic historical polygon tracing from:
  - warped_plate_seed: Harbinger + iterative VLM marker-controlled segmentation over high-res GCP-warped plates
  - geojson_file: curated academic HGIS vector features
  - lat_parallel_band: historical straight-parallel bands (e.g. 16th-century Brazilian Captaincies)
  - explicit_polygon: permitted ONLY for verified straight survey borders/parallels unless `--allow-manual-polygon` is passed

Never uses Voronoi/KDTree border synthesis or atlas_dejure layers.
"""

import argparse
import json
import math
import os
import re
import subprocess
import sys
import tempfile

import cv2
import numpy as np
from PIL import Image
Image.MAX_IMAGE_PIXELS = None
from scipy import ndimage
from shapely.geometry import GeometryCollection, MultiPolygon, Polygon, box, shape
from shapely.ops import unary_union
from shapely.validation import make_valid
from skimage.segmentation import random_walker, watershed

GRID_W = 4320
GRID_H = 2160
SVEA_ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), "../../../../.."))
TRACE_DIR = os.path.dirname(os.path.abspath(__file__))
if TRACE_DIR not in sys.path:
  sys.path.insert(0, TRACE_DIR)

import trace_segmentation_core as tsc  # noqa: E402
import verify_georef_env as vge  # noqa: E402


def _repair_polygon_geometry(arg0_geom):
  """Repairs self-intersections and strips non-polygonal GeometryCollection artefacts."""
  if arg0_geom is None or arg0_geom.is_empty:
    return None
  g = arg0_geom
  if not g.is_valid:
    g = make_valid(g)
  if isinstance(g, (Polygon, MultiPolygon)):
    return g if not g.is_empty else None
  if isinstance(g, GeometryCollection):
    polys = [m for m in g.geoms if isinstance(m, (Polygon, MultiPolygon)) and not m.is_empty]
    return unary_union(polys) if polys else None
  return None


def _load_domain_land_mask(arg0_svea_root):
  """Loads cached NE 10m 2160x4320 land mask or Hollinger 2026 float32 land area (>0)."""
  npy_p = os.path.join(arg0_svea_root, "histmap/1.data_raw/population_regional/_shared/gis_cache/ne_10m_land_4320x2160.npy")
  if os.path.exists(npy_p):
    return np.load(npy_p).astype(bool)
  hol_p = os.path.join(arg0_svea_root, "histmap/1.data_raw/landuse_Hollinger/landarea/3.rasters/land_area_2026.png")
  if os.path.exists(hol_p):
    raw = np.asarray(Image.open(hol_p).convert("RGBA"), dtype=np.uint8)
    f32 = raw.view(">f4").reshape(raw.shape[:2])
    return np.isfinite(f32) & (f32 > 0.0)
  return np.zeros((GRID_H, GRID_W), dtype=bool)


def _load_project_macro_domain_mask(arg0_svea_root, arg1_region):
  """Loads unioned 2160x4320 domain mask from a macroregion's `*_areal_masks.json5`."""
  reg = str(arg1_region or "").strip().upper()
  reg_dir = os.path.join(arg0_svea_root, "histmap/1.data_raw/population_regional", reg)
  if not os.path.isdir(reg_dir):
    return None
  manifest_path = None
  for scan_d in (os.path.join(reg_dir, "manifests"), reg_dir):
    if not os.path.isdir(scan_d):
      continue
    for fn in sorted(os.listdir(scan_d)):
      if re.search(r"areal_masks.*\.json5?$", fn, re.I):
        manifest_path = os.path.join(scan_d, fn)
        break
    if manifest_path:
      break
  if not manifest_path:
    return None
  with open(manifest_path, "r", encoding="utf-8") as fh:
    raw_txt = fh.read()
  mask_paths = [os.path.join(arg0_svea_root, m) for m in re.findall(r'domain_mask_png["\']?\s*:\s*["\']([^"\']+)["\']', raw_txt)]
  union_dom = None
  for mp in mask_paths:
    if not os.path.exists(mp):
      continue
    arr = np.asarray(Image.open(mp).convert("RGBA"))
    dom = (arr[:, :, 3] > 0) & ((arr[:, :, 0].astype(np.int32) + arr[:, :, 1] + arr[:, :, 2]) > 0)
    union_dom = dom if union_dom is None else (union_dom | dom)
  return union_dom


def lonlat_to_crop_rc(arg0_lon, arg1_lat, arg2_bbox_grid, arg3_scale=1):
  """Maps (lon, lat) into integer (row, col) inside cropped `warped_plate` window at `arg3_scale`x resolution."""
  r0, r1, c0, c1 = [int(v) for v in arg2_bbox_grid]
  scale = max(1, int(arg3_scale))
  lon = float(arg0_lon)
  if c1 > GRID_W and lon < 0.0:
    lon += 360.0
  gx = (lon + 180.0) * (GRID_W * scale / 360.0)
  gy = (90.0 - float(arg1_lat)) * (GRID_H * scale / 180.0)
  lc = min(max(0, int(round(gx)) - c0 * scale), (c1 - c0) * scale - 1)
  lr = min(max(0, int(round(gy)) - r0 * scale), (r1 - r0) * scale - 1)
  return lr, lc


def apply_survey_line_barriers(arg0_elev, arg1_bbox_grid, arg2_survey_lines, arg3_scale=1):
  """Draws high-elevation barriers along canonical survey meridians/parallels before watershed."""
  if not arg2_survey_lines:
    return arg0_elev
  r0, r1, c0, c1 = [int(v) for v in arg1_bbox_grid]
  scale = max(1, int(arg3_scale))
  ch, cw = arg0_elev.shape
  out = arg0_elev.copy()
  barrier_val = float(np.max(out)) * 100.0 + 1e5
  for sl in arg2_survey_lines:
    axis = str(sl.get("axis") or "").strip().lower()
    val = float(sl["value"])
    if axis == "lon":
      gx_c = int(round((val + 180.0) * (GRID_W * scale / 360.0))) - c0 * scale
      if not (0 <= gx_c < cw):
        continue
      lat_rng = sl.get("lat_range") or [-90.0, 90.0]
      la, lb = min(lat_rng), max(lat_rng)
      ra = max(0, min(ch, int(math.floor((90.0 - lb) * (GRID_H * scale / 180.0))) - r0 * scale))
      rb = max(0, min(ch, int(math.ceil((90.0 - la) * (GRID_H * scale / 180.0))) - r0 * scale))
      if rb > ra:
        c_lo = max(0, gx_c - scale)
        c_hi = min(cw, gx_c + scale)
        out[ra:rb, c_lo:c_hi] = barrier_val
    elif axis == "lat":
      gy_r = int(round((90.0 - val) * (GRID_H * scale / 180.0))) - r0 * scale
      if not (0 <= gy_r < ch):
        continue
      lon_rng = sl.get("lon_range") or [-180.0, 180.0]
      lo, hi = min(lon_rng), max(lon_rng)
      ca = max(0, min(cw, int(math.floor((lo + 180.0) * (GRID_W * scale / 360.0))) - c0 * scale))
      cb = max(0, min(cw, int(math.ceil((hi + 180.0) * (GRID_W * scale / 360.0))) - c0 * scale))
      if cb > ca:
        r_lo = max(0, gy_r - scale)
        r_hi = min(ch, gy_r + scale)
        out[r_lo:r_hi, ca:cb] = barrier_val
  return out


def _dominant_nonzero(arg0_arr):
  """Returns most frequent positive integer label in `arg0_arr`, or 0."""
  pos = arg0_arr[arg0_arr > 0]
  if len(pos) == 0:
    return 0
  vals, cnts = np.unique(pos, return_counts=True)
  return int(vals[int(np.argmax(cnts))])


def snap_ws_to_survey_lines(arg0_ws, arg1_land_sub, arg2_bbox_grid, arg3_survey_lines, arg4_scale=1):
  """Snaps residual wobble along declared survey meridians/parallels cleanly within `tol_deg`."""
  if not arg3_survey_lines:
    return arg0_ws
  r0, r1, c0, c1 = [int(v) for v in arg2_bbox_grid]
  scale = max(1, int(arg4_scale))
  ch, cw = arg0_ws.shape
  ws_out = arg0_ws.copy()
  for sl in arg3_survey_lines:
    axis = str(sl.get("axis") or "").strip().lower()
    val = float(sl["value"])
    tol_deg = float(sl.get("tol_deg", 0.45))
    if axis == "lon":
      c_line = int(round((val + 180.0) * (GRID_W * scale / 360.0))) - c0 * scale
      tol_px = max(scale, int(round(tol_deg * (GRID_W * scale / 360.0))))
      if not (1 <= c_line < cw - 1):
        continue
      lat_rng = sl.get("lat_range") or [-90.0, 90.0]
      la, lb = min(lat_rng), max(lat_rng)
      ra = max(0, min(ch, int(math.floor((90.0 - lb) * (GRID_H * scale / 180.0))) - r0 * scale))
      rb = max(0, min(ch, int(math.ceil((90.0 - la) * (GRID_H * scale / 180.0))) - r0 * scale))
      w_out_a = max(0, c_line - tol_px - 4 * scale)
      w_out_b = max(0, c_line - tol_px)
      e_out_a = min(cw, c_line + tol_px)
      e_out_b = min(cw, c_line + tol_px + 4 * scale)
      c_band_a = max(0, c_line - tol_px)
      c_band_b = min(cw, c_line + tol_px)
      for lr in range(ra, rb):
        r_win0 = max(ra, lr - 2 * scale)
        r_win1 = min(rb, lr + 3 * scale)
        w_lbl = _dominant_nonzero(ws_out[r_win0:r_win1, w_out_a:w_out_b])
        e_lbl = _dominant_nonzero(ws_out[r_win0:r_win1, e_out_a:e_out_b])
        if w_lbl > 0 and e_lbl > 0 and w_lbl != e_lbl:
          for lc in range(c_band_a, c_line):
            if arg1_land_sub[lr, lc]:
              ws_out[lr, lc] = w_lbl
          for lc in range(c_line, c_band_b):
            if arg1_land_sub[lr, lc]:
              ws_out[lr, lc] = e_lbl
    elif axis == "lat":
      r_line = int(round((90.0 - val) * (GRID_H * scale / 180.0))) - r0 * scale
      tol_px = max(scale, int(round(tol_deg * (GRID_H * scale / 180.0))))
      if not (1 <= r_line < ch - 1):
        continue
      lon_rng = sl.get("lon_range") or [-180.0, 180.0]
      lo, hi = min(lon_rng), max(lon_rng)
      ca = max(0, min(cw, int(math.floor((lo + 180.0) * (GRID_W * scale / 360.0))) - c0 * scale))
      cb = max(0, min(cw, int(math.ceil((hi + 180.0) * (GRID_W * scale / 360.0))) - c0 * scale))
      n_out_a = max(0, r_line - tol_px - 4 * scale)
      n_out_b = max(0, r_line - tol_px)
      s_out_a = min(ch, r_line + tol_px)
      s_out_b = min(ch, r_line + tol_px + 4 * scale)
      r_band_a = max(0, r_line - tol_px)
      r_band_b = min(ch, r_line + tol_px)
      for lc in range(ca, cb):
        c_win0 = max(ca, lc - 2 * scale)
        c_win1 = min(cb, lc + 3 * scale)
        n_lbl = _dominant_nonzero(ws_out[n_out_a:n_out_b, c_win0:c_win1])
        s_lbl = _dominant_nonzero(ws_out[s_out_a:s_out_b, c_win0:c_win1])
        if n_lbl > 0 and s_lbl > 0 and n_lbl != s_lbl:
          for lr in range(r_band_a, r_line):
            if arg1_land_sub[lr, lc]:
              ws_out[lr, lc] = n_lbl
          for lr in range(r_line, r_band_b):
            if arg1_land_sub[lr, lc]:
              ws_out[lr, lc] = s_lbl
  return ws_out


def snap_polygon_to_survey_lines(arg0_geom, arg1_survey_lines):
  """Snaps vertices near declared canonical survey parallels/meridians cleanly without altering natural curves."""
  if arg0_geom is None or arg0_geom.is_empty or not arg1_survey_lines:
    return arg0_geom
  #Delegate exact boundary-ring snapping safely via coordinate transformation
  def _snap_xy(x, y):
    nx, ny = x, y
    for sl in arg1_survey_lines:
      axis = str(sl.get("axis") or "").strip().lower()
      val = float(sl["value"])
      tol = float(sl.get("tol_deg", 0.30))
      if axis == "lon":
        la, lb = sl.get("lat_range", [-90.0, 90.0])
        if min(la, lb) - 0.1 <= y <= max(la, lb) + 0.1 and abs(x - val) <= tol:
          nx = val
      elif axis == "lat":
        lo, hi = sl.get("lon_range", [-180.0, 180.0])
        if min(lo, hi) - 0.1 <= x <= max(lo, hi) + 0.1 and abs(y - val) <= tol:
          ny = val
    return (nx, ny)

  def _snap_poly(poly):
    ext = [_snap_xy(x, y) for x, y in poly.exterior.coords]
    holes = [[_snap_xy(x, y) for x, y in r.coords] for r in poly.interiors]
    return Polygon(ext, holes)

  if arg0_geom.geom_type == "Polygon":
    return _repair_polygon_geometry(_snap_poly(arg0_geom))
  if arg0_geom.geom_type == "MultiPolygon":
    return _repair_polygon_geometry(MultiPolygon([_snap_poly(p) for p in arg0_geom.geoms]))
  return arg0_geom


def unit_touches_survey_line(arg0_geom, arg1_survey_lines):
  """Returns True if any boundary segment of `arg0_geom` aligns closely with `canonical_survey_lines`."""
  if arg0_geom is None or arg0_geom.is_empty or not arg1_survey_lines:
    return False
  minx, miny, maxx, maxy = arg0_geom.bounds
  for sl in arg1_survey_lines:
    axis = str(sl.get("axis") or "").strip().lower()
    val = float(sl["value"])
    if axis == "lon" and (minx - 0.15) <= val <= (maxx + 0.15):
      return True
    if axis == "lat" and (miny - 0.15) <= val <= (maxy + 0.15):
      return True
  return False


def _mask_to_shapely_polygon(arg0_mask, arg1_bbox_grid, arg2_scale, arg3_simplify_deg=0.0):
  """Vectorises binary HR mask via `cv2.findContours` (`RETR_CCOMP`, lossless `CHAIN_APPROX_NONE`)."""
  #Convert from parameters
  bbox_grid = [int(v) for v in arg1_bbox_grid]
  mask_u8 = (arg0_mask > 0).astype(np.uint8)
  scale = max(1, int(arg2_scale))
  simp_deg = max(0.0, min(0.0008, float(arg3_simplify_deg)))

  if not np.any(mask_u8):
    #Return statement
    return None

  r0, r1, c0, c1 = bbox_grid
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
    #Only top-level outer rings (`parent == -1`)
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
    p = _repair_polygon_geometry(Polygon(ext, holes))
    if p is not None and not p.is_empty:
      polys.append(p)

  if not polys:
    #Return statement
    return None

  merged = _repair_polygon_geometry(unary_union(polys))
  if merged is None or merged.is_empty:
    #Return statement
    return None

  if simp_deg > 0.0:
    merged = _repair_polygon_geometry(merged.simplify(min(0.015, simp_deg), preserve_topology=True))
    if merged is None or merged.is_empty:
      #Return statement
      return None

  #Wrap antimeridian overhang cleanly into [-180, 180]
  if c1 > GRID_W:
    w_box = box(-180.0, -90.0, 180.0, 90.0)
    e_box = box(180.0, -90.0, 540.0, 90.0)
    parts = []
    pw = _repair_polygon_geometry(merged.intersection(w_box))
    pe = _repair_polygon_geometry(merged.intersection(e_box))
    if pw is not None and not pw.is_empty:
      parts.append(pw)
    if pe is not None and not pe.is_empty:
      from shapely.affinity import translate
      parts.append(translate(pe, xoff=-360.0))
    if parts:
      merged = _repair_polygon_geometry(unary_union(parts))

  #Return statement
  return merged


def extract_plate_watershed_polygons(
  arg0_seed_units,
  arg1_warped_png,
  arg2_warped_meta,
  arg3_domain_mask,
  arg4_survey_lines=None,
  arg5_trace_params=None,
):
  """Segments a GCP-warped plate at high-res (`hr_warped_path`) using Harbinger+VLM barriers and GPU 5D kNN repair."""
  #Convert from parameters
  domain_mask = arg3_domain_mask
  params = dict(arg5_trace_params or {})
  seed_units = arg0_seed_units or []
  survey_lines = arg4_survey_lines
  warped_meta_path = arg2_warped_meta
  warped_png = arg1_warped_png

  with open(warped_meta_path, "r", encoding="utf-8-sig") as fh:
    wmeta = json.load(fh)
  r0, r1, c0, c1 = [int(v) for v in wmeta["bbox_grid"]]

  #Prefer high-res warped plate when present
  hr_path = str(wmeta.get("hr_warped_path") or "").strip()
  hr_scale = max(1, int(wmeta.get("hr_scale") or 1))
  if hr_path and os.path.exists(hr_path) and hr_scale >= 1:
    img_path_use = hr_path
    scale = hr_scale
  else:
    img_path_use = warped_png
    scale = 1

  img_rgb = np.array(Image.open(img_path_use).convert("RGB"), dtype=np.uint8)
  ch, cw = img_rgb.shape[:2]
  land_sub = tsc.load_hr_ne_land_mask(SVEA_ROOT, [r0, r1, c0, c1], scale, arg3_domain_mask=domain_mask)
  if land_sub.shape != (ch, cw):
    land_sub = cv2.resize(land_sub.astype(np.uint8), (cw, ch), interpolation=cv2.INTER_NEAREST) > 0

  feats = tsc.extract_plate_features(img_rgb, land_sub, params, arg3_scale=scale, arg4_warped_path=img_path_use)
  elev = feats["barrier_f"].copy()
  if survey_lines:
    elev = apply_survey_line_barriers(elev, [r0, r1, c0, c1], survey_lines, arg3_scale=scale)

  ws_mask = land_sub & feats["active_plate"] & (~feats["box_excl_mask"])
  dom_mask = feats.get("plate_domain_mask")
  if dom_mask is not None and params.get("restrict_to_domain_mask", True):
    dom_dil = cv2.dilate(dom_mask.astype(np.uint8), np.ones((3, 3), dtype=np.uint8), iterations=1) > 0
    ws_mask &= dom_dil

  BLOCKER_ID = 999999
  markers = np.zeros((ch, cw), dtype=np.int32)
  valid_seeds = []
  seed_rad = max(1, int(params.get("seed_radius_px", scale)))
  proto_rad = max(1, int(params.get("seed_proto_radius", max(3, 3 * scale))))
  segmenter = str(params.get("segmenter") or "watershed").strip().lower()
  clean_seed_mask = ws_mask & (~feats["plate_border_edges"]) & (~feats["closed_border_cls"])
  lab_w = feats["lab_w"]
  proto_list = []
  proto_uid_list = []

  for u in seed_units:
    uid = BLOCKER_ID if u.get("background_blocker") else int(u["id"])
    seeds = u.get("seeds")
    if not seeds and "seed_lon" in u and "seed_lat" in u:
      seeds = [[u["seed_lon"], u["seed_lat"]]]
    if not seeds:
      continue
    for slon, slat in seeds:
      lr, lc = lonlat_to_crop_rc(slon, slat, [r0, r1, c0, c1], arg3_scale=scale)
      r_a, r_b = max(0, lr - seed_rad), min(ch, lr + seed_rad + 1)
      c_a, c_b = max(0, lc - seed_rad), min(cw, lc + seed_rad + 1)
      #Skip marker if pixel sits on strong border stroke unless center has no non-border pixel
      if np.any(clean_seed_mask[r_a:r_b, c_a:c_b]):
        markers[r_a:r_b, c_a:c_b] = np.where(clean_seed_mask[r_a:r_b, c_a:c_b], uid, markers[r_a:r_b, c_a:c_b])
      elif np.any(ws_mask[r_a:r_b, c_a:c_b]):
        markers[r_a:r_b, c_a:c_b] = np.where(ws_mask[r_a:r_b, c_a:c_b], uid, markers[r_a:r_b, c_a:c_b])
      else:
        markers[lr, lc] = uid
      if segmenter == "lab_proto_watershed":
        pr_a, pr_b = max(0, lr - proto_rad), min(ch, lr + proto_rad + 1)
        pc_a, pc_b = max(0, lc - proto_rad), min(cw, lc + proto_rad + 1)
        yy, xx = np.ogrid[pr_a:pr_b, pc_a:pc_b]
        disk = ((yy - lr) ** 2 + (xx - lc) ** 2) <= (proto_rad ** 2)
        p_clean = disk & clean_seed_mask[pr_a:pr_b, pc_a:pc_b] & (~feats["text_mask"][pr_a:pr_b, pc_a:pc_b])
        if not np.any(p_clean):
          p_clean = disk & ws_mask[pr_a:pr_b, pc_a:pc_b]
        if np.any(p_clean):
          p_vec = np.median(lab_w[pr_a:pr_b, pc_a:pc_b][p_clean], axis=0).astype(np.float32)
        else:
          p_vec = lab_w[lr, lc].astype(np.float32)
        proto_list.append(p_vec)
        proto_uid_list.append(uid)
    if uid != BLOCKER_ID:
      valid_seeds.append(uid)

  if segmenter == "lab_proto_watershed" and len(proto_list) >= 2 and np.any(ws_mask):
    proto_arr = np.asarray(proto_list, dtype=np.float32)
    proto_uids = np.asarray(proto_uid_list, dtype=np.int32)
    lab_pts = lab_w[ws_mask].astype(np.float32)
    dists = np.linalg.norm(lab_pts[:, None, :] - proto_arr[None, :, :], axis=2)
    j_min = np.argmin(dists, axis=1)
    d_min = dists[np.arange(len(lab_pts)), j_min]
    proto_pair = np.linalg.norm(proto_arr[:, None, :] - proto_arr[None, :, :], axis=2)
    min_sep = float(params.get("proto_min_sep", 5.0))
    valid_other = (proto_uids[:, None] != proto_uids[None, :]) & (proto_pair >= min_sep)
    dists_other = np.where(valid_other[j_min], dists, np.inf)
    d_second = np.min(dists_other, axis=1)
    proto_norm = max(4.0, float(params.get("proto_norm_scale", 18.0)))
    proto_dev = np.clip(d_min / proto_norm, 0.0, 3.0)
    proto_ambig = np.where(
      np.isfinite(d_second),
      1.0 - np.clip((d_second - d_min) / (d_second + d_min + 1e-3), 0.0, 1.0),
      0.0,
    )
    proto_elev = np.zeros((ch, cw), dtype=np.float32)
    proto_elev[ws_mask] = 0.5 * proto_dev + 0.5 * proto_ambig
    proto_w = float(params.get("proto_weight", 1.5))
    ws = watershed(elev + proto_w * proto_elev, markers, mask=ws_mask)
  elif segmenter == "random_walker":
    rw_beta = float(params.get("rw_beta", 120.0))
    rw_mode = str(params.get("rw_mode") or "cg_j").strip().lower()
    rw_tol = float(params.get("rw_tol", 1e-3))
    rw_barr_scale = float(params.get("rw_barrier_scale", 0.35))
    lab_norm = lab_w / 255.0
    barr_feat = np.clip(elev, 0.0, 8.0)[..., None] * rw_barr_scale
    rw_data = np.concatenate([lab_norm, barr_feat], axis=2).astype(np.float32)
    rw_markers = markers.copy()
    rw_markers[~ws_mask] = -1
    ws = random_walker(rw_data, rw_markers, beta=rw_beta, mode=rw_mode, tol=rw_tol, channel_axis=-1)
    ws[ws < 0] = 0
  else:
    ws = watershed(elev, markers, mask=ws_mask)

  #Harbinger GPU 5D (L*w, a, b, y*s, x*s) kNN edge-gap repair along OCR text strokes & border buffers
  k_knn = int(params.get("knn_k", 5))
  knn_sp = float(params.get("knn_spatial_scale", 0.2))
  if k_knn > 0:
    #Mask out explicit thin border ridge briefly to force clean snapping across stroke centerlines
    b_buf = max(0, int(params.get("border_buffer", 1)))
    if b_buf > 0:
      edge_erode = feats["plate_border_edges"] | feats["text_mask"]
      ws_clean_gap = np.where(edge_erode, 0, ws)
    else:
      ws_clean_gap = ws
    ws = tsc.repair_labels_knn_5d(
      feats["denoised_rgb"],
      ws_clean_gap,
      ws_mask,
      arg3_k=k_knn,
      arg4_spatial_scale=knn_sp,
      arg5_l_weight=feats.get("l_weight", 1.0),
      arg6_band_px=feats.get("knn_band_px", 28.0),
    )

  ws[ws == BLOCKER_ID] = 0
  if survey_lines:
    ws = snap_ws_to_survey_lines(ws, land_sub, [r0, r1, c0, c1], survey_lines, arg4_scale=scale)

  #Clean tiny disconnected specks per unit (< min_component_px) and bridge narrow 1x pixels cleanly
  min_comp = max(4, int(params.get("min_component_px", 6 * scale * scale)))
  simp_deg = max(0.0, min(0.0008, float(params.get("simplify_tol_deg", 0.0))))
  geoms = {}
  for uid in valid_seeds:
    u_mask = (ws == uid)
    if not np.any(u_mask):
      continue
    nl, lbl, stats, _ = cv2.connectedComponentsWithStats(u_mask.astype(np.uint8), connectivity=4)
    keep = stats[:, cv2.CC_STAT_AREA] >= min_comp
    keep[0] = False
    if not np.any(keep):
      #Fallback to largest connected component if unit is tiny island
      keep[int(np.argmax(stats[1:, cv2.CC_STAT_AREA])) + 1] = True
    u_clean = keep[lbl]
    merged = _mask_to_shapely_polygon(u_clean, [r0, r1, c0, c1], scale, arg3_simplify_deg=simp_deg)
    if merged is not None and not merged.is_empty:
      geoms[uid] = merged

  #Return statement
  return geoms, ws, img_rgb, land_sub, scale, img_path_use, wmeta


def load_geometry_for_unit(arg0_unit, arg1_geojson_cache, arg2_atlas_defacto_cache):
  """Resolves non-watershed unit geometry (`explicit_polygon`, `geojson_file`, or `lat_parallel_band`)."""
  mode = str(arg0_unit.get("mode") or "explicit_polygon").strip().lower()
  if mode == "explicit_polygon":
    coords = arg0_unit.get("coordinates")
    gtype = str(arg0_unit.get("geometry_type") or ("MultiPolygon" if coords and isinstance(coords[0][0][0], list) else "Polygon"))
    return _repair_polygon_geometry(shape({"type": gtype, "coordinates": coords}))

  if mode == "lat_parallel_band":
    b = box(
      float(arg0_unit["lon_west"]),
      float(arg0_unit["lat_south"]),
      float(arg0_unit["lon_east"]),
      float(arg0_unit["lat_north"]),
    )
    return _repair_polygon_geometry(b)

  if mode == "geojson_file":
    gpath = arg0_unit["geojson_path"]
    if not os.path.isabs(gpath):
      gpath = os.path.join(SVEA_ROOT, gpath)
    if gpath not in arg1_geojson_cache:
      with open(gpath, "r", encoding="utf-8-sig") as fh:
        arg1_geojson_cache[gpath] = json.load(fh)
    gj = arg1_geojson_cache[gpath]
    feats = gj.get("features", [])
    flt = arg0_unit.get("feature_filter") or {}
    fidx = arg0_unit.get("feature_index")
    matched = []
    if fidx is not None and 0 <= int(fidx) < len(feats):
      g = _repair_polygon_geometry(shape(feats[int(fidx)]["geometry"]))
      if g is not None:
        matched.append(g)
    else:
      for ft in feats:
        props = ft.get("properties") or {}
        if all(str(props.get(k, "")).lower() == str(v).lower() for k, v in flt.items()):
          g = _repair_polygon_geometry(shape(ft["geometry"]))
          if g is not None:
            matched.append(g)
    return _repair_polygon_geometry(unary_union(matched)) if matched else None

  return None


def main():
  """CLI entrypoint tracing and rasterising guided specs (HGIS Tier-1, SVG Tier-2, or Harbinger.Segmentation Tier-3)."""
  vge.assert_standardised_runtime()
  parser = argparse.ArgumentParser(description="Guided historical subadmin polygon tracer and rasteriser (Protocol 8.0).")
  parser.add_argument("--region", required=True)
  parser.add_argument("--year", type=int, required=True)
  parser.add_argument("--spec", required=True)
  parser.add_argument("--out-geojson", required=True)
  parser.add_argument("--out-raster", default="")
  parser.add_argument("--out-meta", default="")
  parser.add_argument("--warped-plate", default="")
  parser.add_argument("--warped-meta", default="")
  parser.add_argument("--trace-params", default="", help="Optional VLM-tuned harbinger_params.json / trace_params.json.")
  parser.add_argument("--out-calib", default="", help="Optional 4-panel VLM diagnostic calibration PNG path.")
  parser.add_argument("--out-report", default="", help="Optional symmetric trace QA JSON report path.")
  parser.add_argument("--allow-manual-polygon", action="store_true", default=False, help="Allow explicit_polygon on non-survey units when no watershed segmentation applies.")
  parser.add_argument("--strict", action="store_true", default=False, help="Exit code 2 if symmetric trace QA or anti-decimation fails.")
  args = parser.parse_args()

  with open(args.spec, "r", encoding="utf-8-sig") as fh:
    spec = json.load(fh)

  raw_units = spec.get("units", [])
  modes_present = {str(u.get("mode") or "explicit_polygon").strip().lower() for u in raw_units}
  w_png = args.warped_plate or spec.get("warped_plate", "")
  w_meta = args.warped_meta or spec.get("warped_meta", "")

  #Delegate Tier-2 svg_vector or Tier-3 harbinger_merge specs cleanly to Harbinger.Segmentation / SVG combiner
  if "harbinger_merge" in modes_present or "svg_vector" in modes_present or spec.get("merge_map"):
    import harbinger_segmenter as hseg
    import harbinger_polygon_combiner as hcomb
    import svg_vector_extractor as svgex

    work_dir = os.path.join(os.path.dirname(os.path.abspath(args.out_geojson)), "_harbinger_work")
    os.makedirs(work_dir, exist_ok=True)
    acq_tier = "svg_vector" if ("svg_vector" in modes_present or spec.get("svg_path")) else "raster_traced"
    atomic_npy = str(spec.get("atomic_id_npy") or "").strip()
    if not atomic_npy or not os.path.exists(atomic_npy):
      if acq_tier == "svg_vector":
        svg_p = str(spec.get("svg_path") or "").strip()
        s_res = svgex.extract_and_fuzz_svg(svg_p, w_png, w_meta, args.region, work_dir, arg5_options=spec.get("svg_options") or {})
        atomic_npy = s_res["atomic_id_npy"]
      else:
        hp = {}
        tp_p = args.trace_params or spec.get("harbinger_params") or spec.get("trace_params", "")
        if tp_p and os.path.exists(tp_p):
          with open(tp_p, "r", encoding="utf-8-sig") as fh:
            hp = json.load(fh)
        h_res = hseg.segment_warped_plate(w_png, w_meta, args.region, hp, work_dir)
        atomic_npy = h_res["atomic_id_npy"]

    merge_map_path = str(spec.get("merge_map") or "").strip()
    if not merge_map_path:
      merge_map_path = os.path.join(work_dir, f"unit_merge_map_{args.year}.json")
      with open(merge_map_path, "w", encoding="utf-8") as fh:
        json.dump({
          "absorb_enclosed_specks_px": spec.get("absorb_enclosed_specks_px", 30),
          "allow_peer_domain": spec.get("allow_peer_domain"),
          "canonical_survey_lines": spec.get("canonical_survey_lines") or [],
          "clip_to_domain_mask": spec.get("clip_to_domain_mask", True),
          "has_unadministered_interior": spec.get("has_unadministered_interior", False),
          "simplify_tol_deg": spec.get("simplify_tol_deg", 0.0),
          "sources": spec.get("sources"),
          "unadministered_interior_note": spec.get("unadministered_interior_note"),
          "unassigned_segment_ids": spec.get("unassigned_segment_ids") or [],
          "units": raw_units,
        }, fh, indent=2)

    ov_stem, _ = os.path.splitext(args.out_calib or args.out_geojson)
    rep = hcomb.combine_atomic_polygons(
      atomic_npy, w_png, w_meta, args.region, args.year, merge_map_path,
      arg6_options={
        "acquisition_tier": acq_tier,
        "harbinger_params": args.trace_params or spec.get("harbinger_params") or spec.get("trace_params", ""),
        "out_blind_overlay": f"{ov_stem}_blind_blend.png",
        "out_geojson": args.out_geojson,
        "out_meta": args.out_meta,
        "out_raster": args.out_raster,
        "out_report": args.out_report,
        "out_zoom_crops": f"{ov_stem}_zoom_crops.png",
      },
    )
    print(json.dumps(rep))
    if args.strict and not rep.get("ok", True):
      sys.exit(2)
    return

  trace_params = {}
  tp_path = args.trace_params or spec.get("trace_params", "")
  if tp_path and os.path.exists(tp_path):
    with open(tp_path, "r", encoding="utf-8-sig") as fh:
      trace_params = json.load(fh)

  region = str(args.region).upper()
  land_mask = _load_domain_land_mask(SVEA_ROOT)
  domain_mask = None
  if spec.get("clip_to_domain_mask", True):
    dom_mask = _load_project_macro_domain_mask(SVEA_ROOT, region)
    peer_reg = spec.get("allow_peer_domain")
    if peer_reg:
      peer_mask = _load_project_macro_domain_mask(SVEA_ROOT, peer_reg)
      if peer_mask is not None:
        dom_mask = peer_mask if dom_mask is None else (dom_mask | peer_mask)
    if dom_mask is not None:
      domain_mask = dom_mask
      land_mask = land_mask & dom_mask

  w_png = args.warped_plate or spec.get("warped_plate", "")
  w_meta = args.warped_meta or spec.get("warped_meta", "")
  raw_units = spec.get("units", [])
  survey_lines = spec.get("canonical_survey_lines") or []
  gj_cache = {}
  seed_units = []
  resolved_units = []

  for idx, u in enumerate(raw_units):
    u_copy = dict(u)
    if not u_copy.get("id"):
      u_copy["id"] = idx + 1
    mode = str(u_copy.get("mode") or "explicit_polygon").strip().lower()
    if mode == "warped_plate_seed":
      seed_units.append(u_copy)
      resolved_units.append(u_copy)
    else:
      is_survey_ok = bool(u_copy.get("is_survey_border") or u_copy.get("is_historically_straight_parallel"))
      if mode == "explicit_polygon" and (w_png or w_meta) and not is_survey_ok and not args.allow_manual_polygon:
        print(
          f"[guided_polygon_tracer] REJECTED explicit_polygon for '{u_copy.get('name', u_copy['id'])}' when --warped-plate is supplied; "
          "use mode='warped_plate_seed' + trace_params.json (or pass --allow-manual-polygon for straight/special units).",
          file=sys.stderr,
        )
        sys.exit(2)
      geom = load_geometry_for_unit(u_copy, gj_cache, None)
      if geom is not None:
        if survey_lines:
          geom = snap_polygon_to_survey_lines(geom, survey_lines)
        u_copy["geometry"] = geom
        resolved_units.append(u_copy)

  ws_ctx = None
  if seed_units:
    if not w_png or not w_meta:
      raise RuntimeError("warped_plate_seed units require --warped-plate and --warped-meta")
    ws_geoms, ws_grid, hr_rgb, hr_land, hr_scale, hr_png_used, wmeta = extract_plate_watershed_polygons(
      seed_units, w_png, w_meta, domain_mask, arg4_survey_lines=survey_lines, arg5_trace_params=trace_params
    )
    ws_ctx = (ws_grid, hr_rgb, hr_land, hr_scale, hr_png_used, wmeta)
    for u in resolved_units:
      if u.get("geometry") is None and int(u["id"]) in ws_geoms:
        u["geometry"] = ws_geoms[int(u["id"])]

  final_units = []
  for u in resolved_units:
    g_u = u.get("geometry")
    if g_u is None or g_u.is_empty:
      continue
    c_bounds = u.get("clip_bounds_lonlat")
    if isinstance(c_bounds, (list, tuple)) and len(c_bounds) == 4:
      g_u = _repair_polygon_geometry(g_u.intersection(box(float(c_bounds[0]), float(c_bounds[1]), float(c_bounds[2]), float(c_bounds[3]))))
    if g_u is None or g_u.is_empty:
      continue
    if survey_lines and unit_touches_survey_line(g_u, survey_lines):
      u.setdefault("is_survey_border", True)
      u.setdefault("is_historically_straight_parallel", True)
    u["geometry"] = g_u
    final_units.append(u)

  features = []
  for u in final_units:
    props = {k: v for k, v in u.items() if k not in ("geometry", "coordinates")}
    features.append({
      "type": "Feature",
      "properties": props,
      "geometry": json.loads(json.dumps(u["geometry"].__geo_interface__)),
    })

  os.makedirs(os.path.dirname(os.path.abspath(args.out_geojson)), exist_ok=True)
  with open(args.out_geojson, "w", encoding="utf-8") as fh:
    json.dump({"type": "FeatureCollection", "features": features}, fh)

  #Run high-res symmetric QA + 4-panel VLM diagnostic when requested
  qa_met = None
  if (args.out_calib or args.out_report) and ws_ctx is not None:
    ws_grid, hr_rgb, hr_land, hr_scale, hr_png_used, wmeta = ws_ctx
    qa_met = tsc.evaluate_symmetric_trace_qa(
      hr_rgb,
      ws_grid,
      hr_land,
      final_units,
      arg4_trace_params=trace_params,
      arg5_options={
        "bbox_grid": wmeta["bbox_grid"],
        "geojson_path": args.out_geojson,
        "scale": hr_scale,
        "survey_lines": survey_lines,
        "warped_path": hr_png_used,
      },
    )
    qa_met["trace_params_path"] = os.path.abspath(tp_path) if tp_path else ""
    if args.out_calib:
      tsc.render_four_panel_trace_diagnostic(
        region,
        args.year,
        wmeta.get("plate_id", ""),
        float(wmeta.get("loo_rms_px", 0.0)),
        hr_rgb,
        ws_grid,
        final_units,
        wmeta["bbox_lonlat"],
        qa_met,
        args.out_calib,
      )
      qa_met["calib_png"] = os.path.abspath(args.out_calib)
    if args.out_report:
      rep_save = {
        k: v for k, v in qa_met.items()
        if k not in ("coast_mask_hr", "denoised_rgb", "local_tiles", "missed_plate_mask", "plate_border_edges", "plate_domain_mask", "shifted_trace_mask", "text_mask")
      }
      os.makedirs(os.path.dirname(os.path.abspath(args.out_report)), exist_ok=True)
      with open(args.out_report, "w", encoding="utf-8") as fh:
        json.dump(rep_save, fh, indent=2)

  out_summary = {"feature_count": len(features), "geojson": args.out_geojson, "ok": True if qa_met is None else bool(qa_met.get("ok", True))}
  if qa_met is not None:
    out_summary.update({
      "domain_iou": qa_met.get("domain_iou"),
      "fail_reasons": qa_met.get("fail_reasons", []),
      "heavy_decimation_count": qa_met.get("heavy_decimation_count", 0),
      "hr_scale": qa_met.get("hr_scale", 1),
      "trace_edge_f1_3px": qa_met.get("trace_edge_f1_3px"),
      "trace_edge_median_px": qa_met.get("trace_edge_median_px"),
      "trace_precision_3px": qa_met.get("trace_precision_3px"),
      "trace_recall_3px": qa_met.get("trace_recall_3px"),
      "worst_tile_recall_3px": qa_met.get("worst_tile_recall_3px"),
    })

  if args.out_raster and args.out_meta:
    sources = spec.get("sources") or sorted({str(u.get("source") or "plate_traced") for u in final_units})
    extra_meta = {}
    for k_ex in ("has_unadministered_interior", "unadministered_interior_note", "unadministered_regions"):
      if k_ex in spec:
        extra_meta[k_ex] = spec[k_ex]
    if survey_lines:
      extra_meta["canonical_survey_lines"] = survey_lines
    with tempfile.TemporaryDirectory() as tmpd:
      sl_p = os.path.join(tmpd, "survey_lines.json")
      sr_p = os.path.join(tmpd, "sources.json")
      ex_p = os.path.join(tmpd, "extra_meta.json")
      with open(sl_p, "w", encoding="utf-8") as fh:
        json.dump(survey_lines, fh)
      with open(sr_p, "w", encoding="utf-8") as fh:
        json.dump(sources, fh)
      with open(ex_p, "w", encoding="utf-8") as fh:
        json.dump(extra_meta, fh)
      cmd = [
        "node", os.path.join(TRACE_DIR, "guided_polygon_postproc.js"),
        "--in-geojson", args.out_geojson, "--raster-only",
        "--out-raster", args.out_raster, "--out-meta", args.out_meta,
        "--region", region, "--year", str(args.year),
        "--survey-lines-json", sl_p, "--sources-json", sr_p, "--extra-meta-json", ex_p,
      ]
      res_js = subprocess.run(cmd, capture_output=True, text=True, check=True)
      js_out = json.loads(res_js.stdout.strip().splitlines()[-1])
      out_summary["unit_count"] = js_out.get("unit_count", 0)

  print(json.dumps(out_summary))
  if args.strict and qa_met is not None and not qa_met.get("ok", True):
    sys.exit(2)


if __name__ == "__main__":
  main()
