"""Wave 0 Gate 0A shard indexer & Gate 0C read-only preserve corpus catalogue builder (`admin_Atlas`)."""

import argparse
from collections import Counter
from concurrent.futures import ThreadPoolExecutor
import datetime
import glob
import html as html_lib
import json
import os
import re
import sys
import time

import cv2
import numpy as np
from PIL import Image
import pymupdf

Image.MAX_IMAGE_PIXELS = None

SVEA_ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), "../../../../.."))
SHARED_DIR = os.path.join(SVEA_ROOT, "histmap/1.data_raw/population_regional/_shared")
TRACE_DIR = os.path.dirname(os.path.abspath(__file__))
for _d in (SHARED_DIR, TRACE_DIR):
  if _d not in sys.path:
    sys.path.insert(0, _d)

import georef_compute_opt as gco  # noqa: E402
import harbinger_trocr as htr  # noqa: E402
import trace_segmentation_core as tsc  # noqa: E402
import verify_georef_env as vge  # noqa: E402

MACROREGIONS = (
  "AUSTRAL", "CASTLE", "CENTAUR", "HANDBOOK", "INDUS", "JADE", "JAGUAR",
  "MAGNETIC", "MANDALA", "NICETHI", "POLARIS", "PRETA", "QUIPU", "SARAY",
)

HISATLAS_FOLDER_MAP = {
  "africa": ["NICETHI", "HANDBOOK"],
  "arabia": ["HANDBOOK"],
  "balkan_states": ["MAGNETIC", "HANDBOOK"],
  "china": ["JADE"],
  "commonwealth": ["AUSTRAL", "CENTAUR", "MAGNETIC"],
  "europe": ["MAGNETIC"],
  "germany": ["MAGNETIC"],
  "india": ["INDUS"],
  "indochina": ["MANDALA"],
  "insulindia": ["MANDALA"],
  "iran_afghanistan": ["HANDBOOK", "SARAY"],
  "italy": ["MAGNETIC"],
  "middle_east": ["HANDBOOK"],
  "netherlands": ["MAGNETIC"],
  "north_america": ["CENTAUR", "JAGUAR"],
  "south_america": ["QUIPU", "PRETA"],
  "switzerland": ["MAGNETIC"],
  "ussr": ["POLARIS", "SARAY"],
  "varia": ["MAGNETIC"],
}

_BC_LEAP_YEARS = {-45, -42, -39, -36, -33, -30, -27, -24, -21, -18, -15, -12, -9}
_ADMIN_KW = (
  "provinz", "province", "vilayet", "sanjak", "sancak", "eyalet", "bezirk",
  "kreis", "kaza", "mudir", "gouvern", "governorate", "departement",
  "department", "county", "counties", "state", "states", "canton",
  "territory", "territorien", "einteilung", "verwaltung", "administration",
  "administrative", "guberniya", "uezd", "oblast", "okrug", "voivod",
  "herzogtum", "kurfuerstentum", "reichskreis", "satrap", "nomos",
  "caliphate", "abbasid", "umayyad", "ottoman", "osman", "persia", "iran",
  "egypt", "ägypten", "sudan", "syria", "iraq", "anatol", "india", "china",
  "africa", "afrika", "colony", "colonial", "kolonial", "dominion",
  "empire", "kingdom", "königreich", "fürstentum", "balkan", "europe",
  "europa", "germany", "deutschland", "france", "frankreich", "italy",
  "italien", "spain", "spanien", "russia", "russland", "poland", "polen",
)
_EXCL_THEMATIC_KW = (
  "konfession", "religion", "kirch", "bistum", "diözese", "erzbistum",
  "sprachen", "language", "völker", "ethn", "klima", "climate", "niederschlag",
  "vegetation", "geologie", "tektonik", "wirtschaft", "industrie", "bergbau",
  "handel", "trade", "verkehrs", "eisenbahn", "schlacht", "battle", "feldzug",
  "campaign", "siedlung", "hausform", "dorftyp", "vorgeschichte", "steinzeit",
  "bronzezeit", "eisenzeit", "neolith", "altsteinzeit",
)


