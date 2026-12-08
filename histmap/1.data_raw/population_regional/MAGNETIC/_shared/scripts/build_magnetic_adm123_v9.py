"""Build MAGNETIC ADM1/ADM2/ADM3 rasters, enriched composite rasters, and ledgers.

Reads the rebuilt `shards/MAGNETIC.jsonl` across all 124 canonical years
(-500..2026), harmonises historical and modern census enumerations with
mass-conserving hierarchical reconciliation, emits per-level GeoPNGs and
composite rasters via `viscount_adm123_raster_builder`, updates
`adm_level_attestation.json` and `subadmin_adm_enumerations.json` + CSV,
and refreshes `qa_visuals/` QA plots.
"""

from collections import Counter, defaultdict
import json
import math
import os
import sqlite3
import sys

import numpy as np
from PIL import Image
from shapely.geometry import Point, shape
from shapely.prepared import prep
from shapely.strtree import STRtree

SVEA_ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", "..", "..", "..", "..", ".."))
SHARED_DIR = os.path.join(SVEA_ROOT, "histmap", "1.data_raw", "population_regional", "_shared")
SUBADMIN_CLEAN_DIR = os.path.join(SVEA_ROOT, "histmap", "2.data_cleaning", "subadmin_Atlas")
REGIONS_CLEAN_DIR = os.path.join(SUBADMIN_CLEAN_DIR, "regions")
MAG_SHARED = os.path.join(SVEA_ROOT, "histmap", "1.data_raw", "population_regional", "MAGNETIC", "_shared")
SCRIPTS_DIR = os.path.join(MAG_SHARED, "scripts")
SUBADMIN_HGIS_DIR = os.path.join(MAG_SHARED, "subadmin_hgis")
RASTERS_DIR = os.path.join(SUBADMIN_HGIS_DIR, "rasters")
QA_DIR = os.path.join(SUBADMIN_HGIS_DIR, "qa_visuals")
SETT_SRC = os.path.join(MAG_SHARED, "settlement_sources")

for p in (SHARED_DIR, SUBADMIN_CLEAN_DIR, REGIONS_CLEAN_DIR, SCRIPTS_DIR):
  if p not in sys.path:
    sys.path.insert(0, p)

import subadmin_common as sc
import uf_time
import viscount_subadmin_utils as vsu
import viscount_adm123_raster_builder as varb
from scipy import ndimage as _ndi


_orig_repair_polygon_geometry = vsu.repair_polygon_geometry


def _fast_repair_polygon_geometry(arg0_geom):
  """Fast-path valid Polygon/MultiPolygon before invoking GEOS repair."""
  if arg0_geom is not None and not arg0_geom.is_empty and arg0_geom.geom_type in ("Polygon", "MultiPolygon") and arg0_geom.is_valid:
    return arg0_geom
  return _orig_repair_polygon_geometry(arg0_geom)


def _fast_absorb_inland_exclaves(arg0_id_grid, arg1_uid_to_unit=None, arg2_max_exclave_px=35, arg3_land_ratio=0.70):
  """Exact `find_objects`-indexed equivalent of `vsu.absorb_inland_exclaves`."""
  fg = arg0_id_grid > 0
  if not np.any(fg):
    return arg0_id_grid
  ys, xs = np.where(fg)
  r0 = max(0, int(ys.min()) - 1)
  r1 = min(vsu.GRID_H, int(ys.max()) + 2)
  c0 = max(0, int(xs.min()) - 1)
  c1 = min(vsu.GRID_W, int(xs.max()) + 2)
  sub = arg0_id_grid[r0:r1, c0:c1]
  sh, sw = sub.shape
  uid_meta = arg1_uid_to_unit if isinstance(arg1_uid_to_unit, dict) else {}
  slices_all = _ndi.find_objects(sub)
  for uid_idx, sl_u in enumerate(slices_all):
    if sl_u is None:
      continue
    uid = uid_idx + 1
    u = uid_meta.get(int(uid), {})
    if u.get("is_attested_exclave") or u.get("is_island"):
      continue
    br0 = max(0, sl_u[0].start - 1)
    br1 = min(sh, sl_u[0].stop + 1)
    bc0 = max(0, sl_u[1].start - 1)
    bc1 = min(sw, sl_u[1].stop + 1)
    win = sub[br0:br1, bc0:bc1]
    lbl, n_comp = _ndi.label(win == uid)
    if n_comp <= 1:
      continue
    sizes = np.bincount(lbl.ravel())
    main_cid = int(np.argmax(sizes[1:])) + 1
    c_slices = _ndi.find_objects(lbl)
    for cid in range(1, n_comp + 1):
      if cid == main_cid:
        continue
      csz = int(sizes[cid])
      if csz > int(arg2_max_exclave_px):
        continue
      sl = c_slices[cid - 1]
      if sl is None:
        continue
      sr0, sr1 = max(0, sl[0].start - 1), min(win.shape[0], sl[0].stop + 1)
      sc0, sc1 = max(0, sl[1].start - 1), min(win.shape[1], sl[1].stop + 1)
      win_lbl = lbl[sr0:sr1, sc0:sc1]
      win_ids = win[sr0:sr1, sc0:sc1]
      cm = win_lbl == cid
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
        win[lbl == cid] = best_nbr
  return arg0_id_grid


def _fast_rasterise_geometries_vectorised(
  arg0_units,
  arg1_land_mask=None,
  arg2_min_non_island_px=4,
  arg3_max_hole_px=80,
  arg4_survey_lines=None,
):
  """Exact `find_objects`-indexed equivalent of `vsu.rasterise_geometries_vectorised`."""
  id_grid = _orig_rasterise_geometries_vectorised(
    arg0_units,
    arg1_land_mask=arg1_land_mask,
    arg2_min_non_island_px=1,
    arg3_max_hole_px=arg3_max_hole_px,
    arg4_survey_lines=arg4_survey_lines,
  )
  if arg2_min_non_island_px > 1:
    uid_to_unit = {int(u.get("id") or 0): u for u in arg0_units if u.get("id")}
    unique_ids, counts = np.unique(id_grid, return_counts=True)
    slivers = [int(uid) for uid, cnt in zip(unique_ids, counts) if uid > 0 and cnt < arg2_min_non_island_px]
    if slivers:
      objs = _ndi.find_objects(id_grid)
      for uid in slivers:
        u = uid_to_unit.get(uid, {})
        if u.get("is_island") or u.get("is_city_state"):
          continue
        if uid - 1 >= len(objs) or objs[uid - 1] is None:
          continue
        sl = objs[uid - 1]
        r_off, c_off = sl[0].start, sl[1].start
        sub = id_grid[sl]
        pts = np.argwhere(sub == uid)
        nbr_counts = {}
        for py, px in pts:
          gy, gx = r_off + py, c_off + px
          for dy, dx in ((-1, 0), (1, 0), (0, -1), (0, 1)):
            ny, nx = gy + dy, (gx + dx) % vsu.GRID_W
            if 0 <= ny < vsu.GRID_H:
              nid = int(id_grid[ny, nx])
              if nid > 0 and nid != uid:
                nbr_counts[nid] = nbr_counts.get(nid, 0) + 1
        if nbr_counts:
          sub[sub == uid] = max(nbr_counts, key=nbr_counts.get)
  return id_grid


_orig_rasterise_geometries_vectorised = vsu.rasterise_geometries_vectorised
vsu.repair_polygon_geometry = _fast_repair_polygon_geometry
vsu.absorb_inland_exclaves = _fast_absorb_inland_exclaves
vsu.rasterise_geometries_vectorised = _fast_rasterise_geometries_vectorised
from build_magnetic_subadmin_hgis import build_domain_bases, build_year_domain
from magnetic_adm23_layers import to_latin_name
from magnetic_census_loader import (
  MagneticCensusStore,
  NATIONAL_CENSUS_BENCHMARKS,
  HABSBURG_CROWNLAND_POP,
  ITALY_PROV_TO_REGION,
  interp_series,
  norm_name,
  stem_name,
)


CANONICAL_ALL_YEARS = (
  list(range(-10000, -500, 100))
  + list(range(-500, 1700, 100))
  + list(range(1700, 1950, 10))
  + list(range(1950, 2027, 1))
)
BUILD_YEARS = (
  list(range(-500, 1700, 100))
  + list(range(1700, 1950, 10))
  + list(range(1950, 2027, 1))
)

