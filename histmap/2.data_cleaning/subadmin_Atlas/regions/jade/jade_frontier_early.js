//Import modules
let path = require("node:path");
let lib = require(path.join(__dirname, "..", "region_extractor_lib.js"));
let jl = require(path.join(__dirname, "jade_loaders.js"));
let ju = require(path.join(__dirname, "jade_utils.js"));

//Initialise constants
let GeosFramework = lib.GeosFramework;
let sc = lib.sc;
let ts = ju.ts;

//Initialise functions
{
  let pad2 = function (arg0_n) {
    //Return statement
    return String(arg0_n).padStart(2, "0");
  };

  let pad3 = function (arg0_n) {
    //Return statement
    return String(arg0_n).padStart(3, "0");
  };

  /**
   * Emits historical Steppe, Xinjiang, Manchuria & Tibet Triad units across -221..1755.
   * @alias jade_frontier_early.addFrontierEras
   *
   * @param {Object} arg0_ctx
   */
  let addFrontierEras = async function (arg0_ctx) {
    let ctx = arg0_ctx;
    let f_endo = ctx.meta.frontier_endonyms;
    let sp = ctx.steppe_pool;
    let tb = ctx.tibet_triad;
    let tb_endo = ctx.meta.tibet_triad_endonyms;
    let src_tq = sc.cleanSourceString([ctx.srcs.tan_qixiang, ctx.srcs.chgis_1911]);
    let src_tb = sc.cleanSourceString([ctx.srcs.hartwell, ctx.srcs.chgis_1820, ctx.srcs.chgis_1911]);

    let qin_326_full = await ctx.defactoUnion(ts(-210, 6, 1), [326]);
    let donghu_694 = await ctx.defactoUnion(ts(-221, 6, 1), [694]);
    let xiongnu_221 = await ctx.defactoUnion(ts(-221, 6, 1), [1419]);
    let buyeo_mask = await lib.uGeoms([
      xiongnu_221,
      await ctx.defactoUnion(ts(100, 6, 1), [1504]),
      await ctx.defactoUnion(ts(200, 6, 1), [1579])
    ]);

    let hexi_early = sp.hexi_oirat;
    if (hexi_early) {
      for (let mk of [sp.dzungar_basin, qin_326_full]) {
        if (mk) hexi_early = (await ju.safeDiff(hexi_early, mk)) || hexi_early;
      }
    }
    let ordos_early = sp.inner_w;
    if (ordos_early && qin_326_full) ordos_early = (await ju.safeDiff(ordos_early, qin_326_full)) || ordos_early;
    let donghu_early = sp.inner_e;
    if (donghu_early && qin_326_full) donghu_early = (await ju.safeDiff(donghu_early, qin_326_full)) || donghu_early;
    let steppe_221_clip = await lib.uGeoms([xiongnu_221, donghu_694]);

    let turkic_600 = await ctx.defactoUnion(ts(600, 6, 1), [1847]);
    let sui_600 = await ctx.defactoUnion(ts(600, 6, 1), [1883]);
    let tuyuhun_600 = await ctx.defactoUnion(ts(600, 6, 1), [1638]);
    let sui_plate_recs = await jl.loadTracedPlate("sui_610ce_svg");
    let sui_raw_600 = await lib.uGeoms(sui_plate_recs.map(function (r) { return r.geometry; }));
    let st_600_mask = await lib.uGeoms([turkic_600, sui_600]);

    let clip600 = async function (arg0_g, arg1_sub_sui) {
      if (!arg0_g || !st_600_mask) return arg0_g;
      let gc = await lib.clipGeom(arg0_g, st_600_mask);
      if (!gc) gc = arg0_g;
      if (arg1_sub_sui && sui_raw_600) {
        let gs = await ju.safeDiff(gc, sui_raw_600);
        if (gs && (await lib.approxKm2(gs)) >= 500.0) gc = gs;
      }
      //Return statement
      return ((await lib.approxKm2(gc)) >= 500.0) ? gc : arg0_g;
    };

    let hexi_600 = sp.hexi_oirat;
    if (hexi_600) {
      for (let mk of [sui_600, sui_raw_600, tuyuhun_600, sp.dzungar_basin, sp.turfan]) {
        if (mk) hexi_600 = (await ju.safeDiff(hexi_600, mk)) || hexi_600;
      }
    }
    let ordos_600 = sp.inner_w;
    if (ordos_600) {
      for (let mk of [sui_600, sui_raw_600]) {
        if (mk) ordos_600 = (await ju.safeDiff(ordos_600, mk)) || ordos_600;
      }
    }

    let steppe_600_specs = [
      ["turkic1_w", "First Turkic Western Wing (Tardush)", await clip600(sp.w_steppe, true)],
      ["turkic1_c", "First Turkic Royal Ordu (Otuken)", await clip600(sp.c_steppe, true)],
      ["turkic1_e", "First Turkic Eastern Wing (Tolis)", await clip600(sp.e_steppe, true)],
      ["hexi_600", "Hexi-Alxa Steppe", await clip600(hexi_600, true)],
      ["ordos_600", "Ordos & Yinshan Steppe", await clip600(ordos_600, true)],
      ["khitan_600", "Khitan & Kumo Xi (Xiliao)", await clip600(sp.inner_e, true)]
    ];

    let steppe_eras = [
      [-221, 49, [
        ["xiongnu_w", "Xiongnu Right Wing (Altai)", (sp.w_steppe && xiongnu_221) ? await lib.clipGeom(sp.w_steppe, xiongnu_221) : sp.w_steppe],
        ["xiongnu_c", "Xiongnu Royal Center (Orkhon)", (sp.c_steppe && xiongnu_221) ? await lib.clipGeom(sp.c_steppe, xiongnu_221) : sp.c_steppe],
        ["xiongnu_e", "Xiongnu Left Wing (Kherlen)", (sp.e_steppe && steppe_221_clip) ? await lib.clipGeom(sp.e_steppe, steppe_221_clip) : sp.e_steppe],
        ["hexi_alxa_early", "Yuezhi & Hexi-Alxa Steppe", hexi_early],
        ["ordos_early", "Ordos & Yinshan Steppe (Early)", ordos_early],
        ["donghu", "Wuhuan & Donghu (Xiliao)", donghu_early]
      ]],
      [49, 235, [
        ["nxiongnu_w", "Northern Xiongnu (Altai)", sp.w_steppe],
        ["xianbei_c", "Xianbei Central Wing (Orkhon)", sp.c_steppe],
        ["xianbei_e", "Xianbei Eastern Wing (Kherlen)", sp.e_steppe],
        ["hexi_alxa_100", "Hexi-Alxa Steppe", sp.hexi_oirat],
        ["sxiongnu_ordos", "Southern Xiongnu (Ordos-Yinshan)", sp.inner_w],
        ["xianbei_inner", "Tanshihuai Xianbei (Yinshan-Xiliao)", sp.inner_e]
      ]],
      [235, 331, [
        ["wxianbei_300", "Western Xianbei (Altai-Hangai)", sp.w_steppe],
        ["tuoba_300", "Tuoba Xianbei (Orkhon-Yinshan)", sp.c_steppe],
        ["yuwen_300", "Yuwen & Murong Xianbei (Kherlen-Liao)", sp.e_steppe],
        ["hexi_alxa_300", "Hexi-Alxa Steppe", sp.hexi_oirat],
        ["ordos_300", "Southern Xiongnu & Ordos Steppe", sp.inner_w],
        ["murong_inner", "Murong Xianbei (Liaoxi-Xiliao)", sp.inner_e]
      ]],
      [331, 552, [
        ["rouran_w", "Rouran Western Wing (Altai)", sp.w_steppe],
        ["rouran_c", "Rouran Royal Ordu (Orkhon)", sp.c_steppe],
        ["rouran_e", "Rouran Eastern Wing (Kherlen)", sp.e_steppe],
        ["hexi_alxa_450", "Hexi-Alxa Steppe", sp.hexi_oirat],
        ["ordos_450", "Ordos & Yinshan Steppe", sp.inner_w],
        ["khitan_450", "Khitan & Kumo Xi (Xiliao)", sp.inner_e]
      ]],
      [552, 683, steppe_600_specs],
      [683, 745, [
        ["turkic2_w", "Second Turkic Western Wing (Tardush)", sp.w_steppe],
        ["turkic2_c", "Second Turkic Royal Ordu (Otuken)", sp.c_steppe],
        ["turkic2_e", "Second Turkic Eastern Wing (Tolis)", sp.e_steppe],
        ["hexi_700", "Hexi-Alxa Steppe", sp.hexi_oirat],
        ["ordos_700", "Ordos & Yinshan Steppe", sp.inner_w],
        ["khitan_700", "Khitan & Xi Confederacy (Xiliao)", sp.inner_e]
      ]],
      [745, 841, [
        ["uyghur_w", "Uyghur Khaganate Western Wing (Altai)", sp.w_steppe],
        ["uyghur_c", "Uyghur Khaganate Capital (Ordu-Baliq)", sp.c_steppe],
        ["uyghur_e", "Uyghur Khaganate Eastern Wing (Kherlen)", sp.e_steppe],
        ["hexi_800", "Hexi-Alxa Steppe", sp.hexi_oirat],
        ["ordos_800", "Ordos & Yinshan Steppe", sp.inner_w],
        ["khitan_800", "Khitan Eight-Banner Domain (Xiliao)", sp.inner_e]
      ]],
      [841, 960, [
        ["kirghiz_w", "Yenisei Kirghiz (Altai-Hangai)", sp.w_steppe],
        ["kirghiz_c", "Kirghiz Orkhon Steppe", sp.c_steppe],
        ["khitan_e900", "Khitan Steppe Domain (Kherlen)", sp.e_steppe],
        ["hexi_900", "Tangut & Alxa Steppe", sp.hexi_oirat],
        ["ordos_900", "Tangut Ordos Steppe", sp.inner_w],
        ["khitan_core", "Khitan Shangjing-Xiliao Domain", sp.inner_e]
      ]]
    ];

    for (let i = 0; i < steppe_eras.length; i++) {
      let [y0, y1, specs] = steppe_eras[i];
      for (let x = 0; x < specs.length; x++) {
        let [cd, nm, g] = specs[x];
        if (!g) continue;
        await ctx.addEntity(`jade_st_${y0}_${cd}`, [{
          adm_level: 1,
          endonym: f_endo[nm],
          geom: g,
          name: nm,
          source: src_tq,
          t_end: ts(y1, 1, 1),
          t_start: ts(y0, 1, 1)
        }]);
      }
    }

    let df_1000_n = await ctx.defactoUnion(ts(1000, 7, 1), [2215, 2218, 2111, 2564, 2377]);
    let df_1100_n = await ctx.defactoUnion(ts(1100, 7, 1), [2215, 2218, 2739]);
    let df_1100_km = await ctx.defactoUnion(ts(1100, 7, 1), [2215, 2739]);
    let df_1200_n = await ctx.defactoUnion(ts(1200, 7, 1), [2215, 2739, 2752, 2077, 3054, 2813]);
    let df_1241_n = await ctx.defactoUnion(ts(1241, 6, 1), [3225]);

    let steppePart = async function (arg0_g, arg1_df, arg2_excl_g, arg3_ext) {
      let gs = await ju.snapNorthToDefacto(arg0_g, arg1_df, arg3_ext);
      if (gs && arg2_excl_g) {
        let gs2 = await ju.safeDiff(gs, arg2_excl_g);
        if (gs2 && (await lib.approxKm2(gs2)) >= 200.0) gs = gs2;
      }
      //Return statement
      return gs;
    };

    let st_1000_kham = await steppePart(sp.e_steppe, df_1000_n, null, false);
    let st_1000_ker = await steppePart(sp.c_steppe, df_1000_n, st_1000_kham, false);
    let st_1000_nai = await steppePart(sp.w_steppe, df_1000_n, st_1000_ker, false);
    let st_1100_kham = await steppePart(sp.e_steppe, df_1100_km, null, false);
    let st_1100_ker = await steppePart(sp.c_steppe, df_1100_n, st_1100_kham, false);
    let st_1100_nai = await steppePart(sp.w_steppe, await ctx.defactoUnion(ts(1100, 7, 1), [2218]), st_1100_ker, false);
    let st_1200_kham = await steppePart(sp.e_steppe, df_1200_n, null, false);
    let st_1200_ker = await steppePart(sp.c_steppe, df_1200_n, st_1200_kham, false);
    let st_1200_nai = await steppePart(sp.w_steppe, df_1200_n, st_1200_ker, false);

    let steppe_960 = [
      ["naiman", "Naiman Khanate (Altai)", st_1000_nai, st_1100_nai, st_1200_nai, null],
      ["kerait", "Kerait Khanate (Orkhon-Tuul)", st_1000_ker, st_1100_ker, st_1200_ker, [2218, 2377]],
      ["khamag", "Khamag Mongol & Tatar (Onon-Kherlen)", st_1000_kham, st_1100_kham, st_1200_kham, [2218]]
    ];
    for (let i = 0; i < steppe_960.length; i++) {
      let [cd, nm, g10, g11, g12, excl_s] = steppe_960[i];
      let ivs_s = [];
      let segs = [[960, 1050, g10], [1050, 1125, g11], [1125, 1207, g12]];
      for (let x = 0; x < segs.length; x++) {
        let [y0_s, y1_s, g_s] = segs[x];
        if (g_s && (await lib.approxKm2(g_s)) >= 200.0) {
          ivs_s.push({
            adm_level: 1,
            endonym: f_endo[nm],
            geom: g_s,
            name: nm,
            source: src_tq,
            t_end: ts(y1_s, 1, 1),
            t_start: ts(y0_s, 1, 1)
          });
        }
      }
      if (ivs_s.length > 0) await ctx.addEntity(`jade_st_960_${cd}`, ivs_s, false, null, excl_s);
    }

    if (sp.inner_w) {
      await ctx.addEntity("jade_st_960_ongud", [{
        adm_level: 1,
        endonym: f_endo["Ongud & Khongirad (Yinshan)"],
        geom: sp.inner_w,
        name: "Ongud & Khongirad (Yinshan)",
        source: src_tq,
        t_end: ts(1207, 1, 1),
        t_start: ts(960, 1, 1)
      }]);
    }

    let mng_e_241 = await steppePart(sp.e_steppe, df_1241_n, null, true);
    let mng_c_241 = await steppePart(sp.c_steppe, df_1241_n, mng_e_241, true);
    let mng_w_241 = await steppePart(sp.w_steppe, df_1241_n, mng_c_241, true);
    let mng_emp_specs = [
      ["mng_emp_w", "Mongol Empire Western Ulus (Altai)", mng_w_241],
      ["mng_emp_c", "Mongol Empire Royal Ordu (Karakorum)", mng_c_241],
      ["mng_emp_e", "Mongol Empire Eastern Ulus (Onon-Kherlen)", mng_e_241],
      ["mng_emp_in", "Ongud & Khongirad (Yinshan)", sp.inner_w]
    ];
    for (let i = 0; i < mng_emp_specs.length; i++) {
      let [cd, nm, g_m] = mng_emp_specs[i];
      if (g_m) {
        await ctx.addEntity(`jade_st_1207_${cd}`, [{
          adm_level: 1,
          endonym: f_endo[nm],
          geom: g_m,
          name: nm,
          source: src_tq,
          t_end: ts(1271, 1, 1),
          t_start: ts(1207, 1, 1)
        }]);
      }
    }

    // 2. Western Regions / Xinjiang (-221..1368)
    let chg_1300_u = await ctx.defactoUnion(ts(1300, 7, 1), [3447]);
    let dz_chagatai = sp.dzungar_basin;
    if (dz_chagatai && chg_1300_u) {
      let dc2 = await lib.clipGeom(dz_chagatai, chg_1300_u);
      if (dc2 && (await lib.approxKm2(dc2)) >= 200.0) dz_chagatai = dc2;
    }
    let qocho_1300_u = await ctx.defactoUnion(ts(1300, 7, 1), [3459]);
    let qocho_n_g = (qocho_1300_u && sp.dzungar_basin) ? await lib.clipGeom(qocho_1300_u, sp.dzungar_basin) : null;
    let qocho_mask = await lib.uGeoms([sp.turfan, sp.dzungar_basin]);
    let qocho_w_g = qocho_1300_u ? (qocho_mask ? await ju.safeDiff(qocho_1300_u, qocho_mask) : qocho_1300_u) : null;

    let xj_eras = [
      [-221, 320, [
        ["wusun", "Wusun & Northern Tianshan", sp.dzungar_basin, null],
        ["jushi", "Jushi & Turfan Basin", sp.turfan, null],
        ["tarim", "Tarim Oasis Kingdoms (Khotan-Kashgar)", sp.yarkent, null]
      ]],
      [320, 582, [
        ["gaoche", "Gaoche & Tiele (Dzungaria)", sp.dzungar_basin, null],
        ["gaochang", "Gaochang Kingdom (Turfan)", sp.turfan, null],
        ["khotan", "Khotan & Kucha Oases (Tarim)", sp.yarkent, null]
      ]],
      [618, 840, [
        ["beiting", "Beiting & Dzungaria Steppe", sp.dzungar_basin, null],
        ["xizhou", "Qocho & Turfan Basin", sp.turfan, null],
        ["anxi", "Four Garrisons of Anxi (Tarim)", sp.yarkent, null]
      ]],
      [840, 1125, [
        ["karluk", "Dzungaria & Ili Steppe", sp.dzungar_basin, null],
        ["qocho", "Qocho Uyghur Kingdom (Turfan)", sp.turfan, null],
        ["karakhanid", "Karakhanid Kashgar & Khotan", sp.yarkent, null]
      ]],
      [1125, 1218, [
        ["karakhitai_n", "Kara-Khitai Ili-Dzungaria", sp.dzungar_basin, null],
        ["qocho_1200", "Qocho Uyghur Vassal Kingdom", sp.turfan, null],
        ["karakhitai_s", "Kara-Khitai Kashgar-Khotan", sp.yarkent, null]
      ]],
      [1261, 1368, [
        ["chagatai_n", "Chagatai Ulus (Ili-Beshbalik)", dz_chagatai, [3455, 3452]],
        ["uyghuristan", "Uyghuristan (Qocho-Hami)", sp.turfan, null],
        ["qocho_n", "Northern Qocho (Beshbalik-Manas)", qocho_n_g, [3455, 3447, 3452]],
        ["qocho_w", "Western Qocho (Yanqi-Kucha)", qocho_w_g, [3455, 3447, 3452]],
        ["chagatai_s", "Chagatai Tarim (Kashgar-Yarkent)", sp.yarkent, [3455]]
      ]]
    ];
    let xj_extra_endo = {
      "Northern Qocho (Beshbalik-Manas)": "別失八里・瑪納斯",
      "Western Qocho (Yanqi-Kucha)": "焉耆・龜茲"
    };
    for (let i = 0; i < xj_eras.length; i++) {
      let [y0, y1, specs] = xj_eras[i];
      for (let x = 0; x < specs.length; x++) {
        let [cd, nm, g, ex_s] = specs[x];
        if (!g) continue;
        await ctx.addEntity(`jade_xj_${y0}_${cd}`, [{
          adm_level: 1,
          endonym: xj_extra_endo[nm] || f_endo[nm],
          geom: g,
          name: nm,
          source: src_tq,
          t_end: ts(y1, 1, 1),
          t_start: ts(y0, 1, 1)
        }], false, null, ex_s);
      }
    }

    // 3. Northern Manchuria (-221..1271)
    let g_buyeo = sp.manchuria_n;
    if (g_buyeo && buyeo_mask) g_buyeo = (await lib.clipGeom(g_buyeo, buyeo_mask)) || g_buyeo;
    if (g_buyeo && donghu_694) g_buyeo = (await ju.safeDiff(g_buyeo, donghu_694)) || g_buyeo;
    if (g_buyeo && qin_326_full) g_buyeo = (await ju.safeDiff(g_buyeo, qin_326_full)) || g_buyeo;

    let liao_2218_1100 = await ctx.defactoUnion(ts(1100, 7, 1), [2218, 2215]);
    let g_jurchen_927 = await ju.snapNorthToDefacto(sp.manchuria_n, df_1000_n, false);
    let g_jurchen_1050 = await ju.snapNorthToDefacto(sp.manchuria_n, liao_2218_1100, true);
    if (g_jurchen_927 && st_1000_kham) g_jurchen_927 = (await ju.safeDiff(g_jurchen_927, st_1000_kham)) || g_jurchen_927;
    if (g_jurchen_1050 && st_1100_kham) g_jurchen_1050 = (await ju.safeDiff(g_jurchen_1050, st_1100_kham)) || g_jurchen_1050;

    if (g_jurchen_927 || g_jurchen_1050) {
      let ivs_jn = [];
      if (g_jurchen_927 && (await lib.approxKm2(g_jurchen_927)) >= 200.0) {
        ivs_jn.push({
          adm_level: 1, endonym: f_endo["Heishui Jurchen & Shiwei (Amur)"],
          geom: g_jurchen_927, name: "Heishui Jurchen and Shiwei (Amur)",
          source: src_tq, t_end: ts(1050, 1, 1), t_start: ts(927, 1, 1)
        });
      }
      if (g_jurchen_1050 && (await lib.approxKm2(g_jurchen_1050)) >= 200.0) {
        ivs_jn.push({
          adm_level: 1, endonym: f_endo["Heishui Jurchen & Shiwei (Amur)"],
          geom: g_jurchen_1050, name: "Heishui Jurchen and Shiwei (Amur)",
          source: src_tq, t_end: ts(1116, 1, 1), t_start: ts(1050, 1, 1)
        });
      }
      if (ivs_jn.length > 0) await ctx.addEntity("jade_mn_927_jurchen_n", ivs_jn);
    }

    let jin_1200_rows = await jl.loadHartwellLayer(["v5_Hartwell/v5_1200_chin_chn_1200_l.shp"], true, ctx.hw_zh);
    let jin_1200_lus = await lib.uGeoms(jin_1200_rows.map(function (r) { return r.geometry; }));
    let jin_1200_n = await ctx.defactoUnion(ts(1200, 7, 1), [2790, 2215]);
    let g_nman_1200 = await ju.snapNorthToDefacto(sp.manchuria_n, jin_1200_n, false);
    if (g_nman_1200) {
      for (let mk of [jin_1200_lus, st_1200_kham]) {
        if (mk) g_nman_1200 = (await ju.safeDiff(g_nman_1200, mk)) || g_nman_1200;
      }
      if ((await lib.approxKm2(g_nman_1200)) >= 200.0) {
        await ctx.addEntity("jade_mn_1116_amur_jin", [{
          adm_level: 1, endonym: f_endo["Amur and Songhua Wild Jurchens"],
          geom: g_nman_1200, name: "Amur and Songhua Wild Jurchens",
          source: src_tq, t_end: ts(1234, 1, 1), t_start: ts(1116, 1, 1)
        }]);
      }
    }
    let g_nman_1241 = await ju.snapNorthToDefacto(sp.manchuria_n, df_1241_n, true);
    if (g_nman_1241) {
      if (mng_e_241) g_nman_1241 = (await ju.safeDiff(g_nman_1241, mng_e_241)) || g_nman_1241;
      if ((await lib.approxKm2(g_nman_1241)) >= 200.0) {
        await ctx.addEntity("jade_mn_1234_amur_mongol", [{
          adm_level: 1, endonym: f_endo["Mongol-Era Amur and Daur Peoples"],
          geom: g_nman_1241, name: "Mongol-Era Amur and Daur Peoples",
          source: src_tq, t_end: ts(1271, 1, 1), t_start: ts(1234, 1, 1)
        }]);
      }
    }

    let mn_eras = [
      [-221, 320, [["buyeo_mohe", "Buyeo & Sushen (Songhua-Amur)", g_buyeo]]],
      [320, 582, [["shiwei_mohe", "Shiwei & Wuji (Amur-Songhua)", sp.manchuria_n]]],
      [618, 927, [
        ["shiwei_am", "Shiwei (Amur-Khingan)", sp.manchuria_n],
        ["bohai_mohe", "Bohai & Heishui Mohe (Songhua)", sp.manchuria_s]
      ]]
    ];
    for (let i = 0; i < mn_eras.length; i++) {
      let [y0, y1, specs] = mn_eras[i];
      for (let x = 0; x < specs.length; x++) {
        let [cd, nm, g] = specs[x];
        if (!g) continue;
        await ctx.addEntity(
          `jade_mn_${y0}_${cd}`,
          [{
            adm_level: 1, endonym: f_endo[nm], geom: g,
            name: nm, source: src_tq, t_end: ts(y1, 1, 1), t_start: ts(y0, 1, 1)
          }],
          false,
          null,
          cd === "buyeo_mohe" ? [694] : null
        );
      }
    }

    // 4. Sui 600 CE frontier units (582..618)
    let tk_by_nm = await jl.tracedByName("turkic_ew_600");
    let sui_union = (sui_raw_600 && sui_600) ? ((await lib.clipGeom(sui_raw_600, sui_600)) || sui_raw_600) : sui_raw_600;
    let g_shiwei = await clip600(sp.manchuria_n || tk_by_nm.Shiwei, false);
    let g_tangut = tk_by_nm["Tangut (Dangxiang)"] || null;
    let g_tibet6 = await lib.uGeoms([tb.utsang, tb.kham]);
    let g_tuyuhun6 = (tb.amdo && tuyuhun_600) ? ((await lib.clipGeom(tb.amdo, tuyuhun_600)) || tb.amdo) : tb.amdo;
    let g_sixzhao6 = sp.yunnan || tk_by_nm["Six Zhao (Yunnan)"] || null;
    if (g_tibet6 && g_tangut) g_tibet6 = (await ju.safeDiff(g_tibet6, g_tangut)) || g_tibet6;
    if (g_tuyuhun6 && g_tangut) g_tuyuhun6 = (await ju.safeDiff(g_tuyuhun6, g_tangut)) || g_tuyuhun6;

    let tk600_specs = [
      ["shiwei_sui", "Shiwei", g_shiwei],
      ["tuyuhun_sui", "Tuyuhun Kingdom", g_tuyuhun6],
      ["tangut_sui", "Tangut Confederacy", g_tangut],
      ["tibet_sui", "Tibet (Yarlung & Zhangzhung)", g_tibet6],
      ["sixzhao_sui", "Six Zhao Principalities (Yunnan)", g_sixzhao6]
    ];
    for (let i = 0; i < tk600_specs.length; i++) {
      let [cd, nm, g] = tk600_specs[i];
      if (!g) continue;
      if (sui_union) g = await ju.safeDiff(g, sui_union);
      if (!g || (await lib.approxKm2(g)) < 50.0) continue;
      let endo = f_endo[nm] || (nm.includes("Tibet") ? "ཏིབེཏ།" : (nm === "Shiwei" ? "室韋" : nm));
      if (nm === "Tibet (Yarlung & Zhangzhung)") endo = "བོད།";
      await ctx.addEntity(`jade_tk600_${cd}`, [{
        adm_level: 1, endonym: endo, geom: g, name: nm,
        source: ctx.srcs.tan_qixiang, t_end: ts(618, 1, 1), t_start: ts(582, 1, 1)
      }]);
    }

    // 5. Tibet Triad & Four Horns (619..1950)
    let tib4h_endo = ctx.meta.tibet_four_horns_endonyms;
    let four_horns = await jl.loadTracedPlate("tibet_four_horns_svg");
    let fh_union = await lib.uGeoms(four_horns.map(function (r) { return r.geometry; }));
    for (let i = 0; i < four_horns.length; i++) {
      let rec = four_horns[i];
      let nm = rec.name;
      await ctx.addEntity(`jade_tib4h_${pad2(i + 1)}`, [{
        adm_level: 1, endonym: tib4h_endo[nm], geom: rec.geometry,
        name: nm, source: ctx.srcs.tan_qixiang, t_end: ts(843, 1, 1), t_start: ts(619, 1, 1)
      }]);
    }

    let triad_specs = [
      ["utsang", "U-Tsang", tb_endo.utsang],
      ["kham", "Kham", tb_endo.kham],
      ["amdo", "Amdo (Qinghai)", tb_endo.amdo]
    ];
    for (let i = 0; i < triad_specs.length; i++) {
      let [cd, nm_base, endo] = triad_specs[i];
      let g_full = tb[cd];
      if (!g_full) continue;
      let ivs = [];
      let g_periph = fh_union ? await ju.safeDiff(g_full, fh_union) : g_full;
      if (g_periph && (await lib.approxKm2(g_periph)) > 100.0) {
        ivs.push({
          adm_level: 1,
          endonym: (cd === "utsang") ? "ཞང་ཞུང་།" : endo,
          geom: g_periph,
          name: (cd === "utsang") ? "Zhangzhung & Ngari" : nm_base,
          source: src_tb,
          t_end: ts(843, 1, 1),
          t_start: ts(619, 1, 1)
        });
      }
      ivs.push({
        adm_level: 1, endonym: endo, geom: g_full, name: `${nm_base} Principalities`,
        source: src_tb, t_end: ts(1261, 1, 1), t_start: ts(843, 1, 1)
      });
      await ctx.addEntity(`jade_tibet_triad_${cd}`, ivs);

      await ctx.addEntity(
        `jade_tibet_yuan_${cd}`,
        [{
          adm_level: 2, endonym: endo, geom: g_full, name: nm_base,
          source: src_tb, t_end: ts(1368, 1, 1), t_start: ts(1261, 1, 1)
        }],
        false,
        null,
        (cd === "utsang") ? [3493, 2240] : null
      );

      let end_yr = (cd === "amdo") ? 1912 : 1951;
      if (cd === "utsang") {
        let gp_1800 = await ctx.defactoUnion(ts(1800, 7, 1), [5224]);
        let xj_1820_raw = await lib.uGeoms(ctx.chgis_1820_prov.filter(function (r) { return r.name === "Xinjiang"; }).map(function (r) { return r.geometry; }));
        let q_1820_4824 = await ctx.defactoUnion(ts(1820, 6, 1), [4824]);
        if (xj_1820_raw && q_1820_4824) xj_1820_raw = (await lib.clipGeom(xj_1820_raw, q_1820_4824)) || xj_1820_raw;
        let tb_u_raw = await lib.uGeoms(Object.values(tb));
        let xj_1820_u = (xj_1820_raw && tb_u_raw) ? await ju.safeDiff(xj_1820_raw, tb_u_raw) : xj_1820_raw;
        let g_post_gp = g_full;
        if (gp_1800) {
          let g_gp = await lib.uGeoms([g_full, gp_1800]);
          for (let mk of [xj_1820_u, tb.kham, tb.amdo]) {
            if (g_gp && mk) g_gp = (await ju.safeDiff(g_gp, mk)) || g_gp;
          }
          if (g_gp && (await lib.approxKm2(g_gp)) >= 1000.0) {
            g_post_gp = (await ju.dropFarStrayParts(g_gp, 15.0, 0.0)) || g_full;
          }
        }
        await ctx.addEntity("jade_tibet_post_utsang", [
          { adm_level: 1, endonym: endo, geom: g_full, name: nm_base, source: src_tb, t_end: ts(1721, 1, 1), t_start: ts(1368, 1, 1) },
          { adm_level: 1, endonym: endo, geom: g_post_gp, name: nm_base, source: src_tb, t_end: ts(end_yr, 1, 1), t_start: ts(1721, 1, 1) }
        ]);
      } else {
        await ctx.addEntity(`jade_tibet_post_${cd}`, [{
          adm_level: 1, endonym: endo, geom: g_full, name: nm_base,
          source: src_tb, t_end: ts(end_yr, 1, 1), t_start: ts(1368, 1, 1)
        }]);
      }
    }

    // 6. Dali Kingdom (938..1253)
    let dali_mask = await ctx.defactoUnion(ts(1100, 6, 1), [2264]);
    if (dali_mask) {
      let ch18_by_nm = {};
      for (let i = 0; i < ctx.chgis_1820_pref.length; i++) {
        ch18_by_nm[ctx.chgis_1820_pref[i].name] = ctx.chgis_1820_pref[i].geometry;
      }
      let dali_groups = [
        ["yeyu", "Dali Capital Prefecture (Yeyu)", ["Dali Fu", "Menghua Ting", "Shunning Fu", "Yongbei Ting", "Lijiang Fu"]],
        ["shanchan", "Shanchan Viceroyalty (Kunming)", ["Yunnan Fu", "Qujing Fu", "Chengjiang Fu", "Wuding Zhou"]],
        ["yongchang", "Yongchang and Tengchong Garrison", ["Yongchang Fu", "Tengyue Ting"]],
        ["tonghai", "Tonghai and Xiushan Commandery", ["Lin'an Fu", "Yuanjiang Zhou", "Guangxi Zhou", "Kaihua Fu", "Zhenyuan Zhou", "Pu'er Fu", "Jingdong Ting"]],
        ["jianchang", "Jianchang and Huichuan Prefecture", ["Ningyuan Fu", "Dongchuan Fu", "Zhaotong Fu", "Dading Fu", "Pu'an Ting"]]
      ];
      let dali_src = sc.cleanSourceString([ctx.srcs.tan_qixiang, ctx.srcs.chgis_1820]);
      let dali_claimed = null;
      for (let i = 0; i < dali_groups.length; i++) {
        let [d_cd, d_nm, pref_keys] = dali_groups[i];
        let gs = pref_keys.map(function (pk) { return ch18_by_nm[pk]; }).filter(Boolean);
        if (gs.length === 0) continue;
        let u_gs = await lib.uGeoms(gs);
        let dg = u_gs ? await lib.clipGeom(u_gs, dali_mask) : null;
        if (dg && dali_claimed) dg = (await ju.safeDiff(dg, dali_claimed)) || dg;
        if (dg && (await lib.approxKm2(dg)) >= 200.0) {
          dali_claimed = dali_claimed ? await lib.uGeoms([dali_claimed, dg]) : dg;
          await ctx.addEntity(
            `jade_dali_${d_cd}`,
            [{
              adm_level: 1, endonym: f_endo[d_nm], geom: dg, name: d_nm,
              source: dali_src, t_end: ts(1254, 1, 1), t_start: ts(938, 1, 1)
            }],
            false,
            null,
            [2289, 2066, 3062, 1681, 3225]
          );
        }
      }
    }

    // 7. Historical Taiwan Regimes (1281..1683)
    let tw_src = sc.cleanSourceString([ctx.srcs.tan_qixiang, ctx.srcs.gb_twn]);
    if (ctx.gb_twn1.Penghu) {
      await ctx.addEntity(
        "jade_twn_hist_penghu",
        [{
          adm_level: 2, endonym: f_endo["Penghu Inspectorate"], geom: ctx.gb_twn1.Penghu,
          name: "Penghu Inspectorate", source: tw_src, t_end: ts(1625, 1, 1), t_start: ts(1281, 1, 1)
        }],
        true,
        true
      );
    }

    let mid_1600 = await ctx.defactoUnion(ts(1600, 6, 1), [4446]);
    if (mid_1600) {
      let mid_n_zone = ctx.gb_twn1.Taichung || null;
      let g_mn = mid_n_zone ? await lib.clipGeom(mid_1600, mid_n_zone) : null;
      let g_ms = g_mn ? await ju.safeDiff(mid_1600, g_mn) : mid_1600;
      let mid_list = [
        ["middag_n", "Middag Northern Plains (Papora-Pazeh)", g_mn],
        ["middag_s", "Middag Southern Plains (Babuza-Hoanya)", g_ms]
      ];
      for (let i = 0; i < mid_list.length; i++) {
        let [cd_m, nm_m, gm] = mid_list[i];
        if (gm && (await lib.approxKm2(gm)) >= 20.0) {
          await ctx.addEntity(
            `jade_twn_hist_${cd_m}`,
            [{
              adm_level: 1, endonym: f_endo[nm_m], geom: gm, name: nm_m,
              source: tw_src, t_end: ts(1663, 1, 1), t_start: ts(1541, 1, 1)
            }],
            true,
            true,
            [3820, 4765, 4824, 4955]
          );
        }
      }
    }

    let voc_1650 = await ctx.defactoUnion(ts(1650, 6, 1), [4765]);
    if (voc_1650) {
      let south_mask = await lib.uGeoms(["Tainan", "Kaohsiung", "Chiayi", "Chiayi County", "Yunlin County", "Pingtung County"].map(function (k) { return ctx.gb_twn1[k]; }));
      let g_tay = south_mask ? await lib.clipGeom(voc_1650, south_mask) : null;
      let g_tam = g_tay ? await ju.safeDiff(voc_1650, g_tay) : voc_1650;
      let voc_list = [
        ["voc_tayouan", "Tayouan and Southern Plains (Fort Zeelandia)", g_tay],
        ["voc_tamsui", "Tamsui and Northern Formosa (Kelang)", g_tam]
      ];
      for (let i = 0; i < voc_list.length; i++) {
        let [cd_v, nm_v, gv] = voc_list[i];
        if (gv && (await lib.approxKm2(gv)) >= 20.0) {
          await ctx.addEntity(
            `jade_twn_hist_${cd_v}`,
            [{
              adm_level: 1, endonym: f_endo[nm_v], geom: gv, name: nm_v,
              source: tw_src, t_end: ts(1662, 2, 1), t_start: ts(1625, 1, 1)
            }],
            true,
            true,
            [3820, 4446, 4867, 4824]
          );
        }
      }
    }

    let tung_1670 = await ctx.defactoUnion(ts(1670, 6, 1), [4955]);
    if (tung_1670) {
      let c_mask = await lib.uGeoms(["Tainan", "Chiayi", "Chiayi County"].map(function (k) { return ctx.gb_twn1[k]; }));
      let s_mask = await lib.uGeoms(["Kaohsiung", "Pingtung County"].map(function (k) { return ctx.gb_twn1[k]; }));
      let g_cheng = c_mask ? await lib.clipGeom(tung_1670, c_mask) : null;
      let g_wan = s_mask ? await lib.clipGeom(tung_1670, s_mask) : null;
      let used_t = await lib.uGeoms([g_cheng, g_wan]);
      let g_tian = used_t ? await ju.safeDiff(tung_1670, used_t) : tung_1670;
      let tung_list = [
        ["tung_chengtian", "Chengtian Prefecture (Tungning)", g_cheng],
        ["tung_tianxing", "Tianxing County (Northern Tungning)", g_tian],
        ["tung_wannian", "Wannian County (Southern Tungning)", g_wan]
      ];
      for (let i = 0; i < tung_list.length; i++) {
        let [cd_tn, nm_tn, gt] = tung_list[i];
        if (gt && (await lib.approxKm2(gt)) >= 20.0) {
          await ctx.addEntity(
            `jade_twn_hist_${cd_tn}`,
            [{
              adm_level: 1, endonym: f_endo[nm_tn], geom: gt, name: nm_tn,
              source: tw_src, t_end: ts(1683, 10, 8), t_start: ts(1662, 2, 1)
            }],
            true,
            true,
            [4446, 4824]
          );
        }
      }
    }
  };

  /**
   * Extracts Qin (-221..-205), Han (-202..266), Jin (266..420), N&S (420..581), Sui (581..618).
   * @alias jade_frontier_early.addEarlyImperial
   *
   * @param {Object} arg0_ctx
   */
  let addEarlyImperial = async function (arg0_ctx) {
    let ctx = arg0_ctx;
    let qin_endo = ctx.meta.qin_210bc_endonyms;
    let qin_326 = await ctx.defactoUnion(ts(-210, 6, 1), [326]);
    let steppe_n = await lib.uGeoms([
      await ctx.defactoUnion(ts(-210, 6, 1), [694, 1419]),
      ctx.steppe_pool.inner_e
    ]);
    let north_cmds = new Set(["Beidi", "Jiuyuan", "Yunzhong", "Shang", "Yanmen", "Dai", "Shanggu", "Yuyang", "Youbeiping", "Liaoxi", "Liaodong"]);
    let qin_recs = await jl.loadTracedPlate("qin_210bc_cmd");
    for (let i = 0; i < qin_recs.length; i++) {
      let rec = qin_recs[i];
      let nm = rec.name;
      let g = rec.geometry;
      if (north_cmds.has(nm) && qin_326) {
        let g_q = await lib.clipGeom(g, qin_326);
        if (g_q && (await lib.approxKm2(g_q)) >= 100.0) g = g_q;
      }
      if (steppe_n) {
        let g_s = await ju.safeDiff(g, steppe_n);
        if (g_s && (await lib.approxKm2(g_s)) >= 100.0) g = g_s;
      }
      let y_start = ["Nanhai", "Guilin", "Xiang", "Minzhong", "Beidi", "Jiuyuan", "Yunzhong"].includes(nm) ? -214 : -221;
      await ctx.addEntity(
        `jade_qin_${pad2(i + 1)}`,
        [{
          adm_level: 1, endonym: qin_endo[nm], geom: g, name: `${nm} Commandery`,
          source: ctx.srcs.tan_qixiang, t_end: ts(-205, 1, 1), t_start: ts(y_start, 1, 1)
        }],
        false,
        null,
        [1419, 694, 1355, 1398]
      );
    }

    let han195_endo = ctx.meta.han_195bc_endonyms;
    let han_steppe_mask = await lib.uGeoms([ctx.steppe_pool.w_steppe, ctx.steppe_pool.c_steppe, ctx.steppe_pool.e_steppe]);
    let han195_recs = await jl.loadTracedPlate("han_195bc_svg");
    for (let i = 0; i < han195_recs.length; i++) {
      let rec = han195_recs[i];
      let nm = rec.name;
      let g = rec.geometry;
      if (han_steppe_mask) {
        let g_cl = await ju.safeDiff(g, han_steppe_mask);
        if (g_cl && (await lib.approxKm2(g_cl)) >= 200.0) g = g_cl;
      }
      await ctx.addEntity(
        `jade_han195_${pad2(i + 1)}`,
        [{
          adm_level: 1, endonym: han195_endo[nm], geom: g, name: nm,
          source: ctx.srcs.tan_qixiang, t_end: ts(-108, 1, 1), t_start: ts(-201, 1, 1)
        }],
        false,
        null,
        [694, 1419]
      );
    }

    let han_zhou_meta = ctx.meta.han_zhou_meta;
    let j219_meta = ctx.meta.jianan_219ce_meta;
    let c_steppe = ctx.steppe_pool.c_steppe;
    let zhou_buckets = {};
    let j219_recs = await jl.loadTracedPlate("jianan_219ce_svg");

    for (let i = 0; i < j219_recs.length; i++) {
      let rec = j219_recs[i];
      let nm = rec.name;
      let g = rec.geometry;
      if (["jiuquan", "dunhuang"].includes(nm.toLowerCase()) && c_steppe) {
        g = (await ju.safeDiff(g, c_steppe)) || g;
      }
      let [endo, zhou_k] = j219_meta[nm];
      if (!zhou_buckets[zhou_k]) zhou_buckets[zhou_k] = [];
      zhou_buckets[zhou_k].push(g);
      let han219_excl = nm.toLowerCase().includes("liaodong") ? [1419, 1504, 1569, 1570] : [1419, 1569, 1570];
      await ctx.addEntity(
        `jade_han219_cmd_${pad3(i + 1)}`,
        [{
          adm_level: 2, endonym: endo, geom: g, name: nm,
          source: ctx.srcs.tan_qixiang, t_end: ts(266, 1, 1), t_start: ts(-108, 1, 1)
        }],
        nm.toLowerCase().includes("hainan") || nm.toLowerCase().includes("zhuya"),
        null,
        han219_excl
      );
    }

    let z_keys = Object.keys(zhou_buckets).sort();
    for (let i = 0; i < z_keys.length; i++) {
      let z_k = z_keys[i];
      let zm = han_zhou_meta[z_k];
      let zg = await lib.uGeoms(zhou_buckets[z_k]);
      if (zg) {
        await ctx.addEntity(`jade_han_zhou_${z_k.toLowerCase()}`, [{
          adm_level: 1, endonym: zm.endo, geom: zg, name: zm.en,
          source: ctx.srcs.tan_qixiang, t_end: ts(266, 1, 1), t_start: ts(-108, 1, 1)
        }]);
      }
    }

    let jin_endo = ctx.meta.jin_280ce_endonyms;
    let jin_plate = await jl.loadTracedPlate("jin_280ce_svg");
    let jin_by_nm = {};
    for (let i = 0; i < jin_plate.length; i++) {
      let rec = jin_plate[i];
      jin_by_nm[rec.name] = rec.geometry;
      await ctx.addEntity(`jade_wjin_${pad2(i + 1)}`, [{
        adm_level: 1, endonym: jin_endo[rec.name], geom: rec.geometry, name: rec.name,
        source: ctx.srcs.tan_qixiang, t_end: ts(317, 1, 1), t_start: ts(266, 1, 1)
      }]);
    }

    let south_jin = ["Yangzhou", "Jingzhou", "Yizhou", "Ningzhou", "Guangzhou", "Jiaozhou", "Liangzhou (Hanzhong)", "Xuzhou", "Yuzhou"];
    for (let i = 0; i < south_jin.length; i++) {
      let nm = south_jin[i];
      let g = jin_by_nm[nm];
      if (g) {
        await ctx.addEntity(`jade_ejin_${pad2(i + 1)}`, [{
          adm_level: 1, endonym: jin_endo[nm], geom: g, name: nm,
          source: ctx.srcs.tan_qixiang, t_end: ts(420, 1, 1), t_start: ts(317, 1, 1)
        }]);
      }
    }

    let sk_by_nm = await jl.tracedByName("sixteen_kingdoms_395ce_svg");
    let yinshan_rim = ctx.steppe_pool.yinshan_rim;
    let south_skip = new Set(["Yangzhou", "Jingzhou", "Yizhou", "Ningzhou", "Guangzhou", "Jiaozhou"]);
    let north_jin = Object.keys(jin_by_nm).filter(function (nm) { return !south_skip.has(nm); });
    let sk_names = ["Northern Wei", "Later Qin", "Later Liang", "Later Yan", "Western Qin"];
    for (let si = 0; si < sk_names.length; si++) {
      let snm = sk_names[si];
      let sg = sk_by_nm[snm];
      if (!sg) continue;
      if (yinshan_rim && (snm === "Northern Wei" || snm === "Later Yan")) {
        let sg_a = await GeosFramework.area(sg);
        let g_tr = await ju.safeDiff(sg, yinshan_rim);
        if (g_tr && (await GeosFramework.area(g_tr)) > 0.35*sg_a) sg = g_tr;
      }
      let pieces = [];
      for (let pi = 0; pi < north_jin.length; pi++) {
        let pnm = north_jin[pi];
        let gi = await lib.clipGeom(sg, jin_by_nm[pnm]);
        if (gi && (await lib.approxKm2(gi)) >= 2000.0) pieces.push([pnm, gi]);
      }
      if (pieces.length >= 2) {
        let snm_slug = snm.toLowerCase().replace(/[^a-z]+/g, "_");
        for (let p_idx = 0; p_idx < pieces.length; p_idx++) {
          let [pnm, gi] = pieces[p_idx];
          await ctx.addEntity(`jade_sk_${snm_slug}_${pad2(p_idx + 1)}`, [{
            adm_level: 1, endonym: jin_endo[pnm], geom: gi, name: pnm,
            source: ctx.srcs.tan_qixiang, t_end: ts(420, 1, 1), t_start: ts(317, 1, 1)
          }]);
        }
      }
    }

    // 6. Northern & Southern Dynasties 420..581
    let nw_ls = await jl.tracedByName("nwei_liusong_464ce_svg");
    let g_nwei = nw_ls["Northern Wei"] || null;
    let g_lsong = nw_ls["Liu Song"] || null;
    if (g_nwei && yinshan_rim) g_nwei = (await ju.safeDiff(g_nwei, yinshan_rim)) || g_nwei;
    if (g_lsong) {
      for (let i = 0; i < jin_plate.length; i++) {
        let rec = jin_plate[i];
        let gi = await lib.clipGeom(rec.geometry, g_lsong);
        if (gi && (await lib.approxKm2(gi)) >= 2000.0) {
          await ctx.addEntity(`jade_southdyn_${pad2(i + 1)}`, [{
            adm_level: 1, endonym: jin_endo[rec.name], geom: gi, name: rec.name,
            source: ctx.srcs.tan_qixiang, t_end: ts(581, 3, 4), t_start: ts(420, 7, 10)
          }]);
        }
      }
    }

    if (g_nwei) {
      let nwei_pre_excl = [1635, 1638, 1643, 1699, 1706, 1712, 1723, 1724, 1736, 1748, 1750];
      let nwei_t_end = ts(581, 3, 4);
      let nw_cmds = [];
      for (let i = 0; i < j219_recs.length; i++) {
        let rec = j219_recs[i];
        let nm = rec.name;
        let gi = await lib.clipGeom(rec.geometry, g_nwei);
        if (!gi || (await lib.approxKm2(gi)) < 800.0) continue;
        nw_cmds.push(gi);
        let t_conq = await ctx.firstPolityEntryTs(gi, [1700], ts(420, 1, 1), ts(534, 11, 8), 0.25);
        if (t_conq === null) continue;
        let [endo] = j219_meta[nm];
        await ctx.addEntity(
          `jade_nwei_cmd_${pad3(i + 1)}`,
          [{
            adm_level: 1, endonym: endo, geom: gi, name: nm,
            source: ctx.srcs.tan_qixiang, t_end: nwei_t_end, t_start: t_conq
          }],
          false,
          null,
          nwei_pre_excl
        );
      }
      if (nw_cmds.length > 0) {
        let nw_u = await lib.uGeoms(nw_cmds);
        let g_six = nw_u ? await ju.safeDiff(g_nwei, nw_u) : null;
        g_six = await ju.dropFarStrayParts(g_six, 5.0);
        if (g_six && (await lib.approxKm2(g_six)) >= 2000.0) {
          let t_six = (await ctx.firstPolityEntryTs(g_six, [1700], ts(420, 1, 1), ts(534, 11, 8), 0.25)) || ts(427, 1, 1);
          await ctx.addEntity(
            "jade_nwei_six_garrisons",
            [{
              adm_level: 1, endonym: "六鎮", geom: g_six, name: "Six Garrisons (Liuzhen)",
              source: ctx.srcs.tan_qixiang, t_end: nwei_t_end, t_start: t_six
            }],
            false,
            null,
            nwei_pre_excl
          );
        }
      }
    }

    // 7. Sui Dynasty 581..618
    let sui_endo = ctx.meta.sui_610ce_endonyms;
    let tuyuhun_600 = await ctx.defactoUnion(ts(600, 6, 1), [1638]);
    let sui_recs = await jl.loadTracedPlate("sui_610ce_svg");
    for (let i = 0; i < sui_recs.length; i++) {
      let rec = sui_recs[i];
      let nm = rec.name;
      let g = rec.geometry;
      if (nm === "Yongzhou" && tuyuhun_600) {
        let g_t = await ju.safeDiff(g, tuyuhun_600);
        if (g_t && (await lib.approxKm2(g_t)) >= 5000.0) g = g_t;
      }
      await ctx.addEntity(`jade_sui_${pad2(i + 1)}`, [{
        adm_level: 1, endonym: sui_endo[nm], geom: g, name: nm,
        source: ctx.srcs.tan_qixiang, t_end: ts(618, 6, 18), t_start: ts(581, 3, 4)
      }]);
    }

    // 8. CHGIS v6 Time-Series ADM2 prefectures across 266..618 & 907..960
    let grp_early = await jl.groupNonOverlappingChgis(ctx.chgis_ts, "chgis_early", 266, 618, 2, ctx.srcs.chgis_ts);
    for (let i = 0; i < grp_early.length; i++) {
      let [g_uid, g_ivs, g_isl, g_rem] = grp_early[i];
      await ctx.addEntity(g_uid, g_ivs, g_isl, g_rem);
    }
    let grp_5dyn = await jl.groupNonOverlappingChgis(ctx.chgis_ts, "chgis_5dyn", 907, 960, 2, ctx.srcs.chgis_ts);
    for (let i = 0; i < grp_5dyn.length; i++) {
      let [g_uid, g_ivs, g_isl, g_rem] = grp_5dyn[i];
      await ctx.addEntity(g_uid, g_ivs, g_isl, g_rem);
    }
  };

  let jade_frontier_early = {
    addEarlyImperial: addEarlyImperial,
    addFrontierEras: addFrontierEras
  };

  if (typeof global !== "undefined") global.jade_frontier_early = jade_frontier_early;
  if (typeof module !== "undefined" && module.exports) module.exports = jade_frontier_early;
}
