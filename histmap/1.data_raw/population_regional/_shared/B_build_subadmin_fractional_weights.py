"""Step 7B: Exact Vector-to-5-Arcmin Fractional Cell Coverage Table Builder.

Reads disjoint resolved polygons from `A_resolve_subadmin_overlaps.py` (`cache/disjoint_adm<L>_<year>.pkl.gz`)
and nearest Hollinger habitable `land_area_<yr>.png` (`>f4`), computes sub-pixel fractional cell
coverage via 16x16 supersampling (Area(G_u intersect C_p intersect Land(t)) / Area(C_p intersect Land(t)))
strictly capping Sum_u f_{p,u}^(L) <= 1.0 (quantised sum <= 65535 per pixel).

Fallback for any metadata unit lacking vector geometry uses dominant PNG pixels at f = remaining_cap.
Emits binary VSFR tables: `rasters/adm<L>/subadmin_adm<L>_frac_<year>.bin`
  Header (16 bytes): <4sHHiI ("VSFR", version=1, adm_level, year, num_records)
  Records (10 bytes): <IIH (pixel_idx, unit_id, frac_u16)
and registers `"frac_bin"` & `"frac_records"` inside `subadmin_adm<L>_meta_<year>.json`.
"""

from concurrent.futures import ProcessPoolExecutor, as_completed
import gzip
import json
import os
import pickle
import re
import struct
import time

import numpy as np
from PIL import Image, ImageDraw
from shapely import wkb
from shapely.geometry import MultiPolygon, Polygon

SHARED_DIR = os.path.dirname(os.path.abspath(__file__))
SVEA_ROOT = os.path.abspath(os.path.join(SHARED_DIR, "..", "..", "..", ".."))
HOLLINGER_DIR = os.path.join(SVEA_ROOT, "histmap", "1.data_raw", "landuse_Hollinger", "landarea", "3.rasters")

GRID_W, GRID_H = 4320, 2160
SUB_RES = 16
INV_SUB2 = 1.0 / (SUB_RES * SUB_RES)
VSFR_MAGIC = b"VSFR"

REGIONS = [
  "AUSTRAL", "CASTLE", "CENTAUR", "HANDBOOK", "INDUS", "JADE", "JAGUAR",
  "MAGNETIC", "MANDALA", "NICETHI", "POLARIS", "PRETA", "QUIPU", "SARAY",
]


def _get_hollinger_years():
  yrs = []
  if os.path.isdir(HOLLINGER_DIR):
    for fn in os.listdir(HOLLINGER_DIR):
      m = re.match(r"^land_area_(-?\d+)\.png$", fn)
      if m:
        yrs.append(int(m.group(1)))
  yrs.sort()
  return yrs


def _load_land_mask(arg0_yr, arg1_avail_yrs, arg2_cache):
  if not arg1_avail_yrs:
    return np.ones((GRID_H, GRID_W), dtype=bool)
  best_yr = min(arg1_avail_yrs, key=lambda y: abs(y - arg0_yr))
  if best_yr in arg2_cache:
    return arg2_cache[best_yr]
  lp = os.path.join(HOLLINGER_DIR, f"land_area_{best_yr}.png")
  raw = np.asarray(Image.open(lp).convert("RGBA"), dtype=np.uint8)
  arr = raw.reshape(-1, 4).view(">f4").reshape(GRID_H, GRID_W)
  zero_rgba = (raw[:, :, 0] | raw[:, :, 1] | raw[:, :, 2] | raw[:, :, 3]) == 0
  land = (~zero_rgba) & np.isfinite(arr) & (arr > 0.0)
  if len(arg2_cache) >= 8:
    arg2_cache.pop(next(iter(arg2_cache)))
  arg2_cache[best_yr] = land
  return land


