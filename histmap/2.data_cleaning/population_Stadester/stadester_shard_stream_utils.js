//Shared memory-safe 2-pass streaming shard I/O, source resolution, density recomputation, and atomic multi-directory mirroring helpers for Stadestér 2.0

let fs = require("fs");
let JSON5 = require("json5");
let path = require("path");

global.fs = global.fs || fs;
global.JSON5 = global.JSON5 || JSON5;
global.path = global.path || path;
if (!global.main_dir)
  global.main_dir = path.resolve(__dirname, "../../..");

let bootstrap_path = path.resolve(__dirname, "../../../tests/velkscala_flickering_audit/bootstrap_svea.js");
if (fs.existsSync(bootstrap_path))
  require(bootstrap_path);

if (!global.population_Stadester_config)
  require(path.join(global.main_dir, "histmap/2.data_cleaning/population_Stadester/config/stadester_config.js"));
if (!global.StadesterSourceMap)
  require(path.join(global.main_dir, "histmap/2.data_cleaning/population_Stadester/StadesterSourceMap.js"));
if (!global.population_Stadester_uud || !global.population_Stadester_uud.cubicSplineInterpolationObject)
  require(path.join(global.main_dir, "histmap/2.data_cleaning/population_Stadester/stadester_uud.js"));
if (!global.population_Stadester_regions)
  require(path.join(global.main_dir, "histmap/2.data_cleaning/population_Stadester/stadester_regions.js"));
if (!global.population_Stadester_density)
  require(path.join(global.main_dir, "histmap/2.data_cleaning/population_Stadester/stadester_density.js"));
if (!global.population_Stadester_rasters)
  require(path.join(global.main_dir, "histmap/2.data_cleaning/population_Stadester/stadester_rasters.js"));

let DV_DIR = "F:/Active Projects/Project 1436 - Dataview/data/stadester/stadester_2.0";
let REGISTRY_PATH = path.join(global.main_dir, "histmap/2.data_cleaning/population_Stadester/config/stadester_source_registry.json5");
let STAD5_DIR = path.join(global.main_dir, "histmap/5.data_visualisation/stadester/stadester_2.0");
let TRANS_DIR = path.join(global.main_dir, "histmap/3.data_transform/population_Stadester.transform/stadester");

let REGION_TO_PROJECT = {
  "01_centaur": "CENTAUR",
  "02_polaris": "POLARIS",
  "03_preta": "PRETA",
  "04_jade": "JADE",
  "05_indus": "INDUS",
  "06_castle": "CASTLE",
  "07_mandala": "MANDALA",
  "08_saray": "SARAY",
  "09_handbook": "HANDBOOK",
  "10_magnetic": "MAGNETIC",
  "11_quipu": "QUIPU",
  "12_jaguar": "JAGUAR",
  "13_austral": "AUSTRAL",
  "14_nicethi": "NICETHI"
};

