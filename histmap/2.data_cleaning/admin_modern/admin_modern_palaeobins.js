//Import libraries
let fs = require("node:fs");
let os = require("node:os");
let path = require("node:path");
let { Worker, isMainThread, parentPort, workerData } = require("node:worker_threads");
let { PNG } = require("pngjs");

{
  let DIAL_BUCKET_COUNT = 64;
  let DIAL_BUCKET_MASK = 63;
  let DR_8 = [-1, -1, 0, 1, 1, 1, 0, -1];
  let DC_8 = [0, 1, 1, 1, 0, -1, -1, -1];
  let DY_Q = 20;
  let GRID_H = 2160;
  let GRID_W = 4320;
  let TOTAL_PIXELS = GRID_W*GRID_H;
  let WATERSHED_EPOCHS = [-10000, -9000, -8000, -7000, -6000, -5000, -4000, -3000, -2000, -1000, 0];

  let _bairoch_meta_cache = null;
  let _base_label_cache = new Map();
  let _cached_dx_q = null;
  let _cached_diag_q = null;
  let _knn_cache = new Map();
  let _land_area_lru = new Map();
  let _palaeobin_lru = new Map();
  let _watershed_lru = new Map();

  let buildSinglePalaeoBin = null;
  let ensureAllKnnBases = null;

  /**
   * Computes and caches spherical-metric quantised step weights (`dx_q`, `diag_q`) per row.
   *
   * @returns {{ diag_q: Int32Array, dx_q: Int32Array }}
   */
  let getMetricWeights = function () {
    //Guard clause
    if (_cached_dx_q && _cached_diag_q)
      return { diag_q: _cached_diag_q, dx_q: _cached_dx_q };

    //Declare local instance variables
    let diag_q = new Int32Array(GRID_H);
    let dx_q = new Int32Array(GRID_H);

    //Function body
    for (let r = 0; r < GRID_H; r++) {
      let lat_r = 90.0 - (r + 0.5)*(180.0/GRID_H);
      let cos_v = Math.max(0.05, Math.cos(lat_r*Math.PI/180.0));
      dx_q[r] = Math.max(1, Math.round(DY_Q*cos_v));
      diag_q[r] = Math.max(1, Math.round(DY_Q*Math.sqrt(1.0 + cos_v*cos_v)));
    }
    _cached_dx_q = dx_q;
    _cached_diag_q = diag_q;

    //Return statement
    return { diag_q: diag_q, dx_q: dx_q };
  };

  /**
   * Resolves canonical directory paths used by `admin_modern_palaeobins`.
   *
   * @returns {Object}
   */
  let resolveRoots = function () {
    //Declare local instance variables
    let admin_dir = __dirname;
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
      hollinger_la_dir: path.join(h1_dir, "landuse_Hollinger", "landarea", "3.rasters"),
      knn_dir: path.join(admin_dir, "palaeobins", "_knn"),
      palaeobins_dir: path.join(admin_dir, "palaeobins")
    };
  };

  /**
   * Returns canonical source path and zero-label metadata for a supported areal bin kind.
   *
   * @param {string} arg0_kind
   *
   * @returns {{ kind: string, meta_path: (string|null), rgb_only: boolean, source_path: string }}
   */
  let getKindSpec = function (arg0_kind) {
    //Convert from parameters
    let kind = String(arg0_kind || "iso3");
    let roots = resolveRoots();

    //Return statement
    if (kind === "iso2") {
      return {
        kind: "iso2",
        meta_path: null,
        rgb_only: true,
        source_path: path.join(roots.h1_dir, "admin_modern", "iso2.png")
      };
    } else if (kind === "hmd") {
      return {
        kind: "hmd",
        meta_path: null,
        rgb_only: true,
        source_path: path.join(roots.h1_dir, "admin_modern", "hmd.png")
      };
    } else if (kind === "subngini") {
      return {
        kind: "subngini",
        meta_path: path.join(roots.h2_dir, "gini_SubNGini", "subnational_masks", "areal_metadata.json"),
        rgb_only: false,
        source_path: path.join(roots.h2_dir, "gini_SubNGini", "subnational_masks", "areal_masks.png")
      };
    } else if (kind === "bairoch_1913") {
      return {
        kind: "bairoch_1913",
        meta_path: null,
        rgb_only: true,
        source_path: path.join(roots.h2_dir, "professions_Bairoch", "geocodes_1913.png")
      };
    } else {
      return {
        kind: "iso3",
        meta_path: null,
        rgb_only: true,
        source_path: path.join(roots.h1_dir, "admin_modern", "geocodes.png")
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
    if (_bairoch_meta_cache && _bairoch_meta_cache.path === meta_path)
      return _bairoch_meta_cache.set;

    //Declare local instance variables
    let meta = JSON.parse(fs.readFileSync(meta_path, "utf8"));
    let zero_set = new Set();

    //Function body
    let keys = Object.keys(meta);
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
    _bairoch_meta_cache = { path: meta_path, set: zero_set };

    //Return statement
    return zero_set;
  };

  /**
   * Loads and caches a base packed uint32 label array (`0` = uncovered/sea) from source PNG.
   *
   * @param {string} arg0_kind
   *
   * @returns {Uint32Array}
   */
  let loadBasePackedLabels = function (arg0_kind) {
    //Convert from parameters
    let kind = String(arg0_kind || "iso3");

    //Guard clause
    if (_base_label_cache.has(kind)) return _base_label_cache.get(kind);

    //Declare local instance variables
    let spec = getKindSpec(kind);
    let out = new Uint32Array(TOTAL_PIXELS);
    let zero_set = (kind === "subngini") ? getZeroRgbaSet(spec.meta_path) : null;

    //Function body
    if (!fs.existsSync(spec.source_path)) {
      console.error(`[admin_modern_palaeobins] Missing base mask for kind '${kind}': ${spec.source_path}`);
      return out;
    }

    let png = PNG.sync.read(fs.readFileSync(spec.source_path));
    let buf = png.data;
    let total = Math.min(TOTAL_PIXELS, png.width*png.height);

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
      out[i] = packed;
    }

    _base_label_cache.set(kind, out);

    //Return statement
    return out;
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
   * Reads a packed uint32 RGBA PNG into `Uint32Array(TOTAL_PIXELS)`.
   *
   * @param {string} arg0_file_path
   *
   * @returns {Uint32Array}
   */
  let readPackedRgbaPng = function (arg0_file_path) {
    //Convert from parameters
    let file_path = arg0_file_path;
    let png = PNG.sync.read(fs.readFileSync(file_path));
    let out = new Uint32Array(TOTAL_PIXELS);
    let total = Math.min(TOTAL_PIXELS, png.width*png.height);

    //Function body
    for (let i = 0; i < total; i++) {
      let o = i*4;
      out[i] = (((png.data[o] << 24) | (png.data[o + 1] << 16) | (png.data[o + 2] << 8) | png.data[o + 3]) >>> 0);
    }

    //Return statement
    return out;
  };

  /**
   * Computes exact spherical-metric global kNN label fill over all uncovered pixels using Dial buckets.
   *
   * @param {Uint32Array} arg0_base_labels
   *
   * @returns {Uint32Array}
   */
  let computeGlobalKnnLabels = function (arg0_base_labels) {
    //Convert from parameters
    let base_labels = arg0_base_labels;

    //Declare local instance variables
    let buckets = Array.from({ length: DIAL_BUCKET_COUNT }, () => []);
    let { diag_q, dx_q } = getMetricWeights();
    let dist = new Uint32Array(TOTAL_PIXELS).fill(0xFFFFFFFF);
    let labels = new Uint32Array(base_labels);
    let max_d = 0;

    //Seed uncovered frontier sources
    for (let r = 0; r < GRID_H; r++) {
      let r_off = r*GRID_W;
      for (let c = 0; c < GRID_W; c++) {
        let idx = r_off + c;
        let lbl = base_labels[idx];
        if (lbl === 0) continue;

        let has_uncovered_nb = false;
        for (let k = 0; k < 8; k++) {
          let nr = r + DR_8[k];
          if (nr < 0 || nr >= GRID_H) continue;
          let nc = c + DC_8[k];
          if (nc < 0) nc += GRID_W;
          else if (nc >= GRID_W) nc -= GRID_W;
          if (base_labels[nr*GRID_W + nc] === 0) {
            has_uncovered_nb = true;
            break;
          }
        }
        if (has_uncovered_nb) {
          dist[idx] = 0;
          buckets[0].push(idx);
        }
      }
    }

    //Propagate shortest spherical paths across uncovered pixels
    for (let d = 0; d <= max_d; d++) {
      let b_idx = d & DIAL_BUCKET_MASK;
      let q = buckets[b_idx];
      if (q.length === 0) continue;

      for (let qi = 0; qi < q.length; qi++) {
        let u = q[qi];
        if (d > dist[u]) continue;
        let u_lbl = labels[u];
        let r = Math.trunc(u/GRID_W);
        let c = u - r*GRID_W;
        let row_dx = dx_q[r];
        let row_diag = diag_q[r];

        for (let k = 0; k < 8; k++) {
          let nr = r + DR_8[k];
          if (nr < 0 || nr >= GRID_H) continue;
          let nc = c + DC_8[k];
          if (nc < 0) nc += GRID_W;
          else if (nc >= GRID_W) nc -= GRID_W;

          let v = nr*GRID_W + nc;
          if (base_labels[v] !== 0) continue;
          let w_step = (DR_8[k] === 0) ? row_dx : ((DC_8[k] === 0) ? DY_Q : row_diag);
          let nd = d + w_step;
          if (nd < dist[v]) {
            dist[v] = nd;
            labels[v] = u_lbl;
            buckets[nd & DIAL_BUCKET_MASK].push(v);
            if (nd > max_d) max_d = nd;
          }
        }
      }
      q.length = 0;
    }

    //Return statement
    return labels;
  };

  /**
   * Loads or computes and caches the global kNN raster for `arg0_kind`.
   *
   * @param {string} arg0_kind
   * @param {boolean} [arg1_overwrite=false]
   *
   * @returns {Uint32Array}
   */
  let loadOrComputeKnnLabels = function (arg0_kind, arg1_overwrite) {
    //Convert from parameters
    let kind = String(arg0_kind || "iso3");
    let overwrite = Boolean(arg1_overwrite);
    let roots = resolveRoots();
    let knn_path = path.join(roots.knn_dir, `knn_${kind}.png`);

    //Guard clauses
    if (!overwrite && _knn_cache.has(kind)) return _knn_cache.get(kind);
    if (!overwrite && fs.existsSync(knn_path)) {
      let loaded = readPackedRgbaPng(knn_path);
      _knn_cache.set(kind, loaded);
      return loaded;
    }

    //Declare local instance variables
    let base_labels = loadBasePackedLabels(kind);
    let knn_labels = computeGlobalKnnLabels(base_labels);

    writePackedRgbaPng(knn_path, knn_labels);
    _knn_cache.set(kind, knn_labels);

    //Return statement
    return knn_labels;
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

    if (!fs.existsSync(cand_path)) {
      let files = fs.existsSync(roots.hollinger_la_dir) ? fs.readdirSync(roots.hollinger_la_dir) : [];
      let best_yr = null;
      let best_d = Infinity;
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

    let png = PNG.sync.read(fs.readFileSync(cand_path));
    let out = new Float32Array(TOTAL_PIXELS);
    let dv = new DataView(png.data.buffer, png.data.byteOffset, png.data.byteLength);
    let total = Math.min(TOTAL_PIXELS, png.width*png.height);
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
    let out = new Int32Array(TOTAL_PIXELS);
    let dv = new DataView(png.data.buffer, png.data.byteOffset, png.data.byteLength);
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
    let roots = resolveRoots();
    let w_grid = null;

    //Function body
    if (yr <= 0) {
      let best_ep = 0;
      let best_d = Infinity;
      for (let i = 0; i < WATERSHED_EPOCHS.length; i++) {
        let d = Math.abs(yr - WATERSHED_EPOCHS[i]);
        if (d < best_d) { best_d = d; best_ep = WATERSHED_EPOCHS[i]; }
      }
      let ep_path = path.join(roots.dyn_watersheds_dir, `wmobb_hollinger_${best_ep}.png`);
      w_grid = fs.existsSync(ep_path) ? readInt32GeoPng(ep_path) : new Int32Array(TOTAL_PIXELS);
    } else {
      let mod_path = path.join(roots.c14_config_dir, "wmobb_raster.png");
      let ep0_path = path.join(roots.dyn_watersheds_dir, "wmobb_hollinger_0.png");
      w_grid = fs.existsSync(mod_path) ? readInt32GeoPng(mod_path) : new Int32Array(TOTAL_PIXELS);
      if (fs.existsSync(ep0_path)) {
        let ep0_grid = readInt32GeoPng(ep0_path);
        for (let i = 0; i < TOTAL_PIXELS; i++) {
          if (w_grid[i] <= 0 && ep0_grid[i] > 0) w_grid[i] = ep0_grid[i];
        }
      }
    }

    //Mask strictly to contemporaneous ice-free terrestrial land
    let missing_land = 0;
    for (let i = 0; i < TOTAL_PIXELS; i++) {
      if (!(la_data[i] > 0.0)) {
        w_grid[i] = 0;
      } else if (w_grid[i] <= 0) {
        w_grid[i] = 0;
        missing_land++;
      }
    }

    //Extend adjacent watershed ID across exposed shelf or reclaimed land pixels
    if (missing_land > 0) {
      let queue = new Int32Array(missing_land + 1024);
      let head = 0;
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
   * Computes dominant modern base label per watershed ID for disconnected land islands in labelled basins.
   *
   * @param {Uint32Array} arg0_base_labels
   * @param {Int32Array} arg1_w_grid
   *
   * @returns {Map<number, number>}
   */
  let computeBasinDominantLabels = function (arg0_base_labels, arg1_w_grid) {
    //Convert from parameters
    let base_labels = arg0_base_labels;
    let w_grid = arg1_w_grid;

    //Declare local instance variables
    let basin_counts = new Map();
    let dom = new Map();

    //Function body
    for (let i = 0; i < TOTAL_PIXELS; i++) {
      let b_id = w_grid[i];
      let lbl = base_labels[i];
      if (b_id <= 0 || lbl === 0) continue;
      let m = basin_counts.get(b_id);
      if (!m) {
        m = new Map();
        basin_counts.set(b_id, m);
      }
      m.set(lbl, (m.get(lbl) || 0) + 1);
    }

    basin_counts.forEach((counts_map, b_id) => {
      let best_cnt = -1;
      let best_lbl = 0;
      counts_map.forEach((cnt, lbl) => {
        if (cnt > best_cnt) {
          best_cnt = cnt;
          best_lbl = lbl;
        }
      });
      if (best_lbl !== 0) dom.set(b_id, best_lbl);
    });

    //Return statement
    return dom;
  };

  /**
   * Synthesises and saves a single palaeocoastline-adjusted areal bin raster for `(year, kind)`.
   * Uncovered contemporaneous land pixels (`la_data > 0`) snap along their contemporaneous palaeowatershed;
   * sea and remaining non-land pixels use spherical-metric kNN-binning only.
   *
   * @param {number} arg0_year
   * @param {string} arg1_kind
   * @param {Object} [arg2_options]
   *
   * @returns {string}
   */
  buildSinglePalaeoBin = function (arg0_year, arg1_kind, arg2_options) {
    //Convert from parameters
    let yr = parseInt(arg0_year, 10);
    let kind = String(arg1_kind || "iso3");
    let options = arg2_options ? arg2_options : {};
    let roots = resolveRoots();
    let out_path = path.join(roots.palaeobins_dir, kind, `${kind}_${yr}.png`);

    //Guard clause
    if (!options.overwrite && fs.existsSync(out_path)) return out_path;

    //Declare local instance variables
    let base_labels = loadBasePackedLabels(kind);
    let buckets = Array.from({ length: DIAL_BUCKET_COUNT }, () => []);
    let { diag_q, dx_q } = getMetricWeights();
    let knn_labels = loadOrComputeKnnLabels(kind, false);
    let la_data = options.la_data || loadHollingerLandArea(yr);
    let max_d = 0;
    let out = new Uint32Array(knn_labels);
    let w_dist = new Uint32Array(TOTAL_PIXELS).fill(0xFFFFFFFF);
    let w_grid = options.w_grid || loadContemporaneousWatershedGrid(yr, la_data);
    let w_label = new Uint32Array(TOTAL_PIXELS);

    //Pass 1: Seed boundary pixels where base mask meets uncovered contemporaneous land in same watershed
    for (let r = 0; r < GRID_H; r++) {
      let r_off = r*GRID_W;
      for (let c = 0; c < GRID_W; c++) {
        let idx = r_off + c;
        let b_id = w_grid[idx];
        let lbl = base_labels[idx];
        if (lbl === 0 || b_id <= 0) continue;

        let touches_uncovered_same_basin = false;
        for (let k = 0; k < 8; k++) {
          let nr = r + DR_8[k];
          if (nr < 0 || nr >= GRID_H) continue;
          let nc = c + DC_8[k];
          if (nc < 0) nc += GRID_W;
          else if (nc >= GRID_W) nc -= GRID_W;
          let nb = nr*GRID_W + nc;
          if (la_data[nb] > 0.0 && base_labels[nb] === 0 && w_grid[nb] === b_id) {
            touches_uncovered_same_basin = true;
            break;
          }
        }
        if (touches_uncovered_same_basin) {
          w_dist[idx] = 0;
          w_label[idx] = lbl;
          buckets[0].push(idx);
        }
      }
    }

    //Watershed-constrained Dial-bucket propagation on uncovered land
    for (let d = 0; d <= max_d; d++) {
      let q = buckets[d & DIAL_BUCKET_MASK];
      if (q.length === 0) continue;

      for (let qi = 0; qi < q.length; qi++) {
        let u = q[qi];
        if (d > w_dist[u]) continue;
        let u_basin = w_grid[u];
        let u_lbl = w_label[u];
        let r = Math.trunc(u/GRID_W);
        let c = u - r*GRID_W;
        let row_dx = dx_q[r];
        let row_diag = diag_q[r];

        for (let k = 0; k < 8; k++) {
          let nr = r + DR_8[k];
          if (nr < 0 || nr >= GRID_H) continue;
          let nc = c + DC_8[k];
          if (nc < 0) nc += GRID_W;
          else if (nc >= GRID_W) nc -= GRID_W;

          let v = nr*GRID_W + nc;
          if (!(la_data[v] > 0.0) || base_labels[v] !== 0 || w_grid[v] !== u_basin) continue;
          let w_step = (DR_8[k] === 0) ? row_dx : ((DC_8[k] === 0) ? DY_Q : row_diag);
          let nd = d + w_step;
          if (nd < w_dist[v]) {
            w_dist[v] = nd;
            w_label[v] = u_lbl;
            buckets[nd & DIAL_BUCKET_MASK].push(v);
            if (nd > max_d) max_d = nd;
          }
        }
      }
      q.length = 0;
    }

    //Pass 2: Commit watershed-snapped labels and fallback to dominant basin label for disconnected islands
    let basin_dom = null;
    for (let i = 0; i < TOTAL_PIXELS; i++) {
      if (!(la_data[i] > 0.0) || base_labels[i] !== 0) continue;
      if (w_label[i] !== 0) {
        out[i] = w_label[i];
      } else if (w_grid[i] > 0) {
        if (!basin_dom) basin_dom = computeBasinDominantLabels(base_labels, w_grid);
        let dom_lbl = basin_dom.get(w_grid[i]);
        if (dom_lbl) out[i] = dom_lbl;
      }
    }

    writePackedRgbaPng(out_path, out);

    //Return statement
    return out_path;
  };

  /**
   * Ensures all base kNN rasters exist on disk prior to parallel worker dispatch.
   *
   * @param {boolean} [arg0_overwrite=false]
   */
  ensureAllKnnBases = function (arg0_overwrite) {
    //Convert from parameters
    let overwrite = Boolean(arg0_overwrite);
    let kinds = ["iso3", "iso2", "hmd", "subngini", "bairoch_1913"];

    //Function body
    for (let i = 0; i < kinds.length; i++)
      loadOrComputeKnnLabels(kinds[i], overwrite);
  };

  if (!isMainThread && workerData && workerData.palaeobins_worker === true) {
    let items = Array.isArray(workerData.items) ? workerData.items : [];
    let overwrite = Boolean(workerData.overwrite);
    for (let i = 0; i < items.length; i++) {
      let item = items[i];
      let yr = item.year;
      let kinds = item.kinds || [];
      let la_data = loadHollingerLandArea(yr);
      let w_grid = loadContemporaneousWatershedGrid(yr, la_data);

      for (let k = 0; k < kinds.length; k++) {
        buildSinglePalaeoBin(yr, kinds[k], { la_data: la_data, overwrite: overwrite, w_grid: w_grid });
      }
      parentPort.postMessage({ kinds: kinds.length, year: yr });
    }
    parentPort.postMessage({ done: true });
  } else {
    if (!global.admin_modern) global.admin_modern = {};

    let roots = resolveRoots();
    global.admin_modern.palaeobins_dir = roots.palaeobins_dir;

    /**
     * Resolves (and builds on-demand if absent) the palaeocoastline-adjusted areal bin PNG path for `(year, kind)`.
     * @alias admin_modern.getPalaeoBinRasterPath
     *
     * @param {number|string} arg0_year
     * @param {string} [arg1_kind="iso3"]
     * @param {Object} [arg2_options]
     *
     * @returns {string}
     */
    global.admin_modern.getPalaeoBinRasterPath = function (arg0_year, arg1_kind, arg2_options) {
      //Convert from parameters
      let yr = parseInt(arg0_year, 10);
      let kind = String(arg1_kind || "iso3");
      let options = arg2_options ? arg2_options : {};
      let local_roots = resolveRoots();
      let out_path = path.join(local_roots.palaeobins_dir, kind, `${kind}_${yr}.png`);

      //Function body
      if (!options.overwrite && fs.existsSync(out_path)) return out_path;
      return buildSinglePalaeoBin(yr, kind, options);
    };

    /**
     * Loads and LRU-caches a palaeocoastline-adjusted areal bin raster as RGBA Image object via GeoPNG.
     * @alias admin_modern.loadPalaeoBinRaster
     *
     * @param {number|string} arg0_year
     * @param {string} [arg1_kind="iso3"]
     * @param {Object} [arg2_options]
     *
     * @returns {Object|null}
     */
    global.admin_modern.loadPalaeoBinRaster = function (arg0_year, arg1_kind, arg2_options) {
      //Convert from parameters
      let yr = parseInt(arg0_year, 10);
      let kind = String(arg1_kind || "iso3");
      let options = arg2_options ? arg2_options : {};
      let bin_path = global.admin_modern.getPalaeoBinRasterPath(yr, kind, options);
      let cache_key = `${kind}|${bin_path}`;

      //Guard clause
      if (!options.bypass_cache && !options.overwrite && _palaeobin_lru.has(cache_key)) {
        let hit = _palaeobin_lru.get(cache_key);
        _palaeobin_lru.delete(cache_key);
        _palaeobin_lru.set(cache_key, hit);
        return hit;
      }

      let img = (global.GeoPNG && typeof GeoPNG.loadImage === "function") ?
        GeoPNG.loadImage(bin_path) : PNG.sync.read(fs.readFileSync(bin_path));
      if (!img) return null;

      if (!options.bypass_cache) {
        _palaeobin_lru.set(cache_key, img);
        while (_palaeobin_lru.size > 12) {
          let old_k = _palaeobin_lru.keys().next().value;
          _palaeobin_lru.delete(old_k);
        }
      }

      //Return statement
      return img;
    };

    /**
     * Clears in-memory LRU caches held by `admin_modern_palaeobins`.
     * @alias admin_modern.clearPalaeoBinCaches
     */
    global.admin_modern.clearPalaeoBinCaches = function () {
      _palaeobin_lru.clear();
      _land_area_lru.clear();
      _watershed_lru.clear();
      _knn_cache.clear();
      _base_label_cache.clear();
    };

    /**
     * Precomputes all kNN bases and per-year palaeocoastline-adjusted areal bins across canonical NWM years.
     * Uses up to 12 worker threads for parallel year-level synthesis.
     * @alias admin_modern.buildAllPalaeoBins
     *
     * @param {Object} [arg0_options]
     *  @param {number} [arg0_options.concurrency=12]
     *  @param {Array<string>} [arg0_options.kinds]
     *  @param {boolean} [arg0_options.overwrite=false]
     *  @param {Array<number>} [arg0_options.years]
     *
     * @returns {Promise<{ built: number, duration_s: number }>}
     */
    global.admin_modern.buildAllPalaeoBins = async function (arg0_options) {
      //Convert from parameters
      let options = arg0_options ? arg0_options : {};
      let t0 = Date.now();
      let overwrite = Boolean(options.overwrite);
      let req_kinds = Array.isArray(options.kinds) ? options.kinds : ["iso3", "iso2", "hmd", "subngini", "bairoch_1913"];
      let years = Array.isArray(options.years) ?
        options.years :
        ((global.NWM && typeof NWM.getYears === "function") ? NWM.getYears() : []);

      if (years.length === 0) {
        let local_json5 = global.JSON5 || require("json5");
        let nwm_p = path.resolve(roots.histmap_dir || path.resolve(__dirname, "..", ".."), "..", "common", "defines", "nwm_defines.json5");
        if (fs.existsSync(nwm_p))
          years = (local_json5.parse(fs.readFileSync(nwm_p, "utf8")).years || []).slice().sort((a, b) => a - b);
      }

      console.log(`[admin_modern_palaeobins] Ensuring base global kNN rasters (${req_kinds.join(", ")})...`);
      for (let i = 0; i < req_kinds.length; i++)
        loadOrComputeKnnLabels(req_kinds[i], overwrite);

      //Assemble year jobs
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
          let out_p = path.join(roots.palaeobins_dir, kd, `${kd}_${yr}.png`);
          if (overwrite || !fs.existsSync(out_p)) y_kinds.push(kd);
        }
        if (y_kinds.length > 0) {
          tasks.push({ kinds: y_kinds, year: yr });
          total_targets += y_kinds.length;
        }
      }

      if (tasks.length === 0) {
        console.log("[admin_modern_palaeobins] All palaeocoastline areal bins already up to date.");
        return { built: 0, duration_s: 0 };
      }

      let max_workers = Math.min(12, Math.max(1, Number(options.concurrency) || Math.min(12, os.cpus().length)), tasks.length);
      let shards = Array.from({ length: max_workers }, () => []);
      for (let i = 0; i < tasks.length; i++) shards[i % max_workers].push(tasks[i]);

      console.log(`[admin_modern_palaeobins] Building ${total_targets} palaeocoastline rasters across ${tasks.length} years using ${max_workers} worker(s)...`);
      let done_rasters = 0;

      await Promise.all(shards.map((shard_items) => {
        return new Promise((resolve, reject) => {
          let w = new Worker(__filename, {
            workerData: {
              items: shard_items,
              overwrite: overwrite,
              palaeobins_worker: true
            }
          });
          w.on("message", (msg) => {
            if (msg && msg.kinds) {
              done_rasters += msg.kinds;
              if (done_rasters % 50 < msg.kinds || done_rasters === total_targets) {
                console.log(`[admin_modern_palaeobins] Progress: ${done_rasters}/${total_targets} rasters (${((Date.now() - t0)/1000).toFixed(1)}s)`);
              }
            }
          });
          w.on("error", reject);
          w.on("exit", (code) => {
            if (code !== 0) reject(new Error(`palaeobins worker exited with code ${code}`));
            else resolve();
          });
        });
      }));

      let dur = (Date.now() - t0)/1000;
      console.log(`[admin_modern_palaeobins] Built ${total_targets} rasters in ${dur.toFixed(1)}s.`);

      //Return statement
      return { built: total_targets, duration_s: dur };
    };

    if (typeof module !== "undefined" && module.exports) {
      module.exports = {
        buildAllPalaeoBins: global.admin_modern.buildAllPalaeoBins,
        buildSinglePalaeoBin: buildSinglePalaeoBin,
        ensureAllKnnBases: ensureAllKnnBases,
        getPalaeoBinRasterPath: global.admin_modern.getPalaeoBinRasterPath,
        loadPalaeoBinRaster: global.admin_modern.loadPalaeoBinRaster
      };
    }
  }
}