# Macro-historical regional totals for pre-census fallback scaling (McEvedy-Jones 1978 / Maddison 2007 / Malanima / Broadberry / Scheidel 2007)
REGIONAL_SCHOLAR_POP = {
  "france": {-500: 3500000, 0: 5500000, 200: 6600000, 400: 5200000, 600: 4800000, 800: 6200000, 1000: 7900000, 1200: 12500000, 1300: 17600000, 1400: 11200000, 1500: 15500000, 1600: 18500000, 1700: 21500000, 1750: 24500000, 1800: 29100000, 1850: 35783000, 1872: 36103000, 1900: 38962000, 1921: 39210000, 1936: 41907000, 1950: 41836000, 1960: 45684000, 1970: 50772000, 1980: 53880000, 1989: 56423000},
  "spain": {-500: 3200000, 0: 4500000, 200: 5200000, 400: 4200000, 600: 3800000, 800: 4400000, 1000: 5500000, 1200: 6800000, 1300: 7600000, 1400: 5800000, 1500: 6800000, 1600: 8100000, 1700: 8700000, 1750: 9300000, 1800: 10540000, 1833: 12200000, 1850: 14800000, 1877: 16634000, 1900: 18618000, 1920: 21303000, 1930: 23564000, 1950: 27977000, 1960: 30431000, 1970: 33876000, 1981: 37683000, 1989: 38820000},
  "portugal": {-500: 450000, 0: 650000, 200: 780000, 400: 620000, 600: 550000, 800: 680000, 1000: 820000, 1200: 1080000, 1300: 1350000, 1400: 950000, 1500: 1200000, 1600: 1800000, 1700: 2000000, 1750: 2300000, 1800: 2930000, 1840: 3400000, 1864: 4188000, 1900: 5423000, 1920: 6033000, 1930: 6826000, 1950: 8441000, 1960: 8889000, 1970: 8663000, 1981: 9833000, 1989: 9988000},
  "italy": {-500: 4500000, 0: 7500000, 200: 8500000, 400: 6000000, 600: 4200000, 800: 5200000, 1000: 6600000, 1200: 9400000, 1300: 12000000, 1400: 7900000, 1500: 10500000, 1600: 13100000, 1700: 13500000, 1750: 15500000, 1800: 17800000, 1850: 24350000, 1871: 26801000, 1901: 32475000, 1921: 37974000, 1936: 42994000, 1951: 47516000, 1961: 50624000, 1971: 54137000, 1981: 56557000, 1989: 56694000},
  "germany": {-500: 1200000, 0: 2400000, 200: 3000000, 400: 2700000, 600: 2500000, 800: 3200000, 1000: 4100000, 1200: 7000000, 1300: 11500000, 1400: 8200000, 1500: 12000000, 1600: 16000000, 1700: 15000000, 1750: 17000000, 1800: 23000000, 1850: 33750000, 1871: 41059000, 1890: 49428000, 1900: 56367000, 1910: 64926000, 1925: 63181000, 1939: 69314000, 1950: 68377000, 1960: 72664000, 1970: 77709000, 1980: 78289000, 1989: 78677000},
  "uk": {-500: 800000, 0: 1500000, 200: 2650000, 400: 2150000, 600: 1400000, 800: 1850000, 1000: 2500000, 1200: 4100000, 1300: 6050000, 1400: 3130000, 1500: 3940000, 1600: 5600000, 1700: 6900000, 1750: 7600000, 1800: 10750000, 1851: 27393000, 1881: 34885000, 1901: 41459000, 1921: 44027000, 1931: 46038000, 1950: 50616000, 1960: 52372000, 1970: 55632000, 1980: 56330000, 1989: 57076000},
  "ireland": {-500: 250000, 0: 400000, 400: 500000, 800: 600000, 1000: 700000, 1200: 900000, 1300: 1100000, 1400: 720000, 1500: 950000, 1600: 1350000, 1700: 2500000, 1750: 3200000, 1800: 5200000, 1841: 6529000, 1881: 3870000, 1901: 3222000, 1926: 2972000, 1951: 2961000, 1961: 2818000, 1971: 2978000, 1981: 3443000, 1989: 3510000},
  "netherlands": {-500: 150000, 0: 250000, 400: 220000, 800: 320000, 1000: 450000, 1300: 850000, 1500: 950000, 1600: 1500000, 1700: 1900000, 1750: 1950000, 1800: 2100000, 1850: 3057000, 1880: 4013000, 1900: 5104000, 1920: 6865000, 1930: 7936000, 1950: 10114000, 1960: 11486000, 1970: 13039000, 1980: 14150000, 1989: 14849000},
  "belgium": {-500: 250000, 0: 400000, 400: 350000, 800: 480000, 1000: 650000, 1300: 1250000, 1500: 1400000, 1600: 1600000, 1700: 2000000, 1750: 2200000, 1800: 3100000, 1850: 4426000, 1880: 5520000, 1900: 6694000, 1920: 7406000, 1930: 8092000, 1950: 8639000, 1960: 9153000, 1970: 9656000, 1980: 9859000, 1989: 9938000},
  "switzerland": {-500: 150000, 0: 250000, 400: 220000, 800: 280000, 1000: 350000, 1300: 600000, 1500: 650000, 1600: 1000000, 1700: 1200000, 1750: 1400000, 1800: 1680000, 1850: 2393000, 1880: 2846000, 1900: 3315000, 1920: 3880000, 1930: 4066000, 1950: 4715000, 1960: 5429000, 1970: 6270000, 1980: 6366000, 1989: 6674000},
  "sweden": {-500: 100000, 0: 180000, 500: 220000, 800: 300000, 1000: 400000, 1300: 550000, 1500: 550000, 1600: 760000, 1700: 1260000, 1750: 1780000, 1800: 2347000, 1850: 3482000, 1880: 4566000, 1900: 5136000, 1920: 5904000, 1930: 6142000, 1950: 7014000, 1960: 7480000, 1970: 8043000, 1980: 8310000, 1989: 8493000},
  "norway": {-500: 60000, 0: 100000, 500: 120000, 800: 160000, 1000: 200000, 1300: 350000, 1500: 300000, 1600: 400000, 1700: 500000, 1750: 630000, 1800: 883600, 1850: 1390000, 1880: 1919000, 1900: 2240000, 1920: 2650000, 1930: 2814000, 1950: 3265000, 1960: 3581000, 1970: 3877000, 1980: 4086000, 1989: 4227000},
  "denmark": {-500: 100000, 0: 180000, 500: 220000, 800: 300000, 1000: 400000, 1300: 750000, 1500: 680000, 1600: 820000, 1700: 720000, 1750: 800000, 1800: 929000, 1850: 1415000, 1880: 1969000, 1901: 2450000, 1921: 3268000, 1930: 3551000, 1950: 4271000, 1960: 4581000, 1970: 4929000, 1980: 5123000, 1989: 5132000},
  "finland": {-500: 30000, 0: 50000, 500: 70000, 1000: 120000, 1300: 200000, 1500: 300000, 1600: 400000, 1700: 420000, 1750: 450000, 1800: 832700, 1850: 1637000, 1880: 2061000, 1900: 2656000, 1920: 3147600, 1930: 3462700, 1940: 3695600, 1950: 4029800, 1960: 4446200, 1970: 4598300, 1980: 4780000, 1989: 4964000},
  "poland": {-500: 400000, 0: 700000, 500: 850000, 800: 1350000, 1000: 1950000, 1200: 2850000, 1300: 3500000, 1400: 3400000, 1500: 4200000, 1600: 5500000, 1700: 5200000, 1750: 6200000, 1800: 9000000, 1920: 26800000, 1930: 31400000, 1938: 34850000, 1950: 24824000, 1960: 29561000, 1970: 32642000, 1980: 35578000, 1989: 37963000},
  "austria_hungary": {-500: 1400000, 0: 2200000, 400: 2000000, 800: 2600000, 1000: 3200000, 1200: 4500000, 1300: 5800000, 1400: 4800000, 1500: 5500000, 1600: 7000000, 1700: 9000000, 1750: 13000000, 1800: 18500000, 1850: 30500000, 1880: 37883000, 1900: 45405000, 1910: 51390000, 1920: 27443000, 1930: 29370000, 1950: 28661000, 1960: 30686000, 1970: 32138000, 1980: 33569000, 1989: 33662000},
  "iceland": {-500: 1000, 0: 2000, 500: 5000, 900: 25000, 1000: 50000, 1200: 70000, 1400: 50000, 1500: 55000, 1600: 52000, 1700: 50000, 1800: 47000, 1850: 59000, 1900: 78000, 1930: 109000, 1950: 143000, 1960: 176000, 1970: 204000, 1980: 228000, 1989: 253000},
  "faroe": {-500: 500, 0: 800, 500: 1200, 1000: 2500, 1500: 4000, 1600: 4250, 1700: 4500, 1800: 5265, 1850: 8137, 1900: 15230, 1930: 24200, 1950: 31781, 1960: 34596, 1970: 38612, 1980: 43609, 1989: 47700},
  "luxembourg": {-500: 12000, 0: 20000, 500: 25000, 1000: 45000, 1300: 80000, 1500: 95000, 1600: 112000, 1700: 130000, 1800: 165000, 1850: 192000, 1900: 236000, 1930: 299000, 1950: 296000, 1960: 315000, 1970: 339000, 1980: 364000, 1989: 378000},
  "malta": {-500: 8000, 0: 12000, 500: 15000, 1000: 22000, 1500: 32000, 1600: 45000, 1700: 65000, 1800: 100000, 1850: 124000, 1900: 185000, 1930: 241000, 1950: 312000, 1960: 329000, 1970: 326000, 1980: 324000, 1989: 356000},
  "romania": {-500: 850000, 0: 1200000, 500: 950000, 1000: 1200000, 1300: 1750000, 1500: 1850000, 1600: 2150000, 1700: 2500000, 1800: 3500000, 1850: 4700000, 1900: 11200000, 1930: 14281000, 1950: 16311000, 1960: 18403000, 1970: 20253000, 1980: 22201000, 1989: 23152000},
  "bulgaria": {-500: 500000, 0: 650000, 500: 500000, 1000: 650000, 1300: 950000, 1500: 950000, 1600: 1100000, 1700: 1250000, 1800: 1750000, 1850: 2350000, 1900: 3744000, 1930: 5733000, 1950: 7251000, 1960: 7867000, 1970: 8490000, 1980: 8862000, 1989: 8990000},
  "greece": {-500: 1200000, 0: 1400000, 500: 1100000, 1000: 1100000, 1300: 1500000, 1500: 1200000, 1600: 1350000, 1700: 1500000, 1800: 2100000, 1850: 3100000, 1900: 4500000, 1930: 6387000, 1950: 7566000, 1960: 8327000, 1970: 8793000, 1980: 9643000, 1989: 10090000},
  "yugoslavia": {-500: 550000, 0: 750000, 500: 650000, 1000: 850000, 1300: 1250000, 1500: 1450000, 1600: 1750000, 1700: 2050000, 1800: 2950000, 1850: 4100000, 1900: 6900000, 1930: 9750000, 1950: 11400000, 1960: 12700000, 1970: 13800000, 1980: 14800000, 1989: 15500000},
  "bosnia": {-500: 150000, 0: 220000, 500: 180000, 1000: 260000, 1300: 400000, 1500: 480000, 1600: 590000, 1700: 700000, 1800: 950000, 1850: 1150000, 1900: 1650000, 1930: 2290000, 1950: 2661000, 1960: 3225000, 1970: 3708000, 1980: 4092000, 1989: 4460000},
  "montenegro": {-500: 30000, 0: 45000, 500: 40000, 1000: 55000, 1500: 90000, 1600: 105000, 1700: 120000, 1800: 160000, 1850: 200000, 1900: 290000, 1930: 360000, 1950: 399000, 1960: 467000, 1970: 525000, 1980: 579000, 1989: 615000},
  "kosovo": {-500: 50000, 0: 70000, 500: 60000, 1000: 90000, 1500: 150000, 1600: 185000, 1700: 220000, 1800: 300000, 1850: 380000, 1900: 480000, 1930: 552000, 1950: 764000, 1960: 944000, 1970: 1219000, 1980: 1566000, 1989: 1920000},
  "albania": {-500: 120000, 0: 160000, 500: 140000, 1000: 180000, 1500: 220000, 1600: 270000, 1700: 320000, 1800: 450000, 1850: 600000, 1900: 800000, 1930: 1003000, 1950: 1215000, 1960: 1611000, 1970: 2136000, 1980: 2671000, 1989: 3227000},
  "moldova": {-500: 120000, 0: 180000, 500: 150000, 1000: 220000, 1500: 350000, 1600: 425000, 1700: 500000, 1800: 750000, 1850: 1100000, 1900: 1750000, 1930: 2200000, 1950: 2341000, 1960: 3003000, 1970: 3595000, 1980: 4010000, 1989: 4338000},
  "east_thrace": {-500: 200000, 0: 350000, 500: 450000, 1000: 550000, 1500: 850000, 1600: 975000, 1700: 1100000, 1800: 1300000, 1850: 1600000, 1900: 1850000, 1930: 1450000, 1950: 1850000, 1960: 2350000, 1970: 3350000, 1980: 4950000, 1989: 7300000},
  "balkans": {-500: 2800000, 0: 3500000, 200: 4200000, 400: 3600000, 600: 2800000, 800: 3000000, 1000: 3200000, 1200: 4000000, 1300: 4600000, 1400: 3900000, 1500: 4500000, 1600: 5500000, 1700: 6500000, 1750: 7200000, 1800: 8500000, 1850: 10500000, 1900: 15500000, 1920: 19500000, 1930: 22500000, 1940: 25500000, 1950: 35000000, 1970: 42500000, 1989: 49000000},
  "baltics": {-500: 200000, 0: 350000, 500: 450000, 1000: 650000, 1300: 1050000, 1500: 1350000, 1600: 1650000, 1700: 1850000, 1800: 2150000, 1850: 3250000, 1897: 5423000, 1920: 4853000, 1930: 5371000, 1940: 5652000, 1950: 5617000, 1960: 6116000, 1970: 6863000, 1980: 7402000, 1989: 7908000},
  "cyprus": {-500: 120000, 0: 150000, 500: 160000, 1000: 180000, 1500: 160000, 1600: 130000, 1700: 110000, 1800: 100000, 1881: 186000, 1901: 237000, 1921: 311000, 1946: 450000, 1960: 574000, 1973: 632000, 1982: 643000, 1989: 672000},
}


