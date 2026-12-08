//Import modules
let path = require("node:path");
let lib = require("../region_extractor_lib.js");
let {
  boundaryIntersectLength,
  cleanRomajiSeat,
  GLOBAL_ADM2,
  repairDiff,
  repairInter,
  repairUnion
} = require("./helpers.js");

//Initialise functions
{
  /**
   * Constructs raw entity timelines for Japan (400 AD .. 2026 AD).
   * @alias castle.japan.buildJapanEntities
   *
   * @param {Object} arg0_data
   * @param {Object} arg1_meta
   * @param {Object} arg2_tables
   * @param {Object|null} arg3_defacto_idx
   *
   * @returns {Promise<Array<Object>>}
   */
  let buildJapanEntities = async function (arg0_data, arg1_meta, arg2_tables, arg3_defacto_idx) {
    //Convert from parameters
    let data = arg0_data;
    let defacto_idx = arg3_defacto_idx || null;
    let meta = arg1_meta;
    let tables = arg2_tables || {};

    //Declare local instance variables
    let amami_geom = data.amami_geom;
    let dmyo_1664 = data.dmyo_1664;
    let entities = [];
    let jp_adm1 = data.jp_adm1;
    let jp_land = data.jp_land;
    let jp_land_no_amami = data.jp_land_no_amami;
    let kuni_chgis = data.kuni_chgis;
    let n_kurils = data.n_kurils;
    let ohm = data.ohm;
    let s_kurils = data.s_kurils;
    let srcs = meta.sources;
    let traced = data.traced;

    let jpClip = async function (arg0_g, arg1_with_amami) {
      //Return statement
      return repairInter(arg0_g, arg1_with_amami ? jp_land : jp_land_no_amami);
    };

    let ymt_feats = (traced.jp_yamato_svg || []).map(function (ft) { return ft.geom; }).filter(Boolean);
    if (ymt_feats.length > 0) {
      let g_ymt = await jpClip(await repairUnion(ymt_feats), false);
      if (g_ymt && (await lib.approxKm2(g_ymt)) > 100.0) {
        let ymt_meta = meta.traced_ancient_names["Yamato Kingship"];
        entities.push({
          allow_remote: false,
          entity_uid: "CASTLE::JP_YAMATO_KINAI",
          intervals: [{
            adm_level: 1,
            endonym: ymt_meta.endonym,
            geom: g_ymt,
            name: ymt_meta.name,
            source: srcs.svg_jp_yamato,
            t_end: lib.ts(701, 1, 1),
            t_start: lib.ts(400, 1, 1)
          }],
          is_island: false
        });
      }
    }

    let ohm_jp_kuni_ids = tables.ohm_jp_kuni_ids || {};
    let ritsuryo_geoms = {};
    let ritsuryo_srcs = {};
    for (let [oid_str, nm] of Object.entries(ohm_jp_kuni_ids)) {
      let oid = parseInt(oid_str, 10);
      if (ohm[oid]) {
        let g_c = await jpClip(ohm[oid][1], false);
        if (g_c) {
          ritsuryo_geoms[nm] = g_c;
          ritsuryo_srcs[nm] = srcs.ohm_ritsuryo;
        }
      }
    }

    let ohm_union = await repairUnion(Object.values(ritsuryo_geoms));
    let norm_svg = {
      "Bitchū": "Bitchu", "Hōki": "Hoki", "Hyūga": "Hyuga",
      "Ōmi": "Omi", "Ōsumi": "Osumi", "Shimōsa": "Shimosa",
      "Suō": "Suo", "Tōtōmi": "Totomi"
    };
    let svg_fts = traced.jp_provinces_svg || [];
    for (let i = 0; i < svg_fts.length; i++) {
      let ft = svg_fts[i];
      let raw_nm = ft.props.name || "";
      let nm = norm_svg[raw_nm] || raw_nm;
      if (nm === "Ezo" || ritsuryo_geoms[nm] || !meta.jp_kuni[nm]) continue;
      let g_raw = (nm === "Oki") ? ft.geom : await repairDiff(ft.geom, ohm_union);
      let g_svg = await jpClip(g_raw, false);
      if (g_svg) {
        ritsuryo_geoms[nm] = g_svg;
        ritsuryo_srcs[nm] = srcs.svg_provinces_jp;
      }
    }

    let chgis_list = [];
    for (let [k, g] of Object.entries(kuni_chgis)) {
      if (k !== "Matsumae" && g) chgis_list.push(await jpClip(g, false));
    }
    let all_chgis_union = await repairUnion(chgis_list);
    let rit_union = await repairUnion(Object.values(ritsuryo_geoms));
    if (all_chgis_union && rit_union) {
      let seam_gaps = await repairDiff(all_chgis_union, rit_union);
      if (seam_gaps) {
        let gap_parts = (seam_gaps.type === "MultiPolygon")
          ? seam_gaps.coordinates.map(function (c) { return { coordinates: c, type: "Polygon" }; })
          : [seam_gaps];
        let gap_buckets = {};
        for (let i = 0; i < gap_parts.length; i++) {
          let gp = gap_parts[i];
          let gp_area = await lib.GeosFramework.area(gp);
          if (gp_area <= 1e-6 || gp_area >= 0.35) continue;
          let gp_buf = await lib.GeosFramework.buffer(gp, 0.015);
          let gp_buf_small = await lib.GeosFramework.buffer(gp, 0.005);
          let best_k = null;
          let best_score = [-1.0, -1.0];
          for (let [k_nm, g_k] of Object.entries(ritsuryo_geoms)) {
            if (!g_k || !(await lib.GeosFramework.intersects(g_k, gp_buf))) continue;
            let inter_g = await lib.GeosFramework.intersection(gp_buf, g_k);
            let sc_area = inter_g ? await lib.GeosFramework.area(inter_g) : 0.0;
            if (sc_area <= 0.0) continue;
            let sc_len = await boundaryIntersectLength(g_k, gp_buf_small);
            if (sc_area > best_score[0] || (sc_area === best_score[0] && sc_len > best_score[1])) {
              best_score = [sc_area, sc_len];
              best_k = k_nm;
            }
          }
          if (best_k !== null) {
            if (!gap_buckets[best_k]) gap_buckets[best_k] = [];
            gap_buckets[best_k].push(gp);
          }
        }
        for (let [k_nm, gps] of Object.entries(gap_buckets)) {
          ritsuryo_geoms[k_nm] = await repairUnion([ritsuryo_geoms[k_nm]].concat(gps));
        }
      }
    }

    let em7_ft = (traced.jp_emishi_7c || []).find(function (ft) { return String(ft.props.name || "").includes("Emishi"); });
    let em8_ft = (traced.jp_emishi_8c || []).find(function (ft) { return String(ft.props.name || "").includes("Emishi"); });
    let emishi_7c = em7_ft ? em7_ft.geom : null;
    let emishi_8c = em8_ft ? em8_ft.geom : null;

    let kag_geom = jp_adm1.Kagoshima || null;
    let tokara_geom = null;
    if (kag_geom) {
      let kag_parts = (kag_geom.type === "MultiPolygon")
        ? kag_geom.coordinates.map(function (c) { return { coordinates: c, type: "Polygon" }; })
        : [kag_geom];
      let tok_parts = [];
      for (let i = 0; i < kag_parts.length; i++) {
        let p = kag_parts[i];
        let c = await lib.GeosFramework.centroid(p);
        if (c && c[1] >= 28.85 && c[1] <= 30.18) tok_parts.push(p);
      }
      if (tok_parts.length > 0) tokara_geom = await repairUnion(tok_parts);
    }

    for (let [kuni_nm, kuni_meta] of Object.entries(meta.jp_kuni)) {
      let g_rit = ritsuryo_geoms[kuni_nm] || null;
      let g_edo = await jpClip(kuni_chgis[kuni_nm] || null, false);
      if (g_rit && g_edo && all_chgis_union) {
        let rit_extra = await repairDiff(g_rit, all_chgis_union);
        if (rit_extra && (await lib.approxKm2(rit_extra)) > 0.5) {
          g_edo = await repairUnion([g_edo, rit_extra]);
        }
      }
      if (kuni_nm === "Satsuma" && tokara_geom) {
        g_rit = g_rit ? await repairUnion([g_rit, tokara_geom]) : tokara_geom;
        g_edo = g_edo ? await repairUnion([g_edo, tokara_geom]) : tokara_geom;
      }
      if (!g_rit) g_rit = g_edo;
      if (!g_edo) g_edo = g_rit;
      if (!g_rit) continue;

      let src_rit = ritsuryo_srcs[kuni_nm] || srcs.svg_provinces_jp;
      let src_edo = srcs.chgis_tokugawa_kuni;
      let endo = kuni_meta.endonym;
      let is_isl = Boolean(kuni_meta.is_island);
      let disp_nm = `${kuni_nm} Province`;
      let ivs = [];

      if (kuni_nm === "Echigo") {
        let g_701 = await repairUnion([g_rit, ritsuryo_geoms.Dewa]);
        if (emishi_7c) g_701 = await repairDiff(g_701, emishi_7c);
        ivs.push(
          { adm_level: 1, endonym: endo, geom: g_701, name: disp_nm, source: `${src_rit}; ${srcs.harbinger_emishi}`, t_end: lib.ts(712, 9, 23), t_start: lib.ts(701, 1, 1) },
          { adm_level: 1, endonym: endo, geom: g_rit, name: disp_nm, source: src_rit, t_end: lib.ts(1600, 1, 1), t_start: lib.ts(712, 9, 23) },
          { adm_level: 1, endonym: endo, geom: g_edo, name: disp_nm, source: src_edo, t_end: lib.ts(1871, 8, 29), t_start: lib.ts(1600, 1, 1) }
        );
      } else if (kuni_nm === "Dewa") {
        let g_712 = emishi_7c ? await repairDiff(g_rit, emishi_7c) : g_rit;
        let g_750 = emishi_8c ? await repairDiff(g_rit, emishi_8c) : g_rit;
        ivs.push(
          { adm_level: 1, endonym: endo, geom: g_712, name: disp_nm, source: `${src_rit}; ${srcs.harbinger_emishi}`, t_end: lib.ts(750, 1, 1), t_start: lib.ts(712, 9, 23) },
          { adm_level: 1, endonym: endo, geom: g_750, name: disp_nm, source: `${src_rit}; ${srcs.harbinger_emishi}`, t_end: lib.ts(802, 1, 1), t_start: lib.ts(750, 1, 1) },
          { adm_level: 1, endonym: endo, geom: g_rit, name: disp_nm, source: src_rit, t_end: lib.ts(1600, 1, 1), t_start: lib.ts(802, 1, 1) },
          { adm_level: 1, endonym: endo, geom: g_edo, name: disp_nm, source: src_edo, t_end: lib.ts(1871, 8, 29), t_start: lib.ts(1600, 1, 1) }
        );
      } else if (kuni_nm === "Mutsu") {
        let g_701 = emishi_7c ? await repairDiff(g_rit, emishi_7c) : g_rit;
        let g_750 = emishi_8c ? await repairDiff(g_rit, emishi_8c) : g_rit;
        ivs.push(
          { adm_level: 1, endonym: endo, geom: g_701, name: disp_nm, source: `${src_rit}; ${srcs.harbinger_emishi}`, t_end: lib.ts(750, 1, 1), t_start: lib.ts(701, 1, 1) },
          { adm_level: 1, endonym: endo, geom: g_750, name: disp_nm, source: `${src_rit}; ${srcs.harbinger_emishi}`, t_end: lib.ts(802, 1, 1), t_start: lib.ts(750, 1, 1) },
          { adm_level: 1, endonym: endo, geom: g_rit, name: disp_nm, source: src_rit, t_end: lib.ts(1600, 1, 1), t_start: lib.ts(802, 1, 1) },
          { adm_level: 1, endonym: endo, geom: g_edo, name: disp_nm, source: src_edo, t_end: lib.ts(1871, 8, 29), t_start: lib.ts(1600, 1, 1) }
        );
      } else if (kuni_nm === "Echizen") {
        let g_701 = await repairUnion([g_rit, ritsuryo_geoms.Noto, ritsuryo_geoms.Kaga]);
        let g_718 = await repairUnion([g_rit, ritsuryo_geoms.Kaga]);
        ivs.push(
          { adm_level: 1, endonym: endo, geom: g_701, name: disp_nm, source: src_rit, t_end: lib.ts(718, 5, 2), t_start: lib.ts(701, 1, 1) },
          { adm_level: 1, endonym: endo, geom: g_718, name: disp_nm, source: src_rit, t_end: lib.ts(823, 3, 1), t_start: lib.ts(718, 5, 2) },
          { adm_level: 1, endonym: endo, geom: g_rit, name: disp_nm, source: src_rit, t_end: lib.ts(1600, 1, 1), t_start: lib.ts(823, 3, 1) },
          { adm_level: 1, endonym: endo, geom: g_edo, name: disp_nm, source: src_edo, t_end: lib.ts(1871, 8, 29), t_start: lib.ts(1600, 1, 1) }
        );
      } else if (kuni_nm === "Noto") {
        ivs.push(
          { adm_level: 1, endonym: endo, geom: g_rit, name: disp_nm, source: src_rit, t_end: lib.ts(1600, 1, 1), t_start: lib.ts(718, 5, 2) },
          { adm_level: 1, endonym: endo, geom: g_edo, name: disp_nm, source: src_edo, t_end: lib.ts(1871, 8, 29), t_start: lib.ts(1600, 1, 1) }
        );
      } else if (kuni_nm === "Kaga") {
        ivs.push(
          { adm_level: 1, endonym: endo, geom: g_rit, name: disp_nm, source: src_rit, t_end: lib.ts(1600, 1, 1), t_start: lib.ts(823, 3, 1) },
          { adm_level: 1, endonym: endo, geom: g_edo, name: disp_nm, source: src_edo, t_end: lib.ts(1871, 8, 29), t_start: lib.ts(1600, 1, 1) }
        );
      } else if (kuni_nm === "Bizen" || kuni_nm === "Hyuga" || kuni_nm === "Tamba") {
        let sub_k = (kuni_nm === "Bizen") ? "Mimasaka" : ((kuni_nm === "Hyuga") ? "Osumi" : "Tango");
        let g_701 = await repairUnion([g_rit, ritsuryo_geoms[sub_k]]);
        ivs.push(
          { adm_level: 1, endonym: endo, geom: g_701, name: disp_nm, source: src_rit, t_end: lib.ts(713, 4, 3), t_start: lib.ts(701, 1, 1) },
          { adm_level: 1, endonym: endo, geom: g_rit, name: disp_nm, source: src_rit, t_end: lib.ts(1600, 1, 1), t_start: lib.ts(713, 4, 3) },
          { adm_level: 1, endonym: endo, geom: g_edo, name: disp_nm, source: src_edo, t_end: lib.ts(1871, 8, 29), t_start: lib.ts(1600, 1, 1) }
        );
      } else if (kuni_nm === "Mimasaka" || kuni_nm === "Osumi" || kuni_nm === "Tango") {
        ivs.push(
          { adm_level: 1, endonym: endo, geom: g_rit, name: disp_nm, source: src_rit, t_end: lib.ts(1600, 1, 1), t_start: lib.ts(713, 4, 3) },
          { adm_level: 1, endonym: endo, geom: g_edo, name: disp_nm, source: src_edo, t_end: lib.ts(1871, 8, 29), t_start: lib.ts(1600, 1, 1) }
        );
      } else if (kuni_nm === "Kawachi") {
        let g_701 = await repairUnion([g_rit, ritsuryo_geoms.Izumi]);
        ivs.push(
          { adm_level: 1, endonym: endo, geom: g_701, name: disp_nm, source: src_rit, t_end: lib.ts(716, 4, 19), t_start: lib.ts(701, 1, 1) },
          { adm_level: 1, endonym: endo, geom: g_rit, name: disp_nm, source: src_rit, t_end: lib.ts(1600, 1, 1), t_start: lib.ts(716, 4, 19) },
          { adm_level: 1, endonym: endo, geom: g_edo, name: disp_nm, source: src_edo, t_end: lib.ts(1871, 8, 29), t_start: lib.ts(1600, 1, 1) }
        );
      } else if (kuni_nm === "Izumi") {
        ivs.push(
          { adm_level: 1, endonym: endo, geom: g_rit, name: disp_nm, source: src_rit, t_end: lib.ts(1600, 1, 1), t_start: lib.ts(716, 4, 19) },
          { adm_level: 1, endonym: endo, geom: g_edo, name: disp_nm, source: src_edo, t_end: lib.ts(1871, 8, 29), t_start: lib.ts(1600, 1, 1) }
        );
      } else if (kuni_nm === "Kazusa") {
        let g_701 = await repairUnion([g_rit, ritsuryo_geoms["Awa (Kanto)"]]);
        ivs.push(
          { adm_level: 1, allow_remote: true, endonym: endo, geom: g_701, name: disp_nm, source: src_rit, t_end: lib.ts(718, 5, 2), t_start: lib.ts(701, 1, 1) },
          { adm_level: 1, allow_remote: true, endonym: endo, geom: g_rit, name: disp_nm, source: src_rit, t_end: lib.ts(1201, 1, 1), t_start: lib.ts(718, 5, 2) },
          { adm_level: 1, endonym: endo, geom: g_rit, name: disp_nm, source: src_rit, t_end: lib.ts(1600, 1, 1), t_start: lib.ts(1201, 1, 1) },
          { adm_level: 1, endonym: endo, geom: g_edo, name: disp_nm, source: src_edo, t_end: lib.ts(1871, 8, 29), t_start: lib.ts(1600, 1, 1) }
        );
      } else if (kuni_nm === "Shimosa" || kuni_nm === "Hitachi") {
        ivs.push(
          { adm_level: 1, allow_remote: true, endonym: endo, geom: g_rit, name: disp_nm, source: src_rit, t_end: lib.ts(1201, 1, 1), t_start: lib.ts(701, 1, 1) },
          { adm_level: 1, endonym: endo, geom: g_rit, name: disp_nm, source: src_rit, t_end: lib.ts(1600, 1, 1), t_start: lib.ts(1201, 1, 1) },
          { adm_level: 1, endonym: endo, geom: g_edo, name: disp_nm, source: src_edo, t_end: lib.ts(1871, 8, 29), t_start: lib.ts(1600, 1, 1) }
        );
      } else if (kuni_nm === "Awa (Kanto)") {
        ivs.push(
          { adm_level: 1, endonym: endo, geom: g_rit, name: disp_nm, source: src_rit, t_end: lib.ts(1600, 1, 1), t_start: lib.ts(718, 5, 2) },
          { adm_level: 1, endonym: endo, geom: g_edo, name: disp_nm, source: src_edo, t_end: lib.ts(1871, 8, 29), t_start: lib.ts(1600, 1, 1) }
        );
      } else {
        ivs.push(
          { adm_level: 1, endonym: endo, geom: g_rit, name: disp_nm, source: src_rit, t_end: lib.ts(1600, 1, 1), t_start: lib.ts(701, 1, 1) },
          { adm_level: 1, endonym: endo, geom: g_edo, name: disp_nm, source: src_edo, t_end: lib.ts(1871, 8, 29), t_start: lib.ts(1600, 1, 1) }
        );
      }

      let slug = kuni_nm.toUpperCase().replace(/[^A-Z0-9]+/g, "_").replace(/^_+|_+$/g, "");
      entities.push({
        allow_remote: false,
        entity_uid: `CASTLE::JP_KUNI_${slug}`,
        intervals: ivs,
        is_island: is_isl
      });
    }

    let ov_dmyo = meta.dmyo_seat_overrides || {};
    for (let i = 0; i < dmyo_1664.length; i++) {
      let ft = dmyo_1664[i];
      let pr = ft.props;
      let code = String(pr.DMYO_CODE || "").trim();
      if (code === "3") continue;
      let g = ft.geom;
      if ((await lib.approxKm2(g)) < 1.0) continue;
      let d_name;
      let d_endo;
      if (ov_dmyo[code]) {
        d_name = ov_dmyo[code].name;
        d_endo = ov_dmyo[code].endonym;
      } else {
        let seat_kj = String(pr.SEAT_KJ || "").trim();
        let seat_rm = cleanRomajiSeat(pr.SEAT_RMJI || "", tables.replacements);
        if (!seat_rm || !seat_kj) continue;
        d_name = `${seat_rm} Domain`;
        d_endo = `${seat_kj}藩`;
      }
      entities.push({
        allow_remote: false,
        entity_uid: `CASTLE::JP_HAN_${code}`,
        intervals: [{
          adm_level: 2,
          endonym: d_endo,
          geom: g,
          name: d_name,
          source: srcs.chgis_tokugawa_dmyo,
          t_end: lib.ts(1871, 8, 29),
          t_start: lib.ts(1664, 1, 1)
        }],
        is_island: (code === "180" || code === "183")
      });
    }

    let t_end_max = lib.ts(2026, 1, 2);
    let hk_base = jp_adm1.Hokkaido;
    let dmyo3_ft = dmyo_1664.find(function (ft) { return String(ft.props.DMYO_CODE || "").trim() === "3"; });
    let matsumae_raw = kuni_chgis.Matsumae || (dmyo3_ft ? dmyo3_ft.geom : null);
    let matsumae_wajinchi = (matsumae_raw && hk_base)
      ? await repairInter(await lib.GeosFramework.buffer(matsumae_raw, 0.015), hk_base)
      : matsumae_raw;
    let hokkaido_ivs = [];
    let hk_regime_ranges = [];

    if (defacto_idx && hk_base) {
      let t_hk0 = lib.ts(1274, 1, 1);
      let t_hk_end = lib.ts(1799, 1, 1);
      let hk_wajin_clip = matsumae_wajinchi || hk_base;
      let base_idx = defacto_idx._base;
      let breaks = new Set([t_hk0, lib.ts(1590, 1, 1), t_hk_end]);
      for (let i = 0; i < base_idx.intervals.length; i++) {
        let iv = base_idx.intervals[i];
        if (parseInt(iv.state_id, 10) !== 1626) continue;
        if (iv.t_end <= t_hk0 || iv.t_start >= t_hk_end) continue;
        let g_iv = base_idx.getGeom(iv.geom_idx);
        if (g_iv && (await lib.GeosFramework.intersects(g_iv, hk_wajin_clip))) {
          if (t_hk0 < iv.t_start && iv.t_start < t_hk_end) breaks.add(Math.trunc(iv.t_start));
          if (t_hk0 < iv.t_end && iv.t_end < t_hk_end) breaks.add(Math.trunc(iv.t_end));
        }
      }
      let b_sorted = Array.from(breaks).sort(function (a, b) { return a - b; });
      let raw_segs = [];
      for (let i = 0; i < b_sorted.length - 1; i++) {
        let t_a = b_sorted[i];
        let t_b = b_sorted[i + 1];
        if (t_b <= t_a) continue;
        let t_mid = Math.trunc((t_a + t_b)/2);
        let cands = defacto_idx._queryActiveLocal(hk_wajin_clip, t_mid, 0.0);
        let g_parts = [];
        for (let x = 0; x < cands.length; x++) {
          let [iv, , poly] = cands[x];
          if (parseInt(iv.state_id, 10) === 1626) {
            let p = await repairInter(hk_wajin_clip, poly);
            if (p) g_parts.push(p);
          }
        }
        let g_seg = await repairUnion(g_parts);
        if ((!g_seg || (await lib.approxKm2(g_seg)) <= 50.0) && t_a >= lib.ts(1590, 1, 1) && matsumae_wajinchi) {
          g_seg = matsumae_wajinchi;
        }
        if (g_seg && (await lib.approxKm2(g_seg)) > 50.0) {
          let era_tag = (t_a >= lib.ts(1590, 1, 1)) ? "matsumae" : "ando";
          raw_segs.push([t_a, t_b, g_seg, await lib.GeosFramework.area(g_seg), era_tag]);
        }
      }
      for (let i = 0; i < raw_segs.length; i++) {
        let [t_a, t_b, g_seg, area_deg, era_tag] = raw_segs[i];
        let prev = (hk_regime_ranges.length > 0) ? hk_regime_ranges[hk_regime_ranges.length - 1] : null;
        if (prev && prev[4] === era_tag && prev[1] === t_a && Math.abs(prev[3] - area_deg) < 0.15) {
          prev[1] = t_b;
        } else {
          hk_regime_ranges.push([t_a, t_b, g_seg, area_deg, era_tag]);
        }
      }
    }

    for (let i = 0; i < hk_regime_ranges.length; i++) {
      let [t_a, t_b, g_seg, , era_tag] = hk_regime_ranges[i];
      if (era_tag === "ando") {
        hokkaido_ivs.push({ adm_level: 1, endonym: "安東・蠣崎氏蝦夷地", geom: g_seg, name: "Ando-Kakizaki Ezo", source: srcs.chgis_tokugawa_kuni, t_end: t_b, t_start: t_a });
      } else {
        hokkaido_ivs.push({ adm_level: 1, endonym: "松前藩", geom: g_seg, name: "Matsumae Domain", source: srcs.chgis_tokugawa_kuni, t_end: t_b, t_start: t_a });
      }
    }

    let hk_1799 = hk_base;
    let hk_plus_sk = await repairUnion([hk_base, s_kurils].filter(Boolean));
    let hk_plus_all_k = await repairUnion([hk_base, s_kurils, n_kurils].filter(Boolean));
    if (hk_1799) {
      hokkaido_ivs.push(
        { adm_level: 1, endonym: "蝦夷地", geom: hk_1799, name: "Ezo Magistracy", source: srcs.chgis_tokugawa_kuni, t_end: lib.ts(1855, 2, 7), t_start: lib.ts(1799, 1, 1) },
        { adm_level: 1, endonym: "蝦夷地", geom: hk_plus_sk || hk_1799, name: "Ezo Magistracy", source: srcs.chgis_tokugawa_kuni, t_end: lib.ts(1869, 8, 15), t_start: lib.ts(1855, 2, 7) }
      );
    }
    hokkaido_ivs.push(
      { adm_level: 1, endonym: "開拓使", geom: hk_plus_sk, name: "Hokkaido (Kaitakushi)", source: `${srcs.ne_10m_admin1}; ${srcs.meiji_pref_history}`, t_end: lib.ts(1875, 5, 7), t_start: lib.ts(1869, 8, 15) },
      { adm_level: 1, endonym: "開拓使", geom: hk_plus_all_k, name: "Hokkaido (Kaitakushi)", source: `${srcs.ne_10m_admin1}; ${srcs.meiji_pref_history}`, t_end: lib.ts(1886, 1, 26), t_start: lib.ts(1875, 5, 7) },
      { adm_level: 1, endonym: "北海道", geom: hk_plus_all_k, name: "Hokkaido", source: srcs.ne_10m_admin1, t_end: lib.ts(1945, 8, 18), t_start: lib.ts(1886, 1, 26) },
      { adm_level: 1, endonym: "北海道", geom: hk_plus_sk, name: "Hokkaido", source: srcs.ne_10m_admin1, t_end: lib.ts(1945, 9, 2), t_start: lib.ts(1945, 8, 18) },
      { adm_level: 1, endonym: "北海道", geom: hk_base, name: "Hokkaido", source: srcs.ne_10m_admin1, t_end: t_end_max, t_start: lib.ts(1945, 9, 2) }
    );
    entities.push({
      allow_remote: true,
      entity_uid: "CASTLE::JP_PREF_HOKKAIDO",
      intervals: hokkaido_ivs,
      is_island: true
    });

    let kanji_map = meta.jp_prefecture_kanji;
    let stable_prefs = [
      "Aomori", "Iwate", "Miyagi", "Akita", "Yamagata", "Fukushima",
      "Ibaraki", "Tochigi", "Gunma", "Saitama", "Chiba", "Kanagawa",
      "Niigata", "Yamanashi", "Nagano", "Gifu", "Shizuoka", "Aichi", "Mie",
      "Hyogo", "Wakayama", "Okayama", "Hiroshima", "Yamaguchi",
      "Fukuoka", "Kumamoto", "Oita"
    ];
    for (let i = 0; i < stable_prefs.length; i++) {
      let pnm = stable_prefs[i];
      entities.push({
        allow_remote: false,
        entity_uid: `CASTLE::JP_PREF_${pnm.toUpperCase()}`,
        intervals: [{
          adm_level: 1,
          endonym: kanji_map[pnm],
          geom: jp_adm1[pnm],
          name: `${pnm} Prefecture`,
          source: srcs.ne_10m_admin1,
          t_end: t_end_max,
          t_start: lib.ts(1871, 8, 29)
        }],
        is_island: false
      });
    }

    entities.push(
      {
        allow_remote: false,
        entity_uid: "CASTLE::JP_PREF_TOKYO",
        intervals: [
          { adm_level: 1, endonym: "東京府", geom: jp_adm1.Tokyo, name: "Tokyo-fu", source: srcs.ne_10m_admin1, t_end: lib.ts(1943, 7, 1), t_start: lib.ts(1871, 8, 29) },
          { adm_level: 1, endonym: "東京都", geom: jp_adm1.Tokyo, name: "Tokyo Metropolis", source: srcs.ne_10m_admin1, t_end: t_end_max, t_start: lib.ts(1943, 7, 1) }
        ],
        is_island: false
      },
      {
        allow_remote: false,
        entity_uid: "CASTLE::JP_PREF_KYOTO",
        intervals: [{ adm_level: 1, endonym: "京都府", geom: jp_adm1.Kyoto, name: "Kyoto-fu", source: srcs.ne_10m_admin1, t_end: t_end_max, t_start: lib.ts(1871, 8, 29) }],
        is_island: false
      }
    );

    let shiga_1872 = await jpClip(ohm[2796629][1], false);
    let shiga_1876 = await jpClip(ohm[2796628][1], false);
    entities.push({
      allow_remote: false,
      entity_uid: "CASTLE::JP_PREF_SHIGA",
      intervals: [
        { adm_level: 1, endonym: "滋賀県", geom: shiga_1872 || jp_adm1.Shiga, name: "Shiga Prefecture", source: srcs.ohm_jp_meiji, t_end: lib.ts(1876, 8, 21), t_start: lib.ts(1871, 8, 29) },
        { adm_level: 1, endonym: "滋賀県", geom: shiga_1876 || jp_adm1.Shiga, name: "Shiga Prefecture", source: srcs.ohm_jp_meiji, t_end: lib.ts(1881, 2, 7), t_start: lib.ts(1876, 8, 21) },
        { adm_level: 1, endonym: "滋賀県", geom: jp_adm1.Shiga, name: "Shiga Prefecture", source: srcs.ne_10m_admin1, t_end: t_end_max, t_start: lib.ts(1881, 2, 7) }
      ],
      is_island: false
    });

    let ishikawa_1876 = await repairDiff(await repairUnion([jp_adm1.Ishikawa, jp_adm1.Toyama, jp_adm1.Fukui]), shiga_1876);
    let ishikawa_1881 = await repairUnion([jp_adm1.Ishikawa, jp_adm1.Toyama]);
    entities.push(
      {
        allow_remote: false,
        entity_uid: "CASTLE::JP_PREF_ISHIKAWA",
        intervals: [
          { adm_level: 1, endonym: "石川県", geom: jp_adm1.Ishikawa, name: "Ishikawa Prefecture", source: srcs.ne_10m_admin1, t_end: lib.ts(1876, 8, 21), t_start: lib.ts(1871, 8, 29) },
          { adm_level: 1, endonym: "石川県", geom: ishikawa_1876, name: "Ishikawa Prefecture", source: `${srcs.ne_10m_admin1}; ${srcs.meiji_pref_history}`, t_end: lib.ts(1881, 2, 7), t_start: lib.ts(1876, 8, 21) },
          { adm_level: 1, endonym: "石川県", geom: ishikawa_1881, name: "Ishikawa Prefecture", source: `${srcs.ne_10m_admin1}; ${srcs.meiji_pref_history}`, t_end: lib.ts(1883, 5, 9), t_start: lib.ts(1881, 2, 7) },
          { adm_level: 1, endonym: "石川県", geom: jp_adm1.Ishikawa, name: "Ishikawa Prefecture", source: srcs.ne_10m_admin1, t_end: t_end_max, t_start: lib.ts(1883, 5, 9) }
        ],
        is_island: false
      },
      {
        allow_remote: false,
        entity_uid: "CASTLE::JP_PREF_TOYAMA",
        intervals: [
          { adm_level: 1, endonym: "新川県", geom: jp_adm1.Toyama, name: "Niikawa Prefecture", source: `${srcs.ne_10m_admin1}; ${srcs.meiji_pref_history}`, t_end: lib.ts(1876, 4, 18), t_start: lib.ts(1871, 8, 29) },
          { adm_level: 1, endonym: "富山県", geom: jp_adm1.Toyama, name: "Toyama Prefecture", source: srcs.ne_10m_admin1, t_end: t_end_max, t_start: lib.ts(1883, 5, 9) }
        ],
        is_island: false
      },
      {
        allow_remote: false,
        entity_uid: "CASTLE::JP_PREF_FUKUI",
        intervals: [
          { adm_level: 1, endonym: "敦賀県", geom: jp_adm1.Fukui, name: "Tsuruga Prefecture", source: `${srcs.ne_10m_admin1}; ${srcs.meiji_pref_history}`, t_end: lib.ts(1876, 8, 21), t_start: lib.ts(1871, 8, 29) },
          { adm_level: 1, endonym: "福井県", geom: jp_adm1.Fukui, name: "Fukui Prefecture", source: srcs.ne_10m_admin1, t_end: t_end_max, t_start: lib.ts(1881, 2, 7) }
        ],
        is_island: false
      }
    );

    let osaka_nara = await repairUnion([jp_adm1.Osaka, jp_adm1.Nara]);
    let settsu_clip = await repairInter(jp_adm1.Osaka, await lib.GeosFramework.buffer(kuni_chgis.Settsu, 0.015));
    if (settsu_clip && settsu_clip.type === "MultiPolygon") {
      let best_p = null;
      let best_a = -1.0;
      for (let i = 0; i < settsu_clip.coordinates.length; i++) {
        let p = { coordinates: settsu_clip.coordinates[i], type: "Polygon" };
        let a = await lib.GeosFramework.area(p);
        if (a > best_a) { best_a = a; best_p = p; }
      }
      settsu_clip = best_p;
    }
    let sakai_clean = await repairDiff(osaka_nara, settsu_clip);
    entities.push({
      allow_remote: false,
      entity_uid: "CASTLE::JP_PREF_OSAKA",
      intervals: [
        { adm_level: 1, endonym: "大阪府", geom: settsu_clip, name: "Osaka-fu", source: `${srcs.ne_10m_admin1}; ${srcs.meiji_pref_history}`, t_end: lib.ts(1881, 2, 7), t_start: lib.ts(1871, 8, 29) },
        { adm_level: 1, endonym: "大阪府", geom: osaka_nara, name: "Osaka-fu", source: `${srcs.ne_10m_admin1}; ${srcs.meiji_pref_history}`, t_end: lib.ts(1887, 11, 4), t_start: lib.ts(1881, 2, 7) },
        { adm_level: 1, endonym: "大阪府", geom: jp_adm1.Osaka, name: "Osaka-fu", source: srcs.ne_10m_admin1, t_end: t_end_max, t_start: lib.ts(1887, 11, 4) }
      ],
      is_island: false
    });
    if (sakai_clean) {
      entities.push({
        allow_remote: false,
        entity_uid: "CASTLE::JP_PREF_SAKAI",
        intervals: [{ adm_level: 1, endonym: "堺県", geom: sakai_clean, name: "Sakai Prefecture", source: `${srcs.ne_10m_admin1}; ${srcs.meiji_pref_history}`, t_end: lib.ts(1881, 2, 7), t_start: lib.ts(1871, 8, 29) }],
        is_island: false
      });
    }
    entities.push({
      allow_remote: false,
      entity_uid: "CASTLE::JP_PREF_NARA",
      intervals: [{ adm_level: 1, endonym: "奈良県", geom: jp_adm1.Nara, name: "Nara Prefecture", source: srcs.ne_10m_admin1, t_end: t_end_max, t_start: lib.ts(1887, 11, 4) }],
      is_island: false
    });

    let t_meiji = lib.ts(1871, 8, 29);
    let mergers_specs = [
      ["TOTTORI", "Tottori", "鳥取県", jp_adm1.Shimane, lib.ts(1876, 8, 21), lib.ts(1881, 9, 12)],
      ["TOKUSHIMA", "Tokushima", "徳島県", jp_adm1.Kochi, lib.ts(1876, 8, 21), lib.ts(1880, 3, 2)],
      ["KAGAWA", "Kagawa", "香川県", jp_adm1.Ehime, lib.ts(1876, 8, 21), lib.ts(1888, 12, 3)],
      ["SAGA", "Saga", "佐賀県", jp_adm1.Nagasaki, lib.ts(1876, 4, 18), lib.ts(1883, 5, 9)]
    ];
    for (let i = 0; i < mergers_specs.length; i++) {
      let [key_m, nm_m, endo_m, , ta, tb] = mergers_specs[i];
      entities.push({
        allow_remote: false,
        entity_uid: `CASTLE::JP_PREF_${key_m}`,
        intervals: [
          { adm_level: 1, endonym: endo_m, geom: jp_adm1[nm_m], name: `${nm_m} Prefecture`, source: srcs.ne_10m_admin1, t_end: ta, t_start: t_meiji },
          { adm_level: 1, endonym: endo_m, geom: jp_adm1[nm_m], name: `${nm_m} Prefecture`, source: srcs.ne_10m_admin1, t_end: t_end_max, t_start: tb }
        ],
        is_island: false
      });
    }

    entities.push(
      {
        allow_remote: false,
        entity_uid: "CASTLE::JP_PREF_SHIMANE",
        intervals: [
          { adm_level: 1, endonym: "島根県", geom: jp_adm1.Shimane, name: "Shimane Prefecture", source: srcs.ne_10m_admin1, t_end: lib.ts(1876, 8, 21), t_start: t_meiji },
          { adm_level: 1, endonym: "島根県", geom: await repairUnion([jp_adm1.Shimane, jp_adm1.Tottori]), name: "Shimane Prefecture", source: `${srcs.ne_10m_admin1}; ${srcs.meiji_pref_history}`, t_end: lib.ts(1881, 9, 12), t_start: lib.ts(1876, 8, 21) },
          { adm_level: 1, endonym: "島根県", geom: jp_adm1.Shimane, name: "Shimane Prefecture", source: srcs.ne_10m_admin1, t_end: t_end_max, t_start: lib.ts(1881, 9, 12) }
        ],
        is_island: false
      },
      {
        allow_remote: false,
        entity_uid: "CASTLE::JP_PREF_KOCHI",
        intervals: [
          { adm_level: 1, endonym: "高知県", geom: jp_adm1.Kochi, name: "Kochi Prefecture", source: srcs.ne_10m_admin1, t_end: lib.ts(1876, 8, 21), t_start: t_meiji },
          { adm_level: 1, endonym: "高知県", geom: await repairUnion([jp_adm1.Kochi, jp_adm1.Tokushima]), name: "Kochi Prefecture", source: `${srcs.ne_10m_admin1}; ${srcs.meiji_pref_history}`, t_end: lib.ts(1880, 3, 2), t_start: lib.ts(1876, 8, 21) },
          { adm_level: 1, endonym: "高知県", geom: jp_adm1.Kochi, name: "Kochi Prefecture", source: srcs.ne_10m_admin1, t_end: t_end_max, t_start: lib.ts(1880, 3, 2) }
        ],
        is_island: false
      },
      {
        allow_remote: false,
        entity_uid: "CASTLE::JP_PREF_EHIME",
        intervals: [
          { adm_level: 1, endonym: "愛媛県", geom: jp_adm1.Ehime, name: "Ehime Prefecture", source: srcs.ne_10m_admin1, t_end: lib.ts(1876, 8, 21), t_start: t_meiji },
          { adm_level: 1, endonym: "愛媛県", geom: await repairUnion([jp_adm1.Ehime, jp_adm1.Kagawa]), name: "Ehime Prefecture", source: `${srcs.ne_10m_admin1}; ${srcs.meiji_pref_history}`, t_end: lib.ts(1888, 12, 3), t_start: lib.ts(1876, 8, 21) },
          { adm_level: 1, endonym: "愛媛県", geom: jp_adm1.Ehime, name: "Ehime Prefecture", source: srcs.ne_10m_admin1, t_end: t_end_max, t_start: lib.ts(1888, 12, 3) }
        ],
        is_island: false
      },
      {
        allow_remote: false,
        entity_uid: "CASTLE::JP_PREF_NAGASAKI",
        intervals: [
          { adm_level: 1, endonym: "長崎県", geom: jp_adm1.Nagasaki, name: "Nagasaki Prefecture", source: srcs.ne_10m_admin1, t_end: lib.ts(1876, 4, 18), t_start: t_meiji },
          { adm_level: 1, endonym: "長崎県", geom: await repairUnion([jp_adm1.Nagasaki, jp_adm1.Saga]), name: "Nagasaki Prefecture", source: `${srcs.ne_10m_admin1}; ${srcs.meiji_pref_history}`, t_end: lib.ts(1883, 5, 9), t_start: lib.ts(1876, 4, 18) },
          { adm_level: 1, endonym: "長崎県", geom: jp_adm1.Nagasaki, name: "Nagasaki Prefecture", source: srcs.ne_10m_admin1, t_end: t_end_max, t_start: lib.ts(1883, 5, 9) }
        ],
        is_island: false
      }
    );

    let kag_no_amami = await repairDiff(jp_adm1.Kagoshima, amami_geom);
    entities.push(
      {
        allow_remote: false,
        entity_uid: "CASTLE::JP_PREF_KAGOSHIMA",
        intervals: [
          { adm_level: 1, endonym: "鹿児島県", geom: kag_no_amami || jp_adm1.Kagoshima, name: "Kagoshima Prefecture", source: srcs.ne_10m_admin1, t_end: lib.ts(1876, 8, 21), t_start: t_meiji },
          { adm_level: 1, endonym: "鹿児島県", geom: await repairUnion([kag_no_amami || jp_adm1.Kagoshima, jp_adm1.Miyazaki]), name: "Kagoshima Prefecture", source: `${srcs.ne_10m_admin1}; ${srcs.meiji_pref_history}`, t_end: lib.ts(1879, 4, 4), t_start: lib.ts(1876, 8, 21) },
          { adm_level: 1, endonym: "鹿児島県", geom: await repairUnion([jp_adm1.Kagoshima, jp_adm1.Miyazaki]), name: "Kagoshima Prefecture", source: `${srcs.ne_10m_admin1}; ${srcs.meiji_pref_history}`, t_end: lib.ts(1883, 5, 9), t_start: lib.ts(1879, 4, 4) },
          { adm_level: 1, endonym: "鹿児島県", geom: jp_adm1.Kagoshima, name: "Kagoshima Prefecture", source: srcs.ne_10m_admin1, t_end: t_end_max, t_start: lib.ts(1883, 5, 9) }
        ],
        is_island: false
      },
      {
        allow_remote: false,
        entity_uid: "CASTLE::JP_PREF_MIYAZAKI",
        intervals: [
          { adm_level: 1, endonym: "宮崎県", geom: jp_adm1.Miyazaki, name: "Miyazaki Prefecture", source: srcs.ne_10m_admin1, t_end: lib.ts(1876, 8, 21), t_start: lib.ts(1873, 1, 15) },
          { adm_level: 1, endonym: "宮崎県", geom: jp_adm1.Miyazaki, name: "Miyazaki Prefecture", source: srcs.ne_10m_admin1, t_end: t_end_max, t_start: lib.ts(1883, 5, 9) }
        ],
        is_island: false
      }
    );

    let n03_ryu_path = path.join(GLOBAL_ADM2, "mlit_JPN_N03_2021_designated_city.geojson");
    let n03_all_fts = lib.loadJson(n03_ryu_path).features || [];
    let n03_oki_fts = n03_all_fts.filter(function (ft) {
      return String((ft.properties || {}).N03_001 || "") === "沖縄県";
    });
    let n03Group = async function (arg0_jis_set) {
      let gs = [];
      for (let i = 0; i < n03_oki_fts.length; i++) {
        let ft = n03_oki_fts[i];
        let jis5 = String((ft.properties || {}).N03_007 || "").trim();
        if (arg0_jis_set.has(jis5) && ft.geometry) {
          let g = await lib.repairGeom(ft.geometry);
          if (g) gs.push(g);
        }
      }
      //Return statement
      return repairUnion(gs);
    };

    let g_hokuzan = await n03Group(new Set(["47209", "47301", "47302", "47303", "47306", "47308", "47311", "47313", "47314", "47315", "47359", "47360"]));
    let g_chuzan = await n03Group(new Set(["47201", "47205", "47208", "47211", "47213", "47324", "47325", "47326", "47327", "47328", "47329", "47348", "47350", "47353", "47354", "47355", "47356", "47361"]));
    let g_nanzan = await n03Group(new Set(["47210", "47212", "47215", "47362"]));
    let g_miyako = await n03Group(new Set(["47214", "47375"]));
    let g_yaeyama = await n03Group(new Set(["47207", "47381", "47382"]));
    let g_okinawa_1429 = await repairUnion([g_hokuzan, g_chuzan, g_nanzan].filter(Boolean));
    let g_ryukyu_1500 = await repairUnion([g_okinawa_1429, g_miyako, g_yaeyama].filter(Boolean));

    let sanzan_specs = [
      ["HOKUZAN", g_hokuzan, "Hokuzan Principality", "北山王国", lib.ts(1315, 1, 1), lib.ts(1416, 1, 1)],
      ["NANZAN", g_nanzan, "Nanzan Principality", "南山王国", lib.ts(1315, 1, 1), lib.ts(1429, 1, 1)]
    ];
    for (let i = 0; i < sanzan_specs.length; i++) {
      let [skey, sgeom, snm, sendo, st0, st1] = sanzan_specs[i];
      if (sgeom && (await lib.approxKm2(sgeom)) > 5.0) {
        entities.push({
          allow_remote: true,
          entity_uid: `CASTLE::JP_RYUKYU_${skey}`,
          intervals: [{
            adm_level: 1,
            allow_large_constituent: true,
            endonym: sendo,
            geom: sgeom,
            name: snm,
            source: srcs.ryukyu_history,
            t_end: st1,
            t_start: st0
          }],
          is_island: true
        });
      }
    }
    if (g_chuzan && (await lib.approxKm2(g_chuzan)) > 5.0) {
      let g_chuzan_1416 = await repairUnion([g_chuzan, g_hokuzan].filter(Boolean));
      entities.push({
        allow_remote: true,
        entity_uid: "CASTLE::JP_RYUKYU_CHUZAN",
        intervals: [
          { adm_level: 1, allow_large_constituent: true, endonym: "中山王国", geom: g_chuzan, name: "Chuzan Principality", source: srcs.ryukyu_history, t_end: lib.ts(1416, 1, 1), t_start: lib.ts(1315, 1, 1) },
          { adm_level: 1, allow_large_constituent: true, endonym: "中山王国", geom: g_chuzan_1416, name: "Chuzan Principality", source: srcs.ryukyu_history, t_end: lib.ts(1429, 1, 1), t_start: lib.ts(1416, 1, 1) }
        ],
        is_island: true
      });
    }
    if (g_ryukyu_1500) {
      let ryu_ivs = [];
      if (g_okinawa_1429) {
        ryu_ivs.push({ adm_level: 1, allow_large_constituent: true, endonym: "琉球王国", geom: g_okinawa_1429, name: "Ryukyu Kingdom", source: srcs.ryukyu_history, t_end: lib.ts(1500, 1, 1), t_start: lib.ts(1429, 1, 1) });
      }
      ryu_ivs.push({ adm_level: 1, allow_large_constituent: true, endonym: "琉球王国", geom: g_ryukyu_1500, name: "Ryukyu Kingdom", source: srcs.ryukyu_history, t_end: lib.ts(1872, 9, 14), t_start: lib.ts(1500, 1, 1) });
      entities.push({
        allow_remote: true,
        entity_uid: "CASTLE::JP_RYUKYU_KINGDOM",
        intervals: ryu_ivs,
        is_island: true
      });
    }
    if (amami_geom && (await lib.approxKm2(amami_geom)) > 10.0) {
      entities.push({
        allow_remote: true,
        entity_uid: "CASTLE::JP_RYUKYU_AMAMI",
        intervals: [
          { adm_level: 1, allow_large_constituent: true, endonym: "奄美群島", geom: amami_geom, name: "Amami District", source: srcs.ryukyu_history, t_end: lib.ts(1609, 5, 5), t_start: lib.ts(1440, 1, 1) },
          { adm_level: 1, allow_large_constituent: true, endonym: "奄美諸島", geom: amami_geom, name: "Amami Islands (Satsuma)", source: srcs.chgis_tokugawa_kuni, t_end: lib.ts(1871, 8, 29), t_start: lib.ts(1609, 5, 5) }
        ],
        is_island: true
      });
    }

    entities.push({
      allow_remote: true,
      entity_uid: "CASTLE::JP_PREF_OKINAWA",
      intervals: [
        { adm_level: 1, endonym: "琉球藩", geom: jp_adm1.Okinawa, name: "Ryukyu Domain", source: srcs.ohm_jp_meiji, t_end: lib.ts(1879, 4, 4), t_start: lib.ts(1872, 9, 14) },
        { adm_level: 1, endonym: "沖縄県", geom: jp_adm1.Okinawa, name: "Okinawa Prefecture", source: srcs.ne_10m_admin1, t_end: t_end_max, t_start: lib.ts(1879, 4, 4) }
      ],
      is_island: true
    });

    //Return statement
    return entities;
  };

  module.exports = {
    buildJapanEntities: buildJapanEntities
  };
}
