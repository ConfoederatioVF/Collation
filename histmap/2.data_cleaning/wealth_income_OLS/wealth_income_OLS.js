global.wealth_income_OLS = class {
	static bf = `${h2}/wealth_income_OLS/`;
	
	//Folders
	static intermediate_ols_models_folder = `${this.bf}1.OLS_models/`;
	static intermediate_ols_rasters_folder = `${this.bf}2.OLS_rasters/`;
	
	//Hollinger (land-use); Velkscala (demographics) formatters
	static hf = () => landuse_Hollinger.getRawRoot();
	static hf1 = (y) => landuse_Hollinger.formatYearName(y);
	static sf = () => population_Velkscala;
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
		"shifting": (y) => [landuse_Hollinger.getLandUseRasterPath("shifting", y), "float32"],
		"tot_irri": (y) => [landuse_Hollinger.getLandUseRasterPath("tot_irri", y), "float32"],
		"tot_rainfed": (y) => [landuse_Hollinger.getLandUseRasterPath("tot_rainfed", y), "float32"],
		"tot_rice": (y) => [landuse_Hollinger.getLandUseRasterPath("tot_rice", y), "float32"],
		"uopp_": (y) => [landuse_Hollinger.getLandUseRasterPath("uopp_", y), "float32"],
		
		//POP (Demographics)
		"popc_": (y) => [`${this.sf().input_popc_folder}population_${y}.png`, "float32"],
		"popd_": (y) => [`${this.sf().intermediate_popd_folder}population_density_${y}.png`, "float32"],
		"rurc_": (y) => [`${this.sf().input_rurc_folder}population_rural_${y}.png`, "float32"],
		"urbc_": (y) => [`${this.sf().input_urbc_folder}population_urban_${y}.png`, "float32"],
		
		//Eoscala (Economics)
		"gdp_nominal": (y) => [`${GDP_pc.intermediate_gdp_scaled_to_national}/GDP_${y}.png`, "float32"],
		"gdp_pc": (y) => [`${GDP_pc.output_gdp_pc_folder}/GDP_pc_${y}.png`, "float32"],
		"gdp_ppp": (y) => [`${GDP_PPP_pc.intermediate_gdp_ppp_scaled_to_national}/GDP_PPP_${y}.png`, "float32"],
		"gdp_ppp_pc": (y) => [`${GDP_PPP_pc.output_gdp_ppp_pc_folder}/GDP_PPP_pc_${y}.png`, "float32"],
		"gini": (y) => [`${gini_Eoscala.output_rasters}gini_${y}.png`, "float32"],
		
		//Deltas (Economics, Demographics)
		"delta_gdp_nominal": (y) => [`${GDP_Eoscala_transform.delta_GDP_nominal_folder}/delta_GDP_${y}.png`, "float32"],
		"delta_gdp_pc": (y) => [`${GDP_Eoscala_transform.delta_GDP_pc_folder}/delta_GDP_pc_${y}.png`, "float32"],
		"delta_gdp_ppp": (y) => [`${GDP_Eoscala_transform.delta_GDP_PPP_folder}/delta_GDP_PPP_${y}.png`, "float32"],
		"delta_gdp_ppp_pc": (y) => [`${GDP_Eoscala_transform.delta_GDP_PPP_pc_folder}/delta_GDP_PPP_pc_${y}.png`, "float32"],
		"delta_popd_": (y) => [`${population_Velkscala_transform.delta_population_density_folder}delta_population_density_${y}.png`, "float32"],
		
		"delta_popc_": (y) => [`${population_Velkscala_transform.delta_total_population_folder}delta_total_population_${y}.png`, "float32"],
		"delta_rurc_": (y) => [`${population_Velkscala_transform.delta_rural_population_folder}delta_rural_population_${y}.png`, "float32"],
		"delta_urbc_": (y) => [`${population_Velkscala_transform.delta_urban_population_folder}delta_urban_population_${y}.png`, "float32"]
	};
	
	static async A_trainWIDModels (arg0_options) {
		//Convert from parameters
		let options = (arg0_options) ? arg0_options : {};

		//Initialise options
		if (!options.lambda) options.lambda = 1e6;
		if (!options.weighting_mode && !options.weighting_function) options.weighting_mode = "abs";

		//Declare local instance variables
		let cloneable_options = { ...options };
		let emp_domains = wealth_income_WID.options.empirical_domains || {};
		let overwrite = (options.overwrite !== undefined) ? options.overwrite : true;
		let training_tasks = [];
		let variables = wealth_income_WID.options.variables;
		delete cloneable_options.weighting_function;

		for (let i = 0; i < variables.length; i++) {
			let current_variable = variables[i];
			let dom = emp_domains[current_variable] || [1800, 2025];
			let years = (typeof landuse_HYDE !== "undefined" && typeof landuse_HYDE.getOverlappingYears === "function") ?
				landuse_HYDE.getOverlappingYears({ min: dom[0], max: dom[1] }, options) :
				((options.years) ? options.years : landuse_HYDE.sorted_hyde_years).filter((y) => y >= dom[0] && y <= dom[1]);
			let local_models_folder = `${this.intermediate_ols_models_folder}${current_variable}/`;

			if (years.length === 0) continue;
			if (!fs.existsSync(local_models_folder)) fs.mkdirSync(local_models_folder, { recursive: true });

			for (let x = 0; x < years.length; x++) {
				let current_year = years[x];
				let model_output_path = `${local_models_folder}OLS_${current_variable}_${current_year}.json`;
				let utility_raster_path = `${wealth_income_WID.bf}${current_variable}/${current_variable}_${current_year}.png`;

				if (fs.existsSync(utility_raster_path) && (overwrite || !fs.existsSync(model_output_path))) {
					training_tasks.push({
						variable: current_variable,
						year: current_year
					});
				}
			}
		}

		if (training_tasks.length === 0) return [];

		//Return statement
		return await Statistics.trainOLSModelsParallel(training_tasks, (task_item) => {
			let cov_obj = this.covariates_obj;
			let covariates_map = {};
			let current_variable = task_item.variable;
			let current_year = task_item.year;
			let keys = Object.keys(cov_obj);
			let local_models_folder = `${this.intermediate_ols_models_folder}${current_variable}/`;
			let output_file_path = `${local_models_folder}OLS_${current_variable}_${current_year}.json`;
			let utility_raster_path = `${wealth_income_WID.bf}${current_variable}/${current_variable}_${current_year}.png`;

			for (let x = 0; x < keys.length; x++) {
				let k = keys[x];
				covariates_map[k] = cov_obj[k](current_year);
			}

			return {
				covariates_map: covariates_map,
				options: {
					...cloneable_options,
					filter_zero_targets: true,
					formatting_parameters: [current_year],
					key: `${current_variable}_${current_year}`,
					weighting_mode: "abs"
				},
				output_file_path: output_file_path,
				target_file_path: utility_raster_path,
				target_format: "float32"
			};
		}, {
			concurrency: options.concurrency || 8,
			name: "WID OLS Model Training"
		});
	}
	
	static async B_geomeanWIDModels (arg0_options) {
		let options = (arg0_options) ? arg0_options : {};
		let overwrite = (options.overwrite !== undefined) ? options.overwrite : true;
		let variables = wealth_income_WID.options.variables;
		
		for (let i = 0; i < variables.length; i++) {
			let current_variable = variables[i];
			let local_models_folder = `${this.intermediate_ols_models_folder}${current_variable}/`;
			let model_prefix = `OLS_${current_variable}_`;
			let geomean_path = `${local_models_folder}geomean_${model_prefix.replace(/_$/, "")}.json`;
			if (!overwrite && fs.existsSync(geomean_path)) continue;
			
			if (fs.existsSync(local_models_folder)) {
				let model_files = fs.readdirSync(local_models_folder).filter((f) => f.startsWith(model_prefix) && f.endsWith(".json"));
				if (model_files.length === 0) continue;
				console.log(`\n--- Aggregating Temporal Models (Geometric Mean) for ${current_variable} ---`);
				
				//Using the trailing underscore prefix isolates the correct target jsons and results in a clean format_slug: geomean_OLS_${current_variable}.json
				await Statistics.geomeanOLSModels(local_models_folder, model_prefix, options);
			}
		}
	}
	
	static async C_generateOLSRasters (arg0_options) {
		//Convert from parameters
		let options = (arg0_options) ? arg0_options : {};

		//Declare local instance variables
		let overwrite = (options.overwrite !== undefined) ? options.overwrite : true;
		let target_tasks = [];
		let variables = wealth_income_WID.options.variables;
		let years = (typeof NWM !== "undefined" && typeof NWM.getOverlappingYears === "function") ?
			NWM.getOverlappingYears(null, options) :
			((options.years) ? options.years : landuse_HYDE.sorted_hyde_years);
		if (years.length === 0) return [];

		for (let i = 0; i < variables.length; i++) {
			let current_variable = variables[i];
			let geomean_model_path = `${this.intermediate_ols_models_folder}${current_variable}/geomean_OLS_${current_variable}.json`;
			let local_rasters_folder = `${this.intermediate_ols_rasters_folder}${current_variable}/`;

			if (!fs.existsSync(geomean_model_path)) {
				console.warn(`- Missing Geomean model for ${current_variable} at ${geomean_model_path}. Skipping raster generation.`);
				continue;
			}
			if (!fs.existsSync(local_rasters_folder)) fs.mkdirSync(local_rasters_folder, { recursive: true });

			for (let x = 0; x < years.length; x++) {
				let local_output_path = `${local_rasters_folder}OLS_${current_variable}_${years[x]}.png`;
				if (!overwrite && fs.existsSync(local_output_path)) continue;
				target_tasks.push({
					model_path: geomean_model_path,
					variable: current_variable,
					year: years[x]
				});
			}
		}

		if (target_tasks.length === 0) return [];

		//Return statement
		return await Statistics.generateOLSRastersParallel(target_tasks, (task_item) => {
			let cov_obj = this.covariates_obj;
			let covariates_map = {};
			let current_variable = task_item.variable;
			let current_year = task_item.year;
			let keys = Object.keys(cov_obj);
			let local_output_path = `${this.intermediate_ols_rasters_folder}${current_variable}/OLS_${current_variable}_${current_year}.png`;
			let model_obj = JSON.parse(fs.readFileSync(task_item.model_path, "utf8"));

			for (let x = 0; x < keys.length; x++) {
				let k = keys[x];
				covariates_map[k] = cov_obj[k](current_year);
			}

			return {
				covariates_map: covariates_map,
				model_obj: model_obj,
				options: {
					format: "float32",
					formatting_parameters: [current_year],
					landarea_format: "float32",
					landarea_raster_path: landuse_Hollinger.getLandAreaRasterPath(current_year),
					mask_uninhabited: true
				},
				output_file_path: local_output_path
			};
		}, {
			concurrency: options.concurrency || 8,
			name: "WID OLS Raster Generation"
		});
	}
	
	static async processRasters (arg0_options) {
		//Convert from parameters
		let options = (arg0_options) ? arg0_options : {};
		
		//Initialise options
		if (!options.exclude) options.exclude = [];
		if (options.skip_training || options.use_existing_models || options.train === false) {
			if (!options.exclude.includes("A")) options.exclude.push("A");
			if (!options.exclude.includes("B")) options.exclude.push("B");
			console.log(`[wealth_income_OLS] Skipping Steps A & B training (using existing models).`);
		}
		
		//1. Train annual OLS Variable Models
		if (!options.exclude.includes("A")) await this.A_trainWIDModels(options);
		
		//2. Compress annual models into a single, temporal model per variable
		if (!options.exclude.includes("B")) await this.B_geomeanWIDModels(options);
		
		//3. Raster Generation Phase (Backcalculating all years using unified model)
		if (!options.exclude.includes("C")) await this.C_generateOLSRasters(options);
	}
};