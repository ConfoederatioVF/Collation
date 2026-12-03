"""Build MANDALA sub-administrative HGIS rasters, metadata, skipped years, and QA visuals.

Covers all 219 canonical HYDE years (-10000..2026) for Mainland and Maritime
Southeast Asia (excluding West New Guinea). Pre-state eras (-10000..-300) are
cleanly skipped in ``subadmin_skipped_years.json`` with historical
justification; attested polities and colonial/national censuses (-200..2026) are
rasterised to 4320x2160 RGBA uint32 ID maps clipped strictly to
``mandala_domain_mask.png``.
"""

from __future__ import annotations

import argparse
import json
import os
import pickle
import sys
import time
from typing import Any

import numpy as np
import shapely
from scipy import ndimage

SCRIPT_DIR = os.path.dirname(os.path.abspath(__file__))
REGIONAL_DIR = os.path.abspath(os.path.join(SCRIPT_DIR, "..", "..", ".."))
SHARED_DIR = os.path.join(REGIONAL_DIR, "_shared")
SVEA_ROOT = os.path.abspath(os.path.join(REGIONAL_DIR, "..", "..", ".."))

if SHARED_DIR not in sys.path:
    sys.path.insert(0, SHARED_DIR)
if SCRIPT_DIR not in sys.path:
    sys.path.insert(0, SCRIPT_DIR)

import viscount_subadmin_utils as vsu
import mandala_subadmin_eras as mse

RASTER_W = 4320
RASTER_H = 2160
LON_MIN = -180.0
LAT_MAX = 90.0
PX_LON = 360.0 / RASTER_W
PX_LAT = 180.0 / RASTER_H

# Precomputed pixel-centre coordinate vectors (4320,) and (2160,)
PIXEL_LONS = LON_MIN + (np.arange(RASTER_W, dtype=np.float64) + 0.5) * PX_LON
PIXEL_LATS = LAT_MAX - (np.arange(RASTER_H, dtype=np.float64) + 0.5) * PX_LAT

# Geometry raster cache: key -> (r0, r1, c0, c1, hit_mask_bool)
GEOM_RASTER_CACHE: dict[tuple[Any, ...], tuple[int, int, int, int, np.ndarray]] = {}

QA_MILESTONE_YEARS = [
    -200, -100, 0, 100, 200, 300, 400, 500, 600, 700, 800, 900,
    1000, 1100, 1200, 1300, 1400, 1500, 1600, 1700,
    1710, 1720, 1730, 1740, 1750, 1760, 1770, 1780, 1790, 1800,
    1810, 1820, 1830, 1840, 1850, 1860, 1870, 1880, 1890, 1900,
    1910, 1920, 1930, 1940, 1950,
    1960, 1970, 1975, 1976, 1980, 1990, 1999, 2000, 2008, 2010,
    2014, 2020, 2022, 2025, 2026,
]


def _geom_cache_key(arg0_unit: dict[str, Any]) -> tuple[Any, ...]:
    """Build a deterministic cache key for a unit geometry."""
    geom = arg0_unit["geometry"]
    bounds = geom.bounds
    return (
        arg0_unit.get("code", ""),
        round(float(geom.area), 6),
        round(float(bounds[0]), 4),
        round(float(bounds[1]), 4),
        round(float(bounds[2]), 4),
        round(float(bounds[3]), 4),
    )


