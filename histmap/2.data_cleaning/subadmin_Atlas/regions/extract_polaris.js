//Import modules
let lib = require("./region_extractor_lib.js");
let { buildClipMasks, DefactoFilterProxy, META_PATH, NATIVE_LOOKUP_PATH } = require("./polaris/helpers.js");
let { extractImperialEras, extractSovietAndTracedPlates } = require("./polaris/imperial_soviet.js");
let { extractKievanAndMediaeval, extractPetrine1708 } = require("./polaris/kievan_petrine.js");
let { extractModernAndSovietGapfills } = require("./polaris/modern_adm23.js");

//Initialise functions
{
  /**
   * Runs full POLARIS subadministrative extraction and writes `shards/POLARIS.jsonl`.
   * @alias polaris.extractPolaris
   *
   * @returns {Promise<void>}
   */
  let extractPolaris = async function () {
    let t0 = Date.now();
    let guard = new lib.ResourceGuard("extract_polaris");
    guard.enter();
    try {
      let meta = lib.sc.loadJson5(META_PATH);
      let tables = lib.loadRegionTables("polaris");
      meta._native_lookup = lib.loadJson(NATIVE_LOOKUP_PATH);
      let base_idx = await lib.DefactoIndex.load();
      let masks = await buildClipMasks(base_idx);

      let excl_ids = new Set([7823, 7271, 7719, 7662, 7010, 7013, 6984]);
      for (let i = 0; i < base_idx.polities.length; i++) {
        let p = base_idx.polities[i];
        let names = (p.names || []).join(" ");
        let ctype = String(p.control_type || "");
        if (ctype === "Military Occupation" || ctype === "Concession" || names.includes("(Military Occupation)") || names.includes("Concession in ")) {
          excl_ids.add(parseInt(p.state_id, 10));
        }
      }
      let df_proxy = new DefactoFilterProxy(base_idx, excl_ids);

      let records = [];
      let excluded = [];

      console.log("[extract_polaris] Extracting Kievan Rus', Volga Bulgaria, Golden Horde, Pyatiny & Tsardom...");
      await extractKievanAndMediaeval(records, excluded, df_proxy, meta, tables, masks);

      console.log("[extract_polaris] Extracting Petrine 1708 & Pre-1815 Namestnichestva...");
      await extractPetrine1708(records, excluded, df_proxy, meta, tables, masks);

      console.log("[extract_polaris] Extracting Imperial eras (1815-1917 + 1820s Uezdy ADM2)...");
      await extractImperialEras(records, excluded, df_proxy, meta, tables, masks);

      console.log("[extract_polaris] Extracting Soviet Republics, Traced Plates, & OHM eras...");
      let [sov_names, post91_names] = await extractSovietAndTracedPlates(records, excluded, df_proxy, meta, tables, masks);

      console.log("[extract_polaris] Extracting Modern ADM1 gap-fills & RUS/BLR/UKR ADM2...");
      await extractModernAndSovietGapfills(records, excluded, df_proxy, meta, tables, sov_names, post91_names, masks);

      let out_path = lib.sc.writeShardJsonl("POLARIS", records, excluded);
      let elapsed = (Date.now() - t0)/1000;
      console.log(`[extract_polaris] Wrote ${records.length} entities (${excluded.length} excluded) -> ${out_path} in ${elapsed.toFixed(1)}s`);
    } finally {
      guard.exit();
    }
  };

  module.exports = {
    extractImperialEras: extractImperialEras,
    extractKievanAndMediaeval: extractKievanAndMediaeval,
    extractModernAndSovietGapfills: extractModernAndSovietGapfills,
    extractPetrine1708: extractPetrine1708,
    extractPolaris: extractPolaris,
    extractSovietAndTracedPlates: extractSovietAndTracedPlates
  };

  if (require.main === module) {
    extractPolaris().catch(function (err) {
      console.error(err);
      process.exit(1);
    });
  }
}
