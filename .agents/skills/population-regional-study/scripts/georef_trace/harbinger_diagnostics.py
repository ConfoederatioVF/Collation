"""Harbinger v2.1 zero-offset 4-panel diagnostics, symmetric contour renderer, catalog builder & numbered tile view."""

import json
import math
import os
import sys

import cv2
import matplotlib
matplotlib.use("Agg")
import matplotlib.pyplot as plt
import numpy as np
from PIL import Image
Image.MAX_IMAGE_PIXELS = None
from scipy import ndimage
from scipy.spatial import cKDTree

TRACE_DIR = os.path.dirname(os.path.abspath(__file__))
if TRACE_DIR not in sys.path:
  sys.path.insert(0, TRACE_DIR)

import georef_compute_opt as gco  # noqa: E402


def encode_id_png(arg0_id_map, arg1_out_path):
  """Saves an int32 label map as RGB24 PNG (`(R<<16)|(G<<8)|B`)."""
  #Convert from parameters
  id_map = arg0_id_map.astype(np.int32)
  out_path = str(arg1_out_path)

  #Function body
  ch, cw = id_map.shape[:2]
  rgba = np.zeros((ch, cw, 4), dtype=np.uint8)
  fg = id_map > 0
  rgba[:, :, 0] = ((id_map >> 16) & 255).astype(np.uint8)
  rgba[:, :, 1] = ((id_map >> 8) & 255).astype(np.uint8)
  rgba[:, :, 2] = (id_map & 255).astype(np.uint8)
  rgba[:, :, 3] = np.where(fg, 255, 0).astype(np.uint8)
  os.makedirs(os.path.dirname(os.path.abspath(out_path)), exist_ok=True)
  Image.fromarray(rgba, mode="RGBA").save(out_path, compress_level=1)


def _compute_segment_outline_mask(arg0_atomic_id):
  """Computes zero-offset exterior (strictly inside fg) and symmetric interior seam masks."""
  #Convert from parameters
  aid = arg0_atomic_id.astype(np.int32)

  #Declare local instance variables.
  ch, cw = aid.shape[:2]
  ext_edge = np.zeros((ch, cw), dtype=bool)
  fg = aid > 0
  int_edge = np.zeros((ch, cw), dtype=bool)

  #Guard clauses
  if not np.any(fg):
    #Return statement
    return ext_edge, int_edge

  #Function body — External shoreline contours sit strictly inside `fg` (zero ocean spillover/offset)
  ext_edge[0, :] |= fg[0, :]
  ext_edge[-1, :] |= fg[-1, :]
  ext_edge[:, 0] |= fg[:, 0]
  ext_edge[:, -1] |= fg[:, -1]
  ext_edge[:, :-1] |= fg[:, :-1] & (~fg[:, 1:])
  ext_edge[:, 1:] |= fg[:, 1:] & (~fg[:, :-1])
  ext_edge[:-1, :] |= fg[:-1, :] & (~fg[1:, :])
  ext_edge[1:, :] |= fg[1:, :] & (~fg[:-1, :])

  #Internal polygon borders sit symmetrically on both adjacent IDs across 4-connected seams
  h_int = fg[:, :-1] & fg[:, 1:] & (aid[:, :-1] != aid[:, 1:])
  v_int = fg[:-1, :] & fg[1:, :] & (aid[:-1, :] != aid[1:, :])
  int_edge[:, :-1] |= h_int
  int_edge[:, 1:] |= h_int
  int_edge[:-1, :] |= v_int
  int_edge[1:, :] |= v_int
  int_edge &= ~ext_edge

  #Return statement
  return ext_edge, int_edge


def _resolve_display_crop_bbox(arg0_hr_rgb, arg1_atomic_id, arg2_content_bbox=None):
  """Returns tight `[cx0, cy0, cx1, cy1]` display crop around main map body & active segments."""
  #Convert from parameters
  aid = arg1_atomic_id
  bbox_in = arg2_content_bbox
  hr_rgb = arg0_hr_rgb

  #Declare local instance variables.
  ch, cw = aid.shape[:2]
  if bbox_in is not None and len(bbox_in) == 4:
    cx0, cy0, cx1, cy1 = [int(v) for v in bbox_in]
    cx0, cy0 = max(0, cx0), max(0, cy0)
    cx1, cy1 = min(cw, cx1), min(ch, cy1)
    if (cx1 - cx0) >= 32 and (cy1 - cy0) >= 32:
      #Return statement
      return [cx0, cy0, cx1, cy1]

  #Function body
  fg = (aid > 0) | np.any(hr_rgb < 252, axis=2)
  if not np.any(fg):
    #Return statement
    return [0, 0, cw, ch]
  nl, lbl, st, _ = cv2.connectedComponentsWithStats(fg.astype(np.uint8), connectivity=8)
  if nl > 2:
    max_i = 1 + int(np.argmax(st[1:, cv2.CC_STAT_AREA]))
    mx0, my0 = int(st[max_i, 0]), int(st[max_i, 1])
    mx1, my1 = mx0 + int(st[max_i, 2]), my0 + int(st[max_i, 3])
    keep = np.zeros(nl, dtype=bool)
    keep[max_i] = True
    for ci in range(1, nl):
      cx, cy, bw, bh, ca = [int(v) for v in st[ci, :5]]
      inside_m = (cx >= mx0 - 12) and (cy >= my0 - 12) and (cx + bw <= mx1 + 12) and (cy + bh <= my1 + 12)
      if inside_m or ca >= max(400, int(0.025 * st[max_i, 4])) or np.any(aid[cy:cy + bh, cx:cx + bw] > 0):
        keep[ci] = True
    fg = keep[lbl]

  ys, xs = np.where(fg)
  if len(ys) == 0:
    #Return statement
    return [0, 0, cw, ch]
  pad = 12
  return [max(0, int(xs.min()) - pad), max(0, int(ys.min()) - pad), min(cw, int(xs.max()) + 1 + pad), min(ch, int(ys.max()) + 1 + pad)]


