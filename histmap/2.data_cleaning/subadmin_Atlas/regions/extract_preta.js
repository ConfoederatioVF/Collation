//Import modules
let path = require("node:path");
let lib = require(path.resolve(__dirname, "./region_extractor_lib.js"));
let pl = require(path.resolve(__dirname, "./preta/loaders.js"));
let cb = require(path.resolve(__dirname, "./preta/colonial_and_brazil.js"));
let ag = require(path.resolve(__dirname, "./preta/andes_and_guianas.js"));

//Initialise constants
let DefactoIndex = lib.DefactoIndex;
let sc = lib.sc;

//Exported module
{
  let extract_preta = {
    /**
     * Constructs all PRETA historical and modern ADM1/ADM2/ADM3 entity records.
     * @alias extract_preta.buildEntities
     *
     * @param {Object} arg0_data
     * @param {Object} arg1_meta
     * @param {Object} arg2_idx
     * @returns {Promise<Array>}
     */
    async buildEntities (arg0_data, arg1_meta, arg2_idx) {
      let ctx = cb.buildContext(arg0_data, arg1_meta, arg2_idx);
      await cb.extractIncaAndColonialBrazil(ctx, arg0_data, arg1_meta);
      await cb.extractHgisIndias(ctx, arg0_data, arg1_meta);
      await cb.extractBrazilPostIndep(ctx, arg0_data, arg1_meta);
      await ag.extractLowlandBolivia(ctx, arg0_data, arg1_meta);
      await ag.extractParaguay(ctx, arg0_data, arg1_meta);
      await ag.extractGuianas(ctx, arg0_data, arg1_meta);
      await ag.extractEcuadorAndPeru(ctx, arg0_data, arg1_meta);
      //Return statement
      return [ctx.records, ctx.excluded];
    },

    /**
     * Runs PRETA subadministrative extraction and writes `shards/PRETA.jsonl`.
     * @alias extract_preta.main
     *
     * @returns {Promise<void>}
     */
    async main () {
      let t0 = Date.now();
      let meta = sc.loadJson5(pl.META_PATH);
      let defacto_idx = await DefactoIndex.load();
      let data = await pl.loadBaseGeometries();
      let [records, excluded] = await this.buildEntities(data, meta, defacto_idx);
      let shard_path = sc.writeShardJsonl("PRETA", records, excluded);
      let elapsed = ((Date.now() - t0)/1000).toFixed(1);
      console.log(`[extract_preta] Wrote ${records.length} entities (excluded=${excluded.length}) to ${shard_path} in ${elapsed}s`);
    }
  };

  extract_preta.andes_and_guianas = ag;
  extract_preta.colonial_and_brazil = cb;
  extract_preta.loaders = pl;

  module.exports = extract_preta;
  if (require.main === module) {
    extract_preta.main().catch(function (err) {
      console.error(err);
      process.exit(1);
    });
  }
}
