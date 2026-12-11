"use strict";

/**
 * Shared unfiltered DefactoIndex dynamic clipping and OHM helpers for 1919-1949 MAGNETIC extractors.
 * @module magnetic/mag_iw_common
 */

let path = require("node:path");

let lib = require("../region_extractor_lib");
let mc = require("./mag_common");

let GeosFramework = lib.GeosFramework;
let approxKm2 = lib.approxKm2;
let cleanName = mc.cleanName;
let clipGeom = mc.clipGeom;
let repairGeom = lib.repairGeom;
let sc = lib.sc;
let slugUid = mc.slugUid;
let ts = lib.ts;
let uf_time = lib.uf_time;
let unionGeoms = mc.unionGeoms;

let IW_TABLES_PATH = path.resolve(__dirname, "../../config/regions/magnetic_interwar_ww2_tables.json5");
let _IW_TABLES = null;


/**
 * Loads curated interwar/WWII lookup tables once per worker.
 * @alias magnetic.mag_iw_common.getIwTables
 * @returns {Object}
 */
function getIwTables () {
  if (!_IW_TABLES) _IW_TABLES = sc.loadJson5(IW_TABLES_PATH);
  //Return statement
  return _IW_TABLES;
}


/**
 * Parses an OHM ISO/partial date string to a UF timestamp.
 * @alias magnetic.mag_iw_common.parseOhmTs
 * @param {*} arg0_str
 * @param {number|null} arg1_fallback
 * @param {boolean} [arg2_is_end=false]
 * @returns {number|null}
 */
function parseOhmTs (arg0_str, arg1_fallback, arg2_is_end) {
  //Convert from parameters
  let fallback = arg1_fallback;
  let is_end = Boolean(arg2_is_end);
  let raw = String(arg0_str || "").trim();

  //Declare local instance variables.
  let m = /^(-?\d{4})(?:-(\d{1,2})(?:-(\d{1,2}))?)?/.exec(raw);

  if (!raw || !m) {
    //Return statement
    return fallback;
  }
  let yr = parseInt(m[1], 10);
  if (is_end) {
    if (!m[2]) {
      //Return statement
      return ts(yr + 1, 1, 1);
    }
    let mo_end = Math.max(1, Math.min(12, parseInt(m[2], 10)));
    if (!m[3]) {
      let next_yr = mo_end === 12 ? yr + 1 : yr;
      let next_mo = mo_end === 12 ? 1 : mo_end + 1;

      //Return statement
      return ts(next_yr, next_mo, 1);
    }
    let dy_end = Math.max(1, Math.min(31, parseInt(m[3], 10)));

    //Return statement
    return ts(yr, mo_end, dy_end);
  }
  let mo = m[2] ? Math.max(1, Math.min(12, parseInt(m[2], 10))) : 1;
  let dy = m[3] ? Math.max(1, Math.min(31, parseInt(m[3], 10))) : 1;

  //Return statement
  return ts(yr, mo, dy);
}


/**
 * Converts ALL-CAPS MPIDR Kreise spelling safely into clean German Title Case.
 * @alias magnetic.mag_iw_common.cleanMpidrName
 * @param {string} arg0_raw
 * @param {Object} arg1_spell_fix
 * @returns {string}
 */
function cleanMpidrName (arg0_raw, arg1_spell_fix) {
  //Convert from parameters
  let raw = cleanName(arg0_raw || "");
  let spell_fix = arg1_spell_fix || {};

  //Declare local instance variables.
  let up = raw.toUpperCase();

  if (spell_fix[up]) {
    //Return statement
    return spell_fix[up];
  }
  let s = raw.replace(/AE/g, "Ä").replace(/OE/g, "Ö").replace(/UE/g, "Ü");
  if (raw === up) {
    s = raw.toLowerCase().replace(/(^|[\s\-\/])(\S)/g, (arg0_m, arg1_sep, arg2_ch) => `${arg1_sep}${arg2_ch.toUpperCase()}`);
    s = s.replace(/Oe/g, "Ö").replace(/Ae/g, "Ä").replace(/Ue/g, "Ü");
  }

  //Return statement
  return s;
}


/**
 * Discovers ALL exact `state_id`s in unfiltered `DefactoIndex` overlapping sample points in `[t0, t1)`.
 * @alias magnetic.mag_iw_common.collectSidsAtPointsExact
 * @param {Object} arg0_proxy
 * @param {Array<Array<number>>} arg1_pts
 * @param {number} arg2_t0
 * @param {number|null} arg3_t1
 * @returns {Promise<Array<number>>}
 */
