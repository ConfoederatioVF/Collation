//Import libraries
let path = require("path");

let lib = require("../region_extractor_lib.js");
let mc = require("./mag_common.js");

let approxKm2 = lib.approxKm2;
let GeosFramework = lib.GeosFramework;
let sc = lib.sc;
let uf_time = lib.uf_time;

/**
 * Discovers active sovereign state_ids covering sample points across `[t_start, t_end)`.
 * @alias magnetic.mag_adm23_core.resolveSidsAtPoints
 * @param {Object} arg0_proxy
 * @param {Array<Array<number>>} arg1_pts
 * @param {number} arg2_t_start
 * @param {number|null} arg3_t_end
 * @returns {Promise<Array<number>>}
 */
async function resolveSidsAtPoints (arg0_proxy, arg1_pts, arg2_t_start, arg3_t_end) {
  //Convert from parameters
  let base_idx = arg0_proxy.base || arg0_proxy;
  let pts = arg1_pts || [];
  let t_end = arg3_t_end;
  let t_start = Number(arg2_t_start);

  //Declare local instance variables.
  let found = new Set();
  let y0 = uf_time.tsToDate(t_start)[0];
  let y1 = (t_end !== null && t_end !== undefined) ? uf_time.tsToDate(Number(t_end))[0] : 2025;
  let step = (y1 - y0) <= 15 ? 1 : Math.max(2, Math.floor((y1 - y0) / 10));
  let yrs = [];

  for (let yr = y0; yr <= y1; yr += step) yrs.push(yr);
  if (yrs[yrs.length - 1] !== y1) yrs.push(y1);

  for (let i = 0; i < yrs.length; i++) {
    let cts = uf_time.dateToTs(yrs[i], 7, 1);
    for (let x = 0; x < pts.length; x++) {
      let [px, py] = pts[x];
      let pt = { type: "Point", coordinates: [px, py] };
      let qbox = GeosFramework.makeBox(px - 0.05, py - 0.05, px + 0.05, py + 0.05);
      let cands = base_idx.queryActiveCandidates(qbox, cts, 0.0);
      for (let z = 0; z < cands.length; z++) {
        let [pinfo, gs] = cands[z];
        if (gs && (await GeosFramework.intersects(gs, pt))) {
          found.add(Number(pinfo.state_id));
        }
      }
    }
  }

  //Return statement
  return Array.from(found).sort((a, b) => a - b);
}

/**
 * Returns sovereign polygon spans across requested `state_id`s.
 * @alias magnetic.mag_adm23_core.getSovereignSpans
 * @param {Object} arg0_proxy
 * @param {Array<number>} arg1_sid_list
 * @param {number} arg2_t_start
 * @param {number|null} arg3_t_end
 * @returns {Array<Array>}
 */
function getSovereignSpans (arg0_proxy, arg1_sid_list, arg2_t_start, arg3_t_end) {
  //Convert from parameters
  let base_idx = arg0_proxy.base || arg0_proxy;
  let sid_list = arg1_sid_list || [];
  let t_end = arg3_t_end;
  let t_start = Number(arg2_t_start);

  //Declare local instance variables.
  let by_sid = base_idx._by_state_id_cache;
  let spans = [];
  let t_end_eff = (t_end !== null && t_end !== undefined) ? Number(t_end) : uf_time.dateToTs(2026, 1, 2);

  if (!by_sid) {
    by_sid = new Map();
    for (let i = 0; i < base_idx.intervals.length; i++) {
      let iv = base_idx.intervals[i];
      let k = Number(iv.state_id);
      if (!by_sid.has(k)) by_sid.set(k, []);
      by_sid.get(k).push(iv);
    }
    base_idx._by_state_id_cache = by_sid;
  }

  for (let i = 0; i < sid_list.length; i++) {
    let sid = Number(sid_list[i]);
    let list = by_sid.get(sid) || [];
    for (let x = 0; x < list.length; x++) {
      let iv = list[x];
      let geom_s = base_idx.getGeom(iv.geom_idx);
      let s0 = Math.max(t_start, Number(iv.t_start));
      let s1 = Math.min(t_end_eff, Number(iv.t_end));
      if (s1 <= s0 || !geom_s) continue;
      spans.push([s0, s1, sid, geom_s, GeosFramework.bounds(geom_s)]);
    }
  }
  spans.sort((a, b) => a[0] - b[0]);

  //Return statement
  return spans;
}

