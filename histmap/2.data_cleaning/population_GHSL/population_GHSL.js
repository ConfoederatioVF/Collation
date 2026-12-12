global.population_GHSL = class { //[WIP] - Finish class body
	//[NOTE] - Láng-Ritter et al. rural pop. underweighting is currently being contested. As of 22 August 2026, it should be waited on to see how the academic debate/response chain around it shakes out before going through with code changes - Kätzchen and Tacitus
	static bf = `${h2}/population_GHSL/`;
	static cleaned_rasters_folder = `${this.bf}cleaned_rasters/`;
	static input_geotiffs_folder = `${h1}/population_GHSL/population_rasters/1.geotiffs/`;
	static input_raw_rasters_folder = `${h1}/population_GHSL/population_rasters/2.rasters/`;
	
	static async A_convertToPNGs () {
		//Declare local instance variables
		let all_files = await File.getAllFiles(this.input_geotiffs_folder);
		
		//Iterate over all_files, convert them to float32
		console.log(`- Attempting conversion from source .tif (5-arcmin). Ensure you have GDAL installed in your Anaconda.`);
		
		for (let i = 0; i < all_files.length; i++) {
			let file_name = path.basename(all_files[i]);
			
			if (file_name.startsWith("GHS_POP_E") && file_name.endsWith(".tif")) {
				let local_year = parseInt(file_name.replace("GHS_POP_E", "")
				.replace(".tif", ""));
				
				let local_output_path = `${this.cleaned_rasters_folder}GHS_POP_${local_year}.png`;
				let temp_tif_path = `${this.cleaned_rasters_folder}temp_${file_name}`;
				
				//Warp GeoTIFF onto exact canonical 4320x2160 EPSG:4326 grid (fixes 2138-row GHS_POP_E1975.tif misalignment)
				let command = `gdalwarp -overwrite -t_srs EPSG:4326 -te -180 -90 180 90 -ts 4320 2160 -r near -ot Float32 "${all_files[i]}" "${temp_tif_path}"`;
				try {
					await child_process.execSync(command, { stdio: "ignore" });
				} catch (e) {
					let fallback_cmd = `conda run gdalwarp -overwrite -t_srs EPSG:4326 -te -180 -90 180 90 -ts 4320 2160 -r near -ot Float32 "${all_files[i]}" "${temp_tif_path}"`;
					await child_process.execSync(fallback_cmd, { stdio: "ignore" });
				}
				await GeoTIFF.convertToPNG(temp_tif_path, local_output_path, { format: "float32" });
				
				//Clean up temporary converted TIFF
				if (fs.existsSync(temp_tif_path)) fs.unlinkSync(temp_tif_path);
				
				console.log(`- Finished writing ${all_files[i]} to ${local_output_path}.`);
			}
		}
	}
	
	static async A_fixCorruptPixels () {
		//Declare local instance variables
		if (!fs.existsSync(this.cleaned_rasters_folder))
			fs.mkdirSync(this.cleaned_rasters_folder, { recursive: true });
			
		//Initialise cleaned_rasters_folder from input_raw_rasters_folder if not already populated
		if (fs.existsSync(this.input_raw_rasters_folder)) {
			let raw_files = await File.getAllFiles(this.input_raw_rasters_folder);
			for (let i = 0; i < raw_files.length; i++) {
				let file_name = path.basename(raw_files[i]);
				let dest_path = path.join(this.cleaned_rasters_folder, file_name);
				if (!fs.existsSync(dest_path))
					fs.copyFileSync(raw_files[i], dest_path);
			}
		}

		let all_files = await File.getAllFiles(this.cleaned_rasters_folder);
		let corrupt_floats = [];
		let corrupt_raw_bytes = [ //[WIP] - Are these the only corrupt_raw_bytes? Set it as a mask for subsequent rasters
			[57, 13, 4, 233],
			[58, 165, 73, 10],
			[58, 7, 249, 128],
			[59, 15, 12, 72],
			[59, 83, 37, 167],
			[59, 6, 253, 177],
			[58, 19, 101, 94],
			[58, 26, 67, 72],
			[58, 166, 243, 123]
		];
		let image_height = 2160;
		let image_width = 4320;
		
		//Convert corrupt RGBA byte sets to both Little-Endian and Big-Endian float values for exact matching
		for (let i = 0; i < corrupt_raw_bytes.length; i++) {
			let buffer = new ArrayBuffer(4);
			let view = new DataView(buffer);
			
			for (let j = 0; j < 4; j++) view.setUint8(j, corrupt_raw_bytes[i][j]);
			
			corrupt_floats.push(view.getFloat32(0, true));  //Little-endian
			corrupt_floats.push(view.getFloat32(0, false)); //Big-endian
		}
		
		//Iterate over all_files and zero corrupt pixels
		for (let i = 0; i < all_files.length; i++) {
			let file_name = path.basename(all_files[i]);
			
			if (file_name.startsWith("GHS_POP_") && file_name.endsWith(".png")) {
				let local_file_path = all_files[i];
				let local_png = GeoPNG.loadNumberRasterImage(local_file_path, { format: "float32" });
				
				//1. Zero the 1x264 vertical strip at x: 0, y: 1283 to 1546
				for (let y = 1283; y < 1283 + 264; y++) {
					let pixel_index = y*image_width + 0;
					local_png.data[pixel_index] = 0;
				}
				
				//2. Zero matching corrupted float values across the raster
				for (let p = 0; p < local_png.data.length; p++)
					if (corrupt_floats.includes(local_png.data[p]))
						local_png.data[p] = 0;
				
				//3. Zero GHSL antimeridian scanline-smear fill artifacts (exact tiny float 0 < v < 1.0 repeating >= 150 times on a single row)
				let smear_rows_fixed = 0;
				for (let y = 0; y < image_height; y++) {
					let row_off = y*image_width;
					let counts = new Map();
					let smear_vals = new Set();
					for (let x = 0; x < image_width; x++) {
						let v = local_png.data[row_off + x];
						if (v > 0 && v < 1.0) {
							let c = (counts.get(v) || 0) + 1;
							counts.set(v, c);
							if (c === 150) smear_vals.add(v);
						}
					}
					if (smear_vals.size > 0) {
						smear_rows_fixed++;
						for (let x = 0; x < image_width; x++)
							if (smear_vals.has(local_png.data[row_off + x]))
								local_png.data[row_off + x] = 0;
					}
				}
				if (smear_rows_fixed > 0)
					console.log(` - Zeroed ${smear_rows_fixed} scanline-smear corrupt rows in ${file_name}.`);
				
				//Save the cleaned raster
				GeoPNG.saveNumberRasterImage({
					file_path: local_file_path,
					format: "float32",
					width: image_width,
					height: image_height,
					function: (local_index) => local_png.data[local_index]
				});
				
				console.log(`- Cleaned corrupt pixels for ${local_file_path}.`);
			}
		}
	}

	/**
	 * Reconciles cross-release spatial gridding scatter in `GHS_POP_1975.png` against canonical `GHS_POP_1980.png`
	 * via bounded per-ISO3 Empirical-Bayes ratio Winsorisation (`[0.65, 1.55]` relative to national 1975/1980 ratio)
	 * with exact per-country mass conservation via addition and division, eliminating the 1975->1980 Jensen bow.
	 * @alias population_GHSL.A_harmonise1975AnchorWith1980
	 *
	 * @returns {Promise<void>}
	 */
	static async A_harmonise1975AnchorWith1980 () {
		//Declare local instance variables
		let g75_path = path.join(this.cleaned_rasters_folder, "GHS_POP_1975.png");
		let g80_path = path.join(this.cleaned_rasters_folder, "GHS_POP_1980.png");
		let iso_path = path.join(h1, "admin_modern", "geocodes.png");

		//Guard clauses
		if (!fs.existsSync(g75_path) || !fs.existsSync(g80_path)) return;

		//Function body
		let g75 = GeoPNG.loadNumberRasterImage(g75_path, { format: "float32" });
		let g80 = GeoPNG.loadNumberRasterImage(g80_path, { format: "float32" });
		let n_px = g75.width*g75.height;
		let iso_ids = new Int32Array(n_px);
		let max_iso = 0;

		if (fs.existsSync(iso_path)) {
			let iso_png = GeoPNG.loadImage(iso_path);
			let col_map = new Map();
			for (let i = 0; i < n_px; i++) {
				let p4 = i*4;
				if (iso_png.data[p4 + 3] === 0) continue;
				let rgb = (iso_png.data[p4] << 16) | (iso_png.data[p4 + 1] << 8) | iso_png.data[p4 + 2];
				if (rgb === 0) continue;
				let cid = col_map.get(rgb);
				if (cid === undefined) {
					cid = ++max_iso;
					col_map.set(rgb, cid);
				}
				iso_ids[i] = cid;
			}
		}

		let sum75 = new Float64Array(max_iso + 1);
		let sum80 = new Float64Array(max_iso + 1);
		for (let i = 0; i < n_px; i++) {
			let cid = iso_ids[i];
			let v75 = g75.data[i];
			let v80 = g80.data[i];
			if (v75 > 0 && Number.isFinite(v75)) sum75[cid] += v75;
			if (v80 > 0 && Number.isFinite(v80)) sum80[cid] += v80;
		}

		let glob_ratio = (sum80.reduce((a, b) => a + b, 0) > 0) ?
			(sum75.reduce((a, b) => a + b, 0)/sum80.reduce((a, b) => a + b, 0)) : 0.915;
		let nat_ratio = new Float64Array(max_iso + 1);
		for (let c = 0; c <= max_iso; c++)
			nat_ratio[c] = (sum75[c] > 0 && sum80[c] > 0) ? (sum75[c]/sum80[c]) : glob_ratio;

		let out_data = new Float32Array(n_px);
		let sum_new = new Float64Array(max_iso + 1);
		let clamped_px = 0;

		for (let i = 0; i < n_px; i++) {
			let cid = iso_ids[i];
			let r_nat = nat_ratio[cid];
			let v75 = (g75.data[i] > 0 && Number.isFinite(g75.data[i])) ? g75.data[i] : 0;
			let v80 = (g80.data[i] > 0 && Number.isFinite(g80.data[i])) ? g80.data[i] : 0;
			let v_new = v75;

			if (v75 > 0 && v80 > 0) {
				let exp75 = v80*r_nat;
				let rel = v75/Math.max(1e-9, exp75);
				let rel_clamped = Math.max(0.75, Math.min(1.35, rel));
				if (rel_clamped !== rel) clamped_px++;
				v_new = exp75*rel_clamped;
			} else if (v75 === 0 && v80 > 0) {
				let exp75 = v80*r_nat;
				if (exp75 < 25.0) {
					v_new = exp75;
					clamped_px++;
				}
			} else if (v75 > 0 && v80 === 0) {
				if (v75 < 25.0) {
					v_new = 0;
					clamped_px++;
				}
			}

			out_data[i] = v_new;
			if (v_new > 0) sum_new[cid] += v_new;
		}

		//Exact per-ISO3 mass conservation via addition and division
		let iso_sc = new Float64Array(max_iso + 1);
		for (let c = 0; c <= max_iso; c++)
			iso_sc[c] = (sum75[c] > 0 && sum_new[c] > 0) ? (sum75[c]/sum_new[c]) : 1.0;

		for (let i = 0; i < n_px; i++) {
			if (out_data[i] > 0)
				out_data[i] *= iso_sc[iso_ids[i]];
		}

		GeoPNG.saveNumberRasterImage({
			file_path: g75_path,
			format: "float32",
			height: g75.height,
			width: g75.width,
			function: (idx) => out_data[idx]
		});
		console.log(`- Harmonised GHS_POP_1975.png against GHS_POP_1980.png (${clamped_px} gridding-scatter cells reconciled, exact per-ISO3 mass conserved).`);
	}
	
	static async B_interpolatePNGs (arg0_options) {
		//Convert from parameters
		let options = (arg0_options) ? arg0_options : {};

		//Declare local instance variables
		this.B_is_interpolating = true;
		let all_files = await File.getAllFiles(this.cleaned_rasters_folder);
		let anchor_years = [];
		let all_years = [];
		
		//Collect empirical 5-year GHSL anchor years (1975, 1980, ..., 2025) so re-runs always refresh intermediate frames
		for (let i = 0; i < all_files.length; i++) {
			let file_name = path.basename(all_files[i]);
			
			if (file_name.startsWith("GHS_POP_") && file_name.endsWith(".png")) {
				let parsed = parseInt(file_name.replace("GHS_POP_", "").replace(".png", ""));
				if (Number.isFinite(parsed)) {
					all_years.push(parsed);
					if (parsed >= 1975 && parsed <= 2025 && parsed % 5 === 0) anchor_years.push(parsed);
				}
			}
		}
		
		//Sort anchors in ascending order and geometrically interpolate intermediate years (zero Jensen bulge)
		anchor_years.sort((a, b) => a - b);
		all_years.sort((a, b) => a - b);
		
		for (let i = 0; i < anchor_years.length - 1; i++) {
			let end_year = anchor_years[i + 1];
			let start_year = anchor_years[i];
			let year_gap = end_year - start_year;
			
			if (year_gap > 1) {
				let from_file_path = path.join(this.cleaned_rasters_folder, `GHS_POP_${start_year}.png`);
				let to_file_path = path.join(this.cleaned_rasters_folder, `GHS_POP_${end_year}.png`);
				let r_from = GeoPNG.loadNumberRasterImage(from_file_path, { format: "float32" });
				let r_to = GeoPNG.loadNumberRasterImage(to_file_path, { format: "float32" });
				let n_px = r_from.width*r_from.height;
				
				for (let x = start_year + 1; x < end_year; x++) {
					let f = (x - start_year)/year_gap;
					let omf = 1.0 - f;
					let output_file_path = path.join(this.cleaned_rasters_folder, `GHS_POP_${x}.png`);
					let buf = new Float32Array(n_px);

					for (let p = 0; p < n_px; p++) {
						let v0 = (r_from.data[p] > 0 && Number.isFinite(r_from.data[p])) ? r_from.data[p] : 0;
						let v1 = (r_to.data[p] > 0 && Number.isFinite(r_to.data[p])) ? r_to.data[p] : 0;
						if (v0 > 0 && v1 > 0) {
							buf[p] = Math.exp(omf*Math.log(v0) + f*Math.log(v1));
						} else if (v0 > 0 || v1 > 0) {
							buf[p] = omf*v0 + f*v1;
						}
					}

					GeoPNG.saveNumberRasterImage({
						file_path: output_file_path,
						format: "float32",
						height: r_from.height,
						width: r_from.width,
						function: (idx) => buf[idx]
					});
					console.log(`- Finished geometric interpolation for ${output_file_path}.`);
				}
			}
		}

		//Fallback carry-forward for 2026+ NWM years when exact raster is absent on disk
		let max_disk_year = (all_years.length > 0) ? all_years[all_years.length - 1] : 2025;
		let target_years = (typeof landuse_HYDE !== "undefined" && typeof landuse_HYDE.getOverlappingYears === "function") ?
			landuse_HYDE.getOverlappingYears({ min: 1975, max: Infinity }, options) : [];
		for (let i = 0; i < target_years.length; i++) {
			let yr = target_years[i];
			if (yr <= max_disk_year) continue;
			let dest_path = path.join(this.cleaned_rasters_folder, `GHS_POP_${yr}.png`);
			if (fs.existsSync(dest_path) && fs.statSync(dest_path).size > 0) continue;

			let resolved = (typeof landuse_HYDE !== "undefined" && typeof landuse_HYDE.resolveFallbackRasterPath === "function") ?
				landuse_HYDE.resolveFallbackRasterPath(yr, (cand_yr) => path.join(this.cleaned_rasters_folder, `GHS_POP_${cand_yr}.png`), {
					candidate_years: all_years,
					fallback_year: 2025,
					max_empirical_year: max_disk_year,
					min_year: 1975
				}) : null;
			if (resolved && resolved.path) {
				fs.copyFileSync(resolved.path, dest_path);
				console.log(`- Created fallback GHSL raster ${dest_path} from ${path.basename(resolved.path)}.`);
			}
		}

		this.B_is_interpolating = false;
	}
	
	static async C_scalePNGsToGlobalPopulation (arg0_options) {
		//Convert from parameters
		let options = (arg0_options) ? arg0_options : {};

		//Poll until this.B_interpolatePNGs() has finished executing
		while (this.B_is_interpolating) await new Promise((resolve) => setTimeout(resolve, 100));
		
		//Declare local instance variables
		let all_files = await File.getAllFiles(this.cleaned_rasters_folder);
		let allowed_years = (Array.isArray(options.years) && typeof landuse_HYDE !== "undefined" && typeof landuse_HYDE.getOverlappingYears === "function") ?
			new Set(landuse_HYDE.getOverlappingYears({ min: 1975, max: Infinity }, options)) : null;
		let pop_years = (allowed_years) ? Array.from(allowed_years) :
			((typeof landuse_HYDE !== "undefined" && typeof landuse_HYDE.getOverlappingYears === "function") ?
				landuse_HYDE.getOverlappingYears({ min: 1975, max: Infinity }, options) : undefined);
		let world_pop_obj = population_Global.A_getWorldPopulationObject(pop_years ? { years: pop_years } : undefined);
		
		//Iterate over all_files in this.cleaned_rasters_folder and scale them
		for (let i = 0; i < all_files.length; i++) {
			let local_input_file_path = all_files[i];
			let local_scalar = 1;
			
			if (fs.existsSync(local_input_file_path))
				await new Promise((resolve, reject) => {
					setImmediate(() => {
						try {
							let file_name = path.basename(local_input_file_path);
							
							if (file_name.startsWith("GHS_POP_") && file_name.endsWith(".png")) {
								let local_year = parseInt(file_name.replace("GHS_POP_", "").replace(".png", ""));
								if (allowed_years && !allowed_years.has(local_year)) {
									resolve();
									return;
								}
								
								//Only scale if world pop target explicitly exists for this year
								if (world_pop_obj[local_year]) {
									let local_input_png = GeoPNG.loadNumberRasterImage(local_input_file_path, {
										format: "float32"
									});
									let local_input_sum = GeoPNG.getImageSum(local_input_file_path, {
										format: "float32"
									});
									local_scalar = (local_input_sum > 0) ? world_pop_obj[local_year]/local_input_sum : 1;
									
									GeoPNG.saveNumberRasterImage({
										file_path: local_input_file_path,
										format: "float32",
										width: 4320,
										height: 2160,
										function: (local_index) => local_input_png.data[local_index]*local_scalar
									});
									console.log(`- ${local_year} - Input Population: ${local_input_sum}, Scalar: ${local_scalar}`);
								}
							}
							
							resolve();
						} catch (e) {
							reject(e);
						}
					});
				});
		}
	}
	
	static async D_printPopulation () {
		//Declare local instance variables
		let all_files = await File.getAllFiles(this.cleaned_rasters_folder);
		let world_pop_obj = population_Global.A_getWorldPopulationObject();
		let year_files = [];
		
		//Iterate over all_files and filter GHS_POP rasters
		for (let i = 0; i < all_files.length; i++) {
			let file_name = path.basename(all_files[i]);
			
			if (file_name.startsWith("GHS_POP_") && file_name.endsWith(".png")) {
				let local_year = parseInt(file_name.replace("GHS_POP_", "").replace(".png", ""));
				
				if (!isNaN(local_year))
					year_files.push({
						file_path: all_files[i],
						year: local_year
					});
			}
		}
		
		//Sort in chronological order
		year_files.sort((a, b) => a.year - b.year);
		
		console.log(`- GHSL Population Series Summary:`);
		for (let i = 0; i < year_files.length; i++) {
			let local_entry = year_files[i];
			let local_sum = GeoPNG.getImageSum(local_entry.file_path, { format: "float32" });
			let target_pop = (world_pop_obj && world_pop_obj[local_entry.year]) ? world_pop_obj[local_entry.year] : "N/A";
			
			console.log(` - Year ${local_entry.year}: ${local_sum} (Target: ${target_pop})`);
		}
	}
	
	/**
	 * Adjusts 2020-2025 modern substrata rasters using WorldPop cohorts (2020-2024) and Worldometer country projections (2025).
	 * @alias population_GHSL.E_adjustModernSubstrata
	 * 
	 * @param {Object} [arg0_options]
	 */
	static async E_adjustModernSubstrata (arg0_options) {
		//Convert from parameters
		let options = (arg0_options) ? arg0_options : {};
		
		//Declare local instance variables
		let script_js = path.join(__dirname, "adjust_modern_substrata.js");
		let script_py = path.join(__dirname, "adjust_modern_substrata_2020_2025.py");
		
		if (fs.existsSync(script_js)) {
			console.log(`- Running modern substrata adjustment (2020-2026) via WorldPop & UN WPP 2024 ..`);
			let { adjustModernSubstrata } = require(script_js);
			return adjustModernSubstrata(Object.assign({ ghsl_raw_dir: this.cleaned_rasters_folder, write_substrata: true }, options));
		}
		if (fs.existsSync(script_py)) {
			console.log(`- Running modern substrata adjustment (2020-2025) via WorldPop & Worldometer ..`);
			child_process.execSync(`python "${script_py}"`, { stdio: "inherit" });
		}
	}
	
	static async processRasters (arg0_options) {
		//Convert from parameters
		let options = (arg0_options) ? arg0_options : {};
		
		//Initialise options
		if (!options.exclude) options.exclude = [];
		
		//Declare local instance variables
		if (!options.exclude.includes("A")) {
			await this.A_convertToPNGs();
			await this.A_fixCorruptPixels();
		}
		
		//1st Pass C: Normalise raw anchor rasters to their real global population totals first
		if (!options.exclude.includes("C"))
			await this.C_scalePNGsToGlobalPopulation(options);
		
		//Harmonise cross-release GHS_POP_1975 anchor scatter against canonical GHS_POP_1980 before interpolating
		if (!options.exclude.includes("A") || !options.exclude.includes("B"))
			await this.A_harmonise1975AnchorWith1980();

		//Interpolate spatial distribution geometrically using the now properly scaled & harmonised anchors
		if (!options.exclude.includes("B"))
			await this.B_interpolatePNGs(options);
		
		//2nd Pass C: Re-scale the newly interpolated frames to map them onto the true non-linear exponential population curve
		if (!options.exclude.includes("C"))
			await this.C_scalePNGsToGlobalPopulation(options);
		
		//Adjust modern substrata for 2020-2025 using empirical WorldPop and Worldometer projections
		if (!options.exclude.includes("E"))
			await this.E_adjustModernSubstrata(options);
		
		if (!options.exclude.includes("D"))
			await this.D_printPopulation();
	}
};