def _rasterise_single_geom_cached(
    arg0_unit: dict[str, Any],
    arg1_domain_mask: np.ndarray,
) -> tuple[int, int, int, int, np.ndarray] | None:
    """Rasterise one polygon geometry onto its tight pixel bbox, cached."""
    key = _geom_cache_key(arg0_unit)
    if key in GEOM_RASTER_CACHE:
        return GEOM_RASTER_CACHE[key]

    geom = arg0_unit["geometry"]
    if geom is None or geom.is_empty:
        return None

    minx, miny, maxx, maxy = geom.bounds
    c0 = max(0, int(np.floor((minx - LON_MIN) / PX_LON)) - 1)
    c1 = min(RASTER_W, int(np.ceil((maxx - LON_MIN) / PX_LON)) + 1)
    r0 = max(0, int(np.floor((LAT_MAX - maxy) / PX_LAT)) - 1)
    r1 = min(RASTER_H, int(np.ceil((LAT_MAX - miny) / PX_LAT)) + 1)
    if c1 <= c0 or r1 <= r0:
        return None

    sub_dom = arg1_domain_mask[r0:r1, c0:c1]
    if not np.any(sub_dom):
        return None

    # Evaluate contains_xy only on domain pixels inside bbox for speed & exactness
    dom_rows, dom_cols = np.nonzero(sub_dom)
    xs = PIXEL_LONS[c0 + dom_cols]
    ys = PIXEL_LATS[r0 + dom_rows]

    shapely.prepare(geom)
    inside = shapely.contains_xy(geom, xs, ys)
    if not np.any(inside):
        # Fallback for narrow coastal slivers / islands where centre misses slightly
        buf_geom = geom.buffer(PX_LON * 0.45)
        shapely.prepare(buf_geom)
        inside = shapely.contains_xy(buf_geom, xs, ys)
        if not np.any(inside):
            return None

    hit = np.zeros((r1 - r0, c1 - c0), dtype=bool)
    hit[dom_rows[inside], dom_cols[inside]] = True

    entry = (r0, r1, c0, c1, hit)
    GEOM_RASTER_CACHE[key] = entry
    return entry


def _repair_horizontal_scanlines(
    arg0_id_grid: np.ndarray,
    arg1_domain_mask: np.ndarray,
) -> np.ndarray:
    """Eliminate 1-pixel horizontal scanline drops caused by vertex-tie jitter."""
    out = arg0_id_grid.copy()
    h, w = out.shape
    rows, cols = np.nonzero((out == 0) & arg1_domain_mask)
    if len(rows) == 0:
        return out
    valid = (rows > 0) & (rows < h - 1)
    rows = rows[valid]
    cols = cols[valid]
    up = out[rows - 1, cols]
    dn = out[rows + 1, cols]
    same = (up > 0) & (up == dn)
    if np.any(same):
        out[rows[same], cols[same]] = up[same]
    return out


def _fill_enclosed_pinholes(arg0_id_grid: np.ndarray) -> np.ndarray:
    """Fill 1x1 interior id=0 pinholes whose 4 NSEW neighbours are all non-zero."""
    out = arg0_id_grid.copy()
    for _ in range(2):
        up = out[:-2, 1:-1]
        dn = out[2:, 1:-1]
        lf = out[1:-1, :-2]
        rt = out[1:-1, 2:]
        ctr = out[1:-1, 1:-1]
        pin = (ctr == 0) & (up > 0) & (dn > 0) & (lf > 0) & (rt > 0)
        if not np.any(pin):
            break
        rs, cs = np.nonzero(pin)
        for r, c in zip(rs, cs):
            nbrs = [int(up[r, c]), int(dn[r, c]), int(lf[r, c]), int(rt[r, c])]
            out[r + 1, c + 1] = max(set(nbrs), key=nbrs.count)
    return out


def _absorb_tiny_slivers(
    arg0_id_grid: np.ndarray,
    arg1_units: list[dict[str, Any]],
    arg2_min_px: int = 4,
) -> np.ndarray:
    """Absorb non-island, non-city-state slivers smaller than min_px into neighbours."""
    out = arg0_id_grid.copy()
    protected_ids = {
        int(u["id"])
        for u in arg1_units
        if u.get("is_island") or u.get("is_city_state")
    }
    counts = np.bincount(out.ravel())
    tiny_ids = [
        uid for uid in range(1, len(counts))
        if 0 < counts[uid] < arg2_min_px and uid not in protected_ids
    ]
    if not tiny_ids:
        return out

    tiny_set = set(tiny_ids)
    for uid in tiny_ids:
        rs, cs = np.nonzero(out == uid)
        if len(rs) == 0:
            continue
        neighbour_counts: dict[int, int] = {}
        for r, c in zip(rs, cs):
            for dr, dc in ((-1, 0), (1, 0), (0, -1), (0, 1)):
                nr, nc = r + dr, c + dc
                if 0 <= nr < RASTER_H and 0 <= nc < RASTER_W:
                    nid = int(out[nr, nc])
                    if nid > 0 and nid != uid and nid not in tiny_set:
                        neighbour_counts[nid] = neighbour_counts.get(nid, 0) + 1
        if neighbour_counts:
            best_nid = max(neighbour_counts, key=lambda k: neighbour_counts[k])
            out[rs, cs] = best_nid
        else:
            out[rs, cs] = 0
    return out


