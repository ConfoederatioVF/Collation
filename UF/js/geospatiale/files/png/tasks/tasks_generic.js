if (!global.GeoPNG) global.GeoPNG = {};
if (!global.GeoPNG.tasks) global.GeoPNG.tasks = {};

//Initialise generic and dynamic execution tasks
{
  /**
   * Executes a serialised dynamic handler function in worker context.
   * 
   * @param {Object} arg0_task
   *  @param {string} arg0_task.handler_source - Serialised JS function body.
   *  @param {any} [arg0_task.item] - Item payload.
   *  @param {number} [arg0_task.index] - Index payload.
   *  @param {Object} [arg0_task.context] - Context payload.
   * 
   * @returns {Promise<any>}
   */
  GeoPNG.tasks.eval_handler = async function (arg0_task) {
    //Convert from parameters
    let task = (arg0_task) ? arg0_task : {};

    //Declare local instance variables
    let AsyncFunction = Object.getPrototypeOf(async function () {}).constructor;
    let fn = new AsyncFunction(
      "item",
      "index",
      "context",
      "GeoPNG",
      "Statistics",
      "fs",
      "path",
      `"use strict"; return (${task.handler_source})(item, index, context);`
    );

    //Return statement
    return await fn(
      task.item,
      task.index,
      task.context,
      global.GeoPNG,
      global.Statistics,
      global.fs,
      global.path
    );
  };


  /**
   * Dynamically requires and invokes a class method in worker context.
   * 
   * @param {Object} arg0_task
   *  @param {any[]} [arg0_task.args] - Function arguments.
   *  @param {string} arg0_task.class_name - Global class or object identifier.
   *  @param {string} arg0_task.method_name - Method to invoke on target class.
   *  @param {string} [arg0_task.module_path] - Relative path to require first.
   * 
   * @returns {Promise<any>}
   */
  GeoPNG.tasks.invoke_method = async function (arg0_task) {
    //Convert from parameters
    let task = (arg0_task) ? arg0_task : {};

    //Declare local instance variables
    let args = task.args || [];
    let target_class;

    if (task.module_path && typeof safeRequire === "function")
      safeRequire(task.module_path);

    target_class = global[task.class_name];
    if (!target_class || typeof target_class[task.method_name] !== "function")
      throw new Error(`Target class or method not found: ${task.class_name}.${task.method_name}`);

    //Return statement
    return await target_class[task.method_name](...args);
  };


  /**
   * Performs pixelwise raster mathematical operations (multiply, divide, add, subtract, overlay, slope/delta, scale).
   * 
   * @param {Object} arg0_task
   *  @param {string} [arg0_task.format="float32"] - Output format.
   *  @param {string} [arg0_task.format_1] - Input 1 format override.
   *  @param {string} [arg0_task.format_2] - Input 2 format override.
   *  @param {string} arg0_task.input_path_1 - First operand raster path.
   *  @param {string} [arg0_task.input_path_2] - Second operand raster path.
   *  @param {string} [arg0_task.operation="multiply"] - Math operation key.
   *  @param {string} arg0_task.output_path - Result raster path.
   *  @param {number} [arg0_task.scalar] - Scalar multiplier.
   * 
   * @returns {Promise<string|null>}
   */
  GeoPNG.tasks.raster_operation = async function (arg0_task) {
    //Convert from parameters
    let task = (arg0_task) ? arg0_task : {};

    //Declare local instance variables
    let format = task.format || "float32";
    let format_1 = task.format_1 || format;
    let format_2 = task.format_2 || format;
    let input_path_1 = task.input_path_1 || task.a_path || task.input_path;
    let input_path_2 = task.input_path_2 || task.b_path;
    let op = task.operation || task.op || "multiply";
    let output_path = task.output_path;

    //Guard clause
    if (!input_path_1 || !fs.existsSync(input_path_1)) return null;

    //GPU-accelerated float32 fast path (direct big-endian RGBA -> GPU -> big-endian RGBA)
    if (format === "float32" && task.use_gpu !== false && GeoPNG.gpu && GeoPNG.gpu.isAvailable() && typeof GeoPNG.loadRawRGBAAsync === "function") {
      let raw_1 = await GeoPNG.loadRawRGBAAsync(input_path_1);
      if (raw_1 && raw_1.data) {
        let gpu_out = null;
        if (input_path_2 && fs.existsSync(input_path_2)) {
          let raw_2 = await GeoPNG.loadRawRGBAAsync(input_path_2);
          if (raw_2 && raw_2.data && raw_2.data.byteLength === raw_1.data.byteLength) {
            gpu_out = await GeoPNG.gpu.binaryOpRGBA(raw_1.data, raw_2.data, op, {
              clamp_alpha: task.clamp_alpha,
              format_1: format_1,
              format_2: format_2,
              log_compression_threshold: task.log_compression_threshold,
              max_val: task.max_val,
              min_a: task.min_a,
              min_b: task.min_b,
              min_denominator: task.min_denominator,
              scalar: task.scalar
            });
          }
        } else if (task.scalar !== undefined) {
          gpu_out = await GeoPNG.gpu.scaleRGBA(raw_1.data, task.scalar);
        }

        if (gpu_out) {
          await GeoPNG.saveRawRGBAAsync({
            data: gpu_out,
            file_path: output_path,
            height: raw_1.height,
            width: raw_1.width
          });

          //Return statement
          return output_path;
        }
      }
    }

    let raster1 = await GeoPNG.loadNumberRasterImageAsync(input_path_1, { format: format_1 });
    let total_pixels = raster1.data.length;
    let output_data = new Float32Array(total_pixels);

    if (input_path_2 && fs.existsSync(input_path_2)) {
      let data1 = raster1.data;
      let raster2 = await GeoPNG.loadNumberRasterImageAsync(input_path_2, { format: format_2 });
      let data2 = raster2.data;

      if (op === "multiply") {
        for (let i = 0; i < total_pixels; i++) {
          let v1 = data1[i];
          let v2 = data2[i];
          if (v1 > 0 && v2 > 0 && isFinite(v1) && isFinite(v2)) {
            let val = v1 * v2;
            output_data[i] = (isFinite(val) && val < 3.402823466e38) ? val : 0;
          } else {
            output_data[i] = 0;
          }
        }
      } else if (op === "divide") {
        let clamp_alpha = (task.log_compression_threshold !== undefined) ?
          (task.clamp_alpha || task.log_compression_threshold * 0.1) : 0;
        let max_val = (task.max_val !== undefined) ? task.max_val : 3.402823466e38;
        let min_denom = (task.min_denominator !== undefined) ? task.min_denominator : 1e-12;
        let threshold = task.log_compression_threshold;

        for (let i = 0; i < total_pixels; i++) {
          let v1 = data1[i];
          let v2 = data2[i];
          if (v1 > 0 && v2 >= min_denom && isFinite(v1) && isFinite(v2)) {
            let val = v1 / v2;
            if (isFinite(val)) {
              if (threshold !== undefined && val > threshold) {
                val = threshold + clamp_alpha * Math.log(1 + ((val - threshold) / clamp_alpha));
              }
              if (val > max_val) val = max_val;
              output_data[i] = (isFinite(val) && val < 3.402823466e38) ? val : 0;
            } else {
              output_data[i] = 0;
            }
          } else {
            output_data[i] = 0;
          }
        }
      } else if (op === "add") {
        for (let i = 0; i < total_pixels; i++) output_data[i] = data1[i] + data2[i];
      } else if (op === "subtract") {
        for (let i = 0; i < total_pixels; i++) output_data[i] = data1[i] - data2[i];
      } else if (op === "subtract_clamped") {
        for (let i = 0; i < total_pixels; i++) output_data[i] = Math.max(0, data1[i] - data2[i]);
      } else if (op === "overlay") {
        for (let i = 0; i < total_pixels; i++) output_data[i] = (data2[i] > 0) ? data2[i] : data1[i];
      } else if (op === "slope" || op === "delta") {
        let scalar = (task.scalar !== undefined) ? task.scalar : 1;
        for (let i = 0; i < total_pixels; i++) {
          let v1 = data1[i];
          let v2 = data2[i];
          output_data[i] = (isFinite(v1) && isFinite(v2)) ? (v1 - v2) * scalar : 0;
        }
      } else if (op === "div_threshold" || op === "density_stadester") {
        let min_a = (task.min_a !== undefined) ? task.min_a : 0.01;
        let min_b = (task.min_b !== undefined) ? task.min_b : 0.0;
        for (let i = 0; i < total_pixels; i++) {
          let v1 = data1[i];
          let v2 = data2[i];
          if (v1 >= min_a && v2 > min_b && isFinite(v1) && isFinite(v2)) {
            let q = v1 / v2;
            output_data[i] = isFinite(q) ? q : 0;
          }
        }
      }
    } else if (task.scalar !== undefined) {
      let data1 = raster1.data;
      let scalar = task.scalar;
      for (let i = 0; i < total_pixels; i++) output_data[i] = data1[i] * scalar;
    }

    let out_dir = path.dirname(output_path);
    if (!fs.existsSync(out_dir)) fs.mkdirSync(out_dir, { recursive: true });

    await GeoPNG.saveNumberRasterImageAsync({
      data: output_data,
      file_path: output_path,
      format: format,
      height: raster1.height,
      width: raster1.width
    });

    //Return statement
    return output_path;
  };


  /**
   * Scales raster pixel values to match a global total scalar.
   *
   * @param {Object} arg0_task
   *  @param {string} [arg0_task.format="float32"] - Format of raster.
   *  @param {string} arg0_task.input_path - Source raster path.
   *  @param {string} arg0_task.output_path - Destination raster path.
   *  @param {number} [arg0_task.target] - Target scalar sum.
   *  @param {number} [arg0_task.target_sum] - Target scalar sum alias.
   *
   * @returns {Promise<Object|null>}
   */
  GeoPNG.tasks.scale_to_global = async function (arg0_task) {
    //Convert from parameters
    let task = (arg0_task) ? arg0_task : {};

    //Declare local instance variables
    let format = task.format || "float32";
    let input_path = task.input_path;
    let output_path = task.output_path;
    let target = (task.target !== undefined) ? task.target : task.target_sum;

    //Guard clause
    if (!input_path || !fs.existsSync(input_path)) return null;

    //GPU-accelerated float32 fast path
    if (format === "float32" && task.use_gpu !== false && GeoPNG.gpu && GeoPNG.gpu.isAvailable() && typeof GeoPNG.loadRawRGBAAsync === "function") {
      let raw_img = await GeoPNG.loadRawRGBAAsync(input_path);
      if (raw_img && raw_img.data) {
        let gpu_sum = await GeoPNG.gpu.sumRGBA(raw_img.data, { format: "float32", positive_only: true });
        if (gpu_sum !== null) {
          let gpu_scalar = (gpu_sum > 0 && target > 0) ? (target/gpu_sum) : 1;
          let scaled_rgba = await GeoPNG.gpu.scaleRGBA(raw_img.data, gpu_scalar);
          if (scaled_rgba) {
            await GeoPNG.saveRawRGBAAsync({
              data: scaled_rgba,
              file_path: output_path,
              height: raw_img.height,
              width: raw_img.width
            });

            //Return statement
            return { output_path: output_path, scalar: gpu_scalar, sum: gpu_sum, success: true };
          }
        }
      }
    }

    let raster = await GeoPNG.loadNumberRasterImageAsync(input_path, { format: format });
    let total_pixels = raster.data.length;
    let sum = 0;

    for (let i = 0; i < total_pixels; i++) {
      let v = raster.data[i];
      if (v > 0 && isFinite(v)) sum += v;
    }

    let scalar = (sum > 0 && target > 0) ? (target / sum) : 1;
    let output_data = new Float32Array(total_pixels);
    for (let i = 0; i < total_pixels; i++) {
      let v = raster.data[i];
      output_data[i] = (v > 0 && isFinite(v)) ? (v * scalar) : 0;
    }

    let out_dir = path.dirname(output_path);
    if (!fs.existsSync(out_dir)) fs.mkdirSync(out_dir, { recursive: true });

    await GeoPNG.saveNumberRasterImageAsync({
      data: output_data,
      file_path: output_path,
      format: format,
      height: raster.height,
      width: raster.width
    });

    //Return statement
    return { output_path: output_path, scalar: scalar, sum: sum, success: true };
  };


  /**
   * Scales raster pixel values by geocode regions to match regional target totals.
   *
   * @param {Object} arg0_task
   *  @param {string} [arg0_task.format="float32"] - Format of raster.
   *  @param {Object} arg0_task.geocode_map - Map of colour keys to region codes.
   *  @param {string} arg0_task.geocodes_raster_path - Path to RGB region code raster.
   *  @param {string} arg0_task.input_path - Source raster path.
   *  @param {string} arg0_task.output_path - Destination raster path.
   *  @param {Object} [arg0_task.target_map] - Regional target values per code.
   *  @param {Object} [arg0_task.target_gdp_map] - Legacy alias for target_map.
   *
   * @returns {Promise<Object|null>}
   */
  GeoPNG.tasks.scale_to_national = async function (arg0_task) {
    //Convert from parameters
    let task = (arg0_task) ? arg0_task : {};

    //Declare local instance variables
    let format = task.format || "float32";
    let geocode_map = task.geocode_map || {};
    let geocodes_raster_path = task.geocodes_raster_path;
    let input_path = task.input_path;
    let output_path = task.output_path;
    let target_map = task.target_map || task.target_gdp_map || {};

    //Guard clause
    if (!input_path || !fs.existsSync(input_path)) return null;

    if (!global._cached_geocodes_raster || global._cached_geocodes_path !== geocodes_raster_path) {
      if (fs.existsSync(geocodes_raster_path)) {
        global._cached_geocodes_raster = GeoPNG.loadImage(geocodes_raster_path);
        global._cached_geocodes_path = geocodes_raster_path;
      }
    }
    let geocode_raster = global._cached_geocodes_raster;
    if (!geocode_raster) return null;

    let total_pixels = geocode_raster.width*geocode_raster.height;
    let rgb_to_code_id = new Map();
    let code_list = [];
    let code_to_id = new Map();
    let gmap_keys = Object.keys(geocode_map);

    for (let i = 0; i < gmap_keys.length; i++) {
      let parts = gmap_keys[i].split(",");
      if (parts.length < 3) continue;
      let rgb_int = ((parseInt(parts[0], 10) & 255) << 16) | ((parseInt(parts[1], 10) & 255) << 8) | (parseInt(parts[2], 10) & 255);
      let codes = geocode_map[gmap_keys[i]];
      if (!Array.isArray(codes) || codes.length === 0) continue;
      let chosen_code = codes[0];
      for (let x = 0; x < codes.length; x++) {
        if (target_map[codes[x]] !== undefined) {
          chosen_code = codes[x];
          break;
        }
      }
      if (!code_to_id.has(chosen_code)) {
        code_to_id.set(chosen_code, code_list.length);
        code_list.push(chosen_code);
      }
      rgb_to_code_id.set(rgb_int, code_to_id.get(chosen_code));
    }

    //GPU-accelerated regional scaling when float32 & GPU available
    if (format === "float32" && task.use_gpu !== false && GeoPNG.gpu && GeoPNG.gpu.isAvailable() && typeof GeoPNG.loadRawRGBAAsync === "function" && code_list.length > 0) {
      let region_ids = new Int32Array(total_pixels);
      region_ids.fill(-1);
      for (let i = 0; i < total_pixels; i++) {
        let b = i*4;
        let rgb_int = (geocode_raster.data[b] << 16) | (geocode_raster.data[b + 1] << 8) | geocode_raster.data[b + 2];
        let rid = rgb_to_code_id.get(rgb_int);
        if (rid !== undefined) region_ids[i] = rid;
      }

      let raw_img = await GeoPNG.loadRawRGBAAsync(input_path);
      if (raw_img && raw_img.data) {
        let region_sums = await GeoPNG.gpu.regionalSumRGBA(raw_img.data, region_ids, code_list.length, { positive_only: true });
        if (region_sums) {
          let region_scalars = new Float32Array(code_list.length);
          for (let x = 0; x < code_list.length; x++) {
            let code = code_list[x];
            let target_val = target_map[code];
            let sum_val = region_sums[x];
            region_scalars[x] = (target_val !== undefined && sum_val > 0) ? (target_val/sum_val) : 1;
          }
          let out_rgba = await GeoPNG.gpu.regionalScaleRGBA(raw_img.data, region_ids, region_scalars, 1);
          if (out_rgba) {
            await GeoPNG.saveRawRGBAAsync({
              data: out_rgba,
              file_path: output_path,
              height: raw_img.height,
              width: raw_img.width
            });

            //Return statement
            return { output_path: output_path, success: true };
          }
        }
      }
    }

    let raster = await GeoPNG.loadNumberRasterImageAsync(input_path, { format: format });
    total_pixels = raster.data.length;
    let local_scalars = {};
    let local_sums = {};

    let region_ids_cpu = new Int32Array(total_pixels);
    region_ids_cpu.fill(-1);
    for (let i = 0; i < total_pixels; i++) {
      let val = raster.data[i];
      if (val > 0 && isFinite(val)) {
        let byte_idx = i*4;
        let rgb_int = (geocode_raster.data[byte_idx] << 16) | (geocode_raster.data[byte_idx + 1] << 8) | geocode_raster.data[byte_idx + 2];
        let rid = rgb_to_code_id.get(rgb_int);
        if (rid !== undefined) {
          region_ids_cpu[i] = rid;
          let code = code_list[rid];
          local_sums[code] = (local_sums[code] || 0) + val;
        }
      }
    }

    let sum_keys = Object.keys(local_sums);
    for (let x = 0; x < sum_keys.length; x++) {
      let code = sum_keys[x];
      let target_val = target_map[code];
      let sum_val = local_sums[code];
      if (target_val !== undefined && sum_val > 0) {
        local_scalars[code] = target_val / sum_val;
      } else {
        local_scalars[code] = 1;
      }
    }

    let output_data = new Float32Array(total_pixels);
    for (let i = 0; i < total_pixels; i++) {
      let val = raster.data[i];
      if (val > 0 && isFinite(val)) {
        let rid = region_ids_cpu[i];
        if (rid >= 0) {
          let code = code_list[rid];
          output_data[i] = (target_map[code] !== undefined) ? (val*(local_scalars[code] || 1)) : val;
        } else {
          output_data[i] = val;
        }
      } else {
        output_data[i] = 0;
      }
    }

    let out_dir = path.dirname(output_path);
    if (!fs.existsSync(out_dir)) fs.mkdirSync(out_dir, { recursive: true });

    await GeoPNG.saveNumberRasterImageAsync({
      data: output_data,
      file_path: output_path,
      format: format,
      height: raster.height,
      width: raster.width
    });

    //Return statement
    return { output_path: output_path, success: true };
  };

  /**
   * Generic alias for scale_to_national.
   */
  GeoPNG.tasks.scale_to_regions = GeoPNG.tasks.scale_to_national;
}
