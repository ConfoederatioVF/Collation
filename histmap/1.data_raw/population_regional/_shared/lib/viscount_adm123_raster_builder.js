//Import modules
let { execFileSync } = require("node:child_process");
let fs = require("node:fs");
let path = require("node:path");
let GeosFramework = require(path.resolve(__dirname, "../../../../../UF/js/geospatiale/geos_framework.js"));
let { viscount_subadmin_utils } = require(path.join(__dirname, "viscount_subadmin_utils.js"));

//Initialise constants
let CANONICAL_REGIONS = [
  "CENTAUR", "POLARIS", "PRETA", "JADE", "INDUS", "CASTLE", "MANDALA",
  "SARAY", "HANDBOOK", "MAGNETIC", "QUIPU", "JAGUAR", "AUSTRAL", "NICETHI"
];
let PLOT_UTILS_PY = path.join(__dirname, "viscount_plot_utils.py");
let PYTHON_EXE = fs.existsSync("C:\\Users\\htmlp\\anaconda3\\envs\\sam_env\\python.exe") ?
  "C:\\Users\\htmlp\\anaconda3\\envs\\sam_env\\python.exe" : "python";
let SVEA_ROOT = path.resolve(__dirname, "../../../../..");

//Initialise functions
{
  let viscount_adm123_raster_builder = {
    /**
     * Rasterises one `(region, year, adm_level)` feature list into `rasters/adm<L>/` and optional `qa_visuals/adm<L>/`.
     * @alias viscount_adm123_raster_builder.buildLevelRasterFromFeatures
     *
     * @param {string} arg0_region
     * @param {number} arg1_year
     * @param {number} arg2_adm_level
     * @param {Array<Object>} arg3_features
     * @param {Uint8Array|null} arg4_land_mask
     * @param {Object|null} [arg5_enum_lookup]
     * @param {Array<Object>|null} [arg6_survey_lines]
     * @param {boolean|string} [arg7_render_qa=true]
     * @param {Array<number>|null} [arg8_all_years]
     *
     * @returns {Promise<Object|null>}
     */
    async buildLevelRasterFromFeatures (arg0_region, arg1_year, arg2_adm_level, arg3_features, arg4_land_mask, arg5_enum_lookup, arg6_survey_lines, arg7_render_qa, arg8_all_years) {
      //Convert from parameters
      let all_years = arg8_all_years || null;
      let enum_lookup = arg5_enum_lookup || null;
      let features = arg3_features || [];
      let land_mask = arg4_land_mask || null;
      let lvl = parseInt(arg2_adm_level, 10);
      let reg = String(arg0_region).toUpperCase();
      let render_qa = (arg7_render_qa !== undefined) ? arg7_render_qa : true;
      let survey_lines = arg6_survey_lines || null;
      let yr = parseInt(arg1_year, 10);

      //Declare local instance variables
      let sub_dir = path.join(SVEA_ROOT, "histmap/1.data_raw/population_regional", reg, "_shared/subadmin");
      let out_dir = path.join(sub_dir, "rasters", `adm${lvl}`);
      let sources = new Set();
      let units = [];

      //Function body
      fs.mkdirSync(out_dir, { recursive: true });
      for (let i = 0; i < features.length; i++) {
        let ft = features[i];
        let g = await GeosFramework.repairPolygonal(ft.geometry);
        if (!g) continue;
        let u = {
          adm_level: lvl,
          border_source: String(ft.border_source || "primary_hgis"),
          code: String(ft.code || ft.entity_uid || `${reg}_L${lvl}_${yr}_${i + 1}`),
          entity_uid: ft.entity_uid,
          enumeration_method: ft.enumeration_method,
          enumeration_source: ft.enumeration_source || ft.source,
          enumeration_year: ft.enumeration_year || ft.source_year || yr,
          geometry: g,
          historically_invariant_border: Boolean(ft.historically_invariant_border),
          id: i + 1,
          is_city_state: Boolean(ft.is_city_state),
          is_island: Boolean(ft.is_island),
          is_survey_border: Boolean(ft.is_survey_border),
          name: String(ft.name || `Unit_${i + 1}`),
          parent_unit_name: ft.parent_unit_name,
          population: ft.population,
          population_reliability: ft.population_reliability,
          source: String(ft.source || "attested_hgis"),
          source_year: parseInt(ft.source_year || yr, 10),
          uncertainty_pct: ft.uncertainty_pct
        };
        sources.add(u.source);
        units.push(u);
      }
      if (units.length === 0) {
        //Return statement
        return null;
      }

      let id_grid = await viscount_subadmin_utils.rasteriseGeometriesVectorised(
        units,
        land_mask,
        (lvl === 3) ? 1 : 4,
        80,
        survey_lines
      );
      let any_fg = false;
      for (let i = 0; i < id_grid.length; i++) {
        if (id_grid[i] > 0) {
          any_fg = true;
          break;
        }
      }
      if (!any_fg) {
        //Return statement
        return null;
      }

      let png_path = path.join(out_dir, `subadmin_adm${lvl}_id_${yr}.png`);
      let meta_path = path.join(out_dir, `subadmin_adm${lvl}_meta_${yr}.json`);
      let meta = this.writeEnrichedSubadminMeta(
        id_grid,
        units,
        png_path,
        meta_path,
        reg,
        yr,
        Array.from(sources).sort(),
        enum_lookup,
        { adm_level: lvl }
      );

      if (render_qa && (render_qa === "all" || this.shouldRenderLevelQaYear(yr, all_years))) {
        let qa_out = path.join(sub_dir, "qa_visuals", `adm${lvl}`, `qa_adm${lvl}_${yr}.png`);
        this.spawnPlotUtilsQa(reg, yr, png_path, meta_path, qa_out);
      }

      //Return statement
      return meta;
    },

    /**
     * Enriches a unit object with enumeration provenance, reliability, `adm_level`, and parent metadata.
     * @alias viscount_adm123_raster_builder.enrichUnitMetadata
     *
     * @param {Object} arg0_unit
     * @param {number} arg1_year
     * @param {Object|null} [arg2_enum_lookup]
     *
     * @returns {Object}
     */
    enrichUnitMetadata (arg0_unit, arg1_year, arg2_enum_lookup) {
      //Convert from parameters
      let enum_map = arg2_enum_lookup || {};
      let u = Object.assign({}, arg0_unit);
      let yr = parseInt(arg1_year, 10);

      //Declare local instance variables
      let name_key = String(u.name || "").trim().toLowerCase();
      let uid_key = String(u.entity_uid || "");
      let rec = enum_map[uid_key] || enum_map[name_key] || {};

      //Function body
      let pop = u.population;
      if ((pop === undefined || pop === null) && rec.population !== undefined && rec.population !== null) {
        pop = rec.population;
      }
      u.population = (pop === undefined || pop === null) ? null : Number(Number(pop).toFixed(2));

      let rel = String(
        u.population_reliability ||
        rec.population_reliability ||
        (u.population !== null ? "scholarly_estimate" : "unenumerated")
      );
      u.population_reliability = rel;
      u.adm_level = parseInt(u.adm_level || rec.adm_level || 1, 10);
      if (u.parent_unit_name || rec.parent_unit_name) u.parent_unit_name = String(u.parent_unit_name || rec.parent_unit_name);
      if (u.entity_uid || rec.entity_uid) u.entity_uid = String(u.entity_uid || rec.entity_uid);
      if (u.enumeration_source || rec.enumeration_source || u.source) {
        u.enumeration_source = String(u.enumeration_source || rec.enumeration_source || u.source);
      }
      u.enumeration_year = parseInt(u.enumeration_year || rec.enumeration_year || u.source_year || yr, 10);
      u.enumeration_method = String(
        u.enumeration_method ||
        rec.enumeration_method ||
        (u.population !== null ? "direct_primary_tabulation" : "unenumerated_boundaries_only")
      );
      if (u.uncertainty_pct !== undefined && u.uncertainty_pct !== null) {
        u.uncertainty_pct = Number(u.uncertainty_pct);
      } else if (rec.uncertainty_pct !== undefined && rec.uncertainty_pct !== null) {
        u.uncertainty_pct = Number(rec.uncertainty_pct);
      } else {
        u.uncertainty_pct = (rel === "census_direct") ? 5.0 : (u.population !== null ? 15.0 : null);
      }

      //Return statement
      return u;
    },

    /**
     * Renders individual `qa_visuals/adm<L>/qa_adm<L>_<year>.png` raster QA plots for built split levels via `viscount_plot_utils.py`.
     * @alias viscount_adm123_raster_builder.renderExistingLevelQaPlots
     *
     * @param {string} [arg0_region="ALL"]
     * @param {Array<number>} [arg1_levels=[1,2,3]]
     * @param {boolean} [arg2_all_years=false]
     * @param {boolean} [arg3_force=false]
     *
     * @returns {Object}
     */
    renderExistingLevelQaPlots (arg0_region, arg1_levels, arg2_all_years, arg3_force) {
      //Convert from parameters
      let all_years = Boolean(arg2_all_years);
      let force = Boolean(arg3_force);
      let levels = Array.isArray(arg1_levels) ? arg1_levels : [1, 2, 3];
      let region_arg = String(arg0_region || "ALL").toUpperCase();

      //Declare local instance variables
      let regs = (region_arg === "ALL") ? CANONICAL_REGIONS : [region_arg];
      let summary = {};

      //Function body
      for (let ri = 0; ri < regs.length; ri++) {
        let reg = regs[ri];
        let sub_dir = path.join(SVEA_ROOT, "histmap/1.data_raw/population_regional", reg, "_shared/subadmin");
        let r_root = path.join(sub_dir, "rasters");
        let q_root = path.join(sub_dir, "qa_visuals");
        let reg_stats = {};

        for (let li = 0; li < levels.length; li++) {
          let lvl = levels[li];
          let r_lvl = path.join(r_root, `adm${lvl}`);
          if (!fs.existsSync(r_lvl)) {
            reg_stats[`adm${lvl}`] = { rasters: 0, rendered: 0, skipped_cached: 0 };
            continue;
          }

          let pat = new RegExp(`^subadmin_adm${lvl}_id_(-?\\d+)\\.png$`, "i");
          let yr_files = [];
          let r_entries = fs.readdirSync(r_lvl);
          for (let ei = 0; ei < r_entries.length; ei++) {
            let m = pat.exec(r_entries[ei]);
            if (m) yr_files.push(parseInt(m[1], 10));
          }
          yr_files.sort(function (a, b) { return a - b; });

          let q_lvl = path.join(q_root, `adm${lvl}`);
          fs.mkdirSync(q_lvl, { recursive: true });
          let rendered = 0;
          let skipped = 0;

          for (let yi = 0; yi < yr_files.length; yi++) {
            let yr = yr_files[yi];
            if (!all_years && !this.shouldRenderLevelQaYear(yr, yr_files)) continue;
            let png_p = path.join(r_lvl, `subadmin_adm${lvl}_id_${yr}.png`);
            let meta_p = path.join(r_lvl, `subadmin_adm${lvl}_meta_${yr}.json`);
            let qa_p = path.join(q_lvl, `qa_adm${lvl}_${yr}.png`);
            if (!fs.existsSync(meta_p)) continue;

            if (!force && fs.existsSync(qa_p)) {
              let qa_st = fs.statSync(qa_p);
              let png_st = fs.statSync(png_p);
              if (qa_st.size > 4096 && qa_st.mtimeMs >= png_st.mtimeMs) {
                skipped++;
                continue;
              }
            }
            try {
              this.spawnPlotUtilsQa(reg, yr, png_p, meta_p, qa_p);
              rendered++;
            } catch (err) {
              console.log(`[render_level_qa] WARN ${reg} ADM${lvl} ${yr}: ${err.message}`);
            }
          }
          reg_stats[`adm${lvl}`] = {
            rasters: yr_files.length,
            rendered: rendered,
            skipped_cached: skipped
          };
        }
        summary[reg] = reg_stats;
        console.log(`[render_level_qa] ${reg}: ${JSON.stringify(reg_stats)}`);
      }

      //Return statement
      return summary;
    },

    /**
     * Returns `true` if `arg0_year` is a required benchmark year for per-level raster QA plots.
     * @alias viscount_adm123_raster_builder.shouldRenderLevelQaYear
     *
     * @param {number} arg0_year
     * @param {Array<number>|null} [arg1_all_years]
     *
     * @returns {boolean}
     */
    shouldRenderLevelQaYear (arg0_year, arg1_all_years) {
      //Convert from parameters
      let all_years = arg1_all_years || null;
      let yr = parseInt(arg0_year, 10);

      //Guard clauses
      if (all_years && all_years.length <= 20) return true;
      if (yr <= 1700) return true;
      if (yr >= 1710 && yr <= 1950 && yr%10 === 0) return true;
      if ([1960, 1970, 1980, 1990, 2000, 2010, 2020, 2024, 2025, 2026].includes(yr)) return true;
      if (all_years && all_years.length > 0) {
        //Return statement
        return yr === Math.min(...all_years) || yr === Math.max(...all_years);
      }

      //Return statement
      return false;
    },

    /**
     * Invokes `viscount_plot_utils.py --subadmin-qa` only when QA image rendering is requested.
     * @alias viscount_adm123_raster_builder.spawnPlotUtilsQa
     *
     * @param {string} arg0_region
     * @param {number} arg1_year
     * @param {string} arg2_png_path
     * @param {string} arg3_meta_path
     * @param {string} arg4_out_png
     */
    spawnPlotUtilsQa (arg0_region, arg1_year, arg2_png_path, arg3_meta_path, arg4_out_png) {
      execFileSync(PYTHON_EXE, [
        PLOT_UTILS_PY,
        "--subadmin-qa",
        "--region", String(arg0_region),
        "--year", String(arg1_year),
        "--png", arg2_png_path,
        "--meta", arg3_meta_path,
        "--out", arg4_out_png
      ], { encoding: "utf8", stdio: "pipe" });
    },

    /**
     * Writes `adm_level_attestation.json`, `subadmin_adm_enumerations.json`, and lit-review CSV.
     * @alias viscount_adm123_raster_builder.writeAdmAttestationAndEnumerations
     *
     * @param {string} arg0_region
     * @param {Array<Object>} arg1_attestation_rows
     * @param {Array<Object>} arg2_enum_records
     *
     * @returns {Array<string>} `[att_path, enum_path]`
     */
    writeAdmAttestationAndEnumerations (arg0_region, arg1_attestation_rows, arg2_enum_records) {
      //Convert from parameters
      let att_rows = arg1_attestation_rows || [];
      let enum_records = arg2_enum_records || [];
      let reg = String(arg0_region).toUpperCase();

      //Declare local instance variables
      let sub_dir = path.join(SVEA_ROOT, "histmap/1.data_raw/population_regional", reg, "_shared/subadmin");
      let att_path = path.join(sub_dir, "adm_level_attestation.json");
      let enum_path = path.join(sub_dir, "subadmin_adm_enumerations.json");
      let lit_csv = path.join(sub_dir, "subadmin_enumerations_for_literature_reviews.csv");
      let by_yr_lvl_parent = new Map();
      let by_yr_lvl_units = new Map();
      let utc_now = new Date().toISOString().replace(/\.\d{3}Z$/, "Z");

      //Function body
      fs.mkdirSync(sub_dir, { recursive: true });
      fs.writeFileSync(att_path, JSON.stringify({
        entries: att_rows,
        region: reg,
        schema_version: "4.0_adm123_attestation",
        updated_at_utc: utc_now
      }, null, 2), "utf8");

      for (let i = 0; i < enum_records.length; i++) {
        let rec = enum_records[i];
        let yr = parseInt(rec.year, 10);
        let lvl = parseInt(rec.adm_level, 10);
        let yk = `${yr}|${lvl}`;
        let list = by_yr_lvl_units.get(yk);
        if (!list) {
          list = [];
          by_yr_lvl_units.set(yk, list);
        }
        list.push(rec);
        if (rec.population !== undefined && rec.population !== null && rec.parent_unit_name) {
          let pk = `${yr}|${lvl}|${String(rec.parent_unit_name).trim().toLowerCase()}`;
          by_yr_lvl_parent.set(pk, (by_yr_lvl_parent.get(pk) || 0.0) + Number(rec.population));
        }
      }

      let reconciliation = [];
      let sorted_keys = Array.from(by_yr_lvl_units.keys()).sort();
      for (let ki = 0; ki < sorted_keys.length; ki++) {
        let [yr_s, lvl_s] = sorted_keys[ki].split("|");
        let yr = parseInt(yr_s, 10);
        let lvl = parseInt(lvl_s, 10);
        if (lvl >= 3) continue;
        let rows = by_yr_lvl_units.get(sorted_keys[ki]);
        for (let i = 0; i < rows.length; i++) {
          let p_rec = rows[i];
          let p_pop = p_rec.population;
          if (p_pop === undefined || p_pop === null || Number(p_pop) <= 0) continue;
          let p_name = String(p_rec.name || "").trim().toLowerCase();
          let child_sum = by_yr_lvl_parent.get(`${yr}|${lvl + 1}|${p_name}`) || 0.0;
          if (child_sum > 0) {
            let rel_diff = Math.abs(child_sum - Number(p_pop))/Number(p_pop);
            reconciliation.push({
              children_sum: Number(child_sum.toFixed(2)),
              parent_level: lvl,
              parent_name: p_rec.name,
              parent_pop: Number(Number(p_pop).toFixed(2)),
              rel_diff: Number(rel_diff.toFixed(5)),
              year: yr
            });
          }
        }
      }

      fs.writeFileSync(enum_path, JSON.stringify({
        reconciliation_checks: reconciliation.slice(0, 500),
        record_count: enum_records.length,
        records: enum_records,
        region: reg,
        schema_version: "4.0_adm123_enumerations",
        updated_at_utc: utc_now
      }, null, 2), "utf8");

      let csv_esc = function (val) {
        let s = (val === undefined || val === null) ? "" : String(val);
        if (s.includes(",") || s.includes("\"") || s.includes("\n")) return `"${s.replace(/"/g, "\"\"")}"`;
        return s;
      };
      let csv_lines = ["region,year,adm_level,entity_uid,name,parent_unit_name,population,reliability,source,method,uncertainty_pct"];
      for (let i = 0; i < enum_records.length; i++) {
        let r = enum_records[i];
        csv_lines.push([
          reg, r.year, r.adm_level, r.entity_uid, r.name, r.parent_unit_name || "",
          r.population !== undefined && r.population !== null ? r.population : "",
          r.population_reliability || "", r.enumeration_source || "", r.enumeration_method || "",
          r.uncertainty_pct !== undefined && r.uncertainty_pct !== null ? r.uncertainty_pct : ""
        ].map(csv_esc).join(","));
      }
      fs.writeFileSync(lit_csv, `${csv_lines.join("\n")}\n`, "utf8");

      //Return statement
      return [att_path, enum_path];
    },

    /**
     * Writes GeoPNG + enriched `subadmin_meta_<year>.json` preserving `ViscountSubadminScaler` compatibility.
     * @alias viscount_adm123_raster_builder.writeEnrichedSubadminMeta
     *
     * @param {Int32Array} arg0_id_grid
     * @param {Array<Object>} arg1_units
     * @param {string} arg2_png_path
     * @param {string} arg3_meta_path
     * @param {string} arg4_region
     * @param {number} arg5_year
     * @param {Array<string>} arg6_sources
     * @param {Object|null} [arg7_enum_lookup]
     * @param {Object|null} [arg8_extra]
     *
     * @returns {Object}
     */
    writeEnrichedSubadminMeta (arg0_id_grid, arg1_units, arg2_png_path, arg3_meta_path, arg4_region, arg5_year, arg6_sources, arg7_enum_lookup, arg8_extra) {
      //Convert from parameters
      let enum_lookup = arg7_enum_lookup || null;
      let extra = arg8_extra || null;
      let id_grid = arg0_id_grid;
      let meta_path = arg3_meta_path;
      let png_path = arg2_png_path;
      let reg = arg4_region;
      let sources = arg6_sources || [];
      let units = arg1_units || [];
      let yr = parseInt(arg5_year, 10);

      //Declare local instance variables
      let enriched_units = units.map((u) => this.enrichUnitMetadata(u, yr, enum_lookup));
      let meta = viscount_subadmin_utils.writeSubadminRasterAndMeta(
        id_grid,
        enriched_units,
        png_path,
        meta_path,
        reg,
        yr,
        sources,
        extra
      );
      let by_id = new Map();
      let extra_keys = [
        "adm_level", "parent_unit_name", "entity_uid", "population_reliability",
        "enumeration_source", "enumeration_year", "enumeration_method", "uncertainty_pct"
      ];

      //Function body
      for (let i = 0; i < enriched_units.length; i++) by_id.set(parseInt(enriched_units[i].id, 10), enriched_units[i]);
      for (let i = 0; i < (meta.units || []).length; i++) {
        let mu = meta.units[i];
        let src_u = by_id.get(parseInt(mu.id, 10));
        if (!src_u) continue;
        for (let k = 0; k < extra_keys.length; k++) {
          let ek = extra_keys[k];
          if (src_u[ek] !== undefined && src_u[ek] !== null) mu[ek] = src_u[ek];
        }
      }
      fs.writeFileSync(meta_path, JSON.stringify(meta, null, 2), "utf8");

      //Return statement
      return meta;
    }
  };

  if (typeof global !== "undefined") global.viscount_adm123_raster_builder = viscount_adm123_raster_builder;
  if (typeof module !== "undefined" && module.exports) module.exports = { viscount_adm123_raster_builder };
  if (require.main === module) {
    let args = process.argv.slice(2);
    let do_qa = args.includes("--render-level-qa");
    let getFlag = function (flag, def_val) {
      let idx = args.indexOf(flag);
      return (idx !== -1 && idx + 1 < args.length) ? args[idx + 1] : def_val;
    };
    if (do_qa) {
      let reg = getFlag("--region", "ALL");
      let lvls = String(getFlag("--levels", "1,2,3")).split(",").map(function (s) { return parseInt(s.trim(), 10); }).filter(Boolean);
      viscount_adm123_raster_builder.renderExistingLevelQaPlots(reg, lvls, args.includes("--all-years"), args.includes("--force"));
    } else {
      console.log("Usage: node viscount_adm123_raster_builder.js --render-level-qa [--region ALL] [--levels 1,2,3] [--all-years] [--force]");
    }
  }
}