/**
 * Appends pre-grouped features matched directly to verified sovereign spans.
 * @alias magnetic.mag_adm23_core.appendFastSovereignLayer
 */
async function appendFastSovereignLayer (
  arg0_out,
  arg1_excluded,
  arg2_proxy,
  arg3_meta,
  arg4_items,
  arg5_uid_prefix,
  arg6_t_start,
  arg7_t_end,
  arg8_adm_level,
  arg9_source_key,
  arg10_sid_list,
  arg11_simplify_tol
) {
  //Convert from parameters
  let adm_level = Number(arg8_adm_level);
  let exclude_raw = arg2_proxy._exclude_ids || arg2_proxy.exclude_sids || [];
  let meta = arg3_meta;
  let proxy = arg2_proxy;
  let simplify_tol = (arg11_simplify_tol !== undefined) ? arg11_simplify_tol : 0.004;
  let src_str = sc.cleanSourceString(meta.sources[arg9_source_key]);
  let t_end = arg7_t_end;
  let t_start = Number(arg6_t_start);

  //Declare local instance variables.
  let added_n = 0;
  let exclude_sids = new Set(Array.from(exclude_raw, (arg0_s) => Number(arg0_s)));
  let min_km2 = (adm_level === 3) ? 0.35 : 1.0;
  let seen_uids = {};
  let spans = [];
  let t_open_cap = uf_time.dateToTs(2026, 1, 2);
  let valid_geoms = [];
  let valid_items = [];
  let valid_sids = (arg10_sid_list || []).map((arg0_s) => Number(arg0_s)).filter((arg0_s) => !exclude_sids.has(arg0_s));

  spans = getSovereignSpans(proxy, valid_sids, t_start, t_end);
  if (spans.length === 0) return;

  for (let i = 0; i < arg4_items.length; i++) {
    let [raw_geom, raw_nm, raw_endo, is_isl_flag] = arg4_items[i];
    let nm = mc.cleanName(mc.toLatinName(raw_nm));
    let endo = mc.cleanName(raw_endo) || nm;
    if (!nm || sc.BAD_NAME_RE.test(nm) || nm.length < 2 || nm.indexOf("?") !== -1 || endo.indexOf("?") !== -1) continue;
    if (!raw_geom) continue;
    let gi = raw_geom;
    if (simplify_tol > 0) {
      let gs = await GeosFramework.simplify(gi, simplify_tol);
      if (gs) gi = gs;
    }
    gi = GeosFramework.extractPolygonalGeojson(await lib.repairGeom(gi));
    if (!gi || (await approxKm2(gi)) < min_km2) continue;
    let [is_isl, is_rem] = mc.detectIslandRemote(nm, meta, is_isl_flag, false);
    valid_items.push([nm, endo, is_isl, is_rem, gi]);
    valid_geoms.push(gi);
  }
  if (valid_geoms.length === 0) return;

  let global_bb = [Infinity, Infinity, -Infinity, -Infinity];
  let valid_boxes = valid_geoms.map((arg0_g) => {
    let bb = GeosFramework.bounds(arg0_g) || [0, 0, 0, 0];
    if (bb[0] < global_bb[0]) global_bb[0] = bb[0];
    if (bb[1] < global_bb[1]) global_bb[1] = bb[1];
    if (bb[2] > global_bb[2]) global_bb[2] = bb[2];
    if (bb[3] > global_bb[3]) global_bb[3] = bb[3];
    return bb;
  });
  let clip_rect = [global_bb[0] - 0.02, global_bb[1] - 0.02, global_bb[2] + 0.02, global_bb[3] + 0.02];
  let valid_tree = GeosFramework.buildSpatialIndex(valid_boxes);
  let ivs_by_item = new Array(valid_items.length);
  for (let i = 0; i < valid_items.length; i++) ivs_by_item[i] = [];

  for (let i = 0; i < spans.length; i++) {
    let [s0, s1, sid, s_geom, s_box] = spans[i];
    if (!s_box) continue;
    if (s_box[2] < clip_rect[0] || s_box[0] > clip_rect[2] || s_box[3] < clip_rect[1] || s_box[1] > clip_rect[3]) continue;
    let s_clipped = await GeosFramework.clipByRect(s_geom, clip_rect[0], clip_rect[1], clip_rect[2], clip_rect[3]);
    if (!s_clipped) continue;
    let sc_box = GeosFramework.bounds(s_clipped);
    if (!sc_box) continue;
    let hit_idxs = valid_tree.search(sc_box[0], sc_box[1], sc_box[2], sc_box[3]);
    if (hit_idxs.length === 0) continue;

    let prep = await GeosFramework.createPrepared(s_clipped);
    if (!prep) continue;
    try {
      for (let x = 0; x < hit_idxs.length; x++) {
        let i_item = Number(hit_idxs[x]);
        let vg = valid_geoms[i_item];
        if (!prep.intersects(vg)) continue;
        let g_use = null;
        if (prep.covers(vg)) {
          g_use = vg;
        } else {
          let gc = await mc.clipGeom(vg, s_clipped);
          gc = GeosFramework.extractPolygonalGeojson(gc);
          if (!gc || (await approxKm2(gc)) < min_km2) continue;
          g_use = gc;
        }
        let g_area = await GeosFramework.area(g_use);
        ivs_by_item[i_item].push([s0, s1, sid, g_use, g_area]);
      }
    } finally {
      prep.destroy();
    }
  }

  for (let i_item = 0; i_item < valid_items.length; i_item++) {
    let ivs = ivs_by_item[i_item];
    if (!ivs || ivs.length === 0) continue;
    let [nm, endo, is_isl, is_rem] = valid_items[i_item];
    ivs.sort((a, b) => (a[0] - b[0]) || (b[4] - a[4]));
    let events = [];
    let prev_end = null;
    let prev_g = null;
    let prev_sid = null;

    for (let x = 0; x < ivs.length; x++) {
      let [s0_raw, s1_raw, sid, g_use] = ivs[x];
      let s0 = Number(s0_raw);
      let s1 = Number(s1_raw);
      if (prev_end !== null && s0 < prev_end) s0 = prev_end;
      if (s1 <= s0) continue;
      if (prev_end !== null && s0 === prev_end && prev_sid === Number(sid) && g_use === prev_g) {
        prev_end = s1;
        continue;
      }
      if (prev_end !== null && s0 > prev_end) {
        events.push({ ts: prev_end, geom: null });
        prev_g = null;
        prev_sid = null;
      }
      let gj = (prev_g !== null && g_use === prev_g) ? "SAME" : g_use;
      events.push({
        ts: s0,
        state_id: Number(sid),
        adm_level: adm_level,
        name: nm,
        endonym: endo,
        source: src_str,
        geom: gj
      });
      prev_end = s1;
      prev_g = g_use;
      prev_sid = Number(sid);
    }

    if (events.length === 0) continue;
    if (prev_end !== null && ((t_end !== null && t_end !== undefined) || prev_end < t_open_cap)) {
      events.push({ ts: prev_end, geom: null });
    }
    let yr0 = uf_time.tsToDate(events[0].ts)[0];
    let uid = mc.slugUid(arg5_uid_prefix, `${nm}_${yr0}`);
    seen_uids[uid] = (seen_uids[uid] || 0) + 1;
    if (seen_uids[uid] > 1) uid = `${uid}_${seen_uids[uid]}`;
    arg0_out.push({
      entity_uid: uid,
      region: "MAGNETIC",
      adm_level: adm_level,
      is_island: is_isl,
      allow_remote_polity: is_rem,
      timeline: events
    });
    added_n += 1;
  }
  console.log(`  [fast] ${arg5_uid_prefix} (L${adm_level}): +${added_n}`);
}

