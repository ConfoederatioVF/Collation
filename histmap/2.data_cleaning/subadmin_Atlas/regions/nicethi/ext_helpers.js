//Import modules
let path = require("node:path");
let lib = require(path.resolve(__dirname, "../region_extractor_lib.js"));

//Initialise constants
let GeosFramework = lib.GeosFramework;
let NICETHI_TABLES = lib.loadRegionTables("nicethi");
let BEN_QUESTION_FIXES = {
  "Agonlin-Hou?gbo": "Agonlin-Houégbo",
  "Agou?": "Agoué",
  "Kolokond?": "Kolokondé",
  "Somp?r?kou": "Sompérékou"
};
let CAMEL_KEEP = new Set([
  "MacCarthy", "eDumbe", "eThekwini", "KwaDukuza", "uMhlathuze", "uMlalazi",
  "uMngeni", "uMshwathi", "uMsunduzi", "uMzinyathi", "uMkhanyakude", "uThukela",
  "eMhlangeni", "iLembe"
]);
let WATERBODY_ADM_RE = /^(?:lake|lago|lac)\s+|^(?:water\s*body|waterbody|open water|unknown(?:_\d+)?)$|\b(?:lac sal[eé]|water\s*body|waterbody)\b/i;

//Initialise caches
let _epoch_cache = new Map();
let _sid_iv_cache = new WeakMap();
let _store_spatial_cache = new WeakMap();

