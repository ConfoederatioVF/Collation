"""Tier-2 pure-vector PDF extractor: strips native/outlined text, solidifies dashed borders & exports clean SVG."""

import argparse
import html
import json
import os
import sys

import pymupdf

TRACE_DIR = os.path.dirname(os.path.abspath(__file__))
if TRACE_DIR not in sys.path:
  sys.path.insert(0, TRACE_DIR)

import verify_georef_env as vge  # noqa: E402


def _colour_to_hex(arg0_col):
  """Converts a normalised PyMuPDF RGB/gray colour tuple into a lowercase CSS hex string."""
  #Convert from parameters
  col = arg0_col

  #Guard clauses
  if col is None:
    #Return statement
    return "none"

  #Function body
  if isinstance(col, (int, float)):
    v = int(max(0, min(255, round(float(col) * 255.0))))
    #Return statement
    return f"#{v:02x}{v:02x}{v:02x}"
  vals = [float(x) for x in col]
  if len(vals) == 1:
    v = int(max(0, min(255, round(vals[0] * 255.0))))
    #Return statement
    return f"#{v:02x}{v:02x}{v:02x}"
  if len(vals) >= 3:
    r = int(max(0, min(255, round(vals[0] * 255.0))))
    g = int(max(0, min(255, round(vals[1] * 255.0))))
    b = int(max(0, min(255, round(vals[2] * 255.0))))
    #Return statement
    return f"#{r:02x}{g:02x}{b:02x}"

  #Return statement
  return "#000000"


def _drawing_to_svg_d(arg0_drawing, arg1_force_close=False):
  """Converts a PyMuPDF drawing dictionary (`l`, `c`, `re`, `qu` items) into a clean SVG path `d` string."""
  #Convert from parameters
  drawing = arg0_drawing or {}
  force_close = bool(arg1_force_close)

  #Declare local instance variables.
  close_path = bool(drawing.get("closePath", False)) or force_close
  cur_pt = None
  items = list(drawing.get("items") or [])
  parts = []

  #Guard clauses
  if not items:
    #Return statement
    return ""

  #Function body
  for it in items:
    op = str(it[0])
    if op == "l" and len(it) >= 3:
      p0, p1 = it[1], it[2]
      if cur_pt is None or abs(cur_pt[0] - float(p0.x)) > 1e-3 or abs(cur_pt[1] - float(p0.y)) > 1e-3:
        parts.append(f"M {float(p0.x):.3f} {float(p0.y):.3f}")
      parts.append(f"L {float(p1.x):.3f} {float(p1.y):.3f}")
      cur_pt = (float(p1.x), float(p1.y))
    elif op == "c" and len(it) >= 5:
      p0, p1, p2, p3 = it[1], it[2], it[3], it[4]
      if cur_pt is None or abs(cur_pt[0] - float(p0.x)) > 1e-3 or abs(cur_pt[1] - float(p0.y)) > 1e-3:
        parts.append(f"M {float(p0.x):.3f} {float(p0.y):.3f}")
      parts.append(
        f"C {float(p1.x):.3f} {float(p1.y):.3f} "
        f"{float(p2.x):.3f} {float(p2.y):.3f} "
        f"{float(p3.x):.3f} {float(p3.y):.3f}"
      )
      cur_pt = (float(p3.x), float(p3.y))
    elif op == "re" and len(it) >= 2:
      rc = it[1]
      x0, y0, x1, y1 = float(rc.x0), float(rc.y0), float(rc.x1), float(rc.y1)
      parts.append(f"M {x0:.3f} {y0:.3f} L {x1:.3f} {y0:.3f} L {x1:.3f} {y1:.3f} L {x0:.3f} {y1:.3f} Z")
      cur_pt = (x0, y0)
    elif op == "qu" and len(it) >= 2:
      qd = it[1]
      pts = [qd.ul, qd.ur, qd.lr, qd.ll]
      parts.append(
        f"M {float(pts[0].x):.3f} {float(pts[0].y):.3f} "
        f"L {float(pts[1].x):.3f} {float(pts[1].y):.3f} "
        f"L {float(pts[2].x):.3f} {float(pts[2].y):.3f} "
        f"L {float(pts[3].x):.3f} {float(pts[3].y):.3f} Z"
      )
      cur_pt = (float(pts[0].x), float(pts[0].y))

  if close_path and parts and not parts[-1].endswith("Z"):
    parts.append("Z")

  #Return statement
  return " ".join(parts)


