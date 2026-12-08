//Import modules
let fs = require("node:fs");
let JSON5 = require("json5");
let path = require("node:path");
let { DefactoIndex } = require(path.resolve(__dirname, "../../../../2.data_cleaning/subadmin_Atlas/A_build_defacto_index.js"));
let { uf_time } = require(path.resolve(__dirname, "../../../../2.data_cleaning/subadmin_Atlas/uf_time.js"));
let { buildYearOutputs, renderRegionalSubadminSuite, shouldRenderLevelQaYear } = require(path.join(__dirname, "viscount_adm123_raster_builder.js"));
let { viscount_subadmin_io } = require(path.join(__dirname, "viscount_subadmin_io.js"));

//Initialise constants
let SVEA_ROOT = path.resolve(__dirname, "../../../../..");
let POP_REG_DIR = path.join(SVEA_ROOT, "histmap/1.data_raw/population_regional");
let SHARDS_DIR = path.join(SVEA_ROOT, "histmap/2.data_cleaning/subadmin_Atlas/shards");

//Initialise functions
{
  let extractActiveFeaturesAtYear = function (arg0_records, arg1_year) {
    let ty = uf_time.dateToTs(parseInt(arg1_year, 10), 7, 1);
    let by_level = { 1: [], 2: [], 3: [] };
    for (let i = 0; i < arg0_records.length; i++) {
      let rec = arg0_records[i];
      let tl = rec.timeline || [];
      let cur = null;
      let cur_gj = null;
      for (let ei = 0; ei < tl.length; ei++) {
        let ev = tl[ei];
        if (Math.trunc(ev.ts) > ty) break;
        if (!ev.geom) cur = null;
        else {
          cur = ev;
          if (ev.geom !== "SAME") cur_gj = ev.geom;
        }
      }
      if (!cur || !cur_gj) continue;
      let lvl = parseInt(cur.adm_level !== undefined ? cur.adm_level : (rec.adm_level || 1), 10);
      if (lvl < 1 || lvl > 3) continue;
      by_level[lvl].push({
        adm_level: lvl,
        endonym: String(cur.endonym || cur.name || ""),
        entity_uid: rec.entity_uid,
        geom: cur_gj,
        historically_invariant_border: Boolean(rec.historically_invariant_border),
        is_city_state: Boolean(rec.is_city_state),
        is_island: Boolean(rec.is_island),
        is_survey_border: Boolean(rec.is_survey_border),
        name: String(cur.name || rec.entity_uid),
        source: String(cur.source || "attested_hgis"),
        state_id: parseInt(cur.state_id, 10)
      });
    }
    //Return statement
    return by_level;
  };

  let viscount_subadmin_raster_engine = {
    extractActiveFeaturesAtYear: extractActiveFeaturesAtYear,
    shouldRenderLevelQaYear: shouldRenderLevelQaYear,

    /**
     * Loads `shards/<REGION>.jsonl` records cleanly.
     * @alias viscount_subadmin_raster_engine.loadRegionShard
     */
    loadRegionShard (arg0_region) {
      let reg = String(arg0_region).toUpperCase();
      let sp = path.join(SHARDS_DIR, `${reg}.jsonl`);
      if (!fs.existsSync(sp)) throw new Error(`Missing shard: ${sp}`);
      let recs = [];
      let lines = fs.readFileSync(sp, "utf8").split(/\r?\n/);
      for (let i = 0; i < lines.length; i++) {
        let s = lines[i].trim();
        if (s) recs.push(JSON.parse(s));
      }
      //Return statement
      return recs;
    },

    /**
     * Runs ADM1/2/3 raster & enumeration suite for a macroregion from shard + enumeration table.
     * @alias viscount_subadmin_raster_engine.buildRegionSubadminSuite
     */
    async buildRegionSubadminSuite (arg0_region, arg1_options) {
      let opts = arg1_options || {};
      let reg = String(arg0_region).toUpperCase();
      let reg_dir = path.join(POP_REG_DIR, reg);
      let sub_dir = path.join(reg_dir, "_shared/subadmin");
      let meta_p = path.join(SVEA_ROOT, "histmap/2.data_cleaning/subadmin_Atlas/config/regions", `${reg.toLowerCase()}_metadata.json5`);
      let meta_cfg = fs.existsSync(meta_p) ? JSON5.parse(fs.readFileSync(meta_p, "utf8")) : {};

      let records = this.loadRegionShard(reg);
      let years = opts.years || viscount_subadmin_io.getCanonicalHydeYears();
      let enum_p = path.join(sub_dir, "enumerations", "subadmin_adm_enumerations.json");
      let legacy_enum_p = path.join(sub_dir, "subadmin_adm_enumerations.json");
      let enum_data = fs.existsSync(enum_p) ? JSON.parse(fs.readFileSync(enum_p, "utf8")) :
        (fs.existsSync(legacy_enum_p) ? JSON.parse(fs.readFileSync(legacy_enum_p, "utf8")) : { records: [] });

      let enum_by_key = new Map();
      let rows = enum_data.records || [];
      for (let i = 0; i < rows.length; i++) {
        let r = rows[i];
        if (r.population !== undefined && r.population !== null) {
          enum_by_key.set(`${r.year}|${r.adm_level}|${r.entity_uid}`, r);
        }
      }

      let defacto_idx = await DefactoIndex.load();
      let land_mask = await viscount_subadmin_io.loadDomainLandMask(SVEA_ROOT);
      let dom_mask = viscount_subadmin_io.loadProjectMacroDomainMask(SVEA_ROOT, reg);
      let domain_land = new Uint8Array(land_mask.length);
      for (let i = 0; i < land_mask.length; i++) {
        if (land_mask[i] && (!dom_mask || dom_mask[i])) domain_land[i] = 1;
      }

      let year_specs = [];
      let skipped_rows = [];
      for (let yi = 0; yi < years.length; yi++) {
        let yr = parseInt(years[yi], 10);
        let by_lvl = extractActiveFeaturesAtYear(records, yr);
        let all_feats = [].concat(by_lvl[1], by_lvl[2], by_lvl[3]);
        if (all_feats.length === 0) {
          skipped_rows.push({ reason: "No active shard divisions at year", year: yr });
          continue;
        }
        for (let fi = 0; fi < all_feats.length; fi++) {
          let f = all_feats[fi];
          let erow = enum_by_key.get(`${yr}|${f.adm_level}|${f.entity_uid}`);
          if (erow) {
            f.population = erow.population;
            f.population_reliability = erow.population_reliability || "attested_census";
            f.enumeration_source = erow.enumeration_source || f.source;
          }
        }
        year_specs.push({
          features_by_level: by_lvl,
          land_mask: domain_land,
          year: yr
        });
      }

      let out = await renderRegionalSubadminSuite(
        reg, sub_dir, year_specs, skipped_rows, defacto_idx, meta_cfg.survey_lines || []
      );
      //Return statement
      return Object.assign({ region: reg, years_processed: year_specs.length }, out);
    },

    buildYearOutputs: buildYearOutputs
  };

  if (typeof global !== "undefined") global.viscount_subadmin_raster_engine = viscount_subadmin_raster_engine;
  if (typeof module !== "undefined" && module.exports) module.exports = viscount_subadmin_raster_engine;
  if (require.main === module) {
    let reg = process.argv[2] || "AUSTRAL";
    viscount_subadmin_raster_engine.buildRegionSubadminSuite(reg).then(function (res) {
      console.log(JSON.stringify(res, null, 2));
    }).catch(function (err) {
      console.error(err);
      process.exit(1);
    });
  }
}
