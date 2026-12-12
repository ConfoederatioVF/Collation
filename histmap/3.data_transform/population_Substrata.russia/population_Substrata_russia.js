//Initialise functions
{
  let fs = global.fs || require("fs");
  let path = global.path || require("path");
  let { PNG } = global.pngjs || require("pngjs");

  if (!global.population_Substrata_russia_masks && typeof require !== "undefined") {
    try {
      require(path.join(__dirname, "substrata_russia_masks.js"));
    } catch (e) {}
  }
  if (!global.ViscountSubadminScaler && typeof require !== "undefined") {
    try {
      let vs_path = path.resolve(__dirname, "../population_Substrata.viscount/ViscountSubadminScaler.js");

      if (fs.existsSync(vs_path)) require(vs_path);
    } catch (e) {}
  }

  /**
   * Mosaics, dasymetrically calibrates, and spatiotemporally smooths the Russian (`sites_ia_ras`, -10000 to 1900 AD)
   * and Kievan Rus (`sites_belarus_ukraine`, -10000 to 1900 AD) kriged population substrata and modern GHSL/HYDE
   * settlement priors (1910 to 2025 AD) across all 14 regional literature-review areal masks and 8 national epoch
   * areal masks (`histmap/1.data_raw/population_regional/POLARIS/`) before compositing into
   * `population_Substrata.outlier_removal`.
   *
   * Logical flow is prefixed with step letters (`A_` through `E_`):
   * - `A_loadManifestAndMasks`: Delegates to `population_Substrata_russia_masks.A_loadManifestAndMasks`.
   * - `B_mosaicKrigedSubstrataForYear`: Loads the kriged `sites_ia_ras` and `sites_belarus_ukraine` rasters (`-10000..1900`)
   *   and modern GHSL/HYDE spatial priors (`1910..2025`) for a given benchmark year and mosaics them over their domains.
   * - `C_computeCalibratedFieldForYear`: Computes dasymetric calibration multipliers per sub-region (Priority 2 + Priority 1
   *   for `-10000..1900`, reconciled with Priority 3 `national_epoch_masks` for `1400..2025`), smooths the log-multiplier
   *   field across internal and cross-domain (`dom 1 <-> dom 2`) boundaries, re-normalises regional totals, and applies
   *   cross-domain seam blending along the Belarus–Russia, Ukraine–Russia, and Crimea frontiers.
   * - `processRasters`: Applies temporal log-Laplacian regularisation across all 128 HYDE benchmark years (`-10000..2025 AD`),
   *   cleans foreign outlier-mask spillover cells, and composites the calibrated mosaic into `rasters_2.scaled_to_regions/`
   *   with clamped foreign-neighbour feathering.
   * - `E_preserveDomainInGHSLInterpolatedRasters`: Preserves calibrated POLARIS domains in `rasters_3.scaled_to_global/`
   *   and `rasters_4.interpolated_to_GHSL/`.
   *
   * @class population_Substrata_russia
   */
  global.population_Substrata_russia = class {
    static bf = (typeof h3 !== "undefined") ?
      `${h3}/population_Substrata.russia/` :
      ((fs.existsSync("./histmap/3.data_transform/population_Substrata.russia")) ?
        path.resolve("./histmap/3.data_transform/population_Substrata.russia") + path.sep :
        path.join(__dirname, "/"));
    static config_path = (typeof h1 !== "undefined" && fs.existsSync(`${h1}population_regional/POLARIS/manifests/polaris_areal_masks.json5`)) ?
      path.resolve(`${h1}population_regional/POLARIS/manifests/polaris_areal_masks.json5`) :
      ((fs.existsSync("./histmap/1.data_raw/population_regional/POLARIS/manifests/polaris_areal_masks.json5")) ?
        path.resolve("./histmap/1.data_raw/population_regional/POLARIS/manifests/polaris_areal_masks.json5") :
        path.resolve(__dirname, "../../1.data_raw/population_regional/POLARIS/manifests/polaris_areal_masks.json5"));
    static project_root = (fs.existsSync("./histmap/1.data_raw")) ?
      path.resolve(".") :
      path.resolve(__dirname, "../../..");

    /**
     * Step A: Loads `histmap/1.data_raw/population_regional/POLARIS/manifests/polaris_areal_masks.json5`, indexes all specialist (Priority 2),
     * macro (Priority 1), and national epoch (Priority 3) `4320x2160` RGB PNG areal masks, closes western frontier mask gaps,
     * and builds pixel-level domain, cross-domain seam, and exterior foreign-feathering tables.
     * @alias population_Substrata_russia.A_loadManifestAndMasks
     *
     * @param {Object} [arg0_options]
     *
     * @returns {Object}
     */
    static A_loadManifestAndMasks (arg0_options) {
      //Convert from parameters
      let options = (arg0_options) ? arg0_options : {};

      //Return statement
      return population_Substrata_russia_masks.A_loadManifestAndMasks({
        config_path: options.config_path || this.config_path,
        project_root: options.project_root || this.project_root,
        ...options
      });
    }


    /**
     * Step B: Loads and mosaics the `sites_ia_ras` and `sites_belarus_ukraine` kriged population rasters (`-10000..1900`)
     * or blended 1900-kriged / GHSL spatial priors (`1910..2025`) for `arg1_year`.
     * @alias population_Substrata_russia.B_mosaicKrigedSubstrataForYear
     *
     * @param {Object} arg0_context - Output from `A_loadManifestAndMasks`
     * @param {number} arg1_year - Benchmark year (`-10000` to `2025`)
     * @param {Float32Array} [arg2_urban_valid] - Optional urban population array to subtract from post-1900 GHSL priors
     *
     * @returns {Float32Array} Valid-cell array of length `arg0_context.n_valid`
     */
    static B_mosaicKrigedSubstrataForYear (arg0_context, arg1_year, arg2_urban_valid) {
      //Convert from parameters
      let context = arg0_context;
      let year = Number(arg1_year);
      let urban_valid = arg2_urban_valid;

      //Declare local instance variables
      let bu_folder = path.join(context.root_dir, context.manifest.substrata_sources.belarus_ukraine.rasters_folder);
      let bu_path = path.join(bu_folder, `popc_${year}.png`);
      let mosaic_valid = new Float32Array(context.n_valid);
      let rus_folder = path.join(context.root_dir, context.manifest.substrata_sources.russia_ia_ras.rasters_folder);
      let rus_path = path.join(rus_folder, `popc_${year}.png`);

      //Function body
      let geomBlend = (arg0_v0, arg1_v1, arg2_w) => {
        if (global.ViscountSubstrataMosaic && typeof global.ViscountSubstrataMosaic.geomBlendZero === "function")
          return global.ViscountSubstrataMosaic.geomBlendZero(arg0_v0, arg1_v1, arg2_w);
        let v0 = (arg0_v0 > 0) ? arg0_v0 : 0;
        let v1 = (arg1_v1 > 0) ? arg1_v1 : 0;
        let w = Math.max(0.0, Math.min(1.0, arg2_w));
        if (v0 <= 0 && v1 <= 0) return 0;
        if (w <= 0) return v0;
        if (w >= 1) return v1;
        let bv = Math.exp((1.0 - w)*Math.log(v0 + 0.10) + w*Math.log(v1 + 0.10)) - 0.10;
        return (bv > 1e-6) ? bv : 0;
      };
      let loadKrigedDomainValid = (arg0_folder, arg1_dom_code, arg2_target_yr) => {
        if (!context._kriged_avail_cache) context._kriged_avail_cache = {};
        if (!context._kriged_avail_cache[arg0_folder]) {
          let avail = [];
          if (fs.existsSync(arg0_folder)) {
            let files = fs.readdirSync(arg0_folder);
            for (let i = 0; i < files.length; i++) {
              let m = files[i].match(/^popc_(-?\d+)\.png$/);
              if (m) avail.push(parseInt(m[1]));
            }
            avail.sort((a, b) => a - b);
          }
          context._kriged_avail_cache[arg0_folder] = avail;
        }

        let avail = context._kriged_avail_cache[arg0_folder];
        if (avail.length === 0) return;

        let y0 = avail[0];
        let y1 = avail[avail.length - 1];
        if (arg2_target_yr <= y0) {
          y1 = y0;
        } else if (arg2_target_yr >= y1) {
          y0 = y1;
        } else {
          for (let i = 0; i < avail.length; i++) {
            if (avail[i] === arg2_target_yr) { y0 = arg2_target_yr; y1 = arg2_target_yr; break; }
            if (i + 1 < avail.length && arg2_target_yr > avail[i] && arg2_target_yr < avail[i + 1]) {
              y0 = avail[i];
              y1 = avail[i + 1];
              break;
            }
          }
        }

        let getDomArr = (y) => {
          let ck = `${arg0_folder}::${arg1_dom_code}::${y}`;
          if (!context._kriged_arr_cache) context._kriged_arr_cache = {};
          if (context._kriged_arr_cache[ck] !== undefined) return context._kriged_arr_cache[ck];

          let fp = path.join(arg0_folder, `popc_${y}.png`);
          if (!fs.existsSync(fp)) return null;

          let prefix = `${arg0_folder}::${arg1_dom_code}::`;
          let keys = Object.keys(context._kriged_arr_cache).filter((k) => k.startsWith(prefix));
          while (keys.length >= 4) {
            delete context._kriged_arr_cache[keys.shift()];
          }

          let png = PNG.sync.read(fs.readFileSync(fp));
          let dv = new DataView(png.data.buffer, png.data.byteOffset, png.data.byteLength);
          let br_p = null;
          let br_n = null;
          if (y < 0 && y % 1000 === 0) {
            let pp = path.join(arg0_folder, `popc_${y - 1000}.png`);
            let pn = path.join(arg0_folder, `popc_${y + 1000}.png`);
            if (fs.existsSync(pp) && fs.existsSync(pn)) {
              let gp = PNG.sync.read(fs.readFileSync(pp));
              let gn = PNG.sync.read(fs.readFileSync(pn));
              br_p = { png: gp, dv: new DataView(gp.data.buffer, gp.data.byteOffset, gp.data.byteLength) };
              br_n = { png: gn, dv: new DataView(gn.data.buffer, gn.data.byteOffset, gn.data.byteLength) };
            }
          }

          let out = new Float32Array(context.n_valid);
          for (let i = 0; i < context.n_valid; i++) {
            let idx = context.valid_indices[i];
            if (context.pixel_domain[idx] !== arg1_dom_code) continue;
            let val = this.readPositiveFloat32(png.data, dv, idx*4);
            if (br_p && br_n) {
              let vp = this.readPositiveFloat32(br_p.png.data, br_p.dv, idx*4);
              let vn = this.readPositiveFloat32(br_n.png.data, br_n.dv, idx*4);
              if (val <= 0 && vp > 0 && vn > 0) {
                val = Math.sqrt(vp*vn);
              } else if (val > 0 && vp > 0 && vn > 0) {
                let lo = Math.min(vp, vn);
                let hi = Math.max(vp, vn);
                if (val > 2.2*hi) val = 2.2*hi;
                else if (val < lo/2.2) val = lo/2.2;
              }
            }
            if (val > 0) out[i] = val;
          }
          context._kriged_arr_cache[ck] = out;
          return out;
        };

        let p0 = getDomArr(y0);
        if (!p0) return;
        if (y0 === y1) {
          for (let i = 0; i < context.n_valid; i++) {
            let idx = context.valid_indices[i];
            if (context.pixel_domain[idx] !== arg1_dom_code) continue;
            if (p0[i] > 0) mosaic_valid[i] = p0[i];
          }
          return;
        }

        let p1 = getDomArr(y1);
        if (!p1) return;
        let t = (arg2_target_yr - y0)/(y1 - y0);
        for (let i = 0; i < context.n_valid; i++) {
          let idx = context.valid_indices[i];
          if (context.pixel_domain[idx] !== arg1_dom_code) continue;
          let val = geomBlend(p0[i], p1[i], t);
          if (val > 0) mosaic_valid[i] = val;
        }
      };

      if (year <= 1900) {
        loadKrigedDomainValid(rus_folder, 1, year);
        loadKrigedDomainValid(bu_folder, 2, year);
      } else {
        if (!context._cached_mosaic_1900)
          context._cached_mosaic_1900 = this.B_mosaicKrigedSubstrataForYear(context, 1900);

        let ghsl_dir = path.join(context.root_dir, "histmap/2.data_cleaning/population_GHSL/cleaned_rasters");
        if (!context._ghsl_avail_years) {
          let g_yrs = [];
          if (fs.existsSync(ghsl_dir)) {
            let g_files = fs.readdirSync(ghsl_dir);
            for (let i = 0; i < g_files.length; i++) {
              let m = g_files[i].match(/^GHS_POP_(-?\d+)\.png$/);
              if (m) g_yrs.push(parseInt(m[1]));
            }
            g_yrs.sort((a, b) => a - b);
          }
          context._ghsl_avail_years = g_yrs;
        }

        let g_yrs = context._ghsl_avail_years;
        let max_ghsl_yr = (g_yrs.length > 0) ? g_yrs[g_yrs.length - 1] : 2025;
        let min_ghsl_yr = (g_yrs.length > 0) ? g_yrs[0] : 1975;
        let ghsl_year = Math.max(min_ghsl_yr, Math.min(max_ghsl_yr, year));
        if (g_yrs.length > 0 && !g_yrs.includes(ghsl_year)) {
          let best_g = min_ghsl_yr;
          for (let i = 0; i < g_yrs.length; i++)
            if (g_yrs[i] <= year) best_g = g_yrs[i];
          ghsl_year = best_g;
        }
        let ghsl_path = path.join(ghsl_dir, `GHS_POP_${ghsl_year}.png`);
        let r1_path = path.join(
          context.root_dir,
          "histmap/3.data_transform/population_Substrata.outlier_removal/rasters_outliers_removed",
          `popc_${year}.png`
        );
        let prior_path = fs.existsSync(ghsl_path) ? ghsl_path : (fs.existsSync(r1_path) ? r1_path : null);
        let prior_valid = new Float32Array(context.n_valid);

        if (prior_path) {
          if (ghsl_year === 1975 && year < 1975 && context._cached_ghsl_1975) {
            prior_valid = context._cached_ghsl_1975;
          } else {
            let p_png = PNG.sync.read(fs.readFileSync(prior_path));
            let p_dv = new DataView(p_png.data.buffer, p_png.data.byteOffset, p_png.data.byteLength);
            for (let i = 0; i < context.n_valid; i++) {
              let idx = context.valid_indices[i];
              let val = this.readPositiveFloat32(p_png.data, p_dv, idx*4);
              if (val > 0) prior_valid[i] = val;
            }
            if (ghsl_year === 1975 && year < 1975)
              context._cached_ghsl_1975 = prior_valid;
          }
        }

        if (year >= 1975) {
          for (let i = 0; i < context.n_valid; i++)
            mosaic_valid[i] = (prior_valid[i] > 0) ? prior_valid[i] : 0;
        } else if (year <= 1950) {
          let m1900 = context._cached_mosaic_1900;
          for (let i = 0; i < context.n_valid; i++)
            mosaic_valid[i] = (m1900[i] > 0) ? m1900[i] : 0;
        } else {
          let w_modern = Math.max(0, Math.min(1, (year - 1950)/25.0));
          let m1900 = context._cached_mosaic_1900;
          let m_old = 0;
          let m_new = 0;
          let mod_rur_arr = new Float32Array(context.n_valid);

          for (let i = 0; i < context.n_valid; i++) {
            let u_sub = (urban_valid && urban_valid[i] > 0) ? urban_valid[i]*0.85 : 0;
            let mod_rur = (prior_valid[i] > 0) ? Math.max(1e-4, prior_valid[i] - u_sub) : 0;
            mod_rur_arr[i] = mod_rur;
            if (m1900[i] > 0) m_old += m1900[i];
            if (mod_rur > 0) m_new += mod_rur;
          }
          let alpha_mod = (m_old > 0 && m_new > 0) ? (m_old/m_new) : 1.0;
          let blended_sum = 0;
          for (let i = 0; i < context.n_valid; i++) {
            let r0 = (m1900[i] > 0) ? m1900[i] : 0;
            let r1 = (mod_rur_arr[i] > 0) ? (alpha_mod*mod_rur_arr[i]) : 0;
            let bv = geomBlend(r0, r1, w_modern);
            mosaic_valid[i] = bv;
            blended_sum += bv;
          }
          if (m_old > 0 && blended_sum > 0) {
            let mass_sc = m_old/blended_sum;
            for (let i = 0; i < context.n_valid; i++)
              if (mosaic_valid[i] > 0) mosaic_valid[i] *= mass_sc;
          }
        }
      }

      //Return statement
      return mosaic_valid;
    }


    /**
     * Step C: Applies hierarchical areal-mask rural calibration (Priority 2 specialist masks + Priority 1 residual macro-mask)
     * after subtracting urban settlement ground truth (`stadester_urban_<year>.png`), smooths the log-multiplier field
     * across internal and cross-domain zone boundaries, re-normalises regional rural target sums, and applies cross-domain
     * seam blending along internal `dom 1 <-> dom 2` borders.
     * @alias population_Substrata_russia.C_computeCalibratedFieldForYear
     *
     * @param {Object} arg0_context - Output from `A_loadManifestAndMasks`
     * @param {Float32Array} arg1_mosaic_valid - Unscaled mosaicked rural substratum on valid cells
     * @param {number} arg2_year - Benchmark year
     * @param {Float32Array} [arg3_urban_valid] - Urban population on valid cells
     *
     * @returns {Object} `{ calibrated_rural: Float32Array, zone_targets: Array<Object> }`
     */
    static C_computeCalibratedFieldForYear (arg0_context, arg1_mosaic_valid, arg2_year, arg3_urban_valid) {
      //Convert from parameters
      let context = arg0_context;
      let mosaic_valid = arg1_mosaic_valid;
      let year = Number(arg2_year);
      let urban_valid = (arg3_urban_valid) ? arg3_urban_valid : new Float32Array(context.n_valid);

      //Declare local instance variables
      let active_zone_of_v = new Int32Array(context.n_valid).fill(-1);
      let calibrated = new Float32Array(context.n_valid);
      let chapter_sig_of_v = new Int32Array(context.n_valid).fill(-1);
      let hashChapterId = function (arg0_str) {
        let s = String(arg0_str || "");
        let h = 1;
        for (let k = 0; k < s.length; k++)
          h = ((h*31 + s.charCodeAt(k)) & 0x3fffffff) || 1;
        return h;
      };
      let has_mult = new Uint8Array(context.n_valid);
      let height = context.height;
      let log_mult = new Float32Array(context.n_valid);
      let mosaic_mod = global.ViscountSubstrataMosaic || require(path.resolve(__dirname, "../population_Substrata.viscount/ViscountSubstrataMosaic.js")).ViscountSubstrataMosaic;
      let n_valid = context.n_valid;
      let pixel_domain = context.pixel_domain;
      let px_to_valid = context.pixel_to_valid;
      let valid_indices = context.valid_indices;
      let width = context.width;
      let zone_targets = [];

      //Function body
      for (let i = 0; i < n_valid; i++)
        calibrated[i] = (mosaic_valid[i] > 0) ? mosaic_valid[i] : 0;

      //1. Priority 2 Specialist Masks calibration
      for (let i = 0; i < context.specialist_entries.length; i++) {
        let s_entry = context.specialist_entries[i];
        if (year < s_entry.domain[0] || year > s_entry.domain[1]) continue;

        let sub_weights = s_entry.pixel_sub_weight;
        for (let x = 0; x < s_entry.zones.length; x++) {
          let z = s_entry.zones[x];
          if (z.pixels.length === 0) continue;
          let raw_target_pop = this.resolveZoneTargetPopulation(z.population, year);
          if (raw_target_pop < 0) continue;
          let target_pop = raw_target_pop*(z.domain_fraction !== undefined ? z.domain_fraction : 1.0);
          let z_id = zone_targets.length;

          let current_sum = 0;
          for (let y = 0; y < z.pixels.length; y++) {
            let p_idx = z.pixels[y];
            let v_idx = px_to_valid[p_idx];
            if (v_idx >= 0 && calibrated[v_idx] > 0) {
              let w = (sub_weights && sub_weights.has(p_idx)) ? sub_weights.get(p_idx) : 1.0;
              current_sum += calibrated[v_idx]*w;
            }
          }

          let scalar = (current_sum > 0 && target_pop >= 0) ? (target_pop/current_sum) : 1.0;
          let sp_hash = hashChapterId(`spec:${s_entry.id || i}:${z.key || x}`);
          for (let y = 0; y < z.pixels.length; y++) {
            let p_idx = z.pixels[y];
            let v_idx = px_to_valid[p_idx];
            if (v_idx >= 0 && calibrated[v_idx] > 0) {
              let w = (sub_weights && sub_weights.has(p_idx)) ? sub_weights.get(p_idx) : 1.0;
              let eff_s = Math.max(1e-6, Math.min(1e6, scalar*w));
              log_mult[v_idx] = Math.log(eff_s);
              has_mult[v_idx] = 1;
              active_zone_of_v[v_idx] = z_id;
              chapter_sig_of_v[v_idx] = sp_hash;
            }
          }

          zone_targets.push({
            domain_code: s_entry.domain_code,
            max_year: s_entry.domain[1],
            pixels: z.pixels,
            rural_target_pop: target_pop,
            target_pop: target_pop
          });
        }
      }

      //2. Priority 1 Macro-Mask (`migration_period`) residual calibration on genuinely uncovered macro-zones (skipping narrow inter-mask gap slivers < 22%)
      if (context.macro_entry && year >= context.macro_entry.domain[0] && year <= context.macro_entry.domain[1]) {
        let m_entry = context.macro_entry;
        let m_year = Math.max(m_entry.domain[0], Math.min(m_entry.domain[1], year));
        for (let x = 0; x < m_entry.zones.length; x++) {
          let mz = m_entry.zones[x];
          if (mz.pixels.length === 0) continue;
          let macro_target = this.resolveZoneTargetPopulation(mz.population, m_year);
          if (macro_target <= 0) continue;

          let covered_raw_sum = 0;
          let covered_rural_sum = 0;
          let uncovered_pixels = [];
          let uncovered_raw_sum = 0;

          for (let y = 0; y < mz.pixels.length; y++) {
            let p_idx = mz.pixels[y];
            let v_idx = px_to_valid[p_idx];
            if (v_idx < 0) continue;
            if (context.pixel_spec_mask[p_idx] >= 0) {
              if (calibrated[v_idx] > 0) {
                covered_raw_sum += calibrated[v_idx];
                covered_rural_sum += calibrated[v_idx]*Math.exp(log_mult[v_idx]);
              }
            } else {
              if (calibrated[v_idx] > 0)
                uncovered_raw_sum += calibrated[v_idx];
              uncovered_pixels.push(p_idx);
            }
          }

          let uncov_frac = uncovered_pixels.length/Math.max(1, mz.pixels.length);
          if (uncovered_pixels.length > 0 && uncovered_raw_sum > 0 && uncov_frac >= 0.22) {
            let covered_total_sum = covered_rural_sum;
            let residual_total_target;
            if (year >= m_entry.domain[0]) {
              residual_total_target = Math.max(uncovered_raw_sum*0.45, macro_target - covered_total_sum);
            } else {
              if (mz._covered_100 === undefined) {
                let c100 = 0;
                let seen_sz = new Map();
                for (let y = 0; y < mz.pixels.length; y++) {
                  let p_idx = mz.pixels[y];
                  let sm = context.pixel_spec_mask[p_idx];
                  let sz = context.pixel_spec_zone[p_idx];
                  if (sm >= 0 && sz >= 0) {
                    let k = `${sm}_${sz}`;
                    seen_sz.set(k, (seen_sz.get(k) || 0) + 1);
                  }
                }
                seen_sz.forEach((cnt, k) => {
                  let parts = k.split("_").map(Number);
                  let se = context.specialist_entries[parts[0]];
                  let zObj = se && se.zones[parts[1]];
                  if (zObj && zObj.pixels.length > 0) {
                    let t100 = this.resolveZoneTargetPopulation(zObj.population, m_entry.domain[0]);
                    if (t100 > 0)
                      c100 += t100*(zObj.domain_fraction || 1.0)*(cnt/zObj.pixels.length);
                  }
                });
                mz._covered_100 = c100;
              }
              let res_100 = Math.max(0, macro_target - (mz._covered_100 || 0));
              let ratio_pre = (mz._covered_100 > 0 && covered_total_sum > 0) ?
                (covered_total_sum/mz._covered_100) :
                ((covered_raw_sum > 0) ? (covered_total_sum/covered_raw_sum) : 1.0);
              residual_total_target = Math.max(uncovered_raw_sum*0.40, res_100*ratio_pre);
            }
            let residual_rural_target = residual_total_target;
            let res_scalar = Math.max(0.40, Math.min(2.50, residual_rural_target/uncovered_raw_sum));
            let res_log = Math.log(res_scalar);
            let z_id = zone_targets.length;
            let mac_hash = hashChapterId(`macro:${m_entry.id || "m"}:${mz.key || x}`);
            for (let y = 0; y < uncovered_pixels.length; y++) {
              let v_idx = px_to_valid[uncovered_pixels[y]];
              if (v_idx >= 0 && calibrated[v_idx] > 0) {
                log_mult[v_idx] = res_log;
                has_mult[v_idx] = 1;
                active_zone_of_v[v_idx] = z_id;
                chapter_sig_of_v[v_idx] = mac_hash;
              }
            }
            zone_targets.push({
              domain_code: 1,
              max_year: 1900,
              pixels: uncovered_pixels,
              rural_target_pop: Math.min(residual_rural_target, res_scalar*uncovered_raw_sum),
              target_pop: Math.min(residual_rural_target, res_scalar*uncovered_raw_sum)
            });
          }
        }
      }

      //2b. Priority 3 National Epoch Masks (`1400..2026 AD`) calibration across both `dom === 1` and `dom === 2`
      if (year >= 1400 && context.national_epoch_entries && context.national_epoch_entries.length > 0) {
        if (year <= 1900) {
          //Apply Priority 1+2 discrete scanline multipliers directly before Priority 3
          for (let i = 0; i < n_valid; i++)
            calibrated[i] = (calibrated[i] > 0 && has_mult[i]) ? Math.max(1e-8, calibrated[i]*Math.exp(log_mult[i])) : calibrated[i];
          log_mult.fill(0);
          has_mult.fill(0);
          active_zone_of_v.fill(-1);
          zone_targets = [];
        }

        let active_nat_entry = null;
        for (let i = 0; i < context.national_epoch_entries.length; i++) {
          let ne = context.national_epoch_entries[i];
          if (year >= ne.domain[0] && year <= ne.domain[1])
            active_nat_entry = ne;
        }

        if (active_nat_entry) {
          for (let x = 0; x < active_nat_entry.zones.length; x++) {
            let nz = active_nat_entry.zones[x];
            if (nz.pixels.length === 0) continue;
            let raw_target_pop = this.resolveZoneTargetPopulation(nz.population, year);
            if (raw_target_pop < 0) continue;
            let p3_target_pop = raw_target_pop*(nz.domain_fraction !== undefined ? nz.domain_fraction : 1.0);
            let z_id = zone_targets.length;

            let current_sum = 0;
            let spec_px_count = 0;
            for (let y = 0; y < nz.pixels.length; y++) {
              let p_idx = nz.pixels[y];
              let v_idx = px_to_valid[p_idx];
              if (v_idx >= 0) {
                if (calibrated[v_idx] > 0) current_sum += calibrated[v_idx];
                if (year <= 1900) {
                  let sm = context.pixel_spec_mask[p_idx];
                  if (sm >= 0) {
                    let se = context.specialist_entries[sm];
                    if (se && year >= se.domain[0] && year <= se.domain[1])
                      spec_px_count++;
                  }
                }
              }
            }

            let target_pop = p3_target_pop;
            if (year <= 1900 && spec_px_count > 0) {
              let spec_frac = spec_px_count/nz.pixels.length;
              let w_p3 = 1.0 - 0.35*spec_frac;
              target_pop = w_p3*p3_target_pop + (1 - w_p3)*current_sum;
            }

            let scalar = (current_sum > 0 && target_pop >= 0) ? (target_pop/current_sum) : 1.0;
            let eff_log = Math.log(Math.max(1e-6, Math.min(1e6, scalar)));
            let nat_hash = hashChapterId(`nat:${active_nat_entry.id || "n"}:${nz.key || x}`);

            for (let y = 0; y < nz.pixels.length; y++) {
              let v_idx = px_to_valid[nz.pixels[y]];
              if (v_idx >= 0 && calibrated[v_idx] > 0) {
                log_mult[v_idx] = eff_log;
                has_mult[v_idx] = 1;
                active_zone_of_v[v_idx] = z_id;
                chapter_sig_of_v[v_idx] = nat_hash;
              }
            }

            zone_targets.push({
              domain_code: (nz.dom2_pixels.length > nz.dom1_pixels.length) ? 2 : 1,
              max_year: active_nat_entry.domain[1],
              pixels: nz.pixels,
              rural_target_pop: target_pop,
              target_pop: target_pop
            });
          }
        }
      }

      //3. Discrete scanline areal scaling across all active zones (zero blur, zero interior-pinned warping)
      let base_cal = Float32Array.from(calibrated);

      for (let i = 0; i < n_valid; i++) {
        if (base_cal[i] > 0)
          calibrated[i] = has_mult[i] ? Math.max(1e-8, base_cal[i]*Math.exp(log_mult[i])) : base_cal[i];
        else
          calibrated[i] = 0;
      }

      if (year <= 0 && mosaic_mod && typeof mosaic_mod.propagateHarmonicPaleoshelfCalibration === "function") {
        mosaic_mod.propagateHarmonicPaleoshelfCalibration(
          context,
          calibrated,
          base_cal,
          active_zone_of_v,
          null,
          mosaic_mod.loadModernLandMask(context.root_dir)
        );
      }

      if (year < 1975) {
        //5. Cross-domain (`dom 1 <-> dom 2`) smooth multiplicative log-ratio seam blend within 8 pixels of internal borders
        {
          let seam_copy = new Float32Array(calibrated);
          for (let i = 0; i < n_valid; i++) {
            let cd = context.cross_dom_dist[i];
            if (cd > 6) continue;
            let idx = valid_indices[i];
            let r = Math.floor(idx/width);
            let c = idx % width;
            let rad = 5;
            let dom_i = pixel_domain[idx];
            let own_sum = 0;
            let own_w = 0;
            let jnt_sum = 0;
            let jnt_w = 0;
            for (let dy = -rad; dy <= rad; dy++) {
              let ry = r + dy;
              if (ry < 0 || ry >= height) continue;
              for (let dx = -rad; dx <= rad; dx++) {
                let cx = c + dx;
                if (cx < 0 || cx >= width) continue;
                let n_idx = ry*width + cx;
                if (pixel_domain[n_idx] > 0) {
                  let nv = px_to_valid[n_idx];
                  if (nv >= 0 && seam_copy[nv] > 0) {
                    let d2 = dx*dx + dy*dy;
                    let w = Math.exp(-d2/10.0);
                    let lv = Math.log(seam_copy[nv]);
                    jnt_sum += w*lv;
                    jnt_w += w;
                    if (pixel_domain[n_idx] === dom_i) {
                      own_sum += w*lv;
                      own_w += w;
                    }
                  }
                }
              }
            }
            if (jnt_w > 0 && own_w > 0 && seam_copy[i] > 0) {
              let blend_w = 0.75*(1 - (cd - 1)/6.0);
              let delta_log = Math.max(-0.85, Math.min(0.85, (jnt_sum/jnt_w) - (own_sum/own_w)));
              calibrated[i] = Math.max(1e-8, seam_copy[i]*Math.exp(blend_w*delta_log));
            }
          }
        }
      }

      //Return statement
      return {
        active_zone_of_v: active_zone_of_v,
        calibrated_rural: calibrated,
        chapter_sig_of_v: chapter_sig_of_v,
        w_int: null,
        zone_targets: zone_targets
      };
    }


    /**
     * Step E: Preserves calibrated POLARIS (`dom === 1` and `dom === 2` across `-10000..2025 AD`)
     * populations in `rasters_3.scaled_to_global/` and `rasters_4.interpolated_to_GHSL/` (`1800..2025 AD`).
     * @alias population_Substrata_russia.E_preserveDomainInGHSLInterpolatedRasters
     *
     * @param {Object} [arg0_options]
     */
    static E_preserveDomainInGHSLInterpolatedRasters (arg0_options) {
      //Convert from parameters
      let options = (arg0_options) ? arg0_options : {};

      //Declare local instance variables
      let context = this.A_loadManifestAndMasks(options);
      let ghsl_folder = path.join(
        context.root_dir,
        "histmap/3.data_transform/population_Substrata.outlier_removal/rasters_4.interpolated_to_GHSL"
      );
      let global_folder = path.join(
        context.root_dir,
        "histmap/3.data_transform/population_Substrata.outlier_removal/rasters_3.scaled_to_global"
      );
      let hyde_years = (typeof landuse_HYDE !== "undefined" && typeof landuse_HYDE.getOverlappingYears === "function") ?
        landuse_HYDE.getOverlappingYears(null, { ...options, years: options.years || options.hyde_years }) :
        ((options.years || options.hyde_years || ((global.config?.defines?.NWM?.years) ? config.defines.NWM.years : context.hyde_years)).slice().sort((a, b) => a - b));
      if (hyde_years.length === 0) return { elapsed_seconds: 0, year_summaries: {} };
      let regions_folder = path.join(
        context.root_dir,
        "histmap/3.data_transform/population_Substrata.outlier_removal/rasters_2.scaled_to_regions"
      );
      let years_1800_2025 = hyde_years.filter((yr) => yr >= 1800);

      //Guard clauses
      if (!fs.existsSync(global_folder)) return;

      //Function body
      if (fs.existsSync(regions_folder)) {
        for (let i = 0; i < hyde_years.length; i++) {
          let yr = hyde_years[i];
          let r2_path = path.join(regions_folder, `popc_${yr}.png`);
          let r3_path = path.join(global_folder, `popc_${yr}.png`);
          if (!fs.existsSync(r2_path) || !fs.existsSync(r3_path)) continue;

          let r2_png = PNG.sync.read(fs.readFileSync(r2_path));
          let r2_dv = new DataView(r2_png.data.buffer, r2_png.data.byteOffset, r2_png.data.byteLength);
          let r3_png = PNG.sync.read(fs.readFileSync(r3_path));
          let r3_dv = new DataView(r3_png.data.buffer, r3_png.data.byteOffset, r3_png.data.byteLength);

          if (context.foreign_spillover_pairs && context.foreign_spillover_pairs.length > 0) {
            for (let s = 0; s < context.foreign_spillover_pairs.length; s++) {
              let s_idx = context.foreign_spillover_pairs[s][0];
              let s4 = s_idx*4;
              let v2 = this.readPositiveFloat32(r2_png.data, r2_dv, s4);
              if (v2 > 0) {
                r3_dv.setFloat32(s4, v2, false);
              } else {
                r3_png.data[s4] = 0;
                r3_png.data[s4 + 1] = 0;
                r3_png.data[s4 + 2] = 0;
                r3_png.data[s4 + 3] = 0;
              }
            }
          }
          for (let x = 0; x < context.n_valid; x++) {
            let idx = context.valid_indices[x];
            let p4 = idx*4;
            let v2 = this.readPositiveFloat32(r2_png.data, r2_dv, p4);
            let v_out = v2;
            if (v_out > 0) {
              r3_dv.setFloat32(p4, v_out, false);
            } else {
              r3_png.data[p4] = 0;
              r3_png.data[p4 + 1] = 0;
              r3_png.data[p4 + 2] = 0;
              r3_png.data[p4 + 3] = 0;
            }
          }

          fs.writeFileSync(r3_path, PNG.sync.write(r3_png));
        }
      }

      if (!fs.existsSync(ghsl_folder)) return;

      for (let i = 0; i < years_1800_2025.length; i++) {
        let yr = years_1800_2025[i];
        let r3_path = path.join(global_folder, `popc_${yr}.png`);
        let r4_path = path.join(ghsl_folder, `popc_${yr}.png`);
        if (!fs.existsSync(r3_path) || !fs.existsSync(r4_path)) continue;

        let r3_png = PNG.sync.read(fs.readFileSync(r3_path));
        let r3_dv = new DataView(r3_png.data.buffer, r3_png.data.byteOffset, r3_png.data.byteLength);
        let r4_png = PNG.sync.read(fs.readFileSync(r4_path));
        let r4_dv = new DataView(r4_png.data.buffer, r4_png.data.byteOffset, r4_png.data.byteLength);

        for (let x = 0; x < context.n_valid; x++) {
          let idx = context.valid_indices[x];
          let p4 = idx*4;
          let v3 = this.readPositiveFloat32(r3_png.data, r3_dv, p4);
          let w_feather = context.feather_weights[x];
          if (yr < 1975 && v3 > 0 && w_feather < 0.999 && context.foreign_anchor_idx[x] >= 0) {
            let f_idx = context.foreign_anchor_idx[x];
            let f_val = this.readPositiveFloat32(r4_png.data, r4_dv, f_idx*4);
            if (f_val > 0) {
              let f_clamped = Math.max(v3*0.55, Math.min(v3*1.45, f_val));
              v3 = w_feather*v3 + (1 - w_feather)*f_clamped;
            }
          }
          let v_out = v3;
          if (v_out > 0) {
            r4_dv.setFloat32(p4, v_out, false);
          } else {
            r4_png.data[p4] = 0;
            r4_png.data[p4 + 1] = 0;
            r4_png.data[p4 + 2] = 0;
            r4_png.data[p4 + 3] = 0;
          }
        }

        fs.writeFileSync(r4_path, PNG.sync.write(r4_png));
      }
    }


    /**
     * Helper: Loads the `stadester_urban_<year>.png` (`>= 5,000`) raster and `< 5,000` settlement populations
     * from `stadester.json` onto the valid domain pixels (`context.n_valid`) so all settlements are anchored in
     * the regional substrata `popc` mosaic without inflating zone totals.
     * @alias population_Substrata_russia.loadUrbanValidForYear
     *
     * @param {Object} arg0_context
     * @param {number} arg1_year
     *
     * @returns {Float32Array}
     */
    static loadUrbanValidForYear (arg0_context, arg1_year) {
      //Convert from parameters
      let context = arg0_context;
      let year = Number(arg1_year);

      //Declare local instance variables
      let base_path = path.join(
        context.root_dir,
        "histmap/2.data_cleaning/population_Stadester/stadester_base_rasters",
        `stadester_base_${year}.png`
      );
      let c14_urb_path = path.join(
        context.root_dir,
        "histmap/2.data_cleaning/population_c14bazAAR/3.rasters_urban",
        `urbc_${year}.png`
      );
      let stadester_dump_path = path.join(
        context.root_dir,
        "histmap/3.data_transform/population_Stadester.transform/stadester"
      );
      let sub_urban_data = null;
      let urban_path = path.join(
        context.root_dir,
        "histmap/2.data_cleaning/population_Stadester/stadester_urban_rasters",
        `stadester_urban_${year}.png`
      );
      let u_read_path = fs.existsSync(base_path) ? base_path : urban_path;
      let urban_valid = new Float32Array(context.n_valid);

      //Function body
      if (fs.existsSync(u_read_path)) {
        let u_png = PNG.sync.read(fs.readFileSync(u_read_path));
        let u_dv = new DataView(u_png.data.buffer, u_png.data.byteOffset, u_png.data.byteLength);
        for (let i = 0; i < context.n_valid; i++) {
          let idx = context.valid_indices[i];
          let val = this.readPositiveFloat32(u_png.data, u_dv, idx*4);
          if (val >= 0.01) urban_valid[i] = val;
        }
      }

      if (year <= 0 && fs.existsSync(c14_urb_path)) {
        let c14_png = PNG.sync.read(fs.readFileSync(c14_urb_path));
        let c14_dv = new DataView(c14_png.data.buffer, c14_png.data.byteOffset, c14_png.data.byteLength);
        for (let i = 0; i < context.n_valid; i++) {
          let idx = context.valid_indices[i];
          let val = this.readPositiveFloat32(c14_png.data, c14_dv, idx*4);
          if (val >= 0.01 && val > urban_valid[i]) urban_valid[i] = val;
        }
      }

      if (!global.population_Stadester_rasters && typeof require !== "undefined") {
        let rasters_js = path.join(
          context.root_dir,
          "histmap/2.data_cleaning/population_Stadester/stadester_rasters.js"
        );
        if (fs.existsSync(rasters_js)) {
          try { require(rasters_js); } catch (e) {}
        }
      }

      if (global.population_Stadester_rasters && global.population_Stadester_rasters.getSubUrbanSettlementsData) {
        sub_urban_data = global.population_Stadester_rasters.getSubUrbanSettlementsData(year, {
          stadester_file_path: stadester_dump_path
        });
        if (sub_urban_data) {
          for (let i = 0; i < context.n_valid; i++) {
            let idx = context.valid_indices[i];
            let sub_val = sub_urban_data[idx];
            if (sub_val > 0) urban_valid[i] += sub_val;
          }
        }
      }

      //Return statement
      return urban_valid;
    }


    /**
     * Step D: Executes the full timeseries rural calibration, temporal log-Laplacian smoothing, urban-plus-rural
     * synthesis, foreign outlier-mask spillover cleanup, and clamped foreign-neighbour border compositing into
     * `population_Substrata.outlier_removal/rasters_2.scaled_to_regions/`.
     * @alias population_Substrata_russia.processRasters
     *
     * @param {Object} [arg0_options]
     *
     * @returns {Promise<Object>}
     */
    static async processRasters (arg0_options) {
      //Convert from parameters
      let options = (arg0_options) ? arg0_options : {};

      //Declare local instance variables
      global._cached_stadester_viscount_masks = null;
      global._cached_stadester_viscount_owner_z_grid = null;
      global._cached_stadester_areal_mask_map = null;
      global._cached_stadester_areal_mask_year = null;
      global._cached_stadester_compact_mask = null;
      global._cached_stadester_compact_by_sig = null;
      if (global.ViscountSubadminScaler && typeof global.ViscountSubadminScaler.clearCaches === "function")
        global.ViscountSubadminScaler.clearCaches();
      let active_zones_series = [];
      let calibrated_series = [];
      let pre_subadmin_series = [];
      let subadmin_applied_flags = [];
      let context = this.A_loadManifestAndMasks(options);
      let hyde_years = (typeof landuse_HYDE !== "undefined" && typeof landuse_HYDE.getOverlappingYears === "function") ?
        landuse_HYDE.getOverlappingYears(null, { ...options, years: options.years || options.hyde_years }) :
        ((options.years || options.hyde_years || ((global.config?.defines?.NWM?.years) ? config.defines.NWM.years : context.hyde_years)).slice().sort((a, b) => a - b));
      if (hyde_years.length === 0) return { elapsed_seconds: 0, year_summaries: {} };
      let mosaic_mod = global.ViscountSubstrataMosaic || require(path.resolve(__dirname, "../population_Substrata.viscount/ViscountSubstrataMosaic.js")).ViscountSubstrataMosaic;
      let n_valid = context.n_valid;
      let n_years = hyde_years.length;
      let out_folder = options.output_folder ?
        options.output_folder :
        path.join(context.root_dir, "histmap/3.data_transform/population_Substrata.outlier_removal/rasters_2.scaled_to_regions");
      let px_to_valid = context.pixel_to_valid;
      let start_ms = Date.now();
      let subadmin_year_stats = {};
      let urban_series = [];
      let year_summaries = {};
      let zone_targets_series = [];

      //Function body
      if (context && !context.key) context.key = "POLARIS";
      if (context && !context.manifest_dir) context.manifest_dir = path.dirname(options.config_path || this.config_path);
      console.log(`[population_Substrata_russia] Calibrating & mosaicking ${n_years} benchmark years across ${n_valid} domain pixels...`);

      for (let i = 0; i < n_years; i++) {
        let yr = hyde_years[i];
        let urban_valid = (yr >= 1975) ? new Float32Array(n_valid) : this.loadUrbanValidForYear(context, yr);
        let mosaic_valid = this.B_mosaicKrigedSubstrataForYear(context, yr, urban_valid);
        if (yr >= 1975) {
          //1975-2020: verbatim GHS-POP override; 2021-2026: UN WPP 2024 country-adjusted GHS-POP
          active_zones_series.push(new Int32Array(n_valid).fill(-1));
          calibrated_series.push(mosaic_valid);
          pre_subadmin_series.push(null);
          subadmin_applied_flags.push(0);
          urban_series.push(urban_valid);
          zone_targets_series.push([]);
          continue;
        }
        let cal_obj = this.C_computeCalibratedFieldForYear(context, mosaic_valid, yr, urban_valid);
        let pre_sub_copy = (yr < 1975 && cal_obj && cal_obj.calibrated_rural) ?
          Float32Array.from(cal_obj.calibrated_rural) : null;
        let sub_res = null;
        if (global.ViscountSubadminScaler && cal_obj && cal_obj.calibrated_rural) {
          sub_res = global.ViscountSubadminScaler.C_applyPycnophylacticScalingForYear(
            context,
            yr,
            cal_obj.calibrated_rural,
            urban_valid,
            cal_obj.active_zone_of_v,
            null,
            cal_obj.zone_targets,
            { base_rural: pre_sub_copy || Float32Array.from(cal_obj.calibrated_rural), is_ghsl_era: false }
          );
          if (sub_res && sub_res.applied && sub_res.scaled_units > 0)
            subadmin_year_stats[yr] = sub_res;
        }
        active_zones_series.push(cal_obj.active_zone_of_v || null);
        calibrated_series.push(cal_obj.calibrated_rural);
        pre_subadmin_series.push(pre_sub_copy);
        subadmin_applied_flags.push((sub_res && sub_res.applied && sub_res.scaled_units > 0) ? (sub_res.finest_split_level || 0) : -1);
        urban_series.push(urban_valid);
        zone_targets_series.push(cal_obj.zone_targets);
      }
      context._kriged_png_cache = null;
      if (global.ViscountSubadminScaler && typeof global.ViscountSubadminScaler.C3_despikeSubadminTransients === "function") {
        global.ViscountSubadminScaler.C3_despikeSubadminTransients(
          context,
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
          context,
          hyde_years,
          pre_subadmin_series,
          calibrated_series,
          active_zones_series,
          subadmin_applied_flags
        );
      }
      pre_subadmin_series = null;

      let temporally_smoothed = calibrated_series;

      //Smooth cross-epoch boundary shifts in POLARIS (specifically 1952 -> 1953 Norillag-to-Angara-Yenisei reorganization)
      let y1950_idx = hyde_years.indexOf(1950);
      let y1956_idx = hyde_years.indexOf(1956);
      if (y1950_idx >= 0 && y1956_idx > y1950_idx + 1) {
        let smooth_weights = [0.15, 0.20, 0.30, 0.20, 0.15];
        let snap_copies = {};

        for (let t = Math.max(0, y1950_idx - 2); t <= Math.min(n_years - 1, y1956_idx + 2); t++)
          snap_copies[t] = Float32Array.from(calibrated_series[t]);

        for (let t = y1950_idx + 1; t < y1956_idx; t++) {
          let az_cur = active_zones_series[t];
          let arr_cur = temporally_smoothed[t];
          let blend_arr = new Float32Array(n_valid);
          let pre_sum = 0;
          let post_sum = 0;

          for (let i = 0; i < n_valid; i++) {
            let log_acc = 0;
            let w_acc = 0;
            let pre_v = snap_copies[t][i];

            pre_sum += pre_v;
            for (let k = -2; k <= 2; k++) {
              let ti = t + k;
              if (ti < 0 || ti >= n_years || !snap_copies[ti]) continue;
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
          for (let i = 0; i < n_valid; i++) {
            arr_cur[i] = (blend_arr[i] > 0) ? (blend_arr[i]*mass_sc) : 0;
          }
          if (az_cur) {
            //Conserve overall domain mass without restoring the 1953 polygon discontinuity
            temporally_smoothed[t] = arr_cur;
          }
        }
      }

      if (!fs.existsSync(out_folder)) fs.mkdirSync(out_folder, { recursive: true });

      for (let t = 0; t < n_years; t++) {
        let yr = hyde_years[t];
        let cal_arr = temporally_smoothed[t];
        let u_arr = urban_series[t];
        let target_png_path = path.join(out_folder, `popc_${yr}.png`);
        let fallback_png_path = path.join(
          context.root_dir,
          "histmap/3.data_transform/population_Substrata.outlier_removal/rasters_outliers_removed",
          `popc_${yr}.png`
        );
        let src_png_path = fs.existsSync(target_png_path) ?
          target_png_path :
          (fs.existsSync(fallback_png_path) ? fallback_png_path : null);
        if (!src_png_path) continue;

        let base_png = PNG.sync.read(fs.readFileSync(src_png_path));
        let base_dv = new DataView(base_png.data.buffer, base_png.data.byteOffset, base_png.data.byteLength);
        let rus_sum = 0;
        let bu_sum = 0;

        //Clean foreign land border pixels (`pixel_domain === 0`) where Russian outlier masks spilled across `sub_iso_cr.asc`
        if (yr < 1975 && context.foreign_spillover_pairs && context.foreign_spillover_pairs.length > 0) {
          for (let s = 0; s < context.foreign_spillover_pairs.length; s++) {
            let s_idx = context.foreign_spillover_pairs[s][0];
            let c_idx = context.foreign_spillover_pairs[s][1];
            let clean_val = this.readPositiveFloat32(base_png.data, base_dv, c_idx*4);
            let s4 = s_idx*4;
            if (clean_val > 0) {
              base_dv.setFloat32(s4, clean_val, false);
            } else {
              base_png.data[s4] = 0;
              base_png.data[s4 + 1] = 0;
              base_png.data[s4 + 2] = 0;
              base_png.data[s4 + 3] = 0;
            }
          }
        }

        let az_t = active_zones_series[t];
        let comb_arr = new Float32Array(n_valid);
        let r_feathered_arr = new Float32Array(n_valid);
        let zt_t = zone_targets_series[t] || [];

        for (let i = 0; i < n_valid; i++) {
          let w_feather = context.feather_weights[i];
          let r_val = (cal_arr[i] > 0) ? cal_arr[i] : 0;
          let r_feathered = r_val;

          if (yr < 1975 && r_val > 0 && w_feather < 0.999 && context.foreign_anchor_idx[i] >= 0) {
            let f_idx = context.foreign_anchor_idx[i];
            let f_val = this.readPositiveFloat32(base_png.data, base_dv, f_idx*4);
            if (f_val > 0) {
              let f_clamped = Math.max(r_val*0.55, Math.min(r_val*1.45, f_val));
              r_feathered = w_feather*r_val + (1 - w_feather)*f_clamped;
            }
          }
          r_feathered_arr[i] = r_feathered;
        }

        for (let i = 0; i < n_valid; i++) {
          let r_f = r_feathered_arr[i];
          let u_val = u_arr[i];
          let zid = (az_t) ? az_t[i] : -1;
          let zt = (zid >= 0) ? zt_t[zid] : null;

          if (zt && zt.is_subadmin) {
            let u_sc = Number.isFinite(zt.settled_scale) ? zt.settled_scale : 1.0;

            comb_arr[i] = (zt.target_pop === 0) ? 0 : ((yr >= 1975) ? r_f : (r_f + u_val*u_sc));
          } else {
            comb_arr[i] = r_f;
          }
        }

        if (yr < 1975) {
          let pinhole_touched_zones = new Set();

          for (let ph_pass = 0; ph_pass < 2; ph_pass++) {
            let ph_updates = [];

            for (let i = 0; i < n_valid; i++) {
              let zid = (az_t) ? az_t[i] : -1;
              let zt = (zid >= 0) ? zt_t[zid] : null;
              let g = context.valid_indices[i];
              let cy = Math.floor(g/context.width);
              let cx = g % context.width;

              if (comb_arr[i] > 0 || (zt && zt.target_pop === 0) || cy <= 0 || cy >= context.height - 1) continue;
              let acc = 0;
              let cnt = 0;

              for (let dy = -1; dy <= 1; dy++) {
                for (let dx = -1; dx <= 1; dx++) {
                  if (dx === 0 && dy === 0) continue;
                  let nv = px_to_valid[(cy + dy)*context.width + ((cx + dx + context.width) % context.width)];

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
          if (pinhole_touched_zones.size > 0 && mosaic_mod && typeof mosaic_mod.conserveZoneTargetsUniformScanline === "function")
            mosaic_mod.conserveZoneTargetsUniformScanline(comb_arr, az_t, zt_t, pinhole_touched_zones);
        }

        for (let i = 0; i < n_valid; i++) {
          let idx = context.valid_indices[i];
          let dom = context.pixel_domain[idx];
          let p4 = idx*4;
          let final_val = comb_arr[i];

          if (final_val > 0) {
            base_dv.setFloat32(p4, final_val, false);
          } else {
            base_png.data[p4] = 0;
            base_png.data[p4 + 1] = 0;
            base_png.data[p4 + 2] = 0;
            base_png.data[p4 + 3] = 0;
          }

          if (dom === 1) rus_sum += final_val;
          else if (dom === 2) bu_sum += final_val;
        }

        fs.writeFileSync(target_png_path, PNG.sync.write(base_png));
        year_summaries[yr] = {
          russia_crimea: Math.round(rus_sum),
          belarus_ukraine: Math.round(bu_sum),
          combined: Math.round(rus_sum + bu_sum)
        };
      }

      if (
        global.ViscountSubadminScaler &&
        typeof global.ViscountSubadminScaler.F_writeMassConservationAudit === "function" &&
        Object.keys(subadmin_year_stats).length > 0
      ) {
        global.ViscountSubadminScaler.F_writeMassConservationAudit(
          path.join(context.root_dir, "histmap/1.data_raw/population_regional/POLARIS"),
          subadmin_year_stats
        );
      }

      console.log(`[population_Substrata_russia] Completed compositing ${n_years} benchmark rasters in ${((Date.now() - start_ms)/1000).toFixed(2)}s.`);

      //Return statement
      return {
        elapsed_seconds: Number(((Date.now() - start_ms)/1000).toFixed(2)),
        year_summaries: year_summaries
      };
    }


    /**
     * Helper: Safely reads a positive big-endian IEEE-754 `float32` value from a PNG RGBA buffer.
     * @alias population_Substrata_russia.readPositiveFloat32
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

      //Return statement
      return population_Substrata_russia_masks.readPositiveFloat32(png_data, data_view, p4);
    }


    /**
     * Helper: Resolves a region's target population at `arg1_year` from its `population` dictionary,
     * supporting exact keys, `[min, max]` arrays, or linear interpolation between nearest benchmark years.
     * @alias population_Substrata_russia.resolveZoneTargetPopulation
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
      function extractScalar (val) {
        if (Array.isArray(val) && val.length >= 2) {
          let a = Number(val[0]);
          let b = Number(val[1]);
          if (a > 0 && b > 0) return Math.sqrt(a*b);
          return 0.5*(a + b);
        }
        let n = Number(val);
        return Number.isFinite(n) ? n : -1;
      }

      if (pop_dict[year] !== undefined) {
        let exact = extractScalar(pop_dict[year]);
        if (exact >= 0) return exact;
      }

      let yrs = Object.keys(pop_dict).map(Number).filter(Number.isFinite).sort((a, b) => a - b);
      if (yrs.length === 0) return -1;
      if (year <= yrs[0]) return extractScalar(pop_dict[yrs[0]]);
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
  };
}

if (typeof module !== "undefined" && module.exports)
  module.exports = global.population_Substrata_russia;
