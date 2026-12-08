//Import modules
let fs = require("node:fs");
let path = require("node:path");
let lib = require(path.join(__dirname, "..", "region_extractor_lib.js"));
let J_ADM3 = require(path.join(__dirname, "..", "jade_adm3_helpers.js"));
let jl = require(path.join(__dirname, "jade_loaders.js"));
let ju = require(path.join(__dirname, "jade_utils.js"));

//Initialise constants
let GeosFramework = lib.GeosFramework;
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

  let pad4 = function (arg0_n) {
    //Return statement
    return String(arg0_n).padStart(4, "0");
  };

  /**
   * Extracts Republican China (1912-1949), Manchukuo (1932-1945), and 1912-1941 Mongolia Aimags.
   * @alias jade_modern.addRepublicanAndManchukuo
   *
   * @param {Object} arg0_ctx
   */
  let addRepublicanAndManchukuo = async function (arg0_ctx) {
    //Convert from parameters
    let ctx = arg0_ctx;

    //Declare local instance variables
    let chgis_by_nm = {};
    let mk_endo = ctx.meta.manchukuo_endonyms;
    let ohm_raw = {};
    let roc_endo = ctx.meta.roc_prov_endonyms;
    let roc_plate = await jl.tracedByName("roc_1936_colored_svg");

    //Function body
    for (let i = 0; i < ctx.chgis_1911_pref.length; i++) {
      let r = ctx.chgis_1911_pref[i];
      chgis_by_nm[r.name] = r.geometry;
    }

    for (let i = 0; i < ctx.ohm_feats.length; i++) {
      let f = ctx.ohm_feats[i];
      let p = f.properties || {};
      let nm = ju.cleanLatin(p.name || "");
      if (["Longjiang", "Heihe", "Sanjiang", "Binjiang", "Xing"].some(function (k) { return nm.includes(k); })) {
        let g = await lib.repairGeom(f.geometry);
        if (g) ohm_raw[nm] = g;
      }
    }

    let uChgis = async function (arg0_names) {
      let gs = [];
      for (let i = 0; i < arg0_names.length; i++) {
        if (chgis_by_nm[arg0_names[i]]) gs.push(chgis_by_nm[arg0_names[i]]);
      }
      //Return statement
      return (gs.length > 0) ? await lib.uGeoms(gs) : null;
    };

    let getOhm = function (arg0_prefix) {
      let low = arg0_prefix.toLowerCase();
      for (let [k, g] of Object.entries(ohm_raw)) {
        if (k.toLowerCase().includes(low)) return g;
      }
      //Return statement
      return null;
    };

    let mk_specs = [
      ["Xing'an Province North", getOhm("Xing'an Province North")],
      ["Xing'an Province East", getOhm("Xing'an Province East")],
      ["Xing'an Province South", getOhm("Xing'an Province South")],
      ["Xing'an Province West", getOhm("Xing'an Province West")],
      ["Heihe Province", getOhm("Heihe Province") || await uChgis(["Heihe Fu", "Aihui Ting"])],
      ["Jiandao Province", await uChgis(["Yanji Fu"])],
      ["Mudanjiang Province", await uChgis(["Ning'an Fu", "Zhishudongnanludao"])],
      ["Dong'an Province", await uChgis(["Mishan Fu", "Zhishudongbeiludao"])],
      ["Andong Province", await uChgis(["Fenghuang Ting", "Zhuanghe Ting"])],
      ["Tonghua Province", await uChgis(["Changbai Fu", "Xingjing Fu", "Huinan Ting"])],
      ["Jinzhou Province", await uChgis(["Jinzhou Fu", "Chaoyang Fu"])],
      ["Rehe Province", await uChgis(["Chengde Fu", "Chifeng Zhou"])],
      ["Fengtian Province", await uChgis(["Fengtian Fu", "Yingkou Ting", "Fakumen Ting", "Xinmin Fu", "Hailong Fu", "Changtu Fu"])],
      ["Jilin Province", await uChgis(["Jilin Fu", "Changchun Fu", "Yitong Zhou", "Xincheng Fu", "Zhishuxibeiludao", "Zhishuxinanludao"])],
      ["Beian Province", await uChgis(["Hailun Fu", "Nehe Ting", "Zhishuxingdongdao"])],
      ["Sanjiang Province", getOhm("Sanjiang Province") || await uChgis(["Yilan Fu", "Linjiang Fu"])],
      ["Binjiang Province", await uChgis(["Binzhou Fu", "Shuangcheng Fu", "Wuchang Fu", "Hulan Fu", "Zhaozhou Ting", "Anda Ting", "Suihua Fu"]) || getOhm("Binjiang Province")],
      ["Longjiang Province", await uChgis(["Longjiang Fu", "Nenjiang Fu", "Taonan Fu", "Dalai Ting"]) || getOhm("Longjiang Province")]
    ];

    let carved = null;
    let mk_list = [];
    for (let i = 0; i < mk_specs.length; i++) {
      let [mk_nm, mk_g] = mk_specs[i];
      if (!mk_g) continue;
      if (carved) mk_g = await ju.safeDiff(mk_g, carved);
      mk_g = await ju.dropFarStrayParts(mk_g, 3.5, 0.40);
      if (!mk_g || (await lib.approxKm2(mk_g)) < 50.0) continue;
      carved = carved ? await lib.uGeoms([carved, mk_g]) : mk_g;
      mk_list.push(mk_g);
      await ctx.addEntity(`jade_mk_${pad2(i + 1)}`, [{
        adm_level: 1,
        endonym: mk_endo[mk_nm],
        geom: mk_g,
        name: mk_nm,
        source: ctx.srcs.manchukuo_1940,
        t_end: ts(1945, 8, 18),
        t_start: ts(1932, 3, 1)
      }]);
    }
    let manchu_union = (mk_list.length > 0) ? await lib.uGeoms(mk_list) : null;

    let mng_outer_mask = await lib.uGeoms(Object.values(ctx.gb_mng1));
    let tibet_1939_mask = await ctx.defactoUnion(ts(1939, 6, 1), [6933]);
    let tibet_1946_mask = await ctx.defactoUnion(ts(1946, 6, 1), [6933]);
    let india_burma_1939_mask = await ctx.defactoUnion(ts(1939, 6, 1), [6477, 7214]);
    let roc_excl = [4824, 7361, 7363, 7159, 6933, 7196, 6477, 7214, 7336, 7343];
    let roc_clean = {};

    for (let [pkey, g] of Object.entries(roc_plate)) {
      if (pkey === "Hong Kong (British)" || pkey === "Mongolia (Outer Mongolia)" || pkey === "Tibet") continue;
      let gc = g;
      if (mng_outer_mask) {
        let gc2 = await ju.safeDiff(gc, mng_outer_mask);
        if (gc2 && (await lib.approxKm2(gc2)) >= 500.0) gc = gc2;
      }
      if (tibet_1939_mask && ["Xikang", "Qinghai", "Sichuan", "Yunnan"].includes(pkey)) {
        let gc2 = await ju.safeDiff(gc, tibet_1939_mask);
        if (gc2 && (await lib.approxKm2(gc2)) >= 500.0) gc = gc2;
      }
      if (india_burma_1939_mask && (pkey === "Xikang" || pkey === "Yunnan")) {
        let gc2 = await ju.safeDiff(gc, india_burma_1939_mask);
        if (gc2 && (await lib.approxKm2(gc2)) >= 500.0) gc = gc2;
      }
      roc_clean[pkey] = gc;
    }

    let gansu_parts = ["Gansu", "Ningxia", "Qinghai"].map(function (k) { return roc_clean[k]; }).filter(Boolean);
    let gansu_pre28 = (gansu_parts.length > 0) ? await lib.uGeoms(gansu_parts) : null;
    let roc_late_ends = {
      Guangdong: ts(1949, 10, 14),
      Guangxi: ts(1949, 12, 7),
      Guizhou: ts(1949, 11, 15),
      Sichuan: ts(1949, 12, 7),
      Yunnan: ts(1949, 12, 7)
    };

    for (let pkey of Object.keys(roc_clean).sort()) {
      let g = roc_clean[pkey];
      if (pkey === "Gansu" && gansu_pre28) {
        await ctx.addEntity("jade_roc_gansu", [
          { adm_level: 1, endonym: roc_endo.Gansu, geom: gansu_pre28, name: "Gansu", source: ctx.srcs.roc_1936, t_end: ts(1928, 10, 1), t_start: ts(1912, 2, 12) },
          { adm_level: 1, endonym: roc_endo.Gansu, geom: g, name: "Gansu", source: ctx.srcs.roc_1936, t_end: ts(1949, 10, 1), t_start: ts(1928, 10, 1) }
        ], false, null, roc_excl);
      } else if (pkey === "Ningxia" || pkey === "Qinghai") {
        await ctx.addEntity(`jade_roc_${pkey.toLowerCase()}`, [{
          adm_level: 1, endonym: roc_endo[pkey], geom: g, name: pkey,
          source: ctx.srcs.roc_1936, t_end: ts(1949, 10, 1), t_start: ts(1928, 10, 1)
        }], false, null, roc_excl);
      } else if (pkey === "Hebei") {
        let g_mk = manchu_union ? await ju.safeDiff(g, manchu_union) : g;
        await ctx.addEntity("jade_roc_hebei", [
          { adm_level: 1, endonym: roc_endo.Zhili, geom: g, name: "Zhili", source: ctx.srcs.roc_1936, t_end: ts(1928, 6, 1), t_start: ts(1912, 2, 12) },
          { adm_level: 1, endonym: roc_endo.Hebei, geom: g, name: "Hebei", source: ctx.srcs.roc_1936, t_end: ts(1932, 2, 18), t_start: ts(1928, 6, 1) },
          { adm_level: 1, endonym: roc_endo.Hebei, geom: g_mk || g, name: "Hebei", source: ctx.srcs.roc_1936, t_end: ts(1945, 9, 3), t_start: ts(1932, 2, 18) },
          { adm_level: 1, endonym: roc_endo.Hebei, geom: g, name: "Hebei", source: ctx.srcs.roc_1936, t_end: ts(1949, 10, 1), t_start: ts(1945, 9, 3) }
        ], false, null, roc_excl);
      } else if (pkey === "Chahar") {
        let g_mk = manchu_union ? await ju.safeDiff(g, manchu_union) : g;
        await ctx.addEntity("jade_roc_chahar", [
          { adm_level: 1, endonym: roc_endo.Chahar, geom: g, name: "Chahar", source: ctx.srcs.roc_1936, t_end: ts(1932, 2, 18), t_start: ts(1912, 2, 12) },
          { adm_level: 1, endonym: roc_endo.Chahar, geom: g_mk || g, name: "Chahar", source: ctx.srcs.roc_1936, t_end: ts(1945, 9, 3), t_start: ts(1932, 2, 18) },
          { adm_level: 1, endonym: roc_endo.Chahar, geom: g, name: "Chahar", source: ctx.srcs.roc_1936, t_end: ts(1949, 10, 1), t_start: ts(1945, 9, 3) }
        ], false, null, roc_excl);
      } else if (pkey === "Liaoning") {
        await ctx.addEntity("jade_roc_liaoning", [
          { adm_level: 1, endonym: roc_endo.Fengtian, geom: g, name: "Fengtian", source: ctx.srcs.roc_1936, t_end: ts(1929, 2, 1), t_start: ts(1912, 2, 12) },
          { adm_level: 1, endonym: roc_endo.Liaoning, geom: g, name: "Liaoning", source: ctx.srcs.roc_1936, t_end: ts(1932, 2, 18), t_start: ts(1929, 2, 1) },
          { adm_level: 1, endonym: roc_endo.Liaoning, geom: g, name: "Liaoning", source: ctx.srcs.roc_1936, t_end: ts(1949, 10, 1), t_start: ts(1945, 9, 3) }
        ], false, null, roc_excl);
      } else if (pkey === "Jilin" || pkey === "Heilongjiang" || pkey === "Rehe") {
        let nm_disp = (pkey === "Rehe") ? "Rehe (Jehol)" : pkey;
        await ctx.addEntity(`jade_roc_${pkey.toLowerCase()}`, [
          { adm_level: 1, endonym: roc_endo[nm_disp], geom: g, name: nm_disp, source: ctx.srcs.roc_1936, t_end: ts(1932, 2, 18), t_start: ts(1912, 2, 12) },
          { adm_level: 1, endonym: roc_endo[nm_disp], geom: g, name: nm_disp, source: ctx.srcs.roc_1936, t_end: ts(1949, 10, 1), t_start: ts(1945, 9, 3) }
        ], false, null, roc_excl);
      } else if (pkey === "Xikang") {
        let g_xk41 = tibet_1946_mask ? await ju.safeDiff(g, tibet_1946_mask) : g;
        await ctx.addEntity("jade_roc_xikang", [
          { adm_level: 1, endonym: roc_endo["Chuanbian (Xikang)"], geom: g, name: "Chuanbian (Xikang)", source: ctx.srcs.roc_1936, t_end: ts(1939, 1, 1), t_start: ts(1912, 2, 12) },
          { adm_level: 1, endonym: roc_endo.Xikang, geom: g, name: "Xikang", source: ctx.srcs.roc_1936, t_end: ts(1941, 1, 1), t_start: ts(1939, 1, 1) },
          { adm_level: 1, endonym: roc_endo.Xikang, geom: g_xk41 || g, name: "Xikang", source: ctx.srcs.roc_1936, t_end: ts(1949, 12, 7), t_start: ts(1941, 1, 1) }
        ], false, null, roc_excl);
      } else {
        await ctx.addEntity(`jade_roc_${pkey.toLowerCase()}`, [{
          adm_level: 1, endonym: roc_endo[pkey], geom: g, name: pkey,
          source: ctx.srcs.roc_1936, t_end: roc_late_ends[pkey] || ts(1949, 10, 1), t_start: ts(1912, 2, 12)
        }], false, null, roc_excl);
      }
    }

    let twn_union = await lib.uGeoms(Object.values(ctx.gb_twn1));
    if (twn_union) {
      await ctx.addEntity("jade_roc_taiwan_1945", [{
        adm_level: 1, endonym: roc_endo.Taiwan, geom: twn_union, name: "Taiwan Province",
        source: ctx.srcs.roc_1936, t_end: ts(1949, 12, 7), t_start: ts(1945, 10, 25)
      }], true);
    }

    let m1911 = await jl.tracedByName("qing_mongolia_1911_svg");
    let qm_endo = ctx.meta.qing_mongolia_1911_endonyms;
    let mpr30_endo = ctx.meta.mpr_1924_1931_endonyms;
    let bogd_specs = [
      ["tushiyetu", "Tushiyetu Khan Aimag", "Bogd Khan Uul Aimag", ["Tushiyetu Khan Aimag"]],
      ["setsen", "Setsen Khan Aimag", "Khan Khentii Uul Aimag", ["Setsen Khan Aimag", "Dariganga Pasture"]],
      ["sainnoyon", "Sain Noyan Khan Aimag", "Tsetserleg Mandal Uul Aimag", ["Sain Noyan Khan Aimag", "Khovsgol Uriankhai"]],
      ["zasagtu", "Zasagtu Khan Aimag", "Khan Taishir Uul Aimag", ["Zasagtu Khan Aimag"]],
      ["khovd", "Khovd Frontier", "Chandmani Uul Aimag", ["Khovd Frontier"]]
    ];
    for (let i = 0; i < bogd_specs.length; i++) {
      let [cd, nm_bogd, nm_mpr, keys] = bogd_specs[i];
      let gs = keys.map(function (k) { return m1911[k]; }).filter(Boolean);
      if (gs.length > 0) {
        let mg = await lib.uGeoms(gs);
        await ctx.addEntity(`jade_mng_1912_1931_${cd}`, [
          { adm_level: 1, endonym: qm_endo[nm_bogd], geom: mg, name: nm_bogd, source: ctx.srcs.tan_qixiang, t_end: ts(1924, 11, 26), t_start: ts(1912, 1, 1) },
          { adm_level: 1, endonym: mpr30_endo[nm_mpr], geom: mg, name: nm_mpr, source: ctx.srcs.tan_qixiang, t_end: ts(1931, 1, 1), t_start: ts(1924, 11, 26) }
        ]);
      }
    }

    if (m1911["Tannu Uriankhai"]) {
      await ctx.addEntity("jade_tannu_uriankhai_1912", [{
        adm_level: 1, endonym: qm_endo["Tannu Uriankhai"], geom: m1911["Tannu Uriankhai"],
        name: "Tannu Uriankhai", source: ctx.srcs.tan_qixiang, t_end: ts(1921, 8, 14), t_start: ts(1912, 1, 1)
      }]);
    }
  };

  /**
   * Extracts PRC ADM1 (1949-2026) and ADM2 (1982-2026), Taiwan ADM1/ADM2, HK/Macao, and Mongolia ADM1 (1931-2026).
   * @alias jade_modern.addModernPrcTaiwanMongolia
   *
   * @param {Object} arg0_ctx
   */
  let addModernPrcTaiwanMongolia = async function (arg0_ctx) {
    //Convert from parameters
    let ctx = arg0_ctx;

    //Declare local instance variables
    let leiii = await J_ADM3.loadLeiiiPrefectures();
    let prc_meta = ctx.meta.prc_prov_meta;
    let tbls = ju.getJadeTables();
    let t_1956 = ts(1956, 2, 1);
    let t_1982 = ts(1982, 7, 1);
    let t_2026 = ts(2026, 1, 2);

    //Function body
    let by_prov = {};
    for (let i = 0; i < leiii.length; i++) {
      let u = leiii[i];
      let p = u.prov_en;
      if (p === "Hong Kong SAR" || p === "Macao SAR") continue;
      if (!by_prov[p]) by_prov[p] = [];
      by_prov[p].push(u.geometry);
    }

    let prov_geoms = {};
    for (let [p, gs] of Object.entries(by_prov)) {
      prov_geoms[p] = await lib.uGeoms(gs);
    }

    let c11 = {};
    for (let i = 0; i < ctx.chgis_1911_pref.length; i++) {
      let r = ctx.chgis_1911_pref[i];
      c11[r.name] = r.geometry;
    }

    let early_specs = {
      Chahar: [["Xuanhua Fu", "Zhangjiakou Ting", "Dushikou Ting", "Duolunnuo'er Ting", "Chaha'er"], ts(1952, 11, 15)],
      Pingyuan: [["Weihui Fu", "Huaiqing Fu", "Zhangde Fu", "Daming Fu", "Caozhou Fu", "Puzhou"], ts(1952, 11, 15)],
      Rehe: [["Chengde Fu", "Chaoyang Fu", "Chifeng Zhou"], ts(1955, 7, 30)],
      Suiyuan: [["Wulanchabu Meng", "Yikezhao Meng", "Guihuasuiyuan Cheng", "Wuchuan Ting", "Shalaqi Ting", "Tuoketuo Ting", "Qingshuihe Ting", "Helinge'er Ting", "Wuyuan Ting", "Dongsheng Ting"], ts(1954, 6, 19)],
      Xikang: [["Xizangkangbu", "Dengke Fu", "Baan Fu", "Kangding Fu", "Yazhou Fu", "Ningyuan Fu"], ts(1955, 7, 30)]
    };

    let early_geoms = {};
    for (let [pnm, spec] of Object.entries(early_specs)) {
      let [cnames, t_end] = spec;
      let gs = cnames.map(function (n) { return c11[n]; }).filter(Boolean);
      if (gs.length > 0) {
        let eg = await lib.uGeoms(gs);
        early_geoms[pnm] = [eg, t_end];
        let pm = prc_meta[pnm];
        let y_start_e = (pnm === "Xikang") ? ts(1950, 3, 27) : ts(1949, 10, 1);
        await ctx.addEntity(`jade_prc_early_${pnm.toLowerCase()}`, [{
          adm_level: 1, endonym: pm.trad, geom: eg, name: pm.en,
          source: ctx.srcs.prc_nbs, t_end: t_end, t_start: y_start_e
        }], false, null, [7174, 7363, 6933]);
      }
    }

    let provCut = async function (arg0_pnm, arg1_early_mask_names) {
      let g = prov_geoms[arg0_pnm];
      let masks = [];
      for (let i = 0; i < arg1_early_mask_names.length; i++) {
        let m = arg1_early_mask_names[i];
        if (early_geoms[m]) masks.push(early_geoms[m][0]);
      }
      if (masks.length > 0) {
        let um = await lib.uGeoms(masks);
        if (um) g = (await ju.safeDiff(g, um)) || g;
      }
      //Return statement
      return g;
    };

    let alxa_rec = leiii.find(function (u) { return u.code === "prc_152900"; });
    let alxa_g = alxa_rec ? alxa_rec.geometry : null;

    for (let pnm of Object.keys(prov_geoms).sort()) {
      let pm = prc_meta[pnm];
      let g_base = prov_geoms[pnm];
      let ivs = [];

      if (pnm === "Sichuan") {
        let g_with_cq = await lib.uGeoms([g_base, prov_geoms.Chongqing]);
        let g_55 = early_geoms.Xikang ? await ju.safeDiff(g_with_cq, early_geoms.Xikang[0]) : g_with_cq;
        ivs.push(
          { endonym: pm.trad, geom: g_55 || g_with_cq, name: pm.en, t_end: ts(1955, 7, 30), t_start: ts(1949, 12, 27) },
          { endonym: pm.trad, geom: g_with_cq, name: pm.en, t_end: t_1956, t_start: ts(1955, 7, 30) },
          { endonym: pm.simp, geom: g_with_cq, name: pm.en, t_end: ts(1997, 3, 14), t_start: t_1956 },
          { endonym: pm.simp, geom: g_base, name: pm.en, t_end: t_2026, t_start: ts(1997, 3, 14) }
        );
      } else if (pnm === "Chongqing") {
        ivs.push({ endonym: pm.simp, geom: g_base, name: pm.en, t_end: t_2026, t_start: ts(1997, 3, 14) });
      } else if (pnm === "Guangdong") {
        let g_with_hn = await lib.uGeoms([g_base, prov_geoms.Hainan]);
        ivs.push(
          { endonym: pm.trad, geom: g_base, name: pm.en, t_end: ts(1950, 5, 1), t_start: ts(1949, 10, 14) },
          { endonym: pm.trad, geom: g_with_hn, name: pm.en, t_end: t_1956, t_start: ts(1950, 5, 1) },
          { endonym: pm.simp, geom: g_with_hn, name: pm.en, t_end: ts(1988, 4, 13), t_start: t_1956 },
          { endonym: pm.simp, geom: g_base, name: pm.en, t_end: t_2026, t_start: ts(1988, 4, 13) }
        );
      } else if (pnm === "Guangxi") {
        ivs.push(
          { endonym: "廣西省", geom: g_base, name: "Guangxi Province", t_end: t_1956, t_start: ts(1949, 12, 14) },
          { endonym: "广西省", geom: g_base, name: "Guangxi Province", t_end: ts(1958, 3, 5), t_start: t_1956 },
          { endonym: pm.simp, geom: g_base, name: pm.en, t_end: t_2026, t_start: ts(1958, 3, 5) }
        );
      } else if (pnm === "Xinjiang") {
        ivs.push(
          { endonym: "新疆省", geom: g_base, name: "Xinjiang Province", t_end: ts(1955, 10, 1), t_start: ts(1949, 10, 1) },
          { endonym: pm.trad, geom: g_base, name: pm.en, t_end: t_1956, t_start: ts(1955, 10, 1) },
          { endonym: pm.simp, geom: g_base, name: pm.en, t_end: t_2026, t_start: t_1956 }
        );
      } else if (pnm === "Guizhou") {
        ivs.push(
          { endonym: pm.trad, geom: g_base, name: pm.en, t_end: t_1956, t_start: ts(1949, 11, 15) },
          { endonym: pm.simp, geom: g_base, name: pm.en, t_end: t_2026, t_start: t_1956 }
        );
      } else if (pnm === "Yunnan") {
        ivs.push(
          { endonym: pm.trad, geom: g_base, name: pm.en, t_end: t_1956, t_start: ts(1949, 12, 9) },
          { endonym: pm.simp, geom: g_base, name: pm.en, t_end: t_2026, t_start: t_1956 }
        );
      } else if (pnm === "Hainan") {
        ivs.push({ endonym: pm.simp, geom: g_base, name: pm.en, t_end: t_2026, t_start: ts(1988, 4, 13) });
      } else if (pnm === "Hebei") {
        let g_with_tj = await lib.uGeoms([g_base, prov_geoms.Tianjin]);
        let g_52 = await provCut("Hebei", ["Chahar", "Rehe"]);
        let g_55 = await provCut("Hebei", ["Rehe"]);
        ivs.push(
          { endonym: pm.trad, geom: g_52, name: pm.en, t_end: ts(1952, 11, 15), t_start: ts(1949, 10, 1) },
          { endonym: pm.trad, geom: g_55, name: pm.en, t_end: ts(1955, 7, 30), t_start: ts(1952, 11, 15) },
          { endonym: pm.trad, geom: g_base, name: pm.en, t_end: t_1956, t_start: ts(1955, 7, 30) },
          { endonym: pm.simp, geom: g_base, name: pm.en, t_end: ts(1958, 2, 11), t_start: t_1956 },
          { endonym: pm.simp, geom: g_with_tj, name: pm.en, t_end: ts(1967, 1, 2), t_start: ts(1958, 2, 11) },
          { endonym: pm.simp, geom: g_base, name: pm.en, t_end: t_2026, t_start: ts(1967, 1, 2) }
        );
      } else if (pnm === "Tianjin") {
        ivs.push(
          { endonym: pm.trad, geom: g_base, name: pm.en, t_end: t_1956, t_start: ts(1949, 10, 1) },
          { endonym: pm.simp, geom: g_base, name: pm.en, t_end: ts(1958, 2, 11), t_start: t_1956 },
          { endonym: pm.simp, geom: g_base, name: pm.en, t_end: t_2026, t_start: ts(1967, 1, 2) }
        );
      } else if (pnm === "Gansu") {
        let g_with_nx = await lib.uGeoms([g_base, prov_geoms.Ningxia]);
        let g_with_nx_alxa = alxa_g ? await lib.uGeoms([g_with_nx, alxa_g]) : g_with_nx;
        ivs.push(
          { endonym: pm.trad, geom: g_base, name: pm.en, t_end: ts(1954, 6, 19), t_start: ts(1949, 10, 1) },
          { endonym: pm.trad, geom: g_with_nx_alxa, name: pm.en, t_end: t_1956, t_start: ts(1954, 6, 19) },
          { endonym: pm.simp, geom: g_with_nx_alxa, name: pm.en, t_end: ts(1956, 4, 3), t_start: t_1956 },
          { endonym: pm.simp, geom: g_with_nx, name: pm.en, t_end: ts(1958, 10, 25), t_start: ts(1956, 4, 3) },
          { endonym: pm.simp, geom: g_base, name: pm.en, t_end: t_2026, t_start: ts(1958, 10, 25) }
        );
      } else if (pnm === "Ningxia") {
        let g_nx_54 = alxa_g ? await lib.uGeoms([g_base, alxa_g]) : g_base;
        ivs.push(
          { endonym: "寧夏省", geom: g_nx_54, name: "Ningxia Province", t_end: ts(1954, 6, 19), t_start: ts(1949, 10, 1) },
          { endonym: pm.simp, geom: g_base, name: pm.en, t_end: t_2026, t_start: ts(1958, 10, 25) }
        );
      } else if (pnm === "Inner Mongolia") {
        let g_54_raw = await provCut("Inner Mongolia", ["Suiyuan"]);
        let g_54 = (alxa_g ? await ju.safeDiff(g_54_raw, alxa_g) : g_54_raw) || g_54_raw;
        let g_56 = (alxa_g ? await ju.safeDiff(g_base, alxa_g) : g_base) || g_base;
        ivs.push(
          { endonym: pm.trad, geom: g_54, name: pm.en, t_end: ts(1954, 6, 19), t_start: ts(1949, 10, 1) },
          { endonym: pm.trad, geom: g_56, name: pm.en, t_end: t_1956, t_start: ts(1954, 6, 19) },
          { endonym: pm.simp, geom: g_56, name: pm.en, t_end: ts(1956, 4, 3), t_start: ts(1956, 2, 1) },
          { endonym: pm.simp, geom: g_base, name: pm.en, t_end: t_2026, t_start: ts(1956, 4, 3) }
        );
      } else if (pnm === "Liaoning") {
        let g_55 = await provCut("Liaoning", ["Rehe"]);
        ivs.push(
          { endonym: pm.trad, geom: g_55, name: pm.en, t_end: ts(1955, 7, 30), t_start: ts(1949, 10, 1) },
          { endonym: pm.trad, geom: g_base, name: pm.en, t_end: t_1956, t_start: ts(1955, 7, 30) },
          { endonym: pm.simp, geom: g_base, name: pm.en, t_end: t_2026, t_start: t_1956 }
        );
      } else if (pnm === "Henan" || pnm === "Shandong") {
        let g_52 = await provCut(pnm, ["Pingyuan"]);
        ivs.push(
          { endonym: pm.trad, geom: g_52, name: pm.en, t_end: ts(1952, 11, 15), t_start: ts(1949, 10, 1) },
          { endonym: pm.trad, geom: g_base, name: pm.en, t_end: t_1956, t_start: ts(1952, 11, 15) },
          { endonym: pm.simp, geom: g_base, name: pm.en, t_end: t_2026, t_start: t_1956 }
        );
      } else if (pnm === "Tibet") {
        let g_55 = await provCut("Tibet", ["Xikang"]);
        ivs.push(
          { endonym: "西藏地方", geom: g_55, name: "Tibet Region", t_end: ts(1955, 7, 30), t_start: ts(1951, 5, 23) },
          { endonym: "西藏地方", geom: g_base, name: "Tibet Region", t_end: t_1956, t_start: ts(1955, 7, 30) },
          { endonym: "西藏地方", geom: g_base, name: "Tibet Region", t_end: ts(1965, 9, 1), t_start: ts(1956, 2, 1) },
          { endonym: pm.simp, geom: g_base, name: pm.en, t_end: t_2026, t_start: ts(1965, 9, 1) }
        );
      } else {
        ivs.push(
          { endonym: pm.trad, geom: g_base, name: pm.en, t_end: t_1956, t_start: ts(1949, 10, 1) },
          { endonym: pm.simp, geom: g_base, name: pm.en, t_end: t_2026, t_start: t_1956 }
        );
      }

      for (let i = 0; i < ivs.length; i++) {
        ivs[i].adm_level = 1;
        ivs[i].source = ctx.srcs.prc_nbs;
      }
      await ctx.addEntity(
        `jade_prc_prov_${pnm.toLowerCase().replace(/ /g, "_")}`,
        ivs,
        pnm === "Hainan",
        null,
        [7174, 7363, 6933]
      );
    }

    // PRC ADM2 Prefectures & Direct-Controlled Municipalities (1982-2026)
    let leiii_csv = path.join(J_ADM3.JADE_SHARED_DIR, "censuses", "cache", "leiii_census_city_2010-2020_v1.csv");
    let city_zh_by_code = {};
    let csv_rows = J_ADM3.parseCsvRows(fs.readFileSync(leiii_csv, "utf8"));
    for (let i = 0; i < csv_rows.length; i++) {
      let r = csv_rows[i];
      let ad = String(r.city_code || "").trim();
      if (ad) city_zh_by_code[`prc_${ad}`] = String(r.city || "").trim();
    }

    let xpcc_children = {};
    for (let i = 0; i < leiii.length; i++) {
      let u = leiii[i];
      if (u.parent && parseInt(u.created || 1949, 10) > 1982) {
        if (!xpcc_children[u.parent]) xpcc_children[u.parent] = [];
        xpcc_children[u.parent].push([parseInt(u.created, 10), u.geometry]);
      }
    }

    let leiii_fixes = ctx.meta.leiii_name_fixes || {};
    for (let i = 0; i < leiii.length; i++) {
      let u = leiii[i];
      if (u.prov_en === "Hong Kong SAR" || u.prov_en === "Macao SAR") continue;
      let cd = u.code;
      let u_name = leiii_fixes[u.name] || u.name;
      let endo = city_zh_by_code[cd] || "";
      if (!endo) continue;

      if (["Beijing", "Tianjin", "Shanghai", "Chongqing"].includes(u.prov_en)) {
        await ctx.addEntity(
          `jade_${cd}_adm2`,
          [{ adm_level: 2, endonym: endo, geom: u.geometry, name: u_name, source: ctx.srcs.prc_nbs, t_end: t_2026, t_start: t_1982 }],
          false,
          null,
          [7174, 7363, 6933]
        );
        continue;
      }

      let created_yr = parseInt(u.created || 1949, 10);
      let start_ts = (created_yr > 1982) ? ts(created_yr, 1, 1) : t_1982;
      if (xpcc_children[cd]) {
        let ch_sorted = xpcc_children[cd].slice().sort(function (a, b) { return a[0] - b[0]; });
        let cur_ts = t_1982;
        let cur_g = u.geometry;
        let ivs = [];
        let pts = Array.from(new Set(ch_sorted.map(function (x) { return x[0]; }))).sort(function (a, b) { return a - b; });
        for (let x = 0; x < pts.length; x++) {
          let split_y = pts[x];
          let abs_gs = ch_sorted.filter(function (c) { return c[0] >= split_y; }).map(function (c) { return c[1]; });
          let g_snap = await lib.uGeoms([cur_g].concat(abs_gs));
          let split_ts = ts(split_y, 1, 1);
          if (split_ts > cur_ts && g_snap) {
            ivs.push({ adm_level: 2, endonym: endo, geom: g_snap, name: u_name, source: ctx.srcs.prc_nbs, t_end: split_ts, t_start: cur_ts });
          }
          cur_ts = split_ts;
        }
        ivs.push({ adm_level: 2, endonym: endo, geom: cur_g, name: u_name, source: ctx.srcs.prc_nbs, t_end: t_2026, t_start: cur_ts });
        await ctx.addEntity(`jade_${cd}`, ivs, Boolean(u.is_island), null, [7174, 7363, 6933]);
      } else {
        await ctx.addEntity(`jade_${cd}`, [{
          adm_level: 2, endonym: endo, geom: u.geometry, name: u_name,
          source: ctx.srcs.prc_nbs, t_end: t_2026, t_start: start_ts
        }], Boolean(u.is_island), null, [7174, 7363, 6933]);
      }
    }

    // Modern Taiwan ADM1 & ADM2
    let twn_union_mod = await lib.uGeoms(Object.values(ctx.gb_twn1));
    if (twn_union_mod) {
      await ctx.addEntity("jade_twn_prov", [{
        adm_level: 1, endonym: "臺灣省", geom: twn_union_mod, name: "Taiwan Province",
        source: ctx.srcs.gb_twn, t_end: t_2026, t_start: ts(1949, 12, 7)
      }], true, null, [7361]);
    }

    let twn_endo = ctx.meta.taiwan_modern_endonyms;
    let twn_pairs = tbls.twn_pairs;
    let handled_mod = new Set();
    for (let i = 0; i < twn_pairs.length; i++) {
      let [pre_k, mid_k, mod_k] = twn_pairs[i];
      handled_mod.add(mod_k);
      await ctx.addEntity(`jade_twn_${mod_k.toLowerCase().replace(/ /g, "_")}`, [
        { adm_level: 2, endonym: twn_endo[pre_k], geom: ctx.twn_pre2010[pre_k], name: pre_k, source: ctx.srcs.gb_twn, t_end: ts(2010, 12, 25), t_start: t_1982 },
        { adm_level: 2, endonym: twn_endo[mid_k], geom: ctx.twn_2010_2014[mid_k], name: mid_k, source: ctx.srcs.gb_twn, t_end: ts(2014, 12, 25), t_start: ts(2010, 12, 25) },
        { adm_level: 2, endonym: twn_endo[mod_k], geom: ctx.twn_2014_2026[mod_k], name: mod_k, source: ctx.srcs.gb_twn, t_end: t_2026, t_start: ts(2014, 12, 25) }
      ], true);
    }

    let pre_only_twn = ["Taichung County", "Tainan County", "Kaohsiung County"];
    for (let i = 0; i < pre_only_twn.length; i++) {
      let pre_k = pre_only_twn[i];
      await ctx.addEntity(`jade_twn_${pre_k.toLowerCase().replace(/ /g, "_")}`, [{
        adm_level: 2, endonym: twn_endo[pre_k], geom: ctx.twn_pre2010[pre_k], name: pre_k,
        source: ctx.srcs.gb_twn, t_end: ts(2010, 12, 25), t_start: t_1982
      }], true);
    }

    for (let k of Object.keys(ctx.twn_2014_2026).sort()) {
      if (handled_mod.has(k)) continue;
      await ctx.addEntity(
        `jade_twn_${k.toLowerCase().replace(/ /g, "_")}`,
        [{ adm_level: 2, endonym: twn_endo[k], geom: ctx.twn_2014_2026[k], name: k, source: ctx.srcs.gb_twn, t_end: t_2026, t_start: t_1982 }],
        true,
        null,
        (k === "Kinmen") ? [7361] : null
      );
    }

    // Hong Kong & Macao
    let hk_rec = leiii.find(function (u) { return u.prov_en === "Hong Kong SAR"; });
    let mo_rec = leiii.find(function (u) { return u.prov_en === "Macao SAR"; });
    let hk_full = hk_rec ? hk_rec.geometry : null;
    let mo_full = mo_rec ? mo_rec.geometry : null;

    if (hk_full) {
      let hk_isl_ohm = null;
      let hk_kow_ohm = null;
      for (let i = 0; i < ctx.ohm_feats.length; i++) {
        let f = ctx.ohm_feats[i];
        let p = f.properties || {};
        let nm = String(p.name || "");
        let sd = String(p.start_date || "");
        if (nm === "British Hong Kong" && sd.startsWith("1841")) {
          hk_isl_ohm = await lib.repairGeom(f.geometry);
        } else if (nm === "British Hong Kong" && sd.startsWith("1860")) {
          hk_kow_ohm = await lib.repairGeom(f.geometry);
        }
      }
      let g_hki = hk_isl_ohm ? await lib.clipGeom(hk_full, hk_isl_ohm) : hk_full;
      let g_kow_plus = hk_kow_ohm ? await lib.clipGeom(hk_full, hk_kow_ohm) : hk_full;
      await ctx.addEntity("jade_hk_sar", [
        { adm_level: 1, endonym: "英屬香港", geom: g_hki || hk_full, name: "British Hong Kong", source: ctx.srcs.hk_csd, t_end: ts(1860, 10, 18), t_start: ts(1841, 1, 26) },
        { adm_level: 1, endonym: "英屬香港", geom: g_kow_plus || hk_full, name: "British Hong Kong", source: ctx.srcs.hk_csd, t_end: ts(1898, 6, 9), t_start: ts(1860, 10, 18) },
        { adm_level: 1, endonym: "英屬香港", geom: hk_full, name: "British Hong Kong", source: ctx.srcs.hk_csd, t_end: ts(1997, 7, 1), t_start: ts(1898, 6, 9) },
        { adm_level: 1, endonym: "香港特別行政區", geom: hk_full, name: "Hong Kong SAR", source: ctx.srcs.hk_csd, t_end: t_2026, t_start: ts(1997, 7, 1) }
      ], true, true, [7174, 4542, 7722]);
      await ctx.addEntity("jade_hk_adm2", [
        { adm_level: 2, endonym: "英屬香港", geom: hk_full, name: "British Hong Kong", source: ctx.srcs.hk_csd, t_end: ts(1997, 7, 1), t_start: t_1982 },
        { adm_level: 2, endonym: "香港特別行政區", geom: hk_full, name: "Hong Kong SAR", source: ctx.srcs.hk_csd, t_end: t_2026, t_start: ts(1997, 7, 1) }
      ], true, true, [7174, 4542, 7722]);
    }

    if (mo_full) {
      await ctx.addEntity("jade_mo_sar", [
        { adm_level: 1, endonym: "葡屬澳門", geom: mo_full, name: "Portuguese Macao", source: ctx.srcs.mo_dsec, t_end: ts(1999, 12, 20), t_start: ts(1644, 1, 1) },
        { adm_level: 1, endonym: "澳門特別行政區", geom: mo_full, name: "Macao SAR", source: ctx.srcs.mo_dsec, t_end: t_2026, t_start: ts(1999, 12, 20) }
      ], true, true, [7174, 6283, 7706]);
      await ctx.addEntity("jade_mo_adm2", [
        { adm_level: 2, endonym: "葡屬澳門", geom: mo_full, name: "Portuguese Macao", source: ctx.srcs.mo_dsec, t_end: ts(1999, 12, 20), t_start: t_1982 },
        { adm_level: 2, endonym: "澳門特別行政區", geom: mo_full, name: "Macao SAR", source: ctx.srcs.mo_dsec, t_end: t_2026, t_start: ts(1999, 12, 20) }
      ], true, true, [7174, 6283, 7706]);
    }

    // Mongolia Modern Aimags (1931-2026)
    let gb_to_nso = tbls.gb_to_nso;
    let mng_norm = {};
    for (let [k, g] of Object.entries(ctx.gb_mng1)) {
      let nk = gb_to_nso[k] || k;
      mng_norm[nk] = mng_norm[nk] ? await lib.uGeoms([mng_norm[nk], g]) : g;
    }

    let mng_meta = ctx.meta.mongolia_modern_meta;
    let mng_merges = tbls.mng_merges;
    for (let nk of Object.keys(mng_meta).sort()) {
      let mm = mng_meta[nk];
      let segs = mng_merges[nk] || [[1931, 2026, [nk]]];
      let ivs = [];
      for (let i = 0; i < segs.length; i++) {
        let [y0, y1, comp_keys] = segs[i];
        let gs = comp_keys.map(function (ck) { return mng_norm[ck]; }).filter(Boolean);
        let g = (gs.length > 0) ? await lib.uGeoms(gs) : null;
        if (!g) continue;
        let end_day = (y1 >= 2026) ? 2 : 1;
        if (y0 < 1941 && y1 > 1941) {
          ivs.push(
            { adm_level: 1, endonym: mm.mong, geom: g, name: mm.en, source: ctx.srcs.gb_mng, t_end: ts(1941, 3, 25), t_start: ts(y0, 1, 1) },
            { adm_level: 1, endonym: mm.cyrl, geom: g, name: mm.en, source: ctx.srcs.gb_mng, t_end: ts(y1, 1, end_day), t_start: ts(1941, 3, 25) }
          );
        } else {
          let endo = (y1 <= 1941) ? mm.mong : mm.cyrl;
          ivs.push({ adm_level: 1, endonym: endo, geom: g, name: mm.en, source: ctx.srcs.gb_mng, t_end: ts(y1, 1, end_day), t_start: ts(y0, 1, 1) });
        }
      }
      await ctx.addEntity(`jade_mng_mod_${nk.toLowerCase().replace(/-/g, "_")}`, ivs);
    }
  };

  /**
   * Extracts Tier-1 ADM3 historical counties across Tang, Song/Liao, Jin/S.Song, Yuan, Ming, and 1911 Qing.
   * @alias jade_modern.addHistoricalCountiesAdm3
   *
   * @param {Object} arg0_ctx
   */
  let addHistoricalCountiesAdm3 = async function (arg0_ctx) {
    //Convert from parameters
    let ctx = arg0_ctx;

    //Declare local instance variables
    let hist_isl_kw = [
      "qiong", "ya xian", "ya zhou", "ya ", "dan xian", "dan zhou", "danzhou",
      "wan'an", "wanning", "chengmai", "wencheng", "zhoushan", "dinghai",
      "chongming", "nan'ao", "nanao", "haikou", "wenchang"
    ];
    let hw_src = ctx.srcs.hartwell_cnty;
    let late_frontier_provs = new Set(["Xinjiang", "Fengtian", "Jilin", "Heilongjiang"]);
    let q_cnty_src = ctx.srcs.chgis_1911_cnty;
    let tang_steppe_excl = [1880, 1935, 1936, 1983, 1996, 2025, 2105];

    let isHistIsl = function (arg0_nm) {
      let low = arg0_nm.toLowerCase();
      //Return statement
      return hist_isl_kw.some(function (k) { return low.includes(k); });
    };

    //Function body
    let tang_rows = await J_ADM3.loadHartwellCounties(["v5_Hartwell/v5_0741_chin_chn_0741_c.shp"], ctx.hw_zh, jl.loadHartwellLayer);
    for (let i = 0; i < tang_rows.length; i++) {
      let r = tang_rows[i];
      await ctx.addEntity(`jade_tang_cnty_${r.code}`, [{
        adm_level: 3, endonym: r.endonym, geom: r.geometry, name: r.name,
        source: hw_src, t_end: ts(907, 1, 1), t_start: ts(618, 1, 1)
      }], isHistIsl(r.name), null, tang_steppe_excl);
    }

    let song_rows = await J_ADM3.loadHartwellCounties([
      "v5_Hartwell/v5_1080_chin_chn_1080_c.shp",
      "v5_Hartwell/v5_1080_liao_sjd_1080_c.shp"
    ], ctx.hw_zh, jl.loadHartwellLayer);
    for (let i = 0; i < song_rows.length; i++) {
      let r = song_rows[i];
      let cd = r.code;
      let end_yr = cd.startsWith("L") ? 1125 : 1127;
      await ctx.addEntity(`jade_song1080_cnty_${cd}`, [{
        adm_level: 3, endonym: r.endonym, geom: r.geometry, name: r.name,
        source: hw_src, t_end: ts(end_yr, 1, 1), t_start: ts(960, 1, 1)
      }], isHistIsl(r.name));
    }

    let ssong_rows = await J_ADM3.loadHartwellCounties(["v5_Hartwell/v5_1200_chin_chn_1200_c.shp"], ctx.hw_zh, jl.loadHartwellLayer);
    for (let i = 0; i < ssong_rows.length; i++) {
      let r = ssong_rows[i];
      await ctx.addEntity(`jade_ssong_jin_cnty_${r.code}`, [{
        adm_level: 3, endonym: r.endonym, geom: r.geometry, name: r.name,
        source: hw_src, t_end: ts(1271, 1, 1), t_start: ts(1127, 1, 1)
      }], isHistIsl(r.name));
    }

    let yuan_rows = await J_ADM3.loadHartwellCounties(["v5_Hartwell/v5_1290_chin_chn_1290_c.shp"], ctx.hw_zh, jl.loadHartwellLayer);
    for (let i = 0; i < yuan_rows.length; i++) {
      let r = yuan_rows[i];
      await ctx.addEntity(`jade_yuan_cnty_${r.code}`, [{
        adm_level: 3, endonym: r.endonym, geom: r.geometry, name: r.name,
        source: hw_src, t_end: ts(1368, 1, 1), t_start: ts(1271, 1, 1)
      }], isHistIsl(r.name));
    }

    let ming_rows = await J_ADM3.loadHartwellCounties(["v5_Hartwell/v5_1391_chin_chn_1391_c.shp"], ctx.hw_zh, jl.loadHartwellLayer);
    for (let i = 0; i < ming_rows.length; i++) {
      let r = ming_rows[i];
      await ctx.addEntity(`jade_ming_cnty_${r.code}`, [{
        adm_level: 3, endonym: r.endonym, geom: r.geometry, name: r.name,
        source: hw_src, t_end: ts(1644, 1, 1), t_start: ts(1368, 1, 1)
      }], isHistIsl(r.name));
    }

    let q1911_rows = await J_ADM3.loadChgis1911Counties(lib.reprojectXian80Geom);
    for (let i = 0; i < q1911_rows.length; i++) {
      let r = q1911_rows[i];
      let y0 = late_frontier_provs.has(r.lev1_py) ? 1885 : 1860;
      await ctx.addEntity(`jade_qing1911_cnty_${pad4(i + 1)}`, [{
        adm_level: 3, endonym: r.endonym, geom: r.geometry, name: r.name,
        source: q_cnty_src, t_end: ts(1912, 1, 1), t_start: ts(y0, 1, 1)
      }], isHistIsl(r.name));
    }
  };

  /**
   * Extracts modern PRC counties (1982-2026 ADM3), Taiwan ADM2/3 townships, and Mongolia ADM2 sums.
   * @alias jade_modern.addModernAdm2Adm3Subunits
   *
   * @param {Object} arg0_ctx
   */
  let addModernAdm2Adm3Subunits = async function (arg0_ctx) {
    //Convert from parameters
    let ctx = arg0_ctx;

    //Declare local instance variables
    let leiii_fixes = ctx.meta.leiii_county_name_fixes || {};
    let mng2_src = ctx.srcs.gb_mng_adm2;
    let prc10_src = ctx.srcs.prc_leiii_cnty;
    let prc90_src = ctx.srcs.prc_1990_cnty;
    let twn2_src = ctx.srcs.gb_twn_adm2;
    let t_1982_mod = ts(1982, 7, 1);
    let t_2026 = ts(2026, 12, 31);

    //Function body
    let leiii_res = await J_ADM3.loadLeiii20102020Counties(leiii_fixes, J_ADM3.zhPrefectureToLatin);
    let leiii_rows = leiii_res.rows;
    let leiii_by_cd = leiii_res.by_code;

    let prc90_rows = await J_ADM3.loadPrc1990Counties(leiii_by_cd, ctx.s2t_map || {}, lib.reprojectXian80Geom);
    let isl_cd_set = new Set(["310230", "350626", "350128", "370634", "440523", "330322"]);
    for (let i = 0; i < prc90_rows.length; i++) {
      let r = prc90_rows[i];
      let cd = r.gb_code;
      let is_isl = cd.startsWith("46") || cd.slice(0, 4) === "3309" || isl_cd_set.has(cd);
      await ctx.addEntity(`jade_prc1990_cnty_${pad4(r.idx)}`, [{
        adm_level: 3, endonym: r.endonym, geom: r.geometry, name: r.name,
        source: prc90_src, t_end: ts(2010, 1, 1), t_start: t_1982_mod
      }], is_isl, null, [7174, 7363, 6933]);
    }

    for (let i = 0; i < leiii_rows.length; i++) {
      let r = leiii_rows[i];
      await ctx.addEntity(`jade_prc2010_cnty_${r.county_code}`, [{
        adm_level: 3, endonym: r.endonym, geom: r.geometry, name: r.name,
        source: prc10_src, t_end: t_2026, t_start: ts(2010, 1, 1)
      }], Boolean(r.is_island), null, [7174, 7363, 6933]);
    }

    let twn_rows = await J_ADM3.loadTaiwanAdm2Townships();
    for (let i = 0; i < twn_rows.length; i++) {
      let r = twn_rows[i];
      await ctx.addEntity(`jade_twn_adm3_${pad3(r.idx)}`, [{
        adm_level: 3, endonym: r.endonym, geom: r.geometry, name: r.name,
        source: twn2_src, t_end: t_2026, t_start: t_1982_mod
      }], true, null, [7361]);
    }

    let mng_rows = await J_ADM3.loadMongoliaAdm2Sums();
    for (let i = 0; i < mng_rows.length; i++) {
      let r = mng_rows[i];
      await ctx.addEntity(`jade_mng_adm2_${pad3(r.idx)}`, [{
        adm_level: 2, endonym: r.endonym, geom: r.geometry, name: r.name,
        source: mng2_src, t_end: t_2026, t_start: t_1982_mod
      }]);
    }
  };

  let jade_modern = {
    addHistoricalCountiesAdm3: addHistoricalCountiesAdm3,
    addModernAdm2Adm3Subunits: addModernAdm2Adm3Subunits,
    addModernPrcTaiwanMongolia: addModernPrcTaiwanMongolia,
    addRepublicanAndManchukuo: addRepublicanAndManchukuo
  };

  if (typeof global !== "undefined") global.jade_modern = jade_modern;
  if (typeof module !== "undefined" && module.exports) module.exports = jade_modern;
}