async function collectSidsAtPointsExact (arg0_proxy, arg1_pts, arg2_t0, arg3_t1) {
  //Convert from parameters
  let base_idx = arg0_proxy.base || arg0_proxy;
  let pts = arg1_pts || [];
  let t0 = Number(arg2_t0);
  let t1 = (arg3_t1 !== null && arg3_t1 !== undefined) ? Number(arg3_t1) : uf_time.dateToTs(2026, 1, 2);

  //Declare local instance variables.
  let checked = new Set();
  let found = new Set();

  for (let i = 0; i < base_idx.intervals.length; i++) {
    let iv = base_idx.intervals[i];
    if (Number(iv.t_end) <= t0 || Number(iv.t_start) >= t1) continue;
    let sid = Number(iv.state_id);
    if (found.has(sid)) continue;
    let gidx = Number(iv.geom_idx);
    let ckey = `${sid}\u0000${gidx}`;
    if (checked.has(ckey)) continue;
    checked.add(ckey);
    let poly = base_idx.getGeom(gidx);
    if (!poly) continue;
    let bb = GeosFramework.bounds(poly);
    if (!bb) continue;
    for (let x = 0; x < pts.length; x++) {
      let [px, py] = pts[x];
      if (px < bb[0] || px > bb[2] || py < bb[1] || py > bb[3]) continue;
      if (await GeosFramework.intersects(poly, { type: "Point", coordinates: [px, py] })) {
        found.add(sid);
        break;
      }
    }
  }

  //Return statement
  return Array.from(found).sort((a, b) => a - b);
}


/**
 * Builds polity union at `target_ts` using unfiltered `DefactoIndex`.
 * @alias magnetic.mag_iw_common.getBasePolityUnion
 * @param {Object} arg0_proxy
 * @param {number} arg1_sid
 * @param {number} arg2_ts
 * @returns {Promise<Object|null>}
 */
async function getBasePolityUnion (arg0_proxy, arg1_sid, arg2_ts) {
  //Convert from parameters
  let base_idx = arg0_proxy.base || arg0_proxy;
  let sid = Number(arg1_sid);
  let target_ts = Number(arg2_ts);

  //Declare local instance variables.
  let parts = [];

  for (let i = 0; i < base_idx.intervals.length; i++) {
    let iv = base_idx.intervals[i];
    if (Number(iv.state_id) !== sid) continue;
    if (Number(iv.t_start) <= target_ts && target_ts < Number(iv.t_end)) {
      let g = base_idx.getGeom(iv.geom_idx);
      if (g) parts.push(g);
    }
  }

  //Return statement
  return parts.length > 0 ? await unionGeoms(parts) : null;
}


/**
 * Emits subadmin records dynamically clipped against unfiltered `base_idx` polities, creating separate entities per `(unit, state_id)` across demarcation lines.
 * @alias magnetic.mag_iw_common.emitDefactoClippedSlice
 * @param {Array<Object>} arg0_out
 * @param {Array<Object>} arg1_excluded
 * @param {Object} arg2_proxy
 * @param {Object} arg3_meta
 * @param {Array} arg4_items
 * @param {string} arg5_uid_prefix
 * @param {number} arg6_t_start
 * @param {number|null} arg7_t_end
 * @param {number} arg8_adm_level
 * @param {string} arg9_source
 * @param {Array<number>|null} arg10_sid_whitelist
 * @param {number} [arg11_simplify_tol=0.002]
 * @param {number} [arg12_min_km2]
 * @param {Object|null} [arg13_sid_masks=null]
 * @returns {Promise<number>}
 */
