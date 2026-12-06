//Import modules
let fs = require("fs");
let path = require("path");
let { PNG } = require("pngjs");
let { CentaurKrigingPostprocess } = require(path.resolve(__dirname, "../scripts/CentaurKrigingPostprocess.js"));
let { ViscountBiophysicalCovariates } = require(path.resolve(__dirname, "../../../../../3.data_transform/population_Substrata.viscount/ViscountBiophysicalCovariates.js"));
let { ViscountCentaurDasymetricDetail } = require(path.resolve(__dirname, "../../../../../3.data_transform/population_Substrata.viscount/centaur/ViscountCentaurDasymetricDetail.js"));
let { ViscountHUResidualHelpers } = require(path.resolve(__dirname, "../../../../../3.data_transform/population_Substrata.viscount/centaur/ViscountHUResidualHelpers.js"));
let { ViscountHUResidualKriging } = require(path.resolve(__dirname, "../../../../../3.data_transform/population_Substrata.viscount/centaur/ViscountHUResidualKriging.js"));
let { ViscountMaternKriging } = require(path.resolve(__dirname, "../../../../../3.data_transform/population_Substrata.viscount/ViscountMaternKriging.js"));
let { ViscountRuralSuitability } = require(path.resolve(__dirname, "../../../../../3.data_transform/population_Substrata.viscount/ViscountRuralSuitability.js"));
let { ViscountUrbanMask } = require(path.resolve(__dirname, "../../../../../3.data_transform/population_Substrata.viscount/ViscountUrbanMask.js"));

