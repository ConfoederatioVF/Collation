//Import modules
let { buildAdm2Entities } = require("./castle/adm2.js");
let { buildAdm3Entities } = require("./castle/adm3.js");
let { FastCastleDefactoIndex } = require("./castle/fast_defacto_index.js");
let {
  computeKoreaRegimeMasks,
  loadJpKanjiRomaji,
  loadSources,
  META_PATH
} = require("./castle/helpers.js");
let { buildJapanEntities } = require("./castle/japan.js");
let { buildKoreaEntities } = require("./castle/korea.js");
let lib = require("./region_extractor_lib.js");

//Initialise functions
{
  /**
   * Extracts all CASTLE subadministrative entities, joins against DefactoIndex, and writes `shards/CASTLE.jsonl`.
   * @alias extract_castle.extractCastle
   *
   * @returns {Promise<Object>}
   */
  let extractCastle = async function () {
    //Declare local instance variables
    let guard = new lib.ResourceGuard("extract_castle").enter();
    let t0 = Date.now();

    try {
      console.log("[extract_castle] Loading metadata and HGIS vector sources...");
      let meta = lib.sc.loadJson5(META_PATH);
      let tables = lib.loadRegionTables("castle");
      let data = await loadSources();
      let base_idx = await lib.DefactoIndex.load();
      let defacto_idx = await FastCastleDefactoIndex.create(base_idx);
      console.log(`[extract_castle] Indexed ${defacto_idx.geoms.length} CASTLE-region defacto polygons (${((Date.now() - t0)/1000.0).toFixed(1)}s)`);

      let kr_entities = await buildKoreaEntities(data, meta);
      let jp_entities = await buildJapanEntities(data, meta, tables, defacto_idx);
      let kr_masks = await computeKoreaRegimeMasks(kr_entities);
      let { by_jis, mapping } = loadJpKanjiRomaji(meta);
      let adm2_entities = await buildAdm2Entities(data, meta, kr_entities, kr_masks, mapping);
      let adm3_entities = await buildAdm3Entities(data, meta, tables, kr_masks, mapping, by_jis);
      let raw_entities = kr_entities.concat(jp_entities, adm2_entities, adm3_entities);
      console.log(
        `[extract_castle] Built ${raw_entities.length} raw entity timelines `
        + `(L1/hist=${kr_entities.length + jp_entities.length}, adm2=${adm2_entities.length}, adm3=${adm3_entities.length}) `
        + `(${((Date.now() - t0)/1000.0).toFixed(1)}s)`
      );

      let shard_records = [];
      let excluded = [];
      let total_raw = raw_entities.length;

      for (let idx = 0; idx < total_raw; idx++) {
        let ent = raw_entities[idx];
        let t_ent0 = Date.now();
        let uid = ent.entity_uid;
        if (uid.startsWith("CASTLE::JP_")) {
          defacto_idx.setEntityFilter([1626, 3656, 3657, 3672, 4022, 4177, 4705, 5490, 7300, 7376]);
        } else if (uid.startsWith("CASTLE::KR_CMD_") || uid.endsWith("_COMMANDERY")) {
          defacto_idx.setEntityFilter([1429, 1561, 1614, 1623, 1635]);
        } else if (uid.startsWith("CASTLE::KR_13DO_") || uid === "CASTLE::KR_ADM2_KEIJO" || uid.startsWith("CASTLE::KR_L3_KEIJO_")) {
          defacto_idx.setEntityFilter([1626, 6836, 6907]);
        } else if (uid.startsWith("CASTLE::ROK_")) {
          defacto_idx.setEntityFilter([5490, 7354]);
        } else if (uid.startsWith("CASTLE::DPRK_")) {
          defacto_idx.setEntityFilter([7168, 7333, 7355]);
        } else if (uid.startsWith("CASTLE::KR_L2_ROK_") || uid.startsWith("CASTLE::KR_L3_ROK_")) {
          defacto_idx.setEntityFilter([5490, 7354]);
        } else if (uid.startsWith("CASTLE::KR_L2_PRK_")) {
          defacto_idx.setEntityFilter([7168, 7333, 7355]);
        } else {
          defacto_idx.setEntityFilter();
        }

        let [tl, excl_reason] = await lib.sc.resolveTimelineWithDefacto(
          ent.intervals,
          defacto_idx,
          Boolean(ent.is_island),
          Boolean(ent.allow_remote),
          true
        );
        let dt_ent = (Date.now() - t_ent0)/1000.0;
        if (dt_ent > 1.0 || idx%200 === 0 || idx === total_raw - 1) {
          console.log(`[extract_castle] ${idx + 1}/${total_raw} ${ent.entity_uid} (${dt_ent.toFixed(2)}s, tl_len=${tl.length}, excl=${excl_reason})`);
        }
        if (!tl || tl.length === 0) {
          excluded.push({ entity_uid: ent.entity_uid, reason: excl_reason });
          continue;
        }
        let first_act = tl.find(function (e) { return e.geom !== null && e.geom !== undefined; });
        shard_records.push({
          adm_level: parseInt(first_act.adm_level, 10),
          allow_remote_polity: Boolean(ent.allow_remote),
          cross_region_key: ent.cross_region_key !== undefined ? ent.cross_region_key : null,
          entity_uid: ent.entity_uid,
          is_island: Boolean(ent.is_island),
          region: "CASTLE",
          timeline: tl
        });
      }

      let shard_path = lib.sc.writeShardJsonl("CASTLE", shard_records, excluded);
      console.log(`[extract_castle] Wrote ${shard_records.length} entities (excluded=${excluded.length}) to ${shard_path} in ${((Date.now() - t0)/1000.0).toFixed(1)}s`);
      //Return statement
      return { excluded: excluded, records: shard_records, shard_path: shard_path };
    } finally {
      guard.exit();
    }
  };

  module.exports = {
    buildAdm2Entities: buildAdm2Entities,
    buildAdm3Entities: buildAdm3Entities,
    buildJapanEntities: buildJapanEntities,
    buildKoreaEntities: buildKoreaEntities,
    extractCastle: extractCastle,
    FastCastleDefactoIndex: FastCastleDefactoIndex
  };

  if (require.main === module) {
    extractCastle().catch(function (arg0_err) {
      console.error(arg0_err);
      process.exit(1);
    });
  }
}
