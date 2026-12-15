//Import modules
let fs = require("node:fs");
let path = require("node:path");
let lib = require(path.join(__dirname, "..", "region_extractor_lib.js"));
let ihl = require(path.join(__dirname, "..", "indus_historical_layers.js"));
let ip = require(path.join(__dirname, "indus_pool.js"));
let iu = require(path.join(__dirname, "indus_utils.js"));

//Initialise constants
let GeosFramework = lib.GeosFramework;
let sc = lib.sc;
let uf_time = lib.uf_time;

//Initialise functions
{
  /**
   * Emits Princely State ADM2 divisions, modern IND/PAK/BGD ADM3 units, and historical medieval/1800 layers.
   * @alias indus_adm23_princely.addPrincelyModernAdm3AndFallbacks
   *
   * @param {Object} arg0_ctx
   */
  let addPrincelyModernAdm3AndFallbacks = async function (arg0_ctx) {
    //Convert from parameters
    let ctx = arg0_ctx;

    //Declare local instance variables
    let addEntity = ctx.addEntity;
    let adm1_endo = ctx.adm1_endo;
    let bgd2_endo = ctx.bgd2_endo;
    let clipToIndus = ctx.clipToIndus;
    let defacto_idx = ctx.defacto_idx;
    let dist_pool = ctx.dist_pool;
    let geoms = ctx.geoms;
    let ind2_endo = ctx.ind2_endo;
    let indus_core_poly = ctx.indus_core_poly;
    let meta = ctx.meta;
    let pak_dist_endo = ctx.pak_dist_endo;
    let pak_div_endo = ctx.pak_div_endo;
    let raw_dir = ctx.raw_dir;
    let src_tbl = ctx.src_tbl;
    let tbls = ip.getIndusTables();
    let ts_1889 = uf_time.dateToTs(1889, 1, 1);

    // 10g. Princely States Internal Divisions/Districts (1858..1947)
    let dm_feats = await lib.loadShapefileFeatures(path.join(raw_dir, "dm_2001_Dist.shp"));
    let princely_sub_cands = [];
    let dm_ut_skip = new Set(["chandigarh", "dadraandnagarhaveli", "daman", "diu", "yanam", "mahe", "karaikal", "pondicherry", "lakshadweep"]);

    for (let i = 0; i < dm_feats.length; i++) {
      let [d, g_raw] = dm_feats[i];
      let st_dm = iu.cleanIndiaStateName(d.ST_NM);
      let dt_dm = iu.cleanIndiaDistrictName(d.DISTRICT);
      if (dt_dm === "Data Not Available" || st_dm.includes("Delhi") || dm_ut_skip.has(iu.normKey(dt_dm))) continue;
      let g = await ip.simplifyRepair(g_raw, 0.0008);
      if (g) princely_sub_cands.push(["IND", st_dm, dt_dm, g]);
    }
    for (let i = 0; i < geoms.pak_adm2.length; i++) {
      let nm_p = iu.cleanPakistanName(geoms.pak_adm2[i].name);
      if (iu.normKey(nm_p) === "islamabadcapitalterritory") continue;
      princely_sub_cands.push(["PAK", "Pakistan", nm_p, geoms.pak_adm2[i].geometry]);
    }
    for (let i = 0; i < geoms.bgd_adm2.length; i++) {
      princely_sub_cands.push(["BGD", "Bangladesh", geoms.bgd_adm2[i].name, geoms.bgd_adm2[i].geometry]);
    }

    let pr_pol_geoms = {};
    let pr_pol_names = {};
    let pr_pol_spans = {};
    for (let i = 0; i < defacto_idx.intervals.length; i++) {
      let iv = defacto_idx.intervals[i];
      let sid = parseInt(iv.state_id, 10);
      if (iv.control_type === "Princely State" || sid === 6517) {
        if (!pr_pol_spans[sid]) {
          pr_pol_spans[sid] = [parseInt(iv.t_start, 10), parseInt(iv.t_end, 10)];
        } else {
          pr_pol_spans[sid][0] = Math.min(pr_pol_spans[sid][0], parseInt(iv.t_start, 10));
          pr_pol_spans[sid][1] = Math.max(pr_pol_spans[sid][1], parseInt(iv.t_end, 10));
        }
        if (iv.t_start <= ts_1889 && ts_1889 < iv.t_end) {
          let g = defacto_idx.getGeom(iv.geom_idx);
          if (!g) continue;
          let b = GeosFramework.bounds(g);
          if (b && b[2] >= 60 && b[0] <= 98 && b[3] >= 5 && b[1] <= 37) {
            if (sid === 5906) {
              g = await lib.filterParts(g, function (lat) {
                return lat >= 27.0;
              });
              if (!g) continue;
            }
            if (!pr_pol_geoms[sid]) pr_pol_geoms[sid] = [];
            pr_pol_geoms[sid].push(g);
            pr_pol_names[sid] = iv.name;
          }
        }
      }
    }

    let pr_pol_unions = {};
    for (let [sid_s, gs_c] of Object.entries(pr_pol_geoms)) {
      let u = await lib.uGeoms(gs_c);
      if (u) pr_pol_unions[parseInt(sid_s, 10)] = u;
    }

    let raj_pr_by_sid = {};
    for (let i = 0; i < ctx.raj_shp_records.length; i++) {
      let [nm, tp, po, rg] = ctx.raj_shp_records[i];
      if ((tp !== "prince" && nm !== "Bhavnagar") || nm === "Baganapalle" || nm === "Sandur") continue;
      let m_r = await defacto_idx.matchPolity(rg, ts_1889);
      if (m_r && parseInt(m_r.state_id, 10) === 6477) continue;
      let best_sid = null;
      let best_r = 0.0;
      let rg_area = Math.max(1e-9, await GeosFramework.area(rg));
      for (let [sid_s, pg_c] of Object.entries(pr_pol_unions)) {
        if (!(await GeosFramework.intersects(rg, pg_c))) continue;
        let inter = await GeosFramework.intersection(rg, pg_c);
        let ia = inter ? (await GeosFramework.area(inter))/rg_area : 0.0;
        if (ia >= 0.45 && ia > best_r) {
          best_r = ia;
          best_sid = parseInt(sid_s, 10);
        }
      }
      if (best_sid !== null) {
        if (!raj_pr_by_sid[best_sid]) raj_pr_by_sid[best_sid] = [];
        raj_pr_by_sid[best_sid].push(rg);
      }
    }

    let eff_pr_geoms = {};
    let eff_pr_meta = {};
    let ts_1796 = uf_time.dateToTs(1796, 1, 1);
    let ts_1858 = uf_time.dateToTs(1858, 8, 2);
    let ts_1947 = uf_time.dateToTs(1947, 8, 15);
    let early_pr_sids = new Set([5619, 5625, 5585]);

    for (let sid_s of Object.keys(pr_pol_unions).sort(function (a, b) { return parseInt(a, 10) - parseInt(b, 10); })) {
      let sid = parseInt(sid_s, 10);
      let pg = pr_pol_unions[sid];
      let rp = await GeosFramework.representativePoint(pg);
      if (!rp || (rp[0] > 95.5 && sid !== 6142)) continue;
      let [s_raw, e_raw] = pr_pol_spans[sid];
      let t0_p = early_pr_sids.has(sid) ? Math.max(s_raw, ts_1796) : Math.max(s_raw, ts_1858);
      let t1_p = Math.min(e_raw, ts_1947);
      if (t1_p <= t0_p) continue;
      let eff_pg = pg;
      if (raj_pr_by_sid[sid]) {
        let rg_u = await lib.uGeoms(raj_pr_by_sid[sid]);
        let inter = rg_u ? await lib.clipGeom(pg, rg_u) : null;
        if (inter && (await GeosFramework.area(inter)) >= 0.15*(await GeosFramework.area(pg))) {
          eff_pg = inter;
        }
      }
      eff_pr_geoms[sid] = eff_pg;
      eff_pr_meta[sid] = [pg, t0_p, t1_p, pr_pol_names[sid]];
    }

    let hyd_hist = {
      Bid: "Bir (Bhir)",
      Hyderabad: "Atraf-i-Balda (Hyderabad)",
      Karimnagar: "Elgandal (Karimnagar)",
      Nizamabad: "Indur (Nizamabad)"
    };
    let mys_hist = {
      Chikmagalur: "Kadur (Chikmagalur)",
      Chitradurga: "Chitaldrug"
    };
    let state_adm3_script = tbls.STATE_ADM3_SCRIPT || {};

    let tree_pr2 = GeosFramework.buildSpatialIndex(princely_sub_cands.map(function (x) { return GeosFramework.bounds(x[3]); }));
    let adm2_by_sid = {};
    let adm2_unions = {};
    for (let [sid_s, eff_pg] of Object.entries(eff_pr_geoms)) {
      let sid = parseInt(sid_s, 10);
      let [pg] = eff_pr_meta[sid];
      let pg_area = await GeosFramework.area(pg);
      let eff_bb = GeosFramework.bounds(eff_pg);
      if (!eff_bb) continue;
      let q2 = [];
      let cand_idxs = tree_pr2.search(eff_bb[0], eff_bb[1], eff_bb[2], eff_bb[3]);
      for (let i = 0; i < cand_idxs.length; i++) {
        let [kind, st_src, dt_nm, dg] = princely_sub_cands[cand_idxs[i]];
        if (!(await GeosFramework.intersects(dg, eff_pg))) continue;
        let sg = await lib.clipGeom(dg, eff_pg);
        if (!sg) continue;
        let sg_area = await GeosFramework.area(sg);
        if (sg_area < 0.04) continue;
        let dg_area = Math.max(1e-9, await GeosFramework.area(dg));
        if (sg_area/dg_area < 0.48) continue;
        if (sg_area >= 0.75*pg_area) {
          let dup = await defacto_idx.checkSovereignDuplicate(sg, ts_1889, 0.85);
          if (dup[0]) continue;
        }
        sg = await ip.simplifyRepair(sg, 0.0008);
        q2.push([kind, st_src, dt_nm, sg]);
      }
      if (q2.length >= 2) {
        adm2_by_sid[sid] = q2;
        adm2_unions[sid] = await lib.uGeoms(q2.map(function (x) { return x[3]; }));
      }
    }

    let gmb_dir = path.join(lib.SVEA_ROOT, "histmap", "1.data_raw", "population_regional", "_shared", "gis_cache", "global_municipal_boundaries");
    let adm3_raw = [];
    let gmb_files = [["gb_IND_ADM3.geojson", "IND"], ["gb_PAK_ADM3.geojson", "PAK"], ["gb_BGD_ADM3.geojson", "BGD"]];
    for (let i = 0; i < gmb_files.length; i++) {
      let [fn, ctry] = gmb_files[i];
      let fp3 = path.join(gmb_dir, fn);
      if (fs.existsSync(fp3)) {
        let feats3 = JSON.parse(fs.readFileSync(fp3, "utf8")).features || [];
        for (let x = 0; x < feats3.length; x++) {
          let ft = feats3[x];
          if (!ft.geometry) continue;
          let g3r = await lib.repairGeom(ft.geometry);
          if (g3r) adm3_raw.push([ctry, iu.cleanAdm3Name((ft.properties || {}).shapeName || ""), g3r]);
        }
      }
    }

    let tree_pr3 = (adm3_raw.length > 0) ? GeosFramework.buildSpatialIndex(adm3_raw.map(function (x) { return GeosFramework.bounds(x[2]); })) : null;
    let adm3_best_owner = {};
    if (tree_pr3) {
      for (let [sid_s, eff_pg] of Object.entries(eff_pr_geoms)) {
        let sid = parseInt(sid_s, 10);
        let [pg] = eff_pr_meta[sid];
        let pg_area = await GeosFramework.area(pg);
        let has_adm2 = Boolean(adm2_by_sid[sid]);
        let u2 = adm2_unions[sid] || null;
        let min_a = has_adm2 ? 0.015 : 0.008;
        let min_r = has_adm2 ? 0.45 : 0.40;
        let eff_bb = GeosFramework.bounds(eff_pg);
        if (!eff_bb) continue;
        let cand_idxs = tree_pr3.search(eff_bb[0], eff_bb[1], eff_bb[2], eff_bb[3]);
        for (let i = 0; i < cand_idxs.length; i++) {
          let idx3 = cand_idxs[i];
          let [ctry, dt_nm, g3_raw] = adm3_raw[idx3];
          if (!dt_nm || dt_nm.toLowerCase().includes("new jammu")) continue;
          let g3 = await ip.simplifyRepair(g3_raw, 0.001);
          if (!g3 || !(await GeosFramework.intersects(g3, eff_pg))) continue;
          let sg = await lib.clipGeom(g3, eff_pg);
          if (!sg) continue;
          let sg_area = await GeosFramework.area(sg);
          if (sg_area < min_a) continue;
          let g3_area = Math.max(1e-9, await GeosFramework.area(g3));
          if (sg_area/g3_area < min_r) continue;
          if (u2) {
            let inter_u2 = await GeosFramework.intersection(sg, u2);
            let ia_u2 = inter_u2 ? await GeosFramework.area(inter_u2) : 0.0;
            if (ia_u2/Math.max(1e-9, sg_area) > 0.15) continue;
          }
          if (sg_area >= 0.75*pg_area) {
            let dup = await defacto_idx.checkSovereignDuplicate(sg, ts_1889, 0.85);
            if (dup[0]) continue;
          }
          let prev = adm3_best_owner[idx3];
          if (!prev || sg_area > prev[1]) adm3_best_owner[idx3] = [sid, sg_area, ctry, dt_nm, sg];
        }
      }
    }

    let adm3_by_sid = {};
    for (let val of Object.values(adm3_best_owner)) {
      let [sid, , ctry, dt_nm, sg] = val;
      if (!adm3_by_sid[sid]) adm3_by_sid[sid] = [];
      adm3_by_sid[sid].push([ctry, dt_nm, sg]);
    }

    let adm3_endo_tbl = meta.adm3_endonyms || {};
    for (let sid_s of Object.keys(eff_pr_geoms).sort(function (a, b) { return parseInt(a, 10) - parseInt(b, 10); })) {
      let sid = parseInt(sid_s, 10);
      let [, t0_p, t1_p, st_full] = eff_pr_meta[sid];
      let st_short = st_full.replace(/\s*\(.*?\)/g, "").replace("Kingdom of ", "").replace("Khanate of ", "").replace("Yusufzai State of ", "").replace(" State", "").trim();
      let q2 = adm2_by_sid[sid] || [];
      let q3 = adm3_by_sid[sid] || [];
      if (q2.length < 2 && q3.length < 2) continue;

      let seen_dk_in_pr = new Set();
      for (let i = 0; i < q2.length; i++) {
        let [kind, st_src, dt_nm, sg] = q2[i];
        let disp_d = dt_nm;
        if (sid === 5619 && hyd_hist[dt_nm]) disp_d = hyd_hist[dt_nm];
        else if (sid === 5625 && mys_hist[dt_nm]) disp_d = mys_hist[dt_nm];
        else if (sid === 6326 && dt_nm === "Azad Kashmir") disp_d = "Western Jammu and Muzaffarabad";
        let dk_u = iu.normKey(disp_d);
        if (seen_dk_in_pr.has(dk_u)) continue;
        seen_dk_in_pr.add(dk_u);

        let endo = "";
        if (kind === "IND") {
          let st_for_endo = (sid === 6326 && dt_nm !== "Leh" && dt_nm !== "Kargil") ? "Jammu and Kashmir" : ((sid === 6326) ? "Ladakh" : st_src);
          endo = iu.getIndiaAdm2Endonym(dt_nm, st_for_endo, ind2_endo);
        } else if (kind === "PAK") {
          let is_wjm = (disp_d === "Western Jammu and Muzaffarabad");
          endo = iu.getPakistanAdm2Endonym(is_wjm ? "Western Jammu and Muzaffarabad" : dt_nm, pak_div_endo, is_wjm ? ind2_endo.Urdu : pak_dist_endo, false);
        } else {
          endo = bgd2_endo[dt_nm];
        }
        let src_tail = (kind === "IND") ? src_tbl.datameet_india : ((kind === "PAK") ? src_tbl.geoboundaries_pak : src_tbl.geoboundaries_bgd);
        addEntity(`INDUS::adm2::pr_${sid}_${dk_u}`, 2, [{
          adm_level: 2, endonym: endo, geom: sg, name: `${disp_d} (${st_short})`,
          source: `${src_tbl.british_india_hgis}; ${src_tail}`, state_id_override: sid,
          t_end: t1_p, t_start: t0_p
        }]);
      }

      let adm3_scripts = Object.keys(adm3_endo_tbl);
      for (let i = 0; i < q3.length; i++) {
        let [ctry, dt_nm, sg] = q3[i];
        let dk_u = iu.normKey(dt_nm);
        if (!dk_u || seen_dk_in_pr.has(dk_u)) continue;
        seen_dk_in_pr.add(dk_u);

        let endo_3p = null;
        if (ctry === "PAK" && adm3_endo_tbl.urdu && adm3_endo_tbl.urdu[dt_nm]) {
          endo_3p = adm3_endo_tbl.urdu[dt_nm];
        } else if (ctry === "BGD" && adm3_endo_tbl.bengali && adm3_endo_tbl.bengali[dt_nm]) {
          endo_3p = adm3_endo_tbl.bengali[dt_nm];
        } else {
          for (let si = 0; si < adm3_scripts.length; si++) {
            let scr_k = adm3_scripts[si];
            if (adm3_endo_tbl[scr_k] && adm3_endo_tbl[scr_k][dt_nm]) {
              endo_3p = adm3_endo_tbl[scr_k][dt_nm];
              break;
            }
          }
        }
        if (!endo_3p) endo_3p = dt_nm;
        let src_tail_3 = (ctry === "IND") ? src_tbl.geoboundaries_ind_adm3 : ((ctry === "PAK") ? src_tbl.geoboundaries_pak_adm3 : src_tbl.geoboundaries_bgd);
        addEntity(`INDUS::adm2::pr_${sid}_t_${dk_u}`, 2, [{
          adm_level: 2, endonym: endo_3p, geom: sg, name: `${dt_nm} (${st_short})`,
          source: `${src_tbl.british_india_hgis}; ${src_tail_3}`, state_id_override: sid,
          t_end: t1_p, t_start: t0_p
        }]);
      }
    }

    // 10h. Modern South Asia ADM3
    if (adm3_raw.length > 0) {
      let cen_dir = path.join(lib.SVEA_ROOT, "histmap", "1.data_raw", "population_regional", "INDUS", "_shared", "censuses", "cache");
      let gn_nat = { BGD: {}, IND: {}, PAK: {} };
      for (let [ctry_k, cc_z] of [["IND", "IN"], ["PAK", "PK"], ["BGD", "BD"]]) {
        let zp = path.join(cen_dir, `geonames_${cc_z}.zip`);
        if (fs.existsSync(zp)) {
          let zf = lib.openZip(zp);
          let ent = zf.getEntries().find(function (e) {
            return !e.isDirectory && e.entryName.endsWith(".txt") && !e.entryName.toLowerCase().includes("readme");
          });
          if (ent) {
            let lines = ent.getData().toString("utf8").split(/\r?\n/);
            for (let i = 0; i < lines.length; i++) {
              let parts = lines[i].split("\t");
              if (parts.length > 7 && (parts[6] === "A" || parts[6] === "P") && parts[3]) {
                let alts = parts[3].split(",").map(function (a) { return a.trim(); }).filter(function (a) {
                  for (let ci = 0; ci < a.length; ci++) {
                    if (a.charCodeAt(ci) > 0x0590) return true;
                  }
                  return false;
                });
                if (alts.length > 0) {
                  let k_gn = iu.normKey(parts[1]);
                  if (gn_nat[ctry_k][k_gn] === undefined) gn_nat[ctry_k][k_gn] = alts[0];
                }
              }
            }
          }
        }
      }

      let ind_p_cands = geoms.ind2011.map(function (u) {
        return [iu.cleanIndiaDistrictName(u.district), iu.cleanIndiaStateName(u.state), Boolean(u.is_island), u.geometry];
      });
      let pak_p_cands = geoms.pak_adm2.map(function (u) {
        return [iu.cleanPakistanName(u.name), "Pakistan", false, u.geometry];
      });
      let bgd_p_cands = geoms.bgd_adm2.map(function (u) {
        return [u.name, "Bangladesh", false, u.geometry];
      });
      let parent_trees = {
        BGD: [bgd_p_cands, GeosFramework.buildSpatialIndex(bgd_p_cands.map(function (x) { return GeosFramework.bounds(x[3]); }))],
        IND: [ind_p_cands, GeosFramework.buildSpatialIndex(ind_p_cands.map(function (x) { return GeosFramework.bounds(x[3]); }))],
        PAK: [pak_p_cands, GeosFramework.buildSpatialIndex(pak_p_cands.map(function (x) { return GeosFramework.bounds(x[3]); }))]
      };

      let skip_adm3_names = new Set(["data not available", "unknown", "area not available", "disputed territory"]);
      let lak_names = new Set(["andrott", "amini", "agatti", "kalpeni", "kadmat", "kiltan", "bitra", "chetlat", "kavaratti", "minicoy"]);
      let adm3_enriched = [];
      let name_freq = { BGD: {}, IND: {}, PAK: {} };
      let pair_freq = { BGD: {}, IND: {}, PAK: {} };

      for (let i = 0; i < adm3_raw.length; i++) {
        let [ctry_3, nm_3, g3_raw] = adm3_raw[i];
        let low_3 = nm_3.toLowerCase();
        let nk_3 = iu.normKey(nm_3);
        if (!nm_3 || skip_adm3_names.has(low_3) || low_3.includes("new jammu") || nk_3 === "newjammuandkashmir" || nk_3 === "newjammukashmir") {
          continue;
        }
        let g3_s = await ip.simplifyRepair(g3_raw, 0.0012);
        if (!g3_s || (await GeosFramework.area(g3_s)) < 0.00001) continue;
        let [cands_3, tree_3] = parent_trees[ctry_3];
        let pt_3 = await GeosFramework.representativePoint(g3_s);
        let best_p = null;
        if (pt_3) {
          let [px, py] = pt_3;
          let pt_geom = { coordinates: pt_3, type: "Point" };
          let hit_pts = tree_3.search(px, py, px, py);
          for (let j = 0; j < hit_pts.length; j++) {
            let [dn, sn, isl_d, dg] = cands_3[hit_pts[j]];
            if (await GeosFramework.contains(dg, pt_geom)) {
              best_p = [dn, sn, isl_d];
              break;
            }
          }
        }
        if (!best_p) {
          let bb3 = GeosFramework.bounds(g3_s);
          let best_a3 = -1.0;
          if (bb3) {
            let hits3 = tree_3.search(bb3[0], bb3[1], bb3[2], bb3[3]);
            for (let j = 0; j < hits3.length; j++) {
              let [dn, sn, isl_d, dg] = cands_3[hits3[j]];
              if (await GeosFramework.intersects(dg, g3_s)) {
                let inter = await GeosFramework.intersection(dg, g3_s);
                let ia = inter ? await GeosFramework.area(inter) : 0.0;
                if (ia > best_a3) {
                  best_a3 = ia;
                  best_p = [dn, sn, isl_d];
                }
              }
            }
          }
        }
        if (!best_p && ctry_3 === "IND" && lak_names.has(nk_3)) best_p = ["Lakshadweep", "Lakshadweep", true];
        let [dn_3, sn_3, isl_3] = best_p || [ctry_3, ctry_3, false];
        name_freq[ctry_3][nk_3] = (name_freq[ctry_3][nk_3] || 0) + 1;
        let pk_key = `${nk_3}|${iu.normKey(dn_3)}`;
        pair_freq[ctry_3][pk_key] = (pair_freq[ctry_3][pk_key] || 0) + 1;
        adm3_enriched.push([ctry_3, nm_3, nk_3, dn_3, sn_3, isl_3, g3_s]);
      }

      let seen_uid3 = {};
      let bgd_isl_names = new Set(["sandwip", "hatiya", "hatia", "manpura", "monpura", "kutubdia", "maheshkhali", "moheshkhali", "bholasadar", "charfasson", "burhanuddin", "tazumuddin", "lalmohan", "daulatkhan", "patharghata"]);
      let ts_2026 = uf_time.dateToTs(2026, 1, 2);

      for (let i = 0; i < adm3_enriched.length; i++) {
        let [ctry_3, nm_3, nk_3, dn_3, sn_3, isl_3, g3_s] = adm3_enriched[i];
        let pk_key = `${nk_3}|${iu.normKey(dn_3)}`;
        let disp_3 = nm_3;
        if ((pair_freq[ctry_3][pk_key] || 0) > 1) disp_3 = `${nm_3} (${dn_3}, ${sn_3})`;
        else if ((name_freq[ctry_3][nk_3] || 0) > 1) disp_3 = `${nm_3} (${dn_3})`;

        let base_uid = `INDUS::adm3::${ctry_3.toLowerCase()}_${iu.normKey(dn_3)}_${nk_3}`;
        seen_uid3[base_uid] = (seen_uid3[base_uid] || 0) + 1;
        let uid_3 = (seen_uid3[base_uid] === 1) ? base_uid : `${base_uid}_${seen_uid3[base_uid]}`;

        let endo_3 = nm_3;
        let t0_3 = 0;
        let sid_3 = 0;
        let src_3 = "";
        if (ctry_3 === "IND") {
          let scr_3 = state_adm3_script[sn_3] || "devanagari";
          endo_3 = (adm3_endo_tbl[scr_3] && adm3_endo_tbl[scr_3][nm_3]) || gn_nat.IND[nk_3] || nm_3;
          t0_3 = uf_time.dateToTs(2001, 3, 1);
          sid_3 = 7365;
          src_3 = src_tbl.geoboundaries_ind_adm3;
        } else if (ctry_3 === "PAK") {
          endo_3 = (adm3_endo_tbl.urdu && adm3_endo_tbl.urdu[nm_3]) || gn_nat.PAK[nk_3] || nm_3;
          t0_3 = uf_time.dateToTs(1998, 3, 1);
          sid_3 = 7399;
          src_3 = src_tbl.geoboundaries_pak_adm3;
        } else {
          endo_3 = (adm3_endo_tbl.bengali && adm3_endo_tbl.bengali[nm_3]) || gn_nat.BGD[nk_3] || nm_3;
          t0_3 = uf_time.dateToTs(1984, 2, 1);
          sid_3 = 7522;
          src_3 = src_tbl.geoboundaries_bgd;
          if (bgd_isl_names.has(nk_3)) isl_3 = true;
        }
        if (isl_3 || ["andamanandnicobarislands", "lakshadweep"].includes(iu.normKey(sn_3))) isl_3 = true;

        let iv_3 = {
          adm_level: 3, endonym: endo_3, geom: g3_s, is_island: isl_3,
          name: disp_3, source: src_3, t_end: ts_2026, t_start: t0_3
        };
        if (!(ctry_3 === "IND" && ["jammuandkashmir", "ladakh"].includes(iu.normKey(sn_3)))) {
          iv_3.state_id_override = sid_3;
        }
        addEntity(uid_3, 3, [iv_3], isl_3, isl_3);
      }
    }

    // 11. Medieval (1000-1700), Pre-1738 Defacto z=1 Fallback, & 1800 Layers
    let p_chola = ctx.p_chola || {};
    let p_chola_vals = [];
    for (let [k, v] of Object.entries(p_chola)) {
      if (!k.toLowerCase().includes("ratta padi")) p_chola_vals.push(v);
    }
    let p_chola_u = (p_chola_vals.length > 0) ? await lib.uGeoms(p_chola_vals) : null;
    await ihl.addMedievalLayers(addEntity, defacto_idx, dist_pool, meta, indus_core_poly, p_chola_u);

    let foreign_re = new RegExp(
      "\\b(persia|afghanistan|seljuq|seljuk|sasanian|sassanian|abbasid|umayyad|seleucid|macedon|macedonian|" +
      "timurid|mongol|qing|han|tang|song|wei|ming|liao|jin|nanzhao|ganden phodrang|tibet|china|" +
      "burma|ava|konbaung|toungoo|pyu|thaton|dvaravati|lanna|siam|thailand|pamir|khotan|karakhanid|" +
      "khiva|bukhara|kokand|turkic|kyrgyz|russia|soviet|mrauk[\\s-]?u|arakan|karenni|shan|khorasan|" +
      "srivijaya|malacca|khmer|ilkhanate|moghulistan|afsharid|qajar|hotak|yuan dynasty|great yuan|" +
      "dali kingdom|phagmodrupa|tsangpa|ngari khorsum|mangyul gungthang|guge|khoshut|yarkent|safavid|iran|oman|dzungar|chagatai|" +
      "khwarazmian|ghurid|qara khitai|sistan|saffarid|karakhanid|khasa|myinsaing|rinpungpa)\\b",
      "i"
    );
    let chola_s_cov = null;
    if (Object.keys(p_chola).length > 0) {
      let c_parts = [];
      for (let [k, v] of Object.entries(p_chola)) {
        if (!k.toLowerCase().includes("mummudichola")) c_parts.push(v);
      }
      let sl_ch_g = await ihl.dissolve(dist_pool, ["Jaffna", "Kilinochchi", "Mannar", "Vavuniya", "Mullaitivu", "Anuradhapura", "Polonnaruwa", "Trincomalee", "Batticaloa", "Puttalam", "Kurunegala", "Matale"]);
      if (sl_ch_g) c_parts.push(sl_ch_g);
      chola_s_cov = (c_parts.length > 0) ? await lib.uGeoms(c_parts) : null;
    }
    let p_1525 = ctx.p_1525 || {};
    let p_1525_clips = [];
    for (let g of Object.values(p_1525)) p_1525_clips.push(await clipToIndus(g));
    let p_1525_u = (p_1525_clips.length > 0) ? await lib.uGeoms(p_1525_clips.filter(Boolean)) : null;

    let p_1605_parts = [];
    if (ctx.u_082a_core) p_1605_parts.push(ctx.u_082a_core);
    if (ctx.geoms_1605_south) p_1605_parts = p_1605_parts.concat(ctx.geoms_1605_south);
    if (ctx.g_gond) p_1605_parts.push(ctx.g_gond);
    let p_1605_u = (p_1605_parts.length > 0) ? await lib.uGeoms(p_1605_parts) : null;

    let p_1700_parts = [];
    if (ctx.u_082a_core) p_1700_parts.push(ctx.u_082a_core);
    if (ctx.p_083c) p_1700_parts = p_1700_parts.concat(Object.values(ctx.p_083c));
    let p_1700_u = (p_1700_parts.length > 0) ? await lib.uGeoms(p_1700_parts) : null;

    let fallback_epochs = [
      [985, 1189, 1000, new Set([2370, 1951, 1926, 2367, 2275, 2392, 1919, 2269, 2948, 2193, 1681, 2667, 1345, 2598]), chola_s_cov],
      [1189, 1320, 1250, new Set([2938, 3127, 3576, 2533, 3098, 3004, 1417, 1900, 2269, 2948, 2598, 3329, 3256, 3318]), null],
      [1320, 1490, 1400, new Set([3127, 3576, 3738, 3700, 3318, 3768, 3891, 3974, 3958, 4031, 4127, 3917, 3329, 3727, 3256, 3977]), null],
      [1490, 1560, 1500, new Set([3318, 3977]), p_1525_u],
      [1560, 1686, 1595, new Set([4385, 4184, 4358, 4359, 3700, 3318, 4567, 3977, 4355, 4835, 4128, 4112, 2970, 2917]), p_1605_u],
      [1686, 1738, 1700, new Set([4385, 3318, 4835, 4128, 4112, 2970, 2917]), p_1700_u]
    ];

    let fb_by_key = {};
    let isl_words = ["ceylon", "lanka", "rajarata", "ruhuna", "kandy", "kotte", "jaffna", "maldiv"];
    for (let i = 0; i < fallback_epochs.length; i++) {
      let [y_a, y_b, y_ref, skip_sids, ex_plate_u] = fallback_epochs[i];
      let ts_a = uf_time.dateToTs(y_a, 1, 1);
      let ts_b = uf_time.dateToTs(y_b, 1, 1);
      let ts_r = uf_time.dateToTs(y_ref, 7, 1);
      let seen_fb_sid = new Set();
      for (let x = 0; x < defacto_idx.intervals.length; x++) {
        let iv_d = defacto_idx.intervals[x];
        let sid_d = parseInt(iv_d.state_id, 10);
        if (seen_fb_sid.has(sid_d) || skip_sids.has(sid_d)) continue;
        if (!(iv_d.t_start <= ts_r && ts_r < iv_d.t_end)) continue;
        let nm_d = String(iv_d.name || "").trim();
        if (!nm_d || foreign_re.test(nm_d) || sc.BAD_NAME_RE.test(nm_d)) continue;
        let gd_raw = defacto_idx.getGeom(iv_d.geom_idx);
        if (!gd_raw || (indus_core_poly && !(await GeosFramework.intersects(gd_raw, indus_core_poly)))) continue;
        seen_fb_sid.add(sid_d);
        let gd_c = await clipToIndus(gd_raw);
        if (!gd_c || (await GeosFramework.area(gd_c)) < 0.08) continue;
        let gd_c_area = await GeosFramework.area(gd_c);
        let gd_snap = await ihl.snapPolygonToDistricts(gd_c, dist_pool, 0.38, indus_core_poly, ex_plate_u);
        if (gd_snap && (await GeosFramework.area(gd_snap)) >= 0.25*gd_c_area) {
          gd_c = gd_snap;
        } else if (ex_plate_u && (await GeosFramework.intersects(gd_c, ex_plate_u))) {
          let gd_sub = await ip.safeDiff(gd_c, ex_plate_u);
          if (!gd_sub || (await GeosFramework.area(gd_sub)) < 0.08) continue;
          gd_c = gd_sub;
        }
        gd_c = await ip.simplifyRepair(gd_c, 0.0012);
        if (!gd_c || (await GeosFramework.area(gd_c)) < 0.08) continue;
        let t0_f = Math.max(ts_a, parseInt(iv_d.t_start, 10));
        let t1_f = Math.min(ts_b, parseInt(iv_d.t_end, 10));
        if (t1_f <= t0_f) continue;
        let fb_key = `${sid_d}|${iu.normKey(nm_d)}`;
        if (!fb_by_key[fb_key]) fb_by_key[fb_key] = [];
        let nm_low = nm_d.toLowerCase();
        fb_by_key[fb_key].push({
          adm_level: 1,
          endonym: adm1_endo[nm_d] || nm_d,
          geom: gd_c,
          is_island: isl_words.some(function (w) { return nm_low.includes(w); }),
          name: nm_d,
          source: "atlas_defacto_hgis",
          state_id_override: sid_d,
          t_end: t1_f,
          t_start: t0_f
        });
      }
    }
    for (let [fb_key, ivs_f] of Object.entries(fb_by_key)) {
      let [sid_f, nk_f] = fb_key.split("|");
      addEntity(`INDUS::adm1::dfc_${sid_f}_${nk_f}`, 1, ivs_f, ivs_f.some(function (x) { return Boolean(x.is_island); }));
    }

    await ihl.add1800Layers(addEntity, defacto_idx, dist_pool, ctx.p_mar || {}, meta, ctx.brit_mask, indus_core_poly);
  };

  let indus_adm23_princely = {
    addPrincelyModernAdm3AndFallbacks: addPrincelyModernAdm3AndFallbacks
  };

  if (typeof global !== "undefined") global.indus_adm23_princely = indus_adm23_princely;
  if (typeof module !== "undefined" && module.exports) module.exports = indus_adm23_princely;
}