async function emitDefactoClippedSlice (
  arg0_out,
  arg1_excluded,
  arg2_proxy,
  arg3_meta,
  arg4_items,
  arg5_uid_prefix,
  arg6_t_start,
  arg7_t_end,
  arg8_adm_level,
  arg9_source,
  arg10_sid_whitelist,
  arg11_simplify_tol,
  arg12_min_km2,
  arg13_sid_masks
) {
  //Convert from parameters
  let adm_level = Number(arg8_adm_level);
  let base_idx = arg2_proxy.base || arg2_proxy;
  let default_src = String(arg9_source || "");
  let default_t0 = Number(arg6_t_start);
  let default_t1 = (arg7_t_end !== null && arg7_t_end !== undefined) ? Number(arg7_t_end) : uf_time.dateToTs(2026, 1, 2);
  let meta = arg3_meta;
  let min_km2 = (arg12_min_km2 !== undefined && arg12_min_km2 !== null) ? Number(arg12_min_km2) : (adm_level === 3 ? 0.35 : (adm_level === 2 ? 2.5 : 10.0));
  let sid_masks = arg13_sid_masks || null;
  let simplify_tol = (arg11_simplify_tol !== undefined && arg11_simplify_tol !== null) ? Number(arg11_simplify_tol) : 0.002;
  let uid_prefix = String(arg5_uid_prefix || "MAG_IW");

  //Declare local instance variables.
  let added = 0;
  let global_bb = [Infinity, Infinity, -Infinity, -Infinity];
  let global_t0 = Infinity;
  let global_t1 = -Infinity;
  let items = [];
  let sid_set = arg10_sid_whitelist ? new Set(arg10_sid_whitelist.map((arg0_s) => Number(arg0_s))) : null;

  for (let i = 0; i < arg4_items.length; i++) {
    let raw_it = arg4_items[i];
    let raw_g = null;
    let raw_nm = "";
    let raw_end = "";
    let is_isl_flag = false;
    let it_t0 = default_t0;
    let it_t1 = default_t1;
    let it_src = default_src;
    let it_gkey = null;

    if (Array.isArray(raw_it)) {
      [raw_g, raw_nm, raw_end, is_isl_flag] = raw_it;
    } else if (raw_it && typeof raw_it === "object") {
      raw_g = raw_it.geom;
      raw_nm = raw_it.name || "";
      raw_end = raw_it.endonym || raw_nm;
      is_isl_flag = Boolean(raw_it.is_island);
      if (raw_it.t_start !== undefined && raw_it.t_start !== null) it_t0 = Number(raw_it.t_start);
      if (raw_it.t_end !== undefined && raw_it.t_end !== null) it_t1 = Number(raw_it.t_end);
      if (raw_it.source) it_src = String(raw_it.source);
      if (raw_it.group_key) it_gkey = String(raw_it.group_key);
    }

    if (!raw_g || it_t1 <= it_t0) continue;
    let nm = cleanName(mc.toLatinName(raw_nm));
    let endo = cleanName(raw_end) || nm;
    if (!nm || sc.BAD_NAME_RE.test(nm) || nm.length < 2 || nm.indexOf("?") !== -1 || endo.indexOf("?") !== -1) continue;

    let gi = raw_g;
    if (simplify_tol > 0) {
      let gs = await GeosFramework.simplify(gi, simplify_tol);
      if (gs) gi = gs;
    }
    gi = GeosFramework.extractPolygonalGeojson(await repairGeom(gi));
    if (!gi || (await approxKm2(gi)) < min_km2) continue;

    let [is_isl, is_rem] = mc.detectIslandRemote(nm, meta, is_isl_flag, false);
    let bb = GeosFramework.bounds(gi);
    if (!bb) continue;
    if (it_t0 < global_t0) global_t0 = it_t0;
    if (it_t1 > global_t1) global_t1 = it_t1;
    if (bb[0] < global_bb[0]) global_bb[0] = bb[0];
    if (bb[1] < global_bb[1]) global_bb[1] = bb[1];
    if (bb[2] > global_bb[2]) global_bb[2] = bb[2];
    if (bb[3] > global_bb[3]) global_bb[3] = bb[3];
    items.push({
      adm_level: adm_level,
      bb: bb,
      endonym: endo,
      geom: gi,
      gkey: it_gkey || `${nm}\u0000${i}`,
      is_island: is_isl,
      is_remote: is_rem,
      name: nm,
      source: it_src,
      t0: it_t0,
      t1: it_t1
    });
  }

  if (items.length === 0) {
    //Return statement
    return 0;
  }

  let clip_rect = [global_bb[0] - 0.02, global_bb[1] - 0.02, global_bb[2] + 0.02, global_bb[3] + 0.02];
  let item_boxes = items.map((arg0_it) => arg0_it.bb);
  let item_tree = GeosFramework.buildSpatialIndex(item_boxes);
  let raw_clip_cache = new Map();
  let sid_mask_bounds = new Map();
  if (sid_masks) {
    for (let k of Object.keys(sid_masks)) {
      if (sid_masks[k]) sid_mask_bounds.set(Number(k), GeosFramework.bounds(sid_masks[k]));
    }
  }
  let target_intervals = new Map();
  let unique_targets_by_sid = new Map();

  for (let i = 0; i < base_idx.intervals.length; i++) {
    let iv = base_idx.intervals[i];
    let sid = Number(iv.state_id);
    if (sid_set && !sid_set.has(sid)) continue;
    let s0_iv = Number(iv.t_start);
    let s1_iv = Number(iv.t_end);
    if (s1_iv <= global_t0 || s0_iv >= global_t1) continue;

    let gidx = Number(iv.geom_idx);
    let rkey = `${sid}\u0000${gidx}`;
    let tid = null;
    if (raw_clip_cache.has(rkey)) {
      tid = raw_clip_cache.get(rkey);
    } else {
      let s_poly = base_idx.getGeom(gidx);
      let s_box = s_poly ? GeosFramework.bounds(s_poly) : null;
      if (!s_poly || !s_box || s_box[2] < clip_rect[0] || s_box[0] > clip_rect[2] || s_box[3] < clip_rect[1] || s_box[1] > clip_rect[3]) {
        raw_clip_cache.set(rkey, -1);
        continue;
      }
      let m_box = sid_mask_bounds.get(sid);
      if (m_box && (s_box[2] < m_box[0] || s_box[0] > m_box[2] || s_box[3] < m_box[1] || s_box[1] > m_box[3])) {
        raw_clip_cache.set(rkey, -1);
        continue;
      }
      let g_target = await GeosFramework.clipByRect(s_poly, clip_rect[0], clip_rect[1], clip_rect[2], clip_rect[3]);
      if (!g_target) {
        raw_clip_cache.set(rkey, -1);
        continue;
      }
      if (sid_masks && sid_masks[sid]) {
        g_target = GeosFramework.extractPolygonalGeojson(await clipGeom(g_target, sid_masks[sid]));
        if (!g_target) {
          raw_clip_cache.set(rkey, -1);
          continue;
        }
      }
      let t_area = await GeosFramework.area(g_target);
      let t_bb = GeosFramework.bounds(g_target);
      if (!t_bb || t_area <= 0) {
        raw_clip_cache.set(rkey, -1);
        continue;
      }
      let sid_list = unique_targets_by_sid.get(sid);
      if (!sid_list) {
        sid_list = [];
        unique_targets_by_sid.set(sid, sid_list);
      }
      let matched_id = -1;
      for (let x = 0; x < sid_list.length; x++) {
        let cand = sid_list[x];
        if (Math.abs(cand.area - t_area) > Math.max(1e-6, t_area*1e-4)) continue;
        if (
          Math.abs(cand.bb[0] - t_bb[0]) > 1e-3 ||
          Math.abs(cand.bb[1] - t_bb[1]) > 1e-3 ||
          Math.abs(cand.bb[2] - t_bb[2]) > 1e-3 ||
          Math.abs(cand.bb[3] - t_bb[3]) > 1e-3
        ) {
          continue;
        }
        if ((await GeosFramework.equalsExact(g_target, cand.geom, 1e-4)) || !(await sc.isGeomMateriallyChanged(cand.geom, g_target, 0.002, 1.0))) {
          matched_id = cand.id;
          break;
        }
      }
      if (matched_id === -1) {
        matched_id = sid_list.length;
        sid_list.push({ id: matched_id, geom: g_target, area: t_area, bb: t_bb });
      }
      raw_clip_cache.set(rkey, matched_id);
      tid = matched_id;
    }

    if (tid === null || tid < 0) continue;
    let tkey = `${sid}\u0000${tid}`;
    if (!target_intervals.has(tkey)) target_intervals.set(tkey, []);
    target_intervals.get(tkey).push([Math.max(s0_iv, global_t0), Math.min(s1_iv, global_t1)]);
  }

  let grouped_slices = new Map();
  let target_keys = Array.from(target_intervals.keys()).sort();
  for (let i = 0; i < target_keys.length; i++) {
    let tkey = target_keys[i];
    let sep = tkey.indexOf("\u0000");
    let sid = Number(tkey.slice(0, sep));
    let tid = Number(tkey.slice(sep + 1));
    let target = unique_targets_by_sid.get(sid)[tid];
    let spans = target_intervals.get(tkey);
    spans.sort((a, b) => (a[0] - b[0]) || (a[1] - b[1]));
    let merged_spans = [];
    for (let x = 0; x < spans.length; x++) {
      let [a0, a1] = spans[x];
      if (a1 <= a0) continue;
      if (merged_spans.length > 0 && a0 <= merged_spans[merged_spans.length - 1][1] + 2*1440) {
        if (a1 > merged_spans[merged_spans.length - 1][1]) merged_spans[merged_spans.length - 1][1] = a1;
      } else {
        merged_spans.push([a0, a1]);
      }
    }
    if (merged_spans.length === 0) continue;

    let hit_idxs = item_tree.search(target.bb[0], target.bb[1], target.bb[2], target.bb[3]);
    if (hit_idxs.length === 0) continue;

    let prep = await GeosFramework.createPrepared(target.geom);
    if (!prep) continue;
    try {
      for (let x = 0; x < hit_idxs.length; x++) {
        let it_idx = Number(hit_idxs[x]);
        let it = items[it_idx];
        let ov_spans = [];
        for (let y = 0; y < merged_spans.length; y++) {
          let c0 = Math.max(it.t0, merged_spans[y][0]);
          let c1 = Math.min(it.t1, merged_spans[y][1]);
          if (c1 > c0) ov_spans.push([c0, c1]);
        }
        if (ov_spans.length === 0) continue;
        if (!prep.intersects(it.geom)) continue;

        let g_use = null;
        if (prep.covers(it.geom)) {
          g_use = it.geom;
        } else {
          let gc = GeosFramework.extractPolygonalGeojson(await clipGeom(it.geom, target.geom));
          if (!gc || (await approxKm2(gc)) < min_km2) continue;
          g_use = gc;
        }
        let g_area = await GeosFramework.area(g_use);
        let out_k = `${it.gkey}\u0000${sid}`;
        if (!grouped_slices.has(out_k)) grouped_slices.set(out_k, { item: it, sid: sid, slices: [] });
        let out_arr = grouped_slices.get(out_k).slices;
        for (let y = 0; y < ov_spans.length; y++) {
          out_arr.push([ov_spans[y][0], ov_spans[y][1], g_use, g_area, it.name, it.endonym, it.source]);
        }
      }
    } finally {
      prep.destroy();
    }
  }

  let seen_uids = {};
  let sorted_keys = Array.from(grouped_slices.keys()).sort();
  for (let i = 0; i < sorted_keys.length; i++) {
    let grp = grouped_slices.get(sorted_keys[i]);
    let slices = grp.slices;
    slices.sort((a, b) => (a[0] - b[0]) || (b[3] - a[3]));

    let has_overlap = false;
    let max_end_seen = -Infinity;
    for (let x = 0; x < slices.length; x++) {
      if (x > 0 && slices[x][0] < max_end_seen) {
        has_overlap = true;
        break;
      }
      if (slices[x][1] > max_end_seen) max_end_seen = slices[x][1];
    }
    if (has_overlap) {
      let bp_set = new Set();
      for (let x = 0; x < slices.length; x++) {
        bp_set.add(slices[x][0]);
        bp_set.add(slices[x][1]);
      }
      let bps = Array.from(bp_set).sort((a, b) => a - b);
      let resolved = [];
      for (let k = 0; k < bps.length - 1; k++) {
        let a0 = bps[k];
        let a1 = bps[k + 1];
        if (a1 <= a0) continue;
        let act = [];
        for (let x = 0; x < slices.length; x++) {
          if (slices[x][0] <= a0 && slices[x][1] >= a1) act.push(slices[x]);
        }
        if (act.length === 0) continue;
        if (act.length === 1) {
          let sl = act[0];
          resolved.push([a0, a1, sl[2], sl[3], sl[4], sl[5], sl[6]]);
        } else {
          let unique_gs = [];
          let seen_refs = new Set();
          let best_sl = act[0];
          for (let x = 0; x < act.length; x++) {
            let sl = act[x];
            if (!seen_refs.has(sl[2])) {
              seen_refs.add(sl[2]);
              unique_gs.push(sl[2]);
            }
            if (sl[3] > best_sl[3] || (sl[3] === best_sl[3] && sl[0] > best_sl[0])) best_sl = sl;
          }
          let merged_g = (unique_gs.length === 1)
            ? unique_gs[0]
            : GeosFramework.extractPolygonalGeojson(await unionGeoms(unique_gs));
          if (!merged_g) continue;
          let merged_a = await GeosFramework.area(merged_g);
          resolved.push([a0, a1, merged_g, merged_a, best_sl[4], best_sl[5], best_sl[6]]);
        }
      }
      slices = resolved;
    }

    let coalesced = [];
    for (let x = 0; x < slices.length; x++) {
      let [s0, s1, g_use, , s_nm, s_end, s_src] = slices[x];
      if (coalesced.length > 0) {
        let prev = coalesced[coalesced.length - 1];
        if (s0 < prev[1]) s0 = prev[1];
        if (s1 <= s0) continue;
        let same_meta = (prev[3] === s_nm && prev[4] === s_end && prev[5] === s_src);
        let same_g = (g_use === prev[2]) || (await GeosFramework.equalsExact(g_use, prev[2], 1e-4));
        if (!same_g && !(await sc.isGeomMateriallyChanged(prev[2], g_use, 0.008, 2.5))) same_g = true;
        if (s0 <= prev[1] + 2*1440 && same_meta && same_g) {
          prev[1] = Math.max(prev[1], s1);
          continue;
        }
      }
      coalesced.push([s0, s1, g_use, s_nm, s_end, s_src]);
    }

    if (coalesced.length === 0) continue;
    let events = [];
    let prev_end = null;
    let prev_gj = null;
    for (let x = 0; x < coalesced.length; x++) {
      let [s0, s1, g_raw, s_nm, s_end, s_src] = coalesced[x];
      if (prev_end !== null && s0 > prev_end + 2*1440) {
        events.push({ ts: prev_end, geom: null });
        prev_gj = null;
      } else if (prev_end !== null && s0 > prev_end) {
        s0 = prev_end;
      }
      let gj_clean = sc.geomToCleanGeojson(g_raw, 4);
      if (!gj_clean) continue;
      let is_same = (prev_gj !== null && JSON.stringify(gj_clean) === JSON.stringify(prev_gj));
      events.push({
        ts: Math.trunc(s0),
        state_id: grp.sid,
        adm_level: adm_level,
        name: s_nm,
        endonym: s_end,
        source: s_src,
        geom: is_same ? "SAME" : gj_clean
      });
      prev_end = Math.trunc(s1);
      prev_gj = gj_clean;
    }

    if (events.length === 0) continue;
    if (prev_end !== null && prev_end < uf_time.dateToTs(2026, 1, 1)) {
      events.push({ ts: prev_end, geom: null });
    }
    let yr0 = uf_time.tsToDate(events[0].ts)[0];
    let uid = slugUid(uid_prefix, `${grp.item.name}_${yr0}_S${grp.sid}`);
    seen_uids[uid] = (seen_uids[uid] || 0) + 1;
    if (seen_uids[uid] > 1) uid = `${uid}_${seen_uids[uid]}`;

    arg0_out.push({
      entity_uid: uid,
      region: "MAGNETIC",
      adm_level: adm_level,
      is_island: grp.item.is_island,
      allow_remote_polity: grp.item.is_remote,
      timeline: events
    });
    added += 1;
  }
  console.log(`  [iw-clip] ${uid_prefix} (L${adm_level}): +${added}`);

  //Return statement
  return added;
}


