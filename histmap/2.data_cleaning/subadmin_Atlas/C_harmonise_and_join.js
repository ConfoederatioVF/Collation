//Import modules
let child_process = require("node:child_process");
let crypto = require("node:crypto");
let fs = require("node:fs");
let os = require("node:os");
let path = require("node:path");
let GeosFramework = require(path.resolve(__dirname, "../../../UF/js/geospatiale/geos_framework.js"));
let { approxKm2, DefactoIndex, repairGeom } = require(path.join(__dirname, "A_build_defacto_index.js"));
let helpers = require(path.join(__dirname, "C_harmonise_helpers.js"));
let { ResourceGuard } = require(path.join(__dirname, "resource_guard.js"));
let topology_screen = require(path.join(__dirname, "gpu_topology.js"));
let sc = require(path.join(__dirname, "subadmin_common.js"));

//Initialise constants
let HARMONISED_JSONL = path.join(sc.REPORTS_DIR, "harmonised_entities.jsonl");

//Initialise functions
{
  let appendCoalescedInterval = function (arg0_list, arg1_sub) {
    if (arg0_list.length > 0) {
      let prev = arg0_list[arg0_list.length - 1];
      if (
        Math.trunc(prev.t_end) === Math.trunc(arg1_sub.t_start)
        && prev.geom === arg1_sub.geom
        && prev.state_id === arg1_sub.state_id
        && prev.name === arg1_sub.name
        && prev.endonym === arg1_sub.endonym
        && prev.source === arg1_sub.source
      ) {
        prev.t_end = arg1_sub.t_end;
        return;
      }
    }
    arg0_list.push(arg1_sub);
  };

  let harmonise_engine = {
    async mergeEntityGroup (arg0_members, arg1_z_map, arg2_defacto_idx) {
      //Return statement
      return helpers.mergeEntityGroup(arg0_members, arg1_z_map, arg2_defacto_idx);
    },

    splitRecordByAdmLevel (arg0_record) {
      //Return statement
      return helpers.splitRecordByAdmLevel(arg0_record);
    },

    appendPureMemRecords (arg0_merged_pool, arg1_record) {
      //Return statement
      return helpers.appendPureMemRecords(arg0_merged_pool, arg1_record);
    },

    compileChunk (arg0_task, arg1_handles) {
      //Return statement
      return helpers.compileChunk(arg0_task, arg1_handles);
    },

    /**
     * Executes seam clipping and chunk compilation for a single dirty `(adm_level, region)` chunk.
     * @alias harmonise_engine.processSingleDirtyChunk
     *
     * @param {Object} arg0_payload
     * @param {Map} arg1_handles
     *
     * @returns {Promise<Object>}
     */
    async processSingleDirtyChunk (arg0_payload, arg1_handles) {
      let { adm_lvl, cands_by_pos, cit_pairs, ckey, cpath, items_pos, map_settings, pm_by_pos, reg } = arg0_payload;
      let cit_to_id = new Map(cit_pairs);
      let chunk_with_peers = [];
      let unclipped_list = [];

      for (let ii = 0; ii < items_pos.length; ii++) {
        let pos_i = items_pos[ii];
        let pm_i = pm_by_pos[pos_i];
        let peers = cands_by_pos[pos_i];
        if (!peers || peers.length === 0) {
          if (pm_i.kind === "disk") {
            unclipped_list.push({ kind: "disk", length: pm_i.length, offset: pm_i.offset, path: pm_i.path, unique_key: pm_i.unique_key });
          } else {
            unclipped_list.push({ kind: "mem", rec: pm_i.rec, unique_key: pm_i.unique_key });
          }
        } else {
          chunk_with_peers.push([pos_i, pm_i, peers]);
        }
      }

      let peer_ivs_cache = new Map();
      let getPeerIvsCached = async function (arg_p_pos) {
        if (peer_ivs_cache.has(arg_p_pos)) {
          let val = peer_ivs_cache.get(arg_p_pos);
          peer_ivs_cache.delete(arg_p_pos);
          peer_ivs_cache.set(arg_p_pos, val);
          return val;
        }
        let pm_p = pm_by_pos[arg_p_pos];
        let rec_p = (pm_p.kind === "mem") ? pm_p.rec : helpers.readRecordAt(arg1_handles, pm_p.path, pm_p.offset, pm_p.length);
        let ivs_p = await helpers.materialiseIntervals(rec_p);
        peer_ivs_cache.set(arg_p_pos, ivs_p);
        if (peer_ivs_cache.size > 2500) {
          let oldest = peer_ivs_cache.keys().next().value;
          peer_ivs_cache.delete(oldest);
        }
        return ivs_p;
      };

      let scr_delta = { device: "none", elapsed_sec: 0.0, may_overlap: 0, pruned_disjoint: 0, screened: 0 };
      let overlap_fixes = 0;
      let seam_entities_ck = [];

      for (let b0 = 0; b0 < chunk_with_peers.length; b0 += 48) {
        let sub_peers = chunk_with_peers.slice(b0, b0 + 48);
        let ent_ivs_batch = new Map();
        let pairs_batch = [];
        let pair_lookup = [];

        for (let sp_i = 0; sp_i < sub_peers.length; sp_i++) {
          let [pos_i, pm_i, peers] = sub_peers[sp_i];
          let rec_i = (pm_i.kind === "mem") ? pm_i.rec : helpers.readRecordAt(arg1_handles, pm_i.path, pm_i.offset, pm_i.length);
          let ent_ivs = await helpers.materialiseIntervals(rec_i);
          ent_ivs_batch.set(pos_i, [pm_i.unique_key, ent_ivs]);
          for (let iv_idx = 0; iv_idx < ent_ivs.length; iv_idx++) {
            let iv = ent_ivs[iv_idx];
            let t0_iv = iv.t_start;
            let t1_iv = iv.t_end;
            let b_ent = GeosFramework.bounds(iv.geom);
            if (!b_ent) continue;
            for (let pi = 0; pi < peers.length; pi++) {
              let p_pos = peers[pi];
              let pm_p = pm_by_pos[p_pos];
              if (pm_p.t_max <= t0_iv || pm_p.t_min >= t1_iv) continue;
              let peer_ivs = await getPeerIvsCached(p_pos);
              for (let p_iv_idx = 0; p_iv_idx < peer_ivs.length; p_iv_idx++) {
                let p_iv = peer_ivs[p_iv_idx];
                if (p_iv.t_end > t0_iv && p_iv.t_start < t1_iv) {
                  let b_p = GeosFramework.bounds(p_iv.geom);
                  if (b_p && b_ent[0] <= b_p[2] && b_ent[2] >= b_p[0] && b_ent[1] <= b_p[3] && b_ent[3] >= b_p[1]) {
                    let pid = pairs_batch.length;
                    pairs_batch.push([pid, iv.geom, p_iv.geom]);
                    pair_lookup.push([pos_i, iv_idx, p_pos, p_iv_idx]);
                  }
                }
              }
            }
          }
        }

        let { may_overlap, stats: b_stats } = await topology_screen.screenPolygonPairs(pairs_batch);
        if (b_stats.device && b_stats.device !== "none") scr_delta.device = b_stats.device;
        scr_delta.elapsed_sec = Number((scr_delta.elapsed_sec + (b_stats.elapsed_sec || 0)).toFixed(3));
        scr_delta.screened += (b_stats.screened || 0);
        scr_delta.may_overlap += (b_stats.may_overlap || 0);
        scr_delta.pruned_disjoint += (b_stats.pruned_disjoint || 0);

        let surviving_by_ent_iv = new Map();
        for (let pid of may_overlap) {
          let [pos_i, iv_idx, p_pos, p_iv_idx] = pair_lookup[pid];
          let lk = `${pos_i}:${iv_idx}`;
          if (!surviving_by_ent_iv.has(lk)) surviving_by_ent_iv.set(lk, []);
          surviving_by_ent_iv.get(lk).push([p_pos, p_iv_idx]);
        }

        for (let sp_i = 0; sp_i < sub_peers.length; sp_i++) {
          let [pos_i] = sub_peers[sp_i];
          let [ent_uid, ent_ivs] = ent_ivs_batch.get(pos_i);
          let new_ivs = [];
          let any_clipped = false;

          for (let iv_idx = 0; iv_idx < ent_ivs.length; iv_idx++) {
            let iv = ent_ivs[iv_idx];
            let surv = surviving_by_ent_iv.get(`${pos_i}:${iv_idx}`);
            if (!surv || surv.length === 0) {
              appendCoalescedInterval(new_ivs, Object.assign({}, iv));
              continue;
            }
            let g_cur = iv.geom;
            let t0_iv = iv.t_start;
            let t1_iv = iv.t_end;
            let p_ivs = [];
            for (let s_i = 0; s_i < surv.length; s_i++) {
              let [p_pos, p_iv_idx] = surv[s_i];
              let p_iv = (await getPeerIvsCached(p_pos))[p_iv_idx];
              if (await GeosFramework.intersects(g_cur, p_iv.geom)) p_ivs.push(p_iv);
            }
            if (p_ivs.length === 0) {
              appendCoalescedInterval(new_ivs, Object.assign({}, iv));
              continue;
            }

            let bp_set = new Set([t0_iv, t1_iv]);
            for (let pi = 0; pi < p_ivs.length; pi++) {
              bp_set.add(Math.max(t0_iv, Math.min(t1_iv, p_ivs[pi].t_start)));
              bp_set.add(Math.max(t0_iv, Math.min(t1_iv, p_ivs[pi].t_end)));
            }
            let bps = Array.from(bp_set).sort(function (a, b) { return a - b; });
            let cutter_cache = new Map();

            for (let s_idx = 0; s_idx < bps.length - 1; s_idx++) {
              let seg_t0 = bps[s_idx];
              let seg_t1 = bps[s_idx + 1];
              if (seg_t1 <= seg_t0) continue;
              let active_cutters = [];
              let c_ids = [];
              for (let pi = 0; pi < p_ivs.length; pi++) {
                if (p_ivs[pi].t_start <= seg_t0 && seg_t1 <= p_ivs[pi].t_end) {
                  active_cutters.push(p_ivs[pi].geom);
                  c_ids.push(pi);
                }
              }
              if (active_cutters.length === 0) {
                appendCoalescedInterval(new_ivs, Object.assign({}, iv, { t_end: seg_t1, t_start: seg_t0 }));
                continue;
              }
              let c_key = c_ids.join(",");
              let cached = cutter_cache.get(c_key);
              if (!cached) {
                try {
                  let cutter_u = (active_cutters.length === 1) ? active_cutters[0] : await GeosFramework.unionGeoms(active_cutters);
                  let inter_g = cutter_u ? await GeosFramework.intersection(g_cur, cutter_u) : null;
                  let inter_km2 = inter_g ? await approxKm2(inter_g) : 0.0;
                  if (inter_km2 > 1.0) {
                    let raw_diff = await GeosFramework.difference(g_cur, cutter_u);
                    let diff_g = raw_diff ? await sc.repairAndNormaliseGeom(raw_diff) : null;
                    if (!diff_g || (await approxKm2(diff_g)) < 0.2) cached = ["erased", null];
                    else cached = ["clipped", diff_g];
                  } else {
                    cached = ["unchanged", null];
                  }
                } catch (e) {
                  cached = ["unchanged", null];
                }
                cutter_cache.set(c_key, cached);
              }

              let [c_status, c_geom] = cached;
              if (c_status === "erased") {
                overlap_fixes++;
                any_clipped = true;
              } else if (c_status === "clipped") {
                overlap_fixes++;
                any_clipped = true;
                appendCoalescedInterval(new_ivs, Object.assign({}, iv, { geom: c_geom, t_end: seg_t1, t_start: seg_t0 }));
              } else {
                appendCoalescedInterval(new_ivs, Object.assign({}, iv, { t_end: seg_t1, t_start: seg_t0 }));
              }
            }
          }

          if (!any_clipped) {
            let pm_i = pm_by_pos[pos_i];
            if (pm_i.kind === "disk") {
              unclipped_list.push({ kind: "disk", length: pm_i.length, offset: pm_i.offset, path: pm_i.path, unique_key: ent_uid });
            } else {
              unclipped_list.push({ kind: "mem", rec: pm_i.rec, unique_key: ent_uid });
            }
          } else {
            let snaps = helpers.intervalsToSnapshots(new_ivs);
            if (snaps.length > 0) seam_entities_ck.push([ent_uid, snaps]);
          }
        }
      }

      let res = await helpers.compileChunk({
        adm_lvl: adm_lvl,
        chunk_key: ckey,
        chunk_path: cpath,
        cit_to_id: cit_to_id,
        map_settings: map_settings,
        precomputed_seam_entities: seam_entities_ck,
        reg: reg,
        unclipped_items: unclipped_list
      }, arg1_handles);
      peer_ivs_cache.clear();

      //Return statement
      return { overlap_fixes: overlap_fixes, res: res, scr_totals: scr_delta };
    },

    /**
     * Executes chunked harmonisation into disjoint `adm<n>_<REGION>.naissance` chunks.
     * @alias harmonise_engine.runHarmonise
     *
     * @param {boolean} [arg0_force_all=false]
     *
     * @returns {Promise<Object>}
     */
    async runHarmonise (arg0_force_all) {
      let force_all = Boolean(arg0_force_all);
      let t0 = Date.now();
      let cfg = sc.loadConfig();
      let z_map = new Map();
      let reg_to_id = new Map();
      for (let i = 0; i < cfg.regions.length; i++) {
        z_map.set(cfg.regions[i].key, parseInt(cfg.regions[i].z_priority, 10));
        reg_to_id.set(cfg.regions[i].key, i);
      }

      let guard = new ResourceGuard("C_harmonise_and_join").enter();
      let handles = new Map();
      guard.registerCallback(function () {
        for (let fh of handles.values()) {
          try { fs.closeSync(fh); } catch (e) {}
        }
        handles.clear();
      });

      try {
        if (fs.existsSync(HARMONISED_JSONL)) {
          try { fs.unlinkSync(HARMONISED_JSONL); } catch (e) {}
        }

        let index_entries = [];
        let shard_hashes = {};
        let region_counts = {};
        let by_reg_cits = new Map();

        for (let i = 0; i < cfg.regions.length; i++) {
          let reg = cfg.regions[i].key;
          let sp = path.join(sc.SHARDS_DIR, `${reg}.jsonl`);
          if (!fs.existsSync(sp)) throw new Error(`Missing regional shard: ${sp}`);
          let idx_res = helpers.indexShardFile(reg, sp);
          shard_hashes[reg] = idx_res.digest;
          region_counts[reg] = idx_res.entries.length;
          by_reg_cits.set(reg, idx_res.reg_cits);
          for (let e = 0; e < idx_res.entries.length; e++) index_entries.push(idx_res.entries[e]);
        }

        let cit_set = new Set();
        for (let c_list of by_reg_cits.values()) {
          for (let i = 0; i < c_list.length; i++) {
            if (c_list[i]) cit_set.add(c_list[i]);
          }
        }
        let global_unique_cits = Array.from(cit_set).sort();
        let cit_to_id = new Map();
        let id_to_cit = {};
        for (let i = 0; i < global_unique_cits.length; i++) {
          let sid = String(i + 1);
          cit_to_id.set(global_unique_cits[i], sid);
          id_to_cit[sid] = global_unique_cits[i];
        }
        let global_cit_hash = crypto.createHash("sha256").update(global_unique_cits.join("\n"), "utf8").digest("hex");
        console.log(`[C_harmonise_and_join] Global subadmin citations: ${global_unique_cits.length} unique atomic sources (hash=${global_cit_hash.slice(0, 12)})`);
        console.log(`[C_harmonise_and_join] Indexed ${index_entries.length} entities across ${Object.keys(region_counts).length} regions in ${((Date.now() - t0)/1000.0).toFixed(2)}s`);

        //Pass 2: Cross-region split merging
        let by_crk = new Map();
        let ungrouped_idxs = [];
        for (let idx = 0; idx < index_entries.length; idx++) {
          let crk = index_entries[idx].cross_region_key;
          if (crk) {
            let k = String(crk);
            if (!by_crk.has(k)) by_crk.set(k, []);
            by_crk.get(k).push(idx);
          } else {
            ungrouped_idxs.push(idx);
          }
        }

        let crk_groups = [];
        for (let [crk, grp] of by_crk.entries()) {
          if (grp.length === 1) ungrouped_idxs.push(grp[0]);
          else crk_groups.push([crk, grp]);
        }

        let by_sig = new Map();
        for (let i = 0; i < ungrouped_idxs.length; i++) {
          let idx = ungrouped_idxs[i];
          let sig = index_entries[idx].sig;
          if (sig !== null) {
            if (!by_sig.has(sig)) by_sig.set(sig, []);
            by_sig.get(sig).push(idx);
          }
        }

        let sig_candidates = [];
        for (let [sig, idxs] of by_sig.entries()) {
          if (idxs.length < 2) continue;
          let regs = new Set(idxs.map(function (i) { return index_entries[i].region; }));
          if (regs.size >= 2) sig_candidates.push([sig, idxs]);
        }

        let merged_pool = [];
        let crk_merge_log = [];
        let implicit_merge_log = [];
        let consumed = new Set();

        if (crk_groups.length > 0 || sig_candidates.length > 0) {
          let defacto_idx = await DefactoIndex.load();
          for (let ci = 0; ci < crk_groups.length; ci++) {
            let [crk, grp_idxs] = crk_groups[ci];
            let group = grp_idxs.map(function (i) {
              return helpers.readRecordAt(handles, index_entries[i].path, index_entries[i].offset, index_entries[i].length);
            });
            let merged = await helpers.mergeEntityGroup(group, z_map, defacto_idx);
            if (merged !== null) {
              helpers.appendPureMemRecords(merged_pool, merged);
              crk_merge_log.push({ key: crk, merged_from: merged.merged_from });
            }
            for (let g = 0; g < grp_idxs.length; g++) consumed.add(grp_idxs[g]);
          }

          for (let si = 0; si < sig_candidates.length; si++) {
            let [sig, idxs] = sig_candidates[si];
            let geoms_i = [];
            for (let x = 0; x < idxs.length; x++) {
              let idx = idxs[x];
              let rec = helpers.readRecordAt(handles, index_entries[idx].path, index_entries[idx].offset, index_entries[idx].length);
              let first_ev = (rec.timeline || []).find(function (e) { return e.geom !== null && e.geom !== undefined; });
              let sg = (first_ev && typeof first_ev.geom === "object") ? await repairGeom(first_ev.geom) : null;
              geoms_i.push([idx, rec, sg]);
            }

            let clusters = [];
            let used_local = new Set();
            for (let a_idx = 0; a_idx < geoms_i.length; a_idx++) {
              if (used_local.has(a_idx) || geoms_i[a_idx][2] === null) continue;
              let cluster = [a_idx];
              used_local.add(a_idx);
              let u_poly = geoms_i[a_idx][2];
              let changed = true;
              while (changed) {
                changed = false;
                for (let b_idx = 0; b_idx < geoms_i.length; b_idx++) {
                  if (used_local.has(b_idx) || geoms_i[b_idx][2] === null) continue;
                  if (geoms_i[b_idx][1].region === geoms_i[cluster[0]][1].region) continue;
                  let dist = await GeosFramework.distance(u_poly, geoms_i[b_idx][2]);
                  if (dist < 0.08) {
                    cluster.push(b_idx);
                    used_local.add(b_idx);
                    u_poly = await GeosFramework.unionGeoms([u_poly, geoms_i[b_idx][2]]) || u_poly;
                    changed = true;
                  }
                }
              }
              if (cluster.length > 1) clusters.push(cluster);
            }

            for (let cl_i = 0; cl_i < clusters.length; cl_i++) {
              let cl = clusters[cl_i];
              let group = cl.map(function (c) { return geoms_i[c][1]; });
              let merged = await helpers.mergeEntityGroup(group, z_map, defacto_idx);
              if (merged !== null) {
                helpers.appendPureMemRecords(merged_pool, merged);
                for (let c = 0; c < cl.length; c++) consumed.add(geoms_i[cl[c]][0]);
                implicit_merge_log.push({ merged_from: merged.merged_from, sig: sig.split("|") });
              }
            }
          }
        }

        //Pass 3a: Construct pool_meta
        let mixed_adm_splits = 0;
        let pool_meta = [];
        for (let idx = 0; idx < index_entries.length; idx++) {
          let meta = index_entries[idx];
          if (consumed.has(idx) || meta.bbox === null) continue;
          let act_lvls = (meta.active_adm_levels && meta.active_adm_levels.length > 0) ? meta.active_adm_levels : [meta.adm_level];
          if (act_lvls.length === 1 && act_lvls[0] === parseInt(meta.adm_level, 10)) {
            pool_meta.push({
              adm_level: meta.adm_level,
              bbox: meta.bbox,
              bboxes: (meta.bboxes && meta.bboxes.length > 0) ? meta.bboxes : [meta.bbox],
              entity_uid: meta.entity_uid,
              kind: "disk",
              length: meta.length,
              offset: meta.offset,
              path: meta.path,
              region: meta.region,
              source_regions: [meta.region],
              t_max: meta.t_max,
              t_min: meta.t_min
            });
          } else {
            let raw_rec = helpers.readRecordAt(handles, meta.path, meta.offset, meta.length);
            mixed_adm_splits += helpers.appendPureMemRecords(merged_pool, raw_rec);
          }
        }
        if (mixed_adm_splits > 0) {
          console.log(`[C_harmonise_and_join] Split mixed-adm_level shard records into ${mixed_adm_splits} pure per-level records`);
        }
        for (let m_idx = 0; m_idx < merged_pool.length; m_idx++) {
          let m = merged_pool[m_idx];
          if (m.bbox !== null) {
            pool_meta.push({
              adm_level: m.adm_level,
              bbox: m.bbox,
              bboxes: (m.bboxes && m.bboxes.length > 0) ? m.bboxes : [m.bbox],
              entity_uid: m.entity_uid,
              kind: "mem",
              m_idx: m_idx,
              region: m.region,
              source_regions: m.source_regions,
              t_max: m.t_max,
              t_min: m.t_min
            });
          }
        }

        let uid_totals = new Map();
        for (let i = 0; i < pool_meta.length; i++) {
          uid_totals.set(pool_meta[i].entity_uid, (uid_totals.get(pool_meta[i].entity_uid) || 0) + 1);
        }
        let uid_occ = new Map();
        for (let i = 0; i < pool_meta.length; i++) {
          let uid = pool_meta[i].entity_uid;
          if (uid_totals.get(uid) <= 1) {
            pool_meta[i].unique_key = uid;
          } else {
            let n_o = (uid_occ.get(uid) || 0) + 1;
            uid_occ.set(uid, n_o);
            pool_meta[i].unique_key = `${uid}#occ${n_o}`;
          }
        }

        let bboxes_arr = [];
        let t0_arr = [];
        let t1_arr = [];
        let adm_arr = [];
        let reg_arr = [];
        let z_arr = [];
        let bb_owner_pos = [];
        for (let pos_i = 0; pos_i < pool_meta.length; pos_i++) {
          let pm = pool_meta[pos_i];
          let reg_id = reg_to_id.get(pm.region);
          let z_val = z_map.get(pm.region);
          for (let bi = 0; bi < pm.bboxes.length; bi++) {
            bboxes_arr.push(pm.bboxes[bi]);
            t0_arr.push(pm.t_min);
            t1_arr.push(pm.t_max);
            adm_arr.push(pm.adm_level);
            reg_arr.push(reg_id);
            z_arr.push(z_val);
            bb_owner_pos.push(pos_i);
          }
        }

        let { candidates: raw_cands, stats: bp_stats } = topology_screen.spatiotemporalCandidatePairs(
          bboxes_arr, t0_arr, t1_arr, adm_arr, reg_arr, z_arr
        );
        let cands_by_idx = new Map();
        for (let [b_i_s, b_js] of Object.entries(raw_cands)) {
          let owner_i = bb_owner_pos[parseInt(b_i_s, 10)];
          if (!cands_by_idx.has(owner_i)) cands_by_idx.set(owner_i, new Set());
          let s_set = cands_by_idx.get(owner_i);
          for (let x = 0; x < b_js.length; x++) {
            let owner_j = bb_owner_pos[b_js[x]];
            if (owner_j !== owner_i) s_set.add(owner_j);
          }
        }
        let sorted_cands = new Map();
        let pair_tot = 0;
        for (let [owner_i, s_set] of cands_by_idx.entries()) {
          let arr = Array.from(s_set).sort(function (a, b) { return a - b; });
          sorted_cands.set(owner_i, arr);
          pair_tot += arr.length;
        }
        bp_stats.entity_pairs = pair_tot;
        bp_stats.entities_with_candidates = sorted_cands.size;
        console.log(`[C_harmonise_and_join] Broad-phase: ${JSON.stringify(bp_stats)}`);

        let chunks_items = new Map();
        let chunks_deps = new Map();
        for (let pos_i = 0; pos_i < pool_meta.length; pos_i++) {
          let pm = pool_meta[pos_i];
          let ckey = `adm${pm.adm_level}_${pm.region}`;
          if (!chunks_items.has(ckey)) chunks_items.set(ckey, []);
          if (!chunks_deps.has(ckey)) chunks_deps.set(ckey, new Set());
          chunks_items.get(ckey).push(pos_i);
          for (let s = 0; s < pm.source_regions.length; s++) chunks_deps.get(ckey).add(pm.source_regions[s]);
          let peers = sorted_cands.get(pos_i) || [];
          for (let p = 0; p < peers.length; p++) chunks_deps.get(ckey).add(pool_meta[peers[p]].region);
        }

        fs.mkdirSync(helpers.CHUNKS_DIR, { recursive: true });
        let prev_manifest = {};
        if (!force_all && fs.existsSync(helpers.CHUNK_MANIFEST_JSON)) {
          try { prev_manifest = JSON.parse(fs.readFileSync(helpers.CHUNK_MANIFEST_JSON, "utf8")); } catch (e) {}
        }
        let prev_chunks = (prev_manifest.schema_version === helpers.CHUNK_SCHEMA_VERSION && prev_manifest.global_source_hash === global_cit_hash)
          ? (prev_manifest.chunks || {}) : {};

        let dirty_chunks = [];
        let clean_chunks = [];
        let sorted_ckeys = Array.from(chunks_items.keys()).sort();
        for (let i = 0; i < sorted_ckeys.length; i++) {
          let ckey = sorted_ckeys[i];
          let cpath = path.join(helpers.CHUNKS_DIR, `${ckey}.naissance`);
          let cur_dep_hashes = {};
          let dep_regs = Array.from(chunks_deps.get(ckey)).sort();
          for (let d = 0; d < dep_regs.length; d++) cur_dep_hashes[dep_regs[d]] = shard_hashes[dep_regs[d]];
          let prev_info = prev_chunks[ckey];
          let is_clean = (
            !force_all
            && prev_info
            && fs.existsSync(cpath)
            && fs.statSync(cpath).size > 0
            && (parseInt(prev_info.entity_count, 10) > 0 || (chunks_items.get(ckey) || []).length === 0)
            && JSON.stringify(prev_info.dep_hashes) === JSON.stringify(cur_dep_hashes)
          );
          if (is_clean) clean_chunks.push(ckey);
          else dirty_chunks.push(ckey);
        }
        console.log(`[C_harmonise_and_join] Chunks total=${sorted_ckeys.length}: dirty=${dirty_chunks.length}, cached_clean=${clean_chunks.length}`);

        let map_settings = helpers.extractMapSettingsFast();
        let scr_totals = { device: "none", elapsed_sec: 0.0, may_overlap: 0, pruned_disjoint: 0, screened: 0 };
        let overlap_fixes = 0;
        let manifest_chunks = {};
        for (let i = 0; i < clean_chunks.length; i++) manifest_chunks[clean_chunks[i]] = prev_chunks[clean_chunks[i]];
        let all_rebuilt_uids = new Set();
        let cit_pairs = Array.from(cit_to_id.entries());

        let buildChunkPayload = function (arg0_ckey) {
          let ckey = arg0_ckey;
          let us_idx = ckey.indexOf("_");
          let adm_lvl = parseInt(ckey.slice(3, us_idx), 10);
          let reg = ckey.slice(us_idx + 1);
          let cpath = path.join(helpers.CHUNKS_DIR, `${ckey}.naissance`);
          let items_pos = chunks_items.get(ckey);
          let cands_by_pos = {};
          let pm_by_pos = {};
          let addPm = function (arg0_p) {
            if (pm_by_pos[arg0_p]) return;
            let pm = pool_meta[arg0_p];
            if (pm.kind === "disk") {
              pm_by_pos[arg0_p] = {
                kind: "disk", length: pm.length, offset: pm.offset, path: pm.path,
                t_max: pm.t_max, t_min: pm.t_min, unique_key: pm.unique_key
              };
            } else {
              pm_by_pos[arg0_p] = {
                kind: "mem", rec: merged_pool[pm.m_idx].rec,
                t_max: pm.t_max, t_min: pm.t_min, unique_key: pm.unique_key
              };
            }
          };
          for (let ii = 0; ii < items_pos.length; ii++) {
            let pos_i = items_pos[ii];
            addPm(pos_i);
            let peers = sorted_cands.get(pos_i);
            if (peers && peers.length > 0) {
              cands_by_pos[pos_i] = peers;
              for (let pi = 0; pi < peers.length; pi++) addPm(peers[pi]);
            }
          }
          return {
            adm_lvl: adm_lvl,
            cands_by_pos: cands_by_pos,
            cit_pairs: cit_pairs,
            ckey: ckey,
            cpath: cpath,
            items_pos: items_pos,
            map_settings: map_settings,
            pm_by_pos: pm_by_pos,
            reg: reg
          };
        };

        let mergeChunkOutcome = function (arg0_out) {
          let { overlap_fixes: o_fix, res, scr_totals: b_scr } = arg0_out;
          overlap_fixes += (o_fix || 0);
          if (b_scr.device && b_scr.device !== "none") scr_totals.device = b_scr.device;
          scr_totals.elapsed_sec = Number((scr_totals.elapsed_sec + (b_scr.elapsed_sec || 0)).toFixed(3));
          scr_totals.screened += (b_scr.screened || 0);
          scr_totals.may_overlap += (b_scr.may_overlap || 0);
          scr_totals.pruned_disjoint += (b_scr.pruned_disjoint || 0);
          for (let u_i = 0; u_i < res.uids.length; u_i++) {
            if (all_rebuilt_uids.has(res.uids[u_i])) throw new Error(`Duplicate entity_uid across chunks: ${res.uids[u_i]}`);
            all_rebuilt_uids.add(res.uids[u_i]);
          }
          let cur_dep_hashes = {};
          let dep_regs = Array.from(chunks_deps.get(res.chunk_key)).sort();
          for (let d = 0; d < dep_regs.length; d++) cur_dep_hashes[dep_regs[d]] = shard_hashes[dep_regs[d]];
          manifest_chunks[res.chunk_key] = {
            adm_level: res.adm_level,
            chunk_key: res.chunk_key,
            dep_hashes: cur_dep_hashes,
            entity_count: res.entity_count,
            keyframe_count: res.keyframe_count,
            path: res.path,
            region: res.region,
            used_source_ids: res.used_source_ids
          };
        };

        let self = this;
        if (dirty_chunks.length <= 1) {
          for (let ci = 0; ci < dirty_chunks.length; ci++) {
            let outcome = await self.processSingleDirtyChunk(buildChunkPayload(dirty_chunks[ci]), handles);
            mergeChunkOutcome(outcome);
          }
        } else {
          let max_workers = Math.min(dirty_chunks.length, Math.min(10, Math.max(2, Math.floor(os.cpus().length/2))));
          let tmp_dir = path.join(helpers.CHUNKS_DIR, `.tmp_tasks_${process.pid}`);
          let ordered_dirty = dirty_chunks.slice().sort(function (a, b) {
            return (chunks_items.get(b) || []).length - (chunks_items.get(a) || []).length;
          });
          let outcomes = new Map();
          fs.mkdirSync(tmp_dir, { recursive: true });
          try {
            let next_ci = 0;
            let runWorker = async function () {
              while (next_ci < ordered_dirty.length) {
                let ci = next_ci++;
                let ckey = ordered_dirty[ci];
                let task_fp = path.join(tmp_dir, `task_${ckey}.json`);
                let res_fp = path.join(tmp_dir, `res_${ckey}.json`);
                fs.writeFileSync(task_fp, JSON.stringify(buildChunkPayload(ckey)), "utf8");
                await new Promise(function (resolve, reject) {
                  let ch = child_process.fork(__filename, ["--chunk-worker", task_fp, res_fp], {
                    execArgv: ["--max-old-space-size=4096"],
                    stdio: "inherit"
                  });
                  ch.on("exit", function (code) {
                    if (code === 0) resolve();
                    else reject(new Error(`Chunk worker ${ckey} failed with code ${code}`));
                  });
                  ch.on("error", reject);
                });
                let out_obj = JSON.parse(fs.readFileSync(res_fp, "utf8"));
                outcomes.set(ckey, out_obj);
                try { fs.unlinkSync(task_fp); } catch (e) {}
                try { fs.unlinkSync(res_fp); } catch (e) {}
              }
            };
            let pool = [];
            for (let wi = 0; wi < max_workers; wi++) pool.push(runWorker());
            await Promise.all(pool);
          } finally {
            try { fs.rmSync(tmp_dir, { force: true, recursive: true }); } catch (e) {}
          }
          for (let ci = 0; ci < dirty_chunks.length; ci++) {
            mergeChunkOutcome(outcomes.get(dirty_chunks[ci]));
          }
        }

        console.log(`[C_harmonise_and_join] Polygon disjoint screen total: ${JSON.stringify(scr_totals)}`);

        let chunk_files = fs.readdirSync(helpers.CHUNKS_DIR);
        for (let i = 0; i < chunk_files.length; i++) {
          let fname = chunk_files[i];
          if (fname.endsWith(".naissance") && !chunks_items.has(fname.slice(0, -10))) {
            try { fs.unlinkSync(path.join(helpers.CHUNKS_DIR, fname)); } catch (e) {}
          }
        }

        let reg_used_ids = {};
        for (let i = 0; i < cfg.regions.length; i++) reg_used_ids[cfg.regions[i].key] = new Set();
        for (let cmeta of Object.values(manifest_chunks)) {
          let rk = String(cmeta.region);
          if (!reg_used_ids[rk]) reg_used_ids[rk] = new Set();
          let uids = cmeta.used_source_ids || [];
          for (let x = 0; x < uids.length; x++) reg_used_ids[rk].add(uids[x]);
        }
        for (let [rk, cits] of by_reg_cits.entries()) {
          if (!reg_used_ids[rk]) reg_used_ids[rk] = new Set();
          for (let x = 0; x < cits.length; x++) {
            let sid = cit_to_id.get(cits[x]);
            if (sid) reg_used_ids[rk].add(sid);
          }
        }

        let sorted_reg_ids = {};
        let reg_keys_sorted = Object.keys(reg_used_ids).sort();
        for (let i = 0; i < reg_keys_sorted.length; i++) {
          let rk = reg_keys_sorted[i];
          sorted_reg_ids[rk] = Array.from(reg_used_ids[rk]).sort(function (a, b) { return parseInt(a, 10) - parseInt(b, 10); });
        }

        let gs_tmp = `${helpers.GLOBAL_SOURCES_JSON}.tmp_${process.pid}`;
        fs.writeFileSync(gs_tmp, JSON.stringify({
          delimiter: ";",
          global_source_hash: global_cit_hash,
          region_source_ids: sorted_reg_ids,
          schema_version: "1.0",
          sources: id_to_cit,
          total_sources: Object.keys(id_to_cit).length
        }, null, 2), "utf8");
        fs.renameSync(gs_tmp, helpers.GLOBAL_SOURCES_JSON);

        let total_entities = 0;
        let total_keyframes = 0;
        let ordered_chunks = {};
        let m_keys = Object.keys(manifest_chunks).sort();
        for (let i = 0; i < m_keys.length; i++) {
          let k = m_keys[i];
          ordered_chunks[k] = manifest_chunks[k];
          total_entities += parseInt(manifest_chunks[k].entity_count, 10);
          total_keyframes += parseInt(manifest_chunks[k].keyframe_count, 10);
        }

        let mf_tmp = `${helpers.CHUNK_MANIFEST_JSON}.tmp_${process.pid}`;
        fs.writeFileSync(mf_tmp, JSON.stringify({
          chunks: ordered_chunks,
          global_source_hash: global_cit_hash,
          schema_version: helpers.CHUNK_SCHEMA_VERSION,
          shard_hashes: shard_hashes,
          total_entities: total_entities,
          total_keyframes: total_keyframes
        }, null, 2), "utf8");
        fs.renameSync(mf_tmp, helpers.CHUNK_MANIFEST_JSON);

        let report = {
          chunks_rebuilt: dirty_chunks.length,
          chunks_reused_clean: clean_chunks.length,
          chunks_total: m_keys.length,
          crk_merge_samples: crk_merge_log.slice(0, 30),
          elapsed_sec: Number(((Date.now() - t0)/1000.0).toFixed(2)),
          explicit_crk_merges: crk_merge_log.length,
          gpu_broadphase: bp_stats,
          gpu_polygon_screen: scr_totals,
          implicit_cross_region_merges: implicit_merge_log.length,
          implicit_merge_samples: implicit_merge_log.slice(0, 30),
          input_entities: index_entries.length,
          output_entities: total_entities,
          output_keyframes: total_keyframes,
          region_counts: region_counts,
          seam_overlap_clips: overlap_fixes
        };
        fs.writeFileSync(helpers.SEAM_REPORT_JSON, JSON.stringify(report, null, 2), "utf8");
        console.log(JSON.stringify(report, null, 2));

        //Return statement
        return report;
      } finally {
        guard.exit();
      }
    }
  };

  if (typeof global !== "undefined") global.harmonise_engine = harmonise_engine;
  if (typeof module !== "undefined" && module.exports) module.exports = harmonise_engine;
  if (require.main === module) {
    let cw_idx = process.argv.indexOf("--chunk-worker");
    if (cw_idx !== -1 && process.argv[cw_idx + 1] && process.argv[cw_idx + 2]) {
      let task_fp = process.argv[cw_idx + 1];
      let res_fp = process.argv[cw_idx + 2];
      let w_handles = new Map();
      let payload = JSON.parse(fs.readFileSync(task_fp, "utf8"));
      harmonise_engine.processSingleDirtyChunk(payload, w_handles).then(function (out_obj) {
        fs.writeFileSync(res_fp, JSON.stringify(out_obj), "utf8");
        for (let fh of w_handles.values()) {
          try { fs.closeSync(fh); } catch (e) {}
        }
        process.exit(0);
      }).catch(function (err) {
        console.error(err);
        for (let fh of w_handles.values()) {
          try { fs.closeSync(fh); } catch (e) {}
        }
        process.exit(1);
      });
    } else {
      let force_all = process.argv.includes("--force-all");
      harmonise_engine.runHarmonise(force_all).catch(function (err) {
        console.error(err);
        process.exit(1);
      });
    }
  }
}