def build_atomic_catalog(arg0_atomic_id, arg1_hr_rgb, arg2_ocr_boxes, arg3_bbox_lonlat):
  """Builds segment metadata catalog (area, pole of inaccessibility, lon/lat, neighbours, OCR hits)."""
  #Convert from parameters
  atomic_id = arg0_atomic_id.astype(np.int32)
  bbox_lonlat = [float(v) for v in arg3_bbox_lonlat]
  hr_rgb = arg1_hr_rgb
  ocr_boxes = arg2_ocr_boxes or []

  #Declare local instance variables.
  adj_map = {}
  catalog = []
  ch, cw = atomic_id.shape[:2]
  lon0, lat0, lon1, lat1 = bbox_lonlat
  dlon = (lon1 - lon0) / max(1, cw)
  dlat = (lat1 - lat0) / max(1, ch)

  #Function body
  h_diff = (atomic_id[:, :-1] > 0) & (atomic_id[:, 1:] > 0) & (atomic_id[:, :-1] != atomic_id[:, 1:])
  v_diff = (atomic_id[:-1, :] > 0) & (atomic_id[1:, :] > 0) & (atomic_id[:-1, :] != atomic_id[1:, :])
  for u_v, v_v in np.vstack((
    np.column_stack((atomic_id[:, :-1][h_diff], atomic_id[:, 1:][h_diff])),
    np.column_stack((atomic_id[:-1, :][v_diff], atomic_id[1:, :][v_diff])),
  )):
    ua, va = int(u_v), int(v_v)
    adj_map.setdefault(ua, set()).add(va)
    adj_map.setdefault(va, set()).add(ua)

  seg_ocr = {}
  for item in ocr_boxes:
    pts = np.asarray(item["bbox"], dtype=np.float64)
    cx = int(np.clip(round(float(np.mean(pts[:, 0]))), 0, cw - 1))
    cy = int(np.clip(round(float(np.mean(pts[:, 1]))), 0, ch - 1))
    txt = str(item.get("text") or "").strip()
    sid = int(atomic_id[cy, cx])
    if sid > 0 and txt:
      seg_ocr.setdefault(sid, []).append({"prob": round(float(item.get("prob", 0.0)), 3), "text": txt})

  for sid, sl in enumerate(ndimage.find_objects(atomic_id), start=1):
    if sl is None:
      continue
    r_off, c_off = sl[0].start, sl[1].start
    sub_m = atomic_id[sl] == sid
    ys, xs = np.where(sub_m)
    area_px = int(len(ys))
    if area_px == 0:
      continue
    r_a, r_b = int(ys.min()) + r_off, int(ys.max()) + r_off + 1
    c_a, c_b = int(xs.min()) + c_off, int(xs.max()) + c_off + 1
    pad_m = np.pad(sub_m, 1, mode="constant", constant_values=False)
    dt = gco.fast_edt_2d(pad_m)
    pr_l, pc_l = np.unravel_index(int(np.argmax(dt)), dt.shape)
    py = int(np.clip(r_off + pr_l - 1, 0, ch - 1))
    px = int(np.clip(c_off + pc_l - 1, 0, cw - 1))
    if atomic_id[py, px] != sid:
      mid = area_px // 2
      py, px = int(ys[mid]) + r_off, int(xs[mid]) + c_off
    pole_lon = round(lon0 + (px + 0.5) * dlon, 5)
    pole_lat = round(lat1 - (py + 0.5) * dlat, 5)
    mean_rgb = [int(round(float(v))) for v in np.mean(hr_rgb[sl][sub_m], axis=0)]
    catalog.append({
      "area_px": area_px,
      "bbox_px": [c_a, r_a, c_b, r_b],
      "max_inscribed_radius_px": round(float(dt[pr_l, pc_l]), 2),
      "mean_rgb": mean_rgb,
      "neighbours": sorted(adj_map.get(sid, set())),
      "ocr_labels": seg_ocr.get(sid, []),
      "pole_lonlat": [pole_lon, pole_lat],
      "pole_px": [px, py],
      "segment_id": sid,
    })

  #Return statement
  return catalog


def _render_seg_overlay(arg0_hr_rgb, arg1_seg_id, arg2_seed=42):
  """Renders a zero-offset symmetric-outline coloured segment overlay from an int32 ID grid."""
  aid_c = arg1_seg_id.astype(np.int32)
  rng = np.random.default_rng(int(arg2_seed))
  max_id = max(1, int(np.max(aid_c)))
  pal = np.zeros((max_id + 1, 3), dtype=np.float32)
  pal[1:] = rng.uniform(0.18, 0.95, size=(max_id, 3)).astype(np.float32)
  seg_col = pal[aid_c]
  fg = aid_c > 0
  ov = arg0_hr_rgb.astype(np.float32) / 255.0
  ov[fg] = 0.48 * ov[fg] + 0.52 * seg_col[fg]
  ext_e, int_e = _compute_segment_outline_mask(aid_c)
  ov[ext_e] = 0.25 * ov[ext_e] + 0.75 * np.array([0.05, 0.06, 0.08], dtype=np.float32)
  ov[int_e] = 0.20 * ov[int_e] + 0.80 * np.array([0.05, 0.06, 0.08], dtype=np.float32)
  return np.clip(ov, 0.0, 1.0)


def _overlay_partial_closure_markers(arg0_ax, arg1_endpoints, arg2_crop_bbox, arg3_max_markers=60):
  """Overlays numbered red circles and directional exit arrows for unresolved open border endpoints."""
  #Convert from parameters
  ax = arg0_ax
  endpoints = list(arg1_endpoints or [])
  max_markers = max(1, int(arg3_max_markers))
  x0, y0, x1, y1 = [int(v) for v in arg2_crop_bbox]

  #Guard clauses
  if not endpoints:
    #Return statement
    return

  #Function body
  sw = max(1, x1 - x0)
  sh = max(1, y1 - y0)
  rad_px = max(5.0, min(14.0, 0.011 * float(max(sw, sh))))
  arr_len = max(12.0, min(28.0, 0.024 * float(max(sw, sh))))
  shown = 0
  for ep in endpoints:
    ex, ey = float(ep.get("x", -1)), float(ep.get("y", -1))
    if not (x0 <= ex < x1 and y0 <= ey < y1):
      continue
    lx, ly = ex - float(x0), ey - float(y0)
    tx, ty = ep.get("exit_tangent") or [0.0, 0.0]
    circ = plt.Circle((lx, ly), rad_px, facecolor="none", edgecolor="#ef4444", linewidth=1.35, zorder=8)
    ax.add_patch(circ)
    if (float(tx) * float(tx) + float(ty) * float(ty)) > 0.25:
      ax.annotate(
        "",
        xy=(lx + float(tx) * arr_len, ly + float(ty) * arr_len),
        xytext=(lx, ly),
        arrowprops={"arrowstyle": "->", "color": "#ef4444", "lw": 1.25},
        zorder=8,
      )
    ax.text(
      lx + rad_px * 0.85,
      ly - rad_px * 0.85,
      f"E{int(ep.get('id', shown + 1))}",
      fontsize=5.8,
      fontweight="bold",
      color="#fef2f2",
      bbox={"boxstyle": "round,pad=0.10", "fc": "#b91c1c", "ec": "#fee2e2", "alpha": 0.90, "lw": 0.4},
      zorder=9,
      clip_on=True,
    )
    shown += 1
    if shown >= max_markers:
      break