/**
 * Merges and clamps overlapping or truncated versions per key inside `[t_min, t_max)`.
 * @alias magnetic.mag_iw_common.coalesceNamedOhmVersions
 * @param {Map<string, Array<Object>>} arg0_by_name
 * @param {number} arg1_t_min
 * @param {number} arg2_t_max
 * @returns {Map<string, Array<Object>>}
 */
function coalesceNamedOhmVersions (arg0_by_name, arg1_t_min, arg2_t_max) {
  //Convert from parameters
  let by_name = arg0_by_name;
  let t_max = arg2_t_max;
  let t_min = arg1_t_min;

  //Declare local instance variables.
  let out_map = new Map();

  for (let [nm, vers] of by_name.entries()) {
    let sorted = vers.slice().sort((a, b) => a.sd - b.sd);
    let kept = [];
    for (let i = 0; i < sorted.length; i++) {
      let cur = Object.assign({}, sorted[i]);
      let s0 = Math.max(t_min, cur.sd);
      let s1 = Math.min(t_max, cur.ed);
      if (kept.length > 0) {
        let prev = kept[kept.length - 1];
        if (s0 < prev.ed) {
          if (s0 > prev.sd) prev.ed = s0;
          else s0 = prev.ed;
        }
        if (s0 > prev.ed && (s0 - prev.ed) < 95*1440) prev.ed = s0;
      }
      if (s1 > s0) {
        cur.sd = s0;
        cur.ed = s1;
        kept.push(cur);
      }
    }
    if (kept.length > 0) out_map.set(nm, kept);
  }

  //Return statement
  return out_map;
}


