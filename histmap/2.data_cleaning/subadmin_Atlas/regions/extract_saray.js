let lib = require("./region_extractor_lib.js");
let sh = require("./saray/helpers.js");
let pre = require("./saray/premodern.js");
let ke = require("./saray/khanates_and_empire.js");
let mod = require("./saray/modern.js");

let DefactoIndex = lib.DefactoIndex;
let ResourceGuard = lib.ResourceGuard;
let sc = lib.sc;


/**
 * Execute SARAY subadministrative extraction and write shard JSONL.
 * @alias main
 * @returns {Promise<void>} Resolves when extraction and shard writing complete.
 */
async function main () {
  //Declare local instance variables.
  let c_geoms = null;
  let collector = new sh.L1StagingCollector();
  let df_idx = null;
  let domains = null;
  let enclaves_1897 = null;
  let excluded = [];
  let guard = new ResourceGuard("SARAY");
  let i = 0;
  let meta = null;
  let prov_geoms = null;
  let reasons = {};
  let records = null;
  let saray_land = null;
  let saray_union = null;
  let shard_path = "";
  let t0 = Date.now();
  let wrapped_df = null;

  guard.enter();
  try {
    meta = sc.loadJson5(sh.META_PATH);
    df_idx = await DefactoIndex.load();
    wrapped_df = new sh.FilteredDefactoWrapper(df_idx, new Set(meta.suppressed_state_ids || []));
    domains = await sh.buildSarayDomain(meta.countries, df_idx);
    saray_union = domains[0];
    saray_land = domains[1];
    c_geoms = domains[2];

    await pre.extractClassicalAndSatrapies(meta, saray_union, df_idx, wrapped_df, collector, excluded);
    await pre.extractTangProtectorates(meta, saray_union, df_idx, wrapped_df, collector, excluded);
    prov_geoms = await pre.extractMuqaddasiAndEarlyModern(meta, saray_land, df_idx, wrapped_df, collector, excluded);
    await pre.extractSteppe1000_1520(meta, saray_land, c_geoms, prov_geoms, df_idx, wrapped_df, collector, excluded);
    enclaves_1897 = await ke.extractKhanatesAndAfg1863(
      meta, saray_union, saray_land, c_geoms, prov_geoms, df_idx, wrapped_df, collector, excluded
    );
    await ke.extractImperiia1897(meta, saray_land, enclaves_1897, df_idx, wrapped_df, collector, excluded);
    await mod.extractSovietAndKazAdm1(meta, saray_land, c_geoms, wrapped_df, collector, excluded);
    await mod.extractUzbTkmKgzTjkAfgAdm1(meta, c_geoms, wrapped_df, collector, excluded);
    await mod.extractModernAdm2(meta, c_geoms, wrapped_df, collector, excluded);
    await mod.extractAdm3(meta, c_geoms, wrapped_df, collector, excluded);

    records = await collector.flushDisjointL1(wrapped_df, excluded);
    await mod.verifyRecordsHygiene(records, meta);
    shard_path = sc.writeShardJsonl("SARAY", records, excluded);
    console.log(
      `[SARAY] Done in ${((Date.now() - t0)/1000).toFixed(1)}s -> ${shard_path} ` +
      `| records=${records.length} excluded=${excluded.length}`
    );
    if (excluded.length > 0) {
      for (i = 0; i < excluded.length; i++) {
        let local_r = excluded[i].reason;
        reasons[local_r] = (reasons[local_r] || 0) + 1;
      }
      console.log(`[SARAY] Exclusion breakdown: ${JSON.stringify(reasons)}`);
      for (i = 0; i < Math.min(excluded.length, 15); i++)
        console.log("  excluded:", excluded[i]);
    }
  } finally {
    guard.exit();
  }
}


if (require.main === module) {
  main().catch((arg0_err) => {
    console.error(arg0_err);
    process.exit(1);
  });
}

module.exports = {
  main,
  helpers: sh,
  premodern: pre,
  khanates_and_empire: ke,
  modern: mod,
};
