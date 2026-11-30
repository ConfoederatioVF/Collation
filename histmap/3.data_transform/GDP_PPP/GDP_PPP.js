if (typeof fs === "undefined" && typeof require !== "undefined") {
	try { global.fs = require("fs"); } catch (e) {}
}
if (typeof path === "undefined" && typeof require !== "undefined") {
	try { global.path = require("path"); } catch (e) {}
}
if (typeof JSON5 === "undefined" && typeof require !== "undefined") {
	try { global.JSON5 = require("json5"); } catch (e) {}
}
if (typeof cubic_spline === "undefined" && typeof require !== "undefined") {
	try { global.cubic_spline = require("cubic-spline"); } catch (e) {}
}

global.GDP_PPP = class {
	static bf = `${h1}GDP_PPP/`;
	static input_delong_gdp_pc_csv = `${this.bf}delong_gdp_pc.csv`;
	static input_gdp_ppp_national_csv = `${this.bf}gdp_ppp_national_eoscala_1.4.csv`;
	static input_gdp_ppp_world_json = `${this.bf}gdp_ppp_world_eoscala_1.4.json5`;
	static get intermediate_scaled_to_national () {
		return (global.GDP_PPP_pc) ? GDP_PPP_pc.intermediate_gdp_scaled_to_national : `${h3}GDP_PPP_pc/5.scaled_to_national/`;
	}
	
	/**
	 * Returns estimations of World GDP PPP per capita from DeLong's ex-Nordhaus series (delong_gdp_pc.csv).
	 * Converted to 2000$ using BEA US GDP deflator.
	 * 
	 * @returns {Object}
	 */
	static getDelongBaselineObject (arg0_options) {
		//Convert from parameters
		let options = (arg0_options) ? arg0_options : {};

		//Declare local instance variables
		let csv_path = (fs.existsSync(this.input_delong_gdp_pc_csv)) ?
			this.input_delong_gdp_pc_csv :
			path.join((typeof root_dir !== "undefined") ? root_dir : ".", "histmap/1.data_raw/GDP_PPP/delong_gdp_pc.csv");
		let delong_series = {};
		let hyde_years = (typeof landuse_HYDE !== "undefined" && typeof landuse_HYDE.getOverlappingYears === "function") ?
			landuse_HYDE.getOverlappingYears(null, options) :
			((options.years) ? options.years : landuse_HYDE.sorted_hyde_years);
		if (hyde_years.length === 0) return delong_series;
		let raw_csv = File.loadCSVAsJSON(csv_path, { delimiter: ",", mode: "vertical" });
		
		for (let y in raw_csv) {
			let yr = parseInt(y);
			if (yr === 1) yr = 0;
			let val = parseFloat(raw_csv[y].ex_nordhaus_2000?.[0]);
			if (!isNaN(val)) delong_series[yr] = val;
		}
		
		let anchor_years = Object.keys(delong_series).map(Number).filter(Number.isFinite).sort((a, b) => a - b);
		let min_anchor = anchor_years[0];
		let max_anchor = anchor_years[anchor_years.length - 1];
		let max_anchor_val = delong_series[max_anchor];
		let out_obj = Object.cubicSplineInterpolation(delong_series, { years: hyde_years });
		let need_extrap = hyde_years.some((yr) => yr > max_anchor || yr < min_anchor);

		if (need_extrap) {
			let extrap_years = Array.from(new Set(hyde_years.concat([max_anchor])));
			let world_gdp_obj = (typeof this.getWorldGDP_PPPObject === "function") ?
				this.getWorldGDP_PPPObject({ ...options, allow_non_nwm_years: true, years: extrap_years }) : {};
			let world_pop_obj = (typeof population_Global !== "undefined" && typeof population_Global.A_getWorldPopulationObject === "function") ?
				population_Global.A_getWorldPopulationObject({ allow_non_nwm_years: true, years: extrap_years }) : {};
			let anchor_pc = (world_gdp_obj[max_anchor] > 0 && world_pop_obj[max_anchor] > 0) ?
				(world_gdp_obj[max_anchor]/world_pop_obj[max_anchor]) : 0;

			for (let i = 0; i < hyde_years.length; i++) {
				let yr = hyde_years[i];
				if (out_obj[yr] === undefined || !Number.isFinite(out_obj[yr])) {
					if (yr > max_anchor && Number.isFinite(max_anchor_val)) {
						let cur_pc = (world_gdp_obj[yr] > 0 && world_pop_obj[yr] > 0) ?
							(world_gdp_obj[yr]/world_pop_obj[yr]) : 0;
						let ratio = (anchor_pc > 0 && cur_pc > 0) ? cur_pc/anchor_pc : 1;
						out_obj[yr] = max_anchor_val*ratio;
					} else if (yr < min_anchor) {
						out_obj[yr] = delong_series[min_anchor];
					}
				}
			}
		}
		
		//Return statement
		return out_obj;
	}
	
	/**
	 * Returns estimations of World GDP PPP per capita from DeLong's ex-Nordhaus series (delong_gdp_pc.csv).
	 * 
	 * @returns {Object}
	 */
	static getDelongSubsistenceBaselineObject () {
		//Return statement
		return this.getDelongBaselineObject();
	}
	
	/**
	 * Returns the De Long physical subsistence baseline per capita for a given year from the ex-Nordhaus series.
	 * 
	 * @param {number|string} [arg0_year=-10000]
	 * @returns {number}
	 */
	static getDelongSubsistenceBaseline (arg0_year) {
		//Return statement
		return this.getDelongBaseline(arg0_year);
	}
	
	/**
	 * Returns the De Long world average baseline per capita for a given year (defaults to -10000 BC).
	 * 
	 * @param {number|string} [arg0_year=-10000]
	 * @returns {number}
	 */
	static getDelongBaseline (arg0_year) {
		//Convert from parameters
		let year = (arg0_year !== undefined) ? parseInt(arg0_year) : -10000;
		
		//Declare local instance variables
		let b_obj = this.getDelongBaselineObject({ allow_non_nwm_years: true, years: [year, -10000] });
		
		//Return statement
		return (b_obj[year] !== undefined) ? b_obj[year] : b_obj[-10000];
	}
	
	/**
	 * Fetches a {"<year>": {@link number}} map per geocode for GDP PPP,
	 * incorporating relativistic moving deflator and smooth pre-Maddison upward ramp-up
	 * anchored to regional agricultural/urban emergence keyframes from HYDE (Option B).
	 * 
	 * @returns {Object}
	 */
	static getGDP_PPPObject (arg0_options) {
		//Convert from parameters
		let options = (arg0_options) ? arg0_options : {};

		//Declare local instance variables
		let dev_index_file = path.join(
			(typeof root_dir !== "undefined") ? root_dir : ".",
			"histmap/2.data_cleaning/population_Velkscala/velkscala_national_development_index.json"
		);
		let dev_index_cache = {};
		if (fs.existsSync(dev_index_file)) {
			try {
				dev_index_cache = JSON.parse(fs.readFileSync(dev_index_file, "utf8"));
			} catch (e) {
				console.error("[GDP_PPP] Failed loading development index cache:", e);
			}
		} else {
			let dev_index_fallback = path.join(
				(typeof root_dir !== "undefined") ? root_dir : ".",
				"histmap/2.data_cleaning/population_Stadester/stadester_national_development_index.json"
			);
			if (fs.existsSync(dev_index_fallback)) {
				try {
					dev_index_cache = JSON.parse(fs.readFileSync(dev_index_fallback, "utf8"));
				} catch (e) {}
			}
		}
		
		let national_pop_file = path.join(
			(typeof root_dir !== "undefined") ? root_dir : ".",
			"histmap/2.data_cleaning/population_Velkscala/velkscala_national_populations.json"
		);
		let national_populations = {};
		if (fs.existsSync(national_pop_file)) {
			try {
				national_populations = JSON.parse(fs.readFileSync(national_pop_file, "utf8"));
			} catch (e) {
				console.error("[GDP_PPP] Failed loading national populations cache:", e);
			}
		} else {
			let national_pop_fallback = path.join(
				(typeof root_dir !== "undefined") ? root_dir : ".",
				"histmap/2.data_cleaning/population_Stadester/stadester_national_populations.json"
			);
			if (fs.existsSync(national_pop_fallback)) {
				try {
					national_populations = JSON.parse(fs.readFileSync(national_pop_fallback, "utf8"));
				} catch (e) {}
			}
		}
		
		let gdp_ppp_csv = File.loadCSVAsJSON(this.input_gdp_ppp_national_csv, {
			delimiter: ",",
			mode: "vertical"
		});
		let gdp_ppp_obj = {};
		let gdp_pc_obj = {};
		let hyde_years = (typeof landuse_HYDE !== "undefined" && typeof landuse_HYDE.getOverlappingYears === "function") ?
			landuse_HYDE.getOverlappingYears(null, options) :
			((options.years) ? options.years : landuse_HYDE.sorted_hyde_years);
		if (hyde_years.length === 0) return gdp_ppp_obj;
		let raw_maddison_obj = {};
		let world_gdp_obj = this.getWorldGDP_PPPObject({ ...options, years: hyde_years });
		let world_avg_pc = {};
		
		for (let i = 0; i < hyde_years.length; i++) {
			let y = hyde_years[i];
			let p = 0;
			if (national_populations[y]) {
				for (let c in national_populations[y]) p += national_populations[y][c];
			}
			world_avg_pc[y] = (p > 0 && world_gdp_obj[y] > 0) ? (world_gdp_obj[y]/p) : 0;
		}
		let delong_baseline_obj = this.getDelongBaselineObject({ ...options, years: hyde_years });
		let delong_hg_base = this.getDelongBaseline(-10000);
		let delong_sub_base = this.getDelongSubsistenceBaseline(-10000);
		let pop_years_sorted = Object.keys(national_populations).map(Number).filter(Number.isFinite).sort((a, b) => a - b);
		
		//Destructure gdp_ppp_csv into raw_maddison_obj
		Object.iterate(gdp_ppp_csv, (local_key, local_value) => {
			Object.iterate(local_value, (local_geocode, local_string) => {
				if (local_string[0] !== "") {
					let local_gdp_ppp = parseFloat(local_string[0]);
					if (!isNaN(local_gdp_ppp)) {
						if (!raw_maddison_obj[local_geocode]) raw_maddison_obj[local_geocode] = {};
						raw_maddison_obj[local_geocode][local_key] = local_gdp_ppp;
					}
				}
			});
		});
		
		//Map Year 1 empirical entries to Year 0 (HYDE keyframe for 1 AD) and delete key 1
		Object.iterate(raw_maddison_obj, (code, series) => {
			if (series[1] !== undefined) {
				if (series[0] === undefined) series[0] = series[1];
				delete series[1];
			}
		});
		
		//Helper to interpolate national population for any arbitrary year from empirical HYDE timeseries
		let getNationalPopulation = (code, year) => {
			if (national_populations[year]?.[code] > 0) return national_populations[year][code];
			let next_y = null;
			let prev_prev_y = null;
			let prev_y = null;
			for (let i = 0; i < pop_years_sorted.length; i++) {
				let hy = pop_years_sorted[i];
				if (national_populations[hy]?.[code] > 0) {
					if (hy <= year) {
						prev_prev_y = prev_y;
						prev_y = hy;
					}
					if (hy >= year && next_y === null) next_y = hy;
				}
			}
			if (prev_y !== null && next_y !== null && prev_y !== next_y) {
				let p0 = national_populations[prev_y][code];
				let p1 = national_populations[next_y][code];
				let fraction = (year - prev_y) / (next_y - prev_y);
				return p0 + fraction * (p1 - p0);
			}
			if (prev_y !== null) {
				if (year > prev_y && prev_prev_y !== null && prev_y > prev_prev_y && national_populations[prev_prev_y][code] > 0) {
					let cagr = Math.min(0.05, Math.max(-0.05, Math.pow(national_populations[prev_y][code]/national_populations[prev_prev_y][code], 1/(prev_y - prev_prev_y)) - 1));
					return national_populations[prev_y][code]*Math.pow(1 + cagr, year - prev_y);
				}
				return national_populations[prev_y][code];
			}
			if (next_y !== null) return national_populations[next_y][code];
			return 0;
		};
		
		//Process each geocode with intensive per-capita emergence ramp-up
		Object.iterate(raw_maddison_obj, (code, series) => {
			let extant_years = Object.keys(series).map(Number).sort((a, b) => a - b);
			if (extant_years.length === 0) return;
			
			//Convert extant empirical points into intensive per-capita figures
			let pc_series = {};
			extant_years.forEach((yr) => {
				let pop_yr = getNationalPopulation(code, yr);
				if (pop_yr > 0) pc_series[yr] = series[yr] / pop_yr;
			});
			
			let valid_entry_years = Object.keys(pc_series).map(Number).sort((a, b) => a - b);
			if (valid_entry_years.length === 0) return;
			
			let t_first = valid_entry_years[0];
			
			//Pre-entry trajectory: empirical baseline modulated by national development index (skip missing BCE centuries so spline interpolates cleanly)
			for (let i = 0; i < hyde_years.length; i++) {
				let y = hyde_years[i];
				if (y < t_first) {
					let base_y = delong_baseline_obj[y] || delong_hg_base;
					let dev_val = dev_index_cache[y]?.[code]?.dev_index;
					if (dev_val !== undefined && Number.isFinite(dev_val)) {
						pc_series[y] = Math.max(delong_hg_base, base_y*dev_val);
					} else if (y === -10000 || y === hyde_years[0]) {
						pc_series[y] = (y === -10000) ? delong_hg_base : (delong_baseline_obj[y] || delong_hg_base);
					}
				}
			}
			
			//Smooth monotonic interpolation across all NWM years in per-capita space
			let interpolated_pc = Object.cubicSplineInterpolation(pc_series, {
				years: hyde_years
			});
			let max_emp_yr = valid_entry_years[valid_entry_years.length - 1];
			let prev_emp_yr = valid_entry_years[Math.max(0, valid_entry_years.length - 6)];
			let dt_emp = Math.max(1, max_emp_yr - prev_emp_yr);
			let has_country_slope = (valid_entry_years.length >= 2 && pc_series[prev_emp_yr] > 0 && pc_series[max_emp_yr] > 0 && max_emp_yr > prev_emp_yr);
			let country_cagr = has_country_slope ?
				Math.min(0.15, Math.max(-0.10, Math.pow(pc_series[max_emp_yr]/pc_series[prev_emp_yr], 1/dt_emp) - 1)) : 0;
			let anchor_pc_val = (interpolated_pc[max_emp_yr] !== undefined) ? interpolated_pc[max_emp_yr] : pc_series[max_emp_yr];
			
			gdp_pc_obj[code] = {};
			gdp_ppp_obj[code] = {};
			
			for (let i = 0; i < hyde_years.length; i++) {
				let y = hyde_years[i];
				let pop_y = getNationalPopulation(code, y);
				let raw_pc_y = interpolated_pc[y];

				if ((raw_pc_y === undefined || !Number.isFinite(raw_pc_y)) && y > max_emp_yr && Number.isFinite(anchor_pc_val)) {
					if (has_country_slope) {
						raw_pc_y = anchor_pc_val*Math.pow(1 + country_cagr, y - max_emp_yr);
					} else if (world_avg_pc[max_emp_yr] > 0 && world_avg_pc[y] > 0) {
						raw_pc_y = anchor_pc_val*(world_avg_pc[y]/world_avg_pc[max_emp_yr]);
					} else {
						raw_pc_y = anchor_pc_val;
					}
				}
				let pc_y = Math.max(delong_hg_base, raw_pc_y || delong_hg_base);
				
				gdp_pc_obj[code][y] = pc_y;
				gdp_ppp_obj[code][y] = pc_y*pop_y;
			}
		});
		
		//Return statement
		return gdp_ppp_obj;
	}
	
	/**
	 * Returns estimations of World GDP PPP as an object map from DeLong's ex-Nordhaus series (gdp_ppp_world_eoscala_1.4.json5).
	 * 
	 * @returns {Object}
	 */
	static getWorldGDP_PPPObject (arg0_options) {
		//Convert from parameters
		let options = (arg0_options) ? arg0_options : {};

		//Declare local instance variables
		let gdp_ppp_obj = {};
		let hyde_years = (typeof landuse_HYDE !== "undefined" && typeof landuse_HYDE.getOverlappingYears === "function") ?
			landuse_HYDE.getOverlappingYears(null, options) :
			((options.years) ? options.years : landuse_HYDE.sorted_hyde_years);
		if (hyde_years.length === 0) return gdp_ppp_obj;
		let raw_gdp_ppp_obj = JSON5.parse(fs.readFileSync(this.input_gdp_ppp_world_json));
		
		//Iterate over raw_gdp_ppp_obj; populate raw figures
		Object.iterate(raw_gdp_ppp_obj, (local_key, local_value) => {
			Object.iterate(local_value.gdp_ppp, (local_subkey, local_subvalue) => {
				let local_scalar = Math.returnSafeNumber(local_value?.scalar, 1);
				let local_gdp_ppp = local_subvalue*local_scalar;
				
				if (!gdp_ppp_obj[local_subkey]) {
					gdp_ppp_obj[local_subkey] = [local_gdp_ppp];
				} else {
					gdp_ppp_obj[local_subkey].push(local_gdp_ppp);
				}
			});
		});
		let anchor_obj = {};
		Object.iterate(gdp_ppp_obj, (local_key, local_value) => {
			let gmean = Math.weightedGeometricMean(local_value);
			gdp_ppp_obj[local_key] = gmean;
			anchor_obj[parseInt(local_key)] = gmean;
		});
		
		let anchor_years = Object.keys(anchor_obj).map(Number).filter(Number.isFinite).sort((a, b) => a - b);
		let min_anchor = anchor_years[0];
		let max_anchor = anchor_years[anchor_years.length - 1];
		let prev_anchor = anchor_years[Math.max(0, anchor_years.length - 6)];
		let dt_anchor = Math.max(1, max_anchor - prev_anchor);
		let trailing_cagr = (anchor_obj[prev_anchor] > 0 && anchor_obj[max_anchor] > 0) ?
			Math.min(0.15, Math.max(-0.10, Math.pow(anchor_obj[max_anchor]/anchor_obj[prev_anchor], 1/dt_anchor) - 1)) : 0;
		let out_obj = Object.cubicSplineInterpolation(gdp_ppp_obj, { years: hyde_years });

		for (let i = 0; i < hyde_years.length; i++) {
			let yr = hyde_years[i];
			if (out_obj[yr] === undefined || !Number.isFinite(out_obj[yr])) {
				if (yr > max_anchor) {
					out_obj[yr] = anchor_obj[max_anchor]*Math.pow(1 + trailing_cagr, yr - max_anchor);
				} else if (yr < min_anchor) {
					out_obj[yr] = anchor_obj[min_anchor];
				}
			}
		}

		//Return statement
		return out_obj;
	}
	
	static async A_scaleGDP_PPPRastersToNational (arg0_options) {
		//Convert from parameters
		let options = (arg0_options) ? arg0_options : {};
		
		//Declare local instance variables
		let hyde_years = (typeof landuse_HYDE !== "undefined" && typeof landuse_HYDE.getOverlappingYears === "function") ?
			landuse_HYDE.getOverlappingYears(null, options) : landuse_HYDE.sorted_hyde_years;
		if (hyde_years.length === 0) return [];
		let geocode_obj = admin_modern.getISO3ColourcodesObject();
		let geocodes_raster_path = admin_modern.input_geocodes_raster;
		let gdp_ppp_obj = this.getGDP_PPPObject({ ...options, years: hyde_years });
		let out_dir = (typeof path !== "undefined") ? path.resolve(this.intermediate_scaled_to_national) : this.intermediate_scaled_to_national;
		let overwrite = (options.overwrite !== undefined) ? options.overwrite : true;
		let target_years = [];
		
		if (!fs.existsSync(out_dir)) fs.mkdirSync(out_dir, { recursive: true });
		
		for (let i = 0; i < hyde_years.length; i++) {
			let local_input_path = `${this.intermediate_normalised_to_global}GDP_PPP_${hyde_years[i]}.png`;
			let local_output_path = `${this.intermediate_scaled_to_national}GDP_PPP_${hyde_years[i]}.png`;
			
			if (fs.existsSync(local_input_path) && (overwrite || !fs.existsSync(local_output_path)))
				target_years.push(hyde_years[i]);
		}
		
		if (target_years.length === 0) return [];
		
		//Return statement
		return GeoPNG.processTimeseriesParallel({
			concurrency: options.concurrency || 8,
			items: target_years,
			name: "GDP_PPP Scale to National",
			task_generator: (year) => {
				let target_gdp_map = {};
				let all_codes = Object.keys(gdp_ppp_obj);
				for (let x = 0; x < all_codes.length; x++) {
					let code = all_codes[x];
					let val = gdp_ppp_obj[code]?.[year];
					if (val !== undefined) target_gdp_map[code] = val;
				}
				
				return {
					format: "float32",
					geocode_map: geocode_obj,
					geocodes_raster_path: geocodes_raster_path,
					input_path: `${this.intermediate_normalised_to_global}GDP_PPP_${year}.png`,
					output_path: `${this.intermediate_scaled_to_national}GDP_PPP_${year}.png`,
					target_gdp_map: target_gdp_map,
					type: "scale_to_national"
				};
			},
			handler: async (year) => {
				let geocode_raster = GeoPNG.loadImage(geocodes_raster_path);
				let local_ols_file_path = `${this.intermediate_normalised_to_global}GDP_PPP_${year}.png`;
				let local_output_file = `${this.intermediate_scaled_to_national}GDP_PPP_${year}.png`;
				let local_gdp_ppp_scalars = {};
				let local_gdp_ppp_sums = {};
				let local_ols_raster = GeoPNG.loadNumberRasterImage(local_ols_file_path, { format: "float32" });
				
				GeoPNG.operateNumberRasterImage({
					file_path: local_ols_file_path,
					format: "float32",
					function: (local_index, local_value) => {
						let local_colour_key = [
							geocode_raster.data[local_index],
							geocode_raster.data[local_index + 1],
							geocode_raster.data[local_index + 2]
						].join(",");
						let local_geocodes = geocode_obj[local_colour_key];
						
						if (local_geocodes)
							for (let x = 0; x < local_geocodes.length; x++)
								Object.modifyValue(local_gdp_ppp_sums, local_geocodes[x], local_value);
					}
				});
				
				Object.iterate(local_gdp_ppp_sums, (local_key, local_value) => {
					let local_actual_gdp_ppp = gdp_ppp_obj[local_key]?.[year];
					local_gdp_ppp_scalars[local_key] = (local_actual_gdp_ppp && local_value > 0) ? local_actual_gdp_ppp/local_value : 1;
				});
				
				GeoPNG.saveNumberRasterImage({
					file_path: local_output_file,
					format: "float32",
					height: 2160,
					width: 4320,
					function: (local_index) => {
						let byte_index = local_index*4;
						let local_colour_key = [
							geocode_raster.data[byte_index], 
							geocode_raster.data[byte_index + 1],
							geocode_raster.data[byte_index + 2]
						].join(",");
						let local_geocodes = geocode_obj[local_colour_key];
						let local_value = local_ols_raster.data[local_index];
						
						if (local_geocodes)
							for (let x = 0; x < local_geocodes.length; x++) {
								let local_gdp_ppp = gdp_ppp_obj[local_geocodes[x]]?.[year];
								if (local_gdp_ppp)
									return local_value*local_gdp_ppp_scalars[local_geocodes[x]];
							}
						return local_value;
					}
				});
			}
		});
	}
	
	static async B_scaleGDP_PPPRastersToGlobal (arg0_input_folder, arg1_output_folder, arg2_options) {
		//Convert from parameters
		let input_folder = arg0_input_folder;
		let output_folder = arg1_output_folder;
		let options = (arg2_options) ? arg2_options : {};
		
		//Declare local instance variables
		let hyde_years = (typeof landuse_HYDE !== "undefined" && typeof landuse_HYDE.getOverlappingYears === "function") ?
			landuse_HYDE.getOverlappingYears(null, options) : landuse_HYDE.sorted_hyde_years;
		let out_dir = (typeof path !== "undefined") ? path.resolve(output_folder) : output_folder;
		let overwrite = (options.overwrite !== undefined) ? options.overwrite : true;
		let target_years = [];
		if (hyde_years.length === 0) return [];
		let world_gdp_ppp_obj = this.getWorldGDP_PPPObject({ ...options, years: hyde_years });
		
		if (!fs.existsSync(out_dir)) fs.mkdirSync(out_dir, { recursive: true });
		
		for (let i = 0; i < hyde_years.length; i++) {
			let local_input_path = `${input_folder}GDP_PPP_${hyde_years[i]}.png`;
			let local_output_path = `${output_folder}GDP_PPP_${hyde_years[i]}.png`;
			
			if (fs.existsSync(local_input_path) && (overwrite || !fs.existsSync(local_output_path)))
				target_years.push(hyde_years[i]);
		}
		
		if (target_years.length === 0) return [];
		
		//Return statement
		return GeoPNG.processTimeseriesParallel({
			concurrency: options.concurrency || 8,
			items: target_years,
			name: "GDP_PPP Scale to Global",
			task_generator: (year) => ({
				format: "float32",
				input_path: `${input_folder}GDP_PPP_${year}.png`,
				output_path: `${output_folder}GDP_PPP_${year}.png`,
				target: world_gdp_ppp_obj[year],
				type: "scale_to_global"
			}),
			handler: async (year) => {
				let local_input_path = `${input_folder}GDP_PPP_${year}.png`;
				let local_output_path = `${output_folder}GDP_PPP_${year}.png`;
				let local_target = world_gdp_ppp_obj[year];
				
				let local_input_png = GeoPNG.loadNumberRasterImage(local_input_path, { format: "float32" });
				let local_input_sum = GeoPNG.getImageSum(local_input_path, { format: "float32" });
				let local_scalar = (local_input_sum > 0) ? local_target/local_input_sum : 1;
				
				GeoPNG.saveNumberRasterImage({
					file_path: local_output_path,
					format: "float32",
					width: 4320,
					height: 2160,
					function: (local_index) => local_input_png.data[local_index]*local_scalar
				});
			}
		});
	}
	
	static async processRasters (arg0_options) {
		//Return statement; Delegate to unified GDP_PPP_pc pipeline
		if (global.GDP_PPP_pc) return GDP_PPP_pc.processRasters(arg0_options);
	}
};