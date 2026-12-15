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

  let pad4 = function (arg0_n) {
    //Return statement
    return String(arg0_n).padStart(4, "0");
  };

  let slugUpper = function (arg0_text) {
    //Return statement
    return String(arg0_text || "").replace(/[^A-Za-z0-9]+/g, "_").replace(/^_|_$/g, "").toUpperCase();
  };

  /**
   * Extracts non-Ottoman Early Modern & Interwar MENA ADM1-ADM2 (Iran, Transcaucasia, Maghreb, Sahara, Arabia, 1918-20 Levant).
   * @alias handbook_mena_early_modern.extractMenaEarlyModern
   *
   * @param {Object} arg0_store
   * @param {Object} arg1_hb_union
   * @param {Object} arg2_meta
   * @param {Object} arg3_crk
   * @param {Object} arg4_gb1
   * @param {Object} arg5_endo_res
   */
  let extractMenaEarlyModern = async function (arg0_store, arg1_hb_union, arg2_meta, arg3_crk, arg4_gb1, arg5_endo_res) {
    //Convert from parameters
    let store = arg0_store;
    let hb_union = arg1_hb_union;
    let meta = arg2_meta;
    let crk_map = arg3_crk || {};
    let gb1 = arg4_gb1 || {};
    let endo_res = arg5_endo_res;

    //Declare local instance variables
    let tbls = hu.getHandbookTables();

    let ugKw = async function (arg_iso, arg_kws) {
      let gb = gb1[arg_iso] || {};
      let gs = [];
      for (let [nm, g] of Object.entries(gb)) {
        if (hu.kwMatch(nm, arg_kws)) gs.push(g);
      }
      //Return statement
      return hu.uUnion(gs);
    };

    //Function body
    // 1. Safavid (1502-1736), Afsharid & Zand (1736-1796), and Qajar Iran ADM1 & ADM2 (1796-1937)
    let saf_endo_tbl = meta.historical_endonyms.safavid_iran_1660 || {};
    let p_saf_feats = await hu.loadGeojsonFeats(path.join(hu.HB_PLATES, "safavid_iran_1660", "safavid_iran_1660.geojson"), hb_union, 50.0);
    let g_kavir = null;
    let saf_list = [];
    for (let i = 0; i < p_saf_feats.length; i++) {
      let [pr, g] = p_saf_feats[i];
      let nm = hu.cleanLatinDisplay(pr.name || "");
      let nl = nm.toLowerCase();
      if (!nm || nl.includes("kartli")) continue;
      if (nl.includes("dasht-e")) {
        g_kavir = g;
        continue;
      }
      saf_list.push([nm, nl, g]);
    }
    let ts_saf0 = uf_time.dateToTs(1502, 1, 1);
    let ts_afsh0 = uf_time.dateToTs(1736, 3, 8);
    let ts_qaj0 = uf_time.dateToTs(1796, 1, 1);
    let ts_pahlavi = uf_time.dateToTs(1937, 1, 1);

    for (let i = 0; i < saf_list.length; i++) {
      let [nm, nl, g] = saf_list[i];
      if (nl.includes("crown provinces") && g_kavir) g = (await hu.uUnion([g, g_kavir])) || g;
      let t1 = nl.includes("bahrain") ? uf_time.dateToTs(1717, 1, 1) : ts_afsh0;
      let disp = nl.includes("safavid mamalek") ? "Bahrain Province" : nm;
      let endo = saf_endo_tbl[nm.replace(/ and /g, " & ")] || saf_endo_tbl[nm] || nm;
      hu.addInterval(store, `HB_SAF_${pad2(i)}`, {
        adm_level: 1, endonym: endo, geom: g, name: disp, source: meta.sources.safavid_plate,
        t_end: t1, t_start: ts_saf0
      }, { cross_region_key: crk_map[nl] || null, is_island: hu.ISLAND_RE.test(nm) });

      if (!nl.includes("bahrain")) {
        hu.addInterval(store, `HB_AFSH_${pad2(i)}`, {
          adm_level: 1, endonym: endo, geom: g, name: disp, source: meta.sources.safavid_plate,
          t_end: ts_qaj0, t_start: ts_afsh0
        }, { cross_region_key: crk_map[nl] || null });
      }
    }

    for (let i = 0; i < tbls.qajar_specs.length; i++) {
      let [nm, endo, kws] = tbls.qajar_specs[i];
      let g = await ugKw("IRN", kws);
      if (g) {
        hu.addInterval(store, `HB_QAJAR_${pad2(i)}`, {
          adm_level: 1, endonym: endo, geom: g, name: nm, source: meta.sources.qajar_hgis,
          t_end: ts_pahlavi, t_start: ts_qaj0
        });
      }
    }

    // Qajar Iran Velayats / Provinces at ADM2 (1848-1956, handing off cleanly to IRN_ADM2 at 1956)
    let irn1_map = gb1.IRN || {};
    let qajar_a2_names = Object.keys(irn1_map).sort();
    let ts_qaj_a2_0 = uf_time.dateToTs(1848, 1, 1);
    let ts_irn56 = uf_time.dateToTs(1956, 1, 1);
    for (let i = 0; i < qajar_a2_names.length; i++) {
      let inm = qajar_a2_names[i];
      hu.addInterval(store, `HB_QAJAR_A2_${pad2(i)}`, {
        adm_level: 2, endonym: endo_res.resolveModernAdm1("IRN", inm), geom: irn1_map[inm],
        name: `${inm} Velayat`, source: meta.sources.qajar_hgis,
        t_end: ts_irn56, t_start: ts_qaj_a2_0
      });
    }

    // 2. Transcaucasia: Early Modern Kingdoms & Khanates (1453-1801/1828), Imperiia (1801-1918), & 1918-1922 Republics
    let tc_hist_specs = [
      ["HB_TC_HIST_KARTLI", "Kingdom of Kartli", "ქართლის სამეფო", await hu.uUnion([await ugKw("GEO", ["tbilisi", "shida kartli", "kvemo kartli", "mtskheta", "samtskhe"])]), 1453, 1801],
      ["HB_TC_HIST_KAKHETI", "Kingdom of Kakheti", "კახეთის სამეფო", await ugKw("GEO", ["kakheti"]), 1465, 1801],
      ["HB_TC_HIST_IMERETI", "Kingdom of Imereti and Western Georgia", "იმერეთის სამეფო", await ugKw("GEO", ["imereti", "guria", "samegrelo", "racha", "abkhazia", "adjara"]), 1453, 1810],
      ["HB_TC_HIST_ERIVAN", "Erivan and Nakhichevan Khanates", "Երևանի և Նախիջևանի խանություններ", await hu.uUnion([await hu.uUnion(Object.values(gb1.ARM || {})), await ugKw("AZE", ["nakhchivan"])]), 1502, 1828],
      ["HB_TC_HIST_SHIRVAN", "Shirvan, Baku and Quba Khanates", "Şirvan və Quba xanlıqları", await ugKw("AZE", ["absheron", "daglig", "quba", "lankaran"]), 1502, 1813],
      ["HB_TC_HIST_KARABAKH", "Karabakh and Ganja Khanates", "Qarabağ və Gəncə xanlıqları", await ugKw("AZE", ["ganja", "kalbajar", "yukhari", "aran", "shaki"]), 1502, 1813]
    ];
    for (let i = 0; i < tc_hist_specs.length; i++) {
      let [uid, nm, endo, g, y0, y1] = tc_hist_specs[i];
      if (g) {
        hu.addInterval(store, uid, {
          adm_level: 1, endonym: endo, geom: g, name: nm, source: meta.sources.imperiia_gruz,
          t_end: uf_time.dateToTs(y1, 1, 1), t_start: uf_time.dateToTs(y0, 1, 1)
        });
      }
    }

    let gruz_feats = await hu.loadGeojsonFeats(path.join(hu.HB_SG, "worker_4_early_modern_imperial", "imperiia_transcaucasia_1820s_gruzinskaia_guberniya.geojson"), hb_union, 100.0);
    let gruz_u = await hu.uUnion(gruz_feats.filter(function (x) { return x[2] >= 0.15; }).map(function (x) { return x[1]; }));
    if (gruz_u) {
      hu.addInterval(store, "HB_IMP20_GRUZ", {
        adm_level: 1, endonym: "Грузинская губерния", geom: gruz_u,
        name: "Georgia Governorate (Gruzinskaia Guberniya)", source: meta.sources.imperiia_gruz,
        t_end: uf_time.dateToTs(1840, 1, 1), t_start: uf_time.dateToTs(1801, 1, 1)
      });
    }

    let imp20_endo = meta.historical_endonyms.imperiia_1820s || {};
    let imp20_disp = tbls.imp20_disp;
    let imp20_drop = new Set(["tarki", "vladikavkaz", "iuzhnoj dagestan"]);
    let khanate_a1_kws = ["karabakh", "tamysh", "talysh", "sheki", "shirvan", "baku", "kuba", "quba", "derbent", "erivan", "nakhichevan", "mingrel", "imeret", "guria", "abkhaz", "elisuj"];
    let imp20_feats = await hu.loadGeojsonFeats(path.join(hu.HB_SG, "worker_4_early_modern_imperial", "imperiia_transcaucasia_1820s_uezdy_khanates.geojson"), hb_union, 50.0);
    for (let i = 0; i < imp20_feats.length; i++) {
      let [pr, g, frac] = imp20_feats[i];
      let raw_nm = String(pr.Name_trs || "").trim();
      let nm = hu.cleanLatinDisplay(raw_nm);
      if (!nm || imp20_drop.has(nm.toLowerCase()) || frac < 0.25) continue;
      let disp = imp20_disp[raw_nm] || imp20_disp[nm] || nm;
      let endo = imp20_endo[raw_nm] || imp20_endo[nm] || nm;
      if (khanate_a1_kws.some(function (kw) { return raw_nm.toLowerCase().includes(kw) || disp.toLowerCase().includes(kw); })) {
        hu.addInterval(store, `HB_IMP20_KHAN_${pad2(i)}`, {
          adm_level: 1, endonym: endo, geom: g, name: `${disp} (Transcaucasia)`,
          source: meta.sources.imperiia_1820s, t_end: uf_time.dateToTs(1840, 1, 1), t_start: uf_time.dateToTs(1801, 1, 1)
        });
      }
      hu.addInterval(store, `HB_IMP20_${pad2(i)}`, {
        adm_level: 2, endonym: endo, geom: g, name: `${disp} (Transcaucasia)`,
        source: meta.sources.imperiia_1820s, t_end: uf_time.dateToTs(1846, 1, 1), t_start: uf_time.dateToTs(1801, 1, 1)
      });
    }

    let imp56_feats = await hu.loadGeojsonFeats(path.join(hu.HB_SG, "worker_4_early_modern_imperial", "imperiia_transcaucasia_1856_provinces.geojson"), hb_union, 100.0);
    for (let i = 0; i < imp56_feats.length; i++) {
      let [pr, g, frac] = imp56_feats[i];
      let nm = hu.cleanLatinDisplay(pr.Name_eng || "");
      if (!nm || frac < 0.20) continue;
      hu.addInterval(store, `HB_IMP56_${pad2(i)}`, {
        adm_level: 1, endonym: (meta.historical_endonyms.imperiia_1856 || {})[nm] || nm,
        geom: g, name: `${nm} Governorate`, source: meta.sources.imperiia_1856,
        t_end: uf_time.dateToTs(1868, 1, 1), t_start: uf_time.dateToTs(1840, 1, 1)
      }, { cross_region_key: crk_map[nm.toLowerCase()] || null });
    }

    let imp97_feats = await hu.loadGeojsonFeats(path.join(hu.HB_SG, "worker_4_early_modern_imperial", "imperiia_transcaucasia_1897_guberniyas.geojson"), hb_union, 100.0);
    for (let i = 0; i < imp97_feats.length; i++) {
      let [pr, g, frac] = imp97_feats[i];
      let nm = hu.cleanLatinDisplay(pr.NAMEENG || "");
      let rus = String(pr.NAMERUS || "").trim();
      if (!nm || nm.toLowerCase().includes("dagestan") || nm.toLowerCase().includes("chernomor") || frac < 0.25) continue;
      let t0 = uf_time.dateToTs(nm.toLowerCase().includes("kars") ? 1878 : 1868, 1, 1);
      hu.addInterval(store, `HB_IMP97_${pad2(i)}`, {
        adm_level: 1, endonym: rus || (meta.historical_endonyms.imperiia_1897 || {})[nm] || nm,
        geom: g, name: nm, source: meta.sources.imperiia_1897,
        t_end: uf_time.dateToTs(1918, 4, 22), t_start: t0
      }, { cross_region_key: crk_map[nm.toLowerCase()] || null });
    }

    // Transcaucasia Imperial ADM2 Uezds (1846-1918) + 1918-1922 Independent Republics
    let ts_imp_a2_0 = uf_time.dateToTs(1846, 1, 1);
    let ts_tc18_0 = uf_time.dateToTs(1918, 4, 22);
    let ts_tc22_1 = uf_time.dateToTs(1922, 12, 30);
    let tc_a2_files = [
      ["GEO", path.join(hu.HB_GB, "GEO_ADM2.geojson"), "shapeName"],
      ["ARM", path.join(hu.HB_GB, "ARM_ADM2.geojson"), "shapeName"],
      ["AZE", path.join(hu.HB_SG, "worker_6_modern_evolution", "gadm41_AZE_2.geojson"), "NAME_2"]
    ];
    for (let ti = 0; ti < tc_a2_files.length; ti++) {
      let [iso_t, fp_t, fld_t] = tc_a2_files[ti];
      let tf = await hu.loadGeojsonFeats(fp_t, hb_union, 0.5);
      for (let i = 0; i < tf.length; i++) {
        let nm_u = hu.cleanLatinDisplay(tf[i][0][fld_t] || "");
        if (!nm_u) continue;
        hu.addInterval(store, `HB_IMP97_A2_${iso_t}_${pad2(i)}`, {
          adm_level: 2, endonym: endo_res.resolveModernAdm2(iso_t, nm_u, tf[i][1]), geom: tf[i][1],
          name: `${nm_u} Uezd`, source: meta.sources.imperiia_1897,
          t_end: ts_tc22_1, t_start: ts_imp_a2_0
        });
      }
    }

    for (let [iso_r, idx_start] of [["GEO", 0], ["ARM", 20], ["AZE", 40]]) {
      let r_entries = Object.entries(gb1[iso_r] || {}).sort(function (a, b) { return a[0].localeCompare(b[0]); });
      for (let i = 0; i < r_entries.length; i++) {
        let [rnm, rg] = r_entries[i];
        hu.addInterval(store, `HB_TC_1918_${pad2(idx_start + i)}`, {
          adm_level: 1, endonym: endo_res.resolveModernAdm1(iso_r, rnm), geom: rg, name: rnm,
          source: meta.sources.soviet_transcaucasia, t_end: ts_tc22_1, t_start: ts_tc18_0
        });
      }
    }

    // 3. Maghreb & Sahara: Unbuffered Algeria (1550-1974 + ADM2), Morocco (1912-1956 + ADM2), Tunisia ADM2, Sahara (1884-1958)
    let alg_trans_map = {
      "Beylik of the East (Constantine)": ["Beylik and Province of Constantine", "بايلك قسنطينة"],
      "Beylik of the West (Oran and Tlemcen)": ["Emirate of Mascara and Oran", "إمارة معسكر ووهران"],
      "Beylik of Titteri": ["Province of Titteri (Medea)", "إقليم التيطري (المدية)"],
      "Dar al-Sultan (Algiers)": ["Province of Algiers (Military Administration)", "إقليم الجزائر"]
    };
    let dza_north = await ugKw("DZA", ["algiers", "blida", "tipaza", "boumerdes", "tizi", "bouira", "medea", "chlef", "ain defla", "djelfa", "msila", "oran", "tlemcen", "temouchent", "bel abbes", "mostaganem", "relizane", "mascara", "saida", "naama", "bayadh", "tiaret", "tissemsilt", "constantine", "annaba", "skikda", "jijel", "bejaia", "setif", "bordj", "batna", "khenchela", "tebessa", "oum", "guelma", "souk", "tarf", "mila", "biskra", "ouled djellal", "m'ghair"]);
    let dza_clip = dza_north || (await hu.uUnion(Object.values(gb1.DZA || {}))) || hb_union;
    let alg_endo_tbl = meta.historical_endonyms.algeria_ottoman || {};
    let p_alg_feats = await hu.loadGeojsonFeats(path.join(hu.HB_PLATES, "africa_algeria_ottoman", "africa_algeria_ottoman.geojson"), dza_clip, 50.0);
    for (let i = 0; i < p_alg_feats.length; i++) {
      let [pr, g] = p_alg_feats[i];
      let nm = hu.cleanLatinDisplay(pr.name || "");
      if (!nm) continue;
      let endo_alg = alg_endo_tbl[nm.replace(/ and /g, " & ")] || alg_endo_tbl[nm] || nm;
      hu.addInterval(store, `HB_OTT_ALG_${pad2(i)}`, {
        adm_level: 1, endonym: endo_alg, geom: g, name: nm, source: meta.sources.ottoman_algeria,
        t_end: uf_time.dateToTs(1830, 7, 5), t_start: uf_time.dateToTs(1550, 1, 1)
      });
      let [tr_nm, tr_endo] = alg_trans_map[nm] || [nm, endo_alg];
      hu.addInterval(store, `HB_DZA_TRANS_${pad2(i)}`, {
        adm_level: 1, endonym: tr_endo, geom: g, name: tr_nm, source: meta.sources.france_algeria,
        t_end: uf_time.dateToTs(1848, 12, 9), t_start: uf_time.dateToTs(1830, 7, 5)
      });
    }

    let dza_3 = [
      ["Department of Algiers", "Département d'Alger", ["algiers", "blida", "tipaza", "boumerdes", "tizi ouzou", "bouira", "medea", "chlef", "ain defla", "djelfa", "msila"]],
      ["Department of Oran", "Département d'Oran", ["oran", "tlemcen", "ain temouchent", "sidi bel abbes", "mostaganem", "relizane", "mascara", "saida", "naama", "bayadh", "tiaret", "tissemsilt"]],
      ["Department of Constantine", "Département de Constantine", ["constantine", "annaba", "skikda", "jijel", "bejaia", "setif", "bordj", "batna", "khenchela", "tebessa", "oum bouaghi", "guelma", "souk ahras", "tarf", "mila", "biskra"]]
    ];
    for (let i = 0; i < dza_3.length; i++) {
      let [nm, endo, kws] = dza_3[i];
      let g = await ugKw("DZA", kws);
      if (g) {
        hu.addInterval(store, `HB_DZA_FR_${pad2(i)}`, {
          adm_level: 1, endonym: endo, geom: g, name: nm, source: meta.sources.france_algeria,
          t_end: uf_time.dateToTs(1962, 7, 5), t_start: uf_time.dateToTs(1848, 12, 9)
        });
      }
    }
    let g_sud = await ugKw("DZA", ["tamanrasset", "adrar", "bechar", "tindouf", "ouargla", "ghardaia", "oued", "illizi", "laghouat"]);
    if (g_sud) {
      hu.addInterval(store, "HB_DZA_FR_SUD", {
        adm_level: 1, endonym: "Territoires du Sud", geom: g_sud, name: "Southern Territories (Algerian Sahara)",
        source: meta.sources.france_algeria, t_end: uf_time.dateToTs(1962, 7, 5), t_start: uf_time.dateToTs(1902, 12, 24)
      });
    }
    for (let i = 0; i < tbls.dz_15.length; i++) {
      let [nm, endo, kws] = tbls.dz_15[i];
      let g = await ugKw("DZA", kws);
      if (g) {
        hu.addInterval(store, `HB_DZA_15W_${pad2(i)}`, {
          adm_level: 1, endonym: endo, geom: g, name: `${nm} Wilaya`, source: meta.sources.algeria_58,
          t_end: uf_time.dateToTs(1974, 7, 2), t_start: uf_time.dateToTs(1962, 7, 5)
        });
      }
    }

    let dza2_feats = await hu.loadGeojsonFeats(path.join(hu.HB_GB, "DZA_ADM2.geojson"), hb_union, 1.0);
    for (let i = 0; i < dza2_feats.length; i++) {
      let nm_d2 = hu.cleanLatinDisplay(dza2_feats[i][0].shapeName || "");
      if (!nm_d2) continue;
      hu.addInterval(store, `HB_DZA_FR_A2_${pad2(i)}`, {
        adm_level: 2, endonym: endo_res.resolveModernAdm2("DZA", nm_d2, dza2_feats[i][1]), geom: dza2_feats[i][1],
        name: `Arrondissement of ${nm_d2}`, source: meta.sources.france_algeria,
        t_end: uf_time.dateToTs(1974, 7, 2), t_start: uf_time.dateToTs(1848, 12, 9)
      });
    }

    // Tunisia Beylik (1705-1956) & Contrôles Civils (1884-1956 ADM2)
    let tun_bey = [
      ["Northern Tunisia (Tunis and Bizerte)", "تونس وبنزرت والوطن القبلي", ["tunis", "ariana", "ben arous", "manouba", "bizerte", "nabeul", "zaghouan"]],
      ["Northwestern Tunisia (Medjerda and Kef)", "باجة والكاف", ["beja", "jendouba", "kef", "siliana"]],
      ["Sahel and Central Tunisia (Sousse and Kairouan)", "الساحل والقيروان", ["sousse", "monastir", "mahdia", "kairouan"]],
      ["Central-South Steppe and Sfax", "صفاقس والقصرين وقفصة", ["sfax", "kasserine", "sidi bouzid", "gafsa"]],
      ["Southern Arad and Djerid (Gabes and Tozeur)", "الأعراض والجريد", ["gabes", "medenine", "tataouine", "tozeur", "kebili"]]
    ];
    for (let i = 0; i < tun_bey.length; i++) {
      let [nm, endo, kws] = tun_bey[i];
      let g = await ugKw("TUN", kws);
      if (g) {
        hu.addInterval(store, `HB_TUN_BEY_${pad2(i)}`, {
          adm_level: 1, endonym: endo, geom: g, name: nm, source: meta.sources.tunisia_beylik,
          t_end: uf_time.dateToTs(1956, 3, 20), t_start: uf_time.dateToTs(1705, 7, 15)
        });
      }
    }
    let tun1_entries = Object.entries(gb1.TUN || {}).sort(function (a, b) { return a[0].localeCompare(b[0]); });
    for (let i = 0; i < tun1_entries.length; i++) {
      let [tnm, tg] = tun1_entries[i];
      hu.addInterval(store, `HB_TUN_CC_A2_${pad2(i)}`, {
        adm_level: 2, endonym: endo_res.resolveModernAdm1("TUN", tnm), geom: tg, name: `Contrôle Civil de ${tnm}`,
        source: meta.sources.tunisia_beylik, t_end: uf_time.dateToTs(1956, 3, 20), t_start: uf_time.dateToTs(1884, 10, 4)
      });
    }

    // Morocco Régions (1912-1956 ADM2) & Spanish Sahara (1884-1958 ADM1)
    let mar1_entries = Object.entries(gb1.MAR || {}).sort(function (a, b) { return a[0].localeCompare(b[0]); });
    for (let i = 0; i < mar1_entries.length; i++) {
      let [mnm, mg] = mar1_entries[i];
      hu.addInterval(store, `HB_MAR_PROT_FR_A2_${pad2(i)}`, {
        adm_level: 2, endonym: endo_res.resolveModernAdm1("MAR", mnm), geom: mg, name: `Région de ${mnm}`,
        source: meta.sources.morocco_hist, t_end: uf_time.dateToTs(1956, 3, 2), t_start: uf_time.dateToTs(1912, 3, 30)
      });
    }

    let esh1 = gb1.ESH || {};
    let g_saguia = await hu.uUnion([esh1["El-Aaiún"] || esh1.Laayoune || esh1["Es-Semara"], esh1["Boujdour"]].filter(Boolean));
    let g_rio = esh1["Oued Ed-Dahab"] || esh1["Oued ed-Dahab"] || (await hu.uUnion(Object.values(esh1)));
    let ohm_mag = await hu.loadGeojsonFeats(path.join(hu.HB_SG, "worker_4_early_modern_imperial", "ohm_maghreb_egypt_sudan_1500_1918.geojson"), hb_union, 50.0);
    for (let i = 0; i < ohm_mag.length; i++) {
      let nm = String(ohm_mag[i][0].name || "").toLowerCase();
      if (nm.includes("saguia")) g_saguia = g_saguia || ohm_mag[i][1];
      else if (nm.includes("rio de oro") || nm.includes("río de oro")) g_rio = ohm_mag[i][1];
    }
    if (g_rio) {
      hu.addInterval(store, "HB_ESH_HIST_RIO", {
        adm_level: 1, endonym: "وادي الذهب (Río de Oro)", geom: g_rio, name: "Colony of Río de Oro",
        source: meta.sources.western_sahara, t_end: uf_time.dateToTs(1958, 1, 12), t_start: uf_time.dateToTs(1884, 12, 26)
      });
    }
    if (g_saguia) {
      hu.addInterval(store, "HB_ESH_HIST_SAG", {
        adm_level: 1, endonym: "الساقية الحمراء", geom: g_saguia, name: "Saguia el-Hamra",
        source: meta.sources.western_sahara, t_end: uf_time.dateToTs(1958, 1, 12), t_start: uf_time.dateToTs(1904, 4, 8)
      });
    }

    // 4. Arabia, Gulf & 1918-1920 Levant (unbuffered clean boundaries; Qatar/Bahrain/Asir/Arab Kingdom of Syria)
    let qat_u = await hu.uUnion(Object.values(gb1.QAT || {}));
    if (qat_u) {
      hu.addInterval(store, "HB_QAT_PRE", {
        adm_level: 1, endonym: "مشيخة قطر", geom: qat_u, name: "Sheikhdom of Qatar",
        source: meta.sources.arabia_hist, t_end: uf_time.dateToTs(1972, 1, 1), t_start: uf_time.dateToTs(1868, 9, 12)
      });
    }
    let bhr_u = await hu.uUnion(Object.values(gb1.BHR || {}));
    if (bhr_u) {
      hu.addInterval(store, "HB_BHR_PRE", {
        adm_level: 1, endonym: "مشيخة البحرين", geom: bhr_u, name: "Sheikhdom of Bahrain",
        source: meta.sources.arabia_hist, t_end: uf_time.dateToTs(2002, 1, 1), t_start: uf_time.dateToTs(1783, 1, 1)
      }, { is_island: true });
    }
    let idris_asir = await ugKw("SAU", ["asir", "jazan", "bahah"]);
    if (idris_asir) {
      hu.addInterval(store, "HB_SAU_ASIR_IDR", {
        adm_level: 1, endonym: "الإمارة الإدريسية بعسير", geom: idris_asir, name: "Idrisid Emirate of Asir",
        source: meta.sources.arabia_yemen_1900, t_end: uf_time.dateToTs(1930, 11, 20), t_start: uf_time.dateToTs(1906, 1, 1)
      });
    }
    let sau_pre_a2_names = Object.keys(gb1.SAU || {}).sort();
    for (let i = 0; i < sau_pre_a2_names.length; i++) {
      let snm = sau_pre_a2_names[i];
      hu.addInterval(store, `HB_ARA_SAU_A2_${pad2(i)}`, {
        adm_level: 2, endonym: endo_res.resolveModernAdm1("SAU", snm), geom: gb1.SAU[snm], name: `${snm} Mintaqah`,
        source: meta.sources.arabia_hist, t_end: uf_time.dateToTs(1960, 1, 1), t_start: uf_time.dateToTs(1800, 1, 1)
      });
    }

    // 1918-1920 Arab Kingdom of Syria / OETA Levant transition (fills 1918-10-30..1920-07-24 cleanly)
    let syr_1918_specs = [
      ["Damascus and Hauran (Arab Kingdom of Syria)", "دولة دمشق (المملكة العربية السورية)", ["damascus", "rif dimashq", "daraa", "quneitra", "suwayda", "homs", "hama"]],
      ["Aleppo and Euphrates (Arab Kingdom of Syria)", "ولاية حلب والفرات", ["aleppo", "idlib", "raqqa", "deir", "hasakah"]],
      ["Syrian Coast (OETA West)", "الساحل السوري والعلويين", ["latakia", "tartus"]]
    ];
    let ts_oeta0 = uf_time.dateToTs(1918, 10, 30);
    let ts_mand20 = uf_time.dateToTs(1920, 7, 24);
    for (let i = 0; i < syr_1918_specs.length; i++) {
      let [nm, endo, kws] = syr_1918_specs[i];
      let g = await ugKw("SYR", kws);
      if (g) {
        hu.addInterval(store, `HB_LEV_1918_${pad2(i)}`, {
          adm_level: 1, endonym: endo, geom: g, name: nm, source: meta.sources.mandate_syr_lbn,
          t_end: ts_mand20, t_start: ts_oeta0
        });
      }
    }
    let g_lbn_1918 = await hu.uUnion(Object.values(gb1.LBN || {}));
    if (g_lbn_1918) {
      hu.addInterval(store, "HB_LEV_1918_LBN", {
        adm_level: 1, endonym: "إدارة الأراضي المحتلة (لبنان)", geom: g_lbn_1918, name: "Mount Lebanon and Beirut (OETA West)",
        source: meta.sources.mandate_syr_lbn, t_end: ts_mand20, t_start: ts_oeta0
      });
    }
  };

  let handbook_mena_early_modern = {
    extractMenaEarlyModern: extractMenaEarlyModern
  };

  if (typeof global !== "undefined") global.handbook_mena_early_modern = handbook_mena_early_modern;
  if (typeof module !== "undefined" && module.exports) module.exports = handbook_mena_early_modern;
}