def _tier_rank(arg0_unit: dict[str, Any]) -> int:
    """Return compositing tier rank: plate_traced (2) > primary_hgis (1) > fallback (0)."""
    bsrc = str(arg0_unit.get("border_source") or "").strip().lower()
    if bsrc == "plate_traced":
        return 2
    if bsrc in ("primary_hgis", "attested_hgis", "ohm_hgis", "census_adm1"):
        return 1
    return 0


def rasterise_units_fast(
    arg0_units: list[dict[str, Any]],
    arg1_domain_mask: np.ndarray,
    arg2_year: int,
) -> np.ndarray:
    """Rasterise unit geometries into a cleaned 4320x2160 uint32 ID grid."""
    id_grid = np.zeros((RASTER_H, RASTER_W), dtype=np.uint32)

    # Strict tier precedence: fallback (0) -> primary_hgis (1) -> plate_traced (2),
    # and within each tier paint larger areas first so smaller enclaves/city-states
    # (e.g. Singapore, Jakarta, Manila, Brunei, Penang, Malacca) overwrite backdrops.
    ordered = sorted(
        arg0_units,
        key=lambda u: (
            _tier_rank(u),
            float(u.get("priority", 0.0)),
            -(float(u["geometry"].area) if u.get("geometry") is not None else 0.0),
        ),
    )

    uid_to_unit: dict[int, dict[str, Any]] = {}
    for u in ordered:
        uid = int(u["id"])
        uid_to_unit[uid] = u
        cached = _rasterise_single_geom_cached(u, arg1_domain_mask)
        if cached is None:
            continue
        r0, r1, c0, c1, hit = cached
        sub = id_grid[r0:r1, c0:c1]
        sub[hit] = uid

    id_grid = _repair_horizontal_scanlines(id_grid, arg1_domain_mask)
    id_grid = vsu.fill_interior_land_holes(
        id_grid,
        arg1_land_mask=arg1_domain_mask,
        arg2_max_hole_px=80,
    )
    id_grid = vsu.absorb_inland_exclaves(id_grid, uid_to_unit)
    id_grid[~arg1_domain_mask] = 0
    id_grid = _fill_enclosed_pinholes(id_grid)
    id_grid = vsu.absorb_inland_exclaves(id_grid, uid_to_unit)
    id_grid = _absorb_tiny_slivers(id_grid, arg0_units, arg2_min_px=4)
    return id_grid


def _build_skipped_rows(arg0_years: list[int]) -> list[dict[str, Any]]:
    """Generate skipped-year records for pre-state MANDALA (-10000..-300)."""
    rows = []
    for y in arg0_years:
        if y < -200:
            rows.append({
                "year": int(y),
                "attested_earliest_year": -200,
                "reason": (
                    "Pre-state prehistoric/early Iron Age Mainland and Maritime "
                    "Southeast Asia lacking contemporaneous sub-administrative borders; "
                    "earliest attested polities (Au Lac, Pyu, Thaton, Champa, Funan) begin c. -200."
                ),
            })
    return rows


def _collect_sources(arg0_units: list[dict[str, Any]]) -> list[str]:
    """Collect distinct sorted provenance source tags present in active units."""
    srcs = set()
    for u in arg0_units:
        if u.get("source"):
            srcs.add(str(u["source"]))
        if u.get("border_source"):
            srcs.add(str(u["border_source"]))
    return sorted(srcs)


