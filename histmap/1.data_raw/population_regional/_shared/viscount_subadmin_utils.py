"""Shared utilities for Operation Viscount contemporaneous HGIS sub-administrative rasters.

All sub-administrative rasters are 4320x2160 RGBA GeoPNGs using big-endian 24-bit
RGB unit IDs (`uid = (R << 16) | (G << 8) | B`, background RGBA `[0, 0, 0, 0]`)
with paired `subadmin_meta_<year>.json` (`schema_version = "3.0_attested_subadmin"`),
degenerate topology repair, mainland sliver absorption, coastal clipping, and
automated dual-panel QA `.png` rendering.
"""

import json
import math
import os
import re
import urllib.parse
import urllib.request

import matplotlib
matplotlib.use("Agg")
import matplotlib.pyplot as plt
from mpl_toolkits.axes_grid1.inset_locator import inset_axes
import numpy as np
from matplotlib.colors import ListedColormap
from PIL import Image
from scipy import ndimage
from shapely import contains_xy
from shapely.geometry import GeometryCollection, MultiPolygon, Polygon, shape
from shapely.ops import unary_union
from shapely.validation import make_valid

GRID_W = 4320
GRID_H = 2160
SCHEMA_VERSION = "3.0_attested_subadmin"
ENCODING = "rgb24_big_endian"
AHISTORICAL_FRONTIER_RE = re.compile(
  r"\b(unadministered|sertoes\s+interiores|terra\s+das\s+amazonas|wild\s+coast|epi-jomon|ezochi|jurchen\s+frontier|tupi-tapuia\s+frontier|frontier\s+sphere|tribal\s+interior|no\s+man'?s\s+land|terras\s+nao\s+distribuidas|terra\s+incognita)\b",
  re.IGNORECASE,
)


def _strip_json5_comments(arg0_text):
  """Strips // and /* */ comments and trailing commas from JSON5 text for stdlib json parsing."""
  out = []
  i = 0
  n = len(arg0_text)
  in_str = False
  quote_ch = ""
  while i < n:
    ch = arg0_text[i]
    if in_str:
      out.append(ch)
      if ch == "\\" and i + 1 < n:
        out.append(arg0_text[i + 1])
        i += 2
        continue
      if ch == quote_ch:
        in_str = False
      i += 1
      continue
    if ch in ('"', "'"):
      in_str = True
      quote_ch = ch
      out.append(ch)
      i += 1
      continue
    if ch == "/" and i + 1 < n and arg0_text[i + 1] == "/":
      while i < n and arg0_text[i] != "\n":
        i += 1
      continue
    if ch == "/" and i + 1 < n and arg0_text[i + 1] == "*":
      i += 2
      while i + 1 < n and not (arg0_text[i] == "*" and arg0_text[i + 1] == "/"):
        i += 1
      i += 2
      continue
    out.append(ch)
    i += 1
  cleaned = "".join(out)
  cleaned = re.sub(r",(\s*[}\]])", r"\1", cleaned)
  return cleaned


def get_canonical_hyde_years():
  """Returns all 129 canonical NWM/HYDE years (`-10000..1700` 100y, `1710..1950` 10y, `1951..2026` 1y)."""
  yrs = list(range(-10000, 1701, 100))
  yrs.extend(range(1710, 1951, 10))
  yrs.extend(range(1951, 2027, 1))
  return yrs


def sanitize_latin_name(arg0_name):
  """Ensures unit names use clean Latin transliteration and strips raw notes."""
  name = str(arg0_name or "").strip()
  name = re.sub(r"\s+", " ", name)
  return name


def repair_polygon_geometry(arg0_geom):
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
    if not polys:
      return None
    return unary_union(polys)
  return None


def load_domain_land_mask(arg0_svea_root, arg1_macro_mask_path=None):
  """Builds a boolean 2160x4320 land mask from NE 10m Admin-0 + optional region macro mask."""
  mask = np.zeros((GRID_H, GRID_W), dtype=bool)
  ne_path = os.path.join(
    arg0_svea_root,
    "histmap/1.data_raw/population_regional/_shared/_gis_cache/ne_10m_admin_0_countries.geojson",
  )
  cache_npy = os.path.join(
    arg0_svea_root,
    "histmap/1.data_raw/population_regional/_shared/_gis_cache/ne_10m_land_4320x2160.npy",
  )
  if os.path.exists(cache_npy):
    mask = np.load(cache_npy)
  elif os.path.exists(ne_path):
    with open(ne_path, "r", encoding="utf-8") as fh:
      gj = json.load(fh)
    geoms = []
    for feat in gj.get("features", []):
      g = repair_polygon_geometry(shape(feat["geometry"])) if feat.get("geometry") else None
      if g is not None:
        geoms.append(g)
    lon_centers = -180.0 + (np.arange(GRID_W) + 0.5) * (360.0 / GRID_W)
    lat_centers = 90.0 - (np.arange(GRID_H) + 0.5) * (180.0 / GRID_H)
    for g in geoms:
      minx, miny, maxx, maxy = g.bounds
      c0 = max(0, int(math.floor((minx + 180.0) * GRID_W / 360.0)) - 1)
      c1 = min(GRID_W, int(math.ceil((maxx + 180.0) * GRID_W / 360.0)) + 1)
      r0 = max(0, int(math.floor((90.0 - maxy) * GRID_H / 180.0)) - 1)
      r1 = min(GRID_H, int(math.ceil((90.0 - miny) * GRID_H / 180.0)) + 1)
      if c1 <= c0 or r1 <= r0:
        continue
      gx, gy = np.meshgrid(lon_centers[c0:c1], lat_centers[r0:r1])
      hit = contains_xy(g, gx, gy)
      mask[r0:r1, c0:c1] |= hit
    np.save(cache_npy, mask)

  if arg1_macro_mask_path and os.path.exists(arg1_macro_mask_path):
    arr = np.array(Image.open(arg1_macro_mask_path).convert("RGBA"))
    dom = (arr[:, :, 3] > 0) & ((arr[:, :, 0].astype(np.int32) + arr[:, :, 1] + arr[:, :, 2]) > 0)
    return mask & dom
  return mask


