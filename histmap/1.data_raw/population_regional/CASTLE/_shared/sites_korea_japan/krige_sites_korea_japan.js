//Import modules
let fs = require("fs");
let path = require("path");
let { PNG } = require("pngjs");
let { ViscountBiophysicalCovariates } = require(path.resolve(__dirname, "../../../../../3.data_transform/population_Substrata.viscount/ViscountBiophysicalCovariates.js"));
let { ViscountHUResidualHelpers } = require(path.resolve(__dirname, "../../../../../3.data_transform/population_Substrata.viscount/centaur/ViscountHUResidualHelpers.js"));
let { ViscountHUResidualKriging } = require(path.resolve(__dirname, "../../../../../3.data_transform/population_Substrata.viscount/centaur/ViscountHUResidualKriging.js"));
let { ViscountMaternKriging } = require(path.resolve(__dirname, "../../../../../3.data_transform/population_Substrata.viscount/ViscountMaternKriging.js"));
let { ViscountRuralSuitability } = require(path.resolve(__dirname, "../../../../../3.data_transform/population_Substrata.viscount/ViscountRuralSuitability.js"));

//Initialise functions
{
  /**
   * Executes POLARIS-grade Non-Stationary Matérn (`nu = 3/2`) Multi-Registry Archaeological Residual Kriging
   * across the Korean Peninsula and Japanese Archipelago (`CASTLE`) and synthesises all 128 HYDE benchmark
   * rural suitability GeoPNGs (`-10000` to `2025 AD`) using 5-arcminute biophysical covariates and urban-masked HYDE.
   *
   * @class KoreaJapanKrigingRunner
   */
  global.KoreaJapanKrigingRunner = class {
    static CONFIG_REL = "histmap/1.data_raw/population_regional/CASTLE/_shared/sites_korea_japan/config/sites_korea_japan.json5";
    static PROJECT_ROOT = path.resolve(__dirname, "../../../../../..");

    /**
     * Step A: Fits two-scale Matérn kriging + dasymetric carry-capacity residual surfaces, applies urban/cliff
     * conditioning, and exports the 9 kriged period GeoPNGs (`1.kriged_rasters/*.png`) and diagnostics.
     * @alias KoreaJapanKrigingRunner.A_fitAndExportKrigedFields
     *
     * @returns {Object}
     */
    static A_fitAndExportKrigedFields () {
      let domain = ViscountMaternKriging.A_loadDomainConfigAndSites(this.CONFIG_REL, { project_root: this.PROJECT_ROOT });
      let obs = ViscountMaternKriging.B_computeEmpiricalBayesIntensities(domain);
      let krig = ViscountMaternKriging.C_fitTwoScaleNonStationaryMatern(obs);
      let surface = ViscountMaternKriging.E_fitCarryCapacityResidualSurface(krig);

      let bio_covs = surface.bio_covs;
      let mask_data = surface.kriging_bundle.mask_data;
      let strict_hab = (bio_covs && bio_covs.hab_mask) ? bio_covs.hab_mask : null;

      surface.strict_hab_mask = strict_hab;

      let uopp_valid = (bio_covs && bio_covs.uopp_valid) ? bio_covs.uopp_valid : null;
      let field_keys = Object.keys(surface.fields || {});

      for (let i = 0; i < field_keys.length; i++) {
        let fk = field_keys[i];
        let f_arr = surface.fields[fk];

        if (!f_arr) continue;
        if (uopp_valid && fk.indexOf("08_") !== 0 && fk.indexOf("09_") !== 0)
          this.capMetroUrbanCores(mask_data, f_arr, uopp_valid, 0.95);
        if (strict_hab) {
          for (let x = 0; x < f_arr.length; x++) {
            if (strict_hab[x] === 0) f_arr[x] = 0;
          }
        }
        this.C_moderateSinglePixelCliffs(mask_data, f_arr, null, {
          damping: 0.20,
          max_step_log10: 0.96,
          min_area: 1.0,
          min_val: 0.01,
          passes: 16
        });
      }

      let diag = ViscountMaternKriging.F_exportBenchmarkRastersAndDiagnostics(surface);

      surface.fields = null;

      //Return statement
      return { diag: diag, surface: surface };
    }


    /**
     * Step B: Delegates to the unified Viscount dasymetric residual kriging engine (`ViscountHUResidualKriging`)
     * to emit all 128 HYDE benchmark population rasters (`2.population_rasters/popc_<year>.png`), then applies
     * Hollinger-land-area-aware mass-conserving single-pixel cliff moderation on each generated population raster.
     * @alias KoreaJapanKrigingRunner.B_generatePopulationRasters
     *
     * @param {Object} arg0_surface_bundle
     *
     * @returns {Object}
     */
    static B_generatePopulationRasters (arg0_surface_bundle) {
      //Convert from parameters
      let surface = arg0_surface_bundle;

      //Declare local instance variables
      let bio_covs = surface.bio_covs || {};
      let cfg = surface.kriging_bundle.config || {};
      let la_cache = new Map();
      let mask_data = surface.kriging_bundle.mask_data;
      let n_valid = mask_data.valid_cell_count;
      let valid_indices = mask_data.valid_indices;
      let years_all = (cfg.kriging_config && Array.isArray(cfg.kriging_config.all_hyde_years)) ?
        cfg.kriging_config.all_hyde_years.slice() : [];

      //Function body
      global._cached_viscount_asc_grids = null;
      if (ViscountBiophysicalCovariates._uopp_cache && typeof ViscountBiophysicalCovariates._uopp_cache.clear === "function")
        ViscountBiophysicalCovariates._uopp_cache.clear();
      let dv_buf = new ArrayBuffer(4);
      let dv = new DataView(dv_buf);
      let field = new Float32Array(n_valid);
      let png_opts = global.ViscountKrigingGPU ?
        ViscountKrigingGPU.getFastPNGWriteOptions() :
        { colorType: 6, deflateLevel: 1, filterType: 0 };
      let post_1930_pruned = false;
      let raster_meta = null;
      let shared_png = new PNG({ colorType: 6, height: mask_data.grid_height, width: mask_data.grid_width });

      if (years_all.length === 0)
        raster_meta = ViscountHUResidualKriging.generateAllBenchmarkPopulationRasters(surface, { is_polynesia: false });
      else {
        let idx = 0;

        while (idx < years_all.length) {
          let step = (years_all[idx] >= 1975) ? 2 : 8;
          let batch = years_all.slice(idx, idx + step);

          idx += step;
          if (!post_1930_pruned && batch[0] > 1935) {
            post_1930_pruned = true;
            if (surface.kriging_bundle) {
              surface.kriging_bundle.kriging_models = null;
              if (surface.kriging_bundle.obs_bundle) surface.kriging_bundle.obs_bundle.obs_list = null;
            }
            if (bio_covs) {
              bio_covs._centaur_micro_dasy = null;
              bio_covs.dist_catch_px = null;
              bio_covs.dist_site_px = null;
              bio_covs.elev_valid = null;
              bio_covs.forest_valid = null;
              bio_covs.slope_valid = null;
              bio_covs.tri_valid = null;
              bio_covs.u_coastal = null;
              bio_covs.u_eco = null;
              bio_covs.u_fluvial = null;
              bio_covs.u_nat = null;
            }
            if (surface.hab_cache)
              ViscountHUResidualHelpers.trimRasterCache(surface.hab_cache, 2, 1);
          }

          raster_meta = ViscountHUResidualKriging.generateAllBenchmarkPopulationRasters(surface, {
            is_polynesia: false,
            only_years: batch
          });
          if (surface.hab_cache)
            ViscountHUResidualHelpers.trimRasterCache(surface.hab_cache, 2, 1);
          if (typeof global.gc === "function") global.gc();
          if (raster_meta && raster_meta.out_dir && fs.existsSync(raster_meta.out_dir)) {
            for (let i = 0; i < batch.length; i++) {
              let yr = batch[i];
              let fp = path.join(raster_meta.out_dir, `popc_${yr}.png`);

              if (!fs.existsSync(fp)) continue;
              let png = PNG.sync.read(fs.readFileSync(fp));

              field.fill(0);
              for (let x = 0; x < n_valid; x++) {
                let px = valid_indices[x]*4;

                if ((png.data[px] | png.data[px + 1] | png.data[px + 2] | png.data[px + 3]) === 0) continue;
                dv.setUint8(0, png.data[px]);
                dv.setUint8(1, png.data[px + 1]);
                dv.setUint8(2, png.data[px + 2]);
                dv.setUint8(3, png.data[px + 3]);
                let v = dv.getFloat32(0, false);

                if (Number.isFinite(v) && v > 0) field[x] = v;
              }
              png = null;
              ViscountHUResidualHelpers.trimRasterCache(la_cache, 2, 1);
              let la_yr = ViscountHUResidualHelpers.loadHollingerLandAreaForYear(mask_data, yr, la_cache) || mask_data.cell_land_area;

              this.C_moderateSinglePixelCliffs(mask_data, field, la_yr, {
                damping: 0.20,
                max_step_log10: (yr >= 1950) ? 0.75 : 0.92,
                min_area: 5.0,
                min_val: 0.01,
                passes: (yr >= 1950) ? 20 : 16
              });
              if (bio_covs.perm_ice) {
                for (let x = 0; x < n_valid; x++)
                  if (bio_covs.perm_ice[x] <= 0.05) field[x] = 0;
              }
              shared_png.data.fill(0);
              for (let x = 0; x < n_valid; x++) {
                if (field[x] > 0) {
                  let px = valid_indices[x]*4;

                  dv.setFloat32(0, field[x], false);
                  shared_png.data[px] = dv.getUint8(0);
                  shared_png.data[px + 1] = dv.getUint8(1);
                  shared_png.data[px + 2] = dv.getUint8(2);
                  shared_png.data[px + 3] = dv.getUint8(3);
                }
              }
              let out_buf = PNG.sync.write(shared_png, png_opts);

              fs.writeFileSync(fp, out_buf);
              out_buf = null;
            }
          }
          if (typeof global.gc === "function") {
            global.gc();
            global.gc();
          }
        }
      }

      //Return statement
      return raster_meta;
    }


    /**
     * Step C: Applies strictly mass-conserving, edge-selective log-density cliff moderation on active valid cells
     * exceeding `max_step_log10` against 4-neighbours, healing coastal HYDE-zero dropouts and isolated mountain-plain
     * spikes without modifying non-cliff fluvial/topographic detail or leaking into zero/uninhabitable cells.
     * @alias KoreaJapanKrigingRunner.C_moderateSinglePixelCliffs
     *
     * @param {Object} arg0_mask_data
     * @param {Float32Array} arg1_field
     * @param {Float32Array|null} arg2_land_area
     * @param {Object} [arg3_options]
     */
    static C_moderateSinglePixelCliffs (arg0_mask_data, arg1_field, arg2_land_area, arg3_options) {
      //Convert from parameters
      let mask_data = arg0_mask_data;
      let field = arg1_field;
      let land_area = arg2_land_area || null;
      let options = (arg3_options) ? arg3_options : {};

      //Guard clauses
      if (!mask_data || !field) return;

      //Declare local instance variables
      let active = new Uint8Array(mask_data.valid_cell_count);
      let damping = Number.isFinite(options.damping) ? Number(options.damping) : 0.28;
      let grid_h = mask_data.grid_height;
      let grid_w = mask_data.grid_width;
      let log_d = new Float32Array(mask_data.valid_cell_count);
      let max_step = Number.isFinite(options.max_step_log10) ? Number(options.max_step_log10) : 0.96;
      let min_area = Number.isFinite(options.min_area) ? Number(options.min_area) : 5.0;
      let min_val = Number.isFinite(options.min_val) ? Number(options.min_val) : 0.01;
      let n_valid = mask_data.valid_cell_count;
      let orig_mass = 0;
      let p2v = mask_data.pixel_to_valid_idx;
      let passes = Number.isFinite(options.passes) ? Math.max(1, Math.round(options.passes)) : 12;
      let v_idx = mask_data.valid_indices;

      //Function body
      for (let i = 0; i < n_valid; i++) {
        let v = field[i];
        let a = land_area ? land_area[i] : 50.0;

        if (!(v >= min_val) || !(a >= min_area)) continue;
        active[i] = 1;
        orig_mass += v;
        log_d[i] = Math.log10(v/a);
      }
      if (orig_mass <= 0) return;

      let delta = new Float32Array(n_valid);

      for (let p = 0; p < passes; p++) {
        delta.fill(0);
        for (let i = 0; i < n_valid; i++) {
          if (active[i] === 0) continue;
          let g = v_idx[i];
          let cx = g % grid_w;
          let cy = Math.floor(g/grid_w);
          let ld_i = log_d[i];
          let n_r = p2v[cy*grid_w + ((cx + 1) % grid_w)];

          if (n_r >= 0 && active[n_r] === 1) {
            let diff = log_d[n_r] - ld_i;
            let ad = Math.abs(diff);

            if (ad > max_step) {
              let shift = damping*(ad - max_step)*(diff > 0 ? 1 : -1);

              delta[i] += shift;
              delta[n_r] -= shift;
            }
          }
          if (cy + 1 < grid_h) {
            let n_d = p2v[(cy + 1)*grid_w + cx];

            if (n_d >= 0 && active[n_d] === 1) {
              let diff = log_d[n_d] - ld_i;
              let ad = Math.abs(diff);

              if (ad > max_step) {
                let shift = damping*(ad - max_step)*(diff > 0 ? 1 : -1);

                delta[i] += shift;
                delta[n_d] -= shift;
              }
            }
          }
        }
        for (let i = 0; i < n_valid; i++)
          if (active[i] === 1) log_d[i] += delta[i];
      }

      let new_mass = 0;

      for (let i = 0; i < n_valid; i++) {
        if (active[i] === 0) continue;
        let a = land_area ? land_area[i] : 50.0;
        let nv = a*Math.pow(10, log_d[i]);

        field[i] = nv;
        new_mass += nv;
      }
      if (new_mass > 0) {
        let sc = orig_mass/new_mass;

        for (let i = 0; i < n_valid; i++)
          if (active[i] === 1) field[i] *= sc;
      }
    }


    /**
     * Secondary smooth urban-core cap for wide metropolitan plains (`Tokyo`, `Osaka`, `Nagoya`, `Seoul`, `Busan`)
     * smoothly tapering pre-industrial core cells to their rural surrounding ring without abrupt threshold steps.
     * @alias KoreaJapanKrigingRunner.capMetroUrbanCores
     *
     * @param {Object} arg0_mask_data
     * @param {Float32Array} arg1_field
     * @param {Float32Array} arg2_uopp_valid
     * @param {number} [arg3_max_mult=0.88]
     */
    static capMetroUrbanCores (arg0_mask_data, arg1_field, arg2_uopp_valid, arg3_max_mult) {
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
      let v_idx = mask_data.valid_indices;

      //Function body
      let rural_wide = new Float32Array(n_valid);

      for (let i = 0; i < n_valid; i++)
        if (field[i] > 0 && uopp_valid[i] <= 3.8) rural_wide[i] = field[i];

      let wide_mean = ViscountRuralSuitability.smoothPositiveFieldOnGrid(mask_data, rural_wide, 10);

      for (let i = 0; i < n_valid; i++) {
        if (field[i] <= 0 || uopp_valid[i] <= 4.5) continue;
        let ref_val = wide_mean[i];

        if (ref_val <= 0) {
          let gidx = v_idx[i];
          let cx = gidx % grid_w;
          let cy = Math.floor(gidx/grid_w);
          let acc = 0;
          let cnt = 0;

          for (let dy = -14; dy <= 14; dy += 2) {
            let ny = cy + dy;

            if (ny < 0 || ny >= grid_h) continue;
            for (let dx = -14; dx <= 14; dx += 2) {
              let nv = p2v[ny*grid_w + ((cx + dx + grid_w) % grid_w)];

              if (nv >= 0 && field[nv] > 0 && uopp_valid[nv] <= 6.0) {
                acc += field[nv];
                cnt++;
              }
            }
          }
          if (cnt > 0) ref_val = acc/cnt;
        }
        if (ref_val > 0 && field[i] > ref_val*max_mult) {
          let t = Math.max(0, Math.min(1, (uopp_valid[i] - 4.5)/5.5));
          let w_cap = t*t*(3.0 - 2.0*t);

          field[i] = field[i]*(1.0 - w_cap) + (ref_val*max_mult)*w_cap;
        }
      }
    }


    /**
     * Executes full Matérn kriging + 128-year substrata raster synthesis for CASTLE.
     * @alias KoreaJapanKrigingRunner.run
     *
     * @returns {Object}
     */
    static run () {
      let t0 = Date.now();
      let step_a = this.A_fitAndExportKrigedFields();
      let diag = step_a.diag;
      let surface = step_a.surface;

      step_a = null;
      if (surface.hab_cache)
        ViscountHUResidualHelpers.trimRasterCache(surface.hab_cache, 4, 2);
      if (typeof global.gc === "function") global.gc();
      let raster_meta = this.B_generatePopulationRasters(surface);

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
  let res = global.KoreaJapanKrigingRunner.run();

  console.log(JSON.stringify({
    elapsed_seconds: res.elapsed_seconds,
    generated_years: res.raster_meta.generated_years,
    tau1_dimensionless: res.diag.tau1_dimensionless,
    tau2_dimensionless: res.diag.tau2_dimensionless,
    valid_cells: res.diag.valid_cells,
    wls_covariates_active: res.diag.wls_covariates_active
  }, null, 2));
}

