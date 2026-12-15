//Import modules
let fs = require("node:fs");
let path = require("node:path");
let lib = require(path.resolve(__dirname, "../region_extractor_lib.js"));
let sh = require(path.resolve(__dirname, "./helpers.js"));

//Initialise constants
let GeosFramework = lib.GeosFramework;
let sc = lib.sc;
let TABLES = sh.TABLES;

//Exported module
{
  let saray_modern = {
    /**
     * Extracts attested post-independence ADM3 units across KGZ, KAZ, UZB, TJK.
     * @alias saray_modern.extractAdm3
     */
    async extractAdm3 (arg0_meta, arg1_c_geoms, arg2_wrapped_df, arg3_records, arg4_excluded) {
      let adm3_path = path.join(sh.SARAY_RAW, "_shared", "subadmin", "raw_sources", "saray_adm3_curated.geojson");
      if (!fs.existsSync(adm3_path)) return;
      let ind = arg0_meta.independence_dates;
      let allow_cfg = arg0_meta.allowed_state_ids;
      let country_cfg = {
        KAZ: [arg1_c_geoms.Kazakhstan, sh.tsYmd(ind.KAZ[0], ind.KAZ[1], ind.KAZ[2]), new Set(allow_cfg.KAZ_modern)],
        KGZ: [arg1_c_geoms.Kyrgyzstan, sh.tsYmd(ind.KGZ[0], ind.KGZ[1], ind.KGZ[2]), new Set(allow_cfg.KGZ_modern)],
        TJK: [arg1_c_geoms.Tajikistan, sh.tsYmd(ind.TJK[0], ind.TJK[1], ind.TJK[2]), new Set(allow_cfg.TJK_modern)],
        UZB: [arg1_c_geoms.Uzbekistan, sh.tsYmd(ind.UZB[0], ind.UZB[1], ind.UZB[2]), new Set(allow_cfg.UZB_modern)]
      };
      let srcs = {};
      for (let k of ["kgz_adm3", "kaz_adm3", "uzb_adm3", "tjk_adm3"]) {
        if (arg0_meta.sources[k]) srcs[k] = sc.cleanSourceString(arg0_meta.sources[k]);
      }
      let gj = lib.loadJson(adm3_path);
      let feats = gj.features || [];
      for (let idx = 0; idx < feats.length; idx++) {
        let ft = feats[idx];
        let pr = ft.properties;
        let cc = pr.country;
        if (!country_cfg[cc]) continue;
        let cfg = country_cfg[cc];
        let g = await sh.clipToDomain(ft.geometry, cfg[0], 1e-5);
        if (!g) continue;
        let src_str = srcs[pr.source_key || ""] || "OpenStreetMap / OCHA COD-AB";
        await sh.emitRecord(arg3_records, arg4_excluded, `SARAY_${cc}_A3_${String(idx).padStart(4, "0")}`, [{
          adm_level: 3, endonym: pr.endonym, geom: g, name: pr.name, source: src_str, t_end: null, t_start: cfg[1]
        }], arg2_wrapped_df, { adm_level: 3, allow_state_ids: cfg[2] });
      }
    },

    /**
     * Extracts post-independence ADM2 districts across KAZ, UZB, TKM, KGZ, TJK, AFG.
     * @alias saray_modern.extractModernAdm2
     */
    async extractModernAdm2 (arg0_meta, arg1_c_geoms, arg2_wrapped_df, arg3_records, arg4_excluded) {
      let ind = arg0_meta.independence_dates;
      let allow_cfg = arg0_meta.allowed_state_ids;
      let kaz_allow = new Set(allow_cfg.KAZ_modern);
      let uzb_allow = new Set(allow_cfg.UZB_modern);
      let tkm_allow = new Set(allow_cfg.TKM_modern);
      let kgz_allow = new Set(allow_cfg.KGZ_modern);
      let tjk_allow = new Set(allow_cfg.TJK_modern);
      let afg_allow = new Set(allow_cfg.AFG_all);

      let ts_kaz = sh.tsYmd(ind.KAZ[0], ind.KAZ[1], ind.KAZ[2]);
      let ts_uzb = sh.tsYmd(ind.UZB[0], ind.UZB[1], ind.UZB[2]);
      let ts_tkm = sh.tsYmd(ind.TKM[0], ind.TKM[1], ind.TKM[2]);
      let ts_kgz = sh.tsYmd(ind.KGZ[0], ind.KGZ[1], ind.KGZ[2]);
      let ts_tjk = sh.tsYmd(ind.TJK[0], ind.TJK[1], ind.TJK[2]);

      // 1. KAZ ADM2
      let src_kaz = sc.cleanSourceString(arg0_meta.sources.kaz_modern);
      let kaz_map = arg0_meta.kaz_adm2_map;
      let kaz2 = lib.loadJson(path.join(sh.SARAY_RAW, "_shared", "subadmin", "raw_sources", "gadm41_KAZ_2.json")).features || [];
      let kaz_geoms = [];
      for (let i = 0; i < kaz2.length; i++) kaz_geoms.push(await sc.repairAndNormaliseGeom(kaz2[i].geometry));
      let kaz_merge = { 170: 171, 172: 173 };
      let kaz_extra = {};
      for (let [s_i, d_i] of Object.entries(kaz_merge)) {
        if (kaz_geoms[s_i]) {
          if (!kaz_extra[d_i]) kaz_extra[d_i] = [];
          kaz_extra[d_i].push(kaz_geoms[s_i]);
        }
      }
      for (let idx = 0; idx < kaz2.length; idx++) {
        if (idx in kaz_merge) continue;
        let pr = kaz2[idx].properties;
        let entry = kaz_map[`${pr.NAME_1 || ""}::${pr.NAME_2}`];
        let g = kaz_geoms[idx];
        if (kaz_extra[idx] && g) g = await sc.repairAndNormaliseGeom(await lib.uGeoms([g].concat(kaz_extra[idx])));
        g = await sh.clipToDomain(g, arg1_c_geoms.Kazakhstan, 0.0005);
        if (!g) continue;
        await sh.emitRecord(arg3_records, arg4_excluded, `SARAY_KAZ_A2_${String(idx).padStart(3, "0")}`, [{
          adm_level: 2, endonym: entry.endonym, geom: g, name: entry.en, source: src_kaz, t_end: null, t_start: ts_kaz
        }], arg2_wrapped_df, { adm_level: 2, allow_state_ids: kaz_allow });
      }

      // 2. UZB ADM2
      let src_uzb = sc.cleanSourceString(arg0_meta.sources.uzb_modern);
      let uzb_map = arg0_meta.uzb_adm2_map;
      let uzb2 = lib.loadJson(path.join(sh.SHARED_GIS, "global_municipal_boundaries", "gb_UZB_ADM2.geojson")).features || [];
      for (let idx = 0; idx < uzb2.length; idx++) {
        let entry = uzb_map[uzb2[idx].properties.shapeName];
        let g = await sh.clipToDomain(uzb2[idx].geometry, arg1_c_geoms.Uzbekistan, 0.0003);
        if (!g) continue;
        await sh.emitRecord(arg3_records, arg4_excluded, `SARAY_UZB_A2_${String(idx).padStart(3, "0")}`, [{
          adm_level: 2, endonym: entry.endonym, geom: g, name: entry.en, source: src_uzb, t_end: null, t_start: ts_uzb
        }], arg2_wrapped_df, { adm_level: 2, allow_state_ids: uzb_allow });
      }

      // 3. TKM ADM2
      let src_tkm = sc.cleanSourceString(arg0_meta.sources.tkm_modern);
      let tkm_map = arg0_meta.tkm_adm2_map;
      let tkm2 = lib.loadJson(path.join(sh.SARAY_RAW, "_shared", "subadmin", "raw_sources", "gb_TKM_ADM2.geojson")).features || [];
      let tkm_geoms = [];
      for (let i = 0; i < tkm2.length; i++) tkm_geoms.push(await sc.repairAndNormaliseGeom(tkm2[i].geometry));
      let tagtabazar_parts = [25, 43, 44, 52, 53, 54, 55].map(function (i) { return tkm_geoms[i]; }).filter(Boolean);
      let dissolve_targets = { 18: 7, 22: 21, 32: 35, 33: 41, 38: 19 };
      let extra_geoms = {};
      for (let [s_i, d_i] of Object.entries(dissolve_targets)) {
        if (tkm_geoms[s_i]) {
          if (!extra_geoms[d_i]) extra_geoms[d_i] = [];
          extra_geoms[d_i].push(tkm_geoms[s_i]);
        }
      }
      for (let idx = 0; idx < tkm2.length; idx++) {
        let raw = (tkm2[idx].properties || {}).shapeName;
        if (!raw) continue;
        let g = tkm_geoms[idx];
        if (!g) continue;
        if (extra_geoms[idx]) g = await sc.repairAndNormaliseGeom(await lib.uGeoms([g].concat(extra_geoms[idx])));
        g = await sh.clipToDomain(g, arg1_c_geoms.Turkmenistan, 0.0003);
        if (!g) continue;
        let en = "";
        let endo = "";
        if (idx === 36) { en = "Mary District"; endo = "Mary etraby"; }
        else if (idx === 37) { en = "Mary City"; endo = "Mary şäheri"; }
        else if (idx === 40) { en = "Bayramaly City"; endo = "Baýramaly şäheri"; }
        else if (idx === 41) { en = "Bayramaly District"; endo = "Baýramaly etraby"; }
        else if (idx === 30) { en = "Turkmenabat City"; endo = "Türkmenabat şäheri"; }
        else if (idx === 49) { en = "Dovletli District"; endo = "Döwletli etraby"; }
        else {
          let entry = tkm_map[raw];
          en = entry.en;
          endo = entry.endonym;
        }
        await sh.emitRecord(arg3_records, arg4_excluded, `SARAY_TKM_A2_${String(idx).padStart(3, "0")}`, [{
          adm_level: 2, endonym: endo, geom: g, name: en, source: src_tkm, t_end: null, t_start: ts_tkm
        }], arg2_wrapped_df, { adm_level: 2, allow_state_ids: tkm_allow });
      }
      if (tagtabazar_parts.length > 0) {
        let tg = await sh.clipToDomain(await lib.uGeoms(tagtabazar_parts), arg1_c_geoms.Turkmenistan, 0.001);
        if (tg) {
          await sh.emitRecord(arg3_records, arg4_excluded, "SARAY_TKM_A2_tagtabazar", [{
            adm_level: 2, endonym: "Tagtabazar etraby", geom: tg, name: "Tagtabazar District", source: src_tkm, t_end: null, t_start: ts_tkm
          }], arg2_wrapped_df, { adm_level: 2, allow_state_ids: tkm_allow });
        }
      }

      // 4. KGZ ADM2
      let src_kgz = sc.cleanSourceString(arg0_meta.sources.kgz_modern);
      let kgz_map = arg0_meta.kgz_adm2_map;
      let kgz2 = lib.loadJson(path.join(sh.SARAY_RAW, "_shared", "subadmin", "raw_sources", "gb_KGZ_ADM2.geojson")).features || [];
      for (let idx = 0; idx < kgz2.length; idx++) {
        let entry = kgz_map[kgz2[idx].properties.shapeName];
        let g = await sh.clipToDomain(kgz2[idx].geometry, arg1_c_geoms.Kyrgyzstan, 0.0003);
        if (!g) continue;
        await sh.emitRecord(arg3_records, arg4_excluded, `SARAY_KGZ_A2_${String(idx).padStart(3, "0")}`, [{
          adm_level: 2, endonym: entry.endonym, geom: g, name: entry.en, source: src_kgz, t_end: null, t_start: ts_kgz
        }], arg2_wrapped_df, { adm_level: 2, allow_state_ids: kgz_allow });
      }

      // 5. TJK ADM2
      let src_tjk = sc.cleanSourceString(arg0_meta.sources.tjk_modern);
      let tjk_map = arg0_meta.tjk_adm2_map;
      let tjk2 = lib.loadJson(path.join(sh.SARAY_RAW, "_shared", "subadmin", "raw_sources", "gb_TJK_ADM2.geojson")).features || [];
      for (let idx = 0; idx < tjk2.length; idx++) {
        let entry = tjk_map[tjk2[idx].properties.shapeName];
        let g = await sh.clipToDomain(tjk2[idx].geometry, arg1_c_geoms.Tajikistan, 0.0003);
        if (!g) continue;
        await sh.emitRecord(arg3_records, arg4_excluded, `SARAY_TJK_A2_${String(idx).padStart(3, "0")}`, [{
          adm_level: 2, endonym: entry.endonym, geom: g, name: entry.en, source: src_tjk, t_end: null, t_start: ts_tjk
        }], arg2_wrapped_df, { adm_level: 2, allow_state_ids: tjk_allow });
      }

      // 6. AFG ADM2
      let src_afg = sc.cleanSourceString(arg0_meta.sources.afg_modern);
      let afg_ovr = arg0_meta.afg_adm2_overrides;
      let normStrict = function (s) { return String(s || "").toLowerCase().replace(/[^a-z0-9]/g, ""); };
      let normSpell = function (s) {
        return normStrict(s).replace(/ee/g, "i").replace(/oo/g, "u").replace(/kh/g, "k")
          .replace(/gh/g, "g").replace(/zh/g, "z").replace(/ai/g, "ay").replace(/i/g, "e").replace(/o/g, "u").replace(/a/g, "");
      };
      let hdx_exact = {};
      let hdx_spell = {};
      let csv_rows = sh.parseCsvDicts(fs.readFileSync(sh.HDX_AFG_ADM2_CSV, "utf8"));
      for (let i = 0; i < csv_rows.length; i++) {
        let row = csv_rows[i];
        let p1n = normStrict(row.adm1_name);
        let d2n = normStrict(row.adm2_name);
        let d2s = normSpell(row.adm2_name);
        let endo_val = String(row.adm2_name1 || "").trim();
        if (endo_val.includes("/")) endo_val = endo_val.split("/", 1)[0].trim();
        if (p1n && d2n && endo_val) {
          hdx_exact[`${p1n}|${d2n}`] = endo_val;
          hdx_spell[`${p1n}|${d2s}`] = endo_val;
        }
      }
      let p_alias = TABLES.p_alias || {};
      let afg1_feats = lib.loadJson(path.join(sh.SARAY_RAW, "_shared", "subadmin", "raw_sources", "AFG_ADM1.geojson")).features || [];
      let a1_geoms = [];
      let a1_names = [];
      let a1_boxes = [];
      for (let i = 0; i < afg1_feats.length; i++) {
        let g1 = await sc.repairAndNormaliseGeom(afg1_feats[i].geometry);
        if (g1) {
          a1_geoms.push(g1);
          a1_names.push(afg1_feats[i].properties.shapeName);
          a1_boxes.push(GeosFramework.bounds(g1));
        }
      }
      let a1_tree = GeosFramework.buildSpatialIndex(a1_boxes);
      let afg2_feats = lib.loadJson(path.join(sh.HB_RAW, "_shared", "gis", "historical_subadmin", "geoboundaries", "AFG_ADM2.geojson")).features || [];
      let afg2_cleaned = afg2_feats.map(function (ft) { return sh.cleanAfgEn(ft.properties.shapeName); });
      let afg2_counts = {};
      for (let i = 0; i < afg2_cleaned.length; i++) afg2_counts[afg2_cleaned[i]] = (afg2_counts[afg2_cleaned[i]] || 0) + 1;
      let afg_start = sh.tsYmd(2004, 4, 1);

      for (let idx = 0; idx < afg2_feats.length; idx++) {
        let ft = afg2_feats[idx];
        let raw_orig = String(ft.properties.shapeName || "").trim().replace(/\s+/g, " ");
        let raw_cln = afg2_cleaned[idx];
        let g = await sh.clipToDomain(ft.geometry, arg1_c_geoms.Afghanistan, 0.0003);
        if (!g) continue;
        let gb = GeosFramework.bounds(g);
        let cand_ids = a1_tree.search(gb[0], gb[1], gb[2], gb[3]);
        let p1 = "";
        let best_ia = -1.0;
        for (let ci = 0; ci < cand_ids.length; ci++) {
          let c_idx = cand_ids[ci];
          let inter = await lib.clipGeom(g, a1_geoms[c_idx]);
          let ia = inter ? sh.geomAreaSync(inter) : 0.0;
          if (ia > best_ia) {
            best_ia = ia;
            p1 = a1_names[c_idx];
          }
        }
        let ovr = afg_ovr[`${p1}::${raw_orig}`] || afg_ovr[`${p1}::${raw_cln}`];
        let en = "";
        let endo = "";
        if (ovr) {
          en = ovr.en;
          endo = ovr.endonym;
        } else {
          en = raw_cln.includes("District") ? raw_cln : `${raw_cln} District`;
          let p_ns = normStrict(p1);
          let pn = p_alias[p_ns] || p_ns;
          endo = hdx_exact[`${pn}|${normStrict(raw_orig)}`] || hdx_spell[`${pn}|${normSpell(raw_orig)}`];
          if (!endo) throw new Error(`Unmatched AFG ADM2 endonym: idx=${idx} p1=${p1} raw=${raw_orig}`);
        }
        if ((afg2_counts[raw_cln] || 1) > 1 && !en.includes("(") && p1) {
          let p1_en = ((arg0_meta.modern_adm1[`AFG::${p1}`] || {}).en || p1).replace(/ Province/g, "");
          en = `${en} (${p1_en})`;
        }
        await sh.emitRecord(arg3_records, arg4_excluded, `SARAY_AFG_A2_${String(idx).padStart(3, "0")}`, [{
          adm_level: 2, endonym: endo, geom: g, name: en, source: src_afg, t_end: null, t_start: afg_start
        }], arg2_wrapped_df, { adm_level: 2, allow_state_ids: afg_allow });
      }
    },

    /**
     * Extracts Soviet SSRs/ASSRs (ADM1), Soviet Oblasts (ADM1), and Kazakhstan modern ADM1.
     * @alias saray_modern.extractSovietAndKazAdm1
     */
    async extractSovietAndKazAdm1 (arg0_meta, arg1_saray_union, arg2_c_geoms, arg3_wrapped_df, arg4_records, arg5_excluded) {
      let src_ohm = sc.cleanSourceString(arg0_meta.sources.soviet_ohm);
      let src_kaz = sc.cleanSourceString(arg0_meta.sources.kaz_modern);
      let ind = arg0_meta.independence_dates;
      let allow_cfg = arg0_meta.allowed_state_ids;
      let sov_allow = new Set(allow_cfg.SOV_all);
      let kaz_allow = new Set(allow_cfg.KAZ_modern);
      let ts_ind_kaz = sh.tsYmd(ind.KAZ[0], ind.KAZ[1], ind.KAZ[2]);
      let ts_ind_uzb = sh.tsYmd(ind.UZB[0], ind.UZB[1], ind.UZB[2]);
      let ts_ind_tkm = sh.tsYmd(ind.TKM[0], ind.TKM[1], ind.TKM[2]);

      let ohm = lib.loadJson(path.join(sh.SARAY_RAW, "_shared", "subadmin", "ohm_cache", "ohm_saray_polygons.geojson"));
      let feats = ohm.features || [];
      let unionOhm = async function (indices) {
        let parts = [];
        for (let i = 0; i < indices.length; i++) {
          let idx = indices[i];
          if (idx >= 0 && idx < feats.length) {
            let p = await sc.repairAndNormaliseGeom(feats[idx].geometry);
            if (p) parts.push(p);
          }
        }
        return parts.length > 0 ? (await sh.clipToDomain(await lib.uGeoms(parts), arg1_saray_union, 0.05)) : null;
      };

      let ssr_defs = [
        ["SARAY_ALASH", "Alash Autonomy", "Алаш автономиясы", [54], sh.tsYmd(1917, 12, 13), sh.tsYmd(1920, 8, 26), false, null],
        ["SARAY_KIRG_ASSR_20", "Kirghiz Autonomous Soviet Socialist Republic (1920-1925)", "Киргизская АССР", [55, 152], sh.tsYmd(1920, 8, 26), sh.tsYmd(1925, 6, 19), true, sov_allow],
        ["SARAY_KAZ_ASSR", "Kazakh Autonomous Soviet Socialist Republic", "Казахская АССР", [56], sh.tsYmd(1925, 6, 19), sh.tsYmd(1936, 12, 5), true, sov_allow],
        ["SARAY_KAZ_SSR", "Kazakh Soviet Socialist Republic", "Казахская ССР", [6], sh.tsYmd(1936, 12, 5), sh.tsYmd(1939, 10, 14), true, sov_allow],
        ["SARAY_UZB_SSR_24", "Uzbek Soviet Socialist Republic", "Узбекская ССР", [7, 9], sh.tsYmd(1924, 10, 27), sh.tsYmd(1929, 12, 5), true, sov_allow],
        ["SARAY_UZB_SSR", "Uzbek Soviet Socialist Republic", "Узбекская ССР", [7], sh.tsYmd(1929, 12, 5), sh.tsYmd(1938, 1, 15), true, sov_allow],
        ["SARAY_TKM_SSR_24", "Turkmen Soviet Socialist Republic", "Туркменская ССР", [11], sh.tsYmd(1924, 10, 27), sh.tsYmd(1936, 12, 5), true, sov_allow],
        ["SARAY_TKM_SSR", "Turkmen Soviet Socialist Republic", "Туркменская ССР", [12], sh.tsYmd(1936, 12, 5), sh.tsYmd(1939, 11, 21), true, sov_allow],
        ["SARAY_TKM_SSR_rrp1", "Turkmen Soviet Socialist Republic (Direct Rule)", "Туркменская ССР (РРП)", [12], sh.tsYmd(1959, 5, 25), sh.tsYmd(1973, 12, 27), true, sov_allow],
        ["SARAY_TKM_SSR_rrp2", "Turkmen Soviet Socialist Republic (Direct Rule)", "Туркменская ССР (РРП)", [12], sh.tsYmd(1988, 8, 25), ts_ind_tkm, true, sov_allow],
        ["SARAY_TJK_SSR_29", "Tajik Soviet Socialist Republic", "Таджикская ССР", [9], sh.tsYmd(1929, 12, 5), sh.tsYmd(1936, 12, 5), true, sov_allow],
        ["SARAY_TJK_SSR", "Tajik Soviet Socialist Republic", "Таджикская ССР", [10], sh.tsYmd(1936, 12, 5), sh.tsYmd(1939, 10, 27), true, sov_allow],
        ["SARAY_KGZ_SSR_24", "Kirghiz Autonomous Oblast", "Кара-Киргизская АО", [8], sh.tsYmd(1924, 10, 14), sh.tsYmd(1926, 2, 1), true, sov_allow],
        ["SARAY_KGZ_SSR_26", "Kirghiz Autonomous Soviet Socialist Republic", "Киргизская АССР", [8], sh.tsYmd(1926, 2, 1), sh.tsYmd(1936, 12, 5), true, sov_allow],
        ["SARAY_KGZ_SSR", "Kirghiz Soviet Socialist Republic", "Киргизская ССР", [8], sh.tsYmd(1936, 12, 5), sh.tsYmd(1939, 11, 21), true, sov_allow],
        ["SARAY_KGZ_SSR_rrp1", "Kirghiz Soviet Socialist Republic (Direct Rule)", "Киргизская ССР (РРП)", [8], sh.tsYmd(1959, 1, 27), sh.tsYmd(1970, 12, 11), true, sov_allow],
        ["SARAY_KGZ_SSR_rrp2", "Kirghiz Soviet Socialist Republic (Direct Rule)", "Киргизская ССР (РРП)", [8], sh.tsYmd(1988, 10, 5), sh.tsYmd(1990, 12, 14), true, sov_allow]
      ];
      let ssr_grouped = {};
      for (let i = 0; i < ssr_defs.length; i++) {
        let d = ssr_defs[i];
        let ug = await unionOhm(d[3]);
        if (!ug) continue;
        let key = d[0].replace(/_(?:24|26|29|rrp1|rrp2)$/, "");
        if (!ssr_grouped[key]) ssr_grouped[key] = [ [], d[7] ];
        ssr_grouped[key][0].push({
          adm_level: 1, allow_large_constituent: d[6], endonym: d[2], geom: ug, name: d[1], source: src_ohm, t_end: d[5], t_start: d[4]
        });
      }
      for (let [uid, pair] of Object.entries(ssr_grouped)) {
        await sh.emitRecord(arg4_records, arg5_excluded, uid, pair[0], arg3_wrapped_df, { adm_level: 1, allow_state_ids: pair[1] });
      }

      // 1b. Turkestan ASSR Oblasts & Pamir District (1918-1924) from pure-vector Central Asia 1923 plate
      // Extended north/east beyond the 1923 plate frame across the full OHM Turkestan ASSR extent via Harvard Imperiia 1897 oblast borders
      let ca23_path = path.join(sh.SARAY_RAW, "_shared", "subadmin", "parsed", "centralasia_1923", "centralasia_1923_saray.geojson");
      let ca23_turk_names = {
        "Turkmen (Transcaspian) Oblast": "TURKMEN_OBL",
        "Amu Darya Oblast": "AMU_DARYA_OBL",
        "Syr Darya Oblast": "SYR_DARYA_OBL",
        "Samarkand Oblast": "SAMARKAND_OBL",
        "Fergana Oblast": "FERGANA_OBL",
        "Dzhetysu (Semirechye) Oblast": "DZHETYSU_OBL",
        "Pamir (Gorno-Badakhshan) District": "PAMIR_DIST"
      };
      if (fs.existsSync(ca23_path)) {
        let ca23_feats = lib.loadJson(ca23_path).features || [];
        let src_ca23 = sc.cleanSourceString(arg0_meta.sources.turkestan_1923 || src_ohm);
        let kirg20_u = await unionOhm([55, 152]);
        let excl_ca23_u = await lib.uGeoms([kirg20_u, arg2_c_geoms.Afghanistan].filter(Boolean));
        let ts_t0 = sh.tsYmd(1918, 4, 30);
        let ts_t1 = sh.tsYmd(1924, 10, 27);
        let turk_map = {};
        let turk_order = [];
        for (let i = 0; i < ca23_feats.length; i++) {
          let ft = ca23_feats[i];
          let pr = ft.properties || {};
          let nm_t = String(pr.name || "").trim();
          let slug_t = ca23_turk_names[nm_t];
          if (!slug_t) continue;
          let gt = await sh.clipToDomain(ft.geometry, arg1_saray_union, 0.01);
          if (gt && excl_ca23_u) gt = await lib.diffGeom(gt, excl_ca23_u);
          if (gt) gt = await sc.repairAndNormaliseGeom(gt);
          if (!gt || (await lib.approxKm2(gt)) < 50.0) continue;
          turk_map[slug_t] = { endonym: String(pr.endonym || nm_t).trim(), geom: gt, name: nm_t };
          turk_order.push(slug_t);
        }

        // Fill northern/eastern Lake Balkhash & Syr Darya remainder outside the 1923 PDF neatline using OHM Turkestan ASSR + Imperiia 1897
        let turk_ohm_u = await unionOhm([53]);
        let imp_1897_path = path.join(sh.POLARIS_RAW, "_shared", "gis", "historical_layers", "empire_boundaries_1897_census.geojson");
        if (turk_ohm_u && turk_order.length > 0 && fs.existsSync(imp_1897_path)) {
          let ca23_u = await lib.uGeoms(turk_order.map(function (k) { return turk_map[k].geom; }));
          let turk_base = excl_ca23_u ? (await lib.diffGeom(turk_ohm_u, excl_ca23_u)) : turk_ohm_u;
          let turk_rem = (turk_base && ca23_u) ? (await sc.repairAndNormaliseGeom(await lib.diffGeom(turk_base, ca23_u))) : null;
          if (turk_rem && (await lib.approxKm2(turk_rem)) >= 50.0) {
            let imp_gj = lib.loadJson(imp_1897_path);
            let imp_lookup = {};
            for (let i = 0; i < (imp_gj.features || []).length; i++) {
              let eng_i = ((imp_gj.features[i].properties || {}).NAMEENG || "").trim();
              if (eng_i === "Semirechenskaya oblast" || eng_i === "Syr-Daryinskaya oblast") {
                let g_i = await sc.repairAndNormaliseGeom(imp_gj.features[i].geometry);
                if (g_i) imp_lookup[eng_i] = g_i;
              }
            }
            let rem_cur = turk_rem;
            if (turk_map.DZHETYSU_OBL && imp_lookup["Semirechenskaya oblast"]) {
              let dz_ext = await lib.clipGeom(rem_cur, imp_lookup["Semirechenskaya oblast"]);
              if (dz_ext && (await lib.approxKm2(dz_ext)) >= 25.0) {
                let dz_merged = await sc.repairAndNormaliseGeom(await lib.uGeoms([turk_map.DZHETYSU_OBL.geom, dz_ext]));
                if (dz_merged) {
                  turk_map.DZHETYSU_OBL.geom = dz_merged;
                  rem_cur = await sc.repairAndNormaliseGeom(await lib.diffGeom(rem_cur, dz_ext));
                }
              }
            }
            if (rem_cur && turk_map.SYR_DARYA_OBL && imp_lookup["Syr-Daryinskaya oblast"]) {
              let sd_ext = await lib.clipGeom(rem_cur, imp_lookup["Syr-Daryinskaya oblast"]);
              if (sd_ext && (await lib.approxKm2(sd_ext)) >= 25.0) {
                let sd_merged = await sc.repairAndNormaliseGeom(await lib.uGeoms([turk_map.SYR_DARYA_OBL.geom, sd_ext]));
                if (sd_merged) turk_map.SYR_DARYA_OBL.geom = sd_merged;
              }
            }
          }
        }

        for (let i = 0; i < turk_order.length; i++) {
          let slug_t = turk_order[i];
          let item_t = turk_map[slug_t];
          await sh.emitRecord(arg4_records, arg5_excluded, `SARAY_TURK23_${slug_t}`, [{
            adm_level: 1,
            endonym: item_t.endonym,
            geom: item_t.geom,
            name: item_t.name,
            source: src_ca23,
            t_end: ts_t1,
            t_start: ts_t0
          }], arg3_wrapped_df, { adm_level: 1, allow_state_ids: sov_allow });
        }
      }

      let kk_ao = await unionOhm([52]);
      let kk_assr_32 = await unionOhm([106]);
      let uzb1_gj = lib.loadJson(path.join(sh.SARAY_RAW, "_shared", "subadmin", "raw_sources", "gb_UZB_ADM1.geojson"));
      let kk_gb_36 = null;
      for (let i = 0; i < (uzb1_gj.features || []).length; i++) {
        let ft = uzb1_gj.features[i];
        if (ft.properties.shapeName === "Republic of Karakalpakstan") {
          kk_gb_36 = await sh.clipToDomain(ft.geometry, arg2_c_geoms.Uzbekistan, 0.01);
          break;
        }
      }
      let kk_assr_36 = kk_gb_36 || (await unionOhm([105]));
      let kk_ivs = [];
      if (kk_ao) kk_ivs.push({ adm_level: 1, endonym: "Кара-Калпакская автономная область", geom: kk_ao, name: "Kara-Kalpak Autonomous Oblast", source: src_ohm, t_end: sh.tsYmd(1932, 3, 20), t_start: sh.tsYmd(1925, 2, 19) });
      if (kk_assr_32) kk_ivs.push({ adm_level: 1, endonym: "Каракалпакская АССР", geom: kk_assr_32, name: "Karakalpak Autonomous Soviet Socialist Republic", source: src_ohm, t_end: sh.tsYmd(1936, 12, 5), t_start: sh.tsYmd(1932, 3, 20) });
      if (kk_assr_36) kk_ivs.push({ adm_level: 1, endonym: "Каракалпакская АССР", geom: kk_assr_36, name: "Karakalpak Autonomous Soviet Socialist Republic", source: src_ohm, t_end: ts_ind_uzb, t_start: sh.tsYmd(1936, 12, 5) });
      await sh.emitRecord(arg4_records, arg5_excluded, "SARAY_SOV_KARAKALPAK", kk_ivs, arg3_wrapped_df, { adm_level: 1, allow_state_ids: sov_allow });

      let kaz_dom = arg2_c_geoms.Kazakhstan;
      let kaz2_feats = lib.loadJson(path.join(sh.SARAY_RAW, "_shared", "subadmin", "raw_sources", "gadm41_KAZ_2.json")).features || [];
      let kaz2Union = async function (pred) {
        let pts = [];
        for (let i = 0; i < kaz2_feats.length; i++) {
          let pr = kaz2_feats[i].properties;
          if (pred(pr.NAME_1 || "", pr.NAME_2 || "")) {
            let p = await sc.repairAndNormaliseGeom(kaz2_feats[i].geometry);
            if (p) pts.push(p);
          }
        }
        return pts.length > 0 ? (await sh.clipToDomain(await lib.uGeoms(pts), kaz_dom, 0.01)) : null;
      };

      let kaz_names = arg0_meta.kaz_oblast_names;
      let kaz_indices = [15];
      for (let i = 118; i < 180; i++) kaz_indices.push(i);
      let kaz_soviet_groups = {};
      let kaz_modern_groups = {};
      let pushGroup = function (map, k, obj) {
        if (!map[k]) map[k] = [];
        map[k].push(obj);
      };
      let ts_tselin = sh.tsYmd(1961, 4, 24);
      let ts_uralsk_ren = sh.tsYmd(1962, 5, 3);

      for (let ii = 0; ii < kaz_indices.length; ii++) {
        let idx = kaz_indices[ii];
        if (idx >= feats.length) continue;
        let ft = feats[idx];
        let pr = ft.properties;
        let raw_nm = String(pr.name || "").trim();
        if (!kaz_names[raw_nm]) continue;
        let nm_row = kaz_names[raw_nm];
        let en_base = nm_row[0];
        let ru_endo = nm_row[1];
        let kk_endo = nm_row[2];
        let en_sov = (nm_row.length >= 4) ? nm_row[3] : en_base.replace(/ Region/g, " Oblast");
        let cg = await sh.clipToDomain(ft.geometry, kaz_dom, 0.01);
        if (!cg) continue;

        if (idx === 127) {
          let zhez_extra = await kaz2Union(function (n1, n2) { return n1 === "Qaraghandy" && (n2 === "Aktogayskiy" || n2 === "Shetskiy"); });
          let zhez_g = (await sc.repairAndNormaliseGeom(await lib.uGeoms([cg, zhez_extra].filter(Boolean)))) || cg;
          pushGroup(kaz_soviet_groups, "zhezkazgan", { adm_level: 1, endonym: "Джезказганская область", geom: zhez_g, name: "Dzhezkazgan Oblast", source: src_ohm, t_end: ts_ind_kaz, t_start: sh.tsYmd(1973, 3, 20) });
          pushGroup(kaz_modern_groups, "zhezkazgan", { adm_level: 1, endonym: "Жезқазған облысы", geom: zhez_g, name: "Zhezkazgan Region", source: src_kaz, t_end: sh.tsYmd(1997, 5, 3), t_start: ts_ind_kaz });
          pushGroup(kaz_modern_groups, "ulytau", { adm_level: 1, endonym: "Ұлытау облысы", geom: cg, name: "Ulytau Region", source: src_kaz, t_end: null, t_start: sh.tsYmd(2022, 6, 8) });
          continue;
        }
        if (idx === 126) {
          pushGroup(kaz_soviet_groups, "alma_ata_city", { adm_level: 1, endonym: "Город Алма-Ата", geom: cg, name: "Alma-Ata City", source: src_ohm, t_end: ts_ind_kaz, t_start: sh.tsYmd(1939, 10, 14) });
        }
        if (idx === 136) {
          pushGroup(kaz_soviet_groups, "taldy_kurgan", { adm_level: 1, endonym: "Талды-Курганская область", geom: cg, name: "Taldy-Kurgan Oblast", source: src_ohm, t_end: sh.tsYmd(1959, 6, 6), t_start: sh.tsYmd(1944, 3, 16) });
          pushGroup(kaz_soviet_groups, "taldy_kurgan", { adm_level: 1, endonym: "Талды-Курганская область", geom: cg, name: "Taldy-Kurgan Oblast", source: src_ohm, t_end: ts_ind_kaz, t_start: sh.tsYmd(1967, 12, 23) });
          pushGroup(kaz_modern_groups, "taldykorgan", { adm_level: 1, endonym: "Талдықорған облысы", geom: cg, name: "Taldykorgan Region", source: src_kaz, t_end: sh.tsYmd(1997, 5, 3), t_start: ts_ind_kaz });
        }
        let t0 = sh.parseDateBounds(pr.start_date);
        let t1 = sh.parseDateBounds(pr.end_date);
        if (t1 <= t0) continue;
        if (idx === 129) t0 = Math.max(t0, sh.tsYmd(1997, 12, 10));
        if (idx === 124) t0 = Math.max(t0, sh.tsYmd(1932, 3, 10));
        if (pr.start_date === "1991-12-26") t0 = ts_ind_kaz;
        if (pr.end_date === "1991-12-26") t1 = ts_ind_kaz;
        let grp_key = en_base.toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "");

        if (t0 < ts_ind_kaz) {
          let sov_t1 = Math.min(t1, ts_ind_kaz);
          if (idx === 130 || idx === 161 || idx === 162 || raw_nm === "Ақмола облысы") {
            if (t0 < ts_tselin && ts_tselin < sov_t1) {
              pushGroup(kaz_soviet_groups, grp_key, { adm_level: 1, endonym: "Акмолинская область", geom: cg, name: "Akmolinsk Oblast", source: src_ohm, t_end: ts_tselin, t_start: t0 });
              pushGroup(kaz_soviet_groups, grp_key, { adm_level: 1, endonym: "Целиноградская область", geom: cg, name: "Tselinograd Oblast", source: src_ohm, t_end: sov_t1, t_start: ts_tselin });
            } else if (sov_t1 <= ts_tselin) {
              pushGroup(kaz_soviet_groups, grp_key, { adm_level: 1, endonym: "Акмолинская область", geom: cg, name: "Akmolinsk Oblast", source: src_ohm, t_end: sov_t1, t_start: t0 });
            } else {
              pushGroup(kaz_soviet_groups, grp_key, { adm_level: 1, endonym: "Целиноградская область", geom: cg, name: "Tselinograd Oblast", source: src_ohm, t_end: sov_t1, t_start: t0 });
            }
          } else if (idx === 169) {
            pushGroup(kaz_soviet_groups, grp_key, { adm_level: 1, endonym: "Западно-Казахстанская область", geom: cg, name: "West Kazakhstan Oblast", source: src_ohm, t_end: Math.min(sov_t1, ts_uralsk_ren), t_start: t0 });
          } else if (idx === 170) {
            pushGroup(kaz_soviet_groups, grp_key, { adm_level: 1, endonym: "Уральская область", geom: cg, name: "Uralsk Oblast", source: src_ohm, t_end: sov_t1, t_start: Math.max(t0, ts_uralsk_ren) });
          } else if (idx === 139 || idx === 158 || idx === 159) {
            pushGroup(kaz_soviet_groups, grp_key, { adm_level: 1, endonym: "Южно-Казахстанская область", geom: cg, name: "South Kazakhstan Oblast", source: src_ohm, t_end: Math.min(sov_t1, ts_uralsk_ren), t_start: t0 });
          } else if (idx === 157) {
            pushGroup(kaz_soviet_groups, grp_key, { adm_level: 1, endonym: "Чимкентская область", geom: cg, name: "Chimkent Oblast", source: src_ohm, t_end: sov_t1, t_start: Math.max(t0, ts_uralsk_ren) });
          } else {
            pushGroup(kaz_soviet_groups, grp_key, { adm_level: 1, endonym: ru_endo, geom: cg, name: en_sov, source: src_ohm, t_end: sov_t1, t_start: t0 });
          }
        }
        if (t1 > ts_ind_kaz) {
          pushGroup(kaz_modern_groups, grp_key, { adm_level: 1, endonym: kk_endo, geom: cg, name: en_base, source: src_kaz, t_end: (!pr.end_date) ? null : t1, t_start: Math.max(t0, ts_ind_kaz) });
        }
      }

      let kok_nk = new Set(["Ayyrtauskiy", "Akzharskiy", "Ualikhanovskiy", "Taiynshinskiy", "Tselinniy"]);
      let kok_ak = new Set(["Enbekshil`derskiy", "Sandyktauskiy", "Shuchinskiy", "Zerendinskiy"]);
      let kok_g = await kaz2Union(function (n1, n2) { return (n1 === "NorthKazakhstan" && kok_nk.has(n2)) || (n1 === "Aqmola" && kok_ak.has(n2)); });
      if (kok_g) {
        pushGroup(kaz_soviet_groups, "kokchetav", { adm_level: 1, endonym: "Кокчетавская область", geom: kok_g, name: "Kokchetav Oblast", source: src_ohm, t_end: ts_ind_kaz, t_start: sh.tsYmd(1944, 3, 16) });
        pushGroup(kaz_modern_groups, "kokshetau", { adm_level: 1, endonym: "Көкшетау облысы", geom: kok_g, name: "Kokshetau Region", source: src_kaz, t_end: sh.tsYmd(1997, 5, 3), t_start: ts_ind_kaz });
      }
      let tur_q = new Set(["Amangel`dinskiy", "Arkalyk", "Dzhangil`dinskiy"]);
      let tur_a = new Set(["Esil`skiy", "Zhaksynskiy", "Zharkainskiy"]);
      let tur_g = await kaz2Union(function (n1, n2) { return (n1 === "Qostanay" && tur_q.has(n2)) || (n1 === "Aqmola" && tur_a.has(n2)); });
      if (tur_g) {
        pushGroup(kaz_soviet_groups, "turgay", { adm_level: 1, endonym: "Тургайская область", geom: tur_g, name: "Turgay Oblast", source: src_ohm, t_end: sh.tsYmd(1988, 6, 2), t_start: sh.tsYmd(1970, 11, 23) });
        pushGroup(kaz_soviet_groups, "turgay", { adm_level: 1, endonym: "Тургайская область", geom: tur_g, name: "Turgay Oblast", source: src_ohm, t_end: ts_ind_kaz, t_start: sh.tsYmd(1990, 8, 17) });
        pushGroup(kaz_modern_groups, "turgay", { adm_level: 1, endonym: "Торғай облысы", geom: tur_g, name: "Turgay Region", source: src_kaz, t_end: sh.tsYmd(1997, 5, 3), t_start: ts_ind_kaz });
      }

      for (let [gk, ivs] of Object.entries(kaz_soviet_groups)) {
        ivs.sort(function (a, b) { return a.t_start - b.t_start; });
        await sh.emitRecord(arg4_records, arg5_excluded, `SARAY_SOV_KAZ_${gk}`, ivs, arg3_wrapped_df, { adm_level: 1, allow_state_ids: sov_allow });
      }
      for (let [gk, ivs] of Object.entries(kaz_modern_groups)) {
        ivs.sort(function (a, b) { return a.t_start - b.t_start; });
        await sh.emitRecord(arg4_records, arg5_excluded, `SARAY_KAZ_A1_${gk}`, ivs, arg3_wrapped_df, { adm_level: 1, allow_state_ids: kaz_allow });
      }
    },

    /**
     * Extracts gap-free Soviet (1938..1991) and Modern (1991..2026) ADM1 regions for UZB, TKM, KGZ, TJK, AFG.
     * @alias saray_modern.extractUzbTkmKgzTjkAfgAdm1
     */
    async extractUzbTkmKgzTjkAfgAdm1 (arg0_meta, arg1_c_geoms, arg2_wrapped_df, arg3_records, arg4_excluded) {
      let mod_meta = arg0_meta.modern_adm1;
      let ind = arg0_meta.independence_dates;
      let allow_cfg = arg0_meta.allowed_state_ids;
      let src_ohm = sc.cleanSourceString(arg0_meta.sources.soviet_ohm);
      let sov_allow = new Set(allow_cfg.SOV_all);
      let uzb_allow = new Set(allow_cfg.UZB_modern);
      let tkm_allow = new Set(allow_cfg.TKM_modern);
      let kgz_allow = new Set(allow_cfg.KGZ_modern);
      let tjk_allow = new Set(allow_cfg.TJK_modern);
      let afg_allow = new Set(allow_cfg.AFG_all);

      let ts_uzb = sh.tsYmd(ind.UZB[0], ind.UZB[1], ind.UZB[2]);
      let ts_tkm = sh.tsYmd(ind.TKM[0], ind.TKM[1], ind.TKM[2]);
      let ts_kgz = sh.tsYmd(ind.KGZ[0], ind.KGZ[1], ind.KGZ[2]);
      let ts_tjk = sh.tsYmd(ind.TJK[0], ind.TJK[1], ind.TJK[2]);

      // 1. Uzbekistan
      let src_uzb = sc.cleanSourceString(arg0_meta.sources.uzb_modern);
      let uzb_gj = lib.loadJson(path.join(sh.SARAY_RAW, "_shared", "subadmin", "raw_sources", "gb_UZB_ADM1.geojson"));
      let uzb_raw = {};
      for (let i = 0; i < (uzb_gj.features || []).length; i++) {
        let ft = uzb_gj.features[i];
        let raw_nm = ft.properties.shapeName;
        let g = await sh.clipToDomain(ft.geometry, arg1_c_geoms.Uzbekistan, 0.002);
        if (!g) continue;
        uzb_raw[raw_nm] = g;
        let info = mod_meta[`UZB::${raw_nm}`];
        let slug = info.en.toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "");
        await sh.emitRecord(arg3_records, arg4_excluded, `SARAY_UZB_A1_${slug}`, [{
          adm_level: 1, endonym: info.endonym, geom: g, name: info.en, source: src_uzb, t_end: null, t_start: ts_uzb
        }], arg2_wrapped_df, { adm_level: 1, allow_state_ids: uzb_allow });
      }
      let uzbU = async function () {
        let pts = [];
        for (let i = 0; i < arguments.length; i++) {
          if (uzb_raw[arguments[i]]) pts.push(uzb_raw[arguments[i]]);
        }
        return pts.length > 0 ? (await sc.repairAndNormaliseGeom(await lib.uGeoms(pts))) : null;
      };
      let uzb_sov_specs = [
        ["tashkent_city", "Tashkent City", "Город Ташкент", [[await uzbU("Tashkent"), [1938, 1, 15], ts_uzb]]],
        ["khorezm", "Khorezm Oblast", "Хорезмская область", [[await uzbU("Xorazm Region"), [1938, 1, 15], ts_uzb]]],
        ["fergana", "Fergana Oblast", "Ферганская область", [
          [await uzbU("Fergana Region", "Andijan Region", "Namangan Region"), [1938, 1, 15], sh.tsYmd(1941, 3, 6)],
          [await uzbU("Fergana Region"), [1941, 3, 6], ts_uzb]
        ]],
        ["andijan", "Andijan Oblast", "Андижанская область", [
          [await uzbU("Andijan Region"), [1941, 3, 6], sh.tsYmd(1960, 1, 25)],
          [await uzbU("Andijan Region", "Namangan Region"), [1960, 1, 25], sh.tsYmd(1967, 12, 18)],
          [await uzbU("Andijan Region"), [1967, 12, 18], ts_uzb]
        ]],
        ["namangan", "Namangan Oblast", "Наманганская область", [
          [await uzbU("Namangan Region"), [1941, 3, 6], sh.tsYmd(1960, 1, 25)],
          [await uzbU("Namangan Region"), [1967, 12, 18], ts_uzb]
        ]],
        ["bukhara", "Bukhara Oblast", "Бухарская область", [
          [await uzbU("Bukhara Region", "Navoiy Region", "Qashqadaryo Region", "Surxondaryo Region"), [1938, 1, 15], sh.tsYmd(1941, 3, 6)],
          [await uzbU("Bukhara Region", "Navoiy Region", "Qashqadaryo Region"), [1941, 3, 6], sh.tsYmd(1943, 1, 20)],
          [await uzbU("Bukhara Region", "Navoiy Region"), [1943, 1, 20], sh.tsYmd(1982, 4, 20)],
          [await uzbU("Bukhara Region"), [1982, 4, 20], ts_uzb]
        ]],
        ["navoi", "Navoi Oblast", "Навоийская область", [[await uzbU("Navoiy Region"), [1982, 4, 20], sh.tsYmd(1988, 9, 6)]]],
        ["samarqand", "Samarkand Oblast", "Самаркандская область", [
          [await uzbU("Samarqand Region", "Jizzakh Region"), [1938, 1, 15], sh.tsYmd(1973, 12, 29)],
          [await uzbU("Samarqand Region"), [1973, 12, 29], sh.tsYmd(1988, 9, 6)],
          [await uzbU("Samarqand Region", "Navoiy Region"), [1988, 9, 6], ts_uzb]
        ]],
        ["jizzakh", "Jizzakh Oblast", "Джизакская область", [
          [await uzbU("Jizzakh Region"), [1973, 12, 29], sh.tsYmd(1988, 9, 6)],
          [await uzbU("Jizzakh Region"), [1990, 2, 16], ts_uzb]
        ]],
        ["tashkent", "Tashkent Oblast", "Ташкентская область", [
          [await uzbU("Tashkent Region", "Sirdaryo Region"), [1938, 1, 15], sh.tsYmd(1963, 2, 16)],
          [await uzbU("Tashkent Region"), [1963, 2, 16], ts_uzb]
        ]],
        ["sirdaryo", "Syrdarya Oblast", "Сырдарьинская область", [
          [await uzbU("Sirdaryo Region"), [1963, 2, 16], sh.tsYmd(1988, 9, 6)],
          [await uzbU("Sirdaryo Region", "Jizzakh Region"), [1988, 9, 6], sh.tsYmd(1990, 2, 16)],
          [await uzbU("Sirdaryo Region"), [1990, 2, 16], ts_uzb]
        ]],
        ["kashkadarya", "Kashkadarya Oblast", "Кашкадарьинская область", [
          [await uzbU("Qashqadaryo Region"), [1943, 1, 20], sh.tsYmd(1960, 1, 25)],
          [await uzbU("Qashqadaryo Region"), [1964, 2, 7], ts_uzb]
        ]],
        ["surkhandarya", "Surkhandarya Oblast", "Сурхандарьинская область", [
          [await uzbU("Surxondaryo Region"), [1941, 3, 6], sh.tsYmd(1960, 1, 25)],
          [await uzbU("Surxondaryo Region", "Qashqadaryo Region"), [1960, 1, 25], sh.tsYmd(1964, 2, 7)],
          [await uzbU("Surxondaryo Region"), [1964, 2, 7], ts_uzb]
        ]]
      ];
      for (let i = 0; i < uzb_sov_specs.length; i++) {
        let sp = uzb_sov_specs[i];
        let ivs = sp[3].filter(function (s) { return Boolean(s[0]); }).map(function (s) {
          return { adm_level: 1, endonym: sp[2], geom: s[0], name: sp[1], source: src_ohm, t_end: s[2], t_start: sh.tsYmd(s[1][0], s[1][1], s[1][2]) };
        });
        await sh.emitRecord(arg3_records, arg4_excluded, `SARAY_SOV_UZB_${sp[0]}`, ivs, arg2_wrapped_df, { adm_level: 1, allow_state_ids: sov_allow });
      }

      // 2. Turkmenistan
      let src_tkm = sc.cleanSourceString(arg0_meta.sources.tkm_modern);
      let tkm_gb = lib.loadJson(path.join(sh.SARAY_RAW, "_shared", "subadmin", "raw_sources", "gb_TKM_ADM1.geojson"));
      let tkm_gadm = lib.loadJson(path.join(sh.SARAY_RAW, "_shared", "subadmin", "raw_sources", "gadm41_TKM_1.json"));
      let ashgabat_g = null;
      for (let i = 0; i < (tkm_gadm.features || []).length; i++) {
        let ft = tkm_gadm.features[i];
        if (String(ft.properties.NAME_1 || "").toLowerCase().includes("agabat")) {
          ashgabat_g = await sh.clipToDomain(ft.geometry, arg1_c_geoms.Turkmenistan, 0.002);
          break;
        }
      }
      if (ashgabat_g) {
        let info = mod_meta["TKM::Ashgabat"];
        await sh.emitRecord(arg3_records, arg4_excluded, "SARAY_TKM_A1_ashgabat", [{ adm_level: 1, endonym: info.endonym, geom: ashgabat_g, name: info.en, source: src_tkm, t_end: null, t_start: ts_tkm }], arg2_wrapped_df, { adm_level: 1, allow_state_ids: tkm_allow });
        await sh.emitRecord(arg3_records, arg4_excluded, "SARAY_SOV_TKM_ashgabat", [{ adm_level: 1, endonym: info.ru, geom: ashgabat_g, name: "Ashkhabad City", source: src_ohm, t_end: ts_tkm, t_start: sh.tsYmd(1939, 11, 21) }], arg2_wrapped_df, { adm_level: 1, allow_state_ids: sov_allow });
      }
      let tkm_sov_map = { Dasoguz: ["Tashauz Oblast", "Ташаузская область"], Lebap: ["Chardzhou Oblast", "Чарджоуская область"], Mary: ["Mary Oblast", "Марыйская область"] };
      for (let i = 0; i < (tkm_gb.features || []).length; i++) {
        let ft = tkm_gb.features[i];
        let raw_nm = ft.properties.shapeName;
        let g = await sh.clipToDomain(ft.geometry, arg1_c_geoms.Turkmenistan, 0.01);
        if (!g) continue;
        if ((raw_nm === "Ahai" || raw_nm === "Ahal") && ashgabat_g) {
          g = (await sh.clipToDomain(await lib.diffGeom(g, ashgabat_g), arg1_c_geoms.Turkmenistan, 0.01)) || g;
        }
        let info = mod_meta[`TKM::${raw_nm}`];
        let slug = info.en.toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "");
        await sh.emitRecord(arg3_records, arg4_excluded, `SARAY_TKM_A1_${slug}`, [{ adm_level: 1, endonym: info.endonym, geom: g, name: info.en, source: src_tkm, t_end: null, t_start: ts_tkm }], arg2_wrapped_df, { adm_level: 1, allow_state_ids: tkm_allow });
        let sov_ivs = [];
        if (tkm_sov_map[raw_nm]) {
          let pair = tkm_sov_map[raw_nm];
          sov_ivs.push({ adm_level: 1, endonym: pair[1], geom: g, name: pair[0], source: src_ohm, t_end: sh.tsYmd(1963, 1, 10), t_start: sh.tsYmd(1939, 11, 21) });
          sov_ivs.push({ adm_level: 1, endonym: pair[1], geom: g, name: pair[0], source: src_ohm, t_end: ts_tkm, t_start: sh.tsYmd(1970, 12, 14) });
        } else if (raw_nm === "Ahai" || raw_nm === "Ahal") {
          sov_ivs.push({ adm_level: 1, endonym: info.ru, geom: g, name: "Ashkhabad Oblast", source: src_ohm, t_end: sh.tsYmd(1959, 5, 25), t_start: sh.tsYmd(1939, 11, 21) });
          sov_ivs.push({ adm_level: 1, endonym: info.ru, geom: g, name: "Ashkhabad Oblast", source: src_ohm, t_end: sh.tsYmd(1988, 8, 25), t_start: sh.tsYmd(1973, 12, 27) });
        } else if (raw_nm === "Balkan") {
          sov_ivs.push({ adm_level: 1, endonym: info.ru, geom: g, name: "Krasnovodsk Oblast", source: src_ohm, t_end: sh.tsYmd(1955, 12, 9), t_start: sh.tsYmd(1939, 11, 21) });
          sov_ivs.push({ adm_level: 1, endonym: info.ru, geom: g, name: "Krasnovodsk Oblast", source: src_ohm, t_end: sh.tsYmd(1988, 8, 25), t_start: sh.tsYmd(1973, 12, 27) });
          sov_ivs.push({ adm_level: 1, endonym: "Балканская область", geom: g, name: "Balkan Oblast", source: src_ohm, t_end: ts_tkm, t_start: sh.tsYmd(1991, 1, 10) });
        }
        await sh.emitRecord(arg3_records, arg4_excluded, `SARAY_SOV_TKM_${slug}`, sov_ivs, arg2_wrapped_df, { adm_level: 1, allow_state_ids: sov_allow });
      }

      // 3. Kyrgyzstan
      let src_kgz = sc.cleanSourceString(arg0_meta.sources.kgz_modern);
      let kgz_gb = lib.loadJson(path.join(sh.SARAY_RAW, "_shared", "subadmin", "raw_sources", "gb_KGZ_ADM1.geojson"));
      let kgz_gadm = lib.loadJson(path.join(sh.SARAY_RAW, "_shared", "subadmin", "raw_sources", "gadm41_KGZ_1.json"));
      let cities = {};
      for (let i = 0; i < (kgz_gadm.features || []).length; i++) {
        let ft = kgz_gadm.features[i];
        let nm1 = ft.properties.NAME_1 || "";
        if (nm1 === "Bishkek" || nm1 === "Osh City") {
          cities[nm1] = await sh.clipToDomain(ft.geometry, arg1_c_geoms.Kyrgyzstan, 0.001);
        }
      }
      let city_union = Object.values(cities).some(Boolean) ? (await lib.uGeoms(Object.values(cities).filter(Boolean))) : null;
      let kgz_raw = {};
      for (let i = 0; i < (kgz_gb.features || []).length; i++) {
        let ft = kgz_gb.features[i];
        let raw_nm = ft.properties.shapeName;
        let g = await sh.clipToDomain(ft.geometry, arg1_c_geoms.Kyrgyzstan, 0.01);
        if (g && city_union && (raw_nm === "Chuy Region" || raw_nm === "Osh Region")) {
          g = (await sh.clipToDomain(await lib.diffGeom(g, city_union), arg1_c_geoms.Kyrgyzstan, 0.01)) || g;
        }
        if (g) kgz_raw[raw_nm] = g;
      }
      for (let [cname, cg] of Object.entries(cities)) {
        if (!cg) continue;
        let info = mod_meta[`KGZ::${cname}`];
        let slug = info.en.toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "");
        await sh.emitRecord(arg3_records, arg4_excluded, `SARAY_KGZ_A1_${slug}`, [{ adm_level: 1, endonym: info.endonym, geom: cg, name: info.en, source: src_kgz, t_end: null, t_start: ts_kgz }], arg2_wrapped_df, { adm_level: 1, allow_state_ids: kgz_allow });
        if (cname === "Bishkek") {
          await sh.emitRecord(arg3_records, arg4_excluded, "SARAY_SOV_KGZ_frunze_city", [{ adm_level: 1, endonym: "Город Фрунзе", geom: cg, name: "Frunze City", source: src_ohm, t_end: ts_kgz, t_start: sh.tsYmd(1939, 11, 21) }], arg2_wrapped_df, { adm_level: 1, allow_state_ids: sov_allow });
        }
      }

      let split_batken = sh.tsYmd(1999, 10, 13);
      let osh_parts_all = [kgz_raw["Osh Region"], kgz_raw["Batken Region"], cities["Osh City"]].filter(Boolean);
      let osh_pre_1999 = (kgz_raw["Osh Region"] && kgz_raw["Batken Region"])
        ? (await sc.repairAndNormaliseGeom(await lib.uGeoms([kgz_raw["Osh Region"], kgz_raw["Batken Region"]])))
        : kgz_raw["Osh Region"];
      let osh_sov_core = osh_parts_all.length > 0 ? (await sc.repairAndNormaliseGeom(await lib.uGeoms(osh_parts_all))) : osh_pre_1999;
      let osh_sov_plus_jal = await sc.repairAndNormaliseGeom(await lib.uGeoms([osh_sov_core, kgz_raw["Jalal-Abad Region"]].filter(Boolean)));

      for (let [raw_nm, g] of Object.entries(kgz_raw)) {
        let info = mod_meta[`KGZ::${raw_nm}`];
        let slug = info.en.toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "");
        if (raw_nm === "Osh Region" && osh_pre_1999) {
          await sh.emitRecord(arg3_records, arg4_excluded, "SARAY_KGZ_A1_osh_region", [
            { adm_level: 1, endonym: "Ош облусу", geom: osh_pre_1999, name: "Osh Region", source: src_kgz, t_end: split_batken, t_start: ts_kgz },
            { adm_level: 1, endonym: "Ош облусу", geom: g, name: "Osh Region", source: src_kgz, t_end: null, t_start: split_batken }
          ], arg2_wrapped_df, { adm_level: 1, allow_state_ids: kgz_allow });
          await sh.emitRecord(arg3_records, arg4_excluded, "SARAY_SOV_KGZ_osh_oblast", [
            { adm_level: 1, endonym: "Ошская область", geom: osh_sov_core, name: "Osh Oblast", source: src_ohm, t_end: sh.tsYmd(1959, 1, 27), t_start: sh.tsYmd(1939, 11, 21) },
            { adm_level: 1, endonym: "Ошская область", geom: osh_sov_plus_jal || osh_sov_core, name: "Osh Oblast", source: src_ohm, t_end: sh.tsYmd(1990, 12, 14), t_start: sh.tsYmd(1959, 1, 27) },
            { adm_level: 1, endonym: "Ошская область", geom: osh_sov_core, name: "Osh Oblast", source: src_ohm, t_end: ts_kgz, t_start: sh.tsYmd(1990, 12, 14) }
          ], arg2_wrapped_df, { adm_level: 1, allow_state_ids: sov_allow });
        } else if (raw_nm === "Batken Region") {
          await sh.emitRecord(arg3_records, arg4_excluded, "SARAY_KGZ_A1_batken_region", [{ adm_level: 1, endonym: info.endonym, geom: g, name: info.en, source: src_kgz, t_end: null, t_start: split_batken }], arg2_wrapped_df, { adm_level: 1, allow_state_ids: kgz_allow });
        } else {
          await sh.emitRecord(arg3_records, arg4_excluded, `SARAY_KGZ_A1_${slug}`, [{ adm_level: 1, endonym: info.endonym, geom: g, name: info.en, source: src_kgz, t_end: null, t_start: ts_kgz }], arg2_wrapped_df, { adm_level: 1, allow_state_ids: kgz_allow });
          let kgz_sov_ivs = [];
          if (raw_nm === "Chuy Region") {
            let chuy_tal = await sc.repairAndNormaliseGeom(await lib.uGeoms([g, kgz_raw["Talas Region"]].filter(Boolean)));
            kgz_sov_ivs = [
              { adm_level: 1, endonym: "Фрунзенская область", geom: chuy_tal || g, name: "Frunze Oblast", source: src_ohm, t_end: sh.tsYmd(1944, 6, 22), t_start: sh.tsYmd(1939, 11, 21) },
              { adm_level: 1, endonym: "Фрунзенская область", geom: g, name: "Frunze Oblast", source: src_ohm, t_end: sh.tsYmd(1956, 2, 18), t_start: sh.tsYmd(1944, 6, 22) },
              { adm_level: 1, endonym: "Фрунзенская область", geom: chuy_tal || g, name: "Frunze Oblast", source: src_ohm, t_end: sh.tsYmd(1959, 1, 27), t_start: sh.tsYmd(1956, 2, 18) },
              { adm_level: 1, endonym: "Чуйская область", geom: g, name: "Chüy Oblast", source: src_ohm, t_end: ts_kgz, t_start: sh.tsYmd(1990, 12, 14) }
            ];
          } else if (raw_nm === "Talas Region") {
            kgz_sov_ivs = [
              { adm_level: 1, endonym: "Таласская область", geom: g, name: "Talas Oblast", source: src_ohm, t_end: sh.tsYmd(1956, 2, 18), t_start: sh.tsYmd(1944, 6, 22) },
              { adm_level: 1, endonym: "Таласская область", geom: g, name: "Talas Oblast", source: src_ohm, t_end: sh.tsYmd(1988, 10, 5), t_start: sh.tsYmd(1980, 9, 3) },
              { adm_level: 1, endonym: "Таласская область", geom: g, name: "Talas Oblast", source: src_ohm, t_end: ts_kgz, t_start: sh.tsYmd(1990, 12, 14) }
            ];
          } else if (raw_nm === "Issyk-Kul Region") {
            kgz_sov_ivs = [
              { adm_level: 1, endonym: "Иссык-Кульская область", geom: g, name: "Issyk-Kul Oblast", source: src_ohm, t_end: sh.tsYmd(1959, 1, 27), t_start: sh.tsYmd(1939, 11, 21) },
              { adm_level: 1, endonym: "Иссык-Кульская область", geom: g, name: "Issyk-Kul Oblast", source: src_ohm, t_end: ts_kgz, t_start: sh.tsYmd(1970, 12, 11) }
            ];
          } else if (raw_nm === "Naryn Region") {
            kgz_sov_ivs = [
              { adm_level: 1, endonym: "Тянь-Шаньская область", geom: g, name: "Tien-Shan Oblast", source: src_ohm, t_end: sh.tsYmd(1962, 12, 30), t_start: sh.tsYmd(1939, 11, 21) },
              { adm_level: 1, endonym: "Нарынская область", geom: g, name: "Naryn Oblast", source: src_ohm, t_end: sh.tsYmd(1988, 10, 5), t_start: sh.tsYmd(1970, 12, 11) },
              { adm_level: 1, endonym: "Нарынская область", geom: g, name: "Naryn Oblast", source: src_ohm, t_end: ts_kgz, t_start: sh.tsYmd(1990, 12, 14) }
            ];
          } else if (raw_nm === "Jalal-Abad Region") {
            kgz_sov_ivs = [
              { adm_level: 1, endonym: "Джалал-Абадская область", geom: g, name: "Dzhalal-Abad Oblast", source: src_ohm, t_end: sh.tsYmd(1959, 1, 27), t_start: sh.tsYmd(1939, 11, 21) },
              { adm_level: 1, endonym: "Джалал-Абадская область", geom: g, name: "Jalal-Abad Oblast", source: src_ohm, t_end: ts_kgz, t_start: sh.tsYmd(1990, 12, 14) }
            ];
          }
          await sh.emitRecord(arg3_records, arg4_excluded, `SARAY_SOV_KGZ_${slug}`, kgz_sov_ivs, arg2_wrapped_df, { adm_level: 1, allow_state_ids: sov_allow });
        }
      }

      // 4. Tajikistan
      let src_tjk = sc.cleanSourceString(arg0_meta.sources.tjk_modern);
      let tjk_gb = lib.loadJson(path.join(sh.SARAY_RAW, "_shared", "subadmin", "raw_sources", "gb_TJK_ADM1.geojson"));
      let tjk_raw = {};
      for (let i = 0; i < (tjk_gb.features || []).length; i++) {
        let ft = tjk_gb.features[i];
        let raw_nm = ft.properties.shapeName;
        let g = await sh.clipToDomain(ft.geometry, arg1_c_geoms.Tajikistan, 0.002);
        if (!g) continue;
        tjk_raw[raw_nm] = g;
        let info = mod_meta[`TJK::${raw_nm}`];
        let slug = info.en.toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "");
        await sh.emitRecord(arg3_records, arg4_excluded, `SARAY_TJK_A1_${slug}`, [{ adm_level: 1, endonym: info.endonym, geom: g, name: info.en, source: src_tjk, t_end: null, t_start: ts_tjk }], arg2_wrapped_df, { adm_level: 1, allow_state_ids: tjk_allow });
      }
      let tjk2_feats = lib.loadJson(path.join(sh.SARAY_RAW, "_shared", "subadmin", "raw_sources", "gb_TJK_ADM2.geojson")).features || [];
      let tjk2_map = {};
      for (let i = 0; i < tjk2_feats.length; i++) {
        let ft = tjk2_feats[i];
        let sn = (ft.properties || {}).shapeName;
        if (sn) tjk2_map[sn] = await sh.clipToDomain(ft.geometry, arg1_c_geoms.Tajikistan, 0.0005);
      }
      let kulyab_nms = ["Kulob District", "Muminobod District", "Temurmalik District", "Hamadoni District", "Shuro-obod District", "Vose' District", "Khovaling District", "Baljuvon District", "Danghara District", "Farkhor District"];
      let garm_nms = ["Rasht District", "Jirgatol District", "Tojikobod District", "Nurobod District", "Tavildara District"];
      let tj_kulyab = await sc.repairAndNormaliseGeom(await lib.uGeoms(kulyab_nms.map(function (k) { return tjk2_map[k]; }).filter(Boolean)));
      let tj_khatlon = tjk_raw["Khatlon Region"];
      let tj_kurgan = (tj_khatlon && tj_kulyab) ? (await sh.clipToDomain(await lib.diffGeom(tj_khatlon, tj_kulyab), arg1_c_geoms.Tajikistan, 0.01)) : null;
      let tj_garm = await sc.repairAndNormaliseGeom(await lib.uGeoms(garm_nms.map(function (k) { return tjk2_map[k]; }).filter(Boolean)));
      let tj_rrp_raw = tjk_raw["Districts of Republican Subordination"];
      let tj_rrp_no_garm = (tj_rrp_raw && tj_garm) ? (await sh.clipToDomain(await lib.diffGeom(tj_rrp_raw, tj_garm), arg1_c_geoms.Tajikistan, 0.01)) : tj_rrp_raw;
      let tj_sughd = tjk_raw["Sughd Region"];
      let tj_dush = tjk_raw.Dushanbe;
      let tj_gbao = tjk_raw["Gorno-Badakhshan Autonomous Region"];

      if (tj_gbao) await sh.emitRecord(arg3_records, arg4_excluded, "SARAY_SOV_TJK_gorno_badakhshan", [{ adm_level: 1, endonym: "Горно-Бадахшанская АО", geom: tj_gbao, name: "Gorno-Badakhshan Autonomous Oblast", source: src_ohm, t_end: ts_tjk, t_start: sh.tsYmd(1925, 1, 2) }], arg2_wrapped_df, { adm_level: 1, allow_state_ids: sov_allow });
      if (tj_dush) {
        await sh.emitRecord(arg3_records, arg4_excluded, "SARAY_SOV_TJK_dushanbe_city", [
          { adm_level: 1, endonym: "Город Сталинабад", geom: tj_dush, name: "Stalinabad City", source: src_ohm, t_end: sh.tsYmd(1961, 11, 10), t_start: sh.tsYmd(1939, 10, 27) },
          { adm_level: 1, endonym: "Город Душанбе", geom: tj_dush, name: "Dushanbe City", source: src_ohm, t_end: ts_tjk, t_start: sh.tsYmd(1961, 11, 10) }
        ], arg2_wrapped_df, { adm_level: 1, allow_state_ids: sov_allow });
      }
      if (tj_sughd) {
        await sh.emitRecord(arg3_records, arg4_excluded, "SARAY_SOV_TJK_leninabad", [
          { adm_level: 1, endonym: "Ленинабадская область", geom: tj_sughd, name: "Leninabad Oblast", source: src_ohm, t_end: sh.tsYmd(1962, 3, 28), t_start: sh.tsYmd(1939, 10, 27) },
          { adm_level: 1, endonym: "Ленинабадская область", geom: tj_sughd, name: "Leninabad Oblast", source: src_ohm, t_end: ts_tjk, t_start: sh.tsYmd(1970, 12, 23) }
        ], arg2_wrapped_df, { adm_level: 1, allow_state_ids: sov_allow });
      }
      if (tj_garm) await sh.emitRecord(arg3_records, arg4_excluded, "SARAY_SOV_TJK_garm", [{ adm_level: 1, endonym: "Гармская область", geom: tj_garm, name: "Garm Oblast", source: src_ohm, t_end: sh.tsYmd(1955, 8, 24), t_start: sh.tsYmd(1939, 10, 27) }], arg2_wrapped_df, { adm_level: 1, allow_state_ids: sov_allow });
      if (tj_kulyab) {
        await sh.emitRecord(arg3_records, arg4_excluded, "SARAY_SOV_TJK_kulyab", [
          { adm_level: 1, endonym: "Кулябская область", geom: tj_kulyab, name: "Kulyab Oblast", source: src_ohm, t_end: sh.tsYmd(1955, 8, 24), t_start: sh.tsYmd(1939, 10, 27) },
          { adm_level: 1, endonym: "Кулябская область", geom: tj_kulyab, name: "Kulyab Oblast", source: src_ohm, t_end: sh.tsYmd(1988, 9, 8), t_start: sh.tsYmd(1973, 12, 29) },
          { adm_level: 1, endonym: "Кулябская область", geom: tj_kulyab, name: "Kulyab Oblast", source: src_ohm, t_end: ts_tjk, t_start: sh.tsYmd(1990, 1, 24) }
        ], arg2_wrapped_df, { adm_level: 1, allow_state_ids: sov_allow });
      }
      if (tj_kurgan) {
        await sh.emitRecord(arg3_records, arg4_excluded, "SARAY_SOV_TJK_kurgan_tyube", [
          { adm_level: 1, endonym: "Курган-Тюбинская область", geom: tj_kurgan, name: "Kurgan-Tyube Oblast", source: src_ohm, t_end: sh.tsYmd(1947, 1, 23), t_start: sh.tsYmd(1944, 1, 7) },
          { adm_level: 1, endonym: "Курган-Тюбинская область", geom: tj_kurgan, name: "Kurgan-Tyube Oblast", source: src_ohm, t_end: sh.tsYmd(1988, 9, 8), t_start: sh.tsYmd(1977, 4, 4) },
          { adm_level: 1, endonym: "Курган-Тюбинская область", geom: tj_kurgan, name: "Kurgan-Tyube Oblast", source: src_ohm, t_end: ts_tjk, t_start: sh.tsYmd(1990, 1, 24) }
        ], arg2_wrapped_df, { adm_level: 1, allow_state_ids: sov_allow });
      }
      if (tj_khatlon) await sh.emitRecord(arg3_records, arg4_excluded, "SARAY_SOV_TJK_khatlon", [{ adm_level: 1, endonym: "Хатлонская область", geom: tj_khatlon, name: "Khatlon Oblast", source: src_ohm, t_end: sh.tsYmd(1990, 1, 24), t_start: sh.tsYmd(1988, 9, 8) }], arg2_wrapped_df, { adm_level: 1, allow_state_ids: sov_allow });
      if (tj_rrp_no_garm) {
        let stalinabad_full = await sc.repairAndNormaliseGeom(await lib.uGeoms([tj_rrp_no_garm, tj_kurgan].filter(Boolean)));
        await sh.emitRecord(arg3_records, arg4_excluded, "SARAY_SOV_TJK_stalinabad", [
          { adm_level: 1, endonym: "Сталинабадская область", geom: stalinabad_full || tj_rrp_no_garm, name: "Stalinabad Oblast", source: src_ohm, t_end: sh.tsYmd(1944, 1, 7), t_start: sh.tsYmd(1939, 10, 27) },
          { adm_level: 1, endonym: "Сталинабадская область", geom: tj_rrp_no_garm, name: "Stalinabad Oblast", source: src_ohm, t_end: sh.tsYmd(1947, 1, 23), t_start: sh.tsYmd(1944, 1, 7) },
          { adm_level: 1, endonym: "Сталинабадская область", geom: stalinabad_full || tj_rrp_no_garm, name: "Stalinabad Oblast", source: src_ohm, t_end: sh.tsYmd(1951, 4, 10), t_start: sh.tsYmd(1947, 1, 23) }
        ], arg2_wrapped_df, { adm_level: 1, allow_state_ids: sov_allow });
        let rrp_1951 = await sc.repairAndNormaliseGeom(await lib.uGeoms([tj_rrp_no_garm, tj_kurgan].filter(Boolean)));
        let rrp_1955 = await sc.repairAndNormaliseGeom(await lib.uGeoms([tj_rrp_raw, tj_khatlon].filter(Boolean)));
        let rrp_1962 = await sc.repairAndNormaliseGeom(await lib.uGeoms([tj_rrp_raw, tj_khatlon, tj_sughd].filter(Boolean)));
        let rrp_1973 = await sc.repairAndNormaliseGeom(await lib.uGeoms([tj_rrp_raw, tj_kurgan].filter(Boolean)));
        await sh.emitRecord(arg3_records, arg4_excluded, "SARAY_SOV_TJK_rrp", [
          { adm_level: 1, endonym: "Районы республиканского подчинения", geom: rrp_1951 || tj_rrp_no_garm, name: "Districts of Republican Subordination", source: src_ohm, t_end: sh.tsYmd(1955, 8, 24), t_start: sh.tsYmd(1951, 4, 10) },
          { adm_level: 1, endonym: "Районы республиканского подчинения", geom: rrp_1955 || tj_rrp_raw, name: "Districts of Republican Subordination", source: src_ohm, t_end: sh.tsYmd(1962, 3, 28), t_start: sh.tsYmd(1955, 8, 24) },
          { adm_level: 1, endonym: "Районы республиканского подчинения", geom: rrp_1962 || tj_rrp_raw, name: "Districts of Republican Subordination", source: src_ohm, t_end: sh.tsYmd(1970, 12, 23), t_start: sh.tsYmd(1962, 3, 28) },
          { adm_level: 1, endonym: "Районы республиканского подчинения", geom: rrp_1955 || tj_rrp_raw, name: "Districts of Republican Subordination", source: src_ohm, t_end: sh.tsYmd(1973, 12, 29), t_start: sh.tsYmd(1970, 12, 23) },
          { adm_level: 1, endonym: "Районы республиканского подчинения", geom: rrp_1973 || tj_rrp_raw, name: "Districts of Republican Subordination", source: src_ohm, t_end: sh.tsYmd(1977, 4, 4), t_start: sh.tsYmd(1973, 12, 29) },
          { adm_level: 1, endonym: "Районы республиканского подчинения", geom: tj_rrp_raw, name: "Districts of Republican Subordination", source: src_ohm, t_end: ts_tjk, t_start: sh.tsYmd(1977, 4, 4) }
        ], arg2_wrapped_df, { adm_level: 1, allow_state_ids: sov_allow });
      }

      // 5. Afghanistan ADM1
      let src_afg = sc.cleanSourceString(arg0_meta.sources.afg_modern);
      let afg_gb = lib.loadJson(path.join(sh.SARAY_RAW, "_shared", "subadmin", "raw_sources", "AFG_ADM1.geojson"));
      let afg_geoms = {};
      for (let i = 0; i < (afg_gb.features || []).length; i++) {
        let ft = afg_gb.features[i];
        let raw_nm = ft.properties.shapeName;
        let g = await sh.clipToDomain(ft.geometry, arg1_c_geoms.Afghanistan, 0.01);
        if (g) afg_geoms[raw_nm] = g;
      }
      for (let i = 0; i < (arg0_meta.afg_merged_provinces || []).length; i++) {
        let mprov = arg0_meta.afg_merged_provinces[i];
        let parts = mprov.members.map(function (m) { return afg_geoms[m]; }).filter(Boolean);
        if (parts.length === 0) continue;
        let mg = await sc.repairAndNormaliseGeom(await lib.uGeoms(parts));
        await sh.emitRecord(arg3_records, arg4_excluded, `SARAY_AFG_HIST_${mprov.key}`, [{
          adm_level: 1, endonym: mprov.endonym, geom: mg, name: mprov.name, source: src_afg, t_end: sh.tsYmd(mprov.end[0], mprov.end[1], mprov.end[2]), t_start: sh.tsYmd(mprov.start[0], mprov.start[1], mprov.start[2])
        }], arg2_wrapped_df, { adm_level: 1, allow_state_ids: afg_allow });
      }
      let afg_starts = TABLES.afg_starts || {};
      for (let [raw_nm, g] of Object.entries(afg_geoms)) {
        let st = (raw_nm in afg_starts) ? afg_starts[raw_nm] : [1964, 4, 1];
        if (!st) continue;
        let info = mod_meta[`AFG::${raw_nm}`];
        let slug = info.en.toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "");
        await sh.emitRecord(arg3_records, arg4_excluded, `SARAY_AFG_A1_${slug}`, [{
          adm_level: 1, endonym: info.endonym, geom: g, name: info.en, source: src_afg, t_end: null, t_start: sh.tsYmd(st[0], st[1], st[2])
        }], arg2_wrapped_df, { adm_level: 1, allow_state_ids: afg_allow });
      }
    },

    /**
     * Verifies `state_id` scope, script purity, name uniqueness, and zero same-level overlaps.
     * @alias saray_modern.verifyRecordsHygiene
     */
    async verifyRecordsHygiene (arg0_records, arg1_meta) {
      let allow = arg1_meta.allowed_state_ids;
      let bad_issues = [];
      let adm2_seen = {};
      let sov_set = new Set(allow.SOV_all);
      let kaz_set = new Set(allow.KAZ_modern);
      let uzb_set = new Set(allow.UZB_modern);
      let tkm_set = new Set(allow.TKM_modern);
      let kgz_set = new Set(allow.KGZ_modern);
      let tjk_set = new Set(allow.TJK_modern);
      let afg_set = new Set(allow.AFG_all.concat([5525, 4235]));
      let afg_early_set = new Set(allow.AFG_all.concat([4385, 4235, 4281]));
      let juz_set = new Set(allow.JUZ_all);
      let buk_valid = new Set(allow.BUK_all.concat(allow.SOV_all, [4020, 5230]));
      let khi_valid = new Set(allow.KHI_all.concat(allow.SOV_all, [5230]));
      let isSubset = function (a, b) {
        for (let x of a) {
          if (!b.has(x)) return false;
        }
        return true;
      };
      let arb_re = /[\u0600-\u06FF]/;

      for (let i = 0; i < arg0_records.length; i++) {
        let rec = arg0_records[i];
        let uid = rec.entity_uid;
        let active = (rec.timeline || []).filter(function (ev) { return Boolean(ev.geom); });
        let sids = new Set(active.map(function (ev) { return Math.trunc(ev.state_id); }));
        let sid_str = Array.from(sids).join(",");

        if (uid === "SARAY_KAZ_ASSR") {
          if (!isSubset(sids, sov_set)) bad_issues.push(`bad_kaz_assr_sid ${uid}: {${sid_str}}`);
        } else if (uid.startsWith("SARAY_KAZ_A1_") || uid.startsWith("SARAY_KAZ_A2_") || uid.startsWith("SARAY_KAZ_A3_")) {
          if (!isSubset(sids, kaz_set)) bad_issues.push(`bad_kaz_sid ${uid}: {${sid_str}}`);
        } else if (uid.startsWith("SARAY_UZB_A1_") || uid.startsWith("SARAY_UZB_A2_") || uid.startsWith("SARAY_UZB_A3_")) {
          if (!isSubset(sids, uzb_set)) bad_issues.push(`bad_uzb_sid ${uid}: {${sid_str}}`);
        } else if (uid.startsWith("SARAY_TKM_A1_") || uid.startsWith("SARAY_TKM_A2_")) {
          if (!isSubset(sids, tkm_set)) bad_issues.push(`bad_tkm_sid ${uid}: {${sid_str}}`);
        } else if (uid.startsWith("SARAY_KGZ_A1_") || uid.startsWith("SARAY_KGZ_A2_") || uid.startsWith("SARAY_KGZ_A3_")) {
          if (!isSubset(sids, kgz_set)) bad_issues.push(`bad_kgz_sid ${uid}: {${sid_str}}`);
        } else if (uid.startsWith("SARAY_TJK_A1_") || uid.startsWith("SARAY_TJK_A2_") || uid.startsWith("SARAY_TJK_A3_")) {
          if (!isSubset(sids, tjk_set)) bad_issues.push(`bad_tjk_sid ${uid}: {${sid_str}}`);
        } else if (uid.startsWith("SARAY_SOV_")) {
          if (!isSubset(sids, sov_set)) bad_issues.push(`bad_sov_sid ${uid}: {${sid_str}}`);
        } else if (uid.startsWith("SARAY_BUK_")) {
          if (!isSubset(sids, buk_valid)) bad_issues.push(`bad_buk_sid ${uid}: {${sid_str}}`);
        } else if (uid.startsWith("SARAY_KHI_")) {
          if (!isSubset(sids, khi_valid)) bad_issues.push(`bad_khi_sid ${uid}: {${sid_str}}`);
        } else if (uid === "SARAY_AFG_EARLY_kabulistan") {
          if (!isSubset(sids, afg_early_set)) bad_issues.push(`bad_afg_early_sid ${uid}: {${sid_str}}`);
        } else if (uid.startsWith("SARAY_AFG_") || uid.startsWith("SARAY_AFG63_") || uid.startsWith("SARAY_DUR_")) {
          if (!isSubset(sids, afg_set)) bad_issues.push(`bad_afg_sid ${uid}: {${sid_str}}`);
        } else if (uid.startsWith("SARAY_JUZ_")) {
          if (!isSubset(sids, juz_set)) bad_issues.push(`bad_juz_sid ${uid}: {${sid_str}}`);
        }

        for (let x = 0; x < active.length; x++) {
          let ev = active[x];
          let nm = ev.name;
          let endo = ev.endonym;
          if (nm === endo) bad_issues.push(`same_name_endo ${uid}: ${nm}`);
          if (nm.includes("\uFFFD") || endo.includes("\uFFFD") || endo.includes("/") || endo.includes("`") || endo.includes("\n")) {
            bad_issues.push(`bad_char_endo ${uid}: ${endo}`);
          }
          if (nm.includes("&") || nm.includes("/") || nm.includes("`") || nm.includes("\n")) {
            bad_issues.push(`bad_char_name ${uid}: ${nm}`);
          }
          if (uid.startsWith("SARAY_KAZ_A2_") && !endo.endsWith(" ауданы") && !endo.endsWith(" қаласы")) {
            bad_issues.push(`bad_kaz_suffix ${uid}: ${endo}`);
          } else if (uid.startsWith("SARAY_UZB_A2_") && !endo.endsWith(" tumani") && !endo.endsWith(" shahri") && !endo.endsWith(" rayonı") && !endo.endsWith(" qalası")) {
            bad_issues.push(`bad_uzb_suffix ${uid}: ${endo}`);
          } else if (uid.startsWith("SARAY_KGZ_A2_") && !endo.endsWith(" району") && !endo.endsWith(" шаары")) {
            bad_issues.push(`bad_kgz_suffix ${uid}: ${endo}`);
          } else if (uid.startsWith("SARAY_TJK_A2_") && !endo.startsWith("Ноҳияи ")) {
            bad_issues.push(`bad_tjk_prefix ${uid}: ${endo}`);
          } else if (uid.startsWith("SARAY_TKM_A2_") && !endo.endsWith(" etraby") && !endo.endsWith(" şäheri")) {
            bad_issues.push(`bad_tkm_suffix ${uid}: ${endo}`);
          } else if (uid.startsWith("SARAY_AFG_A2_") && !arb_re.test(endo)) {
            bad_issues.push(`bad_afg_script ${uid}: ${endo}`);
          }
        }
        if (uid.includes("_A2_") && active.length > 0) {
          let key = `${uid.split("_")[1]}|${active[0].name}`;
          if (adm2_seen[key]) bad_issues.push(`dup_adm2_name (${key}): ${adm2_seen[key]} vs ${uid}`);
          adm2_seen[key] = uid;
        }
      }

      let check_yrs = [-549, 663, 1000, 1100, 1200, 1261, 1300, 1400, 1500, 1600, 1700, 1800, 1824, 1842, 1860, 1880, 1900, 1930, 1950, 1980, 2000, 2024];
      for (let yi = 0; yi < check_yrs.length; yi++) {
        let yr = check_yrs[yi];
        let ty = sh.tsYmd(yr, 7, 1);
        for (let lvl = 1; lvl <= 3; lvl++) {
          if (lvl === 3 && yr !== 2024) continue;
          let sub = [];
          let boxes = [];
          for (let i = 0; i < arg0_records.length; i++) {
            let rec = arg0_records[i];
            let cur_ev = null;
            let cur_gj = null;
            let tl = rec.timeline || [];
            for (let x = 0; x < tl.length; x++) {
              let ev = tl[x];
              if (Math.trunc(ev.ts) > ty) break;
              if (!ev.geom) {
                cur_ev = null;
              } else {
                cur_ev = ev;
                if (ev.geom !== "SAME") cur_gj = ev.geom;
              }
            }
            if (cur_ev && cur_gj && cur_ev.adm_level === lvl) {
              sub.push([rec.entity_uid, cur_gj]);
              boxes.push(GeosFramework.bounds(cur_gj));
            }
          }
          if (sub.length > 1) {
            let tree = GeosFramework.buildSpatialIndex(boxes);
            for (let i = 0; i < sub.length; i++) {
              let u1 = sub[i][0];
              let g1 = sub[i][1];
              let cands = tree.search(boxes[i][0], boxes[i][1], boxes[i][2], boxes[i][3]);
              for (let ci = 0; ci < cands.length; ci++) {
                let j = cands[ci];
                if (j <= i) continue;
                let inter = await lib.clipGeom(g1, sub[j][1]);
                let ov_area = inter ? sh.geomAreaSync(inter) : 0.0;
                if (ov_area > 0.01) bad_issues.push(`overlap_yr${yr}_L${lvl} ${u1}<->${sub[j][0]}: ${ov_area.toFixed(3)}`);
              }
            }
          }
        }
      }

      if (bad_issues.length > 0) {
        for (let i = 0; i < Math.min(30, bad_issues.length); i++) console.log("[SARAY HYGIENE ERROR]", bad_issues[i]);
        throw new Error(`SARAY hygiene check failed with ${bad_issues.length} issues`);
      }
    }
  };

  module.exports = saray_modern;
}
