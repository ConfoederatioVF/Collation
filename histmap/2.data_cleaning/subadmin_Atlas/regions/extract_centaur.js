//Import modules
let fs = require("node:fs");
let path = require("node:path");
let lib = require("./region_extractor_lib.js");
let { buildAdm1Entities } = require("./centaur/adm1.js");
let { buildCanadaCdEntities, buildCanadaCsdEntities, buildPre1851CanadaAdm2 } = require("./centaur/canada_adm23.js");
let { loadOhmRelations, META_PATH, RAW_CC, RAW_SH } = require("./centaur/helpers.js");
let { buildOhmUsTownsEntities, buildUsCountyEntities, buildUsCousubEntities, loadCbCounties } = require("./centaur/us_adm23.js");

//Initialise functions
{
  let _extractAllImpl = async function (arg0_adm1_only) {
    //Convert from parameters
    let adm1_only = Boolean(arg0_adm1_only);

    //Declare local instance variables
    let t0 = Date.now();
    let meta = lib.sc.loadJson5(META_PATH);
    let tables = lib.loadRegionTables("centaur");
    let defacto_idx = await lib.DefactoIndex.load();
    console.log(`[extract_centaur] Loaded DefactoIndex in ${((Date.now() - t0)/1000).toFixed(2)}s`);

    let t1 = Date.now();
    let [rels, polyRel] = loadOhmRelations();
    console.log(`[extract_centaur] Loaded ${Object.keys(rels).length} OHM relations in ${((Date.now() - t1)/1000).toFixed(2)}s`);

    let ahcb_feats = await lib.loadZipShapefileFeatures(path.join(RAW_CC, "US_AtlasHCB_Counties_Gen05.zip"), /\.shp$/i, "latin1");
    let ahcb_recs = ahcb_feats.map(function (it) { return it[0]; });
    let ahcb_shapes = ahcb_feats.map(function (it) { return it[1]; });
    let cb20 = await loadCbCounties(path.join(RAW_SH, "cb_2020_us_county_500k.zip"));
    let cb24 = await loadCbCounties(path.join(RAW_SH, "cb_2024_us_county_500k.zip"));
    console.log(`[extract_centaur] Loaded AHCB (${ahcb_recs.length}), CB20 (${cb20.length}), CB24 (${cb24.length})`);

    let t_stage = Date.now();
    let adm1_raw = await buildAdm1Entities(meta, tables, rels, polyRel, cb24, ahcb_recs, ahcb_shapes);
    console.log(`[extract_centaur] Built adm1=${adm1_raw.length} in ${((Date.now() - t_stage)/1000).toFixed(1)}s`);

    let all_raw = [];
    if (adm1_only) {
      all_raw = adm1_raw;
    } else {
      t_stage = Date.now();
      let us_cnty_raw = await buildUsCountyEntities(meta, tables, ahcb_recs, ahcb_shapes, cb20, cb24);
      console.log(`[extract_centaur] Built us_cnty=${us_cnty_raw.length} in ${((Date.now() - t_stage)/1000).toFixed(1)}s`);

      t_stage = Date.now();
      let ca_cd_part = await buildCanadaCdEntities(meta, tables);
      let ca_pre51_part = await buildPre1851CanadaAdm2(meta, tables, polyRel);
      let ca_cd_raw = ca_cd_part.concat(ca_pre51_part);
      console.log(`[extract_centaur] Built ca_cd+pre51=${ca_cd_raw.length} in ${((Date.now() - t_stage)/1000).toFixed(1)}s`);

      t_stage = Date.now();
      let ca_csd_raw = await buildCanadaCsdEntities(meta, tables);
      console.log(`[extract_centaur] Built ca_csd=${ca_csd_raw.length} in ${((Date.now() - t_stage)/1000).toFixed(1)}s`);

      t_stage = Date.now();
      let us_cousub_raw = await buildUsCousubEntities(meta, tables);
      console.log(`[extract_centaur] Built us_cousub=${us_cousub_raw.length} in ${((Date.now() - t_stage)/1000).toFixed(1)}s`);

      t_stage = Date.now();
      let ohm_towns_raw = await buildOhmUsTownsEntities(meta, rels, polyRel);
      console.log(`[extract_centaur] Built ohm_towns=${ohm_towns_raw.length} in ${((Date.now() - t_stage)/1000).toFixed(1)}s`);

      all_raw = [].concat(adm1_raw, us_cnty_raw, ca_cd_raw, ca_csd_raw, us_cousub_raw, ohm_towns_raw);
    }
    console.log(`[extract_centaur] Raw entities total=${all_raw.length}`);

    let base_excl = [3709, 4934, 7258, 5571, 6355, 6492];
    let col_polity_map = meta.colonial_us_polity_map || {};
    let ts_1776_07_04 = lib.ts(1776, 7, 4);

    fs.mkdirSync(lib.sc.SHARDS_DIR, { recursive: true });
    fs.mkdirSync(lib.sc.REPORTS_DIR, { recursive: true });
    let shard_path = path.join(lib.sc.SHARDS_DIR, "CENTAUR.jsonl");
    let excl_path = path.join(lib.sc.REPORTS_DIR, "CENTAUR_excluded.json");

    let t2 = Date.now();
    let rec_count = 0;
    let excluded = [];
    let fh_shard = fs.openSync(shard_path, "w");

    try {
      for (let i = 0; i < all_raw.length; i++) {
        let ent = all_raw[i];
        all_raw[i] = null;
        if ((i < 1000 && (i + 1)%100 === 0) || (i + 1)%500 === 0) {
          console.log(`  [extract_centaur] Joined ${i + 1}/${all_raw.length} entities (${((Date.now() - t2)/1000).toFixed(1)}s)...`);
        }

        let uid = ent.entity_uid;
        let adm_lvl = parseInt(ent.adm_level, 10);
        let is_isl = Boolean(ent.is_island);
        let allow_rem = Boolean(ent.allow_remote);
        let ivs = ent.intervals;

        let excl_for_ent = new Set(base_excl);
        let addExcl = function (arg0_ids) {
          for (let x = 0; x < arg0_ids.length; x++) excl_for_ent.add(arg0_ids[x]);
        };

        if (uid === "CENTAUR_COL_NUEVO_MEXICO") {
          addExcl([5486, 6237]);
        } else if (["CENTAUR_COL_MOQUI_GILA", "CENTAUR_COL_ARIZPE_SONORA", "CENTAUR_COL_ALTA_CALIFORNIA", "CENTAUR_COL_NUEVA_VIZCAYA_US", "CENTAUR_COL_SPANISH_TEXAS", "CENTAUR_COL_COAHUILA_Y_TEJAS"].includes(uid)) {
          addExcl([5486, 5518, 5547, 6080]);
        } else if (uid.startsWith("CENTAUR_COL_PLAINS_") || uid.startsWith("CENTAUR_COL_MISSOURI_")) {
          addExcl([4191, 4684, 5536, 6080, 6116, 6127, 6136, 6227, 6237]);
        } else if (uid.startsWith("CENTAUR_CA_ATHABASCA_")) {
          addExcl([4066, 5421, 6080]);
        } else if (["CENTAUR_COL_OREGON_N", "CENTAUR_COL_OREGON_S", "CENTAUR_COL_BC_NORTH", "CENTAUR_COL_BC_SOUTH"].includes(uid)) {
          addExcl([4191, 5421]);
        } else if (uid.startsWith("CENTAUR_IT_")) {
          addExcl([5573, 6501, 6509, 6510, 6511, 6512, 6513, 6514, 6522, 6523, 6524, 6525, 6527, 6528]);
        } else if (uid.startsWith("CENTAUR_US_ADM1_")) {
          addExcl([4684, 4066, 4590, 5384, 5421, 5573]);
        } else if (uid.startsWith("CENTAUR_US_L")) {
          addExcl([4066, 4590, 5384, 5421, 5573]);
        } else if (uid.startsWith("CENTAUR_NF_")) {
          addExcl([4066, 4615, 5421]);
        } else if (uid.startsWith("CENTAUR_CA_") || uid.startsWith("CENTAUR_NL_")) {
          addExcl([4066, 5421]);
        } else if (uid.startsWith("CENTAUR_IROQUOIS_")) {
          addExcl([4427, 4615, 4684, 4969, 5030, 5486]);
        } else if (uid.startsWith("CENTAUR_POWHATAN_")) {
          addExcl([4615, 4703, 4808]);
        } else if (uid.startsWith("CENTAUR_COL_RAC_")) {
          addExcl([4684, 5230, 5547, 6668]);
        } else if (uid.startsWith("CENTAUR_COL_NWT_")) {
          addExcl([4066, 4684, 5486]);
        } else if (uid === "CENTAUR_COL_NY_UPPER" || uid === "CENTAUR_COL_NY_WEST") {
          addExcl([4066, 4427, 4684, 4790, 5030, 5068]);
        } else if (uid === "CENTAUR_COL_NH_COOS" || uid === "CENTAUR_COL_NH_COAST") {
          addExcl([4427, 4684, 4969, 5068]);
        } else if (uid === "CENTAUR_COL_MAINE_COL") {
          addExcl([4427, 4684, 4790]);
        } else if (uid === "CENTAUR_COL_CAROLINA_N" || uid === "CENTAUR_COL_CAROLINA_S") {
          addExcl([4191, 4427, 4703]);
        } else if (uid === "CENTAUR_NL_AVALON") {
          excl_for_ent.add(4427);
        }

        let resolved_ivs = [];
        for (let x = 0; x < ivs.length; x++) {
          let iv = ivs[x];
          if (iv.state_id_override !== undefined && iv.state_id_override !== null) {
            resolved_ivs.push(iv);
            continue;
          }
          let g_norm = iv.geom;
          if (!g_norm) continue;
          let ts_a = Math.trunc(iv.t_start);
          let ts_b = Math.trunc(iv.t_end);
          let st_terr = iv.st_terr || "";

          if ((uid.startsWith("CENTAUR_US_L") || uid.startsWith("CENTAUR_US_ADM1_")) && col_polity_map[st_terr] && ts_a < ts_1776_07_04) {
            let allowed_col = new Set(col_polity_map[st_terr]);
            let primary_col_sid = col_polity_map[st_terr][0];
            let trans = await defacto_idx.expandSovereigntyTransitions(g_norm, ts_a, ts_b, is_isl, allow_rem, excl_for_ent);
            if (!trans || trans.length === 0) {
              resolved_ivs.push(Object.assign({}, iv, { geom: g_norm, state_id_override: primary_col_sid }));
              continue;
            }
            for (let y = 0; y < trans.length; y++) {
              let [t_sub, match] = trans[y];
              let t_next = (y + 1 < trans.length) ? Math.trunc(trans[y + 1][0]) : ts_b;
              let sid = parseInt(match.state_id, 10);
              if (!allowed_col.has(sid)) {
                let near = defacto_idx.queryActiveCandidates(g_norm, t_sub, 1.50);
                let cand_sids = near.map(function (pair) { return parseInt(pair[0].state_id, 10); }).filter(function (cs) { return allowed_col.has(cs); });
                sid = cand_sids.length > 0 ? cand_sids[0] : primary_col_sid;
              }
              resolved_ivs.push(Object.assign({}, iv, { geom: g_norm, t_start: t_sub, t_end: t_next, state_id_override: sid }));
            }
            continue;
          }

          let iv_excl = new Set(excl_for_ent);
          if (uid.startsWith("CENTAUR_US_L2_") || (uid.startsWith("CENTAUR_US_L1_") && ts_a >= ts_1776_07_04)) {
            iv_excl.add(4684);
          }

          let trans = await defacto_idx.expandSovereigntyTransitions(g_norm, ts_a, ts_b, is_isl, allow_rem, iv_excl);
          for (let y = 0; y < trans.length; y++) {
            let [t_sub, match] = trans[y];
            let t_next = (y + 1 < trans.length) ? Math.trunc(trans[y + 1][0]) : ts_b;
            let sid = parseInt(match.state_id, 10);
            if (adm_lvl === 1 && !iv.allow_large_constituent) {
              let [is_dup, dup_sid] = await defacto_idx.checkSovereignDuplicate(g_norm, t_sub, 0.90);
              if (is_dup && dup_sid === sid) continue;
            }
            resolved_ivs.push(Object.assign({}, iv, { geom: g_norm, t_start: t_sub, t_end: t_next, state_id_override: sid }));
          }
        }

        let simp_arg = (adm_lvl === 3) ? 0.0 : 0.002;
        let small_arg = (adm_lvl === 3) ? 0.0 : 0.0005;
        let [tl, excl_reason] = await lib.sc.resolveTimelineWithDefacto(resolved_ivs, defacto_idx, is_isl, allow_rem, false, simp_arg, small_arg);
        if (!tl || tl.length === 0) {
          excluded.push({ entity_uid: ent.entity_uid, reason: excl_reason });
          continue;
        }

        let last_gj_s = null;
        for (let x = 0; x < tl.length; x++) {
          let ev_tl = tl[x];
          let g_cur_tl = ev_tl.geom;
          if (!g_cur_tl) {
            last_gj_s = null;
          } else if (g_cur_tl !== "SAME") {
            let cur_gj_s = JSON.stringify(g_cur_tl);
            if (cur_gj_s === last_gj_s) ev_tl.geom = "SAME";
            else last_gj_s = cur_gj_s;
          }
        }

        let rec = {
          entity_uid: ent.entity_uid,
          region: "CENTAUR",
          adm_level: adm_lvl,
          is_island: is_isl,
          allow_remote_polity: allow_rem,
          timeline: tl
        };
        if (ent.cross_region_key) rec.cross_region_key = ent.cross_region_key;
        fs.writeSync(fh_shard, `${JSON.stringify(rec)}\n`, null, "utf8");
        rec_count++;
      }
    } finally {
      fs.closeSync(fh_shard);
    }

    fs.writeFileSync(excl_path, JSON.stringify({ region: "CENTAUR", excluded_count: excluded.length, excluded: excluded }, null, 2), "utf8");
    console.log(`[extract_centaur] Wrote ${rec_count} entities (${excluded.length} excluded) -> ${shard_path} in ${((Date.now() - t0)/1000).toFixed(1)}s`);
  };

  /**
   * Executes the full CENTAUR vector subadministrative extraction and writes `shards/CENTAUR.jsonl`.
   * @alias centaur.extractCentaur
   *
   * @param {boolean} [arg0_adm1_only=false]
   *
   * @returns {Promise<void>}
   */
  let extractCentaur = async function (arg0_adm1_only) {
    let guard = new lib.ResourceGuard("extract_centaur");
    guard.enter();
    try {
      await _extractAllImpl(arg0_adm1_only);
    } finally {
      guard.exit();
    }
  };

  module.exports = {
    buildAdm1Entities: buildAdm1Entities,
    buildCanadaCdEntities: buildCanadaCdEntities,
    buildCanadaCsdEntities: buildCanadaCsdEntities,
    buildOhmUsTownsEntities: buildOhmUsTownsEntities,
    buildPre1851CanadaAdm2: buildPre1851CanadaAdm2,
    buildUsCountyEntities: buildUsCountyEntities,
    buildUsCousubEntities: buildUsCousubEntities,
    extractCentaur: extractCentaur,
    loadCbCounties: loadCbCounties
  };

  if (require.main === module) {
    extractCentaur().catch(function (err) {
      console.error(err);
      process.exit(1);
    });
  }
}
