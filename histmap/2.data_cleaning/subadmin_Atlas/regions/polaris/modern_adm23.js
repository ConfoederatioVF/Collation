//Import modules
let fs = require("node:fs");
let path = require("node:path");
let lib = require("../region_extractor_lib.js");
let {
  buildGeomTree,
  cleanText,
  clipToLand,
  CYR_RE,
  GIS_CACHE,
  GMB_DIR,
  HIST_LAYERS,
  loadGeojson,
  matchRusAdm2CyrFix,
  resolveAndEmit
} = require("./helpers.js");

//Initialise functions
{
  let findParentName = async function (arg0_geom, arg1_tree, arg2_items) {
    if (!arg1_tree || !arg2_items || arg2_items.length === 0) return "";
    let rp = await lib.GeosFramework.representativePoint(arg0_geom);
    if (!rp) return "";
    let cand_idxs = arg1_tree.search(rp[0], rp[1], rp[0], rp[1]);
    if (!cand_idxs || cand_idxs.length === 0) return "";
    let pt_gj = { type: "Point", coordinates: rp };
    for (let i = 0; i < cand_idxs.length; i++) {
      let [pg, pnm] = arg2_items[cand_idxs[i]];
      if (await lib.GeosFramework.contains(pg, pt_gj)) return pnm;
    }
    //Return statement
    return "";
  };

  /**
   * Extracts modern RUS/UKR/BLR ADM1 gap-fills and post-Soviet ADM2/ADM3 districts.
   * @alias polaris.modern_adm23.extractModernAndSovietGapfills
   *
   * @param {Array<Object>} arg0_records
   * @param {Array<Object>} arg1_excl
   * @param {Object} arg2_df
   * @param {Object} arg3_meta
   * @param {Object} arg4_tables
   * @param {Set<string>} arg5_sov_names
   * @param {Set<string>} arg6_post91_names
   * @param {Object} arg7_masks
   *
   * @returns {Promise<void>}
   */
  let extractModernAndSovietGapfills = async function (arg0_records, arg1_excl, arg2_df, arg3_meta, arg4_tables, arg5_sov_names, arg6_post91_names, arg7_masks) {
    //Convert from parameters
    let df = arg2_df;
    let excl = arg1_excl;
    let masks = arg7_masks;
    let meta = arg3_meta;
    let post91_names = arg6_post91_names;
    let records = arg0_records;
    let sov_names = arg5_sov_names;
    let tables = arg4_tables;

    //Declare local instance variables
    let ne1_feats = loadGeojson(path.join(GIS_CACHE, "ne_10m_admin_1_ru_ua_by.geojson"));
    let rus_adm1_geoms = {};
    let src_ne1 = meta.sources.ne_10m;
    let x01_geoms = [];

    for (let i = 0; i < ne1_feats.length; i++) {
      let ft = ne1_feats[i];
      if ((ft.properties || {}).iso_3166_2 === "RU-X01~") {
        let xg = await lib.repairGeom(ft.geometry);
        if (xg) x01_geoms.push(xg);
      }
    }

    for (let i = 0; i < ne1_feats.length; i++) {
      let ft = ne1_feats[i];
      let p = ft.properties || {};
      let a3 = p.adm0_a3;
      let iso2 = p.iso_3166_2;
      if (iso2 === "RU-X01~") continue;
      let g = await lib.repairGeom(ft.geometry);
      if (!g) continue;
      if (iso2 === "RU-YAN" && x01_geoms.length > 0) g = await lib.uGeoms([g].concat(x01_geoms)) || g;

      if (a3 === "RUS" && meta.modern_rus_adm1[iso2]) {
        let m = meta.modern_rus_adm1[iso2];
        rus_adm1_geoms[iso2] = [g, m.name];
        if (m.soviet_gapfill) {
          let sov_nm = m.soviet_name || m.name;
          let sov_endo = m.soviet_endo || m.endonym;
          let sov_adm = (parseInt(m.soviet_adm !== undefined ? m.soviet_adm : 2, 10) === 3) ? 2 : 1;
          if (!sov_names.has(sov_nm.toLowerCase())) {
            let t_sov0 = lib.ts(1945, 5, 9);
            if (iso2 === "RU-KGD") t_sov0 = lib.ts(1946, 4, 7);
            else if (iso2 === "RU-TY") t_sov0 = lib.ts(1944, 10, 11);
            else if (iso2 === "RU-SAK") t_sov0 = lib.ts(1946, 2, 2);
            let iv_s = { t_start: t_sov0, t_end: lib.ts(1991, 12, 12), geom: g, name: sov_nm, endonym: sov_endo, adm_level: sov_adm, source: src_ne1 };
            let bs = lib.GeosFramework.bounds(g);
            if (bs && (bs[2] - bs[0]) > 180.0) iv_s.state_id_override = 7150;
            await resolveAndEmit(
              records, excl, `POL_SOV_NE_${iso2.replace("-", "_")}`, [iv_s], df, meta, tables,
              { allow_remote_polity: Boolean(m.allow_remote), is_island: Boolean(m.is_island) }
            );
          }
        }
        if (!post91_names.has(m.name.toLowerCase())) {
          let iv_m = { t_start: lib.ts(1991, 12, 26), t_end: null, geom: g, name: m.name, endonym: m.endonym, adm_level: 1, source: src_ne1 };
          let bm = lib.GeosFramework.bounds(g);
          if (bm && (bm[2] - bm[0]) > 180.0) iv_m.state_id_override = 7669;
          await resolveAndEmit(
            records, excl, `POL_MOD_RUS_${iso2.replace("-", "_")}`, [iv_m], df, meta, tables,
            { allow_remote_polity: Boolean(m.allow_remote), is_island: Boolean(m.is_island) }
          );
        }
      } else if (a3 === "UKR" && meta.modern_ukr_adm1[iso2]) {
        let m = meta.modern_ukr_adm1[iso2];
        if (!post91_names.has(m.name.toLowerCase())) {
          await resolveAndEmit(
            records, excl, `POL_MOD_UKR_${iso2.replace("-", "_")}`,
            [{ t_start: lib.ts(1991, 8, 24), t_end: null, geom: g, name: m.name, endonym: m.endonym, adm_level: 1, source: src_ne1 }],
            df, meta, tables
          );
        }
      } else if (a3 === "BLR" && meta.modern_blr_adm1[iso2]) {
        let m = meta.modern_blr_adm1[iso2];
        await resolveAndEmit(
          records, excl, `POL_SOV_BLR54_${iso2.replace("-", "_")}`,
          [{ t_start: lib.ts(1954, 1, 8), t_end: lib.ts(1991, 8, 25), geom: g, name: m.name, endonym: m.endonym, adm_level: 1, source: src_ne1 }],
          df, meta, tables
        );
        await resolveAndEmit(
          records, excl, `POL_MOD_BLR_${iso2.replace("-", "_")}`,
          [{ t_start: lib.ts(1991, 8, 25), t_end: null, geom: g, name: m.name, endonym: m.endonym, adm_level: 1, source: src_ne1 }],
          df, meta, tables
        );
      }
    }

    for (let i = 0; i < ne1_feats.length; i++) {
      let ft = ne1_feats[i];
      let iso2 = (ft.properties || {}).iso_3166_2;
      if ((iso2 === "UA-43" || iso2 === "UA-40") && meta.modern_ukr_adm1[iso2]) {
        let m = meta.modern_ukr_adm1[iso2];
        if (!post91_names.has(m.name.toLowerCase())) {
          let g = await lib.repairGeom(ft.geometry);
          if (g) {
            await resolveAndEmit(
              records, excl, `POL_MOD_UKR_${iso2.replace("-", "_")}`,
              [{ t_start: lib.ts(1991, 8, 24), t_end: null, geom: g, name: m.name, endonym: m.endonym, adm_level: 1, source: src_ne1 }],
              df, meta, tables
            );
          }
        }
      }
    }

    if (process.argv.includes("--reuse-modern-adm23")) {
      let shard_p = path.join(lib.sc.SHARDS_DIR, "POLARIS.jsonl");
      let mod_prefs = ["POL_RUS_A2_", "POL_BLR_A2_", "POL_UKR_A2_", "POL_UKR_PRE20_", "POL_RUS_A3_", "POL_BLR_A3_", "POL_UKR_A3_"];
      if (fs.existsSync(shard_p)) {
        let lines = fs.readFileSync(shard_p, "utf8").split(/\r?\n/);
        for (let i = 0; i < lines.length; i++) {
          let ln = lines[i].trim();
          if (!ln) continue;
          let rec = JSON.parse(ln);
          let uid = String(rec.entity_uid || "");
          if (mod_prefs.some(function (pf) { return uid.startsWith(pf); })) records.push(rec);
        }
      }
      return;
    }

    let rus_parent_items = Object.values(rus_adm1_geoms);
    let rus_tree = rus_parent_items.length > 0 ? buildGeomTree(rus_parent_items.map(function (it) { return it[0]; })) : null;
    let rem_rus_kws = ["chukot", "kamchat", "magadan", "sakhalin", "yakut", "sakha", "kaliningrad", "arkhangelsk", "nenets", "yamal", "murmansk", "krasnoyarsk", "khabarovsk", "primorsky"];

    //3. Russia ADM2
    let rus2_feats = loadGeojson(path.join(GMB_DIR, "gb_RUS_ADM2.geojson"));
    let rus2_fixes = meta.rus_adm2_truncated_fixes || {};
    let rus_lookup = meta._native_lookup.rus || {};
    let src_rus2 = meta.sources.gb_rus_adm2;
    let name_counts = {};
    let parsed_rus2 = [];
    let merged_2007_sids = new Set(["50074027B66849950652275", "50074027B59423174958471"]);

    for (let i = 0; i < rus2_feats.length; i++) {
      let ft = rus2_feats[i];
      let raw = cleanText((ft.properties || {}).shapeName || "");
      let sid_str = String((ft.properties || {}).shapeID || "");
      if (!raw) continue;
      let g = await clipToLand(ft.geometry, masks.rus_tree, masks.rus_geoms, masks.rus_prep);
      if (!g) continue;
      let en = "";
      let cyr = "";
      if (CYR_RE.test(raw) && (rus2_fixes[raw] !== undefined || !rus_lookup[sid_str])) {
        [en, cyr] = matchRusAdm2CyrFix(raw, rus2_fixes, tables);
      } else if (rus_lookup[sid_str]) {
        en = rus_lookup[sid_str].name;
        cyr = rus_lookup[sid_str].endonym;
      } else {
        continue;
      }
      let parent_nm = await findParentName(g, rus_tree, rus_parent_items);
      name_counts[en] = (name_counts[en] || 0) + 1;
      parsed_rus2.push([sid_str, en, cyr, parent_nm, g]);
    }

    for (let i = 0; i < parsed_rus2.length; i++) {
      let [sid_str, en, cyr, parent_nm, g] = parsed_rus2[i];
      let disp = (name_counts[en] > 1 && parent_nm) ? `${en} (${parent_nm})` : en;
      let p_low = parent_nm.toLowerCase();
      let is_rem = rem_rus_kws.some(function (k) { return p_low.includes(k); });
      let t_r2_start = merged_2007_sids.has(sid_str) ? lib.ts(2007, 1, 1) : lib.ts(1991, 12, 12);
      let iv_r2 = { t_start: t_r2_start, t_end: null, geom: g, name: disp, endonym: cyr, adm_level: 2, source: src_rus2 };
      if (parent_nm !== "Chechen Republic" && parent_nm !== "Republic of Ingushetia") iv_r2.state_id_override = 7669;
      let r2_opts = { allow_remote_polity: is_rem, min_km2: 0.2 };
      if (parent_nm === "Republic of Ingushetia") r2_opts.exclude_state_ids = [7668];
      await resolveAndEmit(records, excl, `POL_RUS_A2_${String(i + 1).padStart(4, "0")}_${sid_str}`, [iv_r2], df, meta, tables, r2_opts);
    }

    //4. Belarus ADM2
    let src_blr2 = meta.sources.gb_blr_adm2;
    let blr_lookup = meta._native_lookup.blr || {};
    let blr2_feats = loadGeojson(path.join(GMB_DIR, "gb_BLR_ADM2.geojson"));
    for (let i = 0; i < blr2_feats.length; i++) {
      let ft = blr2_feats[i];
      let sid_str = String((ft.properties || {}).shapeID || "");
      if (!blr_lookup[sid_str]) continue;
      let disp = blr_lookup[sid_str].name;
      let endo = blr_lookup[sid_str].endonym;
      await resolveAndEmit(
        records, excl, `POL_BLR_A2_${String(i + 1).padStart(3, "0")}`,
        [{ t_start: lib.ts(1991, 8, 25), t_end: null, geom: ft.geometry, name: disp, endonym: endo, adm_level: 2, source: src_blr2, state_id_override: 7656 }],
        df, meta, tables, { min_km2: 0.2 }
      );
    }

    //5. Ukraine ADM2 Pre-2020 & 2020+
    let src_ukr2_pre = meta.sources.gb_ukr_adm2_pre2020;
    let ukr_pre_lookup = meta._native_lookup.ukr_pre2020 || {};
    let u2_pre_feats = loadGeojson(path.join(HIST_LAYERS, "gb_ukr_adm2_pre2020.geojson"));
    let u2_pre_counts = {};
    for (let i = 0; i < u2_pre_feats.length; i++) {
      let ft = u2_pre_feats[i];
      let sid_u = String((ft.properties || {}).shapeID || "");
      let nm_u = ukr_pre_lookup[sid_u] ? ukr_pre_lookup[sid_u].name : String((ft.properties || {}).shapeName || "");
      if (nm_u) u2_pre_counts[nm_u] = (u2_pre_counts[nm_u] || 0) + 1;
    }
    let u2_pre_seen = {};
    for (let i = 0; i < u2_pre_feats.length; i++) {
      let ft = u2_pre_feats[i];
      let sid_u = String((ft.properties || {}).shapeID || (i + 1));
      let m_u = ukr_pre_lookup[sid_u];
      if (!m_u) continue;
      let disp = m_u.name;
      let endo = m_u.endonym;
      if ((u2_pre_counts[disp] || 0) > 1) {
        u2_pre_seen[disp] = (u2_pre_seen[disp] || 0) + 1;
        disp = `${disp} (${u2_pre_seen[disp]})`;
      }
      let g_u = await lib.repairGeom(ft.geometry);
      if (!g_u) continue;
      let iv_u2 = { t_start: lib.ts(1991, 8, 24), t_end: lib.ts(2020, 7, 17), geom: g_u, name: disp, endonym: endo, adm_level: 2, source: src_ukr2_pre };
      let bu = lib.GeosFramework.bounds(g_u);
      if (bu && bu[2] < 31.5 && bu[1] > 46.5) iv_u2.state_id_override = 7654;
      await resolveAndEmit(
        records, excl, `POL_UKR_PRE20_A2_${String(i + 1).padStart(3, "0")}_${sid_u.slice(0, 12)}`,
        [iv_u2], df, meta, tables, { min_km2: 0.2, min_segment_days: 45 }
      );
    }

    let src_ukr2 = meta.sources.ukraine_raioni_2020;
    let ukr_lookup = meta._native_lookup.ukr || {};
    let ukr_raioni = loadGeojson(path.join(HIST_LAYERS, "ukraine_acled_raioni.geojson"));
    for (let i = 0; i < ukr_raioni.length; i++) {
      let ft = ukr_raioni[i];
      let rid = String((ft.properties || {}).ID || (i + 1));
      if (!ukr_lookup[rid]) continue;
      await resolveAndEmit(
        records, excl, `POL_UKR_A2_${rid}`,
        [{ t_start: lib.ts(2020, 7, 17), t_end: null, geom: ft.geometry, name: ukr_lookup[rid].name, endonym: ukr_lookup[rid].endonym, adm_level: 2, source: src_ukr2 }],
        df, meta, tables, { min_km2: 0.2, min_segment_days: 45 }
      );
    }

    //6. Modern ADM3 (Ukraine Hromadas, Belarus Selsoviets, Russia Poseleniya)
    let src_ukr3 = meta.sources.ukr_adm3_hromadas;
    let u3_feats = loadGeojson(path.join(GIS_CACHE, "ukr_adm3_hromadas.geojson"));
    let u3_counts = {};
    for (let i = 0; i < u3_feats.length; i++) {
      let k = String((u3_feats[i].properties || {}).name || "");
      u3_counts[k] = (u3_counts[k] || 0) + 1;
    }
    for (let i = 0; i < u3_feats.length; i++) {
      let ft = u3_feats[i];
      let p = ft.properties || {};
      let nm = String(p.name || "").trim();
      let endo = String(p.endonym || nm).trim();
      let pcode = String(p.pcode || (i + 1));
      let a2_nm = String(p.adm2_name || "").trim();
      if (!nm) continue;
      let disp = ((u3_counts[nm] || 0) > 1 && a2_nm) ? `${nm} (${a2_nm})` : nm;
      let g_u3 = await lib.repairGeom(ft.geometry);
      if (!g_u3) continue;
      let iv_u3 = { t_start: lib.ts(2020, 7, 17), t_end: null, geom: g_u3, name: disp, endonym: endo, adm_level: 3, source: src_ukr3 };
      let bu3 = lib.GeosFramework.bounds(g_u3);
      if (bu3 && bu3[2] < 31.5 && bu3[1] > 46.5) iv_u3.state_id_override = 7654;
      await resolveAndEmit(records, excl, `POL_UKR_A3_${pcode}`, [iv_u3], df, meta, tables, { min_km2: 0.05, min_segment_days: 45 });
    }

    let blr_adm1_items = [];
    for (let i = 0; i < ne1_feats.length; i++) {
      let ft = ne1_feats[i];
      let p = ft.properties || {};
      if (p.adm0_a3 === "BLR" && meta.modern_blr_adm1[p.iso_3166_2]) {
        let gb = await lib.repairGeom(ft.geometry);
        if (gb) blr_adm1_items.push([gb, meta.modern_blr_adm1[p.iso_3166_2].name]);
      }
    }
    let blr_tree = blr_adm1_items.length > 0 ? buildGeomTree(blr_adm1_items.map(function (it) { return it[0]; })) : null;
    let src_blr3 = meta.sources.blr_adm3_selsoviets;
    let b3_feats = loadGeojson(path.join(GIS_CACHE, "blr_adm3_selsoviets.geojson"));
    let b3_counts = {};
    for (let i = 0; i < b3_feats.length; i++) {
      let k = String((b3_feats[i].properties || {}).name || "");
      b3_counts[k] = (b3_counts[k] || 0) + 1;
    }
    for (let i = 0; i < b3_feats.length; i++) {
      let ft = b3_feats[i];
      let p = ft.properties || {};
      let nm = String(p.name || "").trim();
      let endo = String(p.endonym || nm).trim();
      let fid_b = String(p.fid || (i + 1));
      if (!nm) continue;
      let g_b3 = await lib.repairGeom(ft.geometry);
      if (!g_b3) continue;
      let pnm_b = ((b3_counts[nm] || 0) > 1) ? await findParentName(g_b3, blr_tree, blr_adm1_items) : "";
      let disp = ((b3_counts[nm] || 0) > 1 && pnm_b) ? `${nm} (${pnm_b})` : nm;
      await resolveAndEmit(
        records, excl, `POL_BLR_A3_${fid_b}`,
        [{ t_start: lib.ts(1991, 8, 25), t_end: null, geom: g_b3, name: disp, endonym: endo, adm_level: 3, source: src_blr3, state_id_override: 7656 }],
        df, meta, tables, { min_km2: 0.05 }
      );
    }

    let src_rus3 = meta.sources.rus_adm3_settlements;
    let r3_feats = loadGeojson(path.join(GIS_CACHE, "rus_adm3_settlements.geojson"));
    let r3_counts = {};
    for (let i = 0; i < r3_feats.length; i++) {
      let k = String((r3_feats[i].properties || {}).name || "");
      r3_counts[k] = (r3_counts[k] || 0) + 1;
    }
    for (let i = 0; i < r3_feats.length; i++) {
      let ft = r3_feats[i];
      let p = ft.properties || {};
      let nm = String(p.name || "").trim();
      let endo = String(p.endonym || nm).trim();
      let fid_r = String(p.fid || (i + 1));
      if (!nm) continue;
      let g_r3 = await lib.repairGeom(ft.geometry);
      if (!g_r3) continue;
      let pnm_r = await findParentName(g_r3, rus_tree, rus_parent_items);
      let disp = ((r3_counts[nm] || 0) > 1 && pnm_r) ? `${nm} (${pnm_r})` : nm;
      let p_low = pnm_r.toLowerCase();
      let is_rem = rem_rus_kws.some(function (k) { return p_low.includes(k); });
      let iv_r3 = { t_start: lib.ts(1991, 12, 12), t_end: null, geom: g_r3, name: disp, endonym: endo, adm_level: 3, source: src_rus3 };
      if (pnm_r !== "Chechen Republic" && pnm_r !== "Republic of Ingushetia") iv_r3.state_id_override = 7669;
      let r3_opts = { allow_remote_polity: is_rem, min_km2: 0.05 };
      if (pnm_r === "Republic of Ingushetia") r3_opts.exclude_state_ids = [7668];
      await resolveAndEmit(records, excl, `POL_RUS_A3_${fid_r}`, [iv_r3], df, meta, tables, r3_opts);
    }
  };

  module.exports = {
    extractModernAndSovietGapfills: extractModernAndSovietGapfills
  };
}
