"""VLM-driven dense binary coastline/river feature matching, localised tile verification,
continuous/discontinuous spatial partitioning, GCP warping, and Jacobian distortion guard.

Workflow:
  1. Scanline-rasterise source plate into binary water / land / river classes via tunable
     `--water-params <json>` (auto-estimated on first pass and saved to `.water_params.json`).
  2. Extract 4-connected neighbouring-pixel coastline (or river) edges.
  3. Match Space-A (plate) dense outer-shell binary edges onto Space-B (NE 10m) using
     vectorised 51D polar occupancy descriptors + bidirectional correspondences +
     RANSAC Affine/Homography -> dense TPS ICP (up to 220 anchors) with Jacobian guards.
  4. Support both explicit `partitions` (`continuous` feathered seams or `discontinuous`
     inset/multi-panel crops) and automatic overlapping continuous partitioning (`--auto-partition`).
  5. Verify alignment globally AND per localised coastal tile (`<= 80 px` tiles). Reject
     any plate failing global or localised tile thresholds (`LOCAL_TILE_MEDIAN_EXCEEDED` /
     `LOCAL_TILE_RECALL_LOW`) and highlight failing tiles on Panel 3 of `calib_*.png`.
"""

import argparse
import json
import math
import os
import re
import sys

import cv2
import matplotlib
matplotlib.use("Agg")
import matplotlib.patches as mpatches
import matplotlib.pyplot as plt
import numpy as np
from PIL import Image
Image.MAX_IMAGE_PIXELS = None
from scipy import ndimage
from scipy.interpolate import RBFInterpolator, RectBivariateSpline
from skimage.morphology import skeletonize

TRACE_DIR = os.path.dirname(os.path.abspath(__file__))
if TRACE_DIR not in sys.path:
  sys.path.insert(0, TRACE_DIR)
import verify_georef_env as vge  # noqa: E402

GRID_W = 4320
GRID_H = 2160
GRATICULE_LABEL_RE = re.compile(r"^(?:grat|grid|sh_\d|\d+[ns][_-]\d+[ew])", re.IGNORECASE)


def detect_antimeridian_crossing(arg0_gcps, arg1_bbox_lonlat=None, arg2_force=False):
  """Returns True if GCPs or bbox span the +/-180 deg antimeridian."""
  if arg2_force:
    return True
  if arg1_bbox_lonlat is not None and len(arg1_bbox_lonlat) >= 4:
    b0, _, b1, _ = [float(v) for v in arg1_bbox_lonlat]
    if b0 > b1 or b1 > 180.0 or b0 < -180.0:
      return True
  if not arg0_gcps:
    return False
  lons_raw = [float(g["lon"]) for g in arg0_gcps]
  if any(x > 180.0 or x < -180.0 for x in lons_raw):
    return True
  lons_norm = [((x + 180.0) % 360.0) - 180.0 for x in lons_raw]
  span_180 = max(lons_norm) - min(lons_norm)
  lons_360 = [x % 360.0 for x in lons_norm]
  span_360 = max(lons_360) - min(lons_360)
  return bool(span_360 + 20.0 < span_180)


def lonlat_to_grid_xy(arg0_lon, arg1_lat, arg2_unwrap=False):
  """Converts (lon, lat) in degrees to floating-point 4320x2160 grid coordinates."""
  lon = float(arg0_lon)
  if arg2_unwrap and lon < 0.0:
    lon += 360.0
  gx = (lon + 180.0) * (GRID_W / 360.0)
  gy = (90.0 - float(arg1_lat)) * (GRID_H / 180.0)
  return gx, gy


def fit_affine_matrix(arg0_from_pts, arg1_to_pts):
  """Fits an OLS 2D affine matrix `from_pts -> to_pts` (`3x2`)."""
  design = np.column_stack([arg0_from_pts, np.ones(len(arg0_from_pts), dtype=np.float64)])
  coeffs, _, _, _ = np.linalg.lstsq(design, arg1_to_pts, rcond=None)
  return coeffs


def fit_and_predict_points(arg0_src_pts, arg1_dst_pts, arg2_query_dst, arg3_method="tps", arg4_smoothing=0.5):
  """Fits dst->src warp (`affine`, `tps`, or `homography`) and maps `arg2_query_dst` to src px."""
  if arg3_method == "affine":
    coeffs = fit_affine_matrix(arg1_dst_pts, arg0_src_pts)
    q_design = np.column_stack([arg2_query_dst, np.ones(len(arg2_query_dst), dtype=np.float64)])
    return q_design @ coeffs
  if arg3_method == "homography":
    mat, _ = cv2.findHomography(arg1_dst_pts.astype(np.float32), arg0_src_pts.astype(np.float32), 0)
    if mat is None:
      raise RuntimeError("cv2.findHomography failed")
    pts = arg2_query_dst.reshape(-1, 1, 2).astype(np.float32)
    return cv2.perspectiveTransform(pts, mat).reshape(-1, 2)
  rbf = RBFInterpolator(arg1_dst_pts, arg0_src_pts, kernel="thin_plate_spline", smoothing=float(arg4_smoothing))
  return rbf(arg2_query_dst)


def fit_forward_src_to_dst(arg0_src_pts, arg1_dst_pts, arg2_query_src, arg3_method="tps", arg4_smoothing=0.5):
  """Fits src->dst mapping to measure LOO validation error directly in SVEA grid px."""
  if arg3_method == "affine":
    coeffs = fit_affine_matrix(arg0_src_pts, arg1_dst_pts)
    q_design = np.column_stack([arg2_query_src, np.ones(len(arg2_query_src), dtype=np.float64)])
    return q_design @ coeffs
  if arg3_method == "homography":
    mat, _ = cv2.findHomography(arg0_src_pts.astype(np.float32), arg1_dst_pts.astype(np.float32), 0)
    if mat is None:
      raise RuntimeError("cv2.findHomography failed")
    pts = arg2_query_src.reshape(-1, 1, 2).astype(np.float32)
    return cv2.perspectiveTransform(pts, mat).reshape(-1, 2)
  rbf = RBFInterpolator(arg0_src_pts, arg1_dst_pts, kernel="thin_plate_spline", smoothing=float(arg4_smoothing))
  return rbf(arg2_query_src)


def predict_from_transform(arg0_state, arg1_query_dst):
  """Maps `arg1_query_dst` (`Nx2` SVEA grid px) -> source image px using transform state."""
  kind = arg0_state["kind"]
  if kind == "affine_mat":
    q_design = np.column_stack([arg1_query_dst, np.ones(len(arg1_query_dst), dtype=np.float64)])
    return q_design @ arg0_state["mat"]
  if kind == "homography_mat":
    pts = arg1_query_dst.reshape(-1, 1, 2).astype(np.float32)
    return cv2.perspectiveTransform(pts, arg0_state["mat"]).reshape(-1, 2)
  if kind == "rbf_tps":
    return arg0_state["rbf_dst_to_src"](arg1_query_dst)
  if kind == "mls_affine_map":
    mx = arg0_state.get("map_x")
    my = arg0_state.get("map_y")
    bg = arg0_state.get("bbox_grid")
    if mx is not None and my is not None and bg is not None and len(arg1_query_dst) > 0:
      r0, r1, c0, c1 = [float(v) for v in bg]
      if (
        float(arg1_query_dst[:, 0].min()) >= c0
        and float(arg1_query_dst[:, 0].max()) < c1
        and float(arg1_query_dst[:, 1].min()) >= r0
        and float(arg1_query_dst[:, 1].max()) < r1
      ):
        lx = (arg1_query_dst[:, 0] - c0 - 0.5).astype(np.float32).reshape(-1, 1)
        ly = (arg1_query_dst[:, 1] - r0 - 0.5).astype(np.float32).reshape(-1, 1)
        sx = cv2.remap(mx.astype(np.float32), lx, ly, cv2.INTER_LINEAR, borderMode=cv2.BORDER_REPLICATE).reshape(-1)
        sy = cv2.remap(my.astype(np.float32), lx, ly, cv2.INTER_LINEAR, borderMode=cv2.BORDER_REPLICATE).reshape(-1)
        return np.column_stack([sx, sy]).astype(np.float64)
    return fit_and_predict_points(
      arg0_state["anchor_src"],
      arg0_state["anchor_dst"],
      arg1_query_dst,
      arg0_state.get("anchor_method", "tps"),
      arg0_state.get("smoothing", 0.5),
    )
  return fit_and_predict_points(
    arg0_state.get("src_pts", arg0_state.get("anchor_src")),
    arg0_state.get("dst_pts", arg0_state.get("anchor_dst")),
    arg1_query_dst,
    arg0_state.get("method", arg0_state.get("anchor_method", "tps")),
    arg0_state.get("smoothing", 0.5),
  )


def compute_loo_errors_pts(arg0_src_pts, arg1_dst_pts, arg2_labels=None, arg3_method="tps", arg4_smoothing=0.5):
  """Computes exact Leave-One-Out RMS error and in-sample RMS error on matched `(src, dst)` arrays."""
  n_pts = len(arg0_src_pts)
  #Cap dense anchor LOO evaluation at <= 60 strided anchors to keep validation millisecond-fast
  if n_pts > 60:
    idx_s = np.linspace(0, n_pts - 1, 60, dtype=np.int32)
    src_e = arg0_src_pts[idx_s]
    dst_e = arg1_dst_pts[idx_s]
    lbl_e = [arg2_labels[i] for i in idx_s] if arg2_labels is not None else None
  else:
    src_e, dst_e, lbl_e = arg0_src_pts, arg1_dst_pts, arg2_labels

  ne = len(src_e)
  per_gcp = []
  sq_errs = []
  for i in range(ne):
    keep = [k for k in range(ne) if k != i]
    pred_xy = fit_forward_src_to_dst(src_e[keep], dst_e[keep], src_e[i:i + 1], arg3_method, arg4_smoothing)[0]
    err_px = float(math.hypot(pred_xy[0] - dst_e[i, 0], pred_xy[1] - dst_e[i, 1]))
    sq_errs.append(err_px * err_px)
    lon = -180.0 + float(dst_e[i, 0]) * (360.0 / GRID_W)
    if lon > 180.0:
      lon -= 360.0
    lat = 90.0 - float(dst_e[i, 1]) * (180.0 / GRID_H)
    lbl = str(lbl_e[i]) if lbl_e is not None else f"anchor_{i + 1}"
    per_gcp.append({
      "err_px": round(err_px, 3),
      "img_x": round(float(src_e[i, 0]), 2),
      "img_y": round(float(src_e[i, 1]), 2),
      "label": lbl,
      "lat": round(lat, 5),
      "lon": round(lon, 5),
    })

  in_preds = fit_forward_src_to_dst(src_e, dst_e, src_e, arg3_method, arg4_smoothing)
  in_sq = [
    float((in_preds[i, 0] - dst_e[i, 0]) ** 2 + (in_preds[i, 1] - dst_e[i, 1]) ** 2)
    for i in range(ne)
  ]
  in_sample_rms_px = float(math.sqrt(sum(in_sq) / max(1, len(in_sq))))
  rms_px = float(math.sqrt(sum(sq_errs) / max(1, len(sq_errs))))
  worst = max(per_gcp, key=lambda r: r["err_px"]) if per_gcp else None
  return rms_px, in_sample_rms_px, per_gcp, worst


def compute_loo_errors(arg0_gcps, arg1_method="tps", arg2_smoothing=0.5, arg3_unwrap=False):
  """Computes exact Leave-One-Out RMS error and in-sample RMS error from GCP dicts."""
  src_pts = np.array([[float(g["img_x"]), float(g["img_y"])] for g in arg0_gcps], dtype=np.float64)
  dst_pts = np.array([lonlat_to_grid_xy(g["lon"], g["lat"], arg3_unwrap) for g in arg0_gcps], dtype=np.float64)
  labels = [str(g.get("label") or f"gcp_{i + 1}") for i, g in enumerate(arg0_gcps)]
  return compute_loo_errors_pts(src_pts, dst_pts, labels, arg1_method, arg2_smoothing)


def init_transform_from_gcps(arg0_gcps, arg1_method_req="auto", arg2_unwrap=False):
  """Evaluates `affine`/`homography`/`tps` LOO RMS and returns initial state + GCP report."""
  per_method_loo = {}
  n_g = len(arg0_gcps)
  if arg1_method_req == "auto":
    if n_g < 6:
      cands = ("affine",)
    elif n_g < 8:
      cands = ("affine", "homography")
    else:
      cands = ("affine", "homography", "tps")
    best_eval_init = None
    for cand in cands:
      try:
        cand_rms, cand_in, cand_per, cand_worst = compute_loo_errors(arg0_gcps, cand, arg3_unwrap=arg2_unwrap)
        per_method_loo[cand] = round(cand_rms, 4)
        if best_eval_init is None or cand_rms < best_eval_init[1]:
          best_eval_init = (cand, cand_rms, cand_in, cand_per, cand_worst)
      except Exception:
        per_method_loo[cand] = None
    if best_eval_init is None:
      raise RuntimeError("All candidate georef transform methods failed")
    init_method, rms_px, in_sample_rms_px, per_gcp, worst = best_eval_init
  else:
    init_method = "affine" if (n_g < 6 and arg1_method_req in ("tps", "homography")) else arg1_method_req
    rms_px, in_sample_rms_px, per_gcp, worst = compute_loo_errors(arg0_gcps, init_method, arg3_unwrap=arg2_unwrap)
    per_method_loo[init_method] = round(rms_px, 4)

  src_pts = np.array([[float(g["img_x"]), float(g["img_y"])] for g in arg0_gcps], dtype=np.float64)
  dst_pts = np.array([lonlat_to_grid_xy(g["lon"], g["lat"], arg2_unwrap) for g in arg0_gcps], dtype=np.float64)
  init_state = {"dst_pts": dst_pts, "kind": "fit_points", "method": init_method, "smoothing": 0.5, "src_pts": src_pts}
  return init_state, src_pts, dst_pts, init_method, rms_px, in_sample_rms_px, per_gcp, worst, per_method_loo


def load_ne_land_sub(arg0_svea_root, arg1_r0, arg2_r1, arg3_c0, arg4_c1, arg5_unwrap=False):
  """Loads cropped NE 10m boolean land mask (wrapping mod GRID_W across antimeridian), coast & rivers."""
  ch = arg2_r1 - arg1_r0
  cw = arg4_c1 - arg3_c0
  ne_land_sub = np.zeros((ch, cw), dtype=bool)
  coast_mask = np.zeros((ch, cw), dtype=bool)
  land_npy = os.path.join(
    arg0_svea_root,
    "histmap/1.data_raw/population_regional/_shared/_gis_cache/ne_10m_land_4320x2160.npy",
  )
  if os.path.exists(land_npy):
    land = np.load(land_npy)
    if arg4_c1 > GRID_W:
      cols = np.arange(arg3_c0, arg4_c1, dtype=np.int32) % GRID_W
      sub = land[arg1_r0:arg2_r1][:, cols].astype(bool)
    else:
      sub = land[arg1_r0:arg2_r1, arg3_c0:arg4_c1].astype(bool)
    if sub.shape == (ch, cw):
      if int(np.count_nonzero(sub)) >= 15000:
        n_cc, lbl_cc, stats_cc, _ = cv2.connectedComponentsWithStats(sub.astype(np.uint8), connectivity=8)
        sub_filt = np.zeros_like(sub)
        for cid in range(1, n_cc):
          if int(stats_cc[cid, cv2.CC_STAT_AREA]) >= 25:
            sub_filt[lbl_cc == cid] = True
        sub = sub_filt
      ne_land_sub = sub
      edge_h = sub[:, :-1] != sub[:, 1:]
      edge_v = sub[:-1, :] != sub[1:, :]
      coast_mask[:, :-1] |= edge_h
      coast_mask[:-1, :] |= edge_v

  river_segments = []
  riv_path = os.path.join(
    arg0_svea_root,
    "histmap/1.data_raw/population_regional/_shared/_gis_cache/ne_10m_rivers_lake_centerlines.geojson",
  )
  if os.path.exists(riv_path):
    lon_min = -180.0 + arg3_c0 * (360.0 / GRID_W)
    lon_max = -180.0 + arg4_c1 * (360.0 / GRID_W)
    lat_max = 90.0 - arg1_r0 * (180.0 / GRID_H)
    lat_min = 90.0 - arg2_r1 * (180.0 / GRID_H)
    unwrap_riv = bool(arg5_unwrap or arg4_c1 > GRID_W)
    with open(riv_path, "r", encoding="utf-8") as fh:
      gj = json.load(fh)

    def _collect_line(arg0_coords):
      if not arg0_coords or len(arg0_coords) < 2:
        return
      xs, ys = [], []
      any_in = False
      for lon, lat in arg0_coords:
        lon_u = (lon + 360.0) if (unwrap_riv and lon < 0.0) else lon
        if lon_min <= lon_u <= lon_max and lat_min <= lat <= lat_max:
          any_in = True
        gx, gy = lonlat_to_grid_xy(lon, lat, unwrap_riv)
        px = gx - arg3_c0 - 0.5
        py = gy - arg1_r0 - 0.5
        if xs and abs(px - xs[-1]) > (GRID_W * 0.4):
          if any_in and len(xs) >= 2:
            river_segments.append((xs, ys))
          xs, ys = [px], [py]
          any_in = (lon_min <= lon_u <= lon_max and lat_min <= lat <= lat_max)
          continue
        xs.append(px)
        ys.append(py)
      if any_in and len(xs) >= 2:
        river_segments.append((xs, ys))

    for feat in gj.get("features", []):
      geom = feat.get("geometry") or {}
      gtype = geom.get("type")
      coords = geom.get("coordinates") or []
      if gtype == "LineString":
        _collect_line(coords)
      elif gtype == "MultiLineString":
        for line in coords:
          _collect_line(line)

  return ne_land_sub, coast_mask, river_segments


def estimate_default_water_params(arg0_img_rgb, arg1_init_state, arg2_query_dst, arg3_r0, arg4_r1, arg5_c0, arg6_c1, arg7_ne_land):
  """Auto-estimates multi-class ocean/river/morphology `water_params` from source plate & init warp."""
  src_h, src_w = arg0_img_rgb.shape[:2]
  ch = arg4_r1 - arg3_r0
  cw = arg6_c1 - arg5_c0

  mapped = predict_from_transform(arg1_init_state, arg2_query_dst)
  mx = mapped[:, 0].reshape((ch, cw))
  my = mapped[:, 1].reshape((ch, cw))
  valid = (mx >= 4.0) & (mx <= src_w - 5.0) & (my >= 4.0) & (my <= src_h - 5.0)

  has_sea = np.count_nonzero(valid & (~arg7_ne_land)) >= 80
  has_land = np.count_nonzero(valid & arg7_ne_land) >= 80
  if not has_sea:
    return {
      "border_connected_only": False,
      "exclude_boxes_px": [],
      "mode": "inland_river",
      "morphology": {"close_px": 2, "min_land_area_px": 80, "min_water_area_px": 30, "open_px": 1},
      "ocean_classes": [],
      "river_lake_classes": [
        {"hsv_max": [140, 255, 255], "hsv_min": [82, 35, 65], "min_component_len_px": 18, "stroke_width_max_px": 6}
      ],
      "seed_points_px": [],
    }

  dist_from_land = ndimage.distance_transform_edt(~arg7_ne_land)
  dist_from_sea = ndimage.distance_transform_edt(arg7_ne_land)
  deep_ocean = valid & (~arg7_ne_land) & (dist_from_land > 8.0)
  if np.count_nonzero(deep_ocean) < 40:
    deep_ocean = valid & (~arg7_ne_land) & (dist_from_land > 2.0)
  if np.count_nonzero(deep_ocean) < 20:
    deep_ocean = valid & (~arg7_ne_land)

  deep_land = valid & arg7_ne_land & (dist_from_sea > 8.0)
  if np.count_nonzero(deep_land) < 40 and has_land:
    deep_land = valid & arg7_ne_land & (dist_from_sea > 2.0)

  sea_sx = np.clip(np.round(mx[deep_ocean]).astype(np.int32), 0, src_w - 1)
  sea_sy = np.clip(np.round(my[deep_ocean]).astype(np.int32), 0, src_h - 1)
  sea_rgb = arg0_img_rgb[sea_sy, sea_sx]

  gray = cv2.cvtColor(arg0_img_rgb, cv2.COLOR_RGB2GRAY).astype(np.float32)
  gx_g = cv2.Sobel(gray, cv2.CV_32F, 1, 0, ksize=3)
  gy_g = cv2.Sobel(gray, cv2.CV_32F, 0, 1, ksize=3)
  t_raw = ndimage.gaussian_filter(np.hypot(gx_g, gy_g), sigma=2.5)
  p92 = max(1e-3, float(np.percentile(t_raw, 92)))
  t_norm = np.clip(t_raw / p92, 0.0, 1.0)

  sea_hsv = cv2.cvtColor(sea_rgb.reshape(-1, 1, 3), cv2.COLOR_RGB2HSV).reshape(-1, 3)
  sea_lab = cv2.cvtColor(sea_rgb.reshape(-1, 1, 3), cv2.COLOR_RGB2LAB).reshape(-1, 3)
  med_sat = float(np.median(sea_hsv[:, 1]))
  med_val = float(np.median(sea_hsv[:, 2]))
  sea_t = float(np.median(t_norm[sea_sy, sea_sx]))

  land_t = sea_t
  if np.count_nonzero(deep_land) >= 30:
    land_sx = np.clip(np.round(mx[deep_land]).astype(np.int32), 0, src_w - 1)
    land_sy = np.clip(np.round(my[deep_land]).astype(np.int32), 0, src_h - 1)
    land_t = float(np.median(t_norm[land_sy, land_sx]))
    land_lab = cv2.cvtColor(arg0_img_rgb[land_sy, land_sx].reshape(-1, 1, 3), cv2.COLOR_RGB2LAB).reshape(-1, 3)
    sep_lab = float(np.linalg.norm(np.median(land_lab, axis=0) - np.median(sea_lab, axis=0)))
  else:
    sep_lab = 20.0

  touches_border = bool(np.any((sea_sx < 24) | (sea_sx > src_w - 25) | (sea_sy < 24) | (sea_sy > src_h - 25)))
  idx_sel = np.linspace(0, len(sea_sx) - 1, min(6, len(sea_sx)), dtype=np.int32)
  seeds = [[int(sea_sx[i]), int(sea_sy[i])] for i in idx_sel]

  if med_sat < 42.0 and med_val > 185.0 and sep_lab < 14.0 and land_t > max(0.06, sea_t * 1.4):
    ocean_rule = {
      "max_saturation": 55,
      "max_texture_ink": round(min(0.45, max(0.16, 0.55 * (sea_t + land_t))), 3),
      "min_brightness": int(max(160, min(215, float(np.percentile(sea_hsv[:, 2], 12)) - 15))),
    }
  elif med_sat < 35.0 and med_val > 225.0:
    lab_m = [round(float(x), 1) for x in np.median(sea_lab, axis=0)]
    ocean_rule = {
      "lab_center": lab_m,
      "lab_tol": 14.0,
      "max_saturation": 40,
      "max_texture_ink": 0.30,
      "min_brightness": 215,
    }
  else:
    lab_m = [round(float(x), 1) for x in np.median(sea_lab, axis=0)]
    lab_dists = np.linalg.norm(sea_lab.astype(np.float32) - np.array(lab_m, dtype=np.float32), axis=1)
    tol = round(max(12.0, min(32.0, float(np.percentile(lab_dists, 88)) * 1.45)), 1)
    h_p10, h_p90 = np.percentile(sea_hsv[:, 0], [8, 92])
    s_p10 = float(np.percentile(sea_hsv[:, 1], 5))
    v_p10 = float(np.percentile(sea_hsv[:, 2], 5))
    ocean_rule = {
      "hsv_max": [int(min(179, h_p90 + 14)), 255, 255],
      "hsv_min": [int(max(0, h_p10 - 14)), int(max(0, s_p10 - 20)), int(max(60, v_p10 - 30))],
      "lab_center": lab_m,
      "lab_tol": tol,
    }

  min_scale_dim = max(src_h, src_w)
  area_unit = max(1, int(round((min_scale_dim / 1000.0) ** 2)))
  return {
    "border_connected_only": touches_border,
    "exclude_boxes_px": [],
    "mode": "coastal",
    "morphology": {
      "close_px": 3,
      "min_land_area_px": min(300, 140 * area_unit),
      "min_water_area_px": 250 * area_unit,
      "open_px": 2,
    },
    "ocean_classes": [ocean_rule],
    "river_lake_classes": [],
    "seed_points_px": seeds,
  }


