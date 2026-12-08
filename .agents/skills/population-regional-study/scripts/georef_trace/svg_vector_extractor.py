"""Tier-2 direct SVG vector extraction, warp-field projection, and controlled coastline/seam fuzzing."""

import argparse
import json
import math
import os
import re
import sys
import xml.etree.ElementTree as ET

import cv2
import numpy as np
from PIL import Image
Image.MAX_IMAGE_PIXELS = None
from scipy import ndimage
from svgpathtools import parse_path

SVEA_ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), "../../../../.."))
SHARED_DIR = os.path.join(SVEA_ROOT, "histmap/1.data_raw/population_regional/_shared")
SHARED_LIB_DIR = os.path.join(SHARED_DIR, "lib")
TRACE_DIR = os.path.dirname(os.path.abspath(__file__))
for _d in (SHARED_LIB_DIR, SHARED_DIR, TRACE_DIR):
  if _d not in sys.path:
    sys.path.insert(0, _d)

import viscount_plot_utils as vpu  # noqa: E402
import trace_segmentation_core as tsc  # noqa: E402
import harbinger_denoising as hd  # noqa: E402
import harbinger_segmenter as hseg  # noqa: E402
import verify_georef_env as vge  # noqa: E402


def _parse_length(arg0_val, arg1_default=0.0):
  """Parses SVG numeric length stripping px/pt/mm units."""
  raw = str(arg0_val or "").strip()
  if not raw:
    return float(arg1_default)
  m = re.match(r"^\s*([+-]?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?)", raw)
  return float(m.group(1)) if m else float(arg1_default)


def _parse_svg_transform(arg0_attr):
  """Parses SVG `transform` attribute into a 3x3 homogeneous affine matrix."""
  #Convert from parameters
  attr = str(arg0_attr or "").strip()
  mat = np.eye(3, dtype=np.float64)
  if not attr:
    #Return statement
    return mat

  #Function body
  for fn, arg_str in re.findall(r"([a-zA-Z]+)\s*\(([^)]*)\)", attr):
    nums = [float(x) for x in re.findall(r"[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?", arg_str)]
    t = np.eye(3, dtype=np.float64)
    name = fn.strip().lower()
    if name == "matrix" and len(nums) >= 6:
      t = np.array([[nums[0], nums[2], nums[4]], [nums[1], nums[3], nums[5]], [0.0, 0.0, 1.0]], dtype=np.float64)
    elif name == "translate" and len(nums) >= 1:
      t[0, 2] = nums[0]
      t[1, 2] = nums[1] if len(nums) >= 2 else 0.0
    elif name == "scale" and len(nums) >= 1:
      t[0, 0] = nums[0]
      t[1, 1] = nums[1] if len(nums) >= 2 else nums[0]
    elif name == "rotate" and len(nums) >= 1:
      ang = math.radians(nums[0])
      ca, sa = math.cos(ang), math.sin(ang)
      if len(nums) >= 3:
        cx, cy = nums[1], nums[2]
        t = (
          np.array([[1.0, 0.0, cx], [0.0, 1.0, cy], [0.0, 0.0, 1.0]])
          @ np.array([[ca, -sa, 0.0], [sa, ca, 0.0], [0.0, 0.0, 1.0]])
          @ np.array([[1.0, 0.0, -cx], [0.0, 1.0, -cy], [0.0, 0.0, 1.0]])
        )
      else:
        t = np.array([[ca, -sa, 0.0], [sa, ca, 0.0], [0.0, 0.0, 1.0]], dtype=np.float64)
    elif name == "skewx" and len(nums) >= 1:
      t[0, 1] = math.tan(math.radians(nums[0]))
    elif name == "skewy" and len(nums) >= 1:
      t[1, 0] = math.tan(math.radians(nums[0]))
    mat = mat @ t

  #Return statement
  return mat


def _parse_css_rules(arg0_root):
  """Extracts simple CSS `.class { prop: val; }` declarations from `<style>` blocks."""
  #Convert from parameters
  root = arg0_root

  #Declare local instance variables.
  rules = {}

  #Function body
  for elem in root.iter():
    tag = elem.tag.split("}")[-1].lower()
    if tag != "style" or not elem.text:
      continue
    css_txt = re.sub(r"/\*.*?\*/", "", elem.text, flags=re.S)
    for sel_raw, body in re.findall(r"([^{}]+)\{([^{}]+)\}", css_txt):
      props = {}
      for part in body.split(";"):
        if ":" in part:
          k, v = part.split(":", 1)
          props[k.strip().lower()] = v.strip()
      for sel in sel_raw.split(","):
        sel_s = sel.strip()
        if sel_s.startswith("."):
          cls_name = sel_s[1:].split(":")[0].strip()
          if cls_name:
            rules.setdefault(cls_name, {}).update(props)

  #Return statement
  return rules