def _build_year_lookup():
  """Builds sorted `(ts_start, year)` pairs from `-3000..2030` for fast Viscount timestamp decoding."""
  #Declare local instance variables.
  cur = 0
  neg = []
  pos = []

  #Function body
  for yr in range(0, 2031):
    pos.append((cur, yr))
    cur += (366 if _is_leap_year_viscount(yr) else 365) * 1440
  cur = 0
  for yr in range(-1, -3001, -1):
    cur -= (366 if _is_leap_year_viscount(yr) else 365) * 1440
    neg.append((cur, yr))
  neg.reverse()

  #Return statement
  return neg + pos


def _classify_raster_optical(arg0_img_path):
  """Computes fast DCT-draft thumbnail HSV/edge heuristics to separate prose/TOC pages from map plates."""
  #Convert from parameters
  img_path = str(arg0_img_path)

  #Function body
  arr, raw_sz, up_sz, exif_orient = gco.load_jpeg_fast_thumbnail(img_path, arg1_max_dim=320)
  hsv = cv2.cvtColor(arr, cv2.COLOR_RGB2HSV)
  gray = cv2.cvtColor(arr, cv2.COLOR_RGB2GRAY)
  sat = hsv[:, :, 1].astype(np.float32)
  val = hsv[:, :, 2].astype(np.float32)
  mean_sat = float(np.mean(sat))
  chrom_mask = (sat >= 35.0) & (val >= 45.0) & (val <= 245.0)
  frac_chrom = float(np.mean(chrom_mask))
  edges = cv2.Canny(gray, 70, 170)
  edge_density = float(np.mean(edges > 0))
  up_w, up_h = int(up_sz[0]), int(up_sz[1])
  aspect_ratio = round(float(up_w) / float(max(1, up_h)), 3)

  is_prose = bool(frac_chrom < 0.045 and mean_sat < 16.0)
  visual_class = "LIKELY_PROSE_OR_TOC" if is_prose else "LIKELY_MAP_PLATE"

  #Return statement
  return {
    "aspect_ratio": aspect_ratio,
    "edge_density": round(edge_density, 4),
    "exif_orientation": int(exif_orient),
    "frac_chromatic_px": round(frac_chrom, 4),
    "height_px": up_h,
    "mean_sat": round(mean_sat, 2),
    "raw_size_px": raw_sz,
    "visual_class": visual_class,
    "width_px": up_w,
  }


def _extract_title_year_hint(arg0_text):
  """Extracts candidate four-digit historical years from plate titles or filenames."""
  #Convert from parameters
  txt = str(arg0_text or "")

  #Function body
  yrs = [int(y) for y in re.findall(r"\b(1[0-9]{3}|20[0-2][0-9]|[4-9][0-9]{2})\b", txt)]

  #Return statement
  return sorted(set(yrs))[:6]


def _index_hisatlas_html(arg0_hisatlas_dir):
  """Parses Hisatlas `.html` files for plate titles and descriptions indexed by stem and folder."""
  #Convert from parameters
  base_dir = str(arg0_hisatlas_dir)

  #Declare local instance variables.
  by_folder_stem = {}
  by_stem = {}

  #Guard clauses
  if not os.path.isdir(base_dir):
    #Return statement
    return by_folder_stem, by_stem

  #Function body
  for hp in glob.glob(os.path.join(base_dir, "**", "*.html*"), recursive=True):
    rel = os.path.relpath(hp, base_dir).replace("\\", "/")
    parts = rel.split("/")
    folder = parts[0] if len(parts) > 1 else ""
    stem = os.path.splitext(os.path.basename(hp))[0]
    norm_stem = re.sub(r"[^a-z0-9]", "", stem.lower())
    try:
      with open(hp, "r", encoding="utf-8", errors="ignore") as fh:
        raw_h = fh.read()
    except Exception:
      continue
    m_t = re.search(r"<title[^>]*>(.*?)</title>", raw_h, flags=re.I | re.S)
    m_d = re.search(r'<meta[^>]+name=["\']description["\'][^>]+content=["\']([^"\']+)["\']', raw_h, flags=re.I)
    title = html_lib.unescape(re.sub(r"\s+", " ", m_t.group(1))).strip() if m_t else ""
    desc = html_lib.unescape(re.sub(r"\s+", " ", m_d.group(1))).strip() if m_d else ""
    info = {"description": desc, "html_rel": rel, "title": title}
    if norm_stem:
      by_folder_stem[(folder, norm_stem)] = info
      by_stem[norm_stem] = info

  #Return statement
  return by_folder_stem, by_stem


