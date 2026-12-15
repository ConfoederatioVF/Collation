//Import modules
let path = require("node:path");
let lib = require(path.resolve(__dirname, "../region_extractor_lib.js"));
let gu = require(path.resolve(__dirname, "./geom_utils.js"));

//Initialise constants
let GeosFramework = lib.GeosFramework;
let sc = lib.sc;

//Exported module
{
  /**
   * Accumulates L1 and L2 candidate emissions and enforces pairwise disjointness on L1.
   */
  class L1StagingCollector {
    constructor () {
      this.l2_records = [];
      this._staged_l1 = [];
    }

    /**
     * Appends resolved L2 record.
     * @alias L1StagingCollector.append
     *
     * @param {Object} arg0_rec
     * @returns {void}
     */
    append (arg0_rec) {
      this.l2_records.push(arg0_rec);
    }

    /**
     * Alias for Array-compatible pushing of non-L1 records.
     * @alias L1StagingCollector.push
     *
     * @param {Object} arg0_rec
     * @returns {void}
     */
    push (arg0_rec) {
      this.l2_records.push(arg0_rec);
    }

    /**
     * Subtracts overlapping higher-priority L1 intervals across exact temporal breakpoints.
     * @alias L1StagingCollector.flushDisjointL1
     *
     * @param {Object} arg0_wrapped_df
     * @param {Array<Object>} arg1_excluded
     * @returns {Promise<Array<Object>>}
     */
    async flushDisjointL1 (arg0_wrapped_df, arg1_excluded) {
      let sh = require(path.resolve(__dirname, "./helpers.js"));
      let inf_ts = sh.tsYmd(2100, 1, 1);
      let ordered = this._staged_l1.slice().sort(function (a, b) {
        let pa = sh.l1Priority(a.uid);
        let pb = sh.l1Priority(b.uid);
        if (pa[0] !== pb[0]) return pa[0] - pb[0];
        let cmp = pa[1].localeCompare(pb[1]);
        if (cmp !== 0) return cmp;
        return a._order - b._order;
      });
      let placed = [];
      let out_records = [];

      for (let oi = 0; oi < ordered.length; oi++) {
        let item = ordered[oi];
        let uid = item.uid;
        let min_sliver = (sh.l1Priority(uid)[0] <= 10) ? 0.002 : 0.05;
        let cleaned_ivs = [];
        for (let vi = 0; vi < item.intervals.length; vi++) {
          let iv = item.intervals[vi];
          let t0 = Math.trunc(iv.t_start);
          let t1 = (iv.t_end !== null && iv.t_end !== undefined) ? Math.trunc(iv.t_end) : inf_ts;
          let g = await sc.repairAndNormaliseGeom(iv.geom);
          if (!g || t1 <= t0) continue;
          let gb = GeosFramework.bounds(g);
          let hits = [];
          for (let pi = 0; pi < placed.length; pi++) {
            let pl_it = placed[pi];
            if (pl_it[4] === uid) continue;
            if (Math.max(t0, pl_it[0]) >= Math.min(t1, pl_it[1])) continue;
            let pb = pl_it[3];
            if (pb[2] <= gb[0] || pb[0] >= gb[2] || pb[3] <= gb[1] || pb[1] >= gb[3]) continue;
            if (await GeosFramework.intersects(g, pl_it[2])) hits.push([pl_it[0], pl_it[1], pl_it[2]]);
          }
          if (hits.length === 0) {
            cleaned_ivs.push(iv);
            placed.push([t0, t1, g, gb, uid]);
            continue;
          }
          let bps_set = new Set([t0, t1]);
          for (let hi = 0; hi < hits.length; hi++) {
            if (t0 < hits[hi][0] && hits[hi][0] < t1) bps_set.add(hits[hi][0]);
            if (t0 < hits[hi][1] && hits[hi][1] < t1) bps_set.add(hits[hi][1]);
          }
          let bps = Array.from(bps_set).sort(function (a, b) { return a - b; });
          for (let i = 0; i < bps.length - 1; i++) {
            let s0 = bps[i];
            let s1 = bps[i + 1];
            let blockers = hits.filter(function (h) { return h[0] <= s0 && s1 <= h[1]; }).map(function (h) { return h[2]; });
            let sub_g = g;
            if (blockers.length > 0) {
              let bu = await lib.uGeoms(blockers);
              sub_g = bu ? (await sc.repairAndNormaliseGeom(await lib.diffGeom(g, bu))) : g;
              if (sub_g && min_sliver >= 0.02) sub_g = await gu.stripSlivers(sub_g, min_sliver);
            }
            if (!sub_g || gu.geomAreaSync(sub_g) < min_sliver) continue;
            let new_iv = Object.assign({}, iv, {
              geom: sub_g,
              t_end: ((iv.t_end === null || iv.t_end === undefined) && s1 === inf_ts) ? null : s1,
              t_start: s0
            });
            let prev = cleaned_ivs.length > 0 ? cleaned_ivs[cleaned_ivs.length - 1] : null;
            if (prev && prev.t_end === s0 && prev.name === new_iv.name && (await gu.geomEquals(prev.geom, sub_g))) {
              prev.t_end = new_iv.t_end;
            } else {
              cleaned_ivs.push(new_iv);
            }
            placed.push([s0, s1, sub_g, GeosFramework.bounds(sub_g), uid]);
          }
        }
        if (cleaned_ivs.length > 0) {
          await sh.emitRecord(out_records, arg1_excluded, uid, cleaned_ivs, arg0_wrapped_df, {
            adm_level: item.adm_level,
            allow_remote: item.allow_remote,
            allow_state_ids: item.allow_state_ids,
            crk: item.crk,
            is_island: item.is_island
          });
        }
      }
      for (let i = 0; i < this.l2_records.length; i++) out_records.push(this.l2_records[i]);
      //Return statement
      return out_records;
    }

    /**
     * Stages raw L1 record before disjointness clipping and DefactoIndex resolution.
     * @alias L1StagingCollector.stageL1
     *
     * @param {Object} arg0_item
     * @returns {void}
     */
    stageL1 (arg0_item) {
      arg0_item._order = this._staged_l1.length;
      this._staged_l1.push(arg0_item);
    }
  }

  module.exports = { L1StagingCollector };
}
