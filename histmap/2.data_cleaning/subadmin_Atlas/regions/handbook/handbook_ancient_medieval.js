//Import modules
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

  let slugUpper = function (arg0_text) {
    //Return statement
    return String(arg0_text || "").replace(/[^A-Za-z0-9]+/g, "_").toUpperCase();
  };

  /**
   * Extracts Lower and Upper Egypt Pharaonic/Ptolemaic/Roman Nomes (-3149..307 CE).
   * @alias handbook_ancient_medieval.extractEgyptNomes
   */
  let extractEgyptNomes = async function (arg0_store, arg1_hb_union, arg2_meta) {
    let store = arg0_store;
    let hb_union = arg1_hb_union;
    let meta = arg2_meta;
    let src_cite = meta.sources.egypt_nomes;
    let egypt_trans = hu.getHandbookTables().egypt_trans;

    let getNomeEndo = function (arg0_nm) {
      let nl = arg0_nm.toLowerCase();
      for (let [k, v] of Object.entries(egypt_trans)) {
        if (nl.includes(k)) return v.replace(/\s*\([^)]*\)$/, "").trim();
      }
      //Return statement
      return arg0_nm;
    };

    let ts_start = uf_time.dateToTs(-3149, 1, 1);
    let ts_ach = uf_time.dateToTs(-525, 1, 1);
    let ts_end = uf_time.dateToTs(307, 1, 1);
    let nome_lat_fixes = { "A-bt": "Per-Atum", "A-ment": "Wa-imnty" };

    for (let [pid, drop_kws] of [["egypt_lower_nomes", []], ["egypt_upper_nomes", ["faiyum"]]]) {
      let feats = await hu.loadGeojsonFeats(path.join(hu.HB_PLATES, pid, `${pid}.geojson`), hb_union, 1.0);
      for (let i = 0; i < feats.length; i++) {
        let [pr, g] = feats[i];
        let raw_nm = String(pr.name || "").trim();
        for (let [kf, vf] of Object.entries(nome_lat_fixes)) raw_nm = raw_nm.split(kf).join(vf);
        raw_nm = raw_nm.replace(/\s*\/\s*/g, "; ");
        let nm = hu.cleanLatinDisplay(raw_nm);
        if (!nm || drop_kws.some(function (dk) { return nm.toLowerCase().includes(dk); })) continue;
        let uid = `HB_EGY_NOME_${pid.slice(-11)}_${pad2(i)}`;
        let endo = getNomeEndo(nm);
        hu.addInterval(store, uid, { adm_level: 1, endonym: endo, geom: g, name: nm, source: src_cite, t_end: ts_ach, t_start: ts_start });
        hu.addInterval(store, uid, { adm_level: 2, endonym: endo, geom: g, name: nm, source: src_cite, t_end: ts_end, t_start: ts_ach });
      }
    }
  };

  /**
   * Extracts Achaemenid Persian Satrapies (-549..-312) and Seleucid Satrapies (-312..-64).
   * @alias handbook_ancient_medieval.extractAchaemenidAndSeleucid
   */
  let extractAchaemenidAndSeleucid = async function (arg0_store, arg1_hb_union, arg2_meta, arg3_crk) {
    let store = arg0_store;
    let hb_union = arg1_hb_union;
    let meta = arg2_meta;
    let crk_map = arg3_crk || {};
    let achaem_endo = hu.getHandbookTables().achaem_endo;

    let sat_p = path.join(hu.HB_SG, "worker_1_ancient", "tufts_kiepert_achaemenid_persian_satrapies_mena.geojson");
    let by_name = {};
    let skip_ach = new Set(["arabia", "greece", "epirus", "macedonia", "chorasmia"]);
    let ach_feats = await hu.loadGeojsonFeats(sat_p, hb_union, 50.0);
    for (let i = 0; i < ach_feats.length; i++) {
      let [pr, g] = ach_feats[i];
      if (String(pr.Persia_satrapy || "").toLowerCase() === "false") continue;
      let nm = hu.cleanLatinDisplay(pr.Name || "");
      if (!nm || skip_ach.has(nm.toLowerCase())) continue;
      if (nm === "Capadocia") nm = "Cappadocia";
      if (!by_name[nm]) by_name[nm] = [];
      by_name[nm].push(g);
    }

    let src_ach = meta.sources.achaemenid_kiepert;
    let t0_ach = uf_time.dateToTs(-549, 1, 1);
    let t1_ach = uf_time.dateToTs(-312, 1, 1);
    for (let nm of Object.keys(by_name).sort()) {
      let ug = await hu.uUnion(by_name[nm]);
      if (!ug) continue;
      let nl = nm.toLowerCase();
      hu.addInterval(store, `HB_ACH_${slugUpper(nm)}`, {
        adm_level: 1, endonym: achaem_endo[nl] || nm, geom: ug,
        name: `${nm} (Achaemenid Satrapy)`, source: src_ach, t_end: t1_ach, t_start: t0_ach
      }, { cross_region_key: crk_map[nl] || null, is_island: hu.ISLAND_RE.test(nm) });
    }

    let sel_keep = new Set([
      "caria", "cibira (cibyratis)", "lycia", "seleucid phrygia and pamphylia",
      "seleucid cilicia", "seleucid syria (seleucis)", "coele-syria and phoenicia",
      "judea", "seleucid mesopotamia, commagene and media", "susiana", "elymais",
      "persis", "carmania", "media atropatene", "caspiane",
      "kingdom of greater armenia and sophene", "ptolemaic cyprus"
    ]);
    let sel_endo = meta.historical_endonyms.seleucid_greek || {};
    let src_sel = meta.sources.seleucid_plate;
    let t0_sel = uf_time.dateToTs(-312, 1, 1);
    let t1_sel = uf_time.dateToTs(-64, 1, 1);
    let sel_feats = await hu.loadGeojsonFeats(path.join(hu.HB_PLATES, "seleucid_200bc", "seleucid_200bc.geojson"), hb_union, 50.0);
    for (let i = 0; i < sel_feats.length; i++) {
      let [pr, g] = sel_feats[i];
      let nm = hu.cleanLatinDisplay(pr.name || "");
      if (!sel_keep.has(nm.toLowerCase())) continue;
      let endo = sel_endo[nm.replace(/ and /g, " & ")] || sel_endo[nm] || nm;
      hu.addInterval(store, `HB_SEL_${pad2(i)}`, {
        adm_level: 1, endonym: endo, geom: g, name: nm, source: src_sel, t_end: t1_sel, t_start: t0_sel
      }, { is_island: hu.ISLAND_RE.test(nm) });
    }
  };

  /**
   * Extracts Roman and Early Byzantine provinces (-64..637 CE) and Byzantine Themes (780..1337 CE).
   * @alias handbook_ancient_medieval.extractRomanAndByzantine
   */
  let extractRomanAndByzantine = async function (arg0_store, arg1_hb_union, arg2_meta, arg3_crk, arg4_gb1) {
    let store = arg0_store;
    let hb_union = arg1_hb_union;
    let meta = arg2_meta;
    let crk_map = arg3_crk || {};
    let gb1 = arg4_gb1 || {};
    let tbls = hu.getHandbookTables();
    let tur_union = await hu.uUnion(Object.values(gb1.TUR || {}));

    // 1. OHM dated Roman provinces
    let ohm_p = path.join(hu.HB_SG, "worker_2_classical", "ohm_mena_roman_provinces_bc146_ce637.geojson");
    let src_ohm = meta.sources.roman_ohm;
    let latin_rom = tbls.latin_rom;
    let greek_rom = tbls.greek_rom;
    let drop_ohm_rom = new Set(["inebu-hedj", "khepesh", "byzantine crete (297–824)", "byzantine crete (297-824)", "mauretania tingitana"]);
    let by_ohm_name = {};
    let split_ts = uf_time.dateToTs(395, 1, 1);

    let ohm_feats = await hu.loadGeojsonFeats(ohm_p, hb_union, 50.0);
    for (let i = 0; i < ohm_feats.length; i++) {
      let [pr, g] = ohm_feats[i];
      let nm = hu.cleanLatinDisplay(pr.name || "");
      let nl = nm.toLowerCase();
      if (!nm || drop_ohm_rom.has(nl)) continue;
      if (nl.includes("crete") && !nl.includes("cyrenaica")) continue;
      let ts0 = hu.parseDateTs(pr.start_date, 1, false);
      let ts1 = hu.parseDateTs(pr.end_date, 637, true);
      if (ts0 === null || ts1 === null || ts1 <= ts0) continue;
      let norm_nm = nm;
      if (nl.includes("crete and cyrenaica")) norm_nm = "Cyrenaica (Creta et Cyrene)";
      else if (nl === "provincia mauretania tingitania") norm_nm = "Mauretania Tingitana";
      if (!by_ohm_name[norm_nm]) by_ohm_name[norm_nm] = [];
      by_ohm_name[norm_nm].push([ts0, ts1, g, norm_nm.toLowerCase(), split_ts]);
    }

    for (let nm of Object.keys(by_ohm_name).sort()) {
      let uid = `HB_ROM_OHM_${slugUpper(nm)}`;
      let crk = crk_map[nm.toLowerCase()] || (nm.toLowerCase().includes("cyrenaica") ? crk_map["province of crete and cyrenaica"] : null);
      let items = by_ohm_name[nm].slice().sort(function (a, b) { return a[0] - b[0]; });
      for (let i = 0; i < items.length; i++) {
        let [ts0, ts1, g, nl, sp_ts] = items[i];
        let lat_endo = latin_rom[nl] || nm;
        if (ts0 < sp_ts && sp_ts < ts1) {
          hu.addInterval(store, uid, { adm_level: 1, endonym: lat_endo, geom: g, name: nm, source: src_ohm, t_end: sp_ts, t_start: ts0 }, { cross_region_key: crk });
          hu.addInterval(store, uid, { adm_level: 1, endonym: greek_rom[nl] || lat_endo, geom: g, name: nm, source: src_ohm, t_end: ts1, t_start: sp_ts }, { cross_region_key: crk });
        } else {
          let endo = (ts0 >= sp_ts) ? (greek_rom[nl] || lat_endo) : lat_endo;
          hu.addInterval(store, uid, { adm_level: 1, endonym: endo, geom: g, name: nm, source: src_ohm, t_end: ts1, t_start: ts0 }, { cross_region_key: crk });
        }
      }
    }

    // 2. Barrington Map 100
    let bar_p = path.join(hu.HB_SG, "worker_2_classical", "barrington_map100_roman_provinces_ce117.geojson");
    let anat_cyp = new Set(["asia", "bithynia et pontus", "galatia et cappadocia", "lycia et pamphylia", "cilicia", "cyprus"]);
    let bar_grp = {};
    let bar_feats = await hu.loadGeojsonFeats(bar_p, hb_union, 50.0);
    for (let i = 0; i < bar_feats.length; i++) {
      let [pr, g] = bar_feats[i];
      let nm = hu.cleanLatinDisplay(pr.Roman_Province || "");
      if (anat_cyp.has(nm.toLowerCase())) {
        if (!bar_grp[nm]) bar_grp[nm] = [];
        bar_grp[nm].push(g);
      }
    }
    let t0_bar = uf_time.dateToTs(-27, 1, 1);
    let t1_bar = uf_time.dateToTs(293, 1, 1);
    for (let nm of Object.keys(bar_grp).sort()) {
      let ug = await hu.uUnion(bar_grp[nm]);
      if (ug) {
        hu.addInterval(store, `HB_ROM_BAR_${slugUpper(nm)}`, {
          adm_level: 1, endonym: `Provincia ${nm}`, geom: ug, name: nm,
          source: meta.sources.roman_barrington, t_end: t1_bar, t_start: t0_bar
        }, { is_island: hu.ISLAND_RE.test(nm) });
      }
    }

    // 3. Late Roman Dioceses & Provincial Divisions
    let dioc_p = path.join(hu.HB_SG, "worker_2_classical", "awmc_notitia_dignitatum_dioceses_ce400.geojson");
    let dioc_endo = meta.historical_endonyms.notitia_dioceses || {};
    let t0_nd = uf_time.dateToTs(293, 1, 1);
    let t1_nd = uf_time.dateToTs(637, 1, 1);
    let dioc_keep = new Set(["thraciae", "asiana", "pontica", "oriens", "aegyptus", "africa", "macedonia"]);
    let dioc_feats = await hu.loadGeojsonFeats(dioc_p, hb_union, 50.0);
    for (let i = 0; i < dioc_feats.length; i++) {
      let [pr, g] = dioc_feats[i];
      let nm_raw = hu.cleanLatinDisplay(pr.Name || "");
      if (!dioc_keep.has(nm_raw.toLowerCase())) continue;
      let nm_disp = (nm_raw.toLowerCase() === "thraciae") ? "Diocese of Thracia" : `Diocese of ${nm_raw}`;
      hu.addInterval(store, `HB_ROM_DIOC_${slugUpper(nm_raw)}`, {
        adm_level: 1, endonym: dioc_endo[nm_disp] || nm_disp, geom: g, name: nm_disp,
        source: meta.sources.notitia_dignitatum, t_end: t1_nd, t_start: t0_nd
      }, { is_island: hu.ISLAND_RE.test(nm_raw) });
    }

    let d303_keep = new Set([
      "thebais", "libya inferior", "libya superior", "tripolitana", "aegyptus iovia",
      "aegyptus herculia", "byzacena", "cyprus", "caria", "lycia et pamphylia", "isauria",
      "asia", "lydia", "pisidia", "phrygia i", "phrygia ii", "cilicia", "galatia",
      "cappadocia", "bithynia", "paphlagonia", "diospontus", "pontus polemoniacus",
      "armenia minor", "hellespontus"
    ]);
    let d303_feats = await hu.loadGeojsonFeats(path.join(hu.HB_SG, "worker_2_classical", "darmc_roman_provinces_ce303_324.geojson"), hb_union, 50.0);
    let d303_grp = {};
    let titleCase = function (s) {
      return s.toLowerCase().replace(/(^|\s)([a-z])/g, function (_m, p1, p2) { return p1 + p2.toUpperCase(); });
    };
    for (let i = 0; i < d303_feats.length; i++) {
      let [pr, g] = d303_feats[i];
      let nm = titleCase(hu.cleanLatinDisplay(pr.PROV_NAME || "").replace(/\s+/g, " ").trim());
      nm = nm.replace(/\bEt\b/g, "et").replace(/\bIi\b/g, "II");
      if (d303_keep.has(nm.toLowerCase())) {
        if (!d303_grp[nm]) d303_grp[nm] = [];
        d303_grp[nm].push(g);
      }
    }
    let t0_303 = uf_time.dateToTs(293, 1, 1);
    let t1_303 = uf_time.dateToTs(395, 1, 1);
    let t0_307 = uf_time.dateToTs(307, 1, 1);
    let egy_d_kws = ["thebais", "aegyptus", "aigyptos", "arcadia", "arkadia", "augoustamnike", "augustamnica"];
    for (let nm of Object.keys(d303_grp).sort()) {
      let ug = await hu.uUnion(d303_grp[nm]);
      if (ug) {
        let nl = nm.toLowerCase();
        let t0_use = egy_d_kws.some(function (k) { return nl.includes(k); }) ? t0_307 : t0_303;
        hu.addInterval(store, `HB_ROM_D303_${slugUpper(nm)}`, {
          adm_level: 2, endonym: `Provincia ${nm}`, geom: ug, name: nm,
          source: meta.sources.roman_darmc, t_end: t1_303, t_start: t0_use
        }, { is_island: hu.ISLAND_RE.test(nm) });
      }
    }

    let d500_greek = tbls.d500_greek;
    let d500_feats = await hu.loadGeojsonFeats(path.join(hu.HB_SG, "worker_2_classical", "darmc_roman_provinces_ce500.geojson"), hb_union, 50.0);
    let d500_grp = {};
    for (let i = 0; i < d500_feats.length; i++) {
      let [pr, g] = d500_feats[i];
      let nm = titleCase(hu.cleanLatinDisplay(pr.PROV_NAME || "").replace(/\s+/g, " ").trim());
      if (d500_greek[nm.toLowerCase()] !== undefined) {
        if (!d500_grp[nm]) d500_grp[nm] = [];
        d500_grp[nm].push(g);
      }
    }
    let t0_500 = uf_time.dateToTs(395, 1, 1);
    let t1_500 = uf_time.dateToTs(637, 1, 1);
    for (let nm of Object.keys(d500_grp).sort()) {
      let ug = await hu.uUnion(d500_grp[nm]);
      if (ug) {
        hu.addInterval(store, `HB_BYZ_D500_${slugUpper(nm)}`, {
          adm_level: 2, endonym: d500_greek[nm.toLowerCase()] || nm, geom: ug, name: nm,
          source: meta.sources.roman_darmc, t_end: t1_500, t_start: t0_500
        }, { is_island: hu.ISLAND_RE.test(nm) });
      }
    }

    let nd_oriens_africa = new Set([
      "syria", "syria salutaris", "euphratensis", "phoenice", "phoenice libanensis",
      "palaestina", "palaestina salutaris", "palaestina secunda", "arabia", "osroene",
      "mesopotamia", "isauria", "cilicia", "cilicia secunda", "cyprus",
      "africa", "byzacena", "numidia", "tripolitana", "mauretania sitifensis",
      "mauretania caesariensis", "haemimontus", "rhodope", "europa", "thracia"
    ]);
    let nd_feats = await hu.loadGeojsonFeats(path.join(hu.HB_SG, "worker_2_classical", "awmc_notitia_dignitatum_provinces_ce400.geojson"), hb_union, 50.0);
    let nd_grp = {};
    for (let i = 0; i < nd_feats.length; i++) {
      let [pr, g] = nd_feats[i];
      let nm = hu.cleanLatinDisplay(pr.Name || "").replace(/\s+/g, " ").trim();
      if (nd_oriens_africa.has(nm.toLowerCase())) {
        if (!nd_grp[nm]) nd_grp[nm] = [];
        nd_grp[nm].push(g);
      }
    }
    for (let nm of Object.keys(nd_grp).sort()) {
      let ug = await hu.uUnion(nd_grp[nm]);
      if (ug) {
        hu.addInterval(store, `HB_ROM_ND_${slugUpper(nm)}`, {
          adm_level: 2, endonym: `Provincia ${nm}`, geom: ug, name: nm,
          source: meta.sources.notitia_dignitatum, t_end: t1_500, t_start: t0_303
        }, { is_island: hu.ISLAND_RE.test(nm) });
      }
    }

    // 4. Byzantine Themes 780 & 1025
    let src_byz = meta.sources.byzantine_themes;
    let t0_780 = uf_time.dateToTs(780, 1, 1);
    let t1_780 = uf_time.dateToTs(976, 1, 1);
    let p780_feats = await hu.loadGeojsonFeats(path.join(hu.HB_PLATES, "byzantine_anatolia_780", "byzantine_anatolia_780.geojson"), hb_union, 50.0);
    for (let i = 0; i < p780_feats.length; i++) {
      let [pr, g] = p780_feats[i];
      let nm = hu.cleanLatinDisplay(pr.name || "");
      let nl = nm.toLowerCase();
      if (!nm || nl.includes("abasgia") || nl.includes("macedonia")) continue;
      if (nl.includes("thrace") && tur_union) {
        g = await lib.clipGeom(g, tur_union);
        if (!g || (await lib.approxKm2(g)) < 50.0) continue;
      }
      hu.addInterval(store, `HB_BYZ780_${pad2(i)}`, {
        adm_level: 1, endonym: (meta.historical_endonyms.byzantine_anatolia_780 || {})[nm] || nm,
        geom: g, name: nm, source: src_byz, t_end: t1_780, t_start: t0_780
      }, { cross_region_key: crk_map[nl] || null });
    }

    let east_1022 = new Set([
      "theme of vasprakania", "theme of iberia", "theme of derzene", "theme of taron",
      "theme of pareuphratidai poleis", "theme of doliche", "theme of antiocheia"
    ]);
    let t0_976 = uf_time.dateToTs(976, 1, 1);
    let t0_1022 = uf_time.dateToTs(1022, 1, 1);
    let t1_1071 = uf_time.dateToTs(1071, 8, 26);
    let p1025_feats = await hu.loadGeojsonFeats(path.join(hu.HB_PLATES, "byzantine_themes_1025", "byzantine_themes_1025.geojson"), hb_union, 50.0);
    for (let i = 0; i < p1025_feats.length; i++) {
      let [pr, g] = p1025_feats[i];
      let nm = hu.cleanLatinDisplay(pr.name || "");
      let nl = nm.toLowerCase();
      if (!nm || nl.includes("macedonia")) continue;
      if (nl.includes("thrace") && tur_union) {
        g = await lib.clipGeom(g, tur_union);
        if (!g || (await lib.approxKm2(g)) < 50.0) continue;
      }
      let t_start = east_1022.has(nl) ? t0_1022 : t0_976;
      let t_end = nl.includes("kypros") ? uf_time.dateToTs(1191, 5, 1) : t1_1071;
      hu.addInterval(store, `HB_BYZ1025_${pad2(i)}`, {
        adm_level: 1, endonym: (meta.historical_endonyms.byzantine_themes_1025 || {})[nm] || nm,
        geom: g, name: nm, source: src_byz, t_end: t_end, t_start: t_start
      }, { cross_region_key: crk_map[nl] || null, is_island: hu.ISLAND_RE.test(nm) });
    }

    // 5. Seljuk Rum, Beyliks 1300, Early Ottoman Anatolia & Venetian Cyprus
    let tur_gb = gb1.TUR || {};
    let ugTur = async function (kws) {
      let gs = [];
      for (let [nm, g] of Object.entries(tur_gb)) {
        if (hu.kwMatch(nm, kws)) gs.push(g);
      }
      //Return statement
      return hu.uUnion(gs);
    };

    for (let i = 0; i < tbls.seljuk_anat.length; i++) {
      let [nm, endo, kws] = tbls.seljuk_anat[i];
      let g = await ugTur(kws);
      if (g) {
        hu.addInterval(store, `HB_ANAT_PRE_${pad2(i)}`, {
          adm_level: 1, endonym: endo, geom: g, name: nm,
          source: meta.sources.anatolia_1300, t_end: uf_time.dateToTs(1261, 1, 1), t_start: uf_time.dateToTs(1071, 8, 26)
        });
      }
    }

    let anat_1300_meta = tbls.anat_1300_meta;
    let p1300_feats = await hu.loadGeojsonFeats(path.join(hu.HB_PLATES, "anatolian_beyliks_1300", "anatolian_beyliks_1300.geojson"), hb_union, 50.0);
    for (let i = 0; i < p1300_feats.length; i++) {
      let [pr, g] = p1300_feats[i];
      let nm = hu.cleanLatinDisplay(pr.name || "");
      if (!anat_1300_meta[nm]) continue;
      let [disp_nm, endo, y0_a, y1_a] = anat_1300_meta[nm];
      if (nm.toLowerCase().includes("thrace") && tur_union) {
        g = await lib.clipGeom(g, tur_union);
        if (!g || (await lib.approxKm2(g)) < 50.0) continue;
      }
      hu.addInterval(store, `HB_ANAT1300_${pad2(i)}`, {
        adm_level: 1, endonym: endo, geom: g, name: disp_nm,
        source: meta.sources.anatolia_1300, t_end: uf_time.dateToTs(y1_a, 1, 1), t_start: uf_time.dateToTs(y0_a, 1, 1)
      }, { cross_region_key: crk_map[nm.toLowerCase()] || null, is_island: hu.ISLAND_RE.test(disp_nm) });
    }

    let early_ott_anat = [
      ["Rumelia Eyalet (East Thrace)", "Rumeli Beylerbeyliği", ["edirne", "tekirdag", "kirklareli"], 1362, 1517],
      ["Anadolu Eyalet (Early Ottoman)", "Anadolu Beylerbeyliği", ["bursa", "bilecik", "balikesir", "canakkale", "izmir", "manisa", "aydin", "kutahya", "eskisehir", "afyon", "ankara", "bolu", "duzce", "sakarya", "kocaeli", "yalova", "antalya", "isparta", "burdur", "denizli", "mugla", "usak", "kastamonu", "bartin", "karabuk", "cankiri", "zonguldak", "sinop", "istanbul"], 1393, 1517],
      ["Rum (Sivas and Amasya) Eyalet", "Rum Beylerbeyliği", ["sivas", "tokat", "amasya", "corum", "samsun", "ordu", "yozgat", "kirikkale", "erzincan"], 1398, 1517],
      ["Trabzon Sanjak (Pontus)", "Trabzon Sancağı", ["trabzon", "rize", "giresun", "gumushane", "bayburt", "artvin"], 1461, 1517],
      ["Karaman Eyalet (Early Ottoman)", "Karaman Eyaleti", ["konya", "karaman", "aksaray", "nigde", "nevsehir", "kirsehir", "kayseri", "mersin"], 1468, 1517],
      ["Dulkadir Eyalet (Elbistan and Marash)", "Dulkadir Eyaleti", ["kahramanmaras", "adana", "osmaniye", "hatay", "gaziantep", "kilis", "adiyaman", "malatya"], 1515, 1517],
      ["Diyarbekir Eyalet (Early Ottoman)", "Diyarbekir Beylerbeyliği", ["diyarbakir", "mardin", "batman", "sanliurfa", "elazig", "siirt", "bingol", "tunceli", "erzurum", "kars", "ardahan", "igdir", "agri", "van", "bitlis", "mus", "hakkari", "sirnak"], 1515, 1517]
    ];
    for (let i = 0; i < early_ott_anat.length; i++) {
      let [nm, endo, kws, y0_e, y1_e] = early_ott_anat[i];
      let g = await ugTur(kws);
      if (g) {
        hu.addInterval(store, `HB_OTT_EOTT_${pad2(i)}`, {
          adm_level: 1, endonym: endo, geom: g, name: nm,
          source: meta.sources.ottoman_1609, t_end: uf_time.dateToTs(y1_e, 1, 1), t_start: uf_time.dateToTs(y0_e, 1, 1)
        }, { cross_region_key: crk_map[nm.toLowerCase()] || null });
      }
    }

    let cyp_feats = await hu.loadGeojsonFeats(path.join(hu.HB_SG, "worker_5_colonial_mandates", "geoboundaries_cyprus_6_districts_1878_1960.geojson"), hb_union, 5.0);
    let cyp_u = await hu.uUnion(cyp_feats.map(function (x) { return x[1]; }));
    if (cyp_u) {
      hu.addInterval(store, "HB_CYP_VEN", {
        adm_level: 1, endonym: "Regno di Cipro", geom: cyp_u, name: "Venetian Cyprus",
        source: meta.sources.anatolia_1300, t_end: uf_time.dateToTs(1571, 8, 1), t_start: uf_time.dateToTs(1489, 1, 1)
      }, { is_island: true });
    }
  };

  /**
   * Extracts Bilad al-Sham 9th-c. Ajnad, Caliphate provinces, Mamluk 1315 Niyabat, Maghreb, Sudan, & Arabia.
   * @alias handbook_ancient_medieval.extractIslamicAndMamluk
   */
  let extractIslamicAndMamluk = async function (arg0_store, arg1_hb_union, arg2_meta, arg3_gb1) {
    let store = arg0_store;
    let hb_union = arg1_hb_union;
    let meta = arg2_meta;
    let gb1 = arg3_gb1 || {};
    let tbls = hu.getHandbookTables();

    let jund_feats = await hu.loadGeojsonFeats(path.join(hu.HB_PLATES, "syria_junds_9c", "syria_junds_9c.geojson"), hb_union, 50.0);
    let t0_j = uf_time.dateToTs(638, 1, 1);
    let t1_j = uf_time.dateToTs(969, 1, 1);
    let jund_endo_tbl = meta.historical_endonyms.syria_junds_9c || {};
    for (let i = 0; i < jund_feats.length; i++) {
      let [pr, g] = jund_feats[i];
      let nm = hu.cleanLatinDisplay(pr.name || "");
      if (!nm) continue;
      let endo = jund_endo_tbl[nm.replace(/ and /g, " & ")] || jund_endo_tbl[nm] || nm;
      hu.addInterval(store, `HB_JUND_${pad2(i)}`, {
        adm_level: 1, endonym: endo, geom: g, name: nm, source: meta.sources.syria_junds,
        t_end: t1_j, t_start: nm.toLowerCase().includes("thughur") ? uf_time.dateToTs(786, 1, 1) : t0_j
      });
    }

    let ugKw = async function (iso, kws) {
      let gb = gb1[iso] || {};
      let gs = [];
      for (let [nm, g] of Object.entries(gb)) {
        if (hu.kwMatch(nm, kws)) gs.push(g);
      }
      //Return statement
      return hu.uUnion(gs);
    };

    let bufIf = async function (g, d) {
      if (!g) return null;
      let gb = await GeosFramework.buffer(g, d, 16);
      //Return statement
      return gb ? await lib.repairGeom(gb) : g;
    };

    let cal_specs = [
      ["HB_CAL_SAWAD", "Al-Sawad (Lower Iraq)", "أرض السواد", await bufIf(await ugKw("IRQ", ["baghdad", "diyala", "babil", "wasit", "karbala", "najaf", "qadisiyah", "muthanna", "dhi qar", "maysan", "basrah", "anbar"]), 0.45), 1258],
      ["HB_CAL_JAZIRA", "Al-Jazira (Upper Mesopotamia)", "إقليم الجزيرة", await hu.uUnion([await ugKw("IRQ", ["ninawa", "dohuk", "erbil", "kirkuk", "sulaimaniyah", "salah"]), await ugKw("SYR", ["hasakah", "raqqa", "deir"])]), 1258],
      ["HB_CAL_ADHAR", "Adharbayjan and Arran", "آذربيجان وأران", await hu.uUnion([await ugKw("IRN", ["east azerbaijan", "west azerbaijan", "ardabil", "zanjan"]), await hu.uUnion(Object.values(gb1.AZE || {}))]), 1258],
      ["HB_CAL_TABAR", "Tabaristan and Daylam", "طبرستان والديلم", await ugKw("IRN", ["gilan", "mazandaran", "golestan"]), 1258],
      ["HB_CAL_JIBAL", "Jibal, Rayy and Qumis", "إقليم الجبال", await ugKw("IRN", ["tehran", "alborz", "qazvin", "qom", "markazi", "hamadan", "kermanshah", "kurdistan", "ilam", "lorestan", "isfahan", "chaharmahal", "semnan"]), 1258],
      ["HB_CAL_KHUZ", "Khuzestan (Al-Ahwaz)", "خوزستان (الأهواز)", await ugKw("IRN", ["khuzestan", "kohgiluyeh"]), 1258],
      ["HB_CAL_FARS", "Fars (Persis)", "إقليم فارس", await ugKw("IRN", ["fars", "bushehr"]), 1258],
      ["HB_CAL_YAZD", "Yazd (Central Persian Oasis)", "يزد", await ugKw("IRN", ["yazd"]), 1258],
      ["HB_CAL_KERM", "Kerman and Makran", "كرمان ومكران", await bufIf(await ugKw("IRN", ["kerman", "hormozgan", "sistan"]), 0.35), 1258],
      ["HB_CAL_KHOR", "Western Khorasan", "خراسان الغربية", await ugKw("IRN", ["khorasan"]), 1258],
      ["HB_CAL_IFRIQ", "Ifriqiya (Kairouan)", "إفريقية", await hu.uUnion([await hu.uUnion(Object.values(gb1.TUN || {})), await ugKw("DZA", ["constantine", "annaba", "skikda", "guelma", "souk ahras", "tarf", "tebessa", "khenchela", "oum bouaghi", "batna", "biskra", "setif", "mila", "jijel", "bejaia", "bordj"])]), 1258],
      ["HB_CAL_CMAG", "Central Maghreb (Tahert and Tlemcen)", "المغرب الأوسط", await ugKw("DZA", ["algiers", "blida", "tipaza", "boumerdes", "tizi ouzou", "bouira", "medea", "chlef", "ain defla", "djelfa", "msila", "oran", "tlemcen", "ain temouchent", "sidi bel abbes", "mostaganem", "relizane", "mascara", "saida", "naama", "bayadh", "tiaret", "tissemsilt"]), 1258],
      ["HB_CAL_EGY_L", "Lower Egypt (Al-Rif)", "الريف (مصر السفلى)", await bufIf(await ugKw("EGY", ["cairo", "alexandria", "port said", "suez", "dakahlia", "sharqia", "qalyubia", "kafr", "gharbia", "monufia", "beheira", "ismailia", "damietta", "matrouh", "north sinai", "south sinai"]), 0.35), 1250],
      ["HB_CAL_EGY_U", "Upper Egypt (Al-Sa'id)", "الصعيد (مصر العليا)", await bufIf(await ugKw("EGY", ["giza", "beni suef", "faiyum", "minya", "asyut", "sohag", "qena", "aswan", "luxor", "new valley", "red sea"]), 0.5), 1250]
    ];
    let t0_cal = uf_time.dateToTs(661, 1, 1);
    for (let i = 0; i < cal_specs.length; i++) {
      let [uid, nm, endo, g, end_yr] = cal_specs[i];
      if (!g) continue;
      let g_org = (await hu.smoothOrganicGeom(g, 0.20, 0.05)) || g;
      hu.addInterval(store, uid, { adm_level: 1, endonym: endo, geom: g_org, name: nm, source: meta.sources.caliphate_hgis, t_end: uf_time.dateToTs(end_yr, 1, 1), t_start: t0_cal });
    }

    let sham_med = [
      ["Damascus and Hawran (Bilad al-Sham)", "دمشق وحوران", await ugKw("SYR", ["damascus", "rural damascus", "quneitra", "daraa", "suwayda"])],
      ["Aleppo and Qinnasrin (Bilad al-Sham)", "حلب وقنسرين", await ugKw("SYR", ["aleppo", "idlib"])],
      ["Homs and Hama (Central Syria)", "حمص وحماة", await ugKw("SYR", ["homs", "hama"])],
      ["Tripoli, Latakia and Syrian Coast", "طرابلس واللاذقية", await hu.uUnion([await ugKw("SYR", ["latakia", "tartus"]), await hu.uUnion(Object.values(gb1.LBN || {}))])],
      ["Jerusalem and Palestine", "القدس وفلسطين", await hu.uUnion([await hu.uUnion(Object.values(gb1.ISR || {})), await hu.uUnion(Object.values(gb1.PSE || {}))])],
      ["Transjordan (Al-Karak and Balqa)", "الكرك والبلقاء", await bufIf(await hu.uUnion(Object.values(gb1.JOR || {})), 0.6)]
    ];
    for (let i = 0; i < sham_med.length; i++) {
      let [nm, endo, g] = sham_med[i];
      if (g) hu.addInterval(store, `HB_SHAM_MED_${pad2(i)}`, { adm_level: 1, endonym: endo, geom: g, name: nm, source: meta.sources.syria_junds, t_end: uf_time.dateToTs(1250, 1, 1), t_start: uf_time.dateToTs(969, 1, 1) });
    }

    let ilk_specs = [
      ["HB_ILK_SAWAD", "Iraq Arab (Baghdad and Basra)", "عراق العرب", await ugKw("IRQ", ["baghdad", "diyala", "babil", "wasit", "karbala", "najaf", "qadisiyah", "muthanna", "dhi qar", "maysan", "basrah", "anbar"])],
      ["HB_ILK_JAZIRA", "Diyarbakir and Jazira (Ilkhanid)", "ديار بكر والجزيرة", await hu.uUnion([await ugKw("IRQ", ["ninawa", "dohuk", "erbil", "kirkuk", "sulaimaniyah", "salah"]), await ugKw("SYR", ["hasakah", "raqqa", "deir"])])],
      ["HB_ILK_ADHAR", "Azerbaijan and Arran", "آذربایجان و اران", await hu.uUnion([await ugKw("IRN", ["east azerbaijan", "west azerbaijan", "ardabil", "zanjan"]), await hu.uUnion(Object.values(gb1.AZE || {}))])],
      ["HB_ILK_GEO", "Kingdom of Georgia (Ilkhanid Vassal)", "საქართველო", await hu.uUnion([await hu.uUnion(Object.values(gb1.GEO || {})), await hu.uUnion(Object.values(gb1.ARM || {}))])],
      ["HB_ILK_TABAR", "Tabaristan and Gilan", "طبرستان و گیلان", await ugKw("IRN", ["gilan", "mazandaran", "golestan"])],
      ["HB_ILK_JIBAL", "Iraq Ajam (Jibal, Rayy and Isfahan)", "عراق عجم", await ugKw("IRN", ["tehran", "alborz", "qazvin", "qom", "markazi", "hamadan", "kermanshah", "kurdistan", "ilam", "lorestan", "isfahan", "chaharmahal", "semnan"])],
      ["HB_ILK_KHUZ", "Khuzestan (Shushtar)", "خوزستان", await ugKw("IRN", ["khuzestan", "kohgiluyeh"])],
      ["HB_ILK_FARS", "Fars (Shiraz)", "فارس (شيراز)", await ugKw("IRN", ["fars", "bushehr"])],
      ["HB_ILK_YAZD", "Yazd (Ilkhanid)", "يزد", await ugKw("IRN", ["yazd"])],
      ["HB_ILK_KERM", "Kerman and Makran", "کرمان و مکران", await ugKw("IRN", ["kerman", "hormozgan", "sistan"])],
      ["HB_ILK_KHOR", "Western Khorasan (Nishapur and Tus)", "خراسان", await ugKw("IRN", ["khorasan"])]
    ];
    for (let i = 0; i < ilk_specs.length; i++) {
      let [uid, nm, endo, g] = ilk_specs[i];
      if (!g) continue;
      let g_org = (await hu.smoothOrganicGeom(g, 0.20, 0.05)) || g;
      hu.addInterval(store, uid, { adm_level: 1, endonym: endo, geom: g_org, name: nm, source: meta.sources.caliphate_hgis, t_end: uf_time.dateToTs(1337, 1, 1), t_start: uf_time.dateToTs(1258, 2, 10) });
    }

    let ilk_br_endo = {
      "Chupanid Dynasty (Azerbaijan and Tabriz)": "چوپانیان (آذربایجان و تبریز)",
      "Injuid Dynasty (Khuzestan)": "اینجویان (فارس و خوزستان)",
      "Jalayirid Sultanate (Iraq and Hamadan)": "جلایریان (عراق و همدان)",
      "Muzaffarid Dynasty (Isfahan and Yazd)": "مظفریان (اصفهان و یزد)"
    };
    let ilkbr_feats = await hu.loadGeojsonFeats(path.join(hu.HB_PLATES, "ilkhanate_breakup_1337", "ilkhanate_breakup_1337.geojson"), hb_union, 50.0);
    for (let i = 0; i < ilkbr_feats.length; i++) {
      let [pr, g] = ilkbr_feats[i];
      let nm = hu.cleanLatinDisplay(pr.name || "");
      if (!nm) continue;
      hu.addInterval(store, `HB_ILKBR_${pad2(i)}`, { adm_level: 1, endonym: ilk_br_endo[nm] || nm, geom: g, name: nm, source: meta.sources.ilkhanate_breakup, t_end: uf_time.dateToTs(1405, 1, 1), t_start: uf_time.dateToTs(1337, 1, 1) });
    }

    let timaq_specs = [
      ["HB_SARB_KHOR", "Western Khorasan (Sarbadar and Sabzevar)", "خراسان (سربداران)", await ugKw("IRN", ["khorasan"]), 1337, 1381],
      ["HB_GIL_MAZ", "Gilan and Mazandaran (Caspian Principalities)", "گیلان و مازندران", await ugKw("IRN", ["gilan", "mazandaran", "golestan"]), 1337, 1502],
      ["HB_GEO_POSTILK", "Kingdom of Georgia and Shirvan", "საქართველო და შირვანი", await hu.uUnion([await hu.uUnion(Object.values(gb1.GEO || {})), await hu.uUnion(Object.values(gb1.AZE || {}))]), 1337, 1502],
      ["HB_TIMAQ_AZ", "Azerbaijan and Tabriz (Qara Qoyunlu and Aq Qoyunlu)", "آذربایجان و تبریز", await ugKw("IRN", ["east azerbaijan", "west azerbaijan", "ardabil", "zanjan"]), 1405, 1502],
      ["HB_TIMAQ_IRQ", "Iraq Arab and Baghdad (Jalayirid and Turkmen)", "عراق العرب وبغداد", await ugKw("IRQ", ["baghdad", "diyala", "babil", "wasit", "karbala", "najaf", "qadisiyah", "muthanna", "dhi qar", "maysan", "basrah", "anbar", "ninawa", "dohuk", "erbil", "kirkuk", "sulaimaniyah", "salah"]), 1405, 1508],
      ["HB_TIMAQ_JIBAL", "Iraq Ajam and Isfahan (Timurid and Aq Qoyunlu)", "عراق عجم و اصفهان", await ugKw("IRN", ["tehran", "alborz", "qazvin", "qom", "markazi", "hamadan", "kermanshah", "kurdistan", "ilam", "lorestan", "isfahan", "chaharmahal", "semnan", "khuzestan", "kohgiluyeh"]), 1405, 1502],
      ["HB_TIMAQ_FARS", "Fars and Hormuz Coast", "فارس و هرمز", await ugKw("IRN", ["fars", "bushehr", "yazd", "hormozgan"]), 1405, 1502],
      ["HB_TIMAQ_KERM", "Kerman and Sistan", "کرمان و سیستان", await ugKw("IRN", ["kerman", "sistan"]), 1405, 1502],
      ["HB_TIMAQ_KHOR", "Western Khorasan (Timurid Heartlands)", "خراسان", await ugKw("IRN", ["khorasan"]), 1381, 1507]
    ];
    for (let i = 0; i < timaq_specs.length; i++) {
      let [uid, nm, endo, g, y0_t, y1_t] = timaq_specs[i];
      if (!g) continue;
      let g_org = (await hu.smoothOrganicGeom(g, 0.20, 0.05)) || g;
      hu.addInterval(store, uid, { adm_level: 1, endonym: endo, geom: g_org, name: nm, source: meta.sources.caliphate_hgis, t_end: uf_time.dateToTs(y1_t, 1, 1), t_start: uf_time.dateToTs(y0_t, 1, 1) });
    }

    let mam_drop = new Set(["kingdom of makuria", "kingdom of alodia (alwa)", "kingdom of banu kanz (lower nubia)", "emirate of medina", "sharifate of mecca", "kingdom of cyprus"]);
    let mam_feats = await hu.loadGeojsonFeats(path.join(hu.HB_PLATES, "mamluk_1315_provinces", "mamluk_1315_provinces.geojson"), hb_union, 50.0);
    let mam_endo = meta.historical_endonyms.mamluk_1315 || {};
    for (let i = 0; i < mam_feats.length; i++) {
      let [pr, g] = mam_feats[i];
      let nm = hu.cleanLatinDisplay(pr.name || "");
      let nl = nm.toLowerCase();
      if (!nm || mam_drop.has(nl)) continue;
      if (["sharqiyya", "bahnasawiyya", "al fadl", "beja"].some(function (k) { return nl.includes(k); })) g = await bufIf(g, 0.45);
      let endo = mam_endo[nm.replace(/ and /g, " & ")] || mam_endo[nm] || nm;
      hu.addInterval(store, `HB_MAM_${pad2(i)}`, {
        adm_level: 1, endonym: endo, geom: g, name: nm, source: meta.sources.mamluk_plate,
        t_end: uf_time.dateToTs(nl.includes("cyprus") ? 1489 : 1517, 1, 1),
        t_start: uf_time.dateToTs(nl.includes("beja") ? 1000 : 1250, 1, 1)
      }, { is_island: hu.ISLAND_RE.test(nm) });
    }

    let af_ne_endo = {
      "Hijaz (Mamluk Suzerainty)": ["Hijaz (Mamluk Suzerainty)", "الحجاز", 1250, 1517],
      "Kingdom of Alodia (Alwa)": ["Kingdom of Alodia (Soba)", "مملكة علوة", 1000, 1504],
      "Kingdom of Makuria (Muqurra)": ["Kingdom of Makuria (Dongola)", "مملكة المقرة", 1000, 1365],
      "Maris (Lower Nubia - Banu Kanz)": ["Maris (Lower Nubia and Banu Kanz)", "بلاد المريس (بنو كنز)", 1000, 1517]
    };
    let afne_feats = await hu.loadGeojsonFeats(path.join(hu.HB_PLATES, "africa_ne_1250_1517", "africa_ne_1250_1517.geojson"), hb_union, 50.0);
    for (let i = 0; i < afne_feats.length; i++) {
      let [pr, g] = afne_feats[i];
      let nm = hu.cleanLatinDisplay(pr.name || "");
      if (!af_ne_endo[nm]) continue;
      let [disp_nm, endo, y0_af, y1_af] = af_ne_endo[nm];
      if (nm.toLowerCase().includes("hijaz")) g = await bufIf(g, 0.5);
      hu.addInterval(store, `HB_AFNE_${pad2(i)}`, {
        adm_level: 1, endonym: endo, geom: g, name: disp_nm, source: meta.sources.africa_ne_1250,
        t_end: uf_time.dateToTs(y1_af, 1, 1), t_start: uf_time.dateToTs(y0_af, 1, 1)
      });
    }

    for (let i = 0; i < tbls.mar_hist_specs.length; i++) {
      let [nm, endo, kws] = tbls.mar_hist_specs[i];
      let g = await ugKw("MAR", kws);
      if (i === 5) {
        let u5 = await hu.uUnion([g, await hu.uUnion(Object.values(gb1.ESH || {})), await ugKw("MRT", ["tiris", "nouadhibou", "inchiri"])]);
        g = u5 ? await lib.clipGeom(u5, hb_union) : null;
      } else if (i === 6) {
        let u6 = await hu.uUnion([g, await ugKw("DZA", ["tindouf", "bechar", "adrar", "naama", "bayadh", "el bayadh", "beni abbes", "timimoun"]), await ugKw("MRT", ["tiris", "adrar"])]);
        g = u6 ? await lib.clipGeom(u6, hb_union) : null;
      }
      if (g) {
        g = (await hu.smoothOrganicGeom(g, 0.20, 0.05)) || g;
        hu.addInterval(store, `HB_MAR_HIST_${pad2(i)}`, { adm_level: 1, endonym: endo, geom: g, name: nm, source: meta.sources.morocco_hist, t_end: uf_time.dateToTs(1912, 3, 30), t_start: uf_time.dateToTs(1000, 1, 1) });
      }
    }

    let mrt_hist_specs = [
      ["HB_MRT_HIST_00", "Adrar and Tiris Zemmour Emirates", "إمارة آدرار وتيرس", await ugKw("MRT", ["adrar", "tiris", "nouadhibou", "inchiri"])],
      ["HB_MRT_HIST_01", "Trarza and Brakna Emirates", "إمارة الترارزة والبراكنة", await ugKw("MRT", ["trarza", "brakna", "nouakchott", "gorgol"])],
      ["HB_MRT_HIST_02", "Tagant and Assaba Emirates", "إمارة تكانت والعصابة", await ugKw("MRT", ["tagant", "assaba", "guidimaka"])],
      ["HB_MRT_HIST_03", "Hodh El Gharbi and El Chargui", "الحوض الغربي والشرقي", await ugKw("MRT", ["hodh"])]
    ];
    for (let i = 0; i < mrt_hist_specs.length; i++) {
      let [uid_m, nm_m, endo_m, gm] = mrt_hist_specs[i];
      let gc = gm ? await lib.clipGeom(gm, hb_union) : null;
      if (gc) {
        gc = (await hu.smoothOrganicGeom(gc, 0.20, 0.05)) || gc;
        hu.addInterval(store, uid_m, { adm_level: 1, endonym: endo_m, geom: gc, name: nm_m, source: meta.sources.morocco_hist, t_end: uf_time.dateToTs(1904, 10, 18), t_start: uf_time.dateToTs(1600, 1, 1) });
      }
    }

    let sp_mar_feats = await hu.loadGeojsonFeats(path.join(hu.HB_SG, "worker_5_colonial_mandates", "ngl_spanish_morocco_rio_de_oro.geojson"), hb_union, 10.0);
    let sp_mar_gs = [];
    for (let i = 0; i < sp_mar_feats.length; i++) {
      if (String(sp_mar_feats[i][0].DESCRIPTION || "").toLowerCase().includes("spanish morocco")) sp_mar_gs.push(sp_mar_feats[i][1]);
    }
    let sp_mar_g = await hu.uUnion(sp_mar_gs);
    if (sp_mar_g) {
      hu.addInterval(store, "HB_MAR_PROT_ESP", { adm_level: 1, endonym: "منطقة الحماية الإسبانية بشمال المغرب", geom: sp_mar_g, name: "Spanish Protectorate of Northern Morocco", source: meta.sources.morocco_hist, t_end: uf_time.dateToTs(1956, 4, 7), t_start: uf_time.dateToTs(1912, 11, 27) });
    }
    let mar_all = await hu.uUnion(Object.values(gb1.MAR || {}));
    if (mar_all) {
      let fr_mar = sp_mar_g ? await hu.safeDiff(mar_all, sp_mar_g) : mar_all;
      if (fr_mar) {
        hu.addInterval(store, "HB_MAR_PROT_FR", { adm_level: 1, endonym: "Protectorat français au Maroc", geom: fr_mar, name: "French Protectorate of Morocco", source: meta.sources.morocco_hist, t_end: uf_time.dateToTs(1956, 3, 2), t_start: uf_time.dateToTs(1912, 3, 30) });
      }
    }

    let mag_med_specs = [
      ["HB_TUN_HAF_N", "Tunis and Northern Ifriqiya", "تونس وإفريقية الشمالية", await ugKw("TUN", ["tunis", "ariana", "ben arous", "manouba", "bizerte", "nabeul", "zaghouan", "beja", "jendouba", "kef", "siliana"]), 1258, 1574],
      ["HB_TUN_HAF_S", "Kairouan, Sahel and Djerid", "القيروان والساحل والجريد", await ugKw("TUN", ["sousse", "monastir", "mahdia", "kairouan", "sfax", "kasserine", "sidi bouzid", "gafsa", "gabes", "medenine", "tataouine", "tozeur", "kebili"]), 1258, 1574],
      ["HB_DZA_HAF_E", "Constantine and Bejaia (Hafsid East)", "قسنطينة وبجاية", await ugKw("DZA", ["constantine", "annaba", "skikda", "guelma", "souk ahras", "tarf", "tebessa", "khenchela", "oum bouaghi", "batna", "biskra", "setif", "mila", "jijel", "bejaia", "bordj"]), 1258, 1550],
      ["HB_DZA_ZAY_W", "Tlemcen and Western Algeria (Zayyanid)", "تلمسان والمغرب الأوسط", await ugKw("DZA", ["algiers", "blida", "tipaza", "boumerdes", "tizi ouzou", "bouira", "medea", "chlef", "ain defla", "djelfa", "msila", "oran", "tlemcen", "ain temouchent", "sidi bel abbes", "mostaganem", "relizane", "mascara", "saida", "naama", "bayadh", "tiaret", "tissemsilt"]), 1258, 1550]
    ];
    for (let i = 0; i < mag_med_specs.length; i++) {
      let [uid, nm, endo, g, y0_m, y1_m] = mag_med_specs[i];
      if (g) hu.addInterval(store, uid, { adm_level: 1, endonym: endo, geom: g, name: nm, source: meta.sources.caliphate_hgis, t_end: uf_time.dateToTs(y1_m, 1, 1), t_start: uf_time.dateToTs(y0_m, 1, 1) });
    }

    let lby3_feats = await hu.loadGeojsonFeats(path.join(hu.HB_SG, "worker_6_modern_evolution", "libya_three_provinces_1951_1963.geojson"), hb_union, 50.0);
    for (let i = 0; i < lby3_feats.length; i++) {
      let [pr, g] = lby3_feats[i];
      let nm = hu.cleanLatinDisplay(pr.name || "");
      if (nm === "Tripolitania") {
        let g_trp = (await hu.smoothOrganicGeom(await bufIf(g, 1.4), 0.20, 0.05)) || g;
        hu.addInterval(store, "HB_LBY_MED_TRP", { adm_level: 1, endonym: "طرابلس", geom: g_trp, name: "Tripolitania", source: meta.sources.libya_hist, t_end: uf_time.dateToTs(1551, 1, 1), t_start: uf_time.dateToTs(1000, 1, 1) });
      } else if (nm === "Fezzan") {
        let g_fez = (await hu.smoothOrganicGeom(await bufIf(g, 2.2), 0.20, 0.05)) || g;
        hu.addInterval(store, "HB_LBY_MED_FEZ", { adm_level: 1, endonym: "فزان", geom: g_fez, name: "Fezzan", source: meta.sources.libya_hist, t_end: uf_time.dateToTs(1711, 7, 29), t_start: uf_time.dateToTs(1000, 1, 1) });
      } else if (nm === "Cyrenaica") {
        let g_cyr = (await hu.smoothOrganicGeom(await bufIf(g, 2.0), 0.20, 0.05)) || g;
        hu.addInterval(store, "HB_LBY_MED_CYR1", { adm_level: 1, endonym: "برقة", geom: g_cyr, name: "Cyrenaica (Barqa)", source: meta.sources.libya_hist, t_end: uf_time.dateToTs(1250, 1, 1), t_start: uf_time.dateToTs(1000, 1, 1) });
        hu.addInterval(store, "HB_LBY_MED_CYR2", { adm_level: 1, endonym: "برقة", geom: g_cyr, name: "Cyrenaica (Barqa)", source: meta.sources.libya_hist, t_end: uf_time.dateToTs(1711, 7, 29), t_start: uf_time.dateToTs(1517, 1, 1) });
      }
    }

    let sdn_med_specs = [
      ["HB_SDN_FUNJ_N", "Dongola and Shayqiya (Abdallabi-Funj)", "دنقلا والشايقية", await hu.smoothOrganicGeom(await bufIf(await ugKw("SDN", ["northern"]), 0.8), 0.20, 0.05), 1504, 1821, 1, 1],
      ["HB_SDN_FUNJ_S", "Gezira and Sennar (Funj Sultanate)", "سلطنة سنار والجزيرة", await hu.smoothOrganicGeom(await bufIf(await ugKw("SDN", ["khartoum", "gezira", "blue nile", "sennar", "white nile"]), 1.4), 0.20, 0.05), 1504, 1821, 1, 1],
      ["HB_SDN_FUNJ_E", "Taka and Butana (Eastern Sudan)", "التاكا والبطانة", await hu.smoothOrganicGeom(await bufIf(await ugKw("SDN", ["kassala", "gedaref", "red sea", "river nile"]), 1.2), 0.20, 0.05), 1504, 1821, 1, 1],
      ["HB_SDN_FUNJ_K", "Kordofan (Sennar)", "كردفان", await hu.smoothOrganicGeom(await bufIf(await ugKw("SDN", ["north kordofan", "south kordofan", "west kordofan", "abyei"]), 1.4), 0.20, 0.05), 1504, 1821, 1, 1],
      ["HB_SDN_DARF", "Darfur Sultanate", "سلطنة دارفور", await hu.smoothOrganicGeom(await bufIf(await ugKw("SDN", ["darfur"]), 0.7), 0.20, 0.05), 1603, 1874, 10, 24]
    ];
    for (let i = 0; i < sdn_med_specs.length; i++) {
      let [uid, nm, endo, g, y0_s, y1_s, m1_s, d1_s] = sdn_med_specs[i];
      if (g) hu.addInterval(store, uid, { adm_level: 1, endonym: endo, geom: g, name: nm, source: meta.sources.sudan_hist, t_end: uf_time.dateToTs(y1_s, m1_s, d1_s), t_start: uf_time.dateToTs(y0_s, 1, 1) });
    }

    let hasa_g = await bufIf(await hu.uUnion([await ugKw("SAU", ["eastern"]), await hu.uUnion(Object.values(gb1.BHR || {})), await hu.uUnion(Object.values(gb1.QAT || {}))]), 0.7);
    let hasa_org = await hu.smoothOrganicGeom(hasa_g, 0.20, 0.05);
    let arabia_med = [
      ["HB_ARA_MECCA", "Sharifate of Mecca (Hejaz)", "شرافة مكة والحجاز", await hu.smoothOrganicGeom(await bufIf(await ugKw("SAU", ["makkah", "madinah", "tabuk"]), 0.6), 0.20, 0.05), 967, 1250],
      ["HB_ARA_NAJD", "Najd and Yamama (Central Arabia)", "نجد واليمامة", await hu.smoothOrganicGeom(await bufIf(await ugKw("SAU", ["riyadh", "qassim", "hayel", "northern borders", "jawf"]), 0.9), 0.20, 0.05), 900, 1744],
      ["HB_ARA_ASIR", "Asir and Najran Highlands", "عسير ونجران", await hu.smoothOrganicGeom(await bufIf(await ugKw("SAU", ["asir", "bahah", "jazan", "najran"]), 0.8), 0.20, 0.05), 900, 1517],
      ["HB_ARA_HASA", "Al-Hasa and Bahrain (Uyunid to Bani Khalid)", "الأحساء والبحرين", hasa_org, 900, 1550],
      ["HB_ARA_HASA", "Al-Hasa and Bahrain (Bani Khalid Emirate)", "الأحساء والبحرين (بنو خالد)", hasa_org, 1670, 1795],
      ["HB_ARA_TRU", "Julfar and Oman Coast", "جلفار وساحل عمان", await hu.smoothOrganicGeom(await bufIf(await hu.uUnion(Object.values(gb1.ARE || {})), 0.6), 0.20, 0.05), 900, 1950],
      ["HB_ARA_YEM_U", "Upper Yemen (Zaydi Imamate)", "اليمن الأعلى", await hu.smoothOrganicGeom(await bufIf(await ugKw("YEM", ["sana", "sadah", "hajjah", "amran", "mahwit", "dhamar", "bayda", "jawf", "marib", "raymah"]), 0.6), 0.20, 0.05), 900, 1700],
      ["HB_ARA_YEM_T", "Tihama and Zabid (Lower Yemen)", "تهامة وزبيد", await hu.smoothOrganicGeom(await bufIf(await ugKw("YEM", ["hudaydah", "taizz", "ibb"]), 0.6), 0.20, 0.05), 900, 1700],
      ["HB_ARA_YEM_A", "Aden and Abyan", "عدن وأبين", await hu.smoothOrganicGeom(await bufIf(await ugKw("YEM", ["adan", "lahij", "abyan", "shabwah", "dali"]), 0.6), 0.20, 0.05), 900, 1700],
      ["HB_ARA_YEM_H", "Hadhramaut and Al-Mahra", "حضرموت والمهرة", await hu.smoothOrganicGeom(await bufIf(await ugKw("YEM", ["hadhramaut", "mahrah", "socotra"]), 0.6), 0.20, 0.05), 900, 1700],
      ["HB_ARA_OMN", "Imamate of Oman", "إمامة عمان", await hu.smoothOrganicGeom(await bufIf(await hu.uUnion(Object.values(gb1.OMN || {})), 0.7), 0.20, 0.05), 750, 1749]
    ];
    for (let i = 0; i < arabia_med.length; i++) {
      let [uid, nm, endo, g, y0_a, y1_a] = arabia_med[i];
      if (g) {
        hu.addInterval(store, uid, {
          adm_level: 1, endonym: endo, geom: g, name: nm, source: meta.sources.arabia_hist,
          t_end: uf_time.dateToTs(y1_a, 1, 1), t_start: uf_time.dateToTs(y0_a, 1, 1)
        }, { allow_remote_polity: nm.toLowerCase().includes("hadhramaut") || nm.toLowerCase().includes("bahrain"), is_island: false });
      }
    }
  };

  let handbook_ancient_medieval = {
    extractAchaemenidAndSeleucid: extractAchaemenidAndSeleucid,
    extractEgyptNomes: extractEgyptNomes,
    extractIslamicAndMamluk: extractIslamicAndMamluk,
    extractRomanAndByzantine: extractRomanAndByzantine
  };

  if (typeof global !== "undefined") global.handbook_ancient_medieval = handbook_ancient_medieval;
  if (typeof module !== "undefined" && module.exports) module.exports = handbook_ancient_medieval;
}