def _parse_style_dict(arg0_elem, arg1_css_rules=None):
  """Extracts inherited fill, stroke, class, display, and visibility hints from an SVG element."""
  #Convert from parameters
  css_rules = arg1_css_rules or {}
  elem = arg0_elem

  #Declare local instance variables.
  out = {}
  cls_attr = str(elem.attrib.get("class") or "").strip()

  #Function body
  if cls_attr and css_rules:
    for cls_name in cls_attr.split():
      if cls_name in css_rules:
        out.update(css_rules[cls_name])

  style_str = str(elem.attrib.get("style") or "")
  for part in style_str.split(";"):
    if ":" in part:
      k, v = part.split(":", 1)
      out[k.strip().lower()] = v.strip()

  for k in ("fill", "fill-opacity", "stroke", "stroke-width", "stroke-opacity", "stroke-dasharray", "display", "visibility", "opacity"):
    if k in elem.attrib:
      out[k] = str(elem.attrib[k]).strip()

  #Return statement
  return out


def _is_blue_river_stroke(arg0_stroke_val):
  """Returns True when an SVG stroke colour represents a hydrographic blue/cyan river line."""
  #Convert from parameters
  raw = str(arg0_stroke_val or "").strip().lower()
  if not raw or raw in ("none", "transparent") or raw.startswith("url("):
    #Return statement
    return False

  #Declare local instance variables.
  blue_names = {"aqua", "blue", "cornflowerblue", "cyan", "deepskyblue", "dodgerblue", "lightblue", "royalblue", "skyblue", "steelblue"}
  r_v = g_v = b_v = -1

  #Function body
  if raw in blue_names:
    #Return statement
    return True
  m_hex6 = re.match(r"^#([0-9a-f]{6})$", raw)
  if m_hex6:
    hx = m_hex6.group(1)
    r_v, g_v, b_v = int(hx[0:2], 16), int(hx[2:4], 16), int(hx[4:6], 16)
  else:
    m_hex3 = re.match(r"^#([0-9a-f]{3})$", raw)
    if m_hex3:
      hx = m_hex3.group(1)
      r_v, g_v, b_v = int(hx[0] * 2, 16), int(hx[1] * 2, 16), int(hx[2] * 2, 16)
    else:
      m_rgb = re.match(r"^rgb\s*\(\s*(\d+%?)\s*,\s*(\d+%?)\s*,\s*(\d+%?)\s*\)$", raw)
      if m_rgb:
        vals = []
        for tok in m_rgb.groups():
          vals.append(int(round(float(tok[:-1]) * 2.55)) if tok.endswith("%") else int(tok))
        r_v, g_v, b_v = vals[0], vals[1], vals[2]

  if r_v < 0:
    #Return statement
    return False

  #Return statement
  return bool(b_v >= 115 and (b_v - r_v) >= 28 and b_v >= (g_v - 10))


def _apply_matrix(arg0_pts, arg1_mat):
  """Applies a 3x3 affine matrix to `(N, 2)` coordinates."""
  pts = np.asarray(arg0_pts, dtype=np.float64)
  if pts.ndim != 2 or len(pts) == 0:
    return np.empty((0, 2), dtype=np.float64)
  hom = np.column_stack((pts, np.ones(len(pts), dtype=np.float64)))
  res = (arg1_mat @ hom.T).T
  return res[:, :2]


def _sample_svg_polylines(arg0_d_str, arg1_mat, arg2_chord_px):
  """Densifies SVG `<path d=...>` subpaths (including open border dividers) without curve simplification."""
  #Convert from parameters
  chord_px = max(0.25, float(arg2_chord_px))
  d_str = str(arg0_d_str or "").strip()
  mat = arg1_mat
  if not d_str:
    #Return statement
    return []

  #Function body
  parsed = parse_path(d_str)
  subpaths = parsed.continuous_subpaths()
  lines = []
  for sp in subpaths:
    pts = []
    for seg in sp:
      seg_len = float(seg.length(error=1e-2))
      n_steps = max(2, min(400, int(math.ceil(seg_len / chord_px))))
      for si in range(n_steps):
        c_pt = seg.point(si / float(n_steps))
        pts.append((float(c_pt.real), float(c_pt.imag)))
    if len(sp) > 0:
      end_pt = sp[-1].end
      pts.append((float(end_pt.real), float(end_pt.imag)))
    if len(pts) >= 2:
      lines.append(_apply_matrix(pts, mat))

  #Return statement
  return lines


