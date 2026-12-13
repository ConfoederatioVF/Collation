//Initialise functions
{
  if (!global.population_Stadester_rasters) global.population_Stadester_rasters = {};
  if (!global.population_Stadester_config && typeof require !== "undefined")
    try { require(path.join(__dirname, "config", "stadester_config.js")); } catch (e) {}
  if (!global.StadesterPartitionIO && typeof require !== "undefined")
    try { require(path.join(__dirname, "StadesterPartitionIO.js")); } catch (e) {}
  if ((!global.population_Stadester_rasters || !global.population_Stadester_rasters.demoteSubThresholdUrbanComponents) && typeof require !== "undefined" && fs.existsSync(path.join(__dirname, "stadester_sub5k_reconcile.js")))
    try { require(path.join(__dirname, "stadester_sub5k_reconcile.js")); } catch (e) {}
  if (!global.population_Stadester_native && typeof require !== "undefined" && fs.existsSync(path.join(__dirname, "stadester_native.js")))
    try { require(path.join(__dirname, "stadester_native.js")); } catch (e) {}
  if ((!global.GeoPNG || !GeoPNG.tasks || !GeoPNG.tasks.stadester_base_raster) && typeof require !== "undefined" && fs.existsSync(path.join(__dirname, "tasks_stadester.js")))
    try { require(path.join(__dirname, "tasks_stadester.js")); } catch (e) {}
  if (!global.ViscountSubadminScaler && typeof require !== "undefined") {
    try {
      let vs_p = path.resolve(__dirname, "../../3.data_transform/population_Substrata.viscount/ViscountSubadminScaler.js");
      if (fs.existsSync(vs_p)) require(vs_p);
    } catch (e) {}
  }
  if (!global.ViscountIslandChronology && typeof require !== "undefined") {
    try {
      let vic_p = path.resolve(__dirname, "../../3.data_transform/population_Substrata.viscount/ViscountIslandChronology.js");
      if (fs.existsSync(vic_p)) require(vic_p);
    } catch (e) {}
  }

  /**
   * Generates Stadestér Population rasters in parallel using GeoPNG.processTimeseriesParallel.
   * @alias population_Stadester_rasters.generatePopulationRastersParallel
   *
   * @param {Array<number>} arg0_years
   * @param {Object} [arg1_options]
   *
   * @returns {Promise<Array<string>>}
   */
  population_Stadester_rasters.generatePopulationRastersParallel = async function (arg0_years, arg1_options) {
    //Convert from parameters
    let years = arg0_years;
    let options = (arg1_options) ? arg1_options : {};

    //Declare local instance variables
    let cfg_cap = (GeoPNG.compute_limits && GeoPNG.compute_limits.cpu && GeoPNG.compute_limits.cpu.max_workers) ?
      Number(GeoPNG.compute_limits.cpu.max_workers) : 4;
    let default_concurrency = (typeof require !== "undefined") ? Math.min(cfg_cap, require("os").cpus().length || 4) : 4;
    let pipeline_conc = (GeoPNG.compute_limits && GeoPNG.compute_limits.cpu && GeoPNG.compute_limits.cpu.pipeline_concurrency) ?
      Number(GeoPNG.compute_limits.cpu.pipeline_concurrency) : 4;
    let use_accel_local = (options.use_gpu !== false && GeoPNG.gpu && ((GeoPNG.native && GeoPNG.native.isAvailable()) || GeoPNG.gpu.isAvailable()));
    let worker_options = (population_Stadester_rasters.buildWorkerOptions) ?
      population_Stadester_rasters.buildWorkerOptions(options) : Object.assign({}, options);

    if ((use_accel_local || options.use_workers === false) && typeof population_Stadester_rasters.loadStadesterLiteList === "function")
      population_Stadester_rasters.loadStadesterLiteList(options);

    //Return statement
    return GeoPNG.processTimeseriesParallel({
      concurrency: use_accel_local ? Math.min(options.concurrency || pipeline_conc, pipeline_conc) : Math.min(options.concurrency || default_concurrency, cfg_cap),
      items: years,
      name: use_accel_local ? "Stadester Population Rasters [Accel]" : "Stadester Population Rasters",
      use_workers: use_accel_local ? false : options.use_workers,
      task_generator: use_accel_local ? null : ((year) => {
        return {
          type: "stadester_population_raster",
          options: worker_options,
          year: year
        };
      }),
      handler: async (year) => population_Stadester_rasters.generateStadesterPopulationRaster(year, options)
    });
  };


  /**
   * Generates Stadestér Rural rasters in parallel using GeoPNG.processTimeseriesParallel.
   * @alias population_Stadester_rasters.generateRuralRastersParallel
   *
   * @param {Array<number>} arg0_years
   * @param {Object} [arg1_options]
   *
   * @returns {Promise<Array<string>>}
   */
  population_Stadester_rasters.generateRuralRastersParallel = async function (arg0_years, arg1_options) {
    //Convert from parameters
    let years = arg0_years;
    let options = (arg1_options) ? arg1_options : {};

    //Declare local instance variables
    let cfg_cap = (GeoPNG.compute_limits && GeoPNG.compute_limits.cpu && GeoPNG.compute_limits.cpu.max_workers) ?
      Number(GeoPNG.compute_limits.cpu.max_workers) : 4;
    let default_concurrency = (typeof require !== "undefined") ? Math.min(cfg_cap, require("os").cpus().length || 4) : 4;
    let pipeline_conc = (GeoPNG.compute_limits && GeoPNG.compute_limits.cpu && GeoPNG.compute_limits.cpu.pipeline_concurrency) ?
      Number(GeoPNG.compute_limits.cpu.pipeline_concurrency) : 4;
    let use_accel_local = (options.use_gpu !== false && GeoPNG.gpu && ((GeoPNG.native && GeoPNG.native.isAvailable()) || GeoPNG.gpu.isAvailable()));
    let worker_options = (population_Stadester_rasters.buildWorkerOptions) ?
      population_Stadester_rasters.buildWorkerOptions(options) : Object.assign({}, options);

    if ((use_accel_local || options.use_workers === false) && typeof population_Stadester_rasters.loadStadesterLiteList === "function")
      population_Stadester_rasters.loadStadesterLiteList(options);

    //Return statement
    return GeoPNG.processTimeseriesParallel({
      concurrency: use_accel_local ? Math.min(options.concurrency || pipeline_conc, pipeline_conc) : Math.min(options.concurrency || default_concurrency, cfg_cap),
      items: years,
      name: use_accel_local ? "Stadester Rural Rasters [Accel]" : "Stadester Rural Rasters",
      use_workers: use_accel_local ? false : options.use_workers,
      task_generator: use_accel_local ? null : ((year) => {
        if (year < -10000) {
          let rural_folder = options.input_rurc_folder || `${h2}/population_Stadester/stadester_rural_rasters/`;
          let output_file_path = path.join(rural_folder, `stadester_rural_${year}.png`);
          let substrata_file_path = population_Stadester_rasters.getSubstrataRasterPath(year, options);
          if (fs.existsSync(substrata_file_path)) {
            return {
              type: "copy",
              from_file_path: substrata_file_path,
              output_file_path: output_file_path
            };
          }
        }
        return {
          type: "stadester_rural_raster",
          options: worker_options,
          year: year
        };
      }),
      handler: async (year) => population_Stadester_rasters.generateStadesterRuralRaster(year, options)
    });
  };


  /**
   * Generates Stadestér Population raster and reconciles rural population to targets in float32.
   * @alias population_Stadester_rasters.generateStadesterPopulationRaster
   *
   * @param {number} arg0_year
   * @param {Object} [arg1_options]
   *
   * @returns {Promise<string>} output file path
   */
  population_Stadester_rasters.generateStadesterPopulationRaster = async function (arg0_year, arg1_options) {
    //Convert from parameters
    let year = parseInt(arg0_year);
    let options = (arg1_options) ? arg1_options : {};

    //Declare local instance variables
    let result = await population_Stadester_rasters.reconcileStadesterDemographics(year, options);

    //Return statement
    return result.pop_file_path;
  };


  /**
   * Generates Stadestér Rural raster for a single year by reconciling with national targets in float32.
   * @alias population_Stadester_rasters.generateStadesterRuralRaster
   *
   * @param {number} arg0_year
   * @param {Object} [arg1_options]
   *
   * @returns {Promise<string>} output file path
   */
  population_Stadester_rasters.generateStadesterRuralRaster = async function (arg0_year, arg1_options) {
    //Convert from parameters
    let year = parseInt(arg0_year);
    let options = (arg1_options) ? arg1_options : {};

    //Declare local instance variables
    let result = await population_Stadester_rasters.reconcileStadesterDemographics(year, options);

    //Return statement
    return result.rural_file_path;
  };


  /**
   * Caches active Viscount areal mask definitions and returns a flat pixel index to areal mask label mapping for a given year,
   * falling back to ISO3 country geocodes outside active Viscount masks.
   * @alias population_Stadester_rasters.getPixelToArealMaskMapping
   *
   * @param {number} arg0_year
   * @param {Object} [arg1_options]
   *
   * @returns {Array<string|null>|null}
   */
  population_Stadester_rasters.getPixelToArealMaskMapping = function (arg0_year, arg1_options) {
    //Convert from parameters
    let year = parseInt(arg0_year);
    let options = (arg1_options) ? arg1_options : {};

    //Declare local instance variables
    let best_dist_sq;
    let config_dir = "";
    let height = 2160;
    let is_viscount_px;
    let json5_lib = global.JSON5 || ((typeof require !== "undefined") ? require("json5") : null);
    let mask_map;
    let n_pixels = 4320*2160;
    let pixel_to_geocode = population_Stadester_rasters.getPixelToGeocodeMapping();
    let png_cls = (global.pngjs && global.pngjs.PNG) ? global.pngjs.PNG : (global.PNG || require("pngjs").PNG);
    let projects;
    let raw_land_mask = global._cached_stadester_raw_land_mask || null;
    let root_dir = "";
    let stamped_any = false;
    let width = 4320;

    //Guard clauses
    if (!pixel_to_geocode) return null;
    let only_set = (Array.isArray(options.only_projects) && options.only_projects.length > 0) ?
      new Set(options.only_projects.map((arg0_k) => String(arg0_k || "").toUpperCase())) : null;
    let only_sig = only_set ? Array.from(only_set).sort().join(",") : "ALL";
    let mask_cache_key = `${options.viscount_config_dir || ""}::${options.project_root || ""}::${only_sig}`;
    if (!global._cached_stadester_viscount_masks_by_key)
      global._cached_stadester_viscount_masks_by_key = new Map();
    if (global._cached_stadester_areal_mask_year === year && global._cached_stadester_areal_mask_map && global._cached_stadester_areal_mask_sig === mask_cache_key)
      return global._cached_stadester_areal_mask_map;

    //Function body
    let cached_hit = global._cached_stadester_viscount_masks_by_key.get(mask_cache_key);
    if (!cached_hit) {
      let candidate_dirs = [];

      if (options.viscount_config_dir) candidate_dirs.push(options.viscount_config_dir);
      if (typeof h3 !== "undefined") candidate_dirs.push(path.join(h3, "population_Substrata.viscount/config"));
      candidate_dirs.push(path.resolve(__dirname, "../../3.data_transform/population_Substrata.viscount/config"));
      for (let i = 0; i < candidate_dirs.length; i++) {
        if (candidate_dirs[i] && fs.existsSync(candidate_dirs[i])) { config_dir = candidate_dirs[i]; break; }
      }

      if (options.project_root) {
        root_dir = options.project_root;
      } else if (config_dir) {
        let up_root = path.resolve(config_dir, "../../../..");
        root_dir = fs.existsSync(path.join(up_root, "histmap")) ? up_root : process.cwd();
      } else {
        root_dir = process.cwd();
      }

      let cached_list = [];

      if (config_dir && fs.existsSync(config_dir) && json5_lib) {
        let cfg_files = fs.readdirSync(config_dir).filter((arg0_f) => (arg0_f.endsWith(".json5") || arg0_f.endsWith(".json")) && !arg0_f.endsWith("_dasymetric_admixture.json5"));
        let descriptors = [];
        let owner_z_grid = new Uint8Array(n_pixels);
        let owner_z_grid_pre1ad = new Uint8Array(n_pixels);
        let owner_z_cache_path = options.owner_z_cache_path ? path.resolve(root_dir, options.owner_z_cache_path) : "";
        let loaded_owner_z_cache = false;

        if (only_set && owner_z_cache_path && fs.existsSync(owner_z_cache_path)) {
          try {
            let obuf = fs.readFileSync(owner_z_cache_path);
            if (obuf.byteLength === 8 + n_pixels*2 && obuf.toString("ascii", 0, 4) === "OWNZ" && obuf.readUInt32LE(4) === n_pixels) {
              owner_z_grid.set(new Uint8Array(obuf.buffer, obuf.byteOffset + 8, n_pixels));
              owner_z_grid_pre1ad.set(new Uint8Array(obuf.buffer, obuf.byteOffset + 8 + n_pixels, n_pixels));
              loaded_owner_z_cache = true;
            }
          } catch (e) {}
        }

        let registry = (!loaded_owner_z_cache && global.StadesterPartitionIO) ?
          global.StadesterPartitionIO.loadPrecedenceRegistry(options.precedence_config_path) : { projects_by_key: {}, temporal_iso3_overrides: [] };
        let temporal_overrides = Array.isArray(registry.temporal_iso3_overrides) ? registry.temporal_iso3_overrides : [];
        let ov_claim_post_exclude = new Map();
        let ov_claim_pre_z = new Map();

        for (let t_i = 0; t_i < temporal_overrides.length; t_i++) {
          let ov = temporal_overrides[t_i];
          let owner_key = String(ov.owner_project || "").toUpperCase();
          let base_key = String(ov.base_owner_project || "").toUpperCase();
          let owner_reg = (registry.projects_by_key && registry.projects_by_key[owner_key]) ? registry.projects_by_key[owner_key] : null;
          let ov_z = owner_reg ? Number(owner_reg.z_priority || owner_reg.order || 0) : 0;
          if (ov_z <= 0 || !ov.mask_paths || typeof ov.mask_paths !== "object") continue;

          let m_keys = Object.keys(ov.mask_paths);
          let combined_m = new Uint8Array(n_pixels);
          for (let m_k = 0; m_k < m_keys.length; m_k++) {
            let m_abs = path.resolve(root_dir, ov.mask_paths[m_keys[m_k]]);
            if (!fs.existsSync(m_abs)) continue;
            let m_png = png_cls.sync.read(fs.readFileSync(m_abs));
            for (let idx = 0; idx < n_pixels; idx++) {
              let p4 = idx*4;
              if (m_png.data[p4 + 3] > 0 && (m_png.data[p4] | m_png.data[p4 + 1] | m_png.data[p4 + 2]) !== 0)
                combined_m[idx] = 1;
            }
          }
          if (base_key) ov_claim_post_exclude.set(owner_key, combined_m);
          ov_claim_pre_z.set(owner_key, { mask: combined_m, z: ov_z });
        }

        for (let i = 0; i < cfg_files.length; i++) {
          let abs_cfg = path.join(config_dir, cfg_files[i]);
          try {
            let raw = json5_lib.parse(fs.readFileSync(abs_cfg, "utf8"));
            let proj_key = String(raw.key || "").toUpperCase();
            let reg_proj = (registry.projects_by_key && registry.projects_by_key[proj_key]) ? registry.projects_by_key[proj_key] : {};

            descriptors.push({
              ...reg_proj,
              ...raw,
              key: proj_key,
              order: Number(raw.order || reg_proj.order || 1),
              z_priority: Number(raw.z_priority || reg_proj.z_priority || raw.order || reg_proj.order || 1)
            });
          } catch (e) {}
        }
        descriptors.sort((arg0_a, arg1_b) => (arg1_b.z_priority || arg1_b.order || 0) - (arg0_a.z_priority || arg0_a.order || 0));

        for (let i = 0; i < descriptors.length; i++) {
          let desc = descriptors[i];
          if (loaded_owner_z_cache && only_set && !only_set.has(desc.key)) continue;
          let manifest_abs = desc.areal_masks_manifest ? path.resolve(root_dir, desc.areal_masks_manifest) : "";

          if (!manifest_abs || !fs.existsSync(manifest_abs)) continue;
          let is_polaris = (desc.pipeline_mode === "polaris_russia_delegate");
          let manifest_obj = json5_lib.parse(fs.readFileSync(manifest_abs, "utf8"));
          let proj_domain = new Uint8Array(n_pixels);
          let proj_z = Number(desc.z_priority || desc.order || 1);
          let sources = manifest_obj.substrata_sources || {};
          let src_keys = Object.keys(sources);

          for (let x = 0; x < src_keys.length; x++) {
            let src = sources[src_keys[x]];
            let dom_code = (src.domain_code !== undefined) ? src.domain_code : (x + 1);
            let domain_mask_abs = src.domain_mask_png ? path.resolve(root_dir, src.domain_mask_png) : "";
            let sample_yr = (src.sample_year !== undefined) ? src.sample_year : 1000;
            let sample_path = path.join(root_dir, src.rasters_folder || "", `popc_${sample_yr}.png`);

            if (domain_mask_abs && fs.existsSync(domain_mask_abs)) {
              let dm_png = png_cls.sync.read(fs.readFileSync(domain_mask_abs));
              for (let idx = 0; idx < n_pixels; idx++) {
                if (proj_domain[idx] !== 0) continue;
                let p4 = idx*4;
                if (dm_png.data[p4 + 3] > 0 && (dm_png.data[p4] | dm_png.data[p4 + 1] | dm_png.data[p4 + 2]) !== 0)
                  proj_domain[idx] = dom_code;
              }
              dm_png = null;
            }
            if (fs.existsSync(sample_path)) {
              let s_png = png_cls.sync.read(fs.readFileSync(sample_path));
              for (let idx = 0; idx < n_pixels; idx++) {
                if (proj_domain[idx] !== 0) continue;
                let p4 = idx*4;
                if ((s_png.data[p4] | s_png.data[p4 + 1] | s_png.data[p4 + 2] | s_png.data[p4 + 3]) !== 0)
                  proj_domain[idx] = dom_code;
              }
              s_png = null;
            }
          }

          if (is_polaris && manifest_obj.macro_mask) {
            let asc_path = path.join(root_dir, "histmap/1.data_raw/metadata_HYDE/general_files/sub_iso_cr.asc");
            let is_rus_iso = new Uint8Array(n_pixels);
            let m_png_abs = path.resolve(root_dir, manifest_obj.macro_mask.mask_path || "");

            if (fs.existsSync(asc_path)) {
              let asc_buf = fs.readFileSync(asc_path);
              let buf_len = asc_buf.length;
              let idx = 0;
              let pos = 0;
              let tok_count = 0;

              while (pos < buf_len && idx < n_pixels) {
                while (pos < buf_len && asc_buf[pos] <= 32) pos++;
                if (pos >= buf_len) break;
                if (tok_count < 12) {
                  while (pos < buf_len && asc_buf[pos] > 32) pos++;
                  tok_count++;
                  continue;
                }
                let neg = (asc_buf[pos] === 45);
                if (neg) pos++;
                let int_val = 0;
                while (pos < buf_len && asc_buf[pos] >= 48 && asc_buf[pos] <= 57) {
                  int_val = int_val*10 + (asc_buf[pos] - 48);
                  pos++;
                }
                if (pos < buf_len && asc_buf[pos] === 46) {
                  pos++;
                  if (pos < buf_len && asc_buf[pos] >= 53 && asc_buf[pos] <= 57) int_val++;
                }
                while (pos < buf_len && asc_buf[pos] > 32) pos++;
                let v = neg ? -int_val : int_val;
                if (v > 0) {
                  let iso_num = Math.floor(v/1000);
                  if (iso_num === 643 || iso_num === 999) is_rus_iso[idx] = 1;
                }
                idx++;
              }
              asc_buf = null;
            }
            if (fs.existsSync(m_png_abs)) {
              let mm_png = png_cls.sync.read(fs.readFileSync(m_png_abs));
              for (let idx = 0; idx < n_pixels; idx++) {
                let p4 = idx*4;
                if (mm_png.data[p4 + 3] === 0) {
                  if (Math.floor(idx/width) <= 130 && proj_domain[idx] === 1) proj_domain[idx] = 0;
                } else if (proj_domain[idx] === 0 && is_rus_iso[idx]) {
                  proj_domain[idx] = 1;
                }
              }
              mm_png = null;
            }
          }

          if (!loaded_owner_z_cache) {
            let exclude_post = ov_claim_post_exclude.get(desc.key) || null;
            let has_domain = false;
            for (let idx = 0; idx < n_pixels; idx++) {
              if (proj_domain[idx] > 0) {
                if (owner_z_grid_pre1ad[idx] === 0) {
                  owner_z_grid_pre1ad[idx] = proj_z;
                  has_domain = true;
                }
                if (owner_z_grid[idx] === 0 && (!exclude_post || exclude_post[idx] === 0)) {
                  owner_z_grid[idx] = proj_z;
                  has_domain = true;
                }
              }
            }
            if (!has_domain) continue;
          }
          if (only_set && !only_set.has(desc.key)) continue;

          let polaris_spec_mask = is_polaris ? new Int16Array(n_pixels).fill(-1) : null;
          let polaris_spec_zone = is_polaris ? new Int16Array(n_pixels).fill(-1) : null;
          let loadMaskGroup = function (arg0_list, arg1_polaris_spec) {
            let list = Array.isArray(arg0_list) ? arg0_list : [];
            let out = [];

            for (let x = 0; x < list.length; x++) {
              let meta = list[x];
              let cfg_abs = path.resolve(root_dir, meta.json5_path || "");
              let png_abs = path.resolve(root_dir, meta.mask_path || "");

              if (!fs.existsSync(cfg_abs) || !fs.existsSync(png_abs)) continue;
              let col_map = new Map();
              let dom_code = (meta.domain_group === "belarus_ukraine") ? 2 : 1;
              let e_idx = out.length;
              let m_json = json5_lib.parse(fs.readFileSync(cfg_abs, "utf8"));
              let m_png = png_cls.sync.read(fs.readFileSync(png_abs));
              let r_keys = Object.keys(m_json.regions || {});
              let zones = [];

              for (let y = 0; y < r_keys.length; y++) {
                let zc = m_json.regions[r_keys[y]];
                let col = zc.colour || zc.color;
                if (Array.isArray(col) && col.length >= 3) {
                  let rgb_int = ((col[0] & 255) << 16) | ((col[1] & 255) << 8) | (col[2] & 255);
                  col_map.set(rgb_int, zones.length);
                  zones.push({ domain: zc.domain || null, key: r_keys[y], pixels: [] });
                }
              }

              for (let idx = 0; idx < n_pixels; idx++) {
                if (proj_domain[idx] === 0 || (owner_z_grid[idx] !== proj_z && owner_z_grid_pre1ad[idx] !== proj_z)) continue;
                if (arg1_polaris_spec && (proj_domain[idx] !== dom_code || polaris_spec_mask[idx] >= 0)) continue;
                let p4 = idx*4;
                if (m_png.data[p4 + 3] === 0) continue;
                let r = m_png.data[p4], g = m_png.data[p4 + 1], b = m_png.data[p4 + 2];
                if ((r | g | b) === 0) continue;
                let z_idx = col_map.get((r << 16) | (g << 8) | b);

                if (z_idx !== undefined) {
                  zones[z_idx].pixels.push(idx);
                  if (arg1_polaris_spec) {
                    polaris_spec_mask[idx] = e_idx;
                    polaris_spec_zone[idx] = z_idx;
                  }
                }
              }
              m_png = null;
              out.push({
                domain: meta.domain || m_json.domain || null,
                id: meta.id || path.basename(cfg_abs, path.extname(cfg_abs)),
                orig_idx: x,
                priority: (meta.priority !== undefined) ? Number(meta.priority) : 0,
                zones: zones
              });
            }
            if (!arg1_polaris_spec) {
              out.sort(function (arg0_a, arg1_b) {
                if (arg0_a.priority !== arg1_b.priority) return arg0_a.priority - arg1_b.priority;
                return arg0_a.orig_idx - arg1_b.orig_idx;
              });
            }
            return out;
          };

          let macro_list = manifest_obj.macro_mask ? loadMaskGroup([manifest_obj.macro_mask], false) : [];
          let nat_list = loadMaskGroup(manifest_obj.national_epoch_masks, false);
          let spec_list = loadMaskGroup(manifest_obj.specialist_masks, is_polaris);

          if (is_polaris && spec_list.length > 0) {
            let bfs_dist = new Uint8Array(n_pixels).fill(255);
            let bfs_q = [];
            let s_head = 0;

            for (let idx = 0; idx < n_pixels; idx++) {
              if (proj_domain[idx] > 0 && owner_z_grid[idx] === proj_z && polaris_spec_mask[idx] >= 0) {
                let lon = -180 + (((idx % width) + 0.5)/width)*360;

                if (proj_domain[idx] === 2 || lon < 42.5) {
                  bfs_dist[idx] = 0;
                  bfs_q.push(idx);
                }
              }
            }
            while (s_head < bfs_q.length) {
              let curr_idx = bfs_q[s_head++];
              let d = bfs_dist[curr_idx];

              if (d >= 120) continue;
              let c = curr_idx % width;
              let dom = proj_domain[curr_idx];
              let nbrs = [
                (Math.floor(curr_idx/width) > 0) ? curr_idx - width : -1,
                (Math.floor(curr_idx/width) + 1 < height) ? curr_idx + width : -1,
                (c > 0) ? curr_idx - 1 : -1,
                (c + 1 < width) ? curr_idx + 1 : -1
              ];
              let sm = polaris_spec_mask[curr_idx];
              let sz = polaris_spec_zone[curr_idx];

              for (let x = 0; x < 4; x++) {
                let n_idx = nbrs[x];

                if (n_idx >= 0 && proj_domain[n_idx] === dom && owner_z_grid[n_idx] === proj_z && polaris_spec_mask[n_idx] < 0) {
                  let n_lon = -180 + (((n_idx % width) + 0.5)/width)*360;

                  if (dom === 2 || n_lon < 42.0) {
                    polaris_spec_mask[n_idx] = sm;
                    polaris_spec_zone[n_idx] = sz;
                    bfs_dist[n_idx] = d + 1;
                    spec_list[sm].zones[sz].pixels.push(n_idx);
                    bfs_q.push(n_idx);
                  }
                }
              }
            }
          }

          let compactGroup = function (arg0_entries) {
            for (let x = 0; x < arg0_entries.length; x++) {
              let zones = arg0_entries[x].zones;

              for (let y = 0; y < zones.length; y++) {
                let z_px = zones[y].pixels;
                let has_regime_split = false;

                for (let k = 0; k < z_px.length; k++) {
                  let px = z_px[k];
                  if (owner_z_grid[px] !== owner_z_grid_pre1ad[px]) {
                    has_regime_split = true;
                    break;
                  }
                }
                if (has_regime_split) {
                  let post_list = [];
                  let pre_list = [];
                  for (let k = 0; k < z_px.length; k++) {
                    let px = z_px[k];
                    if (owner_z_grid[px] === proj_z) post_list.push(px);
                    if (owner_z_grid_pre1ad[px] === proj_z) pre_list.push(px);
                  }
                  zones[y].pixels_post1ad = Int32Array.from(post_list);
                  zones[y].pixels_pre1ad = Int32Array.from(pre_list);
                }
                zones[y].pixels = Int32Array.from(z_px);
              }
            }
            return arg0_entries;
          };

          cached_list.push({
            key: desc.key,
            macro_entry: compactGroup(macro_list)[0] || null,
            manifest_dir: (path.basename(path.dirname(manifest_abs)).toLowerCase() === "manifests") ?
              path.dirname(path.dirname(manifest_abs)) : path.dirname(manifest_abs),
            national_epoch_entries: compactGroup(nat_list),
            pipeline_mode: desc.pipeline_mode || "generic_viscount_mosaic",
            root_dir: root_dir,
            specialist_entries: compactGroup(spec_list),
            z_priority: proj_z
          });
        }
        cached_list.owner_z_grid = owner_z_grid;
        cached_list.owner_z_grid_pre1ad = owner_z_grid_pre1ad;
        if (!options.viscount_config_dir && !options.project_root && !only_set)
          global._cached_stadester_viscount_owner_z_grid = owner_z_grid;
      }

      global._cached_stadester_viscount_masks_by_key.set(mask_cache_key, cached_list);
      global._cached_stadester_viscount_masks = cached_list;
      global._cached_stadester_areal_mask_sig = mask_cache_key;
      projects = cached_list;
    } else {
      global._cached_stadester_viscount_masks = cached_hit;
      projects = cached_hit;
    }

    if (!projects || projects.length === 0) return pixel_to_geocode;

    let active_stamps = [];

    for (let i = 0; i < projects.length; i++) {
      let entries = [];
      let proj = projects[i];

      if (proj.pipeline_mode === "polaris_russia_delegate") {
        if (proj.macro_entry && year <= 1900) entries.push(proj.macro_entry);
        for (let x = 0; x < proj.specialist_entries.length; x++) {
          let sp = proj.specialist_entries[x];

          if (!sp.domain || (year >= sp.domain[0] && year <= sp.domain[1])) entries.push(sp);
        }
        if (year >= 1400) {
          let active_ne = null;

          for (let x = 0; x < proj.national_epoch_entries.length; x++) {
            let ne = proj.national_epoch_entries[x];

            if (!ne.domain || (year >= ne.domain[0] && year <= ne.domain[1])) active_ne = ne;
          }
          if (active_ne) entries.push(active_ne);
        }
      } else {
        let groups = [
          proj.macro_entry ? [proj.macro_entry] : [],
          proj.specialist_entries || [],
          proj.national_epoch_entries || []
        ];

        for (let g = 0; g < groups.length; g++) {
          for (let x = 0; x < groups[g].length; x++) {
            let entry = groups[g][x];

            if (!entry.domain || (year >= entry.domain[0] && year <= entry.domain[1]))
              entries.push(entry);
          }
        }
      }

      for (let x = 0; x < entries.length; x++) {
        let entry = entries[x];

        for (let y = 0; y < entry.zones.length; y++) {
          let zone = entry.zones[y];
          let z_px = (year <= 0 && zone.pixels_pre1ad) ? zone.pixels_pre1ad : ((year > 0 && zone.pixels_post1ad) ? zone.pixels_post1ad : zone.pixels);

          if (!z_px || z_px.length === 0) continue;
          if (zone.domain && (year < zone.domain[0] || year > zone.domain[1])) continue;
          active_stamps.push({
            label: `V:${proj.key}:${entry.id}:${zone.key}`,
            pixels: z_px
          });
        }
      }
      if (global.ViscountSubadminScaler) {
        let active_owner_z_grid = (year <= 0 && projects.owner_z_grid_pre1ad) ?
          projects.owner_z_grid_pre1ad :
          (projects.owner_z_grid || global._cached_stadester_viscount_owner_z_grid);
        let sub_res = global.ViscountSubadminScaler.D_collectStampsForProjectYear(
          proj,
          year,
          root_dir,
          active_owner_z_grid
        );
        for (let s = 0; s < sub_res.stamps.length; s++)
          active_stamps.push(sub_res.stamps[s]);
      }
    }

    if (active_stamps.length === 0) return pixel_to_geocode;

    is_viscount_px = new Uint8Array(n_pixels);
    mask_map = pixel_to_geocode.slice();

    for (let i = 0; i < active_stamps.length; i++) {
      let lbl = active_stamps[i].label;
      let px_arr = active_stamps[i].pixels;

      for (let x = 0; x < px_arr.length; x++) {
        let idx = px_arr[x];

        mask_map[idx] = lbl;
        is_viscount_px[idx] = 1;
        stamped_any = true;
      }
    }

    if (stamped_any) {
      let active_owner_z_grid = (year <= 0 && projects.owner_z_grid_pre1ad) ?
        projects.owner_z_grid_pre1ad :
        (projects.owner_z_grid || global._cached_stadester_viscount_owner_z_grid);
      let is_bulk_uncov_visc = new Uint8Array(n_pixels);

      if (active_owner_z_grid) {
        let core_uncov_visc = [];
        let uncov_visc_list = [];

        for (let idx = 0; idx < n_pixels; idx++) {
          if (active_owner_z_grid[idx] > 0 && is_viscount_px[idx] === 0)
            uncov_visc_list.push(idx);
        }
        for (let k = 0; k < uncov_visc_list.length; k++) {
          let idx = uncov_visc_list[k];
          let r = Math.floor(idx/width);

          if (r < 2 || r >= height - 2) continue;
          let all_uncov = true;
          let c = idx % width;
          let oz = active_owner_z_grid[idx];

          for (let dy = -2; dy <= 2 && all_uncov; dy++) {
            let row_off = (r + dy)*width;

            for (let dx = -2; dx <= 2; dx++) {
              let n_idx = row_off + ((c + dx + width) % width);

              if (active_owner_z_grid[n_idx] !== oz || is_viscount_px[n_idx] !== 0) {
                all_uncov = false;
                break;
              }
            }
          }
          if (all_uncov) core_uncov_visc.push(idx);
        }
        for (let k = 0; k < core_uncov_visc.length; k++) {
          let idx = core_uncov_visc[k];
          let c = idx % width;
          let oz = active_owner_z_grid[idx];
          let r = Math.floor(idx/width);

          for (let dy = -3; dy <= 3; dy++) {
            let nr = r + dy;

            if (nr < 0 || nr >= height) continue;
            let row_off = nr*width;

            for (let dx = -3; dx <= 3; dx++) {
              let n_idx = row_off + ((c + dx + width) % width);

              if (active_owner_z_grid[n_idx] === oz && is_viscount_px[n_idx] === 0)
                is_bulk_uncov_visc[n_idx] = 1;
            }
          }
        }
      }

      best_dist_sq = new Uint8Array(n_pixels).fill(255);

      for (let i = 0; i < height; i++) {
        let row_offset = i*width;

        for (let x = 0; x < width; x++) {
          let idx = row_offset + x;

          if (is_viscount_px[idx] === 0) continue;
          let left_v = is_viscount_px[row_offset + ((x + width - 1) % width)];
          let right_v = is_viscount_px[row_offset + ((x + 1) % width)];
          let up_v = (i > 0) ? is_viscount_px[idx - width] : 1;
          let down_v = (i < height - 1) ? is_viscount_px[idx + width] : 1;

          if (left_v && right_v && up_v && down_v) continue;
          let lbl = mask_map[idx];
          let src_oz = active_owner_z_grid ? active_owner_z_grid[idx] : 0;

          for (let y = -2; y <= 2; y++) {
            let ny = i + y;

            if (ny < 0 || ny >= height) continue;
            let n_row = ny*width;

            for (let z = -2; z <= 2; z++) {
              if (y === 0 && z === 0) continue;
              let nx = (x + z + width) % width;
              let n_idx = n_row + nx;
              let allow_land_fringe = (
                active_owner_z_grid &&
                src_oz > 0 &&
                active_owner_z_grid[n_idx] === src_oz &&
                is_bulk_uncov_visc[n_idx] === 0
              );

              if (is_viscount_px[n_idx] === 0 && ((!raw_land_mask || raw_land_mask[n_idx] === 0) || allow_land_fringe)) {
                let dist_sq = y*y + z*z;

                if (dist_sq < best_dist_sq[n_idx]) {
                  best_dist_sq[n_idx] = dist_sq;
                  mask_map[n_idx] = lbl;
                }
              }
            }
          }
        }
      }
    }

    if (!options.viscount_config_dir && !options.project_root) {
      global._cached_stadester_areal_mask_year = year;
      global._cached_stadester_areal_mask_map = mask_map;
      global._cached_stadester_compact_mask = null;
    }

    //Return statement
    return mask_map;
  };


  /**
   * Returns a compact Int32Array mask ID grid (`-1` for unmasked) for a given year,
   * cached by active Viscount epoch-stamp signature (0 ms on repeated years in the same epoch)
   * and computed directly in integer space using native C++ coastal fringe expansion.
   * @alias population_Stadester_rasters.getCompactArealMaskMapping
   *
   * @param {number} arg0_year
   * @param {Object} [arg1_options]
   *
   * @returns {{id_grid: Int32Array, labels: Array<string>, num_masks: number}|null}
   */
  population_Stadester_rasters.getCompactArealMaskMapping = function (arg0_year, arg1_options) {
    //Convert from parameters
    let year = parseInt(arg0_year);
    let options = (arg1_options) ? arg1_options : {};

    //Guard clause: custom string map override
    if (options.pixel_to_geocode) {
      let pixel_to_mask = options.pixel_to_geocode;
      let id_grid = new Int32Array(pixel_to_mask.length);
      let label_to_id = new Map();
      let labels = [];

      for (let i = 0; i < pixel_to_mask.length; i++) {
        let lbl = pixel_to_mask[i];
        if (!lbl) { id_grid[i] = -1; continue; }
        let mid = label_to_id.get(lbl);
        if (mid === undefined) {
          mid = labels.length;
          label_to_id.set(lbl, mid);
          labels.push(lbl);
        }
        id_grid[i] = mid;
      }

      //Return statement
      return { id_grid: id_grid, labels: labels, num_masks: Math.max(1, labels.length), year: year };
    }

    let only_set = (Array.isArray(options.only_projects) && options.only_projects.length > 0) ?
      new Set(options.only_projects.map((arg0_k) => String(arg0_k || "").toUpperCase())) : null;
    let only_sig = only_set ? Array.from(only_set).sort().join(",") : "ALL";
    let mask_cache_key = `${options.viscount_config_dir || ""}::${options.project_root || ""}::${only_sig}`;
    let use_global_cache = (!options.viscount_config_dir && !options.project_root && !only_set);
    if (global._cached_stadester_compact_mask && global._cached_stadester_compact_mask.year === year && global._cached_stadester_compact_mask.cache_key === mask_cache_key)
      return global._cached_stadester_compact_mask;

    //Ensure Viscount projects & base ISO3 geocode mapping are initialised once
    let pixel_to_geocode = population_Stadester_rasters.getPixelToGeocodeMapping();
    if (!pixel_to_geocode) return null;

    if (!global._cached_stadester_base_compact_geo) {
      let base_ids = new Int32Array(pixel_to_geocode.length);
      let base_map = new Map();
      let base_labels = [];

      for (let i = 0; i < pixel_to_geocode.length; i++) {
        let lbl = pixel_to_geocode[i];
        if (!lbl) { base_ids[i] = -1; continue; }
        let mid = base_map.get(lbl);
        if (mid === undefined) {
          mid = base_labels.length;
          base_map.set(lbl, mid);
          base_labels.push(lbl);
        }
        base_ids[i] = mid;
      }
      global._cached_stadester_base_compact_geo = {
        id_grid: base_ids,
        label_to_id: base_map,
        labels: base_labels
      };
    }

    let cached_mask_list = global._cached_stadester_viscount_masks_by_key ? global._cached_stadester_viscount_masks_by_key.get(mask_cache_key) : null;
    if (!cached_mask_list) {
      //Warm project mask descriptors once via existing loader, then release the redundant 9,33M string map to save V8 heap
      population_Stadester_rasters.getPixelToArealMaskMapping(year, options);
      cached_mask_list = global._cached_stadester_viscount_masks_by_key ? global._cached_stadester_viscount_masks_by_key.get(mask_cache_key) : null;
      if (use_global_cache) {
        global._cached_stadester_areal_mask_map = null;
        global._cached_stadester_areal_mask_year = null;
      }
    }

    let base_geo = global._cached_stadester_base_compact_geo;
    let projects = cached_mask_list || global._cached_stadester_viscount_masks;
    if (!projects || projects.length === 0 || year >= 1975) {
      let base_parent = new Int32Array(Math.max(1, base_geo.labels.length)).fill(-1);
      let base_res = {
        id_grid: base_geo.id_grid,
        labels: base_geo.labels,
        num_masks: Math.max(1, base_geo.labels.length),
        parent_id: base_parent,
        year: year
      };
      if (use_global_cache) global._cached_stadester_compact_mask = base_res;
      return base_res;
    }

    //Collect active Viscount stamps & build canonical epoch signature
    let active_stamps = [];
    let is_pre1ad_regime = (year <= 0);
    let root_dir = options.project_root || process.cwd();
    let sig_parts = [is_pre1ad_regime ? "REGIME:PRE1AD" : "REGIME:POST1AD"];

    for (let i = 0; i < projects.length; i++) {
      let entries = [];
      let proj = projects[i];

      if (proj.pipeline_mode === "polaris_russia_delegate") {
        if (proj.macro_entry && year <= 1900) entries.push(proj.macro_entry);
        for (let x = 0; x < proj.specialist_entries.length; x++) {
          let sp = proj.specialist_entries[x];
          if (!sp.domain || (year >= sp.domain[0] && year <= sp.domain[1])) entries.push(sp);
        }
        if (year >= 1400) {
          let active_ne = null;

          for (let x = 0; x < proj.national_epoch_entries.length; x++) {
            let ne = proj.national_epoch_entries[x];
            if (!ne.domain || (year >= ne.domain[0] && year <= ne.domain[1])) active_ne = ne;
          }
          if (active_ne) entries.push(active_ne);
        }
      } else {
        let groups = [
          proj.macro_entry ? [proj.macro_entry] : [],
          proj.specialist_entries || [],
          proj.national_epoch_entries || []
        ];
        for (let g = 0; g < groups.length; g++) {
          for (let x = 0; x < groups[g].length; x++) {
            let entry = groups[g][x];
            if (!entry.domain || (year >= entry.domain[0] && year <= entry.domain[1]))
              entries.push(entry);
          }
        }
      }

      for (let x = 0; x < entries.length; x++) {
        let entry = entries[x];
        let entry_rank = (entry === proj.macro_entry) ? 0 :
          ((proj.specialist_entries && proj.specialist_entries.includes(entry)) ? 1 : 2);
        for (let y = 0; y < entry.zones.length; y++) {
          let zone = entry.zones[y];
          let z_px = (is_pre1ad_regime && zone.pixels_pre1ad) ? zone.pixels_pre1ad : ((!is_pre1ad_regime && zone.pixels_post1ad) ? zone.pixels_post1ad : zone.pixels);
          if (!z_px || z_px.length === 0) continue;
          if (zone.domain && (year < zone.domain[0] || year > zone.domain[1])) continue;
          let lbl = `V:${proj.key}:${entry.id}:${zone.key}`;
          active_stamps.push({ label: lbl, pixels: z_px, rank: entry_rank });
          sig_parts.push(lbl);
        }
      }
      if (global.ViscountSubadminScaler) {
        let active_owner_z_grid = (is_pre1ad_regime && projects.owner_z_grid_pre1ad) ?
          projects.owner_z_grid_pre1ad :
          (projects.owner_z_grid || global._cached_stadester_viscount_owner_z_grid);
        let sub_res = global.ViscountSubadminScaler.D_collectStampsForProjectYear(
          proj,
          year,
          root_dir,
          active_owner_z_grid
        );
        if (sub_res && sub_res.stamps) {
          for (let s = 0; s < sub_res.stamps.length; s++) {
            let st = sub_res.stamps[s];
            active_stamps.push({ label: st.label, pixels: st.pixels, rank: 2 + Number(st.adm_level || 1) });
          }
          if (sub_res.sig_tag) sig_parts.push(sub_res.sig_tag);
        }
      }
    }

    let epoch_sig = sig_parts.join("|");
    if (use_global_cache) {
      if (!global._cached_stadester_compact_by_sig)
        global._cached_stadester_compact_by_sig = new Map();
      let sig_hit = global._cached_stadester_compact_by_sig.get(epoch_sig);
      if (sig_hit) {
        let wrapped = {
          id_grid: sig_hit.id_grid,
          labels: sig_hit.labels,
          num_masks: sig_hit.num_masks,
          parent_id: sig_hit.parent_id,
          year: year
        };
        global._cached_stadester_compact_mask = wrapped;
        return wrapped;
      }
    }

    if (active_stamps.length === 0) {
      let base_parent = new Int32Array(Math.max(1, base_geo.labels.length)).fill(-1);
      let base_res = {
        id_grid: base_geo.id_grid,
        labels: base_geo.labels,
        num_masks: Math.max(1, base_geo.labels.length),
        parent_id: base_parent,
        year: year
      };
      if (use_global_cache) {
        global._cached_stadester_compact_by_sig.set(epoch_sig, base_res);
        global._cached_stadester_compact_mask = base_res;
      }
      return base_res;
    }

    let height = 2160;
    let width = 4320;
    let n_pixels = width*height;
    let id_grid = base_geo.id_grid.slice();
    let is_viscount_px = new Uint8Array(n_pixels);
    let label_to_id = new Map(base_geo.label_to_id);
    let labels = base_geo.labels.slice();
    let parent_votes = new Map();
    let raw_land_mask = global._cached_stadester_raw_land_mask || null;
    let stamp_rank = new Int8Array(base_geo.labels.length + active_stamps.length + 16).fill(-1);
    let stamped_any = false;

    for (let i = 0; i < active_stamps.length; i++) {
      let lbl = active_stamps[i].label;
      let px_arr = active_stamps[i].pixels;
      let cur_rank = (active_stamps[i].rank !== undefined) ? active_stamps[i].rank : 2;
      let mid = label_to_id.get(lbl);
      if (mid === undefined) {
        mid = labels.length;
        label_to_id.set(lbl, mid);
        labels.push(lbl);
      }
      if (mid >= stamp_rank.length) {
        let grown = new Int8Array(mid + 256).fill(-1);
        grown.set(stamp_rank);
        stamp_rank = grown;
      }
      stamp_rank[mid] = cur_rank;

      let votes = parent_votes.get(mid);
      if (!votes) {
        votes = new Map();
        parent_votes.set(mid, votes);
      }
      for (let x = 0; x < px_arr.length; x++) {
        let idx = px_arr[x];
        let prev_mid = id_grid[idx];
        if (prev_mid >= 0 && prev_mid !== mid && stamp_rank[prev_mid] < cur_rank)
          votes.set(prev_mid, (votes.get(prev_mid) || 0) + 1);
        id_grid[idx] = mid;
        is_viscount_px[idx] = 1;
        stamped_any = true;
      }
    }

    let parent_id = new Int32Array(Math.max(1, labels.length)).fill(-1);
    parent_votes.forEach(function (arg0_votes, arg1_mid) {
      let best_cnt = 0;
      let best_p = -1;
      arg0_votes.forEach(function (arg0_cnt, arg1_pid) {
        if (arg0_cnt > best_cnt) {
          best_cnt = arg0_cnt;
          best_p = arg1_pid;
        }
      });
      if (best_p >= 0 && best_p !== arg1_mid) parent_id[arg1_mid] = best_p;
    });

    if (stamped_any) {
      let used_native = (global.GeoPNG && GeoPNG.native && GeoPNG.native.isAvailable()) ?
        GeoPNG.native.expandMaskFringeI32(id_grid, is_viscount_px, raw_land_mask, width, height) : false;

      if (!used_native) {
        let best_dist_sq = new Uint8Array(n_pixels).fill(255);
        for (let i = 0; i < height; i++) {
          let row_offset = i*width;
          for (let x = 0; x < width; x++) {
            let idx = row_offset + x;
            if (is_viscount_px[idx] === 0) continue;
            let left_v = is_viscount_px[row_offset + ((x + width - 1) % width)];
            let right_v = is_viscount_px[row_offset + ((x + 1) % width)];
            let up_v = (i > 0) ? is_viscount_px[idx - width] : 1;
            let down_v = (i < height - 1) ? is_viscount_px[idx + width] : 1;
            if (left_v && right_v && up_v && down_v) continue;
            let mid = id_grid[idx];

            for (let y = -2; y <= 2; y++) {
              let ny = i + y;
              if (ny < 0 || ny >= height) continue;
              let n_row = ny*width;
              for (let z = -2; z <= 2; z++) {
                if (y === 0 && z === 0) continue;
                let nx = (x + z + width) % width;
                let n_idx = n_row + nx;
                if (is_viscount_px[n_idx] === 0 && (!raw_land_mask || raw_land_mask[n_idx] === 0)) {
                  let dist_sq = y*y + z*z;
                  if (dist_sq < best_dist_sq[n_idx]) {
                    best_dist_sq[n_idx] = dist_sq;
                    id_grid[n_idx] = mid;
                  }
                }
              }
            }
          }
        }
      }
    }

    let compact = {
      cache_key: mask_cache_key,
      id_grid: id_grid,
      labels: labels,
      num_masks: Math.max(1, labels.length),
      parent_id: parent_id,
      year: year
    };
    if (!global._cached_stadester_compact_by_sig) global._cached_stadester_compact_by_sig = new Map();
    if (global._cached_stadester_compact_by_sig.size >= 16) {
      let oldest = global._cached_stadester_compact_by_sig.keys().next().value;
      global._cached_stadester_compact_by_sig.delete(oldest);
    }
    global._cached_stadester_compact_by_sig.set(`${mask_cache_key}::${epoch_sig}`, compact);
    global._cached_stadester_compact_mask = compact;

    //Return statement
    return compact;
  };


  /**
   * Builds per-project, per-level bracketing unclaimed ordered layer stack (`ADM3 -> ADM2 -> ADM1 -> Legacy ->
   * National -> Specialist -> Macro -> ISO3`) for convex in-between partition reconciliation
   * (`year < 1975`; `null` for `>= 1975 AD`).
   * @alias population_Stadester_rasters.getBracketingLayeredArealMasks
   *
   * @param {number} arg0_year
   * @param {Object} [arg1_options]
   *
   * @returns {{ is_bracketed: boolean, layers: Array<Object>, w: number }|null}
   */
  population_Stadester_rasters.getBracketingLayeredArealMasks = function (arg0_year, arg1_options) {
    //Convert from parameters
    let options = (arg1_options) ? arg1_options : {};
    let year = parseInt(arg0_year);

    //Guard clauses
    if (!Number.isFinite(year) || year >= 1975) return null;

    let only_set = (Array.isArray(options.only_projects) && options.only_projects.length > 0) ?
      new Set(options.only_projects.map((arg0_k) => String(arg0_k || "").toUpperCase())) : null;
    let only_sig = only_set ? Array.from(only_set).sort().join(",") : "ALL";
    let mask_cache_key = `${options.viscount_config_dir || ""}::${options.project_root || ""}::${only_sig}`;

    if (!global._cached_stadester_bracket_layered_by_key)
      global._cached_stadester_bracket_layered_by_key = new Map();
    let bk_key = `${mask_cache_key}::${year}`;
    if (global._cached_stadester_bracket_layered_by_key.has(bk_key))
      return global._cached_stadester_bracket_layered_by_key.get(bk_key);

    //Ensure compact base geo & Viscount mask descriptors are initialised
    population_Stadester_rasters.getCompactArealMaskMapping(year, options);
    let base_geo = global._cached_stadester_base_compact_geo;
    let projects = (global._cached_stadester_viscount_masks_by_key && global._cached_stadester_viscount_masks_by_key.get(mask_cache_key)) || global._cached_stadester_viscount_masks;
    if (!base_geo) return null;

    let any_bracketed = false;
    let blocks_by_lvl = { 0: [], 1: [], 2: [], 3: [] };
    let is_pre1ad_regime = (year <= 0);
    let is_sov_split = (year >= 1950 && year < 1975);
    let mac_l = [];
    let nat_l = [];
    let root_dir = options.project_root || process.cwd();
    let spec_l = [];

    let splitByIsoIfModern = function (arg0_list) {
      if (!is_sov_split || !arg0_list || arg0_list.length === 0) return arg0_list || [];
      let out = [];
      let iso_ids = base_geo.id_grid;

      for (let i = 0; i < arg0_list.length; i++) {
        let item = arg0_list[i];
        let pxs = item.pixels;
        let by_iso = new Map();

        for (let k = 0; k < pxs.length; k++) {
          let px = pxs[k];
          let iso = iso_ids[px];
          let grp = by_iso.get(iso);
          if (!grp) { grp = []; by_iso.set(iso, grp); }
          grp.push(px);
        }
        if (by_iso.size === 1) {
          let only_iso = by_iso.keys().next().value;
          out.push({ label: `${item.label}@${only_iso}`, pixels: pxs });
        } else {
          by_iso.forEach(function (arg0_gpx, arg1_iso) {
            out.push({ label: `${item.label}@${arg1_iso}`, pixels: Int32Array.from(arg0_gpx) });
          });
        }
      }
      return out;
    };

    if (projects && projects.length > 0) {
      let active_owner_z_grid = (is_pre1ad_regime && projects.owner_z_grid_pre1ad) ?
        projects.owner_z_grid_pre1ad :
        (projects.owner_z_grid || global._cached_stadester_viscount_owner_z_grid);

      for (let i = 0; i < projects.length; i++) {
        let proj = projects[i];
        let entries = [];

        if (proj.pipeline_mode === "polaris_russia_delegate") {
          if (proj.macro_entry && year <= 1900) entries.push({ entry: proj.macro_entry, kind: 0 });
          for (let x = 0; x < proj.specialist_entries.length; x++) {
            let sp = proj.specialist_entries[x];
            if (!sp.domain || (year >= sp.domain[0] && year <= sp.domain[1])) entries.push({ entry: sp, kind: 1 });
          }
          if (year >= 1400) {
            let active_ne = null;
            for (let x = 0; x < proj.national_epoch_entries.length; x++) {
              let ne = proj.national_epoch_entries[x];
              if (!ne.domain || (year >= ne.domain[0] && year <= ne.domain[1])) active_ne = ne;
            }
            if (active_ne) entries.push({ entry: active_ne, kind: 2 });
          }
        } else {
          if (proj.macro_entry && (!proj.macro_entry.domain || (year >= proj.macro_entry.domain[0] && year <= proj.macro_entry.domain[1])))
            entries.push({ entry: proj.macro_entry, kind: 0 });
          for (let x = 0; x < (proj.specialist_entries || []).length; x++) {
            let sp = proj.specialist_entries[x];
            if (!sp.domain || (year >= sp.domain[0] && year <= sp.domain[1])) entries.push({ entry: sp, kind: 1 });
          }
          for (let x = 0; x < (proj.national_epoch_entries || []).length; x++) {
            let ne = proj.national_epoch_entries[x];
            if (!ne.domain || (year >= ne.domain[0] && year <= ne.domain[1])) entries.push({ entry: ne, kind: 2 });
          }
        }

        for (let x = 0; x < entries.length; x++) {
          let ent = entries[x].entry;
          let kind = entries[x].kind;
          let dst_arr = (kind === 2) ? nat_l : ((kind === 1) ? spec_l : mac_l);

          for (let y = 0; y < ent.zones.length; y++) {
            let zone = ent.zones[y];
            let z_px = (is_pre1ad_regime && zone.pixels_pre1ad) ? zone.pixels_pre1ad : ((!is_pre1ad_regime && zone.pixels_post1ad) ? zone.pixels_post1ad : zone.pixels);
            if (!z_px || z_px.length === 0) continue;
            if (zone.domain && (year < zone.domain[0] || year > zone.domain[1])) continue;
            dst_arr.push({ label: `V:${proj.key}:${ent.id}:${zone.key}`, pixels: z_px });
          }
        }

        if (global.ViscountSubadminScaler && typeof global.ViscountSubadminScaler.D_collectBracketingLevelMasksForProjectYear === "function") {
          let sub_br = global.ViscountSubadminScaler.D_collectBracketingLevelMasksForProjectYear(
            proj,
            year,
            root_dir,
            active_owner_z_grid
          );
          if (sub_br && sub_br.level_blocks) {
            let lvls = [3, 2, 1, 0];
            for (let li = 0; li < lvls.length; li++) {
              let lvl = lvls[li];
              let blk = sub_br.level_blocks[lvl];
              if (!blk) continue;
              let ma = splitByIsoIfModern(blk.masks_a);
              let mb = (blk.w > 0 && blk.w < 1) ? splitByIsoIfModern(blk.masks_b) : ma;
              if (ma.length === 0 && mb.length === 0) continue;
              let w_blk = (blk.w > 0 && blk.w < 1 && mb.length > 0) ? blk.w : 0;
              if (w_blk > 0) any_bracketed = true;
              blocks_by_lvl[lvl].push({
                masks_a: ma,
                masks_b: mb,
                project: proj.key,
                w: w_blk
              });
            }
          }
        }
      }
    }

    let layers = [];
    let sub_lvl_names = [
      { lvl: 3, name: "adm3" },
      { lvl: 2, name: "adm2" },
      { lvl: 1, name: "adm1" },
      { lvl: 0, name: "legacy" }
    ];
    for (let i = 0; i < sub_lvl_names.length; i++) {
      let item = sub_lvl_names[i];
      if (blocks_by_lvl[item.lvl].length > 0) {
        layers.push({
          blocks: blocks_by_lvl[item.lvl],
          is_block_bracketed: true,
          is_dense: false,
          name: item.name
        });
      }
    }
    let coarse_seq = [
      { list: splitByIsoIfModern(nat_l), name: "national" },
      { list: splitByIsoIfModern(spec_l), name: "specialist" },
      { list: splitByIsoIfModern(mac_l), name: "macro" }
    ];
    for (let i = 0; i < coarse_seq.length; i++) {
      if (coarse_seq[i].list.length > 0)
        layers.push({ is_dense: false, masks: coarse_seq[i].list, name: coarse_seq[i].name });
    }
    layers.push({
      id_grid: base_geo.id_grid,
      is_dense: true,
      name: "iso3",
      num_masks: Math.max(1, base_geo.labels.length)
    });

    let out = {
      is_bracketed: any_bracketed,
      layers: layers,
      w: any_bracketed ? 0.5 : 0
    };

    if (global._cached_stadester_bracket_layered_by_key.size >= 32) {
      let oldest = global._cached_stadester_bracket_layered_by_key.keys().next().value;
      global._cached_stadester_bracket_layered_by_key.delete(oldest);
    }
    global._cached_stadester_bracket_layered_by_key.set(bk_key, out);

    //Return statement
    return out;
  };


  /**
   * Builds unclaimed, strictly ordered per-level areal mask layers (`ADM3 -> ADM2 -> ADM1 -> Legacy -> National -> Specialist -> Macro -> ISO3`)
   * for linear sequential multiplicative Stadestér reconciliation (`year < 1975`; `null` for `>= 1975 AD`).
   * @alias population_Stadester_rasters.getLayeredArealMasks
   *
   * @param {number} arg0_year
   * @param {Object} [arg1_options]
   *
   * @returns {Array<Object>|null}
   */
  population_Stadester_rasters.getLayeredArealMasks = function (arg0_year, arg1_options) {
    //Convert from parameters
    let options = (arg1_options) ? arg1_options : {};
    let year = parseInt(arg0_year);

    //Guard clauses
    if (!Number.isFinite(year) || year >= 1975) return null;

    let only_set = (Array.isArray(options.only_projects) && options.only_projects.length > 0) ?
      new Set(options.only_projects.map((arg0_k) => String(arg0_k || "").toUpperCase())) : null;
    let only_sig = only_set ? Array.from(only_set).sort().join(",") : "ALL";
    let mask_cache_key = `${options.viscount_config_dir || ""}::${options.project_root || ""}::${only_sig}`;
    if (global._cached_stadester_layered_mask && global._cached_stadester_layered_mask.year === year && global._cached_stadester_layered_mask.cache_key === mask_cache_key)
      return global._cached_stadester_layered_mask.layers;

    //Ensure compact base geo & Viscount mask descriptors are initialised
    population_Stadester_rasters.getCompactArealMaskMapping(year, options);
    let base_geo = global._cached_stadester_base_compact_geo;
    let projects = (global._cached_stadester_viscount_masks_by_key && global._cached_stadester_viscount_masks_by_key.get(mask_cache_key)) || global._cached_stadester_viscount_masks;
    if (!base_geo) return null;

    let is_pre1ad_regime = (year <= 0);
    let is_sov_split = (year >= 1950 && year < 1975);
    let lvl3 = [];
    let lvl2 = [];
    let lvl1 = [];
    let lvl0 = [];
    let nat_l = [];
    let spec_l = [];
    let mac_l = [];
    let root_dir = options.project_root || process.cwd();
    let sig_parts = [is_pre1ad_regime ? "PRE" : (is_sov_split ? "SOV" : "POST")];

    if (projects && projects.length > 0) {
      let active_owner_z_grid = (is_pre1ad_regime && projects.owner_z_grid_pre1ad) ?
        projects.owner_z_grid_pre1ad :
        (projects.owner_z_grid || global._cached_stadester_viscount_owner_z_grid);

      for (let i = 0; i < projects.length; i++) {
        let proj = projects[i];
        let entries = [];

        if (proj.pipeline_mode === "polaris_russia_delegate") {
          if (proj.macro_entry && year <= 1900) entries.push({ entry: proj.macro_entry, kind: 0 });
          for (let x = 0; x < proj.specialist_entries.length; x++) {
            let sp = proj.specialist_entries[x];
            if (!sp.domain || (year >= sp.domain[0] && year <= sp.domain[1])) entries.push({ entry: sp, kind: 1 });
          }
          if (year >= 1400) {
            let active_ne = null;

            for (let x = 0; x < proj.national_epoch_entries.length; x++) {
              let ne = proj.national_epoch_entries[x];
              if (!ne.domain || (year >= ne.domain[0] && year <= ne.domain[1])) active_ne = ne;
            }
            if (active_ne) entries.push({ entry: active_ne, kind: 2 });
          }
        } else {
          if (proj.macro_entry && (!proj.macro_entry.domain || (year >= proj.macro_entry.domain[0] && year <= proj.macro_entry.domain[1])))
            entries.push({ entry: proj.macro_entry, kind: 0 });
          for (let x = 0; x < (proj.specialist_entries || []).length; x++) {
            let sp = proj.specialist_entries[x];
            if (!sp.domain || (year >= sp.domain[0] && year <= sp.domain[1])) entries.push({ entry: sp, kind: 1 });
          }
          for (let x = 0; x < (proj.national_epoch_entries || []).length; x++) {
            let ne = proj.national_epoch_entries[x];
            if (!ne.domain || (year >= ne.domain[0] && year <= ne.domain[1])) entries.push({ entry: ne, kind: 2 });
          }
        }

        for (let x = 0; x < entries.length; x++) {
          let ent = entries[x].entry;
          let kind = entries[x].kind;
          let dst_arr = (kind === 2) ? nat_l : ((kind === 1) ? spec_l : mac_l);

          for (let y = 0; y < ent.zones.length; y++) {
            let zone = ent.zones[y];
            let z_px = (is_pre1ad_regime && zone.pixels_pre1ad) ? zone.pixels_pre1ad : ((!is_pre1ad_regime && zone.pixels_post1ad) ? zone.pixels_post1ad : zone.pixels);
            if (!z_px || z_px.length === 0) continue;
            if (zone.domain && (year < zone.domain[0] || year > zone.domain[1])) continue;
            let lbl = `V:${proj.key}:${ent.id}:${zone.key}`;
            dst_arr.push({ label: lbl, pixels: z_px });
            sig_parts.push(lbl);
          }
        }

        if (global.ViscountSubadminScaler && typeof global.ViscountSubadminScaler.D_collectLevelMasksForProjectYear === "function") {
          let sub_res = global.ViscountSubadminScaler.D_collectLevelMasksForProjectYear(
            proj,
            year,
            root_dir,
            active_owner_z_grid
          );
          if (sub_res && sub_res.levels) {
            for (let k = 0; k < sub_res.levels[3].length; k++) lvl3.push(sub_res.levels[3][k]);
            for (let k = 0; k < sub_res.levels[2].length; k++) lvl2.push(sub_res.levels[2][k]);
            for (let k = 0; k < sub_res.levels[1].length; k++) lvl1.push(sub_res.levels[1][k]);
            for (let k = 0; k < sub_res.levels[0].length; k++) lvl0.push(sub_res.levels[0][k]);
          }
          if (sub_res && sub_res.sig_tag) sig_parts.push(sub_res.sig_tag);
        }
      }
    }

    let epoch_sig = `${mask_cache_key}::${sig_parts.join("|")}`;
    if (!global._cached_stadester_layered_by_sig)
      global._cached_stadester_layered_by_sig = new Map();
    let hit = global._cached_stadester_layered_by_sig.get(epoch_sig);
    if (hit) {
      global._cached_stadester_layered_mask = { cache_key: mask_cache_key, layers: hit, year: year };
      return hit;
    }

    let splitByIsoIfModern = function (arg0_list) {
      if (!is_sov_split || arg0_list.length === 0) return arg0_list;
      let out = [];
      let iso_ids = base_geo.id_grid;

      for (let i = 0; i < arg0_list.length; i++) {
        let item = arg0_list[i];
        let pxs = item.pixels;
        let by_iso = new Map();

        for (let k = 0; k < pxs.length; k++) {
          let px = pxs[k];
          let iso = iso_ids[px];
          let grp = by_iso.get(iso);
          if (!grp) { grp = []; by_iso.set(iso, grp); }
          grp.push(px);
        }
        if (by_iso.size === 1) {
          let only_iso = by_iso.keys().next().value;
          out.push({ label: `${item.label}@${only_iso}`, pixels: pxs });
        } else {
          by_iso.forEach(function (arg0_gpx, arg1_iso) {
            out.push({ label: `${item.label}@${arg1_iso}`, pixels: Int32Array.from(arg0_gpx) });
          });
        }
      }
      return out;
    };

    //Strictly ordered linear sequence: ADM3 -> ADM2 -> ADM1 -> Legacy -> National -> Specialist -> Macro -> ISO3 (no pixel claiming)
    let layers = [];
    let raw_seq = [
      { list: splitByIsoIfModern(lvl3), name: "adm3" },
      { list: splitByIsoIfModern(lvl2), name: "adm2" },
      { list: splitByIsoIfModern(lvl1), name: "adm1" },
      { list: splitByIsoIfModern(lvl0), name: "legacy" },
      { list: splitByIsoIfModern(nat_l), name: "national" },
      { list: splitByIsoIfModern(spec_l), name: "specialist" },
      { list: splitByIsoIfModern(mac_l), name: "macro" }
    ];
    for (let i = 0; i < raw_seq.length; i++) {
      if (raw_seq[i].list.length > 0)
        layers.push({ is_dense: false, masks: raw_seq[i].list, name: raw_seq[i].name });
    }
    layers.push({
      id_grid: base_geo.id_grid,
      is_dense: true,
      name: "iso3",
      num_masks: Math.max(1, base_geo.labels.length)
    });

    if (global._cached_stadester_layered_by_sig.size >= 16) {
      let oldest = global._cached_stadester_layered_by_sig.keys().next().value;
      global._cached_stadester_layered_by_sig.delete(oldest);
    }
    global._cached_stadester_layered_by_sig.set(epoch_sig, layers);
    global._cached_stadester_layered_mask = { cache_key: mask_cache_key, layers: layers, year: year };

    //Return statement
    return layers;
  };


  /**
   * Caches and returns a flat pixel index to ISO3 country code mapping.
   * @alias population_Stadester_rasters.getPixelToGeocodeMapping
   *
   * @returns {Array<string|null>}
   */
  population_Stadester_rasters.getPixelToGeocodeMapping = function () {
    //Declare local instance variables
    let best_dist_sq;
    let colourcodes;
    let geocode_img;
    let geocode_path;
    let land_map;
    let pixel_map;
    let raw_land_mask;
    let rgb_to_iso3;

    //Guard clauses
    if (global._cached_stadester_pixel_to_geocode)
      return global._cached_stadester_pixel_to_geocode;

    //Function body
    geocode_path = (typeof admin_modern !== "undefined" && admin_modern.input_geocodes_raster) ?
      admin_modern.input_geocodes_raster : `${h1}/admin_modern/geocodes.png`;

    if (!fs.existsSync(geocode_path)) return null;

    colourcodes = (typeof admin_modern !== "undefined" && admin_modern.getISO3ColourcodesObject) ?
      admin_modern.getISO3ColourcodesObject() : {};
    if (Object.keys(colourcodes).length === 0) {
      let csv_path = `${h1}/admin_modern/geocodes.csv`;
      if (fs.existsSync(csv_path)) {
        let csv_lines = fs.readFileSync(csv_path, "utf8").split(/\r?\n/);
        if (csv_lines.length > 1) {
          let hdr = csv_lines[0].split(";");
          let col_geo = hdr.indexOf("Geocode");
          let col_rgb = hdr.indexOf("Colour");
          if (col_geo >= 0 && col_rgb >= 0) {
            for (let i = 1; i < csv_lines.length; i++) {
              if (!csv_lines[i]) continue;
              let cols = csv_lines[i].split(";");
              let g_val = (cols[col_geo] || "").trim();
              let r_val = (cols[col_rgb] || "").trim();
              if (g_val && r_val) colourcodes[r_val] = [g_val];
            }
          }
          if (!colourcodes["235,237,102"]) colourcodes["235,237,102"] = ["BEL"];
        }
      }
    }
    geocode_img = GeoPNG.loadImage(geocode_path);
    pixel_map = new Array(4320*2160);
    rgb_to_iso3 = {};

    let rgb_int_to_iso3 = new Map();
    for (let colour in colourcodes) {
      let codes = colourcodes[colour];
      if (codes && codes.length > 0) {
        let parts = colour.split(",");
        if (parts.length >= 3) {
          let rgb_int = ((parseInt(parts[0], 10) & 255) << 16) | ((parseInt(parts[1], 10) & 255) << 8) | (parseInt(parts[2], 10) & 255);
          rgb_int_to_iso3.set(rgb_int, codes[0]);
        }
      }
    }

    for (let i = 0; i < 4320*2160; i++) {
      let b = i*4;
      let rgb_int = (geocode_img.data[b] << 16) | (geocode_img.data[b + 1] << 8) | geocode_img.data[b + 2];
      pixel_map[i] = rgb_int_to_iso3.get(rgb_int) || null;
    }

    //Assign 2-pixel coastal fringe so harbour/island cities map to nearest land ISO3 geocode
    best_dist_sq = new Uint8Array(4320*2160);
    land_map = pixel_map.slice();
    raw_land_mask = new Uint8Array(4320*2160);
    for (let i = 0; i < 4320*2160; i++)
      if (land_map[i]) raw_land_mask[i] = 1;
    best_dist_sq.fill(255);
    for (let i = 0; i < 2160; i++) {
      let row_offset = i*4320;
      for (let x = 0; x < 4320; x++) {
        let idx = row_offset + x;
        let iso = land_map[idx];
        if (!iso) continue;

        let left_iso = land_map[row_offset + ((x + 4319) % 4320)];
        let right_iso = land_map[row_offset + ((x + 1) % 4320)];
        let up_iso = (i > 0) ? land_map[idx - 4320] : iso;
        let down_iso = (i < 2159) ? land_map[idx + 4320] : iso;
        if (left_iso && right_iso && up_iso && down_iso) continue;

        for (let y = -2; y <= 2; y++) {
          let ny = i + y;
          if (ny < 0 || ny >= 2160) continue;
          let n_row = ny*4320;
          for (let z = -2; z <= 2; z++) {
            if (y === 0 && z === 0) continue;
            let nx = (x + z + 4320) % 4320;
            let n_idx = n_row + nx;
            if (!land_map[n_idx]) {
              let dist_sq = y*y + z*z;
              if (dist_sq < best_dist_sq[n_idx]) {
                best_dist_sq[n_idx] = dist_sq;
                pixel_map[n_idx] = iso;
              }
            }
          }
        }
      }
    }

    global._cached_stadester_pixel_to_geocode = pixel_map;
    global._cached_stadester_raw_land_mask = raw_land_mask;

    //Return statement
    return pixel_map;
  };

  population_Stadester_rasters.getPixelToISO2Mapping = population_Stadester_rasters.getPixelToGeocodeMapping;


  /**
   * Prepares density raster (population / land area) in float32.
   * @alias population_Stadester_rasters.prepareDensityRaster
   *
   * @param {number} arg0_year
   * @param {Object} [arg1_options]
   *
   * @returns {Promise<string>} output file path
   */
  population_Stadester_rasters.prepareDensityRaster = async function (arg0_year, arg1_options) {
    //Convert from parameters
    let year = parseInt(arg0_year);
    let options = (arg1_options) ? arg1_options : {};

    //Declare local instance variables
    let landarea_file = (global.landuse_Hollinger && typeof landuse_Hollinger.getLandAreaRasterPath === "function") ?
      landuse_Hollinger.getLandAreaRasterPath(year) :
      path.resolve(__dirname, `../../1.data_raw/landuse_Hollinger/landarea/3.rasters/land_area_${year}.png`);
    let landarea_raster = null;
    let output_file_path = path.join(options.intermediate_popd_folder || `${h2}/population_Stadester/stadester_density_rasters/`, `stadester_density_${year}.png`);
    let pop_file_path = path.join(options.input_popc_folder || `${h2}/population_Stadester/stadester_population_rasters/`, `stadester_population_${year}.png`);
    let pop_raster = null;

    //Native C++20 / OpenCL GPU direct BE-RGBA density calculation using epoch Hollinger signed float32 land area
    let h_helpers = global.ViscountHUResidualHelpers;
    let has_fast_accel = (year >= 1975 && options.use_gpu !== false && GeoPNG.gpu && ((GeoPNG.native && GeoPNG.native.isAvailable()) || GeoPNG.gpu.isAvailable()) && typeof GeoPNG.loadRawRGBAAsync === "function");
    if (has_fast_accel && fs.existsSync(pop_file_path) && fs.existsSync(landarea_file)) {
      if (!global._cached_landarea_raw_rgba || global._cached_landarea_raw_path !== landarea_file) {
        global._cached_landarea_raw_rgba = await GeoPNG.loadRawRGBAAsync(landarea_file);
        global._cached_landarea_raw_path = landarea_file;
      }
      let pop_raw = await GeoPNG.loadRawRGBAAsync(pop_file_path);
      let land_raw = global._cached_landarea_raw_rgba;
      if (pop_raw && pop_raw.data && land_raw && land_raw.data && pop_raw.data.byteLength === land_raw.data.byteLength) {
        let dens_rgba = await GeoPNG.gpu.binaryOpRGBA(pop_raw.data, land_raw.data, "div_threshold", {
          format_1: "float32",
          format_2: "float32",
          min_a: 0.01,
          min_b: 0
        });
        if (dens_rgba) {
          await GeoPNG.saveRawRGBAAsync({
            data: dens_rgba,
            file_path: output_file_path,
            height: pop_raw.height,
            width: pop_raw.width
          });
          console.log(`- Saved Stadestér Density raster for ${year} [Accel]: ${output_file_path}`);

          //Return statement
          return output_file_path;
        }
      }
    }

    //Function body (Hollinger palaeocoastline signed float32 land_area density computation)
    let h_la_grid = (global.landuse_Hollinger && typeof landuse_Hollinger.loadLandAreaGrid === "function") ?
      landuse_Hollinger.loadLandAreaGrid(year)?.data : null;
    if (!h_la_grid && h_helpers && typeof h_helpers.getHollingerLandAreaYears === "function") {
      let h_la_years = h_helpers.getHollingerLandAreaYears(path.resolve(__dirname, "../../.."));
      if (h_la_years && h_la_years.length > 0) {
        let h_cache = global._stadester_hollinger_la_cache || (global._stadester_hollinger_la_cache = new Map());
        if (h_cache.size > 6) h_cache.clear();
        h_la_grid = h_helpers.loadHollingerLandAreaGlobal(path.resolve(__dirname, "../../.."), year, h_cache);
      }
    }

    if (!h_la_grid && fs.existsSync(landarea_file)) {
      if (!global._cached_landarea_raster || global._cached_landarea_raster_path !== landarea_file) {
        global._cached_landarea_raster = await GeoPNG.loadNumberRasterImageAsync(landarea_file, { format: "float32" });
        global._cached_landarea_raster_path = landarea_file;
      }
      landarea_raster = global._cached_landarea_raster;
    }
    if (fs.existsSync(pop_file_path))
      pop_raster = await GeoPNG.loadNumberRasterImageAsync(pop_file_path, { format: "float32" });

    let dens_data = new Float32Array(4320*2160);
    let nominal_row_area = (year < 1975 && global.landuse_Hollinger && typeof landuse_Hollinger.getCellAreaByRowKm2 === "function") ?
      landuse_Hollinger.getCellAreaByRowKm2() : null;
    if (year < 1975 && !nominal_row_area) {
      nominal_row_area = new Float32Array(2160);
      let dy_km = (Math.PI/180)*(1/12)*6371.0088;
      for (let r = 0; r < 2160; r++) {
        let lat_rad = (90 - (r + 0.5)*(180/2160))*(Math.PI/180);
        nominal_row_area[r] = Math.max(1.0, dy_km*dy_km*Math.cos(lat_rad));
      }
    }
    for (let i = 0; i < dens_data.length; i++) {
      let raw_la = h_la_grid ? h_la_grid[i] : (landarea_raster ? landarea_raster.data[i] : 0);
      let is_glacier = (raw_la < 0);
      if (is_glacier) continue;
      let km2 = (raw_la > 0) ? raw_la : 0;
      let p = (pop_raster && pop_raster.data[i]) ? pop_raster.data[i] : 0;
      if (year < 1975 && km2 <= 0 && p >= 0.01) km2 = nominal_row_area[Math.floor(i/4320)];
      if (km2 <= 0 || p < 0.01) continue;
      let val = p/km2;
      if (isFinite(val)) dens_data[i] = val;
    }

    await GeoPNG.saveNumberRasterImageAsync({
      data: dens_data,
      file_path: output_file_path,
      format: "float32",
      height: 2160,
      return_data: false,
      width: 4320
    });

    console.log(`- Saved Stadestér Density raster for ${year}: ${output_file_path}`);

    //Return statement
    return output_file_path;
  };


  /**
   * Prepares Stadestér Density rasters in parallel using GeoPNG.processTimeseriesParallel.
   * @alias population_Stadester_rasters.prepareDensityRastersParallel
   *
   * @param {Array<number>} arg0_years
   * @param {Object} [arg1_options]
   *
   * @returns {Promise<Array<string>>}
   */
  population_Stadester_rasters.prepareDensityRastersParallel = async function (arg0_years, arg1_options) {
    //Convert from parameters
    let years = arg0_years;
    let options = (arg1_options) ? arg1_options : {};

    //Declare local instance variables
    let cfg_cap = (GeoPNG.compute_limits && GeoPNG.compute_limits.cpu && GeoPNG.compute_limits.cpu.max_workers) ?
      Number(GeoPNG.compute_limits.cpu.max_workers) : 4;
    let default_concurrency = (typeof require !== "undefined") ? Math.min(cfg_cap, require("os").cpus().length || 4) : 4;
    let input_popc = options.input_popc_folder || `${h2}/population_Stadester/stadester_population_rasters/`;
    let intermediate_popd = options.intermediate_popd_folder || `${h2}/population_Stadester/stadester_density_rasters/`;
    let landarea_file = (typeof metadata_HYDE !== "undefined" && metadata_HYDE.input_raster_land_area) ?
      metadata_HYDE.input_raster_land_area : `${h1}/landuse_Hollinger/landarea/3.rasters/land_area_2026.png`;
    let pipeline_conc = (GeoPNG.compute_limits && GeoPNG.compute_limits.cpu && GeoPNG.compute_limits.cpu.pipeline_concurrency) ?
      Number(GeoPNG.compute_limits.cpu.pipeline_concurrency) : 4;
    let use_accel_local = (options.use_gpu !== false && GeoPNG.gpu && ((GeoPNG.native && GeoPNG.native.isAvailable()) || GeoPNG.gpu.isAvailable()));

    //Function body
    if (!fs.existsSync(intermediate_popd)) fs.mkdirSync(intermediate_popd, { recursive: true });

    //Return statement
    return GeoPNG.processTimeseriesParallel({
      concurrency: use_accel_local ? Math.min(options.concurrency || pipeline_conc, pipeline_conc) : Math.min(options.concurrency || default_concurrency, cfg_cap),
      items: years,
      name: use_accel_local ? "Stadester Density Rasters [Accel]" : "Stadester Density Rasters",
      use_workers: use_accel_local ? false : options.use_workers,
      task_generator: use_accel_local ? null : ((year) => {
        let output_file_path = path.join(intermediate_popd, `stadester_density_${year}.png`);
        let pop_file_path = path.join(input_popc, `stadester_population_${year}.png`);
        let yr_la_file = (global.landuse_Hollinger && typeof landuse_Hollinger.getLandAreaRasterPath === "function") ?
          landuse_Hollinger.getLandAreaRasterPath(year) : landarea_file;
        if (!fs.existsSync(pop_file_path) || !fs.existsSync(yr_la_file)) return null;

        return {
          type: "raster_operation",
          format: "float32",
          format_1: "float32",
          format_2: "float32",
          input_path_1: pop_file_path,
          input_path_2: yr_la_file,
          min_a: 0.01,
          min_b: 0,
          op: "div_threshold",
          operation: "div_threshold",
          output_path: output_file_path
        };
      }),
      handler: async (year) => population_Stadester_rasters.prepareDensityRaster(year, options)
    });
  };


  /**
   * Builds or retrieves cached per-pixel habitable land area (km^2) for a given year
   * from epoch-dynamic Hollinger signed float32 rasters (> 0 = habitable land, <= 0 = water/glacier).
   * @alias population_Stadester_rasters.buildLandAreaGridForYear
   *
   * @param {number} arg0_year
   * @param {Object} [arg1_options]
   *
   * @returns {Float32Array}
   */
  population_Stadester_rasters.buildLandAreaGridForYear = function (arg0_year, arg1_options) {
    //Convert from parameters
    let year = parseInt(arg0_year);
    let options = (arg1_options) ? arg1_options : {};

    //Declare local instance variables
    let height = Number(options.height) || 2160;
    let width = Number(options.width) || 4320;
    let total_px = width*height;
    let h_helpers = global.ViscountHUResidualHelpers;
    let h_la_grid = (global.landuse_Hollinger && typeof landuse_Hollinger.loadLandAreaGrid === "function") ?
      landuse_Hollinger.loadLandAreaGrid(year)?.data : null;
    let out = new Float32Array(total_px);
    let root_dir = options.project_root || path.resolve(__dirname, "../../..");

    //Function body
    if (!h_la_grid && h_helpers && typeof h_helpers.getHollingerLandAreaYears === "function" && typeof h_helpers.loadHollingerLandAreaGlobal === "function") {
      let h_yrs = h_helpers.getHollingerLandAreaYears(root_dir);
      if (h_yrs && h_yrs.length > 0) {
        let h_cache = global._stadester_hollinger_la_cache || (global._stadester_hollinger_la_cache = new Map());
        if (h_cache.size > 6) h_cache.clear();
        h_la_grid = h_helpers.loadHollingerLandAreaGlobal(root_dir, year, h_cache);
      }
    }

    if (!global._cached_stadester_static_landarea || global._cached_stadester_static_landarea.length !== total_px) {
      let la_path = (global.landuse_Hollinger && typeof landuse_Hollinger.getLandAreaRasterPath === "function") ?
        landuse_Hollinger.getLandAreaRasterPath(2026) :
        path.join(root_dir, "histmap/1.data_raw/landuse_Hollinger/landarea/3.rasters/land_area_2026.png");
      let s_arr = new Float32Array(total_px);
      if (fs.existsSync(la_path)) {
        let la_img = GeoPNG.loadImage(la_path);
        let la_dv = new DataView(la_img.data.buffer, la_img.data.byteOffset, la_img.data.byteLength);
        for (let i = 0; i < total_px; i++) {
          let v = la_dv.getFloat32(i*4, false);
          if (Number.isFinite(v) && v > 0) s_arr[i] = v;
        }
      }
      global._cached_stadester_static_landarea = s_arr;
    }

    if (!global._cached_stadester_nominal_row_area || global._cached_stadester_nominal_row_area.length !== height) {
      let nom = (global.landuse_Hollinger && typeof landuse_Hollinger.getCellAreaByRowKm2 === "function") ?
        new Float32Array(landuse_Hollinger.getCellAreaByRowKm2({ height: height, width: width })) :
        new Float32Array(height);
      if (!global.landuse_Hollinger) {
        let dy_km = (Math.PI/180)*(180/height)*6371.0088;
        for (let r = 0; r < height; r++) {
          let lat_rad = (90 - (r + 0.5)*(180/height))*(Math.PI/180);
          nom[r] = Math.max(1.0, dy_km*dy_km*Math.cos(lat_rad));
        }
      }
      global._cached_stadester_nominal_row_area = nom;
    }

    let static_la = global._cached_stadester_static_landarea;
    for (let i = 0; i < total_px; i++) {
      let hv = h_la_grid ? h_la_grid[i] : 0;
      if (hv < 0) {
        out[i] = 0;
      } else {
        out[i] = (hv > 0) ? hv : static_la[i];
      }
    }

    //Return statement
    return out;
  };


  /**
   * Executes closed-form Additive-Then-Divide demographic reconciliation across a pixel set:
   * adds Stadestér (`u5_f32` plus non-overlapping `subu_f32`) onto Velkscala Substrata (`sub_f32`) per
   * independent mask `m`, then divides uniformly by `k_m = T_m / (T_m + U_m + V_m)` so countryside
   * speckling and `< 5,000` village double-counting are eliminated and `NA` pixels remain impossible.
   * @alias population_Stadester_rasters.applyAdditiveDivideToMasks
   *
   * @param {Object} arg0_params
   *
   * @returns {Uint8Array} Binary support indicator aligned to `indices` (or full grid when null)
   */
  population_Stadester_rasters.applyAdditiveDivideToMasks = function (arg0_params) {
    //Convert from parameters
    let params = (arg0_params) ? arg0_params : {};

    //Declare local instance variables
    let cfg = (global.population_Stadester_config && global.population_Stadester_config.reconciliation_kl_config) ?
      global.population_Stadester_config.reconciliation_kl_config : {};
    let had_support;
    let indices = params.indices || null;
    let is_post_1ad;
    let bracketed_layers = (params.bracketed_layers && params.bracketed_layers.is_bracketed) ?
      params.bracketed_layers : null;
    let mask_ids = params.mask_ids || null;
    let mask_layers = (Array.isArray(params.mask_layers) && params.mask_layers.length > 0) ? params.mask_layers : null;
    let na_thresh = Number.isFinite(cfg.na_threshold) ? Number(cfg.na_threshold) : 0.01;
    let n_items;
    let num_masks = Math.max(1, Math.floor(Number(params.num_masks) || 1));
    let parent_ids = params.parent_ids || null;
    let r_f32 = params.r_f32;
    let sub_f32 = params.sub_f32;
    let subu_f32 = params.subu_f32;
    let t_f32 = params.t_f32;
    let u5_f32 = params.u5_f32;
    let u_f32 = params.u_f32;
    let vis_floor = Number.isFinite(cfg.vis_floor) ? Number(cfg.vis_floor) : 0.015;
    let year = (params.year !== undefined && params.year !== null) ? Number(params.year) : NaN;

    n_items = indices ? indices.length : sub_f32.length;
    had_support = new Uint8Array(n_items);
    is_post_1ad = (!Number.isFinite(year) || year > 0);

    let computeEffectiveSub5k = function (arg0_s, arg1_su) {
      if (arg0_s <= 0 && arg1_su > 0) return arg1_su;
      return 0;
    };

    //Function body: linear sequential areal-mask addition-and-division (ADM3 -> ADM2 -> ADM1 -> Legacy -> National -> Specialist -> Macro -> ISO3, no pixel claiming)
    if (mask_layers || bracketed_layers) {
      let g_sub = 0;
      let g_u0 = 0;
      let g_v0 = 0;
      let in_scope = null;
      let init_r = new Float32Array(sub_f32.length);
      let init_u = new Float32Array(sub_f32.length);
      let seen_stamp = null;
      let stamp_id = 0;

      if (indices) {
        in_scope = new Uint8Array(sub_f32.length);
        for (let k = 0; k < n_items; k++) in_scope[indices[k]] = 1;
      }

      for (let k = 0; k < n_items; k++) {
        let i = indices ? indices[k] : k;
        let s = sub_f32[i];
        let su_eff = computeEffectiveSub5k(s, subu_f32[i]);
        let u = u5_f32[i];

        if (s <= 0 && su_eff <= 0 && u <= 0) continue;
        if (s >= na_thresh || u >= na_thresh || su_eff >= na_thresh) had_support[k] = 1;
        g_sub += s;
        g_u0 += u;
        g_v0 += su_eff;

        init_r[i] = s + su_eff;
        init_u[i] = u;
      }

      let fb_k = population_Stadester_rasters.computeAdditiveReconciliationScalar(g_sub, g_u0, g_v0, 1.0);
      let applyMaskListInPlace = function (arg0_mlist, arg1_r_out, arg2_u_out, arg3_t_out, arg4_cov) {
        for (let m_i = 0; m_i < arg0_mlist.length; m_i++) {
          let pxs = arg0_mlist[m_i].pixels;
          let c_m = 0;
          let t_m = 0;

          for (let x = 0; x < pxs.length; x++) {
            let px = pxs[x];
            if (in_scope && in_scope[px] === 0) continue;
            if (arg4_cov) arg4_cov[px] = 1;
            t_m += sub_f32[px];
            c_m += arg1_r_out[px] + arg2_u_out[px];
          }
          if (t_m <= 0) {
            for (let x = 0; x < pxs.length; x++) {
              let px = pxs[x];
              if (in_scope && in_scope[px] === 0) continue;
              arg1_r_out[px] = 0;
              arg2_u_out[px] = 0;
              if (arg3_t_out) arg3_t_out[px] = 0;
            }
          } else if (c_m > 0) {
            let km = t_m/c_m;
            for (let x = 0; x < pxs.length; x++) {
              let px = pxs[x];
              if (in_scope && in_scope[px] === 0) continue;
              arg1_r_out[px] *= km;
              arg2_u_out[px] *= km;
              if (arg3_t_out) arg3_t_out[px] = arg1_r_out[px] + arg2_u_out[px];
            }
          }
        }
      };

      let runSingleMaskPass = function (arg0_layers, arg1_r_out, arg2_u_out, arg3_t_out) {
        let covered_px = new Uint8Array(sub_f32.length);

        for (let k = 0; k < n_items; k++) {
          let i = indices ? indices[k] : k;
          arg1_r_out[i] = init_r[i];
          arg2_u_out[i] = init_u[i];
          arg3_t_out[i] = init_r[i] + init_u[i];
        }

        for (let l_i = 0; l_i < arg0_layers.length; l_i++) {
          let layer = arg0_layers[l_i];

          if (layer.is_dense && layer.id_grid) {
            let l_ids = layer.id_grid;
            let l_num = layer.num_masks;
            let m_comb = new Float64Array(l_num);
            let m_sub = new Float64Array(l_num);

            for (let k = 0; k < n_items; k++) {
              let i = indices ? indices[k] : k;
              let mid = l_ids[i];
              if (mid < 0 || mid >= l_num) continue;
              covered_px[i] = 1;
              m_sub[mid] += sub_f32[i];
              m_comb[mid] += arg1_r_out[i] + arg2_u_out[i];
            }
            for (let k = 0; k < n_items; k++) {
              let i = indices ? indices[k] : k;
              let mid = l_ids[i];
              if (mid < 0 || mid >= l_num) continue;
              if (m_sub[mid] <= 0) {
                arg1_r_out[i] = 0;
                arg2_u_out[i] = 0;
                arg3_t_out[i] = 0;
              } else if (m_comb[mid] > 0) {
                let km = m_sub[mid]/m_comb[mid];
                arg1_r_out[i] *= km;
                arg2_u_out[i] *= km;
                arg3_t_out[i] = arg1_r_out[i] + arg2_u_out[i];
              }
            }
          } else if (layer.is_block_bracketed && Array.isArray(layer.blocks)) {
            if (!seen_stamp) seen_stamp = new Int32Array(sub_f32.length);
            for (let b_i = 0; b_i < layer.blocks.length; b_i++) {
              let blk = layer.blocks[b_i];
              if (blk.w > 0 && blk.w < 1 && blk.masks_b && blk.masks_b.length > 0) {
                let w_b = blk.w;
                let omw_b = 1.0 - w_b;
                let u_px = [];
                stamp_id++;

                let collectUnique = function (arg0_ml) {
                  for (let mi = 0; mi < arg0_ml.length; mi++) {
                    let pxs = arg0_ml[mi].pixels;
                    for (let x = 0; x < pxs.length; x++) {
                      let px = pxs[x];
                      if (in_scope && in_scope[px] === 0) continue;
                      if (seen_stamp[px] !== stamp_id) {
                        seen_stamp[px] = stamp_id;
                        u_px.push(px);
                      }
                    }
                  }
                };
                collectUnique(blk.masks_a);
                collectUnique(blk.masks_b);

                let n_u = u_px.length;
                if (n_u === 0) continue;
                let r_saved = new Float32Array(n_u);
                let u_saved = new Float32Array(n_u);
                for (let k = 0; k < n_u; k++) {
                  let px = u_px[k];
                  r_saved[k] = arg1_r_out[px];
                  u_saved[k] = arg2_u_out[px];
                  covered_px[px] = 1;
                }

                applyMaskListInPlace(blk.masks_a, arg1_r_out, arg2_u_out, null, null);
                let r_a = new Float32Array(n_u);
                let u_a = new Float32Array(n_u);
                for (let k = 0; k < n_u; k++) {
                  let px = u_px[k];
                  r_a[k] = arg1_r_out[px];
                  u_a[k] = arg2_u_out[px];
                  arg1_r_out[px] = r_saved[k];
                  arg2_u_out[px] = u_saved[k];
                }

                applyMaskListInPlace(blk.masks_b, arg1_r_out, arg2_u_out, null, null);
                for (let k = 0; k < n_u; k++) {
                  let px = u_px[k];
                  arg1_r_out[px] = omw_b*r_a[k] + w_b*arg1_r_out[px];
                  arg2_u_out[px] = omw_b*u_a[k] + w_b*arg2_u_out[px];
                  arg3_t_out[px] = arg1_r_out[px] + arg2_u_out[px];
                }
              } else if (blk.masks_a && blk.masks_a.length > 0) {
                applyMaskListInPlace(blk.masks_a, arg1_r_out, arg2_u_out, arg3_t_out, covered_px);
              }
            }
          } else if (layer.masks) {
            applyMaskListInPlace(layer.masks, arg1_r_out, arg2_u_out, arg3_t_out, covered_px);
          }
        }

        for (let k = 0; k < n_items; k++) {
          let i = indices ? indices[k] : k;
          if (covered_px[i] === 0 && (arg1_r_out[i] > 0 || arg2_u_out[i] > 0)) {
            arg1_r_out[i] *= fb_k;
            arg2_u_out[i] *= fb_k;
            arg3_t_out[i] = arg1_r_out[i] + arg2_u_out[i];
          }
        }
      };

      if (bracketed_layers && Array.isArray(bracketed_layers.layers) && bracketed_layers.layers.length > 0) {
        runSingleMaskPass(bracketed_layers.layers, r_f32, u_f32, t_f32);
      } else if (bracketed_layers && bracketed_layers.layers_a && bracketed_layers.layers_b && bracketed_layers.w > 0 && bracketed_layers.w < 1) {
        let omw_b = 1.0 - bracketed_layers.w;
        let w_b = bracketed_layers.w;
        let r_b = new Float32Array(sub_f32.length);
        let t_b = new Float32Array(sub_f32.length);
        let u_b = new Float32Array(sub_f32.length);

        runSingleMaskPass(bracketed_layers.layers_a, r_f32, u_f32, t_f32);
        runSingleMaskPass(bracketed_layers.layers_b, r_b, u_b, t_b);
        for (let k = 0; k < n_items; k++) {
          let i = indices ? indices[k] : k;
          r_f32[i] = omw_b*r_f32[i] + w_b*r_b[i];
          u_f32[i] = omw_b*u_f32[i] + w_b*u_b[i];
          t_f32[i] = r_f32[i] + u_f32[i];
        }
      } else {
        runSingleMaskPass(mask_layers, r_f32, u_f32, t_f32);
      }

      for (let k = 0; k < n_items; k++) {
        let i = indices ? indices[k] : k;
        let r = r_f32[i];
        let uo = u_f32[i];
        if (r <= 0 && uo <= 0) {
          if (sub_f32[i] < na_thresh) had_support[k] = 0;
          r_f32[i] = 0;
          u_f32[i] = 0;
          t_f32[i] = 0;
          continue;
        }

        if (uo > 0 && uo < na_thresh) {
          r += uo;
          uo = 0;
        }
        if (had_support[k] === 1 && r < vis_floor) {
          if (uo >= 2.0*vis_floor) {
            let shift = Math.min(vis_floor - r, uo - vis_floor);
            r += shift;
            uo -= shift;
          } else {
            r = vis_floor;
          }
        }
        r_f32[i] = r;
        u_f32[i] = uo;
        t_f32[i] = r + uo;
      }

      //Return statement
      return had_support;
    }

    //Fallback single-tier path when mask_layers is absent
    let g_sub = 0;
    let g_u0 = 0;
    let g_v0 = 0;
    let m_sub = new Float64Array(num_masks);
    let m_u0 = new Float64Array(num_masks);
    let m_v0 = new Float64Array(num_masks);

    for (let k = 0; k < n_items; k++) {
      let i = indices ? indices[k] : k;
      let s = sub_f32[i];
      let su = subu_f32[i];
      let su_eff = computeEffectiveSub5k(s, su);
      let u = u5_f32[i];

      if (s <= 0 && su_eff <= 0 && u <= 0) continue;
      if (s >= na_thresh || u >= na_thresh || su_eff >= na_thresh) had_support[k] = 1;
      g_sub += s;
      g_u0 += u;
      g_v0 += su_eff;

      let mid = mask_ids ? mask_ids[i] : -1;

      if (mid >= 0 && mid < num_masks) {
        m_sub[mid] += s;
        m_u0[mid] += u;
        m_v0[mid] += su_eff;
      }
    }

    let fb_k = population_Stadester_rasters.computeAdditiveReconciliationScalar(g_sub, g_u0, g_v0, 1.0);
    let mask_k = new Float64Array(num_masks);

    for (let m = 0; m < num_masks; m++)
      mask_k[m] = population_Stadester_rasters.computeAdditiveReconciliationScalar(m_sub[m], m_u0[m], m_v0[m], fb_k);

    if (parent_ids && parent_ids.length >= num_masks) {
      let env_of = new Int32Array(num_masks);
      let promoted_parents = new Set();

      for (let m = 0; m < num_masks; m++) env_of[m] = m;
      for (let m = 0; m < num_masks; m++) {
        if (m_sub[m] > 0 && (m_u0[m] + m_v0[m]) > 0.85*m_sub[m]) {
          let pid = parent_ids[m];
          if (pid >= 0 && pid < num_masks && pid !== m) {
            promoted_parents.add(pid);
            env_of[m] = pid;
          }
        }
      }
      if (promoted_parents.size > 0) {
        //Merge every child of a promoted parent into the same shared envelope so mass conservation is exact
        for (let m = 0; m < num_masks; m++) {
          let pid = parent_ids[m];
          if (pid >= 0 && promoted_parents.has(pid)) env_of[m] = pid;
        }
        let e_sub = new Float64Array(num_masks);
        let e_u0 = new Float64Array(num_masks);
        let e_v0 = new Float64Array(num_masks);

        for (let m = 0; m < num_masks; m++) {
          let eid = env_of[m];
          e_sub[eid] += m_sub[m];
          e_u0[eid] += m_u0[m];
          e_v0[eid] += m_v0[m];
        }
        for (let m = 0; m < num_masks; m++) {
          let eid = env_of[m];
          if (eid !== m || promoted_parents.has(m)) {
            mask_k[m] = population_Stadester_rasters.computeAdditiveReconciliationScalar(
              e_sub[eid],
              e_u0[eid],
              e_v0[eid],
              fb_k
            );
          }
        }
      }
    }

    //Propagate coastal `log(mask_k)` harmonically onto unmasked antiquity palaeoshelf cells (`year <= 0 && mid < 0`)
    //so exposed Hollinger shelves never exhibit a step discontinuity against adjacent coastal masks (`fb_k` vs `mask_k[m]`)
    let unmasked_k_map = null;

    if (!is_post_1ad && mask_ids) {
      let height = 2160;
      let n_px = sub_f32.length;
      let width = 4320;
      let unmasked_cells = [];

      for (let k = 0; k < n_items; k++) {
        let i = indices ? indices[k] : k;

        if (mask_ids[i] < 0 && sub_f32[i] > 0) unmasked_cells.push(i);
      }
      if (unmasked_cells.length > 0 && n_px === width*height) {
        let dirs = [
          [-1, 0, 1.0], [1, 0, 1.0], [0, -1, 1.0], [0, 1, 1.0],
          [-1, -1, 0.5], [-1, 1, 0.5], [1, -1, 0.5], [1, 1, 0.5]
        ];
        let log_k = new Float32Array(n_px);
        let state = new Uint8Array(n_px); //1 = unmasked_unseeded, 2 = unmasked_seeded, 3 = coastal_dirichlet
        let queue = [];

        for (let k = 0; k < unmasked_cells.length; k++)
          state[unmasked_cells[k]] = 1;

        for (let k = 0; k < unmasked_cells.length; k++) {
          let i = unmasked_cells[k];
          let c = i % width;
          let r = Math.floor(i/width);
          let acc = 0;
          let wsum = 0;

          for (let d = 0; d < 8; d++) {
            let nr = r + dirs[d][0];

            if (nr < 0 || nr >= height) continue;
            let ni = nr*width + ((c + dirs[d][1] + width) % width);
            let nmid = mask_ids[ni];

            if (nmid >= 0 && nmid < num_masks && sub_f32[ni] > 0) {
              let lkv = Math.log(Math.max(1e-4, mask_k[nmid]));

              log_k[ni] = lkv;
              state[ni] = 3;
              acc += dirs[d][2]*lkv;
              wsum += dirs[d][2];
            }
          }
          if (wsum > 0) {
            log_k[i] = acc/wsum;
            state[i] = 2;
            queue.push(i);
          }
        }

        let head = 0;
        while (head < queue.length) {
          let cur = queue[head++];
          let c = cur % width;
          let r = Math.floor(cur/width);
          let cur_lk = log_k[cur];

          for (let d = 0; d < 8; d++) {
            let nr = r + dirs[d][0];

            if (nr < 0 || nr >= height) continue;
            let ni = nr*width + ((c + dirs[d][1] + width) % width);

            if (state[ni] === 1) {
              log_k[ni] = cur_lk;
              state[ni] = 2;
              queue.push(ni);
            }
          }
        }

        let seeded = [];
        for (let k = 0; k < unmasked_cells.length; k++) {
          let i = unmasked_cells[k];
          if (state[i] === 2) seeded.push(i);
        }
        for (let it = 0; it < 24 && seeded.length > 0; it++) {
          let fwd = (it % 2 === 0);
          let si = fwd ? 0 : (seeded.length - 1);
          let ei = fwd ? seeded.length : -1;
          let st = fwd ? 1 : -1;

          for (let k = si; k !== ei; k += st) {
            let i = seeded[k];
            let c = i % width;
            let r = Math.floor(i/width);
            let acc = 0;
            let wsum = 0;

            for (let d = 0; d < 8; d++) {
              let nr = r + dirs[d][0];

              if (nr < 0 || nr >= height) continue;
              let ni = nr*width + ((c + dirs[d][1] + width) % width);

              if (state[ni] >= 2) {
                acc += dirs[d][2]*log_k[ni];
                wsum += dirs[d][2];
              }
            }
            if (wsum > 0) log_k[i] = acc/wsum;
          }
        }

        if (seeded.length > 0) {
          unmasked_k_map = new Map();
          for (let k = 0; k < seeded.length; k++) {
            let i = seeded[k];
            unmasked_k_map.set(i, Math.exp(log_k[i]));
          }
        }
      }
    }

    for (let k = 0; k < n_items; k++) {
      let i = indices ? indices[k] : k;
      let s = sub_f32[i];
      let su = subu_f32[i];
      let su_eff = computeEffectiveSub5k(s, su);
      let u = u5_f32[i];

      if (s <= 0 && su_eff <= 0 && u <= 0) {
        r_f32[i] = 0;
        u_f32[i] = 0;
        t_f32[i] = 0;
        continue;
      }

      let mid = mask_ids ? mask_ids[i] : -1;
      let k_m = (mid >= 0 && mid < num_masks) ?
        mask_k[mid] : ((unmasked_k_map && unmasked_k_map.has(i)) ? unmasked_k_map.get(i) : fb_k);
      if (k_m <= 0 && sub_f32[i] < na_thresh) {
        had_support[k] = 0;
        r_f32[i] = 0;
        u_f32[i] = 0;
        t_f32[i] = 0;
        continue;
      }
      let bo = k_m*s;
      let uo = k_m*u;
      let vo = k_m*su_eff;
      let r = bo + vo;

      if (uo > 0 && uo < na_thresh) {
        r += uo;
        uo = 0;
      }
      if (had_support[k] === 1 && r < vis_floor) {
        if (uo >= 2.0*vis_floor) {
          let shift = Math.min(vis_floor - r, uo - vis_floor);

          r += shift;
          uo -= shift;
        } else {
          r = vis_floor;
        }
      }

      r_f32[i] = r;
      u_f32[i] = uo;
      t_f32[i] = r + uo;
    }

    //Return statement
    return had_support;
  };


  /**
   * Computes the closed-form Additive-Then-Divide mask scalar `k_M = T_M / (T_M + U_M + V_M)`.
   * @alias population_Stadester_rasters.computeAdditiveReconciliationScalar
   *
   * @param {number} arg0_target_t
   * @param {number} arg1_u0
   * @param {number} arg2_v0
   * @param {number} [arg3_fallback_scalar=1.0]
   *
   * @returns {number}
   */
  population_Stadester_rasters.computeAdditiveReconciliationScalar = function (
    arg0_target_t,
    arg1_u0,
    arg2_v0,
    arg3_fallback_scalar
  ) {
    //Convert from parameters
    let target_t = Math.max(0, Number(arg0_target_t) || 0);
    let u0 = Math.max(0, Number(arg1_u0) || 0);
    let v0 = Math.max(0, Number(arg2_v0) || 0);
    let fallback_scalar = Number.isFinite(Number(arg3_fallback_scalar)) ?
      Math.max(1e-6, Math.min(1.0, Number(arg3_fallback_scalar))) : 1.0;

    //Declare local instance variables
    let denom = target_t + u0 + v0;

    //Return statement
    if (target_t <= 0) return 0;
    if (denom > 0) return target_t/denom;
    return 1.0;
  };


  /**
   * Constructs physical rural priors (`lambda_i * S_rur_prior`) and box lower bounds preventing `NA`
   * values across all supported pixels under Dataview's `0,01` visibility threshold.
   * @alias population_Stadester_rasters.prepareMinimumKLPriorsAndFloors
   *
   * @param {Float32Array} arg0_sub_f32
   * @param {Float32Array} arg1_u5_f32
   * @param {Float32Array} arg2_subu_f32
   * @param {Float32Array|null} arg3_built_f32
   * @param {Float32Array|null} arg4_land_f32
   * @param {Array<number>|Int32Array|null} arg5_indices
   * @param {Object} [arg6_options]
   *
   * @returns {Object}
   */
  population_Stadester_rasters.prepareMinimumKLPriorsAndFloors = function (
    arg0_sub_f32,
    arg1_u5_f32,
    arg2_subu_f32,
    arg3_built_f32,
    arg4_land_f32,
    arg5_indices,
    arg6_options
  ) {
    //Convert from parameters
    let sub_f32 = arg0_sub_f32;
    let u5_f32 = arg1_u5_f32;
    let subu_f32 = arg2_subu_f32;
    let built_f32 = arg3_built_f32;
    let land_f32 = arg4_land_f32;
    let indices = arg5_indices;
    let options = (arg6_options) ? arg6_options : {};

    //Declare local instance variables
    let cfg = (global.population_Stadester_config && global.population_Stadester_config.reconciliation_kl_config) ?
      global.population_Stadester_config.reconciliation_kl_config : {};
    let height = Number(options.height) || 2160;
    let max_built_frac = Number.isFinite(cfg.max_built_fraction) ? Number(cfg.max_built_fraction) : 0.95;
    let min_unbuilt = Number.isFinite(cfg.min_unbuilt_fraction) ? Number(cfg.min_unbuilt_fraction) : 0.05;
    let n_items = indices ? indices.length : sub_f32.length;
    let na_threshold_unused = 0;
    let na_thresh = Number.isFinite(cfg.na_threshold) ? Number(cfg.na_threshold) : 0.01;
    let pre1800_dens = Number.isFinite(cfg.pre1800_density_per_km2) ? Number(cfg.pre1800_density_per_km2) : 18250.0;
    let sub5k_floor = Number.isFinite(cfg.sub5k_floor_fraction) ? Number(cfg.sub5k_floor_fraction) : 0.55;
    let vis_floor = Number.isFinite(cfg.vis_floor) ? Number(cfg.vis_floor) : 0.015;
    let width = Number(options.width) || 4320;
    let nom_row = global._cached_stadester_nominal_row_area || null;

    let b0_arr = new Float32Array(n_items);
    let rmin_arr = new Float32Array(n_items);
    let umin_arr = new Float32Array(n_items);
    let vmin_arr = new Float32Array(n_items);
    let had_support = new Uint8Array(n_items);

    //Function body
    if (!nom_row || nom_row.length !== height) {
      nom_row = new Float32Array(height);
      let dy_km = (Math.PI/180)*(180/height)*6371.0088;
      for (let r = 0; r < height; r++) {
        let lat_rad = (90 - (r + 0.5)*(180/height))*(Math.PI/180);
        nom_row[r] = Math.max(1.0, dy_km*dy_km*Math.cos(lat_rad));
      }
      global._cached_stadester_nominal_row_area = nom_row;
    }

    let nb_buf = new Float64Array(8);
    for (let k = 0; k < n_items; k++) {
      let i = indices ? indices[k] : k;
      let s = sub_f32[i];
      let su = subu_f32[i];
      let u = u5_f32[i];
      if (s <= 0 && su <= 0 && u <= 0) continue;

      let r = Math.floor(i/width);
      let c = i % width;
      let la_raw = (land_f32 && land_f32[i] > 0) ? land_f32[i] : 0;
      let la = (la_raw > 0) ? la_raw : nom_row[r];
      let a_urb = (built_f32 && built_f32[i] > 0) ? built_f32[i] : ((u > 0) ? (u/pre1800_dens) : 0);
      let lambda_i = Math.max(min_unbuilt, 1.0 - Math.min(a_urb, max_built_frac*la)/Math.max(1e-6, la));

      let s_rur_prior = s;
      if (u > 0 && s > 0) {
        let nb_cnt = 0;
        for (let dy = -1; dy <= 1; dy++) {
          let nr = r + dy;
          if (nr < 0 || nr >= height) continue;
          let row_off = nr*width;
          for (let dx = -1; dx <= 1; dx++) {
            if (dy === 0 && dx === 0) continue;
            let n_idx = row_off + ((c + dx + width) % width);
            if (u5_f32[n_idx] === 0 && sub_f32[n_idx] > 0)
              nb_buf[nb_cnt++] = sub_f32[n_idx];
          }
        }
        if (nb_cnt > 0) {
          for (let a = 1; a < nb_cnt; a++) {
            let val = nb_buf[a];
            let b = a - 1;
            while (b >= 0 && nb_buf[b] > val) { nb_buf[b + 1] = nb_buf[b]; b--; }
            nb_buf[b + 1] = val;
          }
          let mid_n = nb_cnt >> 1;
          let nb_med = (nb_cnt % 2 === 1) ? nb_buf[mid_n] : 0.5*(nb_buf[mid_n - 1] + nb_buf[mid_n]);
          if (nb_med > 0 && nb_med < s_rur_prior) s_rur_prior = nb_med;
        }
      }

      let b0 = lambda_i*s_rur_prior;
      let r_min = 0;
      if (s >= na_thresh) {
        r_min = Math.min(s, Math.max(vis_floor, min_unbuilt*b0));
      } else if (s > 0) {
        r_min = (u + su > 0) ? Math.max(s, vis_floor) : s;
      } else if ((u + su) > 0) {
        r_min = vis_floor;
      }

      let u_min = 0;
      if (u >= vis_floor) {
        u_min = Math.min(u, Math.max(vis_floor, 0.10*u));
      } else if (u >= na_thresh) {
        u_min = u;
      }

      let v_min = (su > 0) ? Math.min(su, sub5k_floor*su) : 0;

      b0_arr[k] = b0;
      rmin_arr[k] = r_min;
      umin_arr[k] = u_min;
      vmin_arr[k] = v_min;
      if (s >= na_thresh || u >= na_thresh || su >= na_thresh)
        had_support[k] = 1;
    }

    //Return statement
    return {
      b0_arr: b0_arr,
      had_support: had_support,
      rmin_arr: rmin_arr,
      umin_arr: umin_arr,
      vmin_arr: vmin_arr
    };
  };


  /**
   * Solves the precision-weighted box-constrained Minimum-KL Information Projection in closed-form
   * dual multiplier space `mu in R` using safeguarded Newton-Raphson + Brent bisection.
   * @alias population_Stadester_rasters.solveBoxConstrainedMinimumKLScalars
   *
   * @param {number} arg0_target_t
   * @param {number} arg1_u0
   * @param {number} arg2_v0
   * @param {number} arg3_b0
   * @param {number} arg4_u_min
   * @param {number} arg5_v_min
   * @param {number} arg6_r_min
   * @param {Object} [arg7_options]
   *
   * @returns {Object}
   */
  population_Stadester_rasters.solveBoxConstrainedMinimumKLScalars = function (
    arg0_target_t,
    arg1_u0,
    arg2_v0,
    arg3_b0,
    arg4_u_min,
    arg5_v_min,
    arg6_r_min,
    arg7_options
  ) {
    //Convert from parameters
    let target_t = Math.max(0, Number(arg0_target_t) || 0);
    let u0 = Math.max(0, Number(arg1_u0) || 0);
    let v0 = Math.max(0, Number(arg2_v0) || 0);
    let b0 = Math.max(0, Number(arg3_b0) || 0);
    let u_min = Math.max(0, Number(arg4_u_min) || 0);
    let v_min = Math.max(0, Number(arg5_v_min) || 0);
    let r_min = Math.max(0, Number(arg6_r_min) || 0);
    let options = (arg7_options) ? arg7_options : {};

    //Declare local instance variables
    let cfg = (global.population_Stadester_config && global.population_Stadester_config.reconciliation_kl_config) ?
      global.population_Stadester_config.reconciliation_kl_config : {};
    let exp_max = Number.isFinite(cfg.exp_clamp_max) ? Number(cfg.exp_clamp_max) : 40.0;
    let exp_min = Number.isFinite(cfg.exp_clamp_min) ? Number(cfg.exp_clamp_min) : -40.0;
    let f_floor = u_min + v_min + r_min;
    let max_iter = Number.isFinite(cfg.max_iter) ? Number(cfg.max_iter) : 40;
    let rel_tol = Number.isFinite(cfg.rel_tol) ? Number(cfg.rel_tol) : 1e-9;
    let sig_b = Number(options.sigma_ln_rural || cfg.sigma_ln_rural || 0.60);
    let sig_u = Number(options.sigma_ln_urban || cfg.sigma_ln_urban || 0.15);
    let sig_v = Number(options.sigma_ln_sub5k || cfg.sigma_ln_sub5k || 0.25);
    let u_res = Math.max(0, u0 - u_min);
    let v_res = Math.max(0, v0 - v_min);
    let b_res = Math.max(0, b0 - r_min);
    let w_b = 1.0/(sig_b*sig_b);
    let w_u = 1.0/(sig_u*sig_u);
    let w_v = 1.0/(sig_v*sig_v);
    let res_sum = u_res + v_res + b_res;

    //Guard clauses
    if (target_t <= f_floor || res_sum <= 1e-12) {
      let uv_min = u_min + v_min;
      let floor_scale_uv = (target_t <= f_floor && uv_min > 1e-12) ?
        Math.max(0.0, Math.min(1.0, Math.max(0.0, target_t - r_min)/uv_min)) : 1.0;

      return {
        b_target: r_min,
        converged: true,
        floor_bound: true,
        floor_scale_uv: floor_scale_uv,
        mu: exp_max*w_b,
        sc_b_res: 0,
        sc_u_res: 0,
        sc_v_res: 0,
        u_target: u_min*floor_scale_uv,
        v_target: v_min*floor_scale_uv
      };
    }

    let clampExp = function (arg0_e) {
      let e = Math.max(exp_min, Math.min(exp_max, arg0_e));
      return Math.exp(e);
    };

    let evalMu = function (arg0_mu) {
      let eu = clampExp(-arg0_mu/w_u);
      let ev = clampExp(-arg0_mu/w_v);
      let eb = clampExp(-arg0_mu/w_b);
      let fval = f_floor + u_res*eu + v_res*ev + b_res*eb - target_t;
      let df = -(
        (u_res > 0 ? (u_res*eu/w_u) : 0) +
        (v_res > 0 ? (v_res*ev/w_v) : 0) +
        (b_res > 0 ? (b_res*eb/w_b) : 0)
      );
      return { df: df, eb: eb, eu: eu, ev: ev, fval: fval };
    };

    //Function body
    let mu_max_bound = -exp_min*w_u;
    let mu_min_bound = -exp_max*w_u;
    let mu_hi = 0.0;
    let mu_lo = 0.0;
    let s0 = evalMu(0.0);
    let tol = Math.max(1e-12, rel_tol*target_t);

    if (Math.abs(s0.fval) <= tol) {
      return {
        b_target: r_min + b_res*s0.eb,
        converged: true,
        floor_bound: false,
        floor_scale_uv: 1.0,
        mu: 0.0,
        sc_b_res: s0.eb,
        sc_u_res: s0.eu,
        sc_v_res: s0.ev,
        u_target: u_min + u_res*s0.eu,
        v_target: v_min + v_res*s0.ev
      };
    }

    if (s0.fval > 0) {
      mu_lo = 0.0;
      mu_hi = 1.0;
      for (let k = 0; k < 24; k++) {
        if (evalMu(mu_hi).fval <= 0 || mu_hi >= mu_max_bound) break;
        mu_lo = mu_hi;
        mu_hi = Math.min(mu_max_bound, mu_hi*2.0 + 1.0);
      }
    } else {
      mu_hi = 0.0;
      mu_lo = -1.0;
      for (let k = 0; k < 24; k++) {
        if (evalMu(mu_lo).fval >= 0 || mu_lo <= mu_min_bound) break;
        mu_hi = mu_lo;
        mu_lo = Math.max(mu_min_bound, mu_lo*2.0 - 1.0);
      }
    }

    let mu = 0.5*(mu_lo + mu_hi);
    let best = evalMu(mu);
    for (let it = 0; it < max_iter; it++) {
      if (Math.abs(best.fval) <= tol || Math.abs(mu_hi - mu_lo) <= 1e-12) break;
      if (best.fval > 0) mu_lo = mu;
      else mu_hi = mu;

      let cand = (Math.abs(best.df) > 1e-18) ? (mu - best.fval/best.df) : NaN;
      if (!Number.isFinite(cand) || cand <= mu_lo || cand >= mu_hi)
        mu = 0.5*(mu_lo + mu_hi);
      else
        mu = cand;
      best = evalMu(mu);
    }

    //Return statement
    return {
      b_target: r_min + b_res*best.eb,
      converged: Math.abs(best.fval) <= Math.max(1e-6, 1e-5*target_t),
      floor_bound: false,
      floor_scale_uv: 1.0,
      mu: mu,
      sc_b_res: best.eb,
      sc_u_res: best.eu,
      sc_v_res: best.ev,
      u_target: u_min + u_res*best.eu,
      v_target: v_min + v_res*best.ev
    };
  };


  /**
   * Promotes saturated/over-subscribed local control masks upward along `adm3 -> adm2 -> adm1 -> macro`
   * until both the box-floor constraint (`F_M < T_M`) and saturation ratio (`U_M + V_M <= 0.85*T_M`) hold.
   * @alias population_Stadester_rasters.resolveMinimumKLEnvelopes
   *
   * @param {number} arg0_num_masks
   * @param {Int32Array|null} arg1_parent_id
   * @param {Float64Array} arg2_m_sub
   * @param {Float64Array} arg3_m_u0
   * @param {Float64Array} arg4_m_v0
   * @param {Float64Array} arg5_m_b0
   * @param {Float64Array} arg6_m_umin
   * @param {Float64Array} arg7_m_vmin
   * @param {Float64Array} arg8_m_rmin
   * @param {Object} [arg9_options]
   *
   * @returns {Int32Array} Resolved envelope ID per mask `m`
   */
  population_Stadester_rasters.resolveMinimumKLEnvelopes = function (
    arg0_num_masks,
    arg1_parent_id,
    arg2_m_sub,
    arg3_m_u0,
    arg4_m_v0,
    arg5_m_b0,
    arg6_m_umin,
    arg7_m_vmin,
    arg8_m_rmin,
    arg9_options
  ) {
    //Convert from parameters
    let num_masks = Math.max(1, Math.floor(Number(arg0_num_masks) || 1));
    let parent_id = arg1_parent_id;
    let m_sub = arg2_m_sub;
    let m_u0 = arg3_m_u0;
    let m_v0 = arg4_m_v0;
    let m_b0 = arg5_m_b0;
    let m_umin = arg6_m_umin;
    let m_vmin = arg7_m_vmin;
    let m_rmin = arg8_m_rmin;
    let options = (arg9_options) ? arg9_options : {};

    //Declare local instance variables
    let cfg = (global.population_Stadester_config && global.population_Stadester_config.reconciliation_kl_config) ?
      global.population_Stadester_config.reconciliation_kl_config : {};
    let prom_thresh = Number.isFinite(cfg.envelope_promote_threshold) ? Number(cfg.envelope_promote_threshold) : 0.85;
    let agg_b0 = new Float64Array(m_b0);
    let agg_rmin = new Float64Array(m_rmin);
    let agg_sub = new Float64Array(m_sub);
    let agg_u0 = new Float64Array(m_u0);
    let agg_umin = new Float64Array(m_umin);
    let agg_v0 = new Float64Array(m_v0);
    let agg_vmin = new Float64Array(m_vmin);
    let root_of = new Int32Array(num_masks);

    for (let m = 0; m < num_masks; m++) root_of[m] = m;

    //Guard clauses
    if (!parent_id) return root_of;

    let findRoot = function (arg0_m) {
      let cur = arg0_m;
      let steps = 0;
      while (root_of[cur] !== cur && steps < 32) {
        root_of[cur] = root_of[root_of[cur]];
        cur = root_of[cur];
        steps++;
      }
      return cur;
    };

    //Function body
    for (let pass = 0; pass < 8; pass++) {
      let promoted_any = false;
      for (let m = num_masks - 1; m >= 0; m--) {
        if (root_of[m] !== m) continue;
        let p_raw = (m < parent_id.length) ? parent_id[m] : -1;
        if (p_raw < 0) continue;

        let f_sum = agg_umin[m] + agg_vmin[m] + agg_rmin[m];
        let uv_sum = agg_u0[m] + agg_v0[m];
        if (uv_sum <= 0 && f_sum <= 0) continue;

        let t_m = agg_sub[m];
        if (f_sum >= t_m || uv_sum > prom_thresh*t_m) {
          let p = findRoot(p_raw);
          if (p !== m && p >= 0 && p < num_masks) {
            root_of[m] = p;
            agg_sub[p] += agg_sub[m];
            agg_u0[p] += agg_u0[m];
            agg_v0[p] += agg_v0[m];
            agg_b0[p] += agg_b0[m];
            agg_umin[p] += agg_umin[m];
            agg_vmin[p] += agg_vmin[m];
            agg_rmin[p] += agg_rmin[m];
            promoted_any = true;
          }
        }
      }
      if (!promoted_any) break;
    }

    for (let m = 0; m < num_masks; m++) root_of[m] = findRoot(m);
    for (let m = 0; m < num_masks; m++) {
      let r = root_of[m];
      if (r !== m) {
        m_sub[r] = agg_sub[r];
        m_u0[r] = agg_u0[r];
        m_v0[r] = agg_v0[r];
        m_b0[r] = agg_b0[r];
        m_umin[r] = agg_umin[r];
        m_vmin[r] = agg_vmin[r];
        m_rmin[r] = agg_rmin[r];
      }
    }

    //Return statement
    return root_of;
  };


  /**
   * Pre-write mathematical invariant assertion verifying zero supported pixels become `NA`
   * (`< 0.01`, `0`, or non-finite) across rural, total, or active urban rasters.
   * @alias population_Stadester_rasters.assertZeroReconciliationNAPixels
   *
   * @param {Float32Array} arg0_r_f32
   * @param {Float32Array} arg1_u_f32
   * @param {Float32Array} arg2_t_f32
   * @param {Uint8Array} arg3_had_support
   * @param {number} arg4_year
   * @param {Array<number>|Int32Array|null} [arg5_indices]
   *
   * @returns {Object}
   */
  population_Stadester_rasters.assertZeroReconciliationNAPixels = function (
    arg0_r_f32,
    arg1_u_f32,
    arg2_t_f32,
    arg3_had_support,
    arg4_year,
    arg5_indices
  ) {
    //Convert from parameters
    let r_f32 = arg0_r_f32;
    let u_f32 = arg1_u_f32;
    let t_f32 = arg2_t_f32;
    let had_support = arg3_had_support;
    let year = arg4_year;
    let indices = arg5_indices;

    //Declare local instance variables
    let n_items = indices ? indices.length : had_support.length;
    let na_regressions = 0;
    let non_finite = 0;
    let sample_bad = [];

    //Function body
    for (let k = 0; k < n_items; k++) {
      let i = indices ? indices[k] : k;
      let rv = r_f32[i];
      let uv = u_f32[i];
      let tv = t_f32[i];

      if (!Number.isFinite(rv) || !Number.isFinite(uv) || !Number.isFinite(tv)) {
        non_finite++;
        if (sample_bad.length < 5) sample_bad.push({ idx: i, reason: "non_finite", rv: rv, tv: tv, uv: uv });
        continue;
      }
      if (had_support[k] === 1) {
        if (rv < 0.01 || tv < 0.01 || (uv > 0 && uv < 0.01)) {
          na_regressions++;
          if (sample_bad.length < 5) sample_bad.push({ idx: i, reason: "below_na_threshold", rv: rv, tv: tv, uv: uv });
        }
      }
    }

    if (non_finite > 0 || na_regressions > 0) {
      throw new Error(
        `[StadesterReconcile] Mathematical non-NA invariant violated at year=${year}: ` +
        `non_finite=${non_finite}, na_regressions=${na_regressions}, sample=${JSON.stringify(sample_bad)}`
      );
    }

    //Return statement
    return { na_regressions: 0, non_finite: 0 };
  };


  /**
   * Compatibility wrapper routing three-tier scalar calls through Additive-Then-Divide projection.
   * @alias population_Stadester_rasters.solveThreeTierScalars
   *
   * @param {number} arg0_target_s
   * @param {number} arg1_u5_sum
   * @param {number} arg2_sub_sum
   * @param {number} arg3_bg_sum
   *
   * @returns {{sc_bg: number, sc_sub: number, sc_u5: number}}
   */
  population_Stadester_rasters.solveThreeTierScalars = function (arg0_target_s, arg1_u5_sum, arg2_sub_sum, arg3_bg_sum) {
    //Convert from parameters
    let target_s = Math.max(0, Number(arg0_target_s) || 0);
    let u5_sum = Math.max(0, Number(arg1_u5_sum) || 0);
    let sub_sum = Math.max(0, Number(arg2_sub_sum) || 0);
    let bg_sum = Math.max(0, Number(arg3_bg_sum) || 0);

    //Declare local instance variables
    let denom = bg_sum + u5_sum + sub_sum;
    let k = (target_s > 0 && denom > 0) ? (target_s/denom) : 1.0;

    //Return statement
    return {
      sc_bg: (bg_sum > 0) ? k : 0,
      sc_sub: (sub_sum > 0) ? k : 0,
      sc_u5: (u5_sum > 0) ? k : 0
    };
  };


  /**
   * Snaps coastal stray-water sub-5k settlements onto the nearest occupied substrata land pixel
   * within `[-2..2]` and clears radial urban water bleed next to land without dropping oceanic micro-islands.
   * @alias population_Stadester_rasters.snapCoastalAndStripWaterBleed
   *
   * @param {Float32Array} arg0_sub_f32
   * @param {Float32Array} arg1_u5_f32
   * @param {Float32Array} arg2_subu_f32
   * @param {Uint8Array|null} arg3_raw_land
   */
  population_Stadester_rasters.snapCoastalAndStripWaterBleed = function (arg0_sub_f32, arg1_u5_f32, arg2_subu_f32, arg3_raw_land) {
    //Convert from parameters
    let raw_land = arg3_raw_land || null;
    let sub_f32 = arg0_sub_f32;
    let subu_f32 = arg2_subu_f32;
    let u5_f32 = arg1_u5_f32;

    //Declare local instance variables
    let height = 2160;
    let total_pixels = sub_f32.length;
    let width = 4320;

    //Function body
    for (let i = 0; i < total_pixels; i++) {
      let s_v = sub_f32[i];
      let su_v = subu_f32[i];
      let u_v = u5_f32[i];

      if (s_v > 0) continue;
      if (su_v > 0 || u_v > 0) {
        if (raw_land && raw_land[i] !== 0) continue;
        let r = Math.floor(i/width);
        let c = i % width;
        let best_d2 = 99;
        let best_j = -1;

        for (let dy = -2; dy <= 2; dy++) {
          let nr = r + dy;
          if (nr < 0 || nr >= height) continue;
          for (let dx = -2; dx <= 2; dx++) {
            if (dy === 0 && dx === 0) continue;
            let nc = (c + dx + width) % width;
            let j = nr*width + nc;
            if (sub_f32[j] > 0) {
              let d2 = dy*dy + dx*dx;
              if (d2 < best_d2) {
                best_d2 = d2;
                best_j = j;
              }
            }
          }
        }
        if (best_j >= 0) {
          if (su_v > 0) {
            subu_f32[best_j] += su_v;
            subu_f32[i] = 0;
          }
          if (u_v > 0) {
            u5_f32[best_j] += u_v;
            u5_f32[i] = 0;
          }
        }
      }
    }
  };


  /**
   * Separably smooths log rural background scalars (`4` passes, `radius = 3`) across adjacent land pixels
   * so mask-to-mask `sc_bg` transitions remain continuous across ISO3 and regional frontiers.
   * @alias population_Stadester_rasters.smoothRuralLogScalarField
   *
   * @param {Float32Array} arg0_sub_f32
   * @param {Float32Array} arg1_bg_sc_grid
   *
   * @returns {Float32Array}
   */
  population_Stadester_rasters.smoothRuralLogScalarField = function (arg0_sub_f32, arg1_bg_sc_grid) {
    //Convert from parameters
    let bg_sc_grid = arg1_bg_sc_grid;
    let sub_f32 = arg0_sub_f32;

    //Declare local instance variables
    let h = 2160;
    let n = sub_f32.length;
    let has_v = new Uint8Array(n);
    let log_sc = new Float32Array(n);
    let row_active = new Uint8Array(h);
    let tmp = new Float32Array(n);
    let w = 4320;

    //Function body
    for (let r = 0; r < h; r++) {
      let ro = r*w;
      let any_r = 0;
      for (let c = 0; c < w; c++) {
        let i = ro + c;
        if (sub_f32[i] > 0) {
          has_v[i] = 1;
          log_sc[i] = Math.log(Math.max(0.05, bg_sc_grid[i]));
          any_r = 1;
        }
      }
      row_active[r] = any_r;
    }

    for (let pass = 0; pass < 4; pass++) {
      for (let r = 0; r < h; r++) {
        if (!row_active[r]) continue;
        let ro = r*w;
        for (let c = 0; c < w; c++) {
          let i = ro + c;
          if (!has_v[i]) continue;
          let acc = 0;
          let cnt = 0;
          for (let dx = -3; dx <= 3; dx++) {
            let ni = ro + ((c + dx + w) % w);
            if (has_v[ni]) {
              acc += log_sc[ni];
              cnt++;
            }
          }
          tmp[i] = (cnt > 0) ? acc/cnt : log_sc[i];
        }
      }
      for (let r = 0; r < h; r++) {
        if (!row_active[r]) continue;
        let ro = r*w;
        for (let c = 0; c < w; c++) {
          let i = ro + c;
          if (!has_v[i]) continue;
          let acc = 0;
          let cnt = 0;
          for (let dy = -3; dy <= 3; dy++) {
            let nr = r + dy;
            if (nr < 0 || nr >= h) continue;
            let ni = nr*w + c;
            if (has_v[ni]) {
              acc += tmp[ni];
              cnt++;
            }
          }
          log_sc[i] = (cnt > 0) ? acc/cnt : tmp[i];
        }
      }
    }

    let out_sc = new Float32Array(bg_sc_grid);
    for (let i = 0; i < n; i++) {
      if (has_v[i]) out_sc[i] = Math.exp(log_sc[i]);
    }

    //Return statement
    return out_sc;
  };


  /**
   * Fills isolated single-pixel exact-zero interior rural holes surrounded by 8 neighbours > 5,0
   * on land pixels whilst conserving enclosing mask totals and preserving lakes and sea masks.
   * @alias population_Stadester_rasters.fillRuralPinholes
   *
   * @param {Float32Array} arg0_r_arr
   * @param {Float32Array} arg1_t_arr
   * @param {Uint8Array|null} arg2_raw_land
   * @param {Int32Array|null} [arg3_mask_ids]
   */
  population_Stadester_rasters.fillRuralPinholes = function (arg0_r_arr, arg1_t_arr, arg2_raw_land, arg3_mask_ids) {
    //Convert from parameters
    let mask_ids = arg3_mask_ids || null;
    let r_arr = arg0_r_arr;
    let raw_land = arg2_raw_land || null;
    let t_arr = arg1_t_arr;

    //Declare local instance variables
    let h = 2160;
    let updates = [];
    let w = 4320;

    //Function body
    for (let r = 1; r < h - 1; r++) {
      let ro = r*w;
      for (let c = 1; c < w - 1; c++) {
        let idx = ro + c;
        if (r_arr[idx] !== 0 || t_arr[idx] !== 0) continue;
        if (raw_land && raw_land[idx] === 0) continue;

        let n0 = r_arr[idx - w - 1], n1 = r_arr[idx - w], n2 = r_arr[idx - w + 1];
        let n3 = r_arr[idx - 1], n4 = r_arr[idx + 1];
        let n5 = r_arr[idx + w - 1], n6 = r_arr[idx + w], n7 = r_arr[idx + w + 1];

        if (n0 > 5.0 && n1 > 5.0 && n2 > 5.0 && n3 > 5.0 && n4 > 5.0 && n5 > 5.0 && n6 > 5.0 && n7 > 5.0)
          updates.push([idx, 0.85*(n0 + n1 + n2 + n3 + n4 + n5 + n6 + n7)/8.0]);
      }
    }
    if (updates.length === 0) return;

    let touched_mids = new Set();
    let pre_sum = new Map();
    let post_sum = new Map();

    if (mask_ids) {
      for (let k = 0; k < updates.length; k++) {
        let mid = mask_ids[updates[k][0]];
        if (mid >= 0) touched_mids.add(mid);
      }
      if (touched_mids.size > 0) {
        for (let i = 0; i < r_arr.length; i++) {
          let mid = mask_ids[i];
          if (mid >= 0 && touched_mids.has(mid) && r_arr[i] > 0)
            pre_sum.set(mid, (pre_sum.get(mid) || 0) + r_arr[i]);
        }
      }
    }
    for (let k = 0; k < updates.length; k++) {
      let idx = updates[k][0];
      let fv = updates[k][1];
      r_arr[idx] = fv;
      t_arr[idx] = fv;
    }
    if (mask_ids && touched_mids.size > 0) {
      for (let i = 0; i < r_arr.length; i++) {
        let mid = mask_ids[i];
        if (mid >= 0 && touched_mids.has(mid) && r_arr[i] > 0)
          post_sum.set(mid, (post_sum.get(mid) || 0) + r_arr[i]);
      }
      for (let i = 0; i < r_arr.length; i++) {
        let mid = mask_ids[i];
        if (mid < 0 || !touched_mids.has(mid) || !(r_arr[i] > 0)) continue;
        let t_m = pre_sum.get(mid) || 0;
        let c_m = post_sum.get(mid) || 0;
        if (t_m > 0 && c_m > 0 && t_m !== c_m) {
          let sc = t_m/c_m;
          let old_r = r_arr[i];
          let u_part = Math.max(0, t_arr[i] - old_r);
          r_arr[i] = old_r*sc;
          t_arr[i] = r_arr[i] + u_part;
        }
      }
    }
  };


  /**
   * Executes fast V8 typed-array box-constrained Minimum-KL demographic reconciliation over
   * big-endian float32 RGBA buffers with hierarchical envelope promotion and zero-NA guarantee.
   * @alias population_Stadester_rasters.reconcileCompactRGBA
   *
   * @param {Object} arg0_params
   *
   * @returns {{rural_rgba: Buffer, total_rgba: Buffer, urban_rgba: Buffer}|null}
   */
  population_Stadester_rasters.reconcileCompactRGBA = function (arg0_params) {
    //Convert from parameters
    let params = (arg0_params) ? arg0_params : {};

    //Guard clauses
    if (!params.substrata_rgba || !params.urban_rgba || !params.sub_urban_f32 || !params.mask_ids)
      return null;

    //Declare local instance variables
    let mask_ids = params.mask_ids;
    let num_masks = Math.max(1, Math.floor(Number(params.num_masks) || 1));
    let parent_id = params.parent_id || null;
    let sub_rgba = params.substrata_rgba;
    let total_pixels = Math.floor(sub_rgba.byteLength/4);
    let sub_dv = new DataView(sub_rgba.buffer, sub_rgba.byteOffset, sub_rgba.byteLength);
    let urb_rgba = params.urban_rgba;
    let urb_dv = new DataView(urb_rgba.buffer, urb_rgba.byteOffset, urb_rgba.byteLength);
    let sub_f32 = new Float32Array(total_pixels);
    let u5_f32 = new Float32Array(total_pixels);
    let subu_f32 = new Float32Array(params.sub_urban_f32);

    //Decode BE float32 buffers
    for (let i = 0; i < total_pixels; i++) {
      let p4 = i*4;
      if ((sub_rgba[p4] | sub_rgba[p4 + 1] | sub_rgba[p4 + 2] | sub_rgba[p4 + 3]) !== 0) {
        let sv = sub_dv.getFloat32(p4, false);
        if (sv > 0 && Number.isFinite(sv)) sub_f32[i] = sv;
      }
      if ((urb_rgba[p4] | urb_rgba[p4 + 1] | urb_rgba[p4 + 2] | urb_rgba[p4 + 3]) !== 0) {
        let uv = urb_dv.getFloat32(p4, false);
        if (uv >= 0.01 && Number.isFinite(uv)) u5_f32[i] = uv;
      }
    }

    population_Stadester_rasters.snapCoastalAndStripWaterBleed(sub_f32, u5_f32, subu_f32, params.raw_land_mask || null);

    let chk_yr = Number(params.year);
    let island_arrival = (Number.isFinite(chk_yr) && chk_yr <= 1950 && global.ViscountIslandChronology) ?
      global.ViscountIslandChronology.getPixelArrivalYearGrid(4320, 2160) : null;

    if (island_arrival) {
      for (let i = 0; i < total_pixels; i++) {
        let ay = island_arrival[i];
        if (ay > -30000 && chk_yr < ay) {
          sub_f32[i] = 0;
          u5_f32[i] = 0;
          subu_f32[i] = 0;
        }
      }
    }

    if (Number.isFinite(chk_yr) && chk_yr >= 1950 && chk_yr < 1975) {
      for (let i = 0; i < total_pixels; i++) {
        if (subu_f32[i] > 0 && sub_f32[i] <= 0) subu_f32[i] = 0;
      }
    }

    let cfg = global.population_Stadester_config;
    let min_urban_pop = (params.min_urban_raster_population !== undefined) ?
      Number(params.min_urban_raster_population) :
      ((cfg && cfg.min_urban_raster_population !== undefined) ? Number(cfg.min_urban_raster_population) : 5000);
    let r_f32 = new Float32Array(total_pixels);
    let t_f32 = new Float32Array(total_pixels);
    let u_f32 = new Float32Array(total_pixels);
    let rural_out = Buffer.allocUnsafe(total_pixels*4);
    let total_out = Buffer.allocUnsafe(total_pixels*4);
    let urban_out = Buffer.allocUnsafe(total_pixels*4);
    let r_dv = new DataView(rural_out.buffer, rural_out.byteOffset, rural_out.byteLength);
    let t_dv = new DataView(total_out.buffer, total_out.byteOffset, total_out.byteLength);
    let u_dv = new DataView(urban_out.buffer, urban_out.byteOffset, urban_out.byteLength);

    rural_out.fill(0);
    total_out.fill(0);
    urban_out.fill(0);

    let had_support = population_Stadester_rasters.applyAdditiveDivideToMasks({
      bracketed_layers: params.bracketed_layers || null,
      mask_ids: mask_ids,
      mask_layers: params.mask_layers || null,
      num_masks: num_masks,
      parent_ids: parent_id,
      r_f32: r_f32,
      sub_f32: sub_f32,
      subu_f32: subu_f32,
      t_f32: t_f32,
      u5_f32: u5_f32,
      u_f32: u_f32,
      year: chk_yr
    });

    //Plain linear urban-rural blend (1950..1974 -> 1975) conserving every mask total T_M
    if (Number.isFinite(chk_yr) && chk_yr > 1950 && chk_yr < 1975) {
      let w_ghsl = (chk_yr - 1950.0)/25.0;
      let omw = 1.0 - w_ghsl;

      for (let i = 0; i < total_pixels; i++) {
        let sv = sub_f32[i];
        let uv_raw = u5_f32[i];
        let u_ghsl = (sv > 0 && uv_raw >= 0.01) ? Math.min(sv, uv_raw) : 0;
        let r_ghsl = Math.max(0, sv - u_ghsl);

        if (sv >= 0.03 && r_ghsl < 0.015) {
          r_ghsl = Math.min(sv, Math.max(0.015, 0.05*sv));
          u_ghsl = Math.max(0, sv - r_ghsl);
          if (u_ghsl < 0.01) {
            r_ghsl = sv;
            u_ghsl = 0;
          }
        }
        r_f32[i] = omw*r_f32[i] + w_ghsl*r_ghsl;
        u_f32[i] = omw*u_f32[i] + w_ghsl*u_ghsl;
        if (u_f32[i] > 0 && u_f32[i] < 0.01) {
          r_f32[i] += u_f32[i];
          u_f32[i] = 0;
        }
        if (had_support[i] === 1 && r_f32[i] < 0.015) {
          let t_blend = r_f32[i] + u_f32[i];
          if (t_blend >= 0.025) {
            r_f32[i] = 0.015;
            u_f32[i] = t_blend - 0.015;
          } else {
            r_f32[i] = Math.max(0.015, t_blend);
            u_f32[i] = 0;
          }
        }
      }
    }

    if (typeof population_Stadester_rasters.demoteSubThresholdUrbanComponents === "function")
      population_Stadester_rasters.demoteSubThresholdUrbanComponents(u_f32, r_f32, min_urban_pop);

    for (let i = 0; i < total_pixels; i++) {
      if (r_f32[i] > 0 || u_f32[i] > 0) t_f32[i] = r_f32[i] + u_f32[i];
    }

    population_Stadester_rasters.fillRuralPinholes(r_f32, t_f32, params.raw_land_mask || null, mask_ids);
    if (island_arrival) {
      for (let i = 0; i < total_pixels; i++) {
        let ay = island_arrival[i];
        if (ay > -30000 && chk_yr < ay) {
          r_f32[i] = 0;
          t_f32[i] = 0;
          u_f32[i] = 0;
          if (had_support) had_support[i] = 0;
        }
      }
    }

    population_Stadester_rasters.assertZeroReconciliationNAPixels(
      r_f32, u_f32, t_f32, had_support, chk_yr, null
    );

    for (let i = 0; i < total_pixels; i++) {
      let r_v = r_f32[i];
      let u_v = u_f32[i];
      let t_v = Math.max(t_f32[i], r_v + u_v);
      let p4 = i*4;

      if (r_v > 0) r_dv.setFloat32(p4, r_v, false);
      if (u_v >= 0.01) u_dv.setFloat32(p4, u_v, false);
      if (t_v >= 1e-6) t_dv.setFloat32(p4, t_v, false);
    }

    //Return statement
    return { rural_rgba: rural_out, total_rgba: total_out, urban_rgba: urban_out };
  };


  /**
   * Sums combined `rural + urban` per areal mask (active Viscount mask or ISO3 country) and scales all pixels
   * in the mask uniformly to satisfy the top-down substrata constraint without zeroing out rural pixels.
   * @alias population_Stadester_rasters.reconcileStadesterDemographics
   *
   * @param {number} arg0_year
   * @param {Object} [arg1_options]
   *
   * @returns {Promise<Object>} { pop_file_path, rural_file_path, urban_file_path }
   */
  population_Stadester_rasters.reconcileStadesterDemographics = async function (arg0_year, arg1_options) {
    //Convert from parameters
    let year = parseInt(arg0_year);
    let options = (arg1_options) ? arg1_options : {};

    //Declare local instance variables
    let base_file_path = null;
    let default_urb_folder = `${h2}/population_Stadester/stadester_urban_rasters/`;
    let fallback_scalar = 1;
    let global_comb = 0;
    let global_sub = 0;
    let mask_comb = {};
    let mask_scalar = {};
    let mask_sub = {};
    let pixel_to_mask = null;
    let pop_file_path = path.join(options.input_popc_folder || `${h2}/population_Stadester/stadester_population_rasters/`, `stadester_population_${year}.png`);
    let pop_folder = path.dirname(pop_file_path);
    let raw_rural_data = new Float32Array(4320*2160);
    let raw_urban_data = new Float32Array(4320*2160);
    let rural_data = new Float32Array(4320*2160);
    let rural_file_path = path.join(options.input_rurc_folder || `${h2}/population_Stadester/stadester_rural_rasters/`, `stadester_rural_${year}.png`);
    let rural_folder = path.dirname(rural_file_path);
    let sub_urban_data = null;
    let substrata_file_path = population_Stadester_rasters.getSubstrataRasterPath(year, options);
    let substrata_raster = null;
    let total_data = new Float32Array(4320*2160);
    let total_pixels = 4320*2160;
    let urban_data = new Float32Array(4320*2160);
    let urban_file_path = path.join(options.input_urbc_folder || default_urb_folder, `stadester_urban_${year}.png`);
    let urban_folder = path.dirname(urban_file_path);
    let urban_raster = null;

    //Ensure destination directories exist
    if (!fs.existsSync(pop_folder)) fs.mkdirSync(pop_folder, { recursive: true });
    if (!fs.existsSync(rural_folder)) fs.mkdirSync(rural_folder, { recursive: true });
    if (!fs.existsSync(urban_folder)) fs.mkdirSync(urban_folder, { recursive: true });

    //Guard clauses
    if (year < -10000) {
      if (fs.existsSync(substrata_file_path)) {
        fs.copyFileSync(substrata_file_path, rural_file_path);
        fs.copyFileSync(substrata_file_path, pop_file_path);
        console.log(`- Copied Stadestér Rural & Pop rasters from substrata for ${year}`);
      }
      return { pop_file_path: pop_file_path, rural_file_path: rural_file_path, urban_file_path: urban_file_path };
    }

    //Function body
    if (options.intermediate_base_folder) {
      base_file_path = path.join(options.intermediate_base_folder, `stadester_base_${year}.png`);
    } else if (!options.input_urbc_folder || path.resolve(options.input_urbc_folder) === path.resolve(default_urb_folder)) {
      base_file_path = path.join(`${h2}/population_Stadester/stadester_base_rasters/`, `stadester_base_${year}.png`);
    }

    if (!options.substrata_raster && !fs.existsSync(substrata_file_path)) {
      console.warn(`[population_Stadester] Missing substrata raster for ${year} (${substrata_file_path}); skipping reconciliation to preserve existing urban/rural rasters.`);
      return { pop_file_path: pop_file_path, rural_file_path: rural_file_path, urban_file_path: urban_file_path };
    }

    //GHS-POP / WorldPop modern era (1975-2025): preserve substrata total verbatim without Stadestér radial blob distortion
    if (year >= 1975 && options.preserve_ghsl_total !== false) {
      let cfg_mod = global.population_Stadester_config;
      let min_urban_mod = (options.min_urban_raster_population !== undefined) ?
        Number(options.min_urban_raster_population) :
        ((cfg_mod && cfg_mod.min_urban_raster_population !== undefined) ? Number(cfg_mod.min_urban_raster_population) : 5000);

      //Fast zero-alloc native C++20 direct BE-RGBA path (~7 ms vs ~120 ms JS Float64Array)
      if (!options.substrata_raster && !options.urban_raster && options.use_gpu !== false && global.population_Stadester_native && population_Stadester_native.isAvailable() && typeof GeoPNG.loadRawRGBAAsync === "function") {
        let resolved_urb_path = (base_file_path && fs.existsSync(base_file_path)) ? base_file_path : urban_file_path;
        let [sub_raw, urb_raw] = await Promise.all([
          fs.existsSync(substrata_file_path) ? GeoPNG.loadRawRGBAAsync(substrata_file_path) : Promise.resolve(null),
          fs.existsSync(resolved_urb_path) ? GeoPNG.loadRawRGBAAsync(resolved_urb_path) : Promise.resolve(null)
        ]);
        if (!global._cached_stadester_zero_rgba || global._cached_stadester_zero_rgba.byteLength !== total_pixels*4)
          global._cached_stadester_zero_rgba = Buffer.alloc(total_pixels*4, 0);
        let substrata_rgba = (sub_raw && sub_raw.data) ? sub_raw.data : global._cached_stadester_zero_rgba;
        let urban_rgba = (urb_raw && urb_raw.data) ? urb_raw.data : global._cached_stadester_zero_rgba;
        let ghsl_res = population_Stadester_native.reconcileGHSLModernRGBA(substrata_rgba, urban_rgba);

        if (ghsl_res) {
          if (typeof population_Stadester_rasters.demoteSubThresholdUrbanRGBA === "function")
            population_Stadester_rasters.demoteSubThresholdUrbanRGBA(ghsl_res.urban_rgba, ghsl_res.rural_rgba, min_urban_mod);

          //Guarantee non-NA rural background on modern urban cells while conserving GHSL total bit-for-bit
          let gr_dv = new DataView(ghsl_res.rural_rgba.buffer, ghsl_res.rural_rgba.byteOffset, ghsl_res.rural_rgba.byteLength);
          let gt_dv = new DataView(ghsl_res.total_rgba.buffer, ghsl_res.total_rgba.byteOffset, ghsl_res.total_rgba.byteLength);
          let gu_dv = new DataView(ghsl_res.urban_rgba.buffer, ghsl_res.urban_rgba.byteOffset, ghsl_res.urban_rgba.byteLength);
          for (let i = 0; i < total_pixels; i++) {
            let p4 = i*4;
            if ((ghsl_res.total_rgba[p4] | ghsl_res.total_rgba[p4 + 1] | ghsl_res.total_rgba[p4 + 2] | ghsl_res.total_rgba[p4 + 3]) === 0) continue;
            let tv = gt_dv.getFloat32(p4, false);
            if (!(tv >= 0.01) || !Number.isFinite(tv)) continue;
            let rv = ((ghsl_res.rural_rgba[p4] | ghsl_res.rural_rgba[p4 + 1] | ghsl_res.rural_rgba[p4 + 2] | ghsl_res.rural_rgba[p4 + 3]) !== 0) ?
              gr_dv.getFloat32(p4, false) : 0;
            let uv = ((ghsl_res.urban_rgba[p4] | ghsl_res.urban_rgba[p4 + 1] | ghsl_res.urban_rgba[p4 + 2] | ghsl_res.urban_rgba[p4 + 3]) !== 0) ?
              gu_dv.getFloat32(p4, false) : 0;
            let min_r = (tv >= 0.03) ? 0.015 : tv;
            if (rv < min_r) {
              let r_new = Math.min(tv, Math.max(0.015, 0.05*tv));
              let u_new = tv - r_new;
              if (u_new < 0.01) {
                r_new = tv;
                u_new = 0;
              }
              gr_dv.setFloat32(p4, r_new, false);
              if (u_new >= 0.01) {
                gu_dv.setFloat32(p4, u_new, false);
              } else {
                ghsl_res.urban_rgba[p4] = 0;
                ghsl_res.urban_rgba[p4 + 1] = 0;
                ghsl_res.urban_rgba[p4 + 2] = 0;
                ghsl_res.urban_rgba[p4 + 3] = 0;
              }
            } else if (uv > 0 && uv < 0.01) {
              gr_dv.setFloat32(p4, tv, false);
              ghsl_res.urban_rgba[p4] = 0;
              ghsl_res.urban_rgba[p4 + 1] = 0;
              ghsl_res.urban_rgba[p4 + 2] = 0;
              ghsl_res.urban_rgba[p4 + 3] = 0;
            }
          }

          await Promise.all([
            GeoPNG.saveRawRGBAAsync({ data: ghsl_res.rural_rgba, file_path: rural_file_path, height: 2160, width: 4320 }),
            GeoPNG.saveRawRGBAAsync({ data: ghsl_res.total_rgba, file_path: pop_file_path, height: 2160, width: 4320 }),
            GeoPNG.saveRawRGBAAsync({ data: ghsl_res.urban_rgba, file_path: urban_file_path, height: 2160, width: 4320 })
          ]);
          ghsl_res = null;
          console.log(`- Saved GHSL-preserved Stadestér Urban, Rural & Pop rasters for ${year} [Accel]: Total=${pop_file_path}`);

          //Return statement
          return { pop_file_path: pop_file_path, rural_file_path: rural_file_path, urban_file_path: urban_file_path };
        }
      }

      if (options.substrata_raster) {
        substrata_raster = options.substrata_raster;
      } else if (fs.existsSync(substrata_file_path)) {
        substrata_raster = await GeoPNG.loadNumberRasterImageAsync(substrata_file_path, { format: "float32" });
      }

      if (options.urban_raster) {
        urban_raster = options.urban_raster;
      } else if (base_file_path && fs.existsSync(base_file_path)) {
        urban_raster = await GeoPNG.loadNumberRasterImageAsync(base_file_path, { format: "float32" });
      } else if (fs.existsSync(urban_file_path)) {
        urban_raster = await GeoPNG.loadNumberRasterImageAsync(urban_file_path, { format: "float32" });
      }

      for (let i = 0; i < total_pixels; i++) {
        let s = (substrata_raster && substrata_raster.data[i]) ? substrata_raster.data[i] : 0;
        let tot = (s >= 1e-6 && Number.isFinite(s)) ? s : 0;
        let u_raw = (urban_raster && urban_raster.data[i]) ? urban_raster.data[i] : 0;
        let u_out = (u_raw >= 0.01 && Number.isFinite(u_raw) && tot > 0) ? Math.min(u_raw, tot) : 0;
        let r_min = (tot >= 0.03) ? Math.min(tot, Math.max(0.015, 0.05*tot)) : tot;
        let r_out = tot - u_out;

        if (tot >= 0.01 && r_out < r_min) {
          r_out = r_min;
          u_out = tot - r_out;
        }
        if (u_out < 0.01) {
          r_out = tot;
          u_out = 0;
        }

        rural_data[i] = (r_out >= 1e-6) ? r_out : 0;
        urban_data[i] = u_out;
        total_data[i] = tot;
      }

      if (typeof population_Stadester_rasters.demoteSubThresholdUrbanComponents === "function")
        population_Stadester_rasters.demoteSubThresholdUrbanComponents(urban_data, rural_data, min_urban_mod);

      await Promise.all([
        GeoPNG.saveNumberRasterImageAsync({
          data: rural_data,
          file_path: rural_file_path,
          format: "float32",
          height: 2160,
          return_data: false,
          width: 4320
        }),
        GeoPNG.saveNumberRasterImageAsync({
          data: total_data,
          file_path: pop_file_path,
          format: "float32",
          height: 2160,
          return_data: false,
          width: 4320
        }),
        GeoPNG.saveNumberRasterImageAsync({
          data: urban_data,
          file_path: urban_file_path,
          format: "float32",
          height: 2160,
          return_data: false,
          width: 4320
        })
      ]);

      raw_rural_data = null;
      raw_urban_data = null;
      rural_data = null;
      substrata_raster = null;
      total_data = null;
      urban_data = null;
      urban_raster = null;

      console.log(`- Saved GHSL-preserved Stadestér Urban, Rural & Pop rasters for ${year}: Total=${pop_file_path}`);

      //Return statement
      return { pop_file_path: pop_file_path, rural_file_path: rural_file_path, urban_file_path: urban_file_path };
    }

    //Native V8 zero-string-alloc compact-mask three-tier BE-RGBA reconciliation (< 1975)
    let has_fast_compact = (typeof GeoPNG.loadRawRGBAAsync === "function" && typeof GeoPNG.saveRawRGBAAsync === "function");
    if (has_fast_compact && !options.substrata_raster && !options.urban_raster) {
      let compact_mask = population_Stadester_rasters.getCompactArealMaskMapping(year, options);
      let layered_masks = population_Stadester_rasters.getLayeredArealMasks(year, options);
      let bracketed_masks = (typeof population_Stadester_rasters.getBracketingLayeredArealMasks === "function") ?
        population_Stadester_rasters.getBracketingLayeredArealMasks(year, options) : null;
      let resolved_urb_path = (base_file_path && fs.existsSync(base_file_path)) ? base_file_path : urban_file_path;
      if (!fs.existsSync(resolved_urb_path)) {
        await population_Stadester_rasters.generateStadesterUrbanRaster(year, options);
        resolved_urb_path = urban_file_path;
      }

      let [sub_raw, urb_raw] = await Promise.all([
        fs.existsSync(substrata_file_path) ? GeoPNG.loadRawRGBAAsync(substrata_file_path) : Promise.resolve(null),
        fs.existsSync(resolved_urb_path) ? GeoPNG.loadRawRGBAAsync(resolved_urb_path) : Promise.resolve(null)
      ]);
      if (!global._cached_stadester_zero_rgba || global._cached_stadester_zero_rgba.byteLength !== total_pixels*4)
        global._cached_stadester_zero_rgba = Buffer.alloc(total_pixels*4, 0);
      let substrata_rgba = (sub_raw && sub_raw.data) ? sub_raw.data : global._cached_stadester_zero_rgba;
      let urban_rgba = (urb_raw && urb_raw.data) ? urb_raw.data : global._cached_stadester_zero_rgba;
      let mask_ids = (compact_mask && compact_mask.id_grid) ? compact_mask.id_grid : new Int32Array(total_pixels).fill(-1);
      let num_masks = (compact_mask && compact_mask.num_masks) ? compact_mask.num_masks : 1;
      let parent_id = (compact_mask && compact_mask.parent_id) ? compact_mask.parent_id : null;
      let raw_land = global._cached_stadester_raw_land_mask || null;

      sub_urban_data = (options.sub_urban_data) ?
        options.sub_urban_data :
        population_Stadester_rasters.getSubUrbanSettlementsData(year, options);

      let rec_res = population_Stadester_rasters.reconcileCompactRGBA({
        bracketed_layers: bracketed_masks,
        mask_ids: mask_ids,
        mask_layers: layered_masks,
        num_masks: num_masks,
        parent_id: parent_id,
        raw_land_mask: raw_land,
        sub_urban_f32: sub_urban_data,
        substrata_rgba: substrata_rgba,
        urban_rgba: urban_rgba,
        year: year
      });

      if (rec_res) {
        await Promise.all([
          GeoPNG.saveRawRGBAAsync({ data: rec_res.rural_rgba, file_path: rural_file_path, height: 2160, width: 4320 }),
          GeoPNG.saveRawRGBAAsync({ data: rec_res.total_rgba, file_path: pop_file_path, height: 2160, width: 4320 }),
          GeoPNG.saveRawRGBAAsync({ data: rec_res.urban_rgba, file_path: urban_file_path, height: 2160, width: 4320 })
        ]);
        rec_res = null;
        sub_urban_data = null;
        console.log(`- Saved reconciled Stadestér Urban, Rural & Pop rasters for ${year} [3Tier]: Total=${pop_file_path}`);

        //Return statement
        return { pop_file_path: pop_file_path, rural_file_path: rural_file_path, urban_file_path: urban_file_path };
      }
    }

    pixel_to_mask = (options.pixel_to_geocode) ?
      options.pixel_to_geocode : population_Stadester_rasters.getPixelToArealMaskMapping(year, options);

    if (options.substrata_raster) {
      substrata_raster = options.substrata_raster;
    } else if (fs.existsSync(substrata_file_path)) {
      substrata_raster = await GeoPNG.loadNumberRasterImageAsync(substrata_file_path, { format: "float32" });
    }

    if (options.urban_raster) {
      urban_raster = options.urban_raster;
    } else if (base_file_path && fs.existsSync(base_file_path)) {
      urban_raster = await GeoPNG.loadNumberRasterImageAsync(base_file_path, { format: "float32" });
    } else if (fs.existsSync(urban_file_path)) {
      urban_raster = await GeoPNG.loadNumberRasterImageAsync(urban_file_path, { format: "float32" });
    } else {
      await population_Stadester_rasters.generateStadesterUrbanRaster(year, options);
      if (fs.existsSync(urban_file_path))
        urban_raster = await GeoPNG.loadNumberRasterImageAsync(urban_file_path, { format: "float32" });
    }

    //Load sub-5k settlement populations from stadester so small settlements are anchored in rural & total rasters
    sub_urban_data = (options.sub_urban_data) ?
      options.sub_urban_data :
      population_Stadester_rasters.getSubUrbanSettlementsData(year, options);

    let sub_f32 = new Float32Array(total_pixels);
    let u5_f32 = new Float32Array(total_pixels);
    let subu_copy = new Float32Array(sub_urban_data ? sub_urban_data : total_pixels);
    for (let i = 0; i < total_pixels; i++) {
      let s_v = (substrata_raster && substrata_raster.data[i] > 0 && Number.isFinite(substrata_raster.data[i])) ? substrata_raster.data[i] : 0;
      let u_v = (urban_raster && urban_raster.data[i] >= 0.01 && Number.isFinite(urban_raster.data[i])) ? urban_raster.data[i] : 0;
      sub_f32[i] = s_v;
      u5_f32[i] = u_v;
    }
    population_Stadester_rasters.snapCoastalAndStripWaterBleed(sub_f32, u5_f32, subu_copy, global._cached_stadester_raw_land_mask || null);

    let compact_fb = population_Stadester_rasters.getCompactArealMaskMapping(year, options);
    let layered_fb = population_Stadester_rasters.getLayeredArealMasks(year, options);
    let bracketed_fb = (typeof population_Stadester_rasters.getBracketingLayeredArealMasks === "function") ?
      population_Stadester_rasters.getBracketingLayeredArealMasks(year, options) : null;
    let fb_mask_ids = (compact_fb && compact_fb.id_grid) ? compact_fb.id_grid : new Int32Array(total_pixels).fill(-1);
    let fb_num_masks = (compact_fb && compact_fb.num_masks) ? compact_fb.num_masks : 1;
    let fb_parent_ids = (compact_fb && compact_fb.parent_id) ? compact_fb.parent_id : null;
    let had_support_fb = population_Stadester_rasters.applyAdditiveDivideToMasks({
      bracketed_layers: bracketed_fb,
      mask_ids: fb_mask_ids,
      mask_layers: layered_fb,
      num_masks: fb_num_masks,
      parent_ids: fb_parent_ids,
      r_f32: rural_data,
      sub_f32: sub_f32,
      subu_f32: subu_copy,
      t_f32: total_data,
      u5_f32: u5_f32,
      u_f32: urban_data,
      year: year
    });

    if (Number.isFinite(year) && year > 1950 && year < 1975) {
      let w_ghsl = (year - 1950.0)/25.0;
      let omw = 1.0 - w_ghsl;

      for (let i = 0; i < total_pixels; i++) {
        let sv = sub_f32[i];
        let uv_raw = u5_f32[i];
        let u_ghsl = (sv > 0 && uv_raw >= 0.01) ? Math.min(sv, uv_raw) : 0;
        let r_ghsl = Math.max(0, sv - u_ghsl);

        if (sv >= 0.03 && r_ghsl < 0.015) {
          r_ghsl = Math.min(sv, Math.max(0.015, 0.05*sv));
          u_ghsl = Math.max(0, sv - r_ghsl);
          if (u_ghsl < 0.01) {
            r_ghsl = sv;
            u_ghsl = 0;
          }
        }
        rural_data[i] = omw*rural_data[i] + w_ghsl*r_ghsl;
        urban_data[i] = omw*urban_data[i] + w_ghsl*u_ghsl;
        if (urban_data[i] > 0 && urban_data[i] < 0.01) {
          rural_data[i] += urban_data[i];
          urban_data[i] = 0;
        }
        if (had_support_fb[i] === 1 && rural_data[i] < 0.015) {
          let t_blend = rural_data[i] + urban_data[i];
          if (t_blend >= 0.025) {
            rural_data[i] = 0.015;
            urban_data[i] = t_blend - 0.015;
          } else {
            rural_data[i] = Math.max(0.015, t_blend);
            urban_data[i] = 0;
          }
        }
      }
    }

    let cfg_fb = global.population_Stadester_config;
    let min_urban_fb = (options.min_urban_raster_population !== undefined) ?
      Number(options.min_urban_raster_population) :
      ((cfg_fb && cfg_fb.min_urban_raster_population !== undefined) ? Number(cfg_fb.min_urban_raster_population) : 5000);
    if (typeof population_Stadester_rasters.demoteSubThresholdUrbanComponents === "function")
      population_Stadester_rasters.demoteSubThresholdUrbanComponents(urban_data, rural_data, min_urban_fb);

    for (let i = 0; i < total_pixels; i++) {
      if (rural_data[i] > 0 || urban_data[i] > 0) total_data[i] = rural_data[i] + urban_data[i];
    }

    population_Stadester_rasters.fillRuralPinholes(rural_data, total_data, global._cached_stadester_raw_land_mask || null, fb_mask_ids);
    population_Stadester_rasters.assertZeroReconciliationNAPixels(
      rural_data, urban_data, total_data, had_support_fb, year, null
    );

    //Save Rural, Total Population, and synchronised Urban rasters via fast async native PNG encoder
    await Promise.all([
      GeoPNG.saveNumberRasterImageAsync({
        data: rural_data,
        file_path: rural_file_path,
        format: "float32",
        height: 2160,
        return_data: false,
        width: 4320
      }),
      GeoPNG.saveNumberRasterImageAsync({
        data: total_data,
        file_path: pop_file_path,
        format: "float32",
        height: 2160,
        return_data: false,
        width: 4320
      }),
      GeoPNG.saveNumberRasterImageAsync({
        data: urban_data,
        file_path: urban_file_path,
        format: "float32",
        height: 2160,
        return_data: false,
        width: 4320
      })
    ]);

    raw_rural_data = null;
    raw_urban_data = null;
    rural_data = null;
    sub_urban_data = null;
    substrata_raster = null;
    total_data = null;
    urban_data = null;
    urban_raster = null;

    console.log(`- Saved reconciled Stadestér Urban, Rural & Pop rasters for ${year}: Total=${pop_file_path}`);

    //Return statement
    return { pop_file_path: pop_file_path, rural_file_path: rural_file_path, urban_file_path: urban_file_path };
  };
}
