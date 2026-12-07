//Initialise functions
{
  let GRID_H = 2160;
  let GRID_W = 4320;
  let PIXEL_COUNT = 2160*4320;

  let magnetic_composite_helper = {
    /**
     * Builds composite grid from ADM2 + ADM1 backfill matching `build_magnetic_adm123_v9.py`.
     * @alias magnetic_composite_helper.buildCompositeGrid
     *
     * @param {Int32Array|null} arg0_g1
     * @param {Array<Object>} arg1_u1_list
     * @param {Int32Array|null} arg2_g2
     * @param {Array<Object>} arg3_u2_list
     * @param {Uint8Array} arg4_land_mask
     * @param {Object} arg5_worker_api
     *
     * @returns {Object}
     */
    buildCompositeGrid (arg0_g1, arg1_u1_list, arg2_g2, arg3_u2_list, arg4_land_mask, arg5_worker_api) {
      //Convert from parameters
      let g1 = arg0_g1;
      let g2 = arg2_g2;
      let land_mask = arg4_land_mask;
      let u1_list = arg1_u1_list || [];
      let u2_list = arg3_u2_list || [];
      let worker_api = arg5_worker_api;

      //Declare local instance variables.
      let comp_grid = new Int32Array(PIXEL_COUNT);
      let comp_units = [];
      let next_cid = 1;

      //Function body
      if (g2 && u2_list.length > 0) {
        let max2 = 0;

        for (let i = 0; i < PIXEL_COUNT; i++) {
          if (g2[i] > max2) max2 = g2[i];
        }
        let px2 = new Int32Array(max2 + 1);
        let lut2 = new Int32Array(max2 + 1);

        for (let i = 0; i < PIXEL_COUNT; i++) {
          if (g2[i] > 0) px2[g2[i]]++;
        }
        for (let i = 0; i < u2_list.length; i++) {
          let u = u2_list[i];
          let oid = u.id | 0;
          let cnt = (oid <= max2) ? px2[oid] : 0;

          if (cnt >= 4 || (u.is_island && cnt >= 1)) {
            let cu = Object.assign({}, u);

            cu.id = next_cid;
            cu._l1_frac = 1.0;
            lut2[oid] = next_cid;
            comp_units.push(cu);
            next_cid++;
          }
        }
        for (let i = 0; i < PIXEL_COUNT; i++) {
          let v = g2[i];

          if (v > 0 && lut2[v] > 0) comp_grid[i] = lut2[v];
        }
      }

      if (g1 && u1_list.length > 0) {
        let max1 = 0;

        for (let i = 0; i < PIXEL_COUNT; i++) {
          if (g1[i] > max1) max1 = g1[i];
        }
        let orig1 = new Int32Array(max1 + 1);
        let need1 = new Int32Array(max1 + 1);
        let lut1 = new Int32Array(max1 + 1);
        let any_need = false;

        for (let i = 0; i < PIXEL_COUNT; i++) {
          let v1 = g1[i];

          if (v1 > 0) {
            orig1[v1]++;
            if (land_mask[i] && comp_grid[i] === 0) {
              need1[v1]++;
              any_need = true;
            }
          }
        }
        if (any_need) {
          for (let i = 0; i < u1_list.length; i++) {
            let u = u1_list[i];
            let oid = u.id | 0;
            let cnt = (oid <= max1) ? need1[oid] : 0;
            let orig_cnt = (oid <= max1) ? orig1[oid] : cnt;

            if (cnt >= 4 || (u.is_island && cnt >= 1)) {
              let cu = Object.assign({}, u);

              cu.id = next_cid;
              cu._l1_frac = (orig_cnt > cnt && cnt > 0) ? (cnt/orig_cnt) : 1.0;
              lut1[oid] = next_cid;
              comp_units.push(cu);
              next_cid++;
            }
          }
          for (let i = 0; i < PIXEL_COUNT; i++) {
            if (land_mask[i] && comp_grid[i] === 0 && g1[i] > 0) {
              let nid = lut1[g1[i]];

              if (nid > 0) comp_grid[i] = nid;
            }
          }
        }
      }

      let has_fg = false;

      for (let i = 0; i < PIXEL_COUNT; i++) {
        if (comp_grid[i] > 0) {
          has_fg = true;
          break;
        }
      }
      if (has_fg) {
        let umap = {};

        for (let i = 0; i < comp_units.length; i++) umap[comp_units[i].id] = comp_units[i];
        worker_api.fillInteriorLandHoles(comp_grid, null, 35);
        worker_api.absorbInlandExclaves(comp_grid, umap, 45, 0.70);
        worker_api.healRasterQuantizedRuns(comp_grid, umap, 18);

        let px_pre = new Int32Array(next_cid);

        for (let i = 0; i < PIXEL_COUNT; i++) {
          if (comp_grid[i] > 0) px_pre[comp_grid[i]]++;
        }
        let small_set = new Set();

        for (let i = 0; i < comp_units.length; i++) {
          let cid = comp_units[i].id;

          if (px_pre[cid] > 0 && px_pre[cid] < 4 && !comp_units[i].is_island) small_set.add(cid);
        }
        if (small_set.size > 0) worker_api.absorbMultiSourceBfs(comp_grid, small_set);
        worker_api.absorbInlandExclaves(comp_grid, umap, 45, 0.70);
      }

      let px_final = new Int32Array(next_cid);
      let km2_final = new Float64Array(next_cid);
      let row_km2 = new Float64Array(GRID_H);

      for (let r = 0; r < GRID_H; r++) {
        let lat_rad = (90.0 - (r + 0.5)*(180.0/GRID_H))*(Math.PI/180.0);

        row_km2[r] = 85.48*Math.cos(lat_rad);
      }
      for (let r = 0; r < GRID_H; r++) {
        let row_off = r*GRID_W;
        let rk = row_km2[r];

        for (let c = 0; c < GRID_W; c++) {
          let id = comp_grid[row_off + c];

          if (id > 0) {
            px_final[id]++;
            km2_final[id] += rk;
          }
        }
      }

      let kept = [];
      let keep_lut = new Int32Array(next_cid);
      let new_id = 1;

      for (let i = 0; i < comp_units.length; i++) {
        let cu = comp_units[i];
        let oid = cu.id | 0;
        let cnt = px_final[oid];

        if (cnt >= 4 || (cu.is_island && cnt >= 1)) {
          cu._est_km2 = km2_final[oid] > 0 ? km2_final[oid] : Math.max(1.0, cnt*55.0);
          cu.id = new_id;
          cu.pixel_count = cnt;
          keep_lut[oid] = new_id;
          kept.push(cu);
          new_id++;
        }
      }
      for (let i = 0; i < PIXEL_COUNT; i++) {
        if (comp_grid[i] > 0) comp_grid[i] = keep_lut[comp_grid[i]];
      }

      //Return statement
      return { comp_grid: comp_grid, comp_units: kept };
    }
  };

  module.exports = { magnetic_composite_helper: magnetic_composite_helper };
}
