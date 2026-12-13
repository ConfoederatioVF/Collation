//Initialise functions
{
  let fs = global.fs || require("fs");
  let JSON5 = global.JSON5 || require("json5");
  let path = global.path || require("path");
  let { PNG } = global.pngjs || require("pngjs");
  let viscount_dir = (typeof __dirname !== "undefined" && fs.existsSync(path.join(__dirname, "ViscountUrbanMask.js"))) ?
    __dirname :
    path.resolve(process.cwd(), "histmap/3.data_transform/population_Substrata.viscount");

  if (!global.ViscountSubstrataSeamBlend && typeof require !== "undefined")
    require(path.join(viscount_dir, "ViscountSubstrataSeamBlend.js"));
  if (!global.ViscountSubadminScaler && typeof require !== "undefined" && fs.existsSync(path.join(viscount_dir, "ViscountSubadminScaler.js")))
    require(path.join(viscount_dir, "ViscountSubadminScaler.js"));
  if (!global.ViscountIslandChronology && typeof require !== "undefined" && fs.existsSync(path.join(viscount_dir, "ViscountIslandChronology.js")))
    require(path.join(viscount_dir, "ViscountIslandChronology.js"));
  /**
   * Generalised Operation Viscount regional substrata loader, hierarchical dasymetric calibrator
   * and inverse (`z-index`) borderland mosaic engine (`z_priority = order`: `14` down to `1`).
   * Higher-order projects claim shared frontier pixels first and keep 100% exact mass conservation,
   * whilst lower-order neighbours calibrate only residual uncovered pixels and absorb a one-sided
   * $C^1$ raised-cosine exterior seam transition (`200 km` / `24 px`).
   *
   * @class ViscountSubstrataMosaic
   */
  global.ViscountSubstrataMosaic = class {
    /**
     * Applies one-sided isotropic harmonic multiplicative log-ratio seam feathering strictly onto a
     * lower-order project's frontier belt (`z_seam_blend`), reading locked higher-order densities from
     * the active composed raster without single-pixel directional streaking or fine-detail blurring.
     * @alias ViscountSubstrataMosaic.applyOneSidedSeamBlend
     *
     * @param {Object} arg0_lower_context
     * @param {Buffer|Uint8Array} arg1_png_data
     * @param {DataView} arg2_png_dv
     * @param {Object} [arg3_options]
     *
     * @returns {number} Count of frontier belt pixels blended
     */
    static applyOneSidedSeamBlend (arg0_lower_context, arg1_png_data, arg2_png_dv, arg3_options) {
      //Convert from parameters
      let context = arg0_lower_context;
      let png_data = arg1_png_data;
      let png_dv = arg2_png_dv;
      let options = (arg3_options) ? arg3_options : {};

      //Return statement
      return ViscountSubstrataSeamBlend.applyOneSidedSeamBlend(context, png_data, png_dv, options);
    }


    /**
     * Calibrates and composites a generic Viscount project context into `rasters_2.scaled_to_regions/`
     * when it does not use a specialised legacy delegator.
     * @alias ViscountSubstrataMosaic.calibrateAndCompositeGenericProject
     *
     * @param {Object} arg0_context
     * @param {Object} [arg1_options]
     *
     * @returns {Promise<Object>}
     */
    static async calibrateAndCompositeGenericProject (arg0_context, arg1_options) {
      //Convert from parameters
      let context = arg0_context;
      let options = (arg1_options) ? arg1_options : {};

      //Guard clauses
      if (!context || !context.valid_indices || context.valid_indices.length === 0)
        return { elapsed_seconds: 0, year_summaries: {} };

      //Declare local instance variables
      let ccf_cfg = (context.manifest && context.manifest.county_census_frontier && context.manifest.county_census_frontier.enabled) ? context.manifest.county_census_frontier : null;
      let ccf_cls = global.ViscountCountyCensusFrontier || null;
      let hyde_years = (typeof global.landuse_HYDE !== "undefined" && typeof global.landuse_HYDE.getOverlappingYears === "function") ?
        global.landuse_HYDE.getOverlappingYears(null, { ...options, years: options.years || options.hyde_years }) :
        ((options.years || options.hyde_years || ((global.config?.defines?.NWM?.years) ? config.defines.NWM.years : context.hyde_years)).slice().sort((a, b) => a - b));
      if (hyde_years.length === 0) return { elapsed_seconds: 0, year_summaries: {} };
      let h_helpers = global.ViscountHUResidualHelpers || null;
      let h_la_cache = new Map();
      let island_arrival = (global.ViscountIslandChronology) ?
        global.ViscountIslandChronology.getPixelArrivalYearGrid(context.width, context.height) : null;
      let modern_land_mask = this.loadModernLandMask(context.root_dir);
      let n_valid = context.n_valid;
      let out_folder = (options.output_folder) ? options.output_folder :
        path.join(context.root_dir, "histmap/3.data_transform/population_Substrata.outlier_removal/rasters_2.scaled_to_regions");
      let start_ms = Date.now();
      let subadmin_year_stats = {};
      let write_years_set = (Array.isArray(options.write_years) && options.write_years.length > 0) ?
        new Set(options.write_years.map(Number)) :
        ((options.write_years instanceof Set) ? options.write_years : null);
      let year_summaries = {};

      //Function body
      if (!fs.existsSync(out_folder)) fs.mkdirSync(out_folder, { recursive: true });
      if (ccf_cfg && !ccf_cls) {
        let ccf_p = path.resolve(context.root_dir || process.cwd(), ccf_cfg.module_path || "histmap/3.data_transform/population_Substrata.viscount/centaur/ViscountCountyCensusFrontier.js");
        if (fs.existsSync(ccf_p)) ccf_cls = require(ccf_p).ViscountCountyCensusFrontier;
      }
      let active_zone_series = [];
      let base_rural_series = [];
      let calibrated_series = [];
      let chapter_id_series = [];
      let is_pre1ad_series = [];
      let pre_subadmin_series = [];
      let source_keys = Object.keys((context.manifest && context.manifest.substrata_sources) ? context.manifest.substrata_sources : {});
      let subadmin_applied_flags = [];
      let subadmin_disc = (global.ViscountSubadminScaler) ?
        global.ViscountSubadminScaler.A_discoverSubadminRasters(global.ViscountSubadminScaler.resolveProjectDirFromContext(context)) : null;
      let urban_series = [];
      let zone_targets_series = [];

      //Preload all unique input rasters asynchronously via native sharp codec
      let preload_paths = new Set();
      let src_avail_map = new Map();

      if (!context._visc_avail_years_cache) context._visc_avail_years_cache = {};
      for (let s = 0; s < source_keys.length; s++) {
        let src_cfg = context.manifest.substrata_sources[source_keys[s]];
        let src_dir = path.join(context.root_dir, src_cfg.rasters_folder);
        if (!fs.existsSync(src_dir)) continue;
        if (!context._visc_avail_years_cache[src_dir]) {
          let yrs = [];
          let files = fs.readdirSync(src_dir);
          for (let f_i = 0; f_i < files.length; f_i++) {
            let m = files[f_i].match(/^popc_(-?\d+)\.png$/);
            if (m) yrs.push(parseInt(m[1]));
          }
          yrs.sort((a, b) => a - b);
          context._visc_avail_years_cache[src_dir] = yrs;
        }
        src_avail_map.set(src_dir, context._visc_avail_years_cache[src_dir]);
      }

      for (let i = 0; i < hyde_years.length; i++) {
        let yr = hyde_years[i];
        let is_ghsl_era = (yr >= 1975);
        let need_urban = (yr > 0 && yr < 1800 && Boolean(subadmin_disc && subadmin_disc.years_map && subadmin_disc.years_map.has(yr)));

        if (need_urban) {
          let base_p = path.join(context.root_dir, "histmap/2.data_cleaning/population_Stadester/stadester_base_rasters", `stadester_base_${yr}.png`);
          let urb_p = path.join(context.root_dir, "histmap/2.data_cleaning/population_Stadester/stadester_urban_rasters", `stadester_urban_${yr}.png`);
          if (fs.existsSync(base_p)) preload_paths.add(base_p);
          else if (fs.existsSync(urb_p)) preload_paths.add(urb_p);
          if (yr <= 0) {
            let c14_p = path.join(context.root_dir, "histmap/2.data_cleaning/population_c14bazAAR/3.rasters_urban", `urbc_${yr}.png`);
            if (fs.existsSync(c14_p)) preload_paths.add(c14_p);
          }
        }
        if (is_ghsl_era) {
          let gp = path.join(context.root_dir, "histmap/2.data_cleaning/population_GHSL/cleaned_rasters", `GHS_POP_${yr}.png`);
          if (fs.existsSync(gp)) preload_paths.add(gp);
        } else {
          src_avail_map.forEach((arg0_avail, arg1_dir) => {
            if (arg0_avail.length === 0) return;
            let y0 = arg0_avail[0];
            let y1 = arg0_avail[arg0_avail.length - 1];
            if (yr <= y0) {
              y1 = y0;
            } else if (yr >= y1) {
              y0 = y1;
            } else {
              for (let k = 0; k < arg0_avail.length; k++) {
                if (arg0_avail[k] === yr) { y0 = yr; y1 = yr; break; }
                if (k + 1 < arg0_avail.length && yr > arg0_avail[k] && yr < arg0_avail[k + 1]) {
                  y0 = arg0_avail[k];
                  y1 = arg0_avail[k + 1];
                  break;
                }
              }
            }
            for (let yy of [y0, y1]) {
              let fp_yy = path.join(arg1_dir, `popc_${yy}.png`);
              if (fs.existsSync(fp_yy)) preload_paths.add(fp_yy);
              let ky = arg0_avail.indexOf(yy);
              if (yy < 1975 && ky > 0 && ky + 1 < arg0_avail.length && (arg0_avail[ky + 1] - arg0_avail[ky - 1]) <= 2500) {
                let fp_p = path.join(arg1_dir, `popc_${arg0_avail[ky - 1]}.png`);
                let fp_n = path.join(arg1_dir, `popc_${arg0_avail[ky + 1]}.png`);
                if (fs.existsSync(fp_p)) preload_paths.add(fp_p);
                if (fs.existsSync(fp_n)) preload_paths.add(fp_n);
              }
            }
          });
        }
      }

      let raw_rgba_preload = new Map();
      let preload_list = Array.from(preload_paths);
      for (let p_i = 0; p_i < preload_list.length; p_i += 6) {
        let batch = preload_list.slice(p_i, p_i + 6);
        let decoded = await Promise.all(batch.map((arg0_p) => this.loadRGBAFastAsync(arg0_p)));
        for (let b_i = 0; b_i < batch.length; b_i++) {
          if (decoded[b_i]) raw_rgba_preload.set(batch[b_i], decoded[b_i]);
        }
      }

      let readPngCachedOrSync = (arg0_p) => {
        if (raw_rgba_preload.has(arg0_p)) return raw_rgba_preload.get(arg0_p);
        if (!fs.existsSync(arg0_p)) return null;
        return PNG.sync.read(fs.readFileSync(arg0_p));
      };

      let raw_rural_series = new Array(hyde_years.length).fill(null);
      let raw_urban_series = new Array(hyde_years.length).fill(null);
      let is_ghsl_loaded_series = new Uint8Array(hyde_years.length);

      for (let i = 0; i < hyde_years.length; i++) {
        let yr = hyde_years[i];
        let active_v_mask = (yr <= 0 && context.active_v_pre1ad) ? context.active_v_pre1ad : context.active_v_post1ad;
        let is_ghsl_era = (yr >= 1975);
        let need_urban = (yr > 0 && yr < 1800 && Boolean(subadmin_disc && subadmin_disc.years_map && subadmin_disc.years_map.has(yr)));
        let urban_valid = new Float32Array(n_valid);
        let yr_zone_lookup = null;

        if (need_urban) {
          let base_path = path.join(context.root_dir, "histmap/2.data_cleaning/population_Stadester/stadester_base_rasters", `stadester_base_${yr}.png`);
          let urban_path = path.join(context.root_dir, "histmap/2.data_cleaning/population_Stadester/stadester_urban_rasters", `stadester_urban_${yr}.png`);
          let u_read_path = fs.existsSync(base_path) ? base_path : urban_path;

          if (fs.existsSync(u_read_path)) {
            let u_png = readPngCachedOrSync(u_read_path);
            let u_dv = new DataView(u_png.data.buffer, u_png.data.byteOffset, u_png.data.byteLength);
            for (let x = 0; x < n_valid; x++) {
              let u_val = this.readPositiveFloat32(u_png.data, u_dv, context.valid_indices[x]*4);

              urban_valid[x] = (u_val >= 0.01) ? u_val : 0;
            }
          }
          if (yr <= 0) {
            let c14_urb_path = path.join(context.root_dir, "histmap/2.data_cleaning/population_c14bazAAR/3.rasters_urban", `urbc_${yr}.png`);
            if (fs.existsSync(c14_urb_path)) {
              let c14_png = readPngCachedOrSync(c14_urb_path);
              let c14_dv = new DataView(c14_png.data.buffer, c14_png.data.byteOffset, c14_png.data.byteLength);
              for (let x = 0; x < n_valid; x++) {
                let c14_val = this.readPositiveFloat32(c14_png.data, c14_dv, context.valid_indices[x]*4);

                if (c14_val > urban_valid[x]) urban_valid[x] = c14_val;
              }
            }
          }
          if (global.population_Stadester_rasters && typeof global.population_Stadester_rasters.getSubUrbanSettlementsData === "function") {
            let sub_urb = global.population_Stadester_rasters.getSubUrbanSettlementsData(yr, {
              stadester_file_path: path.join(context.root_dir, "histmap/3.data_transform/population_Stadester.transform/stadester"),
              viscount_key: context.key
            });

            if (sub_urb) {
              for (let x = 0; x < n_valid; x++) {
                let sv = sub_urb[context.valid_indices[x]];

                if (sv > 0) urban_valid[x] += sv;
              }
            }
          }
        }

        let rural_valid = new Float32Array(n_valid);
        let loaded_ghsl = false;
        if (is_ghsl_era) {
          let ghsl_dir = path.join(context.root_dir, "histmap/2.data_cleaning/population_GHSL/cleaned_rasters");
          let ghsl_file = path.join(ghsl_dir, `GHS_POP_${yr}.png`);
          if (!fs.existsSync(ghsl_file) && fs.existsSync(ghsl_dir)) {
            if (!context._ghsl_avail_years) {
              let g_yrs = [];
              let g_files = fs.readdirSync(ghsl_dir);
              for (let g_i = 0; g_i < g_files.length; g_i++) {
                let m = g_files[g_i].match(/^GHS_POP_(-?\d+)\.png$/);
                if (m) g_yrs.push(parseInt(m[1]));
              }
              g_yrs.sort((a, b) => a - b);
              context._ghsl_avail_years = g_yrs;
            }
            let g_yrs = context._ghsl_avail_years;
            if (g_yrs.length > 0) {
              let best_g = g_yrs[0];
              for (let g_i = 0; g_i < g_yrs.length; g_i++)
                if (g_yrs[g_i] <= yr) best_g = g_yrs[g_i];
              ghsl_file = path.join(ghsl_dir, `GHS_POP_${best_g}.png`);
            }
          }
          if (fs.existsSync(ghsl_file)) {
            let g_png = readPngCachedOrSync(ghsl_file);
            let g_dv = new DataView(g_png.data.buffer, g_png.data.byteOffset, g_png.data.byteLength);
            for (let x = 0; x < n_valid; x++) {
              let idx = context.valid_indices[x];
              let val = this.readPositiveFloat32(g_png.data, g_dv, idx*4);
              if (val > 0) rural_valid[x] = val;
            }
            loaded_ghsl = true;
          }
        }
        if (!loaded_ghsl) {
          if (!context._visc_avail_years_cache) context._visc_avail_years_cache = {};
          if (!context._visc_knot_cache) context._visc_knot_cache = {};
          if (!context._visc_raw_anchor_cache) context._visc_raw_anchor_cache = {};
          let readRawAnchor = (arg0_src_dir, arg1_src_dom, arg2_target_y) => {
            let ck = `${arg0_src_dir}::${arg1_src_dom}::${arg2_target_y}`;
            if (context._visc_raw_anchor_cache[ck] !== undefined) return context._visc_raw_anchor_cache[ck];

            let fp = path.join(arg0_src_dir, `popc_${arg2_target_y}.png`);
            if (!fs.existsSync(fp)) return null;

            let prefix = `${arg0_src_dir}::${arg1_src_dom}::`;
            let dir_keys = Object.keys(context._visc_raw_anchor_cache).filter((k) => k.startsWith(prefix));
            while (dir_keys.length >= 8) {
              delete context._visc_raw_anchor_cache[dir_keys.shift()];
            }

            let s_png = readPngCachedOrSync(fp);
            let s_dv = new DataView(s_png.data.buffer, s_png.data.byteOffset, s_png.data.byteLength);
            let out_arr = new Float32Array(n_valid);
            for (let x = 0; x < n_valid; x++) {
              let idx = context.valid_indices[x];
              if (context.pixel_domain[idx] !== arg1_src_dom) continue;
              let val = this.readPositiveFloat32(s_png.data, s_dv, idx*4);
              if (val > 0) out_arr[x] = val;
            }
            context._visc_raw_anchor_cache[ck] = out_arr;
            return out_arr;
          };
          let getCachedBridgedSrc = (arg0_src_dir, arg1_src_dom, arg2_target_y, arg3_avail) => {
            let ck = `${arg0_src_dir}::${arg1_src_dom}::${arg2_target_y}`;
            if (context._visc_knot_cache[ck] !== undefined) return context._visc_knot_cache[ck];

            let base_raw = readRawAnchor(arg0_src_dir, arg1_src_dom, arg2_target_y);
            if (!base_raw) return null;

            let prefix = `${arg0_src_dir}::${arg1_src_dom}::`;
            let dir_keys = Object.keys(context._visc_knot_cache).filter((k) => k.startsWith(prefix));
            while (dir_keys.length >= 4) {
              delete context._visc_knot_cache[dir_keys.shift()];
            }

            let out_arr = Float32Array.from(base_raw);
            if (arg2_target_y < 1975 && Array.isArray(arg3_avail)) {
              let k = arg3_avail.indexOf(arg2_target_y);
              if (k > 0 && k + 1 < arg3_avail.length && (arg3_avail[k + 1] - arg3_avail[k - 1]) <= 2500) {
                let y_prev = arg3_avail[k - 1];
                let y_next = arg3_avail[k + 1];
                let prev_a = readRawAnchor(arg0_src_dir, arg1_src_dom, y_prev);
                let next_a = readRawAnchor(arg0_src_dir, arg1_src_dom, y_next);
                if (prev_a && next_a) {
                  let h_la_anchor = (h_helpers && typeof h_helpers.loadHollingerLandAreaGlobal === "function") ?
                    h_helpers.loadHollingerLandAreaGlobal(context.root_dir, arg2_target_y, h_la_cache) : null;
                  let w_lin = (arg2_target_y - y_prev)/(y_next - y_prev);

                  for (let x = 0; x < n_valid; x++) {
                    if (out_arr[x] === 0 && prev_a[x] > 0 && next_a[x] > 0) {
                      if (h_la_anchor && !(h_la_anchor[context.valid_indices[x]] > 0)) continue;
                      out_arr[x] = (1.0 - w_lin)*prev_a[x] + w_lin*next_a[x];
                    }
                  }
                }
              }
            }
            context._visc_knot_cache[ck] = out_arr;
            return out_arr;
          };

          for (let s = 0; s < source_keys.length; s++) {
            let src_cfg = context.manifest.substrata_sources[source_keys[s]];
            let src_dom = (src_cfg.domain_code !== undefined) ? src_cfg.domain_code : (s + 1);
            let src_dir = path.join(context.root_dir, src_cfg.rasters_folder);
            if (!fs.existsSync(src_dir)) continue;

            if (!context._visc_avail_years_cache[src_dir]) {
              let yrs = [];
              let files = fs.readdirSync(src_dir);
              for (let f_i = 0; f_i < files.length; f_i++) {
                let m = files[f_i].match(/^popc_(-?\d+)\.png$/);
                if (m) yrs.push(parseInt(m[1]));
              }
              yrs.sort((a, b) => a - b);
              context._visc_avail_years_cache[src_dir] = yrs;
            }
            let avail = context._visc_avail_years_cache[src_dir];
            if (avail.length === 0) continue;

            let y0 = avail[0];
            let y1 = avail[avail.length - 1];
            if (yr <= y0) {
              y1 = y0;
            } else if (yr >= y1) {
              y0 = y1;
            } else {
              for (let k = 0; k < avail.length; k++) {
                if (avail[k] === yr) { y0 = yr; y1 = yr; break; }
                if (k + 1 < avail.length && yr > avail[k] && yr < avail[k + 1]) {
                  y0 = avail[k];
                  y1 = avail[k + 1];
                  break;
                }
              }
            }

            let b0 = getCachedBridgedSrc(src_dir, src_dom, y0, avail);
            if (!b0) continue;
            if (y0 === y1) {
              for (let x = 0; x < n_valid; x++) {
                if (active_v_mask && active_v_mask[x] === 0) continue;
                let idx = context.valid_indices[x];
                if (context.pixel_domain[idx] !== src_dom) continue;
                if (b0[x] > 0) rural_valid[x] = b0[x];
              }
            } else {
              let b1 = getCachedBridgedSrc(src_dir, src_dom, y1, avail);
              if (!b1) continue;
              if (!yr_zone_lookup) {
                let z_of_v = new Int32Array(n_valid).fill(-1);
                let z_count = 0;
                let z_groups = [
                  context.macro_entry ? [context.macro_entry] : [],
                  context.specialist_entries || [],
                  context.national_epoch_entries || []
                ];

                for (let g = 0; g < z_groups.length; g++) {
                  let group = z_groups[g];
                  for (let gx = 0; gx < group.length; gx++) {
                    let entry = group[gx];
                    if (entry.domain && (yr < entry.domain[0] || yr > entry.domain[1])) continue;
                    let zones = entry.zones || [];
                    for (let zz = 0; zz < zones.length; zz++) {
                      let zone = zones[zz];
                      if (!zone.pixels || zone.pixels.length === 0) continue;
                      if (zone.domain && (yr < zone.domain[0] || yr > zone.domain[1])) continue;
                      if (this.resolveZoneTargetPopulation(zone.population, yr) < 0) continue;
                      for (let za = 0; za < zone.pixels.length; za++) {
                        let zv = context.pixel_to_valid[zone.pixels[za]];
                        if (zv >= 0 && (!active_v_mask || active_v_mask[zv] !== 0)) z_of_v[zv] = z_count;
                      }
                      z_count++;
                    }
                  }
                }
                yr_zone_lookup = { n_zones: z_count, zone_of_v: z_of_v };
              }
              let t = (yr - y0)/(y1 - y0);
              let z_sum0 = new Float64Array(yr_zone_lookup.n_zones);
              let z_sum1 = new Float64Array(yr_zone_lookup.n_zones);
              let zone_of_v = yr_zone_lookup.zone_of_v;
              let dom_sum0 = 0;
              let dom_sum1 = 0;

              for (let x = 0; x < n_valid; x++) {
                if (active_v_mask && active_v_mask[x] === 0) continue;
                let idx = context.valid_indices[x];
                if (context.pixel_domain[idx] !== src_dom) continue;
                let v0 = b0[x];
                let v1 = b1[x];
                let p0 = (v0 > 0) ? v0 : 0;
                let p1 = (v1 > 0) ? v1 : 0;
                let zid = zone_of_v[x];

                dom_sum0 += p0;
                dom_sum1 += p1;
                if (zid >= 0) {
                  z_sum0[zid] += p0;
                  z_sum1[zid] += p1;
                }
              }

              for (let x = 0; x < n_valid; x++) {
                if (active_v_mask && active_v_mask[x] === 0) continue;
                let idx = context.valid_indices[x];
                if (context.pixel_domain[idx] !== src_dom) continue;
                let v0 = b0[x];
                let v1 = b1[x];
                let p0 = (v0 > 0) ? v0 : 0;
                let p1 = (v1 > 0) ? v1 : 0;
                let zid = zone_of_v[x];
                let use_z = (zid >= 0 && z_sum0[zid] > 0 && z_sum1[zid] > 0);
                let s0 = use_z ? z_sum0[zid] : dom_sum0;
                let s1 = use_z ? z_sum1[zid] : dom_sum1;
                let val = 0;

                if (s0 > 0 && s1 > 0) {
                  let m_interp = (1.0 - t)*s0 + t*s1;
                  val = ((1.0 - t)*(p0/s0) + t*(p1/s1))*m_interp;
                } else {
                  val = (1.0 - t)*p0 + t*p1;
                }
                if (val > 0) rural_valid[x] = val;
              }
            }
          }
        }
        if (is_ghsl_era && loaded_ghsl) {
          is_ghsl_loaded_series[i] = 1;
          raw_rural_series[i] = rural_valid;
          raw_urban_series[i] = urban_valid;
          continue;
        }
        if (!is_ghsl_era && yr <= 1950 && island_arrival && global.ViscountIslandChronology) {
          for (let x = 0; x < n_valid; x++) {
            let idx = context.valid_indices[x];
            let rw = global.ViscountIslandChronology.getArrivalRampWeight(idx, yr, context.width, context.height);

            if (rw <= 0) {
              rural_valid[x] = 0;
              urban_valid[x] = 0;
            }
          }
        }
        raw_rural_series[i] = rural_valid;
        raw_urban_series[i] = urban_valid;
      }
      context._visc_knot_cache = null;
      context._visc_raw_anchor_cache = null;
      raw_rgba_preload.clear();
      raw_rgba_preload = null;

      //Async preload subadmin snapshots into expanded LRU (sharp native decode) prior to Pass 2c
      if (global.ViscountSubadminScaler && typeof global.ViscountSubadminScaler.B_preloadSubadminSnapshotsAsync === "function") {
        let pre1975_years = hyde_years.filter(function (arg0_y) { return arg0_y < 1975; });
        if (pre1975_years.length > 0) {
          await global.ViscountSubadminScaler.B_preloadSubadminSnapshotsAsync(
            global.ViscountSubadminScaler.resolveProjectDirFromContext(context),
            pre1975_years,
            [3, 2, 1, "legacy"],
            6
          );
        }
      }

      for (let i = 0; i < hyde_years.length; i++) {
        let yr = hyde_years[i];
        let active_v_mask = (yr <= 0 && context.active_v_pre1ad) ? context.active_v_pre1ad : context.active_v_post1ad;
        let is_ghsl_era = (yr >= 1975);
        let rural_valid = raw_rural_series[i];
        let urban_valid = raw_urban_series[i];
        raw_rural_series[i] = null;
        raw_urban_series[i] = null;
        if (is_ghsl_loaded_series[i] === 1) {
          //1975-2020: verbatim GHS-POP override; 2021-2026: UN WPP 2024 country-adjusted GHS-POP (no Viscount/subadmin border rescaling)
          active_zone_series.push(new Int32Array(n_valid).fill(-1));
          base_rural_series.push(null);
          calibrated_series.push(rural_valid);
          chapter_id_series.push(null);
          is_pre1ad_series.push(false);
          pre_subadmin_series.push(null);
          subadmin_applied_flags.push(0);
          urban_series.push(urban_valid);
          zone_targets_series.push([]);
          continue;
        }
        let base_rural = Float32Array.from(rural_valid);
        let active_zone_of_v = new Int32Array(n_valid).fill(-1);
        let ccf_active = Boolean(ccf_cfg && ccf_cls && yr >= ccf_cfg.start_year && yr <= ccf_cfg.end_year);
        let county_mask = ccf_active ? ccf_cls.D_loadMosaicCountyMaskForYear(context, yr, ccf_cfg) : null;
        let touched = new Uint8Array(n_valid);
        let zone_targets_by_id = [];

        //Top-down hierarchy: higher-level chapter/national masks scale first, then strict adm3 > adm2 > adm1 subadmin scalars apply on top
        let pre_higher_rural = base_rural;
        let target_groups = [
          context.macro_entry ? [context.macro_entry] : [],
          context.specialist_entries || [],
          context.national_epoch_entries || []
        ];
        let ccf_cls_cached = ccf_active ? ccf_cls : null;
        let cand_list = [];
        let hi_cand_of_v = new Int32Array(n_valid).fill(-1);
        let zero_urban = new Float32Array(n_valid);

        //Pass 1: Stamp higher-level zone ownership separately
        for (let g = 0; g < target_groups.length; g++) {
          let group = target_groups[g];
          for (let x = 0; x < group.length; x++) {
            let entry = group[x];
            if (entry.domain && (yr < entry.domain[0] || yr > entry.domain[1])) continue;
            let zones = entry.zones || [];
            for (let z = 0; z < zones.length; z++) {
              let zone = zones[z];
              if (!zone.pixels || zone.pixels.length === 0) continue;
              if (zone.domain && (yr < zone.domain[0] || yr > zone.domain[1])) continue;
              let raw_target = this.resolveZoneTargetPopulation(zone.population, yr);
              if (raw_target < 0) continue;
              let cand_id = cand_list.length;
              let orig_base_sum = 0;
              let orig_v = 0;
              let target_pop = raw_target*(zone.domain_fraction !== undefined ? zone.domain_fraction : 1.0);

              for (let a = 0; a < zone.pixels.length; a++) {
                let v_idx = context.pixel_to_valid[zone.pixels[a]];
                if (v_idx >= 0 && (!active_v_mask || active_v_mask[v_idx] !== 0)) {
                  hi_cand_of_v[v_idx] = cand_id;
                  orig_v++;
                  if (pre_higher_rural[v_idx] > 0) orig_base_sum += pre_higher_rural[v_idx];
                }
              }
              cand_list.push({
                entry: entry,
                orig_base_sum: orig_base_sum,
                orig_v: orig_v,
                target_pop: target_pop,
                zone: zone
              });
            }
          }
        }
        this.snapThinUncoveredFringeToActiveZones(context, hi_cand_of_v, cand_list, pre_higher_rural, active_v_mask, modern_land_mask);

        //Pass 2: Count surviving pixels per higher-level candidate, drop <10% slivers, and scale pre_higher_rural
        let kept_base_sum = new Float64Array(cand_list.length);
        let kept_pixels_by_cand = new Array(cand_list.length);
        for (let c = 0; c < cand_list.length; c++) kept_pixels_by_cand[c] = [];
        for (let v = 0; v < n_valid; v++) {
          let cid = hi_cand_of_v[v];
          if (cid >= 0) {
            kept_pixels_by_cand[cid].push(context.valid_indices[v]);
            if (pre_higher_rural[v] > 0) kept_base_sum[cid] += pre_higher_rural[v];
          }
        }

        for (let c = 0; c < cand_list.length; c++) {
          let cand = cand_list[c];
          let kp = kept_pixels_by_cand[c];
          if (cand.orig_v === 0 || kp.length === 0) continue;

          if (kp.length/cand.orig_v < 0.10) {
            for (let a = 0; a < kp.length; a++) {
              let v_idx = context.pixel_to_valid[kp[a]];
              if (v_idx >= 0) hi_cand_of_v[v_idx] = -1;
            }
            continue;
          }

          let surv_frac = (kp.length === cand.orig_v) ? 1.0 :
            ((cand.orig_base_sum > 0) ? (kept_base_sum[c]/cand.orig_base_sum) : (kp.length/cand.orig_v));
          let target_pop = cand.target_pop*surv_frac;
          let z_id = zone_targets_by_id.length;
          let chap_key_str = String((cand.entry && cand.entry.id) ? cand.entry.id : c);
          let chap_hash = 1;
          for (let ch_i = 0; ch_i < chap_key_str.length; ch_i++)
            chap_hash = ((chap_hash*31 + chap_key_str.charCodeAt(ch_i)) & 0x3fffffff) || 1;
          let ccf_res = county_mask && ccf_cls_cached ? ccf_cls_cached.E_calibrateZoneWithCountyFrontier(
            context,
            { ...cand.zone, pixels: kp },
            county_mask,
            pre_higher_rural,
            zero_urban,
            rural_valid,
            touched,
            active_zone_of_v,
            z_id,
            target_pop,
            ccf_cfg
          ) : null;
          if (ccf_res && ccf_res.handled) { ccf_res.chapter_hash = chap_hash; zone_targets_by_id.push(ccf_res); continue; }

          let curr_sum = 0;
          let pos_px = 0;
          let hab_px = [];
          for (let a = 0; a < kp.length; a++) {
            let px = kp[a];
            let v_idx = context.pixel_to_valid[px];
            if (v_idx >= 0) {
              active_zone_of_v[v_idx] = z_id;
              if (pre_higher_rural[v_idx] > 0) {
                curr_sum += pre_higher_rural[v_idx];
                pos_px++;
              }
              if (context.fallback_hab_mask && context.fallback_hab_mask[px] === 1) {
                let ay_h = island_arrival ? island_arrival[px] : -32000;
                if (!(ay_h > -30000 && yr < ay_h)) hab_px.push(v_idx);
              }
            }
          }

          let rural_target_pop = target_pop;
          let settled_scale = 0.0;

          zone_targets_by_id.push({ chapter_hash: chap_hash, rural_target_pop: rural_target_pop, settled_scale: settled_scale, target_pop: target_pop });
          //Prevent single-pixel zone collapse (e.g. PRI -4900..-4000 collapsing 116 px onto 1 pixel when raw kriging has 1 stray cell)
          if (curr_sum > 0 && rural_target_pop > 0 && kp.length > 25 && hab_px.length >= 16 && pos_px < Math.max(4, Math.floor(0.10*hab_px.length))) {
            let floor_v = 0.05*(curr_sum/Math.max(1, pos_px));
            let aug_sum = 0;

            for (let a = 0; a < hab_px.length; a++) {
              let v_idx = hab_px[a];
              let base_v = (pre_higher_rural[v_idx] > 0) ? pre_higher_rural[v_idx] : floor_v;
              aug_sum += base_v;
            }
            let scalar = (aug_sum > 0) ? (rural_target_pop/aug_sum) : 1.0;
            for (let a = 0; a < hab_px.length; a++) {
              let v_idx = hab_px[a];
              let base_v = (pre_higher_rural[v_idx] > 0) ? pre_higher_rural[v_idx] : floor_v;
              rural_valid[v_idx] = Math.max(1e-8, base_v*scalar);
              touched[v_idx] = 1;
            }
          } else if (curr_sum > 0 && rural_target_pop > 0) {
            let scalar = rural_target_pop/curr_sum;
            for (let a = 0; a < kp.length; a++) {
              let v_idx = context.pixel_to_valid[kp[a]];
              if (v_idx >= 0 && pre_higher_rural[v_idx] > 0) {
                rural_valid[v_idx] = Math.max(1e-8, pre_higher_rural[v_idx]*scalar);
                touched[v_idx] = 1;
              }
            }
          } else if (curr_sum === 0 && rural_target_pop > 0) {
            let target_px = [];

            if (kp.length > 25 && context.fallback_hab_mask) {
              for (let a = 0; a < kp.length; a++) {
                let px = kp[a];
                let ay = island_arrival ? island_arrival[px] : -32000;

                if (ay > -30000 && yr < ay) continue;
                if (context.pixel_to_valid[px] >= 0 && context.fallback_hab_mask[px] === 1)
                  target_px.push(px);
              }
            }
            if (target_px.length === 0 && kp.length <= 25) {
              for (let a = 0; a < kp.length; a++) {
                let px = kp[a];
                let ay = island_arrival ? island_arrival[px] : -32000;

                if (ay > -30000 && yr < ay) continue;
                target_px.push(px);
              }
            }
            if (target_px.length > 0) {
              let per_px = rural_target_pop/target_px.length;

              for (let a = 0; a < target_px.length; a++) {
                let v_idx = context.pixel_to_valid[target_px[a]];
                if (v_idx >= 0) {
                  rural_valid[v_idx] = Math.max(1e-8, per_px);
                  touched[v_idx] = 1;
                }
              }
            }
          } else if (target_pop === 0) {
            for (let a = 0; a < kp.length; a++) {
              let v_idx = context.pixel_to_valid[kp[a]];
              if (v_idx >= 0) {
                rural_valid[v_idx] = 0;
                touched[v_idx] = 0;
              }
            }
          }
        }

        //Harmonic Laplace log-scalar propagation onto exposed Hollinger palaeoshelves (`modern_land === 0 && active_zone < 0`)
        if (!is_ghsl_era && yr <= 0 && modern_land_mask) {
          this.propagateHarmonicPaleoshelfCalibration(
            context,
            rural_valid,
            base_rural,
            active_zone_of_v,
            active_v_mask,
            modern_land_mask
          );
        }

        //Store Pass-2 chapter-calibrated arrays before applying temporal gap fill, handoff smoothing & subadmin scaling
        let chap_sig_of_v = new Int32Array(n_valid).fill(-1);
        for (let x = 0; x < n_valid; x++) {
          let az = active_zone_of_v[x];
          if (az >= 0 && zone_targets_by_id[az])
            chap_sig_of_v[x] = zone_targets_by_id[az].chapter_hash || (az + 1);
        }
        active_zone_series.push(active_zone_of_v);
        base_rural_series.push(base_rural);
        calibrated_series.push(rural_valid);
        chapter_id_series.push(chap_sig_of_v);
        is_pre1ad_series.push(yr <= 0);
        pre_subadmin_series.push(null);
        subadmin_applied_flags.push(-1);
        urban_series.push(urban_valid);
        zone_targets_series.push(zone_targets_by_id);
      }
      context._visc_png_cache = null;

      //Pass 2b: Fill temporal uncovered chapter gaps via log-linear scalar interpolation
      this.interpolateUncoveredTemporalGaps(
        context,
        hyde_years,
        base_rural_series,
        calibrated_series,
        active_zone_series
      );
      base_rural_series = null;
      chapter_id_series = null;

      //Pass 2c: Level-ordered sequential multiplicative scaling (ADM3 -> ADM2 -> ADM1 -> Legacy) with in-between spatial bridging (< 1975 AD; >= 1975 AD exempt)
      if (global.ViscountSubadminScaler && typeof global.ViscountSubadminScaler.C_applyLevelOrderedTemporalSubadminScaling === "function") {
        subadmin_year_stats = global.ViscountSubadminScaler.C_applyLevelOrderedTemporalSubadminScaling(
          context,
          hyde_years,
          calibrated_series,
          urban_series,
          active_zone_series,
          zone_targets_series,
          { ccf_cfg: ccf_cfg, ccf_cls: ccf_cls }
        );
      }
      pre_subadmin_series = null;

      let write_tasks = [];
      let flushWriteBatch = async function (arg0_tasks) {
        if (!arg0_tasks || arg0_tasks.length === 0) return;
        let batch = arg0_tasks.splice(0, arg0_tasks.length);
        await Promise.all(batch.map((arg0_w) => ViscountSubstrataMosaic.saveRGBAFastAsync(arg0_w.out_path, arg0_w.data, arg0_w.width, arg0_w.height)));
      };

      for (let t = 0; t < hyde_years.length; t++) {
        let yr = hyde_years[t];
        if (write_years_set && !write_years_set.has(yr)) continue;
        let is_ghsl_era = (yr >= 1975);
        let out_png_path = path.join(out_folder, `popc_${yr}.png`);
        let fallback_dir = (options.fallback_r2_dir) ?
          options.fallback_r2_dir :
          path.join(context.root_dir, "histmap/3.data_transform/population_Substrata.outlier_removal/rasters_outliers_removed");
        let fallback_path = path.join(fallback_dir, `popc_${yr}.png`);
        let read_path = fs.existsSync(out_png_path) ? out_png_path : ((!options.sandbox_isolated && fs.existsSync(fallback_path)) ? fallback_path : null);
        if (!read_path && !options.sandbox_isolated) continue;

        let active_zones = active_zone_series[t];
        let active_v_mask = (is_pre1ad_series[t] && context.active_v_pre1ad) ? context.active_v_pre1ad : context.active_v_post1ad;
        let cal_arr = calibrated_series[t];
        let out_png = read_path ?
          (await this.loadRGBAFastAsync(read_path)) :
          { data: Buffer.alloc(context.width*context.height*4), height: context.height, width: context.width };
        if (!out_png) continue;
        let out_dv = new DataView(out_png.data.buffer, out_png.data.byteOffset, out_png.data.byteLength);
        let pinhole_touched_zones = new Set();
        let smoothed_r = new Float32Array(n_valid);
        let total_pop = 0;
        let z_targets = zone_targets_series[t];

        smoothed_r.set(cal_arr);
        if (!is_ghsl_era) {
          //Fill isolated inland zero pinholes in 2 passes prior to exact uniform scanline zone conservation
          for (let ph_pass = 0; ph_pass < 2; ph_pass++) {
            let ph_updates = [];

            for (let i = 0; i < n_valid; i++) {
              if (active_v_mask && active_v_mask[i] === 0) continue;
              let az = active_zones[i];

              if (smoothed_r[i] > 0 || (az >= 0 && z_targets[az].target_pop === 0)) continue;
              let g = context.valid_indices[i];
              let cy = Math.floor(g/context.width);
              let cx = g % context.width;

              if (cy <= 0 || cy >= context.height - 1) continue;
              let acc4 = 0;
              let acc8 = 0;
              let cnt4 = 0;
              let cnt8_pos = 0;

              for (let dy = -1; dy <= 1; dy++) {
                for (let dx = -1; dx <= 1; dx++) {
                  if (dx === 0 && dy === 0) continue;
                  let nv = context.pixel_to_valid[(cy + dy)*context.width + ((cx + dx + context.width) % context.width)];

                  if (nv >= 0) {
                    if (smoothed_r[nv] > 1.0) { acc8 += smoothed_r[nv]; cnt8_pos++; }
                    if (smoothed_r[nv] > 4.0) { acc4 += smoothed_r[nv]; cnt4++; }
                  }
                }
              }
              if (cnt8_pos === 8)
                ph_updates.push([i, 0.85*(acc8/8.0)]);
            }
            for (let p = 0; p < ph_updates.length; p++) {
              let p_v = ph_updates[p][0];
              let p_z = active_zones[p_v];

              smoothed_r[p_v] = ph_updates[p][1];
              if (p_z >= 0) pinhole_touched_zones.add(p_z);
            }
          }
          if (pinhole_touched_zones.size > 0)
            this.conserveZoneTargetsUniformScanline(smoothed_r, active_zones, z_targets, pinhole_touched_zones);
        }

        for (let i = 0; i < n_valid; i++) {
          if (active_v_mask && active_v_mask[i] === 0) continue;
          let az = active_zones[i];
          let idx = context.valid_indices[i];
          let ay = (!is_ghsl_era && yr <= 1950 && island_arrival) ? island_arrival[idx] : -32000;
          let p4 = idx*4;
          let val = ((ay > -30000 && yr < ay) || (az >= 0 && z_targets[az].target_pop === 0)) ? 0 : smoothed_r[i];

          if (val > 0) {
            out_dv.setFloat32(p4, val, false);
            total_pop += val;
          } else {
            out_png.data[p4] = 0;
            out_png.data[p4 + 1] = 0;
            out_png.data[p4 + 2] = 0;
            out_png.data[p4 + 3] = 0;
          }
        }

        if (!is_ghsl_era)
          this.applyOneSidedSeamBlend(context, out_png.data, out_dv, { ...options, year: yr });
        year_summaries[yr] = { combined: Math.round(total_pop) };
        write_tasks.push({ data: out_png.data, height: context.height, out_path: out_png_path, width: context.width });
        if (write_tasks.length >= 6) await flushWriteBatch(write_tasks);
      }
      await flushWriteBatch(write_tasks);

      if (
        !options.skip_audit_write &&
        global.ViscountSubadminScaler &&
        typeof global.ViscountSubadminScaler.F_writeMassConservationAudit === "function" &&
        Object.keys(subadmin_year_stats).length > 0
      ) {
        global.ViscountSubadminScaler.F_writeMassConservationAudit(
          global.ViscountSubadminScaler.resolveProjectDirFromContext(context),
          subadmin_year_stats
        );
      }

      //Return statement
      return {
        elapsed_seconds: Number(((Date.now() - start_ms)/1000).toFixed(2)),
        subadmin_year_stats: subadmin_year_stats,
        year_summaries: year_summaries
      };
    }


    /**
     * Computes cached boundary-pinned interior weights `w_int` (`0` on zone borders, approaching `1` inside)
     * using an 8-neighbour chamfer distance transform so zone conservation never injects 1-px border steps.
     * @alias ViscountSubstrataMosaic.computeZoneInteriorWeights
     */
    static computeZoneInteriorWeights (arg0_context, arg1_active_zones) {
      let context = arg0_context;
      let az = arg1_active_zones;
      let n_valid = context.n_valid;
      let sig = 2166136261;

      for (let s_i = 0; s_i < n_valid; s_i += 8)
        sig = Math.imul(sig ^ (az[s_i] + 2), 16777619) >>> 0;

      if (context._last_zone_sig === sig && context._last_zone_w_int)
        return context._last_zone_w_int;

      let buckets = [];
      let d_max = 30;
      let h = context.height;
      let p2v = context.pixel_to_valid;
      let tent = new Uint8Array(n_valid).fill(d_max);
      let v_idx = context.valid_indices;
      let w = context.width;

      for (let d = 0; d < d_max; d++) buckets.push([]);
      for (let i = 0; i < n_valid; i++) {
        if (az[i] < 0) continue;
        let g = v_idx[i];
        let cx = g % w;
        let cy = Math.floor(g/w);
        let nbs = [
          p2v[cy*w + ((cx + w - 1) % w)],
          p2v[cy*w + ((cx + 1) % w)],
          (cy > 0) ? p2v[(cy - 1)*w + cx] : -1,
          (cy + 1 < h) ? p2v[(cy + 1)*w + cx] : -1
        ];

        for (let k = 0; k < 4; k++) {
          let nv = nbs[k];

          if (nv >= 0 && az[nv] >= 0 && az[nv] !== az[i]) {
            tent[i] = 0;
            buckets[0].push(i);
            break;
          }
        }
      }

      for (let d = 0; d < d_max; d++) {
        let q = buckets[d];

        for (let qi = 0; qi < q.length; qi++) {
          let cur = q[qi];

          if (d > tent[cur]) continue;
          let g = v_idx[cur];
          let cx = g % w;
          let cy = Math.floor(g/w);

          for (let dy = -1; dy <= 1; dy++) {
            let nr = cy + dy;

            if (nr < 0 || nr >= h) continue;
            for (let dx = -1; dx <= 1; dx++) {
              if (dx === 0 && dy === 0) continue;
              let nv = p2v[nr*w + ((cx + dx + w) % w)];

              if (nv < 0 || az[nv] < 0) continue;
              let nd = d + ((dx === 0 || dy === 0) ? 3 : 4);

              if (nd < d_max && nd < tent[nv]) {
                tent[nv] = nd;
                buckets[nd].push(nv);
              }
            }
          }
        }
      }

      let w_int = new Float32Array(n_valid);

      for (let i = 0; i < n_valid; i++) {
        let db = tent[i]/3.0;

        w_int[i] = 1.0 - Math.exp(-(db*db)/32.0);
      }
      context._last_zone_sig = sig;
      context._last_zone_w_int = w_int;

      //Return statement
      return w_int;
    }


    /**
     * Uniformly re-normalises specified zones (e.g. after isolated pinhole infill) using discrete scanline scaling
     * without interior/border bias.
     * @alias ViscountSubstrataMosaic.conserveZoneTargetsUniformScanline
     *
     * @param {Float32Array} arg0_field
     * @param {Int32Array} arg1_active_zones
     * @param {Array<Object>} arg2_zone_targets
     * @param {Set<number>|null} [arg3_touched_zones]
     */
    static conserveZoneTargetsUniformScanline (arg0_field, arg1_active_zones, arg2_zone_targets, arg3_touched_zones) {
      //Convert from parameters
      let active_zones = arg1_active_zones;
      let field = arg0_field;
      let touched_zones = arg3_touched_zones || null;
      let z_targets = arg2_zone_targets;

      //Guard clauses
      if (!field || !active_zones || !Array.isArray(z_targets) || z_targets.length === 0) return;

      //Declare local instance variables
      let curr_sums = new Float64Array(z_targets.length);
      let scalars = new Float64Array(z_targets.length).fill(1.0);

      //Function body
      for (let i = 0; i < field.length; i++) {
        let zid = active_zones[i];

        if (zid < 0 || field[i] <= 0) continue;
        if (touched_zones && !touched_zones.has(zid)) continue;
        curr_sums[zid] += field[i];
      }
      for (let z = 0; z < z_targets.length; z++) {
        if (touched_zones && !touched_zones.has(z)) continue;
        let tgt = z_targets[z] ? Number(z_targets[z].rural_target_pop) : -1;

        if (tgt > 0 && curr_sums[z] > 1e-6) {
          let sc = tgt/curr_sums[z];
          if (sc >= 0.80 && sc <= 1.25) scalars[z] = sc;
        }
      }
      for (let i = 0; i < field.length; i++) {
        let zid = active_zones[i];

        if (zid < 0 || field[i] <= 0) continue;
        if (touched_zones && !touched_zones.has(zid)) continue;
        if (scalars[zid] !== 1.0)
          field[i] = Math.max(1e-8, field[i]*scalars[zid]);
      }
    }


    /**
     * Re-normalises zone rural targets onto zone interiors while holding border pixels continuous (`w_int = 0`).
     * @alias ViscountSubstrataMosaic.conserveZoneTargetsInteriorPinned
     */
    static conserveZoneTargetsInteriorPinned (arg0_field, arg1_active_zones, arg2_w_int, arg3_zone_targets) {
      let f = arg0_field;
      let az = arg1_active_zones;
      let w_int = arg2_w_int;
      let z_targets = arg3_zone_targets;
      let fixed_s = new Float64Array(z_targets.length);
      let free_s = new Float64Array(z_targets.length);
      let mult = new Float64Array(z_targets.length).fill(1.0);

      for (let i = 0; i < f.length; i++) {
        if (f[i] <= 0 || az[i] < 0) continue;
        let wi = w_int[i];

        fixed_s[az[i]] += f[i]*(1.0 - wi);
        free_s[az[i]] += f[i]*wi;
      }
      for (let z = 0; z < z_targets.length; z++) {
        let tgt = z_targets[z].rural_target_pop;

        if (tgt > 0 && free_s[z] > 1e-6) {
          let m_val = (tgt - fixed_s[z])/free_s[z];

          mult[z] = (m_val >= 0.15 && m_val <= 6.0) ? m_val : -(tgt/(fixed_s[z] + free_s[z]));
        } else if (tgt > 0 && fixed_s[z] > 1e-6) {
          mult[z] = -(tgt/fixed_s[z]);
        }
      }
      for (let i = 0; i < f.length; i++) {
        let zid = az[i];

        if (f[i] <= 0 || zid < 0) continue;
        let mv = mult[zid];

        if (mv < 0) {
          f[i] = Math.max(1e-4, f[i]*(-mv));
        } else {
          let wi = w_int[i];

          f[i] = Math.max(1e-4, f[i]*((1.0 - wi) + wi*mv));
        }
      }
    }


    /**
     * Filters any zone list (`macro_entry`, `specialist_entries`, `national_epoch_entries`) to exclude pixels
     * claimed by a higher-`z_priority` project and adjusts `domain_fraction` proportionally on split border zones.
     * @alias ViscountSubstrataMosaic.filterMaskEntriesByOwnership
     *
     * @param {Array<Object>} arg0_entries
     * @param {Uint8Array} arg1_owner_z_grid
     * @param {number} arg2_proj_z
     */
    static filterMaskEntriesByOwnership (arg0_entries, arg1_owner_z_grid, arg2_proj_z) {
      //Convert from parameters
      let entries = Array.isArray(arg0_entries) ? arg0_entries : [];
      let owner_z_grid = arg1_owner_z_grid;
      let proj_z = Number(arg2_proj_z);

      //Function body
      for (let i = 0; i < entries.length; i++) {
        let entry = entries[i];
        if (!entry || !Array.isArray(entry.zones)) continue;

        for (let x = 0; x < entry.zones.length; x++) {
          let zone = entry.zones[x];
          if (!Array.isArray(zone.pixels) || zone.pixels.length === 0) continue;

          let orig_len = zone.pixels.length;
          let kept = [];
          for (let y = 0; y < orig_len; y++) {
            let idx = zone.pixels[y];
            if (owner_z_grid[idx] === 0 || owner_z_grid[idx] === proj_z)
              kept.push(idx);
          }

          if (kept.length !== orig_len) {
            let base_frac = (zone.domain_fraction !== undefined) ? zone.domain_fraction : 1.0;
            if (!zone.preserve_full_target && orig_len > 0)
              zone.domain_fraction = base_frac*(kept.length/orig_len);
            zone.pixels = kept;
          }
        }
      }
    }


    /**
     * Loads a generic Viscount regional manifest (`<project>_areal_masks.json5`) into the unified mosaic context.
     * @alias ViscountSubstrataMosaic.loadGenericProjectContext
     *
     * @param {Object} arg0_project_cfg
     * @param {Object} [arg1_options]
     *
     * @returns {Object|null}
     */
    static loadGenericProjectContext (arg0_project_cfg, arg1_options) {
      //Convert from parameters
      let proj_cfg = arg0_project_cfg;
      let options = (arg1_options) ? arg1_options : {};

      //Declare local instance variables
      let height = 2160;
      let root_dir = (options.project_root) ? options.project_root : ((fs.existsSync("./histmap/1.data_raw")) ?
        path.resolve(".") : ((typeof __dirname !== "undefined") ? path.resolve(__dirname, "../../..") : path.resolve(".")));
      let manifest_abs = path.resolve(root_dir, proj_cfg.areal_masks_manifest || "");
      let width = 4320;

      //Guard clauses
      if (!manifest_abs || !fs.existsSync(manifest_abs)) return null;

      //Function body
      let fallback_hab_mask = new Uint8Array(width*height);
      let manifest_obj = JSON5.parse(fs.readFileSync(manifest_abs, "utf8"));
      let n_pixels = width*height;
      let pixel_domain = new Uint8Array(n_pixels);
      let sources = manifest_obj.substrata_sources || {};
      let src_keys = Object.keys(sources);

      for (let i = 0; i < src_keys.length; i++) {
        let src = sources[src_keys[i]];
        let dom_code = (src.domain_code !== undefined) ? src.domain_code : (i + 1);
        let domain_mask_abs = src.domain_mask_png ? path.resolve(root_dir, src.domain_mask_png) : "";
        let sample_yr = (src.sample_year !== undefined) ? src.sample_year : 1000;
        let sample_path = path.join(root_dir, src.rasters_folder || "", `popc_${sample_yr}.png`);

        if (domain_mask_abs && fs.existsSync(domain_mask_abs)) {
          let dm_png = PNG.sync.read(fs.readFileSync(domain_mask_abs));

          for (let idx = 0; idx < n_pixels; idx++) {
            if (pixel_domain[idx] !== 0) continue;
            let p4 = idx*4;

            if (dm_png.data[p4 + 3] > 0 && (dm_png.data[p4] | dm_png.data[p4 + 1] | dm_png.data[p4 + 2]) !== 0)
              pixel_domain[idx] = dom_code;
          }
        }
        if (fs.existsSync(sample_path)) {
          let s_png = PNG.sync.read(fs.readFileSync(sample_path));
          for (let idx = 0; idx < n_pixels; idx++) {
            if (pixel_domain[idx] !== 0) continue;
            let p4 = idx*4;
            if ((s_png.data[p4] | s_png.data[p4 + 1] | s_png.data[p4 + 2] | s_png.data[p4 + 3]) !== 0)
              pixel_domain[idx] = dom_code;
          }
        }
        let paleo_sample_path = path.join(root_dir, src.rasters_folder || "", "popc_-10000.png");

        if (fs.existsSync(paleo_sample_path)) {
          let ps_png = PNG.sync.read(fs.readFileSync(paleo_sample_path));
          for (let idx = 0; idx < n_pixels; idx++) {
            if (pixel_domain[idx] !== 0) continue;
            let p4 = idx*4;
            if ((ps_png.data[p4] | ps_png.data[p4 + 1] | ps_png.data[p4 + 2] | ps_png.data[p4 + 3]) !== 0)
              pixel_domain[idx] = dom_code;
          }
        }
        let doc_px_abs = src.documented_site_pixels_json ? path.resolve(root_dir, src.documented_site_pixels_json) : "";

        if (doc_px_abs && fs.existsSync(doc_px_abs)) {
          let doc_obj = JSON.parse(fs.readFileSync(doc_px_abs, "utf8"));
          let px_list = Array.isArray(doc_obj.pixels) ? doc_obj.pixels : [];

          for (let p = 0; p < px_list.length; p++) {
            let sc = Math.max(0, Math.min(width - 1, Math.round(Number(px_list[p][0]))));
            let sr = Math.max(0, Math.min(height - 1, Math.round(Number(px_list[p][1]))));
            let lat = 90 - (sr + 0.5)*180/height;

            if (lat <= 74.0) fallback_hab_mask[sr*width + sc] = 1;
          }
        }
      }

      let hyde_1900_abs = path.resolve(root_dir, "histmap/2.data_cleaning/landuse_HYDE/rasters_scaled_to_global/popc_1900.png");

      if (fs.existsSync(hyde_1900_abs)) {
        let h19_png = PNG.sync.read(fs.readFileSync(hyde_1900_abs));
        let h19_dv = new DataView(h19_png.data.buffer, h19_png.data.byteOffset, h19_png.data.byteLength);

        for (let idx = 0; idx < n_pixels; idx++) {
          if (pixel_domain[idx] === 0) continue;
          let lat = 90 - (Math.floor(idx/width) + 0.5)*180/height;

          if (lat <= 74.0 && this.readPositiveFloat32(h19_png.data, h19_dv, idx*4) > 0)
            fallback_hab_mask[idx] = 1;
        }
      }

      let loadMaskGroup = function (arg0_list) {
        let out = [];
        let list = Array.isArray(arg0_list) ? arg0_list : [];
        for (let i = 0; i < list.length; i++) {
          let meta = list[i];
          let cfg_abs = path.resolve(root_dir, meta.json5_path || "");
          let png_abs = path.resolve(root_dir, meta.mask_path || "");
          if (!fs.existsSync(cfg_abs) || !fs.existsSync(png_abs)) continue;

          let m_json = JSON5.parse(fs.readFileSync(cfg_abs, "utf8"));
          let m_png = PNG.sync.read(fs.readFileSync(png_abs));
          let col_map = new Map();
          let zones = [];
          let reg_container = m_json.regions || m_json.subregions || {};
          let r_keys = Object.keys(reg_container);
          for (let x = 0; x < r_keys.length; x++) {
            let zc = reg_container[r_keys[x]];
            let z_pop = (zc && zc.population && typeof zc.population === "object") ? zc.population : {};
            let has_numeric_pop = Object.values(z_pop).some(function (arg0_v) { return Number.isFinite(Number(arg0_v)); });
            if (!has_numeric_pop) continue;
            let col = zc.colour || zc.color || zc.rgb;
            if (Array.isArray(col) && col.length >= 3) {
              col_map.set(`${col[0]},${col[1]},${col[2]}`, zones.length);
              zones.push({ colour: col, domain: zc.domain || null, domain_fraction: 1.0, key: zc.id || r_keys[x], pixels: [], population: z_pop });
            }
          }
          for (let idx = 0; idx < n_pixels; idx++) {
            if (pixel_domain[idx] === 0) continue;
            let p4 = idx*4;
            if (m_png.data[p4 + 3] === 0) continue;
            let z_idx = col_map.get(`${m_png.data[p4]},${m_png.data[p4 + 1]},${m_png.data[p4 + 2]}`);
            if (z_idx !== undefined) zones[z_idx].pixels.push(idx);
          }
          out.push({
            domain: meta.domain || m_json.domain,
            id: meta.id,
            orig_idx: i,
            priority: (meta.priority !== undefined) ? Number(meta.priority) : 0,
            zones: zones
          });
        }
        out.sort(function (arg0_a, arg1_b) {
          if (arg0_a.priority !== arg1_b.priority) return arg0_a.priority - arg1_b.priority;
          return arg0_a.orig_idx - arg1_b.orig_idx;
        });
        return out;
      };

      let valid_indices = [];
      let pixel_to_valid = new Int32Array(n_pixels).fill(-1);
      for (let idx = 0; idx < n_pixels; idx++) {
        if (pixel_domain[idx] > 0) {
          pixel_to_valid[idx] = valid_indices.length;
          valid_indices.push(idx);
        }
      }

      if (options.domain_only) {
        //Fast domain-only return for owner_z computation on skipped higher-z projects
        return {
          fallback_hab_mask: fallback_hab_mask,
          height: height,
          key: proj_cfg.key,
          manifest: manifest_obj,
          n_valid: valid_indices.length,
          order: proj_cfg.order,
          pixel_domain: pixel_domain,
          pixel_to_valid: pixel_to_valid,
          root_dir: root_dir,
          seam_feather_px: proj_cfg.seam_feather_px || 24,
          valid_indices: Int32Array.from(valid_indices),
          width: width,
          z_priority: proj_cfg.z_priority
        };
      }

      //Return statement
      let raw_nat_masks = (Array.isArray(manifest_obj.national_epoch_masks) && manifest_obj.national_epoch_masks.length > 0) ?
        manifest_obj.national_epoch_masks :
        (Array.isArray(manifest_obj.chapter_masks) ? manifest_obj.chapter_masks : []);

      return {
        fallback_hab_mask: fallback_hab_mask,
        height: height,
        hyde_years: (typeof global.landuse_HYDE !== "undefined" && typeof global.landuse_HYDE.getOverlappingYears === "function") ?
          global.landuse_HYDE.getOverlappingYears() :
          ((global.config?.defines?.NWM?.years) ? config.defines.NWM.years.slice().sort((a, b) => a - b) : (manifest_obj.hyde_years || [])),
        key: proj_cfg.key,
        macro_entry: manifest_obj.macro_mask ? loadMaskGroup([manifest_obj.macro_mask])[0] || null : null,
        manifest: manifest_obj,
        n_valid: valid_indices.length,
        national_epoch_entries: loadMaskGroup(raw_nat_masks),
        order: proj_cfg.order,
        pixel_domain: pixel_domain,
        pixel_to_valid: pixel_to_valid,
        root_dir: root_dir,
        seam_feather_px: proj_cfg.seam_feather_px || 24,
        specialist_entries: loadMaskGroup(manifest_obj.specialist_masks),
        valid_indices: Int32Array.from(valid_indices),
        width: width,
        z_priority: proj_cfg.z_priority
      };
    }


    /**
     * Loads and decodes a float32/RGBA PNG raster asynchronously via native sharp when available,
     * falling back to `pngjs` when unavailable.
     * @alias ViscountSubstrataMosaic.loadRGBAFastAsync
     *
     * @param {string} arg0_file_path
     *
     * @returns {Promise<{data: Buffer, height: number, width: number}|null>}
     */
    static async loadRGBAFastAsync (arg0_file_path) {
      //Convert from parameters
      let file_path = arg0_file_path;

      //Guard clauses
      if (!file_path || !fs.existsSync(file_path)) return null;

      //Function body
      if (global.GeoPNG && typeof global.GeoPNG.loadRawRGBAAsync === "function")
        return await global.GeoPNG.loadRawRGBAAsync(file_path);

      let p_obj = PNG.sync.read(fs.readFileSync(file_path));

      //Return statement
      return { data: p_obj.data, height: p_obj.height, width: p_obj.width };
    }


    /**
     * Loads and caches the modern (`2026 AD`) Hollinger land-area binary mask (`1 = modern land`, `0 = modern sea / exposed palaeoshelf`)
     * so exposed Hollinger palaeoshelf pixels can be identified without touching inland unmasked regions.
     * @alias ViscountSubstrataMosaic.loadModernLandMask
     *
     * @param {string} [arg0_root_dir]
     *
     * @returns {Uint8Array|null}
     */
    static loadModernLandMask (arg0_root_dir) {
      //Convert from parameters
      let root_dir = (arg0_root_dir) ? arg0_root_dir : ((fs.existsSync("./histmap/1.data_raw")) ?
        path.resolve(".") : ((typeof __dirname !== "undefined") ? path.resolve(__dirname, "../../..") : path.resolve(".")));

      //Guard clauses
      if (global._viscount_modern_land_mask_2026) return global._viscount_modern_land_mask_2026;

      //Declare local instance variables
      let height = 2160;
      let la_path = path.join(root_dir, "histmap/1.data_raw/landuse_Hollinger/landarea/3.rasters/land_area_2026.png");
      let n_pixels = 4320*2160;
      let width = 4320;

      if (!fs.existsSync(la_path)) return null;

      //Function body
      let la_png = PNG.sync.read(fs.readFileSync(la_path));
      let la_dv = new DataView(la_png.data.buffer, la_png.data.byteOffset, la_png.data.byteLength);
      let mask = new Uint8Array(n_pixels);

      if (la_png.width === width && la_png.height === height) {
        for (let idx = 0; idx < n_pixels; idx++) {
          if (this.readPositiveFloat32(la_png.data, la_dv, idx*4) > 0) mask[idx] = 1;
        }
      }
      global._viscount_modern_land_mask_2026 = mask;

      //Return statement
      return mask;
    }


    /**
     * Smoothly propagates calibrated coastal log-scalars outward onto exposed Hollinger palaeoshelf pixels
     * (`modern_land_mask === 0 && active_zone_of_v < 0 && base_rural > 0`) via multi-source BFS seeding
     * followed by 50 iterations of 2D isotropic Gauss-Seidel harmonic Laplace relaxation, preserving all
     * modern-land zone targets and 5-arcmin palaeoriver kriging micro-detail with zero coastline cliffs.
     * @alias ViscountSubstrataMosaic.propagateHarmonicPaleoshelfCalibration
     *
     * @param {Object} arg0_context
     * @param {Float32Array} arg1_rural_valid
     * @param {Float32Array} arg2_base_rural
     * @param {Int32Array} arg3_active_zone_of_v
     * @param {Uint8Array|null} [arg4_active_v_mask]
     * @param {Uint8Array|null} [arg5_modern_land_mask]
     *
     * @returns {number} Count of exposed palaeoshelf pixels harmonically calibrated
     */
    static propagateHarmonicPaleoshelfCalibration (
      arg0_context,
      arg1_rural_valid,
      arg2_base_rural,
      arg3_active_zone_of_v,
      arg4_active_v_mask,
      arg5_modern_land_mask
    ) {
      //Convert from parameters
      let context = arg0_context;
      let rural_valid = arg1_rural_valid;
      let base_rural = arg2_base_rural;
      let active_zone_of_v = arg3_active_zone_of_v;
      let active_v_mask = arg4_active_v_mask || null;
      let modern_land_mask = arg5_modern_land_mask || this.loadModernLandMask(context && context.root_dir);

      //Guard clauses
      if (!context || !rural_valid || !base_rural || !active_zone_of_v || !modern_land_mask) return 0;

      //Declare local instance variables
      let dirs = [
        [-1, 0, 1.0], [1, 0, 1.0], [0, -1, 1.0], [0, 1, 1.0],
        [-1, -1, 0.5], [-1, 1, 0.5], [1, -1, 0.5], [1, 1, 0.5]
      ];
      let height = context.height || 2160;
      let n_valid = context.n_valid;
      let p2v = context.pixel_to_valid;
      let shelf_list = [];
      let v_idx = context.valid_indices;
      let width = context.width || 4320;

      //Function body
      for (let v = 0; v < n_valid; v++) {
        if (active_v_mask && active_v_mask[v] === 0) continue;
        if (active_zone_of_v[v] < 0 && base_rural[v] > 0 && modern_land_mask[v_idx[v]] === 0)
          shelf_list.push(v);
      }
      if (shelf_list.length === 0) return 0;

      //1. Identify Dirichlet seeds (calibrated modern-land pixels) & shelf pixels
      let is_shelf = new Uint8Array(n_valid);
      let log_s = new Float32Array(n_valid);
      let state = new Uint8Array(n_valid); //0 = untouched, 1 = shelf_unseeded, 2 = shelf_seeded, 3 = coastal_dirichlet
      let queue = [];

      for (let i = 0; i < shelf_list.length; i++) {
        let v = shelf_list[i];

        is_shelf[v] = 1;
        state[v] = 1;
      }

      for (let v = 0; v < n_valid; v++) {
        if (active_v_mask && active_v_mask[v] === 0) continue;
        if (active_zone_of_v[v] >= 0 && base_rural[v] > 0 && rural_valid[v] > 0) {
          let ratio = rural_valid[v]/base_rural[v];

          log_s[v] = Math.log(Math.max(1e-4, Math.min(1e4, ratio)));
          state[v] = 3;
        }
      }

      //Seed multi-source BFS from every coastal Dirichlet pixel adjacent (8-connected) to a shelf pixel
      for (let i = 0; i < shelf_list.length; i++) {
        let v = shelf_list[i];
        let g = v_idx[v];
        let c = g % width;
        let r = Math.floor(g/width);
        let acc = 0;
        let wsum = 0;

        for (let d = 0; d < 8; d++) {
          let nr = r + dirs[d][0];

          if (nr < 0 || nr >= height) continue;
          let nv = p2v[nr*width + ((c + dirs[d][1] + width) % width)];

          if (nv >= 0 && state[nv] === 3) {
            let wt = dirs[d][2];

            acc += wt*log_s[nv];
            wsum += wt;
          }
        }
        if (wsum > 0) {
          log_s[v] = acc/wsum;
          state[v] = 2;
          queue.push(v);
        }
      }

      //Expand multi-source BFS across all connected shelf pixels
      let head = 0;
      while (head < queue.length) {
        let cur = queue[head++];
        let g = v_idx[cur];
        let c = g % width;
        let r = Math.floor(g/width);
        let cur_ls = log_s[cur];

        for (let d = 0; d < 8; d++) {
          let nr = r + dirs[d][0];

          if (nr < 0 || nr >= height) continue;
          let nv = p2v[nr*width + ((c + dirs[d][1] + width) % width)];

          if (nv >= 0 && state[nv] === 1) {
            log_s[nv] = cur_ls;
            state[nv] = 2;
            queue.push(nv);
          }
        }
      }

      //Bridge detached palaeo-banks separated by narrow 1-4 px water channels from calibrated modern coasts
      let unseeded = [];
      for (let i = 0; i < shelf_list.length; i++) {
        let v = shelf_list[i];
        if (state[v] === 1) unseeded.push(v);
      }
      if (unseeded.length > 0) {
        let bridge_q = [];
        for (let i = 0; i < unseeded.length; i++) {
          let v = unseeded[i];
          let g = v_idx[v];
          let c = g % width;
          let r = Math.floor(g/width);
          let best_d2 = 999;
          let best_ls = 0;
          let found = false;

          for (let dy = -6; dy <= 6; dy++) {
            let nr = r + dy;

            if (nr < 0 || nr >= height) continue;
            let row_off = nr*width;

            for (let dx = -6; dx <= 6; dx++) {
              let d2 = dy*dy + dx*dx;

              if (d2 === 0 || d2 >= best_d2) continue;
              let nv = p2v[row_off + ((c + dx + width) % width)];

              if (nv >= 0 && state[nv] >= 2) {
                best_d2 = d2;
                best_ls = log_s[nv];
                found = true;
              }
            }
          }
          if (found) {
            log_s[v] = best_ls;
            state[v] = 2;
            bridge_q.push(v);
          }
        }
        let b_head = 0;
        while (b_head < bridge_q.length) {
          let cur = bridge_q[b_head++];
          let g = v_idx[cur];
          let c = g % width;
          let r = Math.floor(g/width);
          let cur_ls = log_s[cur];

          for (let d = 0; d < 8; d++) {
            let nr = r + dirs[d][0];

            if (nr < 0 || nr >= height) continue;
            let nv = p2v[nr*width + ((c + dirs[d][1] + width) % width)];

            if (nv >= 0 && state[nv] === 1) {
              log_s[nv] = cur_ls;
              state[nv] = 2;
              bridge_q.push(nv);
            }
          }
        }
      }

      //2. 50 iterations of 2D isotropic Gauss-Seidel harmonic Laplace relaxation on seeded shelf pixels
      let active_shelf = [];
      for (let i = 0; i < shelf_list.length; i++) {
        let v = shelf_list[i];
        if (state[v] === 2) active_shelf.push(v);
      }
      if (active_shelf.length === 0) return 0;

      let n_iter = 50;
      for (let it = 0; it < n_iter; it++) {
        let forward = (it % 2 === 0);
        let start_i = forward ? 0 : (active_shelf.length - 1);
        let end_i = forward ? active_shelf.length : -1;
        let step_i = forward ? 1 : -1;

        for (let i = start_i; i !== end_i; i += step_i) {
          let v = active_shelf[i];
          let g = v_idx[v];
          let c = g % width;
          let r = Math.floor(g/width);
          let acc = 0;
          let wsum = 0;

          for (let d = 0; d < 8; d++) {
            let nr = r + dirs[d][0];

            if (nr < 0 || nr >= height) continue;
            let nv = p2v[nr*width + ((c + dirs[d][1] + width) % width)];

            if (nv >= 0 && state[nv] >= 2) {
              let wt = dirs[d][2];

              acc += wt*log_s[nv];
              wsum += wt;
            }
          }
          if (wsum > 0) log_s[v] = acc/wsum;
        }
      }

      //3. Apply harmonic scalar to exposed palaeoshelf pixels
      for (let i = 0; i < active_shelf.length; i++) {
        let v = active_shelf[i];
        rural_valid[v] = Math.max(1e-8, base_rural[v]*Math.exp(log_s[v]));
      }

      //Return statement
      return active_shelf.length;
    }


    /**
     * Safely reads a positive big-endian IEEE-754 `float32` value from a PNG RGBA buffer.
     * @alias ViscountSubstrataMosaic.readPositiveFloat32
     *
     * @param {Buffer|Uint8Array} arg0_png_data
     * @param {DataView} arg1_data_view
     * @param {number} arg2_byte_offset
     *
     * @returns {number}
     */
    static readPositiveFloat32 (arg0_png_data, arg1_data_view, arg2_byte_offset) {
      //Convert from parameters
      let png_data = arg0_png_data;
      let data_view = arg1_data_view;
      let p4 = arg2_byte_offset;

      //Guard clauses
      if ((png_data[p4] | png_data[p4 + 1] | png_data[p4 + 2] | png_data[p4 + 3]) === 0)
        return 0;

      //Declare local instance variables
      let val = data_view.getFloat32(p4, false);

      //Return statement
      return (Number.isFinite(val) && val > 0) ? val : 0;
    }


    /**
     * Enforces inverse (`z-index`) precedence across an ordered array of active Viscount project contexts
     * (`z_priority` descending: `14` down to `1`). Higher-order projects lock their active pixels first;
     * lower-order projects drop superseded pixels and receive one-sided $C^1$ cosine seam blend tables.
     * @alias ViscountSubstrataMosaic.resolveMultiProjectZIndexLocks
     *
     * @param {Array<Object>} arg0_ordered_contexts
     * @param {Object} [arg1_options]
     *
     * @returns {Object} `{ owner_z_grid: Uint8Array, stats: Array<Object> }`
     */
    static resolveMultiProjectZIndexLocks (arg0_ordered_contexts, arg1_options) {
      //Convert from parameters
      let ordered_contexts = Array.isArray(arg0_ordered_contexts) ? arg0_ordered_contexts.slice() : [];
      let options = (arg1_options) ? arg1_options : {};

      //Declare local instance variables
      let cached_owner_z = (options.cached_owner_z && options.cached_owner_z.owner_z_grid) ? options.cached_owner_z : null;
      let height = 2160;
      let n_pixels = 4320*2160;
      let owner_z_grid = cached_owner_z ? cached_owner_z.owner_z_grid : new Uint8Array(n_pixels);
      let owner_z_grid_pre1ad = cached_owner_z ? (cached_owner_z.owner_z_grid_pre1ad || cached_owner_z.owner_z_grid) : new Uint8Array(n_pixels);
      let stats = [];
      let temporal_overrides = [];
      let width = 4320;

      //Sort strictly descending by z_priority (14 -> 1)
      ordered_contexts.sort(function (arg0_a, arg1_b) {
        return (arg1_b.z_priority || arg1_b.order || 0) - (arg0_a.z_priority || arg0_a.order || 0);
      });

      if (!cached_owner_z) {
        let registry = (global.StadesterPartitionIO && typeof global.StadesterPartitionIO.loadPrecedenceRegistry === "function") ?
          global.StadesterPartitionIO.loadPrecedenceRegistry(options.precedence_config_path) : { projects_by_key: {}, temporal_iso3_overrides: [] };
        temporal_overrides = Array.isArray(registry.temporal_iso3_overrides) ? registry.temporal_iso3_overrides : [];
        let root_dir_ref = options.project_root || (ordered_contexts[0] && ordered_contexts[0].root_dir) || process.cwd();
        let ov_claim_post_exclude = new Map();
        let ov_claim_pre_z = [];

        for (let t_i = 0; t_i < temporal_overrides.length; t_i++) {
          let ov = temporal_overrides[t_i];
          let owner_key = String(ov.owner_project || "").toUpperCase();
          let owner_ctx = ordered_contexts.find(function (arg0_c) { return String(arg0_c.key || "").toUpperCase() === owner_key; });
          let owner_reg = (registry.projects_by_key && registry.projects_by_key[owner_key]) ? registry.projects_by_key[owner_key] : null;
          let ov_z = owner_ctx ? Number(owner_ctx.z_priority || owner_ctx.order || 0) : Number(owner_reg ? (owner_reg.z_priority || owner_reg.order || 0) : 0);
          if (ov_z <= 0 || !ov.mask_paths || typeof ov.mask_paths !== "object") continue;

          let combined_m = new Uint8Array(n_pixels);
          let mask_keys = Object.keys(ov.mask_paths);
          for (let m_k = 0; m_k < mask_keys.length; m_k++) {
            let m_abs = path.resolve(root_dir_ref, ov.mask_paths[mask_keys[m_k]]);
            if (!fs.existsSync(m_abs)) continue;
            let m_png = PNG.sync.read(fs.readFileSync(m_abs));
            for (let idx = 0; idx < n_pixels; idx++) {
              let p4 = idx*4;
              if (m_png.data[p4 + 3] > 0 && (m_png.data[p4] | m_png.data[p4 + 1] | m_png.data[p4 + 2]) !== 0)
                combined_m[idx] = 1;
            }
          }
          ov_claim_post_exclude.set(owner_key, combined_m);
          ov_claim_pre_z.push({ mask: combined_m, z: ov_z });
        }

        //Function body
        for (let i = 0; i < ordered_contexts.length; i++) {
          let ctx = ordered_contexts[i];
          let exclude_post = ov_claim_post_exclude.get(String(ctx.key || "").toUpperCase()) || null;
          let old_valid = ctx.valid_indices || [];
          let proj_z = Number(ctx.z_priority || ctx.order || 1);

          for (let x = 0; x < old_valid.length; x++) {
            let idx = old_valid[x];
            if (owner_z_grid_pre1ad[idx] === 0) owner_z_grid_pre1ad[idx] = proj_z;
            if (owner_z_grid[idx] === 0 && (!exclude_post || exclude_post[idx] === 0)) owner_z_grid[idx] = proj_z;
          }
        }

        //Explicitly enforce temporal pre-1 AD ISO3 mask ownership on owner_z_grid_pre1ad (zero bbox clips; ESH unaffected)
        for (let t_i = 0; t_i < ov_claim_pre_z.length; t_i++) {
          let ov_entry = ov_claim_pre_z[t_i];
          let ov_m = ov_entry.mask;
          let ov_z = ov_entry.z;
          for (let idx = 0; idx < n_pixels; idx++) {
            if (ov_m[idx] === 1) owner_z_grid_pre1ad[idx] = ov_z;
          }
        }
      }

      //Keep pixels owned by this project in EITHER temporal regime, tracking active masks per regime
      let combined_owner_filter = function (arg0_owner_post, arg1_owner_pre, arg2_proj_z) {
        let out_grid = new Uint8Array(n_pixels);
        for (let k = 0; k < n_pixels; k++) {
          if (arg0_owner_post[k] === arg2_proj_z || arg1_owner_pre[k] === arg2_proj_z)
            out_grid[k] = arg2_proj_z;
        }
        return out_grid;
      };

      for (let i = 0; i < ordered_contexts.length; i++) {
        let ctx = ordered_contexts[i];
        let kept_valid = [];
        let old_valid = ctx.valid_indices || [];
        let proj_z = Number(ctx.z_priority || ctx.order || 1);
        let superseded_count = 0;

        for (let x = 0; x < old_valid.length; x++) {
          let idx = old_valid[x];
          if (owner_z_grid[idx] === proj_z || owner_z_grid_pre1ad[idx] === proj_z) {
            kept_valid.push(idx);
          } else {
            superseded_count++;
            if (ctx.pixel_domain) ctx.pixel_domain[idx] = 0;
            if (ctx.pixel_to_valid) ctx.pixel_to_valid[idx] = -1;
          }
        }

        if (superseded_count > 0 || temporal_overrides.length > 0 || cached_owner_z) {
          let new_px_to_v = new Int32Array(n_pixels).fill(-1);
          for (let x = 0; x < kept_valid.length; x++)
            new_px_to_v[kept_valid[x]] = x;

          ctx.n_valid = kept_valid.length;
          ctx.pixel_to_valid = new_px_to_v;
          ctx.valid_indices = Int32Array.from(kept_valid);

          let keep_mask_grid = combined_owner_filter(owner_z_grid, owner_z_grid_pre1ad, proj_z);
          if (ctx.macro_entry)
            this.filterMaskEntriesByOwnership([ctx.macro_entry], keep_mask_grid, proj_z);
          this.filterMaskEntriesByOwnership(ctx.specialist_entries, keep_mask_grid, proj_z);
          this.filterMaskEntriesByOwnership(ctx.national_epoch_entries, keep_mask_grid, proj_z);
        }

        let active_v_post1ad = new Uint8Array(kept_valid.length);
        let active_v_pre1ad = new Uint8Array(kept_valid.length);
        for (let x = 0; x < kept_valid.length; x++) {
          let g = kept_valid[x];
          if (owner_z_grid[g] === proj_z) active_v_post1ad[x] = 1;
          if (owner_z_grid_pre1ad[g] === proj_z) active_v_pre1ad[x] = 1;
        }
        ctx.active_v_post1ad = active_v_post1ad;
        ctx.active_v_pre1ad = active_v_pre1ad;

        //Construct isotropic 8-neighbour Euclidean chamfer seam belts for post-1AD and pre-1AD regimes
        let seam_px = Number(options.seam_feather_px || ctx.seam_feather_px || 24);
        let seam_belt = ViscountSubstrataSeamBlend.buildChamferSeamBelt(ctx, owner_z_grid, proj_z, seam_px);
        let seam_belt_pre1ad = ViscountSubstrataSeamBlend.buildChamferSeamBelt(ctx, owner_z_grid_pre1ad, proj_z, seam_px);

        ctx.superseded_pixel_count = superseded_count;
        ctx.z_seam_blend = seam_belt;
        ctx.z_seam_blend_pre1ad = seam_belt_pre1ad;

        stats.push({
          kept_pixels: kept_valid.length,
          key: ctx.key,
          seam_belt_pixels: seam_belt.belt_v_indices.length,
          superseded_pixels: superseded_count,
          z_priority: proj_z
        });
      }

      //Return statement
      return { owner_z_grid: owner_z_grid, owner_z_grid_pre1ad: owner_z_grid_pre1ad, stats: stats };
    }


    /**
     * Resolves a region's target population at `arg1_year` from exact keys, `[min, max]` geometric means
     * or linear interpolation.
     * @alias ViscountSubstrataMosaic.resolveZoneTargetPopulation
     *
     * @param {Object} arg0_pop_dict
     * @param {number} arg1_year
     *
     * @returns {number}
     */
    static resolveZoneTargetPopulation (arg0_pop_dict, arg1_year) {
      //Convert from parameters
      let pop_dict = arg0_pop_dict;
      let year = Number(arg1_year);

      //Guard clauses
      if (!pop_dict || typeof pop_dict !== "object") return -1;

      //Function body
      let extractScalar = function (arg0_val) {
        if (Array.isArray(arg0_val) && arg0_val.length >= 2) {
          let a = Number(arg0_val[0]);
          let b = Number(arg0_val[1]);
          if (a > 0 && b > 0) return Math.sqrt(a*b);
          return 0.5*(a + b);
        }
        let n = Number(arg0_val);
        return Number.isFinite(n) ? n : -1;
      };

      if (pop_dict[year] !== undefined) {
        let exact = extractScalar(pop_dict[year]);
        if (exact >= 0) return exact;
      }

      let yrs = Object.keys(pop_dict).map(Number).filter(Number.isFinite).sort(function (arg0_a, arg1_b) { return arg0_a - arg1_b; });
      if (yrs.length === 0) return -1;
      if (year === yrs[0]) return extractScalar(pop_dict[yrs[0]]);
      if (year < yrs[0]) {
        let pre_gap = yrs[0] - year;

        if ((year >= 1800 && pre_gap <= 5) || (year < 1800 && pre_gap <= 100))
          return extractScalar(pop_dict[yrs[0]]);
        return -1;
      }
      if (year >= yrs[yrs.length - 1]) return extractScalar(pop_dict[yrs[yrs.length - 1]]);

      for (let i = 0; i < yrs.length - 1; i++) {
        if (year >= yrs[i] && year <= yrs[i + 1]) {
          let v0 = extractScalar(pop_dict[yrs[i]]);
          let v1 = extractScalar(pop_dict[yrs[i + 1]]);
          let t = (year - yrs[i])/Math.max(1, yrs[i + 1] - yrs[i]);
          return (1 - t)*v0 + t*v1;
        }
      }

      //Return statement
      return -1;
    }


    /**
     * Saves a packed RGBA buffer asynchronously via native sharp when available,
     * falling back to `pngjs` when unavailable.
     * @alias ViscountSubstrataMosaic.saveRGBAFastAsync
     *
     * @param {string} arg0_file_path
     * @param {Buffer|Uint8Array} arg1_data
     * @param {number} [arg2_width=4320]
     * @param {number} [arg3_height=2160]
     *
     * @returns {Promise<string|null>}
     */
    static async saveRGBAFastAsync (arg0_file_path, arg1_data, arg2_width, arg3_height) {
      //Convert from parameters
      let file_path = arg0_file_path;
      let data = arg1_data;
      let width = (arg2_width !== undefined) ? Number(arg2_width) : 4320;
      let height = (arg3_height !== undefined) ? Number(arg3_height) : 2160;

      //Guard clauses
      if (!file_path || !data) return null;

      //Function body
      if (global.GeoPNG && typeof global.GeoPNG.saveRawRGBAAsync === "function")
        return await global.GeoPNG.saveRawRGBAAsync({ data: data, file_path: file_path, height: height, width: width });

      let out_png = new PNG({ colorType: 6, height: height, width: width });
      Buffer.from(data.buffer, data.byteOffset, data.byteLength).copy(out_png.data);
      fs.writeFileSync(file_path, PNG.sync.write(out_png, { colorType: 6, deflateLevel: 1, filterType: 0 }));

      //Return statement
      return file_path;
    }


    /**
     * Snaps thin (`1–3 px`) uncovered frontier slivers onto adjacent active zone candidates before
     * Pass 2 mass conservation so perimeter mismatches between kriged rasters and domain/areal masks
     * never remain uncalibrated along sovereign Viscount borders or coastlines whilst preserving bulk
     * unmasked interiors (`>= 5x5` uncovered cores plus their `3 px` margins).
     * @alias ViscountSubstrataMosaic.snapThinUncoveredFringeToActiveZones
     *
     * @param {Object} arg0_context
     * @param {Int32Array} arg1_hi_cand_of_v
     * @param {Array<Object>} arg2_cand_list
     * @param {Float32Array} arg3_pre_higher_rural
     * @param {Uint8Array|null} [arg4_active_v_mask]
     *
     * @returns {number} Count of snapped fringe pixels
     */
    static snapThinUncoveredFringeToActiveZones (arg0_context, arg1_hi_cand_of_v, arg2_cand_list, arg3_pre_higher_rural, arg4_active_v_mask, arg5_modern_land_mask) {
      //Convert from parameters
      let context = arg0_context;
      let hi_cand_of_v = arg1_hi_cand_of_v;
      let cand_list = arg2_cand_list;
      let pre_higher_rural = arg3_pre_higher_rural;
      let active_v_mask = arg4_active_v_mask || null;
      let modern_land_mask = arg5_modern_land_mask || null;

      //Guard clauses
      if (!context || !hi_cand_of_v || !Array.isArray(cand_list) || cand_list.length === 0) return 0;

      //Declare local instance variables
      let core_list = [];
      let dirs4 = [[-1, 0], [1, 0], [0, -1], [0, 1]];
      let dirs8 = [[-1, -1], [-1, 1], [1, -1], [1, 1]];
      let height = context.height || 2160;
      let is_bulk = new Uint8Array(context.n_valid);
      let is_uncov = new Uint8Array(context.n_valid);
      let n_valid = context.n_valid;
      let p2v = context.pixel_to_valid;
      let snapped_count = 0;
      let uncov_list = [];
      let v_idx = context.valid_indices;
      let width = context.width || 4320;

      //Function body
      for (let v = 0; v < n_valid; v++) {
        if (modern_land_mask && modern_land_mask[v_idx[v]] === 0) continue;
        if ((!active_v_mask || active_v_mask[v] !== 0) && hi_cand_of_v[v] < 0) {
          is_uncov[v] = 1;
          uncov_list.push(v);
        }
      }
      if (uncov_list.length === 0) return 0;

      for (let i = 0; i < uncov_list.length; i++) {
        let v = uncov_list[i];
        let g = v_idx[v];
        let c = g % width;
        let r = Math.floor(g/width);

        if (r < 2 || r >= height - 2) continue;
        let all_uncov = true;

        for (let dy = -2; dy <= 2 && all_uncov; dy++) {
          let row_off = (r + dy)*width;

          for (let dx = -2; dx <= 2; dx++) {
            let nv = p2v[row_off + ((c + dx + width) % width)];

            if (nv < 0 || is_uncov[nv] === 0) {
              all_uncov = false;
              break;
            }
          }
        }
        if (all_uncov) core_list.push(v);
      }

      for (let i = 0; i < core_list.length; i++) {
        let v = core_list[i];
        let g = v_idx[v];
        let c = g % width;
        let r = Math.floor(g/width);

        for (let dy = -3; dy <= 3; dy++) {
          let nr = r + dy;

          if (nr < 0 || nr >= height) continue;
          let row_off = nr*width;

          for (let dx = -3; dx <= 3; dx++) {
            let nv = p2v[row_off + ((c + dx + width) % width)];

            if (nv >= 0 && is_uncov[nv] === 1) is_bulk[nv] = 1;
          }
        }
      }

      for (let step = 0; step < 3; step++) {
        let updates = [];

        for (let i = 0; i < uncov_list.length; i++) {
          let v = uncov_list[i];

          if (hi_cand_of_v[v] >= 0 || is_bulk[v] === 1) continue;
          let g = v_idx[v];
          let c = g % width;
          let found_cid = -1;
          let r = Math.floor(g/width);

          for (let d = 0; d < 4; d++) {
            let nr = r + dirs4[d][0];

            if (nr < 0 || nr >= height) continue;
            let nv = p2v[nr*width + ((c + dirs4[d][1] + width) % width)];

            if (nv >= 0 && hi_cand_of_v[nv] >= 0) {
              found_cid = hi_cand_of_v[nv];
              break;
            }
          }
          if (found_cid < 0) {
            for (let d = 0; d < 4; d++) {
              let nr = r + dirs8[d][0];

              if (nr < 0 || nr >= height) continue;
              let nv = p2v[nr*width + ((c + dirs8[d][1] + width) % width)];

              if (nv >= 0 && hi_cand_of_v[nv] >= 0) {
                found_cid = hi_cand_of_v[nv];
                break;
              }
            }
          }
          if (found_cid >= 0) updates.push([v, found_cid]);
        }
        if (updates.length === 0) break;
        for (let u = 0; u < updates.length; u++) {
          let cid = updates[u][1];
          let v = updates[u][0];

          hi_cand_of_v[v] = cid;
          cand_list[cid].orig_v++;
          if (pre_higher_rural && pre_higher_rural[v] > 0)
            cand_list[cid].orig_base_sum += pre_higher_rural[v];
          snapped_count++;
        }
      }

      //Return statement
      return snapped_count;
    }


    /**
     * Globally interpolates calibration log-scalars `L(v, t) = log(cal / base)` across any temporal uncovered
     * chapter gaps (`active_zone_series[t][v] < 0 && base_rural_series[t][v] > 0`, `yr < 1975`) from nearest
     * earlier and later covered epochs, eliminating 1,000-yr coverage-hole collapses (e.g. PHL/TLS -400..1100,
     * CZE/MDA, Pechora <=0 AD, BTN 1750..1760) without modifying any attested covered zone.
     * @alias ViscountSubstrataMosaic.interpolateUncoveredTemporalGaps
     *
     * @param {Object} arg0_context
     * @param {Array<number>} arg1_hyde_years
     * @param {Array<Float32Array|null>} arg2_base_rural_series
     * @param {Array<Float32Array>} arg3_calibrated_series
     * @param {Array<Int32Array|null>} arg4_active_zone_series
     *
     * @returns {number} Count of uncovered pixel-epochs harmonised
     */
    static interpolateUncoveredTemporalGaps (
      arg0_context,
      arg1_hyde_years,
      arg2_base_rural_series,
      arg3_calibrated_series,
      arg4_active_zone_series
    ) {
      //Convert from parameters
      let active_zone_series = arg4_active_zone_series;
      let base_series = arg2_base_rural_series;
      let cal_series = arg3_calibrated_series;
      let context = arg0_context;
      let hyde_years = arg1_hyde_years;

      //Guard clauses
      if (!context || !Array.isArray(hyde_years) || !Array.isArray(base_series) || !Array.isArray(cal_series) || !Array.isArray(active_zone_series))
        return 0;

      //Declare local instance variables
      let n_valid = context.n_valid;
      let pre_idx = [];
      let patched = 0;

      for (let t = 0; t < hyde_years.length; t++) {
        if (hyde_years[t] < 1975 && base_series[t] && cal_series[t] && active_zone_series[t])
          pre_idx.push(t);
      }
      let m = pre_idx.length;
      if (m < 2) return 0;

      //Pre-compute covered log-scalars per pre-1975 epoch (NaN if uncovered or zero base)
      let prev_cov_t = new Int16Array(n_valid).fill(-1);
      let prev_cov_l = new Float32Array(n_valid);
      let next_cov_t = new Int16Array(n_valid).fill(-1);
      let next_cov_l = new Float32Array(n_valid);
      let left_t_all = new Array(m);
      let left_l_all = new Array(m);

      //Forward pass: record nearest earlier covered epoch & log-scalar for each pixel
      for (let k = 0; k < m; k++) {
        let t = pre_idx[k];
        let az = active_zone_series[t];
        let b_arr = base_series[t];
        let c_arr = cal_series[t];
        let lt = new Int16Array(n_valid);
        let ll = new Float32Array(n_valid);

        for (let v = 0; v < n_valid; v++) {
          if (az[v] >= 0 && b_arr[v] > 0 && c_arr[v] > 0) {
            let l_val = Math.max(-3.0, Math.min(3.0, Math.log(c_arr[v]/b_arr[v])));
            prev_cov_t[v] = k;
            prev_cov_l[v] = l_val;
          }
          lt[v] = prev_cov_t[v];
          ll[v] = prev_cov_l[v];
        }
        left_t_all[k] = lt;
        left_l_all[k] = ll;
      }

      //Backward pass: combine nearest earlier and later covered log-scalars for uncovered pixels
      for (let k = m - 1; k >= 0; k--) {
        let t = pre_idx[k];
        let yr = hyde_years[t];
        let az = active_zone_series[t];
        let b_arr = base_series[t];
        let c_arr = cal_series[t];
        let lt = left_t_all[k];
        let ll = left_l_all[k];

        for (let v = 0; v < n_valid; v++) {
          if (az[v] >= 0) {
            if (b_arr[v] > 0 && c_arr[v] > 0) {
              next_cov_t[v] = k;
              next_cov_l[v] = Math.max(-3.0, Math.min(3.0, Math.log(c_arr[v]/b_arr[v])));
            }
            continue;
          }
          let bv = b_arr[v];
          if (!(bv > 0)) continue;

          let ka = lt[v];
          let kb = next_cov_t[v];
          if (ka < 0 && kb < 0) continue;

          let l_interp = 0;
          if (ka >= 0 && kb >= 0) {
            let ya = hyde_years[pre_idx[ka]];
            let yb = hyde_years[pre_idx[kb]];
            let w = (yr - ya)/Math.max(1, yb - ya);
            l_interp = (1.0 - w)*ll[v] + w*next_cov_l[v];
          } else if (ka >= 0) {
            l_interp = ll[v];
          } else {
            l_interp = next_cov_l[v];
          }

          if (Math.abs(l_interp) > 1e-4) {
            c_arr[v] = Math.max(1e-8, bv*Math.exp(l_interp));
            patched++;
          }
        }
      }

      //Return statement
      return patched;
    }
  };
}

if (typeof module !== "undefined" && module.exports)
  module.exports = { ViscountSubstrataMosaic: global.ViscountSubstrataMosaic };