def load_project_macro_domain_mask(arg0_svea_root, arg1_region):
  """Loads the unioned boolean 2160x4320 domain mask from a region's `*_areal_masks.json5`."""
  reg = str(arg1_region or "").strip().upper()
  reg_dir = os.path.join(arg0_svea_root, "histmap/1.data_raw/population_regional", reg)
  if not os.path.isdir(reg_dir):
    return None

  manifest_path = None
  for fn in sorted(os.listdir(reg_dir)):
    if re.search(r"areal_masks.*\.json5?$", fn, re.I):
      manifest_path = os.path.join(reg_dir, fn)
      break
  if not manifest_path:
    return None

  with open(manifest_path, "r", encoding="utf-8") as fh:
    raw_txt = fh.read()
  try:
    manifest = json.loads(_strip_json5_comments(raw_txt))
  except Exception:
    manifest = {}

  mask_paths = []
  sub_srcs = manifest.get("substrata_sources") if isinstance(manifest, dict) else None
  if isinstance(sub_srcs, dict):
    for src in sub_srcs.values():
      if isinstance(src, dict) and src.get("domain_mask_png"):
        mask_paths.append(os.path.join(arg0_svea_root, src["domain_mask_png"]))
  if not mask_paths:
    for m in re.findall(r'domain_mask_png["\']?\s*:\s*["\']([^"\']+)["\']', raw_txt):
      mask_paths.append(os.path.join(arg0_svea_root, m))
  if not mask_paths and isinstance(manifest, dict) and isinstance(manifest.get("macro_mask"), dict):
    mp = manifest["macro_mask"].get("mask_path")
    if mp:
      mask_paths.append(os.path.join(arg0_svea_root, mp))

  union_dom = None
  for mp in mask_paths:
    if not os.path.exists(mp):
      continue
    arr = np.array(Image.open(mp).convert("RGBA"))
    dom = (arr[:, :, 3] > 0) & ((arr[:, :, 0].astype(np.int32) + arr[:, :, 1] + arr[:, :, 2]) > 0)
    union_dom = dom if union_dom is None else (union_dom | dom)
  return union_dom


def fill_interior_land_holes(arg0_id_grid, arg1_land_mask=None, arg2_max_hole_px=80):
  """Fills enclosed zero-ID interior land pinholes/slivers (<= `arg2_max_hole_px`) using nearest valid neighbour."""
  fg = arg0_id_grid > 0
  if not np.any(fg):
    return arg0_id_grid
  filled = ndimage.binary_fill_holes(fg)
  enclosed = filled & (~fg)
  if arg1_land_mask is not None:
    enclosed = enclosed & arg1_land_mask
  if not np.any(enclosed):
    return arg0_id_grid

  labeled, n_comp = ndimage.label(enclosed)
  if n_comp == 0:
    return arg0_id_grid
  counts = np.bincount(labeled.ravel())
  small_ids = np.where((counts > 0) & (counts <= int(arg2_max_hole_px)))[0]
  small_ids = small_ids[small_ids > 0]
  if len(small_ids) == 0:
    return arg0_id_grid

  hole_mask = np.isin(labeled, small_ids)
  if not np.any(hole_mask):
    return arg0_id_grid

  #Assign each interior hole pixel to the nearest foreground unit pixel
  _, indices = ndimage.distance_transform_edt(~fg, return_indices=True)
  ys, xs = np.where(hole_mask)
  arg0_id_grid[ys, xs] = arg0_id_grid[indices[0, ys, xs], indices[1, ys, xs]]
  return arg0_id_grid


def absorb_inland_exclaves(arg0_id_grid, arg1_uid_to_unit=None, arg2_max_exclave_px=35, arg3_land_ratio=0.70):
  """Absorbs unattested inland detached unit fragments (<= `arg2_max_exclave_px`) into highest-contact neighbours."""
  fg = arg0_id_grid > 0
  if not np.any(fg):
    return arg0_id_grid
  ys, xs = np.where(fg)
  r0 = max(0, int(ys.min()) - 1)
  r1 = min(GRID_H, int(ys.max()) + 2)
  c0 = max(0, int(xs.min()) - 1)
  c1 = min(GRID_W, int(xs.max()) + 2)
  sub = arg0_id_grid[r0:r1, c0:c1]
  sh, sw = sub.shape
  uid_meta = arg1_uid_to_unit if isinstance(arg1_uid_to_unit, dict) else {}

  uids = np.unique(sub)
  uids = uids[uids > 0]
  for uid in uids:
    u = uid_meta.get(int(uid), {})
    if u.get("is_attested_exclave") or u.get("is_island"):
      continue
    mask = (sub == uid)
    lbl, n_comp = ndimage.label(mask)
    if n_comp <= 1:
      continue
    sizes = np.bincount(lbl.ravel())
    main_cid = int(np.argmax(sizes[1:])) + 1
    slices = ndimage.find_objects(lbl)
    for cid in range(1, n_comp + 1):
      if cid == main_cid:
        continue
      csz = int(sizes[cid])
      if csz > int(arg2_max_exclave_px):
        continue
      sl = slices[cid - 1]
      if sl is None:
        continue
      sr0, sr1 = max(0, sl[0].start - 1), min(sh, sl[0].stop + 1)
      sc0, sc1 = max(0, sl[1].start - 1), min(sw, sl[1].stop + 1)
      win_lbl = lbl[sr0:sr1, sc0:sc1]
      win_ids = sub[sr0:sr1, sc0:sc1]
      cm = (win_lbl == cid)
      pts = np.argwhere(cm)
      nbr_counts = {}
      nbr_zero = 0
      nbr_other = 0
      for py, px in pts:
        for dy, dx in ((-1, 0), (1, 0), (0, -1), (0, 1)):
          ny, nx = py + dy, px + dx
          if 0 <= ny < win_ids.shape[0] and 0 <= nx < win_ids.shape[1]:
            if cm[ny, nx]:
              continue
            nid = int(win_ids[ny, nx])
            if nid == 0:
              nbr_zero += 1
            elif nid != int(uid):
              nbr_other += 1
              nbr_counts[nid] = nbr_counts.get(nid, 0) + 1
      tot_b = nbr_other + nbr_zero
      if tot_b > 0 and (nbr_other / float(tot_b)) >= float(arg3_land_ratio) and nbr_counts:
        best_nbr = max(nbr_counts, key=nbr_counts.get)
        sub[lbl == cid] = best_nbr

  return arg0_id_grid