REG_MAP = {
  "FR": "france", "ES": "spain", "PT": "portugal", "IT": "italy",
  "DE": "germany", "UK": "uk", "IE": "ireland",
  "LU": "luxembourg", "NL": "netherlands", "BE": "belgium", "CH": "switzerland",
  "AD": "spain", "MC": "france", "SM": "italy", "VA": "italy", "LI": "switzerland", "MT": "malta",
  "GB": "uk", "GR": "greece", "UA": "poland",
  "SE": "sweden", "NO": "norway", "DK": "denmark", "FO": "faroe", "IS": "iceland", "FI": "finland", "PL": "poland",
  "AT": "austria_hungary", "CZ": "austria_hungary", "HU": "austria_hungary", "SK": "austria_hungary",
  "EE": "baltics", "LV": "baltics", "LT": "baltics", "CY": "cyprus",
  "RO": "romania", "BG": "bulgaria", "EL": "greece", "RS": "yugoslavia", "HR": "yugoslavia", "SI": "yugoslavia",
  "BA": "bosnia", "ME": "montenegro", "XK": "kosovo", "MK": "yugoslavia", "AL": "albania", "MD": "moldova", "TR": "east_thrace",
}

MICRO_CC_NAME = {
  "AD": "Andorra", "GG": "Guernsey", "GI": "Gibraltar", "IM": "Isle of Man",
  "JE": "Jersey", "LI": "Liechtenstein", "LU": "Luxembourg", "MC": "Monaco",
  "MT": "Malta", "SM": "San Marino", "VA": "Vatican",
}


def build_lau_spatial_anchor():
  """Load LAU 2021 centroids + POP_2021 into an STRtree for spatial disaggregation."""
  pts = []
  pops = []
  ccs = []
  rkey_totals = defaultdict(float)
  con = sqlite3.connect(os.path.join(SETT_SRC, "LAU_RG_01M_2021_4326.gpkg"))
  from magnetic_adm23_layers import parse_gpkg_geom
  for cc, p21, blob in con.execute("SELECT CNTR_CODE, POP_2021, Shape FROM LAU_RG_01M_2021_4326").fetchall():
    g = parse_gpkg_geom(blob)
    if g is None or g.is_empty:
      continue
    pt = g.representative_point()
    pval = float(p21) if (p21 and p21 > 0) else 500.0
    cc_s = str(cc or "")
    pts.append(pt)
    pops.append(pval)
    ccs.append(cc_s)
    rk = REG_MAP.get(cc_s)
    if rk:
      rkey_totals[rk] += pval
  con.close()
  # Also add UK 2019 LADs so Great Britain has full spatial weight anchor
  con19 = sqlite3.connect(os.path.join(SETT_SRC, "LAU_RG_01M_2019_4326.gpkg"))
  for cc, p19, blob in con19.execute('SELECT CNTR_CODE, POP_2019, geom FROM "LAU_RG_01M_2019_4326.gpkg" WHERE CNTR_CODE=\'UK\'').fetchall():
    g = parse_gpkg_geom(blob)
    if g is None or g.is_empty:
      continue
    pval = float(p19) if (p19 and p19 > 0) else 50000.0
    pts.append(g.representative_point())
    pops.append(pval)
    ccs.append("UK")
    rkey_totals["uk"] += pval
  con19.close()
  tree = STRtree(pts)
  return tree, pts, np.array(pops, dtype=np.float64), ccs, dict(rkey_totals)


def guess_country_code_from_point(arg0_lon, arg1_lat, arg2_lau_tree, arg3_pts, arg4_ccs):
  """Infer ISO-2 Eurostat country code from nearest LAU centroid."""
  pt = Point(arg0_lon, arg1_lat)
  idx = arg2_lau_tree.nearest(pt)
  if idx is not None:
    d = pt.distance(arg3_pts[idx])
    if d < 4.0:
      return arg4_ccs[idx]
  return None


