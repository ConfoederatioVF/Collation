"""4-panel Harbinger + VLM overlay check, symmetric compositing/survey-border verifier & clean QA renderer (Trace v5)."""

import argparse
import json
import os
import sys

import cv2
import numpy as np
from PIL import Image
Image.MAX_IMAGE_PIXELS = None

SVEA_ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), "../../../../.."))
SHARED_DIR = os.path.join(SVEA_ROOT, "histmap/1.data_raw/population_regional/_shared")
SHARED_LIB_DIR = os.path.join(SHARED_DIR, "lib")
TRACE_DIR = os.path.dirname(os.path.abspath(__file__))
for _d in (SHARED_LIB_DIR, SHARED_DIR, TRACE_DIR):
  if _d not in sys.path:
    sys.path.insert(0, _d)

import viscount_plot_utils as vpu  # noqa: E402
import trace_segmentation_core as tsc  # noqa: E402
import verify_georef_env as vge  # noqa: E402


def _measure_segment_wobble(arg0_coords, arg1_axis_idx, arg2_val_idx, arg3_min_span=25, arg4_max_ptp=22.0):
  """Measures worst non-linear orthogonal wobble along nearly axial border runs (`>= 25 px`)."""
  if len(arg0_coords) < arg3_min_span:
    return 0.0
  arr = np.array(arg0_coords, dtype=np.float64)
  order = np.argsort(arr[:, arg1_axis_idx])
  arr = arr[order]
  gaps = np.where(np.diff(arr[:, arg1_axis_idx]) > 2.5)[0] + 1
  chunks = np.split(arr, gaps)
  worst = 0.0
  for ch in chunks:
    if len(ch) < arg3_min_span:
      continue
    span_len = float(np.ptp(ch[:, arg1_axis_idx]))
    if span_len < arg3_min_span:
      continue
    t_vals = ch[:, arg1_axis_idx]
    v_vals = ch[:, arg2_val_idx]
    uniq_t, inv_t = np.unique(t_vals, return_inverse=True)
    if len(uniq_t) < arg3_min_span:
      continue
    mean_v = np.zeros(len(uniq_t), dtype=np.float64)
    np.add.at(mean_v, inv_t, v_vals)
    cnt_t = np.bincount(inv_t)
    #Exclude meandering rivers and thin wedges/islands with multiple orthogonal crossings per row/col
    if float(np.mean(cnt_t > 1)) > 0.15:
      continue
    mean_v /= np.maximum(1.0, cnt_t.astype(np.float64))
    mode_v = float(np.median(mean_v))
    in_band = np.abs(mean_v - mode_v) <= 8.0
    best_s = 0
    best_e = 0
    cur_s = -1
    for i, ok in enumerate(in_band):
      if ok and cur_s < 0:
        cur_s = i
      elif not ok and cur_s >= 0:
        if i - cur_s > best_e - best_s:
          best_s = cur_s
          best_e = i
        cur_s = -1
    if cur_s >= 0 and len(in_band) - cur_s > best_e - best_s:
      best_s = cur_s
      best_e = len(in_band)
    if best_e - best_s < arg3_min_span or (best_e - best_s) < 0.78 * len(uniq_t):
      continue
    sub_t = uniq_t[best_s:best_e]
    sub_v = mean_v[best_s:best_e]
    if float(np.ptp(sub_v)) > arg4_max_ptp:
      continue
    slope, _ = np.polyfit(sub_t, sub_v, 1)
    if abs(slope) > 0.06:
      continue
    pad = max(3, int(round(0.10 * len(sub_v))))
    core_t = sub_t[pad:-pad] if len(sub_v) > 2 * pad + 12 else sub_t
    core_v = sub_v[pad:-pad] if len(sub_v) > 2 * pad + 12 else sub_v
    c_slope, c_ic = np.polyfit(core_t, core_v, 1)
    core_med = float(np.median(core_v))
    max_dev = float(np.max(np.abs(core_v - core_med)))
    resid_line = float(np.max(np.abs(core_v - (c_slope * core_t + c_ic))))
    wob = max(resid_line, max_dev)
    worst = max(worst, wob)
  return worst


