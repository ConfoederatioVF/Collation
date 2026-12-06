//Import modules
let fs = require("fs");
let path = require("path");
let { PNG } = require("pngjs");
let { JadePostprocessHelpers } = require(path.join(__dirname, "jade_postprocess_helpers.js"));
let { ViscountBiophysicalCovariates } = require(path.resolve(__dirname, "../../../../../3.data_transform/population_Substrata.viscount/ViscountBiophysicalCovariates.js"));
let { ViscountHUResidualHelpers } = require(path.resolve(__dirname, "../../../../../3.data_transform/population_Substrata.viscount/centaur/ViscountHUResidualHelpers.js"));
let { ViscountHUResidualKriging } = require(path.resolve(__dirname, "../../../../../3.data_transform/population_Substrata.viscount/centaur/ViscountHUResidualKriging.js"));
let { ViscountMaternKriging } = require(path.resolve(__dirname, "../../../../../3.data_transform/population_Substrata.viscount/ViscountMaternKriging.js"));
let { ViscountRuralSuitability } = require(path.resolve(__dirname, "../../../../../3.data_transform/population_Substrata.viscount/ViscountRuralSuitability.js"));
let { ViscountUrbanMask } = require(path.resolve(__dirname, "../../../../../3.data_transform/population_Substrata.viscount/ViscountUrbanMask.js"));

