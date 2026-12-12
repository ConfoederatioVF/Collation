global.population_Substrata_outlier_removal = class {
	static bf = `${h3}/population_Substrata.outlier_removal/`;
	static input_GHSL_rasters = `${h2}/population_GHSL/cleaned_rasters/`;
	static input_hyde_uopp_raster = (typeof landuse_Hollinger !== "undefined" && typeof landuse_Hollinger.getLandUseRasterPath === "function") ?
		landuse_Hollinger.getLandUseRasterPath("uopp_", 2026) : `${h1}/landuse_Hollinger/landuse/3.rasters/uopp/uopp_2026AD.png`;
	static input_land_area_raster = (typeof landuse_Hollinger !== "undefined" && typeof landuse_Hollinger.getLandAreaRasterPath === "function") ?
		landuse_Hollinger.getLandAreaRasterPath(2026) : `${h1}/landuse_Hollinger/landarea/3.rasters/land_area_2026.png`;
	static input_outlier_rasters = `${this.bf}rasters_outliers/`;
	static input_outlier_rasters_to_scale = `${this.bf}rasters_outliers_to_scale/`;
	static intermediate_outliers_removed_rasters = `${this.bf}rasters_outliers_removed/`;
	static intermediate_rasters_scaled_to_statista = `${this.bf}rasters_2.scaled_to_regions/`;
	static intermediate_rasters_scaled_to_global = `${this.bf}rasters_3.scaled_to_global/`;
	
	static intermediate_rasters_interpolated = `${this.bf}rasters_4.interpolated_to_GHSL/`;
	static intermediate_rasters_geopng_int32 = `${this.bf}rasters_5.geopng_int32/`;
	static options = {
		interpolate_to_GHSL_domain: [1800, 1975],
		interpolate_to_GHSL1_domain: [1800, 1950],
		interpolate_to_GHSL2_domain: [1950, 1975],
		urban_mask_buffer_radius: 1,
		urban_mask_end_year: 1800,
		urban_mask_inpaint_radius: 3,
		urban_uopp_threshold: 10.0
	};
	
	static statista_obj = () => {
		let json5_path = `${this.bf}config/statista_regions.json5`;
		let json_path = `${this.bf}config/statista_regions.json`;
		if (fs.existsSync(json5_path))
			return (typeof JSON5 !== "undefined") ? JSON5.parse(fs.readFileSync(json5_path, "utf8")) : JSON.parse(fs.readFileSync(json5_path, "utf8"));
		return JSON.parse(fs.readFileSync(json_path, "utf8"));
	};
	static statista_regions_raster = `${this.bf}config/statista_regions.png`;
	
	static async _printPopulation () {
		//Declare local instance variables
		let hyde_years = landuse_HYDE.sorted_hyde_years;
		
		for (let i  = 0; i < hyde_years.length; i++) {
			let local_input_path = `${this.intermediate_rasters_geopng_int32}popc_${hyde_years[i]}.png`;
			let local_sum = GeoPNG.getImageSum(local_input_path, { format: "int32" });
			
			console.log(`- Year: ${hyde_years[i]}, Sum: ${local_sum}`);
			await Blacktraffic.yield();
		}
	}
	
	static async A_getHYDEOutlierMasksObject (arg0_folder) {
		//Declare local instance variables
		let input_folder = (arg0_folder) ? 
			arg0_folder : this.input_outlier_rasters;
		
		//Check if folder exists before reading
		if (!fs.existsSync(input_folder)) return {};
		
		let all_files = fs.readdirSync(input_folder);
		let return_obj = {};
		
		//Iterate over all_files and fetch time domains per file_path
		for (let i = 0; i < all_files.length; i++) {
			let local_file_path = path.join(input_folder, all_files[i]);
			
			if (!fs.statSync(local_file_path).isDirectory() && local_file_path.endsWith(".png")) {
				let split_file_name = path.basename(local_file_path).replace(".png", "").split("_");
				
				if (split_file_name.length >= 2) {
					let end_year = parseInt(split_file_name[split_file_name.length - 1]);
					let start_year = parseInt(split_file_name[split_file_name.length - 2]);
					
					return_obj[local_file_path] = {
						file_path: local_file_path,
						end_year: end_year,
						start_year: start_year
					};
				} else {
					console.error(`${local_file_path} has less than 2 arguments. It must include a _<start_year>_<end_year> formatter as a suffix.`);
				}
			}
		}
		
		//Return statement
		return return_obj;
	}
	
  /**
   * Removes single-pixel outliers, regional outlier masks, and (for years < 1800 AD) HYDE urban footprints
   * via inverse-distance weighted boundary inpainting so modern/ancient HYDE city confusion does not enter Velkscala substrata.
   * @alias population_Substrata_outlier_removal.A_removeOutliersForHYDEYear
   *
   * @param {number|string} arg0_year
   * @param {Object} [arg1_options]
   */
  static async A_removeOutliersForHYDEYear (arg0_year, arg1_options) {
    //Convert from parameters
    let year = parseInt(arg0_year);
    let options = (arg1_options) ? arg1_options : {};

    //Declare local instance variables
    let all_hyde_outlier_rasters = [];
    let cleaned_data = null;
    let fallback_resolved = (typeof landuse_HYDE.resolveFallbackRasterPath === "function") ?
      landuse_HYDE.resolveFallbackRasterPath(year, (yr) => `${population_KK10LUH2.output_kk10_luh2_global_rasters}popc_${yr}.png`, {
        fallback_year: 2025,
        max_empirical_year: 2025
      }) :
      null;
    let fallback_file_path = fallback_resolved ? fallback_resolved.path : `${population_KK10LUH2.output_kk10_luh2_global_rasters}popc_${year}.png`;
    let hyde_resolved = (typeof landuse_HYDE.resolveFallbackRasterPath === "function") ?
      landuse_HYDE.resolveFallbackRasterPath(year, (yr) => `${landuse_HYDE.intermediate_rasters_scaled_to_global}popc_${yr}.png`, {
        fallback_year: 2025,
        max_empirical_year: 2025
      }) :
      null;
    let hyde_input_file_path = hyde_resolved ? hyde_resolved.path : `${landuse_HYDE.intermediate_rasters_scaled_to_global}popc_${year}.png`;
    if (!fs.existsSync(hyde_input_file_path)) {
      console.warn(`[population_Substrata_outlier_removal] Skipping ${year}: missing HYDE source raster (${hyde_input_file_path}).`);
      return;
    }
    let fallback_raster = null;
    if (fs.existsSync(fallback_file_path)) {
      fallback_raster = GeoPNG.loadNumberRasterImage(fallback_file_path, { format: "float32" });
    } else if (year < -6000) {
      let y_lo = Math.floor(year/1000)*1000;
      let y_hi = y_lo + 1000;
      let p_lo = `${population_KK10LUH2.output_kk10_luh2_global_rasters}popc_${y_lo}.png`;
      let p_hi = `${population_KK10LUH2.output_kk10_luh2_global_rasters}popc_${y_hi}.png`;
      if (fs.existsSync(p_lo) && fs.existsSync(p_hi)) {
        let r_lo = GeoPNG.loadNumberRasterImage(p_lo, { format: "float32" });
        let r_hi = GeoPNG.loadNumberRasterImage(p_hi, { format: "float32" });
        let f = (year - y_lo)/Math.max(1, y_hi - y_lo);
        let omf = 1.0 - f;
        let interp = new Float32Array(r_lo.data.length);
        for (let k = 0; k < interp.length; k++) {
          let v0 = (r_lo.data[k] > 0) ? r_lo.data[k] : 0;
          let v1 = (r_hi.data[k] > 0) ? r_hi.data[k] : 0;
          if (v0 <= 0 && v1 <= 0) {
            interp[k] = 0;
          } else {
            let eps = 0.10;
            let bv = Math.exp(omf*Math.log(v0 + eps) + f*Math.log(v1 + eps)) - eps;
            interp[k] = (bv > 1e-6) ? bv : 0;
          }
        }
        fallback_raster = { data: interp, height: r_lo.height, width: r_lo.width };
      } else if (fs.existsSync(p_lo)) {
        fallback_raster = GeoPNG.loadNumberRasterImage(p_lo, { format: "float32" });
      } else if (fs.existsSync(p_hi)) {
        fallback_raster = GeoPNG.loadNumberRasterImage(p_hi, { format: "float32" });
      }
    }
    if (!fallback_raster)
      fallback_raster = GeoPNG.loadNumberRasterImage(hyde_input_file_path, { format: "float32" });
    let hyde_outlier_masks = (options.hyde_outlier_masks) ?
      options.hyde_outlier_masks : await this.A_getHYDEOutlierMasksObject();
    let hyde_outlier_rasters = {};
    let hyde_output_file_path = (options.output_file_path) ?
      options.output_file_path : `${this.intermediate_outliers_removed_rasters}popc_${year}.png`;
    let hyde_pixel_outliers = new Set();
    let hyde_raster = GeoPNG.loadNumberRasterImage(hyde_input_file_path, { format: "float32" });
    let land_area_raster = (typeof landuse_Hollinger !== "undefined" && typeof landuse_Hollinger.loadLandAreaGrid === "function") ?
      landuse_Hollinger.loadLandAreaGrid(year) : null;
    let total_pixels = 0;
    let urban_mask_end_year = (options.urban_mask_end_year !== undefined) ?
      options.urban_mask_end_year : this.options.urban_mask_end_year;

    //Guard clauses
    if (!hyde_raster || !hyde_raster.data) return;

    if (!land_area_raster && fs.existsSync(this.input_land_area_raster))
      land_area_raster = GeoPNG.loadNumberRasterImage(this.input_land_area_raster, { format: "float32" });

    //Iterate over all_hyde_outlier_masks; load hyde_outlier_rasters
    Object.iterate(hyde_outlier_masks, (local_key, local_value) => {
      if (year >= local_value?.start_year && year <= local_value?.end_year)
        hyde_outlier_rasters[local_key] = GeoPNG.loadImage(local_key);
    });
    all_hyde_outlier_rasters = Object.keys(hyde_outlier_rasters);

    //1. Detect isolated > 8x Moore neighbourhood spikes
    for (let i = 1; i < hyde_raster.height - 1; i++)
      for (let x = 1; x < hyde_raster.width - 1; x++) {
        let local_index = i*hyde_raster.width + x;
        let neighbour_average = GeoPNG.getRasterNeighbourAverage(hyde_raster.data, i, x, hyde_raster.height, hyde_raster.width);

        if (!isNaN(neighbour_average) && neighbour_average > 0 && hyde_raster.data[local_index] > 8*neighbour_average)
          hyde_pixel_outliers.add(local_index);
      }

    console.log(` - Outliers detected:`, hyde_pixel_outliers.size);

    //2. Materialise outlier-cleaned buffer
    total_pixels = hyde_raster.height*hyde_raster.width;
    cleaned_data = new Float32Array(total_pixels);

    for (let i = 0; i < total_pixels; i++) {
      let byte_index = i*4;
      let is_outlier = hyde_pixel_outliers.has(i);

      if (!is_outlier)
        for (let x = 0; x < all_hyde_outlier_rasters.length; x++) {
          let local_raster = hyde_outlier_rasters[all_hyde_outlier_rasters[x]];
          if (
            local_raster.data[byte_index] === 0 &&
            local_raster.data[byte_index + 1] === 0 &&
            local_raster.data[byte_index + 2] === 0 &&
            local_raster.data[byte_index + 3] === 255
          ) {
            is_outlier = true;
            break;
          }
        }

      cleaned_data[i] = (is_outlier && fallback_raster && fallback_raster.data) ?
        fallback_raster.data[i] : hyde_raster.data[i];
    }

    //3. Mask out and inpaint HYDE urban areas for years < 1800 AD (same IDW boundary scheme as c14bazAAR + HYDE urbc_<yr> > 0)
    if (year < urban_mask_end_year && typeof GeoPNG.createBufferedThresholdMask === "function" && typeof GeoPNG.inpaintMaskedPixels === "function") {
      let use_mcevedy = (typeof landuse_HYDE !== "undefined" && typeof landuse_HYDE.isMcEvedyEnabled === "function") ?
        landuse_HYDE.isMcEvedyEnabled(options) : Boolean(options.use_mcevedy_jones);
      let urbc_mcevedy_path = `${landuse_HYDE.intermediate_rasters_mcevedy}urbc_${year}.png`;
      let urbc_raw_path = `${landuse_HYDE.intermediate_rasters_equirectangular}urbc_${landuse_HYDE._getHYDEYearName(year)}.png`;
      let urbc_path = (use_mcevedy && fs.existsSync(urbc_mcevedy_path)) ? urbc_mcevedy_path : urbc_raw_path;
      let urban_mask = GeoPNG.createBufferedThresholdMask(this.input_hyde_uopp_raster, {
        buffer_radius: this.options.urban_mask_buffer_radius,
        height: hyde_raster.height,
        threshold: this.options.urban_uopp_threshold,
        union_raster: urbc_path,
        width: hyde_raster.width
      });

      GeoPNG.inpaintMaskedPixels(cleaned_data, urban_mask, {
        fallback_data: (fallback_raster) ? fallback_raster.data : null,
        height: hyde_raster.height,
        radius: this.options.urban_mask_inpaint_radius,
        valid_mask: (land_area_raster) ? land_area_raster.data : null,
        width: hyde_raster.width
      });
    }

    //4. Save number raster image
    if (!options.do_not_save)
      GeoPNG.saveNumberRasterImage({
        file_path: hyde_output_file_path,
        format: "float32",
        height: hyde_raster.height,
        width: hyde_raster.width,
        function: (local_index) => cleaned_data[local_index]
      });

    //Return statement
    return cleaned_data;
  }


  static async A_removeOutliersForHYDE (arg0_options) {
    //Convert from parameters
    let options = (arg0_options) ? arg0_options : {};

    //Declare local instance variables
    let hyde_outlier_masks = await this.A_getHYDEOutlierMasksObject();
    let hyde_years = landuse_HYDE.getOverlappingYears(null, { ...options, years: options.years || options.hyde_years });
    if (hyde_years.length === 0) return;

    //Iterate over all hyde_years
    for (let i = 0; i < hyde_years.length; i++) try {
      console.log(`- Removing HYDE outliers for ${landuse_HYDE._getHYDEYearName(hyde_years[i])} ..`);
      await this.A_removeOutliersForHYDEYear(hyde_years[i], {
        ...options,
        hyde_outlier_masks: hyde_outlier_masks
      });
    } catch (e) { console.error(e); }
  }
	
	//[QUARANTINE]
	static async B_scaleProcessedHYDEToStatistaRegions (arg0_options) {
		//Convert from parameters
		let options = (arg0_options) ? arg0_options : {};

		//Declare local instance variables
		let hyde_years = landuse_HYDE.getOverlappingYears(null, { ...options, years: options.years || options.hyde_years });
		if (hyde_years.length === 0) return;
		let regions_mask = GeoPNG.loadImage(this.statista_regions_raster);
		let regions_map = {};
		let statista_obj = this.statista_obj();
		
		let global_min_year = Infinity;
		let global_max_year = -Infinity;
		
		// Create color-to-region mapping and determine domains (24-bit RGB integer lookup, zero string alloc)
		let regions_int_map = new Map();
		Object.keys(statista_obj).forEach((key) => {
			let region = statista_obj[key];
			let color_key = region.colour.join(",");
			let rgb_int = ((region.colour[0] & 255) << 16) | ((region.colour[1] & 255) << 8) | (region.colour[2] & 255);
			
			let all_local_years = Object.keys(region.population)
			.map(Number)
			.sort((a, b) => a - b);
			let local_mask_domain = [
				all_local_years[0],
				all_local_years[all_local_years.length - 1],
			];
			
			if (local_mask_domain[0] < global_min_year) global_min_year = local_mask_domain[0];
			if (local_mask_domain[1] > global_max_year) global_max_year = local_mask_domain[1];
			
			let years_to_interpolate = [];
			for (let x = 0; x < hyde_years.length; x++) {
				if (
					hyde_years[x] >= local_mask_domain[0] &&
					hyde_years[x] <= local_mask_domain[1] &&
					region.population[hyde_years[x]] === undefined
				) {
					years_to_interpolate.push(hyde_years[x]);
				}
			}
			
			if (years_to_interpolate.length > 0)
				region.population = Object.cubicSplineInterpolation(region.population, {
					years: years_to_interpolate,
				});
			
			let entry = {
				key: key,
				domain: local_mask_domain,
				...region,
			};
			regions_map[color_key] = entry;
			regions_int_map.set(rgb_int, entry);
		});
		
		// Fetch outlier mask metadata from both directories
		let standard_outlier_masks = await this.A_getHYDEOutlierMasksObject(this.input_outlier_rasters);
		let scalable_outlier_masks = await this.A_getHYDEOutlierMasksObject(this.input_outlier_rasters_to_scale);
		
		// Iterate over all hyde_years
		for (let i = 0; i < hyde_years.length; i++) {
			let year = hyde_years[i];
			let fallback_path = `${this.intermediate_outliers_removed_rasters}popc_${year}.png`;
			let output_path = `${this.intermediate_rasters_scaled_to_statista}popc_${year}.png`;
			let source_path = fs.existsSync(fallback_path) ? fallback_path : null;
			
			if (source_path) {
				if (year < global_min_year || year > global_max_year) {
					fs.copyFileSync(source_path, output_path);
					continue;
				}
				
				console.log(`- Scaling Statista regions for year ${year} ..`);
				
				let current_raster = GeoPNG.loadNumberRasterImage(source_path, {
					format: "float32"
				});
				
				// Helper to filter active masks for current year
				let get_active_rasters = (mask_obj, exclude_russia_macro) => {
					let active = [];
					Object.values(mask_obj).forEach((m) => {
						if (exclude_russia_macro) {
							let bname = path.basename(m.file_path).toLowerCase();
							if (bname.startsWith("russia_") || bname.startsWith("siberia_") || bname.startsWith("stpetersburgrussia_")) return;
						}
						if (year >= m.start_year && year <= m.end_year) active.push(GeoPNG.loadImage(m.file_path));
					});
					return active;
				};
				
				let active_standard_rasters = get_active_rasters(standard_outlier_masks, true);
				let active_scalable_rasters = get_active_rasters(scalable_outlier_masks);
				
				let regional_sums = {};
				let regional_scalars = {};
				
				// 1. Calculate current pixel sums per region
				for (let x = 0; x < current_raster.data.length; x++) {
					let val = current_raster.data[x];
					if (val > 0) {
						let byte_index = x * 4;
						
						// Check if pixel is a standard outlier
						let is_standard_outlier = active_standard_rasters.some(r =>
							r.data[byte_index] === 0 && r.data[byte_index+1] === 0 && r.data[byte_index+2] === 0 && r.data[byte_index+3] === 255
						);
						// Check if pixel is explicitly marked to be scaled
						let is_scalable_outlier = active_scalable_rasters.some(r =>
							r.data[byte_index] === 0 && r.data[byte_index+1] === 0 && r.data[byte_index+2] === 0 && r.data[byte_index+3] === 255
						);
						
						// Logic: If it is a standard outlier and NOT explicitly scalable, exclude it from the sum
						if (!is_standard_outlier || is_scalable_outlier) {
							let rgb_int = (regions_mask.data[byte_index] << 16) |
								(regions_mask.data[byte_index + 1] << 8) |
								regions_mask.data[byte_index + 2];
							
							let region_match = regions_int_map.get(rgb_int);
							if (region_match)
								regional_sums[region_match.key] = (regional_sums[region_match.key] || 0) + val;
						}
					}
				}
				
				// 2. Calculate scalars per region
				Object.keys(statista_obj).forEach((region_key) => {
					let mapped_region = regions_map[statista_obj[region_key].colour.join(",")];
					let current_sum = regional_sums[region_key] || 0;
					
					if (year >= mapped_region.domain[0] && year <= mapped_region.domain[1]) {
						let target_pop = (mapped_region.population[year] || 0) * mapped_region.scalar;
						regional_scalars[region_key] = current_sum > 0 ? target_pop / current_sum : 1;
					} else {
						regional_scalars[region_key] = 1;
					}
				});
				
				// 3. Apply regional scaling
				GeoPNG.saveNumberRasterImage({
					file_path: output_path,
					format: "float32",
					height: current_raster.height,
					width: current_raster.width,
					function: (index) => {
						let val = current_raster.data[index];
						if (val === 0) return 0;
						let byte_index = index * 4;
						
						let is_standard_outlier = active_standard_rasters.some(r =>
							r.data[byte_index] === 0 && r.data[byte_index+1] === 0 && r.data[byte_index+2] === 0 && r.data[byte_index+3] === 255
						);
						let is_scalable_outlier = active_scalable_rasters.some(r =>
							r.data[byte_index] === 0 && r.data[byte_index+1] === 0 && r.data[byte_index+2] === 0 && r.data[byte_index+3] === 255
						);
						
						// If it's an outlier that isn't in the "to scale" folder, return original value
						if (is_standard_outlier && !is_scalable_outlier) return val;
						
						let rgb_int = (regions_mask.data[byte_index] << 16) |
							(regions_mask.data[byte_index + 1] << 8) |
							regions_mask.data[byte_index + 2];
						
						let region_match = regions_int_map.get(rgb_int);
						if (region_match) {
							return val*(regional_scalars[region_match.key] || 1);
						}
						
						return val;
					},
				});
			}
		}
	}
	
	static async C_scaleProcessedHYDEToGlobal (arg0_options) {
		//Convert from parameters
		let options = (arg0_options) ? arg0_options : {};

		//Declare local instance variables
		let hyde_years = landuse_HYDE.getOverlappingYears(null, { ...options, years: options.years || options.hyde_years });
		if (hyde_years.length === 0) return;
		let world_pop_obj = population_Global.A_getWorldPopulationObject({ ...options, years: hyde_years });

		//Fast pipelined Native C++20 / OpenCL GPU path (zero worker_threads RAM duplication, overlapped sharp I/O)
		let has_fast_accel = (options.use_gpu !== false && GeoPNG.gpu && ((GeoPNG.native && GeoPNG.native.isAvailable()) || GeoPNG.gpu.isAvailable()) && typeof GeoPNG.loadRawRGBAAsync === "function");
		if (has_fast_accel) {
			if (typeof GeoPNG.applyBackgroundProcessPriority === "function") GeoPNG.applyBackgroundProcessPriority();
			if (!fs.existsSync(this.intermediate_rasters_scaled_to_global))
				fs.mkdirSync(this.intermediate_rasters_scaled_to_global, { recursive: true });
			let pipeline_conc = (GeoPNG.compute_limits && GeoPNG.compute_limits.cpu && GeoPNG.compute_limits.cpu.pipeline_concurrency) ?
				Number(GeoPNG.compute_limits.cpu.pipeline_concurrency) : 4;

			return await GeoPNG.processTimeseriesParallel({
				concurrency: Math.min(options.concurrency || pipeline_conc, pipeline_conc),
				items: hyde_years,
				name: "population_Substrata C_scaleProcessedHYDEToGlobal [Accel]",
				use_workers: false,
				handler: async (year) => {
					let local_hyde_input_path = `${this.intermediate_rasters_scaled_to_statista}popc_${year}.png`;
					let local_output_path = `${this.intermediate_rasters_scaled_to_global}popc_${year}.png`;
					let local_world_pop = world_pop_obj[year];

					if (!fs.existsSync(local_hyde_input_path) || !Number.isFinite(local_world_pop)) return;
					let raw = await GeoPNG.loadRawRGBAAsync(local_hyde_input_path);
					if (!raw) return;
					let sum = await GeoPNG.gpu.sumRGBA(raw.data, { format: "float32" });
					if (sum && sum > 0) {
						let scaled = await GeoPNG.gpu.scaleRGBA(raw.data, local_world_pop/sum);
						if (scaled) {
							await GeoPNG.saveRawRGBAAsync({
								data: scaled,
								file_path: local_output_path,
								height: raw.height,
								width: raw.width
							});
						}
					}
				}
			});
		}

		//Return statement
		return await GeoPNG.processTimeseriesParallel({
			concurrency: options.concurrency || 8,
			items: hyde_years,
			name: "population_Substrata C_scaleProcessedHYDEToGlobal",
			task_generator: (year) => {
				let local_hyde_input_path = `${this.intermediate_rasters_scaled_to_statista}popc_${year}.png`;
				let local_output_path = `${this.intermediate_rasters_scaled_to_global}popc_${year}.png`;
				let local_world_pop = world_pop_obj[year];

				if (!fs.existsSync(local_hyde_input_path) || !Number.isFinite(local_world_pop) || local_world_pop <= 0) return null;

				return {
					type: "scale_to_global",
					format: "float32",
					input_path: local_hyde_input_path,
					output_path: local_output_path,
					target_sum: local_world_pop
				};
			},
			handler: async (year) => {
				let local_hyde_input_path = `${this.intermediate_rasters_scaled_to_statista}popc_${year}.png`;
				let local_output_path = `${this.intermediate_rasters_scaled_to_global}popc_${year}.png`;
				let local_world_pop = world_pop_obj[year];

				if (fs.existsSync(local_hyde_input_path) && Number.isFinite(local_world_pop) && local_world_pop > 0) {
					let local_hyde_sum = GeoPNG.getImageSum(local_hyde_input_path, {
						format: "float32"
					});
					if (!Number.isFinite(local_hyde_sum) || local_hyde_sum <= 0) return;
					let local_scalar = local_world_pop / local_hyde_sum;

					let local_hyde_image = GeoPNG.loadNumberRasterImage(local_hyde_input_path, {
						format: "float32"
					});
					GeoPNG.saveNumberRasterImage({
						file_path: local_output_path,
						format: "float32",
						height: local_hyde_image.height,
						width: local_hyde_image.width,
						function: (local_index) => local_hyde_image.data[local_index]*local_scalar
					});
				}
			}
		});
	}
	
	static async D_interpolateToGHSL (arg0_options) {
		//Convert from parameters
		let options = (arg0_options) ? arg0_options : {};

		//Declare local instance variables
		let GHSL_domain = this.options.interpolate_to_GHSL_domain;
		let GHSL1_domain = this.options.interpolate_to_GHSL1_domain;
		let GHSL2_domain = this.options.interpolate_to_GHSL2_domain;
		let hyde_years = landuse_HYDE.getOverlappingYears(null, { ...options, years: options.years || options.hyde_years });
		let land_area_path = (typeof metadata_HYDE !== "undefined" && metadata_HYDE.input_raster_land_area) ?
			metadata_HYDE.input_raster_land_area : `${h1}/landuse_Hollinger/landarea/3.rasters/land_area_2026.png`;
		let target_years = hyde_years.filter((y) => y >= GHSL_domain[0]);
		if (target_years.length === 0) return;
		let to_path = `${this.input_GHSL_rasters}GHS_POP_${GHSL_domain[1]}.png`;
		let year_gap = GHSL_domain[1] - GHSL_domain[0];
		let year_gap2 = GHSL2_domain[1] - GHSL2_domain[0];

		//Run main interpolation/copy pass
		let res = await GeoPNG.processTimeseriesParallel({
			concurrency: options.concurrency || 8,
			items: target_years,
			name: "population_Substrata D_interpolateToGHSL",
			task_generator: (current_year) => {
				let fraction = (current_year - GHSL_domain[0])/year_gap;
				let smooth_threshold_fraction = Math.pow(Math.max(0, Math.min(1, fraction)), 2.0);
				let local_from_path = `${this.intermediate_rasters_scaled_to_global}popc_${current_year}.png`;
				let local_ghsl_path = `${this.input_GHSL_rasters}GHS_POP_${current_year}.png`;
				let local_output_path = `${this.intermediate_rasters_interpolated}popc_${current_year}.png`;

				if (current_year < GHSL2_domain[1]) {
					if (!fs.existsSync(local_from_path) || !fs.existsSync(to_path)) return null;
					return {
						type: "linear_interpolation",
						from_file_path: local_from_path,
						options: {
							buffer_distance: 5,
							format: "float32",
							fraction: fraction,
							land_area_file: land_area_path,
							threshold_fraction: smooth_threshold_fraction,
							upper_value_threshold: 256
						},
						output_file_path: local_output_path,
						to_file_path: to_path
					};
				} else {
					if (fs.existsSync(local_ghsl_path)) {
						return {
							type: "copy",
							from_file_path: local_ghsl_path,
							output_file_path: local_output_path
						};
					}
					return null;
				}
			},
			handler: async (current_year) => {
				let fraction = (current_year - GHSL_domain[0])/year_gap;
				let smooth_threshold_fraction = Math.pow(Math.max(0, Math.min(1, fraction)), 2.0);
				let local_from_path = `${this.intermediate_rasters_scaled_to_global}popc_${current_year}.png`;
				let local_ghsl_path = `${this.input_GHSL_rasters}GHS_POP_${current_year}.png`;
				let local_output_path = `${this.intermediate_rasters_interpolated}popc_${current_year}.png`;

				if (current_year < GHSL2_domain[1]) {
					if (!fs.existsSync(local_from_path) || !fs.existsSync(to_path)) return;
					GeoPNG.linearInterpolation(local_from_path, to_path, local_output_path, {
						buffer_distance: 5,
						format: "float32",
						fraction: fraction,
						land_area_file: land_area_path,
						threshold_fraction: smooth_threshold_fraction,
						upper_value_threshold: 256
					});
				} else {
					if (fs.existsSync(local_ghsl_path)) {
						fs.copyFileSync(local_ghsl_path, local_output_path);
					}
				}
			}
		});

		//Extrapolate post-GHSL years (e.g. 2026+) from latest available GHS_POP raster scaled by global population growth
		let avail_ghsl_years = [];
		if (fs.existsSync(this.input_GHSL_rasters)) {
			let ghsl_files = fs.readdirSync(this.input_GHSL_rasters);
			for (let i = 0; i < ghsl_files.length; i++) {
				let m = ghsl_files[i].match(/^GHS_POP_(-?\d+)\.png$/);
				if (m) avail_ghsl_years.push(parseInt(m[1]));
			}
			avail_ghsl_years.sort((a, b) => a - b);
		}
		if (avail_ghsl_years.length > 0 && typeof population_Global !== "undefined") {
			let world_pop_obj = population_Global.A_getWorldPopulationObject({ years: hyde_years });
			for (let i = 0; i < target_years.length; i++) {
				let yr = target_years[i];
				if (yr < GHSL_domain[1]) continue;
				let exact_ghsl = `${this.input_GHSL_rasters}GHS_POP_${yr}.png`;
				if (fs.existsSync(exact_ghsl)) continue;

				let fallback_yr = avail_ghsl_years[0];
				for (let x = 0; x < avail_ghsl_years.length; x++)
					if (avail_ghsl_years[x] <= yr) fallback_yr = avail_ghsl_years[x];

				let fallback_path = `${this.input_GHSL_rasters}GHS_POP_${fallback_yr}.png`;
				let out_path = `${this.intermediate_rasters_interpolated}popc_${yr}.png`;
				if (!fs.existsSync(fallback_path)) continue;

				let src_png = GeoPNG.loadNumberRasterImage(fallback_path, { format: "float32" });
				let src_sum = GeoPNG.getImageSum(fallback_path, { format: "float32" });
				let target_pop = world_pop_obj[yr];
				let scalar = (src_sum > 0 && Number.isFinite(target_pop) && target_pop > 0) ? target_pop/src_sum : 1;

				GeoPNG.saveNumberRasterImage({
					file_path: out_path,
					format: "float32",
					width: src_png.width,
					height: src_png.height,
					function: (idx) => src_png.data[idx]*scalar
				});
			}
		}

		//Return statement
		return res;
	}
	
	static async D_convertToGeoPNG_int32 (arg0_options) {
		//Convert from parameters
		let options = (arg0_options) ? arg0_options : {};

		//Declare local instance variables
		let hyde_years = landuse_HYDE.getOverlappingYears(null, { ...options, years: options.years || options.hyde_years });
		if (hyde_years.length === 0) return;

		console.log(`Converting from float32 to int32 for older versions of SVE.`);

		//Fast pipelined Native C++20 / OpenCL GPU path (zero worker_threads RAM duplication, overlapped sharp I/O)
		let has_fast_accel = (options.use_gpu !== false && GeoPNG.gpu && ((GeoPNG.native && GeoPNG.native.isAvailable()) || GeoPNG.gpu.isAvailable()) && typeof GeoPNG.gpu.convertF32ToU32RGBA === "function" && typeof GeoPNG.loadRawRGBAAsync === "function");
		if (has_fast_accel) {
			if (typeof GeoPNG.applyBackgroundProcessPriority === "function") GeoPNG.applyBackgroundProcessPriority();
			if (!fs.existsSync(this.intermediate_rasters_geopng_int32))
				fs.mkdirSync(this.intermediate_rasters_geopng_int32, { recursive: true });
			let pipeline_conc = (GeoPNG.compute_limits && GeoPNG.compute_limits.cpu && GeoPNG.compute_limits.cpu.pipeline_concurrency) ?
				Number(GeoPNG.compute_limits.cpu.pipeline_concurrency) : 4;

			return await GeoPNG.processTimeseriesParallel({
				concurrency: Math.min(options.concurrency || pipeline_conc, pipeline_conc),
				items: hyde_years,
				name: "population_Substrata D_convertToGeoPNG_int32 [Accel]",
				use_workers: false,
				handler: async (year) => {
					let local_input_path = `${this.intermediate_rasters_interpolated}popc_${year}.png`;
					let local_output_path = `${this.intermediate_rasters_geopng_int32}popc_${year}.png`;
					if (!fs.existsSync(local_input_path))
						local_input_path = `${this.intermediate_rasters_scaled_to_global}popc_${year}.png`;
					if (!fs.existsSync(local_input_path)) return;

					let raw = await GeoPNG.loadRawRGBAAsync(local_input_path);
					if (!raw) return;
					let rounding_method = (year < 1600) ? "ceil" : "round";
					let conv = await GeoPNG.gpu.convertF32ToU32RGBA(raw.data, rounding_method);
					if (conv) {
						await GeoPNG.saveRawRGBAAsync({
							data: conv,
							file_path: local_output_path,
							height: raw.height,
							width: raw.width
						});
					}
				}
			});
		}

		//Return statement
		return await GeoPNG.processTimeseriesParallel({
			concurrency: options.concurrency || 8,
			items: hyde_years,
			name: "population_Substrata D_convertToGeoPNG_int32",
			task_generator: (year) => {
				let local_input_path = `${this.intermediate_rasters_interpolated}popc_${year}.png`;
				let local_output_path = `${this.intermediate_rasters_geopng_int32}popc_${year}.png`;
				if (!fs.existsSync(local_input_path))
					local_input_path = `${this.intermediate_rasters_scaled_to_global}popc_${year}.png`;
				if (!fs.existsSync(local_input_path)) return;
				if (!fs.existsSync(local_input_path)) return null;

				let rounding_method = (year < 1600) ? "ceil" : "round";

				return {
					type: "convert_to_int32",
					input_path: local_input_path,
					output_path: local_output_path,
					rounding_method: rounding_method
				};
			},
			handler: async (year) => {
				let local_input_path = `${this.intermediate_rasters_interpolated}popc_${year}.png`;
				let local_output_path = `${this.intermediate_rasters_geopng_int32}popc_${year}.png`;
				if (!fs.existsSync(local_input_path))
					local_input_path = `${this.intermediate_rasters_scaled_to_global}popc_${year}.png`;
				if (!fs.existsSync(local_input_path)) return;
				if (!fs.existsSync(local_input_path)) return null;

				let current_raster = GeoPNG.loadNumberRasterImage(local_input_path, {
					format: "float32"
				});
				let rounding_method = (year < 1600) ? "ceil" : "round";

				GeoPNG.saveNumberRasterImage({
					file_path: local_output_path,
					format: "int32",
					height: 2160,
					width: 4320,
					function: (local_index) => Math[rounding_method](current_raster.data[local_index])
				});
			}
		});
	}
	
	static async processRasters (arg0_options) {
		//Convert from parameters
		let options = (arg0_options) ? arg0_options : {};
		
		//Initialise options
		if (!options.exclude) options.exclude = [];
		
		//1. Remove outliers for HYDE
		if (!options.exclude.includes("A")) await this.A_removeOutliersForHYDE(options);
		//2. Handle continental regions, i.e. Northern America; Statista regions
		if (!options.exclude.includes("B2")) await this.B_scaleProcessedHYDEToStatistaRegions(options);
		if (!options.exclude.includes("B3")) {
			if (typeof ViscountSubstrataPipeline === "undefined" && typeof require !== "undefined")
				try { require(path.join(__dirname, "../population_Substrata.viscount/ViscountSubstrataPipeline.js")); } catch (e) {}
			if (typeof ViscountSubstrataPipeline !== "undefined") {
				await ViscountSubstrataPipeline.processRasters(options);
			} else {
				if (typeof population_Substrata_russia === "undefined" && typeof require !== "undefined")
					try { require(path.join(__dirname, "../population_Substrata.russia/population_Substrata_russia.js")); } catch (e) {}
				if (typeof population_Substrata_russia !== "undefined")
					await population_Substrata_russia.processRasters(options);
			}
		}
		//3. Scale processed outliers to global population
		if (!options.exclude.includes("C")) {
			await this.C_scaleProcessedHYDEToGlobal(options);
			if (options.exclude.includes("D")) {
				if (typeof ViscountSubstrataPipeline !== "undefined" && typeof ViscountSubstrataPipeline.E_preserveAllViscountDomainsInGlobalRasters === "function")
					ViscountSubstrataPipeline.E_preserveAllViscountDomainsInGlobalRasters(options);
				else if (typeof population_Substrata_russia !== "undefined" && typeof population_Substrata_russia.E_preserveDomainInGHSLInterpolatedRasters === "function")
					population_Substrata_russia.E_preserveDomainInGHSLInterpolatedRasters(options);
			}
		}
		//4. Conversion to int32 for backwards compatibility
		if (!options.exclude.includes("D")) {
			await this.D_interpolateToGHSL(options);
			if (typeof ViscountSubstrataPipeline !== "undefined" && typeof ViscountSubstrataPipeline.E_preserveAllViscountDomainsInGlobalRasters === "function")
				ViscountSubstrataPipeline.E_preserveAllViscountDomainsInGlobalRasters(options);
			else if (typeof population_Substrata_russia !== "undefined" && typeof population_Substrata_russia.E_preserveDomainInGHSLInterpolatedRasters === "function")
				population_Substrata_russia.E_preserveDomainInGHSLInterpolatedRasters(options);
			await this.D_convertToGeoPNG_int32(options);
		}
	}
};