"use strict";

/**
 * Epoch-wise Admin-1 disjointness enforcement for MANDALA records.
 * @module mandala/man_disjoint
 */

let lib = require("../region_extractor_lib");
let mc = require("./man_common");

let END_TS = mc.END_TS;
let GeosFramework = lib.GeosFramework;
let repairGeom = lib.repairGeom;
let safeDiff = mc.safeDiff;
let uGeoms = mc.uGeoms;


/**
 * Returns integer priority tier (0=modern census, 1=colonial/treaty, 2=precolonial specific, 3=macro regional).
 * @alias mandala.man_disjoint.l1PriorityTier
 * @param {string} arg0_source_str
 * @param {Object} arg1_meta_sources
 * @returns {number}
 */
function l1PriorityTier (arg0_source_str, arg1_meta_sources) {
  let s = arg0_source_str || "";
  let srcs = arg1_meta_sources || {};
  let pick = (arg0_keys) => arg0_keys.filter((arg0_k) => srcs[arg0_k]).map((arg0_k) => srcs[arg0_k]);
  let tier0 = pick(["bps_idn", "dop_mmr", "nso_tha", "gso_vnm", "nis_khm", "lsb_lao", "dosm_mys", "singstat_sgp", "deps_brn", "inetl_tls", "psa_phl"]);
  let tier1 = pick(["burma_1931", "siam_1915", "siam_1900", "malaya_1922", "vt1930", "pt_timor", "phl_1880", "french_indochina", "nguyen_1838", "raffles_1815", "giyanti_1757", "british_malaya", "ming_jiaozhi"]);
  let tier2 = pick(["pagan_1200", "ly_1085", "majapahit_1365", "ayutthaya_1468", "mataram_1625", "ava_1450", "ming_tusi_burma", "rattanakosin_1800", "le_trinh_nguyen", "champa_regions", "ohm_mainland", "phl_precolonial"]);

  if (tier0.some((arg0_t) => s.indexOf(arg0_t) !== -1)) return 0;
  if (tier1.some((arg0_t) => s.indexOf(arg0_t) !== -1)) return 1;
  if (tier2.some((arg0_t) => s.indexOf(arg0_t) !== -1)) return 2;
  //Return statement
  return 3;
}


/**
 * Compares two property objects for equality across L1 timeline merging.
 * @alias mandala.man_disjoint.propsEqual
 * @param {Object} arg0_a
 * @param {Object} arg1_b
 * @returns {boolean}
 */
function propsEqual (arg0_a, arg1_b) {
  //Return statement
  return (
    arg0_a.state_id === arg1_b.state_id
    && arg0_a.name === arg1_b.name
    && arg0_a.endonym === arg1_b.endonym
    && arg0_a.adm_level === arg1_b.adm_level
    && arg0_a.source === arg1_b.source
  );
}


/**
 * Clips concurrent `adm_level=1` polygons epoch-wise so pairwise same-level L1 overlaps are zero.
 * @alias mandala.man_disjoint.enforceResolvedL1Disjointness
 * @param {Array<Object>} arg0_records
 * @param {Array<Object>} arg1_excluded
 * @param {Object} arg2_base_idx
 * @param {Object} arg3_meta
 * @returns {Promise<Array<Object>>}
 */
