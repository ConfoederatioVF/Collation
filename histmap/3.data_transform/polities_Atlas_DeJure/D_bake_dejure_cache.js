//Import modules
let fs = require("node:fs");
let path = require("node:path");

//Initialise constants
let SVEA_ROOT = path.resolve(__dirname, "../../..");
let DEJURE_PATH = path.join(SVEA_ROOT, "saves/atlas_dejure.naissance");
let CACHE_DIR = path.join(SVEA_ROOT, "saves/.cache/atlas_dejure");

//Initialise functions
{
  let cache_baker = {
    /**
     * Computes the deterministic NDJSON worker partition index matching `UF/js/vercengen/db/NDJSON_main.js`.
     * @alias cache_baker.getWorkerID
     *
     * @param {string} arg0_id
     * @param {number} [arg1_pool_length=8]
     *
     * @returns {number}
     */
    getWorkerID (arg0_id, arg1_pool_length) {
      let id_str = String(arg0_id);
      let pool_length = Math.max(1, arg1_pool_length || 8);
      let hash = 2166136261;

      for (let i = 0; i < id_str.length; i++) {
        hash ^= id_str.charCodeAt(i);
        hash = Math.imul(hash, 16777619);
      }

      //Return statement
      return (hash >>> 0) % pool_length;
    },

    /**
     * Re-partitions `saves/atlas_dejure.naissance` into `saves/.cache/atlas_dejure/` (8 partitions + `metadata.json`).
     * @alias cache_baker.run
     *
     * @returns {Promise<void>}
     */
    async run () {
      if (!global.NDJSON) global.NDJSON = {};
      require(path.join(SVEA_ROOT, "UF/js/vercengen/db/ndjson_io.js"));

      console.log(`[D_bake_dejure_cache] Partitioning ${DEJURE_PATH} -> ${CACHE_DIR}...`);
      await global.NDJSON.partitionSavefileToCache({
        file_path: path.resolve(DEJURE_PATH),
        folder_path: path.resolve(CACHE_DIR),
        get_worker_id: cache_baker.getWorkerID,
        metadata_key: "map_settings",
        pool_length: 8
      });

      let meta_path = path.join(CACHE_DIR, "metadata.json");
      if (fs.existsSync(meta_path)) {
        let now = new Date();
        fs.utimesSync(meta_path, now, now);
      }

      let files = fs.readdirSync(CACHE_DIR).sort();
      console.log(`[D_bake_dejure_cache] Baked cache files (${files.length}): ${files.join(", ")}`);
    }
  };

  if (typeof module !== "undefined" && module.exports) module.exports = cache_baker;
  if (require.main === module) {
    cache_baker.run().catch(function (err) {
      console.error("[D_bake_dejure_cache] Fatal:", err);
      process.exit(1);
    });
  }
}
