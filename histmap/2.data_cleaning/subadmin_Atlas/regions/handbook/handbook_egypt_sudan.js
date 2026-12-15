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
   * Extracts Egypt, Khedivate of Egypt (1880 plates), Sudan, Darfur, and Equatoria-Horn ADM1-ADM3 divisions.
   * @alias handbook_egypt_sudan.extractEgyptAndSudan
   *
   * @param {Object} arg0_store
   * @param {Object} arg1_meta
   * @param {Object} arg2_gb1
   * @param {Object} arg3_endo_res
   */
  let extractEgyptAndSudan = async function (arg0_store, arg1_meta, arg2_gb1, arg3_endo_res) {
    //Convert from parameters
    let store = arg0_store;
    let meta = arg1_meta;
    let gb1 = arg2_gb1 || {};
    let endo_res = arg3_endo_res;

    //Declare local instance variables
    let new_town_parent = {
      "15 mayu": "tibbin",
      "badr": "saff",
      "burg al arab al gadida": "burg al arab",
      "10 ramadan": "bilbeis",
      "6 uktubar": "giza"
    };
    let plate_path = path.join(hu.HB_PLATES, "egypt_khedivate_1880", "egypt_khedivate_1880.geojson");
    let src_khed = meta.sources.egypt_khedivate_1880 || meta.sources.egypt_hist;
    let src_sdn = meta.sources.sudan_hist;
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
    // 1. Load 1880 Khedivate of Egypt & Sudan plates (no hb_union clip so Equatoria & Horn remain whole)
    let khed_feats = await hu.loadGeojsonFeats(plate_path, null, 1.0);
    let khed_by_name = {};
    for (let i = 0; i < khed_feats.length; i++) {
      let [pr, g] = khed_feats[i];
      let nm = String(pr.name || "").trim();
      let adm_l = parseInt(pr.adm_level || 1, 10);
      if (!nm) continue;
      if (!khed_by_name[adm_l]) khed_by_name[adm_l] = {};
      khed_by_name[adm_l][nm] = { endo: String(pr.endonym || nm).trim(), geom: g };
    }

    let l1_khed = khed_by_name[1] || {};
    let l2_khed = khed_by_name[2] || {};

    // 2. Egypt Proper ADM1: 1805-1888 from 1880 Khedivate plates (Port Said founded 1859-04-25)
    let egy_proper_names = [
      "Governorate of Alexandria",
      "Governorate of Rosetta",
      "Governorate of Damietta",
      "Governorate of Port Said",
      "Governorate of Arish",
      "Governorate of Suez",
      "Governorate of the Capital",
      "Governorate of Giza",
      "Mudiriyah of Beheira",
      "Mudiriyah of Gharbiya",
      "Mudiriyah of Daqahliya",
      "Mudiriyah of Menoufia",
      "Mudiriyah of Sharqia",
      "Mudiriyah of Qalyubia",
      "Mudiriyah of Fayoum",
      "Mudiriyah of Beni Suef",
      "Mudiriyah of Minya",
      "Mudiriyah of Asyut",
      "Mudiriyah of Girga",
      "Mudiriyah of Qena",
      "Mudiriyah of Esna"
    ];
    let ts_1805 = uf_time.dateToTs(1805, 5, 17);
    let ts_1859 = uf_time.dateToTs(1859, 4, 25);
    let ts_1888 = uf_time.dateToTs(1888, 1, 1);
    let ts_1937 = uf_time.dateToTs(1937, 1, 1);

    let g_portsaid = l1_khed["Governorate of Port Said"] ? l1_khed["Governorate of Port Said"].geom : null;
    let egy_proper_geoms = [];

    for (let i = 0; i < egy_proper_names.length; i++) {
      let nm = egy_proper_names[i];
      let rec = l1_khed[nm];
      if (!rec) continue;
      egy_proper_geoms.push(rec.geom);

      if (nm === "Governorate of Port Said") {
        hu.addInterval(store, `HB_EGY_KHED_${pad2(i)}`, {
          adm_level: 1, endonym: rec.endo, geom: rec.geom, name: nm,
          source: src_khed, t_end: ts_1888, t_start: ts_1859
        });
      } else if (nm === "Mudiriyah of Sharqia" && g_portsaid) {
        let g_pre59 = await hu.uUnion([rec.geom, g_portsaid]);
        hu.addInterval(store, `HB_EGY_KHED_${pad2(i)}`, {
          adm_level: 1, endonym: rec.endo, geom: g_pre59 || rec.geom, name: nm,
          source: src_khed, t_end: ts_1859, t_start: ts_1805
        });
        hu.addInterval(store, `HB_EGY_KHED_${pad2(i)}`, {
          adm_level: 1, endonym: rec.endo, geom: rec.geom, name: nm,
          source: src_khed, t_end: ts_1888, t_start: ts_1859
        });
      } else {
        hu.addInterval(store, `HB_EGY_KHED_${pad2(i)}`, {
          adm_level: 1, endonym: rec.endo, geom: rec.geom, name: nm,
          source: src_khed, t_end: ts_1888, t_start: ts_1805
        });
      }
    }

    // 3. Egypt Proper ADM1: 1888-1937 (19 CAPMAS Mudiriyahs & Governorates handing off to modern lineage)
    let egy_mud_endo = meta.historical_endonyms.egypt_mudiriyas || {};
    for (let i = 0; i < tbls.egy_mud_1882.length; i++) {
      let [nm, kws] = tbls.egy_mud_1882[i];
      let g = await ugKw("EGY", kws);
      if (g) {
        hu.addInterval(store, `HB_EGY_KNG_${pad2(i)}`, {
          adm_level: 1, endonym: egy_mud_endo[nm] || nm, geom: g, name: nm,
          source: meta.sources.egypt_hist, t_end: ts_1937, t_start: ts_1888
        });
      }
    }

    // 4. Sudan, Darfur, Equatoria & Horn ADM1 (1821-1899) from 1880 Khedivate plates
    let sdn_khed_specs = [
      ["Mudiriyah of Dongola", [[1821, 6, 14, 1885, 7, 1], [1896, 9, 23, 1899, 1, 19]]],
      ["Mudiriyah of Berber", [[1821, 6, 14, 1884, 5, 26]]],
      ["Governorate of Sawakin", [[1865, 5, 27, 1899, 1, 19]]],
      ["Mudiriyah of Khartoum", [[1821, 6, 14, 1885, 1, 26]]],
      ["Mudiriyah of Kassala and Taka", [[1840, 1, 1, 1885, 7, 30]]],
      ["Mudiriyah of Sennar and Fazughli", [[1821, 6, 14, 1885, 8, 19]]],
      ["Mudiriyah of Fashoda", [[1865, 5, 27, 1884, 4, 1]]],
      ["Mudiriyah of Kordofan", [[1821, 8, 1, 1883, 1, 19]]],
      ["Mudiriyah of Fasher", [[1874, 10, 24, 1883, 12, 23]]],
      ["Mudiriyah of Dara", [[1874, 10, 24, 1883, 12, 23]]],
      ["Mudiriyah of Kabkabiya", [[1874, 10, 24, 1883, 12, 23]]],
      ["Mudiriyah of Bahr al-Ghazal", [[1873, 1, 1, 1884, 4, 28]]],
      ["Ma'muriyah of Bohr", [[1871, 5, 1, 1889, 4, 10]]],
      ["Mudiriyah of Equatoria", [[1871, 5, 1, 1889, 4, 10]]],
      ["Governorate of Massawa", [[1865, 5, 27, 1885, 2, 5]]],
      ["Governorate of Zeila", [[1875, 7, 1, 1884, 9, 1]]],
      ["Hikimdarate of Harar", [[1875, 10, 11, 1885, 5, 1]]],
      ["Governorate of Berbera", [[1873, 9, 1, 1884, 9, 1]]]
    ];
    for (let i = 0; i < sdn_khed_specs.length; i++) {
      let [nm, spans] = sdn_khed_specs[i];
      let rec = l1_khed[nm];
      if (!rec) continue;
      for (let s = 0; s < spans.length; s++) {
        let [y0, m0, d0, y1, m1, d1] = spans[s];
        hu.addInterval(store, `HB_SDN_KHED_${pad2(i)}`, {
          adm_level: 1, endonym: rec.endo, geom: rec.geom, name: nm,
          source: src_khed, t_end: uf_time.dateToTs(y1, m1, d1), t_start: uf_time.dateToTs(y0, m0, d0)
        });
      }
    }

    // 5. Restored Sultanate of Darfur (Ali Dinar, 1898-1916) to avoid post-conquest/pre-condominium orphan
    let g_darf_98 = await ugKw("SDN", ["darfur"]);
    let dar_plate_u = await hu.uUnion([
      l1_khed["Mudiriyah of Fasher"] ? l1_khed["Mudiriyah of Fasher"].geom : null,
      l1_khed["Mudiriyah of Dara"] ? l1_khed["Mudiriyah of Dara"].geom : null,
      l1_khed["Mudiriyah of Kabkabiya"] ? l1_khed["Mudiriyah of Kabkabiya"].geom : null
    ].filter(Boolean));
    let g_darf_use = g_darf_98 || dar_plate_u;
    if (g_darf_use) {
      hu.addInterval(store, "HB_SDN_DARF_98", {
        adm_level: 1, endonym: "سلطنة دارفور", geom: g_darf_use, name: "Darfur Sultanate",
        source: src_sdn, t_end: uf_time.dateToTs(1916, 11, 7), t_start: uf_time.dateToTs(1898, 9, 2)
      });
    }

    // 6. Mahdist State Amalas (1881-08-25..1898-12-07) built from 1880 Sudan/Darfur/Equatoria plates
    let ts_mahdi0 = uf_time.dateToTs(1881, 8, 25);
    let ts_mahdi1 = uf_time.dateToTs(1898, 12, 7);
    let mh_specs = [
      ["Dongola Amala", "عمالة دنقلا", ["Mudiriyah of Dongola"]],
      ["Berber Amala", "عمالة بربر", ["Mudiriyah of Berber", "Governorate of Sawakin"]],
      ["Omdurman and Gezira Amala", "عمالة أم درمان والجزيرة", ["Mudiriyah of Khartoum", "Mudiriyah of Sennar and Fazughli"]],
      ["Kassala and Eastern Sudan Amala", "عمالة كسلا والشرق", ["Mudiriyah of Kassala and Taka"]],
      ["Kordofan Amala", "عمالة كردفان", ["Mudiriyah of Kordofan", "Mudiriyah of Fashoda"]],
      ["Darfur Amala", "عمالة دارفور", ["Mudiriyah of Fasher", "Mudiriyah of Dara", "Mudiriyah of Kabkabiya"]],
      ["Bahr al-Ghazal Amala", "عمالة بحر الغزال", ["Mudiriyah of Bahr al-Ghazal"]],
      ["Equatoria and Upper Nile Amala", "عمالة الاستوائية وأعالي النيل", ["Mudiriyah of Equatoria", "Ma'muriyah of Bohr"]]
    ];
    for (let i = 0; i < mh_specs.length; i++) {
      let [nm, endo, members] = mh_specs[i];
      let parts = members.map(function (m) { return l1_khed[m] ? l1_khed[m].geom : null; }).filter(Boolean);
      let g_mh = await hu.uUnion(parts);
      if (g_mh) {
        hu.addInterval(store, `HB_SDN_MH_${pad2(i)}`, {
          adm_level: 1, endonym: endo, geom: g_mh, name: nm,
          source: src_sdn, t_end: ts_mahdi1, t_start: ts_mahdi0
        });
      }
    }

    // 7. Anglo-Egyptian Sudan Northern Frontier (unbuffered SDN_ADM1, 1899-1916)
    let nwf_g = await ugKw("SDN", ["northern", "river nile", "red sea"]);
    if (nwf_g) {
      hu.addInterval(store, "HB_SDN_NWF", {
        adm_level: 1, endonym: "مديرية دنقلا والصحراء الشمالية", geom: nwf_g,
        name: "Northern Sudan and Dongola", source: src_sdn,
        t_end: uf_time.dateToTs(1916, 11, 7), t_start: uf_time.dateToTs(1899, 1, 19)
      });
    }

    // 8. Sudan & Equatoria ADM2 Ma'muriyahs (1865-1889) & Anglo-Egyptian Sudan Districts (1899-1974)
    let sdn_l2_specs = [
      ["Ma'muriyah of Lado (Equatoria Core)", 1871, 5, 1, 1889, 4, 10],
      ["Ma'muriyah of Monbuttu (Mangbetu)", 1871, 5, 1, 1884, 6, 1],
      ["Ma'muriyah of Makraka", 1871, 5, 1, 1889, 4, 10],
      ["Ma'muriyah of Latuka", 1875, 1, 1, 1889, 4, 10],
      ["Ma'muriyah of Wadelai", 1873, 1, 1, 1889, 4, 10],
      ["Ma'muriyah of Foweira", 1875, 1, 1, 1884, 6, 1],
      ["Governorate of Massawa (Core)", 1865, 5, 27, 1885, 2, 5],
      ["Autonomous Danakil Coast (Anfilla and Edd)", 1871, 1, 1, 1885, 2, 5]
    ];
    for (let i = 0; i < sdn_l2_specs.length; i++) {
      let [nm, y0, m0, d0, y1, m1, d1] = sdn_l2_specs[i];
      let rec = l2_khed[nm];
      if (!rec) continue;
      hu.addInterval(store, `HB_SDN_KHED_A2_${pad2(i)}`, {
        adm_level: 2, endonym: rec.endo, geom: rec.geom, name: nm,
        source: src_khed, t_end: uf_time.dateToTs(y1, m1, d1), t_start: uf_time.dateToTs(y0, m0, d0)
      });
    }
    let sdn_fixes = tbls.sdn_fixes || {};
    let sdn2_feats = await hu.loadGeojsonFeats(path.join(hu.HB_GB, "SDN_ADM2.geojson"), null, 0.5);
    let ts_condo0 = uf_time.dateToTs(1899, 1, 19);
    let ts_sdn74 = uf_time.dateToTs(1974, 1, 1);
    let sdn2_seen = {};
    for (let i = 0; i < sdn2_feats.length; i++) {
      let [pr, g] = sdn2_feats[i];
      let nm = hu.cleanLatinDisplay(pr.shapeName || "");
      if (!nm) continue;
      nm = sdn_fixes[nm] || nm;
      let nl = nm.toLowerCase();
      sdn2_seen[nl] = (sdn2_seen[nl] || 0) + 1;
      if (sdn2_seen[nl] > 1) continue;
      hu.addInterval(store, `HB_SDN_CONDO_A2_${pad4(i)}`, {
        adm_level: 2, endonym: endo_res.resolveModernAdm2("SDN", nm, g), geom: g, name: `${nm} District`,
        source: src_sdn, t_end: ts_sdn74, t_start: ts_condo0
      });
    }

    // 9. Ottoman Egypt Kashifliks (1517-1805 ADM2 from natural governorates) & Khedivate/Kingdom Egypt Markazes (1805-1952 ADM2)
    let ott_egy_a2 = [
      ["Al-Buhayra Kashiflik", "كاشفية البحيرة", ["beheira", "matrouh"]],
      ["Al-Gharbiyya Kashiflik", "كاشفية الغربية", ["gharbia", "kafr"]],
      ["Al-Daqahliyya and Dimyat Kashiflik", "كاشفية الدقهلية ودمياط", ["dakahlia", "damietta"]],
      ["Al-Minufiyya Kashiflik", "كاشفية المنوفية", ["monufia"]],
      ["Al-Sharqiyya Kashiflik", "كاشفية الشرقية", ["sharqia", "port said", "ismailia", "suez", "north sinai", "south sinai"]],
      ["Al-Qalyubiyya and Cairo Wilaya", "ولاية القليوبية والقاهرة", ["qalyubia", "cairo"]],
      ["Al-Jiza Kashiflik", "كاشفية الجيزة", ["giza"]],
      ["Al-Fayyum Kashiflik", "كاشفية الفيوم", ["faiyum"]],
      ["Atfih and Bani Suwayf Kashiflik", "كاشفية أطفيح وبني سويف", ["beni suef"]],
      ["Al-Ashmunayn and Al-Bahnasa Kashiflik", "كاشفية الأشمونين والبهنسا", ["minya"]],
      ["Asyut and Manfalut Kashiflik", "كاشفية أسيوط ومنفلوط", ["asyut", "new valley"]],
      ["Jirja Wilaya", "ولاية جرجا", ["sohag", "qena", "luxor", "red sea"]],
      ["Ibrim and Esna Kashiflik", "كاشفية إسنا وإبريم", ["aswan"]],
      ["Alexandria Port Vilayet", "محافظة الإسكندرية", ["alexandria"]]
    ];
    let ts_ott1517 = uf_time.dateToTs(1517, 1, 22);
    for (let i = 0; i < ott_egy_a2.length; i++) {
      let [nm, endo, kws] = ott_egy_a2[i];
      let ug = await ugKw("EGY", kws);
      if (ug) {
        hu.addInterval(store, `HB_OTT_EGY_A2_${pad2(i)}`, {
          adm_level: 2, endonym: endo, geom: ug, name: nm,
          source: meta.sources.ottoman_1609, t_end: ts_1805, t_start: ts_ott1517
        });
      }
    }

    let egy_union = await hu.uUnion(egy_proper_geoms);
    let ts_egy52 = uf_time.dateToTs(1952, 7, 23);
    let p_egy_sec = path.join(hu.HB_CC, "scraped_v2", "zen13789329_egy_sec.shp");
    let sec_feats = await hu.loadEgyptUtmShp(p_egy_sec, null, 0.2);

    // Group post-1952 New Urban Communities into parent historical Markazes
    let sec_buckets = {};
    let nt_queue = [];
    for (let i = 0; i < sec_feats.length; i++) {
      let [pr, g] = sec_feats[i];
      let raw_en = hu.cleanLatinDisplay(String(pr.SEC_E_NAM || pr.ENAME || pr.NAME || "").trim());
      if (!raw_en || raw_en.toLowerCase().includes("zemam")) continue;
      let norm_s = hu.normKey(raw_en);
      if (new_town_parent[norm_s]) {
        nt_queue.push([new_town_parent[norm_s], g]);
        continue;
      }
      let gov_en = hu.cleanLatinDisplay(String(pr.GOV_E_NAME || ""));
      let ar = String(pr.SEC_NAME || "").trim() || raw_en;
      let key = `${raw_en.toLowerCase()}|${gov_en.toLowerCase()}`;
      if (!sec_buckets[key]) sec_buckets[key] = { ar: ar, geoms: [], gov: gov_en, name: raw_en, norm: norm_s };
      sec_buckets[key].geoms.push(g);
    }
    for (let i = 0; i < nt_queue.length; i++) {
      let [par_kw, g_nt] = nt_queue[i];
      let target = Object.values(sec_buckets).find(function (b) { return b.norm.includes(par_kw); });
      if (target) target.geoms.push(g_nt);
    }

    let name_cnt = {};
    for (let b of Object.values(sec_buckets)) name_cnt[b.name.toLowerCase()] = (name_cnt[b.name.toLowerCase()] || 0) + 1;

    let sec_u_parts = [];
    let sorted_sec = Object.values(sec_buckets).sort(function (a, b) { return a.name.localeCompare(b.name); });
    for (let i = 0; i < sorted_sec.length; i++) {
      let b = sorted_sec[i];
      let ug = await hu.uUnion(b.geoms);
      if (!ug) continue;
      sec_u_parts.push(ug);
      let disp = (name_cnt[b.name.toLowerCase()] > 1 && b.gov) ? `${b.name} (${b.gov})` : b.name;
      hu.addInterval(store, `HB_EGY_KHED_A2_${pad4(i)}`, {
        adm_level: 2, endonym: b.ar, geom: ug, name: disp,
        source: src_khed, t_end: ts_egy52, t_start: ts_1805
      });
    }

    // Space-fill frontier & desert remainders from 1880 Egypt provinces + explicit Qoseir / Qena West ADM2s
    let idx_krem = 0;
    if (l2_khed["Mudiriyah of Qoseir"]) {
      let qr = l2_khed["Mudiriyah of Qoseir"];
      hu.addInterval(store, `HB_EGY_KHED_A2_D${pad2(idx_krem)}`, {
        adm_level: 2, endonym: qr.endo, geom: qr.geom, name: "Mudiriyah of Qoseir",
        source: src_khed, t_end: ts_1888, t_start: ts_1805
      });
      sec_u_parts.push(qr.geom);
      idx_krem++;
    }
    if (l2_khed["Mudiriyah of Qena (West)"]) {
      let qw = l2_khed["Mudiriyah of Qena (West)"];
      hu.addInterval(store, `HB_EGY_KHED_A2_D${pad2(idx_krem)}`, {
        adm_level: 2, endonym: qw.endo, geom: qw.geom, name: "Qena Inner Markazes",
        source: src_khed, t_end: ts_1888, t_start: ts_1805
      });
      idx_krem++;
    }
    let sec_all_u = await hu.uUnion(sec_u_parts);
    for (let i = 0; i < egy_proper_names.length; i++) {
      let p_nm = egy_proper_names[i];
      let rec = l1_khed[p_nm];
      if (!rec || !sec_all_u) continue;
      let diff_g = await hu.safeDiff(rec.geom, sec_all_u);
      if (!diff_g || (await lib.approxKm2(diff_g)) < 60.0) continue;
      let short_p = p_nm.replace(/^(Mudiriyah|Governorate)\s+of\s+/i, "").trim();
      hu.addInterval(store, `HB_EGY_KHED_A2_D${pad2(idx_krem)}`, {
        adm_level: 2, endonym: `بادية ${rec.endo}`, geom: diff_g, name: `${short_p} Frontier District`,
        source: src_khed, t_end: ts_egy52, t_start: ts_1805
      });
      idx_krem++;
    }

    // 10. Egypt 1882-1952 Historical Qaryas & Shiyakhas (ADM3)
    let ts_egy82 = uf_time.dateToTs(1882, 5, 3);
    let sec_en_map = {};
    for (let i = 0; i < sec_feats.length; i++) {
      let pr = sec_feats[i][0];
      let sc_c = String(pr.SEC_CODE || "").trim().slice(0, 4);
      let sc_nm = hu.cleanLatinDisplay(String(pr.SEC_E_NAM || pr.ENAME || ""));
      if (sc_c && sc_nm) sec_en_map[sc_c] = sc_nm;
    }
    let p_egy3 = path.join(hu.HB_CC, "scraped_v2", "zen13789329_egypt.shp");
    let egy3_feats = await hu.loadEgyptUtmShp(p_egy3, null, 0.12);
    let egy3_groups = {};
    for (let i = 0; i < egy3_feats.length; i++) {
      let [pr, g] = egy3_feats[i];
      let disp = hu.cleanLatinDisplay(String(pr.NAME || "").trim());
      if (!disp || disp.toLowerCase().includes("zemam")) continue;
      if (new_town_parent[hu.normKey(disp)]) continue;
      let sc_c = String(pr.SEC_CODE || "").trim().slice(0, 4);
      let par_en = sec_en_map[sc_c] || "";
      let endo = String(pr.ARABIC_NAM || "").trim() || disp;
      let dk = disp.toLowerCase();
      if (!egy3_groups[dk]) egy3_groups[dk] = [];
      egy3_groups[dk].push([disp, endo, par_en, g]);
    }
    let idx_a3 = 0;
    for (let dk of Object.keys(egy3_groups).sort()) {
      let grp = egy3_groups[dk];
      let multi = grp.length > 1;
      let seen_lbl = {};
      for (let i = 0; i < grp.length; i++) {
        let [disp, endo, par_en, g] = grp[i];
        let lbl = (multi && par_en) ? `${disp} (${par_en})` : disp;
        let lk = lbl.toLowerCase();
        seen_lbl[lk] = (seen_lbl[lk] || 0) + 1;
        if (seen_lbl[lk] > 1) lbl = `${lbl} #${seen_lbl[lk]}`;
        hu.addInterval(store, `HB_EGY_KHED_A3_${pad4(idx_a3)}`, {
          adm_level: 3, endonym: endo, geom: g, name: lbl,
          source: src_khed, t_end: ts_egy52, t_start: ts_egy82
        });
        idx_a3++;
      }
    }
    if (egy_union) {
      let a3_count = idx_a3;
      console.log(`[handbook_egypt_sudan] Egypt/Sudan historical loaded: A3=${a3_count}, A2_Markaz=${sorted_sec.length + idx_krem}`);
    }
  };

  let handbook_egypt_sudan = {
    extractEgyptAndSudan: extractEgyptAndSudan
  };

  if (typeof global !== "undefined") global.handbook_egypt_sudan = handbook_egypt_sudan;
  if (typeof module !== "undefined" && module.exports) module.exports = handbook_egypt_sudan;
}