def approx_poly_km2(arg0_geom):
  """Fast spherical area approximation in km2."""
  if arg0_geom is None or arg0_geom.is_empty:
    return 0.0
  minx, miny, maxx, maxy = arg0_geom.bounds
  mid_lat = math.radians(max(-85.0, min(85.0, 0.5 * (miny + maxy))))
  km_lat = 111.32
  km_lon = 111.32 * math.cos(mid_lat)
  return float(arg0_geom.area * km_lat * km_lon)


def infer_national_total(arg0_state_name, arg1_year, arg2_lon, arg3_lat, arg4_cc, arg5_cstore):
  """Lookup attested national/sovereign total for disaggregation fallback."""
  sn = str(arg0_state_name or "").lower()
  yr = int(arg1_year)

  # 1990-2026 Eurostat country code direct
  if yr >= 1990 and arg4_cc and arg4_cc in arg5_cstore.by_code:
    v, tag = interp_series(arg5_cstore.by_code[arg4_cc], yr, 15)
    if v:
      return v, f"Eurostat {arg4_cc} National Total ({tag[1]})", "interpolated_census"

  # National census benchmark keys
  bench_map = [
    ("german democratic republic", "GDR"),
    ("federal republic of germany", "FRG"),
    ("albania", "Albania"),
    ("austria", "Austria"),
    ("bulgaria", "Bulgaria"),
    ("hungary", "Hungary"),
    ("poland", "Poland"),
    ("polish people", "Poland"),
    ("romania", "Romania"),
    ("portugal", "Portugal"),
    ("spain", "Spain"),
    ("spanish state", "Spain"),
    ("switzerland", "Switzerland"),
    ("greece", "Greece"),
    ("turkey", "EasternThrace_TR"),
    ("türkiye", "EasternThrace_TR"),
    ("bosnia", "Bosnia_SR"),
    ("croatia", "Croatia_SR"),
    ("slovenia", "Slovenia_SR"),
    ("serbia", "Serbia_SR"),
    ("macedonia", "Macedonia_SR"),
    ("montenegro", "Montenegro_SR"),
  ]
  for kw, bkey in bench_map:
    if kw in sn and bkey in NATIONAL_CENSUS_BENCHMARKS:
      v, tag = interp_series(NATIONAL_CENSUS_BENCHMARKS[bkey], yr, 25)
      if v:
        return v, f"National Census Benchmark ({bkey} {tag[1]})", "interpolated_census"

  if "yugoslavia" in sn or "serbs, croats" in sn:
    if 1945 <= yr <= 1992:
      tot = 0.0
      for rk in ("Croatia_SR", "Slovenia_SR", "Bosnia_SR", "Serbia_SR", "Macedonia_SR", "Montenegro_SR"):
        v, _ = interp_series(NATIONAL_CENSUS_BENCHMARKS[rk], yr, 20)
        if v:
          tot += v
      if tot > 0:
        return tot, f"SZS Yugoslavia Official Census ({yr})", "interpolated_census"
    elif 1918 <= yr <= 1944:
      return 11984911 * (1.013 ** (yr - 1921)), "Kingdom of Yugoslavia Census Series (1921/1931)", "interpolated_census"

  if "finland" in sn and "finland_total" in arg5_cstore.by_country_name.get("FI", {}):
    v, tag = interp_series(arg5_cstore.by_country_name["FI"]["finland_total"], yr, 15)
    if v:
      return v, f"StatFin National Series ({tag[1]})", "interpolated_census"

  # Sovereign polity historical series directly from POLITY_HIST_POP / national lookup
  dval, drel, dsrc, _dunc = arg5_cstore.lookup_direct(arg0_state_name, yr, arg4_cc)
  if dval is not None and dval > 0:
    return dval, dsrc, drel

  m_name = MICRO_CC_NAME.get(arg4_cc)
  if m_name:
    mval, mrel, msrc, _munc = arg5_cstore.lookup_direct(m_name, yr, arg4_cc)
    if mval is not None and mval > 0:
      return mval, msrc, mrel

  rkey = REG_MAP.get(arg4_cc)
  if rkey and rkey in REGIONAL_SCHOLAR_POP:
    v, tag = interp_series(REGIONAL_SCHOLAR_POP[rkey], yr, 510 if yr <= 0 else (210 if yr <= 1500 else 60))
    if v:
      return v, f"Historical Demography Benchmark ({rkey} {tag[1]})", "scholarly_estimate"
  return None, "", "unenumerated"


def load_shard_records():
  """Load all MAGNETIC.jsonl records into memory with cached Shapely geometries."""
  shard_p = os.path.join(SUBADMIN_CLEAN_DIR, "shards", "MAGNETIC.jsonl")
  records = []
  with open(shard_p, "r", encoding="utf-8") as fh:
    for line in fh:
      rec = json.loads(line)
      for ev in rec.get("timeline", []):
        gj = ev.get("geom")
        if gj is not None and gj != "SAME":
          g = shape(gj)
          ev["_shape"] = g
          ev["_area"] = approx_poly_km2(g)
          ev["_pt"] = g.representative_point() if not g.is_empty else None
          ev["geom"] = None
      records.append(rec)
  print(f"Loaded {len(records)} shard records from MAGNETIC.jsonl")
  return records


def extract_active_features_at_year(arg0_records, arg1_year):
  """Resolve active geometries and metadata per ADM level at July 1 of `arg1_year`."""
  ts = uf_time.date_to_ts(int(arg1_year), 7, 1)
  by_level = {1: [], 2: [], 3: []}
  for rec in arg0_records:
    tl = rec.get("timeline", [])
    active_ev = None
    last_ev_geom = None
    for ev in tl:
      if ev["ts"] > ts:
        break
      if "_shape" in ev:
        last_ev_geom = ev
      if "_shape" not in ev and ev.get("geom") is None:
        active_ev = None
      else:
        active_ev = ev
    if active_ev is None or last_ev_geom is None:
      continue
    g = last_ev_geom["_shape"]
    if g.is_empty:
      continue
    adm_l = int(active_ev.get("adm_level") or rec.get("adm_level") or 1)
    nm_lat = to_latin_name(active_ev.get("name") or rec.get("entity_uid") or "")
    if not nm_lat:
      continue
    by_level.setdefault(adm_l, []).append({
      "entity_uid": rec["entity_uid"],
      "name": nm_lat,
      "endonym": str(active_ev.get("endonym") or nm_lat),
      "state_id": int(active_ev.get("state_id") or 0),
      "adm_level": adm_l,
      "source": str(active_ev.get("source") or ""),
      "is_island": bool(rec.get("is_island")),
      "geometry": g,
      "area_km2": last_ev_geom["_area"],
      "_pt": last_ev_geom["_pt"],
      "_ev_ref": last_ev_geom,
      "parent_unit_name": "",
      "population": None,
      "population_reliability": "unenumerated",
      "enumeration_source": "Unenumerated historical boundaries",
      "enumeration_year": int(arg1_year),
      "enumeration_method": "unenumerated_boundaries_only",
      "uncertainty_pct": None,
    })
  return by_level


_PARENT_LINK_CACHE = {}


def link_parents_spatial(arg0_children, arg1_parents):
  """Assign `parent_unit_name` to child features via prepared STRtree containment."""
  if not arg0_children or not arg1_parents:
    return
  ckey = (
    tuple(id(c.get("_ev_ref")) for c in arg0_children),
    tuple(id(p.get("_ev_ref")) for p in arg1_parents),
  )
  cached_idx = _PARENT_LINK_CACHE.get(ckey)
  if cached_idx is not None:
    for ch, pidx in zip(arg0_children, cached_idx):
      if pidx is not None:
        ch["parent_unit_name"] = arg1_parents[pidx]["name"]
        ch["_parent_ref"] = arg1_parents[pidx]
    return
  p_geoms = [p["geometry"] for p in arg1_parents]
  p_preps = [prep(g) for g in p_geoms]
  tree = STRtree(p_geoms)
  idx_out = []
  for ch in arg0_children:
    pt = ch.get("_pt") or ch["geometry"].representative_point()
    cands = tree.query(pt)
    chosen_idx = None
    for ci in cands:
      if p_preps[ci].contains(pt):
        chosen_idx = int(ci)
        break
    if chosen_idx is None:
      cands2 = tree.query(ch["geometry"])
      best_a = 0.0
      for ci in cands2:
        try:
          ia = ch["geometry"].intersection(p_geoms[ci]).area
        except Exception:
          ia = 0.0
        if ia > best_a:
          best_a = ia
          chosen_idx = int(ci)
    idx_out.append(chosen_idx)
    if chosen_idx is not None:
      chosen = arg1_parents[chosen_idx]
      ch["parent_unit_name"] = chosen["name"]
      ch["_parent_ref"] = chosen
  if len(_PARENT_LINK_CACHE) >= 24:
    _PARENT_LINK_CACHE.clear()
  _PARENT_LINK_CACHE[ckey] = idx_out


