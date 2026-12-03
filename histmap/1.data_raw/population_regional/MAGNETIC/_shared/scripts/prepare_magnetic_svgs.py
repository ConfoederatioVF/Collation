#!/usr/bin/env python3
"""SVG Hygiene pre-processor for Project MAGNETIC Tier-2 vector plates.

Strips all text glyphs, city stars/markers, hillshades, rivers, lakes, seas,
gridlines, inset maps, and legend boxes into clean `*_clean.svg` files with
inline `fill` attributes ready for `svg_vector_extractor.py`.
"""

import copy
import os
import re
import xml.etree.ElementTree as ET


SVG_NS = "http://www.w3.org/2000/svg"
ET.register_namespace("", SVG_NS)

RAW_PLATES_DIR = os.path.join(
  "histmap",
  "1.data_raw",
  "population_regional",
  "MAGNETIC",
  "_shared",
  "subadmin_hgis",
  "raw_sources",
  "plates",
)
CLEAN_OUT_DIR = os.path.join(
  "histmap",
  "1.data_raw",
  "population_regional",
  "MAGNETIC",
  "_shared",
  "subadmin_hgis",
  "parsed",
  "clean_svgs",
)


def _parse_style(arg0_el):
  """Extracts effective inline fill and display properties from an SVG element."""
  out_dict = {}
  style_str = arg0_el.attrib.get("style", "")
  for part in style_str.split(";"):
    if ":" in part:
      k, v = part.split(":", 1)
      out_dict[k.strip().lower()] = v.strip()
  for attr_key in ("fill", "fill-opacity", "opacity", "display", "visibility"):
    if attr_key in arg0_el.attrib:
      out_dict[attr_key] = arg0_el.attrib[attr_key].strip()
  return out_dict


def _make_clean_root(arg0_src_root):
  """Creates an empty SVG root preserving viewBox/width/height from source."""
  new_root = ET.Element(f"{{{SVG_NS}}}svg")
  for k in ("viewBox", "width", "height"):
    if k in arg0_src_root.attrib:
      new_root.set(k, arg0_src_root.attrib[k])
  new_root.set("version", "1.1")
  return new_root


def _deterministic_palette_hex(arg0_idx):
  """Generates a distinct vivid hex fill colour per SVG polygon index."""
  r = 35 + ((arg0_idx * 73 + 29) % 200)
  g = 35 + ((arg0_idx * 137 + 61) % 200)
  b = 35 + ((arg0_idx * 199 + 113) % 200)
  return f"#{r:02x}{g:02x}{b:02x}"


def _clean_path_element(arg0_el, arg1_fill_hex, arg2_id=None):
  """Clones a path with clean inline fill and no strokes/markers/text styling."""
  new_p = ET.Element(f"{{{SVG_NS}}}path")
  if arg2_id:
    new_p.set("id", str(arg2_id))
  elif "id" in arg0_el.attrib:
    new_p.set("id", arg0_el.attrib["id"])
  new_p.set("d", arg0_el.attrib.get("d", ""))
  if "transform" in arg0_el.attrib:
    new_p.set("transform", arg0_el.attrib["transform"])
  new_p.set("fill", arg1_fill_hex)
  new_p.set("fill-opacity", "1")
  new_p.set("stroke", "none")
  return new_p


def clean_hispania_197bc():
  """Keeps Hispania Ulterior and Hispania Citerior polygons from hispania_197bc.svg."""
  src_path = os.path.join(RAW_PLATES_DIR, "hispania_197bc.svg")
  tree = ET.parse(src_path)
  src_root = tree.getroot()
  clean_root = _make_clean_root(src_root)
  keep_fills = {"#809778", "#d4872f"}
  kept = 0
  for idx, el in enumerate(src_root.iter(f"{{{SVG_NS}}}path")):
    st = _parse_style(el)
    f = st.get("fill", "").lower()
    if f in keep_fills and el.attrib.get("d"):
      fill_hex = _deterministic_palette_hex(kept) if f == "#d4872f" and kept > 1 else f
      if f == "#809778":
        pid = "hispania_ulterior"
      else:
        pid = f"hispania_citerior_{kept}"
      clean_root.append(_clean_path_element(el, f, pid))
      kept += 1
  out_path = os.path.join(CLEAN_OUT_DIR, "hispania_197bc_clean.svg")
  ET.ElementTree(clean_root).write(out_path, encoding="utf-8", xml_declaration=True)
  return kept


