//Initialise functions
{
  if (!global.NWM) global.NWM = {};
  
  /**
   * Master orchestrator for the Naissance World Model (NWM).
   * 
   * @class NWM
   */
  global.NWM = class {
    /**
     * Ensures `config.defines.NWM.years` is loaded from `common/defines/nwm_defines.json5`.
     * @alias NWM.loadDefines
     *
     * @returns {Object}
     */
    static loadDefines () {
      //Declare local instance variables
      let local_fs = global.fs || require("fs");
      let local_json5 = global.JSON5 || require("json5");
      let local_path = global.path || require("path");
      let nwm_path = "";

      if (!global.config) global.config = {};
      if (!config.defines) config.defines = {};
      if (config.defines.NWM && Array.isArray(config.defines.NWM.years))
        return config.defines.NWM;

      let candidate_paths = [];
      if (global.main_dir)
        candidate_paths.push(local_path.join(global.main_dir, "common", "defines", "nwm_defines.json5"));
      if (typeof __dirname !== "undefined")
        candidate_paths.push(local_path.resolve(__dirname, "../../../common/defines/nwm_defines.json5"));
      candidate_paths.push(local_path.join(process.cwd(), "common", "defines", "nwm_defines.json5"));

      for (let i = 0; i < candidate_paths.length; i++)
        if (local_fs.existsSync(candidate_paths[i])) {
          nwm_path = candidate_paths[i];
          break;
        }

      if (nwm_path) {
        try {
          let parsed = local_json5.parse(local_fs.readFileSync(nwm_path, "utf8"));
          if (parsed && Array.isArray(parsed.years))
            config.defines.NWM = parsed;
        } catch (e) {
          console.error("[NWM] Failed to parse common/defines/nwm_defines.json5:", e);
        }
      }

      //Return statement
      return config.defines.NWM || { years: [] };
    }

    /**
     * Returns the sorted modelled timestep years from `config.defines.NWM.years`.
     * @alias NWM.getYears
     *
     * @returns {Array<number>}
     */
    static getYears () {
      //Declare local instance variables
      let nwm_defines = this.loadDefines();

      //Return statement
      return (Array.isArray(nwm_defines.years)) ? nwm_defines.years.slice().sort((a, b) => a - b) : [];
    }

    /**
     * Resolves the ascending, deduplicated intersection between canonical NWM years,
     * optional caller-supplied `options.years`, and a sub-model's empirical/structural domain.
     * @alias NWM.getOverlappingYears
     *
     * @param {Object|Array<number>|null} [arg0_domain]
     * @param {Object} [arg1_options]
     *
     * @returns {Array<number>}
     */
    static getOverlappingYears (arg0_domain, arg1_options) {
      //Convert from parameters
      let domain = arg0_domain;
      let options = (arg1_options) ? arg1_options : {};

      //Declare local instance variables
      let nwm_years = this.getYears();
      let nwm_set = new Set(nwm_years);
      let requested = Array.isArray(options.years) ?
        Array.from(new Set(options.years.map(Number).filter(Number.isFinite))).sort((a, b) => a - b) :
        nwm_years;
      if (Array.isArray(options.years) && options.allow_non_nwm_years !== true && nwm_set.size > 0)
        requested = requested.filter((y) => nwm_set.has(y));

      let result = requested;
      if (Array.isArray(domain)) {
        let dom_set = new Set(domain);
        result = requested.filter((y) => dom_set.has(y));
      } else if (domain && typeof domain === "object") {
        let min_y = (domain.min !== undefined) ? domain.min : -Infinity;
        let max_y = (domain.max !== undefined) ? domain.max : Infinity;
        result = requested.filter((y) => y >= min_y && y <= max_y);
      }

      if (Array.isArray(options.include_anchors) && (result.length > 0 || options.force_anchors === true)) {
        let merged = new Set(result);
        for (let i = 0; i < options.include_anchors.length; i++) {
          let ay = Number(options.include_anchors[i]);
          if (!Number.isFinite(ay)) continue;
          if (Array.isArray(domain) && !domain.includes(ay)) continue;
          if (domain && !Array.isArray(domain) && typeof domain === "object") {
            let min_y = (domain.min !== undefined) ? domain.min : -Infinity;
            let max_y = (domain.max !== undefined) ? domain.max : Infinity;
            if (ay < min_y || ay > max_y) continue;
          }
          merged.add(ay);
        }
        result = Array.from(merged).sort((a, b) => a - b);
      }

      //Return statement
      return result;
    }

    /**
     * Resolves the raster path for a year, preferring exact year on disk and falling back
     * to a bounded empirical year (e.g. 2025 for 2026+) when missing.
     * @alias NWM.resolveFallbackRasterPath
     *
     * @param {number|string} arg0_year
     * @param {Function} arg1_path_fn
     * @param {Object} [arg2_options]
     *
     * @returns {{ path: string, year: number, is_fallback: boolean }|null}
     */
    static resolveFallbackRasterPath (arg0_year, arg1_path_fn, arg2_options) {
      //Convert from parameters
      let year = arg0_year;
      let path_fn = arg1_path_fn;
      let options = (arg2_options) ? arg2_options : {};

      //Declare local instance variables
      let yr = parseInt(year);
      let fallback_year = (options.fallback_year !== undefined) ? options.fallback_year : 2026;
      let max_empirical_year = (options.max_empirical_year !== undefined) ? options.max_empirical_year : fallback_year;
      let min_year = (options.min_year !== undefined) ? options.min_year : -Infinity;
      let validate_fn = (typeof options.validate_fn === "function") ? options.validate_fn : ((p) => {
        try {
          return Boolean(p && fs.existsSync(p) && fs.statSync(p).size > 0);
        } catch (e) {
          return false;
        }
      });

      if (!Number.isFinite(yr) || yr < min_year || typeof path_fn !== "function")
        return null;

      let checkYear = (cand_yr) => {
        let res = path_fn(cand_yr);
        let arr = Array.isArray(res) ? res : [res];
        for (let i = 0; i < arr.length; i++)
          if (arr[i] && validate_fn(arr[i])) return arr[i];
        return null;
      };

      let exact = checkYear(yr);
      if (exact) return { is_fallback: false, path: exact, year: yr };

      if (yr > Math.min(fallback_year, max_empirical_year) || options.allow_past_fallback === true) {
        if (fallback_year >= min_year && fallback_year <= yr) {
          let fb = checkYear(fallback_year);
          if (fb) return { is_fallback: true, path: fb, year: fallback_year };
        }
        let upper = Math.min(yr - 1, max_empirical_year);
        let lower = Math.max(min_year, max_empirical_year - 35);
        for (let c = upper; c >= lower; c--) {
          let fb = checkYear(c);
          if (fb) return { is_fallback: true, path: fb, year: c };
        }
      }

      //Return statement
      return null;
    }

    /**
     * Configures GeoPNG compute limits, worker bootstrap globals, and relocated task handlers.
     * @alias NWM.configureGeoWorkers
     *
     * @param {Object} [arg0_options]
     *  @param {string} [arg0_options.ipc_telemetry_channel]
     *  @param {function} [arg0_options.on_progress]
     *  @param {string} [arg0_options.root_dir]
     */
    static configureGeoWorkers (arg0_options) {
      //Convert from parameters
      let options = (arg0_options) ? arg0_options : {};

      //Guard clause
      if (typeof global.GeoPNG === "undefined") return;

      //Declare local instance variables
      let local_path = global.path || require("path");
      let root_dir = options.root_dir || global.main_dir || ((typeof process !== "undefined" && process.cwd) ? process.cwd() : "");

      //Function body
      if (typeof GeoPNG.loadComputeLimits === "function") {
        GeoPNG.loadComputeLimits({
          config_path: local_path.join(root_dir, "common", "defines", "geopng_compute.json5")
        });
      }
      if (typeof GeoPNG.configureWorkers === "function") {
        GeoPNG.configureWorkers({
          bootstrap_modules: [
            "common/.config_backend.js",
            "histmap/2.data_cleaning/metadata_HYDE/metadata_HYDE.js",
            "histmap/2.data_cleaning/landuse_Hollinger/landuse_Hollinger.js",
            "histmap/2.data_cleaning/landuse_HYDE/landuse_HYDE.js",
            "histmap/2.data_cleaning/population_Global/population_Global.js",
            "histmap/2.data_cleaning/population_Stadester/config/stadester_config.js",
            "histmap/2.data_cleaning/population_Stadester/StadesterPartitionIO.js",
            "histmap/2.data_cleaning/population_Stadester/ViscountGazetteerLoader.js",
            "histmap/2.data_cleaning/population_Stadester/stadester_density.js",
            "histmap/2.data_cleaning/population_Stadester/stadester_rasters.js",
            "histmap/2.data_cleaning/population_Stadester/stadester_rasters_reconcile.js",
            "histmap/2.data_cleaning/population_Stadester/stadester_uud.js",
            "histmap/2.data_cleaning/population_Stadester/stadester_uud_fixes.js",
            "histmap/2.data_cleaning/population_Stadester/stadester_ghs_pop.js",
            "histmap/2.data_cleaning/admin_modern/admin_modern.js",
            "histmap/2.data_cleaning/professions_Bairoch/professions_Bairoch.js",
            "histmap/3.data_transform/professions/professions.js"
          ],
          globals: {
            h1: local_path.join(root_dir, "histmap/1.data_raw/"),
            h2: local_path.join(root_dir, "histmap/2.data_cleaning/"),
            h3: local_path.join(root_dir, "histmap/3.data_transform/"),
            h4: local_path.join(root_dir, "histmap/4.data_exports/"),
            h5: local_path.join(root_dir, "histmap/5.data_visualisation/")
          },
          ipc_telemetry_channel: options.ipc_telemetry_channel,
          on_progress: options.on_progress,
          root_dir: root_dir,
          task_modules: [
            "histmap/2.data_cleaning/population_Stadester/tasks_stadester.js",
            "histmap/3.data_transform/age_sex/age_sex_graduation.js",
            "histmap/3.data_transform/age_sex/tasks_age_sex_smoothing.js",
            "histmap/3.data_transform/age_sex/tasks_age_sex_hmd.js",
            "histmap/3.data_transform/age_sex_counterfactuals/age_sex_GAM/age_sex_GAM_predictor.js",
            "histmap/3.data_transform/professions/tasks_professions.js",
            "histmap/3.data_transform/wealth_income/tasks_wealth_income_WID.js"
          ]
        });
      }
    }

    /**
     * Loads all required pipeline dependency classes if not already present in the global scope.
     * @alias NWM.loadDependencies
     * 
     * @param {Object} [arg0_options]
     */
    static loadDependencies (arg0_options) {
      //Convert from parameters
      let options = (arg0_options) ? arg0_options : {};
      
      //Declare local instance variables
      this.loadDefines();
      this.configureGeoWorkers(options);
      let dep_keys;
      let dep_map = {
        admin_modern: (global.h2) ? path.join(h2, "admin_modern", "admin_modern.js") : "",
        metadata_HYDE: (global.h2) ? path.join(h2, "metadata_HYDE", "metadata_HYDE.js") : "",
        landuse_Hollinger: (global.h2) ? path.join(h2, "landuse_Hollinger", "landuse_Hollinger.js") : "",
        landuse_HYDE: (global.h2) ? path.join(h2, "landuse_HYDE", "landuse_HYDE.js") : "",
        population_Global: (global.h2) ? path.join(h2, "population_Global", "population_Global.js") : "",
        population_GHSL: (global.h2) ? path.join(h2, "population_GHSL", "population_GHSL.js") : "",
        population_KK10LUH2: (global.h2) ? path.join(h2, "population_KK10LUH2", "population_KK10LUH2.js") : "",
        population_Substrata_russia: (global.h3) ? path.join(h3, "population_Substrata.russia", "population_Substrata_russia.js") : "",
        ViscountSubstrataPipeline: (global.h3) ? path.join(h3, "population_Substrata.viscount", "ViscountSubstrataPipeline.js") : "",
        population_Substrata_outlier_removal: (global.h3) ? path.join(h3, "population_Substrata.outlier_removal", "population_Substrata_outlier_removal.js") : "",
        population_Stadester: (global.h2) ? path.join(h2, "population_Stadester", "population_Stadester.js") : "",
        population_c14bazAAR: (global.h2) ? path.join(h2, "population_c14bazAAR", "population_c14bazAAR.js") : "",
        population_Velkscala: (global.h2) ? path.join(h2, "population_Velkscala", "population_Velkscala.js") : "",
        GDP_PPP_SEDAC: (global.h2) ? path.join(h2, "GDP_PPP_SEDAC", "GDP_PPP_SEDAC.js") : "",
        GDP_nominal_SEDAC: (global.h2) ? path.join(h2, "GDP_nominal_SEDAC", "GDP_nominal_SEDAC.js") : "",
        GDP_PPP_OLS: (global.h2) ? path.join(h2, "GDP_PPP_OLS", "GDP_PPP_OLS.js") : "",
        GDP_PPP: (global.h3) ? path.join(h3, "GDP_PPP", "GDP_PPP.js") : "",
        GDP_nominal_OLS: (global.h2) ? path.join(h2, "GDP_nominal_OLS", "GDP_nominal_OLS.js") : "",
        GDP_nominal: (global.h2) ? path.join(h2, "GDP_nominal", "GDP_nominal.js") : "",
        GDP_Eoscala: (global.h3) ? path.join(h3, "GDP_Eoscala", "GDP_Eoscala.js") : "",
        GDP_PPP_pc: (global.h3) ? path.join(h3, "GDP_PPP_pc", "GDP_PPP_pc.js") : "",
        GDP_pc: (global.h3) ? path.join(h3, "GDP_pc", "GDP_pc.js") : "",
        population_Stadester_transform: (global.h3) ? path.join(h3, "population_Stadester.transform", "population_Stadester_transform.js") : "",
        population_Velkscala_transform: (global.h3) ? path.join(h3, "population_Stadester.transform", "population_Stadester_transform.js") : "",
        GDP_Eoscala_transform: (global.h3) ? path.join(h3, "GDP_Eoscala.transform", "GDP_Eoscala_transform.js") : "",
        gini_SubNGini: (global.h2) ? path.join(h2, "gini_SubNGini", "gini_SubNGini.js") : "",
        gini_OLS: (global.h2) ? path.join(h2, "gini_OLS", "gini_OLS.js") : "",
        gini_Eoscala: (global.h2) ? path.join(h2, "gini_Eoscala", "gini_Eoscala.js") : "",
        wealth_income_WID: (global.h2) ? path.join(h2, "wealth_income_WID", "wealth_income_WID.js") : "",
        wealth_income_OLS: (global.h2) ? path.join(h2, "wealth_income_OLS", "wealth_income_OLS.js") : "",
        wealth_income: (global.h3) ? path.join(h3, "wealth_income", "wealth_income.js") : "",
        age_sex_WorldPop: (global.h2) ? path.join(h2, "age_sex_WorldPop", "age_sex_WorldPop.js") : "",
        age_sex_UNWPP: (global.h2) ? path.join(h2, "age_sex_UNWPP", "age_sex_UNWPP.js") : "",
        age_sex_HMD: (global.h2) ? path.join(h2, "age_sex_HMD", "age_sex_HMD.js") : "",
        age_sex: (global.h3) ? path.join(h3, "age_sex", "age_sex.js") : "",
        age_sex_GAM: (global.h3) ? path.join(h3, "age_sex_counterfactuals", "age_sex_GAM", "age_sex_GAM.js") : "",
        births_deaths_Kummu: (global.h2) ? path.join(h2, "births_deaths_Kummu", "births_deaths_Kummu.js") : "",
        births_deaths_UNWPP: (global.h2) ? path.join(h2, "births_deaths_UNWPP", "births_deaths_UNWPP.js") : "",
        births_deaths_HMD: (global.h2) ? path.join(h2, "births_deaths_HMD", "births_deaths_HMD.js") : "",
        migration_OLS: (global.h2) ? path.join(h2, "migration_OLS", "migration_OLS.js") : "",
        births_deaths_OLS: (global.h2) ? path.join(h2, "births_deaths_OLS", "births_deaths_OLS.js") : "",
        LFPR_ILO: (global.h2) ? path.join(h2, "LFPR_ILO", "LFPR_ILO.js") : "",
        LFPR_Olivetti: (global.h2) ? path.join(h2, "LFPR_Olivetti", "LFPR_Olivetti.js") : "",
        LFPR_OLS: (global.h2) ? path.join(h2, "LFPR_OLS", "LFPR_OLS.js") : "",
        professions_ILO: (global.h2) ? path.join(h2, "professions_ILO", "professions_ILO.js") : "",
        professions_Olivetti: (global.h2) ? path.join(h2, "professions_Olivetti", "professions_Olivetti.js") : "",
        professions_Bairoch: (global.h2) ? path.join(h2, "professions_Bairoch", "professions_Bairoch.js") : "",
        professions: (global.h3) ? path.join(h3, "professions", "professions.js") : ""
      };
      
      //Function body
      dep_keys = Object.keys(dep_map);
      for (let i = 0; i < dep_keys.length; i++) {
        let key = dep_keys[i];
        if (!global[key] && typeof require !== "undefined" && dep_map[key]) {
          try {
            if (fs.existsSync(dep_map[key])) require(path.resolve(dep_map[key]));
          } catch (e) {
            console.warn(`[NWM] Failed to auto-load dependency ${key}:`, e);
          }
        }
      }
    }
    
    /**
     * Step A: Processes HYDE land use rasters, KK10LUH2 fallback calibration, and Velkscala Substrata population outlier removal.
     * @alias NWM.A_processSubstrata
     * 
     * @param {Object} [arg0_options]
     *  @param {Object} [arg0_options.hyde] - Options passed to landuse_HYDE.processRasters
     *  @param {Object} [arg0_options.kk10luh2] - Options passed to population_KK10LUH2.processRasters
     *  @param {Object} [arg0_options.substrata] - Options passed to population_Substrata_outlier_removal.processRasters
     */
    static async A_processSubstrata (arg0_options) {
      //Convert from parameters
      let options = (arg0_options) ? arg0_options : {};
      
      //Declare local instance variables
      let overwrite = (options.overwrite !== undefined) ? options.overwrite : true;
      let skip_primary = (options.skip_primary || options.skip_raw || options.skip_primary_data || options.skip_raw_data || options.skip_databases);
      
      let concurrency = options.concurrency || options.concurrecy;
      let mcevedy_opt = (typeof options.use_mcevedy_jones === "boolean") ? { use_mcevedy_jones: options.use_mcevedy_jones } : {};
      let years_opt = (Array.isArray(options.years)) ? { years: options.years } : {};
      let hyde_options = { ...(concurrency ? { concurrency } : {}), ...mcevedy_opt, ...years_opt, exclude: ["A"], overwrite: overwrite, ...(options.hyde || {}) };
      let kk10luh2_options = { ...(concurrency ? { concurrency } : {}), ...mcevedy_opt, ...years_opt, overwrite: overwrite, ...(options.kk10luh2 || {}) };
      let substrata_options = { ...(concurrency ? { concurrency } : {}), ...mcevedy_opt, ...years_opt, overwrite: overwrite, ...(options.substrata || {}) };
      
      //Function body
      global._cached_stadester_viscount_masks = null;
      global._cached_stadester_viscount_owner_z_grid = null;
      global._cached_stadester_areal_mask_map = null;
      global._cached_stadester_areal_mask_year = null;
      global._cached_stadester_compact_mask = null;
      global._cached_stadester_compact_by_sig = null;
      if (global.ViscountSubadminScaler && typeof global.ViscountSubadminScaler.clearCaches === "function")
        global.ViscountSubadminScaler.clearCaches();
      console.log(`[NWM] === Step A: Processing Substrata & HYDE Land Use ===`);
      if (skip_primary) {
        console.log(`[NWM] Step A: Skipping primary land use database (landuse_HYDE).`);
      } else {
        if (global.landuse_HYDE) await landuse_HYDE.processRasters(hyde_options);
        if (global.population_GHSL && typeof population_GHSL.E_adjustModernSubstrata === "function") {
          let ghsl_2026_path = path.join(population_GHSL.cleaned_rasters_folder, "GHS_POP_2026.png");
          if (options.run_ghsl === true || !fs.existsSync(ghsl_2026_path)) {
            console.log(`[NWM] Step A: Adjusting modern GHSL 2020-2026 rasters...`);
            await population_GHSL.E_adjustModernSubstrata({
              ...(concurrency ? { concurrency } : {}),
              overwrite: overwrite,
              write_substrata: false
            });
          }
        }
      }
      if (global.population_KK10LUH2) {
        console.log(`[NWM] Step A: Calibrating KK10LUH2 fallback model ...`);
        await population_KK10LUH2.processRasters(kk10luh2_options);
      }
      if (overwrite && !options.skip_stadester && global.population_Stadester) {
        console.log(`[NWM] Step A: Refreshing Stadestér UUD & urban rasters prior to Substrata Russia calibration...`);
        await population_Stadester.processRasters({
          ...(concurrency ? { concurrency } : {}),
          ...years_opt,
          exclude: ["H", "I", "J"],
          overwrite: overwrite,
          ...(options.stadester || {})
        });
        options._stadester_uud_refreshed = true;
      }
      if (global.population_Substrata_outlier_removal)
        await population_Substrata_outlier_removal.processRasters(substrata_options);
    }
    
    /**
     * Step B: Processes Demographics: Stadestér prior -> c14bazAAR antiquity downscaling -> Velkscala compositing.
     * @alias NWM.B_processDemographics
     * @alias NWM.B_processStadester
     * 
     * @param {Object} [arg0_options]
     *  @param {Object} [arg0_options.c14bazAAR] - Options passed to population_c14bazAAR.processRasters
     *  @param {boolean} [arg0_options.skip_c14=false] - If true, skips c14bazAAR processing
     *  @param {boolean} [arg0_options.skip_stadester=false] - If true, skips population_Stadester prior processing
     *  @param {boolean} [arg0_options.skip_velkscala=false] - If true, skips population_Velkscala compositing
     *  @param {Object} [arg0_options.stadester] - Options passed to population_Stadester.processRasters
     *  @param {Object} [arg0_options.velkscala] - Options passed to population_Velkscala.processRasters
     */
    static async B_processDemographics (arg0_options) {
      //Convert from parameters
      let options = (arg0_options) ? arg0_options : {};
      
      //Declare local instance variables
      let overwrite = (options.overwrite !== undefined) ? options.overwrite : true;

      let concurrency = options.concurrency || options.concurrecy;
      let mcevedy_opt = (typeof options.use_mcevedy_jones === "boolean") ? { use_mcevedy_jones: options.use_mcevedy_jones } : {};
      let years_opt = (Array.isArray(options.years)) ? { years: options.years } : {};
      let c14_options = { ...(concurrency ? { concurrency } : {}), ...mcevedy_opt, ...years_opt, overwrite: overwrite, ...(options.c14bazAAR || options.c14 || {}) };
      let stadester_options = {
        ...(concurrency ? { concurrency } : {}),
        ...years_opt,
        ...(options._stadester_uud_refreshed ? { exclude: ["A", "B", "C", "D", "E", "F", "G"] } : {}),
        overwrite: overwrite,
        ...(options.stadester || {})
      };
      let velkscala_options = { ...(concurrency ? { concurrency } : {}), ...years_opt, overwrite: overwrite, ...(options.velkscala || {}) };
      
      //Function body
      global._cached_stadester_viscount_masks = null;
      global._cached_stadester_viscount_owner_z_grid = null;
      global._cached_stadester_areal_mask_map = null;
      global._cached_stadester_areal_mask_year = null;
      global._cached_stadester_compact_mask = null;
      global._cached_stadester_compact_by_sig = null;
      if (global.ViscountSubadminScaler && typeof global.ViscountSubadminScaler.clearCaches === "function")
        global.ViscountSubadminScaler.clearCaches();
      console.log(`[NWM] === Step B: Processing Demographics (Stadestér -> c14bazAAR -> Velkscala) ===`);
      
      //1. Stadestér Prior
      if (!options.skip_stadester && global.population_Stadester) {
        console.log(`[NWM] Running population_Stadester (Priors & Post-1AD)...`);
        await population_Stadester.processRasters(stadester_options);
      }
      
      //2. c14bazAAR Antiquity 100-year increments
      if (!options.skip_c14 && global.population_c14bazAAR) {
        console.log(`[NWM] Running population_c14bazAAR (Antiquity 10000 BC - 1 AD in 100y increments)...`);
        await population_c14bazAAR.processRasters(c14_options);
      }
      
      //3. Velkscala Demographic Compositing
      if (!options.skip_velkscala && global.population_Velkscala) {
        console.log(`[NWM] Running population_Velkscala (Canonical Demographic Compositing)...`);
        await population_Velkscala.processRasters(velkscala_options);
      }
    }

    static async B_processStadester (arg0_options) {
      //Return statement
      return this.B_processDemographics(arg0_options);
    }
    
    /**
     * Step C: Processes Eoscala Historical GDP (PPP & Nominal) from SEDAC baselines, OLS spatial downscaling, and dasymetric reconciliation.
     * @alias NWM.C_processEoscalaGDP
     * 
     * @param {Object} [arg0_options]
     *  @param {Object} [arg0_options.gdp_nominal]
     *  @param {Object} [arg0_options.gdp_nominal_ols]
     *  @param {Object} [arg0_options.gdp_nominal_sedac]
     *  @param {Object} [arg0_options.gdp_ppp]
     *  @param {Object} [arg0_options.gdp_ppp_ols]
     *  @param {Object} [arg0_options.gdp_ppp_sedac]
     *  @param {boolean} [arg0_options.skip_primary=false]
     *  @param {boolean} [arg0_options.skip_training=false]
     *  @param {boolean} [arg0_options.use_existing_models=false]
     */
    static async C_processEoscalaGDP (arg0_options) {
      //Convert from parameters
      let options = (arg0_options) ? arg0_options : {};
      
      //Declare local instance variables
      let overwrite = (options.overwrite !== undefined) ? options.overwrite : true;
      let skip_primary = (options.skip_primary || options.skip_raw || options.skip_primary_data || options.skip_raw_data || options.skip_databases);
      let skip_training = (options.skip_training || options.use_existing_models || options.train === false);
      
      let concurrency = options.concurrency || options.concurrecy;
      let years_opt = (Array.isArray(options.years)) ? { years: options.years } : {};
      let gdp_nom_ols_options = { ...(concurrency ? { concurrency } : {}), ...years_opt, overwrite: overwrite, ...(options.gdp_nominal_ols || {}) };
      let gdp_nom_options = { ...(concurrency ? { concurrency } : {}), ...years_opt, overwrite: overwrite, ...(options.gdp_nominal || {}) };
      let gdp_nom_sedac_options = { ...(concurrency ? { concurrency } : {}), ...years_opt, overwrite: overwrite, ...(options.gdp_nominal_sedac || {}) };
      let gdp_ppp_ols_options = { ...(concurrency ? { concurrency } : {}), ...years_opt, overwrite: overwrite, ...(options.gdp_ppp_ols || {}) };
      let gdp_ppp_options = { ...(concurrency ? { concurrency } : {}), ...years_opt, overwrite: overwrite, ...(options.gdp_ppp || {}) };
      let gdp_ppp_sedac_options = { ...(concurrency ? { concurrency } : {}), ...years_opt, exclude: ["A"], overwrite: overwrite, ...(options.gdp_ppp_sedac || {}) };

      if (skip_training) {
        if (!gdp_ppp_sedac_options.exclude) gdp_ppp_sedac_options.exclude = [];
        if (!gdp_ppp_sedac_options.exclude.includes("B")) gdp_ppp_sedac_options.exclude.push("B");
        if (!gdp_ppp_sedac_options.exclude.includes("C")) gdp_ppp_sedac_options.exclude.push("C");
        gdp_ppp_sedac_options.skip_training = true;

        if (!gdp_nom_sedac_options.exclude) gdp_nom_sedac_options.exclude = [];
        if (!gdp_nom_sedac_options.exclude.includes("B")) gdp_nom_sedac_options.exclude.push("B");
        if (!gdp_nom_sedac_options.exclude.includes("C")) gdp_nom_sedac_options.exclude.push("C");
        gdp_nom_sedac_options.skip_training = true;

        console.log(`[NWM] Step C: Skipping GDP_PPP_SEDAC and GDP_nominal_SEDAC OLS training (using existing models).`);
      }
      
      //Function body
      console.log(`[NWM] === Step C: Processing Eoscala GDP Primary Baselines (SEDAC) ===`);
      if (skip_primary) {
        console.log(`[NWM] Step C: Skipping primary SEDAC baselines (GDP_PPP_SEDAC, GDP_nominal_SEDAC).`);
      } else {
        if (global.GDP_PPP_SEDAC) await GDP_PPP_SEDAC.processRasters(gdp_ppp_sedac_options);
        if (global.GDP_nominal_SEDAC) await GDP_nominal_SEDAC.processRasters(gdp_nom_sedac_options);
      }
    }
    
    /**
     * Step D: Downscales historical GDP and per capita GDP (PPP and Nominal) in parallel via unified GDP_Eoscala,
     * simultaneously producing both national-scaled total GDP and per-capita GDP rasters.
     * @alias NWM.D_processGDPPerCapita
     * 
     * @param {Object} [arg0_options]
     *  @param {Object} [arg0_options.gdp_pc]
     *  @param {Object} [arg0_options.gdp_ppp_pc]
     *  @param {boolean} [arg0_options.skip_training=false]
     *  @param {boolean} [arg0_options.use_existing_models=false]
     */
    static async D_processGDPPerCapita (arg0_options) {
      //Convert from parameters
      let options = (arg0_options) ? arg0_options : {};
      
      //Declare local instance variables
      let overwrite = (options.overwrite !== undefined) ? options.overwrite : true;
      let skip_training = (options.skip_training || options.use_existing_models || options.train === false);
      
      let concurrency = options.concurrency || options.concurrecy;
      let years_opt = (Array.isArray(options.years)) ? { years: options.years } : {};
      let gdp_pc_options = { ...(concurrency ? { concurrency } : {}), ...years_opt, overwrite: overwrite, ...(options.gdp_pc || {}) };
      let gdp_ppp_pc_options = { ...(concurrency ? { concurrency } : {}), ...years_opt, overwrite: overwrite, ...(options.gdp_ppp_pc || {}) };
      
      if (skip_training) {
        if (!gdp_pc_options.exclude) gdp_pc_options.exclude = [];
        if (!gdp_pc_options.exclude.includes("B")) gdp_pc_options.exclude.push("B");
        gdp_pc_options.skip_training = true;
        
        if (!gdp_ppp_pc_options.exclude) gdp_ppp_pc_options.exclude = [];
        if (!gdp_ppp_pc_options.exclude.includes("B")) gdp_ppp_pc_options.exclude.push("B");
        gdp_ppp_pc_options.skip_training = true;
        console.log(`[NWM] Step D: Skipping GDP_pc & GDP_PPP_pc regression training (using existing models).`);
      }
      
      //Function body
      let active_concurrency = concurrency || 8;
      if (active_concurrency > 8) {
        console.log(`[NWM] === Step D: Processing Per Capita GDP (Sequential High-Concurrency Mode: ${active_concurrency} workers) ===`);
        if (global.GDP_PPP_pc) await GDP_PPP_pc.processRasters(gdp_ppp_pc_options);
        if (global.GDP_pc) await GDP_pc.processRasters(gdp_pc_options);
      } else {
        console.log(`[NWM] === Step D: Processing Per Capita GDP (Parallelised) ===`);
        let gdp_pc_tasks = [];
        if (global.GDP_PPP_pc) gdp_pc_tasks.push(GDP_PPP_pc.processRasters(gdp_ppp_pc_options));
        if (global.GDP_pc) gdp_pc_tasks.push(GDP_pc.processRasters(gdp_pc_options));
        await Promise.all(gdp_pc_tasks);
      }
    }
    
    /**
     * Step E: Generates spatiotemporal delta rasters across population density, rural/urban totals, and GDP series.
     * @alias NWM.E_processCovariates
     * 
     * @param {Object} [arg0_options]
     *  @param {Object} [arg0_options.gdp_eoscala_transform]
     *  @param {Object} [arg0_options.population_stadester_transform]
     */
    static async E_processCovariates (arg0_options) {
      //Convert from parameters
      let options = (arg0_options) ? arg0_options : {};
      
      //Declare local instance variables
      let overwrite = (options.overwrite !== undefined) ? options.overwrite : true;
      
      let concurrency = options.concurrency || options.concurrecy;
      let years_opt = (Array.isArray(options.years)) ? { years: options.years } : {};
      let eoscala_transform_options = { ...(concurrency ? { concurrency } : {}), ...years_opt, overwrite: overwrite, ...(options.gdp_eoscala_transform || options.eoscala_transform || {}) };
      let stadester_transform_options = { ...(concurrency ? { concurrency } : {}), ...years_opt, overwrite: overwrite, ...(options.population_velkscala_transform || options.velkscala_transform || options.population_stadester_transform || options.stadester_transform || {}) };
      
      //Function body
      console.log(`[NWM] === Step E: Processing Covariate Delta Transforms ===`);
      if (global.population_Velkscala_transform)
        await population_Velkscala_transform.processRasters(stadester_transform_options);
      else if (global.population_Stadester_transform)
        await population_Stadester_transform.processRasters(stadester_transform_options);
      if (global.GDP_Eoscala_transform)
        await GDP_Eoscala_transform.processRasters(eoscala_transform_options);
    }
    
    /**
     * Step F: Trains spatial regression models and produces global historical Gini coefficient rasters.
     * @alias NWM.F_processGini
     * 
     * @param {Object} [arg0_options]
     *  @param {Object} [arg0_options.gini_eoscala]
     *  @param {Object} [arg0_options.gini_ols]
     *  @param {boolean} [arg0_options.skip_training=false]
     *  @param {boolean} [arg0_options.use_existing_models=false]
     */
    static async F_processGini (arg0_options) {
      //Convert from parameters
      let options = (arg0_options) ? arg0_options : {};
      
      //Declare local instance variables
      let overwrite = (options.overwrite !== undefined) ? options.overwrite : true;
      let skip_primary = (options.skip_primary || options.skip_raw || options.skip_primary_data || options.skip_raw_data || options.skip_databases);
      let skip_training = (options.skip_training || options.use_existing_models || options.train === false);
      
      let concurrency = options.concurrency || options.concurrecy;
      let years_opt = (Array.isArray(options.years)) ? { years: options.years } : {};
      let gini_eoscala_options = { ...(concurrency ? { concurrency } : {}), ...years_opt, overwrite: overwrite, ...(options.gini_eoscala || {}) };
      let gini_ols_options = { ...(concurrency ? { concurrency } : {}), ...years_opt, overwrite: overwrite, ...(options.gini_ols || {}) };
      let gini_subngini_options = { ...(concurrency ? { concurrency } : {}), ...years_opt, overwrite: overwrite, ...(options.gini_subngini || {}) };
      
      //Function body
      console.log(`[NWM] === Step F: Processing GINI Inequality ===`);
      if (!skip_primary && global.gini_SubNGini && (!fs.existsSync(gini_SubNGini.output_areal_raster) || !fs.existsSync(gini_SubNGini.output_areal_json) || options.force_subngini === true)) {
        await gini_SubNGini.processRasters(gini_subngini_options);
      }
      if (!skip_training) {
        if (global.gini_OLS) await gini_OLS.processRasters(gini_ols_options);
      } else {
        console.log(`[NWM] Step F: Skipping Gini OLS training (using existing models).`);
      }
      if (global.gini_Eoscala) await gini_Eoscala.processRasters(gini_eoscala_options);
    }
    
    /**
     * Step G: Ingests World Inequality Database (WID) masks, runs OLS learning, and outputs wealth/income distribution rasters.
     * @alias NWM.G_processWealthIncome
     * 
     * @param {Object} [arg0_options]
     *  @param {Object} [arg0_options.wealth_income]
     *  @param {Object} [arg0_options.wealth_income_ols]
     *  @param {Object} [arg0_options.wealth_income_wid]
     *  @param {boolean} [arg0_options.skip_primary=false]
     *  @param {boolean} [arg0_options.skip_training=false]
     *  @param {boolean} [arg0_options.use_existing_models=false]
     */
    static async G_processWealthIncome (arg0_options) {
      //Convert from parameters
      let options = (arg0_options) ? arg0_options : {};
      
      //Declare local instance variables
      let overwrite = (options.overwrite !== undefined) ? options.overwrite : true;
      let skip_primary = (options.skip_primary || options.skip_raw || options.skip_primary_data || options.skip_raw_data || options.skip_databases);
      let skip_training = (options.skip_training || options.use_existing_models || options.train === false);
      
      let concurrency = options.concurrency || options.concurrecy;
      let years_opt = (Array.isArray(options.years)) ? { years: options.years } : {};
      let wealth_income_ols_options = { ...(concurrency ? { concurrency } : {}), ...years_opt, overwrite: overwrite, ...(options.wealth_income_ols || {}) };
      let wealth_income_options = { ...(concurrency ? { concurrency } : {}), ...years_opt, overwrite: overwrite, ...(options.wealth_income || {}) };
      let wealth_income_wid_options = { ...(concurrency ? { concurrency } : {}), ...years_opt, overwrite: overwrite, ...(options.wealth_income_wid || {}) };
      
      //Function body
      console.log(`[NWM] === Step G: Processing Wealth & Income (WID) ===`);
      if (skip_primary) {
        console.log(`[NWM] Step G: Skipping primary database (wealth_income_WID).`);
      } else {
        if (global.wealth_income_WID) await wealth_income_WID.processRasters(wealth_income_wid_options);
      }
      if (skip_training) {
        wealth_income_ols_options.skip_training = true;
        console.log(`[NWM] Step G: Skipping wealth_income_OLS training (using existing models).`);
      }
      if (global.wealth_income_OLS) await wealth_income_OLS.processRasters(wealth_income_ols_options);
      if (global.wealth_income) await wealth_income.processRasters(wealth_income_options);
    }
    
    /**
     * Step H: Processes WorldPop, UNWPP, and HMD demographic baselines, running multinomial logit regression for population pyramids.
     * @alias NWM.H_processAgeSex
     * 
     * @param {Object} [arg0_options]
     *  @param {Object} [arg0_options.age_sex]
     *  @param {Object} [arg0_options.age_sex_hmd]
     *  @param {Object} [arg0_options.age_sex_unwpp]
     *  @param {Object} [arg0_options.age_sex_worldpop]
     *  @param {boolean} [arg0_options.skip_primary=false]
     *  @param {boolean} [arg0_options.skip_training=false]
     *  @param {boolean} [arg0_options.use_existing_models=false]
     */
    static async H_processAgeSex (arg0_options) {
      //Convert from parameters
      let options = (arg0_options) ? arg0_options : {};
      
      //Declare local instance variables
      let overwrite = (options.overwrite !== undefined) ? options.overwrite : true;
      let skip_primary = (options.skip_primary || options.skip_raw || options.skip_primary_data || options.skip_raw_data || options.skip_databases);
      let skip_training = (options.skip_training || options.use_existing_models || options.train === false);
      
      let concurrency = options.concurrency || options.concurrecy;
      let years_opt = (Array.isArray(options.years)) ? { years: options.years } : {};
      let age_sex_hmd_options = { ...(concurrency ? { concurrency } : {}), ...years_opt, overwrite: overwrite, ...(options.age_sex_hmd || {}) };
      let age_sex_options = {
        ...(concurrency ? { concurrency } : {}),
        ...years_opt,
        overwrite: overwrite,
        skip_primary: skip_primary,
        skip_training: skip_training,
        use_existing_models: options.use_existing_models,
        ...(options.age_sex || {})
      };
      let age_sex_unwpp_options = { ...(concurrency ? { concurrency } : {}), ...years_opt, overwrite: overwrite, ...(options.age_sex_unwpp || {}) };
      let age_sex_worldpop_options = { ...(concurrency ? { concurrency } : {}), ...years_opt, overwrite: overwrite, ...(options.age_sex_worldpop || {}) };
      
      if (skip_training || skip_primary) {
        if (!age_sex_options.exclude) age_sex_options.exclude = [];
        if (!age_sex_options.exclude.includes("A")) age_sex_options.exclude.push("A");
        if (skip_training) {
          if (!age_sex_options.exclude.includes("B")) age_sex_options.exclude.push("B");
          if (!age_sex_options.exclude.includes("C")) age_sex_options.exclude.push("C");
          age_sex_options.skip_training = true;
          console.log(`[NWM] Step H: Skipping Age-Sex Multinomial Logit training (using existing models).`);
        }
      }
      
      //Function body
      console.log(`[NWM] === Step H: Processing Velkscala Age-Sex Population Pyramids ===`);
      if (skip_primary) {
        console.log(`[NWM] Step H: Skipping primary demographic databases (WorldPop, UNWPP, HMD).`);
      } else {
        if (global.age_sex_WorldPop) await age_sex_WorldPop.processRasters(age_sex_worldpop_options);
        if (global.age_sex_UNWPP) await age_sex_UNWPP.processRasters(age_sex_unwpp_options);
        if (global.age_sex_HMD) await age_sex_HMD.processRasters(age_sex_hmd_options);
      }
      if (global.age_sex) await age_sex.processRasters(age_sex_options);
    }
    
    /**
     * Step I: Models and reconciles spatiotemporal crude birth and death rate rasters across historical eras.
     * @alias NWM.I_processBirthsDeaths
     * 
     * @param {Object} [arg0_options]
     *  @param {Object} [arg0_options.births_deaths_hmd]
     *  @param {Object} [arg0_options.births_deaths_kummu]
     *  @param {Object} [arg0_options.births_deaths_ols]
     *  @param {Object} [arg0_options.births_deaths_unwpp]
     *  @param {boolean} [arg0_options.skip_primary=false]
     *  @param {boolean} [arg0_options.skip_training=false]
     *  @param {boolean} [arg0_options.use_existing_models=false]
     */
    static async I_processBirthsDeaths (arg0_options) {
      //Convert from parameters
      let options = (arg0_options) ? arg0_options : {};
      
      //Declare local instance variables
      let overwrite = (options.overwrite !== undefined) ? options.overwrite : true;
      let skip_primary = (options.skip_primary || options.skip_raw || options.skip_primary_data || options.skip_raw_data || options.skip_databases);
      let skip_training = (options.skip_training || options.use_existing_models || options.train === false);
      
      let concurrency = options.concurrency || options.concurrecy;
      let years_opt = (Array.isArray(options.years)) ? { years: options.years } : {};
      let births_deaths_hmd_options = { ...(concurrency ? { concurrency } : {}), ...years_opt, overwrite: overwrite, ...(options.births_deaths_hmd || {}) };
      let births_deaths_kummu_options = { ...(concurrency ? { concurrency } : {}), ...years_opt, overwrite: overwrite, ...(options.births_deaths_kummu || {}) };
      let births_deaths_ols_options = { ...(concurrency ? { concurrency } : {}), ...years_opt, overwrite: overwrite, skip_training: skip_training, ...(options.births_deaths_ols || {}) };
      let migration_ols_options = { ...(concurrency ? { concurrency } : {}), ...years_opt, overwrite: overwrite, skip_training: skip_training, ...(options.migration_ols || {}) };
      let births_deaths_unwpp_options = { ...(concurrency ? { concurrency } : {}), ...years_opt, overwrite: overwrite, ...(options.births_deaths_unwpp || {}) };
      
      //Function body
      console.log(`[NWM] === Step I: Processing Crude Births & Deaths ===`);
      if (skip_primary) {
        console.log(`[NWM] Step I: Skipping primary demographic databases (Kummu, UNWPP, HMD).`);
      } else {
        if (global.births_deaths_Kummu) await births_deaths_Kummu.processRasters(births_deaths_kummu_options);
        if (global.births_deaths_UNWPP) await births_deaths_UNWPP.processRasters(births_deaths_unwpp_options);
        if (global.births_deaths_HMD) await births_deaths_HMD.processRasters(births_deaths_hmd_options);
      }
      if (global.migration_OLS) await migration_OLS.processRasters(migration_ols_options);
      if (global.births_deaths_OLS) await births_deaths_OLS.processRasters(births_deaths_ols_options);
    }
    
    /**
     * Step J: Models labour force participation rates (LFPR) and sector employment breakdowns (agriculture, industry, services).
     * @alias NWM.J_processProfessions
     * 
     * @param {Object} [arg0_options]
     *  @param {Object} [arg0_options.lfpr_ilo]
     *  @param {Object} [arg0_options.lfpr_olivetti]
     *  @param {Object} [arg0_options.lfpr_ols]
     *  @param {Object} [arg0_options.professions]
     *  @param {Object} [arg0_options.professions_ilo]
     *  @param {Object} [arg0_options.professions_olivetti]
     *  @param {boolean} [arg0_options.skip_primary=false]
     *  @param {boolean} [arg0_options.skip_training=false]
     *  @param {boolean} [arg0_options.use_existing_models=false]
     */
    static async J_processProfessions (arg0_options) {
      //Convert from parameters
      let options = (arg0_options) ? arg0_options : {};
      
      //Declare local instance variables
      let overwrite = (options.overwrite !== undefined) ? options.overwrite : true;
      let skip_primary = (options.skip_primary || options.skip_raw || options.skip_primary_data || options.skip_raw_data || options.skip_databases);
      let skip_training = (options.skip_training || options.use_existing_models || options.train === false);
      
      let concurrency = options.concurrency || options.concurrecy;
      let years_opt = (Array.isArray(options.years)) ? { years: options.years } : {};
      let lfpr_ilo_options = { ...(concurrency ? { concurrency } : {}), ...years_opt, overwrite: overwrite, ...(options.lfpr_ilo || {}) };
      let lfpr_olivetti_options = { ...(concurrency ? { concurrency } : {}), ...years_opt, overwrite: overwrite, ...(options.lfpr_olivetti || {}) };
      let lfpr_ols_options = { ...(concurrency ? { concurrency } : {}), ...years_opt, overwrite: overwrite, skip_training: skip_training, ...(options.lfpr_ols || {}) };
      let professions_ilo_options = { ...(concurrency ? { concurrency } : {}), ...years_opt, overwrite: overwrite, ...(options.professions_ilo || {}) };
      let professions_olivetti_options = { ...(concurrency ? { concurrency } : {}), ...years_opt, overwrite: overwrite, ...(options.professions_olivetti || {}) };
      let professions_options = {
        ...(concurrency ? { concurrency } : {}),
        ...years_opt,
        overwrite: overwrite,
        skip_primary: skip_primary,
        skip_training: skip_training,
        use_existing_models: options.use_existing_models,
        ...(options.professions || {})
      };
      
      if (skip_training || skip_primary) {
        if (!professions_options.exclude) professions_options.exclude = [];
        if (!professions_options.exclude.includes("A")) professions_options.exclude.push("A");
        if (skip_training) {
          if (!professions_options.exclude.includes("B")) professions_options.exclude.push("B");
          if (!professions_options.exclude.includes("C")) professions_options.exclude.push("C");
          professions_options.skip_training = true;
          console.log(`[NWM] Step J: Skipping Professions Multinomial Logit training (using existing models).`);
        }
      }
      
      //Function body
      console.log(`[NWM] === Step J: Processing Labour Force & Professions ===`);
      if (skip_primary) {
        console.log(`[NWM] Step J: Skipping primary labour databases (ILO, Olivetti).`);
      } else {
        if (global.LFPR_ILO) await LFPR_ILO.processRasters(lfpr_ilo_options);
        if (global.LFPR_Olivetti) await LFPR_Olivetti.processRasters(lfpr_olivetti_options);
      }
      if (global.LFPR_OLS) await LFPR_OLS.processRasters(lfpr_ols_options);
      
      if (skip_primary) {
        //Skipped primary professions ingests
      } else {
        if (global.professions_ILO) await professions_ILO.processRasters(professions_ilo_options);
        if (global.professions_Olivetti) await professions_Olivetti.processRasters(professions_olivetti_options);
      }
      if (global.professions) await professions.processRasters(professions_options);
    }
    
    /**
     * Performs a fast read-only preflight audit of NWM configuration, Hollinger masks,
     * compute defines, and 2026 empirical data inputs without mutating any files.
     * @alias NWM.preflightCheck
     *
     * @param {Object} [arg0_options]
     *  @param {string} [arg0_options.root_dir]
     *
     * @returns {{ errors: Array<string>, ok: boolean, summary: Object, warnings: Array<string> }}
     */
    static preflightCheck (arg0_options) {
      //Convert from parameters
      let options = (arg0_options) ? arg0_options : {};

      //Declare local instance variables
      let local_fs = global.fs || require("fs");
      let local_json5 = global.JSON5 || require("json5");
      let local_path = global.path || require("path");
      let errors = [];
      let root_dir = options.root_dir || global.main_dir || ((typeof process !== "undefined" && process.cwd) ? process.cwd() : ".");
      let warnings = [];

      this.loadDefines();
      let years = this.getYears();
      if (years.length !== 219 || years[0] !== -10000 || years[years.length - 1] !== 2026)
        errors.push(`nwm_defines.json5 expected 219 years [-10000..2026]; got ${years.length} [${years[0]}..${years[years.length - 1]}].`);

      let compute_path = local_path.join(root_dir, "common", "defines", "geopng_compute.json5");
      let compute_cfg = null;
      if (!local_fs.existsSync(compute_path)) {
        errors.push(`Missing geopng_compute.json5 at ${compute_path}.`);
      } else {
        try {
          compute_cfg = local_json5.parse(local_fs.readFileSync(compute_path, "utf8"));
        } catch (e) {
          errors.push(`Failed to parse geopng_compute.json5: ${e.message}`);
        }
      }

      let hollinger_root = (typeof global.landuse_Hollinger !== "undefined" && typeof landuse_Hollinger.getRawRoot === "function") ?
        landuse_Hollinger.getRawRoot() : local_path.join(root_dir, "histmap", "1.data_raw", "landuse_Hollinger");
      let hollinger_landarea_anchors = [-10000, 2026];
      let missing_hollinger = [];
      for (let i = 0; i < hollinger_landarea_anchors.length; i++) {
        let la_path = local_path.join(hollinger_root, "landarea", "3.rasters", `land_area_${hollinger_landarea_anchors[i]}.png`);
        if (!local_fs.existsSync(la_path)) missing_hollinger.push(la_path);
      }
      let hollinger_lu_indicators = [
        "conv_rangeland", "cropland", "grazing", "ir_norice", "ir_rice", "pasture", "rangeland",
        "rf_norice", "rf_rice", "shifting", "tot_irri", "tot_rainfed", "tot_rice", "uopp"
      ];
      for (let i = 0; i < hollinger_lu_indicators.length; i++) {
        let ind = hollinger_lu_indicators[i];
        let prefix = (ind === "uopp") ? "uopp_" : ind;
        let p_2026 = local_path.join(hollinger_root, "landuse", "3.rasters", ind, `${prefix}2026AD.png`);
        if (!local_fs.existsSync(p_2026)) missing_hollinger.push(p_2026);
      }
      if (missing_hollinger.length > 0)
        errors.push(`Missing ${missing_hollinger.length} Hollinger anchor raster(s), e.g. ${missing_hollinger[0]}.`);

      let empirical_checks = [
        { key: "population_Global_2026", path: local_path.join(root_dir, "histmap", "1.data_raw", "population_Global", "global_population_estimates.json5") },
        { key: "GDP_PPP_national_2026", path: local_path.join(root_dir, "histmap", "1.data_raw", "GDP_PPP", "gdp_ppp_national_eoscala_1.4.csv") },
        { key: "GDP_nominal_national_2026", path: local_path.join(root_dir, "histmap", "1.data_raw", "GDP_nominal", "gdp_national_eoscala_1.4.csv") },
        { key: "age_sex_UNWPP", path: local_path.join(root_dir, "histmap", "1.data_raw", "age_sex_UNWPP", "female_age_cohorts.csv") },
        { key: "births_deaths_UNWPP", path: local_path.join(root_dir, "histmap", "1.data_raw", "births_deaths_UNWPP", "fertility_by_maternal_age.csv") },
        { key: "LFPR_ILO", path: local_path.join(root_dir, "histmap", "1.data_raw", "LFPR_ILO", "lfpr_age_sex.csv") },
        { key: "professions_ILO", path: local_path.join(root_dir, "histmap", "1.data_raw", "professions_ILO", "age_sex_professions.csv") },
        { key: "wealth_income_WID", path: local_path.join(root_dir, "histmap", "1.data_raw", "wealth_income_WID", "json") }
      ];
      let present_empirical = [];
      for (let i = 0; i < empirical_checks.length; i++) {
        let item = empirical_checks[i];
        if (!local_fs.existsSync(item.path)) errors.push(`Missing empirical dataset ${item.key}: ${item.path}`);
        else present_empirical.push(item.key);
      }

      //Return statement
      return {
        errors: errors,
        ok: (errors.length === 0),
        summary: {
          compute_max_workers: compute_cfg?.cpu?.max_workers || null,
          empirical_present: present_empirical.length,
          hollinger_indicators: hollinger_lu_indicators.length,
          years_count: years.length
        },
        warnings: warnings
      };
    }

    /**
     * Master orchestrator for the National / World Model (NWM) demographic and economic pipeline.
     * Executes all sub-pipelines sequentially or filters by exclusion / stage selection.
     * @alias NWM.processRasters
     * 
     * @param {Object} [arg0_options]
     *  @param {Array<string>} [arg0_options.exclude] - Step letters or stage names to skip e.g. ["A", "C", "stadester"]
     *  @param {boolean} [arg0_options.skip_primary=false] - If true, skips reprocessing static raw databases/artefacts (UNWPP, HMD, WorldPop, ILO, etc.)
     *  @param {boolean} [arg0_options.skip_raw=false] - Alias for skip_primary.
     *  @param {boolean} [arg0_options.skip_training=false] - If true, skips regression/model training and reuses existing models.
     *  @param {Array<string>} [arg0_options.stages] - Specific steps or stage names to execute exclusively
     *  @param {boolean} [arg0_options.use_existing_models=false] - Alias for skip_training.
     */
    static async processRasters (arg0_options) {
      //Convert from parameters
      let options = (arg0_options) ? arg0_options : {};
      
      //Initialise options
      if (!options.exclude) options.exclude = [];
      if (options.concurrecy && !options.concurrency) options.concurrency = options.concurrecy;
      if (options.overwrite === undefined) options.overwrite = true;
      if (options.use_existing_models) options.skip_training = true;
      if (options.skip_primary || options.skip_raw || options.skip_primary_data || options.skip_raw_data || options.skip_databases) {
        options.skip_primary = true;
      }
      
      //Declare local instance variables
      let should_run = function (step_letter, stage_name) {
        if (options.exclude && options.exclude.includes(step_letter)) return false;
        if (options.exclude && options.exclude.includes(stage_name)) return false;
        if (options.stages && Array.isArray(options.stages))
          return options.stages.includes(step_letter) || options.stages.includes(stage_name);
        return true;
      };
      let should_run_any = function (step_letter, stage_names) {
        if (options.exclude && options.exclude.includes(step_letter)) return false;
        for (let i = 0; i < stage_names.length; i++)
          if (options.exclude && options.exclude.includes(stage_names[i])) return false;
        if (options.stages && Array.isArray(options.stages)) {
          if (options.stages.includes(step_letter)) return true;
          for (let i = 0; i < stage_names.length; i++)
            if (options.stages.includes(stage_names[i])) return true;
          return false;
        }
        return true;
      };
      
      //Function body
      console.log(`[NWM] Launching Master NWM Pipeline${options.skip_primary ? " (Skip Primary Databases & Ingests)" : ""}${options.skip_training ? " (Skip Training / Reusing Existing Models)" : ""}...`);
      this.loadDefines();
      this.loadDependencies(options);

      if (should_run("A", "substrata")) await this.A_processSubstrata(options);
      if (should_run_any("B", ["demographics", "stadester", "velkscala"]))
        await this.B_processDemographics(options);
      if (should_run("C", "eoscala_gdp")) await this.C_processEoscalaGDP(options);
      if (should_run("D", "gdp_pc")) await this.D_processGDPPerCapita(options);
      if (should_run("E", "covariates")) await this.E_processCovariates(options);
      if (should_run("F", "gini")) await this.F_processGini(options);
      if (should_run("G", "wealth_income")) await this.G_processWealthIncome(options);
      if (should_run("H", "age_sex")) await this.H_processAgeSex(options);
      if (should_run("I", "births_deaths")) await this.I_processBirthsDeaths(options);
      if (should_run("J", "professions")) await this.J_processProfessions(options);
      
      console.log(`[NWM] Successfully completed Master NWM Pipeline.`);
    }
  };
  NWM.loadDefines();
}