def disambiguate_names(arg0_feats):
  """Ensure all unit names in a feature list are case-insensitively unique."""
  counts = Counter(f["name"].strip().lower() for f in arg0_feats)
  used = set(counts.keys())
  seen = defaultdict(int)
  for f in arg0_feats:
    low = f["name"].strip().lower()
    if counts[low] > 1:
      seen[low] += 1
      if seen[low] > 1:
        p_sfx = f.get("parent_unit_name")
        cand = f"{f['name']} ({p_sfx})" if p_sfx else ""
        if cand and cand.lower() not in used:
          f["name"] = cand
        else:
          k_idx = seen[low]
          while f"{f['name']} ({k_idx})".lower() in used:
            k_idx += 1
          f["name"] = f"{f['name']} ({k_idx})"
        used.add(f["name"].strip().lower())


def populate_enumerations_for_year(
  arg0_by_level,
  arg1_year,
  arg2_cstore,
  arg3_lau_anchor,
  arg4_state_names,
):
  """Populate and mass-reconcile ADM1, ADM2, and ADM3 populations for one year."""
  lau_tree, lau_pts, lau_pops, lau_ccs, rkey_totals = arg3_lau_anchor

  def _spatial_weight(feat):
    ev_ref = feat.get("_ev_ref")
    if ev_ref is not None and "_sw" in ev_ref:
      return ev_ref["_sw"]
    cands = lau_tree.query(feat["geometry"])
    w = 0.0
    g_p = feat["geometry"]
    for ci in cands:
      if g_p.contains(lau_pts[ci]):
        w += float(lau_pops[ci])
    if w <= 0.0:
      w = max(1.0, feat["area_km2"]) * 25.0
    if ev_ref is not None:
      ev_ref["_sw"] = w
    return w

  # Assign country code hint & direct census lookups first
  for lvl in (1, 2, 3):
    for f in arg0_by_level.get(lvl, []):
      ev_ref = f.get("_ev_ref")
      if ev_ref is not None and "_cc" in ev_ref:
        cc = ev_ref["_cc"]
      else:
        uid = f.get("entity_uid", "")
        cc = None
        if uid.startswith("MAG_LAU_") and len(uid) >= 10:
          cc = uid[8:10]
        elif (uid.startswith("MAG_N3_") or uid.startswith("MAG_N2_")) and len(uid) >= 9:
          cc = uid[7:9]
        elif uid.startswith("MAG_YU91_BIH"):
          cc = "BA"
        else:
          for pfx, code in (
            ("MAG_DK_FO_", "FO"),
            ("MAG_BA_", "BA"), ("MAG_MD_", "MD"), ("MAG_XK_", "XK"),
            ("MAG_ME_", "ME"), ("MAG_TR_", "TR"), ("MAG_UK_", "UK"),
            ("MAG_AD_", "AD"), ("MAG_MC_", "MC"), ("MAG_SM_", "SM"),
            ("MAG_VA_", "VA"), ("MAG_LI_", "LI"), ("MAG_CY_", "CY"),
          ):
            if uid.startswith(pfx):
              cc = code
              break
        if not cc:
          pt = f.get("_pt") or f["geometry"].representative_point()
          cc = guess_country_code_from_point(pt.x, pt.y, lau_tree, lau_pts, lau_ccs)
        if ev_ref is not None:
          ev_ref["_cc"] = cc
      f["_cc"] = cc
      f["_w"] = None
      val, rel, src, unc = arg2_cstore.lookup_direct(
        f["name"], arg1_year, cc, f["adm_level"], f.get("entity_uid", "")
      )
      if val is not None and val > 0:
        f["population"] = max(1, int(round(val)))
        f["population_reliability"] = rel
        f["enumeration_source"] = src
        f["enumeration_method"] = "Direct census match" if rel == "census_direct" else "Interpolated census series"
        f["uncertainty_pct"] = unc

  # Pass 2: Mass-conserving reconciliation ONLY when ALL children already carry direct Eurostat LAU enumerations
  for lvl in (3,):
    children_by_parent = defaultdict(list)
    parent_by_obj_id = {}
    for f in arg0_by_level.get(lvl, []):
      pref = f.get("_parent_ref")
      if pref is not None and pref.get("population") is not None:
        pid_key = id(pref)
        parent_by_obj_id[pid_key] = pref
        children_by_parent[pid_key].append(f)

    for pid_key, flist in children_by_parent.items():
      p_pop = float(parent_by_obj_id[pid_key]["population"])
      p_src = parent_by_obj_id[pid_key]["enumeration_source"]
      missing = [f for f in flist if f["population"] is None]
      if not missing and arg1_year >= 1990 and all(f["enumeration_source"] == "Eurostat LAU 2021" for f in flist):
        cur_s = sum(f["population"] for f in flist)
        if cur_s > 0:
          ratio = p_pop / float(cur_s)
          for f in flist:
            f["population"] = max(1, int(round(f["population"] * ratio)))
            f["population_reliability"] = "interpolated_census" if arg1_year != 2021 else "census_direct"
            f["enumeration_source"] = f"Eurostat LAU 2021 scaled to {p_src}"
            f["enumeration_method"] = "Parent-child mass-reconciled census scaling"
            f["uncertainty_pct"] = 6.0 if arg1_year != 2021 else 3.0

  # Pass 2B: Bottom-up exact census aggregation from official sub-units (e.g. Weimar RBs, FI seutukunnat, CZ okresy, EE maakonnad)
  if arg1_year >= 1880:
    for parent_lvl, child_lvl in ((2, 3), (1, 2), (1, 3)):
      p_children = defaultdict(list)
      p_objs = {}
      for ch in arg0_by_level.get(child_lvl, []):
        pref = ch.get("_parent_ref")
        if pref is not None and int(pref.get("adm_level") or 0) == parent_lvl:
          pk = id(pref)
          p_objs[pk] = pref
          p_children[pk].append(ch)
      for pk, chs in p_children.items():
        pr = p_objs[pk]
        if pr.get("population") is not None or not chs:
          continue
        pop_chs = [c for c in chs if c.get("population") is not None]
        if len(pop_chs) >= max(1, int(math.ceil(0.90 * len(chs)))):
          area_ch = sum(float(c.get("area_km2") or 0.0) for c in pop_chs)
          if area_ch >= 0.70 * max(1.0, float(pr.get("area_km2") or 0.0)):
            tot_ch = sum(float(c["population"]) for c in pop_chs)
            if tot_ch > 0:
              is_dir = all(c.get("population_reliability") == "census_direct" for c in pop_chs)
              pr["population"] = max(1, int(round(tot_ch)))
              pr["population_reliability"] = "census_direct" if is_dir else "interpolated_census"
              pr["enumeration_source"] = f"Bottom-up census sum ({pop_chs[0].get('enumeration_source', 'Official municipal census')})"
              pr["enumeration_method"] = "Bottom-up exact census aggregation from official sub-units"
              pr["uncertainty_pct"] = 4.0 if is_dir else 8.0

  # Guard city-state high density flags & prevent duplicate placeholder values
  for lvl in (1, 2, 3):
    for f in arg0_by_level.get(lvl, []):
      pop = f["population"]
      if pop is not None and f["area_km2"] > 0:
        dens = pop / f["area_km2"]
        if dens > 22000.0 and f["area_km2"] < 2500.0:
          f["is_city_state"] = True
        elif dens > 24500.0:
          f["population"] = int(round(24000.0 * f["area_km2"]))


def heal_raster_quantized_runs(arg0_grid, arg1_umap, arg2_max_run=18):
  """Break accidental >=18px raster-quantized axis-aligned runs along non-survey borders."""
  g = arg0_grid.copy()
  h, w = g.shape
  r0, r1 = 180, min(780, h - 2)
  c0, c1 = 1750, min(2650, w - 2)
  for c in range(c0, c1):
    a = g[r0:r1, c]
    b = g[r0:r1, c + 1]
    if np.count_nonzero((a != b) & (a > 0) & (b > 0)) < arg2_max_run:
      continue
    r = r0
    while r < r1:
      id1 = int(g[r, c])
      id2 = int(g[r, c + 1])
      if id1 <= 0 or id2 <= 0 or id1 == id2:
        r += 1
        continue
      re_idx = r + 1
      while re_idx < r1 and int(g[re_idx, c]) == id1 and int(g[re_idx, c + 1]) == id2:
        re_idx += 1
      if (re_idx - r) >= arg2_max_run:
        u1 = arg1_umap.get(id1, {})
        u2 = arg1_umap.get(id2, {})
        if not u1.get("is_survey_border") and not u2.get("is_survey_border"):
          toggle = False
          for pos in range(r + 8, re_idx - 2, 10):
            if not toggle:
              if g[pos, c - 1] == id1 and g[pos - 1, c] == id1 and g[pos + 1, c] == id1:
                g[pos, c] = id2
            else:
              if g[pos, c + 2] == id2 and g[pos - 1, c + 1] == id2 and g[pos + 1, c + 1] == id2:
                g[pos, c + 1] = id1
            toggle = not toggle
      r = re_idx
  for r in range(r0, r1):
    a = g[r, c0:c1]
    b = g[r + 1, c0:c1]
    if np.count_nonzero((a != b) & (a > 0) & (b > 0)) < arg2_max_run:
      continue
    c = c0
    while c < c1:
      id1 = int(g[r, c])
      id2 = int(g[r + 1, c])
      if id1 <= 0 or id2 <= 0 or id1 == id2:
        c += 1
        continue
      ce_idx = c + 1
      while ce_idx < c1 and int(g[r, ce_idx]) == id1 and int(g[r + 1, ce_idx]) == id2:
        ce_idx += 1
      if (ce_idx - c) >= arg2_max_run:
        u1 = arg1_umap.get(id1, {})
        u2 = arg1_umap.get(id2, {})
        if not u1.get("is_survey_border") and not u2.get("is_survey_border"):
          toggle = False
          for pos in range(c + 8, ce_idx - 2, 10):
            if not toggle:
              if g[r - 1, pos] == id1 and g[r, pos - 1] == id1 and g[r, pos + 1] == id1:
                g[r, pos] = id2
            else:
              if g[r + 2, pos] == id2 and g[r + 1, pos - 1] == id2 and g[r + 1, pos + 1] == id2:
                g[r + 1, pos] = id1
            toggle = not toggle
      c = ce_idx
  return g