def render_diagnostics_4panel(arg0_hr_rgb, arg1_layer_masks, arg2_clean_rgb, arg3_atomic_id, arg4_bbox_lonlat, arg5_out_path, arg6_ui_excl=None, arg7_content_bbox=None, arg8_fill_seg_id=None, arg9_stroke_seg_id=None, arg10_denoised_base_rgb=None, arg11_partial_closures=None):
  """Renders tight-cropped, zero-offset 2x3 dual-pathway VLM diagnostics (with legacy 1x4 fallback)."""
  #Convert from parameters
  atomic_id = arg3_atomic_id.astype(np.int32)
  bbox_lonlat = [float(v) for v in arg4_bbox_lonlat]
  clean_rgb = arg2_clean_rgb
  denoised_base = arg10_denoised_base_rgb if arg10_denoised_base_rgb is not None else clean_rgb
  fill_seg_id = arg8_fill_seg_id.astype(np.int32) if arg8_fill_seg_id is not None else None
  hr_rgb = arg0_hr_rgb
  layers = arg1_layer_masks or {}
  out_path = str(arg5_out_path)
  stroke_seg_id = arg9_stroke_seg_id.astype(np.int32) if arg9_stroke_seg_id is not None else None
  ui_excl = arg6_ui_excl

  #Declare local instance variables.
  cx0, cy0, cx1, cy1 = _resolve_display_crop_bbox(hr_rgb, atomic_id, arg7_content_bbox)
  crop_sl = (slice(cy0, cy1), slice(cx0, cx1))
  mid_lat = 0.5 * (bbox_lonlat[1] + bbox_lonlat[3])
  px_aspect = 1.0 / max(0.30, math.cos(math.radians(mid_lat)))
  n_segs = int(np.count_nonzero(np.unique(atomic_id) > 0))
  k2 = np.ones((2, 2), np.uint8)

  #Function body — Panel 1: Raw input with shaded UI-excluded zones
  p1_raw = hr_rgb[crop_sl].copy()
  if ui_excl is not None and np.any(ui_excl[crop_sl]):
    um = ui_excl[crop_sl] > 0
    tint = p1_raw[um].astype(np.float32) * 0.35 + np.array([185.0, 40.0, 40.0], dtype=np.float32) * 0.65
    p1_raw[um] = np.clip(tint, 0, 255).astype(np.uint8)

  #Panel 2 / Layers: Colour-coded stroke + repair + denoising layer breakdown on dimmed raster
  p_layers = (hr_rgb[crop_sl].astype(np.float32) * 0.36).astype(np.uint8)
  layer_palette = [
    ("pattern_areas", [225, 50, 225], False),
    ("rivers", [45, 130, 255], False),
    ("text", [255, 225, 35], False),
    ("symbol", [0, 240, 255], True),
    ("stroke", [255, 55, 55], True),
    ("closed_dotted", [30, 245, 95], True),
    ("ocr_crossing_boxes", [255, 0, 255], True),
  ]
  for key, col_rgb, do_dil in layer_palette:
    m = layers.get(key)
    if m is not None and np.any(m[crop_sl]):
      mc = m[crop_sl] > 0
      vis_m = (cv2.dilate(mc.astype(np.uint8), k2) > 0) if do_dil else mc
      p_layers[vis_m] = col_rgb

  aid_c = atomic_id[crop_sl]
  p_final = _render_seg_overlay(hr_rgb[crop_sl], aid_c, arg2_seed=42)
  sh_c, sw_c = aid_c.shape[:2]

  if fill_seg_id is not None or stroke_seg_id is not None:
    f_c = fill_seg_id[crop_sl] if fill_seg_id is not None else aid_c
    s_c = stroke_seg_id[crop_sl] if stroke_seg_id is not None else aid_c
    k_fill = int(np.count_nonzero(np.unique(f_c) > 0))
    k_stroke = int(np.count_nonzero(np.unique(s_c) > 0))
    p_fill = _render_seg_overlay(clean_rgb[crop_sl], f_c, arg2_seed=71)
    pat_m = layers.get("pattern_areas")
    if pat_m is not None and np.any(pat_m[crop_sl]):
      pm_c = pat_m[crop_sl] > 0
      pat_edge = (cv2.dilate(pm_c.astype(np.uint8), k2) > 0) & (~(cv2.erode(pm_c.astype(np.uint8), k2) > 0))
      p_fill[pat_edge] = np.array([0.92, 0.20, 0.90], dtype=np.float32)
    p_stroke = _render_seg_overlay(hr_rgb[crop_sl], s_c, arg2_seed=93)

    #Denoised Stage 0 base with subtle text/symbol/river tint indicators
    p_base = denoised_base[crop_sl].copy()
    panels = [
      (p1_raw, "Stage 0: Raw + UI Masks"),
      (p_base, "Stage 0: Denoised Base (Txt/Sym/Riv Telea)"),
      (p_fill, f"Pathway 1: Fill + Patterns (K_fill={k_fill})"),
      (p_layers, "Pathway 2: Strokes & Repair (Red=Raw Grn=Bridge)"),
      (p_stroke, f"Pathway 2: Stroke Enclosed (K_stroke={k_stroke})"),
      (p_final, f"Stage 3: Planar Overlay (K={n_segs})"),
    ]
    fig, axes = plt.subplots(2, 3, figsize=(21.0, 11.2), dpi=150)
    flat_axes = axes.ravel()
  else:
    panels = [
      (p1_raw, "Step 1: Raw + UI Masks"),
      (p_layers, "Layers: Red=Stroke Yel=Txt Cyn=Sym Blu=Riv Mag=Pat Grn=Dot"),
      (clean_rgb[crop_sl], "Step 2-3: Denoised & Pattern Fill Canvas"),
      (p_final, f"Step 5: Atomic Segments (K={n_segs})"),
    ]
    fig, axes = plt.subplots(1, 4, figsize=(22.0, 5.8), dpi=150)
    flat_axes = list(axes)

  for idx_ax, (ax, (img_p, tit)) in enumerate(zip(flat_axes, panels)):
    ax.imshow(img_p, interpolation="nearest")
    ax.set_xlim(-0.5, sw_c - 0.5)
    ax.set_ylim(sh_c - 0.5, -0.5)
    ax.set_aspect(px_aspect, adjustable="box")
    ax.set_title(tit, fontsize=8.4)
    if (arg11_partial_closures is not None) and ((len(panels) == 6 and idx_ax == 3) or (len(panels) == 4 and idx_ax == 1)):
      _overlay_partial_closure_markers(ax, arg11_partial_closures.get("endpoints"), [cx0, cy0, cx1, cy1])
    ax.axis("off")

  plt.tight_layout(pad=0.25)
  os.makedirs(os.path.dirname(os.path.abspath(out_path)), exist_ok=True)
  fig.savefig(out_path, bbox_inches="tight", pad_inches=0.05)
  plt.close(fig)

  #Return statement
  return os.path.abspath(out_path)


def render_diagnostics_strip(arg0_hr_rgb, arg1_denoised_rgb, arg2_restored_edges, arg3_atomic_id, arg4_bbox_lonlat, arg5_out_path, arg6_bridge_edges=None):
  """Legacy 3-panel signature routed to the upgraded 4-panel layer breakdown diagnostics."""
  layers = {
    "closed_dotted": (arg6_bridge_edges > 0) if arg6_bridge_edges is not None else np.zeros(arg3_atomic_id.shape[:2], dtype=bool),
    "stroke": arg2_restored_edges > 0,
  }
  return render_diagnostics_4panel(arg0_hr_rgb, layers, arg1_denoised_rgb, arg3_atomic_id, arg4_bbox_lonlat, arg5_out_path)