/**
 * Builds code->parent_admin and seat-name lookups from `geonames_cities1000.zip`.
 * @alias magnetic.mag_adm23_core.loadGeonamesAdminLookup
 * @returns {Object}
 */
function loadGeonamesAdminLookup () {
  //Declare local instance variables.
  let best_name = {};
  let ch_bfs_to_bez = {};
  let ch_pts_by_canton = {};
  let fr_a4_to_a3 = {};
  let fr_pts_by_dep = {};
  let sk_a3_to_a2 = {};
  let sk_pts = [];
  let zip_path = path.join(mc.SETTLEMENT_RAW, "geonames_cities1000.zip");
  let zf = lib.openZip(zip_path);
  let txt = zf.readAsText("cities1000.txt", "utf8");
  let lines = txt.split(/\r?\n/);

  for (let i = 0; i < lines.length; i++) {
    let raw_line = lines[i];
    if (!raw_line) continue;
    let parts = raw_line.split("\t");
    if (parts.length < 15) continue;
    let cc = parts[8];
    let pnm = parts[1];
    let lat = parseFloat(parts[4]);
    let lon = parseFloat(parts[5]);
    let pop = /^\d+$/.test(parts[14]) ? parseInt(parts[14], 10) : 0;
    let a1 = parts[10];
    let a2 = parts[11];
    let a3 = parts[12];
    let a4 = parts[13];

    if (cc === "FR" && a3 && a4) {
      fr_a4_to_a3[a4] = a3;
      if (!fr_pts_by_dep[a2]) fr_pts_by_dep[a2] = [];
      fr_pts_by_dep[a2].push([lon, lat, a3]);
      let k = `FR\u0000${a3}`;
      if (!best_name[k] || pop > best_name[k][0]) best_name[k] = [pop, pnm];
    } else if (cc === "CH" && a2 && a3) {
      ch_bfs_to_bez[a3.replace(/^0+/, "")] = a2;
      if (!ch_pts_by_canton[a1]) ch_pts_by_canton[a1] = [];
      ch_pts_by_canton[a1].push([lon, lat, a2]);
      let k = `CH\u0000${a2}`;
      if (!best_name[k] || pop > best_name[k][0]) best_name[k] = [pop, pnm];
    } else if (cc === "SK" && a2 && a3) {
      sk_a3_to_a2[a3] = a2;
      sk_pts.push([lon, lat, a2]);
      let k = `SK\u0000${a2}`;
      if (!best_name[k] || pop > best_name[k][0]) best_name[k] = [pop, pnm];
    } else if (cc === "PT" && a2) {
      let k = `PT\u0000${a2}`;
      if (!best_name[k] || pop > best_name[k][0]) best_name[k] = [pop, pnm];
    }
  }

  let best_out = {};
  let bkeys = Object.keys(best_name);
  for (let i = 0; i < bkeys.length; i++) best_out[bkeys[i]] = best_name[bkeys[i]][1];

  //Return statement
  return {
    best_name: best_out,
    ch_bfs_to_bez: ch_bfs_to_bez,
    ch_pts_by_canton: ch_pts_by_canton,
    fr_a4_to_a3: fr_a4_to_a3,
    fr_pts_by_dep: fr_pts_by_dep,
    sk_a3_to_a2: sk_a3_to_a2,
    sk_pts: sk_pts
  };
}