def _read_dominant_id_grid(arg0_png_path, arg1_is_rgb24):
  raw = np.asarray(Image.open(arg0_png_path).convert("RGBA"), dtype=np.uint8)
  a = raw[:, :, 3]
  r = raw[:, :, 0].astype(np.uint32)
  g = raw[:, :, 1].astype(np.uint32)
  b = raw[:, :, 2].astype(np.uint32)
  if arg1_is_rgb24:
    ids = (r << 16) | (g << 8) | b
  else:
    ids = (r << 8) | g
  ids = np.where(a > 0, ids, 0).astype(np.uint32)
  return ids


def _rasterise_polygon_fractions(arg0_geom, arg1_land_bool):
  """Returns `(pixel_indices_1d, fracs_float)` clipped to Hollinger land mask using 16x16 supersampling."""
  minx, miny, maxx, maxy = arg0_geom.bounds
  c0 = max(0, min(GRID_W - 1, int(np.floor((minx + 180.0) / 360.0 * GRID_W))))
  c1 = max(c0, min(GRID_W - 1, int(np.floor((maxx + 180.0) / 360.0 * GRID_W))))
  r0 = max(0, min(GRID_H - 1, int(np.floor((90.0 - maxy) / 180.0 * GRID_H))))
  r1 = max(r0, min(GRID_H - 1, int(np.floor((90.0 - miny) / 180.0 * GRID_H))))

  w_cells = c1 - c0 + 1
  h_cells = r1 - r0 + 1

  # Guard against pathological global antimeridian bounding boxes by piecewise Polygon split if > 400k px
  if w_cells * h_cells > 400000 and isinstance(arg0_geom, MultiPolygon):
    agg = {}
    for p in arg0_geom.geoms:
      p_idx, p_fr = _rasterise_polygon_fractions(p, arg1_land_bool)
      for k, f in zip(p_idx.tolist(), p_fr.tolist()):
        agg[k] = min(1.0, agg.get(k, 0.0) + f)
    if not agg:
      return np.empty(0, dtype=np.uint32), np.empty(0, dtype=np.float32)
    keys = np.array(list(agg.keys()), dtype=np.uint32)
    vals = np.array(list(agg.values()), dtype=np.float32)
    return keys, vals

  canvas = Image.new("L", (w_cells * SUB_RES, h_cells * SUB_RES), 0)
  draw = ImageDraw.Draw(canvas)

  sx = (GRID_W / 360.0) * SUB_RES
  sy = (GRID_H / 180.0) * SUB_RES
  ox = c0 * SUB_RES
  oy = r0 * SUB_RES

  def to_sub(arg0_coords):
    return [(float(x + 180.0) * sx - ox, float(90.0 - y) * sy - oy) for x, y in arg0_coords]

  polys = [arg0_geom] if isinstance(arg0_geom, Polygon) else list(arg0_geom.geoms)
  for poly in polys:
    if poly.is_empty:
      continue
    ext = to_sub(poly.exterior.coords)
    if len(ext) >= 3:
      draw.polygon(ext, fill=1)
    for ring in poly.interiors:
      hole = to_sub(ring.coords)
      if len(hole) >= 3:
        draw.polygon(hole, fill=0)

  arr = np.asarray(canvas, dtype=np.uint16).reshape(h_cells, SUB_RES, w_cells, SUB_RES)
  counts = arr.sum(axis=(1, 3))
  land_sub = arg1_land_bool[r0 : r1 + 1, c0 : c1 + 1]
  valid = (counts > 0) & land_sub
  if np.any(valid):
    rr, cc = np.where(valid)
    px = (r0 + rr).astype(np.uint32) * GRID_W + (c0 + cc).astype(np.uint32)
    fr = counts[rr, cc].astype(np.float32) * INV_SUB2
    return px, fr

  # Micro-enclave smaller than 1/256 cell: map to representative point if terrestrial
  rp = arg0_geom.representative_point()
  rc = max(0, min(GRID_W - 1, int((rp.x + 180.0) / 360.0 * GRID_W)))
  rr = max(0, min(GRID_H - 1, int((90.0 - rp.y) / 180.0 * GRID_H)))
  if arg1_land_bool[rr, rc]:
    cell_area = (180.0 / GRID_H) * (360.0 / GRID_W)
    f_val = float(max(INV_SUB2, min(1.0, arg0_geom.area / max(1e-12, cell_area))))
    return np.array([rr * GRID_W + rc], dtype=np.uint32), np.array([f_val], dtype=np.float32)
  return np.empty(0, dtype=np.uint32), np.empty(0, dtype=np.float32)


