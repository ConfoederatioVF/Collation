//Import modules
let fs = require("node:fs");
let path = require("node:path");
let { PNG } = require("pngjs");
let hc = require(path.resolve(__dirname, "../../../landuse_Hollinger/core/hollinger_core.js"));

//Initialise constants
let DENSITY_TIERS = [
  [25.0, 1600.0],
  [5.0, 2700.0],
  [1.0, 5400.0],
  [0.05, 12500.0],
  [0.0, 22500.0]
];
let EARTH_R_KM = 6371.0;
let GRID_H = 2160;
let GRID_W = 4320;

//Initialise functions
{
  let viscount_catchment_utils = {
    /**
     * Decodes a Big-Endian float32 GeoPNG into a flat `Float32Array` (zeros where non-finite or `<= 0`).
     * @alias viscount_catchment_utils.decodeFloat32Png
     *
     * @param {string} arg0_path
     *
     * @returns {Float32Array|null}
     */
    decodeFloat32Png (arg0_path) {
      //Convert from parameters
      let file_path = arg0_path;

      //Guard clauses
      if (!file_path || !fs.existsSync(file_path)) {
        //Return statement
        return null;
      }

      //Declare local instance variables
      let buf = fs.readFileSync(file_path);
      let png = PNG.sync.read(buf);
      let raw = png.data;
      let dv = new DataView(raw.buffer, raw.byteOffset, raw.byteLength);
      let n_px = png.width*png.height;
      let out = new Float32Array(n_px);

      //Function body
      for (let i = 0; i < n_px; i++) {
        let v = dv.getFloat32(i*4, false);
        if (Number.isFinite(v) && v > 0.0) out[i] = v;
      }

      //Return statement
      return out;
    },

    /**
     * Returns maximum allowed catchment area (km2) for dual HYDE+KK10 density.
     * @alias viscount_catchment_utils.allowedAreaForDensity
     *
     * @param {number} arg0_density
     *
     * @returns {number}
     */
    allowedAreaForDensity (arg0_density) {
      //Convert from parameters
      let d_val = Number(arg0_density || 0.0);

      //Function body
      for (let i = 0; i < DENSITY_TIERS.length; i++) {
        if (d_val >= DENSITY_TIERS[i][0]) {
          //Return statement
          return DENSITY_TIERS[i][1];
        }
      }

      //Return statement
      return DENSITY_TIERS[DENSITY_TIERS.length - 1][1];
    },

    /**
     * Maps WGS84 `(lat, lon)` to 5-arcminute `[row, col]` indices.
     * @alias viscount_catchment_utils.latlonToRc
     *
     * @param {number} arg0_lat
     * @param {number} arg1_lon
     *
     * @returns {Array<number>}
     */
    latlonToRc (arg0_lat, arg1_lon) {
      //Convert from parameters
      let lat = Number(arg0_lat);
      let lon = Number(arg1_lon);

      //Declare local instance variables
      let r = Math.min(GRID_H - 1, Math.max(0, Math.floor((90.0 - lat)*GRID_H/180.0)));
      let c = Math.min(GRID_W - 1, Math.max(0, Math.floor((lon + 180.0)*GRID_W/360.0)));

      //Return statement
      return [r, c];
    },

    /**
     * Maps WGS84 `(lat, lon)` in degrees to unit-sphere 3D vector `[x, y, z]`.
     * @alias viscount_catchment_utils.latlonToXyz
     *
     * @param {number} arg0_lat
     * @param {number} arg1_lon
     *
     * @returns {Array<number>}
     */
    latlonToXyz (arg0_lat, arg1_lon) {
      //Convert from parameters
      let la_r = Number(arg0_lat)*Math.PI/180.0;
      let lo_r = Number(arg1_lon)*Math.PI/180.0;
      let ca = Math.cos(la_r);

      //Return statement
      return [ca*Math.cos(lo_r), ca*Math.sin(lo_r), Math.sin(la_r)];
    },

    /**
     * Loads 1000/1500/1900 HYDE and 1500 KK10 believed-density grids (`inh/km2`).
     * @alias viscount_catchment_utils.loadHydeKk10BelievedGrids
     *
     * @param {string} arg0_svea_root
     * @param {Float32Array|Float64Array} arg1_land_area
     *
     * @returns {Object}
     */
    loadHydeKk10BelievedGrids (arg0_svea_root, arg1_land_area) {
      //Convert from parameters
      let land_area = arg1_land_area;
      let svea_root = arg0_svea_root;

      //Declare local instance variables
      let hyde_dir = path.join(svea_root, "histmap", "2.data_cleaning", "landuse_HYDE", "rasters");
      let kk10_p = path.join(svea_root, "histmap", "1.data_raw", "population_KK10LUH2", "KK10", "KK10_1500.png");
      let n_px = GRID_H*GRID_W;

      let p15 = this.decodeFloat32Png(path.join(hyde_dir, "popc_1500AD.png")) || new Float32Array(n_px);
      let p10 = this.decodeFloat32Png(path.join(hyde_dir, "popc_1000AD.png")) || new Float32Array(n_px);
      let p19 = this.decodeFloat32Png(path.join(hyde_dir, "popc_1900AD.png")) || new Float32Array(n_px);
      let kk15 = this.decodeFloat32Png(kk10_p) || new Float32Array(n_px);

      let d_believed = new Float32Array(n_px);
      let d_hyde10 = new Float32Array(n_px);
      let d_hyde15 = new Float32Array(n_px);
      let d_hyde19 = new Float32Array(n_px);
      let d_kk15 = new Float32Array(n_px);

      //Function body
      for (let i = 0; i < n_px; i++) {
        let la_safe = Math.max(1.0, Number(land_area[i] || 0.0));
        let h15 = p15[i]/la_safe;
        let k15 = kk15[i]/la_safe;
        d_hyde15[i] = h15;
        d_hyde10[i] = p10[i]/la_safe;
        d_hyde19[i] = p19[i]/la_safe;
        d_kk15[i] = k15;
        d_believed[i] = Math.max(h15, k15);
      }

      //Return statement
      return {
        d_believed: d_believed,
        d_hyde10: d_hyde10,
        d_hyde15: d_hyde15,
        d_hyde19: d_hyde19,
        d_kk15: d_kk15
      };
    },

    /**
     * Tessellates `arg0_domain_mask` into dual HYDE 3.5 + KK10 believed-density catchments `<= 25,000 km2`.
     * @alias viscount_catchment_utils.buildDualTierCatchmentsFromMask
     *
     * @param {Uint8Array} arg0_domain_mask
     * @param {Float32Array|Float64Array} arg1_land_area
     * @param {string} arg2_svea_root
     * @param {string} arg3_prefix
     * @param {Object} [arg4_options]
     *
     * @returns {Object}
     */
    buildDualTierCatchmentsFromMask (arg0_domain_mask, arg1_land_area, arg2_svea_root, arg3_prefix, arg4_options) {
      //Convert from parameters
      let domain_mask = arg0_domain_mask;
      let land_area = arg1_land_area;
      let opts = (arg4_options && typeof arg4_options === "object") ? arg4_options : {};
      let prefix = arg3_prefix;
      let svea_root = arg2_svea_root;

      //Declare local instance variables
      let cid = 0;
      let catchments = [];
      let n_px = GRID_H*GRID_W;
      let covered_px = new Uint8Array(n_px);
      let exclude_zero_site_free = Boolean(opts.exclude_zero_site_free);
      let extra_clusters = opts.extra_clusters;
      let min_cluster_km2 = (opts.min_cluster_km2 !== undefined) ? Number(opts.min_cluster_km2) : 60.0;
      let site_pixel_grid = opts.site_pixel_grid;

      let grids = this.loadHydeKk10BelievedGrids(svea_root, land_area);
      let d_believed = grids.d_believed;
      let d_hyde10 = grids.d_hyde10;
      let d_hyde19 = grids.d_hyde19;
      let hab_dom_mask = new Uint8Array(n_px);
      let self = this;

      //Function body
      if (exclude_zero_site_free) {
        let near_site = new Uint8Array(n_px);
        let has_sites = false;
        if (site_pixel_grid) {
          for (let i = 0; i < n_px; i++) {
            if (site_pixel_grid[i]) {
              has_sites = true;
              break;
            }
          }
        }
        if (has_sites) {
          let fg_mask = new Uint8Array(n_px);
          for (let i = 0; i < n_px; i++) {
            if (site_pixel_grid[i]) fg_mask[i] = 1;
          }
          //Compute EDT to nearest site pixel (`~site_pixel_grid` distance to seed `site_pixel_grid`)
          let edt = hc.distanceTransformEDT(fg_mask, GRID_W, GRID_H);
          for (let i = 0; i < n_px; i++) {
            if (edt[i] <= 5.0) near_site[i] = 1;
          }
        }
        for (let i = 0; i < n_px; i++) {
          if (domain_mask[i] && land_area[i] > 0) {
            if (d_believed[i] >= 0.002 || d_hyde10[i] >= 0.002 || 0.15*d_hyde19[i] >= 0.002 || near_site[i]) {
              hab_dom_mask[i] = 1;
            }
          }
        }
      } else {
        for (let i = 0; i < n_px; i++) {
          if (domain_mask[i] && land_area[i] > 0) hab_dom_mask[i] = 1;
        }
      }

      let calcMedian = function (arr) {
        let s = Array.from(arr).sort(function (a, b) { return a - b; });
        let mid = Math.floor(s.length/2);
        if (s.length%2 === 1) return s[mid];
        return 0.5*(s[mid - 1] + s[mid]);
      };

      let calcPct85 = function (arr) {
        let s = Array.from(arr).sort(function (a, b) { return a - b; });
        if (s.length === 0) return 0.0;
        let pos = 0.85*(s.length - 1);
        let lo = Math.floor(pos);
        let hi = Math.ceil(pos);
        let frac = pos - lo;
        return s[lo] + frac*(s[hi] - s[lo]);
      };

      let filterMask = function (rows_arr, cols_arr, keep_fn) {
        let out_r = [];
        let out_c = [];
        for (let i = 0; i < rows_arr.length; i++) {
          if (keep_fn(i)) {
            out_r.push(rows_arr[i]);
            out_c.push(cols_arr[i]);
          }
        }
        return [new Int32Array(out_r), new Int32Array(out_c)];
      };

      let registerCluster = function (rows_arr, cols_arr, tag_id) {
        let n = rows_arr.length;
        if (n === 0) return;
        let tot_a = 0.0;
        let sum_w = 0.0;
        let sum_lat_w = 0.0;
        let sum_sin_w = 0.0;
        let sum_cos_w = 0.0;
        let r_min = GRID_H;
        let r_max = -1;
        let c_min = GRID_W;
        let c_max = -1;
        let d_vals = new Float32Array(n);

        for (let i = 0; i < n; i++) {
          let r = rows_arr[i];
          let c = cols_arr[i];
          let idx = r*GRID_W + c;
          let a = Number(land_area[idx]);
          tot_a += a;
          let wa = Math.max(1.0, a);
          let lat_p = 90.0 - (r + 0.5)*180.0/GRID_H;
          let lon_p = -180.0 + (c + 0.5)*360.0/GRID_W;
          let lon_rad = lon_p*Math.PI/180.0;
          sum_w += wa;
          sum_lat_w += lat_p*wa;
          sum_sin_w += Math.sin(lon_rad)*wa;
          sum_cos_w += Math.cos(lon_rad)*wa;
          if (r < r_min) r_min = r;
          if (r > r_max) r_max = r;
          if (c < c_min) c_min = c;
          if (c > c_max) c_max = c;
          d_vals[i] = d_believed[idx];
        }
        if (tot_a < min_cluster_km2) return;

        let clat = sum_lat_w/sum_w;
        let clon = Math.atan2(sum_sin_w, sum_cos_w)*180.0/Math.PI;
        let [cr, cc] = self.latlonToRc(clat, clon);

        let d_cent = d_believed[cr*GRID_W + cc];
        let d_p85 = calcPct85(d_vals);
        let cap_a = Math.min(self.allowedAreaForDensity(d_cent), self.allowedAreaForDensity(Math.max(d_cent, 0.75*d_p85)));

        if (tot_a > cap_a && n >= 6) {
          let r_span = r_max - r_min;
          let c_span = c_max - c_min;
          let cos_lat = Math.max(0.25, Math.cos(clat*Math.PI/180.0));
          if (c_span > Math.floor(GRID_W/2)) {
            let c_shift = new Int32Array(n);
            let cs_min = GRID_W;
            let cs_max = -1;
            for (let i = 0; i < n; i++) {
              let v = (cols_arr[i] + Math.floor(GRID_W/2))%GRID_W;
              c_shift[i] = v;
              if (v < cs_min) cs_min = v;
              if (v > cs_max) cs_max = v;
            }
            let c_span_eff = cs_max - cs_min;
            if (c_span_eff*cos_lat >= r_span && c_span_eff >= 2) {
              let med_c = calcMedian(c_shift);
              let [lr, lc] = filterMask(rows_arr, cols_arr, function (i) { return c_shift[i] <= med_c; });
              let [rr, rc] = filterMask(rows_arr, cols_arr, function (i) { return c_shift[i] > med_c; });
              if (lr.length > 0 && rr.length > 0) {
                registerCluster(lr, lc, `${tag_id}_w`);
                registerCluster(rr, rc, `${tag_id}_e`);
                return;
              }
            }
          } else if (c_span*cos_lat >= r_span && c_span >= 2) {
            let med_c = calcMedian(cols_arr);
            let [lr, lc] = filterMask(rows_arr, cols_arr, function (i) { return cols_arr[i] <= med_c; });
            let [rr, rc] = filterMask(rows_arr, cols_arr, function (i) { return cols_arr[i] > med_c; });
            if (lr.length > 0 && rr.length > 0) {
              registerCluster(lr, lc, `${tag_id}_w`);
              registerCluster(rr, rc, `${tag_id}_e`);
              return;
            }
          }
          if (r_span >= 2) {
            let med_r = calcMedian(rows_arr);
            let [tr, tc] = filterMask(rows_arr, cols_arr, function (i) { return rows_arr[i] <= med_r; });
            let [br, bc] = filterMask(rows_arr, cols_arr, function (i) { return rows_arr[i] > med_r; });
            if (tr.length > 0 && br.length > 0) {
              registerCluster(tr, tc, `${tag_id}_n`);
              registerCluster(br, bc, `${tag_id}_s`);
              return;
            }
          }
        }

        if (!hab_dom_mask[cr*GRID_W + cc]) {
          let best_d2 = Infinity;
          let best_i = 0;
          let cos_c = Math.cos(clat*Math.PI/180.0);
          for (let i = 0; i < n; i++) {
            let lat_p = 90.0 - (rows_arr[i] + 0.5)*180.0/GRID_H;
            let lon_p = -180.0 + (cols_arr[i] + 0.5)*360.0/GRID_W;
            let dl = (lon_p - clon)*cos_c;
            let d2 = (lat_p - clat)*(lat_p - clat) + dl*dl;
            if (d2 < best_d2) {
              best_d2 = d2;
              best_i = i;
            }
          }
          cr = rows_arr[best_i];
          cc = cols_arr[best_i];
          clat = 90.0 - (cr + 0.5)*180.0/GRID_H;
          clon = -180.0 + (cc + 0.5)*360.0/GRID_W;
          let d_snap = d_believed[cr*GRID_W + cc];
          let cap_snap = self.allowedAreaForDensity(d_snap);
          if (tot_a > cap_snap*1.05 && n >= 6) {
            let med_r = calcMedian(rows_arr);
            let [tr, tc] = filterMask(rows_arr, cols_arr, function (i) { return rows_arr[i] <= med_r; });
            let [br, bc] = filterMask(rows_arr, cols_arr, function (i) { return rows_arr[i] > med_r; });
            if (tr.length > 0 && br.length > 0) {
              registerCluster(tr, tc, `${tag_id}_a`);
              registerCluster(br, bc, `${tag_id}_b`);
              return;
            }
          }
        }

        cid++;
        for (let i = 0; i < n; i++) covered_px[rows_arr[i]*GRID_W + cols_arr[i]] = 1;
        let id_str = String(cid).padStart(4, "0");
        catchments.push({
          area_km2: Number(Math.min(24500.0, tot_a).toFixed(1)),
          is_frontier_buffer: false,
          lat: Number(clat.toFixed(5)),
          lon: Number(clon.toFixed(5)),
          pixel_count: n,
          region_id: `${prefix}_${id_str}_${tag_id}`,
          xyz: self.latlonToXyz(clat, clon)
        });
      };

      if (Array.isArray(extra_clusters)) {
        for (let i = 0; i < extra_clusters.length; i++) {
          let [c_tag, c_rs, c_cs] = extra_clusters[i];
          let ur = [];
          let uc = [];
          for (let x = 0; x < c_rs.length; x++) {
            let idx = c_rs[x]*GRID_W + c_cs[x];
            if (!covered_px[idx] && hab_dom_mask[idx]) {
              ur.push(c_rs[x]);
              uc.push(c_cs[x]);
            }
          }
          if (ur.length > 0) registerCluster(new Int32Array(ur), new Int32Array(uc), String(c_tag));
        }
      }

      //8-connected CCL over remaining uncovered habitable mask
      let visited = new Uint8Array(n_px);
      let queue_r = new Int32Array(n_px);
      let queue_c = new Int32Array(n_px);
      let small_bins = new Map();
      let comp_id = 0;

      for (let r = 0; r < GRID_H; r++) {
        for (let c = 0; c < GRID_W; c++) {
          let s_idx = r*GRID_W + c;
          if (!hab_dom_mask[s_idx] || covered_px[s_idx] || visited[s_idx]) continue;
          comp_id++;
          visited[s_idx] = 1;
          let head = 0;
          let tail = 0;
          queue_r[tail] = r;
          queue_c[tail] = c;
          tail++;
          let ca = 0.0;
          let sum_r = 0;
          let sum_c = 0;

          while (head < tail) {
            let cr = queue_r[head];
            let cc = queue_c[head];
            head++;
            let c_idx = cr*GRID_W + cc;
            ca += Number(land_area[c_idx]);
            sum_r += cr;
            sum_c += cc;

            for (let dr = -1; dr <= 1; dr++) {
              let nr = cr + dr;
              if (nr < 0 || nr >= GRID_H) continue;
              for (let dc = -1; dc <= 1; dc++) {
                if (dr === 0 && dc === 0) continue;
                let nc = cc + dc;
                if (nc < 0 || nc >= GRID_W) continue;
                let n_idx = nr*GRID_W + nc;
                if (hab_dom_mask[n_idx] && !covered_px[n_idx] && !visited[n_idx]) {
                  visited[n_idx] = 1;
                  queue_r[tail] = nr;
                  queue_c[tail] = nc;
                  tail++;
                }
              }
            }
          }

          let crs = queue_r.slice(0, tail);
          let ccs = queue_c.slice(0, tail);
          if (ca >= min_cluster_km2) {
            registerCluster(crs, ccs, `cc_${comp_id}`);
          } else {
            let mlat = 90.0 - (sum_r/tail + 0.5)*180.0/GRID_H;
            let mlon = -180.0 + (sum_c/tail + 0.5)*360.0/GRID_W;
            let br = Math.floor(mlat/1.25);
            let bc = Math.floor(mlon/1.25);
            let bkey = `${br}_${bc}`;
            let ent = small_bins.get(bkey);
            if (!ent) {
              ent = { cs: [], key: bkey, rs: [] };
              small_bins.set(bkey, ent);
            }
            for (let x = 0; x < tail; x++) {
              ent.rs.push(crs[x]);
              ent.cs.push(ccs[x]);
            }
          }
        }
      }

      for (let ent of small_bins.values()) {
        let sum_a = 0.0;
        for (let i = 0; i < ent.rs.length; i++) sum_a += Number(land_area[ent.rs[i]*GRID_W + ent.cs[i]]);
        if (sum_a >= 15.0) {
          registerCluster(new Int32Array(ent.rs), new Int32Array(ent.cs), `isl_${ent.key}`);
        }
      }

      //Return statement
      return { catchments: catchments, hab_dom_mask: hab_dom_mask };
    }
  };

  if (typeof global !== "undefined") global.viscount_catchment_utils = viscount_catchment_utils;
  if (typeof module !== "undefined" && module.exports) {
    module.exports = {
      DENSITY_TIERS,
      EARTH_R_KM,
      GRID_H,
      GRID_W,
      viscount_catchment_utils
    };
  }
}
