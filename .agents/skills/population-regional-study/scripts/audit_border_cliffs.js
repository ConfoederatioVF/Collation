//Import modules
let fs = require("fs");
let path = require("path");
let { viscount_audit_utils } = require("./viscount_audit_utils");

//Initialise functions
{
  let border_cliffs_auditor = {
    /**
     * Loads and caches a 4320x2160 Hollinger land_area_<yr>.png (km2) closest to the raster filename's year
     * so density cliffs are never conflated with fractional coastline pixel-area transitions.
     * @alias border_cliffs_auditor.resolveLandAreaForRaster
     */
    resolveLandAreaForRaster (arg0_png_path, arg1_svea_root) {
      let png_path = arg0_png_path;
      let svea_root = arg1_svea_root;
      if (!svea_root) return null;
      let rdir = path.join(svea_root, "histmap/1.data_raw/landuse_Hollinger/landarea/3.rasters");
      if (!fs.existsSync(rdir)) return null;
      if (!this._la_years_cache) {
        let yrs = [];
        let ents = fs.readdirSync(rdir);
        for (let i = 0; i < ents.length; i++) {
          let m = ents[i].match(/^land_area_(-?\d+)\.png$/);
          if (m) yrs.push(parseInt(m[1], 10));
        }
        yrs.sort(function (arg0_a, arg1_b) { return arg0_a - arg1_b; });
        this._la_years_cache = yrs;
        this._la_grid_cache = new Map();
      }
      let yrs = this._la_years_cache;
      if (!yrs || yrs.length === 0) return null;
      let bn = path.basename(png_path);
      let ym = bn.match(/(-?\d+)(?:AD|BC)?\.png$/i);
      let yr = 1500;
      if (ym) {
        yr = parseInt(ym[1], 10);
        if (/BC\.png$/i.test(bn) && yr > 0) yr = -yr;
      }
      let best = yrs[0];
      let best_d = Math.abs(yrs[0] - yr);
      for (let i = 1; i < yrs.length; i++) {
        let d = Math.abs(yrs[i] - yr);
        if (d < best_d) { best_d = d; best = yrs[i]; }
      }
      if (this._la_grid_cache.has(best)) return this._la_grid_cache.get(best);
      let fp = path.join(rdir, `land_area_${best}.png`);
      let dec = viscount_audit_utils.decodeFloat32Png(fp);
      if (this._la_grid_cache.size >= 8) {
        let fk = this._la_grid_cache.keys().next().value;
        this._la_grid_cache.delete(fk);
      }
      this._la_grid_cache.set(best, dec.data);
      return dec.data;
    },

    /**
     * Audits internal single-pixel density log10 cliffs and aligned cliff-wall run lengths on one float32 GeoPNG.
     * @alias border_cliffs_auditor.auditSingleRaster
     *
     * @param {string} arg0_png_path
     * @param {Object} [arg1_options]
     *
     * @returns {Object}
     */
    auditSingleRaster (arg0_png_path, arg1_options) {
      //Convert from parameters
      let options = arg1_options || {};
      let png_path = arg0_png_path;

      //Declare local instance variables
      let dec = viscount_audit_utils.decodeFloat32Png(png_path);
      let f = dec.data;
      let h = dec.height;
      let is_pop_headcount = /(?:popc_|population_|stadester_population)/i.test(path.basename(png_path));
      let la_grid = is_pop_headcount ?
        (options.la_grid || this.resolveLandAreaForRaster(png_path, options.svea_root || viscount_audit_utils.findSveaRoot(png_path))) : null;
      let max_p99_soft = Number(options.max_p99_soft) || 1.25;
      let max_wall = Number(options.max_wall_px) || 18;
      let v = dec.valid;
      let w = dec.width;

      //Function body
      let diffs = [];
      let max_run = 0;

      //Horizontal step checks + vertical wall run tracking (comparing land-area normalised density on >= 5 km2 cells)
      let col_run = new Int32Array(w);
      for (let r = 0; r < h; r++) {
        let row_off = r*w;
        let row_run = 0;
        for (let c = 0; c < w - 1; c++) {
          let idx = row_off + c;
          let la0 = la_grid ? la_grid[idx] : 50.0;
          let la1 = la_grid ? la_grid[idx + 1] : 50.0;
          let la_d = (r < h - 1 && la_grid) ? la_grid[idx + w] : 50.0;
          if (v[idx] && v[idx + 1] && f[idx] >= 0.05 && f[idx + 1] >= 0.05 && la0 >= 5.0 && la1 >= 5.0) {
            let d = Math.abs(Math.log10((f[idx]/la0)/(f[idx + 1]/la1)));
            diffs.push(d);
            if (d >= 0.602) {
              col_run[c]++;
              if (col_run[c] > max_run) max_run = col_run[c];
            } else {
              col_run[c] = 0;
            }
          } else {
            col_run[c] = 0;
          }

          if (r < h - 1 && v[idx] && v[idx + w] && f[idx] >= 0.05 && f[idx + w] >= 0.05 && la0 >= 5.0 && la_d >= 5.0) {
            let dv = Math.abs(Math.log10((f[idx]/la0)/(f[idx + w]/la_d)));
            diffs.push(dv);
            if (dv >= 0.602) {
              row_run++;
              if (row_run > max_run) max_run = row_run;
            } else {
              row_run = 0;
            }
          } else {
            row_run = 0;
          }
        }
      }

      diffs.sort(function (arg0_a, arg1_b) { return arg0_a - arg1_b; });
      let p99 = diffs.length > 0 ? diffs[Math.min(diffs.length - 1, Math.floor(diffs.length*0.99))] : 0.0;
      let errors = [];
      if (p99 > max_p99_soft)
        errors.push(`[CLIFF] ${path.basename(png_path)} p99_soft_jump=${p99.toFixed(3)} > ${max_p99_soft}.`);
      if (max_run >= max_wall)
        errors.push(`[CLIFF_WALL] ${path.basename(png_path)} max_wall_run_px=${max_run} >= ${max_wall}.`);

      //Return statement
      return {
        errors: errors,
        file: path.basename(png_path),
        max_wall_run_px: max_run,
        p99_soft_jump: Number(p99.toFixed(4))
      };
    },

    /**
     * Audits cross-region seams between the target project and completed sibling Viscount projects.
     * @alias border_cliffs_auditor.auditInterRegionSeams
     *
     * @param {string} arg0_project_key
     * @param {string} arg1_domain_dir
     * @param {string} arg2_svea_root
     * @param {Array<string>} arg3_errors
     * @param {Array<string>} arg4_warnings
     *
     * @returns {Object}
     */
    auditInterRegionSeams (arg0_project_key, arg1_domain_dir, arg2_svea_root, arg3_errors, arg4_warnings) {
      //Convert from parameters
      let domain_dir = arg1_domain_dir;
      let errors = arg3_errors;
      let proj_key = String(arg0_project_key || "").toUpperCase();
      let svea_root = arg2_svea_root;
      let warnings = arg4_warnings;

      //Guard clauses
      if (!proj_key || !svea_root) return { seams_checked: 0 };

      //Function body
      //Check active frontier buffer points in domain geojson
      let all_gj = path.join(domain_dir, "geojson/00_all_periods.geojson");
      let frontier_pts = 0;
      if (fs.existsSync(all_gj)) {
        let gj = JSON.parse(fs.readFileSync(all_gj, "utf8"));
        let feats = Array.isArray(gj.features) ? gj.features : [];
        for (let i = 0; i < feats.length; i++)
          if (feats[i] && feats[i].properties && feats[i].properties.is_frontier_buffer)
            frontier_pts++;
      }
      if (frontier_pts === 0)
        warnings.push(`[SEAM_BUFFER] ${proj_key} has 0 is_frontier_buffer cross-frontier conditioning sites in 00_all_periods.geojson.`);

      //Check composed rasters in rasters_4.interpolated_to_GHSL or 2.population_rasters
      let comp_dir = path.join(svea_root, "histmap/3.data_transform/population_Substrata.viscount/rasters_4.interpolated_to_GHSL");
      let seam_dir = fs.existsSync(comp_dir) ? comp_dir : path.join(domain_dir, "2.population_rasters");
      if (!fs.existsSync(seam_dir)) return { frontier_pts: frontier_pts, seams_checked: 0 };

      let probe_years = [-2000, 0, 1000, 1500, 1800, 1900];
      let checked = 0;
      for (let i = 0; i < probe_years.length; i++) {
        let y = probe_years[i];
        let cands = [
          path.join(seam_dir, `popc_${y}.png`),
          path.join(seam_dir, y < 0 ? `popc_${Math.abs(y)}BC.png` : `popc_${y}AD.png`)
        ];
        for (let c = 0; c < cands.length; c++) {
          if (fs.existsSync(cands[c])) {
            let res = this.auditSingleRaster(cands[c], { max_p99_soft: 1.25, max_wall_px: 18 });
            errors.push(...res.errors);
            checked++;
            break;
          }
        }
      }

      //Return statement
      return { frontier_pts: frontier_pts, seams_checked: checked };
    },

    /**
     * Audits cross-ISO3 land border cliffs and national mass-inflation outliers against HYDE baseline rasters.
     * @alias border_cliffs_auditor.auditIso3Discontinuities
     *
     * @param {string} arg0_target_dir
     * @param {string} arg1_svea_root
     * @param {Object} [arg2_options]
     *
     * @returns {Object}
     */
    auditIso3Discontinuities (arg0_target_dir, arg1_svea_root, arg2_options) {
      //Convert from parameters
      let options = arg2_options || {};
      let svea_root = arg1_svea_root;
      let target_dir = arg0_target_dir;

      //Declare local instance variables
      let errors = Array.isArray(options.errors) ? options.errors : [];
      let warnings = Array.isArray(options.warnings) ? options.warnings : [];
      let iso_path = svea_root ? path.join(svea_root, "histmap/1.data_raw/metadata_HYDE/general_files/iso_cr.asc") : "";

      //Guard clauses
      if (!iso_path || !fs.existsSync(iso_path))
        return { checked_years: 0, errors: errors, warnings: warnings };

      //Function body
      let txt = fs.readFileSync(iso_path, "utf8");
      let lines = txt.split(/\r?\n/);
      let w = 4320;
      let h = 2160;
      let nd = -9999;
      let start_row = 0;

      for (let i = 0; i < Math.min(12, lines.length); i++) {
        let t = lines[i].trim();
        if (/^ncols/i.test(t)) w = parseInt(t.split(/\s+/)[1], 10);
        else if (/^nrows/i.test(t)) h = parseInt(t.split(/\s+/)[1], 10);
        else if (/^nodata_value/i.test(t)) nd = parseFloat(t.split(/\s+/)[1]);
        else if (/^[-0-9]/.test(t)) {
          start_row = i;
          break;
        }
      }
      let iso_grid = new Int32Array(w*h);
      let k_idx = 0;

      for (let r = start_row; r < lines.length && k_idx < w*h; r++) {
        let parts = lines[r].trim().split(/\s+/);
        for (let j = 0; j < parts.length && k_idx < w*h; j++) {
          if (!parts[j]) continue;
          let v = parseInt(parts[j], 10);
          iso_grid[k_idx++] = (v === nd || isNaN(v)) ? 0 : v;
        }
      }

      let pop_dir = path.join(target_dir, "2.population_rasters");
      let vel_dir = path.join(target_dir, "population_rasters");
      let is_velk = (!fs.existsSync(pop_dir) && fs.existsSync(vel_dir));
      let scan_dir = fs.existsSync(pop_dir) ? pop_dir : (is_velk ? vel_dir : target_dir);
      let probe_years = [1000, 1500, 1700, 1800, 1850, 1900];
      let checked_years = 0;

      for (let y_i = 0; y_i < probe_years.length; y_i++) {
        let yr = probe_years[y_i];
        let fn_cand = is_velk ? `population_${yr}.png` : `popc_${yr}.png`;
        let rp = path.join(scan_dir, fn_cand);
        let hp = path.join(svea_root, `histmap/2.data_cleaning/landuse_HYDE/rasters/popc_${yr}AD.png`);

        if (!fs.existsSync(rp) || !fs.existsSync(hp)) continue;
        let f_dec = viscount_audit_utils.decodeFloat32Png(rp);
        let h_dec = viscount_audit_utils.decodeFloat32Png(hp);
        let f = f_dec.data;
        let hd = h_dec.data;
        let by_iso = new Map();
        let border_pairs = new Map();

        for (let r = 0; r < h; r++) {
          let ro = r*w;
          for (let c = 0; c < w; c++) {
            let i = ro + c;
            let val = f[i];
            let ic = iso_grid[i];

            if (!(val >= 0.05) || !(ic > 0)) continue;
            let irec = by_iso.get(ic);
            if (!irec) {
              irec = { n: 0, sum_h: 0, sum_v: 0 };
              by_iso.set(ic, irec);
            }
            irec.n++;
            irec.sum_v += val;
            irec.sum_h += hd[i];

            let nbrs = [];
            if (c + 1 < w) nbrs.push(i + 1);
            if (r + 1 < h) nbrs.push(i + w);
            for (let n_i = 0; n_i < nbrs.length; n_i++) {
              let j = nbrs[n_i];
              let ic2 = iso_grid[j];
              if (!(ic2 > 0) || ic === ic2 || !(f[j] >= 0.05)) continue;
              let a = Math.min(ic, ic2);
              let b = Math.max(ic, ic2);
              let pkey = `${a}-${b}`;
              let prec = border_pairs.get(pkey);
              if (!prec) {
                prec = { h: [], v: [] };
                border_pairs.set(pkey, prec);
              }
              let va = (ic === a) ? val : f[j];
              let vb = (ic === a) ? f[j] : val;
              prec.v.push(Math.log10(va/vb));
              let ha = (ic === a) ? hd[i] : hd[j];
              let hb = (ic === a) ? hd[j] : hd[i];
              if (ha >= 0.05 && hb >= 0.05) prec.h.push(Math.log10(ha/hb));
            }
          }
        }

        border_pairs.forEach(function (arg0_rec, arg1_pair) {
          if (arg0_rec.v.length < 15) return;
          arg0_rec.v.sort(function (arg0_a, arg1_b) { return arg0_a - arg1_b; });
          let mv = arg0_rec.v[Math.floor(arg0_rec.v.length/2)];
          if (Math.abs(mv) < 0.48) return;
          arg0_rec.h.sort(function (arg0_a, arg1_b) { return arg0_a - arg1_b; });
          let mh = (arg0_rec.h.length >= 10) ? arg0_rec.h[Math.floor(arg0_rec.h.length/2)] : 0;
          if (Math.abs(mv) > Math.abs(mh) + 0.25) {
            errors.push(`[ISO3_BORDER_CLIFF] yr=${yr} pair=${arg1_pair} px=${arg0_rec.v.length} vis_med_log10=${mv.toFixed(3)} (${Math.pow(10, Math.abs(mv)).toFixed(2)}x) vs hyde=${mh.toFixed(3)} (${Math.pow(10, Math.abs(mh)).toFixed(2)}x).`);
          }
        });

        let iso_ratios = [];
        by_iso.forEach(function (arg0_rec, arg1_ic) {
          if (arg0_rec.n >= 40 && arg0_rec.sum_h >= 50000)
            iso_ratios.push({ ic: arg1_ic, r: arg0_rec.sum_v/arg0_rec.sum_h, sum_h: arg0_rec.sum_h, sum_v: arg0_rec.sum_v });
        });
        if (iso_ratios.length >= 2) {
          let sr = iso_ratios.map(function (arg0_x) { return arg0_x.r; }).sort(function (arg0_a, arg1_b) { return arg0_a - arg1_b; });
          let med_r = sr[Math.floor(sr.length/2)];
          for (let x = 0; x < iso_ratios.length; x++) {
            let item = iso_ratios[x];
            let rel = item.r/Math.max(1e-6, med_r);
            if (item.r >= 8.0 && rel >= 8.0) {
              errors.push(`[ISO3_MASS_INFLATION] yr=${yr} iso=${item.ic} vis=${Math.round(item.sum_v)} vs hyde=${Math.round(item.sum_h)} (${item.r.toFixed(2)}x HYDE, ${rel.toFixed(2)}x domain median).`);
            }
          }
        }
        checked_years++;
      }

      //Return statement
      return { checked_years: checked_years, errors: errors, warnings: warnings };
    },

    /**
     * Audits a domain directory (`1.kriged_rasters/` + `2.population_rasters/`) or single raster PNG.
     * @alias border_cliffs_auditor.runAudit
     *
     * @param {string} arg0_target
     * @param {Object} [arg1_options]
     *
     * @returns {Object}
     */
    runAudit (arg0_target, arg1_options) {
      //Convert from parameters
      let options = arg1_options || {};
      let target = path.resolve(arg0_target);

      //Declare local instance variables
      let errors = [];
      let audited = [];
      let svea_root = viscount_audit_utils.findSveaRoot(target);
      let warnings = [];

      //Guard clauses
      if (!fs.existsSync(target))
        return { audited: 0, errors: [`Target not found: ${target}`], warnings: warnings };

      //Function body
      let st = fs.statSync(target);
      if (st.isFile()) {
        let r = this.auditSingleRaster(target, options);
        audited.push(r);
        errors.push(...r.errors);
      } else if (!options.audit_iso3 || options.check_inter_region) {
        let subdirs = ["1.kriged_rasters", "2.population_rasters"];
        for (let i = 0; i < subdirs.length; i++) {
          let d = path.join(target, subdirs[i]);
          if (!fs.existsSync(d)) continue;
          let pngs = fs.readdirSync(d).filter(function (arg0_f) { return /\.png$/i.test(arg0_f); }).sort();
          //Sample representative rasters across the chronological span (max 12 per folder for speed)
          let step = Math.max(1, Math.floor(pngs.length/12));
          for (let x = 0; x < pngs.length; x += step) {
            let r = this.auditSingleRaster(path.join(d, pngs[x]), options);
            audited.push(r);
            errors.push(...r.errors);
          }
        }
      }

      let seam_res = null;
      if (options.check_inter_region) {
        let proj = options.project || viscount_audit_utils.resolveProjectKey(target, svea_root);
        seam_res = this.auditInterRegionSeams(proj, target, svea_root, errors, warnings);
      }

      let iso3_res = null;
      if (options.audit_iso3)
        iso3_res = this.auditIso3Discontinuities(target, svea_root, { errors: errors, warnings: warnings });

      //Return statement
      return {
        audited_count: audited.length,
        errors: errors,
        iso3: iso3_res,
        seams: seam_res,
        warnings: warnings
      };
    }
  };

  if (require.main === module) {
    let argv = process.argv.slice(2);
    let opts = { audit_iso3: false, check_inter_region: false, project: "" };
    let target = "";
    for (let i = 0; i < argv.length; i++) {
      if (argv[i] === "--check-inter-region") opts.check_inter_region = true;
      else if (argv[i] === "--audit-iso3") opts.audit_iso3 = true;
      else if (argv[i] === "--project" && argv[i + 1]) { opts.project = argv[i + 1]; i++; }
      else if (argv[i].startsWith("--project=")) opts.project = argv[i].slice(10);
      else if (!argv[i].startsWith("--") && !target) target = argv[i];
    }
    if (!target) {
      console.error("[audit_border_cliffs] Usage: node audit_border_cliffs.js <domain_dir_or_png> [--check-inter-region --project <KEY>] [--audit-iso3]");
      process.exit(1);
    }
    let res = border_cliffs_auditor.runAudit(target, opts);
    for (let i = 0; i < res.warnings.length; i++) console.log(`[WARN] ${res.warnings[i]}`);
    for (let i = 0; i < res.errors.length; i++) console.error(`[FAIL] ${res.errors[i]}`);
    console.log(`[audit_border_cliffs] Summary: audited=${res.audited_count}, errors=${res.errors.length}, warnings=${res.warnings.length}`);
    process.exit(res.errors.length > 0 ? 1 : 0);
  } else if (typeof module !== "undefined" && module.exports) {
    module.exports = { border_cliffs_auditor: border_cliffs_auditor };
  }
}
