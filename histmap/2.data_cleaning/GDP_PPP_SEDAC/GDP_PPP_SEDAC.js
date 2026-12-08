global.GDP_PPP_SEDAC = class {
	static bf = `${h1}/GDP_PPP_SEDAC/`;
	static intermediate_folder = `${h2}/GDP_PPP_SEDAC/`;
	static intermediate_ols_folder = `${h2}/GDP_PPP_SEDAC/OLS/`;
	static years = Array.getFilledDomain(1990, 2022);
	
	//Hollinger (land-use); Velkscala (demographics, with Stadestér fallback) formatters
	static hf = () => landuse_Hollinger.getRawRoot();
	static hf1 = (y) => landuse_Hollinger.formatYearName(y);
	static sf = () => (typeof population_Velkscala !== "undefined") ? population_Velkscala : population_Stadester;
	static _resolveDemoPath (arg0_velk_rel, arg1_stad_rel) {
		if (typeof population_Velkscala !== "undefined" && fs.existsSync(arg0_velk_rel)) return arg0_velk_rel;
		return arg1_stad_rel;
	}
	static covariates_obj = {
		//LU (Land Use - Hollinger)
		"conv_rangeland": (y) => [landuse_Hollinger.getLandUseRasterPath("conv_rangeland", y), "float32"],
		"cropland": (y) => [landuse_Hollinger.getLandUseRasterPath("cropland", y), "float32"],
		"grazing": (y) => [landuse_Hollinger.getLandUseRasterPath("grazing", y), "float32"],
		"ir_norice": (y) => [landuse_Hollinger.getLandUseRasterPath("ir_norice", y), "float32"],
		"ir_rice": (y) => [landuse_Hollinger.getLandUseRasterPath("ir_rice", y), "float32"],
		"pasture": (y) => [landuse_Hollinger.getLandUseRasterPath("pasture", y), "float32"],
		"rangeland": (y) => [landuse_Hollinger.getLandUseRasterPath("rangeland", y), "float32"],
		"rf_norice": (y) => [landuse_Hollinger.getLandUseRasterPath("rf_norice", y), "float32"],
		"rf_rice": (y) => [landuse_Hollinger.getLandUseRasterPath("rf_rice", y), "float32"],
		"tot_irri": (y) => [landuse_Hollinger.getLandUseRasterPath("tot_irri", y), "float32"],
		"tot_rainfed": (y) => [landuse_Hollinger.getLandUseRasterPath("tot_rainfed", y), "float32"],
		"tot_rice": (y) => [landuse_Hollinger.getLandUseRasterPath("tot_rice", y), "float32"],
		"uopp_": (y) => [landuse_Hollinger.getLandUseRasterPath("uopp_", y), "float32"],
		
		//POP (Demographics)
		//We only include popd_, rurc_, urbc_ to prevent double-counting pops
		"popd_": (y) => [GDP_PPP_SEDAC._resolveDemoPath(
			`${population_Velkscala?.intermediate_popd_folder}population_density_${y}.png`,
			`${population_Stadester?.intermediate_popd_folder}/stadester_density_${y}.png`
		), "float32"],
		"rurc_": (y) => [GDP_PPP_SEDAC._resolveDemoPath(
			`${population_Velkscala?.input_rurc_folder}population_rural_${y}.png`,
			`${population_Stadester?.input_rurc_folder}/stadester_rural_${y}.png`
		), "float32"],
		"urbc_": (y) => [GDP_PPP_SEDAC._resolveDemoPath(
			`${population_Velkscala?.input_urbc_folder}population_urban_${y}.png`,
			`${population_Stadester?.input_urbc_folder}/stadester_urban_${y}.png`
		), "float32"]
	};
	
	/**
	 * Returns a PNG array after converting GDP (PPP) 2017$100s from .geotiff to .png.
	 *
	 * @param {Object} [arg0_options]
	 *  @param {number} [arg0_options.offset_x=0]
	 *  @param {number} [arg0_options.offset_y=0]
	 *
	 * @returns {Array<Object>}
	 */
	static async A_convertToPNGs (arg0_options) {
		//Convert from parameters
		let options = (arg0_options) ? arg0_options : {};
		
		//Declare local instance variables
		let offset_x = Math.returnSafeNumber(options.offset_x, 0);
		let offset_y = Math.returnSafeNumber(options.offset_y, 0);
		let overlapping_years = (typeof landuse_HYDE !== "undefined" && typeof landuse_HYDE.getOverlappingYears === "function") ?
			landuse_HYDE.getOverlappingYears({ min: 1990, max: 2022 }, options) : GDP_PPP_SEDAC.years;
		let overwrite = (options.overwrite !== undefined) ? options.overwrite : true;
		if (overlapping_years.length === 0) {
			console.log("[GDP_PPP_SEDAC] Step A: No overlapping years in [1990, 2022]; skipping.");
			return [];
		}
		if (!overwrite && overlapping_years.every((y) => fs.existsSync(`${GDP_PPP_SEDAC.bf}/GDP_PPP_${y}.png`)))
			return [];
		
		//Return statement
		return GeoTIFF.convertToPNGs(`${GDP_PPP_SEDAC.bf}/GDP_PPP_1990_2022.tif`, `${GDP_PPP_SEDAC.bf}/GDP_PPP`, {
			...options,
			format: "float32",
			offset_x: offset_x,
			offset_y: offset_y,
			target_years: overlapping_years,
			years: GDP_PPP_SEDAC.years
		});
	}
	
	static async B_loadCovariates (arg0_year) {
		//Convert from parameters
		let year = arg0_year;
		
		//Declare local instance variables
		let input_file_path = `${this.bf}/GDP_PPP_${year}.png`;
		
		//Return statement
		return Statistics.loadOLSCovariates(input_file_path, {
			utility_format: "float32",
			
			covariates_obj: this.covariates_obj,
			formatting_parameters: [year]
		});
	}
	
	static async B_trainGDP_PPPModel (arg0_year, arg1_options) {
		//Convert from parameters
		let year = parseInt(arg0_year);
		let options = (arg1_options) ? arg1_options : {};
		
		//Initialise options
		if (!options.lambda) options.lambda = 1e11; //x100 from Eoscala 1.3, since it is no longer $100s.
		if (!options.key) options.key = year.toString();
		
		//Declare local instance variables
		let input_file_path = `${this.bf}/GDP_PPP_${year}.png`;
		if (!fs.existsSync(input_file_path)) {
			console.warn(`[GDP_PPP_SEDAC] Missing SEDAC raster for ${year}: ${input_file_path}`);
			return null;
		}
		let covariates_obj = await this.B_loadCovariates(year);
		let output_file_path =  `${this.intermediate_ols_folder}/OLS_GDP_PPP_${year}.json`;
		
		//Return statement
		return Statistics.trainOLSModel(output_file_path, covariates_obj, options);
	}
	
	static async B_trainGDP_PPPModels (arg0_options) {
		//Convert from parameters
		let options = (arg0_options) ? arg0_options : {};
		
		//Declare local instance variables
		let all_covariate_keys = Object.keys(this.covariates_obj);
		let lambda_val = (options.lambda !== undefined) ? options.lambda : 1e11;
		let overwrite = (options.overwrite !== undefined) ? options.overwrite : true;
		let train_years = ((typeof landuse_HYDE !== "undefined" && typeof landuse_HYDE.getOverlappingYears === "function") ?
			landuse_HYDE.getOverlappingYears({ min: 1990, max: 2022 }, options) : this.years)
			.filter((y) => fs.existsSync(`${this.bf}/GDP_PPP_${y}.png`) && (overwrite || !fs.existsSync(`${this.intermediate_ols_folder}/OLS_GDP_PPP_${y}.json`)));
		if (train_years.length === 0) {
			console.log("[GDP_PPP_SEDAC] Step B: No overlapping/pending SEDAC rasters for OLS training; skipping.");
			return [];
		}
		
		//Return statement
		return await Statistics.trainOLSModelsParallel(train_years, (year) => {
			let covariates_map = {};
			for (let i = 0; i < all_covariate_keys.length; i++) {
				let local_key = all_covariate_keys[i];
				let local_val = this.covariates_obj[local_key](year);
				covariates_map[local_key] = local_val;
			}
			
			return {
				covariates_map: covariates_map,
				options: {
					...options,
					key: year.toString(),
					lambda: lambda_val
				},
				output_file_path: `${this.intermediate_ols_folder}/OLS_GDP_PPP_${year}.json`,
				target_file_path: `${this.bf}/GDP_PPP_${year}.png`,
				target_format: "float32"
			};
		}, {
			concurrency: options.concurrency,
			name: "GDP PPP SEDAC OLS Training"
		});
	}
	
	static async C_geomeanGDP_PPPModel (arg0_prefix, arg1_options) {
		//Convert from parameters
		let prefix = (arg0_prefix) ? arg0_prefix : "OLS_GDP_PPP_";
		let options = (arg1_options) ? arg1_options : {};
		let overwrite = (options.overwrite !== undefined) ? options.overwrite : true;
		let geomean_path = `${this.intermediate_ols_folder}/geomean_${prefix.replace(/_$/, "")}.json`;
		if (!overwrite && fs.existsSync(geomean_path)) return JSON.parse(fs.readFileSync(geomean_path, "utf8"));
		
		//Return statement
		return Statistics.geomeanOLSModels(this.intermediate_ols_folder, prefix, {
			weighting_function: (value) => Math.abs(value) //Flip positive to adjust for collinearity
		});
	}
	
	static async D_processGDP_PPPModel (arg0_options) {
		//Convert from parameters
		let options = (arg0_options) ? arg0_options : {};
		
		//Declare local instance variables
		let model_file_path = `${this.intermediate_ols_folder}/geomean_OLS_GDP_PPP.json`;
		let output_file_path = `${this.intermediate_ols_folder}/processed_base_model.json`;
		let steps = (typeof landuse_HYDE !== "undefined" && typeof landuse_HYDE.getOverlappingYears === "function") ?
			landuse_HYDE.getOverlappingYears({ min: 1990, max: 2022 }, options) : this.years;
		if (steps.length === 0) return null;
		
		//Return statement
		return Statistics.processOLSModel(model_file_path, {
			...options,
			output_file_path,
			
			covariates_obj: this.covariates_obj,
			target: (y) => [`${this.bf}/GDP_PPP_${y}.png`, "float32"],
			steps: steps,
		});
	}
	
	static async processRasters (arg0_options) {
		//Convert from parameters
		let options = (arg0_options) ? arg0_options : {};
		
		//Initialise options
		if (!options.exclude) options.exclude = [];
		let skip_training = (options.skip_training || options.use_existing_models || options.train === false);
		
		//1. Convert to PNGs
		if (!options.exclude.includes("A")) {
			await this.A_convertToPNGs(options);
			await population_Stadester.processRasters(options);
		}
		
		//2. Train individual yearly OLS models
		if (!options.exclude.includes("B") && !skip_training) await this.B_trainGDP_PPPModels(options);
		
		//3. Compute geomean
		if (!options.exclude.includes("C") && !skip_training) try {
			await this.C_geomeanGDP_PPPModel("OLS_GDP_PPP_", options);
		} catch (e) { console.error(e); }
		
		//4. Bidirectionally adjust weights
		//if (!options.exclude.includes("D")) await this.D_processGDP_PPPModel(options);
	}
};