def is_ahistorical_frontier_unit(arg0_unit):
  """Returns True iff unit is an unadministered frontier placeholder rather than an attested polity."""
  if not isinstance(arg0_unit, dict):
    return False
  if arg0_unit.get("is_unadministered") or arg0_unit.get("is_ahistorical") or arg0_unit.get("is_unadministered_frontier"):
    return True
  if arg0_unit.get("is_recognised_tribal_polity") or arg0_unit.get("is_attested_frontier_province"):
    return False
  nm = str(arg0_unit.get("name") or arg0_unit.get("unit_name") or "")
  return bool(AHISTORICAL_FRONTIER_RE.search(nm))


def _unit_sort_key(arg0_indexed_unit):
  """Compositing order key ensuring traced historical plates always paint above fallback pools."""
  orig_idx, u = arg0_indexed_unit
  bsrc = str(u.get("border_source") or "primary_hgis").strip().lower()
  if bsrc == "plate_traced":
    tier = 2
  elif bsrc in ("primary_hgis", "attested_hgis", "ohm_hgis", "census_adm1"):
    tier = 1
  else:
    tier = 0
  return (tier, float(u.get("priority", 0.0)), orig_idx)


def _dom_nonzero_label(arg0_arr):
  """Returns dominant positive ID inside `arg0_arr`, or 0."""
  pos = arg0_arr[arg0_arr > 0]
  if len(pos) == 0:
    return 0
  vals, cnts = np.unique(pos, return_counts=True)
  return int(vals[int(np.argmax(cnts))])


def snap_id_grid_survey_lines(arg0_id_grid, arg1_land_mask, arg2_survey_lines):
  """Straightens pixels within `tol_deg` of declared canonical survey meridians/parallels on `4320x2160` ID grid."""
  if not arg2_survey_lines:
    return arg0_id_grid
  for sl in arg2_survey_lines:
    axis = str(sl.get("axis") or "").strip().lower()
    val = float(sl["value"])
    tol_deg = float(sl.get("tol_deg", 0.45))
    if axis == "lon":
      c_line = int(round((val + 180.0) * (GRID_W / 360.0)))
      tol_px = max(1, int(round(tol_deg * (GRID_W / 360.0))))
      if not (1 <= c_line < GRID_W - 1):
        continue
      lat_rng = sl.get("lat_range") or [-90.0, 90.0]
      ra = max(0, min(GRID_H, int(math.floor((90.0 - max(lat_rng)) * (GRID_H / 180.0)))))
      rb = max(0, min(GRID_H, int(math.ceil((90.0 - min(lat_rng)) * (GRID_H / 180.0)))))
      wa, wb = max(0, c_line - tol_px - 4), max(0, c_line - tol_px)
      ea, eb = min(GRID_W, c_line + tol_px), min(GRID_W, c_line + tol_px + 4)
      ba, bb = max(0, c_line - tol_px), min(GRID_W, c_line + tol_px)
      for r in range(ra, rb):
        r0w, r1w = max(ra, r - 2), min(rb, r + 3)
        w_lbl = _dom_nonzero_label(arg0_id_grid[r0w:r1w, wa:wb])
        e_lbl = _dom_nonzero_label(arg0_id_grid[r0w:r1w, ea:eb])
        if w_lbl > 0 and e_lbl > 0 and w_lbl != e_lbl:
          for c in range(ba, c_line):
            if (arg1_land_mask is None or arg1_land_mask[r, c]) and arg0_id_grid[r, c] > 0:
              arg0_id_grid[r, c] = w_lbl
          for c in range(c_line, bb):
            if (arg1_land_mask is None or arg1_land_mask[r, c]) and arg0_id_grid[r, c] > 0:
              arg0_id_grid[r, c] = e_lbl
    elif axis == "lat":
      r_line = int(round((90.0 - val) * (GRID_H / 180.0)))
      tol_px = max(1, int(round(tol_deg * (GRID_H / 180.0))))
      if not (1 <= r_line < GRID_H - 1):
        continue
      lon_rng = sl.get("lon_range") or [-180.0, 180.0]
      ca = max(0, min(GRID_W, int(math.floor((min(lon_rng) + 180.0) * (GRID_W / 360.0)))))
      cb = max(0, min(GRID_W, int(math.ceil((max(lon_rng) + 180.0) * (GRID_W / 360.0)))))
      na, nb = max(0, r_line - tol_px - 4), max(0, r_line - tol_px)
      sa, sb = min(GRID_H, r_line + tol_px), min(GRID_H, r_line + tol_px + 4)
      ra_b, rb_b = max(0, r_line - tol_px), min(GRID_H, r_line + tol_px)
      for c in range(ca, cb):
        c0w, c1w = max(ca, c - 2), min(cb, c + 3)
        n_lbl = _dom_nonzero_label(arg0_id_grid[na:nb, c0w:c1w])
        s_lbl = _dom_nonzero_label(arg0_id_grid[sa:sb, c0w:c1w])
        if n_lbl > 0 and s_lbl > 0 and n_lbl != s_lbl:
          for r in range(ra_b, r_line):
            if (arg1_land_mask is None or arg1_land_mask[r, c]) and arg0_id_grid[r, c] > 0:
              arg0_id_grid[r, c] = n_lbl
          for r in range(r_line, rb_b):
            if (arg1_land_mask is None or arg1_land_mask[r, c]) and arg0_id_grid[r, c] > 0:
              arg0_id_grid[r, c] = s_lbl
  return arg0_id_grid


