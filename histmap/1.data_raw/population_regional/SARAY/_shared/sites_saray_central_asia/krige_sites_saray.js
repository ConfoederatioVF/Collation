//Import modules
let fs = require("fs");
let path = require("path");
let { PNG } = require("pngjs");
let { SarayPolarisFrontierHarmoniser } = require(path.join(__dirname, "SarayPolarisFrontierHarmoniser.js"));
let { ViscountBiophysicalCovariates } = require(path.resolve(__dirname, "../../../../../3.data_transform/population_Substrata.viscount/ViscountBiophysicalCovariates.js"));
let { ViscountCentaurDasymetricDetail } = require(path.resolve(__dirname, "../../../../../3.data_transform/population_Substrata.viscount/centaur/ViscountCentaurDasymetricDetail.js"));
let { ViscountHUResidualHelpers } = require(path.resolve(__dirname, "../../../../../3.data_transform/population_Substrata.viscount/centaur/ViscountHUResidualHelpers.js"));
let { ViscountHUResidualKriging } = require(path.resolve(__dirname, "../../../../../3.data_transform/population_Substrata.viscount/centaur/ViscountHUResidualKriging.js"));
let { ViscountMaternKriging } = require(path.resolve(__dirname, "../../../../../3.data_transform/population_Substrata.viscount/ViscountMaternKriging.js"));
let { ViscountRuralSuitability } = require(path.resolve(__dirname, "../../../../../3.data_transform/population_Substrata.viscount/ViscountRuralSuitability.js"));