def _draw_numbered_panel(arg0_blended, arg1_catalog, arg2_px_aspect, arg3_out_path, arg4_crop=None, arg5_title="", arg6_endpoints=None):
  """Renders one exact-registration numbered segment panel directly via fast OpenCV + PIL."""
  #Convert from parameters
  blended = arg0_blended
  catalog = arg1_catalog
  crop = arg4_crop
  out_path = str(arg3_out_path)
  px_aspect = float(arg2_px_aspect)
  title = str(arg5_title or "")

  #Function body
  ch, cw = blended.shape[:2]
  if crop is not None:
    x0, y0, x1, y1 = [int(v) for v in crop]
  else:
    x0, y0, x1, y1 = 0, 0, cw, ch
  sub = blended[y0:y1, x0:x1]
  sh, sw = sub.shape[:2]

  sub_u8 = np.clip(sub * 255.0, 0.0, 255.0).astype(np.uint8)
  sy_aspect = px_aspect if abs(px_aspect - 1.0) > 0.02 else 1.0
  disp_w = max(1.0, float(sw))
  disp_h = max(1.0, float(sh) * sy_aspect)
  up_sc = max(1.0, min(2.4, 1450.0 / max(disp_w, disp_h)))
  out_w = max(32, int(round(disp_w * up_sc)))
  out_h = max(32, int(round(disp_h * up_sc)))
  if (out_w, out_h) != (sw, sh):
    body = cv2.resize(sub_u8, (out_w, out_h), interpolation=cv2.INTER_NEAREST)
  else:
    body = sub_u8.copy()

  sx_tot = float(out_w) / float(max(1, sw))
  sy_tot = float(out_h) / float(max(1, sh))
  placed = []
  min_dx = max(24.0, float(out_w) * 0.026)
  min_dy = max(16.0, float(out_h) * 0.022)
  font = cv2.FONT_HERSHEY_SIMPLEX
  f_scale = 0.42 if crop is not None else 0.36
  f_thick = 1

  for item in sorted(catalog, key=lambda d: -int(d["area_px"])):
    px, py = item["pole_px"]
    if not (x0 <= px < x1 and y0 <= py < y1):
      continue
    lx = float(px - x0) * sx_tot
    ly = float(py - y0) * sy_tot
    if any(abs(lx - bx) < min_dx and abs(ly - by) < min_dy for bx, by in placed):
      continue
    txt = str(item["segment_id"])
    (tw, th), _ = cv2.getTextSize(txt, font, f_scale, f_thick)
    tx = int(np.clip(round(lx - 0.5 * tw), 4, max(4, out_w - tw - 5)))
    ty = int(np.clip(round(ly + 0.5 * th), th + 4, max(th + 4, out_h - 5)))
    rx0, ry0 = max(0, tx - 3), max(0, ty - th - 3)
    rx1, ry1 = min(out_w - 1, tx + tw + 3), min(out_h - 1, ty + 3)
    cv2.rectangle(body, (rx0, ry0), (rx1, ry1), (255, 255, 255), -1)
    cv2.rectangle(body, (rx0, ry0), (rx1, ry1), (51, 65, 85), 1)
    cv2.putText(body, txt, (tx, ty), font, f_scale, (15, 23, 42), f_thick, cv2.LINE_AA)
    placed.append((lx, ly))

  if arg6_endpoints:
    rad_px = max(7, min(18, int(round(0.011 * float(max(out_w, out_h))))))
    arr_len = max(14.0, min(36.0, 0.024 * float(max(out_w, out_h))))
    shown = 0
    for ep in arg6_endpoints:
      ex_v, ey_v = float(ep.get("x", -1)), float(ep.get("y", -1))
      if not (x0 <= ex_v < x1 and y0 <= ey_v < y1):
        continue
      cx_p = int(np.clip(round((ex_v - float(x0)) * sx_tot), 0, out_w - 1))
      cy_p = int(np.clip(round((ey_v - float(y0)) * sy_tot), 0, out_h - 1))
      cv2.circle(body, (cx_p, cy_p), rad_px, (239, 68, 68), 2, cv2.LINE_AA)
      tx_d, ty_d = ep.get("exit_tangent") or [0.0, 0.0]
      if (float(tx_d) * float(tx_d) + float(ty_d) * float(ty_d)) > 0.25:
        ax_p = int(np.clip(round(float(cx_p) + float(tx_d) * arr_len), 0, out_w - 1))
        ay_p = int(np.clip(round(float(cy_p) + float(ty_d) * arr_len), 0, out_h - 1))
        cv2.arrowedLine(body, (cx_p, cy_p), (ax_p, ay_p), (239, 68, 68), 2, cv2.LINE_AA, tipLength=0.35)
      etag = f"E{int(ep.get('id', shown + 1))}"
      (etw, eth), _ = cv2.getTextSize(etag, font, 0.36, 1)
      ex_t = int(np.clip(cx_p + rad_px, 2, max(2, out_w - etw - 4)))
      ey_t = int(np.clip(cy_p - rad_px, eth + 4, out_h - 4))
      cv2.rectangle(body, (ex_t - 2, ey_t - eth - 2), (ex_t + etw + 2, ey_t + 2), (185, 28, 28), -1)
      cv2.putText(body, etag, (ex_t, ey_t), font, 0.36, (254, 242, 242), 1, cv2.LINE_AA)
      shown += 1
      if shown >= 60:
        break

  if title:
    hdr_h = 28
    canvas = np.full((hdr_h + out_h, out_w, 3), 255, dtype=np.uint8)
    canvas[hdr_h:, :] = body
    cv2.putText(canvas, title, (10, 20), font, 0.52, (15, 23, 42), 1, cv2.LINE_AA)
  else:
    canvas = body

  os.makedirs(os.path.dirname(os.path.abspath(out_path)), exist_ok=True)
  Image.fromarray(canvas).save(out_path, compress_level=1)

  #Return statement
  return os.path.abspath(out_path)


