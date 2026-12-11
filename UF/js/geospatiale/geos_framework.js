//Initialise functions
{
  let Flatbush = null;
  let loadFlatbush = function () {
    if (Flatbush) return Flatbush;
    let mod = (typeof require !== "undefined") ? require("flatbush") : null;
    Flatbush = (mod && mod.default) ? mod.default : mod;
    return Flatbush;
  };

/**
 * Leak-free `geos-wasm` + `flatbush` computational geometry and spatial index utilities.
 * Works both standalone via `require(...)` and attached to `global.GeosFramework`.
 */
class GeosFramework {
  static _init_promise = null;
  static _geos = null;
  static _helpers = null;

  /**
   * Lazily initialises the shared WASM GEOS runtime and helper functions.
   * @returns {Promise<{ geos: Object, helpers: Object }>}
   */
  static async initGeos () {
    if (GeosFramework._geos && GeosFramework._helpers)
      return { geos: GeosFramework._geos, helpers: GeosFramework._helpers };
    if (!GeosFramework._init_promise) {
      GeosFramework._init_promise = (async () => {
        let geos_mod = await import("geos-wasm");
        let helpers_mod = await import("geos-wasm/helpers");
        let geos_init = geos_mod.default || geos_mod;
        let geos = await geos_init();
        GeosFramework._geos = geos;
        GeosFramework._helpers = helpers_mod;
        return { geos: geos, helpers: helpers_mod };
      })();
    }
    //Return statement
    return GeosFramework._init_promise;
  }

  /**
   * Computes bounding box `[minX, minY, maxX, maxY]` of a GeoJSON geometry cleanly.
   * @param {Object} arg0_geojson
   * @returns {Array<number>|null}
   */
  static bounds (arg0_geojson) {
    let g = arg0_geojson;
    if (!g) return null;
    if (g.type === "Feature") g = g.geometry;
    let min_x = Infinity, min_y = Infinity, max_x = -Infinity, max_y = -Infinity;
    let visit = (arg0_coords) => {
      if (!Array.isArray(arg0_coords) || arg0_coords.length === 0) return;
      if (typeof arg0_coords[0] === "number") {
        let x = arg0_coords[0], y = arg0_coords[1];
        if (x < min_x) min_x = x;
        if (x > max_x) max_x = x;
        if (y < min_y) min_y = y;
        if (y > max_y) max_y = y;
        return;
      }
      for (let i = 0; i < arg0_coords.length; i++) visit(arg0_coords[i]);
    };
    if (g.type === "GeometryCollection" && Array.isArray(g.geometries)) {
      for (let i = 0; i < g.geometries.length; i++) {
        let b = GeosFramework.bounds(g.geometries[i]);
        if (b) {
          min_x = Math.min(min_x, b[0]); min_y = Math.min(min_y, b[1]);
          max_x = Math.max(max_x, b[2]); max_y = Math.max(max_y, b[3]);
        }
      }
    } else if (g.coordinates) visit(g.coordinates);
    if (!Number.isFinite(min_x)) return null;
    //Return statement
    return [min_x, min_y, max_x, max_y];
  }

  /**
   * Builds a Fast Flatbush R-tree spatial index over `[minX, minY, maxX, maxY]` boxes.
   * @param {Array<Array<number>>} arg0_bboxes
   * @returns {{ raw: Object, search: Function }}
   */
  static buildSpatialIndex (arg0_bboxes) {
    let boxes = arg0_bboxes || [];
    if (boxes.length === 0)
      return { raw: null, search: () => [] };
    let FlatbushCtor = loadFlatbush();
    let idx = new FlatbushCtor(boxes.length);
    for (let i = 0; i < boxes.length; i++) {
      let b = boxes[i];
      idx.add(b[0], b[1], b[2], b[3]);
    }
    idx.finish();
    //Return statement
    return {
      raw: idx,
      search: (arg0_minx, arg1_miny, arg2_maxx, arg3_maxy) => idx.search(arg0_minx, arg1_miny, arg2_maxx, arg3_maxy)
    };
  }

  /**
   * Extracts strictly polygonal (`Polygon` or `MultiPolygon`) geometry from a GeoJSON object.
   * @param {Object} arg0_geojson
   * @returns {Object|null}
   */
  static extractPolygonalGeojson (arg0_geojson) {
    let g = arg0_geojson;
    if (!g) return null;
    if (g.type === "Feature") g = g.geometry;
    if (!g) return null;
    if (g.type === "Polygon") {
      if (!g.coordinates || g.coordinates.length === 0 || g.coordinates[0].length < 4) return null;
      return { type: "Polygon", coordinates: g.coordinates };
    }
    if (g.type === "MultiPolygon") {
      let polys = (g.coordinates || []).filter((p) => Array.isArray(p) && p.length > 0 && p[0].length >= 4);
      if (polys.length === 0) return null;
      if (polys.length === 1) return { type: "Polygon", coordinates: polys[0] };
      return { type: "MultiPolygon", coordinates: polys };
    }
    if (g.type === "GeometryCollection" && Array.isArray(g.geometries)) {
      let polys = [];
      for (let i = 0; i < g.geometries.length; i++) {
        let sub = GeosFramework.extractPolygonalGeojson(g.geometries[i]);
        if (!sub) continue;
        if (sub.type === "Polygon") polys.push(sub.coordinates);
        else if (sub.type === "MultiPolygon") for (let j = 0; j < sub.coordinates.length; j++) polys.push(sub.coordinates[j]);
      }
      if (polys.length === 0) return null;
      if (polys.length === 1) return { type: "Polygon", coordinates: polys[0] };
      return { type: "MultiPolygon", coordinates: polys };
    }
    //Return statement
    return null;
  }

  /**
   * Repairs an arbitrary GeoJSON geometry via `GEOSMakeValid` (fallback `buffer(0)`) and keeps polygons only.
   * @param {Object} arg0_geojson
   * @returns {Promise<Object|null>}
   */
  static async repairPolygonal (arg0_geojson) {
    if (!arg0_geojson) return null;
    let { geos, helpers } = await GeosFramework.initGeos();
    let ptr = 0;
    let fixed_ptr = 0;
    try {
      ptr = helpers.geojsonToGeosGeom(arg0_geojson, geos);
      if (!ptr) return null;
      if (geos.GEOSisEmpty(ptr)) return null;
      if (geos.GEOSisValid(ptr)) {
        return GeosFramework.extractPolygonalGeojson(helpers.geosGeomToGeojson(ptr, geos));
      }
      fixed_ptr = geos.GEOSMakeValid(ptr);
      if (!fixed_ptr || geos.GEOSisEmpty(fixed_ptr)) {
        if (fixed_ptr) geos.GEOSGeom_destroy(fixed_ptr);
        fixed_ptr = geos.GEOSBuffer(ptr, 0.0, 8);
      }
      if (!fixed_ptr || geos.GEOSisEmpty(fixed_ptr)) return null;
      //Return statement
      return GeosFramework.extractPolygonalGeojson(helpers.geosGeomToGeojson(fixed_ptr, geos));
    } catch (e) {
      return null;
    } finally {
      if (fixed_ptr) geos.GEOSGeom_destroy(fixed_ptr);
      if (ptr) geos.GEOSGeom_destroy(ptr);
    }
  }

  /**
   * Unions an array of GeoJSON geometries using `GEOSUnaryUnion` (with pairwise fallback).
   * @param {Array<Object>} arg0_list
   * @returns {Promise<Object|null>}
   */
  static async unionGeoms (arg0_list) {
    let valid = [];
    for (let i = 0; i < (arg0_list || []).length; i++) {
      let rep = await GeosFramework.repairPolygonal(arg0_list[i]);
      if (rep) valid.push(rep);
    }
    if (valid.length === 0) return null;
    if (valid.length === 1) return valid[0];
    let { geos, helpers } = await GeosFramework.initGeos();
    let coll = 0;
    let res_ptr = 0;
    try {
      coll = helpers.geojsonToGeosGeom({ type: "GeometryCollection", geometries: valid }, geos);
      res_ptr = geos.GEOSUnaryUnion(coll);
      if (!res_ptr || geos.GEOSisEmpty(res_ptr)) return null;
      //Return statement
      return GeosFramework.extractPolygonalGeojson(helpers.geosGeomToGeojson(res_ptr, geos));
    } catch (e) {
      return null;
    } finally {
      if (res_ptr) geos.GEOSGeom_destroy(res_ptr);
      if (coll) geos.GEOSGeom_destroy(coll);
    }
  }

  /**
   * Computes geometric intersection (`a ∩ b`), returning polygonal GeoJSON or `null`.
   * @param {Object} arg0_a
   * @param {Object} arg1_b
   * @returns {Promise<Object|null>}
   */
  static async intersection (arg0_a, arg1_b) {
    if (!arg0_a || !arg1_b) return null;
    let { geos, helpers } = await GeosFramework.initGeos();
    let pa = 0, pb = 0, pr = 0;
    try {
      pa = helpers.geojsonToGeosGeom(arg0_a, geos);
      pb = helpers.geojsonToGeosGeom(arg1_b, geos);
      if (!pa || !pb) return null;
      pr = geos.GEOSIntersection(pa, pb);
      if (!pr || geos.GEOSisEmpty(pr)) return null;
      return GeosFramework.extractPolygonalGeojson(helpers.geosGeomToGeojson(pr, geos));
    } catch (e) {
      return null;
    } finally {
      if (pr) geos.GEOSGeom_destroy(pr);
      if (pb) geos.GEOSGeom_destroy(pb);
      if (pa) geos.GEOSGeom_destroy(pa);
    }
  }

  /**
   * Computes geometric difference (`a \ b`), returning polygonal GeoJSON or `null`.
   * @param {Object} arg0_a
   * @param {Object} arg1_b
   * @returns {Promise<Object|null>}
   */
  static async difference (arg0_a, arg1_b) {
    if (!arg0_a) return null;
    if (!arg1_b) return arg0_a;
    let { geos, helpers } = await GeosFramework.initGeos();
    let pa = 0, pb = 0, pr = 0;
    try {
      pa = helpers.geojsonToGeosGeom(arg0_a, geos);
      pb = helpers.geojsonToGeosGeom(arg1_b, geos);
      if (!pa) return null;
      if (!pb) return arg0_a;
      pr = geos.GEOSDifference(pa, pb);
      if (!pr || geos.GEOSisEmpty(pr)) return null;
      return GeosFramework.extractPolygonalGeojson(helpers.geosGeomToGeojson(pr, geos));
    } catch (e) {
      return arg0_a;
    } finally {
      if (pr) geos.GEOSGeom_destroy(pr);
      if (pb) geos.GEOSGeom_destroy(pb);
      if (pa) geos.GEOSGeom_destroy(pa);
    }
  }

  /**
   * Buffers a GeoJSON geometry by `arg1_dist` (`GEOSBuffer`).
   * @param {Object} arg0_g
   * @param {number} arg1_dist
   * @param {number} [arg2_quad_segs=8]
   * @returns {Promise<Object|null>}
   */
  static async buffer (arg0_g, arg1_dist, arg2_quad_segs) {
    if (!arg0_g) return null;
    let { geos, helpers } = await GeosFramework.initGeos();
    let pg = 0, pr = 0;
    let segs = (arg2_quad_segs !== undefined) ? arg2_quad_segs : 8;
    try {
      pg = helpers.geojsonToGeosGeom(arg0_g, geos);
      pr = geos.GEOSBuffer(pg, arg1_dist, segs);
      if (!pr || geos.GEOSisEmpty(pr)) return null;
      return helpers.geosGeomToGeojson(pr, geos);
    } finally {
      if (pr) geos.GEOSGeom_destroy(pr);
      if (pg) geos.GEOSGeom_destroy(pg);
    }
  }

  /**
   * Snaps geometry coordinates to `arg1_grid_size` (`GEOSGeom_setPrecision`).
   * @param {Object} arg0_g
   * @param {number} arg1_grid_size
   * @returns {Promise<Object|null>}
   */
  static async setPrecision (arg0_g, arg1_grid_size) {
    if (!arg0_g) return null;
    let { geos, helpers } = await GeosFramework.initGeos();
    let pg = 0, pr = 0;
    try {
      pg = helpers.geojsonToGeosGeom(arg0_g, geos);
      pr = geos.GEOSGeom_setPrecision(pg, arg1_grid_size, 0);
      if (!pr || geos.GEOSisEmpty(pr)) return null;
      return helpers.geosGeomToGeojson(pr, geos);
    } finally {
      if (pr) geos.GEOSGeom_destroy(pr);
      if (pg) geos.GEOSGeom_destroy(pg);
    }
  }

  /**
   * Computes planar area of a GeoJSON geometry (`GEOSArea`).
   * @param {Object} arg0_g
   * @returns {Promise<number>}
   */
  static async area (arg0_g) {
    if (!arg0_g) return 0.0;
    let { geos, helpers } = await GeosFramework.initGeos();
    let pg = 0, out_ptr = 0;
    try {
      pg = helpers.geojsonToGeosGeom(arg0_g, geos);
      out_ptr = geos.Module._malloc(8);
      let ok = geos.GEOSArea(pg, out_ptr);
      return ok ? geos.Module.getValue(out_ptr, "double") : 0.0;
    } finally {
      if (out_ptr) geos.Module._free(out_ptr);
      if (pg) geos.GEOSGeom_destroy(pg);
    }
  }

  /**
   * Computes Euclidean planar distance between two GeoJSON geometries (`GEOSDistance`).
   * @param {Object} arg0_a
   * @param {Object} arg1_b
   * @returns {Promise<number>}
   */
  static async distance (arg0_a, arg1_b) {
    if (!arg0_a || !arg1_b) return Infinity;
    let { geos, helpers } = await GeosFramework.initGeos();
    let pa = 0, pb = 0, out_ptr = 0;
    try {
      pa = helpers.geojsonToGeosGeom(arg0_a, geos);
      pb = helpers.geojsonToGeosGeom(arg1_b, geos);
      out_ptr = geos.Module._malloc(8);
      let ok = geos.GEOSDistance(pa, pb, out_ptr);
      return ok ? geos.Module.getValue(out_ptr, "double") : Infinity;
    } finally {
      if (out_ptr) geos.Module._free(out_ptr);
      if (pb) geos.GEOSGeom_destroy(pb);
      if (pa) geos.GEOSGeom_destroy(pa);
    }
  }

  /**
   * Returns `true` if `a` spatially intersects `b` (`GEOSIntersects`).
   * @param {Object} arg0_a
   * @param {Object} arg1_b
   * @returns {Promise<boolean>}
   */
  static async intersects (arg0_a, arg1_b) {
    if (!arg0_a || !arg1_b) return false;
    let { geos, helpers } = await GeosFramework.initGeos();
    let pa = 0, pb = 0;
    try {
      pa = helpers.geojsonToGeosGeom(arg0_a, geos);
      pb = helpers.geojsonToGeosGeom(arg1_b, geos);
      return geos.GEOSIntersects(pa, pb) === 1;
    } finally {
      if (pb) geos.GEOSGeom_destroy(pb);
      if (pa) geos.GEOSGeom_destroy(pa);
    }
  }

  /**
   * Returns `true` if `a` contains `b` (`GEOSContains`).
   * @param {Object} arg0_a
   * @param {Object} arg1_b
   * @returns {Promise<boolean>}
   */
  static async contains (arg0_a, arg1_b) {
    if (!arg0_a || !arg1_b) return false;
    let { geos, helpers } = await GeosFramework.initGeos();
    let pa = 0, pb = 0;
    try {
      pa = helpers.geojsonToGeosGeom(arg0_a, geos);
      pb = helpers.geojsonToGeosGeom(arg1_b, geos);
      return geos.GEOSContains(pa, pb) === 1;
    } finally {
      if (pb) geos.GEOSGeom_destroy(pb);
      if (pa) geos.GEOSGeom_destroy(pa);
    }
  }

  /**
   * Computes a guaranteed interior representative point `[x, y]` (`GEOSPointOnSurface`).
   * @param {Object} arg0_g
   * @returns {Promise<Array<number>|null>}
   */
  static async representativePoint (arg0_g) {
    if (!arg0_g) return null;
    let { geos, helpers } = await GeosFramework.initGeos();
    let pg = 0, pt = 0, px = 0, py = 0;
    try {
      pg = helpers.geojsonToGeosGeom(arg0_g, geos);
      pt = geos.GEOSPointOnSurface(pg);
      if (!pt || geos.GEOSisEmpty(pt)) return null;
      px = geos.Module._malloc(8);
      py = geos.Module._malloc(8);
      geos.GEOSGeomGetX(pt, px);
      geos.GEOSGeomGetY(pt, py);
      return [geos.Module.getValue(px, "double"), geos.Module.getValue(py, "double")];
    } finally {
      if (py) geos.Module._free(py);
      if (px) geos.Module._free(px);
      if (pt) geos.GEOSGeom_destroy(pt);
      if (pg) geos.GEOSGeom_destroy(pg);
    }
  }

  /**
   * Computes geometric centroid `[x, y]` (`GEOSGetCentroid`).
   * @param {Object} arg0_g
   * @returns {Promise<Array<number>|null>}
   */
  static async centroid (arg0_g) {
    if (!arg0_g) return null;
    let { geos, helpers } = await GeosFramework.initGeos();
    let pg = 0, pt = 0, px = 0, py = 0;
    try {
      pg = helpers.geojsonToGeosGeom(arg0_g, geos);
      pt = geos.GEOSGetCentroid(pg);
      if (!pt || geos.GEOSisEmpty(pt)) return null;
      px = geos.Module._malloc(8);
      py = geos.Module._malloc(8);
      geos.GEOSGeomGetX(pt, px);
      geos.GEOSGeomGetY(pt, py);
      return [geos.Module.getValue(px, "double"), geos.Module.getValue(py, "double")];
    } finally {
      if (py) geos.Module._free(py);
      if (px) geos.Module._free(px);
      if (pt) geos.GEOSGeom_destroy(pt);
      if (pg) geos.GEOSGeom_destroy(pg);
    }
  }

  /**
   * Simplifies geometry (`GEOSTopologyPreserveSimplify` when `preserve_topology !== false`).
   * @param {Object} arg0_g
   * @param {number} arg1_tol
   * @param {boolean} [arg2_preserve_topology=true]
   * @returns {Promise<Object|null>}
   */
  static async simplify (arg0_g, arg1_tol, arg2_preserve_topology) {
    if (!arg0_g) return null;
    let { geos, helpers } = await GeosFramework.initGeos();
    let pg = 0, pr = 0;
    let preserve = arg2_preserve_topology !== false;
    try {
      pg = helpers.geojsonToGeosGeom(arg0_g, geos);
      pr = preserve ? geos.GEOSTopologyPreserveSimplify(pg, arg1_tol) : geos.GEOSSimplify(pg, arg1_tol);
      if (!pr || geos.GEOSisEmpty(pr)) return null;
      return helpers.geosGeomToGeojson(pr, geos);
    } catch (e) {
      return arg0_g;
    } finally {
      if (pr) geos.GEOSGeom_destroy(pr);
      if (pg) geos.GEOSGeom_destroy(pg);
    }
  }

  /**
   * Creates a prepared GEOS geometry wrapper for fast repeated `intersects` and `covers` checks.
   * @param {Object} arg0_geojson
   * @returns {Promise<{ intersects: Function, covers: Function, destroy: Function }|null>}
   */
  static async createPrepared (arg0_geojson) {
    //Convert from parameters
    let g = arg0_geojson;

    if (!g) {
      //Return statement
      return null;
    }

    //Declare local instance variables.
    let { geos, helpers } = await GeosFramework.initGeos();
    let pg = 0;
    let prep = 0;

    try {
      pg = helpers.geojsonToGeosGeom(g, geos);
      if (!pg) {
        //Return statement
        return null;
      }
      prep = geos.GEOSPrepare(pg);
      if (!prep) {
        geos.GEOSGeom_destroy(pg);
        //Return statement
        return null;
      }
    } catch (e) {
      if (prep) geos.GEOSPreparedGeom_destroy(prep);
      if (pg) geos.GEOSGeom_destroy(pg);
      //Return statement
      return null;
    }

    let destroyed = false;

    //Return statement
    return {
      intersects: (arg0_other) => {
        if (destroyed || !arg0_other) return false;
        let pb = 0;
        try {
          pb = helpers.geojsonToGeosGeom(arg0_other, geos);
          return pb ? (geos.GEOSPreparedIntersects(prep, pb) === 1) : false;
        } catch (e) {
          return false;
        } finally {
          if (pb) geos.GEOSGeom_destroy(pb);
        }
      },
      covers: (arg0_other) => {
        if (destroyed || !arg0_other) return false;
        let pb = 0;
        try {
          pb = helpers.geojsonToGeosGeom(arg0_other, geos);
          return pb ? (geos.GEOSPreparedCovers(prep, pb) === 1) : false;
        } catch (e) {
          return false;
        } finally {
          if (pb) geos.GEOSGeom_destroy(pb);
        }
      },
      destroy: () => {
        if (destroyed) return;
        destroyed = true;
        if (prep) {
          geos.GEOSPreparedGeom_destroy(prep);
          prep = 0;
        }
        if (pg) {
          geos.GEOSGeom_destroy(pg);
          pg = 0;
        }
      }
    };
  }


  /**
   * Returns `true` if `a` covers `b` (`GEOSCovers`).
   * @param {Object} arg0_a
   * @param {Object} arg1_b
   * @returns {Promise<boolean>}
   */
  static async covers (arg0_a, arg1_b) {
    if (!arg0_a || !arg1_b) return false;
    let { geos, helpers } = await GeosFramework.initGeos();
    let pa = 0, pb = 0;
    try {
      pa = helpers.geojsonToGeosGeom(arg0_a, geos);
      pb = helpers.geojsonToGeosGeom(arg1_b, geos);
      return geos.GEOSCovers(pa, pb) === 1;
    } catch (e) {
      return false;
    } finally {
      if (pb) geos.GEOSGeom_destroy(pb);
      if (pa) geos.GEOSGeom_destroy(pa);
    }
  }

  /**
   * Computes symmetric difference `(a ^ b)` returning polygonal GeoJSON or `null`.
   * @param {Object} arg0_a
   * @param {Object} arg1_b
   * @returns {Promise<Object|null>}
   */
  static async symmetricDifference (arg0_a, arg1_b) {
    if (!arg0_a && !arg1_b) return null;
    if (!arg0_a) return GeosFramework.extractPolygonalGeojson(arg1_b);
    if (!arg1_b) return GeosFramework.extractPolygonalGeojson(arg0_a);
    let { geos, helpers } = await GeosFramework.initGeos();
    let pa = 0, pb = 0, pr = 0, va = 0, vb = 0;
    try {
      pa = helpers.geojsonToGeosGeom(arg0_a, geos);
      pb = helpers.geojsonToGeosGeom(arg1_b, geos);
      if (pa && pb) {
        try {
          pr = geos.GEOSSymDifference(pa, pb);
        } catch (e) {
          pr = 0;
        }
        if (!pr) {
          va = geos.GEOSMakeValid(pa);
          vb = geos.GEOSMakeValid(pb);
          if (va && vb) pr = geos.GEOSSymDifference(va, vb);
        }
      }
      if (!pr || geos.GEOSisEmpty(pr)) return null;
      return GeosFramework.extractPolygonalGeojson(helpers.geosGeomToGeojson(pr, geos));
    } catch (e) {
      return null;
    } finally {
      if (pr) geos.GEOSGeom_destroy(pr);
      if (vb) geos.GEOSGeom_destroy(vb);
      if (va) geos.GEOSGeom_destroy(va);
      if (pb) geos.GEOSGeom_destroy(pb);
      if (pa) geos.GEOSGeom_destroy(pa);
    }
  }

  /**
   * Tests coordinate-by-coordinate equality within `arg2_tol` (`GEOSEqualsExact`).
   * @param {Object} arg0_a
   * @param {Object} arg1_b
   * @param {number} [arg2_tol=1e-4]
   * @returns {Promise<boolean>}
   */
  static async equalsExact (arg0_a, arg1_b, arg2_tol) {
    if (!arg0_a || !arg1_b) return false;
    let tol = (arg2_tol !== undefined) ? arg2_tol : 1e-4;
    let { geos, helpers } = await GeosFramework.initGeos();
    let pa = 0, pb = 0;
    try {
      pa = helpers.geojsonToGeosGeom(arg0_a, geos);
      pb = helpers.geojsonToGeosGeom(arg1_b, geos);
      return geos.GEOSEqualsExact(pa, pb, tol) === 1;
    } catch (e) {
      return false;
    } finally {
      if (pb) geos.GEOSGeom_destroy(pb);
      if (pa) geos.GEOSGeom_destroy(pa);
    }
  }

  /**
   * Fast rectangular clipping (`GEOSClipByRect`), returning polygonal GeoJSON or `null`.
   * @param {Object} arg0_g
   * @param {number} arg1_minx
   * @param {number} arg2_miny
   * @param {number} arg3_maxx
   * @param {number} arg4_maxy
   * @returns {Promise<Object|null>}
   */
  static async clipByRect (arg0_g, arg1_minx, arg2_miny, arg3_maxx, arg4_maxy) {
    if (!arg0_g) return null;
    let { geos, helpers } = await GeosFramework.initGeos();
    let pg = 0, pr = 0;
    try {
      pg = helpers.geojsonToGeosGeom(arg0_g, geos);
      pr = geos.GEOSClipByRect(pg, arg1_minx, arg2_miny, arg3_maxx, arg4_maxy);
      if (!pr || geos.GEOSisEmpty(pr)) return null;
      return GeosFramework.extractPolygonalGeojson(helpers.geosGeomToGeojson(pr, geos));
    } catch (e) {
      return null;
    } finally {
      if (pr) geos.GEOSGeom_destroy(pr);
      if (pg) geos.GEOSGeom_destroy(pg);
    }
  }

  /**
   * Creates a CCW rectangular GeoJSON `Polygon` (`[minx, miny, maxx, maxy]`).
   * @param {number} arg0_minx
   * @param {number} arg1_miny
   * @param {number} arg2_maxx
   * @param {number} arg3_maxy
   * @returns {Object}
   */
  static makeBox (arg0_minx, arg1_miny, arg2_maxx, arg3_maxy) {
    return {
      coordinates: [[[arg0_minx, arg1_miny], [arg2_maxx, arg1_miny], [arg2_maxx, arg3_maxy], [arg0_minx, arg3_maxy], [arg0_minx, arg1_miny]]],
      type: "Polygon"
    };
  }

  /**
   * Enforces CCW exterior rings and CW interior hole rings on a Polygon/MultiPolygon GeoJSON.
   * @param {Object} arg0_geojson
   * @returns {Object|null}
   */
  static orientPolygonal (arg0_geojson) {
    if (!arg0_geojson || !arg0_geojson.coordinates) return null;
    let signedArea = (arg0_ring) => {
      let acc = 0.0;
      for (let i = 0; i < arg0_ring.length - 1; i++) {
        acc += arg0_ring[i][0]*arg0_ring[i + 1][1] - arg0_ring[i + 1][0]*arg0_ring[i][1];
      }
      return 0.5*acc;
    };
    let orientPoly = (arg0_rings) => {
      if (!Array.isArray(arg0_rings) || arg0_rings.length === 0) return null;
      let out = [];
      for (let i = 0; i < arg0_rings.length; i++) {
        let r = arg0_rings[i];
        if (!Array.isArray(r) || r.length < 4) continue;
        let sa = signedArea(r);
        let want_ccw = (i === 0);
        if ((want_ccw && sa < 0) || (!want_ccw && sa > 0)) r = r.slice().reverse();
        out.push(r);
      }
      return out.length > 0 ? out : null;
    };
    if (arg0_geojson.type === "Polygon") {
      let rings = orientPoly(arg0_geojson.coordinates);
      return rings ? { coordinates: rings, type: "Polygon" } : null;
    }
    if (arg0_geojson.type === "MultiPolygon") {
      let polys = [];
      for (let i = 0; i < arg0_geojson.coordinates.length; i++) {
        let rings = orientPoly(arg0_geojson.coordinates[i]);
        if (rings) polys.push(rings);
      }
      if (polys.length === 0) return null;
      return (polys.length === 1) ? { coordinates: polys[0], type: "Polygon" } : { coordinates: polys, type: "MultiPolygon" };
    }
    return arg0_geojson;
  }

  /**
   * Decodes an ISO WKB Buffer into a GeoJSON object (`GEOSGeomFromWKB_buf`).
   * @param {Buffer|Uint8Array} arg0_wkb_buf
   * @returns {Promise<Object|null>}
   */
  static async wkbToGeojson (arg0_wkb_buf) {
    if (!arg0_wkb_buf || arg0_wkb_buf.length === 0) return null;
    let { geos, helpers } = await GeosFramework.initGeos();
    let buf_ptr = 0, pg = 0;
    try {
      buf_ptr = geos.Module._malloc(arg0_wkb_buf.length);
      geos.Module.HEAPU8.set(arg0_wkb_buf, buf_ptr);
      pg = geos.GEOSGeomFromWKB_buf(buf_ptr, arg0_wkb_buf.length);
      if (!pg || geos.GEOSisEmpty(pg)) return null;
      return helpers.geosGeomToGeojson(pg, geos);
    } finally {
      if (pg) geos.GEOSGeom_destroy(pg);
      if (buf_ptr) geos.Module._free(buf_ptr);
    }
  }

  /**
   * Encodes a GeoJSON object into an ISO WKB Buffer (`GEOSGeomToWKB_buf`).
   * @param {Object} arg0_geojson
   * @returns {Promise<Buffer|null>}
   */
  static async geojsonToWkb (arg0_geojson) {
    if (!arg0_geojson) return null;
    let { geos, helpers } = await GeosFramework.initGeos();
    let pg = 0, sz_ptr = 0, wkb_ptr = 0;
    try {
      pg = helpers.geojsonToGeosGeom(arg0_geojson, geos);
      sz_ptr = geos.Module._malloc(4);
      wkb_ptr = geos.GEOSGeomToWKB_buf(pg, sz_ptr);
      if (!wkb_ptr) return null;
      let sz = geos.Module.getValue(sz_ptr, "i32");
      return Buffer.from(geos.Module.HEAPU8.subarray(wkb_ptr, wkb_ptr + sz));
    } finally {
      if (wkb_ptr) geos.GEOSFree(wkb_ptr);
      if (sz_ptr) geos.Module._free(sz_ptr);
      if (pg) geos.GEOSGeom_destroy(pg);
    }
  }
}

  if (typeof global !== "undefined") global.GeosFramework = GeosFramework;
  if (typeof module !== "undefined" && module.exports) module.exports = GeosFramework;
}
