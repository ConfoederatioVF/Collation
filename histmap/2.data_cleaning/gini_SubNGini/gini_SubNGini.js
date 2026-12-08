global.gini_SubNGini = class { //[WIP] - Finish class body
	static bf = `${h1}/gini_SubNGini`;
	static input_subnational_raster = `${this.bf}/rast_adm1_gini_disp_1990_2023.tif`;
	static intermediate_subnational_masks_folder = `${h2}/gini_SubNGini/subnational_masks/`;
	static intermediate_subnational_rasters = `${h2}/gini_SubNGini/subnational_gini_rasters/`;
	static output_areal_json = `${this.intermediate_subnational_masks_folder}areal_metadata.json`;
	static output_areal_raster = `${this.intermediate_subnational_masks_folder}areal_masks.png`;
	static years = Array.getFilledDomain(1990, 2023);
	
	static async A_convertToPNGs (arg0_options) {
		let options = (arg0_options) ? arg0_options : {};
		let overwrite = (options.overwrite !== undefined) ? options.overwrite : true;
		let overlapping_years = (typeof landuse_HYDE !== "undefined" && typeof landuse_HYDE.getOverlappingYears === "function") ?
			landuse_HYDE.getOverlappingYears({ min: 1990, max: 2023 }, options) : this.years;
		let target_years = overwrite ? overlapping_years :
			overlapping_years.filter((y) => !fs.existsSync(`${this.intermediate_subnational_rasters}gini_${y}.png`));
		if (target_years.length === 0) {
			console.log("[gini_SubNGini] Step A: No overlapping/pending years in [1990, 2023]; skipping.");
			return [];
		}
		if (!fs.existsSync(this.intermediate_subnational_rasters))
			fs.mkdirSync(this.intermediate_subnational_rasters, { recursive: true });
		console.log(`- Converting SubNGini to rasters ...`);
		let res = await GeoTIFF.convertToPNGs(this.input_subnational_raster, `${this.intermediate_subnational_rasters}gini`, {
			...options,
			format: "float32",
			target_years: target_years,
			years: this.years
		});
		console.log(`- Finished converting Gini GeoTIFFs to rasters.`);
		return res;
	}
	
	static async B_generateArealMasks (arg0_options) {
		//Convert from parameters
		let options = (arg0_options) ? arg0_options : {};
		let overwrite = (options.overwrite !== undefined) ? options.overwrite : true;

		//Guard clauses
		if (!overwrite && fs.existsSync(this.output_areal_raster) && fs.existsSync(this.output_areal_json)) {
			console.log("[gini_SubNGini] Step B: Areal masks and metadata already exist; skipping.");
			return JSON.parse(fs.readFileSync(this.output_areal_json, "utf8"));
		}

		//Declare local instance variables
		let overlapping_years = (typeof landuse_HYDE !== "undefined" && typeof landuse_HYDE.getOverlappingYears === "function") ?
			landuse_HYDE.getOverlappingYears({ min: 1990, max: 2023 }, options) : this.years;
		if (overlapping_years.length === 0) {
			console.log("[gini_SubNGini] Step B: No overlapping years in [1990, 2023]; skipping.");
			return null;
		}
		let input_prefix = `${this.intermediate_subnational_rasters}gini_`;
		let output_prefix = this.output_areal_raster.replace("_masks.png", "").replace(".png", "");
		if (!fs.existsSync(this.intermediate_subnational_masks_folder))
			fs.mkdirSync(this.intermediate_subnational_masks_folder, { recursive: true });
		
		//Return statement
		return GeoPNG.shatter(input_prefix, output_prefix, {
			years: overlapping_years
		});
	}
	
	static async processRasters (arg0_options) {
		//Convert from parameters
		let options = (arg0_options) ? arg0_options : {};
		
		//Initialise options
		if (!options.exclude) options.exclude = [];
		
		//1. Convert to intermediate_subnational_rasters
		if (!options.exclude.includes("A"))
			await this.A_convertToPNGs(options);
		if (!options.exclude.includes("B"))
			await this.B_generateArealMasks(options);
	}
};