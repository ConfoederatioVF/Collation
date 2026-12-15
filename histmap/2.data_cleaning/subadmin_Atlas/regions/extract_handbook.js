//Import modules
let path = require("node:path");
let lib = require(path.join(__dirname, "region_extractor_lib.js"));
let hu = require(path.join(__dirname, "handbook", "handbook_utils.js"));
let he = require(path.join(__dirname, "handbook", "handbook_endonyms.js"));
let ham = require(path.join(__dirname, "handbook", "handbook_ancient_medieval.js"));
let hemi = require(path.join(__dirname, "handbook", "handbook_early_modern_interwar.js"));
let hes = require(path.join(__dirname, "handbook", "handbook_egypt_sudan.js"));
let hmem = require(path.join(__dirname, "handbook", "handbook_mena_early_modern.js"));
let hott = require(path.join(__dirname, "handbook", "handbook_ottoman.js"));
let hm12 = require(path.join(__dirname, "handbook", "handbook_modern_adm12.js"));
let hm3 = require(path.join(__dirname, "handbook", "handbook_modern_adm3.js"));
let hpost = require(path.join(__dirname, "handbook", "handbook_postprocess.js"));

//Initialise constants
let GeosFramework = lib.GeosFramework;
let ResourceGuard = lib.ResourceGuard;
let sc = lib.sc;