def _collect_svg_shapes(arg0_root, arg1_base_mat, arg2_chord_px, arg3_options=None):
  """Recursively traverses SVG DOM collecting filled shapes AND stroked/dashed internal divider polylines."""
  #Convert from parameters
  base_mat = arg1_base_mat
  chord_px = float(arg2_chord_px)
  opts = dict(arg3_options or {})
  root = arg0_root

  #Declare local instance variables.
  css_rules = _parse_css_rules(root)
  default_excludes = (
    "fleuve", "river", "riviere", "hydro", "nehir", "gol", "water", "eau",
    "ville", "city", "town", "point", "isaret", "label", "text", "textofalso", "yazi",
    "pays", "legende", "lejant", "legend", "graticule", "grid", "scale",
    "compass", "cote", "costa", "ek-harita", "ek-nehir", "ek-isaret", "ek-yazi",
  )
  shape_excl_tokens = (
    "text", "textofalso", "label", "yazi", "legende", "lejant", "legend",
    "graticule", "grid", "scale", "compass", "ville", "city", "town", "isaret",
    "ek-isaret", "ek-yazi",
  )
  extra_excl = tuple(str(x).strip().lower() for x in (opts.get("exclude_groups") or []) if str(x).strip())
  include_stroked = bool(opts.get("include_stroked_borders", True))
  min_stroke_len = max(2.0, float(opts.get("min_stroke_len_px", 12.0)))
  stroke_whitelist = tuple(str(x).strip().lower() for x in (opts.get("stroke_groups") or []) if str(x).strip())
  shapes = []
  strokes = []

  #Function body
  def _walk(elem, cur_mat, cur_style, grp_tags):
    tag = elem.tag.split("}")[-1].lower()
    if tag in ("defs", "clippath", "mask", "pattern", "metadata", "title", "desc", "style"):
      return
    st = dict(cur_style)
    st.update(_parse_style_dict(elem, css_rules))
    if st.get("display", "").lower() == "none" or st.get("visibility", "").lower() == "hidden":
      return
    if float(_parse_length(st.get("opacity", "1"), 1.0)) <= 0.01:
      return
    mat = cur_mat @ _parse_svg_transform(elem.attrib.get("transform", ""))
    elem_tags = grp_tags
    if tag == "g":
      gid = str(elem.attrib.get("id") or "").strip().lower()
      glbl = str(elem.attrib.get("{http://www.inkscape.org/namespaces/inkscape}label") or "").strip().lower()
      add_t = [t for t in (gid, glbl) if t]
      elem_tags = grp_tags + tuple(add_t)
    tag_blob = " ".join(elem_tags)
    in_wl = bool(stroke_whitelist and any(tok in tag_blob for tok in stroke_whitelist))
    in_shape_excl = any(tok in tag_blob for tok in extra_excl) or ((not in_wl) and any(tok in tag_blob for tok in shape_excl_tokens))
    if in_shape_excl:
      return
    if tag in ("g", "svg"):
      for child in elem:
        _walk(child, mat, st, elem_tags)
      return

    fill_val = str(st.get("fill", "#000000")).strip().lower()
    fill_op = float(_parse_length(st.get("fill-opacity", "1"), 1.0))
    has_fill = not (fill_val in ("none", "transparent") or fill_op <= 0.01)

    stroke_val = str(st.get("stroke", "none")).strip().lower()
    stroke_op = float(_parse_length(st.get("stroke-opacity", "1"), 1.0))
    stroke_w = float(_parse_length(st.get("stroke-width", "1"), 1.0))
    dash_val = str(st.get("stroke-dasharray", "none")).strip().lower()
    has_stroke = bool(stroke_val not in ("", "none", "transparent") and stroke_op > 0.01 and stroke_w > 0.0)
    has_dash = bool(dash_val not in ("", "none"))

    raw_polylines = []
    if tag == "path":
      raw_polylines = _sample_svg_polylines(elem.attrib.get("d", ""), mat, chord_px)
    elif tag in ("polygon", "polyline"):
      raw_pts = re.findall(r"[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?", str(elem.attrib.get("points") or ""))
      if len(raw_pts) >= 4:
        pts = [(float(raw_pts[i]), float(raw_pts[i + 1])) for i in range(0, len(raw_pts) - 1, 2)]
        raw_polylines = [_apply_matrix(pts, mat)]
    elif tag == "line":
      x1 = _parse_length(elem.attrib.get("x1", "0"))
      y1 = _parse_length(elem.attrib.get("y1", "0"))
      x2 = _parse_length(elem.attrib.get("x2", "0"))
      y2 = _parse_length(elem.attrib.get("y2", "0"))
      raw_polylines = [_apply_matrix([(x1, y1), (x2, y2)], mat)]
    elif tag == "rect":
      x = _parse_length(elem.attrib.get("x", "0"))
      y = _parse_length(elem.attrib.get("y", "0"))
      w = _parse_length(elem.attrib.get("width", "0"))
      h = _parse_length(elem.attrib.get("height", "0"))
      if w > 0 and h > 0:
        raw_polylines = [_apply_matrix([(x, y), (x + w, y), (x + w, y + h), (x, y + h)], mat)]
    elif tag in ("circle", "ellipse"):
      cx = _parse_length(elem.attrib.get("cx", "0"))
      cy = _parse_length(elem.attrib.get("cy", "0"))
      rx = _parse_length(elem.attrib.get("rx", elem.attrib.get("r", "0")))
      ry = _parse_length(elem.attrib.get("ry", elem.attrib.get("r", "0")))
      if rx > 0 and ry > 0:
        ths = np.linspace(0.0, 2.0 * math.pi, 48, endpoint=False)
        raw_polylines = [_apply_matrix([(cx + rx * math.cos(t), cy + ry * math.sin(t)) for t in ths], mat)]

    if has_fill:
      rings = [r for r in raw_polylines if len(r) >= 3]
      if rings:
        shapes.append({
          "fill": fill_val,
          "rings": rings,
          "svg_id": str(elem.attrib.get("id") or f"{tag}_{len(shapes) + 1}"),
        })

    if include_stroked and has_stroke and tag in ("path", "polyline", "line", "polygon") and ((not has_fill) or has_dash):
      tag_blob = " ".join(elem_tags)
      in_wl = bool(stroke_whitelist and any(tok in tag_blob for tok in stroke_whitelist))
      in_excl = any(tok in tag_blob for tok in extra_excl) or ((not in_wl) and any(tok in tag_blob for tok in default_excludes))
      ok_group = (not stroke_whitelist or in_wl) and (not in_excl)
      if ok_group and (in_wl or not _is_blue_river_stroke(stroke_val)):
        valid_lines = [ln for ln in raw_polylines if len(ln) >= 2]
        if valid_lines:
          tot_len = sum(float(np.sum(np.hypot(np.diff(ln[:, 0]), np.diff(ln[:, 1])))) for ln in valid_lines)
          if tot_len >= min_stroke_len:
            strokes.append({
              "closed": tag == "polygon",
              "group_tags": list(elem_tags),
              "polylines": valid_lines,
              "stroke": stroke_val,
              "svg_id": str(elem.attrib.get("id") or f"stroke_{len(strokes) + 1}"),
            })

  _walk(root, base_mat, {}, ())

  #Return statement
  return shapes, strokes


