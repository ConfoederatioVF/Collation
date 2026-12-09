global.gini_Eoscala = class {
	static bf = `${h2}/gini_Eoscala/`;
	static input_covariates_obj = () => {
		//Return statement
		return { ...gini_OLS.covariates_obj };
	};
	static input_eoscala_gini_json = () => `${gini_OLS.intermediate_ols_eoscala}geomean_OLS_Eoscala.json`;
	static input_gapminder_gini_json = () => `${gini_OLS.intermediate_ols_gapminder}geomean_OLS_Gapminder.json`;
	static input_subngini_json = () => `${gini_OLS.intermediate_ols_subngini}geomean_OLS_SubNGini.json`;
	static intermediate_ols_rasters = `${this.bf}1.OLS_rasters/`;
	static intermediate_normalised_rasters = `${this.bf}2.normalised_rasters/`;
	static intermediate_clamped_rasters = `${this.bf}3.clamped_rasters/`;
	static output_rasters = `${this.bf}4.output_rasters/`;
	static years = () => (global.config?.defines?.NWM?.years) ?
		config.defines.NWM.years.slice().sort((a, b) => a - b) : landuse_HYDE.sorted_hyde_years;
	
	static options = {
		//Domains for dasymetric masking
		gapminder_domain: [1800, 1990],
		get subngini_domain () {
			let yrs = gini_Eoscala.years();
			let max_yr = (yrs.length > 0) ? yrs[yrs.length - 1] : 2026;
			return [1990, Math.max(2025, max_yr)];
		},
		
		interpolate_to_gapminder: [1700, 1800],
		interpolate_to_subngini: [1950, 1990]
	};
	
	static async A_generateOLSRasters (arg0_options) {
		//Convert from parameters
		let options = (arg0_options) ? arg0_options : {};

		//Declare local instance variables
		let base_dir = this.intermediate_ols_rasters;
		let overwrite = (options.overwrite !== undefined) ? options.overwrite : true;
		let target_years = [];
		let years = (typeof landuse_HYDE !== "undefined" && typeof landuse_HYDE.getOverlappingYears === "function") ?
			landuse_HYDE.getOverlappingYears(null, options) : ((options.years) ? options.years : this.years());
		if (years.length === 0) return [];

		if (!fs.existsSync(base_dir)) fs.mkdirSync(base_dir, { recursive: true });

		for (let i = 0; i < years.length; i++) {
			let year = years[i];
			let output_file_path = `${base_dir}gini_OLS_${year}.png`;
			if (!overwrite && fs.existsSync(output_file_path)) continue;
			target_years.push(year);
		}

		if (target_years.length === 0) return [];

		let all_sorted_years = this.years().slice().sort((a, b) => a - b);

		//Return statement
		return await Statistics.generateOLSRastersParallel(target_years, (year) => {
			let cov_obj = this.input_covariates_obj();
			let covariates_map = {};
			let filtered_coefficients = {};
			let format_year = year;
			let keys = Object.keys(cov_obj);
			let model_obj = null;
			let model_path = this.input_eoscala_gini_json();
			let output_file_path = `${base_dir}gini_OLS_${year}.png`;

			if (year >= this.options.gapminder_domain[0] && year < this.options.subngini_domain[0]) {
				model_path = this.input_gapminder_gini_json();
			} else if (year >= this.options.subngini_domain[0]) {
				model_path = this.input_subngini_json();
			}

			model_obj = JSON.parse(fs.readFileSync(model_path, "utf8"));

			Object.iterate(model_obj.coefficients, (local_key, local_value) => {
				let parsed_val = parseFloat(local_value);

				if (!isNaN(parsed_val) && isFinite(parsed_val)) {
					if (parsed_val < 1) {
						filtered_coefficients[local_key] = parsed_val;
					} else {
						console.warn(`- Dropped covariate ${local_key} for year ${year} because coefficient ${parsed_val} exceeds 1.`);
					}
				} else {
					console.warn(`- Dropped covariate ${local_key} for year ${year} because coefficient is invalid (${local_value}).`);
				}
			});

			model_obj.coefficients = filtered_coefficients;

			for (let x = 0; x < keys.length; x++) {
				let k = keys[x];
				let cov_entry = cov_obj[k](format_year);
				if (k.startsWith("delta_") && cov_entry && cov_entry[0] && !fs.existsSync(cov_entry[0])) {
					for (let ny_i = 0; ny_i < all_sorted_years.length; ny_i++) {
						let ny = all_sorted_years[ny_i];
						if (ny <= format_year) continue;
						let fwd_entry = cov_obj[k](ny);
						if (fwd_entry && fwd_entry[0] && fs.existsSync(fwd_entry[0])) {
							cov_entry = fwd_entry;
							break;
						}
					}
				}
				covariates_map[k] = cov_entry;
			}

			return {
				covariates_map: covariates_map,
				model_obj: model_obj,
				options: {
					format: "float32",
					max_value: 2.0,
					min_value: -0.5
				},
				output_file_path: output_file_path
			};
		}, {
			concurrency: options.concurrency || 8,
			name: "gini_Eoscala OLS Raster Generation"
		});
	}
	
	static async B_normaliseOLSRasters (arg0_options) {
		//Convert from parameters
		let options = (arg0_options) ? arg0_options : {};
		
		//Declare local instance variables
		let target_years = (typeof landuse_HYDE !== "undefined" && typeof landuse_HYDE.getOverlappingYears === "function") ?
			landuse_HYDE.getOverlappingYears(null, options) : ((options.years) ? options.years : this.years());
		if (target_years.length === 0) return;
		let src_dir = this.intermediate_ols_rasters;
		let dest_dir = this.intermediate_normalised_rasters;
		if (!fs.existsSync(dest_dir)) fs.mkdirSync(dest_dir, { recursive: true });
		
		let eoscala_points = gini_OLS.getEoscalaGiniObject();
		let gapminder_data = gini_OLS.getGapminderGiniObject();
		let subngini_data = gini_OLS.getSubNGiniObject();
		
		let gapminder_domain = this.options.gapminder_domain;
		let subngini_domain = this.options.subngini_domain;

		let eoscala_global_ginis = eoscala_points.filter(p => parseInt(p.year) < gapminder_domain[0]).map(p => p.gini).filter(g => g !== undefined && Number.isFinite(g) && g > 0.05 && g < 1);
		let eoscala_global_min = (eoscala_global_ginis.length > 0) ? Math.min(...eoscala_global_ginis) : 0;
		let eoscala_global_max = (eoscala_global_ginis.length > 0) ? Math.max(...eoscala_global_ginis) : 1;
		
		let gapminder_global_ginis = [];
		Object.iterate(gapminder_data, (country, years_obj) => {
			Object.iterate(years_obj, (yr, val) => {
				let y_num = parseInt(yr, 10);
				if (y_num < gapminder_domain[0] || y_num >= subngini_domain[0]) return;
				let parsed_val = parseFloat(val);
				if (Number.isFinite(parsed_val) && parsed_val > 0.05 && parsed_val < 1) gapminder_global_ginis.push(parsed_val);
			});
		});
		let gapminder_global_min = (gapminder_global_ginis.length > 0) ? Math.min(...gapminder_global_ginis) : 0;
		let gapminder_global_max = (gapminder_global_ginis.length > 0) ? Math.max(...gapminder_global_ginis) : 1;
		
		let subngini_global_ginis = [];
		Object.iterate(subngini_data, (region_key, years_obj) => {
			Object.iterate(years_obj, (yr, val) => {
				let y_num = parseInt(yr, 10);
				if (y_num < subngini_domain[0]) return;
				let parsed_val = parseFloat(val);
				if (Number.isFinite(parsed_val) && parsed_val > 0.05 && parsed_val < 1) subngini_global_ginis.push(parsed_val);
			});
		});
		let subngini_global_min = (subngini_global_ginis.length > 0) ? Math.min(...subngini_global_ginis) : 0;
		let subngini_global_max = (subngini_global_ginis.length > 0) ? Math.max(...subngini_global_ginis) : 1;
		
		let absolute_global_min = Math.min(eoscala_global_min, gapminder_global_min, subngini_global_min);
		let absolute_global_max = Math.max(eoscala_global_max, gapminder_global_max, subngini_global_max);
		
		for (let i = 0; i < target_years.length; i++) {
			let local_year = target_years[i];
			let overwrite = (options.overwrite !== undefined) ? options.overwrite : true;
			let source_path = `${src_dir}gini_OLS_${local_year}.png`;
			let output_path = `${dest_dir}gini_OLS_normalised_${local_year}.png`;
			
			if (!fs.existsSync(source_path)) continue;
			if (!overwrite && fs.existsSync(output_path)) continue;
			
			let raw_raster = GeoPNG.loadNumberRasterImage(source_path, { format: "float32" });
			
			let popc_info = this.input_covariates_obj()["popc_"](local_year);
			let popc_file = popc_info[0];
			if (!fs.existsSync(popc_file)) {
				let pop_folder = population_Velkscala.input_popc_folder;
				if (fs.existsSync(pop_folder)) {
					let pop_files = fs.readdirSync(pop_folder);
					let best_yr = -Infinity;
					for (let f_i = 0; f_i < pop_files.length; f_i++) {
						let m = pop_files[f_i].match(/^population_(-?\d+)\.png$/);
						if (m) {
							let y_num = parseInt(m[1], 10);
							if (y_num <= local_year && y_num > best_yr) best_yr = y_num;
						}
					}
					if (best_yr > -Infinity) popc_file = `${pop_folder}population_${best_yr}.png`;
				}
			}
			let landarea_raster = landuse_Hollinger.loadLandAreaGrid(local_year);
			let popc_raster = (fs.existsSync(popc_file)) ? GeoPNG.loadNumberRasterImage(popc_file, { format: popc_info[1] }) : null;
			if (!raw_raster || !popc_raster) {
				console.error(`[gini_Eoscala] Missing OLS or population raster for ${local_year}, skipping normalisation.`);
				continue;
			}
			
			let target_min = 0, target_max = 1;
			let domain_name = "Global", sample_size = 0;
			
			if (local_year < gapminder_domain[0]) {
				domain_name = "Eoscala";
				let year_points = eoscala_points.filter(p => parseInt(p.year) === local_year);
				let year_ginis = year_points.map(p => p.gini).filter(g => g !== undefined && Number.isFinite(g) && g > 0.05 && g < 1);
				sample_size = year_ginis.length;
				target_min = (sample_size > 0) ? Math.min(...year_ginis) : eoscala_global_min;
				target_max = (sample_size > 0) ? Math.max(...year_ginis) : eoscala_global_max;
				if (target_min === target_max) { target_min = eoscala_global_min; target_max = eoscala_global_max; }
			} else if (local_year < subngini_domain[0]) {
				domain_name = "Gapminder";
				let year_ginis = [];
				Object.iterate(gapminder_data, (country, years_obj) => {
					let val = years_obj[local_year];
					if (val !== undefined && !isNaN(val)) year_ginis.push(val);
				});
				sample_size = year_ginis.length;
				target_min = (sample_size > 0) ? Math.min(...year_ginis) : gapminder_global_min;
				target_max = (sample_size > 0) ? Math.max(...year_ginis) : gapminder_global_max;
				if (target_min === target_max) { target_min = gapminder_global_min; target_max = gapminder_global_max; }
			} else {
				domain_name = "SubNGini";
				let year_ginis = [];
				let resolveSubNGiniVal = (years_obj, target_yr) => {
					if (!years_obj) return NaN;
					let v = parseFloat(years_obj[target_yr]);
					if (v !== 0 && !isNaN(v)) return v;
					let yrs = Object.keys(years_obj).map(Number).filter(n => !isNaN(n) && n <= target_yr).sort((a, b) => b - a);
					for (let k = 0; k < yrs.length; k++) {
						let fv = parseFloat(years_obj[yrs[k]]);
						if (fv !== 0 && !isNaN(fv)) return fv;
					}
					return NaN;
				};
				Object.iterate(subngini_data, (region_key, years_obj) => {
					let val = resolveSubNGiniVal(years_obj, local_year);
					if (val !== 0 && !isNaN(val)) year_ginis.push(val);
				});
				sample_size = year_ginis.length;
				target_min = (sample_size > 0) ? Math.min(...year_ginis) : subngini_global_min;
				target_max = (sample_size > 0) ? Math.max(...year_ginis) : subngini_global_max;
				if (target_min === target_max) { target_min = subngini_global_min; target_max = subngini_global_max; }
			}
			
			// Dynamic Bounds Expansion
			let uncertainty_weight = Math.exp(-sample_size / 15);
			target_min = target_min - ((target_min - absolute_global_min) * uncertainty_weight);
			target_max = target_max + ((absolute_global_max - target_max) * uncertainty_weight);
			if (local_year < gapminder_domain[0]) {
				target_min = Math.max(0.12, target_min);
				target_max = Math.min(0.93, target_max);
			} else {
				target_min = Math.max(0.05, target_min);
				target_max = Math.min(0.95, target_max);
			}
			
			// --- STEP 1 & 2: C1-CONTINUOUS LOG-TAIL REGULARISATION VIA GeoPNG ---
			let clipped_ols = new Float32Array(raw_raster.data.length);
			for (let k = 0; k < raw_raster.data.length; k++) {
				let v = raw_raster.data[k];
				if (Number.isFinite(v)) {
					if (v < -0.5) clipped_ols[k] = -0.5;
					else if (v > 2.0) clipped_ols[k] = 2.0;
					else clipped_ols[k] = v;
				}
			}

			let normalised_map = GeoPNG.regulariseLogTail({
				allow_zero_or_negative: true,
				data: clipped_ols,
				target_max: target_max,
				target_min: target_min,
				valid_filter: (j) => (!landarea_raster || landarea_raster.data[j] > 0) && popc_raster.data[j] > 0
			});
			
			console.log(`Normalising year ${local_year} (${domain_name}) using Log-Tail Regularisation. Un-bunched limits mapped to [${target_min.toFixed(3)}, ${target_max.toFixed(3)}].`);
			
			GeoPNG.saveNumberRasterImage({
				file_path: output_path,
				format: "float32",
				width: 4320,
				height: 2160,
				function: (local_index) => {
					return normalised_map[local_index];
				}
			});
			
			await Blacktraffic.yield();
		}
	}
	
	static async C_clampOLSRasters (arg0_options) {
		//Convert from parameters
		let options = (arg0_options) ? arg0_options : {};
		
		//Declare local instance variables
		let years = (typeof landuse_HYDE !== "undefined" && typeof landuse_HYDE.getOverlappingYears === "function") ?
			landuse_HYDE.getOverlappingYears(null, options) : ((options.years) ? options.years : this.years());
		if (years.length === 0) return;
		let src_dir = this.intermediate_normalised_rasters;
		let dest_dir = this.intermediate_clamped_rasters;
		if (!fs.existsSync(dest_dir)) fs.mkdirSync(dest_dir, { recursive: true });
		
		let needs_subngini = years.some((y) => y >= this.options.subngini_domain[0]);
		let gapminder_obj = gini_OLS.getGapminderGiniObject();
		let geocode_obj = admin_modern.getISO3ColourcodesObject();
		let geocode_raster = GeoPNG.loadImage(admin_modern.input_geocodes_raster);
		
		let subngini_obj = needs_subngini ? gini_OLS.getSubNGiniObject() : {};
		let areal_raster_path = gini_SubNGini.output_areal_raster;
		let areal_raster = (needs_subngini && fs.existsSync(areal_raster_path)) ? GeoPNG.loadImage(areal_raster_path) : null;
		if (needs_subngini && !areal_raster) {
			console.error(`[gini_Eoscala] Missing SubNGini areal raster at ${areal_raster_path}`);
			return;
		}
		
		//Pre-index pixel indices for each mask colour key once
		let geocode_pixel_indices = {};
		for (let index = 0; index < geocode_raster.data.length / 4; index++) {
			let byte_index = index * 4;
			let r = geocode_raster.data[byte_index];
			let g = geocode_raster.data[byte_index + 1];
			let b = geocode_raster.data[byte_index + 2];
			let k = `${r},${g},${b}`;
			if (!geocode_pixel_indices[k]) geocode_pixel_indices[k] = [];
			geocode_pixel_indices[k].push(index);
		}
		
		let areal_pixel_indices = {};
		if (areal_raster) {
			for (let index = 0; index < areal_raster.data.length / 4; index++) {
				let byte_index = index * 4;
				let r = areal_raster.data[byte_index];
				let g = areal_raster.data[byte_index + 1];
				let b = areal_raster.data[byte_index + 2];
				let a = areal_raster.data[byte_index + 3];
				let k = `${r},${g},${b},${a}`;
				if (!areal_pixel_indices[k]) areal_pixel_indices[k] = [];
				areal_pixel_indices[k].push(index);
			}
		}
		
		for (let i = 0; i < years.length; i++) {
			let year = years[i];
			let overwrite = (options.overwrite !== undefined) ? options.overwrite : true;
			let source_path = `${src_dir}gini_OLS_normalised_${year}.png`;
			let output_path = `${dest_dir}gini_clamped_${year}.png`;
			
			if (!fs.existsSync(source_path)) continue;
			if (!overwrite && fs.existsSync(output_path)) continue;
			
			if (year < this.options.gapminder_domain[0]) {
				console.log(`Pre-modern year ${year} already bounded. Copying directly...`);
				fs.copyFileSync(source_path, output_path);
				continue;
			}
			
			let normalised_raster = GeoPNG.loadNumberRasterImage(source_path, { format: "float32" });
			let gdp_info = this.input_covariates_obj()["gdp_ppp"](year);
			let gdp_file = gdp_info[0];
			let gdp_format = gdp_info[1];
			let gdp_raster = (fs.existsSync(gdp_file)) ? GeoPNG.loadNumberRasterImage(gdp_file, { format: gdp_format }) : null;
			
			let popc_info = this.input_covariates_obj()["popc_"](year);
			let popc_file = popc_info[0];
			let popc_format = popc_info[1];
			let popc_raster = (fs.existsSync(popc_file)) ? GeoPNG.loadNumberRasterImage(popc_file, { format: popc_format }) : null;
			if (!normalised_raster || !gdp_raster || !popc_raster) {
				console.error(`[gini_Eoscala] Missing clamping inputs for ${year}, skipping.`);
				continue;
			}
			
			let is_gapminder = (year >= this.options.gapminder_domain[0] && year < this.options.subngini_domain[0]);
			let target_gini_map = {};
			
			if (is_gapminder) {
				Object.iterate(geocode_obj, (colour_key, local_geocodes) => {
					if (local_geocodes) {
						for (let x = 0; x < local_geocodes.length; x++) {
							let country_gini = gapminder_obj[local_geocodes[x]]?.[year];
							if (country_gini !== undefined && !isNaN(country_gini)) {
								target_gini_map[colour_key] = country_gini;
								break;
							}
						}
					}
				});
			} else {
				Object.iterate(subngini_obj, (colour_key, local_value) => {
					let region_gini = local_value?.[year];
					if (region_gini === undefined || isNaN(region_gini) || region_gini === 0) {
						let yrs = Object.keys(local_value || {}).map(Number).filter(n => !isNaN(n) && n <= year).sort((a, b) => b - a);
						for (let k = 0; k < yrs.length; k++) {
							let fv = local_value[yrs[k]];
							if (fv !== undefined && !isNaN(fv) && fv !== 0) {
								region_gini = fv;
								break;
							}
						}
					}
					if (region_gini !== undefined && !isNaN(region_gini) && region_gini !== 0) {
						target_gini_map[colour_key] = region_gini;
					}
				});
			}
			
			let total_pixels = normalised_raster.data.length;
			let weights = new Float32Array(total_pixels);
			for (let j = 0; j < total_pixels; j++) {
				let gdp = Math.max(0, gdp_raster.data[j]);
				let pop = Math.max(0, popc_raster.data[j]);
				weights[j] = (gdp > 0) ? gdp : (pop > 0 ? pop * 0.001 : 0);
			}
			
			console.log(`Clamping year ${year} using Strict Variance-Preserving Logit adjustment.`);
			let clamped_map = GeoPNG.applyArealClamping({
				data: normalised_raster.data,
				mask_pixel_indices: is_gapminder ? geocode_pixel_indices : areal_pixel_indices,
				mode: "variance_preserving_logit",
				targets: target_gini_map,
				weights: weights
			});
			
			GeoPNG.saveNumberRasterImage({
				file_path: output_path,
				format: "float32",
				height: 2160,
				width: 4320,
				function: (local_index) => clamped_map[local_index]
			});
			
			await Blacktraffic.yield();
		}
	}
	
	static async D_interpolateRasters (arg0_options = {}) {
		let options = arg0_options;
		let years = (typeof landuse_HYDE !== "undefined" && typeof landuse_HYDE.getOverlappingYears === "function") ?
			landuse_HYDE.getOverlappingYears(null, options) : ((options.years) ? options.years : this.years());
		if (years.length === 0) return;
		let src_dir = this.intermediate_clamped_rasters;
		let dest_dir = this.output_rasters;
		
		console.log(`[D_interpolateRasters] Generating final time-series...`);
		if (!fs.existsSync(dest_dir)) fs.mkdirSync(dest_dir, { recursive: true });
		
		let gapminder_interp = this.options.interpolate_to_gapminder;
		let subngini_interp = this.options.interpolate_to_subngini;
		
		let gapminder_gap = gapminder_interp[1] - gapminder_interp[0];
		let subngini_gap = subngini_interp[1] - subngini_interp[0];
		
		// This strictly prepares the brushed target ONLY for the 1800 Gapminder endpoint.
		let getBrushedGapminderTarget = async (year) => {
			let clamped_path = `${src_dir}gini_clamped_${year}.png`;
			let smoothed_path = `${src_dir}gini_clamped_${year}_brushed.png`;
			
			if (!fs.existsSync(clamped_path)) {
				console.warn(`[WARN] Missing clamped Gapminder endpoint: ${clamped_path}`);
				return null;
			}
			
			if (options.overwrite || !fs.existsSync(smoothed_path)) {
				console.log(`- Synthesizing Population-Masked Brush for Gapminder Target (${year}) ...`);
				try {
					let gapminder_mask = GeoPNG.loadImage(admin_modern.input_geocodes_raster);
					let raw_target = GeoPNG.loadNumberRasterImage(clamped_path, { format: "float32" });
					let popc_info = this.input_covariates_obj()["popc_"](year);
					let pop_raster = GeoPNG.loadNumberRasterImage(popc_info[0], { format: popc_info[1] });
					
					let brushed_data = GeoPNG.dasymetricBlur({
						mask_data: gapminder_mask.data,
						pop_data: pop_raster.data,
						target_data: raw_target.data,
						
						height: raw_target.height,
						width: raw_target.width,
						radius: 64
					});
					
					GeoPNG.saveNumberRasterImage({
						file_path: smoothed_path,
						format: "float32",
						width: raw_target.width,
						height: raw_target.height,
						function: (idx) => brushed_data[idx]
					});
				} catch (e) {
					console.error(`[ERROR] Brush synthesis failed for ${year}:`, e);
					return null;
				}
			}
			return smoothed_path;
		};
		
		let needs_gapminder_endpoint = years.some((y) => y >= gapminder_interp[0] && y < gapminder_interp[1]);
		let needs_subngini_endpoint = years.some((y) => y >= subngini_interp[0] && y < subngini_interp[1]);

		// 1. Fetch brushed target for 1800 only if transition years exist
		let gapminder_target_path = needs_gapminder_endpoint ? await getBrushedGapminderTarget(gapminder_interp[1]) : null;
		
		// 2. SubNGini target only required if transition years exist
		let subngini_target_path = `${src_dir}gini_clamped_${subngini_interp[1]}.png`;
		let has_subngini_target = needs_subngini_endpoint && fs.existsSync(subngini_target_path);
		
		await GeoPNG.processTimeseriesParallel({
			concurrency: options.concurrency || 8,
			items: years,
			name: "gini_Eoscala D_interpolateRasters",
			task_generator: (year) => {
				let fraction = 0;
				let output_path = `${dest_dir}gini_${year}.png`;
				let overwrite = (options.overwrite !== undefined) ? options.overwrite : true;
				let source_path = `${src_dir}gini_clamped_${year}.png`;

				if (fs.existsSync(output_path) && !overwrite) return null;
				if (!fs.existsSync(source_path)) return null;

				if (year >= gapminder_interp[0] && year < gapminder_interp[1] && gapminder_target_path && fs.existsSync(gapminder_target_path)) {
					fraction = (year - gapminder_interp[0]) / gapminder_gap;
					return {
						type: "linear_interpolation",
						from_file_path: source_path,
						options: {
							format: "float32",
							fraction: fraction,
							lower_value_threshold: 0,
							threshold_fraction: 0
						},
						output_file_path: output_path,
						to_file_path: gapminder_target_path
					};
				} else if (year >= subngini_interp[0] && year < subngini_interp[1] && has_subngini_target) {
					fraction = (year - subngini_interp[0]) / subngini_gap;
					return {
						type: "linear_interpolation",
						from_file_path: source_path,
						options: {
							format: "float32",
							fraction: fraction,
							lower_value_threshold: 0,
							threshold_fraction: 0
						},
						output_file_path: output_path,
						to_file_path: subngini_target_path
					};
				} else {
					return {
						type: "copy",
						from_file_path: source_path,
						output_file_path: output_path
					};
				}
			},
			handler: async (year) => {
				let output_path = `${dest_dir}gini_${year}.png`;
				let overwrite = (options.overwrite !== undefined) ? options.overwrite : true;
				let source_path = `${src_dir}gini_clamped_${year}.png`;
				
				if (fs.existsSync(output_path) && !overwrite) return;
				if (!fs.existsSync(source_path)) return;
				
				try {
					// Eoscala -> Gapminder (Target is BRUSHED to prevent 1800 borders bleeding back into 1760)
					if (year >= gapminder_interp[0] && year < gapminder_interp[1] && gapminder_target_path && fs.existsSync(gapminder_target_path)) {
						let fraction = (year - gapminder_interp[0]) / gapminder_gap;
						console.log(`- [Interpolating] ${year} Eoscala -> Gapminder [Phase: ${fraction.toFixed(3)}]`);
						
						GeoPNG.linearInterpolation(source_path, gapminder_target_path, output_path, {
							format: "float32",
							fraction: fraction,
							lower_value_threshold: 0,
							threshold_fraction: 0
						});
					} else if (year >= subngini_interp[0] && year < subngini_interp[1] && has_subngini_target) {
						let fraction = (year - subngini_interp[0]) / subngini_gap;
						console.log(`- [Interpolating] ${year} Gapminder -> SubNGini [Phase: ${fraction.toFixed(3)}]`);
						
						GeoPNG.linearInterpolation(source_path, subngini_target_path, output_path, {
							format: "float32",
							fraction: fraction,
							lower_value_threshold: 0,
							threshold_fraction: 0
						});
					} else {
						console.log(`- [Copying] Final processed format for ${year}`);
						fs.copyFileSync(source_path, output_path);
					}
				} catch (e) {
					console.error(`[ERROR] Pass failed for year ${year}:`, e);
				}
			}
		});
		
		console.log(`[D_interpolateRasters] Final Interpolation Pass Complete.`);
	}
	
	static async processRasters (arg0_options) {
		let options = (arg0_options) ? arg0_options : {};
		if (!options.exclude) options.exclude = [];
		let overwrite = (options.overwrite !== undefined) ? options.overwrite : true;
		
		if (!options.exclude.includes("A")) await this.A_generateOLSRasters(options);
		if (!options.exclude.includes("B")) await this.B_normaliseOLSRasters(options);
		if (!options.exclude.includes("C")) await this.C_clampOLSRasters(options);
		if (!options.exclude.includes("D")) await this.D_interpolateRasters({ overwrite: overwrite, ...options });
	}
};