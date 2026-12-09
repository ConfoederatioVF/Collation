global.age_sex_WorldPop = class {
	static _raster_files_cache = null;
	static input_rasters = `${h1}/age_sex_WorldPop/geotiff/`;
	static output_rasters = `${h1}/age_sex_WorldPop/rasters/`;

	/**
	 * Resolves the WorldPop cohort PNG raster path on disk for a target year, preferring the exact year
	 * (including 2026+ if present) and falling back to 2025 (or latest valid <= 2025) when missing/corrupt.
	 * @alias age_sex_WorldPop.resolveWorldPopRasterPath
	 *
	 * @param {string} arg0_cohort
	 * @param {number|string} arg1_year
	 * @param {Object} [arg2_options]
	 *
	 * @returns {{ is_fallback: boolean, path: string, year: number }|null}
	 */
	static resolveWorldPopRasterPath (arg0_cohort, arg1_year, arg2_options) {
		//Convert from parameters
		let cohort = arg0_cohort;
		let year = parseInt(arg1_year);
		let options = (arg2_options) ? arg2_options : {};

		//Guard clauses
		if (!cohort || !Number.isFinite(year) || year < 2015) return null;
		if (!fs.existsSync(this.output_rasters)) return null;

		//Declare local instance variables
		if (!this._raster_files_cache || options.refresh_cache === true) {
			try {
				this._raster_files_cache = fs.readdirSync(this.output_rasters);
			} catch (e) {
				this._raster_files_cache = [];
			}
		}
		let wp_files = this._raster_files_cache;
		let validateWorldPopFile = (p) => {
			try {
				if (!p || !fs.existsSync(p) || fs.statSync(p).size < 1000000) return false;
				if (typeof GeoPNG !== "undefined" && typeof GeoPNG.isValidRaster === "function" && !GeoPNG.isValidRaster(p))
					return false;
				return true;
			} catch (e) {
				return false;
			}
		};
		let getPathForYear = (cand_yr) => {
			let rx = new RegExp(`(?:^|_)${cohort}_${cand_yr}(?:_.*)?\\.png$`);
			let found = [];
			for (let i = 0; i < wp_files.length; i++) {
				if (rx.test(wp_files[i])) found.push(`${this.output_rasters}${wp_files[i]}`);
			}
			found.push(`${this.output_rasters}global_${cohort}_${cand_yr}.png`);
			return found;
		};

		if (typeof landuse_HYDE !== "undefined" && typeof landuse_HYDE.resolveFallbackRasterPath === "function") {
			return landuse_HYDE.resolveFallbackRasterPath(year, getPathForYear, {
				...options,
				fallback_year: (options.fallback_year !== undefined) ? options.fallback_year : 2025,
				max_empirical_year: (options.max_empirical_year !== undefined) ? options.max_empirical_year : 2025,
				min_year: 2015,
				validate_fn: validateWorldPopFile
			});
		}

		let exact_candidates = getPathForYear(year);
		for (let i = 0; i < exact_candidates.length; i++)
			if (validateWorldPopFile(exact_candidates[i]))
				return { is_fallback: false, path: exact_candidates[i], year: year };

		return null;
	}
	
	static async A_convertToPNGs (arg0_options) {
		//Convert from parameters
		let options = (arg0_options) ? arg0_options : {};
		let overwrite = (options.overwrite !== undefined) ? options.overwrite : true;

		//Declare local instance variables
		let needs_unwpp_base = (typeof landuse_HYDE !== "undefined" && typeof landuse_HYDE.getOverlappingYears === "function") ?
			landuse_HYDE.getOverlappingYears({ min: 1751, max: 2026 }, options).length > 0 : true;
		let needs_2025_fallback = (typeof landuse_HYDE !== "undefined" && typeof landuse_HYDE.getOverlappingYears === "function") ?
			landuse_HYDE.getOverlappingYears({ min: 2026 }, options).length > 0 : true;
		let anchors = [];
		if (needs_unwpp_base) anchors.push(2015, 2016);
		if (needs_2025_fallback) anchors.push(2025);
		let target_years = (typeof landuse_HYDE !== "undefined" && typeof landuse_HYDE.getOverlappingYears === "function") ?
			landuse_HYDE.getOverlappingYears({ min: 2015 }, {
				...options,
				force_anchors: anchors.length > 0,
				include_anchors: anchors
			}) : Array.getFilledDomain(2015, 2025);
		if (target_years.length === 0) {
			console.log("[age_sex_WorldPop] Step A: No overlapping years in [2015+] (nor anchors needed); skipping.");
			return;
		}
		let target_set = new Set(target_years);
		let all_files = await File.getAllFiles(this.input_rasters);
		
		//Iterate over all_files
		for (let i = 0; i < all_files.length; i++) {
			let local_basename = path.basename(all_files[i]);
			
			if (local_basename.endsWith(".tif")) {
				let yr_match = local_basename.match(/_(\d{4})_/);
				if (yr_match && !target_set.has(parseInt(yr_match[1], 10))) continue;
				let local_output_file = `${this.output_rasters}/${local_basename.replace(".tif", ".png")}`;
				if (!overwrite && fs.existsSync(local_output_file)) continue;
				
				await GeoTIFF.convertToPNG(all_files[i], local_output_file, { 
					format: "float32",
					ignore_values: [-99999]
				});
			}
		}
		this._raster_files_cache = null;
	}
	
	static async processRasters (arg0_options) {
		//Convert from parameters
		let options = (arg0_options) ? arg0_options : {};
		
		//Initialise options
		if (!options.exclude) options.exclude = [];
		
		//Convert to PNGs
		if (!options.exclude.includes("A")) await this.A_convertToPNGs(options);
	}
};