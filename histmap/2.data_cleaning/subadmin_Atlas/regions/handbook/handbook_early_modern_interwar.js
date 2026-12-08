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
    return String(arg0_text || "").replace(/[^A-Za-z0-9]+/g, "_").toUpperCase();
  };

  let bufIf = async function (arg0_g, arg1_deg) {
    if (!arg0_g) return null;
    let gb = await GeosFramework.buffer(arg0_g, arg1_deg, 16);
    //Return statement
    return gb ? await lib.repairGeom(gb) : arg0_g;
  };

  /**
   * Extracts Ottoman Eyalets/Vilayets/Levant Sanjaks-Kazas, Safavid/Qajar Iran, Algiers, Nubia, and Imperiia.
   * @alias handbook_early_modern_interwar.extractEarlyModern
   */
  let extractEarlyModern = async function (arg0_store, arg1_hb_union, arg2_meta, arg3_crk, arg4_gb1) {
    let store = arg0_store;
    let hb_union = arg1_hb_union;
    let meta = arg2_meta;
    let crk_map = arg3_crk || {};
    let gb1 = arg4_gb1 || {};
    let tbls = hu.getHandbookTables();

    // 1. Ottoman Eyalets 1609, 1795 & Vilayets 1900
    let p1609_feats = await hu.loadGeojsonFeats(path.join(hu.HB_PLATES, "ottoman_eyalets_1609", "ottoman_eyalets_1609.geojson"), hb_union, 50.0);
    let ott09_endo = meta.historical_endonyms.ottoman_1609 || {};
    for (let i = 0; i < p1609_feats.length; i++) {
      let [pr, g] = p1609_feats[i];
      let nm = hu.cleanLatinDisplay(pr.name || "");
      let nl = nm.toLowerCase();
      if (!nm || nl.includes("imereti") || nl.includes("kartli")) continue;
      let t0 = uf_time.dateToTs(1517, 1, 1);
      if (nl.includes("cyprus")) t0 = uf_time.dateToTs(1571, 8, 1);
      else if (nl.includes("tunis")) t0 = uf_time.dateToTs(1574, 9, 13);
      else if (nl.includes("tripolitania")) {
        t0 = uf_time.dateToTs(1551, 8, 15);
        g = await bufIf(g, 1.1);
      }
      if (nl.includes("anadolu")) g = await hu.uUnion([g, GeosFramework.makeBox(33.8, 41.8, 35.5, 42.2)]);
      if (nl.includes("sharifate of mecca")) g = await bufIf(g, 0.3);
      let t1 = uf_time.dateToTs(1700, 1, 1);
      if (nl.includes("tunis")) t1 = uf_time.dateToTs(1705, 7, 15);
      else if (nl.includes("tripolitania")) t1 = uf_time.dateToTs(1711, 7, 29);

      let endo = ott09_endo[nm.replace(/ and /g, " & ")] || ott09_endo[nm] || nm;
      hu.addInterval(store, `HB_OTT1609_${pad2(i)}`, {
        adm_level: 1, endonym: endo, geom: g, name: nm, source: meta.sources.ottoman_1609, t_end: t1, t_start: t0
      }, { cross_region_key: crk_map[nl] || null, is_island: hu.ISLAND_RE.test(nm) });
    }

    let ott95_tbl = meta.historical_endonyms.ottoman_1795 || {};
    let p1795_feats = await hu.loadGeojsonFeats(path.join(hu.HB_PLATES, "ottoman_eyalets_1795", "ottoman_eyalets_1795.geojson"), hb_union, 50.0);
    for (let i = 0; i < p1795_feats.length; i++) {
      let [pr, g] = p1795_feats[i];
      let raw_nm = String(pr.name || "").trim();
      let nm = hu.cleanLatinDisplay(raw_nm);
      let nl = nm.toLowerCase();
      if (!nm) continue;
      let disp = nm;
      if (nl.includes("baghdad west")) {
        disp = "Baghdad West (Euphrates and Anah) Eyalet";
        g = await bufIf(g, 0.45);
      } else if (nl.includes("hejaz") && nl.includes("jeddah")) {
        disp = "Hejaz and Jeddah (Habesh) Eyalet";
      }
      let endo = ott95_tbl[raw_nm] || ott95_tbl[nm] || ott95_tbl[nm.replace(/ and /g, " & ")];
      if (!endo) {
        let nk95 = hu.normKey(disp);
        for (let [k, v] of Object.entries(ott95_tbl)) {
          if (hu.normKey(k) === nk95) { endo = v; break; }
        }
        if (!endo) endo = disp;
      }
      let t0 = uf_time.dateToTs(nl.includes("tripolitania") ? 1835 : 1700, 1, 1);
      let t1 = uf_time.dateToTs(nl.includes("egypt") ? 1805 : 1864, 1, 1);
      hu.addInterval(store, `HB_OTT1795_${pad2(i)}`, {
        adm_level: 1, endonym: endo, geom: g, name: disp, source: meta.sources.ottoman_1795, t_end: t1, t_start: t0
      }, { cross_region_key: crk_map[nl] || null, is_island: hu.ISLAND_RE.test(disp) });
    }

    let drop_1900 = new Set(["cyprus", "khedivate of egypt", "beylik of tunis", "emirate of kuwait", "hejaz vilayet", "lahsa sanjak", "tripolitania vilayet"]);
    let p1900_feats = await hu.loadGeojsonFeats(path.join(hu.HB_PLATES, "ottoman_vilayets_1900", "ottoman_vilayets_1900.geojson"), hb_union, 40.0);
    let ott00_endo = meta.historical_endonyms.ottoman_1900 || {};
    let arab_1918_kws = ["aleppo", "beirut", "syria", "jerusalem", "mosul", "baghdad", "basra", "zor"];
    for (let i = 0; i < p1900_feats.length; i++) {
      let [pr, g] = p1900_feats[i];
      let nm = hu.cleanLatinDisplay(pr.name || "");
      let nl = nm.toLowerCase();
      if (!nm || drop_1900.has(nl)) continue;
      let t1 = arab_1918_kws.some(function (k) { return nl.includes(k); })
        ? uf_time.dateToTs(1918, 10, 30)
        : uf_time.dateToTs(1923, 10, 29);
      hu.addInterval(store, `HB_OTT1900_${pad2(i)}`, {
        adm_level: 1, endonym: ott00_endo[nm] || nm, geom: g, name: nm,
        source: meta.sources.ottoman_1900, t_end: t1, t_start: uf_time.dateToTs(1864, 1, 1)
      }, { cross_region_key: crk_map[nl] || null, is_island: hu.ISLAND_RE.test(nm) });
    }

    let sau1_gb = gb1.SAU || {};
    let qat1_gb = gb1.QAT || {};
    let hejaz_g = await hu.uUnion(
      Object.entries(sau1_gb).filter(function ([gnm]) {
        let nk = hu.normKey(gnm);
        return nk.includes("makkah") || nk.includes("madinah") || nk.includes("tabuk");
      }).map(function ([, g]) { return g; })
    );
    if (hejaz_g) {
      hu.addInterval(store, "HB_OTT1900_HEJAZ", {
        adm_level: 1, endonym: "ولاية الحجاز", geom: hejaz_g, name: "Hejaz Vilayet",
        source: meta.sources.ottoman_1900, t_end: uf_time.dateToTs(1918, 10, 30), t_start: uf_time.dateToTs(1864, 1, 1)
      });
    }
    let lahsa_g = await hu.uUnion(
      Object.entries(sau1_gb).filter(function ([gnm]) {
        return hu.normKey(gnm).includes("eastern");
      }).map(function ([, g]) { return g; }).concat(Object.values(qat1_gb))
    );
    if (lahsa_g) {
      hu.addInterval(store, "HB_OTT1900_LAHSA", {
        adm_level: 1, endonym: "سنجق الأحساء", geom: lahsa_g, name: "Lahsa Sanjak (Al-Hasa)",
        source: meta.sources.ottoman_1900, t_end: uf_time.dateToTs(1913, 5, 1), t_start: uf_time.dateToTs(1871, 5, 1)
      });
    }

    let lby_ott_names = {
      Cyrenaica: ["Mutasarrifate of Benghazi (Cyrenaica)", "متصرفية بنغازي (برقة)"],
      Fezzan: ["Fezzan Sanjak (Tripolitania Vilayet)", "سنجق فزان"],
      Tripolitania: ["Tripolitania Vilayet", "ولاية طرابلس الغرب"]
    };
    let lby_ott_feats = await hu.loadGeojsonFeats(path.join(hu.HB_SG, "worker_6_modern_evolution", "libya_three_provinces_1951_1963.geojson"), hb_union, 50.0);
    for (let i = 0; i < lby_ott_feats.length; i++) {
      let [pr, g] = lby_ott_feats[i];
      let nm = hu.cleanLatinDisplay(pr.name || "");
      if (lby_ott_names[nm]) {
        let [disp, endo] = lby_ott_names[nm];
        hu.addInterval(store, `HB_OTT1900_LBY_${pad2(i)}`, {
          adm_level: 1, endonym: endo, geom: g, name: disp, source: meta.sources.ottoman_1900,
          t_end: uf_time.dateToTs(1912, 10, 18), t_start: uf_time.dateToTs(1835, 5, 26)
        });
      }
    }

    let kwt_u = await hu.uUnion(Object.values(gb1.KWT || {}));
    if (kwt_u) {
      hu.addInterval(store, "HB_KWT_PRE_SHK", {
        adm_level: 1, endonym: "مشيخة الكويت", geom: kwt_u, name: "Sheikhdom of Kuwait",
        source: meta.sources.ohm_arabia, t_end: uf_time.dateToTs(1961, 6, 19), t_start: uf_time.dateToTs(1896, 1, 1)
      });
    }

    // 2. Ottoman Levant 1843 Districts, 1896 Sanjaks & Kazas
    let lev43_endo = meta.historical_endonyms.levant_1843 || {};
    let lev43_fix = {
      Akka: "Acre", "Bahr Tubariyeh": "Tiberias", "el-Khulil": "Hebron (Al-Khalil)",
      "el-Kuds": "Jerusalem (Al-Quds)", "el-Kuneiterah": "Quneitra", "el-Ludd": "Lydda",
      "en-Nasirah": "Nazareth", "er-Ramleh": "Ramla", Ghuzzeh: "Gaza",
      Merjayuur: "Marjayoun", Nabulus: "Nablus", Yafa: "Jaffa"
    };
    let merged_1843 = {};
    let p1843_feats = await hu.loadGeojsonFeats(path.join(hu.HB_SG, "worker_4_early_modern_imperial", "hdv_palestine_1843_districts_1843.geojson"), hb_union, 5.0);
    for (let i = 0; i < p1843_feats.length; i++) {
      let [pr, g] = p1843_feats[i];
      let raw_nm = String(pr.name || "").trim();
      if (pr.id === 15 && raw_nm.toLowerCase().includes("tubariyeh")) continue;
      let nm = hu.cleanLatinDisplay(raw_nm);
      if (!nm) continue;
      if (!merged_1843[nm]) merged_1843[nm] = [];
      merged_1843[nm].push(g);
    }
    let idx_1843 = 0;
    for (let nm of Object.keys(merged_1843).sort()) {
      let ug = await hu.uUnion(merged_1843[nm]);
      if (!ug) { idx_1843++; continue; }
      let disp = lev43_fix[nm] || nm;
      let endo = lev43_endo[nm] || lev43_endo[disp] || nm;
      hu.addInterval(store, `HB_LEV1843_${pad2(idx_1843)}`, {
        adm_level: 2, endonym: endo, geom: ug, name: `${disp} District`, source: meta.sources.levant_1843,
        t_end: uf_time.dateToTs(1864, 1, 1), t_start: uf_time.dateToTs(1831, 1, 1)
      });
      idx_1843++;
    }

    let sanjak_ar = {
      beyrouth: "لواء بيروت", "sandjak d'akka": "لواء عكا", "sandjak de damas": "لواء الشام",
      "sandjak de hamah": "لواء حماة", "sandjak de lataqiyeh": "لواء اللاذقية",
      "sandjak de maan": "لواء معان", "sandjak de nablus": "لواء نابلس",
      "sandjak de tripoli": "لواء طرابلس", "sandjak du hauran": "لواء حوران"
    };
    let p1896_s_feats = await hu.loadGeojsonFeats(path.join(hu.HB_SG, "worker_4_early_modern_imperial", "hdv_palestine_1896_sanjak_1896.geojson"), hb_union, 5.0);
    for (let i = 0; i < p1896_s_feats.length; i++) {
      let [pr, g] = p1896_s_feats[i];
      let nm = hu.cleanLatinDisplay(pr.name || "");
      if (!nm && i === 4) nm = "Sandjak de Nablus";
      if (!nm) continue;
      let disp = nm.replace("Sandjak de ", "Sanjak of ").replace("Sandjak du ", "Sanjak of ").replace("Sandjak d'", "Sanjak of ");
      if (disp === "BEYROUTH") disp = "Sanjak of Beirut";
      hu.addInterval(store, `HB_LEV1896_SNJ_${pad2(i)}`, {
        adm_level: 2, endonym: sanjak_ar[nm.toLowerCase()] || disp, geom: g, name: disp,
        source: meta.sources.levant_1896, t_end: uf_time.dateToTs(1918, 10, 30), t_start: uf_time.dateToTs(1864, 1, 1)
      });
    }

    let lev96_endo = meta.historical_endonyms.levant_1896_kaza || {};
    let lev96_fix = tbls.lev96_fix;
    let p1896_k_feats = await hu.loadGeojsonFeats(path.join(hu.HB_SG, "worker_4_early_modern_imperial", "hdv_palestine_1896_kaza_1896.geojson"), hb_union, 2.0);
    for (let i = 0; i < p1896_k_feats.length; i++) {
      let [pr, g] = p1896_k_feats[i];
      let nm = hu.cleanLatinDisplay(pr.name || "");
      if (!nm) {
        let c = await GeosFramework.centroid(g);
        nm = (c && c[0] > 35.8) ? "Kaza of Damascus" : "Kaza of Nablus";
      }
      let disp = nm.replace("Caza de ", "Kaza of ").replace("Casa de ", "Kaza of ");
      disp = lev96_fix[disp] || disp;
      let endo = lev96_endo[nm] || lev96_endo[disp] || disp;
      hu.addInterval(store, `HB_LEV1896_KAZ_${pad2(i)}`, {
        adm_level: 3, endonym: endo, geom: g, name: disp, source: meta.sources.levant_1896,
        t_end: uf_time.dateToTs(1918, 10, 30), t_start: uf_time.dateToTs(1864, 1, 1)
      });
    }

    // 3. Regency of Algiers, Tunisia Beylik, Ottoman Nubia
    let alg_trans_map = {
      "Beylik of the East (Constantine)": ["Beylik and Province of Constantine", "بايلك قسنطينة"],
      "Beylik of the West (Oran and Tlemcen)": ["Emirate of Mascara and Oran", "إمارة معسكر ووهران"],
      "Beylik of Titteri": ["Province of Titteri (Medea)", "إقليم التيطري (المدية)"],
      "Dar al-Sultan (Algiers)": ["Province of Algiers (Military Administration)", "إقليم الجزائر"]
    };
    let dza_clip = (await hu.uUnion(Object.values(gb1.DZA || {}))) || hb_union;
    let alg_endo_tbl = meta.historical_endonyms.algeria_ottoman || {};
    let p_alg_feats = await hu.loadGeojsonFeats(path.join(hu.HB_PLATES, "africa_algeria_ottoman", "africa_algeria_ottoman.geojson"), hb_union, 50.0);
    for (let i = 0; i < p_alg_feats.length; i++) {
      let [pr, g] = p_alg_feats[i];
      let nm = hu.cleanLatinDisplay(pr.name || "");
      if (!nm) continue;
      let endo_alg = alg_endo_tbl[nm.replace(/ and /g, " & ")] || alg_endo_tbl[nm] || nm;
      let g_alg = await lib.clipGeom(await bufIf(g, 3.2), dza_clip);
      hu.addInterval(store, `HB_OTT_ALG_${pad2(i)}`, {
        adm_level: 1, endonym: endo_alg, geom: g_alg, name: nm, source: meta.sources.ottoman_algeria,
        t_end: uf_time.dateToTs(1830, 7, 5), t_start: uf_time.dateToTs(1550, 1, 1)
      });
      let [tr_nm, tr_endo] = alg_trans_map[nm] || [nm, endo_alg];
      hu.addInterval(store, `HB_DZA_TRANS_${pad2(i)}`, {
        adm_level: 1, endonym: tr_endo, geom: g, name: tr_nm, source: meta.sources.france_algeria,
        t_end: uf_time.dateToTs(1848, 12, 9), t_start: uf_time.dateToTs(1830, 7, 5)
      });
    }

    let ugKwEm = async function (iso, kws) {
      let gb = gb1[iso] || {};
      let gs = [];
      for (let [gnm, geom] of Object.entries(gb)) {
        if (hu.kwMatch(gnm, kws)) gs.push(geom);
      }
      //Return statement
      return hu.uUnion(gs);
    };

    let tun_bey = [
      ["Northern Tunisia (Tunis and Bizerte)", "تونس وبنزرت والوطن القبلي", ["tunis", "ariana", "ben arous", "manouba", "bizerte", "nabeul", "zaghouan"]],
      ["Northwestern Tunisia (Medjerda and Kef)", "باجة والكاف", ["beja", "jendouba", "kef", "siliana"]],
      ["Sahel and Central Tunisia (Sousse and Kairouan)", "الساحل والقيروان", ["sousse", "monastir", "mahdia", "kairouan"]],
      ["Central-South Steppe and Sfax", "صفاقس والقصرين وقفصة", ["sfax", "kasserine", "sidi bouzid", "gafsa"]],
      ["Southern Arad and Djerid (Gabes and Tozeur)", "الأعراض والجريد", ["gabes", "medenine", "tataouine", "tozeur", "kebili"]]
    ];
    for (let i = 0; i < tun_bey.length; i++) {
      let [nm, endo, kws] = tun_bey[i];
      let g = await ugKwEm("TUN", kws);
      if (g) {
        hu.addInterval(store, `HB_TUN_BEY_${pad2(i)}`, {
          adm_level: 1, endonym: endo, geom: g, name: nm, source: meta.sources.tunisia_beylik,
          t_end: uf_time.dateToTs(1956, 3, 20), t_start: uf_time.dateToTs(1705, 7, 15)
        });
      }
    }

    let p_nub_feats = await hu.loadGeojsonFeats(path.join(hu.HB_PLATES, "africa_ne_1600_funj", "africa_ne_1600_funj.geojson"), hb_union, 50.0);
    for (let i = 0; i < p_nub_feats.length; i++) {
      let [pr, g] = p_nub_feats[i];
      let nm = hu.cleanLatinDisplay(pr.name || "");
      let nl = nm.toLowerCase();
      if (!nl.includes("berberistan") && !nl.includes("habesh")) continue;
      let endo = nl.includes("berberistan") ? "إيالة بربرستان (النوبة السفلى)" : "إيالة الحبش";
      hu.addInterval(store, `HB_OTT_NUB_${pad2(i)}`, {
        adm_level: 1, endonym: endo, geom: g, name: nm, source: meta.sources.ottoman_nubia,
        t_end: uf_time.dateToTs(1821, 1, 1), t_start: uf_time.dateToTs(1557, 1, 1)
      }, { cross_region_key: crk_map[nl] || null });
    }

    // 4. Safavid & Qajar Iran
    let saf_endo_tbl = meta.historical_endonyms.safavid_iran_1660 || {};
    let p_saf_feats = await hu.loadGeojsonFeats(path.join(hu.HB_PLATES, "safavid_iran_1660", "safavid_iran_1660.geojson"), hb_union, 50.0);
    for (let i = 0; i < p_saf_feats.length; i++) {
      let [pr, g] = p_saf_feats[i];
      let nm = hu.cleanLatinDisplay(pr.name || "");
      let nl = nm.toLowerCase();
      if (!nm || nl.includes("dasht-e") || nl.includes("kartli")) continue;
      let t1 = uf_time.dateToTs(nl.includes("bahrain") ? 1717 : 1795, 1, 1);
      let disp = nl.includes("safavid mamalek") ? "Bahrain Province" : nm;
      let endo = saf_endo_tbl[nm.replace(/ and /g, " & ")] || saf_endo_tbl[nm] || nm;
      hu.addInterval(store, `HB_SAF_${pad2(i)}`, {
        adm_level: 1, endonym: endo, geom: g, name: disp, source: meta.sources.safavid_plate,
        t_end: t1, t_start: uf_time.dateToTs(1502, 1, 1)
      }, { cross_region_key: crk_map[nl] || null, is_island: hu.ISLAND_RE.test(nm) });
    }

    let irn1 = gb1.IRN || {};
    for (let i = 0; i < tbls.qajar_specs.length; i++) {
      let [nm, endo, kws] = tbls.qajar_specs[i];
      let g = await hu.uUnion(
        Object.entries(irn1).filter(function ([gnm]) { return hu.kwMatch(gnm, kws); }).map(function ([, gm]) { return gm; })
      );
      if (g) {
        hu.addInterval(store, `HB_QAJAR_${pad2(i)}`, {
          adm_level: 1, endonym: endo, geom: g, name: nm, source: meta.sources.qajar_hgis,
          t_end: uf_time.dateToTs(1937, 1, 1), t_start: uf_time.dateToTs(1795, 1, 1)
        });
      }
    }

    // 5. Russian Imperial Transcaucasia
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
  };

  /**
   * Extracts French Algeria, Egypt mudiriyas, Sudan provinces, Mandate Levant, Cyprus, and Soviet Transcaucasia.
   * @alias handbook_early_modern_interwar.extractInterwarAndSoviet
   */
  let extractInterwarAndSoviet = async function (arg0_store, arg1_hb_union, arg2_meta, arg3_gb1) {
    let store = arg0_store;
    let hb_union = arg1_hb_union;
    let meta = arg2_meta;
    let gb1 = arg3_gb1 || {};
    let tbls = hu.getHandbookTables();

    let ugKw = async function (iso, kws) {
      let gb = gb1[iso] || {};
      let gs = [];
      for (let [nm, g] of Object.entries(gb)) {
        if (hu.kwMatch(nm, kws)) gs.push(g);
      }
      //Return statement
      return hu.uUnion(gs);
    };

    // 1. French Algeria 3 Departments & 15 Wilayas
    let dza_3 = [
      ["Department of Algiers", "Département d'Alger", ["algiers", "blida", "tipaza", "boumerdes", "tizi ouzou", "bouira", "medea", "chlef", "ain defla", "djelfa", "msila"]],
      ["Department of Oran", "Département d'Oran", ["oran", "tlemcen", "ain temouchent", "sidi bel abbes", "mostaganem", "relizane", "mascara", "saida", "naama", "bayadh", "tiaret", "tissemsilt"]],
      ["Department of Constantine", "Département de Constantine", ["constantine", "annaba", "skikda", "jijel", "bejaia", "setif", "bordj", "batna", "khenchela", "tebessa", "oum bouaghi", "guelma", "souk ahras", "tarf", "mila", "biskra"]]
    ];
    for (let i = 0; i < dza_3.length; i++) {
      let [nm, endo, kws] = dza_3[i];
      let g = await ugKw("DZA", kws);
      if (g) hu.addInterval(store, `HB_DZA_FR_${pad2(i)}`, { adm_level: 1, endonym: endo, geom: g, name: nm, source: meta.sources.france_algeria, t_end: uf_time.dateToTs(1962, 7, 5), t_start: uf_time.dateToTs(1848, 12, 9) });
    }
    let g_sud = await ugKw("DZA", ["tamanrasset", "adrar", "bechar", "tindouf", "ouargla", "ghardaia", "oued", "illizi", "laghouat"]);
    if (g_sud) {
      hu.addInterval(store, "HB_DZA_FR_SUD", { adm_level: 1, endonym: "Territoires du Sud", geom: g_sud, name: "Southern Territories (Algerian Sahara)", source: meta.sources.france_algeria, t_end: uf_time.dateToTs(1962, 7, 5), t_start: uf_time.dateToTs(1902, 12, 24) });
    }
    for (let i = 0; i < tbls.dz_15.length; i++) {
      let [nm, endo, kws] = tbls.dz_15[i];
      let g = await ugKw("DZA", kws);
      if (g) hu.addInterval(store, `HB_DZA_15W_${pad2(i)}`, { adm_level: 1, endonym: endo, geom: g, name: `${nm} Wilaya`, source: meta.sources.algeria_58, t_end: uf_time.dateToTs(1974, 7, 2), t_start: uf_time.dateToTs(1962, 7, 5) });
    }

    // 2. Egypt 3 Mudiriya Macro-Regions & 19 CAPMAS Mudiriyas
    let egy_3 = [
      ["Cairo, Alexandria and Canal Governorates", "محافظات القاهرة والإسكندرية والقناة", ["cairo", "alexandria", "port said", "suez"]],
      ["Lower Egypt (Delta Mudiriyas)", "مديريات الوجه البحري", ["dakahlia", "sharqia", "qalyubia", "kafr", "gharbia", "monufia", "beheira", "ismailia", "damietta"]],
      ["Upper Egypt and Frontier Mudiriyas", "مديريات الوجه القبلي والحدود", ["giza", "beni suef", "faiyum", "minya", "asyut", "sohag", "qena", "aswan", "luxor", "red sea", "new valley", "matrouh", "north sinai", "south sinai"]]
    ];
    for (let i = 0; i < egy_3.length; i++) {
      let [nm, endo, kws] = egy_3[i];
      let g = await ugKw("EGY", kws);
      if (g) hu.addInterval(store, `HB_EGY_MUD_${pad2(i)}`, { adm_level: 1, endonym: endo, geom: g, name: nm, source: meta.sources.egypt_hist, t_end: uf_time.dateToTs(1882, 1, 1), t_start: uf_time.dateToTs(1805, 1, 1) });
    }
    let egy_mud_endo = meta.historical_endonyms.egypt_mudiriyas || {};
    for (let i = 0; i < tbls.egy_mud_1882.length; i++) {
      let [nm, kws] = tbls.egy_mud_1882[i];
      let g = await ugKw("EGY", kws);
      if (g) hu.addInterval(store, `HB_EGY_MUD82_${pad2(i)}`, { adm_level: 1, endonym: egy_mud_endo[nm] || nm, geom: g, name: nm, source: meta.sources.egypt_hist, t_end: uf_time.dateToTs(1937, 1, 1), t_start: uf_time.dateToTs(1882, 1, 1) });
    }

    // 3. Sudan Historical Provinces & Pre-2011 South Sudan
    let sdn_te = [
      ["Dongola and Berber Mudiriya", "مديرية دنقلا وبربر", ["northern", "river nile"]],
      ["Khartoum and Sennar Mudiriya", "مديرية الخرطوم وسنار", ["khartoum", "gezira", "blue nile", "sennar", "white nile"]],
      ["Kordofan Mudiriya", "مديرية كردفان", ["north kordofan", "south kordofan", "west kordofan", "abyei"]],
      ["Taka and Suakin Mudiriya", "مديرية التاكا وسواكن", ["kassala", "gedaref", "red sea"]]
    ];
    for (let i = 0; i < sdn_te.length; i++) {
      let [nm, endo, kws] = sdn_te[i];
      let g = await ugKw("SDN", kws);
      if (g) hu.addInterval(store, `HB_SDN_TE_${pad2(i)}`, { adm_level: 1, endonym: endo, geom: g, name: nm, source: meta.sources.sudan_hist, t_end: uf_time.dateToTs(1885, 1, 26), t_start: uf_time.dateToTs(1821, 1, 1) });
    }
    let sdn_mh = [
      ["Omdurman and Gezira Amala", "عمالة أم درمان والجزيرة", ["khartoum", "gezira", "blue nile", "sennar", "white nile"]],
      ["Dongola Amala", "عمالة دنقلا", ["northern", "river nile"]],
      ["Kordofan Amala", "عمالة كردفان", ["north kordofan", "south kordofan", "west kordofan", "abyei"]],
      ["Darfur Amala", "عمالة دارفور", ["darfur"]],
      ["Kassala and Eastern Sudan Amala", "عمالة كسلا والشرق", ["kassala", "gedaref", "red sea"]]
    ];
    for (let i = 0; i < sdn_mh.length; i++) {
      let [nm, endo, kws] = sdn_mh[i];
      let g = await ugKw("SDN", kws);
      if (g) hu.addInterval(store, `HB_SDN_MH_${pad2(i)}`, { adm_level: 1, endonym: endo, geom: g, name: nm, source: meta.sources.sudan_hist, t_end: uf_time.dateToTs(1899, 1, 19), t_start: uf_time.dateToTs(1885, 1, 26) });
    }
    let nwf_g = await ugKw("SDN", ["northern", "north darfur", "north kordofan"]);
    if (nwf_g) {
      let g_nwf_o = (await hu.smoothOrganicGeom(await bufIf(nwf_g, 1.4), 0.20, 0.05)) || nwf_g;
      hu.addInterval(store, "HB_SDN_NWF", { adm_level: 1, endonym: "مديرية دنقلا والصحراء الشمالية", geom: g_nwf_o, name: "Northern Sudan and Nubian Desert (Dongola)", source: meta.sources.sudan_hist, t_end: uf_time.dateToTs(1916, 11, 7), t_start: uf_time.dateToTs(1899, 1, 19) });
    }

    let ssd1_map = {};
    let ssd1_feats = await hu.loadGeojsonFeats(path.join(hu.NICETHI_GB, "SSD_ADM1.geojson"), null, 5.0);
    for (let i = 0; i < ssd1_feats.length; i++) {
      let nm = hu.cleanLatinDisplay(ssd1_feats[i][0].shapeName || "");
      if (nm) ssd1_map[nm] = ssd1_feats[i][1];
    }
    let ts_ssd_start = uf_time.dateToTs(1899, 1, 19);
    let ts_ssd_1994 = uf_time.dateToTs(1994, 2, 14);
    let ts_ssd_end = uf_time.dateToTs(2011, 7, 9);
    let ssd_3prov = [
      ["Bahr el Ghazal", "بحر الغزال", ["Northern Bahr el Ghazal", "Western Bahr el Ghazal", "Lakes", "Warrap"]],
      ["Equatoria", "الاستوائية", ["Central Equatoria", "Eastern Equatoria", "Western Equatoria"]],
      ["Upper Nile", "أعالي النيل", ["Upper Nile", "Jonglei", "Unity"]]
    ];
    for (let i = 0; i < ssd_3prov.length; i++) {
      let [pnm, endo, members] = ssd_3prov[i];
      let pg = await hu.uUnion(members.map(function (m) { return ssd1_map[m]; }).filter(Boolean));
      if (pg) hu.addInterval(store, `HB_SDN_SOU_${pad2(i)}`, { adm_level: 1, endonym: endo, geom: pg, name: pnm, source: meta.sources.sudan_pre2011, t_end: ts_ssd_1994, t_start: ts_ssd_start });
    }
    let ssd1_endo = (meta.modern_adm1_endonyms || {}).SSD || {};
    let s1_names = Object.keys(ssd1_map).sort();
    for (let i = 0; i < s1_names.length; i++) {
      let snm = s1_names[i];
      hu.addInterval(store, `HB_SDN_SS1_${pad2(i)}`, { adm_level: 1, endonym: ssd1_endo[snm] || snm, geom: ssd1_map[snm], name: snm, source: meta.sources.sudan_pre2011, t_end: ts_ssd_end, t_start: ts_ssd_1994 });
    }
    let ssd2_endo = (meta.modern_adm2_endonyms || {}).SSD || {};
    let ssd2_feats = await hu.loadGeojsonFeats(path.join(hu.NICETHI_GB, "SSD_ADM2.geojson"), null, 1.0);
    for (let i = 0; i < ssd2_feats.length; i++) {
      let cnm = hu.cleanLatinDisplay(ssd2_feats[i][0].shapeName || "");
      if (cnm) hu.addInterval(store, `HB_SDN_SS2_${pad4(i)}`, { adm_level: 2, endonym: ssd2_endo[cnm] || cnm, geom: ssd2_feats[i][1], name: cnm, source: meta.sources.sudan_pre2011, t_end: ts_ssd_end, t_start: ts_ssd_1994 });
    }

    // 4. Pre-1926 & Interwar Arabia
    for (let i = 0; i < tbls.sau_pre.length; i++) {
      let [nm, endo, kws, y0, y1, m1, d1] = tbls.sau_pre[i];
      let g = await ugKw("SAU", kws);
      if (g) {
        let g_org = (await hu.smoothOrganicGeom(await bufIf(g, 0.85), 0.20, 0.05)) || g;
        hu.addInterval(store, `HB_SAU_PRE_${pad2(i)}`, { adm_level: 1, endonym: endo, geom: g_org, name: nm, source: meta.sources.arabia_yemen_1900, t_end: uf_time.dateToTs(y1, m1, d1), t_start: uf_time.dateToTs(y0, 1, 1) });
      }
    }
    for (let i = 0; i < tbls.yem_pre.length; i++) {
      let [nm, endo, kws, y0, y1, m1, d1] = tbls.yem_pre[i];
      let g = await ugKw("YEM", kws);
      if (g) {
        let g_org = (await hu.smoothOrganicGeom(await bufIf(g, 0.65), 0.20, 0.05)) || g;
        hu.addInterval(store, `HB_YEM_PRE_${pad2(i)}`, { adm_level: 1, endonym: endo, geom: g_org, name: nm, source: meta.sources.arabia_yemen_1900, t_end: uf_time.dateToTs(y1, m1, d1), t_start: uf_time.dateToTs(y0, 1, 1) }, {
          allow_remote_polity: nm.toLowerCase().includes("hadhramaut") || nm.toLowerCase().includes("mahra"),
          is_island: nm.toLowerCase().includes("socotra")
        });
      }
    }
    let omn_pre = [
      ["Muscat and Al-Batinah Coast", "مسقط والباطنة", ["muscat", "batinah"], 1749],
      ["Ash-Sharqiyah and Sur Coast", "الشرقية وصور", ["sharqiyah"], 1749],
      ["Oman Interior and Al-Buraimi", "عمان الداخل والبريمي", ["dakhliyah", "dhahirah", "buraymi", "wusta"], 1749],
      ["Dhofar Region", "ظفار", ["dhofar"], 900]
    ];
    for (let i = 0; i < omn_pre.length; i++) {
      let [nm, endo, kws, y0] = omn_pre[i];
      let g = await ugKw("OMN", kws);
      if (g) {
        let g_org = (await hu.smoothOrganicGeom(await bufIf(g, (i === 2) ? 0.25 : 0.45), 0.20, 0.05)) || g;
        hu.addInterval(store, `HB_OMN_PRE_${pad2(i)}`, { adm_level: 1, endonym: endo, geom: g_org, name: nm, source: meta.sources.arabia_yemen_1900, t_end: uf_time.dateToTs(1980, 1, 1), t_start: uf_time.dateToTs(y0, 1, 1) }, { allow_remote_polity: true });
      }
    }
    let sau_iw = [
      ["Hejaz Province", "الحجاز", ["makkah", "madinah", "tabuk"]],
      ["Najd and Northern Arabia", "نجد والشمال", ["riyadh", "qassim", "hayel", "northern borders", "jawf"]],
      ["Al-Hasa (Eastern Arabia)", "الأحساء", ["eastern"]],
      ["Asir and Najran Province", "عسير ونجران", ["asir", "bahah", "jazan", "najran"]]
    ];
    for (let i = 0; i < sau_iw.length; i++) {
      let [nm, endo, kws] = sau_iw[i];
      let g = await ugKw("SAU", kws);
      if (g) hu.addInterval(store, `HB_SAU_IW_${pad2(i)}`, { adm_level: 1, endonym: endo, geom: g, name: nm, source: meta.sources.ohm_arabia, t_end: uf_time.dateToTs(1960, 1, 1), t_start: uf_time.dateToTs(1926, 1, 8) });
    }
    let mrt_iw = [
      ["Trarza and Brakna Cercles", "Cercle du Trarza et Brakna", ["trarza", "brakna", "nouakchott", "inchiri"]],
      ["Gorgol, Assaba and Guidimaka Cercles", "Cercle du Gorgol, Assaba et Guidimaka", ["gorgol", "assaba", "guidimaka"]],
      ["Adrar, Tagant and Tiris Cercles", "Cercle de l'Adrar, Tagant et Tiris", ["adrar", "tagant", "tiris", "nouadhibou"]],
      ["Hodh Cercle", "Cercle du Hodh", ["hodh"]]
    ];
    for (let i = 0; i < mrt_iw.length; i++) {
      let [nm, endo, kws] = mrt_iw[i];
      let g = await ugKw("MRT", kws);
      if (g) hu.addInterval(store, `HB_MRT_IW_${pad2(i)}`, { adm_level: 1, endonym: endo, geom: g, name: nm, source: meta.sources.france_algeria, t_end: uf_time.dateToTs(1958, 1, 1), t_start: uf_time.dateToTs(1920, 12, 4) });
    }

    // 5. Mandate Syria & Lebanon
    let syr_st_map = {
      "ETAT DE SYRIE": ["State of Syria", "دولة سوريا"],
      "ETAT DES ALAOUITES": ["State of the Alawites", "دولة العلويين"],
      "ETAT DU DJEBEL DRUZE": ["State of Jabal al-Druze", "دولة جبل الدروز"],
      "ETAT DU GRAND LIBAN": ["Greater Lebanon", "دولة لبنان الكبير"]
    };
    let syr_st_feats = await hu.loadGeojsonFeats(path.join(hu.HB_SG, "worker_5_colonial_mandates", "dv_syria_lebanon_1926__state_borders.geojson"), hb_union, 5.0);
    for (let i = 0; i < syr_st_feats.length; i++) {
      let raw_st = String(syr_st_feats[i][0].name || "").trim();
      let [disp_st, endo_st] = syr_st_map[raw_st.toUpperCase()] || [hu.cleanLatinDisplay(raw_st), raw_st];
      hu.addInterval(store, `HB_MAND_SYRLBN_ST_${pad2(i)}`, { adm_level: 1, endonym: endo_st, geom: syr_st_feats[i][1], name: disp_st, source: meta.sources.mandate_syr_lbn, t_end: uf_time.dateToTs(1946, 4, 17), t_start: uf_time.dateToTs(1920, 7, 24) });
    }
    let syr_snj_feats = await hu.loadGeojsonFeats(path.join(hu.HB_SG, "worker_5_colonial_mandates", "dv_syria_lebanon_1926__sandjak_and_district.geojson"), hb_union, 5.0);
    for (let i = 0; i < syr_snj_feats.length; i++) {
      let [pr, g] = syr_snj_feats[i];
      let nm = hu.cleanLatinDisplay(pr.name || "");
      if (!nm) {
        let c = await GeosFramework.centroid(g);
        nm = (c && c[0] < 36.6) ? "Sandjak de Tartous" : "Sandjak d'Alep";
      }
      let disp = nm.replace("Distruct de ", "District of ").replace("District de ", "District of ").replace("District du ", "District of ").replace("Sandjak de ", "Sanjak of ").replace("Sandjak du ", "Sanjak of ").replace("Sandjak Autonome d'Alexandrette", "Autonomous Sanjak of Alexandretta").replace("Sandjak d'Alep", "Sanjak of Aleppo");
      let t1 = nm.toLowerCase().includes("alexandrette") ? uf_time.dateToTs(1939, 6, 29) : uf_time.dateToTs(1946, 4, 17);
      hu.addInterval(store, `HB_MAND_SYRLBN_A1_${pad2(i)}`, { adm_level: 2, endonym: nm.replace("Distruct", "District"), geom: g, name: disp, source: meta.sources.mandate_syr_lbn, t_end: t1, t_start: uf_time.dateToTs(1920, 7, 24) });
    }
    let syr_kaz_feats = await hu.loadGeojsonFeats(path.join(hu.HB_SG, "worker_5_colonial_mandates", "dv_syria_lebanon_1926__kaza.geojson"), hb_union, 2.0);
    for (let i = 0; i < syr_kaz_feats.length; i++) {
      let [pr, g] = syr_kaz_feats[i];
      let nm = hu.cleanLatinDisplay(pr.name || "");
      if (!nm) continue;
      let disp = nm.replace("Caza du d'", "Kaza of ").replace("Caza de ", "Kaza of ").replace("Caza du ", "Kaza of ").replace("Caza d'", "Kaza of ").replace("Casa ", "Kaza of ");
      let t1 = ["alexandrette", "antioche", "kirik khan"].some(function (k) { return nm.toLowerCase().includes(k); }) ? uf_time.dateToTs(1939, 6, 29) : uf_time.dateToTs(1946, 4, 17);
      let endo_fr = nm.replace("Distruct", "District").replace("Caza du d'", "Caza d'").replace("Casa ", "Caza de ");
      hu.addInterval(store, `HB_MAND_SYRLBN_A2_${pad2(i)}`, { adm_level: 3, endonym: endo_fr, geom: g, name: disp, source: meta.sources.mandate_syr_lbn, t_end: t1, t_start: uf_time.dateToTs(1920, 7, 24) });
    }

    // 6. Mandate Palestine
    let pal_dist_ar = { GALILEE: "لواء الجليل", GAZA: "لواء غزة", HAIFA: "لواء حيفا", JERUSALEM: "لواء القدس", LYDDA: "لواء اللد", SAMARIA: "لواء نابلس (السامرة)" };
    let titleCase = function (s) {
      return s.toLowerCase().replace(/(^|\s)([a-z])/g, function (_m, p1, p2) { return p1 + p2.toUpperCase(); });
    };
    let pal_d_feats = await hu.loadGeojsonFeats(path.join(hu.HB_SG, "worker_5_colonial_mandates", "ips_mandate_palestine_districts.geojson"), hb_union, 5.0);
    for (let i = 0; i < pal_d_feats.length; i++) {
      let nm = titleCase(hu.cleanLatinDisplay(pal_d_feats[i][0].District || ""));
      if (!nm) continue;
      hu.addInterval(store, `HB_MAND_PAL_A1_${pad2(i)}`, { adm_level: 1, endonym: pal_dist_ar[nm.toUpperCase()] || nm, geom: pal_d_feats[i][1], name: `${nm} District (Mandate Palestine)`, source: meta.sources.mandate_palestine, t_end: uf_time.dateToTs(1948, 5, 14), t_start: uf_time.dateToTs(1920, 7, 1) });
    }
    let pal_sub_ar = tbls.pal_sub_ar;
    let pal_sd_feats = await hu.loadGeojsonFeats(path.join(hu.HB_SG, "worker_5_colonial_mandates", "ips_mandate_palestine_16_subdistricts.geojson"), hb_union, 5.0);
    for (let i = 0; i < pal_sd_feats.length; i++) {
      let nm = titleCase(hu.cleanLatinDisplay(pal_sd_feats[i][0].Sub_d_nm || ""));
      if (!nm) continue;
      hu.addInterval(store, `HB_MAND_PAL_A2_${pad2(i)}`, { adm_level: 2, endonym: pal_sub_ar[nm.toLowerCase()] || nm, geom: pal_sd_feats[i][1], name: `${nm} Sub-District`, source: meta.sources.mandate_palestine, t_end: uf_time.dateToTs(1948, 5, 14), t_start: uf_time.dateToTs(1920, 7, 1) });
    }
    let pal_v_seen = {};
    let pal_v_feats = await hu.loadGeojsonFeats(path.join(hu.HB_SG, "worker_5_colonial_mandates", "ips_mandate_palestine_1945_villages_polygons.geojson"), null, 0.05);
    for (let i = 0; i < pal_v_feats.length; i++) {
      let [pr, g] = pal_v_feats[i];
      let raw_v = String(pr.IPS_Village_Na || pr.Village || pr.Village_English || "").trim();
      let nm_v = hu.cleanLatinDisplay(raw_v);
      if (!nm_v) continue;
      let sub_v = titleCase(hu.cleanLatinDisplay(pr.Sub_d_nm || ""));
      let vk = nm_v.toLowerCase();
      pal_v_seen[vk] = (pal_v_seen[vk] || 0) + 1;
      let disp_v = (pal_v_seen[vk] > 1 && sub_v) ? `${nm_v} (${sub_v})` : nm_v;
      let endo_v = String(pr.village_ar || pr.village_ar_Alaawork || "").trim() || disp_v;
      hu.addInterval(store, `HB_MAND_PAL_A3_${pad4(i)}`, { adm_level: 3, endonym: endo_v, geom: g, name: disp_v, source: meta.sources.mandate_palestine, t_end: uf_time.dateToTs(1948, 5, 14), t_start: uf_time.dateToTs(1920, 7, 1) });
    }

    // 7. Cyprus
    let cyp_endo_tbl = (meta.modern_adm1_endonyms || {}).CYP || {};
    let cyp6_feats = await hu.loadGeojsonFeats(path.join(hu.HB_SG, "worker_5_colonial_mandates", "geoboundaries_cyprus_6_districts_1878_1960.geojson"), hb_union, 5.0);
    for (let i = 0; i < cyp6_feats.length; i++) {
      let nm = hu.cleanLatinDisplay(cyp6_feats[i][0].shapeName || "");
      hu.addInterval(store, `HB_CYP_HIST_${pad2(i)}`, { adm_level: 1, endonym: cyp_endo_tbl[nm] || nm, geom: cyp6_feats[i][1], name: `${nm} District`, source: meta.sources.cyprus_brit, t_end: uf_time.dateToTs(1974, 8, 16), t_start: uf_time.dateToTs(1878, 7, 12) }, { is_island: true });
    }
    let cyp74_feats = await hu.loadGeojsonFeats(path.join(hu.HB_SG, "worker_6_modern_evolution", "cyprus_partition_1974_2025.geojson"), hb_union, 5.0);
    for (let i = 0; i < cyp74_feats.length; i++) {
      let [pr, g] = cyp74_feats[i];
      let nm = hu.cleanLatinDisplay(pr.name || "");
      let ent = String(pr.entity || "");
      if (ent.includes("Buffer") || ent.includes("Base Areas")) continue;
      let disp = ent.includes("TRNC") ? `${nm} (TRNC)` : `${nm} District`;
      let endo_key = nm;
      if (ent.includes("TRNC") && nm === "Nicosia") endo_key = "Lefkoşa";
      else if (nm.includes("Gazima")) endo_key = "Gazimağusa";
      else if (nm.includes("Güzelyurt")) endo_key = "Güzelyurt";
      else if (nm.includes("Iskele")) endo_key = "İskele";
      let t0_cyp = ent.includes("TRNC") ? uf_time.dateToTs(1975, 2, 13) : uf_time.dateToTs(1974, 8, 16);
      hu.addInterval(store, `HB_CYP_P74_${pad2(i)}`, { adm_level: 1, endonym: cyp_endo_tbl[endo_key] || disp, geom: g, name: disp, source: meta.sources.cyprus_part, t_end: null, t_start: t0_cyp }, { is_island: true });
    }

    // 8. Soviet Transcaucasia
    let sov_endo = {
      "Adjar ASSR": "Аджарская АССР",
      "Nagorno-Karabakh Autonomous Oblast (1923-1991)": "Нагорно-Карабахская АО",
      "South Ossetian Autonomous Oblast": "Юго-Осетинская АО"
    };
    let by_sov = {};
    let sov_feats = await hu.loadGeojsonFeats(path.join(hu.HB_SG, "worker_6_modern_evolution", "soviet_transcaucasia_complete_1950_1991.geojson"), hb_union, 10.0);
    for (let i = 0; i < sov_feats.length; i++) {
      let [pr, g] = sov_feats[i];
      let lvl_raw = parseInt(pr.admin_level || 3, 10);
      if (lvl_raw === 2) continue;
      let nm = hu.cleanLatinDisplay(pr.name || "");
      if (nm.toLowerCase().includes("artsakh") || nm.toLowerCase().includes("nakhchivan ar")) continue;
      let ts0 = hu.parseDateTs(pr.start_date, 1936, false);
      let ts1 = hu.parseDateTs(pr.end_date, 1991, true);
      if (ts1 <= ts0) continue;
      let adm_lvl = (lvl_raw === 3) ? 1 : 2;
      let nloc = String(pr.name_local || "").trim() || sov_endo[nm] || nm;
      let key = `${nm}|${adm_lvl}`;
      if (!by_sov[key]) by_sov[key] = [];
      by_sov[key].push([ts0, ts1, g, nloc]);
    }
    for (let key of Object.keys(by_sov).sort()) {
      let [nm, adm_s] = key.split("|");
      let adm_lvl = parseInt(adm_s, 10);
      let uid = `HB_SOV_TC_${slugUpper(nm)}`;
      let items = by_sov[key].slice().sort(function (a, b) { return a[0] - b[0]; });
      for (let i = 0; i < items.length; i++) {
        let [ts0, ts1, g, nloc] = items[i];
        hu.addInterval(store, uid, { adm_level: adm_lvl, endonym: nloc, geom: g, name: nm, source: meta.sources.soviet_transcaucasia, t_end: ts1, t_start: ts0 });
      }
    }
  };

  let handbook_early_modern_interwar = {
    extractEarlyModern: extractEarlyModern,
    extractInterwarAndSoviet: extractInterwarAndSoviet
  };

  if (typeof global !== "undefined") global.handbook_early_modern_interwar = handbook_early_modern_interwar;
  if (typeof module !== "undefined" && module.exports) module.exports = handbook_early_modern_interwar;
}
