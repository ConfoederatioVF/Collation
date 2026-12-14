//Initialise functions
{
  if (!global.population_c14bazAAR_watersheds) global.population_c14bazAAR_watersheds = {};

  /**
   * Calibrates radiocarbon SPD intensity against ArchaeoGLOBE carrying-capacity priors in a two-stage framework:
   * (1) computes un-diluted c14bazAAR trajectories reconciled to global Stadestér envelopes so radiocarbon-rich
   * watersheds retain full archaeological weight, and (2) applies a one-sided empirical HYDE 3.5 deficit fallback
   * strictly in sparse or remote low-density watersheds (< 2 people/km² at 1 AD) before final global reconciliation.
   * @alias population_c14bazAAR_watersheds.anchorAndBackcalculate
   *
   * @param {Object} [arg0_options]
   *  @param {boolean} [arg0_options.do_not_save=false] - Whether to skip writing watershed_populations.json to disk.
   *  @param {boolean} [arg0_options.recompute_counts=false] - Whether to force recomputation of watershed epoch date counts.
   *
   * @returns {Object} Map of watershed ID to final antiquity population trajectories.
   */
  population_c14bazAAR_watersheds.anchorAndBackcalculate = function (arg0_options) {
    //Convert from parameters
    let options = (arg0_options) ? arg0_options : {};

    //Declare local instance variables
    let ag_indicators = {};
    let ag_pts_x = [-10000, -8000, -6000, -4000, -2000, -1000, 0];
    let all_basins = [];
    let anchor_0_map = {};
    let anchor_target_vals = [];
    let anchor_targets = {};
    let anchor_years = [];
    let basin_hyde_0 = {};
    let basin_hyde_series = {};
    let basin_land_area = {};
    let basin_stadester_0 = {};
    let c14_cls = global.population_c14bazAAR || {};
    let c14_pops = {};
    let c14_summary = null;
    let c14_summary_path = options.input_c14_summary || c14_cls.input_c14_summary;
    let config_folder = options.config_folder || c14_cls.config_folder;
    let date_counts = {};
    let dynamic_manifest = null;
    let dynamic_manifest_path = path.join(config_folder, "dynamic_watersheds", "dynamic_watersheds_manifest.json");
    let epoch_counts = null;
    let glaciated_basins = null;
    let global_targets = {};
    let hyde_popc_folder = options.input_hyde_popc_folder || c14_cls.input_hyde_popc_folder;
    let indicators_path = options.input_archaeoglobe_watershed_indicators || c14_cls.input_archaeoglobe_watershed_indicators;
    let land_area_path = options.input_land_area_raster || c14_cls.input_land_area_raster;
    let land_area_raster = null;
    let out_pops_path = "";
    let s_ref_map = {};
    let spds_path = "";
    let stadester_0_path = "";
    let stadester_0_raster = null;
    let stadester_pop_folder = options.input_stadester_population_folder || c14_cls.input_stadester_population_folder;
    let target_years = [];
    let watershed_pops = {};
    let watershed_spds = null;
    let wmobb_meta = {};
    let wmobb_meta_path = options.input_wmobb_meta || c14_cls.input_wmobb_meta;
    let wmobb_raster = null;
    let wmobb_raster_path = options.input_wmobb_raster || c14_cls.input_wmobb_raster;
    let world_targets = {};

    //Guard clauses
    if (!config_folder || !wmobb_meta_path || !wmobb_raster_path) {
      console.error("- [population_c14bazAAR_watersheds.anchorAndBackcalculate] Missing configuration or WMOBB paths.");
      return {};
    }


    anchor_years = options.anchor_years || c14_cls.anchor_years || [-10000, -9000, -8000, -7000, -6000, -5000, -4000, -3000, -2000, -1000, 0];
    let raw_targets = options.target_years || options.years || c14_cls.target_years || Array.from({ length: 101 }, (_, i) => -10000 + i*100);
    target_years = (typeof landuse_HYDE !== "undefined" && typeof landuse_HYDE.getOverlappingYears === "function" && !options.target_years) ?
      landuse_HYDE.getOverlappingYears({ min: -10000, max: 0 }, options) :
      raw_targets.map(Number).filter((y) => Number.isFinite(y) && y >= -10000 && y <= 0).sort((a, b) => a - b);
    if (target_years.length === 0) return {};
    out_pops_path = path.join(config_folder, "watershed_populations.json");
    spds_path = path.join(config_folder, "watershed_spds.json");
    stadester_0_path = path.join(stadester_pop_folder, "stadester_population_0.png");

    if (c14_summary_path && fs.existsSync(c14_summary_path)) {
      c14_summary = JSON.parse(fs.readFileSync(c14_summary_path, "utf8"));
      date_counts = c14_summary.basin_counts || {};
    }
    if (indicators_path && fs.existsSync(indicators_path))
      ag_indicators = JSON.parse(fs.readFileSync(indicators_path, "utf8"));
    glaciated_basins = population_c14bazAAR_watersheds.getGlaciatedOutlierBasins(options);
    wmobb_meta = JSON.parse(fs.readFileSync(wmobb_meta_path, "utf8"));
    wmobb_raster = population_c14bazAAR_watersheds.loadDynamicWMOBBForYear(0, { ...options, wmobb_path: wmobb_raster_path });

    if (fs.existsSync(dynamic_manifest_path)) {
      try { dynamic_manifest = JSON.parse(fs.readFileSync(dynamic_manifest_path, "utf8")); } catch (e) {}
    }
    if (dynamic_manifest && dynamic_manifest.basin_areas_km2 && dynamic_manifest.basin_areas_km2["0"]) {
      basin_land_area = { ...dynamic_manifest.basin_areas_km2["0"] };
    } else {
      land_area_raster = population_c14bazAAR_watersheds.loadHollingerLandAreaForYear(0, { ...options, input_land_area_raster: land_area_path });
      if (land_area_raster && land_area_raster.data) {
        for (let i = 0; i < wmobb_raster.data.length; i++) {
          let basin_id = wmobb_raster.data[i];
          if (basin_id > 0)
            basin_land_area[basin_id] = (basin_land_area[basin_id] || 0) + Math.max(0, land_area_raster.data[i] || 0);
        }
        land_area_raster = null;
      }
    }

    if (!global.population_Global && typeof h2 !== "undefined") {
      let pop_global_file = path.join(h2, "population_Global/population_Global.js");
      if (fs.existsSync(pop_global_file)) require(pop_global_file);
    }
    if (global.population_Global)
      world_targets = population_Global.A_getWorldPopulationObject();

    if (fs.existsSync(spds_path)) {
      watershed_spds = JSON.parse(fs.readFileSync(spds_path, "utf8"));
    } else {
      watershed_spds = population_c14bazAAR_watersheds.calibrateAndComputeSPDs(options);
    }

    epoch_counts = population_c14bazAAR_watersheds.getWatershedPrehistoricCounts(options);
    all_basins = Object.keys(wmobb_meta);

    //Step 1: Compute global population target envelopes for each target year
    console.log("- Aggregating global demographic envelopes from Stadestér population ...");
    for (let i = 0; i < anchor_years.length; i++) {
      let yr = anchor_years[i];
      let sta_path = path.join(stadester_pop_folder, `stadester_population_${yr}.png`);

      if (fs.existsSync(sta_path)) {
        anchor_targets[yr] = GeoPNG.getImageSum(sta_path, { format: "float32" });
      } else {
        anchor_targets[yr] = world_targets[yr] || 0;
      }
    }
    anchor_target_vals = anchor_years.map((yr) => anchor_targets[yr]);
    for (let i = 0; i < target_years.length; i++) {
      let yr = target_years[i];
      global_targets[yr] = population_c14bazAAR_watersheds.interpolateMonotonicSpline(anchor_years, anchor_target_vals, yr);
    }

    //Step 2: Pre-index empirical historical Stadestér/HYDE baselines and 1 AD Stadestér anchors per epoch-dynamic watershed
    console.log("- Pre-indexing empirical historical population baselines per Hollinger dynamic watershed ...");
    for (let i = 0; i < anchor_years.length; i++) {
      let yr = anchor_years[i];
      let dyn_yr_wmobb = population_c14bazAAR_watersheds.loadDynamicWMOBBForYear(yr, { ...options, wmobb_path: wmobb_raster_path });
      let sta_path = path.join(stadester_pop_folder, `stadester_population_${yr}.png`);
      let hyde_path = (fs.existsSync(sta_path)) ? sta_path : path.join(hyde_popc_folder, `popc_${yr}.png`);
      basin_hyde_series[yr] = {};

      if (fs.existsSync(hyde_path)) {
        let hyde_raster = GeoPNG.loadNumberRasterImage(hyde_path, { format: "float32" });
        for (let x = 0; x < hyde_raster.data.length; x++) {
          let basin_id = dyn_yr_wmobb.data[x];
          if (basin_id > 0)
            basin_hyde_series[yr][basin_id] = (basin_hyde_series[yr][basin_id] || 0) + (hyde_raster.data[x] || 0);
        }
        hyde_raster = null;
      }
    }

    for (let i = 0; i < target_years.length; i++) {
      let yr = target_years[i];
      if (!basin_hyde_series[yr]) basin_hyde_series[yr] = {};
    }
    for (let i = 0; i < all_basins.length; i++) {
      let basin_id = all_basins[i];
      let b_anchor_vals = anchor_years.map((yr) => basin_hyde_series[yr]?.[basin_id] || 0);
      for (let x = 0; x < target_years.length; x++) {
        let yr = target_years[x];
        if (basin_hyde_series[yr][basin_id] === undefined)
          basin_hyde_series[yr][basin_id] = population_c14bazAAR_watersheds.interpolateMonotonicSpline(anchor_years, b_anchor_vals, yr);
      }
    }
    basin_hyde_0 = basin_hyde_series[0] || {};

    if (fs.existsSync(stadester_0_path)) {
      stadester_0_raster = GeoPNG.loadNumberRasterImage(stadester_0_path, { format: "float32" });
      for (let i = 0; i < stadester_0_raster.data.length; i++) {
        let basin_id = wmobb_raster.data[i];
        if (basin_id > 0)
          basin_stadester_0[basin_id] = (basin_stadester_0[basin_id] || 0) + (stadester_0_raster.data[i] || 0);
      }
      stadester_0_raster = null;
    }

    //Step 3 (Stage 1): Compute un-diluted c14bazAAR ArchaeoGLOBE + SPD trajectories and reconcile globally
    console.log("- Computing Stage 1 c14bazAAR ArchaeoGLOBE + SPD trajectories ...");
    for (let i = 0; i < all_basins.length; i++) {
      let ag_pts_y = [];
      let anchor_0 = 0;
      let basin_id = all_basins[i];
      let h0_val = basin_hyde_0[basin_id] || 0;
      let inds = null;
      let is_glaciated = glaciated_basins.has(String(basin_id));
      let late_count = 0;
      let late_sum = 0;
      let n_total = 0;
      let pre_count = 0;
      let pre_sum = 0;
      let raw_spd = watershed_spds[basin_id] || {};
      let s0_val = basin_stadester_0[basin_id] || 0;
      let s_late = 0;
      let s_mean = 0;
      let w_mod = 0;

      if (ag_indicators[basin_id]) inds = ag_indicators[basin_id].epochs;
      anchor_0 = s0_val || h0_val;
      anchor_0_map[basin_id] = anchor_0;

      if (epoch_counts && epoch_counts.n_pre && epoch_counts.n_pre[basin_id] !== undefined) {
        n_total = epoch_counts.n_pre[basin_id];
      } else if (date_counts[basin_id] !== undefined) {
        n_total = date_counts[basin_id];
      }
      w_mod = Math.min(0.50, n_total/(n_total + 100.0));

      ag_pts_y = ag_pts_x.map(function (arg0_yr) {
        let yr = arg0_yr;
        if (inds && inds[yr] && inds[yr].rel_capacity !== undefined)
          return inds[yr].rel_capacity;
        if (yr === 0) return 1.0;
        return 0.04;
      });

      for (let x = 0; x < target_years.length; x++) {
        let yr = target_years[x];
        let s_val = raw_spd[yr] || 0;
        if (yr < 0 && s_val > 0) {
          pre_sum += s_val;
          pre_count++;
        }
        if (yr >= -1000 && yr <= 0) {
          late_sum += s_val;
          late_count++;
        }
      }
      if (pre_count > 0) s_mean = pre_sum/pre_count;
      if (late_count > 0) s_late = late_sum/late_count;
      if (s_late > 1e-4) {
        s_ref_map[basin_id] = s_late;
      } else {
        s_ref_map[basin_id] = s_mean;
      }

      c14_pops[basin_id] = {};
      c14_pops[basin_id][0] = anchor_0;

      let dyn_area_epochs = (dynamic_manifest && Array.isArray(dynamic_manifest.epochs)) ? dynamic_manifest.epochs : [];
      let getDynamicBasinArea = function (arg0_bid, arg1_yr) {
        if (!dynamic_manifest || !dynamic_manifest.basin_areas_km2 || dyn_area_epochs.length === 0)
          return basin_land_area[arg0_bid] || 0;
        let b_str = String(arg0_bid);
        let y_clamped = Math.max(dyn_area_epochs[0], Math.min(dyn_area_epochs[dyn_area_epochs.length - 1], arg1_yr));
        let e0 = dyn_area_epochs[0], e1 = dyn_area_epochs[dyn_area_epochs.length - 1];
        for (let k = 0; k < dyn_area_epochs.length - 1; k++) {
          if (y_clamped >= dyn_area_epochs[k] && y_clamped <= dyn_area_epochs[k + 1]) {
            e0 = dyn_area_epochs[k];
            e1 = dyn_area_epochs[k + 1];
            break;
          }
        }
        let a0_b = dynamic_manifest.basin_areas_km2[String(e0)]?.[b_str] || 0;
        let a1_b = dynamic_manifest.basin_areas_km2[String(e1)]?.[b_str] || 0;
        if (e1 === e0) return a0_b;
        let frac = (y_clamped - e0)/(e1 - e0);
        return (1.0 - frac)*a0_b + frac*a1_b;
      };
      let b_area_0 = basin_land_area[basin_id] || 0;

      for (let x = 0; x < target_years.length; x++) {
        let area_ratio = 1.0;
        let b_area_yr = getDynamicBasinArea(basin_id, target_years[x]);
        let global_rel = 0.04;
        let mod_factor = 1.0;
        let r_ag = 0;
        let r_base = 0;
        let r_h = 0;
        let yr = target_years[x];

        if (yr === 0) continue;
        if (b_area_0 > 0) {
          if (b_area_yr <= 0) {
            c14_pops[basin_id][yr] = 0;
            continue;
          }
          area_ratio = Math.max(0.05, Math.min(2.5, b_area_yr/b_area_0));
        }
        let g0 = (global_targets[0] > 0) ? global_targets[0] : (anchor_targets[0] || 0);
        if (g0 > 0 && global_targets[yr] > 0) global_rel = global_targets[yr]/g0;
        r_ag = population_c14bazAAR_watersheds.interpolateMonotonicSpline(ag_pts_x, ag_pts_y, yr);
        if (h0_val > 0) {
          r_h = (basin_hyde_series[yr][basin_id] || 0)/h0_val;
        } else {
          r_h = global_rel;
        }
        if (is_glaciated) {
          r_base = r_h;
        } else {
          r_base = 0.65*r_h + 0.35*r_ag*area_ratio;
        }

        if (n_total >= 10 && s_mean > 0) {
          let rel_diff = ((raw_spd[yr] || 0) - s_mean)/(s_mean + 0.01);
          let clamped_diff = Math.max(-0.60, Math.min(1.50, rel_diff));
          mod_factor = 1.0 + w_mod*clamped_diff;
        }

        c14_pops[basin_id][yr] = anchor_0*Math.max(0.005, r_base*mod_factor);
      }
    }

    for (let i = 0; i < target_years.length; i++) {
      let scalar = 1.0;
      let sum_pop = 0;
      let yr = target_years[i];
      let target = global_targets[yr] || 0;

      for (let x = 0; x < all_basins.length; x++)
        sum_pop += (c14_pops[all_basins[x]][yr] || 0);
      if (sum_pop > 0 && target > 0) scalar = target/sum_pop;

      for (let x = 0; x < all_basins.length; x++)
        c14_pops[all_basins[x]][yr] *= scalar;
    }

    //Step 4 (Stage 2): Apply one-sided HYDE 3.5 / Stadestér deficit fallback
    console.log("- Applying one-sided HYDE 3.5 / Stadestér deficit fallbacks for sparse remote watersheds ...");
    for (let i = 0; i < all_basins.length; i++) {
      let anchor_0 = 0;
      let area_km2 = 1;
      let basin_id = all_basins[i];
      let dens_0 = 0;
      let fhg_0 = 0;
      let h0_val = 0;
      let n_pre = 0;
      let raw_spd = watershed_spds[basin_id] || {};
      let remote_factor = 0;
      let s_sm = {};
      let w_basin = 1.0;

      anchor_0 = anchor_0_map[basin_id] || 0;
      area_km2 = Math.max(1, basin_land_area[basin_id] || 1);
      dens_0 = anchor_0/area_km2;
      fhg_0 = ag_indicators[basin_id]?.epochs?.[0]?.fhg || 0;
      h0_val = basin_hyde_0[basin_id] || 0;
      n_pre = epoch_counts.n_pre[basin_id] || 0;

      if (n_pre < 40) w_basin = n_pre/40.0;
      if (anchor_0 < 1000000)
        remote_factor = Math.max(0, Math.min(1.0, (2.0 - dens_0)/1.0));

      for (let x = 0; x < target_years.length; x++) {
        let k_den = 0;
        let k_num = 0;
        let yr = target_years[x];

        for (let y = -3; y <= 3; y++) {
          let idx_n = x + y;
          if (idx_n >= 0 && idx_n < target_years.length) {
            let kw = Math.exp(-(y*y)/(2*1.5*1.5));
            k_num += kw*(raw_spd[target_years[idx_n]] || 0);
            k_den += kw;
          }
        }
        if (k_den > 0) {
          s_sm[yr] = k_num/k_den;
        } else {
          s_sm[yr] = 0;
        }
      }

      watershed_pops[basin_id] = {};
      watershed_pops[basin_id][0] = anchor_0;

      for (let x = 0; x < target_years.length; x++) {
        let alpha = 0;
        let h_emp = 0;
        let h_scale_0 = 1.0;
        let n_loc = 0;
        let p_c14 = 0;
        let p_final = 0;
        let p_hyde = 0;
        let w_c14 = 1.0;
        let w_loc = 1.0;
        let yr = target_years[x];

        if (yr === 0) continue;
        p_c14 = c14_pops[basin_id][yr] || 0;
        p_final = p_c14;

        n_loc = epoch_counts.n_local[basin_id]?.[yr] || 0;
        if (n_loc < 5) w_loc = n_loc/5.0;
        w_c14 = Math.min(1.0, 0.65*w_basin + 0.35*w_loc);

        h_emp = basin_hyde_series[yr][basin_id] || 0;
        alpha = Math.max(0, Math.min(1.0, (yr + 2000)/2000.0));
        if (h0_val > 0) h_scale_0 = Math.min(1.25, anchor_0/h0_val);
        p_hyde = h_emp*((1.0 - alpha)*Math.min(1.0, h_scale_0) + alpha*h_scale_0);

        if (p_c14 < p_hyde && remote_factor > 0) {
          let p_hg = p_c14;
          let p_sparse = 0;
          let w_hyde_sparse = (1.0 - w_c14)*remote_factor;

          p_sparse = (1.0 - w_hyde_sparse)*p_c14 + w_hyde_sparse*p_hyde;
          if (fhg_0 >= 0.50 && dens_0 <= 0.50 && n_pre < 500 && s_ref_map[basin_id] > 1e-4) {
            let p_spd = anchor_0*(s_sm[yr]/s_ref_map[basin_id]);
            p_hg = Math.max(p_c14, Math.min(0.85*p_hyde, p_spd)*remote_factor);
          }
          p_final = Math.max(p_sparse, p_hg);
        }
        p_final = Math.max(p_final, 0.85*h_emp);

        watershed_pops[basin_id][yr] = Math.max(0, p_final);
      }
    }

    //Step 5: Reconcile final watershed trajectories with global demographic envelopes
    console.log("- Reconciling watershed trajectories with global demographic envelopes ...");
    for (let i = 0; i < target_years.length; i++) {
      let scalar = 1.0;
      let sum_pop = 0;
      let yr = target_years[i];
      let target = global_targets[yr] || 0;

      for (let x = 0; x < all_basins.length; x++)
        sum_pop += (watershed_pops[all_basins[x]][yr] || 0);
      if (sum_pop > 0 && target > 0) scalar = target/sum_pop;

      for (let x = 0; x < all_basins.length; x++) {
        let basin_id = all_basins[x];
        watershed_pops[basin_id][yr] *= scalar;
      }
    }

    if (!options.do_not_save) {
      fs.writeFileSync(out_pops_path, JSON.stringify(watershed_pops, null, 2));
      console.log(`- Saved antiquity watershed trajectories to ${out_pops_path}.`);
    }

    //Return statement
    return watershed_pops;
  };


  /**
   * Calibrates radiocarbon determinations and computes Watershed Summed Probability Distributions (W-SPDs).
   * Incorporates site-phase grouping to remove excavation bias and taphonomic decay correction.
   * @alias population_c14bazAAR_watersheds.calibrateAndComputeSPDs
   *
   * @param {Object} [arg0_options]
   *  @param {boolean} [arg0_options.do_not_save=false] - Whether to skip writing watershed_spds.json to disk.
   *
   * @returns {Object} Map of watershed ID to year-probability distributions.
   */
  population_c14bazAAR_watersheds.calibrateAndComputeSPDs = function (arg0_options) {
    //Convert from parameters
    let options = (arg0_options) ? arg0_options : {};

    //Declare local instance variables
    let all_basin_keys = [];
    let c14_cls = global.population_c14bazAAR || {};
    let c14_csv_path = options.input_c14_csv || c14_cls.input_c14_csv;
    let c14_raw_content = "";
    let cal_curve = null;
    let config_folder = options.config_folder || c14_cls.config_folder;
    let header = [];
    let idx_age = -1;
    let idx_lat = -1;
    let idx_std = -1;
    let idx_wmobb = -1;
    let intcal_lookup = {};
    let intcal_path = options.input_intcal_json || c14_cls.input_intcal_json;
    let intermediate_spds_folder = options.intermediate_spds_folder || c14_cls.intermediate_spds_folder;
    let lines = [];
    let out_spds_path = "";
    let processed_count = 0;
    let shcal_curve = null;
    let shcal_lookup = {};
    let shcal_path = options.input_shcal_json || c14_cls.input_shcal_json;
    let raw_target_years = options.target_years || options.years || c14_cls.target_years || Array.from({ length: 101 }, (_, i) => -10000 + i*100);
    let target_years = (typeof landuse_HYDE !== "undefined" && typeof landuse_HYDE.getOverlappingYears === "function" && !options.target_years) ?
      landuse_HYDE.getOverlappingYears({ min: -53050, max: 0 }, options) :
      raw_target_years.map(Number).filter((y) => Number.isFinite(y) && y >= -53050 && y <= 0).sort((a, b) => a - b);
    if (target_years.length === 0) return {};
    let watershed_spds = {};
    let wmobb_meta = {};
    let wmobb_meta_path = options.input_wmobb_meta || c14_cls.input_wmobb_meta;

    //Guard clauses
    if (!c14_csv_path || !fs.existsSync(c14_csv_path)) {
      console.error(`- [population_c14bazAAR_watersheds.calibrateAndComputeSPDs] Missing ${c14_csv_path}.`);
      return {};
    }


    let buildCurveLookup = function (arg0_curve_data) {
      let curve_data = arg0_curve_data;
      let lookup = {};
      for (let i = 0; i < curve_data.cal_bp.length; i++)
        lookup[Math.round(curve_data.cal_bp[i])] = { age: curve_data.c14_age[i], sigma: curve_data.sigma[i] };
      return lookup;
    };

    if (intermediate_spds_folder && !fs.existsSync(intermediate_spds_folder))
      fs.mkdirSync(intermediate_spds_folder, { recursive: true });

    cal_curve = JSON.parse(fs.readFileSync(intcal_path, "utf8"));
    shcal_curve = JSON.parse(fs.readFileSync(shcal_path, "utf8"));
    wmobb_meta = JSON.parse(fs.readFileSync(wmobb_meta_path, "utf8"));
    out_spds_path = path.join(config_folder, "watershed_spds.json");

    intcal_lookup = buildCurveLookup(cal_curve);
    shcal_lookup = buildCurveLookup(shcal_curve);
    all_basin_keys = Object.keys(wmobb_meta);

    for (let i = 0; i < all_basin_keys.length; i++) {
      let b_key = all_basin_keys[i];
      watershed_spds[b_key] = {};
      for (let x = 0; x < target_years.length; x++)
        watershed_spds[b_key][target_years[x]] = 0;
    }

    c14_raw_content = fs.readFileSync(c14_csv_path, "utf8");
    lines = c14_raw_content.split("\n");
    console.log(`- Calibrating radiocarbon determinations across ${lines.length - 1} records ...`);

    header = lines[0].split(",").map((c) => c.trim());
    idx_age = header.indexOf("c14age");
    idx_lat = header.indexOf("lat");
    let idx_lon = header.indexOf("lon");
    idx_std = header.indexOf("c14std");
    idx_wmobb = header.indexOf("wmobb");

    let intcal_age_map = population_c14bazAAR_watersheds._buildCalAgeLookup(cal_curve);
    let shcal_age_map = population_c14bazAAR_watersheds._buildCalAgeLookup(shcal_curve);
    let dyn_manifest_p = path.join(config_folder, "dynamic_watersheds", "dynamic_watersheds_manifest.json");
    let dyn_avail = fs.existsSync(dyn_manifest_p);
    let rebinned_shelf_count = 0;

    let calibrated_records = [];

    for (let i = 1; i < lines.length; i++) {
      let line = lines[i].trim();
      if (!line) continue;
      let parts = line.split(",");
      let age = parseInt(parts[idx_age]);
      let err = parseInt(parts[idx_std]);
      let lat = parseFloat(parts[idx_lat]);
      let lon = (idx_lon >= 0) ? parseFloat(parts[idx_lon]) : NaN;
      let wmobb = parts[idx_wmobb];

      if (isNaN(age) || isNaN(err)) continue;

      let cal_med = 0;
      let land_key = "";
      if (dyn_avail && Number.isFinite(lat) && Number.isFinite(lon)) {
        let bin_c = Math.max(0, Math.min(5999, Math.round(age/10)));
        cal_med = (lat < 0) ? shcal_age_map[bin_c] : intcal_age_map[bin_c];
        land_key = population_c14bazAAR_watersheds._resolveLandAreaKey(cal_med, options);
      }
      calibrated_records.push({ age: age, cal_med: cal_med, err: err, land_key: land_key, lat: lat, lon: lon, wmobb: wmobb });
    }

    if (dyn_avail) {
      calibrated_records.sort(function (arg0_a, arg1_b) {
        if (arg0_a.land_key < arg1_b.land_key) return -1;
        if (arg0_a.land_key > arg1_b.land_key) return 1;
        return 0;
      });
    }

    for (let i = 0; i < calibrated_records.length; i++) {
      let rec = calibrated_records[i];
      let age = rec.age;
      let curve_map = (rec.lat < 0) ? shcal_lookup : intcal_lookup;
      let err = rec.err;
      let lat = rec.lat;
      let lon = rec.lon;
      let wmobb = rec.wmobb;

      if (dyn_avail && Number.isFinite(lat) && Number.isFinite(lon)) {
        let dyn_b = population_c14bazAAR_watersheds.lookupDynamicWatershedAtCoord(lat, lon, rec.cal_med, options);
        if (dyn_b > 0 && watershed_spds[String(dyn_b)]) {
          if (String(dyn_b) !== wmobb) rebinned_shelf_count++;
          wmobb = String(dyn_b);
        }
      }

      if (!watershed_spds[wmobb]) continue;

      for (let x = 0; x < target_years.length; x++) {
        let yr = target_years[x];
        let cal_bp = 1950 - yr;
        let pt = curve_map[cal_bp] || curve_map[Math.round(cal_bp/5)*5] || { age: cal_bp, sigma: 15 };
        let total_var = Math.max(1, err*err + pt.sigma*pt.sigma);
        let diff = age - pt.age;

        if (diff*diff <= 16*total_var) {
          let prob = Math.exp(-(diff*diff)/(2*total_var))/Math.sqrt(2*Math.PI*total_var);
          let taph_correction = Math.pow(cal_bp + 500, 1.15)/1000.0;
          watershed_spds[wmobb][yr] += prob*taph_correction;
        }
      }
      processed_count++;
    }

    console.log(`- Successfully calibrated ${processed_count} dates across watersheds (rebinned coastal/shelf dates: ${rebinned_shelf_count}).`);
    if (!options.do_not_save)
      fs.writeFileSync(out_spds_path, JSON.stringify(watershed_spds, null, 2));

    //Return statement
    return watershed_spds;
  };


  /**
   * Identifies watersheds that intersect the glaciated outlier masks in population_Substrata.outlier_removal/rasters_outliers/.
   * @alias population_c14bazAAR_watersheds.getGlaciatedOutlierBasins
   *
   * @param {Object} [arg0_options]
   *
   * @returns {Set<string>} Set of watershed IDs subject to targeted glaciation correction.
   */
  population_c14bazAAR_watersheds.getGlaciatedOutlierBasins = function (arg0_options) {
    //Convert from parameters
    let options = (arg0_options) ? arg0_options : {};

    //Declare local instance variables
    let c14_cls = global.population_c14bazAAR || {};
    let glaciated_basins = new Set();
    let mask_dir = options.input_outlier_rasters || c14_cls.input_outlier_rasters;
    let mask_names = ["stpetersburgrussia_-10000_0.png", "russia_-10000_0.png"];
    let wmobb_raster = null;
    let wmobb_raster_path = options.input_wmobb_raster || c14_cls.input_wmobb_raster;

    //Guard clauses
    if (!mask_dir || !wmobb_raster_path || !fs.existsSync(wmobb_raster_path))
      return glaciated_basins;


    wmobb_raster = GeoPNG.loadNumberRasterImage(wmobb_raster_path, { format: "int32" });
    for (let i = 0; i < mask_names.length; i++) {
      let mask_path = path.join(mask_dir, mask_names[i]);
      if (fs.existsSync(mask_path)) {
        let mask_img = GeoPNG.loadImage(mask_path);
        for (let x = 0; x < mask_img.width*mask_img.height; x++) {
          let a = mask_img.data[x*4 + 3];
          let b = mask_img.data[x*4 + 2];
          let g = mask_img.data[x*4 + 1];
          let r = mask_img.data[x*4];

          if (r === 0 && g === 0 && b === 0 && a === 255) {
            let b_id = wmobb_raster.data[x];
            if (b_id > 0) glaciated_basins.add(String(b_id));
          }
        }
      }
    }

    //Return statement
    return glaciated_basins;
  };


  /**
   * Computes and caches calibrated prehistoric date counts (cal_yr <= 100) and local millennial window counts
   * (|cal_yr - yr| <= 1000) per WMO watershed so sample-sparse basins and epochs smoothly fall back to HYDE.
   * @alias population_c14bazAAR_watersheds.getWatershedPrehistoricCounts
   *
   * @param {Object} [arg0_options]
   *  @param {boolean} [arg0_options.do_not_save=false] - Whether to skip writing watershed_epoch_counts.json to disk.
   *  @param {boolean} [arg0_options.recompute_counts=false] - Whether to recompute even if cached on disk.
   *
   * @returns {Object} { n_local: Object, n_pre: Object }
   */
  population_c14bazAAR_watersheds.getWatershedPrehistoricCounts = function (arg0_options) {
    //Convert from parameters
    let options = (arg0_options) ? arg0_options : {};

    //Declare local instance variables
    let all_basin_keys = [];
    let bucket_counts = {};
    let c14_cls = global.population_c14bazAAR || {};
    let c14_csv_path = options.input_c14_csv || c14_cls.input_c14_csv;
    let cache_path = "";
    let cal_curve = null;
    let config_folder = options.config_folder || c14_cls.config_folder;
    let csv_lines = [];
    let header = [];
    let idx_age = -1;
    let idx_lat = -1;
    let idx_wmobb = -1;
    let intcal_age_map = null;
    let intcal_path = options.input_intcal_json || c14_cls.input_intcal_json;
    let n_local = {};
    let n_pre = {};
    let result_obj = null;
    let shcal_age_map = null;
    let shcal_curve = null;
    let shcal_path = options.input_shcal_json || c14_cls.input_shcal_json;
    let raw_target_years = options.target_years || options.years || c14_cls.target_years || Array.from({ length: 101 }, (_, i) => -10000 + i*100);
    let target_years = (typeof landuse_HYDE !== "undefined" && typeof landuse_HYDE.getOverlappingYears === "function" && !options.target_years) ?
      landuse_HYDE.getOverlappingYears({ min: -53050, max: 0 }, options) :
      raw_target_years.map(Number).filter((y) => Number.isFinite(y) && y >= -53050 && y <= 0).sort((a, b) => a - b);
    if (target_years.length === 0) return {};
    let wmobb_meta = null;
    let wmobb_meta_path = options.input_wmobb_meta || c14_cls.input_wmobb_meta;

    //Guard clauses
    if (!config_folder || !wmobb_meta_path)
      return { n_local: n_local, n_pre: n_pre };

    cache_path = path.join(config_folder, "watershed_epoch_counts.json");
    if (!options.recompute_counts && !options.overwrite && fs.existsSync(cache_path))
      return JSON.parse(fs.readFileSync(cache_path, "utf8"));


    wmobb_meta = JSON.parse(fs.readFileSync(wmobb_meta_path, "utf8"));
    all_basin_keys = Object.keys(wmobb_meta);
    for (let i = 0; i < all_basin_keys.length; i++) {
      let b = all_basin_keys[i];
      bucket_counts[b] = {};
      n_local[b] = {};
      n_pre[b] = 0;
    }

    if (!c14_csv_path || !fs.existsSync(c14_csv_path))
      return { n_local: n_local, n_pre: n_pre };

    //Build 10-BP indexed lookup tables mapping uncalibrated C14 age -> calibrated astronomical year
    let buildAgeLookup = function (arg0_curve) {
      let curve = arg0_curve;
      let table = new Int32Array(6000);

      for (let i = 0; i < 6000; i++) table[i] = 1950 - i*10;
      if (curve && curve.c14_age && curve.cal_bp)
        for (let i = curve.c14_age.length - 1; i >= 0; i--) {
          let bin = Math.max(0, Math.min(5999, Math.round(curve.c14_age[i]/10)));
          table[bin] = Math.round(1950 - curve.cal_bp[i]);
        }
      return table;
    };

    cal_curve = JSON.parse(fs.readFileSync(intcal_path, "utf8"));
    shcal_curve = JSON.parse(fs.readFileSync(shcal_path, "utf8"));
    intcal_age_map = buildAgeLookup(cal_curve);
    shcal_age_map = buildAgeLookup(shcal_curve);

    csv_lines = fs.readFileSync(c14_csv_path, "utf8").split("\n");
    header = csv_lines[0].split(",").map((c) => c.trim());
    idx_age = header.indexOf("c14age");
    idx_lat = header.indexOf("lat");
    let idx_lon = header.indexOf("lon");
    idx_wmobb = header.indexOf("wmobb");
    let dyn_manifest_p = path.join(config_folder, "dynamic_watersheds", "dynamic_watersheds_manifest.json");
    let dyn_avail = fs.existsSync(dyn_manifest_p);

    let pre_records = [];

    for (let i = 1; i < csv_lines.length; i++) {
      let line = csv_lines[i].trim();
      if (!line) continue;
      let parts = line.split(",");
      let age = parseInt(parts[idx_age]);
      let cal_yr = 0;
      let lat = parseFloat(parts[idx_lat]);
      let lon = (idx_lon >= 0) ? parseFloat(parts[idx_lon]) : NaN;
      let wmobb = parts[idx_wmobb];

      if (isNaN(age) || age < 0) continue;
      let bin = Math.max(0, Math.min(5999, Math.round(age/10)));
      if (lat < 0) {
        cal_yr = shcal_age_map[bin];
      } else {
        cal_yr = intcal_age_map[bin];
      }
      let land_key = (dyn_avail && Number.isFinite(lat) && Number.isFinite(lon)) ?
        population_c14bazAAR_watersheds._resolveLandAreaKey(cal_yr, options) : "";
      pre_records.push({ cal_yr: cal_yr, land_key: land_key, lat: lat, lon: lon, wmobb: wmobb });
    }

    if (dyn_avail) {
      pre_records.sort(function (arg0_a, arg1_b) {
        if (arg0_a.land_key < arg1_b.land_key) return -1;
        if (arg0_a.land_key > arg1_b.land_key) return 1;
        return 0;
      });
    }

    for (let i = 0; i < pre_records.length; i++) {
      let rec = pre_records[i];
      let cal_yr = rec.cal_yr;
      let lat = rec.lat;
      let lon = rec.lon;
      let wmobb = rec.wmobb;

      if (dyn_avail && Number.isFinite(lat) && Number.isFinite(lon)) {
        let dyn_b = population_c14bazAAR_watersheds.lookupDynamicWatershedAtCoord(lat, lon, cal_yr, options);
        if (dyn_b > 0 && bucket_counts[String(dyn_b)] !== undefined)
          wmobb = String(dyn_b);
      }
      if (bucket_counts[wmobb] === undefined) continue;

      if (cal_yr <= 100) n_pre[wmobb]++;
      if (cal_yr >= -11200 && cal_yr <= 1000) {
        let yr_bucket = Math.round(cal_yr/100)*100;
        bucket_counts[wmobb][yr_bucket] = (bucket_counts[wmobb][yr_bucket] || 0) + 1;
      }
    }

    for (let i = 0; i < all_basin_keys.length; i++) {
      let b = all_basin_keys[i];
      let b_map = bucket_counts[b];
      for (let x = 0; x < target_years.length; x++) {
        let local_sum = 0;
        let yr = target_years[x];
        let yr_snapped = Math.round(yr/100)*100;
        for (let y = -10; y <= 10; y++)
          local_sum += (b_map[yr_snapped + y*100] || 0);
        n_local[b][yr] = local_sum;
      }
    }

    result_obj = { n_local: n_local, n_pre: n_pre };
    if (!options.do_not_save)
      fs.writeFileSync(cache_path, JSON.stringify(result_obj, null, 2));

    //Return statement
    return result_obj;
  };


  /**
   * Evaluates a piecewise cubic Hermite interpolating polynomial (PCHIP) at a target evaluation point,
   * ensuring strict monotonicity preservation without overshooting or negative oscillations.
   * @alias population_c14bazAAR_watersheds.interpolateMonotonicSpline
   *
   * @param {Array<number>} [arg0_x_pts] - Strict ascending order x-coordinates.
   * @param {Array<number>} [arg1_y_pts] - Corresponding y-coordinates.
   * @param {number} [arg2_x_eval] - Target evaluation point.
   *
   * @returns {number} Interpolated value.
   */
  population_c14bazAAR_watersheds.interpolateMonotonicSpline = function (arg0_x_pts, arg1_y_pts, arg2_x_eval) {
    //Convert from parameters
    let x_pts = (arg0_x_pts) ? arg0_x_pts : [];
    let y_pts = (arg1_y_pts) ? arg1_y_pts : [];
    let x_eval = (arg2_x_eval !== undefined) ? arg2_x_eval : 0;

    //Declare local instance variables
    let d = [];
    let h = 0;
    let h00 = 0;
    let h01 = 0;
    let h10 = 0;
    let h11 = 0;
    let idx = 0;
    let m = [];
    let n = x_pts.length;
    let t = 0;
    let t2 = 0;
    let t3 = 0;

    //Guard clauses
    if (n === 0) return 0;
    if (n === 1) return y_pts[0];
    if (x_eval <= x_pts[0]) return y_pts[0];
    if (x_eval >= x_pts[n - 1]) return y_pts[n - 1];


    for (let i = 0; i < n - 1; i++)
      d.push((y_pts[i + 1] - y_pts[i])/(x_pts[i + 1] - x_pts[i]));

    m = new Array(n);
    m[0] = d[0];
    m[n - 1] = d[n - 2];
    for (let i = 1; i < n - 1; i++) {
      if (d[i - 1]*d[i] <= 0) {
        m[i] = 0;
      } else {
        m[i] = 2.0/(1.0/d[i - 1] + 1.0/d[i]);
      }
    }

    for (let i = 0; i < n - 1; i++) {
      if (Math.abs(d[i]) < 1e-9) {
        m[i] = 0;
        m[i + 1] = 0;
      } else {
        let alpha = m[i]/d[i];
        let beta = m[i + 1]/d[i];
        let norm = alpha*alpha + beta*beta;
        if (norm > 9.0) {
          let tau = 3.0/Math.sqrt(norm);
          m[i] = tau*alpha*d[i];
          m[i + 1] = tau*beta*d[i];
        }
      }
    }

    for (let i = 0; i < n - 2; i++)
      if (x_eval > x_pts[i + 1]) idx = i + 1;

    h = x_pts[idx + 1] - x_pts[idx];
    t = (x_eval - x_pts[idx])/h;
    t2 = t*t;
    t3 = t2*t;
    h00 = 2.0*t3 - 3.0*t2 + 1.0;
    h10 = t3 - 2.0*t2 + t;
    h01 = -2.0*t3 + 3.0*t2;
    h11 = t3 - t2;

    //Return statement
    return Math.max(0, h00*y_pts[idx] + h10*h*m[idx] + h01*y_pts[idx + 1] + h11*h*m[idx + 1]);
  };


  /**
   * Builds a 10-BP lookup table mapping uncalibrated C14 age -> calibrated astronomical year.
   * @alias population_c14bazAAR_watersheds._buildCalAgeLookup
   */
  population_c14bazAAR_watersheds._buildCalAgeLookup = function (arg0_curve) {
    let curve = arg0_curve;
    let table = new Int32Array(6000);
    for (let i = 0; i < 6000; i++) table[i] = 1950 - i*10;
    if (curve && curve.c14_age && curve.cal_bp) {
      for (let i = curve.c14_age.length - 1; i >= 0; i--) {
        let bin = Math.max(0, Math.min(5999, Math.round(curve.c14_age[i]/10)));
        table[bin] = Math.round(1950 - curve.cal_bp[i]);
      }
    }
    return table;
  };


  /**
   * Resolves the nearest Hollinger epoch land_area_<yr>.png raster in big-endian IEEE-754 float32 format.
   * @alias population_c14bazAAR_watersheds.loadHollingerLandAreaForYear
   */
  population_c14bazAAR_watersheds.loadHollingerLandAreaForYear = function (arg0_year, arg1_options) {
    //Convert from parameters
    let options = (arg1_options) ? arg1_options : {};
    let year = Number(arg0_year) || 0;

    //Declare local instance variables
    let c14_cls = global.population_c14bazAAR || {};
    let fallback_path = options.input_land_area_raster || c14_cls.input_land_area_raster;
    let hollinger_dir = path.join(global.h1 || "./histmap/1.data_raw/", "landuse_Hollinger/landarea/3.rasters");

    if (!global._c14_hollinger_la_lru) global._c14_hollinger_la_lru = new Map();
    if (!global._c14_hollinger_la_years && fs.existsSync(hollinger_dir)) {
      let avail = [];
      let files = fs.readdirSync(hollinger_dir);
      for (let i = 0; i < files.length; i++) {
        let m = files[i].match(/^land_area_(-?\d+)\.png$/);
        if (m) avail.push(parseInt(m[1], 10));
      }
      avail.sort((a, b) => a - b);
      global._c14_hollinger_la_years = avail;
    }

    let avail_yrs = global._c14_hollinger_la_years || [];
    if (avail_yrs.length > 0) {
      let best_yr = avail_yrs[0];
      let best_d = Math.abs(year - best_yr);
      for (let i = 1; i < avail_yrs.length; i++) {
        let d = Math.abs(year - avail_yrs[i]);
        if (d < best_d) {
          best_d = d;
          best_yr = avail_yrs[i];
        }
      }
      if (global._c14_hollinger_la_lru.has(best_yr))
        return global._c14_hollinger_la_lru.get(best_yr);

      let hp = path.join(hollinger_dir, `land_area_${best_yr}.png`);
      if (fs.existsSync(hp)) {
        let r_obj = GeoPNG.loadNumberRasterImage(hp, { format: "float32" });
        if (global._c14_hollinger_la_lru.size >= 8) {
          let first_k = global._c14_hollinger_la_lru.keys().next().value;
          global._c14_hollinger_la_lru.delete(first_k);
        }
        global._c14_hollinger_la_lru.set(best_yr, r_obj);
        return r_obj;
      }
    }

    if (fallback_path && fs.existsSync(fallback_path))
      return GeoPNG.loadNumberRasterImage(fallback_path, { format: "int32" });
    return { data: new Float32Array(4320*2160), height: 2160, width: 4320 };
  };


  /**
   * Resolves the canonical discrete Hollinger land_area raster path key for cache indexing.
   * @alias population_c14bazAAR_watersheds._resolveLandAreaKey
   */
  population_c14bazAAR_watersheds._resolveLandAreaKey = function (arg0_year, arg1_options) {
    let options = (arg1_options) ? arg1_options : {};
    let year = Number(arg0_year) || 0;

    if (options.land_area_data)
      return options.land_area_data.path || String(year);
    if (typeof global.landuse_Hollinger === "undefined" || typeof global.landuse_Hollinger.getLandAreaRasterPath !== "function")
      return "";
    if (!global._c14_land_path_by_yr)
      global._c14_land_path_by_yr = new Map();
    let yr_i = parseInt(year, 10);
    if (global._c14_land_path_by_yr.has(yr_i))
      return global._c14_land_path_by_yr.get(yr_i);
    let resolved = global.landuse_Hollinger.getLandAreaRasterPath(yr_i) || "";
    global._c14_land_path_by_yr.set(yr_i, resolved);
    return resolved;
  };


  /**
   * Loads the nearest epoch Hollinger palaeoriver-routed WMO watershed raster (int32).
   * @alias population_c14bazAAR_watersheds.loadDynamicWMOBBForYear
   */
  population_c14bazAAR_watersheds.loadDynamicWMOBBForYear = function (arg0_year, arg1_options) {
    //Convert from parameters
    let options = (arg1_options) ? arg1_options : {};
    let year = Number(arg0_year) || 0;

    //Declare local instance variables
    let c14_cls = global.population_c14bazAAR || {};
    let cfg_dir = options.config_folder || c14_cls.config_folder || "./histmap/2.data_cleaning/population_c14bazAAR/config/";
    let dyn_dir = path.join(cfg_dir, "dynamic_watersheds");
    let epochs = [-10000, -9000, -8000, -7000, -6000, -5000, -4000, -3000, -2000, -1000, 0];
    let best_ep = 0;
    let best_d = Infinity;

    for (let i = 0; i < epochs.length; i++) {
      let d = Math.abs(year - epochs[i]);
      if (d < best_d) {
        best_d = d;
        best_ep = epochs[i];
      }
    }

    let dyn_path = path.join(dyn_dir, `wmobb_hollinger_${best_ep}.png`);
    let target_path = fs.existsSync(dyn_path) ? dyn_path : (options.wmobb_path || c14_cls.input_wmobb_raster);
    let land_key = population_c14bazAAR_watersheds._resolveLandAreaKey(year, options);
    let cache_key = `${target_path}|${options.unbuffered ? "raw" : "buf"}|${land_key || "noland"}`;

    if (!global._c14_dyn_wmobb_lru) global._c14_dyn_wmobb_lru = new Map();
    if (global._c14_dyn_wmobb_lru.has(cache_key)) {
      let cached = global._c14_dyn_wmobb_lru.get(cache_key);
      global._c14_dyn_wmobb_lru.delete(cache_key);
      global._c14_dyn_wmobb_lru.set(cache_key, cached);
      return cached;
    }

    let base_key = `${target_path}|${options.unbuffered ? "raw" : "buf"}`;
    if (!global._c14_base_wmobb_lru) global._c14_base_wmobb_lru = new Map();
    let base_res = null;
    if (global._c14_base_wmobb_lru.has(base_key)) {
      base_res = global._c14_base_wmobb_lru.get(base_key);
      global._c14_base_wmobb_lru.delete(base_key);
      global._c14_base_wmobb_lru.set(base_key, base_res);
    } else {
      base_res = options.unbuffered ?
        GeoPNG.loadNumberRasterImage(target_path, { format: "int32" }) :
        population_c14bazAAR_watersheds.loadBufferedWMOBBRaster(target_path);
      if (global._c14_base_wmobb_lru.size >= 4) {
        let bfk = global._c14_base_wmobb_lru.keys().next().value;
        global._c14_base_wmobb_lru.delete(bfk);
      }
      global._c14_base_wmobb_lru.set(base_key, base_res);
    }

    let land_grid = land_key ?
      (options.land_area_data ||
        ((typeof global.landuse_Hollinger !== "undefined" && typeof global.landuse_Hollinger.loadLandAreaGrid === "function") ?
          global.landuse_Hollinger.loadLandAreaGrid(year) : null)) :
      null;
    let land_data = (land_grid && land_grid.data) ? land_grid.data : land_grid;
    let res = { data: base_res.data, epoch: best_ep, height: base_res.height, width: base_res.width };

    //Extend nearest valid watershed ID onto any exposed epoch land_area > 0 shelf cells with wmobb === 0
    //Eliminates abrupt -X500 -> -X400 watershed boundary snaps when millennial Hollinger basin rasters switch
    if (land_data && base_res && base_res.data && base_res.width === 4320 && base_res.height === 2160) {
      let w = base_res.width;
      let h = base_res.height;
      let n_px = w*h;
      let missing_cnt = 0;

      for (let i = 0; i < n_px; i++) {
        if (land_data[i] > 0 && !(base_res.data[i] > 0)) missing_cnt++;
      }
      if (missing_cnt > 0) {
        let ext_data = new Int32Array(base_res.data);
        let q = new Int32Array(missing_cnt + 65536);
        let head = 0;
        let tail = 0;

        for (let r = 0; r < h; r++) {
          let ro = r*w;
          for (let c = 0; c < w; c++) {
            let idx = ro + c;
            if (!(land_data[idx] > 0) || ext_data[idx] > 0) continue;
            let best_b = 0;
            if (r > 0 && ext_data[idx - w] > 0) best_b = ext_data[idx - w];
            else if (r + 1 < h && ext_data[idx + w] > 0) best_b = ext_data[idx + w];
            else if (c > 0 && ext_data[idx - 1] > 0) best_b = ext_data[idx - 1];
            else if (c + 1 < w && ext_data[idx + 1] > 0) best_b = ext_data[idx + 1];
            if (best_b > 0) {
              ext_data[idx] = best_b;
              if (tail < q.length) q[tail++] = idx;
            }
          }
        }
        while (head < tail) {
          let curr = q[head++];
          let b_val = ext_data[curr];
          let r = Math.floor(curr/w);
          let c = curr % w;
          let nbs = [
            (r > 0) ? (curr - w) : -1,
            (r + 1 < h) ? (curr + w) : -1,
            (c > 0) ? (curr - 1) : -1,
            (c + 1 < w) ? (curr + 1) : -1
          ];
          for (let k = 0; k < 4; k++) {
            let nb = nbs[k];
            if (nb >= 0 && land_data[nb] > 0 && ext_data[nb] === 0) {
              ext_data[nb] = b_val;
              if (tail < q.length) q[tail++] = nb;
            }
          }
        }
        res.data = ext_data;
      }
    }

    if (global._c14_dyn_wmobb_lru.size >= 24) {
      let fk = global._c14_dyn_wmobb_lru.keys().next().value;
      global._c14_dyn_wmobb_lru.delete(fk);
    }
    global._c14_dyn_wmobb_lru.set(cache_key, res);
    return res;
  };


  /**
   * Resolves a coordinate pair `(lat, lon)` to its active dynamic palaeoriver WMO watershed at `cal_yr`.
   * @alias population_c14bazAAR_watersheds.lookupDynamicWatershedAtCoord
   */
  population_c14bazAAR_watersheds.lookupDynamicWatershedAtCoord = function (arg0_lat, arg1_lon, arg2_year, arg3_options) {
    let lat = Number(arg0_lat);
    let lon = Number(arg1_lon);
    if (!Number.isFinite(lat) || !Number.isFinite(lon)) return 0;

    let raw_wmo = population_c14bazAAR_watersheds.loadDynamicWMOBBForYear(arg2_year, { ...(arg3_options || {}), unbuffered: true });
    let w = raw_wmo.width || 4320;
    let h = raw_wmo.height || 2160;
    let r = Math.max(0, Math.min(h - 1, Math.floor((90.0 - lat)/180.0*h)));
    let c = Math.max(0, Math.min(w - 1, Math.floor((lon + 180.0)/360.0*w)));
    let b = raw_wmo.data[r*w + c] || 0;
    if (b > 0) return b;

    let buf_wmo = population_c14bazAAR_watersheds.loadDynamicWMOBBForYear(arg2_year, { ...(arg3_options || {}), unbuffered: false });
    return buf_wmo.data[r*w + c] || 0;
  };


  /**
   * Loads the WMO watershed raster and assigns a 2-pixel coastal fringe so harbour/island settlements
   * map to their nearest terrestrial WMO watershed.
   * @alias population_c14bazAAR_watersheds.loadBufferedWMOBBRaster
   *
   * @param {string} [arg0_wmobb_path]
   *
   * @returns {Object} { data: Int32Array, height: number, width: number }
   */
  population_c14bazAAR_watersheds.loadBufferedWMOBBRaster = function (arg0_wmobb_path) {
    //Convert from parameters
    let wmobb_path = arg0_wmobb_path || (global.population_c14bazAAR && global.population_c14bazAAR.input_wmobb_raster);

    //Declare local instance variables
    let best_dist_sq;
    let height = 2160;
    let orig_data;
    let width = 4320;
    let wmobb_raster;

    //Guard clauses
    if (!wmobb_path || !fs.existsSync(wmobb_path))
      return { data: new Int32Array(4320*2160), height: 2160, width: 4320 };

    wmobb_raster = GeoPNG.loadNumberRasterImage(wmobb_path, { format: "int32" });
    height = wmobb_raster.height || 2160;
    width = wmobb_raster.width || 4320;
    best_dist_sq = new Uint8Array(width*height);
    orig_data = wmobb_raster.data.slice();
    best_dist_sq.fill(255);

    for (let i = 0; i < height; i++) {
      let row_offset = i*width;
      for (let x = 0; x < width; x++) {
        let idx = row_offset + x;
        let b_id = orig_data[idx];
        if (b_id <= 0) continue;

        let down_b = (i < height - 1) ? orig_data[idx + width] : b_id;
        let left_b = orig_data[row_offset + ((x + width - 1) % width)];
        let right_b = orig_data[row_offset + ((x + 1) % width)];
        let up_b = (i > 0) ? orig_data[idx - width] : b_id;
        if (left_b > 0 && right_b > 0 && up_b > 0 && down_b > 0) continue;

        for (let y = -2; y <= 2; y++) {
          let ny = i + y;
          if (ny < 0 || ny >= height) continue;
          let n_row = ny*width;
          for (let z = -2; z <= 2; z++) {
            if (y === 0 && z === 0) continue;
            let nx = (x + z + width) % width;
            let n_idx = n_row + nx;
            if (orig_data[n_idx] <= 0) {
              let dist_sq = y*y + z*z;
              if (dist_sq < best_dist_sq[n_idx]) {
                best_dist_sq[n_idx] = dist_sq;
                wmobb_raster.data[n_idx] = b_id;
              }
            }
          }
        }
      }
    }

    //Return statement
    return wmobb_raster;
  };
}

