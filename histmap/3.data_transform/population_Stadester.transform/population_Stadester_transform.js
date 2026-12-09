global.population_Stadester_transform = class {
	static delta_population_density_folder = `${h3}/delta_population_density/`;
	static delta_rural_population_folder = `${h3}/delta_rural_population/`;
	static delta_total_population_folder = `${h3}/delta_total_population/`;
	static delta_urban_population_folder = `${h3}/delta_urban_population/`;
	static stadester_root_folder = `${h3}/population_Stadester.transform/stadester/`;
	static stadester_final_folder = `${h3}/population_Stadester.transform/stadester/`;
	
	/**
	 * Builds contiguous [predecessor, target...] runs for requested years so single-year or
	 * non-contiguous invocations compute deltas strictly against each year's immediate canonical predecessor.
	 *
	 * @param {Array<number>} arg0_target_years
	 * @param {Function} arg1_input_fn
	 * @param {string} arg2_output_folder
	 * @param {string} arg3_prefix
	 * @param {boolean} arg4_overwrite
	 * @returns {Array<Array<number>>}
	 */
	static _buildContiguousDeltaRuns (arg0_target_years, arg1_input_fn, arg2_output_folder, arg3_prefix, arg4_overwrite) {
		//Convert from parameters
		let target_years = (arg0_target_years) ? arg0_target_years : [];
		let input_fn = arg1_input_fn;
		let output_folder = arg2_output_folder;
		let prefix = arg3_prefix;
		let overwrite = arg4_overwrite;

		//Declare local instance variables
		let canonical_years = (global.config?.defines?.NWM?.years) ?
			config.defines.NWM.years.slice().sort((a, b) => a - b) :
			((typeof landuse_HYDE !== "undefined" && Array.isArray(landuse_HYDE.sorted_hyde_years)) ?
				landuse_HYDE.sorted_hyde_years.slice().sort((a, b) => a - b) : []);
		let runs = [];
		let current_run = [];

		for (let i = 0; i < target_years.length; i++) {
			let yr = target_years[i];
			let canon_idx = canonical_years.indexOf(yr);
			let prev_yr = (canon_idx > 0) ? canonical_years[canon_idx - 1] : null;
			if (prev_yr === null) continue;

			let out_path = `${output_folder}${prefix}${yr}.png`;
			if (!overwrite && fs.existsSync(out_path)) continue;
			if (!fs.existsSync(input_fn(yr)) || !fs.existsSync(input_fn(prev_yr))) continue;

			if (current_run.length > 0 && current_run[current_run.length - 1] === prev_yr) {
				current_run.push(yr);
			} else {
				if (current_run.length >= 2) runs.push(current_run);
				current_run = [prev_yr, yr];
			}
		}
		if (current_run.length >= 2) runs.push(current_run);

		//Return statement
		return runs;
	}

	static async A_generateDeltaRasters (arg0_options) {
		//Convert from parameters
		let options = (arg0_options) ? arg0_options : {};

		//Declare local instance variables
		let hyde_years = (typeof landuse_HYDE !== "undefined" && typeof landuse_HYDE.getOverlappingYears === "function") ?
			landuse_HYDE.getOverlappingYears(null, options) :
			((options.years) ? options.years : landuse_HYDE.sorted_hyde_years);
		let overwrite = (options.overwrite !== undefined) ? options.overwrite : true;
		let velk = population_Velkscala;

		if (hyde_years.length === 0) {
			console.log("[population_Stadester_transform] Step A: No overlapping years; skipping delta series.");
			return;
		}

		let series_configs = [
			{
				folder: this.delta_population_density_folder,
				input_fn: (y) => `${velk.intermediate_popd_folder}population_density_${y}.png`,
				prefix: "delta_population_density_"
			},
			{
				folder: this.delta_rural_population_folder,
				input_fn: (y) => `${velk.input_rurc_folder}population_rural_${y}.png`,
				prefix: "delta_rural_population_"
			},
			{
				folder: this.delta_total_population_folder,
				input_fn: (y) => `${velk.input_popc_folder}population_${y}.png`,
				prefix: "delta_total_population_"
			},
			{
				folder: this.delta_urban_population_folder,
				input_fn: (y) => `${velk.input_urbc_folder}population_urban_${y}.png`,
				prefix: "delta_urban_population_"
			}
		];

		//Generate delta series for all folders
		for (let i = 0; i < series_configs.length; i++) {
			let cfg = series_configs[i];
			let runs = this._buildContiguousDeltaRuns(hyde_years, cfg.input_fn, cfg.folder, cfg.prefix, overwrite);
			for (let r = 0; r < runs.length; r++) {
				console.log(`Generating delta series for ${cfg.folder} (${runs[r].join(", ")}) ..`);
				await GeoPNG.generateDeltaSeries(cfg.folder, {
					concurrency: options.concurrency,
					input_format: "float32",
					input_format_function: cfg.input_fn,
					overwrite: overwrite,
					prefix: cfg.prefix,
					years: runs[r]
				});
			}
		}
	}
	
	static async processRasters (arg0_options) {
		//Convert from parameters
		let options = (arg0_options) ? arg0_options : {};
		
		//Initialise options
		if (!options.exclude) options.exclude = [];
		
		//Process rasters
		if (!options.exclude.includes("A")) await this.A_generateDeltaRasters(options);
	}
};

global.population_Velkscala_transform = global.population_Stadester_transform;