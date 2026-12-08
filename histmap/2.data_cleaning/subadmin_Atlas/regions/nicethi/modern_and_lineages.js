//Import modules
let fs = require("node:fs");
let path = require("node:path");
let lib = require(path.resolve(__dirname, "../region_extractor_lib.js"));
let nc = require(path.resolve(__dirname, "./common.js"));
let modern_adm = require(path.resolve(__dirname, "./modern_adm.js"));

//Initialise constants
let GeosFramework = lib.GeosFramework;
let TABLES = nc.NICETHI_TABLES;

//Exported module
{
  let modern_and_lineages = {
    /**
     * Extracts colonial federation + post-1950 legislative ADM1 lineages across all NICETHI countries.
     * @alias modern_and_lineages.extractAdm1Lineages
     *
     * @param {Object} arg0_store
     * @param {Object} arg1_meta
     * @param {Object} arg2_adm1
     * @returns {Promise<void>}
     */
    async extractAdm1Lineages (arg0_store, arg1_meta, arg2_adm1) {
      //Convert from parameters
      let store = arg0_store;
      let meta = arg1_meta;
      let adm1 = arg2_adm1;

      //Declare local instance variables.
      let src = meta.sources;
      let somaliland_regs = new Set(["Awdal", "Woqooyi Galbeed", "Togdheer", "Sanaag", "Sool"]);
      let som_all_sids = ((meta.country_allow_state_ids || {}).SOM) || [];
      let som_non_sl_sids = som_all_sids.map(function (s) { return Math.trunc(s); }).filter(function (s) {
        return s !== 6167 && s !== 7423 && s !== 7644;
      });

      let emit = async function (iso, units_map, y0_t, y1_t, src_key, opts) {
        let o = opts || {};
        let adm_lvl = (o.adm_lvl !== undefined) ? o.adm_lvl : 1;
        let allow_large = Boolean(o.allow_large);
        let crk_prefix = o.crk_prefix || null;
        let endo_fn = o.endo_fn || null;
        let uid_tag = o.uid_tag || null;
        let src_cite = src[src_key];
        let t0 = Array.isArray(y0_t) ? nc.ts(y0_t[0], y0_t[1], y0_t[2]) : nc.ts(y0_t, 1, 1);
        let t1 = (y1_t === null || y1_t === undefined)
          ? null
          : (Array.isArray(y1_t) ? nc.ts(y1_t[0], y1_t[1], y1_t[2]) : nc.ts(y1_t, 1, 1));
        let tag = uid_tag || `A${adm_lvl}`;
        let entries = Object.entries(units_map || {}).sort(function (a, b) {
          return a[0].localeCompare(b[0]);
        });
        for (let i = 0; i < entries.length; i++) {
          let nm = entries[i][0];
          let g = entries[i][1];
          if (!g || (await lib.approxKm2(g)) < 0.2) continue;
          let endo = endo_fn ? endo_fn(nm) : nc.resolveAdm1Endonym(iso, nm, meta);
          let is_isl = nc.ISLAND_ISOS.has(iso) || nc.ISLAND_UNIT_RE.test(nm);
          let is_rem = nc.REMOTE_ISOS.has(iso) || nc.REMOTE_UNIT_RE.test(nm);
          let uid = `NI_${iso}_${tag}_${nm.replace(/[^A-Za-z0-9]+/g, "_").toUpperCase()}`;
          let iv = {
            adm_level: adm_lvl,
            allow_large_constituent: allow_large,
            endonym: endo,
            geom: g,
            name: nm,
            source: src_cite,
            t_end: t1,
            t_start: t0
          };
          let allow_sids = (iso === "SOM" && !somaliland_regs.has(nm)) ? som_non_sl_sids : null;
          nc.addInterval(store, uid, iv, {
            allow_remote_polity: is_rem,
            allow_sids: allow_sids,
            cross_region_key: crk_prefix ? `${crk_prefix}_${nc.normKey(nm)}` : null,
            is_island: is_isl
          });
        }
      };

      let buildFromGroups = async function (iso_base, groups_dict) {
        let base = adm1[iso_base] || {};
        let out = {};
        let entries = Object.entries(groups_dict);
        for (let i = 0; i < entries.length; i++) {
          let gnm = entries[i][0];
          let members = entries[i][1];
          let gs = [];
          for (let x = 0; x < members.length; x++) {
            let m = members[x];
            if (base[m]) {
              gs.push(base[m]);
            } else {
              let mk = nc.normKey(m);
              for (let [bk, bg] of Object.entries(base)) {
                if (nc.normKey(bk) === mk) {
                  gs.push(bg);
                  break;
                }
              }
            }
          }
          let u = null;
          if (iso_base === "COD" && gs.length > 0) {
            let buf_gs = [];
            for (let x = 0; x < gs.length; x++) {
              let rep_g = await lib.repairGeom(gs[x]);
              if (rep_g) {
                let bg = await lib.repairGeom(await GeosFramework.buffer(rep_g, 1e-4));
                if (bg) buf_gs.push(bg);
              }
            }
            u = await nc.uUnion(buf_gs);
            if (u) u = await lib.repairGeom(await GeosFramework.buffer(u, -1e-4));
          } else {
            u = await nc.uUnion(gs);
          }
          if (u) out[gnm] = u;
        }
        return out;
      };

      // --- 1. Nigeria (7 Regimes: 1914..2026) ---
      let nga_3reg = {
        "Colony of Lagos": ["Lagos"],
        "Eastern Region": ["Abia", "Akwa Ibom", "Anambra", "Bayelsa", "Cross River", "Ebonyi", "Enugu", "Imo", "Rivers"],
        "Northern Region": ["Adamawa", "Bauchi", "Benue", "Borno", "Gombe", "Jigawa", "Kaduna", "Kano", "Katsina", "Kebbi", "Kogi", "Kwara", "Nasarawa", "Niger", "Plateau", "Sokoto", "Taraba", "Yobe", "Zamfara", "Abuja Federal Capital Territory"],
        "Western Region": ["Ekiti", "Ogun", "Ondo", "Osun", "Oyo", "Edo", "Delta"]
      };
      let nga_4reg = {
        "Eastern Region": nga_3reg["Eastern Region"],
        "Federal Territory of Lagos": ["Lagos"],
        "Mid-Western Region": ["Edo", "Delta"],
        "Northern Region": nga_3reg["Northern Region"],
        "Western Region": ["Ekiti", "Ogun", "Ondo", "Osun", "Oyo"]
      };
      let nga_21st = Object.assign({}, TABLES.nga_19st, {
        "Akwa Ibom": ["Akwa Ibom"],
        "Cross River": ["Cross River"],
        "Kaduna": ["Kaduna"],
        "Katsina": ["Katsina"]
      });
      await emit("NGA", await buildFromGroups("NGA", nga_3reg), [1914, 1, 1], [1963, 8, 9], "lineage_adm1");
      await emit("NGA", await buildFromGroups("NGA", nga_4reg), [1963, 8, 9], [1967, 5, 27], "lineage_adm1");
      await emit("NGA", await buildFromGroups("NGA", TABLES.nga_12st), [1967, 5, 27], [1976, 2, 3], "lineage_adm1");
      await emit("NGA", await buildFromGroups("NGA", TABLES.nga_19st), [1976, 2, 3], [1987, 9, 23], "lineage_adm1");
      await emit("NGA", await buildFromGroups("NGA", nga_21st), [1987, 9, 23], [1991, 8, 27], "lineage_adm1");
      await emit("NGA", await buildFromGroups("NGA", TABLES.nga_30st), [1991, 8, 27], [1996, 10, 1], "lineage_adm1");
      await emit("NGA", adm1.NGA, [1996, 10, 1], null, "geoboundaries_adm1");

      // --- 2. Democratic Republic of the Congo (4 Regimes: 1933..2026) ---
      let cod_9p = {
        "Bandundu": ["Kwango", "Kwilu", "Maï-Ndombe"],
        "Bas-Congo": ["Kongo-Central"],
        "Haut-Zaïre": TABLES.cod_6p.Orientale,
        "Kasaï-Occidental": ["Kasaï", "Kasaï-Central"],
        "Kasaï-Oriental": ["Kasaï-Oriental", "Lomami", "Sankuru"],
        "Kinshasa": ["Kinshasa"],
        "Kivu": TABLES.cod_6p.Kivu,
        "Shaba": TABLES.cod_6p.Katanga,
        "Équateur": TABLES.cod_6p["Équateur"]
      };
      let cod_11p = Object.assign({}, cod_9p);
      delete cod_11p.Kivu;
      cod_11p["Nord-Kivu"] = ["Nord-Kivu"];
      cod_11p["Sud-Kivu"] = ["Sud-Kivu"];
      cod_11p.Maniema = ["Maniema"];
      await emit("COD", await buildFromGroups("COD", TABLES.cod_6p), [1933, 1, 1], [1966, 7, 1], "lineage_adm1");
      await emit("COD", await buildFromGroups("COD", cod_9p), [1966, 7, 1], [1988, 7, 20], "lineage_adm1");
      await emit("COD", await buildFromGroups("COD", cod_11p), [1988, 7, 20], [2015, 7, 15], "lineage_adm1");
      await emit("COD", adm1.COD, [2015, 7, 15], null, "geoboundaries_adm1");

      // --- 3. Ethiopia & Eritrea ---
      let eth_hdx = {};
      let eth_gj = lib.loadJson(path.join(nc.NI_HDX, "hdx_codab_eth_adm1.geojson"));
      let eth_feats = eth_gj.features || [];
      for (let i = 0; i < eth_feats.length; i++) {
        let f = eth_feats[i];
        let nm = String((f.properties || {}).adm1_name || "").trim();
        if (nm === "Contested") continue;
        let g = await lib.repairGeom(f.geometry);
        if (nm && g) eth_hdx[nm] = g;
      }
      let eth_base_95 = adm1.ETH || {};
      let sidama_g = eth_hdx.Sidama || null;
      let swepr_g = eth_hdx["South West Ethiopia"] || null;
      let ceth_g = eth_hdx["Central Ethiopia"] || null;
      let seth_g = eth_hdx["South Ethiopia"] || null;
      for (let [nm, g] of Object.entries(eth_base_95).sort(function (a, b) { return a[0].localeCompare(b[0]); })) {
        if (nm === "Southern Nations, Nationalities, and Peoples' Region") {
          await emit("ETH", { [nm]: g }, [1995, 8, 21], [2020, 6, 18], "geoboundaries_adm1");
          if (sidama_g) {
            let snn_20 = (await nc.safeDiff(g, sidama_g)) || g;
            await emit("ETH", { [nm]: snn_20 }, [2020, 6, 18], [2021, 11, 23], "lineage_adm1");
            if (swepr_g) {
              let snn_21 = (await nc.safeDiff(snn_20, swepr_g)) || snn_20;
              await emit("ETH", { [nm]: snn_21 }, [2021, 11, 23], [2023, 8, 19], "lineage_adm1");
            }
          }
        } else {
          await emit("ETH", { [nm]: g }, [1995, 8, 21], null, "geoboundaries_adm1");
        }
      }
      if (sidama_g) await emit("ETH", { Sidama: sidama_g }, [2020, 6, 18], null, "hdx_codab");
      if (swepr_g) await emit("ETH", { "South West Ethiopia": swepr_g }, [2021, 11, 23], null, "hdx_codab");
      if (ceth_g) await emit("ETH", { "Central Ethiopia": ceth_g }, [2023, 8, 19], null, "hdx_codab");
      if (seth_g) await emit("ETH", { "South Ethiopia": seth_g }, [2023, 8, 19], null, "hdx_codab");

      let eth2_gj = lib.loadJson(path.join(nc.NI_GB, "ETH_ADM2.geojson"));
      let eth2_by_nm = {};
      for (let i = 0; i < (eth2_gj.features || []).length; i++) {
        let f = eth2_gj.features[i];
        let znm = nc.cleanDisplay((f.properties || {}).shapeName, meta.adm2_name_fixes);
        let g = await lib.repairGeom(f.geometry);
        if (znm && g) eth2_by_nm[znm] = eth2_by_nm[znm] ? (await nc.uUnion([eth2_by_nm[znm], g])) : g;
      }
      let eth_42 = {};
      let eth_63 = {};
      for (let [k, zs] of Object.entries(TABLES.eth_imp_groups)) {
        let part_g = await nc.uUnion(zs.filter(function (z) { return Boolean(eth2_by_nm[z]); }).map(function (z) { return eth2_by_nm[z]; }));
        if (part_g) eth_63[k] = part_g;
        if (k !== "Bale Province" && part_g) eth_42[k] = part_g;
      }
      let bale_g = await nc.uUnion((TABLES.eth_imp_groups["Bale Province"] || []).filter(function (z) { return Boolean(eth2_by_nm[z]); }).map(function (z) { return eth2_by_nm[z]; }));
      if (bale_g) eth_42["Hararghe Province"] = await nc.uUnion([eth_42["Hararghe Province"], bale_g]);
      await emit("ETH", eth_42, [1942, 1, 31], [1963, 1, 1], "lineage_adm1");
      await emit("ETH", eth_63, [1963, 1, 1], [1992, 1, 14], "lineage_adm1");
      await emit("ETH", eth_base_95, [1992, 1, 14], [1995, 8, 21], "lineage_adm1");

      let eri_union = await nc.uUnion(Object.values(adm1.ERI || {}));
      if (eri_union) await emit("ERI", { "Eritrea Province": eri_union }, [1952, 9, 15], [1996, 4, 15], "lineage_adm1", { allow_large: true });
      await emit("ERI", adm1.ERI, [1996, 4, 15], null, "geoboundaries_adm1");

      // --- 4. South Sudan ---
      await emit("SSD", adm1.SSD, [2011, 7, 9], null, "geoboundaries_adm1");

      // --- 5. Kenya ---
      await emit("KEN", await buildFromGroups("KEN", TABLES.ken_8p), [1963, 12, 12], [2013, 3, 27], "lineage_adm1");
      await emit("KEN", adm1.KEN, [2013, 3, 27], null, "geoboundaries_adm1");

      // --- 6. Ghana ---
      let gha_57 = {
        "Ashanti Region": ["Ashanti Region", "Bono Region", "Ahafo Region", "Bono East Region"],
        "Eastern Region": ["Eastern Region", "Greater Accra Region"],
        "Northern Region": ["Northern Region", "Savannah Region", "North East Region", "Upper East Region", "Upper West Region"],
        "Trans-Volta Togoland": ["Volta Region", "Oti Region"],
        "Western Region": ["Western Region", "Western North Region", "Central Region"]
      };
      let gha_60 = Object.assign({}, gha_57, {
        "Ashanti Region": ["Ashanti Region"],
        "Brong-Ahafo Region": ["Bono Region", "Ahafo Region", "Bono East Region"],
        "Northern Region": ["Northern Region", "Savannah Region", "North East Region"],
        "Upper Region": ["Upper East Region", "Upper West Region"],
        "Volta Region": gha_57["Trans-Volta Togoland"]
      });
      delete gha_60["Trans-Volta Togoland"];
      let gha_70 = Object.assign({}, gha_60, {
        "Central Region": ["Central Region"],
        "Western Region": ["Western Region", "Western North Region"]
      });
      let gha_83 = Object.assign({}, gha_70, {
        "Eastern Region": ["Eastern Region"],
        "Greater Accra Region": ["Greater Accra Region"],
        "Upper East Region": ["Upper East Region"],
        "Upper West Region": ["Upper West Region"]
      });
      delete gha_83["Upper Region"];
      await emit("GHA", await buildFromGroups("GHA", gha_57), [1957, 3, 6], [1960, 7, 1], "lineage_adm1");
      await emit("GHA", await buildFromGroups("GHA", gha_60), [1960, 7, 1], [1970, 1, 1], "lineage_adm1");
      await emit("GHA", await buildFromGroups("GHA", gha_70), [1970, 1, 1], [1983, 1, 1], "lineage_adm1");
      await emit("GHA", await buildFromGroups("GHA", gha_83), [1983, 1, 1], [2019, 2, 12], "lineage_adm1");
      await emit("GHA", adm1.GHA, [2019, 2, 12], null, "geoboundaries_adm1");

      // --- 7. Mali ---
      let mli_77 = Object.assign({}, TABLES.mli_60, {
        Bamako: ["Bamako"],
        Gao: ["Gao", "Kidal", "Ménaka"],
        Koulikoro: ["Koulikoro"],
        Tombouctou: ["Tombouctou"]
      });
      let mli_91 = Object.assign({}, mli_77, {
        Gao: ["Gao", "Ménaka"],
        Kidal: ["Kidal"]
      });
      await emit("MLI", await buildFromGroups("MLI", TABLES.mli_60), [1960, 9, 22], [1977, 7, 12], "lineage_adm1");
      await emit("MLI", await buildFromGroups("MLI", mli_77), [1977, 7, 12], [1991, 8, 8], "lineage_adm1");
      await emit("MLI", await buildFromGroups("MLI", mli_91), [1991, 8, 8], [2016, 1, 19], "lineage_adm1");
      await emit("MLI", adm1.MLI, [2016, 1, 19], [2023, 3, 13], "hdx_codab");

      let mli2_gj = lib.loadJson(path.join(nc.NI_GB, "MLI_ADM2.geojson"));
      let mli2_map = {};
      for (let i = 0; i < (mli2_gj.features || []).length; i++) {
        let f = mli2_gj.features[i];
        let g = await lib.repairGeom(f.geometry);
        if (g) mli2_map[nc.normKey((f.properties || {}).shapeName)] = g;
      }
      let mli_2023 = Object.assign({}, adm1.MLI);
      for (let [new_reg, spec] of Object.entries(TABLES.new_mli_splits)) {
        let par_reg = spec[0];
        let cercles = spec[1];
        let sub_g = await nc.uUnion(cercles.map(function (c) { return mli2_map[c]; }).filter(Boolean));
        if (sub_g) {
          mli_2023[new_reg] = sub_g;
          if (mli_2023[par_reg]) mli_2023[par_reg] = (await nc.safeDiff(mli_2023[par_reg], sub_g)) || mli_2023[par_reg];
        }
      }
      await emit("MLI", mli_2023, [2023, 3, 13], null, "lineage_adm1");

      // --- 8. Madagascar ---
      await emit("MDG", await buildFromGroups("MDG", TABLES.mdg_6p), [1946, 1, 1], [2009, 10, 4], "lineage_adm1");
      await emit("MDG", adm1.MDG, [2009, 10, 4], null, "geoboundaries_adm1");

      // --- 9. Tanzania ---
      let tza2_gj = lib.loadJson(path.join(nc.NI_GB, "TZA_ADM2.geojson"));
      let songwe_set = new Set(["ileje", "mbozi", "momba", "songwe", "tunduma"]);
      let songwe_parts = [];
      for (let i = 0; i < (tza2_gj.features || []).length; i++) {
        let f = tza2_gj.features[i];
        if (songwe_set.has(nc.normKey((f.properties || {}).shapeName))) {
          let g = await lib.repairGeom(f.geometry);
          if (g) songwe_parts.push(g);
        }
      }
      let songwe_g = await nc.uUnion(songwe_parts);
      let tza_base = adm1.TZA || {};
      let unguja_g = await nc.uUnion([tza_base["Zanzibar Urban-West"], tza_base["Zanzibar North"], tza_base["Zanzibar South and Central"]].filter(Boolean));
      let pemba_g = await nc.uUnion([tza_base["North Pemba"], tza_base["South Pemba"]].filter(Boolean));
      if (unguja_g && pemba_g) await emit("TZA", { Pemba: pemba_g, Unguja: unguja_g }, [1910, 1, 1], [1967, 1, 1], "lineage_adm1");

      let znz_regs = new Set(["Zanzibar Urban-West", "Zanzibar North", "Zanzibar South and Central", "North Pemba", "South Pemba"]);
      for (let znm of znz_regs) {
        if (tza_base[znm]) await emit("TZA", { [znm]: tza_base[znm] }, [1967, 1, 1], null, "geoboundaries_adm1");
      }
      let tza_main = {};
      for (let [k, v] of Object.entries(tza_base)) {
        if (!znz_regs.has(k)) tza_main[k] = v;
      }
      let tza_breaks = [1964, 1971, 1974, 2002, 2012, 2016];
      for (let bi = 0; bi < tza_breaks.length; bi++) {
        let y0 = tza_breaks[bi];
        let y1 = (bi + 1 < tza_breaks.length) ? tza_breaks[bi + 1] : null;
        let parent_of = {};
        for (let [c, sp] of Object.entries(TABLES.tza_splits)) {
          if (sp[0] > y0) parent_of[c] = sp[1];
        }
        let grps = {};
        for (let [rnm, rg] of Object.entries(tza_main)) {
          let cur = rnm;
          let seen = new Set();
          while (parent_of[cur] && !seen.has(cur)) {
            seen.add(cur);
            cur = parent_of[cur];
          }
          if (!grps[cur]) grps[cur] = [];
          grps[cur].push(rg);
        }
        let era_map = {};
        for (let [k, gs] of Object.entries(grps)) {
          let u = await nc.uUnion(gs);
          if (u) era_map[k] = u;
        }
        if (y0 >= 2016 && songwe_g && era_map.Mbeya) {
          era_map.Songwe = songwe_g;
          era_map.Mbeya = (await nc.safeDiff(era_map.Mbeya, songwe_g)) || era_map.Mbeya;
        }
        let t_end_t = y1 ? [y1, 1, (y1 === 2016) ? 29 : 1] : null;
        let t_start_t = (y0 === 1964) ? [1964, 4, 26] : ((y0 === 2016) ? [2016, 1, 29] : [y0, 1, 1]);
        await emit("TZA", era_map, t_start_t, t_end_t, (y0 < 2016) ? "lineage_adm1" : "geoboundaries_adm1");
      }

      // --- 10. Cameroon ---
      let cmr_7p = {
        "Centre-Sud": ["Centre", "South"],
        East: ["East"],
        Littoral: ["Littoral"],
        Nord: ["Adamaoua", "North", "Far North"],
        "North-West": ["North-West"],
        "South-West": ["South-West"],
        West: ["West"]
      };
      await emit("CMR", await buildFromGroups("CMR", cmr_7p), [1972, 6, 2], [1983, 8, 22], "lineage_adm1");
      await emit("CMR", adm1.CMR, [1983, 8, 22], null, "geoboundaries_adm1");

      // --- 11. Namibia ---
      let nam2_gj = lib.loadJson(path.join(nc.NI_GB, "NAM_ADM2.geojson"));
      let kav_w_parts = [];
      let kav_names = new Set(["kahenge", "kapako", "mpungu"]);
      for (let i = 0; i < (nam2_gj.features || []).length; i++) {
        let f = nam2_gj.features[i];
        let nk = nc.normKey((f.properties || {}).shapeName);
        let g = await lib.repairGeom(f.geometry);
        if (!g) continue;
        let rp = await GeosFramework.representativePoint(g);
        if (kav_names.has(nk) || (nk === "luderitz" && rp && rp[0] > 17.8 && rp[0] < 19.2 && rp[1] > -19.5)) {
          kav_w_parts.push(g);
        }
      }
      let nam_base = adm1.NAM || {};
      await emit("NAM", nam_base, [1992, 8, 31], [2013, 8, 8], "geoboundaries_adm1");
      let nam_14 = {};
      for (let [k, v] of Object.entries(nam_base)) {
        if (k !== "Kavango" && k !== "Caprivi") nam_14[k] = v;
      }
      if (nam_base.Caprivi) nam_14.Zambezi = nam_base.Caprivi;
      if (kav_w_parts.length > 0 && nam_base.Kavango) {
        let kw_g = await nc.safeClip(nam_base.Kavango, await nc.uUnion(kav_w_parts));
        let ke_g = kw_g ? (await nc.safeDiff(nam_base.Kavango, kw_g)) : null;
        if (kw_g && ke_g) {
          nam_14["Kavango West"] = kw_g;
          nam_14["Kavango East"] = ke_g;
        } else {
          nam_14.Kavango = nam_base.Kavango;
        }
      } else if (nam_base.Kavango) {
        nam_14.Kavango = nam_base.Kavango;
      }
      await emit("NAM", nam_14, [2013, 8, 8], null, "lineage_adm1");

      // --- 12. Niger ---
      let ner_7 = Object.assign({}, adm1.NER);
      if (ner_7.Niamey && ner_7["Tillabéri"]) {
        ner_7.Niamey = await nc.uUnion([ner_7.Niamey, ner_7["Tillabéri"]]);
        delete ner_7["Tillabéri"];
      }
      await emit("NER", ner_7, [1964, 7, 17], [1992, 1, 1], "lineage_adm1");
      await emit("NER", adm1.NER, [1992, 1, 1], null, "geoboundaries_adm1");

      // --- 13. Benin ---
      await emit("BEN", await buildFromGroups("BEN", TABLES.ben_6p), [1960, 8, 1], [1999, 1, 15], "lineage_adm1");
      await emit("BEN", adm1.BEN, [1999, 1, 15], null, "geoboundaries_adm1");

      // --- 14. Senegal ---
      let sen_76 = Object.assign({}, TABLES.sen_60, { Diourbel: ["Diourbel"], Louga: ["Louga"] });
      let sen_84 = Object.assign({}, sen_76, {
        Fatick: ["Fatick"],
        Kaolack: ["Kaolack", "Kaffrine"],
        Kolda: ["Kolda", "Sédhiou"],
        Ziguinchor: ["Ziguinchor"]
      });
      let sen_02 = Object.assign({}, sen_84, { Matam: ["Matam"], "Saint-Louis": ["Saint-Louis"] });
      await emit("SEN", await buildFromGroups("SEN", TABLES.sen_60), [1960, 6, 20], [1976, 7, 1], "lineage_adm1");
      await emit("SEN", await buildFromGroups("SEN", sen_76), [1976, 7, 1], [1984, 3, 24], "lineage_adm1");
      await emit("SEN", await buildFromGroups("SEN", sen_84), [1984, 3, 24], [2002, 2, 21], "lineage_adm1");
      await emit("SEN", await buildFromGroups("SEN", sen_02), [2002, 2, 21], [2008, 9, 10], "lineage_adm1");
      await emit("SEN", adm1.SEN, [2008, 9, 10], null, "geoboundaries_adm1");

      // --- 15. Sierra Leone ---
      let sle2_gj = lib.loadJson(path.join(nc.NI_GB, "SLE_ADM2.geojson"));
      let nw_parts = [];
      for (let i = 0; i < (sle2_gj.features || []).length; i++) {
        let f = sle2_gj.features[i];
        let nk = nc.normKey((f.properties || {}).shapeName);
        if (nk === "kambia" || nk === "port loko") {
          let g = await lib.repairGeom(f.geometry);
          if (g) nw_parts.push(g);
        }
      }
      let nw_g = await nc.uUnion(nw_parts);
      await emit("SLE", adm1.SLE, [1961, 4, 27], [2017, 7, 1], "geoboundaries_adm1");
      let sle_17 = Object.assign({}, adm1.SLE);
      if (nw_g && sle_17.Northern) {
        sle_17["North West"] = nw_g;
        sle_17.Northern = (await nc.safeDiff(sle_17.Northern, nw_g)) || sle_17.Northern;
      }
      await emit("SLE", sle_17, [2017, 7, 1], null, "lineage_adm1");

      // --- 16. Mozambique ---
      let moz_75 = {};
      for (let [k, v] of Object.entries(adm1.MOZ || {})) {
        if (k !== "Maputo City" && k !== "Maputo_incl_city") moz_75[k] = v;
      }
      if ((adm1.MOZ || {}).Maputo_incl_city) moz_75.Maputo = adm1.MOZ.Maputo_incl_city;
      let moz_84 = {};
      for (let [k, v] of Object.entries(adm1.MOZ || {})) {
        if (k !== "Maputo_incl_city") moz_84[k] = v;
      }
      await emit("MOZ", moz_75, [1975, 6, 25], [1984, 1, 1], "lineage_adm1");
      await emit("MOZ", moz_84, [1984, 1, 1], null, "geoboundaries_adm1");

      // --- 17. Additional clean post-independence split lineages ---
      let selfGroup = function (iso, omit_set) {
        let d = {};
        for (let k of Object.keys(adm1[iso] || {})) {
          if (!omit_set.has(k)) d[k] = [k];
        }
        return d;
      };
      let cog_67 = await buildFromGroups("COG", Object.assign(selfGroup("COG", new Set(["Cuvette-Ouest", "Pointe-Noire"])), {
        Cuvette: ["Cuvette", "Cuvette-Ouest"],
        Kouilou: ["Kouilou", "Pointe-Noire"]
      }));
      let cog_95 = await buildFromGroups("COG", Object.assign(selfGroup("COG", new Set(["Pointe-Noire"])), {
        Kouilou: ["Kouilou", "Pointe-Noire"]
      }));
      await emit("COG", cog_67, [1967, 1, 1], [1995, 1, 1], "lineage_adm1");
      await emit("COG", cog_95, [1995, 1, 1], [2003, 1, 1], "lineage_adm1");
      await emit("COG", adm1.COG, [2003, 1, 1], null, "geoboundaries_adm1");

      let zmb_64 = await buildFromGroups("ZMB", Object.assign(selfGroup("ZMB", new Set(["Lusaka", "Muchinga"])), {
        Central: ["Central", "Lusaka"],
        Northern: ["Northern", "Muchinga"]
      }));
      let zmb_73 = await buildFromGroups("ZMB", Object.assign(selfGroup("ZMB", new Set(["Muchinga"])), {
        Northern: ["Northern", "Muchinga"]
      }));
      await emit("ZMB", zmb_64, [1964, 10, 24], [1973, 1, 1], "lineage_adm1");
      await emit("ZMB", zmb_73, [1973, 1, 1], [2011, 11, 1], "lineage_adm1");
      await emit("ZMB", adm1.ZMB, [2011, 11, 1], null, "geoboundaries_adm1");

      let zwe_70 = await buildFromGroups("ZWE", Object.assign(selfGroup("ZWE", new Set(["Bulawayo", "Harare"])), {
        "Mashonaland East": ["Mashonaland East", "Harare"],
        "Matabeleland North": ["Matabeleland North", "Bulawayo"]
      }));
      await emit("ZWE", zwe_70, [1964, 1, 1], [1997, 1, 1], "lineage_adm1");
      await emit("ZWE", adm1.ZWE, [1997, 1, 1], null, "geoboundaries_adm1");

      let frn_units = {
        "Northern Rhodesia": await nc.uUnion(Object.values(adm1.ZMB || {})),
        Nyasaland: await nc.uUnion(Object.values(adm1.MWI || {})),
        "Southern Rhodesia": await nc.uUnion(Object.values(adm1.ZWE || {}))
      };
      for (let [unm, ug] of Object.entries(frn_units)) {
        if (!ug) continue;
        nc.addInterval(store, `NI_FRN_${unm.replace(/[^A-Za-z0-9]+/g, "_").toUpperCase()}`, {
          adm_level: 1,
          endonym: unm,
          geom: ug,
          name: unm,
          source: src.lineage_adm1,
          state_id_override: 7382,
          t_end: nc.ts(1963, 12, 31),
          t_start: nc.ts(1953, 9, 3)
        });
      }
      if (frn_units.Nyasaland) {
        await emit("MWI", { Nyasaland: frn_units.Nyasaland }, [1964, 1, 1], [1964, 7, 6], "lineage_adm1", { allow_large: true });
      }

      let bdi_82 = await buildFromGroups("BDI", Object.assign(selfGroup("BDI", new Set(["Bujumbura Mairie", "Bujumbura Rural", "Mwaro", "Rumonge"])), {
        Bujumbura: ["Bujumbura Mairie", "Bujumbura Rural"],
        Bururi: ["Bururi", "Rumonge"],
        Muramvya: ["Muramvya", "Mwaro"]
      }));
      let bdi_91 = await buildFromGroups("BDI", Object.assign(selfGroup("BDI", new Set(["Mwaro", "Rumonge"])), {
        Bururi: ["Bururi", "Rumonge"],
        Muramvya: ["Muramvya", "Mwaro"]
      }));
      let bdi_98 = await buildFromGroups("BDI", Object.assign(selfGroup("BDI", new Set(["Rumonge"])), {
        Bururi: ["Bururi", "Rumonge"]
      }));
      await emit("BDI", bdi_82, [1982, 9, 24], [1991, 1, 1], "lineage_adm1");
      await emit("BDI", bdi_91, [1991, 1, 1], [1998, 1, 1], "lineage_adm1");
      await emit("BDI", bdi_98, [1998, 1, 1], [2015, 3, 26], "lineage_adm1");
      await emit("BDI", adm1.BDI, [2015, 3, 26], null, "geoboundaries_adm1");

      let bwa_66 = await buildFromGroups("BWA", Object.assign(selfGroup("BWA", new Set(["Chobe District"])), {
        "North-West District": ["North-West District", "Chobe District"]
      }));
      await emit("BWA", bwa_66, [1966, 9, 30], [2001, 1, 1], "lineage_adm1");
      await emit("BWA", adm1.BWA, [2001, 1, 1], null, "geoboundaries_adm1");

      let dji_77 = await buildFromGroups("DJI", Object.assign(selfGroup("DJI", new Set(["Arta"])), {
        Dikhil: ["Dikhil", "Arta"]
      }));
      await emit("DJI", dji_77, [1977, 6, 27], [2002, 7, 7], "lineage_adm1");
      await emit("DJI", adm1.DJI, [2002, 7, 7], null, "geoboundaries_adm1");

      let tgo_66 = await buildFromGroups("TGO", Object.assign(selfGroup("TGO", new Set(["Kara Region"])), {
        "Centrale Region": ["Centrale Region", "Kara Region"]
      }));
      await emit("TGO", tgo_66, [1966, 1, 1], [1981, 1, 1], "lineage_adm1");
      await emit("TGO", adm1.TGO, [1981, 1, 1], null, "geoboundaries_adm1");

      let tcd_60 = await buildFromGroups("TCD", {
        Batha: ["Batha"],
        Biltine: ["Wadi Fira"],
        "Borkou-Ennedi-Tibesti": ["Borkou", "Ennedi-Est", "Ennedi-Ouest", "Tibesti"],
        "Chari-Baguirmi": ["Chari-Baguirmi", "Hadjer-Lamis", "N'Djamena Region"],
        Guéra: ["Guéra"],
        Kanem: ["Kanem", "Bahr el Gazel"],
        Lac: ["Lac"],
        "Logone Occidental": ["Logone Occidental"],
        "Logone Oriental": ["Logone Oriental"],
        "Mayo-Kebbi": ["Mayo-Kebbi Est", "Mayo-Kebbi Ouest"],
        "Moyen-Chari": ["Moyen-Chari", "Mandoul"],
        Ouaddaï: ["Ouaddaï", "Sila"],
        Salamat: ["Salamat"],
        Tandjilé: ["Tandjilé"]
      });
      let tcd_02 = await buildFromGroups("TCD", Object.assign(selfGroup("TCD", new Set(["Bahr el Gazel", "Sila", "Borkou", "Ennedi-Est", "Ennedi-Ouest", "Tibesti"])), {
        "Borkou-Ennedi-Tibesti": ["Borkou", "Ennedi-Est", "Ennedi-Ouest", "Tibesti"],
        Kanem: ["Kanem", "Bahr el Gazel"],
        Ouaddaï: ["Ouaddaï", "Sila"]
      }));
      let tcd_08 = await buildFromGroups("TCD", Object.assign(selfGroup("TCD", new Set(["Ennedi-Est", "Ennedi-Ouest"])), {
        Ennedi: ["Ennedi-Est", "Ennedi-Ouest"]
      }));
      await emit("TCD", tcd_60, [1960, 8, 11], [2002, 10, 17], "lineage_adm1");
      await emit("TCD", tcd_02, [2002, 10, 17], [2008, 2, 19], "lineage_adm1");
      await emit("TCD", tcd_08, [2008, 2, 19], [2012, 9, 4], "lineage_adm1");
      await emit("TCD", adm1.TCD, [2012, 9, 4], null, "geoboundaries_adm1");

      let civ2_map = {};
      let civ2_gj = lib.loadJson(path.join(nc.NI_GB, "CIV_ADM2.geojson"));
      for (let i = 0; i < (civ2_gj.features || []).length; i++) {
        let f = civ2_gj.features[i];
        let cnm = nc.cleanDisplay((f.properties || {}).shapeName, meta.adm1_name_fixes);
        let cg = await lib.repairGeom(f.geometry);
        if (cnm && cg) civ2_map[cnm] = civ2_map[cnm] ? (await nc.uUnion([civ2_map[cnm], cg])) : cg;
      }
      let civUnion = async function (members) {
        return nc.uUnion(members.filter(function (m) { return Boolean(civ2_map[m]); }).map(function (m) { return civ2_map[m]; }));
      };
      let civ_91_spec = {
        Centre: ["Bélier", "Yamoussoukro"],
        "Centre-Est": ["Indénié-Djuablin", "N'Zi", "Iffou", "Moronou"],
        "Centre-Nord": ["Gbêkê", "Hambol"],
        "Centre-Ouest": ["Haut-Sassandra", "Marahoué", "Gôh", "Lôh-Djiboua"],
        Nord: ["Poro", "Tchologo", "Bagoué"],
        "Nord-Est": ["Bounkani", "Gontougo"],
        "Nord-Ouest": ["Folon", "Kabadougou", "Bafing", "Worodougou", "Béré"],
        Ouest: ["Tonkpi", "Cavally", "Guémon"],
        Sud: ["Abidjan", "Grands Ponts", "Me", "Mé", "Agnéby-Tiassa", "Sud-Comoé"],
        "Sud-Ouest": ["San-Pédro", "Nawa", "Gbôklé"]
      };
      let civ_97_spec = {
        "Agnéby": ["Agnéby-Tiassa"],
        Bafing: ["Bafing"],
        "Bas-Sassandra": ["San-Pédro", "Nawa", "Gbôklé"],
        "Denguélé": ["Folon", "Kabadougou"],
        "Dix-Huit Montagnes": ["Tonkpi"],
        Fromager: ["Gôh"],
        "Haut-Sassandra": ["Haut-Sassandra"],
        Lacs: ["Bélier", "Yamoussoukro"],
        Lagunes: ["Abidjan", "Grands Ponts", "Me", "Mé"],
        "Marahoué": ["Marahoué"],
        "Moyen-Cavally": ["Cavally", "Guémon"],
        "Moyen-Comoé": ["Indénié-Djuablin"],
        "N'Zi-Comoé": ["N'Zi", "Iffou", "Moronou"],
        Savanes: ["Poro", "Tchologo", "Bagoué"],
        "Sud-Bandama": ["Lôh-Djiboua"],
        "Sud-Comoé": ["Sud-Comoé"],
        "Vallée du Bandama": ["Gbêkê", "Hambol"],
        Worodougou: ["Worodougou", "Béré"],
        Zanzan: ["Bounkani", "Gontougo"]
      };
      let civ_91 = {};
      for (let [k, ms] of Object.entries(civ_91_spec)) civ_91[k] = await civUnion(ms);
      let civ_97 = {};
      for (let [k, ms] of Object.entries(civ_97_spec)) civ_97[k] = await civUnion(ms);
      let civEndo = function (nm) { return nc.frenchDe("Région", nm); };
      await emit("CIV", civ_91, [1991, 1, 1], [1997, 1, 15], "lineage_adm1", { endo_fn: civEndo, uid_tag: "R91" });
      await emit("CIV", civ_97, [1997, 1, 15], [2011, 9, 28], "lineage_adm1", { endo_fn: civEndo, uid_tag: "R97" });
      await emit("CIV", adm1.CIV, [2011, 9, 28], null, "geoboundaries_adm1");

      let bfa2_map = {};
      let bfa2_gj = lib.loadJson(path.join(nc.NI_GB, "BFA_ADM2.geojson"));
      for (let i = 0; i < (bfa2_gj.features || []).length; i++) {
        let f = bfa2_gj.features[i];
        let bnm = nc.cleanDisplay((f.properties || {}).shapeName, meta.adm1_name_fixes);
        let bg = await lib.repairGeom(f.geometry);
        if (bnm && bg) bfa2_map[bnm] = bfa2_map[bnm] ? (await nc.uUnion([bfa2_map[bnm], bg])) : bg;
      }
      let bfa_parent84 = {
        "Balé": "Mouhoun",
        Banwa: "Kossi",
        Ioba: "Bougouriba",
        Komonjdjari: "Gourma",
        Kompienga: "Gourma",
        "Koulpélogo": "Boulgou",
        "Kourwéogo": "Oubritenga",
        "Léraba": "Comoé",
        Loroum: "Yatenga",
        Nayala: "Sourou",
        Noumbiel: "Poni",
        Tuy: "Houet",
        Yagha: "Séno",
        Ziro: "Sissili",
        Zondoma: "Passoré"
      };
      let bfa_84_grps = {};
      for (let [bnm, bg] of Object.entries(bfa2_map)) {
        let par = bfa_parent84[bnm] || bnm;
        if (!bfa_84_grps[par]) bfa_84_grps[par] = [];
        bfa_84_grps[par].push(bg);
      }
      let bfa_84 = {};
      for (let [k, gs] of Object.entries(bfa_84_grps)) bfa_84[k] = await nc.uUnion(gs);
      let bfaEndo = function (nm) { return nc.frenchDe("Province", nm); };
      await emit("BFA", bfa_84, [1984, 8, 15], [1996, 4, 24], "lineage_adm1", { endo_fn: bfaEndo, uid_tag: "P84" });
      await emit("BFA", bfa2_map, [1996, 4, 24], [2001, 7, 2], "lineage_adm1", { endo_fn: bfaEndo, uid_tag: "P96" });
      await emit("BFA", adm1.BFA, [2001, 7, 2], null, "geoboundaries_adm1");

      let rwa2_map = {};
      let rwa2_gj = lib.loadJson(path.join(nc.NI_GB, "RWA_ADM2.geojson"));
      for (let i = 0; i < (rwa2_gj.features || []).length; i++) {
        let f = rwa2_gj.features[i];
        let rnm = nc.cleanDisplay((f.properties || {}).shapeName, meta.adm1_name_fixes);
        let rg = await lib.repairGeom(f.geometry);
        if (rnm && rg) rwa2_map[rnm] = rwa2_map[rnm] ? (await nc.uUnion([rwa2_map[rnm], rg])) : rg;
      }
      let rwaUnion = async function (members) {
        return nc.uUnion(members.filter(function (m) { return Boolean(rwa2_map[m]); }).map(function (m) { return rwa2_map[m]; }));
      };
      let rwa_62_spec = Object.assign({}, TABLES.rwa_96_spec, {
        Byumba: ["Gicumbi", "Nyagatare", "Gatsibo"],
        "Kigali Rural": ["Bugesera", "Rulindo", "Gasabo", "Kicukiro", "Nyarugenge"]
      });
      delete rwa_62_spec.Umutara;
      delete rwa_62_spec["Kigali City"];
      let rwa_62 = {};
      for (let [k, ms] of Object.entries(rwa_62_spec)) rwa_62[k] = await rwaUnion(ms);
      let rwa_96 = {};
      for (let [k, ms] of Object.entries(TABLES.rwa_96_spec)) rwa_96[k] = await rwaUnion(ms);
      await emit("RWA", rwa_62, [1962, 7, 1], [1996, 4, 19], "lineage_adm1");
      await emit("RWA", rwa_96, [1996, 4, 19], [2006, 1, 1], "lineage_adm1");
      await emit("RWA", adm1.RWA, [2006, 1, 1], null, "geoboundaries_adm1");

      let cpv_75 = await buildFromGroups("CPV", Object.assign(selfGroup("CPV", new Set([
        "Ribeira Brava", "Tarrafal de São Nicolau", "Ribeira Grande de Santiago",
        "São Salvador do Mundo", "São Lourenço dos Órgãos", "Santa Catarina do Fogo"
      ])), {
        Praia: ["Praia", "Ribeira Grande de Santiago"],
        "Santa Catarina": ["Santa Catarina", "São Salvador do Mundo"],
        "Santa Cruz": ["Santa Cruz", "São Lourenço dos Órgãos"],
        "São Filipe": ["São Filipe", "Santa Catarina do Fogo"],
        "São Nicolau": ["Ribeira Brava", "Tarrafal de São Nicolau"]
      }));
      await emit("CPV", cpv_75, [1975, 7, 5], [2005, 1, 1], "lineage_adm1");
      await emit("CPV", adm1.CPV, [2005, 1, 1], null, "geoboundaries_adm1");

      let lbr_64 = await buildFromGroups("LBR", Object.assign(selfGroup("LBR", new Set(["Bomi", "Margibi", "Grand Kru", "Rivercess", "River Gee", "Gbarpolu"])), {
        "Grand Bassa": ["Grand Bassa", "Rivercess"],
        "Grand Gedeh": ["Grand Gedeh", "River Gee"],
        Lofa: ["Lofa", "Gbarpolu"],
        Maryland: ["Maryland", "Grand Kru"],
        Montserrado: ["Montserrado", "Bomi", "Margibi"]
      }));
      let lbr_84 = await buildFromGroups("LBR", Object.assign(selfGroup("LBR", new Set(["River Gee", "Gbarpolu"])), {
        "Grand Gedeh": ["Grand Gedeh", "River Gee"],
        Lofa: ["Lofa", "Gbarpolu"]
      }));
      let lbr_00 = await buildFromGroups("LBR", Object.assign(selfGroup("LBR", new Set(["Gbarpolu"])), {
        Lofa: ["Lofa", "Gbarpolu"]
      }));
      await emit("LBR", lbr_64, [1964, 1, 1], [1984, 1, 1], "lineage_adm1");
      await emit("LBR", lbr_84, [1984, 1, 1], [2000, 6, 1], "lineage_adm1");
      await emit("LBR", lbr_00, [2000, 6, 1], [2003, 1, 1], "lineage_adm1");
      await emit("LBR", adm1.LBR, [2003, 1, 1], null, "geoboundaries_adm1");

      let zaf_renames = {
        Gauteng: [1994, 4, 27, "PWV (Pretoria-Witwatersrand-Vereeniging)", 1994, 12, 9],
        Limpopo: [1994, 4, 27, "Northern Transvaal", 2003, 6, 11],
        Mpumalanga: [1994, 4, 27, "Eastern Transvaal", 1995, 8, 24]
      };
      for (let [pnm, pg] of Object.entries(adm1.ZAF || {}).sort(function (a, b) { return a[0].localeCompare(b[0]); })) {
        if (zaf_renames[pnm]) {
          let r = zaf_renames[pnm];
          await emit("ZAF", { [r[3]]: pg }, [r[0], r[1], r[2]], [r[4], r[5], r[6]], "lineage_adm1");
          await emit("ZAF", { [pnm]: pg }, [r[4], r[5], r[6]], null, "geoboundaries_adm1");
        } else {
          await emit("ZAF", { [pnm]: pg }, [1994, 4, 27], null, "geoboundaries_adm1");
        }
      }

      let gadm_simple_isos = new Set(["ATF", "MYT", "REU", "SHN"]);
      for (let [iso, st_t] of Object.entries(TABLES.simple_starts).sort(function (a, b) { return a[0].localeCompare(b[0]); })) {
        if (!adm1[iso]) continue;
        let src_k = gadm_simple_isos.has(iso) ? "gadm_adm" : "geoboundaries_adm1";
        if (iso === "MUS") {
          let mus_near = {};
          for (let [k, v] of Object.entries(adm1.MUS)) {
            if (k !== "St. Brandon") mus_near[k] = v;
          }
          await emit("MUS", mus_near, st_t, null, src_k);
          let stb_g = adm1.MUS["St. Brandon"];
          if (stb_g) {
            let sb_epochs = [
              [[1968, 3, 12], [1992, 3, 12], 7496],
              [[1992, 3, 12], null, 7678]
            ];
            for (let i = 0; i < sb_epochs.length; i++) {
              let ep = sb_epochs[i];
              nc.addInterval(store, "NI_MUS_A1_ST_BRANDON", {
                adm_level: 1,
                endonym: meta.modern_adm1_endonyms.MUS["St. Brandon"],
                geom: stb_g,
                name: "St. Brandon",
                source: src[src_k],
                state_id_override: ep[2],
                t_end: ep[1] ? nc.ts(ep[1][0], ep[1][1], ep[1][2]) : null,
                t_start: nc.ts(ep[0][0], ep[0][1], ep[0][2])
              }, { allow_remote_polity: true, is_island: true });
            }
          }
        } else {
          await emit(iso, adm1[iso], st_t, null, src_k);
        }
      }

      if (adm1.IOT && adm1.IOT["Chagos Archipelago"]) {
        await emit("IOT", { "Chagos Archipelago": adm1.IOT["Chagos Archipelago"] }, [1814, 5, 30], [1965, 11, 8], "gadm_adm");
      }
    },

    extractModernAdm2: modern_adm.extractModernAdm2,
    loadModernAdm1Polys: modern_adm.loadModernAdm1Polys
  };

  module.exports = modern_and_lineages;
}