def evaluate_color_rule(arg0_rgb, arg1_hsv, arg2_lab, arg3_t_ink, arg4_rule):
  """Evaluates a single dictionary rule (`AND` over present keys) returning boolean `(H, W)`."""
  h, w = arg0_rgb.shape[:2]
  m = np.ones((h, w), dtype=bool)
  if "rgb_min" in arg4_rule and "rgb_max" in arg4_rule:
    rlo = np.array(arg4_rule["rgb_min"], dtype=np.uint8)
    rhi = np.array(arg4_rule["rgb_max"], dtype=np.uint8)
    m &= cv2.inRange(arg0_rgb, rlo, rhi) > 0
  if "hsv_min" in arg4_rule and "hsv_max" in arg4_rule:
    hlo = list(arg4_rule["hsv_min"])
    hhi = list(arg4_rule["hsv_max"])
    if hhi[0] > 180 or hlo[0] > 180:
      hlo[0] = int(round(hlo[0] * 0.5))
      hhi[0] = int(round(hhi[0] * 0.5))
    m &= cv2.inRange(arg1_hsv, np.array(hlo, dtype=np.uint8), np.array(hhi, dtype=np.uint8)) > 0
  if "lab_center" in arg4_rule and "lab_tol" in arg4_rule:
    ctr = np.array(arg4_rule["lab_center"], dtype=np.float32).reshape(1, 1, 3)
    tol = float(arg4_rule["lab_tol"])
    m &= np.linalg.norm(arg2_lab.astype(np.float32) - ctr, axis=2) <= tol
  if "min_brightness" in arg4_rule:
    m &= arg1_hsv[:, :, 2] >= int(arg4_rule["min_brightness"])
  if "max_brightness" in arg4_rule:
    m &= arg1_hsv[:, :, 2] <= int(arg4_rule["max_brightness"])
  if "min_saturation" in arg4_rule:
    m &= arg1_hsv[:, :, 1] >= int(arg4_rule["min_saturation"])
  if "max_saturation" in arg4_rule:
    m &= arg1_hsv[:, :, 1] <= int(arg4_rule["max_saturation"])
  if "max_texture_ink" in arg4_rule:
    m &= arg3_t_ink <= float(arg4_rule["max_texture_ink"])
  if "min_texture_ink" in arg4_rule:
    m &= arg3_t_ink >= float(arg4_rule["min_texture_ink"])
  return m


def classify_plate_binary_classes(arg0_img_rgb, arg1_params):
  """Scanline-rasterises source plate into binary ocean, land, river, coast edges, frame_excl & box_excl."""
  src_h, src_w = arg0_img_rgb.shape[:2]
  max_dim = max(src_h, src_w)
  scale = 1.0
  work_rgb = arg0_img_rgb
  if max_dim > 1400:
    scale = 1400.0 / float(max_dim)
    nw = max(64, int(round(src_w * scale)))
    nh = max(64, int(round(src_h * scale)))
    work_rgb = cv2.resize(arg0_img_rgb, (nw, nh), interpolation=cv2.INTER_AREA)

  wh, ww = work_rgb.shape[:2]
  work_hsv = cv2.cvtColor(work_rgb, cv2.COLOR_RGB2HSV)
  work_lab = cv2.cvtColor(work_rgb, cv2.COLOR_RGB2LAB)
  gray = cv2.cvtColor(work_rgb, cv2.COLOR_RGB2GRAY).astype(np.float32)
  gx_g = cv2.Sobel(gray, cv2.CV_32F, 1, 0, ksize=3)
  gy_g = cv2.Sobel(gray, cv2.CV_32F, 0, 1, ksize=3)
  t_smooth = ndimage.gaussian_filter(np.hypot(gx_g, gy_g), sigma=2.5)
  p92 = max(1e-3, float(np.percentile(t_smooth, 92)))
  t_ink = np.clip(t_smooth / p92, 0.0, 1.0)

  frame_excl_work = np.zeros((wh, ww), dtype=bool)
  fx0, fy0, fx1, fy1 = 0, 0, ww, wh
  mf = arg1_params.get("map_frame_px")
  if isinstance(mf, (list, tuple)) and len(mf) >= 4:
    fx0 = max(0, int(round(float(mf[0]) * scale)))
    fy0 = max(0, int(round(float(mf[1]) * scale)))
    fx1 = min(ww, int(round(float(mf[2]) * scale)))
    fy1 = min(wh, int(round(float(mf[3]) * scale)))
    if fx0 > 0:
      frame_excl_work[:, :fx0] = True
    if fx1 < ww:
      frame_excl_work[:, fx1:] = True
    if fy0 > 0:
      frame_excl_work[:fy0, :] = True
    if fy1 < wh:
      frame_excl_work[fy1:, :] = True
  spoly = arg1_params.get("src_polygon_px")
  if isinstance(spoly, (list, tuple)) and len(spoly) >= 3:
    pmask = np.zeros((wh, ww), dtype=np.uint8)
    pts_p = np.array([[int(round(float(pt[0]) * scale)), int(round(float(pt[1]) * scale))] for pt in spoly], dtype=np.int32)
    cv2.fillPoly(pmask, [pts_p], 1)
    frame_excl_work |= (pmask == 0)
  for cbox in arg1_params.get("auto_inset_cutout_boxes_px", []):
    if len(cbox) < 4:
      continue
    cx0 = max(0, int(round(float(cbox[0]) * scale)))
    cy0 = max(0, int(round(float(cbox[1]) * scale)))
    cx1 = min(ww, int(round(float(cbox[2]) * scale)))
    cy1 = min(wh, int(round(float(cbox[3]) * scale)))
    if cx1 > cx0 and cy1 > cy0:
      frame_excl_work[cy0:cy1, cx0:cx1] = True

  box_excl_work = np.zeros((wh, ww), dtype=bool)
  for box_c in arg1_params.get("exclude_boxes_px", []):
    if len(box_c) < 4:
      continue
    x0 = max(0, int(round(float(box_c[0]) * scale)))
    y0 = max(0, int(round(float(box_c[1]) * scale)))
    x1 = min(ww, int(round(float(box_c[2]) * scale)))
    y1 = min(wh, int(round(float(box_c[3]) * scale)))
    if x1 > x0 and y1 > y0:
      box_excl_work[y0:y1, x0:x1] = True
  exclude_work = frame_excl_work | box_excl_work

  frame_pad = max(2, int(round(4 * scale)))
  frame_mask = exclude_work.copy()
  frame_mask[:min(wh, fy0 + frame_pad), :] = True
  frame_mask[max(0, fy1 - frame_pad):, :] = True
  frame_mask[:, :min(ww, fx0 + frame_pad)] = True
  frame_mask[:, max(0, fx1 - frame_pad):] = True

  mode = str(arg1_params.get("mode") or "coastal").strip().lower()
  morph_cfg = arg1_params.get("morphology") or {}
  open_k = max(0, int(morph_cfg.get("open_px", 2)))
  close_k = max(0, int(morph_cfg.get("close_px", 3)))
  min_wat = max(1, int(round(float(morph_cfg.get("min_water_area_px", 200)) * (scale * scale))))
  min_land = max(1, int(round(float(morph_cfg.get("min_land_area_px", 120)) * (scale * scale))))

  ocean_rules = arg1_params.get("ocean_classes") or []
  ocean_work = np.zeros((wh, ww), dtype=bool)
  for rule in ocean_rules:
    ocean_work |= evaluate_color_rule(work_rgb, work_hsv, work_lab, t_ink, rule)

  land_rules = arg1_params.get("land_classes") or []
  if land_rules:
    land_force_work = np.zeros((wh, ww), dtype=bool)
    for lrule in land_rules:
      land_force_work |= evaluate_color_rule(work_rgb, work_hsv, work_lab, t_ink, lrule)
    ocean_work &= (~land_force_work)

  ocean_work &= (~exclude_work)
  if mode != "inland_river":
    if open_k > 0:
      k_o = cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (2 * open_k + 1, 2 * open_k + 1))
      ocean_work = cv2.morphologyEx(ocean_work.astype(np.uint8), cv2.MORPH_OPEN, k_o) > 0
    if close_k > 0:
      k_c = cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (2 * close_k + 1, 2 * close_k + 1))
      ocean_work = cv2.morphologyEx(ocean_work.astype(np.uint8), cv2.MORPH_CLOSE, k_c) > 0

    border_only = bool(arg1_params.get("border_connected_only", True))
    seeds = arg1_params.get("seed_points_px") or []
    if border_only or seeds:
      num_c, lbl_c, stats_c, _ = cv2.connectedComponentsWithStats(ocean_work.astype(np.uint8), connectivity=4)
      keep_ids = set()
      if border_only:
        b_pad = frame_pad + 3
        b_ids = np.unique(np.concatenate([
          lbl_c[fy0:min(wh, fy0 + b_pad), fx0:fx1].ravel(),
          lbl_c[max(0, fy1 - b_pad):fy1, fx0:fx1].ravel(),
          lbl_c[fy0:fy1, fx0:min(ww, fx0 + b_pad)].ravel(),
          lbl_c[fy0:fy1, max(0, fx1 - b_pad):fx1].ravel(),
        ]))
        for bid in b_ids:
          if bid > 0 and stats_c[bid, cv2.CC_STAT_AREA] >= min_wat:
            keep_ids.add(int(bid))
      for sx, sy in seeds:
        wsx = min(ww - 1, max(0, int(round(float(sx) * scale))))
        wsy = min(wh - 1, max(0, int(round(float(sy) * scale))))
        sid = int(lbl_c[wsy, wsx])
        if sid > 0 and stats_c[sid, cv2.CC_STAT_AREA] >= min_wat // 2:
          keep_ids.add(sid)
      if keep_ids:
        ocean_work = np.isin(lbl_c, list(keep_ids))

    num_w, lbl_w, stats_w, _ = cv2.connectedComponentsWithStats(ocean_work.astype(np.uint8), connectivity=4)
    clean_ocean = np.zeros((wh, ww), dtype=bool)
    for cid in range(1, num_w):
      if stats_w[cid, cv2.CC_STAT_AREA] >= min_wat:
        clean_ocean[lbl_w == cid] = True
    ocean_work = clean_ocean

    land_inv = (~ocean_work) & (~exclude_work)
    num_l, lbl_l, stats_l, _ = cv2.connectedComponentsWithStats(land_inv.astype(np.uint8), connectivity=4)
    for cid in range(1, num_l):
      if stats_l[cid, cv2.CC_STAT_AREA] < min_land:
        ocean_work[lbl_l == cid] = True

  river_work = np.zeros((wh, ww), dtype=bool)
  if mode in ("inland_river", "coastal_and_river"):
    for rrule in arg1_params.get("river_lake_classes") or []:
      rm = evaluate_color_rule(work_rgb, work_hsv, work_lab, t_ink, rrule) & (~ocean_work) & (~exclude_work) & (~frame_mask)
      sw_max = max(2, int(round(float(rrule.get("stroke_width_max_px", 6)) * scale)))
      k_th = cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (2 * sw_max + 1, 2 * sw_max + 1))
      open_wide = cv2.morphologyEx(rm.astype(np.uint8), cv2.MORPH_OPEN, k_th) > 0
      thin_only = rm & (~open_wide)
      min_len = max(8, int(round(float(rrule.get("min_component_len_px", 18)) * scale)))
      n_rc, l_rc, st_rc, _ = cv2.connectedComponentsWithStats(thin_only.astype(np.uint8), connectivity=8)
      kept_r = np.zeros((wh, ww), dtype=bool)
      for cid in range(1, n_rc):
        bw_c = int(st_rc[cid, cv2.CC_STAT_WIDTH])
        bh_c = int(st_rc[cid, cv2.CC_STAT_HEIGHT])
        if max(bw_c, bh_c) >= min_len:
          kept_r[l_rc == cid] = True
      if np.any(kept_r):
        river_work |= skeletonize(kept_r)

  if scale != 1.0:
    ocean_src = cv2.resize(ocean_work.astype(np.uint8), (src_w, src_h), interpolation=cv2.INTER_NEAREST) > 0
    river_src = cv2.resize(river_work.astype(np.uint8), (src_w, src_h), interpolation=cv2.INTER_NEAREST) > 0
    frame_excl_src = cv2.resize(frame_excl_work.astype(np.uint8), (src_w, src_h), interpolation=cv2.INTER_NEAREST) > 0
    box_excl_src = cv2.resize(box_excl_work.astype(np.uint8), (src_w, src_h), interpolation=cv2.INTER_NEAREST) > 0
  else:
    ocean_src = ocean_work
    river_src = river_work
    frame_excl_src = frame_excl_work
    box_excl_src = box_excl_work

  excl_src = frame_excl_src | box_excl_src
  land_src = (~ocean_src) & (~excl_src)
  excl_src_dil = ndimage.binary_dilation(excl_src, iterations=2)
  edges_src = np.zeros((src_h, src_w), dtype=bool)
  edges_src[:, :-1] |= (ocean_src[:, :-1] != ocean_src[:, 1:])
  edges_src[:-1, :] |= (ocean_src[:-1, :] != ocean_src[1:, :])
  edges_src &= (~excl_src_dil)
  edges_src[:3, :] = False
  edges_src[-3:, :] = False
  edges_src[:, :3] = False
  edges_src[:, -3:] = False

  return ocean_src, land_src, river_src, edges_src, frame_excl_src, box_excl_src


def warp_binary_masks(arg0_ocean_src, arg1_river_src, arg2_frame_excl_src, arg3_box_excl_src, arg4_state, arg5_query_dst, arg6_ch, arg7_cw):
  """Warps binary source masks into `[ch, cw]` via nearest neighbour & extracts 1px edges."""
  is_tps = (arg4_state.get("kind") == "rbf_tps") or (arg4_state.get("method") == "tps")
  if is_tps and (arg6_ch * arg7_cw > 25000) and arg6_ch >= 16 and arg7_cw >= 16:
    xs = arg5_query_dst[:arg7_cw, 0]
    ys = arg5_query_dst[::arg7_cw, 1]
    iy_c = np.unique(np.append(np.arange(0, arg6_ch, 4), arg6_ch - 1))
    ix_c = np.unique(np.append(np.arange(0, arg7_cw, 4), arg7_cw - 1))
    xs_c = xs[ix_c]
    ys_c = ys[iy_c]
    gxc, gyc = np.meshgrid(xs_c, ys_c)
    q_coarse = np.column_stack([gxc.ravel(), gyc.ravel()])
    mapped_c = predict_from_transform(arg4_state, q_coarse)
    mx_c = mapped_c[:, 0].reshape((len(ys_c), len(xs_c)))
    my_c = mapped_c[:, 1].reshape((len(ys_c), len(xs_c)))
    map_x = RectBivariateSpline(ys_c, xs_c, mx_c, kx=3, ky=3)(ys, xs).astype(np.float32)
    map_y = RectBivariateSpline(ys_c, xs_c, my_c, kx=3, ky=3)(ys, xs).astype(np.float32)
  else:
    mapped = predict_from_transform(arg4_state, arg5_query_dst)
    map_x = mapped[:, 0].reshape((arg6_ch, arg7_cw)).astype(np.float32)
    map_y = mapped[:, 1].reshape((arg6_ch, arg7_cw)).astype(np.float32)
  return masks_from_map_xy(arg0_ocean_src, arg1_river_src, arg2_frame_excl_src, arg3_box_excl_src, map_x, map_y)


def masks_from_map_xy(arg0_ocean_src, arg1_river_src, arg2_frame_excl_src, arg3_box_excl_src, arg4_map_x, arg5_map_y):
  """Evaluates binary masks and 4-connected edges from explicit float32 `(map_x, map_y)` arrays."""
  src_h, src_w = arg0_ocean_src.shape
  ch, cw = arg4_map_x.shape
  ocean_w = cv2.remap(arg0_ocean_src.astype(np.uint8), arg4_map_x, arg5_map_y, interpolation=cv2.INTER_NEAREST, borderMode=cv2.BORDER_CONSTANT, borderValue=0) > 0
  frame_excl_w = cv2.remap(arg2_frame_excl_src.astype(np.uint8), arg4_map_x, arg5_map_y, interpolation=cv2.INTER_NEAREST, borderMode=cv2.BORDER_CONSTANT, borderValue=0) > 0
  box_excl_w = cv2.remap(arg3_box_excl_src.astype(np.uint8), arg4_map_x, arg5_map_y, interpolation=cv2.INTER_NEAREST, borderMode=cv2.BORDER_CONSTANT, borderValue=0) > 0
  excl_w = frame_excl_w | box_excl_w
  if np.any(arg1_river_src):
    rv_u8 = arg1_river_src.astype(np.uint8)
    vx_r = (arg4_map_x[:, :-1] >= 0.0) & (arg4_map_x[:, :-1] < src_w - 1) & (arg4_map_x[:, 1:] >= 0.0) & (arg4_map_x[:, 1:] < src_w - 1)
    vy_r = (arg5_map_y[:-1, :] >= 0.0) & (arg5_map_y[:-1, :] < src_h - 1) & (arg5_map_y[1:, :] >= 0.0) & (arg5_map_y[1:, :] < src_h - 1)
    r_steps = []
    if np.any(vx_r):
      r_steps.append(np.abs(np.diff(arg4_map_x, axis=1))[vx_r])
    if np.any(vy_r):
      r_steps.append(np.abs(np.diff(arg5_map_y, axis=0))[vy_r])
    src_step = float(np.median(np.concatenate(r_steps))) if r_steps else 1.0
    if src_step > 1.35:
      rad = max(1, min(16, int(math.ceil(0.72 * src_step))))
      k_rv = cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (2 * rad + 1, 2 * rad + 1))
      rv_u8 = cv2.dilate(rv_u8, k_rv)
    river_w = cv2.remap(rv_u8, arg4_map_x, arg5_map_y, interpolation=cv2.INTER_NEAREST, borderMode=cv2.BORDER_CONSTANT, borderValue=0) > 0
    if src_step > 1.35 and np.any(river_w):
      river_w = skeletonize(river_w)
  else:
    river_w = np.zeros((ch, cw), dtype=bool)

  valid_mask = (arg4_map_x >= 1.0) & (arg4_map_x <= src_w - 2.0) & (arg5_map_y >= 1.0) & (arg5_map_y <= src_h - 2.0)
  eroded_valid = ndimage.binary_erosion(valid_mask, iterations=5)
  if np.count_nonzero(eroded_valid) < 100:
    eroded_valid = ndimage.binary_erosion(valid_mask, iterations=2)
  if np.count_nonzero(eroded_valid) < 40:
    eroded_valid = valid_mask

  excl_w_dil = ndimage.binary_dilation(excl_w, iterations=2)
  edges_w = np.zeros((ch, cw), dtype=bool)
  edges_w[:, :-1] |= (ocean_w[:, :-1] != ocean_w[:, 1:])
  edges_w[:-1, :] |= (ocean_w[:-1, :] != ocean_w[1:, :])
  edges_w &= eroded_valid & (~excl_w_dil)

  return ocean_w, (~ocean_w) & valid_mask, river_w, edges_w, excl_w, frame_excl_w, box_excl_w, arg4_map_x, arg5_map_y, valid_mask, eroded_valid


