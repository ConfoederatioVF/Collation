//Import modules
let path = require("node:path");
let lib = require(path.resolve(__dirname, "../region_extractor_lib.js"));
let nc = require(path.join(__dirname, "common.js"));

//Initialise constants
let GeosFramework = lib.GeosFramework;

//Initialise functions
{
  let makePoly = function (arg0_ring) {
    let ring = arg0_ring.slice();
    let first = ring[0];
    let last = ring[ring.length - 1];
    if (first[0] !== last[0] || first[1] !== last[1]) ring.push([first[0], first[1]]);
    //Return statement
    return { coordinates: [ring], type: "Polygon" };
  };

  let nicethi_precolonial_ohm = {
    /**
     * Extracts crisp dated subadministrative vector divisions from `ohm_africa_boundaries.geojson`.
     * @alias nicethi_precolonial_ohm.extractOhmAfricaSubdivisions
     *
     * @param {Object} arg0_store
     * @param {Object} arg1_meta
     * @param {Object} arg2_countries
     *
     * @returns {Promise<void>}
     */
    async extractOhmAfricaSubdivisions (arg0_store, arg1_meta, arg2_countries) {
      let crk = arg1_meta.cross_region_keys;
      let endo_zaf = arg1_meta.modern_adm1_endonyms.ZAF;
      let gj = lib.loadJson(path.join(nc.NI_GIS, "ohm_africa_boundaries.geojson"));
      let moz_env = arg2_countries.MOZ;
      let src_ohm = arg1_meta.sources.ohm_africa;

      let targets = new Map([
        [2879285, ["Kingdom of Waalo", "Waalo", 1, 3800, null]],
        [2879269, ["Kingdom of Waalo", "Waalo", 1, 4480, null]],
        [2879276, ["Kingdom of Sine", "Siin", 1, 3800, null]],
        [2879281, ["Kingdom of Baol", "Baol", 1, 3158, null]],
        [2879808, ["Kingdom of Niani", "Niani", 1, 3158, null]],
        [2971919, ["Queen Adelaide Province", "Queen Adelaide Province", 1, 5582, null]],
        [2973934, ["British Kaffraria Colony", "British Kaffraria", 1, 5582, null]],
        [2691753, ["Cape Province", endo_zaf["Cape Province"], 1, null, "ZAF"]],
        [2691755, ["Province of Natal", endo_zaf["Province of Natal"], 1, null, "ZAF"]],
        [2691750, ["Orange Free State Province", endo_zaf["Orange Free State Province"], 1, null, "ZAF"]],
        [2691754, ["Transvaal Province", endo_zaf["Transvaal Province"], 1, null, "ZAF"]],
        [2828389, ["Colony of Ashanti", "Colony of Ashanti", 1, 4804, null]],
        [2828751, ["New Cameroon", "Neukamerun", 1, 6670, null]],
        [2828748, ["Northern Cameroons", "Northern Cameroons", 1, 6971, null]],
        [2828749, ["Southern Cameroons", "Southern Cameroons", 1, 6971, null]],
        [2961764, ["Lado Enclave", "Enclave de Lado", 1, [6688, 6918], null]],
        [2863641, ["Kingdom of Rwanda", "Ubwami bw'u Rwanda", 1, [4245, 6683, 7099], null]],
        [2863639, ["Kingdom of Burundi", "Ubwami bw'Urundi", 1, [5027, 6683, 7099], null]],
        [2917858, ["Senegambia and Niger", "Sénégambie et Niger", 1, 6792, null]],
        [2917201, ["Upper Senegal and Niger", "Haut-Sénégal et Niger", 1, 6792, null]],
        [2917848, ["Zinder Military Territory", "Territoire militaire du Zinder", 1, 6792, null]],
        [2917846, ["Zinder Military Territory", "Territoire militaire du Zinder", 1, 6792, null]],
        [2917847, ["Niger Military Territory", "Territoire militaire du Niger", 1, 6792, null]],
        [2916780, ["Niger Military Territory", "Territoire militaire du Niger", 1, 6792, null]],
        [2916778, ["Niger Military Territory", "Territoire militaire du Niger", 1, 6792, null]],
        [2917856, ["French Sudan (Interior)", "Soudan français", 1, 6792, null]],
        [2916779, ["French Sudan (Interior)", "Soudan français", 1, 6792, null]],
        [2918410, ["French Gabon", "Colonie du Gabon", 1, 6289, null]],
        [2918412, ["French Gabon", "Colonie du Gabon", 1, 6289, null]],
        [2839984, ["French Territory of Chad", "Territoire du Tchad", 1, 6908, null]],
        [2839913, ["French Territory of Chad", "Territoire du Tchad", 1, 6908, null]],
        [2964459, ["Colony of Middle Congo", "Colonie du Moyen-Congo", 1, 6289, null]],
        [2801207, ["Italian Ethiopia", "Etiopia italiana", 1, 7211, null]],
        [2831410, ["Trans-Juba", "Oltre Giuba", 1, null, null]],
        [2962052, ["Kingdom of Kongo (Portuguese Vassal)", "Reino do Congo", 1, [6474, 4591], null]],
        [2962571, ["Captaincy of Sofala", "Capitania de Sofala", 1, 4261, "MOZ"]],
        [2962569, ["Captaincy of Sofala", "Capitania de Sofala", 1, 4261, "MOZ"]],
        [2962570, ["Captaincy of Mozambique", "Capitania de Moçambique", 1, 4261, "MOZ"]],
        [2962568, ["Captaincy of Mozambique", "Capitania de Moçambique", 1, 4261, "MOZ"]],
        [2698259, ["Captaincy of Mozambique and Sofala", "Capitania de Moçambique e Sofala", 1, 4261, "MOZ"]],
        [2962557, ["Captaincy of Mozambique and Sofala", "Capitania de Moçambique e Sofala", 1, 4261, "MOZ"]],
        [2962567, ["Mozambique Company", "Companhia de Moçambique", 1, 4261, "MOZ"]],
        [2962565, ["Zambezia Company", "Companhia da Zambézia", 1, 4261, "MOZ"]],
        [2962566, ["Nyassa Company", "Companhia do Niassa", 1, 4261, "MOZ"]]
      ]);

      let grouped = new Map();
      let feats = gj.features || [];
      for (let i = 0; i < feats.length; i++) {
        let f = feats[i];
        let pr = f.properties || {};
        let rid = Math.trunc(Number(pr.ohm_relation_id || 0));
        if (!targets.has(rid)) continue;
        let [disp, endo, adm_lvl, ov_sid, clip_iso] = targets.get(rid);
        let ts0 = nc.parseDateTs(pr.start_date, null, false);
        let ts1 = nc.parseDateTs(pr.end_date, 2026, true);
        if (ts0 === null || ts1 === null || ts1 <= ts0) continue;
        let g = await lib.repairGeom(f.geometry);
        if (!g) continue;

        if (clip_iso === "MOZ" && moz_env) {
          g = await nc.safeClip(g, moz_env);
          if (!g || (await lib.approxKm2(g)) < 25.0) continue;
        }
        if (clip_iso === "ZAF") {
          ts0 = Math.max(ts0, nc.ts(1910, 5, 31));
          ts1 = Math.min(ts1, nc.ts(1994, 4, 27));
          if (ts1 <= ts0) continue;
          let polys = (g.type === "Polygon") ? [g.coordinates] : g.coordinates;
          let exts = [];
          for (let pi = 0; pi < polys.length; pi++) {
            if (polys[pi] && polys[pi][0]) exts.push({ coordinates: [polys[pi][0]], type: "Polygon" });
          }
          g = await nc.uUnion(exts);
          if (!g) continue;
        }
        if (rid === 2828748) ts1 = Math.min(ts1, nc.ts(1961, 6, 1));
        if (rid === 2962052) ts0 = Math.min(ts0, nc.ts(1858, 1, 1));

        let gkey = `${disp}|${adm_lvl}|${clip_iso || ""}`;
        if (!grouped.has(gkey)) grouped.set(gkey, { adm_lvl: adm_lvl, disp: disp, items: [] });
        grouped.get(gkey).items.push([ts0, ts1, g, endo, ov_sid]);
      }

      let moz_caps = [
        ["Northern Captaincies (Moçambique and Cabo Delgado)", "Capitanias de Moçambique e Cabo Delgado", makePoly([[28.0, -13.8], [32.5, -14.2], [35.0, -14.8], [36.6, -15.4], [38.2, -15.9], [39.8, -16.4], [43.5, -16.7], [43.5, 0.0], [28.0, 0.0]])],
        ["Central Zambezia (Quelimane, Tete and Sena)", "Capitania dos Rios de Sena e Quelimane", makePoly([[28.0, -20.0], [32.0, -20.4], [34.0, -20.8], [36.0, -21.1], [43.5, -21.3], [43.5, -16.7], [39.8, -16.4], [38.2, -15.9], [36.6, -15.4], [35.0, -14.8], [32.5, -14.2], [28.0, -13.8]])],
        ["Southern Captaincies (Sofala, Inhambane and Lourenço Marques)", "Capitanias de Sofala, Inhambane e Lourenço Marques", makePoly([[28.0, -30.0], [43.5, -30.0], [43.5, -21.3], [36.0, -21.1], [34.0, -20.8], [32.0, -20.4], [28.0, -20.0]])]
      ];
      for (let i = 0; i < feats.length; i++) {
        let f = feats[i];
        let pr = f.properties || {};
        let rid = Math.trunc(Number(pr.ohm_relation_id || 0));
        if (rid !== 2698260 && rid !== 2698261) continue;
        let ts0 = nc.parseDateTs(pr.start_date, null, false);
        let ts1 = nc.parseDateTs(pr.end_date, 2026, true);
        let g = await lib.repairGeom(f.geometry);
        if (!g || ts0 === null || ts1 === null) continue;
        if (moz_env) g = await nc.safeClip(g, moz_env);
        for (let ci = 0; ci < moz_caps.length; ci++) {
          let [c_name, c_endo, c_poly] = moz_caps[ci];
          let gp = await nc.safeClip(g, c_poly);
          if (gp && (await lib.approxKm2(gp)) >= 25.0) {
            let gkey = `${c_name}|1|MOZ`;
            if (!grouped.has(gkey)) grouped.set(gkey, { adm_lvl: 1, disp: c_name, items: [] });
            grouped.get(gkey).items.push([ts0, ts1, gp, c_endo, 4261]);
          }
        }
      }

      let sorted_keys = Array.from(grouped.keys()).sort();
      for (let ki = 0; ki < sorted_keys.length; ki++) {
        let grp = grouped.get(sorted_keys[ki]);
        let disp = grp.disp;
        let adm_lvl = grp.adm_lvl;
        let uid = `NI_OHM_${disp.replace(/[^A-Za-z0-9]+/g, "_").toUpperCase()}`;
        let crk_key = crk[disp.toLowerCase()];
        let items = grp.items.slice().sort(function (a, b) { return a[0] - b[0]; });
        for (let ii = 0; ii < items.length; ii++) {
          let [ts0, ts1, g, endo, ov_sid] = items[ii];
          let iv = {
            adm_level: adm_lvl,
            endonym: endo,
            geom: g,
            name: disp,
            source: src_ohm,
            t_end: ts1,
            t_start: ts0
          };
          if (["Italian Ethiopia", "Cape Province", "Transvaal Province"].includes(disp)) {
            iv.allow_large_constituent = true;
          }
          let allow_sids = null;
          if (typeof ov_sid === "number") allow_sids = [Math.trunc(ov_sid)];
          else if (Array.isArray(ov_sid)) allow_sids = ov_sid;
          nc.addInterval(arg0_store, uid, iv, {
            allow_sids: allow_sids,
            cross_region_key: crk_key
          });
        }
      }
    },

    /**
     * Extracts verified non-sovereign-duplicate precolonial subadministrative units from vector plates.
     * @alias nicethi_precolonial_ohm.extractPrecolonialPlates
     *
     * @param {Object} arg0_store
     * @param {Object} arg1_meta
     *
     * @returns {Promise<void>}
     */
    async extractPrecolonialPlates (arg0_store, arg1_meta) {
      let crk = arg1_meta.cross_region_keys;
      let endo = arg1_meta.historical_endonyms;
      let src = arg1_meta.sources;

      let specs = [
        ["abyssinia_1300", "Habesha Kingdom (Solomonic Ethiopia)", 1270, 1415, "Habesha Core (Begemder and Amhara)", endo.habesha_core_1300, 1, 3505, false, false],
        ["abyssinia_1300", "Kingdom of Enderta", 1270, 1415, "Enderta", endo.enderta_1300, 1, 3505, false, false],
        ["abyssinia_1300", "Dobe'a Kingdom", 1270, 1415, "Dobe'a", endo.dobea_1300, 1, 3505, false, false],
        ["abyssinia_1300", "Kingdom of Gojjam", 1270, 1415, "Gojjam", endo.gojjam_1300, 1, 3505, false, false],
        ["abyssinia_1300", "Sultanate of Mora", 1285, 1415, "Mora", endo.mora_1300, 1, 3552, false, false],
        ["abyssinia_1300", "Sultanate of Shewa (Argobba)", 1285, 1415, "Shewa (Argobba)", endo.shewa_sultanate_1300, 1, 3552, false, false],
        ["abyssinia_1300", "Sultanate of Sharkha", 1285, 1415, "Sharkha", endo.sharkha_1300, 1, 3552, false, false],
        ["abyssinia_1300", "Sultanate of Hadiya", 1285, 1415, "Hadiya", endo.hadiya_1300, 1, 3552, false, false],
        ["abyssinia_1300", "Sultanate of Bale", 1285, 1415, "Bale", endo.bale_1300, 1, 3552, false, false],
        ["abyssinia_1300", "Sultanate of Dara", 1285, 1415, "Dara", endo.dara_1300, 1, 3552, false, false],
        ["abyssinia_1510", "Angot (Habesha)", 1415, 1868, "Angot", endo.angot_1510, 1, 3505, false, false],
        ["abyssinia_1510", "Sultanate of Dankali (Afar)", 1415, 1868, "Dankali (Afar)", endo.dankali_1510, 1, 3505, false, false],
        ["abyssinia_1510", "Adal Western Vassals (Mora, Zeila, Gabal, Hargaya and Gidaya)", 1415, 1577, "Adal Western Provinces", endo.adal_west_1510, 1, 3996, false, false],
        ["abyssinia_1510", "Kingdom of Welamo", 1415, 1630, "Welamo (Wolayta)", endo.welamo_1510, 1, 3883, false, false],
        ["abyssinia_1880", "Abyssinia (Yohannes IV: Tigre, Gondar and Gojjam)", 1868, 1889, "Northern Abyssinia (Tigre, Gondar and Gojjam)", endo.yohannes_north_1880, 1, 3505, false, false],
        ["abyssinia_1880", "Sultanate of Awsa", 1868, 1889, "Awsa", endo.awsa_1880, 1, 3505, false, false],
        ["abyssinia_1880", "Conquests of Menelik (Gurage and Gibe Tributaries)", 1875, 1889, "Gurage and Gibe Tributaries", endo.menelik_tributaries_1880, 1, 3505, false, false],
        ["abyssinia_1880", "Massawa and Keren (Egyptian Khedivate)", 1865, 1885, "Massawa and Keren (Egyptian Khedivate)", endo.massawa_keren_1880, 1, 6575, false, false],
        ["abyssinia_1880", "Harar (Egyptian Khedivate)", 1875, 1885, "Harar (Egyptian Khedivate)", endo.harar_1880, 1, 6575, false, false],
        ["abyssinia_1880", "Zeila and Berbera (Egyptian Somali Coast)", 1875, 1884, "Zeila and Berbera (Egyptian Somali Coast)", endo.zeila_berbera_1880, 1, 6575, false, false],
        ["west_africa_1300", "Songhay of the Sunnis", 1275, 1468, "Songhay of the Sunnis (Gao)", endo.gao_songhay_1300, 1, [3158, 4026], false, false],
        ["west_africa_1500", "Sultanate of Agadez (Air)", 1405, 1591, "Agadez (Air)", endo.agadez_1500, 1, [4026, 4049], false, false],
        ["west_africa_1500", "Hausa States (Gobir, Katsina, Daura, Kano, Kebbi, Zamfara and Zaria)", 1512, 1591, "Hausa Tributaries of Songhay", endo.hausa_1500, 1, 4026, false, false],
        ["west_africa_1500", "Kanem", 1381, 1780, "Kanem", endo.kanem_1500, 1, [2002, 3856], false, false],
        ["west_africa_1700", "Arma Pashalik of Timbuktu", 1591, 1826, "Arma Pashalik of Timbuktu", endo.timbuktu_kurmina_1500, 1, [4626, 4692], false, false],
        ["west_africa_1700", "Songhay (Dendi)", 1592, 1857, "Songhay (Dendi)", endo.dendi_1700, 1, 4628, false, false],
        ["west_africa_1700", "Segu (Bambara)", 1713, 1861, "Segu (Bambara)", endo.segu_1700, 1, 5195, false, false],
        ["west_africa_1700", "Kaarta (Bambara)", 1651, 1855, "Kaarta (Bambara)", "Kaarta", 1, 4902, false, false],
        ["west_africa_1700", "Khasso", 1680, 1780, "Khasso", endo.khasso_1700, 1, [4902, 2588, 4187, 3800], false, false],
        ["west_africa_1700", "Gadyaga", 1680, 1780, "Gajaaga", endo.gadyaga_1700, 1, 4902, false, false],
        ["west_africa_1700", "Bambuk", 1680, 1780, "Bambuk", endo.bambuk_1700, 1, 4902, false, false],
        ["west_africa_1700", "Guidimaka", 1680, 1780, "Guidimaka", endo.guidimaka_1700, 1, 4902, false, false],
        ["west_africa_1700", "Dagomba", 1480, 1744, "Dagomba", endo.dagomba_1700, 1, 3409, false, false],
        ["west_africa_1700", "Gonja", 1600, 1744, "Gonja", endo.gonja_1700, 1, 3409, false, false],
        ["bight_benin_1800", "Birnin Konni", 1780, 1808, "Birnin Konni", endo.birnin_konni_1800, 1, 3159, false, false],
        ["bight_benin_1800", "Gobir", 1780, 1808, "Gobir", endo.gobir_1800, 1, 3159, false, false],
        ["bight_benin_1800", "Zamfara", 1780, 1808, "Zamfara", endo.zamfara_1800, 1, 3159, false, false],
        ["bight_benin_1800", "Zurmi and Sabon Birni", 1780, 1808, "Zurmi and Sabon Birni", endo.zurmi_1800, 1, 3159, false, false],
        ["bight_benin_1800", "Kano", 1780, 1808, "Kano", endo.kano_1800, 1, [3763, 5817], false, false],
        ["bight_benin_1800", "Katsina", 1780, 1808, "Katsina", endo.katsina_1800, 1, [3166, 5817], false, false],
        ["bight_benin_1800", "Daura", 1780, 1808, "Daura", endo.daura_1800, 1, [3166, 3763, 5817], false, false],
        ["bight_benin_1800", "Kebbi", 1780, 1806, "Kebbi", endo.kebbi_1800, 1, [4352, 5817], false, false],
        ["bight_benin_1800", "Zazzau (Zaria)", 1780, 1808, "Zazzau (Zaria)", endo.zazzau_1800, 1, [4444, 5817], false, false],
        ["bight_benin_1800", "Damagaram, Muniyo and Kadzell", 1780, 1815, "Damagaram, Muniyo and Kadzell", endo.damagaram_1884, 1, [3856, 3159], false, false],
        ["bight_benin_1800", "Bagirmi", 1780, 1815, "Bagirmi", endo.bagirmi_1800, 1, [3856, 4163], false, false],
        ["bight_benin_1800", "Mandara", 1780, 1815, "Mandara", endo.mandara_1800, 1, 3856, false, false],
        ["bight_benin_1800", "Borno", 1780, 1893, "Borno Core", endo.borno_1800, 1, 3856, false, false],
        ["bight_benin_1800", "Borgu (Bussa and Nikki)", 1780, 1815, "Borgu (Bussa and Nikki)", endo.borgu_1800, 1, 3621, false, false],
        ["bight_benin_1800", "Nupe", 1780, 1815, "Nupe", endo.nupe_1800, 1, 3621, false, false],
        ["bight_benin_1800", "Oyo", 1780, 1837, "Oyo Core", endo.oyo_1800, 1, 3621, false, false],
        ["bight_benin_1800", "Ijesa", 1780, 1815, "Ijesa", endo.ijesa_1800, 1, 3621, false, false],
        ["bight_benin_1800", "Mahi", 1780, 1815, "Mahi", endo.mahi_1800, 1, 3621, false, false],
        ["bight_benin_1800", "Ketu", 1780, 1815, "Ketu", endo.ketu_1800, 1, 3621, false, false],
        ["bight_benin_1800", "Ife", 1780, 1815, "Ife", endo.ife_1800, 1, 3621, false, false],
        ["bight_benin_1800", "Dahomey", 1780, 1815, "Dahomey (Oyo Tributary)", endo.dahomey_1800, 1, 3621, false, false],
        ["bight_benin_1800", "Ijebu", 1780, 1837, "Ijebu", "Ìjẹ̀bú", 1, 3621, false, false],
        ["bight_benin_1800", "Benin", 1780, 1850, "Kingdom of Benin", endo.benin_1800, 1, 3068, false, false],
        ["bight_benin_1800", "Gonja", 1780, 1824, "Gonja", endo.gonja_1700, 1, 5154, false, false],
        ["senegal_1880", "Waalo", 1855, 1890, "Waalo (Cercle de Saint-Louis)", "Cercle de Dagana / Waalo", 1, 4942, false, false],
        ["senegal_1880", "Dimar", 1859, 1890, "Dimar", "Dimar", 1, 4942, false, false],
        ["senegal_1880", "Cayor", 1879, 1890, "Cayor", "Kajoor", 1, 4942, false, false],
        ["senegal_1880", "Baol", 1879, 1895, "Baol", "Bawol", 1, 4942, false, false],
        ["senegal_1880", "Futa Tooro", 1877, 1891, "Futa Tooro", "Fuuta Tooro", 1, 4942, false, false],
        ["senegal_1880", "Gajaaga (Bakel Protectorate)", 1855, 1895, "Gajaaga (Bakel Protectorate)", "Cercle de Bakel", 1, 4942, false, false],
        ["senegal_1880", "Saloum", 1879, 1895, "Saloum", "Saalum", 1, 4942, false, false],
        ["senegal_1880", "Logo", 1878, 1890, "Logo", "Logo", 1, 4942, false, false],
        ["senegal_1880", "Lower Casamance (Ziguinchor and Sedhiou)", 1879, 1895, "Lower Casamance", "Basse-Casamance", 1, 4942, false, false],
        ["senegal_1880", "Khasso", 1878, 1890, "Khasso", "Khasso", 1, 6484, false, false],
        ["senegal_1880", "Natiaga", 1878, 1890, "Natiaga", "Natiaga", 1, 6351, false, false],
        ["west_africa_1884", "Gwandu", 1810, 1903, "Gwandu Emirate", endo.gwandu_1884, 1, 5817, false, false],
        ["west_africa_1884", "Katsina", 1810, 1903, "Katsina Emirate", endo.katsina_1884, 1, 5817, false, false],
        ["west_africa_1884", "Misau-Katagum-Gombe", 1810, 1903, "Misau, Katagum and Gombe Emirates", endo.misau_1884, 1, 5817, false, false],
        ["west_africa_1884", "Adar-Gobir", 1810, 1899, "Adar and Gobir", endo.adar_gobir_1884, 1, 5817, false, false],
        ["west_africa_1884", "Ilorin", 1824, 1897, "Ilorin Emirate", endo.ilorin_1884, 1, 5817, false, false],
        ["west_africa_1884", "Dinguiraye", 1850, 1891, "Dinguiraye", endo.dinguiraye_1884, 1, 6351, false, false],
        ["west_africa_1884", "Brong Chiefdoms", 1874, 1901, "Brong Chiefdoms", "Brong", 1, 4804, false, false],
        ["west_africa_1884", "Ewe Coast", 1874, 1901, "Anlo and Ewe Coast", "Anlo", 1, 4804, false, false],
        ["west_africa_1884", "Old Calabar", 1870, 1891, "Old Calabar", endo.old_calabar_1884, 1, 5063, false, false],
        ["west_africa_1884", "New Oyo", 1837, 1893, "New Oyo", endo.new_oyo_1884, 1, 3621, false, false],
        ["west_africa_1884", "Empire of Ibadan", 1850, 1893, "Ibadan", endo.ibadan_1884, 1, 3621, false, false],
        ["west_africa_1884", "Yatenga", 1480, 1896, "Yatenga", "Yatenga", 1, [3179, 3086], false, false],
        ["west_africa_1884", "Wagadugu", 1480, 1896, "Wagadugu (Mossi)", "Wogodogo", 1, [3086, 3179], false, false],
        ["west_africa_1884", "Fada N'Gurma", 1480, 1896, "Fada N'Gurma", endo.fada_ngurma_1884, 1, [3179, 3086], false, false],
        ["west_africa_1884", "Dagomba", 1744, 1889, "Dagomba", endo.dagomba_1700, 1, 3409, false, false],
        ["west_africa_1884", "Damagaram (Zinder)", 1736, 1899, "Damagaram (Zinder)", endo.damagaram_1884, 1, [3856, 3159, 6792], false, false],
        ["central_africa_1700", "Tikar", 1600, 1800, "Tikar and Bamum Sphere", endo.bamum_tikar_1700, 1, 3892, false, false],
        ["central_africa_1700", "Tio", 1600, 1880, "Tio (Anziku)", endo.tio_anziku_1700, 1, [4792, 3925], false, false],
        ["central_africa_1700", "S.W. Mongo (North)", 1600, 1800, "Northern Mongo (Anziku Sphere)", "Mongo", 1, [4792, 3925], false, false],
        ["central_africa_1700", "Boma (S.W. Mongo)", 1600, 1800, "Boma", "Boma", 1, [4792, 3925], false, false],
        ["central_africa_1700", "Yaka", 1620, 1885, "Yaka", endo.yaka_1700, 1, [4746, 5121], false, false],
        ["central_africa_1700", "Kasanje", 1620, 1912, "Kasanje", endo.kasanje_1700, 1, [4413, 4746, 5315], false, false],
        ["central_africa_1700", "Ovimbundu (Mbailundu, Kakonda and Bihe)", 1701, 1903, "Ovimbundu Highlands", "Ovimbundu", 1, [4591, 5136, 5732], false, false],
        ["central_africa_1700", "Lunda Core", 1666, 1885, "Lunda Core (Mwata Yamvo)", endo.lunda_1700, 1, 4975, false, false],
        ["kongo_1650", "Soyo (Kongo)", 1492, 1858, "Province of Soyo", endo.soyo_1650, 1, [3845, 3925, 4954], false, false],
        ["kongo_1650", "Mpemba (Kongo)", 1492, 1858, "Province of Mpemba", endo.mpemba_1650, 1, [3845, 3925], false, false],
        ["kongo_1650", "Mbamba (Kongo)", 1492, 1858, "Province of Mbamba", endo.mbamba_1650, 1, [3845, 3925], false, false],
        ["kongo_1650", "Mbata (Kongo)", 1492, 1858, "Province of Mbata", endo.mbata_1650, 1, [3845, 3925], false, false],
        ["kongo_1650", "Mpangu (Kongo)", 1492, 1858, "Province of Mpangu", endo.mpangu_1650, 1, [3845, 3925], false, false],
        ["kongo_1650", "Nsundi (Kongo)", 1492, 1858, "Province of Nsundi", endo.nsundi_1650, 1, [3845, 3925], false, false],
        ["southern_africa_1750", "Portuguese Zambezia (Tete, Sena and Sofala)", 1575, 1836, "Portuguese Zambezia (Rios de Sena)", endo.zambezia_1750, 1, 4261, false, false],
        ["east_africa_1885", "Zanzibar Island (Zanzibar)", 1864, 1896, "Unguja (Zanzibar Island)", endo.zanzibar_isl_1885, 1, 6465, true, true],
        ["east_africa_1885", "Pemba Island (Zanzibar)", 1864, 1896, "Pemba Island", endo.pemba_isl_1885, 1, 6465, true, true],
        ["east_africa_1885", "Mafia Island (Zanzibar)", 1864, 1890, "Mafia Island", endo.mafia_isl_1885, 1, 6465, true, true],
        ["east_africa_1885", "Swahili Coast Mainland (Zanzibar)", 1864, 1890, "Mrima (Zanzibar Swahili Coast)", endo.swahili_coast_1885, 1, 6465, false, false],
        ["east_africa_1885", "Yao (Ruvuma)", 1870, 1890, "Ruvuma Yao Sphere", endo.yao_1885, 1, 6465, false, false],
        ["madagascar_merina_1885", "Kingdom of Imerina", 1870, 1895, "Imerina Core", "Fanjakan'Imerina", 1, 6041, true, true],
        ["madagascar_merina_1885", "Sakalava and Menabe", 1870, 1895, "Sakalava and Menabe", endo.sakalava_1885, 1, 6041, true, true],
        ["madagascar_merina_1885", "French Claims (Northwest Madagascar)", 1883, 1895, "Northwest Madagascar (Boina and Ambongo)", endo.boina_1885, 1, 6041, true, true],
        ["south_africa_1890", "Emigrant Tembuland", 1885, 1910, "Emigrant Thembuland", "Emigrant Thembuland", 1, 5582, false, false],
        ["south_africa_1890", "Tembuland", 1885, 1910, "Thembuland", "Thembuland", 1, 5582, false, false],
        ["south_africa_1890", "Transkei", 1879, 1910, "Transkei", "Transkei", 1, 5582, false, false],
        ["south_africa_1890", "East Griqualand", 1879, 1910, "East Griqualand", "Griqualand East", 1, 5582, false, false],
        ["south_africa_1890", "Pondoland", 1894, 1910, "Pondoland", "Pondoland", 1, 5582, false, false],
        ["south_africa_1890", "Port St. Johns (Cape Colony)", 1884, 1910, "Port St. Johns", "Port St. Johns", 1, 5582, false, false],
        ["south_africa_1890", "Walvis Bay (Cape Colony)", 1884, 1910, "Walvis Bay (Cape Colony)", "Walvisbaai", 1, 5582, false, false],
        ["south_africa_1890", "Stellaland (British Bechuanaland)", 1885, 1895, "Stellaland (British Bechuanaland)", "Stellaland", 1, 6689, false, false],
        ["south_africa_1890", "Bakwena (Bechuanaland Protectorate)", 1885, [1966, 9, 30], "Bakwena Reserve", "GaKwena", 1, 6684, false, false],
        ["south_africa_1890", "Bakgatla (Bechuanaland Protectorate)", 1885, [1966, 9, 30], "Bakgatla Reserve", "GaKgatla", 1, 6684, false, false],
        ["south_africa_1890", "Bangwaketse (Bechuanaland Protectorate)", 1885, [1966, 9, 30], "Bangwaketse Reserve", "GaNgwaketse", 1, 6684, false, false],
        ["south_africa_1890", "Barolong (Bechuanaland Protectorate)", 1885, [1966, 9, 30], "Barolong Farms", "Barolong", 1, 6684, false, false],
        ["south_africa_1890", "Ghanzi Crown Lands (Bechuanaland)", 1890, [1966, 9, 30], "Ghanzi Crown Lands", "Ghanzi Crown Lands", 1, 6684, false, false],
        ["south_africa_1890", "Bamangwato (Bechuanaland Protectorate)", 1890, [1966, 9, 30], "Bamangwato Reserve", "GaMmagwato", 1, 6684, false, false],
        ["south_africa_1890", "Upingtonia (German South-West Africa)", 1887, 1895, "Upingtonia (Grootfontein)", "Upingtonia", 1, 6661, false, false]
      ];

      let cache_plates = {};
      for (let idx_s = 0; idx_s < specs.length; idx_s++) {
        let [pid, feat_nm, y0, y1, disp, endonym, adm_lvl, ov_sid, isl, rem] = specs[idx_s];
        if (!cache_plates[pid]) cache_plates[pid] = await nc.loadPlateFeats(pid);
        let g = cache_plates[pid][feat_nm];
        if (!g) continue;
        let iv = {
          adm_level: adm_lvl,
          endonym: endonym,
          geom: g,
          name: disp,
          source: src[pid],
          t_end: Array.isArray(y1) ? nc.ts(y1[0], y1[1], y1[2]) : nc.ts(y1, 1, 1),
          t_start: Array.isArray(y0) ? nc.ts(y0[0], y0[1], y0[2]) : nc.ts(y0, 1, 1)
        };
        if (pid === "madagascar_merina_1885") iv.allow_large_constituent = true;
        let idx_str = String(idx_s).padStart(3, "0");
        let uid = `NI_PL_${pid.toUpperCase()}_${idx_str}`;
        let crk_key = crk[disp.toLowerCase()] || crk[feat_nm.toLowerCase()];
        let sids_list = Array.isArray(ov_sid)
          ? ov_sid.map(function (s) { return Math.trunc(s); })
          : (ov_sid !== null ? [Math.trunc(ov_sid)] : null);
        nc.addInterval(arg0_store, uid, iv, {
          allow_remote_polity: rem,
          allow_sids: sids_list,
          cross_region_key: crk_key,
          is_island: isl
        });
      }

      let hausa_e_mask = makePoly([[7.45, 8.0], [7.6, 8.9], [8.05, 10.2], [7.75, 11.4], [7.95, 12.6], [7.65, 14.0], [7.5, 16.0], [13.0, 16.0], [13.0, 8.0]]);
      let hausa_c_mask = makePoly([[5.6, 8.0], [5.75, 9.0], [6.0, 10.5], [5.6, 12.2], [5.8, 14.0], [5.55, 16.0], [7.5, 16.0], [7.65, 14.0], [7.95, 12.6], [7.75, 11.4], [8.05, 10.2], [7.6, 8.9], [7.45, 8.0]]);
      let hausa_w_mask = makePoly([[2.0, 8.0], [2.0, 16.0], [5.55, 16.0], [5.8, 14.0], [5.6, 12.2], [6.0, 10.5], [5.75, 9.0], [5.6, 8.0]]);
      let oyo_w_mask = makePoly([[0.0, 4.0], [0.0, 12.0], [4.65, 12.0], [4.5, 10.3], [4.8, 8.9], [4.55, 7.6], [4.85, 6.4], [4.65, 5.2], [4.45, 4.0]]);
      let benin_e_mask = makePoly([[4.45, 4.0], [4.65, 5.2], [4.85, 6.4], [4.55, 7.6], [4.8, 8.9], [4.5, 10.3], [4.65, 12.0], [10.0, 12.0], [10.0, 4.0]]);

      let split_specs = [
        ["west_africa_1700", "Hausa States (Gobir, Katsina, Kano, Kebbi and Zazzau)", hausa_e_mask, 1591, 1780, "Eastern Hausaland (Kano and Daura)", endo.kano_1800, [3763, 3166]],
        ["west_africa_1700", "Hausa States (Gobir, Katsina, Kano, Kebbi and Zazzau)", hausa_c_mask, 1591, 1780, "Central Hausaland (Katsina and Zazzau)", endo.katsina_1800, [3166, 4444, 3159]],
        ["west_africa_1700", "Hausa States (Gobir, Katsina, Kano, Kebbi and Zazzau)", hausa_w_mask, 1591, 1780, "Western Hausaland (Kebbi, Gobir and Zamfara)", endo.kebbi_1800, [4352, 3159]],
        ["west_africa_1700", "Oyo Empire and Yoruba–Benin Sphere", oyo_w_mask, 1600, 1780, "Oyo Empire and Western Yoruba", endo.oyo_1800, [3621, 3068, 3994]],
        ["west_africa_1700", "Oyo Empire and Yoruba–Benin Sphere", benin_e_mask, 1500, 1780, "Benin and Eastern Yoruba Sphere", endo.benin_1800, [3068, 3621]],
        ["central_africa_1700", "Loango", [10.0, -8.0, 15.0, -4.2], 1550, 1884, "Southern Loango (Buali and Kakongo)", endo.loango_1700, [3925, 3921]],
        ["southern_africa_1750", "Luba", [21.0, -12.0, 25.5, -2.0], 1701, 1890, "Western Luba", endo.luba_1700, [5133]],
        ["southern_africa_1750", "Luba", [25.5, -12.0, 31.0, -2.0], 1701, 1890, "Eastern Luba (Upemba)", endo.luba_1700, [5133]],
        ["southern_africa_1750", "Dutch South Africa", makePoly([[15.0, -36.5], [19.95, -36.5], [20.15, -34.4], [20.35, -33.7], [20.85, -33.1], [21.35, -32.4], [21.95, -31.5], [22.45, -30.5], [23.0, -26.5], [15.0, -26.5]]), 1652, 1795, "Cape and Stellenbosch District", "Distrik Kaap en Stellenbosch", [4926]],
        ["southern_africa_1750", "Dutch South Africa", makePoly([[19.95, -36.5], [20.15, -34.4], [20.35, -33.7], [20.85, -33.1], [21.35, -32.4], [21.95, -31.5], [22.45, -30.5], [23.0, -26.5], [30.0, -26.5], [30.0, -36.5]]), 1745, 1795, "Swellendam and Graaff-Reinet District", "Distrik Swellendam en Graaff-Reinet", [4926]]
      ];

      for (let idx_sp = 0; idx_sp < split_specs.length; idx_sp++) {
        let [pid, feat_nm, clip_spec, y0, y1, disp, endonym, sids] = split_specs[idx_sp];
        if (!cache_plates[pid]) cache_plates[pid] = await nc.loadPlateFeats(pid);
        let g_base = cache_plates[pid][feat_nm];
        let g_part = null;
        if (g_base) {
          g_part = Array.isArray(clip_spec)
            ? await nc.splitRegion(g_base, clip_spec[0], clip_spec[1], clip_spec[2], clip_spec[3])
            : await nc.safeClip(g_base, clip_spec);
        }
        if (!g_part || (await lib.approxKm2(g_part)) < 25.0) continue;
        let idx_str = String(idx_sp).padStart(3, "0");
        let uid = `NI_PL_${pid.toUpperCase()}_SP_${idx_str}`;
        nc.addInterval(arg0_store, uid, {
          adm_level: 1,
          endonym: endonym,
          geom: g_part,
          name: disp,
          source: src[pid],
          t_end: nc.ts(y1, 1, 1),
          t_start: nc.ts(y0, 1, 1)
        }, {
          allow_sids: sids,
          cross_region_key: crk[disp.toLowerCase()]
        });
      }
    }
  };

  module.exports = nicethi_precolonial_ohm;
}
