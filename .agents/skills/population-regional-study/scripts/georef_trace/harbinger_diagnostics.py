"""Harbinger v2.1 zero-offset 4-panel diagnostics, symmetric contour renderer, catalog builder & numbered tile view."""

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
