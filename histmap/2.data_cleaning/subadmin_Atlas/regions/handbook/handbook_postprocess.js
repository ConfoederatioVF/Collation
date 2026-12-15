//Import modules
let fs = require("node:fs");
let path = require("node:path");
let lib = require(path.join(__dirname, "..", "region_extractor_lib.js"));
let hu = require(path.join(__dirname, "handbook_utils.js"));

//Initialise constants
let GeosFramework = lib.GeosFramework;
let sc = lib.sc;
let uf_time = lib.uf_time;

let TS_OSLO_1994 = uf_time.dateToTs(1994, 5, 4);

//Initialise functions
{
  /**
   * Filters `(Military Occupation)`, insurgent, and cross-border sliver polities during sovereignty lookup.
   */
  class FilteredDefactoWrapper {
    /**
     * @param {Object} arg0_base
     * @param {Iterable<number>} arg1_exclude_sids
     * @param {Iterable<number>|null} [arg2_allow_sids=null]
     * @param {boolean} [arg3_allow_pse_a1=false]
     */
    constructor (arg0_base, arg1_exclude_sids, arg2_allow_sids, arg3_allow_pse_a1) {
      this._base = arg0_base;
      this._excl = new Set(Array.from(arg1_exclude_sids || []).map(Number));
      this._allow = (arg2_allow_sids !== undefined && arg2_allow_sids !== null)
        ? new Set(Array.from(arg2_allow_sids).map(Number))
        : null;
      this._all_pol_sids = new Set((arg0_base.polities || []).map(function (p) { return parseInt(p.state_id, 10); }));
      this._allow_pse_a1 = Boolean(arg3_allow_pse_a1);
    }

    /**
     * Delegates polity metadata lookup to underlying `DefactoIndex`.
     * @alias FilteredDefactoWrapper.getPolityInfo
     */
    getPolityInfo (arg0_sid) {
      //Return statement
      return this._base.getPolityInfo(arg0_sid);
    }

    /**
     * Delegates Admin-0 duplicate detection to underlying `DefactoIndex`.
     * @alias FilteredDefactoWrapper.checkSovereignDuplicate
     */
    async checkSovereignDuplicate (arg0_geom, arg1_ts, arg2_iou) {
      //Return statement
      return this._base.checkSovereignDuplicate(arg0_geom, arg1_ts, arg2_iou);
    }

    /**
     * Delegates active candidate queries to underlying `DefactoIndex`.
     * @alias FilteredDefactoWrapper.queryActiveCandidates
     */
    queryActiveCandidates (arg0_geom, arg1_ts, arg2_buf_deg) {
      //Return statement
      return this._base.queryActiveCandidates(arg0_geom, arg1_ts, arg2_buf_deg);
    }

    /**
     * Expands sovereignty transitions with configured allow/exclude filters.
     * @alias FilteredDefactoWrapper.expandSovereigntyTransitions
     */
    async expandSovereigntyTransitions (
      arg0_geom,
      arg1_t_start,
      arg2_t_end,
      arg3_is_island,
      arg4_allow_remote,
      arg5_exclude_state_ids
    ) {
      let excl = new Set();
      if (this._allow_pse_a1) {
        let allowed = (parseInt(arg1_t_start, 10) < TS_OSLO_1994) ? new Set([7350, 7356]) : new Set([7695, 7742]);
        for (let s of this._all_pol_sids) {
          if (!allowed.has(s)) excl.add(s);
        }
      } else if (this._allow !== null) {
        for (let s of this._all_pol_sids) {
          if (!this._allow.has(s)) excl.add(s);
        }
      } else {
        for (let s of this._excl) excl.add(s);
      }
      if (arg5_exclude_state_ids) {
        for (let s of arg5_exclude_state_ids) excl.add(parseInt(s, 10));
      }

      //Return statement
      return this._base.expandSovereigntyTransitions(
        arg0_geom,
        arg1_t_start,
        arg2_t_end,
        Boolean(arg3_is_island),
        Boolean(arg4_allow_remote),
        excl
      );
    }
  }

  /**
   * Reads `NICETHI.jsonl` intervals for shared North/West African sovereign polities.
   * @alias handbook_postprocess.loadNicethiShared
   */
  let loadNicethiShared = async function () {
    let nic_path = path.join(sc.SHARDS_DIR, "NICETHI.jsonl");
    let nicethi_shared = [];
    if (!fs.existsSync(nic_path)) return nicethi_shared;

    let shared_sids = new Set([2511, 2803, 4320, 4785, 4607]);
    let inf_ts_nic = uf_time.dateToTs(2026, 1, 2);
    let lines = fs.readFileSync(nic_path, "utf8").split(/\r?\n/);

    for (let i = 0; i < lines.length; i++) {
      let ns = lines[i].trim();
      if (!ns) continue;
      let nrec = JSON.parse(ns);
      let ntl = nrec.timeline || [];
      if (!ntl.some(function (e) { return shared_sids.has(parseInt(e.state_id !== undefined ? e.state_id : -1, 10)); })) {
        continue;
      }
      let last_ng = null;
      for (let idx_n = 0; idx_n < ntl.length; idx_n++) {
        let nev = ntl[idx_n];
        if ((nev.geom === undefined || nev.geom === null) && nev.state_id === undefined) {
          last_ng = null;
          continue;
        }
        let ngf = nev.geom;
        let ng = (ngf === "SAME") ? last_ng : ((ngf && typeof ngf === "object") ? await lib.repairGeom(ngf) : null);
        last_ng = ng;
        let nsid = parseInt(nev.state_id !== undefined ? nev.state_id : -1, 10);
        if (ng && shared_sids.has(nsid)) {
          let nt0 = parseInt(nev.ts, 10);
          let nt1 = (idx_n + 1 < ntl.length) ? parseInt(ntl[idx_n + 1].ts, 10) : inf_ts_nic;
          if (nt1 > nt0) nicethi_shared.push([nt0, nt1, nsid, ng]);
        }
      }
    }

    //Return statement
    return nicethi_shared;
  };

  /**
   * Clips coarse/historical timeline geometries to their owning `state_id` polygon and enforces macro-region boundaries.
   * @alias handbook_postprocess.clipTlToDefacto
   */
  let clipTlToDefacto = async function (arg0_tl, arg1_is_island, arg2_uid, arg3_ctx) {
    let tl = arg0_tl || [];
    let is_island = Boolean(arg1_is_island);
    let uid = String(arg2_uid || "");
    let { afg_geom_org, defacto_idx, hb_union_org, nicethi_shared } = arg3_ctx;

    let out_tl = [];
    let last_raw_g = null;
    let last_out_gj = null;
    let is_maghreb_clip = ["HB_MAR_HIST_", "HB_MRT_HIST_", "HB_OTT_ALG_", "HB_ESH_HIST_"].some(function (p) { return uid.startsWith(p); });
    let is_khedive_horn_seam = uid.startsWith("HB_SDN_KHED_") || uid.startsWith("HB_SDN_MH_");
    let is_nic_seam = uid.startsWith("HB_MAR_HIST_") || uid.startsWith("HB_MRT_HIST_");
    let is_strict_em_clip = is_maghreb_clip || [
      "HB_EGY_KHED_", "HB_SDN_KHED_", "HB_SDN_MH_", "HB_OTT_EOTT_", "HB_OTT1609_",
      "HB_OTT1795_", "HB_OTT1900_", "HB_OTT_YEM_", "HB_OTT_BITLIS", "HB_OTT_IZMIT",
      "HB_OTT_MLEB", "HB_DZA_FR_", "HB_DZA_TRANS_", "HB_LBY_3P_", "HB_LBY_KAR_",
      "HB_TC_1918_", "HB_TC_HIST_", "HB_IMP", "HB_MAND_SYRLBN_", "HB_LEV_1918_",
      "HB_QAJAR_", "HB_SAF_", "HB_AFSH_", "HB_SAU_PRE_", "HB_SAU_ASIR_",
      "HB_YEM_PRE_", "HB_OMN_PRE_", "HB_QAT_PRE", "HB_BHR_PRE", "HB_MRT_IW_"
    ].some(function (p) { return uid.startsWith(p); });
    let min_keep_km2 = uid.startsWith("HB_EGY_KHED_") ? 1.0 : 20.0;
    let organic_prefixes = [
      "HB_CAL_", "HB_TIMAQ_", "HB_SAF_", "HB_MAM_", "HB_AFNE_", "HB_SDN_FUNJ_",
      "HB_LBY_MED_", "HB_MAR_HIST_", "HB_MRT_HIST_", "HB_ARA_", "HB_SAU_PRE_", "HB_OMN_PRE_"
    ];
    let need_organic = organic_prefixes.some(function (p) { return uid.startsWith(p); });
    let def_end_ts = uf_time.dateToTs(2026, 1, 1);

    for (let idx_ev = 0; idx_ev < tl.length; idx_ev++) {
      let ev = Object.assign({}, tl[idx_ev]);
      if ((ev.geom === undefined || ev.geom === null) && ev.state_id === undefined) {
        if (out_tl.length > 0 && out_tl[out_tl.length - 1].geom !== undefined && out_tl[out_tl.length - 1].geom !== null) {
          out_tl.push(ev);
        }
        last_raw_g = null;
        last_out_gj = null;
        continue;
      }
      let raw_field = ev.geom;
      let cur_g = null;
      if (raw_field === "SAME") cur_g = last_raw_g;
      else if (raw_field && typeof raw_field === "object") cur_g = await lib.repairGeom(raw_field);
      if (!cur_g) {
        out_tl.push(ev);
        continue;
      }
      last_raw_g = cur_g;
      if (is_island) {
        out_tl.push(ev);
        continue;
      }

      let sid = parseInt(ev.state_id, 10);
      let ts0 = parseInt(ev.ts, 10);
      let ts1 = (idx_ev + 1 < tl.length) ? parseInt(tl[idx_ev + 1].ts, 10) : def_end_ts;
      let ts_samples = Array.from(new Set([
        ts0,
        (ts1 - ts0 > 400*1440) ? Math.min(ts1 - 1440, ts0 + 380*1440) : ts0,
        (ts1 - ts0 > 600*1440) ? Math.min(ts1 - 1440, ts0 + 548*1440) : ts0,
        Math.floor((ts0 + Math.min(ts1, ts0 + 60*365*1440))/2)
      ])).sort(function (a, b) { return a - b; });

      let bb = GeosFramework.bounds(cur_g);
      let env = bb ? GeosFramework.makeBox(bb[0] - 0.02, bb[1] - 0.02, bb[2] + 0.02, bb[3] + 0.02) : null;
      let pol_parts = [];
      let seen_gidxs = new Set();
      for (let ti = 0; ti < ts_samples.length; ti++) {
        let cands = defacto_idx.queryActiveCandidates(cur_g, ts_samples[ti], 0.0);
        for (let ci = 0; ci < cands.length; ci++) {
          let [iv_d, poly, g_idx] = cands[ci];
          if (parseInt(iv_d.state_id, 10) !== sid) continue;
          if (seen_gidxs.has(g_idx)) continue;
          seen_gidxs.add(g_idx);
          if (await GeosFramework.intersects(cur_g, poly)) {
            let part = env ? await GeosFramework.intersection(poly, env) : poly;
            if (part) pol_parts.push(part);
          }
        }
      }

      let clipped = cur_g;
      if (pol_parts.length > 0) {
        let pol_u = await hu.uUnion(pol_parts);
        clipped = pol_u ? await lib.clipGeom(cur_g, pol_u) : null;
      }
      if (clipped && afg_geom_org && !is_khedive_horn_seam && (await GeosFramework.intersects(clipped, afg_geom_org))) {
        clipped = await hu.safeDiff(clipped, afg_geom_org);
      }
      if (clipped && is_maghreb_clip && hb_union_org) {
        clipped = await lib.clipGeom(clipped, hb_union_org);
      }
      if (clipped && is_nic_seam && nicethi_shared.length > 0) {
        let nic_parts = [];
        for (let ni = 0; ni < nicethi_shared.length; ni++) {
          let [nt0, nt1, nsid, ng] = nicethi_shared[ni];
          if (nsid === sid && nt0 < ts1 && ts0 < nt1 && (await GeosFramework.intersects(clipped, ng))) {
            nic_parts.push(ng);
          }
        }
        if (nic_parts.length > 0) {
          let nic_u = await hu.uUnion(nic_parts);
          if (nic_u) clipped = await hu.safeDiff(clipped, nic_u);
        }
      }
      if (clipped && need_organic) clipped = (await hu.smoothOrganicGeom(clipped, 0.20, 0.05)) || clipped;

      if (!clipped || (await lib.approxKm2(clipped)) < min_keep_km2) {
        if (is_strict_em_clip) {
          if (out_tl.length > 0 && out_tl[out_tl.length - 1].geom !== undefined && out_tl[out_tl.length - 1].geom !== null) {
            out_tl.push({ geom: null, ts: ts0 });
          }
          last_out_gj = null;
          continue;
        }
        clipped = cur_g;
      }

      let gj_out = sc.geomToCleanGeojson(clipped, 4);
      if (!gj_out) gj_out = (raw_field && typeof raw_field === "object") ? raw_field : sc.geomToCleanGeojson(cur_g, 4);
      let gj_str = JSON.stringify(gj_out);
      ev.geom = (last_out_gj === null || gj_str !== last_out_gj) ? gj_out : "SAME";
      last_out_gj = gj_str;
      out_tl.push(ev);
    }

    if (!out_tl.some(function (e) { return e.geom !== undefined && e.geom !== null; })) return [];
    //Return statement
    return out_tl;
  };

  /**
   * Returns deterministic authority rank for ADM1/ADM2 polygons during pairwise disjointness clipping.
   * @alias handbook_postprocess.l1Priority
   */
  let l1Priority = function (arg0_uid) {
    let u = arg0_uid;
    let sw = function (prefixes) {
      return prefixes.some(function (p) { return u.startsWith(p); });
    };
    if (u.startsWith("HB_EGY_A1_")) return 96;
    if (sw([
      "HB_IRN_A1_", "HB_SYR_A1_", "HB_TUR_A1_", "HB_SAU_A1_", "HB_YEM_A1_",
      "HB_OMN_A1_", "HB_ARE_A1_", "HB_QAT_A1_", "HB_BHR_A1_", "HB_KWT_A1_",
      "HB_JOR_A1_", "HB_LBN_A1_", "HB_ISR_", "HB_PSE_A1_", "HB_DZA_A1_",
      "HB_DZA58_", "HB_DZA_15W_", "HB_MAR_A1_", "HB_TUN_A1_", "HB_LBY_A1_",
      "HB_MRT_A1_", "HB_ESH_", "HB_GEO_A1_", "HB_ARM_A1_", "HB_AZE_A1_", "HB_CYP_",
      "HB_EGY_A2_"
    ])) return 95;
    if (sw(["HB_IRQ_A1_", "HB_IRQ19_"])) return 94;
    if (u.startsWith("HB_EGY_SEC_")) return 92;
    if (sw(["HB_EGY_KNG_"])) return 91;
    if (sw(["HB_LEV1896", "HB_LEV1843", "HB_MAND_", "HB_IMP", "HB_SOV_TC_", "HB_DZA_FR", "HB_DZA_TRANS", "HB_MAR_PROT_", "HB_OTT1900_24", "HB_TC_1918_", "HB_OTT_BITLIS", "HB_OTT_IZMIT", "HB_OTT_MLEB"])) return 90;
    if (u.startsWith("HB_SDN_DARF")) return 89;
    if (sw(["HB_SDN_A1_", "HB_SDN_SOU_", "HB_SDN_SS1_"])) return 88;
    if (u === "HB_SDN_NWF") return 86;
    if (sw(["HB_OTT1900_", "HB_OTT_YEM_", "HB_TUN_BEY_", "HB_ESH_HIST_"])) return 85;
    if (u.startsWith("HB_OTT_ALG_")) return 84;
    if (sw(["HB_EGY_KHED_", "HB_SDN_KHED_"])) return 83;
    if (sw(["HB_OTT1795_", "HB_OTT1609_", "HB_OTT_CYP_"])) return 82;
    if (u.startsWith("HB_EGY_MUD82_")) return 81;
    if (sw(["HB_EGY_MUD_", "HB_SDN_TE_", "HB_SDN_MH_", "HB_EGY_NOME_"])) return 80;
    if (sw(["HB_MAM_", "HB_BYZ1025_", "HB_BYZ780_", "HB_JUND_", "HB_SAF_", "HB_AFSH_"])) return 79;
    if (u.startsWith("HB_ANAT1300_") && u !== "HB_ANAT1300_18") return 79;
    if (sw(["HB_TIMAQ_", "HB_SARB_KHOR", "HB_TC_HIST_"])) return 78;
    if (u.startsWith("HB_EOTT_ANAT_") || u.startsWith("HB_OTT_EOTT_")) return 77;
    if (sw(["HB_ILK_", "HB_ROM_DIOC_"])) return 76;
    if (sw(["HB_ILKBR_", "HB_OTT_NUB_02"])) return 75;
    if (sw(["HB_QAJAR_", "HB_BYZ_D500_", "HB_ROM_D303_", "HB_ROM_BAR_", "HB_ROM_ND_"])) return 74;
    if (sw(["HB_ANAT1300_18", "HB_CAL_", "HB_GIL_MAZ", "HB_GEO_POSTILK", "HB_SHAM_MED_", "HB_ANAT_PRE_", "HB_CYP_VEN"])) return 73;
    if (sw(["HB_OTT_NUB_01", "HB_AFNE_", "HB_LBY_MED_TRP", "HB_LBY_MED_CYR"])) return 72;
    if (sw(["HB_SDN_FUNJ_", "HB_LBY_KAR_", "HB_LBY_MED_", "HB_TUN_HAF_", "HB_DZA_HAF_", "HB_DZA_ZAY_", "HB_MAR_HIST_"])) return 70;
    if (u.startsWith("HB_MRT_HIST_")) return 69;
    if (sw(["HB_OMN_PRE_00", "HB_OMN_PRE_01"])) return 70;
    if (sw(["HB_SAU_PRE_", "HB_SAU_IW_", "HB_YEM_PRE_", "HB_OMN_PRE_", "HB_MRT_IW_", "HB_KWT_PRE_", "HB_ARA_"])) return 68;
    if (u.startsWith("HB_ROM_OHM_")) return 65;
    //Return statement
    return 71;
  };

  let cleanDiffGeom = async function (arg0_geom) {
    let g = await lib.repairGeom(arg0_geom);
    if (!g) return null;
    if (g.type === "MultiPolygon") {
      let kept = [];
      for (let i = 0; i < g.coordinates.length; i++) {
        let p = { coordinates: g.coordinates[i], type: "Polygon" };
        if ((await lib.approxKm2(p)) >= 5.0) kept.push(p);
      }
      if (kept.length === 0) return null;
      g = await hu.uUnion(kept);
    }
    //Return statement
    return (g && (await lib.approxKm2(g)) >= 15.0) ? g : null;
  };

  /**
   * Eliminates same-level spatial overlaps across all epochs in strict authority order.
   * @alias handbook_postprocess.enforceL1Disjointness
   */
  let enforceL1Disjointness = async function (arg0_records, arg1_excluded, arg2_level) {
    let level = (arg2_level !== undefined) ? arg2_level : 1;
    let ts_2026 = uf_time.dateToTs(2026, 1, 1);
    let inf_ts = uf_time.dateToTs(2100, 1, 1);
    let l1_indices = [];
    for (let i = 0; i < arg0_records.length; i++) {
      if (parseInt(arg0_records[i].adm_level !== undefined ? arg0_records[i].adm_level : 1, 10) === level) {
        l1_indices.push(i);
      }
    }

    let parsed_spans = {};
    let all_spans = [];
    for (let i = 0; i < l1_indices.length; i++) {
      let rec_idx = l1_indices[i];
      let rec = arg0_records[rec_idx];
      let uid = rec.entity_uid;
      let prio = l1Priority(uid);
      let tl = rec.timeline || [];
      let spans = [];
      let last_g = null;
      for (let idx_ev = 0; idx_ev < tl.length; idx_ev++) {
        let ev = tl[idx_ev];
        if ((ev.geom === undefined || ev.geom === null) && ev.state_id === undefined) {
          last_g = null;
          continue;
        }
        let gf = ev.geom;
        let g = (gf === "SAME") ? last_g : ((gf && typeof gf === "object") ? await lib.repairGeom(gf) : null);
        if (!g) { last_g = null; continue; }
        last_g = g;
        let t0_ev = parseInt(ev.ts, 10);
        let t1_ev = (idx_ev + 1 < tl.length) ? parseInt(tl[idx_ev + 1].ts, 10) : inf_ts;
        if (t1_ev <= t0_ev) continue;
        let props = {};
        for (let [k, v] of Object.entries(ev)) {
          if (k !== "ts" && k !== "geom") props[k] = v;
        }
        spans.push([t0_ev, t1_ev, g, props]);
        all_spans.push([rec_idx, prio, uid, t0_ev, t1_ev, g]);
      }
      parsed_spans[rec_idx] = spans;
    }

    if (all_spans.length === 0) return arg0_records;
    let tree = GeosFramework.buildSpatialIndex(all_spans.map(function (s) { return GeosFramework.bounds(s[5]); }));
    let drop_set = new Set();
    let clipped_count = 0;

    for (let i = 0; i < l1_indices.length; i++) {
      let rec_idx = l1_indices[i];
      let rec = arg0_records[rec_idx];
      let uid = rec.entity_uid;
      let prio = l1Priority(uid);
      let new_spans = [];
      let rec_modified = false;

      for (let si = 0; si < parsed_spans[rec_idx].length; si++) {
        let [t0_a, t1_a, g_a, props_a] = parsed_spans[rec_idx][si];
        let bb = GeosFramework.bounds(g_a);
        let blockers = [];
        if (bb) {
          let cands = tree.search(bb[0], bb[1], bb[2], bb[3]);
          for (let ci = 0; ci < cands.length; ci++) {
            let [r_b, prio_b, uid_b, t0_b, t1_b, g_b] = all_spans[cands[ci]];
            if (r_b === rec_idx) continue;
            if (prio_b < prio || (prio_b === prio && uid_b <= uid)) continue;
            if (!(t0_b < t1_a && t0_a < t1_b)) continue;
            if (await GeosFramework.intersects(g_a, g_b)) {
              blockers.push([Math.max(t0_a, t0_b), Math.min(t1_a, t1_b), g_b]);
            }
          }
        }
        if (blockers.length === 0) {
          new_spans.push([t0_a, t1_a, g_a, props_a]);
          continue;
        }
        let blk_all = await hu.uUnion(blockers.map(function (b) { return b[2]; }));
        let inter_all = blk_all ? await lib.clipGeom(g_a, blk_all) : null;
        if (!inter_all || (await lib.approxKm2(inter_all)) <= 1.0) {
          new_spans.push([t0_a, t1_a, g_a, props_a]);
          continue;
        }
        let pt_set = new Set([t0_a, t1_a]);
        for (let bi = 0; bi < blockers.length; bi++) {
          pt_set.add(blockers[bi][0]);
          pt_set.add(blockers[bi][1]);
        }
        let pts = Array.from(pt_set).sort(function (a, b) { return a - b; });
        for (let pi = 0; pi < pts.length - 1; pi++) {
          let s0 = pts[pi];
          let s1 = pts[pi + 1];
          if (s1 <= s0) continue;
          let act_blks = blockers.filter(function (b) { return b[0] <= s0 && s1 <= b[1]; }).map(function (b) { return b[2]; });
          if (act_blks.length === 0) {
            new_spans.push([s0, s1, g_a, props_a]);
            continue;
          }
          let blk_u = await hu.uUnion(act_blks);
          let inter_sub = blk_u ? await lib.clipGeom(g_a, blk_u) : null;
          if (!inter_sub || (await lib.approxKm2(inter_sub)) <= 1.0) {
            new_spans.push([s0, s1, g_a, props_a]);
            continue;
          }
          let diff_raw = await GeosFramework.difference(g_a, blk_u);
          let rem = diff_raw ? await cleanDiffGeom(diff_raw) : null;
          rec_modified = true;
          if (rem) new_spans.push([s0, s1, rem, props_a]);
        }
      }

      if (!rec_modified) continue;
      clipped_count++;
      let merged_spans = [];
      for (let si = 0; si < new_spans.length; si++) {
        let [s0, s1, g, props] = new_spans[si];
        let gj = sc.geomToCleanGeojson(g, 4);
        if (!gj) continue;
        let gj_str = JSON.stringify(gj);
        let props_str = JSON.stringify(props);
        let prev = merged_spans.length > 0 ? merged_spans[merged_spans.length - 1] : null;
        if (prev && prev[1] === s0 && prev[5] === props_str && prev[6] === gj_str) {
          prev[1] = s1;
          prev[2] = g;
        } else {
          merged_spans.push([s0, s1, g, props, gj, props_str, gj_str]);
        }
      }

      if (merged_spans.length === 0) {
        drop_set.add(rec_idx);
        arg1_excluded.push({ entity_uid: uid, reason: "subsumed_by_higher_priority_l1" });
        continue;
      }

      let out_tl = [];
      let prev_s1 = null;
      let last_gj_str = null;
      for (let si = 0; si < merged_spans.length; si++) {
        let [s0, s1, , props, gj, , gj_str] = merged_spans[si];
        if (prev_s1 !== null && s0 > prev_s1) {
          out_tl.push({ geom: null, ts: parseInt(prev_s1, 10) });
          last_gj_str = null;
        }
        let ev_out = Object.assign({
          geom: (last_gj_str !== null && gj_str === last_gj_str) ? "SAME" : gj,
          ts: parseInt(s0, 10)
        }, props);
        out_tl.push(ev_out);
        last_gj_str = gj_str;
        prev_s1 = s1;
      }
      if (prev_s1 !== null && prev_s1 < ts_2026) {
        out_tl.push({ geom: null, ts: parseInt(prev_s1, 10) });
      }
      rec.timeline = out_tl;
    }

    console.log(`[extract_handbook] L${level} disjointness clipped=${clipped_count}, subsumed=${drop_set.size}`);
    let kept_out = [];
    for (let i = 0; i < arg0_records.length; i++) {
      if (!drop_set.has(i)) kept_out.push(arg0_records[i]);
    }
    //Return statement
    return kept_out;
  };

  /**
   * Expands historical L1 province polygons into uncovered interior/frontier slivers of active `atlas_defacto` polities.
   * @alias handbook_postprocess.fillHistoricalEpochGaps
   */
  let fillHistoricalEpochGaps = async function (arg0_records, arg1_ctx) {
    let { afg_geom_org, defacto_idx, hb_union_org } = arg1_ctx;
    let gap_prefixes = [
      "HB_CAL_", "HB_ILK_", "HB_TIMAQ_", "HB_SAF_", "HB_MAM_", "HB_AFNE_",
      "HB_SDN_FUNJ_", "HB_LBY_MED_", "HB_LBY_KAR_", "HB_MAR_HIST_", "HB_MRT_HIST_",
      "HB_ARA_", "HB_SAU_PRE_", "HB_OMN_PRE_", "HB_YEM_PRE_"
    ];
    let probe_yrs = [1000, 1100, 1200, 1300, 1400, 1500, 1600, 1700, 1800, 1900];
    let fixed_cnt = 0;

    for (let pi = 0; pi < probe_yrs.length; pi++) {
      let yts = uf_time.dateToTs(probe_yrs[pi], 7, 1);
      let act = [];
      for (let r_idx = 0; r_idx < arg0_records.length; r_idx++) {
        let rec = arg0_records[r_idx];
        if (parseInt(rec.adm_level !== undefined ? rec.adm_level : 1, 10) !== 1) continue;
        let cur = null;
        let gj = null;
        let ev_idx = -1;
        let tl = rec.timeline || [];
        for (let ei = 0; ei < tl.length; ei++) {
          let ev = tl[ei];
          if (parseInt(ev.ts, 10) > yts) break;
          if (ev.geom === undefined || ev.geom === null) {
            cur = null;
          } else {
            cur = ev;
            if (ev.geom !== "SAME") { gj = ev.geom; ev_idx = ei; }
          }
        }
        if (cur && gj && typeof gj === "object") {
          let sg = await lib.repairGeom(gj);
          if (sg) act.push([r_idx, rec.entity_uid, parseInt(cur.state_id, 10), ev_idx, sg]);
        }
      }
      if (act.length === 0) continue;
      let tree_l1 = GeosFramework.buildSpatialIndex(act.map(function (a) { return GeosFramework.bounds(a[4]); }));

      for (let ai = 0; ai < act.length; ai++) {
        let [r_idx, uid, , ev_idx, sg] = act[ai];
        if (!gap_prefixes.some(function (p) { return uid.startsWith(p); })) continue;
        let gj_cur = arg0_records[r_idx].timeline[ev_idx].geom;
        let uncov_pts = [];
        let rings = lib.iterOuterRings(gj_cur);
        for (let ri = 0; ri < rings.length; ri++) {
          let ring = rings[ri];
          let runs = lib.findStraightRuns(ring, 0.52);
          if (runs.length === 0) continue;
          let sarea = lib.ringSignedArea(ring);
          for (let rni = 0; rni < runs.length; rni++) {
            let [x0, y0, x1, y1, seg_l] = runs[rni];
            let dx = (x1 - x0)/seg_l;
            let dy = (y1 - y0)/seg_l;
            let nx = (sarea >= 0.0) ? dy : -dy;
            let ny = (sarea >= 0.0) ? -dx : dx;
            for (let frac of [0.25, 0.5, 0.75]) {
              let px = x0 + frac*(x1 - x0) + 0.08*nx;
              let py = y0 + frac*(y1 - y0) + 0.08*ny;
              let pt_box = GeosFramework.makeBox(px, py, px, py);
              let hit_def = false;
              let dcands = defacto_idx.queryActiveCandidates(pt_box, yts, 0.0);
              for (let dci = 0; dci < dcands.length; dci++) {
                if (lib.pointInGeojson(px, py, dcands[dci][1])) { hit_def = true; break; }
              }
              if (hit_def) {
                let hits_l1 = tree_l1.search(px, py, px, py);
                let cov = false;
                for (let hi = 0; hi < hits_l1.length; hi++) {
                  if (lib.pointInGeojson(px, py, act[hits_l1[hi]][4])) { cov = true; break; }
                }
                if (!cov) uncov_pts.push([px, py]);
              }
            }
          }
        }
        if (uncov_pts.length === 0) continue;

        let grow = await GeosFramework.buffer(sg, 0.65, 16);
        if (!grow) continue;
        let dcands_grow = defacto_idx.queryActiveCandidates(grow, yts, 0.0);
        let def_parts = [];
        for (let dci = 0; dci < dcands_grow.length; dci++) {
          let dp = dcands_grow[dci][1];
          if (await GeosFramework.intersects(dp, grow)) {
            let inter = await GeosFramework.intersection(dp, grow);
            if (inter) def_parts.push(inter);
          }
        }
        let def_u = await hu.uUnion(def_parts);
        if (!def_u) continue;
        if (afg_geom_org && (await GeosFramework.intersects(def_u, afg_geom_org))) {
          def_u = await hu.safeDiff(def_u, afg_geom_org);
        }
        if (def_u && (uid.startsWith("HB_MAR_HIST_") || uid.startsWith("HB_MRT_HIST_")) && hb_union_org) {
          def_u = await lib.clipGeom(def_u, hb_union_org);
        }
        let grow_bb = GeosFramework.bounds(grow);
        if (grow_bb && def_u) {
          let other_gs = [];
          let o_hits = tree_l1.search(grow_bb[0], grow_bb[1], grow_bb[2], grow_bb[3]);
          for (let oi = 0; oi < o_hits.length; oi++) {
            if (act[o_hits[oi]][0] !== r_idx) other_gs.push(act[o_hits[oi]][4]);
          }
          let other_u = await hu.uUnion(other_gs);
          if (other_u) def_u = await hu.safeDiff(def_u, other_u);
        }
        let merged = def_u ? await hu.uUnion([sg, def_u]) : sg;
        merged = (await hu.smoothOrganicGeom(merged, 0.18, 0.06)) || merged;
        if (merged) {
          let new_gj = sc.geomToCleanGeojson(merged, 4);
          if (new_gj) {
            arg0_records[r_idx].timeline[ev_idx].geom = new_gj;
            fixed_cnt++;
          }
        }
      }
    }
    console.log(`[extract_handbook] Historical epoch cutoff gap fills applied: ${fixed_cnt}`);
  };

  /**
   * Breaks residual axis-aligned frame/cutoff runs `>= 0.42 deg` on pre-1890 L1 polygons strictly inward.
   * @alias handbook_postprocess.deAxisAlignHistoricalRuns
   */
  let deAxisAlignHistoricalRuns = async function (arg0_records) {
    let ts_1890 = uf_time.dateToTs(1890, 1, 1);
    let perturbed = 0;

    let deAxisRing = function (arg_coords, arg_orig) {
      if (!arg_coords || arg_coords.length < 4) return [arg_coords, false];
      let runs = lib.findStraightRuns(arg_coords, 0.42);
      let hv_runs = runs.filter(function (r) { return r[5] === "H" || r[5] === "V"; });
      if (hv_runs.length === 0) return [arg_coords, false];
      let out_c = [];
      let changed = false;
      for (let i = 0; i < arg_coords.length - 1; i++) {
        let x0 = arg_coords[i][0];
        let y0 = arg_coords[i][1];
        let x1 = arg_coords[i + 1][0];
        let y1 = arg_coords[i + 1][1];
        out_c.push([x0, y0]);
        let dx = x1 - x0;
        let dy = y1 - y0;
        let seg_l = Math.hypot(dx, dy);
        let hit_run = null;
        for (let ri = 0; ri < hv_runs.length; ri++) {
          let [rx0, ry0, rx1, ry1, rl] = hv_runs[ri];
          let rdx = rx1 - rx0;
          let rdy = ry1 - ry0;
          let dist0 = Math.abs((x0 - rx0)*rdy - (y0 - ry0)*rdx)/rl;
          let dist1 = Math.abs((x1 - rx0)*rdy - (y1 - ry0)*rdx)/rl;
          if (dist0 < 0.03 && dist1 < 0.03) {
            let t0 = ((x0 - rx0)*rdx + (y0 - ry0)*rdy)/(rl*rl);
            let t1 = ((x1 - rx0)*rdx + (y1 - ry0)*rdy)/(rl*rl);
            if (-0.05 <= Math.min(t0, t1) && Math.max(t0, t1) <= 1.05) {
              hit_run = [rx0, ry0, rx1, ry1, rl];
              break;
            }
          }
        }
        if (hit_run) {
          let [rx0, ry0, rx1, ry1, rl] = hit_run;
          let nx = -(ry1 - ry0)/rl;
          let ny = (rx1 - rx0)/rl;
          let mx = 0.5*(x0 + x1);
          let my = 0.5*(y0 + y1);
          if (!lib.pointInGeojson(mx + 0.015*nx, my + 0.015*ny, arg_orig)) {
            nx = -nx;
            ny = -ny;
          }
          if (lib.pointInGeojson(mx + 0.015*nx, my + 0.015*ny, arg_orig)) {
            let nseg = (seg_l >= 0.14) ? Math.max(2, Math.ceil(seg_l/0.16)) : 1;
            if (nseg >= 2) {
              for (let k = 1; k < nseg; k++) {
                let tk = k/nseg;
                let amp = (k%2 === 1) ? 0.032 : 0.012;
                let cx = Number((x0 + tk*dx + amp*nx).toFixed(4));
                let cy = Number((y0 + tk*dy + amp*ny).toFixed(4));
                if (lib.pointInGeojson(cx, cy, arg_orig)) {
                  out_c.push([cx, cy]);
                  changed = true;
                }
              }
            } else if (i > 0) {
              let amp = (i%2 === 1) ? 0.030 : 0.008;
              let cx = Number((x0 + amp*nx).toFixed(4));
              let cy = Number((y0 + amp*ny).toFixed(4));
              if (lib.pointInGeojson(cx, cy, arg_orig)) {
                out_c[out_c.length - 1] = [cx, cy];
                changed = true;
              }
            }
          }
        }
      }
      out_c.push(out_c[0]);
      //Return statement
      return [out_c, changed];
    };

    let skip_deaxis_prefixes = [
      "HB_EGY_KHED_", "HB_SDN_KHED_"
    ];
    for (let r_i = 0; r_i < arg0_records.length; r_i++) {
      let rec = arg0_records[r_i];
      if (parseInt(rec.adm_level !== undefined ? rec.adm_level : 1, 10) !== 1) continue;
      if (skip_deaxis_prefixes.some(function (p) { return String(rec.entity_uid || "").startsWith(p); })) continue;
      let tl = rec.timeline || [];
      for (let ei = 0; ei < tl.length; ei++) {
        let ev = tl[ei];
        if (parseInt(ev.ts || 0, 10) >= ts_1890) continue;
        let gj = ev.geom;
        if (!gj || typeof gj !== "object") continue;
        let orig = await lib.repairGeom(gj);
        if (!orig) continue;
        let polys = (orig.type === "Polygon") ? [orig.coordinates] : ((orig.type === "MultiPolygon") ? orig.coordinates : []);
        let out_polys = [];
        let any_ch = false;
        for (let pi = 0; pi < polys.length; pi++) {
          let rings = polys[pi];
          let [ext, ch1] = deAxisRing(rings[0].map(function (c) { return [c[0], c[1]]; }), orig);
          let holes = [];
          let ch_h = false;
          for (let hi = 1; hi < rings.length; hi++) {
            let [hr, ch2] = deAxisRing(rings[hi].map(function (c) { return [c[0], c[1]]; }), orig);
            holes.push(hr);
            ch_h = ch_h || ch2;
          }
          if (ch1 || ch_h) any_ch = true;
          out_polys.push([ext].concat(holes));
        }
        if (any_ch) {
          let mg_raw = (out_polys.length > 1)
            ? { coordinates: out_polys, type: "MultiPolygon" }
            : { coordinates: out_polys[0], type: "Polygon" };
          let mg = await lib.clipGeom(mg_raw, orig);
          if (mg) {
            let ngj = sc.geomToCleanGeojson(mg, 4);
            if (ngj) { ev.geom = ngj; perturbed++; }
          }
        }
      }
    }
    console.log(`[extract_handbook] De-axis-aligned pre-1890 L1 cutoff geometries: ${perturbed}`);
  };

  let handbook_postprocess = {
    clipTlToDefacto: clipTlToDefacto,
    deAxisAlignHistoricalRuns: deAxisAlignHistoricalRuns,
    enforceL1Disjointness: enforceL1Disjointness,
    fillHistoricalEpochGaps: fillHistoricalEpochGaps,
    FilteredDefactoWrapper: FilteredDefactoWrapper,
    loadNicethiShared: loadNicethiShared
  };

  if (typeof global !== "undefined") global.handbook_postprocess = handbook_postprocess;
  if (typeof module !== "undefined" && module.exports) module.exports = handbook_postprocess;
}
