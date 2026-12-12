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
      if (global.ViscountSubadminScaler && typeof global.ViscountSubadminScaler.clearCaches === "function")
        global.ViscountSubadminScaler.clearCaches();
      let cfg_files = fs.readdirSync(config_dir).filter(function (arg0_f) {
        return (arg0_f.endsWith(".json5") || arg0_f.endsWith(".json")) && !arg0_f.endsWith("_dasymetric_admixture.json5");
      });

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

        let ctx = null;
        if (desc.pipeline_mode === "polaris_russia_delegate" && typeof global.population_Substrata_russia !== "undefined") {
          ctx = global.population_Substrata_russia.A_loadManifestAndMasks({
            config_path: manifest_abs,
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
            project_root: root_dir,
            ...options
          });
        }

        if (ctx && ctx.n_valid > 0)
          contexts.push(ctx);
      }

      lock_result = global.ViscountSubstrataMosaic.resolveMultiProjectZIndexLocks(contexts, options);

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
          project_summaries[ctx.key] = global.ViscountSubstrataMosaic.calibrateAndCompositeGenericProject(ctx, {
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
      let r2_dir = path.join(root_dir, "histmap/3.data_transform/population_Substrata.outlier_removal/rasters_2.scaled_to_regions");
      let r3_dir = path.join(root_dir, "histmap/3.data_transform/population_Substrata.outlier_removal/rasters_3.scaled_to_global");
      let r4_dir = path.join(root_dir, "histmap/3.data_transform/population_Substrata.outlier_removal/rasters_4.interpolated_to_GHSL");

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
      let target_dirs = [r3_dir, r4_dir];
      for (let d = 0; d < target_dirs.length; d++) {
        let t_dir = target_dirs[d];
        if (!fs.existsSync(t_dir)) continue;

        let files = fs.readdirSync(t_dir).filter(function (arg0_f) {
          let m = arg0_f.match(/^popc_(-?\d+)\.png$/);
          if (!m) return false;
          return (!allowed_years || allowed_years.has(parseInt(m[1])));
        });
        for (let f = 0; f < files.length; f++) {
          let fm = files[f].match(/^popc_(-?\d+)\.png$/);
          let yr = fm ? parseInt(fm[1], 10) : 0;
          if (t_dir === r4_dir && yr >= 1975) continue; //1975-2026 r4 is authoritative verbatim/UN-WPP-adjusted GHS-POP
          let r2_path = path.join(r2_dir, files[f]);
          let dst_path = path.join(t_dir, files[f]);
          if (!fs.existsSync(r2_path)) continue;

          let r2_png = PNG.sync.read(fs.readFileSync(r2_path));
          let dst_png = PNG.sync.read(fs.readFileSync(dst_path));
          let r2_dv = new DataView(r2_png.data.buffer, r2_png.data.byteOffset, r2_png.data.byteLength);
          let dst_dv = new DataView(dst_png.data.buffer, dst_png.data.byteOffset, dst_png.data.byteLength);
          let use_c1_homotopy = Boolean(t_dir === r4_dir && yr >= 1950 && yr < 1975 && ghsl_1975_png && ghsl_1975_dv);
          let s_hom = use_c1_homotopy ? ((yr - 1950)/25.0) : 0;
          let w_ghsl = use_c1_homotopy ? s_hom : 0;
          let yr_global_ratio = (use_c1_homotopy && world_pop_map && world_pop_map[yr] > 0) ? (world_pop_map[yr]/world_pop_1975) : 1.0;

          let total_px_dst = dst_png.width*dst_png.height;
          let visc_written = use_c1_homotopy ? new Uint8Array(total_px_dst) : null;

          for (let i = 0; i < discovery.contexts.length; i++) {
            let ctx = discovery.contexts[i];
            let active_v_mask = (yr <= 0 && ctx.active_v_pre1ad) ? ctx.active_v_pre1ad : ctx.active_v_post1ad;
            for (let x = 0; x < ctx.valid_indices.length; x++) {
              if (active_v_mask && active_v_mask[x] === 0) continue;
              let idx = ctx.valid_indices[x];
              let p4 = idx*4;
              let val = global.ViscountSubstrataMosaic.readPositiveFloat32(r2_png.data, r2_dv, p4);

              if (use_c1_homotopy) {
                let g75 = global.ViscountSubstrataMosaic.readPositiveFloat32(ghsl_1975_png.data, ghsl_1975_dv, p4)*yr_global_ratio;
                val = global.ViscountSubstrataMosaic.geomBlendZero(val, g75, w_ghsl);
                visc_written[idx] = 1;
              }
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
          //Blend coastal/archipelago pixels outside Viscount valid_indices smoothly into GHS_POP_1975
          //using the same geometric log homotopy so island coastlines never pop in at 1974->1975
          if (use_c1_homotopy && visc_written) {
            for (let idx = 0; idx < total_px_dst; idx++) {
              if (visc_written[idx] === 1) continue;
              let p4 = idx*4;
              let cur_v = global.ViscountSubstrataMosaic.readPositiveFloat32(dst_png.data, dst_dv, p4);
              let g75 = global.ViscountSubstrataMosaic.readPositiveFloat32(ghsl_1975_png.data, ghsl_1975_dv, p4)*yr_global_ratio;
              if (cur_v <= 0 && g75 <= 0) continue;
              let bv = global.ViscountSubstrataMosaic.geomBlendZero(cur_v, g75, w_ghsl);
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
          if (t_dir === r4_dir && yr < 1975 && h_helpers && typeof h_helpers.loadHollingerLandAreaGlobal === "function") {
            if (h_la_cache.size > 4) h_la_cache.clear();
            let h_la_grid = h_helpers.loadHollingerLandAreaGlobal(root_dir, yr, h_la_cache);
            if (h_la_grid) {
              let total_px = dst_png.width*dst_png.height;
              for (let idx = 0; idx < total_px; idx++) {
                //During 1950..1974 C1 GHSL homotopy, only mask out negative inland-lake/glacier cells so
                //coastal GHSL pixels ramp smoothly into 1975 rather than popping in at 1974->1975
                if (use_c1_homotopy ? (h_la_grid[idx] >= 0) : (h_la_grid[idx] > 0)) continue;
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
      let regime_anchors = (global.ViscountSubstrataMosaic && typeof global.ViscountSubstrataMosaic.detectAndLoadKrigingRegimeAnchors === "function") ?
        global.ViscountSubstrataMosaic.detectAndLoadKrigingRegimeAnchors(ctx, hyde_years, {
          custom_loader: function (arg0_target_yr) {
            return rus.B_mosaicKrigedSubstrataForYear(ctx, arg0_target_yr);
          }
        }) : [];
      let start_ms = Date.now();
      let subadmin_year_stats = {};
      let urban_series = [];
      let year_summaries = {};
      let zone_targets_series = [];

      //Function body (Pass 1: kriging prior continuity + raw prior smoothing -> Pass 2: chapter calibration)
      let raw_mosaic_series = new Array(hyde_years.length).fill(null);
      let raw_urban_series = new Array(hyde_years.length).fill(null);
      for (let i = 0; i < hyde_years.length; i++) {
        let yr = hyde_years[i];
        let urban_valid = (yr >= 1975) ? new Float32Array(ctx.n_valid) : rus.loadUrbanValidForYear(ctx, yr);
        let mosaic_valid = rus.B_mosaicKrigedSubstrataForYear(ctx, yr, urban_valid);
        if (yr >= 1975) {
          raw_mosaic_series[i] = mosaic_valid;
          raw_urban_series[i] = urban_valid;
          prev_mosaic_rural = null;
          continue;
        }
        //Pre-1975 kriged spatial prior regime homotopy + continuity guard (eliminates 1790->1800 & millennial anchor voids in POLARIS)
        if (h_la_cache.size > 4) h_la_cache.clear();
        let h_la_cur = (h_helpers && typeof h_helpers.loadHollingerLandAreaGlobal === "function") ?
          h_helpers.loadHollingerLandAreaGlobal(ctx.root_dir, yr, h_la_cache) : null;

        if (regime_anchors && regime_anchors.length > 0 && global.ViscountSubstrataMosaic && typeof global.ViscountSubstrataMosaic.applyKrigingRegimePriorHomotopy === "function")
          global.ViscountSubstrataMosaic.applyKrigingRegimePriorHomotopy(ctx, yr, mosaic_valid, regime_anchors, h_la_cur);

        let is_contraction_homotopy = Boolean(regime_anchors && regime_anchors.some((a) => a && yr > a.start_yr && yr < a.end_yr && a.end_yr >= 1910));
        if (!is_contraction_homotopy && yr <= 1900 && prev_mosaic_rural && prev_mosaic_rural.length === ctx.n_valid) {
          let retain_w = (yr <= 0) ? 0.94 : 0.85;
          for (let x = 0; x < ctx.n_valid; x++) {
            let idx = ctx.valid_indices[x];
            let prev_v = prev_mosaic_rural[x];
            if (mosaic_valid[x] <= 0 && prev_v > 0 && (!h_la_cur || h_la_cur[idx] > 0)) {
              mosaic_valid[x] = retain_w*prev_v;
            } else if (yr >= 1800 && prev_v > 0 && mosaic_valid[x] > 6.0*prev_v) {
              mosaic_valid[x] = 6.0*prev_v;
            }
          }
        }
        prev_mosaic_rural = Float32Array.from(mosaic_valid);
        raw_mosaic_series[i] = mosaic_valid;
        raw_urban_series[i] = urban_valid;
      }
      regime_anchors = null;
      prev_mosaic_rural = null;
      if (global.ViscountSubstrataMosaic && typeof global.ViscountSubstrataMosaic.despikeAndSmoothRawKrigingPriors === "function")
        global.ViscountSubstrataMosaic.despikeAndSmoothRawKrigingPriors(ctx, hyde_years, raw_mosaic_series, h_la_cache);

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
      if (global.ViscountSubstrataMosaic && typeof global.ViscountSubstrataMosaic.smoothAhistoricalChapterHandoffs === "function") {
        global.ViscountSubstrataMosaic.smoothAhistoricalChapterHandoffs(
          ctx,
          hyde_years,
          base_rural_series,
          calibrated_series,
          active_zones_series,
          chapter_id_series,
          zone_targets_series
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

      if (global.ViscountSubadminScaler && typeof global.ViscountSubadminScaler.C3_despikeSubadminTransients === "function") {
        global.ViscountSubadminScaler.C3_despikeSubadminTransients(
          ctx,
          hyde_years,
          pre_subadmin_series,
          calibrated_series,
          active_zones_series,
          zone_targets_series,
          subadmin_applied_flags
        );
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
      if (global.ViscountSubadminScaler && typeof global.ViscountSubadminScaler.C4_smoothSubadminLogScalars === "function") {
        global.ViscountSubadminScaler.C4_smoothSubadminLogScalars(
          ctx,
          hyde_years,
          pre_subadmin_series,
          calibrated_series,
          active_zones_series,
          zone_targets_series,
          subadmin_cov_series,
          pre_sub_zone_series
        );
      }
      pre_sub_zone_series = null;
      subadmin_cov_series = null;
      pre_subadmin_series = null;

      //Discrete scanline areal scaling preserves 100% of within-unit spatial variance (zero temporal/interior blur)
      let temporally_smoothed = calibrated_series;

      //Smooth POLARIS 1951-1955 subadmin reorganisation (Norillag->Angara-Yenisei 1952->1953 & POL/SOV 1953->1954)
      let n_years_pol = hyde_years.length;
      let y1950_idx = hyde_years.indexOf(1950);
      let y1956_idx = hyde_years.indexOf(1956);
      if (y1950_idx >= 0 && y1956_idx > y1950_idx + 1) {
        let smooth_weights = [0.15, 0.20, 0.30, 0.20, 0.15];
        let snap_copies = {};

        for (let t = Math.max(0, y1950_idx - 2); t <= Math.min(n_years_pol - 1, y1956_idx + 2); t++)
          snap_copies[t] = Float32Array.from(calibrated_series[t]);

        for (let t = y1950_idx + 1; t < y1956_idx; t++) {
          let arr_cur = temporally_smoothed[t];
          let blend_arr = new Float32Array(ctx.n_valid);
          let pre_sum = 0;
          let post_sum = 0;

          for (let i = 0; i < ctx.n_valid; i++) {
            let log_acc = 0;
            let w_acc = 0;
            let pre_v = snap_copies[t][i];

            pre_sum += pre_v;
            for (let k = -2; k <= 2; k++) {
              let ti = t + k;
              if (ti < 0 || ti >= n_years_pol || !snap_copies[ti]) continue;
              let v_ti = snap_copies[ti][i];
              if (v_ti > 0) {
                let wt = smooth_weights[k + 2];
                log_acc += wt*Math.log(Math.max(1e-8, v_ti));
                w_acc += wt;
              }
            }
            blend_arr[i] = (w_acc > 0 && pre_v > 0) ? Math.exp(log_acc/w_acc) : pre_v;
            post_sum += blend_arr[i];
          }
          let mass_sc = (post_sum > 0 && pre_sum > 0) ? (pre_sum/post_sum) : 1.0;
          for (let i = 0; i < ctx.n_valid; i++)
            arr_cur[i] = (blend_arr[i] > 0) ? (blend_arr[i]*mass_sc) : 0;
        }
      }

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
