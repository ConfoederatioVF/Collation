//Initialise Stadestér Native C++20 Accelerator Bridge
{
  if (!global.population_Stadester_native)
    /**
     * Native C++20 AVX2 BelowNormal thread-pool bridge (`stadester_accel.dll`) for modern GHSL demographic reconciliation.
     *
     * @namespace population_Stadester_native
     */
    global.population_Stadester_native = {};

  population_Stadester_native._fn = null;
  population_Stadester_native._init_attempted = false;
  population_Stadester_native._init_error = null;
  population_Stadester_native._ready = false;

  /**
   * Resolves configured thread count (bounded [1, 16]).
   * @alias population_Stadester_native.getThreadCount
   *
   * @returns {number}
   */
  population_Stadester_native.getThreadCount = function () {
    //Declare local instance variables
    let nat_fn = (global.GeoPNG && GeoPNG.native && typeof GeoPNG.native.getThreadCount === "function") ?
      GeoPNG.native.getThreadCount() : 8;

    //Return statement
    return Math.max(1, Math.min(16, Number(nat_fn) || 8));
  };

  /**
   * Loads `native/stadester_accel.dll` via koffi and binds exports.
   * @alias population_Stadester_native.init
   *
   * @returns {boolean}
   */
  population_Stadester_native.init = function () {
    //Guard clauses
    if (population_Stadester_native._ready) return true;
    if (population_Stadester_native._init_attempted) return false;
    population_Stadester_native._init_attempted = true;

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
      candidates.push(path_mod.join(__dirname, "native", "stadester_accel.dll"));
    if (typeof process !== "undefined" && process.cwd)
      candidates.push(path_mod.join(process.cwd(), "histmap/2.data_cleaning/population_Stadester/native/stadester_accel.dll"));
    if (typeof global.main_dir === "string")
      candidates.push(path_mod.join(global.main_dir, "histmap/2.data_cleaning/population_Stadester/native/stadester_accel.dll"));

    for (let i = 0; i < candidates.length; i++)
      if (candidates[i] && fs_mod.existsSync(candidates[i])) {
        dll_path = candidates[i];
        break;
      }
    if (!dll_path) {
      population_Stadester_native._init_error = "stadester_accel.dll not found.";
      return false;
    }

    try {
      let koffi = require("koffi");
      let lib = koffi.load(dll_path);
      population_Stadester_native._fn = {
        stadester_reconcile_ghsl_modern: lib.func("void stadester_reconcile_ghsl_modern(const uint8_t*, const uint8_t*, _Out_ uint8_t*, _Out_ uint8_t*, _Out_ uint8_t*, int, int)"),
        stadester_shutdown: lib.func("void stadester_shutdown()")
      };
      population_Stadester_native._ready = true;
      population_Stadester_native._init_error = null;

      //Return statement
      return true;
    } catch (e) {
      population_Stadester_native._init_error = e.message || String(e);
      return false;
    }
  };

  /**
   * Returns true if `stadester_accel.dll` is loaded and ready.
   * @alias population_Stadester_native.isAvailable
   *
   * @returns {boolean}
   */
  population_Stadester_native.isAvailable = function () {
    //Function body
    if (!population_Stadester_native._ready && !population_Stadester_native._init_attempted)
      population_Stadester_native.init();

    //Return statement
    return Boolean(population_Stadester_native._ready);
  };

  /**
   * Executes zero-alloc modern-era (1975-2026) GHSL-preserved reconciliation natively.
   * @alias population_Stadester_native.reconcileGHSLModernRGBA
   *
   * @param {Buffer|Uint8Array} arg0_substrata_rgba
   * @param {Buffer|Uint8Array} arg1_urban_rgba
   *
   * @returns {{rural_rgba: Buffer, total_rgba: Buffer, urban_rgba: Buffer}|null}
   */
  population_Stadester_native.reconcileGHSLModernRGBA = function (arg0_substrata_rgba, arg1_urban_rgba) {
    //Convert from parameters
    let substrata_rgba = arg0_substrata_rgba;
    let urban_rgba = arg1_urban_rgba;

    //Guard clauses
    if (!substrata_rgba || !urban_rgba || !population_Stadester_native.isAvailable()) return null;

    //Declare local instance variables
    let bytes = substrata_rgba.byteLength;
    let pixel_count = Math.floor(bytes/4);
    let rural_out = Buffer.allocUnsafe(bytes);
    let total_out = Buffer.allocUnsafe(bytes);
    let urban_out = Buffer.allocUnsafe(bytes);

    //Function body
    population_Stadester_native._fn.stadester_reconcile_ghsl_modern(
      substrata_rgba,
      urban_rgba,
      rural_out,
      urban_out,
      total_out,
      pixel_count,
      population_Stadester_native.getThreadCount()
    );

    //Return statement
    return { rural_rgba: rural_out, total_rgba: total_out, urban_rgba: urban_out };
  };

  /**
   * Cleanly shuts down the native worker thread pool.
   * @alias population_Stadester_native.shutdown
   */
  population_Stadester_native.shutdown = function () {
    //Guard clause
    if (!population_Stadester_native._ready || !population_Stadester_native._fn) return;

    try { population_Stadester_native._fn.stadester_shutdown(); } catch (e) {}
  };

  if (typeof process !== "undefined" && typeof process.on === "function")
    process.on("exit", function () {
      population_Stadester_native.shutdown();
    });
}
