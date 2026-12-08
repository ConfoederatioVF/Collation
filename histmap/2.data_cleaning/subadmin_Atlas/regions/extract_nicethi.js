//Import modules
let path = require("node:path");
let lib = require(path.resolve(__dirname, "./region_extractor_lib.js"));
let nc = require(path.resolve(__dirname, "./nicethi/common.js"));
let pre_ohm = require(path.resolve(__dirname, "./nicethi/precolonial_and_ohm.js"));
let mod_lin = require(path.resolve(__dirname, "./nicethi/modern_and_lineages.js"));
let col_hist = require(path.resolve(__dirname, "./nicethi/colonial_and_hist.js"));
let ni_ext = require(path.resolve(__dirname, "./nicethi_adm123_ext.js"));

//Initialise constants
let DefactoIndex = lib.DefactoIndex;
let sc = lib.sc;

//Exported module
{
  let extract_nicethi = {
    /**
     * Smooths horizontal raster interface coordinates between Kanem and Daju around 14.29N.
     * @alias extract_nicethi.curveKanemDaju
     *
     * @param {number} arg0_x
     * @param {number} arg1_y
     * @returns {Array<number>}
     */
    curveKanemDaju (arg0_x, arg1_y) {
      let wx = Math.max(0.0, 1.0 - Math.abs(arg0_x - 17.05)/1.35);
      let wy = Math.max(0.0, 1.0 - Math.abs(arg1_y - 14.29)/0.55);
      if (wx <= 0.0 || wy <= 0.0) return [arg0_x, arg1_y];
      let dy = 0.24*Math.sin((arg0_x - 15.8)*2.15)*wx*wy;
      //Return statement
      return [arg0_x, arg1_y + dy];
    },

    /**
     * Smooths horizontal raster interface coordinates between Lunda and Mbunda around -12.04N.
     * @alias extract_nicethi.curveLundaMbunda
     *
     * @param {number} arg0_x
     * @param {number} arg1_y
     * @returns {Array<number>}
     */
    curveLundaMbunda (arg0_x, arg1_y) {
      let wx = Math.max(0.0, 1.0 - Math.abs(arg0_x - 20.50)/1.45);
      let wy = Math.max(0.0, 1.0 - Math.abs(arg1_y - (-12.04))/0.45);
      if (wx <= 0.0 || wy <= 0.0) return [arg0_x, arg1_y];
      let dy = 0.22*Math.sin((arg0_x - 19.3)*2.40)*wx*wy;
      //Return statement
      return [arg0_x, arg1_y + dy];
    },

    /**
     * Runs full NICETHI vector extraction, sovereignty resolution, and shard writing.
     * @alias extract_nicethi.main
     *
     * @returns {Promise<void>}
     */
    async main () {
      //Declare local instance variables.
      let t0 = Date.now();
      console.log("[extract_nicethi] Loading DefactoIndex, domain, and metadata...");
      let defacto_idx = await DefactoIndex.load();
      let [meta, countries, ni_union] = await nc.loadNicethiDomain();

      let mil_occ_sids = new Set();
      let polities = defacto_idx.polities || [];
      for (let i = 0; i < polities.length; i++) {
        let p = polities[i];
        let has_occ = p.control_type === "Military Occupation" || (p.names || []).some(function (nm) {
          return String(nm).toLowerCase().includes("occupation");
        });
        if (has_occ) mil_occ_sids.add(Math.trunc(p.state_id));
      }

      let global_excl_sids = new Set(mil_occ_sids);
      let b_sids = meta.bantustan_state_ids || [];
      for (let i = 0; i < b_sids.length; i++) global_excl_sids.add(Math.trunc(b_sids[i]));
      let r_sids = meta.transient_rebel_state_ids || [];
      for (let i = 0; i < r_sids.length; i++) global_excl_sids.add(Math.trunc(r_sids[i]));

      let country_wrappers = {};
      for (let [iso, sids] of Object.entries(meta.country_allow_state_ids || {})) {
        country_wrappers[iso] = new nc.FilteredDefactoWrapper(defacto_idx, global_excl_sids, sids);
      }
      let default_wrapper = new nc.FilteredDefactoWrapper(defacto_idx, global_excl_sids);

      let entity_store = {};
      await pre_ohm.extractPrecolonialPlates(entity_store, meta);
      await pre_ohm.extractOhmAfricaSubdivisions(entity_store, meta, countries);
      let adm1_polys = await mod_lin.loadModernAdm1Polys(meta, countries);
      await col_hist.extract1900ColonialDivisions(entity_store, meta, adm1_polys, defacto_idx, ni_union);
      await mod_lin.extractAdm1Lineages(entity_store, meta, adm1_polys);
      await mod_lin.extractModernAdm2(entity_store, meta, adm1_polys);
      await ni_ext.extend_nicethi_entities(entity_store, meta, adm1_polys, defacto_idx, ni_union, {
        ISLAND_UNIT_RE: nc.ISLAND_UNIT_RE,
        NI_GB: nc.NI_GB,
        REMOTE_UNIT_RE: nc.REMOTE_UNIT_RE,
        add_interval: nc.addInterval.bind(nc),
        approx_km2: lib.approxKm2,
        clean_display: nc.cleanDisplay.bind(nc),
        load_plate_feats: nc.loadPlateFeats.bind(nc),
        parse_date_ts: nc.parseDateTs.bind(nc),
        repair_geom: lib.repairGeom,
        resolve_adm2_endonym: nc.resolveAdm2Endonym.bind(nc),
        safe_clip: nc.safeClip.bind(nc),
        safe_diff: nc.safeDiff.bind(nc),
        ts: nc.ts.bind(nc),
        u_union: nc.uUnion.bind(nc)
      });

      let uids = Object.keys(entity_store).sort();
      let total_raw = uids.length;
      console.log(`[extract_nicethi] Built ${total_raw} raw entities; resolving against DefactoIndex...`);

      let records = [];
      let excluded = [];
      for (let i = 0; i < total_raw; i++) {
        let uid = uids[i];
        let idx_u = i + 1;
        let rec = entity_store[uid];
        delete entity_store[uid];

        let parts = uid.split("_");
        let w_idx = default_wrapper;
        if (rec.allow_sids && rec.allow_sids.size > 0) {
          w_idx = new nc.FilteredDefactoWrapper(defacto_idx, global_excl_sids, rec.allow_sids);
        } else if (parts.length >= 3 && parts[0] === "NI" && country_wrappers[parts[1]]) {
          w_idx = country_wrappers[parts[1]];
        }

        let [tl, excl_reason] = await sc.resolveTimelineWithDefacto(
          rec.intervals,
          w_idx,
          rec.is_island,
          rec.allow_remote_polity,
          true
        );
        if (idx_u % 500 === 0 || idx_u === total_raw) {
          let elapsed = ((Date.now() - t0)/1000).toFixed(1);
          console.log(`[extract_nicethi] Resolved ${idx_u}/${total_raw} (${elapsed}s)...`);
        }
        if (!tl || tl.length === 0) {
          excluded.push({ entity_uid: uid, reason: excl_reason });
          continue;
        }
        let out_rec = {
          adm_level: rec.adm_level,
          allow_remote_polity: rec.allow_remote_polity,
          entity_uid: uid,
          is_island: rec.is_island,
          region: "NICETHI",
          timeline: tl
        };
        if (rec.cross_region_key) out_rec.cross_region_key = rec.cross_region_key;
        records.push(out_rec);
      }

      await ni_ext.fix_nicethi_historical_cutoffs(records, defacto_idx);

      let kd_uids = new Set([
        "NI_HIST_KAN2002_00_KANEM_CORE_NJIMI_AND_BAH",
        "NI_HIST_DAJ3154_01_CENTRAL_CHAD_BATHA_AND_G"
      ]);
      let lm_uids = new Set([
        "NI_C1900_AGO4591_01_DISTRITO_DA_LUNDA_E_MALANJE",
        "NI_C1900_MBA5085_00_NORTHERN_MBUNDA_UPPER_LUNGWE"
      ]);

      for (let i = 0; i < records.length; i++) {
        let rec_kd = records[i];
        let curve_fn = null;
        if (kd_uids.has(rec_kd.entity_uid)) curve_fn = this.curveKanemDaju;
        else if (lm_uids.has(rec_kd.entity_uid)) curve_fn = this.curveLundaMbunda;
        if (!curve_fn) continue;
        let tl = rec_kd.timeline || [];
        for (let x = 0; x < tl.length; x++) {
          let ev_kd = tl[x];
          if (ev_kd.geom && typeof ev_kd.geom === "object") {
            let seg = nc.segmentizeGeom(ev_kd.geom, 0.15);
            let warped = nc.transformGeomCoords(seg, curve_fn);
            let g_kd = await lib.repairGeom(warped);
            if (g_kd) ev_kd.geom = g_kd;
          }
        }
      }

      let shard_path = sc.writeShardJsonl("NICETHI", records, excluded);
      let elapsed = ((Date.now() - t0)/1000).toFixed(1);
      console.log(`[extract_nicethi] Done in ${elapsed}s -> ${shard_path} (kept=${records.length}, excluded=${excluded.length})`);
    }
  };

  extract_nicethi.common = nc;
  extract_nicethi.pre_ohm = pre_ohm;
  extract_nicethi.mod_lin = mod_lin;
  extract_nicethi.col_hist = col_hist;
  extract_nicethi.ni_ext = ni_ext;

  module.exports = extract_nicethi;
  if (require.main === module) {
    extract_nicethi.main().catch(function (err) {
      console.error(err);
      process.exit(1);
    });
  }
}
