//Initialise functions
{
	if (!global.Statistics)
		/**
		 * The namespace for all UF/Statistics utility functions, typically for static methods.
		 *
		 * @namespace Statistics
		 */
		global.Statistics = {};
	
	/**
	 * LearningFramework provides unified pipelines for running regression models on images and spatial rasters
	 * across distinct learning modes (e.g. 'ols', 'multinomial_logit').
	 *
	 * @class LearningFramework
	 */
	Statistics.LearningFramework = class {
		static _predictors = (Statistics.LearningFramework && Statistics.LearningFramework._predictors) ?
			Statistics.LearningFramework._predictors :
			((Statistics._pending_predictors) ? Statistics._pending_predictors : {});

		/**
		 * Registers a custom spatial predictor handler for a model mode/type.
		 * @alias Statistics.LearningFramework.registerPredictor
		 *
		 * @param {string} arg0_mode
		 * @param {Function} arg1_handler
		 */
		static registerPredictor (arg0_mode, arg1_handler) {
			if (!arg0_mode || typeof arg1_handler !== "function") return;
			if (!this._predictors) this._predictors = {};
			this._predictors[String(arg0_mode)] = arg1_handler;
		}

		/**
		 * Checks whether a custom predictor is registered for the given mode/type.
		 * @alias Statistics.LearningFramework.hasPredictor
		 *
		 * @param {string} arg0_mode
		 *
		 * @returns {boolean}
		 */
		static hasPredictor (arg0_mode) {
			return !!(arg0_mode && this._predictors && typeof this._predictors[String(arg0_mode)] === "function");
		}

		/**
		 * Evaluates a model against a dataset of samples.
		 * @alias Statistics.LearningFramework.evaluate
		 *
		 * @param {Object|string} arg0_model - Model object or file path.
		 * @param {Object} arg1_dataset - { keys, X, Y }
		 * @param {Object} [arg2_options]
		 *  @param {string} [arg2_options.mode="ols"] - 'ols' | 'multinomial_logit'
		 *
		 * @returns {Object} Evaluation metrics.
		 */
		static evaluate (arg0_model, arg1_dataset, arg2_options) {
			//Convert from parameters
			let model_obj = File.loadJSON(arg0_model);
			let dataset = arg1_dataset;
			let options = (arg2_options) ? arg2_options : {};
			
			//Initialise options
			if (!options.mode)
				options.mode = (model_obj.type === "multinomial_logit") ? "multinomial_logit" : "ols";
			
			//Declare local instance variables
			let keys = dataset.keys;
			let X = dataset.X;
			let Y = dataset.Y;
			
			if (options.mode === "multinomial_logit")
				return Statistics.evaluateMultinomialModel(model_obj, dataset);
			
			//OLS evaluation: R^2, RMSE, MAE
			let n = X.length;
			if (n === 0) return { mae: 0, r2: 0, rmse: 0, sample_count: 0 };
			
			let coefficients = model_obj.coefficients || {};
			let sum_err_sq = 0;
			let sum_abs_err = 0;
			let sum_y = 0;
			let sum_y_sq = 0;
			
			for (let i = 0; i < n; i++) {
				let row_x = X[i];
				let actual_y = Array.isArray(Y[i]) ? Y[i][0] : Y[i];
				let predicted_y = 0;
				
				for (let j = 0; j < keys.length; j++) {
					let coeff = coefficients[keys[j]] || 0;
					predicted_y += row_x[j]*coeff;
				}
				
				let err = actual_y - predicted_y;
				sum_err_sq += err*err;
				sum_abs_err += Math.abs(err);
				sum_y += actual_y;
				sum_y_sq += actual_y*actual_y;
			}
			
			let mean_y = sum_y/n;
			let ss_tot = sum_y_sq - n*mean_y*mean_y;
			let r2 = (ss_tot > 0) ? (1 - (sum_err_sq/ss_tot)) : 0;
			
			//Return statement
			return {
				mae: sum_abs_err/n,
				r2: Math.max(-1, Math.min(1, r2)),
				rmse: Math.sqrt(sum_err_sq/n),
				sample_count: n
			};
		}
		
		/**
		 * Ingests and formats covariate rasters and target rasters into training matrices X and Y
		 * based on the selected learning mode.
		 * @alias Statistics.LearningFramework.extractImageDataset
		 *
		 * @param {string} arg0_target_file_path - File path to target raster (continuous utility or class labels).
		 * @param {Object} [arg1_options]
		 *  @param {Object} arg1_options.covariates_obj - Map of covariate keys to paths or functions.
		 *  @param {Array} [arg1_options.formatting_parameters] - Spread into function-valued covariates.
		 *  @param {string} [arg1_options.mode="ols"] - 'ols' | 'multinomial_logit'
		 *  @param {number} [arg1_options.nodata_value] - Dropped nodata value for categorical classification.
		 *  @param {string} [arg1_options.target_format="int32"]
		 *
		 * @returns {Promise<Object>} - { keys, X, Y, sample_count }
		 */
		static async extractImageDataset (arg0_target_file_path, arg1_options) {
			//Convert from parameters
			let target_file_path = path.resolve(arg0_target_file_path);
			let options = (arg1_options) ? arg1_options : {};
			
			//Initialise options
			if (!options.formatting_parameters) options.formatting_parameters = [];
			if (!options.mode) options.mode = "ols";
			if (!options.target_format)
				options.target_format = (options.mode === "multinomial_logit") ?
					(options.class_format || "int32") : (options.utility_format || "int32");
			
			//Declare local instance variables
			let is_categorical = (options.mode === "multinomial_logit");
			let target_image = GeoPNG.loadNumberRasterImage(target_file_path, {
				format: options.target_format
			});
			let target_data = target_image.data;
			
			//Load all covariate rasters as raw data buffers
			let { rasters_obj, valid_keys } = Statistics.loadCovariateRasters(options.covariates_obj, {
				data_only: true,
				formatting_parameters: options.formatting_parameters
			});
			
			let feature_count = valid_keys.length;
			let input_data = valid_keys.map((key) => rasters_obj[key]);
			let sample_count = target_data.length;
			let X = [];
			let Y = [];
			
			//Load weight raster if provided (for Weighted Least Squares)
			let weight_data = null;
			if (options.weight_file_path && fs.existsSync(options.weight_file_path)) {
				let weight_image = GeoPNG.loadNumberRasterImage(options.weight_file_path, {
					format: "float32"
				});
				weight_data = weight_image.data;
			}
			
			//Iterate over all pixels
			for (let i = 0; i < sample_count; i++) {
				let has_data = false;
				let is_valid = true;
				let target_value = target_data[i];
				
				if (isNaN(target_value)) {
					is_valid = false;
				} else if (is_categorical) {
					if (options.nodata_value !== undefined && target_value === options.nodata_value)
						is_valid = false;
				} else {
					//Continuous OLS mode
					if (target_value !== 0) has_data = true;
				}
				
				let local_row = new Array(feature_count);
				
				if (is_valid) {
					for (let x = 0; x < feature_count; x++) {
						let local_val = input_data[x][i];
						if (isNaN(local_val)) {
							is_valid = false;
							break;
						}
						local_row[x] = local_val;
						if (local_val !== 0) has_data = true;
					}
				}
				
				if (is_valid) {
					if (weight_data) {
						let weight = weight_data[i];
						if (isNaN(weight) || weight <= 0) {
							is_valid = false;
						} else {
							let sqrt_w = Math.sqrt(weight);
							target_value *= sqrt_w;
							for (let x = 0; x < feature_count; x++) {
								local_row[x] *= sqrt_w;
							}
						}
					}
				}
				
				if (is_valid) {
					if (is_categorical) {
						X.push(local_row);
						Y.push([target_value]);
					} else if (has_data) {
						X.push(local_row);
						Y.push([target_value]);
					}
				}
			}
			
			//Return statement
			return {
				feature_count: feature_count,
				keys: valid_keys,
				sample_count: X.length,
				X: X,
				Y: Y
			};
		}
		
		/**
		 * Samples points over covariate rasters for training.
		 * @alias Statistics.LearningFramework.extractPointDataset
		 *
		 * @param {Array<Object>} arg0_points - Array of { coords: [lng, lat], target: number, year: number }
		 * @param {number} arg1_year - Target year to sample.
		 * @param {Object} [arg2_options]
		 *  @param {Object} arg2_options.covariates_obj
		 *  @param {number} [arg2_options.covariates_year]
		 *  @param {Function} [arg2_options.get_pixel_function]
		 *
		 * @returns {Promise<Object>} - { keys, X, Y }
		 */
		static async extractPointDataset (arg0_points, arg1_year, arg2_options) {
			//Convert from parameters
			let points_list = arg0_points;
			let target_year = parseInt(arg1_year);
			let options = (arg2_options) ? arg2_options : {};
			
			//Declare local instance variables
			let covariates_year = (options.covariates_year !== undefined) ?
				parseInt(options.covariates_year) : target_year;
			let { rasters_obj: loaded_rasters, valid_keys } = Statistics.loadCovariateRasters(
				options.covariates_obj, { year: covariates_year }
			);
			let x_matrix = [];
			let y_matrix = [];
			
			//Guard clause if no valid keys were loaded
			if (valid_keys.length === 0) return { keys: [], X: [], Y: [] };
			
			let year_points = points_list.filter((p) =>
				parseInt(p.year) === target_year &&
				p.target !== undefined && p.target !== null && !isNaN(p.target)
			);
			
			for (let i = 0; i < year_points.length; i++) {
				let current_point = year_points[i];
				let coords = current_point.coords;
				let lng_val = parseFloat(coords[0]);
				let lat_val = parseFloat(coords[1]);
				let is_valid = true;
				let point_features = [];
				
				for (let j = 0; j < valid_keys.length; j++) {
					let key = valid_keys[j];
					let raster = loaded_rasters[key];
					
					let pixel_coords = (options.get_pixel_function) ?
						options.get_pixel_function(lng_val, lat_val, raster.width, raster.height) :
						((typeof Geospatiale !== "undefined" && Geospatiale.getEquirectangularCoordsPixel) ?
							Geospatiale.getEquirectangularCoordsPixel(lng_val, lat_val, { width: raster.width, height: raster.height }) :
							[
								Math.min(raster.width - 1, Math.max(0, Math.floor(((lng_val + 180)/360)*raster.width))),
								Math.min(raster.height - 1, Math.max(0, Math.floor(((90 - lat_val)/180)*raster.height)))
							]);
					
					if (!pixel_coords) {
						is_valid = false;
						break;
					}
					
					let cx = pixel_coords[0];
					let cy = pixel_coords[1];
					let pixel_index = cy*raster.width + cx;
					let feature_value = raster.data[pixel_index];
					
					if (isNaN(feature_value)) {
						is_valid = false;
						break;
					}
					
					point_features.push(feature_value);
				}
				
				if (is_valid && point_features.length === valid_keys.length) {
					x_matrix.push(point_features);
					y_matrix.push([current_point.target]);
				}
			}
			
			//Return statement
			return { keys: valid_keys, X: x_matrix, Y: y_matrix };
		}
		
		/**
		 * Evaluates a regression model over an image canvas to generate output raster predictions.
		 * Supports linear combination surfaces for OLS, and argmax class maps or probability surfaces for Multinomial Logit.
		 * @alias Statistics.LearningFramework.predictRaster
		 *
		 * @param {string} arg0_output_file_path
		 * @param {Object|string} arg1_model - JSON model object or file path.
		 * @param {Object} [arg2_options]
		 *  @param {number|string} [arg2_options.class] - Target class for probability mode.
		 *  @param {Object} arg2_options.covariates_obj
		 *  @param {string} [arg2_options.format] - Output raster format ('int32', 'float32').
		 *  @param {Array} [arg2_options.formatting_parameters]
		 *  @param {function} [arg2_options.guard_clause]
		 *  @param {number} [arg2_options.height=2160]
		 *  @param {number} [arg2_options.max_value] - Optional upper clamp bound for continuous OLS predictions.
		 *  @param {number} [arg2_options.min_value] - Optional lower clamp bound for continuous OLS predictions.
		 *  @param {string} [arg2_options.mode] - 'ols' | 'multinomial_logit' (inferred if omitted).
		 *  @param {string} [arg2_options.output_mode="class"] - 'class' | 'probability' | 'probabilities' (multinomial).
		 *  @param {number} [arg2_options.width=4320]
		 *
		 * @returns {Promise<void>}
		 */
		static async predictRaster (arg0_output_file_path, arg1_model, arg2_options) {
			//Convert from parameters
			let output_file_path = arg0_output_file_path;
			let model_obj = File.loadJSON(arg1_model);
			let options = (arg2_options) ? arg2_options : {};
			
			//Initialise options
			let mode = options.mode;
			if (!mode) {
				if (model_obj.type === "multinomial_logit" || model_obj.type === "multinomial_ensemble") {
					mode = "multinomial_logit";
				} else if (Statistics.LearningFramework.hasPredictor(model_obj.type)) {
					mode = model_obj.type;
				} else {
					mode = "ols";
				}
			}
			options.height = Math.returnSafeNumber(options.height, 2160);
			options.width = Math.returnSafeNumber(options.width, 4320);
			if (!options.formatting_parameters) options.formatting_parameters = [];

			//Declare local instance variables
			let { rasters_obj, valid_keys } = (typeof Statistics.loadCovariateRastersAsync === "function") ?
				await Statistics.loadCovariateRastersAsync(options.covariates_obj, {
					float32_output: (mode === "multinomial_logit"),
					formatting_parameters: options.formatting_parameters
				}) :
				Statistics.loadCovariateRasters(options.covariates_obj, {
					formatting_parameters: options.formatting_parameters
				});
			let mask_keys = Array.isArray(options.mask_keys) && options.mask_keys.length > 0 ? options.mask_keys : ["popd_"];
			let mask_threshold = (options.mask_threshold !== undefined) ? Number(options.mask_threshold) : 0;

			let land_raster_data = null;
			if (options.landarea_raster_path && fs.existsSync(options.landarea_raster_path)) {
				let land_fmt = options.landarea_format || "float32";
				land_raster_data = GeoPNG.loadNumberRasterImage(options.landarea_raster_path, { format: land_fmt })?.data;
			}

			let passes_guard = (local_index) => {
				if (options.guard_clause)
					return options.guard_clause(local_index, rasters_obj);
				if (options.guard_type === "uninhabited" || options.mask_uninhabited) {
					let local_mask = 0;
					for (let mk = 0; mk < mask_keys.length; mk++) {
						let arr = rasters_obj[mask_keys[mk]]?.data;
						if (arr && arr[local_index] > local_mask) local_mask = arr[local_index];
					}
					if (local_mask <= mask_threshold) return false;
					if (land_raster_data && land_raster_data[local_index] <= 0) return false;
				}
				return true;
			};
			
			let chunk_pixels = 100*options.width;
			let total_pixels = options.width*options.height;
			
			//Branch based on mode
			if (mode === "multinomial_logit") {
				let all_classes = model_obj.classes.map(c => String(c));
				let feature_data = valid_keys.map(k => rasters_obj[k]?.data);
				let num_all_classes = all_classes.length;
				let num_features = valid_keys.length;
				let output_mode = options.output_mode || "class";

				//Support both discrete multinomial_logit models and probability-space multinomial_ensemble mixtures
				let is_ensemble = (model_obj.type === "multinomial_ensemble" && Array.isArray(model_obj.models) && model_obj.models.length > 0);
				let sub_models_data = [];

				if (!Statistics._model_cache)
					Statistics._model_cache = {};

				if (is_ensemble) {
					let total_weight = 0;
					for (let m = 0; m < model_obj.models.length; m++) {
						let entry = model_obj.models[m];
						let sub_obj = (typeof entry.model === "string") ?
							(Statistics._model_cache[entry.model] || (Statistics._model_cache[entry.model] = File.loadJSON(entry.model))) :
							entry.model;
						let w = Math.returnSafeNumber(entry.weight, 1);
						if (sub_obj) {
							sub_models_data.push({ model: sub_obj, weight: w });
							total_weight += w;
						}
					}
					if (total_weight > 0) {
						for (let m = 0; m < sub_models_data.length; m++)
							sub_models_data[m].weight /= total_weight;
					}
				} else {
					sub_models_data.push({ model: model_obj, weight: 1.0 });
				}

				let num_models = sub_models_data.length;
				let model_weights = new Float32Array(num_models);
				let B_flat = new Float32Array(num_models*num_all_classes);
				let W_flat = new Float32Array(num_models*num_all_classes*num_features);
				let classes_sig = all_classes.join(",");
				let keys_sig = valid_keys.join(",");

				if (!Statistics._mnl_submodel_pack_cache)
					Statistics._mnl_submodel_pack_cache = new Map();

				for (let m = 0; m < num_models; m++) {
					let entry = (is_ensemble && m < model_obj.models.length) ? model_obj.models[m] : null;
					let sub = sub_models_data[m].model;
					let sub_id = (entry && typeof entry.model === "string") ? entry.model : ((sub && sub.key) ? String(sub.key) : null);
					let cache_key = sub_id ? `${sub_id}|${classes_sig}|${keys_sig}` : null;
					let packed = cache_key ? Statistics._mnl_submodel_pack_cache.get(cache_key) : null;

					if (!packed) {
						let B_m = new Float32Array(num_all_classes);
						let W_m = new Float32Array(num_all_classes*num_features);

						for (let c = 0; c < num_all_classes; c++) {
							let coeff_block = sub.coefficients ? sub.coefficients[all_classes[c]] : null;
							if (coeff_block) {
								B_m[c] = Math.returnSafeNumber(coeff_block._intercept, 0);
								let row_off = c*num_features;
								for (let k = 0; k < num_features; k++)
									W_m[row_off + k] = Math.returnSafeNumber(coeff_block[valid_keys[k]], 0);
							}
						}
						packed = { B_m: B_m, W_m: W_m };
						if (cache_key) {
							if (Statistics._mnl_submodel_pack_cache.size >= 256)
								Statistics._mnl_submodel_pack_cache.clear();
							Statistics._mnl_submodel_pack_cache.set(cache_key, packed);
						}
					}

					B_flat.set(packed.B_m, m*num_all_classes);
					W_flat.set(packed.W_m, m*num_all_classes*num_features);
					model_weights[m] = sub_models_data[m].weight;
				}

				let custom_guard = options.guard_clause;
				let has_custom_guard = (typeof custom_guard === "function");
				let land_data = land_raster_data;
				let popd_data = (options.guard_type === "uninhabited" || options.mask_uninhabited) ?
					rasters_obj["popd_"]?.data : null;

				let is_class_mode = (output_mode === "class");
				let is_single_prob = (output_mode === "probability");
				if (!is_class_mode && output_mode !== "probability" && output_mode !== "probabilities") {
					console.error(`- [LearningFramework.predictRaster] Unknown multinomial output_mode: ${output_mode}`);
					return;
				}

				let target_classes = is_class_mode ? ["_class_"] : (is_single_prob ? [String(options.class)] : all_classes);
				let num_targets = target_classes.length;
				let target_indices = new Int32Array(num_targets);
				if (is_class_mode) {
					target_indices[0] = 0;
				} else {
					for (let tc = 0; tc < num_targets; tc++)
						target_indices[tc] = all_classes.indexOf(target_classes[tc]);
				}

				let output_buffers = new Array(num_targets);
				for (let tc = 0; tc < num_targets; tc++)
					output_buffers[tc] = new Float32Array(total_pixels);

				//Compact inhabited / active pixel indices matching guard semantics
				let active_indices = new Int32Array(total_pixels);
				let active_count = 0;
				if (has_custom_guard) {
					for (let i = 0; i < total_pixels; i++) {
						if (custom_guard(i, rasters_obj)) active_indices[active_count++] = i;
					}
				} else if (popd_data) {
					if (land_data) {
						for (let i = 0; i < total_pixels; i++) {
							if (popd_data[i] !== 0 && land_data[i] !== 0) active_indices[active_count++] = i;
						}
					} else {
						for (let i = 0; i < total_pixels; i++) {
							if (popd_data[i] !== 0) active_indices[active_count++] = i;
						}
					}
				} else {
					for (let i = 0; i < total_pixels; i++)
						active_indices[active_count++] = i;
				}
				active_indices = active_indices.subarray(0, active_count);

				let computed = false;
				let force_backend = options.force_backend ? String(options.force_backend) : null;
				let output_mode_int = is_class_mode ? 0 : 1;

				//1. Fast NVIDIA OpenCL GPU path
				if (active_count > 0 && (!force_backend || force_backend === "gpu") &&
					num_all_classes <= 64 && num_features <= 64 &&
					typeof GeoPNG !== "undefined" && GeoPNG.gpu &&
					typeof GeoPNG.gpu.predictMultinomialEnsemble === "function" && GeoPNG.gpu.isAvailable()
				) {
					computed = await GeoPNG.gpu.predictMultinomialEnsemble({
						B_flat: B_flat,
						W_flat: W_flat,
						active_count: active_count,
						active_indices: active_indices,
						feature_data: feature_data,
						model_weights: model_weights,
						num_classes: num_all_classes,
						num_features: num_features,
						num_models: num_models,
						num_targets: num_targets,
						output_buffers: output_buffers,
						output_mode: output_mode_int,
						target_indices: target_indices,
						tile_size: 65536
					});
				}

				//2. Fast C++20 AVX2 BelowNormal thread-pool path
				if (!computed && active_count > 0 && (!force_backend || force_backend === "native") &&
					typeof GeoPNG !== "undefined" && GeoPNG.native &&
					typeof GeoPNG.native.predictMultinomialEnsemble === "function" && GeoPNG.native.isAvailable()
				) {
					let tile_size = Math.min(65536, active_count);
					let X_tile = new Float32Array(tile_size*num_features);
					let out_tile = new Float32Array(tile_size*num_targets);
					let all_tiles_ok = true;

					for (let tile_start = 0; tile_start < active_count; tile_start += tile_size) {
						let tile_n = Math.min(tile_size, active_count - tile_start);
						for (let k = 0; k < num_features; k++) {
							let col = feature_data[k];
							let x_off = k*tile_n;
							if (col) {
								for (let p = 0; p < tile_n; p++)
									X_tile[x_off + p] = col[active_indices[tile_start + p]];
							} else {
								X_tile.fill(0, x_off, x_off + tile_n);
							}
						}

						let ok = GeoPNG.native.predictMultinomialEnsemble({
							B_flat: B_flat,
							W_flat: W_flat,
							X_soa: X_tile,
							model_weights: model_weights,
							num_classes: num_all_classes,
							num_features: num_features,
							num_models: num_models,
							num_targets: num_targets,
							out_soa: out_tile,
							output_mode: output_mode_int,
							target_indices: target_indices,
							tile_n: tile_n
						});
						if (!ok) {
							all_tiles_ok = false;
							break;
						}

						for (let tc = 0; tc < num_targets; tc++) {
							let out_buf = output_buffers[tc];
							let y_off = tc*tile_n;
							for (let p = 0; p < tile_n; p++)
								out_buf[active_indices[tile_start + p]] = out_tile[y_off + p];
						}

						if (typeof Blacktraffic !== "undefined" && Blacktraffic.yield)
							await Blacktraffic.yield(0);
					}
					computed = all_tiles_ok;
				}

				//3. Flat-typed-array JS fallback (if both GPU and Native are disabled/unavailable)
				if (!computed && active_count > 0) {
					let local_exps = new Float64Array(num_all_classes);
					let local_logits = new Float64Array(num_all_classes);
					let pixel_features = new Float64Array(num_features);
					let pixel_probs = new Float64Array(num_all_classes);

					for (let a = 0; a < active_count; a++) {
						let local_index = active_indices[a];
						for (let k = 0; k < num_features; k++) {
							let fd = feature_data[k];
							pixel_features[k] = fd ? fd[local_index] : 0;
						}
						pixel_probs.fill(0);

						for (let m = 0; m < num_models; m++) {
							let w_m = model_weights[m];
							if (w_m === 0) continue;

							let max_l = -Infinity;
							let b_base = m*num_all_classes;
							let w_m_base = b_base*num_features;

							for (let c = 0; c < num_all_classes; c++) {
								let sum = B_flat[b_base + c];
								let w_off = w_m_base + c*num_features;
								for (let k = 0; k < num_features; k++)
									sum += pixel_features[k]*W_flat[w_off + k];
								local_logits[c] = sum;
								if (sum > max_l) max_l = sum;
							}

							let sum_exp = 0;
							for (let c = 0; c < num_all_classes; c++) {
								let e = Math.exp(local_logits[c] - max_l);
								local_exps[c] = e;
								sum_exp += e;
							}
							let inv_sum = (sum_exp > 0) ? (w_m/sum_exp) : 0;
							for (let c = 0; c < num_all_classes; c++)
								pixel_probs[c] += local_exps[c]*inv_sum;
						}

						if (is_class_mode) {
							let argmax_c = 0;
							let max_p = -1;
							for (let c = 0; c < num_all_classes; c++) {
								if (pixel_probs[c] > max_p) {
									max_p = pixel_probs[c];
									argmax_c = c;
								}
							}
							output_buffers[0][local_index] = argmax_c;
						} else {
							for (let tc = 0; tc < num_targets; tc++) {
								let c_idx = target_indices[tc];
								output_buffers[tc][local_index] = (c_idx >= 0 && c_idx < num_all_classes) ? pixel_probs[c_idx] : 0;
							}
						}

						if ((a & 65535) === 65535 && typeof Blacktraffic !== "undefined" && Blacktraffic.yield)
							await Blacktraffic.yield(0);
					}
				}

				//Immediately release covariate raster memory before PNG encode
				for (let k = 0; k < num_features; k++) feature_data[k] = null;
				rasters_obj = null;
				land_raster_data = null;

				if (is_class_mode) {
					let format = options.format || "int32";
					await GeoPNG.saveNumberRasterImageAsync({
						data: output_buffers[0],
						file_path: output_file_path,
						format: format,
						height: options.height,
						return_data: false,
						width: options.width
					});
					output_buffers[0] = null;
					console.log(`Saved multinomial class raster for ${output_file_path}.`);
				} else {
					let save_batch_size = 8;
					for (let start = 0; start < num_targets; start += save_batch_size) {
						let end = Math.min(num_targets, start + save_batch_size);
						let save_promises = [];

						for (let tc = start; tc < end; tc++) {
							let local_class = target_classes[tc];
							let local_path = is_single_prob ?
								output_file_path : output_file_path.replace(/(\.[^.]+)$/, `_class_${local_class}$1`);
							let buf_ref = output_buffers[tc];

							save_promises.push(GeoPNG.saveNumberRasterImageAsync({
								data: buf_ref,
								file_path: local_path,
								format: "float32",
								height: options.height,
								return_data: false,
								width: options.width
							}).then(() => {
								output_buffers[tc] = null;
							}));
						}
						await Promise.all(save_promises);
					}
					console.log(`Saved ${num_targets} probability rasters for ${output_file_path}.`);
				}
			} else if (Statistics.LearningFramework.hasPredictor(mode)) {
				await Statistics.LearningFramework._predictors[mode]({
					chunk_pixels: chunk_pixels,
					model_obj: model_obj,
					options: options,
					output_file_path: output_file_path,
					passes_guard: passes_guard,
					rasters_obj: rasters_obj,
					total_pixels: total_pixels
				});
			} else {
				//Mode 'ols': linear dot product of covariates and coefficients
				let coefficients_obj = model_obj.coefficients || {};
				let format = options.format || "float32";
				let has_max = (options.max_value !== undefined && Number.isFinite(options.max_value));
				let has_min = (options.min_value !== undefined && Number.isFinite(options.min_value));
				let max_val = has_max ? options.max_value : Infinity;
				let min_val = has_min ? options.min_value : -Infinity;
				let output_buffer = new Float32Array(total_pixels);
				let valid_features = valid_keys.map((k) => ({
					coeff: Math.returnSafeNumber(coefficients_obj[k]),
					data: rasters_obj[k]?.data
				}));
				let num_features = valid_features.length;
				
				for (let start_idx = 0; start_idx < total_pixels; start_idx += chunk_pixels) {
					let end_idx = Math.min(start_idx + chunk_pixels, total_pixels);
					for (let local_index = start_idx; local_index < end_idx; local_index++) {
						if (!passes_guard(local_index)) {
							output_buffer[local_index] = 0;
							continue;
						}
						
						let local_sum = 0;
						for (let k = 0; k < num_features; k++) {
							let f = valid_features[k];
							if (f.data) local_sum += f.data[local_index]*f.coeff;
						}
						
						if (!Number.isFinite(local_sum)) local_sum = 0;
						if (has_min || has_max) local_sum = Math.min(max_val, Math.max(min_val, local_sum));
						output_buffer[local_index] = local_sum;
					}
					
					if (typeof Blacktraffic !== "undefined" && Blacktraffic.yield)
						await Blacktraffic.yield(0);
				}
				
				await GeoPNG.saveNumberRasterImageAsync({
					data: output_buffer,
					file_path: output_file_path,
					format: format,
					height: options.height,
					return_data: false,
					width: options.width
				});
				
				console.log(`Saved OLS raster for ${output_file_path}.`);
			}
		}
		
		/**
		 * Coordinates training a regression model on an image dataset according to the selected mode.
		 * @alias Statistics.LearningFramework.train
		 *
		 * @param {string} arg0_output_file_path
		 * @param {Object} arg1_dataset - { keys, X, Y }
		 * @param {Object} [arg2_options]
		 *  @param {string} [arg2_options.mode="ols"] - 'ols' | 'multinomial_logit'
		 *
		 * @returns {Promise<Object|null>}
		 */
		static async train (arg0_output_file_path, arg1_dataset, arg2_options) {
			//Convert from parameters
			let output_file_path = arg0_output_file_path;
			let dataset = arg1_dataset;
			let options = (arg2_options) ? arg2_options : {};
			
			//Initialise options
			if (!options.mode) options.mode = "ols";
			
			//Branch based on mode
			if (options.mode === "multinomial_logit") {
				return await Statistics.trainMultinomialLogitModel(output_file_path, dataset, options);
			} else {
				return await Statistics.trainOLSModel(output_file_path, dataset, options);
			}
		}
	};
}