//Initialise functions
{
  /**
   * Selects the sovereign filter wrapper matching a HANDBOOK `entity_uid`.
   * @alias extract_handbook.selectWrapperForUid
   *
   * @param {string} arg0_uid
   * @param {Object} arg1_wrappers
   * @returns {Object}
   */
  let selectWrapperForUid = function (arg0_uid, arg1_wrappers) {
    //Convert from parameters
    let uid = String(arg0_uid || "");
    let w = arg1_wrappers;

    //Function body
    if (uid.startsWith("HB_PSE_A1")) return w.w_pse_a1;
    if (uid.startsWith("HB_BYZ1025")) return w.w_byz;
    if (uid.startsWith("HB_ISR")) return w.w_isr;
    if (uid.startsWith("HB_CYP_VEN")) return w.w_cyp_ven;
    if (uid.startsWith("HB_CYP_HIST_")) return w.w_cyp_hist;
    if (uid.startsWith("HB_EGY_KHED_A2_") || uid.startsWith("HB_EGY_KHED_A3_")) return w.w_egy_all;
    if (uid.startsWith("HB_SDN_CONDO_A2_")) return w.modern_wrappers.SDN;
    if (uid.startsWith("HB_SDN_KHED_A2_")) return w.w_egy_khedive;
    if (uid.startsWith("HB_OTT_EGY_A2_")) return w.w_ott_strict;
    if (uid === "HB_SDN_DARF_98") return w.w_darf_only;
    if (
      uid.startsWith("HB_EGY_KHED_")
      || uid.startsWith("HB_SDN_KHED_")
      || uid.startsWith("HB_EGY_MUD_")
      || uid.startsWith("HB_EGY_MUD82_")
      || uid.startsWith("HB_SDN_TE_")
    ) {
      return w.w_egy_khedive;
    }
    if (uid.startsWith("HB_EGY_KNG_")) return w.w_egy_all;
    if (uid.startsWith("HB_SDN_MH_")) return w.w_sdn_mahdist;
    if (
      uid.startsWith("HB_OTT_")
      || uid.startsWith("HB_OTT1900_")
    ) {
      return w.w_ott_strict;
    }
    if (uid.startsWith("HB_OTT1609_")) {
      if (
        uid.includes("LEV")
        || uid.includes("MECCA")
        || uid.includes("JEDDAH")
        || uid.includes("EGYPT")
        || uid.includes("DAMASCUS")
        || uid.includes("ALEPPO")
        || uid.includes("TRIPOLI_SHAM")
      ) {
        return w.w_ott_lev_hej;
      }
      return w.w_ott_strict;
    }
    if (uid.startsWith("HB_OTT1795_") || uid.startsWith("HB_LEV1843_")) return w.w_ott_lev_hej;
    if (uid.startsWith("HB_LEV1896_")) return w.w_ott_strict;
    if (uid.startsWith("HB_SAF_") || uid.startsWith("HB_AFSH_")) return w.w_saf_only;
    if (uid.startsWith("HB_QAJAR_")) return w.w_qajar_iran;
    if (uid === "HB_KWT_PRE_SHK") return w.w_kwt_pre;
    if (
      uid === "HB_ARA_HASA"
      || uid.startsWith("HB_ARA_NAJD")
      || uid.startsWith("HB_ARA_OMN")
      || uid.startsWith("HB_ARA_TRU")
      || uid.startsWith("HB_ARA_YEM_")
      || uid.startsWith("HB_ARA_SAU_")
      || uid.startsWith("HB_SAU_PRE_")
      || uid.startsWith("HB_SAU_ASIR_")
      || uid.startsWith("HB_YEM_PRE_")
      || uid.startsWith("HB_OMN_PRE_")
      || uid === "HB_QAT_PRE"
      || uid === "HB_BHR_PRE"
    ) {
      return w.w_ara_indep;
    }
    if (uid.startsWith("HB_SDN_FUNJ_")) return w.w_darf_funj;
    if (uid === "HB_SDN_DARF") return w.w_darf_only;
    if (uid.startsWith("HB_MAR_HIST_")) return w.w_mar_hist;
    if (uid.startsWith("HB_MRT_HIST_")) return w.w_mrt_hist;
    if (uid.startsWith("HB_MRT_IW_")) return w.modern_wrappers.MRT;
    if (uid.startsWith("HB_ESH_HIST_")) return w.w_esh_hist;
    if (uid === "HB_MAR_PROT_FR" || uid.startsWith("HB_MAR_PROT_FR_")) return w.w_mar_prot_fr;
    if (uid === "HB_MAR_PROT_ESP" || uid.startsWith("HB_MAR_PROT_ESP_")) return w.w_mar_prot_es;
    if (uid.startsWith("HB_LBY_3P_")) return w.w_lby_1912;
    if (uid.startsWith("HB_TC_1918_") || uid.startsWith("HB_IMP97_A2_")) return w.w_tc_1918;
    if (uid.startsWith("HB_TC_HIST_") || uid.startsWith("HB_IMP")) return w.w_no_ott;
    if (uid.startsWith("HB_MAND_SYRLBN_") || uid.startsWith("HB_LEV_1918_")) return w.w_lev_1920;
    if (uid.startsWith("HB_EGY_SEC_") || uid.startsWith("HB_EGY_A3_")) return w.modern_wrappers.EGY;
    if (
      uid.startsWith("HB_SDN_SOU_")
      || uid.startsWith("HB_SDN_SS1_")
      || uid.startsWith("HB_SDN_SS2_")
      || uid.startsWith("HB_SDN_NWF")
    ) {
      return w.modern_wrappers.SDN;
    }
    if (uid.startsWith("HB_DZA58_") || uid.startsWith("HB_DZA_15W_")) return w.modern_wrappers.DZA;
    if (uid.startsWith("HB_IRQ19_")) return w.modern_wrappers.IRQ;

    let parts = uid.split("_");
    if (
      parts.length >= 3
      && (parts[2] === "A1" || parts[2] === "A2" || parts[2] === "A3")
      && w.modern_wrappers[parts[1]]
    ) {
      //Return statement
      return w.modern_wrappers[parts[1]];
    }

    //Return statement
    return w.w_default;
  };

  /**
   * Builds sovereignty filter wrappers configured for HANDBOOK polities and modern territories.
   * @alias extract_handbook.buildHandbookWrappers
   *
   * @param {Object} arg0_defacto_idx
   * @param {Object} arg1_modern_allow_map
   * @returns {Object}
   */
  let buildHandbookWrappers = function (arg0_defacto_idx, arg1_modern_allow_map) {
    //Convert from parameters
    let defacto_idx = arg0_defacto_idx;
    let modern_allow_map = arg1_modern_allow_map || {};

    //Declare local instance variables
    let mil_occ_sids = new Set();
    let transient_insurgent_sids = [7789, 7773, 7833, 7180, 7339, 7731, 7734, 7820, 7693, 7793, 7822, 7824];
    let global_excl_sids = new Set(transient_insurgent_sids);

    //Function body
    let polities = defacto_idx.polities || [];
    for (let i = 0; i < polities.length; i++) {
      let p = polities[i];
      let sid = parseInt(p.state_id, 10);
      let has_occ = p.control_type === "Military Occupation"
        || (p.names || []).some(function (nm) {
          return String(nm).toLowerCase().includes("(military occupation)");
        });
      if (has_occ && Number.isFinite(sid)) {
        mil_occ_sids.add(sid);
        global_excl_sids.add(sid);
      }
    }

    let byz_excl_sids = new Set(global_excl_sids);
    let byz_extra = [2137, 2550, 2176, 2378, 2524, 2219, 1975, 2182, 2631, 2026, 1964, 2393, 2555];
    for (let i = 0; i < byz_extra.length; i++) byz_excl_sids.add(byz_extra[i]);

    let isr_excl_sids = new Set(global_excl_sids);
    let isr_extra = [7319, 7407, 7408, 7451];
    for (let i = 0; i < isr_extra.length; i++) isr_excl_sids.add(isr_extra[i]);

    let no_ott_excl = new Set(global_excl_sids);
    no_ott_excl.add(4090);
    no_ott_excl.add(2032);

    let ara_indep_excl = new Set(global_excl_sids);
    ara_indep_excl.add(4090);

    let modern_wrappers = {};
    for (let [iso, sids] of Object.entries(modern_allow_map)) {
      modern_wrappers[iso] = new hpost.FilteredDefactoWrapper(defacto_idx, global_excl_sids, sids, false);
    }

    //Return statement
    return {
      modern_wrappers: modern_wrappers,
      w_ara_indep: new hpost.FilteredDefactoWrapper(defacto_idx, ara_indep_excl, null, false),
      w_byz: new hpost.FilteredDefactoWrapper(defacto_idx, byz_excl_sids, null, false),
      w_cyp_hist: new hpost.FilteredDefactoWrapper(defacto_idx, global_excl_sids, [6637, 6959, 7166, 7437, 7543, 7614], false),
      w_cyp_ven: new hpost.FilteredDefactoWrapper(defacto_idx, global_excl_sids, [4014, 4180], false),
      w_darf_funj: new hpost.FilteredDefactoWrapper(defacto_idx, global_excl_sids, [4293, 4239, 4917, 4086, 6866], false),
      w_darf_only: new hpost.FilteredDefactoWrapper(defacto_idx, global_excl_sids, [4293, 4239, 4917, 4086], false),
      w_default: new hpost.FilteredDefactoWrapper(defacto_idx, global_excl_sids, null, false),
      w_egy_1922: new hpost.FilteredDefactoWrapper(defacto_idx, global_excl_sids, [7142], false),
      w_egy_all: new hpost.FilteredDefactoWrapper(defacto_idx, global_excl_sids, [5844, 6114, 6575, 6656, 6964, 7142, 7381], false),
      w_egy_khedive: new hpost.FilteredDefactoWrapper(defacto_idx, global_excl_sids, [5844, 6114, 6575, 6656, 6964], false),
      w_esh_hist: new hpost.FilteredDefactoWrapper(defacto_idx, global_excl_sids, [5623], false),
      w_isr: new hpost.FilteredDefactoWrapper(defacto_idx, isr_excl_sids, [7347], false),
      w_kwt_pre: new hpost.FilteredDefactoWrapper(defacto_idx, global_excl_sids, [6862, 4090, 7148], false),
      w_lby_1912: new hpost.FilteredDefactoWrapper(defacto_idx, global_excl_sids, [6930, 6935, 6936, 6965, 7057, 7374], false),
      w_lev_1920: new hpost.FilteredDefactoWrapper(defacto_idx, global_excl_sids, [7093, 7103, 7117, 7145, 7163, 7171, 7187, 7318, 7319], false),
      w_mar_hist: new hpost.FilteredDefactoWrapper(defacto_idx, global_excl_sids, [2219, 2511, 2803, 3387, 4118, 4320, 4785], false),
      w_mar_prot_es: new hpost.FilteredDefactoWrapper(defacto_idx, global_excl_sids, [6939, 4785], false),
      w_mar_prot_fr: new hpost.FilteredDefactoWrapper(defacto_idx, global_excl_sids, [4785, 6914, 6931], false),
      w_mrt_hist: new hpost.FilteredDefactoWrapper(defacto_idx, global_excl_sids, [4607, 5297, 6748, 4653, 4846, 6149, 4320], false),
      w_no_ott: new hpost.FilteredDefactoWrapper(defacto_idx, no_ott_excl, null, false),
      w_ott_lev_hej: new hpost.FilteredDefactoWrapper(defacto_idx, global_excl_sids, [4090, 5844], false),
      w_ott_only: new hpost.FilteredDefactoWrapper(defacto_idx, global_excl_sids, [4090], false),
      w_ott_strict: new hpost.FilteredDefactoWrapper(defacto_idx, global_excl_sids, [4090, 4634, 4328, 4429, 5190], false),
      w_pse_a1: new hpost.FilteredDefactoWrapper(defacto_idx, global_excl_sids, null, true),
      w_qajar_iran: new hpost.FilteredDefactoWrapper(defacto_idx, global_excl_sids, [5578, 5286, 5329, 7109], false),
      w_saf_only: new hpost.FilteredDefactoWrapper(defacto_idx, global_excl_sids, [3720, 4186, 4281, 5179, 5286, 5329, 5336, 5342, 5387, 5833], false),
      w_sdn_mahdist: new hpost.FilteredDefactoWrapper(defacto_idx, global_excl_sids, [6652], false),
      w_tc_1918: new hpost.FilteredDefactoWrapper(defacto_idx, global_excl_sids, [7023, 7024, 7025, 7026, 7094, 7106, 7123, 7126, 7131], false)
    };
  };

  /**
   * Runs full HANDBOOK vector extraction, sovereignty resolution, and shard writing.
   * @alias extract_handbook.runExtract
   *
   * @returns {Promise<string>} Path to written HANDBOOK shard JSONL
   */
  let runExtract = async function () {
    //Declare local instance variables
    let t0 = Date.now();
    await GeosFramework.initGeos();
    console.log("[extract_handbook] Loading DefactoIndex, domain, and endonym tables...");

    let defacto_idx = await lib.DefactoIndex.load();
    let hb_tbls = hu.getHandbookTables();
    let modern_allow_map = hb_tbls.modern_allow_map || {};
    let clip_defacto_prefixes = hb_tbls.clip_defacto_prefixes || [];

    let domain = await hu.loadHandbookDomain();
    let meta = domain.meta;
    let hb_union = domain.hb_union;
    let esh_geom = domain.esh_geom;
    let afg_geom = domain.afg_geom;

    let endo = new he.EndonymResolver(meta);
    await endo.init();
    let gb1 = await hm12.loadModernAdm1Base(hb_union, esh_geom);
    let crk_map = meta.cross_region_keys || {};

    let entity_store = {};

    //Function body
    await ham.extractEgyptNomes(entity_store, hb_union, meta);
    await ham.extractAchaemenidAndSeleucid(entity_store, hb_union, meta, crk_map);
    await ham.extractRomanAndByzantine(entity_store, hb_union, meta, crk_map, gb1);
    await ham.extractIslamicAndMamluk(entity_store, hb_union, meta, gb1);
    await hes.extractEgyptAndSudan(entity_store, meta, gb1, endo);
    await hott.extractOttomanEmpire(entity_store, hb_union, meta, crk_map, gb1);
    await hmem.extractMenaEarlyModern(entity_store, hb_union, meta, crk_map, gb1, endo);
    await hemi.extractEarlyModern(entity_store, hb_union, meta, crk_map, gb1);
    await hemi.extractInterwarAndSoviet(entity_store, hb_union, meta, gb1);
    await hm12.extractModernAdm1Lineage(entity_store, hb_union, esh_geom, meta, endo, gb1);
    console.log(`[extract_handbook] Pre-ADM2 entities=${Object.keys(entity_store).length} (${((Date.now() - t0)/1000.0).toFixed(1)}s)`);

    await hm12.extractModernAdm2(entity_store, hb_union, esh_geom, meta, endo, gb1);
    console.log(`[extract_handbook] Post-ADM2 entities=${Object.keys(entity_store).length} (${((Date.now() - t0)/1000.0).toFixed(1)}s)`);

    await hm3.extractModernAdm3(entity_store, hb_union, esh_geom, meta, endo, gb1);
    console.log(`[extract_handbook] Post-ADM3 entities=${Object.keys(entity_store).length} (${((Date.now() - t0)/1000.0).toFixed(1)}s)`);

    let all_uids = Object.keys(entity_store).sort();
    let total_raw = all_uids.length;
    console.log(`[extract_handbook] Built ${total_raw} raw entities; resolving against DefactoIndex...`);

    let wrappers = buildHandbookWrappers(defacto_idx, modern_allow_map);
    let nicethi_shared = await hpost.loadNicethiShared();
    let hb_union_org = (await hu.smoothOrganicGeom(hb_union, 0.20, 0.05)) || hb_union;
    let afg_geom_org = afg_geom ? ((await hu.smoothOrganicGeom(afg_geom, 0.20, 0.05)) || afg_geom) : null;
    let post_ctx = {
      afg_geom_org: afg_geom_org,
      defacto_idx: defacto_idx,
      hb_union_org: hb_union_org,
      nicethi_shared: nicethi_shared
    };

    let records = [];
    let excluded = [];

    for (let i = 0; i < total_raw; i++) {
      let idx_u = i + 1;
      let uid = all_uids[i];
      let rec = entity_store[uid];
      delete entity_store[uid];

      let w_idx = selectWrapperForUid(uid, wrappers);
      let t_ent0 = Date.now();
      let [tl, excl_reason] = await sc.resolveTimelineWithDefacto(
        rec.intervals,
        w_idx,
        rec.is_island,
        rec.allow_remote_polity,
        true
      );
      let t_res = (Date.now() - t_ent0)/1000.0;
      let t_clip = 0.0;

      if (
        tl
        && tl.length > 0
        && !uid.startsWith("HB_EGY_KHED_A2_")
        && !uid.startsWith("HB_EGY_KHED_A3_")
        && !uid.startsWith("HB_OTT_KAZA_")
        && clip_defacto_prefixes.some(function (p) { return uid.startsWith(p); })
      ) {
        let tc0 = Date.now();
        tl = await hpost.clipTlToDefacto(tl, rec.is_island, uid, post_ctx);
        t_clip = (Date.now() - tc0)/1000.0;
      }
      if (t_res + t_clip > 2.0) {
        console.log(`[slow_entity] ${uid}: resolve=${t_res.toFixed(1)}s clip=${t_clip.toFixed(1)}s`);
      }
      if (idx_u%500 === 0 || idx_u === total_raw) {
        console.log(`[extract_handbook] Resolved ${idx_u}/${total_raw} (${((Date.now() - t0)/1000.0).toFixed(1)}s)...`);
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
        region: "HANDBOOK",
        timeline: tl
      };
      if (rec.cross_region_key) out_rec.cross_region_key = rec.cross_region_key;
      records.push(out_rec);
    }

    records = await hpost.enforceL1Disjointness(records, excluded, 1);
    await hpost.fillHistoricalEpochGaps(records, post_ctx);
    records = await hpost.enforceL1Disjointness(records, excluded, 1);
    await hpost.deAxisAlignHistoricalRuns(records);
    records = await hpost.enforceL1Disjointness(records, excluded, 2);

    let shard_path = sc.writeShardJsonl("HANDBOOK", records, excluded);
    console.log(
      `[extract_handbook] Done in ${((Date.now() - t0)/1000.0).toFixed(1)}s -> ${shard_path} `
      + `(kept=${records.length}, excluded=${excluded.length})`
    );

    //Return statement
    return shard_path;
  };

  /**
   * Entrypoint wrapper guarded by `ResourceGuard`.
   * @alias extract_handbook.main
   *
   * @returns {Promise<string>}
   */
  let main = async function () {
    let guard = new ResourceGuard("extract_handbook");
    guard.enter();
    try {
      //Return statement
      return await runExtract();
    } finally {
      guard.exit();
    }
  };

  let extract_handbook = {
    buildHandbookWrappers: buildHandbookWrappers,
    main: main,
    runExtract: runExtract,
    selectWrapperForUid: selectWrapperForUid
  };

  if (typeof global !== "undefined") global.extract_handbook = extract_handbook;
  if (typeof module !== "undefined" && module.exports) module.exports = extract_handbook;

  if (require.main === module) {
    main().catch(function (err) {
      console.error(err);
      process.exit(1);
    });
  }
}