/**
 * Builds cleaned, date-normalised OHM DE2 Regierungsbezirke items and union masks for Weimar and Reich eras.
 * @alias magnetic.mag_iw_common.normaliseOhmDe2Items
 * @param {Array<Object>} arg0_ohm_de2
 * @param {Object|null} arg1_berlin_20_g
 * @param {Object} arg2_rb_meta
 * @param {number} arg3_t_start_iw
 * @param {number} arg4_t_ve
 * @returns {Promise<Object>}
 */
async function normaliseOhmDe2Items (arg0_ohm_de2, arg1_berlin_20_g, arg2_rb_meta, arg3_t_start_iw, arg4_t_ve) {
  //Convert from parameters
  let berlin_20_g = arg1_berlin_20_g;
  let ohm_de2 = arg0_ohm_de2 || [];
  let rb_meta = arg2_rb_meta || {};
  let t_start_iw = arg3_t_start_iw;
  let t_ve = arg4_t_ve;

  //Declare local instance variables.
  let extend_rbs = new Set([
    "Regierungsbezirk Lüneburg", "Regierungsbezirk Hildesheim", "Regierungsbezirk Allenstein",
    "Regierungsbezirk Frankfurt", "Regierungsbezirk Kassel", "Regierungsbezirk Wiesbaden",
    "Regierungsbezirk Erfurt", "Regierungsbezirk Merseburg", "Provinz Oberhessen",
    "Landeskommissärbezirk Freiburg", "Landeskommissärbezirk Karlsruhe",
    "Landeskommissärbezirk Konstanz", "Landeskommissärbezirk Mannheim",
    "Regierungsbezirk Köslin", "Regierungsbezirk Liegnitz", "Regierungsbezirk Gumbinnen",
    "Regierungsbezirk Zichenau", "Regierungsbezirk Hannover", "Regierungsbezirk Magdeburg",
    "Regierungsbezirk Potsdam", "Regierungsbezirk Pfalz", "Regierungsbezirk Trier"
  ]);
  let grenzmark_g = null;
  let kalisch_rb_g = null;
  let litz_rb_g = null;
  let posen_rb_g = null;
  let rb_by_name = new Map();
  let stettin_32_g = null;
  let stralsund_32_g = null;

  for (let i = 0; i < ohm_de2.length; i++) {
    let ft = ohm_de2[i];
    let p = ft.properties || {};
    let nm = cleanName(p.name || "");
    if (!nm || !ft.geometry) continue;
    let raw_sd = String(p.start_date || "").trim();
    let raw_ed = String(p.end_date || "").trim();
    if (nm === "Regierungsbezirk Merseburg" && raw_sd === "1929-05-01" && raw_ed === "1935") continue;
    let g = await mc.cleanSimpleGeom(ft.geometry);
    if (!g) continue;

    if (nm === "Regierungsbezirk Grenzmark Posen-Westpreußen") grenzmark_g = g;
    if (nm === "Regierungsbezirk Stettin" && raw_sd === "1874") stettin_32_g = g;
    if (nm === "Regierungsbezirk Stralsund" && raw_sd === "1874") stralsund_32_g = g;

    let sd = parseOhmTs(raw_sd, ts(1900));
    let ed = parseOhmTs(raw_ed, t_ve, true);
    if (nm === "Regierungsbezirk Kalisch" && raw_ed === "1941") ed = ts(1941, 2, 15);
    if (nm === "Regierungsbezirk Litzmannstadt" && raw_sd === "1941") sd = ts(1941, 2, 15);
    if (nm === "Regierungsbezirk Köslin" && raw_ed === "1919") ed = ts(1919, 12, 1);
    if (nm === "Regierungsbezirk Liegnitz" && raw_ed === "1938") ed = ts(1938, 10, 1);
    if (nm === "Regierungsbezirk Marienwerder" && raw_sd === "1920-11-28") sd = ts(1920, 1, 10);
    if (nm === "Regierungsbezirk Posen" && raw_sd === "1939") {
      sd = ts(1939, 10, 26);
      ed = t_ve;
    }
    if ((nm === "Regierungsbezirk Stettin" || nm === "Regierungsbezirk Stralsund") && raw_sd === "1874") {
      ed = ts(1932, 10, 1);
    }
    if (ed >= ts(1945, 3, 1) && ed <= ts(1945, 10, 1)) ed = t_ve;
    if (ed > t_ve && sd < t_ve) ed = t_ve;
    if (ed <= t_start_iw || sd >= t_ve) continue;
    let s0 = Math.max(t_start_iw, sd);
    let s1 = Math.min(t_ve, ed);
    if (nm === "Regierungsbezirk Posen" && s0 >= ts(1938)) posen_rb_g = g;
    if (nm === "Regierungsbezirk Kalisch" && s0 >= ts(1938)) kalisch_rb_g = g;
    if (nm === "Regierungsbezirk Litzmannstadt" && s0 >= ts(1938)) litz_rb_g = g;
    if (!rb_by_name.has(nm)) rb_by_name.set(nm, []);
    rb_by_name.get(nm).push({ nm: nm, sd: s0, ed: s1, raw_sd: raw_sd, g: g });
  }

  if (stettin_32_g && stralsund_32_g) {
    let stett_merged = await unionGeoms([stettin_32_g, stralsund_32_g]);
    if (stett_merged) {
      if (!rb_by_name.has("Regierungsbezirk Stettin")) rb_by_name.set("Regierungsbezirk Stettin", []);
      rb_by_name.get("Regierungsbezirk Stettin").push({
        nm: "Regierungsbezirk Stettin",
        sd: ts(1932, 10, 1),
        ed: t_ve,
        raw_sd: "1932-10-01",
        g: stett_merged
      });
    }
  }

  let de2_items = [];
  let l5_early_gs = [];
  let l5_weimar_gs = [];
  let l5_reich_gs = [];
  let t_e_probe = ts(1925, 7, 1);
  let t_w_probe = ts(1935, 7, 1);
  let t_r_probe = ts(1942, 7, 1);

  for (let [nm, vers] of rb_by_name.entries()) {
    vers.sort((a, b) => a.sd - b.sd);
    if (extend_rbs.has(nm) && vers.length > 0 && vers[vers.length - 1].ed < t_ve) {
      vers[vers.length - 1].ed = t_ve;
    }
    if (nm === "Regierungsbezirk Frankfurt" && grenzmark_g && vers.length > 0) {
      let last = vers[vers.length - 1];
      let t_cut = ts(1938, 10, 1);
      if (last.sd < t_cut && last.ed > t_cut) {
        let f_diff = await strictDiffGeom(last.g, grenzmark_g);
        let orig_ed = last.ed;
        last.ed = t_cut;
        if (f_diff) vers.push({ nm: nm, sd: t_cut, ed: orig_ed, g: f_diff });
      }
    }
    if (nm === "Regierungsbezirk Potsdam" && berlin_20_g && vers.length > 0) {
      let last = vers[vers.length - 1];
      let t_cut = ts(1920, 10, 1);
      if (last.sd < t_cut && last.ed > t_cut) {
        let p_diff = await strictDiffGeom(last.g, berlin_20_g);
        let orig_ed = last.ed;
        last.ed = t_cut;
        if (p_diff) vers.push({ nm: nm, sd: t_cut, ed: orig_ed, g: p_diff });
      }
    }
    vers.sort((a, b) => a.sd - b.sd);
    for (let i = 0; i < vers.length; i++) {
      let cur = vers[i];
      if (i > 0 && cur.sd < vers[i - 1].ed) {
        if (cur.sd > vers[i - 1].sd) vers[i - 1].ed = cur.sd;
        else cur.sd = vers[i - 1].ed;
      }
      if (i > 0 && cur.sd > vers[i - 1].ed && (cur.sd - vers[i - 1].ed) < 95*1440) {
        vers[i - 1].ed = cur.sd;
      }
    }
    for (let i = 0; i < vers.length; i++) {
      let cur = vers[i];
      if (cur.ed <= cur.sd) continue;
      let rec = rb_meta[nm];
      let en = Array.isArray(rec) ? rec[0] : (rec ? rec.name : nm);
      let endo = Array.isArray(rec) ? rec[1] : (rec ? rec.endonym : nm);
      de2_items.push({ geom: cur.g, name: en, endonym: endo, t_start: cur.sd, t_end: cur.ed, group_key: `${en}_OHM` });
      if (cur.sd <= t_e_probe && t_e_probe < cur.ed) l5_early_gs.push(cur.g);
      if (cur.sd <= t_w_probe && t_w_probe < cur.ed) l5_weimar_gs.push(cur.g);
      if (cur.sd <= t_r_probe && t_r_probe < cur.ed) l5_reich_gs.push(cur.g);
    }
  }

  //Return statement
  return {
    de2_items: de2_items,
    grenzmark_g: grenzmark_g,
    kalisch_rb_g: kalisch_rb_g,
    l5_early_u: await unionGeoms(l5_early_gs),
    l5_reich_u: await unionGeoms(l5_reich_gs),
    l5_weimar_u: await unionGeoms(l5_weimar_gs),
    litz_rb_g: litz_rb_g,
    posen_rb_g: posen_rb_g
  };
}