//Initialise functions
{
  /**
   * Executes POLARIS-grade Non-Stationary Matérn (`nu = 3/2`) Multi-Registry Archaeological Residual Kriging
   * across Northern America & Greenland (`CENTAUR-II`) and synthesises all 128 HYDE benchmark rural suitability
   * GeoPNGs (`-10000` to `2025 AD`) using 5-arcminute biophysical covariates, urban-masked de-cliffed HYDE,
   * Laurentide/Cordilleran palaeoglacial retreat and permanent Greenland ice-cap masking.
   *
   * @class NorthAmericaKrigingRunner
   */
  global.NorthAmericaKrigingRunner = class {
    static CONFIG_REL = "histmap/1.data_raw/population_regional/CENTAUR/_shared/sites_northern_america/config/sites_northern_america.json5";
    static PROJECT_ROOT = path.resolve(__dirname, "../../../../../..");

    /**
     * Step B: Interpolates normalised Matérn potentials chronologically across all 128 HYDE benchmark years
     * (`-10000` to `2025 AD`), couples each timestep with 5-covariate constrained NNLS residual weights and
     * palaeoglacial ice suppression, and exports `2.population_rasters/popc_<year>.png`.
     * @alias NorthAmericaKrigingRunner.B_generatePopulationRasters
     *
     * @param {Object} arg0_surface_bundle
     *
     * @returns {Object}
     */
    static B_generatePopulationRasters (arg0_surface_bundle, arg1_options) {
      //Convert from parameters
      let surface = arg0_surface_bundle;
      let options = (arg1_options) ? arg1_options : {};

      //Guard clause: delegate to per-HU residual kriging + census/GHSL engine when active
      let rk_cfg = (surface && surface.kriging_bundle && surface.kriging_bundle.config) ? surface.kriging_bundle.config : {};

      if (rk_cfg.kriging_config && rk_cfg.kriging_config.residual_kriging_mode === "hu_hyde_residual") {
        let all_yrs = (rk_cfg.kriging_config.all_hyde_years || []).slice();
        let target_yrs = (options.only_years && options.only_years.length > 0) ?
          options.only_years.slice() : all_yrs;
        let core_yrs = target_yrs.filter(function (arg0_y) { return arg0_y <= 1870 || arg0_y >= 1975; });
        let out_dir_p = path.join(surface.kriging_bundle.mask_data.domain_dir, rk_cfg.output_population_rasters_subfolder || "2.population_rasters");

        surface.raw_potentials = null;
        if (surface.kriging_bundle) surface.kriging_bundle.kriging_models = null;
        surface.fields = null;
        if (typeof global.gc === "function") global.gc();

        for (let c0 = 0; c0 < core_yrs.length; c0 += 6) {
          let chunk = core_yrs.slice(c0, c0 + 6);

          ViscountHUResidualKriging.generateAllBenchmarkPopulationRasters(surface, { is_polynesia: false, only_years: chunk });
          if (surface.hab_cache && typeof surface.hab_cache.clear === "function") surface.hab_cache.clear();
          if (typeof global.gc === "function") global.gc();
          console.error(`[CENTAUR-NA] chunk ${chunk[0]}..${chunk[chunk.length - 1]} rss=${Math.round(process.memoryUsage().rss/1048576)} MiB`);
        }
        surface.residual_fields = null;
        if (typeof global.gc === "function") global.gc();

        this.C_postprocessAndGenerateModernNA(surface, target_yrs);

        //Return statement
        return { generated_years: target_yrs.length, out_dir: out_dir_p };
      }

      //Declare local instance variables
      let bio_covs = surface.bio_covs;
      let bundle = surface.kriging_bundle;
      let cfg = bundle.config;
      let b_px = (cfg.kriging_config.bermuda_pixel) ?
        bundle.mask_data.pixel_to_valid_idx[cfg.kriging_config.bermuda_pixel.row*bundle.mask_data.grid_width + cfg.kriging_config.bermuda_pixel.col] : -1;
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

      //Build normalised raw Matérn horizon potentials & empirical centroid amplitudes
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

        if (yr <= 1650 && bio_covs.uopp_valid)
          ViscountRuralSuitability.capUrbanCoreFieldToRuralRing(bundle.mask_data, arch_field, bio_covs.uopp_valid, 1.12);

        for (let i = 0; i < n_valid; i++) arch_sum += arch_field[i];

        //Scale normalised potential to human-scale target sum without leaking into uninhabitable wasteland
        let target_mass = (hyde_sum > 5e4) ? hyde_sum : Math.max(2e5, Math.round(6e5*Math.exp((yr - 1500)/3200)));
        let arch_scale = (arch_sum > 0) ? target_mass/arch_sum : 1.0;

        for (let i = 0; i < n_valid; i++) arch_field[i] *= arch_scale;

        if (yr <= 1650) {
          for (let i = 0; i < n_valid; i++) out_field[i] = arch_field[i];
        } else {
          let ghs_pop = (yr >= 1900) ? this.readFloatRasterValid(path.join(ghs_pop_dir, `GHS_POP_${yr}.png`), valid_indices) : null;
          let ghsl_urb = (yr >= 1900) ? this.readUintRasterValid(path.join(ghsl_dir, `GHSL_${yr}.png`), valid_indices) : null;
          let mod_rur = new Float32Array(n_valid);
          let mod_sum = 0;
          let perm_ice = bio_covs.perm_ice;
          let u_coast = bio_covs.u_coastal;
          let u_eco = bio_covs.u_eco;
          let u_fluv = bio_covs.u_fluvial;
          let u_nat = bio_covs.u_nat;

          for (let i = 0; i < n_valid; i++) {
            let bio_w = 0.50*u_nat[i] + 0.25*u_fluv[i] + 0.15*u_coast[i] + 0.10*u_eco[i];
            let mr = perm_ice[i]*Math.max(0, u_hab[i])*bio_w;

            if (ghs_pop) {
              let u_ghsl = (ghsl_urb && ghsl_urb[i] > 0) ? ghsl_urb[i] : 0;
              let u_frac = (uopp_vals && yr >= 1950) ? Math.min(0.65, uopp_vals[i]/90.0) : 0;
              let g_rur = perm_ice[i]*Math.max(0, (ghs_pop[i] - Math.min(ghs_pop[i]*0.85, u_ghsl))*(1 - 0.5*u_frac));

              mr = 0.35*mr + 0.65*g_rur;
            }
            mod_rur[i] = mr;
            mod_sum += mr;
          }

          let mod_scale = (mod_sum > 0 && target_mass > 0) ? target_mass/mod_sum : 1.0;
          let w_mod = Math.min(0.90, 0.90*Math.max(0, (yr - 1650)/300));

          for (let i = 0; i < n_valid; i++)
            out_field[i] = arch_field[i]*(1 - w_mod) + (mod_rur[i]*mod_scale)*w_mod;
        }

        //Preserve strictly uninhabited inland Greenland ice sheet & wasteland as exact 0, keep positive inhabited & Bermuda
        let hab_mask = bio_covs.hab_mask;
        let perm_ice = bio_covs.perm_ice;

        for (let i = 0; i < n_valid; i++) {
          if (perm_ice[i] <= 0.05 || (hab_mask && hab_mask[i] === 0 && out_field[i] <= 0)) {
            out_field[i] = 0;
          } else if (yr <= 1650 && hab_mask && hab_mask[i] === 0) {
            out_field[i] = 0;
          } else if (out_field[i] > 0) {
            out_field[i] = Math.max(1e-5, out_field[i]);
          } else {
            out_field[i] = 0;
          }
        }

        if (b_px >= 0) {
          if (yr < 1609) out_field[b_px] = 0;
          else out_field[b_px] = Math.max(10, 450 + Math.max(0, yr - 1609)*140);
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
        fs.writeFileSync(path.join(out_dir, `popc_${yr}.png`), PNG.sync.write(img, { colorType: 6, deflateLevel: 6 }));
      }

      //Return statement
      return { generated_years: hyde_years.length, out_dir: out_dir };
    }

    /**
     * Step C: Applies 1700-1870 county/state seam feathering, empirical 1871-1974 HYDE rural
     * continuity with US-Canada `sub_iso` state-offset harmonisation (eliminating 1975-GHSL
     * Arctic spill into 1900), and mass-conserving anti-wall/anti-cliff relaxation.
     * @alias NorthAmericaKrigingRunner.C_postprocessAndGenerateModernNA
     *
     * @param {Object} arg0_surface_bundle
     * @param {Array<number>} arg1_target_years
     *
     * @returns {void}
     */
    static C_postprocessAndGenerateModernNA (arg0_surface_bundle, arg1_target_years) {
      //Convert from parameters
      let surface = arg0_surface_bundle;
      let target_years = Array.isArray(arg1_target_years) ? arg1_target_years.slice().sort(function (arg0_a, arg1_b) { return arg0_a - arg1_b; }) : [];

      //Declare local instance variables
      let bio_covs = surface.bio_covs;
      let bundle = surface.kriging_bundle;
      let cache = surface.hab_cache || new Map();
      let cfg = bundle.config;
      let cov_paths = (cfg.kriging_config && cfg.kriging_config.covariate_paths) ?
        cfg.kriging_config.covariate_paths : {};
      let grid_w = bundle.mask_data.grid_width;
      let hab_mask = bio_covs.hab_mask;
      let hyde_raw_dir = path.resolve(this.PROJECT_ROOT, cov_paths.hyde_raw_rasters_folder || "histmap/2.data_cleaning/landuse_HYDE/rasters");
      let mask_data = bundle.mask_data;
      let n_valid = mask_data.valid_cell_count;
      let out_dir = path.join(mask_data.domain_dir, cfg.output_population_rasters_subfolder || "2.population_rasters");
      let perm_ice = bio_covs.perm_ice;
      let valid_indices = mask_data.valid_indices;
      let b_px = (cfg.kriging_config.bermuda_pixel) ?
        mask_data.pixel_to_valid_idx[cfg.kriging_config.bermuda_pixel.row*grid_w + cfg.kriging_config.bermuda_pixel.col] : -1;

      //Function body
      fs.mkdirSync(out_dir, { recursive: true });
      if (cache && typeof cache.clear === "function") cache.clear();
      if (typeof global.gc === "function") global.gc();
      let pop_1870_ref = null;
      let ghsl_1975_rur = null;

      //Preload 1975 satellite rural reference lazily only if 1951..1974 years exist
      let need_1975 = target_years.some(function (arg0_y) { return arg0_y >= 1951 && arg0_y <= 1974; });

      if (need_1975) {
        let g75_path = path.join(out_dir, "popc_1975.png");

        if (fs.existsSync(g75_path))
          ghsl_1975_rur = this.readFloatRasterValid(g75_path, valid_indices);
      }

      for (let y_i = 0; y_i < target_years.length; y_i++) {
        let yr = target_years[y_i];
        let la_yr = ViscountHUResidualHelpers.loadHollingerLandAreaForYear(mask_data, yr, cache) || mask_data.cell_land_area;
        let out_path = path.join(out_dir, `popc_${yr}.png`);

        if (yr >= 1871 && yr <= 1974) {
          if (!pop_1870_ref && fs.existsSync(path.join(out_dir, "popc_1870.png")))
            pop_1870_ref = this.readFloatRasterValid(path.join(out_dir, "popc_1870.png"), valid_indices);

          let hyde_lbl = ViscountHUResidualHelpers.resolveHYDEYearLabel(yr);
          let rur_path = path.join(hyde_raw_dir, `rurc_${hyde_lbl}.png`);
          let rurc = CentaurKrigingPostprocess.readGlobalFloatValid(rur_path, valid_indices);
          let rur_dens = new Float32Array(n_valid);
          let rur_sum = 0;

          if (rurc) {
            for (let i = 0; i < n_valid; i++) {
              if (perm_ice[i] <= 0.05 || la_yr[i] <= 0) continue;
              if (rurc[i] > 0) {
                rur_dens[i] = rurc[i]/Math.max(1.0, la_yr[i]);
                rur_sum += rurc[i];
              }
            }
          }

          let rur_decliff = (bio_covs.sub_iso_valid) ?
            ViscountCentaurDasymetricDetail.C_removeSubIsoCliffsPreserveMicroTexture(
              mask_data,
              rur_dens,
              bio_covs.sub_iso_valid,
              0.005,
              9,
              0.02,
              5.5,
              yr <= 1915,
              bio_covs.elev_valid
            ) : rur_dens;
          let out_field = new Float32Array(n_valid);
          let dec_sum = 0;

          for (let i = 0; i < n_valid; i++) {
            if (perm_ice[i] <= 0.05 || la_yr[i] <= 0) continue;
            let v = Math.max(0, rur_decliff[i]*la_yr[i]);

            out_field[i] = v;
            dec_sum += v;
          }
          if (dec_sum > 0 && rur_sum > 0) {
            let sc = rur_sum/dec_sum;

            for (let i = 0; i < n_valid; i++) out_field[i] *= sc;
          }

          //Preserve decaying 1870 Indigenous habitation inside hab_mask only (zero Arctic spill)
          if (yr <= 1920 && pop_1870_ref) {
            let w_ind = 0.35*Math.max(0, (1920 - yr)/50.0);

            for (let i = 0; i < n_valid; i++) {
              if (out_field[i] <= 0 && hab_mask && hab_mask[i] === 1 && perm_ice[i] > 0.05 && la_yr[i] > 0 && pop_1870_ref[i] > 0)
                out_field[i] = Math.max(1e-4, w_ind*pop_1870_ref[i]);
            }
          }

          //Smooth 1951..1974 transition toward 1975 GHSL rural without pre-1950 Arctic leakage
          if (yr >= 1951 && ghsl_1975_rur) {
            let w_sat = Math.pow(Math.max(0, Math.min(1, (yr - 1950)/25.0)), 1.35);

            for (let i = 0; i < n_valid; i++) {
              if (perm_ice[i] <= 0.05 || la_yr[i] <= 0) continue;
              let r_v = out_field[i];
              let g_v = ghsl_1975_rur[i];

              if (r_v > 0 || yr >= 1960)
                out_field[i] = (1.0 - w_sat)*r_v + w_sat*g_v;
            }
          }

          for (let i = 0; i < n_valid; i++)
            if (out_field[i] > 0) out_field[i] = Math.max(1e-5, out_field[i]);
          CentaurKrigingPostprocess.relaxCliffWallsAndSpikes(mask_data, out_field, la_yr, {
            max_passes: 8,
            spike_thr: 1.08,
            wall_min_run: 10
          });
          if (b_px >= 0) out_field[b_px] = Math.max(10, 450 + Math.max(0, yr - 1609)*140);
          ViscountHUResidualHelpers.writeFloat32GeoPNG(mask_data, out_field, out_path);
          if (y_i % 4 === 3) {
            if (cache && cache.size > 4) ViscountHUResidualHelpers.trimRasterCache(cache, 4, 2);
            if (typeof global.gc === "function") global.gc();
          }
          continue;
        }

        if (!fs.existsSync(out_path)) continue;
        let vals = this.readFloatRasterValid(out_path, valid_indices);

        if (!vals) continue;
        if (yr >= 1700 && yr <= 1870) {
          let snap_yr = Math.max(1700, Math.min(1870, Math.round(yr/10)*10));
          let cid_path = path.join(this.PROJECT_ROOT, "histmap/1.data_raw/population_regional/CENTAUR/_shared/census_counties/rasters", `county_id_${snap_yr}.png`);
          let cid_arr = null;

          if (fs.existsSync(cid_path)) {
            let png = PNG.sync.read(fs.readFileSync(cid_path));

            cid_arr = new Int32Array(n_valid);
            for (let i = 0; i < n_valid; i++) {
              let p4 = valid_indices[i]*4;

              if (png.data[p4 + 3] > 0) cid_arr[i] = (png.data[p4] << 8) | png.data[p4 + 1];
            }
          }
          CentaurKrigingPostprocess.featherCountyStateSeams(mask_data, vals, la_yr, cid_arr, bio_covs.sub_iso_valid);
          CentaurKrigingPostprocess.relaxCliffWallsAndSpikes(mask_data, vals, la_yr, {
            max_passes: 6,
            spike_thr: 1.15,
            wall_min_run: 11
          });
        } else {
          CentaurKrigingPostprocess.relaxCliffWallsAndSpikes(mask_data, vals, la_yr, {
            max_passes: 10,
            spike_thr: 1.08,
            wall_min_run: 9
          });
        }
        if (b_px >= 0)
          vals[b_px] = (yr < 1609) ? 0 : Math.max(10, 450 + Math.max(0, yr - 1609)*140);
        ViscountHUResidualHelpers.writeFloat32GeoPNG(mask_data, vals, out_path);
        if (y_i % 4 === 3) {
          if (cache && cache.size > 4) ViscountHUResidualHelpers.trimRasterCache(cache, 4, 2);
          if (typeof global.gc === "function") global.gc();
        }
      }
    }

    /**
     * Reads a Big-Endian float32 RGBA GeoPNG over valid mask indices.
     * @alias NorthAmericaKrigingRunner.readFloatRasterValid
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
      let png = PNG.sync.read(fs.readFileSync(abs_path));
      let buf = png.data;
      let out = new Float32Array(valid_indices.length);

      //Function body
      for (let i = 0; i < valid_indices.length; i++) {
        let v = buf.readFloatBE(valid_indices[i]*4);

        out[i] = (Number.isFinite(v) && v > 0) ? v : 0;
      }
      png.data = null;

      //Return statement
      return out;
    }

    /**
     * Reads a Big-Endian uint32 RGBA GeoPNG (e.g. GHSL urban mask) over valid mask indices.
     * @alias NorthAmericaKrigingRunner.readUintRasterValid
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
     * Executes full Matérn kriging + 128-year substrata raster synthesis.
     * @alias NorthAmericaKrigingRunner.run
     *
     * @returns {Object}
     */
    static run (arg0_options) {
      let options = (arg0_options) ? arg0_options : {};
      let t0 = Date.now();

      ViscountHUResidualHelpers.writeFloat32GeoPNG = function (arg0_mask, arg1_field, arg2_out_path) {
        CentaurKrigingPostprocess.writeFloat32GeoPNGReuse(arg0_mask, arg1_field, arg2_out_path);
      };

      let domain = ViscountMaternKriging.A_loadDomainConfigAndSites(this.CONFIG_REL, { project_root: this.PROJECT_ROOT });
      let obs = ViscountMaternKriging.B_computeEmpiricalBayesIntensities(domain);
      domain = null;
      let krig = ViscountMaternKriging.C_fitTwoScaleNonStationaryMatern(obs);
      obs = null;
      let surface = ViscountMaternKriging.E_fitCarryCapacityResidualSurface(krig);
      krig = null;
      let diag = ViscountMaternKriging.F_exportBenchmarkRastersAndDiagnostics(surface);
      surface.fields = null;
      surface.raw_potentials = null;
      if (surface.kriging_bundle) surface.kriging_bundle.kriging_models = null;
      if (typeof global.gc === "function") global.gc();
      let raster_meta = this.B_generatePopulationRasters(surface, options);

      CentaurKrigingPostprocess.enrichDiagnosticsProvenance(surface.kriging_bundle.mask_data.domain_dir, this.PROJECT_ROOT, false);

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
  let y_arg = process.argv.find(function (arg0_a) { return arg0_a.indexOf("--years=") === 0; });
  let only_years = y_arg ? y_arg.slice(8).split(",").map(Number).filter(Number.isFinite) : null;
  let res = global.NorthAmericaKrigingRunner.run({ only_years: only_years });

  console.log(JSON.stringify({
    elapsed_seconds: res.elapsed_seconds,
    generated_years: res.raster_meta.generated_years,
    tau1_dimensionless: res.diag.tau1_dimensionless,
    tau2_dimensionless: res.diag.tau2_dimensionless,
    valid_cells: res.diag.valid_cells,
    wls_covariates_active: res.diag.wls_covariates_active
  }, null, 2));
}