def _is_blue_river_rgb(arg0_col):
  """Returns True when an RGB stroke colour represents a hydrographic blue or cyan stream."""
  #Convert from parameters
  col = arg0_col

  #Guard clauses
  if col is None:
    #Return statement
    return False

  #Function body
  if isinstance(col, (int, float)):
    #Return statement
    return False
  vals = [float(x) for x in col]
  if len(vals) < 3:
    #Return statement
    return False
  r, g, b = vals[0], vals[1], vals[2]

  #Return statement
  return bool(b >= 0.45 and (b - r) >= 0.18 and b >= (g - 0.05))


def _is_outlined_glyph(arg0_drawing, arg1_max_pt, arg2_max_luma):
  """Identifies small dark unstroked filled paths typical of outlined-text `*TRZ.pdf` vector maps."""
  #Convert from parameters
  drawing = arg0_drawing or {}
  max_luma = float(arg2_max_luma)
  max_pt = float(arg1_max_pt)

  #Guard clauses
  if drawing.get("color") is not None:
    #Return statement
    return False
  fill = drawing.get("fill")
  rect = drawing.get("rect")
  if fill is None or rect is None:
    #Return statement
    return False

  #Function body
  vals = [float(fill)] if isinstance(fill, (int, float)) else [float(x) for x in fill]
  if not vals or max(vals) > max_luma:
    #Return statement
    return False
  w_pt = float(abs(rect.width))
  h_pt = float(abs(rect.height))

  #Return statement
  return bool(max(w_pt, h_pt) <= max_pt and (w_pt * h_pt) <= (max_pt * max_pt))


def _replay_drawing_on_shape(arg0_shape, arg1_drawing, arg2_solidify_dashes, arg3_emit_fill, arg4_emit_stroke, arg5_min_stroke_w):
  """Replays kept PyMuPDF drawing paths onto an output vector page for crisp cleaned PNG rendering."""
  #Convert from parameters
  drawing = arg1_drawing or {}
  emit_fill = bool(arg3_emit_fill)
  emit_stroke = bool(arg4_emit_stroke)
  min_stroke_w = float(arg5_min_stroke_w)
  shape = arg0_shape
  solidify = bool(arg2_solidify_dashes)

  #Declare local instance variables.
  items = list(drawing.get("items") or [])

  #Guard clauses
  if not items or ((not emit_fill) and (not emit_stroke)):
    #Return statement
    return

  #Function body
  for it in items:
    op = str(it[0])
    if op == "l" and len(it) >= 3:
      shape.draw_line(it[1], it[2])
    elif op == "c" and len(it) >= 5:
      shape.draw_bezier(it[1], it[2], it[3], it[4])
    elif op == "re" and len(it) >= 2:
      shape.draw_rect(it[1])
    elif op == "qu" and len(it) >= 2:
      shape.draw_quad(it[1])

  col_arg = drawing.get("color") if emit_stroke else None
  fill_arg = drawing.get("fill") if emit_fill else None
  width_arg = max(min_stroke_w, float(drawing.get("width") or 0.6)) if emit_stroke else 0.0
  dash_raw = str(drawing.get("dashes") or "").strip()
  dash_arg = None if (solidify or dash_raw in ("", "[] 0", "none", "[]")) else dash_raw
  shape.finish(
    closePath=bool(drawing.get("closePath", False)),
    color=col_arg,
    dashes=dash_arg,
    fill=fill_arg,
    stroke_opacity=float(drawing.get("stroke_opacity", 1.0)) if emit_stroke else 1.0,
    fill_opacity=float(drawing.get("fill_opacity", 1.0)) if emit_fill else 1.0,
    width=width_arg,
  )


