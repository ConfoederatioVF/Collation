//Import modules
let fs = require("node:fs");
let path = require("node:path");
let lib = require(path.resolve(__dirname, "../region_extractor_lib.js"));
let sh = require(path.resolve(__dirname, "./helpers.js"));

//Initialise constants
let GeosFramework = lib.GeosFramework;
let sc = lib.sc;

//Exported module
{
  let saray_khanates_emp = {
    /**
     * Extracts Russian Empire oblasts, governorates, 1897 uezds, and 1854/1859 Kirghiz oblasts.
     * @alias saray_khanates_emp.extractImperiia1897
     */
    async extractImperiia1897 (arg0_meta, arg1_saray_land, arg2_enclaves_1897, arg3_df_idx, arg4_wrapped_df, arg5_records, arg6_excluded) {
      let src_imp = sc.cleanSourceString(arg0_meta.sources.imperiia_1897);
      let imp_cfg = arg0_meta.imperiia_1897;
      let imp_path = path.join(sh.POLARIS_RAW, "_shared", "gis", "historical_layers", "empire_boundaries_1897_census.geojson");
      let gj = lib.loadJson(imp_path);
      let re_1897 = await sh.polityUnionAt(arg3_df_idx, new Set([5230]), 1897);
      let re_clean = (re_1897 && arg2_enclaves_1897) ? (await sh.clipToDomain(await lib.diffGeom(re_1897, arg2_enclaves_1897), arg1_saray_land, 0.1)) : arg1_saray_land;
      let sam_dom = arg2_enclaves_1897 ? (await sh.clipToDomain(await lib.diffGeom(arg1_saray_land, arg2_enclaves_1897), arg1_saray_land, 0.1)) : arg1_saray_land;

      let clipped_imp = {};
      let sam_syrd = new Set(["Samarkandskaya oblast", "Syr-Daryinskaya oblast"]);
      let zak_fer = new Set(["Zakaspyskaya oblast", "Ferganskaya oblast"]);
      let turk_4 = new Set(["Zakaspyskaya oblast", "Ferganskaya oblast", "Syr-Daryinskaya oblast", "Samarkandskaya oblast"]);

      for (let i = 0; i < (gj.features || []).length; i++) {
        let ft = gj.features[i];
        let eng = (ft.properties || {}).NAMEENG || "";
        let cfg = imp_cfg[eng];
        if (!cfg) continue;
        let dom = sam_syrd.has(eng) ? sam_dom : (zak_fer.has(eng) ? re_clean : arg1_saray_land);
        let min_a = (eng === "Samarkandskaya oblast") ? 0.05 : 0.5;
        let cg = await sh.clipToDomain(ft.geometry, dom, min_a);
        if (turk_4.has(eng) && cg) cg = await sh.stripSlivers(cg, (eng === "Samarkandskaya oblast") ? 0.02 : 0.05);
        if (cg) clipped_imp[eng] = cg;
      }

      let turkestan_keys = ["Samarkandskaya oblast", "Ferganskaya oblast", "Syr-Daryinskaya oblast", "Zakaspyskaya oblast"].filter(function (k) { return Boolean(clipped_imp[k]); });
      if (re_clean && turkestan_keys.length > 0) {
        let imp_u = await lib.uGeoms(Object.values(clipped_imp));
        let rem_imp = await lib.clipGeom(await lib.diffGeom(re_clean, imp_u), GeosFramework.makeBox(55.0, 36.0, 75.5, 45.8));
        if (rem_imp) {
          let rem_polys = (rem_imp.type === "Polygon") ? [rem_imp] : (rem_imp.coordinates || []).map(function (c) { return { coordinates: c, type: "Polygon" }; });
          for (let i = 0; i < rem_polys.length; i++) {
            let rp = rem_polys[i];
            let ra = sh.geomAreaSync(rp);
            if (ra > 0.002 && ra <= 18.0) {
              let rpt = await GeosFramework.representativePoint(rp);
              if (!rpt) continue;
              let pt_g = { coordinates: rpt, type: "Point" };
              let best_ik = turkestan_keys[0];
              let best_d = Infinity;
              for (let x = 0; x < turkestan_keys.length; x++) {
                let d = await GeosFramework.distance(clipped_imp[turkestan_keys[x]], pt_g);
                if (d < best_d) {
                  best_d = d;
                  best_ik = turkestan_keys[x];
                }
              }
              if ((await GeosFramework.distance(clipped_imp[best_ik], rp)) <= 1.20) {
                let merged_i = await sc.repairAndNormaliseGeom(await lib.uGeoms([clipped_imp[best_ik], rp]));
                if (merged_i) clipped_imp[best_ik] = merged_i;
              }
            }
          }
        }
      }

      let imp_prio_order = Object.keys(clipped_imp).sort(function (a, b) {
        let pa = sh.l1Priority(`SARAY_IMP1897_${imp_cfg[a].name.toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "")}`);
        let pb = sh.l1Priority(`SARAY_IMP1897_${imp_cfg[b].name.toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "")}`);
        if (pa[0] !== pb[0]) return pa[0] - pb[0];
        return pa[1].localeCompare(pb[1]);
      });
      let imp_taken = null;
      for (let i = 0; i < imp_prio_order.length; i++) {
        let eng_k = imp_prio_order[i];
        let g_cur = clipped_imp[eng_k];
        if (imp_taken) g_cur = await sc.repairAndNormaliseGeom(await lib.diffGeom(g_cur, imp_taken));
        if (!g_cur) {
          delete clipped_imp[eng_k];
          continue;
        }
        clipped_imp[eng_k] = g_cur;
        imp_taken = imp_taken ? (await sc.repairAndNormaliseGeom(await lib.uGeoms([imp_taken, g_cur]))) : g_cur;
      }

      let uez_path = path.join(sh.SARAY_RAW, "_shared", "subadmin", "raw_sources", "imperiia_1897_uezds_saray.geojson");
      let uez_gj = fs.existsSync(uez_path) ? lib.loadJson(uez_path) : { features: [] };

      let transcasp_1874 = null;
      if (clipped_imp["Zakaspyskaya oblast"]) {
        let tc_parts = [];
        for (let i = 0; i < (uez_gj.features || []).length; i++) {
          let ft = uez_gj.features[i];
          let nm_u = ft.properties.name;
          if (nm_u === "Mangyshlak Uezd" || nm_u === "Krasnovodsk Uezd") {
            let p = await sh.clipToDomain(ft.geometry, clipped_imp["Zakaspyskaya oblast"], 0.01);
            if (p) tc_parts.push(p);
          }
        }
        if (tc_parts.length > 0) transcasp_1874 = await sc.repairAndNormaliseGeom(await lib.uGeoms(tc_parts));
      }

      for (let [eng, cg] of Object.entries(clipped_imp)) {
        let cfg = imp_cfg[eng];
        let slug = cfg.name.toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "");
        if (eng === "Zakaspyskaya oblast" && transcasp_1874) {
          await sh.emitRecord(arg5_records, arg6_excluded, `SARAY_IMP1897_${slug}`, [
            { adm_level: 1, endonym: "Закаспийский военный отдел", geom: transcasp_1874, name: "Transcaspian Military Department", source: src_imp, t_end: sh.tsYmd(1881, 5, 6), t_start: sh.tsYmd(1874, 3, 9) },
            { adm_level: 1, endonym: cfg.endonym, geom: cg, name: cfg.name, source: src_imp, t_end: sh.tsYmd(cfg.end[0], cfg.end[1], cfg.end[2]), t_start: sh.tsYmd(cfg.start[0], cfg.start[1], cfg.start[2]) }
          ], arg4_wrapped_df, { adm_level: 1, allow_state_ids: new Set([5230, 5578, 4332, 6618]), crk: cfg.crk });
        } else {
          await sh.emitRecord(arg5_records, arg6_excluded, `SARAY_IMP1897_${slug}`, [{
            adm_level: 1,
            endonym: cfg.endonym,
            geom: cg,
            name: cfg.name,
            source: src_imp,
            t_end: sh.tsYmd(cfg.end[0], cfg.end[1], cfg.end[2]),
            t_start: sh.tsYmd(cfg.start[0], cfg.start[1], cfg.start[2])
          }], arg4_wrapped_df, { adm_level: 1, crk: cfg.crk });
        }
      }

      if ((uez_gj.features || []).length > 0) {
        let src_uez = sc.cleanSourceString(arg0_meta.sources.imperiia_1897_uezds);
        let uez_allow = new Set([5230, 5578, 4332, 6618]);
        for (let s of arg0_meta.allowed_state_ids.SOV_all || []) uez_allow.add(Math.trunc(s));
        for (let s of arg0_meta.allowed_state_ids.BUK_all || []) uez_allow.add(Math.trunc(s));
        let uez_start_ovr = {
          "Ashkhabad Uezd": [1881, 5, 6],
          "Krasnovodsk Uezd": [1874, 3, 9],
          "Mangyshlak Uezd": [1870, 2, 2],
          "Merv Uezd": [1884, 1, 1],
          "Tedzhen Uezd": [1884, 1, 1]
        };
        let by_obl_uez = {};
        for (let i = 0; i < uez_gj.features.length; i++) {
          let ft = uez_gj.features[i];
          let pr = ft.properties;
          let p_obl = pr.parent_oblast || "";
          if (!clipped_imp[p_obl]) continue;
          let ug = await sh.clipToDomain(ft.geometry, clipped_imp[p_obl], 0.01);
          if (!ug) continue;
          let slug = pr.name.toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "");
          if (!by_obl_uez[p_obl]) by_obl_uez[p_obl] = [];
          by_obl_uez[p_obl].push([slug, pr.name, pr.endonym, ug]);
        }

        let ts_uez_end = sh.tsYmd(1924, 10, 27);
        for (let [p_obl, ulist] of Object.entries(by_obl_uez)) {
          let resolved_u = {};
          if (p_obl === "Samarkandskaya oblast") {
            let sam_dom_obl = clipped_imp[p_obl];
            let katta_poly = await lib.repairGeom({ coordinates: [[[64.0, 38.0], [64.0, 41.0], [67.02, 41.0], [66.92, 39.6], [67.00, 38.0], [64.0, 38.0]]], type: "Polygon" });
            let khodz_poly = await lib.repairGeom({ coordinates: [[[68.58, 38.0], [68.52, 41.0], [72.0, 41.0], [72.0, 38.0], [68.58, 38.0]]], type: "Polygon" });
            let ridge_pts = [[66.5, 41.0], [69.0, 41.0]];
            for (let rx = 24; rx >= 0; rx--) {
              let rlon = 66.5 + (rx/24.0)*2.5;
              let rlat = 39.63 + 0.06*Math.sin((rlon - 67.0)*2.6);
              ridge_pts.push([rlon, rlat]);
            }
            ridge_pts.push([66.5, 41.0]);
            let dzhizak_north = await lib.repairGeom({ coordinates: [ridge_pts], type: "Polygon" });
            let katta_g = await sh.clipToDomain(await lib.clipGeom(sam_dom_obl, katta_poly), sam_dom_obl, 0.005);
            let khodz_g = await sh.clipToDomain(await lib.clipGeom(sam_dom_obl, khodz_poly), sam_dom_obl, 0.005);
            let center_g = await lib.diffGeom(sam_dom_obl, await lib.uGeoms([katta_g, khodz_g].filter(Boolean)));
            let dzhizak_g = center_g ? (await sh.clipToDomain(await lib.clipGeom(center_g, dzhizak_north), sam_dom_obl, 0.005)) : null;
            let sam_g = center_g ? (await sh.clipToDomain(await lib.diffGeom(center_g, dzhizak_north), sam_dom_obl, 0.005)) : null;
            let sam_part_map = {
              "Dzhizak Uezd": dzhizak_g,
              "Katta-Kurgan Uezd": katta_g,
              "Khodzhent Uezd": khodz_g,
              "Samarkand Uezd": sam_g
            };
            for (let i = 0; i < ulist.length; i++) {
              let sg = sam_part_map[ulist[i][1]];
              if (sg) resolved_u[ulist[i][0]] = [ulist[i][1], ulist[i][2], sg];
            }
          } else {
            let taken_u = null;
            for (let i = 0; i < ulist.length; i++) {
              let slug = ulist[i][0];
              let nm_u = ulist[i][1];
              let endo_u = ulist[i][2];
              let ug = ulist[i][3];
              if (taken_u) ug = await sc.repairAndNormaliseGeom(await lib.diffGeom(ug, taken_u));
              if (!ug || sh.geomAreaSync(ug) < 0.005) continue;
              resolved_u[slug] = [nm_u, endo_u, ug];
              taken_u = taken_u ? (await sc.repairAndNormaliseGeom(await lib.uGeoms([taken_u, ug]))) : ug;
            }
            if (p_obl !== "Astrakhanskaya guberniya" && taken_u && Object.keys(resolved_u).length > 0) {
              let gap_u = await sc.repairAndNormaliseGeom(await lib.diffGeom(clipped_imp[p_obl], taken_u));
              if (gap_u) {
                let gparts = (gap_u.type === "Polygon") ? [gap_u] : (gap_u.coordinates || []).map(function (c) { return { coordinates: c, type: "Polygon" }; });
                for (let x = 0; x < gparts.length; x++) {
                  let gp = gparts[x];
                  if (sh.geomAreaSync(gp) < 1e-4) continue;
                  let gp_buf = await GeosFramework.buffer(gp, 0.04);
                  let best_s = null;
                  let best_a = -1.0;
                  for (let [s, val] of Object.entries(resolved_u)) {
                    let inter = await lib.clipGeom(val[2], gp_buf);
                    let a = inter ? sh.geomAreaSync(inter) : 0.0;
                    if (a > best_a) {
                      best_a = a;
                      best_s = s;
                    }
                  }
                  if (best_s) {
                    let cur = resolved_u[best_s];
                    let merged_u = await sc.repairAndNormaliseGeom(await lib.uGeoms([cur[2], gp]));
                    if (merged_u) resolved_u[best_s] = [cur[0], cur[1], merged_u];
                  }
                }
              }
            }
          }
          let st_default = imp_cfg[p_obl].start;
          for (let [slug, val] of Object.entries(resolved_u)) {
            let st_t = uez_start_ovr[val[0]] || st_default;
            await sh.emitRecord(arg5_records, arg6_excluded, `SARAY_IMP1897_UEZD_${slug}`, [{
              adm_level: 2,
              endonym: val[1],
              geom: val[2],
              name: val[0],
              source: src_uez,
              t_end: ts_uez_end,
              t_start: sh.tsYmd(st_t[0], st_t[1], st_t[2])
            }], arg4_wrapped_df, { adm_level: 2, allow_state_ids: uez_allow });
          }
        }
      }

      if (clipped_imp["Akmolinskaya oblast"]) {
        await sh.emitRecord(arg5_records, arg6_excluded, "SARAY_IMP1854_siberian_kirghiz", [{
          adm_level: 1,
          endonym: "Область Сибирских киргизов",
          geom: clipped_imp["Akmolinskaya oblast"],
          name: "Oblast of Siberian Kirghiz",
          source: src_imp,
          t_end: sh.tsYmd(1868, 10, 21),
          t_start: sh.tsYmd(1854, 5, 19)
        }], arg4_wrapped_df, { adm_level: 1 });
      }
      let oren_parts = ["Turgayskaya oblast", "Uralskaya oblast"].filter(function (k) { return Boolean(clipped_imp[k]); }).map(function (k) { return clipped_imp[k]; });
      if (oren_parts.length > 0) {
        await sh.emitRecord(arg5_records, arg6_excluded, "SARAY_IMP1859_orenburg_kirghiz", [{
          adm_level: 1,
          endonym: "Область Оренбургских киргизов",
          geom: await sc.repairAndNormaliseGeom(await lib.uGeoms(oren_parts)),
          name: "Oblast of Orenburg Kirghiz",
          source: src_imp,
          t_end: sh.tsYmd(1868, 10, 21),
          t_start: sh.tsYmd(1859, 1, 1)
        }], arg4_wrapped_df, { adm_level: 1 });
      }
    },

    /**
     * Extracts Kazakh Juzes, Bukhara/Khiva, Kokand, Turkmen, and Durrani/AFG 1863.
     * @alias saray_khanates_emp.extractKhanatesAndAfg1863
     */
    async extractKhanatesAndAfg1863 (arg0_meta, arg1_saray_union, arg2_saray_land, arg3_c_geoms, arg4_prov_geoms, arg5_df_idx, arg6_wrapped_df, arg7_records, arg8_excluded) {
      let allow_cfg = arg0_meta.allowed_state_ids;
      let buk_allow = new Set(allow_cfg.BUK_all);
      let buk_early_allow = new Set(allow_cfg.BUK_all.concat([4020]));
      let khi_allow = new Set(allow_cfg.KHI_all);
      let sov_allow = new Set(allow_cfg.SOV_all);
      let afg_allow = new Set(allow_cfg.AFG_all);
      let juz_allow = new Set(allow_cfg.JUZ_all);

      let buk_plus_sov = new Set(allow_cfg.BUK_all.concat(allow_cfg.SOV_all, [5230]));
      let khi_plus_sov = new Set(allow_cfg.KHI_all.concat(allow_cfg.SOV_all, [5230]));

      // 1. Kokand Khanate
      let src_kok = sc.cleanSourceString(arg0_meta.sources.kokand);
      let kok_gj = lib.loadJson(path.join(sh.SARAY_RAW, "_shared", "subadmin", "georef", "traced_kokand_khanate_svg.geojson"));
      let kok_1800 = await sh.polityUnionAt(arg5_df_idx, new Set([5181]), 1800);
      let kok_union = await sh.polityUnionAt(arg5_df_idx, new Set([5181]), 1850);
      let kok_dom = kok_union ? (await sh.clipToDomain(kok_union, arg2_saray_land, 0.1)) : arg2_saray_land;
      let kok_cfg = arg0_meta.kokand_provinces;
      let kok_all_geoms = [];
      let kok_early_ends = new Set(["Tashkent and Qarategin", "Syr-Darya and Turkistan (Kokand)", "Chu-Almaty Frontier (Kokand)"]);
      for (let i = 0; i < (kok_gj.features || []).length; i++) {
        let ft = kok_gj.features[i];
        let raw_nm = ft.properties.name;
        if (!kok_cfg[raw_nm]) continue;
        let cg = await sh.clipToDomain(ft.geometry, kok_dom, 0.05);
        if (!cg) continue;
        kok_all_geoms.push(cg);
        let pair = kok_cfg[raw_nm];
        let slug = raw_nm.toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "");
        let kok_end = kok_early_ends.has(raw_nm) ? [1867, 7, 23] : [1876, 2, 19];
        let ivs = [];
        if (raw_nm === "Kokand Core (Fergana)") {
          let core_1710 = kok_1800 ? (await sh.clipToDomain(cg, kok_1800, 0.05)) : cg;
          ivs = [
            { adm_level: 1, endonym: pair[1], geom: core_1710 || cg, name: pair[0], source: src_kok, t_end: sh.tsYmd(1809, 1, 1), t_start: sh.tsYmd(1710, 1, 1) },
            { adm_level: 1, endonym: pair[1], geom: cg, name: pair[0], source: src_kok, t_end: sh.tsYmd(kok_end[0], kok_end[1], kok_end[2]), t_start: sh.tsYmd(1809, 1, 1) }
          ];
        } else {
          ivs = [{ adm_level: 1, endonym: pair[1], geom: cg, name: pair[0], source: src_kok, t_end: sh.tsYmd(kok_end[0], kok_end[1], kok_end[2]), t_start: sh.tsYmd(1809, 1, 1) }];
        }
        await sh.emitRecord(arg7_records, arg8_excluded, `SARAY_KOK_${slug}`, ivs, arg6_wrapped_df, { adm_level: 1, allow_state_ids: new Set([5181, 5230]) });
      }

      // 2. Bukhara & Khiva
      let src_buk = sc.cleanSourceString(arg0_meta.sources.bukhara);
      let buk_gj = lib.loadJson(path.join(sh.SARAY_RAW, "_shared", "subadmin", "georef", "bukhara_bekliks_1917", "traced_bukhara_bekliks_1917.geojson"));
      let buk_cfg = arg0_meta.bukhara_bekliks;
      let buk_geoms = {};
      for (let i = 0; i < (buk_gj.features || []).length; i++) {
        let ft = buk_gj.features[i];
        let raw_nm = ft.properties.name;
        if (!buk_cfg[raw_nm]) continue;
        let cg = await sh.clipToDomain(ft.geometry, arg2_saray_land, 0.01);
        if (cg) buk_geoms[raw_nm] = cg;
      }
      buk_geoms = await sh.closeBasinGaps(buk_geoms, arg2_saray_land, 0.22, 3.5, 0.01);
      let buk_1900 = await sh.polityUnionAt(arg5_df_idx, new Set([5285, 6585]), 1900);
      if (buk_1900 && Object.keys(buk_geoms).length > 0) {
        let buk_1900_land = await sh.clipToDomain(buk_1900, arg2_saray_land, 0.05);
        if (buk_1900_land) {
          let bu_all = await lib.uGeoms(Object.values(buk_geoms));
          let b_rem = await lib.diffGeom(buk_1900_land, bu_all);
          if (b_rem) {
            let b_polys = (b_rem.type === "Polygon") ? [b_rem] : (b_rem.coordinates || []).map(function (c) { return { coordinates: c, type: "Polygon" }; });
            for (let i = 0; i < b_polys.length; i++) {
              let bp = b_polys[i];
              let ba = sh.geomAreaSync(bp);
              if (ba > 0.002 && ba <= 2.5) {
                let rpt = await GeosFramework.representativePoint(bp);
                if (!rpt) continue;
                let pt_g = { coordinates: rpt, type: "Point" };
                let best_bk = null;
                let best_d = Infinity;
                for (let [k, kg] of Object.entries(buk_geoms)) {
                  let d = await GeosFramework.distance(kg, pt_g);
                  if (d < best_d) {
                    best_d = d;
                    best_bk = k;
                  }
                }
                if (best_bk && (await GeosFramework.distance(buk_geoms[best_bk], bp)) <= 0.35) {
                  let merged_b = await sc.repairAndNormaliseGeom(await lib.uGeoms([buk_geoms[best_bk], bp]));
                  if (merged_b) buk_geoms[best_bk] = merged_b;
                }
              }
            }
          }
        }
      }

      let afg_north_clip = arg3_c_geoms.Afghanistan;
      let buk_taken = null;
      for (let raw_nm of Object.keys(buk_geoms)) {
        let g_b = buk_geoms[raw_nm];
        if (afg_north_clip) g_b = await sh.clipToDomain(await lib.diffGeom(g_b, afg_north_clip), arg2_saray_land, 0.005);
        if (g_b && buk_taken) g_b = await sh.clipToDomain(await lib.diffGeom(g_b, buk_taken), arg2_saray_land, 0.005);
        if (!g_b) {
          delete buk_geoms[raw_nm];
          continue;
        }
        buk_geoms[raw_nm] = g_b;
        buk_taken = buk_taken ? (await sc.repairAndNormaliseGeom(await lib.uGeoms([buk_taken, g_b]))) : g_b;
      }

      let buk_unified_g = Object.keys(buk_geoms).length > 0 ? (await sc.repairAndNormaliseGeom(await lib.uGeoms(Object.values(buk_geoms)))) : null;
      if (buk_unified_g) {
        await sh.emitRecord(arg7_records, arg8_excluded, "SARAY_BUK_EMIRATE", [
          { adm_level: 1, endonym: "امارت بخارا", geom: buk_unified_g, name: "Emirate of Bukhara", source: src_buk, t_end: sh.tsYmd(1920, 9, 2), t_start: sh.tsYmd(1785, 1, 1) },
          { adm_level: 1, endonym: "Бухарская НСР", geom: buk_unified_g, name: "Bukharan People's Soviet Republic", source: src_buk, t_end: sh.tsYmd(1924, 10, 27), t_start: sh.tsYmd(1920, 9, 2) }
        ], arg6_wrapped_df, { adm_level: 1, allow_state_ids: buk_plus_sov });
      }
      for (let [raw_nm, cg] of Object.entries(buk_geoms)) {
        let pair = buk_cfg[raw_nm];
        let slug = raw_nm.toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "");
        let st = (raw_nm === "Roshan") ? [1896, 1, 1] : ((raw_nm === "Darvaz") ? [1878, 1, 1] : [1785, 1, 1]);
        await sh.emitRecord(arg7_records, arg8_excluded, `SARAY_BUK_${slug}`, [{
          adm_level: 2,
          endonym: pair[1],
          geom: cg,
          name: pair[0],
          source: src_buk,
          t_end: sh.tsYmd(1924, 10, 27),
          t_start: sh.tsYmd(st[0], st[1], st[2])
        }], arg6_wrapped_df, { adm_level: 2, allow_remote: (raw_nm === "Roshan"), allow_state_ids: buk_plus_sov });
      }
      for (let i = 0; i < (arg0_meta.bukhara_early_wilayats || []).length; i++) {
        let bw = arg0_meta.bukhara_early_wilayats[i];
        let parts = bw.members.map(function (m) { return buk_geoms[m]; }).filter(Boolean);
        if (parts.length === 0) continue;
        let bg = await sc.repairAndNormaliseGeom(await lib.uGeoms(parts));
        await sh.emitRecord(arg7_records, arg8_excluded, `SARAY_BUK_EARLY_${bw.key}`, [{
          adm_level: 1, endonym: bw.endonym, geom: bg, name: bw.name, source: src_buk, t_end: sh.tsYmd(1785, 1, 1), t_start: sh.tsYmd(1507, 1, 1)
        }], arg6_wrapped_df, { adm_level: 1, allow_state_ids: buk_early_allow });
      }

      let buk_1650 = await sh.polityUnionAt(arg5_df_idx, new Set([4235]), 1650);
      let buk_muq_specs = [
        [["Samarqand", "Ushrusana"], "samarqand_wilayat", "Samarqand Wilayat (Bukhara)", "ولایت سمرقند", 1785],
        [["Al-Shash", "Isbijab"], "tashkent_wilayat", "Tashkent Wilayat (Bukhara)", "ولایت تاشکند", 1723],
        [["Farghana"], "fergana_wilayat", "Andijan and Fergana Wilayat (Bukhara)", "ولایت فرغانه", 1710]
      ];
      for (let i = 0; i < buk_muq_specs.length; i++) {
        let sp = buk_muq_specs[i];
        let parts = sp[0].map(function (m) { return arg4_prov_geoms[m]; }).filter(Boolean);
        if (parts.length > 0 && buk_1650) {
          let bg = await sh.stripSlivers(await sh.clipToDomain(await lib.uGeoms(parts), await sh.clipToDomain(buk_1650, arg2_saray_land), 0.05), 0.1);
          if (bg) {
            await sh.emitRecord(arg7_records, arg8_excluded, `SARAY_BUK_EARLY_${sp[1]}`, [{
              adm_level: 1, endonym: sp[3], geom: bg, name: sp[2], source: src_buk, t_end: sh.tsYmd(sp[4], 1, 1), t_start: sh.tsYmd(1507, 1, 1)
            }], arg6_wrapped_df, { adm_level: 1, allow_state_ids: buk_early_allow });
          }
        }
      }

      // Khiva
      let src_khi = sc.cleanSourceString(arg0_meta.sources.khiva);
      let khi_gj = lib.loadJson(path.join(sh.SARAY_RAW, "_shared", "subadmin", "georef", "khiva_bekliks_1918", "traced_khiva_bekliks_1918.geojson"));
      let khi_cfg = arg0_meta.khiva_bekliks;
      let khi_geoms = {};
      for (let i = 0; i < (khi_gj.features || []).length; i++) {
        let ft = khi_gj.features[i];
        let raw_nm = ft.properties.name;
        if (!khi_cfg[raw_nm]) continue;
        let cg = await sh.clipToDomain(ft.geometry, arg2_saray_land, 0.002);
        if (cg) khi_geoms[raw_nm] = cg;
      }
      khi_geoms = await sh.closeBasinGaps(khi_geoms, arg2_saray_land, 0.18, 2.5, 0.002);
      let khi_1900 = await sh.polityUnionAt(arg5_df_idx, new Set([6618]), 1900);
      if (khi_1900 && Object.keys(khi_geoms).length > 0) {
        let khi_1900_land = await sh.clipToDomain(khi_1900, arg2_saray_land, 0.05);
        if (khi_1900_land) {
          let ku_all = await lib.uGeoms(Object.values(khi_geoms));
          let k_rem = await lib.diffGeom(khi_1900_land, ku_all);
          if (k_rem) {
            let k_polys = (k_rem.type === "Polygon") ? [k_rem] : (k_rem.coordinates || []).map(function (c) { return { coordinates: c, type: "Polygon" }; });
            for (let i = 0; i < k_polys.length; i++) {
              let kp = k_polys[i];
              let ka = sh.geomAreaSync(kp);
              if (ka > 0.002 && ka <= 2.5) {
                let rpt = await GeosFramework.representativePoint(kp);
                if (!rpt) continue;
                let pt_g = { coordinates: rpt, type: "Point" };
                let best_kk = null;
                let best_d = Infinity;
                for (let [k, kg] of Object.entries(khi_geoms)) {
                  let d = await GeosFramework.distance(kg, pt_g);
                  if (d < best_d) {
                    best_d = d;
                    best_kk = k;
                  }
                }
                if (best_kk && (await GeosFramework.distance(khi_geoms[best_kk], kp)) <= 0.45) {
                  let merged_k = await sc.repairAndNormaliseGeom(await lib.uGeoms([khi_geoms[best_kk], kp]));
                  if (merged_k) khi_geoms[best_kk] = merged_k;
                }
              }
            }
          }
        }
      }
      if (khi_geoms["Konye-Urgench"]) {
        let ku_g = khi_geoms["Konye-Urgench"];
        let ku_parts = (ku_g.type === "Polygon") ? [ku_g] : (ku_g.coordinates || []).map(function (c) { return { coordinates: c, type: "Polygon" }; });
        let ku_curved = [];
        for (let i = 0; i < ku_parts.length; i++) {
          let cp = await sh.curvedPoly(ku_parts[i].coordinates[0], 0.07, 0.14);
          if (cp) ku_curved.push(cp);
        }
        if (ku_curved.length > 0) {
          let other_khi = await lib.uGeoms(Object.entries(khi_geoms).filter(function (e) { return e[0] !== "Konye-Urgench"; }).map(function (e) { return e[1]; }));
          let ku_diff = other_khi ? (await lib.diffGeom(await lib.uGeoms(ku_curved), other_khi)) : (await lib.uGeoms(ku_curved));
          let ku_clean = await sh.clipToDomain(ku_diff, arg2_saray_land, 0.002);
          if (ku_clean) khi_geoms["Konye-Urgench"] = ku_clean;
        }
      }

      let khi_taken = null;
      for (let raw_nm of Object.keys(khi_geoms)) {
        let g_k = khi_geoms[raw_nm];
        if (buk_unified_g) g_k = await sh.clipToDomain(await lib.diffGeom(g_k, buk_unified_g), arg2_saray_land, 0.002);
        if (g_k && afg_north_clip) g_k = await sh.clipToDomain(await lib.diffGeom(g_k, afg_north_clip), arg2_saray_land, 0.002);
        if (g_k && khi_taken) g_k = await sh.clipToDomain(await lib.diffGeom(g_k, khi_taken), arg2_saray_land, 0.002);
        if (!g_k) {
          delete khi_geoms[raw_nm];
          continue;
        }
        khi_geoms[raw_nm] = g_k;
        khi_taken = khi_taken ? (await sc.repairAndNormaliseGeom(await lib.uGeoms([khi_taken, g_k]))) : g_k;
      }
      let khi_unified_g = Object.keys(khi_geoms).length > 0 ? (await sc.repairAndNormaliseGeom(await lib.uGeoms(Object.values(khi_geoms)))) : null;
      if (khi_unified_g) {
        await sh.emitRecord(arg7_records, arg8_excluded, "SARAY_KHI_KHANATE", [
          { adm_level: 1, endonym: "خانات خیوه", geom: khi_unified_g, name: "Khanate of Khiva", source: src_khi, t_end: sh.tsYmd(1920, 2, 2), t_start: sh.tsYmd(1750, 1, 1) },
          { adm_level: 1, endonym: "Хорезмская НСР", geom: khi_unified_g, name: "Khorezm People's Soviet Republic", source: src_khi, t_end: sh.tsYmd(1924, 10, 27), t_start: sh.tsYmd(1920, 2, 2) }
        ], arg6_wrapped_df, { adm_level: 1, allow_state_ids: khi_plus_sov });
      }
      for (let [raw_nm, cg] of Object.entries(khi_geoms)) {
        let pair = khi_cfg[raw_nm];
        let slug = raw_nm.toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "");
        await sh.emitRecord(arg7_records, arg8_excluded, `SARAY_KHI_${slug}`, [{
          adm_level: 2, endonym: pair[1], geom: cg, name: pair[0], source: src_khi, t_end: sh.tsYmd(1924, 10, 27), t_start: sh.tsYmd(1750, 1, 1)
        }], arg6_wrapped_df, { adm_level: 2, allow_state_ids: khi_plus_sov });
      }
      for (let i = 0; i < (arg0_meta.khiva_early_yurts || []).length; i++) {
        let ky = arg0_meta.khiva_early_yurts[i];
        let parts = ky.members.map(function (m) { return khi_geoms[m]; }).filter(Boolean);
        if (parts.length === 0) continue;
        let kg = await sc.repairAndNormaliseGeom(await lib.uGeoms(parts));
        await sh.emitRecord(arg7_records, arg8_excluded, `SARAY_KHI_EARLY_${ky.key}`, [{
          adm_level: 1, endonym: ky.endonym, geom: kg, name: ky.name, source: src_khi, t_end: sh.tsYmd(1750, 1, 1), t_start: sh.tsYmd(1512, 1, 1)
        }], arg6_wrapped_df, { adm_level: 1, allow_state_ids: khi_allow });
      }

      // 3. Kazakh Juzes (1520..1867)
      let ohm = lib.loadJson(path.join(sh.SARAY_RAW, "_shared", "subadmin", "ohm_cache", "ohm_saray_polygons.geojson"));
      let ohm_tkm = null;
      for (let i = 0; i < (ohm.features || []).length; i++) {
        let ft = ohm.features[i];
        if (Math.trunc((ft.properties || {}).ohm_id !== undefined ? ft.properties.ohm_id : -1) === 2958072) {
          ohm_tkm = await sc.repairAndNormaliseGeom(ft.geometry);
          break;
        }
      }
      let src_juz = sc.cleanSourceString(arg0_meta.sources.kazakh_juz);
      let juz_gj = lib.loadJson(path.join(sh.SARAY_RAW, "_shared", "subadmin", "georef", "traced_kazakh_juzes_svg.geojson"));
      let juz_cfg = arg0_meta.kazakh_juzes;
      let juz_svg = {};
      for (let i = 0; i < (juz_gj.features || []).length; i++) {
        let ft = juz_gj.features[i];
        let raw_nm = ft.properties.name;
        if (juz_cfg[raw_nm]) {
          let g_s = await sh.clipToDomain(ft.geometry, arg2_saray_land, 0.05);
          if (g_s) juz_svg[raw_nm] = g_s;
        }
      }
      let df_kaz_1800 = await sh.polityUnionAt(arg5_df_idx, new Set([4125]), 1800);
      let south_oasis_excl = await lib.uGeoms(Object.values(khi_geoms).concat(Object.values(buk_geoms), kok_all_geoms, ohm_tkm ? [ohm_tkm] : []));
      let juz_geoms = {};
      if (df_kaz_1800) {
        let kaz_full = await sh.clipToDomain(await lib.diffGeom(df_kaz_1800, south_oasis_excl), arg2_saray_land, 0.1);
        let kaz_rim = await lib.diffGeom(arg2_saray_land, await GeosFramework.buffer(arg2_saray_land, -0.48));
        let kaz_north_rim = await lib.clipGeom(
          await lib.diffGeom(arg2_saray_land, await GeosFramework.buffer(arg2_saray_land, -1.15)),
          GeosFramework.makeBox(68.0, 49.0, 88.0, 56.0)
        );
        let kaz_ne_scallop = await lib.uGeoms([
          await sh.curvedPoly([[76.42, 53.96], [77.68, 53.33], [78.10, 53.75], [76.75, 54.40], [76.42, 53.96]], 0.07, 0.14),
          await sh.curvedPoly([[78.40, 52.62], [79.48, 51.42], [79.95, 51.75], [78.85, 52.95], [78.40, 52.62]], 0.07, 0.14)
        ]);
        let west_kaz_half = await sh.curvedPoly([[50.0, 39.0], [50.0, 47.0], [63.4, 47.0], [64.1, 45.2], [62.8, 43.2], [62.2, 41.0], [50.0, 39.0]], 0.05, 0.30);
        let senior_kaz_env = await sh.curvedPoly([[58.0, 40.2], [58.5, 47.4], [71.5, 47.1], [79.0, 47.6], [88.5, 47.2], [88.5, 40.2], [58.0, 40.2]], 0.06, 0.30);
        let middle_kaz_env = await sh.curvedPoly([[58.0, 47.4], [58.0, 56.5], [88.5, 56.5], [88.5, 47.2], [79.0, 47.6], [71.5, 47.1], [58.0, 47.4]], 0.06, 0.30);
        if (kaz_full) {
          let u_svg_main = await lib.uGeoms(Object.entries(juz_svg).filter(function (e) { return e[0] !== "Bukey Horde (Inner Horde)"; }).map(function (e) { return e[1]; }));
          let rem_steppe = await sh.clipToDomain(await lib.diffGeom(kaz_full, u_svg_main), arg2_saray_land, 0.05);
          for (let [raw_nm, g_s] of Object.entries(juz_svg)) {
            if (raw_nm === "Bukey Horde (Inner Horde)") {
              juz_geoms[raw_nm] = g_s;
              continue;
            }
            let cg = g_s;
            if (raw_nm === "Junior Jüz (Kishi Jüz)" && rem_steppe) {
              let ext_w = await sh.clipToDomain(await lib.clipGeom(rem_steppe, west_kaz_half), arg2_saray_land, 0.05);
              if (ext_w) cg = await sc.repairAndNormaliseGeom(await lib.uGeoms([cg, ext_w]));
            } else if (raw_nm === "Senior Jüz (Uly Jüz)" && rem_steppe) {
              let ext_e = await sh.clipToDomain(await lib.clipGeom(await lib.diffGeom(rem_steppe, west_kaz_half), senior_kaz_env), arg2_saray_land, 0.05);
              if (ext_e) cg = await sc.repairAndNormaliseGeom(await lib.uGeoms([cg, ext_e]));
            } else if (raw_nm === "Middle Jüz (Orta Jüz)" && rem_steppe) {
              let ext_n = await sh.clipToDomain(await lib.clipGeom(await lib.diffGeom(rem_steppe, west_kaz_half), middle_kaz_env), arg2_saray_land, 0.05);
              if (ext_n) cg = await sc.repairAndNormaliseGeom(await lib.uGeoms([cg, ext_n]));
            }
            cg = await lib.uGeoms([cg, await lib.clipGeom(await GeosFramework.buffer(cg, 0.48), kaz_rim), await lib.clipGeom(await GeosFramework.buffer(cg, 1.15), kaz_north_rim)].filter(Boolean));
            if (kaz_ne_scallop && cg) cg = await lib.diffGeom(cg, kaz_ne_scallop);
            if (raw_nm === "Senior Jüz (Uly Jüz)" && cg) {
              let chu_trim = await sh.curvedPoly([[73.8, 43.55], [74.35, 43.32], [74.88, 43.78], [75.40, 43.34], [75.95, 43.60], [75.95, 42.7], [73.8, 42.7], [73.8, 43.55]], 0.14, 0.14);
              cg = await lib.diffGeom(cg, chu_trim);
            }
            cg = await sh.stripSlivers(await sh.clipToDomain(await lib.diffGeom(cg, south_oasis_excl), arg2_saray_land, 0.05), 0.15);
            if (cg) juz_geoms[raw_nm] = cg;
          }
        }
      } else {
        juz_geoms = Object.assign({}, juz_svg);
      }

      let bukey_g = juz_geoms["Bukey Horde (Inner Horde)"];
      for (let [raw_nm, cg] of Object.entries(juz_geoms)) {
        let cfg = juz_cfg[raw_nm];
        if (!cfg) continue;
        let slug = raw_nm.toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "");
        let ivs = [];
        if (raw_nm === "Junior Jüz (Kishi Jüz)" && bukey_g) {
          let jr_post = (await sh.clipToDomain(await lib.diffGeom(cg, bukey_g), arg2_saray_land, 0.05)) || cg;
          ivs = [
            { adm_level: 1, endonym: cfg.endonym, geom: cg, name: cfg.name, source: src_juz, t_end: sh.tsYmd(1801, 3, 11), t_start: sh.tsYmd(cfg.start[0], cfg.start[1], cfg.start[2]) },
            { adm_level: 1, endonym: cfg.endonym, geom: jr_post, name: cfg.name, source: src_juz, t_end: sh.tsYmd(cfg.end[0], cfg.end[1], cfg.end[2]), t_start: sh.tsYmd(1801, 3, 11) }
          ];
        } else {
          ivs = [{ adm_level: 1, endonym: cfg.endonym, geom: cg, name: cfg.name, source: src_juz, t_end: sh.tsYmd(cfg.end[0], cfg.end[1], cfg.end[2]), t_start: sh.tsYmd(cfg.start[0], cfg.start[1], cfg.start[2]) }];
        }
        await sh.emitRecord(arg7_records, arg8_excluded, `SARAY_JUZ_${slug}`, ivs, arg6_wrapped_df, { adm_level: 1, allow_state_ids: juz_allow });
      }

      // 4. Afghanistan Durrani & 1863 Vilayets
      let src_dur = sc.cleanSourceString(arg0_meta.sources.durrani);
      let src_afg63 = sc.cleanSourceString(arg0_meta.sources.afg_1863);
      let afg_dom = arg3_c_geoms.Afghanistan;
      let afg63_raw_map = await sh.loadAfg63Clean(afg_dom);
      let afg63_cfg = arg0_meta.afg_1863_vilayets;
      let chahar_names = new Set(["Maimana Khanate", "Andkhui Khanate", "Sheberghan Khanate", "Sar-i Pul Khanate"]);
      let ts_1878 = sh.tsYmd(1878, 1, 1);
      for (let [raw_nm, cg] of Object.entries(afg63_raw_map)) {
        if (!afg63_cfg[raw_nm] || !cg) continue;
        let pair = afg63_cfg[raw_nm];
        let slug = raw_nm.toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "");
        let ivs = [];
        if (chahar_names.has(raw_nm)) {
          ivs = [{ adm_level: 1, endonym: pair[1], geom: cg, name: pair[0], source: src_afg63, t_end: ts_1878, t_start: sh.tsYmd(1855, 1, 1) }];
        } else if (raw_nm === "Afghan Turkestan") {
          let cw_parts = [cg].concat(Array.from(chahar_names).map(function (cn) { return afg63_raw_map[cn]; }).filter(Boolean));
          let cw_merged = await sc.repairAndNormaliseGeom(await lib.uGeoms(cw_parts));
          ivs = [
            { adm_level: 1, endonym: pair[1], geom: cg, name: pair[0], source: src_afg63, t_end: ts_1878, t_start: sh.tsYmd(1855, 1, 1) },
            { adm_level: 1, endonym: pair[1], geom: cw_merged || cg, name: pair[0], source: src_afg63, t_end: sh.tsYmd(1940, 1, 1), t_start: ts_1878 }
          ];
        } else {
          ivs = [{ adm_level: 1, endonym: pair[1], geom: cg, name: pair[0], source: src_afg63, t_end: sh.tsYmd(1940, 1, 1), t_start: sh.tsYmd(1855, 1, 1) }];
        }
        await sh.emitRecord(arg7_records, arg8_excluded, `SARAY_AFG63_${slug}`, ivs, arg6_wrapped_df, { adm_level: 1, allow_state_ids: afg_allow });
      }

      let balkh_parts = ["Afghan Turkestan", "Badakhshan", "Maimana Khanate", "Andkhui Khanate", "Sheberghan Khanate", "Sar-i Pul Khanate"].map(function (m) { return afg63_raw_map[m]; }).filter(Boolean);
      if (balkh_parts.length > 0 && buk_1650) {
        let bbg = await sh.stripSlivers(await sh.clipToDomain(await lib.uGeoms(balkh_parts), await sh.clipToDomain(buk_1650, afg_dom), 0.05), 0.1);
        if (bbg) {
          await sh.emitRecord(arg7_records, arg8_excluded, "SARAY_BUK_EARLY_balkh_badakhshan", [{
            adm_level: 1, endonym: "ولایت بلخ و بدخشان", geom: bbg, name: "Balkh and Badakhshan Wilayat (Bukhara)", source: src_buk, t_end: sh.tsYmd(1737, 1, 1), t_start: sh.tsYmd(1507, 1, 1)
          }], arg6_wrapped_df, { adm_level: 1, allow_state_ids: buk_early_allow });
        }
      }

      // 5. Turkmen Desert & Kopet Dag Yurti
      let src_steppe = sc.cleanSourceString(arg0_meta.sources.steppe);
      let tkm_karakum_arc = await sh.curvedPoly([[51.0, 35.0], [51.0, 42.6], [56.5, 42.6], [61.2, 42.0], [65.6, 39.2], [65.6, 35.0], [51.0, 35.0]], 0.06, 0.30);
      let tkm_base = await lib.uGeoms([ohm_tkm, await lib.clipGeom(arg2_saray_land, tkm_karakum_arc)].filter(Boolean));
      let tkm_excl_merv = await lib.uGeoms(
        Object.values(khi_geoms).concat(Object.values(buk_geoms), Object.values(juz_geoms),
          ["Harat", "Marw al-Shahijan", "Jurjan", "Naysabur"].map(function (k) { return arg4_prov_geoms[k]; }).filter(Boolean))
      );
      let tkm_excl_no_merv = await lib.uGeoms(
        Object.values(khi_geoms).concat(Object.values(buk_geoms), Object.values(juz_geoms),
          ["Harat", "Jurjan", "Naysabur"].map(function (k) { return arg4_prov_geoms[k]; }).filter(Boolean),
          ["Herat Vilayet", "Afghan Turkestan"].map(function (k) { return afg63_raw_map[k]; }).filter(Boolean))
      );
      let yomud_poly = await sh.curvedPoly([[49.0, 35.0], [49.0, 46.0], [56.4, 46.0], [55.7, 42.5], [56.2, 40.0], [56.8, 37.5], [56.8, 35.0], [49.0, 35.0]], 0.05, 0.30);
      let akhal_poly = await sh.curvedPoly([[56.0, 35.0], [56.0, 39.25], [58.2, 38.95], [60.6, 38.15], [60.6, 35.0], [56.0, 35.0]], 0.05, 0.30);
      let tkm_zone_masks = {
        karakum_pre1748: await lib.diffGeom(await lib.diffGeom(tkm_base, yomud_poly), akhal_poly),
        merv_karakum: await lib.diffGeom(await lib.diffGeom(await lib.uGeoms(arg4_prov_geoms["Marw al-Shahijan"] ? [tkm_base, arg4_prov_geoms["Marw al-Shahijan"]] : [tkm_base]), yomud_poly), akhal_poly),
        teke_ahal: await lib.diffGeom(await lib.clipGeom(tkm_base, akhal_poly), yomud_poly),
        yomud_balkan: await lib.clipGeom(tkm_base, yomud_poly)
      };
      for (let i = 0; i < (arg0_meta.turkmen_yurts || []).length; i++) {
        let ty = arg0_meta.turkmen_yurts[i];
        let z_g = tkm_zone_masks[ty.key];
        if (!z_g) continue;
        let excl_u = (ty.key === "karakum_pre1748") ? tkm_excl_merv : tkm_excl_no_merv;
        let yg = await sh.stripSlivers(await sh.clipToDomain(await lib.diffGeom(z_g, excl_u), arg2_saray_land, 0.1), 0.20);
        if (yg) {
          await sh.emitRecord(arg7_records, arg8_excluded, `SARAY_TKM_YURT_${ty.key}`, [{
            adm_level: 1, endonym: ty.endonym, geom: yg, name: ty.name, source: src_steppe, t_end: sh.tsYmd(ty.end[0], ty.end[1], ty.end[2]), t_start: sh.tsYmd(ty.start[0], ty.start[1], ty.start[2])
          }], arg6_wrapped_df, { adm_level: 1, allow_state_ids: new Set(ty.allow_sids) });
        }
      }

      // 5b. Kara-Kyrgyz & Kyzylkum
      let kgz_excl = await lib.uGeoms(kok_all_geoms.concat(Object.values(buk_geoms), arg4_prov_geoms.Farghana ? [arg4_prov_geoms.Farghana] : [], Object.values(juz_geoms)));
      let ts_physio_1520 = await sh.curvedPoly([[69.4, 39.8], [69.5, 43.9], [71.5, 43.6], [73.4, 44.3], [75.4, 44.1], [77.5, 44.3], [79.3, 43.6], [80.8, 43.9], [80.5, 39.4], [75.8, 39.2], [72.5, 39.3], [69.4, 39.8]], 0.22, 0.14);
      let tianshan_1520 = await sh.stripSlivers(await sh.clipToDomain(await lib.diffGeom(ts_physio_1520, kgz_excl), arg2_saray_land, 0.1), 0.20);
      for (let i = 0; i < (arg0_meta.tianshan_kyrgyz_eras || []).length; i++) {
        let ke = arg0_meta.tianshan_kyrgyz_eras[i];
        if (ke.start[0] < 1520 || !tianshan_1520) continue;
        await sh.emitRecord(arg7_records, arg8_excluded, `SARAY_TS_KGZ_${ke.key}`, [{
          adm_level: 1, endonym: ke.endonym, geom: tianshan_1520, name: ke.name, source: src_steppe, t_end: sh.tsYmd(ke.end[0], ke.end[1], ke.end[2]), t_start: sh.tsYmd(ke.start[0], ke.start[1], ke.start[2])
        }], arg6_wrapped_df, { adm_level: 1, allow_state_ids: new Set(ke.allow_sids) });
      }

      let kyz_excl = await lib.uGeoms(
        Object.values(khi_geoms).concat(Object.values(buk_geoms), kok_all_geoms, Object.values(juz_geoms), [tkm_base],
          ["Bukhara", "Samarqand", "Ushrusana"].map(function (k) { return arg4_prov_geoms[k]; }).filter(Boolean))
      );
      let kyz_env = await sh.curvedPoly([[60.2, 39.6], [60.6, 44.8], [65.0, 45.5], [69.6, 44.2], [69.6, 39.6], [60.2, 39.6]], 0.14, 0.22);
      let kyz_dom = await sh.stripSlivers(await sh.clipToDomain(await lib.diffGeom(await lib.clipGeom(arg2_saray_land, kyz_env), kyz_excl), arg2_saray_land, 0.1), 0.20);
      for (let i = 0; i < (arg0_meta.kyzylkum_steppe_zones || []).length; i++) {
        let kz = arg0_meta.kyzylkum_steppe_zones[i];
        if (!kyz_dom) continue;
        await sh.emitRecord(arg7_records, arg8_excluded, `SARAY_KZK_${kz.key}`, [{
          adm_level: 1, endonym: kz.endonym, geom: kyz_dom, name: kz.name, source: src_buk, t_end: sh.tsYmd(kz.end[0], kz.end[1], kz.end[2]), t_start: sh.tsYmd(kz.start[0], kz.start[1], kz.start[2])
        }], arg6_wrapped_df, { adm_level: 1, allow_state_ids: new Set(kz.allow_sids) });
      }

      // 5c. Kabulistan & Durrani
      let kabul_1863 = afg63_raw_map["Kabul Vilayet"];
      let mughal_1650_g = await sh.polityUnionAt(arg5_df_idx, new Set([4385]), 1650);
      if (kabul_1863) {
        let k_rem = mughal_1650_g ? (await lib.diffGeom(kabul_1863, mughal_1650_g)) : kabul_1863;
        k_rem = await sh.stripSlivers(await sh.clipToDomain(k_rem, afg_dom, 0.1), 0.15);
        if (k_rem) {
          await sh.emitRecord(arg7_records, arg8_excluded, "SARAY_AFG_EARLY_kabulistan", [{
            adm_level: 1, endonym: "کابلستان و غزنی", geom: k_rem, name: "Kabulistan and Ghazni Frontier", source: src_dur, t_end: sh.tsYmd(1748, 1, 1), t_start: sh.tsYmd(1595, 1, 1)
          }], arg6_wrapped_df, { adm_level: 1, allow_state_ids: new Set([4235, 4385, 4281, 5286, 5325]) });
        }
      }
      let dur_allow = new Set(allow_cfg.AFG_all.concat([5525, 4235]));
      for (let i = 0; i < (arg0_meta.durrani_vilayets || []).length; i++) {
        let dv = arg0_meta.durrani_vilayets[i];
        let parts = dv.members.map(function (m) { return afg63_raw_map[m]; }).filter(Boolean);
        if (parts.length === 0) continue;
        let dg = await sh.clipToDomain(await lib.uGeoms(parts), afg_dom, 0.05);
        if (dg) {
          await sh.emitRecord(arg7_records, arg8_excluded, `SARAY_DUR_${dv.key}`, [{
            adm_level: 1, endonym: dv.endonym, geom: dg, name: dv.name, source: src_dur, t_end: sh.tsYmd(1855, 1, 1), t_start: sh.tsYmd(1748, 1, 1)
          }], arg6_wrapped_df, { adm_level: 1, allow_state_ids: (dv.key === "balkh_turkestan") ? dur_allow : afg_allow });
        }
      }

      // 6. Afghan Turkestan 19c Uzbek Khanates
      let turk_gj = lib.loadJson(path.join(sh.SARAY_RAW, "_shared", "subadmin", "georef", "afghan_turkestan_khanates_19c", "traced_afghan_turkestan_khanates_19c.geojson"));
      let turk_cfg = arg0_meta.afg_turkestan_khanates;
      let turk_allow = new Set(allow_cfg.AFG_all.concat([5525]));
      let turk_taken = null;
      for (let i = 0; i < (turk_gj.features || []).length; i++) {
        let ft = turk_gj.features[i];
        let raw_nm = ft.properties.name;
        let cfg = turk_cfg[raw_nm];
        if (!cfg) continue;
        let cg = await sh.clipToDomain(ft.geometry, afg_dom, 0.02);
        if (cg && buk_unified_g) cg = await sh.clipToDomain(await lib.diffGeom(cg, buk_unified_g), afg_dom, 0.02);
        if (cg && turk_taken) cg = await sh.clipToDomain(await lib.diffGeom(cg, turk_taken), afg_dom, 0.02);
        if (!cg) continue;
        turk_taken = turk_taken ? (await sc.repairAndNormaliseGeom(await lib.uGeoms([turk_taken, cg]))) : cg;
        let slug = raw_nm.toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "");
        await sh.emitRecord(arg7_records, arg8_excluded, `SARAY_AFGTURK_${slug}`, [{
          adm_level: 2, endonym: cfg.endonym, geom: cg, name: cfg.name, source: src_afg63, t_end: ts_1878, t_start: sh.tsYmd(1824, 1, 1)
        }], arg6_wrapped_df, { adm_level: 2, allow_state_ids: turk_allow });
      }

      //Return statement
      return sc.repairAndNormaliseGeom(await lib.uGeoms(Object.values(khi_geoms).concat(Object.values(buk_geoms))));
    }
  };

  module.exports = saray_khanates_emp;
}