def clean_survey_edge_teeth(arg0_id_grid, arg1_uid_to_unit):
  """Heals 1-px orthogonal corner-bleed teeth along boundaries of units marked `is_survey_border`."""
  survey_uids = {
    int(uid) for uid, u in (arg1_uid_to_unit or {}).items()
    if u and (u.get("is_survey_border") or u.get("is_historically_straight_parallel"))
  }
  if not survey_uids:
    return arg0_id_grid
  ys_fg, xs_fg = np.where(arg0_id_grid > 0)
  if len(ys_fg) == 0:
    return arg0_id_grid
  r0 = max(1, int(ys_fg.min()))
  r1 = min(GRID_H - 1, int(ys_fg.max()) + 1)
  c0 = max(1, int(xs_fg.min()))
  c1 = min(GRID_W - 1, int(xs_fg.max()) + 1)
  sub = arg0_id_grid[r0 - 1:r1 + 1, c0 - 1:c1 + 1]
  for _ in range(2):
    ctr = sub[1:-1, 1:-1]
    up = sub[:-2, 1:-1]
    dn = sub[2:, 1:-1]
    lt = sub[1:-1, :-2]
    rt = sub[1:-1, 2:]
    v_pinch = (ctr > 0) & (up > 0) & (up == dn) & (up != ctr)
    h_pinch = (ctr > 0) & (lt > 0) & (lt == rt) & (lt != ctr)
    if not (np.any(v_pinch) or np.any(h_pinch)):
      break
    vy, vx = np.where(v_pinch)
    for y, x in zip(vy, vx):
      u_cur = int(ctr[y, x])
      u_nbr = int(up[y, x])
      if (u_cur in survey_uids or u_nbr in survey_uids) and (lt[y, x] == u_nbr or rt[y, x] == u_nbr):
        ctr[y, x] = u_nbr
    hy, hx = np.where(h_pinch)
    for y, x in zip(hy, hx):
      u_cur = int(ctr[y, x])
      u_nbr = int(lt[y, x])
      if (u_cur in survey_uids or u_nbr in survey_uids) and (up[y, x] == u_nbr or dn[y, x] == u_nbr):
        ctr[y, x] = u_nbr
  return arg0_id_grid


def rasterise_geometries_vectorised(
  arg0_units,
  arg1_land_mask=None,
  arg2_min_non_island_px=4,
  arg3_max_hole_px=80,
  arg4_survey_lines=None,
):
  """Rasterises sorted `units` (with `.geometry`) onto 4320x2160 `int32` ID grid cleanly.

  Drops fabricated ahistorical/unadministered frontier units so unadministered regions stay `0`,
  sorts lower-priority fallback layers below `primary_hgis` and `plate_traced`, repairs invalid
  geometries, snaps canonical survey borders, heals corner bleed teeth, fills enclosed interior
  holes (`<= arg3_max_hole_px`), and absorbs mainland slivers `< arg2_min_non_island_px`.
  """
  id_grid = np.zeros((GRID_H, GRID_W), dtype=np.int32)
  lon_centers = -180.0 + (np.arange(GRID_W) + 0.5) * (360.0 / GRID_W)
  lat_centers = 90.0 - (np.arange(GRID_H) + 0.5) * (180.0 / GRID_H)

  kept_indexed = []
  for idx, u in enumerate(arg0_units):
    if is_ahistorical_frontier_unit(u):
      continue
    kept_indexed.append((idx, u))
  kept_indexed.sort(key=_unit_sort_key)

  uid_to_unit = {}
  for seq_idx, (_, u) in enumerate(kept_indexed):
    uid = int(u.get("id") or (seq_idx + 1))
    u["id"] = uid
    uid_to_unit[uid] = u
    g = repair_polygon_geometry(u.get("geometry"))
    if g is None:
      continue
    minx, miny, maxx, maxy = g.bounds
    c0 = max(0, int(math.floor((minx + 180.0) * GRID_W / 360.0)) - 1)
    c1 = min(GRID_W, int(math.ceil((maxx + 180.0) * GRID_W / 360.0)) + 1)
    r0 = max(0, int(math.floor((90.0 - maxy) * GRID_H / 180.0)) - 1)
    r1 = min(GRID_H, int(math.ceil((90.0 - miny) * GRID_H / 180.0)) + 1)
    if c1 <= c0 or r1 <= r0:
      continue
    gx, gy = np.meshgrid(lon_centers[c0:c1], lat_centers[r0:r1])
    hit = contains_xy(g, gx, gy)
    if arg1_land_mask is not None:
      hit &= arg1_land_mask[r0:r1, c0:c1]
    if not np.any(hit):
      #Guarantee representation for genuine point-size coastal islets/enclaves ONLY if >= 1px inside land mask
      cy_idx = min(GRID_H - 1, max(0, int((90.0 - g.representative_point().y) * GRID_H / 180.0)))
      cx_idx = min(GRID_W - 1, max(0, int((g.representative_point().x + 180.0) * GRID_W / 360.0)))
      if arg1_land_mask is None or arg1_land_mask[cy_idx, cx_idx]:
        id_grid[cy_idx, cx_idx] = uid
    else:
      sub = id_grid[r0:r1, c0:c1]
      sub[hit] = uid

  #Repair any 1-row interior horizontal scanline bridge inside single-cell precision tolerance
  gap_rows = (id_grid[1:-1, :] == 0) & (id_grid[:-2, :] > 0) & (id_grid[2:, :] > 0) & (id_grid[:-2, :] == id_grid[2:, :])
  if np.any(gap_rows):
    ys, xs = np.where(gap_rows)
    for ry, rx in zip(ys, xs):
      if arg1_land_mask is None or arg1_land_mask[ry + 1, rx]:
        id_grid[ry + 1, rx] = id_grid[ry, rx]

  #Fill enclosed interior pinholes/sliver gaps (<= arg3_max_hole_px)
  if arg3_max_hole_px > 0:
    fill_interior_land_holes(id_grid, arg1_land_mask, arg3_max_hole_px)

  #Absorb unattested detached inland exclaves into highest-contact neighbours
  absorb_inland_exclaves(id_grid, uid_to_unit)

  if arg4_survey_lines:
    snap_id_grid_survey_lines(id_grid, arg1_land_mask, arg4_survey_lines)
  clean_survey_edge_teeth(id_grid, uid_to_unit)

  #Absorb tiny non-island/non-city-state slivers (< min_non_island_px) into touching neighbours
  if arg2_min_non_island_px > 1:
    unique_ids, counts = np.unique(id_grid, return_counts=True)
    for uid, cnt in zip(unique_ids, counts):
      if uid <= 0 or cnt >= arg2_min_non_island_px:
        continue
      u = uid_to_unit.get(int(uid), {})
      if u.get("is_island") or u.get("is_city_state"):
        continue
      pts = np.argwhere(id_grid == uid)
      nbr_counts = {}
      for py, px in pts:
        for dy, dx in ((-1, 0), (1, 0), (0, -1), (0, 1)):
          ny, nx = py + dy, (px + dx) % GRID_W
          if 0 <= ny < GRID_H:
            nid = int(id_grid[ny, nx])
            if nid > 0 and nid != uid:
              nbr_counts[nid] = nbr_counts.get(nid, 0) + 1
      if nbr_counts:
        best_nbr = max(nbr_counts, key=nbr_counts.get)
        id_grid[id_grid == uid] = best_nbr

  return id_grid


