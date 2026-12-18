{
  //Import libraries
  let fs = (typeof global !== "undefined" && global.fs && typeof global.fs.existsSync === "function") ? global.fs : require("node:fs");
  let os = require("node:os");
  let path = (typeof global !== "undefined" && global.path && typeof global.path.resolve === "function") ? global.path : require("node:path");
  let worker_threads_mod = require("node:worker_threads") || {};
  let Worker = worker_threads_mod.Worker || null;
  let isMainThread = (worker_threads_mod.isMainThread !== undefined) ? worker_threads_mod.isMainThread : true;
  let parentPort = worker_threads_mod.parentPort || null;
  let workerData = worker_threads_mod.workerData || null;
  let pngjs_mod = (typeof global !== "undefined" && global.pngjs && global.pngjs.PNG) ? global.pngjs : require("pngjs");
  let PNG = (pngjs_mod && pngjs_mod.PNG) ? pngjs_mod.PNG : null;

  let DC_8 = [0, 1, 1, 1, 0, -1, -1, -1];
  let DR_8 = [-1, -1, 0, 1, 1, 1, 0, -1];
  let GRID_H = 2160;
  let GRID_W = 4320;
  let MACRO_C = 60;
  let MACRO_R = 30;
  let SUB_C = 360;
  let SUB_R = 180;
  let TOP_MACROS = 32;
  let TOTAL_PIXELS = GRID_W*GRID_H;
  let WATERSHED_EPOCHS = [-10000, -9000, -8000, -7000, -6000, -5000, -4000, -3000, -2000, -1000, 0];

  let _base_class_cache = new Map();
  let _binned_lru = new Map();
  let _cached_unit_sphere = null;
  let _land_area_lru = new Map();
  let _subngini_zero_cache = null;
  let _watershed_lru = new Map();

  let buildSingleBinnedRaster = null;

  /**
   * Precomputes and caches unit-sphere trigonometric lookup tables per grid row and column.
   *
   * @returns {{ cos_lat: Float64Array, cos_lon: Float64Array, sin_lat: Float64Array, sin_lon: Float64Array }}
   */
  let getUnitSphereTables = function () {
    //Guard clause
    if (_cached_unit_sphere) return _cached_unit_sphere;

    //Declare local instance variables
    let cos_lat = new Float64Array(GRID_H);
    let cos_lon = new Float64Array(GRID_W);
    let sin_lat = new Float64Array(GRID_H);
    let sin_lon = new Float64Array(GRID_W);

    //Function body
    for (let i = 0; i < GRID_H; i++) {
      let lat_rad = (90.0 - (i + 0.5)*(180.0/GRID_H))*Math.PI/180.0;
      cos_lat[i] = Math.cos(lat_rad);
      sin_lat[i] = Math.sin(lat_rad);
    }
    for (let i = 0; i < GRID_W; i++) {
      let lon_rad = (-180.0 + (i + 0.5)*(360.0/GRID_W))*Math.PI/180.0;
      cos_lon[i] = Math.cos(lon_rad);
      sin_lon[i] = Math.sin(lon_rad);
    }

    _cached_unit_sphere = {
      cos_lat: cos_lat,
      cos_lon: cos_lon,
      sin_lat: sin_lat,
      sin_lon: sin_lon
    };

    //Return statement
    return _cached_unit_sphere;
  };

  /**
   * Resolves canonical directory paths used by `admin_modern_binned`.
   *
   * @returns {Object}
   */
  let resolveRoots = function () {
    //Declare local instance variables
    let admin_dir = (typeof __dirname !== "undefined") ?
      __dirname :
      path.resolve(global.h2 || path.join(global.main_dir || process.cwd(), "histmap", "2.data_cleaning"), "admin_modern");
    let h2_dir = path.resolve(admin_dir, "..");
    let histmap_dir = path.resolve(h2_dir, "..");
    let h1_dir = path.join(histmap_dir, "1.data_raw");

    //Return statement
    return {
      admin_dir: admin_dir,
      c14_config_dir: path.join(h2_dir, "population_c14bazAAR", "config"),
      dyn_watersheds_dir: path.join(h2_dir, "population_c14bazAAR", "config", "dynamic_watersheds"),
      h1_dir: h1_dir,
      h2_dir: h2_dir,
      histmap_dir: histmap_dir,
      hollinger_la_dir: path.join(h1_dir, "landuse_Hollinger", "landarea", "3.rasters")
    };
  };

  /**
   * Returns source mask path, mask-local binned output directory, and metadata path per areal bin kind.
   *
   * @param {string} arg0_kind
   *
   * @returns {{ kind: string, meta_path: (string|null), out_dir: string, rgb_only: boolean, source_path: string }}
   */
  let getKindSpec = function (arg0_kind) {
    //Convert from parameters
    let kind = String(arg0_kind || "iso3");
    let roots = resolveRoots();

    //Return statement
    if (kind === "iso2") {
      let src_p = path.join(roots.h1_dir, "admin_modern", "iso2.png");
      return {
        kind: "iso2",
        meta_path: null,
        out_dir: path.join(path.dirname(src_p), "binned", "iso2"),
        rgb_only: true,
        source_path: src_p
      };
    } else if (kind === "hmd") {
      let src_p = path.join(roots.h1_dir, "admin_modern", "hmd.png");
      return {
        kind: "hmd",
        meta_path: null,
        out_dir: path.join(path.dirname(src_p), "binned", "hmd"),
        rgb_only: true,
        source_path: src_p
      };
    } else if (kind === "subngini") {
      let src_p = path.join(roots.h2_dir, "gini_SubNGini", "subnational_masks", "areal_masks.png");
      return {
        kind: "subngini",
        meta_path: path.join(roots.h2_dir, "gini_SubNGini", "subnational_masks", "areal_metadata.json"),
        out_dir: path.join(path.dirname(src_p), "binned"),
        rgb_only: false,
        source_path: src_p
      };
    } else if (kind === "bairoch_1913") {
      let src_p = path.join(roots.h2_dir, "professions_Bairoch", "geocodes_1913.png");
      return {
        kind: "bairoch_1913",
        meta_path: null,
        out_dir: path.join(path.dirname(src_p), "binned"),
        rgb_only: true,
        source_path: src_p
      };
    } else {
      let src_p = path.join(roots.h1_dir, "admin_modern", "geocodes.png");
      return {
        kind: "iso3",
        meta_path: null,
        out_dir: path.join(path.dirname(src_p), "binned", "iso3"),
        rgb_only: true,
        source_path: src_p
      };
    }
  };

  /**
   * Builds and returns the packed uint32 set of zero-value colour keys for `subngini`.
   *
   * @param {string|null} arg0_meta_path
   *
   * @returns {Set<number>}
   */
  let getZeroRgbaSet = function (arg0_meta_path) {
    //Convert from parameters
    let meta_path = arg0_meta_path;

    //Guard clauses
    if (!meta_path || !fs.existsSync(meta_path)) return new Set();
    if (_subngini_zero_cache && _subngini_zero_cache.path === meta_path)
      return _subngini_zero_cache.set;

    //Declare local instance variables
    let keys = null;
    let meta = JSON.parse(fs.readFileSync(meta_path, "utf8"));
    let zero_set = new Set();

    //Function body
    keys = Object.keys(meta);
    for (let i = 0; i < keys.length; i++) {
      let k = keys[i];
      let series = meta[k];
      let vals = series ? Object.values(series) : [];
      let all_zero = true;

      for (let x = 0; x < vals.length; x++) {
        let num = Number(vals[x]);
        if (Number.isFinite(num) && num !== 0) {
          all_zero = false;
          break;
        }
      }
      if (all_zero) {
        let parts = k.split(",").map(Number);
        if (parts.length >= 4) {
          let packed = (((parts[0] & 255) << 24) | ((parts[1] & 255) << 16) | ((parts[2] & 255) << 8) | (parts[3] & 255)) >>> 0;
          zero_set.add(packed);
        }
      }
    }
    _subngini_zero_cache = { path: meta_path, set: zero_set };

    //Return statement
    return zero_set;
  };

  /**
   * Loads and caches compact class IDs (`0` = uncovered, `1..N`) and reverse packed RGBA lookup for `arg0_kind`.
   *
   * @param {string} arg0_kind
   *
   * @returns {{ base_id: (Uint16Array|Uint32Array), id_to_lbl: Uint32Array, num_classes: number }}
   */
  let loadBaseClassGrid = function (arg0_kind) {
    //Convert from parameters
    let kind = String(arg0_kind || "iso3");

    //Guard clause
    if (_base_class_cache.has(kind)) return _base_class_cache.get(kind);

    //Declare local instance variables
    let id_list = [0];
    let lbl_to_id = new Map();
    let spec = getKindSpec(kind);
    let zero_set = (kind === "subngini") ? getZeroRgbaSet(spec.meta_path) : null;

    //Function body
    if (!fs.existsSync(spec.source_path)) {
      console.error(`[admin_modern_binned] Missing base mask for kind '${kind}': ${spec.source_path}`);
      return {
        base_id: new Uint16Array(TOTAL_PIXELS),
        id_to_lbl: new Uint32Array([0]),
        num_classes: 1
      };
    }

    let png = PNG.sync.read(fs.readFileSync(spec.source_path));
    let buf = png.data;
    let total = Math.min(TOTAL_PIXELS, png.width*png.height);
    let tmp_ids = new Uint32Array(TOTAL_PIXELS);

    for (let i = 0; i < total; i++) {
      let o = i*4;
      let r = buf[o];
      let g = buf[o + 1];
      let b = buf[o + 2];
      let a = buf[o + 3];

      if (a === 0) continue;
      if (spec.rgb_only && (r | g | b) === 0) continue;
      let packed = (((r << 24) | (g << 16) | (b << 8) | a) >>> 0);
      if (zero_set && zero_set.has(packed)) continue;

      let cid = lbl_to_id.get(packed);
      if (cid === undefined) {
        cid = id_list.length;
        lbl_to_id.set(packed, cid);
        id_list.push(packed);
      }
      tmp_ids[i] = cid;
    }

    let num_classes = id_list.length;
    let base_id = (num_classes <= 65535) ? new Uint16Array(tmp_ids) : tmp_ids;
    let result = {
      base_id: base_id,
      id_to_lbl: new Uint32Array(id_list),
      num_classes: num_classes
    };
    _base_class_cache.set(kind, result);

    //Return statement
    return result;
  };

  /**
   * Writes an atomic uint32 packed RGBA PNG to `arg0_file_path` (deflateLevel 1, colorType 6).
   *
   * @param {string} arg0_file_path
   * @param {Uint32Array} arg1_packed_labels
   */
  let writePackedRgbaPng = function (arg0_file_path, arg1_packed_labels) {
    //Convert from parameters
    let file_path = arg0_file_path;
    let packed = arg1_packed_labels;

    //Declare local instance variables
    let dir_path = path.dirname(file_path);
    let png = new PNG({ colorType: 6, height: GRID_H, width: GRID_W });
    let tmp_path = `${file_path}.tmp_${process.pid}_${Date.now()}_${Math.floor(Math.random()*1e6)}`;

    //Function body
    if (!fs.existsSync(dir_path)) fs.mkdirSync(dir_path, { recursive: true });
    for (let i = 0; i < TOTAL_PIXELS; i++) {
      let v = packed[i];
      if (v === 0) continue;
      let o = i*4;
      png.data[o] = (v >>> 24) & 255;
      png.data[o + 1] = (v >>> 16) & 255;
      png.data[o + 2] = (v >>> 8) & 255;
      png.data[o + 3] = v & 255;
    }

    fs.writeFileSync(tmp_path, PNG.sync.write(png, { colorType: 6, deflateLevel: 1 }));
    if (fs.existsSync(file_path)) {
      try { fs.unlinkSync(file_path); } catch (e) {}
    }
    fs.renameSync(tmp_path, file_path);
  };

  /**
   * Loads Hollinger land area float32 grid (`land_area_<year>.png`) with fallback to nearest valid anchor.
   *
   * @param {number} arg0_year
   *
   * @returns {Float32Array}
   */
  let loadHollingerLandArea = function (arg0_year) {
    //Convert from parameters
    let yr = parseInt(arg0_year, 10);
    let roots = resolveRoots();
    let cand_path = path.join(roots.hollinger_la_dir, `land_area_${yr}.png`);

    //Guard clauses
    if (!fs.existsSync(cand_path)) {
      let best_d = Infinity;
      let best_yr = null;
      let files = fs.existsSync(roots.hollinger_la_dir) ? fs.readdirSync(roots.hollinger_la_dir) : [];
      for (let i = 0; i < files.length; i++) {
        let m = files[i].match(/^land_area_(-?\d+)\.png$/);
        if (m) {
          let fy = parseInt(m[1], 10);
          let d = Math.abs(yr - fy);
          if (d < best_d) { best_d = d; best_yr = fy; }
        }
      }
      if (best_yr !== null) cand_path = path.join(roots.hollinger_la_dir, `land_area_${best_yr}.png`);
    }

    if (_land_area_lru.has(cand_path)) {
      let hit = _land_area_lru.get(cand_path);
      _land_area_lru.delete(cand_path);
      _land_area_lru.set(cand_path, hit);
      return hit;
    }

    //Declare local instance variables
    let png = PNG.sync.read(fs.readFileSync(cand_path));
    let dv = new DataView(png.data.buffer, png.data.byteOffset, png.data.byteLength);
    let out = new Float32Array(TOTAL_PIXELS);
    let total = Math.min(TOTAL_PIXELS, png.width*png.height);

    //Function body
    for (let i = 0; i < total; i++) {
      let v = dv.getFloat32(i*4, false);
      if (Number.isFinite(v)) out[i] = v;
    }

    _land_area_lru.set(cand_path, out);
    while (_land_area_lru.size > 3) {
      let old_k = _land_area_lru.keys().next().value;
      _land_area_lru.delete(old_k);
    }

    //Return statement
    return out;
  };

  /**
   * Loads raw big-endian int32 GeoPNG watershed raster.
   *
   * @param {string} arg0_file_path
   *
   * @returns {Int32Array}
   */
  let readInt32GeoPng = function (arg0_file_path) {
    //Convert from parameters
    let png = PNG.sync.read(fs.readFileSync(arg0_file_path));
    let dv = new DataView(png.data.buffer, png.data.byteOffset, png.data.byteLength);
    let out = new Int32Array(TOTAL_PIXELS);
    let total = Math.min(TOTAL_PIXELS, png.width*png.height);

    //Function body
    for (let i = 0; i < total; i++) out[i] = dv.getInt32(i*4, false);

    //Return statement
    return out;
  };

  /**
   * Builds and LRU-caches the contemporaneous Hollinger palaeowatershed grid for `arg0_year`.
   *
   * @param {number} arg0_year
   * @param {Float32Array} [arg1_la_data]
   *
   * @returns {Int32Array}
   */
  let loadContemporaneousWatershedGrid = function (arg0_year, arg1_la_data) {
    //Convert from parameters
    let yr = parseInt(arg0_year, 10);
    let cache_key = String(yr);

    //Guard clause
    if (_watershed_lru.has(cache_key)) {
      let hit = _watershed_lru.get(cache_key);
      _watershed_lru.delete(cache_key);
      _watershed_lru.set(cache_key, hit);
      return hit;
    }

    //Declare local instance variables
    let la_data = arg1_la_data || loadHollingerLandArea(yr);
    let missing_land = 0;
    let roots = resolveRoots();
    let w_grid = null;

    //Function body
    if (yr <= 0) {
      let best_d = Infinity;
      let best_ep = 0;
      for (let i = 0; i < WATERSHED_EPOCHS.length; i++) {
        let d = Math.abs(yr - WATERSHED_EPOCHS[i]);
        if (d < best_d) { best_d = d; best_ep = WATERSHED_EPOCHS[i]; }
      }
      let ep_path = path.join(roots.dyn_watersheds_dir, `wmobb_hollinger_${best_ep}.png`);
      w_grid = fs.existsSync(ep_path) ? readInt32GeoPng(ep_path) : new Int32Array(TOTAL_PIXELS);
    } else {
      let ep0_path = path.join(roots.dyn_watersheds_dir, "wmobb_hollinger_0.png");
      let mod_path = path.join(roots.c14_config_dir, "wmobb_raster.png");
      w_grid = fs.existsSync(mod_path) ? readInt32GeoPng(mod_path) : new Int32Array(TOTAL_PIXELS);
      if (fs.existsSync(ep0_path)) {
        let ep0_grid = readInt32GeoPng(ep0_path);
        for (let i = 0; i < TOTAL_PIXELS; i++) {
          if (w_grid[i] <= 0 && ep0_grid[i] > 0) w_grid[i] = ep0_grid[i];
        }
      }
    }

    for (let i = 0; i < TOTAL_PIXELS; i++) {
      if (!(la_data[i] > 0.0)) {
        w_grid[i] = 0;
      } else if (w_grid[i] <= 0) {
        w_grid[i] = 0;
        missing_land++;
      }
    }

    if (missing_land > 0) {
      let head = 0;
      let queue = new Int32Array(missing_land + 1024);
      let tail = 0;

      for (let r = 0; r < GRID_H; r++) {
        let r_off = r*GRID_W;
        for (let c = 0; c < GRID_W; c++) {
          let idx = r_off + c;
          if (!(la_data[idx] > 0.0) || w_grid[idx] > 0) continue;

          let best_b = 0;
          for (let k = 0; k < 8; k++) {
            let nr = r + DR_8[k];
            if (nr < 0 || nr >= GRID_H) continue;
            let nc = c + DC_8[k];
            if (nc < 0) nc += GRID_W;
            else if (nc >= GRID_W) nc -= GRID_W;
            let b_val = w_grid[nr*GRID_W + nc];
            if (b_val > 0) {
              best_b = b_val;
              break;
            }
          }
          if (best_b > 0) {
            w_grid[idx] = best_b;
            if (tail < queue.length) queue[tail++] = idx;
          }
        }
      }

      while (head < tail) {
        let curr = queue[head++];
        let b_val = w_grid[curr];
        let r = Math.trunc(curr/GRID_W);
        let c = curr - r*GRID_W;

        for (let k = 0; k < 8; k++) {
          let nr = r + DR_8[k];
          if (nr < 0 || nr >= GRID_H) continue;
          let nc = c + DC_8[k];
          if (nc < 0) nc += GRID_W;
          else if (nc >= GRID_W) nc -= GRID_W;
          let nb = nr*GRID_W + nc;
          if (la_data[nb] > 0.0 && w_grid[nb] === 0) {
            w_grid[nb] = b_val;
            if (tail < queue.length) queue[tail++] = nb;
          }
        }
      }
    }

    _watershed_lru.set(cache_key, w_grid);
    while (_watershed_lru.size > 2) {
      let old_k = _watershed_lru.keys().next().value;
      _watershed_lru.delete(old_k);
    }

    //Return statement
    return w_grid;
  };

  /**
   * Resolves uncovered contemporaneous land pixels within each palaeowatershed using
   * O(1) unique-basin assignment or spherical chord-squared coastal IDW (p = 4).
   *
   * @param {Uint16Array|Uint32Array} arg0_base_id
   * @param {Int32Array} arg1_w_grid
   * @param {Float32Array} arg2_la_data
   * @param {number} arg3_num_classes
   *
   * @returns {Uint16Array|Uint32Array}
   */
  let solveWatershedLandIdw = function (arg0_base_id, arg1_w_grid, arg2_la_data, arg3_num_classes) {
    //Convert from parameters
    let base_id = arg0_base_id;
    let la_data = arg2_la_data;
    let num_classes = arg3_num_classes;
    let w_grid = arg1_w_grid;

    //Declare local instance variables
    let basin_label_set = new Map();
    let compiled_basins = new Map();
    let land_id = (num_classes <= 65535) ? new Uint16Array(base_id) : new Uint32Array(base_id);
    let multi_all_seeds = new Map();
    let multi_seeds = new Map();
    let single_basin = new Map();
    let sphere = getUnitSphereTables();
    let tmp_scores = new Float64Array(Math.max(256, num_classes));

    //Pass 1: Index base labels present per watershed
    for (let i = 0; i < TOTAL_PIXELS; i++) {
      let cid = base_id[i];
      let wid = w_grid[i];
      if (cid === 0 || wid <= 0) continue;
      let s = basin_label_set.get(wid);
      if (!s) {
        s = new Set();
        basin_label_set.set(wid, s);
      }
      s.add(cid);
    }

    basin_label_set.forEach((s, wid) => {
      if (s.size === 1) {
        single_basin.set(wid, s.values().next().value);
      } else {
        multi_all_seeds.set(wid, []);
        multi_seeds.set(wid, []);
      }
    });

    //Pass 2: Collect 4-connected boundary seeds per multi-label watershed
    for (let r = 0; r < GRID_H; r++) {
      let cl = sphere.cos_lat[r];
      let r_off = r*GRID_W;
      let sl = sphere.sin_lat[r];
      for (let c = 0; c < GRID_W; c++) {
        let idx = r_off + c;
        let cid = base_id[idx];
        let wid = w_grid[idx];
        if (cid === 0 || wid <= 0 || !multi_seeds.has(wid)) continue;

        let px = cl*sphere.cos_lon[c];
        let py = cl*sphere.sin_lon[c];
        multi_all_seeds.get(wid).push(px, py, sl, cid);

        let left_c = (c === 0) ? (GRID_W - 1) : (c - 1);
        let right_c = (c === GRID_W - 1) ? 0 : (c + 1);
        let is_edge = false;
        if (r > 0 && base_id[idx - GRID_W] === 0) is_edge = true;
        else if (r < GRID_H - 1 && base_id[idx + GRID_W] === 0) is_edge = true;
        else if (base_id[r_off + left_c] === 0) is_edge = true;
        else if (base_id[r_off + right_c] === 0) is_edge = true;
        if (is_edge) multi_seeds.get(wid).push(px, py, sl, cid);
      }
    }

    multi_seeds.forEach((arr, wid) => {
      let src = (arr.length > 0) ? arr : (multi_all_seeds.get(wid) || []);
      let n = Math.trunc(src.length/4);
      let l2i = new Map();
      let local_cls = new Uint16Array(n);
      let sx = new Float64Array(n);
      let sy = new Float64Array(n);
      let sz = new Float64Array(n);
      let uniq = [];

      for (let i = 0; i < n; i++) {
        let o = i*4;
        let cid = src[o + 3];
        let u = l2i.get(cid);
        if (u === undefined) {
          u = uniq.length;
          l2i.set(cid, u);
          uniq.push(cid);
        }
        local_cls[i] = u;
        sx[i] = src[o];
        sy[i] = src[o + 1];
        sz[i] = src[o + 2];
      }
      compiled_basins.set(wid, {
        local_cls: local_cls,
        n: n,
        sx: sx,
        sy: sy,
        sz: sz,
        uniq_ids: new Uint32Array(uniq)
      });
    });

    //Pass 3: Assign uncovered contemporaneous land pixels within each watershed
    for (let r = 0; r < GRID_H; r++) {
      let cl = sphere.cos_lat[r];
      let r_off = r*GRID_W;
      let sl = sphere.sin_lat[r];
      for (let c = 0; c < GRID_W; c++) {
        let idx = r_off + c;
        if (!(la_data[idx] > 0.0) || base_id[idx] !== 0) continue;
        let wid = w_grid[idx];
        if (wid <= 0) continue;

        let single_cid = single_basin.get(wid);
        if (single_cid !== undefined) {
          land_id[idx] = single_cid;
          continue;
        }
        let comp = compiled_basins.get(wid);
        if (!comp || comp.n === 0) continue;

        let k_len = comp.uniq_ids.length;
        let local_cls = comp.local_cls;
        let n = comp.n;
        let qx = cl*sphere.cos_lon[c];
        let qy = cl*sphere.sin_lon[c];
        let sx = comp.sx;
        let sy = comp.sy;
        let sz = comp.sz;

        for (let k = 0; k < k_len; k++) tmp_scores[k] = 0.0;
        for (let i = 0; i < n; i++) {
          let d2 = 1.0 - (qx*sx[i] + qy*sy[i] + sl*sz[i]) + 1e-12;
          tmp_scores[local_cls[i]] += 1.0/(d2*d2);
        }

        let best_k = 0;
        let best_s = tmp_scores[0];
        for (let k = 1; k < k_len; k++) {
          if (tmp_scores[k] > best_s) {
            best_s = tmp_scores[k];
            best_k = k;
          }
        }
        land_id[idx] = comp.uniq_ids[best_k];
      }
    }

    //Return statement
    return land_id;
  };

  /**
   * Builds 2-level hierarchical coastal frontier cells (`1°` sub-cells -> `6°` macro-cells) and
   * returns the top macro list per `6° × 6°` query tile for fast global spherical IDW (`p = 4`).
   *
   * @param {Uint16Array|Uint32Array} arg0_land_id
   *
   * @returns {Array<Array<Object>>}
   */
  let buildGlobalCoastalHierarchy = function (arg0_land_id) {
    //Convert from parameters
    let land_id = arg0_land_id;

    //Declare local instance variables
    let macro_map = new Map();
    let macros = [];
    let sphere = getUnitSphereTables();
    let sub_pixels = new Map();

    //Collect 4-connected coastal frontier pixels from watershed-snapped land
    for (let r = 0; r < GRID_H; r++) {
      let cl = sphere.cos_lat[r];
      let r_off = r*GRID_W;
      let sl = sphere.sin_lat[r];
      let sr = Math.trunc(r/12);
      for (let c = 0; c < GRID_W; c++) {
        let idx = r_off + c;
        let cid = land_id[idx];
        if (cid === 0) continue;

        let left_c = (c === 0) ? (GRID_W - 1) : (c - 1);
        let right_c = (c === GRID_W - 1) ? 0 : (c + 1);
        let is_edge = false;
        if (r > 0 && land_id[idx - GRID_W] === 0) is_edge = true;
        else if (r < GRID_H - 1 && land_id[idx + GRID_W] === 0) is_edge = true;
        else if (land_id[r_off + left_c] === 0) is_edge = true;
        else if (land_id[r_off + right_c] === 0) is_edge = true;
        if (!is_edge) continue;

        let sk = sr*SUB_C + Math.trunc(c/12);
        let arr = sub_pixels.get(sk);
        if (!arr) {
          arr = [];
          sub_pixels.set(sk, arr);
        }
        arr.push(cl*sphere.cos_lon[c], cl*sphere.sin_lon[c], sl, cid);
      }
    }

    //Compile 1-degree sub-cells and aggregate into 6-degree macro-cells
    sub_pixels.forEach((arr, sk) => {
      let sr = Math.trunc(sk/SUB_C);
      let sc = sk - sr*SUB_C;
      let n = Math.trunc(arr.length/4);
      let c_map = new Map();
      let sid = new Uint32Array(n);
      let sum_x = 0.0;
      let sum_y = 0.0;
      let sum_z = 0.0;
      let sx = new Float64Array(n);
      let sy = new Float64Array(n);
      let sz = new Float64Array(n);

      for (let i = 0; i < n; i++) {
        let o = i*4;
        let cid = arr[o + 3];
        let x = arr[o];
        let y = arr[o + 1];
        let z = arr[o + 2];

        sx[i] = x;
        sy[i] = y;
        sz[i] = z;
        sid[i] = cid;
        sum_x += x;
        sum_y += y;
        sum_z += z;

        let ce = c_map.get(cid);
        if (!ce) {
          ce = [0.0, 0.0, 0.0, 0];
          c_map.set(cid, ce);
        }
        ce[0] += x;
        ce[1] += y;
        ce[2] += z;
        ce[3] += 1;
      }

      let cn = c_map.size;
      let ci = 0;
      let cid_arr = new Uint32Array(cn);
      let cw = new Float64Array(cn);
      let cx = new Float64Array(cn);
      let cy = new Float64Array(cn);
      let cz = new Float64Array(cn);
      let s_norm = Math.sqrt(sum_x*sum_x + sum_y*sum_y + sum_z*sum_z) || 1.0;

      c_map.forEach((ce, cid) => {
        let ln = Math.sqrt(ce[0]*ce[0] + ce[1]*ce[1] + ce[2]*ce[2]) || 1.0;
        cid_arr[ci] = cid;
        cw[ci] = ce[3];
        cx[ci] = ce[0]/ln;
        cy[ci] = ce[1]/ln;
        cz[ci] = ce[2]/ln;
        ci++;
      });

      let sub_obj = {
        cid_arr: cid_arr,
        cn: cn,
        cw: cw,
        cx: cx,
        cy: cy,
        cz: cz,
        mx: sum_x/s_norm,
        my: sum_y/s_norm,
        mz: sum_z/s_norm,
        n: n,
        sid: sid,
        sx: sx,
        sy: sy,
        sz: sz
      };
      let mk = Math.trunc(sr/6)*MACRO_C + Math.trunc(sc/6);
      let m_entry = macro_map.get(mk);
      if (!m_entry) {
        m_entry = { c_map: new Map(), subs: [], sum_x: 0.0, sum_y: 0.0, sum_z: 0.0 };
        macro_map.set(mk, m_entry);
      }
      m_entry.subs.push(sub_obj);
      m_entry.sum_x += sum_x;
      m_entry.sum_y += sum_y;
      m_entry.sum_z += sum_z;
      c_map.forEach((ce, cid) => {
        let me = m_entry.c_map.get(cid);
        if (!me) {
          me = [0.0, 0.0, 0.0, 0];
          m_entry.c_map.set(cid, me);
        }
        me[0] += ce[0];
        me[1] += ce[1];
        me[2] += ce[2];
        me[3] += ce[3];
      });
    });

    macro_map.forEach((m_entry) => {
      let cn = m_entry.c_map.size;
      let ci = 0;
      let cid_arr = new Uint32Array(cn);
      let cw = new Float64Array(cn);
      let cx = new Float64Array(cn);
      let cy = new Float64Array(cn);
      let cz = new Float64Array(cn);
      let m_norm = Math.sqrt(m_entry.sum_x*m_entry.sum_x + m_entry.sum_y*m_entry.sum_y + m_entry.sum_z*m_entry.sum_z) || 1.0;

      m_entry.c_map.forEach((ce, cid) => {
        let ln = Math.sqrt(ce[0]*ce[0] + ce[1]*ce[1] + ce[2]*ce[2]) || 1.0;
        cid_arr[ci] = cid;
        cw[ci] = ce[3];
        cx[ci] = ce[0]/ln;
        cy[ci] = ce[1]/ln;
        cz[ci] = ce[2]/ln;
        ci++;
      });

      macros.push({
        cid_arr: cid_arr,
        cn: cn,
        cw: cw,
        cx: cx,
        cy: cy,
        cz: cz,
        mx: m_entry.sum_x/m_norm,
        my: m_entry.sum_y/m_norm,
        mz: m_entry.sum_z/m_norm,
        subs: m_entry.subs
      });
    });

    //Precompute nearest macro-cells per 6x6 degree tile
    let m_cnt = macros.length;
    let m_dist = new Float64Array(m_cnt);
    let m_idx = new Int32Array(m_cnt);
    let tile_macros = new Array(MACRO_R*MACRO_C);
    let top_m = Math.min(TOP_MACROS, m_cnt);

    for (let mr = 0; mr < MACRO_R; mr++) {
      let r_mid = Math.min(GRID_H - 1, mr*72 + 36);
      let cl = sphere.cos_lat[r_mid];
      let sl = sphere.sin_lat[r_mid];
      for (let mc = 0; mc < MACRO_C; mc++) {
        let c_mid = Math.min(GRID_W - 1, mc*72 + 36);
        let qx = cl*sphere.cos_lon[c_mid];
        let qy = cl*sphere.sin_lon[c_mid];

        for (let i = 0; i < m_cnt; i++) {
          let m_obj = macros[i];
          m_dist[i] = 1.0 - (qx*m_obj.mx + qy*m_obj.my + sl*m_obj.mz);
          m_idx[i] = i;
        }

        let list = new Array(top_m);
        for (let k = 0; k < top_m; k++) {
          let best_j = k;
          let best_v = m_dist[k];
          for (let j = k + 1; j < m_cnt; j++) {
            if (m_dist[j] < best_v) {
              best_v = m_dist[j];
              best_j = j;
            }
          }
          if (best_j !== k) {
            let td = m_dist[k];
            let ti = m_idx[k];
            m_dist[k] = m_dist[best_j];
            m_dist[best_j] = td;
            m_idx[k] = m_idx[best_j];
            m_idx[best_j] = ti;
          }
          list[k] = macros[m_idx[k]];
        }
        tile_macros[mr*MACRO_C + mc] = list;
      }
    }

    //Return statement
    return tile_macros;
  };

  /**
   * Fills all remaining sea and un-basined pixels via adaptive hierarchical spherical IDW (`p = 4`)
   * seeded directly from the watershed-snapped land mask.
   *
   * @param {Uint16Array|Uint32Array} arg0_land_id
   * @param {number} arg1_num_classes
   *
   * @returns {Uint16Array|Uint32Array}
   */
  let fillSeaWithCoastalIdw = function (arg0_land_id, arg1_num_classes) {
    //Convert from parameters
    let land_id = arg0_land_id;
    let num_classes = arg1_num_classes;

    //Declare local instance variables
    let cur_stamp = 0;
    let final_id = (num_classes <= 65535) ? new Uint16Array(land_id) : new Uint32Array(land_id);
    let score_arr = new Float64Array(num_classes);
    let sphere = getUnitSphereTables();
    let stamp_arr = new Uint32Array(num_classes);
    let tile_macros = buildGlobalCoastalHierarchy(land_id);
    let touched = (num_classes <= 65535) ? new Uint16Array(num_classes) : new Uint32Array(num_classes);

    //Evaluates spherical IDW (p=4) class vote at a single sea pixel
    let evalSeaPixel = function (arg0_r, arg1_c, arg2_macros) {
      let c = arg1_c;
      let local_macros = arg2_macros;
      let r = arg0_r;
      let cl = sphere.cos_lat[r];
      let qx = cl*sphere.cos_lon[c];
      let qy = cl*sphere.sin_lon[c];
      let qz = sphere.sin_lat[r];
      let t_len = 0;

      cur_stamp++;
      for (let mi = 0; mi < local_macros.length; mi++) {
        let m_obj = local_macros[mi];
        let md2 = 1.0 - (qx*m_obj.mx + qy*m_obj.my + qz*m_obj.mz);
        if (md2 > 0.04) {
          let cid_arr = m_obj.cid_arr;
          let cn = m_obj.cn;
          let cw = m_obj.cw;
          let cx = m_obj.cx;
          let cy = m_obj.cy;
          let cz = m_obj.cz;
          for (let i = 0; i < cn; i++) {
            let cid = cid_arr[i];
            let d2 = 1.0 - (qx*cx[i] + qy*cy[i] + qz*cz[i]) + 1e-12;
            if (stamp_arr[cid] !== cur_stamp) {
              stamp_arr[cid] = cur_stamp;
              score_arr[cid] = 0.0;
              touched[t_len++] = cid;
            }
            score_arr[cid] += cw[i]/(d2*d2);
          }
        } else {
          let subs = m_obj.subs;
          for (let si = 0; si < subs.length; si++) {
            let sub = subs[si];
            let sd2 = 1.0 - (qx*sub.mx + qy*sub.my + qz*sub.mz);
            if (sd2 > 0.0008) {
              let cid_arr = sub.cid_arr;
              let cn = sub.cn;
              let cw = sub.cw;
              let cx = sub.cx;
              let cy = sub.cy;
              let cz = sub.cz;
              for (let i = 0; i < cn; i++) {
                let cid = cid_arr[i];
                let d2 = 1.0 - (qx*cx[i] + qy*cy[i] + qz*cz[i]) + 1e-12;
                if (stamp_arr[cid] !== cur_stamp) {
                  stamp_arr[cid] = cur_stamp;
                  score_arr[cid] = 0.0;
                  touched[t_len++] = cid;
                }
                score_arr[cid] += cw[i]/(d2*d2);
              }
            } else {
              let n = sub.n;
              let sid = sub.sid;
              let sx = sub.sx;
              let sy = sub.sy;
              let sz = sub.sz;
              for (let i = 0; i < n; i++) {
                let cid = sid[i];
                let d2 = 1.0 - (qx*sx[i] + qy*sy[i] + qz*sz[i]) + 1e-12;
                if (stamp_arr[cid] !== cur_stamp) {
                  stamp_arr[cid] = cur_stamp;
                  score_arr[cid] = 0.0;
                  touched[t_len++] = cid;
                }
                score_arr[cid] += 1.0/(d2*d2);
              }
            }
          }
        }
      }

      let best_id = 0;
      let best_s = -1.0;
      for (let i = 0; i < t_len; i++) {
        let cid = touched[i];
        if (score_arr[cid] > best_s) {
          best_s = score_arr[cid];
          best_id = cid;
        }
      }
      return best_id;
    };

    //Adaptive block quadtree subdivision for pure ocean blocks
    let fillBlock = function (arg0_r0, arg1_c0, arg2_size, arg3_macros) {
      let c0 = arg1_c0;
      let has_land = false;
      let has_zero = false;
      let local_macros = arg3_macros;
      let r0 = arg0_r0;
      let size = arg2_size;

      for (let r = r0; r < r0 + size; r++) {
        let r_off = r*GRID_W;
        for (let c = c0; c < c0 + size; c++) {
          if (final_id[r_off + c] === 0) has_zero = true;
          else has_land = true;
        }
      }
      if (!has_zero) return;

      if (size === 1) {
        final_id[r0*GRID_W + c0] = evalSeaPixel(r0, c0, local_macros);
        return;
      }

      if (!has_land && size >= 4) {
        let c1 = c0 + size - 1;
        let cm = c0 + (size >> 1);
        let r1 = r0 + size - 1;
        let rm = r0 + (size >> 1);
        let v0 = evalSeaPixel(r0, c0, local_macros);

        if (evalSeaPixel(r0, c1, local_macros) === v0 &&
            evalSeaPixel(r1, c0, local_macros) === v0 &&
            evalSeaPixel(r1, c1, local_macros) === v0 &&
            evalSeaPixel(rm, cm, local_macros) === v0) {
          let edge_ok = true;
          if (size >= 16) {
            edge_ok = (evalSeaPixel(r0, cm, local_macros) === v0 &&
                       evalSeaPixel(r1, cm, local_macros) === v0 &&
                       evalSeaPixel(rm, c0, local_macros) === v0 &&
                       evalSeaPixel(rm, c1, local_macros) === v0);
          }
          if (edge_ok) {
            for (let r = r0; r < r0 + size; r++) {
              let r_off = r*GRID_W;
              for (let c = c0; c < c0 + size; c++) final_id[r_off + c] = v0;
            }
            return;
          }
        }
      }

      let half = size >> 1;
      fillBlock(r0, c0, half, local_macros);
      fillBlock(r0, c0 + half, half, local_macros);
      fillBlock(r0 + half, c0, half, local_macros);
      fillBlock(r0 + half, c0 + half, half, local_macros);
    };

    //Function body
    for (let r0 = 0; r0 < GRID_H; r0 += 16) {
      let mr = Math.min(MACRO_R - 1, Math.trunc((r0 + 8)/72));
      for (let c0 = 0; c0 < GRID_W; c0 += 16) {
        let mc = Math.min(MACRO_C - 1, Math.trunc((c0 + 8)/72));
        fillBlock(r0, c0, 16, tile_macros[mr*MACRO_C + mc]);
      }
    }

    //Return statement
    return final_id;
  };

  /**
   * Synthesises and saves a single palaeocoastline-adjusted areal bin raster for `(year, kind)`.
   * Uncovered contemporaneous land pixels (`la_data > 0`) resolve along their contemporaneous Hollinger
   * palaeowatershed via spherical coastal IDW (`p = 4`), then sea and remaining non-land pixels resolve
   * via hierarchical spherical coastal IDW seeded from the watershed-snapped coastline.
   *
   * @param {number} arg0_year
   * @param {string} arg1_kind
   * @param {Object} [arg2_options]
   *
   * @returns {string}
   */
  buildSingleBinnedRaster = function (arg0_year, arg1_kind, arg2_options) {
    //Convert from parameters
    let yr = parseInt(arg0_year, 10);
    let kind = String(arg1_kind || "iso3");
    let options = arg2_options ? arg2_options : {};
    let spec = getKindSpec(kind);
    let out_path = path.join(spec.out_dir, `${kind}_${yr}.png`);

    //Guard clause
    if (!options.overwrite && fs.existsSync(out_path)) return out_path;

    //Declare local instance variables
    let base_info = loadBaseClassGrid(kind);
    let base_id = base_info.base_id;
    let id_to_lbl = base_info.id_to_lbl;
    let la_data = options.la_data || loadHollingerLandArea(yr);
    let num_classes = base_info.num_classes;
    let out_packed = new Uint32Array(TOTAL_PIXELS);
    let w_grid = options.w_grid || loadContemporaneousWatershedGrid(yr, la_data);

    //Function body
    let land_id = solveWatershedLandIdw(base_id, w_grid, la_data, num_classes);
    let final_id = fillSeaWithCoastalIdw(land_id, num_classes);

    for (let i = 0; i < TOTAL_PIXELS; i++) {
      let cid = final_id[i];
      if (cid > 0) out_packed[i] = id_to_lbl[cid];
    }
    writePackedRgbaPng(out_path, out_packed);

    //Return statement
    return out_path;
  };

  if (!isMainThread && workerData && workerData.binned_worker === true) {
    let items = Array.isArray(workerData.items) ? workerData.items : [];
    let overwrite = Boolean(workerData.overwrite);
    for (let i = 0; i < items.length; i++) {
      let item = items[i];
      let yr = item.year;
      let kinds = item.kinds || [];
      let la_data = loadHollingerLandArea(yr);
      let w_grid = loadContemporaneousWatershedGrid(yr, la_data);

      for (let k = 0; k < kinds.length; k++) {
        buildSingleBinnedRaster(yr, kinds[k], { la_data: la_data, overwrite: overwrite, w_grid: w_grid });
      }
      parentPort.postMessage({ kinds: kinds.length, year: yr });
    }
    parentPort.postMessage({ done: true });
  } else {
    if (!global.admin_modern) global.admin_modern = {};

    let roots = resolveRoots();

    /**
     * Resolves (and builds on-demand if absent) the binned areal PNG path residing alongside
     * the original mask for `(year, kind)`.
     * @alias admin_modern.getBinnedRasterPath
     *
     * @param {number|string} arg0_year
     * @param {string} [arg1_kind="iso3"]
     * @param {Object} [arg2_options]
     *
     * @returns {string}
     */
    global.admin_modern.getBinnedRasterPath = function (arg0_year, arg1_kind, arg2_options) {
      //Convert from parameters
      let yr = parseInt(arg0_year, 10);
      let kind = String(arg1_kind || "iso3");
      let options = arg2_options ? arg2_options : {};
      let spec = getKindSpec(kind);
      let out_path = path.join(spec.out_dir, `${kind}_${yr}.png`);

      //Return statement
      if (!options.overwrite && fs.existsSync(out_path)) return out_path;
      return buildSingleBinnedRaster(yr, kind, options);
    };

    /**
     * Loads and LRU-caches a binned areal raster as RGBA Image object via GeoPNG.
     * @alias admin_modern.loadBinnedRaster
     *
     * @param {number|string} arg0_year
     * @param {string} [arg1_kind="iso3"]
     * @param {Object} [arg2_options]
     *
     * @returns {Object|null}
     */
    global.admin_modern.loadBinnedRaster = function (arg0_year, arg1_kind, arg2_options) {
      //Convert from parameters
      let yr = parseInt(arg0_year, 10);
      let kind = String(arg1_kind || "iso3");
      let options = arg2_options ? arg2_options : {};
      let bin_path = global.admin_modern.getBinnedRasterPath(yr, kind, options);
      let cache_key = `${kind}|${bin_path}`;

      //Guard clause
      if (!options.bypass_cache && !options.overwrite && _binned_lru.has(cache_key)) {
        let hit = _binned_lru.get(cache_key);
        _binned_lru.delete(cache_key);
        _binned_lru.set(cache_key, hit);
        return hit;
      }

      let img = (global.GeoPNG && typeof GeoPNG.loadImage === "function") ?
        GeoPNG.loadImage(bin_path) : PNG.sync.read(fs.readFileSync(bin_path));
      if (!img) return null;

      if (!options.bypass_cache) {
        _binned_lru.set(cache_key, img);
        while (_binned_lru.size > 12) {
          let old_k = _binned_lru.keys().next().value;
          _binned_lru.delete(old_k);
        }
      }

      //Return statement
      return img;
    };

    /**
     * Clears in-memory LRU caches held by `admin_modern_binned`.
     * @alias admin_modern.clearBinnedRasterCaches
     */
    global.admin_modern.clearBinnedRasterCaches = function () {
      _base_class_cache.clear();
      _binned_lru.clear();
      _land_area_lru.clear();
      _watershed_lru.clear();
    };

    /**
     * Precomputes all per-year palaeocoastline-adjusted binned rasters residing alongside each original mask.
     * Uses up to 12 worker threads for parallel year-level synthesis.
     * @alias admin_modern.buildAllBinnedRasters
     *
     * @param {Object} [arg0_options]
     *  @param {number} [arg0_options.concurrency=12]
     *  @param {Array<string>} [arg0_options.kinds]
     *  @param {boolean} [arg0_options.overwrite=false]
     *  @param {Array<number>} [arg0_options.years]
     *
     * @returns {Promise<{ built: number, duration_s: number }>}
     */
    global.admin_modern.buildAllBinnedRasters = async function (arg0_options) {
      //Convert from parameters
      let options = arg0_options ? arg0_options : {};
      let overwrite = Boolean(options.overwrite);
      let req_kinds = Array.isArray(options.kinds) ? options.kinds : ["iso3", "iso2", "hmd", "subngini", "bairoch_1913"];
      let t0 = Date.now();
      let years = Array.isArray(options.years) ?
        options.years :
        ((global.NWM && typeof NWM.getYears === "function") ? NWM.getYears() : []);

      //Function body
      if (years.length === 0) {
        let local_json5 = global.JSON5 || require("json5");
        let nwm_p = path.resolve(roots.histmap_dir, "..", "common", "defines", "nwm_defines.json5");
        if (fs.existsSync(nwm_p))
          years = (local_json5.parse(fs.readFileSync(nwm_p, "utf8")).years || []).slice().sort((a, b) => a - b);
      }

      let tasks = [];
      let total_targets = 0;
      for (let i = 0; i < years.length; i++) {
        let yr = years[i];
        let y_kinds = [];
        for (let k = 0; k < req_kinds.length; k++) {
          let kd = req_kinds[k];
          if (kd === "hmd" && yr < 1750) continue;
          if (kd === "subngini" && yr < 1990) continue;
          if (kd === "bairoch_1913" && yr > 1913) continue;
          let spec = getKindSpec(kd);
          let out_p = path.join(spec.out_dir, `${kd}_${yr}.png`);
          if (overwrite || !fs.existsSync(out_p)) y_kinds.push(kd);
        }
        if (y_kinds.length > 0) {
          tasks.push({ kinds: y_kinds, year: yr });
          total_targets += y_kinds.length;
        }
      }

      if (tasks.length === 0) {
        console.log("[admin_modern_binned] All binned rasters already up to date.");
        return { built: 0, duration_s: 0 };
      }

      let max_workers = Math.min(12, Math.max(1, Number(options.concurrency) || Math.min(12, os.cpus().length)), tasks.length);
      let shards = Array.from({ length: max_workers }, () => []);
      for (let i = 0; i < tasks.length; i++) shards[i % max_workers].push(tasks[i]);

      console.log(`[admin_modern_binned] Building ${total_targets} binned rasters across ${tasks.length} years using ${max_workers} worker(s)...`);
      let done_rasters = 0;

      let worker_script = (typeof __filename !== "undefined") ? __filename : path.join(roots.admin_dir, "admin_modern_binned.js");
      await Promise.all(shards.map((shard_items) => {
        return new Promise((resolve, reject) => {
          let w = new Worker(worker_script, {
            workerData: {
              binned_worker: true,
              items: shard_items,
              overwrite: overwrite
            }
          });
          w.on("message", (msg) => {
            if (msg && msg.kinds) {
              done_rasters += msg.kinds;
              if (done_rasters % 50 < msg.kinds || done_rasters === total_targets) {
                console.log(`[admin_modern_binned] Progress: ${done_rasters}/${total_targets} rasters (${((Date.now() - t0)/1000).toFixed(1)}s)`);
              }
            }
          });
          w.on("error", reject);
          w.on("exit", (code) => {
            if (code !== 0) reject(new Error(`binned raster worker exited with code ${code}`));
            else resolve();
          });
        });
      }));

      let dur = (Date.now() - t0)/1000;
      console.log(`[admin_modern_binned] Built ${total_targets} rasters in ${dur.toFixed(1)}s.`);

      //Return statement
      return { built: total_targets, duration_s: dur };
    };

    if (typeof module !== "undefined" && module.exports) {
      module.exports = {
        buildAllBinnedRasters: global.admin_modern.buildAllBinnedRasters,
        buildSingleBinnedRaster: buildSingleBinnedRaster,
        clearBinnedRasterCaches: global.admin_modern.clearBinnedRasterCaches,
        getBinnedRasterPath: global.admin_modern.getBinnedRasterPath,
        loadBinnedRaster: global.admin_modern.loadBinnedRaster
      };
    }
  }
}
