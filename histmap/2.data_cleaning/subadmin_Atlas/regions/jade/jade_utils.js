//Import modules
let path = require("node:path");
let lib = require(path.join(__dirname, "..", "region_extractor_lib.js"));
let J_ADM3 = require(path.join(__dirname, "..", "jade_adm3_helpers.js"));

//Initialise constants
let GeosFramework = lib.GeosFramework;
let sc = lib.sc;
let uf_time = lib.uf_time;

let TRANSIENT_OR_ENCLAVE_IDS = new Set([
  1623, 1685, 1721, 2805, 2822, 4863, 4973, 5216,
  6818, 6841, 6844, 6850, 6851, 6852, 6869, 6879, 6960, 6969, 7203, 7305
]);

let _jade_tables_cache = null;

//Initialise functions
{
  let getJadeTables = function () {
    if (_jade_tables_cache === null) _jade_tables_cache = lib.loadRegionTables("jade");
    //Return statement
    return _jade_tables_cache;
  };

  /**
   * Read-only proxy over `DefactoIndex` that excludes transient occupation/rebel polities.
   */
  class DefactoFilterProxy {
    /**
     * @param {Object} arg0_base
     * @param {Iterable<number>} arg1_exclude_ids
     */
    constructor (arg0_base, arg1_exclude_ids) {
      //Convert from parameters
      let base = arg0_base;
      let excl_ids = arg1_exclude_ids || [];

      //Declare local instance variables
      this._base = base;
      this._excl = new Set();
      for (let x of excl_ids) this._excl.add(parseInt(x, 10));
    }

    /**
     * Delegates polity metadata lookup to the underlying `DefactoIndex`.
     * @alias DefactoFilterProxy.getPolityInfo
     */
    getPolityInfo (arg0_sid) {
      //Return statement
      return this._base.getPolityInfo(arg0_sid);
    }

    /**
     * Delegates Admin-0 duplicate detection to the underlying `DefactoIndex`.
     * @alias DefactoFilterProxy.checkSovereignDuplicate
     */
    async checkSovereignDuplicate (arg0_geom, arg1_ts, arg2_iou) {
      let iou = (arg2_iou !== undefined) ? arg2_iou : 0.90;
      //Return statement
      return this._base.checkSovereignDuplicate(arg0_geom, arg1_ts, iou);
    }

    /**
     * Expands sovereignty transitions while filtering out globally excluded polities.
     * @alias DefactoFilterProxy.expandSovereigntyTransitions
     */
    async expandSovereigntyTransitions (
      arg0_geom,
      arg1_t_start,
      arg2_t_end,
      arg3_is_island,
      arg4_allow_remote,
      arg5_exclude_state_ids
    ) {
      let is_isl = (arg3_is_island !== undefined) ? Boolean(arg3_is_island) : false;
      let allow_rem = (arg4_allow_remote !== undefined) ? Boolean(arg4_allow_remote) : false;
      let comb = new Set(this._excl);
      if (arg5_exclude_state_ids) {
        for (let x of arg5_exclude_state_ids) comb.add(parseInt(x, 10));
      }
      //Return statement
      return this._base.expandSovereigntyTransitions(
        arg0_geom,
        arg1_t_start,
        arg2_t_end,
        is_isl,
        allow_rem,
        comb
      );
    }
  }

  /**
   * Shorthand wrapper for `uf_time.dateToTs`.
   * @alias jade_utils.ts
   */
  let ts = function (arg0_y, arg1_m, arg2_d) {
    let m = (arg1_m !== undefined) ? Math.trunc(arg1_m) : 1;
    let d = (arg2_d !== undefined) ? Math.trunc(arg2_d) : 1;
    //Return statement
    return uf_time.dateToTs(Math.trunc(arg0_y), m, d);
  };

  /**
   * Safe difference returning `null` if `arg0_a \ arg1_b` is empty (unlike `lib.diffGeom`).
   * @alias jade_utils.safeDiff
   */
  let safeDiff = async function (arg0_a, arg1_b) {
    if (!arg0_a) return null;
    if (!arg1_b) return arg0_a;
    let d = await GeosFramework.difference(arg0_a, arg1_b);
    //Return statement
    return d ? await lib.repairGeom(d) : null;
  };

  /**
   * Normalises Hartwell/CHGIS Pinyin strings (replacing backticks and cleaning spaces).
   * @alias jade_utils.cleanLatin
   */
  let cleanLatin = function (arg0_text) {
    let s = String(arg0_text || "").replace(/`/g, "'").trim();
    s = J_ADM3.toCleanLatin(s);
    //Return statement
    return s.replace(/\s+/g, " ").trim();
  };

  /**
   * Sanitises display `.name` strings (eliminating `&`, `/`, backticks, typos, and double spaces).
   * @alias jade_utils.cleanDisplayName
   */
  let cleanDisplayName = function (arg0_name, arg1_fixes) {
    let s = String(arg0_name || "").replace(/`/g, "'");
    s = s.replace(/\s*&\s*/g, " and ");
    s = s.replace(/\s*\/\s*/g, " and ");
    s = s.replace(/He'nan/g, "Henan");
    s = s.replace(/\s+/g, " ").trim();
    if (arg1_fixes && arg1_fixes[s] !== undefined) s = arg1_fixes[s];
    //Return statement
    return s;
  };

  /**
   * Normalises Bopomofo Big5 errors and Simplified Hanzi leaks to Traditional Chinese.
   * @alias jade_utils.cleanTradHanzi
   */
  let cleanTradHanzi = function (arg0_text, arg1_s2t_map) {
    let s = String(arg0_text || "").trim();
    if (!s || !arg1_s2t_map) return s;
    let out = "";
    for (let i = 0; i < s.length; i++) out += (arg1_s2t_map[s[i]] || s[i]);
    //Return statement
    return out;
  };

  /**
   * Bridges brief disappearance gaps (<~2.2 yr) or <180d occupation blips between same-polity intervals.
   * @alias jade_utils.healShortDefactoGaps
   */
  let healShortDefactoGaps = function (arg0_events, arg1_max_gap_days) {
    let max_gap_days = (arg1_max_gap_days !== undefined) ? arg1_max_gap_days : 800;
    let events = arg0_events || [];
    if (events.length < 3) return events;

    let out = [];
    let i = 0;
    let n = events.length;
    while (i < n) {
      let ev = events[i];
      if (
        (ev.geom === undefined || ev.geom === null)
        && out.length > 0
        && out[out.length - 1].geom !== undefined && out[out.length - 1].geom !== null
        && i + 1 < n
        && events[i + 1].geom !== undefined && events[i + 1].geom !== null
      ) {
        let gap_days = (Math.trunc(events[i + 1].ts) - Math.trunc(ev.ts))/1440.0;
        if (gap_days <= max_gap_days && out[out.length - 1].state_id === events[i + 1].state_id) {
          let nxt = events[i + 1];
          let prev = out[out.length - 1];
          let same_meta = (
            prev.name === nxt.name
            && prev.endonym === nxt.endonym
            && prev.adm_level === nxt.adm_level
            && prev.source === nxt.source
            && nxt.geom === "SAME"
          );
          i += same_meta ? 2 : 1;
          continue;
        }
      }
      out.push(ev);
      i++;
    }

    let out2 = [];
    let j = 0;
    let m = out.length;
    while (j < m) {
      let ev = out[j];
      if (
        ev.geom !== undefined && ev.geom !== null
        && out2.length > 0
        && out2[out2.length - 1].geom !== undefined && out2[out2.length - 1].geom !== null
        && j + 1 < m
        && out[j + 1].geom !== undefined && out[j + 1].geom !== null
      ) {
        let span_days = (Math.trunc(out[j + 1].ts) - Math.trunc(ev.ts))/1440.0;
        let prev = out2[out2.length - 1];
        if (span_days < 180.0 && prev.state_id === out[j + 1].state_id && ev.state_id !== prev.state_id) {
          let nxt = out[j + 1];
          let same_meta = (
            prev.name === nxt.name
            && prev.endonym === nxt.endonym
            && prev.adm_level === nxt.adm_level
            && nxt.geom === "SAME"
          );
          j += same_meta ? 2 : 1;
          continue;
        }
      }
      out2.push(ev);
      j++;
    }

    //Return statement
    return out2;
  };

  /**
   * Collects all `(Military Occupation)`, concession enclave, and transient hijack `state_id`s.
   * @alias jade_utils.buildGlobalExcludedIds
   */
  let buildGlobalExcludedIds = function (arg0_idx) {
    let excl = new Set(TRANSIENT_OR_ENCLAVE_IDS);
    let polities = arg0_idx.polities || [];
    for (let i = 0; i < polities.length; i++) {
      let p = polities[i];
      let sid = parseInt(p.state_id, 10);
      let names = (p.names || []).join(" ");
      let ctype = String(p.control_type || "");
      if (names.includes("(Military Occupation)") || ctype === "Military Occupation") {
        excl.add(sid);
      } else if (
        ctype === "Concession"
        || names.includes("Concession in ")
        || names.includes("Legation Quarter")
        || names.includes("Leased Territory")
      ) {
        excl.add(sid);
      }
    }
    //Return statement
    return excl;
  };

  /**
   * Returns true when a matched `atlas_defacto` polity belongs strictly outside JADE.
   * @alias jade_utils.isNonJadePolityName
   */
  let isNonJadePolityName = function (arg0_polity_name, arg1_yr, arg2_is_taiwan) {
    let is_twn = Boolean(arg2_is_taiwan);
    let low = String(arg0_polity_name || "").normalize("NFKD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
    if (is_twn && low.includes("japan") && arg1_yr !== undefined && arg1_yr !== null) {
      let yr = parseInt(arg1_yr, 10);
      if (yr >= 1895 && yr <= 1945) return false;
    }
    let substrs = getJadeTables().NON_JADE_POLITY_SUBSTRS || [];
    for (let i = 0; i < substrs.length; i++) {
      if (low.includes(substrs[i])) return true;
    }
    //Return statement
    return false;
  };

  /**
   * Drops detached MultiPolygon components exceeding centroid jump or coordinate bounds.
   * @alias jade_utils.dropFarStrayParts
   */
  let dropFarStrayParts = async function (
    arg0_geom,
    arg1_max_deg,
    arg2_max_sliver_area,
    arg3_max_frac,
    arg4_max_lat,
    arg5_min_lon
  ) {
    let max_deg = (arg1_max_deg !== undefined) ? arg1_max_deg : 6.0;
    let max_sliver = (arg2_max_sliver_area !== undefined) ? arg2_max_sliver_area : null;
    let max_frac = (arg3_max_frac !== undefined) ? arg3_max_frac : null;
    let max_lat = (arg4_max_lat !== undefined) ? arg4_max_lat : null;
    let min_lon = (arg5_min_lon !== undefined) ? arg5_min_lon : null;

    if (!arg0_geom || arg0_geom.type !== "MultiPolygon") return arg0_geom;
    let coords = arg0_geom.coordinates || [];
    if (coords.length <= 1) return arg0_geom;

    let parts = [];
    for (let i = 0; i < coords.length; i++) {
      let pg = { coordinates: coords[i], type: "Polygon" };
      let a = await GeosFramework.area(pg);
      let c = await GeosFramework.centroid(pg);
      parts.push({ area: a, cen: c, geom: pg });
    }
    parts.sort(function (a, b) { return b.area - a.area; });
    if (parts.length <= 1) return arg0_geom;

    let big = parts[0];
    let bc = big.cen;
    let tot_area = Math.max(1e-12, await GeosFramework.area(arg0_geom));
    let kept = [big.geom];

    for (let i = 1; i < parts.length; i++) {
      let p = parts[i];
      let pc = p.cen;
      if (!pc) continue;
      if (max_lat !== null && pc[1] > max_lat) continue;
      if (min_lon !== null && pc[0] < min_lon) continue;
      if (bc && Math.hypot(bc[0] - pc[0], bc[1] - pc[1]) > max_deg) {
        let too_small = (max_sliver === null) || (p.area < max_sliver);
        let below_frac = (max_frac === null) || (p.area < max_frac*tot_area);
        if (too_small && below_frac) continue;
      }
      kept.push(p.geom);
    }
    if (kept.length === 1) return kept[0];
    let u = await lib.uGeoms(kept);
    //Return statement
    return u || big.geom;
  };

  let interpolateRingPoints = function (arg0_ring, arg1_step_len) {
    let ring = arg0_ring || [];
    if (ring.length < 2) return [];
    let seg_lens = [];
    let tot_len = 0.0;
    for (let i = 0; i < ring.length - 1; i++) {
      let sl = Math.hypot(ring[i + 1][0] - ring[i][0], ring[i + 1][1] - ring[i][1]);
      seg_lens.push(sl);
      tot_len += sl;
    }
    if (tot_len <= 0.0) return [];
    let n_steps = Math.max(8, Math.min(120, Math.trunc(tot_len/arg1_step_len)));
    let pts = [];
    for (let s_i = 0; s_i < n_steps; s_i++) {
      let target_d = (s_i/n_steps)*tot_len;
      let acc = 0.0;
      for (let i = 0; i < seg_lens.length; i++) {
        let sl = seg_lens[i];
        if (acc + sl >= target_d || i === seg_lens.length - 1) {
          let t = (sl > 0) ? Math.max(0.0, Math.min(1.0, (target_d - acc)/sl)) : 0.0;
          pts.push([
            ring[i][0] + t*(ring[i + 1][0] - ring[i][0]),
            ring[i][1] + t*(ring[i + 1][1] - ring[i][1])
          ]);
          break;
        }
        acc += sl;
      }
    }
    //Return statement
    return pts;
  };

  let geosVoronoiPolys = async function (arg0_pts, arg1_envelope) {
    let { geos, helpers } = await GeosFramework.initGeos();
    let mp = { coordinates: arg0_pts, type: "MultiPoint" };
    let mp_ptr = 0;
    let env_ptr = 0;
    let vd_ptr = 0;
    try {
      mp_ptr = helpers.geojsonToGeosGeom(mp, geos);
      env_ptr = helpers.geojsonToGeosGeom(arg1_envelope, geos);
      vd_ptr = geos.GEOSVoronoiDiagram(mp_ptr, env_ptr, 0.0, 0);
      if (!vd_ptr || geos.GEOSisEmpty(vd_ptr)) return [];
      let gj = helpers.geosGeomToGeojson(vd_ptr, geos);
      if (!gj) return [];
      let polys = [];
      if (gj.type === "GeometryCollection" && Array.isArray(gj.geometries)) {
        for (let i = 0; i < gj.geometries.length; i++) {
          let sub = GeosFramework.extractPolygonalGeojson(gj.geometries[i]);
          if (sub) polys.push(sub);
        }
      } else {
        let sub = GeosFramework.extractPolygonalGeojson(gj);
        if (sub) polys.push(sub);
      }
      //Return statement
      return polys;
    } finally {
      if (vd_ptr) geos.GEOSGeom_destroy(vd_ptr);
      if (env_ptr) geos.GEOSGeom_destroy(env_ptr);
      if (mp_ptr) geos.GEOSGeom_destroy(mp_ptr);
    }
  };

  /**
   * Partitions `arg0_target_geom` cleanly into contiguous Voronoi sub-regions without box walls.
   * @alias jade_utils.voronoiPartitionTarget
   */
  let voronoiPartitionTarget = async function (arg0_target_geom, arg1_seeds_list, arg2_claimed_mask) {
    if (!arg0_target_geom) return {};
    let target = arg2_claimed_mask ? await safeDiff(arg0_target_geom, arg2_claimed_mask) : await lib.repairGeom(arg0_target_geom);
    if (!target || (await lib.approxKm2(target)) < 100.0) return {};

    let valid_seeds = [];
    for (let i = 0; i < arg1_seeds_list.length; i++) {
      let [key, g_raw] = arg1_seeds_list[i];
      if (!g_raw) continue;
      let g = await lib.repairGeom(g_raw);
      if (g) valid_seeds.push([key, g]);
    }
    if (valid_seeds.length === 0) return {};
    if (valid_seeds.length === 1) {
      let out_one = {};
      out_one[valid_seeds[0][0]] = await dropFarStrayParts(target, 10.0, 0.40);
      //Return statement
      return out_one;
    }

    let pts = [];
    let pt_keys = [];
    let seen_xy = new Set();
    let tb = GeosFramework.bounds(target);
    let minx = tb[0];
    let miny = tb[1];
    let maxx = tb[2];
    let maxy = tb[3];

    let addPt = function (arg0_x, arg1_y, arg2_key) {
      let rx = Math.round(Number(arg0_x)*10000)/10000;
      let ry = Math.round(Number(arg1_y)*10000)/10000;
      let s_key = `${rx},${ry}`;
      if (!seen_xy.has(s_key)) {
        seen_xy.add(s_key);
        pts.push([rx, ry]);
        pt_keys.push(arg2_key);
      }
    };

    for (let i = 0; i < valid_seeds.length; i++) {
      let [key, g] = valid_seeds[i];
      let polys = (g.type === "Polygon") ? [g.coordinates] : (g.type === "MultiPolygon" ? g.coordinates : []);
      for (let p_i = 0; p_i < polys.length; p_i++) {
        let poly_g = { coordinates: polys[p_i], type: "Polygon" };
        let pa = await GeosFramework.area(poly_g);
        if (pa < 1e-4) continue;
        let ring_pts = interpolateRingPoints(polys[p_i][0], 0.45);
        for (let r_i = 0; r_i < ring_pts.length; r_i++) addPt(ring_pts[r_i][0], ring_pts[r_i][1], key);
        let rp = await GeosFramework.representativePoint(poly_g);
        if (rp) addPt(rp[0], rp[1], key);
      }

      let gs = await lib.clipGeom(g, target);
      if (gs) {
        let b = GeosFramework.bounds(gs);
        let gx = Math.max(minx, b[0]) + 0.5;
        while (gx < Math.min(maxx, b[2])) {
          let gy = Math.max(miny, b[1]) + 0.5;
          while (gy < Math.min(maxy, b[3])) {
            if (await GeosFramework.contains(gs, { coordinates: [gx, gy], type: "Point" })) {
              addPt(gx, gy, key);
            }
            gy += 1.0;
          }
          gx += 1.0;
        }
      }
    }

    if (pts.length < 4) {
      let fallback = {};
      for (let i = 0; i < valid_seeds.length; i++) {
        let [k, g] = valid_seeds[i];
        let cl = await lib.clipGeom(g, target);
        if (cl) fallback[k] = cl;
      }
      //Return statement
      return fallback;
    }

    let env = GeosFramework.makeBox(minx - 2.0, miny - 2.0, maxx + 2.0, maxy + 2.0);
    let v_polys = await geosVoronoiPolys(pts, env);
    if (v_polys.length === 0) return {};

    let v_boxes = v_polys.map(function (vp) { return GeosFramework.bounds(vp) || [0, 0, 0, 0]; });
    let tree = GeosFramework.buildSpatialIndex(v_boxes);
    let buckets = {};

    for (let i = 0; i < pts.length; i++) {
      let [px, py] = pts[i];
      let key = pt_keys[i];
      let pt_g = { coordinates: [px, py], type: "Point" };
      let hits = tree.search(px, py, px, py);
      for (let x = 0; x < hits.length; x++) {
        let vp = v_polys[hits[x]];
        if (await GeosFramework.covers(vp, pt_g)) {
          if (!buckets[key]) buckets[key] = [];
          buckets[key].push(vp);
          break;
        }
      }
    }

    let out = {};
    let used = null;
    for (let i = 0; i < valid_seeds.length; i++) {
      let [key, seed_g] = valid_seeds[i];
      let pieces = (buckets[key] || []).slice();
      let core_clipped = await lib.clipGeom(seed_g, target);
      if (core_clipped) pieces.push(core_clipped);
      if (pieces.length === 0) continue;
      let u_pieces = await lib.uGeoms(pieces);
      let g_part = u_pieces ? await lib.clipGeom(u_pieces, target) : null;
      if (g_part && used) g_part = await safeDiff(g_part, used);
      if (g_part && (await lib.approxKm2(g_part)) >= 100.0) {
        g_part = await dropFarStrayParts(g_part, 10.0, 0.40);
        if (g_part) {
          out[key] = g_part;
          used = used ? await lib.uGeoms([used, g_part]) : g_part;
        }
      }
    }

    //Return statement
    return out;
  };

  /**
   * Clips northern frontier cleanly to `atlas_defacto` without artificial horizontal canvas crops.
   * @alias jade_utils.snapNorthToDefacto
   */
  let snapNorthToDefacto = async function (arg0_geom, arg1_df_union, arg2_extend_north) {
    let extend_north = (arg2_extend_north !== undefined) ? Boolean(arg2_extend_north) : true;
    if (!arg0_geom) return null;
    let g = await lib.repairGeom(arg0_geom);
    if (!g || !arg1_df_union) return g;
    let gb = GeosFramework.bounds(g);
    if (extend_north && gb && gb[3] >= 55.4) {
      let top_band = await lib.clipGeom(g, GeosFramework.makeBox(65.0, 55.1, 145.0, 56.2));
      if (top_band) {
        let tb = GeosFramework.bounds(top_band);
        if (tb && tb[2] > tb[0]) {
          let ext_u = await lib.uGeoms([g, GeosFramework.makeBox(tb[0], 55.0, tb[2], 65.5)]);
          if (ext_u) g = ext_u;
        }
      }
    }
    let clipped = await lib.clipGeom(g, arg1_df_union);
    if (clipped && (await lib.approxKm2(clipped)) >= 100.0) {
      //Return statement
      return dropFarStrayParts(clipped, 8.0, 0.40);
    }
    //Return statement
    return g;
  };

  /**
   * Returns total fractional overlap of `arg1_geom` against `arg3_state_ids` at `arg2_ts`.
   * @alias jade_utils.overlapRatioWithIdx
   */
  let overlapRatioWithIdx = async function (arg0_idx, arg1_geom, arg2_ts, arg3_state_ids) {
    let g_area = Math.max(1e-12, await GeosFramework.area(arg1_geom));
    let ov = 0.0;
    let cands = arg0_idx.queryActiveCandidates(arg1_geom, Math.trunc(arg2_ts), 0.0);
    for (let i = 0; i < cands.length; i++) {
      let [civ, poly] = cands[i];
      if (arg3_state_ids.has(parseInt(civ.state_id, 10))) {
        let inter = await GeosFramework.intersection(arg1_geom, poly);
        if (inter) ov += await GeosFramework.area(inter);
      }
    }
    //Return statement
    return ov/g_area;
  };

  /**
   * Partitions non-island intervals by `DefactoIndex` bounds so every active span has real spatial overlap.
   * @alias jade_utils.filterLowOverlapEventsWithIdx
   */
  let filterLowOverlapEventsWithIdx = async function (arg0_idx, arg1_uid, arg2_events, arg3_is_island) {
    if (arg3_is_island || !arg2_events || arg2_events.length === 0) return arg2_events;
    let min_ov = arg1_uid.startsWith("jade_han219_cmd_") ? 0.10 : 0.03;
    let min_dur = 45*lib.DAY_MINUTES;
    let out = [];
    let cur_shp = null;
    let cur_gj = null;
    let n = arg2_events.length;

    for (let i = 0; i < n; i++) {
      let ev = arg2_events[i];
      let g_raw = ev.geom;
      if (g_raw === undefined || g_raw === null) {
        if (out.length > 0 && out[out.length - 1].geom !== undefined && out[out.length - 1].geom !== null) {
          out.push(ev);
        }
        continue;
      }
      if (g_raw !== "SAME") {
        cur_gj = g_raw;
        cur_shp = await lib.repairGeom(g_raw);
      }
      if (!cur_shp) continue;

      let ts0 = Math.trunc(ev.ts);
      let ts1 = (i + 1 < n) ? Math.trunc(arg2_events[i + 1].ts) : (ts0 + lib.DAY_MINUTES);
      let sid = parseInt(ev.state_id, 10);

      let cuts = new Set([ts0, ts1]);
      let gb = GeosFramework.bounds(cur_shp);
      if (gb) {
        let hits = arg0_idx._tree.search(gb[0], gb[1], gb[2], gb[3]);
        for (let hi = 0; hi < hits.length; hi++) {
          let iv_list = arg0_idx._geom_to_intervals[hits[hi]];
          for (let xi = 0; xi < iv_list.length; xi++) {
            let civ = arg0_idx.intervals[iv_list[xi]];
            let c_start = Math.trunc(civ.t_start);
            let c_end = Math.trunc(civ.t_end);
            if (parseInt(civ.state_id, 10) === sid && c_end > ts0 && c_start < ts1) {
              cuts.add(Math.max(ts0, c_start));
              cuts.add(Math.min(ts1, c_end));
            }
          }
        }
      }

      let pts = Array.from(cuts).sort(function (a, b) { return a - b; });
      let flags = [];
      let sid_set = new Set([sid]);
      for (let k = 0; k < pts.length - 1; k++) {
        let mid_ts = Math.trunc((pts[k] + pts[k + 1])/2);
        flags.push((await overlapRatioWithIdx(arg0_idx, cur_shp, mid_ts, sid_set)) >= min_ov);
      }

      let kept_spans = [];
      for (let k = 0; k < pts.length - 1; k++) {
        if (!flags[k]) continue;
        let a = pts[k];
        let b = pts[k + 1];
        let left_bad = (k > 0 && !flags[k - 1]);
        let right_bad = (k + 1 < flags.length && !flags[k + 1]);
        if ((b - a) <= min_dur && (ts1 - ts0) > min_dur && (left_bad || right_bad)) continue;
        if (kept_spans.length > 0 && kept_spans[kept_spans.length - 1][1] === a) {
          kept_spans[kept_spans.length - 1][1] = b;
        } else {
          kept_spans.push([a, b]);
        }
      }

      if (kept_spans.length === 0) {
        if (out.length > 0 && out[out.length - 1].geom !== undefined && out[out.length - 1].geom !== null) {
          out.push({ geom: null, ts: ts0 });
        }
        continue;
      }

      for (let k = 0; k < kept_spans.length; k++) {
        let [a, b] = kept_spans[k];
        if (a > ts0 && out.length > 0 && out[out.length - 1].geom !== undefined && out[out.length - 1].geom !== null) {
          out.push({ geom: null, ts: ts0 });
        }
        let ev2 = Object.assign({}, ev, { ts: a });
        if (ev2.geom === "SAME" && (out.length === 0 || out[out.length - 1].geom === null || out[out.length - 1].geom === undefined)) {
          ev2.geom = cur_gj;
        }
        out.push(ev2);
        if (b < ts1) out.push({ geom: null, ts: b });
      }
    }

    let healed = healShortDefactoGaps(out);
    let dedup = [];
    let last_gj_str = null;
    for (let i = 0; i < healed.length; i++) {
      let ev = healed[i];
      let g_raw = ev.geom;
      if (g_raw === undefined || g_raw === null) {
        dedup.push(ev);
        continue;
      }
      if (dedup.length > 0 && dedup[dedup.length - 1].geom !== undefined && dedup[dedup.length - 1].geom !== null) {
        let prv = dedup[dedup.length - 1];
        let cur_str = (g_raw === "SAME") ? "SAME" : JSON.stringify(g_raw);
        let same_g = (g_raw === "SAME") || (last_gj_str !== null && cur_str === last_gj_str);
        if (
          same_g
          && prv.state_id === ev.state_id
          && prv.name === ev.name
          && prv.endonym === ev.endonym
          && prv.adm_level === ev.adm_level
          && prv.source === ev.source
        ) {
          continue;
        }
      }
      if (g_raw !== "SAME") last_gj_str = JSON.stringify(g_raw);
      dedup.push(ev);
    }

    //Return statement
    return dedup;
  };

  /**
   * Resolves all queued JADE entity specs against `DefactoIndex`, applying non-JADE and overlap filters.
   * @alias jade_utils.resolveJadeEntities
   */
  let resolveJadeEntities = async function (arg0_entities_raw, arg1_defacto_idx, arg2_defacto_clean) {
    let t0 = Date.now();
    let total_raw = arg0_entities_raw.length;
    let records = [];
    let excluded = [];

    for (let i = 0; i < total_raw; i++) {
      let [uid, ivs, is_isl, allow_rem, excl_sids] = arg0_entities_raw[i];
      let idx_for_ent = (excl_sids && excl_sids.size > 0) ? new DefactoFilterProxy(arg2_defacto_clean, excl_sids) : arg2_defacto_clean;
      let [events, reason] = await sc.resolveTimelineWithDefacto(ivs, idx_for_ent, is_isl, allow_rem, true);
      if (!events || events.length === 0) {
        excluded.push({ entity_uid: uid, reason: reason });
        continue;
      }

      events = healShortDefactoGaps(events);
      let filtered_events = [];
      let prev_dropped = false;

      for (let ei = 0; ei < events.length; ei++) {
        let ev = events[ei];
        if (ev.geom === undefined || ev.geom === null) {
          if (filtered_events.length > 0 && !prev_dropped) filtered_events.push(ev);
          prev_dropped = false;
          continue;
        }
        let pinfo = arg1_defacto_idx.getPolityInfo(ev.state_id);
        let pname = (pinfo && pinfo.names && pinfo.names.length > 0) ? pinfo.names[pinfo.names.length - 1] : "";
        let yr = uf_time.tsToDate(ev.ts)[0];
        let is_twn = uid.includes("twn") || uid.includes("taiwan");
        if (isNonJadePolityName(pname, yr, is_twn)) {
          if (filtered_events.length > 0 && filtered_events[filtered_events.length - 1].geom !== null && filtered_events[filtered_events.length - 1].geom !== undefined) {
            filtered_events.push({ geom: null, ts: ev.ts });
          }
          prev_dropped = true;
          continue;
        }
        if (ev.geom === "SAME" && (filtered_events.length === 0 || filtered_events[filtered_events.length - 1].geom === null || filtered_events[filtered_events.length - 1].geom === undefined)) {
          let g_orig = null;
          for (let k = 0; k < events.length; k++) {
            if (events[k].geom && events[k].geom !== "SAME" && events[k].ts <= ev.ts) {
              g_orig = events[k].geom;
              break;
            }
          }
          if (!g_orig) continue;
          ev = Object.assign({}, ev, { geom: g_orig });
        }
        filtered_events.push(ev);
        prev_dropped = false;
      }

      filtered_events = healShortDefactoGaps(filtered_events);
      filtered_events = await filterLowOverlapEventsWithIdx(arg1_defacto_idx, uid, filtered_events, is_isl);
      if (!filtered_events.some(function (e) { return e.geom !== undefined && e.geom !== null; })) {
        excluded.push({ entity_uid: uid, reason: "non_jade_polity_only_or_zero_overlap" });
        continue;
      }
      let first_active = filtered_events.find(function (e) { return e.geom !== undefined && e.geom !== null; });
      records.push({
        adm_level: first_active.adm_level,
        allow_remote_polity: allow_rem,
        entity_uid: uid,
        is_island: is_isl,
        region: "JADE",
        timeline: filtered_events
      });

      if ((i + 1)%200 === 0 || (i + 1) === total_raw) {
        console.log(`  [extract_jade] Resolving ${i + 1}/${total_raw} (${((Date.now() - t0)/1000.0).toFixed(1)}s, kept=${records.length})`);
      }
    }

    //Return statement
    return { excluded: excluded, records: records };
  };

  let jade_utils = {
    buildGlobalExcludedIds: buildGlobalExcludedIds,
    cleanDisplayName: cleanDisplayName,
    cleanLatin: cleanLatin,
    cleanTradHanzi: cleanTradHanzi,
    DefactoFilterProxy: DefactoFilterProxy,
    dropFarStrayParts: dropFarStrayParts,
    filterLowOverlapEventsWithIdx: filterLowOverlapEventsWithIdx,
    getJadeTables: getJadeTables,
    healShortDefactoGaps: healShortDefactoGaps,
    isNonJadePolityName: isNonJadePolityName,
    overlapRatioWithIdx: overlapRatioWithIdx,
    resolveJadeEntities: resolveJadeEntities,
    safeDiff: safeDiff,
    snapNorthToDefacto: snapNorthToDefacto,
    TRANSIENT_OR_ENCLAVE_IDS: TRANSIENT_OR_ENCLAVE_IDS,
    ts: ts,
    voronoiPartitionTarget: voronoiPartitionTarget
  };

  if (typeof global !== "undefined") global.jade_utils = jade_utils;
  if (typeof module !== "undefined" && module.exports) module.exports = jade_utils;
}