def _inventory_direct_plates(arg0_atlas_dir):
  """Inventories top-level direct macroregion plates inside `admin_Atlas/<REGION>/`."""
  #Convert from parameters
  atlas_dir = str(arg0_atlas_dir)

  #Declare local instance variables.
  items = []

  #Guard clauses
  if not os.path.isdir(atlas_dir):
    #Return statement
    return items

  #Function body
  for root, dirs, files in os.walk(atlas_dir):
    dirs[:] = [d for d in sorted(dirs) if d.lower() != "preserves"]
    for fn in sorted(files):
      if not fn.lower().endswith((".png", ".jpg", ".jpeg", ".tif", ".tiff")):
        continue
      fp = os.path.join(root, fn)
      rel = os.path.relpath(fp, atlas_dir).replace("\\", "/")
      reg = rel.split("/")[0].upper() if "/" in rel else "UNKNOWN"
      with Image.open(fp) as im:
        w_px, h_px = im.size
      items.append({
        "file_bytes": int(os.path.getsize(fp)),
        "height_px": int(h_px),
        "macroregion": reg,
        "path_rel": rel,
        "triage_status": "TIER_3A_DIRECT_DIGITAL",
        "width_px": int(w_px),
        "years_hint": _extract_title_year_hint(fn),
      })

  #Return statement
  return items


def _inventory_hisatlas_pdfs(arg0_hisatlas_dir, arg1_workers=12):
  """Probes all PDFs under `preserves/Hisatlas/` in parallel via PyMuPDF."""
  #Convert from parameters
  base_dir = str(arg0_hisatlas_dir)
  workers = max(1, int(arg1_workers))

  #Declare local instance variables.
  by_folder_stem, by_stem = _index_hisatlas_html(base_dir)
  items = []

  #Guard clauses
  if not os.path.isdir(base_dir):
    #Return statement
    return items

  #Function body
  pdf_paths = sorted(glob.glob(os.path.join(base_dir, "**", "*.pdf"), recursive=True))

  def _probe_one_pdf(arg_pp):
    rel = os.path.relpath(arg_pp, base_dir).replace("\\", "/")
    folder = rel.split("/")[0] if "/" in rel else "varia"
    stem = os.path.splitext(os.path.basename(arg_pp))[0]
    norm_s = re.sub(r"[^a-z0-9]", "", stem.lower())
    norm_no_trz = norm_s[:-3] if norm_s.endswith("trz") else norm_s
    html_info = (
      by_folder_stem.get((folder, norm_s))
      or by_folder_stem.get((folder, norm_no_trz))
      or by_stem.get(norm_s)
      or by_stem.get(norm_no_trz)
      or {}
    )
    try:
      doc = pymupdf.open(arg_pp)
      page = doc[0]
      w_pt = round(float(page.rect.width), 2)
      h_pt = round(float(page.rect.height), 2)
      words_n = len(page.get_text("words") or [])
      imgs_n = len(page.get_images(full=False) or [])
      dr = page.get_drawings() or []
      dashed_n = sum(1 for d in dr if str(d.get("dashes") or "").strip() not in ("", "[] 0", "none", "[]"))
      pages_n = len(doc)
      doc.close()
      is_pure_vec = bool(imgs_n == 0 and len(dr) > 0)
      triage_st = "TIER_2_PDF_VECTOR" if is_pure_vec else "TIER_2_PDF_MIXED_OR_RASTER"
      probe_err = ""
    except Exception as exc:
      w_pt = h_pt = 0.0
      words_n = imgs_n = dashed_n = pages_n = 0
      dr = []
      is_pure_vec = False
      triage_st = "PROBE_ERROR"
      probe_err = str(exc)

    title_txt = str(html_info.get("title") or stem)
    return {
      "dashed_count": int(dashed_n),
      "description": str(html_info.get("description") or ""),
      "drawing_count": len(dr),
      "file_bytes": int(os.path.getsize(arg_pp)),
      "folder": folder,
      "height_pt": h_pt,
      "hgis_checked": "PENDING_GATE_0B",
      "image_count": int(imgs_n),
      "is_outlined_text": bool(words_n == 0 and len(dr) > 0),
      "is_pure_vector": is_pure_vec,
      "macroregions": HISATLAS_FOLDER_MAP.get(folder, ["MAGNETIC"]),
      "pages": int(pages_n),
      "path_rel": f"Hisatlas/{rel}",
      "probe_error": probe_err,
      "title": title_txt,
      "triage_status": triage_st,
      "width_pt": w_pt,
      "word_count": int(words_n),
      "years_hint": _extract_title_year_hint(f"{stem} {title_txt} {html_info.get('description', '')}"),
    }

  with ThreadPoolExecutor(max_workers=workers) as ex:
    items = list(ex.map(_probe_one_pdf, pdf_paths))

  #Return statement
  return items


