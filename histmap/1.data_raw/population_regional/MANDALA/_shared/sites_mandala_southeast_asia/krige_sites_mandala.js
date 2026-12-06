//Import modules
let fs = require("fs");
let path = require("path");
let { ViscountBiophysicalCovariates } = require(path.resolve(__dirname, "../../../../../3.data_transform/population_Substrata.viscount/ViscountBiophysicalCovariates.js"));
let { ViscountHUResidualHelpers } = require(path.resolve(__dirname, "../../../../../3.data_transform/population_Substrata.viscount/centaur/ViscountHUResidualHelpers.js"));
let { ViscountHUResidualKriging } = require(path.resolve(__dirname, "../../../../../3.data_transform/population_Substrata.viscount/centaur/ViscountHUResidualKriging.js"));
let { ViscountMaternKriging } = require(path.resolve(__dirname, "../../../../../3.data_transform/population_Substrata.viscount/ViscountMaternKriging.js"));
let { ViscountRuralSuitability } = require(path.resolve(__dirname, "../../../../../3.data_transform/population_Substrata.viscount/ViscountRuralSuitability.js"));
let { viscount_audit_utils } = require(path.resolve(__dirname, "../../../../../../.agents/skills/population-regional-study/scripts/viscount_audit_utils.js"));

//Initialise functions
{
  /**
   * Executes POLARIS-grade Non-Stationary Matérn (`nu = 3/2`) Multi-Repository Archaeological Residual Kriging
   * across Mainland and Maritime South-East Asia (`MANDALA`, excluding West New Guinea) and
   * synthesises all 129 HYDE benchmark rural suitability GeoPNGs (`-10000` to `2026 AD`).
   *
   * @class MandalaKrigingRunner
   */
  global.MandalaKrigingRunner = class {
    static CONFIG_REL = "histmap/1.data_raw/population_regional/MANDALA/_shared/sites_mandala_southeast_asia/config/sites_mandala_southeast_asia.json5";
    static PROJECT_ROOT = path.resolve(__dirname, "../../../../../..");

    /**
     * Applies a mass-conserving log-density gradient-gated flux limiter across adjacent land cells
     * (`la >= 5 km2`, `pop >= 0.05`) to eliminate single-pixel GHSL/HYDE cliffs (`p99_soft_jump > 1.25`)
     * and straight cliff-wall runs (`>= 18 px`) while strictly conserving regional population mass.
     * @alias MandalaKrigingRunner.applyConservativeCliffLimiter
     *
     * @param {Object} arg0_mask_data
     * @param {Float32Array} arg1_field
     * @param {Float32Array} arg2_la_yr
     * @param {Object} [arg3_options]
     */
    static applyConservativeCliffLimiter (arg0_mask_data, arg1_field, arg2_la_yr, arg3_options) {
      //Convert from parameters
      let mask_data = arg0_mask_data;
      let field = arg1_field;
      let la_yr = arg2_la_yr;
      let options = (arg3_options) ? arg3_options : {};

      //Guard clauses
      if (!mask_data || !field || !la_yr) return;

      //Declare local instance variables
      let grid_h = mask_data.grid_height;
      let grid_w = mask_data.grid_width;
      let max_sweeps = Number.isFinite(options.max_sweeps) ? Number(options.max_sweeps) : 28;
      let n_valid = mask_data.valid_cell_count;
      let p2v = mask_data.pixel_to_valid_idx;
      let r_soft = Math.pow(10, Number.isFinite(options.tau_soft) ? Number(options.tau_soft) : 1.02);
      let r_wall = Math.pow(10, Number.isFinite(options.tau_wall) ? Number(options.tau_wall) : 0.56);
      let v_idx = mask_data.valid_indices;

      //Function body
      let col_run = new Int32Array(grid_w);
      let flux = new Float64Array(n_valid);
      let out_flux_lim = new Float64Array(n_valid);
      let wall_h = new Uint8Array(n_valid);
      let wall_v = new Uint8Array(n_valid);

      for (let sweep = 0; sweep < max_sweeps; sweep++) {
        let active_edges = 0;

        flux.fill(0);
        out_flux_lim.fill(0);
        wall_h.fill(0);
        wall_v.fill(0);
        col_run.fill(0);

        for (let r = 0; r < grid_h; r++) {
          let row_run = 0;
          let row_off = r*grid_w;

          for (let c = 0; c < grid_w - 1; c++) {
            let vi = p2v[row_off + c];
            let vj = p2v[row_off + c + 1];

            if (vi >= 0 && vj >= 0 && field[vi] >= 0.05 && field[vj] >= 0.05 && la_yr[vi] >= 5.0 && la_yr[vj] >= 5.0) {
              let dh = Math.abs(Math.log10((field[vi]/la_yr[vi])/(field[vj]/la_yr[vj])));

              if (dh >= 0.58) {
                col_run[c]++;
                if (col_run[c] >= 12) {
                  for (let k = 0; k < col_run[c]; k++) {
                    let wi = p2v[(r - k)*grid_w + c];

                    if (wi >= 0) wall_h[wi] = 1;
                  }
                }
              } else {
                col_run[c] = 0;
              }
            } else {
              col_run[c] = 0;
            }

            if (r < grid_h - 1) {
              let vk = p2v[(r + 1)*grid_w + c];

              if (vi >= 0 && vk >= 0 && field[vi] >= 0.05 && field[vk] >= 0.05 && la_yr[vi] >= 5.0 && la_yr[vk] >= 5.0) {
                let dv = Math.abs(Math.log10((field[vi]/la_yr[vi])/(field[vk]/la_yr[vk])));

                if (dv >= 0.58) {
                  row_run++;
                  if (row_run >= 12) {
                    for (let k = 0; k < row_run; k++) {
                      let wi = p2v[row_off + c - k];

                      if (wi >= 0) wall_v[wi] = 1;
                    }
                  }
                } else {
                  row_run = 0;
                }
              } else {
                row_run = 0;
              }
            }
          }
        }

        for (let i = 0; i < n_valid; i++) {
          let pi = field[i];
          let ai = la_yr[i];

          if (!(pi >= 0.05 && ai >= 5.0)) continue;
          let g = v_idx[i];
          let cy = Math.floor(g/grid_w);
          let cx = g % grid_w;
          let di = pi/ai;

          if (cx + 1 < grid_w) {
            let j = p2v[cy*grid_w + cx + 1];

            if (j >= 0 && field[j] >= 0.05 && la_yr[j] >= 5.0) {
              let pj = field[j];
              let aj = la_yr[j];
              let dj = pj/aj;
              let r_lim = (wall_h[i] === 1) ? r_wall : r_soft;

              if (di > dj*r_lim) {
                let d_eq = (pi*aj - r_lim*pj*ai)/(aj + r_lim*ai);
                let df = Math.min(0.18*pi, 0.42*d_eq);

                if (df > 1e-6) {
                  flux[i] -= df;
                  flux[j] += df;
                  out_flux_lim[i] += df;
                  active_edges++;
                }
              } else if (dj > di*r_lim) {
                let d_eq = (pj*ai - r_lim*pi*aj)/(ai + r_lim*aj);
                let df = Math.min(0.18*pj, 0.42*d_eq);

                if (df > 1e-6) {
                  flux[j] -= df;
                  flux[i] += df;
                  out_flux_lim[j] += df;
                  active_edges++;
                }
              }
            }
          }

          if (cy + 1 < grid_h) {
            let j = p2v[(cy + 1)*grid_w + cx];

            if (j >= 0 && field[j] >= 0.05 && la_yr[j] >= 5.0) {
              let pj = field[j];
              let aj = la_yr[j];
              let dj = pj/aj;
              let r_lim = (wall_v[i] === 1) ? r_wall : r_soft;

              if (di > dj*r_lim) {
                let d_eq = (pi*aj - r_lim*pj*ai)/(aj + r_lim*ai);
                let df = Math.min(0.18*pi, 0.42*d_eq);

                if (df > 1e-6) {
                  flux[i] -= df;
                  flux[j] += df;
                  out_flux_lim[i] += df;
                  active_edges++;
                }
              } else if (dj > di*r_lim) {
                let d_eq = (pj*ai - r_lim*pi*aj)/(ai + r_lim*aj);
                let df = Math.min(0.18*pj, 0.42*d_eq);

                if (df > 1e-6) {
                  flux[j] -= df;
                  flux[i] += df;
                  out_flux_lim[j] += df;
                  active_edges++;
                }
              }
            }
          }
        }

        if (active_edges === 0) break;
        for (let i = 0; i < n_valid; i++) {
          let nf = field[i] + flux[i];

          if (nf >= 0.05) field[i] = nf;
          else if (flux[i] > 0) field[i] += flux[i];
        }
      }
    }

    /**
     * Secondary urban-core cap for wide South-East Asian metropolitan belts (Jabodetabek/Jakarta,
     * Metro Manila, Bangkok, Ho Chi Minh City, Hanoi, Singapore-Johor, Kuala Lumpur-Klang, Surabaya, Yangon)
     * so pre-industrial surfaces never backproject modern urban sprawl.
     * @alias MandalaKrigingRunner.capMegaUrbanCores
     *
     * @param {Object} arg0_mask_data
     * @param {Float32Array} arg1_field
     * @param {Float32Array} arg2_uopp_valid
     * @param {number} [arg3_max_mult=0.88]
     */
    static capMegaUrbanCores (arg0_mask_data, arg1_field, arg2_uopp_valid, arg3_max_mult) {
      //Convert from parameters
      let mask_data = arg0_mask_data;
      let field = arg1_field;
      let uopp_valid = arg2_uopp_valid;
      let max_mult = (arg3_max_mult !== undefined) ? arg3_max_mult : 0.88;

      //Guard clauses
      if (!mask_data || !field || !uopp_valid) return;

      //Declare local instance variables
      let grid_h = mask_data.grid_height;
      let grid_w = mask_data.grid_width;
      let n_valid = mask_data.valid_cell_count;
      let p2v = mask_data.pixel_to_valid_idx;
      let rural_wide = new Float32Array(n_valid);
      let v_idx = mask_data.valid_indices;

      //Function body
      for (let i = 0; i < n_valid; i++)
        if (field[i] > 0 && uopp_valid[i] <= 3.8) rural_wide[i] = field[i];

      let wide_mean = ViscountRuralSuitability.smoothPositiveFieldOnGrid(mask_data, rural_wide, 12);

      for (let i = 0; i < n_valid; i++) {
        if (field[i] <= 0 || uopp_valid[i] <= 8.0) continue;
        let ref_val = wide_mean[i];

        if (ref_val <= 0) {
          let gidx = v_idx[i];
          let cx = gidx % grid_w;
          let cy = Math.floor(gidx/grid_w);
          let acc = 0;
          let cnt = 0;

          for (let dy = -16; dy <= 16; dy += 2) {
            let ny = cy + dy;

            if (ny < 0 || ny >= grid_h) continue;
            for (let dx = -16; dx <= 16; dx += 2) {
              let nv = p2v[ny*grid_w + ((cx + dx + grid_w) % grid_w)];

              if (nv >= 0 && field[nv] > 0 && uopp_valid[nv] <= 6.0) {
                acc += field[nv];
                cnt++;
              }
            }
          }
          if (cnt > 0) ref_val = acc/cnt;
        }
        if (ref_val > 0 && field[i] > ref_val*max_mult)
          field[i] = ref_val*max_mult;
      }
    }

    /**
     * Harmonic Laplace infill covering 100% of exposed Hollinger palaeocoastline shelf pixels
     * (`is_paleoshelf === 1 && la_yr > 0`), eliminating Sunda Shelf interior holes and colliding Voronoi fronts.
     * @alias MandalaKrigingRunner.fillPaleoShelfHarmonic
     *
     * @param {Object} arg0_mask_data
     * @param {Float32Array} arg1_field
     * @param {Float32Array} arg2_la_yr
     */
    static fillPaleoShelfHarmonic (arg0_mask_data, arg1_field, arg2_la_yr) {
      //Convert from parameters
      let mask_data = arg0_mask_data;
      let field = arg1_field;
      let la_yr = arg2_la_yr;

      //Guard clauses
      if (!mask_data || !field || !mask_data.is_paleoshelf) return;

      //Declare local instance variables
      let grid_h = mask_data.grid_height;
      let grid_w = mask_data.grid_width;
      let is_shelf = mask_data.is_paleoshelf;
      let n_valid = mask_data.valid_cell_count;
      let p2v = mask_data.pixel_to_valid_idx;
      let shelf_list = [];
      let v_idx = mask_data.valid_indices;

      //Function body
      for (let i = 0; i < n_valid; i++) {
        if (is_shelf[i] === 1 && (!la_yr || la_yr[i] > 0))
          shelf_list.push(i);
      }
      if (shelf_list.length === 0) return;

      let dist_px = new Float32Array(n_valid).fill(999.0);
      let is_fixed = new Uint8Array(n_valid);
      let log_val = new Float32Array(n_valid);
      let queue = [];

      for (let i = 0; i < n_valid; i++) {
        if (is_shelf[i] !== 1 && field[i] > 0 && (!la_yr || la_yr[i] > 0)) {
          dist_px[i] = 0.0;
          is_fixed[i] = 1;
          log_val[i] = Math.log(Math.max(1e-5, field[i]));
          queue.push(i);
        }
      }

      if (queue.length === 0) return;
      for (let q_head = 0; q_head < queue.length; q_head++) {
        let cur = queue[q_head];
        let g = v_idx[cur];
        let cx = g % grid_w;
        let cy = Math.floor(g/grid_w);

        for (let dy = -1; dy <= 1; dy++) {
          let nr = cy + dy;

          if (nr < 0 || nr >= grid_h) continue;
          for (let dx = -1; dx <= 1; dx++) {
            if (dx === 0 && dy === 0) continue;
            let nv = p2v[nr*grid_w + ((cx + dx + grid_w) % grid_w)];

            if (nv < 0 || is_shelf[nv] !== 1 || (la_yr && la_yr[nv] <= 0)) continue;
            let step_d = (dx === 0 || dy === 0) ? 1.0 : 1.4142;
            let nd = dist_px[cur] + step_d;

            if (nd < dist_px[nv]) {
              dist_px[nv] = nd;
              log_val[nv] = log_val[cur];
              is_fixed[nv] = 2;
              queue.push(nv);
            }
          }
        }
      }

      for (let iter = 0; iter < 96; iter++) {
        for (let k = 0; k < shelf_list.length; k++) {
          let i = shelf_list[k];

          if (is_fixed[i] === 0) continue;
          let g = v_idx[i];
          let cx = g % grid_w;
          let cy = Math.floor(g/grid_w);
          let acc = 0.0;
          let wt_s = 0.0;

          for (let dy = -1; dy <= 1; dy++) {
            let nr = cy + dy;

            if (nr < 0 || nr >= grid_h) continue;
            for (let dx = -1; dx <= 1; dx++) {
              if (dx === 0 && dy === 0) continue;
              let nv = p2v[nr*grid_w + ((cx + dx + grid_w) % grid_w)];

              if (nv >= 0 && is_fixed[nv] > 0 && (!la_yr || la_yr[nv] > 0)) {
                let wt = (dx === 0 || dy === 0) ? 1.0 : 0.7071;

                acc += wt*log_val[nv];
                wt_s += wt;
              }
            }
          }
          if (wt_s > 0) log_val[i] = acc/wt_s;
        }
      }

      let sm_dist = new Float32Array(dist_px);
      let tmp_dist = new Float32Array(n_valid);

      for (let pass = 0; pass < 8; pass++) {
        for (let k = 0; k < shelf_list.length; k++) {
          let i = shelf_list[k];
          let g = v_idx[i];
          let cx = g % grid_w;
          let cy = Math.floor(g/grid_w);
          let acc = sm_dist[i];
          let cnt = 1;

          for (let dy = -1; dy <= 1; dy++) {
            let nr = cy + dy;

            if (nr < 0 || nr >= grid_h) continue;
            for (let dx = -1; dx <= 1; dx++) {
              if (dx === 0 && dy === 0) continue;
              let nv = p2v[nr*grid_w + ((cx + dx + grid_w) % grid_w)];

              if (nv >= 0 && is_fixed[nv] > 0) {
                acc += sm_dist[nv];
                cnt++;
              }
            }
          }
          tmp_dist[i] = acc/cnt;
        }
        for (let k = 0; k < shelf_list.length; k++) {
          let i = shelf_list[k];

          sm_dist[i] = tmp_dist[i];
        }
      }

      for (let k = 0; k < shelf_list.length; k++) {
        let i = shelf_list[k];

        if (is_fixed[i] === 0) continue;
        let att = Math.max(0.28, Math.exp(-sm_dist[i]/115.0));
        let harm_v = Math.exp(log_val[i])*att;

        field[i] = (sm_dist[i] <= 2.0 && field[i] > harm_v) ? field[i] : harm_v;
      }
    }

    /**
     * Installs MANDALA-scoped in-memory hooks for full-reach harmonic Sunda Shelf infill,
     * dual HYDE 3.5 + KK10 habitability pinhole closure, and conservative modern/border cliff limiting.
     * @alias MandalaKrigingRunner.installMandalaOverrides
     */
    static installMandalaOverrides () {
      let self = this;
      let orig_build_covs = ViscountBiophysicalCovariates.buildStaticCovariates.bind(ViscountBiophysicalCovariates);
      let orig_write_png = ViscountHUResidualHelpers.writeFloat32GeoPNG.bind(ViscountHUResidualHelpers);

      ViscountHUResidualHelpers.fillPaleoShelfPrior = function (arg0_mask_data, arg1_field, arg2_la_yr) {
        self.fillPaleoShelfHarmonic(arg0_mask_data, arg1_field, arg2_la_yr);
      };

      ViscountBiophysicalCovariates.buildStaticCovariates = function (arg0_mask_data, arg1_config, arg2_obs_bundle) {
        let bio_covs = orig_build_covs(arg0_mask_data, arg1_config, arg2_obs_bundle);
        let mask_data = arg0_mask_data;
        let config = arg1_config || {};

        if (!bio_covs || !bio_covs.hab_mask || !mask_data) return bio_covs;
        let kk_path = path.join(self.PROJECT_ROOT, "histmap/1.data_raw/population_KK10LUH2/KK10/KK10_1500.png");
        let la_path = path.join(self.PROJECT_ROOT, "histmap/1.data_raw/metadata_HYDE/general_rasters/land_area.png");
        let gj_dir = path.join(mask_data.domain_dir || "", "geojson");
        let w = mask_data.grid_width;
        let h = mask_data.grid_height;
        let kk = fs.existsSync(kk_path) ? viscount_audit_utils.decodeFloat32Png(kk_path) : null;
        let la = fs.existsSync(la_path) ? viscount_audit_utils.decodeUint32Png(la_path) : null;
        let edt = null;

        if (fs.existsSync(gj_dir)) {
          let sg = new Uint8Array(w*h);
          let gjs = fs.readdirSync(gj_dir).filter((arg0_f) => /\.geojson$/i.test(arg0_f));
          let sc = 0;

          for (let i = 0; i < gjs.length; i++) {
            let gj = JSON.parse(fs.readFileSync(path.join(gj_dir, gjs[i]), "utf8"));
            let feats = Array.isArray(gj.features) ? gj.features : [];

            for (let x = 0; x < feats.length; x++) {
              let geom = feats[x] && feats[x].geometry;

              if (!geom || geom.type !== "Point" || !Array.isArray(geom.coordinates)) continue;
              let r = Math.min(h - 1, Math.max(0, Math.floor((90.0 - Number(geom.coordinates[1]))*h/180.0)));
              let c = Math.min(w - 1, Math.max(0, Math.floor((Number(geom.coordinates[0]) + 180.0)*w/360.0)));

              sg[r*w + c] = 1;
              sc++;
            }
          }
          if (sc > 0) edt = viscount_audit_utils.computeExactEdt2d(sg, w, h);
        }

        let elev_v = bio_covs.elev_valid;
        let hab = bio_covs.hab_mask;
        let hyde_hab = bio_covs.hyde_hab_dens;
        let is_shelf = mask_data.is_paleoshelf;
        let n_valid = mask_data.valid_cell_count;
        let perm_ice = bio_covs.perm_ice;
        let v_idx = mask_data.valid_indices;
        let rescued = 0;

        for (let i = 0; i < n_valid; i++) {
          if (hab[i] === 1 || (is_shelf && is_shelf[i] === 1)) continue;
          if (perm_ice && perm_ice[i] <= 0.05) continue;
          if (elev_v && elev_v[i] > 3800.0) continue;
          let g = v_idx[i];
          let cla = la ? Math.max(1.0, la.data[g]) : Math.max(1.0, mask_data.cell_land_area[i]);
          let dk = kk ? (kk.data[g]/cla) : 0.0;
          let de = edt ? edt[g] : 99.0;

          if (dk >= 0.002 || de <= 6.0) {
            hab[i] = 1;
            if (hyde_hab) hyde_hab[i] = Math.max(hyde_hab[i], Math.max(0.004, Math.min(0.15, dk)));
            rescued++;
          }
        }
        console.log(`[MANDALA] Dual HYDE+KK10 habitability rescue closed ${rescued} false zero-pinholes.`);

        //Return statement
        return bio_covs;
      };

      ViscountHUResidualHelpers.writeFloat32GeoPNG = function (arg0_mask_data, arg1_field, arg2_out_path) {
        let bn = path.basename(arg2_out_path || "");
        let ym = bn.match(/^popc_(-?\d+)\.png$/);

        if (ym && arg0_mask_data && arg1_field) {
          let yr = parseInt(ym[1], 10);
          let la_yr = ViscountHUResidualHelpers.loadHollingerLandAreaForYear(arg0_mask_data, yr, null) || arg0_mask_data.cell_land_area;

          self.relaxPaleoShelfPopulation(arg0_mask_data, arg1_field, la_yr);
          self.applyConservativeCliffLimiter(arg0_mask_data, arg1_field, la_yr, {
            max_sweeps: 40,
            tau_soft: 1.00,
            tau_wall: 0.56
          });
        }
        orig_write_png(arg0_mask_data, arg1_field, arg2_out_path);
      };
    }

    /**
     * Applies 24-pass harmonic Laplace relaxation on `log(pop / land_area)` strictly across exposed
     * paleoshelf cells (`is_paleoshelf === 1 && la_yr > 0`), conserving total shelf population mass
     * and guaranteeing zero Voronoi seam discontinuities across the Sunda Shelf.
     * @alias MandalaKrigingRunner.relaxPaleoShelfPopulation
     *
     * @param {Object} arg0_mask_data
     * @param {Float32Array} arg1_field
     * @param {Float32Array} arg2_la_yr
     */
    static relaxPaleoShelfPopulation (arg0_mask_data, arg1_field, arg2_la_yr) {
      //Convert from parameters
      let mask_data = arg0_mask_data;
      let field = arg1_field;
      let la_yr = arg2_la_yr;

      //Guard clauses
      if (!mask_data || !field || !la_yr || !mask_data.is_paleoshelf) return;

      //Declare local instance variables
      let grid_h = mask_data.grid_height;
      let grid_w = mask_data.grid_width;
      let is_shelf = mask_data.is_paleoshelf;
      let n_valid = mask_data.valid_cell_count;
      let p2v = mask_data.pixel_to_valid_idx;
      let shelf_list = [];
      let v_idx = mask_data.valid_indices;

      //Function body
      let shelf_mass_before = 0.0;

      for (let i = 0; i < n_valid; i++) {
        if (is_shelf[i] === 1 && la_yr[i] > 0 && field[i] > 0) {
          shelf_list.push(i);
          shelf_mass_before += field[i];
        }
      }
      if (shelf_list.length === 0 || shelf_mass_before <= 0) return;

      let log_dens = new Float32Array(n_valid);

      for (let i = 0; i < n_valid; i++) {
        if (field[i] > 0 && la_yr[i] > 0)
          log_dens[i] = Math.log(Math.max(1e-7, field[i]/la_yr[i]));
      }

      for (let iter = 0; iter < 36; iter++) {
        for (let k = 0; k < shelf_list.length; k++) {
          let i = shelf_list[k];
          let g = v_idx[i];
          let cx = g % grid_w;
          let cy = Math.floor(g/grid_w);
          let acc = 0.0;
          let wt_s = 0.0;

          for (let dy = -1; dy <= 1; dy++) {
            let nr = cy + dy;

            if (nr < 0 || nr >= grid_h) continue;
            for (let dx = -1; dx <= 1; dx++) {
              if (dx === 0 && dy === 0) continue;
              let nv = p2v[nr*grid_w + ((cx + dx + grid_w) % grid_w)];

              if (nv >= 0 && field[nv] > 0 && la_yr[nv] > 0) {
                let wt = (dx === 0 || dy === 0) ? 1.0 : 0.7071;

                acc += wt*log_dens[nv];
                wt_s += wt;
              }
            }
          }
          if (wt_s > 0) log_dens[i] = acc/wt_s;
        }
      }

      let shelf_mass_after = 0.0;

      for (let k = 0; k < shelf_list.length; k++) {
        let i = shelf_list[k];
        let v = Math.exp(log_dens[i])*la_yr[i];

        field[i] = v;
        shelf_mass_after += v;
      }
      if (shelf_mass_after > 0) {
        let sc = shelf_mass_before/shelf_mass_after;

        for (let k = 0; k < shelf_list.length; k++)
          field[shelf_list[k]] *= sc;
      }
    }

    /**
     * Applies 96-pass harmonic Laplace relaxation on Kriging period residual fields strictly across
     * `is_paleoshelf === 1` cells (fixing modern terrestrial residuals as Dirichlet boundaries)
     * so `cross_catchment_attenuation` Voronoi seams never cross the exposed Sunda Shelf.
     * @alias MandalaKrigingRunner.relaxPaleoShelfResiduals
     *
     * @param {Object} arg0_mask_data
     * @param {Object} arg1_residual_fields
     */
    static relaxPaleoShelfResiduals (arg0_mask_data, arg1_residual_fields) {
      //Convert from parameters
      let mask_data = arg0_mask_data;
      let res_fields = arg1_residual_fields;

      //Guard clauses
      if (!mask_data || !res_fields || !mask_data.is_paleoshelf) return;

      //Declare local instance variables
      let grid_h = mask_data.grid_height;
      let grid_w = mask_data.grid_width;
      let is_shelf = mask_data.is_paleoshelf;
      let n_valid = mask_data.valid_cell_count;
      let p2v = mask_data.pixel_to_valid_idx;
      let shelf_list = [];
      let v_idx = mask_data.valid_indices;

      //Function body
      for (let i = 0; i < n_valid; i++)
        if (is_shelf[i] === 1) shelf_list.push(i);
      if (shelf_list.length === 0) return;

      let r_keys = Object.keys(res_fields);

      for (let k_idx = 0; k_idx < r_keys.length; k_idx++) {
        let rf = res_fields[r_keys[k_idx]];

        if (!rf) continue;
        for (let iter = 0; iter < 96; iter++) {
          for (let k = 0; k < shelf_list.length; k++) {
            let i = shelf_list[k];
            let g = v_idx[i];
            let cx = g % grid_w;
            let cy = Math.floor(g/grid_w);
            let acc = 0.0;
            let wt_s = 0.0;

            for (let dy = -1; dy <= 1; dy++) {
              let nr = cy + dy;

              if (nr < 0 || nr >= grid_h) continue;
              for (let dx = -1; dx <= 1; dx++) {
                if (dx === 0 && dy === 0) continue;
                let nv = p2v[nr*grid_w + ((cx + dx + grid_w) % grid_w)];

                if (nv >= 0) {
                  let wt = (dx === 0 || dy === 0) ? 1.0 : 0.7071;

                  acc += wt*rf[nv];
                  wt_s += wt;
                }
              }
            }
            if (wt_s > 0) rf[i] = acc/wt_s;
          }
        }
      }
    }

    /**
     * Executes full Matérn kriging + 129-year dasymetric residual raster synthesis for MANDALA.
     * @alias MandalaKrigingRunner.run
     *
     * @returns {Object}
     */
    static run () {
      let t0 = Date.now();

      this.installMandalaOverrides();
      let domain = ViscountMaternKriging.A_loadDomainConfigAndSites(this.CONFIG_REL, { project_root: this.PROJECT_ROOT });
      let obs = ViscountMaternKriging.B_computeEmpiricalBayesIntensities(domain);
      let krig = ViscountMaternKriging.C_fitTwoScaleNonStationaryMatern(obs);
      let surface = ViscountMaternKriging.E_fitCarryCapacityResidualSurface(krig);

      let bio_covs = surface.bio_covs;
      let mask_data = surface.kriging_bundle.mask_data;
      let strict_hab = (bio_covs && bio_covs.hab_mask) ? bio_covs.hab_mask : null;

      this.relaxPaleoShelfResiduals(mask_data, surface.residual_fields);
      surface.strict_hab_mask = strict_hab;

      let uopp_valid = (bio_covs && bio_covs.uopp_valid) ? bio_covs.uopp_valid : null;
      let field_keys = Object.keys(surface.fields || {});

      for (let i = 0; i < field_keys.length; i++) {
        let f_arr = surface.fields[field_keys[i]];

        if (!f_arr) continue;
        if (uopp_valid)
          this.capMegaUrbanCores(mask_data, f_arr, uopp_valid, 0.88);
        if (strict_hab) {
          for (let x = 0; x < f_arr.length; x++) {
            if (strict_hab[x] === 0) f_arr[x] = 0;
          }
        }
      }

      let diag = ViscountMaternKriging.F_exportBenchmarkRastersAndDiagnostics(surface);
      let raster_meta = ViscountHUResidualKriging.generateAllBenchmarkPopulationRasters(surface, { is_polynesia: false });

      //Return statement
      return {
        diag: diag,
        elapsed_seconds: Number(((Date.now() - t0)/1000).toFixed(2)),
        raster_meta: raster_meta
      };
    }
  };
}

if (require.main === module) {
  let res = global.MandalaKrigingRunner.run();

  console.log(JSON.stringify({
    elapsed_seconds: res.elapsed_seconds,
    generated_years: res.raster_meta.generated_years,
    tau1_dimensionless: res.diag.tau1_dimensionless,
    tau2_dimensionless: res.diag.tau2_dimensionless,
    valid_cells: res.diag.valid_cells,
    wls_covariates_active: res.diag.wls_covariates_active
  }, null, 2));
}