/**
 * Subtracts `arg1_sub` from `arg0_geom`, returning `null` when empty instead of falling back to `arg0_geom`.
 * @alias magnetic.mag_iw_common.strictDiffGeom
 * @param {Object|null} arg0_geom
 * @param {Object|null} arg1_sub
 * @returns {Promise<Object|null>}
 */
async function strictDiffGeom (arg0_geom, arg1_sub) {
  let a = await repairGeom(arg0_geom);
  if (!a) return null;
  let b = await repairGeom(arg1_sub);
  if (!b) return a;
  let diff = await GeosFramework.difference(a, b);
  if (!diff) return null;
  let rep = await repairGeom(diff);
  if (!rep || (await GeosFramework.area(rep)) < 1e-10) return null;
  //Return statement
  return rep;
}


/**
 * Builds temporally clipped MPIDR 1871 Kreise items around OHM DE3 Kreise transitions (eliminating post-1938 holes & self-overlaps).
 * @alias magnetic.mag_iw_common.buildMpidrWithOhmDe3
 * @param {Array<Object>} arg0_mpidr_cleaned
 * @param {Map<string, Array<Object>>} arg1_de3_coal
 * @param {number} arg2_t_start
 * @param {number} arg3_t_end
 * @returns {Promise<Array<Object>>}
 */
