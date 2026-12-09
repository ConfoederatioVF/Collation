global.population_KK10LUH2 = class {
	static kk10_domain = [-6051, 1850];
	static luh2_domain = [850, 2019];
	static luh2_variables = ["c3ann", "c3nfx", "c3per", "c4ann", "c4per", "pasture", "urban"];
	
	static _cache_kk10_available_years;
	static _cache_kk10_raster_cache = {};
	static _cache_nelson_data_obj;
	static input_kk10luh2_domain = [-6051, 2019];
	static input_luh2_folder = `${h1}/population_KK10LUH2/LUH2/`;
	static input_kk10_folder = `${h1}/population_KK10LUH2/KK10/`;
	static input_nelson_json = `${h2}/population_KK10LUH2/config/nelson_data.json5`;
	static input_nelson_raster = `${h2}/population_KK10LUH2/config/nelson_regions.png`;
	static input_owid_csv = `${h2}/population_KK10LUH2/config/owid_data.csv`;
	static input_owid_domain = [1800, 2026];
	static input_owid_json = `${h2}/population_KK10LUH2/config/owid_colourmap.json5`;
	static input_owid_raster = `${h2}/population_KK10LUH2/config/owid_continents.png`;
	static intermediate_luh2_rasters = `${h2}/population_KK10LUH2/rasters_LUH2_anthropogenic_mean/`;
	static intermediate_kk10_luh2_greyscale_rasters = `${h2}/population_KK10LUH2/rasters_KK10LUH2_greyscale/`;
	static intermediate_kk10_luh2_alcc_rasters = `${h2}/population_KK10LUH2/rasters_KK10LUH2_alcc_km2/`;
	static intermediate_kk10_luh2_rasters = `${h2}/population_KK10LUH2/rasters_KK10LUH2/`;
	static intermediate_kk10_luh2_regional_rasters = `${h2}/population_KK10LUH2/rasters_KK10LUH2_1._regional_scaling/`;
	static output_kk10_luh2_global_rasters = `${h2}/population_KK10LUH2/rasters_KK10LUH2_2._global_scaling/`;

	/**
	 * Loads or linearly interpolates a raw KK10 raster for `arg0_year` across available KK10 keyframes.
	 * Prevents BCE non-millennial centuries (`-5900..-100`) from failing `copyFileSync` and falling back to 2018 AD.
	 * @alias population_KK10LUH2._loadKK10RasterForYear
	 *
	 * @param {number} arg0_year
	 *
	 * @returns {Object|null}
	 */
	static _loadKK10RasterForYear (arg0_year) {
		//Convert from parameters
		let year = parseInt(arg0_year);

		//Declare local instance variables
		let exact_path = `${this.input_kk10_folder}KK10_${year}.png`;
		if (fs.existsSync(exact_path))
			return GeoPNG.loadNumberRasterImage(exact_path, { format: "float32" });

		if (!this._cache_kk10_available_years) {
			let yrs = [];
			if (fs.existsSync(this.input_kk10_folder)) {
				let files = fs.readdirSync(this.input_kk10_folder);
				for (let i = 0; i < files.length; i++) {
					let m = files[i].match(/^KK10_(-?\d+)\.png$/);
					if (m) yrs.push(parseInt(m[1]));
				}
			}
			yrs.sort((a, b) => a - b);
			this._cache_kk10_available_years = yrs;
		}

		let avail = this._cache_kk10_available_years;
		if (avail.length === 0) return null;

		let y0 = avail[0];
		let y1 = avail[avail.length - 1];
		if (year <= y0) {
			y1 = y0;
		} else if (year >= y1) {
			y0 = y1;
		} else {
			for (let i = 0; i < avail.length - 1; i++)
				if (year >= avail[i] && year <= avail[i + 1]) {
					y0 = avail[i];
					y1 = avail[i + 1];
					break;
				}
		}

		let loadCached = (y) => {
			if (!this._cache_kk10_raster_cache[y]) {
				let p = `${this.input_kk10_folder}KK10_${y}.png`;
				if (fs.existsSync(p)) {
					let cached_keys = Object.keys(this._cache_kk10_raster_cache);
					for (let k_i = 0; k_i < cached_keys.length; k_i++) {
						let ck = cached_keys[k_i];
						if (ck !== String(y0) && ck !== String(y1))
							delete this._cache_kk10_raster_cache[ck];
					}
					this._cache_kk10_raster_cache[y] = GeoPNG.loadNumberRasterImage(p, { format: "float32" });
				}
			}
			return this._cache_kk10_raster_cache[y] || null;
		};

		let r0 = loadCached(y0);
		if (y0 === y1 || !r0) return r0;
		let r1 = loadCached(y1);
		if (!r1) return r0;

		let t = (year - y0)/(y1 - y0);
		let out_data = new Float32Array(r0.data.length);
		for (let i = 0; i < out_data.length; i++) {
			let v = (1 - t)*r0.data[i] + t*r1.data[i];
			out_data[i] = (v > 0) ? v : 0;
		}

		//Return statement
		return { data: out_data, height: r0.height, width: r0.width };
	}
	
	static async A_getNelsonDataObject () {
		//Internal guard clause if _cache_nslon_data_obj is already defined
		if (this._cache_nelson_data_obj) return this._cache_nelson_data_obj;
		
		//Declare local instance variables
		let nelson_data_obj = JSON5.parse(fs.readFileSync(this.input_nelson_json, "utf8"));
		this._cache_nelson_data_obj = nelson_data_obj;
		
		//Return statement
		return nelson_data_obj;
	}
	
	static async A_averageLUH2Rasters (arg0_options) {
		//Convert from parameters
		let options = (arg0_options) ? arg0_options : {};
		let overwrite = (options.overwrite !== undefined) ? options.overwrite : true;

		//Declare local instance variables
		let hyde_years = landuse_HYDE.getOverlappingYears({ min: this.luh2_domain[0], max: this.luh2_domain[1] }, options);
		if (hyde_years.length === 0) return;
		
		//Iterate over all overlapping hyde_years in this.luh2_domain
		for (let idx = 0; idx < hyde_years.length; idx++) try {
			let i = hyde_years[idx];
			let local_output_path = `${this.intermediate_luh2_rasters}LUH2_${i}.png`;
			if (!overwrite && GeoPNG.isValidOutputRaster(local_output_path)) continue;
			let luh2_images = {};
			let luh2_stocks = this.luh2_variables;
			let missing_stock = false;
			
			for (let x = 0; x < luh2_stocks.length; x++) try {
				let local_input_path = `${this.input_luh2_folder}${luh2_stocks[x]}/LUH2_${luh2_stocks[x]}_${i}.png`;
				if (!fs.existsSync(local_input_path)) {
					missing_stock = true;
					break;
				}
				
				luh2_images[luh2_stocks[x]] = GeoPNG.loadNumberRasterImage(local_input_path, { 
					format: "float32" 
				});
			} catch (e) { console.error(e); missing_stock = true; break; }
			if (missing_stock || !luh2_images[luh2_stocks[0]]) continue;
				
				console.log(`- Summing LUH2 land use rasters for ${i} ..`);
				GeoPNG.saveNumberRasterImage({
					file_path: local_output_path,
					filterType: 4,
					format: "float32",
					
					height: luh2_images[luh2_stocks[0]].height,
					width: luh2_images[luh2_stocks[0]].width,
					function: function (arg0_index) {
						//Convert from parameters
						let index = arg0_index;
						
						//Declare local instance variables
						let local_sum = 0;
						
						//Sum all disjoint luh2 land use categories
						for (let x = 0; x < luh2_stocks.length; x++) {
							let local_value = luh2_images[luh2_stocks[x]].data[index];
							
							local_sum += local_value;
						}
						
						//Return statement
						return Math.min(1, Math.max(0, local_sum));
					}
				});
				
				luh2_images = null;
				await new Promise(resolve => setImmediate(resolve));
				let gc_func = (typeof global !== "undefined" && global.gc) || (typeof window !== "undefined" && window.gc) || (typeof gc !== "undefined" && gc);
				if (gc_func) gc_func();
			} catch (e) { console.error(e); }
	}
	
	static async B_generateKK10LUH2Rasters (arg0_options) {
		//Convert from parameters
		let options = (arg0_options) ? arg0_options : {};
		let overwrite = (options.overwrite !== undefined) ? options.overwrite : true;

		//Declare local instance variables
		let hyde_years = landuse_HYDE.getOverlappingYears({
			min: Math.min(this.kk10_domain[0], this.luh2_domain[0]),
			max: Math.max(this.kk10_domain[1], this.luh2_domain[1])
		}, options);
		if (hyde_years.length === 0) return;
		
		//Iterate over all overlapping hyde_years
		for (let i = 0; i < hyde_years.length; i++) try {
			let in_luh2_domain = (hyde_years[i] >= this.luh2_domain[0] && hyde_years[i] <= this.luh2_domain[1]);
			let in_kk10_domain = (hyde_years[i] >= this.kk10_domain[0] && hyde_years[i] <= this.kk10_domain[1]);
			let output_file_path = `${this.intermediate_kk10_luh2_greyscale_rasters}KK10LUH2_${hyde_years[i]}.png`;
			if (!overwrite && GeoPNG.isValidOutputRaster(output_file_path)) continue;
			
			if (in_luh2_domain || in_kk10_domain) {
				//1. If this is an intersection of both the luh2_domain and kk10_domain; average rasters
				let luh2_file_path = `${this.intermediate_luh2_rasters}LUH2_${hyde_years[i]}.png`;
				let kk10_file_path = `${this.input_kk10_folder}KK10_${hyde_years[i]}.png`;
				
				if (in_luh2_domain && in_kk10_domain) {
					let luh2_image = fs.existsSync(luh2_file_path) ? GeoPNG.loadNumberRasterImage(luh2_file_path, { 
						format: "float32" 
					}) : null;
					let kk10_image = this._loadKK10RasterForYear(hyde_years[i]);
					
					if (luh2_image && kk10_image) {
						console.log(`- Averaging KK10 and LUH2 for ${hyde_years[i]} ..`);
						GeoPNG.saveNumberRasterImage({
							file_path: output_file_path,
							filterType: 4,
							format: "float32",
							
							height: luh2_image.height,
							width: luh2_image.width,
							function: function (arg0_index) {
								//Convert from parameters
								let index = arg0_index;
								
								//Return statement
								return (kk10_image.data[index] + luh2_image.data[index])/2;
							}
						});
					}
					
					luh2_image = null;
					kk10_image = null;
					console.log(`- File written to ${output_file_path}.`);
				} else if (in_kk10_domain && !in_luh2_domain) {
					//2. If this is of only the kk10_domain; copy exact or save interpolated KK10 raster
					if (fs.existsSync(kk10_file_path)) {
						fs.copyFileSync(kk10_file_path, output_file_path);
					} else {
						let kk10_interp = this._loadKK10RasterForYear(hyde_years[i]);
						if (kk10_interp) {
							console.log(`- Interpolating KK10 for ${hyde_years[i]} ..`);
							GeoPNG.saveNumberRasterImage({
								file_path: output_file_path,
								filterType: 4,
								format: "float32",
								height: kk10_interp.height,
								width: kk10_interp.width,
								function: function (arg0_index) {
									return kk10_interp.data[arg0_index];
								}
							});
						}
					}
				} else if (in_luh2_domain && !in_kk10_domain) {
					//3. If this is of only the luh2_domain; merely copy the luh2 raster to its destination
					fs.copyFileSync(luh2_file_path, output_file_path);
				}
			}
			
			await new Promise(resolve => setImmediate(resolve));
			let gc_func = (typeof global !== "undefined" && global.gc) || (typeof window !== "undefined" && window.gc) || (typeof gc !== "undefined" && gc);
			if (gc_func) gc_func();
		} catch (e) { console.error(e); }
		this._cache_kk10_raster_cache = {};
	}
	
	static async B2_generateALCCAreaRasters (arg0_options) {
		//Convert from parameters
		let options = (arg0_options) ? arg0_options : {};
		let overwrite = (options.overwrite !== undefined) ? options.overwrite : true;

		//Declare local instance variables
		let hyde_years = landuse_HYDE.getOverlappingYears({
			min: this.input_kk10luh2_domain[0],
			max: this.input_kk10luh2_domain[1]
		}, options);
		if (hyde_years.length === 0) return;

		//Iterate over all overlapping years in KK10LUH2 domain using epoch-dynamic Hollinger land area (float32 > 0)
		for (let i = 0; i < hyde_years.length; i++) try {
			let year = hyde_years[i];
			let output_file_path = `${this.intermediate_kk10_luh2_alcc_rasters}KK10LUH2_${year}.png`;
			if (!overwrite && GeoPNG.isValidOutputRaster(output_file_path)) continue;
			let land_area_raster = landuse_Hollinger.loadLandAreaGrid(year);
			let input_file_path = `${this.intermediate_kk10_luh2_greyscale_rasters}KK10LUH2_${year}.png`;
			
			if (fs.existsSync(input_file_path) && land_area_raster) {
				let fraction_raster = GeoPNG.loadNumberRasterImage(input_file_path, {
					format: "float32"
				});
				
				console.log(`- Computing ALCC km^2/cell for ${year} ..`);
				GeoPNG.saveNumberRasterImage({
					file_path: output_file_path,
					filterType: 4,
					format: "float32",
					height: fraction_raster.height,
					width: fraction_raster.width,
					function: function (arg0_index) {
						//Convert from parameters
						let index = arg0_index;
						let cell_area = land_area_raster.data[index];
						let fraction_val = fraction_raster.data[index];
						
						//Return statement
						if (cell_area <= 0 || fraction_val <= 0) return 0;
						return fraction_val*cell_area;
					}
				});
				
				fraction_raster = null;
			}
			
			await new Promise(resolve => setImmediate(resolve));
			let gc_func = (typeof global !== "undefined" && global.gc) || (typeof window !== "undefined" && window.gc) || (typeof gc !== "undefined" && gc);
			if (gc_func) gc_func();
		} catch (e) { console.error(e); }
		this._cache_kk10_raster_cache = {};
	}
	
	static async C_convertKK10LUH2RastersToRGBA (arg0_options) {
		//Convert from parameters
		let options = (arg0_options) ? arg0_options : {};
		let overwrite = (options.overwrite !== undefined) ? options.overwrite : true;
		
		//Initialise options
		if (!options.fallback_mode) options.fallback_mode = "kk10luh2_domain";
		
		//Declare local instance variables
		let hyde_years = landuse_HYDE.getOverlappingYears(null, options);
		if (hyde_years.length === 0) return;
		let world_pop_obj = population_Global.A_getWorldPopulationObject({ ...options, years: hyde_years });
		
		//Iterate over all hyde_years and check if the corresponding raster file exists
		for (let i = 0; i < hyde_years.length; i++) {
			let input_file_path = `${this.intermediate_kk10_luh2_greyscale_rasters}KK10LUH2_${hyde_years[i]}.png`;
			let output_file_path = `${this.intermediate_kk10_luh2_rasters}KK10LUH2_${hyde_years[i]}.png`;
			if (!overwrite && GeoPNG.isValidOutputRaster(output_file_path)) continue;
			
			//Fallback handling
			if (!fs.existsSync(input_file_path)) 
				if (options.fallback_mode === "kk10luh2_domain") {
					let fallback_year = (hyde_years[i] < this.input_kk10luh2_domain[0]) ?
						this.input_kk10luh2_domain[0] : this.input_kk10luh2_domain[1];
					input_file_path = `${this.intermediate_kk10_luh2_greyscale_rasters}KK10LUH2_${fallback_year}.png`;
				} else {
					//Simply copy over the original HYDE raster otherwise
					let hyde_file_path = `${landuse_HYDE.intermediate_rasters_scaled_to_global}popc_${hyde_years[i]}.png`;
					
					if (fs.existsSync(hyde_file_path)) {
						let mcevedy_tag = (typeof landuse_HYDE !== "undefined" && typeof landuse_HYDE.isMcEvedyEnabled === "function" && landuse_HYDE.isMcEvedyEnabled(options)) ? "HYDE-McEvedy" : "HYDE";
						console.log(`- Copying ${mcevedy_tag} for GeoPNG for ${hyde_years[i]} ..`);
						fs.copyFileSync(hyde_file_path, output_file_path);
					} else {
						console.warn(`[population_KK10LUH2] Missing fallback HYDE raster for ${hyde_years[i]}: ${hyde_file_path}`);
					}
					continue;
				}
			
			//Regular non-fallback handling
			if (fs.existsSync(input_file_path)) {
				let local_raster = GeoPNG.loadNumberRasterImage(input_file_path, { format: "float32" });
				let raster_sum = 0;
				for (let x = 0; x < local_raster.data.length; x++) raster_sum += local_raster.data[x];
				let local_world_pop = world_pop_obj[hyde_years[i]];
				if (!Number.isFinite(local_world_pop) || local_world_pop <= 0) {
					console.error(`[population_KK10LUH2] Invalid world_pop_obj for ${hyde_years[i]}: ${local_world_pop}`);
					continue;
				}
				let population_per_pixel = (raster_sum > 0) ? local_world_pop/raster_sum : 0;
				
				console.log(`- Calibrating KK10LUH2 float32 GeoPNG for ${hyde_years[i]} ..`);
				GeoPNG.saveNumberRasterImage({
					file_path: output_file_path,
					filterType: 4,
					format: "float32",
					height: local_raster.height,
					width: local_raster.width,
					function: function (arg0_index) {
						//Return statement
						return local_raster.data[arg0_index]*population_per_pixel;
					}
				});
				
				local_raster = null;
			}
			
			await new Promise(resolve => setImmediate(resolve));
			let gc_func = (typeof global !== "undefined" && global.gc) || (typeof window !== "undefined" && window.gc) || (typeof gc !== "undefined" && gc);
			if (gc_func) gc_func();
		}
	}
	
	static async D_scaleKK10LUH2RastersToHYDE (arg0_options) {
		//Convert from parameters
		let options = (arg0_options) ? arg0_options : {};
		let overwrite = (options.overwrite !== undefined) ? options.overwrite : true;

		//Declare local instance variables
		let hyde_years = landuse_HYDE.getOverlappingYears(null, options);
		if (hyde_years.length === 0) return;
		let nelson_obj = structuredClone(await this.A_getNelsonDataObject());
		let nelson_png = GeoPNG.loadImage(this.input_nelson_raster);
		
		//Iterate over all hyde_years and fetch the sum per Nelson region
		for (let i = 0; i < hyde_years.length; i++) {
			let hyde_file_path = `${landuse_HYDE.intermediate_rasters_scaled_to_global}popc_${hyde_years[i]}.png`;
			let kk10_file_path = `${this.intermediate_kk10_luh2_rasters}KK10LUH2_${hyde_years[i]}.png`;
			let reg_output_path = `${this.intermediate_kk10_luh2_regional_rasters}popc_${hyde_years[i]}.png`;
			if (!overwrite && GeoPNG.isValidOutputRaster(reg_output_path)) continue;

			if (!fs.existsSync(kk10_file_path)) continue;
			if (!fs.existsSync(hyde_file_path)) {
				console.warn(`[population_KK10LUH2] Missing HYDE regional anchor for ${hyde_years[i]} (${hyde_file_path}); preserving unscaled KK10LUH2 raster.`);
				fs.copyFileSync(kk10_file_path, reg_output_path);
				continue;
			}
			let local_regions_obj = {};
			
			Object.iterate(nelson_obj.regions, (local_key, local_value) => {
				if (local_value?.colour)
					local_regions_obj[local_value.colour.join(",")] = {
						name: local_key,
						HYDE_population: 0,
						KK10LUH2_population: 0,
						scalar: 1
					};
			});
			
			//Fetch .HYDE_population for all regions
			if (fs.existsSync(hyde_file_path)) {
				let hyde_raster = GeoPNG.loadNumberRasterImage(hyde_file_path, { format: "float32" });
				for (let x = 0; x < hyde_raster.data.length; x++) {
					let val = hyde_raster.data[x];
					if (val > 0) {
						let byte_index = x*4;
						let local_key = [
							nelson_png.data[byte_index],
							nelson_png.data[byte_index + 1],
							nelson_png.data[byte_index + 2]
						].join(",");
						let local_region = local_regions_obj[local_key];
						if (local_region) local_region.HYDE_population += val;
					}
				}
				hyde_raster = null;
			}
			
			//Fetch .KK10LUH2_population for all regions and scale
			if (fs.existsSync(kk10_file_path)) {
				let local_input_png = GeoPNG.loadNumberRasterImage(kk10_file_path, {
					format: "float32"
				});
				
				for (let x = 0; x < local_input_png.data.length; x++) {
					let val = local_input_png.data[x];
					if (val > 0) {
						let byte_index = x*4;
						let local_key = [
							nelson_png.data[byte_index],
							nelson_png.data[byte_index + 1],
							nelson_png.data[byte_index + 2]
						].join(",");
						let local_region = local_regions_obj[local_key];
						if (local_region) local_region.KK10LUH2_population += val;
					}
				}
				
				//Calculate scalars
				Object.iterate(local_regions_obj, (local_key, local_value) => {
					local_value.scalar = (local_value.HYDE_population > 0 && local_value.KK10LUH2_population > 0) ?
						Math.returnSafeNumber(local_value.HYDE_population/local_value.KK10LUH2_population, 1) : 1;
				});
				
				GeoPNG.saveNumberRasterImage({
					file_path: `${this.intermediate_kk10_luh2_regional_rasters}popc_${hyde_years[i]}.png`,
					filterType: 4,
					format: "float32",
					width: 4320,
					height: 2160,
					function: (local_index) => {
						let byte_index = local_index*4;
						let local_key = [
							nelson_png.data[byte_index],
							nelson_png.data[byte_index + 1],
							nelson_png.data[byte_index + 2]
						].join(",");
						let local_region = local_regions_obj[local_key];
						let local_value = local_input_png.data[local_index];
						
						//Return statement
						if (local_region?.scalar !== undefined)
							return local_value*local_region.scalar;
						return local_value;
					}
				});
				
				console.log(`- Finished scaling KK10LUH2 ${hyde_years[i]} to regional HYDE aggregates ..`);
				local_input_png = null;
			}
			
			local_regions_obj = null;
			
			//Force a yield, perform GC
			await new Promise(resolve => setImmediate(resolve));
			let gc_func = (typeof global !== "undefined" && global.gc) || (typeof window !== "undefined" && window.gc) || (typeof gc !== "undefined" && gc);
			if (gc_func) gc_func();
		}
	}
	
	static async E_getOWIDDataObject () {
		//Declare local instance variables
		let owid_colours_obj = {};
		let owid_colourmap = JSON5.parse(fs.readFileSync(this.input_owid_json, "utf8"));
		let owid_obj = File.loadCSVAsJSON(this.input_owid_csv, { mode: "vertical" });
		
		//Iterate over all regions
		Object.iterate(owid_obj, (local_key, local_value) => {
			//Delete .Code, map years and population to numbers
			delete local_value["Code"];
			local_value["Year"] = local_value["Year"].map(Number);
			local_value["Population (historical)"] = local_value["Population (historical)"].map(Number);
			
			//Set local_region.key
			local_value.key = local_key;
			
			if (owid_colourmap[local_key])
				local_value.colour = owid_colourmap[local_key].colour;
			if (local_value.colour)
				owid_colours_obj[local_value.colour.join(",")] = local_value;
		});
		
		//Process .Year, .Population arrays into objects
		Object.iterate(owid_obj, (local_key, local_value) => {
			//Set .population object
			let local_population = {};
			
			//Iterate over all .Year elements
			console.log(local_key, local_value)
			if (local_value?.Year)
				for (let x = 0; x < local_value.Year.length; x++)
					local_population[local_value.Year[x]] = Math.returnSafeNumber(local_value["Population (historical)"][x]);
			
			//Delete un-necessary fields
			local_value.population = local_population;
			
			delete local_value["Population (historical)"];
			delete local_value.Year;
		});
		
		//Return statement
		return {
			...owid_obj,
			...owid_colours_obj
		};
	}
	
	static async E_scaleKK10LUH2RastersToOWID (arg0_options) {
		//Convert from parameters
		let options = (arg0_options) ? arg0_options : {};
		let overwrite = (options.overwrite !== undefined) ? options.overwrite : true;

		//Declare local instance variables
		let hyde_years = landuse_HYDE.getOverlappingYears({
			min: this.input_owid_domain[0],
			max: this.input_owid_domain[1]
		}, options);
		if (hyde_years.length === 0) return;
		let owid_obj = structuredClone(await this.E_getOWIDDataObject());
		let owid_png = GeoPNG.loadImage(this.input_owid_raster);
		
		//Iterate over all hyde_years
		for (let i = 0; i < hyde_years.length; i++) {
			//Check for valid domain
			if (!(hyde_years[i] >= this.input_owid_domain[0] && hyde_years[i] <= this.input_owid_domain[1])) continue;
			if (!overwrite && GeoPNG.isValidOutputRaster(`${this.output_kk10_luh2_global_rasters}/popc_${hyde_years[i]}.png`)) continue;
			
			//Adjust raster image to OWID/HYDE
			let local_input_file_path = `${this.intermediate_kk10_luh2_regional_rasters}popc_${hyde_years[i]}.png`;
			
			if (fs.existsSync(local_input_file_path)) {
				console.log(`- Standardising to OWID for ${hyde_years[i]} ..`);
				let local_input_raster = GeoPNG.loadNumberRasterImage(local_input_file_path, {
					format: "float32"
				});
				let local_owid_obj = {};
				let local_owid_scalars = {};
				
				//Populate local_owid_obj in a single pass without re-reading raster from disk
				for (let x = 0; x < local_input_raster.data.length; x++) {
					let val = local_input_raster.data[x];
					if (val > 0) {
						let byte_index = x*4;
						let local_colour_key = [
							owid_png.data[byte_index],
							owid_png.data[byte_index + 1],
							owid_png.data[byte_index + 2]
						].join(",");
						let local_region = owid_obj[local_colour_key];
						
						if (local_region)
							Object.modifyValue(local_owid_obj, local_colour_key, val);
					}
				}
				
				//Iterate over all_owid_regions, populate local_owid_scalars
				Object.iterate(owid_obj, (local_key, local_value) => {
					if (!local_value || !local_value.colour || !local_value.population) return;
					let local_actual_population = Math.returnSafeNumber(local_value.population[hyde_years[i]], 1);
					let local_current_population = local_owid_obj[local_key];
					
					local_owid_scalars[local_value.colour.join(",")] = Math.returnSafeNumber(local_actual_population/local_current_population, 1);
				});
				console.log(` - Local OWID object:`, local_owid_obj);
				console.log(` - Local OWID scalars:`, local_owid_scalars);
				
				GeoPNG.saveNumberRasterImage({
					file_path: `${this.intermediate_kk10_luh2_regional_rasters}popc_${hyde_years[i]}.png`,
					filterType: 4,
					format: "float32",
					height: 2160,
					width: 4320,
					function: (local_index) => {
						let byte_index = local_index*4;
						let local_colour_key = [
							owid_png.data[byte_index],
							owid_png.data[byte_index + 1],
							owid_png.data[byte_index + 2]
						].join(",");
						let local_region = owid_obj[local_colour_key];
						let local_value = local_input_raster.data[local_index];
						
						//Adjust to OWID if possible
						if (local_region) {
							local_value *= local_owid_scalars[local_colour_key];
						} else {
							local_value = 0;
						}
						
						//Return statement
						return local_value;
					}
				});
				
				local_input_raster = null;
				local_owid_obj = null;
				local_owid_scalars = null;
			} else {
				console.log(` - Could not find input raster.`);
			}
			
			//Force a yield, perform GC
			await new Promise(resolve => setImmediate(resolve));
			let gc_func = (typeof global !== "undefined" && global.gc) || (typeof window !== "undefined" && window.gc) || (typeof gc !== "undefined" && gc);
			if (gc_func) gc_func();
		}
	}
	
	//[QUARANTINE] - Duplicated code
	static async F_scaleKK10LUH2RastersToStatista (arg0_options) {
		//Convert from parameters
		let options = (arg0_options) ? arg0_options : {};
		let overwrite = (options.overwrite !== undefined) ? options.overwrite : true;

		//Ensure population_Substrata_outlier_removal dependency is loaded
		if (typeof population_Substrata_outlier_removal === "undefined") {
			let substrata_path = (global.h3) ? path.join(global.h3, "population_Substrata.outlier_removal/population_Substrata_outlier_removal.js") : "";
			if (fs.existsSync(substrata_path)) require(substrata_path);
		}
		if (typeof population_Substrata_outlier_removal === "undefined") {
			console.warn("[population_KK10LUH2] population_Substrata_outlier_removal not available, skipping Statista scaling.");
			return;
		}
		
		//Declare local instance variables
		let hyde_years = landuse_HYDE.getOverlappingYears({ min: -10000, max: 1800 }, options);
		if (hyde_years.length === 0) return;
		let regions_mask = GeoPNG.loadImage(
			population_Substrata_outlier_removal.statista_regions_raster,
		);
		let regions_map = {};
		let statista_raw = population_Substrata_outlier_removal.statista_obj;
		let statista_obj = structuredClone(
			(typeof statista_raw === "function") ? statista_raw() : statista_raw
		);
		
		let global_min_year = Infinity;
		let global_max_year = -Infinity;
		
		//1. Prepare mapping and interpolate missing years in the Statista dataset
		Object.keys(statista_obj).forEach((key) => {
			let region = statista_obj[key];
			let color_key = region.colour.join(",");
			
			let all_local_years = Object.keys(region.population)
			.map(Number)
			.sort((a, b) => a - b);
			let local_mask_domain = [
				all_local_years[0],
				all_local_years[all_local_years.length - 1],
			];
			
			if (local_mask_domain[0] < global_min_year)
				global_min_year = local_mask_domain[0];
			if (local_mask_domain[1] > global_max_year)
				global_max_year = local_mask_domain[1];
			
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
			
			regions_map[color_key] = {
				key: key,
				domain: local_mask_domain,
				...region,
			};
		});
		
		//2. Iterate over all hyde_years to apply scaling
		for (let i = 0; i < hyde_years.length; i++) {
			let year = hyde_years[i];
			if (!overwrite && GeoPNG.isValidOutputRaster(`${this.output_kk10_luh2_global_rasters}/popc_${year}.png`)) continue;
			let file_path = `${this.intermediate_kk10_luh2_regional_rasters}popc_${year}.png`;
			
			if (fs.existsSync(file_path)) {
				//Skip if year is entirely outside the Statista domain
				if (year < global_min_year || year > global_max_year) continue;
				
				console.log(`- Scaling KK10LUH2 to Statista regions for year ${year} ..`);
				let current_raster = GeoPNG.loadNumberRasterImage(file_path, { 
					format: "float32" 
				});
				let regional_sums = {};
				let regional_scalars = {};
				
				//Calculate current pixel sums per Statista region
				for (let x = 0; x < current_raster.data.length; x++) {
					let val = current_raster.data[x];
					if (val > 0) {
						let byte_index = x * 4;
						let color_key = [
							regions_mask.data[byte_index],
							regions_mask.data[byte_index + 1],
							regions_mask.data[byte_index + 2],
						].join(",");
						
						let region_match = regions_map[color_key];
						if (region_match)
							regional_sums[region_match.key] =
								(regional_sums[region_match.key] || 0) + val;
					}
				}
				
				//Calculate scalars per region based on interpolated Statista targets
				Object.keys(statista_obj).forEach((region_key) => {
					let region_data = statista_obj[region_key];
					let color_key = region_data.colour.join(",");
					let mapped_region = regions_map[color_key];
					let current_sum = regional_sums[region_key] || 0;
					
					if (year >= mapped_region.domain[0] && year <= mapped_region.domain[1]) {
						let target_pop =
							(mapped_region.population[year] || 0) * mapped_region.scalar;
						regional_scalars[region_key] =
							current_sum > 0 ? target_pop / current_sum : 1;
					} else {
						regional_scalars[region_key] = 1;
					}
				});
				
				//Apply regional scaling and overwrite the regional raster
				GeoPNG.saveNumberRasterImage({
					file_path: file_path,
					filterType: 4,
					format: "float32",
					height: current_raster.height,
					width: current_raster.width,
					function: (index) => {
						let val = current_raster.data[index];
						if (val === 0) return 0;
						
						let byte_index = index * 4;
						let color_key = [
							regions_mask.data[byte_index],
							regions_mask.data[byte_index + 1],
							regions_mask.data[byte_index + 2],
						].join(",");
						
						let region_match = regions_map[color_key];
						if (region_match)
							return val*regional_scalars[region_match.key];
						
						return val;
					},
				});
				
				current_raster = null;
				regional_sums = null;
				regional_scalars = null;
				
				//Force a yield, perform GC
				await new Promise(resolve => setImmediate(resolve));
				let gc_func = (typeof global !== "undefined" && global.gc) || (typeof window !== "undefined" && window.gc) || (typeof gc !== "undefined" && gc);
				if (gc_func) gc_func();
			}
		}
	}
	
	static async G_scaleKK10LUH2RastersToGlobal (arg0_options) {
		//Convert from parameters
		let options = (arg0_options) ? arg0_options : {};
		let overwrite = (options.overwrite !== undefined) ? options.overwrite : true;

		//Declare local instance variables
		let hyde_years = landuse_HYDE.getOverlappingYears(null, options);
		if (hyde_years.length === 0) return;
		let world_pop_obj = population_Global.A_getWorldPopulationObject({ ...options, years: hyde_years });
		
		//Iterate over all hyde_years
		for (let i = 0; i < hyde_years.length; i++) {
			let local_output_file_path = `${this.output_kk10_luh2_global_rasters}/popc_${hyde_years[i]}.png`;
			if (!overwrite && GeoPNG.isValidOutputRaster(local_output_file_path)) continue;
			let local_input_file_path = `${this.intermediate_kk10_luh2_regional_rasters}popc_${hyde_years[i]}.png`;
			let local_scalar = 1;
			
			if (fs.existsSync(local_input_file_path)) {
				let local_input_png = GeoPNG.loadNumberRasterImage(local_input_file_path, {
					format: "float32"
				});
				let local_input_sum = 0;
				for (let x = 0; x < local_input_png.data.length; x++) local_input_sum += local_input_png.data[x];
				let target_world_pop = world_pop_obj[hyde_years[i]];
				if (!Number.isFinite(target_world_pop) || target_world_pop <= 0) {
					console.error(`[population_KK10LUH2] Invalid world_pop_obj in Step G for ${hyde_years[i]}: ${target_world_pop}`);
					continue;
				}
				local_scalar = (local_input_sum > 0) ? target_world_pop/local_input_sum : 0;
				
				GeoPNG.saveNumberRasterImage({
					file_path: local_output_file_path,
					filterType: 4,
					format: "float32",
					width: 4320,
					height: 2160,
					function: (local_index) => local_input_png.data[local_index]*local_scalar
				});
				
				console.log(`- ${hyde_years[i]} - Input Population: ${local_input_sum}, Scalar: ${local_scalar}`);
				local_input_png = null;
			}
			
			await new Promise(resolve => setImmediate(resolve));
			let gc_func = (typeof global !== "undefined" && global.gc) || (typeof window !== "undefined" && window.gc) || (typeof gc !== "undefined" && gc);
			if (gc_func) gc_func();
		}
	}
	
	static async processRasters (arg0_options) {
		//Convert from parameters
		let options = (arg0_options) ? arg0_options : {};
		
		if (!options.exclude) options.exclude = [];
		
		//0. Extract raw NetCDF files to 5-arcmin float32 GeoPNGs if requested
		if (options.extract_raw || options.reextract) {
			let extractor_js = path.join(this.input_kk10_folder, "..", "extract_kk10luh2.js");
			let extractor_py = path.join(this.input_kk10_folder, "..", "extract_kk10luh2.py");
			if (fs.existsSync(extractor_js)) {
				console.log(`[population_KK10LUH2] Extracting KK10 & LUH2 (Hollinger masked) via Node ...`);
				let { extractKK10LUH2 } = require(extractor_js);
				await extractKK10LUH2({ force: Boolean(options.force || options.overwrite), years: options.years });
			} else if (fs.existsSync(extractor_py)) {
				console.log(`[population_KK10LUH2] Extracting KK10 & LUH2 from NetCDF to float32 GeoPNGs ...`);
				await Blacktraffic.Python_run(extractor_py);
			}
		}
		
		//1. Sum land use fractions from LUH2 climate model in float32
		if (!options.exclude.includes("A")) await this.A_averageLUH2Rasters(options);
		//2. Combine KK10 and LUH2 rasters in float32
		if (!options.exclude.includes("B")) await this.B_generateKK10LUH2Rasters(options);
		//2b. Generate ALCC physical area rasters (km^2/cell) for Dataview
		if (!options.exclude.includes("B2")) await this.B2_generateALCCAreaRasters(options);
		//3. Calibrate KK10LUH2 rasters to world population totals in float32
		if (!options.exclude.includes("C")) await this.C_convertKK10LUH2RastersToRGBA({
			...options,
			fallback_mode: "kk10luh2_domain"
		});
		//4. Scale KK10LUH2 to regional totals from HYDE
		if (!options.exclude.includes("D")) await this.D_scaleKK10LUH2RastersToHYDE(options);
		//5. Scale KK10LUH2 to regional totals from OWID; Statista
		if (!options.exclude.includes("E")) await this.E_scaleKK10LUH2RastersToOWID(options);
		if (!options.exclude.includes("F")) await this.F_scaleKK10LUH2RastersToStatista(options);
		
		//6. Scale KK10LUH2 to global totals
		if (!options.exclude.includes("G")) await this.G_scaleKK10LUH2RastersToGlobal(options);
	}
};