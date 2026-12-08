//Import modules
let fs = require("node:fs");
let path = require("node:path");
let lib = require(path.join(__dirname, "..", "region_extractor_lib.js"));
let hu = require(path.join(__dirname, "handbook_utils.js"));

//Initialise constants
let GeosFramework = lib.GeosFramework;
let uf_time = lib.uf_time;

//Initialise functions
{
  let pad2 = function (arg0_n) {
    //Return statement
    return String(arg0_n).padStart(2, "0");
  };

  let pad4 = function (arg0_n) {
    //Return statement
    return String(arg0_n).padStart(4, "0");
  };

  let slugUpper = function (arg0_text) {
    //Return statement
    return String(arg0_text || "").replace(/[^A-Za-z0-9]+/g, "_").toUpperCase();
  };

  let cleanParentAdm1 = function (arg0_name) {
    let s = String(arg0_name || "").replace(/ʿ/g, "'").replace(/ʾ/g, "'").replace(/‘/g, "'").trim();
    s = s.replace(/\s+(?:Governorate|Region|Province)$/i, "").trim();
    //Return statement
    return s.startsWith("'") ? s.replace(/^'+|'+$/g, "") : s;
  };

  let sharedBoundaryLength = async function (arg0_g1, arg1_g2) {
    if (!arg0_g1 || !arg1_g2) return 0.0;
    let { geos, helpers } = await GeosFramework.initGeos();
    let p1 = 0, p2 = 0, b1 = 0, b2 = 0, bi = 0, len_ptr = 0;
    try {
      p1 = helpers.geojsonToGeosGeom(arg0_g1, geos);
      p2 = helpers.geojsonToGeosGeom(arg1_g2, geos);
      b1 = geos.GEOSBoundary(p1);
      b2 = geos.GEOSBoundary(p2);
      if (!b1 || !b2) return 0.0;
      bi = geos.GEOSIntersection(b1, b2);
      if (!bi || geos.GEOSisEmpty(bi)) return 0.0;
      len_ptr = geos.Module._malloc(8);
      if (geos.GEOSLength(bi, len_ptr) === 1) {
        //Return statement
        return geos.Module.getValue(len_ptr, "double") || 0.0;
      }
      //Return statement
      return 0.0;
    } catch (_e) {
      //Return statement
      return 0.0;
    } finally {
      if (len_ptr) geos.Module._free(len_ptr);
      if (bi) geos.GEOSGeom_destroy(bi);
      if (b2) geos.GEOSGeom_destroy(b2);
      if (b1) geos.GEOSGeom_destroy(b1);
      if (p2) geos.GEOSGeom_destroy(p2);
      if (p1) geos.GEOSGeom_destroy(p1);
    }
  };

  /**
   * Loads clean modern ADM1 polygons for all 27 HANDBOOK territories.
   * @alias handbook_modern_adm12.loadModernAdm1Base
   */
  let loadModernAdm1Base = async function (arg0_hb_union, arg1_esh_geom) {
    let hb_union = arg0_hb_union;
    let esh_geom = arg1_esh_geom;
    let gb1 = {};
    let mar_clip = GeosFramework.makeBox(-20.0, 27.666667, 5.0, 40.0);
    let isos = [
      "TUR", "IRN", "EGY", "MAR", "DZA", "TUN", "ESH", "MRT", "SDN",
      "IRQ", "SYR", "LBN", "JOR", "ISR", "PSE", "SAU", "YEM", "ARE",
      "QAT", "BHR", "KWT", "GEO", "ARM", "AZE", "LBY", "OMN"
    ];

    for (let i = 0; i < isos.length; i++) {
      let iso = isos[i];
      let feats = [];
      let nk = "shapeName";
      if (iso === "AZE") {
        feats = await hu.loadGeojsonFeats(path.join(hu.HB_SG, "worker_6_modern_evolution", "gadm41_AZE_1.geojson"), hb_union, 2.0);
        nk = "NAME_1";
      } else if (iso === "ESH") {
        feats = await hu.loadGeojsonFeats(path.join(hu.HB_SG, "worker_6_modern_evolution", "hdx_codab_esh_adm1.geojson"), hb_union, 10.0);
        nk = "adm1_name";
      } else if (iso === "LBY") {
        feats = await hu.loadGeojsonFeats(path.join(hu.HB_SG, "worker_6_modern_evolution", "hdx_codab_lby_adm2.geojson"), hb_union, 5.0);
        nk = "adm2_name";
      } else if (iso === "OMN") {
        feats = await hu.loadGeojsonFeats(path.join(hu.HB_SG, "worker_6_modern_evolution", "hdx_codab_omn_adm1.geojson"), hb_union, 5.0);
        nk = "adm1_name";
      } else if (iso === "BHR") {
        feats = await hu.loadGeojsonFeats(path.join(hu.HB_SG, "worker_6_modern_evolution", "hdx_codab_bhr_adm1.geojson"), hb_union, 0.5);
        nk = "adm1_name1";
      } else if (iso === "ARE") {
        feats = await hu.loadGeojsonFeats(path.join(hu.HB_SG, "worker_6_modern_evolution", "hdx_codab_are_adm1.geojson"), hb_union, 1.0);
        nk = "adm1_name";
      } else {
        let clip_g1 = (iso === "MRT") ? null : hb_union;
        feats = await hu.loadGeojsonFeats(path.join(hu.HB_GB, `${iso}_ADM1.geojson`), clip_g1, 1.0);
      }

      let by_nm = {};
      for (let x = 0; x < feats.length; x++) {
        let [pr, g] = feats[x];
        let nm = hu.cleanLatinDisplay(pr[nk] || "");
        if (!nm) continue;
        if (iso === "MAR") {
          let nl = nm.toLowerCase();
          if (nl.includes("dakhla") || nl.includes("oued ed-dahab")) continue;
          g = await lib.clipGeom(g, mar_clip);
          if (!g) continue;
          if (esh_geom && (await GeosFramework.intersects(g, esh_geom))) g = await hu.safeDiff(g, esh_geom);
          if (!g || (await lib.approxKm2(g)) < 25.0) continue;
          if (nl.includes("laâyoune") || nl.includes("laayoune")) nm = "Guelmim-Oued Noun";
        }
        if (!by_nm[nm]) by_nm[nm] = [];
        by_nm[nm].push(g);
      }
      gb1[iso] = {};
      for (let [nm, gs] of Object.entries(by_nm)) {
        let u = await hu.uUnion(gs);
        if (u) gb1[iso][nm] = u;
      }
    }

    //Return statement
    return gb1;
  };

  /**
   * Extracts modern ADM1 timelines with exact legislative splits/merges from `post1950_boundary_lineage.json`.
   * @alias handbook_modern_adm12.extractModernAdm1Lineage
   */
  let extractModernAdm1Lineage = async function (arg0_store, arg1_hb_union, _arg2_esh, arg3_meta, arg4_endo, arg5_gb1) {
    let store = arg0_store;
    let hb_union = arg1_hb_union;
    let meta = arg3_meta;
    let endo_res = arg4_endo;
    let gb1 = arg5_gb1 || {};
    let tbls = hu.getHandbookTables();
    let lin = JSON.parse(fs.readFileSync(path.join(hu.HB_SG, "worker_6_modern_evolution", "post1950_boundary_lineage.json"), "utf8"));
    let lin_all = lin.territories;

    let emitLineageCountry = async function (
      arg_iso,
      arg_start_yr,
      arg_end_yr,
      arg_src_key,
      arg_extra_splits,
      arg_extra_epochs,
      arg_allow_large,
      arg_start_date_tuple,
      arg_pse_oslo_split
    ) {
      let iso = arg_iso;
      let start_yr = arg_start_yr;
      let end_yr = arg_end_yr;
      let src_key = arg_src_key;
      let extra_splits = arg_extra_splits || [];
      let allow_large = Boolean(arg_allow_large);
      let start_date_tuple = arg_start_date_tuple || null;
      let pse_oslo_split = Boolean(arg_pse_oslo_split);

      let gb = gb1[iso] || {};
      if (Object.keys(gb).length === 0) return;

      let t_cfg = lin_all[iso] || {};
      let splits = (t_cfg.splits || []).concat(extra_splits);
      if (["EGY", "SYR", "JOR", "LBN"].includes(iso)) {
        splits = (((lin_all.LEVANT_EGY_ISR_PSE_JOR_SYR_LBN || {})[`${iso}_splits`]) || []).concat(extra_splits);
      }
      let temp_m = t_cfg.temporary_mergers || [];
      let epochs = Object.assign({}, t_cfg.epoch_groups || {});
      if (iso === "SDN" && epochs["1950_1973_six_northern_provinces"]) {
        epochs["1950_1973_six_northern_provinces"] = Object.assign({}, epochs["1950_1973_six_northern_provinces"], {
          end_year: 1972, start_year: 1899
        });
      }
      if (arg_extra_epochs) Object.assign(epochs, arg_extra_epochs);

      let breaks = new Set([start_yr, end_yr]);
      for (let i = 0; i < splits.length; i++) {
        let sy = parseInt(splits[i].split_year, 10);
        if (start_yr < sy && sy < end_yr) breaks.add(sy);
      }
      for (let i = 0; i < temp_m.length; i++) {
        for (let y of [parseInt(temp_m[i].start_year, 10), parseInt(temp_m[i].end_year, 10) + 1]) {
          if (start_yr < y && y < end_yr) breaks.add(y);
        }
      }
      for (let eg of Object.values(epochs)) {
        for (let y of [parseInt(eg.start_year, 10), parseInt(eg.end_year, 10) + 1]) {
          if (start_yr < y && y < end_yr) breaks.add(y);
        }
      }
      let sorted_breaks = Array.from(breaks).sort(function (a, b) { return a - b; });
      let unit_ivs = {};

      for (let bi = 0; bi < sorted_breaks.length - 1; bi++) {
        let y0 = sorted_breaks[bi];
        let y1 = sorted_breaks[bi + 1];
        if (y1 <= y0) continue;

        let active_eg = null;
        for (let eg of Object.values(epochs)) {
          if (parseInt(eg.start_year, 10) <= y0 && y0 <= parseInt(eg.end_year, 10)) {
            active_eg = eg;
            break;
          }
        }

        if (active_eg) {
          let claimed = new Set();
          for (let [grp_nm, members] of Object.entries(active_eg.groups || {})) {
            let gs = [];
            for (let i = 0; i < members.length; i++) {
              let mc = hu.cleanLatinDisplay(members[i]);
              for (let [gnm, gg] of Object.entries(gb)) {
                if (gnm === mc || hu.normKey(gnm) === hu.normKey(mc)) {
                  gs.push(gg);
                  claimed.add(gnm);
                }
              }
            }
            let gu = await hu.uUnion(gs);
            if (gu) {
              let k_u = hu.cleanLatinDisplay(grp_nm);
              if (!unit_ivs[k_u]) unit_ivs[k_u] = [];
              unit_ivs[k_u].push([y0, y1, gu]);
            }
          }
          for (let [gnm, gg] of Object.entries(gb)) {
            if (!claimed.has(gnm)) {
              if (!unit_ivs[gnm]) unit_ivs[gnm] = [];
              unit_ivs[gnm].push([y0, y1, gg]);
            }
          }
        } else {
          let parent_of = {};
          for (let i = 0; i < splits.length; i++) {
            if (parseInt(splits[i].split_year, 10) > y0) {
              parent_of[hu.normKey(hu.cleanLatinDisplay(splits[i].child))] = hu.normKey(hu.cleanLatinDisplay(splits[i].parent));
            }
          }
          for (let i = 0; i < temp_m.length; i++) {
            let tm = temp_m[i];
            if (parseInt(tm.start_year, 10) <= y0 && y0 <= parseInt(tm.end_year, 10)) {
              parent_of[hu.normKey(hu.cleanLatinDisplay(tm.province))] = hu.normKey(hu.cleanLatinDisplay(tm.merged_into));
            }
          }
          let norm_to_disp = {};
          for (let k of Object.keys(gb)) norm_to_disp[hu.normKey(k)] = k;
          let resolveRoot = function (k_norm) {
            let seen = new Set();
            let cur = k_norm;
            while (parent_of[cur] !== undefined && !seen.has(cur)) {
              seen.add(cur);
              cur = parent_of[cur];
            }
            //Return statement
            return norm_to_disp[cur] || cur;
          };
          let groups = {};
          for (let [gnm, gg] of Object.entries(gb)) {
            let root = resolveRoot(hu.normKey(gnm));
            if (!groups[root]) groups[root] = [];
            groups[root].push(gg);
          }
          for (let [nm, gs] of Object.entries(groups)) {
            let gu = await hu.uUnion(gs);
            if (gu) {
              if (!unit_ivs[nm]) unit_ivs[nm] = [];
              unit_ivs[nm].push([y0, y1, gu]);
            }
          }
        }
      }

      let src_cite = meta.sources[src_key];
      let lbn_map = {
        Aakkâr: "Akkar", Béqaa: "Beqaa", Beyrouth: "Beirut", "Liban-Nord": "North Lebanon",
        "Liban-Sud": "South Lebanon", "Mont-Liban": "Mount Lebanon", Nabatîyé: "Nabatieh"
      };
      let yem_map = {
        "Hadhramaut": "Hadhramaut Governorate",
        "Sanʿaʾ": "Sana'a",
        "Sanʿaʾ Governorate": "Sana'a Governorate",
        "Socotra": "Socotra Governorate",
        "‘Adan Governorate": "Aden Governorate"
      };
      let ostan_fa = tbls.ostan_fa;
      let ts_darfur_min = uf_time.dateToTs(1916, 11, 7);
      let ts_pdry_min = uf_time.dateToTs(1967, 11, 30);
      let ts_oslo = uf_time.dateToTs(1994, 5, 4);
      let ts_1945 = uf_time.dateToTs(1945, 1, 1);
      let pre45_key_map = { IRN: "iran_pahlavi_hist", IRQ: "iraq_kingdom_hist", TUR: "turkey_republic_hist" };
      let pre45_cite = meta.sources[pre45_key_map[iso]] || src_cite;
      let pdry_kws = ["aden", "lahij", "abyan", "shabwah", "hadhramaut", "mahrah", "dali", "socotra"];

      for (let nm of Object.keys(unit_ivs).sort()) {
        let ivs = unit_ivs[nm];
        let disp_nm = nm;
        if (iso === "MRT" && nm === "Adrar") disp_nm = "Adrar (Mauritania)";
        else if (iso === "SDN" && (nm === "Northern" || nm === "Red Sea")) disp_nm = `${nm} (Sudan)`;
        else if (iso === "LBN") disp_nm = lbn_map[nm] || nm;
        else if (iso === "EGY" && (nm.toLowerCase() === "sharqiyya" || nm.toLowerCase() === "al sharqia")) disp_nm = "Sharqiyya Governorate";
        else if (iso === "YEM") disp_nm = yem_map[nm] || nm;
        else if (iso === "IRN") disp_nm = disp_nm.replace("Mazandaran & Tehran", "Mazandaran and Tehran");

        if (iso === "IRN" && disp_nm === "Razavi Khorasan") {
          let pre_khor = ivs.filter(function (x) { return x[0] < 2004; });
          let post_khor = ivs.filter(function (x) { return x[0] >= 2004; });
          let khor_endo = endo_res.resolveModernAdm1("IRN", "Khorasan");
          for (let i = 0; i < pre_khor.length; i++) {
            let [y0, y1, gu] = pre_khor[i];
            hu.addInterval(store, "HB_IRN_A1_KHORASAN", {
              adm_level: 1, allow_large_constituent: allow_large, endonym: khor_endo, geom: gu, name: "Khorasan",
              source: src_cite, t_end: uf_time.dateToTs(y1, 1, 1), t_start: uf_time.dateToTs(y0, 1, 1)
            }, { allow_remote_polity: false, is_island: false });
          }
          ivs = post_khor;
          if (ivs.length === 0) continue;
        }

        let endo = endo_res.resolveModernAdm1(iso, disp_nm);
        if (iso === "IRN" && disp_nm.includes("Ostan")) endo = ostan_fa[disp_nm] || endo;
        let uid = `HB_${iso}_A1_${slugUpper(disp_nm)}`;
        let is_isl = hu.ISLAND_RE.test(disp_nm);
        let is_rem = hu.REMOTE_ISLAND_RE.test(disp_nm);

        for (let idx_iv = 0; idx_iv < ivs.length; idx_iv++) {
          let [y0, y1, gu] = ivs[idx_iv];
          let t0 = (idx_iv === 0 && start_date_tuple && y0 === start_yr)
            ? uf_time.dateToTs(start_date_tuple[0], start_date_tuple[1], start_date_tuple[2])
            : uf_time.dateToTs(y0, 1, 1);
          if (iso === "SDN" && (disp_nm.toLowerCase().includes("darfur") || disp_nm.toLowerCase().includes("northern"))) {
            t0 = Math.max(t0, ts_darfur_min);
          }
          if (iso === "YEM" && pdry_kws.some(function (k) { return hu.normKey(disp_nm).includes(k); })) {
            t0 = Math.max(t0, ts_pdry_min);
          }
          let t1 = (y1 >= 2026) ? null : ((iso === "DZA" && y1 === 2019) ? uf_time.dateToTs(2019, 12, 11) : uf_time.dateToTs(y1, 1, 1));
          if (t1 !== null && t1 <= t0) continue;

          if (pse_oslo_split && t0 < ts_oslo && (t1 === null || t1 > ts_oslo)) {
            hu.addInterval(store, uid, { adm_level: 1, allow_large_constituent: allow_large, endonym: endo, geom: gu, name: disp_nm, source: src_cite, t_end: ts_oslo, t_start: t0 }, { allow_remote_polity: is_rem, is_island: is_isl });
            hu.addInterval(store, uid, { adm_level: 1, allow_large_constituent: allow_large, endonym: endo, geom: gu, name: disp_nm, source: src_cite, t_end: t1, t_start: ts_oslo }, { allow_remote_polity: is_rem, is_island: is_isl });
          } else if (src_key === "geoboundaries_adm1" && pre45_key_map[iso] && t0 < ts_1945) {
            if (t1 === null || t1 > ts_1945) {
              hu.addInterval(store, uid, { adm_level: 1, allow_large_constituent: allow_large, endonym: endo, geom: gu, name: disp_nm, source: pre45_cite, t_end: ts_1945, t_start: t0 }, { allow_remote_polity: is_rem, is_island: is_isl });
              hu.addInterval(store, uid, { adm_level: 1, allow_large_constituent: allow_large, endonym: endo, geom: gu, name: disp_nm, source: src_cite, t_end: t1, t_start: ts_1945 }, { allow_remote_polity: is_rem, is_island: is_isl });
            } else {
              hu.addInterval(store, uid, { adm_level: 1, allow_large_constituent: allow_large, endonym: endo, geom: gu, name: disp_nm, source: pre45_cite, t_end: t1, t_start: t0 }, { allow_remote_polity: is_rem, is_island: is_isl });
            }
          } else {
            hu.addInterval(store, uid, { adm_level: 1, allow_large_constituent: allow_large, endonym: endo, geom: gu, name: disp_nm, source: src_cite, t_end: t1, t_start: t0 }, { allow_remote_polity: is_rem, is_island: is_isl });
          }
        }
      }
    };

    await emitLineageCountry("TUR", 1923, 2026, "geoboundaries_adm1", [{ child: "Hatay", parent: "Adana", split_year: 1939 }], null, false, [1923, 10, 29]);
    await emitLineageCountry("IRN", 1937, 2026, "geoboundaries_adm1");
    await emitLineageCountry("DZA", 1974, 2019, "geoboundaries_adm1");
    await emitLineageCountry("IRQ", 1920, 2014, "geoboundaries_adm1", null, null, false, [1920, 8, 10]);
    await emitLineageCountry("YEM", 1962, 2026, "geoboundaries_adm1", null, null, false, [1962, 9, 26]);
    await emitLineageCountry("EGY", 1937, 2026, "egypt_hist", [
      { child: "Kafr el-Sheikh Governorate", parent: "Gharbiyya Governorate", split_year: 1949 },
      { child: "Ismailia Governorate", parent: "Sharqiyya Governorate", split_year: 1960 }
    ]);
    await emitLineageCountry("SYR", 1946, 2026, "geoboundaries_adm1");
    await emitLineageCountry("JOR", 1946, 2026, "geoboundaries_adm1");
    await emitLineageCountry("LBN", 1946, 2026, "geoboundaries_adm1");
    await emitLineageCountry("TUN", 1956, 2026, "geoboundaries_adm1");
    await emitLineageCountry("SDN", 1899, 2026, "sudan_hist", null, null, false, [1899, 1, 19]);
    await emitLineageCountry("MRT", 1958, 2026, "geoboundaries_adm1");
    await emitLineageCountry("MAR", 1956, 2026, "geoboundaries_adm1");
    await emitLineageCountry("SAU", 1960, 2026, "geoboundaries_adm1");
    await emitLineageCountry("ARE", 1950, 2026, "hdx_codab");
    await emitLineageCountry("BHR", 2002, 2026, "hdx_codab");
    await emitLineageCountry("QAT", 1972, 2026, "geoboundaries_adm1");
    await emitLineageCountry("KWT", 1961, 2026, "geoboundaries_adm1", null, null, false, [1961, 6, 19]);
    await emitLineageCountry("PSE", 1967, 2026, "geoboundaries_adm1", null, null, false, [1967, 6, 10], true);
    await emitLineageCountry("GEO", 1991, 2026, "geoboundaries_adm1");
    await emitLineageCountry("ARM", 1995, 2026, "geoboundaries_adm1");
    await emitLineageCountry("AZE", 1991, 2026, "gadm_adm");

    // Libya 1711-1835 & 1912-1963 -> 1963-2026
    let lby3_ar = { Cyrenaica: "برقة", Fezzan: "فزان", Tripolitania: "طرابلس" };
    let lby3_feats = await hu.loadGeojsonFeats(path.join(hu.HB_SG, "worker_6_modern_evolution", "libya_three_provinces_1951_1963.geojson"), hb_union, 50.0);
    for (let i = 0; i < lby3_feats.length; i++) {
      let [pr, g] = lby3_feats[i];
      let nm = hu.cleanLatinDisplay(pr.name || "");
      let gb = await GeosFramework.buffer(g, 2.5, 16);
      let g_kar = gb ? await lib.repairGeom(gb) : g;
      hu.addInterval(store, `HB_LBY_KAR_${pad2(i)}`, { adm_level: 1, endonym: lby3_ar[nm] || nm, geom: g_kar, name: nm, source: meta.sources.libya_hist, t_end: uf_time.dateToTs(1835, 5, 26), t_start: uf_time.dateToTs(1711, 7, 29) });
      hu.addInterval(store, `HB_LBY_3P_${pad2(i)}`, { adm_level: 1, endonym: lby3_ar[nm] || nm, geom: g, name: nm, source: meta.sources.libya_hist, t_end: uf_time.dateToTs(1963, 4, 27), t_start: uf_time.dateToTs(1912, 10, 18) });
    }
    await emitLineageCountry("LBY", 1963, 2026, "hdx_codab");

    // Algeria 58 Wilayas
    let dza58_fixes = {
      "Ain-Defla": "Aïn Defla", "Ain-Temouchent": "Aïn Témouchent", Alger: "Algiers",
      Bechar: "Béchar", "Bordj Bou Arrer": "Bordj Bou Arreridj", Boumerdes: "Boumerdès",
      "El-Tarf": "El Tarf", Medea: "Médéa", Naama: "Naâma", Saida: "Saïda",
      Setif: "Sétif", "Sidi Bel Abbes": "Sidi Bel Abbès", "Souk-Ahras": "Souk Ahras", Tebessa: "Tébessa"
    };
    let dza58_feats = await hu.loadGeojsonFeats(path.join(hu.HB_SG, "worker_6_modern_evolution", "algeria_58_wilayas_2019_2025.geojson"), hb_union, 5.0);
    for (let i = 0; i < dza58_feats.length; i++) {
      let nm = hu.cleanLatinDisplay(dza58_feats[i][0].name || "");
      nm = dza58_fixes[nm] || nm;
      hu.addInterval(store, `HB_DZA58_${pad2(i)}`, {
        adm_level: 1, endonym: endo_res.resolveModernAdm1("DZA", nm), geom: dza58_feats[i][1],
        name: nm, source: meta.sources.algeria_58, t_end: null, t_start: uf_time.dateToTs(2019, 12, 11)
      });
    }

    // Iraq 19 Governorates
    let irq_norm = { "Al-Najaf": "An-Najaf", "Al-Qadissiya": "Al-Qadisiyah", Duhok: "Dohuk", Kerbala: "Karbala", Ninewa: "Ninawa", "Salah Al-Din": "Salah al-Din", "Thi Qar": "Dhi Qar", Wassit: "Wasit" };
    let irq19_feats = await hu.loadGeojsonFeats(path.join(hu.HB_SG, "worker_6_modern_evolution", "iraq_19_governorates_2014_2025.geojson"), hb_union, 5.0);
    for (let i = 0; i < irq19_feats.length; i++) {
      let [pr, g] = irq19_feats[i];
      let nm = hu.cleanLatinDisplay(pr.adm1_name || "");
      let ar = String(pr.adm1_name1 || "").trim();
      let disp = irq_norm[nm] || nm;
      hu.addInterval(store, `HB_IRQ19_${pad2(i)}`, {
        adm_level: 1, endonym: endo_res.resolveModernAdm1("IRQ", disp, ar), geom: g,
        name: disp, source: meta.sources.iraq_19, t_end: null, t_start: uf_time.dateToTs(2014, 3, 13)
      });
    }

    // Oman 1980-2026
    let by_omn = {};
    let omn_feats = await hu.loadGeojsonFeats(path.join(hu.HB_SG, "worker_6_modern_evolution", "ohm_yemen_gulf_arabia_1950_2025.geojson"), hb_union, 5.0);
    for (let i = 0; i < omn_feats.length; i++) {
      let [pr, g] = omn_feats[i];
      if (parseInt(pr.admin_level || 2, 10) !== 4) continue;
      let nm = hu.cleanLatinDisplay(pr.name || "");
      if (nm.toLowerCase().includes("neutral zone")) continue;
      let disp = (nm === "Al-Buraimi") ? "Al Buraymi" : nm;
      let ts0 = hu.parseDateTs(pr.start_date, 1980, false);
      let ts1 = hu.parseDateTs(pr.end_date, null, true);
      let nloc = String(pr.name_local || "").trim();
      if (!by_omn[disp]) by_omn[disp] = [];
      by_omn[disp].push([ts0, ts1, g, nloc]);
    }
    for (let nm of Object.keys(by_omn).sort()) {
      let items = by_omn[nm].slice().sort(function (a, b) { return a[0] - b[0]; });
      let endo = endo_res.resolveModernAdm1("OMN", nm, items[0][3]);
      let uid = `HB_OMN_A1_${slugUpper(nm)}`;
      for (let i = 0; i < items.length; i++) {
        hu.addInterval(store, uid, { adm_level: 1, endonym: endo, geom: items[i][2], name: nm, source: meta.sources.ohm_arabia, t_end: items[i][1], t_start: items[i][0] });
      }
    }

    // Israel 6 Districts
    let isr_gb = gb1.ISR || {};
    for (let nm of Object.keys(isr_gb).sort()) {
      let disp = (nm === "Haifa") ? "Haifa District" : ((nm === "Tel Aviv") ? "Tel Aviv District" : nm);
      hu.addInterval(store, `HB_ISR_A1_${slugUpper(disp)}`, {
        adm_level: 1, endonym: endo_res.resolveModernAdm1("ISR", disp), geom: isr_gb[nm], name: disp,
        source: meta.sources.geoboundaries_adm1, t_end: null, t_start: uf_time.dateToTs(1953, 1, 1)
      });
    }

    // Western Sahara
    let esh_provs = gb1.ESH || {};
    let berm_w = null;
    let berm_e = null;
    let berm_feats = await hu.loadGeojsonFeats(path.join(hu.HB_SG, "worker_6_modern_evolution", "western_sahara_berm_1950_2025.geojson"), hb_union, 50.0);
    for (let i = 0; i < berm_feats.length; i++) {
      let nl = String(berm_feats[i][0].name || "").toLowerCase();
      if (nl.includes("west of berm")) berm_w = berm_feats[i][1];
      else if (nl.includes("east of berm")) berm_e = berm_feats[i][1];
    }
    for (let nm of Object.keys(esh_provs).sort()) {
      let g = esh_provs[nm];
      let endo = endo_res.resolveModernAdm1("ESH", nm);
      let uid_base = `HB_ESH_${slugUpper(nm)}`;
      hu.addInterval(store, uid_base, { adm_level: 1, endonym: endo, geom: g, name: nm, source: meta.sources.western_sahara, t_end: uf_time.dateToTs(1976, 2, 27), t_start: uf_time.dateToTs(1958, 1, 10) });
      for (let [tag, zone_g] of [["West", berm_w], ["East", berm_e]]) {
        if (!zone_g || !(await GeosFramework.intersects(g, zone_g))) continue;
        let inter = await lib.clipGeom(g, zone_g);
        if (inter && (await lib.approxKm2(inter)) >= 25.0) {
          hu.addInterval(store, `${uid_base}_${tag.toUpperCase()}`, { adm_level: 1, endonym: endo, geom: inter, name: `${nm} (${tag} of Berm)`, source: meta.sources.western_sahara, t_end: null, t_start: uf_time.dateToTs(1976, 2, 27) });
        }
      }
    }
  };

  /**
   * Extracts modern ADM2 divisions across all attested HANDBOOK territories.
   * @alias handbook_modern_adm12.extractModernAdm2
   */
  let extractModernAdm2 = async function (arg0_store, arg1_hb_union, arg2_esh, arg3_meta, arg4_endo, arg5_gb1) {
    let store = arg0_store;
    let hb_union = arg1_hb_union;
    let esh_geom = arg2_esh;
    let meta = arg3_meta;
    let endo_res = arg4_endo;
    let gb1 = arg5_gb1 || {};
    let tbls = hu.getHandbookTables();

    let tun_pts = (endo_res.geonames_pts.TUN || []).filter(function (row) { return row[0] === "ADM2"; });
    let mar_clip = GeosFramework.makeBox(-20.0, 27.666667, 5.0, 40.0);
    let mar_drop_kws = ["aousserd", "boujdour", "es-semara", "es semara", "laayoune", "laâyoune", "oued ed-dahab", "dakhla"];
    let dubai_sectors = {
      Sector1: "Al Mamzar", Sector2: "Al Nahda First", Sector3: "Umm Al Sheif",
      Sector4: "Nad Al Hammar", Sector5: "Jebel Ali First", Sector6: "Wadi Al Safa 2",
      Sector7: "Al Awir Second", Sector8: "Al Ruwayyah First", Sector9: "Al Ashoosh"
    };
    let kwt_fixes = tbls.kwt_fixes;
    let egy_fixes = tbls.egy_fixes;
    let sdn_fixes = tbls.sdn_fixes;
    let yem_fixes = {
      "Kritar - Sirah": "Sirah (Crater)",
      "Sana'a City Outskirts - Hamdan": "Hamdan (Sana'a Outskirts)",
      "Sana'a City Outskirts - Sanhan wa Bani Bahlul": "Sanhan wa Bani Bahlul (Sana'a Outskirts)"
    };
    let arm_fixes = { Ashotck: "Ashotsk", Dilidjan: "Dilijan", Idjevan: "Ijevan" };

    let specs = [
      ["TUR", path.join(hu.HB_GB, "TUR_ADM2.geojson"), "shapeName", null, 1950, "geoboundaries_adm2"],
      ["IRN", path.join(hu.HB_GB, "IRN_ADM2.geojson"), "shapeName", null, 1956, "geoboundaries_adm2"],
      ["EGY", path.join(hu.HB_GB, "EGY_ADM2.geojson"), "shapeName", null, 2009, "geoboundaries_adm2"],
      ["YEM", path.join(hu.HB_GB, "YEM_ADM2.geojson"), "shapeName", null, 1990, "geoboundaries_adm2"],
      ["TUN", path.join(hu.HB_GB, "TUN_ADM2.geojson"), "shapeName", null, 1956, "geoboundaries_adm2"],
      ["ARE", path.join(hu.HB_SG, "worker_6_modern_evolution", "gadm41_ARE_2.geojson"), "NAME_2", "NL_NAME_2", 1971, "gadm_adm"],
      ["SDN", path.join(hu.HB_GB, "SDN_ADM2.geojson"), "shapeName", null, 1974, "geoboundaries_adm2"],
      ["BHR", path.join(hu.HB_SG, "worker_6_modern_evolution", "hdx_codab_bhr_adm2.geojson"), "adm2_name1", "adm2_name", 1971, "hdx_codab"],
      ["SAU", path.join(hu.HB_GB, "SAU_ADM2.geojson"), "shapeName", null, 1960, "geoboundaries_adm2"],
      ["KWT", path.join(hu.HB_GB, "KWT_ADM2.geojson"), "shapeName", null, 1961, "geoboundaries_adm2"],
      ["IRQ", path.join(hu.HB_SG, "worker_6_modern_evolution", "hdx_codab_irq_adm2.geojson"), "adm2_name", "adm2_name1", 1958, "hdx_codab"],
      ["AZE", path.join(hu.HB_SG, "worker_6_modern_evolution", "gadm41_AZE_2.geojson"), "NAME_2", null, 1991, "gadm_adm"],
      ["MAR", path.join(hu.HB_GB, "MAR_ADM2.geojson"), "shapeName", null, 1956, "geoboundaries_adm2"],
      ["GEO", path.join(hu.HB_GB, "GEO_ADM2.geojson"), "shapeName", null, 1991, "geoboundaries_adm2"],
      ["OMN", path.join(hu.HB_SG, "worker_6_modern_evolution", "hdx_codab_omn_adm2.geojson"), "adm2_name", "adm2_name1", 1970, "hdx_codab"],
      ["SYR", path.join(hu.HB_GB, "SYR_ADM2.geojson"), "shapeName", null, 1950, "geoboundaries_adm2"],
      ["MRT", path.join(hu.HB_GB, "MRT_ADM2.geojson"), "shapeName", null, 1975, "geoboundaries_adm2"],
      ["JOR", path.join(hu.HB_GB, "JOR_ADM2.geojson"), "shapeName", null, 1965, "geoboundaries_adm2"],
      ["ARM", path.join(hu.HB_GB, "ARM_ADM2.geojson"), "shapeName", null, 1991, "geoboundaries_adm2"],
      ["LBN", path.join(hu.HB_GB, "LBN_ADM2.geojson"), "shapeName", null, 1950, "geoboundaries_adm2"],
      ["PSE", path.join(hu.HB_GB, "PSE_ADM2.geojson"), "shapeName", null, 1995, "geoboundaries_adm2"],
      ["ISR", path.join(hu.HB_GB, "ISR_ADM2.geojson"), "shapeName", null, 1953, "geoboundaries_adm2"],
      ["CYP", path.join(hu.HB_GB, "CYP_ADM2.geojson"), "shapeName", null, 1960, "geoboundaries_adm2"]
    ];

    for (let si = 0; si < specs.length; si++) {
      let [iso, fp, nm_k, nat_k, start_yr, src_k] = specs[si];
      let src_cite = meta.sources[src_k];
      let ts_start_default = uf_time.dateToTs(start_yr, 1, 1);
      let adm1_items = Object.entries(gb1[iso] || {}).sort(function (a, b) { return a[0].localeCompare(b[0]); });
      let adm1_tree = (adm1_items.length > 0)
        ? GeosFramework.buildSpatialIndex(adm1_items.map(function (it) { return GeosFramework.bounds(it[1]); }))
        : null;
      let raw_by_name = {};
      let fac_items = [];
      let clip_g = (iso === "MRT") ? null : hb_union;
      let feats = await hu.loadGeojsonFeats(fp, clip_g, 0.2);

      for (let i = 0; i < feats.length; i++) {
        let [pr, g] = feats[i];
        let raw_nm = String(pr[nm_k] || "").replace(/\xa0/g, " ").trim();
        if (iso === "MAR") {
          if (mar_drop_kws.some(function (dk) { return raw_nm.toLowerCase().includes(dk); })) continue;
          g = await lib.clipGeom(g, mar_clip);
          if (!g) continue;
          if (esh_geom && (await GeosFramework.intersects(g, esh_geom))) g = await hu.safeDiff(g, esh_geom);
          if (!g || (await lib.approxKm2(g)) < 5.0) continue;
        }
        let extra_nat = nat_k ? String(pr[nat_k] || "").replace(/\xa0/g, " ").trim() : null;
        let grp_key = (iso === "ARE") ? String(pr.NAME_1 || "").trim() : "";
        if (!grp_key && adm1_tree) {
          let bb = GeosFramework.bounds(g);
          let best_p = "";
          let best_a = 0.0;
          if (bb) {
            let cands = adm1_tree.search(bb[0], bb[1], bb[2], bb[3]);
            for (let ci = 0; ci < cands.length; ci++) {
              let [p_nm, p_g] = adm1_items[cands[ci]];
              if (await GeosFramework.intersects(g, p_g)) {
                let inter = await GeosFramework.intersection(g, p_g);
                let ia = inter ? await GeosFramework.area(inter) : 0.0;
                if (ia > best_a) { best_a = ia; best_p = p_nm; }
              }
            }
          }
          grp_key = best_p ? cleanParentAdm1(best_p) : "";
        }

        let disp = "";
        if (iso === "TUN") {
          extra_nat = raw_nm;
          let lat_hit = null;
          for (let ti = 0; ti < tun_pts.length; ti++) {
            if (lib.pointInGeojson(tun_pts[ti][3], tun_pts[ti][4], g)) { lat_hit = tun_pts[ti][1]; break; }
          }
          if (!lat_hit && tun_pts.length > 0) {
            let rp = await GeosFramework.representativePoint(g);
            let best_d = Infinity;
            for (let ti = 0; ti < tun_pts.length; ti++) {
              let d = rp ? Math.hypot(rp[0] - tun_pts[ti][3], rp[1] - tun_pts[ti][4]) : Infinity;
              if (d < best_d) { best_d = d; lat_hit = tun_pts[ti][1]; }
            }
          }
          disp = hu.cleanLatinDisplay(lat_hit || raw_nm);
          disp = disp.replace(/^Delegation\s+(?:de|du|des)\s+/i, "").trim();
          disp = disp.replace(/^Delegation\s*d\s*['’]\s*/i, "").trim();
          disp = disp.replace(/^Mu['’]?tamadiyat\s+/i, "").trim().replace("Kef Quest", "Kef Ouest");
          if (disp && disp[0] >= "a" && disp[0] <= "z") disp = disp[0].toUpperCase() + disp.slice(1);
        } else if (iso === "MAR") {
          let ar_parts = raw_nm.match(/[\u0600-\u06FF\s]+/g);
          if (ar_parts) extra_nat = ar_parts.map(function (p) { return p.trim(); }).filter(Boolean).join(" ");
          disp = hu.cleanLatinDisplay(raw_nm).replace(/^Province\s+d[e']\s*/i, "").replace(/^Préfecture\s+d[e']\s*/i, "").trim();
          disp = disp.replace("Prefecture de ", "Prefecture of ").replace("Tangier - Assilah", "Tangier-Assilah");
        } else if (iso === "ARE") {
          let em_raw = String(pr.NAME_1 || "").trim();
          if (dubai_sectors[raw_nm] && em_raw === "Dubai") disp = dubai_sectors[raw_nm];
          else if (raw_nm === "NA") disp = (em_raw === "Sharjah") ? "Sharjah Central (Al Batayih)" : (em_raw.includes("Ras") ? "Ras Al Khaimah Interior" : "Interior");
          else if (raw_nm === "Airport") disp = (em_raw === "Sharjah") ? "Sharjah Airport" : (em_raw.includes("Ras") ? "Ras Al Khaimah Airport" : `${em_raw} Airport`);
          else if (raw_nm === "North") disp = (em_raw === "Fujairah") ? "Northern Fujairah" : (em_raw.includes("Ras") ? "Northern Ras Al Khaimah" : `Northern ${em_raw}`);
          else if (raw_nm === "South") disp = (em_raw === "Fujairah") ? "Southern Fujairah" : (em_raw.includes("Ras") ? "Southern Ras Al Khaimah" : `Southern ${em_raw}`);
          else if (raw_nm === "Central") disp = (em_raw === "Fujairah") ? "Fujairah Central" : `${em_raw} Central`;
          else if (raw_nm === "AjmanCental") disp = "Ajman Central";
          else if (raw_nm === "RAKCity") disp = "Ras Al Khaimah City";
          else if (raw_nm === "Ummal-Quwain" || raw_nm === "Ummal-Qaywayn") disp = "Umm al-Qaywayn";
          else disp = hu.cleanLatinDisplay(raw_nm);
        } else if (iso === "KWT") {
          disp = kwt_fixes[raw_nm] || hu.cleanLatinDisplay(raw_nm.replace(/Suwaikh/g, "Shuwaikh").replace(/Industrail/g, "Industrial"));
        } else if (iso === "EGY") {
          if (raw_nm.toLowerCase().includes("zemam")) {
            let gov_s = grp_key.replace(/\s+Governorate$/i, "").trim() || "Eastern";
            disp = `${gov_s} Desert (Khareg al-Zimam)`;
          } else {
            disp = egy_fixes[raw_nm] || egy_fixes[hu.cleanLatinDisplay(raw_nm)] || hu.cleanLatinDisplay(raw_nm);
            disp = disp.replace(/\s+police\s+station$/i, "").trim();
          }
        } else if (iso === "ARM") {
          disp = hu.cleanLatinDisplay(raw_nm);
          disp = arm_fixes[disp] || disp;
        } else if (iso === "MRT") {
          disp = hu.cleanLatinDisplay(raw_nm).replace(/^Moughataa\s+(?:de|du|des)\s+/i, "").replace(/^Moughataa\s+d['’]\s*/i, "").trim();
          if (disp === "Enneama") disp = "Enneama (Néma)";
        } else if (iso === "IRN") {
          let irn_fixes = { Kahlkhal: "Khalkhal", Sahreza: "Shahreza" };
          disp = hu.cleanLatinDisplay(raw_nm);
          disp = irn_fixes[disp] || disp;
          if (disp === "Paveh" && grp_key === "Tehran") disp = "Pardis";
        } else if (iso === "DZA") {
          disp = hu.cleanLatinDisplay(raw_nm);
          if (disp === "Tamanghasset" && grp_key === "Oran") { disp = "Oran"; extra_nat = "وهران"; }
        } else if (iso === "SDN") {
          disp = hu.cleanLatinDisplay(raw_nm).replace("PCA area", "PCA Area");
          disp = sdn_fixes[disp] || disp;
          if (disp === "Merwoe") disp = "Merowe";
          else if (disp === "Reifi Kassla") disp = "Reifi Kassala";
        } else if (iso === "YEM") {
          disp = hu.cleanLatinDisplay(raw_nm);
          disp = yem_fixes[disp] || disp;
        } else if (iso === "TUR") {
          disp = hu.cleanLatinDisplay(raw_nm).replace(/\s+District$/i, "").trim();
          let m_trk = disp.match(/^(.*?)\s*(?:\(\s*merkez(?:\s+il[çc]e(?:si)?)?\s*\)|\bmerkezi?\b)$/i);
          if (m_trk && m_trk[1].trim()) disp = `${m_trk[1].trim()} Merkez`;
        } else {
          disp = hu.cleanLatinDisplay(raw_nm);
        }

        if (!disp) continue;
        if (hu.NON_ADMIN_FACILITY_RE.test(disp)) fac_items.push([disp, g, grp_key]);
        else {
          if (!raw_by_name[disp]) raw_by_name[disp] = [];
          raw_by_name[disp].push([g, extra_nat, grp_key]);
        }
      }

      let by_name = {};
      for (let [disp, items] of Object.entries(raw_by_name)) {
        let parents = new Set(items.map(function (it) { return it[2]; }).filter(Boolean));
        if (items.length > 1 && parents.size >= 2) {
          let pts = [];
          for (let i = 0; i < items.length; i++) pts.push((await GeosFramework.representativePoint(items[i][0])) || [0, 0]);
          let max_d = 0.0;
          for (let a = 0; a < pts.length; a++) {
            for (let b = a + 1; b < pts.length; b++) {
              max_d = Math.max(max_d, Math.hypot(pts[a][0] - pts[b][0], pts[a][1] - pts[b][1]));
            }
          }
          if (iso === "TUR" || max_d > 0.45) {
            for (let i = 0; i < items.length; i++) {
              let [g, ext, grp] = items[i];
              let lbl = (grp && !disp.toLowerCase().includes(grp.toLowerCase())) ? `${disp} (${grp})` : disp;
              if (!by_name[lbl]) by_name[lbl] = [];
              by_name[lbl].push([g, ext, grp]);
            }
            continue;
          }
        }
        if (iso === "EGY" && items.length === 2 && parents.size <= 1) {
          let a0 = await GeosFramework.area(items[0][0]);
          let a1 = await GeosFramework.area(items[1][0]);
          let p0 = (await GeosFramework.representativePoint(items[0][0])) || [0, 0];
          let p1 = (await GeosFramework.representativePoint(items[1][0])) || [0, 0];
          let dist = Math.hypot(p0[0] - p1[0], p0[1] - p1[1]);
          if (dist < 0.45 && Math.min(a0, a1) < 0.005 && Math.max(a0, a1)/Math.max(Math.min(a0, a1), 1e-9) >= 2.2) {
            let idx_small = (a0 < a1) ? 0 : 1;
            for (let k_idx = 0; k_idx < items.length; k_idx++) {
              let suffix = (k_idx === idx_small) ? "Qism" : "Markaz";
              let lbl = `${disp} (${suffix})`;
              if (!by_name[lbl]) by_name[lbl] = [];
              by_name[lbl].push(items[k_idx]);
            }
            continue;
          }
        }
        if (!by_name[disp]) by_name[disp] = [];
        by_name[disp] = by_name[disp].concat(items);
      }

      if (fac_items.length > 0 && Object.keys(by_name).length > 0) {
        let civil_geoms = {};
        for (let [disp, items] of Object.entries(by_name)) {
          civil_geoms[disp] = [await hu.uUnion(items.map(function (x) { return x[0]; })), items[0][2]];
        }
        let pending = fac_items;
        for (let pass_n = 0; pass_n < 6 && pending.length > 0; pass_n++) {
          let next_pending = [];
          let merged_any = false;
          for (let fi = 0; fi < pending.length; fi++) {
            let [f_disp, f_g, f_grp] = pending[fi];
            let fb = GeosFramework.bounds(f_g);
            let best_disp = null;
            let best_blen = 0.0;
            for (let [c_disp, [c_g, c_grp]] of Object.entries(civil_geoms)) {
              if (!c_g || (f_grp && c_grp && f_grp !== c_grp)) continue;
              let cb = GeosFramework.bounds(c_g);
              if (!fb || !cb || fb[2] + 1e-4 < cb[0] || fb[0] - 1e-4 > cb[2] || fb[3] + 1e-4 < cb[1] || fb[1] - 1e-4 > cb[3]) continue;
              if (!(await GeosFramework.intersects(f_g, c_g))) continue;
              let blen = await sharedBoundaryLength(f_g, c_g);
              if (blen > best_blen) { best_blen = blen; best_disp = c_disp; }
            }
            if (best_disp && best_blen > 0.0) {
              by_name[best_disp].push([f_g, null, f_grp]);
              let [c_old, c_grp_old] = civil_geoms[best_disp];
              civil_geoms[best_disp] = [await hu.uUnion([c_old, f_g]), c_grp_old];
              merged_any = true;
            } else {
              next_pending.push([f_disp, f_g, f_grp]);
            }
          }
          pending = next_pending;
          if (!merged_any) break;
        }
        for (let fi = 0; fi < pending.length; fi++) {
          let [, f_g, f_grp] = pending[fi];
          let fb = GeosFramework.bounds(f_g);
          let best_disp = null;
          let best_dist = 0.005;
          for (let [c_disp, [c_g, c_grp]] of Object.entries(civil_geoms)) {
            if (!c_g || (f_grp && c_grp && f_grp !== c_grp)) continue;
            let cb = GeosFramework.bounds(c_g);
            if (!fb || !cb || fb[2] + 0.006 < cb[0] || fb[0] - 0.006 > cb[2] || fb[3] + 0.006 < cb[1] || fb[1] - 0.006 > cb[3]) continue;
            let d = await GeosFramework.distance(f_g, c_g);
            if (d < best_dist) { best_dist = d; best_disp = c_disp; }
          }
          if (best_disp) {
            by_name[best_disp].push([f_g, null, f_grp]);
            let [c_old, c_grp_old] = civil_geoms[best_disp];
            civil_geoms[best_disp] = [await hu.uUnion([c_old, f_g]), c_grp_old];
          }
        }
      }

      let sorted_disp = Object.keys(by_name).sort();
      for (let idx = 0; idx < sorted_disp.length; idx++) {
        let disp = sorted_disp[idx];
        let items = by_name[disp];
        let ug = await hu.uUnion(items.map(function (x) { return x[0]; }));
        if (!ug) continue;
        let extra_rec = items.find(function (x) { return Boolean(x[1]); });
        let endo = endo_res.resolveModernAdm2(iso, disp, ug, extra_rec ? extra_rec[1] : null);
        let ts_start = (iso === "ISR" && disp.toLowerCase() === "golan") ? uf_time.dateToTs(1981, 12, 14) : ts_start_default;
        hu.addInterval(store, `HB_${iso}_A2_${pad4(idx)}`, {
          adm_level: 2, endonym: endo, geom: ug, name: disp, source: src_cite, t_end: null, t_start: ts_start
        }, { allow_remote_polity: hu.REMOTE_ISLAND_RE.test(disp), is_island: hu.ISLAND_RE.test(disp) });
      }

      if (iso === "EGY" && adm1_items.length > 0 && Object.keys(by_name).length > 0) {
        let vals_u = [];
        for (let its of Object.values(by_name)) vals_u.push(await hu.uUnion(its.map(function (x) { return x[0]; })));
        let egy_a2_u = await hu.uUnion(vals_u);
        let idx_er = 0;
        for (let i = 0; i < adm1_items.length; i++) {
          let [gov_nm, gov_g] = adm1_items[i];
          let rem_g = egy_a2_u ? await hu.safeDiff(gov_g, egy_a2_u) : await lib.repairGeom(gov_g);
          if (!rem_g || (await lib.approxKm2(rem_g)) < 100.0) continue;
          let gov_s = gov_nm.replace(/\s+Governorate$/i, "").trim() || gov_nm;
          let rem_nm = `${gov_s} Desert Remainder (Khareg al-Zimam)`;
          hu.addInterval(store, `HB_EGY_A2_REM_${pad2(idx_er)}`, { adm_level: 2, endonym: rem_nm, geom: rem_g, name: rem_nm, source: src_cite, t_end: null, t_start: ts_start_default });
          idx_er++;
        }
      }
    }

    // Egypt 1952..2009 Marakiz & Qisms (Zenodo 13789329 EGY_SEC)
    let p_egy_sec = path.join(hu.HB_CC, "scraped_v2", "zen13789329_egy_sec.shp");
    let sec_items = await hu.loadEgyptUtmShp(p_egy_sec, null, 0.2);
    let sec_seen = {};
    let sec_geoms = [];
    let ts_egy52 = uf_time.dateToTs(1952, 7, 23);
    let ts_egy09 = uf_time.dateToTs(2009, 1, 1);
    for (let idx = 0; idx < sec_items.length; idx++) {
      let [pr, g] = sec_items[idx];
      let disp = hu.cleanLatinDisplay(String(pr.SEC_E_NAM || pr.ENAME || pr.NAME || "").trim());
      if (!disp || disp.toLowerCase().includes("zemam")) continue;
      let gov_en = hu.cleanLatinDisplay(String(pr.GOV_E_NAME || ""));
      let dk = disp.toLowerCase();
      sec_seen[dk] = (sec_seen[dk] || 0) + 1;
      if (sec_seen[dk] > 1 && gov_en) disp = `${disp} (${gov_en})`;
      let endo = String(pr.SEC_NAME || "").trim() || endo_res.resolveModernAdm2("EGY", disp, g);
      sec_geoms.push(g);
      hu.addInterval(store, `HB_EGY_SEC_${pad4(idx)}`, {
        adm_level: 2, endonym: endo, geom: g, name: disp,
        source: meta.sources.egypt_1996_zenodo, t_end: ts_egy09, t_start: ts_egy52
      });
    }

    let egy_adm1_list = Object.entries(gb1.EGY || {}).sort(function (a, b) { return a[0].localeCompare(b[0]); });
    if (egy_adm1_list.length > 0 && sec_geoms.length > 0) {
      let sec_union = await hu.uUnion(sec_geoms);
      let idx_fr = 0;
      let idx_des = 0;
      let frontier_keys = ["new valley", "red sea", "matrouh", "north sinai", "south sinai"];
      for (let i = 0; i < egy_adm1_list.length; i++) {
        let [gov_nm, gov_g] = egy_adm1_list[i];
        let rem_s = sec_union ? await hu.safeDiff(gov_g, sec_union) : await lib.repairGeom(gov_g);
        if (!rem_s || (await lib.approxKm2(rem_s)) < 100.0) continue;
        let gov_s = gov_nm.replace(/\s+Governorate$/i, "").trim() || gov_nm;
        let rem_ratio = (await GeosFramework.area(rem_s))/Math.max(await GeosFramework.area(gov_g), 1e-9);
        if (frontier_keys.some(function (fk) { return gov_nm.toLowerCase().includes(fk); }) && rem_ratio >= 0.85) {
          hu.addInterval(store, `HB_EGY_SEC_FR_${pad2(idx_fr)}`, {
            adm_level: 2, endonym: endo_res.resolveModernAdm1("EGY", gov_nm), geom: rem_s,
            name: `${gov_s} (Frontier)`, source: meta.sources.egypt_hist, t_end: ts_egy09, t_start: ts_egy52
          });
          idx_fr++;
        } else {
          let des_nm = `${gov_s} Desert (Khareg al-Zimam)`;
          hu.addInterval(store, `HB_EGY_SEC_DES_${pad2(idx_des)}`, {
            adm_level: 2, endonym: des_nm, geom: rem_s,
            name: des_nm, source: meta.sources.egypt_1996_zenodo, t_end: ts_egy09, t_start: ts_egy52
          });
          idx_des++;
        }
      }
    }
  };

  let handbook_modern_adm12 = {
    extractModernAdm1Lineage: extractModernAdm1Lineage,
    extractModernAdm2: extractModernAdm2,
    loadModernAdm1Base: loadModernAdm1Base,
    sharedBoundaryLength: sharedBoundaryLength
  };

  if (typeof global !== "undefined") global.handbook_modern_adm12 = handbook_modern_adm12;
  if (typeof module !== "undefined" && module.exports) module.exports = handbook_modern_adm12;
}