async function buildMpidrWithOhmDe3 (arg0_mpidr_cleaned, arg1_de3_coal, arg2_t_start, arg3_t_end) {
  //Convert from parameters
  let de3_coal = arg1_de3_coal || new Map();
  let mpidr_cleaned = arg0_mpidr_cleaned || [];
  let t_end = Number(arg3_t_end);
  let t_start = Number(arg2_t_start);

  //Declare local instance variables.
  let ohm_list = [];
  let out_items = [];

  for (let vers of de3_coal.values()) {
    for (let i = 0; i < vers.length; i++) {
      let v = vers[i];
      let bb = GeosFramework.bounds(v.g);
      if (bb) ohm_list.push({ bbox: bb, ed: Number(v.ed), geom: v.g, sd: Number(v.sd) });
    }
  }

  for (let i = 0; i < mpidr_cleaned.length; i++) {
    let m = mpidr_cleaned[i];
    let mb = GeosFramework.bounds(m.geom);
    if (!mb) continue;
    let hits = [];
    for (let x = 0; x < ohm_list.length; x++) {
      let h = ohm_list[x];
      if (h.bbox[2] < mb[0] || h.bbox[0] > mb[2] || h.bbox[3] < mb[1] || h.bbox[1] > mb[3]) continue;
      if (await GeosFramework.intersects(m.geom, h.geom)) hits.push(h);
    }
    if (hits.length === 0) {
      out_items.push({ geom: m.geom, name: m.name, endonym: m.name, t_start: t_start, t_end: t_end, group_key: `${m.name}_MP_${m.id}` });
      continue;
    }
    let bp_set = new Set([t_start, t_end]);
    for (let x = 0; x < hits.length; x++) {
      bp_set.add(Math.max(t_start, Math.min(t_end, hits[x].sd)));
      bp_set.add(Math.max(t_start, Math.min(t_end, hits[x].ed)));
    }
    let bps = Array.from(bp_set).sort((a, b) => a - b);
    let pushed = [];
    for (let x = 0; x < bps.length - 1; x++) {
      let t0 = bps[x];
      let t1 = bps[x + 1];
      if (t1 <= t0) continue;
      let act_gs = [];
      for (let y = 0; y < hits.length; y++) {
        if (hits[y].sd <= t0 && hits[y].ed >= t1) act_gs.push(hits[y].geom);
      }
      let had_no_act = (act_gs.length === 0);
      let rem = m.geom;
      if (!had_no_act) {
        let act_u = await unionGeoms(act_gs);
        rem = act_u ? await strictDiffGeom(m.geom, act_u) : m.geom;
      }
      if (!rem || (await approxKm2(rem)) < 4.0) continue;
      let prev = pushed.length > 0 ? pushed[pushed.length - 1] : null;
      if (prev && prev.t_end === t0 && prev._had_no_act && had_no_act) {
        prev.t_end = t1;
      } else {
        pushed.push({ _had_no_act: had_no_act, geom: rem, name: m.name, endonym: m.name, t_start: t0, t_end: t1, group_key: `${m.name}_MP_${m.id}` });
      }
    }
    for (let x = 0; x < pushed.length; x++) {
      delete pushed[x]._had_no_act;
      out_items.push(pushed[x]);
    }
  }

  //Return statement
  return out_items;
}


