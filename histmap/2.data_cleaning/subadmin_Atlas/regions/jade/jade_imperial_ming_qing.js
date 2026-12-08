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
   * Extracts Tang (618-907), N.Song & Liao (960-1127), Jin & S.Song (1127-1271), Yuan (1271-1368).
   * @alias jade_imperial_ming_qing.addMiddleImperialHartwell
   *
   * @param {Object} arg0_ctx
   */
  let addMiddleImperialHartwell = async function (arg0_ctx) {
    let ctx = arg0_ctx;
    let hw_src = ctx.srcs.hartwell;

    // 1. Tang 0741
    let tang_steppe_mask = await lib.uGeoms([
      ctx.steppe_pool.w_steppe,
      ctx.steppe_pool.c_steppe,
      ctx.steppe_pool.e_steppe,
      ctx.steppe_pool.manchuria_n
    ]);
    let tang_steppe_excl = [1880, 1935, 1936, 1983, 1996, 2025, 2105];
    let tang_circ_shps = jl.listHartwellShps("v5_0741_circ_");
    let tang_circs = await jl.loadHartwellLayer(tang_circ_shps, true, ctx.hw_zh);
    for (let i = 0; i < tang_circs.length; i++) {
      let r = tang_circs[i];
      let g_dao = r.geometry;
      if (tang_steppe_mask) {
        let gd = await ju.safeDiff(g_dao, tang_steppe_mask);
        if (gd && (await lib.approxKm2(gd)) >= 5000.0) g_dao = gd;
      }
      if (r.name === "Guannei Dao") g_dao = await ju.dropFarStrayParts(g_dao, 10.0);
      await ctx.addEntity(
        `jade_tang_dao_${pad2(i + 1)}`,
        [{
          adm_level: 1, endonym: r.endonym, geom: g_dao, name: r.name,
          source: hw_src, t_end: ts(907, 1, 1), t_start: ts(618, 1, 1)
        }],
        false,
        null,
        tang_steppe_excl
      );
    }

    let tang_prefs = await jl.loadHartwellLayer(["v5_Hartwell/v5_0741_chin_chn_0741_p.shp"], true, ctx.hw_zh);
    let tang_isl_kws = ["qiong", "ya", "dan", "wan'an", "zhoushan"];
    for (let i = 0; i < tang_prefs.length; i++) {
      let r = tang_prefs[i];
      let nm_low = r.name.toLowerCase();
      if (nm_low.includes("annan") && (await lib.approxKm2(r.geometry)) > 50000) continue;
      let is_protectorate = ["duhufu", "daduhufu", "dudufu", "xi (xiwu)"].some(function (k) { return nm_low.includes(k); });
      let g_pref = r.geometry;
      if (!is_protectorate && tang_steppe_mask) {
        let gp = await ju.safeDiff(g_pref, tang_steppe_mask);
        if (gp && (await lib.approxKm2(gp)) >= 200.0) g_pref = gp;
      }
      await ctx.addEntity(
        `jade_tang_pref_${pad3(i + 1)}`,
        [{
          adm_level: 2, endonym: r.endonym, geom: g_pref, name: r.name,
          source: hw_src, t_end: ts(907, 1, 1), t_start: ts(618, 1, 1)
        }],
        tang_isl_kws.some(function (k) { return nm_low.includes(k); }),
        null,
        is_protectorate ? null : tang_steppe_excl
      );
    }

    // 2. Northern Song & Liao 1080
    let liao_prefs = await jl.loadHartwellLayer(["v5_Hartwell/v5_1080_indp_liao_1080.shp"], true, ctx.hw_zh);
    let liao_dao_geoms = {};
    let liao_dao_ch = {};
    for (let i = 0; i < liao_prefs.length; i++) {
      let lr = liao_prefs[i];
      if (lr.prov_py && lr.prov_ch && !lr.name.toLowerCase().includes("weimo")) {
        if (!liao_dao_geoms[lr.prov_py]) liao_dao_geoms[lr.prov_py] = [];
        liao_dao_geoms[lr.prov_py].push(lr.geometry);
        liao_dao_ch[lr.prov_py] = lr.prov_ch;
      }
    }
    let liao_keys = Object.keys(liao_dao_geoms).sort();
    for (let i = 0; i < liao_keys.length; i++) {
      let d_py = liao_keys[i];
      let dg = await lib.uGeoms(liao_dao_geoms[d_py]);
      if (d_py === "Shangjing Dao") dg = await ju.dropFarStrayParts(dg, 10.0);
      if (dg) {
        await ctx.addEntity(`jade_liao_dao_${pad2(i + 1)}`, [{
          adm_level: 1, endonym: liao_dao_ch[d_py], geom: dg, name: d_py,
          source: hw_src, t_end: ts(1125, 1, 1), t_start: ts(960, 1, 1)
        }]);
      }
    }

    let song_lus = await jl.loadHartwellLayer(["v5_Hartwell/v5_1080_chin_chn_1080_l.shp"], true, ctx.hw_zh);
    for (let i = 0; i < song_lus.length; i++) {
      let r = song_lus[i];
      if (liao_dao_geoms[r.name] !== undefined) continue;
      let g_lu = r.geometry;
      if (r.name === "Shangjing Dao") g_lu = await ju.dropFarStrayParts(g_lu, 10.0);
      await ctx.addEntity(`jade_song_lu_${pad2(i + 1)}`, [{
        adm_level: 1, endonym: r.endonym, geom: g_lu, name: r.name,
        source: hw_src, t_end: ts(1127, 1, 1), t_start: ts(960, 1, 1)
      }]);
    }

    let seen_1080_codes = new Set();
    let song_prefs = await jl.loadHartwellLayer(["v5_Hartwell/v5_1080_chin_chn_1080_p.shp"], true, ctx.hw_zh);
    for (let i = 0; i < song_prefs.length; i++) {
      let r = song_prefs[i];
      if (seen_1080_codes.has(r.code) || r.name.toLowerCase().includes("weimo")) continue;
      seen_1080_codes.add(r.code);
      await ctx.addEntity(`jade_song1080_pref_${pad3(i + 1)}`, [{
        adm_level: 2, endonym: r.endonym, geom: r.geometry, name: r.name,
        source: hw_src, t_end: ts(1127, 1, 1), t_start: ts(960, 1, 1)
      }]);
    }

    // 3. Jin & Southern Song 1200
    let ssong_lus = await jl.loadHartwellLayer(["v5_Hartwell/v5_1200_chin_chn_1200_l.shp"], true, ctx.hw_zh);
    for (let i = 0; i < ssong_lus.length; i++) {
      let r = ssong_lus[i];
      await ctx.addEntity(`jade_ssong_jin_lu_${pad2(i + 1)}`, [{
        adm_level: 1, endonym: r.endonym, geom: r.geometry, name: r.name,
        source: hw_src, t_end: ts(1271, 1, 1), t_start: ts(1127, 1, 1)
      }]);
    }
    let ssong_prefs = await jl.loadHartwellLayer(["v5_Hartwell/v5_1200_chin_chn_1200_p.shp"], true, ctx.hw_zh);
    for (let i = 0; i < ssong_prefs.length; i++) {
      let r = ssong_prefs[i];
      await ctx.addEntity(`jade_ssong_jin_pref_${pad3(i + 1)}`, [{
        adm_level: 2, endonym: r.endonym, geom: r.geometry, name: r.name,
        source: hw_src, t_end: ts(1271, 1, 1), t_start: ts(1127, 1, 1)
      }]);
    }

    // 4. Yuan 1290
    let yuan_sheng = await jl.loadHartwellLayer(["v5_Hartwell/v5_1290_chin_chn_1290_s.shp"], true, ctx.hw_zh);
    let other_yuan_3455 = await lib.uGeoms(
      yuan_sheng.filter(function (x) {
        return !["Lingbei Xingsheng", "Liaoyang Xingsheng", "Beiting Dependent State"].includes(x.name);
      }).map(function (x) { return x.geometry; })
    );
    let yuan_1300_df = await ctx.defactoUnion(ts(1300, 7, 1), [3455], null, [70, 17, 146, 66]);
    let non_yuan_1300 = await lib.uGeoms([
      other_yuan_3455,
      await ctx.defactoUnion(ts(1300, 7, 1), [3447, 3452, 3459], null, [70, 17, 146, 66])
    ]);
    let lingbei_raw_obj = yuan_sheng.find(function (x) { return x.name === "Lingbei Xingsheng"; });
    let liaoyang_raw_obj = yuan_sheng.find(function (x) { return x.name === "Liaoyang Xingsheng"; });
    let lingbei_raw_g = lingbei_raw_obj ? lingbei_raw_obj.geometry : null;
    let liaoyang_raw_g = liaoyang_raw_obj ? liaoyang_raw_obj.geometry : null;
    let lingbei_seed = await lib.uGeoms([
      lingbei_raw_g,
      ctx.steppe_pool.w_steppe,
      ctx.steppe_pool.c_steppe,
      ctx.steppe_pool.e_steppe
    ]);
    let north_scope = await lib.uGeoms([
      GeosFramework.makeBox(70, 41.5, 146, 66),
      liaoyang_raw_g ? await GeosFramework.buffer(liaoyang_raw_g, 0.2) : null
    ]);
    let yuan_n_df = (yuan_1300_df && north_scope) ? await lib.clipGeom(yuan_1300_df, north_scope) : yuan_1300_df;
    let yuan_n_parts = yuan_n_df ? await ju.voronoiPartitionTarget(
      yuan_n_df,
      [
        ["Liaoyang Xingsheng", liaoyang_raw_g],
        ["Lingbei Xingsheng", lingbei_seed || lingbei_raw_g]
      ],
      non_yuan_1300
    ) : {};
    let lingbei_clean = await ju.dropFarStrayParts(yuan_n_parts["Lingbei Xingsheng"] || null, 10.0, 5.0, null, null, 83.0);
    let liaoyang_clean = await ju.dropFarStrayParts(yuan_n_parts["Liaoyang Xingsheng"] || null, 10.0, 5.0, null, null, 115.0);

    for (let i = 0; i < yuan_sheng.length; i++) {
      let r = yuan_sheng[i];
      let g_ys = r.geometry;
      if (r.name === "Lingbei Xingsheng" && lingbei_clean) g_ys = lingbei_clean;
      else if (r.name === "Liaoyang Xingsheng" && liaoyang_clean) g_ys = liaoyang_clean;
      await ctx.addEntity(`jade_yuan_sheng_${pad2(i + 1)}`, [{
        adm_level: 1, endonym: r.endonym, geom: g_ys, name: r.name,
        source: hw_src, t_end: ts(1368, 1, 1), t_start: ts(1271, 1, 1)
      }]);
    }

    let yuan_circ_shps = ["v5_Hartwell/v5_1290_chin_chn_1290_l.shp", "v5_Hartwell/v5_1290_circ_lb_1290_l.shp"];
    let yuan_lus = await jl.loadHartwellLayer(yuan_circ_shps, true, ctx.hw_zh);
    let seen_y_nm = new Set();
    let yuan_lu_geoms = [];
    for (let i = 0; i < yuan_lus.length; i++) {
      let r = yuan_lus[i];
      if (seen_y_nm.has(r.name)) continue;
      seen_y_nm.add(r.name);
      yuan_lu_geoms.push(r.geometry);
      await ctx.addEntity(`jade_yuan_lu_${pad3(i + 1)}`, [{
        adm_level: 2, endonym: r.endonym, geom: r.geometry, name: r.name,
        source: hw_src, t_end: ts(1368, 1, 1), t_start: ts(1271, 1, 1)
      }]);
    }
    if (yuan_lu_geoms.length > 0 && (lingbei_clean || liaoyang_clean)) {
      let yuan_lu_u = await lib.uGeoms(yuan_lu_geoms);
      if (lingbei_clean) {
        let lingbei_adm2 = yuan_lu_u ? await ju.safeDiff(lingbei_clean, yuan_lu_u) : lingbei_clean;
        lingbei_adm2 = await ju.dropFarStrayParts(lingbei_adm2, 10.0, 5.0, null, null, 83.0);
        if (lingbei_adm2 && (await lib.approxKm2(lingbei_adm2)) >= 1000.0) {
          await ctx.addEntity("jade_yuan_lingbei_adm2", [{
            adm_level: 2, endonym: "嶺北行省直轄部", geom: lingbei_adm2,
            name: "Lingbei Frontier (Karakorum)", source: hw_src,
            t_end: ts(1368, 1, 1), t_start: ts(1271, 1, 1)
          }]);
        }
      }
      if (liaoyang_clean) {
        let liaoyang_adm2 = yuan_lu_u ? await ju.safeDiff(liaoyang_clean, yuan_lu_u) : liaoyang_clean;
        liaoyang_adm2 = await ju.dropFarStrayParts(liaoyang_adm2, 10.0, 5.0, null, null, 115.0);
        if (liaoyang_adm2 && (await lib.approxKm2(liaoyang_adm2)) >= 1000.0) {
          await ctx.addEntity("jade_yuan_liaoyang_n_adm2", [{
            adm_level: 2, endonym: "遼陽黑龍江・松花江道", geom: liaoyang_adm2,
            name: "Liaoyang Amur-Songhua Domain", source: hw_src,
            t_end: ts(1368, 1, 1), t_start: ts(1271, 1, 1)
          }]);
        }
      }
    }
  };

  /**
   * Extracts Ming Dynasty (1368-1644) Sheng/Dusi (ADM1), CHGIS v6 Time-Series Prefs (ADM2), & Steppe.
   * @alias jade_imperial_ming_qing.addMing
   *
   * @param {Object} arg0_ctx
   */
  let addMing = async function (arg0_ctx) {
    let ctx = arg0_ctx;
    let gz_prefs = await jl.loadHartwellLayer(["v5_Hartwell/v5_1391_pref_gz_1391_p.shp"], true, ctx.hw_zh);
    let gz_geom = gz_prefs.length > 0 ? await lib.uGeoms(gz_prefs.map(function (r) { return r.geometry; })) : null;
    let skip_ming_kws = ["wusizang", "duogan", "dada", "duohuolati", "tulufan", "yilibali", "nu'ergan", "liaodong"];

    let ming_sheng = await jl.loadHartwellLayer(["v5_Hartwell/v5_1391_chin_chn_1391_s.shp"], true, ctx.hw_zh);
    for (let i = 0; i < ming_sheng.length; i++) {
      let r = ming_sheng[i];
      let nm = r.name;
      let endo = r.endonym;
      if (skip_ming_kws.some(function (k) { return nm.toLowerCase().includes(k); })) continue;
      let g = r.geometry;
      if (nm === "Jingshi Sheng") {
        await ctx.addEntity("jade_ming_beizhili", [
          { adm_level: 1, endonym: "北平布政使司", geom: g, name: "Beiping Buzhengshisi", source: ctx.srcs.hartwell, t_end: ts(1403, 1, 1), t_start: ts(1369, 1, 1) },
          { adm_level: 1, endonym: "北直隸", geom: g, name: "Beizhili (Northern Metropolitan)", source: ctx.srcs.hartwell, t_end: ts(1644, 1, 1), t_start: ts(1403, 1, 1) }
        ]);
      } else if (nm === "Nanjing Sheng") {
        await ctx.addEntity("jade_ming_nanzhili", [
          { adm_level: 1, endonym: "京師", geom: g, name: "Jingshi (Nanjing)", source: ctx.srcs.hartwell, t_end: ts(1421, 1, 1), t_start: ts(1369, 1, 1) },
          { adm_level: 1, endonym: "南直隸", geom: g, name: "Nanzhili (Southern Metropolitan)", source: ctx.srcs.hartwell, t_end: ts(1644, 1, 1), t_start: ts(1421, 1, 1) }
        ]);
      } else if (nm === "Guizhou Sheng" && gz_geom) {
        await ctx.addEntity("jade_ming_guizhou", [{
          adm_level: 1, endonym: "貴州布政使司", geom: gz_geom,
          name: "Guizhou Buzhengshisi", source: ctx.srcs.hartwell,
          t_end: ts(1644, 1, 1), t_start: ts(1413, 1, 1)
        }]);
      } else if (nm === "Sichuan Sheng") {
        await ctx.addEntity(
          `jade_ming_sheng_${pad2(i + 1)}`,
          [{
            adm_level: 1, endonym: endo, geom: g, name: nm,
            source: ctx.srcs.hartwell, t_end: ts(1644, 1, 1), t_start: ts(1371, 1, 1)
          }],
          false,
          null,
          [3455, 3920]
        );
      } else {
        await ctx.addEntity(`jade_ming_sheng_${pad2(i + 1)}`, [{
          adm_level: 1, endonym: endo, geom: g, name: nm,
          source: ctx.srcs.hartwell, t_end: ts(1644, 1, 1), t_start: ts(1369, 1, 1)
        }]);
      }
    }

    let nurgan_g = null;
    let liaodong_g = null;
    for (let i = 0; i < ctx.ohm_feats.length; i++) {
      let f = ctx.ohm_feats[i];
      let p = f.properties || {};
      let nm = ju.cleanLatin(p.name);
      if (nm === "Nurgan RMC" || nm === "Liaodong RMC") {
        let g = await lib.repairGeom(f.geometry);
        if (!g) continue;
        if (nm.includes("Nurgan")) nurgan_g = g;
        else liaodong_g = g;
        let y0 = nm.includes("Nurgan") ? 1409 : 1375;
        let y1 = nm.includes("Nurgan") ? 1435 : 1621;
        let endo = nm.includes("Nurgan") ? "奴兒干都司" : "遼東都司";
        await ctx.addEntity(
          `jade_ohm_${nm.toLowerCase().replace(/ /g, "_")}`,
          [{
            adm_level: 1, endonym: endo, geom: g, name: nm,
            source: ctx.srcs.ohm, t_end: ts(y1, 1, 1), t_start: ts(y0, 1, 1)
          }],
          false,
          null,
          [3825, 4731, 4824]
        );
      }
    }

    // 2. Ming ADM2 Prefectures
    let anxi_obj = ctx.chgis_1820_pref.find(function (r) { return r.name === "Anxi Zhou"; });
    let anxi_ch18 = anxi_obj ? anxi_obj.geometry : null;
    let suzhou_1450 = await lib.uGeoms(
      ctx.chgis_ts.filter(function (r) {
        return r.beg <= 1450 && r.end >= 1450 && ["Suzhou Wei", "Ganzhou Wei", "Shandan Wei", "Yongchang Wei"].includes(r.name);
      }).map(function (r) { return r.geometry; })
    );
    let ming_amdo_turfan = await lib.uGeoms([ctx.tibet_triad.amdo, ctx.steppe_pool.turfan]);
    let ming_grps = await jl.groupNonOverlappingChgis(ctx.chgis_ts, "ming_pref", 1368, 1644, 2, ctx.srcs.chgis_ts);
    for (let i = 0; i < ming_grps.length; i++) {
      let [g_uid, g_ivs, g_isl, g_rem] = ming_grps[i];
      if (g_uid.includes("handong_wei") && anxi_ch18) {
        let hw_mask = anxi_ch18;
        if (suzhou_1450) hw_mask = (await ju.safeDiff(hw_mask, suzhou_1450)) || hw_mask;
        if (ming_amdo_turfan) hw_mask = (await ju.safeDiff(hw_mask, ming_amdo_turfan)) || hw_mask;
        let new_ivs = [];
        for (let xi = 0; xi < g_ivs.length; xi++) {
          let iv2 = Object.assign({}, g_ivs[xi]);
          let gh = await lib.clipGeom(iv2.geom, hw_mask);
          iv2.geom = (gh && (await lib.approxKm2(gh)) >= 200.0) ? gh : hw_mask;
          new_ivs.push(iv2);
        }
        await ctx.addEntity(g_uid, new_ivs, g_isl, g_rem);
      } else {
        await ctx.addEntity(g_uid, g_ivs, g_isl, g_rem);
      }
    }

    // 3. Ming Steppe, Xinjiang & Manchuria (1368-1644)
    let m1636 = await jl.tracedByName("mongolia_1636_svg");
    let m1636_endo = ctx.meta.mongolia_1636_endonyms;
    let sp = ctx.steppe_pool;
    let im_u = await lib.uGeoms([sp.inner_w, sp.inner_e]);
    let g_manchu_core = m1636["Qing Empire (with Chahars, Khorchin, Hohhot & Ordos)"] || null;
    if (g_manchu_core && im_u) g_manchu_core = (await ju.safeDiff(g_manchu_core, im_u)) || g_manchu_core;
    let g_setsen_m = m1636["Setsen Khanate (with Barga)"] || null;
    let g_tusheet_m = m1636["Tusheet Khanate (with Alasha & Tumeds)"] || null;
    if (im_u) {
      if (g_setsen_m) g_setsen_m = (await ju.safeDiff(g_setsen_m, im_u)) || g_setsen_m;
      if (g_tusheet_m) g_tusheet_m = (await ju.safeDiff(g_tusheet_m, im_u)) || g_tusheet_m;
    }
    g_tusheet_m = await ju.dropFarStrayParts(g_tusheet_m, 7.5);

    let ch_ming_1500 = await lib.uGeoms(
      ctx.chgis_ts.filter(function (r) { return r.beg <= 1500 && r.end >= 1500; }).map(function (r) { return r.geometry; })
    );
    let collectEmittedAt = async function (arg0_ts_val) {
      let gs = [];
      for (let i = 0; i < ctx.entities_raw.length; i++) {
        let [uid, ivs] = ctx.entities_raw[i];
        if (!uid.startsWith("jade_ming_")) continue;
        for (let xi = 0; xi < ivs.length; xi++) {
          let iv = ivs[xi];
          if (iv.adm_level === 2 && iv.geom && iv.t_start <= arg0_ts_val && arg0_ts_val < iv.t_end) {
            gs.push(iv.geom);
          }
        }
      }
      //Return statement
      return lib.uGeoms(gs);
    };
    let ming_emitted_1500 = await collectEmittedAt(ts(1500, 7, 1));
    let ming_emitted_1600 = await collectEmittedAt(ts(1600, 7, 1));

    let amdo_raw_g = ctx.tibet_triad.amdo;
    let amdo_3780_df = await lib.uGeoms([
      await ctx.defactoUnion(ts(1400, 7, 1), [3780]),
      await ctx.defactoUnion(ts(1500, 7, 1), [3780]),
      await ctx.defactoUnion(ts(1600, 7, 1), [3780])
    ]);
    let ming_3820_df = await lib.uGeoms([
      await ctx.defactoUnion(ts(1400, 7, 1), [3820]),
      await ctx.defactoUnion(ts(1500, 7, 1), [3820]),
      await ctx.defactoUnion(ts(1600, 7, 1), [3820])
    ]);
    if (amdo_raw_g) {
      let amdo_ming_g = amdo_3780_df ? await lib.clipGeom(amdo_raw_g, amdo_3780_df) : amdo_raw_g;
      for (let mk_am of [ming_emitted_1500, ming_emitted_1600, sp.turfan]) {
        if (amdo_ming_g && mk_am) amdo_ming_g = (await ju.safeDiff(amdo_ming_g, mk_am)) || amdo_ming_g;
      }
      if (amdo_ming_g && (await lib.approxKm2(amdo_ming_g)) >= 500.0) {
        await ctx.addEntity(
          "jade_ming_amdo_adm2",
          [{
            adm_level: 2, endonym: ctx.meta.tibet_triad_endonyms.amdo,
            geom: amdo_ming_g, name: "Amdo (mDo-smad)",
            source: ctx.srcs.tan_qixiang, t_end: ts(1644, 1, 1), t_start: ts(1368, 1, 1)
          }],
          false,
          null,
          [3820]
        );
      }
      if (ming_3820_df) {
        let buf_am = await GeosFramework.buffer(amdo_raw_g, 2.2);
        let qaidam_base = buf_am ? await lib.clipGeom(buf_am, ming_3820_df) : null;
        let qaidam_1500 = qaidam_base;
        for (let mk_qd of [ming_emitted_1500, sp.turfan, amdo_ming_g]) {
          if (qaidam_1500 && mk_qd) qaidam_1500 = await ju.safeDiff(qaidam_1500, mk_qd);
        }
        qaidam_1500 = await ju.dropFarStrayParts(qaidam_1500, 8.0, 0.50);
        let qaidam_1600 = qaidam_base;
        for (let mk_qd of [ming_emitted_1600, sp.turfan, amdo_ming_g]) {
          if (qaidam_1600 && mk_qd) qaidam_1600 = await ju.safeDiff(qaidam_1600, mk_qd);
        }
        qaidam_1600 = await ju.dropFarStrayParts(qaidam_1600, 8.0, 0.50);
        let qaidam_ivs = [];
        if (qaidam_1500 && (await lib.approxKm2(qaidam_1500)) >= 500.0) {
          qaidam_ivs.push({
            adm_level: 2, endonym: "柴達木・罕東左衛", geom: qaidam_1500,
            name: "Qaidam and Handong Left Guard", source: ctx.srcs.tan_qixiang,
            t_end: ts(1514, 1, 1), t_start: ts(1368, 1, 1)
          });
        }
        if (qaidam_1600 && (await lib.approxKm2(qaidam_1600)) >= 500.0) {
          qaidam_ivs.push({
            adm_level: 2, endonym: "柴達木・罕東左衛", geom: qaidam_1600,
            name: "Qaidam and Handong Left Guard", source: ctx.srcs.tan_qixiang,
            t_end: ts(1644, 1, 1), t_start: ts(1514, 1, 1)
          });
        }
        if (qaidam_ivs.length > 0) await ctx.addEntity("jade_ming_qaidam_adm2", qaidam_ivs, false, null, [3780, 3880]);
      }
    }

    let ny_1500_df = await lib.uGeoms([
      await ctx.defactoUnion(ts(1400, 7, 1), [3825]),
      await ctx.defactoUnion(ts(1500, 7, 1), [3825]),
      await ctx.defactoUnion(ts(1600, 7, 1), [3825])
    ]);
    let oirat_1500_df = await lib.uGeoms([
      await ctx.defactoUnion(ts(1400, 7, 1), [3910]),
      await ctx.defactoUnion(ts(1500, 7, 1), [3910]),
      await ctx.defactoUnion(ts(1600, 7, 1), [3910])
    ]);
    let ming_1500_df = await ctx.defactoUnion(ts(1500, 7, 1), [3820]);
    let ming_steppe_rim_df = await lib.uGeoms([
      await ctx.defactoUnion(ts(1400, 7, 1), [3820]),
      ming_1500_df,
      await ctx.defactoUnion(ts(1600, 7, 1), [3820])
    ]);
    if (ming_steppe_rim_df) {
      let ming_rim_mask = await lib.uGeoms([im_u, sp.hexi_oirat]);
      if (ming_rim_mask) {
        let rim_buf = await GeosFramework.buffer(ming_rim_mask, 2.5);
        if (rim_buf) ming_steppe_rim_df = await lib.clipGeom(ming_steppe_rim_df, rim_buf);
      }
    }
    let steppe_n_1500_df = await lib.uGeoms([ny_1500_df, oirat_1500_df, ming_steppe_rim_df]);
    let tibet_ming_u = await lib.uGeoms(Object.values(ctx.tibet_triad));

    let daur_raw = m1636["Daurs, Solon & Heilongjiang Peoples"] || null;
    let g_daur_west = null;
    let g_wild_jurchen = null;
    if (daur_raw) {
      if (ny_1500_df) g_daur_west = await lib.clipGeom(daur_raw, ny_1500_df);
      let wj_base = ny_1500_df ? await ju.safeDiff(daur_raw, ny_1500_df) : daur_raw;
      if (wj_base && ming_1500_df) g_wild_jurchen = await lib.clipGeom(wj_base, ming_1500_df);
      if (!g_wild_jurchen) g_wild_jurchen = wj_base;
      for (let mk of [g_manchu_core, liaodong_g, ch_ming_1500, im_u]) {
        if (g_wild_jurchen && mk) g_wild_jurchen = (await ju.safeDiff(g_wild_jurchen, mk)) || g_wild_jurchen;
      }
    }

    let ming_fixed_mask = await lib.uGeoms([
      ch_ming_1500, g_wild_jurchen, g_manchu_core, liaodong_g,
      sp.turfan, sp.yarkent, sp.hexi_oirat, tibet_ming_u
    ]);
    let steppe_parts_1500 = await ju.voronoiPartitionTarget(
      steppe_n_1500_df,
      [
        ["setsen", g_setsen_m],
        ["tusheet", g_tusheet_m],
        ["zasagt", m1636["Zasagt Khanate"]],
        ["altan", m1636["Altan Khanate (Khotogoid)"]],
        ["dzungar", sp.dzungar_basin],
        ["barga_daur", g_daur_west],
        ["im_w", sp.inner_w],
        ["im_e", sp.inner_e]
      ],
      ming_fixed_mask
    );
    let g_dzungar_m = steppe_parts_1500.dzungar || sp.dzungar_basin;
    if (g_dzungar_m && sp.dzungar_basin) {
      let dz_m_env = await GeosFramework.buffer(sp.dzungar_basin, 3.5);
      let dz_m_clip = dz_m_env ? await lib.clipGeom(g_dzungar_m, dz_m_env) : null;
      if (dz_m_clip && (await lib.approxKm2(dz_m_clip)) >= 5000.0) g_dzungar_m = dz_m_clip;
    }

    let ming_steppe_specs = [
      ["dzungar", "Four Oirat Confederacy (Dzungaria)", "Dzungar Khanate (Oirat)", g_dzungar_m, 1550, null],
      ["altan", "Western Northern Yuan (Altai-Hangai)", "Altan Khanate (Khotogoid)", steppe_parts_1500.altan || null, 1550, null],
      ["zasagt", "Northern Yuan Western Tumen (Zasagt)", "Zasagt Khanate (Khalkha)", steppe_parts_1500.zasagt || null, 1550, null],
      ["tusheet", "Northern Yuan Royal Ordu (Orkhon)", "Tusheet Khanate (Khalkha)", steppe_parts_1500.tusheet || null, 1550, null],
      ["setsen", "Uriankhai & Eastern Mongols (Kherlen)", "Setsen Khanate (with Barga)", steppe_parts_1500.setsen || null, 1550, null],
      ["im_w", "Ordos & Yinshan Mongols", "Tumed & Ordos Khanates (Hohhot)", steppe_parts_1500.im_w || sp.inner_w, 1550, null],
      ["im_e", "Three Guards of Uriankhai (Xiliao)", "Chahar Khanate & Khorchin (Xiliao)", steppe_parts_1500.im_e || sp.inner_e, 1550, null],
      ["turfan", "Moghulistan Turfan & Kara Del (Hami)", "Turfan Khanate", sp.turfan, 1550, null],
      ["yarkent", "Moghulistan Kashgar & Yarkent", "Yarkent Khanate", sp.yarkent, 1550, null],
      ["hexi", "Chigil & Hexi Mongol Guards", "Tumeds (Hexi-Kokonor)", sp.hexi_oirat, 1550, null],
      ["barga_daur", "Hulunbuir and Daur (Greater Khingan)", "Hulunbuir and Daur (Greater Khingan)", steppe_parts_1500.barga_daur || null, 1550, null],
      ["daur", "Wild Jurchens (Heilongjiang-Amur)", "Wild Jurchens (Heilongjiang-Amur)", g_wild_jurchen, 1550, [3825]]
    ];

    if (g_manchu_core) {
      let g_jc = g_manchu_core;
      if (ch_ming_1500) g_jc = (await ju.safeDiff(g_jc, ch_ming_1500)) || g_jc;
      if (liaodong_g) g_jc = (await ju.safeDiff(g_jc, liaodong_g)) || g_jc;
      g_jc = await ju.dropFarStrayParts(g_jc, 6.0, null, null, null, 120.5);
      if (g_jc && (await lib.approxKm2(g_jc)) >= 50.0) {
        await ctx.addEntity("jade_ming_st_jurchen", [{
          adm_level: 1, endonym: m1636_endo["Jianzhou and Haixi Jurchens"], geom: g_jc,
          name: "Jianzhou and Haixi Jurchens", source: ctx.srcs.tan_qixiang,
          t_end: ts(1617, 1, 1), t_start: ts(1368, 1, 1)
        }]);
        await ctx.addEntity(
          "jade_later_jin_jurchen",
          [{
            adm_level: 1, endonym: m1636_endo["Later Jin (Jianzhou Jurchens)"], geom: g_jc,
            name: "Later Jin (Jianzhou Jurchens)", source: ctx.srcs.tan_qixiang,
            t_end: ts(1644, 1, 1), t_start: ts(1617, 1, 1)
          }],
          false,
          null,
          [3820]
        );
      }
    }

    for (let i = 0; i < ming_steppe_specs.length; i++) {
      let [cd, nm_early, nm_late, g_raw, y_split, ex_s] = ming_steppe_specs[i];
      let g = g_raw;
      if (!g) continue;
      if (ch_ming_1500) g = await ju.safeDiff(g, ch_ming_1500);
      if ((cd === "jurchen" || cd === "im_e") && liaodong_g) g = (await ju.safeDiff(g, liaodong_g)) || g;
      if (cd === "jurchen") g = await ju.dropFarStrayParts(g, 6.0, null, null, null, 120.5);
      if (!g || (await lib.approxKm2(g)) < 50.0) continue;
      if (cd === "daur" && nurgan_g) {
        let g_no_nurg = await ju.safeDiff(g, nurgan_g);
        let ivs_st = [{ adm_level: 1, endonym: m1636_endo[nm_early], geom: g, name: nm_early, source: ctx.srcs.tan_qixiang, t_end: ts(1409, 1, 1), t_start: ts(1368, 1, 1) }];
        if (g_no_nurg && (await lib.approxKm2(g_no_nurg)) >= 200.0) {
          ivs_st.push({ adm_level: 1, endonym: m1636_endo[nm_early], geom: g_no_nurg, name: nm_early, source: ctx.srcs.tan_qixiang, t_end: ts(1435, 1, 1), t_start: ts(1409, 1, 1) });
        }
        ivs_st.push({ adm_level: 1, endonym: m1636_endo[nm_late], geom: g, name: nm_late, source: ctx.srcs.tan_qixiang, t_end: ts(1644, 1, 1), t_start: ts(1435, 1, 1) });
        await ctx.addEntity(`jade_ming_st_${cd}`, ivs_st, false, null, ex_s);
      } else {
        await ctx.addEntity(
          `jade_ming_st_${cd}`,
          [
            { adm_level: 1, endonym: m1636_endo[nm_early], geom: g, name: nm_early, source: ctx.srcs.tan_qixiang, t_end: ts(y_split, 1, 1), t_start: ts(1368, 1, 1) },
            { adm_level: 1, endonym: m1636_endo[nm_late], geom: g, name: nm_late, source: ctx.srcs.tan_qixiang, t_end: ts(1644, 1, 1), t_start: ts(y_split, 1, 1) }
          ],
          false,
          null,
          ex_s
        );
      }
    }
  };

  /**
   * Extracts Qing Dynasty (1644-1912) Provinces (ADM1), CHGIS Prefs (ADM2), Mongolia, Dzungar & Taiwan.
   * @alias jade_imperial_ming_qing.addQing
   *
   * @param {Object} arg0_ctx
   */
  let addQing = async function (arg0_ctx) {
    let ctx = arg0_ctx;
    let q_prov_en = ctx.meta.qing_prov_en;
    let q1689 = await jl.tracedByName("qing_1689");
    let m1636 = await jl.tracedByName("mongolia_1636_svg");
    let m1911 = await jl.tracedByName("qing_mongolia_1911_svg");
    let qm_endo = ctx.meta.qing_mongolia_1911_endonyms;

    let skip_prov = new Set(["Xizang", "Nibuchu", "Wuliyasutai", "Neimenggu", "Wanlichangsha", "Qianlishitang", "Zengmu'ansha", "Dongsha", "Zhongsha"]);
    let p1820 = {};
    for (let i = 0; i < ctx.chgis_1820_prov.length; i++) {
      let r = ctx.chgis_1820_prov[i];
      if (!skip_prov.has(r.name)) p1820[r.name] = r;
    }
    let p1911 = {};
    for (let i = 0; i < ctx.chgis_1911_prov.length; i++) {
      let r = ctx.chgis_1911_prov[i];
      if (!skip_prov.has(r.name) && !r.name.toLowerCase().includes("taiwan")) p1911[r.name] = r;
    }

    if (p1820.Jiangsu && p1820.Anhui) {
      let jn_g = await lib.uGeoms([p1820.Jiangsu.geometry, p1820.Anhui.geometry]);
      if (jn_g) {
        await ctx.addEntity("jade_qing_jiangnan", [{
          adm_level: 1, endonym: "江南省", geom: jn_g, name: "Jiangnan Province",
          source: ctx.srcs.chgis_1820, t_end: ts(1667, 1, 1), t_start: ts(1644, 1, 1)
        }]);
      }
    }
    if (p1820.Hubei && p1820.Hunan) {
      let hg_g = await lib.uGeoms([p1820.Hubei.geometry, p1820.Hunan.geometry]);
      if (hg_g) {
        await ctx.addEntity("jade_qing_huguang", [{
          adm_level: 1, endonym: "湖廣省", geom: hg_g, name: "Huguang Province",
          source: ctx.srcs.chgis_1820, t_end: ts(1664, 1, 1), t_start: ts(1644, 1, 1)
        }]);
      }
    }

    let tb_u = await lib.uGeoms(Object.values(ctx.tibet_triad));
    let all_pnames = Array.from(new Set(Object.keys(p1820).concat(Object.keys(p1911)))).sort();
    for (let i = 0; i < all_pnames.length; i++) {
      let pnm = all_pnames[i];
      if (pnm === "Qinghai") continue;
      let ivs = [];
      let r20 = p1820[pnm] || null;
      let r11 = p1911[pnm] || null;
      if (pnm === "Shengjing" && p1911.Fengtian) r11 = p1911.Fengtian;
      if (pnm === "Fengtian" && p1820.Shengjing) continue;
      if (pnm === "Jinlin" && p1911.Jilin) r11 = p1911.Jilin;
      if (pnm === "Jilin" && p1820.Jinlin) continue;

      if (pnm === "Xinjiang") {
        let q_1820_4824 = await ctx.defactoUnion(ts(1820, 6, 1), [4824]);
        let g20_xj = r20 ? r20.geometry : null;
        let g11_xj = r11 ? r11.geometry : null;
        if (g20_xj) {
          if (tb_u) g20_xj = (await ju.safeDiff(g20_xj, tb_u)) || g20_xj;
          if (q_1820_4824) {
            let gc20 = await lib.clipGeom(g20_xj, q_1820_4824);
            if (gc20 && (await lib.approxKm2(gc20)) >= 5000.0) g20_xj = gc20;
          }
          ivs.push({
            adm_level: 1, endonym: "伊犁將軍轄地", geom: g20_xj, name: "Ili Military Governorate",
            source: ctx.srcs.chgis_1820, t_end: ts(1860, 11, 14), t_start: ts(1760, 1, 1)
          });
        }
        if (g11_xj) {
          if (tb_u) g11_xj = (await ju.safeDiff(g11_xj, tb_u)) || g11_xj;
          ivs.push({
            adm_level: 1, endonym: "伊犁將軍轄地", geom: g11_xj, name: "Ili Military Governorate",
            source: ctx.srcs.chgis_1911, t_end: ts(1884, 11, 17), t_start: ts(1860, 11, 14)
          });
          ivs.push({
            adm_level: 1, endonym: "新疆省", geom: g11_xj, name: "Xinjiang Province",
            source: ctx.srcs.chgis_1911, t_end: ts(1912, 1, 1), t_start: ts(1884, 11, 17)
          });
        }
        if (ivs.length > 0) await ctx.addEntity("jade_qing_prov_xinjiang", ivs);
        continue;
      }

      if (r20) {
        let y0_ts = ["Jiangsu", "Anhui"].includes(pnm) ? ts(1667, 1, 1) : (["Hubei", "Hunan"].includes(pnm) ? ts(1664, 1, 1) : (pnm === "Shengjing" ? ts(1644, 6, 6) : ts(1644, 1, 1)));
        let disp = q_prov_en[pnm] || pnm;
        let endo = r20.endonym.endsWith("省") ? r20.endonym : `${r20.endonym}省`;
        if (["Shengjing", "Jinlin", "Heilongjiang"].includes(pnm)) endo = r20.endonym;
        ivs.push({
          adm_level: 1, endonym: endo, geom: r20.geometry, name: disp,
          source: ctx.srcs.chgis_1820, t_end: ts(1860, 11, 14), t_start: y0_ts
        });
      }
      if (r11) {
        let p11_nm = r11.name;
        let disp11 = q_prov_en[p11_nm === "Heilongjiang" ? "Heilongjiang_1911" : p11_nm] || p11_nm;
        let endo11 = r11.endonym.endsWith("省") ? r11.endonym : `${r11.endonym}省`;
        ivs.push({
          adm_level: 1, endonym: endo11, geom: r11.geometry, name: disp11,
          source: ctx.srcs.chgis_1911, t_end: ts(1912, 1, 1), t_start: ts(1860, 11, 14)
        });
      }
      if (ivs.length > 0) await ctx.addEntity(`jade_qing_prov_${pnm.toLowerCase()}`, ivs);
    }

    // Dzungar & Ejin/Alxa
    let sp = ctx.steppe_pool;
    let dz_g = q1689["Dzungar Khanate"] || null;
    let dz_1700_df = await ctx.defactoUnion(ts(1700, 7, 1), [4814]);
    let ej_g = q1689["Ejin Torghut & Alxa Oirat"] || null;
    let dz_west_mask = await lib.uGeoms([
      sp.dzungar_basin ? await GeosFramework.buffer(sp.dzungar_basin, 2.5) : null,
      sp.turfan ? await GeosFramework.buffer(sp.turfan, 2.5) : null,
      dz_g,
      m1636["Dzungar Khanate"]
    ]);
    let dz_core_g = (dz_1700_df && dz_west_mask) ? await lib.clipGeom(dz_1700_df, dz_west_mask) : dz_g;
    if (dz_core_g && sp.dzungar_basin) {
      let dz_env_1700 = await lib.uGeoms([
        await GeosFramework.buffer(sp.dzungar_basin, 2.5),
        sp.turfan ? await GeosFramework.buffer(sp.turfan, 2.5) : null
      ]);
      let dz_clip_1700 = dz_env_1700 ? await lib.clipGeom(dz_core_g, dz_env_1700) : null;
      if (dz_clip_1700 && (await lib.approxKm2(dz_clip_1700)) >= 5000.0) dz_core_g = dz_clip_1700;
    }
    if (dz_core_g) {
      for (let mk of [sp.turfan, sp.yarkent, ej_g, tb_u]) {
        if (mk) dz_core_g = (await ju.safeDiff(dz_core_g, mk)) || dz_core_g;
      }
      dz_core_g = await ju.dropFarStrayParts(dz_core_g, 10.0, 0.40);
    }
    if (dz_g || dz_core_g) {
      let tarim_1650 = sp.yarkent;
      if (tarim_1650 && tb_u) tarim_1650 = (await ju.safeDiff(tarim_1650, tb_u)) || tarim_1650;
      let turfan_1650 = sp.turfan;
      if (turfan_1650 && tb_u) turfan_1650 = (await ju.safeDiff(turfan_1650, tb_u)) || turfan_1650;
      let dz_subs = [
        ["dz_core", "Dzungaria Core (Ili-Tarbagatai)", "ᠵᠦᠩᠭᠠᠷ ᠤᠨ ᠲᠥᠪ", dz_core_g],
        ["dz_turfan", "Turfan & Hami Oasis", "تۇرپان・قۇمۇل", turfan_1650],
        ["dz_tarim", "Altishahr (Kashgar-Yarkent)", "ئالتە شەھەر", tarim_1650]
      ];
      for (let i = 0; i < dz_subs.length; i++) {
        let [cd, nm, endo, g_sub] = dz_subs[i];
        if (g_sub) {
          await ctx.addEntity(
            `jade_qing_${cd}`,
            [{
              adm_level: 1, endonym: endo, geom: g_sub, name: nm,
              source: ctx.srcs.tan_qixiang, t_end: ts(1760, 1, 1), t_start: ts(1644, 1, 1)
            }],
            false,
            null,
            [5224]
          );
        }
      }
    }

    // 2. Outer & Inner Mongolia (1644..1725 -> 1725..1912)
    let china_proper_1820 = await lib.uGeoms(
      ctx.chgis_1820_pref.filter(function (r) {
        return !["乌里雅苏台", "西藏", "青海", "新疆"].includes(r.lev1_ch)
          && !["Tangnuwulianghai", "Wuliyasutai", "Kebuduo", "Xizang", "Xizangdifang", "Xizangkangbu", "Qinghai"].includes(r.name)
          && !r.name.endsWith("Meng") && !r.name.endsWith("Qi") && r.name !== "Chaha'er";
      }).map(function (r) { return r.geometry; })
    );
    let manchu_1820_u = await lib.uGeoms(["Shengjing", "Jinlin", "Heilongjiang"].filter(function (k) { return Boolean(p1820[k]); }).map(function (k) { return p1820[k].geometry; }));
    let mng_1650_mask = await ctx.defactoUnion(ts(1700, 7, 1), [4817, 4824]);
    let qing_fixed_1700 = await lib.uGeoms([china_proper_1820, manchu_1820_u, dz_1700_df, dz_core_g, sp.turfan, sp.yarkent, tb_u]);
    let im_leagues = ["Chahar", "Guihua Tumed (Suiyuan)", "Yeke Juu League (Ordos)", "Ulaanqab League", "Shilingol League", "Juu Uda League", "Josotu League", "Jirim League"];
    let hlj_1820_g = p1820.Heilongjiang ? p1820.Heilongjiang.geometry : null;
    let mng_1700_seeds = [
      ["Khotogoid & Khovsgol (Altan Khan)", m1636["Altan Khanate (Khotogoid)"]],
      ["Zasagt Khan Aimag", m1636["Zasagt Khanate"]],
      ["Tusheet Khan Aimag", await ju.dropFarStrayParts(m1636["Tusheet Khanate (with Alasha & Tumeds)"], 7.5)],
      ["Setsen Khan Aimag", m1636["Setsen Khanate (with Barga)"]],
      ["Ejin Torghut & Alxa Oirat", ej_g]
    ];
    for (let i = 0; i < im_leagues.length; i++) {
      if (m1911[im_leagues[i]]) mng_1700_seeds.push([im_leagues[i], m1911[im_leagues[i]]]);
    }
    if (hlj_1820_g) mng_1700_seeds.push(["_heilongjiang_cap", hlj_1820_g]);

    let mng_1700_clip_list = [];
    for (let [k, g] of Object.entries(m1911)) {
      if (k !== "Tannu Uriankhai" && k !== "Khovd Frontier") mng_1700_clip_list.push(g);
    }
    mng_1700_clip_list.push(ej_g, hlj_1820_g, sp.hexi_oirat);
    let mng_1700_clip = await lib.uGeoms(mng_1700_clip_list);
    let mng_1700_target = null;
    if (mng_1650_mask && mng_1700_clip) {
      mng_1700_target = await lib.clipGeom(mng_1650_mask, mng_1700_clip);
    } else if (mng_1650_mask) {
      mng_1700_target = await lib.clipGeom(mng_1650_mask, GeosFramework.makeBox(84.0, 35.0, 136.0, 65.0));
    }
    let mng_1700_parts = await ju.voronoiPartitionTarget(mng_1700_target, mng_1700_seeds, qing_fixed_1700);

    let g_ej_1700 = mng_1700_parts["Ejin Torghut & Alxa Oirat"] || ej_g;
    if (g_ej_1700) {
      await ctx.addEntity("jade_qing_ejin_alxa_1689", [{
        adm_level: 1, endonym: ctx.meta.frontier_endonyms["Ejin Torghut & Alxa Oirat"],
        geom: g_ej_1700, name: "Ejin Torghut & Alxa Oirat",
        source: ctx.srcs.tan_qixiang, t_end: ts(1725, 1, 1), t_start: ts(1644, 1, 1)
      }]);
    }

    let aimag_1700_names = ["Zasagt Khan Aimag", "Tusheet Khan Aimag", "Setsen Khan Aimag", "Khotogoid & Khovsgol (Altan Khan)"];
    for (let i = 0; i < aimag_1700_names.length; i++) {
      let nm = aimag_1700_names[i];
      let g = mng_1700_parts[nm];
      if (g && (await lib.approxKm2(g)) >= 100.0) {
        await ctx.addEntity(`jade_qing_mng1700_${nm.toLowerCase().replace(/[^a-z]+/g, "_")}`, [{
          adm_level: 1, endonym: qm_endo[nm], geom: g, name: nm,
          source: ctx.srcs.tan_qixiang, t_end: ts(1725, 1, 1), t_start: ts(1644, 1, 1)
        }]);
      }
    }

    let ch18_by_nm_q = {};
    for (let i = 0; i < ctx.chgis_1820_pref.length; i++) ch18_by_nm_q[ctx.chgis_1820_pref[i].name] = ctx.chgis_1820_pref[i].geometry;
    let tannu_ch18 = ch18_by_nm_q.Tangnuwulianghai || null;
    let kebuduo_ch18 = ch18_by_nm_q.Kebuduo || null;
    let m1911_keys = Object.keys(m1911).sort();
    for (let i = 0; i < m1911_keys.length; i++) {
      let nm = m1911_keys[i];
      let g = m1911[nm];
      if (china_proper_1820 && im_leagues.includes(nm)) g = (await ju.safeDiff(g, china_proper_1820)) || g;
      if (im_leagues.includes(nm) && m1911[nm] && mng_1700_parts[nm]) {
        await ctx.addEntity(`jade_qing_mng1911_${pad2(i + 1)}`, [
          { adm_level: 1, endonym: qm_endo[nm], geom: mng_1700_parts[nm], name: nm, source: ctx.srcs.tan_qixiang, t_end: ts(1725, 1, 1), t_start: ts(1644, 1, 1) },
          { adm_level: 1, endonym: qm_endo[nm], geom: g, name: nm, source: ctx.srcs.tan_qixiang, t_end: ts(1912, 1, 1), t_start: ts(1725, 1, 1) }
        ]);
        continue;
      }
      if (nm === "Tannu Uriankhai" && tannu_ch18) {
        g = (await lib.uGeoms([g, tannu_ch18])) || g;
        for (let mk_nm of ["Zasagtu Khan Aimag", "Sain Noyan Khan Aimag", "Khovsgol Uriankhai"]) {
          if (m1911[mk_nm]) g = (await ju.safeDiff(g, m1911[mk_nm])) || g;
        }
      } else if (nm === "Khovd Frontier" && kebuduo_ch18) {
        g = (await lib.uGeoms([g, kebuduo_ch18])) || g;
        for (let mk_nm of ["Zasagtu Khan Aimag", "Tannu Uriankhai"]) {
          if (m1911[mk_nm]) g = (await ju.safeDiff(g, m1911[mk_nm])) || g;
        }
      } else if (nm === "Khovsgol Uriankhai") {
        let g_khv_ext = await lib.uGeoms([g, GeosFramework.makeBox(100.5, 50.6, 104.9, 52.2)]);
        for (let mk_nm of ["Zasagtu Khan Aimag", "Sain Noyan Khan Aimag", "Tushiyetu Khan Aimag", "Tannu Uriankhai"]) {
          if (m1911[mk_nm] && g_khv_ext) g_khv_ext = (await ju.safeDiff(g_khv_ext, m1911[mk_nm])) || g_khv_ext;
        }
        if (tannu_ch18 && g_khv_ext) g_khv_ext = (await ju.safeDiff(g_khv_ext, tannu_ch18)) || g_khv_ext;
        if (g_khv_ext) g = g_khv_ext;
      }
      let y0 = 1725;
      let is_nw_frontier = ["Tannu Uriankhai", "Khovsgol Uriankhai", "Khovd Frontier"].includes(nm);
      if (nm === "Tannu Uriankhai" || nm === "Khovsgol Uriankhai") {
        let q_1800_df = await ctx.defactoUnion(ts(1800, 7, 1), [4824]);
        let q_1820_df = await ctx.defactoUnion(ts(1820, 7, 1), [4824]);
        let g_1800 = q_1800_df ? await lib.clipGeom(g, q_1800_df) : g;
        let g_1820 = q_1820_df ? await lib.clipGeom(g, q_1820_df) : g;
        let src_nw = sc.cleanSourceString([ctx.srcs.tan_qixiang, ctx.srcs.chgis_1820]);
        let ivs_nw = [];
        if (g_1800 && (await lib.approxKm2(g_1800)) >= 200.0) {
          ivs_nw.push({ adm_level: 1, endonym: qm_endo[nm], geom: g_1800, name: nm, source: src_nw, t_end: ts(1801, 1, 1), t_start: ts(y0, 1, 1) });
        }
        if (g_1820 && (await lib.approxKm2(g_1820)) >= 200.0) {
          ivs_nw.push({ adm_level: 1, endonym: qm_endo[nm], geom: g_1820, name: nm, source: src_nw, t_end: ts(1912, 1, 1), t_start: ts(1801, 1, 1) });
        }
        if (ivs_nw.length > 0) await ctx.addEntity(`jade_qing_mng1911_${pad2(i + 1)}`, ivs_nw, false, null, [5230, 5421]);
      } else {
        await ctx.addEntity(
          `jade_qing_mng1911_${pad2(i + 1)}`,
          [{
            adm_level: 1, endonym: qm_endo[nm], geom: g, name: nm,
            source: is_nw_frontier ? sc.cleanSourceString([ctx.srcs.tan_qixiang, ctx.srcs.chgis_1820]) : ctx.srcs.tan_qixiang,
            t_end: ts(1912, 1, 1), t_start: ts(y0, 1, 1)
          }],
          false,
          null,
          is_nw_frontier ? [5230, 5421] : null
        );
      }
    }

    let altay_g = await lib.uGeoms(ctx.chgis_1911_pref.filter(function (r) { return r.name === "A'ertai Diqu"; }).map(function (r) { return r.geometry; }));
    if (altay_g) {
      let xj_1911_g = p1911.Xinjiang ? p1911.Xinjiang.geometry : null;
      let kh_z_mask = await lib.uGeoms([xj_1911_g, m1911["Khovd Frontier"], m1911["Zasagtu Khan Aimag"]]);
      if (kh_z_mask) {
        let ag2 = await ju.safeDiff(altay_g, kh_z_mask);
        if (ag2 && (await lib.approxKm2(ag2)) >= 500.0) altay_g = ag2;
      }
      await ctx.addEntity("jade_qing_altay_frontier", [{
        adm_level: 1, endonym: ctx.meta.frontier_endonyms["Altay Frontier"],
        geom: altay_g, name: "Altay Frontier", source: ctx.srcs.chgis_1911,
        t_end: ts(1912, 1, 1), t_start: ts(1860, 11, 14)
      }]);
    }

    // 3. Qing ADM2 Prefectures
    let tb_ut_kh = await lib.uGeoms([ctx.tibet_triad.utsang, ctx.tibet_triad.kham]);
    let twn_pref_keys = ["taiwan", "taibei", "tainan", "taidong", "penghu", "fengshan", "jiayi", "zhanghua", "danshui", "xinzhu", "yilan", "hengchun"];
    let qing_ts = ctx.chgis_ts.filter(function (r) {
      return r.end < 1895 || !twn_pref_keys.some(function (tk) { return r.name.toLowerCase().includes(tk); });
    });
    let qing_grps = await jl.groupNonOverlappingChgis(qing_ts, "qing_pref", 1644, 1912, 2, ctx.srcs.chgis_ts);
    for (let i = 0; i < qing_grps.length; i++) {
      let [g_uid, g_ivs, g_isl, g_rem] = qing_grps[i];
      await ctx.addEntity(g_uid, g_ivs, g_isl, g_rem, [5224, 6933]);
    }

    let ts_1820_names = new Set(ctx.chgis_ts.filter(function (r) { return r.beg <= 1820 && r.end >= 1820; }).map(function (r) { return r.name; }));
    let qing_1820_4824 = await ctx.defactoUnion(ts(1820, 6, 1), [4824]);
    let skip_fr_names = new Set(["Tangnuwulianghai", "Wuliyasutai", "Kebuduo", "Xizang", "Xizangdifang", "Xizangkangbu", "Qinghai"]);
    for (let i = 0; i < ctx.chgis_1820_pref.length; i++) {
      let r = ctx.chgis_1820_pref[i];
      if (["乌里雅苏台", "西藏"].includes(r.lev1_ch) || ts_1820_names.has(r.name)) continue;
      if (skip_fr_names.has(r.name)) continue;
      let y0 = (r.lev1_ch === "新疆") ? 1760 : 1720;
      let g_fr = r.geometry;
      if (r.lev1_ch === "新疆" || r.lev1_ch === "青海") {
        let clip_m = (r.lev1_ch === "新疆") ? tb_u : tb_ut_kh;
        if (clip_m) {
          let gf2 = await ju.safeDiff(g_fr, clip_m);
          if (gf2 && (await lib.approxKm2(gf2)) >= 50.0) g_fr = gf2;
        }
        if (qing_1820_4824) {
          let gc = await lib.clipGeom(g_fr, qing_1820_4824);
          if (gc && (await lib.approxKm2(gc)) >= 50.0) g_fr = gc;
        }
      }
      await ctx.addEntity(
        `jade_ch1820_fr_${pad3(i + 1)}`,
        [{
          adm_level: 2, endonym: r.endonym, geom: g_fr, name: r.name,
          source: ctx.srcs.chgis_1820, t_end: ts(1860, 11, 14), t_start: ts(y0, 1, 1)
        }],
        false,
        null,
        [5224, 6933]
      );
    }

    let ts_1911_names = new Set(ctx.chgis_ts.filter(function (r) { return r.beg <= 1911 && r.end >= 1911; }).map(function (r) { return r.name; }));
    let qing_1900_4824 = await ctx.defactoUnion(ts(1900, 1, 1), [4824]);
    for (let i = 0; i < ctx.chgis_1911_pref.length; i++) {
      let r = ctx.chgis_1911_pref[i];
      if (["乌里雅苏台", "西藏"].includes(r.lev1_ch) || ts_1911_names.has(r.name)) continue;
      if (skip_fr_names.has(r.name) || r.name.toLowerCase().includes("taiwan")) continue;
      let g_fr = r.geometry;
      if (r.lev1_ch === "新疆" || r.lev1_ch === "青海") {
        let clip_m = (r.lev1_ch === "新疆") ? tb_u : tb_ut_kh;
        if (clip_m) {
          let gf2 = await ju.safeDiff(g_fr, clip_m);
          if (gf2 && (await lib.approxKm2(gf2)) >= 50.0) g_fr = gf2;
        }
        if (qing_1900_4824) {
          let gc = await lib.clipGeom(g_fr, qing_1900_4824);
          if (gc && (await lib.approxKm2(gc)) >= 50.0) g_fr = gc;
        }
      }
      await ctx.addEntity(
        `jade_ch1911_fr_${pad3(i + 1)}`,
        [{
          adm_level: 2, endonym: r.endonym, geom: g_fr, name: r.name,
          source: ctx.srcs.chgis_1911, t_end: ts(1912, 1, 1), t_start: ts(1860, 11, 14)
        }],
        false,
        null,
        [5224, 6933]
      );
    }

    // 4. Qing Fujian-Taiwan Province & Japanese Colonial Taiwan
    let twn_union = await lib.uGeoms(Object.values(ctx.gb_twn1));
    if (twn_union) {
      await ctx.addEntity("jade_qing_taiwan_prov", [{
        adm_level: 1, endonym: "福建臺灣省", geom: twn_union,
        name: "Fujian-Taiwan Province", source: ctx.srcs.ohm,
        t_end: ts(1895, 4, 17), t_start: ts(1885, 10, 12)
      }], true);
    }

    let twn_col_endo = ctx.meta.taiwan_colonial_endonyms;
    let twn_col_keys = Object.keys(ctx.twn_colonial).sort();
    for (let i = 0; i < twn_col_keys.length; i++) {
      let nm = twn_col_keys[i];
      await ctx.addEntity(`jade_twn_col_${pad2(i + 1)}`, [{
        adm_level: 1, endonym: twn_col_endo[nm], geom: ctx.twn_colonial[nm],
        name: nm, source: ctx.srcs.twn_colonial,
        t_end: ts(1945, 10, 25), t_start: ts(1895, 10, 21)
      }], true);
    }
  };

  let jade_imperial_ming_qing = {
    addMiddleImperialHartwell: addMiddleImperialHartwell,
    addMing: addMing,
    addQing: addQing
  };

  if (typeof global !== "undefined") global.jade_imperial_ming_qing = jade_imperial_ming_qing;
  if (typeof module !== "undefined" && module.exports) module.exports = jade_imperial_ming_qing;
}
