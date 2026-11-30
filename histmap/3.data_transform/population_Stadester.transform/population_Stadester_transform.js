global.population_Stadester_transform = class {
	static delta_population_density_folder = `${h3}/delta_population_density/`;
	static delta_rural_population_folder = `${h3}/delta_rural_population/`;
	static delta_total_population_folder = `${h3}/delta_total_population/`;
	static delta_urban_population_folder = `${h3}/delta_urban_population/`;
	static stadester_root_folder = `${h3}/population_Stadester.transform/stadester/`;
	static stadester_final_folder = `${h3}/population_Stadester.transform/stadester/`;
	
	static async A_generateDeltaRasters (arg0_options) {
		//Convert from parameters
		let options = (arg0_options) ? arg0_options : {};

		//Declare local instance variables
		let hyde_years = (typeof landuse_HYDE !== "undefined" && typeof landuse_HYDE.getOverlappingYears === "function") ?
			landuse_HYDE.getOverlappingYears(null, options) :
			((options.years) ? options.years : landuse_HYDE.sorted_hyde_years);
		let velk = population_Velkscala;

		if (hyde_years.length < 2) {
			console.log("[population_Stadester_transform] Step A: Fewer than 2 overlapping years; skipping delta series.");
			return;
		}

		let popd_years = hyde_years.filter((y) => fs.existsSync(`${velk.intermediate_popd_folder}population_density_${y}.png`));
		let rurc_years = hyde_years.filter((y) => fs.existsSync(`${velk.input_rurc_folder}population_rural_${y}.png`));
		let popc_years = hyde_years.filter((y) => fs.existsSync(`${velk.input_popc_folder}population_${y}.png`));
		let urbc_years = hyde_years.filter((y) => fs.existsSync(`${velk.input_urbc_folder}population_urban_${y}.png`));
		
		//Generate delta series for all folders
		if (popd_years.length >= 2) {
			console.log(`Generating delta series for ${this.delta_population_density_folder} ..`);
			await GeoPNG.generateDeltaSeries(this.delta_population_density_folder, {
				concurrency: options.concurrency,
				input_format: "float32",
				input_format_function: (y) => `${velk.intermediate_popd_folder}population_density_${y}.png`,
				overwrite: options.overwrite,
				prefix: "delta_population_density_",
				years: popd_years
			});
		}
		if (rurc_years.length >= 2) {
			console.log(`Generating delta series for ${this.delta_rural_population_folder} ..`);
			await GeoPNG.generateDeltaSeries(this.delta_rural_population_folder, {
				concurrency: options.concurrency,
				input_format: "float32",
				input_format_function: (y) => `${velk.input_rurc_folder}population_rural_${y}.png`,
				overwrite: options.overwrite,
				prefix: "delta_rural_population_",
				years: rurc_years
			});
		}
		if (popc_years.length >= 2) {
			console.log(`Generating delta series for ${this.delta_total_population_folder} ..`);
			await GeoPNG.generateDeltaSeries(this.delta_total_population_folder, {
				concurrency: options.concurrency,
				input_format: "float32",
				input_format_function: (y) => `${velk.input_popc_folder}population_${y}.png`,
				overwrite: options.overwrite,
				prefix: "delta_total_population_",
				years: popc_years
			});
		}
		if (urbc_years.length >= 2) {
			console.log(`Generating delta series for ${this.delta_urban_population_folder} ..`);
			await GeoPNG.generateDeltaSeries(this.delta_urban_population_folder, {
				concurrency: options.concurrency,
				input_format: "float32",
				input_format_function: (y) => `${velk.input_urbc_folder}population_urban_${y}.png`,
				overwrite: options.overwrite,
				prefix: "delta_urban_population_",
				years: urbc_years
			});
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