/**
 * Builds cleaned German ADM1 meta pair `[en, endonym]` using period tier.
 * @alias magnetic.mag_iw_common.resolveDeAdm1Name
 * @param {string} arg0_raw_nm
 * @param {number} arg1_t0
 * @param {Object} arg2_de_meta
 * @returns {Array<string>}
 */
function resolveDeAdm1Name (arg0_raw_nm, arg1_t0, arg2_de_meta) {
  let raw = cleanName(arg0_raw_nm || "");
  let rec = (arg2_de_meta || {})[raw];
  let t_nazi = ts(1933, 1, 30);
  let t_ve = ts(1945, 5, 8);
  if (rec) {
    if (arg1_t0 < t_nazi) return rec.weimar;
    if (arg1_t0 < t_ve) return rec.nazi;
    return rec.post;
  }
  //Return statement
  return [raw, raw];
}

module.exports = {
  buildMpidrWithOhmDe3: buildMpidrWithOhmDe3,
  cleanMpidrName: cleanMpidrName,
  coalesceNamedOhmVersions: coalesceNamedOhmVersions,
  collectSidsAtPointsExact: collectSidsAtPointsExact,
  emitDefactoClippedSlice: emitDefactoClippedSlice,
  getBasePolityUnion: getBasePolityUnion,
  getIwTables: getIwTables,
  normaliseOhmDe2Items: normaliseOhmDe2Items,
  parseOhmTs: parseOhmTs,
  resolveDeAdm1Name: resolveDeAdm1Name,
  strictDiffGeom: strictDiffGeom
};