def clean_by_layer_whitelist(arg0_src_name, arg1_out_name, arg2_allowed_layer_ids, arg3_unique_palette=False, arg4_skip_group_ids=None, arg5_keep_stroked=False, arg6_split_subpath_ids=None):
  """Extracts closed non-none filled paths (and optional stroked dividers / split multi-subpaths) inside whitelisted SVG layer IDs."""
  src_path = os.path.join(RAW_PLATES_DIR, arg0_src_name)
  src_root = ET.parse(src_path).getroot()
  clean_root = _make_clean_root(src_root)
  skip_ids = set(arg4_skip_group_ids or [])
  allowed_set = set(arg2_allowed_layer_ids)
  split_ids = set(arg6_split_subpath_ids or [])
  kept = 0

  def _walk(node, in_allowed, parent_tx=""):
    nonlocal kept
    tag = node.tag.split("}")[-1]
    if tag in ("text", "tspan", "defs", "style", "title", "metadata", "namedview"):
      return
    gid = node.attrib.get("id", "")
    if gid in skip_ids:
      return
    tx = parent_tx
    if "transform" in node.attrib:
      tx = f"{parent_tx} {node.attrib['transform']}".strip()
    now_allowed = in_allowed or (gid in allowed_set)
    if tag == "path" and now_allowed:
      st = _parse_style(node)
      f = st.get("fill", "").lower()
      disp = st.get("display", "").lower()
      vis = st.get("visibility", "").lower()
      d_attr = node.attrib.get("d", "")
      if disp != "none" and vis != "hidden" and d_attr:
        if f not in ("", "none", "transparent"):
          if gid in split_ids:
            from svgpathtools import parse_path
            for sp_idx, sp in enumerate(parse_path(d_attr).continuous_subpaths()):
              use_fill = _deterministic_palette_hex(kept) if arg3_unique_palette else f
              p_el = ET.Element(f"{{{SVG_NS}}}path")
              p_el.set("id", f"{gid}_sp{sp_idx}")
              p_el.set("d", sp.d())
              if tx:
                p_el.set("transform", tx)
              p_el.set("fill", use_fill)
              p_el.set("fill-opacity", "1")
              p_el.set("stroke", "none")
              clean_root.append(p_el)
              kept += 1
          else:
            use_fill = _deterministic_palette_hex(kept) if arg3_unique_palette else f
            p_el = _clean_path_element(node, use_fill, gid or f"poly_{kept}")
            if tx:
              p_el.set("transform", tx)
            clean_root.append(p_el)
            kept += 1
        elif arg5_keep_stroked:
          stroke_val = ""
          for part in node.attrib.get("style", "").split(";"):
            if ":" in part and part.split(":", 1)[0].strip().lower() == "stroke":
              stroke_val = part.split(":", 1)[1].strip().lower()
          if not stroke_val:
            stroke_val = node.attrib.get("stroke", "").strip().lower()
          if stroke_val and stroke_val not in ("none", "transparent"):
            p_el = ET.Element(f"{{{SVG_NS}}}path")
            p_el.set("id", gid or f"stroke_{kept}")
            p_el.set("d", d_attr)
            if tx:
              p_el.set("transform", tx)
            p_el.set("fill", "none")
            p_el.set("stroke", "#000000")
            p_el.set("stroke-width", "1.5")
            p_el.set("stroke-opacity", "1")
            clean_root.append(p_el)
            kept += 1
      return
    for ch in node:
      _walk(ch, now_allowed, tx)

  _walk(src_root, False, "")
  out_path = os.path.join(CLEAN_OUT_DIR, arg1_out_name)
  ET.ElementTree(clean_root).write(out_path, encoding="utf-8", xml_declaration=True)
  return kept


def clean_carolingian_verdun_843():
  """Inlines CSS fills and keeps the Carolingian kingdom & Brittany fill paths (excluding legend & glyphs)."""
  src_path = os.path.join(RAW_PLATES_DIR, "carolingian_verdun_843.svg")
  src_root = ET.parse(src_path).getroot()
  css_map = {}
  for st_el in src_root.iter(f"{{{SVG_NS}}}style"):
    if st_el.text:
      for cls_name, body in re.findall(r"\.([A-Za-z0-9_-]+)\s*\{([^}]*)\}", st_el.text):
        for kv in body.split(";"):
          if ":" in kv and kv.split(":", 1)[0].strip().lower() == "fill":
            css_map[cls_name] = kv.split(":", 1)[1].strip().lower()
  clean_root = _make_clean_root(src_root)
  # Kingdom fills: Charles (.st14 #ff9079), Lothaire (.st15 #3fc58e), Louis (.st7 #f7eb8b), Brittany (.st5 #b3c3b5 / #d3d3be)
  kingdom_classes = {"st14", "st15", "st7"}
  kept = 0
  for idx, el in enumerate(src_root.iter(f"{{{SVG_NS}}}path")):
    cls = el.attrib.get("class", "").strip()
    if cls in kingdom_classes and el.attrib.get("d"):
      fill_hex = css_map.get(cls, "#cccccc")
      clean_root.append(_clean_path_element(el, fill_hex, f"verdun_{cls}_{idx}"))
      kept += 1
  out_path = os.path.join(CLEAN_OUT_DIR, "carolingian_verdun_843_clean.svg")
  ET.ElementTree(clean_root).write(out_path, encoding="utf-8", xml_declaration=True)
  return kept


def main():
  """Builds all cleaned Tier-2 SVGs under parsed/clean_svgs/."""
  os.makedirs(CLEAN_OUT_DIR, exist_ok=True)
  results = {
    "hispania_197bc_clean.svg": clean_hispania_197bc(),
    "visigothic_586_711_clean.svg": clean_by_layer_whitelist("visigothic_586_711.svg", "visigothic_586_711_clean.svg", ["layer11"], arg3_unique_palette=True),
    "hre_11c_clean.svg": clean_by_layer_whitelist("hre_11c.svg", "hre_11c_clean.svg", ["layer7"], arg3_unique_palette=True, arg6_split_subpath_ids=["path5187"]),
    "france_1000_clean.svg": clean_by_layer_whitelist(
      "france_1000.svg",
      "france_1000_clean.svg",
      ["layer1"],
      arg3_unique_palette=True,
      arg4_skip_group_ids=["ocean", "large_masses_of_water", "dk_kingdom", "is", "nagorno-karabakh", "ru"],
    ),
    "france_1154_clean.svg": clean_by_layer_whitelist("france_1154.svg", "france_1154_clean.svg", ["layer7"], arg3_unique_palette=True, arg5_keep_stroked=True),
    "rumelia_1530_sanjaks_clean.svg": clean_by_layer_whitelist("rumelia_1530_sanjaks.svg", "rumelia_1530_sanjaks_clean.svg", ["birimler"], arg3_unique_palette=True),
    "carolingian_verdun_843_clean.svg": clean_carolingian_verdun_843(),
  }
  for k, v in results.items():
    print(f"{k}: {v} clean polygon paths")


if __name__ == "__main__":
  main()
