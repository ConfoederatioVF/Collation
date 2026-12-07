//Import modules
let fs = require("node:fs");
let path = require("node:path");
let zlib = require("node:zlib");
let { parentPort } = require("node:worker_threads");

let { magnetic_composite_helper } = require("./magnetic_composite_helper");
let { magnetic_qa_renderer } = require("./magnetic_qa_renderer");

let GRID_H = 2160;
let GRID_W = 4320;
let PIXEL_COUNT = 2160*4320;

let BFS_QUEUE = new Int32Array(PIXEL_COUNT);
let VISITED_MARK = new Int32Array(PIXEL_COUNT);
let CUR_STAMP = 1;

//Initialise functions
{
  let magnetic_raster_worker = {
    /**
     * Absorbs detached inland enclaves (<= `arg2_max_exclave_px`) into highest-contact neighbours.
     * @alias magnetic_raster_worker.absorbInlandExclaves
     *
     * @param {Int32Array} arg0_id_grid
     * @param {Object} arg1_uid_to_unit
     * @param {number} [arg2_max_exclave_px=35]
     * @param {number} [arg3_land_ratio=0.70]
     *
     * @returns {Int32Array}
     */
    absorbInlandExclaves (arg0_id_grid, arg1_uid_to_unit, arg2_max_exclave_px, arg3_land_ratio) {
      //Convert from parameters
      let id_grid = arg0_id_grid;
      let land_ratio = (arg3_land_ratio !== undefined) ? Number(arg3_land_ratio) : 0.70;
      let max_exclave_px = (arg2_max_exclave_px !== undefined) ? Number(arg2_max_exclave_px) : 35;
      let uid_to_unit = arg1_uid_to_unit || {};

      //Declare local instance variables.
      let max_uid = 0;

      for (let i = 0; i < PIXEL_COUNT; i++) {
        if (id_grid[i] > max_uid) max_uid = id_grid[i];
      }
      if (max_uid === 0) return id_grid;

      let counts = new Int32Array(max_uid + 1);
      let min_r = new Int32Array(max_uid + 1);
      let max_r = new Int32Array(max_uid + 1);
      let min_c = new Int32Array(max_uid + 1);
      let max_c = new Int32Array(max_uid + 1);

      min_r.fill(GRID_H);
      min_c.fill(GRID_W);

      for (let r = 0; r < GRID_H; r++) {
        let row_off = r*GRID_W;

        for (let c = 0; c < GRID_W; c++) {
          let uid = id_grid[row_off + c];

          if (uid > 0) {
            counts[uid]++;
            if (r < min_r[uid]) min_r[uid] = r;
            if (r > max_r[uid]) max_r[uid] = r;
            if (c < min_c[uid]) min_c[uid] = c;
            if (c > max_c[uid]) max_c[uid] = c;
          }
        }
      }

      //Function body
      for (let uid = 1; uid <= max_uid; uid++) {
        if (counts[uid] <= 1) continue;
        let u = uid_to_unit[uid];

        if (u && (u.is_attested_exclave || u.is_island)) continue;
        let r0 = min_r[uid];
        let r1 = max_r[uid];
        let c0 = min_c[uid];
        let c1 = max_c[uid];
        let comp_list = [];

        CUR_STAMP++;
        let stamp = CUR_STAMP;

        for (let r = r0; r <= r1; r++) {
          let row_off = r*GRID_W;

          for (let c = c0; c <= c1; c++) {
            let p_idx = row_off + c;

            if (id_grid[p_idx] !== uid || VISITED_MARK[p_idx] === stamp) continue;
            let qh = 0;
            let qt = 0;

            BFS_QUEUE[qt++] = p_idx;
            VISITED_MARK[p_idx] = stamp;
            let comp_px = [];

            while (qh < qt) {
              let cur = BFS_QUEUE[qh++];
              let cr = (cur/GRID_W) | 0;
              let cc = cur - cr*GRID_W;

              comp_px.push(cur);
              if (cr > r0 && id_grid[cur - GRID_W] === uid && VISITED_MARK[cur - GRID_W] !== stamp) {
                VISITED_MARK[cur - GRID_W] = stamp;
                BFS_QUEUE[qt++] = cur - GRID_W;
              }
              if (cr < r1 && id_grid[cur + GRID_W] === uid && VISITED_MARK[cur + GRID_W] !== stamp) {
                VISITED_MARK[cur + GRID_W] = stamp;
                BFS_QUEUE[qt++] = cur + GRID_W;
              }
              if (cc > c0 && id_grid[cur - 1] === uid && VISITED_MARK[cur - 1] !== stamp) {
                VISITED_MARK[cur - 1] = stamp;
                BFS_QUEUE[qt++] = cur - 1;
              }
              if (cc < c1 && id_grid[cur + 1] === uid && VISITED_MARK[cur + 1] !== stamp) {
                VISITED_MARK[cur + 1] = stamp;
                BFS_QUEUE[qt++] = cur + 1;
              }
            }
            comp_list.push(comp_px);
          }
        }
        if (comp_list.length <= 1) continue;

        let main_idx = 0;

        for (let i = 1; i < comp_list.length; i++) {
          if (comp_list[i].length > comp_list[main_idx].length) main_idx = i;
        }
        for (let i = 0; i < comp_list.length; i++) {
          if (i === main_idx) continue;
          let cpx = comp_list[i];

          if (cpx.length > max_exclave_px) continue;
          let nbr_counts = new Map();
          let nbr_other = 0;
          let nbr_zero = 0;

          for (let j = 0; j < cpx.length; j++) {
            let cur = cpx[j];
            let cr = (cur/GRID_W) | 0;
            let cc = cur - cr*GRID_W;
            let nbs = [
              cr > 0 ? cur - GRID_W : -1,
              cr < GRID_H - 1 ? cur + GRID_W : -1,
              cc > 0 ? cur - 1 : -1,
              cc < GRID_W - 1 ? cur + 1 : -1
            ];

            for (let k = 0; k < 4; k++) {
              let ni = nbs[k];

              if (ni < 0) continue;
              let nid = id_grid[ni];

              if (nid === uid) continue;
              if (nid === 0) nbr_zero++;
              else {
                nbr_other++;
                nbr_counts.set(nid, (nbr_counts.get(nid) || 0) + 1);
              }
            }
          }
          let tot_b = nbr_other + nbr_zero;

          if (tot_b > 0 && (nbr_other/tot_b) >= land_ratio && nbr_counts.size > 0) {
            let best_nbr = 0;
            let best_cnt = -1;

            for (let [nid, cnt] of nbr_counts.entries()) {
              if (cnt > best_cnt) {
                best_cnt = cnt;
                best_nbr = nid;
              }
            }
            for (let j = 0; j < cpx.length; j++) id_grid[cpx[j]] = best_nbr;
          }
        }
      }

      //Return statement
      return id_grid;
    },


    /**
     * Multi-source BFS assigning pixels in `arg1_small_set` to nearest valid unit ID.
     * @alias magnetic_raster_worker.absorbMultiSourceBfs
     *
     * @param {Int32Array} arg0_id_grid
     * @param {Set<number>} arg1_small_set
     *
     * @returns {Int32Array}
     */
    absorbMultiSourceBfs (arg0_id_grid, arg1_small_set) {
      //Convert from parameters
      let id_grid = arg0_id_grid;
      let small_set = arg1_small_set;

      //Guard clauses
      if (!small_set || small_set.size === 0) return id_grid;

      //Declare local instance variables.
      let qh = 0;
      let qt = 0;

      CUR_STAMP++;
      let stamp = CUR_STAMP;

      //Function body
      for (let i = 0; i < PIXEL_COUNT; i++) {
        let v = id_grid[i];

        if (v > 0 && small_set.has(v)) {
          let r = (i/GRID_W) | 0;
          let c = i - r*GRID_W;
          let nbs = [
            r > 0 ? i - GRID_W : -1,
            r < GRID_H - 1 ? i + GRID_W : -1,
            c > 0 ? i - 1 : -1,
            c < GRID_W - 1 ? i + 1 : -1
          ];

          for (let k = 0; k < 4; k++) {
            let ni = nbs[k];

            if (ni >= 0 && id_grid[ni] > 0 && !small_set.has(id_grid[ni]) && VISITED_MARK[ni] !== stamp) {
              VISITED_MARK[ni] = stamp;
              BFS_QUEUE[qt++] = ni;
            }
          }
        }
      }
      while (qh < qt) {
        let cur = BFS_QUEUE[qh++];
        let assign_id = id_grid[cur];
        let r = (cur/GRID_W) | 0;
        let c = cur - r*GRID_W;
        let nbs = [
          r > 0 ? cur - GRID_W : -1,
          r < GRID_H - 1 ? cur + GRID_W : -1,
          c > 0 ? cur - 1 : -1,
          c < GRID_W - 1 ? cur + 1 : -1
        ];

        for (let k = 0; k < 4; k++) {
          let ni = nbs[k];

          if (ni >= 0 && id_grid[ni] > 0 && small_set.has(id_grid[ni]) && VISITED_MARK[ni] !== stamp) {
            id_grid[ni] = assign_id;
            VISITED_MARK[ni] = stamp;
            BFS_QUEUE[qt++] = ni;
          }
        }
      }

      //Return statement
      return id_grid;
    },


    /**
     * Absorbs non-island/non-city-state units smaller than `arg2_min_px` into dominant neighbours.
     * @alias magnetic_raster_worker.absorbSmallSlivers
     *
     * @param {Int32Array} arg0_id_grid
     * @param {Object} arg1_uid_to_unit
     * @param {number} [arg2_min_px=4]
     *
     * @returns {Int32Array}
     */
    absorbSmallSlivers (arg0_id_grid, arg1_uid_to_unit, arg2_min_px) {
      //Convert from parameters
      let id_grid = arg0_id_grid;
      let min_px = (arg2_min_px !== undefined) ? Number(arg2_min_px) : 4;
      let uid_to_unit = arg1_uid_to_unit || {};

      //Guard clauses
      if (min_px <= 1) return id_grid;

      //Declare local instance variables.
      let max_uid = 0;

      for (let i = 0; i < PIXEL_COUNT; i++) {
        if (id_grid[i] > max_uid) max_uid = id_grid[i];
      }
      if (max_uid === 0) return id_grid;

      let counts = new Int32Array(max_uid + 1);
      let sliver_px = new Map();

      for (let i = 0; i < PIXEL_COUNT; i++) {
        let uid = id_grid[i];

        if (uid > 0) counts[uid]++;
      }
      for (let uid = 1; uid <= max_uid; uid++) {
        if (counts[uid] > 0 && counts[uid] < min_px) {
          let u = uid_to_unit[uid];

          if (!u || (!u.is_island && !u.is_city_state)) sliver_px.set(uid, []);
        }
      }
      if (sliver_px.size === 0) return id_grid;

      //Function body
      for (let i = 0; i < PIXEL_COUNT; i++) {
        let uid = id_grid[i];

        if (sliver_px.has(uid)) sliver_px.get(uid).push(i);
      }
      for (let [uid, px_list] of sliver_px.entries()) {
        let nbr_counts = new Map();

        for (let j = 0; j < px_list.length; j++) {
          let cur = px_list[j];
          let cr = (cur/GRID_W) | 0;
          let cc = cur - cr*GRID_W;
          let nbs = [
            cr > 0 ? cur - GRID_W : -1,
            cr < GRID_H - 1 ? cur + GRID_W : -1,
            cc > 0 ? cur - 1 : -1,
            cc < GRID_W - 1 ? cur + 1 : -1
          ];

          for (let k = 0; k < 4; k++) {
            let ni = nbs[k];

            if (ni < 0) continue;
            let nid = id_grid[ni];

            if (nid > 0 && nid !== uid && !sliver_px.has(nid)) {
              nbr_counts.set(nid, (nbr_counts.get(nid) || 0) + 1);
            }
          }
        }
        if (nbr_counts.size > 0) {
          let best_nbr = 0;
          let best_cnt = -1;

          for (let [nid, cnt] of nbr_counts.entries()) {
            if (cnt > best_cnt) {
              best_cnt = cnt;
              best_nbr = nid;
            }
          }
          for (let j = 0; j < px_list.length; j++) id_grid[px_list[j]] = best_nbr;
        }
      }

      //Return statement
      return id_grid;
    },


    /**
     * Disambiguates duplicate case-insensitive unit names in place.
     * @alias magnetic_raster_worker.disambiguateNames
     *
     * @param {Array<Object>} arg0_units
     */
    disambiguateNames (arg0_units) {
      //Convert from parameters
      let units = arg0_units || [];

      //Declare local instance variables.
      let counts = new Map();
      let seen = new Map();
      let used = new Set();

      //Function body
      for (let i = 0; i < units.length; i++) {
        let low = String(units[i].name || "").trim().toLowerCase();

        counts.set(low, (counts.get(low) || 0) + 1);
        used.add(low);
      }
      for (let i = 0; i < units.length; i++) {
        let u = units[i];
        let low = String(u.name || "").trim().toLowerCase();

        if ((counts.get(low) || 0) > 1) {
          let n_seen = (seen.get(low) || 0) + 1;

          seen.set(low, n_seen);
          if (n_seen > 1) {
            let p_sfx = u.parent_unit_name;
            let cand = p_sfx ? `${u.name} (${p_sfx})` : "";

            if (cand && !used.has(cand.toLowerCase())) {
              u.name = cand;
            } else {
              let k_idx = n_seen;

              while (used.has(`${u.name} (${k_idx})`.toLowerCase())) k_idx++;
              u.name = `${u.name} (${k_idx})`;
            }
            used.add(u.name.trim().toLowerCase());
          }
        }
      }
    },


    /**
     * Fills enclosed `<= arg2_max_hole_px` zero-ID interior pinholes via nearest neighbour BFS.
     * @alias magnetic_raster_worker.fillInteriorLandHoles
     *
     * @param {Int32Array} arg0_id_grid
     * @param {Uint8Array|null} [arg1_land_mask]
     * @param {number} [arg2_max_hole_px=80]
     *
     * @returns {Int32Array}
     */
    fillInteriorLandHoles (arg0_id_grid, arg1_land_mask, arg2_max_hole_px) {
      //Convert from parameters
      let id_grid = arg0_id_grid;
      let land_mask = arg1_land_mask || null;
      let max_hole_px = (arg2_max_hole_px !== undefined) ? Number(arg2_max_hole_px) : 80;

      //Declare local instance variables.
      let r0 = GRID_H;
      let r1 = -1;
      let c0 = GRID_W;
      let c1 = -1;

      for (let r = 0; r < GRID_H; r++) {
        let row_off = r*GRID_W;

        for (let c = 0; c < GRID_W; c++) {
          if (id_grid[row_off + c] > 0) {
            if (r < r0) r0 = r;
            if (r > r1) r1 = r;
            if (c < c0) c0 = c;
            if (c > c1) c1 = c;
          }
        }
      }
      if (r1 < r0) return id_grid;

      let pr0 = Math.max(0, r0 - 1);
      let pr1 = Math.min(GRID_H - 1, r1 + 1);
      let pc0 = Math.max(0, c0 - 1);
      let pc1 = Math.min(GRID_W - 1, c1 + 1);

      //Function body
      CUR_STAMP++;
      let outer_stamp = CUR_STAMP;
      let qh = 0;
      let qt = 0;

      for (let c = pc0; c <= pc1; c++) {
        let i_top = pr0*GRID_W + c;
        let i_bot = pr1*GRID_W + c;

        if (id_grid[i_top] === 0 && VISITED_MARK[i_top] !== outer_stamp) {
          VISITED_MARK[i_top] = outer_stamp;
          BFS_QUEUE[qt++] = i_top;
        }
        if (id_grid[i_bot] === 0 && VISITED_MARK[i_bot] !== outer_stamp) {
          VISITED_MARK[i_bot] = outer_stamp;
          BFS_QUEUE[qt++] = i_bot;
        }
      }
      for (let r = pr0; r <= pr1; r++) {
        let i_lt = r*GRID_W + pc0;
        let i_rt = r*GRID_W + pc1;

        if (id_grid[i_lt] === 0 && VISITED_MARK[i_lt] !== outer_stamp) {
          VISITED_MARK[i_lt] = outer_stamp;
          BFS_QUEUE[qt++] = i_lt;
        }
        if (id_grid[i_rt] === 0 && VISITED_MARK[i_rt] !== outer_stamp) {
          VISITED_MARK[i_rt] = outer_stamp;
          BFS_QUEUE[qt++] = i_rt;
        }
      }
      while (qh < qt) {
        let cur = BFS_QUEUE[qh++];
        let cr = (cur/GRID_W) | 0;
        let cc = cur - cr*GRID_W;

        if (cr > pr0 && id_grid[cur - GRID_W] === 0 && VISITED_MARK[cur - GRID_W] !== outer_stamp) {
          VISITED_MARK[cur - GRID_W] = outer_stamp;
          BFS_QUEUE[qt++] = cur - GRID_W;
        }
        if (cr < pr1 && id_grid[cur + GRID_W] === 0 && VISITED_MARK[cur + GRID_W] !== outer_stamp) {
          VISITED_MARK[cur + GRID_W] = outer_stamp;
          BFS_QUEUE[qt++] = cur + GRID_W;
        }
        if (cc > pc0 && id_grid[cur - 1] === 0 && VISITED_MARK[cur - 1] !== outer_stamp) {
          VISITED_MARK[cur - 1] = outer_stamp;
          BFS_QUEUE[qt++] = cur - 1;
        }
        if (cc < pc1 && id_grid[cur + 1] === 0 && VISITED_MARK[cur + 1] !== outer_stamp) {
          VISITED_MARK[cur + 1] = outer_stamp;
          BFS_QUEUE[qt++] = cur + 1;
        }
      }

      CUR_STAMP++;
      let hole_stamp = CUR_STAMP;
      let fill_seeds = [];
      let fill_targets = [];

      for (let r = pr0 + 1; r < pr1; r++) {
        let row_off = r*GRID_W;

        for (let c = pc0 + 1; c < pc1; c++) {
          let idx = row_off + c;

          if (id_grid[idx] !== 0 || VISITED_MARK[idx] === outer_stamp || VISITED_MARK[idx] === hole_stamp) continue;
          if (land_mask && land_mask[idx] === 0) continue;
          let cqh = 0;
          let cqt = 0;
          let comp = [];

          VISITED_MARK[idx] = hole_stamp;
          BFS_QUEUE[cqt++] = idx;
          while (cqh < cqt) {
            let cur = BFS_QUEUE[cqh++];
            let nbs = [cur - GRID_W, cur + GRID_W, cur - 1, cur + 1];

            comp.push(cur);
            for (let k = 0; k < 4; k++) {
              let ni = nbs[k];

              if (id_grid[ni] === 0 && VISITED_MARK[ni] !== outer_stamp && VISITED_MARK[ni] !== hole_stamp) {
                if (!land_mask || land_mask[ni] === 1) {
                  VISITED_MARK[ni] = hole_stamp;
                  BFS_QUEUE[cqt++] = ni;
                }
              }
            }
          }
          if (comp.length <= max_hole_px) {
            for (let j = 0; j < comp.length; j++) {
              let cur = comp[j];
              let nbs = [cur - GRID_W, cur + GRID_W, cur - 1, cur + 1];

              fill_targets.push(cur);
              for (let k = 0; k < 4; k++) {
                if (id_grid[nbs[k]] > 0) fill_seeds.push(nbs[k]);
              }
            }
          }
        }
      }

      if (fill_targets.length > 0 && fill_seeds.length > 0) {
        CUR_STAMP++;
        let t_stamp = CUR_STAMP;

        for (let i = 0; i < fill_targets.length; i++) VISITED_MARK[fill_targets[i]] = t_stamp;
        CUR_STAMP++;
        let s_stamp = CUR_STAMP;
        let sqh = 0;
        let sqt = 0;

        for (let i = 0; i < fill_seeds.length; i++) {
          let si = fill_seeds[i];

          if (VISITED_MARK[si] !== s_stamp) {
            VISITED_MARK[si] = s_stamp;
            BFS_QUEUE[sqt++] = si;
          }
        }
        while (sqh < sqt) {
          let cur = BFS_QUEUE[sqh++];
          let uid = id_grid[cur];
          let cr = (cur/GRID_W) | 0;
          let cc = cur - cr*GRID_W;
          let nbs = [
            cr > 0 ? cur - GRID_W : -1,
            cr < GRID_H - 1 ? cur + GRID_W : -1,
            cc > 0 ? cur - 1 : -1,
            cc < GRID_W - 1 ? cur + 1 : -1
          ];

          for (let k = 0; k < 4; k++) {
            let ni = nbs[k];

            if (ni >= 0 && VISITED_MARK[ni] === t_stamp) {
              id_grid[ni] = uid;
              VISITED_MARK[ni] = s_stamp;
              BFS_QUEUE[sqt++] = ni;
            }
          }
        }
      }

      //Return statement
      return id_grid;
    },


    /**
     * Breaks accidental `>= arg2_max_run` axis-aligned quantized runs on non-survey borders.
     * @alias magnetic_raster_worker.healRasterQuantizedRuns
     *
     * @param {Int32Array} arg0_grid
     * @param {Object} arg1_umap
     * @param {number} [arg2_max_run=18]
     *
     * @returns {Int32Array}
     */
    healRasterQuantizedRuns (arg0_grid, arg1_umap, arg2_max_run) {
      //Convert from parameters
      let g = arg0_grid;
      let max_run = (arg2_max_run !== undefined) ? Number(arg2_max_run) : 18;
      let umap = arg1_umap || {};

      //Declare local instance variables.
      let r0 = 180;
      let r1 = Math.min(780, GRID_H - 2);
      let c0 = 1750;
      let c1 = Math.min(2650, GRID_W - 2);

      //Function body
      for (let c = c0; c < c1; c++) {
        let r = r0;

        while (r < r1) {
          let id1 = g[r*GRID_W + c];
          let id2 = g[r*GRID_W + c + 1];

          if (id1 <= 0 || id2 <= 0 || id1 === id2) {
            r++;
            continue;
          }
          let re_idx = r + 1;

          while (re_idx < r1 && g[re_idx*GRID_W + c] === id1 && g[re_idx*GRID_W + c + 1] === id2) re_idx++;
          if ((re_idx - r) >= max_run) {
            let u1 = umap[id1] || {};
            let u2 = umap[id2] || {};

            if (!u1.is_survey_border && !u2.is_survey_border) {
              let toggle = false;

              for (let pos = r + 8; pos < re_idx - 2; pos += 10) {
                let p_off = pos*GRID_W + c;

                if (!toggle) {
                  if (g[p_off - 1] === id1 && g[p_off - GRID_W] === id1 && g[p_off + GRID_W] === id1) g[p_off] = id2;
                } else {
                  if (g[p_off + 2] === id2 && g[p_off - GRID_W + 1] === id2 && g[p_off + GRID_W + 1] === id2) g[p_off + 1] = id1;
                }
                toggle = !toggle;
              }
            }
          }
          r = re_idx;
        }
      }

      for (let r = r0; r < r1; r++) {
        let r_off = r*GRID_W;
        let r1_off = (r + 1)*GRID_W;
        let c = c0;

        while (c < c1) {
          let id1 = g[r_off + c];
          let id2 = g[r1_off + c];

          if (id1 <= 0 || id2 <= 0 || id1 === id2) {
            c++;
            continue;
          }
          let ce_idx = c + 1;

          while (ce_idx < c1 && g[r_off + ce_idx] === id1 && g[r1_off + ce_idx] === id2) ce_idx++;
          if ((ce_idx - c) >= max_run) {
            let u1 = umap[id1] || {};
            let u2 = umap[id2] || {};

            if (!u1.is_survey_border && !u2.is_survey_border) {
              let toggle = false;

              for (let pos = c + 8; pos < ce_idx - 2; pos += 10) {
                if (!toggle) {
                  if (g[r_off - GRID_W + pos] === id1 && g[r_off + pos - 1] === id1 && g[r_off + pos + 1] === id1) g[r_off + pos] = id2;
                } else {
                  if (g[r1_off + GRID_W + pos] === id2 && g[r1_off + pos - 1] === id2 && g[r1_off + pos + 1] === id2) g[r1_off + pos] = id1;
                }
                toggle = !toggle;
              }
            }
          }
          c = ce_idx;
        }
      }

      //Return statement
      return g;
    },


    /**
     * Rasterises units using exact pixel-centre scanline parity matching `viscount_subadmin_utils.py`.
     * @alias magnetic_raster_worker.rasteriseGeometries
     *
     * @param {Array<Object>} arg0_units
     * @param {Object} arg1_geom_map
     * @param {Uint8Array} arg2_land_mask
     * @param {number} [arg3_min_non_island_px=4]
     * @param {number} [arg4_max_hole_px=80]
     *
     * @returns {Int32Array}
     */
    rasteriseGeometries (arg0_units, arg1_geom_map, arg2_land_mask, arg3_min_non_island_px, arg4_max_hole_px) {
      //Convert from parameters
      let geom_map = arg1_geom_map;
      let land_mask = arg2_land_mask;
      let max_hole_px = (arg4_max_hole_px !== undefined) ? Number(arg4_max_hole_px) : 80;
      let min_px = (arg3_min_non_island_px !== undefined) ? Number(arg3_min_non_island_px) : 4;
      let units = arg0_units || [];

      //Declare local instance variables.
      let id_grid = new Int32Array(PIXEL_COUNT);
      let indexed = [];
      let uid_to_unit = {};

      for (let i = 0; i < units.length; i++) {
        let u = units[i];

        u.id = i + 1;
        uid_to_unit[u.id] = u;
        let bsrc = String(u.border_source || "primary_hgis").trim().toLowerCase();
        let tier = 0;

        if (bsrc === "plate_traced") tier = 2;
        else if (bsrc === "primary_hgis" || bsrc === "attested_hgis" || bsrc === "ohm_hgis" || bsrc === "census_adm1") tier = 1;
        indexed.push({ tier: tier, prio: Number(u.priority || 0.0), idx: i, u: u });
      }
      indexed.sort(function (arg0_a, arg1_b) {
        if (arg0_a.tier !== arg1_b.tier) return arg0_a.tier - arg1_b.tier;
        if (arg0_a.prio !== arg1_b.prio) return arg0_a.prio - arg1_b.prio;
        return arg0_a.idx - arg1_b.idx;
      });

      //Function body
      for (let ui = 0; ui < indexed.length; ui++) {
        let u = indexed[ui].u;
        let uid = u.id;
        let g = geom_map[`${u.entity_uid}|${u.ev_idx}`];

        if (!g || !g.rings || g.rings.length === 0) continue;
        let minx = g.bbox[0];
        let miny = g.bbox[1];
        let maxx = g.bbox[2];
        let maxy = g.bbox[3];
        let c0 = Math.max(0, Math.floor((minx + 180.0)*12.0) - 1);
        let c1 = Math.min(GRID_W - 1, Math.ceil((maxx + 180.0)*12.0) + 1);
        let r0 = Math.max(0, Math.floor((90.0 - maxy)*12.0) - 1);
        let r1 = Math.min(GRID_H - 1, Math.ceil((90.0 - miny)*12.0) + 1);

        if (c1 < c0 || r1 < r0) continue;
        let hit_any = false;
        let rings = g.rings;

        for (let r = r0; r <= r1; r++) {
          let py = 90.0 - (r + 0.5)*(180.0/GRID_H);
          let xs_int = [];

          for (let ri = 0; ri < rings.length; ri++) {
            let arr = rings[ri];
            let n = arr.length;

            if (n < 6) continue;
            for (let k = 0; k < n - 2; k += 2) {
              let x0 = arr[k];
              let y0 = arr[k + 1];
              let x1 = arr[k + 2];
              let y1 = arr[k + 3];

              if ((y0 > py) !== (y1 > py)) xs_int.push(x0 + ((py - y0)*(x1 - x0))/(y1 - y0));
            }
          }
          if (xs_int.length < 2) continue;
          if (xs_int.length === 2) {
            if (xs_int[0] > xs_int[1]) {
              let tmp_x = xs_int[0];

              xs_int[0] = xs_int[1];
              xs_int[1] = tmp_x;
            }
          } else {
            xs_int.sort(function (arg0_x, arg1_x) { return arg0_x - arg1_x; });
          }
          let row_off = r*GRID_W;

          for (let p = 0; p + 1 < xs_int.length; p += 2) {
            let cs = Math.max(c0, Math.ceil((xs_int[p] + 180.0)*12.0 - 0.5));
            let ce = Math.min(c1, Math.floor((xs_int[p + 1] + 180.0)*12.0 - 0.5));

            for (let c = cs; c <= ce; c++) {
              if (land_mask[row_off + c]) {
                id_grid[row_off + c] = uid;
                hit_any = true;
              }
            }
          }
        }
        if (!hit_any && Array.isArray(u.rep_xy)) {
          let ry = Math.min(GRID_H - 1, Math.max(0, Math.floor((90.0 - u.rep_xy[1])*12.0)));
          let cx = Math.min(GRID_W - 1, Math.max(0, Math.floor((u.rep_xy[0] + 180.0)*12.0)));

          if (land_mask[ry*GRID_W + cx]) id_grid[ry*GRID_W + cx] = uid;
        }
      }

      for (let r = 1; r < GRID_H - 1; r++) {
        let ro = r*GRID_W;

        for (let c = 0; c < GRID_W; c++) {
          let idx = ro + c;

          if (id_grid[idx] === 0 && id_grid[idx - GRID_W] > 0 && id_grid[idx - GRID_W] === id_grid[idx + GRID_W]) {
            if (land_mask[idx]) id_grid[idx] = id_grid[idx - GRID_W];
          } else if (id_grid[idx] === 0 && c > 0 && c < GRID_W - 1 && id_grid[idx - 1] > 0 && id_grid[idx - 1] === id_grid[idx + 1]) {
            if (land_mask[idx]) id_grid[idx] = id_grid[idx - 1];
          }
        }
      }

      if (max_hole_px > 0) this.fillInteriorLandHoles(id_grid, land_mask, max_hole_px);
      this.absorbInlandExclaves(id_grid, uid_to_unit, 35, 0.70);
      if (min_px > 1) this.absorbSmallSlivers(id_grid, uid_to_unit, min_px);

      //Return statement
      return id_grid;
    }
  };

  parentPort.on("message", async function (arg0_msg) {
    try {
      let msg = arg0_msg;

      if (msg.type === "level_group") {
        let land_mask = new Uint8Array(fs.readFileSync(msg.land_mask_path));
        let min_px = (msg.lvl === 3) ? 1 : 4;
        let id_grid = magnetic_raster_worker.rasteriseGeometries(
          msg.base_units, msg.geom_map, land_mask, min_px, 120
        );
        let max_u = msg.base_units.length;
        let px_counts = new Int32Array(max_u + 1);

        for (let i = 0; i < PIXEL_COUNT; i++) {
          if (id_grid[i] > 0 && id_grid[i] <= max_u) px_counts[id_grid[i]]++;
        }

        let first_png = null;
        let summaries = [];

        for (let yi = 0; yi < msg.years.length; yi++) {
          let yobj = msg.years[yi];

          for (let ui = 0; ui < msg.base_units.length; ui++) {
            msg.base_units[ui].id = ui + 1;
            Object.assign(msg.base_units[ui], yobj.unit_overrides[ui]);
          }
          let res = await magnetic_qa_renderer.writeRasterAndMeta(
            id_grid, msg.base_units, px_counts,
            yobj.png_path, yobj.meta_path, yobj.year, msg.lvl,
            first_png === null, first_png
          );

          if (first_png === null) first_png = yobj.png_path;
          if (yobj.qa_path) {
            await magnetic_qa_renderer.renderDualPanelQaPng(
              yobj.year, msg.lvl, id_grid, res.clean_units, res.sources, yobj.qa_path
            );
          }
          summaries.push({ year: yobj.year, lvl: msg.lvl, units_meta: res.clean_units });
        }

        fs.mkdirSync(path.dirname(msg.grid_cache_path), { recursive: true });
        fs.writeFileSync(msg.grid_cache_path, zlib.deflateSync(Buffer.from(id_grid.buffer), { level: 1 }));
        parentPort.postMessage({ ok: true, id: msg.id, summaries: summaries });
      } else if (msg.type === "comp_group") {
        let land_mask = new Uint8Array(fs.readFileSync(msg.land_mask_path));
        let g1 = msg.grid1_cache_path ? new Int32Array(zlib.inflateSync(fs.readFileSync(msg.grid1_cache_path)).buffer) : null;
        let g2 = msg.grid2_cache_path ? new Int32Array(zlib.inflateSync(fs.readFileSync(msg.grid2_cache_path)).buffer) : null;
        let c_res = magnetic_composite_helper.buildCompositeGrid(
          g1, msg.base_u1, g2, msg.base_u2, land_mask, magnetic_raster_worker
        );
        let comp_grid = c_res.comp_grid;
        let comp_tmpl = c_res.comp_units;
        let max_cid = comp_tmpl.length;
        let c_px = new Int32Array(max_cid + 1);

        for (let i = 0; i < PIXEL_COUNT; i++) {
          if (comp_grid[i] > 0 && comp_grid[i] <= max_cid) c_px[comp_grid[i]]++;
        }

        let first_png = null;

        for (let yi = 0; yi < msg.years.length; yi++) {
          let yobj = msg.years[yi];
          let u1_by_uid = {};
          let u2_by_uid = {};

          for (let i = 0; i < yobj.u1.length; i++) u1_by_uid[yobj.u1[i].entity_uid] = yobj.u1[i];
          for (let i = 0; i < yobj.u2.length; i++) u2_by_uid[yobj.u2[i].entity_uid] = yobj.u2[i];
          let yr_units = [];

          for (let i = 0; i < comp_tmpl.length; i++) {
            let cu = Object.assign({}, comp_tmpl[i]);
            let cur = (cu.adm_level === 2 ? u2_by_uid : u1_by_uid)[cu.entity_uid];

            if (cur) {
              cu.name = cur.name;
              cu.parent_unit_name = cur.parent_unit_name;
              cu.population = cur.population;
              cu.population_reliability = cur.population_reliability;
              cu.enumeration_source = cur.enumeration_source;
              cu.enumeration_method = cur.enumeration_method;
              cu.uncertainty_pct = cur.uncertainty_pct;
              cu.is_city_state = cur.is_city_state;
              if (cu.adm_level === 1 && cu.population !== null && cu._l1_frac < 0.9999) {
                cu.population = Math.max(1, Math.round(Number(cu.population)*cu._l1_frac));
              }
              if (cu.population !== null && !cu.is_city_state && cu._est_km2 > 0) {
                if ((Number(cu.population)/cu._est_km2) > 24000.0) {
                  cu.population = Math.max(1, Math.round(24000.0*cu._est_km2));
                }
              }
            }
            yr_units.push(cu);
          }
          magnetic_raster_worker.disambiguateNames(yr_units);
          let wres = await magnetic_qa_renderer.writeRasterAndMeta(
            comp_grid, yr_units, c_px,
            yobj.png_path, yobj.meta_path, yobj.year, null,
            first_png === null, first_png
          );

          if (first_png === null) first_png = yobj.png_path;
          if (yobj.qa_path) {
            await magnetic_qa_renderer.renderCompositeQaPng(comp_grid, wres.clean_units, yobj.year, yobj.qa_path);
          }
        }
        parentPort.postMessage({ ok: true, id: msg.id });
      }
    } catch (err) {
      parentPort.postMessage({ ok: false, id: arg0_msg ? arg0_msg.id : -1, error: err.stack || err.message });
    }
  });
}