let StadesterShardStreamUtils = {
  /**
   * Atomically copies a file using a PID-stamped temp file and rename.
   *
   * @param {string} arg0_src
   * @param {string} arg1_dst
   */
  atomicCopyFileSync: function (arg0_src, arg1_dst) {
    //Convert from parameters
    let dst = arg1_dst;
    let src = arg0_src;
    let tmp_dst = `${dst}.tmp.${process.pid}.${Date.now()}`;

    //Function body
    fs.mkdirSync(path.dirname(dst), { recursive: true });
    fs.copyFileSync(src, tmp_dst);
    if (fs.existsSync(dst)) {
      try { fs.unlinkSync(dst); } catch (e) {}
    }
    fs.renameSync(tmp_dst, dst);
  },


  /**
   * Atomically writes UTF-8 text to a target path via a temp file and rename.
   *
   * @param {string} arg0_target_path
   * @param {string} arg1_content
   */
  atomicWriteSync: function (arg0_target_path, arg1_content) {
    //Convert from parameters
    let content = arg1_content;
    let target_path = arg0_target_path;
    let tmp_path = `${target_path}.tmp.${process.pid}.${Date.now()}`;

    //Function body
    fs.mkdirSync(path.dirname(target_path), { recursive: true });
    fs.writeFileSync(tmp_path, content, "utf8");
    if (fs.existsSync(target_path)) {
      try { fs.unlinkSync(target_path); } catch (e) {}
    }
    fs.renameSync(tmp_path, target_path);
  },


  /**
   * Builds canonical density buffer years matching `population_Stadester_density`.
   *
   * @returns {Array<number>}
   */
  getBufferYears: function () {
    //Declare local instance variables
    let buf_years = [];
    let cfg = (global.population_Stadester_density && population_Stadester_density.getConfig) ?
      population_Stadester_density.getConfig() : (global.population_Stadester_config || {});
    let end_y = cfg.end_year || 2026;
    let start_y = cfg.start_year || -10000;

    //Function body
    for (let y = start_y; y <= end_y; y += 100) {
      if (y !== 0) buf_years.push(y);
    }
    for (let ay of [1950, 2000, 2020]) {
      if (!buf_years.includes(ay)) buf_years.push(ay);
    }
    buf_years.sort(function (a, b) { return a - b; });

    //Return statement
    return buf_years;
  },


  /**
   * Reads `stadester_manifest.json` from `arg0_dir` and returns ordered shard metadata (`{ fn, proj_code }`).
   *
   * @param {string} [arg0_dir]
   *
   * @returns {{ manifest: Object, shard_files: Array<{ fn: string, proj_code: string }> }}
   */
  getShardFilesFromManifest: function (arg0_dir) {
    //Convert from parameters
    let dir_path = path.resolve(arg0_dir || STAD5_DIR);

    //Declare local instance variables
    let man_path = path.join(dir_path, "stadester_manifest.json");
    let shard_files = [];

    //Function body
    if (fs.existsSync(man_path)) {
      let cur_man = JSON.parse(fs.readFileSync(man_path, "utf8"));
      for (let reg of (cur_man.regions || [])) {
        let prefix = `${String(reg.order).padStart(2, "0")}_${reg.slug}`;
        let proj_code = reg.key || REGION_TO_PROJECT[prefix] || "";
        for (let fn of (reg.files || [])) {
          if (fs.existsSync(path.join(dir_path, fn)))
            shard_files.push({ fn: fn, proj_code: proj_code });
        }
      }

      //Return statement
      return { manifest: cur_man, shard_files: shard_files };
    }

    let raw_files = fs.readdirSync(dir_path)
      .filter(function (f) { return /^\d{2}_.*\.json$/.test(f) && !f.includes("manifest"); })
      .sort();
    for (let fn of raw_files) {
      let prefix = fn.replace(/_\d+\.json$|\.json$/, "");
      shard_files.push({ fn: fn, proj_code: REGION_TO_PROJECT[prefix] || "" });
    }

    //Return statement
    return { manifest: null, shard_files: shard_files };
  },


  /**
   * Initialises an empty `dens_lists` map across canonical buffer years.
   *
   * @param {Array<number>} arg0_buf_years
   *
   * @returns {Map<number, Array<number>>}
   */
  initDensityLists: function (arg0_buf_years) {
    let dens_lists = new Map();
    for (let yr of arg0_buf_years) dens_lists.set(yr, []);
    return dens_lists;
  },


  /**
   * Collects per-city density samples across `arg1_buf_years` into `arg2_dens_lists`.
   *
   * @param {Object} arg0_city
   * @param {Array<number>} arg1_buf_years
   * @param {Map<number, Array<number>>} arg2_dens_lists
   */
  recordCityDensities: function (arg0_city, arg1_buf_years, arg2_dens_lists) {
    //Convert from parameters
    let buf_years = arg1_buf_years;
    let city = arg0_city;
    let dens_lists = arg2_dens_lists;

    //Guard clause
    if (!city || !city.density || typeof city.density !== "object") return;

    //Function body
    let dk = Object.keys(city.density).map(Number).filter(Number.isFinite).sort(function (a, b) { return a - b; });
    if (dk.length === 0) return;
    let cur_d = null;
    let dk_idx = -1;
    for (let b_i = 0; b_i < buf_years.length; b_i++) {
      let yr = buf_years[b_i];
      for (let step = 0; step < dk.length && dk_idx + 1 < dk.length && dk[dk_idx + 1] <= yr; step++) {
        dk_idx++;
        cur_d = parseFloat(city.density[dk[dk_idx]]);
      }
      if (cur_d !== null && Number.isFinite(cur_d) && cur_d > 0)
        dens_lists.get(yr).push(cur_d);
    }
  },


  /**
   * Recomputes `area`, `density`, `centre_density`, and `radial_buffers` for a modified settlement
   * while strictly preserving `>= 1975` GHSL built-up area and `1975-2026` GHS-POP series.
   *
   * @param {Object} arg0_city
   * @param {Array<number>} arg1_buf_years
   * @param {Object} arg2_global_density
   * @param {Object} arg3_walkability_ratio_obj
   * @param {Map<number, Float32Array>} arg4_sorted_dens_by_year
   * @param {Object|null} arg5_angel_png
   * @param {Object|null} arg6_clark_png
   */
  recomputeCityDensityAndBuffers: function (
    arg0_city,
    arg1_buf_years,
    arg2_global_density,
    arg3_walkability_ratio_obj,
    arg4_sorted_dens_by_year,
    arg5_angel_png,
    arg6_clark_png
  ) {
    //Convert from parameters
    let angel_png = arg5_angel_png;
    let buf_years = arg1_buf_years;
    let cfg = global.population_Stadester_config || {};
    let city = arg0_city;
    let clark_png = arg6_clark_png;
    let global_density = arg2_global_density;
    let sorted_dens_by_year = arg4_sorted_dens_by_year;
    let walkability_ratio_obj = arg3_walkability_ratio_obj;

    //Guard clause
    if (!city || !city.population || !Array.isArray(city.coords) || city.coords.length < 2) return;

    //Preserve GHSL 1975-2026 area unconditionally
    let saved_ghsl_area = {};
    if (city.area && typeof city.area === "object") {
      for (let [yk, av] of Object.entries(city.area)) {
        let yn = Number(yk);
        if (Number.isFinite(yn) && yn >= 1975 && Number(av) > 0) saved_ghsl_area[yk] = Number(av);
      }
    }

    city.area = {};
    city.rni = {};
    city.density = {};
    city.centre_density = {};
    city.radial_buffers = {};

    population_Stadester_density.estimateBaselineCityArea(city, global_density);
    population_Stadester_density.calculateRemainderCityArea(city, global_density);

    for (let [yk, av] of Object.entries(saved_ghsl_area)) {
      let pv = parseFloat(city.population[yk]) || 0;
      if (pv > 0 && Number.isFinite(av) && av > 0) city.area[yk] = Math.max(0.01, av);
    }

    let a_keys = Object.keys(city.area);
    for (let i = 0; i < a_keys.length; i++) {
      let yr = a_keys[i];
      let pop_val = (city.population[yr] !== undefined) ? parseFloat(city.population[yr]) : null;
      let a_val = parseFloat(city.area[yr]);
      if (pop_val !== null && !isNaN(pop_val) && pop_val <= 0) city.area[yr] = 0;
      else if (isNaN(a_val) || a_val <= 0) city.area[yr] = 0.01;
    }
    for (let i = 0; i < a_keys.length; i++) {
      let yr = a_keys[i];
      let a = parseFloat(city.area[yr]);
      let p = parseFloat(city.population[yr]);
      if (!isNaN(a) && a > 0 && !isNaN(p) && p > 0) city.density[yr] = p / a;
    }

    if (global.population_Stadester_regions && typeof population_Stadester_regions.classifyCoords === "function") {
      let cls = population_Stadester_regions.classifyCoords(city.coords);
      if (cls) {
        city.region = cls.region;
        city.angel_region = cls.angel_region;
        city.clark_region = cls.clark_region;
      }
    } else {
      if (!city.angel_region && angel_png && global.population_Stadester_rasters) {
        let px = population_Stadester_rasters.getCoordsPixel(city.coords, { height: angel_png.height, width: angel_png.width });
        let idx = (px[1]*angel_png.width + px[0])*4;
        let b = angel_png.data[idx + 2], g = angel_png.data[idx + 1], r = angel_png.data[idx];
        for (let rk of Object.keys(cfg.angel_regions || {})) {
          let c = cfg.angel_regions[rk].colour;
          if (c && c[0] === r && c[1] === g && c[2] === b) { city.angel_region = rk; break; }
        }
      }
      if (!city.clark_region && clark_png && global.population_Stadester_rasters) {
        let px = population_Stadester_rasters.getCoordsPixel(city.coords, { height: clark_png.height, width: clark_png.width });
        let idx = (px[1]*clark_png.width + px[0])*4;
        let b = clark_png.data[idx + 2], g = clark_png.data[idx + 1], r = clark_png.data[idx];
        for (let rk of Object.keys(cfg.clark_regions || {})) {
          let rc = cfg.clark_regions[rk];
          if (rc && rc.colour && rc.colour[0] === r && rc.colour[1] === g && rc.colour[2] === b) { city.clark_region = rk; break; }
        }
      }
      if (!city.angel_region || !cfg.angel_regions || !cfg.angel_regions[city.angel_region]) city.angel_region = "eu_and_japan";
      if (!city.clark_region || !cfg.clark_regions || !cfg.clark_regions[city.clark_region]) city.clark_region = "eu_and_east_asia";
    }

    let d_keys = Object.keys(city.density).map(Number).filter(Number.isFinite).sort(function (a, b) { return a - b; });
    let px_area = population_Stadester_density.getPixelAreaAtLatitude(city.coords[0]);

    for (let i = 0; i < buf_years.length; i++) {
      let yr = buf_years[i];
      if (city.population[yr] === undefined) continue;
      let p_yr = parseFloat(city.population[yr]);
      if (!(p_yr > 0)) continue;

      let cur_dens = null;
      for (let d_i = 0; d_i < d_keys.length; d_i++) {
        if (d_keys[d_i] <= yr) cur_dens = city.density[d_keys[d_i]];
      }
      if (cur_dens !== null && cur_dens > 0) {
        let sorted_arr = sorted_dens_by_year.get(yr);
        let total_c = (sorted_arr && sorted_arr.length > 0) ? sorted_arr.length : 1;
        let rank = 1;
        if (sorted_arr && sorted_arr.length > 0) {
          let hi = sorted_arr.length - 1, lo = 0;
          for (let iter = 0; iter < 64 && lo <= hi; iter++) {
            let mid = (lo + hi) >> 1;
            if (sorted_arr[mid] > cur_dens) lo = mid + 1;
            else hi = mid - 1;
          }
          rank = Math.max(1, lo + 1);
        }
        let g_dens = global_density[yr] || 180;
        let a_val = 130 * Math.log(total_c / 120 / rank) + 506 + g_dens;
        city.centre_density[yr] = Math.max(10, a_val);
      }

      let c_area = parseFloat(city.area[yr]) || 0;
      let pixel_size = (px_area > 0) ? Math.ceil(c_area / px_area) : 1;
      if (pixel_size > 1) {
        city.radial_buffers[yr] = population_Stadester_density.getCityPopulationByPixelRing(city, yr, { walkability_ratio_obj: walkability_ratio_obj });
        if (!Array.isArray(city.radial_buffers[yr]) || city.radial_buffers[yr].length === 0 || isNaN(city.radial_buffers[yr][0]))
          city.radial_buffers[yr] = [p_yr];
      } else {
        city.radial_buffers[yr] = [p_yr];
      }
    }
  },


  /**
   * Resolves all clean MLA-9 citations for a settlement using an existing `sources_dict`,
   * preserving `SHK_*` / registry / existing citations without dropping previously resolved IDs.
   *
   * @param {Object} arg0_city
   * @param {string} arg1_proj_code
   * @param {Object} arg2_old_dict
   * @param {Object} arg3_registry
   * @param {Array<string>} [arg4_extra_tokens]
   *
   * @returns {Array<string>}
   */
  resolveCleanCitations: function (arg0_city, arg1_proj_code, arg2_old_dict, arg3_registry, arg4_extra_tokens) {
    //Convert from parameters
    let city = arg0_city || {};
    let extra_tokens = Array.isArray(arg4_extra_tokens) ? arg4_extra_tokens : [];
    let old_dict = arg2_old_dict || {};
    let proj_code = arg1_proj_code || "";
    let registry = arg3_registry || {};

    //Declare local instance variables
    let raw_tokens = [];

    //Function body
    if (Array.isArray(city._granular_sources)) {
      for (let x = 0; x < city._granular_sources.length; x++) raw_tokens.push(city._granular_sources[x]);
    }
    if (Array.isArray(city.sources)) {
      for (let x = 0; x < city.sources.length; x++) raw_tokens.push(city.sources[x]);
    }
    if (typeof city.source === "string" && city.source.trim().length > 0) {
      let parts = global.StadesterSourceMap.splitTopLevelSemicolons(city.source);
      for (let x = 0; x < parts.length; x++) {
        let pt = parts[x].trim();
        if (!pt) continue;
        if (/^\d+$/.test(pt) && old_dict[pt]) raw_tokens.push(old_dict[pt]);
        else if (!/^\d+$/.test(pt)) raw_tokens.push(pt);
      }
    }
    for (let x = 0; x < extra_tokens.length; x++) {
      if (extra_tokens[x]) raw_tokens.push(extra_tokens[x]);
    }
    if (!city.viscount_project && proj_code) city.viscount_project = proj_code;
    if (city.viscount_project) raw_tokens.push(city.viscount_project);

    //Return statement
    return global.StadesterSourceMap.expandCitationTokens(raw_tokens, city, registry);
  },


  /**
   * Executes Pass 2: builds globally deduplicated sorted `stadester_sources.json`, recomputes density &
   * radial buffers for `dirty_keys_by_shard`, rewrites `city.source` IDs cleanly, updates `stadester_manifest.json`,
   * and atomically mirrors all shards + manifests across `TRANS_DIR`, `STAD5_DIR`, and `DV_DIR`.
   *
   * @param {Object} arg0_options
   *  @param {Array<number>} arg0_options.buf_years
   *  @param {Object|null} arg0_options.cur_man
   *  @param {Map<number, Array<number>>} arg0_options.dens_lists
   *  @param {Map<string, Set<string>>} arg0_options.dirty_keys_by_shard
   *  @param {string} [arg0_options.dv_dir]
   *  @param {Array<{ fn: string, proj_code: string }>} arg0_options.shard_files
   *  @param {string} [arg0_options.stad5_dir]
   *  @param {Map<string, string>} arg0_options.tmp_id_to_cit
   *  @param {string} [arg0_options.trans_dir]
   *  @param {Set<string>} arg0_options.unique_cits_set
   *
   * @returns {Object} `{ total_entries, unique_sources, shard_stats }`
   */
  runPass2DensityAndSourceMirror: function (arg0_options) {
    //Convert from parameters
    let options = (arg0_options) ? arg0_options : {};
    let buf_years = options.buf_years;
    let cur_man = options.cur_man;
    let dens_lists = options.dens_lists;
    let dirty_keys_by_shard = options.dirty_keys_by_shard || new Map();
    let dv_dir = options.dv_dir ? path.resolve(options.dv_dir) : DV_DIR;
    let shard_files = options.shard_files;
    let stad5_dir = options.stad5_dir ? path.resolve(options.stad5_dir) : STAD5_DIR;
    let tmp_id_to_cit = options.tmp_id_to_cit;
    let trans_dir = options.trans_dir ? path.resolve(options.trans_dir) : TRANS_DIR;
    let unique_cits_set = options.unique_cits_set;

    //1. Build globally sorted source IDs
    let unique_cits = Array.from(unique_cits_set).sort();
    let cit_to_final_id = new Map();
    let new_sources_obj = {};
    for (let i = 0; i < unique_cits.length; i++) {
      let id_str = String(i + 1);
      cit_to_final_id.set(unique_cits[i], id_str);
      new_sources_obj[id_str] = unique_cits[i];
    }

    //2. Sort global densities by year (Float32Array)
    let sorted_dens_by_year = new Map();
    for (let yr of buf_years) {
      let arr = dens_lists.get(yr) || [];
      let f32 = Float32Array.from(arr);
      dens_lists.delete(yr);
      f32.sort(function (a, b) { return b - a; });
      sorted_dens_by_year.set(yr, f32);
    }
    if (typeof global.gc === "function") global.gc();

    let global_density = population_Stadester_density.getGlobalPopulationDensityObject();
    let walkability_ratio_obj = population_Stadester_density.getWalkabilityRatioObject();
    let pngjs_lib = global.pngjs || require("pngjs");
    let raw_folder = (global.population_Stadester && population_Stadester.raw_folder) ?
      population_Stadester.raw_folder :
      path.join(global.main_dir, "histmap/1.data_raw/stadester");
    let angel_path = path.join(raw_folder, "angel", "angel_subdivisions.png");
    let clark_path = path.join(raw_folder, "clark", "clark_subdivisions.png");
    let angel_png = fs.existsSync(angel_path) ? pngjs_lib.PNG.sync.read(fs.readFileSync(angel_path)) : null;
    let clark_png = fs.existsSync(clark_path) ? pngjs_lib.PNG.sync.read(fs.readFileSync(clark_path)) : null;

    let dv_exists = fs.existsSync(dv_dir);
    let shard_stats = new Map();

    //3. Stream Pass 2 shards one by one from trans_dir and mirror to stad5_dir / dv_dir
    for (let sf of shard_files) {
      let fp = path.join(trans_dir, sf.fn);
      let obj = JSON.parse(fs.readFileSync(fp, "utf8"));
      let dirty_set = dirty_keys_by_shard.get(sf.fn) || new Set();

      for (let ck of Object.keys(obj)) {
        let city = obj[ck];
        if (!city || typeof city !== "object") continue;
        if (dirty_set.has(ck)) {
          this.recomputeCityDensityAndBuffers(
            city,
            buf_years,
            global_density,
            walkability_ratio_obj,
            sorted_dens_by_year,
            angel_png,
            clark_png
          );
        }
        if (typeof city.source === "string" && city.source.length > 0) {
          let tids = city.source.split(";");
          let f_nums = [];
          let seen = new Set();
          for (let tid of tids) {
            let cit = tmp_id_to_cit.get(tid);
            let fid = cit ? cit_to_final_id.get(cit) : null;
            if (fid && !seen.has(fid)) {
              seen.add(fid);
              f_nums.push(Number(fid));
            }
          }
          f_nums.sort(function (a, b) { return a - b; });
          city.source = f_nums.join(";");
        }
        if (city.sources !== undefined) delete city.sources;
        if (city._granular_sources !== undefined) delete city._granular_sources;
        if (city._chapter_refs !== undefined) delete city._chapter_refs;
        if (city._chapter_ref !== undefined) delete city._chapter_ref;
        if (city.type !== undefined) delete city.type;
      }

      let entries = Object.entries(obj);
      obj = null;
      let bytes = this.streamWriteSingleShardAtomic(fp, entries);
      shard_stats.set(sf.fn, { bytes: bytes, count: entries.length });
      entries = null;

      this.atomicCopyFileSync(fp, path.join(stad5_dir, sf.fn));
      if (dv_exists) this.atomicCopyFileSync(fp, path.join(dv_dir, sf.fn));
      if (typeof global.gc === "function") global.gc();
    }

    //4. Write stadester_sources.json atomically across all directories
    let src_payload = {
      citation_format: "MLA-9-Markdown",
      delimiter: ";",
      domain: "stadester_2.0",
      generated_at_gmt0: new Date().toISOString().replace(/\.\d{3}Z$/, "Z"),
      schema_version: "2.0",
      sources: new_sources_obj,
      total_sources: unique_cits.length
    };
    let src_str = JSON.stringify(src_payload, null, 2);
    this.atomicWriteSync(path.join(trans_dir, "stadester_sources.json"), src_str);
    this.atomicWriteSync(path.join(stad5_dir, "stadester_sources.json"), src_str);
    if (dv_exists) this.atomicWriteSync(path.join(dv_dir, "stadester_sources.json"), src_str);

    //5. Update stadester_manifest.json with exact byte sizes & entry counts
    let total_entries = 0;
    if (cur_man && Array.isArray(cur_man.regions)) {
      let new_regions = [];
      for (let reg of cur_man.regions) {
        let rb = 0, rc = 0;
        for (let fn of (reg.files || [])) {
          let st = shard_stats.get(fn);
          if (st) { rb += st.bytes; rc += st.count; }
        }
        total_entries += rc;
        new_regions.push({
          bytes: rb,
          count: rc,
          files: reg.files,
          key: reg.key,
          order: reg.order,
          slug: reg.slug,
          z_priority: reg.z_priority
        });
      }
      let man_str = JSON.stringify({
        format: cur_man.format || "stadester_viscount_v1",
        generated_at: new Date().toISOString(),
        regions: new_regions,
        total_cities: total_entries,
        total_entries: total_entries,
        version: cur_man.version || "2.0"
      }, null, 2);
      this.atomicWriteSync(path.join(trans_dir, "stadester_manifest.json"), man_str);
      this.atomicWriteSync(path.join(stad5_dir, "stadester_manifest.json"), man_str);
      if (dv_exists) this.atomicWriteSync(path.join(dv_dir, "stadester_manifest.json"), man_str);
    }

    //Return statement
    return {
      shard_stats: shard_stats,
      total_entries: total_entries,
      unique_sources: unique_cits.length
    };
  },


  /**
   * Streams a large shard object (`[key, value]` pairs) to disk atomically with 8 MB buffering.
   *
   * @param {string} arg0_full_path
   * @param {Array<[string, Object]>} arg1_entries
   *
   * @returns {number} Bytes written
   */
  streamWriteSingleShardAtomic: function (arg0_full_path, arg1_entries) {
    //Convert from parameters
    let entries = arg1_entries;
    let full_path = arg0_full_path;

    //Declare local instance variables
    let buffer = ["{\n"];
    let buffer_len = 2;
    let fd;
    let flush_threshold = 8 * 1024 * 1024;
    let tmp_path = `${full_path}.tmp.${process.pid}`;
    let wrote_any = false;

    //Function body
    fs.mkdirSync(path.dirname(full_path), { recursive: true });
    fd = fs.openSync(tmp_path, "w");
    try {
      for (let i = 0; i < entries.length; i++) {
        let val_str = JSON.stringify(entries[i][1], null, 2);
        if (val_str === undefined) continue;
        let chunk = (wrote_any ? ",\n  " : "  ") + `${JSON.stringify(entries[i][0])}: ${val_str.replace(/\n/g, "\n  ")}`;
        buffer.push(chunk);
        buffer_len += chunk.length;
        wrote_any = true;
        if (buffer_len >= flush_threshold) {
          fs.writeSync(fd, buffer.join(""), null, "utf8");
          buffer = [];
          buffer_len = 0;
        }
      }
      buffer.push("\n}\n");
      fs.writeSync(fd, buffer.join(""), null, "utf8");
    } finally {
      fs.closeSync(fd);
    }
    if (fs.existsSync(full_path)) {
      try { fs.unlinkSync(full_path); } catch (e) {}
    }
    fs.renameSync(tmp_path, full_path);

    //Return statement
    return fs.statSync(full_path).size;
  }
};

global.StadesterShardStreamUtils = StadesterShardStreamUtils;
module.exports = {
  DV_DIR,
  REGION_TO_PROJECT,
  REGISTRY_PATH,
  STAD5_DIR,
  StadesterShardStreamUtils,
  TRANS_DIR
};
