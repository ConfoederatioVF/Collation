//Import modules
let { execFileSync } = require("node:child_process");
let fs = require("node:fs");
let JSON5 = require("json5");
let path = require("node:path");
let { PNG } = require("pngjs");
let GeosFramework = require(path.resolve(__dirname, "../../../../../UF/js/geospatiale/geos_framework.js"));

let {
  AHISTORICAL_FRONTIER_RE,
  ENCODING,
  GRID_H,
  GRID_W,
  SCHEMA_VERSION,
  viscount_subadmin_io
} = require(path.join(__dirname, "viscount_subadmin_io.js"));

//Initialise functions
{
  let viscount_subadmin_utils = {
    /**
     * Absorbs unattested inland detached unit fragments (`<= arg2_max_exclave_px`) into highest-contact neighbours.
     * @alias viscount_subadmin_utils.absorbInlandExclaves
     *
     * @param {Int32Array} arg0_id_grid
     * @param {Object} [arg1_uid_to_unit]
     * @param {number} [arg2_max_exclave_px=35]
     * @param {number} [arg3_land_ratio=0.70]
     *
     * @returns {Int32Array}
     */
    absorbInlandExclaves (arg0_id_grid, arg1_uid_to_unit, arg2_max_exclave_px, arg3_land_ratio) {
      //Convert from parameters
      let id_grid = arg0_id_grid;
      let land_ratio = (arg3_land_ratio !== undefined) ? Number(arg3_land_ratio) : 0.70;
      let max_exclave_px = (arg2_max_exclave_px !== undefined) ? Number(arg2_max_exclave_px) : 35;
      let uid_meta = (arg1_uid_to_unit && typeof arg1_uid_to_unit === "object") ? arg1_uid_to_unit : {};

      //Declare local instance variables
      let c0 = GRID_W;
      let c1 = -1;
      let r0 = GRID_H;
      let r1 = -1;
      let uid_set = new Set();

      //Function body
      for (let r = 0; r < GRID_H; r++) {
        let row_off = r*GRID_W;
        for (let c = 0; c < GRID_W; c++) {
          let u = id_grid[row_off + c];
          if (u > 0) {
            uid_set.add(u);
            if (r < r0) r0 = r;
            if (r > r1) r1 = r;
            if (c < c0) c0 = c;
            if (c > c1) c1 = c;
          }
        }
      }
      if (uid_set.size === 0) {
        //Return statement
        return id_grid;
      }

      r0 = Math.max(0, r0 - 1);
      r1 = Math.min(GRID_H, r1 + 2);
      c0 = Math.max(0, c0 - 1);
      c1 = Math.min(GRID_W, c1 + 2);
      let sw = c1 - c0;
      let sh = r1 - r0;
      let visited = new Uint8Array(sh*sw);
      let q = new Int32Array(sh*sw);

      for (let uid of uid_set) {
        let u = uid_meta[uid] || uid_meta[String(uid)] || {};
        if (u.is_attested_exclave || u.is_island) continue;

        visited.fill(0);
        let comps = [];
        for (let sr = 0; sr < sh; sr++) {
          for (let sc = 0; sc < sw; sc++) {
            let si = sr*sw + sc;
            if (visited[si]) continue;
            if (id_grid[(r0 + sr)*GRID_W + (c0 + sc)] !== uid) continue;
            visited[si] = 1;
            let head = 0;
            let tail = 0;
            q[tail++] = si;
            while (head < tail) {
              let cur = q[head++];
              let cr = Math.floor(cur/sw);
              let cc = cur%sw;
              let dirs = [[-1, 0], [1, 0], [0, -1], [0, 1]];
              for (let d = 0; d < 4; d++) {
                let nr = cr + dirs[d][0];
                let nc = cc + dirs[d][1];
                if (nr >= 0 && nr < sh && nc >= 0 && nc < sw) {
                  let ni = nr*sw + nc;
                  if (!visited[ni] && id_grid[(r0 + nr)*GRID_W + (c0 + nc)] === uid) {
                    visited[ni] = 1;
                    q[tail++] = ni;
                  }
                }
              }
            }
            comps.push(Array.from(q.slice(0, tail)));
          }
        }
        if (comps.length <= 1) continue;
        let main_idx = 0;
        for (let i = 1; i < comps.length; i++) {
          if (comps[i].length > comps[main_idx].length) main_idx = i;
        }
        for (let i = 0; i < comps.length; i++) {
          if (i === main_idx || comps[i].length > max_exclave_px) continue;
          let pts = comps[i];
          let comp_set = new Set(pts);
          let nbr_counts = new Map();
          let nbr_zero = 0;
          let nbr_other = 0;

          for (let k = 0; k < pts.length; k++) {
            let cr = Math.floor(pts[k]/sw);
            let cc = pts[k]%sw;
            let dirs = [[-1, 0], [1, 0], [0, -1], [0, 1]];
            for (let d = 0; d < 4; d++) {
              let nr = cr + dirs[d][0];
              let nc = cc + dirs[d][1];
              if (nr < 0 || nr >= sh || nc < 0 || nc >= sw) continue;
              let ni = nr*sw + nc;
              if (comp_set.has(ni)) continue;
              let nid = id_grid[(r0 + nr)*GRID_W + (c0 + nc)];
              if (nid === 0) nbr_zero++;
              else if (nid !== uid) {
                nbr_other++;
                nbr_counts.set(nid, (nbr_counts.get(nid) || 0) + 1);
              }
            }
          }
          let tot_b = nbr_other + nbr_zero;
          if (tot_b > 0 && (nbr_other/tot_b) >= land_ratio && nbr_counts.size > 0) {
            let best_nbr = 0;
            let best_cnt = -1;
            for (let [nid, cnt] of nbr_counts.entries()) {
              if (cnt > best_cnt) {
                best_cnt = cnt;
                best_nbr = nid;
              }
            }
            for (let k = 0; k < pts.length; k++) {
              let cr = Math.floor(pts[k]/sw);
              let cc = pts[k]%sw;
              id_grid[(r0 + cr)*GRID_W + (c0 + cc)] = best_nbr;
            }
          }
        }
      }

      //Return statement
      return id_grid;
    },

    /**
     * Heals 1-px orthogonal corner-bleed teeth along boundaries of units marked `is_survey_border`.
     * @alias viscount_subadmin_utils.cleanSurveyEdgeTeeth
     *
     * @param {Int32Array} arg0_id_grid
     * @param {Object} arg1_uid_to_unit
     *
     * @returns {Int32Array}
     */
    cleanSurveyEdgeTeeth (arg0_id_grid, arg1_uid_to_unit) {
      //Convert from parameters
      let id_grid = arg0_id_grid;
      let uid_to_unit = arg1_uid_to_unit || {};

      //Declare local instance variables
      let survey_uids = new Set();
      let keys = Object.keys(uid_to_unit);
      for (let i = 0; i < keys.length; i++) {
        let u = uid_to_unit[keys[i]];
        if (u && (u.is_survey_border || u.is_historically_straight_parallel)) {
          survey_uids.add(parseInt(keys[i], 10));
        }
      }
      if (survey_uids.size === 0) return id_grid;

      let r0 = GRID_H;
      let r1 = -1;
      let c0 = GRID_W;
      let c1 = -1;
      for (let r = 0; r < GRID_H; r++) {
        let off = r*GRID_W;
        for (let c = 0; c < GRID_W; c++) {
          if (id_grid[off + c] > 0) {
            if (r < r0) r0 = r;
            if (r > r1) r1 = r;
            if (c < c0) c0 = c;
            if (c > c1) c1 = c;
          }
        }
      }
      if (r1 < r0) return id_grid;

      r0 = Math.max(1, r0);
      r1 = Math.min(GRID_H - 2, r1);
      c0 = Math.max(1, c0);
      c1 = Math.min(GRID_W - 2, c1);

      //Function body
      for (let pass = 0; pass < 2; pass++) {
        let changed = false;
        let v_fixes = [];
        let h_fixes = [];
        for (let r = r0; r <= r1; r++) {
          let off = r*GRID_W;
          for (let c = c0; c <= c1; c++) {
            let ctr = id_grid[off + c];
            if (ctr <= 0) continue;
            let up = id_grid[off - GRID_W + c];
            let dn = id_grid[off + GRID_W + c];
            let lt = id_grid[off + c - 1];
            let rt = id_grid[off + c + 1];
            if (up > 0 && up === dn && up !== ctr) {
              if ((survey_uids.has(ctr) || survey_uids.has(up)) && (lt === up || rt === up)) {
                v_fixes.push([off + c, up]);
              }
            } else if (lt > 0 && lt === rt && lt !== ctr) {
              if ((survey_uids.has(ctr) || survey_uids.has(lt)) && (up === lt || dn === lt)) {
                h_fixes.push([off + c, lt]);
              }
            }
          }
        }
        for (let i = 0; i < v_fixes.length; i++) {
          id_grid[v_fixes[i][0]] = v_fixes[i][1];
          changed = true;
        }
        for (let i = 0; i < h_fixes.length; i++) {
          id_grid[h_fixes[i][0]] = h_fixes[i][1];
          changed = true;
        }
        if (!changed) break;
      }

      //Return statement
      return id_grid;
    },

    /**
     * Queries OpenHistoricalMap Overpass API with local disk caching.
     * @alias viscount_subadmin_utils.fetchOhmOverpassCached
     *
     * @param {string} arg0_bbox_swne
     * @param {number} arg1_year
     * @param {string} arg2_cache_json
     * @param {string} [arg3_admin_level="4|5|6"]
     *
     * @returns {Promise<Object>}
     */
    async fetchOhmOverpassCached (arg0_bbox_swne, arg1_year, arg2_cache_json, arg3_admin_level) {
      //Convert from parameters
      let admin_level = arg3_admin_level || "4|5|6";
      let bbox_swne = arg0_bbox_swne;
      let cache_json = arg2_cache_json;
      let yr = parseInt(arg1_year, 10);

      //Guard clauses
      if (fs.existsSync(cache_json)) {
        //Return statement
        return JSON.parse(fs.readFileSync(cache_json, "utf8"));
      }

      //Declare local instance variables
      let iso_date = (yr >= 1) ? `${String(yr).padStart(4, "0")}-01-01T00:00:00Z` : `${yr}-01-01T00:00:00Z`;
      let q = `[out:json][timeout:90][date:"${iso_date}"];(relation["boundary"="administrative"]["admin_level"~"^(${admin_level})$"](${bbox_swne}););out body;>;out skel qt;`;
      let url = "https://overpass-api.openhistoricalmap.org/api/interpreter";

      //Function body
      let resp = await fetch(url, {
        body: `data=${encodeURIComponent(q)}`,
        headers: { "Content-Type": "application/x-www-form-urlencoded", "User-Agent": "SVEA-Viscount-HGIS/1.0" },
        method: "POST"
      });
      if (!resp.ok) throw new Error(`Overpass HTTP ${resp.status}`);
      let data = await resp.json();
      fs.mkdirSync(path.dirname(cache_json), { recursive: true });
      fs.writeFileSync(cache_json, JSON.stringify(data), "utf8");

      //Return statement
      return data;
    },

    /**
     * Fills enclosed zero-ID interior land pinholes/slivers (`<= arg2_max_hole_px`) using nearest valid neighbour.
     * @alias viscount_subadmin_utils.fillInteriorLandHoles
     *
     * @param {Int32Array} arg0_id_grid
     * @param {Uint8Array|null} [arg1_land_mask]
     * @param {number} [arg2_max_hole_px=80]
     *
     * @returns {Int32Array}
     */
    fillInteriorLandHoles (arg0_id_grid, arg1_land_mask, arg2_max_hole_px) {
      //Convert from parameters
      let id_grid = arg0_id_grid;
      let land_mask = arg1_land_mask || null;
      let max_hole_px = (arg2_max_hole_px !== undefined) ? Number(arg2_max_hole_px) : 80;

      //Declare local instance variables
      let r0 = GRID_H;
      let r1 = -1;
      let c0 = GRID_W;
      let c1 = -1;

      //Function body
      for (let r = 0; r < GRID_H; r++) {
        let off = r*GRID_W;
        for (let c = 0; c < GRID_W; c++) {
          if (id_grid[off + c] > 0) {
            if (r < r0) r0 = r;
            if (r > r1) r1 = r;
            if (c < c0) c0 = c;
            if (c > c1) c1 = c;
          }
        }
      }
      if (r1 < r0) return id_grid;

      //Pad bbox by 1px with guaranteed background border so flood fill finds true interior holes
      r0 = Math.max(0, r0 - 1);
      r1 = Math.min(GRID_H - 1, r1 + 1);
      c0 = Math.max(0, c0 - 1);
      c1 = Math.min(GRID_W - 1, c1 + 1);
      let sw = c1 - c0 + 1;
      let sh = r1 - r0 + 1;
      let ext_bg = new Uint8Array(sh*sw);
      let q = new Int32Array(sh*sw);
      let head = 0;
      let tail = 0;

      //Seed border pixels of padded box (any outside foreground or image edge)
      for (let sr = 0; sr < sh; sr++) {
        for (let sc = 0; sc < sw; sc++) {
          if (sr !== 0 && sr !== sh - 1 && sc !== 0 && sc !== sw - 1) continue;
          let si = sr*sw + sc;
          if (id_grid[(r0 + sr)*GRID_W + (c0 + sc)] === 0 && !ext_bg[si]) {
            ext_bg[si] = 1;
            q[tail++] = si;
          }
        }
      }
      while (head < tail) {
        let cur = q[head++];
        let cr = Math.floor(cur/sw);
        let cc = cur%sw;
        let dirs = [[-1, 0], [1, 0], [0, -1], [0, 1]];
        for (let d = 0; d < 4; d++) {
          let nr = cr + dirs[d][0];
          let nc = cc + dirs[d][1];
          if (nr >= 0 && nr < sh && nc >= 0 && nc < sw) {
            let ni = nr*sw + nc;
            if (!ext_bg[ni] && id_grid[(r0 + nr)*GRID_W + (c0 + nc)] === 0) {
              ext_bg[ni] = 1;
              q[tail++] = ni;
            }
          }
        }
      }

      //Collect enclosed 4-connected zero components matching scipy ndimage.label default
      let seen_enc = new Uint8Array(sh*sw);
      for (let sr = 1; sr < sh - 1; sr++) {
        for (let sc = 1; sc < sw - 1; sc++) {
          let si = sr*sw + sc;
          if (seen_enc[si] || ext_bg[si]) continue;
          let gi = (r0 + sr)*GRID_W + (c0 + sc);
          if (id_grid[gi] > 0) continue;
          if (land_mask && !land_mask[gi]) continue;

          seen_enc[si] = 1;
          let h = 0;
          let t = 0;
          q[t++] = si;
          while (h < t) {
            let cur = q[h++];
            let cr = Math.floor(cur/sw);
            let cc = cur%sw;
            let dirs = [[-1, 0], [1, 0], [0, -1], [0, 1]];
            for (let d = 0; d < 4; d++) {
              let nr = cr + dirs[d][0];
              let nc = cc + dirs[d][1];
              if (nr >= 0 && nr < sh && nc >= 0 && nc < sw) {
                let ni = nr*sw + nc;
                let ngi = (r0 + nr)*GRID_W + (c0 + nc);
                if (!seen_enc[ni] && !ext_bg[ni] && id_grid[ngi] === 0 && (!land_mask || land_mask[ngi])) {
                  seen_enc[ni] = 1;
                  q[t++] = ni;
                }
              }
            }
          }
          if (t > max_hole_px) continue;

          //Assign each pixel in small hole to nearest Euclidean foreground pixel
          for (let k = 0; k < t; k++) {
            let cur = q[k];
            let hr = r0 + Math.floor(cur/sw);
            let hc_col = c0 + (cur%sw);
            let best_uid = 0;
            let best_d2 = Infinity;
            for (let rad = 1; rad <= 16 && best_uid === 0; rad++) {
              let rr0 = Math.max(0, hr - rad);
              let rr1 = Math.min(GRID_H - 1, hr + rad);
              let cc0 = Math.max(0, hc_col - rad);
              let cc1 = Math.min(GRID_W - 1, hc_col + rad);
              for (let rr = rr0; rr <= rr1; rr++) {
                let dr2 = (rr - hr)*(rr - hr);
                for (let cc = cc0; cc <= cc1; cc++) {
                  let u = id_grid[rr*GRID_W + cc];
                  if (u > 0) {
                    let d2 = dr2 + (cc - hc_col)*(cc - hc_col);
                    if (d2 < best_d2) {
                      best_d2 = d2;
                      best_uid = u;
                    }
                  }
                }
              }
            }
            if (best_uid > 0) id_grid[hr*GRID_W + hc_col] = best_uid;
          }
        }
      }

      //Return statement
      return id_grid;
    },

    /**
     * Returns all `219` canonical NWM/Hollinger years (`-10000..1700` 100y, `1710..1950` 10y, `1951..2026` 1y).
     * @alias viscount_subadmin_utils.getCanonicalHydeYears
     *
     * @returns {Array<number>}
     */
    getCanonicalHydeYears () {
      //Return statement
      return viscount_subadmin_io.getCanonicalHydeYears();
    },

    /**
     * Returns `true` iff unit is an unadministered frontier placeholder.
     * @alias viscount_subadmin_utils.isAhistoricalFrontierUnit
     */
    isAhistoricalFrontierUnit (arg0_unit) {
      //Return statement
      return viscount_subadmin_io.isAhistoricalFrontierUnit(arg0_unit);
    },

    /**
     * Loads coastal-complete outer polity border-pool partitions (`atlas_defacto`).
     * @alias viscount_subadmin_utils.loadAtlasBorderPool
     */
    loadAtlasBorderPool (arg0_svea_root, arg1_pool_name) {
      //Return statement
      return viscount_subadmin_io.loadAtlasBorderPool(arg0_svea_root, arg1_pool_name);
    },

    /**
     * Builds a boolean `Uint8Array` `2160x4320` land mask from Hollinger `land_area_2026.png` (`> 0`).
     * @alias viscount_subadmin_utils.loadDomainLandMask
     */
    async loadDomainLandMask (arg0_svea_root, arg1_macro_mask_path) {
      //Return statement
      return viscount_subadmin_io.loadDomainLandMask(
        arg0_svea_root,
        arg1_macro_mask_path,
        this.rasterisePolygonalIntoMask.bind(this)
      );
    },

    /**
     * Loads the unioned boolean `2160x4320` domain mask from `*_areal_masks.json5`.
     * @alias viscount_subadmin_utils.loadProjectMacroDomainMask
     */
    loadProjectMacroDomainMask (arg0_svea_root, arg1_region) {
      //Return statement
      return viscount_subadmin_io.loadProjectMacroDomainMask(arg0_svea_root, arg1_region);
    },

    /**
     * Scanline rasterises a polygonal GeoJSON directly at cell centres into a typed grid (`Int32Array` or `Uint8Array`).
     * @alias viscount_subadmin_utils.rasterisePolygonalIntoMask
     *
     * @param {Object} arg0_geom
     * @param {Int32Array|Uint8Array} arg1_grid
     * @param {number} arg2_uid
     * @param {Uint8Array|null} [arg3_land_mask]
     *
     * @returns {number} Number of pixels written
     */
    rasterisePolygonalIntoMask (arg0_geom, arg1_grid, arg2_uid, arg3_land_mask) {
      //Convert from parameters
      let geom = arg0_geom;
      let grid = arg1_grid;
      let land_mask = arg3_land_mask || null;
      let uid = arg2_uid;

      //Guard clauses
      if (!geom || !geom.coordinates) return 0;

      //Declare local instance variables
      let polys = (geom.type === "Polygon") ? [geom.coordinates] : ((geom.type === "MultiPolygon") ? geom.coordinates : []);
      let written = 0;

      //Function body
      for (let p_i = 0; p_i < polys.length; p_i++) {
        let rings = polys[p_i];
        if (!rings || rings.length === 0) continue;

        let min_y = Infinity;
        let max_y = -Infinity;
        let ext = rings[0];
        for (let k = 0; k < ext.length; k++) {
          if (ext[k][1] < min_y) min_y = ext[k][1];
          if (ext[k][1] > max_y) max_y = ext[k][1];
        }
        let r0 = Math.max(0, Math.floor((90.0 - max_y)*GRID_H/180.0) - 1);
        let r1 = Math.min(GRID_H - 1, Math.ceil((90.0 - min_y)*GRID_H/180.0) + 1);

        let all_x = [];
        let ext_x = [];
        let hole_x = [];

        for (let r = r0; r <= r1; r++) {
          let lat_c = 90.0 - (r + 0.5)*(180.0/GRID_H);
          let row_off = r*GRID_W;

          //Exterior intervals
          ext_x.length = 0;
          for (let i = 0, j = ext.length - 1; i < ext.length; j = i++) {
            let yi = ext[i][1];
            let yj = ext[j][1];
            if ((yi > lat_c) !== (yj > lat_c)) {
              ext_x.push(ext[j][0] + (lat_c - yj)*(ext[i][0] - ext[j][0])/(yi - yj));
            }
          }
          if (ext_x.length < 2) continue;

          //Combine exterior + hole crossings using even-odd parity rule cleanly
          all_x.length = 0;
          for (let i = 0; i < ext_x.length; i++) all_x.push(ext_x[i]);
          for (let hi = 1; hi < rings.length; hi++) {
            let hr = rings[hi];
            for (let i = 0, j = hr.length - 1; i < hr.length; j = i++) {
              let yi = hr[i][1];
              let yj = hr[j][1];
              if ((yi > lat_c) !== (yj > lat_c)) {
                all_x.push(hr[j][0] + (lat_c - yj)*(hr[i][0] - hr[j][0])/(yi - yj));
              }
            }
          }
          all_x.sort(function (a, b) { return a - b; });
          for (let k = 0; k + 1 < all_x.length; k += 2) {
            let c0 = Math.max(0, Math.ceil((all_x[k] + 180.0)*GRID_W/360.0 - 0.5));
            let c1 = Math.min(GRID_W - 1, Math.floor((all_x[k + 1] + 180.0)*GRID_W/360.0 - 0.5));
            for (let c = c0; c <= c1; c++) {
              let idx = row_off + c;
              if (!land_mask || land_mask[idx]) {
                grid[idx] = uid;
                written++;
              }
            }
          }
        }
      }

      //Return statement
      return written;
    },

    /**
     * Rasterises sorted `units` (with `.geometry`) onto a `4320x2160` `Int32Array` ID grid cleanly.
     * @alias viscount_subadmin_utils.rasteriseGeometriesVectorised
     *
     * @param {Array<Object>} arg0_units
     * @param {Uint8Array|null} [arg1_land_mask]
     * @param {number} [arg2_min_non_island_px=4]
     * @param {number} [arg3_max_hole_px=80]
     * @param {Array<Object>|null} [arg4_survey_lines]
     *
     * @returns {Promise<Int32Array>}
     */
    async rasteriseGeometriesVectorised (arg0_units, arg1_land_mask, arg2_min_non_island_px, arg3_max_hole_px, arg4_survey_lines) {
      //Convert from parameters
      let land_mask = arg1_land_mask || null;
      let max_hole_px = (arg3_max_hole_px !== undefined) ? Number(arg3_max_hole_px) : 80;
      let min_non_island_px = (arg2_min_non_island_px !== undefined) ? Number(arg2_min_non_island_px) : 4;
      let survey_lines = arg4_survey_lines || null;
      let units = arg0_units || [];

      //Declare local instance variables
      let id_grid = new Int32Array(GRID_H*GRID_W);
      let kept_indexed = [];
      let sortTier = function (u) {
        let bsrc = String(u.border_source || "primary_hgis").trim().toLowerCase();
        if (bsrc === "plate_traced") return 2;
        if (bsrc === "primary_hgis" || bsrc === "attested_hgis" || bsrc === "ohm_hgis" || bsrc === "census_adm1") return 1;
        return 0;
      };

      //Function body
      for (let i = 0; i < units.length; i++) {
        if (!this.isAhistoricalFrontierUnit(units[i])) kept_indexed.push([i, units[i]]);
      }
      kept_indexed.sort(function (a, b) {
        let ta = sortTier(a[1]);
        let tb = sortTier(b[1]);
        if (ta !== tb) return ta - tb;
        let pa = Number(a[1].priority || 0.0);
        let pb = Number(b[1].priority || 0.0);
        if (pa !== pb) return pa - pb;
        return a[0] - b[0];
      });

      let uid_to_unit = {};
      for (let seq_idx = 0; seq_idx < kept_indexed.length; seq_idx++) {
        let u = kept_indexed[seq_idx][1];
        let uid = parseInt(u.id || (seq_idx + 1), 10);
        u.id = uid;
        uid_to_unit[uid] = u;
        let g = await GeosFramework.repairPolygonal(u.geometry);
        if (!g) continue;
        let wrote = this.rasterisePolygonalIntoMask(g, id_grid, uid, land_mask);
        if (wrote === 0) {
          let rp = await GeosFramework.representativePoint(g);
          if (rp) {
            let cy_idx = Math.min(GRID_H - 1, Math.max(0, Math.trunc((90.0 - rp[1])*GRID_H/180.0)));
            let cx_idx = Math.min(GRID_W - 1, Math.max(0, Math.trunc((rp[0] + 180.0)*GRID_W/360.0)));
            let idx = cy_idx*GRID_W + cx_idx;
            if (!land_mask || land_mask[idx]) id_grid[idx] = uid;
          }
        }
      }

      //Repair 1-row interior horizontal scanline bridges
      for (let r = 1; r < GRID_H - 1; r++) {
        let off = r*GRID_W;
        for (let c = 0; c < GRID_W; c++) {
          let idx = off + c;
          if (id_grid[idx] === 0 && id_grid[idx - GRID_W] > 0 && id_grid[idx - GRID_W] === id_grid[idx + GRID_W]) {
            if (!land_mask || land_mask[idx]) id_grid[idx] = id_grid[idx - GRID_W];
          }
        }
      }

      if (max_hole_px > 0) this.fillInteriorLandHoles(id_grid, land_mask, max_hole_px);
      this.absorbInlandExclaves(id_grid, uid_to_unit);
      if (survey_lines) this.snapIdGridSurveyLines(id_grid, land_mask, survey_lines);
      this.cleanSurveyEdgeTeeth(id_grid, uid_to_unit);

      //Absorb tiny non-island/non-city-state slivers (< min_non_island_px) into touching neighbours
      if (min_non_island_px > 1) {
        let counts = new Map();
        for (let i = 0; i < id_grid.length; i++) {
          let u = id_grid[i];
          if (u > 0) counts.set(u, (counts.get(u) || 0) + 1);
        }
        let tiny_uids = new Set();
        for (let [u, cnt] of counts.entries()) {
          if (cnt < min_non_island_px) {
            let meta = uid_to_unit[u] || {};
            if (!meta.is_island && !meta.is_city_state) tiny_uids.add(u);
          }
        }
        if (tiny_uids.size > 0) {
          let pts_by_uid = new Map();
          for (let r = 0; r < GRID_H; r++) {
            let off = r*GRID_W;
            for (let c = 0; c < GRID_W; c++) {
              let u = id_grid[off + c];
              if (tiny_uids.has(u)) {
                let arr = pts_by_uid.get(u);
                if (!arr) { arr = []; pts_by_uid.set(u, arr); }
                arr.push([r, c]);
              }
            }
          }
          for (let [u, pts] of pts_by_uid.entries()) {
            let nbr_counts = new Map();
            let dirs = [[-1, 0], [1, 0], [0, -1], [0, 1]];
            for (let k = 0; k < pts.length; k++) {
              let [pr, pc] = pts[k];
              for (let d = 0; d < 4; d++) {
                let nr = pr + dirs[d][0];
                let nc = (pc + dirs[d][1] + GRID_W)%GRID_W;
                if (nr >= 0 && nr < GRID_H) {
                  let nid = id_grid[nr*GRID_W + nc];
                  if (nid > 0 && nid !== u) nbr_counts.set(nid, (nbr_counts.get(nid) || 0) + 1);
                }
              }
            }
            if (nbr_counts.size > 0) {
              let best_nbr = 0;
              let best_c = -1;
              for (let [nid, cnt] of nbr_counts.entries()) {
                if (cnt > best_c) { best_c = cnt; best_nbr = nid; }
              }
              for (let k = 0; k < pts.length; k++) id_grid[pts[k][0]*GRID_W + pts[k][1]] = best_nbr;
            }
          }
        }
      }

      //Return statement
      return id_grid;
    },

    /**
     * Ensures unit names use clean Latin transliteration and normalises whitespace.
     * @alias viscount_subadmin_utils.sanitizeLatinName
     *
     * @param {string} arg0_name
     *
     * @returns {string}
     */
    sanitizeLatinName (arg0_name) {
      //Return statement
      return viscount_subadmin_io.sanitizeLatinName(arg0_name);
    },

    /**
     * Straightens pixels within `tol_deg` of declared canonical survey meridians/parallels on `4320x2160` ID grid.
     * @alias viscount_subadmin_utils.snapIdGridSurveyLines
     *
     * @param {Int32Array} arg0_id_grid
     * @param {Uint8Array|null} arg1_land_mask
     * @param {Array<Object>} arg2_survey_lines
     *
     * @returns {Int32Array}
     */
    snapIdGridSurveyLines (arg0_id_grid, arg1_land_mask, arg2_survey_lines) {
      //Convert from parameters
      let id_grid = arg0_id_grid;
      let land_mask = arg1_land_mask || null;
      let survey_lines = arg2_survey_lines;

      //Guard clauses
      if (!survey_lines || survey_lines.length === 0) return id_grid;

      let domLabel = function (r_lo, r_hi, c_lo, c_hi) {
        let counts = new Map();
        let best = 0;
        let best_c = 0;
        for (let r = r_lo; r < r_hi; r++) {
          let off = r*GRID_W;
          for (let c = c_lo; c < c_hi; c++) {
            let v = id_grid[off + c];
            if (v <= 0) continue;
            let nc = (counts.get(v) || 0) + 1;
            counts.set(v, nc);
            if (nc > best_c || (nc === best_c && v < best)) {
              best_c = nc;
              best = v;
            }
          }
        }
        return best;
      };

      //Function body
      for (let i = 0; i < survey_lines.length; i++) {
        let sl = survey_lines[i];
        let axis = String(sl.axis || "").trim().toLowerCase();
        let val = Number(sl.value);
        let tol_deg = (sl.tol_deg !== undefined) ? Number(sl.tol_deg) : 0.45;

        if (axis === "lon") {
          let c_line = Math.round((val + 180.0)*(GRID_W/360.0));
          let tol_px = Math.max(1, Math.round(tol_deg*(GRID_W/360.0)));
          if (c_line < 1 || c_line >= GRID_W - 1) continue;
          let lat_rng = sl.lat_range || [-90.0, 90.0];
          let ra = Math.max(0, Math.min(GRID_H, Math.floor((90.0 - Math.max(...lat_rng))*(GRID_H/180.0))));
          let rb = Math.max(0, Math.min(GRID_H, Math.ceil((90.0 - Math.min(...lat_rng))*(GRID_H/180.0))));
          let wa = Math.max(0, c_line - tol_px - 4);
          let wb = Math.max(0, c_line - tol_px);
          let ea = Math.min(GRID_W, c_line + tol_px);
          let eb = Math.min(GRID_W, c_line + tol_px + 4);
          let ba = Math.max(0, c_line - tol_px);
          let bb = Math.min(GRID_W, c_line + tol_px);

          for (let r = ra; r < rb; r++) {
            let r0w = Math.max(ra, r - 2);
            let r1w = Math.min(rb, r + 3);
            let w_lbl = domLabel(r0w, r1w, wa, wb);
            let e_lbl = domLabel(r0w, r1w, ea, eb);
            if (w_lbl > 0 && e_lbl > 0 && w_lbl !== e_lbl) {
              let off = r*GRID_W;
              for (let c = ba; c < c_line; c++) {
                if ((!land_mask || land_mask[off + c]) && id_grid[off + c] > 0) id_grid[off + c] = w_lbl;
              }
              for (let c = c_line; c < bb; c++) {
                if ((!land_mask || land_mask[off + c]) && id_grid[off + c] > 0) id_grid[off + c] = e_lbl;
              }
            }
          }
        } else if (axis === "lat") {
          let r_line = Math.round((90.0 - val)*(GRID_H/180.0));
          let tol_px = Math.max(1, Math.round(tol_deg*(GRID_H/180.0)));
          if (r_line < 1 || r_line >= GRID_H - 1) continue;
          let lon_rng = sl.lon_range || [-180.0, 180.0];
          let ca = Math.max(0, Math.min(GRID_W, Math.floor((Math.min(...lon_rng) + 180.0)*(GRID_W/360.0))));
          let cb = Math.max(0, Math.min(GRID_W, Math.ceil((Math.max(...lon_rng) + 180.0)*(GRID_W/360.0))));
          let na = Math.max(0, r_line - tol_px - 4);
          let nb = Math.max(0, r_line - tol_px);
          let sa = Math.min(GRID_H, r_line + tol_px);
          let sb = Math.min(GRID_H, r_line + tol_px + 4);
          let ra_b = Math.max(0, r_line - tol_px);
          let rb_b = Math.min(GRID_H, r_line + tol_px);

          for (let c = ca; c < cb; c++) {
            let c0w = Math.max(ca, c - 2);
            let c1w = Math.min(cb, c + 3);
            let n_lbl = domLabel(na, nb, c0w, c1w);
            let s_lbl = domLabel(sa, sb, c0w, c1w);
            if (n_lbl > 0 && s_lbl > 0 && n_lbl !== s_lbl) {
              for (let r = ra_b; r < r_line; r++) {
                let idx = r*GRID_W + c;
                if ((!land_mask || land_mask[idx]) && id_grid[idx] > 0) id_grid[idx] = n_lbl;
              }
              for (let r = r_line; r < rb_b; r++) {
                let idx = r*GRID_W + c;
                if ((!land_mask || land_mask[idx]) && id_grid[idx] > 0) id_grid[idx] = s_lbl;
              }
            }
          }
        }
      }

      //Return statement
      return id_grid;
    },

    /**
     * Writes `_shared/subadmin/subadmin_skipped_years.json` with justification rows.
     * @alias viscount_subadmin_utils.writeSkippedYearsJson
     *
     * @param {string} arg0_sub_dir
     * @param {string} arg1_region
     * @param {Array<Object>} arg2_skipped_rows
     *
     * @returns {string}
     */
    writeSkippedYearsJson (arg0_sub_dir, arg1_region, arg2_skipped_rows) {
      //Return statement
      return viscount_subadmin_io.writeSkippedYearsJson(arg0_sub_dir, arg1_region, arg2_skipped_rows);
    },

    /**
     * Encodes `id_grid` (`rgb24_big_endian`) and writes validated `subadmin_meta_<year>.json`.
     * @alias viscount_subadmin_utils.writeSubadminRasterAndMeta
     */
    writeSubadminRasterAndMeta (arg0_id_grid, arg1_units, arg2_png_path, arg3_meta_path, arg4_region, arg5_year, arg6_sources, arg7_extra) {
      //Return statement
      return viscount_subadmin_io.writeSubadminRasterAndMeta(
        arg0_id_grid,
        arg1_units,
        arg2_png_path,
        arg3_meta_path,
        arg4_region,
        arg5_year,
        arg6_sources,
        arg7_extra
      );
    }
  };

  if (typeof global !== "undefined") global.viscount_subadmin_utils = viscount_subadmin_utils;
  if (typeof module !== "undefined" && module.exports) {
    module.exports = {
      AHISTORICAL_FRONTIER_RE,
      ENCODING,
      GRID_H,
      GRID_W,
      SCHEMA_VERSION,
      viscount_subadmin_utils
    };
  }
}