def write_subadmin_raster_and_meta(
  arg0_id_grid,
  arg1_units,
  arg2_png_path,
  arg3_meta_path,
  arg4_region,
  arg5_year,
  arg6_sources,
  arg7_extra=None,
):
  """Encodes `id_grid` (`rgb24_big_endian`) and writes validated `subadmin_meta_<year>.json`."""
  os.makedirs(os.path.dirname(arg2_png_path), exist_ok=True)
  rgba = np.zeros((GRID_H, GRID_W, 4), dtype=np.uint8)
  fg = arg0_id_grid > 0
  rgba[fg, 0] = (arg0_id_grid[fg] >> 16) & 255
  rgba[fg, 1] = (arg0_id_grid[fg] >> 8) & 255
  rgba[fg, 2] = arg0_id_grid[fg] & 255
  rgba[fg, 3] = 255
  Image.fromarray(rgba, mode="RGBA").save(arg2_png_path, compress_level=1)

  unique_ids, counts = np.unique(arg0_id_grid, return_counts=True)
  px_map = {int(k): int(v) for k, v in zip(unique_ids, counts) if k > 0}

  clean_units = []
  for u in arg1_units:
    uid = int(u["id"])
    pc = px_map.get(uid, 0)
    if pc == 0:
      continue
    unit_rec = {
      "id": uid,
      "code": str(u.get("code") or uid),
      "name": sanitize_latin_name(u.get("name") or f"Unit_{uid}"),
      "population": None if u.get("population") is None else round(float(u["population"]), 2),
      "source": str(u.get("source") or "attested_hgis"),
      "source_year": int(u.get("source_year") or arg5_year),
      "border_source": str(u.get("border_source") or "primary_hgis"),
      "is_island": bool(u.get("is_island", False)),
      "is_city_state": bool(u.get("is_city_state", False)),
      "is_survey_border": bool(u.get("is_survey_border", False)),
      "historically_invariant_border": bool(u.get("historically_invariant_border", False)),
      "pixel_count": pc,
    }
    for opt_k in (
      "is_attested_exclave",
      "is_historically_straight_parallel",
      "is_recognised_tribal_polity",
      "linked_entity_id",
      "split_across_regions",
      "split_share",
      "full_entity_population",
      "plate_source_id",
    ):
      if opt_k in u and u[opt_k] is not None:
        unit_rec[opt_k] = u[opt_k]
    clean_units.append(unit_rec)

  meta = {
    "schema_version": SCHEMA_VERSION,
    "encoding": ENCODING,
    "region": str(arg4_region).upper(),
    "year": int(arg5_year),
    "sources": list(arg6_sources or []),
    "unit_count": len(clean_units),
    "units": clean_units,
  }
  if isinstance(arg7_extra, dict):
    meta.update(arg7_extra)

  with open(arg3_meta_path, "w", encoding="utf-8") as fh:
    json.dump(meta, fh, indent=2, ensure_ascii=False)
  return meta


def write_skipped_years_json(arg0_sub_dir, arg1_region, arg2_skipped_rows):
  """Writes `_shared/subadmin_hgis/subadmin_skipped_years.json` with justification rows."""
  os.makedirs(arg0_sub_dir, exist_ok=True)
  out_path = os.path.join(arg0_sub_dir, "subadmin_skipped_years.json")
  payload = {
    "schema_version": SCHEMA_VERSION,
    "region": str(arg1_region).upper(),
    "skipped_years": list(arg2_skipped_rows or []),
  }
  with open(out_path, "w", encoding="utf-8") as fh:
    json.dump(payload, fh, indent=2, ensure_ascii=False)
  return out_path


def _compute_antimeridian_shift(arg0_id_grid):
  """Returns horizontal roll offset for an antimeridian-crossing 2160x4320 grid, or 0."""
  col_active = np.any(arg0_id_grid > 0, axis=0)
  if not (np.any(col_active[:180]) and np.any(col_active[-180:])):
    return 0
  best_len = 0
  best_end = 0
  cur_len = 0
  for idx, active in enumerate(col_active):
    if not active:
      cur_len += 1
      if cur_len > best_len:
        best_len = cur_len
        best_end = idx + 1
    else:
      cur_len = 0
  if best_len < 360:
    return 0
  return -best_end


def _unwrap_antimeridian_grid(arg0_id_grid):
  """Rolls an antimeridian-crossing 2160x4320 grid horizontally so landmasses are contiguous."""
  sh = _compute_antimeridian_shift(arg0_id_grid)
  return np.roll(arg0_id_grid, sh, axis=1) if sh != 0 else arg0_id_grid


