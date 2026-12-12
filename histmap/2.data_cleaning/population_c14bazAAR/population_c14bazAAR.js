//Initialise functions
{
  if (!global.population_c14bazAAR) global.population_c14bazAAR = {};

  if (typeof require !== "undefined") {
    let cur_dir = (typeof __dirname !== "undefined") ? __dirname : path.resolve(`${global.h2 || "./histmap/2.data_cleaning/"}/population_c14bazAAR/`);
    try {
      if (!global.population_c14bazAAR_watersheds && fs.existsSync(path.join(cur_dir, "c14_watersheds.js")))
        require(path.join(cur_dir, "c14_watersheds.js"));
      if (!global.population_c14bazAAR_binning && fs.existsSync(path.join(cur_dir, "c14_fractional_binning.js")))
        require(path.join(cur_dir, "c14_fractional_binning.js"));
      if (!global.population_c14bazAAR_maps && fs.existsSync(path.join(cur_dir, "c14_radiocarbon_maps.js")))
        require(path.join(cur_dir, "c14_radiocarbon_maps.js"));
    } catch (e) {
      console.warn(`[population_c14bazAAR] Failed to load companion modules:`, e);
    }
  }

  /**
   * Historical Demographics Pipeline based on c14bazAAR radiocarbon dates.
   * Calibrates radiocarbon samples via IntCal20/SHCal20, applies taphonomic loss correction,
   * bins Summed Probability Distributions (SPDs) into WMO watersheds (Kelly et al. 2025),
   * anchors to 1 AD actual population with HYDE 3.5 (ArchaeoGLOBE) fallback for sparse/zero basins,
   * models intra-watershed disaggregation weights via Weighted Least Squares (WLS) on HYDE land use covariates,
   * overlays Stadestér urban centres from 3000 BC onwards, and downscales dasymetrically.
   *
   * @class population_c14bazAAR
   */
  global.population_c14bazAAR = class {
    static bf = `${h2}/population_c14bazAAR/`;
    static raw_folder = `${h1}/population_c14bazAAR/`;
    static config_folder = `${this.bf}config/`;

    static input_archaeoglobe_csv = `${h1}/landuse_ArchaeoGLOBE/ARCHAEOGLOBE_CONSENSUS_ASSESSMENT.csv`;
    static input_archaeoglobe_folder = `${h1}/landuse_ArchaeoGLOBE/`;
    static input_archaeoglobe_meta = `${this.config_folder}archaeoglobe_metadata.json`;
    static input_archaeoglobe_watershed_fractions = `${this.config_folder}archaeoglobe_watershed_fractions.json`;
    static input_archaeoglobe_watershed_indicators = `${this.config_folder}archaeoglobe_watershed_indicators.json`;
    static input_archaeoglobe_watershed_map = `${this.config_folder}archaeoglobe_watershed_map.json`;
    static input_c14_csv = `${this.raw_folder}c14_cleaned_dedup.csv`;
    static input_c14_summary = `${this.config_folder}c14_dates_summary.json`;
    static input_hyde_landuse_folder = `${h1}/landuse_Hollinger/landuse/3.rasters/`;
    static input_hyde_popc_folder = `${h2}/landuse_HYDE/rasters_scaled_to_global/`;
    static input_hyde_uopp_raster = (typeof landuse_Hollinger !== "undefined" && typeof landuse_Hollinger.getLandUseRasterPath === "function") ?
      landuse_Hollinger.getLandUseRasterPath("uopp_", 2026) : `${h1}/landuse_Hollinger/landuse/3.rasters/uopp/uopp_2026AD.png`;
    static input_intcal_json = `${this.config_folder}intcal20.json`;
    static input_kk10luh2_global_folder = `${h2}/population_KK10LUH2/rasters_KK10LUH2_2._global_scaling/`;
    static input_land_area_raster = (typeof landuse_Hollinger !== "undefined" && typeof landuse_Hollinger.getLandAreaRasterPath === "function") ?
      landuse_Hollinger.getLandAreaRasterPath(0) : `${h1}/landuse_Hollinger/landarea/3.rasters/land_area_0.png`;
    static input_outlier_rasters = `${h3}/population_Substrata.outlier_removal/rasters_outliers/`;
    static input_shcal_json = `${this.config_folder}shcal20.json`;

    static input_stadester_population_folder = `${h2}/population_Stadester/stadester_population_rasters/`;
    static input_stadester_urban_folder = `${h2}/population_Stadester/stadester_urban_rasters/`;
    static input_wmobb_meta = `${this.config_folder}wmobb_metadata.json`;
    static input_wmobb_raster = `${this.config_folder}wmobb_raster.png`;

    static intermediate_spds_folder = `${this.bf}1.rasters_c14_watershed_spds/`;
    static intermediate_wls_folder = `${this.bf}2.rasters_c14_wls/`;
    static output_urban_folder = `${this.bf}3.rasters_urban/`;
    static output_rural_folder = `${this.bf}4.rasters_rural/`;
    static output_rasters_scaled_to_global = `${this.bf}5.rasters_scaled_to_global/`;
    static output_density_folder = `${this.bf}6.rasters_density/`;
    static output_images_folder = `${this.bf}images/`;

    static base_year = 0; // 1 AD (astronomical year 0 / 1950 cal BP)
    static anchor_years = [-10000, -9000, -8000, -7000, -6000, -5000, -4000, -3000, -2000, -1000, 0];
    static get target_years () {
      if (global.config?.defines?.NWM?.years)
        return config.defines.NWM.years.filter(y => y <= 0).sort((a, b) => a - b);
      if (typeof landuse_HYDE !== "undefined" && Array.isArray(landuse_HYDE.sorted_hyde_years))
        return landuse_HYDE.sorted_hyde_years.filter(y => y <= 0);
      return Array.from({ length: 101 }, (_, i) => -10000 + i*100);
    }
    static urban_overlay_start_year = -10000; // 10000 BC

    /**
     * Identifies watersheds that intersect the glaciated outlier masks in population_Substrata.outlier_removal/rasters_outliers/.
     * @param {Object} [arg0_options]
     *
     * @returns {Set<string>} Set of watershed IDs subject to targeted glaciation correction.
     */
    static _getGlaciatedOutlierBasins (arg0_options) {
      //Convert from parameters
      let options = (arg0_options) ? arg0_options : {};

      //Return statement
      return population_c14bazAAR_watersheds.getGlaciatedOutlierBasins(options);
    }


    /**
     * Computes and caches calibrated prehistoric date counts (cal_yr <= 100) and local millennial window counts
     * (|cal_yr - yr| <= 1000) per WMO watershed so sample-sparse basins and epochs smoothly fall back to HYDE.
     * @param {Object} [arg0_options]
     *
     * @returns {Object} { n_local: Object, n_pre: Object }
     */
    static _getWatershedPrehistoricCounts (arg0_options) {
      //Convert from parameters
      let options = (arg0_options) ? arg0_options : {};

      //Return statement
      return population_c14bazAAR_watersheds.getWatershedPrehistoricCounts(options);
    }


    /**
     * Inpaints buffered modern urban mask pixels via inverse-distance weighted boundary interpolation,
     * delegating to shared GeoPNG.inpaintMaskedPixels.
     * @param {Float32Array} [arg0_raster_data] - Global float32 raster buffer.
     * @param {Uint8Array} [arg1_urban_mask] - Binary mask of modern urban pixels.
     * @param {Object} [arg2_options]
     *
     * @returns {Float32Array} Inpainted raster buffer.
     */
    static _inpaintModernUrbanMask (arg0_raster_data, arg1_urban_mask, arg2_options) {
      //Convert from parameters
      let raster_data = arg0_raster_data;
      let urban_mask = arg1_urban_mask;
      let options = (arg2_options) ? arg2_options : {};

      //Return statement
      return GeoPNG.inpaintMaskedPixels(raster_data, urban_mask, options);
    }


    /**
     * Evaluates a piecewise cubic Hermite interpolating polynomial (PCHIP) at a target evaluation point,
     * ensuring strict monotonicity preservation without overshooting or negative oscillations.
     * @param {Array<number>} [arg0_x_pts] - Strict ascending order x-coordinates.
     * @param {Array<number>} [arg1_y_pts] - Corresponding y-coordinates.
     * @param {number} [arg2_x_eval] - Target evaluation point.
     *
     * @returns {number} Interpolated value.
     */
    static _interpolateMonotonicSpline (arg0_x_pts, arg1_y_pts, arg2_x_eval) {
      //Convert from parameters
      let x_pts = arg0_x_pts;
      let y_pts = arg1_y_pts;
      let x_eval = arg2_x_eval;

      //Return statement
      return population_c14bazAAR_watersheds.interpolateMonotonicSpline(x_pts, y_pts, x_eval);
    }


    /**
     * Ingests and verifies deduplicated radiocarbon dataset.
     * @param {Object} [arg0_options]
     *
     * @returns {Object} Summary metadata object.
     */
    static A_ingestC14Data (arg0_options) {
      //Convert from parameters
      let options = (arg0_options) ? arg0_options : {};

      //Declare local instance variables
      let summary_obj = null;

      //Guard clauses
      if (!fs.existsSync(this.input_c14_csv)) {
        console.error(`- [population_c14bazAAR.A_ingestC14Data] Missing ${this.input_c14_csv}.`);
        return null;
      }

      if (fs.existsSync(this.input_c14_summary)) {
        summary_obj = JSON.parse(fs.readFileSync(this.input_c14_summary, "utf8"));
        console.log(`- Loaded c14bazAAR summary: ${summary_obj.total_dates} dates across ${summary_obj.total_basins} basins.`);
      }

      //Return statement
      return summary_obj;
    }


    /**
     * Calibrates radiocarbon determinations and computes Watershed Summed Probability Distributions (W-SPDs).
     * Incorporates site-phase grouping to remove excavation bias and taphonomic decay correction.
     * @param {Object} [arg0_options]
     *
     * @returns {Object} Map of watershed ID to year-probability distributions.
     */
    static B_calibrateAndComputeSPDs (arg0_options) {
      //Convert from parameters
      let options = (arg0_options) ? arg0_options : {};

      //Return statement
      return population_c14bazAAR_watersheds.calibrateAndComputeSPDs(options);
    }


    /**
     * Calibrates radiocarbon SPD intensity against ArchaeoGLOBE carrying-capacity priors in a two-stage framework:
     * (1) computes un-diluted c14bazAAR trajectories reconciled to global Stadestér envelopes so radiocarbon-rich
     * watersheds retain full archaeological weight, and (2) applies a one-sided empirical HYDE 3.5 deficit fallback
     * strictly in sparse or remote low-density watersheds (< 2 people/km² at 1 AD) before final global reconciliation.
     * @param {Object} [arg0_options]
     *
     * @returns {Object} Map of watershed ID to final antiquity population trajectories.
     */
    static C_anchorAndBackcalculate (arg0_options) {
      //Convert from parameters
      let options = (arg0_options) ? arg0_options : {};

      //Return statement
      return population_c14bazAAR_watersheds.anchorAndBackcalculate(options);
    }


    /**
     * Fits Weighted Least Squares (WLS) models over HYDE land use covariates across all antiquity time slices,
     * masking modern cities (HYDE 2023 uopp > 10 km² + 1px buffer) with KK10LUH2 fallback,
     * estimating non-negative density coefficients to determine continuous intra-watershed disaggregation weights.
     * @param {Object} [arg0_options]
     *
     * @returns {Promise<Object>} Map of target years to WLS model parameters and metrics.
     */
    static async D_fitWLSDisaggregation (arg0_options) {
      //Convert from parameters
      let options = (arg0_options) ? arg0_options : {};
      let overwrite = (options.overwrite !== undefined) ? options.overwrite : true;

      //Declare local instance variables
      let all_models = {};
      let target_years = (typeof landuse_HYDE !== "undefined" && typeof landuse_HYDE.getOverlappingYears === "function") ?
        landuse_HYDE.getOverlappingYears({ min: -10000, max: 0 }, options) :
        ((options.years) ? options.years.filter((y) => y >= -10000 && y <= 0).sort((a, b) => a - b) : this.target_years);
      if (target_years.length === 0) return {};

      let min_t = target_years[0];
      let max_t = target_years[target_years.length - 1];
      let b0 = this.anchor_years[0];
      let b1 = this.anchor_years[this.anchor_years.length - 1];
      for (let a = 0; a < this.anchor_years.length; a++) {
        if (this.anchor_years[a] <= min_t) b0 = this.anchor_years[a];
        if (this.anchor_years[a] >= max_t) { b1 = this.anchor_years[a]; break; }
      }
      let anchor_years = this.anchor_years.filter((a) => a >= b0 && a <= b1);
      let chunk_index = null;
      let do_not_erase_borders = Boolean(options.do_not_erase_borders);
      let glaciated_basins = this._getGlaciatedOutlierBasins(options);
      let keys = ["crop", "graz", "conv", "stadester_pop"];
      let land_area_raster = population_c14bazAAR_watersheds.loadHollingerLandAreaForYear(0, options);
      let model_path = path.join(this.config_folder, "c14_wls_disaggregation_models.json");
      let rural_targets;
      let total_pixels = 4320*2160;
      let uopp_raster = (fs.existsSync(this.input_hyde_uopp_raster)) ?
        GeoPNG.loadNumberRasterImage(this.input_hyde_uopp_raster, { format: "float32" }) : null;
      let urban_mask = new Uint8Array(total_pixels);
      let wmobb_raster = population_c14bazAAR_watersheds.loadDynamicWMOBBForYear(0, { ...options, wmobb_path: this.input_wmobb_raster });
      let chunk_index_by_epoch = new Map();
      let getChunkIndexForYear = (arg0_yr) => {
        let ep_wmo = population_c14bazAAR_watersheds.loadDynamicWMOBBForYear(arg0_yr, { ...options, wmobb_path: this.input_wmobb_raster });
        let ep_la = population_c14bazAAR_watersheds.loadHollingerLandAreaForYear(arg0_yr, options);
        if (do_not_erase_borders || typeof population_c14bazAAR_binning === "undefined")
          return { chunk_index: null, land_area: ep_la, wmobb: ep_wmo };
        let ek = String(ep_wmo.epoch !== undefined ? ep_wmo.epoch : arg0_yr);
        if (!chunk_index_by_epoch.has(ek)) {
          let ci = population_c14bazAAR_binning.buildWatershedISO3ChunkIndex({
            land_area_data: ep_la.data,
            wmobb_data: ep_wmo.data,
            year: arg0_yr
          });
          chunk_index_by_epoch.set(ek, ci);
        }
        return { chunk_index: chunk_index_by_epoch.get(ek), land_area: ep_la, wmobb: ep_wmo };
      };

      if (!fs.existsSync(this.intermediate_wls_folder))
        fs.mkdirSync(this.intermediate_wls_folder, { recursive: true });

      if (!do_not_erase_borders && typeof population_c14bazAAR_binning !== "undefined") {
        console.log("- Pre-indexing WMO watershed x ISO3 chunks for pre-1 AD fractional binning ...");
        chunk_index = population_c14bazAAR_binning.buildWatershedISO3ChunkIndex({
          land_area_data: land_area_raster.data,
          wmobb_data: wmobb_raster.data
        });
        console.log(`  Indexed ${chunk_index.total_multi_basins} multi-ISO3 watersheds (${chunk_index.total_chunks} chunks).`);
      }

      //Ensure rural targets exist or compute from watershed populations
      if (fs.existsSync(path.join(this.config_folder, "watershed_rural_targets.json"))) {
        rural_targets = JSON.parse(fs.readFileSync(path.join(this.config_folder, "watershed_rural_targets.json"), "utf8"));
      } else {
        let watershed_pops = JSON.parse(fs.readFileSync(path.join(this.config_folder, "watershed_populations.json"), "utf8"));
        rural_targets = {};
        for (let i = 0; i < target_years.length; i++) {
          let yr = target_years[i];
          rural_targets[yr] = {};
          let all_b = Object.keys(watershed_pops);
          for (let x = 0; x < all_b.length; x++)
            rural_targets[yr][all_b[x]] = watershed_pops[all_b[x]][yr] || 0;
        }
      }

      //Generate 1-pixel buffered modern urban mask via shared GeoPNG.createBufferedThresholdMask
      console.log("- Constructing 1px-buffered modern urban mask from HYDE 2023 uopp ...");
      urban_mask = GeoPNG.createBufferedThresholdMask(uopp_raster || this.input_hyde_uopp_raster, {
        buffer_radius: 1,
        threshold: 10.0
      });

      console.log("- Fitting Weighted Least Squares (WLS) disaggregation over HYDE land use covariates ...");
      let existing_models = (!overwrite && fs.existsSync(model_path)) ? JSON.parse(fs.readFileSync(model_path, "utf8")) : {};
      let skipped_anchors = new Set();

      for (let y = 0; y < anchor_years.length; y++) {
        let yr = anchor_years[y];
        let yr_name = (typeof landuse_Hollinger !== "undefined" && typeof landuse_Hollinger.formatYearName === "function") ?
          landuse_Hollinger.formatYearName(yr) : landuse_HYDE._getHYDEYearName(yr);
        let out_weights_path = path.join(this.intermediate_wls_folder, `c14_wls_weights_${yr}.png`);
        if (!overwrite && existing_models[yr] && GeoPNG.isValidOutputRaster(out_weights_path)) {
          all_models[yr] = existing_models[yr];
          skipped_anchors.add(yr);
          continue;
        }

        let cr_path = (typeof landuse_Hollinger !== "undefined" && typeof landuse_Hollinger.getLandUseRasterPath === "function") ?
          landuse_Hollinger.getLandUseRasterPath("cropland", yr) : path.join(this.input_hyde_landuse_folder, `cropland/cropland${yr_name}.png`);
        let cv_path = (typeof landuse_Hollinger !== "undefined" && typeof landuse_Hollinger.getLandUseRasterPath === "function") ?
          landuse_Hollinger.getLandUseRasterPath("conv_rangeland", yr) : path.join(this.input_hyde_landuse_folder, `conv_rangeland/conv_rangeland${yr_name}.png`);
        let gr_path = (typeof landuse_Hollinger !== "undefined" && typeof landuse_Hollinger.getLandUseRasterPath === "function") ?
          landuse_Hollinger.getLandUseRasterPath("grazing", yr) : path.join(this.input_hyde_landuse_folder, `grazing/grazing${yr_name}.png`);
        let kk_path = path.join(this.input_kk10luh2_global_folder, `popc_${yr}.png`);
        let pop_path = path.join(this.input_stadester_population_folder, `stadester_population_${yr}.png`);
        let urb_path = path.join(this.input_stadester_urban_folder, `stadester_urban_${yr}.png`);
        let use_mcevedy = (typeof landuse_HYDE !== "undefined" && typeof landuse_HYDE.isMcEvedyEnabled === "function") ?
          landuse_HYDE.isMcEvedyEnabled(options) : Boolean(options.use_mcevedy_jones);
        let urbc_mcevedy_path = path.join(h2, "landuse_HYDE/rasters_mcevedy", `urbc_${yr}.png`);
        let urbc_raw_path = path.join(h2, "landuse_HYDE/rasters", `urbc_${yr_name}.png`);
        let urbc_mask_path = (use_mcevedy && fs.existsSync(urbc_mcevedy_path)) ? urbc_mcevedy_path : urbc_raw_path;
        let yr_urban_mask = GeoPNG.createBufferedThresholdMask(uopp_raster || this.input_hyde_uopp_raster, {
          buffer_radius: 1,
          threshold: 10.0,
          union_raster: urbc_mask_path
        });

        let cr = (fs.existsSync(cr_path)) ? GeoPNG.loadNumberRasterImage(cr_path, { format: "float32" }) : null;
        let cv = (fs.existsSync(cv_path)) ? GeoPNG.loadNumberRasterImage(cv_path, { format: "float32" }) : null;
        let gr = (fs.existsSync(gr_path)) ? GeoPNG.loadNumberRasterImage(gr_path, { format: "float32" }) : null;
        let kk = (fs.existsSync(kk_path)) ? GeoPNG.loadNumberRasterImage(kk_path, { format: "float32" }) : null;
        let pop = (fs.existsSync(pop_path)) ? GeoPNG.loadNumberRasterImage(pop_path, { format: "float32" }) : null;
        let urb = (fs.existsSync(urb_path)) ? GeoPNG.loadNumberRasterImage(urb_path, { format: "float32" }) : null;
        let dyn_ctx = getChunkIndexForYear(yr);
        land_area_raster = dyn_ctx.land_area;
        wmobb_raster = dyn_ctx.wmobb;

        //Isolate Stadestér rural component on urban pixels prior to modern urban sprawl inpainting
        if (pop && urb)
          for (let p = 0; p < total_pixels; p++) {
            let p_val = pop.data[p] || 0;
            let u_val = urb.data[p] || 0;
            if (u_val > 0)
              pop.data[p] = (p_val > u_val) ? (p_val - u_val) : Math.max(1e-4, ((p_val > 0) ? p_val : u_val)*0.05);
          }

        //Inpaint modern & HYDE urban sprawl pixels via boundary-constrained IDW interpolation
        if (pop)
          this._inpaintModernUrbanMask(pop.data, yr_urban_mask || urban_mask, {
            fallback_data: (kk) ? kk.data : null,
            land_area: land_area_raster.data,
            radius: 3
          });

        //Inpaint compact HYDE land-use outlier masks (e.g. Liechtenstein agricultural back-projection spikes)
        if (typeof population_c14bazAAR_binning !== "undefined")
          population_c14bazAAR_binning.inpaintOutlierCovariates(yr, [cr, gr, cv], {
            input_outlier_rasters: this.input_outlier_rasters,
            land_area: land_area_raster.data,
            radius: 4
          });

        //Step 1: Aggregate basin-level sums of HYDE land use covariates and Stadestér rural population
        let basin_stats = {};
        for (let p = 0; p < total_pixels; p++) {
          let b = wmobb_raster.data[p];
          if (b > 0) {
            if (!basin_stats[b]) basin_stats[b] = { conv: 0, crop: 0, graz: 0, land: 0, stadester_pop: 0 };
            if (cr) basin_stats[b].crop += (cr.data[p] || 0);
            if (gr) basin_stats[b].graz += (gr.data[p] || 0);
            if (cv) basin_stats[b].conv += (cv.data[p] || 0);
            if (pop) {
              let rur_val = Math.max(0, pop.data[p] || 0);
              basin_stats[b].stadester_pop += rur_val;
            }
            basin_stats[b].land += (land_area_raster.data[p] || 0);
          }
        }

        //Step 2: Construct WLS matrices weighted by 1 / sqrt(land_area)
        let b_keys = Object.keys(basin_stats);
        let X = [];
        let Y = [];
        for (let i = 0; i < b_keys.length; i++) {
          let b = b_keys[i];
          let y_val = rural_targets[yr] ? (rural_targets[yr][b] || 0) : 0;
          let s = basin_stats[b];
          if (s.land > 0) {
            let w = 1.0/Math.sqrt(s.land);
            X.push([s.crop*w, s.graz*w, s.conv*w, s.stadester_pop*w]);
            Y.push([y_val*w]);
          }
        }

        //Step 3: Fit WLS regression
        let ols = await Statistics.trainOLSModel(null, { X, Y, keys }, { fit_intercept: false, lambda: 1e-4 });
        let beta_conv = Math.min(100, Math.max(0, ols?.coefficients?.conv || 0));
        let beta_crop = Math.min(500, Math.max(0, ols?.coefficients?.crop || 0));
        let beta_graz = Math.min(100, Math.max(0, ols?.coefficients?.graz || 0));
        let beta_sta = Math.min(10, Math.max(0, ols?.coefficients?.stadester_pop || 0));

        //Fallback guard if all coefficients are zero
        if (beta_crop + beta_graz + beta_conv + beta_sta === 0)
          beta_sta = 1.0;

        let coeffs = { conv: beta_conv, crop: beta_crop, graz: beta_graz, stadester_pop: beta_sta };
        all_models[yr] = { coefficients: coeffs, metrics: { rmse: ols?.metrics?.rmse } };

        console.log(`  [Year ${yr}] WLS Non-Negative Densities: Crop: ${beta_crop.toFixed(2)}/km² | Graz: ${beta_graz.toFixed(2)}/km² | Conv: ${beta_conv.toFixed(2)}/km² | Baseline: ${beta_sta.toFixed(4)} (RMSE: ${(ols?.metrics?.rmse || 0).toFixed(2)})`);

        //Step 4: Generate continuous intra-watershed disaggregation weights W(p)
        let weights_data = new Float32Array(total_pixels);
        for (let p = 0; p < total_pixels; p++) {
          let c_val = (cr) ? (cr.data[p] || 0) : 0;
          let g_val = (gr) ? (gr.data[p] || 0) : 0;
          let p_val = (pop) ? Math.max(0, pop.data[p] || 0) : 0;
          let u_val = (urb) ? (urb.data[p] || 0) : 0;
          let v_val = (cv) ? (cv.data[p] || 0) : 0;
          let s_val = (u_val > 0 && p_val <= 0) ? Math.max(1e-4, u_val*0.05) : p_val;

          let w_pred = beta_crop*c_val + beta_graz*g_val + beta_conv*v_val + beta_sta*s_val;
          if (u_val > 0 && w_pred <= 0)
            w_pred = Math.max(1e-4, beta_sta*u_val*0.05);
          weights_data[p] = Math.max(0, w_pred);
        }

        GeoPNG.saveNumberRasterImage({ file_path: out_weights_path, format: "float32", function: function (idx) { return weights_data[idx]; }, height: 2160, width: 4320 });

        //Free memory
        cr = null; cv = null; gr = null; kk = null; pop = null; urb = null; weights_data = null;
        await new Promise((resolve) => setImmediate(resolve));
        if (typeof global.gc === "function") global.gc();
      }

      //Interpolate WLS weights linearly across intermediate 100-year intervals and apply pre-1 AD fractional binning
      console.log("- Linearly interpolating continuous WLS weights and erasing pre-1 AD modern ISO3 borders ...");
      for (let i = 0; i < anchor_years.length - 1; i++) {
        let local_y0 = anchor_years[i];
        let local_y1 = anchor_years[i + 1];
        let local_p0 = path.join(this.intermediate_wls_folder, `c14_wls_weights_${local_y0}.png`);
        let local_p1 = path.join(this.intermediate_wls_folder, `c14_wls_weights_${local_y1}.png`);
        let local_r0 = GeoPNG.loadNumberRasterImage(local_p0, { format: "float32" });
        let local_r1 = GeoPNG.loadNumberRasterImage(local_p1, { format: "float32" });

        let between_years = target_years.filter(y => y > local_y0 && y < local_y1);
        for (let x = 0; x < between_years.length; x++) {
          let local_yr = between_years[x];
          let local_out_p = path.join(this.intermediate_wls_folder, `c14_wls_weights_${local_yr}.png`);
          if (!overwrite && GeoPNG.isValidOutputRaster(local_out_p)) continue;
          let local_f = (local_yr - local_y0)/(local_y1 - local_y0);
          let local_inter_data = new Float32Array(total_pixels);
          let local_u_out = path.join(this.output_urban_folder, `urbc_${local_yr}.png`);
          let local_u_sta = path.join(this.input_stadester_urban_folder, `stadester_urban_${local_yr}.png`);
          let local_u_path = (fs.existsSync(local_u_out)) ? local_u_out : local_u_sta;
          let local_u_r = (local_yr >= this.urban_overlay_start_year && fs.existsSync(local_u_path)) ?
            GeoPNG.loadNumberRasterImage(local_u_path, { format: "float32" }) : null;

          for (let y = 0; y < total_pixels; y++) {
            let w0 = (local_r0.data[y] > 0) ? local_r0.data[y] : 0;
            let w1 = (local_r1.data[y] > 0) ? local_r1.data[y] : 0;
            let local_w = 0;
            if (w0 > 0 || w1 > 0) {
              let eps = 0.10;
              let bw = Math.exp((1.0 - local_f)*Math.log(w0 + eps) + local_f*Math.log(w1 + eps)) - eps;
              local_w = (bw > 1e-6) ? bw : 0;
            }
            if (local_u_r && local_u_r.data[y] > 0 && local_w <= 0)
              local_w = Math.max(1e-4, local_u_r.data[y]*0.05);
            local_inter_data[y] = local_w;
          }

          let bet_ctx = getChunkIndexForYear(local_yr);
          if (bet_ctx.chunk_index && local_yr < this.base_year)
            population_c14bazAAR_binning.reconcileWatershedISO3Chunks(local_inter_data, {
              chunk_index: bet_ctx.chunk_index,
              land_area_data: bet_ctx.land_area.data,
              urban_data: (local_u_r) ? local_u_r.data : null
            });

          GeoPNG.saveNumberRasterImage({ file_path: local_out_p, format: "float32", function: function (idx) { return local_inter_data[idx]; }, height: 2160, width: 4320 });
          local_inter_data = null;
          local_u_r = null;
        }

        let y0_ctx = getChunkIndexForYear(local_y0);
        if (y0_ctx.chunk_index && local_y0 <= this.base_year && !skipped_anchors.has(local_y0)) {
          let local_u0_out = path.join(this.output_urban_folder, `urbc_${local_y0}.png`);
          let local_u0_sta = path.join(this.input_stadester_urban_folder, `stadester_urban_${local_y0}.png`);
          let local_u0_path = (fs.existsSync(local_u0_out)) ? local_u0_out : local_u0_sta;
          let local_u0_r = (local_y0 >= this.urban_overlay_start_year && fs.existsSync(local_u0_path)) ?
            GeoPNG.loadNumberRasterImage(local_u0_path, { format: "float32" }) : null;

          population_c14bazAAR_binning.reconcileWatershedISO3Chunks(local_r0.data, {
            chunk_index: y0_ctx.chunk_index,
            land_area_data: y0_ctx.land_area.data,
            urban_data: (local_u0_r) ? local_u0_r.data : null
          });
          GeoPNG.saveNumberRasterImage({ file_path: local_p0, format: "float32", function: function (idx) { return local_r0.data[idx]; }, height: 2160, width: 4320 });
          local_u0_r = null;
        }

        let y1_ctx = getChunkIndexForYear(local_y1);
        if (y1_ctx.chunk_index && i === anchor_years.length - 2 && local_y1 <= this.base_year && !skipped_anchors.has(local_y1)) {
          let local_u1_out = path.join(this.output_urban_folder, `urbc_${local_y1}.png`);
          let local_u1_sta = path.join(this.input_stadester_urban_folder, `stadester_urban_${local_y1}.png`);
          let local_u1_path = (fs.existsSync(local_u1_out)) ? local_u1_out : local_u1_sta;
          let local_u1_r = (local_y1 >= this.urban_overlay_start_year && fs.existsSync(local_u1_path)) ?
            GeoPNG.loadNumberRasterImage(local_u1_path, { format: "float32" }) : null;

          population_c14bazAAR_binning.reconcileWatershedISO3Chunks(local_r1.data, {
            chunk_index: y1_ctx.chunk_index,
            land_area_data: y1_ctx.land_area.data,
            urban_data: (local_u1_r) ? local_u1_r.data : null
          });
          GeoPNG.saveNumberRasterImage({ file_path: local_p1, format: "float32", function: function (idx) { return local_r1.data[idx]; }, height: 2160, width: 4320 });
          local_u1_r = null;
        }

        local_r0 = null;
        local_r1 = null;
        await new Promise((resolve) => setImmediate(resolve));
        if (typeof global.gc === "function") global.gc();
      }

      fs.writeFileSync(model_path, JSON.stringify(all_models, null, 2));
      console.log(`- Saved WLS disaggregation weights to ${this.intermediate_wls_folder}.`);

      //Return statement
      return all_models;
    }


    /**
     * Overlays Stadestér historical urban populations (`>= 5,000`) and accounts for sub-urban (`< 5,000`) settlements
     * from 10000 BC onwards. Computes urban totals and balances rural residuals per watershed.
     * @param {Object} [arg0_options]
     *
     * @returns {Object} Map of target years to watershed rural allocations.
     */
    static E_integrateStadesterUrban (arg0_options) {
      //Convert from parameters
      let options = (arg0_options) ? arg0_options : {};
      let overwrite = (options.overwrite !== undefined) ? options.overwrite : true;

      //Declare local instance variables
      let target_years = (typeof landuse_HYDE !== "undefined" && typeof landuse_HYDE.getOverlappingYears === "function") ?
        landuse_HYDE.getOverlappingYears({ min: -10000, max: 0 }, options) :
        ((options.years) ? options.years.filter((y) => y >= -10000 && y <= 0).sort((a, b) => a - b) : this.target_years);
      if (target_years.length === 0) return {};

      let urban_overlay_year = this.urban_overlay_start_year;
      let watershed_pops = JSON.parse(fs.readFileSync(path.join(this.config_folder, "watershed_populations.json"), "utf8"));
      let watershed_rurals = {};
      let wmobb_raster = population_c14bazAAR_watersheds.loadBufferedWMOBBRaster(this.input_wmobb_raster);

      if (!global.population_Stadester_rasters && typeof require !== "undefined") {
        let rasters_file = path.join(global.h2 || "./histmap/2.data_cleaning/", "population_Stadester/stadester_rasters.js");
        if (fs.existsSync(rasters_file)) {
          try { require(rasters_file); } catch (e) {}
        }
      }
      if ((!global.population_Stadester_rasters || !global.population_Stadester_rasters.demoteSubThresholdUrbanComponents) && typeof require !== "undefined") {
        let sub5k_file = path.join(global.h2 || "./histmap/2.data_cleaning/", "population_Stadester/stadester_sub5k_reconcile.js");
        if (fs.existsSync(sub5k_file)) {
          try { require(sub5k_file); } catch (e) {}
        }
      }
      let demote_dummy_rur = new Float32Array(4320*2160);

      if (!fs.existsSync(this.output_urban_folder))
        fs.mkdirSync(this.output_urban_folder, { recursive: true });

      console.log("- Processing Stadestér urban overlay and sub-5k rural settlement floors from 10000 BC onwards ...");

      for (let y = 0; y < target_years.length; y++) {
        let yr = target_years[y];
        wmobb_raster = population_c14bazAAR_watersheds.loadDynamicWMOBBForYear(yr, { ...options, wmobb_path: this.input_wmobb_raster });
        watershed_rurals[yr] = {};
        let urban_out_path = path.join(this.output_urban_folder, `urbc_${yr}.png`);
        let sub_urb_data = (global.population_Stadester_rasters && global.population_Stadester_rasters.getSubUrbanSettlementsData) ?
          global.population_Stadester_rasters.getSubUrbanSettlementsData(yr, options) :
          new Float32Array(4320*2160);

        if (yr < urban_overlay_year) {
          //Pre-overlay regime: Pure rural/forager regime (urbc = 0), still anchoring sub-5k settlements in rural targets
          if (overwrite || !GeoPNG.isValidOutputRaster(urban_out_path))
            GeoPNG.saveNumberRasterImage({ file_path: urban_out_path, format: "float32", function: function () { return 0; }, height: 2160, width: 4320 });

          let watershed_sub_urbans = {};
          for (let p = 0; p < sub_urb_data.length; p++) {
            let s_val = sub_urb_data[p];
            if (s_val > 0) {
              let b_id = String(wmobb_raster.data[p]);
              watershed_sub_urbans[b_id] = (watershed_sub_urbans[b_id] || 0) + s_val;
            }
          }

          //Target rural equals total watershed population (floored by sub-5k settlements)
          let all_b = Object.keys(watershed_pops);
          for (let i = 0; i < all_b.length; i++) {
            let b = all_b[i];
            let sub_pop = watershed_sub_urbans[b] || 0;
            let tot_pop = watershed_pops[b][yr] || 0;
            let min_rur = (sub_pop > 0) ? sub_pop*1.05 : 0;
            watershed_rurals[yr][b] = Math.max(min_rur, tot_pop);
            watershed_pops[b][yr] = watershed_rurals[yr][b];
          }
        } else {
          //Ingest Stadestér urban ground truth or interpolate
          let src_urban_path = path.join(this.input_stadester_urban_folder, `stadester_urban_${yr}.png`);
          let urban_raster = (fs.existsSync(src_urban_path)) ?
            GeoPNG.loadNumberRasterImage(src_urban_path, { format: "float32" }) : null;

          if (urban_raster) {
            if (global.population_Stadester_rasters && global.population_Stadester_rasters.demoteSubThresholdUrbanComponents) {
              population_Stadester_rasters.demoteSubThresholdUrbanComponents(urban_raster.data, demote_dummy_rur);
              if (overwrite || !GeoPNG.isValidOutputRaster(urban_out_path))
                GeoPNG.saveNumberRasterImage({ file_path: urban_out_path, format: "float32", function: (idx) => urban_raster.data[idx], height: 2160, width: 4320 });
            } else if (overwrite || !GeoPNG.isValidOutputRaster(urban_out_path)) {
              fs.copyFileSync(src_urban_path, urban_out_path);
            }
          } else if (!overwrite && GeoPNG.isValidOutputRaster(urban_out_path)) {
            urban_raster = GeoPNG.loadNumberRasterImage(urban_out_path, { format: "float32" });
          } else {
            //Interpolate urban raster between surrounding Stadestér anchors and merge any direct >= 5k settlements at yr
            let direct_urb = (global.population_Stadester_rasters && global.population_Stadester_rasters.getUrbanSettlementsData) ?
              global.population_Stadester_rasters.getUrbanSettlementsData(yr, options) : null;
            let u_anchors = this.anchor_years;
            let clamped_yr = Math.max(u_anchors[0], Math.min(u_anchors[u_anchors.length - 1], yr));
            let y0 = u_anchors[0], y1 = u_anchors[u_anchors.length - 1];
            for (let a = 0; a < u_anchors.length - 1; a++) {
              if (clamped_yr >= u_anchors[a] && clamped_yr <= u_anchors[a + 1]) {
                y0 = u_anchors[a]; y1 = u_anchors[a + 1]; break;
              }
            }
            let p0 = path.join(this.input_stadester_urban_folder, `stadester_urban_${y0}.png`);
            let p1 = path.join(this.input_stadester_urban_folder, `stadester_urban_${y1}.png`);
            let u0 = (fs.existsSync(p0)) ? GeoPNG.loadNumberRasterImage(p0, { format: "float32" }) : null;
            let u1 = (fs.existsSync(p1)) ? GeoPNG.loadNumberRasterImage(p1, { format: "float32" }) : null;
            if (u0 && u1) {
              let f = (y1 > y0) ? (clamped_yr - y0)/(y1 - y0) : 0;
              let u_data = new Float32Array(4320*2160);
              for (let p = 0; p < u_data.length; p++) {
                let interp_u = (1 - f)*u0.data[p] + f*u1.data[p];
                let dir_u = (direct_urb) ? direct_urb[p] : 0;
                u_data[p] = Math.max(interp_u, dir_u);
              }
              if (global.population_Stadester_rasters && global.population_Stadester_rasters.demoteSubThresholdUrbanComponents)
                population_Stadester_rasters.demoteSubThresholdUrbanComponents(u_data, demote_dummy_rur);
              urban_raster = { data: u_data, height: 2160, width: 4320 };
              GeoPNG.saveNumberRasterImage({ file_path: urban_out_path, format: "float32", function: (idx) => u_data[idx], height: 2160, width: 4320 });
              u_data = null;
            } else if (direct_urb) {
              if (global.population_Stadester_rasters && global.population_Stadester_rasters.demoteSubThresholdUrbanComponents)
                population_Stadester_rasters.demoteSubThresholdUrbanComponents(direct_urb, demote_dummy_rur);
              urban_raster = { data: direct_urb, height: 2160, width: 4320 };
              GeoPNG.saveNumberRasterImage({ file_path: urban_out_path, format: "float32", function: (idx) => direct_urb[idx], height: 2160, width: 4320 });
            } else {
              GeoPNG.saveNumberRasterImage({ file_path: urban_out_path, format: "float32", function: () => 0, height: 2160, width: 4320 });
            }
            u0 = null; u1 = null;
          }

          //Sum urban (5k+) and sub-urban (<5k) population per watershed
          let watershed_sub_urbans = {};
          let watershed_urbans = {};
          if (urban_raster)
            for (let p = 0; p < urban_raster.data.length; p++) {
              let u_val = urban_raster.data[p];
              if (u_val > 0) {
                let b_id = String(wmobb_raster.data[p]);
                watershed_urbans[b_id] = (watershed_urbans[b_id] || 0) + u_val;
              }
            }
          for (let p = 0; p < sub_urb_data.length; p++) {
            let s_val = sub_urb_data[p];
            if (s_val > 0) {
              let b_id = String(wmobb_raster.data[p]);
              watershed_sub_urbans[b_id] = (watershed_sub_urbans[b_id] || 0) + s_val;
            }
          }

          //Allocate rural residuals ensuring sub-5k settlements are fully accommodated inside watershed_rurals
          let all_b = Object.keys(watershed_pops);
          for (let i = 0; i < all_b.length; i++) {
            let b = all_b[i];
            let sub_urb_pop = watershed_sub_urbans[b] || 0;
            let tot_pop = watershed_pops[b][yr] || 0;
            let urb_pop = watershed_urbans[b] || 0;
            let settled_pop = urb_pop + sub_urb_pop;
            let min_rur = sub_urb_pop + settled_pop*0.05;

            if (tot_pop - urb_pop < min_rur && settled_pop > 0) {
              //Floor total watershed population to accommodate verified settlements + rural hinterland
              watershed_rurals[yr][b] = min_rur;
              watershed_pops[b][yr] = urb_pop + min_rur;
            } else {
              watershed_rurals[yr][b] = Math.max(0, tot_pop - urb_pop);
            }
          }
        }
      }

      fs.writeFileSync(path.join(this.config_folder, "watershed_populations.json"), JSON.stringify(watershed_pops, null, 2));
      fs.writeFileSync(path.join(this.config_folder, "watershed_rural_targets.json"), JSON.stringify(watershed_rurals, null, 2));

      //Return statement
      return watershed_rurals;
    }


    /**
     * Dasymetrically downscales rural population using WLS land use disaggregation weights
     * strictly conserving mass across each watershed boundary, anchoring `< 5,000` Stadestér settlements
     * in `rurc`, and combining with Stadestér `5,000+` urban centres (`urbc`).
     * @param {Object} [arg0_options]
     *
     * @returns {Promise<void>}
     */
    static async F_generateDownscaledRasters (arg0_options) {
      //Convert from parameters
      let options = (arg0_options) ? arg0_options : {};
      let overwrite = (options.overwrite !== undefined) ? options.overwrite : true;

      //Declare local instance variables
      let target_years = (typeof landuse_HYDE !== "undefined" && typeof landuse_HYDE.getOverlappingYears === "function") ?
        landuse_HYDE.getOverlappingYears({ min: -10000, max: 0 }, options) :
        ((options.years) ? options.years.filter((y) => y >= -10000 && y <= 0).sort((a, b) => a - b) : this.target_years);
      if (target_years.length === 0) return {};

      let total_pixels = 4320*2160;
      let watershed_rurals = JSON.parse(fs.readFileSync(path.join(this.config_folder, "watershed_rural_targets.json"), "utf8"));
      let basin_index_cache = new Map();
      let getWatershedIndexForYear = (arg0_yr) => {
        let wmo = population_c14bazAAR_watersheds.loadDynamicWMOBBForYear(arg0_yr, { ...options, wmobb_path: this.input_wmobb_raster });
        let ep_k = String(arg0_yr);
        if (basin_index_cache.has(ep_k)) return basin_index_cache.get(ep_k);

        let basin_pixels = {};
        let wmo_seam_dist = new Uint8Array(total_pixels).fill(255);
        let wmo_seam_q = [];
        let wmo_seam_pixels = [];
        for (let p = 0; p < total_pixels; p++) {
          let b = wmo.data[p];
          if (b > 0) {
            if (!basin_pixels[b]) basin_pixels[b] = [];
            basin_pixels[b].push(p);
            let r = Math.floor(p/4320);
            let c = p % 4320;
            if (
              (r > 0 && wmo.data[p - 4320] > 0 && wmo.data[p - 4320] !== b) ||
              (r + 1 < 2160 && wmo.data[p + 4320] > 0 && wmo.data[p + 4320] !== b) ||
              (c > 0 && wmo.data[p - 1] > 0 && wmo.data[p - 1] !== b) ||
              (c + 1 < 4320 && wmo.data[p + 1] > 0 && wmo.data[p + 1] !== b)
            ) {
              wmo_seam_dist[p] = 1;
              wmo_seam_q.push(p);
              wmo_seam_pixels.push(p);
            }
          }
        }
        let ws_head = 0;
        while (ws_head < wmo_seam_q.length) {
          let curr_p = wmo_seam_q[ws_head++];
          let d = wmo_seam_dist[curr_p];
          if (d >= 4) continue;
          let r = Math.floor(curr_p/4320);
          let c = curr_p % 4320;
          let nbrs = [
            (r > 0) ? curr_p - 4320 : -1,
            (r + 1 < 2160) ? curr_p + 4320 : -1,
            (c > 0) ? curr_p - 1 : -1,
            (c + 1 < 4320) ? curr_p + 1 : -1
          ];
          for (let x = 0; x < 4; x++) {
            let np = nbrs[x];
            if (np >= 0 && wmo.data[np] > 0 && wmo_seam_dist[np] > d + 1) {
              wmo_seam_dist[np] = d + 1;
              wmo_seam_q.push(np);
              wmo_seam_pixels.push(np);
            }
          }
        }
        let out_idx = { basin_pixels: basin_pixels, wmobb_raster: wmo, wmo_seam_dist: wmo_seam_dist, wmo_seam_pixels: wmo_seam_pixels };
        if (basin_index_cache.size >= 4) {
          let fk = basin_index_cache.keys().next().value;
          basin_index_cache.delete(fk);
        }
        basin_index_cache.set(ep_k, out_idx);
        return out_idx;
      };

      if (!global.population_Stadester_rasters && typeof require !== "undefined") {
        let rasters_file = path.join(global.h2 || "./histmap/2.data_cleaning/", "population_Stadester/stadester_rasters.js");
        if (fs.existsSync(rasters_file)) {
          try { require(rasters_file); } catch (e) {}
        }
      }
      if ((!global.population_Stadester_rasters || !global.population_Stadester_rasters.demoteSubThresholdUrbanComponents) && typeof require !== "undefined") {
        let sub5k_file = path.join(global.h2 || "./histmap/2.data_cleaning/", "population_Stadester/stadester_sub5k_reconcile.js");
        if (fs.existsSync(sub5k_file)) {
          try { require(sub5k_file); } catch (e) {}
        }
      }
      let demote_dummy_rur = new Float32Array(4320*2160);

      if (!fs.existsSync(this.output_rural_folder))
        fs.mkdirSync(this.output_rural_folder, { recursive: true });
      if (!fs.existsSync(this.output_rasters_scaled_to_global))
        fs.mkdirSync(this.output_rasters_scaled_to_global, { recursive: true });

      for (let y = 0; y < target_years.length; y++) {
        let yr = target_years[y];
        let popc_out_path = path.join(this.output_rasters_scaled_to_global, `popc_${yr}.png`);
        let rurc_out_path = path.join(this.output_rural_folder, `rurc_${yr}.png`);
        let popd_out_path = path.join(this.output_density_folder, `popd_${yr}.png`);
        if (!overwrite && GeoPNG.isValidOutputRaster(popc_out_path) && GeoPNG.isValidOutputRaster(rurc_out_path) && GeoPNG.isValidOutputRaster(popd_out_path)) continue;
        let land_area_raster = population_c14bazAAR_watersheds.loadHollingerLandAreaForYear(yr, options);
        let ws_idx = getWatershedIndexForYear(yr);
        let basin_pixels = ws_idx.basin_pixels;
        let wmobb_raster = ws_idx.wmobb_raster;
        let wmo_seam_dist = ws_idx.wmo_seam_dist;
        let wmo_seam_pixels = ws_idx.wmo_seam_pixels;
        let urbc_out_path = path.join(this.output_urban_folder, `urbc_${yr}.png`);
        let wls_path = path.join(this.intermediate_wls_folder, `c14_wls_weights_${yr}.png`);

        let sub_urb_data = (global.population_Stadester_rasters && global.population_Stadester_rasters.getSubUrbanSettlementsData) ?
          global.population_Stadester_rasters.getSubUrbanSettlementsData(yr, options) :
          new Float32Array(total_pixels);
        let urban_raster = (fs.existsSync(urbc_out_path)) ?
          GeoPNG.loadNumberRasterImage(urbc_out_path, { format: "float32" }) : null;
        let wls_raster = (fs.existsSync(wls_path)) ?
          GeoPNG.loadNumberRasterImage(wls_path, { format: "float32" }) : null;

        let rurc_data = new Float32Array(total_pixels);
        let popc_data = new Float32Array(total_pixels);
        let basin_factors = {};
        let basin_targets = {};

        let all_basins = Object.keys(basin_pixels);
        for (let i = 0; i < all_basins.length; i++) {
          let b = all_basins[i];
          let pixels = basin_pixels[b];
          let basin_sub_urb = 0;
          for (let k = 0; k < pixels.length; k++)
            basin_sub_urb += sub_urb_data[pixels[k]];

          let target_rural = Math.max(basin_sub_urb, watershed_rurals[yr][b] || 0);
          basin_targets[b] = target_rural;
          if (target_rural <= 0) continue;

          //Uniform additive-divide reconciliation prevents hard subtraction cavities around sub-urban settlements
          let wls_sum = 0;
          if (wls_raster) {
            for (let k = 0; k < pixels.length; k++) {
              let p_idx = pixels[k];
              let settled_p = ((urban_raster) ? urban_raster.data[p_idx] : 0) + sub_urb_data[p_idx];
              let w_val = wls_raster.data[p_idx];

              if (w_val <= 0 && settled_p > 0)
                w_val = Math.max(1e-4, settled_p*0.05);
              wls_sum += w_val;
            }
          }

          if (wls_sum > 0) {
            let basin_raw = wls_sum + basin_sub_urb;
            let scale_add_div = (basin_raw > 0) ? (target_rural/basin_raw) : 1.0;

            basin_factors[b] = scale_add_div;
            for (let k = 0; k < pixels.length; k++) {
              let p_idx = pixels[k];
              let settled_p = ((urban_raster) ? urban_raster.data[p_idx] : 0) + sub_urb_data[p_idx];
              let w_val = wls_raster.data[p_idx];

              if (w_val <= 0 && settled_p > 0)
                w_val = Math.max(1e-4, settled_p*0.05);
              rurc_data[p_idx] = (sub_urb_data[p_idx] + w_val)*scale_add_div;
            }
          } else {
            //Fallback to habitable land area if basin has zero WLS weight
            let area_sum = 0;
            for (let k = 0; k < pixels.length; k++) {
              let p_idx = pixels[k];
              let p_area = Math.max(0, land_area_raster.data[p_idx] || 0);
              let settled_p = ((urban_raster) ? urban_raster.data[p_idx] : 0) + sub_urb_data[p_idx];

              if (p_area <= 0 && settled_p > 0) p_area = 1;
              area_sum += p_area;
            }

            if (area_sum > 0) {
              let basin_raw = area_sum + basin_sub_urb;
              let scale_add_div = (basin_raw > 0) ? (target_rural/basin_raw) : 1.0;

              for (let k = 0; k < pixels.length; k++) {
                let p_idx = pixels[k];
                let p_area = Math.max(0, land_area_raster.data[p_idx] || 0);
                let settled_p = ((urban_raster) ? urban_raster.data[p_idx] : 0) + sub_urb_data[p_idx];
                if (p_area <= 0 && settled_p > 0) p_area = 1;
                rurc_data[p_idx] = (sub_urb_data[p_idx] + p_area)*scale_add_div;
              }
            } else {
              for (let k = 0; k < pixels.length; k++) {
                let p_idx = pixels[k];
                rurc_data[p_idx] = sub_urb_data[p_idx];
              }
            }
          }
        }

        //Smooth watershed scaling factors across WMO watershed boundaries so basin seams do not form step-edges
        if (wls_raster) {
          let touched_basins = new Set();

          for (let i = 0; i < wmo_seam_pixels.length; i++) {
            let p_idx = wmo_seam_pixels[i];
            let w_val = wls_raster.data[p_idx];
            if (w_val <= 0) continue;
            let b0 = wmobb_raster.data[p_idx];
            let f0 = basin_factors[b0];
            if (!f0 || f0 <= 0) continue;
            let d = wmo_seam_dist[p_idx];
            let r = Math.floor(p_idx/4320);
            let c = p_idx % 4320;
            let log_sum = 0;
            let w_sum = 0;
            for (let dy = -3; dy <= 3; dy++) {
              let ry = r + dy;
              if (ry < 0 || ry >= 2160) continue;
              for (let dx = -3; dx <= 3; dx++) {
                let cx = c + dx;
                if (cx < 0 || cx >= 4320) continue;
                let np = ry*4320 + cx;
                let nb = wmobb_raster.data[np];
                let nf = basin_factors[nb];
                if (nf > 0) {
                  let kw = Math.exp(-(dx*dx + dy*dy)/6.0);
                  log_sum += kw*Math.log(nf);
                  w_sum += kw;
                }
              }
            }
            if (w_sum > 0) {
              let alpha_s = 0.70*(1 - (d - 1)/4.0);
              let f_smooth = Math.exp((1 - alpha_s)*Math.log(f0) + alpha_s*(log_sum/w_sum));
              rurc_data[p_idx] = (sub_urb_data[p_idx] + w_val)*f_smooth;
              touched_basins.add(b0);
            }
          }
          //Renormalise every smoothed watershed basin multiplicatively back to exact target_rural
          touched_basins.forEach(function (arg0_b) {
            let tgt = basin_targets[arg0_b] || 0;
            let pixels = basin_pixels[arg0_b];
            if (!(tgt > 0) || !pixels || pixels.length === 0) return;
            let cur_s = 0;
            for (let k = 0; k < pixels.length; k++)
              cur_s += rurc_data[pixels[k]];
            if (cur_s > 0) {
              let sc = tgt/cur_s;
              for (let k = 0; k < pixels.length; k++)
                rurc_data[pixels[k]] *= sc;
            }
          });
        }

        //Combine Urban + Rural into Total popc (guaranteeing 0 population on submerged/glaciated/mega-lake Hollinger cells)
        for (let p = 0; p < total_pixels; p++) {
          let u_val = (urban_raster) ? urban_raster.data[p] : 0;
          if (land_area_raster.data[p] <= 0 && u_val <= 0 && sub_urb_data[p] <= 0) {
            rurc_data[p] = 0;
            popc_data[p] = 0;
            continue;
          }
          if (rurc_data[p] < sub_urb_data[p])
            rurc_data[p] = sub_urb_data[p];
          let r_val = rurc_data[p];
          popc_data[p] = u_val + r_val;
        }

        //Save rurc and popc rasters in Big-endian float32 GeoPNG
        GeoPNG.saveNumberRasterImage({ file_path: rurc_out_path, format: "float32", function: function (idx) { return rurc_data[idx]; }, height: 2160, width: 4320 });
        GeoPNG.saveNumberRasterImage({ file_path: popc_out_path, format: "float32", function: function (idx) { return popc_data[idx]; }, height: 2160, width: 4320 });

        //Compute and save density raster
        if (!fs.existsSync(this.output_density_folder)) fs.mkdirSync(this.output_density_folder, { recursive: true });
        let popd_data = new Float32Array(total_pixels);
        let dy_km = (Math.PI/180)*(1/12)*6371.0088;
        for (let p = 0; p < total_pixels; p++) {
          let a_val = land_area_raster.data[p] || 0;
          let dens_la = a_val;
          if (dens_la <= 0 && popc_data[p] > 0) {
            let lat_rad = (90 - (Math.floor(p/4320) + 0.5)*(180/2160))*(Math.PI/180);
            dens_la = Math.max(1.0, dy_km*dy_km*Math.cos(lat_rad));
          }
          popd_data[p] = (dens_la > 0) ? (popc_data[p]/dens_la) : 0;
        }
        GeoPNG.saveNumberRasterImage({ file_path: popd_out_path, format: "float32", function: function (idx) { return popd_data[idx]; }, height: 2160, width: 4320 });

        let total_world_pop = 0;
        for (let p = 0; p < total_pixels; p++) total_world_pop += popc_data[p];
        if (yr % 500 === 0 || yr === 0)
          console.log(`- Year ${yr}: Total Population = ${Math.round(total_world_pop).toLocaleString()} (saved ${popc_out_path})`);

        //Free memory
        wls_raster = null;
        urban_raster = null;
        rurc_data = null;
        popc_data = null;
        popd_data = null;
        await new Promise((resolve) => setImmediate(resolve));
        if (typeof global.gc === "function") global.gc();
      }
    }


    /**
     * Validates output raster series for mass conservation and non-negativity.
     * @param {Object} [arg0_options]
     *
     * @returns {Object} Validation metrics report.
     */
    static G_validateOutputs (arg0_options) {
      //Convert from parameters
      let options = (arg0_options) ? arg0_options : {};

      //Declare local instance variables
      let target_years = (typeof landuse_HYDE !== "undefined" && typeof landuse_HYDE.getOverlappingYears === "function") ?
        landuse_HYDE.getOverlappingYears({ min: -10000, max: 0 }, options) :
        ((options.years) ? options.years.filter((y) => y >= -10000 && y <= 0).sort((a, b) => a - b) : this.target_years);
      if (target_years.length === 0) return { years: {} };
      let validation_report = { years: {} };

      console.log("- Validating output rasters ...");
      for (let y = 0; y < target_years.length; y++) {
        let yr = target_years[y];
        let pop_path = path.join(this.output_rasters_scaled_to_global, `popc_${yr}.png`);
        let rur_path = path.join(this.output_rural_folder, `rurc_${yr}.png`);
        let urb_path = path.join(this.output_urban_folder, `urbc_${yr}.png`);

        let pop_sum = GeoPNG.getImageSum(pop_path, { format: "float32" });
        let rur_sum = GeoPNG.getImageSum(rur_path, { format: "float32" });
        let urb_sum = GeoPNG.getImageSum(urb_path, { format: "float32" });

        let diff = Math.abs(pop_sum - (rur_sum + urb_sum));
        validation_report.years[yr] = { difference: diff, pop_total: Math.round(pop_sum), rural_total: Math.round(rur_sum), urban_total: Math.round(urb_sum) };
        if (yr % 1000 === 0 || yr === 0 || diff > 0.01)
          console.log(`  [Year ${yr}] Pop: ${Math.round(pop_sum).toLocaleString()} | Rural: ${Math.round(rur_sum).toLocaleString()} | Urban: ${Math.round(urb_sum).toLocaleString()} (Δ: ${diff.toFixed(4)})`);
      }

      fs.writeFileSync(path.join(this.config_folder, "validation_report.json"), JSON.stringify(validation_report, null, 2));

      //Return statement
      return validation_report;
    }


    /**
     * Generates conical and equirectangular radiocarbon distribution maps over Russia (excl. Kaliningrad)
     * for 1 AD–1500 AD using the Spectral colourscheme and translucent graticules.
     * @param {Object} [arg0_options]
     *
     * @returns {Promise<Object>} Summary of calibrated Russian determinations and output image paths.
     */
    static async H_generateRussiaRadiocarbonMaps (arg0_options) {
      //Convert from parameters
      let options = (arg0_options) ? arg0_options : {};

      //Return statement
      return await population_c14bazAAR_maps.generateRussiaRadiocarbonMaps(options);
    }


    /**
     * Executes the complete end-to-end population_c14bazAAR pipeline.
     * @param {Object} [arg0_options]
     *
     * @returns {Promise<void>}
     */
    static async processRasters (arg0_options) {
      //Convert from parameters
      let options = (arg0_options) ? arg0_options : {};

      //Declare local instance variables
      let start_time = Date.now();

      console.log("=== Starting population_c14bazAAR Pipeline Execution ===");
      this.A_ingestC14Data(options);
      this.B_calibrateAndComputeSPDs(options);
      this.C_anchorAndBackcalculate(options);
      this.E_integrateStadesterUrban(options);
      await this.D_fitWLSDisaggregation(options);
      await this.F_generateDownscaledRasters(options);
      this.G_validateOutputs(options);
      if (global._c14_dyn_wmobb_lru) global._c14_dyn_wmobb_lru.clear();
      if (global._c14_hollinger_la_lru) global._c14_hollinger_la_lru.clear();

      console.log(`=== Pipeline completed successfully in ${((Date.now() - start_time)/1000).toFixed(1)}s ===`);
    }
  };
}