def _safe_float(arg0_val, arg1_default=0.0):
  """Safely converts optional numeric scalar values to Python float."""
  if arg0_val is None:
    return float(arg1_default)
  try:
    return float(arg0_val)
  except Exception:
    return float(arg1_default)


def extract_pdf_to_svg(arg0_pdf_path, arg1_out_dir, arg2_options=None):
  """Extracts pure-vector geometry from a Hisatlas PDF, stripping text/rivers and solidifying dashed borders."""
  #Convert from parameters
  options = dict(arg2_options or {})
  out_dir = str(arg1_out_dir)
  pdf_path = str(arg0_pdf_path)

  #Initialise options
  exclude_blue = bool(options.get("exclude_blue_rivers", True))
  max_glyph_luma = float(options.get("max_glyph_luma", 0.28))
  max_glyph_pt = float(options.get("max_glyph_pt", 14.0))
  min_stroke_w_out = max(0.1, float(options.get("min_stroke_width_out", 0.6)))
  page_idx = max(0, int(options.get("page", 0)))
  solidify_dashes = bool(options.get("solidify_dashes", True))
  strip_mode = str(options.get("strip_outlined_glyphs", "auto")).strip().lower()
  stroke_w_max = float(options.get("stroke_width_max", 999.0))
  stroke_w_min = float(options.get("stroke_width_min", 0.0))
  target_width = max(400, min(4500, int(options.get("target_width", 2800))))

  #Guard clauses
  if not os.path.exists(pdf_path):
    raise FileNotFoundError(f"PDF not found: {pdf_path}")

  #Function body
  doc = pymupdf.open(pdf_path)
  if page_idx >= len(doc):
    raise IndexError(f"Page {page_idx} out of range for {pdf_path} (pages={len(doc)})")
  page = doc[page_idx]
  rect = page.rect
  w_pt = max(1.0, float(rect.width))
  h_pt = max(1.0, float(rect.height))

  words_raw = page.get_text("words") or []
  word_count = len(words_raw)
  imgs = page.get_images(full=False) or []
  image_count = len(imgs)
  drawings = page.get_drawings() or []

  is_outlined_text = bool(word_count == 0)
  do_strip_glyphs = (strip_mode == "on") or (strip_mode == "auto" and is_outlined_text)

  labels = []
  for w_item in words_raw:
    x0, y0, x1, y1, txt = float(w_item[0]), float(w_item[1]), float(w_item[2]), float(w_item[3]), str(w_item[4] or "").strip()
    if not txt:
      continue
    cx = 0.5 * (x0 + x1)
    cy = 0.5 * (y0 + y1)
    labels.append({
      "bbox_pt": [round(x0, 2), round(y0, 2), round(x1, 2), round(y1, 2)],
      "center_norm": [round(cx / w_pt, 5), round(cy / h_pt, 5)],
      "center_pt": [round(cx, 2), round(cy, 2)],
      "text": txt,
    })

  os.makedirs(out_dir, exist_ok=True)
  labels_path = os.path.join(out_dir, "pdf_labels.json")
  with open(labels_path, "w", encoding="utf-8") as fh:
    json.dump(labels, fh, indent=2, ensure_ascii=False)

  zoom = float(target_width) / max(w_pt, h_pt)
  if (w_pt * zoom) > 4500.0 or (h_pt * zoom) > 4500.0:
    zoom = 4500.0 / max(w_pt, h_pt)
  mat = pymupdf.Matrix(zoom, zoom)

  ref_lbl_path = os.path.join(out_dir, "reference_labelled.png")
  pix_lbl = page.get_pixmap(matrix=mat, alpha=False)
  pix_lbl.save(ref_lbl_path)

  clean_doc = pymupdf.open()
  clean_page = clean_doc.new_page(width=w_pt, height=h_pt)
  clean_shape = clean_page.new_shape()

  fill_elems = []
  solid_elems = []
  dashed_elems = []
  stats = {
    "blue_rivers_excluded": 0,
    "dashed_paths_solidified": 0,
    "kept_fills": 0,
    "kept_strokes_dashed": 0,
    "kept_strokes_solid": 0,
    "outlined_glyphs_stripped": 0,
  }
  width_buckets = {}

  for idx_d, d in enumerate(drawings):
    if do_strip_glyphs and _is_outlined_glyph(d, max_glyph_pt, max_glyph_luma):
      stats["outlined_glyphs_stripped"] += 1
      continue

    has_fill = d.get("fill") is not None and float(d.get("fill_opacity", 1.0)) > 0.01
    has_stroke = d.get("color") is not None and float(d.get("stroke_opacity", 1.0)) > 0.01
    stroke_w = _safe_float(d.get("width"), 0.0)
    dash_raw = str(d.get("dashes") or "").strip()
    is_dashed = bool(dash_raw not in ("", "[] 0", "none", "[]"))

    if has_stroke:
      b_key = f"{round(stroke_w, 1):.1f}"
      width_buckets[b_key] = int(width_buckets.get(b_key, 0)) + 1

    emit_fill = bool(has_fill)
    emit_stroke = bool(has_stroke and (stroke_w_min <= stroke_w <= stroke_w_max))
    if emit_stroke and exclude_blue and (not emit_fill) and _is_blue_river_rgb(d.get("color")):
      emit_stroke = False
      stats["blue_rivers_excluded"] += 1
    elif emit_stroke and exclude_blue and _is_blue_river_rgb(d.get("color")):
      emit_stroke = False
      stats["blue_rivers_excluded"] += 1

    if emit_fill:
      d_fill = _drawing_to_svg_d(d, arg1_force_close=True)
      if d_fill:
        f_hex = _colour_to_hex(d.get("fill"))
        f_op = max(0.0, min(1.0, _safe_float(d.get("fill_opacity"), 1.0)))
        fill_elems.append(
          f'    <path id="pdf_fill_{idx_d}" d="{html.escape(d_fill)}" fill="{f_hex}" fill-opacity="{f_op:.3f}" stroke="none" />'
        )
        stats["kept_fills"] += 1

    if emit_stroke:
      d_stroke = _drawing_to_svg_d(d, arg1_force_close=False)
      if d_stroke:
        s_hex = _colour_to_hex(d.get("color"))
        s_op = max(0.0, min(1.0, _safe_float(d.get("stroke_opacity"), 1.0)))
        w_out = max(min_stroke_w_out, stroke_w)
        if is_dashed:
          dash_attr = ""
          if solidify_dashes:
            stats["dashed_paths_solidified"] += 1
          else:
            dash_attr = f' stroke-dasharray="{html.escape(dash_raw.split("]")[0].lstrip("[ ").strip())}"'
          dashed_elems.append(
            f'    <path id="pdf_dash_{idx_d}" d="{html.escape(d_stroke)}" fill="none" stroke="{s_hex}" stroke-width="{w_out:.3f}" stroke-opacity="{s_op:.3f}"{dash_attr} />'
          )
          stats["kept_strokes_dashed"] += 1
        else:
          solid_elems.append(
            f'    <path id="pdf_solid_{idx_d}" d="{html.escape(d_stroke)}" fill="none" stroke="{s_hex}" stroke-width="{w_out:.3f}" stroke-opacity="{s_op:.3f}" />'
          )
          stats["kept_strokes_solid"] += 1

    if emit_fill or emit_stroke:
      _replay_drawing_on_shape(clean_shape, d, solidify_dashes, emit_fill, emit_stroke, min_stroke_w_out)

  clean_shape.commit()
  ref_clean_path = os.path.join(out_dir, "reference_clean.png")
  pix_clean = clean_page.get_pixmap(matrix=mat, alpha=False)
  pix_clean.save(ref_clean_path)

  svg_lines = [
    '<?xml version="1.0" encoding="UTF-8"?>',
    f'<svg xmlns="http://www.w3.org/2000/svg" width="{w_pt:.3f}" height="{h_pt:.3f}" viewBox="0 0 {w_pt:.3f} {h_pt:.3f}">',
    '  <g id="pdf_fills">',
    *fill_elems,
    '  </g>',
    '  <g id="pdf_strokes_solid">',
    *solid_elems,
    '  </g>',
    '  <g id="pdf_strokes_dashed">',
    *dashed_elems,
    '  </g>',
    '</svg>',
  ]
  svg_path = os.path.join(out_dir, "cleaned.svg")
  with open(svg_path, "w", encoding="utf-8") as fh:
    fh.write("\n".join(svg_lines))

  report = {
    "blue_rivers_excluded": int(stats["blue_rivers_excluded"]),
    "cleaned_svg": os.path.abspath(svg_path),
    "dashed_paths_solidified": int(stats["dashed_paths_solidified"]),
    "image_count": int(image_count),
    "is_outlined_text": bool(is_outlined_text),
    "is_pure_vector": bool(image_count == 0 and len(drawings) > 0),
    "kept_fills": int(stats["kept_fills"]),
    "kept_strokes_dashed": int(stats["kept_strokes_dashed"]),
    "kept_strokes_solid": int(stats["kept_strokes_solid"]),
    "label_count": len(labels),
    "ok": bool((stats["kept_fills"] + stats["kept_strokes_solid"] + stats["kept_strokes_dashed"]) > 0),
    "outlined_glyphs_stripped": int(stats["outlined_glyphs_stripped"]),
    "page_height_pt": round(h_pt, 3),
    "page_index": int(page_idx),
    "page_width_pt": round(w_pt, 3),
    "pdf_labels_json": os.path.abspath(labels_path),
    "pdf_path": os.path.abspath(pdf_path),
    "raster_shape_px": [int(pix_lbl.height), int(pix_lbl.width)],
    "reference_clean_png": os.path.abspath(ref_clean_path),
    "reference_labelled_png": os.path.abspath(ref_lbl_path),
    "stroke_width_buckets": dict(sorted(width_buckets.items())),
    "total_drawings": len(drawings),
    "word_count": int(word_count),
  }
  rep_path = os.path.join(out_dir, "pdf_extract_report.json")
  with open(rep_path, "w", encoding="utf-8") as fh:
    json.dump(report, fh, indent=2)

  clean_doc.close()
  doc.close()

  #Return statement
  return report


