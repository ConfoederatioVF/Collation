//Import modules
let fs = require("node:fs");
let path = require("node:path");
let lib = require(path.resolve(__dirname, "../region_extractor_lib.js"));

//Initialise constants
let ATLAS_DIR = path.join(lib.SVEA_ROOT, "histmap", "2.data_cleaning", "subadmin_Atlas");
let CLIP_VALPARAISO_LON = -100.0;
let GeosFramework = lib.GeosFramework;
let META_PATH = path.join(ATLAS_DIR, "config", "regions", "quipu_metadata.json5");
let PARSED_DIR = path.join(lib.SVEA_ROOT, "histmap", "1.data_raw", "population_regional", "QUIPU", "_shared", "subadmin", "parsed");
let PLATES_DIR = path.join(lib.SVEA_ROOT, "histmap", "1.data_raw", "population_regional", "QUIPU", "_shared", "subadmin", "georef", "parsed_plates");
let RAW_DIR = path.join(lib.SVEA_ROOT, "histmap", "1.data_raw", "population_regional", "QUIPU", "_shared", "subadmin", "raw_sources");
let sc = lib.sc;
let TABLES = lib.loadRegionTables("quipu");
let CLIP_PANAMA_COL_BOX = GeosFramework.makeBox(-85.0, 7.2, -77.15, 13.5);
let CLIP_TRINIDAD_BOX = GeosFramework.makeBox(-62.0, 9.9, -60.0, 11.5);
let COUNTRY_ALLOWED_SIDS = {};
for (let [k, arr] of Object.entries(TABLES.COUNTRY_ALLOWED_SIDS || {})) {
  COUNTRY_ALLOWED_SIDS[k] = new Set(arr.map(function (x) { return Math.trunc(x); }));
}

