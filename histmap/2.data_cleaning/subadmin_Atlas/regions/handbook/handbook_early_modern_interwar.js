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

    // 1. Ottoman Eyalets/Vilayets extracted cleanly in handbook_ottoman.js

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
        source: meta.sources.levant_1896, t_end: uf_time.dateToTs(1912, 1, 1), t_start: uf_time.dateToTs(1864, 1, 1)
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
        t_end: uf_time.dateToTs(1912, 1, 1), t_start: uf_time.dateToTs(1864, 1, 1)
      });
    }

    // 3. Ottoman Nubia (Berberistan / Habesh Eyalet); Algiers, Tunisia, Iran & Transcaucasia moved to handbook_mena_early_modern.js
    let p_nub_feats = await hu.loadGeojsonFeats(path.join(hu.HB_PLATES, "africa_ne_1600_funj", "africa_ne_1600_funj.geojson"), hb_union, 50.0);
    for (let i = 0; i < p_nub_feats.length; i++) {
      let [pr, g] = p_nub_feats[i];
      let nm = hu.cleanLatinDisplay(pr.name || "");
      let nl = nm.toLowerCase();
      if (!nl.includes("berberistan") && !nl.includes("habesh")) continue;
      let endo = nl.includes("berberistan") ? "إيالة بربرستان (النوبة السفلى)" : "إيالة الحبش";
      let t0_nub = nl.includes("habesh") ? uf_time.dateToTs(1699, 1, 26) : uf_time.dateToTs(1557, 1, 1);
      hu.addInterval(store, `HB_OTT_NUB_${pad2(i)}`, {
        adm_level: 1, endonym: endo, geom: g, name: nm, source: meta.sources.ottoman_nubia,
        t_end: uf_time.dateToTs(1821, 1, 1), t_start: t0_nub
      }, { cross_region_key: crk_map[nl] || null });
    }
  };

  /**
   * Extracts French Algeria interwar link, pre-2011 South Sudan, Arabia, Mauritania, Mandate Levant, Cyprus, and Soviet Transcaucasia.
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

    // 1. & 2. & 3. Algeria, Egypt & Northern Sudan moved to dedicated modules; pre-2011 South Sudan below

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

    // 4. Pre-1926 & Interwar Arabia (unbuffered geometries clipped cleanly to non-Ottoman polities)
    for (let i = 0; i < tbls.sau_pre.length; i++) {
      let [nm, endo, kws, y0, y1, m1, d1] = tbls.sau_pre[i];
      let g = await ugKw("SAU", kws);
      if (g) hu.addInterval(store, `HB_SAU_PRE_${pad2(i)}`, { adm_level: 1, endonym: endo, geom: g, name: nm, source: meta.sources.arabia_yemen_1900, t_end: uf_time.dateToTs(y1, m1, d1), t_start: uf_time.dateToTs(y0, 1, 1) });
    }
    for (let i = 0; i < tbls.yem_pre.length; i++) {
      let [nm, endo, kws, y0, y1, m1, d1] = tbls.yem_pre[i];
      let g = await ugKw("YEM", kws);
      if (g) {
        hu.addInterval(store, `HB_YEM_PRE_${pad2(i)}`, { adm_level: 1, endonym: endo, geom: g, name: nm, source: meta.sources.arabia_yemen_1900, t_end: uf_time.dateToTs(y1, m1, d1), t_start: uf_time.dateToTs(y0, 1, 1) }, {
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
      if (g) hu.addInterval(store, `HB_OMN_PRE_${pad2(i)}`, { adm_level: 1, endonym: endo, geom: g, name: nm, source: meta.sources.arabia_yemen_1900, t_end: uf_time.dateToTs(1980, 1, 1), t_start: uf_time.dateToTs(y0, 1, 1) }, { allow_remote_polity: true });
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
      if (g) hu.addInterval(store, `HB_MRT_IW_${pad2(i)}`, { adm_level: 1, endonym: endo, geom: g, name: nm, source: meta.sources.france_algeria, t_end: uf_time.dateToTs(1958, 1, 1), t_start: uf_time.dateToTs(1904, 10, 18) });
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
