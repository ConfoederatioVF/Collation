//Import modules
let lib = require("../region_extractor_lib.js");
let { ALLOWED_POST_WWII_ADMIN_SIDS, SUPPRESSED_FACTION_SIDS } = require("./helpers.js");

//Initialise functions
{
  let isOccupationPolity = function (arg0_name, arg1_control_type) {
    let ct = String(arg1_control_type || "").trim().toLowerCase();
    let nm = String(arg0_name || "").trim().toLowerCase();
    //Return statement
    return ct === "military occupation" || nm.includes("(military occupation)");
  };

  /**
   * Region-pruned and memoized wrapper around `DefactoIndex` for CASTLE.
   * @alias castle.fast_defacto_index.FastCastleDefactoIndex
   */
  class FastCastleDefactoIndex {
    constructor (arg0_base_idx, arg1_data) {
      this._allowed_sids = null;
      this._base = arg0_base_idx;
      this._base_to_local = arg1_data.base_to_local;
      this._excluded_sids = new Set();
      this._geom_to_intervals = arg1_data.geom_to_intervals;
      this._local_to_base = arg1_data.local_to_base;
      this._orig_areas = arg1_data.orig_areas;
      this._tree = arg1_data.tree;
      this.bboxes = arg1_data.bboxes;
      this.geoms = arg1_data.geoms;
      this.intervals = arg0_base_idx.intervals;
    }

    /**
     * Asynchronously builds a `FastCastleDefactoIndex` pruned to `[118, 20, 155, 50]`.
     * @alias castle.fast_defacto_index.FastCastleDefactoIndex.create
     *
     * @param {Object} arg0_base_idx
     *
     * @returns {Promise<FastCastleDefactoIndex>}
     */
    static async create (arg0_base_idx) {
      let base_idx = arg0_base_idx;
      let base_to_local = {};
      let bboxes = [];
      let geom_to_intervals = [];
      let geoms = [];
      let local_to_base = [];
      let orig_areas = [];

      for (let b_idx = 0; b_idx < base_idx.geom_count; b_idx++) {
        let bb = base_idx.bboxes[b_idx];
        if (!bb || bb[2] < 118.0 || bb[0] > 155.0 || bb[3] < 20.0 || bb[1] > 50.0) continue;
        let b_geom = base_idx.getGeom(b_idx);
        if (!b_geom) continue;
        let clipped = b_geom;
        if (!(bb[0] >= 118.0 && bb[1] >= 20.0 && bb[2] <= 155.0 && bb[3] <= 50.0)) {
          let c = await lib.GeosFramework.clipByRect(b_geom, 118.0, 20.0, 155.0, 50.0);
          clipped = c || b_geom;
        }
        clipped = await lib.repairGeom(clipped);
        if (!clipped) continue;
        let c_bb = lib.GeosFramework.bounds(clipped);
        if (!c_bb) continue;
        let l_idx = geoms.length;
        geoms.push(clipped);
        bboxes.push(c_bb);
        orig_areas.push(await lib.GeosFramework.area(b_geom));
        local_to_base.push(b_idx);
        base_to_local[b_idx] = l_idx;
        geom_to_intervals.push(base_idx._geom_to_intervals[b_idx].slice());
      }

      let tree = lib.GeosFramework.buildSpatialIndex(bboxes);
      //Return statement
      return new FastCastleDefactoIndex(base_idx, {
        base_to_local: base_to_local,
        bboxes: bboxes,
        geom_to_intervals: geom_to_intervals,
        geoms: geoms,
        local_to_base: local_to_base,
        orig_areas: orig_areas,
        tree: tree
      });
    }

    /**
     * Forwards polity metadata lookup to the underlying `DefactoIndex`.
     * @alias castle.fast_defacto_index.FastCastleDefactoIndex.prototype.getPolityInfo
     */
    getPolityInfo (arg0_state_id) {
      //Return statement
      return this._base.getPolityInfo(arg0_state_id);
    }

    /**
     * Sets per-entity allowed or excluded sovereign `state_id` constraints.
     * @alias castle.fast_defacto_index.FastCastleDefactoIndex.prototype.setEntityFilter
     */
    setEntityFilter (arg0_allowed_sids, arg1_excluded_sids) {
      this._allowed_sids = (arg0_allowed_sids !== undefined && arg0_allowed_sids !== null) ? new Set(arg0_allowed_sids) : null;
      this._excluded_sids = (arg1_excluded_sids !== undefined && arg1_excluded_sids !== null) ? new Set(arg1_excluded_sids) : new Set();
    }

    /**
     * Returns `[iv, l_idx, poly]` active at `arg1_ts` near `arg0_geom`.
     * @alias castle.fast_defacto_index.FastCastleDefactoIndex.prototype._queryActiveLocal
     */
    _queryActiveLocal (arg0_geom, arg1_ts, arg2_buffer_deg) {
      let buf = Number(arg2_buffer_deg || 0.0);
      let b = lib.GeosFramework.bounds(arg0_geom);
      if (!b) return [];
      let hit_l_idxs = this._tree.search(b[0] - buf, b[1] - buf, b[2] + buf, b[3] + buf);
      let ts = Math.trunc(arg1_ts);
      let ts_1945_09_02 = lib.ts(1945, 9, 2);
      let out = [];

      for (let i = 0; i < hit_l_idxs.length; i++) {
        let l_idx = hit_l_idxs[i];
        let poly = this.geoms[l_idx];
        let iv_list = this._geom_to_intervals[l_idx];
        for (let x = 0; x < iv_list.length; x++) {
          let iv = this.intervals[iv_list[x]];
          if (iv.t_start <= ts && ts < iv.t_end) {
            let sid = parseInt(iv.state_id, 10);
            if (SUPPRESSED_FACTION_SIDS.has(sid) || this._excluded_sids.has(sid)) continue;
            if (this._allowed_sids !== null && !this._allowed_sids.has(sid)) continue;
            if (isOccupationPolity(iv.name, iv.control_type) && !ALLOWED_POST_WWII_ADMIN_SIDS.has(sid)) continue;
            if (sid === 7168 && ts < ts_1945_09_02) continue;
            out.push([iv, l_idx, poly]);
          }
        }
      }
      //Return statement
      return out;
    }

    /**
     * Returns cached intersection area between `arg0_geom` and `this.geoms[arg2_l_idx]`.
     * @alias castle.fast_defacto_index.FastCastleDefactoIndex.prototype._getInterArea
     */
    async _getInterArea (arg0_geom, arg1_g_area, arg2_l_idx, arg3_cache) {
      if (arg3_cache.has(arg2_l_idx)) return arg3_cache.get(arg2_l_idx);
      let poly = this.geoms[arg2_l_idx];
      if (!(await lib.GeosFramework.intersects(poly, arg0_geom))) {
        arg3_cache.set(arg2_l_idx, 0.0);
        return 0.0;
      }
      if (await lib.GeosFramework.covers(poly, arg0_geom)) {
        arg3_cache.set(arg2_l_idx, arg1_g_area);
        return arg1_g_area;
      }
      let inter = await lib.GeosFramework.intersection(arg0_geom, poly);
      let i_area = inter ? await lib.GeosFramework.area(inter) : 0.0;
      arg3_cache.set(arg2_l_idx, i_area);
      //Return statement
      return i_area;
    }

    /**
     * Returns cached degree distance between `arg0_geom` and `this.geoms[arg1_l_idx]`.
     * @alias castle.fast_defacto_index.FastCastleDefactoIndex.prototype._getDist
     */
    async _getDist (arg0_geom, arg1_l_idx, arg2_cache) {
      if (arg2_cache.has(arg1_l_idx)) return arg2_cache.get(arg1_l_idx);
      let d = await lib.GeosFramework.distance(arg0_geom, this.geoms[arg1_l_idx]);
      if (!Number.isFinite(d)) d = 1e9;
      arg2_cache.set(arg1_l_idx, d);
      //Return statement
      return d;
    }

    /**
     * Exact semantics of `DefactoIndex.expandSovereigntyTransitions` with single-query memoization.
     * @alias castle.fast_defacto_index.FastCastleDefactoIndex.prototype.expandSovereigntyTransitions
     */
    async expandSovereigntyTransitions (arg0_geom, arg1_t_start, arg2_t_end, arg3_is_island, arg4_allow_remote, arg5_exclude_state_ids) {
      let geom = arg0_geom;
      let t_start = Math.trunc(arg1_t_start);
      let t_end = Math.trunc(arg2_t_end);
      if (!geom || t_end <= t_start) return [];

      let ts_1945_09_02 = lib.ts(1945, 9, 2);
      let excl = new Set(arg5_exclude_state_ids || []);
      let max_rad = (arg3_is_island || arg4_allow_remote) ? 0.50 : 0.15;
      let gb = lib.GeosFramework.bounds(geom);
      if (!gb) return [];
      let hit_l_idxs = this._tree.search(gb[0] - max_rad, gb[1] - max_rad, gb[2] + max_rad, gb[3] + max_rad);

      let direct_entries = [];
      let near_entries = [];
      let cand_times = new Set([t_start]);
      let seen_l = new Set();

      for (let i = 0; i < hit_l_idxs.length; i++) {
        let l_idx = hit_l_idxs[i];
        if (seen_l.has(l_idx)) continue;
        seen_l.add(l_idx);
        let iv_idxs = this._geom_to_intervals[l_idx];
        let valid_ivs = [];
        for (let x = 0; x < iv_idxs.length; x++) {
          let iv = this.intervals[iv_idxs[x]];
          if (iv.t_end <= t_start || iv.t_start >= t_end) continue;
          let sid = parseInt(iv.state_id, 10);
          if (SUPPRESSED_FACTION_SIDS.has(sid) || this._excluded_sids.has(sid) || excl.has(sid)) continue;
          if (this._allowed_sids !== null && !this._allowed_sids.has(sid)) continue;
          if (isOccupationPolity(iv.name, iv.control_type) && !ALLOWED_POST_WWII_ADMIN_SIDS.has(sid)) continue;
          if (sid === 7168 && iv.t_end <= ts_1945_09_02) continue;
          valid_ivs.push(iv);
        }
        if (valid_ivs.length === 0) continue;
        let is_direct = await lib.GeosFramework.intersects(this.geoms[l_idx], geom);
        for (let x = 0; x < valid_ivs.length; x++) {
          let iv = valid_ivs[x];
          let entry = [iv, l_idx];
          if (is_direct) direct_entries.push(entry);
          else near_entries.push(entry);
          if (t_start < iv.t_start && iv.t_start < t_end) cand_times.add(iv.t_start);
          if (t_start < iv.t_end && iv.t_end < t_end) {
            cand_times.add(iv.t_end);
            if (iv.t_end + lib.DAY_MINUTES < t_end) cand_times.add(iv.t_end + lib.DAY_MINUTES);
          }
        }
      }

      if (direct_entries.length === 0 && near_entries.length === 0) return [];

      let g_area = Math.max(1e-12, await lib.GeosFramework.area(geom));
      let g_area_km2 = await lib.approxKm2(geom);
      let inter_cache = new Map();
      let dist_cache = new Map();
      let all_entries = direct_entries.concat(near_entries);
      let sorted_times = Array.from(cand_times).sort(function (a, b) { return a - b; });

      let raw_matches = [];
      let radii = [0.15];
      if (arg3_is_island || g_area_km2 < 1200.0) radii.push(0.50);
      if (arg4_allow_remote) radii.push(1.50);

      for (let ti = 0; ti < sorted_times.length; ti++) {
        let t = sorted_times[ti];
        let scored = [];
        for (let di = 0; di < direct_entries.length; di++) {
          let [iv, l_idx] = direct_entries[di];
          if (!(iv.t_start <= t && t < iv.t_end)) continue;
          let sid = parseInt(iv.state_id, 10);
          if (sid === 7168 && t < ts_1945_09_02) continue;
          let i_area = await this._getInterArea(geom, g_area, l_idx, inter_cache);
          if (i_area <= 0.0) continue;
          let ratio = i_area/g_area;
          let p_km2 = Number(iv.area_km2);
          scored.push({
            control_type: iv.control_type,
            distance_deg: 0.0,
            is_occ: isOccupationPolity(iv.name, iv.control_type),
            is_tiny: (p_km2 < 50.0) && (g_area_km2 > 100.0),
            name: iv.name,
            overlap_ratio: ratio,
            parent: iv.parent,
            poly_area_km2: p_km2,
            state_id: sid
          });
        }

        let m = null;
        if (scored.length > 0) {
          let non_shielded = scored.filter(function (s) {
            return !(s.is_occ && s.overlap_ratio < 0.60) && !(s.is_tiny && s.overlap_ratio < 0.60);
          });
          let pool = (non_shielded.length > 0) ? non_shielded : scored;
          pool.sort(function (a, b) {
            if (b.overlap_ratio !== a.overlap_ratio) return b.overlap_ratio - a.overlap_ratio;
            return b.poly_area_km2 - a.poly_area_km2;
          });
          let best = pool[0];
          m = {
            control_type: best.control_type,
            distance_deg: 0.0,
            name: best.name,
            overlap_ratio: Number(best.overlap_ratio.toFixed(6)),
            parent: best.parent,
            state_id: best.state_id
          };
        } else {
          for (let ri = 0; ri < radii.length; ri++) {
            let rad = radii[ri];
            let near_scored = [];
            for (let ai = 0; ai < all_entries.length; ai++) {
              let [iv, l_idx] = all_entries[ai];
              if (!(iv.t_start <= t && t < iv.t_end)) continue;
              let sid = parseInt(iv.state_id, 10);
              if (sid === 7168 && t < ts_1945_09_02) continue;
              let dist = await this._getDist(geom, l_idx, dist_cache);
              if (dist <= rad) {
                near_scored.push({
                  control_type: iv.control_type,
                  distance_deg: dist,
                  is_occ: isOccupationPolity(iv.name, iv.control_type),
                  name: iv.name,
                  overlap_ratio: 0.0,
                  parent: iv.parent,
                  poly_area_km2: Number(iv.area_km2),
                  state_id: sid
                });
              }
            }
            if (near_scored.length > 0) {
              let non_occ = near_scored.filter(function (s) { return !s.is_occ; });
              let pool = (non_occ.length > 0) ? non_occ : near_scored;
              pool.sort(function (a, b) {
                if (a.distance_deg !== b.distance_deg) return a.distance_deg - b.distance_deg;
                return b.poly_area_km2 - a.poly_area_km2;
              });
              let best = pool[0];
              m = {
                control_type: best.control_type,
                distance_deg: Number(best.distance_deg.toFixed(6)),
                name: best.name,
                overlap_ratio: 0.0,
                parent: best.parent,
                state_id: best.state_id
              };
              break;
            }
          }
        }
        raw_matches.push([t, m]);
      }

      let bridged = [];
      for (let i = 0; i < raw_matches.length; i++) {
        let [t, m] = raw_matches[i];
        if (!m && i + 1 < raw_matches.length) {
          let [next_t, next_m] = raw_matches[i + 1];
          if (next_m && (next_t - t) <= 30*lib.DAY_MINUTES) continue;
        }
        bridged.push([t, m]);
      }

      let out = [];
      let last_sid = null;
      for (let i = 0; i < bridged.length; i++) {
        let [t, m] = bridged[i];
        if (!m) continue;
        if (m.state_id !== last_sid) {
          out.push([t, m]);
          last_sid = m.state_id;
        }
      }
      //Return statement
      return out;
    }

    /**
     * Checks 1:1 sovereignty duplicate using unclipped polygon area and local intersections.
     * @alias castle.fast_defacto_index.FastCastleDefactoIndex.prototype.checkSovereignDuplicate
     */
    async checkSovereignDuplicate (arg0_geom, arg1_ts, arg2_iou_thresh) {
      let geom = arg0_geom;
      let iou_thresh = (arg2_iou_thresh !== undefined) ? arg2_iou_thresh : 0.85;
      if (!geom) return [false, null, null, 0.0];
      let g_area = await lib.GeosFramework.area(geom);
      if (g_area <= 0.0) return [false, null, null, 0.0];

      let cands = this._queryActiveLocal(geom, Math.trunc(arg1_ts), 0.0);
      let best_iou = 0.0;
      let best_iv = null;
      for (let i = 0; i < cands.length; i++) {
        let [iv, l_idx, poly] = cands[i];
        let p_area = this._orig_areas[l_idx];
        if (Math.min(g_area, p_area)/Math.max(g_area, p_area) < iou_thresh*0.75) continue;
        let inter_g = await lib.GeosFramework.intersection(geom, poly);
        let inter = inter_g ? await lib.GeosFramework.area(inter_g) : 0.0;
        let union = g_area + p_area - inter;
        let iou = (union > 0) ? (inter/union) : 0.0;
        if (iou > best_iou) {
          best_iou = iou;
          best_iv = iv;
        }
      }
      if (best_iv && best_iou >= iou_thresh) {
        //Return statement
        return [true, parseInt(best_iv.state_id, 10), best_iv.name, Number(best_iou.toFixed(4))];
      }
      //Return statement
      return [false, null, null, Number(best_iou.toFixed(4))];
    }
  }

  module.exports = {
    FastCastleDefactoIndex: FastCastleDefactoIndex
  };
}