def extract_and_fuzz_svg(
  arg0_svg_path,
  arg1_warped_plate,
  arg2_warped_meta,
  arg3_region,
  arg4_out_dir,
  arg5_options=None,
):
  """Extracts raw SVG paths, remaps via saved warp field, and fuzz-snaps to coastlines/seams."""
  #Convert from parameters
  opts = dict(arg5_options or {})
  out_dir = str(arg4_out_dir)
  region = str(arg3_region).upper()
  svg_path = str(arg0_svg_path)
  warped_meta_path = str(arg2_warped_meta)
  warped_plate = str(arg1_warped_plate)

  #Declare local instance variables.
  with open(warped_meta_path, "r", encoding="utf-8-sig") as fh:
    wmeta = json.load(fh)
  wf_path = str(wmeta.get("warp_field_path") or "").strip()
  if not wf_path or not os.path.exists(wf_path):
    stem, _ = os.path.splitext(warped_plate)
    wf_path = f"{stem}_warp_field.npz"
  if not os.path.exists(wf_path):
    raise FileNotFoundError(f"Missing warp field NPZ for SVG projection: {wf_path}")

  wf = np.load(wf_path)
  map_x = wf["map_x"].astype(np.float32)
  map_y = wf["map_y"].astype(np.float32)
  src_w = int(opts.get("src_width") or int(wf["src_w"]))
  src_h = int(opts.get("src_height") or int(wf["src_h"]))
  scale = max(1, int(wf["scale"]))

  r0, r1, c0, c1 = [int(v) for v in wmeta["bbox_grid"]]
  bbox_lonlat = wmeta["bbox_lonlat"]
  hr_path = str(wmeta.get("hr_warped_path") or "").strip()
  img_used = hr_path if (hr_path and os.path.exists(hr_path)) else warped_plate
  hr_rgb_raw = np.array(Image.open(img_used).convert("RGB"), dtype=np.uint8)
  hr_rgb, active_plate, content_bbox, edge_stripped_px = hd.extract_clean_plate_footprint(hr_rgb_raw, arg1_scale=scale)
  ch, cw = hr_rgb.shape[:2]
  if map_x.shape[:2] != (ch, cw):
    map_x = cv2.resize(map_x, (cw, ch), interpolation=cv2.INTER_LINEAR)
    map_y = cv2.resize(map_y, (cw, ch), interpolation=cv2.INTER_LINEAR)

  #Function body
  tree = ET.parse(svg_path)
  root = tree.getroot()
  vb_raw = str(root.attrib.get("viewBox") or "").strip()
  if vb_raw:
    vb_nums = [float(x) for x in re.findall(r"[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?", vb_raw)]
    vx, vy, vw, vh = (vb_nums[0], vb_nums[1], vb_nums[2], vb_nums[3]) if len(vb_nums) >= 4 else (0.0, 0.0, float(src_w), float(src_h))
  else:
    vx, vy = 0.0, 0.0
    vw = _parse_length(root.attrib.get("width", ""), float(src_w))
    vh = _parse_length(root.attrib.get("height", ""), float(src_h))
  sx = float(src_w) / max(1e-6, vw)
  sy = float(src_h) / max(1e-6, vh)
  vb_mat = np.array([[sx, 0.0, -vx * sx], [0.0, sy, -vy * sy], [0.0, 0.0, 1.0]], dtype=np.float64)

  shapes, stroke_paths = _collect_svg_shapes(root, vb_mat, float(opts.get("chord_px", 0.75)), arg3_options=opts)
  svg_id_src = np.zeros((src_h, src_w), dtype=np.int32)
  canvas_area = float(src_h * src_w)
  shape_meta = {}
  next_sid = 1
  for sh in shapes:
    m_tmp = np.zeros((src_h, src_w), dtype=np.uint8)
    pts_list = [np.round(r).astype(np.int32).reshape((-1, 1, 2)) for r in sh["rings"] if len(r) >= 3]
    if not pts_list:
      continue
    cv2.fillPoly(m_tmp, pts_list, 1)
    area_s = float(np.count_nonzero(m_tmp))
    #Skip full-frame background ocean/paper backdrop rectangles (> 70% of canvas)
    if area_s < 6.0 or area_s > 0.70 * canvas_area:
      continue
    svg_id_src[m_tmp > 0] = next_sid
    shape_meta[next_sid] = {"svg_fill": sh["fill"], "svg_id": sh["svg_id"]}
    next_sid += 1

  stroke_thickness_px = max(1, int(opts.get("stroke_thickness_px", 2)))
  bar_thick_src = max(stroke_thickness_px, int(math.ceil(1.6 * max(float(src_w) / max(1, cw), float(src_h) / max(1, ch)))))
  stroke_barrier_src = np.zeros((src_h, src_w), dtype=np.uint8)
  stroke_id_src = np.zeros((src_h, src_w), dtype=np.int32)
  open_subpaths = []
  applied_strokes = 0
  next_sub_id = 1
  for sp in stroke_paths:
    is_closed_sp = bool(sp["closed"])
    for ln in sp["polylines"]:
      span_w = float(np.max(ln[:, 0]) - np.min(ln[:, 0]))
      span_h = float(np.max(ln[:, 1]) - np.min(ln[:, 1]))
      if span_w >= 0.92 * float(src_w) and span_h >= 0.92 * float(src_h):
        continue
      pts_i = np.round(ln).astype(np.int32).reshape((-1, 1, 2))
      if len(pts_i) >= 2:
        cv2.polylines(stroke_barrier_src, [pts_i], is_closed_sp, 1, thickness=bar_thick_src)
        cv2.polylines(stroke_id_src, [pts_i], is_closed_sp, next_sub_id, thickness=bar_thick_src)
        if not is_closed_sp:
          open_subpaths.append((next_sub_id, ln))
        next_sub_id += 1
        applied_strokes += 1

  seal_open_ends_px = max(0, int(opts.get("seal_open_ends_px", 8)))
  if seal_open_ends_px > 0 and open_subpaths:
    shape_edge_src = np.zeros((src_h, src_w), dtype=bool)
    shape_edge_src[:, :-1] |= (svg_id_src[:, :-1] != svg_id_src[:, 1:])
    shape_edge_src[:-1, :] |= (svg_id_src[:-1, :] != svg_id_src[1:, :])
    shape_edge_src[0, :] = True
    shape_edge_src[-1, :] = True
    shape_edge_src[:, 0] = True
    shape_edge_src[:, -1] = True
    seal_src_px = min(24, max(seal_open_ends_px, int(round(seal_open_ends_px * max(float(src_w) / max(1, cw), float(src_h) / max(1, ch))))))
    ray_angles = (0.0, math.radians(15.0), math.radians(-15.0))
    for sub_id, ln in open_subpaths:
      cum = np.concatenate(([0.0], np.cumsum(np.hypot(np.diff(ln[:, 0]), np.diff(ln[:, 1])))))
      tot_l = float(cum[-1])
      if tot_l < 4.0:
        continue
      end_specs = []
      idx_a = int(np.searchsorted(cum, min(tot_l * 0.5, 10.0), side="left"))
      idx_a = max(1, min(len(ln) - 1, idx_a))
      end_specs.append((ln[0], ln[0] - ln[idx_a]))
      idx_b = int(np.searchsorted(cum, max(0.0, tot_l - min(tot_l * 0.5, 10.0)), side="right")) - 1
      idx_b = max(0, min(len(ln) - 2, idx_b))
      end_specs.append((ln[-1], ln[-1] - ln[idx_b]))
      for ep, vec in end_specs:
        vx, vy = float(vec[0]), float(vec[1])
        nrm = math.hypot(vx, vy)
        if nrm <= 1e-4:
          continue
        tx, ty = vx / nrm, vy / nrm
        ex_f, ey_f = float(ep[0]), float(ep[1])
        best_hit = None
        best_r = 1e9
        for ang in ray_angles:
          ca, sa = math.cos(ang), math.sin(ang)
          rx_d = tx * ca - ty * sa
          ry_d = tx * sa + ty * ca
          for rad in range(2, seal_src_px + 1):
            hx = int(round(ex_f + rx_d * rad))
            hy = int(round(ey_f + ry_d * rad))
            if hx < 0 or hx >= src_w or hy < 0 or hy >= src_h:
              hit_pt = (max(0, min(src_w - 1, hx)), max(0, min(src_h - 1, hy)))
              score_r = float(rad) * (1.0 + 0.15 * abs(ang))
              if score_r < best_r:
                best_r = score_r
                best_hit = hit_pt
              break
            hit_pt = None
            for ox, oy in ((0, 0), (-1, 0), (1, 0), (0, -1), (0, 1)):
              nx, ny = hx + ox, hy + oy
              if 0 <= nx < src_w and 0 <= ny < src_h:
                sid_here = int(stroke_id_src[ny, nx])
                if shape_edge_src[ny, nx] or (sid_here > 0 and sid_here != sub_id):
                  hit_pt = (nx, ny)
                  break
            if hit_pt is not None:
              score_r = float(rad) * (1.0 + 0.15 * abs(ang))
              if score_r < best_r:
                best_r = score_r
                best_hit = hit_pt
              break
        if best_hit is not None:
          cv2.line(stroke_barrier_src, (int(round(ex_f)), int(round(ey_f))), (int(best_hit[0]), int(best_hit[1])), 1, thickness=bar_thick_src)

  warped_ids = cv2.remap(
    svg_id_src.astype(np.float32),
    map_x,
    map_y,
    interpolation=cv2.INTER_NEAREST,
    borderMode=cv2.BORDER_CONSTANT,
    borderValue=0.0,
  ).astype(np.int32)

  warped_barrier = np.zeros((ch, cw), dtype=bool)
  if applied_strokes > 0 and np.any(stroke_barrier_src > 0):
    bar_w = cv2.remap(
      stroke_barrier_src.astype(np.float32),
      map_x,
      map_y,
      interpolation=cv2.INTER_NEAREST,
      borderMode=cv2.BORDER_CONSTANT,
      borderValue=0.0,
    ) > 0.5
    warped_barrier = cv2.morphologyEx(bar_w.astype(np.uint8), cv2.MORPH_CLOSE, np.ones((5, 5), np.uint8)) > 0
    warped_barrier = cv2.dilate(warped_barrier.astype(np.uint8), np.ones((2, 2), np.uint8)) > 0

  dom_mask = vpu.load_project_macro_domain_mask(SVEA_ROOT, region) if opts.get("clip_to_domain", False) else None
  land_hr = tsc.load_hr_ne_land_mask(SVEA_ROOT, [r0, r1, c0, c1], scale, arg3_domain_mask=dom_mask)
  if land_hr.shape != (ch, cw):
    land_hr = cv2.resize(land_hr.astype(np.uint8), (cw, ch), interpolation=cv2.INTER_NEAREST) > 0
  land_hr &= active_plate

  warped_ids[~land_hr] = 0
  pre_punch_fg = warped_ids > 0
  if np.any(warped_barrier):
    warped_ids[warped_barrier] = 0

  min_area_px = max(4, int(opts.get("min_area_px", 15)))
  if bool(opts.get("partition_unfilled_land", True)) and np.any(warped_barrier):
    valid_warp = (map_x >= 0.0) & (map_x < float(src_w)) & (map_y >= 0.0) & (map_y < float(src_h))
    unfilled_in = land_hr & valid_warp & (warped_ids == 0) & (~warped_barrier)
    if np.any(unfilled_in):
      nu, ulbl, ustats, _ = cv2.connectedComponentsWithStats(unfilled_in.astype(np.uint8), connectivity=4)
      enc_idx = 1
      for ui in range(1, nu):
        u_area = int(ustats[ui, cv2.CC_STAT_AREA])
        if u_area < min_area_px:
          continue
        ux, uy, uw, uh = int(ustats[ui, cv2.CC_STAT_LEFT]), int(ustats[ui, cv2.CC_STAT_TOP]), int(ustats[ui, cv2.CC_STAT_WIDTH]), int(ustats[ui, cv2.CC_STAT_HEIGHT])
        ya, yb = max(0, uy - 1), min(ch, uy + uh + 1)
        xa, xb = max(0, ux - 1), min(cw, ux + uw + 1)
        um = ulbl[ya:yb, xa:xb] == ui
        dil = ndimage.binary_dilation(um, iterations=1) & (~um)
        if np.any((~valid_warp[ya:yb, xa:xb]) & dil):
          continue
        if np.any(warped_barrier[ya:yb, xa:xb] & dil):
          warped_ids[ulbl == ui] = next_sid
          pre_punch_fg[ulbl == ui] = True
          shape_meta[next_sid] = {"svg_fill": "unfilled", "svg_id": f"stroked_enclosure_{enc_idx}"}
          next_sid += 1
          enc_idx += 1

  #Split every filled shape across punched stroked barriers via 4-connected labelling
  split_id = np.zeros_like(warped_ids)
  final_meta = {}
  cur_id = 1
  for old_id in np.unique(warped_ids):
    if old_id <= 0:
      continue
    nc, cl, cs, _ = cv2.connectedComponentsWithStats((warped_ids == old_id).astype(np.uint8), connectivity=4)
    for ci in range(1, nc):
      if int(cs[ci, cv2.CC_STAT_AREA]) >= min_area_px:
        split_id[cl == ci] = cur_id
        final_meta[cur_id] = shape_meta.get(int(old_id), {})
        cur_id += 1

  #Controlled fuzzing: heal punched barrier pixels cleanly + close <= close_slit_px interior seams + snap coastal overhang
  close_slit_px = max(0, int(opts.get("close_slit_px", 2)))
  fuzz_coast_px = max(0, int(opts.get("fuzz_coast_px", 4)))
  heal_radius = max(close_slit_px, stroke_thickness_px + 3)
  if np.any(split_id > 0):
    fg = split_id > 0
    dt, idx = ndimage.distance_transform_edt(~fg, return_indices=True)
    bar_heal = pre_punch_fg & land_hr & (~fg) & (dt <= float(heal_radius))
    if np.any(bar_heal):
      split_id[bar_heal] = split_id[idx[0], idx[1]][bar_heal]
    fg = split_id > 0
    dt, idx = ndimage.distance_transform_edt(~fg, return_indices=True)
    slit_band = land_hr & (~fg) & (dt <= float(close_slit_px))
    if np.any(slit_band):
      split_id[slit_band] = split_id[idx[0], idx[1]][slit_band]
    if fuzz_coast_px > close_slit_px:
      fg = split_id > 0
      dt, idx = ndimage.distance_transform_edt(~fg, return_indices=True)
      coast_band = land_hr & (~ndimage.binary_erosion(land_hr, iterations=max(2, fuzz_coast_px)))
      snap_mask = coast_band & (~fg) & (dt <= float(fuzz_coast_px))
      if np.any(snap_mask):
        split_id[snap_mask] = split_id[idx[0], idx[1]][snap_mask]

  split_id[~active_plate] = 0
  final_id = np.zeros_like(split_id)
  compact_meta = {}
  new_id = 1
  for old_id in np.unique(split_id):
    if old_id <= 0:
      continue
    nc, cl, cs, _ = cv2.connectedComponentsWithStats((split_id == old_id).astype(np.uint8), connectivity=4)
    for ci in range(1, nc):
      if int(cs[ci, cv2.CC_STAT_AREA]) >= min_area_px:
        final_id[cl == ci] = new_id
        compact_meta[new_id] = final_meta.get(int(old_id), {})
        new_id += 1
  final_meta = compact_meta

  os.makedirs(out_dir, exist_ok=True)
  npy_path = os.path.join(out_dir, "atomic_id_hr.npy")
  png_path = os.path.join(out_dir, "atomic_id_hr.png")
  np.save(npy_path, final_id)
  hseg.encode_id_png(final_id, png_path)

  catalog = hseg.build_atomic_catalog(final_id, hr_rgb, [], bbox_lonlat)
  for item in catalog:
    sm = final_meta.get(int(item["segment_id"]), {})
    item["svg_id"] = sm.get("svg_id", "")
    item["svg_fill"] = sm.get("svg_fill", "")

  cat_path = os.path.join(out_dir, "atomic_catalog.json")
  with open(cat_path, "w", encoding="utf-8") as fh:
    json.dump({"acquisition_tier": "svg_vector", "bbox_lonlat": bbox_lonlat, "content_bbox_px": content_bbox, "hr_scale": scale, "hr_shape": [ch, cw], "segment_count": len(catalog), "segments": catalog}, fh, indent=2)

  ov_path, tile_paths = hseg.render_numbered_segments(
    hr_rgb, final_id, catalog, bbox_lonlat,
    os.path.join(out_dir, "iter_1_numbered_overview.png"),
    os.path.join(out_dir, "iter_1_numbered_tiles"),
    arg6_content_bbox=content_bbox,
  )

  #Return statement
  return {
    "acquisition_tier": "svg_vector",
    "atomic_catalog": os.path.abspath(cat_path),
    "atomic_id_npy": os.path.abspath(npy_path),
    "atomic_id_png": os.path.abspath(png_path),
    "content_bbox_px": content_bbox,
    "edge_artefacts_stripped_px": int(edge_stripped_px),
    "hr_scale": scale,
    "hr_shape": [ch, cw],
    "numbered_overview_png": ov_path,
    "numbered_tiles": tile_paths,
    "ok": len(catalog) > 0,
    "segment_count": len(catalog),
    "stroked_barriers_applied": applied_strokes,
  }


