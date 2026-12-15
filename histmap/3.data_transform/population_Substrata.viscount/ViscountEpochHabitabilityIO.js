//Initialise functions
{
  //Import modules
  let fs = global.fs || require("fs");
  let path = global.path || require("path");
  let { PNG } = global.pngjs || require("pngjs");
  let zlib = global.zlib || require("zlib");
  /**
   * Low-level raster, NumPy `.npz`, distance-transform, box-statistic, ocean-mask,
   * and deterministic probit-field helpers backing `ViscountEpochHabitability`.
   *
   * @class ViscountEpochHabitabilityIO
   */
  global.ViscountEpochHabitabilityIO = class {
    /**
     * Computes exact bounded 2D Euclidean pixel distance (up to `arg2_max_r`) on `valid_indices`
     * from a seed array using direct local offset stamping (`O(n_seeds * r^2)`).
     * @alias ViscountEpochHabitabilityIO.computeBoundedEuclideanDistValid
     *
     * @param {Object} arg0_mask_data
     * @param {Array<number>} arg1_seed_valid_indices
     * @param {number} [arg2_max_r=4]
     *
     * @returns {Float32Array}
     */
    static computeBoundedEuclideanDistValid (arg0_mask_data, arg1_seed_valid_indices, arg2_max_r) {
      //Convert from parameters
      let mask_data = arg0_mask_data;
      let max_r = Number.isFinite(arg2_max_r) ? Math.max(1, Math.round(Number(arg2_max_r))) : 4;
      let seeds = Array.isArray(arg1_seed_valid_indices) ? arg1_seed_valid_indices : [];

      //Declare local instance variables
      let dist = new Float32Array(mask_data.valid_cell_count).fill(99.0);
      let gh = mask_data.grid_height;
      let gw = mask_data.grid_width;
      let p2v = mask_data.pixel_to_valid_idx;
      let v_idx = mask_data.valid_indices;

      //Guard clauses
      if (seeds.length === 0) return dist;

      //Function body
      let max_d2 = max_r*max_r + 1;
      let offsets = [];

      for (let i = -max_r; i <= max_r; i++) {
        for (let x = -max_r; x <= max_r; x++) {
          let d2 = i*i + x*x;

          if (d2 <= max_d2) offsets.push([i, x, Math.sqrt(d2)]);
        }
      }

      for (let i = 0; i < seeds.length; i++) {
        let vi = seeds[i];
        let g = v_idx[vi];
        let r = Math.floor(g/gw);
        let c = g % gw;

        for (let x = 0; x < offsets.length; x++) {
          let nr = r + offsets[x][0];

          if (nr < 0 || nr >= gh) continue;
          let nc = (c + offsets[x][1] + gw) % gw;
          let nv = p2v[nr*gw + nc];

          if (nv >= 0 && offsets[x][2] < dist[nv]) dist[nv] = offsets[x][2];
        }
      }

      //Return statement
      return dist;
    }


    /**
     * Generates a deterministic, seamless global multi-scale Gaussian nucleation field `Z_nuc(r, c)`
     * evaluated on `valid_indices` (purely from global grid coordinates, so cross-border overlaps agree).
     * @alias ViscountEpochHabitabilityIO.computeDeterministicNucleationZ
     *
     * @param {Object} arg0_mask_data
     *
     * @returns {Float32Array}
     */
    static computeDeterministicNucleationZ (arg0_mask_data) {
      //Convert from parameters
      let mask_data = arg0_mask_data;

      //Guard clauses
      if (!mask_data || !mask_data.valid_indices) return new Float32Array(0);

      //Declare local instance variables
      let gh = mask_data.grid_height;
      let gw = mask_data.grid_width;
      let n_valid = mask_data.valid_cell_count;
      let norm_const = Math.hypot(0.55, 0.45);
      let out = new Float32Array(n_valid);
      let v_idx = mask_data.valid_indices;

      //Function body
      let hashNorm = function (arg0_r, arg1_c, arg2_seed) {
        let h = (Math.imul(arg0_r, 374761393) + Math.imul(arg1_c, 668265263) + (arg2_seed >>> 0)) >>> 0;

        h = Math.imul(h ^ (h >>> 13), 1274126177) >>> 0;
        h = (h ^ (h >>> 16)) >>> 0;
        return (h + 0.5)/4294967296.0;
      };

      let valueNoise = function (arg0_r, arg1_c, arg2_step, arg3_seed) {
        let max_r_cell = Math.floor((gh - 1)/arg2_step);
        let n_c_cells = Math.max(1, Math.floor(gw/arg2_step));
        let r0 = Math.floor(arg0_r/arg2_step);
        let c0 = Math.floor(arg1_c/arg2_step);
        let r1 = Math.min(r0 + 1, max_r_cell);
        let c1 = (c0 + 1) % n_c_cells;
        let fr = (arg0_r - r0*arg2_step)/arg2_step;
        let fc = (arg1_c - c0*arg2_step)/arg2_step;
        let sr = fr*fr*(3.0 - 2.0*fr);
        let sc = fc*fc*(3.0 - 2.0*fc);
        let v00 = hashNorm(r0, c0, arg3_seed);
        let v01 = hashNorm(r0, c1, arg3_seed);
        let v10 = hashNorm(r1, c0, arg3_seed);
        let v11 = hashNorm(r1, c1, arg3_seed);
        let v = (v00*(1.0 - sc) + v01*sc)*(1.0 - sr) + (v10*(1.0 - sc) + v11*sc)*sr;

        return (v - 0.5)/0.20412415;
      };

      for (let i = 0; i < n_valid; i++) {
        let g = v_idx[i];
        let r = Math.floor(g/gw);
        let c = g % gw;
        let g3 = valueNoise(r, c, 3, 2654435761);
        let g8 = valueNoise(r, c, 8, 2246822519);

        out[i] = (0.55*g3 + 0.45*g8)/norm_const;
      }

      //Return statement
      return out;
    }


    /**
     * Computes separable 2D box mean and standard deviation over land pixels (`la_yr > 0`)
     * within the domain bounding box in `O(bbox_area)` time.
     * @alias ViscountEpochHabitabilityIO.computeLandBoxMeanAndStd
     *
     * @param {Object} arg0_mask_data
     * @param {Object} arg1_bbox
     * @param {Float32Array} arg2_arr
     * @param {Float32Array} arg3_la_yr
     * @param {number} [arg4_radius=6]
     *
     * @returns {Object} `{ mean: Float32Array, std: Float32Array }`
     */
    static computeLandBoxMeanAndStd (arg0_mask_data, arg1_bbox, arg2_arr, arg3_la_yr, arg4_radius) {
      //Convert from parameters
      let arr = arg2_arr;
      let bbox = arg1_bbox;
      let la_yr = arg3_la_yr;
      let mask_data = arg0_mask_data;
      let rad = Number.isFinite(arg4_radius) ? Math.max(1, Math.round(Number(arg4_radius))) : 6;

      //Declare local instance variables
      let bh = bbox.max_r - bbox.min_r + 1;
      let bw = bbox.max_c - bbox.min_c + 1;
      let gw = mask_data.grid_width;
      let n_valid = mask_data.valid_cell_count;
      let v_idx = mask_data.valid_indices;

      //Function body
      let c0 = (bw > gw*0.85) ? 0 : bbox.min_c;
      let r0 = bbox.min_r;
      let use_w = (bw > gw*0.85) ? gw : bw;
      let sz = bh*use_w;
      let grid_m = new Float32Array(sz);
      let grid_x = new Float32Array(sz);
      let grid_x2 = new Float32Array(sz);

      for (let i = 0; i < n_valid; i++) {
        if (!(la_yr[i] > 0)) continue;
        let g = v_idx[i];
        let lr = Math.floor(g/gw) - r0;
        let lc = (g % gw) - c0;

        if (lr >= 0 && lr < bh && lc >= 0 && lc < use_w) {
          let idx = lr*use_w + lc;
          let xv = arr[i];

          grid_m[idx] = 1.0;
          grid_x[idx] = xv;
          grid_x2[idx] = xv*xv;
        }
      }

      let pf_m = new Float64Array(use_w + 1);
      let pf_x = new Float64Array(use_w + 1);
      let pf_x2 = new Float64Array(use_w + 1);
      let tmp_m = new Float32Array(sz);
      let tmp_x = new Float32Array(sz);
      let tmp_x2 = new Float32Array(sz);

      for (let i = 0; i < bh; i++) {
        let ro = i*use_w;

        pf_m[0] = 0;
        pf_x[0] = 0;
        pf_x2[0] = 0;
        for (let x = 0; x < use_w; x++) {
          pf_m[x + 1] = pf_m[x] + grid_m[ro + x];
          pf_x[x + 1] = pf_x[x] + grid_x[ro + x];
          pf_x2[x + 1] = pf_x2[x] + grid_x2[ro + x];
        }
        for (let x = 0; x < use_w; x++) {
          let cl = Math.max(0, x - rad);
          let cr = Math.min(use_w - 1, x + rad);

          tmp_m[ro + x] = pf_m[cr + 1] - pf_m[cl];
          tmp_x[ro + x] = pf_x[cr + 1] - pf_x[cl];
          tmp_x2[ro + x] = pf_x2[cr + 1] - pf_x2[cl];
        }
      }

      let out_mean = new Float32Array(sz);
      let out_std = new Float32Array(sz);
      let vc_m = new Float64Array(bh + 1);
      let vc_x = new Float64Array(bh + 1);
      let vc_x2 = new Float64Array(bh + 1);

      for (let i = 0; i < use_w; i++) {
        vc_m[0] = 0;
        vc_x[0] = 0;
        vc_x2[0] = 0;
        for (let x = 0; x < bh; x++) {
          let idx = x*use_w + i;

          vc_m[x + 1] = vc_m[x] + tmp_m[idx];
          vc_x[x + 1] = vc_x[x] + tmp_x[idx];
          vc_x2[x + 1] = vc_x2[x] + tmp_x2[idx];
        }
        for (let x = 0; x < bh; x++) {
          let rt = Math.max(0, x - rad);
          let rb = Math.min(bh - 1, x + rad);
          let dm = Math.max(1e-4, vc_m[rb + 1] - vc_m[rt]);
          let idx = x*use_w + i;
          let m_val = (vc_x[rb + 1] - vc_x[rt])/dm;
          let m2_val = (vc_x2[rb + 1] - vc_x2[rt])/dm;

          out_mean[idx] = m_val;
          out_std[idx] = Math.sqrt(Math.max(0.0, m2_val - m_val*m_val));
        }
      }

      let mean = new Float32Array(n_valid);
      let std = new Float32Array(n_valid);

      for (let i = 0; i < n_valid; i++) {
        let g = v_idx[i];
        let lr = Math.floor(g/gw) - r0;
        let lc = (g % gw) - c0;

        if (lr >= 0 && lr < bh && lc >= 0 && lc < use_w) {
          let idx = lr*use_w + lc;

          mean[i] = out_mean[idx];
          std[i] = out_std[idx];
        }
      }

      //Return statement
      return { mean: mean, std: std };
    }


    /**
     * Computes separable 2D box means of two valid-cell arrays simultaneously over land pixels
     * (`la_yr > 0`) within the domain bounding box in `O(bbox_area)` time.
     * @alias ViscountEpochHabitabilityIO.computeLandBoxMeansPair
     *
     * @param {Object} arg0_mask_data
     * @param {Object} arg1_bbox
     * @param {Float32Array} arg2_arr_a
     * @param {Float32Array} arg3_arr_b
     * @param {Float32Array} arg4_la_yr
     * @param {number} [arg5_radius=6]
     *
     * @returns {Object} `{ mean_a: Float32Array, mean_b: Float32Array }`
     */
    static computeLandBoxMeansPair (arg0_mask_data, arg1_bbox, arg2_arr_a, arg3_arr_b, arg4_la_yr, arg5_radius) {
      //Convert from parameters
      let arr_a = arg2_arr_a;
      let arr_b = arg3_arr_b;
      let bbox = arg1_bbox;
      let la_yr = arg4_la_yr;
      let mask_data = arg0_mask_data;
      let rad = Number.isFinite(arg5_radius) ? Math.max(1, Math.round(Number(arg5_radius))) : 6;

      //Declare local instance variables
      let bh = bbox.max_r - bbox.min_r + 1;
      let bw = bbox.max_c - bbox.min_c + 1;
      let gw = mask_data.grid_width;
      let n_valid = mask_data.valid_cell_count;
      let v_idx = mask_data.valid_indices;

      //Function body
      let c0 = (bw > gw*0.85) ? 0 : bbox.min_c;
      let r0 = bbox.min_r;
      let use_w = (bw > gw*0.85) ? gw : bw;
      let sz = bh*use_w;
      let grid_a = new Float32Array(sz);
      let grid_b = new Float32Array(sz);
      let grid_m = new Float32Array(sz);

      for (let i = 0; i < n_valid; i++) {
        if (!(la_yr[i] > 0)) continue;
        let g = v_idx[i];
        let lr = Math.floor(g/gw) - r0;
        let lc = (g % gw) - c0;

        if (lr >= 0 && lr < bh && lc >= 0 && lc < use_w) {
          let idx = lr*use_w + lc;

          grid_a[idx] = arr_a[i];
          grid_b[idx] = arr_b[i];
          grid_m[idx] = 1.0;
        }
      }

      let pf_a = new Float64Array(use_w + 1);
      let pf_b = new Float64Array(use_w + 1);
      let pf_m = new Float64Array(use_w + 1);
      let tmp_a = new Float32Array(sz);
      let tmp_b = new Float32Array(sz);
      let tmp_m = new Float32Array(sz);

      for (let i = 0; i < bh; i++) {
        let ro = i*use_w;

        pf_a[0] = 0;
        pf_b[0] = 0;
        pf_m[0] = 0;
        for (let x = 0; x < use_w; x++) {
          pf_a[x + 1] = pf_a[x] + grid_a[ro + x];
          pf_b[x + 1] = pf_b[x] + grid_b[ro + x];
          pf_m[x + 1] = pf_m[x] + grid_m[ro + x];
        }
        for (let x = 0; x < use_w; x++) {
          let cl = Math.max(0, x - rad);
          let cr = Math.min(use_w - 1, x + rad);

          tmp_a[ro + x] = pf_a[cr + 1] - pf_a[cl];
          tmp_b[ro + x] = pf_b[cr + 1] - pf_b[cl];
          tmp_m[ro + x] = pf_m[cr + 1] - pf_m[cl];
        }
      }

      let out_a = new Float32Array(sz);
      let out_b = new Float32Array(sz);
      let vc_a = new Float64Array(bh + 1);
      let vc_b = new Float64Array(bh + 1);
      let vc_m = new Float64Array(bh + 1);

      for (let i = 0; i < use_w; i++) {
        vc_a[0] = 0;
        vc_b[0] = 0;
        vc_m[0] = 0;
        for (let x = 0; x < bh; x++) {
          let idx = x*use_w + i;

          vc_a[x + 1] = vc_a[x] + tmp_a[idx];
          vc_b[x + 1] = vc_b[x] + tmp_b[idx];
          vc_m[x + 1] = vc_m[x] + tmp_m[idx];
        }
        for (let x = 0; x < bh; x++) {
          let rt = Math.max(0, x - rad);
          let rb = Math.min(bh - 1, x + rad);
          let dm = Math.max(1e-4, vc_m[rb + 1] - vc_m[rt]);
          let idx = x*use_w + i;

          out_a[idx] = (vc_a[rb + 1] - vc_a[rt])/dm;
          out_b[idx] = (vc_b[rb + 1] - vc_b[rt])/dm;
        }
      }

      let mean_a = new Float32Array(n_valid);
      let mean_b = new Float32Array(n_valid);

      for (let i = 0; i < n_valid; i++) {
        let g = v_idx[i];
        let lr = Math.floor(g/gw) - r0;
        let lc = (g % gw) - c0;

        if (lr >= 0 && lr < bh && lc >= 0 && lc < use_w) {
          let idx = lr*use_w + lc;

          mean_a[i] = out_a[idx];
          mean_b[i] = out_b[idx];
        }
      }

      //Return statement
      return { mean_a: mean_a, mean_b: mean_b };
    }


    /**
     * Computes or retrieves cached bounded distance (`d_ocean_px`, `d_ocean_km`) from major ocean/sea
     * bodies (`>= 200 px` connected sea components, matching `big_sea` in carrying capacity caches).
     * @alias ViscountEpochHabitabilityIO.getOrComputeOceanDistKmValid
     *
     * @param {Object} arg0_mask_data
     * @param {Object} arg1_static_ctx
     * @param {Float32Array} arg2_la_yr
     * @param {number} arg3_year
     *
     * @returns {Object} `{ d_ocean_km: Float32Array, d_ocean_px: Float32Array }`
     */
    static getOrComputeOceanDistKmValid (arg0_mask_data, arg1_static_ctx, arg2_la_yr, arg3_year) {
      //Convert from parameters
      let la_yr = arg2_la_yr;
      let mask_data = arg0_mask_data;
      let s_ctx = arg1_static_ctx;
      let year = Number(arg3_year) || 0;

      //Declare local instance variables
      let la_dir = path.join(s_ctx.root_dir, "histmap/1.data_raw/landuse_Hollinger/landarea/3.rasters");
      let sea_yr_bucket = (year >= -4000) ? "modern" : String(Math.round(year/500)*500);

      //Guard clauses
      if (s_ctx.d_ocean_cache && s_ctx.d_ocean_cache.has(sea_yr_bucket))
        return s_ctx.d_ocean_cache.get(sea_yr_bucket);

      //Function body
      let gh = mask_data.grid_height;
      let gw = mask_data.grid_width;
      let la_file = this.resolveClosestYearFile(la_dir, "land_area_", ".png", (year >= -4000) ? 1500 : year);
      let big_sea = this.getOrBuildGlobalBigSeaMask(la_file, mask_data.land_area_grid, gw, gh);
      let coast_seeds = [];
      let n_valid = mask_data.valid_cell_count;
      let v_idx = mask_data.valid_indices;

      for (let i = 0; i < n_valid; i++) {
        if (!(la_yr[i] > 0)) continue;
        let g = v_idx[i];
        let r = Math.floor(g/gw);
        let c = g % gw;
        let touches_ocean = false;

        for (let x = -1; x <= 1 && !touches_ocean; x++) {
          let nr = r + x;

          if (nr < 0 || nr >= gh) continue;
          for (let y = -1; y <= 1; y++) {
            if (x === 0 && y === 0) continue;
            let nc = (c + y + gw) % gw;

            if (big_sea[nr*gw + nc] === 1) {
              touches_ocean = true;
              break;
            }
          }
        }
        if (touches_ocean) coast_seeds.push(i);
      }

      let d_ocean_px = this.computeBoundedEuclideanDistValid(mask_data, coast_seeds, 8);
      let d_ocean_km = new Float32Array(n_valid).fill(999.0);

      for (let i = 0; i < n_valid; i++) {
        if (d_ocean_px[i] < 90.0) {
          d_ocean_px[i] += 1.0;
          let cos_lat = Math.cos(s_ctx.abs_lat[i]*Math.PI/180.0);
          let ckm = 9.266*Math.sqrt(Math.max(0.05, cos_lat));

          d_ocean_km[i] = d_ocean_px[i]*ckm;
        }
      }

      let out = { d_ocean_km: d_ocean_km, d_ocean_px: d_ocean_px };

      if (s_ctx.d_ocean_cache) {
        if (s_ctx.d_ocean_cache.size >= 12) s_ctx.d_ocean_cache.clear();
        s_ctx.d_ocean_cache.set(sea_yr_bucket, out);
      }

      //Return statement
      return out;
    }


    /**
     * Builds and caches a global `Uint8Array` bitmask marking only connected water bodies (`<= 0` land area)
     * with `>= 200` pixels so oceans/major seas are cleanly separated from interior lakes and rivers.
     * @alias ViscountEpochHabitabilityIO.getOrBuildGlobalBigSeaMask
     *
     * @param {string|null} arg0_la_file
     * @param {Float32Array|null} arg1_fallback_grid
     * @param {number} arg2_gw
     * @param {number} arg3_gh
     *
     * @returns {Uint8Array}
     */
    static getOrBuildGlobalBigSeaMask (arg0_la_file, arg1_fallback_grid, arg2_gw, arg3_gh) {
      //Convert from parameters
      let fb_grid = arg1_fallback_grid;
      let gh = arg3_gh || 2160;
      let gw = arg2_gw || 4320;
      let la_file = arg0_la_file;

      //Function body
      let ckey = la_file || "fallback_la";

      if (!global._viscount_big_sea_cache) global._viscount_big_sea_cache = new Map();
      if (global._viscount_big_sea_cache.has(ckey)) return global._viscount_big_sea_cache.get(ckey);

      let n_px = gw*gh;
      let global_la = la_file ? this.readFloat32Global(la_file, n_px) : fb_grid;
      let big_sea = new Uint8Array(n_px);

      if (global_la) {
        let visited = new Uint8Array(n_px);
        let queue = new Int32Array(n_px);

        for (let i = 0; i < n_px; i++) {
          if (visited[i] || global_la[i] > 0) continue;
          let head = 0;
          let tail = 0;

          visited[i] = 1;
          queue[tail++] = i;
          while (head < tail) {
            let cur = queue[head++];
            let r = Math.floor(cur/gw);
            let c = cur % gw;
            let nbrs = [
              (r > 0) ? (cur - gw) : -1,
              (r + 1 < gh) ? (cur + gw) : -1,
              r*gw + ((c - 1 + gw) % gw),
              r*gw + ((c + 1) % gw)
            ];

            for (let x = 0; x < 4; x++) {
              let nb = nbrs[x];

              if (nb >= 0 && !visited[nb] && global_la[nb] <= 0) {
                visited[nb] = 1;
                queue[tail++] = nb;
              }
            }
          }
          if (tail >= 200) {
            for (let x = 0; x < tail; x++) big_sea[queue[x]] = 1;
          }
        }
      }

      if (global._viscount_big_sea_cache.size >= 8) global._viscount_big_sea_cache.clear();
      global._viscount_big_sea_cache.set(ckey, big_sea);

      //Return statement
      return big_sea;
    }


    /**
     * Computes or retrieves cached bounded Euclidean distance (up to `3 px`) from era-attested
     * Stadestér settlements (`min_year <= year + 100`).
     * @alias ViscountEpochHabitabilityIO.getOrComputeEraSettlementDist
     *
     * @param {Object} arg0_mask_data
     * @param {Object} arg1_static_ctx
     * @param {number} arg2_year
     *
     * @returns {Float32Array}
     */
    static getOrComputeEraSettlementDist (arg0_mask_data, arg1_static_ctx, arg2_year) {
      //Convert from parameters
      let mask_data = arg0_mask_data;
      let s_ctx = arg1_static_ctx;
      let year = Number(arg2_year) || 0;

      //Declare local instance variables
      let cut = year + 100;
      let entries = s_ctx.sett_valid_entries || [];
      let seeds = [];

      //Function body
      for (let i = 0; i < entries.length; i++)
        if (entries[i][1] <= cut) seeds.push(entries[i][0]);

      let ckey = String(seeds.length);

      if (s_ctx.d_sett_cache.has(ckey)) return s_ctx.d_sett_cache.get(ckey);
      let dist = this.computeBoundedEuclideanDistValid(mask_data, seeds, 3);

      if (s_ctx.d_sett_cache.size >= 16) s_ctx.d_sett_cache.clear();
      s_ctx.d_sett_cache.set(ckey, dist);

      //Return statement
      return dist;
    }


    /**
     * Process-cached loader for the 5-arcminute static biophysical sub-pixel arrays in
     * `_static_5m/` (`etopo30s_5m_stats.npz`, `hydrorivers_lakes_5m.npz`, `wtd_5m.npz`).
     * @alias ViscountEpochHabitabilityIO.getOrLoadStatic5mBiophysical
     *
     * @param {string} arg0_root_dir
     *
     * @returns {Object|null}
     */
    static getOrLoadStatic5mBiophysical (arg0_root_dir) {
      //Convert from parameters
      let root_dir = arg0_root_dir;

      //Guard clauses
      if (global._viscount_static_5m_bio) return global._viscount_static_5m_bio;

      //Declare local instance variables
      let s5_dir = path.join(root_dir, "histmap/3.data_transform/population_Substrata.viscount/config/carrying_capacity/_static_5m");
      let et_p = path.join(s5_dir, "etopo30s_5m_stats.npz");
      let hy_p = path.join(s5_dir, "hydrorivers_lakes_5m.npz");
      let wt_p = path.join(s5_dir, "wtd_5m.npz");

      if (!fs.existsSync(et_p) || !fs.existsSync(hy_p) || !fs.existsSync(wt_p)) return null;

      //Function body
      let gw = 4320;
      let gh = 2160;
      let z_p10 = this.readNpzMember(et_p, "z_p10");
      let z_relief = this.readNpzMember(et_p, "z_relief");
      let slope_p25 = this.readNpzMember(et_p, "slope_p25");
      let riv_prom = this.readNpzMember(hy_p, "riv_prominence");
      let nat_lake = this.readNpzMember(hy_p, "nat_lake_mask");
      let wtd_m = this.readNpzMember(wt_p, "wtd_m");
      let wtd_valid = this.readNpzMember(wt_p, "wtd_valid");
      let lak_nb = new Uint8Array(gw*gh);

      if (nat_lake) {
        for (let r = 0; r < gh; r++) {
          for (let c = 0; c < gw; c++) {
            if (nat_lake[r*gw + c] === 0) continue;
            for (let x = -1; x <= 1; x++) {
              let nr = r + x;

              if (nr < 0 || nr >= gh) continue;
              for (let y = -1; y <= 1; y++) {
                lak_nb[nr*gw + ((c + y + gw) % gw)] = 1;
              }
            }
          }
        }
      }

      global._viscount_static_5m_bio = {
        lak_nb: lak_nb,
        riv_prom: riv_prom,
        slope_p25: slope_p25,
        wtd_m: wtd_m,
        wtd_valid: wtd_valid,
        z_p10: z_p10,
        z_relief: z_relief
      };

      //Return statement
      return global._viscount_static_5m_bio;
    }


    /**
     * Acklam's high-precision inverse standard normal CDF (`Phi^{-1}(p)`, accurate to ~`1e-9`).
     * @alias ViscountEpochHabitabilityIO.inverseNormalCdf
     *
     * @param {number} arg0_p
     *
     * @returns {number}
     */
    static inverseNormalCdf (arg0_p) {
      //Convert from parameters
      let p = Math.max(1e-6, Math.min(1.0 - 1e-6, Number(arg0_p) || 0.5));

      //Declare local instance variables
      let a1 = -3.969683028665376e+01;
      let a2 = 2.209460984245205e+02;
      let a3 = -2.759285104469687e+02;
      let a4 = 1.383577518672690e+02;
      let a5 = -3.066479806614716e+01;
      let a6 = 2.506628277459239e+00;
      let b1 = -5.447609879822406e+01;
      let b2 = 1.615858368580409e+02;
      let b3 = -1.556989798598866e+02;
      let b4 = 6.680131188771972e+01;
      let b5 = -1.328068155288572e+01;
      let c1 = -7.784894002430293e-03;
      let c2 = -3.223964580411365e-01;
      let c3 = -2.400758277161838e+00;
      let c4 = -2.549732539343734e+00;
      let c5 = 4.374664141464968e+00;
      let c6 = 2.938163982698783e+00;
      let d1 = 7.784695709041462e-03;
      let d2 = 3.224671290700398e-01;
      let d3 = 2.445134137142996e+00;
      let d4 = 3.754408661907416e+00;
      let p_high = 1.0 - 0.02425;
      let p_low = 0.02425;

      //Function body
      if (p < p_low) {
        let q = Math.sqrt(-2.0*Math.log(p));

        return (((((c1*q + c2)*q + c3)*q + c4)*q + c5)*q + c6)/((((d1*q + d2)*q + d3)*q + d4)*q + 1.0);
      } else if (p <= p_high) {
        let q = p - 0.5;
        let r = q*q;

        return (((((a1*r + a2)*r + a3)*r + a4)*r + a5)*r + a6)*q/(((((b1*r + b2)*r + b3)*r + b4)*r + b5)*r + 1.0);
      }
      let q = Math.sqrt(-2.0*Math.log(1.0 - p));

      //Return statement
      return -(((((c1*q + c2)*q + c3)*q + c4)*q + c5)*q + c6)/((((d1*q + d2)*q + d3)*q + d4)*q + 1.0);
    }


    /**
     * Loads cached `global_island_arrival_year.png` on `valid_indices`.
     * @alias ViscountEpochHabitabilityIO.loadIslandArrivalYearValid
     *
     * @param {Object} arg0_mask_data
     * @param {string} arg1_root_dir
     * @param {Map|null} [arg2_cache]
     *
     * @returns {Float32Array|null}
     */
    static loadIslandArrivalYearValid (arg0_mask_data, arg1_root_dir, arg2_cache) {
      //Convert from parameters
      let cache = arg2_cache || null;
      let mask_data = arg0_mask_data;
      let root_dir = arg1_root_dir;

      //Function body
      let ckey = "ehab_island_arrival";

      if (cache && cache.has(ckey)) return cache.get(ckey);
      let fp = path.join(root_dir, "histmap/3.data_transform/population_Substrata.viscount/config/carrying_capacity/global_island_arrival_year.png");
      let out = fs.existsSync(fp) ? this.readFloat32Valid(fp, mask_data.valid_indices) : null;

      if (cache) cache.set(ckey, out);

      //Return statement
      return out;
    }


    /**
     * Reads a single `.npy` member from a NumPy `.npz` ZIP archive in pure Node.js using
     * End-of-Central-Directory (`0x06054b50`) -> Central Directory (`0x02014b50`) offsets.
     * @alias ViscountEpochHabitabilityIO.readNpzMember
     *
     * @param {string} arg0_npz_path
     * @param {string} arg1_member_name
     *
     * @returns {Float32Array|Uint8Array|null}
     */
    static readNpzMember (arg0_npz_path, arg1_member_name) {
      //Convert from parameters
      let member_name = arg1_member_name;
      let npz_path = arg0_npz_path;

      //Guard clauses
      if (!npz_path || !fs.existsSync(npz_path) || !member_name) return null;

      //Declare local instance variables
      let buf = fs.readFileSync(npz_path);
      let target = member_name.endsWith(".npy") ? member_name : `${member_name}.npy`;

      //Function body
      let eocd_off = -1;
      let min_search = Math.max(0, buf.length - 65557);

      for (let i = buf.length - 22; i >= min_search; i--) {
        if (buf.readUInt32LE(i) === 0x06054b50) {
          eocd_off = i;
          break;
        }
      }
      if (eocd_off < 0) return null;

      let cd_entries = buf.readUInt16LE(eocd_off + 10);
      let cd_offset = buf.readUInt32LE(eocd_off + 16);
      let cursor = cd_offset;

      for (let i = 0; i < cd_entries && cursor + 46 <= buf.length; i++) {
        if (buf.readUInt32LE(cursor) !== 0x02014b50) break;
        let comp_method = buf.readUInt16LE(cursor + 10);
        let comp_size = buf.readUInt32LE(cursor + 20);
        let name_len = buf.readUInt16LE(cursor + 28);
        let extra_len = buf.readUInt16LE(cursor + 30);
        let comm_len = buf.readUInt16LE(cursor + 32);
        let lfh_offset = buf.readUInt32LE(cursor + 42);
        let fname = buf.toString("utf8", cursor + 46, cursor + 46 + name_len);

        cursor += 46 + name_len + extra_len + comm_len;
        if (fname !== target && fname !== member_name) continue;
        if (buf.readUInt32LE(lfh_offset) !== 0x04034b50) return null;

        let lfh_nlen = buf.readUInt16LE(lfh_offset + 26);
        let lfh_elen = buf.readUInt16LE(lfh_offset + 28);
        let data_start = lfh_offset + 30 + lfh_nlen + lfh_elen;
        let comp_slice = buf.subarray(data_start, data_start + comp_size);
        let raw_npy = (comp_method === 8) ? zlib.inflateRawSync(comp_slice) : comp_slice;

        if (raw_npy.length < 10 || raw_npy[0] !== 0x93) return null;
        let v_maj = raw_npy[6];
        let hdr_len = (v_maj === 1) ? raw_npy.readUInt16LE(8) : raw_npy.readUInt32LE(8);
        let hdr_start = (v_maj === 1) ? 10 : 12;
        let hdr_str = raw_npy.toString("latin1", hdr_start, hdr_start + hdr_len);
        let pay_off = hdr_start + hdr_len;
        let payload = raw_npy.subarray(pay_off);

        if (hdr_str.indexOf("f4") >= 0) {
          let copy_u8 = new Uint8Array(payload.byteLength);

          copy_u8.set(payload);
          return new Float32Array(copy_u8.buffer);
        }
        let u8_out = new Uint8Array(payload.byteLength);

        u8_out.set(payload);
        return u8_out;
      }

      //Return statement
      return null;
    }


    /**
     * Reads a big-endian float32 RGBA GeoPNG, returning either the full global array
     * (`arg1_n_or_indices` as number) or a subset at `valid_indices`.
     * @alias ViscountEpochHabitabilityIO.readFloat32Buffer
     *
     * @param {string} arg0_path
     * @param {number|Int32Array|Array<number>} arg1_n_or_indices
     *
     * @returns {Float32Array|null}
     */
    static readFloat32Buffer (arg0_path, arg1_n_or_indices) {
      //Convert from parameters
      let fp = arg0_path;
      let target = arg1_n_or_indices;

      //Guard clauses
      if (!fp || !fs.existsSync(fp) || !target) return null;

      //Function body
      let is_num = (typeof target === "number");
      let len = is_num ? target : target.length;
      let png = PNG.sync.read(fs.readFileSync(fp));
      let dv = new DataView(png.data.buffer, png.data.byteOffset, png.data.byteLength);
      let out = new Float32Array(len);

      for (let i = 0; i < len; i++) {
        let p4 = (is_num ? i : target[i])*4;

        if ((png.data[p4] | png.data[p4 + 1] | png.data[p4 + 2] | png.data[p4 + 3]) === 0) continue;
        let v = dv.getFloat32(p4, false);

        if (Number.isFinite(v)) out[i] = v;
      }

      //Return statement
      return out;
    }


    /** @alias ViscountEpochHabitabilityIO.readFloat32Global */
    static readFloat32Global (arg0_path, arg1_n_pixels) {
      return this.readFloat32Buffer(arg0_path, arg1_n_pixels);
    }


    /** @alias ViscountEpochHabitabilityIO.readFloat32Valid */
    static readFloat32Valid (arg0_path, arg1_valid_indices) {
      return this.readFloat32Buffer(arg0_path, arg1_valid_indices);
    }


    /**
     * Reads a big-endian uint32 RGBA GeoPNG (such as Köppen-Geiger `0..30`) into a `Uint8Array` on `valid_indices`.
     * @alias ViscountEpochHabitabilityIO.readUint32ByteValid
     *
     * @param {string} arg0_path
     * @param {Int32Array|Array<number>} arg1_valid_indices
     *
     * @returns {Uint8Array|null}
     */
    static readUint32ByteValid (arg0_path, arg1_valid_indices) {
      //Convert from parameters
      let fp = arg0_path;
      let v_idx = arg1_valid_indices;

      //Guard clauses
      if (!fp || !fs.existsSync(fp) || !v_idx) return null;

      //Function body
      let png = PNG.sync.read(fs.readFileSync(fp));
      let out = new Uint8Array(v_idx.length);

      for (let i = 0; i < v_idx.length; i++) out[i] = png.data[v_idx[i]*4 + 3];

      //Return statement
      return out;
    }


    /**
     * Resolves the bracketing year-tagged raster files and linear weight `w` in `arg0_dir`
     * matching `arg1_prefix<yr>[BC|AD]arg2_suffix`, preventing hard nearest-file cliffs across epochs.
     * @alias ViscountEpochHabitabilityIO.resolveBracketingYearFiles
     *
     * @param {string} arg0_dir
     * @param {string} arg1_prefix
     * @param {string} arg2_suffix
     * @param {number} arg3_year
     *
     * @returns {Object|null}
     */
    static resolveBracketingYearFiles (arg0_dir, arg1_prefix, arg2_suffix, arg3_year) {
      //Convert from parameters
      let dir = arg0_dir;
      let prefix = arg1_prefix;
      let suffix = arg2_suffix;
      let year = Number(arg3_year) || 0;

      //Guard clauses
      if (!dir || !fs.existsSync(dir)) return null;

      //Function body
      if (!global._viscount_dir_year_index) global._viscount_dir_year_index = new Map();
      let ikey = `${dir}|${prefix}|${suffix}`;
      let list = global._viscount_dir_year_index.get(ikey);

      if (!list) {
        list = [];
        let files = fs.readdirSync(dir);

        for (let i = 0; i < files.length; i++) {
          let fn = files[i];

          if (!fn.startsWith(prefix) || !fn.endsWith(suffix)) continue;
          let mid = fn.slice(prefix.length, fn.length - suffix.length);
          if (!/^-?\d+(?:BC|AD)?$/.test(mid)) continue;
          let y = NaN;

          if (mid.endsWith("BC")) y = -parseInt(mid.slice(0, -2), 10);
          else if (mid.endsWith("AD")) y = parseInt(mid.slice(0, -2), 10);
          else y = parseInt(mid, 10);

          if (Number.isFinite(y)) list.push({ fp: path.join(dir, fn), y: y });
        }
        list.sort(function (arg0_a, arg1_b) { return arg0_a.y - arg1_b.y; });
        global._viscount_dir_year_index.set(ikey, list);
      }
      if (list.length === 0) return null;
      if (year <= list[0].y) {
        return { fp0: list[0].fp, fp1: list[0].fp, w: 0.0, y0: list[0].y, y1: list[0].y };
      }
      let last = list[list.length - 1];

      if (year >= last.y) {
        return { fp0: last.fp, fp1: last.fp, w: 0.0, y0: last.y, y1: last.y };
      }
      for (let i = 0; i < list.length - 1; i++) {
        let a = list[i];
        let b = list[i + 1];

        if (year === a.y) return { fp0: a.fp, fp1: a.fp, w: 0.0, y0: a.y, y1: a.y };
        if (year === b.y) return { fp0: b.fp, fp1: b.fp, w: 0.0, y0: b.y, y1: b.y };
        if (year > a.y && year < b.y) {
          let w = (year - a.y)/Math.max(1, b.y - a.y);

          return { fp0: a.fp, fp1: b.fp, w: w, y0: a.y, y1: b.y };
        }
      }

      //Return statement
      return { fp0: last.fp, fp1: last.fp, w: 0.0, y0: last.y, y1: last.y };
    }


    /**
     * Resolves the closest year-tagged raster file in `arg0_dir` matching `arg1_prefix<yr>[BC|AD]arg2_suffix`.
     * @alias ViscountEpochHabitabilityIO.resolveClosestYearFile
     *
     * @param {string} arg0_dir
     * @param {string} arg1_prefix
     * @param {string} arg2_suffix
     * @param {number} arg3_year
     *
     * @returns {string|null}
     */
    static resolveClosestYearFile (arg0_dir, arg1_prefix, arg2_suffix, arg3_year) {
      //Convert from parameters
      let dir = arg0_dir;
      let prefix = arg1_prefix;
      let suffix = arg2_suffix;
      let year = Number(arg3_year) || 0;

      //Guard clauses
      if (!dir || !fs.existsSync(dir)) return null;

      //Function body
      if (!global._viscount_dir_year_index) global._viscount_dir_year_index = new Map();
      let ikey = `${dir}|${prefix}|${suffix}`;
      let list = global._viscount_dir_year_index.get(ikey);

      if (!list) {
        list = [];
        let files = fs.readdirSync(dir);

        for (let i = 0; i < files.length; i++) {
          let fn = files[i];

          if (!fn.startsWith(prefix) || !fn.endsWith(suffix)) continue;
          let mid = fn.slice(prefix.length, fn.length - suffix.length);
          if (!/^-?\d+(?:BC|AD)?$/.test(mid)) continue;
          let y = NaN;

          if (mid.endsWith("BC")) y = -parseInt(mid.slice(0, -2), 10);
          else if (mid.endsWith("AD")) y = parseInt(mid.slice(0, -2), 10);
          else y = parseInt(mid, 10);

          if (Number.isFinite(y)) list.push({ fp: path.join(dir, fn), y: y });
        }
        list.sort(function (arg0_a, arg1_b) { return arg0_a.y - arg1_b.y; });
        global._viscount_dir_year_index.set(ikey, list);
      }
      if (list.length === 0) return null;

      let best = list[0];
      let best_d = Math.abs(list[0].y - year);

      for (let i = 1; i < list.length; i++) {
        let d = Math.abs(list[i].y - year);

        if (d < best_d) {
          best_d = d;
          best = list[i];
        }
      }

      //Return statement
      return best.fp;
    }
  };
}

if (typeof module !== "undefined" && module.exports)
  module.exports = { ViscountEpochHabitabilityIO: global.ViscountEpochHabitabilityIO };
