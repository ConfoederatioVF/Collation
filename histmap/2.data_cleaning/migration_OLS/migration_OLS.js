global.migration_OLS = class {
	static bf = `${h2}/migration_OLS/`;
	static covariates_obj = () => ({
		...age_sex.covariates_obj,
		"gini": (y) => [`${gini_Eoscala.output_rasters}gini_${y}.png`, "float32"]
	});
	static intermediate_target = `${this.bf}/0.target/`;
	static intermediate_ols = `${this.bf}/1.OLS/`;
	static intermediate_normalised = `${this.bf}/2.normalised/`;
	static intermediate_bounds = `${this.bf}/2.bounds/`;
	
	static output_female_migration_folder = `${h2}/births_deaths_OLS/4.female_net_migration/`;
	static output_male_migration_folder = `${h2}/births_deaths_OLS/4.male_net_migration/`;
	static output_net_migration_folder = `${h2}/births_deaths_OLS/4.net_migration/`;

	/**
	 * Resolves the empirical upper UNWPP year bound in [2023, 2026] from generated vital-rate rasters.
	 *
	 * @returns {number}
	 */
	static _getMaxUNWPPYear () {
		let folder = (typeof births_deaths_UNWPP !== "undefined") ?
			births_deaths_UNWPP.output_crude_births_folder :
			(global.h2 ? path.join(global.h2, "births_deaths_UNWPP/1.crude_births/") : null);
		let max_yr = 2023;
		if (folder && fs.existsSync(folder)) {
			let files = fs.readdirSync(folder);
			for (let i = 0; i < files.length; i++) {
				let m = files[i].match(/^births_(\d{4})\.png$/);
				if (m) {
					let yr = parseInt(m[1], 10);
					if (yr > max_yr && yr <= 2026) max_yr = yr;
				}
			}
		}

		//Return statement
		return max_yr;
	}

	static async A_generateTargetRasters (arg0_options) {
		let options = (arg0_options) ? arg0_options : {};
		let max_unwpp_yr = this._getMaxUNWPPYear();
		let overwrite = (options.overwrite !== undefined) ? options.overwrite : true;
		let years = (typeof landuse_HYDE !== "undefined" && typeof landuse_HYDE.getOverlappingYears === "function") ?
			landuse_HYDE.getOverlappingYears({ min: 1950, max: max_unwpp_yr }, options) :
			((options.years || landuse_HYDE.sorted_hyde_years).filter(y => y >= 1950 && y <= max_unwpp_yr));
		if (years.length === 0) return;
		
		await GeoPNG.processTimeseriesParallel({
			items: years,
			concurrency: options.concurrency || 4,
			name: "migration_OLS A_generateTargetRasters",
			handler: async (year) => {
				let target_path = `${this.intermediate_target}migration_target_${year}.png`;
				if (!overwrite && fs.existsSync(target_path)) return;
				
				let kummu_b_folder = (typeof births_deaths_Kummu !== "undefined") ? births_deaths_Kummu.output_births_folder : (global.h2 ? path.join(global.h2, "births_deaths_Kummu/output_birth_rasters/") : null);
				let kummu_d_folder = (typeof births_deaths_Kummu !== "undefined") ? births_deaths_Kummu.output_deaths_folder : (global.h2 ? path.join(global.h2, "births_deaths_Kummu/output_death_rasters/") : null);
				let unwpp_b_folder = (typeof births_deaths_UNWPP !== "undefined") ? births_deaths_UNWPP.output_crude_births_folder : (global.h2 ? path.join(global.h2, "births_deaths_UNWPP/1.crude_births/") : null);
				let unwpp_fd_folder = (typeof births_deaths_UNWPP !== "undefined") ? births_deaths_UNWPP.output_female_crude_deaths_folder : (global.h2 ? path.join(global.h2, "births_deaths_UNWPP/1.female_crude_deaths/") : null);
				let unwpp_md_folder = (typeof births_deaths_UNWPP !== "undefined") ? births_deaths_UNWPP.output_male_crude_deaths_folder : (global.h2 ? path.join(global.h2, "births_deaths_UNWPP/1.male_crude_deaths/") : null);

				let kummu_b_path = (kummu_b_folder) ? path.join(kummu_b_folder, `births_${year}.png`) : null;
				let kummu_d_path = (kummu_d_folder) ? path.join(kummu_d_folder, `deaths_${year}.png`) : null;
				let has_kummu = kummu_b_path && kummu_d_path && fs.existsSync(kummu_b_path) && fs.existsSync(kummu_d_path);

				let unwpp_b_path = (unwpp_b_folder) ? path.join(unwpp_b_folder, `births_${year}.png`) : null;
				let unwpp_fd_path = (unwpp_fd_folder) ? path.join(unwpp_fd_folder, `female_deaths_${year}.png`) : null;
				let unwpp_md_path = (unwpp_md_folder) ? path.join(unwpp_md_folder, `male_deaths_${year}.png`) : null;
				let has_unwpp = (year >= 1950 && year <= max_unwpp_yr && unwpp_b_path && unwpp_fd_path && unwpp_md_path && fs.existsSync(unwpp_b_path) && fs.existsSync(unwpp_fd_path) && fs.existsSync(unwpp_md_path));

				let delta_path = `${population_Velkscala_transform.delta_total_population_folder}delta_total_population_${year}.png`;
				let popc_path = `${age_sex.sf().input_popc_folder}population_${year}.png`;
				if (!fs.existsSync(popc_path) && typeof population_Stadester !== "undefined")
					popc_path = `${population_Stadester.input_popc_folder}stadester_population_${year}.png`;
				
				if ((!has_kummu && !has_unwpp) || !fs.existsSync(delta_path) || !fs.existsSync(popc_path)) return;

				let kummu_b_r = has_kummu ? GeoPNG.loadNumberRasterImage(kummu_b_path, { format: "float32" }) : null;
				let kummu_d_r = has_kummu ? GeoPNG.loadNumberRasterImage(kummu_d_path, { format: "float32" }) : null;
				let unwpp_b_r = has_unwpp ? GeoPNG.loadNumberRasterImage(unwpp_b_path, { format: "float32" }) : null;
				let unwpp_fd_r = has_unwpp ? GeoPNG.loadNumberRasterImage(unwpp_fd_path, { format: "float32" }) : null;
				let unwpp_md_r = has_unwpp ? GeoPNG.loadNumberRasterImage(unwpp_md_path, { format: "float32" }) : null;

				let delta_r = GeoPNG.loadNumberRasterImage(delta_path, { format: "float32" });
				let popc_r = GeoPNG.loadNumberRasterImage(popc_path, { format: "float32" });
				
				let all_years = (global.config?.defines?.NWM?.years) ?
					config.defines.NWM.years.slice().sort((a, b) => a - b) :
					((typeof landuse_HYDE !== "undefined" && Array.isArray(landuse_HYDE.sorted_hyde_years)) ? landuse_HYDE.sorted_hyde_years : years);
				let y_idx = all_years.indexOf(year);
				let year_gap = 1;
				if (y_idx > 0) year_gap = year - all_years[y_idx - 1];
				
				GeoPNG.saveNumberRasterImage({
					file_path: target_path,
					format: "float32",
					width: popc_r.width,
					height: popc_r.height,
					function: (i) => {
						let pop = popc_r.data[i];
						if (pop < 1.0 || isNaN(pop)) return NaN;
						
						let b = 0;
						let d = 0;
						let has_vital = false;

						// Prefer Niva et al. (Kummu) for 2000-2019 subnational empirical data
						if (has_kummu && !isNaN(kummu_b_r.data[i]) && !isNaN(kummu_d_r.data[i])) {
							b = Math.max(0, kummu_b_r.data[i]);
							d = Math.max(0, kummu_d_r.data[i]);
							has_vital = true;
						} else if (has_unwpp && !isNaN(unwpp_b_r.data[i])) {
							b = Math.max(0, unwpp_b_r.data[i]);
							let fd = isNaN(unwpp_fd_r.data[i]) ? 0 : Math.max(0, unwpp_fd_r.data[i]);
							let md = isNaN(unwpp_md_r.data[i]) ? 0 : Math.max(0, unwpp_md_r.data[i]);
							d = fd + md;
							has_vital = true;
						}

						if (!has_vital) return NaN;

						let dpop = isNaN(delta_r.data[i]) ? 0 : delta_r.data[i];
						let annualized_dpop = dpop;
						
						let actual_migration = annualized_dpop - (b - d);
						let ratio = actual_migration / pop;
						return ratio;
					}
				});
				let source_label = (has_kummu) ? "Niva et al. (Kummu)" : "UNWPP";
				console.log(`- Generated migration target raster from ${source_label}: ${target_path}`);
			}
		});
	}
	
	static async B_trainOLSModels (arg0_options) {
		let options = (arg0_options) ? arg0_options : {};
		let lambda_val = (options.lambda !== undefined) ? options.lambda : 1;
		let max_unwpp_yr = this._getMaxUNWPPYear();
		let overwrite = (options.overwrite !== undefined) ? options.overwrite : true;
		
		let covariates_obj = this.covariates_obj();
		let years = (typeof landuse_HYDE !== "undefined" && typeof landuse_HYDE.getOverlappingYears === "function") ?
			landuse_HYDE.getOverlappingYears({ min: 1950, max: max_unwpp_yr }, options) :
			((options.years) ? options.years : landuse_HYDE.sorted_hyde_years).filter((y) => y >= 1950 && y <= max_unwpp_yr);
		if (years.length === 0) return;
		
		let target_years = years.filter((year) => {
			let target_path = `${this.intermediate_target}migration_target_${year}.png`;
			let model_path = `${this.intermediate_ols}OLS_migration_${year}.json`;
			if (!fs.existsSync(target_path)) return false;
			if (!overwrite && fs.existsSync(model_path)) return false;
			return true;
		});
		
		if (target_years.length > 0) {
			await Statistics.trainOLSModelsParallel(target_years, (year) => {
				let covariates_map = {};
				let format_year = year;
				for (let key in covariates_obj) covariates_map[key] = covariates_obj[key](format_year);
				
				return {
					covariates_map: covariates_map,
					options: { key: year.toString(), lambda: lambda_val },
					output_file_path: `${this.intermediate_ols}OLS_migration_${year}.json`,
					target_file_path: `${this.intermediate_target}migration_target_${year}.png`,
					target_format: "float32"
				};
			}, { concurrency: options.concurrency, name: `OLS Training (migration)` });
		}
		
		let geomean_path = `${this.intermediate_ols}geomean_OLS_migration.json`;
		if (overwrite || target_years.length > 0 || !fs.existsSync(geomean_path)) {
			try {
				await Statistics.geomeanOLSModels(this.intermediate_ols, "OLS_migration_", {
					weighting_function: (value) => Math.abs(value)
				});
			} catch (e) {
				console.error(`Error calculating geomean for migration models:`, e);
			}
		}
	}
	
	static async C_generateOLSRasters (arg0_options) {
		let options = (arg0_options) ? arg0_options : {};
		let overwrite = (options.overwrite !== undefined) ? options.overwrite : true;
		
		let covariates_obj = this.covariates_obj();
		let years = (typeof landuse_HYDE !== "undefined" && typeof landuse_HYDE.getOverlappingYears === "function") ?
			landuse_HYDE.getOverlappingYears(null, options) :
			((options.years) ? options.years : landuse_HYDE.sorted_hyde_years);
		if (years.length === 0) return;
		let unified_model_path = `${this.intermediate_ols}geomean_OLS_migration.json`;
		
		let target_years = years.filter((year) => {
			let output_path = `${this.intermediate_ols}ols_migration_${year}.png`;
			if (!overwrite && fs.existsSync(output_path)) return false;
			let model_path = `${this.intermediate_ols}OLS_migration_${year}.json`;
			return fs.existsSync(model_path) || fs.existsSync(unified_model_path);
		});
		
		if (target_years.length > 0) {
			await Statistics.generateOLSRastersParallel(target_years, (year) => {
				let covariates_map = {};
				let format_year = year;
				let model_path = `${this.intermediate_ols}OLS_migration_${year}.json`;
				if (!fs.existsSync(model_path)) model_path = unified_model_path;
				for (let key in covariates_obj) covariates_map[key] = covariates_obj[key](format_year);
				
				return {
					covariates_map: covariates_map,
					model_obj: model_path,
					options: { format: "float32" },
					output_file_path: `${this.intermediate_ols}ols_migration_${year}.png`
				};
			}, { concurrency: options.concurrency, name: `OLS Raster Generation (migration)` });
		}
	}
	
	static async D_normaliseOLSRasters (arg0_options) {
		let options = (arg0_options) ? arg0_options : {};
		let overwrite = (options.overwrite !== undefined) ? options.overwrite : true;
		let years = (typeof landuse_HYDE !== "undefined" && typeof landuse_HYDE.getOverlappingYears === "function") ?
			landuse_HYDE.getOverlappingYears(null, options) :
			((options.years) ? options.years : landuse_HYDE.sorted_hyde_years);
		if (years.length === 0) return;
		let landarea_raster = GeoPNG.loadNumberRasterImage(metadata_HYDE.input_raster_land_area, { format: "int32" });
		
		await GeoPNG.processTimeseriesParallel({
			items: years,
			concurrency: options.concurrency || 4,
			name: `migration_OLS D_normaliseOLSRasters`,
			handler: async (year) => {
				let popc_path = `${age_sex.sf().input_popc_folder}population_${year}.png`;
				if (!fs.existsSync(popc_path) && typeof population_Stadester !== "undefined")
					popc_path = `${population_Stadester.input_popc_folder}stadester_population_${year}.png`;
				let ols_path = `${this.intermediate_ols}ols_migration_${year}.png`;
				let normalised_path = `${this.intermediate_normalised}normalised_migration_${year}.png`;
				let bounds_path = `${this.intermediate_bounds}bounds_migration_${year}.json`;
				
				if (!fs.existsSync(popc_path) || !fs.existsSync(ols_path)) return;
				if (!overwrite && fs.existsSync(normalised_path) && fs.existsSync(bounds_path)) return;
				
				let popc_raster = GeoPNG.loadNumberRasterImage(popc_path, { format: "float32" });
				let ols_raster = GeoPNG.loadNumberRasterImage(ols_path, { format: "float32" });
				let delta_path = `${population_Velkscala_transform.delta_total_population_folder}delta_total_population_${year}.png`;
				if (!fs.existsSync(delta_path) && years.length > 1 && year === years[0])
					delta_path = `${population_Velkscala_transform.delta_total_population_folder}delta_total_population_${years[1]}.png`;
				let delta_r = (fs.existsSync(delta_path)) ? GeoPNG.loadNumberRasterImage(delta_path, { format: "float32" }) : null;

				let target_path = `${this.intermediate_target}migration_target_${year}.png`;
				let has_targets = fs.existsSync(target_path);
				let sample_size = 0;
				let sampled_values = [];

				if (has_targets) {
					let target_raster = GeoPNG.loadNumberRasterImage(target_path, { format: "float32" });
					for (let i = 0; i < target_raster.data.length; i += 17) {
						let pop = popc_raster.data[i];
						let val = target_raster.data[i];
						if (pop > 0 && !isNaN(val)) {
							sampled_values.push(val);
							sample_size++;
						}
					}
				} else if (delta_r) {
					for (let i = 0; i < popc_raster.data.length; i += 17) {
						let pop = popc_raster.data[i];
						let dp = delta_r.data[i];
						if (pop > 0 && !isNaN(dp)) {
							sampled_values.push(dp / pop);
							sample_size++;
						}
					}
				}

				let target_min = 0;
				let target_max = 0;

				if (sampled_values.length > 0) {
					sampled_values.sort((a, b) => a - b);
					let n = sampled_values.length;
					let q1 = sampled_values[Math.floor(n * 0.25)];
					let q3 = sampled_values[Math.floor(n * 0.75)];
					let iqr = q3 - q1;
					let lower_fence = q1 - 1.5 * iqr;
					let upper_fence = q3 + 1.5 * iqr;

					let regularise = (x) => {
						if (iqr > 0) {
							if (x > upper_fence) return upper_fence + iqr * Math.log(1 + ((x - upper_fence) / iqr));
							if (x < lower_fence) return lower_fence - iqr * Math.log(1 + ((lower_fence - x) / iqr));
						}
						return x;
					};

					target_min = regularise(sampled_values[0]);
					target_max = regularise(sampled_values[n - 1]);
					if (target_max <= target_min) {
						target_min = lower_fence;
						target_max = upper_fence;
					}
				}
				
				let valid_pixels = [];
				for (let i = 0; i < ols_raster.data.length; i++) {
					if (landarea_raster.data[i] > 0 && popc_raster.data[i] > 0) {
						let v = ols_raster.data[i];
						if (!isNaN(v)) valid_pixels.push(v);
					}
				}
				if (valid_pixels.length === 0) return;
				valid_pixels.sort((a, b) => a - b);
				
				let N = valid_pixels.length;
				let sum = valid_pixels.reduce((a,b)=>a+b,0);
				let mean = sum/N;
				let sq_sum = 0;
				for(let i=0;i<N;i++) sq_sum += Math.pow(valid_pixels[i]-mean,2);
				let std = Math.sqrt(sq_sum/N);
				
				let q1 = valid_pixels[Math.floor(N*0.25)];
				let q3 = valid_pixels[Math.floor(N*0.75)];
				let iqr = q3 - q1;
				let alpha = (iqr > 1e-5) ? iqr : ((std > 1e-5) ? std : 1.0);
				
				let t_lower = q1 - (1.5*alpha);
				let t_upper = q3 + (1.5*alpha);
				
				let regularise = (x) => {
					if (x > t_upper) return t_upper + alpha*Math.log(1 + ((x - t_upper)/alpha));
					if (x < t_lower) return t_lower - alpha*Math.log(1 + ((t_lower - x)/alpha));
					return x;
				};
				
				let reg_min = regularise(valid_pixels[0]);
				let reg_max = regularise(valid_pixels[N - 1]);
				let reg_range = reg_max - reg_min;
				
				let normalised_map = new Float32Array(ols_raster.data.length);
				for (let i = 0; i < ols_raster.data.length; i++) {
					if (landarea_raster.data[i] > 0 && popc_raster.data[i] > 0) {
						let v = ols_raster.data[i];
						if (!isNaN(v)) {
							let reg_v = regularise(v);
							let unit_v = (reg_range > 0) ? ((reg_v - reg_min)/reg_range) : 0.5;
							normalised_map[i] = Math.max(0, Math.min(1, unit_v));
						}
					}
				}
				
				GeoPNG.saveNumberRasterImage({
					file_path: normalised_path,
					format: "float32",
					width: ols_raster.width,
					height: ols_raster.height,
					function: (i) => normalised_map[i]
				});
				fs.writeFileSync(bounds_path, JSON.stringify({ year, has_targets, target_min, target_max, sample_size }));
				console.log(`- Normalised migration raster: ${normalised_path}`);
			}
		});
	}
	
	static async E_deriveFinalRasters (arg0_options) {
		let options = (arg0_options) ? arg0_options : {};
		let overwrite = (options.overwrite !== undefined) ? options.overwrite : true;
		let years = (typeof landuse_HYDE !== "undefined" && typeof landuse_HYDE.getOverlappingYears === "function") ?
			landuse_HYDE.getOverlappingYears(null, options) :
			((options.years) ? options.years : landuse_HYDE.sorted_hyde_years);
		if (years.length === 0) return;
		
		await GeoPNG.processTimeseriesParallel({
			items: years,
			concurrency: options.concurrency || 4,
			name: "migration_OLS E_deriveFinalRasters",
			handler: async (year) => {
				let popc_path = `${age_sex.sf().input_popc_folder}population_${year}.png`;
				if (!fs.existsSync(popc_path) && typeof population_Stadester !== "undefined")
					popc_path = `${population_Stadester.input_popc_folder}stadester_population_${year}.png`;
				if (!fs.existsSync(popc_path)) return;
				
				
				let net_out = `${this.output_net_migration_folder}net_migration_${year}.png`;
				let female_out = `${this.output_female_migration_folder}female_net_migration_${year}.png`;
				let male_out = `${this.output_male_migration_folder}male_net_migration_${year}.png`;
				
				if (!overwrite && fs.existsSync(net_out) && fs.existsSync(female_out) && fs.existsSync(male_out)) return;
				
				let popc_raster = GeoPNG.loadNumberRasterImage(popc_path, { format: "float32" });

				// Check empirical sources (backcalculated UNWPP / Niva et al. 1950-max_unwpp_yr)
				let max_unwpp_yr = this._getMaxUNWPPYear();
				let unwpp_b_folder = (typeof births_deaths_UNWPP !== "undefined") ? births_deaths_UNWPP.output_crude_births_folder : (global.h2 ? path.join(global.h2, "births_deaths_UNWPP/1.crude_births/") : null);
				let unwpp_fd_folder = (typeof births_deaths_UNWPP !== "undefined") ? births_deaths_UNWPP.output_female_crude_deaths_folder : (global.h2 ? path.join(global.h2, "births_deaths_UNWPP/1.female_crude_deaths/") : null);
				let unwpp_md_folder = (typeof births_deaths_UNWPP !== "undefined") ? births_deaths_UNWPP.output_male_crude_deaths_folder : (global.h2 ? path.join(global.h2, "births_deaths_UNWPP/1.male_crude_deaths/") : null);

				let unwpp_b_path = (unwpp_b_folder) ? path.join(unwpp_b_folder, `births_${year}.png`) : null;
				let unwpp_fd_path = (unwpp_fd_folder) ? path.join(unwpp_fd_folder, `female_deaths_${year}.png`) : null;
				let unwpp_md_path = (unwpp_md_folder) ? path.join(unwpp_md_folder, `male_deaths_${year}.png`) : null;
				let has_unwpp = (year >= 1950 && year <= max_unwpp_yr && unwpp_b_path && unwpp_fd_path && unwpp_md_path && fs.existsSync(unwpp_b_path) && fs.existsSync(unwpp_fd_path) && fs.existsSync(unwpp_md_path));

				let delta_path = `${population_Velkscala_transform.delta_total_population_folder}delta_total_population_${year}.png`;
				if (!fs.existsSync(delta_path) && years.length > 1 && year === years[0])
					delta_path = `${population_Velkscala_transform.delta_total_population_folder}delta_total_population_${years[1]}.png`;
				let delta_r = (fs.existsSync(delta_path)) ? GeoPNG.loadNumberRasterImage(delta_path, { format: "float32" }) : null;

				let is_empirical_year = has_unwpp && delta_r !== null;
				
				if (is_empirical_year) {
					let all_years = (global.config?.defines?.NWM?.years) ?
					config.defines.NWM.years.slice().sort((a, b) => a - b) :
					((typeof landuse_HYDE !== "undefined" && Array.isArray(landuse_HYDE.sorted_hyde_years)) ? landuse_HYDE.sorted_hyde_years : years);
					let y_idx = all_years.indexOf(year);
					let year_gap = (y_idx > 0) ? (year - all_years[y_idx - 1]) : 1;

					let unwpp_b_r = GeoPNG.loadNumberRasterImage(unwpp_b_path, { format: "float32" });
					let unwpp_fd_r = GeoPNG.loadNumberRasterImage(unwpp_fd_path, { format: "float32" });
					let unwpp_md_r = GeoPNG.loadNumberRasterImage(unwpp_md_path, { format: "float32" });

					let final_m_array = new Float32Array(popc_raster.data.length);
					let final_mf_array = new Float32Array(popc_raster.data.length);
					let final_mm_array = new Float32Array(popc_raster.data.length);

					let sum_m = 0;
					let total_pop = 0;

					// Pass 1: Backcalculate residual net migration from empirical vital rates
					for (let i = 0; i < popc_raster.data.length; i++) {
						let pop = popc_raster.data[i];
						if (pop <= 0 || isNaN(pop)) continue;

						let b = isNaN(unwpp_b_r.data[i]) ? 0 : Math.max(0, unwpp_b_r.data[i]);
						let fd = isNaN(unwpp_fd_r.data[i]) ? 0 : Math.max(0, unwpp_fd_r.data[i]);
						let md = isNaN(unwpp_md_r.data[i]) ? 0 : Math.max(0, unwpp_md_r.data[i]);
						let d = Math.min(pop, fd + md);

						let dpop = isNaN(delta_r.data[i]) ? 0 : delta_r.data[i];
						let m = dpop - (b - d);
						if (m > dpop + pop) m = dpop + pop;
						final_m_array[i] = m;
					}

					// Waterfill balancing ensuring planet-wide net migration sums to 0 without violating M <= g + pop
					for (let iter = 0; iter < 3; iter++) {
						let global_sum_m = 0;
						let eligible_pop = 0;
						for (let i = 0; i < popc_raster.data.length; i++) {
							let pop = popc_raster.data[i];
							if (pop <= 0) continue;
							let m = final_m_array[i];
							global_sum_m += m;
							let g = (delta_r && !isNaN(delta_r.data[i])) ? delta_r.data[i] : 0;
							if (m < g + pop) eligible_pop += pop;
						}
						if (Math.abs(global_sum_m) < 0.01 || eligible_pop === 0) break;
						let rate = -global_sum_m / eligible_pop;
						for (let i = 0; i < popc_raster.data.length; i++) {
							let pop = popc_raster.data[i];
							if (pop <= 0) continue;
							let g = (delta_r && !isNaN(delta_r.data[i])) ? delta_r.data[i] : 0;
							let m = final_m_array[i];
							if (m < g + pop) {
								m += pop * rate;
								if (m > g + pop) m = g + pop;
								final_m_array[i] = m;
							}
						}
					}

					for (let i = 0; i < popc_raster.data.length; i++) {
						let m = final_m_array[i];
						final_mf_array[i] = m * 0.488;
						final_mm_array[i] = m * 0.512;
					}

					GeoPNG.saveNumberRasterImage({ file_path: net_out, format: "float32", width: popc_raster.width, height: popc_raster.height, function: (i) => final_m_array[i] });
					GeoPNG.saveNumberRasterImage({ file_path: female_out, format: "float32", width: popc_raster.width, height: popc_raster.height, function: (i) => final_mf_array[i] });
					GeoPNG.saveNumberRasterImage({ file_path: male_out, format: "float32", width: popc_raster.width, height: popc_raster.height, function: (i) => final_mm_array[i] });
					console.log(`- Saved composited empirical migration rasters from backcalculated UNWPP / Niva et al. for ${year}`);
					return;
				}

				// Modeled historical pipeline (pre-1950): OLS predictions + Rogers-Castro schedule + zero-sum balancing
				let normalised_path = `${this.intermediate_normalised}normalised_migration_${year}.png`;
				let bounds_path = `${this.intermediate_bounds}bounds_migration_${year}.json`;
				
				if (!fs.existsSync(normalised_path) || !fs.existsSync(bounds_path)) return;
				
				let normalised_raster = GeoPNG.loadNumberRasterImage(normalised_path, { format: "float32" });
				let bounds_obj = JSON.parse(fs.readFileSync(bounds_path, "utf8"));
				let target_min = bounds_obj.target_min || 0;
				let target_max = bounds_obj.target_max || 0;
				
				let migration_array = new Float32Array(popc_raster.data.length);
				for (let i = 0; i < popc_raster.data.length; i++) {
					let pop = popc_raster.data[i];
					if (pop <= 0) continue;
					
					let norm_val = normalised_raster.data[i];
					if (isNaN(norm_val)) continue;
					
					let ratio = target_min + norm_val * (target_max - target_min);
					let m = ratio * pop;
					let g = (delta_r && !isNaN(delta_r.data[i])) ? delta_r.data[i] : 0;
					if (m > g + pop) m = g + pop;
					migration_array[i] = m;
				}
				
				let age_bands = ["00", "01", "05", "10", "15", "20", "25", "30", "35", "40", "45", "50", "55", "60", "65", "70", "75", "80"];
				
				// Generate Rogers-Castro multi-exponential migration schedule weights
				// Using standard parameters derived from Wilson/Rogers-Castro fitting limits
				let rc_f = {};
				let rc_m = {};
				let getRC = (age, mu2) => {
					let a1 = 0.02, alpha1 = 0.1; // Childhood curve
					let a2 = 0.06, alpha2 = 0.1, lambda2 = 0.3; // Labor force curve
					let c = 0.003; // Baseline
					return a1 * Math.exp(-alpha1 * age) + a2 * Math.exp(-alpha2 * (age - mu2) - Math.exp(-lambda2 * (age - mu2))) + c;
				};
				
				for (let c = 0; c < age_bands.length; c++) {
					let age_band = age_bands[c];
					let age = (age_band === "00") ? 0.5 : ((age_band === "01") ? 3 : parseInt(age_band) + 2.5);
					rc_f[age_band] = getRC(age, 20); // Females peak around 20 (marriage/domestic)
					rc_m[age_band] = getRC(age, 22.5); // Males peak slightly later around 22-23 (labor)
				}
				
				let pot_f = new Float32Array(popc_raster.data.length);
				let pot_m = new Float32Array(popc_raster.data.length);
				
				for (let c = 0; c < age_bands.length; c++) {
					let age_band = age_bands[c];
					let f_path = `${h3}/age_sex/4.composite_cohorts/f_${age_band}_${year}.png`;
					let m_path = `${h3}/age_sex/4.composite_cohorts/m_${age_band}_${year}.png`;
					
					let fr = fs.existsSync(f_path) ? GeoPNG.loadNumberRasterImage(f_path, { format: "float32" }) : null;
					let mr = fs.existsSync(m_path) ? GeoPNG.loadNumberRasterImage(m_path, { format: "float32" }) : null;
					
					let wf = rc_f[age_band] || 0.01;
					let wm = rc_m[age_band] || 0.01;
					
					for (let i = 0; i < popc_raster.data.length; i++) {
						if (fr && !isNaN(fr.data[i])) pot_f[i] += Math.max(0, fr.data[i]) * wf;
						if (mr && !isNaN(mr.data[i])) pot_m[i] += Math.max(0, mr.data[i]) * wm;
					}
				}
				
				let final_m_array = new Float32Array(popc_raster.data.length);
				let final_mf_array = new Float32Array(popc_raster.data.length);
				let final_mm_array = new Float32Array(popc_raster.data.length);
				
				for (let i = 0; i < popc_raster.data.length; i++) {
					let m = migration_array[i];
					final_m_array[i] = isNaN(m) ? 0 : m;
				}
				
				for (let iter = 0; iter < 3; iter++) {
					let global_sum_m = 0;
					let eligible_pop = 0;
					for (let i = 0; i < popc_raster.data.length; i++) {
						let pop = popc_raster.data[i];
						if (pop <= 0) continue;
						let m = final_m_array[i];
						global_sum_m += m;
						let g = (delta_r && !isNaN(delta_r.data[i])) ? delta_r.data[i] : 0;
						if (m < g + pop) eligible_pop += pop;
					}
					if (Math.abs(global_sum_m) < 0.01 || eligible_pop === 0) break;
					let rate = -global_sum_m / eligible_pop;
					for (let i = 0; i < popc_raster.data.length; i++) {
						let pop = popc_raster.data[i];
						if (pop <= 0) continue;
						let g = (delta_r && !isNaN(delta_r.data[i])) ? delta_r.data[i] : 0;
						let m = final_m_array[i];
						if (m < g + pop) {
							m += pop * rate;
							if (m > g + pop) m = g + pop;
							final_m_array[i] = m;
						}
					}
				}
				
				// Pass 2: Rogers-Castro sex splits
				for (let i = 0; i < popc_raster.data.length; i++) {
					let m = final_m_array[i];
					
					let pf = pot_f[i];
					let pm = pot_m[i];
					let total_pot = pf + pm;
					
					// If the pixel has no calculated potential, fallback to biological baseline
					let f_ratio = (total_pot > 0) ? (pf / total_pot) : 0.488;
					let m_ratio = (total_pot > 0) ? (pm / total_pot) : 0.512;
					
					final_m_array[i] = m;
					final_mf_array[i] = m * f_ratio;
					final_mm_array[i] = m * m_ratio;
				}
				
				GeoPNG.saveNumberRasterImage({ file_path: net_out, format: "float32", width: popc_raster.width, height: popc_raster.height, function: (i) => final_m_array[i] });
				GeoPNG.saveNumberRasterImage({ file_path: female_out, format: "float32", width: popc_raster.width, height: popc_raster.height, function: (i) => final_mf_array[i] });
				GeoPNG.saveNumberRasterImage({ file_path: male_out, format: "float32", width: popc_raster.width, height: popc_raster.height, function: (i) => final_mm_array[i] });
				console.log(`- Saved modeled migration rasters for ${year}`);
			}
		});
	}
	
	static async processRasters (arg0_options) {
		let options = (arg0_options) ? arg0_options : {};
		if (!options.exclude) options.exclude = [];
		let skip_training = (options.skip_training || options.use_existing_models || options.train === false);
		
		let all_folders = [
			this.intermediate_target, this.intermediate_ols, this.intermediate_normalised, this.intermediate_bounds,
			this.output_female_migration_folder, this.output_male_migration_folder, this.output_net_migration_folder
		];
		for (let i = 0; i < all_folders.length; i++) if (!fs.existsSync(all_folders[i])) fs.mkdirSync(all_folders[i], { recursive: true });
		
		if (!options.exclude.includes("A") && !skip_training) await this.A_generateTargetRasters(options);
		if (!options.exclude.includes("B") && !skip_training) await this.B_trainOLSModels(options);
		if (!options.exclude.includes("C")) await this.C_generateOLSRasters(options);
		if (!options.exclude.includes("D")) await this.D_normaliseOLSRasters(options);
		if (!options.exclude.includes("E")) await this.E_deriveFinalRasters(options);
	}
};
