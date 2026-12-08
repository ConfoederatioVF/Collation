//Import modules
let path = require("node:path");
let { buildAustraliaSpecs, buildNewZealandSpecs } = require("./austral/aus_nzl.js");
let { buildMicronesiaSpecs, buildPolynesiaSpecs } = require("./austral/micro_polynesia.js");
let { buildMelanesiaSpecs, buildNewGuineaSpecs } = require("./austral/new_guinea_melanesia.js");
let lib = require("./region_extractor_lib.js");

//Initialise constants
let META_PATH = path.join(lib.SVEA_ROOT, "histmap/2.data_cleaning/subadmin_Atlas/config/regions/austral_metadata.json5");

//Initialise functions
{
  /**
   * Main AUSTRAL extraction entrypoint: builds all subadmin specs, resolves against `DefactoIndex`, and writes `shards/AUSTRAL.jsonl`.
   * @alias extract_austral.extractAustral
   *
   * @returns {Promise<Object>}
   */
  let extractAustral = async function () {
    //Declare local instance variables
    let guard = new lib.ResourceGuard("extract_austral").enter();
    let t0 = Date.now();

    try {
      let meta = lib.sc.loadJson5(META_PATH);
      let tables = lib.loadRegionTables("austral");
      let raw_dir = path.join(lib.SVEA_ROOT, meta.raw_sources_dir);
      let parsed_dir = path.join(lib.SVEA_ROOT, meta.parsed_sources_dir);
      let defacto_idx = await lib.DefactoIndex.load();

      let specs = [];
      await buildAustraliaSpecs(meta, tables, raw_dir, parsed_dir, specs);
      console.log(`[extract_austral] AUS specs=${specs.length} (${((Date.now() - t0)/1000.0).toFixed(1)}s)`);
      await buildNewZealandSpecs(meta, raw_dir, parsed_dir, specs);
      console.log(`[extract_austral] +NZL specs=${specs.length} (${((Date.now() - t0)/1000.0).toFixed(1)}s)`);
      await buildNewGuineaSpecs(meta, tables, raw_dir, specs);
      console.log(`[extract_austral] +NG specs=${specs.length} (${((Date.now() - t0)/1000.0).toFixed(1)}s)`);
      await buildMelanesiaSpecs(meta, raw_dir, specs);
      await buildMicronesiaSpecs(meta, raw_dir, defacto_idx, specs);
      await buildPolynesiaSpecs(meta, raw_dir, defacto_idx, specs);

      console.log(`[extract_austral] Built ${specs.length} raw subadmin entity specs (${((Date.now() - t0)/1000.0).toFixed(1)}s); resolving against DefactoIndex...`);

      let occ_set = new Set((meta.transient_occupation_state_ids || []).map(function (arg0_x) { return parseInt(arg0_x, 10); }));
      //Return statement
      return await lib.resolveAndWriteRegionShard("AUSTRAL", defacto_idx, specs, occ_set, true);
    } finally {
      guard.exit();
    }
  };

  module.exports = {
    buildAustraliaSpecs: buildAustraliaSpecs,
    buildMelanesiaSpecs: buildMelanesiaSpecs,
    buildMicronesiaSpecs: buildMicronesiaSpecs,
    buildNewGuineaSpecs: buildNewGuineaSpecs,
    buildNewZealandSpecs: buildNewZealandSpecs,
    buildPolynesiaSpecs: buildPolynesiaSpecs,
    extractAustral: extractAustral
  };

  if (require.main === module) {
    extractAustral().catch(function (arg0_err) {
      console.error(arg0_err);
      process.exit(1);
    });
  }
}
