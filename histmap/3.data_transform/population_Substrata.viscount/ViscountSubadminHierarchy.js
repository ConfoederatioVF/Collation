//Initialise functions
{
  /**
   * Builds strictly pixel-disjoint sub-administrative scaling hierarchies across
   * `adm3 > adm2 > adm1` (with automatic fallback to legacy root rasters when split
   * levels are absent) for Operation Viscount regional dasymetric engines.
   *
   * @class ViscountSubadminHierarchy
   */
  global.ViscountSubadminHierarchy = class {
    /**
     * Assembles a strictly disjoint `adm3 > adm2 > adm1` unit partition projected onto
     * a regional kriging domain's `valid_indices`, locking finer enumerated levels before
     * residual targets are computed on coarser levels.
     * @alias ViscountSubadminHierarchy.buildStrictDisjointUnitHierarchy
     *
     * @param {Object} arg0_scaler
     * @param {string} arg1_project_dir
     * @param {number} arg2_year
     * @param {Array<number>|Int32Array|Uint32Array} arg3_valid_indices
     * @param {Float32Array} arg4_base_w
     * @param {Object} [arg5_options]
     *
     * @returns {Object}
     */
    static buildStrictDisjointUnitHierarchy (
      arg0_scaler,
      arg1_project_dir,
      arg2_year,
      arg3_valid_indices,
      arg4_base_w,
      arg5_options
    ) {
      //Convert from parameters
      let base_w = arg4_base_w;
      let options = arg5_options || {};
      let project_dir = String(arg1_project_dir || "");
      let scaler = arg0_scaler || global.ViscountSubadminScaler;
      let valid_indices = arg3_valid_indices;
      let year = Number(arg2_year);

      //Declare local instance variables
      let active_levels = [];
      let level_counts = { adm1: 0, adm2: 0, adm3: 0, legacy: 0 };
      let n_valid = valid_indices ? valid_indices.length : 0;
      let snaps = (scaler && project_dir) ? scaler.B_loadSubadminHierarchyForYear(project_dir, year) : [];
      let unit_active = [];
      let unit_base_sum = new Map();
      let unit_pixels = new Map();
      let unit_target = new Map();
      let unit_trusted = new Map();
      let units_by_id = new Map();

      //Guard clauses
      if (!scaler || !valid_indices || !base_w || n_valid === 0 || !Array.isArray(snaps) || snaps.length === 0) {
        return {
          active_levels: active_levels,
          level_counts: level_counts,
          unit_active: unit_active,
          unit_base_sum: unit_base_sum,
          unit_pixels: unit_pixels,
          unit_target: unit_target,
          unit_trusted: unit_trusted,
          units_by_id: units_by_id
        };
      }

      //Function body
      let assigned_pop = new Float64Array(n_valid);
      let claimed = new Uint8Array(n_valid);
      let g_to_v = new Int32Array(snaps[0].width*snaps[0].height).fill(-1);
      for (let v = 0; v < n_valid; v++) g_to_v[valid_indices[v]] = v;

      //Pass 1: Strict adm3 > adm2 > adm1 cascade across enumerated scalable census units
      for (let s_i = 0; s_i < snaps.length; s_i++) {
        let snap = snaps[s_i];
        let lvl_raw = snap.adm_level;
        let is_legacy = (lvl_raw === "legacy");
        let lvl_num = is_legacy ? 0 : Number(lvl_raw || 1);
        let lvl_key = is_legacy ? "legacy" : `adm${lvl_num}`;
        let lvl_offset = is_legacy ? 0 : lvl_num*10000000;
        let uids = Array.from(snap.unit_pixels.keys()).sort(function (arg0_a, arg1_b) { return arg0_a - arg1_b; });
        let locked_recs = [];

        if (active_levels.indexOf(lvl_key) < 0) active_levels.push(lvl_key);

        for (let i = 0; i < uids.length; i++) {
          let uid = uids[i];
          let u_meta = snap.unit_by_id.get(uid);
          let raw_px = snap.unit_pixels.get(uid) || [];
          if (!u_meta || raw_px.length === 0) continue;
          if (!scaler.isUnitPopulationScalable(u_meta)) continue;

          let raw_pop = (u_meta.population !== undefined) ? u_meta.population : u_meta.pop;
          let full_target = (raw_pop !== null && raw_pop !== undefined) ? Number(raw_pop) : NaN;
          if (!Number.isFinite(full_target) || full_target < 0) continue;
          if (options.require_positive_target && full_target <= 0) continue;

          let all_v = [];
          let free_v = [];
          let locked_v = [];
          for (let k = 0; k < raw_px.length; k++) {
            let v = g_to_v[raw_px[k]];
            if (v < 0) continue;
            all_v.push(v);
            if (claimed[v]) locked_v.push(v);
            else free_v.push(v);
          }
          if (free_v.length === 0) continue;

          let locked_sum = 0;
          for (let k = 0; k < locked_v.length; k++) locked_sum += assigned_pop[locked_v[k]];

          let free_sum = 0;
          for (let k = 0; k < free_v.length; k++) free_sum += base_w[free_v[k]];

          let dom_target = full_target*(all_v.length/raw_px.length);
          let residual_target = dom_target - locked_sum;

          if (locked_v.length > 0 && residual_target <= 0) continue;
          if (free_sum <= 0 && residual_target > 0 && typeof options.seedZeroBase === "function")
            free_sum = Number(options.seedZeroBase(free_v, u_meta, base_w)) || 0;
          if (free_sum <= 0 && residual_target > 0) continue;
          if (free_sum <= 0 && residual_target !== 0) continue;

          if (typeof options.filterUnit === "function") {
            let keep = options.filterUnit(u_meta, free_v, free_sum, lvl_num, residual_target, snap);
            if (!keep) continue;
          }

          let ck = lvl_offset + uid;
          let eff_target = Math.max(0, residual_target);
          let meta_copy = { ...u_meta, adm_level: is_legacy ? (Number(u_meta.adm_level) || 1) : lvl_num, composite_id: ck };

          unit_active.push(ck);
          unit_base_sum.set(ck, free_sum);
          unit_pixels.set(ck, free_v);
          unit_target.set(ck, eff_target);
          unit_trusted.set(ck, true);
          units_by_id.set(ck, meta_copy);
          level_counts[lvl_key] = (level_counts[lvl_key] || 0) + 1;
          locked_recs.push({ eff_target: eff_target, free_sum: free_sum, free_v: free_v });
        }

        for (let i = 0; i < locked_recs.length; i++) {
          let rec = locked_recs[i];
          let fvs = rec.free_v;
          let sc = (rec.free_sum > 0) ? (rec.eff_target/rec.free_sum) : 0;
          for (let k = 0; k < fvs.length; k++) {
            let fv = fvs[k];
            claimed[fv] = 1;
            assigned_pop[fv] = (rec.free_sum > 0) ? (base_w[fv]*sc) : 0;
          }
        }
      }

      //Pass 2 (optional): Attach residual unclaimed unenumerated pixels (`target = free_sum`) for Tobler continuity
      if (!options.require_positive_target && !options.require_target) {
        for (let s_i = 0; s_i < snaps.length; s_i++) {
          let snap = snaps[s_i];
          let lvl_raw = snap.adm_level;
          let is_legacy = (lvl_raw === "legacy");
          let lvl_num = is_legacy ? 0 : Number(lvl_raw || 1);
          let lvl_offset = (is_legacy ? 0 : lvl_num*10000000) + 5000000;
          let uids = Array.from(snap.unit_pixels.keys()).sort(function (arg0_a, arg1_b) { return arg0_a - arg1_b; });
          let locked_by_unit = [];

          for (let i = 0; i < uids.length; i++) {
            let uid = uids[i];
            let u_meta = snap.unit_by_id.get(uid);
            let raw_px = snap.unit_pixels.get(uid) || [];
            if (!u_meta || raw_px.length === 0) continue;

            let free_v = [];
            let free_sum = 0;
            for (let k = 0; k < raw_px.length; k++) {
              let v = g_to_v[raw_px[k]];
              if (v >= 0 && !claimed[v]) {
                free_v.push(v);
                free_sum += base_w[v];
              }
            }
            if (free_v.length === 0 || free_sum <= 0) continue;

            let ck = lvl_offset + uid;
            let meta_copy = { ...u_meta, adm_level: is_legacy ? (Number(u_meta.adm_level) || 1) : lvl_num, composite_id: ck };

            unit_active.push(ck);
            unit_base_sum.set(ck, free_sum);
            unit_pixels.set(ck, free_v);
            unit_target.set(ck, free_sum);
            units_by_id.set(ck, meta_copy);
            locked_by_unit.push(free_v);
          }

          for (let i = 0; i < locked_by_unit.length; i++) {
            let fvs = locked_by_unit[i];
            for (let k = 0; k < fvs.length; k++) claimed[fvs[k]] = 1;
          }
        }
      }

      //Return statement
      return {
        active_levels: active_levels,
        level_counts: level_counts,
        unit_active: unit_active,
        unit_base_sum: unit_base_sum,
        unit_pixels: unit_pixels,
        unit_target: unit_target,
        unit_trusted: unit_trusted,
        units_by_id: units_by_id
      };
    }
  };
}

if (typeof module !== "undefined" && module.exports)
  module.exports = { ViscountSubadminHierarchy: global.ViscountSubadminHierarchy };