def _measure_declared_survey_wobble(arg0_crop_ids, arg1_survey_lines, arg2_bbox_grid, arg3_grid_shape):
  """Measures max pixel deviation from explicitly declared `canonical_survey_lines`."""
  if not arg1_survey_lines:
    return 0.0, ""
  ch, cw = arg0_crop_ids.shape
  r0, _, c0, _ = [int(v) for v in arg2_bbox_grid]
  gh, gw = [int(v) for v in arg3_grid_shape]
  b_r = (arg0_crop_ids[:, :-1] > 0) & (arg0_crop_ids[:, 1:] > 0) & (arg0_crop_ids[:, :-1] != arg0_crop_ids[:, 1:])
  b_d = (arg0_crop_ids[:-1, :] > 0) & (arg0_crop_ids[1:, :] > 0) & (arg0_crop_ids[:-1, :] != arg0_crop_ids[1:, :])
  worst = 0.0
  worst_label = ""
  for spec in arg1_survey_lines:
    axis = spec.get("axis")
    val = float(spec.get("value", 0.0))
    tol_deg = float(spec.get("tol_deg", 0.45))
    if axis == "lon" and "lat_range" in spec:
      c_line = int(round((val + 180.0) / 360.0 * gw)) - c0
      lat_lo, lat_hi = min(spec["lat_range"]), max(spec["lat_range"])
      r_a = max(0, int(round((90.0 - lat_hi) / 180.0 * gh)) - r0 + 3)
      r_b = min(ch, int(round((90.0 - lat_lo) / 180.0 * gh)) - r0 - 3)
      tol_px = max(3, int(round(tol_deg * (gw / 360.0))))
      ca = max(0, c_line - tol_px)
      cb = min(cw - 1, c_line + tol_px + 1)
      if r_b - r_a < 10 or cb <= ca:
        continue
      sub = b_r[r_a:r_b, ca:cb]
      rows_with_edge = np.any(sub, axis=1)
      if int(np.count_nonzero(rows_with_edge)) < 8:
        continue
      devs = []
      for ri in np.where(rows_with_edge)[0]:
        cs = np.where(sub[ri])[0] + ca + 1
        devs.append(float(np.min(np.abs(cs - c_line))))
      dev = float(np.max(devs)) if devs else 0.0
      if dev > worst:
        worst = dev
        worst_label = f"decl_lon_{val}"
    elif axis == "lat" and "lon_range" in spec:
      r_line = int(round((90.0 - val) / 180.0 * gh)) - r0
      lon_lo, lon_hi = min(spec["lon_range"]), max(spec["lon_range"])
      c_a = max(0, int(round((lon_lo + 180.0) / 360.0 * gw)) - c0 + 3)
      c_b = min(cw, int(round((lon_hi + 180.0) / 360.0 * gw)) - c0 - 3)
      tol_px = max(3, int(round(tol_deg * (gh / 180.0))))
      ra = max(0, r_line - tol_px)
      rb = min(ch - 1, r_line + tol_px + 1)
      if c_b - c_a < 10 or rb <= ra:
        continue
      sub = b_d[ra:rb, c_a:c_b]
      cols_with_edge = np.any(sub, axis=0)
      if int(np.count_nonzero(cols_with_edge)) < 8:
        continue
      devs = []
      for ci in np.where(cols_with_edge)[0]:
        rs = np.where(sub[:, ci])[0] + ra + 1
        devs.append(float(np.min(np.abs(rs - r_line))))
      dev = float(np.max(devs)) if devs else 0.0
      if dev > worst:
        worst = dev
        worst_label = f"decl_lat_{val}"
  return worst, worst_label


def _compute_survey_wobble(arg0_crop_ids_1x, arg1_units, arg2_survey_lines, arg3_bbox_grid, arg4_grid_shape):
  """Computes max survey-border wobble in 1x SVEA grid px using declared survey lines or legacy flagged units."""
  if arg2_survey_lines and arg3_bbox_grid is not None:
    return _measure_declared_survey_wobble(arg0_crop_ids_1x, arg2_survey_lines, arg3_bbox_grid, arg4_grid_shape)

  survey_uids = {
    int(u["id"]) for u in (arg1_units or [])
    if u and (u.get("is_survey_border") or u.get("is_historically_straight_parallel"))
  }
  if not survey_uids:
    return 0.0, ""

  b_r = (arg0_crop_ids_1x[:, :-1] > 0) & (arg0_crop_ids_1x[:, 1:] > 0) & (arg0_crop_ids_1x[:, :-1] != arg0_crop_ids_1x[:, 1:])
  b_d = (arg0_crop_ids_1x[:-1, :] > 0) & (arg0_crop_ids_1x[1:, :] > 0) & (arg0_crop_ids_1x[:-1, :] != arg0_crop_ids_1x[1:, :])
  pair_vert = {}
  pair_horiz = {}
  ry, rx = np.where(b_r)
  for r, c in zip(ry, rx):
    u1 = int(arg0_crop_ids_1x[r, c])
    u2 = int(arg0_crop_ids_1x[r, c + 1])
    if u1 not in survey_uids and u2 not in survey_uids:
      continue
    pk = (min(u1, u2), max(u1, u2))
    pair_vert.setdefault(pk, []).append((r, c + 1))
  dy, dx = np.where(b_d)
  for r, c in zip(dy, dx):
    u1 = int(arg0_crop_ids_1x[r, c])
    u2 = int(arg0_crop_ids_1x[r + 1, c])
    if u1 not in survey_uids and u2 not in survey_uids:
      continue
    pk = (min(u1, u2), max(u1, u2))
    pair_horiz.setdefault(pk, []).append((r + 1, c))

  max_wobble = 0.0
  worst_pair = ""
  for pk, pts in pair_vert.items():
    wob = _measure_segment_wobble(pts, 0, 1)
    if wob > max_wobble:
      max_wobble = wob
      worst_pair = f"{pk[0]}-{pk[1]}_V"
  for pk, pts in pair_horiz.items():
    wob = _measure_segment_wobble(pts, 1, 0)
    if wob > max_wobble:
      max_wobble = wob
      worst_pair = f"{pk[0]}-{pk[1]}_H"
  return max_wobble, worst_pair


