//Import modules
let path = require("node:path");
let lib = require(path.resolve(__dirname, "./region_extractor_lib.js"));
let qh = require(path.resolve(__dirname, "./quipu/helpers.js"));
let pre_hgis = require(path.resolve(__dirname, "./quipu/pre_col_and_hgis.js"));
let post_in = require(path.resolve(__dirname, "./quipu/post_indep.js"));

//Initialise constants
let DefactoIndex = lib.DefactoIndex;
let ResourceGuard = lib.ResourceGuard;
let sc = lib.sc;

//Exported module
{
  let extract_quipu = {
    /**
     * Runs full QUIPU vector extraction, sovereignty resolution, deduplication, and shard writing.
     * @alias extract_quipu.main
     *
     * @returns {Promise<void>}
     */
    async main () {
      let guard = new ResourceGuard("extract_quipu");
      guard.enter();
      try {
        console.log("Loading DefactoIndex & quipu_metadata.json5...");
        let idx = await DefactoIndex.load();
        let meta = sc.loadJson5(qh.META_PATH);
        let supp = qh.buildSuppressedStateSet(idx, meta);

        let pre_set = new Set(Object.keys(meta.pre_inca_polities || {}));
        let col_l2_set = new Set(Object.keys(meta.ohm_colonial_l2 || {}));
        let inca_suyus = new Set(Object.keys(meta.inca_suyus || {}));
        let inca_huam = new Set(Object.keys(meta.inca_huamanis || {}));

        let ca_pre_feats = await qh.readFilteredOhmFeats(
          path.join(qh.RAW_DIR, "ohm_central_andes.geojson"),
          function (p) { return pre_set.has(String(p.name || "").trim()); }
        );
        let col_l2_feats = [];
        let col_files = ["ohm_northern_andes.geojson", "ohm_central_andes.geojson", "ohm_southern_cone.geojson"];
        for (let i = 0; i < col_files.length; i++) {
          let sub = await qh.readFilteredOhmFeats(
            path.join(qh.RAW_DIR, col_files[i]),
            function (p) { return col_l2_set.has(String(p.name || "").trim()) && String(p.admin_level || "") === "4"; }
          );
          for (let x = 0; x < sub.length; x++) col_l2_feats.push(sub[x]);
        }

        let na_post_feats = await qh.readFilteredOhmFeats(
          path.join(qh.RAW_DIR, "ohm_northern_andes.geojson"),
          function (p) {
            let y = String(p.start_date || "").slice(0, 4);
            return String(p.admin_level || "") === "4" && /^\d{4}$/.test(y) && Math.trunc(Number(y)) >= 1815;
          }
        );
        let sa_ohm_feats = await qh.readFilteredOhmFeats(
          path.join(qh.RAW_DIR, "ohm_sa_admin.geojson"),
          function (p) {
            let nm = String(p.name || "").trim();
            let y = String(p.start_date || "").slice(0, 4);
            return inca_suyus.has(nm)
              || inca_huam.has(nm)
              || (String(p.admin_level || "") === "4" && /^\d{4}$/.test(y) && Math.trunc(Number(y)) >= 1815);
          }
        );

        let records = [];
        let excluded = [];

        console.log("1/7 Extracting Pre-Inca (Tiwanaku, Wari, Chimor, Muisca)...");
        await pre_hgis.extractPreInca(records, excluded, idx, meta, supp, ca_pre_feats);
        ca_pre_feats = null;

        console.log("2/7 Extracting Inca Empire (ADM1 & ADM2)...");
        await pre_hgis.extractInca(records, excluded, idx, meta, supp, sa_ohm_feats);

        console.log("3/7 Extracting 1600 Spanish Audiencias (ADM1) & Colonial L2...");
        let [pan_mask, tri_mask] = await qh.loadJaguarPanTriMasks();
        await pre_hgis.extract1600Audiencias(records, excluded, idx, meta, supp, col_l2_feats, pan_mask, tri_mask);
        col_l2_feats = null;

        console.log("4/7 Extracting HGIS de las Indias 1701-1825 (ADM1, ADM2, Demografia, Frontiers)...");
        await pre_hgis.extractHgisIndias(records, excluded, idx, meta, supp, pan_mask, tri_mask);

        console.log("5/7 Extracting 1821 Argentina & 1824 Gran Colombia plates (ADM1)...");
        await pre_hgis.extract1820Plates(records, excluded, idx, meta, supp, pan_mask);

        console.log("6/7 Extracting Post-Independence ADM1 (OHM, CONICET, IPUMS, geoBoundaries, FLK)...");
        let all_post_ohm = na_post_feats.concat(sa_ohm_feats);
        let country_masks = await post_in.extractPostAdm1(records, excluded, idx, meta, supp, all_post_ohm, pan_mask);
        na_post_feats = null;
        sa_ohm_feats = null;
        all_post_ohm = null;

        console.log("7/8 Extracting Post-Independence ADM2 (CONICET, IPUMS, geoBoundaries)...");
        await post_in.extractPostAdm2(records, excluded, idx, meta, supp, country_masks);

        console.log("8/8 Extracting Modern ADM3 (Peru, Ecuador, Venezuela, Chile, Andean Bolivia, Argentina)...");
        await post_in.extractPostAdm3(records, excluded, idx, meta, supp, country_masks);

        let dedup_records = [];
        let seen_uids = new Set();
        let adm_counts = {};
        for (let i = 0; i < records.length; i++) {
          let rec = records[i];
          if (!seen_uids.has(rec.entity_uid)) {
            seen_uids.add(rec.entity_uid);
            dedup_records.push(rec);
            adm_counts[rec.adm_level] = (adm_counts[rec.adm_level] || 0) + 1;
          }
        }

        let shard_path = sc.writeShardJsonl("QUIPU", dedup_records, excluded);
        console.log(`Done! Wrote ${dedup_records.length} QUIPU records (${JSON.stringify(adm_counts)}) and ${excluded.length} excluded to ${shard_path}`);
      } finally {
        guard.exit();
      }
    }
  };

  extract_quipu.helpers = qh;
  extract_quipu.post_in = post_in;
  extract_quipu.pre_hgis = pre_hgis;

  module.exports = extract_quipu;
  if (require.main === module) {
    extract_quipu.main().catch(function (err) {
      console.error(err);
      process.exit(1);
    });
  }
}