def main():
  """CLI entrypoint extracting and fuzzing Tier-2 SVG vector shapes onto deprojected WGS84 grids."""
  vge.assert_standardised_runtime()
  parser = argparse.ArgumentParser(description="Tier-2 SVG vector extraction & controlled fuzzing onto deprojected SVEA grid.")
  parser.add_argument("--svg", required=True)
  parser.add_argument("--warped-plate", required=True)
  parser.add_argument("--warped-meta", required=True)
  parser.add_argument("--region", required=True)
  parser.add_argument("--out-dir", required=True)
  parser.add_argument("--src-width", type=int, default=0)
  parser.add_argument("--src-height", type=int, default=0)
  parser.add_argument("--fuzz-coast-px", type=int, default=4)
  parser.add_argument("--close-slit-px", type=int, default=2)
  parser.add_argument("--min-area-px", type=int, default=15)
  parser.add_argument("--chord-px", type=float, default=0.75)
  parser.add_argument("--include-stroked-borders", action=argparse.BooleanOptionalAction, default=True)
  parser.add_argument("--partition-unfilled-land", action=argparse.BooleanOptionalAction, default=True)
  parser.add_argument("--stroke-groups", default="", help="Optional comma-separated SVG group id/label whitelist.")
  parser.add_argument("--exclude-groups", default="", help="Optional comma-separated SVG group id/label blacklist.")
  parser.add_argument("--stroke-thickness-px", type=int, default=2)
  parser.add_argument("--min-stroke-len-px", type=float, default=12.0)
  parser.add_argument("--seal-open-ends-px", type=int, default=8)
  parser.add_argument("--clip-domain", dest="clip_to_domain", action="store_true", default=False)
  parser.add_argument("--no-clip-domain", dest="clip_to_domain", action="store_false")
  args = parser.parse_args()

  res = extract_and_fuzz_svg(
    args.svg, args.warped_plate, args.warped_meta, args.region, args.out_dir,
    arg5_options={
      "chord_px": args.chord_px,
      "clip_to_domain": args.clip_to_domain,
      "close_slit_px": args.close_slit_px,
      "exclude_groups": [x.strip() for x in args.exclude_groups.split(",") if x.strip()],
      "fuzz_coast_px": args.fuzz_coast_px,
      "include_stroked_borders": args.include_stroked_borders,
      "min_area_px": args.min_area_px,
      "min_stroke_len_px": args.min_stroke_len_px,
      "partition_unfilled_land": args.partition_unfilled_land,
      "seal_open_ends_px": args.seal_open_ends_px,
      "src_height": args.src_height,
      "src_width": args.src_width,
      "stroke_groups": [x.strip() for x in args.stroke_groups.split(",") if x.strip()],
      "stroke_thickness_px": args.stroke_thickness_px,
    },
  )
  print(json.dumps(res))
  if not res.get("ok"):
    sys.exit(2)


if __name__ == "__main__":
  main()
