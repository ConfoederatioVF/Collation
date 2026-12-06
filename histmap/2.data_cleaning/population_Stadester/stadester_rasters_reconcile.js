//Initialise functions
{
  if (!global.population_Stadester_rasters) global.population_Stadester_rasters = {};
  if (!global.population_Stadester_config && typeof require !== "undefined")
    try { require(path.join(__dirname, "config", "stadester_config.js")); } catch (e) {}
  if (!global.StadesterPartitionIO && typeof require !== "undefined")
    try { require(path.join(__dirname, "StadesterPartitionIO.js")); } catch (e) {}
  if ((!global.population_Stadester_rasters || !global.population_Stadester_rasters.demoteSubThresholdUrbanComponents) && typeof require !== "undefined" && fs.existsSync(path.join(__dirname, "stadester_sub5k_reconcile.js")))
    try { require(path.join(__dirname, "stadester_sub5k_reconcile.js")); } catch (e) {}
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
    if (global._cached_stadester_areal_mask_year === year && global._cached_stadester_areal_mask_map && !options.viscount_config_dir && !options.project_root)
      return global._cached_stadester_areal_mask_map;

    //Function body
    if (!global._cached_stadester_viscount_masks || options.viscount_config_dir || options.project_root) {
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
        let registry = (global.StadesterPartitionIO) ?
          global.StadesterPartitionIO.loadPrecedenceRegistry(options.precedence_config_path) : { projects_by_key: {} };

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

          let has_domain = false;
          for (let idx = 0; idx < n_pixels; idx++) {
            if (proj_domain[idx] > 0 && owner_z_grid[idx] === 0) {
              owner_z_grid[idx] = proj_z;
              has_domain = true;
            }
          }
          if (!has_domain) continue;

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
                if (proj_domain[idx] === 0 || owner_z_grid[idx] !== proj_z) continue;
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
              out.push({ domain: meta.domain || m_json.domain || null, id: meta.id || path.basename(cfg_abs, path.extname(cfg_abs)), zones: zones });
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

              for (let y = 0; y < zones.length; y++)
                zones[y].pixels = Int32Array.from(zones[y].pixels);
            }
            return arg0_entries;
          };

          cached_list.push({
            key: desc.key,
            macro_entry: compactGroup(macro_list)[0] || null,
            manifest_dir: path.dirname(manifest_abs),
            national_epoch_entries: compactGroup(nat_list),
            pipeline_mode: desc.pipeline_mode || "generic_viscount_mosaic",
            root_dir: root_dir,
            specialist_entries: compactGroup(spec_list),
            z_priority: proj_z
          });
        }
        cached_list.owner_z_grid = owner_z_grid;
        if (!options.viscount_config_dir && !options.project_root)
          global._cached_stadester_viscount_owner_z_grid = owner_z_grid;
      }

      if (!options.viscount_config_dir && !options.project_root)
        global._cached_stadester_viscount_masks = cached_list;
      projects = cached_list;
    } else {
      projects = global._cached_stadester_viscount_masks;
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
          for (let x = 0; x < proj.national_epoch_entries.length; x++) {
            let ne = proj.national_epoch_entries[x];

            if (!ne.domain || (year >= ne.domain[0] && year <= ne.domain[1])) entries.push(ne);
          }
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

          if (zone.pixels.length === 0) continue;
          if (zone.domain && (year < zone.domain[0] || year > zone.domain[1])) continue;
          active_stamps.push({
            label: `V:${proj.key}:${entry.id}:${zone.key}`,
            pixels: zone.pixels
          });
        }
      }
      if (global.ViscountSubadminScaler) {
        let sub_res = global.ViscountSubadminScaler.D_collectStampsForProjectYear(
          proj,
          year,
          root_dir,
          projects.owner_z_grid || global._cached_stadester_viscount_owner_z_grid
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

    let use_global_cache = (!options.viscount_config_dir && !options.project_root);
    if (use_global_cache && global._cached_stadester_compact_mask && global._cached_stadester_compact_mask.year === year)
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

    if (!global._cached_stadester_viscount_masks || !use_global_cache) {
      //Warm project mask descriptors once via existing loader, then release the redundant 9,33M string map to save V8 heap
      population_Stadester_rasters.getPixelToArealMaskMapping(year, options);
      if (use_global_cache) {
        global._cached_stadester_areal_mask_map = null;
        global._cached_stadester_areal_mask_year = null;
      }
    }

    let base_geo = global._cached_stadester_base_compact_geo;
    let projects = global._cached_stadester_viscount_masks;
    if (!projects || projects.length === 0) {
      let base_res = { id_grid: base_geo.id_grid, labels: base_geo.labels, num_masks: Math.max(1, base_geo.labels.length), year: year };
      if (use_global_cache) global._cached_stadester_compact_mask = base_res;
      return base_res;
    }

    //Collect active Viscount stamps & build canonical epoch signature
    let active_stamps = [];
    let sig_parts = [];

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
          for (let x = 0; x < proj.national_epoch_entries.length; x++) {
            let ne = proj.national_epoch_entries[x];
            if (!ne.domain || (year >= ne.domain[0] && year <= ne.domain[1])) entries.push(ne);
          }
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
          if (zone.pixels.length === 0) continue;
          if (zone.domain && (year < zone.domain[0] || year > zone.domain[1])) continue;
          let lbl = `V:${proj.key}:${entry.id}:${zone.key}`;
          active_stamps.push({ label: lbl, pixels: zone.pixels });
          sig_parts.push(lbl);
        }
      }
      if (global.ViscountSubadminScaler) {
        let sub_res = global.ViscountSubadminScaler.D_collectStampsForProjectYear(
          proj,
          year,
          proj.root_dir,
          projects.owner_z_grid || global._cached_stadester_viscount_owner_z_grid
        );
        for (let s = 0; s < sub_res.stamps.length; s++)
          active_stamps.push(sub_res.stamps[s]);
        if (sub_res.sig_tag) sig_parts.push(sub_res.sig_tag);
      }
    }

    let epoch_sig = sig_parts.join("|");
    if (use_global_cache) {
      if (!global._cached_stadester_compact_by_sig)
        global._cached_stadester_compact_by_sig = new Map();
      let sig_hit = global._cached_stadester_compact_by_sig.get(epoch_sig);
      if (sig_hit) {
        let wrapped = { id_grid: sig_hit.id_grid, labels: sig_hit.labels, num_masks: sig_hit.num_masks, year: year };
        global._cached_stadester_compact_mask = wrapped;
        return wrapped;
      }
    }

    if (active_stamps.length === 0) {
      let base_res = { id_grid: base_geo.id_grid, labels: base_geo.labels, num_masks: Math.max(1, base_geo.labels.length), year: year };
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
    let raw_land_mask = global._cached_stadester_raw_land_mask || null;
    let stamped_any = false;

    for (let i = 0; i < active_stamps.length; i++) {
      let lbl = active_stamps[i].label;
      let px_arr = active_stamps[i].pixels;
      let mid = label_to_id.get(lbl);
      if (mid === undefined) {
        mid = labels.length;
        label_to_id.set(lbl, mid);
        labels.push(lbl);
      }

      for (let x = 0; x < px_arr.length; x++) {
        let idx = px_arr[x];
        id_grid[idx] = mid;
        is_viscount_px[idx] = 1;
        stamped_any = true;
      }
    }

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

    let compact = { id_grid: id_grid, labels: labels, num_masks: Math.max(1, labels.length), year: year };
    if (use_global_cache) {
      if (global._cached_stadester_compact_by_sig.size >= 16) {
        let oldest = global._cached_stadester_compact_by_sig.keys().next().value;
        global._cached_stadester_compact_by_sig.delete(oldest);
      }
      global._cached_stadester_compact_by_sig.set(epoch_sig, compact);
      global._cached_stadester_compact_mask = compact;
    }

    //Return statement
    return compact;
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
    let landarea_file = (typeof metadata_HYDE !== "undefined" && metadata_HYDE.input_raster_land_area) ?
      metadata_HYDE.input_raster_land_area : `${h1}/metadata_HYDE/general_rasters/land_area.png`;
    let landarea_raster = null;
    let output_file_path = path.join(options.intermediate_popd_folder || `${h2}/population_Stadester/stadester_density_rasters/`, `stadester_density_${year}.png`);
    let pop_file_path = path.join(options.input_popc_folder || `${h2}/population_Stadester/stadester_population_rasters/`, `stadester_population_${year}.png`);
    let pop_raster = null;

    //Native C++20 / OpenCL GPU direct BE-RGBA density calculation (skipped when Hollinger dynamic landarea is active)
    let h_helpers = global.ViscountHUResidualHelpers;
    let h_la_years = (h_helpers && typeof h_helpers.getHollingerLandAreaYears === "function") ?
      h_helpers.getHollingerLandAreaYears(path.resolve(__dirname, "../../..")) : [];
    let has_hollinger_la = (h_la_years && h_la_years.length > 0);
    let has_fast_accel = (!has_hollinger_la && year >= 1975 && options.use_gpu !== false && GeoPNG.gpu && ((GeoPNG.native && GeoPNG.native.isAvailable()) || GeoPNG.gpu.isAvailable()) && typeof GeoPNG.loadRawRGBAAsync === "function");
    if (has_fast_accel && fs.existsSync(pop_file_path) && fs.existsSync(landarea_file)) {
      if (!global._cached_landarea_raw_rgba || global._cached_landarea_raw_path !== landarea_file) {
        global._cached_landarea_raw_rgba = await GeoPNG.loadRawRGBAAsync(landarea_file);
        global._cached_landarea_raw_path = landarea_file;
      }
      let pop_raw = await GeoPNG.loadRawRGBAAsync(pop_file_path);
      let land_raw = global._cached_landarea_raw_rgba;
      if (pop_raw && pop_raw.data && land_raw && land_raw.data && pop_raw.data.byteLength === land_raw.data.byteLength) {
        let dens_rgba = await GeoPNG.gpu.binaryOpRGBA(pop_raw.data, land_raw.data, "density_stadester", {
          format_1: "float32",
          format_2: "int32"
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

    //Function body (Hollinger palaeocoastline land_area aware density computation)
    let h_la_grid = null;
    if (has_hollinger_la) {
      let h_cache = global._stadester_hollinger_la_cache || (global._stadester_hollinger_la_cache = new Map());
      if (h_cache.size > 6) h_cache.clear();
      h_la_grid = h_helpers.loadHollingerLandAreaGlobal(path.resolve(__dirname, "../../.."), year, h_cache);
    }

    if (fs.existsSync(landarea_file)) {
      if (!global._cached_landarea_raster || global._cached_landarea_raster_path !== landarea_file) {
        global._cached_landarea_raster = await GeoPNG.loadNumberRasterImageAsync(landarea_file, { format: "int32" });
        global._cached_landarea_raster_path = landarea_file;
      }
      landarea_raster = global._cached_landarea_raster;
    }
    if (fs.existsSync(pop_file_path))
      pop_raster = await GeoPNG.loadNumberRasterImageAsync(pop_file_path, { format: "float32" });

    let dens_data = new Float32Array(4320*2160);
    let nominal_row_area = null;
    if (year < 1975) {
      nominal_row_area = new Float32Array(2160);
      let dy_km = (Math.PI/180)*(1/12)*6371.0088;
      for (let r = 0; r < 2160; r++) {
        let lat_rad = (90 - (r + 0.5)*(180/2160))*(Math.PI/180);
        nominal_row_area[r] = Math.max(1.0, dy_km*dy_km*Math.cos(lat_rad));
      }
    }
    for (let i = 0; i < dens_data.length; i++) {
      let km2 = (h_la_grid && h_la_grid[i] > 0) ? h_la_grid[i] :
        ((landarea_raster && landarea_raster.data[i]) ? landarea_raster.data[i] : 0);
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
      metadata_HYDE.input_raster_land_area : `${h1}/metadata_HYDE/general_rasters/land_area.png`;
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
        if (!fs.existsSync(pop_file_path) || !fs.existsSync(landarea_file)) return null;

        return {
          type: "raster_operation",
          format: "float32",
          format_1: "float32",
          format_2: "int32",
          input_path_1: pop_file_path,
          input_path_2: landarea_file,
          op: "density_stadester",
          operation: "density_stadester",
          output_path: output_file_path
        };
      }),
      handler: async (year) => population_Stadester_rasters.prepareDensityRaster(year, options)
    });
  };


  /**
   * Computes mass-conserving three-tier priority scalars (`sc_bg`, `sc_sub`, `sc_u5`)
   * satisfying `sc_bg*BG + sc_sub*SUB + sc_u5*U5 === S` whilst protecting sub-5k settlements
   * and preserving rural background continuity.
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
    let target_s = Number(arg0_target_s) || 0;
    let u5_sum = Number(arg1_u5_sum) || 0;
    let sub_sum = Number(arg2_sub_sum) || 0;
    let bg_sum = Number(arg3_bg_sum) || 0;

    //Declare local instance variables
    let bg_floor = 0.65;
    let sc_bg = 0;
    let sc_sub = 0;
    let sc_u5 = 0;

    //Guard clauses
    if (target_s <= 0) {
      if (u5_sum + sub_sum > 0) {
        sc_sub = 1.0;
        sc_u5 = 1.0;
      }
      return { sc_bg: sc_bg, sc_sub: sc_sub, sc_u5: sc_u5 };
    }

    //Function body
    if (u5_sum + sub_sum <= target_s && (target_s - u5_sum - sub_sum) >= bg_floor*bg_sum) {
      sc_u5 = 1.0;
      sc_sub = 1.0;
      sc_bg = (bg_sum > 0) ? (target_s - u5_sum - sub_sum)/bg_sum : 0;
    } else if (sub_sum + bg_floor*bg_sum <= target_s) {
      sc_bg = bg_floor;
      sc_sub = 1.0;
      sc_u5 = (u5_sum > 0) ? (target_s - sub_sum - bg_floor*bg_sum)/u5_sum : 0;
    } else if (sub_sum <= 0.85*target_s) {
      sc_sub = 1.0;
      let rem = target_s - sub_sum;
      let u5_w = (u5_sum > 0.25*target_s) ? 0.35 : 1.0;
      let denom = bg_sum + u5_w*u5_sum;
      sc_bg = (denom > 0) ? rem/denom : 0;
      sc_u5 = (denom > 0) ? (u5_w*rem)/denom : 0;
    } else {
      let bg_cap = (sub_sum > 1.2*target_s) ? 0.05 :
        ((sub_sum > target_s) ? (0.15 - 0.10*((sub_sum - target_s)/(0.2*target_s))) : 0.15);
      let bg_keep = Math.min(bg_cap*target_s, 0.35*bg_sum);
      sc_bg = (bg_sum > 0) ? bg_keep/bg_sum : 0;
      let rem_s = target_s - bg_keep;
      if (u5_sum > 0) {
        let u5_w = 0.20;
        let k_s = rem_s/(sub_sum + u5_w*u5_sum);
        sc_sub = Math.min(1.0, k_s);
        sc_u5 = Math.max(0, rem_s - sc_sub*sub_sum)/u5_sum;
      } else {
        sc_sub = (sub_sum > 0) ? rem_s/sub_sum : 0;
        sc_u5 = 0;
      }
    }

    //Return statement
    return { sc_bg: sc_bg, sc_sub: sc_sub, sc_u5: sc_u5 };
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

      if (s_v > 0 && s_v < 2.0 && u_v === 0 && su_v === 0 && raw_land && raw_land[i] === 0) {
        sub_f32[i] = 0;
        s_v = 0;
      }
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
   * on land pixels whilst preserving lakes and sea masks.
   * @alias population_Stadester_rasters.fillRuralPinholes
   *
   * @param {Float32Array} arg0_r_arr
   * @param {Float32Array} arg1_t_arr
   * @param {Uint8Array|null} arg2_raw_land
   */
  population_Stadester_rasters.fillRuralPinholes = function (arg0_r_arr, arg1_t_arr, arg2_raw_land) {
    //Convert from parameters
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
    for (let k = 0; k < updates.length; k++) {
      let idx = updates[k][0];
      let fv = updates[k][1];
      r_arr[idx] = fv;
      t_arr[idx] = fv;
    }
  };


  /**
   * Executes fast V8 typed-array three-tier demographic reconciliation over big-endian float32 RGBA buffers.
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
    let island_arrival = (Number.isFinite(chk_yr) && chk_yr <= 1500 && global.ViscountIslandChronology) ?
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

    let g_bg = 0;
    let g_sub = 0;
    let g_subu = 0;
    let g_u5 = 0;
    let m_bg = new Float64Array(num_masks);
    let m_sub = new Float64Array(num_masks);
    let m_subu = new Float64Array(num_masks);
    let m_u5 = new Float64Array(num_masks);

    for (let i = 0; i < total_pixels; i++) {
      let s = sub_f32[i];
      let su = subu_f32[i];
      let u = u5_f32[i];
      let bg = (s > u + su) ? (s - u - su) : 0;
      let mid = mask_ids[i];

      g_sub += s;
      g_u5 += u;
      g_subu += su;
      g_bg += bg;

      if (mid >= 0 && mid < num_masks) {
        m_sub[mid] += s;
        m_u5[mid] += u;
        m_subu[mid] += su;
        m_bg[mid] += bg;
      }
    }

    let fb_sc = population_Stadester_rasters.solveThreeTierScalars(g_sub, g_u5, g_subu, g_bg);
    let sc_bg_arr = new Float64Array(num_masks);
    let sc_sub_arr = new Float64Array(num_masks);
    let sc_u5_arr = new Float64Array(num_masks);

    for (let m = 0; m < num_masks; m++) {
      let sc = population_Stadester_rasters.solveThreeTierScalars(m_sub[m], m_u5[m], m_subu[m], m_bg[m]);
      sc_bg_arr[m] = sc.sc_bg;
      sc_sub_arr[m] = sc.sc_sub;
      sc_u5_arr[m] = sc.sc_u5;
    }

    let bg_sc_grid = new Float32Array(total_pixels);
    for (let i = 0; i < total_pixels; i++) {
      let mid = mask_ids[i];
      bg_sc_grid[i] = (mid >= 0 && mid < num_masks) ? sc_bg_arr[mid] : fb_sc.sc_bg;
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

    for (let i = 0; i < total_pixels; i++) {
      let s = sub_f32[i];
      let su = subu_f32[i];
      let u = u5_f32[i];
      if (s === 0 && su === 0 && u === 0) continue;

      let bg = (s > u + su) ? (s - u - su) : 0;
      let mid = mask_ids[i];
      let sc_b = bg_sc_grid[i];
      let sc_s = (mid >= 0 && mid < num_masks) ? sc_sub_arr[mid] : fb_sc.sc_sub;
      let sc_u = (mid >= 0 && mid < num_masks) ? sc_u5_arr[mid] : fb_sc.sc_u5;

      let r = su*sc_s + bg*sc_b;
      let uo = u*sc_u;
      if (uo > 0 && uo < 0.01) {
        r += uo;
        uo = 0;
      }
      let r_out = (r >= 1e-6) ? r : 0;
      let t_val = r_out + uo;
      let t_out = (t_val >= 1e-6) ? t_val : 0;

      r_f32[i] = r_out;
      t_f32[i] = t_out;
      u_f32[i] = uo;
    }

    if (typeof population_Stadester_rasters.demoteSubThresholdUrbanComponents === "function")
      population_Stadester_rasters.demoteSubThresholdUrbanComponents(u_f32, r_f32, min_urban_pop);

    population_Stadester_rasters.fillRuralPinholes(r_f32, t_f32, params.raw_land_mask || null);
    if (island_arrival) {
      for (let i = 0; i < total_pixels; i++) {
        let ay = island_arrival[i];
        if (ay > -30000 && chk_yr < ay) {
          r_f32[i] = 0;
          t_f32[i] = 0;
          u_f32[i] = 0;
        }
      }
    }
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
      if (!options.substrata_raster && !options.urban_raster && options.use_gpu !== false && GeoPNG.native && GeoPNG.native.isAvailable() && typeof GeoPNG.loadRawRGBAAsync === "function") {
        let resolved_urb_path = (base_file_path && fs.existsSync(base_file_path)) ? base_file_path : urban_file_path;
        let [sub_raw, urb_raw] = await Promise.all([
          fs.existsSync(substrata_file_path) ? GeoPNG.loadRawRGBAAsync(substrata_file_path) : Promise.resolve(null),
          fs.existsSync(resolved_urb_path) ? GeoPNG.loadRawRGBAAsync(resolved_urb_path) : Promise.resolve(null)
        ]);
        if (!global._cached_stadester_zero_rgba || global._cached_stadester_zero_rgba.byteLength !== total_pixels*4)
          global._cached_stadester_zero_rgba = Buffer.alloc(total_pixels*4, 0);
        let substrata_rgba = (sub_raw && sub_raw.data) ? sub_raw.data : global._cached_stadester_zero_rgba;
        let urban_rgba = (urb_raw && urb_raw.data) ? urb_raw.data : global._cached_stadester_zero_rgba;
        let ghsl_res = GeoPNG.native.reconcileGHSLModernRGBA(substrata_rgba, urban_rgba);

        if (ghsl_res) {
          if (typeof population_Stadester_rasters.demoteSubThresholdUrbanRGBA === "function")
            population_Stadester_rasters.demoteSubThresholdUrbanRGBA(ghsl_res.urban_rgba, ghsl_res.rural_rgba, min_urban_mod);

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
        let tot = (s >= 1e-6) ? s : 0;
        let u_raw = (urban_raster && urban_raster.data[i]) ? urban_raster.data[i] : 0;
        let u_out = (u_raw >= 0.01 && tot > 0) ? Math.min(u_raw, tot) : 0;
        if (u_out < 0.01) u_out = 0;
        let r_out = Math.max(0, tot - u_out);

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
      let raw_land = global._cached_stadester_raw_land_mask || null;

      sub_urban_data = (options.sub_urban_data) ?
        options.sub_urban_data :
        population_Stadester_rasters.getSubUrbanSettlementsData(year, options);

      let rec_res = population_Stadester_rasters.reconcileCompactRGBA({
        mask_ids: mask_ids,
        num_masks: num_masks,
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

    //Pass 1: Accumulate Substrata target, U5, SUB (<5k), and BG per areal mask
    let g_sub = 0;
    let g_u5 = 0;
    let g_subu = 0;
    let g_bg = 0;
    let mask_u5 = {};
    let mask_subu = {};
    let mask_bg = {};
    for (let i = 0; i < total_pixels; i++) {
      let s = sub_f32[i];
      let su = subu_copy[i];
      let u = u5_f32[i];
      let bg = Math.max(0, s - u - su);

      raw_rural_data[i] = su;
      raw_urban_data[i] = bg;

      g_sub += s;
      g_u5 += u;
      g_subu += su;
      g_bg += bg;

      if (pixel_to_mask) {
        let m = pixel_to_mask[i];
        if (m) {
          mask_sub[m] = (mask_sub[m] || 0) + s;
          mask_u5[m] = (mask_u5[m] || 0) + u;
          mask_subu[m] = (mask_subu[m] || 0) + su;
          mask_bg[m] = (mask_bg[m] || 0) + bg;
        }
      }
    }

    //Compute three-tier priority scalars per mask
    let fb_sc = population_Stadester_rasters.solveThreeTierScalars(g_sub, g_u5, g_subu, g_bg);
    if (pixel_to_mask) {
      let all_masks = new Set([...Object.keys(mask_sub), ...Object.keys(mask_u5), ...Object.keys(mask_subu), ...Object.keys(mask_bg)]);
      all_masks.forEach(function (arg0_m) {
        mask_scalar[arg0_m] = population_Stadester_rasters.solveThreeTierScalars(
          mask_sub[arg0_m] || 0,
          mask_u5[arg0_m] || 0,
          mask_subu[arg0_m] || 0,
          mask_bg[arg0_m] || 0
        );
      });
    }

    let fb_bg_sc_grid = new Float32Array(total_pixels);
    for (let i = 0; i < total_pixels; i++) {
      let m = pixel_to_mask ? pixel_to_mask[i] : null;
      fb_bg_sc_grid[i] = (m && mask_scalar[m] !== undefined) ? mask_scalar[m].sc_bg : fb_sc.sc_bg;
    }
    //Pass 2: Apply three-tier discrete scanline scalars cleanly preserving rural + sub-5k + urban mass
    for (let i = 0; i < total_pixels; i++) {
      let m = pixel_to_mask ? pixel_to_mask[i] : null;
      let sc = (m && mask_scalar[m] !== undefined) ? mask_scalar[m] : fb_sc;
      let r = raw_rural_data[i]*sc.sc_sub + raw_urban_data[i]*fb_bg_sc_grid[i];
      let u = u5_f32[i]*sc.sc_u5;

      if (u > 0 && u < 0.01) {
        r += u;
        u = 0;
      }

      rural_data[i] = (r >= 1e-6) ? r : 0;
      urban_data[i] = u;
      let tot = urban_data[i] + rural_data[i];
      total_data[i] = (tot >= 1e-6) ? tot : 0;
    }

    let cfg_fb = global.population_Stadester_config;
    let min_urban_fb = (options.min_urban_raster_population !== undefined) ?
      Number(options.min_urban_raster_population) :
      ((cfg_fb && cfg_fb.min_urban_raster_population !== undefined) ? Number(cfg_fb.min_urban_raster_population) : 5000);
    if (typeof population_Stadester_rasters.demoteSubThresholdUrbanComponents === "function")
      population_Stadester_rasters.demoteSubThresholdUrbanComponents(urban_data, rural_data, min_urban_fb);

    population_Stadester_rasters.fillRuralPinholes(rural_data, total_data, global._cached_stadester_raw_land_mask || null);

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