def select_well_spaced_points(arg0_ys, arg1_xs, arg2_target_n, arg3_min_sep=2.0):
  """Selects up to `arg2_target_n` spatially distributed points via deterministic stride + min-sep."""
  n_avail = len(arg0_ys)
  if n_avail == 0 or arg2_target_n <= 0:
    return []
  pts = sorted(zip(arg0_ys.tolist(), arg1_xs.tolist()))
  stride = max(1, n_avail // max(1, arg2_target_n * 3))
  selected = []
  min_sep_sq = arg3_min_sep * arg3_min_sep
  for y, x in pts[::stride]:
    if all(((x - px) ** 2 + (y - py) ** 2) >= min_sep_sq for py, px in selected):
      selected.append((float(y), float(x)))
      if len(selected) >= arg2_target_n:
        break
  if len(selected) < min(arg2_target_n, 24):
    for y, x in pts:
      if all(((x - px) ** 2 + (y - py) ** 2) >= 1.5 for py, px in selected):
        selected.append((float(y), float(x)))
        if len(selected) >= arg2_target_n:
          break
  return selected


def extract_edge_descriptors(arg0_water, arg1_edges, arg2_max_kpts=600, arg3_min_sep=2.0, arg4_priority_mask=None):
  """Vectorised 51D polar binary descriptors + normals across dense edge points (prioritising failing tiles)."""
  pts = []
  if arg4_priority_mask is not None and np.any(arg1_edges & arg4_priority_mask):
    py_p, px_p = np.where(arg1_edges & arg4_priority_mask)
    pts.extend(select_well_spaced_points(py_p, px_p, min(arg2_max_kpts // 2, 260), arg3_min_sep=arg3_min_sep))
    rem_budget = max(0, arg2_max_kpts - len(pts))
    ys_r, xs_r = np.where(arg1_edges & (~arg4_priority_mask))
    if rem_budget > 0 and len(ys_r) > 0:
      pts.extend(select_well_spaced_points(ys_r, xs_r, rem_budget, arg3_min_sep=arg3_min_sep))
  else:
    ys, xs = np.where(arg1_edges)
    pts = select_well_spaced_points(ys, xs, arg2_max_kpts, arg3_min_sep=arg3_min_sep)

  if not pts:
    return np.zeros((0, 2), dtype=np.float64), np.zeros((0, 2), dtype=np.float64), np.zeros((0, 51), dtype=np.float32)

  ch, cw = arg0_water.shape
  pts_arr = np.array(pts, dtype=np.float64)  # (N, 2) -> (y, x)
  py_a = pts_arr[:, 0]
  px_a = pts_arr[:, 1]
  iy = np.clip(np.round(py_a).astype(np.int32), 0, ch - 1)
  ix = np.clip(np.round(px_a).astype(np.int32), 0, cw - 1)

  land_s = ndimage.gaussian_filter((~arg0_water).astype(np.float32), sigma=2.0)
  gy, gx = np.gradient(land_s)
  gx_p = gx[iy, ix].astype(np.float64)
  gy_p = gy[iy, ix].astype(np.float64)
  mag = np.hypot(gx_p, gy_p)
  ok_m = mag >= 1e-4
  nx = np.where(ok_m, gx_p / np.maximum(mag, 1e-6), 1.0)
  ny = np.where(ok_m, gy_p / np.maximum(mag, 1e-6), 0.0)
  base_ang = np.arctan2(ny, nx)  # (N,)

  water_f = arg0_water.astype(np.float32)
  radii = np.array([3.0, 6.0, 12.0, 22.0], dtype=np.float64)
  angles = np.linspace(0.0, 2.0 * math.pi, 12, endpoint=False)
  rr, aa = np.meshgrid(radii, angles, indexing="ij")
  r_flat = rr.ravel()[None, :]  # (1, 48)
  a_flat = aa.ravel()[None, :]  # (1, 48)

  theta = base_ang[:, None] + a_flat  # (N, 48)
  q_xs = px_a[:, None] + r_flat * np.cos(theta)
  q_ys = py_a[:, None] + r_flat * np.sin(theta)
  ring_vals = ndimage.map_coordinates(
    water_f,
    [q_ys.ravel(), q_xs.ravel()],
    order=1,
    mode="constant",
    cval=0.5,
  ).reshape(len(pts), 48)

  disk_maps = [ndimage.uniform_filter(water_f, size=k)[iy, ix] for k in (7, 19, 39)]
  disk_mat = np.column_stack(disk_maps).astype(np.float32)  # (N, 3)

  feats = np.hstack([ring_vals.astype(np.float32), disk_mat])
  feats -= np.mean(feats, axis=1, keepdims=True)
  norms = np.linalg.norm(feats, axis=1, keepdims=True)
  feats = feats / np.maximum(norms, 1e-5)

  kpts_xy = np.column_stack([px_a, py_a])
  normals = np.column_stack([nx, ny])
  return kpts_xy, normals, feats


def evaluate_localised_tiles(
  arg0_da2b,
  arg1_db2a,
  arg2_ya,
  arg3_xa,
  arg4_yb,
  arg5_xb,
  arg6_ch,
  arg7_cw,
  arg8_tile_px=80,
  arg9_max_loc_med=3.5,
  arg10_min_loc_rec=0.45,
  arg11_water_a=None,
  arg12_water_b=None,
  arg13_valid=None,
  arg14_river_mode=False,
):
  """Partitions active NE coastline bbox into `<= 80 px` tiles and checks per-tile continuity & land/sea discrepancy."""
  if len(arg4_yb) < 8:
    return {
      "active_tile_count": 0,
      "failed_tile_count": 0,
      "failing_mask": np.zeros((arg6_ch, arg7_cw), dtype=bool),
      "local_tiles": [],
      "total_false_land_px": 0,
      "total_false_sea_px": 0,
      "worst_tile_median_px": 99.0,
      "worst_tile_p80_px": 99.0,
      "worst_tile_recall_3px": 0.0,
    }

  ry0, ry1 = int(arg4_yb.min()), int(arg4_yb.max())
  cx0, cx1 = int(arg5_xb.min()), int(arg5_xb.max())
  nt_r = max(2, min(6, int(math.ceil((ry1 - ry0 + 1) / float(max(24, arg8_tile_px))))))
  nt_c = max(2, min(6, int(math.ceil((cx1 - cx0 + 1) / float(max(24, arg8_tile_px))))))

  r_edges = np.linspace(ry0, ry1 + 1, nt_r + 1, dtype=np.int32)
  c_edges = np.linspace(cx0, cx1 + 1, nt_c + 1, dtype=np.int32)

  local_tiles = []
  failing_mask = np.zeros((arg6_ch, arg7_cw), dtype=bool)
  failed_cnt = 0
  worst_med = 0.0
  worst_p80 = 0.0
  worst_rec = 1.0
  tot_fs = 0
  tot_fl = 0

  for ir in range(nt_r):
    r0_t, r1_t = int(r_edges[ir]), int(r_edges[ir + 1])
    for ic in range(nt_c):
      c0_t, c1_t = int(c_edges[ic]), int(c_edges[ic + 1])
      sel_b = (arg4_yb >= r0_t) & (arg4_yb < r1_t) & (arg5_xb >= c0_t) & (arg5_xb < c1_t)
      nb_t = int(np.count_nonzero(sel_b))
      if nb_t < 25:
        continue
      sel_a = (arg2_ya >= r0_t) & (arg2_ya < r1_t) & (arg3_xa >= c0_t) & (arg3_xa < c1_t)
      na_t = int(np.count_nonzero(sel_a))
      if na_t < 8:
        t_med, t_p80, t_rec = 35.0, 45.0, 0.0
      else:
        db_t = arg1_db2a[sel_b]
        da_t = arg0_da2b[sel_a]
        t_med = max(float(np.median(db_t)), float(np.median(da_t)))
        t_p80 = float(np.percentile(da_t, 80))
        t_rec = float(np.mean(db_t <= 3.0))

      fs_t = 0
      fl_t = 0
      tile_iou = 1.0
      if (not arg14_river_mode) and (arg11_water_a is not None) and (arg12_water_b is not None) and (arg13_valid is not None):
        vt = arg13_valid[r0_t:r1_t, c0_t:c1_t]
        wa_t = arg11_water_a[r0_t:r1_t, c0_t:c1_t]
        wb_t = arg12_water_b[r0_t:r1_t, c0_t:c1_t]
        fs_t = int(np.count_nonzero(wa_t & (~wb_t) & vt))
        fl_t = int(np.count_nonzero((~wa_t) & wb_t & vt))
        tot_fs += fs_t
        tot_fl += fl_t
        la_t = (~wa_t) & vt
        lb_t = (~wb_t) & vt
        u_l = int(np.count_nonzero(la_t | lb_t))
        u_o = int(np.count_nonzero((wa_t & vt) | (wb_t & vt)))
        if u_l > 0 and u_o > 0:
          i_l = float(np.count_nonzero(la_t & lb_t)) / float(u_l)
          i_o = float(np.count_nonzero((wa_t & wb_t) & vt)) / float(u_o)
          tile_iou = 0.5 * (i_l + i_o)

      is_fail = (t_med > float(arg9_max_loc_med)) or (t_rec < float(arg10_min_loc_rec))
      if is_fail:
        failed_cnt += 1
        failing_mask[r0_t:r1_t, c0_t:c1_t] = True
      worst_med = max(worst_med, t_med)
      worst_p80 = max(worst_p80, t_p80)
      worst_rec = min(worst_rec, t_rec)
      local_tiles.append({
        "bbox_local": [r0_t, r1_t, c0_t, c1_t],
        "failed": bool(is_fail),
        "false_land_px": fl_t,
        "false_sea_px": fs_t,
        "med_px": round(t_med, 3),
        "ne_px": nb_t,
        "p80_px": round(t_p80, 3),
        "plate_px": na_t,
        "rec_3px": round(t_rec, 4),
        "tile": f"r{ir}_c{ic}",
        "tile_iou": round(tile_iou, 4),
      })

  if not local_tiles:
    worst_med, worst_p80, worst_rec = 0.0, 0.0, 1.0

  return {
    "active_tile_count": len(local_tiles),
    "failed_tile_count": failed_cnt,
    "failing_mask": failing_mask,
    "local_tiles": local_tiles,
    "total_false_land_px": tot_fl,
    "total_false_sea_px": tot_fs,
    "worst_tile_median_px": round(worst_med, 3),
    "worst_tile_p80_px": round(worst_p80, 3),
    "worst_tile_recall_3px": round(worst_rec, 4),
  }


def compute_polarity_edge_distances(
  arg0_edges_a,
  arg1_edges_b,
  arg2_water_a,
  arg3_water_b,
  arg4_valid,
  arg5_river_mode=False,
  arg6_tile_px=80,
  arg7_max_loc_med=3.5,
  arg8_min_loc_rec=0.45,
  arg9_valid_a=None,
  arg10_valid_b=None,
):
  """Computes polarity-compatible Chamfer distances & per-tile continuity without cKDTree."""
  ch, cw = arg0_edges_a.shape
  v_a = arg4_valid if arg9_valid_a is None else arg9_valid_a
  v_b = arg4_valid if arg10_valid_b is None else arg10_valid_b
  ya, xa = np.where(arg0_edges_a & v_a)
  yb, xb = np.where(arg1_edges_b & v_b)
  if len(xa) < 5 or len(xb) < 8:
    return {
      "active_tile_count": 0,
      "coast_chamfer_median_px": 99.0,
      "coast_chamfer_p80_px": 99.0,
      "coast_inlier_3px_ratio": 0.0,
      "edge_f1_3px": 0.0,
      "edge_precision_3px": 0.0,
      "edge_recall_3px": 0.0,
      "failed_tile_count": 0,
      "failing_mask": np.zeros((ch, cw), dtype=bool),
      "local_tiles": [],
      "ne_edge_px": int(len(xb)),
      "ne_to_plate_p80_px": 99.0,
      "plate_edge_px": int(len(xa)),
      "worst_tile_median_px": 99.0,
      "worst_tile_p80_px": 99.0,
      "worst_tile_recall_3px": 0.0,
    }

  if arg5_river_mode:
    dist_to_a = ndimage.distance_transform_edt(~(arg0_edges_a & v_a))
    dist_to_b = ndimage.distance_transform_edt(~(arg1_edges_b & v_b))
    d_b2a = dist_to_a[yb, xb]
    d_a2b = dist_to_b[ya, xa]
  else:
    la = ndimage.gaussian_filter((~arg2_water_a).astype(np.float32), sigma=1.8)
    lb = ndimage.gaussian_filter((~arg3_water_b).astype(np.float32), sigma=1.8)
    gya, gxa = np.gradient(la)
    gyb, gxb = np.gradient(lb)

    ang_a = np.arctan2(gya, gxa)
    ang_b = np.arctan2(gyb, gxb)
    oct_a = ((np.floor((ang_a + math.pi) * (8.0 / (2.0 * math.pi)))).astype(np.int32)) % 8
    oct_b = ((np.floor((ang_b + math.pi) * (8.0 / (2.0 * math.pi)))).astype(np.int32)) % 8

    d_b2a = np.full(len(xb), 99.0, dtype=np.float32)
    d_a2b = np.full(len(xa), 99.0, dtype=np.float32)
    ea_valid = arg0_edges_a & v_a
    eb_valid = arg1_edges_b & v_b

    for q in range(8):
      nbr_q = ((q - 1) % 8, q, (q + 1) % 8)
      mask_a_q = ea_valid & np.isin(oct_a, nbr_q)
      if np.any(mask_a_q):
        edt_a = ndimage.distance_transform_edt(~mask_a_q)
        sel_b = (oct_b[yb, xb] == q)
        if np.any(sel_b):
          d_b2a[sel_b] = edt_a[yb[sel_b], xb[sel_b]]

      mask_b_q = eb_valid & np.isin(oct_b, nbr_q)
      if np.any(mask_b_q):
        edt_b = ndimage.distance_transform_edt(~mask_b_q)
        sel_a = (oct_a[ya, xa] == q)
        if np.any(sel_a):
          d_a2b[sel_a] = edt_b[ya[sel_a], xa[sel_a]]

  med_b2a = float(np.median(d_b2a))
  p80_b2a = float(np.percentile(d_b2a, 80))
  med_a2b = float(np.median(d_a2b))
  p80_a2b = float(np.percentile(d_a2b, 80))
  rec_3 = float(np.mean(d_b2a <= 3.0))
  prec_3 = float(np.mean(d_a2b <= 3.0))
  f1_3 = (2.0 * prec_3 * rec_3) / max(1e-6, prec_3 + rec_3)

  loc = evaluate_localised_tiles(
    d_a2b, d_b2a, ya, xa, yb, xb, ch, cw,
    arg8_tile_px=arg6_tile_px, arg9_max_loc_med=arg7_max_loc_med, arg10_min_loc_rec=arg8_min_loc_rec,
    arg11_water_a=arg2_water_a, arg12_water_b=arg3_water_b, arg13_valid=arg4_valid, arg14_river_mode=arg5_river_mode,
  )
  out = {
    "coast_chamfer_median_px": round(max(med_a2b, med_b2a), 3),
    "coast_chamfer_p80_px": round(p80_a2b, 3),
    "coast_inlier_3px_ratio": round(rec_3, 4),
    "edge_f1_3px": round(f1_3, 4),
    "edge_precision_3px": round(prec_3, 4),
    "edge_recall_3px": round(rec_3, 4),
    "ne_edge_px": int(len(xb)),
    "ne_to_plate_p80_px": round(p80_b2a, 3),
    "plate_edge_px": int(len(xa)),
  }
  out.update(loc)
  return out


def evaluate_warp_jacobian(arg0_map_x, arg1_map_y, arg2_eroded_valid, arg3_base_src_pts, arg4_base_dst_pts):
  """Computes local warp Jacobian determinant ratios & anisotropy over valid interior."""
  aff_mat = fit_affine_matrix(arg4_base_dst_pts, arg3_base_src_pts)
  j0 = aff_mat[:2, :].T
  det0 = abs(float(np.linalg.det(j0)))
  sv0 = np.linalg.svd(j0, compute_uv=False)
  aniso0 = float(sv0[0] / max(1e-6, sv0[1]))
  if det0 < 1e-6:
    return {"max_jacobian_anisotropy": 99.0, "max_jacobian_det_ratio": 99.0, "min_jacobian_det_ratio": 0.0}

  ch, cw = arg0_map_x.shape
  ys, xs = np.where(arg2_eroded_valid)
  if len(ys) == 0:
    return {"max_jacobian_anisotropy": 1.0, "max_jacobian_det_ratio": 1.0, "min_jacobian_det_ratio": 1.0}
  r_min, r_max = max(2, int(ys.min()) + 1), min(ch - 3, int(ys.max()) - 1)
  c_min, c_max = max(2, int(xs.min()) + 1), min(cw - 3, int(xs.max()) - 1)
  if r_max <= r_min or c_max <= c_min:
    return {"max_jacobian_anisotropy": 1.0, "max_jacobian_det_ratio": 1.0, "min_jacobian_det_ratio": 1.0}

  sr = np.linspace(r_min, r_max, min(24, r_max - r_min + 1), dtype=np.int32)
  sc = np.linspace(c_min, c_max, min(24, c_max - c_min + 1), dtype=np.int32)
  det_ratios = []
  aniso_ratios = []
  sign0 = 1.0 if np.linalg.det(j0) >= 0 else -1.0

  for r in sr:
    for c in sc:
      if not arg2_eroded_valid[r, c]:
        continue
      dx_dc = 0.5 * float(arg0_map_x[r, c + 1] - arg0_map_x[r, c - 1])
      dx_dr = 0.5 * float(arg0_map_x[r + 1, c] - arg0_map_x[r - 1, c])
      dy_dc = 0.5 * float(arg1_map_y[r, c + 1] - arg1_map_y[r, c - 1])
      dy_dr = 0.5 * float(arg1_map_y[r + 1, c] - arg1_map_y[r - 1, c])
      j_loc = np.array([[dx_dc, dx_dr], [dy_dc, dy_dr]], dtype=np.float64)
      d_loc = float(np.linalg.det(j_loc)) * sign0
      det_ratios.append(d_loc / det0)
      sv = np.linalg.svd(j_loc, compute_uv=False)
      aniso_loc = float(sv[0] / max(1e-6, sv[1]))
      aniso_ratios.append(aniso_loc / max(1.0, aniso0))

  if not det_ratios:
    return {"max_jacobian_anisotropy": 1.0, "max_jacobian_det_ratio": 1.0, "min_jacobian_det_ratio": 1.0}
  return {
    "max_jacobian_anisotropy": round(float(max(aniso_ratios)), 4),
    "max_jacobian_det_ratio": round(float(max(det_ratios)), 4),
    "min_jacobian_det_ratio": round(float(min(det_ratios)), 4),
  }


def verify_binary_alignment(
  arg0_ocean_a,
  arg1_river_a,
  arg2_edges_a,
  arg3_frame_excl_a,
  arg4_box_excl_a,
  arg5_eroded_valid,
  arg6_ne_land,
  arg7_ne_coast,
  arg8_riv_segs,
  arg9_mode,
  arg10_args=None,
):
  """Computes global & per-tile binary Chamfer metrics, Edge Recall/F1, Land/Water IoU, & coast exclusion."""
  inframe_valid = arg5_eroded_valid & (~arg3_frame_excl_a)
  valid_a = inframe_valid & (~arg4_box_excl_a)
  ch, cw = arg6_ne_land.shape
  tile_px = int(getattr(arg10_args, "tile_size_px", 80)) if arg10_args is not None else 80
  max_loc_m = float(getattr(arg10_args, "max_local_median", 3.5)) if arg10_args is not None else 3.5
  min_loc_r = float(getattr(arg10_args, "min_local_recall", 0.45)) if arg10_args is not None else 0.45

  if arg9_mode == "inland_river":
    riv_u8 = np.zeros((ch, cw), dtype=np.uint8)
    for rxs, rys in arg8_riv_segs:
      pts_r = np.column_stack([np.round(rxs).astype(np.int32), np.round(rys).astype(np.int32)])
      if len(pts_r) >= 2:
        cv2.polylines(riv_u8, [pts_r.reshape(-1, 1, 2)], False, 1, thickness=1)
    riv_b = riv_u8 > 0
    total_inframe_ref = int(np.count_nonzero(riv_b & inframe_valid))
    excl_ref_px = int(np.count_nonzero(riv_b & inframe_valid & arg4_box_excl_a))
    ed_met = compute_polarity_edge_distances(
      arg1_river_a, riv_b, ~arg1_river_a, ~riv_b, valid_a,
      arg5_river_mode=True, arg6_tile_px=tile_px, arg7_max_loc_med=max_loc_m, arg8_min_loc_rec=min_loc_r,
      arg9_valid_a=valid_a, arg10_valid_b=inframe_valid,
    )
    ed_met["excluded_ne_coast_px"] = excl_ref_px
    ed_met["excluded_ne_coast_ratio"] = round(excl_ref_px / max(1, total_inframe_ref), 4)
    ed_met["total_inframe_ne_px"] = total_inframe_ref
    ed_met["land_iou"] = 1.0
    ed_met["ocean_iou"] = 1.0
    ed_met["land_water_iou"] = 1.0
    ed_met["coastal_iou_applicable"] = False
    ed_met["verification_mode"] = "inland_river_binary"
    return ed_met, riv_b

  total_inframe_ref = int(np.count_nonzero(arg7_ne_coast & inframe_valid))
  excl_ref_px = int(np.count_nonzero(arg7_ne_coast & inframe_valid & arg4_box_excl_a))
  valid_iou = inframe_valid
  if np.any(arg4_box_excl_a) and total_inframe_ref > 0:
    dist_ref = ndimage.distance_transform_edt(~(arg7_ne_coast & inframe_valid))
    valid_iou = inframe_valid & ((~arg4_box_excl_a) | (dist_ref <= 8.0))

  ne_ocean_b = ~arg6_ne_land
  ed_met = compute_polarity_edge_distances(
    arg2_edges_a, arg7_ne_coast, arg0_ocean_a, ne_ocean_b, valid_iou,
    arg5_river_mode=False, arg6_tile_px=tile_px, arg7_max_loc_med=max_loc_m, arg8_min_loc_rec=min_loc_r,
    arg9_valid_a=valid_a, arg10_valid_b=inframe_valid,
  )
  ed_met["excluded_ne_coast_px"] = excl_ref_px
  ed_met["excluded_ne_coast_ratio"] = round(excl_ref_px / max(1, total_inframe_ref), 4)
  ed_met["total_inframe_ne_px"] = total_inframe_ref

  land_a = (~arg0_ocean_a) & valid_iou
  land_b = arg6_ne_land & valid_iou
  ocean_a = arg0_ocean_a & valid_iou
  ocean_b = ne_ocean_b & valid_iou

  tot_v = max(1, int(np.count_nonzero(valid_iou)))
  sea_frac = float(np.count_nonzero(ocean_b)) / tot_v
  land_frac = float(np.count_nonzero(land_b)) / tot_v
  iou_app = bool(sea_frac >= 0.05 and land_frac >= 0.05)

  inter_l = int(np.count_nonzero(land_a & land_b))
  union_l = max(1, int(np.count_nonzero(land_a | land_b)))
  land_iou = float(inter_l / union_l)
  inter_o = int(np.count_nonzero(ocean_a & ocean_b))
  union_o = max(1, int(np.count_nonzero(ocean_a | ocean_b)))
  ocean_iou = float(inter_o / union_o)

  ed_met["land_iou"] = round(land_iou, 4)
  ed_met["ocean_iou"] = round(ocean_iou, 4)
  ed_met["land_water_iou"] = round(0.5 * (land_iou + ocean_iou) if iou_app else land_iou, 4)
  ed_met["coastal_iou_applicable"] = iou_app
  ed_met["verification_mode"] = "coastal_binary"
  return ed_met, arg7_ne_coast


def is_jacobian_acceptable(arg0_jac, arg1_max_aniso):
  """Returns True iff Jacobian determinant & anisotropy show no folds or severe shear."""
  return (
    arg0_jac["min_jacobian_det_ratio"] > 0.20
    and arg0_jac["max_jacobian_det_ratio"] < 4.0
    and arg0_jac["max_jacobian_anisotropy"] <= arg1_max_aniso
  )


def score_alignment(arg0_metrics):
  """Combined alignment objective penalising both global edge error and worst failing local tile."""
  iou_pen = (1.0 - arg0_metrics["land_water_iou"]) * 12.0 if arg0_metrics.get("coastal_iou_applicable") else 0.0
  local_pen = 0.0
  if arg0_metrics.get("active_tile_count", 0) >= 2:
    local_pen = (
      1.6 * max(0.0, arg0_metrics["worst_tile_median_px"] - 2.0)
      + 0.45 * max(0.0, arg0_metrics["worst_tile_p80_px"] - 3.5)
      + 5.0 * max(0.0, 0.70 - arg0_metrics["worst_tile_recall_3px"])
    )
  return (
    arg0_metrics["coast_chamfer_median_px"]
    + 0.35 * arg0_metrics["coast_chamfer_p80_px"]
    - 3.5 * arg0_metrics["edge_f1_3px"]
    + iou_pen
    + local_pen
  )


def collect_fail_reasons(arg0_rms_px, arg1_coast_metrics, arg2_jac_metrics, arg3_args):
  """Evaluates all hard verification bounds and returns list of failure codes."""
  fail_reasons = []
  if arg0_rms_px > arg3_args.max_rms:
    fail_reasons.append("LOO_RMS_EXCEEDED")
  excl_px = int(arg1_coast_metrics.get("excluded_ne_coast_px", 0))
  excl_ratio = float(arg1_coast_metrics.get("excluded_ne_coast_ratio", 0.0))
  max_excl_px = int(getattr(arg3_args, "max_excluded_coast_px", 6))
  max_excl_ratio = float(getattr(arg3_args, "max_excluded_coast_ratio", 0.015))
  if excl_px > max_excl_px or excl_ratio > max_excl_ratio:
    fail_reasons.append("COASTLINE_MASKED_BY_EXCLUDE_BOX")
  if arg1_coast_metrics["ne_edge_px"] >= 20:
    if arg1_coast_metrics["coast_chamfer_median_px"] > arg3_args.max_coast_median:
      fail_reasons.append("COAST_MEDIAN_EXCEEDED")
    if arg1_coast_metrics["coast_chamfer_p80_px"] > arg3_args.max_coast_p80:
      fail_reasons.append("COAST_P80_EXCEEDED")
    if arg1_coast_metrics["edge_recall_3px"] < arg3_args.min_coast_inliers:
      fail_reasons.append("EDGE_RECALL_LOW")
    if arg1_coast_metrics["edge_f1_3px"] < arg3_args.min_edge_f1:
      fail_reasons.append("EDGE_F1_LOW")
    if arg1_coast_metrics.get("coastal_iou_applicable") and arg1_coast_metrics["land_water_iou"] < arg3_args.min_land_iou:
      fail_reasons.append("LAND_IOU_LOW")
    if arg1_coast_metrics.get("active_tile_count", 0) >= 2:
      if arg1_coast_metrics["worst_tile_median_px"] > arg3_args.max_local_median:
        fail_reasons.append("LOCAL_TILE_MEDIAN_EXCEEDED")
      if arg1_coast_metrics["worst_tile_recall_3px"] < arg3_args.min_local_recall:
        fail_reasons.append("LOCAL_TILE_RECALL_LOW")
  if arg2_jac_metrics["min_jacobian_det_ratio"] <= 0.20 or arg2_jac_metrics["max_jacobian_det_ratio"] >= 4.0:
    fail_reasons.append("JACOBIAN_FOLD_OR_PINCH")
  if arg2_jac_metrics["max_jacobian_anisotropy"] > arg3_args.max_anisotropy:
    fail_reasons.append("JACOBIAN_ANISOTROPY_EXCEEDED")
  return fail_reasons


def match_descriptors_mutual(arg0_kpts_a, arg1_norm_a, arg2_desc_a, arg3_kpts_b, arg4_norm_b, arg5_desc_b, arg6_max_dist, arg7_undirected=False):
  """Finds mutual nearest neighbours `A <-> B` with spatial window, normal dot, and Lowe ratio."""
  if len(arg0_kpts_a) < 6 or len(arg3_kpts_b) < 6:
    return np.zeros((0, 2), dtype=np.float64), np.zeros((0, 2), dtype=np.float64)

  diff_xy = arg0_kpts_a[:, None, :] - arg3_kpts_b[None, :, :]
  dist_xy = np.hypot(diff_xy[:, :, 0], diff_xy[:, :, 1])
  dot_n = arg1_norm_a @ arg4_norm_b.T
  if arg7_undirected:
    dot_n = np.abs(dot_n)
  compat = (dist_xy <= float(arg6_max_dist)) & (dot_n >= 0.45)

  cos_d = np.clip(1.0 - (arg2_desc_a @ arg5_desc_b.T), 0.0, 2.0)
  cost = cos_d + 0.12 * (dist_xy / max(1.0, float(arg6_max_dist)))
  cost[~compat] = 1e6

  best_b_for_a = np.argmin(cost, axis=1)
  best_a_for_b = np.argmin(cost, axis=0)

  pairs_a, pairs_b = [], []
  for ia in range(len(arg0_kpts_a)):
    jb = int(best_b_for_a[ia])
    if float(cost[ia, jb]) >= 1e5 or int(best_a_for_b[jb]) != ia:
      continue
    row_sorted = np.sort(cost[ia])
    if len(row_sorted) >= 2 and row_sorted[1] < 1e4:
      if (row_sorted[0] / max(1e-6, float(row_sorted[1]))) > 0.90:
        continue
    pairs_a.append(arg0_kpts_a[ia])
    pairs_b.append(arg3_kpts_b[jb])

  if not pairs_a:
    return np.zeros((0, 2), dtype=np.float64), np.zeros((0, 2), dtype=np.float64)
  return np.array(pairs_a, dtype=np.float64), np.array(pairs_b, dtype=np.float64)


def apply_mls_local_affine_step(
  arg0_cur_mx,
  arg1_cur_my,
  arg2_pts_a,
  arg3_pts_b,
  arg4_sigma_px,
  arg5_ridge=500.0,
):
  """Computes ridge-regularised MLS Local Affine displacement from dense consensus-filtered correspondences."""
  if len(arg2_pts_a) < 8 or len(arg3_pts_b) < 8:
    return None, None

  ch, cw = arg0_cur_mx.shape
  disp = arg2_pts_a - arg3_pts_b
  dmat = np.hypot(arg3_pts_b[:, None, 0] - arg3_pts_b[None, :, 0], arg3_pts_b[:, None, 1] - arg3_pts_b[None, :, 1])
  keep_m = np.zeros(len(arg3_pts_b), dtype=bool)
  for k in range(len(arg3_pts_b)):
    nb = np.where(dmat[k] <= 45.0)[0]
    if len(nb) >= 3:
      med_d = np.median(disp[nb], axis=0)
      if np.hypot(disp[k, 0] - med_d[0], disp[k, 1] - med_d[1]) <= 3.5:
        keep_m[k] = True

  if int(np.count_nonzero(keep_m)) < 8:
    return None, None

  pts_a = arg2_pts_a[keep_m]
  pts_b = arg3_pts_b[keep_m]
  anc_disp = pts_a - pts_b

  xs_l = np.arange(cw, dtype=np.float64)
  ys_l = np.arange(ch, dtype=np.float64)
  step_c = 8 if (ch >= 32 and cw >= 32) else 2
  iy_c = np.unique(np.append(np.arange(0, ch, step_c), ch - 1))
  ix_c = np.unique(np.append(np.arange(0, cw, step_c), cw - 1))
  if len(iy_c) < 4 or len(ix_c) < 4:
    return None, None

  gxc, gyc = np.meshgrid(xs_l[ix_c], ys_l[iy_c])
  qc = np.column_stack([gxc.ravel(), gyc.ravel()])
  inv_2s2 = 1.0 / (2.0 * float(arg4_sigma_px) * float(arg4_sigma_px))
  disp_c = np.zeros_like(qc)

  for i0 in range(0, len(qc), 1024):
    blk = qc[i0:i0 + 1024]
    dx = blk[:, None, 0] - pts_b[None, :, 0]
    dy = blk[:, None, 1] - pts_b[None, :, 1]
    w = np.exp(-(dx * dx + dy * dy) * inv_2s2)
    w_sum = w.sum(axis=1) + 1e-6
    cx = (w @ pts_b[:, 0]) / w_sum
    cy = (w @ pts_b[:, 1]) / w_sum
    ux = pts_b[None, :, 0] - cx[:, None]
    uy = pts_b[None, :, 1] - cy[:, None]
    sxx = np.sum(w * ux * ux, axis=1) + float(arg5_ridge)
    sxy = np.sum(w * ux * uy, axis=1)
    syy = np.sum(w * uy * uy, axis=1) + float(arg5_ridge)
    det = np.maximum(1e-6, sxx * syy - sxy * sxy)
    conf = w_sum / (w_sum + 0.15)
    mdx = (w @ anc_disp[:, 0]) / w_sum
    mdy = (w @ anc_disp[:, 1]) / w_sum
    rdx = anc_disp[None, :, 0] - mdx[:, None]
    rdy = anc_disp[None, :, 1] - mdy[:, None]
    bx0 = np.sum(w * ux * rdx, axis=1)
    bx1 = np.sum(w * uy * rdx, axis=1)
    by0 = np.sum(w * ux * rdy, axis=1)
    by1 = np.sum(w * uy * rdy, axis=1)
    ax1 = (syy * bx0 - sxy * bx1) / det
    ax2 = (-sxy * bx0 + sxx * bx1) / det
    ay1 = (syy * by0 - sxy * by1) / det
    ay2 = (-sxy * by0 + sxx * by1) / det
    px = blk[:, 0] - cx
    py = blk[:, 1] - cy
    disp_c[i0:i0 + 1024, 0] = conf * (mdx + ax1 * px + ax2 * py)
    disp_c[i0:i0 + 1024, 1] = conf * (mdy + ay1 * px + ay2 * py)

  mag = np.hypot(disp_c[:, 0], disp_c[:, 1])
  sc = np.where(mag > 28.0, 28.0 / np.maximum(mag, 1e-6), 1.0)
  disp_c *= sc[:, None]

  kx = min(3, len(iy_c) - 1)
  ky = min(3, len(ix_c) - 1)
  dx_full = RectBivariateSpline(ys_l[iy_c], xs_l[ix_c], disp_c[:, 0].reshape((len(iy_c), len(ix_c))), kx=kx, ky=ky)(ys_l, xs_l).astype(np.float32)
  dy_full = RectBivariateSpline(ys_l[iy_c], xs_l[ix_c], disp_c[:, 1].reshape((len(iy_c), len(ix_c))), kx=kx, ky=ky)(ys_l, xs_l).astype(np.float32)
  gx_f, gy_f = np.meshgrid(np.arange(cw, dtype=np.float32), np.arange(ch, dtype=np.float32))
  cand_mx = cv2.remap(arg0_cur_mx, gx_f + dx_full, gy_f + dy_full, interpolation=cv2.INTER_LINEAR, borderMode=cv2.BORDER_CONSTANT, borderValue=-999.0)
  cand_my = cv2.remap(arg1_cur_my, gx_f + dx_full, gy_f + dy_full, interpolation=cv2.INTER_LINEAR, borderMode=cv2.BORDER_CONSTANT, borderValue=-999.0)
  return cand_mx, cand_my


def run_binary_icp_and_feature_matching(
  arg0_img_rgb,
  arg1_ocean_src,
  arg2_river_src,
  arg3_frame_excl_src,
  arg4_box_excl_src,
  arg5_init_state,
  arg6_src_pts,
  arg7_dst_pts,
  arg8_gcps,
  arg9_query_dst,
  arg10_r0,
  arg11_r1,
  arg12_c0,
  arg13_c1,
  arg14_ne_land,
  arg15_ne_coast,
  arg16_riv_segs,
  arg17_mode,
  arg18_args,
):
  """Dense outer-shell A->B binary feature matching + bidirectional ICP refinement with tile focus."""
  ch = arg11_r1 - arg10_r0
  cw = arg13_c1 - arg12_c0
  history = []

  def _eval(arg0_st, arg1_tag):
    o_w, l_w, r_w, e_w, ex_w, fex_w, bex_w, mx, my, vm, em = warp_binary_masks(
      arg1_ocean_src, arg2_river_src, arg3_frame_excl_src, arg4_box_excl_src, arg0_st, arg9_query_dst, ch, cw
    )
    jac = evaluate_warp_jacobian(mx, my, em, arg6_src_pts, arg7_dst_pts)
    met, ref_edges = verify_binary_alignment(
      o_w, r_w, e_w, fex_w, bex_w, em, arg14_ne_land, arg15_ne_coast, arg16_riv_segs, arg17_mode, arg18_args
    )
    return {
      "box_excl_w": bex_w,
      "edges_a": r_w if arg17_mode == "inland_river" else e_w,
      "eroded_valid": em,
      "excl_w": ex_w,
      "frame_excl_w": fex_w,
      "jac": jac,
      "map_x": mx,
      "map_y": my,
      "metrics": met,
      "ocean_w": o_w,
      "ref_edges": ref_edges,
      "river_w": r_w,
      "state": arg0_st,
      "tag": arg1_tag,
      "water_a": r_w if arg17_mode == "inland_river" else o_w,
      "water_b": ref_edges if arg17_mode == "inland_river" else (~arg14_ne_land),
    }

  best_eval = _eval(arg5_init_state, "initial")
  history.append({
    "edge_f1_3px": best_eval["metrics"]["edge_f1_3px"],
    "inliers_3px": best_eval["metrics"]["edge_recall_3px"],
    "iter": 0,
    "land_water_iou": best_eval["metrics"]["land_water_iou"],
    "max_aniso": best_eval["jac"]["max_jacobian_anisotropy"],
    "median_px": best_eval["metrics"]["coast_chamfer_median_px"],
    "p80_px": best_eval["metrics"]["coast_chamfer_p80_px"],
    "stage": "initial",
    "worst_tile_median_px": best_eval["metrics"]["worst_tile_median_px"],
  })

  if best_eval["metrics"]["ne_edge_px"] < 20 or best_eval["metrics"]["plate_edge_px"] < 15:
    return best_eval, history

  undirected = (arg17_mode == "inland_river")
  non_grat_src, non_grat_dst = [], []
  for g in arg8_gcps:
    if not GRATICULE_LABEL_RE.match(str(g.get("label") or "")):
      non_grat_src.append([float(g["img_x"]), float(g["img_y"])])
      non_grat_dst.append(lonlat_to_grid_xy(g["lon"], g["lat"], arg13_c1 > GRID_W))

  b_edges_base = best_eval["ref_edges"]
  #Phase 1: Global coarse shift + RANSAC affine/homography when plate starts globally shifted
  if best_eval["metrics"]["coast_chamfer_median_px"] > 2.2 or best_eval["metrics"]["land_water_iou"] < 0.90:
    r_glob = [
      max(float(arg18_args.max_search_px), 0.35 * max(ch, cw)),
      max(float(arg18_args.max_search_px), 24.0),
    ]
    for it_idx in range(min(arg18_args.max_match_iters, len(r_glob))):
      cur_m = best_eval["metrics"]
      if cur_m["coast_chamfer_median_px"] <= 1.6 and cur_m["land_water_iou"] >= 0.92:
        break
      rad = r_glob[it_idx]
      f_mask = cur_m.get("failing_mask")
      ka_xy, ka_norm, ka_desc = extract_edge_descriptors(best_eval["water_a"], best_eval["edges_a"], arg2_max_kpts=600, arg3_min_sep=2.0, arg4_priority_mask=f_mask)
      kb_cur_mask = b_edges_base & best_eval["eroded_valid"] & (~best_eval["excl_w"])
      kb_xy, kb_norm, kb_desc = extract_edge_descriptors(best_eval["water_b"], kb_cur_mask, arg2_max_kpts=600, arg3_min_sep=2.0, arg4_priority_mask=f_mask)
      pts_a, pts_b = match_descriptors_mutual(ka_xy, ka_norm, ka_desc, kb_xy, kb_norm, kb_desc, rad, undirected)
      candidates = []

      if it_idx == 0 and arg17_mode != "inland_river" and cur_m["coast_chamfer_median_px"] > 3.5:
        v_b = best_eval["eroded_valid"] & (~best_eval["excl_w"])
        ys_v, xs_v = np.where(b_edges_base & v_b)
        if len(xs_v) >= 25:
          s_step = max(1, len(xs_v) // 250)
          sy_s, sx_s = ys_v[::s_step], xs_v[::s_step]
          r_lim = min(80, int(round(0.30 * max(ch, cw))))
          lb_s = ndimage.gaussian_filter(arg14_ne_land.astype(np.float32), sigma=2.0)
          gyb_s, gxb_s = np.gradient(lb_s)
          nb = np.hypot(gxb_s[sy_s, sx_s], gyb_s[sy_s, sx_s])
          ok_n = nb > 0.05
          if np.count_nonzero(ok_n) >= 20:
            sy_s, sx_s = sy_s[ok_n], sx_s[ok_n]
            nx_s = gxb_s[sy_s, sx_s] / nb[ok_n]
            ny_s = gyb_s[sy_s, sx_s] / nb[ok_n]
            iy_s = np.clip(np.round(sy_s + 4.0 * ny_s).astype(np.int32), 0, ch - 1)
            ix_s = np.clip(np.round(sx_s + 4.0 * nx_s).astype(np.int32), 0, cw - 1)
            oy_s = np.clip(np.round(sy_s - 4.0 * ny_s).astype(np.int32), 0, ch - 1)
            ox_s = np.clip(np.round(sx_s - 4.0 * nx_s).astype(np.int32), 0, cw - 1)
            land_a_f = (~best_eval["water_a"]).astype(np.float32)
            best_dx, best_dy, best_gsc = 0, 0, -999.0
            for dy_g in range(-r_lim, r_lim + 1, 4):
              iy2 = iy_s + dy_g
              oy2 = oy_s + dy_g
              ok_y = (iy2 >= 0) & (iy2 < ch) & (oy2 >= 0) & (oy2 < ch)
              if np.count_nonzero(ok_y) < 15:
                continue
              for dx_g in range(-r_lim, r_lim + 1, 4):
                ix2 = ix_s[ok_y] + dx_g
                ox2 = ox_s[ok_y] + dx_g
                ok_x = (ix2 >= 0) & (ix2 < cw) & (ox2 >= 0) & (ox2 < cw)
                if np.count_nonzero(ok_x) < 15:
                  continue
                iy_f, ix_f = iy2[ok_y][ok_x], ix2[ok_x]
                oy_f, ox_f = oy2[ok_y][ok_x], ox2[ok_x]
                vm_ok = v_b[iy_f, ix_f] & v_b[oy_f, ox_f]
                if np.count_nonzero(vm_ok) < 15:
                  continue
                gsc = float(np.mean(land_a_f[iy_f[vm_ok], ix_f[vm_ok]] - land_a_f[oy_f[vm_ok], ox_f[vm_ok]])) - 0.001 * math.hypot(dx_g, dy_g)
                if gsc > best_gsc:
                  best_gsc, best_dx, best_dy = gsc, dx_g, dy_g
            if abs(best_dx) >= 2 or abs(best_dy) >= 2:
              g_samp_b = np.column_stack([arg12_c0 + sx_s, arg10_r0 + sy_s])
              g_samp_a = np.column_stack([arg12_c0 + sx_s + best_dx, arg10_r0 + sy_s + best_dy])
              g_src = predict_from_transform(best_eval["state"], g_samp_a)
              m_aff_g = fit_affine_matrix(g_samp_b, g_src)
              candidates.append((
                "global_coarse_shift",
                {"anchor_dst": g_samp_b, "anchor_src": g_src, "kind": "affine_mat", "mat": m_aff_g, "method": "affine"},
              ))

      if it_idx >= 1 and len(kb_xy) >= 20 and len(ka_xy) >= 20:
        diff_xy = ka_xy[:, None, :] - kb_xy[None, :, :]
        dist_xy = np.hypot(diff_xy[:, :, 0], diff_xy[:, :, 1])
        dot_n = ka_norm @ kb_norm.T
        if undirected:
          dot_n = np.abs(dot_n)
        d_m = np.where((dist_xy <= 16.0) & (dot_n >= 0.58), dist_xy, 1e6)
        icp_a, icp_b = [], []
        best_b_for_a = np.argmin(d_m, axis=1)
        for ia in range(len(ka_xy)):
          jb = int(best_b_for_a[ia])
          if d_m[ia, jb] <= 16.0:
            icp_a.append(ka_xy[ia])
            icp_b.append(kb_xy[jb])
        if len(icp_a) >= 12:
          pts_a = np.vstack([pts_a, np.array(icp_a, dtype=np.float64)]) if len(pts_a) > 0 else np.array(icp_a, dtype=np.float64)
          pts_b = np.vstack([pts_b, np.array(icp_b, dtype=np.float64)]) if len(pts_b) > 0 else np.array(icp_b, dtype=np.float64)

      if len(pts_a) >= 6:
        p_a_global = np.column_stack([arg12_c0 + pts_a[:, 0], arg10_r0 + pts_a[:, 1]])
        p_b_global = np.column_stack([arg12_c0 + pts_b[:, 0], arg10_r0 + pts_b[:, 1]])
        s_match = predict_from_transform(best_eval["state"], p_a_global)
        m_aff, inl_aff = cv2.estimateAffine2D(
          p_b_global.astype(np.float32), s_match.astype(np.float32),
          method=cv2.RANSAC, ransacReprojThreshold=4.5,
        )
        if m_aff is not None and inl_aff is not None and int(inl_aff.sum()) >= 6:
          mat32 = np.column_stack([m_aff[:, :2], m_aff[:, 2]]).T
          inl_mask = inl_aff.ravel().astype(bool)
          candidates.append((
            f"ransac_affine_it{it_idx + 1}",
            {"anchor_dst": p_b_global[inl_mask], "anchor_src": s_match[inl_mask], "kind": "affine_mat", "mat": mat32, "method": "affine"},
          ))
        if len(pts_a) >= 10:
          h_mat, inl_h = cv2.findHomography(
            p_b_global.astype(np.float32), s_match.astype(np.float32),
            method=cv2.RANSAC, ransacReprojThreshold=4.5,
          )
          if h_mat is not None and inl_h is not None and int(inl_h.sum()) >= 8:
            inl_mask = inl_h.ravel().astype(bool)
            candidates.append((
              f"ransac_homog_it{it_idx + 1}",
              {"anchor_dst": p_b_global[inl_mask], "anchor_src": s_match[inl_mask], "kind": "homography_mat", "mat": h_mat, "method": "homography"},
            ))

      if candidates:
        best_cand = None
        best_sc = score_alignment(best_eval["metrics"])
        for cname, cst in candidates:
          ceval = _eval(cst, cname)
          if not is_jacobian_acceptable(ceval["jac"], arg18_args.max_anisotropy):
            continue
          csc = score_alignment(ceval["metrics"])
          if csc < best_sc - 0.04:
            best_sc = csc
            best_cand = ceval
        if best_cand is not None:
          best_eval = best_cand
          history.append({
            "edge_f1_3px": best_eval["metrics"]["edge_f1_3px"],
            "inliers_3px": best_eval["metrics"]["edge_recall_3px"],
            "iter": it_idx + 1,
            "land_water_iou": best_eval["metrics"]["land_water_iou"],
            "max_aniso": best_eval["jac"]["max_jacobian_anisotropy"],
            "median_px": best_eval["metrics"]["coast_chamfer_median_px"],
            "p80_px": best_eval["metrics"]["coast_chamfer_p80_px"],
            "stage": best_eval["tag"],
            "worst_tile_median_px": best_eval["metrics"]["worst_tile_median_px"],
          })

  #Phase 2: Dense outer-shell Moving-Least-Squares (MLS) Local Affine refinement (prioritising failing tiles)
  mls_sched = [(28.0, 65.0), (18.0, 45.0), (12.0, 32.0), (8.0, 24.0), (6.0, 20.0)]
  for m_idx, (rad, sigma_px) in enumerate(mls_sched[:max(1, min(int(arg18_args.max_match_iters), len(mls_sched)))]):
    cur_m = best_eval["metrics"]
    if (
      cur_m["coast_chamfer_median_px"] <= 1.25
      and cur_m["worst_tile_median_px"] <= 2.4
      and cur_m["worst_tile_recall_3px"] >= 0.70
      and cur_m["edge_recall_3px"] >= 0.85
      and cur_m["land_water_iou"] >= 0.94
    ):
      break

    f_mask = cur_m.get("failing_mask")
    ka_xy, ka_norm, ka_desc = extract_edge_descriptors(best_eval["water_a"], best_eval["edges_a"], arg2_max_kpts=900, arg3_min_sep=1.5, arg4_priority_mask=f_mask)
    kb_cur_mask = b_edges_base & best_eval["eroded_valid"] & (~best_eval["excl_w"])
    kb_xy, kb_norm, kb_desc = extract_edge_descriptors(best_eval["water_b"], kb_cur_mask, arg2_max_kpts=900, arg3_min_sep=1.5, arg4_priority_mask=f_mask)
    if len(ka_xy) < 12 or len(kb_xy) < 12:
      break

    pa, pb = match_descriptors_mutual(ka_xy, ka_norm, ka_desc, kb_xy, kb_norm, kb_desc, rad, undirected)
    diff_xy = ka_xy[:, None, :] - kb_xy[None, :, :]
    dist_xy = np.hypot(diff_xy[:, :, 0], diff_xy[:, :, 1])
    dot_n = ka_norm @ kb_norm.T
    if undirected:
      dot_n = np.abs(dot_n)
    d_m = np.where((dist_xy <= rad) & (dot_n >= 0.58), dist_xy, 1e6)

    icp_a, icp_b = [], []
    best_b_for_a = np.argmin(d_m, axis=1)
    for ia in range(len(ka_xy)):
      jb = int(best_b_for_a[ia])
      if d_m[ia, jb] <= rad:
        icp_a.append(ka_xy[ia])
        icp_b.append(kb_xy[jb])
    best_a_for_b = np.argmin(d_m, axis=0)
    for jb in range(len(kb_xy)):
      ia = int(best_a_for_b[jb])
      if d_m[ia, jb] <= rad:
        icp_a.append(ka_xy[ia])
        icp_b.append(kb_xy[jb])

    if not icp_a and len(pa) == 0:
      continue
    icp_a_arr = np.array(icp_a, dtype=np.float64) if icp_a else np.zeros((0, 2), dtype=np.float64)
    icp_b_arr = np.array(icp_b, dtype=np.float64) if icp_b else np.zeros((0, 2), dtype=np.float64)
    pts_a = np.vstack([pa, icp_a_arr]) if len(pa) > 0 and len(icp_a_arr) > 0 else (icp_a_arr if len(icp_a_arr) > 0 else pa)
    pts_b = np.vstack([pb, icp_b_arr]) if len(pb) > 0 and len(icp_b_arr) > 0 else (icp_b_arr if len(icp_b_arr) > 0 else pb)

    cand_mx, cand_my = apply_mls_local_affine_step(best_eval["map_x"], best_eval["map_y"], pts_a, pts_b, sigma_px, arg5_ridge=500.0)
    if cand_mx is None:
      continue

    o_w, l_w, r_w, e_w, ex_w, fex_w, bex_w, _, _, vm, em = masks_from_map_xy(
      arg1_ocean_src, arg2_river_src, arg3_frame_excl_src, arg4_box_excl_src, cand_mx, cand_my
    )
    jac2 = evaluate_warp_jacobian(cand_mx, cand_my, em, arg6_src_pts, arg7_dst_pts)
    if not is_jacobian_acceptable(jac2, arg18_args.max_anisotropy):
      continue
    met2, ref_edges2 = verify_binary_alignment(
      o_w, r_w, e_w, fex_w, bex_w, em, arg14_ne_land, arg15_ne_coast, arg16_riv_segs, arg17_mode, arg18_args
    )
    prev_sc = score_alignment(best_eval["metrics"])
    new_sc = score_alignment(met2)
    if new_sc < prev_sc - 0.04:
      prev_st = best_eval["state"]
      best_eval = {
        "box_excl_w": bex_w,
        "edges_a": r_w if arg17_mode == "inland_river" else e_w,
        "eroded_valid": em,
        "excl_w": ex_w,
        "frame_excl_w": fex_w,
        "jac": jac2,
        "map_x": cand_mx,
        "map_y": cand_my,
        "metrics": met2,
        "ocean_w": o_w,
        "ref_edges": ref_edges2,
        "river_w": r_w,
        "state": {
          "anchor_dst": prev_st.get("anchor_dst", prev_st.get("dst_pts")),
          "anchor_method": prev_st.get("anchor_method", prev_st.get("method", "tps")),
          "anchor_src": prev_st.get("anchor_src", prev_st.get("src_pts")),
          "bbox_grid": [arg10_r0, arg11_r1, arg12_c0, arg13_c1],
          "kind": "mls_affine_map",
          "map_x": cand_mx,
          "map_y": cand_my,
          "method": "mls_affine",
          "smoothing": prev_st.get("smoothing", 0.5),
        },
        "tag": f"mls_aff_it{m_idx + 1}",
        "water_a": r_w if arg17_mode == "inland_river" else o_w,
        "water_b": ref_edges2 if arg17_mode == "inland_river" else (~arg14_ne_land),
      }
      history.append({
        "edge_f1_3px": met2["edge_f1_3px"],
        "inliers_3px": met2["edge_recall_3px"],
        "iter": len(history),
        "land_water_iou": met2["land_water_iou"],
        "max_aniso": jac2["max_jacobian_anisotropy"],
        "median_px": met2["coast_chamfer_median_px"],
        "p80_px": met2["coast_chamfer_p80_px"],
        "stage": best_eval["tag"],
        "worst_tile_median_px": met2["worst_tile_median_px"],
      })

  return best_eval, history


def compose_continuous_partitions(
  arg0_part_evals,
  arg1_union_grid,
  arg2_ocean_src,
  arg3_river_src,
  arg4_frame_excl_src,
  arg5_box_excl_src,
  arg6_base_src_pts,
  arg7_base_dst_pts,
  arg8_ne_land_union,
  arg9_ne_coast_union,
  arg10_riv_segs_union,
  arg11_mode,
  arg12_args,
):
  """Seamlessly feather-blends overlapping continuous partition warps (`map_x`, `map_y`) across C^1 seams."""
  ur0, ur1, uc0, uc1 = arg1_union_grid
  uch, ucw = ur1 - ur0, uc1 - uc0
  acc_mx = np.zeros((uch, ucw), dtype=np.float64)
  acc_my = np.zeros((uch, ucw), dtype=np.float64)
  acc_w = np.zeros((uch, ucw), dtype=np.float64)

  for p_info in arg0_part_evals:
    pr0, pr1, pc0, pc1 = p_info["bbox_grid"]
    bm = max(12.0, float(p_info.get("blend_margin_px", 24)))
    lr0, lr1 = pr0 - ur0, pr1 - ur0
    lc0, lc1 = pc0 - uc0, pc1 - uc0
    pch, pcw = pr1 - pr0, pc1 - pc0

    rr = np.arange(pch, dtype=np.float64)[:, None]
    cc = np.arange(pcw, dtype=np.float64)[None, :]
    d_top = rr if pr0 > ur0 else np.full((pch, 1), 1e6)
    d_bot = (pch - 1.0 - rr) if pr1 < ur1 else np.full((pch, 1), 1e6)
    d_left = cc if pc0 > uc0 else np.full((1, pcw), 1e6)
    d_right = (pcw - 1.0 - cc) if pc1 < uc1 else np.full((1, pcw), 1e6)

    d_seam = np.minimum(np.minimum(d_top, d_bot), np.minimum(d_left, d_right))
    ev = p_info["eval"]
    valid_src_m = (ev["map_x"] >= 0.0) & (ev["map_y"] >= 0.0)
    if np.any(~valid_src_m):
      d_val = ndimage.distance_transform_edt(valid_src_m)
      d_seam = np.minimum(d_seam, d_val * 2.0)
    t = np.clip(d_seam / bm, 0.0, 1.0)
    w_p = np.where(valid_src_m, 0.5 * (1.0 - np.cos(math.pi * t)) + 1e-6, 0.0)

    acc_mx[lr0:lr1, lc0:lc1] += np.where(valid_src_m, w_p * ev["map_x"].astype(np.float64), 0.0)
    acc_my[lr0:lr1, lc0:lc1] += np.where(valid_src_m, w_p * ev["map_y"].astype(np.float64), 0.0)
    acc_w[lr0:lr1, lc0:lc1] += w_p

  ok_w = acc_w > 0
  map_x = np.where(ok_w, acc_mx / np.maximum(acc_w, 1e-9), -999.0).astype(np.float32)
  map_y = np.where(ok_w, acc_my / np.maximum(acc_w, 1e-9), -999.0).astype(np.float32)

  o_w, l_w, r_w, e_w, ex_w, fex_w, bex_w, _, _, vm, em = masks_from_map_xy(
    arg2_ocean_src, arg3_river_src, arg4_frame_excl_src, arg5_box_excl_src, map_x, map_y
  )
  jac = evaluate_warp_jacobian(map_x, map_y, em, arg6_base_src_pts, arg7_base_dst_pts)
  met, ref_edges = verify_binary_alignment(
    o_w, r_w, e_w, fex_w, bex_w, em, arg8_ne_land_union, arg9_ne_coast_union, arg10_riv_segs_union, arg11_mode, arg12_args
  )
  return {
    "box_excl_w": bex_w,
    "edges_a": r_w if arg11_mode == "inland_river" else e_w,
    "eroded_valid": em,
    "excl_w": ex_w,
    "frame_excl_w": fex_w,
    "jac": jac,
    "map_x": map_x,
    "map_y": map_y,
    "metrics": met,
    "ocean_w": o_w,
    "ref_edges": ref_edges,
    "river_w": r_w,
    "state": arg0_part_evals[0]["eval"]["state"],
    "tag": f"cont_part_{len(arg0_part_evals)}",
  }


def run_continuous_grid_partition(
  arg0_img_rgb,
  arg1_ocean_src,
  arg2_river_src,
  arg3_frame_excl_src,
  arg4_box_excl_src,
  arg5_base_state,
  arg6_base_src_pts,
  arg7_base_dst_pts,
  arg8_gcps,
  arg9_full_grid,
  arg10_active_grid,
  arg11_nrows,
  arg12_ncols,
  arg13_ne_land,
  arg14_ne_coast,
  arg15_riv_segs,
  arg16_mode,
  arg17_args,
):
  """Splits active warped extent into overlapping `nrows x ncols` continuous sub-partitions and blends."""
  r0, r1, c0, c1 = arg9_full_grid
  vr0, vr1, vc0, vc1 = arg10_active_grid
  src_h, src_w = arg0_img_rgb.shape[:2]
  r_edges = np.linspace(r0 + vr0, r0 + vr1, arg11_nrows + 1, dtype=np.int32)
  c_edges = np.linspace(c0 + vc0, c0 + vc1, arg12_ncols + 1, dtype=np.int32)
  vh = vr1 - vr0
  vw = vc1 - vc0
  ov_r = max(22, int(round(0.28 * (vh / max(1, arg11_nrows))))) if arg11_nrows > 1 else 0
  ov_c = max(22, int(round(0.28 * (vw / max(1, arg12_ncols))))) if arg12_ncols > 1 else 0
  bm = float(max(24, ov_r, ov_c))

  part_items = []
  for ir in range(arg11_nrows):
    ra = r0 if ir == 0 else max(r0, int(r_edges[ir]) - ov_r)
    rb = r1 if ir == arg11_nrows - 1 else min(r1, int(r_edges[ir + 1]) + ov_r)
    for ic in range(arg12_ncols):
      ca = c0 if ic == 0 else max(c0, int(c_edges[ic]) - ov_c)
      cb = c1 if ic == arg12_ncols - 1 else min(c1, int(c_edges[ic + 1]) + ov_c)
      if rb - ra < 24 or cb - ca < 24:
        continue
      p_g = [ra, rb, ca, cb]
      pgx = np.arange(ca, cb, dtype=np.float64) + 0.5
      pgy = np.arange(ra, rb, dtype=np.float64) + 0.5
      pgxm, pgym = np.meshgrid(pgx, pgy)
      pq_dst = np.column_stack([pgxm.ravel(), pgym.ravel()])
      p_ne_l, p_ne_c, p_riv = load_ne_land_sub(arg17_args.svea_root, ra, rb, ca, cb, cb > GRID_W)
      p_gcps = sample_state_grid_gcps(arg5_base_state, p_g, src_w, src_h, cb > GRID_W)
      if len(p_gcps) < 8:
        p_gcps = list(arg8_gcps)
      pst, ps_p, pd_p, _, _, _, _, _, _ = init_transform_from_gcps(p_gcps, "auto", cb > GRID_W)
      pev, _ = run_binary_icp_and_feature_matching(
        arg0_img_rgb, arg1_ocean_src, arg2_river_src, arg3_frame_excl_src, arg4_box_excl_src,
        pst, ps_p, pd_p, arg8_gcps, pq_dst, ra, rb, ca, cb, p_ne_l, p_ne_c, p_riv, arg16_mode, arg17_args,
      )
      part_items.append({
        "bbox_grid": p_g,
        "blend_margin_px": bm,
        "eval": pev,
        "id": f"grid_r{ir + 1}c{ic + 1}",
        "src_box_px": None,
      })

  if not part_items:
    return None, []
  blended = compose_continuous_partitions(
    part_items, arg9_full_grid, arg1_ocean_src, arg2_river_src, arg3_frame_excl_src, arg4_box_excl_src,
    arg6_base_src_pts, arg7_base_dst_pts, arg13_ne_land, arg14_ne_coast, arg15_riv_segs, arg16_mode, arg17_args,
  )
  blended["tag"] = f"cont_grid_{arg11_nrows}x{arg12_ncols}"
  return blended, part_items


def write_antimeridian_hemisphere_pieces(arg0_warped_rgb, arg1_r0, arg2_r1, arg3_c0, arg4_c1, arg5_out_warped, arg6_base_meta):
  """Splits a +/-180 deg unwrapped warp into canonical [..180E] and [-180W..] raster files."""
  if not (arg3_c0 < GRID_W < arg4_c1):
    return []
  dlon = 360.0 / GRID_W
  dlat = 180.0 / GRID_H
  lat1 = 90.0 - arg1_r0 * dlat
  lat0 = 90.0 - arg2_r1 * dlat
  west_w = GRID_W - arg3_c0
  east_w = arg4_c1 - GRID_W
  stem, ext = os.path.splitext(arg5_out_warped)
  pieces = []
  specs = [
    ("west180", arg0_warped_rgb[:, :west_w], [arg1_r0, arg2_r1, arg3_c0, GRID_W], [round(-180.0 + arg3_c0 * dlon, 5), round(lat0, 5), 180.0, round(lat1, 5)]),
    ("east180", arg0_warped_rgb[:, west_w:], [arg1_r0, arg2_r1, 0, east_w], [-180.0, round(lat0, 5), round(-180.0 + east_w * dlon, 5), round(lat1, 5)]),
  ]
  for tag, arr, bgrid, bll in specs:
    if arr.shape[1] < 1:
      continue
    p_path = f"{stem}_{tag}{ext}"
    Image.fromarray(arr, mode="RGB").save(p_path, compress_level=1)
    pm = dict(arg6_base_meta)
    pm["antimeridian_side"] = tag
    pm["bbox_grid"] = bgrid
    pm["bbox_lonlat"] = bll
    pm["height_px"] = int(arr.shape[0])
    pm["width_px"] = int(arr.shape[1])
    with open(p_path + ".meta.json", "w", encoding="utf-8") as fh:
      json.dump(pm, fh, indent=2)
    pieces.append({"bbox_grid": bgrid, "bbox_lonlat": bll, "meta_path": os.path.abspath(p_path + ".meta.json"), "path": os.path.abspath(p_path), "side": tag})
  return pieces


def sample_state_grid_gcps(arg0_state, arg1_bbox_grid, arg2_src_w, arg3_src_h, arg4_unwrap=False):
  """Samples regular valid `(src, dst)` grid pairs from an existing state inside `arg1_bbox_grid`."""
  pr0, pr1, pc0, pc1 = arg1_bbox_grid
  ys = np.linspace(pr0 + 6, pr1 - 7, 6, dtype=np.float64)
  xs = np.linspace(pc0 + 6, pc1 - 7, 6, dtype=np.float64)
  gx, gy = np.meshgrid(xs, ys)
  q_dst = np.column_stack([gx.ravel(), gy.ravel()])
  pred_src = predict_from_transform(arg0_state, q_dst)
  gcps_out = []
  for idx in range(len(q_dst)):
    sx, sy = float(pred_src[idx, 0]), float(pred_src[idx, 1])
    if 2.0 <= sx <= arg2_src_w - 3.0 and 2.0 <= sy <= arg3_src_h - 3.0:
      dx, dy = float(q_dst[idx, 0]), float(q_dst[idx, 1])
      lon = -180.0 + dx * (360.0 / GRID_W)
      if not arg4_unwrap and lon > 180.0:
        lon -= 360.0
      gcps_out.append({
        "img_x": sx,
        "img_y": sy,
        "label": f"grid_init_{idx}",
        "lat": 90.0 - dy * (180.0 / GRID_H),
        "lon": lon,
      })
  return gcps_out


def bbox_lonlat_to_grid(arg0_lonlat, arg1_unwrap=False):
  """Converts `[lon0, lat0, lon1, lat1]` to integer `[r0, r1, c0, c1]` (supporting unwrapped 180 deg)."""
  lon0, lat0, lon1, lat1 = [float(v) for v in arg0_lonlat]
  if arg1_unwrap:
    if lon0 < 0.0:
      lon0 += 360.0
    if lon1 < 0.0:
      lon1 += 360.0
    if lon0 > lon1:
      lon1 += 360.0
  c0 = max(0, int(math.floor((lon0 + 180.0) * GRID_W / 360.0)))
  c1 = min((2 * GRID_W) if arg1_unwrap else GRID_W, int(math.ceil((lon1 + 180.0) * GRID_W / 360.0)))
  r0 = max(0, int(math.floor((90.0 - lat1) * GRID_H / 180.0)))
  r1 = min(GRID_H, int(math.ceil((90.0 - lat0) * GRID_H / 180.0)))
  return [r0, max(r0 + 8, r1), c0, max(c0 + 8, c1)]


def run_explicit_partitions(
  arg0_img_rgb,
  arg1_water_params,
  arg2_gcps,
  arg3_global_init_state,
  arg4_global_src_pts,
  arg5_global_dst_pts,
  arg6_args,
):
  """Executes explicit `continuous`, `discontinuous` (insets/panels), or `mixed` `partitions`."""
  parts = arg1_water_params["partitions"]
  src_h, src_w = arg0_img_rgb.shape[:2]

  part_runs = []
  all_r0, all_r1, all_c0, all_c1 = GRID_H, 0, 2 * GRID_W, 0
  cont_count = 0
  disc_count = 0

  for idx, p in enumerate(parts):
    pid = str(p.get("id") or f"part_{idx + 1}")
    p_cont = "discontinuous" if (str(p.get("continuity") or "continuous").strip().lower() == "discontinuous" or p.get("is_inset")) else "continuous"
    if p_cont == "discontinuous":
      disc_count += 1
    else:
      cont_count += 1

    p_wp = dict(arg1_water_params)
    p_wp.pop("partitions", None)
    if isinstance(p.get("water_params"), dict):
      p_wp.update(p["water_params"])
    if p.get("src_box_px"):
      p_wp["map_frame_px"] = list(p["src_box_px"])
    if p.get("src_polygon_px"):
      p_wp["src_polygon_px"] = list(p["src_polygon_px"])

    #Auto-cut out overlapping smaller inset boxes inside this panel so ocean classifier ignores inset frames
    auto_cutouts = list(p_wp.get("auto_inset_cutout_boxes_px") or [])
    if p.get("src_box_px"):
      ax0, ay0, ax1, ay1 = [float(v) for v in p["src_box_px"]]
      area_a = max(1.0, (ax1 - ax0) * (ay1 - ay0))
      for jdx, pj in enumerate(parts):
        if jdx == idx or not pj.get("src_box_px"):
          continue
        pj_disc = (str(pj.get("continuity") or "continuous").strip().lower() == "discontinuous" or pj.get("is_inset"))
        if not (p_cont == "discontinuous" or pj_disc):
          continue
        bx0, by0, bx1, by1 = [float(v) for v in pj["src_box_px"]]
        area_b = max(1.0, (bx1 - bx0) * (by1 - by0))
        if max(ax0, bx0) < min(ax1, bx1) and max(ay0, by0) < min(ay1, by1) and area_b < 0.85 * area_a:
          auto_cutouts.append([bx0, by0, bx1, by1])
    if auto_cutouts:
      p_wp["auto_inset_cutout_boxes_px"] = auto_cutouts

    pmode = str(p_wp.get("mode") or arg1_water_params.get("mode") or "coastal").strip().lower()

    if p.get("gcps") and len(p["gcps"]) >= 4:
      p_gcps = list(p["gcps"])
    else:
      tagged = [g for g in arg2_gcps if str(g.get("partition") or "") == pid]
      if len(tagged) >= 4:
        p_gcps = tagged
      elif p.get("src_polygon_px") and len(p["src_polygon_px"]) >= 3:
        poly_np = np.array(p["src_polygon_px"], dtype=np.float32)
        p_gcps = [
          g for g in arg2_gcps
          if cv2.pointPolygonTest(poly_np, (float(g["img_x"]), float(g["img_y"])), True) >= -12.0
        ]
      elif p.get("src_box_px"):
        sx0, sy0, sx1, sy1 = [float(v) for v in p["src_box_px"]]
        pad_x = 0.05 * max(10.0, sx1 - sx0)
        pad_y = 0.05 * max(10.0, sy1 - sy0)
        p_gcps = [
          g for g in arg2_gcps
          if (sx0 - pad_x) <= float(g["img_x"]) <= (sx1 + pad_x)
          and (sy0 - pad_y) <= float(g["img_y"]) <= (sy1 + pad_y)
        ]
      else:
        p_gcps = list(arg2_gcps)

    p_unwrap = detect_antimeridian_crossing(
      p_gcps if len(p_gcps) >= 4 else arg2_gcps,
      p.get("dst_bbox_lonlat"),
      bool(p.get("antimeridian") or getattr(arg6_args, "antimeridian", False)),
    )

    if p.get("dst_bbox_lonlat"):
      p_grid = bbox_lonlat_to_grid(p["dst_bbox_lonlat"], p_unwrap)
    else:
      pts_for_bb = p_gcps if len(p_gcps) >= 4 else arg2_gcps
      p_d_pts = np.array([lonlat_to_grid_xy(g["lon"], g["lat"], p_unwrap) for g in pts_for_bb], dtype=np.float64)
      pc0 = max(0, int(math.floor(float(p_d_pts[:, 0].min()) - 20)))
      pc1 = min((2 * GRID_W) if p_unwrap else GRID_W, int(math.ceil(float(p_d_pts[:, 0].max()) + 20)))
      pr0 = max(0, int(math.floor(float(p_d_pts[:, 1].min()) - 20)))
      pr1 = min(GRID_H, int(math.ceil(float(p_d_pts[:, 1].max()) + 20)))
      p_grid = [pr0, max(pr0 + 8, pr1), pc0, max(pc0 + 8, pc1)]

    pr0, pr1, pc0, pc1 = p_grid
    all_r0, all_r1 = min(all_r0, pr0), max(all_r1, pr1)
    all_c0, all_c1 = min(all_c0, pc0), max(all_c1, pc1)

    if len(p_gcps) < 4:
      if p_cont == "continuous" and arg3_global_init_state is not None:
        p_gcps = sample_state_grid_gcps(arg3_global_init_state, p_grid, src_w, src_h, p_unwrap)
      if len(p_gcps) < 4:
        raise RuntimeError(f"Partition '{pid}' has fewer than 4 GCPs ({len(p_gcps)}).")

    st_p, s_p, d_p, m_p, rms_p, in_rms_p, per_gcp_p, _, _ = init_transform_from_gcps(p_gcps, arg6_args.method, p_unwrap)
    ne_l_p, ne_c_p, riv_p = load_ne_land_sub(arg6_args.svea_root, pr0, pr1, pc0, pc1, p_unwrap)
    if p_wp.get("ocean_classes") is None and p_wp.get("river_lake_classes") is None:
      gx_t = np.arange(pc0, pc1, dtype=np.float64) + 0.5
      gy_t = np.arange(pr0, pr1, dtype=np.float64) + 0.5
      gxm_t, gym_t = np.meshgrid(gx_t, gy_t)
      q_t = np.column_stack([gxm_t.ravel(), gym_t.ravel()])
      est_wp = estimate_default_water_params(arg0_img_rgb, st_p, q_t, pr0, pr1, pc0, pc1, ne_l_p)
      for k_e, v_e in est_wp.items():
        if k_e not in p_wp:
          p_wp[k_e] = v_e

    o_s, l_s, r_s, e_s, fex_s, bex_s = classify_plate_binary_classes(arg0_img_rgb, p_wp)

    pch, pcw = pr1 - pr0, pc1 - pc0
    gx = np.arange(pc0, pc1, dtype=np.float64) + 0.5
    gy = np.arange(pr0, pr1, dtype=np.float64) + 0.5
    gxm, gym = np.meshgrid(gx, gy)
    q_dst = np.column_stack([gxm.ravel(), gym.ravel()])

    if arg6_args.coastline_match:
      ev_p, hist_p = run_binary_icp_and_feature_matching(
        arg0_img_rgb, o_s, r_s, fex_s, bex_s, st_p, s_p, d_p, p_gcps, q_dst,
        pr0, pr1, pc0, pc1, ne_l_p, ne_c_p, riv_p, pmode, arg6_args,
      )
    else:
      o_w, l_w, r_w, e_w, ex_w, fex_w, bex_w, mx, my, vm, em = warp_binary_masks(o_s, r_s, fex_s, bex_s, st_p, q_dst, pch, pcw)
      jac = evaluate_warp_jacobian(mx, my, em, s_p, d_p)
      met, ref_edges = verify_binary_alignment(o_w, r_w, e_w, fex_w, bex_w, em, ne_l_p, ne_c_p, riv_p, pmode, arg6_args)
      ev_p = {
        "box_excl_w": bex_w,
        "edges_a": r_w if pmode == "inland_river" else e_w,
        "eroded_valid": em,
        "excl_w": ex_w,
        "frame_excl_w": fex_w,
        "jac": jac,
        "map_x": mx,
        "map_y": my,
        "metrics": met,
        "ocean_w": o_w,
        "ref_edges": ref_edges,
        "river_w": r_w,
        "state": st_p,
        "tag": "initial_no_match",
      }
      hist_p = []

    anc_s = ev_p["state"].get("anchor_src", ev_p["state"].get("src_pts"))
    anc_d = ev_p["state"].get("anchor_dst", ev_p["state"].get("dst_pts"))
    p_rms = rms_p
    p_in_rms = in_rms_p
    p_meth = ev_p["state"].get("method", m_p)
    if ev_p["tag"] not in ("initial", "initial_no_match") and anc_s is not None and anc_d is not None and len(anc_s) >= 8:
      p_rms, p_in_rms, _, _ = compute_loo_errors_pts(anc_s, anc_d, None, p_meth, ev_p["state"].get("smoothing", 0.5))

    p_fails = collect_fail_reasons(p_rms, ev_p["metrics"], ev_p["jac"], arg6_args)
    part_runs.append({
      "antimeridian_unwrapped": bool(p_unwrap),
      "bbox_grid": p_grid,
      "blend_margin_px": float(p.get("blend_margin_px", 24)),
      "box_excl_src": bex_s,
      "coastline_metrics": {k: v for k, v in ev_p["metrics"].items() if k != "failing_mask"},
      "continuity": p_cont,
      "edges_src": e_s,
      "eval": ev_p,
      "exclude_boxes_px": list(p_wp.get("exclude_boxes_px") or []),
      "fail_reasons": p_fails,
      "frame_excl_src": fex_s,
      "gcps": per_gcp_p,
      "history": hist_p,
      "id": pid,
      "in_sample_rms_px": round(p_in_rms, 4),
      "is_inset": bool(p.get("is_inset")),
      "jacobian_metrics": ev_p["jac"],
      "mode": pmode,
      "ne_coast": ne_c_p,
      "ne_land": ne_l_p,
      "ocean_src": o_s,
      "ok": len(p_fails) == 0,
      "riv_segs": riv_p,
      "river_src": r_s,
      "rms_px": round(p_rms, 4),
      "src_box_px": p.get("src_box_px"),
      "z_order": int(p.get("z_order", idx if p_cont == "discontinuous" else 0)),
    })

  if cont_count > 0 and disc_count > 0:
    cont_mode = "mixed"
  elif disc_count > 0:
    cont_mode = "discontinuous"
  else:
    cont_mode = "continuous"

  union_grid = [all_r0, all_r1, all_c0, all_c1]
  uch, ucw = all_r1 - all_r0, all_c1 - all_c0
  union_unwrap = all_c1 > GRID_W or all(pr["antimeridian_unwrapped"] for pr in part_runs)
  ne_land_u, ne_coast_u, riv_segs_u = load_ne_land_sub(arg6_args.svea_root, all_r0, all_r1, all_c0, all_c1, union_unwrap)
  mode_u = str(arg1_water_params.get("mode") or "coastal").strip().lower()

  #Compute union src masks for Panel 1 display
  o_src_u, l_src_u, r_src_u, e_src_u, fex_src_u, bex_src_u = classify_plate_binary_classes(arg0_img_rgb, arg1_water_params)
  if cont_mode == "continuous":
    base_s = arg4_global_src_pts if arg4_global_src_pts is not None else part_runs[0]["eval"]["state"]["src_pts"]
    base_d = arg5_global_dst_pts if arg5_global_dst_pts is not None else part_runs[0]["eval"]["state"]["dst_pts"]
    final_eval_u = compose_continuous_partitions(
      part_runs, union_grid, o_src_u, r_src_u, fex_src_u, bex_src_u,
      base_s, base_d, ne_land_u, ne_coast_u, riv_segs_u, mode_u, arg6_args,
    )
  else:
    map_x_u = np.full((uch, ucw), -999.0, dtype=np.float32)
    map_y_u = np.full((uch, ucw), -999.0, dtype=np.float32)
    ocean_u = np.zeros((uch, ucw), dtype=bool)
    river_u = np.zeros((uch, ucw), dtype=bool)
    edges_u = np.zeros((uch, ucw), dtype=bool)
    eroded_u = np.zeros((uch, ucw), dtype=bool)
    box_excl_u = np.zeros((uch, ucw), dtype=bool)

    cont_runs = [pr for pr in part_runs if pr["continuity"] == "continuous"]
    if cont_runs:
      cb_s = cont_runs[0]["eval"]["state"]["src_pts"]
      cb_d = cont_runs[0]["eval"]["state"]["dst_pts"]
      cr0 = min(pr["bbox_grid"][0] for pr in cont_runs)
      cr1 = max(pr["bbox_grid"][1] for pr in cont_runs)
      cc0 = min(pr["bbox_grid"][2] for pr in cont_runs)
      cc1 = max(pr["bbox_grid"][3] for pr in cont_runs)
      c_nel, c_nec, c_riv = load_ne_land_sub(arg6_args.svea_root, cr0, cr1, cc0, cc1, cc1 > GRID_W)
      cev = compose_continuous_partitions(
        cont_runs, [cr0, cr1, cc0, cc1], o_src_u, r_src_u, fex_src_u, bex_src_u,
        cb_s, cb_d, c_nel, c_nec, c_riv, mode_u, arg6_args,
      )
      lr0, lr1 = cr0 - all_r0, cr1 - all_r0
      lc0, lc1 = cc0 - all_c0, cc1 - all_c0
      tk = cev["eroded_valid"] & (~cev["frame_excl_w"])
      map_x_u[lr0:lr1, lc0:lc1][tk] = cev["map_x"][tk]
      map_y_u[lr0:lr1, lc0:lc1][tk] = cev["map_y"][tk]
      ocean_u[lr0:lr1, lc0:lc1][tk] = cev["ocean_w"][tk]
      river_u[lr0:lr1, lc0:lc1][tk] = cev["river_w"][tk]
      edges_u[lr0:lr1, lc0:lc1][tk] = cev["edges_a"][tk]
      box_excl_u[lr0:lr1, lc0:lc1][tk] = cev["box_excl_w"][tk]
      eroded_u[lr0:lr1, lc0:lc1][tk] = True

    disc_runs = sorted([pr for pr in part_runs if pr["continuity"] == "discontinuous"], key=lambda x: x["z_order"])
    for pr in disc_runs:
      pr0, pr1, pc0, pc1 = pr["bbox_grid"]
      lr0, lr1 = pr0 - all_r0, pr1 - all_r0
      lc0, lc1 = pc0 - all_c0, pc1 - all_c0
      ev = pr["eval"]
      mask_take = ev["eroded_valid"] & (~ev["frame_excl_w"])
      if pr["src_box_px"]:
        sx0, sy0, sx1, sy1 = [float(v) for v in pr["src_box_px"]]
        in_box = (ev["map_x"] >= sx0) & (ev["map_x"] <= sx1) & (ev["map_y"] >= sy0) & (ev["map_y"] <= sy1)
        mask_take = mask_take & in_box
      map_x_u[lr0:lr1, lc0:lc1][mask_take] = ev["map_x"][mask_take]
      map_y_u[lr0:lr1, lc0:lc1][mask_take] = ev["map_y"][mask_take]
      ocean_u[lr0:lr1, lc0:lc1][mask_take] = ev["ocean_w"][mask_take]
      river_u[lr0:lr1, lc0:lc1][mask_take] = ev["river_w"][mask_take]
      edges_u[lr0:lr1, lc0:lc1][mask_take] = ev["edges_a"][mask_take]
      box_excl_u[lr0:lr1, lc0:lc1][mask_take] = ev["box_excl_w"][mask_take]
      eroded_u[lr0:lr1, lc0:lc1][mask_take] = True

    frame_excl_u = ~eroded_u
    met_u, ref_edges_u = verify_binary_alignment(
      ocean_u, river_u, edges_u, frame_excl_u, box_excl_u, eroded_u, ne_land_u, ne_coast_u, riv_segs_u, mode_u, arg6_args
    )
    met_u["excluded_ne_coast_px"] = sum(int(p["coastline_metrics"].get("excluded_ne_coast_px", 0)) for p in part_runs)
    tot_in_parts = sum(int(p["coastline_metrics"].get("total_inframe_ne_px", 0)) for p in part_runs)
    met_u["total_inframe_ne_px"] = max(tot_in_parts, int(met_u.get("total_inframe_ne_px", 0)))
    met_u["excluded_ne_coast_ratio"] = round(met_u["excluded_ne_coast_px"] / max(1, met_u["total_inframe_ne_px"]), 4)

    final_eval_u = {
      "box_excl_w": box_excl_u,
      "edges_a": river_u if mode_u == "inland_river" else edges_u,
      "eroded_valid": eroded_u,
      "excl_w": frame_excl_u | box_excl_u,
      "frame_excl_w": frame_excl_u,
      "jac": {
        "max_jacobian_anisotropy": max(p["jacobian_metrics"]["max_jacobian_anisotropy"] for p in part_runs),
        "max_jacobian_det_ratio": max(p["jacobian_metrics"]["max_jacobian_det_ratio"] for p in part_runs),
        "min_jacobian_det_ratio": min(p["jacobian_metrics"]["min_jacobian_det_ratio"] for p in part_runs),
      },
      "map_x": map_x_u,
      "map_y": map_y_u,
      "metrics": met_u,
      "ocean_w": ocean_u,
      "ref_edges": ref_edges_u,
      "river_w": river_u,
      "state": part_runs[0]["eval"]["state"],
      "tag": f"{cont_mode}_part_{len(part_runs)}",
    }

  return final_eval_u, part_runs, union_grid, (o_src_u, l_src_u, r_src_u, e_src_u, fex_src_u, bex_src_u), (ne_land_u, ne_coast_u, riv_segs_u), cont_mode


def render_vlm_diagnostic_overlay(
  arg0_img_rgb,
  arg1_ocean_src,
  arg2_river_src,
  arg3_edges_src,
  arg4_frame_excl_src,
  arg5_box_excl_src,
  arg6_warped_rgb,
  arg7_edges_a,
  arg8_river_a,
  arg9_ref_edges_b,
  arg10_riv_segs,
  arg11_per_gcp,
  arg12_bbox_grid,
  arg13_bbox_lonlat,
  arg14_title,
  arg15_out_path,
  arg16_max_rms,
  arg17_mode,
  arg18_local_tiles=None,
  arg19_partitions=None,
  arg20_ocean_w=None,
  arg21_ne_land=None,
  arg22_eroded_valid=None,
  arg23_excl_w=None,
  arg24_excl_coast_px=0,
  arg25_excl_boxes=None,
):
  """Renders 3-panel VLM diagnostic image with Land/Sea discrepancy, illegal mask alerts, & partitions."""
  r0, r1, c0, c1 = arg12_bbox_grid
  lon0, lat0, lon1, lat1 = arg13_bbox_lonlat
  ch, cw = r1 - r0, c1 - c0
  src_h, src_w = arg0_img_rgb.shape[:2]

  p1 = (arg0_img_rgb.astype(np.float32) / 255.0) * 0.65 + 0.25
  p1[arg1_ocean_src] = 0.55 * p1[arg1_ocean_src] + 0.45 * np.array([0.12, 0.45, 0.88], dtype=np.float32)
  p1[arg2_river_src] = np.array([0.0, 0.85, 0.95], dtype=np.float32)
  p1[arg4_frame_excl_src] = 0.35 * p1[arg4_frame_excl_src] + 0.65 * np.array([0.45, 0.45, 0.48], dtype=np.float32)
  if arg5_box_excl_src is not None and np.any(arg5_box_excl_src):
    box_tint = np.array([0.86, 0.15, 0.15], dtype=np.float32) if arg24_excl_coast_px > 0 else np.array([0.55, 0.52, 0.38], dtype=np.float32)
    p1[arg5_box_excl_src] = 0.35 * p1[arg5_box_excl_src] + 0.65 * box_tint
  ed_vis = ndimage.binary_dilation(arg3_edges_src, iterations=1) if max(src_h, src_w) > 1200 else arg3_edges_src
  p1[ed_vis] = np.array([0.92, 0.10, 0.12], dtype=np.float32)

  w_arr = arg6_warped_rgb.astype(np.float32) / 255.0
  p2 = 0.68 * w_arr + 0.32 * 1.0
  if arg17_mode != "inland_river":
    p2[arg9_ref_edges_b] = np.array([0.05, 0.05, 0.05], dtype=np.float32)

  p3 = np.ones((ch, cw, 3), dtype=np.float32) * 0.97
  if arg17_mode != "inland_river" and arg20_ocean_w is not None and arg21_ne_land is not None:
    v_d = arg22_eroded_valid if arg22_eroded_valid is not None else np.ones((ch, cw), dtype=bool)
    if arg23_excl_w is not None:
      v_d = v_d & (~arg23_excl_w)
    false_sea = arg20_ocean_w & arg21_ne_land & v_d
    false_land = (~arg20_ocean_w) & (~arg21_ne_land) & v_d
    p3[false_sea] = np.array([0.72, 0.90, 0.99], dtype=np.float32)
    p3[false_land] = np.array([0.98, 0.80, 0.90], dtype=np.float32)

  plate_e = arg8_river_a if arg17_mode == "inland_river" else arg7_edges_a
  ne_b = arg9_ref_edges_b
  dil_b = ndimage.binary_dilation(ne_b, iterations=2)
  matched_a = plate_e & dil_b
  p3[ne_b] = np.array([0.08, 0.08, 0.10], dtype=np.float32)
  p3[plate_e & (~matched_a)] = np.array([0.88, 0.10, 0.14], dtype=np.float32)
  p3[matched_a] = np.array([0.08, 0.72, 0.25], dtype=np.float32)
  if arg24_excl_coast_px > 0 and arg23_excl_w is not None and arg22_eroded_valid is not None:
    masked_ne = ne_b & arg23_excl_w & arg22_eroded_valid
    if np.any(masked_ne):
      p3[ndimage.binary_dilation(masked_ne, iterations=1)] = np.array([0.92, 0.08, 0.12], dtype=np.float32)

  mid_lat = 0.5 * (lat0 + lat1)
  px_aspect = 1.0 / max(0.30, math.cos(math.radians(mid_lat)))
  panel_ratio = cw / max(1.0, ch * px_aspect)
  if panel_ratio >= 1.55:
    fig_w = 13.5
    p_h = min(4.3, max(2.9, fig_w / max(0.65, panel_ratio)))
    fig, axes = plt.subplots(3, 1, figsize=(fig_w, 3.0 * p_h + 1.3), dpi=145)
  else:
    p_w = 5.4
    p_h = min(7.2, max(4.1, p_w / max(0.45, panel_ratio)))
    fig, axes = plt.subplots(1, 3, figsize=(3.0 * p_w + 1.0, p_h + 1.2), dpi=145)

  axes[0].imshow(np.clip(p1, 0.0, 1.0), interpolation="nearest")
  if arg24_excl_coast_px > 0 and arg25_excl_boxes:
    for bx in arg25_excl_boxes:
      if len(bx) >= 4:
        rb = mpatches.Rectangle((bx[0], bx[1]), bx[2] - bx[0], bx[3] - bx[1], fill=False, edgecolor="#dc2626", linewidth=1.6, linestyle="--")
        axes[0].add_patch(rb)
        axes[0].text(bx[0] + 6, max(16, bx[1] - 6), "ILLEGAL COAST MASK", fontsize=6.0, color="#dc2626", fontweight="bold", bbox={"boxstyle": "round,pad=0.1", "fc": "#fee2e2", "alpha": 0.9, "lw": 0.4})
  if arg19_partitions:
    for pt in arg19_partitions:
      sb = pt.get("src_box_px")
      if sb and len(sb) >= 4:
        rect = mpatches.Rectangle((sb[0], sb[1]), sb[2] - sb[0], sb[3] - sb[1], fill=False, edgecolor="#06b6d4", linewidth=1.3, linestyle="--")
        axes[0].add_patch(rect)
  axes[0].set_title(f"1. Source Binary Classes ({src_w}x{src_h}, Blue=Ocean, Red=Edge)", fontsize=8.8)
  axes[0].tick_params(labelsize=6.5)

  axes[1].imshow(np.clip(p2, 0.0, 1.0), interpolation="nearest", aspect=px_aspect)
  for rxs, rys in arg10_riv_segs:
    axes[1].plot(rxs, rys, color="#0099cc", linewidth=0.70, alpha=0.80)
  if arg19_partitions:
    for pt in arg19_partitions:
      pr0, pr1, pc0, pc1 = pt["bbox_grid"]
      rect2 = mpatches.Rectangle((pc0 - c0, pr0 - r0), pc1 - pc0, pr1 - r0 - (pr0 - r0), fill=False, edgecolor="#0891b2", linewidth=1.1, linestyle="--")
      axes[1].add_patch(rect2)
  for row in arg11_per_gcp:
    gx, gy = lonlat_to_grid_xy(row["lon"], row["lat"], c1 > GRID_W)
    px_x, px_y = gx - c0 - 0.5, gy - r0 - 0.5
    col = "#16a34a" if row["err_px"] <= arg16_max_rms else "#dc2626"
    axes[1].scatter([px_x], [px_y], s=18, c=col, edgecolors="white", linewidths=0.6, zorder=6)
    axes[1].text(
      px_x + 1.8,
      px_y - 1.8,
      f"{row['label'][:12]}({row['err_px']:.1f})",
      fontsize=5.0,
      color="black",
      bbox={"boxstyle": "round,pad=0.08", "fc": "white", "alpha": 0.72, "lw": 0.25},
      zorder=7,
    )
  axes[1].set_title("2. Blended Plate + NE 10m Coast (Black) & Rivers", fontsize=8.8)
  axes[1].axis("off")

  axes[2].imshow(np.clip(p3, 0.0, 1.0), interpolation="nearest", aspect=px_aspect)
  if arg18_local_tiles:
    for tl in arg18_local_tiles:
      if tl.get("failed"):
        tr0, tr1, tc0, tc1 = tl["bbox_local"]
        tbox = mpatches.Rectangle((tc0, tr0), tc1 - tc0, tr1 - tr0, fill=False, edgecolor="#ea580c", linewidth=1.2, linestyle="--", zorder=8)
        axes[2].add_patch(tbox)
        axes[2].text(
          tc0 + 2,
          tr0 + 8,
          f"Med={tl['med_px']:.1f} R={tl['rec_3px']*100:.0f}%\nFS={tl.get('false_sea_px', 0)} FL={tl.get('false_land_px', 0)}",
          fontsize=4.9,
          color="#9a3412",
          bbox={"boxstyle": "round,pad=0.08", "fc": "#ffedd5", "alpha": 0.85, "lw": 0.3},
          zorder=9,
        )
  axes[2].set_title("3. Edges (Blk=NE, Grn=OK, Red=Shift) & Discrepancy (Cyn=FalseSea, Mag=FalseLand)", fontsize=8.3)
  axes[2].axis("off")

  fig.suptitle(arg14_title, fontsize=9.0)
  plt.tight_layout(rect=[0.0, 0.0, 1.0, 0.94])
  os.makedirs(os.path.dirname(os.path.abspath(arg15_out_path)), exist_ok=True)
  fig.savefig(arg15_out_path, bbox_inches="tight", pad_inches=0.10)
  plt.close(fig)


def save_highres_warped_plate(arg0_img_rgb, arg1_map_x, arg2_map_y, arg3_out_warped, arg4_trace_scale, arg5_return_info=False):
  """Saves an upscaled native-resolution warped plate (`<stem>_hr.png`) normalised to source image resolution (up to 2400 px)."""
  #Convert from parameters
  img_rgb = arg0_img_rgb
  map_x = arg1_map_x
  map_y = arg2_map_y
  out_warped = arg3_out_warped
  req_scale = int(arg4_trace_scale) if arg4_trace_scale is not None else 0
  return_info = bool(arg5_return_info)

  #Declare local instance variables.
  ch, cw = map_x.shape[:2]
  dmx_x = np.abs(np.diff(map_x, axis=1))
  dmy_y = np.abs(np.diff(map_y, axis=0))
  samples = []
  src_h, src_w = img_rgb.shape[:2]
  vx = (map_x[:, :-1] >= 0.0) & (map_x[:, :-1] < src_w - 1) & (map_x[:, 1:] >= 0.0) & (map_x[:, 1:] < src_w - 1)
  vy = (map_y[:-1, :] >= 0.0) & (map_y[:-1, :] < src_h - 1) & (map_y[1:, :] >= 0.0) & (map_y[1:, :] < src_h - 1)

  if np.any(vx):
    samples.append(dmx_x[vx])
  if np.any(vy):
    samples.append(dmy_y[vy])
  all_steps = np.concatenate(samples) if samples else np.empty((0,), dtype=np.float32)
  src_scale = float(np.median(all_steps)) if all_steps.size >= 16 else 1.0

  native_s = max(2, int(round(src_scale)))
  if req_scale <= 0:
    s = min(16, native_s)
  else:
    s = max(1, min(16, req_scale))
  stem, ext = os.path.splitext(out_warped)
  wf_path = f"{stem}_warp_field.npz"
  os.makedirs(os.path.dirname(os.path.abspath(wf_path)), exist_ok=True)
  while s > 1 and max(ch * s, cw * s) > 2400:
    s -= 1
  if s <= 1:
    np.savez_compressed(
      wf_path,
      map_x=map_x.astype(np.float32),
      map_y=map_y.astype(np.float32),
      scale=np.int32(1),
      src_w=np.int32(src_w),
      src_h=np.int32(src_h),
    )
    #Return statement
    if return_info:
      return {
        "hr_height_px": int(ch),
        "hr_scale": 1,
        "hr_warped_path": None,
        "hr_width_px": int(cw),
        "native_resolution_normalised": bool(native_s <= 1),
        "native_src_px_per_grid_px": round(src_scale, 3),
        "warp_field_path": os.path.abspath(wf_path),
      }
    return None, 1

  valid_lr = (map_x >= 0.0) & (map_y >= 0.0) & (map_x < float(src_w)) & (map_y < float(src_h))
  if np.any(valid_lr):
    nl_v, lbl_v, st_v, _ = cv2.connectedComponentsWithStats(valid_lr.astype(np.uint8), connectivity=8)
    if nl_v > 2:
      v_areas = st_v[1:, cv2.CC_STAT_AREA]
      max_va = int(np.max(v_areas))
      keep_v = np.zeros(nl_v, dtype=bool)
      for ci in range(1, nl_v):
        cx, cy, cw_c, ch_c, ca = [int(v) for v in st_v[ci, :5]]
        touches_edge = (cx <= 1) or (cy <= 1) or ((cx + cw_c) >= (cw - 1)) or ((cy + ch_c) >= (ch - 1))
        if ca >= max(16, int(0.02 * max_va)) or (not touches_edge and min(cw_c, ch_c) > 4):
          keep_v[ci] = True
      valid_lr = keep_v[lbl_v]
  if not np.any(valid_lr):
    np.savez_compressed(
      wf_path,
      map_x=map_x.astype(np.float32),
      map_y=map_y.astype(np.float32),
      scale=np.int32(1),
      src_w=np.int32(src_w),
      src_h=np.int32(src_h),
    )
    #Return statement
    if return_info:
      return {
        "hr_height_px": int(ch),
        "hr_scale": 1,
        "hr_warped_path": None,
        "hr_width_px": int(cw),
        "native_resolution_normalised": False,
        "native_src_px_per_grid_px": round(src_scale, 3),
        "warp_field_path": os.path.abspath(wf_path),
      }
    return None, 1

  _, idx = ndimage.distance_transform_edt(~valid_lr, return_indices=True)
  mx_clean = np.where(valid_lr, map_x, map_x[idx[0], idx[1]]).astype(np.float32)
  my_clean = np.where(valid_lr, map_y, map_y[idx[0], idx[1]]).astype(np.float32)

  hr_w = cw * s
  hr_h = ch * s
  hr_mx = cv2.resize(mx_clean, (hr_w, hr_h), interpolation=cv2.INTER_LINEAR)
  hr_my = cv2.resize(my_clean, (hr_w, hr_h), interpolation=cv2.INTER_LINEAR)
  hr_valid = cv2.resize(valid_lr.astype(np.uint8), (hr_w, hr_h), interpolation=cv2.INTER_NEAREST) > 0
  hr_mx[~hr_valid] = -999.0
  hr_my[~hr_valid] = -999.0
  np.savez_compressed(
    wf_path,
    map_x=hr_mx.astype(np.float32),
    map_y=hr_my.astype(np.float32),
    scale=np.int32(s),
    src_w=np.int32(src_w),
    src_h=np.int32(src_h),
  )

  hr_rgb = warp_rgb_preserving_thin_lines(img_rgb, hr_mx, hr_my)
  hr_path = f"{stem}_hr{ext}"
  os.makedirs(os.path.dirname(os.path.abspath(hr_path)), exist_ok=True)
  Image.fromarray(hr_rgb, mode="RGB").save(hr_path, compress_level=1)

  #Return statement
  if return_info:
    return {
      "hr_height_px": int(hr_h),
      "hr_scale": int(s),
      "hr_warped_path": os.path.abspath(hr_path),
      "hr_width_px": int(hr_w),
      "native_resolution_normalised": True,
      "native_src_px_per_grid_px": round(src_scale, 3),
      "warp_field_path": os.path.abspath(wf_path),
    }
  return os.path.abspath(hr_path), int(s)


def warp_rgb_preserving_thin_lines(arg0_img_rgb, arg1_map_x, arg2_map_y):
  """Warps RGB plate while anti-aliasing colour fills and preserving thin dark-ink boundaries under heavy downsampling."""
  #Convert from parameters
  img_rgb = arg0_img_rgb
  map_x = arg1_map_x
  map_y = arg2_map_y

  #Declare local instance variables.
  dmx_x = np.abs(np.diff(map_x, axis=1))
  dmy_y = np.abs(np.diff(map_y, axis=0))
  samples = []
  src_h, src_w = img_rgb.shape[:2]
  vx = (map_x[:, :-1] >= 0.0) & (map_x[:, :-1] < src_w - 1) & (map_x[:, 1:] >= 0.0) & (map_x[:, 1:] < src_w - 1)
  vy = (map_y[:-1, :] >= 0.0) & (map_y[:-1, :] < src_h - 1) & (map_y[1:, :] >= 0.0) & (map_y[1:, :] < src_h - 1)

  if np.any(vx):
    samples.append(dmx_x[vx])
  if np.any(vy):
    samples.append(dmy_y[vy])
  all_steps = np.concatenate(samples) if samples else np.empty((0,), dtype=np.float32)
  scale = float(np.median(all_steps)) if all_steps.size >= 16 else 1.0

  if scale <= 1.8:
    #Return statement
    return cv2.remap(
      img_rgb,
      map_x,
      map_y,
      interpolation=cv2.INTER_LINEAR,
      borderMode=cv2.BORDER_CONSTANT,
      borderValue=(255, 255, 255),
    )

  sigma = min(5.5, 0.42 * scale)
  img_aa = cv2.GaussianBlur(img_rgb, (0, 0), sigmaX=sigma, sigmaY=sigma)
  gray = cv2.cvtColor(img_rgb, cv2.COLOR_RGB2GRAY)
  k_bh = max(3, min(15, int(round(scale * 1.15)) | 1))
  blackhat = cv2.morphologyEx(
    gray,
    cv2.MORPH_BLACKHAT,
    cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (k_bh, k_bh)),
  )
  k_min = max(3, min(9, int(round(scale * 0.55)) | 1))
  kern_min = cv2.getStructuringElement(cv2.MORPH_ELLIPSE, (k_min, k_min))
  img_dark = cv2.erode(img_rgb, kern_min)
  bh_max = cv2.dilate(blackhat, kern_min)

  w_ink = np.clip((bh_max.astype(np.float32) - 24.0) / 56.0, 0.0, 0.78)[:, :, None]
  img_pre = np.clip(
    img_aa.astype(np.float32) * (1.0 - w_ink) + img_dark.astype(np.float32) * w_ink,
    0.0,
    255.0,
  ).astype(np.uint8)

  #Return statement
  return cv2.remap(
    img_pre,
    map_x,
    map_y,
    interpolation=cv2.INTER_LINEAR,
    borderMode=cv2.BORDER_CONSTANT,
    borderValue=(255, 255, 255),
  )


def main():
  """CLI entrypoint for VLM-driven dense binary coastline georeferencing & partition verification."""
  vge.assert_standardised_runtime()
  parser = argparse.ArgumentParser(description="Warp historical plate to SVEA WGS84 grid via VLM-tuned dense binary coastline matching.")
  parser.add_argument("--image", required=True, help="Input historical plate PNG/JPG path.")
  parser.add_argument("--gcps", required=True, help="JSON file with plate_id, year, and >=8 gcps.")
  parser.add_argument("--out-warped", required=True, help="Output warped RGB PNG path.")
  parser.add_argument("--out-overlay", required=True, help="Output 3-panel VLM diagnostic overlay PNG path.")
  parser.add_argument("--out-report", required=True, help="Output GCP + binary coastline/tile/Jacobian JSON report path.")
  parser.add_argument("--water-params", default="", help="Optional tunable JSON defining classes, boxes, or continuous/discontinuous partitions.")
  parser.add_argument("--method", choices=["auto", "affine", "tps", "homography"], default="auto")
  parser.add_argument("--bbox", default="", help="Optional lon0,lat0,lon1,lat1 override.")
  parser.add_argument("--max-rms", type=float, default=2.5, help="Maximum permitted LOO RMS in SVEA grid px.")
  parser.add_argument("--coastline-match", dest="coastline_match", action="store_true", default=True, help="Enable dense binary coastline matching (default ON).")
  parser.add_argument("--no-coastline-match", dest="coastline_match", action="store_false", help="Disable matching (verification still enforced).")
  parser.add_argument("--auto-partition", dest="auto_partition", action="store_true", default=True, help="Auto-split failing large warps into 2 continuous partitions (default ON).")
  parser.add_argument("--no-auto-partition", dest="auto_partition", action="store_false", help="Disable automatic continuous sub-partition fallback.")
  parser.add_argument("--max-match-iters", type=int, default=6, help="Maximum iterative refinement iterations.")
  parser.add_argument("--max-search-px", type=int, default=36, help="Maximum A->B edge search radius in SVEA grid px.")
  parser.add_argument("--max-coast-median", type=float, default=2.5, help="Max allowed global Chamfer median edge shift (px).")
  parser.add_argument("--max-coast-p80", type=float, default=4.8, help="Max allowed global Chamfer P80 edge shift (px).")
  parser.add_argument("--min-coast-inliers", type=float, default=0.65, help="Min global NE edge recall within 3.0 px.")
  parser.add_argument("--min-edge-f1", type=float, default=0.55, help="Min global binary edge F1 within 3.0 px.")
  parser.add_argument("--min-land-iou", type=float, default=0.85, help="Min balanced Land/Water mIoU when coastal.")
  parser.add_argument("--max-local-median", type=float, default=3.5, help="Max allowed Chamfer median inside any active coastal tile.")
  parser.add_argument("--min-local-recall", type=float, default=0.45, help="Min allowed 3px recall inside any active coastal tile.")
  parser.add_argument("--tile-size-px", type=int, default=80, help="Local verification tile size in SVEA grid px.")
  parser.add_argument("--max-anisotropy", type=float, default=2.5, help="Max relative Jacobian anisotropy vs affine.")
  parser.add_argument("--max-excluded-coast-ratio", type=float, default=0.015, help="Max allowed ratio of NE coastline covered by exclude_boxes_px.")
  parser.add_argument("--max-excluded-coast-px", type=int, default=6, help="Max allowed NE coastline pixels covered by exclude_boxes_px.")
  parser.add_argument("--antimeridian", dest="antimeridian", action="store_true", default=None, help="Force +/-180 deg antimeridian unwrapping + west/east split.")
  parser.add_argument("--no-antimeridian", dest="antimeridian", action="store_false", help="Disable automatic antimeridian unwrapping.")
  parser.add_argument("--partition-grid", default="", help="Optional continuous RxC segmentation grid (e.g. 2x2, 3x2) for heavily warped plates.")
  parser.add_argument("--save-pieces", action="store_true", default=False, help="Always write per-piece warped rasters and 3-panel overlays when partitioned.")
  parser.add_argument("--trace-scale", type=int, default=0, help="High-res warped plate multiplier; 0=auto native source plate resolution (up to 2400 px max dim).")
  parser.add_argument("--svea-root", default=os.path.abspath(os.path.join(os.path.dirname(__file__), "../../../../..")))
  args = parser.parse_args()

  with open(args.gcps, "r", encoding="utf-8-sig") as fh:
    gcp_doc = json.load(fh)
  gcps = gcp_doc.get("gcps", []) if isinstance(gcp_doc, dict) else list(gcp_doc)

  img_rgb = np.array(Image.open(args.image).convert("RGB"), dtype=np.uint8)
  src_h, src_w = img_rgb.shape[:2]

  if args.water_params and os.path.exists(args.water_params):
    with open(args.water_params, "r", encoding="utf-8-sig") as fh:
      water_params = json.load(fh)
  else:
    water_params = None

  #Merge partition specs if supplied on GCP doc
  if isinstance(gcp_doc, dict) and isinstance(gcp_doc.get("partitions"), list) and len(gcp_doc["partitions"]) >= 2:
    if water_params is None:
      water_params = {"partitions": gcp_doc["partitions"]}
    elif not isinstance(water_params.get("partitions"), list) or len(water_params["partitions"]) < 2:
      water_params["partitions"] = gcp_doc["partitions"]

  explicit_parts = water_params.get("partitions") if (water_params and isinstance(water_params.get("partitions"), list) and len(water_params["partitions"]) >= 2) else None
  has_discont = bool(explicit_parts and any(str(p.get("continuity") or "continuous").strip().lower() == "discontinuous" or p.get("is_inset") for p in explicit_parts))

  if not explicit_parts and len(gcps) < 8:
    print(f"[gcp_georef_warp] Need >= 8 GCPs, got {len(gcps)}.", file=sys.stderr)
    sys.exit(1)

  grat_count = sum(1 for g in gcps if GRATICULE_LABEL_RE.match(str(g.get("label") or "")))
  graticule_only_input = (grat_count / max(1, len(gcps))) >= 0.70

  bbox_req = None
  if args.bbox:
    bbox_req = [float(x) for x in args.bbox.split(",")]
  if args.antimeridian is False:
    unwrap_antimeridian = False
  elif args.antimeridian is True:
    unwrap_antimeridian = True
  elif not has_discont:
    unwrap_antimeridian = detect_antimeridian_crossing(gcps, bbox_req, False)
  else:
    unwrap_antimeridian = False

  if has_discont:
    init_state, src_pts, dst_pts, init_method, rms_px, in_sample_rms_px, per_gcp, worst, per_method_loo = (
      None, None, None, "partitioned", 0.0, 0.0, [], None, {}
    )
    r0, r1, c0, c1 = 0, GRID_H, 0, GRID_W
    lon0, lat0, lon1, lat1 = -180.0, -90.0, 180.0, 90.0
  else:
    init_state, src_pts, dst_pts, init_method, rms_px, in_sample_rms_px, per_gcp, worst, per_method_loo = init_transform_from_gcps(
      gcps, args.method, unwrap_antimeridian
    )
    if bbox_req is not None:
      lon0, lat0, lon1, lat1 = bbox_req
      r0, r1, c0, c1 = bbox_lonlat_to_grid(bbox_req, unwrap_antimeridian)
    else:
      corners_src = np.array([[0, 0], [src_w - 1, 0], [src_w - 1, src_h - 1], [0, src_h - 1]], dtype=np.float64)
      pred_corners = fit_forward_src_to_dst(src_pts, dst_pts, corners_src, init_method)
      all_gx = np.concatenate([dst_pts[:, 0], pred_corners[:, 0]])
      all_gy = np.concatenate([dst_pts[:, 1], pred_corners[:, 1]])
      pad_px = max(24, int(args.max_search_px)) if args.coastline_match else 18
      c0 = max(0, int(math.floor(max(float(dst_pts[:, 0].min()) - 48, float(all_gx.min())) - pad_px)))
      c1 = min((2 * GRID_W) if unwrap_antimeridian else GRID_W, int(math.ceil(min(float(dst_pts[:, 0].max()) + 48, float(all_gx.max())) + pad_px)))
      r0 = max(0, int(math.floor(max(float(dst_pts[:, 1].min()) - 48, float(all_gy.min())) - pad_px)))
      r1 = min(GRID_H, int(math.ceil(min(float(dst_pts[:, 1].max()) + 48, float(all_gy.max())) + pad_px)))
    lon0 = -180.0 + c0 * (360.0 / GRID_W)
    lon1 = -180.0 + c1 * (360.0 / GRID_W)
    lat1 = 90.0 - r0 * (180.0 / GRID_H)
    lat0 = 90.0 - r1 * (180.0 / GRID_H)

    ch, cw = max(1, r1 - r0), max(1, c1 - c0)
    grid_x = np.arange(c0, c1, dtype=np.float64) + 0.5
    grid_y = np.arange(r0, r1, dtype=np.float64) + 0.5
    gx_m, gy_m = np.meshgrid(grid_x, grid_y)
    query_dst = np.column_stack([gx_m.ravel(), gy_m.ravel()])

    ne_land_sub, ne_coast_mask, riv_segs = load_ne_land_sub(args.svea_root, r0, r1, c0, c1, unwrap_antimeridian)
    if water_params is None:
      water_params = estimate_default_water_params(img_rgb, init_state, query_dst, r0, r1, c0, c1, ne_land_sub)

  mode = str(water_params.get("mode") or "coastal").strip().lower()
  part_reports = []
  part_runs = []
  part_mode = "single"
  match_history = []

  if explicit_parts is not None:
    final_eval, part_runs, union_grid, src_masks, b_masks, cont_mode = run_explicit_partitions(
      img_rgb, water_params, gcps, init_state, src_pts, dst_pts, args
    )
    r0, r1, c0, c1 = union_grid
    ch, cw = r1 - r0, c1 - c0
    unwrap_antimeridian = c1 > GRID_W or any(pr.get("antimeridian_unwrapped") for pr in part_runs)
    lon0 = -180.0 + c0 * (360.0 / GRID_W)
    lon1 = -180.0 + c1 * (360.0 / GRID_W)
    lat1 = 90.0 - r0 * (180.0 / GRID_H)
    lat0 = 90.0 - r1 * (180.0 / GRID_H)
    ocean_src, land_src, river_src, edges_src, frame_excl_src, box_excl_src = src_masks
    excl_src = frame_excl_src | box_excl_src
    ne_land_sub, ne_coast_mask, riv_segs = b_masks
    part_mode = cont_mode
    if has_discont:
      rms_px = max((pr["rms_px"] for pr in part_runs), default=0.0)
      in_sample_rms_px = max((pr["in_sample_rms_px"] for pr in part_runs), default=0.0)
      per_gcp = [row for pr in part_runs for row in pr.get("gcps", [])]
      worst = max(per_gcp, key=lambda r: r["err_px"]) if per_gcp else None
      method_used = part_mode
    for pr in part_runs:
      part_reports.append({
        "antimeridian_unwrapped": pr.get("antimeridian_unwrapped", False),
        "bbox_grid": pr["bbox_grid"],
        "coastline_metrics": pr["coastline_metrics"],
        "continuity": pr.get("continuity", "continuous"),
        "fail_reasons": pr["fail_reasons"],
        "id": pr["id"],
        "is_inset": pr.get("is_inset", False),
        "jacobian_metrics": pr["jacobian_metrics"],
        "ok": pr["ok"],
        "rms_px": pr["rms_px"],
        "src_box_px": pr["src_box_px"],
      })
  else:
    ocean_src, land_src, river_src, edges_src, frame_excl_src, box_excl_src = classify_plate_binary_classes(img_rgb, water_params)
    excl_src = frame_excl_src | box_excl_src

    req_grid = None
    if args.partition_grid and "x" in args.partition_grid.lower():
      p_rc = args.partition_grid.lower().split("x")
      req_grid = (max(1, int(p_rc[0])), max(1, int(p_rc[1])))
    elif isinstance(water_params.get("partition_grid"), (list, tuple)) and len(water_params["partition_grid"]) >= 2:
      req_grid = (max(1, int(water_params["partition_grid"][0])), max(1, int(water_params["partition_grid"][1])))

    if req_grid is not None and (req_grid[0] * req_grid[1]) >= 2:
      blended_g, g_parts = run_continuous_grid_partition(
        img_rgb, ocean_src, river_src, frame_excl_src, box_excl_src,
        init_state, src_pts, dst_pts, gcps, [r0, r1, c0, c1], [0, ch, 0, cw],
        req_grid[0], req_grid[1], ne_land_sub, ne_coast_mask, riv_segs, mode, args,
      )
      final_eval = blended_g
      part_mode = f"grid_{req_grid[0]}x{req_grid[1]}"
      for gp in g_parts:
        part_reports.append({
          "bbox_grid": gp["bbox_grid"],
          "coastline_metrics": {k: v for k, v in gp["eval"]["metrics"].items() if k != "failing_mask"},
          "id": gp["id"],
          "jacobian_metrics": gp["eval"]["jac"],
          "src_box_px": None,
        })
    elif args.coastline_match:
      final_eval, match_history = run_binary_icp_and_feature_matching(
        img_rgb, ocean_src, river_src, frame_excl_src, box_excl_src, init_state, src_pts, dst_pts, gcps, query_dst,
        r0, r1, c0, c1, ne_land_sub, ne_coast_mask, riv_segs, mode, args,
      )
      #Check automatic continuous spatial partitioning (2-way -> escalating 2x2) if plate still fails gates
      cur_fails = collect_fail_reasons(rms_px, final_eval["metrics"], final_eval["jac"], args)
      need_part = any(f in ("COAST_MEDIAN_EXCEEDED", "COAST_P80_EXCEEDED", "LOCAL_TILE_MEDIAN_EXCEEDED", "LOCAL_TILE_RECALL_LOW") for f in cur_fails)
      if args.auto_partition and need_part:
        ys_v, xs_v = np.where(final_eval["eroded_valid"] & (~final_eval["excl_w"]))
        if len(ys_v) >= 200:
          vr0, vr1 = int(ys_v.min()), int(ys_v.max()) + 1
          vc0, vc1 = int(xs_v.min()), int(xs_v.max()) + 1
          vh, vw = vr1 - vr0, vc1 - vc0
          if max(vh, vw) >= 140:
            base_sc = score_alignment(final_eval["metrics"])
            nr, nc = (2, 1) if vh >= vw else (1, 2)
            blended_ev, auto_parts = run_continuous_grid_partition(
              img_rgb, ocean_src, river_src, frame_excl_src, box_excl_src,
              final_eval["state"], src_pts, dst_pts, gcps, [r0, r1, c0, c1], [vr0, vr1, vc0, vc1],
              nr, nc, ne_land_sub, ne_coast_mask, riv_segs, mode, args,
            )
            if blended_ev is not None and is_jacobian_acceptable(blended_ev["jac"], args.max_anisotropy) and score_alignment(blended_ev["metrics"]) < base_sc - 0.15:
              final_eval = blended_ev
              part_mode = "auto_continuous"
              base_sc = score_alignment(final_eval["metrics"])
              part_reports = [
                {
                  "bbox_grid": ap["bbox_grid"],
                  "coastline_metrics": {k: v for k, v in ap["eval"]["metrics"].items() if k != "failing_mask"},
                  "id": ap["id"],
                  "jacobian_metrics": ap["eval"]["jac"],
                  "src_box_px": None,
                }
                for ap in auto_parts
              ]
            #Escalate to 2x2 continuous segmentation if still failing and dimensions permit
            rem_fails = collect_fail_reasons(rms_px, final_eval["metrics"], final_eval["jac"], args)
            if any(f in ("COAST_MEDIAN_EXCEEDED", "COAST_P80_EXCEEDED", "LOCAL_TILE_MEDIAN_EXCEEDED", "LOCAL_TILE_RECALL_LOW") for f in rem_fails) and vh >= 120 and vw >= 120:
              blended_2x2, parts_2x2 = run_continuous_grid_partition(
                img_rgb, ocean_src, river_src, frame_excl_src, box_excl_src,
                final_eval["state"], src_pts, dst_pts, gcps, [r0, r1, c0, c1], [vr0, vr1, vc0, vc1],
                2, 2, ne_land_sub, ne_coast_mask, riv_segs, mode, args,
              )
              if blended_2x2 is not None and is_jacobian_acceptable(blended_2x2["jac"], args.max_anisotropy) and score_alignment(blended_2x2["metrics"]) < base_sc - 0.10:
                final_eval = blended_2x2
                part_mode = "auto_continuous_2x2"
                part_reports = [
                  {
                    "bbox_grid": ap["bbox_grid"],
                    "coastline_metrics": {k: v for k, v in ap["eval"]["metrics"].items() if k != "failing_mask"},
                    "id": ap["id"],
                    "jacobian_metrics": ap["eval"]["jac"],
                    "src_box_px": None,
                  }
                  for ap in parts_2x2
                ]
    else:
      o_w, l_w, r_w, e_w, ex_w, fex_w, bex_w, mx, my, vm, em = warp_binary_masks(
        ocean_src, river_src, frame_excl_src, box_excl_src, init_state, query_dst, ch, cw
      )
      jac = evaluate_warp_jacobian(mx, my, em, src_pts, dst_pts)
      met, ref_edges = verify_binary_alignment(o_w, r_w, e_w, fex_w, bex_w, em, ne_land_sub, ne_coast_mask, riv_segs, mode, args)
      final_eval = {
        "box_excl_w": bex_w,
        "edges_a": r_w if mode == "inland_river" else e_w,
        "eroded_valid": em,
        "excl_w": ex_w,
        "frame_excl_w": fex_w,
        "jac": jac,
        "map_x": mx,
        "map_y": my,
        "metrics": met,
        "ocean_w": o_w,
        "ref_edges": ref_edges,
        "river_w": r_w,
        "state": init_state,
        "tag": "initial_no_match",
      }
      match_history = [{
        "edge_f1_3px": met["edge_f1_3px"],
        "inliers_3px": met["edge_recall_3px"],
        "iter": 0,
        "land_water_iou": met["land_water_iou"],
        "max_aniso": jac["max_jacobian_anisotropy"],
        "median_px": met["coast_chamfer_median_px"],
        "p80_px": met["coast_chamfer_p80_px"],
        "stage": "initial_no_match",
        "worst_tile_median_px": met["worst_tile_median_px"],
      }]

  final_state = final_eval["state"]
  method_used = final_state.get("method", init_method) if not has_discont else part_mode
  warped_rgb = warp_rgb_preserving_thin_lines(img_rgb, final_eval["map_x"], final_eval["map_y"])

  coast_metrics_full = final_eval["metrics"]
  local_tiles = coast_metrics_full.get("local_tiles", [])
  coast_summary = {k: v for k, v in coast_metrics_full.items() if k != "failing_mask"}
  jac_metrics = final_eval["jac"]

  if not has_discont:
    anchor_src = final_state.get("anchor_src", final_state.get("src_pts"))
    anchor_dst = final_state.get("anchor_dst", final_state.get("dst_pts"))
    if final_eval["tag"] not in ("initial", "initial_no_match") and anchor_src is not None and anchor_dst is not None and len(anchor_src) >= 8:
      anchor_method = final_state.get("anchor_method", method_used)
      rms_px, in_sample_rms_px, _, _ = compute_loo_errors_pts(
        anchor_src, anchor_dst, None, anchor_method, final_state.get("smoothing", 0.5)
      )

  fail_reasons = collect_fail_reasons(rms_px, coast_metrics_full, jac_metrics, args)
  if part_mode in ("discontinuous", "mixed"):
    for pr in part_reports:
      for fr in pr.get("fail_reasons", []):
        tag_f = f"PART_{pr['id']}_{fr}"
        if tag_f not in fail_reasons:
          fail_reasons.append(tag_f)

  gate_ok = len(fail_reasons) == 0
  plate_id = gcp_doc.get("plate_id", os.path.basename(args.image)) if isinstance(gcp_doc, dict) else os.path.basename(args.image)

  os.makedirs(os.path.dirname(os.path.abspath(args.out_warped)), exist_ok=True)
  Image.fromarray(warped_rgb, mode="RGB").save(args.out_warped, compress_level=1)
  hr_info = save_highres_warped_plate(img_rgb, final_eval["map_x"], final_eval["map_y"], args.out_warped, args.trace_scale, arg5_return_info=True)
  hr_warped_path = hr_info["hr_warped_path"]
  hr_scale = hr_info["hr_scale"]

  water_params_out = args.out_report + ".water_params.json"
  os.makedirs(os.path.dirname(os.path.abspath(args.out_report)), exist_ok=True)
  with open(water_params_out, "w", encoding="utf-8") as fh:
    json.dump(water_params, fh, indent=2)

  meta_out = {
    "antimeridian_unwrapped": bool(unwrap_antimeridian and c0 < GRID_W < c1),
    "bbox_grid": [r0, r1, c0, c1],
    "bbox_lonlat": [round(lon0, 5), round(lat0, 5), round(lon1, 5), round(lat1, 5)],
    "coastline_metrics": coast_summary,
    "fail_reasons": fail_reasons,
    "graticule_only_input": graticule_only_input,
    "height_px": ch,
    "hr_height_px": hr_info["hr_height_px"],
    "hr_scale": hr_scale,
    "hr_warped_path": hr_warped_path,
    "hr_width_px": hr_info["hr_width_px"],
    "in_sample_rms_px": round(in_sample_rms_px, 4),
    "jacobian_metrics": jac_metrics,
    "loo_rms_px": round(rms_px, 4),
    "matching_history": match_history,
    "method": args.method,
    "method_used": method_used,
    "native_resolution_normalised": hr_info["native_resolution_normalised"],
    "native_src_px_per_grid_px": hr_info["native_src_px_per_grid_px"],
    "ok": gate_ok,
    "partition_count": len(part_reports),
    "partition_mode": part_mode,
    "partitions": part_reports,
    "per_method_loo_rms": per_method_loo,
    "plate_id": plate_id,
    "source_image": os.path.abspath(args.image),
    "warp_field_path": hr_info.get("warp_field_path"),
    "water_params_path": os.path.abspath(water_params_out),
    "width_px": cw,
    "year": gcp_doc.get("year") if isinstance(gcp_doc, dict) else None,
  }
  anti_pieces = write_antimeridian_hemisphere_pieces(warped_rgb, r0, r1, c0, c1, args.out_warped, meta_out) if (unwrap_antimeridian and c0 < GRID_W < c1) else []
  if anti_pieces:
    meta_out["antimeridian_hemisphere_pieces"] = anti_pieces

  #Emit per-piece warped rasters and 3-panel overlays when requested or when discontinuous pieces are sparse
  sum_piece_area = sum((pr["bbox_grid"][1] - pr["bbox_grid"][0]) * (pr["bbox_grid"][3] - pr["bbox_grid"][2]) for pr in part_runs)
  need_save_pieces = bool(part_runs and (args.save_pieces or (has_discont and (ch * cw > 2.2 * max(1, sum_piece_area)))))
  piece_files = []
  if need_save_pieces:
    w_stem, w_ext = os.path.splitext(args.out_warped)
    o_stem, o_ext = os.path.splitext(args.out_overlay)
    dlon = 360.0 / GRID_W
    dlat = 180.0 / GRID_H
    for pr in part_runs:
      safe_id = re.sub(r"[^a-z0-9_-]+", "_", pr["id"].lower()).strip("_") or "piece"
      pw_path = f"{w_stem}_piece_{safe_id}{w_ext}"
      po_path = f"{o_stem}_piece_{safe_id}{o_ext}"
      pr0, pr1, pc0, pc1 = pr["bbox_grid"]
      pev = pr["eval"]
      pw_rgb = warp_rgb_preserving_thin_lines(img_rgb, pev["map_x"], pev["map_y"])
      Image.fromarray(pw_rgb, mode="RGB").save(pw_path, compress_level=1)
      p_hr_info = save_highres_warped_plate(img_rgb, pev["map_x"], pev["map_y"], pw_path, args.trace_scale, arg5_return_info=True)
      p_hr_path = p_hr_info["hr_warped_path"]
      p_hr_scale = p_hr_info["hr_scale"]
      plon0 = -180.0 + pc0 * dlon
      plon1 = -180.0 + pc1 * dlon
      plat1 = 90.0 - pr0 * dlat
      plat0 = 90.0 - pr1 * dlat
      p_meta = {
        "antimeridian_unwrapped": bool(pr["antimeridian_unwrapped"] and pc0 < GRID_W < pc1),
        "bbox_grid": pr["bbox_grid"],
        "bbox_lonlat": [round(plon0, 5), round(plat0, 5), round(plon1, 5), round(plat1, 5)],
        "coastline_metrics": pr["coastline_metrics"],
        "continuity": pr["continuity"],
        "fail_reasons": pr["fail_reasons"],
        "height_px": int(pr1 - pr0),
        "hr_height_px": p_hr_info["hr_height_px"],
        "hr_scale": p_hr_scale,
        "hr_warped_path": p_hr_path,
        "hr_width_px": p_hr_info["hr_width_px"],
        "jacobian_metrics": pr["jacobian_metrics"],
        "loo_rms_px": pr["rms_px"],
        "native_resolution_normalised": p_hr_info["native_resolution_normalised"],
        "native_src_px_per_grid_px": p_hr_info["native_src_px_per_grid_px"],
        "ok": pr["ok"],
        "piece_id": pr["id"],
        "plate_id": f"{plate_id}::{pr['id']}",
        "warp_field_path": p_hr_info.get("warp_field_path"),
        "width_px": int(pc1 - pc0),
      }
      if pr["antimeridian_unwrapped"] and pc0 < GRID_W < pc1:
        p_meta["antimeridian_hemisphere_pieces"] = write_antimeridian_hemisphere_pieces(pw_rgb, pr0, pr1, pc0, pc1, pw_path, p_meta)
      with open(pw_path + ".meta.json", "w", encoding="utf-8") as fh:
        json.dump(p_meta, fh, indent=2)
      p_cm = pr["coastline_metrics"]
      p_title = (
        f"Piece {pr['id']} [{'PASS' if pr['ok'] else 'FAIL'} | {pr['continuity']}]: {plate_id}\n"
        f"LOO={pr['rms_px']:.2f}px | Med={p_cm['coast_chamfer_median_px']:.2f}px Rec={p_cm['edge_recall_3px']*100:.0f}% IoU={p_cm['land_water_iou']*100:.1f}%"
      )
      render_vlm_diagnostic_overlay(
        img_rgb, pr["ocean_src"], pr["river_src"], pr["edges_src"], pr["frame_excl_src"], pr["box_excl_src"],
        pw_rgb, pev["edges_a"], pev["river_w"], pev["ref_edges"], pr["riv_segs"],
        pr["gcps"], pr["bbox_grid"], [plon0, plat0, plon1, plat1], p_title, po_path, args.max_rms, pr["mode"],
        arg18_local_tiles=p_cm.get("local_tiles"), arg19_partitions=None,
        arg20_ocean_w=pev.get("ocean_w"), arg21_ne_land=pr["ne_land"],
        arg22_eroded_valid=pev.get("eroded_valid"), arg23_excl_w=pev.get("excl_w"),
        arg24_excl_coast_px=int(p_cm.get("excluded_ne_coast_px", 0)),
        arg25_excl_boxes=pr.get("exclude_boxes_px"),
      )
      piece_files.append({"id": pr["id"], "meta": os.path.abspath(pw_path + ".meta.json"), "overlay": os.path.abspath(po_path), "warped": os.path.abspath(pw_path)})
    meta_out["saved_piece_files"] = piece_files

  with open(args.out_warped + ".meta.json", "w", encoding="utf-8") as fh:
    json.dump(meta_out, fh, indent=2)

  status_str = "PASS" if gate_ok else "FAIL"
  diag_title = (
    f"VLM Binary Georef [{status_str} | {mode} | {final_eval['tag']} | {part_mode}]: {plate_id}\n"
    f"LOO={rms_px:.2f}px | Med={coast_summary['coast_chamfer_median_px']:.2f}px "
    f"P80={coast_summary['coast_chamfer_p80_px']:.2f}px | Rec={coast_summary['edge_recall_3px']*100:.0f}% "
    f"F1={coast_summary['edge_f1_3px']*100:.0f}% | IoU={coast_summary['land_water_iou']*100:.1f}% "
    f"| WorstTile={coast_summary['worst_tile_median_px']:.1f}px (R={coast_summary['worst_tile_recall_3px']*100:.0f}%) "
    f"| Aniso={jac_metrics['max_jacobian_anisotropy']:.2f}"
  )
  render_vlm_diagnostic_overlay(
    img_rgb, ocean_src, river_src, edges_src, frame_excl_src, box_excl_src,
    warped_rgb, final_eval["edges_a"], final_eval["river_w"], final_eval["ref_edges"], riv_segs,
    per_gcp, [r0, r1, c0, c1], [lon0, lat0, lon1, lat1], diag_title, args.out_overlay, args.max_rms, mode,
    arg18_local_tiles=local_tiles, arg19_partitions=part_reports,
    arg20_ocean_w=final_eval.get("ocean_w"), arg21_ne_land=ne_land_sub,
    arg22_eroded_valid=final_eval.get("eroded_valid"), arg23_excl_w=final_eval.get("excl_w"),
    arg24_excl_coast_px=int(coast_summary.get("excluded_ne_coast_px", 0)),
    arg25_excl_boxes=water_params.get("exclude_boxes_px"),
  )

  report = {
    "antimeridian_hemisphere_pieces": anti_pieces,
    "antimeridian_unwrapped": bool(unwrap_antimeridian and c0 < GRID_W < c1),
    "coastline_metrics": coast_summary,
    "fail_reasons": fail_reasons,
    "graticule_only_input": graticule_only_input,
    "in_sample_rms_px": round(in_sample_rms_px, 4),
    "jacobian_metrics": jac_metrics,
    "matching_history": match_history,
    "max_allowed_rms_px": args.max_rms,
    "max_err_px": worst["err_px"] if worst else 0.0,
    "method_requested": args.method,
    "method_used": method_used,
    "ok": gate_ok,
    "partition_count": len(part_reports),
    "partition_mode": part_mode,
    "partitions": part_reports,
    "per_gcp_errors": per_gcp,
    "per_method_loo_rms": per_method_loo,
    "plate_id": plate_id,
    "rms_px": round(rms_px, 4),
    "saved_piece_files": piece_files,
    "warped_meta": args.out_warped + ".meta.json",
    "water_params_path": os.path.abspath(water_params_out),
    "worst_gcp": worst["label"] if worst else "",
  }
  with open(args.out_report, "w", encoding="utf-8") as fh:
    json.dump(report, fh, indent=2)

  print(json.dumps({
    "antimeridian_unwrapped": report["antimeridian_unwrapped"],
    "coast_chamfer_median_px": coast_summary["coast_chamfer_median_px"],
    "coast_chamfer_p80_px": coast_summary["coast_chamfer_p80_px"],
    "edge_f1_3px": coast_summary["edge_f1_3px"],
    "edge_recall_3px": coast_summary["edge_recall_3px"],
    "excluded_ne_coast_px": coast_summary.get("excluded_ne_coast_px", 0),
    "fail_reasons": fail_reasons,
    "land_water_iou": coast_summary["land_water_iou"],
    "max_anisotropy": jac_metrics["max_jacobian_anisotropy"],
    "ok": gate_ok,
    "partition_count": len(part_reports),
    "partition_mode": part_mode,
    "rms_px": report["rms_px"],
    "tag": final_eval["tag"],
    "worst_tile_median_px": coast_summary["worst_tile_median_px"],
    "worst_tile_recall_3px": coast_summary["worst_tile_recall_3px"],
  }))
  sys.exit(0 if gate_ok else 2)


if __name__ == "__main__":
  main()
