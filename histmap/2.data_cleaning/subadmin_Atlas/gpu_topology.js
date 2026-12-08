//Import modules
let path = require("node:path");
let GeosFramework = require(path.resolve(__dirname, "../../../UF/js/geospatiale/geos_framework.js"));

//Initialise functions
{
  let extractOuterRingsWithBboxes = function (arg0_geom, arg1_ring_cache) {
    let geom = arg0_geom;
    if (!geom || !geom.coordinates) return [];
    let rings = [];
    if (geom.type === "Polygon") {
      if (geom.coordinates[0] && geom.coordinates[0].length >= 3) rings.push(geom.coordinates[0]);
    } else if (geom.type === "MultiPolygon") {
      for (let i = 0; i < geom.coordinates.length; i++) {
        let ext = geom.coordinates[i] && geom.coordinates[i][0];
        if (ext && ext.length >= 3) rings.push(ext);
      }
    }
    let out = [];
    for (let i = 0; i < rings.length; i++) {
      let r = rings[i];
      let minx = Infinity;
      let miny = Infinity;
      let maxx = -Infinity;
      let maxy = -Infinity;
      for (let k = 0; k < r.length; k++) {
        let x = r[k][0];
        let y = r[k][1];
        if (x < minx) minx = x;
        if (x > maxx) maxx = x;
        if (y < miny) miny = y;
        if (y > maxy) maxy = y;
      }
      out.push({ bbox: [minx, miny, maxx, maxy], ring: r });
    }
    return out;
  };

  let pointInRing = function (arg0_px, arg1_py, arg2_ring) {
    let inside = false;
    let n = arg2_ring.length;
    for (let i = 0, j = n - 1; i < n; j = i++) {
      let xi = arg2_ring[i][0];
      let yi = arg2_ring[i][1];
      let xj = arg2_ring[j][0];
      let yj = arg2_ring[j][1];
      if ((yi > arg1_py) !== (yj > arg1_py)) {
        let denom = Math.abs(yj - yi) < 1e-12 ? 1e-12 : (yj - yi);
        let x_int = xj + (arg1_py - yj)*(xi - xj)/denom;
        if (arg0_px < x_int) inside = !inside;
      }
    }
    return inside;
  };

  let topology_screen = {
    /**
     * Returns `[i -> [j...]]` cross-region higher-z overlapping bbox + time candidate pairs in `O(N log N)` via Flatbush.
     * @alias topology_screen.spatiotemporalCandidatePairs
     *
     * @param {Array<Array<number>>} arg0_bboxes
     * @param {Array<number>} arg1_tstarts
     * @param {Array<number>} arg2_tends
     * @param {Array<number>} arg3_adm_levels
     * @param {Array<number>} arg4_region_ids
     * @param {Array<number>} arg5_z_priorities
     *
     * @returns {Object} `{ candidates: Object, stats: Object }`
     */
    spatiotemporalCandidatePairs (arg0_bboxes, arg1_tstarts, arg2_tends, arg3_adm_levels, arg4_region_ids, arg5_z_priorities) {
      //Convert from parameters
      let adm_levels = arg3_adm_levels;
      let bboxes = arg0_bboxes || [];
      let region_ids = arg4_region_ids;
      let tends = arg2_tends;
      let tstarts = arg1_tstarts;
      let z_priorities = arg5_z_priorities;

      //Guard clauses
      let t_start = Date.now();
      let n = bboxes.length;
      if (n === 0) {
        //Return statement
        return {
          candidates: {},
          stats: { device: "flatbush-cpu", elapsed_sec: 0.0, entities_with_candidates: 0, pair_count: 0 }
        };
      }

      //Declare local instance variables
      let eps = 1e-5;
      let padded = new Array(n);
      for (let i = 0; i < n; i++) {
        let b = bboxes[i];
        padded[i] = [b[0] - eps, b[1] - eps, b[2] + eps, b[3] + eps];
      }
      let rtree = GeosFramework.buildSpatialIndex(padded);
      let candidates = {};
      let pair_count = 0;

      //Function body
      for (let i = 0; i < n; i++) {
        let b = padded[i];
        let hits = rtree.search(b[0], b[1], b[2], b[3]);
        let list = [];
        for (let k = 0; k < hits.length; k++) {
          let j = hits[k];
          if (adm_levels[i] !== adm_levels[j]) continue;
          if (region_ids[i] === region_ids[j]) continue;
          if (z_priorities[j] <= z_priorities[i]) continue;
          if (tends[i] <= tstarts[j] || tstarts[i] >= tends[j]) continue;
          list.push(j);
        }
        if (list.length > 0) {
          list.sort(function (a, b) { return a - b; });
          candidates[i] = list;
          pair_count += list.length;
        }
      }

      //Return statement
      return {
        candidates: candidates,
        stats: {
          device: "flatbush-cpu",
          elapsed_sec: Number(((Date.now() - t_start)/1000.0).toFixed(3)),
          entities_with_candidates: Object.keys(candidates).length,
          pair_count: pair_count
        }
      };
    },

    /**
     * Screens `(orig_idx, geom_a, geom_b)` polygons for exact disjointness vs potential overlap.
     * Uses outer-ring bbox filtering + exact edge orientation / Jordan Curve containment.
     * @alias topology_screen.screenPolygonPairs
     *
     * @param {Array<Array>} arg0_pairs - `[[orig_idx, geom_a, geom_b], ...]`
     *
     * @returns {Promise<Object>} `{ may_overlap: Set<number>, stats: Object }`
     */
    async screenPolygonPairs (arg0_pairs) {
      //Convert from parameters
      let pairs = arg0_pairs || [];
      let t0 = Date.now();

      //Guard clauses
      if (pairs.length === 0) {
        //Return statement
        return {
          may_overlap: new Set(),
          stats: { device: "cpu-js", elapsed_sec: 0.0, may_overlap: 0, pruned_disjoint: 0, screened: 0 }
        };
      }

      //Declare local instance variables
      let eps = 1e-4;
      let may_overlap = new Set();
      let pruned = 0;

      //Function body
      for (let pi = 0; pi < pairs.length; pi++) {
        let [orig_idx, ga, gb] = pairs[pi];
        let all_ra = extractOuterRingsWithBboxes(ga);
        let all_rb = extractOuterRingsWithBboxes(gb);
        if (all_ra.length === 0 || all_rb.length === 0) {
          may_overlap.add(orig_idx);
          continue;
        }
        let b_a = GeosFramework.bounds(ga);
        let b_b = GeosFramework.bounds(gb);
        if (!b_a || !b_b) {
          pruned++;
          continue;
        }

        let rings_a = all_ra.filter(function (o) {
          return o.bbox[0] - eps <= b_b[2] && o.bbox[2] + eps >= b_b[0] && o.bbox[1] - eps <= b_b[3] && o.bbox[3] + eps >= b_b[1];
        });
        let rings_b = all_rb.filter(function (o) {
          return o.bbox[0] - eps <= b_a[2] && o.bbox[2] + eps >= b_a[0] && o.bbox[1] - eps <= b_a[3] && o.bbox[3] + eps >= b_a[1];
        });
        if (rings_a.length === 0 || rings_b.length === 0) {
          pruned++;
          continue;
        }

        //Pairwise ring-bbox + segment intersection / PIP check
        let hit = false;
        let ccw = function (ax, ay, bx, by, cx, cy) {
          return (bx - ax)*(cy - ay) - (by - ay)*(cx - ax);
        };

        for (let ai = 0; ai < rings_a.length && !hit; ai++) {
          let ra = rings_a[ai];
          for (let bi = 0; bi < rings_b.length && !hit; bi++) {
            let rb = rings_b[bi];
            if (ra.bbox[0] - eps > rb.bbox[2] || ra.bbox[2] + eps < rb.bbox[0] ||
                ra.bbox[1] - eps > rb.bbox[3] || ra.bbox[3] + eps < rb.bbox[1]) continue;

            //Check point containment first
            if (pointInRing(ra.ring[0][0], ra.ring[0][1], rb.ring) || pointInRing(rb.ring[0][0], rb.ring[0][1], ra.ring)) {
              hit = true;
              break;
            }
            //Segment intersection screening with tol eps
            let n_sa = ra.ring.length - 1;
            let n_sb = rb.ring.length - 1;
            if (n_sa > 8000 && n_sb > 8000) {
              hit = await GeosFramework.intersects(ga, gb);
              break;
            }
            for (let i = 0; i < n_sa && !hit; i++) {
              let x1 = ra.ring[i][0]; let y1 = ra.ring[i][1];
              let x2 = ra.ring[i + 1][0]; let y2 = ra.ring[i + 1][1];
              let ax0 = Math.min(x1, x2) - eps; let ax1 = Math.max(x1, x2) + eps;
              let ay0 = Math.min(y1, y2) - eps; let ay1 = Math.max(y1, y2) + eps;
              for (let j = 0; j < n_sb; j++) {
                let x3 = rb.ring[j][0]; let y3 = rb.ring[j][1];
                let x4 = rb.ring[j + 1][0]; let y4 = rb.ring[j + 1][1];
                if (ax1 < Math.min(x3, x4) - eps || ax0 > Math.max(x3, x4) + eps ||
                    ay1 < Math.min(y3, y4) - eps || ay0 > Math.max(y3, y4) + eps) continue;
                let d1 = ccw(x3, y3, x4, y4, x1, y1);
                let d2 = ccw(x3, y3, x4, y4, x2, y2);
                let d3 = ccw(x1, y1, x2, y2, x3, y3);
                let d4 = ccw(x1, y1, x2, y2, x4, y4);
                if (d1*d2 <= 1e-8 && d3*d4 <= 1e-8) {
                  hit = true;
                  break;
                }
              }
            }
          }
        }
        if (hit) may_overlap.add(orig_idx);
        else pruned++;
      }

      //Return statement
      return {
        may_overlap: may_overlap,
        stats: {
          device: "cpu-js",
          elapsed_sec: Number(((Date.now() - t0)/1000.0).toFixed(3)),
          may_overlap: may_overlap.size,
          pruned_disjoint: pruned,
          screened: pairs.length
        }
      };
    },

    /**
     * Computes max intra-entity component centroid distance across MultiPolygon geometries.
     * @alias topology_screen.multipolygonJumpAudit
     *
     * @param {Array<Array>} arg0_geoms - `[[uid, name, is_island, geom], ...]`
     * @param {number} [arg1_min_part_area=0.02]
     *
     * @returns {Promise<Object>}
     */
    async multipolygonJumpAudit (arg0_geoms, arg1_min_part_area) {
      //Convert from parameters
      let geoms = arg0_geoms || [];
      let min_part_area = (arg1_min_part_area !== undefined) ? arg1_min_part_area : 0.02;
      let t0 = Date.now();
      let jumps = [];
      let checked = 0;

      //Function body
      for (let i = 0; i < geoms.length; i++) {
        let [uid, nm, is_isl, g] = geoms[i];
        if (!g || g.type !== "MultiPolygon" || !Array.isArray(g.coordinates)) continue;
        let cents = [];
        for (let pi = 0; pi < g.coordinates.length; pi++) {
          let part = { coordinates: g.coordinates[pi], type: "Polygon" };
          let a = await GeosFramework.area(part);
          if (a > min_part_area) {
            let c = await GeosFramework.centroid(part);
            if (c) cents.push(c);
          }
        }
        if (cents.length < 2) continue;
        checked++;
        let mx = 0.0;
        for (let a = 0; a < cents.length; a++) {
          for (let b = a + 1; b < cents.length; b++) {
            let d = Math.hypot(cents[a][0] - cents[b][0], cents[a][1] - cents[b][1]);
            if (d > mx) mx = d;
          }
        }
        if (mx > 3.5) {
          jumps.push({
            entity_uid: uid,
            is_island: Boolean(is_isl),
            max_part_deg: Number(mx.toFixed(2)),
            name: nm
          });
        }
      }

      //Return statement
      return {
        jumps: jumps,
        stats: {
          checked_multipolys: checked,
          device: "cpu-js",
          elapsed_sec: Number(((Date.now() - t0)/1000.0).toFixed(3))
        }
      };
    },

    /**
     * Runs self-test verifying `spatiotemporalCandidatePairs` and `screenPolygonPairs`.
     * @alias topology_screen.runSelfTest
     */
    async runSelfTest () {
      let assert = require("node:assert/strict");
      let bboxes = [[0, 0, 2, 2], [1, 1, 3, 3], [10, 10, 12, 12], [1, 1, 2, 2]];
      let t0s = [100, 150, 100, 200];
      let t1s = [200, 250, 200, 300];
      let adms = [1, 1, 1, 1];
      let regs = [0, 1, 1, 2];
      let zs = [5, 10, 10, 10];
      let { candidates } = this.spatiotemporalCandidatePairs(bboxes, t0s, t1s, adms, regs, zs);
      assert.deepEqual(candidates, { 0: [1] });

      let l_shape = {
        coordinates: [[[0, 0], [10, 0], [10, 2], [2, 2], [2, 10], [0, 10], [0, 0]]],
        type: "Polygon"
      };
      let disjoint_inside = {
        coordinates: [[[4, 4], [9, 4], [9, 9], [4, 9], [4, 4]]],
        type: "Polygon"
      };
      let crossing = {
        coordinates: [[[1, 1], [5, 1], [5, 5], [1, 5], [1, 1]]],
        type: "Polygon"
      };
      let tiny_inside = {
        coordinates: [[[0.2, 0.2], [1.5, 0.2], [1.5, 1.5], [0.2, 1.5], [0.2, 0.2]]],
        type: "Polygon"
      };
      let { may_overlap } = await this.screenPolygonPairs([
        [0, l_shape, disjoint_inside],
        [1, l_shape, crossing],
        [2, l_shape, tiny_inside]
      ]);
      assert.equal(may_overlap.has(0), false);
      assert.equal(may_overlap.has(1), true);
      assert.equal(may_overlap.has(2), true);
      console.log("[gpu_topology.js] PASS: self-test verified.");
    }
  };

  if (typeof global !== "undefined") global.topology_screen = topology_screen;
  if (typeof module !== "undefined" && module.exports) module.exports = topology_screen;
  if (require.main === module && process.argv.includes("--self-test")) {
    topology_screen.runSelfTest().catch(function (err) {
      console.error(err);
      process.exit(1);
    });
  }
}
