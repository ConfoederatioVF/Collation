global.gini_OLS = class {
	static bf = `${h2}/gini_OLS/`;
	static input_gini_premodern_csv = `${h1}/gini_Eoscala/gini_-21500_1800.csv`;
	static input_gini_modern_csv = `${h1}/gini_Eoscala/gini_1800_2018.csv`;
	static input_gini_subngini_json = () => gini_SubNGini.output_areal_json;
	static intermediate_ols_eoscala = `${this.bf}OLS_Eoscala/`;
	static intermediate_ols_gapminder = `${this.bf}OLS_Gapminder/`;
	static intermediate_ols_subngini = `${this.bf}OLS_SubNGini/`;
	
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
	
	static options = {
		eoscala_domain: [-21500, 2006],
		gapminder_domain: [1800, 1990],
		subngini_domain: [1990, 2023]
	};
	
	static _getNearestCovariateYear (arg0_year) {
		//Convert from parameters
		let target_year = parseInt(arg0_year);
		
		//Declare local instance variables
		let valid_years = (global.config?.defines?.NWM?.years) ?
			config.defines.NWM.years.slice().sort((a, b) => a - b) : landuse_HYDE.sorted_hyde_years;
		
		if (!valid_years || valid_years.length === 0) return target_year;
		
		let nearest_year = valid_years[0];
		let min_diff = Math.abs(target_year - nearest_year);
		
		for (let i = 1; i < valid_years.length; i++) {
			let current_diff = Math.abs(target_year - valid_years[i]);
			if (current_diff < min_diff) {
				min_diff = current_diff;
				nearest_year = valid_years[i];
			}
		}
		
		//Return statement
		return nearest_year;
	}
	
	static _getNearestLandPixel (arg0_lng, arg1_lat, arg2_year) {
		//Convert from parameters
		let lng = parseFloat(arg0_lng);
		let lat = parseFloat(arg1_lat);
		let year = (arg2_year !== undefined) ? arg2_year : 2026;
		
		//Declare local instance variables
		let landarea_raster = landuse_Hollinger.loadLandAreaGrid(year);
		if (!landarea_raster) return [0, 0];
		
		//Return statement
		return Geospatiale.getEquirectangularNearestPixelWith(lng, lat, {
			input_raster: landarea_raster,
			special_function: (raster, cx, cy) => {
				let pixel_index = cy*raster.width + cx;
				return (raster.data[pixel_index] > 0);
			}
		});
	}
	
	static getEoscalaGiniObject () {
		//Declare local instance variables
		let gini_array = File.loadCSVAsArray(this.input_gini_premodern_csv, {
			delimiter: ",",
			mode: "vertical"
		});
		let processed_array = [];
		
		//Destructure gini_array into processed_array
		for (let i = 0; i < gini_array.length; i++) {
			//Parse gini_array[i]
			Object.iterate(gini_array[i], (local_key, local_value) => {
				if (local_value === "") {
					delete gini_array[i][local_key];
				} else {
					let local_number = parseFloat(local_value);
					
					if (!isNaN(local_number)) gini_array[i][local_key] = local_number;
				}
			});
			
			let local_coords = [gini_array[i]["Longitude"], gini_array[i]["Latitude"]];
			let local_gini = (gini_array[i]["Income Gini"] || gini_array[i]["Wealth Gini"]); //Historically, these proxy the same thing
				if (local_gini > 1) local_gini = parseFloat(`0.${local_gini}`); //I have no clue why this is happening
			
			//Push to processed_array
			processed_array.push({
				name: gini_array[i]["Site"],
				coords: local_coords,
				gini: local_gini,
				year: gini_array[i]["Year"]
			});
		}
		
		//Return statement
		return processed_array;
	}
	
	static getGapminderGiniObject () {
		//Declare local instance variables
		let csv_obj = File.loadCSVAsJSON(this.input_gini_modern_csv, {
			delimiter: ",",
			mode: "vertical"
		});
		let gini_obj = {};
		
		//Iterate over csv_obj
		Object.iterate(csv_obj, (local_key, local_value) => {
			let local_gini_obj = {};
			
			for (let i = 0; i < local_value.time.length; i++)
				local_gini_obj[local_value.time[i]] = parseFloat(local_value["Gini"][i])/100;
			
			gini_obj[local_key.toUpperCase()] = local_gini_obj;
		});
		
		//Return statement
		return gini_obj;
	}
	
	/**
	 * Reads raw empirical SubNGini areal metadata JSON from disk without mutation or extrapolation.
	 * @alias gini_OLS.getEmpiricalSubNGiniObject
	 *
	 * @returns {Object}
	 */
	static getEmpiricalSubNGiniObject () {
		//Declare local instance variables
		let subngini_file = this.input_gini_subngini_json();
		if (!fs.existsSync(subngini_file)) return {};

		//Return statement
		return JSON.parse(fs.readFileSync(subngini_file, "utf8"));
	}

	static getSubNGiniObject () {
		//Declare local instance variables
		let subngini_obj = this.getEmpiricalSubNGiniObject();
		let sample_keys = Object.keys(subngini_obj);
		if (sample_keys.length === 0) return subngini_obj;

		//Otherwise, extrapolate relativistically beyond empirical ceiling purely in memory
		return this.extrapolateSubNGiniSeries(subngini_obj);
	}
	
	/**
	 * Extrapolates the SubNGini series beyond its latest empirical year based on population-weighted
	 * OLS rate of change per ISO3 geocode in logit-space (pure in-memory, never mutating disk JSON).
	 * 
	 * @param {Object} [arg0_subngini_obj]
	 * @param {Object} [arg1_options]
	 * @returns {Object}
	 */
	static extrapolateSubNGiniSeries (arg0_subngini_obj, arg1_options) {
		//Convert from parameters
		let source_obj = (arg0_subngini_obj) ? arg0_subngini_obj : {};
		let options = (arg1_options) ? arg1_options : {};
		
		//Declare local instance variables: deep clone so caller / empirical JSON are never mutated
		let subngini_obj = {};
		let all_region_keys = Object.keys(source_obj);
		let base_year = 2023;
		let detected_max = -Infinity;
		for (let i = 0; i < all_region_keys.length; i++) {
			let k = all_region_keys[i];
			subngini_obj[k] = { ...source_obj[k] };
			let yr_keys = Object.keys(subngini_obj[k]).map(Number).filter((y) => Number.isFinite(y) && y <= 2025);
			for (let x = 0; x < yr_keys.length; x++) {
				if (yr_keys[x] > detected_max) detected_max = yr_keys[x];
			}
		}
		if (detected_max > -Infinity) base_year = detected_max;

		let areal_raster_path = gini_SubNGini.output_areal_raster;
		let geocode_obj = admin_modern.getISO3ColourcodesObject();
		let geocode_raster_path = admin_modern.input_geocodes_raster;
		let nwm_years = (typeof landuse_HYDE !== "undefined" && typeof landuse_HYDE.getOverlappingYears === "function") ?
			landuse_HYDE.getOverlappingYears(null, options) : landuse_HYDE.sorted_hyde_years;
		let ext_years = nwm_years.filter((y) => y > base_year);
		if (ext_years.length === 0) return subngini_obj;

		let carryForwardBase = (target_yrs) => {
			Object.iterate(subngini_obj, (r_key, year_map) => {
				let g_prev = parseFloat(year_map[String(base_year)]);
				if (isNaN(g_prev) || g_prev === 0) return;
				for (let y_i = 0; y_i < target_yrs.length; y_i++) {
					let eyr_key = String(target_yrs[y_i]);
					if (year_map[eyr_key] === undefined) year_map[eyr_key] = g_prev;
				}
			});
		};

		let ols_base_path = `${h2}/gini_Eoscala/1.OLS_rasters/gini_OLS_${base_year}.png`;
		let pop_path = (typeof population_Velkscala !== "undefined") ? `${population_Velkscala.input_popc_folder}population_${base_year}.png` : `${population_Stadester.input_popc_folder}stadester_population_${base_year}.png`;
		if (!fs.existsSync(pop_path))
			pop_path = `${population_Stadester.input_popc_folder}stadester_population_${base_year}.png`;
		
		if (!fs.existsSync(areal_raster_path) || !fs.existsSync(geocode_raster_path) || !fs.existsSync(ols_base_path)) {
			carryForwardBase(ext_years);
			return subngini_obj;
		}

		let ols_rasters = {};
		let active_ext_years = [];
		let fallback_ext_years = [];
		ols_rasters[base_year] = GeoPNG.loadNumberRasterImage(ols_base_path, { format: "float32" });
		for (let i = 0; i < ext_years.length; i++) {
			let yr = ext_years[i];
			let p = `${h2}/gini_Eoscala/1.OLS_rasters/gini_OLS_${yr}.png`;
			if (!fs.existsSync(p)) {
				fallback_ext_years.push(yr);
				continue;
			}
			ols_rasters[yr] = GeoPNG.loadNumberRasterImage(p, { format: "float32" });
			active_ext_years.push(yr);
		}
		if (active_ext_years.length === 0) {
			carryForwardBase(ext_years);
			return subngini_obj;
		}
		
		let areal_raster = admin_modern.loadPalaeoBinRaster(base_year, "subngini");
		let geocode_raster = admin_modern.loadPalaeoBinRaster(base_year, "iso3");
		let landarea_raster = (typeof landuse_Hollinger !== "undefined" && typeof landuse_Hollinger.loadLandAreaGrid === "function") ?
			landuse_Hollinger.loadLandAreaGrid(base_year) : null;
		let pop_raster = (fs.existsSync(pop_path)) ?
			GeoPNG.loadNumberRasterImage(pop_path, { format: "float32" }) : null;
		
		//1. Map each subnational region to its dominant ISO3 country code
		let region_counts = {};
		for (let i = 0; i < areal_raster.data.length / 4; i++) {
			if (landarea_raster && !(landarea_raster.data[i] > 0)) continue;
			let bi = i * 4;
			let a = areal_raster.data[bi + 3];
			if (a > 0) {
				let r_key = `${areal_raster.data[bi]},${areal_raster.data[bi+1]},${areal_raster.data[bi+2]},${a}`;
				let g_key = `${geocode_raster.data[bi]},${geocode_raster.data[bi+1]},${geocode_raster.data[bi+2]}`;
				let codes = geocode_obj[g_key];
				if (codes && codes[0]) {
					if (!region_counts[r_key]) region_counts[r_key] = {};
					region_counts[r_key][codes[0]] = (region_counts[r_key][codes[0]] || 0) + 1;
				}
			}
		}
		
		let region_to_country = {};
		Object.iterate(region_counts, (r_key, counts) => {
			let best_c = null;
			let best_count = -1;
			Object.iterate(counts, (c, cnt) => {
				if (cnt > best_count) {
					best_count = cnt;
					best_c = c;
				}
			});
			region_to_country[r_key] = best_c;
		});
		
		//2. Calculate population-weighted OLS Gini per ISO3 for base_year and each extrapolated year
		let pop_sums = {};
		let year_sums = {};
		year_sums[base_year] = {};
		for (let y_i = 0; y_i < active_ext_years.length; y_i++)
			year_sums[active_ext_years[y_i]] = {};
		
		for (let i = 0; i < ols_rasters[base_year].data.length; i++) {
			let bi = i * 4;
			let g_key = `${geocode_raster.data[bi]},${geocode_raster.data[bi+1]},${geocode_raster.data[bi+2]}`;
			let codes = geocode_obj[g_key];
			if (codes && codes[0]) {
				let c = codes[0];
				let p = (pop_raster) ? pop_raster.data[i] : 1.0;
				if (p > 0) {
					year_sums[base_year][c] = (year_sums[base_year][c] || 0) + ols_rasters[base_year].data[i]*p;
					for (let y_i = 0; y_i < active_ext_years.length; y_i++) {
						let eyr = active_ext_years[y_i];
						year_sums[eyr][c] = (year_sums[eyr][c] || 0) + ols_rasters[eyr].data[i]*p;
					}
					pop_sums[c] = (pop_sums[c] || 0) + p;
				}
			}
		}
		
		let safe_logit = (v) => {
			let p = Math.max(0.01, Math.min(0.99, v));
			return Math.log(p / (1 - p));
		};
		let safe_sigmoid = (x) => {
			return 1 / (1 + Math.exp(-x));
		};
		
		let year_deltas = {};
		for (let y_i = 0; y_i < active_ext_years.length; y_i++)
			year_deltas[active_ext_years[y_i]] = {};

		Object.iterate(pop_sums, (c, total_pop) => {
			if (total_pop > 0) {
				let prev_m = year_sums[base_year][c]/total_pop;
				for (let y_i = 0; y_i < active_ext_years.length; y_i++) {
					let eyr = active_ext_years[y_i];
					let cur_m = year_sums[eyr][c]/total_pop;
					year_deltas[eyr][c] = safe_logit(cur_m) - safe_logit(prev_m);
					prev_m = cur_m;
				}
			}
		});
		
		//3. Extrapolate each subnational region in logit space (pure in-memory)
		Object.iterate(subngini_obj, (r_key, year_map) => {
			let g_prev = parseFloat(year_map[String(base_year)]);
			if (isNaN(g_prev) || g_prev === 0) {
				for (let y_i = 0; y_i < ext_years.length; y_i++)
					year_map[String(ext_years[y_i])] = 0;
			} else {
				let c = region_to_country[r_key];
				let l_prev = safe_logit(g_prev);
				for (let y_i = 0; y_i < active_ext_years.length; y_i++) {
					let eyr = active_ext_years[y_i];
					let d_yr = (c && year_deltas[eyr][c] !== undefined) ? year_deltas[eyr][c] : 0;
					l_prev = l_prev + d_yr;
					year_map[String(eyr)] = Math.min(0.95, Math.max(0.05, safe_sigmoid(l_prev)));
				}
				let last_val = year_map[String(active_ext_years[active_ext_years.length - 1])];
				for (let y_i = 0; y_i < fallback_ext_years.length; y_i++) {
					let fyr = fallback_ext_years[y_i];
					if (year_map[String(fyr)] === undefined) year_map[String(fyr)] = last_val;
				}
			}
		});
		
		//Return statement
		return subngini_obj;
	}
	
	//Eoscala OLS Start
	static async A_loadEoscalaCovariates (arg0_year) {
		//Convert from parameters
		let target_year = arg0_year;
		
		//Declare local instance variables
		let nearest_year = this._getNearestCovariateYear(target_year);
		let raw_points = this.getEoscalaGiniObject();
		let formatted_points = raw_points.map(p => ({
			coords: p.coords,
			target: p.gini,
			year: p.year
		}));
		
		//Return statement
		return Statistics.loadPointOLSCovariates(formatted_points, target_year, {
			covariates_obj: this.covariates_obj,
			covariates_year: nearest_year,
			get_pixel_function: (lng, lat) => this._getNearestLandPixel(lng, lat)
		});
	}
	
	static async A_trainEoscalaModel (arg0_year, arg1_options) {
		//Convert from parameters
		let target_year = parseInt(arg0_year);
		let options = (arg1_options) ? arg1_options : {};
		
		//Initialise options
		if (!options.lambda) options.lambda = 1; //Gini is bounded to [0, 1]
		if (!options.key) options.key = target_year.toString();
		
		//Declare local instance variables
		let covariates_obj = await this.A_loadEoscalaCovariates(target_year);
		
		if (!covariates_obj.X || covariates_obj.X.length === 0) {
			console.warn(`- No valid training points found for year ${target_year}. Skipping OLS.`);
			return null;
		}
		
		let output_file_path = `${this.intermediate_ols_eoscala}/OLS_Eoscala_${target_year}.json`;
		let output_dir = path.dirname(output_file_path);
		
		if (!fs.existsSync(output_dir)) fs.mkdirSync(output_dir, { recursive: true });
		
		//Return statement
		return Statistics.trainOLSModel(output_file_path, covariates_obj, options);
	}
	
	static async A_trainEoscalaModels (arg0_options) {
		//Convert from parameters
		let options = (arg0_options) ? arg0_options : {};
		
		//Declare local instance variables
		let formatted_points = [];
		let overwrite = (options.overwrite !== undefined) ? options.overwrite : true;
		let raw_points = this.getEoscalaGiniObject();
		let unique_years = [];
		
		for (let i = 0; i < raw_points.length; i++) {
			let target_year = parseInt(raw_points[i].year);
			if (!isNaN(target_year) && Math.abs(target_year - this._getNearestCovariateYear(target_year)) <= 100) {
				let model_path = `${this.intermediate_ols_eoscala}/OLS_Eoscala_${target_year}.json`;
				if ((overwrite || !fs.existsSync(model_path)) && !unique_years.includes(target_year))
					unique_years.push(target_year);
				formatted_points.push({
					coords: raw_points[i].coords,
					target: raw_points[i].gini,
					year: raw_points[i].year
				});
			}
		}
		if (unique_years.length === 0) return [];
		
		unique_years.sort((a, b) => a - b);
		console.log(`- Began training for ${unique_years.length} unique years in parallel across background workers.`);
		
		//Return statement
		return await Statistics.trainOLSModelsParallel(unique_years, (target_year) => {
			let all_cov_keys = Object.keys(this.covariates_obj);
			let covariates_map = {};
			let nearest_year = this._getNearestCovariateYear(target_year);
			
			for (let i = 0; i < all_cov_keys.length; i++) {
				let local_key = all_cov_keys[i];
				let local_val = this.covariates_obj[local_key](nearest_year);
				covariates_map[local_key] = local_val;
			}
			
			return {
				covariates_map: covariates_map,
				covariates_year: nearest_year,
				options: {
					...options,
					key: target_year.toString(),
					lambda: (options.lambda !== undefined) ? options.lambda : 1
				},
				output_file_path: `${this.intermediate_ols_eoscala}/OLS_Eoscala_${target_year}.json`,
				points: formatted_points,
				target_year: target_year
			};
		}, {
			concurrency: options.concurrency,
			name: "Gini Eoscala Points OLS Training"
		});
	}
	
	static async A_geomeanEoscalaModel (arg0_prefix) {
		//Convert from parameters
		let prefix = (arg0_prefix) ? arg0_prefix : "OLS_Eoscala_";
		
		//Return statement
		return Statistics.geomeanOLSModels(this.intermediate_ols_eoscala, prefix, {
			weighting_function: (value) => Math.abs(value)
		});
	}
	
	static async A_trainEoscalaOLS (arg0_options) {
		//Convert from parameters
		let options = (arg0_options) ? arg0_options : {};
		let overwrite = (options.overwrite !== undefined) ? options.overwrite : true;
		let geomean_path = `${this.intermediate_ols_eoscala}geomean_OLS_Eoscala.json`;
		
		//1. Train individual yearly OLS models on points
		let trained = await this.A_trainEoscalaModels(options);
		if (!overwrite && (!trained || trained.length === 0) && fs.existsSync(geomean_path)) return;
		
		//2. Compute geomean of yearly models
		try {
			await this.A_geomeanEoscalaModel("OLS_Eoscala_");
		} catch (e) {
			console.error(e);
		}
	}
	//Eoscala OLS End
	
	static async B_trainGapminderOLS (arg0_options) {
		//Convert from parameters
		let options = (arg0_options) ? arg0_options : {};
		
		//Initialise options
		if (!options.lambda) options.lambda = 1; //Gini is bounded to [0, 1]
		
		//Declare local instance variables
		let domain = this.options.gapminder_domain;
		let target_years = (typeof landuse_HYDE !== "undefined" && typeof landuse_HYDE.getOverlappingYears === "function") ?
			landuse_HYDE.getOverlappingYears({ min: domain[0], max: domain[1] }, options) :
			landuse_HYDE.sorted_hyde_years.filter((y) => y >= domain[0] && y <= domain[1]);
		if (target_years.length === 0) {
			console.log("[gini_OLS] Step B: No overlapping years in Gapminder domain; skipping.");
			return;
		}
		
		let gapminder_obj = this.getGapminderGiniObject();
		let geocode_obj = admin_modern.getISO3ColourcodesObject();
		let overwrite = (options.overwrite !== undefined) ? options.overwrite : true;
		let trained_count = 0;
		
		let base_dir = this.intermediate_ols_gapminder;
		if (!fs.existsSync(base_dir)) fs.mkdirSync(base_dir, { recursive: true });
		
		//Iterate over target_years to build raster and train OLS models
		for (let i = 0; i < target_years.length; i++) {
			let year = target_years[i];
			let target_raster_path = `${base_dir}gini_target_${year}.png`;
			let model_output_path = `${base_dir}OLS_Gapminder_${year}.json`;
			if (!overwrite && fs.existsSync(model_output_path)) continue;
			
			let geocode_raster = admin_modern.loadPalaeoBinRaster(year, "iso3");
			let landarea_raster = (typeof landuse_Hollinger !== "undefined" && typeof landuse_Hollinger.loadLandAreaGrid === "function") ?
				landuse_Hollinger.loadLandAreaGrid(year) : null;
			
			//1. Generate Gini target raster for this year
			GeoPNG.saveNumberRasterImage({
				file_path: target_raster_path,
				format: "float32",
				width: 4320,
				height: 2160,
				function: (local_index) => {
					if (landarea_raster && !(landarea_raster.data[local_index] > 0)) return 0;
					let byte_index = local_index*4;
					let r = geocode_raster.data[byte_index];
					let g = geocode_raster.data[byte_index + 1];
					let b = geocode_raster.data[byte_index + 2];
					let local_colour_key = `${r},${g},${b}`;
					let local_geocodes = geocode_obj[local_colour_key];
					
					if (local_geocodes) {
						for (let x = 0; x < local_geocodes.length; x++) {
							let country_gini = gapminder_obj[local_geocodes[x]]?.[year];
							if (country_gini !== undefined && !isNaN(country_gini)) {
								return country_gini;
							}
						}
					}
					return 0;
				}
			});
			
			console.log(`Generated target raster for Gapminder OLS: ${target_raster_path}`);
			
			//2. Load covariates and train the model
			let covariates_obj = await Statistics.loadOLSCovariates(target_raster_path, {
				utility_format: "float32",
				covariates_obj: this.covariates_obj,
				formatting_parameters: [year]
			});
			
			if (!covariates_obj.X || covariates_obj.X.length === 0) {
				console.warn(`- No valid pixel samples found for Gapminder year ${year}. Skipping OLS.`);
				continue;
			}
			
			await Statistics.trainOLSModel(model_output_path, covariates_obj, {
				...options,
				lambda: options.lambda,
				key: year.toString()
			});
			trained_count++;
			
			await Blacktraffic.yield();
		}
		
		//3. Compute geometric mean over the trained Gapminder models
		if (overwrite || trained_count > 0 || !fs.existsSync(`${base_dir}geomean_OLS_Gapminder.json`)) {
			try {
				await Statistics.geomeanOLSModels(base_dir, "OLS_Gapminder_", {
					weighting_function: (value) => Math.abs(value)
				});
			} catch (e) {
				console.error(`Error calculating geomean for Gapminder models:`, e);
			}
		}
	}
	
	static async C_trainSubNGiniOLS (arg0_options) {
		//Convert from parameters
		let options = (arg0_options) ? arg0_options : {};
		
		//Initialise options
		if (!options.lambda) options.lambda = 1; //Gini is bounded to [0, 1]
		
		//Declare local instance variables
		let domain = this.options.subngini_domain;
		let target_years = (typeof landuse_HYDE !== "undefined" && typeof landuse_HYDE.getOverlappingYears === "function") ?
			landuse_HYDE.getOverlappingYears({ min: domain[0], max: domain[1] }, options) :
			landuse_HYDE.sorted_hyde_years.filter((y) => y >= domain[0] && y <= domain[1]);
		if (target_years.length === 0) {
			console.log("[gini_OLS] Step C: No overlapping years in SubNGini domain [1990, 2023]; skipping.");
			return;
		}
		
		let subngini_obj = this.getEmpiricalSubNGiniObject();
		let overwrite = (options.overwrite !== undefined) ? options.overwrite : true;
		let trained_count = 0;
		
		let base_dir = this.intermediate_ols_subngini;
		if (!fs.existsSync(base_dir)) fs.mkdirSync(base_dir, { recursive: true });
		
		//1. Pre-evaluate active region keys to ignore always-zero/uninhabited spaces
		let valid_regions = {};
		
		Object.iterate(subngini_obj, (local_key, local_value) => {
			let all_zero = true;
			
			Object.iterate(local_value, (year_key, year_val) => {
				let parsed_val = parseFloat(year_val);
				if (parsed_val !== 0 && !isNaN(parsed_val)) {
					all_zero = false;
				}
			});
			
			if (!all_zero) valid_regions[local_key] = true;
		});
		
		//2. Iterate over target_years to build raster and train OLS models
		for (let i = 0; i < target_years.length; i++) {
			let year = target_years[i];
			let target_raster_path = `${base_dir}gini_target_${year}.png`;
			let model_output_path = `${base_dir}OLS_SubNGini_${year}.json`;
			if (!overwrite && fs.existsSync(model_output_path)) continue;

			//Skip years with zero non-zero SubNGini regional targets so an all-zero model never poisons geomean_OLS_SubNGini
			let has_year_targets = false;
			let reg_keys = Object.keys(valid_regions);
			for (let r_i = 0; r_i < reg_keys.length; r_i++) {
				let v = parseFloat(subngini_obj[reg_keys[r_i]]?.[year]);
				if (v !== 0 && !isNaN(v)) {
					has_year_targets = true;
					break;
				}
			}
			if (!has_year_targets) {
				console.warn(`- No non-zero SubNGini targets found for year ${year}. Skipping training.`);
				continue;
			}
			let local_areal_raster = admin_modern.loadPalaeoBinRaster(year, "subngini");
			let local_landarea_raster = (typeof landuse_Hollinger !== "undefined" && typeof landuse_Hollinger.loadLandAreaGrid === "function") ?
				landuse_Hollinger.loadLandAreaGrid(year) : null;
			
			GeoPNG.saveNumberRasterImage({
				file_path: target_raster_path,
				format: "float32",
				width: 4320,
				height: 2160,
				function: (local_index) => {
					let areal_raster = local_areal_raster;
					if (local_landarea_raster && !(local_landarea_raster.data[local_index] > 0)) return 0;
					let byte_index = local_index * 4;
					let r = areal_raster.data[byte_index];
					let g = areal_raster.data[byte_index + 1];
					let b = areal_raster.data[byte_index + 2];
					let a = areal_raster.data[byte_index + 3];
					let local_colour_key = `${r},${g},${b},${a}`;
					
					if (valid_regions[local_colour_key]) {
						let region_gini = subngini_obj[local_colour_key]?.[year];
						if (region_gini !== undefined && !isNaN(region_gini)) {
							return region_gini;
						}
					}
					return 0;
				}
			});
			
			console.log(`Generated target raster for SubNGini OLS: ${target_raster_path}`);
			
			//3. Load covariates and train the model for this year
			let covariates_obj = await Statistics.loadOLSCovariates(target_raster_path, {
				utility_format: "float32",
				covariates_obj: this.covariates_obj,
				formatting_parameters: [year]
			});
			
			if (!covariates_obj.X || covariates_obj.X.length === 0) {
				console.warn(`- No valid pixel samples found for SubNGini year ${year}. Skipping OLS.`);
				continue;
			}
			
			await Statistics.trainOLSModel(model_output_path, covariates_obj, {
				...options,
				lambda: options.lambda,
				key: year.toString()
			});
			trained_count++;
			
			await Blacktraffic.yield();
		}
		
		//4. Compute geometric mean over all trained SubNGini yearly models
		if (overwrite || trained_count > 0 || !fs.existsSync(`${base_dir}geomean_OLS_SubNGini.json`)) {
			try {
				await Statistics.geomeanOLSModels(base_dir, "OLS_SubNGini_", {
					weighting_function: (value) => Math.abs(value)
				});
			} catch (e) {
				console.error(`Error calculating geomean for SubNGini models:`, e);
			}
		}
	}
	
	static async processRasters (arg0_options) {
		//Convert from parameters
		let options = (arg0_options) ? arg0_options : {};
		
		//Initialise options
		if (!options.exclude) options.exclude = [];
		if (options.skip_training || options.use_existing_models || options.train === false) {
			console.log(`[gini_OLS] Skipping training (using existing models).`);
			return;
		}
		
		if (!options.exclude.includes("A")) await this.A_trainEoscalaOLS(options);
		if (!options.exclude.includes("B")) await this.B_trainGapminderOLS(options);
		if (!options.exclude.includes("C")) await this.C_trainSubNGiniOLS(options);
	}
};