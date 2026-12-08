//Import modules
let fs = require("node:fs");
let path = require("node:path");
let lib = require(path.join(__dirname, "region_extractor_lib.js"));
let ihl = require(path.join(__dirname, "indus_historical_layers.js"));
let ia1 = require(path.join(__dirname, "indus", "indus_adm1.js"));
let ia2r = require(path.join(__dirname, "indus", "indus_adm2_raj.js"));
let ia23p = require(path.join(__dirname, "indus", "indus_adm23_princely.js"));
let iu = require(path.join(__dirname, "indus", "indus_utils.js"));

//Initialise constants
let GeosFramework = lib.GeosFramework;
let ResourceGuard = lib.ResourceGuard;
let sc = lib.sc;

//Initialise functions
{
  /**
   * Core bounded extraction routine for INDUS.
   * @alias extract_indus.runExtract
   *
   * @returns {Promise<string>} Path to written INDUS shard JSONL
   */
  let runExtract = async function () {
    //Declare local instance variables
    await GeosFramework.initGeos();
    let meta = sc.loadJson5(iu.META_PATH);
    let defacto_idx = await lib.DefactoIndex.load();
    let atlas_sa_cache = iu.loadAtlasSaCacheJson();
    let geoms = iu.loadModernGeomsJson();
    let ohm_gj = JSON.parse(fs.readFileSync(path.join(iu.INDUS_RAW, "ohm_cache", "ohm_indus_polygons.geojson"), "utf8"));
    let mdv_gj = JSON.parse(fs.readFileSync(path.join(iu.INDUS_RAW, "raw_sources", "gb_MDV_ADM1.geojson"), "utf8"));
    let ohm_by_id = {};
    let entities_raw = {};
    let raw_dir = path.join(iu.INDUS_RAW, "raw_sources");

    //Function body
    for (let i = 0; i < (ohm_gj.features || []).length; i++) {
      let f = ohm_gj.features[i];
      let oid = parseInt((f.properties || {}).ohm_id, 10);
      if (Number.isFinite(oid)) ohm_by_id[oid] = f;
    }

    let addEntity = function (arg0_uid, arg1_adm, arg2_intervals, arg3_island, arg4_remote, arg5_crk) {
      entities_raw[arg0_uid] = {
        adm_level: parseInt(arg1_adm, 10),
        allow_remote: Boolean(arg4_remote),
        cross_region_key: arg5_crk || null,
        intervals: Array.from(arg2_intervals || []),
        is_island: Boolean(arg3_island)
      };
    };

    let indus_core_poly = await iu.buildIndusCorePoly(geoms, raw_dir);
    let clipToIndus = async function (arg0_g) {
      if (!arg0_g || !indus_core_poly) return arg0_g;
      if (await GeosFramework.contains(indus_core_poly, arg0_g)) return arg0_g;
      let gc = await lib.clipGeom(arg0_g, indus_core_poly);
      //Return statement
      return gc || arg0_g;
    };

    let dist_pool = await ihl.buildDistrictPool(geoms, raw_dir);

    let ctx = {
      addEntity: addEntity,
      adm1_endo: meta.adm1_endonyms,
      atlas_sa_cache: atlas_sa_cache,
      bgd2_endo: meta.bgd_adm2_endonyms,
      brit_mask: null,
      clipToIndus: clipToIndus,
      defacto_idx: defacto_idx,
      dist_pool: dist_pool,
      entities_raw: entities_raw,
      geoms: geoms,
      ind2_endo: meta.ind_adm2_endonyms,
      indus_core_poly: indus_core_poly,
      lka2_endo: meta.lka_adm2_endonyms,
      mdv_gj: mdv_gj,
      meta: meta,
      npl2_endo: meta.npl_adm2_endonyms,
      npl_rana_endo: meta.npl_rana_endonyms,
      ohm_by_id: ohm_by_id,
      pak_dist_endo: meta.pak_districts_endonyms,
      pak_div_endo: meta.pak_divisions_endonyms,
      raj_shp_records: [],
      raw_dir: raw_dir,
      src_tbl: meta.sources
    };

    await ia1.addHistoricalAndModernAdm1(ctx);
    await ia2r.addRajAndPost47Adm2(ctx);
    await ia23p.addPrincelyModernAdm3AndFallbacks(ctx);

    let t0_res = Date.now();
    let uids = Object.keys(entities_raw).sort();
    console.log(`[extract_indus] Resolving ${uids.length} entities...`);
    let records = [];
    let excluded = [];

    for (let i = 0; i < uids.length; i++) {
      let uid = uids[i];
      let spec = entities_raw[uid];
      if ((i + 1)%100 === 0) {
        console.log(`  [extract_indus] ${i + 1}/${uids.length} (${((Date.now() - t0_res)/1000.0).toFixed(1)}s)`);
      }
      let [events, excl_rsn] = await sc.resolveTimelineWithDefacto(
        spec.intervals,
        defacto_idx,
        spec.is_island,
        spec.allow_remote,
        true
      );
      if (!events || events.length === 0) {
        excluded.push({ entity_uid: uid, reason: excl_rsn });
        continue;
      }
      let rec = {
        adm_level: spec.adm_level,
        allow_remote_polity: spec.allow_remote,
        entity_uid: uid,
        is_island: spec.is_island,
        region: "INDUS",
        timeline: events
      };
      if (spec.cross_region_key) rec.cross_region_key = spec.cross_region_key;
      records.push(rec);
    }

    let shard_path = sc.writeShardJsonl("INDUS", records, excluded);
    console.log(`[extract_indus] Wrote ${records.length} entities (${excluded.length} excluded) -> ${shard_path}`);

    //Return statement
    return shard_path;
  };

  /**
   * Entrypoint wrapper guarded by `ResourceGuard`.
   * @alias extract_indus.main
   *
   * @returns {Promise<string>}
   */
  let main = async function () {
    let guard = new ResourceGuard("extract_indus");
    guard.enter();
    try {
      //Return statement
      return await runExtract();
    } finally {
      guard.exit();
    }
  };

  let extract_indus = {
    main: main,
    runExtract: runExtract
  };

  if (typeof global !== "undefined") global.extract_indus = extract_indus;
  if (typeof module !== "undefined" && module.exports) module.exports = extract_indus;

  if (require.main === module) {
    main().catch(function (err) {
      console.error(err);
      process.exit(1);
    });
  }
}