def rasterise_geojson_at_hr(arg0_geojson_path, arg1_bbox_grid, arg2_scale, arg3_land_eval, arg4_units):
  """Rasterises GeoJSON polygons directly at native HR resolution without 1x nearest-neighbour blockiness."""
  #Convert from parameters
  bbox_grid = arg1_bbox_grid
  gj_path = str(arg0_geojson_path or "").strip()
  land_eval = arg3_land_eval > 0
  scale = max(1, int(arg2_scale))
  units = arg4_units or []

  #Declare local instance variables.
  ch, cw = land_eval.shape[:2]
  if not gj_path or not os.path.exists(gj_path):
    #Return statement
    return None

  with open(gj_path, "r", encoding="utf-8-sig") as fh:
    gj = json.load(fh)
  feats = gj.get("features") or []
  if not feats:
    #Return statement
    return None

  r0, _, c0, c1 = [int(v) for v in bbox_grid]
  mid_gx = 0.5 * float(c0 + c1)
  id_by_name = {}
  for u in units:
    if u and u.get("id") is not None:
      id_by_name[str(u.get("name") or "").strip().lower()] = int(u["id"])

  from shapely.geometry import shape as _shp_shape
  items = []
  for ft in feats:
    props = ft.get("properties") or {}
    uid = props.get("id")
    if uid is None:
      uid = id_by_name.get(str(props.get("name") or "").strip().lower())
    if uid is None or int(uid) <= 0:
      continue
    geom_d = ft.get("geometry")
    if not geom_d:
      continue
    g = _shp_shape(geom_d)
    if g.is_empty:
      continue
    items.append((float(g.area), int(uid), g))

  if not items:
    #Return statement
    return None

  #Paint largest units first so smaller enclaves/islands sit cleanly on top
  items.sort(key=lambda x: -x[0])
  hr_ids = np.zeros((ch, cw), dtype=np.int32)
  dlon_inv = 4320.0 / 360.0
  dlat_inv = 2160.0 / 180.0

  def _ring_to_pts(arg0_coords):
    arr = np.asarray(arg0_coords, dtype=np.float64)
    if arr.ndim != 2 or len(arr) < 3:
      return None
    lons = arr[:, 0].copy()
    if c1 > 4320:
      gx_a = (lons + 180.0) * dlon_inv
      gx_b = (lons + 540.0) * dlon_inv
      use_b = np.abs(gx_b - mid_gx) < np.abs(gx_a - mid_gx)
      gx = np.where(use_b, gx_b, gx_a)
    else:
      gx = (lons + 180.0) * dlon_inv
    gy = (90.0 - arr[:, 1]) * dlat_inv
    px = np.round((gx - float(c0)) * float(scale)).astype(np.int32)
    py = np.round((gy - float(r0)) * float(scale)).astype(np.int32)
    return np.column_stack([px, py]).reshape((-1, 1, 2))

  for _, uid, g in items:
    polys = [g] if g.geom_type == "Polygon" else (list(g.geoms) if g.geom_type == "MultiPolygon" else [])
    u_mask = np.zeros((ch, cw), dtype=np.uint8)
    for poly in polys:
      ext_pts = _ring_to_pts(poly.exterior.coords)
      if ext_pts is not None:
        cv2.fillPoly(u_mask, [ext_pts], 1)
      for hole in poly.interiors:
        h_pts = _ring_to_pts(hole.coords)
        if h_pts is not None:
          cv2.fillPoly(u_mask, [h_pts], 0)
    u_bool = (u_mask > 0) & land_eval
    if np.any(u_bool):
      hr_ids[u_bool] = uid

  #Return statement
  return hr_ids if np.any(hr_ids > 0) else None


