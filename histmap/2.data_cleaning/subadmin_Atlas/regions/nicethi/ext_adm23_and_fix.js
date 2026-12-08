//Import modules
let fs = require("node:fs");
let path = require("node:path");
let lib = require(path.resolve(__dirname, "../region_extractor_lib.js"));
let eh = require(path.join(__dirname, "ext_helpers.js"));

//Initialise constants
let GeosFramework = lib.GeosFramework;
let TABLES = eh.NICETHI_TABLES;
let sc = lib.sc;
let uf_time = lib.uf_time;

//Initialise functions
{
  let nicethi_ext_part2 = {
    /**
     * Backfills post-1960 ADM2 timelines and genuine pre-colonial traced level-2 provinces.
     * @alias nicethi_ext_part2.C_backfill_adm2_colonial_and_indep
     *
     * @returns {Promise<number>}
     */
    async C_backfill_adm2_colonial_and_indep (arg0_store, arg1_meta, arg2_adm1, arg3_defacto, arg4_adm2_by_iso, arg5_h) {
      let adm2_by_iso = arg4_adm2_by_iso;
      let defacto = arg3_defacto;
      let h = arg5_h;
      let meta = arg1_meta;
      let store = arg0_store;

      let added = 0;
      let allow_map = meta.country_allow_state_ids || {};
      let cod_extra_sids = [7428, 7433, 7712, 7713, 7714, 7715];
      let col_src = meta.sources.colonial_lineages || meta.sources.colonial_1900;
      let post1950_adm2_start = TABLES.POST1950_ADM2_START || {};
      let ts = h.ts;

      let sorted_isos = Object.keys(post1950_adm2_start).sort();
      for (let ii = 0; ii < sorted_isos.length; ii++) {
        let iso = sorted_isos[ii];
        let y0_post = post1950_adm2_start[iso];
        let feats = adm2_by_iso[iso] || [];
        if (feats.length === 0) continue;
        let min_existing = eh.existingAdmMinTstart(store, iso, 2, h);
        let t_post = ts(Math.max(1960, Math.trunc(y0_post)), 1, 1);
        if (min_existing <= t_post + 180*1440) continue;

        let sid_set = new Set((allow_map[iso] || []).map(function (s) { return Math.trunc(s); }));
        let addExtra = function (arr) { for (let k = 0; k < arr.length; k++) sid_set.add(arr[k]); };
        if (iso === "COD") addExtra(cod_extra_sids.concat([7444, 7470]));
        if (iso === "COM") addExtra([7708, 7709]);
        if (iso === "GMB" || iso === "SEN") addExtra([7611]);
        if (iso === "NAM") addExtra([7499, 7500, 7513, 7529, 7572, 7581, 7582, 7603, 7604]);
        if (iso === "NGA") addExtra([7491]);
        if (iso === "RWA") addExtra([7637]);
        if (iso === "SOM") addExtra([6816]);
        if (iso === "TCD") addExtra([7533]);
        if (iso === "ZAF") addExtra([7463, 7515, 7527, 7531]);
        let sids = Array.from(sid_set).sort(function (a, b) { return a - b; });
        if (sids.length === 0) continue;

        let src = meta.sources[`geoboundaries_${iso.toLowerCase()}`] || meta.sources.geoboundaries_adm2 || col_src;
        for (let i = 0; i < feats.length; i++) {
          let [nm, g] = feats[i];
          let endo = h.resolve_adm2_endonym(iso, nm, meta);
          let idx_s = String(i).padStart(4, "0");
          let uid = `NI_${iso}_2B_${idx_s}_${nm.replace(/[^A-Za-z0-9]+/g, "_").toUpperCase().slice(0, 18)}`;
          added += await eh.emitUnitAcrossEpochs(store, uid, g, nm, endo, 2, src, t_post, min_existing, sids, defacto, h, true);
        }
      }

      let l2_prefixes = ["NI_PLX_WA1850_", "NI_PLX_AB1860_", "NI_PL_ABYSSINIA_", "NI_PL_SOUTH_AFRICA_1890_", "NI_PL_WEST_AFRICA_1884_"];
      let uids = Object.keys(store);
      for (let ui = 0; ui < uids.length; ui++) {
        let uid = uids[ui];
        let matched = l2_prefixes.some(function (pfx) { return uid.startsWith(pfx); });
        if (!matched) continue;
        let rec = store[uid];
        let l2_uid = uid.replace("NI_PL", "NI_L2PL");
        let ivs = rec.intervals || [];
        for (let xi = 0; xi < ivs.length; xi++) {
          let iv = ivs[xi];
          let iv_s = (iv.t_start !== undefined && iv.t_start !== null) ? Math.trunc(iv.t_start) : -1e12;
          let iv_e = (iv.t_end !== undefined && iv.t_end !== null) ? Math.trunc(iv.t_end) : 1e12;
          if (iv_e >= ts(1800, 1, 1) && iv_s <= ts(1896, 1, 1)) {
            h.add_interval(store, l2_uid, {
              adm_level: 2,
              endonym: iv.endonym,
              geom: iv.geom,
              name: iv.name,
              source: iv.source,
              t_end: Math.min(iv_e, ts(1896, 1, 1)),
              t_start: Math.max(iv_s, ts(1800, 1, 1))
            }, rec.flags || {});
            added++;
          }
        }
      }

      //Return statement
      return added;
    },

    /**
     * Emits all 28 clean downloaded post-independence ADM3 datasets (`geoboundaries` + `gadm41`).
     * @alias nicethi_ext_part2.D_emit_modern_adm3
     *
     * @returns {Promise<number>}
     */
    async D_emit_modern_adm3 (arg0_store, arg1_meta, arg2_defacto, arg3_h) {
      let defacto = arg2_defacto;
      let h = arg3_h;
      let meta = arg1_meta;
      let store = arg0_store;

      let added = 0;
      let adm3_specs = TABLES.ADM3_SPECS || [];
      let allow_map = meta.country_allow_state_ids || {};
      let fixes = meta.adm2_name_fixes || {};
      let gb_dir = h.NI_GB;
      let gd_dir = path.join(path.dirname(gb_dir), "gadm41");
      let sources = meta.sources;
      let ts = h.ts;
      let t_end_max = ts(2026, 1, 1);

      for (let si = 0; si < adm3_specs.length; si++) {
        let [iso, provider, y0, src_key, endo_kind] = adm3_specs[si];
        let fpath = (provider === "gb")
          ? path.join(gb_dir, `${iso}_ADM3.geojson`)
          : path.join(gd_dir, `gadm41_${iso}_3.geojson`);
        if (!fs.existsSync(fpath)) continue;
        let sids = (allow_map[iso] || []).map(function (s) { return Math.trunc(s); });
        if (sids.length === 0) continue;

        let gj = lib.loadJson(fpath);
        let feats = gj.features || [];
        let scite = sources[src_key];
        let t0 = ts(y0, 1, 1);
        console.log(`    [adm3] ${iso} (${feats.length} feats)`);

        for (let idx_f = 0; idx_f < feats.length; idx_f++) {
          let f = feats[idx_f];
          let pr = f.properties || {};
          let eng_t = String(pr.ENGTYPE_3 || pr.TYPE_3 || "").trim();
          if (["Waterbody", "Water body", "Unknown", "Water"].includes(eng_t)) continue;
          let raw_nm = (provider === "gb") ? pr.shapeName : pr.NAME_3;
          let nm = eh.cleanSubadminName(raw_nm, fixes);
          if (!nm || eh.WATERBODY_ADM_RE.test(nm) || eh.WATERBODY_ADM_RE.test(String(raw_nm || ""))) continue;
          let g = await h.repair_geom(f.geometry);
          if (!g) continue;
          g = await GeosFramework.simplify(g, 0.0012, true);
          if (!g || (await h.approx_km2(g)) < 0.05) continue;
          let endo = eh.resolveAdm3Endonym(iso, nm, endo_kind, meta);
          let idx_s = String(idx_f).padStart(4, "0");
          let uid = `NI_${iso}_3_${idx_s}_${nm.replace(/[^A-Za-z0-9]+/g, "_").toUpperCase().slice(0, 14)}`;
          added += await eh.emitUnitAcrossEpochs(store, uid, g, nm, endo, 3, scite, t0, t_end_max, sids, defacto, h, false);
        }
      }

      //Return statement
      return added;
    },

    /**
     * Closes uncovered same-sovereign frame gaps and breaks residual pre-1920 straight frame edges strictly inward.
     * @alias nicethi_ext_part2.fix_nicethi_historical_cutoffs
     *
     * @param {Array<Object>} arg0_records
     * @param {Object} arg1_defacto_idx
     *
     * @returns {Promise<void>}
     */
    async fix_nicethi_historical_cutoffs (arg0_records, arg1_defacto_idx) {
      let check_years = [1000, 1100, 1200, 1300, 1400, 1500, 1538, 1600, 1700, 1800, 1900];
      let gap_fixed = 0;
      let gap_prefixes = ["NI_HIST_", "NI_HISTX_", "NI_PLX_", "NI_L2PLX_", "NI_C1900_AOF6792", "NI_C1900_SEN4942"];

      for (let yi = 0; yi < check_years.length; yi++) {
        let yr = check_years[yi];
        let yts = uf_time.dateToTs(yr, 7, 1);
        let act = [];
        for (let r_idx = 0; r_idx < arg0_records.length; r_idx++) {
          let rec = arg0_records[r_idx];
          let adm = Math.trunc(rec.adm_level !== undefined ? rec.adm_level : 1);
          if ((adm !== 1 && adm !== 2) || (adm === 2 && yr >= 1900)) continue;
          let cur = null;
          let ev_idx = -1;
          let gj = null;
          let tl = rec.timeline || [];
          for (let ei = 0; ei < tl.length; ei++) {
            let ev = tl[ei];
            if (Math.trunc(ev.ts) > yts) break;
            if (!ev.geom) {
              cur = null;
            } else {
              cur = ev;
              if (ev.geom !== "SAME") {
                gj = ev.geom;
                ev_idx = ei;
              }
            }
          }
          if (cur !== null && gj && typeof gj === "object") {
            let sg = await lib.repairGeom(gj);
            if (sg) act.push({ adm: adm, ev_idx: ev_idx, r_idx: r_idx, sg: sg, sid: Math.trunc(cur.state_id), uid: rec.entity_uid });
          }
        }
        if (act.length === 0) continue;

        let acts_by_adm = new Map();
        let trees_by_adm = new Map();
        for (let i = 0; i < act.length; i++) {
          let it = act[i];
          if (!acts_by_adm.has(it.adm)) acts_by_adm.set(it.adm, []);
          acts_by_adm.get(it.adm).push(it);
        }
        for (let [adm_k, items] of acts_by_adm.entries()) {
          let boxes = items.map(function (it) { return GeosFramework.bounds(it.sg) || [0, 0, 0, 0]; });
          trees_by_adm.set(adm_k, GeosFramework.buildSpatialIndex(boxes));
        }

        for (let ai = 0; ai < act.length; ai++) {
          let item = act[ai];
          if (!gap_prefixes.some(function (pfx) { return item.uid.startsWith(pfx); })) continue;
          if (yr >= 1900 && !item.uid.startsWith("NI_C1900_AOF6792") && !item.uid.startsWith("NI_C1900_SEN4942")) continue;
          let gj_cur = arg0_records[item.r_idx].timeline[item.ev_idx].geom;
          if (!gj_cur || typeof gj_cur !== "object") continue;

          let same_items = acts_by_adm.get(item.adm);
          let tree = trees_by_adm.get(item.adm);
          let uncov_pts = [];
          let outer_rings = lib.iterOuterRings(gj_cur);
          for (let ri = 0; ri < outer_rings.length; ri++) {
            let ring = outer_rings[ri];
            let runs = lib.findStraightRuns(ring, 0.52);
            if (runs.length === 0) continue;
            let sarea = lib.ringSignedArea(ring);
            for (let rj = 0; rj < runs.length; rj++) {
              let [x0, y0, x1, y1, seg_l] = runs[rj];
              let dx = (x1 - x0)/seg_l;
              let dy = (y1 - y0)/seg_l;
              let nx = (sarea >= 0.0) ? dy : -dy;
              let ny = (sarea >= 0.0) ? -dx : dx;
              let fracs = [0.25, 0.5, 0.75];
              for (let fi = 0; fi < fracs.length; fi++) {
                let frac = fracs[fi];
                let px = x0 + frac*(x1 - x0) + 0.08*nx;
                let py = y0 + frac*(y1 - y0) + 0.08*ny;
                let pt = { coordinates: [px, py], type: "Point" };
                let hit_def = false;
                let def_cands = arg1_defacto_idx.queryActiveCandidates(pt, yts, 0.0);
                for (let di = 0; di < def_cands.length; di++) {
                  let [iv, dp] = def_cands[di];
                  if (Math.trunc(iv.state_id) === item.sid && (await GeosFramework.contains(dp, pt))) {
                    hit_def = true;
                    break;
                  }
                }
                if (hit_def) {
                  let cov = false;
                  let hit_idxs = tree.search(px, py, px, py);
                  for (let hi = 0; hi < hit_idxs.length; hi++) {
                    if (await GeosFramework.contains(same_items[hit_idxs[hi]].sg, pt)) {
                      cov = true;
                      break;
                    }
                  }
                  if (!cov) uncov_pts.push(pt);
                }
              }
            }
          }
          if (uncov_pts.length === 0) continue;

          let buf_deg = (item.uid.startsWith("NI_C1900_AOF6792") || item.uid.startsWith("NI_C1900_SEN4942")) ? 2.6 : 0.95;
          let grow = await GeosFramework.buffer(item.sg, buf_deg, 12);
          if (!grow) continue;
          let gb = GeosFramework.bounds(grow);
          let def_parts = [];
          let grow_cands = arg1_defacto_idx.queryActiveCandidates(grow, yts, 0.0);
          for (let di = 0; di < grow_cands.length; di++) {
            let [iv, dp] = grow_cands[di];
            if (Math.trunc(iv.state_id) === item.sid && (await GeosFramework.intersects(dp, grow))) {
              let inter = await GeosFramework.intersection(dp, grow);
              if (inter) def_parts.push(inter);
            }
          }
          let def_u = await lib.uGeoms(def_parts);
          if (!def_u) continue;

          let other_list = [];
          if (gb) {
            let near_idxs = tree.search(gb[0], gb[1], gb[2], gb[3]);
            for (let ni = 0; ni < near_idxs.length; ni++) {
              let oit = same_items[near_idxs[ni]];
              if (oit.r_idx !== item.r_idx) other_list.push(oit.sg);
            }
          }
          let other_u = await lib.uGeoms(other_list);
          if (other_u) {
            let diff = await GeosFramework.difference(def_u, other_u);
            def_u = diff ? await lib.repairGeom(diff) : null;
          }
          let merged = def_u ? await lib.uGeoms([item.sg, def_u]) : item.sg;
          if (merged) {
            let new_gj = sc.geomToCleanGeojson(merged, 4);
            if (new_gj) {
              arg0_records[item.r_idx].timeline[item.ev_idx].geom = new_gj;
              gap_fixed++;
            }
          }
        }
      }

      let hist_prefixes = ["NI_HIST_", "NI_HISTX_", "NI_PLX_", "NI_L2PLX_"];
      let perturbed = 0;
      let strong_deaxis_uids = new Set([
        "NI_HISTX_MDB2871_00_HAMASIEN_AND_SERAE_HIG",
        "NI_PLX_ABY13_BAZIN_BAZIN_REALM"
      ]);
      let ts_1920 = uf_time.dateToTs(1920, 1, 1);

      let deAxisRing = async function (arg_coords, arg_orig, arg_strong) {
        if (arg_coords.length < 4) return [arg_coords, false];
        let runs = lib.findStraightRuns(arg_coords, 0.40);
        let target_runs = runs.filter(function (r) { return r[5] === "H" || r[5] === "V" || r[4] >= 0.85; });
        if (target_runs.length === 0) return [arg_coords, false];

        let changed = false;
        let out_c = [];
        for (let i = 0; i < arg_coords.length - 1; i++) {
          let x0 = arg_coords[i][0];
          let y0 = arg_coords[i][1];
          let x1 = arg_coords[i + 1][0];
          let y1 = arg_coords[i + 1][1];
          out_c.push([x0, y0]);
          let dx = x1 - x0;
          let dy = y1 - y0;
          let seg_l = Math.hypot(dx, dy);
          let hit_run = null;
          for (let ri = 0; ri < target_runs.length; ri++) {
            let [rx0, ry0, rx1, ry1, rl] = target_runs[ri];
            let rdx = rx1 - rx0;
            let rdy = ry1 - ry0;
            let dist0 = Math.abs((x0 - rx0)*rdy - (y0 - ry0)*rdx)/rl;
            let dist1 = Math.abs((x1 - rx0)*rdy - (y1 - ry0)*rdx)/rl;
            if (dist0 < 0.035 && dist1 < 0.035) {
              let t0_p = ((x0 - rx0)*rdx + (y0 - ry0)*rdy)/(rl*rl);
              let t1_p = ((x1 - rx0)*rdx + (y1 - ry0)*rdy)/(rl*rl);
              if (-0.05 <= Math.min(t0_p, t1_p) && Math.max(t0_p, t1_p) <= 1.05) {
                hit_run = [rx0, ry0, rx1, ry1, rl];
                break;
              }
            }
          }
          if (hit_run !== null) {
            let [rx0, ry0, rx1, ry1, rl] = hit_run;
            let nx = -(ry1 - ry0)/rl;
            let ny = (rx1 - rx0)/rl;
            let mx = 0.5*(x0 + x1);
            let my = 0.5*(y0 + y1);
            let probe_pos = { coordinates: [mx + 0.04*nx, my + 0.04*ny], type: "Point" };
            if (!(await GeosFramework.contains(arg_orig, probe_pos))) {
              nx = -nx;
              ny = -ny;
            }
            let probe_use = { coordinates: [mx + 0.04*nx, my + 0.04*ny], type: "Point" };
            if (await GeosFramework.contains(arg_orig, probe_use)) {
              let nseg = (seg_l >= 0.22) ? Math.max(2, Math.ceil(seg_l/0.22)) : 1;
              if (nseg >= 2) {
                for (let k = 1; k < nseg; k++) {
                  let tk = k/nseg;
                  let amp = arg_strong ? ((k%2 === 1) ? 0.11 : 0.035) : ((k%2 === 1) ? 0.045 : 0.014);
                  let cx = Math.round((x0 + tk*dx + amp*nx)*10000)/10000;
                  let cy = Math.round((y0 + tk*dy + amp*ny)*10000)/10000;
                  if (await GeosFramework.contains(arg_orig, { coordinates: [cx, cy], type: "Point" })) {
                    out_c.push([cx, cy]);
                    changed = true;
                  }
                }
              } else if (i > 0) {
                let amp = arg_strong ? ((i%2 === 1) ? 0.10 : 0.025) : ((i%2 === 1) ? 0.04 : 0.014);
                let cx = Math.round((x0 + amp*nx)*10000)/10000;
                let cy = Math.round((y0 + amp*ny)*10000)/10000;
                if (await GeosFramework.contains(arg_orig, { coordinates: [cx, cy], type: "Point" })) {
                  out_c[out_c.length - 1] = [cx, cy];
                  changed = true;
                }
              }
            }
          }
        }
        out_c.push([out_c[0][0], out_c[0][1]]);

        //Return statement
        return [out_c, changed];
      };

      for (let ri = 0; ri < arg0_records.length; ri++) {
        let rec = arg0_records[ri];
        let uid = String(rec.entity_uid || "");
        if (!hist_prefixes.some(function (pfx) { return uid.startsWith(pfx); })) continue;
        let adm = Math.trunc(rec.adm_level !== undefined ? rec.adm_level : 1);
        if (adm !== 1 && adm !== 2) continue;

        let is_strong = strong_deaxis_uids.has(uid);
        let tl = rec.timeline || [];
        for (let ei = 0; ei < tl.length; ei++) {
          let ev = tl[ei];
          if (Math.trunc(ev.ts || 0) >= ts_1920) continue;
          let gj = ev.geom;
          if (!gj || typeof gj !== "object") continue;
          let orig = await lib.repairGeom(gj);
          if (!orig) continue;
          let polys = (orig.type === "MultiPolygon") ? orig.coordinates : [orig.coordinates];
          let out_polys = [];
          let any_ch = false;

          for (let pi = 0; pi < polys.length; pi++) {
            let rings = polys[pi];
            let ext_res = await deAxisRing(rings[0].map(function (c) { return [c[0], c[1]]; }), orig, is_strong);
            let ext = ext_res[0];
            let ch1 = ext_res[1];
            let holes = [];
            let ch_h = false;
            for (let hi = 1; hi < rings.length; hi++) {
              let hr_res = await deAxisRing(rings[hi].map(function (c) { return [c[0], c[1]]; }), orig, is_strong);
              holes.push(hr_res[0]);
              ch_h = ch_h || hr_res[1];
            }
            if (ch1 || ch_h) any_ch = true;
            out_polys.push([ext].concat(holes));
          }
          if (any_ch) {
            let raw_mg = out_polys.length > 1
              ? { coordinates: out_polys, type: "MultiPolygon" }
              : { coordinates: out_polys[0], type: "Polygon" };
            let mg = await lib.repairGeom(raw_mg);
            if (mg) {
              let inter = await GeosFramework.intersection(mg, orig);
              mg = inter ? await lib.repairGeom(inter) : null;
            }
            if (mg) {
              let ngj = sc.geomToCleanGeojson(mg, 4);
              if (ngj) {
                ev.geom = ngj;
                perturbed++;
              }
            }
          }
        }
      }

      console.log(`[nicethi_adm123_ext] Historical cutoff fix: gap_fills=${gap_fixed}, de_axis_aligned=${perturbed}`);
    }
  };

  module.exports = nicethi_ext_part2;
}
