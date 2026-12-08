//Import modules
let crypto = require("node:crypto");
let path = require("node:path");
let lib = require(path.resolve(__dirname, "../region_extractor_lib.js"));

//Initialise constants
let GeosFramework = lib.GeosFramework;
let sc = lib.sc;

//Exported module
{
  let saray_geom_utils = {
    /**
     * Applies mitre-joined GEOS buffer (`joinStyle=2`) cleanly.
     * @alias saray_geom_utils.bufferMitre
     *
     * @param {Object|null} arg0_geom
     * @param {number} arg1_width
     * @returns {Promise<Object|null>}
     */
    async bufferMitre (arg0_geom, arg1_width) {
      if (!arg0_geom) return null;
      let { geos, helpers } = await GeosFramework.initGeos();
      let pg = 0;
      let pb = 0;
      try {
        pg = helpers.geojsonToGeosGeom(arg0_geom, geos);
        pb = geos.GEOSBufferWithStyle(pg, arg1_width, 8, 1, 2, 5.0);
        if (!pb || geos.GEOSisEmpty(pb)) return null;
        //Return statement
        return GeosFramework.extractPolygonalGeojson(helpers.geosGeomToGeojson(pb, geos));
      } catch (e) {
        return null;
      } finally {
        if (pb) geos.GEOSGeom_destroy(pb);
        if (pg) geos.GEOSGeom_destroy(pg);
      }
    },

    /**
     * Builds a gently sinuous polygon with no straight chord exceeding `arg2_max_seg` degrees.
     * @alias saray_geom_utils.curvedPoly
     *
     * @param {Array<Array<number>>} arg0_pts
     * @param {number} [arg1_amp=0.06]
     * @param {number} [arg2_max_seg=0.30]
     * @returns {Promise<Object|null>}
     */
    async curvedPoly (arg0_pts, arg1_amp, arg2_max_seg) {
      let amp = (arg1_amp !== undefined) ? arg1_amp : 0.06;
      let max_seg = (arg2_max_seg !== undefined) ? arg2_max_seg : 0.30;
      let pts = arg0_pts || [];
      if (pts.length < 3) return lib.repairGeom({ coordinates: [pts], type: "Polygon" });
      let ring = pts.slice();
      if (ring[0][0] !== ring[ring.length - 1][0] || ring[0][1] !== ring[ring.length - 1][1]) {
        ring.push([ring[0][0], ring[0][1]]);
      }
      let out = [];
      for (let i = 0; i < ring.length - 1; i++) {
        let x0 = ring[i][0];
        let y0 = ring[i][1];
        let x1 = ring[i + 1][0];
        let y1 = ring[i + 1][1];
        let dx = x1 - x0;
        let dy = y1 - y0;
        let dist = Math.hypot(dx, dy);
        out.push([x0, y0]);
        if (dist > max_seg && dist > 1e-6) {
          let steps = Math.max(2, Math.ceil(dist/Math.min(max_seg, 0.14)));
          let nx = -dy/dist;
          let ny = dx/dist;
          let n_waves = Math.max(1, Math.round(dist/0.52));
          let sign = (i % 2 === 0) ? 1.0 : -1.0;
          for (let s = 1; s < steps; s++) {
            let t = s/steps;
            let env = Math.sin(Math.PI*Math.min(1.0, Math.max(0.0, t)));
            let wob = amp*sign*(0.35*env + 0.65*Math.sin(n_waves*Math.PI*t));
            out.push([x0 + t*dx + wob*nx, y0 + t*dy + wob*ny]);
          }
        }
      }
      out.push([out[0][0], out[0][1]]);
      //Return statement
      return lib.repairGeom({ coordinates: [out], type: "Polygon" });
    },

    /**
     * Removes interior enclave holes such as Baykonur Cosmodrome from country domain.
     * @alias saray_geom_utils.fillInteriorHoles
     *
     * @param {Object|null} arg0_geom
     * @returns {Promise<Object|null>}
     */
    async fillInteriorHoles (arg0_geom) {
      let g = await sc.repairAndNormaliseGeom(arg0_geom);
      if (!g) return g;
      if (g.type === "Polygon") return { coordinates: [g.coordinates[0]], type: "Polygon" };
      if (g.type === "MultiPolygon") {
        let outers = g.coordinates.map(function (c) { return { coordinates: [c[0]], type: "Polygon" }; });
        return sc.repairAndNormaliseGeom(await lib.uGeoms(outers));
      }
      //Return statement
      return g;
    },

    /**
     * Computes planar shoelace area synchronously on a polygonal GeoJSON object.
     * @alias saray_geom_utils.geomAreaSync
     *
     * @param {Object|null} arg0_geom
     * @returns {number}
     */
    geomAreaSync (arg0_geom) {
      if (!arg0_geom || !arg0_geom.coordinates) return 0.0;
      let polyArea = function (rings) {
        if (!rings || rings.length === 0) return 0.0;
        let a = Math.abs(lib.ringSignedArea(rings[0]));
        for (let h = 1; h < rings.length; h++) a -= Math.abs(lib.ringSignedArea(rings[h]));
        return Math.max(0.0, a);
      };
      if (arg0_geom.type === "Polygon") return polyArea(arg0_geom.coordinates);
      if (arg0_geom.type === "MultiPolygon") {
        let tot = 0.0;
        for (let i = 0; i < arg0_geom.coordinates.length; i++) tot += polyArea(arg0_geom.coordinates[i]);
        return tot;
      }
      //Return statement
      return 0.0;
    },

    /**
     * Tests topological equality (`GEOSEquals`) between two geometries safely.
     * @alias saray_geom_utils.geomEquals
     *
     * @param {Object|null} arg0_a
     * @param {Object|null} arg1_b
     * @returns {Promise<boolean>}
     */
    async geomEquals (arg0_a, arg1_b) {
      if (!arg0_a || !arg1_b) return false;
      let { geos, helpers } = await GeosFramework.initGeos();
      let pa = 0;
      let pb = 0;
      try {
        pa = helpers.geojsonToGeosGeom(arg0_a, geos);
        pb = helpers.geojsonToGeosGeom(arg1_b, geos);
        //Return statement
        return geos.GEOSEquals(pa, pb) === 1;
      } catch (e) {
        return false;
      } finally {
        if (pb) geos.GEOSGeom_destroy(pb);
        if (pa) geos.GEOSGeom_destroy(pa);
      }
    },

    /**
     * Subdivides collinear long straight runs on pre-modern vectors into deterministic organic curves.
     * @alias saray_geom_utils.softenStraightChords
     *
     * @param {Object|null} arg0_geom
     * @param {number} [arg1_min_run_deg=0.40]
     * @param {number} [arg2_step_deg=0.14]
     * @param {number} [arg3_amp_deg=0.062]
     * @returns {Promise<Object|null>}
     */
    async softenStraightChords (arg0_geom, arg1_min_run_deg, arg2_step_deg, arg3_amp_deg) {
      let min_run = (arg1_min_run_deg !== undefined) ? arg1_min_run_deg : 0.40;
      let step_deg = (arg2_step_deg !== undefined) ? arg2_step_deg : 0.14;
      let amp_deg = (arg3_amp_deg !== undefined) ? arg3_amp_deg : 0.062;
      if (!arg0_geom) return arg0_geom;

      let segPerp = function (ax, ay, bx, by, px, py) {
        let dx = bx - ax;
        let dy = by - ay;
        let ln = Math.hypot(dx, dy);
        if (ln < 1e-12) return 0.0;
        return Math.abs((px - ax)*dy - (py - ay)*dx)/ln;
      };
      let ltPt = function (a, b) {
        if (a[0] !== b[0]) return a[0] < b[0];
        return a[1] < b[1];
      };
      let softenRing = function (raw_coords) {
        if (!raw_coords || raw_coords.length < 4) return raw_coords;
        let pts = raw_coords.slice(0, -1);
        if (pts.length < 3) return raw_coords;
        if (pts.length >= 4) {
          let best_rot = 0;
          let min_cos = 2.0;
          let np_len = pts.length;
          for (let idx_r = 0; idx_r < np_len; idx_r++) {
            let p_prev = pts[(idx_r - 1 + np_len)%np_len];
            let p_cur = pts[idx_r];
            let p_next = pts[(idx_r + 1)%np_len];
            let v1x = p_cur[0] - p_prev[0];
            let v1y = p_cur[1] - p_prev[1];
            let v2x = p_next[0] - p_cur[0];
            let v2y = p_next[1] - p_cur[1];
            let l1 = Math.hypot(v1x, v1y);
            let l2 = Math.hypot(v2x, v2y);
            if (l1 > 1e-9 && l2 > 1e-9) {
              let c_val = (v1x*v2x + v1y*v2y)/(l1*l2);
              if (c_val < min_cos) {
                min_cos = c_val;
                best_rot = idx_r;
              }
            }
          }
          if (best_rot > 0) pts = pts.slice(best_rot).concat(pts.slice(0, best_rot));
        }

        let merged = [pts[0]];
        let i = 0;
        let n = pts.length;
        while (i < n) {
          let ax = pts[i][0];
          let ay = pts[i][1];
          let j = i + 1;
          let best_j = j;
          while (j + 1 <= n) {
            let bx = pts[(j + 1)%n][0];
            let by = pts[(j + 1)%n][1];
            let ok = true;
            for (let m = i + 1; m <= j; m++) {
              let mp = pts[m%n];
              if (segPerp(ax, ay, bx, by, mp[0], mp[1]) > 0.038) {
                ok = false;
                break;
              }
            }
            if (!ok) break;
            best_j = j + 1;
            j += 1;
          }
          if (best_j > i + 1 && best_j < n && Math.hypot(pts[best_j][0] - ax, pts[best_j][1] - ay) >= min_run) {
            merged.push(pts[best_j]);
            i = best_j;
          } else {
            let nxt = (i + 1)%n;
            if (nxt !== 0) merged.push(pts[nxt]);
            i += 1;
          }
        }
        if (merged.length < 3) return raw_coords;

        let out_pts = [];
        let m_len = merged.length;
        for (let idx_s = 0; idx_s < m_len; idx_s++) {
          let p0 = merged[idx_s];
          let p1 = merged[(idx_s + 1)%m_len];
          out_pts.push(p0);
          let dx = p1[0] - p0[0];
          let dy = p1[1] - p0[1];
          let seg_len = Math.hypot(dx, dy);
          if (seg_len < min_run) continue;
          let p0_le = (ltPt(p0, p1) || (p0[0] === p1[0] && p0[1] === p1[1]));
          let ca = p0_le ? p0 : p1;
          let cb = p0_le ? p1 : p0;
          let cdx = cb[0] - ca[0];
          let cdy = cb[1] - ca[1];
          let clen = Math.hypot(cdx, cdy);
          let nx = -cdy/clen;
          let ny = cdx/clen;
          let tag = `${ca[0].toFixed(2)},${ca[1].toFixed(2)}->${cb[0].toFixed(2)},${cb[1].toFixed(2)}`;
          let h_bytes = crypto.createHash("md5").update(tag, "ascii").digest();
          let phase = (h_bytes[0]/255.0)*2.0*Math.PI;
          let sign_bias = ((h_bytes[1] & 1) === 0) ? 1.0 : -1.0;
          let k_freq = Math.max(1, Math.round(seg_len/0.75));
          let n_sub = Math.max(4, Math.ceil(seg_len/step_deg));
          let rev = !p0_le;
          for (let k = 1; k < n_sub; k++) {
            let t = k/n_sub;
            let t_can = rev ? (1.0 - t) : t;
            let env = Math.sin(Math.PI*t_can);
            let wave = sign_bias*0.70 + 0.55*Math.sin(2.0*Math.PI*k_freq*t_can + phase);
            let off = amp_deg*env*wave;
            out_pts.push([p0[0] + dx*t + nx*off, p0[1] + dy*t + ny*off]);
          }
        }
        out_pts.push([out_pts[0][0], out_pts[0][1]]);
        return out_pts;
      };

      let softenPoly = async function (poly) {
        let rings = poly.coordinates || [];
        if (rings.length === 0) return poly;
        let ext = softenRing(rings[0]);
        let holes = [];
        for (let h = 1; h < rings.length; h++) {
          let hr = softenRing(rings[h]);
          if (hr.length >= 4) holes.push(hr);
        }
        let cand = await sc.repairAndNormaliseGeom({ coordinates: [ext].concat(holes), type: "Polygon" });
        if (!cand || saray_geom_utils.geomAreaSync(cand) < saray_geom_utils.geomAreaSync(poly)*0.75) return poly;
        return cand;
      };

      let res = arg0_geom;
      if (arg0_geom.type === "Polygon") {
        res = await softenPoly(arg0_geom);
      } else if (arg0_geom.type === "MultiPolygon") {
        let parts = [];
        for (let i = 0; i < (arg0_geom.coordinates || []).length; i++) {
          let p = { coordinates: arg0_geom.coordinates[i], type: "Polygon" };
          let sp = await sc.repairAndNormaliseGeom(await softenPoly(p));
          if (sp) parts.push(sp);
        }
        res = parts.length > 0 ? (await lib.uGeoms(parts)) : arg0_geom;
      }
      let fixed = await sc.repairAndNormaliseGeom(res);
      //Return statement
      return fixed || arg0_geom;
    },

    /**
     * Drops detached MultiPolygon fragments smaller than `arg1_min_part_deg2`.
     * @alias saray_geom_utils.stripSlivers
     *
     * @param {Object|null} arg0_geom
     * @param {number} [arg1_min_part_deg2=0.20]
     * @returns {Promise<Object|null>}
     */
    async stripSlivers (arg0_geom, arg1_min_part_deg2) {
      let min_p = (arg1_min_part_deg2 !== undefined) ? arg1_min_part_deg2 : 0.20;
      let g = await sc.repairAndNormaliseGeom(arg0_geom);
      if (!g) return null;
      if (g.type === "Polygon") return (saray_geom_utils.geomAreaSync(g) >= min_p) ? g : null;
      if (g.type === "MultiPolygon") {
        let polys = (g.coordinates || []).map(function (c) { return { coordinates: c, type: "Polygon" }; });
        let kept = polys.filter(function (p) { return saray_geom_utils.geomAreaSync(p) >= min_p; });
        if (kept.length === 0) {
          if (polys.length === 0) return null;
          let biggest = polys.reduce(function (a, b) {
            return saray_geom_utils.geomAreaSync(b) > saray_geom_utils.geomAreaSync(a) ? b : a;
          });
          return (saray_geom_utils.geomAreaSync(biggest) >= 0.01) ? biggest : null;
        }
        return sc.repairAndNormaliseGeom(await lib.uGeoms(kept));
      }
      //Return statement
      return g;
    },

    /**
     * Computes Voronoi polygon cells for `arg0_points` clipped to `arg1_envelope_box`.
     * @alias saray_geom_utils.voronoiDiagram
     *
     * @param {Array<Array<number>>} arg0_points
     * @param {Object|null} arg1_envelope_box
     * @returns {Promise<Array<Object>>}
     */
    async voronoiDiagram (arg0_points, arg1_envelope_box) {
      if (!arg0_points || arg0_points.length === 0) return [];
      let { geos, helpers } = await GeosFramework.initGeos();
      let mp_ptr = 0;
      let env_ptr = 0;
      let vd_ptr = 0;
      try {
        mp_ptr = helpers.geojsonToGeosGeom({ coordinates: arg0_points, type: "MultiPoint" }, geos);
        env_ptr = arg1_envelope_box ? helpers.geojsonToGeosGeom(arg1_envelope_box, geos) : 0;
        vd_ptr = geos.GEOSVoronoiDiagram(mp_ptr, env_ptr, 0.0, 0);
        if (!vd_ptr || geos.GEOSisEmpty(vd_ptr)) return [];
        let gj = helpers.geosGeomToGeojson(vd_ptr, geos);
        if (!gj) return [];
        if (gj.type === "GeometryCollection") return gj.geometries || [];
        if (gj.type === "Polygon") return [gj];
        if (gj.type === "MultiPolygon") return gj.coordinates.map(function (c) { return { coordinates: c, type: "Polygon" }; });
        //Return statement
        return [];
      } catch (e) {
        return [];
      } finally {
        if (vd_ptr) geos.GEOSGeom_destroy(vd_ptr);
        if (env_ptr) geos.GEOSGeom_destroy(env_ptr);
        if (mp_ptr) geos.GEOSGeom_destroy(mp_ptr);
      }
    }
  };

  module.exports = saray_geom_utils;
}