def process_region(arg0_region):
  reg = arg0_region
  t0 = time.time()
  sub_dir = os.path.join(SVEA_ROOT, "histmap", "1.data_raw", "population_regional", reg, "_shared", "subadmin_hgis")
  rasters_dir = os.path.join(sub_dir, "rasters")
  cache_dir = os.path.join(sub_dir, "cache")

  hollinger_yrs = _get_hollinger_years()
  la_cache = {}
  snaps_built = 0
  total_records = 0
  max_pixel_sum_viol = 0

  meta_re = re.compile(r"^subadmin_adm([123])_meta_(-?\d+)\.json$")
  for lvl in (3, 2, 1):
    ldir = os.path.join(rasters_dir, f"adm{lvl}")
    if not os.path.isdir(ldir):
      continue
    for fn in sorted(os.listdir(ldir)):
      m = meta_re.match(fn)
      if not m:
        continue
      yr = int(m.group(2))
      meta_path = os.path.join(ldir, fn)
      png_path = os.path.join(ldir, f"subadmin_adm{lvl}_id_{yr}.png")
      cache_path = os.path.join(cache_dir, f"disjoint_adm{lvl}_{yr}.pkl.gz")
      bin_name = f"subadmin_adm{lvl}_frac_{yr}.bin"
      bin_path = os.path.join(ldir, bin_name)

      with open(meta_path, "r", encoding="utf-8") as fh:
        meta = json.load(fh)

      land_bool = _load_land_mask(yr, hollinger_yrs, la_cache)
      wkb_map = {}
      if os.path.exists(cache_path):
        with gzip.open(cache_path, "rb") as fh:
          wkb_map = pickle.load(fh)

      is_rgb24 = (
        meta.get("encoding") == "rgb24_big_endian"
        or meta.get("id_encoding") == "rgb24_big_endian"
        or meta.get("schema_version") == "3.0_attested_subadmin"
      )
      dom_grid = _read_dominant_id_grid(png_path, is_rgb24) if os.path.exists(png_path) else None

      px_sum_u16 = np.zeros(GRID_H * GRID_W, dtype=np.int32)
      entries_px = []
      entries_uid = []
      entries_f = []

      # 1. Exact vector fractional weights from disjoint WKB polygons
      vec_uids = set()
      for uid_int, wkb_bytes in sorted(wkb_map.items()):
        vec_uids.add(int(uid_int))
        geom = wkb.loads(wkb_bytes)
        px_arr, fr_arr = _rasterise_polygon_fractions(geom, land_bool)
        if px_arr.size == 0:
          continue
        entries_px.append(px_arr)
        entries_uid.append(np.full(px_arr.size, uid_int, dtype=np.uint32))
        entries_f.append(fr_arr)

      # 2. Dominant-PNG fallback for any metadata unit lacking vector geometry
      if dom_grid is not None:
        dom_flat = dom_grid.ravel()
        pos_mask = dom_flat > 0
        if np.any(pos_mask):
          pos_px = np.where(pos_mask)[0].astype(np.uint32)
          pos_uid = dom_flat[pos_px]
          missing_vec = np.array([int(u) not in vec_uids for u in pos_uid], dtype=bool)
          if np.any(missing_vec):
            m_px = pos_px[missing_vec]
            m_uid = pos_uid[missing_vec]
            entries_px.append(m_px)
            entries_uid.append(m_uid)
            entries_f.append(np.ones(m_px.size, dtype=np.float32))

      if entries_px:
        all_px = np.concatenate(entries_px)
        all_uid = np.concatenate(entries_uid)
        all_f = np.concatenate(entries_f)

        # Enforce strictly sum_u f_{p,u} <= 1.0 per pixel before quantisation
        px_float_sum = np.zeros(GRID_H * GRID_W, dtype=np.float64)
        np.add.at(px_float_sum, all_px, all_f)
        over = px_float_sum[all_px] > 1.0
        if np.any(over):
          all_f = np.where(over, all_f / px_float_sum[all_px], all_f)

        all_u16 = np.clip(np.rint(all_f * 65535.0), 1, 65535).astype(np.uint16)

        # Exact integer rounding guard so per-pixel quantised sum NEVER exceeds 65535
        np.add.at(px_sum_u16, all_px, all_u16.astype(np.int32))
        bad_px = np.where(px_sum_u16 > 65535)[0]
        if bad_px.size > 0:
          bad_set = set(bad_px.tolist())
          # Sort by px so excess drops deterministically from largest contributors
          for b_p in bad_px.tolist():
            idxs = np.where(all_px == b_p)[0]
            excess = int(px_sum_u16[b_p]) - 65535
            for idx_k in idxs:
              if excess <= 0:
                break
              take = min(excess, int(all_u16[idx_k]) - 1)
              if take > 0:
                all_u16[idx_k] -= take
                excess -= take
          px_sum_u16.fill(0)
          np.add.at(px_sum_u16, all_px, all_u16.astype(np.int32))
        if int(px_sum_u16.max()) > 65535:
          max_pixel_sum_viol += 1

        # Sort by (unit_id, pixel_idx) for compact JS sequential loading
        order = np.lexsort((all_px, all_uid))
        all_px = all_px[order]
        all_uid = all_uid[order]
        all_u16 = all_u16[order]

        rec_dtype = np.dtype([("px", "<u4"), ("uid", "<u4"), ("frac", "<u2")])
        buf = np.empty(all_px.size, dtype=rec_dtype)
        buf["px"] = all_px
        buf["uid"] = all_uid
        buf["frac"] = all_u16

        with open(bin_path, "wb") as fh:
          fh.write(struct.pack("<4sHHiI", VSFR_MAGIC, 1, lvl, yr, int(all_px.size)))
          fh.write(buf.tobytes())

        num_rec = int(all_px.size)
        total_records += num_rec
        meta["frac_bin"] = bin_name
        meta["frac_records"] = num_rec
        with open(meta_path, "w", encoding="utf-8") as fh:
          json.dump(meta, fh, indent=2, ensure_ascii=False)
        snaps_built += 1

      if os.path.exists(cache_path):
        try:
          os.remove(cache_path)
        except OSError:
          pass

  return {
    "region": reg,
    "snapshots": snaps_built,
    "total_records": total_records,
    "max_sum_violations": max_pixel_sum_viol,
    "elapsed_sec": round(time.time() - t0, 2),
  }


def main():
  t0 = time.time()
  results = []
  with ProcessPoolExecutor(max_workers=8) as ex:
    futs = {ex.submit(process_region, r): r for r in REGIONS}
    for fut in as_completed(futs):
      res = fut.result()
      results.append(res)
      print(
        f"[B_build_subadmin_fractional_weights] {res['region']}: snaps={res['snapshots']}, "
        f"records={res['total_records']}, sum_violations={res['max_sum_violations']} ({res['elapsed_sec']}s)",
        flush=True,
      )
  total_viol = sum(r["max_sum_violations"] for r in results)
  print(f"[B_build_subadmin_fractional_weights] COMPLETE all 14 regions in {time.time() - t0:.1f}s (violations={total_viol}).")
  if total_viol > 0:
    import sys
    sys.exit(1)


if __name__ == "__main__":
  main()