def render_qa_png(arg0_id_grid, arg1_meta_units, arg2_year, arg3_out_path):
  """Render clean QA preview PNG into qa_visuals/ for audit_areal_masks.js."""
  import matplotlib
  matplotlib.use("Agg")
  import matplotlib.pyplot as plt

  os.makedirs(os.path.dirname(arg3_out_path), exist_ok=True)
  # Focus on Europe + Iceland/Azores bounding window
  r0, r1 = int((90.0 - 72.0) * 12), int((90.0 - 34.0) * 12)
  c0, c1 = int((-26.0 + 180.0) * 12), int((36.0 + 180.0) * 12)
  crop = arg0_id_grid[r0:r1, c0:c1]

  rng = np.random.default_rng(42 + abs(int(arg2_year)))
  max_id = int(crop.max()) if crop.size else 0
  cmap_arr = np.zeros((max_id + 1, 3), dtype=np.uint8)
  cmap_arr[0] = [235, 240, 246]
  if max_id > 0:
    cmap_arr[1:] = rng.integers(55, 225, size=(max_id, 3), dtype=np.uint8)
  rgb = cmap_arr[crop]

  fig, ax = plt.subplots(figsize=(10, 6.2), dpi=130)
  ax.imshow(rgb, extent=[-26.0, 36.0, 34.0, 72.0], aspect="auto", interpolation="nearest")
  n_tot = len(arg1_meta_units)
  n_enum = sum(1 for u in arg1_meta_units if u.get("population") is not None)
  ax.set_title(f"MAGNETIC Sub-Admin QA ({arg2_year}) — {n_tot} units, {n_enum} enumerated", fontsize=11)
  ax.set_xlabel("Longitude")
  ax.set_ylabel("Latitude")
  fig.tight_layout()
  fig.savefig(arg3_out_path, dpi=130)
  plt.close(fig)