def render_blind_blended_overlay(arg0_orig_rgb_u8, arg1_crop_ids, arg2_units, arg3_land_eval, arg4_bbox_lonlat, arg5_out_path):
  """Renders a clean metric-free native-resolution blended overlay PNG for naive blind optical VLM inspection."""
  #Convert from parameters
  bbox_lonlat = arg4_bbox_lonlat or [-180.0, -90.0, 180.0, 90.0]
  crop_ids = arg1_crop_ids
  land_eval = arg3_land_eval > 0
  orig_u8 = arg0_orig_rgb_u8
  out_path = str(arg5_out_path or "").strip()
  units = arg2_units or []

  import math
  import matplotlib
  matplotlib.use("Agg")
  import matplotlib.pyplot as plt

  #Declare local instance variables.
  ch, cw = crop_ids.shape[:2]
  lat0, lat1 = float(bbox_lonlat[1]), float(bbox_lonlat[3])
  mid_lat = 0.5 * (lat0 + lat1)
  px_aspect = 1.0 / max(0.30, math.cos(math.radians(mid_lat)))
  palette = [plt.cm.tab20(i % 20)[:3] for i in range(24)]

  tint_rgb = np.zeros((ch, cw, 3), dtype=np.float32)
  for u in units:
    if u and u.get("id") is not None:
      uid = int(u["id"])
      tint_rgb[crop_ids == uid] = np.array(palette[uid % len(palette)][:3], dtype=np.float32)

  orig_f = orig_u8.astype(np.float32) / 255.0
  fg = crop_ids > 0
  blended = orig_f.copy()
  blended[fg] = 0.56 * orig_f[fg] + 0.44 * tint_rgb[fg]

  b_r = (crop_ids[:, :-1] > 0) & (crop_ids[:, 1:] > 0) & (crop_ids[:, :-1] != crop_ids[:, 1:])
  b_d = (crop_ids[:-1, :] > 0) & (crop_ids[1:, :] > 0) & (crop_ids[:-1, :] != crop_ids[1:, :])
  b_out_r = (crop_ids[:, :-1] > 0) != (crop_ids[:, 1:] > 0)
  b_out_d = (crop_ids[:-1, :] > 0) != (crop_ids[1:, :] > 0)
  b_all = np.zeros((ch, cw), dtype=bool)
  b_all[:, :-1] |= b_r | b_out_r
  b_all[:-1, :] |= b_d | b_out_d

  #Crisp 1 px NE-10m coastline and crimson unit boundary contours (zero pixelation or dark blobs)
  coast_1px = land_eval & (~(cv2.erode(land_eval.astype(np.uint8), np.ones((3, 3), dtype=np.uint8), iterations=1) > 0))
  b_clean = b_all & (~coast_1px)
  blended[b_clean] = np.array([0.85, 0.08, 0.08], dtype=np.float32)
  blended[coast_1px] = np.array([0.08, 0.09, 0.12], dtype=np.float32)

  disp_w = float(cw)
  disp_h = float(ch) * px_aspect
  long_in = max(8.0, min(16.0, max(disp_w, disp_h) / 140.0))
  fig_w = max(5.5, long_in * (disp_w / max(1.0, disp_w, disp_h)))
  fig_h = max(4.5, long_in * (disp_h / max(1.0, disp_w, disp_h)))
  fig, ax = plt.subplots(1, 1, figsize=(fig_w, fig_h), dpi=150)
  ax.imshow(np.clip(blended, 0.0, 1.0), interpolation="nearest", aspect=px_aspect)
  for u in units:
    if not u or u.get("id") is None:
      continue
    uid = int(u["id"])
    ys, xs = np.where(crop_ids == uid)
    if len(ys) < 12:
      continue
    cy, cx = float(np.median(ys)), float(np.median(xs))
    if crop_ids[int(round(cy)), int(round(cx))] != uid:
      cy, cx = float(ys[len(ys) // 2]), float(xs[len(xs) // 2])
    ax.text(cx, cy, str(u.get("name") or uid)[:24], fontsize=6.5, color="#111111", ha="center", va="center", bbox=dict(boxstyle="round,pad=0.14", fc="white", ec="#64748b", alpha=0.80, lw=0.4))
  ax.axis("off")
  plt.tight_layout(pad=0.05)
  os.makedirs(os.path.dirname(os.path.abspath(out_path)), exist_ok=True)
  fig.savefig(out_path, bbox_inches="tight", pad_inches=0.04)
  plt.close(fig)

  #Return statement
  return os.path.abspath(out_path)


def render_zoom_crops(
  arg0_orig_rgb_u8,
  arg1_crop_ids,
  arg2_units,
  arg3_land_eval,
  arg4_bbox_lonlat,
  arg5_out_path,
  arg6_n_crops=4,
):
  """Renders side-by-side (Base Raster | Blind Blended Overlay) high-DPI zoom crops on dense boundary junctions."""
  #Convert from parameters
  bbox_lonlat = arg4_bbox_lonlat
  crop_ids = arg1_crop_ids
  land_eval = arg3_land_eval
  n_crops = max(1, min(6, int(arg6_n_crops)))
  orig_u8 = arg0_orig_rgb_u8
  out_path = str(arg5_out_path)
  units = arg2_units or []

  import math
  import matplotlib
  matplotlib.use("Agg")
  import matplotlib.pyplot as plt

  #Declare local instance variables.
  ch, cw = crop_ids.shape[:2]
  lat0, lat1 = float(bbox_lonlat[1]), float(bbox_lonlat[3])
  mid_lat = 0.5 * (lat0 + lat1)
  px_aspect = 1.0 / max(0.30, math.cos(math.radians(mid_lat)))
  palette = [plt.cm.tab20(i % 20)[:3] for i in range(24)]

  tint_rgb = np.zeros((ch, cw, 3), dtype=np.float32)
  unit_names = {}
  for u in units:
    if u and u.get("id") is not None:
      uid = int(u["id"])
      unit_names[uid] = str(u.get("name") or uid)[:20]
      tint_rgb[crop_ids == uid] = np.array(palette[uid % len(palette)][:3], dtype=np.float32)

  orig_f = orig_u8.astype(np.float32) / 255.0
  fg = crop_ids > 0
  blended = orig_f.copy()
  blended[fg] = 0.56 * orig_f[fg] + 0.44 * tint_rgb[fg]

  b_r = (crop_ids[:, :-1] > 0) & (crop_ids[:, 1:] > 0) & (crop_ids[:, :-1] != crop_ids[:, 1:])
  b_d = (crop_ids[:-1, :] > 0) & (crop_ids[1:, :] > 0) & (crop_ids[:-1, :] != crop_ids[1:, :])
  b_out_r = (crop_ids[:, :-1] > 0) != (crop_ids[:, 1:] > 0)
  b_out_d = (crop_ids[:-1, :] > 0) != (crop_ids[1:, :] > 0)
  b_all = np.zeros((ch, cw), dtype=bool)
  b_all[:, :-1] |= b_r | b_out_r
  b_all[:-1, :] |= b_d | b_out_d

  coast_1px = land_eval & (~(cv2.erode(land_eval.astype(np.uint8), np.ones((3, 3), dtype=np.uint8), iterations=1) > 0))
  b_clean = b_all & (~coast_1px)
  blended[b_clean] = np.array([0.85, 0.08, 0.08], dtype=np.float32)
  blended[coast_1px] = np.array([0.08, 0.09, 0.12], dtype=np.float32)

  #Function body — locate dense boundary junction windows with non-maximum suppression
  win_h = max(48, min(ch, int(round(max(72.0, min(360.0, ch * 0.28))))))
  win_w = max(48, min(cw, int(round(max(72.0, min(360.0, cw * 0.28))))))
  step_y = max(16, win_h // 2)
  step_x = max(16, win_w // 2)

  cands = []
  y_starts = list(range(0, max(1, ch - win_h + 1), step_y))
  if y_starts[-1] != max(0, ch - win_h):
    y_starts.append(max(0, ch - win_h))
  x_starts = list(range(0, max(1, cw - win_w + 1), step_x))
  if x_starts[-1] != max(0, cw - win_w):
    x_starts.append(max(0, cw - win_w))

  for y0 in y_starts:
    y1 = min(ch, y0 + win_h)
    for x0 in x_starts:
      x1 = min(cw, x0 + win_w)
      sub_b = b_clean[y0:y1, x0:x1]
      sub_id = crop_ids[y0:y1, x0:x1]
      u_ids = np.unique(sub_id[sub_id > 0])
      b_cnt = int(np.count_nonzero(sub_b))
      score = float(b_cnt) * (1.0 + 0.35 * float(len(u_ids)))
      if b_cnt == 0:
        score = 0.01 * float(len(u_ids))
      cands.append((score, y0, y1, x0, x1, len(u_ids)))

  cands.sort(key=lambda t: t[0], reverse=True)
  selected = []
  min_sep_y = max(12.0, 0.45 * float(win_h))
  min_sep_x = max(12.0, 0.45 * float(win_w))
  for item in cands:
    _, y0, y1, x0, x1, _ = item
    cy = 0.5 * (y0 + y1)
    cx = 0.5 * (x0 + x1)
    too_close = False
    for _, sy0, sy1, sx0, sx1, _ in selected:
      if abs(cy - 0.5 * (sy0 + sy1)) < min_sep_y and abs(cx - 0.5 * (sx0 + sx1)) < min_sep_x:
        too_close = True
        break
    if not too_close:
      selected.append(item)
    if len(selected) >= n_crops:
      break
  if len(selected) < n_crops:
    for item in cands:
      if item not in selected:
        selected.append(item)
      if len(selected) >= n_crops:
        break

  n_rows = max(1, len(selected))
  fig_w = 12.0
  row_h = max(2.6, min(4.2, 5.2 * (float(win_h) * px_aspect / max(1.0, float(win_w)))))
  fig, axes = plt.subplots(n_rows, 2, figsize=(fig_w, row_h * n_rows), dpi=180, squeeze=False)
  for ri, (_, y0, y1, x0, x1, n_u) in enumerate(selected):
    ax_l = axes[ri, 0]
    ax_r = axes[ri, 1]
    ax_l.imshow(orig_u8[y0:y1, x0:x1], interpolation="nearest", aspect=px_aspect)
    ax_l.set_title(f"Zoom {ri + 1} [{y0}:{y1}, {x0}:{x1}] Base Raster", fontsize=8.5, pad=3)
    ax_l.axis("off")

    ax_r.imshow(np.clip(blended[y0:y1, x0:x1], 0.0, 1.0), interpolation="nearest", aspect=px_aspect)
    ax_r.set_title(f"Zoom {ri + 1} Blind Overlay ({n_u} units)", fontsize=8.5, pad=3)
    sub_ids = crop_ids[y0:y1, x0:x1]
    for uid in np.unique(sub_ids):
      if uid <= 0:
        continue
      lys, lxs = np.where(sub_ids == uid)
      if len(lys) < 16:
        continue
      lcy, lcx = float(np.median(lys)), float(np.median(lxs))
      if sub_ids[int(round(lcy)), int(round(lcx))] != uid:
        lcy, lcx = float(lys[len(lys) // 2]), float(lxs[len(lxs) // 2])
      ax_r.text(
        lcx,
        lcy,
        unit_names.get(int(uid), str(uid)),
        fontsize=6.0,
        color="#111111",
        ha="center",
        va="center",
        bbox=dict(boxstyle="round,pad=0.12", fc="white", ec="#64748b", alpha=0.82, lw=0.35),
      )
    ax_r.axis("off")

  plt.tight_layout(pad=0.35)
  os.makedirs(os.path.dirname(os.path.abspath(out_path)), exist_ok=True)
  fig.savefig(out_path, bbox_inches="tight", pad_inches=0.05)
  plt.close(fig)

  #Return statement
  return os.path.abspath(out_path)


def evaluate_compositing_and_survey_qa(
  arg0_warped_rgb_f,
  arg1_crop_ids,
  arg2_land_sub,
  arg3_units,
  arg4_survey_lines=None,
  arg5_bbox_grid=None,
  arg6_grid_shape=(2160, 4320),
  arg7_trace_params=None,
  arg8_options=None,
):
  """Evaluates symmetric Trace v5 compositing agreement, domain IoU, decimation, and survey wobble."""
  opts = dict(arg8_options or {})
  rgb_u8 = np.clip(arg0_warped_rgb_f * 255.0, 0, 255).astype(np.uint8) if arg0_warped_rgb_f.dtype != np.uint8 else arg0_warped_rgb_f
  crop_1x = opts.get("crop_ids_1x", arg1_crop_ids)
  opts["survey_wobble_fn"] = lambda: _compute_survey_wobble(crop_1x, arg3_units, arg4_survey_lines, arg5_bbox_grid, arg6_grid_shape)
  return tsc.evaluate_symmetric_trace_qa(rgb_u8, arg1_crop_ids, arg2_land_sub, arg3_units, arg4_trace_params=arg7_trace_params, arg5_options=opts)


def render_three_panel_overlay(
  arg0_region,
  arg1_year,
  arg2_raster_path,
  arg3_meta_path,
  arg4_warped_plate_path,
  arg5_warped_meta_path,
  arg6_out_overlay,
  arg7_max_trace_med=3.0,
  arg8_max_survey_wobble=2.0,
  arg9_trace_params_path="",
  arg10_geojson_path="",
):
  """Renders 4-panel Harbinger+VLM diagnostic overlay PNG + returns symmetric Trace v5 QA metrics."""
  with open(arg5_warped_meta_path, "r", encoding="utf-8-sig") as fh:
    wmeta = json.load(fh)
  r0, r1, c0, c1 = [int(v) for v in wmeta["bbox_grid"]]
  bbox_lonlat = wmeta["bbox_lonlat"]

  trace_params = {}
  tp_path = str(arg9_trace_params_path or "").strip()
  if tp_path and os.path.exists(tp_path):
    with open(tp_path, "r", encoding="utf-8-sig") as fh:
      trace_params = json.load(fh)

  #Use high-res warped plate when available so OCR stripping and edge verification run at HR resolution
  hr_path = str(wmeta.get("hr_warped_path") or "").strip()
  hr_scale = max(1, int(wmeta.get("hr_scale") or 1))
  if hr_path and os.path.exists(hr_path) and hr_scale > 1:
    plate_used = hr_path
    scale = hr_scale
  else:
    plate_used = arg4_warped_plate_path
    scale = 1

  warped_u8 = np.array(Image.open(plate_used).convert("RGB"), dtype=np.uint8)
  rgba = np.array(Image.open(arg2_raster_path).convert("RGBA"))
  fg = rgba[:, :, 3] > 0
  id_grid = (rgba[:, :, 0].astype(np.int32) << 16) | (rgba[:, :, 1].astype(np.int32) << 8) | rgba[:, :, 2].astype(np.int32)
  id_grid[~fg] = 0
  if c1 > id_grid.shape[1]:
    cols_id = np.arange(c0, c1, dtype=np.int32) % id_grid.shape[1]
    crop_1x = id_grid[r0:r1][:, cols_id]
  else:
    crop_1x = id_grid[r0:r1, c0:c1]

  ch1, cw1 = crop_1x.shape[:2]
  target_w = cw1 * scale
  target_h = ch1 * scale

  with open(arg3_meta_path, "r", encoding="utf-8-sig") as fh:
    meta = json.load(fh)
  units = meta.get("units", [])

  dom_mask = vpu.load_project_macro_domain_mask(SVEA_ROOT, str(arg0_region).upper())
  land_eval = tsc.load_hr_ne_land_mask(SVEA_ROOT, [r0, r1, c0, c1], scale, arg3_domain_mask=dom_mask)
  if land_eval.shape != (target_h, target_w):
    land_eval = cv2.resize(land_eval.astype(np.uint8), (target_w, target_h), interpolation=cv2.INTER_NEAREST) > 0

  if warped_u8.shape[:2] != (target_h, target_w):
    warped_u8 = cv2.resize(warped_u8, (target_w, target_h), interpolation=cv2.INTER_LINEAR)

  #Rasterise vector GeoJSON directly at native HR resolution to eliminate 1x NN staircase pixelation
  gj_hr = rasterise_geojson_at_hr(arg10_geojson_path, [r0, r1, c0, c1], scale, land_eval, units) if (arg10_geojson_path and scale > 1) else None
  if gj_hr is not None:
    crop_eval = gj_hr
  elif scale > 1:
    crop_eval = cv2.resize(crop_1x, (target_w, target_h), interpolation=cv2.INTER_NEAREST)
  else:
    crop_eval = crop_1x

  max_med_use = min(float(arg7_max_trace_med), 2.5) if trace_params else float(arg7_max_trace_med)
  qa_met = evaluate_compositing_and_survey_qa(
    warped_u8,
    crop_eval,
    land_eval,
    units,
    arg4_survey_lines=meta.get("canonical_survey_lines"),
    arg5_bbox_grid=(r0, r1, c0, c1),
    arg6_grid_shape=id_grid.shape,
    arg7_trace_params=trace_params,
    arg8_options={
      "bbox_grid": [r0, r1, c0, c1],
      "crop_ids_1x": crop_1x,
      "geojson_path": arg10_geojson_path,
      "max_survey_wobble": float(arg8_max_survey_wobble),
      "max_trace_med": max_med_use,
      "scale": scale,
      "warped_path": plate_used,
    },
  )
  ov_stem, ov_ext = os.path.splitext(arg6_out_overlay)
  blind_out = f"{ov_stem}_blind_blend{ov_ext or '.png'}"
  zoom_out = f"{ov_stem}_zoom_crops{ov_ext or '.png'}"
  blind_abs = render_blind_blended_overlay(warped_u8, crop_eval, units, land_eval, bbox_lonlat, blind_out)
  zoom_abs = render_zoom_crops(warped_u8, crop_eval, units, land_eval, bbox_lonlat, zoom_out, arg6_n_crops=4)
  native_ratio = float(wmeta.get("native_src_px_per_grid_px") or scale)
  req_native_min = min(4, max(2, int(round(native_ratio)))) if native_ratio >= 1.5 else 1
  u_list_chk = [u for u in units if u and u.get("id") not in (None, 0)]
  all_straight = len(u_list_chk) > 0 and all(bool(u.get("is_survey_border") or u.get("is_historically_straight_parallel")) for u in u_list_chk)
  qa_met["survey_straight_only"] = all_straight
  qa_met["blind_overlay_png"] = blind_abs
  qa_met["zoom_crops_png"] = zoom_abs
  qa_met["harbinger_engine"] = "harbinger_segmentation_cv"
  qa_met["native_hr_resolution"] = [int(target_w), int(target_h)]
  qa_met["native_src_px_per_grid_px"] = round(native_ratio, 3)
  qa_met["native_resolution_normalised"] = bool(scale >= req_native_min or all_straight or max(target_w, target_h) >= 2200)
  qa_met["trace_params_path"] = os.path.abspath(tp_path) if tp_path else ""
  qa_met["geojson_path"] = os.path.abspath(arg10_geojson_path) if arg10_geojson_path else ""

  tsc.render_four_panel_trace_diagnostic(
    arg0_region,
    arg1_year,
    wmeta.get("plate_id", ""),
    float(wmeta.get("loo_rms_px", 0.0)),
    warped_u8,
    crop_eval,
    units,
    bbox_lonlat,
    qa_met,
    arg6_out_overlay,
  )

  #Strip heavy intermediate image/mask arrays before serialisation
  clean_met = {
    k: v for k, v in qa_met.items()
    if k not in ("coast_mask_hr", "denoised_rgb", "local_tiles", "missed_plate_mask", "plate_border_edges", "plate_domain_mask", "shifted_trace_mask", "text_mask")
  }
  return arg6_out_overlay, clean_met


def main():
  """CLI entrypoint rendering clean QA PNG and 4-panel Trace v5 diagnostic + symmetric report."""
  vge.assert_standardised_runtime()
  parser = argparse.ArgumentParser(description="Render clean QA visual and 4-panel Harbinger+VLM Trace v5 diagnostic.")
  parser.add_argument("--region", required=True)
  parser.add_argument("--year", type=int, required=True)
  parser.add_argument("--raster", required=True)
  parser.add_argument("--meta", required=True)
  parser.add_argument("--out-qa", required=True)
  parser.add_argument("--warped-plate", default="")
  parser.add_argument("--warped-meta", default="")
  parser.add_argument("--out-overlay", default="")
  parser.add_argument("--out-report", default="")
  parser.add_argument("--trace-params", default="", help="VLM-tuned trace_params.json controlling Harbinger feature extraction.")
  parser.add_argument("--geojson", default="", help="Traced polygon GeoJSON path for vertex density / decimation audit.")
  parser.add_argument("--max-trace-median", type=float, default=3.0)
  parser.add_argument("--max-survey-wobble", type=float, default=2.0)
  parser.add_argument("--strict", action="store_true", default=False)
  args = parser.parse_args()

  qa_res = vpu.render_subadmin_qa_visual(args.region, args.year, args.raster, args.meta, args.out_qa)
  ov_res = None
  qa_met = {"ok": True, "fail_reasons": [], "qa_png": qa_res}
  if args.warped_plate and args.warped_meta and args.out_overlay:
    ov_res, qa_met = render_three_panel_overlay(
      args.region,
      args.year,
      args.raster,
      args.meta,
      args.warped_plate,
      args.warped_meta,
      args.out_overlay,
      arg7_max_trace_med=args.max_trace_median,
      arg8_max_survey_wobble=args.max_survey_wobble,
      arg9_trace_params_path=args.trace_params,
      arg10_geojson_path=args.geojson,
    )
    qa_met["overlay_png"] = ov_res
    qa_met["qa_png"] = qa_res
    if args.strict and not str(args.trace_params or "").strip():
      with open(args.meta, "r", encoding="utf-8-sig") as fh_m:
        u_list = (json.load(fh_m) or {}).get("units", [])
      all_straight = len(u_list) > 0 and all(bool(u.get("is_survey_border") or u.get("is_historically_straight_parallel")) for u in u_list)
      if not all_straight:
        qa_met.setdefault("fail_reasons", []).append("MISSING_TRACE_PARAMS")
        qa_met["ok"] = False
  if args.out_report:
    os.makedirs(os.path.dirname(os.path.abspath(args.out_report)), exist_ok=True)
    with open(args.out_report, "w", encoding="utf-8") as fh:
      json.dump(qa_met, fh, indent=2)
  print(json.dumps({
    "ahistorical_unit_count": qa_met.get("ahistorical_unit_count"),
    "blind_overlay_png": qa_met.get("blind_overlay_png"),
    "domain_iou": qa_met.get("domain_iou"),
    "fail_reasons": qa_met.get("fail_reasons", []),
    "heavy_decimation_count": qa_met.get("heavy_decimation_count", 0),
    "hr_scale": qa_met.get("hr_scale", 1),
    "native_hr_resolution": qa_met.get("native_hr_resolution"),
    "native_resolution_normalised": qa_met.get("native_resolution_normalised"),
    "ok": qa_met.get("ok", True),
    "overlay_png": ov_res,
    "qa_png": qa_res,
    "report": args.out_report or None,
    "survey_max_wobble_px": qa_met.get("survey_max_wobble_px"),
    "trace_edge_f1_3px": qa_met.get("trace_edge_f1_3px"),
    "trace_edge_median_px": qa_met.get("trace_edge_median_px"),
    "trace_precision_3px": qa_met.get("trace_precision_3px"),
    "trace_recall_3px": qa_met.get("trace_recall_3px"),
    "worst_tile_recall_3px": qa_met.get("worst_tile_recall_3px"),
    "zoom_crops_png": qa_met.get("zoom_crops_png"),
  }))
  if args.strict and args.out_report and not qa_met.get("ok", True):
    sys.exit(2)


if __name__ == "__main__":
  main()