def main() -> None:
    """Run full MANDALA sub-administrative HGIS build across all 219 HYDE years."""
    t0 = time.time()
    rasters_dir = os.path.join(SCRIPT_DIR, "rasters")
    qa_dir = os.path.join(SCRIPT_DIR, "qa_visuals")
    os.makedirs(rasters_dir, exist_ok=True)
    os.makedirs(qa_dir, exist_ok=True)

    print("[MANDALA HGIS] Loading domain mask & parsed geometry caches...")
    domain_mask = vsu.load_project_macro_domain_mask(SVEA_ROOT, "MANDALA")
    print(f"  Domain pixels: {int(domain_mask.sum()):,}")

    with open(os.path.join(SCRIPT_DIR, "parsed", "atlas_mandala_cache.pkl"), "rb") as fh:
        atlas = pickle.load(fh)
    with open(os.path.join(SCRIPT_DIR, "parsed", "ohm_geoms.pkl"), "rb") as fh:
        ohm = pickle.load(fh)
    with open(os.path.join(SCRIPT_DIR, "parsed", "vt1930_geoms.pkl"), "rb") as fh:
        vt = pickle.load(fh)
    with open(os.path.join(SCRIPT_DIR, "parsed", "modern_geoms.pkl"), "rb") as fh:
        geoms = pickle.load(fh)
    with open(os.path.join(SCRIPT_DIR, "enumerations", "mandala_enumerations.json"), "r", encoding="utf-8") as fh:
        enums = json.load(fh)

    macro = mse.build_country_macro_geoms(geoms)
    plates = mse.load_traced_plates(os.path.join(SCRIPT_DIR, "georef"))
    print(f"  Loaded {len(plates)} verified traced historical plates.")

    all_years = vsu.get_canonical_hyde_years()
    skipped_rows = _build_skipped_rows(all_years)
    vsu.write_skipped_years_json(SCRIPT_DIR, "MANDALA", skipped_rows)
    print(f"  Wrote {len(skipped_rows)} pre-state skipped years (-10000..-300).")

    parser = argparse.ArgumentParser()
    parser.add_argument("--start-year", type=int, default=-200)
    parser.add_argument("--end-year", type=int, default=2026)
    args = parser.parse_args()

    active_years = [y for y in all_years if args.start_year <= y <= args.end_year]
    qa_set = set(QA_MILESTONE_YEARS)

    for idx, yr in enumerate(active_years):
        if yr <= 1860:
            units = mse.build_premodern_year(yr, atlas, ohm, macro, vt, plates)
        elif yr <= 1940:
            units = mse.build_colonial_era_year(yr, geoms, macro, vt, enums, plates)
        else:
            units = mse.build_modern_era_year(yr, macro, enums)

        id_grid = rasterise_units_fast(units, domain_mask, yr)
        uncov_px = int(np.count_nonzero(domain_mask & (id_grid == 0)))

        # Strip shapely geometries before serialising metadata
        meta_units = []
        for u in units:
            rec = {
                "id": int(u["id"]),
                "code": u.get("code", ""),
                "name": u.get("name", ""),
                "population": u.get("population"),
                "source": u.get("source", ""),
                "source_year": u.get("source_year"),
                "border_source": u.get("border_source", "primary_hgis"),
                "is_island": bool(u.get("is_island", False)),
                "is_city_state": bool(u.get("is_city_state", False)),
            }
            if u.get("plate_source_id"):
                rec["plate_source_id"] = str(u["plate_source_id"])
            meta_units.append(rec)

        extra_meta: dict[str, Any] = {
            "era_regime": (
                "premodern_polity" if yr <= 1860
                else ("colonial_census" if yr <= 1940 else "national_census")
            ),
        }
        if yr <= 1860 and uncov_px > 80:
            extra_meta["has_unadministered_interior"] = True
            extra_meta["unadministered_interior_note"] = (
                "Pre-colonial upland Mainland Southeast Asia, interior Borneo/Sumatra, and "
                "eastern maritime archipelago outside direct state administration remain id=0."
            )

        png_path = os.path.join(rasters_dir, f"subadmin_id_{yr}.png")
        meta_path = os.path.join(rasters_dir, f"subadmin_meta_{yr}.json")
        meta_out = vsu.write_subadmin_raster_and_meta(
            id_grid,
            meta_units,
            png_path,
            meta_path,
            "MANDALA",
            yr,
            _collect_sources(meta_units),
            arg7_extra=extra_meta,
        )

        if yr in qa_set:
            qa_png = os.path.join(qa_dir, f"mandala_{yr}.png")
            vsu.render_subadmin_qa_visual(
                "MANDALA",
                yr,
                png_path,
                meta_path,
                qa_png,
            )

        if (idx + 1) % 15 == 0 or yr in (-200, 1000, 1870, 1930, 1960, 2000, 2026):
            n_u = len(meta_out["units"])
            n_enum = sum(1 for u in meta_out["units"] if u.get("population") is not None)
            tot_pop = sum(u["population"] for u in meta_out["units"] if u.get("population") is not None)
            print(
                f"  [{idx + 1:3d}/{len(active_years)}] yr={yr:5d} "
                f"units={n_u:3d} enum={n_enum:3d} pop={tot_pop:>12,.0f} "
                f"cache={len(GEOM_RASTER_CACHE)}"
            )

    print(f"[MANDALA HGIS] Done in {time.time() - t0:.1f}s.")


if __name__ == "__main__":
    main()