def _inventory_raster_library(arg0_preserves_dir, arg1_family_key, arg2_rel_subdir, arg3_ocr_reader, arg4_ocr_cache, arg5_ocr_cache_path="", arg6_workers=12):
  """Scans a raster library via parallel DCT optical triage + parallel-decoded compact GPU EasyOCR."""
  #Convert from parameters
  cache = arg4_ocr_cache
  cache_path = str(arg5_ocr_cache_path or "")
  fam_key = str(arg1_family_key)
  ocr_reader = arg3_ocr_reader
  preserves_dir = str(arg0_preserves_dir)
  sub_dir = os.path.join(preserves_dir, arg2_rel_subdir)
  workers = max(1, int(arg6_workers))

  #Declare local instance variables.
  items = []
  rel_root = arg2_rel_subdir.replace("\\", "/")

  #Guard clauses
  if not os.path.isdir(sub_dir):
    #Return statement
    return items

  #Function body — Phase 1: Parallel fast DCT-draft optical classification
  jpg_paths = sorted(glob.glob(os.path.join(sub_dir, "**", "*.jp*g"), recursive=True))
  t_opt = time.perf_counter()
  with ThreadPoolExecutor(max_workers=workers) as ex:
    opt_results = list(ex.map(_classify_raster_optical, jpg_paths))
  print(f"[triage] Optical scan {fam_key}: {len(jpg_paths)} files in {time.perf_counter() - t_opt:.2f}s", flush=True)

  #Select compact representative/complete OCR targets per library
  ocr_targets = []
  map_indices = [idx for idx, opt in enumerate(opt_results) if opt["visual_class"] == "LIKELY_MAP_PLATE"]
  if fam_key == "TAVO":
    sel_indices = set(range(len(jpg_paths)))
    toc_set = set()
  elif fam_key == "Westermann_1972":
    toc_set = set(range(min(14, len(jpg_paths))))
    map_pick = set(map_indices[i] for i in np.linspace(0, max(0, len(map_indices) - 1), min(40, len(map_indices)), dtype=int)) if map_indices else set()
    sel_indices = toc_set | map_pick
  elif fam_key == "GHW":
    #Up to 8 front/TOC pages per Teil + 36 evenly spaced map plates across Teil I-III
    toc_set = set()
    by_teil = {}
    for idx_p, jp in enumerate(jpg_paths):
      rel_p = os.path.relpath(jp, sub_dir).replace("\\", "/")
      teil = rel_p.split("/")[0] if "/" in rel_p else "root"
      by_teil.setdefault(teil, []).append(idx_p)
    for t_list in by_teil.values():
      toc_set.update(t_list[:8])
    map_pick = set(map_indices[i] for i in np.linspace(0, max(0, len(map_indices) - 1), min(36, len(map_indices)), dtype=int)) if map_indices else set()
    sel_indices = toc_set | map_pick
  else:
    toc_set = set(range(min(10, len(jpg_paths))))
    map_pick = set(map_indices[i] for i in np.linspace(0, max(0, len(map_indices) - 1), min(30, len(map_indices)), dtype=int)) if map_indices else set()
    sel_indices = toc_set | map_pick

  for idx_p, jp in enumerate(jpg_paths):
    rel = os.path.relpath(jp, sub_dir).replace("\\", "/")
    full_rel = f"{rel_root}/{rel}"
    if (idx_p in sel_indices) and (full_rel not in cache) and (ocr_reader is not None):
      ocr_targets.append((idx_p, jp, full_rel, idx_p in toc_set))

  #Phase 2: Pre-decode compact 760-px strips in parallel, then run batched sequential GPU EasyOCR
  if ocr_targets and ocr_reader is not None:
    t_ocr = time.perf_counter()

    def _prep_strip(arg_tup):
      _, jp_t, f_rel, is_toc = arg_tup
      try:
        return f_rel, gco.load_jpeg_header_strip_fast(jp_t, arg1_target_width=760, arg2_full_page=is_toc)
      except Exception:
        return f_rel, None

    with ThreadPoolExecutor(max_workers=min(8, workers)) as ex:
      strips = list(ex.map(_prep_strip, ocr_targets))

    for done_i, (f_rel, strip_arr) in enumerate(strips, start=1):
      if strip_arr is None:
        cache[f_rel] = ""
      else:
        hits = []
        try:
          if ocr_reader == "trocr_hybrid":
            for b_hit in htr.run_hybrid_ocr(strip_arr, {"angles_deg": [0], "min_prob_0": 0.25, "ocr_max_dim": 800, "width_ths": 0.55}):
              s_t = str(b_hit.get("text") or "").strip()
              if len(s_t) >= 2:
                hits.append(s_t)
          else:
            for _, txt, prob in ocr_reader.readtext(strip_arr, width_ths=0.55, paragraph=False):
              s_t = str(txt or "").strip()
              if float(prob) >= 0.30 and len(s_t) >= 2:
                hits.append(s_t)
        except Exception:
          pass
        cache[f_rel] = " | ".join(hits[:18])
      if (done_i % 40 == 0) or (done_i == len(strips)):
        print(f"[triage] OCR {fam_key}: {done_i}/{len(strips)} ({time.perf_counter() - t_ocr:.1f}s)", flush=True)
        if cache_path:
          os.makedirs(os.path.dirname(os.path.abspath(cache_path)), exist_ok=True)
          with open(cache_path, "w", encoding="utf-8") as fh:
            json.dump(cache, fh, indent=2, ensure_ascii=False)

  for idx_p, (jp, opt) in enumerate(zip(jpg_paths, opt_results)):
    rel = os.path.relpath(jp, sub_dir).replace("\\", "/")
    full_rel = f"{rel_root}/{rel}"
    ocr_txt = str(cache.get(full_rel) or "")
    txt_low = ocr_txt.lower()
    has_admin = any(kw in txt_low for kw in _ADMIN_KW)
    has_excl = any(kw in txt_low for kw in _EXCL_THEMATIC_KW)
    if opt["visual_class"] == "LIKELY_PROSE_OR_TOC":
      cand_tag = "EXCLUDE_PROSE_OR_TOC"
    elif has_excl and (not has_admin):
      cand_tag = "LIKELY_EXCLUDE_THEMATIC"
    elif has_admin:
      cand_tag = "LIKELY_ADMIN_FALLBACK_CANDIDATE"
    else:
      cand_tag = "PENDING_VISUAL_TRIAGE"

    items.append({
      "aspect_ratio": opt["aspect_ratio"],
      "candidate_tag": cand_tag,
      "edge_density": opt["edge_density"],
      "exif_orientation": opt["exif_orientation"],
      "family": fam_key,
      "frac_chromatic_px": opt["frac_chromatic_px"],
      "header_ocr_snippet": ocr_txt[:220],
      "height_px": opt["height_px"],
      "mean_sat": opt["mean_sat"],
      "path_rel": full_rel,
      "visual_class": opt["visual_class"],
      "width_px": opt["width_px"],
      "years_hint": _extract_title_year_hint(f"{os.path.basename(jp)} {ocr_txt}"),
    })

  #Return statement
  return items


