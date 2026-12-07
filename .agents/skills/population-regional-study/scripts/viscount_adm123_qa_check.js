//Import modules
let fs = require("node:fs");
let path = require("node:path");

//Initialise functions
{
  let viscount_adm123_qa_check = {
    /**
     * Returns benchmark QA years required for a sorted array of attested raster years at one ADM level.
     * @alias viscount_adm123_qa_check.getRequiredBenchmarkYears
     *
     * @param {Array<number>} arg0_years
     *
     * @returns {Array<number>}
     */
    getRequiredBenchmarkYears (arg0_years) {
      //Convert from parameters
      let years = Array.isArray(arg0_years) ? arg0_years.slice().sort(function (arg0_a, arg1_b) { return arg0_a - arg1_b; }) : [];

      //Guard clauses
      if (years.length === 0) return [];
      if (years.length <= 5) return years;

      //Function body
      let has_modern_benchmark = false;
      let modern_first = null;
      let modern_last = null;
      let req = [];

      for (let i = 0; i < years.length; i++) {
        let yr = years[i];
        let is_cen = (yr <= 1700);
        let is_dec = (yr >= 1710 && yr <= 1950 && yr % 10 === 0);

        if (is_cen || is_dec) req.push(yr);
        if (yr > 1950) {
          if (modern_first === null) modern_first = yr;
          modern_last = yr;
          if ([1960, 1970, 1980, 1990, 2000, 2010, 2020, 2024, 2025, 2026].includes(yr))
            has_modern_benchmark = true;
        }
      }
      if (modern_last !== null && !has_modern_benchmark) req.push(modern_last);
      else if (modern_last !== null && req.indexOf(modern_last) < 0 && !req.some(function (arg0_y) { return arg0_y > 1950; }))
        req.push(modern_last);
      if (req.length === 0) req.push(years[0], years[years.length - 1]);

      //Return statement
      return Array.from(new Set(req)).sort(function (arg0_a, arg1_b) { return arg0_a - arg1_b; });
    },

    /**
     * Verifies individual per-level rasters (`rasters/adm{1,2,3}/`) and both raster + labelled vector
     * visual QA plots (`qa_visuals/adm{1,2,3}/`) for a macroregion.
     * @alias viscount_adm123_qa_check.verifyPerLevelRastersAndQa
     *
     * @param {string} arg0_region
     * @param {string} arg1_sub_dir
     * @param {Object} [arg2_options]
     *
     * @returns {Object}
     */
    verifyPerLevelRastersAndQa (arg0_region, arg1_sub_dir, arg2_options) {
      //Convert from parameters
      let options = arg2_options || {};
      let region = String(arg0_region || "").trim().toUpperCase();
      let sub_dir = String(arg1_sub_dir || "");

      //Declare local instance variables
      let errors = [];
      let levels_summary = {};
      let present_levels = [];
      let qa_root = path.join(sub_dir, "qa_visuals");
      let raster_root = path.join(sub_dir, "rasters");

      //Function body
      for (let lvl = 1; lvl <= 3; lvl++) {
        let r_dir = path.join(raster_root, `adm${lvl}`);
        let q_dir = path.join(qa_root, `adm${lvl}`);
        let r_re = new RegExp(`^subadmin_adm${lvl}_id_(-?\\d+)\\.png$`, "i");
        let raster_yrs = [];

        if (fs.existsSync(r_dir)) {
          let r_files = fs.readdirSync(r_dir);
          for (let i = 0; i < r_files.length; i++) {
            let m = r_files[i].match(r_re);
            if (m) raster_yrs.push(Number(m[1]));
          }
        }
        raster_yrs.sort(function (arg0_a, arg1_b) { return arg0_a - arg1_b; });

        if (raster_yrs.length === 0) {
          levels_summary[lvl] = { present: false, raster_count: 0 };
          continue;
        }
        present_levels.push(lvl);

        let missing_meta = [];
        for (let i = 0; i < raster_yrs.length; i++) {
          let yr = raster_yrs[i];
          if (!fs.existsSync(path.join(r_dir, `subadmin_adm${lvl}_meta_${yr}.json`)))
            missing_meta.push(yr);
        }
        if (missing_meta.length > 0)
          errors.push(`ADM${lvl} missing metadata JSON for year(s): ${missing_meta.slice(0, 8).join(", ")}`);

        let q_files = fs.existsSync(q_dir) ? fs.readdirSync(q_dir) : [];
        let raster_qa_yrs = new Set();
        let vector_qa_yrs = new Set();
        let raster_qa_re = new RegExp(`^qa_adm${lvl}_(-?\\d+)\\.png$`, "i");
        let vector_qa_re = new RegExp(`^${region}_adm${lvl}_(-?\\d+)\\.png$`, "i");

        for (let i = 0; i < q_files.length; i++) {
          let rm = q_files[i].match(raster_qa_re);
          if (rm) raster_qa_yrs.add(Number(rm[1]));
          let vm = q_files[i].match(vector_qa_re);
          if (vm) vector_qa_yrs.add(Number(vm[1]));
        }

        let req_yrs = this.getRequiredBenchmarkYears(raster_yrs);
        let missing_r_qa = [];
        for (let i = 0; i < req_yrs.length; i++) {
          if (!raster_qa_yrs.has(req_yrs[i])) missing_r_qa.push(req_yrs[i]);
        }
        if (missing_r_qa.length > 0)
          errors.push(`ADM${lvl} missing individual raster QA plots qa_adm${lvl}_<yr>.png for year(s): ${missing_r_qa.slice(0, 8).join(", ")}`);
        if (options.require_labelled_vector !== false && vector_qa_yrs.size === 0)
          errors.push(`ADM${lvl} missing labelled vector QA plot ${region}_adm${lvl}_<yr>.png in ${q_dir}`);

        levels_summary[lvl] = {
          present: true,
          raster_count: raster_yrs.length,
          raster_qa_count: raster_qa_yrs.size,
          vector_qa_count: vector_qa_yrs.size
        };
      }

      if (!levels_summary[1] || !levels_summary[1].present)
        errors.push(`Missing split ADM1 rasters in ${path.join(raster_root, "adm1")}`);

      //Return statement
      return {
        errors: errors,
        levels_summary: levels_summary,
        ok: errors.length === 0,
        present_levels: present_levels
      };
    }
  };

  module.exports = { viscount_adm123_qa_check: viscount_adm123_qa_check };
}