//Initialise functions
{
  let nicethi_ext_helpers = {
    BEN_QUESTION_FIXES,
    CAMEL_KEEP,
    NICETHI_TABLES,
    WATERBODY_ADM_RE,

    /**
     * Clears module-level spatial and epoch caches cleanly.
     * @alias nicethi_ext_helpers.clearCaches
     */
    clearCaches () {
      _epoch_cache.clear();
      _sid_iv_cache = new WeakMap();
      _store_spatial_cache = new WeakMap();
    },

    /**
     * Cleans GeoJSON unit names: repairs UTF-8 mojibake, `?` corruption, and CamelCase.
     * @alias nicethi_ext_helpers.cleanSubadminName
     *
     * @param {string|null} arg0_raw
     * @param {Object|null} [arg1_fixes=null]
     *
     * @returns {string}
     */
    cleanSubadminName (arg0_raw, arg1_fixes) {
      //Convert from parameters
      let fixes = arg1_fixes || null;
      let raw = String(arg0_raw || "").trim();

      //Guard clauses
      if (!raw) return "";

      //Function body
      if (BEN_QUESTION_FIXES[raw]) raw = BEN_QUESTION_FIXES[raw];
      if (raw.includes("Ã") || raw.includes("Â")) {
        try {
          let decoded = Buffer.from(raw, "latin1").toString("utf8");
          if (!decoded.includes("\ufffd")) raw = decoded;
        } catch (e) {}
      }
      if (fixes && fixes[raw]) raw = fixes[raw];
      raw = raw.replace(/\s+/g, " ").trim();

      if (!CAMEL_KEEP.has(raw) && /[a-z][A-Z]/.test(raw)) {
        let parts = raw.split(" ");
        let tokens = [];
        for (let i = 0; i < parts.length; i++) {
          let tok = parts[i];
          if (CAMEL_KEEP.has(tok)) {
            tokens.push(tok);
          } else {
            let t = tok.replace(/([a-z])([A-Z])/g, "$1 $2");
            t = t.replace(/\bTc$/, "Town Council").replace(/\bSc$/, "Sub-County");
            tokens.push(t);
          }
        }
        raw = tokens.join(" ");
      }

      raw = raw.replace(/[^A-Za-z0-9\u00C0-\u024F\u1E00-\u1EFF'’\-.,/() ]+/g, "");
      raw = raw.replace(/\s+/g, " ").trim();

      //Return statement
      return raw;
    },

    /**
     * Subtracts any same-level existing polygons in `arg0_store` overlapping `[arg3_ea, arg4_eb)`.
     * @alias nicethi_ext_helpers.clipAgainstExistingStore
     *
     * @param {Object} arg0_store
     * @param {number} arg1_lvl
     * @param {Object} arg2_geom
     * @param {number} arg3_ea
     * @param {number} arg4_eb
     * @param {Object} arg5_h
     *
     * @returns {Promise<Object|null>}
     */
    async clipAgainstExistingStore (arg0_store, arg1_lvl, arg2_geom, arg3_ea, arg4_eb, arg5_h) {
      //Convert from parameters
      let ea = Math.trunc(arg3_ea);
      let eb = Math.trunc(arg4_eb);
      let g = arg2_geom;
      let h = arg5_h;
      let lvl = Math.trunc(arg1_lvl);
      let store = arg0_store;

      //Guard clauses
      if (lvl !== 1 && lvl !== 2) return g;
      let gb = GeosFramework.bounds(g);
      if (!gb) return null;

      //Declare local instance variables
      let overlaps = [];
      let rows = this.getStoreLvlIndex(store, lvl);

      //Function body
      for (let i = 0; i < rows.length; i++) {
        let row = rows[i];
        if (
          row.t_e > ea && row.t_s < eb
          && row.x1 >= gb[0] && row.x0 <= gb[2]
          && row.y1 >= gb[1] && row.y0 <= gb[3]
        ) {
          if ((await GeosFramework.intersects(g, row.geom)) && !(await this.geosTouches(g, row.geom))) {
            overlaps.push(row.geom);
          }
        }
      }
      if (overlaps.length === 0) return g;
      let u_ov = overlaps.length > 1 ? await lib.uGeoms(overlaps) : overlaps[0];

      //Return statement
      return await h.safe_diff(g, u_ov);
    },

    /**
     * Emits a polygon across sovereign transition epochs strictly matching `DefactoIndex`.
     * @alias nicethi_ext_helpers.emitUnitAcrossEpochs
     *
     * @returns {Promise<number>}
     */
    async emitUnitAcrossEpochs (arg0_store, arg1_uid, arg2_geom, arg3_name, arg4_endo, arg5_lvl, arg6_src, arg7_t0, arg8_t1, arg9_sids, arg10_defacto, arg11_h, arg12_clip_to_sov, arg13_flags, arg14_min_step_days) {
      //Convert from parameters
      let base_g = arg2_geom;
      let clip_sov = Boolean(arg12_clip_to_sov);
      let defacto = arg10_defacto;
      let endo = arg4_endo;
      let extra_flags = Object.assign({}, arg13_flags || {});
      let h = arg11_h;
      let lvl = Math.trunc(arg5_lvl);
      let min_step_days = (arg14_min_step_days !== undefined) ? arg14_min_step_days : 180;
      let nm = arg3_name;
      let sids = (arg9_sids || []).map(function (s) { return Math.trunc(s); });
      let src = arg6_src;
      let store = arg0_store;
      let t0 = Math.trunc(arg7_t0);
      let t1 = Math.trunc(arg8_t1);
      let uid = arg1_uid;

      //Guard clauses
      if (!base_g || t1 <= t0) return 0;

      //Function body
      let ni_u = h.ni_union;
      if (ni_u) {
        if (!h._ni_union_fast) {
          let simp_ni = await GeosFramework.simplify(ni_u, 0.002, true);
          let ni_fast = (simp_ni ? await h.repair_geom(simp_ni) : null) || ni_u;
          let ni_parts = (ni_fast.type === "MultiPolygon")
            ? ni_fast.coordinates.map(function (c) { return { coordinates: c, type: "Polygon" }; })
            : [ni_fast];
          let ni_boxes = ni_parts.map(function (p) { return GeosFramework.bounds(p) || [0, 0, 0, 0]; });
          h._ni_union_fast = ni_fast;
          h._ni_union_parts = ni_parts;
          h._ni_union_tree = GeosFramework.buildSpatialIndex(ni_boxes);
        }
        let ni_fast = h._ni_union_fast;
        if (!(await GeosFramework.covers(ni_fast, base_g))) {
          if (!(await GeosFramework.intersects(ni_fast, base_g))) return 0;
          let bgb = GeosFramework.bounds(base_g);
          let qbox = GeosFramework.makeBox(bgb[0] - 0.05, bgb[1] - 0.05, bgb[2] + 0.05, bgb[3] + 0.05);
          let hit_idxs = h._ni_union_tree.search(bgb[0] - 0.05, bgb[1] - 0.05, bgb[2] + 0.05, bgb[3] + 0.05);
          let hits = [];
          for (let hi = 0; hi < hit_idxs.length; hi++) {
            let p_ni = h._ni_union_parts[hit_idxs[hi]];
            if (await GeosFramework.intersects(p_ni, qbox)) hits.push(p_ni);
          }
          if (hits.length === 0) return 0;
          let u_hits = hits.length > 1 ? await lib.uGeoms(hits) : hits[0];
          let loc_ni = u_hits ? await GeosFramework.intersection(u_hits, qbox) : null;
          if (!loc_ni) return 0;
          base_g = await h.safe_clip(base_g, loc_ni);
          if (!base_g) return 0;
        }
      }

      let epochs = await this.getCachedEpochs(defacto, sids, t0, t1, min_step_days);
      if (epochs.length === 0) return 0;

      let emitted = 0;
      let lvl_rows = (lvl === 1 || lvl === 2) ? this.getStoreLvlIndex(store, lvl) : [];

      for (let ei = 0; ei < epochs.length; ei++) {
        let ep = epochs[ei];
        let bx = GeosFramework.bounds(base_g);
        if (!bx || bx[2] < ep.bounds[0] || bx[0] > ep.bounds[2] || bx[3] < ep.bounds[1] || bx[1] > ep.bounds[3]) {
          continue;
        }
        let g_epoch = null;
        if (clip_sov) {
          if (await GeosFramework.covers(ep.sov_g, base_g)) {
            g_epoch = base_g;
          } else if (!(await GeosFramework.intersects(ep.sov_g, base_g))) {
            continue;
          } else {
            g_epoch = await h.safe_clip(base_g, ep.sov_g);
          }
        } else {
          g_epoch = base_g;
        }
        if (!g_epoch) continue;

        let sub_cuts_set = new Set([ep.ea, ep.eb]);
        if (lvl === 1 || lvl === 2) {
          let ex = GeosFramework.bounds(g_epoch);
          if (ex) {
            for (let ri = 0; ri < lvl_rows.length; ri++) {
              let row = lvl_rows[ri];
              if (
                row.t_e > ep.ea && row.t_s < ep.eb
                && row.x1 >= ex[0] && row.x0 <= ex[2]
                && row.y1 >= ex[1] && row.y0 <= ex[3]
              ) {
                if ((await GeosFramework.intersects(g_epoch, row.geom)) && !(await this.geosTouches(g_epoch, row.geom))) {
                  if (ep.ea < row.t_s && row.t_s < ep.eb) sub_cuts_set.add(row.t_s);
                  if (ep.ea < row.t_e && row.t_e < ep.eb) sub_cuts_set.add(row.t_e);
                }
              }
            }
          }
        }

        let sub_cuts = Array.from(sub_cuts_set).sort(function (a, b) { return a - b; });
        for (let si = 0; si < sub_cuts.length - 1; si++) {
          let sa = sub_cuts[si];
          let sb = sub_cuts[si + 1];
          if (sb <= sa) continue;
          let g_use = await this.clipAgainstExistingStore(store, lvl, g_epoch, sa, sb, h);
          if (!g_use) continue;
          let area_use = await h.approx_km2(g_use);
          if (area_use < 0.05) continue;

          let area_inter = 0.0;
          if (clip_sov || (await GeosFramework.covers(ep.sov_g, g_use))) {
            area_inter = area_use;
          } else {
            if (!(await GeosFramework.intersects(ep.sov_g, g_use))) continue;
            let inter = await h.safe_clip(g_use, ep.sov_g);
            if (!inter) continue;
            area_inter = await h.approx_km2(inter);
          }
          if (area_inter < 1.0 || (!clip_sov && area_use > 0 && area_inter/area_use < 0.12)) {
            continue;
          }

          let flags = Object.assign({}, extra_flags);
          if (flags.allow_sids === undefined) flags.allow_sids = sids;
          if (flags.is_island === undefined) flags.is_island = h.ISLAND_UNIT_RE.test(nm);
          if (flags.allow_remote_polity === undefined) flags.allow_remote_polity = h.REMOTE_UNIT_RE.test(nm);

          h.add_interval(store, uid, {
            adm_level: lvl,
            endonym: endo,
            geom: g_use,
            name: nm,
            source: src,
            t_end: sb,
            t_start: sa
          }, flags);
          if (lvl === 1 || lvl === 2) {
            let gxb = GeosFramework.bounds(g_use);
            if (gxb) lvl_rows.push({ geom: g_use, t_e: sb, t_s: sa, x0: gxb[0], x1: gxb[2], y0: gxb[1], y1: gxb[3] });
          }
          emitted++;
        }
      }

      //Return statement
      return emitted;
    },

    /**
     * Returns earliest existing `t_start` for `NI_<ISO>_*` at `adm_level == arg2_lvl`.
     * @alias nicethi_ext_helpers.existingAdmMinTstart
     *
     * @param {Object} arg0_store
     * @param {string} arg1_iso
     * @param {number} arg2_lvl
     * @param {Object} arg3_h
     *
     * @returns {number}
     */
    existingAdmMinTstart (arg0_store, arg1_iso, arg2_lvl, arg3_h) {
      let found = false;
      let lvl = Math.trunc(arg2_lvl);
      let min_t = arg3_h.ts(2026, 1, 1);
      let prefix = `NI_${arg1_iso}_`;

      for (let [uid, rec] of Object.entries(arg0_store)) {
        if (!uid.startsWith(prefix)) continue;
        let ivs = rec.intervals || [];
        for (let i = 0; i < ivs.length; i++) {
          let iv = ivs[i];
          if (Math.trunc(iv.adm_level !== undefined ? iv.adm_level : 1) === lvl) {
            found = true;
            if (iv.t_start !== undefined && iv.t_start !== null && Math.trunc(iv.t_start) < min_t) {
              min_t = Math.trunc(iv.t_start);
            }
          }
        }
      }

      //Return statement
      return found ? min_t : arg3_h.ts(2026, 1, 1);
    },

    /**
     * Returns lowercase Set of existing `NI_PL_*` and `NI_HIST_*` names to prevent duplicates.
     * @alias nicethi_ext_helpers.existingPlateNames
     *
     * @param {Object} arg0_store
     *
     * @returns {Set<string>}
     */
    existingPlateNames (arg0_store) {
      let seen = new Set();
      for (let [uid, rec] of Object.entries(arg0_store)) {
        if (uid.startsWith("NI_PL_") || uid.startsWith("NI_HIST_")) {
          let ivs = rec.intervals || [];
          for (let i = 0; i < ivs.length; i++) {
            seen.add(String(ivs[i].name || "").toLowerCase().trim());
          }
        }
      }

      //Return statement
      return seen;
    },

    /**
     * Returns cached sovereign epochs for `arg1_sids` across `[arg2_t0, arg3_t1)`.
     * @alias nicethi_ext_helpers.getCachedEpochs
     *
     * @returns {Promise<Array<Object>>}
     */
    async getCachedEpochs (arg0_defacto, arg1_sids, arg2_t0, arg3_t1, arg4_min_step_days) {
      let min_step_days = (arg4_min_step_days !== undefined) ? Math.trunc(arg4_min_step_days) : 180;
      let sids_arr = Array.from(new Set((arg1_sids || []).map(function (s) { return Math.trunc(s); }))).sort(function (a, b) { return a - b; });
      let t0 = Math.trunc(arg2_t0);
      let t1 = Math.trunc(arg3_t1);
      let ckey = `${sids_arr.join(",")}|${t0}|${t1}|${min_step_days}`;

      if (_epoch_cache.has(ckey)) return _epoch_cache.get(ckey);

      let pairs = this.sovereignBreakpoints(arg0_defacto, sids_arr, t0, t1, min_step_days);
      if (pairs.length === 0) pairs = [[t0, t1]];

      let out = [];
      for (let i = 0; i < pairs.length; i++) {
        let ea = pairs[i][0];
        let eb = pairs[i][1];
        let tmid = Math.floor((ea + eb)/2);
        let sov_g = await this.polGeomAt(arg0_defacto, sids_arr, tmid);
        if (!sov_g) continue;
        let b = GeosFramework.bounds(sov_g);
        if (b) out.push({ bounds: b, ea: ea, eb: eb, sov_g: sov_g });
      }
      _epoch_cache.set(ckey, out);

      //Return statement
      return out;
    },

    /**
     * Indexes `defacto.intervals` once by `state_id` for O(1) lookup.
     * @alias nicethi_ext_helpers.getSidIntervals
     *
     * @param {Object} arg0_defacto
     *
     * @returns {Map<number, Array<Object>>}
     */
    getSidIntervals (arg0_defacto) {
      if (!_sid_iv_cache.has(arg0_defacto)) {
        let by_sid = new Map();
        let ivs = arg0_defacto.intervals || [];
        for (let i = 0; i < ivs.length; i++) {
          let iv = ivs[i];
          let sid = Math.trunc(iv.state_id);
          if (!by_sid.has(sid)) by_sid.set(sid, []);
          by_sid.get(sid).push(iv);
        }
        _sid_iv_cache.set(arg0_defacto, by_sid);
      }

      //Return statement
      return _sid_iv_cache.get(arg0_defacto);
    },

    /**
     * Returns flat cached spatial list for `arg1_lvl` (`1` or `2`).
     * @alias nicethi_ext_helpers.getStoreLvlIndex
     *
     * @param {Object} arg0_store
     * @param {number} arg1_lvl
     *
     * @returns {Array<Object>}
     */
    getStoreLvlIndex (arg0_store, arg1_lvl) {
      let lvl = Math.trunc(arg1_lvl);
      if (!_store_spatial_cache.has(arg0_store)) _store_spatial_cache.set(arg0_store, new Map());
      let by_lvl = _store_spatial_cache.get(arg0_store);
      if (!by_lvl.has(lvl)) {
        let rows = [];
        let vals = Object.values(arg0_store);
        for (let i = 0; i < vals.length; i++) {
          let ivs = vals[i].intervals || [];
          for (let xi = 0; xi < ivs.length; xi++) {
            let iv = ivs[xi];
            if (Math.trunc(iv.adm_level !== undefined ? iv.adm_level : 1) !== lvl) continue;
            let eg = iv.geom;
            if (!eg) continue;
            let eb = GeosFramework.bounds(eg);
            if (!eb) continue;
            let t_s = (iv.t_start !== undefined && iv.t_start !== null) ? Math.trunc(iv.t_start) : -1e12;
            let t_e = (iv.t_end !== undefined && iv.t_end !== null) ? Math.trunc(iv.t_end) : 1e12;
            rows.push({ geom: eg, t_e: t_e, t_s: t_s, x0: eb[0], x1: eb[2], y0: eb[1], y1: eb[3] });
          }
        }
        by_lvl.set(lvl, rows);
      }

      //Return statement
      return by_lvl.get(lvl);
    },

    /**
     * Tests `GEOSTouches` between two GeoJSON geometries safely.
     * @alias nicethi_ext_helpers.geosTouches
     *
     * @param {Object} arg0_a
     * @param {Object} arg1_b
     *
     * @returns {Promise<boolean>}
     */
    async geosTouches (arg0_a, arg1_b) {
      if (!arg0_a || !arg1_b) return false;
      let { geos, helpers } = await GeosFramework.initGeos();
      let pa = 0;
      let pb = 0;
      try {
        pa = helpers.geojsonToGeosGeom(arg0_a, geos);
        pb = helpers.geojsonToGeosGeom(arg1_b, geos);
        if (!pa || !pb) return false;
        //Return statement
        return geos.GEOSTouches(pa, pb) === 1;
      } catch (e) {
        return false;
      } finally {
        if (pb) geos.GEOSGeom_destroy(pb);
        if (pa) geos.GEOSGeom_destroy(pa);
      }
    },

    /**
     * Returns the unioned `DefactoIndex` geometry for `arg1_sids` active at `arg2_ts`.
     * @alias nicethi_ext_helpers.polGeomAt
     *
     * @returns {Promise<Object|null>}
     */
    async polGeomAt (arg0_defacto, arg1_sids, arg2_ts) {
      let by_sid = this.getSidIntervals(arg0_defacto);
      let gs = [];
      let sids = (arg1_sids || []).map(function (s) { return Math.trunc(s); });
      let tq = Math.trunc(arg2_ts);

      for (let i = 0; i < sids.length; i++) {
        let ivs = by_sid.get(sids[i]) || [];
        for (let xi = 0; xi < ivs.length; xi++) {
          let iv = ivs[xi];
          let s_t = (iv.t_start !== undefined && iv.t_start !== null) ? Math.trunc(iv.t_start) : -1e12;
          let e_t = (iv.t_end !== undefined && iv.t_end !== null) ? Math.trunc(iv.t_end) : 1e12;
          if (s_t <= tq && tq < e_t) {
            let dg = arg0_defacto.getGeom(iv.geom_idx);
            if (!dg) continue;
            if (dg.type === "MultiPolygon") {
              for (let pi = 0; pi < dg.coordinates.length; pi++) {
                let part = { coordinates: dg.coordinates[pi], type: "Polygon" };
                let pb = GeosFramework.bounds(part);
                if (pb && !(pb[2] < -26.0 || pb[0] > 73.0 || pb[3] < -50.0 || pb[1] > 26.0)) {
                  gs.push(part);
                }
              }
            } else {
              let db = GeosFramework.bounds(dg);
              if (db && !(db[2] < -26.0 || db[0] > 73.0 || db[3] < -50.0 || db[1] > 26.0)) {
                gs.push(dg);
              }
            }
          }
        }
      }
      if (gs.length === 0) return null;

      //Return statement
      return gs.length > 1 ? await lib.uGeoms(gs) : gs[0];
    },

    /**
     * Returns an authentic local endonym for an ADM3 unit.
     * @alias nicethi_ext_helpers.resolveAdm3Endonym
     *
     * @param {string} arg0_iso
     * @param {string} arg1_name
     * @param {string} arg2_kind
     * @param {Object} arg3_meta
     *
     * @returns {string}
     */
    resolveAdm3Endonym (arg0_iso, arg1_name, arg2_kind, arg3_meta) {
      let endos = (arg3_meta && arg3_meta.historical_endonyms) ? arg3_meta.historical_endonyms : {};
      let kind = arg2_kind;
      let nm = arg1_name;

      if (endos[nm]) return endos[nm];
      let v = nm ? "aeiouéèêàâîôûh".includes(nm[0].toLowerCase()) : false;
      let de_fr = v ? "d'" : "de ";

      if (kind === "arrondissement") return `Arrondissement ${de_fr}${nm}`;
      if (kind === "sous_pref") return `Sous-préfecture ${de_fr}${nm}`;
      if (kind === "commune") return `Commune ${de_fr}${nm}`;
      if (kind === "dept") return `Département ${de_fr}${nm}`;
      if (kind === "comuna") return `Comuna de ${nm}`;
      if (kind === "posto") return `Posto Administrativo de ${nm}`;
      if (kind === "kata") return `Kata ya ${nm}`;
      if (kind === "commune_mg") return `Kaominina ${nm}`;
      if (kind === "colline") return `Colline ${nm}`;
      if (kind === "umurenge") return `Umurenge wa ${nm}`;
      if (kind === "woreda") return `${nm} Woreda`;
      if (kind === "ta") return `Traditional Authority ${nm}`;
      if (kind === "munic") return nm.toLowerCase().includes("municipality") ? nm : `${nm} Local Municipality`;
      if (kind === "subcounty") {
        let low = nm.toLowerCase();
        return (low.includes("sub-county") || low.includes("council")) ? nm : `${nm} Sub-County`;
      }
      if (kind === "payam") return `Payam ${nm}`;
      if (kind === "clan") return `${nm} Clan`;
      if (kind === "chiefdom") return `${nm} Chiefdom`;
      if (kind === "ward") return `${nm} Ward`;

      //Return statement
      return nm;
    },

    /**
     * Computes clean sovereign-transition breakpoints inside `[arg2_t0, arg3_t1)`.
     * @alias nicethi_ext_helpers.sovereignBreakpoints
     *
     * @returns {Array<Array<number>>}
     */
    sovereignBreakpoints (arg0_defacto, arg1_sids, arg2_t0, arg3_t1, arg4_min_step_days) {
      let by_sid = this.getSidIntervals(arg0_defacto);
      let day_min = 1440;
      let min_step_days = (arg4_min_step_days !== undefined) ? arg4_min_step_days : 180;
      let min_step = min_step_days*day_min;
      let sids = (arg1_sids || []).map(function (s) { return Math.trunc(s); });
      let t0 = Math.trunc(arg2_t0);
      let t1 = Math.trunc(arg3_t1);

      let cuts = new Set([t0, t1]);
      for (let i = 0; i < sids.length; i++) {
        let ivs = by_sid.get(sids[i]) || [];
        for (let xi = 0; xi < ivs.length; xi++) {
          let iv = ivs[xi];
          if (iv.t_start !== undefined && iv.t_start !== null && t0 + min_step < iv.t_start && iv.t_start < t1 - min_step) {
            cuts.add(Math.trunc(iv.t_start));
          }
          if (iv.t_end !== undefined && iv.t_end !== null && t0 + min_step < iv.t_end && iv.t_end < t1 - min_step) {
            cuts.add(Math.trunc(iv.t_end));
          }
        }
      }

      let ordered = Array.from(cuts).sort(function (a, b) { return a - b; });
      let filtered = [ordered[0]];
      for (let i = 1; i < ordered.length - 1; i++) {
        let ct = ordered[i];
        if (ct - filtered[filtered.length - 1] >= 30*day_min && ordered[ordered.length - 1] - ct >= 30*day_min) {
          filtered.push(ct);
        }
      }
      if (ordered.length > 1) filtered.push(ordered[ordered.length - 1]);

      let pairs = [];
      for (let i = 0; i < filtered.length - 1; i++) {
        if (filtered[i + 1] > filtered[i]) pairs.push([filtered[i], filtered[i + 1]]);
      }

      //Return statement
      return pairs;
    }
  };

  module.exports = nicethi_ext_helpers;
}