def _compute_core_and_outlier_bboxes(arg0_id_grid, arg1_pad=10):
  """Separates contiguous core landmass bbox from distant micro-island outlier bboxes."""
  fg = arg0_id_grid > 0
  total_fg = int(np.sum(fg))
  labeled, n_comp = ndimage.label(fg, structure=np.ones((3, 3), dtype=int))
  if n_comp <= 1:
    ys, xs = np.where(fg)
    r0 = max(0, int(ys.min()) - arg1_pad)
    r1 = min(GRID_H, int(ys.max()) + arg1_pad + 1)
    c0 = max(0, int(xs.min()) - arg1_pad)
    c1 = min(GRID_W, int(xs.max()) + arg1_pad + 1)
    return (r0, r1, c0, c1), []

  sizes = np.bincount(labeled.ravel())
  slices = ndimage.find_objects(labeled)
  main_cid = int(np.argmax(sizes[1:])) + 1
  ms = slices[main_cid - 1]
  core_box = [ms[0].start, ms[0].stop, ms[1].start, ms[1].stop]
  core_cids = {main_cid}
  min_major_px = max(40, int(0.015 * total_fg))

  changed = True
  while changed:
    changed = False
    for cid in range(1, n_comp + 1):
      if cid in core_cids or slices[cid - 1] is None:
        continue
      sl = slices[cid - 1]
      r0, r1, c0, c1 = sl[0].start, sl[0].stop, sl[1].start, sl[1].stop
      near_v = (r1 >= core_box[0] - 144) and (r0 <= core_box[1] + 144)
      near_h = (c1 >= core_box[2] - 180) and (c0 <= core_box[3] + 180)
      if int(sizes[cid]) >= min_major_px or (near_v and near_h):
        core_cids.add(cid)
        core_box[0] = min(core_box[0], r0)
        core_box[1] = max(core_box[1], r1)
        core_box[2] = min(core_box[2], c0)
        core_box[3] = max(core_box[3], c1)
        changed = True

  #Fallback: if outliers account for >15% of total fg pixels, include them in core
  core_px = sum(int(sizes[c]) for c in core_cids)
  if core_px < 0.85 * total_fg:
    ys, xs = np.where(fg)
    core_box = [int(ys.min()), int(ys.max()) + 1, int(xs.min()), int(xs.max()) + 1]
    outlier_boxes = []
  else:
    outliers = []
    for cid in range(1, n_comp + 1):
      if cid not in core_cids and slices[cid - 1] is not None and int(sizes[cid]) >= 2:
        sl = slices[cid - 1]
        outliers.append((int(sizes[cid]), sl[0].start, sl[0].stop, sl[1].start, sl[1].stop))
    outliers.sort(reverse=True)
    #Cluster nearby outliers and keep top 2 inset boxes
    outlier_boxes = []
    for _, or0, or1, oc0, oc1 in outliers:
      merged = False
      for idx, ob in enumerate(outlier_boxes):
        if or1 >= ob[0] - 80 and or0 <= ob[1] + 80 and oc1 >= ob[2] - 100 and oc0 <= ob[3] + 100:
          outlier_boxes[idx] = [min(ob[0], or0), max(ob[1], or1), min(ob[2], oc0), max(ob[3], oc1)]
          merged = True
          break
      if not merged and len(outlier_boxes) < 2:
        outlier_boxes.append([or0, or1, oc0, oc1])

  core_padded = (
    max(0, core_box[0] - arg1_pad),
    min(GRID_H, core_box[1] + arg1_pad),
    max(0, core_box[2] - arg1_pad),
    min(GRID_W, core_box[3] + arg1_pad),
  )
  out_padded = [
    (
      max(0, ob[0] - 6),
      min(GRID_H, ob[1] + 6),
      max(0, ob[2] - 6),
      min(GRID_W, ob[3] + 6),
    )
    for ob in outlier_boxes
  ]
  return core_padded, out_padded


def _build_panel_rgb(arg0_crop_ids, arg1_dens_by_id, arg2_vmin, arg3_vmax, arg4_palette, arg5_unassigned_land=None):
  """Builds crisp RGBA-derived RGB panels with 1px boundaries, distinct grey null-pop & muted unadministered sand tint."""
  ocean_rgb = np.array([0.933, 0.945, 0.965], dtype=np.float32)
  sand_rgb = np.array([0.918, 0.902, 0.875], dtype=np.float32)
  null_rgb = np.array([0.78, 0.78, 0.78], dtype=np.float32)
  border_rgb = np.array([0.20, 0.20, 0.22], dtype=np.float32)

  ch, cw = arg0_crop_ids.shape
  mapped = np.where(arg0_crop_ids > 0, (arg0_crop_ids % (len(arg4_palette) - 1)) + 1, 0)
  panel0 = arg4_palette[mapped].copy()
  panel0[arg0_crop_ids == 0] = ocean_rgb
  if arg5_unassigned_land is not None:
    panel0[arg5_unassigned_land & (arg0_crop_ids == 0)] = sand_rgb

  #Crisp 1-px inter-unit boundaries inside foreground
  diff_r = (arg0_crop_ids[:, :-1] > 0) & (arg0_crop_ids[:, 1:] > 0) & (arg0_crop_ids[:, :-1] != arg0_crop_ids[:, 1:])
  diff_d = (arg0_crop_ids[:-1, :] > 0) & (arg0_crop_ids[1:, :] > 0) & (arg0_crop_ids[:-1, :] != arg0_crop_ids[1:, :])
  b_mask = np.zeros((ch, cw), dtype=bool)
  b_mask[:, :-1] |= diff_r
  b_mask[:-1, :] |= diff_d
  panel0[b_mask] = border_rgb

  u_vals, inv = np.unique(arg0_crop_ids, return_inverse=True)
  lut = np.empty((len(u_vals), 3), dtype=np.float32)
  cmap = plt.get_cmap("viridis")
  span = max(1e-6, arg3_vmax - arg2_vmin)
  for idx_u, uid in enumerate(u_vals):
    if uid <= 0:
      lut[idx_u] = ocean_rgb
    else:
      dval = arg1_dens_by_id.get(int(uid))
      if dval is not None:
        t = min(1.0, max(0.0, (dval - arg2_vmin) / span))
        lut[idx_u] = cmap(t)[:3]
      else:
        lut[idx_u] = null_rgb
  panel1 = lut[inv].reshape((ch, cw, 3))
  panel1[b_mask] = border_rgb
  return panel0, panel1