def main():
  """CLI entrypoint converting pure-vector PDF plates to clean `svg_vector_extractor`-ready SVGs."""
  vge.assert_standardised_runtime()
  parser = argparse.ArgumentParser(description="Extract pure-vector geometry from PDFs, stripping text/rivers and solidifying dashes.")
  parser.add_argument("--pdf", required=True)
  parser.add_argument("--out-dir", required=True)
  parser.add_argument("--page", type=int, default=0)
  parser.add_argument("--target-width", type=int, default=2800)
  parser.add_argument("--solidify-dashes", action=argparse.BooleanOptionalAction, default=True)
  parser.add_argument("--strip-outlined-glyphs", choices=["auto", "on", "off"], default="auto")
  parser.add_argument("--max-glyph-pt", type=float, default=14.0)
  parser.add_argument("--max-glyph-luma", type=float, default=0.28)
  parser.add_argument("--exclude-blue-rivers", action=argparse.BooleanOptionalAction, default=True)
  parser.add_argument("--stroke-width-min", type=float, default=0.0)
  parser.add_argument("--stroke-width-max", type=float, default=999.0)
  parser.add_argument("--min-stroke-width-out", type=float, default=0.6)
  args = parser.parse_args()

  rep = extract_pdf_to_svg(
    args.pdf, args.out_dir,
    arg2_options={
      "exclude_blue_rivers": args.exclude_blue_rivers,
      "max_glyph_luma": args.max_glyph_luma,
      "max_glyph_pt": args.max_glyph_pt,
      "min_stroke_width_out": args.min_stroke_width_out,
      "page": args.page,
      "solidify_dashes": args.solidify_dashes,
      "strip_outlined_glyphs": args.strip_outlined_glyphs,
      "stroke_width_max": args.stroke_width_max,
      "stroke_width_min": args.stroke_width_min,
      "target_width": args.target_width,
    },
  )
  print(json.dumps(rep))
  if not rep.get("ok"):
    sys.exit(2)


if __name__ == "__main__":
  main()
