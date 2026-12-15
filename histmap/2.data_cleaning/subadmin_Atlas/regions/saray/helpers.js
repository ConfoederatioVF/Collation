//Import modules
let fs = require("node:fs");
let path = require("node:path");
let lib = require(path.resolve(__dirname, "../region_extractor_lib.js"));
let gu = require(path.resolve(__dirname, "./geom_utils.js"));
let st = require(path.resolve(__dirname, "./staging.js"));

//Initialise constants
let GeosFramework = lib.GeosFramework;
let L1StagingCollector = st.L1StagingCollector;
let HB_RAW = path.join(lib.SVEA_ROOT, "histmap", "1.data_raw", "population_regional", "HANDBOOK");
let HDX_AFG_ADM2_CSV = path.join(HB_RAW, "_shared", "censuses", "cache", "scraped_hdx_zenodo", "hdx_cod-ps-afg_afg_estimated_population_2027_dwg_202607_admin2.csv");
let JADE_RAW = path.join(lib.SVEA_ROOT, "histmap", "1.data_raw", "population_regional", "JADE");
let META_PATH = path.join(lib.SVEA_ROOT, "histmap", "2.data_cleaning", "subadmin_Atlas", "config", "regions", "saray_metadata.json5");
let POLARIS_RAW = path.join(lib.SVEA_ROOT, "histmap", "1.data_raw", "population_regional", "POLARIS");
let SARAY_RAW = path.join(lib.SVEA_ROOT, "histmap", "1.data_raw", "population_regional", "SARAY");
let sc = lib.sc;
let SHARED_GIS = path.join(lib.SVEA_ROOT, "histmap", "1.data_raw", "population_regional", "_shared", "gis_cache");
let TABLES = lib.loadRegionTables("saray");

