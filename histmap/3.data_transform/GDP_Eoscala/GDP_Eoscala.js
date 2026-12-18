//Initialise functions
{
  
  /**
   * Unified Econometric Downscaling Engine for Historical GDP and GDP Per Capita.
   * Follows the Maddison, MPD, Nordhaus (G-Econ), and De Long methodology:
   * 1. Intensive productivity (Per-Capita GDP) is predicted and calibrated first.
   * 2. Extensive output (Total GDP) aggregates strictly downstream: Total = PerCapita * Population.
   * 
   * @class GDP_Eoscala
   */
  global.GDP_Eoscala = class {
    static input_covariates_obj = () => {
      let covariates_obj = {
        ...GDP_PPP_SEDAC.covariates_obj,
        "rurc_": (y) => [`${population_Velkscala.input_rurc_folder}population_rural_${y}.png`, "float32"],
        "urbc_": (y) => [`${population_Velkscala.input_urbc_folder}population_urban_${y}.png`, "float32"]
      };
      delete covariates_obj["uopp_"];
      delete covariates_obj["popd_"];
      
      //Return statement
      return covariates_obj;
    };
    
    /**
     * Step A: Generates initial uniform historical per-capita target rasters from national targets.
     * Assigns national per-capita GDP (Target / National_Pop) to populated pixels.
     * @alias GDP_Eoscala.A_generateGDP_pcRasters
     * 
     * @param {Object} [arg0_options]
     *  @param {number} [arg0_options.concurrency=8]
     *  @param {boolean} [arg0_options.overwrite=true]
     * @returns {Promise<Array>}
     */
    static async A_generateGDP_pcRasters (arg0_options) {
      //Convert from parameters
      let options = (arg0_options) ? arg0_options : {};
      
      //Declare local instance variables
      let hyde_years = (typeof landuse_HYDE !== "undefined" && typeof landuse_HYDE.getOverlappingYears === "function") ?
        landuse_HYDE.getOverlappingYears(null, options) :
        ((options.years) ? options.years : landuse_HYDE.sorted_hyde_years);
      if (hyde_years.length === 0) return [];
      let geocode_obj = admin_modern.getISO3ColourcodesObject();
      let gdp_obj = this.getGDPObject({ ...options, years: hyde_years });
      let out_dir = (typeof path !== "undefined") ? path.resolve(this.input_gdp_pc_folder) : this.input_gdp_pc_folder;
      let overwrite = (options.overwrite !== undefined) ? options.overwrite : true;
      let target_years = [];
      
      if (!fs.existsSync(out_dir)) fs.mkdirSync(out_dir, { recursive: true });
      
      for (let i = 0; i < hyde_years.length; i++) {
        let local_output_path = `${this.input_gdp_pc_folder}${this.pc_prefix}_${hyde_years[i]}.png`;
        let local_popc_path = `${population_Velkscala.input_popc_folder}population_${hyde_years[i]}.png`;
        
        if (fs.existsSync(local_popc_path))
          if (overwrite || !fs.existsSync(local_output_path))
            target_years.push(hyde_years[i]);
      }
      
      if (target_years.length === 0) return [];
      
      //Return statement
      return GeoPNG.processTimeseriesParallel({
        concurrency: options.concurrency || 8,
        items: target_years,
        name: `${this.pc_prefix} A_generateGDP_pcRasters (Uniform Historical Target)`,
        handler: async (year) => {
          let geocode_raster = (typeof admin_modern.loadBinnedRaster === "function") ?
            admin_modern.loadBinnedRaster(year, "iso3") :
            GeoPNG.loadImage(admin_modern.input_geocodes_raster);
          let local_output_path = `${this.input_gdp_pc_folder}${this.pc_prefix}_${year}.png`;
          let local_popc_path = `${population_Velkscala.input_popc_folder}population_${year}.png`;
          let local_popc_raster = GeoPNG.loadNumberRasterImage(local_popc_path, { format: "float32" });
          let national_pop_sums = {};
          
          //1. Calculate national populations and global average
          let world_gdp = 0;
          let world_pop = 0;
          
          for (let local_index = 0; local_index < local_popc_raster.data.length; local_index++) {
            let local_pop = local_popc_raster.data[local_index];
            if (local_pop > 0) {
              let byte_index = local_index * 4;
              let local_colour_key = `${geocode_raster.data[byte_index]},${geocode_raster.data[byte_index+1]},${geocode_raster.data[byte_index+2]}`;
              let local_geocodes = geocode_obj[local_colour_key];
              
              if (local_geocodes)
                for (let x = 0; x < local_geocodes.length; x++)
                  Object.modifyValue(national_pop_sums, local_geocodes[x], local_pop);
            }
          }
          
          for (let code of Object.keys(gdp_obj)) {
            let g = gdp_obj[code]?.[year];
            let p = national_pop_sums[code];
            if (g && p > 0) {
              world_gdp += g;
              world_pop += p;
            }
          }
          let delong_hg_base = this.getDelongBaseline(year);
          let global_avg_pc = (world_pop > 0) ? Math.max(delong_hg_base, world_gdp / world_pop) : delong_hg_base;
          
          //2. Assign uniform per-capita figures (intensive initialisation)
          GeoPNG.saveNumberRasterImage({
            file_path: local_output_path,
            format: "float32",
            height: 2160,
            width: 4320,
            function: (local_index) => {
              let local_pop = local_popc_raster.data[local_index];
              
              if (local_pop >= 1.0) {
                let byte_index = local_index * 4;
                let local_colour_key = `${geocode_raster.data[byte_index]},${geocode_raster.data[byte_index+1]},${geocode_raster.data[byte_index+2]}`;
                let local_geocodes = geocode_obj[local_colour_key];
                
                if (local_geocodes && local_geocodes.length > 0) {
                  let primary_code = local_geocodes[0];
                  let target_gdp = gdp_obj[primary_code]?.[year];
                  let target_pop = national_pop_sums[primary_code];
                  
                  if (target_gdp && target_pop > 0) {
                    return Math.max(delong_hg_base, target_gdp / target_pop);
                  } else {
                    return global_avg_pc;
                  }
                }
              }
              return 0;
            }
          });
        }
      });
    }
    
    /**
     * Loads regression covariates for a given year.
     * @alias GDP_Eoscala.B_loadCovariates
     * 
     * @param {number|string} arg0_year
     * @returns {Promise<Object>}
     */
    static async B_loadCovariates (arg0_year) {
      //Convert from parameters
      let year = arg0_year;
      
      //Declare local instance variables
      let input_file_path = `${this.input_gdp_pc_folder}${this.pc_prefix}_${year}.png`;
      
      //Return statement
      return Statistics.loadOLSCovariates(input_file_path, {
        utility_format: "float32",
        covariates_obj: this.input_covariates_obj(),
        formatting_parameters: [year]
      });
    }
    
    /**
     * Trains a single year OLS model in per-capita space.
     * @alias GDP_Eoscala.B_trainGDP_pcModel
     * 
     * @param {number|string} arg0_year
     * @param {Object} [arg1_options]
     * @returns {Promise<Object>}
     */
    static async B_trainGDP_pcModel (arg0_year, arg1_options) {
      //Convert from parameters
      let year = parseInt(arg0_year);
      let options = (arg1_options) ? arg1_options : {};
      
      //Initialise options
      if (!options.key) options.key = year.toString();
      if (!options.lambda) options.lambda = 1e6;
      
      //Declare local instance variables
      let covariates_obj = await this.B_loadCovariates(year);
      let output_file_path = `${this.intermediate_ols_folder}OLS_${this.pc_prefix}_${year}.json`;
      
      //Return statement
      return Statistics.trainOLSModel(output_file_path, covariates_obj, options);
    }
    
    /**
     * Step B: Trains spatial regression models across all HYDE years predicting per-capita GDP.
     * @alias GDP_Eoscala.B_trainGDP_pcModels
     * 
     * @param {Object} [arg0_options]
     *  @param {number} [arg0_options.concurrency=8]
     * @returns {Promise<void>}
     */
    static async B_trainGDP_pcModels (arg0_options) {
      //Convert from parameters
      let options = (arg0_options) ? arg0_options : {};
      
      //Declare local instance variables
      let invalid_years = [];
      let overwrite = (options.overwrite !== undefined) ? options.overwrite : true;
      let years = (typeof landuse_HYDE !== "undefined" && typeof landuse_HYDE.getOverlappingYears === "function") ?
        landuse_HYDE.getOverlappingYears(null, options) :
        ((options.years) ? options.years : landuse_HYDE.sorted_hyde_years);
      if (years.length === 0) return;
      
      if (!fs.existsSync(this.intermediate_ols_folder))
        fs.mkdirSync(this.intermediate_ols_folder, { recursive: true });
      
      let train_years = years.filter((year) => {
        let model_path = `${this.intermediate_ols_folder}OLS_${this.pc_prefix}_${year}.json`;
        let target_path = `${this.input_gdp_pc_folder}${this.pc_prefix}_${year}.png`;
        if (!fs.existsSync(target_path)) return false;
        return (overwrite || !fs.existsSync(model_path));
      });
      let geomean_path = `${this.intermediate_ols_folder}geomean_OLS_${this.pc_prefix}.json`;
      if (!overwrite && train_years.length === 0 && fs.existsSync(geomean_path)) return;
      
      //1. Train models in parallel
      if (train_years.length > 0) {
        await Statistics.trainOLSModelsParallel(train_years, (year) => {
          let cov_obj = this.input_covariates_obj();
          let covariates_map = {};
          let keys = Object.keys(cov_obj);
          for (let x = 0; x < keys.length; x++) {
            let k = keys[x];
            covariates_map[k] = cov_obj[k](year);
          }
          
          return {
            covariates_map: covariates_map,
            options: {
              ...options,
              key: year.toString(),
              lambda: Math.returnSafeNumber(options.lambda, 1e6)
            },
            output_file_path: `${this.intermediate_ols_folder}OLS_${this.pc_prefix}_${year}.json`,
            target_file_path: `${this.input_gdp_pc_folder}${this.pc_prefix}_${year}.png`,
            target_format: "float32"
          };
        }, {
          concurrency: options.concurrency || 8,
          name: `${this.pc_prefix} 2nd-pass OLS Training`
        });
      }
      
      //2. Identify invalid models (all coefficients are 0)
      for (let i = 0; i < years.length; i++) {
        let file_path = `${this.intermediate_ols_folder}OLS_${this.pc_prefix}_${years[i]}.json`;
        if (fs.existsSync(file_path)) {
          let model_data = JSON.parse(fs.readFileSync(file_path, "utf8"));
          let sum_coeffs = 0;
          for (let key in model_data.coefficients)
            sum_coeffs += Math.abs(model_data.coefficients[key]);
          if (sum_coeffs === 0) {
            invalid_years.push(years[i]);
            fs.renameSync(file_path, `${this.intermediate_ols_folder}INVALID_OLS_${this.pc_prefix}_${years[i]}.json`);
          }
        }
      }
      
      //3. Compute geometric average of valid OLS models
      let geomean_data = await Statistics.geomeanOLSModels(this.intermediate_ols_folder, `OLS_${this.pc_prefix}_`);
      
      //4. Restore and overwrite invalid models with the geomean
      for (let i = 0; i < invalid_years.length; i++) {
        let invalid_path = `${this.intermediate_ols_folder}INVALID_OLS_${this.pc_prefix}_${invalid_years[i]}.json`;
        let target_path = `${this.intermediate_ols_folder}OLS_${this.pc_prefix}_${invalid_years[i]}.json`;
        
        if (fs.existsSync(invalid_path)) {
          let invalid_data = JSON.parse(fs.readFileSync(invalid_path, "utf8"));
          invalid_data.coefficients = geomean_data.coefficients;
          fs.writeFileSync(target_path, JSON.stringify(invalid_data, null, 2));
          fs.unlinkSync(invalid_path);
        }
      }
    }
    
    /**
     * Step C: Generates continuous spatial per-capita GDP prediction rasters.
     * Incorporates urban wage/productivity premium and agricultural productivity.
     * @alias GDP_Eoscala.C_generateOLS_GDP_pcRasters
     * 
     * @param {Object} [arg0_options]
     *  @param {number} [arg0_options.concurrency=8]
     *  @param {boolean} [arg0_options.overwrite=true]
     * @returns {Promise<Array>}
     */
    static async C_generateOLS_GDP_pcRasters (arg0_options) {
      //Convert from parameters
      let options = (arg0_options) ? arg0_options : {};
      
      //Declare local instance variables
      let hyde_years = (typeof landuse_HYDE !== "undefined" && typeof landuse_HYDE.getOverlappingYears === "function") ?
        landuse_HYDE.getOverlappingYears(null, options) :
        ((options.years) ? options.years : landuse_HYDE.sorted_hyde_years);
      if (hyde_years.length === 0) return [];
      let out_dir = (typeof path !== "undefined") ? path.resolve(this.intermediate_ols_rasters_folder) : this.intermediate_ols_rasters_folder;
      let overwrite = (options.overwrite !== undefined) ? options.overwrite : true;
      let target_years = [];
      
      if (!fs.existsSync(out_dir)) fs.mkdirSync(out_dir, { recursive: true });
      
      for (let i = 0; i < hyde_years.length; i++) {
        let local_input_path = `${this.intermediate_ols_folder}OLS_${this.pc_prefix}_${hyde_years[i]}.json`;
        let local_output_path = `${this.intermediate_ols_rasters_folder}OLS_${this.pc_prefix}_${hyde_years[i]}.png`;
        if (fs.existsSync(local_input_path) && (overwrite || !fs.existsSync(local_output_path)))
          target_years.push(hyde_years[i]);
      }
      
      if (target_years.length === 0) return [];
      
      //Return statement
      return Statistics.generateOLSRastersParallel(target_years, (year) => {
        let cov_obj = this.input_covariates_obj();
        let covariates_map = {};
        let keys = Object.keys(cov_obj);
        for (let x = 0; x < keys.length; x++) {
          let k = keys[x];
          covariates_map[k] = cov_obj[k](year);
        }
        
        return {
          covariates_map: covariates_map,
          model_obj: `${this.intermediate_ols_folder}OLS_${this.pc_prefix}_${year}.json`,
          options: { format: "float32" },
          output_file_path: `${this.intermediate_ols_rasters_folder}OLS_${this.pc_prefix}_${year}.png`
        };
      }, {
        concurrency: options.concurrency || 8,
        name: `${this.pc_prefix} OLS Raster Generation (Per-Capita Prediction)`
      });
    }
    
    /**
     * Step D: Normalises predicted per-capita rasters against the first pass with regularised log tails.
     * Operates strictly in per-capita ($/person) space.
     * @alias GDP_Eoscala.D_normaliseGDP_pcRasters
     * 
     * @param {Object} [arg0_options]
     *  @param {number} [arg0_options.concurrency=8]
     * @returns {Promise<void>}
     */
    static async D_normaliseGDP_pcRasters (arg0_options) {
      //Convert from parameters
      let options = (arg0_options) ? arg0_options : {};
      
      //Declare local instance variables
      let global_prev_max = 0;
      let out_dir = (typeof path !== "undefined") ? path.resolve(this.intermediate_pc_estimates_folder) : this.intermediate_pc_estimates_folder;
      let overwrite = (options.overwrite !== undefined) ? options.overwrite : true;
      let thresholds = {};
      let years = (typeof NWM !== "undefined" && typeof NWM.getOverlappingYears === "function") ?
        NWM.getOverlappingYears(null, options) :
        ((options.years) ? options.years : landuse_HYDE.sorted_hyde_years);
      if (years.length === 0) return;
      
      let target_years = years.filter((year) => {
        let out_path = `${this.intermediate_pc_estimates_folder}${this.pc_prefix}_${year}.png`;
        return (overwrite || !fs.existsSync(out_path));
      });
      if (target_years.length === 0) return;
      
      if (!fs.existsSync(out_dir)) fs.mkdirSync(out_dir, { recursive: true });
      
      //1. Fast sequential pre-pass to calculate limits
      let final_year = years[years.length - 1];
      let first_pass_path = `${this.input_gdp_pc_folder}${this.pc_prefix}_${final_year}.png`;
      
      if (fs.existsSync(first_pass_path)) {
        let final_max = -Infinity;
        let first_pass_raster = GeoPNG.loadNumberRasterImage(first_pass_path, { format: "float32" });
        for (let x = 0; x < first_pass_raster.data.length; x++) {
          let fp_val = first_pass_raster.data[x];
          if (isFinite(fp_val) && fp_val > final_max) final_max = fp_val;
        }
        if (isFinite(final_max) && final_max > 0) global_prev_max = final_max;
      }
      
      for (let i = 0; i < years.length; i++)
        thresholds[years[i]] = (global_prev_max > 0) ? global_prev_max : 5000000;
      
      //2. Parallel raster normalisation
      await GeoPNG.processTimeseriesParallel({
        concurrency: options.concurrency || 8,
        items: target_years,
        name: `${this.pc_prefix} D_normaliseGDP_pcRasters`,
        handler: async (year) => {
          if (!thresholds[year]) return null;
          
          let second_pass_path = `${this.intermediate_ols_rasters_folder}OLS_${this.pc_prefix}_${year}.png`;
          let pop_path = `${population_Velkscala.input_popc_folder}population_${year}.png`;
          let output_path = `${this.intermediate_pc_estimates_folder}${this.pc_prefix}_${year}.png`;

          if (!fs.existsSync(second_pass_path) || !fs.existsSync(pop_path)) {
            console.error(`[${this.pc_prefix}] Missing OLS or population raster for ${year}, skipping Step D.`);
            return null;
          }
          
          let landarea_raster = landuse_Hollinger.loadLandAreaGrid(year);
          let second_pass_raster = GeoPNG.loadNumberRasterImage(second_pass_path, { format: "float32" });
          let pop_raster = GeoPNG.loadNumberRasterImage(pop_path, { format: "float32" });
          if (!second_pass_raster || !pop_raster) {
            console.error(`[${this.pc_prefix}] Failed to decode OLS or population raster for ${year}, skipping Step D.`);
            return null;
          }
          
          //Tukey's fences with log-tail normalisation
          let regularised_pc = GeoPNG.regulariseLogTail({
            allow_zero_or_negative: false,
            data: second_pass_raster.data,
            valid_filter: (x) => (!landarea_raster || landarea_raster.data[x] > 0) && pop_raster.data[x] >= 1.0
          });
          
          GeoPNG.saveNumberRasterImage({
            file_path: output_path,
            format: "float32",
            height: 2160,
            width: 4320,
            function: (local_index) => {
              if (!landarea_raster || landarea_raster.data[local_index] <= 0 || pop_raster.data[local_index] < 0.01) return 0;
              let pc_val = regularised_pc[local_index];
              return (isFinite(pc_val) && pc_val > 0 && pc_val < 3.402823466e38) ? pc_val : 0;
            }
          });
        }
      });
    }
    
    /**
     * Step E: Integrates SEDAC per-capita baseline in PER-CAPITA space.
     * Evaluates intensive per-capita surfaces:
     * - 1990-2022: Uses empirical SEDAC per capita (SEDAC_Total / Pop).
     * - 1800-1990: Blends modelled per-capita surface into 1990 SEDAC per capita.
     * - Pre-1800: Modelled per-capita surface is directly preserved.
     * @alias GDP_Eoscala.E_generateGDPRasters
     * 
     * @param {Object} [arg0_options]
     *  @param {number} [arg0_options.concurrency=8]
     *  @param {boolean} [arg0_options.overwrite=true]
     * @returns {Promise<void>}
     */
    static async E_generateGDPRasters (arg0_options) {
      //Convert from parameters
      let options = (arg0_options) ? arg0_options : {};
      
      //Declare local instance variables
      let hyde_years = (typeof landuse_HYDE !== "undefined" && typeof landuse_HYDE.getOverlappingYears === "function") ?
        landuse_HYDE.getOverlappingYears(null, options) :
        ((options.years) ? options.years : landuse_HYDE.sorted_hyde_years);
      if (hyde_years.length === 0) return [];
      let out_dir = (typeof path !== "undefined") ? path.resolve(this.intermediate_gdp_interpolated) : this.intermediate_gdp_interpolated;
      let overwrite = (options.overwrite !== undefined) ? options.overwrite : true;
      let sedac_cls = this.sedac_class();
      let sedac_years = (sedac_cls && Array.isArray(sedac_cls.years)) ? sedac_cls.years :
        ((typeof GDP_PPP_SEDAC !== "undefined" && Array.isArray(GDP_PPP_SEDAC.years)) ? GDP_PPP_SEDAC.years : Array.getFilledDomain(1990, 2022));
      let sedac_min = sedac_years[0];
      let sedac_max = sedac_years[sedac_years.length - 1];
      let sedac_domain = [1800, sedac_min];
      let sedac1_domain = [1800, 1950];
      let sedac2_domain = [1950, sedac_min];
      let target_years = [];
      let to_path = `${sedac_cls.bf}${this.prefix}_${sedac_min}.png`;
      let world_gdp_obj = this.getWorldGDPObject({
        ...options,
        allow_non_nwm_years: true,
        years: Array.from(new Set(hyde_years.concat([sedac_max, 2026])))
      });
      let year_gap = sedac_domain[1] - sedac_domain[0];
      let year_gap2 = sedac2_domain[1] - sedac2_domain[0];
      
      if (!fs.existsSync(out_dir)) fs.mkdirSync(out_dir, { recursive: true });
      
      for (let i = 0; i < hyde_years.length; i++) {
        let local_output_path = `${this.intermediate_gdp_interpolated}${this.prefix}_${hyde_years[i]}.png`;
        if (overwrite || !fs.existsSync(local_output_path))
          target_years.push(hyde_years[i]);
      }
      
      if (target_years.length === 0) return;
      
      //Return statement
      return GeoPNG.processTimeseriesParallel({
        concurrency: options.concurrency || 8,
        items: target_years,
        name: `${this.prefix} Step E: SEDAC Historical Blending`,
        handler: async (current_year) => {
          let local_output_path = `${this.intermediate_gdp_interpolated}${this.prefix}_${current_year}.png`;
          let softCapPC = (arg0_raw, arg1_cap) => {
            if (!isFinite(arg0_raw) || arg0_raw <= 0) return 0;
            let cap = arg1_cap;
            if (arg0_raw <= cap) return arg0_raw;
            let alpha = cap * 0.25;
            return Math.min(cap * 2.5, cap + alpha * Math.log(1 + ((arg0_raw - cap) / alpha)));
          };
          let blendEmpirical = (arg0_raw, arg1_pop, arg2_fallback, arg3_cap) => {
            let capped = softCapPC(arg0_raw, arg3_cap);
            if (!isFinite(arg1_pop) || arg1_pop < 0.5) return arg2_fallback;
            if (arg1_pop >= 5.0 || !(arg2_fallback > 0)) return capped;
            let w = (arg1_pop - 0.5) / 4.5;
            return arg2_fallback + (capped - arg2_fallback) * w;
          };
          let pc_path = `${this.intermediate_pc_estimates_folder}${this.pc_prefix}_${current_year}.png`;
          let pc_raster = (fs.existsSync(pc_path)) ?
            GeoPNG.loadNumberRasterImage(pc_path, { format: "float32" }) : null;
          let pop_path = `${population_Velkscala.input_popc_folder}population_${current_year}.png`;
          let pop_raster = (fs.existsSync(pop_path)) ?
            GeoPNG.loadNumberRasterImage(pop_path, { format: "float32" }) : null;
          let exact_sedac_path = `${sedac_cls.bf}${this.prefix}_${current_year}.png`;
          
          //1. Empirical SEDAC era (1990-2022, or any future year with an exact raster on disk): continuous C1-soft-capped per capita
          if (current_year >= sedac_min && (current_year <= sedac_max || (fs.existsSync(exact_sedac_path) && fs.statSync(exact_sedac_path).size > 0))) {
            if (fs.existsSync(exact_sedac_path) && pop_raster) {
              let sedac_raster = GeoPNG.loadNumberRasterImage(exact_sedac_path, { format: "float32" });
              GeoPNG.saveNumberRasterImage({
                file_path: local_output_path,
                format: "float32",
                height: 2160,
                width: 4320,
                function: (local_index) => {
                  let p = pop_raster.data[local_index];
                  if (!isFinite(p) || p < 0.01) return 0;
                  let fallback_pc = (pc_raster && isFinite(pc_raster.data[local_index]) && pc_raster.data[local_index] > 0) ?
                    softCapPC(pc_raster.data[local_index], 150000) : 0;
                  let tot = sedac_raster.data[local_index];
                  if (p >= 0.5 && isFinite(tot) && tot > 0) {
                    return blendEmpirical(tot / p, p, fallback_pc, 150000);
                  }
                  return fallback_pc;
                }
              });
              return;
            }
          } else if (current_year > sedac_max) {
            //2. Post-SEDAC (2023+ without exact raster): resolve latest empirical SEDAC template and scale using same-unit world GDP ratio
            let resolved_template = (typeof landuse_HYDE !== "undefined" && typeof landuse_HYDE.resolveFallbackRasterPath === "function") ?
              landuse_HYDE.resolveFallbackRasterPath(current_year, (yr) => `${sedac_cls.bf}${this.prefix}_${yr}.png`, {
                allow_past_fallback: true,
                fallback_year: sedac_max,
                max_empirical_year: sedac_max,
                min_year: sedac_min
              }) : null;
            let tpl_path = resolved_template ? resolved_template.path : `${sedac_cls.bf}${this.prefix}_${sedac_max}.png`;
            let tpl_yr = resolved_template ? resolved_template.year : sedac_max;
            let pop_tpl_path = `${population_Velkscala.input_popc_folder}population_${tpl_yr}.png`;
            if (!fs.existsSync(pop_tpl_path)) pop_tpl_path = pop_path;

            if (fs.existsSync(tpl_path) && fs.existsSync(pop_tpl_path) && pop_raster) {
              let tpl_world_target = world_gdp_obj[tpl_yr];
              let cur_world_target = world_gdp_obj[current_year];
              let global_scalar = (isFinite(tpl_world_target) && tpl_world_target > 0 && isFinite(cur_world_target) && cur_world_target > 0) ?
                (cur_world_target / tpl_world_target) : 1.0;
              let post_cap = 150000 * Math.max(1.0, global_scalar);
              let template_raster = GeoPNG.loadNumberRasterImage(tpl_path, { format: "float32" });
              let pop_tpl_raster = GeoPNG.loadNumberRasterImage(pop_tpl_path, { format: "float32" });
              
              GeoPNG.saveNumberRasterImage({
                file_path: local_output_path,
                format: "float32",
                height: 2160,
                width: 4320,
                function: (local_index) => {
                  let p_cur = pop_raster.data[local_index];
                  if (!isFinite(p_cur) || p_cur < 0.01) return 0;
                  let fallback_pc = (pc_raster && isFinite(pc_raster.data[local_index]) && pc_raster.data[local_index] > 0) ?
                    softCapPC(pc_raster.data[local_index], post_cap) : 0;
                  let p_tpl = pop_tpl_raster.data[local_index];
                  let tot_tpl = template_raster.data[local_index];
                  if (isFinite(p_tpl) && p_tpl >= 0.5 && isFinite(tot_tpl) && tot_tpl > 0) {
                    let scaled_pc = (tot_tpl / p_tpl) * global_scalar;
                    return blendEmpirical(scaled_pc, p_tpl, fallback_pc, post_cap);
                  }
                  return fallback_pc;
                }
              });
              return;
            }
          } else {
            //3. Pre-SEDAC (< 1990): derive from normalised modelled per capita
            if (!pc_raster) return;
            let pop_1990_path = `${population_Velkscala.input_popc_folder}population_${sedac_min}.png`;
            let pop_1990_raster = (fs.existsSync(pop_1990_path)) ?
              GeoPNG.loadNumberRasterImage(pop_1990_path, { format: "float32" }) : null;
            
            if (current_year < sedac_domain[0] || !fs.existsSync(to_path) || !pop_1990_raster) {
              //Pre-1800 (or when 1990 SEDAC anchor absent): preserve modelled per capita directly
              GeoPNG.saveNumberRasterImage({
                file_path: local_output_path,
                format: "float32",
                height: 2160,
                width: 4320,
                function: (local_index) => {
                  let pc = pc_raster.data[local_index];
                  let p = (pop_raster) ? pop_raster.data[local_index] : 0;
                  return (isFinite(p) && p >= 0.01 && isFinite(pc) && pc > 0) ? softCapPC(pc, 150000) : 0;
                }
              });
            } else {
              //1800 <= current_year < 1990: blend modelled per capita into era-scaled SEDAC 1990 per capita
              let fraction = (current_year - sedac_domain[0]) / year_gap;
              let is_early = (current_year < sedac1_domain[1]);
              let threshold_fraction = (!is_early) ? (current_year - sedac2_domain[0]) / year_gap2 : 0;
              let effective_fraction = (is_early) ? fraction : (fraction * (1 - threshold_fraction) + threshold_fraction);
              let to_raster = GeoPNG.loadNumberRasterImage(to_path, { format: "float32" });
              let mean_from_num = 0;
              let mean_to_num = 0;
              let mean_weight = 0;

              if (pop_raster) {
                for (let px = 0; px < pc_raster.data.length; px++) {
                  let p_cur = pop_raster.data[px];
                  let p_1990 = pop_1990_raster.data[px];
                  let f_pc = pc_raster.data[px];
                  let t_1990 = to_raster.data[px];
                  if (isFinite(p_cur) && p_cur >= 1.0 && isFinite(p_1990) && p_1990 >= 1.0 && isFinite(f_pc) && f_pc > 0 && isFinite(t_1990) && t_1990 > 0) {
                    let raw_to = softCapPC(t_1990 / p_1990, 150000);
                    mean_from_num += softCapPC(f_pc, 150000) * p_cur;
                    mean_to_num += raw_to * p_cur;
                    mean_weight += p_cur;
                  }
                }
              }
              let mean_from_pc = (mean_weight > 0) ? (mean_from_num / mean_weight) : 0;
              let mean_to_pc = (mean_weight > 0) ? (mean_to_num / mean_weight) : 0;
              let era_scale = (mean_from_pc > 0 && mean_to_pc > 0) ? Math.min(1.5, mean_from_pc / mean_to_pc) : 1.0;
              
              GeoPNG.saveNumberRasterImage({
                file_path: local_output_path,
                format: "float32",
                height: 2160,
                width: 4320,
                function: (local_index) => {
                  if (!pop_raster || !isFinite(pop_raster.data[local_index]) || pop_raster.data[local_index] < 0.01) return 0;
                  let from_pc = (isFinite(pc_raster.data[local_index]) && pc_raster.data[local_index] > 0) ?
                    softCapPC(pc_raster.data[local_index], 150000) : 0;
                  let p_1990 = pop_1990_raster.data[local_index];
                  let tot_1990 = to_raster.data[local_index];
                  if (!isFinite(p_1990) || p_1990 < 0.5 || !isFinite(tot_1990) || tot_1990 <= 0) return from_pc;
                  let raw_to_pc = softCapPC(tot_1990 / p_1990, 150000);
                  let scaled_to_pc = blendEmpirical(raw_to_pc * era_scale, p_1990, from_pc, 150000);
                  return from_pc + (scaled_to_pc - from_pc) * effective_fraction;
                }
              });
            }
          }
        }
      });
    }
    
    /**
     * Legacy Step F: Global scaling facade for backward compatibility.
     * @alias GDP_Eoscala.F_scaleGDPRastersToGlobal
     */
    static async F_scaleGDPRastersToGlobal (arg0_options) {
      //No-op; intensive scaling is handled within the unified per-capita pipeline
      return;
    }
    
    /**
     * Legacy Step G: SEDAC interpolation facade for backward compatibility.
     * @alias GDP_Eoscala.G_interpolateToSEDAC
     */
    static async G_interpolateToSEDAC (arg0_options) {
      //No-op; intensive SEDAC blending is handled within Step E
      return;
    }
    
    /**
     * Returns the De Long subsistence baseline per capita for the current mode and year.
     * Evaluates from DeLong ex-Nordhaus series (delong_gdp_pc.csv) converted to 2000$.
     * 
     * @param {number|string} [arg0_year=-10000]
     * @returns {number}
     */
    static getDelongBaseline (arg0_year) {
      //Convert from parameters
      let year = (arg0_year !== undefined) ? parseInt(arg0_year) : -10000;
      
      //Return statement
      if (this.mode === "nominal") {
        return (typeof GDP_nominal !== "undefined" && GDP_nominal.getDelongBaseline) ?
          GDP_nominal.getDelongBaseline(year) : undefined;
      } else {
        return (typeof GDP_PPP !== "undefined" && GDP_PPP.getDelongBaseline) ?
          GDP_PPP.getDelongBaseline(year) : undefined;
      }
    }
    
    /**
     * Returns the De Long physical subsistence floor per capita for a given year.
     * @alias GDP_Eoscala.getDelongSubsistenceBaseline
     * 
     * @param {number|string} [arg0_year=-10000]
     * @returns {number}
     */
    static getDelongSubsistenceBaseline (arg0_year) {
      //Convert from parameters
      let year = (arg0_year !== undefined) ? parseInt(arg0_year) : -10000;
      
      //Return statement
      if (this.mode === "nominal") {
        return (typeof GDP_nominal !== "undefined" && GDP_nominal.getDelongSubsistenceBaseline) ?
          GDP_nominal.getDelongSubsistenceBaseline(year) : undefined;
      } else {
        return (typeof GDP_PPP !== "undefined" && GDP_PPP.getDelongSubsistenceBaseline) ?
          GDP_PPP.getDelongSubsistenceBaseline(year) : undefined;
      }
    }
    
    /**
     * Step H: Calibrates Per-Capita GDP to national Maddison benchmarks FIRST,
     * preserving intra-national spatial heterogeneity, urban productivity premiums, and dasymetric structure.
     * Downstream, Total GDP is computed as extensive aggregate: Total = PerCapita * Population.
     * @alias GDP_Eoscala.H_scaleGDPRastersToNational
     * 
     * @param {Object} [arg0_options]
     *  @param {number} [arg0_options.concurrency=8]
     *  @param {boolean} [arg0_options.overwrite=true]
     * @returns {Promise<void>}
     */
    static async H_scaleGDPRastersToNational (arg0_options) {
      //Convert from parameters
      let options = (arg0_options) ? arg0_options : {};
      
      //Declare local instance variables
      let hyde_years = (typeof landuse_HYDE !== "undefined" && typeof landuse_HYDE.getOverlappingYears === "function") ?
        landuse_HYDE.getOverlappingYears(null, options) :
        ((options.years) ? options.years : landuse_HYDE.sorted_hyde_years);
      if (hyde_years.length === 0) return;
      let overwrite = (options.overwrite !== undefined) ? options.overwrite : true;
      let target_years = hyde_years.filter((y) => {
        let local_pc_path = `${this.output_gdp_pc_folder}${this.pc_prefix}_${y}.png`;
        let local_total_path = `${this.intermediate_gdp_scaled_to_national}${this.prefix}_${y}.png`;
        return (overwrite || !fs.existsSync(local_pc_path) || !fs.existsSync(local_total_path));
      });
      if (target_years.length === 0) return;
      let target_set = new Set(target_years);
      let first_target_idx = hyde_years.findIndex((y) => target_set.has(y));
      let anchor_prev_year = (first_target_idx > 0) ? hyde_years[first_target_idx - 1] : null;
      let geocode_obj = admin_modern.getISO3ColourcodesObject();
      let gdp_national_obj = this.getGDPObject({ ...options, years: hyde_years });
      let out_dir_national = (typeof path !== "undefined") ? path.resolve(this.intermediate_gdp_scaled_to_national) : this.intermediate_gdp_scaled_to_national;
      let out_dir_pc = (typeof path !== "undefined") ? path.resolve(this.output_gdp_pc_folder) : this.output_gdp_pc_folder;
      let previous_max_pc = 0;
      let thresholds = {};
      
      if (!fs.existsSync(out_dir_national)) fs.mkdirSync(out_dir_national, { recursive: true });
      if (!fs.existsSync(out_dir_pc)) fs.mkdirSync(out_dir_pc, { recursive: true });
      
      //1. Fast sequential pre-pass for thresholds and country calibration scalars in per-capita space
      for (let i = 0; i < hyde_years.length; i++) {
        let current_year = hyde_years[i];
        if (!target_set.has(current_year) && current_year !== anchor_prev_year) continue;
        let blended_path = `${this.intermediate_gdp_interpolated}${this.prefix}_${current_year}.png`;
        let pc_fallback_path = `${this.intermediate_pc_estimates_folder}${this.pc_prefix}_${current_year}.png`;
        let local_input_file_path = fs.existsSync(blended_path) ? blended_path : pc_fallback_path;
        if (!fs.existsSync(local_input_file_path)) continue;
        
        let local_popc_file_path = `${population_Velkscala.input_popc_folder}population_${current_year}.png`;
        if (!fs.existsSync(local_popc_file_path)) {
          console.error(`[${this.pc_prefix}] Missing population raster for ${current_year}, skipping Step H pre-pass.`);
          continue;
        }
        let local_input_raster = GeoPNG.loadNumberRasterImage(local_input_file_path, { format: "float32" });
        let local_popc_raster = GeoPNG.loadNumberRasterImage(local_popc_file_path, { format: "float32" });
        if (!local_input_raster || !local_popc_raster) continue;
        let geocode_raster = (typeof admin_modern.loadBinnedRaster === "function") ?
          admin_modern.loadBinnedRaster(current_year, "iso3") :
          GeoPNG.loadImage(admin_modern.input_geocodes_raster);
        
        let country_stats = {};
        let current_max_pc = 0;
        let delong_world_base = Math.returnSafeNumber(this.getDelongBaseline(current_year), 400);
        let is_total_raster = local_input_file_path.includes(this.prefix + "_") && !local_input_file_path.includes(this.pc_prefix + "_") && !local_input_file_path.includes("interpolated") && !local_input_file_path.includes("sedac_blended");
        let local_delta_sums = {};
        let local_min_ols = {};
        let local_pop_sums = {};
        
        //Calculate national population and minimum OLS estimate per country
        for (let x = 0; x < local_input_raster.data.length; x++) {
          let p = local_popc_raster.data[x];
          if (isFinite(p) && p >= 0.01) {
            let byte_index = x * 4;
            let local_colour_key = `${geocode_raster.data[byte_index]},${geocode_raster.data[byte_index+1]},${geocode_raster.data[byte_index+2]}`;
            let local_geocodes = geocode_obj[local_colour_key];
            if (local_geocodes && local_geocodes.length > 0) {
              let primary_code = local_geocodes[0];
              let raw_val = local_input_raster.data[x];
              let local_pc = is_total_raster ?
                ((p >= 1.0 && isFinite(raw_val) && raw_val > 0) ? (raw_val / p) : 0) :
                ((isFinite(raw_val) && raw_val > 0) ? raw_val : 0);
              Object.modifyValue(local_pop_sums, primary_code, p);
              if (local_pc > 0) {
                if (local_min_ols[primary_code] === undefined || local_pc < local_min_ols[primary_code])
                  local_min_ols[primary_code] = local_pc;
              }
            }
          }
        }

        //Determine era-scaled ceiling and global mean target from national GDP benchmarks
        let max_country_target_pc = delong_world_base;
        let total_target_gdp = 0;
        let total_target_pop = 0;
        Object.iterate(local_pop_sums, (local_key, pop_c) => {
          let local_target_total = gdp_national_obj[local_key]?.[current_year];
          let target_pc = (isFinite(local_target_total) && local_target_total > 0 && pop_c > 0) ?
            (local_target_total / pop_c) : delong_world_base;
          if (isFinite(target_pc) && target_pc > max_country_target_pc) max_country_target_pc = target_pc;
          if (pop_c > 0 && isFinite(target_pc)) {
            total_target_gdp += target_pc * pop_c;
            total_target_pop += pop_c;
          }
        });
        let global_mean_target_pc = (total_target_pop > 0) ?
          Math.max(delong_world_base, total_target_gdp / total_target_pop) : delong_world_base;
        let era_cap = (current_year < -500) ? 10000 : ((current_year < 1750) ? 20000 : ((current_year < 1900) ? 40000 : ((current_year <= 1950) ? 120000 : ((current_year < 1990) ? 250000 : 500000))));
        let local_threshold = Math.min(era_cap, Math.max(delong_world_base * 12, max_country_target_pc * 5));
        let clamp_alpha = local_threshold * 0.1;
        let winsor_cap = Math.min(500000, local_threshold * 2);
        
        //Calculate winsorised population-weighted OLS delta sums per country
        for (let x = 0; x < local_input_raster.data.length; x++) {
          let p = local_popc_raster.data[x];
          if (isFinite(p) && p >= 0.01) {
            let byte_index = x * 4;
            let local_colour_key = `${geocode_raster.data[byte_index]},${geocode_raster.data[byte_index+1]},${geocode_raster.data[byte_index+2]}`;
            let local_geocodes = geocode_obj[local_colour_key];
            if (local_geocodes && local_geocodes.length > 0) {
              let primary_code = local_geocodes[0];
              let raw_val = local_input_raster.data[x];
              let local_pc = is_total_raster ?
                ((p >= 1.0 && isFinite(raw_val) && raw_val > 0) ? (raw_val / p) : 0) :
                ((isFinite(raw_val) && raw_val > 0) ? raw_val : 0);
              let capped_pc = Math.min(local_pc, winsor_cap);
              let min_base = (local_min_ols[primary_code] !== undefined) ? local_min_ols[primary_code] : 0;
              let delta = Math.max(0, capped_pc - min_base);
              Object.modifyValue(local_delta_sums, primary_code, delta * p);
            }
          }
        }
        
        //Calibrate per-capita surplus and statistics per country
        Object.iterate(local_pop_sums, (local_key, pop_c) => {
          let delta_mean = (pop_c > 0 && local_delta_sums[local_key] > 0) ? (local_delta_sums[local_key] / pop_c) : 0;
          let local_target_total = gdp_national_obj[local_key]?.[current_year];
          let min_ols = (local_min_ols[local_key] !== undefined) ? local_min_ols[local_key] : 0;
          let target_pc = (isFinite(local_target_total) && local_target_total > 0 && pop_c > 0) ?
            (local_target_total / pop_c) : delong_world_base;
          let country_floor = Math.min(target_pc * 0.5, delong_world_base * 0.5);
          let surplus_pc = Math.max(0, target_pc - country_floor);
          
          country_stats[local_key] = {
            delong_base: country_floor,
            delta_mean: delta_mean,
            min_ols: min_ols,
            pop: pop_c,
            surplus_pc: surplus_pc,
            target_pc: target_pc
          };
        });
        
        //Determine current_max_pc
        for (let x = 0; x < local_input_raster.data.length; x++) {
          let p = local_popc_raster.data[x];
          if (isFinite(p) && p >= 1.0) {
            let raw_val = local_input_raster.data[x];
            let local_pc = is_total_raster ?
              ((isFinite(raw_val) && raw_val > 0) ? Math.min(raw_val / p, winsor_cap) : 0) :
              ((isFinite(raw_val) && raw_val > 0) ? Math.min(raw_val, winsor_cap) : 0);
            let byte_index = x * 4;
            let local_colour_key = `${geocode_raster.data[byte_index]},${geocode_raster.data[byte_index+1]},${geocode_raster.data[byte_index+2]}`;
            let local_geocodes = geocode_obj[local_colour_key];
            
            let final_pc = Math.min(local_pc, local_threshold);
            if (local_geocodes && local_geocodes.length > 0) {
              let stats = country_stats[local_geocodes[0]];
              if (stats) {
                let delta = Math.max(0, local_pc - stats.min_ols);
                let mult = (stats.delta_mean > 0) ? (delta / stats.delta_mean) : 1.0;
                let cell_pc = stats.delong_base + stats.surplus_pc * mult;
                if (cell_pc > local_threshold)
                  cell_pc = local_threshold + clamp_alpha * Math.log(1 + ((cell_pc - local_threshold) / clamp_alpha));
                final_pc = cell_pc;
              }
            }
            if (isFinite(final_pc) && final_pc > current_max_pc) current_max_pc = final_pc;
          }
        }
        
        if (current_max_pc > 0) previous_max_pc = current_max_pc;
        thresholds[current_year] = {
          global_mean_target_pc: global_mean_target_pc,
          max: current_max_pc,
          stats: country_stats,
          threshold: local_threshold
        };
      }
      
      //2. Parallel raster generation: PER-CAPITA PREDICTED FIRST, TOTAL AGGREGATED DOWNSTREAM
      await GeoPNG.processTimeseriesParallel({
        concurrency: options.concurrency || 8,
        items: target_years,
        name: `${this.pc_prefix} H_scaleGDPRastersToNational (Per-Capita First, Downstream Aggregation)`,
        handler: async (year) => {
          if (!thresholds[year]) return null;
          let global_mean_target_pc = thresholds[year].global_mean_target_pc || 400;
          let stats = thresholds[year].stats;
          let threshold = thresholds[year].threshold;
          let blended_path = `${this.intermediate_gdp_interpolated}${this.prefix}_${year}.png`;
          let pc_fallback_path = `${this.intermediate_pc_estimates_folder}${this.pc_prefix}_${year}.png`;
          let local_input_file_path = fs.existsSync(blended_path) ? blended_path : pc_fallback_path;
          let local_popc_file_path = `${population_Velkscala.input_popc_folder}population_${year}.png`;
          if (!fs.existsSync(local_input_file_path) || !fs.existsSync(local_popc_file_path)) return null;
          let local_input_raster = GeoPNG.loadNumberRasterImage(local_input_file_path, { format: "float32" });
          let local_popc_raster = GeoPNG.loadNumberRasterImage(local_popc_file_path, { format: "float32" });
          if (!local_input_raster || !local_popc_raster) return null;
          let geocode_raster = (typeof admin_modern.loadBinnedRaster === "function") ?
            admin_modern.loadBinnedRaster(year, "iso3") :
            GeoPNG.loadImage(admin_modern.input_geocodes_raster);
          let local_output_pc = `${this.output_gdp_pc_folder}${this.pc_prefix}_${year}.png`;
          let local_output_total = `${this.intermediate_gdp_scaled_to_national}${this.prefix}_${year}.png`;
          let is_total_raster = local_input_file_path.includes(this.prefix + "_") && !local_input_file_path.includes(this.pc_prefix + "_") && !local_input_file_path.includes("interpolated") && !local_input_file_path.includes("sedac_blended");
          
          let clamp_alpha = threshold * 0.1;
          let delong_hg_base = this.getDelongBaseline(-10000);
          let fallback_cap = Math.min(threshold, Math.max(global_mean_target_pc * 4, delong_hg_base));
          let hard_ceiling = Math.min(580000, threshold * 1.15);
          let min_cell_floor = delong_hg_base * 0.25;
          let winsor_cap = Math.min(500000, threshold * 2);
          let total_pixels = 4320 * 2160;
          let raw_calibrated_pc = new Float32Array(total_pixels);
          let country_id_by_pixel = new Int32Array(total_pixels);
          country_id_by_pixel.fill(-1);
          let country_index_map = {};
          let country_list = [];
          
          //Calibrate per-capita GDP per cell using continuous OLS surplus allocation
          for (let local_index = 0; local_index < local_input_raster.data.length; local_index++) {
            let local_pop = local_popc_raster.data[local_index];
            if (!isFinite(local_pop) || local_pop < 0.01) continue;
            let raw_val = local_input_raster.data[local_index];
            let local_pc = is_total_raster ?
              ((local_pop >= 1.0 && isFinite(raw_val) && raw_val > 0) ? Math.min(raw_val / local_pop, winsor_cap) : 0) :
              ((isFinite(raw_val) && raw_val > 0) ? Math.min(raw_val, winsor_cap) : 0);
            let byte_index = local_index * 4;
            let local_colour_key = `${geocode_raster.data[byte_index]},${geocode_raster.data[byte_index+1]},${geocode_raster.data[byte_index+2]}`;
            let local_geocodes = geocode_obj[local_colour_key];
            
            let cell_pc = local_pc;
            if (local_geocodes && local_geocodes.length > 0) {
              let primary_code = local_geocodes[0];
              let s = stats[primary_code];
              if (s) {
                if (country_index_map[primary_code] === undefined) {
                  country_index_map[primary_code] = country_list.length;
                  country_list.push(primary_code);
                }
                country_id_by_pixel[local_index] = country_index_map[primary_code];
                let delta = Math.max(0, local_pc - s.min_ols);
                let mult = (s.delta_mean > 0) ? (delta / s.delta_mean) : 1.0;
                cell_pc = s.delong_base + s.surplus_pc * mult;
                if (cell_pc > threshold)
                  cell_pc = threshold + clamp_alpha * Math.log(1 + ((cell_pc - threshold) / clamp_alpha));
              } else {
                let safe_pc = (isFinite(local_pc) && local_pc > 0) ? local_pc : global_mean_target_pc;
                cell_pc = Math.max(min_cell_floor, Math.min(safe_pc, fallback_cap));
              }
            } else {
              let safe_pc = (isFinite(local_pc) && local_pc > 0) ? local_pc : global_mean_target_pc;
              cell_pc = Math.max(min_cell_floor, Math.min(safe_pc, fallback_cap));
            }
            raw_calibrated_pc[local_index] = Math.min(hard_ceiling, Math.max(min_cell_floor, cell_pc));
          }

          //Post-clamp national mass re-conservation pass (2-iteration capped water-filling)
          for (let iter = 0; iter < 2; iter++) {
            let post_gdp = new Float64Array(country_list.length);
            let clamped_gdp = new Float64Array(country_list.length);
            let unclamped_gdp = new Float64Array(country_list.length);

            for (let px = 0; px < total_pixels; px++) {
              let cid = country_id_by_pixel[px];
              if (cid < 0) continue;
              let pop_v = local_popc_raster.data[px];
              let pc_v = raw_calibrated_pc[px];
              let g_v = pc_v * pop_v;
              post_gdp[cid] += g_v;
              if (pc_v >= threshold) clamped_gdp[cid] += g_v;
              else unclamped_gdp[cid] += g_v;
            }

            let scales = new Float64Array(country_list.length);
            let scale_unclamped_only = new Uint8Array(country_list.length);
            let needs_rescaling = false;

            for (let c_i = 0; c_i < country_list.length; c_i++) {
              scales[c_i] = 1.0;
              let s = stats[country_list[c_i]];
              if (!s || !(s.target_pc > 0) || !(s.pop > 0) || !(post_gdp[c_i] > 0)) continue;
              let target_gdp = s.target_pc * s.pop;
              if (Math.abs(post_gdp[c_i] - target_gdp) / target_gdp <= 1e-4) continue;
              let rem = target_gdp - clamped_gdp[c_i];
              if (rem > 0 && unclamped_gdp[c_i] > 0) {
                scales[c_i] = rem / unclamped_gdp[c_i];
                scale_unclamped_only[c_i] = 1;
              } else {
                scales[c_i] = target_gdp / post_gdp[c_i];
                scale_unclamped_only[c_i] = 0;
              }
              needs_rescaling = true;
            }

            if (!needs_rescaling) break;

            for (let px = 0; px < total_pixels; px++) {
              let cid = country_id_by_pixel[px];
              if (cid < 0) continue;
              let sc = scales[cid];
              if (sc === 1.0) continue;
              let pc_v = raw_calibrated_pc[px];
              if (scale_unclamped_only[cid] === 1 && pc_v >= threshold) continue;
              let scaled_pc = pc_v * sc;
              if (scaled_pc > hard_ceiling) scaled_pc = hard_ceiling;
              if (scaled_pc < min_cell_floor) scaled_pc = min_cell_floor;
              raw_calibrated_pc[px] = scaled_pc;
            }
          }
          
          let final_pc_data = raw_calibrated_pc;
          
          //For pre-industrial era (year < 1800): apply dasymetric blur only if explicitly enabled
          let blur_radius = (options.blur_radius !== undefined) ? options.blur_radius : 0;
          if (year < 1800 && blur_radius > 0) {
            let local_urbc_path = `${population_Velkscala.input_urbc_folder}population_urban_${year}.png`;
            let local_urbc_raster = (fs.existsSync(local_urbc_path)) ?
              GeoPNG.loadNumberRasterImage(local_urbc_path, { format: "float32" }) : null;
            let blurred_pc = GeoPNG.dasymetricBlur({
              height: 2160,
              mask_data: geocode_raster.data,
              pop_data: local_popc_raster.data,
              radius: blur_radius,
              target_data: raw_calibrated_pc,
              width: 4320
            });
            final_pc_data = new Float32Array(4320 * 2160);
            for (let j = 0; j < 4320 * 2160; j++) {
              let is_urban = (local_urbc_raster && local_urbc_raster.data[j] > 0);
              let val = is_urban ? raw_calibrated_pc[j] : blurred_pc[j];
              final_pc_data[j] = Math.max(min_cell_floor, val);
            }
          }
          
          //PRIMARY EXPORT 1: Save Per-Capita GDP raster FIRST (preserving spatial heterogeneity)
          GeoPNG.saveNumberRasterImage({
            file_path: local_output_pc,
            format: "float32",
            height: 2160,
            width: 4320,
            function: (local_index) => {
              let local_pop = local_popc_raster.data[local_index];
              if (local_pop < 1.0) return 0;
              let pc_val = final_pc_data[local_index];
              return (isFinite(pc_val) && pc_val > 0 && pc_val < 3.402823466e38) ? Math.max(min_cell_floor, pc_val) : 0;
            }
          });
          
          //DOWNSTREAM EXPORT 2: Total GDP aggregates strictly downstream (Total = PerCapita * Population)
          GeoPNG.saveNumberRasterImage({
            file_path: local_output_total,
            format: "float32",
            height: 2160,
            width: 4320,
            function: (local_index) => {
              let local_pop = local_popc_raster.data[local_index];
              if (local_pop < 0.01) return 0;
              let pc_val = final_pc_data[local_index];
              if (!isFinite(pc_val) || pc_val <= 0) return 0;
              let total_val = Math.max(min_cell_floor, pc_val) * local_pop;
              return (isFinite(total_val) && total_val < 3.402823466e38) ? total_val : 0;
            }
          });
          
          //Sync to local directory if distinct from primary output
          if (this.intermediate_gdp_local_scaled_to_national) {
            let local_scaled_dir = path.resolve(this.intermediate_gdp_local_scaled_to_national);
            let local_copy_dest = path.join(local_scaled_dir, `${this.prefix}_${year}.png`);
            if (fs.existsSync(local_scaled_dir) && path.resolve(local_copy_dest) !== path.resolve(local_output_total)) {
              fs.copyFileSync(local_output_total, local_copy_dest);
            }
          }
        }
      });
    }
    
    /**
     * Step I: Verifies that final per capita and total GDP rasters exist.
     * @alias GDP_Eoscala.I_recalculateGDP_pcRasters
     * 
     * @param {Object} [arg0_options]
     *  @param {boolean} [arg0_options.overwrite=false]
     * @returns {Promise<void>}
     */
    static async I_recalculateGDP_pcRasters (arg0_options) {
      //Convert from parameters
      let options = (arg0_options) ? arg0_options : {};
      
      //Declare local instance variables
      let hyde_years = (typeof landuse_HYDE !== "undefined" && typeof landuse_HYDE.getOverlappingYears === "function") ?
        landuse_HYDE.getOverlappingYears(null, options) :
        ((options.years) ? options.years : landuse_HYDE.sorted_hyde_years);
      if (hyde_years.length === 0) return [];
      let missing_years = [];
      
      for (let i = 0; i < hyde_years.length; i++) {
        let pc_file = `${this.output_gdp_pc_folder}${this.pc_prefix}_${hyde_years[i]}.png`;
        let total_file = `${this.intermediate_gdp_scaled_to_national}${this.prefix}_${hyde_years[i]}.png`;
        if (options.overwrite || !fs.existsSync(pc_file) || !fs.existsSync(total_file))
          missing_years.push(hyde_years[i]);
      }
      
      if (missing_years.length === 0) return;
      
      //Return statement: fallback if missing
      return this.H_scaleGDPRastersToNational(options);
    }
    
    /**
     * Unified pipeline execution orchestrator.
     * Follows the Maddison/MPD/Nordhaus/De Long sequence:
     * 1. Per capita is modelled, trained, and predicted across space.
     * 2. Per capita is normalised and blended with empirical SEDAC per capita.
     * 3. Per capita is calibrated to national targets (preserving intra-country variance).
     * 4. Per capita raster is saved FIRST.
     * 5. Total GDP raster aggregates strictly downstream: Total = PerCapita * Population.
     * @alias GDP_Eoscala.processRasters
     * 
     * @param {Object} [arg0_options]
     *  @param {Array<string>} [arg0_options.exclude]
     *  @param {boolean} [arg0_options.skip_training=false]
     * @returns {Promise<void>}
     */
    static async processRasters (arg0_options) {
      //Convert from parameters
      let options = (arg0_options) ? arg0_options : {};
      
      //Initialise options
      if (!options.exclude) options.exclude = [];
      if (options.skip_training || options.use_existing_models || options.train === false) {
        if (!options.exclude.includes("B")) options.exclude.push("B");
        console.log(`[${this.pc_prefix}] Skipping Step B 2nd-pass OLS training (using existing models).`);
      }
      
      //1. Intensive calibration: Generate initial uniform per-capita target rasters
      if (!options.exclude.includes("A")) await this.A_generateGDP_pcRasters(options);
      
      //2. Spatial regression: Train OLS on per-capita GDP & predict continuous surfaces
      if (!options.exclude.includes("B")) await this.B_trainGDP_pcModels(options);
      if (!options.exclude.includes("C")) await this.C_generateOLS_GDP_pcRasters(options);
      if (!options.exclude.includes("D")) await this.D_normaliseGDP_pcRasters(options);
      
      //3. SEDAC historical blending in per-capita space
      if (!options.exclude.includes("E")) await this.E_generateGDPRasters(options);
      if (!options.exclude.includes("F")) await this.F_scaleGDPRastersToGlobal(options);
      if (!options.exclude.includes("G")) await this.G_interpolateToSEDAC(options);
      
      //4. Calibrate per-capita GDP to national targets FIRST, then aggregate Total GDP downstream
      if (!options.exclude.includes("H")) await this.H_scaleGDPRastersToNational(options);
      if (!options.exclude.includes("I")) {
        let i_options = (!options.exclude.includes("H")) ? { ...options, overwrite: false } : options;
        await this.I_recalculateGDP_pcRasters(i_options);
      }
    }
  };
  global.Eoscala_GDP = global.GDP_Eoscala;
}