def _is_leap_year_viscount(arg0_y):
  """Checks Gregorian + historical BCE leap year convention used by Viscount shards."""
  y = int(arg0_y)
  if y in _BC_LEAP_YEARS:
    return True
  return ((y % 4 == 0) and (y % 100 != 0)) or ((y % 400 == 0) and y != 4)


def _strip_json_coordinates_bytes(arg0_line_bytes):
  """Strips dense `"coordinates":[...]` payloads from a shard JSONL byte line via C-speed `bytes.find`."""
  #Convert from parameters
  ln = arg0_line_bytes

  #Guard clauses
  key = b'"coordinates":'
  pos = ln.find(key)
  if pos == -1:
    #Return statement
    return ln

  #Function body
  parts = []
  cur = 0
  while pos != -1:
    parts.append(ln[cur:pos])
    end_b = ln.find(b"}", pos + len(key))
    if end_b == -1:
      cur = len(ln)
      break
    cur = end_b
    pos = ln.find(key, cur)
  parts.append(ln[cur:])

  #Return statement
  return b"".join(parts)


def _summarise_single_shard(arg0_tuple):
  """Streams one macroregion JSONL shard skipping GeoJSON coordinate arrays cleanly."""
  #Convert from parameters
  qa_dir, reg, reg_root, shards_dir, ts_yr_table = arg0_tuple

  #Declare local instance variables.
  adm_levels = set()
  adm_pat = re.compile(rb'"adm_level"\s*:\s*(\d+)')
  ent_count = 0
  max_yr = None
  min_yr = None
  qa_pngs = sorted(os.path.basename(p) for p in glob.glob(os.path.join(qa_dir, f"{reg}_*.png"))) if os.path.isdir(qa_dir) else []
  raw_sub = os.path.join(reg_root, reg, "_shared/subadmin")
  raw_files = sum(len(fs) for _, _, fs in os.walk(raw_sub)) if os.path.isdir(raw_sub) else 0
  sp = os.path.join(shards_dir, f"{reg}.jsonl")
  src_counts = Counter()
  src_pat = re.compile(rb'"source"\s*:\s*"([^"]+)"')
  ts_pat = re.compile(rb'"ts"\s*:\s*(-?\d+)')

  #Function body
  if os.path.exists(sp):
    with open(sp, "rb") as fh:
      for raw_ln in fh:
        if not raw_ln.strip():
          continue
        ent_count += 1
        meta_ln = _strip_json_coordinates_bytes(raw_ln)
        m_a = adm_pat.search(meta_ln[:1500])
        if m_a:
          adm_levels.add(int(m_a.group(1)))
        for s_tok in src_pat.findall(meta_ln):
          s0 = s_tok.decode("utf-8", errors="ignore").split(";")[0].strip()
          if s0:
            src_counts[s0] += 1
        for ts_tok in ts_pat.findall(meta_ln):
          yr = _ts_to_year(int(ts_tok), ts_yr_table)
          min_yr = yr if (min_yr is None or yr < min_yr) else min_yr
          max_yr = yr if (max_yr is None or yr > max_yr) else max_yr

  #Return statement
  return reg, {
    "adm_levels_present": sorted(adm_levels),
    "coverage_grade": "PENDING_VISUAL_AUDIT",
    "entity_count": int(ent_count),
    "existing_qa_maps": qa_pngs,
    "local_subadmin_files": int(raw_files),
    "top_sources": [{"count": int(c), "source": k} for k, c in src_counts.most_common(12)],
    "year_range": [min_yr, max_yr],
  }


