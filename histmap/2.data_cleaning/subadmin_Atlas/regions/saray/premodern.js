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
  let saray_premodern = {
    /**
     * Extracts Achaemenid (-549..-330), Maurya (-300..-185), Hellenistic (-330..1), and Kushan/Sasanian (1..651).
     * @alias saray_premodern.extractClassicalAndSatrapies
     */
    async extractClassicalAndSatrapies (arg0_meta, arg1_saray_union, arg2_df_idx, arg3_wrapped_df, arg4_records, arg5_excluded) {
      let sat_cfg = arg0_meta.achaemenid_satrapies;
      let src_ach = sc.cleanSourceString(arg0_meta.sources.achaemenid);
      let src_cls = sc.cleanSourceString(arg0_meta.sources.classical);
      let src_mau = sc.cleanSourceString(arg0_meta.sources.maurya);

      let gj = lib.loadJson(path.join(sh.SARAY_RAW, "_shared", "subadmin", "georef", "achaemenid_satrapies_svg", "traced_achaemenid_satrapies_svg.geojson"));
      let maurya_geom = await sh.polityUnionAt(arg2_df_idx, new Set([1371]), -250);
      let sat_geoms = {};
      for (let i = 0; i < (gj.features || []).length; i++) {
        let ft = gj.features[i];
        let raw_nm = ft.properties.name;
        let g = await sc.repairAndNormaliseGeom(ft.geometry);
        let cg = await sh.clipToDomain(g, arg1_saray_union, raw_nm === "Parthia" ? 0.0005 : 0.01);
        if (cg) sat_geoms[raw_nm] = cg;
      }

      let mau_parts = ["Arachosia", "Gandara", "Ariaspae"].filter(function (k) { return Boolean(sat_geoms[k]); }).map(function (k) { return sat_geoms[k]; });
      if (mau_parts.length > 0 && maurya_geom) {
        let ug = await sh.clipToDomain(await lib.uGeoms(mau_parts), maurya_geom, 0.05);
        if (ug) {
          await sh.emitRecord(arg4_records, arg5_excluded, "SARAY_MAU_UTTARAPATHA", [{
            adm_level: 1,
            endonym: "उत्तरापथ",
            geom: ug,
            name: "Uttarapatha (Mauryan Western Provinces)",
            source: src_mau,
            state_id_override: 1371,
            t_end: sh.tsYmd(-185, 1, 1),
            t_start: sh.tsYmd(-300, 1, 1)
          }], arg3_wrapped_df, { adm_level: 1, crk: "maurya_uttarapatha" });
        }
      }

      for (let [raw_nm, cg] of Object.entries(sat_geoms)) {
        let cfg = sat_cfg[raw_nm];
        if (!cfg) continue;
        let uid_slug = raw_nm.toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "");
        await sh.emitRecord(arg4_records, arg5_excluded, `SARAY_ACH_${uid_slug}`, [{
          adm_level: 1,
          endonym: cfg.endonym,
          geom: cg,
          name: cfg.name,
          source: src_ach,
          t_end: sh.tsYmd(-330, 1, 1),
          t_start: sh.tsYmd(-549, 1, 1)
        }], arg3_wrapped_df, { adm_level: 1, crk: cfg.crk });

        let cls_ivs = [];
        if ((raw_nm === "Arachosia" || raw_nm === "Gandara") && maurya_geom) {
          let non_mau = await sh.clipToDomain(await lib.diffGeom(cg, maurya_geom), arg1_saray_union, 0.05);
          cls_ivs.push({ adm_level: 1, endonym: cfg.hellenistic_endonym, geom: cg, name: cfg.hellenistic_name, source: src_cls, t_end: sh.tsYmd(-300, 1, 1), t_start: sh.tsYmd(-330, 1, 1) });
          if (non_mau) {
            cls_ivs.push({ adm_level: 1, endonym: cfg.hellenistic_endonym, geom: non_mau, name: cfg.hellenistic_name, source: src_cls, t_end: sh.tsYmd(-185, 1, 1), t_start: sh.tsYmd(-300, 1, 1) });
          }
          cls_ivs.push({ adm_level: 1, endonym: cfg.hellenistic_endonym, geom: cg, name: cfg.hellenistic_name, source: src_cls, t_end: sh.tsYmd(1, 1, 1), t_start: sh.tsYmd(-185, 1, 1) });
        } else {
          cls_ivs.push({ adm_level: 1, endonym: cfg.hellenistic_endonym, geom: cg, name: cfg.hellenistic_name, source: src_cls, t_end: sh.tsYmd(1, 1, 1), t_start: sh.tsYmd(-330, 1, 1) });
        }
        cls_ivs.push({ adm_level: 1, endonym: cfg.sasanian_endonym, geom: cg, name: cfg.sasanian_name, source: src_cls, t_end: sh.tsYmd(651, 1, 1), t_start: sh.tsYmd(1, 1, 1) });
        await sh.emitRecord(arg4_records, arg5_excluded, `SARAY_CLS_${uid_slug}`, cls_ivs, arg3_wrapped_df, { adm_level: 1 });
      }
    },

    /**
     * Extracts Islamic Mashriq (651..1220), Mongol (1220..1370), Timurid (1370..1507), and Safavid/Mughal/Afsharid.
     * @alias saray_premodern.extractMuqaddasiAndEarlyModern
     */
    async extractMuqaddasiAndEarlyModern (arg0_meta, arg1_saray_land, arg2_df_idx, arg3_wrapped_df, arg4_records, arg5_excluded) {
      let muq_cfg = arg0_meta.muqaddasi_provinces;
      let src_muq = sc.cleanSourceString(arg0_meta.sources.muqaddasi);
      let src_tm = sc.cleanSourceString(arg0_meta.sources.mongol_timurid);
      let src_mug = sc.cleanSourceString(arg0_meta.sources.mughal);
      let src_saf = sc.cleanSourceString(arg0_meta.sources.safavid);

      let gj = lib.loadJson(path.join(sh.SARAY_RAW, "_shared", "subadmin", "georef", "al_muqaddasi_mashriq_svg", "traced_al_muqaddasi_mashriq_svg.geojson"));
      let prov_geoms = {};
      for (let i = 0; i < (gj.features || []).length; i++) {
        let ft = gj.features[i];
        let raw_nm = ft.properties.name;
        if (!muq_cfg[raw_nm]) continue;
        let cg = await sh.stripSlivers(await sh.clipToDomain(ft.geometry, arg1_saray_land, 0.05), 0.20);
        if (cg) prov_geoms[raw_nm] = cg;
      }

      prov_geoms = await sh.closeBasinGaps(prov_geoms, arg1_saray_land, 0.36, 8.0, 0.10);
      for (let k_nm of Object.keys(prov_geoms)) {
        let sg = await sh.softenStraightChords(prov_geoms[k_nm]);
        if (k_nm === "Jurjan" || k_nm === "Khwarazm") sg = (await sh.clipToDomain(sg, arg1_saray_land, 0.05)) || sg;
        if (sg) prov_geoms[k_nm] = sg;
      }
      prov_geoms = await sh.closeBasinGaps(prov_geoms, null, 0.12, 3.0, 0.10);

      for (let [raw_nm, cg] of Object.entries(prov_geoms)) {
        let cfg = muq_cfg[raw_nm];
        let slug = raw_nm.toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "");
        await sh.emitRecord(arg4_records, arg5_excluded, `SARAY_MUQ_${slug}`, [{
          adm_level: 1,
          endonym: cfg.caliphate[1],
          geom: cg,
          name: cfg.caliphate[0],
          source: src_muq,
          t_end: sh.tsYmd(1220, 1, 1),
          t_start: sh.tsYmd(651, 1, 1)
        }], arg3_wrapped_df, { adm_level: 1 });
      }

      for (let i = 0; i < (arg0_meta.mongol_wilayats || []).length; i++) {
        let mw = arg0_meta.mongol_wilayats[i];
        let parts = mw.members.map(function (m) { return prov_geoms[m]; }).filter(Boolean);
        if (parts.length === 0) continue;
        let mg = await sh.stripSlivers(await sc.repairAndNormaliseGeom(await lib.uGeoms(parts)), 0.20);
        if (!mg) continue;
        await sh.emitRecord(arg4_records, arg5_excluded, `SARAY_MONGOL_${mw.key}`, [{
          adm_level: 1,
          endonym: mw.endonym,
          geom: mg,
          name: mw.name,
          source: src_tm,
          t_end: sh.tsYmd(1370, 1, 1),
          t_start: sh.tsYmd(1220, 1, 1)
        }], arg3_wrapped_df, { adm_level: 1 });
      }

      for (let i = 0; i < (arg0_meta.timurid_wilayats || []).length; i++) {
        let tw = arg0_meta.timurid_wilayats[i];
        let parts = tw.members.map(function (m) { return prov_geoms[m]; }).filter(Boolean);
        if (parts.length === 0) continue;
        let tg = await sh.stripSlivers(await sc.repairAndNormaliseGeom(await lib.uGeoms(parts)), 0.20);
        if (!tg) continue;
        await sh.emitRecord(arg4_records, arg5_excluded, `SARAY_TIM_${tw.key}`, [{
          adm_level: 1,
          endonym: tw.endonym,
          geom: tg,
          name: tw.name,
          source: src_tm,
          t_end: sh.tsYmd(1507, 1, 1),
          t_start: sh.tsYmd(1370, 1, 1)
        }], arg3_wrapped_df, { adm_level: 1 });
      }

      let mughal_1650 = await sh.polityUnionAt(arg2_df_idx, new Set([4385]), 1650);
      let afg63_pre_map = await sh.loadAfg63Clean(arg1_saray_land);
      let kabul_parts = ["Ghaznin", "Bust", "Balkh"].map(function (k) { return prov_geoms[k]; }).filter(Boolean);
      if (afg63_pre_map["Kabul Vilayet"]) kabul_parts.push(afg63_pre_map["Kabul Vilayet"]);
      if (mughal_1650 && kabul_parts.length > 0) {
        let kg = await sh.stripSlivers(await sh.clipToDomain(await lib.uGeoms(kabul_parts), await sh.clipToDomain(mughal_1650, arg1_saray_land), 0.05), 0.1);
        if (kg) {
          await sh.emitRecord(arg4_records, arg5_excluded, "SARAY_MUG_SUBAH_KABUL", [{
            adm_level: 1,
            endonym: "صوبهٔ کابل",
            geom: kg,
            name: "Subah Kabul",
            source: src_mug,
            state_id_override: 4385,
            t_end: sh.tsYmd(1738, 1, 1),
            t_start: sh.tsYmd(1595, 1, 1)
          }], arg3_wrapped_df, { adm_level: 1, crk: "mughal_subah_kabul" });
        }
      }

      let saf_1650 = await sh.polityUnionAt(arg2_df_idx, new Set([4281]), 1650);
      let afsh_1740 = await sh.polityUnionAt(arg2_df_idx, new Set([5286]), 1740);
      let saf_saray = saf_1650 ? (await sh.clipToDomain(saf_1650, arg1_saray_land, 0.1)) : null;
      let khorasan_dom = await sh.clipToDomain(await lib.uGeoms([saf_1650, afsh_1740].filter(Boolean)), arg1_saray_land, 0.1);
      if (saf_saray) {
        let saf_specs = [
          ["herat", [prov_geoms.Harat, prov_geoms.Juzjan, afg63_pre_map["Herat Vilayet"]].filter(Boolean), "Herat Beglarbegi", "بیگلربیگی هرات"],
          ["merv", [prov_geoms["Marw al-Shahijan"]].filter(Boolean), "Merv Frontier Governorship", "حکومت مرو"],
          ["astarabad_akhal", [prov_geoms.Jurjan, prov_geoms.Naysabur].filter(Boolean), "Astarabad and Kopet Dag Frontier", "ولایت استرآباد و اتک"],
          ["sistan", [prov_geoms.Sijistan, afg63_pre_map.Sistan].filter(Boolean), "Sistan Frontier (Nimruz)", "ولایت سیستان"]
        ];
        for (let i = 0; i < saf_specs.length; i++) {
          let sp = saf_specs[i];
          if (sp[1].length === 0) continue;
          let sg = await sh.stripSlivers(await sh.clipToDomain(await lib.uGeoms(sp[1]), khorasan_dom || saf_saray, 0.1), 0.1);
          if (sg) {
            await sh.emitRecord(arg4_records, arg5_excluded, `SARAY_SAF_${sp[0]}`, [
              { adm_level: 1, endonym: sp[3], geom: sg, name: sp[2], source: src_saf, t_end: sh.tsYmd(1736, 1, 1), t_start: sh.tsYmd(1511, 1, 1) },
              { adm_level: 1, endonym: sp[3], geom: sg, name: sp[2].replace("Beglarbegi", "Wilayat (Afsharid)"), source: src_saf, t_end: sh.tsYmd(1748, 1, 1), t_start: sh.tsYmd(1736, 1, 1) }
            ], arg3_wrapped_df, { adm_level: 1, allow_state_ids: new Set([4281, 5286, 5179, 5325]) });
          }
        }
        if (prov_geoms.Bust) {
          let qg = await sh.stripSlivers(await sh.clipToDomain(prov_geoms.Bust, saf_saray, 0.1), 0.1);
          if (qg) {
            let qnd_ivs = [
              { adm_level: 1, endonym: "بیگلربیگی قندهار", geom: qg, name: "Qandahar Beglarbegi", source: src_saf, state_id_override: 4281, t_end: sh.tsYmd(1595, 1, 1), t_start: sh.tsYmd(1558, 1, 1) },
              { adm_level: 1, endonym: "سرکار قندهار", geom: qg, name: "Qandahar Sarkar (Mughal)", source: src_mug, state_id_override: 4385, t_end: sh.tsYmd(1622, 1, 1), t_start: sh.tsYmd(1595, 1, 1) },
              { adm_level: 1, endonym: "بیگلربیگی قندهار", geom: qg, name: "Qandahar Beglarbegi", source: src_saf, state_id_override: 4281, t_end: sh.tsYmd(1638, 1, 1), t_start: sh.tsYmd(1622, 1, 1) },
              { adm_level: 1, endonym: "سرکار قندهار", geom: qg, name: "Qandahar Sarkar (Mughal)", source: src_mug, state_id_override: 4385, t_end: sh.tsYmd(1649, 1, 1), t_start: sh.tsYmd(1638, 1, 1) },
              { adm_level: 1, endonym: "بیگلربیگی قندهار", geom: qg, name: "Qandahar Beglarbegi", source: src_saf, state_id_override: 4281, t_end: sh.tsYmd(1709, 1, 1), t_start: sh.tsYmd(1649, 1, 1) },
              { adm_level: 1, endonym: "ولایت قندهار", geom: qg, name: "Kandahar Wilayat (Hotak)", source: src_saf, state_id_override: 5179, t_end: sh.tsYmd(1738, 1, 1), t_start: sh.tsYmd(1709, 1, 1) },
              { adm_level: 1, endonym: "ولایت قندهار", geom: qg, name: "Kandahar Wilayat (Afsharid)", source: src_saf, state_id_override: 5286, t_end: sh.tsYmd(1748, 1, 1), t_start: sh.tsYmd(1738, 1, 1) }
            ];
            await sh.emitRecord(arg4_records, arg5_excluded, "SARAY_SAF_qandahar", qnd_ivs, arg3_wrapped_df, { adm_level: 1 });
          }
        }
      }
      //Return statement
      return prov_geoms;
    },

    /**
     * Extracts 900..1520 Steppe polities from Tier-1 Seshat, OHM, and DefactoIndex.
     * @alias saray_premodern.extractSteppe1000_1520
     */
    async extractSteppe1000_1520 (arg0_meta, arg1_saray_land, arg2_c_geoms, arg3_prov_geoms, arg4_df_idx, arg5_wrapped_df, arg6_records, arg7_excluded) {
      let src_steppe = sc.cleanSourceString(arg0_meta.sources.steppe);
      let seshat_recs = await this.loadSeshatSarayPolities();
      let ohm = lib.loadJson(path.join(sh.SARAY_RAW, "_shared", "subadmin", "ohm_cache", "ohm_saray_polygons.geojson"));
      let ohm_by_id = {};
      for (let i = 0; i < (ohm.features || []).length; i++) {
        let ft = ohm.features[i];
        let pr = ft.properties || {};
        if (pr.ohm_id !== undefined) ohm_by_id[Math.trunc(pr.ohm_id)] = await sc.repairAndNormaliseGeom(ft.geometry);
      }

      let oasis_names = ["Khwarazm", "Isbijab", "Al-Shash", "Farghana", "Bukhara", "Samarqand", "Ushrusana", "Marw al-Shahijan", "Jurjan", "Naysabur", "Harat", "Juzjan"];
      let oasis_parts = oasis_names.filter(function (k) { return Boolean(arg3_prov_geoms[k]); }).map(function (k) { return arg3_prov_geoms[k]; });
      let oasis_u = oasis_parts.length > 0 ? (await lib.uGeoms(oasis_parts)) : null;

      let mugojar_west_pts = [[44.5, 40.5], [44.5, 56.5]];
      for (let i_y = 0; i_y < 48; i_y++) {
        let lat = 56.5 - (i_y/47.0)*16.0;
        let lon = 60.4 - 0.16*(52.0 - lat) + 0.45*Math.sin((lat - 44.0)*0.45);
        mugojar_west_pts.push([lon, lat]);
      }
      let mugojar_west = await sh.curvedPoly(mugojar_west_pts, 0.04, 0.30);

      let ural_emba_pts = [[44.5, 40.5], [44.5, 56.5]];
      for (let i_y = 0; i_y < 48; i_y++) {
        let lat = 56.5 - (i_y/47.0)*16.0;
        let lon = 56.8 + 0.18*(50.0 - lat) + 0.42*Math.sin((lat - 43.0)*0.48);
        ural_emba_pts.push([lon, lat]);
      }
      let ural_emba_west = await sh.curvedPoly(ural_emba_pts, 0.04, 0.30);

      let jetisu_pts = [];
      for (let i_y = 0; i_y < 18; i_y++) {
        let lat = 45.2 - (i_y/17.0)*6.0;
        let lon = 67.2 + 0.45*Math.sin((lat - 39.2)*0.85);
        jetisu_pts.push([lon, lat]);
      }
      for (let i_x = 1; i_x < 36; i_x++) {
        let lon = 67.2 + (i_x/35.0)*20.8;
        let lat = 39.15 + 0.28*Math.sin((lon - 67.2)*0.48);
        jetisu_pts.push([lon, lat]);
      }
      jetisu_pts.push([88.5, 47.0]);
      for (let i_x = 44; i_x >= 0; i_x--) {
        let lon = 67.2 + (i_x/44.0)*21.3;
        let lat = 45.2 + 0.55*Math.sin((lon - 68.0)*0.45) + 0.08*(lon - 68.0);
        jetisu_pts.push([lon, lat]);
      }
      let jetisu_poly = await sh.curvedPoly(jetisu_pts, 0.04, 0.30);

      let saray_rim = await lib.diffGeom(arg1_saray_land, await GeosFramework.buffer(arg1_saray_land, -0.48));
      let north_rim = await lib.clipGeom(
        await lib.diffGeom(arg1_saray_land, await GeosFramework.buffer(arg1_saray_land, -1.15)),
        GeosFramework.makeBox(68.0, 49.0, 88.0, 56.0)
      );
      let ne_scallop = await lib.uGeoms([
        await sh.curvedPoly([[76.42, 53.96], [77.68, 53.33], [78.10, 53.75], [76.75, 54.40], [76.42, 53.96]], 0.07, 0.14),
        await sh.curvedPoly([[78.40, 52.62], [79.48, 51.42], [79.95, 51.75], [78.85, 52.95], [78.40, 52.62]], 0.07, 0.14)
      ]);

      let clipSteppe = async function (g) {
        if (!g) return null;
        let g1 = await lib.clipGeom(await GeosFramework.buffer(g, 0.48), saray_rim);
        let g2 = await lib.clipGeom(await GeosFramework.buffer(g, 1.15), north_rim);
        let u = await lib.uGeoms([g, g1, g2].filter(Boolean));
        if (ne_scallop && u) u = await lib.diffGeom(u, ne_scallop);
        if (oasis_u && u) u = await lib.diffGeom(u, oasis_u);
        return sh.stripSlivers(await sh.clipToDomain(u, arg1_saray_land, 0.15), 0.25);
      };

      // Era 1: 900..1055
      let df_oghuz = await sh.polityUnionAt(arg4_df_idx, new Set([2031]), 1000);
      let ses_oghuz = await this.seshatPolityAt(seshat_recs, ["oghuz"], 1000);
      let df_kimek = await sh.polityUnionAt(arg4_df_idx, new Set([2024]), 1000);
      let ses_kimek = await this.seshatPolityAt(seshat_recs, ["kimek"], 1000);
      let df_qara10 = await sh.polityUnionAt(arg4_df_idx, new Set([2104]), 1000);
      let ses_qara10 = await this.seshatPolityAt(seshat_recs, ["kara-khanid"], 1000);
      let pool_10 = await lib.uGeoms([df_oghuz, ses_oghuz, df_kimek, ses_kimek, df_qara10, ses_qara10].filter(Boolean));
      let oghuz_wave = await sh.curvedPoly(
        [[46.0, 41.0], [46.0, 49.5], [51.5, 49.1], [55.0, 48.2], [58.5, 49.3], [62.0, 48.1], [65.5, 48.8], [66.8, 46.2], [66.5, 41.0], [46.0, 41.0]],
        0.24, 0.14
      );
      let g_10_w = await clipSteppe(await lib.clipGeom(await lib.uGeoms([df_oghuz, ses_oghuz].filter(Boolean)), oghuz_wave));
      let g_10_s_raw = await lib.clipGeom(await lib.uGeoms([df_qara10, ses_qara10].filter(Boolean)), jetisu_poly);
      if (g_10_w && g_10_s_raw) g_10_s_raw = await lib.diffGeom(g_10_s_raw, g_10_w);
      let g_10_s = await clipSteppe(g_10_s_raw);
      let g_10_e_raw = pool_10;
      for (let blk of [g_10_w, g_10_s]) {
        if (blk && g_10_e_raw) g_10_e_raw = await lib.diffGeom(g_10_e_raw, blk);
      }
      let g_10_e = await clipSteppe(g_10_e_raw);

      // Era 2: 1055..1220
      let df_cuman = await lib.uGeoms([await sh.polityUnionAt(arg4_df_idx, new Set([2432]), 1100), await sh.polityUnionAt(arg4_df_idx, new Set([2432]), 1200)].filter(Boolean));
      let ses_cuman = await lib.uGeoms([await this.seshatPolityAt(seshat_recs, ["kimek"], 1100), await this.seshatPolityAt(seshat_recs, ["cuman"], 1150)].filter(Boolean));
      let df_khw12 = await lib.uGeoms([await sh.polityUnionAt(arg4_df_idx, new Set([2891, 2031]), 1200), ohm_by_id[2790256]].filter(Boolean));
      let g_11_pool = await lib.uGeoms([df_cuman, ses_cuman, df_khw12].filter(Boolean));
      let g_11_w = await clipSteppe(await lib.clipGeom(g_11_pool, mugojar_west));
      let df_qara12 = await lib.uGeoms([
        await sh.polityUnionAt(arg4_df_idx, new Set([2564, 2686, 2813, 3054]), 1100),
        await sh.polityUnionAt(arg4_df_idx, new Set([2813, 3054]), 1200),
        ohm_by_id[2790240],
        await this.seshatPolityAt(seshat_recs, ["kara-khitan", "kara-khanid"], 1150)
      ].filter(Boolean));
      let g_11_s_raw = await lib.clipGeom(df_qara12, jetisu_poly);
      if (g_11_w && g_11_s_raw) g_11_s_raw = await lib.diffGeom(g_11_s_raw, g_11_w);
      let g_11_s = await clipSteppe(g_11_s_raw);
      let g_11_e_raw = await lib.diffGeom(await lib.uGeoms([g_11_pool, df_qara12].filter(Boolean)), mugojar_west);
      for (let blk of [g_11_w, g_11_s]) {
        if (blk && g_11_e_raw) g_11_e_raw = await lib.diffGeom(g_11_e_raw, blk);
      }
      let g_11_e = await clipSteppe(g_11_e_raw);

      // Era 3: 1220..1395
      let df_gh13 = await sh.polityUnionAt(arg4_df_idx, new Set([3452]), 1300);
      let ses_wh = await this.seshatPolityAt(seshat_recs, ["white horde"], 1370);
      let ses_bh = await this.seshatPolityAt(seshat_recs, ["blue horde", "golden horde"], 1370);
      let df_ch13 = await lib.uGeoms([await sh.polityUnionAt(arg4_df_idx, new Set([3447]), 1300), await this.seshatPolityAt(seshat_recs, ["chagatai"], 1300)].filter(Boolean));
      let g_13_s = await clipSteppe(await lib.clipGeom(df_ch13, jetisu_poly));
      let g_13_w = await clipSteppe(await lib.clipGeom(await lib.uGeoms([ses_bh, df_gh13].filter(Boolean)), ural_emba_west));
      let g_13_e_raw = await lib.diffGeom(await lib.uGeoms([ses_wh, df_gh13, df_ch13].filter(Boolean)), ural_emba_west);
      for (let blk of [g_13_s, g_13_w]) {
        if (blk && g_13_e_raw) g_13_e_raw = await lib.diffGeom(g_13_e_raw, blk);
      }
      let g_13_e = await clipSteppe(g_13_e_raw);

      // Era 4: 1395..1520
      let df_nog15 = await lib.uGeoms([await sh.polityUnionAt(arg4_df_idx, new Set([4077, 3452]), 1400), await sh.polityUnionAt(arg4_df_idx, new Set([4077, 3452]), 1500)].filter(Boolean));
      let g_15_w = await clipSteppe(await lib.uGeoms([ohm_by_id[2849493], df_nog15 ? (await lib.clipGeom(df_nog15, ural_emba_west)) : null].filter(Boolean)));
      let df_mog15 = await lib.uGeoms([await sh.polityUnionAt(arg4_df_idx, new Set([3740]), 1450), await this.seshatPolityAt(seshat_recs, ["moghulistan"], 1500)].filter(Boolean));
      let g_15_s = await clipSteppe(await lib.clipGeom(df_mog15, jetisu_poly));
      let df_kaz15 = await lib.uGeoms([
        ohm_by_id[2849533],
        await this.seshatPolityAt(seshat_recs, ["kazakh khanate"], 1500),
        await sh.polityUnionAt(arg4_df_idx, new Set([3452, 4020, 4125]), 1400),
        await sh.polityUnionAt(arg4_df_idx, new Set([4020, 4125, 4077]), 1500)
      ].filter(Boolean));
      let g_15_e_raw = df_kaz15;
      for (let blk of [g_15_w, g_15_s]) {
        if (blk && g_15_e_raw) g_15_e_raw = await lib.diffGeom(g_15_e_raw, blk);
      }
      let g_15_e = await clipSteppe(g_15_e_raw);

      let era_geoms = {
        steppe_10c_east: g_10_e, steppe_10c_south: g_10_s, steppe_10c_west: g_10_w,
        steppe_11c_east: g_11_e, steppe_11c_south: g_11_s, steppe_11c_west: g_11_w,
        steppe_13c_east: g_13_e, steppe_13c_south: g_13_s, steppe_13c_west: g_13_w,
        steppe_15c_east: g_15_e, steppe_15c_south: g_15_s, steppe_15c_west: g_15_w
      };
      let era_meta_map = {};
      for (let i = 0; i < (arg0_meta.steppe_eras || []).length; i++) era_meta_map[arg0_meta.steppe_eras[i].key] = arg0_meta.steppe_eras[i];
      for (let [ekey, wg] of Object.entries(era_geoms)) {
        let era = era_meta_map[ekey];
        if (!wg || !era) continue;
        await sh.emitRecord(arg6_records, arg7_excluded, `SARAY_STEPPE_${ekey}`, [{
          adm_level: 1,
          endonym: era.endonym,
          geom: wg,
          name: era.name,
          source: src_steppe,
          t_end: sh.tsYmd(era.end[0], era.end[1], era.end[2]),
          t_start: sh.tsYmd(era.start[0], era.start[1], era.start[2])
        }], arg5_wrapped_df, { adm_level: 1, allow_state_ids: new Set(era.allow_sids) });
      }

      let karakum_env = await sh.curvedPoly([[50.5, 36.2], [50.5, 42.8], [57.5, 44.2], [65.4, 44.6], [66.2, 41.2], [64.5, 38.2], [57.5, 36.4], [50.5, 36.2]], 0.06, 0.30);
      let karakum_raw = oasis_u ? (await sh.clipToDomain(await lib.diffGeom(await lib.clipGeom(arg1_saray_land, karakum_env), oasis_u), arg1_saray_land, 0.1)) : null;
      if (karakum_raw) {
        await sh.emitRecord(arg6_records, arg7_excluded, "SARAY_TKM_YURT_karakum_pre_1512", [{
          adm_level: 1,
          endonym: "قره‌قوم و قزل‌قوم",
          geom: karakum_raw,
          name: "Karakum and Kyzylkum Steppe (Pre-1512)",
          source: src_steppe,
          t_end: sh.tsYmd(1512, 1, 1),
          t_start: sh.tsYmd(900, 1, 1)
        }], arg5_wrapped_df, { adm_level: 1, allow_state_ids: new Set([2031, 2370, 2550, 2891, 3452, 3456, 3447, 3803, 4020, 4281]) });
      }

      let ts_all_geoms = ["Farghana", "Isbijab", "Al-Shash"].filter(function (k) { return Boolean(arg3_prov_geoms[k]); }).map(function (k) { return arg3_prov_geoms[k]; });
      let ts_physio = await sh.curvedPoly([[71.5, 40.2], [72.3, 42.6], [76.5, 43.55], [80.5, 43.4], [80.0, 39.8], [75.5, 39.3], [73.0, 39.5], [71.5, 40.2]], 0.14, 0.22);
      let tianshan_base = await sh.clipToDomain(ts_physio, arg1_saray_land, 0.1);
      if (tianshan_base && ts_all_geoms.length > 0) {
        tianshan_base = await sh.stripSlivers(await sh.clipToDomain(await lib.diffGeom(tianshan_base, await lib.uGeoms(ts_all_geoms)), arg1_saray_land, 0.1), 0.2);
      }
      for (let i = 0; i < (arg0_meta.tianshan_kyrgyz_eras || []).length; i++) {
        let ke = arg0_meta.tianshan_kyrgyz_eras[i];
        if (ke.start[0] >= 1520 || !tianshan_base) continue;
        await sh.emitRecord(arg6_records, arg7_excluded, `SARAY_TS_KGZ_${ke.key}`, [{
          adm_level: 1,
          endonym: ke.endonym,
          geom: tianshan_base,
          name: ke.name,
          source: src_steppe,
          t_end: sh.tsYmd(ke.end[0], ke.end[1], ke.end[2]),
          t_start: sh.tsYmd(ke.start[0], ke.start[1], ke.start[2])
        }], arg5_wrapped_df, { adm_level: 1, allow_state_ids: new Set(ke.allow_sids) });
      }
    },

    /**
     * Extracts Tang Western Turkic and Anxi/Beiting Protectorates (658..755).
     * @alias saray_premodern.extractTangProtectorates
     */
    async extractTangProtectorates (arg0_meta, arg1_saray_union, arg2_df_idx, arg3_wrapped_df, arg4_records, arg5_excluded) {
      let src = sc.cleanSourceString(arg0_meta.sources.tang);
      let tang_680 = await sh.polityUnionAt(arg2_df_idx, new Set([1920]), 680);
      if (!tang_680) return;
      let tang_domain = await sh.clipToDomain(tang_680, arg1_saray_union, 0.1);
      if (!tang_domain) return;

      let gj = lib.loadJson(path.join(sh.SARAY_RAW, "_shared", "subadmin", "georef", "tang_protectorates_660", "traced_tang_protectorates_660.geojson"));
      let tang_meta = {
        "Anxi Protectorate": ["Anxi Protectorate (Four Garrisons)", "安西都護府"],
        "Western Turkic Protectorates (Kunling, Mengchi, Sogdiana, and Tokharistan)": ["Kunling and Mengchi Protectorates (Western Turkic)", "崑陵・濛池都護府"]
      };
      for (let i = 0; i < (gj.features || []).length; i++) {
        let ft = gj.features[i];
        let raw_nm = ft.properties.name;
        if (!tang_meta[raw_nm]) continue;
        let cg = await sh.clipToDomain(ft.geometry, tang_domain, 0.2);
        if (!cg) continue;
        let slug = raw_nm.includes("Anxi") ? "anxi" : "kunling_mengchi";
        await sh.emitRecord(arg4_records, arg5_excluded, `SARAY_TANG_${slug}`, [{
          adm_level: 1,
          endonym: tang_meta[raw_nm][1],
          geom: cg,
          name: tang_meta[raw_nm][0],
          source: src,
          state_id_override: 1920,
          t_end: sh.tsYmd(755, 1, 1),
          t_start: sh.tsYmd(658, 1, 1)
        }], arg3_wrapped_df, { adm_level: 1 });
      }

      let hw_path = path.join(sh.JADE_RAW, "_shared", "subadmin", "raw_sources", "hartwell_0741_wgs84.geojson");
      if (fs.existsSync(hw_path)) {
        let hw = lib.loadJson(hw_path);
        for (let i = 0; i < (hw.features || []).length; i++) {
          let ft = hw.features[i];
          let raw_nm = (ft.properties || {}).name || "";
          if (raw_nm !== "Ting Zhou" && raw_nm !== "Anbei Daduhufu") continue;
          let cg = await sh.clipToDomain(ft.geometry, tang_domain, 0.2);
          if (!cg) continue;
          let nm = (raw_nm === "Ting Zhou") ? "Beiting Protectorate (Tingzhou)" : "Anbei Protectorate";
          let endo = (raw_nm === "Ting Zhou") ? "北庭都護府" : "安北都護府";
          let slug = (raw_nm === "Ting Zhou") ? "beiting" : "anbei";
          await sh.emitRecord(arg4_records, arg5_excluded, `SARAY_TANG_${slug}`, [{
            adm_level: 1,
            endonym: endo,
            geom: cg,
            name: nm,
            source: src,
            state_id_override: 1920,
            t_end: sh.tsYmd(755, 1, 1),
            t_start: sh.tsYmd(702, 1, 1)
          }], arg3_wrapped_df, { adm_level: 1 });
        }
      }
    },

    /**
     * Loads Tier-1 Seshat Global History Databank polygons intersecting SARAY across 800..1550 CE.
     * @alias saray_premodern.loadSeshatSarayPolities
     */
    async loadSeshatSarayPolities () {
      let seshat_dir = path.join(lib.SVEA_ROOT, "saves", ".cache", "atlas_seshat");
      let recs = [];
      if (!fs.existsSync(seshat_dir)) return recs;
      let sbox = GeosFramework.makeBox(46.0, 29.0, 88.0, 56.0);
      let target_tokens = [
        "oghuz", "kimek", "kara-khanid", "kara-khitan", "cuman",
        "white horde", "blue horde", "golden horde", "chagatai", "moghulistan", "kazakh khanate"
      ];
      let files = fs.readdirSync(seshat_dir).filter(function (f) { return f.startsWith("partition_") && f.endsWith(".ndjson"); }).sort();
      for (let fi = 0; fi < files.length; fi++) {
        let lines = fs.readFileSync(path.join(seshat_dir, files[fi]), "utf8").split(/\r?\n/);
        for (let li = 0; li < lines.length; li++) {
          let s = lines[li].trim().replace(/,+$/, "");
          if (!s || !s.startsWith("\"")) continue;
          let obj = null;
          try {
            obj = JSON.parse(`{${s}}`);
          } catch (e) {
            continue;
          }
          let rec = Object.values(obj)[0];
          let md = (rec && rec.metadata) ? rec.metadata : {};
          let desc = String(md.description || "");
          let m = /Simplified Polity:\s*([^\n]+)/.exec(desc);
          let nm = (m ? m[1].trim() : String(rec.id)).trim();
          let nl = nm.toLowerCase();
          if (!target_tokens.some(function (tok) { return nl.includes(tok); })) continue;
          let hist = rec.history || {};
          let snaps = [];
          for (let [k, arr] of Object.entries(hist)) {
            let yr_approx = Math.round(Number(k)/525960.0);
            if (Array.isArray(arr) && arr.length > 0) snaps.push([yr_approx, arr[arr.length - 1]]);
          }
          snaps.sort(function (a, b) { return a[0] - b[0]; });
          if (snaps.length === 0 || snaps[snaps.length - 1][0] < 800 || snaps[0][0] > 1550) continue;
          let clean_snaps = [];
          let has_hit = false;
          for (let si = 0; si < snaps.length; si++) {
            let sy = snaps[si][0];
            let gj = (snaps[si][1] && snaps[si][1].feature) ? snaps[si][1].feature.geometry : null;
            if (!gj) {
              clean_snaps.push([sy, null]);
            } else {
              let g = await sc.repairAndNormaliseGeom(gj);
              if (g && (await GeosFramework.intersects(g, sbox))) has_hit = true;
              clean_snaps.push([sy, g]);
            }
          }
          if (has_hit) recs.push([nm, clean_snaps]);
        }
      }
      //Return statement
      return recs;
    },

    /**
     * Returns union of Seshat polity polygons matching `arg1_name_substrs` active at `arg2_year`.
     * @alias saray_premodern.seshatPolityAt
     */
    async seshatPolityAt (arg0_seshat_recs, arg1_name_substrs, arg2_year) {
      let parts = [];
      for (let i = 0; i < arg0_seshat_recs.length; i++) {
        let nm = arg0_seshat_recs[i][0];
        let snaps = arg0_seshat_recs[i][1];
        let nl = nm.toLowerCase();
        if (!arg1_name_substrs.some(function (tok) { return nl.includes(tok); })) continue;
        let cur_g = null;
        for (let si = 0; si < snaps.length; si++) {
          if (snaps[si][0] <= arg2_year) cur_g = snaps[si][1];
          else break;
        }
        if (cur_g) parts.push(cur_g);
      }
      if (parts.length === 0) return null;
      //Return statement
      return sc.repairAndNormaliseGeom(await lib.uGeoms(parts));
    }
  };

  module.exports = saray_premodern;
}
