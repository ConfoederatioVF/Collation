global.births_deaths_Kummu = class {
	static bf = `${h2}/births_deaths_Kummu/`;
	static input_births_raster = `${h1}/births_deaths_Kummu/raster_birth_rate_2000_2019.tif`;
	static input_deaths_raster = `${h1}/births_deaths_Kummu/raster_death_rate_2000_2019.tif`;
	static intermediate_births_folder = `${this.bf}/subnational_birth_rasters/`;
	static intermediate_deaths_folder = `${this.bf}/subnational_death_rasters/`;
	static intermediate_birthrate_folder = `${this.bf}/subnational_birth_masks/`;
	static intermediate_deathrate_folder = `${this.bf}/subnational_death_masks/`;
	static output_births_folder = `${this.bf}/output_birth_rasters/`;
	static output_deaths_folder = `${this.bf}/output_death_rasters/`;
	static scalar = 1000; //Birth and death rates are measured per 1000
	static years = Array.getFilledDomain(2000, 2019);
	
	/**
	 * Converts raw births and deaths GeoTIFF files into individual yearly float32 PNG raster steps.
	 *
	 * @returns {Promise<void>}
	 */
	static async A_convertToPNGs (arg0_options) {
		let options = (arg0_options) ? arg0_options : {};
		let overwrite = (options.overwrite !== undefined) ? options.overwrite : true;
		let target_years = (typeof landuse_HYDE !== "undefined" && typeof landuse_HYDE.getOverlappingYears === "function") ?
			landuse_HYDE.getOverlappingYears({ min: 2000, max: 2019 }, options) : this.years;
		let pending_years = overwrite ? target_years : target_years.filter((y) =>
			!GeoPNG.isValidOutputRaster(`${this.intermediate_births_folder}births_${y}.png`) ||
			!GeoPNG.isValidOutputRaster(`${this.intermediate_deaths_folder}deaths_${y}.png`)
		);
		if (pending_years.length === 0) {
			console.log("[births_deaths_Kummu] Step A: No overlapping/pending years in [2000, 2019]; skipping.");
			return;
		}
		console.log(`- Converting births GeoTIFF to rasters ...`);
		await GeoTIFF.convertToPNGs(this.input_births_raster, `${this.intermediate_births_folder}births`, {
			...options,
			format: "float32",
			target_years: pending_years,
			years: this.years
		});
		console.log(`- Converting deaths GeoTIFF to rasters ...`);
		await GeoTIFF.convertToPNGs(this.input_deaths_raster, `${this.intermediate_deaths_folder}deaths`, {
			...options,
			format: "float32",
			target_years: pending_years,
			years: this.years
		});
		
		console.log(`- Finished processing GeoTIFFs to rasters.`);
	}
	
	/**
	 * Shatters temporal birth and death rate rasters into unique spatial-temporal areal mask partitions.
	 * Writes mask rasters to `_masks.png` and trace histories to `_metadata.json`.
	 *
	 * @returns {Promise<Object>} An object containing metadata tracking lineage for births and deaths.
	 */
	static async B_generateArealMasks (arg0_options) {
		//Convert from parameters
		let options = (arg0_options) ? arg0_options : {};
		let overwrite = (options.overwrite !== undefined) ? options.overwrite : true;

		//Guard clauses
		if (!overwrite &&
			GeoPNG.isValidOutputRaster(`${this.intermediate_birthrate_folder}births_masks.png`) &&
			GeoPNG.isValidOutputRaster(`${this.intermediate_deathrate_folder}deaths_masks.png`)) {
			console.log("[births_deaths_Kummu] Step B: Areal masks already exist; skipping.");
			return null;
		}

		//Declare local instance variables
		let target_years = (typeof landuse_HYDE !== "undefined" && typeof landuse_HYDE.getOverlappingYears === "function") ?
			landuse_HYDE.getOverlappingYears({ min: 2000, max: 2019 }, options) : this.years;
		if (target_years.length === 0) {
			console.log("[births_deaths_Kummu] Step B: No overlapping years in [2000, 2019]; skipping.");
			return null;
		}
		let births_input_prefix = `${this.intermediate_births_folder}births_`;
		let births_output_prefix = `${this.intermediate_birthrate_folder}births`;
		let deaths_input_prefix = `${this.intermediate_deaths_folder}deaths_`;
		let deaths_output_prefix = `${this.intermediate_deathrate_folder}deaths`;
		
		console.log(`- Shattering subnational births rasters into areal masks ..`);
		let births_metadata = await GeoPNG.shatter(births_input_prefix, births_output_prefix, {
			years: target_years
		});
		
		console.log(`- Shattering subnational deaths rasters into areal masks ..`);
		let deaths_metadata = await GeoPNG.shatter(deaths_input_prefix, deaths_output_prefix, {
			years: target_years
		});
		
		//Return statement
		return {
			births: births_metadata,
			deaths: deaths_metadata
		};
	}
	
	/**
	 * Computes and outputs absolute birth and death count rasters using true gridcell population data.
	 * Formulates output values as: (rate / scalar) * population.
	 *
	 * @returns {Promise<void>}
	 */
	static async C_generateOutputRasters (arg0_options) {
		let options = (arg0_options) ? arg0_options : {};
		let overwrite = (options.overwrite !== undefined) ? options.overwrite : true;
		let years_list = (typeof landuse_HYDE !== "undefined" && typeof landuse_HYDE.getOverlappingYears === "function") ?
			landuse_HYDE.getOverlappingYears({ min: 2000, max: 2019 }, options) : this.years;
		if (years_list.length === 0) {
			console.log("[births_deaths_Kummu] Step C: No overlapping years in [2000, 2019]; skipping.");
			return;
		}
		let scalar_val = this.scalar;
		
		for (let i = 0; i < years_list.length; i++) {
			let current_year = years_list[i];
			let birth_output_path = `${this.output_births_folder}births_${current_year}.png`;
			let death_output_path = `${this.output_deaths_folder}deaths_${current_year}.png`;
			if (!overwrite && GeoPNG.isValidOutputRaster(birth_output_path) && GeoPNG.isValidOutputRaster(death_output_path)) continue;

			let local_births_path = `${this.intermediate_births_folder}births_${current_year}.png`;
			let local_deaths_path = `${this.intermediate_deaths_folder}deaths_${current_year}.png`;
			if (!fs.existsSync(local_births_path) || !fs.existsSync(local_deaths_path)) continue;

			let local_stadester_path = (global.population_Velkscala?.input_popc_folder) ?
				`${population_Velkscala.input_popc_folder}population_${current_year}.png` :
				`${population_Stadester.input_popc_folder}stadester_population_${current_year}.png`;
			if (!fs.existsSync(local_stadester_path) && typeof population_Stadester !== "undefined")
				local_stadester_path = `${population_Stadester.input_popc_folder}stadester_population_${current_year}.png`;
			if (!fs.existsSync(local_stadester_path)) {
				console.warn(`[WARN] Missing Stadestér/Velkscala population raster for Kummu year ${current_year}. Skipping.`);
				continue;
			}
			
			let local_stadester_popc_raster = GeoPNG.loadNumberRasterImage(local_stadester_path, {
				format: "float32"
			});
			
			let local_births_raster = GeoPNG.loadNumberRasterImage(local_births_path, {
				format: "float32"
			});
			let local_deaths_raster = GeoPNG.loadNumberRasterImage(local_deaths_path, {
				format: "float32"
			});
			
			console.log(`- Generating absolute subnational output rasters for ${current_year} ..`);
			
			//Write out the absolute yearly births raster
			GeoPNG.saveNumberRasterImage({
				file_path: birth_output_path,
				format: "float32",
				width: local_stadester_popc_raster.width,
				height: local_stadester_popc_raster.height,
				function: function (local_index) {
					let population_val = local_stadester_popc_raster.data[local_index];
					let rate_val = local_births_raster.data[local_index];
					
					//Calculates absolute count: (rate / 1000) * total population
					return (rate_val / scalar_val) * population_val;
				}
			});
			
			//Write out the absolute yearly deaths raster
			GeoPNG.saveNumberRasterImage({
				file_path: death_output_path,
				format: "float32",
				width: local_stadester_popc_raster.width,
				height: local_stadester_popc_raster.height,
				function: function (local_index) {
					let population_val = local_stadester_popc_raster.data[local_index];
					let rate_val = local_deaths_raster.data[local_index];
					
					//Calculates absolute count: (rate / 1000) * total population
					return (rate_val / scalar_val) * population_val;
				}
			});
			await Blacktraffic.yield();
		}
	}
	
	/**
	 * Standard interface method to run the entire processing pipeline sequentially unless stages are specifically bypassed.
	 *
	 * @param {Object} [arg0_options] - Execution configuration parameters.
	 *  @param {string[]} [arg0_options.exclude=[]] - List of step keys to bypass (e.g. ["A", "B"]).
	 *
	 * @returns {Promise<void>}
	 */
	static async processRasters (arg0_options) {
		//Convert from parameters
		let options = (arg0_options) ? arg0_options : {};
		
		//Initialise options
		if (!options.exclude) options.exclude = [];
		
		//Execute steps sequentially unless skipped
		if (!options.exclude.includes("A")) await this.A_convertToPNGs(options);
		//[WIP] - Remove deadweight - if (!options.exclude.includes("B")) await this.B_generateArealMasks(options); //This doesn't actually make sense, since these rasters are disaggregated
		if (!options.exclude.includes("C")) await this.C_generateOutputRasters(options);
	}
};