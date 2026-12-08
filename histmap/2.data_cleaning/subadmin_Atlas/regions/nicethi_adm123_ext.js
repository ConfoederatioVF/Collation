//Import modules
let fs = require("node:fs");
let path = require("node:path");
let lib = require(path.join(__dirname, "region_extractor_lib.js"));
let eh = require(path.join(__dirname, "nicethi", "ext_helpers.js"));
let p1 = require(path.join(__dirname, "nicethi", "ext_precolonial_and_l1.js"));
let p2 = require(path.join(__dirname, "nicethi", "ext_adm23_and_fix.js"));

//Initialise constants
let DefactoIndex = lib.DefactoIndex;
let sc = lib.sc;

//Initialise functions
{
  let nicethi_adm123_ext = {
    ADM3_SPECS: eh.NICETHI_TABLES.ADM3_SPECS || [],
    BEN_QUESTION_FIXES: eh.BEN_QUESTION_FIXES,
    CAMEL_KEEP: eh.CAMEL_KEEP,
    POST1950_ADM2_START: eh.NICETHI_TABLES.POST1950_ADM2_START || {},
    WATERBODY_ADM_RE: eh.WATERBODY_ADM_RE,

    /**
     * Ingests all missing pre-colonial plate units, 5 new traced plates, and sovereign L1 gap polities.
     * @alias nicethi_adm123_ext.A_add_missing_precolonial_and_new_plates
     *
     * @param {Object} arg0_store
     * @param {Object} arg1_meta
     * @param {Object} arg2_defacto
     * @param {Object} arg3_h
     *
     * @returns {Promise<number>}
     */
    async A_add_missing_precolonial_and_new_plates (arg0_store, arg1_meta, arg2_defacto, arg3_h) {
      //Return statement
      return p1.A_add_missing_precolonial_and_new_plates(arg0_store, arg1_meta, arg2_defacto, arg3_h);
    },

    /**
     * Fills all 1890-2011 colonial & early independence L1 gaps using OHM + attested colonial provinces.
     * @alias nicethi_adm123_ext.B_fill_colonial_and_early_indep_l1
     *
     * @param {Object} arg0_store
     * @param {Object} arg1_meta
     * @param {Object} arg2_adm1
     * @param {Object} arg3_defacto
     * @param {Object} arg4_h
     *
     * @returns {Promise<Array>}
     */
    async B_fill_colonial_and_early_indep_l1 (arg0_store, arg1_meta, arg2_adm1, arg3_defacto, arg4_h) {
      //Return statement
      return p1.B_fill_colonial_and_early_indep_l1(arg0_store, arg1_meta, arg2_adm1, arg3_defacto, arg4_h);
    },

    /**
     * Backfills post-1960 ADM2 timelines and genuine pre-colonial traced level-2 provinces.
     * @alias nicethi_adm123_ext.C_backfill_adm2_colonial_and_indep
     *
     * @param {Object} arg0_store
     * @param {Object} arg1_meta
     * @param {Object} arg2_adm1
     * @param {Object} arg3_defacto
     * @param {Object} arg4_adm2_by_iso
     * @param {Object} arg5_h
     *
     * @returns {Promise<number>}
     */
    async C_backfill_adm2_colonial_and_indep (arg0_store, arg1_meta, arg2_adm1, arg3_defacto, arg4_adm2_by_iso, arg5_h) {
      //Return statement
      return p2.C_backfill_adm2_colonial_and_indep(arg0_store, arg1_meta, arg2_adm1, arg3_defacto, arg4_adm2_by_iso, arg5_h);
    },

    /**
     * Emits all 28 clean downloaded post-independence ADM3 datasets (`geoboundaries` + `gadm41`).
     * @alias nicethi_adm123_ext.D_emit_modern_adm3
     *
     * @param {Object} arg0_store
     * @param {Object} arg1_meta
     * @param {Object} arg2_defacto
     * @param {Object} arg3_h
     *
     * @returns {Promise<number>}
     */
    async D_emit_modern_adm3 (arg0_store, arg1_meta, arg2_defacto, arg3_h) {
      //Return statement
      return p2.D_emit_modern_adm3(arg0_store, arg1_meta, arg2_defacto, arg3_h);
    },

    /**
     * Entry point invoked by `extract_nicethi.js` before saving `NICETHI.jsonl`.
     * @alias nicethi_adm123_ext.extend_nicethi_entities
     *
     * @param {Object} arg0_store
     * @param {Object} arg1_meta
     * @param {Object} arg2_adm1_polys
     * @param {Object} arg3_defacto
     * @param {Object} arg4_ni_union
     * @param {Object} arg5_helpers
     *
     * @returns {Promise<void>}
     */
    async extend_nicethi_entities (arg0_store, arg1_meta, arg2_adm1_polys, arg3_defacto, arg4_ni_union, arg5_helpers) {
      eh.clearCaches();
      arg5_helpers.ni_union = arg4_ni_union;

      let n_pl = await this.A_add_missing_precolonial_and_new_plates(arg0_store, arg1_meta, arg3_defacto, arg5_helpers);
      console.log(`[nicethi_adm123_ext] Step A (precolonial & 5 new plates): +${n_pl} intervals`);

      let [n_col1, adm2_by_iso] = await this.B_fill_colonial_and_early_indep_l1(arg0_store, arg1_meta, arg2_adm1_polys, arg3_defacto, arg5_helpers);
      console.log(`[nicethi_adm123_ext] Step B (OHM & colonial/early-indep L1): +${n_col1} intervals`);

      let n_l2 = await this.C_backfill_adm2_colonial_and_indep(arg0_store, arg1_meta, arg2_adm1_polys, arg3_defacto, adm2_by_iso, arg5_helpers);
      console.log(`[nicethi_adm123_ext] Step C (colonial & post-1950 ADM2 backfill): +${n_l2} intervals`);

      let n_l3 = await this.D_emit_modern_adm3(arg0_store, arg1_meta, arg3_defacto, arg5_helpers);
      console.log(`[nicethi_adm123_ext] Step D (28 modern ADM3 datasets): +${n_l3} intervals`);
    },

    /**
     * Closes uncovered same-sovereign frame gaps and breaks residual pre-1920 straight frame edges strictly inward.
     * @alias nicethi_adm123_ext.fix_nicethi_historical_cutoffs
     *
     * @param {Array<Object>} arg0_records
     * @param {Object} arg1_defacto_idx
     *
     * @returns {Promise<void>}
     */
    async fix_nicethi_historical_cutoffs (arg0_records, arg1_defacto_idx) {
      await p2.fix_nicethi_historical_cutoffs(arg0_records, arg1_defacto_idx);
    }
  };

  if (typeof global !== "undefined") global.nicethi_adm123_ext = nicethi_adm123_ext;
  if (typeof module !== "undefined" && module.exports) module.exports = nicethi_adm123_ext;
  if (require.main === module) {
    (async function () {
      if (process.argv.includes("--patch-shard")) {
        let shard_p = path.join(sc.SHARDS_DIR, "NICETHI.jsonl");
        let excl_p = path.join(sc.REPORTS_DIR, "NICETHI_excluded.json");
        let recs = fs.readFileSync(shard_p, "utf8").split(/\r?\n/).filter(function (ln) { return ln.trim().length > 0; }).map(function (ln) { return JSON.parse(ln); });
        let excl_d = fs.existsSync(excl_p) ? JSON.parse(fs.readFileSync(excl_p, "utf8")) : { excluded: [] };
        let di = await DefactoIndex.load();
        await nicethi_adm123_ext.fix_nicethi_historical_cutoffs(recs, di);
        let out_p = sc.writeShardJsonl("NICETHI", recs, excl_d.excluded || []);
        console.log(`[nicethi_adm123_ext] Patched shard -> ${out_p} (${recs.length} entities)`);
      }
    })().catch(function (err) {
      console.error(err);
      process.exit(1);
    });
  }
}