/**
 * Loads `[lau_id, name, geom]` rows grouped by `CNTR_CODE` from a Eurostat LAU GeoPackage.
 * @alias magnetic.mag_adm23_core.loadLauRows
 * @param {string} arg0_gpkg_name
 * @param {string} arg1_table_name
 * @param {Array<string>|null} [arg2_countries=null]
 * @returns {Promise<Object>}
 */
async function loadLauRows (arg0_gpkg_name, arg1_table_name, arg2_countries) {
  //Convert from parameters
  let countries = arg2_countries || null;
  let gpkg_name = arg0_gpkg_name;
  let table_name = arg1_table_name;

  //Declare local instance variables.
  let gp_path = path.join(mc.SETTLEMENT_RAW, gpkg_name);
  let info_rows = lib.readSqliteRows(gp_path, `PRAGMA table_info("${table_name}")`);
  let cols = info_rows.map((arg0_r) => arg0_r.name);
  let geom_col = cols.indexOf("Shape") !== -1 ? "Shape" : "geom";
  let out = {};
  let rows = null;

  if (countries && countries.length > 0) {
    let ph = countries.map(() => "?").join(",");
    let sql = `SELECT CNTR_CODE, LAU_ID, LAU_NAME, "${geom_col}" AS gblob FROM "${table_name}" WHERE CNTR_CODE IN (${ph})`;
    rows = lib.readSqliteRows(gp_path, sql, countries);
  } else {
    let sql = `SELECT CNTR_CODE, LAU_ID, LAU_NAME, "${geom_col}" AS gblob FROM "${table_name}"`;
    rows = lib.readSqliteRows(gp_path, sql);
  }

  for (let i = 0; i < rows.length; i++) {
    let r = rows[i];
    let g = await mc.parseGpkgGeom(r.gblob);
    if (g) {
      let cc = r.CNTR_CODE;
      if (!out[cc]) out[cc] = [];
      out[cc].push([String(r.LAU_ID || ""), String(r.LAU_NAME || ""), g]);
    }
  }

  //Return statement
  return out;
}

module.exports = {
  appendFastSovereignLayer: appendFastSovereignLayer,
  getSovereignSpans: getSovereignSpans,
  loadGeonamesAdminLookup: loadGeonamesAdminLookup,
  loadLauRows: loadLauRows,
  resolveSidsAtPoints: resolveSidsAtPoints
};