//Initialise functions
{
  /**
   * Executes POLARIS-grade Non-Stationary Matérn (`nu = 3/2`) Multi-Registry Archaeological Residual Kriging
   * across East Asia and Mongolia (`JADE`) and synthesises all 128 HYDE benchmark rural suitability
   * GeoPNGs (`-10000` to `2025 AD`) using 5-arcminute biophysical covariates and urban-masked HYDE.
   *
   * @class EastAsiaKrigingRunner
   */
  global.EastAsiaKrigingRunner = class {
    static CONFIG_REL = "histmap/1.data_raw/population_regional/JADE/_shared/sites_east_asia/config/sites_east_asia.json5";
    static PROJECT_ROOT = path.resolve(__dirname, "../../../../../..");

    /**
     * Step B: Interpolates normalised Matérn potentials chronologically across all 128 HYDE benchmark years
     * (`-10000` to `2025 AD`), couples each timestep with 5-covariate constrained NNLS residual weights,
     * suppresses uninhabitable deserts/permafrost and modern urban halos, and exports `2.population_rasters/popc_<year>.png`.
     * @alias EastAsiaKrigingRunner.B_generatePopulationRasters
     *
     * @param {Object} arg0_surface_bundle
     *
     * @returns {Object}
     */
    static B_generatePopulationRasters (arg0_surface_bundle) {
      //Convert from parameters
      let surface = arg0_surface_bundle;
      let rk_cfg = (surface && surface.kriging_bundle && surface.kriging_bundle.config) ? surface.kriging_bundle.config : {};

      //Guard clause: delegate to unified Viscount dasymetric residual kriging engine when active (chunked for bounded RAM)
      if (rk_cfg.kriging_config && rk_cfg.kriging_config.residual_kriging_mode === "hu_hyde_residual") {
        let all_yrs = (rk_cfg.kriging_config.all_hyde_years && rk_cfg.kriging_config.all_hyde_years.length > 0) ?
          rk_cfg.kriging_config.all_hyde_years : [];
        let meta = null;

        if (all_yrs.length > 10) {
          for (let start = 0; start < all_yrs.length; start += 8) {
            let batch = all_yrs.slice(start, start + 8);

            meta = ViscountHUResidualKriging.generateAllBenchmarkPopulationRasters(surface, {
              is_polynesia: false,
              only_years: batch
            });
            if (typeof global.gc === "function") global.gc();
            let mu = process.memoryUsage();
            console.error(`[JADE_MEM] batch ${batch[0]}..${batch[batch.length - 1]} rss=${Math.round(mu.rss/1048576)}MB ext=${Math.round(mu.external/1048576)}MB ab=${Math.round(mu.arrayBuffers/1048576)}MB`);
          }
          if (meta) meta.generated_years = all_yrs.length;
        } else {
          meta = ViscountHUResidualKriging.generateAllBenchmarkPopulationRasters(surface, { is_polynesia: false });
        }

        surface.residual_fields = null;
        if (typeof global.gc === "function") global.gc();
        JadePostprocessHelpers.postprocessJadeBenchmarkRasters(surface, meta, this.PROJECT_ROOT, this.readFloatRasterValid.bind(this));
        return meta;
      }

      //Declare local instance variables
      let bio_covs = surface.bio_covs;
      let bundle = surface.kriging_bundle;
      let cfg = bundle.config;
      let ghs_pop_dir = path.join(this.PROJECT_ROOT, "histmap/1.data_raw/population_GHSL/population_rasters/2.rasters");
      let ghsl_dir = path.join(this.PROJECT_ROOT, cfg.kriging_config.covariate_paths.ghsl_urban_folder);
      let grid_h = bundle.mask_data.grid_height;
      let grid_w = bundle.mask_data.grid_width;
      let hab_cache = surface.hab_cache || new Map();
      let horizons_cfg = (cfg.kriging_config && Array.isArray(cfg.kriging_config.chronological_horizons)) ?
        cfg.kriging_config.chronological_horizons : [];
      let hyde_years = cfg.kriging_config.all_hyde_years || [];
      let meso_px = surface.meso_px || 6;
      let n_obs = bundle.obs_bundle.obs_count;
      let n_valid = bundle.mask_data.valid_cell_count;
      let out_dir = path.join(bundle.mask_data.domain_dir, cfg.output_population_rasters_subfolder || "2.population_rasters");
      let period_totals = bundle.obs_bundle.period_totals || {};
      let raw_potentials = surface.raw_potentials || {};
      let uopp_vals = this.readFloatRasterValid(
        path.join(this.PROJECT_ROOT, cfg.kriging_config.covariate_paths.hyde_uopp_raster),
        bundle.mask_data.valid_indices
      );
      let valid_indices = bundle.mask_data.valid_indices;

      //Function body
      fs.mkdirSync(out_dir, { recursive: true });

      let horizon_dists = [];

      for (let i = 0; i < horizons_cfg.length; i++) {
        let h_cfg = horizons_cfg[i];
        let active_p = Array.isArray(h_cfg.active_periods) ? h_cfg.active_periods : [];
        let dist = new Float32Array(n_valid);
        let z_h = new Float64Array(n_obs);

        for (let x = 0; x < active_p.length; x++) {
          let pkey = active_p[x];
          let pot = raw_potentials[pkey];
          let pot_sum = 0;
          let p_total = Math.max(1, period_totals[pkey] || 0);

          if (!pot) continue;
          for (let y = 0; y < n_valid; y++) pot_sum += pot[y];
          let p_scale = (pot_sum > 0) ? p_total/pot_sum : 0;

          for (let y = 0; y < n_valid; y++) dist[y] += pot[y]*p_scale;
        }

        for (let x = 0; x < n_obs; x++) {
          let d_sum = 0;

          for (let y = 0; y < active_p.length; y++) {
            let model = bundle.kriging_models[active_p[y]];

            if (model && model.z_adj) {
              let zv = model.z_adj[x];

              d_sum += zv*zv;
            }
          }
          z_h[x] = Math.sqrt(d_sum);
        }

        let d_tot = 0;

        for (let x = 0; x < n_valid; x++) d_tot += dist[x];
        let inv_tot = (d_tot > 1e-12) ? 1.0/d_tot : 0;

        for (let x = 0; x < n_valid; x++) dist[x] *= inv_tot;

        horizon_dists.push({
          dist: dist,
          key: h_cfg.key,
          year: h_cfg.year,
          z_horizon: z_h
        });
      }
      horizon_dists.sort(function (arg0_a, arg1_b) { return arg0_a.year - arg1_b.year; });

      for (let y_idx = 0; y_idx < hyde_years.length; y_idx++) {
        let arch_pot = new Float32Array(n_valid);
        let yr = hyde_years[y_idx];
        let z_year = new Float64Array(n_obs);
        let alpha = 0;
        let dist_a;
        let dist_b;
        let z_a;
        let z_b;

        if (yr <= horizon_dists[0].year) {
          dist_a = horizon_dists[0].dist;
          dist_b = horizon_dists[0].dist;
          z_a = horizon_dists[0].z_horizon;
          z_b = horizon_dists[0].z_horizon;
        } else if (yr >= horizon_dists[horizon_dists.length - 1].year) {
          let last_h = horizon_dists[horizon_dists.length - 1];

          dist_a = last_h.dist;
          dist_b = last_h.dist;
          z_a = last_h.z_horizon;
          z_b = last_h.z_horizon;
        } else {
          for (let k = 0; k < horizon_dists.length - 1; k++) {
            if (yr >= horizon_dists[k].year && yr <= horizon_dists[k + 1].year) {
              dist_a = horizon_dists[k].dist;
              dist_b = horizon_dists[k + 1].dist;
              z_a = horizon_dists[k].z_horizon;
              z_b = horizon_dists[k + 1].z_horizon;
              alpha = (yr - horizon_dists[k].year)/Math.max(1, horizon_dists[k + 1].year - horizon_dists[k].year);
              break;
            }
          }
        }

        for (let i = 0; i < n_obs; i++) z_year[i] = (1 - alpha)*z_a[i] + alpha*z_b[i];
        for (let i = 0; i < n_valid; i++) arch_pot[i] = (1 - alpha)*dist_a[i] + alpha*dist_b[i];

        let u_hab = ViscountBiophysicalCovariates.computeDeCliffedHabitationField(
          bundle.mask_data,
          bundle.obs_bundle,
          bio_covs,
          yr,
          cfg,
          hab_cache
        );
        let rk = ViscountBiophysicalCovariates.computeResidualKrigingWeights(
          bundle.mask_data,
          bundle.obs_bundle,
          bio_covs,
          u_hab,
          z_year,
          meso_px,
          yr,
          cfg
        );
        let hyde_rur = ViscountBiophysicalCovariates.loadUrbanMaskedHYDEPopcRaster(
          bundle.mask_data,
          yr,
          hab_cache,
          cfg
        );
        let hyde_sum = 0;

        if (hyde_rur) {
          for (let i = 0; i < n_valid; i++) hyde_sum += hyde_rur[i];
        }

        let arch_field = new Float32Array(n_valid);
        let arch_sum = 0;
        let out_field = new Float32Array(n_valid);

        for (let i = 0; i < n_valid; i++)
          arch_field[i] = arch_pot[i]*rk.weights[i];

        if (yr <= 1850 && bio_covs.uopp_valid) {
          ViscountRuralSuitability.capUrbanCoreFieldToRuralRing(bundle.mask_data, arch_field, bio_covs.uopp_valid, 0.95);
          this.capMegaDeltaUrbanCores(bundle.mask_data, arch_field, bio_covs.uopp_valid, 0.88);
        }

        for (let i = 0; i < n_valid; i++) arch_sum += arch_field[i];

        let target_mass = (hyde_sum > 1e5) ? hyde_sum : Math.max(5e5, Math.round(1e7*Math.exp((yr - 1500)/2800)));
        let arch_scale = (arch_sum > 0) ? target_mass/arch_sum : 1.0;

        for (let i = 0; i < n_valid; i++) arch_field[i] *= arch_scale;

        if (yr <= 1800) {
          for (let i = 0; i < n_valid; i++) out_field[i] = arch_field[i];
        } else {
          let ghs_pop = (yr >= 1900) ? this.readFloatRasterValid(path.join(ghs_pop_dir, `GHS_POP_${yr}.png`), valid_indices) : null;
          let ghsl_urb = (yr >= 1900) ? this.readUintRasterValid(path.join(ghsl_dir, `GHSL_${yr}.png`), valid_indices) : null;
          let mod_rur = new Float32Array(n_valid);
          let mod_sum = 0;
          let u_coast = bio_covs.u_coastal;
          let u_eco = bio_covs.u_eco;
          let u_fluv = bio_covs.u_fluvial;
          let u_nat = bio_covs.u_nat;

          for (let i = 0; i < n_valid; i++) {
            let bio_w = 0.50*u_nat[i] + 0.25*u_fluv[i] + 0.15*u_coast[i] + 0.10*u_eco[i];
            let mr = Math.max(0, u_hab[i])*bio_w;

            if (ghs_pop) {
              let u_ghsl = (ghsl_urb && ghsl_urb[i] > 0) ? ghsl_urb[i] : 0;
              let u_frac = (uopp_vals && yr >= 1950) ? Math.min(0.65, uopp_vals[i]/90.0) : 0;
              let g_rur = Math.max(0, (ghs_pop[i] - Math.min(ghs_pop[i]*0.85, u_ghsl))*(1 - 0.5*u_frac));

              mr = 0.35*mr + 0.65*g_rur;
            }
            mod_rur[i] = mr;
            mod_sum += mr;
          }

          let mod_scale = (mod_sum > 0 && target_mass > 0) ? target_mass/mod_sum : 1.0;
          let w_mod = Math.min(0.90, 0.90*Math.max(0, (yr - 1800)/150));

          for (let i = 0; i < n_valid; i++)
            out_field[i] = arch_field[i]*(1 - w_mod) + (mod_rur[i]*mod_scale)*w_mod;
        }

        //Preserve strictly uninhabited hyper-arid deserts & permafrost plateaus as exact 0
        let hab_mask = surface.strict_hab_mask || bio_covs.hab_mask;

        for (let i = 0; i < n_valid; i++) {
          if (yr <= 1850 && hab_mask && hab_mask[i] === 0) {
            out_field[i] = 0;
          } else if (out_field[i] > 0) {
            out_field[i] = Math.max(1e-5, out_field[i]);
          } else {
            out_field[i] = 0;
          }
        }

        let f_buf = new ArrayBuffer(4);
        let f_dv = new DataView(f_buf);
        let img = new PNG({ colorType: 6, height: grid_h, width: grid_w });

        for (let i = 0; i < n_valid; i++) {
          let px = valid_indices[i]*4;

          f_dv.setFloat32(0, out_field[i], false);
          img.data[px] = f_dv.getUint8(0);
          img.data[px + 1] = f_dv.getUint8(1);
          img.data[px + 2] = f_dv.getUint8(2);
          img.data[px + 3] = f_dv.getUint8(3);
        }
        fs.writeFileSync(path.join(out_dir, `popc_${yr}.png`), PNG.sync.write(img, { colorType: 6, deflateLevel: 2 }));
      }

      //Return statement
      return { generated_years: hyde_years.length, out_dir: out_dir };
    }

    /**
     * Secondary urban-core cap for wide East Asian alluvial megacity belts (`uopp > 10.0`) whose footprint
     * exceeds a 7-pixel radius, capping core cells smoothly to their 14-pixel rural surrounding ring.
     * @alias EastAsiaKrigingRunner.capMegaDeltaUrbanCores
     *
     * @param {Object} arg0_mask_data
     * @param {Float32Array} arg1_field
     * @param {Float32Array} arg2_uopp_valid
     * @param {number} [arg3_max_mult=0.96]
     */
    static capMegaDeltaUrbanCores (arg0_mask_data, arg1_field, arg2_uopp_valid, arg3_max_mult) {
      //Convert from parameters
      let mask_data = arg0_mask_data;
      let field = arg1_field;
      let uopp_valid = arg2_uopp_valid;
      let max_mult = (arg3_max_mult !== undefined) ? arg3_max_mult : 0.96;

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
     * Reads a Big-Endian float32 RGBA GeoPNG over valid mask indices.
     * @alias EastAsiaKrigingRunner.readFloatRasterValid
     *
     * @param {string} arg0_abs_path
     * @param {Int32Array} arg1_valid_indices
     *
     * @returns {Float32Array|null}
     */
    static readFloatRasterValid (arg0_abs_path, arg1_valid_indices) {
      //Convert from parameters
      let abs_path = arg0_abs_path;
      let valid_indices = arg1_valid_indices;

      //Guard clauses
      if (!fs.existsSync(abs_path)) return null;

      //Declare local instance variables
      let buf = Buffer.from(PNG.sync.read(fs.readFileSync(abs_path)).data);
      let out = new Float32Array(valid_indices.length);

      //Function body
      for (let i = 0; i < valid_indices.length; i++) {
        let v = buf.readFloatBE(valid_indices[i]*4);

        out[i] = (Number.isFinite(v) && v > 0) ? v : 0;
      }

      //Return statement
      return out;
    }

    /**
     * Reads a Big-Endian uint32 RGBA GeoPNG over valid mask indices.
     * @alias EastAsiaKrigingRunner.readUintRasterValid
     *
     * @param {string} arg0_abs_path
     * @param {Int32Array} arg1_valid_indices
     *
     * @returns {Float32Array|null}
     */
    static readUintRasterValid (arg0_abs_path, arg1_valid_indices) {
      //Convert from parameters
      let abs_path = arg0_abs_path;
      let valid_indices = arg1_valid_indices;

      //Guard clauses
      if (!fs.existsSync(abs_path)) return null;

      //Declare local instance variables
      let data = PNG.sync.read(fs.readFileSync(abs_path)).data;
      let out = new Float32Array(valid_indices.length);

      //Function body
      for (let i = 0; i < valid_indices.length; i++) {
        let p4 = valid_indices[i]*4;

        out[i] = ((data[p4] << 24) | (data[p4 + 1] << 16) | (data[p4 + 2] << 8) | data[p4 + 3]) >>> 0;
      }

      //Return statement
      return out;
    }

    /**
     * Executes full Matérn kriging + 128-year substrata raster synthesis for JADE.
     * @alias EastAsiaKrigingRunner.run
     *
     * @returns {Object}
     */
    static run () {
      let t0 = Date.now();
      let domain = ViscountMaternKriging.A_loadDomainConfigAndSites(this.CONFIG_REL, { project_root: this.PROJECT_ROOT });
      let obs = ViscountMaternKriging.B_computeEmpiricalBayesIntensities(domain);
      let krig = ViscountMaternKriging.C_fitTwoScaleNonStationaryMatern(obs);
      let surface = ViscountMaternKriging.E_fitCarryCapacityResidualSurface(krig);
      let mu_e = process.memoryUsage();
      console.error(`[JADE_MEM] after E rss=${Math.round(mu_e.rss/1048576)}MB ext=${Math.round(mu_e.external/1048576)}MB`);

      //Enforce strict union habitability mask (documented Stadestér settlements + HYDE 3.5 inhabited areas), Tarim dust cut, and Hollinger lakes
      let bio_covs = surface.bio_covs;
      let mask_data = surface.kriging_bundle.mask_data;
      let gh = mask_data.grid_height || 2160;
      let gw = mask_data.grid_width || 4320;
      let total_px = gw*gh;
      let in_dom = JadePostprocessHelpers.readDomainMaskBinary(path.join(this.PROJECT_ROOT, domain.config.kriging_config.domain_mask_png), total_px);
      let is_shelf = mask_data.is_paleoshelf;
      let hla_1500 = ViscountUrbanMask.readGlobalFloat32Raster(
        path.join(this.PROJECT_ROOT, "histmap/1.data_raw/landuse_Hollinger/landarea/3.rasters/land_area_1500.png"),
        total_px
      );
      let strict_hab = (bio_covs && bio_covs.hab_mask) ? bio_covs.hab_mask : null;

      surface.strict_hab_mask = strict_hab;
      if (strict_hab) {
        let k_eff_base = (bio_covs && bio_covs.k_eff_base) ? bio_covs.k_eff_base : null;
        let v_idx = mask_data.valid_indices;

        for (let x = 0; x < strict_hab.length; x++) {
          let g = v_idx[x];

          if (is_shelf && is_shelf[x] !== 1 && (in_dom[g] === 0 || hla_1500[g] <= 0)) {
            strict_hab[x] = 0;
            continue;
          }
          if (k_eff_base && k_eff_base[x] >= 0.003) strict_hab[x] = 1;
        }
      }

      let period_map = new Map();

      if (Array.isArray(domain.config.periods)) {
        for (let i = 0; i < domain.config.periods.length; i++)
          period_map.set(domain.config.periods[i].key, domain.config.periods[i]);
      }

      let uopp_valid = (bio_covs && bio_covs.uopp_valid) ? bio_covs.uopp_valid : null;
      let field_keys = Object.keys(surface.fields || {});
      let v_idx = mask_data.valid_indices;

      for (let i = 0; i < field_keys.length; i++) {
        let pkey = field_keys[i];
        let f_arr = surface.fields[pkey];

        if (!f_arr) continue;
        let p_cfg = period_map.get(pkey);
        let rep_yr = (p_cfg && Number.isFinite(p_cfg.representative_year)) ? p_cfg.representative_year : 0;
        let hla_rep = ViscountHUResidualHelpers.loadHollingerLandAreaGlobal(this.PROJECT_ROOT, rep_yr, surface.hab_cache) || hla_1500;

        if (uopp_valid)
          this.capMegaDeltaUrbanCores(mask_data, f_arr, uopp_valid, 0.88);
        for (let x = 0; x < f_arr.length; x++) {
          let g = v_idx[x];

          if (hla_rep[g] <= 0 || (in_dom[g] === 0 && (!is_shelf || is_shelf[x] !== 1)))
            f_arr[x] = 0;
          else if (strict_hab && strict_hab[x] === 0 && (!is_shelf || is_shelf[x] !== 1))
            f_arr[x] = 0;
        }
        JadePostprocessHelpers.smoothHarmonicPaleoshelf(mask_data, f_arr, hla_rep, in_dom);
      }

      let diag = ViscountMaternKriging.F_exportBenchmarkRastersAndDiagnostics(surface);
      JadePostprocessHelpers.populateJurisdictionCoverageDiagnostics(domain, this.PROJECT_ROOT);
      surface.fields = null;
      surface.raw_potentials = null;
      if (surface.kriging_bundle) {
        if (surface.residual_fields) surface.kriging_bundle.kriging_models = null;
        if (surface.kriging_bundle.obs_bundle) {
          surface.kriging_bundle.obs_bundle.cell_nearest_obs = null;
          surface.kriging_bundle.obs_bundle.cell_radius_km = null;
        }
      }
      if (surface.hab_cache && typeof surface.hab_cache.clear === "function") surface.hab_cache.clear();
      if (ViscountUrbanMask._global_f32_cache) ViscountUrbanMask._global_f32_cache.clear();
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
  let res = global.EastAsiaKrigingRunner.run();

  console.log(JSON.stringify({
    elapsed_seconds: res.elapsed_seconds,
    generated_years: res.raster_meta.generated_years,
    tau1_dimensionless: res.diag.tau1_dimensionless,
    tau2_dimensionless: res.diag.tau2_dimensionless,
    valid_cells: res.diag.valid_cells,
    wls_covariates_active: res.diag.wls_covariates_active
  }, null, 2));
}
