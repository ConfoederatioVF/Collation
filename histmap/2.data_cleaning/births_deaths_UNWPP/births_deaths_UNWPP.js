global.births_deaths_UNWPP = class {
	static bf = `${h2}/births_deaths_UNWPP/`;
	static input_female_fertility_csv = `${h1}/births_deaths_UNWPP/fertility_by_maternal_age.csv`;
	static input_female_deaths_csv = `${h1}/births_deaths_UNWPP/deaths_single_age_female.csv`;
	static input_male_deaths_csv = `${h1}/births_deaths_UNWPP/deaths_single_age_male.csv`;
	static intermediate_backcalculated_births_folder = `${this.bf}/0.backcalculated_births/`;
	static intermediate_backcalculated_female_deaths_folder = `${this.bf}/0.backcalculated_female_deaths/`;
	static intermediate_backcalculated_male_deaths_folder = `${this.bf}/0.backcalculated_male_deaths/`;
	static output_crude_births_folder = `${this.bf}/1.crude_births/`;
	static output_female_crude_deaths_folder = `${this.bf}/1.female_crude_deaths/`;
	static output_male_crude_deaths_folder = `${this.bf}/1.male_crude_deaths/`;
	
	/**
	 * Resolves the maximum available UNWPP year across parsed fertility/mortality records, bounded to [2023, 2026].
	 *
	 * @param {Object} [arg0_data]
	 * @returns {number}
	 */
	static _getMaxUNWPPYear (arg0_data) {
		//Convert from parameters
		let data = (arg0_data) ? arg0_data : this.births_data;
		let max_yr = 2023;

		if (data) {
			let codes = Object.keys(data);
			for (let i = 0; i < codes.length; i++) {
				let yrs = Object.keys(data[codes[i]] || {});
				for (let y = 0; y < yrs.length; y++) {
					let parsed = parseInt(yrs[y], 10);
					if (Number.isFinite(parsed) && parsed > max_yr && parsed <= 2026) max_yr = parsed;
				}
			}
		}

		//Return statement
		return max_yr;
	}

	/**
	 * Helper function to compute national sums of a number raster via ISO3 geocodes.
	 * @param {Object} arg0_raster - The loaded number raster.
	 * @param {Object} arg1_geocode_obj - The colour-key to ISO3 lookup object.
	 * @param {Object} arg2_geocode_raster - The loaded geocode RGBA raster.
	 * @returns {Object} An object mapping ISO3 codes to raster sums.
	 */
	static _getNationalSums (arg0_raster, arg1_geocode_obj, arg2_geocode_raster) {
		//Convert from parameters
		let raster = arg0_raster;
		let geocode_obj = arg1_geocode_obj;
		let geocode_raster = arg2_geocode_raster;
		
		//Declare local instance variables
		let sums = {};
		
		//Iterate over all pixels and bucket by national geocode
		for (let i = 0; i < raster.data.length; i++) {
			let local_value = raster.data[i];
			
			if (isNaN(local_value) || local_value <= 0) continue;
			
			let byte_index = i * 4;
			let local_colour_key = [
				geocode_raster.data[byte_index],
				geocode_raster.data[byte_index + 1],
				geocode_raster.data[byte_index + 2]
			].join(",");
			let local_geocodes = geocode_obj[local_colour_key];
			
			if (local_geocodes)
				for (let x = 0; x < local_geocodes.length; x++)
					Object.modifyValue(sums, local_geocodes[x], local_value);
		}
		
		//Return statement
		return sums;
	}
	
	/**
	 * Parses the UNWPP fertility and deaths CSVs into national aggregates.
	 * Births are summed across all maternal age cohorts into a crude national total.
	 * Deaths are binned into sex-specific cohorts with female/male totals.
	 * All values are converted from thousands into absolute counts.
	 */
	static async A_getUNWPPGroups () {
		//Declare local instance variables
		let births_data = {};
		let deaths_data = {};
		
		//Load the CSVs using the provided utility
		let fertility_csv = File.loadCSVAsArray(this.input_female_fertility_csv, { delimiter: ";" });
		let female_deaths_csv = File.loadCSVAsArray(this.input_female_deaths_csv, { delimiter: ";" });
		let male_deaths_csv = File.loadCSVAsArray(this.input_male_deaths_csv, { delimiter: ";" });
		
		//Helper function to parse UNWPP strings and multiply by 1000
		let parseUNNumber = function (val) {
			if (!val) return 0;
			return Number(val.toString().replace(/\s/g, '')) * 1000;
		};
		
		//Helper function to aggregate 1-year columns into flat WorldPop cohorts (f_00, f_01, etc.)
		let processRowToCohorts = function (row, prefix) {
			let cohorts = {};
			
			cohorts[`${prefix}00`] = parseUNNumber(row["0"]);
			
			cohorts[`${prefix}01`] = 0;
			for (let i = 1; i <= 4; i++) cohorts[`${prefix}01`] += parseUNNumber(row[i.toString()]);
			
			for (let base = 5; base <= 75; base += 5) {
				let key = base.toString().padStart(2, "0");
				cohorts[`${prefix}${key}`] = 0;
				for (let i = 0; i <= 4; i++) {
					cohorts[`${prefix}${key}`] += parseUNNumber(row[(base + i).toString()]);
				}
			}
			
			cohorts[`${prefix}80`] = 0;
			for (let i = 80; i <= 99; i++) cohorts[`${prefix}80`] += parseUNNumber(row[i.toString()]);
			cohorts[`${prefix}80`] += parseUNNumber(row["100+"]);
			
			return cohorts;
		};
		
		//Process Fertility Data (maternal age cohorts summed into crude national births)
		for (let i = 0; i < fertility_csv.length; i++) {
			let row = fertility_csv[i];
			let iso3 = row["ISO3 Alpha-code"];
			let year = row["Year"] ? row["Year"].toString().trim() : null;
			
			if (iso3 && year) {
				if (!births_data[iso3]) births_data[iso3] = {};
				
				let local_cohorts = processRowToCohorts(row, "f_");
				let local_total = 0;
				Object.iterate(local_cohorts, (local_key, local_value) => {
					local_total += local_value;
				});
				local_cohorts.total = local_total;
				
				births_data[iso3][year] = local_cohorts;
			}
		}
		
		//Process Deaths Data (sex-specific cohorts with female/male totals)
		let ingestDeaths = function (csv, prefix, total_key) {
			for (let i = 0; i < csv.length; i++) {
				let row = csv[i];
				let iso3 = row["ISO3 Alpha-code"];
				let year = row["Year"] ? row["Year"].toString().trim() : null;
				
				if (iso3 && year) {
					if (!deaths_data[iso3]) deaths_data[iso3] = {};
					if (!deaths_data[iso3][year]) deaths_data[iso3][year] = {};
					
					let local_cohorts = processRowToCohorts(row, prefix);
					let local_total = 0;
					Object.iterate(local_cohorts, (local_key, local_value) => {
						local_total += local_value;
					});
					
					Object.assign(deaths_data[iso3][year], local_cohorts);
					deaths_data[iso3][year][total_key] = local_total;
				}
			}
		};
		
		ingestDeaths(female_deaths_csv, "f_", "f_total");
		ingestDeaths(male_deaths_csv, "m_", "m_total");
		
		//Save to the class as static variables and return
		this.births_data = births_data;
		this.deaths_data = deaths_data;
		return { births: births_data, deaths: deaths_data };
	}
	
	/**
	 * Backcalculates births/deaths over the UNWPP domain (1950-2020) using Kummu rasters
	 * as the observed spatial base, scaled to UNWPP national totals. Years inside Kummu's
	 * range (2000-2019) use that year's own raster as the base; out-of-range years
	 * backcalculate from the nearest boundary year (2000 or 2019).
	 *
	 * The ensemble is inherent: Kummu supplies the spatial pattern, UNWPP supplies the
	 * national totals and the male/female death split. This avoids inferring vital events
	 * from population stocks, which migration would distort.
	 *
	 * UNWPP occasionally records literal zeroes for an entire country-year (a known data
	 * glitch on their end, e.g. Estonian female mortality). Each variable is assessed
	 * independently: where UNWPP reports zero or missing data, Kummu crude rates are
	 * held constant and backprojected, with aggregates scaled by national population
	 * change between the base and target years.
	 */
	static async B_backcalculateFromKummu (arg0_options) {
		//Convert from parameters
		let options = (arg0_options) ? arg0_options : {};
		let overwrite = (options.overwrite !== undefined) ? options.overwrite : true;

		//Declare local instance variables
		let groups = (this.births_data && this.deaths_data) ? { births: this.births_data, deaths: this.deaths_data } : await this.A_getUNWPPGroups();
		let births_data = groups.births;
		let deaths_data = groups.deaths;
		let max_unwpp_year = this._getMaxUNWPPYear(births_data);

		let needs_hmd_base = (typeof landuse_HYDE !== "undefined" && typeof landuse_HYDE.getOverlappingYears === "function") ?
			landuse_HYDE.getOverlappingYears({ min: 1749, max: 1949 }, options).length > 0 : true;
		let unwpp_years = (typeof landuse_HYDE !== "undefined" && typeof landuse_HYDE.getOverlappingYears === "function") ?
			landuse_HYDE.getOverlappingYears({ min: 1950, max: max_unwpp_year }, {
				...options,
				force_anchors: needs_hmd_base,
				include_anchors: needs_hmd_base ? [1950] : []
			}) : ((options.years) ? options.years.filter((y) => y >= 1950 && y <= max_unwpp_year) : Array.getFilledDomain(1950, max_unwpp_year));
		if (unwpp_years.length === 0) {
			console.log(`[births_deaths_UNWPP] Step B: No overlapping years in [1950, ${max_unwpp_year}] (nor 1950 HMD base needed); skipping.`);
			return;
		}
		
		let geocode_obj = admin_modern.getISO3ColourcodesObject();
		
		let available_kummu_years = [];
		if (fs.existsSync(births_deaths_Kummu.output_births_folder)) {
			let kf = fs.readdirSync(births_deaths_Kummu.output_births_folder);
			for (let i = 0; i < kf.length; i++) {
				let m = kf[i].match(/^births_(\d+)\.png$/);
				if (m && fs.existsSync(`${births_deaths_Kummu.output_deaths_folder}deaths_${m[1]}.png`))
					available_kummu_years.push(parseInt(m[1], 10));
			}
			available_kummu_years.sort((a, b) => a - b);
		}
		if (available_kummu_years.length === 0) available_kummu_years = births_deaths_Kummu.years;
		
		//Base raster cache (ordered iteration means each base is loaded once)
		let base_births_macro_rates = {};
		let base_births_raster = null;
		let base_births_sums = null;
		let base_deaths_macro_rates = {};
		let base_deaths_raster = null;
		let base_deaths_sums = null;
		let base_popc_raster = null;
		let base_popc_sums = null;
		let current_base_year = null;
		
		//Iterate over temporal bounds
		for (let y = 0; y < unwpp_years.length; y++) {
			let local_year = unwpp_years[y];
			
			let births_output_path = `${this.intermediate_backcalculated_births_folder}births_${local_year}.png`;
			let female_deaths_output_path = `${this.intermediate_backcalculated_female_deaths_folder}female_deaths_${local_year}.png`;
			let male_deaths_output_path = `${this.intermediate_backcalculated_male_deaths_folder}male_deaths_${local_year}.png`;
			
			if (!overwrite && fs.existsSync(births_output_path) && fs.existsSync(female_deaths_output_path) && fs.existsSync(male_deaths_output_path)) continue;
			
			//Resolve nearest available Kummu base year on disk
			let base_year = available_kummu_years[0];
			let best_dist = Math.abs(local_year - base_year);
			for (let ky = 1; ky < available_kummu_years.length; ky++) {
				let d = Math.abs(local_year - available_kummu_years[ky]);
				if (d < best_dist) {
					best_dist = d;
					base_year = available_kummu_years[ky];
				}
			}
			
			//(Re)load base rasters and national sums only when the base year changes
			if (base_year !== current_base_year) {
				let base_births_path = `${births_deaths_Kummu.output_births_folder}births_${base_year}.png`;
				let base_deaths_path = `${births_deaths_Kummu.output_deaths_folder}deaths_${base_year}.png`;
				let base_popc_path = (global.population_Velkscala?.input_popc_folder) ?
					`${population_Velkscala.input_popc_folder}population_${base_year}.png` :
					`${population_Stadester.input_popc_folder}stadester_population_${base_year}.png`;
				if (!fs.existsSync(base_popc_path) && typeof population_Stadester !== "undefined")
					base_popc_path = `${population_Stadester.input_popc_folder}stadester_population_${base_year}.png`;
				
				if (!fs.existsSync(base_births_path) || !fs.existsSync(base_deaths_path) || !fs.existsSync(base_popc_path)) {
					console.warn(`[WARN] Missing Kummu/Stadester base rasters for base year ${base_year}. Skipping ${local_year}.`);
					current_base_year = null;
					continue;
				}
				
				base_births_raster = GeoPNG.loadNumberRasterImage(base_births_path, { format: "float32" });
				base_deaths_raster = GeoPNG.loadNumberRasterImage(base_deaths_path, { format: "float32" });
				base_popc_raster = GeoPNG.loadNumberRasterImage(base_popc_path, { format: "float32" });
				
				let base_geocode_raster = admin_modern.loadPalaeoBinRaster(base_year, "iso3");
				base_births_sums = this._getNationalSums(base_births_raster, geocode_obj, base_geocode_raster);
				base_deaths_sums = this._getNationalSums(base_deaths_raster, geocode_obj, base_geocode_raster);
				base_popc_sums = this._getNationalSums(base_popc_raster, geocode_obj, base_geocode_raster);
				
				//Derive national macro crude rates for spatial gap fallback
				base_births_macro_rates = {};
				base_deaths_macro_rates = {};
				Object.iterate(base_popc_sums, (local_iso, local_base_pop) => {
					if (local_base_pop > 0) {
						if (base_births_sums[local_iso] > 0) base_births_macro_rates[local_iso] = base_births_sums[local_iso] / local_base_pop;
						if (base_deaths_sums[local_iso] > 0) base_deaths_macro_rates[local_iso] = base_deaths_sums[local_iso] / local_base_pop;
					}
				});
				
				current_base_year = base_year;
				console.log(`- Loaded Kummu base spatial masks from ${base_year}`);
			}
			
			//Load target-year Velkscala/Stadestér population anchor raster
			let target_popc_path = (global.population_Velkscala?.input_popc_folder) ?
				`${population_Velkscala.input_popc_folder}population_${local_year}.png` :
				`${population_Stadester.input_popc_folder}stadester_population_${local_year}.png`;
			if (!fs.existsSync(target_popc_path) && typeof population_Stadester !== "undefined")
				target_popc_path = `${population_Stadester.input_popc_folder}stadester_population_${local_year}.png`;
			if (!fs.existsSync(target_popc_path)) continue;
			let geocode_raster = admin_modern.loadPalaeoBinRaster(local_year, "iso3");
			let target_popc_raster = GeoPNG.loadNumberRasterImage(target_popc_path, { format: "float32" });
			
			//Compute local demographic propensities weighted by target population
			let total_pixels = target_popc_raster.data.length;
			let expected_births = new Float32Array(total_pixels);
			let expected_births_sums = {};
			let expected_female_deaths = new Float32Array(total_pixels);
			let expected_female_deaths_sums = {};
			let expected_male_deaths = new Float32Array(total_pixels);
			let expected_male_deaths_sums = {};
			
			for (let i = 0; i < total_pixels; i++) {
				let local_target_pop = target_popc_raster.data[i];
				if (local_target_pop <= 0) continue;
				
				let byte_index = i * 4;
				let local_colour_key = [
					geocode_raster.data[byte_index],
					geocode_raster.data[byte_index + 1],
					geocode_raster.data[byte_index + 2]
				].join(",");
				let local_geocodes = geocode_obj[local_colour_key];
				
				let primary_iso = (local_geocodes && local_geocodes.length > 0) ? local_geocodes[0] : "GLOBAL";
				let local_base_b = base_births_raster.data[i];
				let local_base_d = base_deaths_raster.data[i];
				let local_base_p = base_popc_raster.data[i];
				
				let local_rate_b = (local_base_p > 0 && local_base_b > 0) ? (local_base_b / local_base_p) : (base_births_macro_rates[primary_iso] || 0.02);
				let local_rate_d = (local_base_p > 0 && local_base_d > 0) ? (local_base_d / local_base_p) : (base_deaths_macro_rates[primary_iso] || 0.015);
				
				let exp_b = local_target_pop * local_rate_b;
				let exp_fd = local_target_pop * local_rate_d * 0.5;
				let exp_md = local_target_pop * local_rate_d * 0.5;
				
				expected_births[i] = exp_b;
				expected_female_deaths[i] = exp_fd;
				expected_male_deaths[i] = exp_md;
				
				if (local_geocodes)
					for (let x = 0; x < local_geocodes.length; x++) {
						let local_iso = local_geocodes[x];
						Object.modifyValue(expected_births_sums, local_iso, exp_b);
						Object.modifyValue(expected_female_deaths_sums, local_iso, exp_fd);
						Object.modifyValue(expected_male_deaths_sums, local_iso, exp_md);
					}
			}
			
			//Determine per-ISO scaling factors against UNWPP national totals
			let births_scalars = {};
			let female_deaths_scalars = {};
			let male_deaths_scalars = {};
			
			Object.iterate(expected_births_sums, (local_iso, local_exp_b) => {
				let local_actual_births = births_data[local_iso]?.[local_year]?.total;
				if (local_actual_births > 0 && local_exp_b > 0)
					births_scalars[local_iso] = local_actual_births / local_exp_b;
				else
					births_scalars[local_iso] = 1;
			});
			
			Object.iterate(expected_female_deaths_sums, (local_iso, local_exp_fd) => {
				let local_actual_fd = deaths_data[local_iso]?.[local_year]?.f_total;
				if (local_actual_fd > 0 && local_exp_fd > 0)
					female_deaths_scalars[local_iso] = local_actual_fd / local_exp_fd;
				else
					female_deaths_scalars[local_iso] = 1;
			});
			
			Object.iterate(expected_male_deaths_sums, (local_iso, local_exp_md) => {
				let local_actual_md = deaths_data[local_iso]?.[local_year]?.m_total;
				if (local_actual_md > 0 && local_exp_md > 0)
					male_deaths_scalars[local_iso] = local_actual_md / local_exp_md;
				else
					male_deaths_scalars[local_iso] = 1;
			});
			
			//Helper to resolve a per-pixel scalar from geocodes
			let resolveScalar = function (local_index, scalar_obj, fallback) {
				let byte_index = local_index * 4;
				let local_colour_key = [
					geocode_raster.data[byte_index],
					geocode_raster.data[byte_index + 1],
					geocode_raster.data[byte_index + 2]
				].join(",");
				let local_geocodes = geocode_obj[local_colour_key];
				
				if (local_geocodes)
					for (let x = 0; x < local_geocodes.length; x++)
						if (scalar_obj[local_geocodes[x]] !== undefined)
							return scalar_obj[local_geocodes[x]];
				
				return fallback;
			};
			
			//Dump backcalculated rasters to the file system
			GeoPNG.saveNumberRasterImage({
				file_path: births_output_path,
				format: "float32",
				width: target_popc_raster.width,
				height: target_popc_raster.height,
				function: (local_index) => {
					return expected_births[local_index] * resolveScalar(local_index, births_scalars, 1);
				}
			});
			GeoPNG.saveNumberRasterImage({
				file_path: female_deaths_output_path,
				format: "float32",
				width: target_popc_raster.width,
				height: target_popc_raster.height,
				function: (local_index) => {
					return expected_female_deaths[local_index] * resolveScalar(local_index, female_deaths_scalars, 1);
				}
			});
			GeoPNG.saveNumberRasterImage({
				file_path: male_deaths_output_path,
				format: "float32",
				width: target_popc_raster.width,
				height: target_popc_raster.height,
				function: (local_index) => {
					return expected_male_deaths[local_index] * resolveScalar(local_index, male_deaths_scalars, 1);
				}
			});
			
			console.log(`Processed backcalculation for ${local_year} (base: ${base_year})`);
			await Blacktraffic.yield();
		}
	}
	
	/**
	 * Clamps backcalculated rasters to the Stadestér population footprint for each year.
	 * Pixels where Stadestér asserts zero population are strictly zeroed; national totals
	 * are re-anchored exactly to UNWPP over the populated footprint. Pixels populated in
	 * the target year but empty in the Kummu base (e.g. shifting coastlines, frontier
	 * settlement) are injected at the national crude rate proportional to local population.
	 *
	 * UNWPP zeroes are data glitches, not truth: where UNWPP records zero or missing
	 * totals for a variable, no re-anchoring occurs and the rate-preserving
	 * backcalculation from step B passes through natively.
	 */
	static async C_clampToStadester (arg0_options) {
		//Convert from parameters
		let options = (arg0_options) ? arg0_options : {};
		let overwrite = (options.overwrite !== undefined) ? options.overwrite : true;

		//Declare local instance variables
		let groups = (this.births_data && this.deaths_data) ? { births: this.births_data, deaths: this.deaths_data } : await this.A_getUNWPPGroups();
		let births_data = groups.births;
		let deaths_data = groups.deaths;
		
		let geocode_obj = admin_modern.getISO3ColourcodesObject();
		
		let max_unwpp_year = this._getMaxUNWPPYear(births_data);
		let needs_hmd_base = (typeof landuse_HYDE !== "undefined" && typeof landuse_HYDE.getOverlappingYears === "function") ?
			landuse_HYDE.getOverlappingYears({ min: 1749, max: 1949 }, options).length > 0 : true;
		let unwpp_years = (typeof landuse_HYDE !== "undefined" && typeof landuse_HYDE.getOverlappingYears === "function") ?
			landuse_HYDE.getOverlappingYears({ min: 1950, max: max_unwpp_year }, {
				...options,
				force_anchors: needs_hmd_base,
				include_anchors: needs_hmd_base ? [1950] : []
			}) : ((options.years) ? options.years.filter((y) => y >= 1950 && y <= max_unwpp_year) : Array.getFilledDomain(1950, max_unwpp_year));
		if (unwpp_years.length === 0) {
			console.log(`[births_deaths_UNWPP] Step C: No overlapping years in [1950, ${max_unwpp_year}] (nor 1950 HMD base needed); skipping.`);
			return;
		}
		
		//Define the three raster series to clamp: [intermediate_path, output_path, UNWPP total accessor]
		let raster_series = [
			[this.intermediate_backcalculated_births_folder, this.output_crude_births_folder, "births", (iso, year) => births_data[iso]?.[year]?.total],
			[this.intermediate_backcalculated_female_deaths_folder, this.output_female_crude_deaths_folder, "female_deaths", (iso, year) => deaths_data[iso]?.[year]?.f_total],
			[this.intermediate_backcalculated_male_deaths_folder, this.output_male_crude_deaths_folder, "male_deaths", (iso, year) => deaths_data[iso]?.[year]?.m_total]
		];
		
		//Iterate over temporal bounds
		for (let y = 0; y < unwpp_years.length; y++) {
			let local_year = unwpp_years[y];
			let pop_path = (global.population_Velkscala?.input_popc_folder) ?
				`${population_Velkscala.input_popc_folder}population_${local_year}.png` :
				`${population_Stadester.input_popc_folder}stadester_population_${local_year}.png`;
			if (!fs.existsSync(pop_path) && typeof population_Stadester !== "undefined")
				pop_path = `${population_Stadester.input_popc_folder}stadester_population_${local_year}.png`;
			
			//Guard clause if no Stadestér/Velkscala temporal anchor exists for this year
			if (!fs.existsSync(pop_path)) continue;
			
			console.log(`Processing Stadester clamping of births/deaths for year: ${local_year}`);
			
			//1. Load Stadester popc anchor raster and compute national population sums
			let geocode_raster = admin_modern.loadPalaeoBinRaster(local_year, "iso3");
			let stadester_raster = GeoPNG.loadNumberRasterImage(pop_path, {
				format: "float32"
			});
			let stadester_sums = this._getNationalSums(stadester_raster, geocode_obj, geocode_raster);
			
			//2. Clamp each raster series to the Stadestér footprint
			for (let s = 0; s < raster_series.length; s++) {
				let input_folder = raster_series[s][0];
				let output_folder = raster_series[s][1];
				let file_prefix = raster_series[s][2];
				let total_accessor = raster_series[s][3];
				
				let backcalc_path = `${input_folder}${file_prefix}_${local_year}.png`;
				let clamped_output_path = `${output_folder}${file_prefix}_${local_year}.png`;
				
				if (!fs.existsSync(backcalc_path)) continue;
				if (!overwrite && fs.existsSync(clamped_output_path)) continue;
				
				let backcalc_raster = GeoPNG.loadNumberRasterImage(backcalc_path, {
					format: "float32"
				});
				
				//Compute national backcalc sums and macro rates over populated pixels
				let backcalc_pop_sums = {};
				let backcalc_sums = {};
				for (let i = 0; i < backcalc_raster.data.length; i++) {
					let local_pop = stadester_raster.data[i];
					if (local_pop <= 0) continue;
					
					let local_value = backcalc_raster.data[i];
					if (isNaN(local_value) || local_value <= 0) continue;
					
					let byte_index = i * 4;
					let local_colour_key = [
						geocode_raster.data[byte_index],
						geocode_raster.data[byte_index + 1],
						geocode_raster.data[byte_index + 2]
					].join(",");
					let local_geocodes = geocode_obj[local_colour_key];
					
					if (local_geocodes)
						for (let x = 0; x < local_geocodes.length; x++) {
							let local_iso = local_geocodes[x];
							Object.modifyValue(backcalc_sums, local_iso, local_value);
							Object.modifyValue(backcalc_pop_sums, local_iso, local_pop);
						}
				}
				
				let national_macro_rates = {};
				Object.iterate(backcalc_pop_sums, (local_iso, local_pop) => {
					if (local_pop > 0 && backcalc_sums[local_iso] > 0)
						national_macro_rates[local_iso] = backcalc_sums[local_iso] / local_pop;
				});
				
				//Compute total expected demographic mass across all populated pixels
				let expected_national_mass = {};
				for (let i = 0; i < backcalc_raster.data.length; i++) {
					let local_pop = stadester_raster.data[i];
					if (local_pop <= 0) continue;
					
					let byte_index = i * 4;
					let local_colour_key = [
						geocode_raster.data[byte_index],
						geocode_raster.data[byte_index + 1],
						geocode_raster.data[byte_index + 2]
					].join(",");
					let local_geocodes = geocode_obj[local_colour_key];
					let primary_iso = (local_geocodes && local_geocodes.length > 0) ? local_geocodes[0] : "GLOBAL";
					let local_value = backcalc_raster.data[i];
					let local_weight = (local_value > 0) ? local_value : (local_pop * (national_macro_rates[primary_iso] || 0.02));
					
					if (local_geocodes)
						for (let x = 0; x < local_geocodes.length; x++)
							Object.modifyValue(expected_national_mass, local_geocodes[x], local_weight);
				}
				
				//Determine per-ISO scaling factors against UNWPP national totals
				let iso_scalars = {};
				Object.iterate(stadester_sums, (local_iso, local_stadester_pop) => {
					let local_unwpp_total = total_accessor(local_iso, local_year.toString());
					let local_expected = expected_national_mass[local_iso] || 0;
					
					//Zero/missing UNWPP totals are data glitches: let backcalculation pass through
					if (local_unwpp_total === undefined || local_unwpp_total <= 0) return;
					
					if (local_expected > 0)
						iso_scalars[local_iso] = local_unwpp_total / local_expected;
				});
				
				GeoPNG.saveNumberRasterImage({
					file_path: clamped_output_path,
					format: "float32",
					width: stadester_raster.width,
					height: stadester_raster.height,
					function: (local_index) => {
						let local_stadester_pop = stadester_raster.data[local_index];
						
						//Strict zero clamp where population is zero
						if (local_stadester_pop <= 0) return 0;
						
						let local_backcalc_value = backcalc_raster.data[local_index];
						if (isNaN(local_backcalc_value) || local_backcalc_value < 0) local_backcalc_value = 0;
						
						let byte_index = local_index * 4;
						let local_colour_key = [
							geocode_raster.data[byte_index],
							geocode_raster.data[byte_index + 1],
							geocode_raster.data[byte_index + 2]
						].join(",");
						let local_geocodes = geocode_obj[local_colour_key];
						
						if (local_geocodes)
							for (let x = 0; x < local_geocodes.length; x++) {
								let local_iso = local_geocodes[x];
								let local_scalar = iso_scalars[local_iso];
								
								if (local_scalar !== undefined) {
									let local_weight = (local_backcalc_value > 0) ? local_backcalc_value : (local_stadester_pop * (national_macro_rates[local_iso] || 0.02));
									return local_weight * local_scalar;
								}
							}
						
						return (local_backcalc_value > 0) ? local_backcalc_value : (local_stadester_pop * (national_macro_rates["GLOBAL"] || 0.02)); //Unrecognised/glitch pixels pass through
					}
				});
				
				console.log(`- Saved clamped raster: ${clamped_output_path}`);
				await Blacktraffic.yield();
			}
		}
	}
	
	static async processRasters (arg0_options) {
		//Convert from parameters
		let options = (arg0_options) ? arg0_options : {};
		
		//Initialise options
		if (!options.exclude) options.exclude = [];
		
		//Ensure all output directories exist
		let all_folders = [
			this.intermediate_backcalculated_births_folder,
			this.intermediate_backcalculated_female_deaths_folder,
			this.intermediate_backcalculated_male_deaths_folder,
			this.output_crude_births_folder,
			this.output_female_crude_deaths_folder,
			this.output_male_crude_deaths_folder
		];
		for (let i = 0; i < all_folders.length; i++)
			if (!fs.existsSync(all_folders[i])) fs.mkdirSync(all_folders[i], { recursive: true });
		
		//Execute steps sequentially unless skipped
		if (!options.exclude.includes("A")) await this.A_getUNWPPGroups();
		if (!options.exclude.includes("B")) await this.B_backcalculateFromKummu(options);
		if (!options.exclude.includes("C")) await this.C_clampToStadester(options);
	}
};