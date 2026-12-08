//Initialise GeoPNG GPU Pipeline Kernels (Binary Ops, Conversions & Regional Scaling)
{
  if (!global.GeoPNG) global.GeoPNG = {};
  if (!global.GeoPNG.gpu) global.GeoPNG.gpu = {};

  /**
   * Executes a GPU-accelerated binary raster operation on two raw RGBA buffers.
   * @alias GeoPNG.gpu.binaryOpRGBA
   *
   * @param {Buffer|Uint8Array} arg0_buf_a
   * @param {Buffer|Uint8Array} arg1_buf_b
   * @param {string} arg2_op
   * @param {Object} [arg3_options]
   *
   * @returns {Promise<Buffer|null>}
   */
  GeoPNG.gpu.binaryOpRGBA = async function (arg0_buf_a, arg1_buf_b, arg2_op, arg3_options) {
    //Convert from parameters
    let buf_a = arg0_buf_a;
    let buf_b = arg1_buf_b;
    let op = String(arg2_op || "multiply");
    let options = (arg3_options) ? arg3_options : {};

    //Guard clauses
    if (!buf_a || !buf_b || buf_a.byteLength !== buf_b.byteLength) return null;
    let pixel_count = Math.floor(buf_a.byteLength/4);

    //Declare local instance variables
    let fmt_a = (options.format_1 === "int32") ? 1 : ((options.format_1 === "float32_le") ? 2 : 0);
    let fmt_b = (options.format_2 === "int32") ? 1 : ((options.format_2 === "float32_le") ? 2 : 0);
    let op_code = 3;
    let param0 = 0;
    let param1 = 3.4028234e38;
    let param2 = 0;
    let param3 = 0;

    if (op === "add") {
      op_code = 0;
    } else if (op === "subtract") {
      op_code = 1;
    } else if (op === "subtract_clamped") {
      op_code = 2;
    } else if (op === "multiply") {
      op_code = 3;
    } else if (op === "divide") {
      op_code = 4;
      param0 = (options.min_denominator !== undefined) ? options.min_denominator : 1e-12;
      param1 = (options.max_val !== undefined) ? options.max_val : 3.4028234e38;
      param2 = (options.log_compression_threshold !== undefined) ? options.log_compression_threshold : 0;
      param3 = (options.log_compression_threshold !== undefined) ?
        (options.clamp_alpha || options.log_compression_threshold*0.1) : 0;
    } else if (op === "overlay") {
      op_code = 5;
    } else if (op === "slope" || op === "delta") {
      op_code = 6;
      param0 = (options.scalar !== undefined) ? options.scalar : 1;
    } else if (op === "lerp") {
      op_code = 7;
      param0 = (options.fraction !== undefined) ? options.fraction : 0.5;
    } else if (op === "log_lerp") {
      op_code = 8;
      param0 = (options.fraction !== undefined) ? options.fraction : 0.5;
    } else if (op === "div_threshold" || op === "density_stadester") {
      op_code = 9;
      param0 = (options.min_a !== undefined) ? options.min_a : 0.01;
      param1 = (options.min_b !== undefined) ? options.min_b : 0.0;
    }

    //Fast native C++20 BelowNormal thread-pool path (zero PCIe copy & zero GPU/DWM contention)
    if (GeoPNG.native && GeoPNG.native.isAvailable()) {
      let nat_out = GeoPNG.native.binaryOpRGBA(buf_a, buf_b, op_code, fmt_a, fmt_b, param0, param1, param2, param3);
      if (nat_out) return nat_out;
    }
    if (!GeoPNG.gpu.shouldUseGPU(pixel_count)) return null;

    //Return statement
    return GeoPNG.gpu.runSerialised(async function () {
      let bytes = pixel_count*4;
      let cl = GeoPNG.gpu._cl;
      let d_a = GeoPNG.gpu.acquireBuffer("bin_a", bytes, 4n);
      let d_b = GeoPNG.gpu.acquireBuffer("bin_b", bytes, 4n);
      let d_out = GeoPNG.gpu.acquireBuffer("bin_out", bytes, 2n);
      let kernel = GeoPNG.gpu._kernels.binary_op_be_rgba;
      let out_buf = Buffer.allocUnsafe(bytes);

      if (!d_a || !d_b || !d_out || !kernel) return null;

      cl.clEnqueueWriteBuffer(GeoPNG.gpu._queue, d_a.mem, 1, 0, bytes, buf_a, 0, null, null);
      cl.clEnqueueWriteBuffer(GeoPNG.gpu._queue, d_b.mem, 1, 0, bytes, buf_b, 0, null, null);

      await GeoPNG.gpu.dispatchWaves(pixel_count, function (arg0_offset, arg1_count, arg2_global, arg3_local) {
        cl.clSetKernelArgMem(kernel, 0, 8, [d_a.mem]);
        cl.clSetKernelArgMem(kernel, 1, 8, [d_b.mem]);
        cl.clSetKernelArgMem(kernel, 2, 8, [d_out.mem]);
        cl.clSetKernelArgU32(kernel, 3, 4, [arg0_offset]);
        cl.clSetKernelArgU32(kernel, 4, 4, [arg1_count]);
        cl.clSetKernelArgU32(kernel, 5, 4, [op_code]);
        cl.clSetKernelArgU32(kernel, 6, 4, [fmt_a]);
        cl.clSetKernelArgU32(kernel, 7, 4, [fmt_b]);
        cl.clSetKernelArgF32(kernel, 8, 4, [param0]);
        cl.clSetKernelArgF32(kernel, 9, 4, [param1]);
        cl.clSetKernelArgF32(kernel, 10, 4, [param2]);
        cl.clSetKernelArgF32(kernel, 11, 4, [param3]);
        cl.clEnqueueNDRangeKernel(GeoPNG.gpu._queue, kernel, 1, null, [arg2_global], [arg3_local], 0, null, null);
      });

      cl.clEnqueueReadBuffer(GeoPNG.gpu._queue, d_out.mem, 1, 0, bytes, out_buf, 0, null, null);
      return out_buf;
    });
  };

  /**
   * Scales a big-endian float32 RGBA raster per Int32 region ID on the NVIDIA GPU.
   * @alias GeoPNG.gpu.regionalScaleRGBA
   *
   * @param {Buffer|Uint8Array} arg0_in_rgba
   * @param {Int32Array} arg1_region_ids
   * @param {Float32Array} arg2_region_scalars
   * @param {number} [arg3_fallback_scalar=1]
   *
   * @returns {Promise<Buffer|null>}
   */
  GeoPNG.gpu.regionalScaleRGBA = async function (arg0_in_rgba, arg1_region_ids, arg2_region_scalars, arg3_fallback_scalar) {
    //Convert from parameters
    let fallback_scalar = (arg3_fallback_scalar !== undefined) ? arg3_fallback_scalar : 1;
    let in_rgba = arg0_in_rgba;
    let region_ids = arg1_region_ids;
    let region_scalars = arg2_region_scalars;

    //Guard clauses
    if (!in_rgba || !region_ids || !region_scalars) return null;
    let pixel_count = Math.floor(in_rgba.byteLength/4);

    if (GeoPNG.native && GeoPNG.native.isAvailable()) {
      let nat_out = GeoPNG.native.regionalScaleRGBA(in_rgba, region_ids, region_scalars, fallback_scalar);
      if (nat_out) return nat_out;
    }
    if (!GeoPNG.gpu.shouldUseGPU(pixel_count)) return null;

    //Return statement
    return GeoPNG.gpu.runSerialised(async function () {
      let bytes = pixel_count*4;
      let cl = GeoPNG.gpu._cl;
      let d_in = GeoPNG.gpu.acquireBuffer("rscale_in", bytes, 4n);
      let d_out = GeoPNG.gpu.acquireBuffer("rscale_out", bytes, 2n);
      let d_rids = GeoPNG.gpu.acquireBuffer("rscale_rids", bytes, 4n);
      let d_sc = GeoPNG.gpu.acquireBuffer("rscale_sc", region_scalars.byteLength, 4n);
      let kernel = GeoPNG.gpu._kernels.regional_scale_be_rgba;
      let num_regions = region_scalars.length;
      let out_buf = Buffer.allocUnsafe(bytes);

      if (!d_in || !d_out || !d_rids || !d_sc || !kernel) return null;

      cl.clEnqueueWriteBuffer(GeoPNG.gpu._queue, d_in.mem, 1, 0, bytes, in_rgba, 0, null, null);
      if (d_rids._cache_ref !== region_ids) {
        cl.clEnqueueWriteBuffer(GeoPNG.gpu._queue, d_rids.mem, 1, 0, bytes, new Uint8Array(region_ids.buffer, region_ids.byteOffset, bytes), 0, null, null);
        d_rids._cache_ref = region_ids;
      }
      cl.clEnqueueWriteBuffer(GeoPNG.gpu._queue, d_sc.mem, 1, 0, region_scalars.byteLength, new Uint8Array(region_scalars.buffer, region_scalars.byteOffset, region_scalars.byteLength), 0, null, null);

      await GeoPNG.gpu.dispatchWaves(pixel_count, function (arg0_offset, arg1_count, arg2_global, arg3_local) {
        cl.clSetKernelArgMem(kernel, 0, 8, [d_in.mem]);
        cl.clSetKernelArgMem(kernel, 1, 8, [d_rids.mem]);
        cl.clSetKernelArgMem(kernel, 2, 8, [d_sc.mem]);
        cl.clSetKernelArgMem(kernel, 3, 8, [d_out.mem]);
        cl.clSetKernelArgU32(kernel, 4, 4, [arg0_offset]);
        cl.clSetKernelArgU32(kernel, 5, 4, [arg1_count]);
        cl.clSetKernelArgU32(kernel, 6, 4, [num_regions]);
        cl.clSetKernelArgF32(kernel, 7, 4, [fallback_scalar]);
        cl.clEnqueueNDRangeKernel(GeoPNG.gpu._queue, kernel, 1, null, [arg2_global], [arg3_local], 0, null, null);
      });

      cl.clEnqueueReadBuffer(GeoPNG.gpu._queue, d_out.mem, 1, 0, bytes, out_buf, 0, null, null);
      return out_buf;
    });
  };

  /**
   * Computes fp64 per-region sums over a big-endian float32 RGBA raster on the NVIDIA GPU.
   * @alias GeoPNG.gpu.regionalSumRGBA
   *
   * @param {Buffer|Uint8Array} arg0_in_rgba
   * @param {Int32Array} arg1_region_ids
   * @param {number} arg2_num_regions
   * @param {Object} [arg3_options]
   *
   * @returns {Promise<Float64Array|null>}
   */
  GeoPNG.gpu.regionalSumRGBA = async function (arg0_in_rgba, arg1_region_ids, arg2_num_regions, arg3_options) {
    //Convert from parameters
    let in_rgba = arg0_in_rgba;
    let num_regions = Math.max(1, Math.floor(Number(arg2_num_regions) || 1));
    let options = (arg3_options) ? arg3_options : {};
    let region_ids = arg1_region_ids;

    //Guard clauses
    if (!in_rgba || !region_ids) return null;
    let pixel_count = Math.floor(in_rgba.byteLength/4);
    let positive_only = (options.positive_only !== false) ? 1 : 0;

    if (GeoPNG.native && GeoPNG.native.isAvailable()) {
      let nat_sums = GeoPNG.native.regionalSumRGBA(in_rgba, region_ids, num_regions, Boolean(positive_only));
      if (nat_sums) return nat_sums;
    }
    if (!GeoPNG.gpu.shouldUseGPU(pixel_count)) return null;

    //Return statement
    return GeoPNG.gpu.runSerialised(async function () {
      let bytes = pixel_count*4;
      let cl = GeoPNG.gpu._cl;
      let d_in = GeoPNG.gpu.acquireBuffer("rsum_in", bytes, 4n);
      let d_rids = GeoPNG.gpu.acquireBuffer("rsum_rids", bytes, 4n);
      let d_sums = GeoPNG.gpu.acquireBuffer("rsum_out", num_regions*8, 1n);
      let kernel = GeoPNG.gpu._kernels.regional_sum_be_rgba;
      let zero_pattern = Buffer.alloc(8, 0);

      if (!d_in || !d_rids || !d_sums || !kernel) return null;

      cl.clEnqueueWriteBuffer(GeoPNG.gpu._queue, d_in.mem, 1, 0, bytes, in_rgba, 0, null, null);
      if (d_rids._cache_ref !== region_ids) {
        cl.clEnqueueWriteBuffer(GeoPNG.gpu._queue, d_rids.mem, 1, 0, bytes, new Uint8Array(region_ids.buffer, region_ids.byteOffset, bytes), 0, null, null);
        d_rids._cache_ref = region_ids;
      }
      cl.clEnqueueFillBuffer(GeoPNG.gpu._queue, d_sums.mem, zero_pattern, 8, 0, num_regions*8, 0, null, null);

      await GeoPNG.gpu.dispatchWaves(pixel_count, function (arg0_offset, arg1_count, arg2_global, arg3_local) {
        cl.clSetKernelArgMem(kernel, 0, 8, [d_in.mem]);
        cl.clSetKernelArgMem(kernel, 1, 8, [d_rids.mem]);
        cl.clSetKernelArgMem(kernel, 2, 8, [d_sums.mem]);
        cl.clSetKernelArgU32(kernel, 3, 4, [arg0_offset]);
        cl.clSetKernelArgU32(kernel, 4, 4, [arg1_count]);
        cl.clSetKernelArgU32(kernel, 5, 4, [num_regions]);
        cl.clSetKernelArgU32(kernel, 6, 4, [positive_only]);
        cl.clEnqueueNDRangeKernel(GeoPNG.gpu._queue, kernel, 1, null, [arg2_global], [arg3_local], 0, null, null);
      });

      let host_bytes = Buffer.allocUnsafe(num_regions*8);
      cl.clEnqueueReadBuffer(GeoPNG.gpu._queue, d_sums.mem, 1, 0, num_regions*8, host_bytes, 0, null, null);
      return new Float64Array(host_bytes.buffer, host_bytes.byteOffset, num_regions);
    });
  };

  /**
   * Converts a big-endian float32 RGBA raster to big-endian uint32 RGBA on the NVIDIA GPU.
   * @alias GeoPNG.gpu.convertF32ToU32RGBA
   *
   * @param {Buffer|Uint8Array} arg0_in_rgba
   * @param {string} [arg1_rounding_method="round"] - "ceil" or "round"
   *
   * @returns {Promise<Buffer|null>}
   */
  GeoPNG.gpu.convertF32ToU32RGBA = async function (arg0_in_rgba, arg1_rounding_method) {
    //Convert from parameters
    let in_rgba = arg0_in_rgba;
    let mode = (arg1_rounding_method === "ceil") ? 0 : 1;

    //Guard clauses
    if (!in_rgba) return null;
    let pixel_count = Math.floor(in_rgba.byteLength/4);

    if (GeoPNG.native && GeoPNG.native.isAvailable()) {
      let nat_out = GeoPNG.native.convertF32ToU32RGBA(in_rgba, mode);
      if (nat_out) return nat_out;
    }
    if (!GeoPNG.gpu.shouldUseGPU(pixel_count)) return null;

    //Return statement
    return GeoPNG.gpu.runSerialised(async function () {
      let bytes = pixel_count*4;
      let cl = GeoPNG.gpu._cl;
      let d_in = GeoPNG.gpu.acquireBuffer("conv_in", bytes, 4n);
      let d_out = GeoPNG.gpu.acquireBuffer("conv_out", bytes, 2n);
      let kernel = GeoPNG.gpu._kernels.convert_f32_to_u32_be_rgba;
      let out_buf = Buffer.allocUnsafe(bytes);

      if (!d_in || !d_out || !kernel) return null;

      cl.clEnqueueWriteBuffer(GeoPNG.gpu._queue, d_in.mem, 1, 0, bytes, in_rgba, 0, null, null);
      await GeoPNG.gpu.dispatchWaves(pixel_count, function (arg0_offset, arg1_count, arg2_global, arg3_local) {
        cl.clSetKernelArgMem(kernel, 0, 8, [d_in.mem]);
        cl.clSetKernelArgMem(kernel, 1, 8, [d_out.mem]);
        cl.clSetKernelArgU32(kernel, 2, 4, [arg0_offset]);
        cl.clSetKernelArgU32(kernel, 3, 4, [arg1_count]);
        cl.clSetKernelArgU32(kernel, 4, 4, [mode]);
        cl.clEnqueueNDRangeKernel(GeoPNG.gpu._queue, kernel, 1, null, [arg2_global], [arg3_local], 0, null, null);
      });

      cl.clEnqueueReadBuffer(GeoPNG.gpu._queue, d_out.mem, 1, 0, bytes, out_buf, 0, null, null);
      return out_buf;
    });
  };
}
