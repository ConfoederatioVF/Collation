global.landuse_HYDE = class {
	static _cache_mcevedy_annual_sums;
	static _cache_mcevedy_obj;
	static _hollinger_available_years_cache = {};
	static bf = `${h2}/landuse_HYDE/`;
	static hollinger_indicator_map = {
		"conv_rangeland": "conv_rangeland",
		"cropland": "cropland",
		"grazing": "grazing",
		"ir_norice": "ir_norice",
		"ir_rice": "ir_rice",
		"pasture": "pasture",
		"rangeland": "rangeland",
		"rf_norice": "rf_norice",
		"rf_rice": "rf_rice",
		"shifting": "shifting",
		"tot_irri": "tot_irri",
		"tot_rainfed": "tot_rainfed",
		"tot_rice": "tot_rice",
		"uopp_": "uopp"
	};
	static hollinger_landuse_folder = `${h1}/landuse_Hollinger/landuse/3.rasters/`;
	static hyde_dictionary = {
		//LU (Land Use)
		"conv_rangeland": "Converted Rangeland (km^2/cell)",
		"cropland": "Cropland (km^2/cell)",
		"grazing": "Grazing Land (km^2/cell)",
		"ir_norice": "Irrigated Non-Rice Cropland (km^2/cell)",
		"ir_rice": "Irrigated Rice Cropland (km^2/cell)",
		"pasture": "Pasture Area (km^2/cell)",
		"rangeland": "Rangeland Area (km^2/cell)",
		"rf_norice": "Rainfed Non-Rice Cropland (km^2/cell)",
		"rf_rice": "Rice Cropland (km^2/cell)",
		"shifting": "Manual Weight Changes (Unknown)",
		"tot_irri": "Irrigated Area (km^2/cell)",
		"tot_rainfed": "Rainfed Non-Rice Cropland (km^2)",
		"tot_rice": "Rice Cropland (km^2)",
		
		//POP (Demographics)
		"popc_": "Total Population (pop/cell)",
		"popd_": "Population Density (pop/km^2)",
		"rurc_": "Rural Population (pop/cell)",
		"uopp_": "Built-Up Area (km^2/cell)",
		"urbc_": "Urban Population (pop/cell)"
	};
	static hyde_original_years = [
		//1000-year intervals
		-10000, -9000, -8000, -7000, -6000, -5000, -4000, -3000, -2000, -1000,
		
		//100-year intervals
		0, 100, 200, 300, 400, 500, 600, 700, 800, 900, 1000, 1100, 1200, 1300, 1400, 1500, 1600, 1700,
		
		//10-year intervals
		1710, 1720, 1730, 1740, 1750, 1760, 1770, 1780, 1790, 1800, 1810, 1820, 1830, 1840, 1850, 1860, 1870, 1880, 1890, 1900, 1910, 1920, 1930, 1940, 1950,
		
		//1-year intervals
		1951, 1952, 1953, 1954, 1955, 1956, 1957, 1958, 1959, 1960, 1961, 1962, 1963, 1964, 1965, 1966, 1967, 1968, 1969, 1970, 1971, 1972, 1973, 1974, 1975, 1976, 1977, 1978, 1979, 1980, 1981, 1982, 1983, 1984, 1985, 1986, 1987, 1988, 1989, 1990, 1991, 1992, 1993, 1994, 1995, 1996, 1997, 1998, 1999, 2000, 2001, 2002, 2003, 2004, 2005, 2006, 2007, 2008, 2009, 2010, 2011, 2012, 2013, 2014, 2015, 2016, 2017, 2018, 2019, 2020, 2021, 2022, 2023, 2024, 2025
	];
	static hyde_population_keys = ["popc_", "popd_", "rurc_", "urbc_"];
	
	/**
	 * Ensures `config.defines.NWM.years` is loaded from `common/defines/nwm_defines.json5`.
	 * @alias landuse_HYDE._ensureNWMDefines
	 *
	 * @returns {Array<number>}
	 */
	static _ensureNWMDefines () {
		//Declare local instance variables
		let local_fs = global.fs || require("fs");
		let local_json5 = global.JSON5 || require("json5");
		let local_path = global.path || require("path");

		if (!global.config) global.config = {};
		if (!config.defines) config.defines = {};
		if (config.defines.NWM && Array.isArray(config.defines.NWM.years))
			return config.defines.NWM.years;

		let candidate_paths = [];
		if (global.main_dir)
			candidate_paths.push(local_path.join(global.main_dir, "common", "defines", "nwm_defines.json5"));
		if (typeof __dirname !== "undefined")
			candidate_paths.push(local_path.resolve(__dirname, "../../../common/defines/nwm_defines.json5"));
		candidate_paths.push(local_path.join(process.cwd(), "common", "defines", "nwm_defines.json5"));

		for (let i = 0; i < candidate_paths.length; i++)
			if (local_fs.existsSync(candidate_paths[i])) {
				try {
					let parsed = local_json5.parse(local_fs.readFileSync(candidate_paths[i], "utf8"));
					if (parsed && Array.isArray(parsed.years)) {
						config.defines.NWM = parsed;
						return parsed.years;
					}
				} catch (e) {
					console.error("[landuse_HYDE] Failed to parse common/defines/nwm_defines.json5:", e);
				}
			}

		//Return statement
		return [];
	}

	static get hyde_years () {
		//Declare local instance variables
		let nwm_years = this._ensureNWMDefines();

		//Return statement
		return (nwm_years.length > 0) ? nwm_years.slice() : this.hyde_original_years.slice();
	}

	static get sorted_hyde_years () {
		//Return statement
		return this.hyde_years.slice().sort((a, b) => a - b);
	}

	/**
	 * Resolves the ascending, deduplicated intersection between canonical NWM years,
	 * optional caller-supplied `options.years`, and a sub-model's domain.
	 * @alias landuse_HYDE.getOverlappingYears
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
		let overwrite = (options.overwrite !== undefined) ? options.overwrite : true;

		if (!overwrite &&
			GeoPNG.isValidOutputRaster(`${this.intermediate_rasters_mcevedy}popc_${year}.png`) &&
			GeoPNG.isValidOutputRaster(`${this.intermediate_rasters_mcevedy}urbc_${year}.png`) &&
			GeoPNG.isValidOutputRaster(`${this.intermediate_rasters_mcevedy}rurc_${year}.png`)) {
			return;
		}

		//Delegate to NWM when loaded
		if (global.NWM && typeof NWM.getOverlappingYears === "function")
			return NWM.getOverlappingYears(domain, options);

		//Declare local instance variables
		let nwm_raw = this._ensureNWMDefines();
		let nwm_years = (nwm_raw.length > 0 ? nwm_raw : this.hyde_original_years).slice().sort((a, b) => a - b);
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
	 * Resolves the raster path for a given year, preferring the exact year file if valid on disk,
	 * and falling back to a bounded empirical raster (defaulting to 2025 for 2026+) when missing.
	 * @alias landuse_HYDE.resolveFallbackRasterPath
	 *
	 * @param {number|string} arg0_year
	 * @param {Function} arg1_path_fn - `(yr) => string | Array<string> | null`
	 * @param {Object} [arg2_options]
	 *  @param {boolean} [arg2_options.allow_past_fallback=false]
	 *  @param {Array<number>} [arg2_options.candidate_years]
	 *  @param {number} [arg2_options.fallback_year=2025]
	 *  @param {number} [arg2_options.max_empirical_year=2025]
	 *  @param {number} [arg2_options.min_year=-Infinity]
	 *  @param {Function} [arg2_options.validate_fn]
	 *
	 * @returns {{ path: string, year: number, is_fallback: boolean }|null}
	 */
	static resolveFallbackRasterPath (arg0_year, arg1_path_fn, arg2_options) {
		//Convert from parameters
		let year = parseInt(arg0_year);
		let path_fn = arg1_path_fn;
		let options = (arg2_options) ? arg2_options : {};

		//Delegate to NWM when loaded
		if (global.NWM && typeof NWM.resolveFallbackRasterPath === "function")
			return NWM.resolveFallbackRasterPath(year, path_fn, options);

		//Initialise options
		let allow_past_fallback = Boolean(options.allow_past_fallback);
		let candidate_years = Array.isArray(options.candidate_years) ? options.candidate_years : null;
		let fallback_year = (options.fallback_year !== undefined) ? options.fallback_year : 2025;
		let max_empirical_year = (options.max_empirical_year !== undefined) ? options.max_empirical_year : fallback_year;
		let min_year = (options.min_year !== undefined) ? options.min_year : -Infinity;
		let validate_fn = (typeof options.validate_fn === "function") ? options.validate_fn : ((p) => {
			try {
				return Boolean(p && fs.existsSync(p) && fs.statSync(p).size > 0);
			} catch (e) {
				return false;
			}
		});

		//Guard clauses
		if (!Number.isFinite(year) || year < min_year || typeof path_fn !== "function")
			return null;

		let checkYear = (yr) => {
			let candidates = path_fn(yr);
			let list = Array.isArray(candidates) ? candidates : [candidates];
			for (let i = 0; i < list.length; i++) {
				let cand = list[i];
				if (cand && validate_fn(cand)) return cand;
			}
			return null;
		};

		//1. Exact year always wins if valid on disk
		let exact = checkYear(year);
		if (exact) {
			//Return statement
			return { is_fallback: false, path: exact, year: year };
		}

		//2. Fallback for years exceeding the empirical raw dataset ceiling (e.g. 2026+ -> 2025) or when explicitly allowed
		if (year > Math.min(fallback_year, max_empirical_year) || allow_past_fallback === true) {
			if (fallback_year >= min_year && fallback_year <= year) {
				let fb = checkYear(fallback_year);
				if (fb) {
					//Return statement
					return { is_fallback: true, path: fb, year: fallback_year };
				}
			}

			let upper = Math.min(year - 1, max_empirical_year);
			if (candidate_years) {
				let sorted_cands = candidate_years.slice().map(Number).filter(Number.isFinite).sort((a, b) => b - a);
				for (let i = 0; i < sorted_cands.length; i++) {
					let cand_yr = sorted_cands[i];
					if (cand_yr > upper || cand_yr < min_year) continue;
					let cand_path = checkYear(cand_yr);
					if (cand_path) {
						//Return statement
						return { is_fallback: true, path: cand_path, year: cand_yr };
					}
				}
			} else {
				let lower = Math.max(min_year, max_empirical_year - 35);
				for (let cand_yr = upper; cand_yr >= lower; cand_yr--) {
					let cand_path = checkYear(cand_yr);
					if (cand_path) {
						//Return statement
						return { is_fallback: true, path: cand_path, year: cand_yr };
					}
				}
			}
		}

		//Return statement
		return null;
	}
	
	static input_mcevedy_json = `${h2}/landuse_HYDE/config/mcevedy_data.json`;
	static input_raster_mcevedy = `${h2}/landuse_HYDE/config/mcevedy_subdivisions.png`;
	static input_rasters_equirectangular = `${h1}/landuse_HYDE3.5/`;
	static intermediate_rasters_equirectangular = `${h2}/landuse_HYDE/rasters/`;
	static intermediate_rasters_mcevedy = `${h2}/landuse_HYDE/rasters_mcevedy/`;
	static intermediate_rasters_scaled_to_global = `${h2}/landuse_HYDE/rasters_scaled_to_global/`;
	
	static async _checkGlobalPopulation () {
		//Declare local instance variables
		let hyde_years = this.getOverlappingYears({ min: -10000, max: 1500 });
		
		//Iterate over all hyde_years before 1500AD and clamp them
		for (let i = 0; i < hyde_years.length; i++) {
			let local_path = `${this.intermediate_rasters_scaled_to_global}/popc_${hyde_years[i]}.png`;
			if (!fs.existsSync(local_path)) continue;
			await new Promise((resolve, reject) => {
				setImmediate(() => {
					try {
						console.log(`Global population for ${this._getHYDEYearName(hyde_years[i])}:`, String.formatNumber(
							GeoPNG.getImageSum(local_path, {
								format: "float32"
							})
						));
						resolve();
					} catch (err) {
						reject(err);
					}
				});
			});
		}
	}
	
	/**
	 * @param {number|string} arg0_year
	 *
	 * @returns {string}
	 */
	static _getHYDEYearName (arg0_year) {
		//Convert from parameters
		let year = parseInt(arg0_year);
		
		//Return statement
		return `${Math.abs(year)}${(year >= 0) ? "AD" : "BC"}`;
	}
	
	static async A_convertToPNGs (arg0_input_folder, arg1_output_folder, arg2_options) {
		//Convert from parameters
		let input_folder = arg0_input_folder;
		let output_folder = arg1_output_folder;
		let options = arg2_options ? arg2_options : {};
		
		//Initialise options
		if (!options.format) options.format = "float32";
		
		//Declare local instance variables
		let extractor_js = path.join(input_folder, "extract_hyde35.js");
		let extractor_py = path.join(input_folder, "extract_hyde35.py");
		
		if (fs.existsSync(extractor_js)) {
			console.log(`[landuse_HYDE] Executing Node NetCDF-4 extractor (population-only): ${extractor_js} ...`);
			let { extractAllHyde } = require(extractor_js);
			await extractAllHyde(input_folder, output_folder, options);
			return;
		}
		if (fs.existsSync(extractor_py)) {
			console.log(`[landuse_HYDE] Executing legacy NetCDF-4 extractor: ${extractor_py} ...`);
			await Blacktraffic.Python_run(extractor_py);
			return;
		}
		
		let all_input_files = await File.getAllFiles(input_folder);
		
		//Iterate over all_input_files
		for (let i = 0; i < all_input_files.length; i++) {
			let current_path = all_input_files[i];
			
			//Use the promise-based lstat
			let stats = await fs.promises.lstat(current_path);
			
			if (stats.isDirectory()) {
				console.log(`Parsing HYDE folder: ${current_path}`);
				
				//Await the recursive call so the folders are processed in order
				await this.A_convertToPNGs(current_path, output_folder, options);
			} else if (current_path.endsWith(".asc")) {
				//Extract filename without extension and build output path
				let local_file_name = path.basename(current_path, ".asc");
				let output_path = path.join(
					output_folder,
					`${local_file_name}.png`
				);
				console.log(`Converting: ${local_file_name}.asc`);
				
				//setImmediate wrapper
				await new Promise((resolve, reject) => {
					setImmediate(async () => {
						try {
							await GeoASC.convertToPNG(current_path, output_path, options);
							resolve();
						} catch (err) {
							reject(err);
						}
					});
				});
			}
		}
	}
	
	/**
	 * Returns an in-memory or on-disk number raster for any HYDE variable and year.
	 * If the exact year exists on disk, loads and returns it.
	 * If not, finds the surrounding anchor years in hyde_original_years and linearly interpolates.
	 * @alias landuse_HYDE.getInterpolatedRaster
	 * 
	 * @param {string} arg0_key - e.g. "cropland", "grazing", "conv_rangeland"
	 * @param {number} arg1_year - Target year e.g. -3500
	 * @param {Object} [arg2_options]
	 * 
	 * @returns {Object} GeoPNG raster object { data: Float32Array, height: 2160, width: 4320 }
	 */
	/**
	 * Scans and caches sorted available years for a Hollinger land-use indicator directory.
	 * @alias landuse_HYDE._getHollingerAvailableYears
	 *
	 * @param {string} arg0_indicator_key
	 *
	 * @returns {Array<number>}
	 */
	static _getHollingerAvailableYears (arg0_indicator_key) {
		//Convert from parameters
		let key = arg0_indicator_key;

		//Delegate to landuse_Hollinger when loaded
		if (global.landuse_Hollinger && typeof landuse_Hollinger.getAvailableLandUseYears === "function")
			return landuse_Hollinger.getAvailableLandUseYears(key);

		//Guard clauses
		let folder_name = this.hollinger_indicator_map[key];
		if (!folder_name) return [];
		if (this._hollinger_available_years_cache[key])
			return this._hollinger_available_years_cache[key];

		//Declare local instance variables
		let folder_path = `${this.hollinger_landuse_folder}${folder_name}/`;
		let prefix_escaped = key.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
		let regex = new RegExp(`^${prefix_escaped}(\\d+)(AD|BC)\\.png$`);
		let years = [];

		if (fs.existsSync(folder_path)) {
			let files = fs.readdirSync(folder_path);
			for (let i = 0; i < files.length; i++) {
				let match = files[i].match(regex);
				if (match) {
					let num = parseInt(match[1]);
					years.push((match[2] === "BC") ? -num : num);
				}
			}
		}

		years.sort((a, b) => a - b);
		this._hollinger_available_years_cache[key] = years;

		//Return statement
		return years;
	}

	/**
	 * Resolves the raster file path for any land-use or HYDE population indicator and year.
	 * Land-use indicators resolve directly to Hollinger (`landuse_Hollinger/landuse/3.rasters/`),
	 * snapping to the nearest available Hollinger year if an arbitrary year is missing on disk.
	 * @alias landuse_HYDE.getLandUseRasterPath
	 *
	 * @param {string} arg0_key
	 * @param {number|string} arg1_year
	 *
	 * @returns {string}
	 */
	static getLandUseRasterPath (arg0_key, arg1_year) {
		//Convert from parameters
		let key = arg0_key;
		let year = parseInt(arg1_year);

		//Declare local instance variables
		let folder_name = this.hollinger_indicator_map[key];

		//Function body
		if (folder_name || key === "uopp") {
			if (global.landuse_Hollinger && typeof landuse_Hollinger.getLandUseRasterPath === "function")
				return landuse_Hollinger.getLandUseRasterPath(key, year);
			if (!folder_name) folder_name = "uopp";
			let folder_path = `${this.hollinger_landuse_folder}${folder_name}/`;
			let exact_path = `${folder_path}${key}${this._getHYDEYearName(year)}.png`;

			try {
				if (fs.existsSync(exact_path) && fs.statSync(exact_path).size > 0)
					return exact_path;
			} catch (e) {}

			let available = this._getHollingerAvailableYears(key);
			if (year > 2025) {
				let resolved = this.resolveFallbackRasterPath(year, (yr) => `${folder_path}${key}${this._getHYDEYearName(yr)}.png`, {
					candidate_years: available,
					fallback_year: 2025,
					max_empirical_year: 2025,
					min_year: -10000
				});
				if (resolved) return resolved.path;
			}
			if (available.length > 0) {
				let best_yr = available[0];
				let best_dist = Math.abs(year - best_yr);

				for (let i = 1; i < available.length; i++) {
					let dist = Math.abs(year - available[i]);
					if (dist < best_dist) {
						best_dist = dist;
						best_yr = available[i];
					}
				}

				return `${folder_path}${key}${this._getHYDEYearName(best_yr)}.png`;
			}

			return exact_path;
		}

		let resolved_hyde = this.resolveFallbackRasterPath(year, (yr) => `${this.intermediate_rasters_equirectangular}${key}${this._getHYDEYearName(yr)}.png`, {
			fallback_year: 2025,
			max_empirical_year: 2025,
			min_year: -10000
		});

		//Return statement
		return (resolved_hyde) ? resolved_hyde.path : `${this.intermediate_rasters_equirectangular}${key}${this._getHYDEYearName(year)}.png`;
	}

	/**
	 * Returns an in-memory or on-disk number raster for any Hollinger land-use or HYDE variable and year.
	 * If the exact year exists on disk, loads and returns it.
	 * If not, finds surrounding anchor years and linearly interpolates (clamping outside domain).
	 * @alias landuse_HYDE.getInterpolatedRaster
	 * 
	 * @param {string} arg0_key - e.g. "cropland", "grazing", "conv_rangeland"
	 * @param {number} arg1_year - Target year e.g. -3500
	 * @param {Object} [arg2_options]
	 * 
	 * @returns {Object} GeoPNG raster object { data: Float32Array, height: 2160, width: 4320 }
	 */
	static getInterpolatedRaster (arg0_key, arg1_year, arg2_options) {
		//Convert from parameters
		let key = arg0_key;
		let year = parseInt(arg1_year);
		let options = (arg2_options) ? arg2_options : {};
		
		//Declare local instance variables
		let has_hollinger = (global.landuse_Hollinger && typeof landuse_Hollinger.getLandUseRasterPath === "function");
		let is_hollinger = Boolean(this.hollinger_indicator_map[key] || key === "uopp");
		let folder_name = this.hollinger_indicator_map[key] || ((key === "uopp") ? "uopp" : undefined);
		let actual_years = (is_hollinger) ?
			this._getHollingerAvailableYears(key) : this.hyde_original_years.slice().sort((a, b) => a - b);
		let getFilePath = (y) => (is_hollinger) ?
			((has_hollinger) ? landuse_Hollinger.getLandUseRasterPath(key, y) : `${this.hollinger_landuse_folder}${folder_name}/${key}${this._getHYDEYearName(y)}.png`) :
			`${this.intermediate_rasters_equirectangular}${key}${this._getHYDEYearName(y)}.png`;
		let exact_file = getFilePath(year);
		
		if (fs.existsSync(exact_file))
			return GeoPNG.loadNumberRasterImage(exact_file, { format: "float32" });
		if (actual_years.length === 0) return null;
		
		let min_yr = actual_years[0];
		let max_yr = actual_years[actual_years.length - 1];
		if (year <= min_yr) {
			let f_min = getFilePath(min_yr);
			return (fs.existsSync(f_min)) ? GeoPNG.loadNumberRasterImage(f_min, { format: "float32" }) : null;
		}
		if (year >= max_yr) {
			let f_max = getFilePath(max_yr);
			return (fs.existsSync(f_max)) ? GeoPNG.loadNumberRasterImage(f_max, { format: "float32" }) : null;
		}
		
		let domain = [min_yr, max_yr];
		for (let i = 0; i < actual_years.length - 1; i++)
			if (year >= actual_years[i] && year <= actual_years[i + 1]) {
				domain = [actual_years[i], actual_years[i + 1]];
				break;
			}
		
		let left_file = getFilePath(domain[0]);
		let right_file = getFilePath(domain[1]);
		let left_img = (fs.existsSync(left_file)) ? GeoPNG.loadNumberRasterImage(left_file, { format: "float32" }) : null;
		let right_img = (fs.existsSync(right_file)) ? GeoPNG.loadNumberRasterImage(right_file, { format: "float32" }) : null;
		
		if (!left_img && !right_img) return null;
		if (!left_img) return right_img;
		if (!right_img) return left_img;
		
		let f = (year - domain[0])/(domain[1] - domain[0]);
		let total_pixels = left_img.width*left_img.height;
		let out_data = new Float32Array(total_pixels);
		
		for (let p = 0; p < total_pixels; p++) {
			let v = (1 - f)*left_img.data[p] + f*right_img.data[p];
			out_data[p] = (v > 0) ? v : 0;
		}
		
		//Return statement
		return { data: out_data, height: left_img.height, width: left_img.width };
	}
	
	/**
	 * Fills in missing HYDE years by performing linear or polynomial interpolation.
	 * 
	 * @param {number|string} arg0_year - The year to generate the raster set for.
	 * @param {Object} [arg1_options]
	 *  @param {Array<String>} [arg1_options.hyde_keys] - The keys to generate the raster set for. All by default.
	 *  @param {String} [arg1_options.mode="linear"] - The mode to use for interpolation. Either 'linear' or 'polynomial'.
	 *  @param {boolean} [arg1_options.skip_file_if_it_exists=false] - Whether to skip the file if it already exists.
	 */
	static async B_interpolateHYDEYearRaster (arg0_year, arg1_options) {
		//Convert from parameters
		let year = parseInt(arg0_year);
		let options = (arg1_options) ? arg1_options : {};
		let overwrite = (options.overwrite !== undefined) ? options.overwrite : true;

		if (!overwrite &&
			GeoPNG.isValidOutputRaster(`${this.intermediate_rasters_mcevedy}popc_${year}.png`) &&
			GeoPNG.isValidOutputRaster(`${this.intermediate_rasters_mcevedy}urbc_${year}.png`) &&
			GeoPNG.isValidOutputRaster(`${this.intermediate_rasters_mcevedy}rurc_${year}.png`)) {
			return;
		}
		
		//Declare local instance variables
		let actual_hyde_years = this.hyde_original_years.slice().sort((a, b) => a - b);
		let min_anchor = actual_hyde_years[0];
		let max_anchor = actual_hyde_years[actual_hyde_years.length - 1];
		let hyde_domain = (year <= min_anchor) ? [min_anchor, min_anchor] :
			((year >= max_anchor) ? [max_anchor, max_anchor] : Array.findDomain(actual_hyde_years, year));
		
		//Iterate over population keys (land-use indicators come natively from Hollinger)
		let all_hyde_keys = (options.hyde_keys) ?
			Array.toArray(options.hyde_keys) : this.hyde_population_keys;
		
		console.log(`Generating Rasters for year ${year} ..`);
		
		for (let i = 0; i < all_hyde_keys.length; i++) {
			let local_number_output_file_path = `${this.intermediate_rasters_equirectangular}${all_hyde_keys[i]}${this._getHYDEYearName(year)}.png`;
			let skip_file = (options.skip_file_if_it_exists) ? GeoPNG.isValidOutputRaster(local_number_output_file_path) : false;
			if (skip_file) continue;
			
			let local_left_image_path = `${this.intermediate_rasters_equirectangular}${all_hyde_keys[i]}${this._getHYDEYearName(hyde_domain[0])}.png`;
			let local_right_image_path = `${this.intermediate_rasters_equirectangular}${all_hyde_keys[i]}${this._getHYDEYearName(hyde_domain[1])}.png`;
			if (!fs.existsSync(local_left_image_path) || !fs.existsSync(local_right_image_path)) {
				console.warn(`- Skipping ${all_hyde_keys[i]} for ${year}: missing bracket raster.`);
				continue;
			}
			
			let local_left_image = GeoPNG.loadNumberRasterImage(local_left_image_path, { 
				format: "float32" 
			});
			let local_right_image = GeoPNG.loadNumberRasterImage(local_right_image_path, {
				format: "float32"
			});
			
			console.log(`- Saving ${all_hyde_keys[i]}`);
			
			if (!skip_file && local_left_image && local_right_image) {
				if (hyde_domain[0] === hyde_domain[1]) {
					let boundary_scalar = 1;
					if (year > max_anchor && global.population_Global && typeof population_Global.A_getWorldPopulationObject === "function") {
						let wp_obj = options.world_pop_obj || population_Global.A_getWorldPopulationObject({ years: [max_anchor, year], allow_non_nwm_years: true });
						let wp_base = wp_obj[max_anchor];
						let wp_target = wp_obj[year];
						if (Number.isFinite(wp_base) && wp_base > 0 && Number.isFinite(wp_target) && wp_target > 0)
							boundary_scalar = wp_target/wp_base;
					}
					GeoPNG.saveNumberRasterImage({
						file_path: local_number_output_file_path,
						format: "float32",
						width: local_left_image.width,
						height: local_left_image.height,
						function: function (arg0_index) {
							let local_value = local_left_image.data[arg0_index];
							return (local_value < 0) ? 0 : local_value*boundary_scalar;
						}
					});
				} else {
					GeoPNG.saveNumberRasterImage({
						file_path: local_number_output_file_path,
						format: "float32",
						width: local_left_image.width,
						height: local_left_image.height,
						function: function (arg0_index) {
							//Convert from parameters
							let local_index = arg0_index;
							
							//Interpolate growth rate between left and right images at pixel value
							let left_number = local_left_image.data[local_index];
							let right_number = local_right_image.data[local_index];
							
							let local_value = Array.linearInterpolation([hyde_domain[0], hyde_domain[1]], [left_number, right_number], year);
							if (local_value < 0) local_value = 0;
							
							//Return statement
							return local_value;
						}
					});
				}
			}
		}
	}
	
	/**
	 * Interpolates missing HYDE population rasters.
	 *
	 * @param {Object} [arg0_options]
	 */
	static async B_interpolateHYDEYearRasters (arg0_options) {
		//Convert from parameters
		let options = (arg0_options) ? arg0_options : {};
		
		//Declare local instance variables
		let actual_hyde_years = this.hyde_original_years;
		let target_years = this.getOverlappingYears(null, options);
		let missing_years = target_years.filter(y => !actual_hyde_years.includes(y));
		
		if (missing_years.length === 0) return;
		
		let world_pop_obj = (missing_years.some((y) => y > actual_hyde_years[actual_hyde_years.length - 1]) && global.population_Global) ?
			population_Global.A_getWorldPopulationObject({ years: [actual_hyde_years[actual_hyde_years.length - 1], ...missing_years], allow_non_nwm_years: true }) : null;
		
		await GeoPNG.processTimeseriesParallel({
			items: missing_years,
			concurrency: options.concurrency || 4,
			name: "landuse_HYDE B_interpolateHYDEYearRasters",
			handler: async (year) => {
				await this.B_interpolateHYDEYearRaster(year, {
					...options,
					skip_file_if_it_exists: (options.overwrite === false),
					...(world_pop_obj ? { world_pop_obj: world_pop_obj } : {})
				});
			}
		});
	}
	
	static async C_clampHYDEToMcEvedy (arg0_year, arg1_options) {
		//Convert from parameters
		let year = parseInt(arg0_year);
		let options = (arg1_options) ? arg1_options : {};
		let overwrite = (options.overwrite !== undefined) ? options.overwrite : true;

		if (!overwrite &&
			GeoPNG.isValidOutputRaster(`${this.intermediate_rasters_mcevedy}popc_${year}.png`) &&
			GeoPNG.isValidOutputRaster(`${this.intermediate_rasters_mcevedy}urbc_${year}.png`) &&
			GeoPNG.isValidOutputRaster(`${this.intermediate_rasters_mcevedy}rurc_${year}.png`)) {
			return;
		}
		
		//Declare local instance variables
		let hyde_population_file_path = `${this.intermediate_rasters_equirectangular}popc_${this._getHYDEYearName(year)}.png`;
		let hyde_urbc_file_path = `${this.intermediate_rasters_equirectangular}urbc_${this._getHYDEYearName(year)}.png`;
		let hyde_rurc_file_path = `${this.intermediate_rasters_equirectangular}rurc_${this._getHYDEYearName(year)}.png`;
		
		if (!fs.existsSync(hyde_population_file_path) || !fs.existsSync(hyde_urbc_file_path) || !fs.existsSync(hyde_rurc_file_path)) {
			console.error(`Could not find files for year:`, year);
			return; //Internal guard clause if file paths do not exist
		}
		
		let country_stats = {};
		let mcevedy_colourmap_obj = {};
		let mcevedy_obj = (options.mcevedy_obj) ? options.mcevedy_obj : await this.C_getMcEvedyObject();
		let mcevedy_subdivisions_file_path = this.input_raster_mcevedy;
		let mcevedy_subdivisions_image = pngjs.PNG.sync.read(fs.readFileSync(mcevedy_subdivisions_file_path));
		
		//1. Initialise country_stats for the current year
		Object.iterate(mcevedy_obj, (local_key, local_value) => {
			if (local_value?.colour) {
				let color_key = local_value.colour.join(",");
				mcevedy_colourmap_obj[color_key] = local_key;
				country_stats[local_key] = {
					hyde_pixels: 0,
					hyde_population: 0,
					key: local_key,
					scalar: 1
				};
			}
		});
		
		//2. Process popc to sum up .hyde_population for this specific year
		GeoPNG.operateNumberRasterImage({
			file_path: hyde_population_file_path,
			format: "float32",
			function: (local_index, local_value) => {
				let local_key = [
					mcevedy_subdivisions_image.data[local_index],
					mcevedy_subdivisions_image.data[local_index + 1],
					mcevedy_subdivisions_image.data[local_index + 2]
				].join(",");
				
				let country_key = mcevedy_colourmap_obj[local_key];
				if (country_key && country_stats[country_key]) {
					let local_country = country_stats[country_key];
					local_country.hyde_pixels++;
					local_country.hyde_population += local_value;
				}
			}
		});
		Object.iterate(country_stats, (local_key, local_value) => {
			let country_raw = mcevedy_obj[local_key];
			if (!country_raw?.population) {
				local_value.scalar = 1;
				return;
			}
			
			let local_mcevedy_population;
			if (country_raw.population[year.toString()] !== undefined) {
				local_mcevedy_population = country_raw.population[year.toString()];
			} else if (country_raw.is_initially_uninhabited && year < country_raw.min_year) {
				local_mcevedy_population = 0;
			}
			
			if (local_mcevedy_population !== undefined) {
				if (local_mcevedy_population > 0 && local_value.hyde_population > 0) {
					local_value.scalar = Math.returnSafeNumber(local_mcevedy_population/local_value.hyde_population, 1);
				} else if (local_mcevedy_population === 0) {
					local_value.scalar = 0;
				} else {
					local_value.scalar = 1;
				}
			} else {
				local_value.scalar = 1;
			}
		});
		
		//3. Process hyde_population_file_path, hyde_urbc_file_path, hyde_rurc_file_path
		let input_output_map = [
			[hyde_population_file_path, `${this.intermediate_rasters_mcevedy}popc_${year}.png`],
			[hyde_urbc_file_path, `${this.intermediate_rasters_mcevedy}urbc_${year}.png`],
			[hyde_rurc_file_path, `${this.intermediate_rasters_mcevedy}rurc_${year}.png`]
		];
		
		//Iterate over input_output_map and scale by scalar
		for (let i = 0; i < input_output_map.length; i++) {
			let local_input_png = GeoPNG.loadNumberRasterImage(input_output_map[i][0], {
				format: "float32"
			});
			
			GeoPNG.saveNumberRasterImage({
				file_path: input_output_map[i][1],
				format: "float32",
				width: 4320,
				height: 2160,
				function: (local_index) => {
					let local_key = [
						mcevedy_subdivisions_image.data[local_index*4],
						mcevedy_subdivisions_image.data[local_index*4 + 1],
						mcevedy_subdivisions_image.data[local_index*4 + 2]
					].join(",");
					let local_value = local_input_png.data[local_index];
					
					//Implement scalar
					let country_key = mcevedy_colourmap_obj[local_key];
					if (country_key && country_stats[country_key]) {
						let local_country = country_stats[country_key];
						
						//Return statement
						if (local_country.scalar !== undefined)
							return local_value*local_country.scalar;
					}
					return local_value;
				}
			});
			
			console.log(`Finished processing ${input_output_map[i][1]}`);
			console.log(`- Input Sum:`, GeoPNG.getImageSum(input_output_map[i][0], { format: "float32" }));
			console.log(`- Output Sum:`, GeoPNG.getImageSum(input_output_map[i][1], { format: "float32" }));
		}
		
		//Ensure handle gets released
		await new Promise((resolve) => setImmediate(resolve));
	};
	
	/**
	 * Retrieves and formats McEvedy data, scaling figures from millions into exact base units.
	 * Preserves precise annual figures and only falls back to cubic spline interpolation for
	 * unrecorded intermediate years within a country's historical domain.
	 * @alias landuse_HYDE.C_getMcEvedyObject
	 * 
	 * @param {Object} [arg0_options]
	 *  @param {boolean} [arg0_options.force_reload=false]
	 * 
	 * @returns {Object}
	 */
	static async C_getMcEvedyObject (arg0_options) {
		//Convert from parameters
		let options = (arg0_options) ? arg0_options : {};

		//Guard clause if already calculated
		if (!options.force_reload && !options.years && this._cache_mcevedy_obj)
			return this._cache_mcevedy_obj;

		//Declare local instance variables
		let all_hyde_years = this.getOverlappingYears(null, options);
		let mcevedy_obj = JSON.parse(fs.readFileSync(this.input_mcevedy_json, "utf8"));

		//Process McEvedy data
		Object.iterate(mcevedy_obj, (local_key, local_value) => {
			if (local_value.population) {
				let raw_years = Object.keys(local_value.population).map((year) => parseInt(year));
				let sorted_indices = raw_years.map((_, i) => i).sort((a, b) => raw_years[a] - raw_years[b]);
				let years = sorted_indices.map((i) => raw_years[i]);
				let values = [];

				//Convert population to integer base units, preserving exact annual sums
				for (let i = 0; i < years.length; i++) {
					let yr_str = years[i].toString();
					let base_units = Math.round(local_value.population[yr_str]*1000000);
					local_value.population[yr_str] = base_units;
					values.push(base_units);
				}

				//Establish domain metadata
				let first_population_value = (values.length > 0) ? values[0] : 0;
				let is_initially_uninhabited = (first_population_value <= 1);
				let max_year = (years.length > 0) ? years[years.length - 1] : 1975;
				let min_year = (years.length > 0) ? years[0] : 0;

				local_value.is_initially_uninhabited = is_initially_uninhabited;
				local_value.max_year = max_year;
				local_value.min_year = min_year;

				//Interpolate only missing HYDE years within domain
				if (values.length > 1 && years.length > 1)
					for (let x = 0; x < all_hyde_years.length; x++) {
						let hyde_yr = all_hyde_years[x];
						let hyde_yr_str = hyde_yr.toString();

						if (hyde_yr >= min_year && hyde_yr <= max_year) {
							if (local_value.population[hyde_yr_str] === undefined)
								local_value.population[hyde_yr_str] = Math.round(
									Math.returnSafeNumber(Array.cubicSplineInterpolation(years, values, hyde_yr))
								);
						}
					}

				//Set uninhabited years before initial discovery/settlement to 0
				if (is_initially_uninhabited)
					for (let x = 0; x < all_hyde_years.length; x++)
						if (all_hyde_years[x] <= min_year)
							local_value.population[all_hyde_years[x].toString()] = 0;

				//Remove any McEvedy projections beyond 1975
				Object.iterate(local_value.population, (local_subkey) => {
					if (parseInt(local_subkey) > 1975)
						delete local_value.population[local_subkey];
				});
			}
		});

		this._cache_mcevedy_obj = mcevedy_obj;

		//Return statement
		return mcevedy_obj;
	}
	
	/**
	 * Computes the global sum across all countries in McEvedy data for every recorded year.
	 * @alias landuse_HYDE.getMcEvedyAnnualSums
	 * 
	 * @param {Object} [arg0_options]
	 *  @param {boolean} [arg0_options.force_reload=false]
	 *  @param {boolean} [arg0_options.in_millions=false]
	 * 
	 * @returns {Object} { [year]: population }
	 */
	static async getMcEvedyAnnualSums (arg0_options) {
		//Convert from parameters
		let options = (arg0_options) ? arg0_options : {};

		//Guard clause
		if (!options.force_reload && this._cache_mcevedy_annual_sums) {
			if (options.in_millions)
				return Object.operate(this._cache_mcevedy_annual_sums, "n/1000000");
			return this._cache_mcevedy_annual_sums;
		}

		//Declare local instance variables
		let annual_sums = {};
		let mcevedy_obj = await this.C_getMcEvedyObject(options);

		//Iterate over all countries and sum annual populations
		Object.iterate(mcevedy_obj, (local_key, local_value) => {
			if (local_value?.population)
				Object.iterate(local_value.population, (year_str, pop_val) => {
					let yr = parseInt(year_str);
					if (yr <= 1975)
						annual_sums[year_str] = (annual_sums[year_str] || 0) + pop_val;
				});
		});

		annual_sums = Object.sortKeys(annual_sums, { type: "ascending" });
		this._cache_mcevedy_annual_sums = annual_sums;

		//Return statement
		if (options.in_millions)
			return Object.operate(annual_sums, "n/1000000");
		return annual_sums;
	}
	
	/**
	 * Resolves whether McEvedy & Jones country clamping is enabled (`false` by default in `common/defines/nwm_defines.json5`).
	 * @alias landuse_HYDE.isMcEvedyEnabled
	 *
	 * @param {Object} [arg0_options]
	 *  @param {boolean} [arg0_options.enable_mcevedy_jones]
	 *  @param {boolean} [arg0_options.use_mcevedy_jones]
	 *
	 * @returns {boolean}
	 */
	static isMcEvedyEnabled (arg0_options) {
		//Convert from parameters
		let options = (arg0_options) ? arg0_options : {};

		//Guard clauses
		if (typeof options.use_mcevedy_jones === "boolean")
			return options.use_mcevedy_jones;
		if (typeof options.enable_mcevedy_jones === "boolean")
			return options.enable_mcevedy_jones;

		this._ensureNWMDefines();

		//Return statement
		return Boolean(global.config && global.config.defines && global.config.defines.NWM && global.config.defines.NWM.use_mcevedy_jones === true);
	}

	/**
	 * Clamps HYDE population rasters to McEvedy country totals.
	 * @alias landuse_HYDE.C_clampHYDERastersToMcEvedy
	 * 
	 * @param {Object} [arg0_options]
	 *  @param {boolean} [arg0_options.force_mcevedy=false]
	 *  @param {Object} [arg0_options.mcevedy_obj]
	 *  @param {boolean} [arg0_options.use_mcevedy_jones]
	 *  @param {Array<number>} [arg0_options.years]
	 */
	static async C_clampHYDERastersToMcEvedy (arg0_options) {
		//Convert from parameters
		let options = (arg0_options) ? arg0_options : {};
		if (!this.isMcEvedyEnabled(options) && options.force_mcevedy !== true) {
			console.log("[landuse_HYDE] Skipping McEvedy & Jones clamping (use_mcevedy_jones=false).");
			return;
		}

		//Declare local instance variables
		let hyde_years = this.getOverlappingYears({ min: -10000, max: 1500 }, options);
		if (hyde_years.length === 0) return;

		let mcevedy_obj = (options.mcevedy_obj) ?
			options.mcevedy_obj : await this.C_getMcEvedyObject({ ...options, years: hyde_years });
		
		await GeoPNG.processTimeseriesParallel({
			items: hyde_years,
			concurrency: options.concurrency || 4,
			name: "landuse_HYDE C_clampHYDERastersToMcEvedy",
			handler: async (year) => {
				await this.C_clampHYDEToMcEvedy(year, {
					...options,
					mcevedy_obj: mcevedy_obj
				});
			}
		});
	}
	
	/**
	 * Scales rasters to global population estimates derived from scholarly historical datasets.
	 * @alias landuse_HYDE.D_scaleRastersToGlobalEstimates
	 * 
	 * @param {Object} [arg0_options]
	 *  @param {Array<number>} [arg0_options.years]
	 *  @param {Object} [arg0_options.world_pop_obj]
	 */
	static async D_scaleRastersToGlobalEstimates (arg0_options) {
		//Convert from parameters
		let options = (arg0_options) ? arg0_options : {};

		//Declare local instance variables
		let hyde_years = this.getOverlappingYears(null, options);
		if (hyde_years.length === 0) return;
		let overwrite = (options.overwrite !== undefined) ? options.overwrite : true;
		let use_mcevedy = this.isMcEvedyEnabled(options);
		let world_pop_obj = (options.world_pop_obj) ?
			options.world_pop_obj : population_Global.A_getWorldPopulationObject({ ...options, years: hyde_years });
		
		await GeoPNG.processTimeseriesParallel({
			items: hyde_years,
			concurrency: options.concurrency || 4,
			name: "landuse_HYDE D_scaleRastersToGlobalEstimates",
			handler: async (year) => {
				let local_output_raster = `${this.intermediate_rasters_scaled_to_global}/popc_${year}.png`;
				if (!overwrite && GeoPNG.isValidOutputRaster(local_output_raster)) return;
				let local_input_raster = `${this.intermediate_rasters_equirectangular}/popc_${this._getHYDEYearName(year)}.png`;
				let local_scalar = 1;
				
				if (use_mcevedy) {
					let mc_raster = `${this.intermediate_rasters_mcevedy}/popc_${year}.png`;
					if (fs.existsSync(mc_raster)) local_input_raster = mc_raster;
				}
				if (!fs.existsSync(local_input_raster)) {
					console.warn(`[landuse_HYDE] Skipping global scaling for ${year}: missing input raster ${local_input_raster}`);
					return;
				}
				
				let local_input_png = GeoPNG.loadNumberRasterImage(local_input_raster, { format: "float32" });
				let local_input_sum = GeoPNG.getImageSum(local_input_raster, { format: "float32" });
				if (!local_input_png || local_input_sum <= 0 || !Number.isFinite(world_pop_obj[year])) {
					console.error(`[landuse_HYDE] Invalid scaling inputs for ${year}: sum=${local_input_sum}, target=${world_pop_obj[year]}`);
					return;
				}
				local_scalar = world_pop_obj[year]/local_input_sum;
				
				GeoPNG.saveNumberRasterImage({
					file_path: local_output_raster,
					format: "float32",
					width: 4320,
					height: 2160,
					function: (local_index) => local_input_png.data[local_index]*local_scalar
				});
				
				console.log(`- ${year} - Input Population: ${local_input_sum}, Scalar: ${local_scalar}`);
			}
		});
	}
	
	static async processRasters (arg0_options) {
		//Convert from parameters
		let options = (arg0_options) ? arg0_options : {};
		
		if (!options.exclude) options.exclude = [];
		//1. Convert equirectangular rasters
		if (!options.exclude.includes("A"))
			await this.A_convertToPNGs(this.input_rasters_equirectangular, this.intermediate_rasters_equirectangular, {
				format: "float32"
			});
		//2. Interpolate missing years
		if (!options.exclude.includes("B")) await this.B_interpolateHYDEYearRasters(options);
		//3. Clamp to McEvedy (only when enabled)
		if (!options.exclude.includes("C") && this.isMcEvedyEnabled(options)) await this.C_clampHYDERastersToMcEvedy(options);
		//4. Clamp to global population estimates
		if (!options.exclude.includes("D")) await this.D_scaleRastersToGlobalEstimates(options);
	}
};
landuse_HYDE._ensureNWMDefines();