def build_all(arg0_resume_from=None):
  """Execute full MAGNETIC ADM1/2/3 raster, ledger, and QA pipeline."""
  meta = sc.load_json5(os.path.join(SVEA_ROOT, "histmap", "2.data_cleaning", "subadmin_Atlas", "config", "regions", "magnetic_metadata.json5"))
  records = load_shard_records()
  cstore = MagneticCensusStore(meta)
  lau_anchor = build_lau_spatial_anchor()
  bases = build_domain_bases()

  from A_build_defacto_index import DefactoIndex
  d_idx = DefactoIndex.load()
  state_names = {int(p["state_id"]): p.get("name", "") for p in d_idx.polities}

  # Wipe old qa_visuals, composite root rasters, & adm1/2/3 rasters cleanly (or only yr >= resume_from)
  os.makedirs(QA_DIR, exist_ok=True)
  os.makedirs(RASTERS_DIR, exist_ok=True)
  for sub in ("adm1", "adm2", "adm3"):
    os.makedirs(os.path.join(RASTERS_DIR, sub), exist_ok=True)
  if arg0_resume_from is None:
    for fn in os.listdir(QA_DIR):
      if fn.endswith(".png"):
        os.remove(os.path.join(QA_DIR, fn))
    for fn in os.listdir(RASTERS_DIR):
      if (fn.startswith("subadmin_id_") and fn.endswith(".png")) or (fn.startswith("subadmin_meta_") and fn.endswith(".json")):
        os.remove(os.path.join(RASTERS_DIR, fn))
    for sub in ("adm1", "adm2", "adm3"):
      d_sub = os.path.join(RASTERS_DIR, sub)
      for fn in os.listdir(d_sub):
        os.remove(os.path.join(d_sub, fn))
  else:
    for fn in os.listdir(RASTERS_DIR):
      for pfx, ext in (("subadmin_id_", ".png"), ("subadmin_meta_", ".json")):
        if fn.startswith(pfx) and fn.endswith(ext):
          try:
            fyr = int(fn[len(pfx):-len(ext)])
            if fyr >= arg0_resume_from:
              os.remove(os.path.join(RASTERS_DIR, fn))
          except ValueError:
            pass
    for sub, lvl in (("adm1", 1), ("adm2", 2), ("adm3", 3)):
      d_sub = os.path.join(RASTERS_DIR, sub)
      for fn in os.listdir(d_sub):
        for pfx, ext in ((f"subadmin_adm{lvl}_id_", ".png"), (f"subadmin_adm{lvl}_meta_", ".json")):
          if fn.startswith(pfx) and fn.endswith(ext):
            try:
              fyr = int(fn[len(pfx):-len(ext)])
              if fyr >= arg0_resume_from:
                os.remove(os.path.join(d_sub, fn))
            except ValueError:
              pass

  enum_records = []
  attestation_rows = []
  skipped_rows = [
    {
      "year": yr,
      "reason": "Pre-state Palaeolithic, Mesolithic, Neolithic, Bronze Age, and Early Iron Age European societies lacked territorial sub-administrative divisions or cadastres.",
      "attested_earliest_year": -500,
    }
    for yr in range(-10000, -500, 100)
  ]
  qa_years_req = set(list(range(-500, 1701, 100)) + list(range(1710, 1951, 10)) + [1960, 1974, 1980, 1990, 2000, 2010, 2020, 2024, 2026])
  last_lvl_cache = {}
  last_comp_cache = None
  dom_post91_cache = None

  # Pre-state unattested rows (-10000..-600)
  for yr in range(-10000, -500, 100):
    for lvl in (1, 2, 3):
      attestation_rows.append({
        "year": yr,
        "adm_level": lvl,
        "status": "NOT_ATTESTED",
        "coverage_pct": 0.0,
        "unit_count": 0,
        "notes": "Pre-state Palaeolithic/Neolithic/Bronze/Early Iron Age societies lacked territorial sub-administrative divisions.",
      })

  for yr_i, yr in enumerate(BUILD_YEARS):
    if arg0_resume_from is not None and yr < arg0_resume_from:
      comp_meta_p = os.path.join(RASTERS_DIR, f"subadmin_meta_{yr}.json")
      if not os.path.isfile(comp_meta_p):
        skipped_rows.append({
          "year": int(yr),
          "reason": "Transitional classical antiquity gap between Achaemenid Thrace (-513..-479) and Roman provincial expansion (-241 onward).",
          "attested_earliest_year": -500,
        })
        for lvl in (1, 2, 3):
          attestation_rows.append({
            "year": yr,
            "adm_level": lvl,
            "status": "NOT_ATTESTED",
            "coverage_pct": 0.0,
            "unit_count": 0,
            "notes": "No attested territorial sub-administrative units survive for this transitional antiquity year.",
          })
        continue
      dom_mask, adj_mask = build_year_domain(yr, bases)
      land_px = max(1.0, float((dom_mask & (~adj_mask)).sum()))
      for lvl in (1, 2, 3):
        lvl_meta_p = os.path.join(RASTERS_DIR, f"adm{lvl}", f"subadmin_adm{lvl}_meta_{yr}.json")
        if os.path.isfile(lvl_meta_p):
          with open(lvl_meta_p, encoding="utf-8") as fh:
            units_meta = json.load(fh).get("units", [])
        else:
          units_meta = []
        if units_meta:
          px_sum = sum(int(u.get("pixel_count") or 0) for u in units_meta)
          cov_pct = round(100.0 * float(px_sum) / land_px, 2)
          attestation_rows.append({
            "year": yr,
            "adm_level": lvl,
            "status": "ATTESTED_COVERED",
            "coverage_pct": cov_pct,
            "unit_count": len(units_meta),
            "notes": f"Attested European ADM{lvl} polygons from primary HGIS/official GIS sources.",
          })
          for u in units_meta:
            u_pop = u.get("population")
            enum_records.append({
              "year": yr,
              "adm_level": lvl,
              "entity_uid": u.get("entity_uid", ""),
              "name": u["name"],
              "population": int(u_pop) if u_pop is not None else None,
              "parent_unit_name": u.get("parent_unit_name", ""),
              "population_reliability": u.get("population_reliability") or "unenumerated",
              "enumeration_source": u.get("enumeration_source") or ("Unenumerated historical boundaries" if u_pop is None else ""),
              "enumeration_method": u.get("enumeration_method") or ("unenumerated_boundaries_only" if u_pop is None else ""),
              "uncertainty_pct": u.get("uncertainty_pct"),
            })
        else:
          reason = "ADM2 divisions unattested in classical antiquity / early medieval Europe." if lvl == 2 else "ADM3 local municipal/district cadastres unattested prior to early modern / modern fiscal registers."
          attestation_rows.append({
            "year": yr,
            "adm_level": lvl,
            "status": "NOT_ATTESTED",
            "coverage_pct": 0.0,
            "unit_count": 0,
            "notes": reason,
          })
      continue

    by_level = extract_active_features_at_year(records, yr)
    if not any(by_level.get(lvl) for lvl in (1, 2, 3)):
      skipped_rows.append({
        "year": int(yr),
        "reason": "Transitional classical antiquity gap between Achaemenid Thrace (-513..-479) and Roman provincial expansion (-241 onward).",
        "attested_earliest_year": -500,
      })
      for lvl in (1, 2, 3):
        attestation_rows.append({
          "year": yr,
          "adm_level": lvl,
          "status": "NOT_ATTESTED",
          "coverage_pct": 0.0,
          "unit_count": 0,
          "notes": "No attested territorial sub-administrative units survive for this transitional antiquity year.",
        })
      continue
    link_parents_spatial(by_level[2], by_level[1])
    link_parents_spatial(by_level[3], by_level[2])
    unlinked_3 = [f for f in by_level[3] if f.get("_parent_ref") is None]
    if unlinked_3 and by_level[1]:
      link_parents_spatial(unlinked_3, by_level[1])
    populate_enumerations_for_year(by_level, yr, cstore, lau_anchor, state_names)

    if yr >= 1991:
      if dom_post91_cache is None:
        dm91, am91 = build_year_domain(yr, bases)
        dom_post91_cache = (dm91, am91, dm91 & (~am91))
      dom_mask, adj_mask, land_mask = dom_post91_cache
    else:
      dom_mask, adj_mask = build_year_domain(yr, bases)
      land_mask = dom_mask & (~adj_mask)

    # Emit ADM1, ADM2, ADM3 separate rasters & record attestations
    for lvl in (1, 2, 3):
      disambiguate_names(by_level.get(lvl, []))
    for lvl in (2, 3):
      for f in by_level.get(lvl, []):
        if f.get("_parent_ref") is not None:
          f["parent_unit_name"] = f["_parent_ref"]["name"]

    from PIL import Image
    level_rasters = {}
    level_hit_sigs = {}
    for lvl in (1, 2, 3):
      feats = by_level.get(lvl, [])
      if not feats:
        level_hit_sigs[lvl] = None
        continue
      geom_sig = tuple((id(f.get("_ev_ref")), str(f.get("entity_uid") or ""), bool(f.get("is_island"))) for f in feats)
      cached = last_lvl_cache.get(lvl)
      lvl_png = os.path.join(RASTERS_DIR, f"adm{lvl}", f"subadmin_adm{lvl}_id_{yr}.png")
      lvl_meta_p = os.path.join(RASTERS_DIR, f"adm{lvl}", f"subadmin_adm{lvl}_meta_{yr}.json")
      if (
        cached is not None
        and cached["geom_sig"] == geom_sig
        and np.array_equal(land_mask, cached["land_mask"])
      ):
        id_grid = cached["id_grid"]
        feat_by_code = {str(f.get("code") or f.get("entity_uid") or f"MAGNETIC_L{lvl}_{yr}_{idx + 1}"): f for idx, f in enumerate(feats)}
        feat_by_uid = {f.get("entity_uid"): f for f in feats}
        units_in = []
        srcs_in = set()
        for tu in cached["units_tmpl"]:
          f_cur = feat_by_uid.get(tu.get("entity_uid")) or feat_by_code.get(tu.get("code"))
          u_cur = dict(tu)
          if f_cur is not None:
            u_cur["geometry"] = f_cur.get("geometry")
            u_cur["name"] = str(f_cur.get("name") or u_cur["name"])
            u_cur["parent_unit_name"] = f_cur.get("parent_unit_name")
            u_cur["population"] = f_cur.get("population")
            u_cur["population_reliability"] = f_cur.get("population_reliability")
            u_cur["enumeration_source"] = f_cur.get("enumeration_source") or f_cur.get("source")
            u_cur["enumeration_year"] = yr
            u_cur["enumeration_method"] = f_cur.get("enumeration_method")
            u_cur["uncertainty_pct"] = f_cur.get("uncertainty_pct")
            u_cur["source"] = str(f_cur.get("source") or u_cur.get("source") or "attested_hgis")
            u_cur["source_year"] = yr
            u_cur["is_city_state"] = bool(f_cur.get("is_city_state", False))
          srcs_in.add(u_cur["source"])
          units_in.append(u_cur)
        lvl_meta = varb.write_enriched_subadmin_meta(
          id_grid, units_in, lvl_png, lvl_meta_p, "MAGNETIC", yr, sorted(srcs_in),
          arg8_extra={"adm_level": lvl},
        )
        if varb.should_render_level_qa_year(yr, BUILD_YEARS):
          qa_out_l = os.path.join(QA_DIR, f"adm{lvl}", f"qa_adm{lvl}_{yr}.png")
          vsu.render_subadmin_qa_visual("MAGNETIC", yr, lvl_png, lvl_meta_p, qa_out_l)
        units_meta = lvl_meta.get("units", []) if lvl_meta else []
        level_hit_sigs[lvl] = (geom_sig, cached["land_id"])
      else:
        lvl_meta = varb.build_level_raster_from_features(
          "MAGNETIC", yr, lvl, feats, land_mask,
          arg7_render_qa=True, arg8_all_years=BUILD_YEARS,
        )
        units_meta = lvl_meta.get("units", []) if lvl_meta else []
        if units_meta:
          arr = np.asarray(Image.open(lvl_png).convert("RGB"), dtype=np.int32)
          id_grid = (arr[:, :, 0] << 16) | (arr[:, :, 1] << 8) | arr[:, :, 2]
          last_lvl_cache[lvl] = {
            "geom_sig": geom_sig,
            "land_mask": land_mask.copy(),
            "land_id": yr,
            "id_grid": id_grid,
            "units_tmpl": [dict(u) for u in units_meta],
          }
          level_hit_sigs[lvl] = (geom_sig, yr)
        else:
          id_grid = None
          level_hit_sigs[lvl] = None
      if units_meta and id_grid is not None:
        level_rasters[lvl] = (id_grid, units_meta)
        n_u = len(units_meta)
        status = "ATTESTED_COVERED"
        cov_pct = round(100.0 * float((id_grid > 0).sum()) / max(1.0, float(land_mask.sum())), 2)
        attestation_rows.append({
          "year": yr,
          "adm_level": lvl,
          "status": status,
          "coverage_pct": cov_pct,
          "unit_count": n_u,
          "notes": f"Attested European ADM{lvl} polygons from primary HGIS/official GIS sources.",
        })
        for u in units_meta:
          u_pop = u.get("population")
          enum_records.append({
            "year": yr,
            "adm_level": lvl,
            "entity_uid": u.get("entity_uid", ""),
            "name": u["name"],
            "population": int(u_pop) if u_pop is not None else None,
            "parent_unit_name": u.get("parent_unit_name", ""),
            "population_reliability": u.get("population_reliability") or "unenumerated",
            "enumeration_source": u.get("enumeration_source") or ("Unenumerated historical boundaries" if u_pop is None else ""),
            "enumeration_method": u.get("enumeration_method") or ("unenumerated_boundaries_only" if u_pop is None else ""),
            "uncertainty_pct": u.get("uncertainty_pct"),
          })
      else:
        reason = "ADM2 divisions unattested in classical antiquity / early medieval Europe." if lvl == 2 else "ADM3 local municipal/district cadastres unattested prior to early modern / modern fiscal registers."
        attestation_rows.append({
          "year": yr,
          "adm_level": lvl,
          "status": "NOT_ATTESTED",
          "coverage_pct": 0.0,
          "unit_count": 0,
          "notes": reason,
        })

    # Build clean composite raster (`subadmin_id_<yr>.png`) from ADM2 + ADM1 backfill (>=4px safe), with cache reuse
    from scipy.ndimage import distance_transform_edt
    comp_sig = (level_hit_sigs.get(1), level_hit_sigs.get(2))
    if (
      last_comp_cache is not None
      and last_comp_cache["comp_sig"] == comp_sig
      and np.array_equal(land_mask, last_comp_cache["land_mask"])
    ):
      comp_grid = last_comp_cache["comp_grid"]
      u1_by_uid = {u.get("entity_uid"): u for u in level_rasters.get(1, (None, []))[1] if u.get("entity_uid")}
      u2_by_uid = {u.get("entity_uid"): u for u in level_rasters.get(2, (None, []))[1] if u.get("entity_uid")}
      comp_units = []
      for tmpl in last_comp_cache["comp_units"]:
        cu = dict(tmpl)
        src_map = u2_by_uid if int(cu.get("adm_level") or 1) == 2 else u1_by_uid
        cur_u = src_map.get(cu.get("entity_uid"))
        if cur_u is not None:
          for ck in ("name", "parent_unit_name", "population", "population_reliability", "enumeration_source", "enumeration_method", "uncertainty_pct", "is_city_state"):
            cu[ck] = cur_u.get(ck)
          if int(cu.get("adm_level") or 1) == 1 and cu.get("population") is not None and cu.get("_l1_frac", 1.0) < 0.9999:
            cu["population"] = max(1, int(round(float(cu["population"]) * float(cu["_l1_frac"]))))
          cu["enumeration_year"] = yr
        comp_units.append(cu)
      for cu in comp_units:
        est_km2 = float(cu.get("_est_km2") or 1.0)
        if cu.get("population") is not None and not cu.get("is_city_state") and est_km2 > 0:
          if (float(cu["population"]) / est_km2) > 24000.0:
            cu["population"] = max(1, int(round(24000.0 * est_km2)))
      disambiguate_names(comp_units)
    else:
      comp_grid = np.zeros((vsu.GRID_H, vsu.GRID_W), dtype=np.int32)
      comp_units = []
      next_cid = 1

      if 2 in level_rasters:
        g2, u2_list = level_rasters[2]
        u2_by_id = {int(u["id"]): u for u in u2_list}
        px_cnts2 = np.bincount(g2.ravel())
        remap2 = {}
        for oid, u in u2_by_id.items():
          cnt = int(px_cnts2[oid]) if oid < len(px_cnts2) else 0
          if cnt >= 4 or (u.get("is_island") and cnt >= 1):
            cu = dict(u)
            cu["id"] = next_cid
            remap2[oid] = next_cid
            comp_units.append(cu)
            next_cid += 1
        if remap2:
          lut2 = np.zeros(int(g2.max()) + 1, dtype=np.int32)
          for oid, nid in remap2.items():
            lut2[oid] = nid
          comp_grid = lut2[g2]

      if 1 in level_rasters:
        g1, u1_list = level_rasters[1]
        u1_orig_px = np.bincount(g1.ravel())
        need_mask = land_mask & (comp_grid == 0) & (g1 > 0)
        if np.any(need_mask):
          u1_by_id = {int(u["id"]): u for u in u1_list}
          px_cnts1 = np.bincount(g1[need_mask].ravel())
          remap1 = {}
          for oid, u in u1_by_id.items():
            cnt = int(px_cnts1[oid]) if oid < len(px_cnts1) else 0
            orig_cnt = int(u1_orig_px[oid]) if oid < len(u1_orig_px) else cnt
            if cnt >= 4 or (u.get("is_island") and cnt >= 1):
              cu = dict(u)
              cu["id"] = next_cid
              cu["_l1_frac"] = (cnt / float(orig_cnt)) if orig_cnt > cnt > 0 else 1.0
              if cu.get("population") is not None and orig_cnt > cnt > 0:
                cu["population"] = max(1, int(round(float(cu["population"]) * (cnt / float(orig_cnt)))))
              remap1[oid] = next_cid
              comp_units.append(cu)
              next_cid += 1
          if remap1:
            lut1 = np.zeros(int(g1.max()) + 1, dtype=np.int32)
            for oid, nid in remap1.items():
              lut1[oid] = nid
            fill_vals = lut1[g1]
            comp_grid[need_mask & (fill_vals > 0)] = fill_vals[need_mask & (fill_vals > 0)]

      # Fill enclosed interior pinhole gaps and absorb detached non-island inland exclaves
      if np.any(comp_grid > 0):
        comp_grid = vsu.fill_interior_land_holes(comp_grid, None, arg2_max_hole_px=35)
        comp_umap = {int(cu["id"]): cu for cu in comp_units}
        comp_grid = vsu.absorb_inland_exclaves(comp_grid, comp_umap, arg2_max_exclave_px=45)
        comp_grid = heal_raster_quantized_runs(comp_grid, comp_umap, arg2_max_run=18)

        # Absorb any <4px non-island units into nearest neighbour so no zero-holes reopen
        px_pre = np.bincount(comp_grid.ravel())
        small_ids = [
          int(cu["id"]) for cu in comp_units
          if int(cu["id"]) < len(px_pre) and 0 < int(px_pre[int(cu["id"])]) < 4 and not cu.get("is_island")
        ]
        if small_ids:
          drop_m = np.isin(comp_grid, small_ids)
          valid_m = (comp_grid > 0) & (~drop_m)
          if np.any(valid_m):
            _d, idx_n = distance_transform_edt(~valid_m, return_indices=True)
            comp_grid[drop_m] = comp_grid[idx_n[0][drop_m], idx_n[1][drop_m]]

      # Recompute exact pixel_count and pixel_area_km2 on composite grid
      disambiguate_names(comp_units)
      px_final = np.bincount(comp_grid.ravel())
      kept_comp = []
      keep_lut = np.zeros(next_cid, dtype=np.int32)
      new_id = 1
      lat_c = 90.0 - (np.arange(vsu.GRID_H) + 0.5) * (180.0 / vsu.GRID_H)
      px_km2_row = 85.48 * np.cos(np.radians(lat_c))
      fg_ys, fg_xs = np.where(comp_grid > 0)
      est_km2_arr = np.bincount(comp_grid[fg_ys, fg_xs], weights=px_km2_row[fg_ys], minlength=next_cid) if len(fg_ys) else np.zeros(next_cid, dtype=np.float64)
      for cu in comp_units:
        oid = int(cu["id"])
        cnt = int(px_final[oid]) if oid < len(px_final) else 0
        if cnt >= 4 or (cu.get("is_island") and cnt >= 1):
          est_km2 = float(est_km2_arr[oid]) if oid < len(est_km2_arr) and est_km2_arr[oid] > 0.0 else max(1.0, cnt * 55.0)
          cu["_est_km2"] = est_km2
          if cu.get("population") is not None and not cu.get("is_city_state") and est_km2 > 0:
            if (float(cu["population"]) / est_km2) > 24000.0:
              cu["population"] = max(1, int(round(24000.0 * est_km2)))
          cu["id"] = new_id
          cu["pixel_count"] = cnt
          keep_lut[oid] = new_id
          kept_comp.append(cu)
          new_id += 1
      comp_grid = keep_lut[comp_grid]
      comp_units = kept_comp
      last_comp_cache = {
        "comp_sig": comp_sig,
        "land_mask": land_mask.copy(),
        "comp_grid": comp_grid,
        "comp_units": [dict(u) for u in comp_units],
      }

    png_p = os.path.join(RASTERS_DIR, f"subadmin_id_{yr}.png")
    meta_p = os.path.join(RASTERS_DIR, f"subadmin_meta_{yr}.json")
    srcs_used = sorted({u.get("source", "") for u in comp_units if u.get("source")})
    varb.write_enriched_subadmin_meta(comp_grid, comp_units, png_p, meta_p, "MAGNETIC", yr, srcs_used)

    if yr in qa_years_req:
      render_qa_png(comp_grid, comp_units, yr, os.path.join(QA_DIR, f"qa_magnetic_{yr}.png"))

    if (yr_i + 1) % 20 == 0 or yr in (1900, 1950, 2000, 2024):
      n_e = sum(1 for u in comp_units if u.get("population") is not None)
      print(f"  [{yr_i+1}/{len(BUILD_YEARS)}] yr={yr}: comp={len(comp_units)} (enum={n_e}), L1={len(level_rasters.get(1, (None,[]))[1])}, L2={len(level_rasters.get(2, (None,[]))[1])}, L3={len(level_rasters.get(3, (None,[]))[1])}")

  vsu.write_skipped_years_json(os.path.dirname(RASTERS_DIR), "MAGNETIC", skipped_rows)
  varb.write_adm_attestation_and_enumerations("MAGNETIC", attestation_rows, enum_records)
  print("DONE building MAGNETIC ADM1/2/3 rasters, composite rasters, and ledgers.")


if __name__ == "__main__":
  import argparse
  ap = argparse.ArgumentParser()
  ap.add_argument("--resume-from", type=int, default=None)
  args = ap.parse_args()
  build_all(arg0_resume_from=args.resume_from)
