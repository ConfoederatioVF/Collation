//Import modules
let lib = require("../region_extractor_lib.js");
let { dropTinySlivers, repairDiff, repairInter, repairUnion } = require("./helpers.js");

//Initialise functions
{
  /**
   * Constructs raw entity timelines for Korea (-107 BC .. 2026 AD).
   * @alias castle.korea.buildKoreaEntities
   *
   * @param {Object} arg0_data
   * @param {Object} arg1_meta
   *
   * @returns {Promise<Array<Object>>}
   */
  let buildKoreaEntities = async function (arg0_data, arg1_meta) {
    //Convert from parameters
    let data = arg0_data;
    let meta = arg1_meta;

    //Declare local instance variables
    let entities = [];
    let kr_land = data.kr_land;
    let ohm = data.ohm;
    let srcs = meta.sources;
    let traced = data.traced;

    let krClip = async function (arg0_g) {
      //Return statement
      return repairInter(arg0_g, kr_land);
    };

    for (let i = 0; i < meta.han_commanderies.length; i++) {
      let cmd = meta.han_commanderies[i];
      let ivs = [];
      for (let x = 0; x < cmd.ohm_ids.length; x++) {
        let oid = cmd.ohm_ids[x];
        if (!ohm[oid]) continue;
        let [pr, g] = ohm[oid];
        let g_kr = await krClip(g);
        if (!g_kr || (await lib.approxKm2(g_kr)) < 50.0) continue;
        let sd = lib.uf_time.parseDateStr(pr.start_date, 1, 1);
        let ed = lib.uf_time.parseDateStr(pr.end_date, 12, 31);
        ivs.push({
          adm_level: 1,
          endonym: cmd.endonym,
          geom: g_kr,
          name: cmd.name,
          source: srcs.ohm_han_commanderies,
          state_id_override: cmd.state_id_override !== undefined ? cmd.state_id_override : null,
          t_end: lib.ts(ed[0], ed[1], ed[2]),
          t_start: lib.ts(sd[0], sd[1], sd[2])
        });
      }
      if (ivs.length > 0) {
        entities.push({
          allow_remote: false,
          cross_region_key: cmd.cross_region_key !== undefined ? cmd.cross_region_key : null,
          entity_uid: `CASTLE::KR_CMD_${cmd.key.toUpperCase()}`,
          intervals: ivs,
          is_island: false
        });
      }
    }

    let ancient_names = meta.traced_ancient_names || {};
    let cmd_entities = entities.filter(function (e) { return e.entity_uid.startsWith("CASTLE::KR_CMD_"); });
    let cmdUnionAt = async function (arg0_t0, arg1_t1) {
      let geoms = [];
      for (let i = 0; i < cmd_entities.length; i++) {
        let ce = cmd_entities[i];
        for (let x = 0; x < ce.intervals.length; x++) {
          let civ = ce.intervals[x];
          if (civ.t_start < arg1_t1 && civ.t_end > arg0_t0) geoms.push(civ.geom);
        }
      }
      return (geoms.length > 0) ? await repairUnion(geoms) : null;
    };

    let traced_eras = [
      ["kr_4cmd", lib.ts(-107, 1, 1), lib.ts(-82, 1, 1), srcs.harbinger_kr_ancient, new Set(["Xuantu Commandery", "Lelang Commandery", "Zhenfan Commandery", "Lintun Commandery"])],
      ["kr_001", lib.ts(1, 1, 1), lib.ts(204, 1, 1), srcs.harbinger_kr_ancient, new Set(["Buyeo", "Dongbuyeo", "Bukokjeo", "Dongokjeo", "Gaema", "Guda", "Dongye", "Lelang Commandery", "Mahan", "Jinhan", "Byeonhan", "Silla (Saro)", "Usan"])],
      ["kr_204", lib.ts(204, 1, 1), lib.ts(300, 1, 1), srcs.harbinger_kr_ancient, new Set(["Buyeo", "Dongbuyeo", "Dongokjeo", "Lelang Commandery", "Daifang Commandery", "Dongye", "Ye", "Mahan", "Jinhan", "Byeonhan (Gaya)", "Silla", "Usan"])],
      ["kr_300", lib.ts(300, 1, 1), lib.ts(375, 1, 1), srcs.harbinger_kr_ancient, new Set(["Buyeo", "Lelang Commandery", "Daifang Commandery", "Dongye", "Mahan", "Silla", "Gaya", "Usan"])],
      ["kr_375_svg", lib.ts(375, 1, 1), lib.ts(500, 1, 1), srcs.svg_kr_three_kingdoms, new Set(["Gaya", "Tamna"])],
      ["kr_500_svg", lib.ts(500, 1, 1), lib.ts(576, 1, 1), srcs.svg_kr_three_kingdoms, new Set(["Gaya", "Tamna", "Usan"])],
      ["kr_576_svg", lib.ts(576, 1, 1), lib.ts(668, 1, 1), srcs.svg_kr_three_kingdoms, new Set(["Tamna"])]
    ];
    let large_constituent_names = new Set([
      "Tamna", "Usan", "Jin Confederacy", "Mahan", "Jinhan", "Byeonhan", "Byeonhan (Gaya)", "Gaya"
    ]);
    let traced_buckets = {};
    for (let i = 0; i < traced_eras.length; i++) {
      let [tag, t0_era, t1_era, src_era, allow_names] = traced_eras[i];
      let cmd_mask = await cmdUnionAt(t0_era, t1_era);
      let acc_era = null;
      let tfts = traced[tag] || [];
      for (let x = 0; x < tfts.length; x++) {
        let ft = tfts[x];
        let raw_nm = String(ft.props.name || "").trim();
        if (!allow_names.has(raw_nm) || !ancient_names[raw_nm]) continue;
        let g_kr = await krClip(ft.geom);
        if (!g_kr) continue;
        if (cmd_mask) g_kr = await repairDiff(g_kr, cmd_mask);
        if (acc_era && g_kr) g_kr = await repairDiff(g_kr, acc_era);
        if (!g_kr || (await lib.approxKm2(g_kr)) < 40.0) continue;
        acc_era = acc_era ? await repairUnion([acc_era, g_kr]) : g_kr;
        let meta_anc = ancient_names[raw_nm];
        let slug = meta_anc.name.toUpperCase().replace(/[^A-Z0-9]+/g, "_").replace(/^_+|_+$/g, "");
        if (!traced_buckets[slug]) traced_buckets[slug] = [];
        traced_buckets[slug].push({
          adm_level: 1,
          allow_large_constituent: large_constituent_names.has(raw_nm),
          endonym: meta_anc.endonym,
          geom: g_kr,
          is_island: (raw_nm === "Tamna" || raw_nm === "Usan"),
          name: meta_anc.name,
          source: src_era,
          t_end: t1_era,
          t_start: t0_era
        });
      }
    }
    for (let [slug, ivs] of Object.entries(traced_buckets)) {
      let is_isl = ivs.some(function (iv) { return Boolean(iv.is_island); });
      let clean_ivs = ivs.map(function (iv) {
        let copy = Object.assign({}, iv);
        delete copy.is_island;
        return copy;
      });
      entities.push({
        allow_remote: false,
        entity_uid: `CASTLE::KR_ANCIENT_${slug}`,
        intervals: clean_ivs,
        is_island: is_isl
      });
    }

    let t_silla_0 = lib.ts(685, 1, 1);
    let t_silla_1 = lib.ts(935, 12, 1);
    let ju_fts = traced.kr_9ju || [];
    for (let i = 0; i < ju_fts.length; i++) {
      let ft = ju_fts[i];
      let raw_nm = ft.props.name || "";
      let spec = meta.unified_silla_9ju[raw_nm];
      if (!spec) continue;
      let g_kr = await krClip(ft.geom);
      if (!g_kr) continue;
      let uid_slug = spec.name.toUpperCase().replace(/ /g, "_");
      let is_north_ju = (uid_slug === "HANJU_PROVINCE" || uid_slug === "SAKJU_PROVINCE" || uid_slug === "MYEONGJU_PROVINCE");
      entities.push({
        allow_remote: is_north_ju,
        entity_uid: `CASTLE::KR_SILLA_${uid_slug}`,
        intervals: [{
          adm_level: 1,
          endonym: spec.endonym,
          geom: g_kr,
          name: spec.name,
          source: srcs.harbinger_9ju,
          t_end: t_silla_1,
          t_start: t_silla_0
        }],
        is_island: false
      });
    }

    let jeolla_hist = await krClip(ohm[2958613][1]);
    let gyeongsang_hist = await krClip(ohm[2949322][1]);
    let ryanggang_from_sham = await repairDiff(
      await krClip(ohm[2958433][1]),
      await repairUnion([await krClip(ohm[2958447][1]), await krClip(ohm[2912618][1]), await krClip(ohm[2912617][1])])
    );
    let n_ham_1896 = await krClip(ohm[2958418][1]);
    let s_ham_1896 = await repairUnion([await krClip(ohm[2958446][1]), ryanggang_from_sham]);
    let hamgyong_hist = await repairUnion([await krClip(ohm[2958432][1]), ryanggang_from_sham]);
    let n_chung_hist = await krClip(ohm[2958620][1]);
    let s_chung_hist = await repairDiff(await krClip(ohm[2861709][1]), jeolla_hist);
    let chungcheong_hist = await repairUnion([n_chung_hist, s_chung_hist]);
    let n_jeolla_1896 = await krClip(ohm[2893608][1]);
    let s_jeolla_1896 = await krClip(ohm[2893609][1]);
    let n_gyeong_1896 = await krClip(ohm[2949324][1]);
    let s_gyeong_1896 = await krClip(ohm[2949326][1]);

    let gangwon_hist = await repairDiff(
      await repairUnion([await krClip(ohm[2949327][1]), await krClip(ohm[2912377][1])]),
      await repairUnion([hamgyong_hist, gyeongsang_hist])
    );
    let hwanghae_hist = await repairDiff(
      await repairUnion([await krClip(ohm[2911927][1]), await krClip(ohm[2912426][1])]),
      await repairUnion([await krClip(ohm[2911932][1]), gangwon_hist])
    );
    let hanseong_bu = await krClip(ohm[2735298][1]);
    let gyeonggi_hist = await repairDiff(
      await repairUnion([await krClip(ohm[2888598][1]), await krClip(ohm[2911932][1]), hanseong_bu]),
      await repairUnion([gangwon_hist, chungcheong_hist, hwanghae_hist])
    );
    let n_py_1896 = await repairDiff(
      await repairUnion([await krClip(ohm[2912617][1]), await krClip(ohm[2912618][1]), await krClip(ohm[2912566][1])]),
      await repairUnion([hamgyong_hist, hwanghae_hist, await krClip(ohm[2912434][1])])
    );
    let s_py_1896 = await repairDiff(
      await repairUnion([await krClip(ohm[2912434][1]), await krClip(ohm[2912427][1]), await krClip(ohm[2912563][1])]),
      await repairUnion([hamgyong_hist, hwanghae_hist])
    );
    let pyongan_hist = await repairUnion([n_py_1896, s_py_1896]);

    let fr_1020 = traced.kr_1020 || [];
    let jurchen_ft = fr_1020.find(function (ft) { return String(ft.props.name || "").includes("Jurchen"); });
    let goryeo_bound_1020 = await repairDiff(kr_land, jurchen_ft ? jurchen_ft.geom : null);

    let fr_1270 = traced.kr_1270 || [];
    let yuan_ft = fr_1270.find(function (ft) { return String(ft.props.name || "").includes("Yuan Empire"); });
    let yuan_manch = yuan_ft ? yuan_ft.geom : null;
    let dong_ft = fr_1270.find(function (ft) { return String(ft.props.name || "").includes("Dongnyeong"); });
    let ssang_ft = fr_1270.find(function (ft) { return String(ft.props.name || "").includes("Ssangseong"); });
    let dongnyeong_g = await dropTinySlivers(await repairDiff(await krClip(dong_ft ? dong_ft.geom : null), yuan_manch), 50.0);
    let ssangseong_g = await dropTinySlivers(await repairDiff(await krClip(ssang_ft ? ssang_ft.geom : null), yuan_manch), 50.0);
    let goryeo_bound_1270 = await repairDiff(kr_land, await repairUnion([yuan_manch, dongnyeong_g, ssangseong_g]));

    let tamna_1000 = await krClip(ohm[2859642][1]);
    let tamna_yuan = await krClip(ohm[2859644][1]);

    if (dongnyeong_g) {
      entities.push({
        allow_remote: false,
        entity_uid: "CASTLE::KR_YUAN_DONGNYEONG",
        intervals: [{
          adm_level: 1,
          endonym: "東寧府",
          geom: dongnyeong_g,
          name: "Dongnyeong Prefecture",
          source: srcs.harbinger_goryeo_frontier,
          state_id_override: 3455,
          t_end: lib.ts(1290, 1, 1),
          t_start: lib.ts(1269, 10, 1)
        }],
        is_island: false
      });
    }
    if (ssangseong_g) {
      entities.push({
        allow_remote: false,
        entity_uid: "CASTLE::KR_YUAN_SSANGSEONG",
        intervals: [
          {
            adm_level: 1,
            endonym: "雙城摠管府",
            geom: ssangseong_g,
            name: "Ssangseong Commandery",
            source: srcs.harbinger_goryeo_frontier,
            state_id_override: 3225,
            t_end: lib.ts(1261, 1, 1),
            t_start: lib.ts(1258, 1, 1)
          },
          {
            adm_level: 1,
            endonym: "雙城摠管府",
            geom: ssangseong_g,
            name: "Ssangseong Commandery",
            source: srcs.harbinger_goryeo_frontier,
            state_id_override: 3455,
            t_end: lib.ts(1356, 1, 1),
            t_start: lib.ts(1261, 1, 1)
          }
        ],
        is_island: false
      });
    }

    let tamna_parts = [tamna_1000, tamna_yuan].filter(Boolean);
    let tamna_union = (tamna_parts.length > 0) ? await repairUnion(tamna_parts) : null;
    if (tamna_1000 || tamna_yuan) {
      let tamna_ivs = [];
      if (tamna_1000) {
        tamna_ivs.push(
          { adm_level: 1, allow_large_constituent: true, endonym: "耽羅國", geom: tamna_1000, name: "Tamna State", source: srcs.harbinger_goryeo_frontier, t_end: lib.ts(1105, 1, 1), t_start: lib.ts(939, 1, 1) },
          { adm_level: 1, allow_large_constituent: true, endonym: "耽羅郡", geom: tamna_1000, name: "Tamna Prefecture", source: `${srcs.ohm_goryeo}; ${srcs.harbinger_goryeo_frontier}`, t_end: lib.ts(1273, 4, 1), t_start: lib.ts(1105, 1, 1) }
        );
      }
      if (tamna_yuan) {
        tamna_ivs.push({ adm_level: 1, allow_large_constituent: true, endonym: "耽羅摠管府", geom: tamna_yuan, name: "Tamna Commandery", source: srcs.ohm_goryeo, t_end: lib.ts(1294, 1, 1), t_start: lib.ts(1273, 4, 1) });
      }
      if (tamna_1000) {
        tamna_ivs.push({ adm_level: 1, allow_large_constituent: true, endonym: "耽羅", geom: tamna_1000, name: "Tamna Territory", source: `${srcs.ohm_goryeo}; ${srcs.ohm_joseon}`, t_end: lib.ts(1405, 1, 1), t_start: lib.ts(1294, 1, 1) });
      }
      entities.push({
        allow_remote: false,
        entity_uid: "CASTLE::KR_TAMNA",
        intervals: tamna_ivs,
        is_island: true
      });
    }

    let jeolla_2958607 = await krClip(ohm[2958607][1]);
    let jeolla_no_tamna = tamna_union ? await repairDiff(jeolla_2958607, tamna_union) : jeolla_2958607;
    let goryeo_src = `${srcs.ohm_goryeo}; ${srcs.harbinger_goryeo_frontier}`;
    let goryeo_base = {
      BUKGYE: pyongan_hist,
      DONGGYE: hamgyong_hist,
      GYEONGGI: gyeonggi_hist,
      GYEONGSANG: gyeongsang_hist,
      GYOJU: gangwon_hist,
      JEOLLA: jeolla_no_tamna,
      SEOHAE: hwanghae_hist,
      YANGGWANG: chungcheong_hist
    };
    let goryeo_eras_map = meta.goryeo_era_names;
    for (let i = 0; i < meta.goryeo_provinces.length; i++) {
      let code = meta.goryeo_provinces[i];
      let base_g = goryeo_base[code];
      let era_defs = goryeo_eras_map[code];
      let geom_wins = [];
      if (code === "BUKGYE") {
        let g_1020 = await dropTinySlivers(await repairInter(base_g, goryeo_bound_1020), 60.0);
        let g_1269 = await dropTinySlivers(await repairInter(base_g, goryeo_bound_1270), 60.0);
        geom_wins.push([lib.ts(995, 1, 1), lib.ts(1269, 10, 1), g_1020 || base_g, goryeo_src]);
        if (g_1269 && (await lib.approxKm2(g_1269)) > 1500.0) {
          geom_wins.push([lib.ts(1269, 10, 1), lib.ts(1290, 1, 1), g_1269, goryeo_src]);
        }
        if (g_1020) geom_wins.push([lib.ts(1290, 1, 1), lib.ts(1356, 1, 1), g_1020, goryeo_src]);
        geom_wins.push([lib.ts(1356, 1, 1), lib.ts(1392, 7, 12), base_g, srcs.ohm_goryeo]);
      } else if (code === "DONGGYE") {
        let g_1020 = await dropTinySlivers(await repairInter(base_g, goryeo_bound_1020), 60.0);
        if (g_1020) geom_wins.push([lib.ts(995, 1, 1), lib.ts(1258, 1, 1), g_1020, goryeo_src]);
        geom_wins.push([lib.ts(1356, 1, 1), lib.ts(1392, 7, 12), base_g, srcs.ohm_goryeo]);
      } else {
        geom_wins.push([lib.ts(995, 1, 1), lib.ts(1392, 7, 12), base_g, srcs.ohm_goryeo]);
      }

      let ivs = [];
      for (let x = 0; x < era_defs.length; x++) {
        let era = era_defs[x];
        let e0 = lib.ts(era.start[0], era.start[1], era.start[2]);
        let e1 = lib.ts(era.end[0], era.end[1], era.end[2]);
        for (let y = 0; y < geom_wins.length; y++) {
          let [g0, g1, geom_w, src_w] = geom_wins[y];
          let s0 = Math.max(e0, g0);
          let s1 = Math.min(e1, g1);
          if (s1 > s0 && geom_w) {
            ivs.push({
              adm_level: 1,
              endonym: era.endonym,
              geom: geom_w,
              name: era.name,
              source: src_w,
              t_end: s1,
              t_start: s0
            });
          }
        }
      }
      ivs.sort(function (a, b) { return a.t_start - b.t_start; });
      if (ivs.length > 0) {
        entities.push({
          allow_remote: false,
          entity_uid: `CASTLE::KR_GORYEO_${code}`,
          intervals: ivs,
          is_island: false
        });
      }
    }

    let gyeonggi_no_hs = await repairDiff(gyeonggi_hist, hanseong_bu);
    let jeolla_no_tamna_j = tamna_union ? await repairDiff(jeolla_hist, tamna_union) : jeolla_hist;
    let joseon_geoms = {
      CHUNGCHEONG: chungcheong_hist,
      GANGWON: gangwon_hist,
      GYEONGGI: gyeonggi_no_hs,
      GYEONGSANG: gyeongsang_hist,
      HAMGYONG: hamgyong_hist,
      HANSEONG: hanseong_bu,
      HWANGHAE: hwanghae_hist,
      JEOLLA: jeolla_hist,
      PYONGAN: pyongan_hist
    };
    let hamgyong_eras = meta.joseon_hamgyong_eras;
    for (let [code, meta_p] of Object.entries(meta.joseon_provinces)) {
      let g = joseon_geoms[code];
      if (!g) continue;
      let ivs = [];
      if (code === "HAMGYONG") {
        for (let x = 0; x < hamgyong_eras.length; x++) {
          let hera = hamgyong_eras[x];
          ivs.push({
            adm_level: 1,
            endonym: hera.endonym,
            geom: g,
            name: hera.name,
            source: srcs.ohm_joseon,
            t_end: lib.ts(hera.end[0], hera.end[1], hera.end[2]),
            t_start: lib.ts(hera.start[0], hera.start[1], hera.start[2])
          });
        }
      } else if (code === "JEOLLA") {
        ivs.push(
          { adm_level: 1, endonym: meta_p.endonym, geom: jeolla_no_tamna_j || g, name: meta_p.name, source: srcs.ohm_joseon, t_end: lib.ts(1405, 1, 1), t_start: lib.ts(1392, 7, 12) },
          { adm_level: 1, endonym: meta_p.endonym, geom: g, name: meta_p.name, source: srcs.ohm_joseon, t_end: lib.ts(1895, 6, 23), t_start: lib.ts(1405, 1, 1) }
        );
      } else if (code === "HANSEONG") {
        ivs.push({ adm_level: 1, endonym: meta_p.endonym, geom: g, name: meta_p.name, source: srcs.ohm_joseon, t_end: lib.ts(1910, 8, 29), t_start: lib.ts(1394, 11, 29) });
      } else {
        ivs.push({ adm_level: 1, endonym: meta_p.endonym, geom: g, name: meta_p.name, source: srcs.ohm_joseon, t_end: lib.ts(1895, 6, 23), t_start: lib.ts(1392, 7, 12) });
      }
      entities.push({
        allow_remote: false,
        entity_uid: `CASTLE::KR_JOSEON_${code}`,
        intervals: ivs,
        is_island: false
      });
    }

    let provs_13_geoms = {
      GANGWON: [gangwon_hist, gangwon_hist],
      GYEONGGI: [gyeonggi_no_hs, gyeonggi_hist],
      HWANGHAE: [hwanghae_hist, hwanghae_hist],
      N_CHUNGCHEONG: [n_chung_hist, n_chung_hist],
      N_GYEONGSANG: [n_gyeong_1896, n_gyeong_1896],
      N_HAMGYONG: [n_ham_1896, n_ham_1896],
      N_JEOLLA: [n_jeolla_1896, n_jeolla_1896],
      N_PYONGAN: [n_py_1896, n_py_1896],
      S_CHUNGCHEONG: [s_chung_hist, s_chung_hist],
      S_GYEONGSANG: [s_gyeong_1896, s_gyeong_1896],
      S_HAMGYONG: [s_ham_1896, s_ham_1896],
      S_JEOLLA: [s_jeolla_1896, s_jeolla_1896],
      S_PYONGAN: [s_py_1896, s_py_1896]
    };
    let south_13do = new Set(["GYEONGGI", "N_CHUNGCHEONG", "S_CHUNGCHEONG", "N_JEOLLA", "S_JEOLLA", "N_GYEONGSANG", "S_GYEONGSANG"]);
    for (let [code, meta_p] of Object.entries(meta.korea_13_provinces)) {
      let [g_pre, g_post] = provs_13_geoms[code];
      let t13_end = south_13do.has(code) ? lib.ts(1945, 9, 8) : lib.ts(1945, 9, 2);
      let ivs = [];
      if (code === "GYEONGGI") {
        ivs.push(
          { adm_level: 1, endonym: meta_p.endonym, geom: g_pre, name: meta_p.name, source: srcs.ohm_korea_13do, t_end: lib.ts(1910, 8, 29), t_start: lib.ts(1896, 8, 4) },
          { adm_level: 1, endonym: meta_p.endonym, geom: g_post, name: meta_p.name, source: srcs.ohm_korea_13do, t_end: t13_end, t_start: lib.ts(1910, 8, 29) }
        );
      } else {
        ivs.push({ adm_level: 1, endonym: meta_p.endonym, geom: g_pre, name: meta_p.name, source: srcs.ohm_korea_13do, t_end: t13_end, t_start: lib.ts(1896, 8, 4) });
      }
      entities.push({
        allow_remote: false,
        entity_uid: `CASTLE::KR_13DO_${code}`,
        intervals: ivs,
        is_island: false
      });
    }

    let keijo_1914 = await krClip(ohm[2695823][1]);
    let keijo_1936 = await krClip(ohm[2861478][1]);
    entities.push({
      allow_remote: false,
      entity_uid: "CASTLE::KR_ADM2_KEIJO",
      intervals: [
        { adm_level: 2, endonym: "京城府", geom: keijo_1914, name: "Keijo-fu", source: srcs.ohm_korea_13do, t_end: lib.ts(1936, 3, 21), t_start: lib.ts(1914, 4, 1) },
        { adm_level: 2, endonym: "京城府", geom: keijo_1936, name: "Keijo-fu", source: srcs.ohm_korea_13do, t_end: lib.ts(1945, 9, 8), t_start: lib.ts(1936, 3, 21) }
      ],
      is_island: false
    });

    let t_end_max = lib.ts(2026, 1, 2);
    let rok_specs = [
      ["SEOUL", false, [
        [lib.ts(1945, 9, 8), lib.ts(1946, 9, 28), await krClip(ohm[2861477][1]), "Seoul City", "서울시"],
        [lib.ts(1946, 9, 28), lib.ts(1949, 8, 13), await krClip(ohm[2861476][1]), "Seoul Free City", "서울특별자유시"],
        [lib.ts(1949, 8, 13), lib.ts(1962, 12, 11), await krClip(ohm[2860024][1]), "Seoul Special City", "서울특별시"],
        [lib.ts(1962, 12, 11), lib.ts(1973, 7, 1), await krClip(ohm[2735308][1]), "Seoul Special City", "서울특별시"],
        [lib.ts(1973, 7, 1), t_end_max, await krClip(ohm[2735307][1]), "Seoul Special City", "서울특별시"]
      ]],
      ["GYEONGGI", false, [
        [lib.ts(1945, 9, 8), lib.ts(1946, 9, 28), await krClip(ohm[2888598][1]), "Gyeonggi Province", "경기도"],
        [lib.ts(1946, 9, 28), lib.ts(1949, 8, 13), await krClip(ohm[2888599][1]), "Gyeonggi Province", "경기도"],
        [lib.ts(1949, 8, 13), lib.ts(1953, 7, 27), await krClip(ohm[2888600][1]), "Gyeonggi Province", "경기도"],
        [lib.ts(1953, 7, 27), lib.ts(1962, 12, 12), await krClip(ohm[2888593][1]), "Gyeonggi Province", "경기도"],
        [lib.ts(1962, 12, 12), lib.ts(1973, 7, 1), await krClip(ohm[2888594][1]), "Gyeonggi Province", "경기도"],
        [lib.ts(1973, 7, 1), lib.ts(1977, 12, 31), await krClip(ohm[2888595][1]), "Gyeonggi Province", "경기도"],
        [lib.ts(1977, 12, 31), lib.ts(1981, 7, 1), await krClip(ohm[2889868][1]), "Gyeonggi Province", "경기도"],
        [lib.ts(1981, 7, 1), lib.ts(1989, 1, 1), await krClip(ohm[2888596][1]), "Gyeonggi Province", "경기도"],
        [lib.ts(1989, 1, 1), lib.ts(1995, 3, 1), await krClip(ohm[2888585][1]), "Gyeonggi Province", "경기도"],
        [lib.ts(1995, 3, 1), t_end_max, await krClip(ohm[2795418][1]), "Gyeonggi Province", "경기도"]
      ]],
      ["GANGWON_ROK", false, [
        [lib.ts(1945, 9, 8), lib.ts(1953, 7, 27), await krClip(ohm[2949327][1]), "Gangwon Province (South)", "강원도"],
        [lib.ts(1953, 7, 27), lib.ts(1962, 12, 12), await krClip(ohm[2949328][1]), "Gangwon Province (South)", "강원도"],
        [lib.ts(1962, 12, 12), lib.ts(1977, 12, 31), await krClip(ohm[2741610][1]), "Gangwon Province (South)", "강원도"],
        [lib.ts(1977, 12, 31), lib.ts(2023, 6, 11), await krClip(ohm[2889795][1]), "Gangwon Province (South)", "강원도"],
        [lib.ts(2023, 6, 11), t_end_max, await krClip(ohm[2889795][1]), "Gangwon State", "강원특별자치도"]
      ]],
      ["N_CHUNGCHEONG", false, [
        [lib.ts(1945, 9, 8), lib.ts(2012, 7, 1), await krClip(ohm[2958620][1]), "North Chungcheong Province", "충청북도"],
        [lib.ts(2012, 7, 1), t_end_max, await krClip(ohm[2888642][1]), "North Chungcheong Province", "충청북도"]
      ]],
      ["S_CHUNGCHEONG", false, [
        [lib.ts(1945, 9, 8), lib.ts(1963, 1, 1), await krClip(ohm[2861709][1]), "South Chungcheong Province", "충청남도"],
        [lib.ts(1963, 1, 1), lib.ts(1989, 1, 1), await krClip(ohm[2861710][1]), "South Chungcheong Province", "충청남도"],
        [lib.ts(1989, 1, 1), lib.ts(2012, 7, 1), await krClip(ohm[2861711][1]), "South Chungcheong Province", "충청남도"],
        [lib.ts(2012, 7, 1), t_end_max, await krClip(ohm[2861712][1]), "South Chungcheong Province", "충청남도"]
      ]],
      ["N_JEOLLA", false, [
        [lib.ts(1945, 9, 8), lib.ts(1963, 1, 1), await krClip(ohm[2893608][1]), "North Jeolla Province", "전라북도"],
        [lib.ts(1963, 1, 1), lib.ts(1978, 1, 1), await krClip(ohm[2893607][1]), "North Jeolla Province", "전라북도"],
        [lib.ts(1978, 1, 1), lib.ts(2024, 1, 18), await krClip(ohm[2880054][1]), "North Jeolla Province", "전라북도"],
        [lib.ts(2024, 1, 18), t_end_max, await krClip(ohm[2880056][1]), "Jeonbuk State", "전북특별자치도"]
      ]],
      ["S_JEOLLA", false, [
        [lib.ts(1945, 9, 8), lib.ts(1946, 8, 1), await krClip(ohm[2893609][1]), "South Jeolla Province", "전라남도"],
        [lib.ts(1946, 8, 1), lib.ts(1978, 1, 1), await krClip(ohm[2893611][1]), "South Jeolla Province", "전라남도"],
        [lib.ts(1978, 1, 1), lib.ts(1986, 11, 1), await krClip(ohm[2893610][1]), "South Jeolla Province", "전라남도"],
        [lib.ts(1986, 11, 1), lib.ts(1988, 1, 1), await krClip(ohm[2893612][1]), "South Jeolla Province", "전라남도"],
        [lib.ts(1988, 1, 1), t_end_max, await krClip(ohm[2884569][1]), "South Jeolla Province", "전라남도"]
      ]],
      ["JEJU", true, [
        [lib.ts(1946, 8, 1), lib.ts(1978, 1, 1), await krClip(ohm[2893463][1]), "Jeju Province", "제주도"],
        [lib.ts(1978, 1, 1), lib.ts(2006, 7, 1), await krClip(ohm[2795704][1]), "Jeju Province", "제주도"],
        [lib.ts(2006, 7, 1), t_end_max, await krClip(ohm[2795705][1]), "Jeju Special Self-Governing Province", "제주특별자치도"]
      ]],
      ["N_GYEONGSANG", false, [
        [lib.ts(1945, 9, 8), lib.ts(1962, 12, 12), await krClip(ohm[2949324][1]), "North Gyeongsang Province", "경상북도"],
        [lib.ts(1962, 12, 12), lib.ts(1978, 1, 1), await krClip(ohm[2888648][1]), "North Gyeongsang Province", "경상북도"],
        [lib.ts(1978, 1, 1), lib.ts(1981, 7, 1), await krClip(ohm[2911929][1]), "North Gyeongsang Province", "경상북도"],
        [lib.ts(1981, 7, 1), lib.ts(1995, 3, 1), await krClip(ohm[2888646][1]), "North Gyeongsang Province", "경상북도"],
        [lib.ts(1995, 3, 1), lib.ts(2023, 7, 1), await krClip(ohm[2888645][1]), "North Gyeongsang Province", "경상북도"],
        [lib.ts(2023, 7, 1), t_end_max, await krClip(ohm[2888644][1]), "North Gyeongsang Province", "경상북도"]
      ]],
      ["S_GYEONGSANG", false, [
        [lib.ts(1945, 9, 8), lib.ts(1963, 1, 1), await krClip(ohm[2949326][1]), "South Gyeongsang Province", "경상남도"],
        [lib.ts(1963, 1, 1), lib.ts(1978, 1, 1), await krClip(ohm[2893466][1]), "South Gyeongsang Province", "경상남도"],
        [lib.ts(1978, 1, 1), lib.ts(1978, 2, 15), await krClip(ohm[2893467][1]), "South Gyeongsang Province", "경상남도"],
        [lib.ts(1978, 2, 15), lib.ts(1989, 1, 1), await krClip(ohm[2893468][1]), "South Gyeongsang Province", "경상남도"],
        [lib.ts(1989, 1, 1), lib.ts(1995, 3, 1), await krClip(ohm[2893469][1]), "South Gyeongsang Province", "경상남도"],
        [lib.ts(1995, 3, 1), lib.ts(1997, 7, 15), await krClip(ohm[2860125][1]), "South Gyeongsang Province", "경상남도"],
        [lib.ts(1997, 7, 15), t_end_max, await krClip(ohm[2860123][1]), "South Gyeongsang Province", "경상남도"]
      ]],
      ["BUSAN", false, [
        [lib.ts(1963, 1, 1), lib.ts(1978, 1, 1), await krClip(ohm[2893464][1]), "Busan Direct-Controlled City", "부산직할시"],
        [lib.ts(1978, 1, 1), lib.ts(1978, 2, 15), await krClip(ohm[2888659][1]), "Busan Direct-Controlled City", "부산직할시"],
        [lib.ts(1978, 2, 15), lib.ts(1989, 1, 1), await krClip(ohm[2888658][1]), "Busan Direct-Controlled City", "부산직할시"],
        [lib.ts(1989, 1, 1), lib.ts(1995, 1, 1), await krClip(ohm[2888657][1]), "Busan Direct-Controlled City", "부산직할시"],
        [lib.ts(1995, 1, 1), lib.ts(1995, 3, 1), await krClip(ohm[2888657][1]), "Busan Metropolitan City", "부산광역시"],
        [lib.ts(1995, 3, 1), t_end_max, await krClip(ohm[2795935][1]), "Busan Metropolitan City", "부산광역시"]
      ]],
      ["INCHEON", false, [
        [lib.ts(1981, 7, 1), lib.ts(1989, 1, 1), await krClip(ohm[2795665][1]), "Incheon Direct-Controlled City", "인천직할시"],
        [lib.ts(1989, 1, 1), lib.ts(1995, 1, 1), await krClip(ohm[2795423][1]), "Incheon Direct-Controlled City", "인천직할시"],
        [lib.ts(1995, 1, 1), lib.ts(1995, 3, 1), await krClip(ohm[2795423][1]), "Incheon Metropolitan City", "인천광역시"],
        [lib.ts(1995, 3, 1), t_end_max, await krClip(ohm[2795212][1]), "Incheon Metropolitan City", "인천광역시"]
      ]],
      ["DAEGU", false, [
        [lib.ts(1981, 7, 23), lib.ts(1995, 1, 1), await krClip(ohm[2795675][1]), "Daegu Direct-Controlled City", "대구직할시"],
        [lib.ts(1995, 1, 1), lib.ts(1995, 7, 1), await krClip(ohm[2795675][1]), "Daegu Metropolitan City", "대구광역시"],
        [lib.ts(1995, 7, 1), lib.ts(2023, 7, 1), await krClip(ohm[2795420][1]), "Daegu Metropolitan City", "대구광역시"],
        [lib.ts(2023, 7, 1), t_end_max, await krClip(ohm[2795421][1]), "Daegu Metropolitan City", "대구광역시"]
      ]],
      ["GWANGJU", false, [
        [lib.ts(1986, 11, 1), lib.ts(1988, 1, 1), await krClip(ohm[2884567][1]), "Gwangju Direct-Controlled City", "광주직할시"],
        [lib.ts(1988, 1, 1), lib.ts(1995, 1, 1), await krClip(ohm[2884566][1]), "Gwangju Direct-Controlled City", "광주직할시"],
        [lib.ts(1995, 1, 1), t_end_max, await krClip(ohm[2884565][1]), "Gwangju Metropolitan City", "광주광역시"]
      ]],
      ["DAEJEON", false, [
        [lib.ts(1989, 1, 1), lib.ts(1995, 1, 1), await krClip(ohm[2860091][1]), "Daejeon Direct-Controlled City", "대전직할시"],
        [lib.ts(1995, 1, 1), t_end_max, await krClip(ohm[2860090][1]), "Daejeon Metropolitan City", "대전광역시"]
      ]],
      ["ULSAN", false, [
        [lib.ts(1997, 7, 15), t_end_max, await krClip(ohm[2860030][1]), "Ulsan Metropolitan City", "울산광역시"]
      ]],
      ["SEJONG", false, [
        [lib.ts(2012, 7, 1), t_end_max, await krClip(ohm[2739955][1]), "Sejong Special Self-Governing City", "세종특별자치시"]
      ]]
    ];
    for (let i = 0; i < rok_specs.length; i++) {
      let [code, is_isl, rows] = rok_specs[i];
      let ivs = [];
      for (let x = 0; x < rows.length; x++) {
        let [t0, t1, g, nm, endo] = rows[x];
        if (!g) continue;
        ivs.push({ adm_level: 1, endonym: endo, geom: g, name: nm, source: srcs.ohm_korea_modern, t_end: t1, t_start: t0 });
      }
      if (ivs.length > 0) {
        entities.push({ allow_remote: false, entity_uid: `CASTLE::ROK_${code}`, intervals: ivs, is_island: is_isl });
      }
    }

    let g_hwanghae_undiv = await repairUnion([await krClip(ohm[2911927][1]), await krClip(ohm[2912426][1]), await krClip(ohm[2911932][1])]);
    let g_sp_1946 = await krClip(await repairUnion([ohm[2912434][1], ohm[2912563][1]]));
    let g_sp_1945 = await krClip(await repairUnion([ohm[2912434][1], ohm[2912563][1], ohm[2912427][1]]));
    let g_np_1945 = await krClip(await repairUnion([ohm[2912617][1], ohm[2912618][1]]));
    let g_sp_2004 = await krClip(await repairUnion([ohm[2912432][1], ohm[2911928][1]]));

    let dprk_specs = [
      ["PYONGYANG", [
        [lib.ts(1946, 9, 5), lib.ts(1959, 9, 1), await krClip(ohm[2912427][1]), "Pyongyang Special City", "평양특별시"],
        [lib.ts(1959, 9, 1), lib.ts(1963, 5, 1), await krClip(ohm[2912611][1]), "Pyongyang Direct-Controlled City", "평양직할시"],
        [lib.ts(1963, 5, 1), lib.ts(1972, 1, 1), await krClip(ohm[2912430][1]), "Pyongyang Direct-Controlled City", "평양직할시"],
        [lib.ts(1972, 1, 1), lib.ts(1983, 1, 1), await krClip(ohm[2912612][1]), "Pyongyang Direct-Controlled City", "평양직할시"],
        [lib.ts(1983, 1, 1), lib.ts(2010, 5, 1), await krClip(ohm[2912427][1]), "Pyongyang Direct-Controlled City", "평양직할시"],
        [lib.ts(2010, 5, 1), lib.ts(2012, 1, 1), await krClip(ohm[2912428][1]), "Pyongyang Direct-Controlled City", "평양직할시"],
        [lib.ts(2012, 1, 1), lib.ts(2018, 2, 10), await krClip(ohm[2912616][1]), "Pyongyang Direct-Controlled City", "평양직할시"],
        [lib.ts(2018, 2, 10), t_end_max, await krClip(ohm[2912413][1]), "Pyongyang Direct-Controlled City", "평양직할시"]
      ]],
      ["S_PYONGAN", [
        [lib.ts(1945, 9, 2), lib.ts(1946, 9, 5), g_sp_1945, "South Pyongan Province", "평안남도"],
        [lib.ts(1946, 9, 5), lib.ts(1979, 12, 1), g_sp_1946, "South Pyongan Province", "평안남도"],
        [lib.ts(1979, 12, 1), lib.ts(2004, 1, 1), await krClip(ohm[2912434][1]), "South Pyongan Province", "평안남도"],
        [lib.ts(2004, 1, 1), lib.ts(2010, 1, 1), g_sp_2004, "South Pyongan Province", "평안남도"],
        [lib.ts(2010, 1, 1), t_end_max, await krClip(ohm[2912435][1]), "South Pyongan Province", "평안남도"]
      ]],
      ["N_PYONGAN", [
        [lib.ts(1945, 9, 2), lib.ts(1949, 1, 31), g_np_1945, "North Pyongan Province", "평안북도"],
        [lib.ts(1949, 1, 31), t_end_max, await krClip(ohm[2912617][1]), "North Pyongan Province", "평안북도"]
      ]],
      ["CHAGANG", [
        [lib.ts(1949, 1, 31), t_end_max, await krClip(ohm[2912618][1]), "Chagang Province", "자강도"]
      ]],
      ["RYANGGANG", [
        [lib.ts(1954, 10, 30), lib.ts(1965, 1, 1), await krClip(ohm[2958433][1]), "Ryanggang Province", "량강도"],
        [lib.ts(1965, 1, 1), t_end_max, await krClip(ohm[2912566][1]), "Ryanggang Province", "량강도"]
      ]],
      ["HWANGHAE_UNDIV", [
        [lib.ts(1945, 9, 2), lib.ts(1953, 7, 27), hwanghae_hist, "Hwanghae Province", "황해도"],
        [lib.ts(1953, 7, 27), lib.ts(1954, 10, 30), g_hwanghae_undiv, "Hwanghae Province", "황해도"]
      ]],
      ["S_HWANGHAE", [
        [lib.ts(1954, 10, 30), lib.ts(1988, 7, 1), await krClip(ohm[2911927][1]), "South Hwanghae Province", "황해남도"],
        [lib.ts(1988, 7, 1), t_end_max, await krClip(ohm[2912564][1]), "South Hwanghae Province", "황해남도"]
      ]],
      ["N_HWANGHAE", [
        [lib.ts(1954, 10, 30), lib.ts(2010, 5, 1), await krClip(ohm[2912426][1]), "North Hwanghae Province", "황해북도"],
        [lib.ts(2010, 5, 1), lib.ts(2012, 1, 1), await krClip(ohm[2912261][1]), "North Hwanghae Province", "황해북도"],
        [lib.ts(2012, 1, 1), lib.ts(2019, 2, 1), await krClip(ohm[2912417][1]), "North Hwanghae Province", "황해북도"],
        [lib.ts(2019, 2, 1), lib.ts(2023, 2, 1), await krClip(ohm[2912419][1]), "North Hwanghae Province", "황해북도"],
        [lib.ts(2023, 2, 1), t_end_max, await krClip(ohm[2912262][1]), "North Hwanghae Province", "황해북도"]
      ]],
      ["KANGWON_DPRK", [
        [lib.ts(1945, 9, 2), lib.ts(1953, 7, 27), await krClip(ohm[2912377][1]), "Kangwon Province (North)", "강원도"],
        [lib.ts(1953, 7, 27), lib.ts(1955, 3, 5), await krClip(ohm[2912378][1]), "Kangwon Province (North)", "강원도"],
        [lib.ts(1955, 3, 5), t_end_max, await krClip(ohm[2912379][1]), "Kangwon Province (North)", "강원도"]
      ]],
      ["S_HAMGYONG", [
        [lib.ts(1945, 9, 2), lib.ts(1952, 12, 22), await repairUnion([await krClip(ohm[2958446][1]), ryanggang_from_sham]), "South Hamgyong Province", "함경남도"],
        [lib.ts(1952, 12, 22), lib.ts(1954, 10, 30), await repairUnion([await krClip(ohm[2958445][1]), ryanggang_from_sham]), "South Hamgyong Province", "함경남도"],
        [lib.ts(1954, 10, 30), lib.ts(1955, 3, 5), await krClip(ohm[2958437][1]), "South Hamgyong Province", "함경남도"],
        [lib.ts(1955, 3, 5), lib.ts(1960, 1, 1), await krClip(ohm[2958435][1]), "South Hamgyong Province", "함경남도"],
        [lib.ts(1960, 1, 1), lib.ts(1965, 1, 1), await krClip(ohm[2958434][1]), "South Hamgyong Province", "함경남도"],
        [lib.ts(1965, 1, 1), lib.ts(1970, 8, 1), await krClip(ohm[2958436][1]), "South Hamgyong Province", "함경남도"],
        [lib.ts(1970, 8, 1), t_end_max, await krClip(ohm[2912567][1]), "South Hamgyong Province", "함경남도"]
      ]],
      ["N_HAMGYONG", [
        [lib.ts(1945, 9, 2), lib.ts(1952, 12, 1), await krClip(ohm[2958418][1]), "North Hamgyong Province", "함경북도"],
        [lib.ts(1952, 12, 1), lib.ts(1954, 10, 30), await krClip(ohm[2958447][1]), "North Hamgyong Province", "함경북도"],
        [lib.ts(1954, 10, 30), lib.ts(1955, 3, 4), await krClip(ohm[2958417][1]), "North Hamgyong Province", "함경북도"],
        [lib.ts(1955, 3, 4), lib.ts(1993, 9, 1), await krClip(ohm[2958416][1]), "North Hamgyong Province", "함경북도"],
        [lib.ts(1993, 9, 1), t_end_max, await krClip(ohm[2912565][1]), "North Hamgyong Province", "함경북도"]
      ]],
      ["NAMPO", [
        [lib.ts(1979, 12, 1), lib.ts(1988, 7, 1), await krClip(ohm[2912562][1]), "Nampo Direct-Controlled City", "남포직할시"],
        [lib.ts(1988, 7, 1), lib.ts(2004, 1, 1), await krClip(ohm[2912563][1]), "Nampo Direct-Controlled City", "남포직할시"],
        [lib.ts(2010, 1, 1), t_end_max, await krClip(ohm[2911928][1]), "Nampo Special City", "남포특별시"]
      ]],
      ["RASON", [
        [lib.ts(1993, 9, 1), lib.ts(2000, 8, 1), await krClip(ohm[2912568][1]), "Rajin-Sonbong Special City", "라진선봉시"],
        [lib.ts(2000, 8, 1), t_end_max, await krClip(ohm[2912569][1]), "Rason Special City", "라선특별시"]
      ]],
      ["KAESONG", [
        [lib.ts(2019, 2, 1), lib.ts(2023, 2, 1), await krClip(ohm[2907531][1]), "Kaesong Special City", "개성특별시"],
        [lib.ts(2023, 2, 1), t_end_max, await krClip(ohm[2911932][1]), "Kaesong Special City", "개성특별시"]
      ]]
    ];
    for (let i = 0; i < dprk_specs.length; i++) {
      let [code, rows] = dprk_specs[i];
      let ivs = [];
      for (let x = 0; x < rows.length; x++) {
        let [t0, t1, g, nm, endo] = rows[x];
        if (!g) continue;
        ivs.push({ adm_level: 1, endonym: endo, geom: g, name: nm, source: srcs.ohm_korea_modern, t_end: t1, t_start: t0 });
      }
      if (ivs.length > 0) {
        entities.push({ allow_remote: false, entity_uid: `CASTLE::DPRK_${code}`, intervals: ivs, is_island: false });
      }
    }

    //Return statement
    return entities;
  };

  module.exports = {
    buildKoreaEntities: buildKoreaEntities
  };
}
