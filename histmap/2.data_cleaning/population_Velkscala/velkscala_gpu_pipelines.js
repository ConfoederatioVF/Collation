//Initialise Velkscala Antiquity Native C++20 & OpenCL GPU Accelerator Pipeline
{
  if (!global.population_Velkscala_accel)
    /**
     * Native C++20 (`velkscala_accel.dll`) and OpenCL GPU kernel bridge for Velkscala antiquity Viscount overlay.
     *
     * @namespace population_Velkscala_accel
     */
    global.population_Velkscala_accel = {};

  population_Velkscala_accel._fn = null;
  population_Velkscala_accel._init_attempted = false;
  population_Velkscala_accel._init_error = null;
  population_Velkscala_accel._ocl_registered = false;
  population_Velkscala_accel._ready = false;

  population_Velkscala_accel._opencl_kernel_source = [
    "inline uint v_bswap32(uint v) {",
    "  return ((v & 0x000000FFu) << 24u) |",
    "         ((v & 0x0000FF00u) << 8u)  |",
    "         ((v & 0x00FF0000u) >> 8u)  |",
    "         ((v & 0xFF000000u) >> 24u);",
    "}",
    "",
    "inline float v_decode_be_f32(uint raw) {",
    "  if (raw == 0u) return 0.0f;",
    "  float v = as_float(v_bswap32(raw));",
    "  return isfinite(v) ? v : 0.0f;",
    "}",
    "",
    "inline uint v_encode_be_pos_f32(float v) {",
    "  if (!isfinite(v) || v <= 0.0f) return 0u;",
    "  return v_bswap32(as_uint(v));",
    "}",
    "",
    "__kernel void velkscala_seam_init(",
    "  __global const uint* popc_rgba,",
    "  __global const uchar* owner_grid,",
    "  __global const float* land_area,",
    "  __global const float* bfs_dist,",
    "  __global float* ext_a,",
    "  __global float* ext_b,",
    "  const uint width,",
    "  const uint height,",
    "  const float seam_px",
    ") {",
    "  uint idx = get_global_id(0);",
    "  uint total = width * height;",
    "  if (idx >= total) return;",
    "  float d = bfs_dist[idx];",
    "  if (d > seam_px) { ext_a[idx] = 0.0f; ext_b[idx] = 0.0f; return; }",
    "  if (owner_grid[idx] == 0) {",
    "    float pv = v_decode_be_f32(popc_rgba[idx]);",
    "    ext_a[idx] = (pv > 0.0f) ? pv : 0.0f;",
    "    ext_b[idx] = ext_a[idx];",
    "    return;",
    "  }",
    "  int sr = (int)(idx / width);",
    "  int sc = (int)(idx - (uint)sr * width);",
    "  float acc = 0.0f;",
    "  int cnt = 0;",
    "  for (int dr = -2; dr <= 2; dr++) {",
    "    int nr = sr + dr;",
    "    if (nr < 0 || nr >= (int)height) continue;",
    "    for (int dc = -2; dc <= 2; dc++) {",
    "      int nc = sc + dc;",
    "      if (nc < 0 || nc >= (int)width) continue;",
    "      uint np = (uint)nr * width + (uint)nc;",
    "      if (owner_grid[np] == 0 && land_area[np] > 0.0f) {",
    "        float pv = v_decode_be_f32(popc_rgba[np]);",
    "        acc += (pv > 0.0f) ? pv : 0.0f;",
    "        cnt++;",
    "      }",
    "    }",
    "  }",
    "  float init_v = (cnt > 0) ? (acc / (float)cnt) : 0.0f;",
    "  ext_a[idx] = init_v;",
    "  ext_b[idx] = init_v;",
    "}",
    "",
    "__kernel void velkscala_harmonic_step(",
    "  __global const uint* seam_pixels,",
    "  __global const uchar* owner_grid,",
    "  __global const float* land_area,",
    "  __global const float* bfs_dist,",
    "  __global const float* src_g,",
    "  __global float* dst_g,",
    "  const uint seam_count,",
    "  const uint width,",
    "  const uint height,",
    "  const float seam_px",
    ") {",
    "  uint gid = get_global_id(0);",
    "  if (gid >= seam_count) return;",
    "  uint sp = seam_pixels[gid];",
    "  uint r = sp / width;",
    "  uint c = sp - r * width;",
    "  float w_sum = 0.0f;",
    "  float v_sum = 0.0f;",
    "  int nbrs[4];",
    "  nbrs[0] = (r > 0u) ? (int)(sp - width) : -1;",
    "  nbrs[1] = (r + 1u < height) ? (int)(sp + width) : -1;",
    "  nbrs[2] = (c > 0u) ? (int)(sp - 1u) : -1;",
    "  nbrs[3] = (c + 1u < width) ? (int)(sp + 1u) : -1;",
    "  for (int y = 0; y < 4; y++) {",
    "    int nb = nbrs[y];",
    "    if (nb < 0) continue;",
    "    if (bfs_dist[nb] <= seam_px && (owner_grid[nb] > 0 || land_area[nb] > 0.0f)) {",
    "      float wt = (owner_grid[nb] == 0) ? 2.0f : 1.0f;",
    "      v_sum += wt * src_g[nb];",
    "      w_sum += wt;",
    "    }",
    "  }",
    "  dst_g[sp] = (w_sum > 0.0f) ? (v_sum / w_sum) : src_g[sp];",
    "}",
    "",
    "__kernel void velkscala_antiquity_blend(",
    "  __global const uint* grid_a_rgba,",
    "  __global const uint* grid_b_rgba,",
    "  __global const uchar* owner_grid,",
    "  __global const float* land_area,",
    "  __global const float* bfs_dist,",
    "  __global const float* ext_smooth,",
    "  __global uint* urbc_rgba,",
    "  __global uint* popc_rgba,",
    "  __global uint* rurc_rgba,",
    "  __global uint* popd_rgba,",
    "  const uint offset,",
    "  const uint count,",
    "  const float frac,",
    "  const float seam_px",
    ") {",
    "  uint gid = get_global_id(0);",
    "  if (gid >= count) return;",
    "  uint idx = offset + gid;",
    "  if (owner_grid[idx] == 0) return;",
    "  float va = v_decode_be_f32(grid_a_rgba[idx]);",
    "  float vb = v_decode_be_f32(grid_b_rgba[idx]);",
    "  if (va < 0.0f) va = 0.0f;",
    "  if (vb < 0.0f) vb = 0.0f;",
    "  float v_vis = (va > 1e-4f && vb > 1e-4f) ?",
    "    exp((1.0f - frac) * log(va) + frac * log(vb)) :",
    "    ((1.0f - frac) * va + frac * vb);",
    "  float d = bfs_dist[idx];",
    "  float ext_v = ext_smooth[idx];",
    "  if (v_vis > 0.0f && d <= seam_px && ext_v > 0.0f) {",
    "    float w_cos = 0.5f * (1.0f - cos(3.141592653589793f * d / seam_px));",
    "    v_vis = w_cos * v_vis + (1.0f - w_cos) * ext_v;",
    "  }",
    "  float u_val = v_decode_be_f32(urbc_rgba[idx]);",
    "  if (u_val < 0.0f) u_val = 0.0f;",
    "  float p_val = fmax(0.0f, v_vis);",
    "  float u_eff = fmin(u_val, p_val);",
    "  float r_val = fmax(0.0f, p_val - u_eff);",
    "  float la = land_area[idx];",
    "  float d_val = (la > 0.0f) ? (p_val / la) : 0.0f;",
    "  urbc_rgba[idx] = v_encode_be_pos_f32(u_eff);",
    "  popc_rgba[idx] = v_encode_be_pos_f32(p_val);",
    "  rurc_rgba[idx] = v_encode_be_pos_f32(r_val);",
    "  popd_rgba[idx] = v_encode_be_pos_f32(d_val);",
    "}"
  ].join("\n");

  /**
   * Registers the Velkscala OpenCL kernel program with GeoPNG.gpu when available.
   * @alias population_Velkscala_accel.ensureOpenCLRegistered
   */
  population_Velkscala_accel.ensureOpenCLRegistered = function () {
    //Guard clause
    if (population_Velkscala_accel._ocl_registered) return;
    if (global.GeoPNG && GeoPNG.gpu && typeof GeoPNG.gpu.registerKernelProgram === "function") {
      GeoPNG.gpu.registerKernelProgram(
        "velkscala",
        population_Velkscala_accel._opencl_kernel_source,
        ["velkscala_seam_init", "velkscala_harmonic_step", "velkscala_antiquity_blend"]
      );
      population_Velkscala_accel._ocl_registered = true;
    }
  };

  /**
   * Returns configured BelowNormal C++ worker thread count.
   * @alias population_Velkscala_accel.getThreadCount
   *
   * @returns {number}
   */
  population_Velkscala_accel.getThreadCount = function () {
    //Declare local instance variables
    let t = (global.GeoPNG && GeoPNG.native && typeof GeoPNG.native.getThreadCount === "function") ?
      GeoPNG.native.getThreadCount() : 8;

    //Return statement
    return Math.max(1, Math.min(16, Number(t) || 8));
  };

  /**
   * Loads `native/velkscala_accel.dll` via koffi.
   * @alias population_Velkscala_accel.initNative
   *
   * @returns {boolean}
   */
  population_Velkscala_accel.initNative = function () {
    //Guard clauses
    if (population_Velkscala_accel._ready) return true;
    if (population_Velkscala_accel._init_attempted) return false;
    population_Velkscala_accel._init_attempted = true;

    if (global.GeoPNG && GeoPNG.compute_limits && GeoPNG.compute_limits.native && GeoPNG.compute_limits.native.enabled === false)
      return false;
    if (typeof require === "undefined" || process.platform !== "win32") return false;
    if (typeof process !== "undefined" && process.type === "renderer") return false;

    //Declare local instance variables
    let candidates = [];
    let dll_path = null;
    let fs_mod = (typeof global.fs !== "undefined") ? global.fs : require("fs");
    let path_mod = (typeof global.path !== "undefined") ? global.path : require("path");

    if (typeof __dirname !== "undefined")
      candidates.push(path_mod.join(__dirname, "native", "velkscala_accel.dll"));
    if (typeof process !== "undefined" && process.cwd)
      candidates.push(path_mod.join(process.cwd(), "histmap/2.data_cleaning/population_Velkscala/native/velkscala_accel.dll"));
    if (typeof global.main_dir === "string")
      candidates.push(path_mod.join(global.main_dir, "histmap/2.data_cleaning/population_Velkscala/native/velkscala_accel.dll"));

    for (let i = 0; i < candidates.length; i++)
      if (candidates[i] && fs_mod.existsSync(candidates[i])) {
        dll_path = candidates[i];
        break;
      }
    if (!dll_path) {
      population_Velkscala_accel._init_error = "velkscala_accel.dll not found.";
      return false;
    }

    try {
      let koffi = require("koffi");
      let lib = koffi.load(dll_path);
      population_Velkscala_accel._fn = {
        velkscala_antiquity_overlay: lib.func("void velkscala_antiquity_overlay(const uint8_t*, const uint8_t*, const uint8_t*, const float*, const float*, const uint32_t*, int, const uint32_t*, int, _Inout_ uint8_t*, _Inout_ uint8_t*, _Inout_ uint8_t*, _Inout_ uint8_t*, int, int, float, int, int)"),
        velkscala_shutdown: lib.func("void velkscala_shutdown()")
      };
      population_Velkscala_accel._ready = true;
      population_Velkscala_accel._init_error = null;

      //Return statement
      return true;
    } catch (e) {
      population_Velkscala_accel._init_error = e.message || String(e);
      return false;
    }
  };

  /**
   * Returns true if `velkscala_accel.dll` is loaded and ready.
   * @alias population_Velkscala_accel.isNativeAvailable
   *
   * @returns {boolean}
   */
  population_Velkscala_accel.isNativeAvailable = function () {
    //Function body
    if (!population_Velkscala_accel._ready && !population_Velkscala_accel._init_attempted)
      population_Velkscala_accel.initNative();

    //Return statement
    return Boolean(population_Velkscala_accel._ready);
  };

  /**
   * Cleanly joins native C++ threads and releases scratch buffers.
   * @alias population_Velkscala_accel.shutdown
   */
  population_Velkscala_accel.shutdown = function () {
    //Guard clause
    if (!population_Velkscala_accel._ready || !population_Velkscala_accel._fn) return;

    try { population_Velkscala_accel._fn.velkscala_shutdown(); } catch (e) {}
  };

  /**
   * Executes full Velkscala antiquity Viscount domain overlay on native C++20 threads or OpenCL GPU.
   * @alias population_Velkscala_accel.velkscalaAntiquityOverlayRGBA
   *
   * @param {Object} arg0_params
   *
   * @returns {Promise<{popc_rgba: Buffer, popd_rgba: Buffer, rurc_rgba: Buffer, urbc_rgba: Buffer}|null>}
   */
  population_Velkscala_accel.velkscalaAntiquityOverlayRGBA = async function (arg0_params) {
    //Convert from parameters
    let p = (arg0_params) ? arg0_params : {};

    //Declare local instance variables
    let bfs_dist = p.bfs_dist;
    let frac = Number(p.frac) || 0;
    let grid_a_rgba = p.grid_a_rgba;
    let grid_b_rgba = p.grid_b_rgba;
    let height = Number(p.height) || 2160;
    let land_area = p.land_area;
    let owner_grid = p.owner_grid;
    let popc_rgba = p.popc_rgba;
    let popd_rgba = p.popd_rgba;
    let rurc_rgba = p.rurc_rgba;
    let seam_pixels = p.seam_pixels;
    let seam_px = Number(p.seam_px) || 16;
    let static_key = p.static_key || "velk_default";
    let urbc_rgba = p.urbc_rgba;
    let width = Number(p.width) || 4320;
    let total_px = width*height;

    //Guard clauses
    if (!grid_a_rgba || !grid_b_rgba || !popc_rgba || !urbc_rgba || !rurc_rgba || !popd_rgba || !owner_grid || !land_area || !bfs_dist)
      return null;

    //Native C++20 BelowNormal thread-pool path
    if (p.viscount_pixels && population_Velkscala_accel.isNativeAvailable()) {
      let popc_out = Buffer.from(popc_rgba);
      let popd_out = Buffer.from(popd_rgba);
      let rurc_out = Buffer.from(rurc_rgba);
      let seam_cnt = (seam_pixels) ? seam_pixels.length : 0;
      let seam_u32 = (seam_pixels instanceof Uint32Array) ? seam_pixels : Uint32Array.from(seam_pixels || []);
      let urbc_out = Buffer.from(urbc_rgba);
      let vis_u32 = (p.viscount_pixels instanceof Uint32Array) ? p.viscount_pixels : Uint32Array.from(p.viscount_pixels);

      population_Velkscala_accel._fn.velkscala_antiquity_overlay(
        grid_a_rgba,
        grid_b_rgba,
        owner_grid,
        land_area,
        bfs_dist,
        seam_u32,
        seam_cnt,
        vis_u32,
        vis_u32.length,
        urbc_out,
        popc_out,
        rurc_out,
        popd_out,
        width,
        height,
        frac,
        seam_px,
        population_Velkscala_accel.getThreadCount()
      );

      //Return statement
      return {
        popc_rgba: popc_out,
        popd_rgba: popd_out,
        rurc_rgba: rurc_out,
        urbc_rgba: urbc_out
      };
    }

    population_Velkscala_accel.ensureOpenCLRegistered();
    if (!global.GeoPNG || !GeoPNG.gpu || !GeoPNG.gpu.shouldUseGPU(total_px)) return null;

    //Return statement
    return GeoPNG.gpu.runSerialised(async function () {
      let bytes = total_px*4;
      let cl = GeoPNG.gpu._cl;
      let d_bfs = GeoPNG.gpu.acquireBuffer("velk_bfs", bytes, 4n);
      let d_ext_a = GeoPNG.gpu.acquireBuffer("velk_ext_a", bytes, 1n);
      let d_ext_b = GeoPNG.gpu.acquireBuffer("velk_ext_b", bytes, 1n);
      let d_ga = GeoPNG.gpu.acquireBuffer("velk_ga", bytes, 4n);
      let d_gb = GeoPNG.gpu.acquireBuffer("velk_gb", bytes, 4n);
      let d_la = GeoPNG.gpu.acquireBuffer("velk_la", bytes, 4n);
      let d_owner = GeoPNG.gpu.acquireBuffer("velk_owner", total_px, 4n);
      let d_popc = GeoPNG.gpu.acquireBuffer("velk_popc", bytes, 1n);
      let d_popd = GeoPNG.gpu.acquireBuffer("velk_popd", bytes, 1n);
      let d_rurc = GeoPNG.gpu.acquireBuffer("velk_rurc", bytes, 1n);
      let d_seam = (seam_pixels && seam_pixels.length > 0) ?
        GeoPNG.gpu.acquireBuffer("velk_seam_idx", seam_pixels.byteLength, 4n) : null;
      let d_urbc = GeoPNG.gpu.acquireBuffer("velk_urbc", bytes, 1n);
      let k_blend = GeoPNG.gpu._kernels.velkscala_antiquity_blend;
      let k_harm = GeoPNG.gpu._kernels.velkscala_harmonic_step;
      let k_init = GeoPNG.gpu._kernels.velkscala_seam_init;

      if (!d_bfs || !d_ext_a || !d_ext_b || !d_ga || !d_gb || !d_la || !d_owner || !d_popc || !d_popd || !d_rurc || !d_urbc || !k_blend || !k_harm || !k_init)
        return null;

      if (d_owner._cache_key !== static_key) {
        cl.clEnqueueWriteBuffer(GeoPNG.gpu._queue, d_owner.mem, 1, 0, total_px, owner_grid, 0, null, null);
        d_owner._cache_key = static_key;
      }
      if (d_la._cache_key !== static_key) {
        cl.clEnqueueWriteBuffer(GeoPNG.gpu._queue, d_la.mem, 1, 0, bytes, new Uint8Array(land_area.buffer, land_area.byteOffset, bytes), 0, null, null);
        d_la._cache_key = static_key;
      }
      if (d_bfs._cache_key !== static_key) {
        cl.clEnqueueWriteBuffer(GeoPNG.gpu._queue, d_bfs.mem, 1, 0, bytes, new Uint8Array(bfs_dist.buffer, bfs_dist.byteOffset, bytes), 0, null, null);
        d_bfs._cache_key = static_key;
      }
      if (d_seam && seam_pixels && seam_pixels.length > 0 && d_seam._cache_key !== static_key) {
        cl.clEnqueueWriteBuffer(GeoPNG.gpu._queue, d_seam.mem, 1, 0, seam_pixels.byteLength, new Uint8Array(seam_pixels.buffer, seam_pixels.byteOffset, seam_pixels.byteLength), 0, null, null);
        d_seam._cache_key = static_key;
      }

      if (d_ga._cache_ref !== grid_a_rgba) {
        cl.clEnqueueWriteBuffer(GeoPNG.gpu._queue, d_ga.mem, 1, 0, bytes, grid_a_rgba, 0, null, null);
        d_ga._cache_ref = grid_a_rgba;
      }
      if (d_gb._cache_ref !== grid_b_rgba) {
        cl.clEnqueueWriteBuffer(GeoPNG.gpu._queue, d_gb.mem, 1, 0, bytes, grid_b_rgba, 0, null, null);
        d_gb._cache_ref = grid_b_rgba;
      }

      cl.clEnqueueWriteBuffer(GeoPNG.gpu._queue, d_popc.mem, 1, 0, bytes, popc_rgba, 0, null, null);
      cl.clEnqueueWriteBuffer(GeoPNG.gpu._queue, d_urbc.mem, 1, 0, bytes, urbc_rgba, 0, null, null);
      cl.clEnqueueWriteBuffer(GeoPNG.gpu._queue, d_rurc.mem, 1, 0, bytes, rurc_rgba, 0, null, null);
      cl.clEnqueueWriteBuffer(GeoPNG.gpu._queue, d_popd.mem, 1, 0, bytes, popd_rgba, 0, null, null);

      let local_size = Math.max(32, Number(GeoPNG.compute_limits.gpu.workgroup_size) || 256);

      if (d_seam && seam_pixels && seam_pixels.length > 0) {
        let init_global = Math.ceil(total_px/local_size)*local_size;
        cl.clSetKernelArgMem(k_init, 0, 8, [d_popc.mem]);
        cl.clSetKernelArgMem(k_init, 1, 8, [d_owner.mem]);
        cl.clSetKernelArgMem(k_init, 2, 8, [d_la.mem]);
        cl.clSetKernelArgMem(k_init, 3, 8, [d_bfs.mem]);
        cl.clSetKernelArgMem(k_init, 4, 8, [d_ext_a.mem]);
        cl.clSetKernelArgMem(k_init, 5, 8, [d_ext_b.mem]);
        cl.clSetKernelArgU32(k_init, 6, 4, [width]);
        cl.clSetKernelArgU32(k_init, 7, 4, [height]);
        cl.clSetKernelArgF32(k_init, 8, 4, [seam_px]);
        cl.clEnqueueNDRangeKernel(GeoPNG.gpu._queue, k_init, 1, null, [init_global], [local_size], 0, null, null);

        let seam_count = seam_pixels.length;
        let seam_global = Math.ceil(seam_count/local_size)*local_size;

        for (let it = 0; it < seam_px; it++) {
          let src_mem = (it % 2 === 0) ? d_ext_a.mem : d_ext_b.mem;
          let dst_mem = (it % 2 === 0) ? d_ext_b.mem : d_ext_a.mem;
          cl.clSetKernelArgMem(k_harm, 0, 8, [d_seam.mem]);
          cl.clSetKernelArgMem(k_harm, 1, 8, [d_owner.mem]);
          cl.clSetKernelArgMem(k_harm, 2, 8, [d_la.mem]);
          cl.clSetKernelArgMem(k_harm, 3, 8, [d_bfs.mem]);
          cl.clSetKernelArgMem(k_harm, 4, 8, [src_mem]);
          cl.clSetKernelArgMem(k_harm, 5, 8, [dst_mem]);
          cl.clSetKernelArgU32(k_harm, 6, 4, [seam_count]);
          cl.clSetKernelArgU32(k_harm, 7, 4, [width]);
          cl.clSetKernelArgU32(k_harm, 8, 4, [height]);
          cl.clSetKernelArgF32(k_harm, 9, 4, [seam_px]);
          cl.clEnqueueNDRangeKernel(GeoPNG.gpu._queue, k_harm, 1, null, [seam_global], [local_size], 0, null, null);
        }
        cl.clFinish(GeoPNG.gpu._queue);
      } else {
        let zero_f32 = Buffer.alloc(4, 0);
        cl.clEnqueueFillBuffer(GeoPNG.gpu._queue, d_ext_a.mem, zero_f32, 4, 0, bytes, 0, null, null);
        cl.clEnqueueFillBuffer(GeoPNG.gpu._queue, d_ext_b.mem, zero_f32, 4, 0, bytes, 0, null, null);
      }

      let ext_smooth_mem = (seam_px % 2 === 0) ? d_ext_a.mem : d_ext_b.mem;

      await GeoPNG.gpu.dispatchWaves(total_px, function (arg0_offset, arg1_count, arg2_global, arg3_local) {
        cl.clSetKernelArgMem(k_blend, 0, 8, [d_ga.mem]);
        cl.clSetKernelArgMem(k_blend, 1, 8, [d_gb.mem]);
        cl.clSetKernelArgMem(k_blend, 2, 8, [d_owner.mem]);
        cl.clSetKernelArgMem(k_blend, 3, 8, [d_la.mem]);
        cl.clSetKernelArgMem(k_blend, 4, 8, [d_bfs.mem]);
        cl.clSetKernelArgMem(k_blend, 5, 8, [ext_smooth_mem]);
        cl.clSetKernelArgMem(k_blend, 6, 8, [d_urbc.mem]);
        cl.clSetKernelArgMem(k_blend, 7, 8, [d_popc.mem]);
        cl.clSetKernelArgMem(k_blend, 8, 8, [d_rurc.mem]);
        cl.clSetKernelArgMem(k_blend, 9, 8, [d_popd.mem]);
        cl.clSetKernelArgU32(k_blend, 10, 4, [arg0_offset]);
        cl.clSetKernelArgU32(k_blend, 11, 4, [arg1_count]);
        cl.clSetKernelArgF32(k_blend, 12, 4, [frac]);
        cl.clSetKernelArgF32(k_blend, 13, 4, [seam_px]);
        cl.clEnqueueNDRangeKernel(GeoPNG.gpu._queue, k_blend, 1, null, [arg2_global], [arg3_local], 0, null, null);
      });

      let out_popc = Buffer.allocUnsafe(bytes);
      let out_popd = Buffer.allocUnsafe(bytes);
      let out_rurc = Buffer.allocUnsafe(bytes);
      let out_urbc = Buffer.allocUnsafe(bytes);

      cl.clEnqueueReadBuffer(GeoPNG.gpu._queue, d_urbc.mem, 0, 0, bytes, out_urbc, 0, null, null);
      cl.clEnqueueReadBuffer(GeoPNG.gpu._queue, d_popc.mem, 0, 0, bytes, out_popc, 0, null, null);
      cl.clEnqueueReadBuffer(GeoPNG.gpu._queue, d_rurc.mem, 0, 0, bytes, out_rurc, 0, null, null);
      cl.clEnqueueReadBuffer(GeoPNG.gpu._queue, d_popd.mem, 1, 0, bytes, out_popd, 0, null, null);

      return {
        popc_rgba: out_popc,
        popd_rgba: out_popd,
        rurc_rgba: out_rurc,
        urbc_rgba: out_urbc
      };
    });
  };

  population_Velkscala_accel.ensureOpenCLRegistered();

  if (typeof process !== "undefined" && typeof process.on === "function")
    process.on("exit", function () {
      population_Velkscala_accel.shutdown();
    });
}
