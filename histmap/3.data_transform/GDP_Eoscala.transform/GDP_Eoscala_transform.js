global.GDP_Eoscala_transform = class {
	static delta_GDP_nominal_folder = `${h3}/delta_GDP_nominal/`;
	static delta_GDP_pc_folder = `${h3}/delta_GDP_pc/`;
	static delta_GDP_PPP_folder = `${h3}/delta_GDP_PPP/`;
	static delta_GDP_PPP_pc_folder = `${h3}/delta_GDP_PPP_pc/`;
	
	static async A_generateDeltaRasters (arg0_options) {
		//Convert from parameters
		let options = (arg0_options) ? arg0_options : {};

		//Declare local instance variables
		let hyde_years = (typeof landuse_HYDE !== "undefined" && typeof landuse_HYDE.getOverlappingYears === "function") ?
			landuse_HYDE.getOverlappingYears(null, options) :
			((options.years) ? options.years : landuse_HYDE.sorted_hyde_years);
		if (hyde_years.length < 2) {
			console.log("[GDP_Eoscala_transform] Step A: Fewer than 2 overlapping years; skipping delta series.");
			return;
		}

		let gdp_nominal_years = hyde_years.filter((y) => fs.existsSync(`${GDP_pc.intermediate_gdp_scaled_to_national}GDP_${y}.png`));
		let gdp_pc_years = hyde_years.filter((y) => fs.existsSync(`${GDP_pc.output_gdp_pc_folder}GDP_pc_${y}.png`));
		let gdp_ppp_years = hyde_years.filter((y) => fs.existsSync(`${GDP_PPP_pc.intermediate_gdp_ppp_scaled_to_national}GDP_PPP_${y}.png`));
		let gdp_ppp_pc_years = hyde_years.filter((y) => fs.existsSync(`${GDP_PPP_pc.output_gdp_ppp_pc_folder}GDP_PPP_pc_${y}.png`));
		
		//Generate delta series for all folders
		if (gdp_nominal_years.length >= 2) {
			console.log(`Generating delta series for ${this.delta_GDP_nominal_folder} ..`);
			await GeoPNG.generateDeltaSeries(this.delta_GDP_nominal_folder, {
				concurrency: options.concurrency,
				input_format: "float32",
				input_format_function: (y) => `${GDP_pc.intermediate_gdp_scaled_to_national}GDP_${y}.png`,
				overwrite: options.overwrite,
				prefix: "delta_GDP_",
				years: gdp_nominal_years
			});
		}
		if (gdp_pc_years.length >= 2) {
			console.log(`Generating delta series for ${this.delta_GDP_pc_folder} ..`);
			await GeoPNG.generateDeltaSeries(this.delta_GDP_pc_folder, {
				concurrency: options.concurrency,
				input_format: "float32",
				input_format_function: (y) => `${GDP_pc.output_gdp_pc_folder}GDP_pc_${y}.png`,
				overwrite: options.overwrite,
				prefix: "delta_GDP_pc_",
				years: gdp_pc_years
			});
		}
		if (gdp_ppp_years.length >= 2) {
			console.log(`Generating delta series for ${this.delta_GDP_PPP_folder} ..`);
			await GeoPNG.generateDeltaSeries(this.delta_GDP_PPP_folder, {
				concurrency: options.concurrency,
				input_format: "float32",
				input_format_function: (y) => `${GDP_PPP_pc.intermediate_gdp_ppp_scaled_to_national}GDP_PPP_${y}.png`,
				overwrite: options.overwrite,
				prefix: "delta_GDP_PPP_",
				years: gdp_ppp_years
			});
		}
		if (gdp_ppp_pc_years.length >= 2) {
			console.log(`Generating delta series for ${this.delta_GDP_PPP_pc_folder} ..`);
			await GeoPNG.generateDeltaSeries(this.delta_GDP_PPP_pc_folder, {
				concurrency: options.concurrency,
				input_format: "float32",
				input_format_function: (y) => `${GDP_PPP_pc.output_gdp_ppp_pc_folder}GDP_PPP_pc_${y}.png`,
				overwrite: options.overwrite,
				prefix: "delta_GDP_PPP_pc_",
				years: gdp_ppp_pc_years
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