def _summarise_existing_shards(arg0_svea_root, arg1_workers=12):
  """Indexes all 14 Viscount macroregion shards in parallel without auto-grading STRONG vs WEAK."""
  #Convert from parameters
  svea_root = str(arg0_svea_root)
  workers = max(1, int(arg1_workers))

  #Declare local instance variables.
  qa_dir = os.path.join(svea_root, "histmap/2.data_cleaning/subadmin_Atlas/reports/qa_maps")
  reg_root = os.path.join(svea_root, "histmap/1.data_raw/population_regional")
  shards_dir = os.path.join(svea_root, "histmap/2.data_cleaning/subadmin_Atlas/shards")
  ts_yr_table = _build_year_lookup()

  #Function body
  tasks = [(qa_dir, reg, reg_root, shards_dir, ts_yr_table) for reg in MACROREGIONS]
  with ThreadPoolExecutor(max_workers=min(workers, len(tasks))) as ex:
    results = list(ex.map(_summarise_single_shard, tasks))

  #Return statement
  return {reg: info for reg, info in results}


def _ts_to_year(arg0_ts, arg1_table):
  """Converts a Viscount minute timestamp into integer calendar year via binary search."""
  ts = int(arg0_ts)
  lo, hi = 0, len(arg1_table) - 1
  while lo < hi:
    mid = (lo + hi + 1) // 2
    if arg1_table[mid][0] <= ts:
      lo = mid
    else:
      hi = mid - 1
  return int(arg1_table[lo][1])


