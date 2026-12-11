---
trigger: always_on
---

# `NO-GEOMETRIC-CLIPPING LAW` — Prohibition of Regular Geometric Shapes & Synthetic Spatial Heuristics

1. **NO-GEOMETRIC-CLIPPING LAW**: Never use regular geometric shapes, synthetic spatial heuristics, or any shape that does not align with contemporaneous historical, administrative, or biophysical reality for **clipping, culling, filtering, selection, enculturation, enrichment, backfill, thinning, decimation, spatial partitioning, population disaggregation, or any automated write/steering task**.
2. **Explicitly Prohibited Shapes & Heuristics (Write / Clip / Automated Tasks)**:
   - Axis-aligned or rotated rectangular `lat`/`lon` **bounding boxes / rectangles** (`[west, east, south, north]`, `lat_min <= lat <= lat_max && lon_min <= lon <= lon_max`, `shapely.geometry.box()`).
   - **Circles, discs, annuli, radial kernels, and radius cutoffs** (`hav_km <= R`, `haversine_km < R`, `dist_km <= R`, `Math.hypot(...) <= R`, `buffer(radius)`, annular density-clipping rings).
   - **Voronoi diagrams, Thiessen polygons, Delaunay/KDTree/EDT synthetic subdivisions, convex hulls, ellipses, and regular square/hex/gridded lattices**.
   - **Hand-drawn schematic polygons**, arbitrary geometric approximations, or modern administrative borders retrofitted onto historical eras.
3. **Required Historically Aligned Alternatives**: Always use contemporaneous historical/administrative vector polygons (`HGIS`, `OHM`, verified georeferenced historical atlas plates, or era-appropriate ISO-3/sub-administrative polygons), canonical natural coastlines/watermasks (`NE-10m`, `HydroLAKES`), and primary historical gazetteers / `city_metadata` / archival attestations.
4. **Sole Permitted Uses (Strictly READ-ONLY)**:
   - Read-only **camera viewports** for PNG screenshot exports and visual panels.
   - Read-only **diagnostic probes/audits** (anomaly detectors for seam cliffs, coordinate validation, or exact same-municipality duplicate inspection).
5. **Mechanical Enforcement**: Enforced by `.agents/hooks/no_geometric_clipping_guard.js` (`PreToolUse`, `write_file`/`edit_file`), `StadesterReconciler` (`reconciler_diff_engine.detectSyntheticGeometricClipping`), `generic_perm_guard.js`, and `SC-31`.
