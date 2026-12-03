"""Harbinger v2.1 zero-offset 4-panel diagnostics, symmetric contour renderer, catalog builder & numbered tile view."""

import math
import os

import cv2
import matplotlib
matplotlib.use("Agg")
import matplotlib.pyplot as plt
import numpy as np
from PIL import Image
Image.MAX_IMAGE_PIXELS = None
from scipy import ndimage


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
    dt = ndimage.distance_transform_edt(pad_m)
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


def render_diagnostics_4panel(arg0_hr_rgb, arg1_layer_masks, arg2_clean_rgb, arg3_atomic_id, arg4_bbox_lonlat, arg5_out_path, arg6_ui_excl=None, arg7_content_bbox=None, arg8_fill_seg_id=None, arg9_stroke_seg_id=None, arg10_denoised_base_rgb=None):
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

  for ax, (img_p, tit) in zip(flat_axes, panels):
    ax.imshow(img_p, interpolation="nearest")
    ax.set_xlim(-0.5, sw_c - 0.5)
    ax.set_ylim(sh_c - 0.5, -0.5)
    ax.set_aspect(px_aspect, adjustable="box")
    ax.set_title(tit, fontsize=8.4)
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


def _draw_numbered_panel(arg0_blended, arg1_catalog, arg2_px_aspect, arg3_out_path, arg4_crop=None, arg5_title=""):
  """Renders one exact-registration numbered segment panel with locked extent and clipped labels."""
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
  disp_w = max(1.0, float(sw))
  disp_h = max(1.0, float(sh) * px_aspect)
  fig_w = max(8.5, min(14.0, 12.0 * (disp_w / max(disp_w, disp_h)) + 1.5))
  fig_h = max(5.0, fig_w * (disp_h / disp_w))

  fig, ax = plt.subplots(1, 1, figsize=(fig_w, fig_h), dpi=165)
  ax.imshow(np.clip(sub, 0.0, 1.0), interpolation="nearest")
  ax.set_xlim(-0.5, sw - 0.5)
  ax.set_ylim(sh - 0.5, -0.5)
  ax.set_aspect(px_aspect, adjustable="box")

  placed = []
  min_dx = max(14.0, sw * 0.032)
  min_dy = max(10.0, sh * 0.025)
  pad_x = min(14.0, sw * 0.02)
  pad_y = min(10.0, sh * 0.02)
  for item in sorted(catalog, key=lambda d: -int(d["area_px"])):
    px, py = item["pole_px"]
    if not (x0 <= px < x1 and y0 <= py < y1):
      continue
    lx, ly = float(px - x0), float(py - y0)
    if crop is None and any(abs(lx - bx) < min_dx and abs(ly - by) < min_dy for bx, by in placed):
      continue
    placed.append((lx, ly))
    tx = float(np.clip(lx, pad_x, max(pad_x, sw - 1.0 - pad_x)))
    ty = float(np.clip(ly, pad_y, max(pad_y, sh - 1.0 - pad_y)))
    ax.text(
      tx, ty, str(item["segment_id"]),
      fontsize=6.4 if crop is None else 7.2,
      fontweight="bold",
      color="#0f172a",
      ha="center",
      va="center",
      clip_on=True,
      bbox={"boxstyle": "round,pad=0.12", "fc": "white", "ec": "#334155", "alpha": 0.88, "lw": 0.45},
    )
  if title:
    ax.set_title(title, fontsize=9.5)
  ax.axis("off")
  plt.tight_layout(pad=0.15)
  os.makedirs(os.path.dirname(os.path.abspath(out_path)), exist_ok=True)
  fig.savefig(out_path, bbox_inches="tight", pad_inches=0.04)
  plt.close(fig)

  #Return statement
  return os.path.abspath(out_path)


def render_numbered_segments(arg0_hr_rgb, arg1_atomic_id, arg2_catalog, arg3_bbox_lonlat, arg4_out_overview, arg5_tiles_dir="", arg6_content_bbox=None):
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

  ov_abs = _draw_numbered_panel(blended, catalog, px_aspect, out_overview, [cx0, cy0, cx1, cy1], f"Atomic Segments (K={n_segs})")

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