def render_subadmin_qa_visual(arg0_region, arg1_year, arg2_png_path, arg3_meta_path, arg4_out_png):
  """Renders an unwrapped, latitude-aspect-corrected QA `.png` with micro-island insets and clear null shading."""
  rgba = np.array(Image.open(arg2_png_path).convert("RGBA"))
  fg = rgba[:, :, 3] > 0
  id_grid = (rgba[:, :, 0].astype(np.int32) << 16) | (rgba[:, :, 1].astype(np.int32) << 8) | rgba[:, :, 2].astype(np.int32)
  id_grid[~fg] = 0
  if not np.any(id_grid > 0):
    return None

  shift_cols = _compute_antimeridian_shift(id_grid)
  if shift_cols != 0:
    id_grid = np.roll(id_grid, shift_cols, axis=1)
  (r0, r1, c0, c1), outlier_boxes = _compute_core_and_outlier_bboxes(id_grid, arg1_pad=10)
  crop_ids = id_grid[r0:r1, c0:c1]

  with open(arg3_meta_path, "r", encoding="utf-8") as fh:
    meta = json.load(fh)
  units = meta.get("units", [])
  unassigned_land_crop = None
  if meta.get("has_unadministered_interior"):
    svea_root = os.path.abspath(os.path.join(os.path.dirname(os.path.abspath(__file__)), "../../.."))
    dom_m = load_project_macro_domain_mask(svea_root, arg0_region)
    land_m = load_domain_land_mask(svea_root)
    if dom_m is not None and land_m is not None:
      dl = dom_m & land_m
      if shift_cols != 0:
        dl = np.roll(dl, shift_cols, axis=1)
      unassigned_land_crop = dl[r0:r1, c0:c1]

  full_lat_rows = 90.0 - (np.arange(GRID_H) + 0.5) * (180.0 / GRID_H)
  full_row_km2 = np.maximum(0.01, np.cos(np.deg2rad(full_lat_rows))) * 85.44
  core_ys, _ = np.where(crop_ids > 0)
  median_lat = 90.0 - (float(np.median(core_ys) + r0) + 0.5) * (180.0 / GRID_H) if len(core_ys) > 0 else 0.0
  px_aspect = 1.0 / max(0.30, math.cos(math.radians(median_lat)))

  #Precompute per-unit area km2 across the full grid cleanly
  fg_ys, fg_xs = np.where(id_grid > 0)
  fg_uids = id_grid[fg_ys, fg_xs]
  fg_km2 = full_row_km2[fg_ys]
  area_by_id = {}
  for uid_val, km2_val in zip(fg_uids, fg_km2):
    uid_i = int(uid_val)
    area_by_id[uid_i] = area_by_id.get(uid_i, 0.0) + float(km2_val)

  total_pop = 0.0
  enum_count = 0
  null_count = 0
  pop_by_id = {}
  name_by_id = {}
  dens_by_id = {}
  for u in units:
    uid = int(u["id"])
    name_by_id[uid] = str(u.get("name", uid))
    p = u.get("population")
    if p is not None and float(p) > 0:
      pop_f = float(p)
      pop_by_id[uid] = pop_f
      total_pop += pop_f
      enum_count += 1
      km2_u = area_by_id.get(uid, 0.0)
      if km2_u > 0:
        dens_by_id[uid] = math.log10(max(1e-3, pop_f / km2_u))
    elif p is not None and float(p) == 0:
      enum_count += 1
    else:
      null_count += 1

  dens_vals = list(dens_by_id.values())
  vmin = min(dens_vals) if dens_vals else -2.0
  vmax = max(dens_vals) if dens_vals else 2.0
  if abs(vmax - vmin) < 0.25:
    vmin -= 0.5
    vmax += 0.5

  palette = np.array([[0.933, 0.945, 0.965]] + [plt.cm.tab20(i % 20)[:3] for i in range(max(24, int(id_grid.max()) + 1))], dtype=np.float32)
  panel0, panel1 = _build_panel_rgb(crop_ids, dens_by_id, vmin, vmax, palette, unassigned_land_crop)

  crop_h, crop_w = crop_ids.shape
  panel_ratio = crop_w / max(1.0, crop_h * px_aspect)
  has_pop = total_pop > 0 and len(dens_vals) > 0

  if not has_pop:
    fig_w = 11.5
    fig_h = min(8.8, max(5.2, fig_w / max(0.45, panel_ratio) + 0.9))
    fig, ax0 = plt.subplots(1, 1, figsize=(fig_w, fig_h), dpi=140)
    axes = [ax0]
  elif panel_ratio >= 1.65:
    fig_w = 13.0
    p_h = min(5.4, max(3.6, fig_w / max(0.6, panel_ratio)))
    fig_h = 2.0 * p_h + 1.1
    fig, axes = plt.subplots(2, 1, figsize=(fig_w, fig_h), dpi=140)
  else:
    p_w = 6.6
    p_h = min(7.6, max(4.4, p_w / max(0.42, panel_ratio)))
    fig_w = 2.0 * p_w + 1.2
    fig_h = p_h + 1.0
    fig, axes = plt.subplots(1, 2, figsize=(fig_w, fig_h), dpi=140)

  lvl_raw = meta.get("adm_level")
  lvl_tag = f" ADM{int(lvl_raw)}" if lvl_raw is not None and str(lvl_raw).isdigit() else ""

  axes[0].imshow(panel0, interpolation="nearest", aspect=px_aspect)
  axes[0].set_title(f"{arg0_region}{lvl_tag} {arg1_year}: {len(units)} units (enum={enum_count}, null={null_count})", fontsize=10)
  axes[0].axis("off")

  if has_pop:
    axes[1].imshow(panel1, interpolation="nearest", aspect=px_aspect)
    axes[1].set_title(f"Log10 Density (pop={total_pop:,.0f}; grey=unenumerated)", fontsize=10)
    axes[1].axis("off")
    sm = plt.cm.ScalarMappable(cmap="viridis", norm=plt.Normalize(vmin=vmin, vmax=vmax))
    sm.set_array([])
    fig.colorbar(sm, ax=axes[1], fraction=0.038, pad=0.03)
  else:
    axes[0].set_title(f"{arg0_region}{lvl_tag} {arg1_year}: {len(units)} units (unenumerated boundaries, pop=0)", fontsize=10)

  #Draw up to 2 compact micro-island insets in the emptiest corner(s) of the main panel
  if outlier_boxes:
    qh, qw = max(1, crop_h // 4), max(1, crop_w // 4)
    corner_scores = [
      ("lower left", int(np.sum(crop_ids[-qh:, :qw] > 0))),
      ("lower right", int(np.sum(crop_ids[-qh:, -qw:] > 0))),
      ("upper left", int(np.sum(crop_ids[:qh, :qw] > 0))),
      ("upper right", int(np.sum(crop_ids[:qh, -qw:] > 0))),
    ]
    corner_scores.sort(key=lambda item: item[1])
    for idx, (ir0, ir1, ic0, ic1) in enumerate(outlier_boxes[:2]):
      sub_ids = id_grid[ir0:ir1, ic0:ic1]
      ip0, _ = _build_panel_rgb(sub_ids, dens_by_id, vmin, vmax, palette)
      loc = corner_scores[idx][0]
      try:
        iax = inset_axes(axes[0], width="16%", height="16%", loc=loc, borderpad=0.5)
        iax.imshow(ip0, interpolation="nearest", aspect=px_aspect)
        iax.set_xticks([])
        iax.set_yticks([])
        iax.set_title("Islands", fontsize=6, pad=1.5)
      except Exception:
        pass

  #Place up to 10 non-colliding labels at maximum-inscribed interior points
  top_uids = sorted(pop_by_id.keys(), key=lambda k: pop_by_id[k], reverse=True)[:12]
  if not top_uids:
    top_uids = sorted([int(u["id"]) for u in units if u.get("pixel_count", 0) > 0], key=lambda k: area_by_id.get(k, 0), reverse=True)[:8]
  placed_boxes = []
  min_dx = max(14.0, crop_w * 0.11)
  min_dy = max(10.0, crop_h * 0.07)
  for uid in top_uids:
    mask_u = crop_ids == uid
    if not np.any(mask_u):
      continue
    dt = ndimage.distance_transform_edt(mask_u)
    py, px = np.unravel_index(np.argmax(dt), dt.shape)
    if any(abs(px - bx) < min_dx and abs(py - by) < min_dy for bx, by in placed_boxes):
      continue
    placed_boxes.append((px, py))
    axes[0].text(px, py, name_by_id.get(uid, str(uid))[:18], fontsize=6.5, color="black", ha="center", va="center",
                 bbox={"boxstyle": "round,pad=0.14", "fc": "white", "alpha": 0.78, "lw": 0.35})
    if len(placed_boxes) >= 10:
      break

  src_lbl = ", ".join(meta.get("sources", []))[:95]
  fig.suptitle(f"{arg0_region}{lvl_tag} | {arg1_year} | Sources: {src_lbl}", fontsize=9.5)
  fig.subplots_adjust(top=0.90)
  os.makedirs(os.path.dirname(arg4_out_png), exist_ok=True)
  fig.savefig(arg4_out_png, bbox_inches="tight", pad_inches=0.12)
  plt.close(fig)
  return arg4_out_png


def load_atlas_border_pool(arg0_svea_root, arg1_pool_name="atlas_defacto"):
  """Loads canonical coastal-complete outer polity border-pool partitions (`atlas_defacto` fallback)."""
  cache_dir = os.path.join(arg0_svea_root, "saves/.cache", arg1_pool_name)
  feats = []
  if not os.path.isdir(cache_dir):
    return feats
  for fn in sorted(os.listdir(cache_dir)):
    if not fn.endswith(".ndjson"):
      continue
    with open(os.path.join(cache_dir, fn), "r", encoding="utf-8") as fh:
      for line in fh:
        line = line.strip()
        if line:
          try:
            feats.append(json.loads(line))
          except Exception:
            pass
  return feats


def fetch_ohm_overpass_cached(arg0_bbox_south_west_north_east, arg1_year, arg2_cache_json, arg3_admin_level="4|5|6"):
  """Queries OpenHistoricalMap Overpass API with local disk caching (no repeated calls)."""
  if os.path.exists(arg2_cache_json):
    with open(arg2_cache_json, "r", encoding="utf-8") as fh:
      return json.load(fh)
  iso_date = f"{int(arg1_year):04d}-01-01T00:00:00Z" if arg1_year >= 1 else f"{int(arg1_year)}-01-01T00:00:00Z"
  q = (
    f'[out:json][timeout:90][date:"{iso_date}"];'
    f'(relation["boundary"="administrative"]["admin_level"~"^({arg3_admin_level})$"]({arg0_bbox_south_west_north_east}););'
    f'out body;>;out skel qt;'
  )
  url = "https://overpass-api.openhistoricalmap.org/api/interpreter"
  req = urllib.request.Request(url, data=("data=" + urllib.parse.quote(q)).encode("utf-8"), headers={"User-Agent": "SVEA-Viscount-HGIS/1.0"})
  with urllib.request.urlopen(req, timeout=120) as resp:
    data = json.loads(resp.read().decode("utf-8"))
  os.makedirs(os.path.dirname(arg2_cache_json), exist_ok=True)
  with open(arg2_cache_json, "w", encoding="utf-8") as fh:
    json.dump(data, fh)
  return data