//Exported module
{
  let quipu_helpers = {
    ATLAS_DIR,
    CLIP_PANAMA_COL_BOX,
    CLIP_TRINIDAD_BOX,
    CLIP_VALPARAISO_LON,
    COUNTRY_ALLOWED_SIDS,
    META_PATH,
    PARSED_DIR,
    PLATES_DIR,
    RAW_DIR,
    TABLES,

    /**
     * Computes intersection_area / entity_area against coded polity at timestamp `arg3_ts`.
     * @alias quipu_helpers.codedOverlap
     */
    async codedOverlap (arg0_idx, arg1_geom, arg2_sid, arg3_ts, arg4_rad, arg5_equiv_sids) {
      let cands = arg0_idx.queryActiveCandidates(arg1_geom, arg3_ts, arg4_rad);
      let sid_i = Math.trunc(arg2_sid);
      let valid_sids = (arg5_equiv_sids && arg5_equiv_sids[sid_i]) ? arg5_equiv_sids[sid_i] : new Set([sid_i]);
      let match_geoms = [];
      for (let i = 0; i < cands.length; i++) {
        let cm = cands[i][0];
        let cg = cands[i][1];
        if (valid_sids.has(Math.trunc(cm.state_id))) match_geoms.push(cg);
      }
      if (match_geoms.length === 0) return 0.0;
      let u = (match_geoms.length > 1) ? (await lib.uGeoms(match_geoms)) : match_geoms[0];
      if (!u) return 0.0;
      let inter = await lib.clipGeom(arg1_geom, u);
      if (!inter) return 0.0;
      //Return statement
      return this.geomAreaSync(inter)/Math.max(this.geomAreaSync(arg1_geom), 1e-9);
    },

    /**
     * Gets cached `{state_id: sorted transition timestamps}` from `DefactoIndex`.
     * @alias quipu_helpers.getSidBps
     */
    getSidBps (arg0_idx) {
      if (arg0_idx._quipu_sid_bps) return arg0_idx._quipu_sid_bps;
      let tmp = {};
      for (let i = 0; i < arg0_idx.intervals.length; i++) {
        let it = arg0_idx.intervals[i];
        let sid = Math.trunc(it.state_id);
        if (!tmp[sid]) tmp[sid] = new Set();
        tmp[sid].add(Math.trunc(it.t_start));
        tmp[sid].add(Math.trunc(it.t_end));
      }
      let bps = {};
      for (let [sid, ts_set] of Object.entries(tmp)) {
        bps[sid] = Array.from(ts_set).sort(function (a, b) { return a - b; });
      }
      arg0_idx._quipu_sid_bps = bps;
      //Return statement
      return bps;
    },

    /**
     * Splits or trims active intervals whose start or midpoint overlap falls below `arg4_min_ov`.
     * @alias quipu_helpers.enforceMinOverlap
     */
    async enforceMinOverlap (arg0_evts, arg1_idx, arg2_end_ts, arg3_allow_remote, arg4_min_ov, arg5_equiv_sids) {
      let min_ov = (arg4_min_ov !== undefined) ? arg4_min_ov : 0.12;
      if (!arg0_evts || arg0_evts.length === 0) return arg0_evts;
      let rad = arg3_allow_remote ? 12.0 : 1.5;
      let sid_bps = this.getSidBps(arg1_idx);
      let kept_segs = [];
      let cur_geom_val = null;
      let cur_shp = null;

      for (let i = 0; i < arg0_evts.length; i++) {
        let ev = arg0_evts[i];
        let g_raw = ev.geom;
        if (g_raw !== null && g_raw !== undefined && g_raw !== "SAME") {
          cur_geom_val = g_raw;
          cur_shp = (typeof g_raw === "object") ? (await lib.repairGeom(g_raw)) : null;
        }
        let sid = ev.state_id;
        if (sid === null || sid === undefined || !cur_shp) continue;
        let t0 = Math.trunc(ev.ts);
        let t1 = (i + 1 < arg0_evts.length) ? Math.trunc(arg0_evts[i + 1].ts) : Math.trunc(arg2_end_ts);
        if (t1 <= t0) continue;
        let sid_int = Math.trunc(sid);
        let ov0 = await this.codedOverlap(arg1_idx, cur_shp, sid_int, t0, rad, arg5_equiv_sids);
        let ov_mid = await this.codedOverlap(arg1_idx, cur_shp, sid_int, Math.floor((t0 + t1)/2), rad, arg5_equiv_sids);
        if (ov0 >= min_ov && ov_mid >= min_ov) {
          kept_segs.push([t0, t1, ev, cur_geom_val, cur_shp]);
          continue;
        }
        let extra_sids = (arg5_equiv_sids && arg5_equiv_sids[sid_int]) ? arg5_equiv_sids[sid_int] : new Set([sid_int]);
        let bp_set = new Set([t0, t1]);
        for (let es of extra_sids) {
          let bps = sid_bps[es] || [];
          for (let x = 0; x < bps.length; x++) {
            if (t0 < bps[x] && bps[x] < t1) bp_set.add(bps[x]);
          }
        }
        let cuts = Array.from(bp_set).sort(function (a, b) { return a - b; });
        for (let j = 0; j < cuts.length - 1; j++) {
          let a = cuts[j];
          let b = cuts[j + 1];
          if (b <= a) continue;
          let ova = await this.codedOverlap(arg1_idx, cur_shp, sid_int, a, rad, arg5_equiv_sids);
          let ovb = await this.codedOverlap(arg1_idx, cur_shp, sid_int, Math.floor((a + b)/2), rad, arg5_equiv_sids);
          if (ova >= min_ov && ovb >= min_ov) kept_segs.push([a, b, ev, cur_geom_val, cur_shp]);
        }
      }
      if (kept_segs.length === 0) return [];

      let merged_segs = [];
      for (let i = 0; i < kept_segs.length; i++) {
        let seg = kept_segs[i];
        let a = seg[0];
        let b = seg[1];
        let ev = seg[2];
        let g_val = seg[3];
        let shp_obj = seg[4];
        if (merged_segs.length > 0) {
          let prev = merged_segs[merged_segs.length - 1];
          let pev = prev[2];
          if (
            prev[1] === a
            && pev.state_id === ev.state_id
            && pev.name === ev.name
            && pev.endonym === ev.endonym
            && (prev[3] === g_val || JSON.stringify(prev[3]) === JSON.stringify(g_val))
            && (await this.codedOverlap(arg1_idx, prev[4], Math.trunc(pev.state_id), Math.floor((prev[0] + b)/2), rad, arg5_equiv_sids)) >= min_ov
          ) {
            prev[1] = b;
            continue;
          }
        }
        merged_segs.push([a, b, ev, g_val, shp_obj]);
      }

      let out = [];
      let last_geom_str = null;
      for (let idx_s = 0; idx_s < merged_segs.length; idx_s++) {
        let ms = merged_segs[idx_s];
        let a = ms[0];
        let ev = ms[2];
        let g_val = ms[3];
        if (out.length > 0 && idx_s > 0 && merged_segs[idx_s - 1][1] < a) {
          out.push({ geom: null, ts: Math.trunc(merged_segs[idx_s - 1][1]) });
        }
        let ev_new = Object.assign({}, ev, { ts: a });
        let g_str = (typeof g_val === "string") ? g_val : JSON.stringify(g_val);
        if (last_geom_str !== null && g_str === last_geom_str && out.length > 0 && out[out.length - 1].geom !== null) {
          ev_new.geom = "SAME";
        } else {
          ev_new.geom = g_val;
          last_geom_str = g_str;
        }
        out.push(ev_new);
      }
      let ts_2026 = lib.uf_time.dateToTs(2026, 1, 1);
      if (merged_segs[merged_segs.length - 1][1] < ts_2026) {
        out.push({ geom: null, ts: Math.trunc(merged_segs[merged_segs.length - 1][1]) });
      }
      //Return statement
      return out;
    },

    /**
     * Applies curated phrase and word-level Spanish diacritic restoration.
     * @alias quipu_helpers.applySpanishDiacritics
     */
    applySpanishDiacritics (arg0_text, arg1_meta) {
      let s = this.cleanSpanishTitle(arg0_text);
      let diac_map = (arg1_meta && arg1_meta.adm2_ascii_diacritics) ? arg1_meta.adm2_ascii_diacritics : {};
      if (!s || Object.keys(diac_map).length === 0) return this.normaliseSpanishParticles(s);
      let full_k = this.stripAccents(s);
      if (diac_map[full_k]) return this.normaliseSpanishParticles(diac_map[full_k]);
      let parts = s.split(/([,\(\)/\-]+|\s+)/).filter(function (p) { return p !== ""; });
      let w_idxs = [];
      let sep_re = /^[,\(\)/\-]+$|^\s+$/;
      for (let i = 0; i < parts.length; i++) {
        if (!sep_re.test(parts[i])) w_idxs.push(i);
      }
      let i = 0;
      let punct_re = /^[,\(\)/\-]+$/;
      while (i < w_idxs.length) {
        let matched = false;
        let spans = [4, 3, 2, 1];
        for (let si = 0; si < spans.length; si++) {
          let span = spans[si];
          if (i + span > w_idxs.length) continue;
          let slice_parts = parts.slice(w_idxs[i], w_idxs[i + span - 1] + 1);
          if (slice_parts.some(function (sp) { return punct_re.test(sp); })) continue;
          let cand_words = [];
          for (let j = i; j < i + span; j++) cand_words.push(this.stripAccents(parts[w_idxs[j]]));
          let cand_k = cand_words.join(" ");
          if (diac_map[cand_k]) {
            let repl_words = diac_map[cand_k].split(/\s+/);
            if (repl_words.length === span) {
              for (let j = 0; j < span; j++) parts[w_idxs[i + j]] = repl_words[j];
              i += span;
              matched = true;
              break;
            }
          }
        }
        if (!matched) i += 1;
      }
      //Return statement
      return this.normaliseSpanishParticles(parts.join(""));
    },

    /**
     * Collects military occupations and ephemeral civil-war rebel polity IDs to suppress.
     * @alias quipu_helpers.buildSuppressedStateSet
     */
    buildSuppressedStateSet (arg0_idx, arg1_meta) {
      let supp = new Set((arg1_meta.suppressed_state_ids || []).map(function (x) { return Math.trunc(x); }));
      let polities = arg0_idx.polities || [];
      for (let i = 0; i < polities.length; i++) {
        let pol = polities[i];
        let names = pol.names || [];
        if (names.some(function (n) { return String(n).toLowerCase().includes("military occupation"); })) {
          supp.add(Math.trunc(pol.state_id));
        }
      }
      //Return statement
      return supp;
    },

    /**
     * Drops SVG raster-trace sliver fragments and fills tiny spike interior holes.
     * @alias quipu_helpers.cleanPlateGeom
     */
    async cleanPlateGeom (arg0_geom, arg1_min_part_area, arg2_min_hole_area) {
      let min_p = (arg1_min_part_area !== undefined) ? arg1_min_part_area : 0.25;
      let min_h = (arg2_min_hole_area !== undefined) ? arg2_min_hole_area : 0.15;
      let g = await lib.repairGeom(arg0_geom);
      if (!g) return null;
      let polys = (g.type === "Polygon") ? [g.coordinates] : (g.coordinates || []);
      let kept = [];
      for (let i = 0; i < polys.length; i++) {
        let rings = polys[i];
        if (!rings || rings.length === 0) continue;
        let outer_a = Math.abs(lib.ringSignedArea(rings[0]));
        if (outer_a < min_p) continue;
        let out_rings = [rings[0]];
        for (let h = 1; h < rings.length; h++) {
          if (Math.abs(lib.ringSignedArea(rings[h])) >= min_h) out_rings.push(rings[h]);
        }
        kept.push({ coordinates: out_rings, type: "Polygon" });
      }
      if (kept.length === 0) return null;
      //Return statement
      return (kept.length > 1) ? (await lib.uGeoms(kept)) : (await lib.repairGeom(kept[0]));
    },

    /**
     * Normalises whitespace, grave-accent typos, and parenthetical spacing in Spanish toponyms.
     * @alias quipu_helpers.cleanSpanishTitle
     */
    cleanSpanishTitle (arg0_text) {
      let s = this.fixMojibake(arg0_text);
      let map = { "à": "á", "è": "é", "ì": "í", "ò": "ó", "ù": "ú", "À": "Á", "È": "É", "Ì": "Í", "Ò": "Ó", "Ù": "Ú", "¡": "j" };
      s = s.replace(/[àèìòùÀÈÌÒÙ¡]/g, function (c) { return map[c] || c; });
      s = s.replace(/\s+/g, " ").trim();
      s = s.replace(/\(\s+/g, "(").replace(/\s+\)/g, ")").replace(/([^\s])\(/g, "$1 (");
      s = s.replace(/Gnral\./g, "General ").replace(/Gnral /g, "General ");
      s = s.replace(/Crnel\./g, "Coronel ").replace(/Dr\./g, "Doctor ");
      //Return statement
      return s.replace(/\s+/g, " ").trim();
    },

    /**
     * Resolves an entity timeline against DefactoIndex, suppressing occupations and enforcing min overlap >= 0.12.
     * @alias quipu_helpers.emitRecord
     */
    async emitRecord (arg0_records, arg1_excluded, arg2_idx, arg3_uid, arg4_intervals, arg5_adm_level, arg6_is_island, arg7_allow_remote, arg8_exclude_sids, arg9_cross_key) {
      if (!arg4_intervals || arg4_intervals.length === 0) return;
      let is_isl = Boolean(arg6_is_island);
      let allow_rem = Boolean(arg7_allow_remote);
      let [evts, reason] = await sc.resolveTimelineWithDefacto(arg4_intervals, arg2_idx, is_isl, allow_rem, true);
      if (reason || !evts || evts.length === 0) {
        arg1_excluded.push({ entity_uid: arg3_uid, reason: reason || "empty_events" });
        return;
      }

      if (arg8_exclude_sids && arg8_exclude_sids.size > 0) {
        let cleaned_evts = [];
        let cur_geom_val = null;
        let last_end = arg4_intervals[arg4_intervals.length - 1].t_end;
        for (let i = 0; i < evts.length; i++) {
          let ev = evts[i];
          let g_raw = ev.geom;
          if (g_raw !== null && g_raw !== undefined && g_raw !== "SAME") cur_geom_val = g_raw;
          let sid = ev.state_id;
          if (sid !== null && sid !== undefined && arg8_exclude_sids.has(Math.trunc(sid)) && cur_geom_val) {
            let t0 = ev.ts;
            let t1 = (i + 1 < evts.length) ? evts[i + 1].ts : last_end;
            if (t1 <= t0) continue;
            let g_ev = await lib.repairGeom(cur_geom_val);
            let repl = g_ev ? (await arg2_idx.expandSovereigntyTransitions(g_ev, t0, t1, is_isl, allow_rem, arg8_exclude_sids)) : [];
            let valid_repl = (repl || []).filter(function (pair) {
              let r_info = pair[1];
              return r_info && r_info.state_id !== null && r_info.state_id !== undefined
                && !arg8_exclude_sids.has(Math.trunc(r_info.state_id))
                && (is_isl || Number(r_info.overlap_ratio || 0.0) > 0.05);
            });
            if (valid_repl.length > 0) {
              for (let x = 0; x < valid_repl.length; x++) {
                cleaned_evts.push(Object.assign({}, ev, {
                  geom: cur_geom_val,
                  state_id: Math.trunc(valid_repl[x][1].state_id),
                  ts: valid_repl[x][0]
                }));
              }
              continue;
            }
            let prev_sid = null;
            for (let k = cleaned_evts.length - 1; k >= 0; k--) {
              if (cleaned_evts[k].state_id !== null && cleaned_evts[k].state_id !== undefined) {
                prev_sid = cleaned_evts[k].state_id;
                break;
              }
            }
            let next_sid = null;
            for (let k = i + 1; k < evts.length; k++) {
              let ns = evts[k].state_id;
              if (ns !== null && ns !== undefined && !arg8_exclude_sids.has(Math.trunc(ns))) {
                next_sid = ns;
                break;
              }
            }
            let bridge_sid = (prev_sid !== null) ? prev_sid : next_sid;
            if (bridge_sid !== null && g_ev) {
              let rad = allow_rem ? 12.0 : 1.5;
              let ov_t0 = await this.codedOverlap(arg2_idx, g_ev, Math.trunc(bridge_sid), t0, rad);
              let ov_mid = await this.codedOverlap(arg2_idx, g_ev, Math.trunc(bridge_sid), Math.floor((t0 + t1)/2), rad);
              if (ov_t0 >= 0.15 && ov_mid >= 0.15) {
                cleaned_evts.push(Object.assign({}, ev, { geom: cur_geom_val, state_id: Math.trunc(bridge_sid) }));
              }
            }
            continue;
          }
          let ev_copy = Object.assign({}, ev);
          if (ev_copy.geom === "SAME" && cur_geom_val && cleaned_evts.length === 0) ev_copy.geom = cur_geom_val;
          cleaned_evts.push(ev_copy);
        }
        evts = cleaned_evts;
      }

      evts = await this.enforceMinOverlap(
        evts,
        arg2_idx,
        arg4_intervals[arg4_intervals.length - 1].t_end,
        allow_rem,
        0.12,
        { 6169: new Set([6169, 6295]) }
      );
      if (!evts.some(function (e) { return e.state_id !== null && e.state_id !== undefined; })) {
        arg1_excluded.push({ entity_uid: arg3_uid, reason: "all_events_suppressed" });
        return;
      }

      let rec = {
        adm_level: Math.trunc(arg5_adm_level),
        allow_remote_polity: allow_rem,
        entity_uid: arg3_uid,
        is_island: is_isl,
        region: "QUIPU",
        timeline: evts
      };
      if (arg9_cross_key) rec.cross_region_key = arg9_cross_key;
      arg0_records.push(rec);
    },

    /**
     * Assigns uncovered target pockets cleanly to the longest-bordering / nearest active division.
     * @alias quipu_helpers.fillGapsByNeighbor
     */
    async fillGapsByNeighbor (arg0_geom_map, arg1_target_mask, arg2_min_gap, arg3_max_gap, arg4_zone_pred, arg5_touch_only) {
      let min_gap = (arg2_min_gap !== undefined) ? arg2_min_gap : 0.005;
      let max_gap = (arg3_max_gap !== undefined) ? arg3_max_gap : 10.0;
      let touch_only = Boolean(arg5_touch_only);
      if (!arg1_target_mask || !arg0_geom_map || Object.keys(arg0_geom_map).length === 0) return arg0_geom_map;
      let curr_u = await lib.uGeoms(Object.values(arg0_geom_map).filter(Boolean));
      let miss = await lib.diffGeom(arg1_target_mask, curr_u);
      if (!miss) return arg0_geom_map;
      let parts = (miss.type === "Polygon") ? [miss] : (miss.coordinates || []).map(function (c) { return { coordinates: c, type: "Polygon" }; });
      let out = Object.assign({}, arg0_geom_map);
      for (let i = 0; i < parts.length; i++) {
        let p = parts[i];
        let pa = this.geomAreaSync(p);
        if (pa < min_gap || pa > max_gap) continue;
        if (arg4_zone_pred && !(await arg4_zone_pred(p))) continue;
        let pb = await GeosFramework.buffer(p, 0.03);
        let best_k = null;
        let best_ov = -1.0;
        let best_neg_d = -1e9;
        for (let [k, g] of Object.entries(out)) {
          if (!g) continue;
          let ov = 0.0;
          let neg_d = 0.0;
          if (await GeosFramework.intersects(g, pb)) {
            let gb = await GeosFramework.buffer(g, 0.03);
            let inter = await lib.clipGeom(gb, pb);
            ov = inter ? this.geomAreaSync(inter) : 0.0;
          } else if (!touch_only) {
            let d = await GeosFramework.distance(g, p);
            if (d > 0.6) continue;
            neg_d = -d;
          } else {
            continue;
          }
          if (ov > best_ov || (ov === best_ov && neg_d > best_neg_d)) {
            best_ov = ov;
            best_neg_d = neg_d;
            best_k = k;
          }
        }
        if (best_k !== null) {
          let u = await this.safeUnion([out[best_k], p]);
          if (u) out[best_k] = u;
        }
      }
      //Return statement
      return out;
    },

    /**
     * Repairs UTF-8-as-Latin1 double-encoded strings common in shapefiles/geoBoundaries.
     * @alias quipu_helpers.fixMojibake
     */
    fixMojibake (arg0_text) {
      let s = String(arg0_text || "").trim();
      if (s.includes("Ã") || s.includes("Â") || s.includes("\uFFFD")) {
        let cand = Buffer.from(s, "latin1").toString("utf8");
        if (!cand.includes("Ã") && !cand.includes("\uFFFD")) return cand;
      }
      //Return statement
      return s;
    },

    /**
     * Computes planar shoelace area synchronously on a polygonal GeoJSON object.
     * @alias quipu_helpers.geomAreaSync
     */
    geomAreaSync (arg0_geom) {
      if (!arg0_geom || !arg0_geom.coordinates) return 0.0;
      let polyArea = function (rings) {
        if (!rings || rings.length === 0) return 0.0;
        let a = Math.abs(lib.ringSignedArea(rings[0]));
        for (let h = 1; h < rings.length; h++) a -= Math.abs(lib.ringSignedArea(rings[h]));
        return Math.max(0.0, a);
      };
      if (arg0_geom.type === "Polygon") return polyArea(arg0_geom.coordinates);
      if (arg0_geom.type === "MultiPolygon") {
        let tot = 0.0;
        for (let i = 0; i < arg0_geom.coordinates.length; i++) tot += polyArea(arg0_geom.coordinates[i]);
        return tot;
      }
      //Return statement
      return 0.0;
    },

    /**
     * Returns dissolved South America DefactoIndex mask for target `state_id`s at `arg1_ts`.
     * @alias quipu_helpers.loadDefactoSaMask
     */
    async loadDefactoSaMask (arg0_idx, arg1_ts, arg2_include_sids) {
      let sa_box = GeosFramework.makeBox(-84.0, -58.0, -50.0, 14.0);
      let cands = arg0_idx.queryActiveCandidates(sa_box, arg1_ts, 0.0);
      let geoms = [];
      for (let i = 0; i < cands.length; i++) {
        let m = cands[i][0];
        let poly = cands[i][1];
        if (arg2_include_sids.has(Math.trunc(m.state_id))) {
          let g = await lib.clipGeom(poly, sa_box);
          if (g) geoms.push(g);
        }
      }
      if (geoms.length === 0) return null;
      let u = await lib.uGeoms(geoms);
      //Return statement
      return u ? (await GeosFramework.buffer(u, 0.01)) : null;
    },

    /**
     * Loads real geographic Panama & Trinidad masks from `shards/JAGUAR.jsonl`.
     * @alias quipu_helpers.loadJaguarPanTriMasks
     */
    async loadJaguarPanTriMasks () {
      let jag_path = path.join(ATLAS_DIR, "shards", "JAGUAR.jsonl");
      if (!fs.existsSync(jag_path)) return [CLIP_PANAMA_COL_BOX, CLIP_TRINIDAD_BOX];
      let ts20 = lib.uf_time.dateToTs(2000, 7, 1);
      let pan_parts = [];
      let tri_parts = [];
      let lines = fs.readFileSync(jag_path, "utf8").split(/\r?\n/);
      for (let i = 0; i < lines.length; i++) {
        let s = lines[i].trim();
        if (!s) continue;
        let rec = JSON.parse(s);
        let u = rec.entity_uid || "";
        if (!u.includes("PAN") && !u.includes("TTO")) continue;
        let cur = null;
        let cg = null;
        let tl = rec.timeline || [];
        for (let x = 0; x < tl.length; x++) {
          let ev = tl[x];
          if (Math.trunc(ev.ts) > ts20) break;
          if (!ev.geom) {
            cur = null;
          } else {
            cur = ev;
            if (ev.geom !== "SAME") cg = ev.geom;
          }
        }
        if (cur && cg) {
          let g = await lib.repairGeom(cg);
          if (g) {
            if (u.includes("PAN")) pan_parts.push(g);
            else tri_parts.push(g);
          }
        }
      }
      let pan_m = (pan_parts.length > 0) ? (await GeosFramework.buffer(await lib.uGeoms(pan_parts), 0.005)) : CLIP_PANAMA_COL_BOX;
      let tri_m = (tri_parts.length > 0) ? (await GeosFramework.buffer(await lib.uGeoms(tri_parts), 0.005)) : CLIP_TRINIDAD_BOX;
      //Return statement
      return [pan_m, tri_m];
    },

    /**
     * Loads exclusive PRETA 1800 mask plus Misiones from `shards/PRETA.jsonl`.
     * @alias quipu_helpers.loadPretaMasks1800
     */
    async loadPretaMasks1800 () {
      let preta_path = path.join(ATLAS_DIR, "shards", "PRETA.jsonl");
      if (!fs.existsSync(preta_path)) return [null, null];
      let ts1800 = lib.uf_time.dateToTs(1800, 7, 1);
      let split_keep = new Set([
        "PRETA::HGIS18C_CHA_cochabamba",
        "PRETA::HGIS18C_CHA_la_paz",
        "PRETA::HGIS18C_CHA_charcas",
        "PRETA::HGIS18C_PER_trujillo",
        "PRETA::HGIS18C_RPL_misiones"
      ]);
      let excl_geoms = [];
      let mis_geoms = [];
      let lines = fs.readFileSync(preta_path, "utf8").split(/\r?\n/);
      for (let i = 0; i < lines.length; i++) {
        let s = lines[i].trim();
        if (!s) continue;
        let rec = JSON.parse(s);
        if (Math.trunc(rec.adm_level !== undefined ? rec.adm_level : 1) !== 1) continue;
        let cur = null;
        let cg = null;
        let tl = rec.timeline || [];
        for (let x = 0; x < tl.length; x++) {
          let ev = tl[x];
          if (Math.trunc(ev.ts) > ts1800) break;
          if (!ev.geom) {
            cur = null;
          } else {
            cur = ev;
            if (ev.geom !== "SAME") cg = ev.geom;
          }
        }
        if (cur && cg) {
          let g = await lib.repairGeom(cg);
          if (g) {
            let u = rec.entity_uid;
            if (u === "PRETA::HGIS18C_RPL_misiones") mis_geoms.push(g);
            else if (!split_keep.has(u)) excl_geoms.push(g);
          }
        }
      }
      let excl_u = (excl_geoms.length > 0) ? (await lib.uGeoms(excl_geoms)) : null;
      let mis_u = (mis_geoms.length > 0) ? (await lib.uGeoms(mis_geoms)) : null;
      //Return statement
      return [excl_u, mis_u];
    },

    /**
     * Lowercases internal Spanish particles and ensures all content words are capitalised.
     * @alias quipu_helpers.normaliseSpanishParticles
     */
    normaliseSpanishParticles (arg0_text) {
      let s = String(arg0_text || "").trim();
      if (!s) return s;
      s = s.replace(/(\s)(De|Del|Y|Al|En)(\s)/g, function (m, a, b, c) { return `${a}${b.toLowerCase()}${c}`; });
      let ok_lower = new Set(["de", "del", "la", "las", "los", "el", "y", "al", "en", "e", "a", "and", "of", "the", "in"]);
      let tokens = s.split(/(\s+)/);
      let out = [];
      let word_idx = 0;
      let prev_word = "";
      let ord_re = /^\d+(st|nd|rd|th|ro|do|er|º)$/i;
      for (let i = 0; i < tokens.length; i++) {
        let tok = tokens[i];
        if (!tok || /^\s+$/.test(tok)) {
          out.push(tok);
          continue;
        }
        let tl = tok.toLowerCase();
        if (word_idx > 0 && (tl === "la" || tl === "las" || tl === "los" || tl === "el") && !tok.startsWith("(")) {
          let prev_tok = out.length >= 2 ? out[out.length - 2] : "";
          if (prev_tok !== "(" && prev_tok !== "-" && prev_tok !== "/" && !prev_tok.endsWith(",") && !prev_tok.endsWith("(") && prev_word.toLowerCase() !== "general" && prev_word.toLowerCase() !== "of") {
            tok = tl;
          }
        } else if (tok[0] === tok[0].toLowerCase() && tok[0] !== tok[0].toUpperCase() && !ok_lower.has(tl) && !ord_re.test(tl)) {
          tok = tok[0].toUpperCase() + tok.slice(1);
        }
        out.push(tok);
        prev_word = tok;
        word_idx += 1;
      }
      //Return statement
      return out.join("");
    },

    /**
     * Parses GeoPackage binary geometry blob, including CurvePolygon/MultiSurface.
     * @alias quipu_helpers.parseGpkgWkb
     */
    async parseGpkgWkb (arg0_blob) {
      if (!arg0_blob || arg0_blob.length < 8) return null;
      let buf = Buffer.isBuffer(arg0_blob) ? arg0_blob : Buffer.from(arg0_blob);
      let wkb_bytes = buf;
      if (buf[0] === 0x47 && buf[1] === 0x50) {
        let env_sizes = [0, 32, 48, 48, 64];
        let off = 8 + (env_sizes[(buf[3] >> 1) & 0x07] || 0);
        wkb_bytes = buf.subarray(off);
      }
      let gj = await GeosFramework.wkbToGeojson(wkb_bytes);
      if (gj) return lib.repairGeom(gj);
      let curved = this.parseCurvedWkb(wkb_bytes);
      //Return statement
      return curved ? (await lib.repairGeom(curved)) : null;
    },

    /**
     * Decodes CurvePolygon (10) / MultiSurface (12) WKB blobs cleanly.
     * @alias quipu_helpers.parseCurvedWkb
     */
    parseCurvedWkb (arg0_buf) {
      if (!arg0_buf || arg0_buf.length < 9) return null;
      let readU32 = function (b, off, le) { return le ? b.readUInt32LE(off) : b.readUInt32BE(off); };
      let readF64 = function (b, off, le) { return le ? b.readDoubleLE(off) : b.readDoubleBE(off); };
      let readRing = function (b, off) {
        let le = (b[off] === 1);
        let wtype = readU32(b, off + 1, le);
        if (wtype === 2 || wtype === 8) {
          let n = readU32(b, off + 5, le);
          let cur = off + 9;
          let pts = [];
          for (let i = 0; i < n; i++) {
            pts.push([readF64(b, cur, le), readF64(b, cur + 8, le)]);
            cur += 16;
          }
          return [pts, cur];
        }
        if (wtype === 9) {
          let n_sub = readU32(b, off + 5, le);
          let cur = off + 9;
          let pts = [];
          for (let i = 0; i < n_sub; i++) {
            let sub = readRing(b, cur);
            if (!sub) return null;
            let s_pts = sub[0];
            cur = sub[1];
            if (pts.length > 0 && s_pts.length > 0 && pts[pts.length - 1][0] === s_pts[0][0] && pts[pts.length - 1][1] === s_pts[0][1]) {
              for (let k = 1; k < s_pts.length; k++) pts.push(s_pts[k]);
            } else {
              for (let k = 0; k < s_pts.length; k++) pts.push(s_pts[k]);
            }
          }
          return [pts, cur];
        }
        return null;
      };

      let le = (arg0_buf[0] === 1);
      let wtype = readU32(arg0_buf, 1, le);
      if (wtype === 10) {
        let n_rings = readU32(arg0_buf, 5, le);
        let off = 9;
        let rings = [];
        for (let i = 0; i < n_rings; i++) {
          let rr = readRing(arg0_buf, off);
          if (!rr) return null;
          let pts = rr[0];
          off = rr[1];
          if (pts.length >= 3) {
            if (pts[0][0] !== pts[pts.length - 1][0] || pts[0][1] !== pts[pts.length - 1][1]) pts.push([pts[0][0], pts[0][1]]);
            rings.push(pts);
          }
        }
        return rings.length > 0 ? { coordinates: rings, type: "Polygon" } : null;
      }
      if (wtype === 12) {
        let n_surf = readU32(arg0_buf, 5, le);
        let off = 9;
        let polys = [];
        for (let i = 0; i < n_surf; i++) {
          let s_le = (arg0_buf[off] === 1);
          let s_type = readU32(arg0_buf, off + 1, s_le);
          if (s_type === 3) {
            let nr = readU32(arg0_buf, off + 5, s_le);
            off += 9;
            let rings = [];
            for (let r = 0; r < nr; r++) {
              let np = readU32(arg0_buf, off, s_le);
              off += 4;
              let pts = [];
              for (let k = 0; k < np; k++) {
                pts.push([readF64(arg0_buf, off, s_le), readF64(arg0_buf, off + 8, s_le)]);
                off += 16;
              }
              if (pts.length >= 3) rings.push(pts);
            }
            if (rings.length > 0) polys.push(rings);
          } else if (s_type === 10) {
            let nr = readU32(arg0_buf, off + 5, s_le);
            off += 9;
            let rings = [];
            for (let r = 0; r < nr; r++) {
              let rr = readRing(arg0_buf, off);
              if (!rr) return null;
              let pts = rr[0];
              off = rr[1];
              if (pts.length >= 3) {
                if (pts[0][0] !== pts[pts.length - 1][0] || pts[0][1] !== pts[pts.length - 1][1]) pts.push([pts[0][0], pts[0][1]]);
                rings.push(pts);
              }
            }
            if (rings.length > 0) polys.push(rings);
          } else {
            return null;
          }
        }
        if (polys.length === 0) return null;
        return (polys.length === 1) ? { coordinates: polys[0], type: "Polygon" } : { coordinates: polys, type: "MultiPolygon" };
      }
      //Return statement
      return null;
    },

    /**
     * Converts OHM ISO/year string to `uf_time` timestamp.
     * @alias quipu_helpers.parseOhmDate
     */
    parseOhmDate (arg0_val, arg1_default_year, arg2_end) {
      let is_end = Boolean(arg2_end);
      if (arg0_val === null || arg0_val === undefined || String(arg0_val).trim() === "") {
        return lib.uf_time.dateToTs(arg1_default_year, 1, 1);
      }
      let m = /^(-?\d{3,4})(?:-(\d{1,2}))?(?:-(\d{1,2}))?$/.exec(String(arg0_val).trim());
      if (!m) return lib.uf_time.dateToTs(arg1_default_year, 1, 1);
      let yr = Math.trunc(Number(m[1]));
      let mo = m[2] ? Math.trunc(Number(m[2])) : (is_end ? 12 : 1);
      let dy = m[3] ? Math.trunc(Number(m[3])) : (is_end ? 31 : 1);
      if (is_end && !m[2]) {
        yr += 1;
        mo = 1;
        dy = 1;
      }
      mo = Math.min(Math.max(mo, 1), 12);
      let max_d = (mo === 2) ? 28 : ((mo === 4 || mo === 6 || mo === 9 || mo === 11) ? 30 : 31);
      dy = Math.min(Math.max(dy, 1), max_d);
      //Return statement
      return lib.uf_time.dateToTs(yr, mo, dy);
    },

    /**
     * Parses tab-delimited CSV/TSV (with optional RFC-4180 double-quoted fields) into array of objects.
     * @alias quipu_helpers.parseTsvDicts
     */
    parseTsvDicts (arg0_text) {
      let text = String(arg0_text || "").replace(/^\uFEFF/, "");
      let parseLine = function (arg0_line) {
        let cols = [];
        let cur = "";
        let in_q = false;
        for (let x = 0; x < arg0_line.length; x++) {
          let ch = arg0_line[x];
          if (in_q) {
            if (ch === "\"") {
              if (x + 1 < arg0_line.length && arg0_line[x + 1] === "\"") {
                cur += "\"";
                x += 1;
              } else {
                in_q = false;
              }
            } else {
              cur += ch;
            }
          } else {
            if (ch === "\t") {
              cols.push(cur);
              cur = "";
            } else if (ch === "\"" && cur.length === 0) {
              in_q = true;
            } else {
              cur += ch;
            }
          }
        }
        cols.push(cur);
        return cols;
      };
      let lines = text.split(/\r?\n/);
      if (lines.length < 2) return [];
      let headers = parseLine(lines[0]);
      let out = [];
      for (let i = 1; i < lines.length; i++) {
        if (!lines[i].trim()) continue;
        let cols = parseLine(lines[i]);
        let obj = {};
        for (let c = 0; c < headers.length; c++) obj[headers[c]] = (cols[c] !== undefined) ? cols[c] : "";
        out.push(obj);
      }
      //Return statement
      return out;
    },

    /**
     * Streams/loads an OHM GeoJSON and returns `[props, geom]` matching `arg1_pred`.
     * Uses byte-chunked streaming for files >= 256 MB to stay well below V8's string limit.
     * @alias quipu_helpers.readFilteredOhmFeats
     */
    async readFilteredOhmFeats (arg0_path, arg1_pred) {
      //Convert from parameters
      let file_path = arg0_path;
      let pred_fn = arg1_pred;

      //Declare local instance variables
      let depth = 0;
      let esc = false;
      let feat_chunks = [];
      let feat_start = -1;
      let finished = false;
      let in_features = false;
      let in_str = false;
      let key_bytes = [];
      let out = [];
      let reading_key = false;
      let saw_features_key = false;
      let top_depth = 0;

      if (!fs.existsSync(file_path)) return [];
      let file_size = fs.statSync(file_path).size;
      if (file_size < 256*1024*1024) {
        let data = lib.loadJson(file_path);
        let feats = data.features || [];
        for (let i = 0; i < feats.length; i++) {
          let feat = feats[i];
          let props = feat.properties || {};
          if (!pred_fn(props)) continue;
          let g = feat.geometry ? (await lib.repairGeom(feat.geometry)) : null;
          if (g) out.push([props, g]);
        }
        //Return statement
        return out;
      }

      let stream = fs.createReadStream(file_path, { highWaterMark: 4*1024*1024 });
      for await (let chunk of stream) {
        let len = chunk.length;
        for (let i = 0; i < len; i++) {
          let b = chunk[i];
          if (!in_features) {
            if (in_str) {
              if (esc) {
                esc = false;
              } else if (b === 0x5C) {
                esc = true;
              } else if (b === 0x22) {
                in_str = false;
                if (reading_key) {
                  reading_key = false;
                  if (Buffer.from(key_bytes).toString("utf8") === "features") saw_features_key = true;
                  key_bytes = [];
                }
              } else if (reading_key && key_bytes.length < 32) {
                key_bytes.push(b);
              }
            } else {
              if (b === 0x22) {
                in_str = true;
                if (top_depth === 1 && !saw_features_key) {
                  reading_key = true;
                  key_bytes = [];
                }
              } else if (b === 0x7B) {
                top_depth += 1;
                saw_features_key = false;
              } else if (b === 0x7D) {
                top_depth -= 1;
                saw_features_key = false;
              } else if (b === 0x5B && top_depth === 1 && saw_features_key) {
                in_features = true;
                depth = 0;
              } else if (saw_features_key && b !== 0x3A && b !== 0x20 && b !== 0x09 && b !== 0x0A && b !== 0x0D) {
                saw_features_key = false;
              }
            }
          } else {
            if (in_str) {
              if (esc) {
                esc = false;
              } else if (b === 0x5C) {
                esc = true;
              } else if (b === 0x22) {
                in_str = false;
              }
            } else {
              if (b === 0x22) {
                in_str = true;
              } else if (b === 0x7B) {
                if (depth === 0) {
                  feat_chunks = [];
                  feat_start = i;
                }
                depth += 1;
              } else if (b === 0x7D) {
                depth -= 1;
                if (depth === 0 && feat_start >= 0) {
                  feat_chunks.push(chunk.subarray(feat_start, i + 1));
                  let feat_obj = JSON.parse(Buffer.concat(feat_chunks).toString("utf8"));
                  let props = feat_obj.properties || {};
                  if (pred_fn(props)) {
                    let g = feat_obj.geometry ? (await lib.repairGeom(feat_obj.geometry)) : null;
                    if (g) out.push([props, g]);
                  }
                  feat_chunks = [];
                  feat_start = -1;
                }
              } else if (b === 0x5D && depth === 0) {
                finished = true;
                break;
              }
            }
          }
        }
        if (finished) break;
        if (in_features && depth > 0 && feat_start >= 0) {
          feat_chunks.push(Buffer.from(chunk.subarray(feat_start)));
          feat_start = 0;
        }
      }
      //Return statement
      return out;
    },

    /**
     * Loads GeoJSON features as `[properties, repaired_geom]` pairs.
     * @alias quipu_helpers.readGeojsonFeats
     */
    async readGeojsonFeats (arg0_path) {
      let data = lib.loadJson(arg0_path);
      let out = [];
      let feats = data.features || [];
      for (let i = 0; i < feats.length; i++) {
        let ft = feats[i];
        let g = ft.geometry ? (await lib.repairGeom(ft.geometry)) : null;
        if (g) out.push([ft.properties || {}, g]);
      }
      //Return statement
      return out;
    },

    /**
     * Reads Shapefile records & geometries from inside a ZIP archive respecting `.cpg`.
     * @alias quipu_helpers.readZipShpFeats
     */
    async readZipShpFeats (arg0_zip_path, arg1_shp_substr, arg2_encoding) {
      let zip = lib.openZip(arg0_zip_path);
      let entries = zip.getEntries();
      let shp_ent = entries.find(function (e) {
        return !e.isDirectory && e.entryName.endsWith(".shp") && e.entryName.includes(arg1_shp_substr);
      });
      if (!shp_ent) throw new Error(`${arg1_shp_substr} not found in ${arg0_zip_path}`);
      let base = shp_ent.entryName.slice(0, -4);
      let enc = arg2_encoding || "utf-8";
      let cpg_ent = entries.find(function (e) { return e.entryName === `${base}.cpg`; });
      if (cpg_ent) {
        let cpg_txt = cpg_ent.getData().toString("ascii").trim().toLowerCase();
        if (cpg_txt.includes("1252") || cpg_txt.includes("latin")) enc = "cp1252";
        else if (cpg_txt.includes("utf")) enc = "utf-8";
      }
      let dbf_ent = entries.find(function (e) { return e.entryName === `${base}.dbf`; });
      //Return statement
      return lib.loadShapefileFeatures(shp_ent.getData(), dbf_ent ? dbf_ent.getData() : undefined, enc);
    },

    /**
     * Cleans geoBoundaries/IPUMS ADM2 division names with full diacritics and English prefixes.
     * @alias quipu_helpers.resolveAdm2Name
     */
    resolveAdm2Name (arg0_raw_name, arg1_meta) {
      let s = this.cleanSpanishTitle(arg0_raw_name);
      let ex_map = arg1_meta.adm2_exact_fixes || {};
      if (ex_map[arg0_raw_name]) {
        return [this.normaliseSpanishParticles(ex_map[arg0_raw_name][0]), this.normaliseSpanishParticles(ex_map[arg0_raw_name][1])];
      }
      if (ex_map[s]) {
        return [this.normaliseSpanishParticles(ex_map[s][0]), this.normaliseSpanishParticles(ex_map[s][1])];
      }
      let m_prov = /^Provincia\s+(del|de\s+la|de\s+los|de)\s+(.+)$/i.exec(s);
      if (m_prov) {
        let prep_s = m_prov[1].toLowerCase();
        let tail_es = this.applySpanishDiacritics(m_prov[2], arg1_meta);
        let endo = `Provincia ${prep_s} ${tail_es}`;
        let t_low = this.stripAccents(tail_es);
        let en = `${tail_es} Province`;
        if (t_low === "antartica chilena") en = "Chilean Antarctica Province";
        else if (t_low === "tierra del fuego") en = "Tierra del Fuego Province";
        return [en, endo];
      }
      let fixed = this.applySpanishDiacritics(s, arg1_meta);
      //Return statement
      return [fixed, fixed];
    },

    /**
     * Cleans CONICET Argentina ADM2 names, restoring Spanish diacritics and English equivalents.
     * @alias quipu_helpers.resolveConicetName
     */
    resolveConicetName (arg0_raw_name, arg1_prov_cod, arg2_prov_label, arg3_meta) {
      let raw = this.cleanSpanishTitle(arg0_raw_name);
      let ex_map = arg3_meta.adm2_exact_fixes || {};
      let exact = ex_map[raw] || ex_map[arg0_raw_name];
      if (exact) return [this.normaliseSpanishParticles(exact[0]), this.normaliseSpanishParticles(exact[1])];
      let m_sec = /^(?:secci[oó]n|seccion)\s*0*(\d+)$/i.exec(raw);
      if (m_sec && arg1_prov_cod === "02") {
        let n = Math.trunc(Number(m_sec[1]));
        return [`Buenos Aires Electoral Section ${n}`, `Sección Electoral ${n} (Buenos Aires)`];
      }
      let m_circ = /^circ\.?\s*0*(\d+)$/i.exec(raw);
      if (m_circ && arg1_prov_cod === "02") {
        let n = Math.trunc(Number(m_circ[1]));
        return [`Buenos Aires Electoral Circuit ${n}`, `Circunscripción Electoral ${n} (Buenos Aires)`];
      }
      let m_de = /^d\.e\.?\s*0*(\d+)$/i.exec(raw);
      if (m_de && arg1_prov_cod === "02") {
        let n = Math.trunc(Number(m_de[1]));
        return [`Buenos Aires School District ${n}`, `Distrito Escolar ${n} (Buenos Aires)`];
      }
      let m_com = /^comuna\s*0*(\d+)$/i.exec(raw);
      if (m_com && arg1_prov_cod === "02") {
        let n = Math.trunc(Number(m_com[1]));
        return [`Commune ${n} (Buenos Aires)`, `Comuna ${n} (Buenos Aires)`];
      }
      if (/^[IVXLCDM]+$/.test(raw) && raw.length <= 5) {
        return [`Department ${raw} (${arg2_prov_label})`, `Departamento ${raw} (${arg2_prov_label})`];
      }
      let m_rom_sub = /^([IVXLCDM]{1,4})\s+(.+)$/.exec(raw);
      if (m_rom_sub && !raw.startsWith("Iguaz") && !raw.startsWith("Isch") && !raw.startsWith("Indep") && !raw.startsWith("Itat")) {
        let tail = this.applySpanishDiacritics(m_rom_sub[2], arg3_meta);
        return [`Department ${m_rom_sub[1]} – ${tail} (${arg2_prov_label})`, `Departamento ${m_rom_sub[1]} – ${tail} (${arg2_prov_label})`];
      }
      if (/^\d+$/.test(raw)) {
        let n = Math.trunc(Number(raw));
        return [`Section ${n} (${arg2_prov_label})`, `Sección ${n} (${arg2_prov_label})`];
      }
      let r_low = raw.toLowerCase();
      if (r_low.startsWith("territorio nacional de ") || r_low.startsWith("territorio nacional del ")) {
        let tail = this.applySpanishDiacritics(raw.replace(/^territorio nacional del?\s+/i, ""), arg3_meta);
        return [`National Territory of ${tail}`, `Territorio Nacional de ${tail}`];
      }
      raw = raw.replace(/\?/g, "").trim();
      let fixed = this.applySpanishDiacritics(raw, arg3_meta);
      //Return statement
      return [fixed, fixed];
    },

    /**
     * Repairs and unions geometries into a clean normalised Polygonal GeoJSON.
     * @alias quipu_helpers.safeUnion
     */
    async safeUnion (arg0_geoms) {
      let u = await lib.uGeoms(arg0_geoms);
      //Return statement
      return u ? (await sc.repairAndNormaliseGeom(u)) : null;
    },

    /**
     * Returns an uppercase ASCII UID slug.
     * @alias quipu_helpers.slugify
     */
    slugify (arg0_text) {
      let s = this.stripAccents(arg0_text).toUpperCase().replace(/ /g, "_").replace(/[^A-Z0-9_]/g, "").slice(0, 64);
      //Return statement
      return s || "UNIT";
    },

    /**
     * Lowercase ASCII-folded key for dictionary lookups.
     * @alias quipu_helpers.stripAccents
     */
    stripAccents (arg0_text) {
      let s = String(arg0_text || "").normalize("NFD").replace(/\p{Mn}/gu, "");
      //Return statement
      return s.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();
    }
  };

  module.exports = quipu_helpers;
}