async function enforceResolvedL1Disjointness (arg0_records, arg1_excluded, arg2_base_idx, arg3_meta) {
  let records = arg0_records || [];
  let excluded = arg1_excluded;
  let base_idx = arg2_base_idx;
  let src_map = (arg3_meta && arg3_meta.sources) || {};

  let l1_segs = [];
  let non_l1_by_rec = {};
  let has_l1 = new Set();

  for (let r_idx = 0; r_idx < records.length; r_idx++) {
    let rec = records[r_idx];
    let tl = rec.timeline || [];
    let expanded = [];
    let cur_g = null;

    for (let i = 0; i < tl.length; i++) {
      let ev = tl[i];
      if (!ev.geom) {
        cur_g = null;
        continue;
      }
      let g_val = ev.geom === "SAME" ? cur_g : await repairGeom(ev.geom);
      if (!g_val) {
        cur_g = null;
        continue;
      }
      cur_g = g_val;
      let t_next = (i + 1 < tl.length) ? Math.trunc(tl[i + 1].ts) : END_TS;
      let ev_ts = Math.trunc(ev.ts);
      if (t_next <= ev_ts) continue;
      let props = {
        adm_level: Math.trunc(ev.adm_level),
        endonym: ev.endonym,
        name: ev.name,
        source: ev.source,
        state_id: ev.state_id
      };
      expanded.push([ev_ts, t_next, props, g_val]);
    }

    let l1_here = [];
    let other_here = [];
    for (let i = 0; i < expanded.length; i++) {
      let [t0, t1, props, g_val] = expanded[i];
      if (props.adm_level === 1) {
        has_l1.add(r_idx);
        let tier = l1PriorityTier(props.source, src_map);
        l1_here.push({
          allow_remote: Boolean(rec.allow_remote_polity),
          geom: g_val,
          orig_area: await GeosFramework.area(g_val),
          props,
          rec_idx: r_idx,
          t0,
          t1,
          tier,
          uid: rec.entity_uid
        });
      } else {
        other_here.push([t0, t1, props, g_val]);
      }
    }
    for (let i = 0; i < l1_here.length; i++) l1_segs.push(l1_here[i]);
    if (has_l1.has(r_idx)) non_l1_by_rec[r_idx] = other_here;
  }

  if (l1_segs.length === 0) return records;

  l1_segs.sort((a, b) => {
    if (a.tier !== b.tier) return a.tier - b.tier;
    if (a.t0 !== b.t0) return b.t0 - a.t0;
    if (a.orig_area !== b.orig_area) return a.orig_area - b.orig_area;
    return String(a.uid).localeCompare(String(b.uid));
  });

  let boxes = [];
  for (let i = 0; i < l1_segs.length; i++) {
    let b = GeosFramework.bounds(l1_segs[i].geom);
    boxes.push(b || [0, 0, 0, 0]);
  }
  let tree = GeosFramework.buildSpatialIndex(boxes);
  let accepted_pieces = new Array(l1_segs.length);
  for (let i = 0; i < l1_segs.length; i++) accepted_pieces[i] = [];
  let by_rec_out = {};

  for (let i = 0; i < l1_segs.length; i++) {
    let s = l1_segs[i];
    let s_geom = s.geom;
    let s_t0 = s.t0;
    let s_t1 = s.t1;
    let sb = boxes[i];
    let raw_cands = tree.search(sb[0], sb[1], sb[2], sb[3]);
    let cand_idxs = [];
    for (let k = 0; k < raw_cands.length; k++) {
      let j = Math.trunc(raw_cands[k]);
      if (j < i && l1_segs[j].t0 < s_t1 && l1_segs[j].t1 > s_t0) cand_idxs.push(j);
    }

    let blockers = [];
    for (let k = 0; k < cand_idxs.length; k++) {
      let pcs = accepted_pieces[cand_idxs[k]];
      for (let x = 0; x < pcs.length; x++) {
        let [b0, b1, bg] = pcs[x];
        if (b0 >= s_t1 || b1 <= s_t0) continue;
        if (!(await GeosFramework.intersects(s_geom, bg))) continue;
        let ig = await GeosFramework.intersection(s_geom, bg);
        let ia = ig ? await GeosFramework.area(ig) : 0.0;
        if (ia <= 1e-5) continue;
        blockers.push([b0, b1, bg]);
      }
    }

    if (blockers.length === 0) {
      accepted_pieces[i].push([s_t0, s_t1, s_geom]);
      if (!by_rec_out[s.rec_idx]) by_rec_out[s.rec_idx] = [];
      by_rec_out[s.rec_idx].push([s_t0, s_t1, s.props, s_geom]);
      continue;
    }

    let pt_set = new Set([s_t0, s_t1]);
    for (let x = 0; x < blockers.length; x++) {
      let [b0, b1] = blockers[x];
      pt_set.add(Math.max(s_t0, b0));
      pt_set.add(Math.min(s_t1, b1));
    }
    let local_pts = Array.from(pt_set).sort((a, b) => a - b);

    for (let k = 0; k < local_pts.length - 1; k++) {
      let [ep0, ep1] = [local_pts[k], local_pts[k + 1]];
      if (ep1 <= ep0) continue;
      let cur_g = s_geom;
      let clipped = false;
      for (let x = 0; x < blockers.length; x++) {
        let [b0, b1, bg] = blockers[x];
        if (b0 > ep0 || b1 < ep1) continue;
        if (!(await GeosFramework.intersects(cur_g, bg))) continue;
        let ig = await GeosFramework.intersection(cur_g, bg);
        let ia = ig ? await GeosFramework.area(ig) : 0.0;
        if (ia <= 1e-5) continue;
        cur_g = await safeDiff(cur_g, bg);
        clipped = true;
        if (!cur_g) break;
      }
      if (!cur_g) continue;

      if (clipped) {
        if (s.orig_area >= 0.02 && (await GeosFramework.area(cur_g)) < 0.002) continue;
        if (cur_g.type === "MultiPolygon" && s.orig_area >= 0.02) {
          let big_parts = [];
          for (let p = 0; p < cur_g.coordinates.length; p++) {
            let poly = { type: "Polygon", coordinates: cur_g.coordinates[p] };
            if ((await GeosFramework.area(poly)) >= 0.0005) big_parts.push(poly);
          }
          if (big_parts.length === 0) continue;
          cur_g = await uGeoms(big_parts);
          if (!cur_g) continue;
        }
        cur_g = (await repairGeom(cur_g)) || cur_g;
        let sid = s.props.state_id;
        if (typeof sid === "number" && Number.isInteger(sid)) {
          let rad = s.allow_remote ? 12.0 : 1.50;
          let near = base_idx.queryActiveCandidates(cur_g, ep0, rad);
          let has_link = false;
          for (let z = 0; z < near.length; z++) {
            let [iv, poly] = near[z];
            if (Math.trunc(iv.state_id) !== sid) continue;
            if ((await GeosFramework.intersects(cur_g, poly)) || (await GeosFramework.distance(cur_g, poly)) <= rad) {
              has_link = true;
              break;
            }
          }
          if (!has_link) continue;
        }
      }

      accepted_pieces[i].push([ep0, ep1, cur_g]);
      if (!by_rec_out[s.rec_idx]) by_rec_out[s.rec_idx] = [];
      by_rec_out[s.rec_idx].push([ep0, ep1, s.props, cur_g]);
    }
  }

  let final_records = [];
  for (let r_idx = 0; r_idx < records.length; r_idx++) {
    let rec = records[r_idx];
    if (!has_l1.has(r_idx)) {
      final_records.push(rec);
      continue;
    }
    let segs = (by_rec_out[r_idx] || []).concat(non_l1_by_rec[r_idx] || []);
    segs.sort((a, b) => a[0] - b[0]);

    let merged = [];
    for (let i = 0; i < segs.length; i++) {
      let [t0, t1, props, g_val] = segs[i];
      if (merged.length > 0) {
        let prev = merged[merged.length - 1];
        let [pt0, pt1, pprops, pg] = prev;
        if (t0 === pt1 && propsEqual(props, pprops)) {
          let eq = (pg === g_val) || (await GeosFramework.equalsExact(pg, g_val, 1e-7));
          if (eq) {
            merged[merged.length - 1] = [pt0, t1, pprops, pg];
            continue;
          }
        }
      }
      merged.push([t0, t1, props, g_val]);
    }

    if (merged.length === 0) {
      excluded.push({ entity_uid: rec.entity_uid, reason: "disjoint_l1_superseded" });
      continue;
    }

    let tl_out = [];
    let prev_end = null;
    let prev_geom = null;
    for (let i = 0; i < merged.length; i++) {
      let [t0, t1, props, g_val] = merged[i];
      if (prev_end !== null && t0 > prev_end) {
        tl_out.push({ ts: prev_end, geom: null });
        prev_geom = null;
      }
      let g_out = null;
      if (prev_geom && ((prev_geom === g_val) || (await GeosFramework.equalsExact(prev_geom, g_val, 1e-7)))) {
        g_out = "SAME";
      } else {
        g_out = g_val;
        prev_geom = g_val;
      }
      tl_out.push({
        ts: t0,
        state_id: props.state_id,
        name: props.name,
        endonym: props.endonym,
        adm_level: props.adm_level,
        source: props.source,
        geom: g_out
      });
      prev_end = t1;
    }
    if (prev_end !== null && prev_end < END_TS) {
      tl_out.push({ ts: prev_end, geom: null });
    }
    rec.adm_level = Math.trunc(merged[0][2].adm_level);
    rec.timeline = tl_out;
    final_records.push(rec);
  }

  //Return statement
  return final_records;
}

module.exports = {
  enforceResolvedL1Disjointness,
  l1PriorityTier
};