//Initialise functions
{
  /**
   * Executes POLARIS-grade Non-Stationary Matérn (`nu = 3/2`) Multi-Repository Archaeological Residual Kriging
   * across Central Asia (`SARAY`: Kazakhstan, Uzbekistan, Turkmenistan, Kyrgyzstan and Tajikistan) and
   * synthesises all 129 HYDE benchmark rural suitability GeoPNGs (`-10000` to `2026 AD`).
   *
   * @class SarayKrigingRunner
   */
  global.SarayKrigingRunner = class {
    static CONFIG_REL = "histmap/1.data_raw/population_regional/SARAY/_shared/sites_saray_central_asia/config/sites_saray_central_asia.json5";
    static PROJECT_ROOT = path.resolve(__dirname, "../../../../../..");

    /**
     * Step A: Removes `sub_iso`-induced HYDE zero-masking and state/oblast offsets from biophysical
     * HYDE covariates (`raw_hyde_dens`, `hyde_hab_dens`, `hyde_rur_1900`, `hab_mask`) before kriging,
     * eliminating rectangular `sub_iso` boundaries (Betpak-Dala 45,8 N, Uzbek Ustyurt, Alakol) and
     * steppe Swiss-cheese cutouts.
     * @alias SarayKrigingRunner.A_removeSubIsoHydeOffsetsAndMasking
     *
     * @param {Object} arg0_mask_data
     * @param {Object} arg1_bio_covs
     */
    static A_removeSubIsoHydeOffsetsAndMasking (arg0_mask_data, arg1_bio_covs) {
      //Convert from parameters
      let mask_data = arg0_mask_data;
      let bio_covs = arg1_bio_covs;

      //Guard clauses
      if (!mask_data || !bio_covs) return;

      //Declare local instance variables
      let cell_area = mask_data.cell_land_area;
      let elev_valid = bio_covs.elev_valid || null;
      let n_valid = mask_data.valid_cell_count;
      let perm_ice = bio_covs.perm_ice;
      let r19_dens = new Float32Array(n_valid);
      let sub_iso = bio_covs.sub_iso_valid || null;
      let u_elev = bio_covs.u_elev || null;
      let u_terrain = bio_covs.u_terrain || null;

      //Function body
      for (let i = 0; i < n_valid; i++) {
        let la_i = Math.max(1.0, cell_area[i]);

        if (bio_covs.hyde_rur_1900) r19_dens[i] = bio_covs.hyde_rur_1900[i]/la_i;
      }

      let repairField = function (arg0_arr) {
        if (!arg0_arr) return arg0_arr;
        let sm_wide = ViscountHUResidualHelpers.smoothGaussianGrid(mask_data, arg0_arr, 12, 3, null, false, null, elev_valid);
        let filled = Float32Array.from(arg0_arr);

        for (let i = 0; i < n_valid; i++) {
          if (perm_ice && perm_ice[i] <= 0.05) continue;
          if (elev_valid && elev_valid[i] >= 3650.0) continue;
          if (u_elev && u_elev[i] <= 0.10) continue;
          if (filled[i] < 0.005 && sm_wide[i] > filled[i]) {
            let t_w = u_terrain ? (0.55 + 0.45*Math.min(1.0, u_terrain[i])) : 1.0;

            filled[i] = Math.max(filled[i], sm_wide[i]*t_w);
          }
        }
        if (sub_iso)
          return ViscountCentaurDasymetricDetail.C_removeSubIsoCliffsPreserveMicroTexture(
            mask_data, filled, sub_iso, 0.004, 10, 0.04, 4.8, true, elev_valid
          );
        return filled;
      };

      let clean_raw = repairField(bio_covs.raw_hyde_dens);
      let clean_hab = repairField(bio_covs.hyde_hab_dens);
      let clean_r19 = repairField(r19_dens);

      for (let i = 0; i < n_valid; i++) {
        let la_i = Math.max(1.0, cell_area[i]);

        if (bio_covs.raw_hyde_dens && clean_raw) bio_covs.raw_hyde_dens[i] = clean_raw[i];
        if (bio_covs.hyde_hab_dens && clean_hab) bio_covs.hyde_hab_dens[i] = clean_hab[i];
        if (bio_covs.hyde_rur_1900 && clean_r19) bio_covs.hyde_rur_1900[i] = clean_r19[i]*la_i;
        if (bio_covs.hab_mask) {
          let is_ice = Boolean(perm_ice && perm_ice[i] <= 0.05);
          let is_nival = Boolean((elev_valid && elev_valid[i] >= 4200.0) || (u_elev && u_elev[i] <= 0.095));

          bio_covs.hab_mask[i] = (!is_ice && !is_nival) ? 1 : 0;
        }
      }
    }

    /**
     * Step B: Builds active period metadata list matching `ViscountMaternKriging.E_fitCarryCapacityResidualSurface`
     * so `ViscountHUResidualKriging.evaluateAllPeriodResidualSurfaces` can run directly with repaired `bio_covs`.
     * @alias SarayKrigingRunner.B_buildActivePeriods
     *
     * @param {Object} arg0_krig_bundle
     *
     * @returns {Array<Object>}
     */
    static B_buildActivePeriods (arg0_krig_bundle) {
      //Convert from parameters
      let bundle = arg0_krig_bundle;

      //Guard clauses
      if (!bundle || !bundle.config || !bundle.kriging_models) return [];

      //Declare local instance variables
      let active_periods = [];
      let period_configs = Array.isArray(bundle.config.periods) ? bundle.config.periods : [];

      //Function body
      for (let p = 0; p < period_configs.length; p++) {
        let p_cfg = period_configs[p];
        let pkey = p_cfg.key;
        let model = bundle.kriging_models[pkey];

        if (!model) continue;
        active_periods.push({
          c1: model.c1_weight,
          c2: model.c2_weight,
          cfg: p_cfg,
          inv_tau1: 1/Math.max(0.4, model.tau1_dimensionless || bundle.tau1_dimensionless),
          inv_tau2: 1/Math.max(0.8, model.tau2_dimensionless || bundle.tau2_dimensionless),
          model: model,
          pkey: pkey,
          var_restore: model.centroid_variance_restoration || 1.0,
          w: model.dual_weights
        });
      }

      //Return statement
      return active_periods;
    }

    /**
     * Step C: Replaces the hard binary 6-px site-disk cutoff with a smooth continuous Euclidean distance
     * and carrying-capacity taper in log-space onto `1.kriged_rasters` (`surface.fields`), eliminating
     * Swiss-cheese holes and high-gradient rings whilst maintaining `<= 1e-6` baseline in hyper-arid
     * uninhabitable desert cores (`audit_kriging_sharpness` `unhab_leak = 0`).
     * @alias SarayKrigingRunner.C_applySmoothHabitabilityTapering
     *
     * @param {Object} arg0_domain
     * @param {Object} arg1_surface
     * @param {Object} [arg2_options]
     *  @param {boolean} [arg2_options.enforce_unhab_floor_only=false]
     *
     * @returns {Uint8Array|undefined}
     */
    static C_applySmoothHabitabilityTapering (arg0_domain, arg1_surface, arg2_options) {
      //Convert from parameters
      let domain = arg0_domain;
      let surface = arg1_surface;
      let options = (arg2_options) ? arg2_options : {};

      //Guard clauses
      if (!domain || !surface || !surface.kriging_bundle || !surface.fields) return;

      //Declare local instance variables
      let bio_covs = surface.bio_covs;
      let cla_arr = surface.kriging_bundle.mask_data.cell_land_area;
      let field_keys = Object.keys(surface.fields);
      let gh = surface.kriging_bundle.mask_data.grid_height || 2160;
      let gw = surface.kriging_bundle.mask_data.grid_width || 4320;
      let mask_data = surface.kriging_bundle.mask_data;
      let n_valid = mask_data.valid_cell_count;
      let uopp_valid = (bio_covs && bio_covs.uopp_valid) ? bio_covs.uopp_valid : null;
      let v_idx = mask_data.valid_indices;

      //Function body
      if (options.enforce_unhab_floor_only && options.unhab_grid) {
        let ug = options.unhab_grid;

        for (let i = 0; i < field_keys.length; i++) {
          let f_arr = surface.fields[field_keys[i]];

          if (!f_arr) continue;
          for (let x = 0; x < n_valid; x++) {
            if (f_arr[x] > 0 && ug[v_idx[x]] === 1) f_arr[x] = 0;
          }
        }
        return ug;
      }
      let readF32 = (arg0_rel) => {
        let p_abs = path.join(this.PROJECT_ROOT, arg0_rel);

        if (!fs.existsSync(p_abs)) return null;
        let d = PNG.sync.read(fs.readFileSync(p_abs)).data;
        let out = new Float32Array(gw*gh);

        for (let k = 0; k < gw*gh; k++) {
          let v = d.readFloatBE(k*4);

          if (Number.isFinite(v) && v > 0) out[k] = v;
        }
        return out;
      };

      let p15 = readF32("histmap/2.data_cleaning/landuse_HYDE/rasters/popc_1500AD.png");
      let p10 = readF32("histmap/2.data_cleaning/landuse_HYDE/rasters/popc_1000AD.png");
      let kk10 = readF32("histmap/1.data_raw/population_KK10LUH2/KK10/KK10_1500.png");
      let site_grid = new Uint8Array(gw*gh);
      let gj_dir = path.join(mask_data.domain_dir, "geojson");

      if (fs.existsSync(gj_dir)) {
        let gjs = fs.readdirSync(gj_dir).filter(function (arg0_f) { return /\.geojson$/i.test(arg0_f); });

        for (let i = 0; i < gjs.length; i++) {
          try {
            let gj = JSON.parse(fs.readFileSync(path.join(gj_dir, gjs[i]), "utf8"));
            let feats = Array.isArray(gj.features) ? gj.features : [];

            for (let x = 0; x < feats.length; x++) {
              let geom = feats[x] && feats[x].geometry;

              if (!geom || geom.type !== "Point" || !Array.isArray(geom.coordinates)) continue;
              let r = Math.min(gh - 1, Math.max(0, Math.floor((90.0 - Number(geom.coordinates[1]))*gh/180.0)));
              let c = Math.min(gw - 1, Math.max(0, Math.floor((Number(geom.coordinates[0]) + 180.0)*gw/360.0)));

              site_grid[r*gw + c] = 1;
            }
          } catch (e) {}
        }
      }

      let doc_oasis_grid = new Uint8Array(gw*gh);
      let doc_sites_p = path.join(mask_data.domain_dir, "config/documented_site_pixels.json");
      let doc_sett_p = path.join(mask_data.domain_dir, "config/documented_settlements.json");

      if (fs.existsSync(doc_sites_p)) {
        try {
          let parsed = JSON.parse(fs.readFileSync(doc_sites_p, "utf8"));
          let flat = Array.isArray(parsed.pixel_indices) ? parsed.pixel_indices : [];

          for (let i = 0; i < flat.length; i++) {
            let gidx = Number(flat[i]);

            if (gidx >= 0 && gidx < gw*gh) doc_oasis_grid[gidx] = 1;
          }
        } catch (e) {}
      }
      if (fs.existsSync(doc_sett_p)) {
        try {
          let parsed = JSON.parse(fs.readFileSync(doc_sett_p, "utf8"));
          let s_list = Array.isArray(parsed.settlements) ? parsed.settlements : [];

          for (let i = 0; i < s_list.length; i++) {
            let s = s_list[i];

            if (!s || !Number.isFinite(Number(s.lat)) || !Number.isFinite(Number(s.lon))) continue;
            let sr = Math.min(gh - 1, Math.max(0, Math.floor((90.0 - Number(s.lat))*gh/180.0)));
            let sc = Math.min(gw - 1, Math.max(0, Math.floor((Number(s.lon) + 180.0)*gw/360.0)));

            doc_oasis_grid[sr*gw + sc] = 1;
          }
        } catch (e) {}
      }

      let dhk_raw = new Float32Array(n_valid);
      let edt_doc_oasis = this.computeExactEdt2d(doc_oasis_grid, gw, gh);
      let edt_site = this.computeExactEdt2d(site_grid, gw, gh);
      let unhab_grid = new Uint8Array(gw*gh);

      let k_eff_base = (bio_covs && bio_covs.k_eff_base) ? bio_covs.k_eff_base : null;

      for (let x = 0; x < n_valid; x++) {
        let gi = v_idx[x];
        let cla = Math.max(1.0, cla_arr[x]);
        let dh = Math.max(p15 ? p15[gi] : 0, p10 ? p10[gi] : 0)/cla;
        let dk = kk10 ? (kk10[gi]/cla) : 0;
        let kv = k_eff_base ? k_eff_base[x] : 0;

        dhk_raw[x] = Math.max(dh, dk);
        if (kv < 0.003 && dh < 0.002 && dk < 0.002 && edt_doc_oasis[gi] > 2.0 && edt_site[gi] > 6.0)
          unhab_grid[gi] = 1;
      }

      let floor_soft = 5e-4;
      let log_dhk = new Float32Array(n_valid);

      for (let x = 0; x < n_valid; x++)
        log_dhk[x] = Math.log10(Math.max(2e-4, dhk_raw[x]));

      let sm_log_dhk = ViscountHUResidualHelpers.smoothGaussianGrid(mask_data, log_dhk, 8, 3, null, false, null, bio_covs ? bio_covs.elev_valid : null);
      let u_coast = (bio_covs && bio_covs.u_coastal) ? bio_covs.u_coastal : null;
      let u_fluv = (bio_covs && bio_covs.u_fluvial) ? bio_covs.u_fluvial : null;
      let log_soft = Math.log(floor_soft);

      for (let i = 0; i < field_keys.length; i++) {
        let f_arr = surface.fields[field_keys[i]];

        if (!f_arr) continue;
        if (options && options.enforce_unhab_floor_only) {
          for (let x = 0; x < n_valid; x++) {
            if (f_arr[x] > 0 && unhab_grid[v_idx[x]] === 1) f_arr[x] = 0;
          }
          continue;
        }
        if (uopp_valid)
          this.capOasisMetroUrbanCores(mask_data, f_arr, uopp_valid, 0.88);
        for (let x = 0; x < n_valid; x++) {
          //Preserve Hollinger submerged palaeocoastline / permanent ice cells (`<= 0`) untouched
          if (f_arr[x] <= 0) continue;

          //Gentle continuous desert-margin attenuation over wide-smoothed HYDE+KK10 (zero hard craters on 2.population_rasters)
          let lsd = sm_log_dhk[x];

          if (lsd < -1.45) {
            let h_s = Math.max(0.0, Math.min(1.0, (lsd - (-2.75))/((-1.45) - (-2.75))));
            let w_h = h_s*h_s*(3.0 - 2.0*h_s);
            let hydro_w = (u_fluv && u_coast && lsd > -3.0) ?
              0.30*Math.max(0.0, Math.min(1.0, (Math.max(u_fluv[x], u_coast[x]) - 0.10)/0.40)) : 0.0;
            let bio_w = Math.min(1.0, Math.max(w_h, hydro_w));

            if (f_arr[x] > floor_soft) {
              f_arr[x] = Math.exp(bio_w*Math.log(f_arr[x]) + (1.0 - bio_w)*log_soft);
            }
          }
        }
      }

      //Return statement
      return unhab_grid;
    }

    /**
     * Secondary urban-core cap preventing modern Tashkent/Almaty/Astana/Bishkek/Ashgabat/Dushanbe/Shymkent
     * metropolitan footprints from backprojecting onto pre-industrial surfaces.
     * @alias SarayKrigingRunner.capOasisMetroUrbanCores
     *
     * @param {Object} arg0_mask_data
     * @param {Float32Array} arg1_field
     * @param {Float32Array} arg2_uopp_valid
     * @param {number} [arg3_max_mult=0.88]
     */
    static capOasisMetroUrbanCores (arg0_mask_data, arg1_field, arg2_uopp_valid, arg3_max_mult) {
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
     * Exact separable O(W*H) Felzenszwalb-Huttenlocher 2D Euclidean distance transform over binary seed mask.
     * @alias SarayKrigingRunner.computeExactEdt2d
     *
     * @param {Uint8Array} arg0_seed_grid
     * @param {number} arg1_width
     * @param {number} arg2_height
     *
     * @returns {Float32Array}
     */
    static computeExactEdt2d (arg0_seed_grid, arg1_width, arg2_height) {
      //Convert from parameters
      let seeds = arg0_seed_grid;
      let w = arg1_width;
      let h = arg2_height;

      //Declare local instance variables
      let inf = 1e12;
      let d2 = new Float32Array(w*h);
      let out = new Float32Array(w*h);
      let v = new Int32Array(Math.max(w, h));
      let z = new Float64Array(Math.max(w, h) + 1);
      let f = new Float64Array(Math.max(w, h));

      //Function body
      for (let r = 0; r < h; r++) {
        let ro = r*w;
        let last = -1;

        for (let c = 0; c < w; c++) {
          if (seeds[ro + c]) last = c;
          d2[ro + c] = (last >= 0) ? (c - last)*(c - last) : inf;
        }
        last = -1;
        for (let c = w - 1; c >= 0; c--) {
          if (seeds[ro + c]) last = c;
          if (last >= 0) {
            let dc = (last - c)*(last - c);

            if (dc < d2[ro + c]) d2[ro + c] = dc;
          }
        }
      }

      for (let c = 0; c < w; c++) {
        for (let r = 0; r < h; r++) f[r] = d2[r*w + c];
        let k = 0;

        v[0] = 0;
        z[0] = -1e20;
        z[1] = 1e20;
        for (let q = 1; q < h; q++) {
          let s = ((f[q] + q*q) - (f[v[k]] + v[k]*v[k]))/(2.0*q - 2.0*v[k]);

          while (s <= z[k]) {
            k--;
            s = ((f[q] + q*q) - (f[v[k]] + v[k]*v[k]))/(2.0*q - 2.0*v[k]);
          }
          k++;
          v[k] = q;
          z[k] = s;
          z[k + 1] = 1e20;
        }
        k = 0;
        for (let q = 0; q < h; q++) {
          while (z[k + 1] < q) k++;
          let dr = q - v[k];

          out[q*w + c] = Math.sqrt(dr*dr + f[v[k]]);
        }
      }

      //Return statement
      return out;
    }

    /**
     * Step D: Applies mass-conserving slope-limited flux relaxation across inhabited cell pairs whose
     * adjacent density jump exceeds 3,1x (0,491 log10 decades), removing razor-sharp desert/mountain/census
     * cliff walls in `1.kriged_rasters` and `2.population_rasters` while leaving smooth terrain 100% intact.
     * @alias SarayKrigingRunner.D_decliffSurfacesAndBenchmarkRasters
     *
     * @param {Object} arg0_mask_data
     * @param {string} arg1_pop_dir
     * @param {Object|null} arg2_surface_fields
     * @param {Uint8Array|null} arg3_unhab_grid
     */
    static D_decliffSurfacesAndBenchmarkRasters (arg0_mask_data, arg1_pop_dir, arg2_surface_fields, arg3_unhab_grid) {
      //Convert from parameters
      let mask_data = arg0_mask_data;
      let pop_dir = arg1_pop_dir || "";
      let surface_fields = arg2_surface_fields || null;
      let unhab_grid = arg3_unhab_grid || null;

      //Guard clauses
      if (!mask_data) return;

      //Declare local instance variables
      let cla = mask_data.cell_land_area;
      let gh = mask_data.grid_height || 2160;
      let gw = mask_data.grid_width || 4320;
      let n_valid = mask_data.valid_cell_count;
      let v_idx = mask_data.valid_indices;
      let g2v = new Int32Array(gw*gh).fill(-1);

      //Function body
      for (let i = 0; i < n_valid; i++) g2v[v_idx[i]] = i;
      let edge_u = [];
      let edge_v = [];

      for (let x = 0; x < n_valid; x++) {
        if (cla[x] < 5.0) continue;
        let gi = v_idx[x];
        let r = Math.floor(gi/gw);
        let c = gi % gw;
        let vr = g2v[r*gw + ((c + 1) % gw)];

        if (vr >= 0 && cla[vr] >= 5.0) { edge_u.push(x); edge_v.push(vr); }
        if (r + 1 < gh) {
          let vd = g2v[(r + 1)*gw + c];

          if (vd >= 0 && cla[vd] >= 5.0) { edge_u.push(x); edge_v.push(vd); }
        }
      }
      g2v = null;
      let e_u = Int32Array.from(edge_u);
      let e_v = Int32Array.from(edge_v);
      let n_e = e_u.length;

      edge_u = null;
      edge_v = null;

      let relaxMassConserving = function (arg0_arr, arg1_is_headcount, arg2_max_passes) {
        let arr = arg0_arr;
        let is_hc = Boolean(arg1_is_headcount);
        let max_passes = arg2_max_passes || 24;
        let min_lo = is_hc ? 0.025 : 8e-5;
        let max_ratio = 3.1;
        let target_ratio = 2.65;
        let delta = new Float64Array(n_valid);

        for (let pass = 0; pass < max_passes; pass++) {
          let moved = 0;

          delta.fill(0);
          for (let e = 0; e < n_e; e++) {
            let u = e_u[e];
            let v = e_v[e];

            if (!is_hc && unhab_grid && (unhab_grid[v_idx[u]] === 1 || unhab_grid[v_idx[v]] === 1)) continue;
            let fu = arr[u];
            let fv = arr[v];

            if (fu < min_lo || fv < min_lo) continue;
            let du = is_hc ? fu/cla[u] : fu;
            let dv = is_hc ? fv/cla[v] : fv;
            let hi_is_u = (du >= dv);
            let d_hi = hi_is_u ? du : dv;
            let d_lo = hi_is_u ? dv : du;

            if (d_hi <= max_ratio*d_lo) continue;
            let idx_hi = hi_is_u ? u : v;
            let idx_lo = hi_is_u ? v : u;
            let a_hi = is_hc ? cla[idx_hi] : 1.0;
            let a_lo = is_hc ? cla[idx_lo] : 1.0;
            let f_hi = hi_is_u ? fu : fv;
            let total_m = d_hi*a_hi + d_lo*a_lo;
            let target_d_lo = total_m/(target_ratio*a_hi + a_lo);
            let needed_flux = a_lo*(target_d_lo - d_lo);
            let flux = Math.min(0.18*needed_flux, 0.16*f_hi);

            if (flux > 0) {
              delta[idx_hi] -= flux;
              delta[idx_lo] += flux;
              moved++;
            }
          }
          if (moved === 0) break;
          for (let i = 0; i < n_valid; i++) {
            if (delta[i] !== 0) arr[i] = Math.max(0, arr[i] + delta[i]);
          }
        }
      };

      //1. Decliff `1.kriged_rasters` period surfaces (preserving unhabited desert floor `8e-7`)
      if (surface_fields) {
        let f_keys = Object.keys(surface_fields);

        for (let i = 0; i < f_keys.length; i++) {
          let f_arr = surface_fields[f_keys[i]];

          if (f_arr) relaxMassConserving(f_arr, false, 32);
        }
      }

      //2. Decliff all written `2.population_rasters` PNGs strictly conserving regional/steppe mass
      if (pop_dir && fs.existsSync(pop_dir)) {
        if (typeof global.gc === "function") global.gc();
        let pop_files = fs.readdirSync(pop_dir).filter(function (arg0_f) { return /\.png$/i.test(arg0_f); }).sort();
        let reused_img = new PNG({ colorType: 6, height: gh, width: gw });
        let tmp_f = new Float32Array(n_valid);

        reused_img.data.fill(0);
        for (let i = 0; i < pop_files.length; i++) {
          let fp = path.join(pop_dir, pop_files[i]);
          let file_buf = fs.readFileSync(fp);
          let png = PNG.sync.read(file_buf);
          let has_cliff = false;

          file_buf = null;
          for (let x = 0; x < n_valid; x++) {
            let v = png.data.readFloatBE(v_idx[x]*4);

            tmp_f[x] = (Number.isFinite(v) && v > 0) ? v : 0;
          }
          png = null;
          for (let e = 0; e < n_e; e++) {
            let u = e_u[e];
            let v = e_v[e];

            if (tmp_f[u] >= 0.04 && tmp_f[v] >= 0.04) {
              let du = tmp_f[u]/cla[u];
              let dv = tmp_f[v]/cla[v];

              if (du > 3.4*dv || dv > 3.4*du) { has_cliff = true; break; }
            }
          }
          if (!has_cliff) {
            if (typeof global.gc === "function" && (i % 5 === 4)) global.gc();
            continue;
          }
          relaxMassConserving(tmp_f, true, 48);
          for (let x = 0; x < n_valid; x++) {
            let off = v_idx[x]*4;
            let v = tmp_f[x];

            if (v > 0 && Number.isFinite(v)) reused_img.data.writeFloatBE(v, off);
            else reused_img.data.writeUInt32BE(0, off);
          }
          let out_buf = PNG.sync.write(reused_img, { colorType: 6, deflateLevel: 1, filterType: 0 });

          fs.writeFileSync(fp, out_buf);
          out_buf = null;
          if (typeof global.gc === "function") global.gc();
        }
      }
    }

    /**
     * Step E: Computes empirical per-jurisdiction archaeological provenance coverage (`kazakhstan`,
     * `uzbekistan`, `turkmenistan`, `kyrgyzstan`, `tajikistan`) and attaches POLARIS frontier
     * harmonisation summaries directly into `config/kriging_diagnostics.json`.
     * @alias SarayKrigingRunner.E_writeJurisdictionAndFrontierDiagnostics
     *
     * @param {Object} arg0_domain
     * @param {Object} arg1_frontier_meta
     */
    static E_writeJurisdictionAndFrontierDiagnostics (arg0_domain, arg1_frontier_meta) {
      //Convert from parameters
      let domain = arg0_domain;
      let frontier_meta = arg1_frontier_meta || null;

      //Guard clauses
      if (!domain || !domain.mask_data) return;

      //Declare local instance variables
      let diag_path = path.join(domain.mask_data.domain_dir, domain.config.kriging_metadata_filename || "config/kriging_diagnostics.json");
      let gj_path = path.join(domain.mask_data.domain_dir, "geojson/00_all_periods.geojson");
      let iso_path = path.join(this.PROJECT_ROOT, "histmap/1.data_raw/metadata_HYDE/general_files/iso_cr.asc");

      //Function body
      if (!fs.existsSync(diag_path)) return;
      let diag = JSON.parse(fs.readFileSync(diag_path, "utf8"));
      let j_cov = {
        kazakhstan: { catchments: 0, crowd_share: 0, primary_registers: ["UCL CAAL", "Margulan Inst./Adilet Order 88", "Tegiszhol C14", "ArchAtlas"], regional_sites: 0 },
        kyrgyzstan: { catchments: 0, crowd_share: 0, primary_registers: ["UCL CAAL", "NAS KR", "Pleiades", "Published Excavations"], regional_sites: 0 },
        tajikistan: { catchments: 0, crowd_share: 0, primary_registers: ["UCL CAAL", "Donish Inst.", "Pleiades", "Published Excavations"], regional_sites: 0 },
        turkmenistan: { catchments: 0, crowd_share: 0, primary_registers: ["UCL CAAL", "YuTAKE/Merv", "Al-Thurayya", "Pleiades"], regional_sites: 0 },
        uzbekistan: { catchments: 0, crowd_share: 0, primary_registers: ["UCL CAAL", "Cabinet Res. 846", "Al-Thurayya", "Samarkand Inst."], regional_sites: 0 }
      };
      let iso_map = { 398: "kazakhstan", 417: "kyrgyzstan", 762: "tajikistan", 795: "turkmenistan", 860: "uzbekistan" };

      if (fs.existsSync(iso_path) && fs.existsSync(gj_path)) {
        let lines = fs.readFileSync(iso_path, "utf8").split(/\r?\n/);
        let iso_grid = new Int32Array(4320*2160);
        let k = 0;

        for (let r = 6; r < lines.length && k < 4320*2160; r++) {
          let parts = lines[r].trim().split(/\s+/);

          for (let x = 0; x < parts.length && k < 4320*2160; x++) {
            if (!parts[x]) continue;
            let v = parseInt(parts[x], 10);

            iso_grid[k++] = (v === -9999 || Number.isNaN(v)) ? 0 : v;
          }
        }

        let gj = JSON.parse(fs.readFileSync(gj_path, "utf8"));
        let feats = Array.isArray(gj.features) ? gj.features : [];

        for (let i = 0; i < feats.length; i++) {
          let props = (feats[i] && feats[i].properties) || {};
          let geom = feats[i] && feats[i].geometry;

          if (props.is_frontier_buffer || !geom || !Array.isArray(geom.coordinates)) continue;
          let r = Math.min(2159, Math.max(0, Math.floor((90.0 - Number(geom.coordinates[1]))*2160.0/180.0)));
          let c = Math.min(4319, Math.max(0, Math.floor((Number(geom.coordinates[0]) + 180.0)*4320.0/360.0)));
          let jkey = iso_map[iso_grid[r*4320 + c]];

          if (!jkey || !j_cov[jkey]) continue;
          j_cov[jkey].catchments++;
          j_cov[jkey].regional_sites += Number(props.total_sites_all_periods || props.site_count || 0);
        }
        let j_keys = Object.keys(j_cov);

        for (let i = 0; i < j_keys.length; i++)
          j_cov[j_keys[i]].regional_sites = Number(j_cov[j_keys[i]].regional_sites.toFixed(2));
      }

      diag.jurisdiction_arch_coverage = j_cov;
      diag.arch_crowd_share = 0;
      diag.arch_regional_share = 1;
      if (frontier_meta) {
        diag.polaris_frontier_harmonisation = {
          elapsed_seconds: frontier_meta.elapsed_seconds,
          harmonised_years: frontier_meta.harmonised_years,
          probe_years: {
            y_1000: frontier_meta.year_diagnostics ? frontier_meta.year_diagnostics[1000] : null,
            y_1200: frontier_meta.year_diagnostics ? frontier_meta.year_diagnostics[1200] : null,
            y_1500: frontier_meta.year_diagnostics ? frontier_meta.year_diagnostics[1500] : null,
            y_1700: frontier_meta.year_diagnostics ? frontier_meta.year_diagnostics[1700] : null,
            y_1900: frontier_meta.year_diagnostics ? frontier_meta.year_diagnostics[1900] : null
          }
        };
      }
      fs.writeFileSync(diag_path, JSON.stringify(diag, null, 2));
    }

    /**
     * Executes full Matérn kriging + 129-year dasymetric residual raster synthesis for SARAY.
     * @alias SarayKrigingRunner.run
     *
     * @returns {Object}
     */
    static run () {
      let t0 = Date.now();
      let domain = ViscountMaternKriging.A_loadDomainConfigAndSites(this.CONFIG_REL, { project_root: this.PROJECT_ROOT });
      let obs = ViscountMaternKriging.B_computeEmpiricalBayesIntensities(domain);
      let krig = ViscountMaternKriging.C_fitTwoScaleNonStationaryMatern(obs);
      let surface = ViscountMaternKriging.E_fitCarryCapacityResidualSurface(krig, { disable_biophysical_covariates: true });
      let bio_covs = ViscountBiophysicalCovariates.buildStaticCovariates(krig.mask_data, krig.config, krig.obs_bundle);

      this.A_removeSubIsoHydeOffsetsAndMasking(krig.mask_data, bio_covs);
      let active_periods = this.B_buildActivePeriods(krig);
      let hu_out = ViscountHUResidualKriging.evaluateAllPeriodResidualSurfaces(krig, bio_covs, active_periods, surface.hab_cache);

      let mask_data = krig.mask_data;
      let pop_dir = path.join(mask_data.domain_dir, domain.config.output_population_rasters_subfolder || "2.population_rasters");

      surface.bio_covs = bio_covs;
      surface.fields = hu_out.fields;
      surface.residual_fields = hu_out.residual_fields;
      surface.wls_betas_by_period = hu_out.wls_betas_by_period;
      surface.wls_covariates_active = true;

      let unhab_grid = this.C_applySmoothHabitabilityTapering(domain, surface);
      let raster_meta = ViscountHUResidualKriging.generateAllBenchmarkPopulationRasters(surface, { is_polynesia: false });

      if (surface.hab_cache && typeof surface.hab_cache.clear === "function") surface.hab_cache.clear();
      surface.bio_covs = null;
      surface.residual_fields = null;
      bio_covs = null;
      hu_out = null;
      obs = null;
      if (typeof global.gc === "function") global.gc();
      let frontier_meta = SarayPolarisFrontierHarmoniser.D_harmoniseAllRasters(surface, { project_root: this.PROJECT_ROOT });

      if (typeof global.gc === "function") global.gc();
      this.C_applySmoothHabitabilityTapering(domain, surface, { enforce_unhab_floor_only: true, unhab_grid: unhab_grid });
      this.D_decliffSurfacesAndBenchmarkRasters(mask_data, "", surface.fields, unhab_grid);
      let diag = ViscountMaternKriging.F_exportBenchmarkRastersAndDiagnostics(surface);

      this.E_writeJurisdictionAndFrontierDiagnostics(domain, frontier_meta);
      surface = null;
      krig = null;
      domain = null;
      unhab_grid = null;
      if (typeof global.gc === "function") global.gc();
      this.D_decliffSurfacesAndBenchmarkRasters(mask_data, pop_dir, null, null);

      //Return statement
      return {
        diag: diag,
        elapsed_seconds: Number(((Date.now() - t0)/1000).toFixed(2)),
        frontier_meta: frontier_meta,
        raster_meta: raster_meta
      };
    }
  };
}

if (require.main === module) {
  let res = global.SarayKrigingRunner.run();

  console.log(JSON.stringify({
    elapsed_seconds: res.elapsed_seconds,
    frontier_elapsed_seconds: res.frontier_meta ? res.frontier_meta.elapsed_seconds : 0,
    frontier_harmonised_years: res.frontier_meta ? res.frontier_meta.harmonised_years : 0,
    frontier_1900: res.frontier_meta && res.frontier_meta.year_diagnostics ? res.frontier_meta.year_diagnostics[1900] : null,
    generated_years: res.raster_meta.generated_years,
    tau1_dimensionless: res.diag.tau1_dimensionless,
    tau2_dimensionless: res.diag.tau2_dimensionless,
    valid_cells: res.diag.valid_cells,
    wls_covariates_active: res.diag.wls_covariates_active
  }, null, 2));
}
