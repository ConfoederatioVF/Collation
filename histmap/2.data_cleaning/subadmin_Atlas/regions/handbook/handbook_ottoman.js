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

  /**
   * Extracts Ottoman Empire Eyalets/Vilayets (ADM1), Sanjaks (ADM2), and Kazas (ADM3) across 1517-1923.
   * @alias handbook_ottoman.extractOttomanEmpire
   *
   * @param {Object} arg0_store
   * @param {Object} arg1_hb_union
   * @param {Object} arg2_meta
   * @param {Object} arg3_crk
   * @param {Object} arg4_gb1
   */
  let extractOttomanEmpire = async function (arg0_store, arg1_hb_union, arg2_meta, arg3_crk, arg4_gb1) {
    //Convert from parameters
    let store = arg0_store;
    let hb_union = arg1_hb_union;
    let meta = arg2_meta;
    let crk_map = arg3_crk || {};
    let gb1 = arg4_gb1 || {};

    //Declare local instance variables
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
    // 1. Ottoman Eyalets 1517-1699 (Gate-II-approved 1593 plate: 32 ADM1 Eyalets, zero modern proxies)
    let lby3_feats = await hu.loadGeojsonFeats(path.join(hu.HB_SG, "worker_6_modern_evolution", "libya_three_provinces_1951_1963.geojson"), hb_union, 50.0);
    let lby_map = {};
    for (let i = 0; i < lby3_feats.length; i++) {
      let lnm = hu.cleanLatinDisplay(lby3_feats[i][0].name || "");
      if (lnm) lby_map[lnm.toLowerCase()] = lby3_feats[i][1];
    }

    let g_hejaz_clean = await ugKw("SAU", ["makkah", "madinah", "tabuk"]);
    let g_lby_clean = await hu.uUnion([lby_map.tripolitania, lby_map.cyrenaica, lby_map.fezzan].filter(Boolean));
    let src_1593 = meta.sources.ottoman_1593 || meta.sources.ottoman_1609;
    let src_1899 = meta.sources.ottoman_1899 || meta.sources.ottoman_1900;
    let src_1913 = meta.sources.ottoman_1913_levant_iraq || meta.sources.ottoman_1900;

    let ott93_dates = {
      archipelago: [[1533, 1, 1], [1699, 1, 26]],
      baghdad: [[1534, 11, 28], [1699, 1, 26]],
      basra: [[1538, 1, 1], [1699, 1, 26]],
      childir: [[1578, 8, 9], [1699, 1, 26]],
      cyprus: [[1571, 8, 1], [1699, 1, 26]],
      erzurum: [[1533, 1, 1], [1699, 1, 26]],
      ganja: [[1588, 1, 1], [1606, 7, 5]],
      jeddah: [[1557, 7, 5], [1699, 1, 26]],
      kars: [[1580, 1, 1], [1699, 1, 26]],
      lahsa: [[1555, 1, 1], [1670, 1, 1]],
      mosul: [[1535, 1, 1], [1699, 1, 26]],
      shahrizor: [[1554, 1, 1], [1699, 1, 26]],
      shirvan: [[1578, 9, 1], [1607, 6, 27]],
      tabriz: [[1585, 9, 25], [1603, 10, 21]],
      tripolitania: [[1551, 8, 15], [1711, 7, 29]],
      tunis: [[1574, 9, 13], [1705, 7, 15]],
      van: [[1548, 8, 25], [1699, 1, 26]],
      yemen: [[1538, 1, 1], [1636, 1, 1]],
      yerevan: [[1583, 1, 1], [1604, 6, 8]]
    };

    let p1593_feats = await hu.loadGeojsonFeats(path.join(hu.HB_PLATES, "ottoman_eyalets_1593", "ottoman_eyalets_1593.geojson"), null, 20.0);
    let ott09_endo = meta.historical_endonyms.ottoman_1609 || {};
    let ts_karlowitz = uf_time.dateToTs(1699, 1, 26);

    for (let i = 0; i < p1593_feats.length; i++) {
      let [pr, g] = p1593_feats[i];
      let nm = hu.cleanLatinDisplay(pr.name || "");
      let nl = nm.toLowerCase();
      if (!nm) continue;

      let d_st = [1517, 1, 1];
      let d_en = [1699, 1, 26];
      for (let [kw, pair] of Object.entries(ott93_dates)) {
        if (nl.includes(kw)) {
          d_st = pair[0];
          d_en = pair[1];
          break;
        }
      }
      let t0 = uf_time.dateToTs(d_st[0], d_st[1], d_st[2]);
      let t1 = uf_time.dateToTs(d_en[0], d_en[1], d_en[2]);

      let uid_tag = pad2(i);
      if (nl.includes("mecca")) uid_tag = `MECCA_${pad2(i)}`;
      else if (nl.includes("jeddah")) uid_tag = `JEDDAH_${pad2(i)}`;
      else if (nl.includes("egypt")) uid_tag = `EGYPT_${pad2(i)}`;
      else if (nl.includes("damascus")) uid_tag = `DAMASCUS_${pad2(i)}`;
      else if (nl.includes("aleppo")) uid_tag = `ALEPPO_${pad2(i)}`;
      else if (nl.includes("trablus-sham")) uid_tag = `TRIPOLI_SHAM_${pad2(i)}`;

      let endo = String(pr.endonym || "").trim() || ott09_endo[nm.replace(/ and /g, " & ")] || ott09_endo[nm] || nm;
      hu.addInterval(store, `HB_OTT1609_${uid_tag}`, {
        adm_level: 1, endonym: endo, geom: g, name: nm, source: src_1593, t_end: t1, t_start: t0
      }, { cross_region_key: crk_map[nl] || null, is_island: hu.ISLAND_RE.test(nm) || nl.includes("archipelago") });
    }

    // 2. Ottoman Eyalets 1699-1864 (clean 1795 plate + unbuffered Iraq west desert + Cyrenaica/Mt Lebanon)
    let ott95_tbl = meta.historical_endonyms.ottoman_1795 || {};
    let g_anbar_clean = await ugKw("IRQ", ["anbar"]);
    let p1795_feats = await hu.loadGeojsonFeats(path.join(hu.HB_PLATES, "ottoman_eyalets_1795", "ottoman_eyalets_1795.geojson"), hb_union, 50.0);
    let ts_vilayet64 = uf_time.dateToTs(1864, 11, 8);

    for (let i = 0; i < p1795_feats.length; i++) {
      let [pr, g] = p1795_feats[i];
      let raw_nm = String(pr.name || "").trim();
      let nm = hu.cleanLatinDisplay(raw_nm);
      let nl = nm.toLowerCase();
      if (!nm) continue;
      let disp = nm;
      if (nl.includes("baghdad west")) {
        disp = "Baghdad West (Euphrates and Anah) Eyalet";
        if (g_anbar_clean) g = await hu.uUnion([g, g_anbar_clean]);
      } else if (nl.includes("hejaz") && nl.includes("jeddah")) {
        disp = "Hejaz and Jeddah (Habesh) Eyalet";
        if (g_hejaz_clean) g = await hu.uUnion([g, g_hejaz_clean]);
      } else if (nl.includes("tripolitania") && g_lby_clean) {
        g = g_lby_clean;
      }

      let endo = ott95_tbl[raw_nm] || ott95_tbl[nm] || ott95_tbl[nm.replace(/ and /g, " & ")];
      if (!endo) {
        let nk95 = hu.normKey(disp);
        for (let [k, v] of Object.entries(ott95_tbl)) {
          if (hu.normKey(k) === nk95) { endo = v; break; }
        }
        if (!endo) endo = disp;
      }
      let t0 = nl.includes("tripolitania") ? uf_time.dateToTs(1835, 5, 26) : ts_karlowitz;
      let t1 = nl.includes("egypt") ? uf_time.dateToTs(1805, 5, 17) : ts_vilayet64;
      hu.addInterval(store, `HB_OTT1795_${pad2(i)}`, {
        adm_level: 1, endonym: endo, geom: g, name: disp, source: meta.sources.ottoman_1795, t_end: t1, t_start: t0
      }, { cross_region_key: crk_map[nl] || null, is_island: hu.ISLAND_RE.test(disp) });
    }

    // 3. Ottoman Vilayets & Mutasarrifates 1864-1923 (Gate-II-approved 1899 plate: full Anatolia/Levant/Iraq/Hejaz/Yemen/Al-Hasa)
    let cyp_feats = await hu.loadGeojsonFeats(path.join(hu.HB_SG, "worker_5_colonial_mandates", "geoboundaries_cyprus_6_districts_1878_1960.geojson"), hb_union, 5.0);
    let g_cyp_ott = await hu.uUnion(cyp_feats.map(function (it) { return it[1]; }).filter(Boolean));
    if (g_cyp_ott) {
      hu.addInterval(store, "HB_OTT1900_CYP", {
        adm_level: 1, endonym: "Kıbrıs Mutasarrıflığı", geom: g_cyp_ott, name: "Cyprus Sanjak",
        source: src_1899, t_end: uf_time.dateToTs(1878, 7, 12), t_start: ts_vilayet64
      }, { is_island: true });
    }

    let p1899_feats = await hu.loadGeojsonFeats(path.join(hu.HB_PLATES, "ottoman_vilayets_1899", "ottoman_vilayets_1899.geojson"), hb_union, 15.0);
    let ott00_endo = meta.historical_endonyms.ottoman_1900 || {};
    let g_kars_pre78 = await ugKw("TUR", ["kars", "ardahan", "igdir"]);

    let g_beirut_90 = null;
    let g_syria_90 = null;

    for (let i = 0; i < p1899_feats.length; i++) {
      let [pr, g] = p1899_feats[i];
      let nm = hu.cleanLatinDisplay(pr.name || "");
      let nl = nm.toLowerCase();
      if (!nm || nl.includes("benghazi")) continue;
      let endo = String(pr.endonym || "").trim() || ott00_endo[nm] || nm;

      if (nl === "beirut vilayet") {
        g_beirut_90 = g;
        hu.addInterval(store, `HB_OTT1900_${pad2(i)}`, {
          adm_level: 1, endonym: endo, geom: g, name: nm,
          source: src_1899, t_end: uf_time.dateToTs(1918, 10, 30), t_start: uf_time.dateToTs(1888, 1, 1)
        });
        continue;
      }
      if (nl === "syria vilayet") {
        g_syria_90 = g;
        hu.addInterval(store, `HB_OTT1900_${pad2(i)}`, {
          adm_level: 1, endonym: endo, geom: g, name: nm,
          source: src_1899, t_end: uf_time.dateToTs(1918, 10, 30), t_start: uf_time.dateToTs(1888, 1, 1)
        });
        continue;
      }
      if (nl.includes("erzurum") && g_kars_pre78) {
        let g_erz_pre78 = (await hu.uUnion([g, g_kars_pre78])) || g;
        hu.addInterval(store, `HB_OTT1900_${pad2(i)}`, {
          adm_level: 1, endonym: endo, geom: g_erz_pre78, name: nm,
          source: src_1899, t_end: uf_time.dateToTs(1878, 7, 13), t_start: ts_vilayet64
        });
        hu.addInterval(store, `HB_OTT1900_${pad2(i)}`, {
          adm_level: 1, endonym: endo, geom: g, name: nm,
          source: src_1899, t_end: uf_time.dateToTs(1923, 10, 29), t_start: uf_time.dateToTs(1878, 7, 13)
        });
        continue;
      }

      let t0 = ts_vilayet64;
      let t1 = uf_time.dateToTs(1923, 10, 29);
      if (nl.includes("mount lebanon")) {
        t0 = uf_time.dateToTs(1861, 6, 9);
        t1 = uf_time.dateToTs(1918, 10, 30);
      } else if (nl.includes("bitlis")) {
        t0 = uf_time.dateToTs(1875, 1, 1);
      } else if (nl.includes("izmit") || nl.includes("İzmit".toLowerCase())) {
        t0 = uf_time.dateToTs(1888, 1, 1);
      } else if (nl.includes("yemen")) {
        t0 = uf_time.dateToTs(1872, 1, 1);
        t1 = uf_time.dateToTs(1918, 10, 30);
      } else if (nl.includes("hejaz")) {
        t1 = uf_time.dateToTs(1918, 10, 30);
      } else if (nl.includes("basra")) {
        t1 = uf_time.dateToTs(1914, 11, 22);
      } else if (nl.includes("baghdad")) {
        t1 = uf_time.dateToTs(1917, 3, 11);
      } else if (["aleppo", "jerusalem", "mosul", "zor"].some(function (k) { return nl.includes(k); })) {
        t1 = uf_time.dateToTs(1918, 10, 30);
      }

      hu.addInterval(store, `HB_OTT1900_${pad2(i)}`, {
        adm_level: 1, endonym: endo, geom: g, name: nm,
        source: src_1899, t_end: t1, t_start: t0
      }, { cross_region_key: crk_map[nl] || null, is_island: hu.ISLAND_RE.test(nm) || nl.includes("archipelago") });
    }

    if (g_syria_90 || g_beirut_90) {
      let g_syr_pre88 = await hu.uUnion([g_syria_90, g_beirut_90].filter(Boolean));
      if (g_syr_pre88) {
        hu.addInterval(store, "HB_OTT1900_SYR88", {
          adm_level: 1, endonym: "ولاية سوريا", geom: g_syr_pre88, name: "Syria Vilayet (pre-1888 Beirut Split)",
          source: src_1899, t_end: uf_time.dateToTs(1888, 1, 1), t_start: ts_vilayet64
        });
      }
    }

    let lby_ott_specs = [
      ["Cyrenaica", "Mutasarrifate of Benghazi (Cyrenaica)", "متصرفية بنغازي (برقة)", 1863, 1, 1],
      ["Fezzan", "Fezzan Sanjak (Tripolitania Vilayet)", "سنجق فزان", 1842, 1, 1],
      ["Tripolitania", "Tripolitania Vilayet", "ولاية طرابلس الغرب", 1835, 5, 26]
    ];
    for (let i = 0; i < lby_ott_specs.length; i++) {
      let [key, disp, endo, y0, m0, d0] = lby_ott_specs[i];
      let g = lby_map[key.toLowerCase()];
      if (!g) continue;
      hu.addInterval(store, `HB_OTT1900_LBY_${pad2(i)}`, {
        adm_level: 1, endonym: endo, geom: g, name: disp,
        source: src_1899, t_end: uf_time.dateToTs(1912, 10, 18), t_start: uf_time.dateToTs(y0, m0, d0)
      });
    }

    let kwt_u = await hu.uUnion(Object.values(gb1.KWT || {}));
    if (kwt_u) {
      hu.addInterval(store, "HB_KWT_PRE_SHK", {
        adm_level: 1, endonym: "مشيخة الكويت", geom: kwt_u, name: "Sheikhdom of Kuwait",
        source: meta.sources.ohm_arabia, t_end: uf_time.dateToTs(1961, 6, 19), t_start: uf_time.dateToTs(1896, 1, 1)
      });
    }

    // 5. Anatolia & Thrace Ottoman Sanjaks (ADM2, 1517-1923)
    let tur_sanjaks = [
      ["Hüdavendigâr (Bursa) Sanjak", "Hüdavendigâr Sancağı", ["bursa", "yalova"]],
      ["Ertuğrul (Bilecik) Sanjak", "Ertuğrul Sancağı", ["bilecik"]],
      ["Karesi (Balıkesir) Sanjak", "Karesi Sancağı", ["balikesir"]],
      ["Biga (Kale-i Sultaniye) Sanjak", "Biga Sancağı", ["canakkale"]],
      ["İzmit (Kocaeli) Sanjak", "İzmit Sancağı", ["kocaeli", "sakarya"]],
      ["İstanbul (Dersaadet) Sanjak", "İstanbul Sancağı", ["istanbul"]],
      ["Edirne Sanjak", "Edirne Sancağı", ["edirne"]],
      ["Kırkkilise (Kırklareli) Sanjak", "Kırkkilise Sancağı", ["kirklareli"]],
      ["Tekfurdağı (Tekirdağ) Sanjak", "Tekfurdağı Sancağı", ["tekirdag"]],
      ["İzmir Sanjak", "İzmir Sancağı", ["izmir"]],
      ["Saruhan (Manisa) Sanjak", "Saruhan Sancağı", ["manisa"]],
      ["Aydın Sanjak", "Aydın Sancağı", ["aydin"]],
      ["Menteşe (Muğla) Sanjak", "Menteşe Sancağı", ["mugla"]],
      ["Denizli Sanjak", "Denizli Sancağı", ["denizli"]],
      ["Kütahya Sanjak", "Kütahya Sancağı", ["kutahya", "usak"]],
      ["Karahisar-ı Sahib (Afyon) Sanjak", "Karahisar-ı Sahib Sancağı", ["afyonkarahisar"]],
      ["Eskişehir Sanjak", "Eskişehir Sancağı", ["eskisehir"]],
      ["Teke (Antalya) Sanjak", "Teke Sancağı", ["antalya"]],
      ["Hamidabad (Isparta) Sanjak", "Hamidabad Sancağı", ["isparta"]],
      ["Burdur Sanjak", "Burdur Sancağı", ["burdur"]],
      ["Kastamonu Sanjak", "Kastamonu Sancağı", ["kastamonu", "karabuk", "bartin"]],
      ["Bolu Sanjak", "Bolu Sancağı", ["bolu", "duzce", "zonguldak"]],
      ["Kangırı (Çankırı) Sanjak", "Kangırı Sancağı", ["cankiri"]],
      ["Sinop Sanjak", "Sinop Sancağı", ["sinop"]],
      ["Ankara Sanjak", "Ankara Sancağı", ["ankara", "kirikkale"]],
      ["Çorum Sanjak", "Çorum Sancağı", ["corum"]],
      ["Yozgat (Bozok) Sanjak", "Yozgat Sancağı", ["yozgat"]],
      ["Kırşehir Sanjak", "Kırşehir Sancağı", ["kirsehir"]],
      ["Kayseri Sanjak", "Kayseri Sancağı", ["kayseri"]],
      ["Konya Sanjak", "Konya Sancağı", ["konya", "karaman", "aksaray"]],
      ["Niğde Sanjak", "Niğde Sancağı", ["nigde", "nevsehir"]],
      ["İçel (Mersin) Sanjak", "İçel Sancağı", ["mersin"]],
      ["Adana and Kozan Sanjaks", "Adana ve Kozan Sancakları", ["adana"]],
      ["Cebel-i Bereket (Osmaniye) Sanjak", "Cebel-i Bereket Sancağı", ["osmaniye"]],
      ["Antakya Sanjak (Aleppo)", "Antakya Sancağı", ["hatay"], 1517, 1918],
      ["Sivas Sanjak", "Sivas Sancağı", ["sivas"]],
      ["Amasya Sanjak", "Amasya Sancağı", ["amasya"]],
      ["Tokat Sanjak", "Tokat Sancağı", ["tokat"]],
      ["Karahisar-ı Şarki Sanjak", "Karahisar-ı Şarki Sancağı", ["giresun"]],
      ["Canik (Samsun) Sanjak", "Canik Sancağı", ["samsun", "ordu"]],
      ["Trabzon Sanjak", "Trabzon Sancağı", ["trabzon"]],
      ["Gümüşhane Sanjak", "Gümüşhane Sancağı", ["gumushane", "bayburt"]],
      ["Lazistan Sanjak", "Lazistan Sancağı", ["rize", "artvin"]],
      ["Erzurum Sanjak", "Erzurum Sancağı", ["erzurum"]],
      ["Erzincan Sanjak", "Erzincan Sancağı", ["erzincan"]],
      ["Bayazıt (Eleşkirt) Sanjak", "Bayazıt Sancağı", ["agri"]],
      ["Kars and Çıldır Sanjaks", "Kars ve Çıldır Sancakları", ["kars", "ardahan", "igdir"], 1578, 1878],
      ["Harput (Mamüretülaziz) Sanjak", "Mamüretülaziz Sancağı", ["elazig"]],
      ["Dersim (Hozat) Sanjak", "Dersim Sancağı", ["tunceli"]],
      ["Malatya Sanjak", "Malatya Sancağı", ["malatya"]],
      ["Maraş (Dulkadir) Sanjak", "Maraş Sancağı", ["kahramanmaras"]],
      ["Ayıntab (Gaziantep) Sanjak", "Ayıntab Sancağı", ["gaziantep", "kilis"], 1517, 1918],
      ["Urfa (Rakka) Sanjak", "Urfa Sancağı", ["sanliurfa", "adiyaman"], 1517, 1918],
      ["Diyarbekir Sanjak", "Diyarbekir Sancağı", ["diyarbakir"]],
      ["Ergani Sanjak", "Ergani Sancağı", ["batman"]],
      ["Mardin Sanjak", "Mardin Sancağı", ["mardin", "sirnak"], 1517, 1918],
      ["Bitlis Sanjak", "Bitlis Sancağı", ["bitlis"]],
      ["Muş Sanjak", "Muş Sancağı", ["mus"]],
      ["Genç Sanjak", "Genç Sancağı", ["bingol"]],
      ["Siirt Sanjak", "Siirt Sancağı", ["siirt"]],
      ["Van Sanjak", "Van Sancağı", ["van"], 1548, 1923],
      ["Hakkâri Sanjak", "Hakkâri Sancağı", ["hakkari"], 1548, 1923]
    ];
    let ts_ott1517 = uf_time.dateToTs(1517, 1, 1);
    let ts_1918 = uf_time.dateToTs(1918, 10, 30);
    let ts_1923 = uf_time.dateToTs(1923, 10, 29);
    // SE Anatolian Sanjaks covered by pure-vector 1913 plate during 1864-1918 (preserve 1517-1864 & 1918-1923 continuity)
    let tur_1913_replaced = new Set([
      "içel (mersin) sanjak", "adana and kozan sanjaks", "cebel-i bereket (osmaniye) sanjak",
      "antakya sanjak (aleppo)", "harput (mamüretülaziz) sanjak", "dersim (hozat) sanjak",
      "malatya sanjak", "maraş (dulkadir) sanjak", "ayıntab (gaziantep) sanjak",
      "urfa (rakka) sanjak", "diyarbekir sanjak", "ergani sanjak", "mardin sanjak",
      "bitlis sanjak", "muş sanjak", "genç sanjak", "siirt sanjak", "van sanjak", "hakkâri sanjak"
    ]);
    for (let i = 0; i < tur_sanjaks.length; i++) {
      let row = tur_sanjaks[i];
      let g = await ugKw("TUR", row[2]);
      if (!g) continue;
      let t0 = (row[3] !== undefined) ? uf_time.dateToTs(row[3], 1, 1) : ts_ott1517;
      let t1 = (row[4] !== undefined) ? uf_time.dateToTs(row[4], 10, 29) : ts_1923;
      if (tur_1913_replaced.has(row[0].toLowerCase())) {
        if (t0 < ts_vilayet64) {
          hu.addInterval(store, `HB_OTT_ANAT_A2_${pad2(i)}`, {
            adm_level: 2, endonym: row[1], geom: g, name: row[0],
            source: src_1899, t_end: ts_vilayet64, t_start: t0
          }, { cross_region_key: crk_map[row[0].toLowerCase()] || null });
        }
        if (t1 > ts_1918) {
          hu.addInterval(store, `HB_OTT_ANAT_A2_${pad2(i)}`, {
            adm_level: 2, endonym: row[1], geom: g, name: row[0],
            source: src_1899, t_end: t1, t_start: ts_1918
          }, { cross_region_key: crk_map[row[0].toLowerCase()] || null });
        }
      } else {
        hu.addInterval(store, `HB_OTT_ANAT_A2_${pad2(i)}`, {
          adm_level: 2, endonym: row[1], geom: g, name: row[0],
          source: src_1899, t_end: t1, t_start: t0
        }, { cross_region_key: crk_map[row[0].toLowerCase()] || null });
      }
    }

    // 6. Anatolia & Thrace Historical Kazas (ADM3, 1864-1923, folding modern metro districts into parent city Kazas)
    let metro_fold = {
      adana: ["çukurova", "sarıçam", "seyhan", "yüreğir"],
      ankara: ["altındağ", "çankaya", "etimesgut", "gölbaşı", "keçiören", "mamak", "pursaklar", "sincan", "yenimahalle"],
      antalya: ["aksu", "döşemealtı", "kepez", "konyaaltı", "muratpaşa"],
      aydin: ["efeler"],
      balikesir: ["altıeylül", "karesi"],
      bursa: ["gürsu", "kestel", "nilüfer", "osmangazi", "yıldırım"],
      denizli: ["merkezefendi", "pamukkale"],
      diyarbakir: ["bağlar", "kayapınar", "sur", "yenişehir"],
      erzurum: ["aziziye", "palandöken", "yakutiye"],
      eskisehir: ["odunpazarı", "tepebaşı"],
      gaziantep: ["şahinbey", "şehitkamil"],
      hatay: ["antakya", "defne", "arsuz", "payas"],
      istanbul: ["adalar", "arnavutköy", "ataşehir", "avcılar", "bağcılar", "bahçelievler", "bakırköy", "başakşehir", "bayrampaşa", "beşiktaş", "beykoz", "beylikdüzü", "beyoğlu", "büyükçekmece", "çatalca", "çekmeköy", "esenler", "esenyurt", "eyüpsultan", "eyüp", "fatih", "gaziosmanpaşa", "güngören", "kadıköy", "kağıthane", "kartal", "küçükçekmece", "maltepe", "pendik", "sancaktepe", "sarıyer", "şile", "silivri", "şişli", "sultanbeyli", "sultangazi", "tuzla", "ümraniye", "üsküdar", "zeytinburnu"],
      izmir: ["balçova", "bayraklı", "bornova", "buca", "çiğli", "gaziemir", "güzelbahçe", "karabağlar", "karşıyaka", "konak", "narlıdere"],
      kahramanmaras: ["dulkadiroğlu", "onikişubat"],
      kayseri: ["hacılar", "kocasinan", "melikgazi", "talas"],
      kocaeli: ["başiskele", "çayırova", "darıca", "derince", "dilovası", "gebze", "gölcük", "izmit", "karamürsel", "kartepe", "körfez"],
      konya: ["karatay", "meram", "selçuklu"],
      malatya: ["battalgazi", "yeşilyurt"],
      manisa: ["şehzadeler", "yunusemre"],
      mardin: ["artuklu"],
      mersin: ["akdeniz", "mezitli", "toroslar", "yenişehir"],
      mugla: ["menteşe", "seydikemer"],
      ordu: ["altınordu"],
      sakarya: ["adapazarı", "arifiye", "erenler", "serdivan"],
      samsun: ["atakum", "canik", "ilkadım", "tekkeköy"],
      sanliurfa: ["eyyübiye", "haliliye", "karaköprü"],
      tekirdag: ["ergene", "kapaklı", "süleymanpaşa"],
      trabzon: ["ortahisar"],
      van: ["edremit", "ipekyolu", "tuşba"]
    };
    let metro_lookup = {};
    for (let [city_k, subs] of Object.entries(metro_fold)) {
      let label_city = (city_k === "gaziantep") ? "Ayıntab" : ((city_k === "sanliurfa") ? "Urfa" : ((city_k === "kahramanmaras") ? "Maraş" : ((city_k === "hatay") ? "Antakya" : ((city_k === "kocaeli") ? "İzmit" : (city_k[0].toUpperCase() + city_k.slice(1))))));
      for (let s_i = 0; s_i < subs.length; s_i++) {
        metro_lookup[`${city_k}|${hu.normKey(subs[s_i])}`] = `${label_city} Kazası`;
      }
    }

    let tur1_items = Object.entries(gb1.TUR || {}).sort(function (a, b) { return a[0].localeCompare(b[0]); });
    let tur1_tree = GeosFramework.buildSpatialIndex(tur1_items.map(function (it) { return GeosFramework.bounds(it[1]); }));
    let tur2_feats = await hu.loadGeojsonFeats(path.join(hu.HB_GB, "TUR_ADM2.geojson"), hb_union, 0.2);
    let kaza_buckets = {};
    for (let i = 0; i < tur2_feats.length; i++) {
      let [pr, g] = tur2_feats[i];
      let nm2 = hu.cleanLatinDisplay(pr.shapeName || "");
      if (!nm2) continue;
      let bb = GeosFramework.bounds(g);
      let par1 = "";
      let best_a = 0.0;
      if (bb) {
        let cands = tur1_tree.search(bb[0], bb[1], bb[2], bb[3]);
        for (let ci = 0; ci < cands.length; ci++) {
          let [pnm, pg] = tur1_items[cands[ci]];
          if (await GeosFramework.intersects(g, pg)) {
            let inter = await GeosFramework.intersection(g, pg);
            let ia = inter ? await GeosFramework.area(inter) : 0.0;
            if (ia > best_a) { best_a = ia; par1 = pnm; }
          }
        }
      }
      let p1_norm = hu.normKey(par1);
      let n2_norm = hu.normKey(nm2);
      let folded = metro_lookup[`${p1_norm}|${n2_norm}`];
      let kaza_nm = folded || `${nm2} Kazası`;
      let key = `${kaza_nm.toLowerCase()}|${par1.toLowerCase()}`;
      if (!kaza_buckets[key]) kaza_buckets[key] = { geoms: [], name: kaza_nm, par1: par1, raw_tr: nm2 };
      kaza_buckets[key].geoms.push(g);
    }
    let kaza_dup_cnt = {};
    for (let b of Object.values(kaza_buckets)) kaza_dup_cnt[b.name.toLowerCase()] = (kaza_dup_cnt[b.name.toLowerCase()] || 0) + 1;
    let sorted_kazas = Object.values(kaza_buckets).sort(function (a, b) { return a.name.localeCompare(b.name); });
    let tur_kaza_1913_provs = new Set(["gaziantep", "kilis", "sanliurfa", "kahramanmaras", "hatay"]);
    for (let i = 0; i < sorted_kazas.length; i++) {
      let b = sorted_kazas[i];
      let ug = await hu.uUnion(b.geoms);
      if (!ug) continue;
      let p1_n = hu.normKey(b.par1);
      let disp = (kaza_dup_cnt[b.name.toLowerCase()] > 1 && b.par1) ? `${b.name} (${b.par1})` : b.name;
      if (tur_kaza_1913_provs.has(p1_n)) {
        if (p1_n !== "hatay") {
          hu.addInterval(store, `HB_OTT_KAZA_TUR_${pad4(i)}`, {
            adm_level: 3, endonym: b.name, geom: ug, name: disp.replace("Kazası", "Kaza"),
            source: src_1899, t_end: ts_1923, t_start: ts_1918
          });
        }
        continue;
      }
      let t1_k = (p1_n === "kars" || p1_n === "ardahan" || p1_n === "igdir")
        ? uf_time.dateToTs(1878, 7, 13)
        : ts_1923;
      hu.addInterval(store, `HB_OTT_KAZA_TUR_${pad4(i)}`, {
        adm_level: 3, endonym: b.name, geom: ug, name: disp.replace("Kazası", "Kaza"),
        source: src_1899, t_end: t1_k, t_start: ts_vilayet64
      });
    }

    // 7. Early-Modern Iraq Ottoman Sanjaks (1534-1864 continuity) + Gate-II-approved 1913 Pure-Vector Levant/Iraq/SE Anatolia Sanjaks (ADM2) & Kazas (ADM3)
    let ts_irq_end = uf_time.dateToTs(1918, 10, 30);
    let ts_1912 = uf_time.dateToTs(1912, 1, 1);
    let irq_sanjaks = [
      ["Mosul Sanjak", "سنجق الموصل", ["ninawa", "dohuk", "erbil"]],
      ["Kirkuk (Shahrizor) Sanjak", "سنجق كركوك (شهرزور)", ["kirkuk", "salah"]],
      ["Sulaymaniyah Sanjak", "سنجق السليمانية", ["sulaimaniyah", "halabja"]],
      ["Baghdad Sanjak", "سنجق بغداد", ["baghdad", "diyala", "anbar"]],
      ["Karbala and Hilla Sanjak", "سنجق كربلاء والحلة", ["karbala", "babil"]],
      ["Diwaniyah Sanjak", "سنجق الديوانية", ["qadisiyah", "najaf", "muthanna"]],
      ["Amarah Sanjak", "سنجق العمارة", ["wasit", "maysan"]],
      ["Basra and Muntafiq Sanjaks", "سنجق البصرة والمنتفق", ["basrah", "dhi qar"]]
    ];
    let ts_irq1534 = uf_time.dateToTs(1534, 11, 28);
    for (let i = 0; i < irq_sanjaks.length; i++) {
      let [nm, endo, kws] = irq_sanjaks[i];
      let g = await ugKw("IRQ", kws);
      if (g) {
        hu.addInterval(store, `HB_OTT_IRQ_A2_${pad2(i)}`, {
          adm_level: 2, endonym: endo, geom: g, name: nm,
          source: src_1593, t_end: ts_vilayet64, t_start: ts_irq1534
        });
      }
    }

    // 43 Gate-II-approved Pure-Vector 1913 Sanjaks (preserve Tier-1 HGIS hdv_palestine_1896 for 1864-1912, hand off cleanly 1912-1918)
    let hdv96_sanjak_names = new Set([
      "latakia sanjak", "tripoli sanjak", "beirut sanjak", "acre sanjak", "nablus sanjak",
      "hama sanjak", "damascus sanjak", "hauran sanjak", "karak sanjak"
    ]);
    let p1913_s_feats = await hu.loadGeojsonFeats(path.join(hu.HB_PLATES, "ottoman_1913_levant_iraq", "ottoman_1913_sanjaks_adm2.geojson"), hb_union, 2.0);
    for (let i = 0; i < p1913_s_feats.length; i++) {
      let [pr, g] = p1913_s_feats[i];
      let nm = hu.cleanLatinDisplay(pr.name || "");
      let nl = nm.toLowerCase();
      if (!nm) continue;
      let endo = String(pr.endonym || "").trim() || nm;
      let t0_s = hdv96_sanjak_names.has(nl) ? ts_1912 : (nl.includes("mount lebanon") ? uf_time.dateToTs(1861, 6, 9) : ts_vilayet64);
      let t1_s = ts_irq_end;
      if (nl === "basra sanjak" || nl === "muntafik sanjak" || nl === "amara sanjak") t1_s = uf_time.dateToTs(1914, 11, 22);
      else if (nl === "baghdad sanjak" || nl === "karbala sanjak" || nl === "diwaniyah sanjak") t1_s = uf_time.dateToTs(1917, 3, 11);
      hu.addInterval(store, `HB_OTT_LEV13_A2_${pad2(i)}`, {
        adm_level: 2, endonym: endo, geom: g, name: nm,
        source: src_1913, t_end: t1_s, t_start: t0_s
      });
    }

    // 121 Gate-II-approved Pure-Vector 1913 Kazas (hand off 1912-1918 in Tier-1 HGIS 1896 southern Levant footprint, 1864-1918 elsewhere)
    let hdv96_kaza_set = new Set([
      "sahyun kaza", "latakia kaza", "marqab kaza", "safita kaza", "husn al-akrad kaza",
      "akkar and tripoli kaza", "sidon (saida) and merjuyun kaza", "tyre (sur) kaza",
      "acre kaza", "safed kaza", "haifa kaza", "tiberias kaza", "nazareth kaza",
      "jenin kaza", "beni saab (tulkarem) kaza", "nablus kaza",
      "salamiyah kaza", "hamidiye kaza", "hama kaza", "homs kaza", "nabk kaza",
      "baalbek kaza", "damascus and duma kaza", "beqaa al-aziz kaza", "zebdani kaza",
      "rachaya kaza", "wadi al-ajam (qatana) kaza", "hasbaya kaza", "quneitra kaza",
      "shaykh saad (hauran) kaza", "jabal al-druze (suwayda) kaza", "deraa (izra) kaza",
      "ajlun (irbid) kaza", "salt kaza", "karak kaza", "tafileh kaza", "ma'an kaza"
    ]);
    let p1913_k_feats = await hu.loadGeojsonFeats(path.join(hu.HB_PLATES, "ottoman_1913_levant_iraq", "ottoman_1913_kazas_adm3.geojson"), hb_union, 0.5);
    for (let i = 0; i < p1913_k_feats.length; i++) {
      let [pr, g] = p1913_k_feats[i];
      let nm = hu.cleanLatinDisplay(pr.name || "");
      let nl = nm.toLowerCase();
      if (!nm) continue;
      let endo = String(pr.endonym || "").trim() || nm;
      let t0_k = hdv96_kaza_set.has(nl) ? ts_1912 : ts_vilayet64;
      hu.addInterval(store, `HB_OTT_KAZA_LEV13_${pad4(i)}`, {
        adm_level: 3, endonym: endo, geom: g, name: nm,
        source: src_1913, t_end: ts_irq_end, t_start: t0_k
      });
    }

    // 8. Cyprus Ottoman Kazas (ADM2, 1571-1878), Pre-1864 Hejaz & Libya Sanjaks, and Gate-II-approved 1899 Arabian ADM2 Sanjaks (8 units)
    let cyp_kazas = {
      Famagusta: "Mağusa Kazası", Kyrenia: "Girne Kazası", Larnaca: "Larnaka Kazası",
      Limassol: "Leymosun Kazası", Nicosia: "Lefkoşa Kazası", Paphos: "Baf Kazası"
    };
    for (let i = 0; i < cyp_feats.length; i++) {
      let nm = hu.cleanLatinDisplay(cyp_feats[i][0].shapeName || "");
      hu.addInterval(store, `HB_OTT_CYP_A2_${pad2(i)}`, {
        adm_level: 2, endonym: cyp_kazas[nm] || `${nm} Kazası`, geom: cyp_feats[i][1], name: `${nm} Kaza`,
        source: meta.sources.ottoman_1795, t_end: uf_time.dateToTs(1878, 7, 12), t_start: uf_time.dateToTs(1571, 8, 1)
      }, { is_island: true });
    }

    let ott_arab_lby_a2 = [
      ["Mecca and Jeddah Sanjak", "سنجق مكة وجدة", await ugKw("SAU", ["makkah"]), 1517, 1864],
      ["Medina and Tabuk Sanjak", "سنجق المدينة المنورة", await ugKw("SAU", ["madinah", "tabuk"]), 1517, 1864],
      ["Tripoli West Sanjak", "سنجق طرابلس الغرب", lby_map.tripolitania, 1551, 1912],
      ["Fezzan Sanjak", "سنجق فزان", lby_map.fezzan, 1577, 1912],
      ["Benghazi (Barqa) Sanjak", "سنجق بنغازي", lby_map.cyrenaica, 1551, 1912]
    ];
    for (let i = 0; i < ott_arab_lby_a2.length; i++) {
      let [nm, endo, g, y0, y1] = ott_arab_lby_a2[i];
      if (g) {
        hu.addInterval(store, `HB_OTT_LBY_A2_${pad2(i)}`, {
          adm_level: 2, endonym: endo, geom: g, name: nm,
          source: meta.sources.ottoman_1795, t_end: uf_time.dateToTs(y1, 10, 18), t_start: uf_time.dateToTs(y0, 1, 1)
        });
      }
    }

    let p1899_ara_a2 = await hu.loadGeojsonFeats(path.join(hu.HB_PLATES, "ottoman_vilayets_1899", "ottoman_arabia_sanjaks_1899_adm2.geojson"), hb_union, 5.0);
    for (let i = 0; i < p1899_ara_a2.length; i++) {
      let [pr, g] = p1899_ara_a2[i];
      let nm = hu.cleanLatinDisplay(pr.name || "");
      let nl = nm.toLowerCase();
      if (!nm) continue;
      let endo = String(pr.endonym || "").trim() || nm;
      let t0_a = ts_vilayet64;
      let t1_a = ts_irq_end;
      if (nl.includes("najd") || nl.includes("hasa")) {
        t0_a = uf_time.dateToTs(1871, 5, 1);
        t1_a = uf_time.dateToTs(1913, 5, 5);
      } else if (nl.includes("asir") || nl.includes("sanaa") || nl.includes("hodeida") || nl.includes("ta'izz")) {
        t0_a = uf_time.dateToTs(1872, 1, 1);
      }
      hu.addInterval(store, `HB_OTT_ARA_A2_${pad2(i)}`, {
        adm_level: 2, endonym: endo, geom: g, name: nm,
        source: src_1899, t_end: t1_a, t_start: t0_a
      });
    }

    console.log(`[handbook_ottoman] Extracted Eyalets1593=${p1593_feats.length}, Vilayets1899=${p1899_feats.length}, Sanjaks1913=${p1913_s_feats.length}, ArabiaA2=${p1899_ara_a2.length}, Kazas1913=${p1913_k_feats.length}, KazasTUR=${sorted_kazas.length}`);
  };

  let handbook_ottoman = {
    extractOttomanEmpire: extractOttomanEmpire
  };

  if (typeof global !== "undefined") global.handbook_ottoman = handbook_ottoman;
  if (typeof module !== "undefined" && module.exports) module.exports = handbook_ottoman;
}