//Initialise classes
{
  /**
   * Filters military occupation, insurgent, and optional out-of-scope polities.
   */
  class FilteredDefactoWrapper {
    /**
     * @param {Object} arg0_idx
     * @param {Set<number>|Array<number>} arg1_suppress_ids
     * @param {Set<number>|null} [arg2_all_ids=null]
     * @param {Set<number>|Array<number>|null} [arg3_allow_only=null]
     */
    constructor (arg0_idx, arg1_suppress_ids, arg2_all_ids, arg3_allow_only) {
      this._idx = arg0_idx;
      this._suppress = new Set(Array.from(arg1_suppress_ids || []).map(function (s) { return Math.trunc(s); }));
      if (!arg2_all_ids) {
        this._all_ids = new Set();
        let polities = arg0_idx.polities || [];
        for (let i = 0; i < polities.length; i++) {
          let rec = polities[i];
          let sid = Math.trunc(rec.state_id);
          this._all_ids.add(sid);
          let ct = String(rec.control_type || "").toLowerCase();
          let names = (rec.names || []).join(" ").toLowerCase();
          if (ct.includes("military occupation") || names.includes("military occupation")) this._suppress.add(sid);
        }
      } else {
        this._all_ids = arg2_all_ids;
      }
      this._effective_excl = new Set(this._suppress);
      if (arg3_allow_only !== undefined && arg3_allow_only !== null) {
        let allow_set = new Set(Array.from(arg3_allow_only).map(function (s) { return Math.trunc(s); }));
        for (let sid of this._all_ids) {
          if (!allow_set.has(sid)) this._effective_excl.add(sid);
        }
      }
      this.bboxes = arg0_idx.bboxes;
      this.geom_count = arg0_idx.geom_count;
      this.intervals = arg0_idx.intervals;
      this.polities = arg0_idx.polities;
    }

    /**
     * Delegates `checkSovereignDuplicate` to the underlying `DefactoIndex`.
     * @alias FilteredDefactoWrapper.checkSovereignDuplicate
     */
    async checkSovereignDuplicate (arg0_geom, arg1_ts, arg2_iou_thresh) {
      //Return statement
      return this._idx.checkSovereignDuplicate(arg0_geom, arg1_ts, arg2_iou_thresh);
    }

    /**
     * Delegates `expandSovereigntyTransitions` with suppressed/out-of-scope IDs excluded.
     * @alias FilteredDefactoWrapper.expandSovereigntyTransitions
     */
    async expandSovereigntyTransitions (arg0_geom, arg1_t_start, arg2_t_end, arg3_is_island, arg4_allow_remote, arg5_exclude_state_ids) {
      let excl = new Set(this._effective_excl);
      if (arg5_exclude_state_ids) {
        for (let s of arg5_exclude_state_ids) excl.add(Math.trunc(s));
      }
      //Return statement
      return this._idx.expandSovereigntyTransitions(arg0_geom, arg1_t_start, arg2_t_end, arg3_is_island, arg4_allow_remote, excl);
    }

    /**
     * Delegates `getGeom` to the underlying `DefactoIndex`.
     * @alias FilteredDefactoWrapper.getGeom
     */
    getGeom (arg0_idx) {
      //Return statement
      return this._idx.getGeom(arg0_idx);
    }

    /**
     * Delegates `getPolityInfo` to the underlying `DefactoIndex`.
     * @alias FilteredDefactoWrapper.getPolityInfo
     */
    getPolityInfo (arg0_sid) {
      //Return statement
      return this._idx.getPolityInfo(arg0_sid);
    }

    /**
     * Delegates `matchPolity` with suppressed/out-of-scope IDs excluded.
     * @alias FilteredDefactoWrapper.matchPolity
     */
    async matchPolity (arg0_geom, arg1_ts, arg2_is_island, arg3_allow_remote, arg4_exclude_state_ids) {
      let excl = new Set(this._effective_excl);
      if (arg4_exclude_state_ids) {
        for (let s of arg4_exclude_state_ids) excl.add(Math.trunc(s));
      }
      //Return statement
      return this._idx.matchPolity(arg0_geom, arg1_ts, arg2_is_island, arg3_allow_remote, excl);
    }

    /**
     * Delegates `queryActiveCandidates` to the underlying `DefactoIndex`.
     * @alias FilteredDefactoWrapper.queryActiveCandidates
     */
    queryActiveCandidates (arg0_geom, arg1_ts, arg2_buffer_deg) {
      //Return statement
      return this._idx.queryActiveCandidates(arg0_geom, arg1_ts, arg2_buffer_deg);
    }

    /**
     * Returns a lightweight scoped view restricted strictly to `arg0_allow_only` state_ids.
     * @alias FilteredDefactoWrapper.scoped
     */
    scoped (arg0_allow_only) {
      if (arg0_allow_only === undefined || arg0_allow_only === null) return this;
      //Return statement
      return new FilteredDefactoWrapper(this._idx, this._suppress, this._all_ids, arg0_allow_only);
    }
  }

  let saray_helpers = {
    FilteredDefactoWrapper,
    HB_RAW,
    HDX_AFG_ADM2_CSV,
    JADE_RAW,
    L1StagingCollector,
    META_PATH,
    POLARIS_RAW,
    SARAY_RAW,
    SHARED_GIS,
    TABLES,
    bufferMitre: gu.bufferMitre,
    curvedPoly: gu.curvedPoly,
    fillInteriorHoles: gu.fillInteriorHoles,
    geomAreaSync: gu.geomAreaSync,
    geomEquals: gu.geomEquals,
    softenStraightChords: gu.softenStraightChords,
    stripSlivers: gu.stripSlivers,
    voronoiDiagram: gu.voronoiDiagram,

    /**
     * Builds raw union, Aral-land-clipped union, and per-country geometries for SARAY.
     * @alias saray_helpers.buildSarayDomain
     */
    async buildSarayDomain (arg0_countries, arg1_df_idx) {
      let gj = lib.loadJson(path.join(SHARED_GIS, "ne_10m_admin_0_countries.geojson"));
      let c_geoms = {};
      let target = new Set(arg0_countries || []);
      let feats = gj.features || [];
      for (let i = 0; i < feats.length; i++) {
        let ft = feats[i];
        let nm = (ft.properties || {}).ADMIN || (ft.properties || {}).NAME;
        if (target.has(nm)) c_geoms[nm] = await sc.repairAndNormaliseGeom(ft.geometry);
      }
      if (c_geoms.Kazakhstan) c_geoms.Kazakhstan = await this.fillInteriorHoles(c_geoms.Kazakhstan);
      let aral_box = GeosFramework.makeBox(58.0, 43.3, 62.0, 46.8);
      let df_uzb20 = await this.polityUnionAt(arg1_df_idx, new Set([7660]), 2000);
      let df_kaz20 = await this.polityUnionAt(arg1_df_idx, new Set([7671]), 2000);
      if (c_geoms.Uzbekistan && df_uzb20) {
        let uzb_aral_water = await lib.diffGeom(aral_box, df_uzb20);
        if (uzb_aral_water) c_geoms.Uzbekistan = await sc.repairAndNormaliseGeom(await lib.diffGeom(c_geoms.Uzbekistan, uzb_aral_water));
      }
      let aral_land_union = await lib.uGeoms([df_uzb20, df_kaz20].filter(Boolean));
      let aral_water = aral_land_union ? (await lib.diffGeom(aral_box, aral_land_union)) : null;
      if (c_geoms.Kazakhstan && aral_water) {
        c_geoms.Kazakhstan = await sc.repairAndNormaliseGeom(await lib.diffGeom(c_geoms.Kazakhstan, aral_water));
      }
      let saray_union = await lib.uGeoms(Object.values(c_geoms).filter(Boolean));
      let saray_land = aral_water ? (await sc.repairAndNormaliseGeom(await lib.diffGeom(saray_union, aral_water))) : saray_union;
      //Return statement
      return [saray_union, saray_land, c_geoms];
    },

    /**
     * Cleans spacing and `-I-` hyphenation glitches in AFG district English names.
     * @alias saray_helpers.cleanAfgEn
     */
    cleanAfgEn (arg0_raw) {
      let s = String(arg0_raw || "").replace(/[\r\n]+/g, " ").replace(/\s+/g, " ").trim();
      s = s.replace(/-I-\s*/gi, "-e ").replace(/\( /g, "(").replace(/ \)/g, ")").replace(/([a-z])\((\w)/g, "$1 ($2");
      //Return statement
      return s;
    },

    /**
     * Clips geometry to domain and discards sliver artefacts below `arg2_min_deg2`.
     * @alias saray_helpers.clipToDomain
     */
    async clipToDomain (arg0_geom, arg1_domain, arg2_min_deg2) {
      let min_deg2 = (arg2_min_deg2 !== undefined) ? arg2_min_deg2 : 0.002;
      let g = await sc.repairAndNormaliseGeom(arg0_geom);
      if (!g || !arg1_domain) return null;
      let c = await sc.repairAndNormaliseGeom(await lib.clipGeom(g, arg1_domain));
      if (!c || this.geomAreaSync(c) < min_deg2) return null;
      //Return statement
      return c;
    },

    /**
     * Closes narrow interior cartographic corridors between neighbouring polygons via Voronoi assignment.
     * @alias saray_helpers.closeBasinGaps
     */
    async closeBasinGaps (arg0_geoms_dict, arg1_domain_mask, arg2_close_radius, arg3_max_gap_area, arg4_min_part_deg2) {
      let close_radius = (arg2_close_radius !== undefined) ? arg2_close_radius : 0.30;
      let max_gap_area = (arg3_max_gap_area !== undefined) ? arg3_max_gap_area : 8.0;
      let min_part_deg2 = (arg4_min_part_deg2 !== undefined) ? arg4_min_part_deg2 : 0.05;
      let items = Object.entries(arg0_geoms_dict || {}).filter(function (kv) { return Boolean(kv[1]); });
      if (items.length < 2) return Object.assign({}, arg0_geoms_dict);

      let union_all = await lib.uGeoms(items.map(function (kv) { return kv[1]; }));
      let buf_pos = await this.bufferMitre(union_all, close_radius);
      let closed = buf_pos ? (await this.bufferMitre(buf_pos, -close_radius)) : union_all;
      let gaps_geom = await lib.diffGeom(closed, union_all);
      if (arg1_domain_mask && gaps_geom) gaps_geom = await lib.clipGeom(gaps_geom, arg1_domain_mask);

      let gap_parts = [];
      let self = this;
      let collectParts = function (gobj) {
        if (!gobj) return;
        if (gobj.type === "Polygon") {
          let a = self.geomAreaSync(gobj);
          if (a > 0.0002 && a <= max_gap_area) gap_parts.push(gobj);
        } else if (gobj.type === "MultiPolygon") {
          for (let i = 0; i < (gobj.coordinates || []).length; i++) {
            collectParts({ coordinates: gobj.coordinates[i], type: "Polygon" });
          }
        }
      };
      collectParts(gaps_geom);

      let u_polys = (union_all && union_all.type === "Polygon")
        ? [union_all.coordinates]
        : ((union_all && union_all.coordinates) || []);
      for (let i = 0; i < u_polys.length; i++) {
        let rings = u_polys[i];
        for (let h = 1; h < rings.length; h++) {
          let hp = await lib.repairGeom({ coordinates: [rings[h]], type: "Polygon" });
          if (hp && arg1_domain_mask) hp = await lib.clipGeom(hp, arg1_domain_mask);
          collectParts(hp);
        }
      }

      let out = Object.assign({}, arg0_geoms_dict);
      if (gap_parts.length > 0) {
        let gaps_u = await lib.uGeoms(gap_parts);
        let pts = [];
        let pt_keys = [];
        for (let i = 0; i < items.length; i++) {
          let k = items[i][0];
          let g = items[i][1];
          let polys = (g.type === "Polygon") ? [g.coordinates] : (g.coordinates || []);
          for (let p_i = 0; p_i < polys.length; p_i++) {
            let ext = polys[p_i][0];
            if (!ext || ext.length < 3) continue;
            let seg_lens = [0.0];
            let tot_len = 0.0;
            for (let v = 1; v < ext.length; v++) {
              tot_len += Math.hypot(ext[v][0] - ext[v - 1][0], ext[v][1] - ext[v - 1][1]);
              seg_lens.push(tot_len);
            }
            if (tot_len <= 1e-9) continue;
            let step = Math.max(0.08, tot_len/220.0);
            let n_pts = Math.max(6, Math.ceil(tot_len/step));
            let s_idx = 0;
            for (let idx_p = 0; idx_p < n_pts; idx_p++) {
              let target_d = (idx_p/n_pts)*tot_len;
              while (s_idx + 1 < seg_lens.length && seg_lens[s_idx + 1] < target_d) s_idx++;
              let rem_l = seg_lens[s_idx + 1] - seg_lens[s_idx];
              let frac = (rem_l > 1e-12) ? (target_d - seg_lens[s_idx])/rem_l : 0.0;
              let px = ext[s_idx][0] + frac*(ext[s_idx + 1][0] - ext[s_idx][0]);
              let py = ext[s_idx][1] + frac*(ext[s_idx + 1][1] - ext[s_idx][1]);
              pts.push([px, py]);
              pt_keys.push(k);
            }
          }
        }
        if (pts.length > 0 && gaps_u) {
          let gb = GeosFramework.bounds(gaps_u);
          let env_box = GeosFramework.makeBox(gb[0] - 0.6, gb[1] - 0.6, gb[2] + 0.6, gb[3] + 0.6);
          let v_cells = await this.voronoiDiagram(pts, env_box);
          let cells_by_key = {};
          for (let ci = 0; ci < v_cells.length; ci++) {
            let vc = v_cells[ci];
            if (!(await GeosFramework.intersects(vc, gaps_u))) continue;
            let rp = await GeosFramework.representativePoint(vc);
            if (!rp) continue;
            let best_idx = 0;
            let best_d2 = Infinity;
            for (let pi = 0; pi < pts.length; pi++) {
              let dx = pts[pi][0] - rp[0];
              let dy = pts[pi][1] - rp[1];
              let d2 = dx*dx + dy*dy;
              if (d2 < best_d2) {
                best_d2 = d2;
                best_idx = pi;
              }
            }
            let k = pt_keys[best_idx];
            if (!cells_by_key[k]) cells_by_key[k] = [];
            cells_by_key[k].push(vc);
          }
          for (let [k, vcells] of Object.entries(cells_by_key)) {
            let add_g = await lib.clipGeom(gaps_u, await lib.uGeoms(vcells));
            if (add_g) {
              let merged = await sc.repairAndNormaliseGeom(await lib.uGeoms([out[k], add_g]));
              if (merged) out[k] = merged;
            }
          }
        }
      }

      let placed_parts = [];
      let sorted_items = items.slice().sort(function (a, b) { return self.geomAreaSync(b[1]) - self.geomAreaSync(a[1]); });
      for (let i = 0; i < sorted_items.length; i++) {
        let k = sorted_items[i][0];
        let g = await sc.repairAndNormaliseGeom(out[k]);
        if (!g) continue;
        if (placed_parts.length > 0) {
          let pu = await lib.uGeoms(placed_parts);
          if (pu && (await GeosFramework.intersects(g, pu))) {
            g = await sc.repairAndNormaliseGeom(await lib.diffGeom(g, pu));
          }
        }
        g = await this.stripSlivers(g, min_part_deg2);
        if (g) {
          out[k] = g;
          placed_parts.push(g);
        }
      }
      //Return statement
      return out;
    },

    /**
     * Resolves timeline intervals with DefactoIndex (deferring L1s when staging collector is active).
     * @alias saray_helpers.emitRecord
     */
    async emitRecord (arg0_records, arg1_excluded, arg2_uid, arg3_intervals, arg4_wrapped_df, arg5_opts) {
      if (!arg3_intervals || arg3_intervals.length === 0) return;
      let o = arg5_opts || {};
      let lvl = (o.adm_level !== undefined && o.adm_level !== null) ? o.adm_level : arg3_intervals[0].adm_level;
      let is_isl = Boolean(o.is_island);
      let allow_rem = Boolean(o.allow_remote);
      if (arg0_records instanceof L1StagingCollector && lvl === 1) {
        arg0_records.stageL1({
          adm_level: lvl,
          allow_remote: allow_rem,
          allow_state_ids: o.allow_state_ids || null,
          crk: o.crk || null,
          intervals: arg3_intervals,
          is_island: is_isl,
          uid: arg2_uid
        });
        return;
      }
      let resolver = arg4_wrapped_df.scoped(o.allow_state_ids || null);
      let [tl, reason] = await sc.resolveTimelineWithDefacto(arg3_intervals, resolver, is_isl, allow_rem, true);
      if (!tl || tl.length === 0) {
        arg1_excluded.push({ entity_uid: arg2_uid, n_intervals: arg3_intervals.length, reason: reason || "empty_timeline" });
        return;
      }
      let rec = {
        adm_level: (o.adm_level !== undefined && o.adm_level !== null) ? o.adm_level : tl[0].adm_level,
        allow_remote_polity: allow_rem,
        entity_uid: arg2_uid,
        is_island: is_isl,
        region: "SARAY",
        timeline: tl
      };
      if (o.crk) rec.cross_region_key = o.crk;
      arg0_records.push(rec);
    },

    /**
     * Deterministic priority tier (lower wins) so higher-precedence polities carve clean seams.
     * @alias saray_helpers.l1Priority
     */
    l1Priority (arg0_uid) {
      let uid = arg0_uid;
      if (uid === "SARAY_MAU_UTTARAPATHA" || uid.startsWith("SARAY_TANG_")) return [5, uid];
      if (uid.startsWith("SARAY_SOV_")) {
        let city_t = ["city", "ashgabat", "dushanbe", "stalinabad_city", "tashkent_city", "bishkek", "frunze_city", "osh_city", "almaty_city"];
        if (city_t.some(function (c) { return uid.includes(c); })) return [6, uid];
        let old_k = new Set(["SARAY_SOV_KAZ_zhezkazgan", "SARAY_SOV_KAZ_kokchetav", "SARAY_SOV_KAZ_taldy_kurgan", "SARAY_SOV_KAZ_turgay", "SARAY_SOV_KAZ_mangyshlak"]);
        if (old_k.has(uid)) return [7, uid];
        if (uid.startsWith("SARAY_SOV_TJK_") && uid !== "SARAY_SOV_TJK_rrp") return [7, uid];
        return [8, uid];
      }
      let mod_pfxs = ["SARAY_KAZ_A1_", "SARAY_UZB_A1_", "SARAY_TKM_A1_", "SARAY_KGZ_A1_", "SARAY_TJK_A1_", "SARAY_AFG_A1_", "SARAY_AFG_HIST_"];
      if (mod_pfxs.some(function (p) { return uid.startsWith(p); })) {
        let city_m = ["city", "ashgabat", "dushanbe", "tashkent_city", "bishkek", "astana", "almaty_city", "shymkent", "ulytau"];
        return [city_m.some(function (c) { return uid.includes(c); }) ? 7 : 9, uid];
      }
      let ssr_pfxs = ["SARAY_ACH_", "SARAY_CLS_", "SARAY_KAZ_SSR", "SARAY_UZB_SSR", "SARAY_TKM_SSR", "SARAY_TJK_SSR", "SARAY_KGZ_SSR", "SARAY_KAZ_ASSR", "SARAY_KIRG_ASSR", "SARAY_TURK_ASSR", "SARAY_TURK23_", "SARAY_ALASH"];
      if (ssr_pfxs.some(function (p) { return uid.startsWith(p); })) return [10, uid];
      if (uid.startsWith("SARAY_KHI_") && !uid.startsWith("SARAY_KHI_EARLY_")) return [13, uid];
      if (uid.startsWith("SARAY_BUK_") && !uid.startsWith("SARAY_BUK_EARLY_")) return [14, uid];
      if (uid === "SARAY_IMP1897_astrakhan_governorate_bukey_inner_horde" || uid === "SARAY_IMP1897_semipalatinsk_oblast" || uid === "SARAY_IMP1897_samarkand_oblast") return [15, uid];
      if (uid === "SARAY_IMP1897_tomsk_governorate" || uid === "SARAY_IMP1897_samara_governorate") return [17, uid];
      if (uid.startsWith("SARAY_IMP1897_") || uid.startsWith("SARAY_IMP1854_") || uid.startsWith("SARAY_IMP1859_")) return [16, uid];
      if (uid.startsWith("SARAY_KHI_EARLY_")) return [18, uid];
      let buk_late = new Set(["SARAY_BUK_EARLY_samarqand_wilayat", "SARAY_BUK_EARLY_tashkent_wilayat", "SARAY_BUK_EARLY_fergana_wilayat", "SARAY_BUK_EARLY_balkh_badakhshan"]);
      if (uid.startsWith("SARAY_BUK_EARLY_") && !buk_late.has(uid)) return [18, uid];
      if (uid.startsWith("SARAY_KOK_")) return [19, uid];
      if (uid === "SARAY_MUG_SUBAH_KABUL" || uid === "SARAY_SAF_qandahar" || uid === "SARAY_SAF_merv" || uid.startsWith("SARAY_AFG63_") || uid === "SARAY_SAF_herat") return [20, uid];
      if (uid === "SARAY_SAF_sistan") return [21, uid];
      if (uid.startsWith("SARAY_DUR_") || uid === "SARAY_SAF_astarabad_akhal" || buk_late.has(uid)) return [22, uid];
      if (uid === "SARAY_AFG_EARLY_kabulistan") return [23, uid];
      if (uid.startsWith("SARAY_MUQ_") || uid.startsWith("SARAY_MONGOL_") || uid.startsWith("SARAY_TIM_")) return [20, uid];
      if (uid.startsWith("SARAY_TKM_YURT_") || uid.startsWith("SARAY_TS_KGZ_") || uid.startsWith("SARAY_KZK_")) return [28, uid];
      if (uid === "SARAY_JUZ_bukey_horde_inner_horde") return [29, uid];
      if (uid === "SARAY_JUZ_junior_j_z_kishi_j_z" || uid.endsWith("_west")) return [30, uid];
      if (uid === "SARAY_JUZ_middle_j_z_orta_j_z" || uid.endsWith("_east")) return [31, uid];
      if (uid === "SARAY_JUZ_senior_j_z_uly_j_z" || uid.endsWith("_south")) return [32, uid];
      //Return statement
      return [25, uid];
    },

    /**
     * Loads traced 1863 Afghanistan vilayets with Wakhan attached and gaps closed.
     * @alias saray_helpers.loadAfg63Clean
     */
    async loadAfg63Clean (arg0_afg_dom) {
      let afg1_gj = lib.loadJson(path.join(SARAY_RAW, "_shared", "subadmin", "raw_sources", "AFG_ADM1.geojson"));
      let wakhan_slice = null;
      let afg1_parts = [];
      let wbox = GeosFramework.makeBox(71.5, 36.0, 75.5, 39.0);
      for (let i = 0; i < (afg1_gj.features || []).length; i++) {
        let ft = afg1_gj.features[i];
        let g = await lib.repairGeom(ft.geometry);
        if (!g) continue;
        afg1_parts.push(g);
        if ((ft.properties || {}).shapeName === "Badakhshan") {
          wakhan_slice = await this.clipToDomain(await lib.clipGeom(g, wbox), arg0_afg_dom, 0.05);
        }
      }
      let afg_clip = arg0_afg_dom;
      if (afg1_parts.length > 0) {
        let adm_u = await sc.repairAndNormaliseGeom(await lib.uGeoms(afg1_parts));
        if (adm_u) {
          let clipped_dom = await this.clipToDomain(arg0_afg_dom, adm_u, 0.1);
          if (clipped_dom) afg_clip = clipped_dom;
        }
      }
      let afg63_gj = lib.loadJson(path.join(SARAY_RAW, "_shared", "subadmin", "georef", "traced_afghanistan_vilayets_1863.geojson"));
      let raw_map = {};
      for (let i = 0; i < (afg63_gj.features || []).length; i++) {
        let ft = afg63_gj.features[i];
        let raw_nm = ft.properties.name;
        let g = await lib.repairGeom(ft.geometry);
        if (raw_nm === "Badakhshan" && wakhan_slice && g) g = await lib.uGeoms([g, wakhan_slice]);
        let cg = await this.clipToDomain(g, afg_clip, 0.05);
        if (cg) raw_map[raw_nm] = cg;
      }
      raw_map = await this.closeBasinGaps(raw_map, afg_clip, 0.25, 6.0, 0.05);
      if (Object.keys(raw_map).length > 0) {
        let u_all = await lib.uGeoms(Object.values(raw_map));
        let rem = await lib.diffGeom(afg_clip, u_all);
        if (rem) {
          let rem_polys = (rem.type === "Polygon") ? [rem] : (rem.coordinates || []).map(function (c) { return { coordinates: c, type: "Polygon" }; });
          for (let i = 0; i < rem_polys.length; i++) {
            let rp = rem_polys[i];
            let ra = this.geomAreaSync(rp);
            if (ra > 0.001 && ra <= 4.5) {
              let rpt = await GeosFramework.representativePoint(rp);
              if (!rpt) continue;
              let pt_g = { coordinates: rpt, type: "Point" };
              let best_k = null;
              let best_d = Infinity;
              for (let [k, kg] of Object.entries(raw_map)) {
                let d = await GeosFramework.distance(kg, pt_g);
                if (d < best_d) {
                  best_d = d;
                  best_k = k;
                }
              }
              if (best_k) {
                let merged = await sc.repairAndNormaliseGeom(await lib.uGeoms([raw_map[best_k], rp]));
                if (merged) raw_map[best_k] = merged;
              }
            }
          }
        }
      }
      for (let k of Object.keys(raw_map)) {
        let soft = await this.softenStraightChords(raw_map[k], 0.45, 0.15, 0.055);
        let sg = await this.clipToDomain(soft, afg_clip, 0.05);
        if (sg) raw_map[k] = sg;
      }
      //Return statement
      return this.closeBasinGaps(raw_map, afg_clip, 0.12, 3.0, 0.05);
    },

    /**
     * Parses CSV rows with RFC4180 quotes into array of keyed objects.
     * @alias saray_helpers.parseCsvDicts
     */
    parseCsvDicts (arg0_text) {
      let text = String(arg0_text || "").replace(/^\uFEFF/, "");
      let rows = [];
      let cur = [];
      let field = "";
      let in_q = false;
      for (let i = 0; i < text.length; i++) {
        let ch = text[i];
        if (in_q) {
          if (ch === "\"" && text[i + 1] === "\"") {
            field += "\"";
            i++;
          } else if (ch === "\"") {
            in_q = false;
          } else {
            field += ch;
          }
        } else if (ch === "\"") {
          in_q = true;
        } else if (ch === ",") {
          cur.push(field);
          field = "";
        } else if (ch === "\r" || ch === "\n") {
          if (ch === "\r" && text[i + 1] === "\n") i++;
          cur.push(field);
          rows.push(cur);
          cur = [];
          field = "";
        } else {
          field += ch;
        }
      }
      if (field.length > 0 || cur.length > 0) {
        cur.push(field);
        rows.push(cur);
      }
      if (rows.length < 2) return [];
      let headers = rows[0];
      let out = [];
      for (let r = 1; r < rows.length; r++) {
        if (rows[r].length === 1 && rows[r][0] === "") continue;
        let obj = {};
        for (let c = 0; c < headers.length; c++) obj[headers[c]] = (rows[r][c] !== undefined) ? rows[r][c] : "";
        out.push(obj);
      }
      //Return statement
      return out;
    },

    /**
     * Parses ISO-like OHM date string into UF timestamp.
     * @alias saray_helpers.parseDateBounds
     */
    parseDateBounds (arg0_s, arg1_default_end) {
      let def_e = arg1_default_end || [2026, 1, 2];
      if (!arg0_s || !String(arg0_s).trim()) return this.tsYmd(def_e[0], def_e[1], def_e[2]);
      let parsed = lib.uf_time.parseDateStr(String(arg0_s).trim());
      if (!parsed) return this.tsYmd(def_e[0], def_e[1], def_e[2]);
      //Return statement
      return this.tsYmd(parsed[0], parsed[1], parsed[2]);
    },

    /**
     * Builds geometric union of given DefactoIndex state_ids at a benchmark year.
     * @alias saray_helpers.polityUnionAt
     */
    async polityUnionAt (arg0_df_idx, arg1_state_ids, arg2_year, arg3_month) {
      let mo = (arg3_month !== undefined) ? arg3_month : 6;
      let ts = this.tsYmd(arg2_year, mo, 1);
      let parts = [];
      for (let i = 0; i < arg0_df_idx.intervals.length; i++) {
        let iv = arg0_df_idx.intervals[i];
        if (arg1_state_ids.has(Math.trunc(iv.state_id)) && iv.t_start <= ts && ts < iv.t_end) {
          parts.push(arg0_df_idx.getGeom(iv.geom_idx));
        }
      }
      if (parts.length === 0) return null;
      //Return statement
      return sc.repairAndNormaliseGeom(await lib.uGeoms(parts));
    },

    /**
     * Returns UF timestamp for `(year, month, day)`.
     * @alias saray_helpers.tsYmd
     */
    tsYmd (arg0_y, arg1_m, arg2_d) {
      let m = (arg1_m !== undefined) ? arg1_m : 1;
      let d = (arg2_d !== undefined) ? arg2_d : 1;
      //Return statement
      return lib.uf_time.dateToTs(Math.trunc(arg0_y), Math.trunc(m), Math.trunc(d));
    }
  };

  module.exports = saray_helpers;
}
