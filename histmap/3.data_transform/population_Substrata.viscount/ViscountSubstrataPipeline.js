//Initialise functions
{
  let fs = global.fs || require("fs");
  let JSON5 = global.JSON5 || require("json5");
  let path = global.path || require("path");
  let { PNG } = global.pngjs || require("pngjs");

  if (!global.StadesterPartitionIO && typeof require !== "undefined") {
    try {
      let part_p = (typeof __dirname !== "undefined" && fs.existsSync(path.resolve(__dirname, "../../2.data_cleaning/population_Stadester/StadesterPartitionIO.js"))) ?
        path.resolve(__dirname, "../../2.data_cleaning/population_Stadester/StadesterPartitionIO.js") :
        path.resolve(process.cwd(), "histmap/2.data_cleaning/population_Stadester/StadesterPartitionIO.js");
      require(part_p);
    } catch (e) {}
  }
  if (!global.ViscountSubstrataMosaic && typeof require !== "undefined") {
    try {
      let mos_p = (typeof __dirname !== "undefined" && fs.existsSync(path.join(__dirname, "ViscountSubstrataMosaic.js"))) ?
        path.join(__dirname, "ViscountSubstrataMosaic.js") :
        path.resolve(process.cwd(), "histmap/3.data_transform/population_Substrata.viscount/ViscountSubstrataMosaic.js");
      require(mos_p);
    } catch (e) {}
  }
  if (!global.ViscountSubadminScaler && typeof require !== "undefined") {
    try {
      let sub_p = (typeof __dirname !== "undefined" && fs.existsSync(path.join(__dirname, "ViscountSubadminScaler.js"))) ?
        path.join(__dirname, "ViscountSubadminScaler.js") :
        path.resolve(process.cwd(), "histmap/3.data_transform/population_Substrata.viscount/ViscountSubadminScaler.js");
      if (fs.existsSync(sub_p)) require(sub_p);
    } catch (e) {}
  }
  if (!global.ViscountHUResidualHelpers && typeof require !== "undefined") {
    try {
      let hlp_p = (typeof __dirname !== "undefined" && fs.existsSync(path.join(__dirname, "centaur/ViscountHUResidualHelpers.js"))) ?
        path.join(__dirname, "centaur/ViscountHUResidualHelpers.js") :
        path.resolve(process.cwd(), "histmap/3.data_transform/population_Substrata.viscount/centaur/ViscountHUResidualHelpers.js");
      if (fs.existsSync(hlp_p)) require(hlp_p);
    } catch (e) {}
  }
  if (!global.population_Substrata_russia && typeof require !== "undefined") {
    try {
      let rus_p = (typeof __dirname !== "undefined" && fs.existsSync(path.resolve(__dirname, "../population_Substrata.russia/population_Substrata_russia.js"))) ?
        path.resolve(__dirname, "../population_Substrata.russia/population_Substrata_russia.js") :
        path.resolve(process.cwd(), "histmap/3.data_transform/population_Substrata.russia/population_Substrata_russia.js");
      require(rus_p);
    } catch (e) {}
  }
  /**
   * Master coordinator for Operation Viscount regional population substrata calibration and border resolution.
   * Discovers all registered Viscount configs (`config/*.json5` + `2.data_cleaning/population_Stadester/config/viscount_precedence.json5`),
   * evaluates active projects in strict inverse (`z-index`) priority order (`z_priority = order`: `14` down to `1`),
   * applies `ViscountSubstrataMosaic.resolveMultiProjectZIndexLocks()` across shared frontiers, and preserves
   * calibrated Viscount domains across downstream global scaling and GHSL interpolation steps.
   *
   * @class ViscountSubstrataPipeline
   */
  global.ViscountSubstrataPipeline = class {
    /**
     * Step A: Discovers active Viscount substrata configs and loads their pixel mask contexts
     * sorted descending by `z_priority` (`14 -> 1`).
     * @alias ViscountSubstrataPipeline.A_discoverActiveViscountContexts
     *
     * @param {Object} [arg0_options]
     *  @param {string} [arg0_options.project_root]
     *
     * @returns {Object} `{ contexts: Array<Object>, owner_z_grid: Uint8Array, lock_stats: Array<Object>, root_dir: string }`
     */
    static A_discoverActiveViscountContexts (arg0_options) {
      //Convert from parameters
      let options = (arg0_options) ? arg0_options : {};

      //Declare local instance variables
      let root_dir = (options.project_root) ? options.project_root : ((fs.existsSync("./histmap/1.data_raw")) ?
        path.resolve(".") : ((typeof __dirname !== "undefined") ? path.resolve(__dirname, "../../..") : path.resolve(".")));
      let config_dir = (typeof __dirname !== "undefined" && fs.existsSync(path.join(__dirname, "config", "centaur.json5"))) ?
        path.join(__dirname, "config") :
        path.join(root_dir, "histmap/3.data_transform/population_Substrata.viscount/config");
      let contexts = [];
      let lock_result;
      let registry = (global.StadesterPartitionIO) ?
        global.StadesterPartitionIO.loadPrecedenceRegistry(options.precedence_config_path) : { projects_by_key: {} };

      //Guard clauses
      if (!fs.existsSync(config_dir)) {
        console.error(`[ViscountSubstrataPipeline] Missing config directory: ${config_dir}`);
        return { contexts: [], lock_stats: [], owner_z_grid: null, root_dir: root_dir };
      }

      //Function body
      if (!options.preserve_subadmin_cache && global.ViscountSubadminScaler && typeof global.ViscountSubadminScaler.clearCaches === "function")
        global.ViscountSubadminScaler.clearCaches();
      let cfg_files = fs.readdirSync(config_dir).filter(function (arg0_f) {
        return (arg0_f.endsWith(".json5") || arg0_f.endsWith(".json")) && !arg0_f.endsWith("_dasymetric_admixture.json5");
      });
      let only_set = (Array.isArray(options.only_projects) && options.only_projects.length > 0) ?
        new Set(options.only_projects.map(function (arg0_k) { return String(arg0_k || "").toUpperCase(); })) : null;
      let owner_z_cache_path = options.owner_z_cache_path ? path.resolve(root_dir, options.owner_z_cache_path) : "";
      let cached_owner_z = null;
      let n_grid_px = 4320*2160;

      if (owner_z_cache_path && fs.existsSync(owner_z_cache_path)) {
        try {
          let buf = fs.readFileSync(owner_z_cache_path);
          if (buf.byteLength === 8 + n_grid_px*2 && buf.toString("ascii", 0, 4) === "OWNZ") {
            let hdr_n = buf.readUInt32LE(4);
            if (hdr_n === n_grid_px) {
              cached_owner_z = {
                owner_z_grid: new Uint8Array(buf.buffer, buf.byteOffset + 8, n_grid_px),
                owner_z_grid_pre1ad: new Uint8Array(buf.buffer, buf.byteOffset + 8 + n_grid_px, n_grid_px)
              };
            }
          }
        } catch (e) {}
      }

      let descriptors = [];
      for (let i = 0; i < cfg_files.length; i++) {
        let abs_cfg = path.join(config_dir, cfg_files[i]);
        try {
          let raw = JSON5.parse(fs.readFileSync(abs_cfg, "utf8"));
          if (!raw || !raw.key || raw.enabled === false) continue;
          let proj_key = String(raw.key).toUpperCase();
          let reg_proj = (registry.projects_by_key && registry.projects_by_key[proj_key]) ? registry.projects_by_key[proj_key] : {};
          descriptors.push({
            ...reg_proj,
            ...raw,
            key: proj_key,
            order: Number(raw.order || reg_proj.order || 1),
            z_priority: Number(raw.z_priority || reg_proj.z_priority || raw.order || reg_proj.order || 1)
          });
        } catch (e) {
          console.error(`[ViscountSubstrataPipeline] Failed to parse config ${abs_cfg}:`, e);
        }
      }

      //Sort strictly descending by z_priority (14 -> 1)
      descriptors.sort(function (arg0_a, arg1_b) {
        return (arg1_b.z_priority || arg1_b.order || 0) - (arg0_a.z_priority || arg0_a.order || 0);
      });

      for (let i = 0; i < descriptors.length; i++) {
        let desc = descriptors[i];
        let manifest_abs = desc.areal_masks_manifest ? path.resolve(root_dir, desc.areal_masks_manifest) : "";
        if (!manifest_abs || !fs.existsSync(manifest_abs)) continue;
        let is_target_proj = (!only_set || only_set.has(desc.key));
        if (cached_owner_z && !is_target_proj) continue;

        let ctx = null;
        if (desc.pipeline_mode === "polaris_russia_delegate" && typeof global.population_Substrata_russia !== "undefined") {
          ctx = global.population_Substrata_russia.A_loadManifestAndMasks({
            config_path: manifest_abs,
            domain_only: !is_target_proj,
            project_root: root_dir,
            ...options
          });
          if (ctx) {
            ctx.key = desc.key;
            ctx.order = desc.order;
            ctx.pipeline_mode = "polaris_russia_delegate";
            ctx.seam_feather_px = desc.seam_feather_px || 24;
            ctx.z_priority = desc.z_priority;
          }
        } else {
          ctx = global.ViscountSubstrataMosaic.loadGenericProjectContext(desc, {
            ...options,
            domain_only: !is_target_proj,
            project_root: root_dir
          });
        }

        if (ctx && ctx.n_valid > 0)
          contexts.push(ctx);
      }

      lock_result = global.ViscountSubstrataMosaic.resolveMultiProjectZIndexLocks(contexts, {
        ...options,
        cached_owner_z: cached_owner_z
      });

      if (owner_z_cache_path && !cached_owner_z && lock_result && lock_result.owner_z_grid && lock_result.owner_z_grid_pre1ad) {
        try {
          let cache_dir = path.dirname(owner_z_cache_path);
          if (!fs.existsSync(cache_dir)) fs.mkdirSync(cache_dir, { recursive: true });
          let out_buf = Buffer.allocUnsafe(8 + n_grid_px*2);
          out_buf.write("OWNZ", 0, 4, "ascii");
          out_buf.writeUInt32LE(n_grid_px, 4);
          Buffer.from(lock_result.owner_z_grid).copy(out_buf, 8);
          Buffer.from(lock_result.owner_z_grid_pre1ad).copy(out_buf, 8 + n_grid_px);
          fs.writeFileSync(owner_z_cache_path, out_buf);
        } catch (e) {}
      }

      if (only_set)
        contexts = contexts.filter(function (arg0_c) { return only_set.has(arg0_c.key); });

      //Return statement
      return {
        contexts: contexts,
        lock_stats: lock_result.stats,
        owner_z_grid: lock_result.owner_z_grid,
        owner_z_grid_pre1ad: lock_result.owner_z_grid_pre1ad || lock_result.owner_z_grid,
        root_dir: root_dir
      };
    }


    /**
     * Step B: Evaluates calibrated substrata mosaics across all active Viscount projects in descending
     * `z_priority` order (`14 -> 1`) and blends exterior border belts one-sidedly onto lower-order regions.
     * @alias ViscountSubstrataPipeline.B_processOrderedProjects
     *
     * @param {Object} arg0_discovery
     * @param {Object} [arg1_options]
     *
     * @returns {Promise<Object>}
     */
    static async B_processOrderedProjects (arg0_discovery, arg1_options) {
      //Convert from parameters
      let discovery = arg0_discovery;
      let options = (arg1_options) ? arg1_options : {};

      //Guard clauses
      if (!discovery || !Array.isArray(discovery.contexts) || discovery.contexts.length === 0)
        return { project_summaries: {} };

      //Declare local instance variables
      let out_folder = (options.output_folder) ? options.output_folder :
        path.join(discovery.root_dir, "histmap/3.data_transform/population_Substrata.outlier_removal/rasters_2.scaled_to_regions");
      let project_summaries = {};

      //Function body
      for (let i = 0; i < discovery.contexts.length; i++) {
        let ctx = discovery.contexts[i];

        if (Array.isArray(options.only_projects) && !options.only_projects.includes(ctx.key)) continue;
        console.log(`[ViscountSubstrataPipeline] Resolving ${ctx.key} (order=${ctx.order}, z_priority=${ctx.z_priority}, active_pixels=${ctx.n_valid}, superseded=${ctx.superseded_pixel_count || 0})...`);

        if (ctx.pipeline_mode === "polaris_russia_delegate" && typeof global.population_Substrata_russia !== "undefined") {
          let rus = global.population_Substrata_russia;
          if (ctx.superseded_pixel_count > 0) {
            //Evaluate POLARIS on the un-superseded residual mask and blend lower-order exterior frontier belt
            let rus_res = await this.runDelegateContextWithLock(ctx, rus, out_folder, options);
            project_summaries[ctx.key] = rus_res;
          } else {
            project_summaries[ctx.key] = await rus.processRasters({
              config_path: path.resolve(discovery.root_dir, "histmap/1.data_raw/population_regional/POLARIS/manifests/polaris_areal_masks.json5"),
              project_root: discovery.root_dir,
              ...options
            });
          }
        } else {
          project_summaries[ctx.key] = await global.ViscountSubstrataMosaic.calibrateAndCompositeGenericProject(ctx, {
            output_folder: out_folder,
            ...options
          });
        }
      }

      //Return statement
      return { project_summaries: project_summaries };
    }


    /**
     * Preserves all calibrated Viscount domains (`14 -> 1` in `z_priority DESC` order) across downstream
     * `rasters_3.scaled_to_global/` and `rasters_4.interpolated_to_GHSL/` rasters.
     * @alias ViscountSubstrataPipeline.E_preserveAllViscountDomainsInGlobalRasters
     *
     * @param {Object} [arg0_options]
     */
    static E_preserveAllViscountDomainsInGlobalRasters (arg0_options) {
      //Convert from parameters
      let options = (arg0_options) ? arg0_options : {};

      //Declare local instance variables
      let discovery = options._viscount_discovery || this.A_discoverActiveViscountContexts(options);
      let root_dir = discovery.root_dir;
      let r2_dir = options.r2_dir || path.join(root_dir, "histmap/3.data_transform/population_Substrata.outlier_removal/rasters_2.scaled_to_regions");
      let r3_dir = options.r3_dir || path.join(root_dir, "histmap/3.data_transform/population_Substrata.outlier_removal/rasters_3.scaled_to_global");
      let r4_dir = options.r4_dir || path.join(root_dir, "histmap/3.data_transform/population_Substrata.outlier_removal/rasters_4.interpolated_to_GHSL");
      let target_years_set = (Array.isArray(options.years) && options.years.length > 0) ?
        new Set(options.years.map(Number)) : null;

      //Guard clauses
      if (!discovery || !discovery.contexts || discovery.contexts.length === 0) return;

      //Function body
      let first_ctx = discovery.contexts[0];
      if (discovery.contexts.length === 1 && first_ctx.key === "POLARIS" && typeof global.population_Substrata_russia !== "undefined") {
        global.population_Substrata_russia.E_preserveDomainInGHSLInterpolatedRasters({
          config_path: path.resolve(root_dir, "histmap/1.data_raw/population_regional/POLARIS/manifests/polaris_areal_masks.json5"),
          project_root: root_dir,
          ...options
        });
        return;
      }

      let allowed_years = (typeof global.landuse_HYDE !== "undefined" && typeof global.landuse_HYDE.getOverlappingYears === "function") ?
        new Set(global.landuse_HYDE.getOverlappingYears(null, { ...options, years: options.years || options.hyde_years })) : null;
      let ghsl_1975_path = path.join(root_dir, "histmap/2.data_cleaning/population_GHSL/cleaned_rasters/GHS_POP_1975.png");
      let ghsl_1975_dv = null;
      let ghsl_1975_png = null;
      if (fs.existsSync(ghsl_1975_path)) {
        ghsl_1975_png = PNG.sync.read(fs.readFileSync(ghsl_1975_path));
        ghsl_1975_dv = new DataView(ghsl_1975_png.data.buffer, ghsl_1975_png.data.byteOffset, ghsl_1975_png.data.byteLength);
      }
      let world_pop_map = (typeof global.population_Global !== "undefined" && typeof global.population_Global.A_getWorldPopulationObject === "function") ?
        global.population_Global.A_getWorldPopulationObject({ years: allowed_years ? Array.from(allowed_years) : undefined }) : null;
      let world_pop_1975 = (world_pop_map && world_pop_map[1975] > 0) ? world_pop_map[1975] : 4065780000;
      let h_helpers = global.ViscountHUResidualHelpers;
      let h_la_cache = new Map();
      let scaler = global.ViscountSubadminScaler;
      let iso_grid = (scaler && typeof scaler.loadIsoCountryGrid === "function") ?
        scaler.loadIsoCountryGrid(root_dir) : null;
      let iso_r2_1974 = null;
      let target_dirs = [r3_dir, r4_dir];
      for (let d = 0; d < target_dirs.length; d++) {
        let t_dir = target_dirs[d];
        let t_src_dir = (t_dir === r4_dir && options.r4_src_dir) ?
          options.r4_src_dir :
          ((t_dir === r3_dir && options.r3_src_dir) ? options.r3_src_dir : t_dir);
        if (!fs.existsSync(t_src_dir)) continue;
        if (!fs.existsSync(t_dir)) fs.mkdirSync(t_dir, { recursive: true });

        let files = fs.readdirSync(t_src_dir).filter(function (arg0_f) {
          let m = arg0_f.match(/^popc_(-?\d+)\.png$/);
          if (!m) return false;
          let fy = parseInt(m[1], 10);
          if (target_years_set && !target_years_set.has(fy)) return false;
          return (!allowed_years || allowed_years.has(fy));
        });
        if (t_dir === r4_dir && !iso_r2_1974 && iso_grid && ghsl_1975_png && fs.existsSync(path.join(r2_dir, "popc_1974.png"))) {
          let r2_74_png = PNG.sync.read(fs.readFileSync(path.join(r2_dir, "popc_1974.png")));
          let r2_74_dv = new DataView(r2_74_png.data.buffer, r2_74_png.data.byteOffset, r2_74_png.data.byteLength);
          let r3_src_dir = options.r3_src_dir || r3_dir;
          let r3_74_path = path.join(r3_src_dir, "popc_1974.png");
          let r3_74_png = fs.existsSync(r3_74_path) ? PNG.sync.read(fs.readFileSync(r3_74_path)) : r2_74_png;
          let r3_74_dv = new DataView(r3_74_png.data.buffer, r3_74_png.data.byteOffset, r3_74_png.data.byteLength);
          let total_px_74 = r2_74_png.width*r2_74_png.height;
          let visc_74 = new Uint8Array(total_px_74);

          iso_r2_1974 = new Map();
          for (let i = 0; i < discovery.contexts.length; i++) {
            let ctx = discovery.contexts[i];
            let active_v_mask = ctx.active_v_post1ad;
            for (let x = 0; x < ctx.valid_indices.length; x++) {
              if (active_v_mask && active_v_mask[x] === 0) continue;
              let idx = ctx.valid_indices[x];
              visc_74[idx] = 1;
              let v74 = global.ViscountSubstrataMosaic.readPositiveFloat32(r2_74_png.data, r2_74_dv, idx*4);
              if (v74 > 0) {
                let iso_id = iso_grid[idx];
                iso_r2_1974.set(iso_id, (iso_r2_1974.get(iso_id) || 0) + v74);
              }
            }
          }
          for (let idx = 0; idx < total_px_74; idx++) {
            if (visc_74[idx] === 1) continue;
            let v74 = global.ViscountSubstrataMosaic.readPositiveFloat32(r3_74_png.data, r3_74_dv, idx*4);
            if (v74 > 0) {
              let iso_id = iso_grid[idx];
              iso_r2_1974.set(iso_id, (iso_r2_1974.get(iso_id) || 0) + v74);
            }
          }
        }
        for (let f = 0; f < files.length; f++) {
          let fm = files[f].match(/^popc_(-?\d+)\.png$/);
          let yr = fm ? parseInt(fm[1], 10) : 0;
          if (t_dir === r4_dir && yr >= 1975) continue; //1975-2026 r4 is authoritative verbatim/UN-WPP-adjusted GHS-POP
          let r2_path = path.join(r2_dir, files[f]);
          let src_file_path = path.join(t_src_dir, files[f]);
          let dst_path = path.join(t_dir, files[f]);
          if (!fs.existsSync(r2_path) || !fs.existsSync(src_file_path)) continue;

          let r2_png = PNG.sync.read(fs.readFileSync(r2_path));
          let dst_png = PNG.sync.read(fs.readFileSync(src_file_path));
          let r2_dv = new DataView(r2_png.data.buffer, r2_png.data.byteOffset, r2_png.data.byteLength);
          let dst_dv = new DataView(dst_png.data.buffer, dst_png.data.byteOffset, dst_png.data.byteLength);
          let use_c1_lin = Boolean(t_dir === r4_dir && yr >= 1950 && yr < 1975 && ghsl_1975_png && ghsl_1975_dv);
          let r3_src_dir = options.r3_src_dir || r3_dir;
          let r3_path = path.join(r3_src_dir, files[f]);
          let r3_png = (use_c1_lin && fs.existsSync(r3_path)) ? PNG.sync.read(fs.readFileSync(r3_path)) : r2_png;
          let r3_dv = new DataView(r3_png.data.buffer, r3_png.data.byteOffset, r3_png.data.byteLength);
          let t_ghsl = use_c1_lin ? ((yr - 1950)/25.0) : 0;
          let w_ghsl = use_c1_lin ? (t_ghsl*t_ghsl*(3.0 - 2.0*t_ghsl)) : 0;
          let yr_global_ratio = (use_c1_lin && world_pop_map && world_pop_map[yr] > 0) ? (world_pop_map[yr]/world_pop_1975) : 1.0;

          let total_px_dst = dst_png.width*dst_png.height;
          let owner_ctx_idx = use_c1_lin ? new Int16Array(total_px_dst).fill(-1) : null;
          let visc_written = use_c1_lin ? new Uint8Array(total_px_dst) : null;

          if (!use_c1_lin) {
            for (let i = 0; i < discovery.contexts.length; i++) {
              let ctx = discovery.contexts[i];
              let active_v_mask = (yr <= 0 && ctx.active_v_pre1ad) ? ctx.active_v_pre1ad : ctx.active_v_post1ad;
              for (let x = 0; x < ctx.valid_indices.length; x++) {
                if (active_v_mask && active_v_mask[x] === 0) continue;
                let idx = ctx.valid_indices[x];
                let p4 = idx*4;
                let val = global.ViscountSubstrataMosaic.readPositiveFloat32(r2_png.data, r2_dv, p4);

                if (val > 0) {
                  dst_dv.setFloat32(p4, val, false);
                } else {
                  dst_png.data[p4] = 0;
                  dst_png.data[p4 + 1] = 0;
                  dst_png.data[p4 + 2] = 0;
                  dst_png.data[p4 + 3] = 0;
                }
              }
            }
          } else {
            let r2_ref = new Float32Array(total_px_dst);
            let target_f = new Float32Array(total_px_dst);
            let blend_f = new Float32Array(total_px_dst);
            let iso_r2_cur = iso_grid ? new Map() : null;
            let omw_lin = 1.0 - w_ghsl;

            for (let i = 0; i < discovery.contexts.length; i++) {
              let ctx = discovery.contexts[i];
              let active_v_mask = (yr <= 0 && ctx.active_v_pre1ad) ? ctx.active_v_pre1ad : ctx.active_v_post1ad;
              for (let x = 0; x < ctx.valid_indices.length; x++) {
                if (active_v_mask && active_v_mask[x] === 0) continue;
                let idx = ctx.valid_indices[x];
                let val_r2 = global.ViscountSubstrataMosaic.readPositiveFloat32(r2_png.data, r2_dv, idx*4);

                r2_ref[idx] = val_r2;
                owner_ctx_idx[idx] = i;
                visc_written[idx] = 1;
                if (iso_r2_cur && val_r2 > 0) {
                  let iso_id = iso_grid[idx];
                  iso_r2_cur.set(iso_id, (iso_r2_cur.get(iso_id) || 0) + val_r2);
                }
              }
            }
            for (let idx = 0; idx < total_px_dst; idx++) {
              if (visc_written[idx] === 1) continue;
              let cur_v = global.ViscountSubstrataMosaic.readPositiveFloat32(r3_png.data, r3_dv, idx*4);
              if (cur_v > 0) {
                r2_ref[idx] = cur_v;
                if (iso_r2_cur) {
                  let iso_id = iso_grid[idx];
                  iso_r2_cur.set(iso_id, (iso_r2_cur.get(iso_id) || 0) + cur_v);
                }
              }
            }
            for (let idx = 0; idx < total_px_dst; idx++) {
              let p4 = idx*4;
              let raw_g75 = global.ViscountSubstrataMosaic.readPositiveFloat32(ghsl_1975_png.data, ghsl_1975_dv, p4);
              if (r2_ref[idx] <= 0 && raw_g75 <= 0) continue;
              let iso_id = iso_grid ? iso_grid[idx] : 0;
              let cur_iso = (iso_id > 0 && iso_r2_cur) ? (iso_r2_cur.get(iso_id) || 0) : 0;
              let ref_iso = (iso_id > 0 && iso_r2_1974) ? (iso_r2_1974.get(iso_id) || 0) : 0;
              let rel_ratio = (cur_iso > 0 && ref_iso > 0) ? (cur_iso/ref_iso) : yr_global_ratio;
              let g75_yr = raw_g75*rel_ratio;
              let tv = omw_lin*r2_ref[idx] + w_ghsl*g75_yr;

              target_f[idx] = tv;
              blend_f[idx] = tv;
            }

            //Zero out Hollinger non-land cells when unattested in r2 before sequential areal scaling
            if (h_helpers && typeof h_helpers.loadHollingerLandAreaGlobal === "function") {
              if (h_la_cache.size > 4) h_la_cache.clear();
              let h_la_pre = h_helpers.loadHollingerLandAreaGlobal(root_dir, yr, h_la_cache);
              if (h_la_pre) {
                for (let idx = 0; idx < total_px_dst; idx++) {
                  if (h_la_pre[idx] < 0 && r2_ref[idx] <= 0) {
                    target_f[idx] = 0;
                    blend_f[idx] = 0;
                  }
                }
              }
            }

            //Linear sequential multiplicative areal scaling: ADM3 -> ADM2 -> ADM1 -> ISO3/Chapter (convex bracketing < 1975 AD, no pixel claiming)
            if (scaler && (typeof scaler.B_loadSubadminBracketingPartitionsForYear === "function" || typeof scaler.B_loadSubadminHierarchyForYear === "function")) {
              let applySubadminPartitionSnaps = function (arg0_snaps_by_ctx, arg1_out_arr) {
                let seq_lvls = [3, 2, 1];

                for (let l_i = 0; l_i < seq_lvls.length; l_i++) {
                  let req_lvl = seq_lvls[l_i];

                  for (let c_i = 0; c_i < discovery.contexts.length; c_i++) {
                    let ctx = discovery.contexts[c_i];
                    let snaps = arg0_snaps_by_ctx[c_i];
                    let active_v_mask = (yr <= 0 && ctx.active_v_pre1ad) ? ctx.active_v_pre1ad : ctx.active_v_post1ad;
                    if (!snaps || snaps.length === 0) continue;

                    for (let s_i = 0; s_i < snaps.length; s_i++) {
                      let snap = snaps[s_i];
                      if (Number(snap.adm_level) !== req_lvl) continue;

                      snap.unit_by_id.forEach(function (arg0_u, arg1_uid) {
                        let u = arg0_u;
                        let raw_px = snap.unit_pixels.get(arg1_uid) || [];
                        if (!u || raw_px.length === 0) return;
                        if (typeof scaler.isUnitPopulationScalable === "function" && !scaler.isUnitPopulationScalable(u)) return;

                        let by_iso = new Map();
                        for (let k = 0; k < raw_px.length; k++) {
                          let px = raw_px[k];
                          let v_idx = ctx.pixel_to_valid[px];
                          if (v_idx < 0) continue;
                          if (active_v_mask && active_v_mask[v_idx] === 0) continue;
                          let iso_k = iso_grid ? iso_grid[px] : 0;
                          let grp = by_iso.get(iso_k);
                          if (!grp) { grp = []; by_iso.set(iso_k, grp); }
                          grp.push(px);
                        }

                        by_iso.forEach(function (arg0_pxs) {
                          let pxs = arg0_pxs;
                          let t_m = 0;
                          let s_m = 0;

                          for (let k = 0; k < pxs.length; k++) {
                            let px = pxs[k];
                            t_m += target_f[px];
                            s_m += arg1_out_arr[px];
                          }
                          if (t_m <= 0) {
                            for (let k = 0; k < pxs.length; k++) arg1_out_arr[pxs[k]] = 0;
                          } else if (s_m > 0) {
                            let sc = t_m/s_m;
                            for (let k = 0; k < pxs.length; k++) arg1_out_arr[pxs[k]] *= sc;
                          } else {
                            for (let k = 0; k < pxs.length; k++) arg1_out_arr[pxs[k]] = target_f[pxs[k]];
                          }
                        });
                      });
                    }
                  }
                }
              };

              let any_br = false;
              let chosen_w = 0;
              let snaps_a_by_ctx = new Array(discovery.contexts.length);
              let snaps_b_by_ctx = new Array(discovery.contexts.length);

              for (let c_i = 0; c_i < discovery.contexts.length; c_i++) {
                let pdir = scaler.resolveProjectDirFromContext(discovery.contexts[c_i]);
                if (typeof scaler.B_loadSubadminBracketingPartitionsForYear === "function") {
                  let part = scaler.B_loadSubadminBracketingPartitionsForYear(pdir, yr);
                  snaps_a_by_ctx[c_i] = part.snaps_a || [];
                  snaps_b_by_ctx[c_i] = part.snaps_b || [];
                  if (part.is_bracketed && part.w > 0 && part.w < 1 && !any_br) {
                    any_br = true;
                    chosen_w = part.w;
                  }
                } else {
                  let fallback_s = scaler.B_loadSubadminBoundaryHierarchyForYear(pdir, yr);
                  snaps_a_by_ctx[c_i] = fallback_s;
                  snaps_b_by_ctx[c_i] = fallback_s;
                }
              }

              if (any_br && chosen_w > 0 && chosen_w < 1) {
                let blend_a = Float32Array.from(blend_f);
                let blend_b = Float32Array.from(blend_f);
                let omw_e = 1.0 - chosen_w;

                applySubadminPartitionSnaps(snaps_a_by_ctx, blend_a);
                applySubadminPartitionSnaps(snaps_b_by_ctx, blend_b);
                for (let idx = 0; idx < total_px_dst; idx++)
                  blend_f[idx] = omw_e*blend_a[idx] + chosen_w*blend_b[idx];
              } else {
                applySubadminPartitionSnaps(snaps_a_by_ctx, blend_f);
              }
            }

            //Pass 4: Coarser ISO3 / Chapter multiplicative conservation
            let coarse_t = new Map();
            let coarse_s = new Map();
            let coarse_px = new Map();

            for (let idx = 0; idx < total_px_dst; idx++) {
              if (target_f[idx] <= 0 && blend_f[idx] <= 0) continue;
              let iso_id = iso_grid ? iso_grid[idx] : 0;
              let gid = (iso_id > 0) ? iso_id : ((owner_ctx_idx[idx] >= 0) ? (1000000 + owner_ctx_idx[idx]) : 2000000);
              coarse_t.set(gid, (coarse_t.get(gid) || 0) + target_f[idx]);
              coarse_s.set(gid, (coarse_s.get(gid) || 0) + blend_f[idx]);
              let lst = coarse_px.get(gid);
              if (!lst) { lst = []; coarse_px.set(gid, lst); }
              lst.push(idx);
            }
            coarse_px.forEach(function (arg0_pxs, arg1_gid) {
              let pxs = arg0_pxs;
              let t_c = coarse_t.get(arg1_gid) || 0;
              let s_c = coarse_s.get(arg1_gid) || 0;

              if (t_c <= 0) {
                for (let k = 0; k < pxs.length; k++) blend_f[pxs[k]] = 0;
              } else if (s_c > 0) {
                let sc = t_c/s_c;
                for (let k = 0; k < pxs.length; k++) blend_f[pxs[k]] *= sc;
              } else {
                for (let k = 0; k < pxs.length; k++) blend_f[pxs[k]] = target_f[pxs[k]];
              }
            });

            for (let idx = 0; idx < total_px_dst; idx++) {
              let bv = blend_f[idx];
              let p4 = idx*4;

              if (bv > 0) {
                dst_dv.setFloat32(p4, bv, false);
              } else {
                dst_png.data[p4] = 0;
                dst_png.data[p4 + 1] = 0;
                dst_png.data[p4 + 2] = 0;
                dst_png.data[p4 + 3] = 0;
              }
            }
          }
          if (t_dir === r4_dir && yr < 1975 && !use_c1_lin && h_helpers && typeof h_helpers.loadHollingerLandAreaGlobal === "function") {
            if (h_la_cache.size > 4) h_la_cache.clear();
            let h_la_grid = h_helpers.loadHollingerLandAreaGlobal(root_dir, yr, h_la_cache);
            if (h_la_grid) {
              let total_px = dst_png.width*dst_png.height;
              for (let idx = 0; idx < total_px; idx++) {
                if (h_la_grid[idx] > 0) continue;
                let p4 = idx*4;
                if ((dst_png.data[p4] | dst_png.data[p4 + 1] | dst_png.data[p4 + 2] | dst_png.data[p4 + 3]) === 0) continue;
                let r2_val = global.ViscountSubstrataMosaic.readPositiveFloat32(r2_png.data, r2_dv, p4);
                if (r2_val <= 0) {
                  dst_png.data[p4] = 0;
                  dst_png.data[p4 + 1] = 0;
                  dst_png.data[p4 + 2] = 0;
                  dst_png.data[p4 + 3] = 0;
                }
              }
            }
          }
          fs.writeFileSync(dst_path, PNG.sync.write(dst_png, { colorType: 6, deflateLevel: 1, filterType: 0 }));
        }
      }
    }


    /**
     * Master pipeline entry point executed by `population_Substrata_outlier_removal`.
     * @alias ViscountSubstrataPipeline.processRasters
     *
     * @param {Object} [arg0_options]
     *
     * @returns {Promise<Object>}
     */
    static async processRasters (arg0_options) {
      //Convert from parameters
      let options = (arg0_options) ? arg0_options : {};

      //Declare local instance variables
      let discovery = this.A_discoverActiveViscountContexts(options);

      //Function body
      if (global.GeoPNG && typeof GeoPNG.applyBackgroundProcessPriority === "function") GeoPNG.applyBackgroundProcessPriority();
      options._viscount_discovery = discovery;

      //Return statement
      return await this.B_processOrderedProjects(discovery, options);
    }


    /**
     * Helper executing the `POLARIS` (`population_Substrata_russia`) delegate on a `z-index`-locked residual mask,
     * applying one-sided $C^1$ seam feathering along any frontier shared with higher-order Viscount neighbours.
     * @alias ViscountSubstrataPipeline.runDelegateContextWithLock
     *
     * @param {Object} arg0_context
     * @param {Object} arg1_rus_module
     * @param {string} arg2_out_folder
     * @param {Object} [arg3_options]
     *
     * @returns {Promise<Object>}
     */
    static async runDelegateContextWithLock (arg0_context, arg1_rus_module, arg2_out_folder, arg3_options) {
      //Convert from parameters
      let ctx = arg0_context;
      let rus = arg1_rus_module;
      let out_folder = arg2_out_folder;
      let options = (arg3_options) ? arg3_options : {};

      //Declare local instance variables
      let active_zones_series = [];
      let base_rural_series = [];
      let calibrated_series = [];
      let chapter_id_series = [];
      let h_helpers = global.ViscountHUResidualHelpers || null;
      let h_la_cache = new Map();
      let pre_subadmin_series = [];
      let prev_mosaic_rural = null;
      let subadmin_applied_flags = [];
      let subadmin_cov_series = [];
      let hyde_years = (typeof global.landuse_HYDE !== "undefined" && typeof global.landuse_HYDE.getOverlappingYears === "function") ?
        global.landuse_HYDE.getOverlappingYears(null, { ...options, years: options.years || options.hyde_years }) :
        ((options.years || options.hyde_years || ((global.config?.defines?.NWM?.years) ? config.defines.NWM.years : ctx.hyde_years)).slice().sort((a, b) => a - b));
      if (hyde_years.length === 0) return { elapsed_seconds: 0, year_summaries: {} };
      let start_ms = Date.now();
      let subadmin_year_stats = {};
      let urban_series = [];
      let year_summaries = {};
      let zone_targets_series = [];

      //Function body (Pass 1: verbatim kriging priors -> Pass 2: chapter calibration)
      let raw_mosaic_series = new Array(hyde_years.length).fill(null);
      let raw_urban_series = new Array(hyde_years.length).fill(null);
      for (let i = 0; i < hyde_years.length; i++) {
        let yr = hyde_years[i];
        let urban_valid = (yr >= 1975) ? new Float32Array(ctx.n_valid) : rus.loadUrbanValidForYear(ctx, yr);
        let mosaic_valid = rus.B_mosaicKrigedSubstrataForYear(ctx, yr, urban_valid);

        raw_mosaic_series[i] = mosaic_valid;
        raw_urban_series[i] = urban_valid;
      }

      for (let i = 0; i < hyde_years.length; i++) {
        let yr = hyde_years[i];
        let mosaic_valid = raw_mosaic_series[i];
        let urban_valid = raw_urban_series[i];
        raw_mosaic_series[i] = null;
        raw_urban_series[i] = null;
        if (yr >= 1975) {
          //1975-2020: verbatim GHS-POP override; 2021-2026: UN WPP 2024 country-adjusted GHS-POP
          active_zones_series.push(new Int32Array(ctx.n_valid).fill(-1));
          base_rural_series.push(null);
          calibrated_series.push(mosaic_valid);
          chapter_id_series.push(null);
          pre_subadmin_series.push(null);
          subadmin_applied_flags.push(0);
          subadmin_cov_series.push(null);
          urban_series.push(urban_valid);
          zone_targets_series.push([]);
          continue;
        }
        let base_copy = Float32Array.from(mosaic_valid);
        let cal_obj = rus.C_computeCalibratedFieldForYear(ctx, mosaic_valid, yr, urban_valid);

        active_zones_series.push(cal_obj.active_zone_of_v || null);
        base_rural_series.push(base_copy);
        calibrated_series.push(cal_obj.calibrated_rural);
        chapter_id_series.push(cal_obj.chapter_sig_of_v || null);
        pre_subadmin_series.push(null);
        subadmin_applied_flags.push(-1);
        subadmin_cov_series.push(null);
        urban_series.push(urban_valid);
        zone_targets_series.push(cal_obj.zone_targets || []);
      }

      //Pass 1b: Fill uncovered temporal chapter gaps (e.g. Pechora/N Russia <= 0 AD before migration_period)
      //and smooth ahistorical POLARIS chapter handoffs (700->800, 1000->1100, 1200->1400, 1600->1730, 1810->1820)
      if (global.ViscountSubstrataMosaic && typeof global.ViscountSubstrataMosaic.interpolateUncoveredTemporalGaps === "function") {
        global.ViscountSubstrataMosaic.interpolateUncoveredTemporalGaps(
          ctx,
          hyde_years,
          base_rural_series,
          calibrated_series,
          active_zones_series
        );
      }
      base_rural_series = null;
      chapter_id_series = null;

      //Pass 2: Apply top-down normalised subadmin scaling across all pre-1975 years
      let pre_sub_zone_series = new Array(hyde_years.length).fill(null);
      for (let i = 0; i < hyde_years.length; i++) {
        let yr = hyde_years[i];
        if (yr >= 1975 || !calibrated_series[i]) continue;
        let pre_sub_copy = Float32Array.from(calibrated_series[i]);
        let sub_res = null;

        pre_sub_zone_series[i] = active_zones_series[i] ? Int32Array.from(active_zones_series[i]) : null;
        pre_subadmin_series[i] = pre_sub_copy;
        if (global.ViscountSubadminScaler) {
          sub_res = global.ViscountSubadminScaler.C_applyPycnophylacticScalingForYear(
            ctx,
            yr,
            calibrated_series[i],
            urban_series[i],
            active_zones_series[i],
            null,
            zone_targets_series[i],
            { base_rural: pre_sub_copy, is_ghsl_era: false }
          );
          if (sub_res && sub_res.applied && sub_res.scaled_units > 0)
            subadmin_year_stats[yr] = sub_res;
        }
        subadmin_applied_flags[i] = (sub_res && sub_res.applied && sub_res.scaled_units > 0) ? (sub_res.finest_split_level || 0) : -1;
        subadmin_cov_series[i] = (sub_res && sub_res.cov_lvl) ? sub_res.cov_lvl : null;
      }

      if (global.ViscountSubadminScaler && typeof global.ViscountSubadminScaler.C2_interpolateSubadminAcrossSparseGaps === "function") {
        global.ViscountSubadminScaler.C2_interpolateSubadminAcrossSparseGaps(
          ctx,
          hyde_years,
          pre_subadmin_series,
          calibrated_series,
          active_zones_series,
          subadmin_applied_flags,
          subadmin_cov_series
        );
      }
      pre_sub_zone_series = null;
      subadmin_cov_series = null;
      pre_subadmin_series = null;

      //Discrete scanline areal scaling preserves 100% of within-unit spatial variance (zero temporal/interior blur)
      let temporally_smoothed = calibrated_series;

      if (!fs.existsSync(out_folder)) fs.mkdirSync(out_folder, { recursive: true });
      for (let t = 0; t < hyde_years.length; t++) {
        let yr = hyde_years[t];
        let dst_path = path.join(out_folder, `popc_${yr}.png`);
        let fallback_path = path.join(ctx.root_dir, "histmap/3.data_transform/population_Substrata.outlier_removal/rasters_outliers_removed", `popc_${yr}.png`);
        let src_path = fs.existsSync(dst_path) ? dst_path : (fs.existsSync(fallback_path) ? fallback_path : null);
        if (!src_path) continue;

        let az_t = active_zones_series[t];
        let base_png = PNG.sync.read(fs.readFileSync(src_path));
        let base_dv = new DataView(base_png.data.buffer, base_png.data.byteOffset, base_png.data.byteLength);
        let cal_arr = temporally_smoothed[t];
        let comb_arr = new Float32Array(ctx.n_valid);
        let sum_val = 0;
        let u_arr = urban_series[t];
        let zt_t = zone_targets_series[t] || [];

        for (let i = 0; i < ctx.n_valid; i++) {
          let r_v = (cal_arr[i] > 0) ? cal_arr[i] : 0;
          let zid = (az_t) ? az_t[i] : -1;
          let zt = (zid >= 0) ? zt_t[zid] : null;

          if (zt && zt.is_subadmin) {
            let u_sc = Number.isFinite(zt.settled_scale) ? zt.settled_scale : 1.0;

            comb_arr[i] = (zt.target_pop === 0) ? 0 : ((yr >= 1975) ? r_v : (r_v + u_arr[i]*u_sc));
          } else {
            comb_arr[i] = (yr <= 0) ? Math.max(r_v, u_arr[i]) : r_v;
          }
        }

        if (yr < 1975) {
          let pinhole_touched_zones = new Set();

          for (let ph_pass = 0; ph_pass < 2; ph_pass++) {
            let ph_updates = [];

            for (let i = 0; i < ctx.n_valid; i++) {
              let zid = az_t ? az_t[i] : -1;
              let zt = (zid >= 0) ? zt_t[zid] : null;
              let g = ctx.valid_indices[i];
              let cy = Math.floor(g/ctx.width);
              let cx = g % ctx.width;

              if (comb_arr[i] > 0 || (zt && zt.target_pop === 0) || cy <= 0 || cy >= ctx.height - 1) continue;
              let acc = 0;
              let cnt = 0;

              for (let dy = -1; dy <= 1; dy++) {
                for (let dx = -1; dx <= 1; dx++) {
                  if (dx === 0 && dy === 0) continue;
                  let nv = ctx.pixel_to_valid[(cy + dy)*ctx.width + ((cx + dx + ctx.width) % ctx.width)];

                  if (nv >= 0 && comb_arr[nv] > 4.0) {
                    acc += comb_arr[nv];
                    cnt++;
                  }
                }
              }
              if (cnt === 8) ph_updates.push([i, 0.85*(acc/8.0)]);
            }
            for (let p = 0; p < ph_updates.length; p++) {
              let p_v = ph_updates[p][0];
              let p_z = az_t ? az_t[p_v] : -1;

              comb_arr[p_v] = ph_updates[p][1];
              if (p_z >= 0) pinhole_touched_zones.add(p_z);
            }
          }
          if (pinhole_touched_zones.size > 0 && global.ViscountSubstrataMosaic && typeof global.ViscountSubstrataMosaic.conserveZoneTargetsUniformScanline === "function")
            global.ViscountSubstrataMosaic.conserveZoneTargetsUniformScanline(comb_arr, az_t, zt_t, pinhole_touched_zones);
        }

        for (let i = 0; i < ctx.n_valid; i++) {
          let idx = ctx.valid_indices[i];
          let p4 = idx*4;
          let val = comb_arr[i];

          if (val > 0) {
            base_dv.setFloat32(p4, val, false);
            sum_val += val;
          } else {
            base_png.data[p4] = 0;
            base_png.data[p4 + 1] = 0;
            base_png.data[p4 + 2] = 0;
            base_png.data[p4 + 3] = 0;
          }
        }

        if (yr < 1975)
          global.ViscountSubstrataMosaic.applyOneSidedSeamBlend(ctx, base_png.data, base_dv, { ...options, year: yr });
        fs.writeFileSync(dst_path, PNG.sync.write(base_png, { colorType: 6, deflateLevel: 1, filterType: 0 }));
        year_summaries[yr] = { combined: Math.round(sum_val) };
      }

      if (
        global.ViscountSubadminScaler &&
        typeof global.ViscountSubadminScaler.F_writeMassConservationAudit === "function" &&
        Object.keys(subadmin_year_stats).length > 0
      ) {
        global.ViscountSubadminScaler.F_writeMassConservationAudit(
          path.join(ctx.root_dir, "histmap/1.data_raw/population_regional/POLARIS"),
          subadmin_year_stats
        );
      }

      //Return statement
      return {
        elapsed_seconds: Number(((Date.now() - start_ms)/1000).toFixed(2)),
        year_summaries: year_summaries
      };
    }
  };
}

if (typeof module !== "undefined" && module.exports)
  module.exports = { ViscountSubstrataPipeline: global.ViscountSubstrataPipeline };