def render_numbered_segments(arg0_hr_rgb, arg1_atomic_id, arg2_catalog, arg3_bbox_lonlat, arg4_out_overview, arg5_tiles_dir="", arg6_content_bbox=None, arg7_partial_closures=None):
  """Renders tight-cropped, zero-offset numbered segment overview plus full-content overlapping zoom tiles."""
  #Convert from parameters
  atomic_id = arg1_atomic_id.astype(np.int32)
  bbox_lonlat = [float(v) for v in arg3_bbox_lonlat]
  catalog = arg2_catalog or []
  hr_rgb = arg0_hr_rgb
  out_overview = str(arg4_out_overview)
  tiles_dir = str(arg5_tiles_dir or "").strip()

  #Declare local instance variables.
  cx0, cy0, cx1, cy1 = _resolve_display_crop_bbox(hr_rgb, atomic_id, arg6_content_bbox)
  crop_w = max(1, cx1 - cx0)
  crop_h = max(1, cy1 - cy0)
  mid_lat = 0.5 * (bbox_lonlat[1] + bbox_lonlat[3])
  px_aspect = 1.0 / max(0.30, math.cos(math.radians(mid_lat)))
  n_segs = len(catalog)

  #Function body
  rng = np.random.default_rng(107)
  max_id = max(1, int(np.max(atomic_id)))
  pal = np.zeros((max_id + 1, 3), dtype=np.float32)
  pal[1:] = rng.uniform(0.22, 0.96, size=(max_id, 3)).astype(np.float32)
  seg_col = pal[atomic_id]
  fg = atomic_id > 0
  blended = hr_rgb.astype(np.float32) / 255.0
  blended[fg] = 0.50 * blended[fg] + 0.50 * seg_col[fg]
  ext_e, int_e = _compute_segment_outline_mask(atomic_id)
  blended[ext_e] = 0.25 * blended[ext_e] + 0.75 * np.array([0.05, 0.05, 0.08], dtype=np.float32)
  blended[int_e] = 0.20 * blended[int_e] + 0.80 * np.array([0.05, 0.05, 0.08], dtype=np.float32)

  ep_list = (arg7_partial_closures or {}).get("endpoints") if isinstance(arg7_partial_closures, dict) else None
  ov_abs = _draw_numbered_panel(blended, catalog, px_aspect, out_overview, [cx0, cy0, cx1, cy1], f"Atomic Segments (K={n_segs})", arg6_endpoints=ep_list)

  tile_paths = []
  med_width = float(np.median([float(c.get("max_inscribed_radius_px", 15.0)) * 2.0 for c in catalog])) if catalog else 40.0
  need_tiles = bool(tiles_dir and (n_segs > 45 or med_width < 28.0))
  if need_tiles:
    os.makedirs(tiles_dir, exist_ok=True)
    n_grid = 3 if n_segs > 90 else 2
    step_y = max(1, crop_h // n_grid)
    step_x = max(1, crop_w // n_grid)
    ov_y = max(16, int(round(step_y * 0.14)))
    ov_x = max(16, int(round(step_x * 0.14)))
    for rr in range(n_grid):
      y0 = max(cy0, cy0 + rr * step_y - (ov_y if rr > 0 else 0))
      y1 = min(cy1, cy0 + (rr + 1) * step_y + (ov_y if rr + 1 < n_grid else 0))
      if rr + 1 == n_grid:
        y1 = cy1
      for cc in range(n_grid):
        x0 = max(cx0, cx0 + cc * step_x - (ov_x if cc > 0 else 0))
        x1 = min(cx1, cx0 + (cc + 1) * step_x + (ov_x if cc + 1 < n_grid else 0))
        if cc + 1 == n_grid:
          x1 = cx1
        if not np.any(atomic_id[y0:y1, x0:x1] > 0):
          continue
        tp = os.path.join(tiles_dir, f"tile_{rr}_{cc}.png")
        tile_paths.append(_draw_numbered_panel(blended, catalog, px_aspect, tp, [x0, y0, x1, y1], f"Tile ({rr},{cc}) [{x0}:{x1}, {y0}:{y1}]"))

  #Return statement
  return ov_abs, tile_paths


def compute_structural_qa_metrics(arg0_atomic_id, arg1_catalog, arg2_layer_masks, arg3_partial_closures, arg4_stage_telemetry=None):
  """Computes non-gameable anti-shatter, anti-chord, ribbon-cluster & pathway-consistency metrics."""
  #Convert from parameters
  aid = arg0_atomic_id.astype(np.int32)
  catalog = arg1_catalog or []
  layers = arg2_layer_masks or {}
  pc = arg3_partial_closures or {}
  tel = arg4_stage_telemetry or {}

  #Declare local instance variables.
  ch, cw = aid.shape[:2]
  fg = aid > 0
  active_px = max(1, int(tel.get("active_alpha_px") or np.count_nonzero(fg)))
  stroke_raw = (layers.get("stroke") > 0) if layers.get("stroke") is not None else np.zeros((ch, cw), dtype=bool)
  bridge_m = (layers.get("closed_dotted") > 0) if layers.get("closed_dotted") is not None else np.zeros((ch, cw), dtype=bool)
  txt_m = (layers.get("text") > 0) if layers.get("text") is not None else np.zeros((ch, cw), dtype=bool)
  sym_m = (layers.get("symbol") > 0) if layers.get("symbol") is not None else np.zeros((ch, cw), dtype=bool)
  riv_m = (layers.get("rivers") > 0) if layers.get("rivers") is not None else np.zeros((ch, cw), dtype=bool)

  #Function body
  _, int_e = _compute_segment_outline_mask(aid)
  raw_dil = cv2.dilate(stroke_raw.astype(np.uint8), np.ones((3, 3), np.uint8)) > 0
  synth_only = bridge_m & (~raw_dil) & fg
  synth_dil = cv2.dilate(synth_only.astype(np.uint8), np.ones((3, 3), np.uint8)) > 0
  n_int = max(1, int(np.count_nonzero(int_e)))
  synthetic_seam_frac = float(np.count_nonzero(int_e & synth_dil & (~raw_dil))) / float(n_int)

  occ_union = cv2.dilate((txt_m | sym_m | riv_m).astype(np.uint8), np.ones((5, 5), np.uint8)) > 0
  n_synth_px = int(np.count_nonzero(synth_only))
  unsupported_bridge_frac = (
    float(np.count_nonzero(synth_only & (~occ_union))) / float(n_synth_px)
    if n_synth_px > 0 else 0.0
  )

  #Detect straight synthetic spiderweb chords in open un-occluded space
  straight_chords = []
  if np.any(synth_only):
    nl_s, lbl_s, st_s, _ = cv2.connectedComponentsWithStats(synth_only.astype(np.uint8), connectivity=8)
    for cid in range(1, nl_s):
      area_c = int(st_s[cid, cv2.CC_STAT_AREA])
      bw_c = int(st_s[cid, cv2.CC_STAT_WIDTH])
      bh_c = int(st_s[cid, cv2.CC_STAT_HEIGHT])
      span_c = math.hypot(float(bw_c), float(bh_c))
      if area_c < 18 or span_c < 20.0:
        continue
      cm = lbl_s == cid
      occ_frac = float(np.mean(occ_union[cm]))
      if occ_frac <= 0.25 and (span_c / max(1.0, float(area_c))) >= 0.65:
        straight_chords.append({"area": area_c, "cx": int(st_s[cid, 0] + bw_c // 2), "cy": int(st_s[cid, 1] + bh_c // 2), "span_px": round(span_c, 1)})

  #Detect parallel-ribbon shatter clusters (e.g. diagonal stripe hatching shattered into ribbon IDs)
  cat_by_id = {int(c["segment_id"]): c for c in catalog}
  tiny_segment_count = sum(1 for c in catalog if int(c["area_px"]) < 150)
  ribbon_angles = {}
  for c in catalog:
    sid = int(c["segment_id"])
    area_s = int(c["area_px"])
    r_ins = float(c.get("max_inscribed_radius_px", 99.0))
    if not (12 <= area_s <= 4000 and r_ins <= 5.0):
      continue
    x0, y0, x1, y1 = [int(v) for v in c["bbox_px"]]
    sub_m = (aid[y0:y1, x0:x1] == sid).astype(np.uint8)
    cnts, _ = cv2.findContours(sub_m, cv2.RETR_EXTERNAL, cv2.CHAIN_APPROX_NONE)
    if not cnts:
      continue
    peri = max(1.0, float(sum(cv2.arcLength(cn, True) for cn in cnts)))
    compact = (4.0 * math.pi * float(area_s)) / (peri * peri)
    if compact >= 0.28:
      continue
    ys_r, xs_r = np.where(sub_m > 0)
    if len(ys_r) < 12:
      continue
    dy_r = ys_r.astype(np.float64) - float(np.mean(ys_r))
    dx_r = xs_r.astype(np.float64) - float(np.mean(xs_r))
    m20 = float(np.mean(dx_r * dx_r))
    m02 = float(np.mean(dy_r * dy_r))
    m11 = float(np.mean(dx_r * dy_r))
    ang_r = (0.5 * math.atan2(2.0 * m11, m20 - m02)) % math.pi
    ribbon_angles[sid] = ang_r

  parallel_ribbon_clusters = []
  vis_rib = set()
  for sid0 in sorted(ribbon_angles):
    if sid0 in vis_rib:
      continue
    comp = []
    q = [sid0]
    vis_rib.add(sid0)
    while q:
      cur = q.pop()
      comp.append(cur)
      for nb in (cat_by_id.get(cur, {}).get("neighbours") or []):
        nb_i = int(nb)
        if nb_i in ribbon_angles and nb_i not in vis_rib:
          #Circular axial difference modulo pi <= 18 deg
          da = abs(ribbon_angles[cur] - ribbon_angles[nb_i])
          da = min(da, math.pi - da)
          if da <= math.radians(18.0):
            vis_rib.add(nb_i)
            q.append(nb_i)
    if len(comp) >= 5:
      angs = [ribbon_angles[s] * 2.0 for s in comp]
      r_bar = math.hypot(sum(math.cos(a) for a in angs), sum(math.sin(a) for a in angs)) / float(len(angs))
      circ_std_deg = math.degrees(0.5 * math.sqrt(max(0.0, -2.0 * math.log(max(1e-6, r_bar)))))
      if circ_std_deg <= 15.0:
        cx_avg = int(round(np.mean([cat_by_id[s]["pole_px"][0] for s in comp])))
        cy_avg = int(round(np.mean([cat_by_id[s]["pole_px"][1] for s in comp])))
        parallel_ribbon_clusters.append({"count": len(comp), "cx": cx_avg, "cy": cy_avg, "std_deg": round(circ_std_deg, 1)})

  #Open-endpoint spatial cluster density
  eps = list(pc.get("endpoints") or [])
  max_ep_cluster = 0
  best_ep_center = None
  if eps:
    ep_xy = np.array([[float(e["y"]), float(e["x"])] for e in eps], dtype=np.float64)
    rad_ep = max(35.0, 0.045 * float(max(ch, cw)))
    tree_ep = cKDTree(ep_xy)
    counts_ep = [len(nb) for nb in tree_ep.query_ball_point(ep_xy, r=rad_ep)]
    idx_best = int(np.argmax(counts_ep))
    max_ep_cluster = int(counts_ep[idx_best])
    best_ep_center = (int(round(ep_xy[idx_best, 1])), int(round(ep_xy[idx_best, 0])))

  stroke_px = int(tel.get("stroke_px_count") or np.count_nonzero(stroke_raw))
  stroke_density_ratio = float(stroke_px) / float(active_px)
  k_raw_shatter = int(tel.get("k_raw_shatter") or len(catalog))
  shatter_expansion_ratio = float(k_raw_shatter) / float(max(1, len(catalog)))

  #Return statement
  return {
    "best_ep_cluster_xy": list(best_ep_center) if best_ep_center else None,
    "longest_synth_chords": sorted(straight_chords, key=lambda d: -d["span_px"])[:5],
    "max_open_endpoint_cluster": int(max_ep_cluster),
    "parallel_ribbon_cluster_count": int(len(parallel_ribbon_clusters)),
    "parallel_ribbon_clusters": parallel_ribbon_clusters[:5],
    "shatter_expansion_ratio": round(shatter_expansion_ratio, 3),
    "straight_open_chord_count": int(len(straight_chords)),
    "stroke_density_ratio": round(stroke_density_ratio, 5),
    "synthetic_seam_frac": round(synthetic_seam_frac, 4),
    "tiny_segment_count": int(tiny_segment_count),
    "tiny_segment_pct": round(100.0 * float(tiny_segment_count) / float(max(1, len(catalog))), 2),
    "unsupported_bridge_frac": round(unsupported_bridge_frac, 4),
  }


def render_anti_hallucination_strips(arg0_hr_rgb, arg1_atomic_id, arg2_layer_masks, arg3_partial_closures, arg4_qa_metrics, arg5_out_path, arg6_bbox_lonlat=None):
  """Renders native-res 4-layer anti-hallucination strips: Raw | Opaque Seams | Neon-Magenta Synth Bridges | Layer Clutter."""
  #Convert from parameters
  aid = arg1_atomic_id.astype(np.int32)
  bbox_lonlat = [float(v) for v in (arg6_bbox_lonlat or [0.0, -5.0, 10.0, 5.0])]
  hr_rgb = arg0_hr_rgb
  layers = arg2_layer_masks or {}
  out_path = str(arg5_out_path)
  pc = arg3_partial_closures or {}
  qa = arg4_qa_metrics or {}

  #Declare local instance variables.
  ch, cw = hr_rgb.shape[:2]
  mid_lat = 0.5 * (bbox_lonlat[1] + bbox_lonlat[3])
  px_aspect = 1.0 / max(0.30, math.cos(math.radians(mid_lat)))
  k2 = np.ones((2, 2), np.uint8)
  k3 = np.ones((3, 3), np.uint8)

  #Function body — Select up to 4 targeted anomaly ROIs (size ~260x260 px native)
  roi_specs = []
  def _add_roi(arg0_title, arg1_cx, arg2_cy, arg3_rad=135):
    x0 = max(0, min(cw - 2 * arg3_rad, int(arg1_cx) - arg3_rad))
    y0 = max(0, min(ch - 2 * arg3_rad, int(arg2_cy) - arg3_rad))
    x1 = min(cw, x0 + 2 * arg3_rad)
    y1 = min(ch, y0 + 2 * arg3_rad)
    if (x1 - x0) >= 64 and (y1 - y0) >= 64:
      roi_specs.append((arg0_title, x0, y0, x1, y1))

  if qa.get("best_ep_cluster_xy"):
    ex, ey = qa["best_ep_cluster_xy"]
    _add_roi(f"Open-EP Cluster (n={qa.get('max_open_endpoint_cluster', 0)})", ex, ey)
  if qa.get("longest_synth_chords"):
    c0 = qa["longest_synth_chords"][0]
    _add_roi(f"Longest Synth Chord (span={c0['span_px']}px)", c0["cx"], c0["cy"])
  if qa.get("parallel_ribbon_clusters"):
    r0 = qa["parallel_ribbon_clusters"][0]
    _add_roi(f"Ribbon Shatter Cluster (n={r0['count']})", r0["cx"], r0["cy"])

  sym_m = layers.get("symbol")
  if sym_m is not None and np.any(sym_m) and len(roi_specs) < 4:
    den_s = cv2.boxFilter((sym_m > 0).astype(np.float32), -1, (65, 65), normalize=True)
    sy_m, sx_m = np.unravel_index(int(np.argmax(den_s)), den_s.shape)
    _add_roi("Peak Symbology Density", int(sx_m), int(sy_m))

  fallback_pts = [(cw // 3, ch // 3), ((2 * cw) // 3, ch // 3), (cw // 2, (2 * ch) // 3), (cw // 4, ch // 2)]
  for fx, fy in fallback_pts:
    if len(roi_specs) >= 4:
      break
    _add_roi(f"Plate Quadrant Sample ({fx},{fy})", fx, fy)

  #Opaque colour map + opaque seam outlines (NO translucent raw-raster bleedthrough!)
  rng = np.random.default_rng(107)
  max_id = max(1, int(np.max(aid)))
  pal = np.zeros((max_id + 1, 3), dtype=np.uint8)
  pal[1:] = rng.integers(55, 235, size=(max_id, 3), dtype=np.uint8)
  opaque_img = pal[aid]
  ext_e, int_e = _compute_segment_outline_mask(aid)
  opaque_img[ext_e] = (250, 250, 40)
  opaque_img[int_e] = (15, 15, 25)

  stroke_raw = (layers.get("stroke") > 0) if layers.get("stroke") is not None else np.zeros((ch, cw), dtype=bool)
  bridge_m = (layers.get("closed_dotted") > 0) if layers.get("closed_dotted") is not None else np.zeros((ch, cw), dtype=bool)
  ocr_box_m = (layers.get("ocr_crossing_boxes") > 0) if layers.get("ocr_crossing_boxes") is not None else np.zeros((ch, cw), dtype=bool)
  synth_only = bridge_m & (~(cv2.dilate(stroke_raw.astype(np.uint8), k3) > 0))

  fig, axes = plt.subplots(len(roi_specs), 4, figsize=(20.0, 4.4 * float(len(roi_specs))), dpi=140)
  if len(roi_specs) == 1:
    axes = np.expand_dims(axes, axis=0)

  for r_idx, (r_title, x0, y0, x1, y1) in enumerate(roi_specs):
    sl = (slice(y0, y1), slice(x0, x1))
    sh_c, sw_c = y1 - y0, x1 - x0
    p_a = hr_rgb[sl].copy()
    p_b = opaque_img[sl].copy()
    p_c = hr_rgb[sl].copy()
    if np.any(ocr_box_m[sl]):
      p_c[ocr_box_m[sl]] = (0, 235, 255)
    if np.any(synth_only[sl]):
      p_c[cv2.dilate(synth_only[sl].astype(np.uint8), k2) > 0] = (255, 0, 255)

    p_d = (hr_rgb[sl].astype(np.float32) * 0.30).astype(np.uint8)
    for k_name, c_rgb, dil in (("pattern_areas", (225, 50, 225), False), ("rivers", (45, 130, 255), False), ("text", (255, 225, 35), False), ("symbol", (0, 240, 255), True), ("stroke", (255, 55, 55), True), ("closed_dotted", (30, 245, 95), True)):
      lm = layers.get(k_name)
      if lm is not None and np.any(lm[sl]):
        m_loc = lm[sl] > 0
        p_d[(cv2.dilate(m_loc.astype(np.uint8), k2) > 0) if dil else m_loc] = c_rgb

    titles = [f"{r_title}\nA: Raw [{x0}:{x1},{y0}:{y1}]", "B: Opaque Segs (Zero Illusion)", "C: Magenta=Synth Bridges", "D: Layers (Red=Ink Cy=Sym Mag=Pat)"]
    for c_idx, (im_p, tit) in enumerate(zip((p_a, p_b, p_c, p_d), titles)):
      ax = axes[r_idx, c_idx]
      ax.imshow(im_p, interpolation="nearest")
      ax.set_xlim(-0.5, sw_c - 0.5)
      ax.set_ylim(sh_c - 0.5, -0.5)
      ax.set_aspect(px_aspect, adjustable="box")
      ax.set_title(tit, fontsize=8.0)
      if c_idx in (2, 3):
        _overlay_partial_closure_markers(ax, pc.get("endpoints"), [x0, y0, x1, y1], arg3_max_markers=25)
      ax.axis("off")

  plt.tight_layout(pad=0.30)
  os.makedirs(os.path.dirname(os.path.abspath(out_path)), exist_ok=True)
  fig.savefig(out_path, bbox_inches="tight", pad_inches=0.05)
  plt.close(fig)

  #Return statement
  return os.path.abspath(out_path)


def render_raw_vs_pred_vlm_audit(arg0_hr_rgb, arg1_atomic_id, arg2_se2_fields, arg3_out_path, arg4_title="", arg5_gt_id=None):
  """Renders high-res 2x2 VLM visual audit sheet (`Raw | Amodal Z-1 | Learned Z-2+Clutter | Atomic Overlay & Diff`)."""
  #Convert from parameters
  aid = np.asarray(arg1_atomic_id, dtype=np.int32)
  gt_id = np.asarray(arg5_gt_id, dtype=np.int32) if arg5_gt_id is not None else None
  hr_rgb = np.asarray(arg0_hr_rgb, dtype=np.uint8)
  out_path = str(arg3_out_path)
  se2 = arg2_se2_fields or {}
  title = str(arg4_title or "Harbinger VLM Visual Audit")

  #Function body
  ch, cw = hr_rgb.shape[:2]
  k_segs = int(np.count_nonzero(np.unique(aid) > 0))
  typ_key = str(se2.get("typology_key") or "unknown")
  typ_probs = se2.get("typology_probs") or []
  top_p_str = f" ({max(typ_probs):.2f})" if typ_probs else ""

  #Panel 1 (Top-Left): Raw map
  p_raw = hr_rgb.copy()

  #Panel 2 (Top-Right): Optical Z-1 Amodal Materials converted from CIELAB back to sRGB
  amo_lab = se2.get("amodal_lab_3d")
  if amo_lab is not None and amo_lab.shape[:2] == (ch, cw):
    lab_u8 = np.empty((ch, cw, 3), dtype=np.uint8)
    lab_u8[:, :, 0] = np.clip(np.round(amo_lab[:, :, 0] * 2.55), 0, 255).astype(np.uint8)
    lab_u8[:, :, 1] = np.clip(np.round(amo_lab[:, :, 1] + 128.0), 0, 255).astype(np.uint8)
    lab_u8[:, :, 2] = np.clip(np.round(amo_lab[:, :, 2] + 128.0), 0, 255).astype(np.uint8)
    p_amo = cv2.cvtColor(lab_u8, cv2.COLOR_LAB2RGB)
  else:
    p_amo = hr_rgb.copy()

  #Panel 3 (Bottom-Left): Raw dimmed + Learned Z-2 Borders (`red/cyan`) + Z-3 Clutter (`yellow`) + Hatch (`magenta`)
  p_prob = (hr_rgb.astype(np.float32) * 0.42).astype(np.uint8)
  p_b3 = se2.get("p_border_3d")
  p_c3 = se2.get("p_clutter_3d")
  p_h3 = se2.get("p_hatch_mat_3d")
  if p_h3 is not None and p_h3.shape == (ch, cw):
    hm = p_h3 >= 0.45
    p_prob[hm] = np.clip(p_prob[hm].astype(np.float32) * 0.55 + np.array([185, 45, 200]) * 0.45, 0, 255).astype(np.uint8)
  if p_c3 is not None and p_c3.shape == (ch, cw):
    cm = p_c3 >= 0.45
    p_prob[cm] = np.clip(p_prob[cm].astype(np.float32) * 0.45 + np.array([250, 220, 40]) * 0.55, 0, 255).astype(np.uint8)
  if p_b3 is not None and p_b3.shape == (ch, cw):
    bm_soft = (p_b3 >= 0.22) & (p_b3 < 0.50)
    bm_hard = p_b3 >= 0.50
    p_prob[bm_soft] = (40, 225, 255)
    p_prob[bm_hard] = (255, 35, 35)

  #Panel 4 (Bottom-Right): Semi-transparent atomic overlay + crisp dark outlines (+ red GT seam overlay if exact GT exists)
  rng = np.random.default_rng(1509)
  max_id = max(1, int(np.max(aid)))
  pal = np.zeros((max_id + 1, 3), dtype=np.uint8)
  pal[1:] = rng.integers(60, 235, size=(max_id, 3), dtype=np.uint8)
  seg_col = pal[aid]
  p_ov = np.where((aid > 0)[:, :, None], np.clip(hr_rgb.astype(np.float32) * 0.48 + seg_col.astype(np.float32) * 0.52, 0, 255).astype(np.uint8), hr_rgb)
  ext_e, int_e = _compute_segment_outline_mask(aid)
  p_ov[ext_e] = (20, 20, 30)
  p_ov[int_e] = (15, 15, 25)
  if gt_id is not None and gt_id.shape == (ch, cw):
    gt_ext, gt_int = _compute_segment_outline_mask(gt_id)
    gt_e = (gt_ext | gt_int) & (~(cv2.dilate((ext_e | int_e).astype(np.uint8), np.ones((5, 5), np.uint8)) > 0))
    if np.any(gt_e):
      p_ov[cv2.dilate(gt_e.astype(np.uint8), np.ones((2, 2), np.uint8)) > 0] = (255, 20, 20)

  #Write EACH of the 4 panes separately at 100% native full resolution (ZERO downsampling!) so VLM optical inspection never misses fine hallucinations!
  os.makedirs(os.path.dirname(os.path.abspath(out_path)), exist_ok=True)
  base_no_ext, ext_p = os.path.splitext(out_path)
  if not ext_p:
    ext_p = ".png"
  hdr_h = 30
  labels = [
    f"1. RAW INPUT | {title}",
    f"2. Z-1 AMODAL MATERIALS | MoE={typ_key}{top_p_str}",
    "3. Z-2 BORDERS (Red>=0.5 Cyan>=0.22) + Z-3 CLUTTER (Yel) + HATCH (Mag)",
    f"4. ATOMIC PREDICTION (K={k_segs})" + (" | Red=Missed GT Seams" if gt_id is not None else ""),
  ]
  pane_suffixes = ("pane1_raw", "pane2_z1_amodal", "pane3_z2_z3_probs", "pane4_atomic_pred")
  for im_src, lbl, suf in zip((p_raw, p_amo, p_prob, p_ov), labels, pane_suffixes):
    bar_nat = np.full((hdr_h, cw, 3), 24, dtype=np.uint8)
    cv2.putText(bar_nat, lbl[:112], (8, 21), cv2.FONT_HERSHEY_SIMPLEX, 0.54, (245, 248, 252), 1, cv2.LINE_AA)
    Image.fromarray(np.vstack([bar_nat, im_src])).save(f"{base_no_ext}_{suf}{ext_p}", compress_level=1)

  #Also write compact 2x2 overview for quick human reference (never used in place of standalone native panes during VLM audit!)
  sc = min(1.0, 960.0 / float(max(ch, cw))) if max(ch, cw) > 960 else max(1.0, min(1.5, 860.0 / float(max(ch, cw))))
  pw, ph = max(64, int(round(cw * sc))), max(64, int(round(ch * sc)))
  tiles_out = []
  for im_src, lbl in zip((p_raw, p_amo, p_prob, p_ov), labels):
    rsz = cv2.resize(im_src, (pw, ph), interpolation=cv2.INTER_AREA if sc < 1.0 else cv2.INTER_NEAREST)
    bar = np.full((hdr_h, pw, 3), 24, dtype=np.uint8)
    cv2.putText(bar, lbl[:96], (8, 21), cv2.FONT_HERSHEY_SIMPLEX, 0.50, (245, 248, 252), 1, cv2.LINE_AA)
    tiles_out.append(np.vstack([bar, rsz]))

  grid = np.vstack([np.hstack([tiles_out[0], tiles_out[1]]), np.hstack([tiles_out[2], tiles_out[3]])])
  Image.fromarray(grid).save(out_path, compress_level=1)

  #Return statement
  return os.path.abspath(out_path)


def render_zoomed_audit_crops(arg0_hr_rgb, arg1_atomic_id, arg2_out_dir, arg3_rois=None, arg4_crop_sz=448, arg5_gt_id=None):
  """Renders 1:1 native-resolution zoomed crops (<=448 px, ZERO downscaling!) of BOTH raw input and atomic prediction for high-magnification VLM screening."""
  hr_rgb = np.asarray(arg0_hr_rgb, dtype=np.uint8)
  aid = np.asarray(arg1_atomic_id, dtype=np.int32)
  gt_id = np.asarray(arg5_gt_id, dtype=np.int32) if arg5_gt_id is not None else None
  out_dir = str(arg2_out_dir)
  csz = max(256, min(512, int(arg4_crop_sz)))
  ch, cw = hr_rgb.shape[:2]
  os.makedirs(out_dir, exist_ok=True)

  rng = np.random.default_rng(1509)
  max_id = max(1, int(np.max(aid)))
  pal = np.zeros((max_id + 1, 3), dtype=np.uint8)
  pal[1:] = rng.integers(60, 235, size=(max_id, 3), dtype=np.uint8)
  seg_col = pal[aid]
  p_ov = np.where((aid > 0)[:, :, None], np.clip(hr_rgb.astype(np.float32) * 0.48 + seg_col.astype(np.float32) * 0.52, 0, 255).astype(np.uint8), hr_rgb)
  ext_e, int_e = _compute_segment_outline_mask(aid)
  p_ov[ext_e] = (20, 20, 30)
  p_ov[int_e] = (15, 15, 25)
  if gt_id is not None and gt_id.shape == (ch, cw):
    gt_ext, gt_int = _compute_segment_outline_mask(gt_id)
    gt_e = (gt_ext | gt_int) & (~(cv2.dilate((ext_e | int_e).astype(np.uint8), np.ones((5, 5), np.uint8)) > 0))
    if np.any(gt_e):
      p_ov[cv2.dilate(gt_e.astype(np.uint8), np.ones((2, 2), np.uint8)) > 0] = (255, 20, 20)

  rois = list(arg3_rois or [])
  if not rois:
    #Default 4 representative 1:1 quadrant/centre crops covering the dense regions of the plate
    for tag, fx, fy in (("nw", 0.28, 0.28), ("ne", 0.72, 0.28), ("sw", 0.28, 0.72), ("se", 0.72, 0.72), ("center", 0.50, 0.50)):
      rois.append((tag, fx, fy))

  written = []
  for tag, fx, fy in rois:
    cx = int(round(float(fx) * float(cw)))
    cy = int(round(float(fy) * float(ch)))
    x0 = max(0, min(max(0, cw - csz), cx - csz // 2))
    y0 = max(0, min(max(0, ch - csz), cy - csz // 2))
    x1 = min(cw, x0 + csz)
    y1 = min(ch, y0 + csz)
    p_raw_c = os.path.join(out_dir, f"zoom_{tag}_raw.png")
    p_pred_c = os.path.join(out_dir, f"zoom_{tag}_pred.png")
    Image.fromarray(hr_rgb[y0:y1, x0:x1]).save(p_raw_c, compress_level=1)
    Image.fromarray(p_ov[y0:y1, x0:x1]).save(p_pred_c, compress_level=1)
    written.append({"tag": tag, "bbox": [x0, y0, x1, y1], "raw": p_raw_c, "pred": p_pred_c})

  #Return statement
  return written