def build_preserve_catalogue(arg0_out_path, arg1_options=None):
  """Builds the master Gate 0A + Gate 0C `preserve_catalogue.json5` with workstation compute scaling."""
  #Convert from parameters
  options = dict(arg1_options or {})
  out_path = str(arg0_out_path)

  #Initialise options
  cache_path = str(options.get("ocr_cache") or os.path.join(SVEA_ROOT, "tests/diagnostics/wave0_smoke/triage_ocr_cache.json"))
  run_ocr = bool(options.get("run_ocr", True))

  #Declare local instance variables.
  atlas_dir = os.path.join(SVEA_ROOT, "histmap/1.data_raw/admin_Atlas")
  compute_prof = gco.apply_workstation_compute_profile(12)
  preserves_dir = os.path.join(atlas_dir, "preserves")
  t0 = time.perf_counter()
  workers = int(compute_prof["max_workers"])

  #Function body
  print(f"[triage] Workstation profile: workers={workers}, below_normal={compute_prof['priority_below_normal']}", flush=True)
  ocr_cache = {}
  if os.path.exists(cache_path):
    try:
      with open(cache_path, "r", encoding="utf-8") as fh:
        ocr_cache = json.load(fh)
    except Exception:
      ocr_cache = {}

  t_s = time.perf_counter()
  macro_index = _summarise_existing_shards(SVEA_ROOT, workers)
  print(f"[triage] Indexed 14 shards in {time.perf_counter() - t_s:.2f}s", flush=True)

  direct_plates = _inventory_direct_plates(atlas_dir)
  t_h = time.perf_counter()
  hisatlas_pdfs = _inventory_hisatlas_pdfs(os.path.join(preserves_dir, "Hisatlas"), workers)
  print(f"[triage] Probed {len(hisatlas_pdfs)} Hisatlas PDFs in {time.perf_counter() - t_h:.2f}s", flush=True)

  reader = ("trocr_hybrid" if htr.is_carto_trocr_available() else tsc._get_ocr_reader(["de", "en"])) if run_ocr else None
  tavo_plates = _inventory_raster_library(preserves_dir, "TAVO", "TAVO (Tubinger Atlas des Vorderen Orients)", reader, ocr_cache, cache_path, workers)
  ghw_plates = _inventory_raster_library(preserves_dir, "GHW", "Grosser Historischer Weltatlas", reader, ocr_cache, cache_path, workers)
  haa_plates = _inventory_raster_library(preserves_dir, "HAA", "Historical Atlas of Africa", reader, ocr_cache, cache_path, workers)
  wes_plates = _inventory_raster_library(preserves_dir, "Westermann_1972", "Westermann 1972", reader, ocr_cache, cache_path, workers)

  if ocr_cache:
    os.makedirs(os.path.dirname(os.path.abspath(cache_path)), exist_ok=True)
    with open(cache_path, "w", encoding="utf-8") as fh:
      json.dump(ocr_cache, fh, indent=2, ensure_ascii=False)

  def _lib_stats(arg_list):
    return {
      "admin_candidates": sum(1 for x in arg_list if x["candidate_tag"] == "LIKELY_ADMIN_FALLBACK_CANDIDATE"),
      "likely_map_plate": sum(1 for x in arg_list if x["visual_class"] == "LIKELY_MAP_PLATE"),
      "likely_prose_or_toc": sum(1 for x in arg_list if x["visual_class"] == "LIKELY_PROSE_OR_TOC"),
      "total": len(arg_list),
    }

  catalogue = {
    "generated_utc": datetime.datetime.now(datetime.timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
    "gate_0a_note": "coverage_grade stays PENDING_VISUAL_AUDIT until H_render_labelled_adm_qa.py renders are visually audited against the known historical record.",
    "summary": {
      "direct_plates": len(direct_plates),
      "elapsed_sec": round(float(time.perf_counter() - t0), 2),
      "ghw": _lib_stats(ghw_plates),
      "haa": _lib_stats(haa_plates),
      "hisatlas_outlined_text_pdfs": sum(1 for x in hisatlas_pdfs if x["is_outlined_text"]),
      "hisatlas_pure_vector_pdfs": sum(1 for x in hisatlas_pdfs if x["is_pure_vector"]),
      "hisatlas_total_pdfs": len(hisatlas_pdfs),
      "tavo": _lib_stats(tavo_plates),
      "westermann_1972": _lib_stats(wes_plates),
    },
    "gate_0a_macroregions": macro_index,
    "direct_macroregion_plates": direct_plates,
    "hisatlas_pdfs": hisatlas_pdfs,
    "raster_libraries": {
      "GHW": ghw_plates,
      "HAA": haa_plates,
      "TAVO": tavo_plates,
      "Westermann_1972": wes_plates,
    },
  }

  os.makedirs(os.path.dirname(os.path.abspath(out_path)), exist_ok=True)
  header = (
    "// Master Gate 0A + Gate 0C Preserve & HGIS-First Coverage Registry (`preserve_catalogue.json5`).\n"
    "// IMPORTANT: Gate 0A coverage_grade MUST be verified visually via H_render_labelled_adm_qa.py against historical records.\n"
  )
  with open(out_path, "w", encoding="utf-8") as fh:
    fh.write(header + json.dumps(catalogue, indent=2, ensure_ascii=False) + "\n")

  #Return statement
  return catalogue


def main():
  """CLI entrypoint building `histmap/2.data_cleaning/subadmin_Atlas/config/preserve_catalogue.json5`."""
  vge.assert_standardised_runtime()
  default_out = os.path.join(SVEA_ROOT, "histmap/2.data_cleaning/subadmin_Atlas/config/preserve_catalogue.json5")
  parser = argparse.ArgumentParser(description="Build HGIS-first Gate 0A + Gate 0C preserve catalogue.")
  parser.add_argument("--out", default=default_out)
  parser.add_argument("--no-ocr", action="store_true")
  parser.add_argument("--ocr-cache", default="")
  args = parser.parse_args()

  cat = build_preserve_catalogue(
    args.out,
    arg1_options={"ocr_cache": args.ocr_cache, "run_ocr": (not args.no_ocr)},
  )
  print(json.dumps(cat["summary"], indent=2))


if __name__ == "__main__":
  main()
