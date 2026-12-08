//Import libraries
let lib = require("./region_extractor_lib.js");
let jag_carib = require("./jaguar/jag_carib.js");
let jag_col_adm23 = require("./jaguar/jag_col_adm23.js");
let jh = require("./jaguar/jag_helpers.js");
let jag_loaders = require("./jaguar/jag_loaders.js");
let jag_mex_ca = require("./jaguar/jag_mex_ca.js");
let jag_precol = require("./jaguar/jag_precol_col_adm1.js");

let DefactoIndex = lib.DefactoIndex;
let ResourceGuard = lib.ResourceGuard;
let sc = lib.sc;

/**
 * Constructs all JAGUAR historical & modern ADM1/ADM2/ADM3 entity records.
 * @alias regions.extract_jaguar.buildEntities
 * @param {Object} arg0_data
 * @param {Object} arg1_meta
 * @param {Object} arg2_idx
 * @param {Object} [arg3_tables]
 * @returns {Promise<Array>}
 */
async function buildEntities (arg0_data, arg1_meta, arg2_idx, arg3_tables) {
  //Convert from parameters
  let data = arg0_data;
  let idx = arg2_idx;
  let meta = arg1_meta;
  let tables = arg3_tables || lib.loadRegionTables("jaguar");

  //Declare local instance variables.
  let emitter = jh.makeEmitter(idx);
  let ctx = {
    data: data,
    defacto_idx: idx,
    emit: emitter.emit,
    getExcluded: emitter.getExcluded,
    getRecords: emitter.getRecords,
    meta: meta,
    tables: tables
  };
  let col1 = null;

  col1 = await jag_precol.buildPrecolAndColAdm1(ctx);
  await jag_col_adm23.buildColonialAdm23(ctx, col1);
  await jag_mex_ca.buildMexicoAndCa(ctx);
  await jag_carib.buildCaribbean(ctx);

  //Return statement
  return [emitter.getRecords(), emitter.getExcluded()];
}

/**
 * Runs JAGUAR subadministrative extraction and writes `shards/JAGUAR.jsonl`.
 * @alias regions.extract_jaguar.main
 * @returns {Promise<void>}
 */
async function main () {
  //Declare local instance variables.
  let guard = new ResourceGuard("extract_jaguar");
  let t0 = Date.now();

  guard.enter();
  try {
    let tables = lib.loadRegionTables("jaguar");
    let meta = sc.loadJson5(jh.META_PATH);
    let defacto_idx = await DefactoIndex.load();
    let data = await jag_loaders.loadBaseGeometries(defacto_idx, tables);
    let [records, excluded] = await buildEntities(data, meta, defacto_idx, tables);
    let shard_path = sc.writeShardJsonl("JAGUAR", records, excluded);
    console.log(
      `[extract_jaguar] Wrote ${records.length} entities (excluded=${excluded.length}) ` +
      `to ${shard_path} in ${((Date.now() - t0) / 1000).toFixed(1)}s`
    );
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
  buildEntities: buildEntities,
  loadBaseGeometries: jag_loaders.loadBaseGeometries,
  main: main
};
