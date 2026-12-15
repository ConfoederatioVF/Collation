//Initialise functions
{
  let fs = global.fs || require("fs");
  let JSON5 = global.JSON5 || require("json5");
  let path = global.path || require("path");
  let { PNG } = global.pngjs || require("pngjs");
  let centaur_dir = (typeof __dirname !== "undefined" && fs.existsSync(path.join(__dirname, "ViscountHUResidualHelpers.js"))) ?
    __dirname :
    path.resolve(process.cwd(), "histmap/3.data_transform/population_Substrata.viscount/centaur");
  let viscount_dir = (typeof __dirname !== "undefined" && fs.existsSync(path.resolve(__dirname, "../ViscountUrbanMask.js"))) ?
    path.resolve(__dirname, "..") :
    path.resolve(process.cwd(), "histmap/3.data_transform/population_Substrata.viscount");

  if (!global.ViscountCentaurDasymetricDetail && typeof require !== "undefined") require(path.join(centaur_dir, "ViscountCentaurDasymetricDetail.js"));
  if (!global.ViscountCountyCensusFrontier && typeof require !== "undefined") require(path.join(centaur_dir, "ViscountCountyCensusFrontier.js"));
  if (!global.ViscountDasymetricResidualSolver && typeof require !== "undefined") require(path.join(viscount_dir, "ViscountDasymetricResidualSolver.js"));
  if (!global.ViscountHUResidualHelpers && typeof require !== "undefined") require(path.join(centaur_dir, "ViscountHUResidualHelpers.js"));
  if (!global.ViscountUrbanMask && typeof require !== "undefined") require(path.join(viscount_dir, "ViscountUrbanMask.js"));
  /**
   * Per-Hydrological-Unit (HU) Declarative Residual Kriging, Cross-Border HYDE De-Cliffing,
   * Documented-Settlement & Dendrochronology Kernel Composer, and Census-to-Satellite Transition Engine
   * for `CENTAUR-II` (`Northern America` & `Hawai'i/American Polynesia`).
   *
   * @class ViscountHUResidualKriging
   */
  global.ViscountHUResidualKriging = class {
    /**
     * Step A: Builds per-pixel smoothed HU admixture arrays (`w_hyde`..`w_coastal`, `t0`, `t1`),
     * documented settlements list, and dendrochronology curves on the domain mask.
     * @alias ViscountHUResidualKriging.A_buildHUAdmixtureAndSettlementContext
     *
     * @param {Object} arg0_mask_data
     * @param {Object} arg1_bio_covs
     * @param {Object} arg2_config
     *
     * @returns {Object}
     */
    static A_buildHUAdmixtureAndSettlementContext (arg0_mask_data, arg1_bio_covs, arg2_config) {
      //Convert from parameters
      let mask_data = arg0_mask_data;
      let bio_covs = arg1_bio_covs;
      let config = (arg2_config) ? arg2_config : {};

      //Declare local instance variables
      let adm_cfg_rel = (config.kriging_config && config.kriging_config.hu_admixture_config) ?
        config.kriging_config.hu_admixture_config :
        "histmap/3.data_transform/population_Substrata.viscount/centaur/config/centaur_hu_admixture.json5";
      let adm_cfg_abs = path.resolve(mask_data.project_root || ".", adm_cfg_rel);
      let adm_obj = fs.existsSync(adm_cfg_abs) ? JSON5.parse(fs.readFileSync(adm_cfg_abs, "utf8")) : {};
      let bbox = ViscountHUResidualHelpers.computeMaskBBox(mask_data);
      let cov_paths = (config.kriging_config && config.kriging_config.covariate_paths) ?
        config.kriging_config.covariate_paths : {};
      let def_p = adm_obj.default_admixture || {
        census_taper_end: 1880,
        census_taper_start: 1800,
        w_coastal: 0.06,
        w_dendro: 0.00,
        w_fluvial: 0.08,
        w_hyde: 0.42,
        w_landuse: 0.22,
        w_settlement: 0.22
      };
      let dendro_path = path.join(mask_data.domain_dir || "", "config/dendro_occupation_series.json");
      let dendro_regions = [];
      let elev_valid = (bio_covs && bio_covs.elev_valid) ? bio_covs.elev_valid : null;
      let h = mask_data.grid_height;
      let hu_assign = new Int16Array(mask_data.valid_cell_count).fill(-1);
      let hu_id_list = ["default"];
      let hu_profiles = adm_obj.hu_profiles || {};
      let manifest_rel = adm_obj.areal_masks_manifest ||
        (config.kriging_config && config.kriging_config.areal_masks_manifest) ||
        (adm_cfg_rel.includes("centaur") ? "histmap/1.data_raw/population_regional/CENTAUR/manifests/centaur_areal_masks.json5" : "");
      let manifest_abs = manifest_rel ? path.resolve(mask_data.project_root || ".", manifest_rel) : "";
      let n_valid = mask_data.valid_cell_count;
      let p2v = mask_data.pixel_to_valid_idx;
      let prof_list = [def_p];
      let sett_path = cov_paths.documented_settlements_json ?
        path.resolve(mask_data.project_root || ".", cov_paths.documented_settlements_json) :
        path.join(mask_data.domain_dir || "", "config/documented_settlements.json");
      let settlements = [];
      let valid_indices = mask_data.valid_indices;
      let w = mask_data.grid_width;

      //Function body
      if (fs.existsSync(manifest_abs)) {
        let man = JSON5.parse(fs.readFileSync(manifest_abs, "utf8"));
        let specs = Array.isArray(man.specialist_masks) ? man.specialist_masks : [];

        for (let i = 0; i < specs.length; i++) {
          let sp = specs[i];
          let m_abs = path.resolve(mask_data.project_root || ".", sp.mask_path || "");

          if (!fs.existsSync(m_abs)) continue;
          let hu_idx = hu_id_list.length;
          let m_png = PNG.sync.read(fs.readFileSync(m_abs));
          let matched_px = 0;

          hu_id_list.push(sp.id);
          prof_list.push(hu_profiles[sp.id] || def_p);
          for (let x = 0; x < n_valid; x++) {
            let gidx = valid_indices[x];
            let p4 = gidx*4;

            if (m_png.data[p4 + 3] > 0 && (m_png.data[p4] | m_png.data[p4 + 1] | m_png.data[p4 + 2]) !== 0) {
              hu_assign[x] = hu_idx;
              matched_px++;
            }
          }
          if (matched_px === 0) {
            hu_id_list.pop();
            prof_list.pop();
          }
        }
      }

      //Fill any coastal/edge valid pixels lacking specialist paint via 8-neighbour multi-source BFS
      let queue = [];
      let step_dirs = [[-1, 0], [1, 0], [0, -1], [0, 1], [-1, -1], [-1, 1], [1, -1], [1, 1]];

      for (let i = 0; i < n_valid; i++)
        if (hu_assign[i] >= 0) queue.push(i);

      for (let q_head = 0; q_head < queue.length; q_head++) {
        let curr = queue[q_head];
        let gidx = valid_indices[curr];
        let r = Math.floor(gidx/w);
        let c = gidx % w;
        let lbl = hu_assign[curr];

        for (let d = 0; d < step_dirs.length; d++) {
          let nr = r + step_dirs[d][0];

          if (nr < 0 || nr >= h) continue;
          let nc = (c + step_dirs[d][1] + w) % w;
          let nv = p2v[nr*w + nc];

          if (nv >= 0 && hu_assign[nv] < 0) {
            hu_assign[nv] = lbl;
            queue.push(nv);
          }
        }
      }

      for (let i = 0; i < n_valid; i++)
        if (hu_assign[i] < 0) hu_assign[i] = 0;

      let w_hyde = new Float32Array(n_valid);
      let w_lu = new Float32Array(n_valid);
      let w_set = new Float32Array(n_valid);
      let w_den = new Float32Array(n_valid);
      let w_fluv = new Float32Array(n_valid);
      let w_coast = new Float32Array(n_valid);
      let t0_arr = new Float32Array(n_valid);
      let t1_arr = new Float32Array(n_valid);

      for (let i = 0; i < n_valid; i++) {
        let pr = prof_list[hu_assign[i]] || def_p;

        w_hyde[i] = pr.w_hyde;
        w_lu[i] = pr.w_landuse;
        w_set[i] = pr.w_settlement;
        w_den[i] = pr.w_dendro;
        w_fluv[i] = pr.w_fluvial;
        w_coast[i] = pr.w_coastal;
        t0_arr[i] = pr.census_taper_start;
        t1_arr[i] = pr.census_taper_end;
      }

      let b_rad = (n_valid < 2000) ? 2 : 6;

      w_hyde = ViscountHUResidualHelpers.smoothGaussianGrid(mask_data, w_hyde, b_rad, 3, null, false);
      w_lu = ViscountHUResidualHelpers.smoothGaussianGrid(mask_data, w_lu, b_rad, 3, null, false);
      w_set = ViscountHUResidualHelpers.smoothGaussianGrid(mask_data, w_set, b_rad, 3, null, false);
      w_den = ViscountHUResidualHelpers.smoothGaussianGrid(mask_data, w_den, b_rad, 3, null, false);
      w_fluv = ViscountHUResidualHelpers.smoothGaussianGrid(mask_data, w_fluv, b_rad, 3, null, false);
      w_coast = ViscountHUResidualHelpers.smoothGaussianGrid(mask_data, w_coast, b_rad, 3, null, false);
      t0_arr = ViscountHUResidualHelpers.smoothGaussianGrid(mask_data, t0_arr, b_rad, 3, null, false);
      t1_arr = ViscountHUResidualHelpers.smoothGaussianGrid(mask_data, t1_arr, b_rad, 3, null, false);

      if (fs.existsSync(sett_path)) {
        let raw_s = JSON.parse(fs.readFileSync(sett_path, "utf8"));
        let list = Array.isArray(raw_s.settlements) ? raw_s.settlements : [];

        for (let i = 0; i < list.length; i++) {
          let s = list[i];

          if (s.lon < bbox.min_lon || s.lon > bbox.max_lon || s.lat < bbox.min_lat || s.lat > bbox.max_lat) continue;
          let gx = Math.max(0, Math.min(w - 1, Math.floor((s.lon + 180)*w/360)));
          let gy = Math.max(0, Math.min(h - 1, Math.floor((90 - s.lat)*h/180)));
          let sv = p2v ? p2v[gy*w + gx] : -1;
          let s_elev = (sv >= 0 && elev_valid) ? elev_valid[sv] : 150.0;

          settlements.push({
            cos_lat: Math.max(0.18, Math.cos(s.lat*Math.PI/180)),
            elev_m: s_elev,
            gx: gx,
            gy: gy,
            series: s.series || []
          });
        }
      }

      if (fs.existsSync(dendro_path)) {
        let raw_d = JSON.parse(fs.readFileSync(dendro_path, "utf8"));
        let list = Array.isArray(raw_d.regions) ? raw_d.regions : [];

        for (let i = 0; i < list.length; i++) {
          let d = list[i];

          if (d.lon < bbox.min_lon || d.lon > bbox.max_lon || d.lat < bbox.min_lat || d.lat > bbox.max_lat) continue;
          let gx = Math.max(0, Math.min(w - 1, Math.floor((d.lon + 180)*w/360)));
          let gy = Math.max(0, Math.min(h - 1, Math.floor((90 - d.lat)*h/180)));

          dendro_regions.push({
            cos_lat: Math.max(0.20, Math.cos(d.lat*Math.PI/180)),
            gx: gx,
            gy: gy,
            radius_km: Number(d.radius_km) || 55,
            series: d.series || []
          });
        }
      }

      //Return statement
      return {
        centaur_dasymetric_detail: adm_obj.centaur_dasymetric_detail || null,
        county_census_frontier: adm_obj.county_census_frontier || null,
        cross_catchment_attenuation: Number.isFinite(adm_obj.cross_catchment_attenuation) ? Number(adm_obj.cross_catchment_attenuation) : 0.82,
        dendro_regions: dendro_regions,
        elevation_barrier_m: Number.isFinite(adm_obj.elevation_barrier_m) ? Number(adm_obj.elevation_barrier_m) : 650.0,
        hu_assign: hu_assign,
        hu_id_list: hu_id_list,
        hyde_prior_exponent: Number.isFinite(adm_obj.hyde_prior_exponent) ? Number(adm_obj.hyde_prior_exponent) : 0.30,
        remove_sub_iso_state_offsets: (adm_obj.remove_sub_iso_state_offsets !== undefined) ? Boolean(adm_obj.remove_sub_iso_state_offsets) : false,
        residual_clamp_max: Number.isFinite(adm_obj.residual_clamp_max) ? Number(adm_obj.residual_clamp_max) : 2.60,
        residual_clamp_min: Number.isFinite(adm_obj.residual_clamp_min) ? Number(adm_obj.residual_clamp_min) : -2.60,
        residual_gain: Number.isFinite(adm_obj.residual_gain) ? Number(adm_obj.residual_gain) : 0.90,
        settlement_max_km: Number.isFinite(adm_obj.settlement_max_km) ? Number(adm_obj.settlement_max_km) : 42.0,
        settlement_sigma1_km: Number.isFinite(adm_obj.settlement_sigma1_km) ? Number(adm_obj.settlement_sigma1_km) : 8.0,
        settlement_sigma2_km: Number.isFinite(adm_obj.settlement_sigma2_km) ? Number(adm_obj.settlement_sigma2_km) : 18.0,
        settlements: settlements,
        strict_hab_cutoff_year: Number.isFinite(adm_obj.strict_hab_cutoff_year) ? Number(adm_obj.strict_hab_cutoff_year) : 1650,
        t0_arr: t0_arr,
        t1_arr: t1_arr,
        terra_preta_period_key: adm_obj.terra_preta_period_key || null,
        terrain_weight_power: Number.isFinite(adm_obj.terrain_weight_power) ? Number(adm_obj.terrain_weight_power) : 0.85,
        urban_core_cap_mult: Number.isFinite(adm_obj.urban_core_cap_mult) ? Number(adm_obj.urban_core_cap_mult) : 0.78,
        w_coastal: w_coast,
        w_dendro: w_den,
        w_fluvial: w_fluv,
        w_hyde: w_hyde,
        w_landuse: w_lu,
        w_settlement: w_set,
        wild_fields_steppe_suppression: Boolean(adm_obj.wild_fields_steppe_suppression)
      };
    }


    /**
     * Step B: Computes macro-preserving cross-`sub_iso` terrain-aware de-cliffed urban-masked HYDE 3.5 rural
     * population density and HYDE land-use carrying capacity (`cropland + 1,5*tot_irri + 0,6*tot_rice + 0,25*grazing`)
     * for year `t`.
     * @alias ViscountHUResidualKriging.B_computeMacroPreservingDeCliffedHYDE
     */
    static B_computeMacroPreservingDeCliffedHYDE (arg0_mask_data, arg1_bio_covs, arg2_year, arg3_config, arg4_cache, arg5_strict_cut, arg6_remove_state_offsets) {
      //Convert from parameters
      let mask_data = arg0_mask_data;
      let bio_covs = arg1_bio_covs;
      let year = Number(arg2_year) || 0;
      let config = (arg3_config) ? arg3_config : {};
      let cache = arg4_cache;
      let strict_cut = Number.isFinite(arg5_strict_cut) ? Number(arg5_strict_cut) : 1650;
      let remove_state_offsets = Boolean(arg6_remove_state_offsets);

      //Guard clauses
      let ckey = `hu_hyde_decliff_${year}_${strict_cut}_${remove_state_offsets ? 1 : 0}`;
      if (cache && cache.has(ckey)) return cache.get(ckey);

      //Declare local instance variables
      let cell_area = ViscountHUResidualHelpers.loadHollingerLandAreaForYear(mask_data, year, cache) || mask_data.cell_land_area;
      let cov_paths = (config.kriging_config && config.kriging_config.covariate_paths) ?
        config.kriging_config.covariate_paths : {};
      let d_raw = new Float32Array(mask_data.valid_cell_count);
      let elev_valid = bio_covs.elev_valid || null;
      let hab_mask = bio_covs.hab_mask;
      let hyde_lbl = ViscountHUResidualHelpers.resolveHYDEYearLabel(year);
      let hyde_rur = ViscountUrbanMask.loadUrbanMaskedHYDEPopcRaster(mask_data, year, cache, config);
      let is_shelf = mask_data.is_paleoshelf || null;
      let lu_raw = new Float32Array(mask_data.valid_cell_count);
      let min_area = 0.75*mask_data.mean_cell_land_area_km2;
      let mod_la = mask_data.modern_land_area || null;
      let n_valid = mask_data.valid_cell_count;
      let perm_ice = bio_covs.perm_ice;
      let total_px = mask_data.grid_width*mask_data.grid_height;
      let valid_indices = mask_data.valid_indices;

      //Function body
      let hollinger_root = path.resolve(mask_data.project_root || ".", "histmap/1.data_raw/landuse_Hollinger/landuse/3.rasters");
      let resolveLu = (k) => (typeof landuse_Hollinger !== "undefined" && typeof landuse_Hollinger.getLandUseRasterPath === "function") ?
        landuse_Hollinger.getLandUseRasterPath(k, year) : path.join(hollinger_root, `${(k === "uopp") ? "uopp_" : k}${hyde_lbl}.png`);
      let crp_grid = ViscountHUResidualHelpers.readCachedGlobalFloat(resolveLu("cropland"), total_px, cache);
      let irr_grid = ViscountHUResidualHelpers.readCachedGlobalFloat(resolveLu("tot_irri"), total_px, cache);
      let rice_path = resolveLu("tot_rice");
      let rice_grid = fs.existsSync(rice_path) ? ViscountHUResidualHelpers.readCachedGlobalFloat(rice_path, total_px, cache) : null;
      let grz_grid = ViscountHUResidualHelpers.readCachedGlobalFloat(resolveLu("grazing"), total_px, cache);

      for (let i = 0; i < n_valid; i++) {
        if (cell_area[i] <= 0 || perm_ice[i] <= 0.05) continue;
        let gidx = valid_indices[i];
        let local_a = Math.max(min_area, cell_area[i]);
        let hyde_a = (mod_la && (!is_shelf || is_shelf[i] === 0) && mod_la[i] > 0) ? Math.max(min_area, mod_la[i]) : local_a;
        let d = hyde_rur ? (hyde_rur[i]/hyde_a) : 0;
        let rice_v = rice_grid ? rice_grid[gidx] : 0;

        d_raw[i] = d;
        lu_raw[i] = Math.max(0, (crp_grid[gidx] + 1.5*irr_grid[gidx] + 0.60*rice_v + 0.25*grz_grid[gidx])/hyde_a);
      }

      let ep_hab = ViscountHUResidualHelpers.evaluateEpochHabitabilityAndBaseline(mask_data, bio_covs, d_raw, cell_area, year, strict_cut, cache, config);
      let elig_hab = ep_hab.is_hab_yr;

      for (let i = 0; i < n_valid; i++)
        if (elig_hab[i] === 0) lu_raw[i] = 0;

      ViscountHUResidualHelpers.fillPaleoShelfPrior(mask_data, d_raw, cell_area, 64);
      ViscountHUResidualHelpers.fillPaleoShelfPrior(mask_data, lu_raw, cell_area, 64);
      for (let i = 0; i < n_valid; i++) {
        if (elig_hab[i] === 0) {
          d_raw[i] = 0;
          lu_raw[i] = 0;
        }
      }

      let eff_rm_offsets = remove_state_offsets;
      let dc_rad = Math.max(remove_state_offsets ? 12 : 10, (year <= 0) ? 16 : 0);
      let dc_sig = Math.max(remove_state_offsets ? 5.0 : 4.8, (year <= 0) ? 11.0 : 0);
      let d_decliff = (n_valid >= 2000 && bio_covs.sub_iso_valid && year <= 1910) ?
        ViscountHUResidualHelpers.removeSubIsoCliffs(mask_data, d_raw, bio_covs.sub_iso_valid, 0.004, dc_rad, (year <= 0) ? 0.08 : 0.02, dc_sig, eff_rm_offsets, elev_valid, ep_hab.k_eff_yr) :
        d_raw;

      ViscountHUResidualHelpers.closeZeroPinholes(mask_data, d_decliff, elig_hab, 4, 0.48, 2, 0);
      for (let i = 0; i < n_valid; i++)
        if (elig_hab[i] === 0) d_decliff[i] = 0;
      let lu_decliff = (n_valid >= 2000 && bio_covs.sub_iso_valid && year <= 1910) ?
        ViscountHUResidualHelpers.removeSubIsoCliffs(mask_data, lu_raw, bio_covs.sub_iso_valid, 0.002, dc_rad, (year <= 0) ? 0.08 : 0.02, dc_sig, eff_rm_offsets, elev_valid, ep_hab.k_eff_yr) :
        lu_raw;
      let out = { alpha_k: ep_hab.alpha_k, d_decliff: d_decliff, is_hab_yr: elig_hab, island_arr: ep_hab.island_arr, k_eff_yr: ep_hab.k_eff_yr, lu_decliff: lu_decliff };

      if (cache) cache.set(ckey, out);

      //Return statement
      return out;
    }


    /**
     * Step C: Evaluates HYDE-inspired dasymetric prior carrying-capacity density combining de-cliffed HYDE 3.5,
     * arable/irrigated/paddy land use, contour elevation & slope step-bands, terrain-gated fluvial/coastal corridors,
     * compact terrain-barrier-aware Stadestér settlements and optional dendrochronology / steppe envelopes.
     * @alias ViscountHUResidualKriging.C_evaluatePriorTrendField
     */
    static C_evaluatePriorTrendField (arg0_mask_data, arg1_bio_covs, arg2_hu_ctx, arg3_year, arg4_config, arg5_cache, arg6_options) {
      //Convert from parameters
      let mask_data = arg0_mask_data;
      let bio_covs = arg1_bio_covs;
      let hu_ctx = arg2_hu_ctx;
      let year = Number(arg3_year) || 0;
      let config = (arg4_config) ? arg4_config : {};
      let cache = arg5_cache;
      let options = (arg6_options) ? arg6_options : {};

      //Declare local instance variables
      let hyde_yr = Number.isFinite(options.hyde_year) ? Number(options.hyde_year) : year;
      let strict_cut = Number.isFinite(hu_ctx.strict_hab_cutoff_year) ? Number(hu_ctx.strict_hab_cutoff_year) : 1650;
      let strict_hab = Boolean(year <= strict_cut || options.strict_hab);
      let ckey = (hyde_yr === year && !options.strict_hab) ? `hu_prior_${year}_${strict_cut}` : `hu_prior_${year}_h${hyde_yr}_${strict_hab ? 1 : 0}`;

      if (cache && cache.has(ckey)) return cache.get(ckey);
      let cdd_cfg = (hu_ctx.centaur_dasymetric_detail && hu_ctx.centaur_dasymetric_detail.enabled) ? hu_ctx.centaur_dasymetric_detail : null;
      let d_obj = cdd_cfg ? ViscountCentaurDasymetricDetail.A_computeCrispDeCliffedHYDE(mask_data, bio_covs, hyde_yr, config, cache, strict_cut, Boolean(hu_ctx.remove_sub_iso_state_offsets), cdd_cfg) : this.B_computeMacroPreservingDeCliffedHYDE(mask_data, bio_covs, hyde_yr, config, cache, strict_cut, Boolean(hu_ctx.remove_sub_iso_state_offsets));
      let d_decliff = d_obj.d_decliff;
      let dist_site = bio_covs.dist_site_px;
      let elev_valid = bio_covs.elev_valid || null;
      let forest_valid = bio_covs.forest_valid || null;
      let h = mask_data.grid_height;
      let hab_mask = bio_covs.hab_mask;
      let is_micro = (mask_data.valid_cell_count < 2000);
      let lu_decliff = d_obj.lu_decliff;
      let n_valid = mask_data.valid_cell_count;
      let p2v = mask_data.pixel_to_valid_idx;
      let perm_ice = bio_covs.perm_ice;
      let prior_dens = new Float32Array(n_valid);
      let terr_pow = Number.isFinite(hu_ctx.terrain_weight_power) ? Number(hu_ctx.terrain_weight_power) : 0.85;
      let u_coast = bio_covs.u_coastal;
      let u_den = new Float32Array(n_valid);
      let u_eco = bio_covs.u_eco;
      let u_elev = bio_covs.u_elev || null;
      let u_fluv = bio_covs.u_fluvial;
      let u_nat = bio_covs.u_nat;
      let u_set = new Float32Array(n_valid);
      let u_slope = bio_covs.u_slope || null;
      let valid_indices = mask_data.valid_indices;
      let w = mask_data.grid_width;
      let wf_steppe = Boolean(hu_ctx.wild_fields_steppe_suppression);
      let wf_w = wf_steppe ? ((year <= 1600) ? 1.0 : ((year >= 1800) ? 0.0 : (1800 - year)/200.0)) : 0.0;
      let open_steppe = (wf_w > 0) ? ViscountHUResidualHelpers.getSmoothOpenSteppeField(mask_data, bio_covs) : null;

      //Function body
      //Compact terrain-barrier-aware documented Stadestér settlement kernels (crisp valley footprints, no 80 km blobs)
      let setts = hu_ctx.settlements || [];
      let s_sig1 = Number.isFinite(hu_ctx.settlement_sigma1_km) ? Number(hu_ctx.settlement_sigma1_km) : 8.0;
      let s_sig2 = Number.isFinite(hu_ctx.settlement_sigma2_km) ? Number(hu_ctx.settlement_sigma2_km) : 18.0;
      let s_max_km = is_micro ? 28.0 : (Number.isFinite(hu_ctx.settlement_max_km) ? Number(hu_ctx.settlement_max_km) : 42.0);
      let s_rad_y = Math.max(2, Math.min(6, Math.ceil(s_max_km/9.26)));
      let inv_2s1 = 1.0/(2.0*s_sig1*s_sig1);
      let inv_2s2 = 1.0/(2.0*s_sig2*s_sig2);
      let s_int_scale = (cdd_cfg && cdd_cfg.preserve_settlement_integral !== false) ?
        Math.max(1.0, Math.min(3.8, (0.78*64.0 + 0.22*324.0)/Math.max(4.0, 0.78*s_sig1*s_sig1 + 0.22*s_sig2*s_sig2))) : 1.0;

      for (let i = 0; i < setts.length; i++) {
        let s = setts[i];
        let pop = ViscountHUResidualHelpers.interpolateSeries(s.series, year, 80);

        if (pop <= 0) continue;
        let amp = s_int_scale*Math.pow(pop, 0.62)/65.0;
        let max_dx = Math.min(s_rad_y*3, Math.ceil((s_rad_y + 0.5)/s.cos_lat));
        let s_elev = Number.isFinite(s.elev_m) ? s.elev_m : 150.0;

        for (let dy = -s_rad_y; dy <= s_rad_y; dy++) {
          let ny = s.gy + dy;

          if (ny < 0 || ny >= h) continue;
          for (let dx = -max_dx; dx <= max_dx; dx++) {
            let d_km = 9.26*Math.sqrt(dy*dy + (dx*s.cos_lat)*(dx*s.cos_lat));

            if (d_km >= s_max_km) continue;
            let nx = (s.gx + dx + w) % w;
            let nv = p2v[ny*w + nx];

            if (nv >= 0) {
              let e_att = 1.0;

              if (elev_valid) {
                let de = Math.abs(elev_valid[nv] - s_elev);

                if (de > 120.0) e_att = Math.exp(-Math.pow((de - 120.0)/520.0, 1.5));
              }
              let taper = 0.5*(1 + Math.cos(Math.PI*d_km/s_max_km));
              let k = e_att*taper*(0.78*Math.exp(-d_km*d_km*inv_2s1) + 0.22*Math.exp(-d_km*d_km*inv_2s2));

              u_set[nv] += amp*k;
            }
          }
        }
      }

      let d_regs = hu_ctx.dendro_regions || [];

      for (let i = 0; i < d_regs.length; i++) {
        let d = d_regs[i];
        let inten = ViscountHUResidualHelpers.interpolateSeries(d.series, year, 60);

        if (inten <= 0) continue;
        let d_rad_y = Math.min(18, Math.ceil((d.radius_km*2.2)/9.26));
        let max_dx = Math.min(d_rad_y*3, Math.ceil((d_rad_y + 1)/d.cos_lat));

        for (let dy = -d_rad_y; dy <= d_rad_y; dy++) {
          let ny = d.gy + dy;

          if (ny < 0 || ny >= h) continue;
          for (let dx = -max_dx; dx <= max_dx; dx++) {
            let d_km = 9.26*Math.sqrt(dy*dy + (dx*d.cos_lat)*(dx*d.cos_lat));

            if (d_km >= d.radius_km*2.2) continue;
            let nx = (d.gx + dx + w) % w;
            let nv = p2v[ny*w + nx];

            if (nv >= 0) {
              let dtap = 0.5*(1 + Math.cos(Math.PI*d_km/(d.radius_km*2.2)));

              u_den[nv] += inten*dtap*Math.exp(-(d_km*d_km)/(2*d.radius_km*d.radius_km));
            }
          }
        }
      }

      let alpha_k = Number.isFinite(d_obj.alpha_k) ? Number(d_obj.alpha_k) : 1.0;
      let base_cnt = 0;
      let base_dens_arr = new Float32Array(n_valid);
      let base_sum = 0;
      let dyn_hab = d_obj.is_hab_yr || null;
      let eff_terr_pow = Number.isFinite(terr_pow) ? Math.min(terr_pow, 0.30) : 0.30;
      let is_shelf = mask_data.is_paleoshelf || null;
      let island_arr = d_obj.island_arr || ViscountHUResidualHelpers.loadIslandArrivalYear(mask_data, cache);
      let k_eff_yr = d_obj.k_eff_yr || ViscountHUResidualHelpers.loadCarryingCapacityForYear(mask_data, year, cache);
      let la_yr = ViscountHUResidualHelpers.loadHollingerLandAreaForYear(mask_data, hyde_yr, cache) || mask_data.cell_land_area;
      let lambda_k = 0.90;
      let lu_cnt = 0;
      let lu_sum = 0;

      if (year >= 1850) lambda_k = 0.26;
      else if (year > 1500) lambda_k = 0.33 - 0.07*(year - 1500)/350.0;
      else if (year >= 1000) lambda_k = 0.38 - 0.05*(year - 1000)/500.0;
      else if (year >= 0) lambda_k = 0.45 - 0.07*year/1000.0;
      else if (year >= -1000) lambda_k = 0.55 - 0.10*(year + 1000)/1000.0;
      else if (year > -4000) lambda_k = 0.90 - 0.35*(year + 4000)/3000.0;

      let k_cnt = 0;
      let k_sum = 0;

      for (let i = 0; i < n_valid; i++) {
        if (lu_decliff[i] > 0) {
          lu_sum += lu_decliff[i];
          lu_cnt++;
        }
        if (k_eff_yr && k_eff_yr[i] > 0 && la_yr[i] > 0) {
          k_sum += k_eff_yr[i];
          k_cnt++;
        }
        if (la_yr[i] <= 0 || perm_ice[i] <= 0.05) continue;
        if (island_arr && island_arr[i] > -90000 && year < island_arr[i]) continue;
        let d_h = (d_decliff[i] > 0) ? d_decliff[i] : 0;
        let d_k = (k_eff_yr && k_eff_yr[i] > 0) ? (alpha_k*k_eff_yr[i]) : d_h;
        let shelf_exposed = Boolean(is_shelf && is_shelf[i] === 1 && la_yr[i] > 0);
        let bd = 0;

        if (shelf_exposed) {
          if (d_h > 0 && d_k > 0) bd = Math.pow(d_h, 1.0 - lambda_k)*Math.pow(d_k, lambda_k);
          else if (d_k > 0) bd = d_k;
          else bd = d_h;
        } else if (d_h > 0 && d_k > 0) {
          bd = Math.pow(d_h, 1.0 - lambda_k)*Math.pow(d_k, lambda_k);
        } else if (d_k > 0) {
          bd = 0.12*d_k;
        } else {
          bd = d_h;
        }
        base_dens_arr[i] = bd;
        if (bd > 0) {
          base_sum += bd;
          base_cnt++;
        }
      }
      let mean_d_base = Math.max(0.015, base_sum/Math.max(1, base_cnt));
      let mean_k_eff = Math.max(0.01, k_sum/Math.max(1, k_cnt));
      let mean_lu = Math.max(0.005, lu_sum/Math.max(1, lu_cnt));

      for (let i = 0; i < n_valid; i++) {
        if (la_yr[i] <= 0 || perm_ice[i] <= 0.05) {
          prior_dens[i] = 0;
          continue;
        }
        if (island_arr && island_arr[i] > -90000 && year < island_arr[i]) {
          prior_dens[i] = 0;
          continue;
        }
        let d_s = dist_site ? dist_site[i] : 99.0;
        let set_norm = Math.min(2.8, u_set[i]);
        let shelf_exposed = Boolean(is_shelf && is_shelf[i] === 1 && la_yr[i] > 0);
        let is_hab = dyn_hab ? (dyn_hab[i] === 1) : (shelf_exposed || (hab_mask ? (hab_mask[i] === 1) : (perm_ice[i] > 0.05)));

        if (!is_hab && year < 1975) {
          prior_dens[i] = 0;
          continue;
        }
        let base_dens = base_dens_arr[i];

        if (base_dens <= 0) {
          prior_dens[i] = 0;
          continue;
        }
        let u_nat_c = k_eff_yr ?
          Math.max(0.25, Math.min(1.85, Math.pow(Math.max(0.05, k_eff_yr[i]/mean_k_eff), 0.45))) :
          Math.max(0.005, Math.min(2.5, u_nat[i]));
        let w_legacy = k_eff_yr ? Math.max(0.0, 1.0 - lambda_k) : 1.0;
        let lu_val = lu_decliff[i] > 0 ?
          (0.65*Math.pow(lu_decliff[i]/mean_lu, 0.50) + 0.35*(0.78*u_nat_c + 0.22*u_eco[i])) :
          (0.78*u_nat_c + 0.22*u_eco[i]);
        let fluv_val = k_eff_yr ?
          ((u_fluv && !shelf_exposed) ? (1.0 + w_legacy*0.35*(u_fluv[i] - 0.35)) : 1.0) :
          (u_fluv ? (0.55 + 0.45*u_fluv[i]) : 1.0);
        let coast_val = k_eff_yr ? 1.0 : (u_coast ? (0.55 + 0.45*u_coast[i]) : 1.0);
        let den_val = 0.50*(0.7*u_nat_c + 0.3*u_eco[i]) + 0.85*Math.min(2.0, u_den[i]);
        let ice_env = (config.kriging_config && config.kriging_config.apply_ice_sheet_mask && year <= -5500) ?
          ViscountHUResidualHelpers.getLaurentideCordilleranIceFactor(mask_data, i, year) : 1.0;

        if (ice_env <= 0.04) {
          prior_dens[i] = 0;
          continue;
        }

        //Mild topographic modulation avoiding double-penalisation already captured in K_total
        let ue_i = u_elev ? u_elev[i] : 1.0;
        let us_i = u_slope ? u_slope[i] : 1.0;
        let eff_pow = k_eff_yr ? (0.18*w_legacy) : terr_pow;
        let terr_mult = shelf_exposed ? 1.0 : Math.pow(Math.max(0.06, ue_i*us_i), eff_pow);

        if (!shelf_exposed && terr_mult < 0.90 && (set_norm > 0.03 || lu_decliff[i] > 0.008)) {
          let terr_ev = Math.min(1.0, 0.85*set_norm + 6.5*lu_decliff[i]);

          terr_mult = Math.max(terr_mult, 0.92*terr_ev);
        }

        //Smooth ecological forest-steppe ecotone suppression for POLARIS Wild Fields (zero abrupt binary cliff)
        let steppe_mult = 1.0;

        if (wf_w > 0 && open_steppe && open_steppe[i] > 0.01) {
          let gidx = valid_indices[i];
          let lat = 90 - (Math.floor(gidx/w) + 0.5)*180/h;
          let lon = -180 + ((gidx % w) + 0.5)*360/w;
          let is_crimea = (lat < 46.23 && lon >= 32.45 && lon <= 36.68);

          if (!is_crimea && lat >= 45.2 && lat <= 53.2 && lon >= 27.5 && lon <= 49.5) {
            let ws = Math.max(0, Math.min(1, (lat - 45.2)/1.8));
            let wn = Math.max(0, Math.min(1, (53.2 - lat)/2.2));
            let ww = Math.max(0, Math.min(1, (lon - 27.5)/1.8));
            let we = Math.max(0, Math.min(1, (49.5 - lon)/2.8));
            let fl_taper = u_fluv ? (0.76 + 0.24*Math.max(0, Math.min(1, 1.0 - 1.10*u_fluv[i]))) : 1.0;
            let env = open_steppe[i]*(ws*ws*(3 - 2*ws))*(wn*wn*(3 - 2*wn))*(ww*ww*(3 - 2*ww))*(we*we*(3 - 2*we))*fl_taper;

            steppe_mult = 1.0 - 0.55*wf_w*env;
          }
        }

        let phi_hu_raw = hu_ctx.w_hyde[i]*1.05 + hu_ctx.w_landuse[i]*lu_val + hu_ctx.w_dendro[i]*den_val +
          hu_ctx.w_fluvial[i]*fluv_val + hu_ctx.w_coastal[i]*coast_val + hu_ctx.w_settlement[i]*0.30;
        let phi_hu = k_eff_yr ? ((1.0 - w_legacy) + w_legacy*phi_hu_raw) : phi_hu_raw;
        let sett_add = hu_ctx.w_settlement[i]*mean_d_base*1.85*set_norm*(0.45 + 0.55*Math.min(1.5, u_nat_c));
        let dendro_add = (u_den[i] > 0) ? (hu_ctx.w_dendro[i]*mean_d_base*1.25*Math.min(2.0, u_den[i])*(0.40 + 0.60*lu_val)) : 0;

        prior_dens[i] = perm_ice[i]*ice_env*steppe_mult*terr_mult*(base_dens*phi_hu + sett_add + dendro_add);
      }
      if (!k_eff_yr)
        ViscountHUResidualHelpers.fillPaleoShelfPrior(mask_data, prior_dens, la_yr, 64);

      let res = { d_decliff: d_decliff, is_hab_yr: dyn_hab, k_eff_yr: k_eff_yr, lu_decliff: lu_decliff, prior_dens: prior_dens, u_set: u_set };

      if (cache) cache.set(ckey, res);

      //Return statement
      return res;
    }


    /**
     * Step D delegate: evaluates terrain-barrier-aware signed residual Matérn (`nu = 3/2`) fields
     * via `ViscountDasymetricResidualSolver.C_evaluateMultiDualMaternFields`.
     * @alias ViscountHUResidualKriging.D_evaluateMultiDualMaternFields
     */
    static D_evaluateMultiDualMaternFields (arg0_kriging_bundle, arg1_prior_bundles, arg2_v_vecs, arg3_years) {
      return ViscountDasymetricResidualSolver.C_evaluateMultiDualMaternFields(arg0_kriging_bundle, arg1_prior_bundles, arg2_v_vecs, arg3_years, ViscountHUResidualHelpers.capUrbanCoreSmooth.bind(ViscountHUResidualHelpers));
    }


    /**
     * Step D: Solves shrinkage-weighted signed residual Matérn (`nu = 3/2`) kriging around `prior_dens`
     * plus fits constrained NNLS `beta` for C1 diagnostic auditability.
     * @alias ViscountHUResidualKriging.D_solveSignedResidualMaternSurface
     */
    static D_solveSignedResidualMaternSurface (arg0_kriging_bundle, arg1_prior_bundle, arg2_z_obs, arg3_s_obs, arg4_year) {
      let bundle = arg0_kriging_bundle;
      let prior_bundle = arg1_prior_bundle;
      let s_obs = arg3_s_obs;
      let year = Number(arg4_year) || 0;
      let z_obs = arg2_z_obs;
      let v_vec = ViscountHUResidualHelpers.solveResidualDualWeights(bundle, prior_bundle, z_obs, s_obs);
      let multi_res = this.D_evaluateMultiDualMaternFields(bundle, [prior_bundle], [v_vec], [year]);

      //Return statement
      return {
        beta: ViscountHUResidualHelpers.fitDiagnosticsWLSBetas(bundle, prior_bundle.d_decliff, z_obs),
        pop_field: multi_res.pop_fields[0],
        r_field: multi_res.r_fields[0]
      };
    }


    /**
     * Evaluates residual kriging period surfaces (`fields[pkey]` + `residual_fields[pkey]`)
     * across all active periods in a single shared Matérn kernel pass.
     * @alias ViscountHUResidualKriging.evaluateAllPeriodResidualSurfaces
     */
    static evaluateAllPeriodResidualSurfaces (arg0_kriging_bundle, arg1_bio_covs, arg2_active_periods, arg3_hab_cache) {
      //Convert from parameters
      let bundle = arg0_kriging_bundle;
      let bio_covs = arg1_bio_covs;
      let active_periods = arg2_active_periods;
      let hab_cache = arg3_hab_cache || new Map();

      //Declare local instance variables
      let cfg = bundle.config;
      let fields = {};
      let hu_ctx = this.A_buildHUAdmixtureAndSettlementContext(bundle.mask_data, bio_covs, cfg);
      let n_valid = bundle.mask_data.valid_cell_count;
      let pkeys = [];
      let prior_bundles = [];
      let rep_years = [];
      let residual_fields = {};
      let v_vecs = [];
      let wls_betas_by_period = {};

      //Function body
      bundle._bio_covs = bio_covs;
      bundle._hu_ctx = hu_ctx;
      for (let p = 0; p < active_periods.length; p++) {
        let ap = active_periods[p];
        let p_cfg = ap.cfg;
        let pkey = ap.pkey;
        let rep_year = Number.isFinite(p_cfg.representative_year) ?
          p_cfg.representative_year :
          0.5*((p_cfg.approx_start_year || p_cfg.start_year || 0) + (p_cfg.approx_end_year || p_cfg.end_year || 0));
        let prior_b = this.C_evaluatePriorTrendField(bundle.mask_data, bio_covs, hu_ctx, rep_year, cfg, hab_cache);
        let v_vec = ViscountHUResidualHelpers.solveResidualDualWeights(bundle, prior_b, ap.model.z_adj, ap.model.s_obs);

        pkeys.push(pkey);
        prior_bundles.push(prior_b);
        rep_years.push(rep_year);
        v_vecs.push(v_vec);
        wls_betas_by_period[pkey] = ViscountHUResidualHelpers.fitDiagnosticsWLSBetas(bundle, prior_b.d_decliff, ap.model.z_adj);
      }
      let multi = this.D_evaluateMultiDualMaternFields(bundle, prior_bundles, v_vecs, rep_years);

      for (let p = 0; p < pkeys.length; p++)
        residual_fields[pkeys[p]] = multi.r_fields[p];
      ViscountHUResidualHelpers.relaxPaleoShelfResiduals(bundle.mask_data, residual_fields, 64);

      let cdd_cfg = (hu_ctx.centaur_dasymetric_detail && hu_ctx.centaur_dasymetric_detail.enabled) ? hu_ctx.centaur_dasymetric_detail : null;
      let strict_cut = Number.isFinite(hu_ctx.strict_hab_cutoff_year) ? Number(hu_ctx.strict_hab_cutoff_year) : 1650;

      for (let p = 0; p < pkeys.length; p++) {
        let field = multi.pop_fields[p];
        let pkey = pkeys[p];
        let sum = 0;
        let target_sites = Math.max(1, (bundle.obs_bundle.period_totals && bundle.obs_bundle.period_totals[pkey]) ? bundle.obs_bundle.period_totals[pkey] : 1);

        if (cdd_cfg)
          ViscountCentaurDasymetricDetail.D_applyPycnophylacticDasymetricSharpening(bundle.mask_data, bio_covs, hu_ctx, field, prior_bundles[p].d_decliff, cdd_cfg, rep_years[p], prior_bundles[p].k_eff_yr);
        if (rep_years[p] <= strict_cut && bio_covs.uopp_valid && n_valid >= 2000)
          ViscountHUResidualHelpers.capUrbanCoreSmooth(bundle.mask_data, field, bio_covs.uopp_valid, 0.85, prior_bundles[p].k_eff_yr);
        for (let i = 0; i < n_valid; i++) sum += field[i];
        let scale = (sum > 0) ? (target_sites/sum) : 1.0;

        for (let i = 0; i < n_valid; i++) field[i] *= scale;
        fields[pkey] = field;
      }

      //Return statement
      return { fields: fields, residual_fields: residual_fields, wls_betas_by_period: wls_betas_by_period };
    }


    /**
     * Generates all 128 HYDE benchmark population rasters (`2.population_rasters/popc_<yr>.png`)
     * coupling HYDE-anchored Per-HU Residual Kriging (pre-census) with full Census/GHSL rural rollout (post-census).
     * @alias ViscountHUResidualKriging.generateAllBenchmarkPopulationRasters
     */
    static generateAllBenchmarkPopulationRasters (arg0_surface_bundle, arg1_options) {
      //Convert from parameters
      let surface = arg0_surface_bundle;
      let options = (arg1_options) ? arg1_options : {};

      //Declare local instance variables
      let bio_covs = surface.bio_covs;
      let bundle = surface.kriging_bundle;
      let cache = surface.hab_cache || new Map();
      let cell_area = bundle.mask_data.cell_land_area;
      let cfg = bundle.config;
      let grid_h = bundle.mask_data.grid_height;
      let grid_w = bundle.mask_data.grid_width;
      let hab_mask = bio_covs.hab_mask;
      let horizons_cfg = (cfg.kriging_config && Array.isArray(cfg.kriging_config.chronological_horizons)) ? cfg.kriging_config.chronological_horizons : [];
      let hu_ctx = bundle._hu_ctx || this.A_buildHUAdmixtureAndSettlementContext(bundle.mask_data, bio_covs, cfg);
      let raw_nwm = (global.config?.defines?.NWM?.years) ?
        global.config.defines.NWM.years.slice().sort((a, b) => a - b) :
        ((typeof global.landuse_HYDE !== "undefined" && typeof global.landuse_HYDE._ensureNWMDefines === "function") ? global.landuse_HYDE._ensureNWMDefines().slice().sort((a, b) => a - b) : []);
      let cfg_hyde = (cfg.kriging_config && Array.isArray(cfg.kriging_config.all_hyde_years) && cfg.kriging_config.all_hyde_years.length > 0) ?
        cfg.kriging_config.all_hyde_years : null;
      let domain_bounds = Array.isArray(cfg.domain) && cfg.domain.length === 2 ? cfg.domain :
        (cfg_hyde ? [Math.min(...cfg_hyde), Math.max(...cfg_hyde)] : [-10000, 2026]);
      let base_years = (Array.isArray(options.years) && options.years.length > 0) ?
        options.years.slice().sort((a, b) => a - b) :
        ((raw_nwm.length > 0) ? raw_nwm : (cfg_hyde || []));
      let hyde_years = base_years.filter((y) => y >= domain_bounds[0] && y <= domain_bounds[1]);
      if (hyde_years.length === 0 && cfg_hyde) hyde_years = cfg_hyde;
      let is_samoa = options.is_polynesia ? new Uint8Array(bundle.mask_data.valid_cell_count) : null;
      let only_years = (options && Array.isArray(options.only_years) && options.only_years.length > 0) ? new Set(options.only_years) : null;
      let n_obs = bundle.obs_bundle.obs_count;
      let n_valid = bundle.mask_data.valid_cell_count;
      let out_dir = path.join(bundle.mask_data.domain_dir, cfg.output_population_rasters_subfolder || "2.population_rasters");
      let perm_ice = bio_covs.perm_ice;
      let period_res_fields = surface.residual_fields || null;
      let r_clamp_max = Number.isFinite(hu_ctx.residual_clamp_max) ? Number(hu_ctx.residual_clamp_max) : 1.30;
      let r_clamp_min = Number.isFinite(hu_ctx.residual_clamp_min) ? Number(hu_ctx.residual_clamp_min) : -1.20;
      let r_gain = Number.isFinite(hu_ctx.residual_gain) ? Number(hu_ctx.residual_gain) : 0.88;
      let strict_cut = Number.isFinite(hu_ctx.strict_hab_cutoff_year) ? Number(hu_ctx.strict_hab_cutoff_year) : 1650;
      let tp_key = hu_ctx.terra_preta_period_key || null;
      let tp_norm = null;
      let tp_lat_w = null;
      let valid_indices = bundle.mask_data.valid_indices;
      let b_px = (cfg.kriging_config.bermuda_pixel) ?
        bundle.mask_data.pixel_to_valid_idx[cfg.kriging_config.bermuda_pixel.row*grid_w + cfg.kriging_config.bermuda_pixel.col] : -1;

      //Function body
      bundle._bio_covs = bio_covs;
      bundle._hu_ctx = hu_ctx;
      fs.mkdirSync(out_dir, { recursive: true });
      if (is_samoa) {
        for (let i = 0; i < n_valid; i++) {
          let lat = 90 - (Math.floor(valid_indices[i]/grid_w) + 0.5)*180/grid_h;

          if (lat < 0) is_samoa[i] = 1;
        }
      }
      if (tp_key && surface.fields && surface.fields[tp_key]) {
        let tp_prep = ViscountDasymetricResidualSolver.F_prepareTerraPretaWeights(bundle.mask_data, bio_covs, surface.fields[tp_key]);

        tp_lat_w = tp_prep.tp_lat_w;
        tp_norm = tp_prep.tp_norm;
      }

      let h_r_list = [];
      let h_z_list = [];

      for (let i = 0; i < horizons_cfg.length; i++) {
        let active_p = Array.isArray(horizons_cfg[i].active_periods) ? horizons_cfg[i].active_periods : [];

        if (period_res_fields) {
          let r_h = new Float32Array(n_valid);
          let w_sum = 0;

          for (let y = 0; y < active_p.length; y++) {
            let pkey = active_p[y];
            let rf = period_res_fields[pkey];

            if (!rf) continue;
            let wt = Math.max(1, (bundle.obs_bundle.period_totals && bundle.obs_bundle.period_totals[pkey]) ?
              bundle.obs_bundle.period_totals[pkey] : 1);

            for (let x = 0; x < n_valid; x++) r_h[x] += wt*rf[x];
            w_sum += wt;
          }
          if (w_sum > 0) {
            let inv_w = 1.0/w_sum;

            for (let x = 0; x < n_valid; x++) r_h[x] *= inv_w;
          }
          h_r_list.push({ r: r_h, year: horizons_cfg[i].year });
        } else {
          let s_h = new Float64Array(n_obs);
          let z_h = new Float64Array(n_obs);

          for (let x = 0; x < n_obs; x++) {
            let d2 = 0;
            let sc = 0;

            for (let y = 0; y < active_p.length; y++) {
              let model = bundle.kriging_models[active_p[y]];

              if (model) {
                if (model.z_adj) d2 += model.z_adj[x]*model.z_adj[x];
                if (model.s_obs) sc += model.s_obs[x];
              }
            }
            z_h[x] = Math.sqrt(d2);
            s_h[x] = sc;
          }
          h_z_list.push({ s: s_h, year: horizons_cfg[i].year, z: z_h });
        }
      }
      h_r_list.sort(function (arg0_a, arg1_b) { return arg0_a.year - arg1_b.year; });
      h_z_list.sort(function (arg0_a, arg1_b) { return arg0_a.year - arg1_b.year; });

      for (let y_idx = 0; y_idx < hyde_years.length; y_idx++) {
        let yr = hyde_years[y_idx];
        if (only_years && !only_years.has(yr)) continue;
        let ccf_cfg = hu_ctx.county_census_frontier || null;
        let use_county_frontier = Boolean(
          !options.is_polynesia &&
          n_valid >= 2000 &&
          ccf_cfg &&
          ccf_cfg.enabled &&
          yr >= Number(ccf_cfg.start_year || 1700) &&
          yr <= Number(ccf_cfg.end_year || 1870)
        );
        let w_krig_max = 0;
        let w_krig = new Float32Array(n_valid);

        for (let i = 0; i < n_valid; i++) {
          let t0 = hu_ctx.t0_arr[i];
          let t1 = Math.max(t0 + 1, hu_ctx.t1_arr[i]);
          let wk = (yr <= t0) ? 1.0 : ((yr >= t1) ? 0.0 : 0.5*(1 + Math.cos(Math.PI*(yr - t0)/(t1 - t0))));

          w_krig[i] = wk;
          if (wk > w_krig_max) w_krig_max = wk;
        }

        ViscountHUResidualHelpers.trimRasterCache(cache, 20, 14);
        let need_hyde_popc = (w_krig_max > 0.001) || use_county_frontier || (yr < 1975);
        let hyde_rur_raw = need_hyde_popc ?
          ViscountUrbanMask.loadUrbanMaskedHYDEPopcRaster(bundle.mask_data, yr, cache, cfg) : null;
        let hyde_sum = 0;

        if (hyde_rur_raw)
          for (let i = 0; i < n_valid; i++) hyde_sum += hyde_rur_raw[i];
        let target_mass = options.is_polynesia ?
          ((yr >= 1150) ? Math.max(2e4, Math.round(3e5*Math.exp((yr - 1750)/2500))) : ((yr >= -850) ? 3e3 : 0)) :
          ((hyde_sum > 100) ? hyde_sum : Math.max(2e4, Math.round(6e5*Math.exp((yr - 1500)/3200))));

        let la_yr = ViscountHUResidualHelpers.loadHollingerLandAreaForYear(bundle.mask_data, yr, cache) || cell_area;
        let rk_pop = null;

        if (w_krig_max > 0.001 || use_county_frontier) {
          let prior_opts = use_county_frontier ? { hyde_year: 1600, strict_hab: true } : null;
          let prior_b = this.C_evaluatePriorTrendField(bundle.mask_data, bio_covs, hu_ctx, yr, cfg, cache, prior_opts);

          if (h_r_list.length > 0) {
            let alpha = 0;
            let r_a = h_r_list[0].r;
            let r_b = h_r_list[0].r;

            if (yr >= h_r_list[h_r_list.length - 1].year) {
              r_a = h_r_list[h_r_list.length - 1].r;
              r_b = r_a;
            } else if (yr > h_r_list[0].year) {
              for (let k = 0; k < h_r_list.length - 1; k++) {
                if (yr >= h_r_list[k].year && yr <= h_r_list[k + 1].year) {
                  r_a = h_r_list[k].r;
                  r_b = h_r_list[k + 1].r;
                  alpha = (yr - h_r_list[k].year)/Math.max(1, h_r_list[k + 1].year - h_r_list[k].year);
                  break;
                }
              }
            }
            rk_pop = new Float32Array(n_valid);
            for (let i = 0; i < n_valid; i++) {
              if (prior_b.prior_dens[i] <= 0 || la_yr[i] <= 0) continue;
              let r_val = (1 - alpha)*r_a[i] + alpha*r_b[i];
              let res_mult = Math.exp(Math.max(r_clamp_min, Math.min(r_clamp_max, r_gain*r_val)));

              rk_pop[i] = la_yr[i]*prior_b.prior_dens[i]*res_mult;
            }
            if (hu_ctx.centaur_dasymetric_detail && hu_ctx.centaur_dasymetric_detail.enabled)
              ViscountCentaurDasymetricDetail.D_applyPycnophylacticDasymetricSharpening(bundle.mask_data, bio_covs, hu_ctx, rk_pop, prior_b.d_decliff, hu_ctx.centaur_dasymetric_detail, yr, prior_b.k_eff_yr);
            if (yr <= strict_cut && bio_covs.uopp_valid)
              ViscountHUResidualHelpers.capUrbanCoreSmooth(bundle.mask_data, rk_pop, bio_covs.uopp_valid, hu_ctx.urban_core_cap_mult || 0.78, prior_b.k_eff_yr);
          } else if (h_z_list.length > 0) {
            let alpha = 0;
            let s_a = h_z_list[0].s;
            let s_b = h_z_list[0].s;
            let z_a = h_z_list[0].z;
            let z_b = h_z_list[0].z;

            if (yr >= h_z_list[h_z_list.length - 1].year) {
              let last_h = h_z_list[h_z_list.length - 1];

              z_a = last_h.z;
              z_b = last_h.z;
              s_a = last_h.s;
              s_b = last_h.s;
            } else if (yr > h_z_list[0].year) {
              for (let k = 0; k < h_z_list.length - 1; k++) {
                if (yr >= h_z_list[k].year && yr <= h_z_list[k + 1].year) {
                  z_a = h_z_list[k].z;
                  z_b = h_z_list[k + 1].z;
                  s_a = h_z_list[k].s;
                  s_b = h_z_list[k + 1].s;
                  alpha = (yr - h_z_list[k].year)/Math.max(1, h_z_list[k + 1].year - h_z_list[k].year);
                  break;
                }
              }
            }
            let s_yr = new Float64Array(n_obs);
            let z_yr = new Float64Array(n_obs);

            for (let i = 0; i < n_obs; i++) {
              z_yr[i] = (1 - alpha)*z_a[i] + alpha*z_b[i];
              s_yr[i] = (1 - alpha)*s_a[i] + alpha*s_b[i];
            }
            rk_pop = this.D_solveSignedResidualMaternSurface(bundle, prior_b, z_yr, s_yr, yr, hu_ctx).pop_field;
          }

          if (rk_pop && is_samoa) {
            let hi_sc = (yr < 1150) ? 0.0 : ((yr < 1300) ? (0.15 + 0.85*Math.max(0, (yr - 1150)/150)) : 1.0);
            let sam_sc = (yr < -850) ? 0.0 : ((yr < 1000) ? (0.15 + 0.85*Math.max(0, (yr + 850)/1850)) : 1.0);

            for (let i = 0; i < n_valid; i++) rk_pop[i] *= (is_samoa[i] ? sam_sc : hi_sc);
          }
          if (rk_pop && tp_norm)
            ViscountHUResidualHelpers.blendTerraPretaSurface(rk_pop, tp_norm, tp_lat_w, yr);
          let rk_sum = 0;

          if (rk_pop)
            for (let i = 0; i < n_valid; i++) rk_sum += rk_pop[i];
          if (rk_pop && rk_sum > 0 && target_mass > 0) {
            let k_sc = target_mass/rk_sum;

            for (let i = 0; i < n_valid; i++) rk_pop[i] *= k_sc;
          }
        }

        let census_pop = null;

        if (!use_county_frontier) {
          let c_min = 1.0;

          for (let i = 0; i < n_valid; i++)
            if (w_krig[i] < c_min) c_min = w_krig[i];
          if (c_min < 0.999) {
            census_pop = ViscountHUResidualHelpers.evaluateModernCensusAndSatelliteRural(bundle.mask_data, bio_covs, yr, cfg, cache);
            let c_sum = 0;

            for (let i = 0; i < n_valid; i++) c_sum += census_pop[i];
            if (c_sum > 0 && target_mass > 0 && yr < 1975) {
              let c_sc = target_mass/c_sum;

              for (let i = 0; i < n_valid; i++) census_pop[i] *= c_sc;
            }
          }
        }

        let ccf_field = use_county_frontier ?
          ViscountCountyCensusFrontier.C_evaluateCensusCountyAndFrontierSurface(bundle, bio_covs, hu_ctx, rk_pop, yr, ccf_cfg, cache) : null;
        let d_raw_out = null;
        let raw_popc_grid = null;

        if (yr >= 1800 && yr < 1975 && (hyde_rur_raw || yr >= 1880)) {
          if (yr >= 1880) {
            let cov_p = (cfg.kriging_config && cfg.kriging_config.covariate_paths) ? cfg.kriging_config.covariate_paths : {};
            let h_dir = path.resolve(bundle.mask_data.project_root || ".", cov_p.hyde_raw_rasters_folder || "histmap/2.data_cleaning/landuse_HYDE/rasters");
            let ex_lbl = (Math.round(yr) < 0) ? `${Math.abs(Math.round(yr))}BC` : `${Math.round(yr)}AD`;
            let p_ex = path.join(h_dir, `popc_${ex_lbl}.png`);
            let p_res = (fs.existsSync(p_ex) && fs.statSync(p_ex).size > 0) ?
              p_ex : path.join(h_dir, `popc_${ViscountHUResidualHelpers.resolveHYDEYearLabel(yr)}.png`);

            if (fs.existsSync(p_res))
              raw_popc_grid = ViscountHUResidualHelpers.readCachedGlobalFloat(p_res, grid_w*grid_h, cache);
          }
          d_raw_out = new Float32Array(n_valid);
          for (let i = 0; i < n_valid; i++) {
            if (la_yr[i] <= 0) continue;
            let hv = hyde_rur_raw ? hyde_rur_raw[i] : 0;
            let rv = raw_popc_grid ? raw_popc_grid[valid_indices[i]] : 0;
            let mv = (rv > hv) ? rv : hv;

            if (mv > 0) d_raw_out[i] = mv/Math.max(1.0, la_yr[i]);
          }
        }
        let ep_out = global.ViscountEpochHabitability.C_evaluateEpochHabitabilityMask(
          bundle.mask_data,
          bio_covs,
          d_raw_out,
          la_yr,
          yr,
          cfg,
          cache
        );
        let elig_out = new Uint8Array(n_valid);
        let is_hab_arr = ep_out.is_hab_yr;
        let out_field = new Float32Array(n_valid);

        for (let i = 0; i < n_valid; i++) {
          let wk = w_krig[i];
          let v_rk = rk_pop ? rk_pop[i] : 0;
          let v_cn = census_pop ? census_pop[i] : v_rk;
          let v = 0;

          if (ccf_field) v = ccf_field[i];
          else if (census_pop && rk_pop) v = wk*v_rk + (1 - wk)*v_cn;
          else v = rk_pop ? v_rk : v_cn;

          if (la_yr[i] <= 0 || perm_ice[i] <= 0.05) v = 0;
          else if (yr < 1975 && is_hab_arr[i] === 0) v = 0;
          else if (ccf_field && v <= 0) v = 0;
          else {
            if (yr >= 1880 && yr < 1975 && v <= 0 && !ccf_field && raw_popc_grid && raw_popc_grid[valid_indices[i]] > 0) {
              let rv = raw_popc_grid[valid_indices[i]];

              v = Math.min(rv, Math.min(500.0, Math.max(1.0, 0.25*rv)));
            }
            elig_out[i] = 1;
            v = (v > 0) ? Math.max(1e-5, v) : 0;
          }
          out_field[i] = v;
        }
        if (yr < 1975)
          ViscountHUResidualHelpers.closeZeroPinholes(bundle.mask_data, out_field, elig_out, 5, 0.45, 2, 1e-4);

        if (b_px >= 0)
          out_field[b_px] = (yr < 1609) ? 0 : Math.max(10, 450 + Math.max(0, yr - 1609)*140);
        ViscountHUResidualHelpers.writeFloat32GeoPNG(bundle.mask_data, out_field, path.join(out_dir, `popc_${yr}.png`));
      }

      //Return statement
      return { generated_years: hyde_years.length, out_dir: out_dir };
    }
  };
}

if (typeof module !== "undefined" && module.exports)
  module.exports = { ViscountHUResidualKriging: global.ViscountHUResidualKriging };
