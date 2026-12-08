//Import modules
let path = require("node:path");
let lib = require(path.resolve(__dirname, "../region_extractor_lib.js"));
let pl = require(path.resolve(__dirname, "./loaders.js"));

//Initialise constants
let END_TS = pl.END_TS;
let GeosFramework = lib.GeosFramework;
let sc = lib.sc;

//Exported module
{
  let preta_andes_guianas = {
    /**
     * Extracts Section 8 (Amazonian Peru & pre-1942 Ecuador Oriente).
     * @alias preta_andes_guianas.extractEcuadorAndPeru
     *
     * @param {Object} arg0_ctx
     * @param {Object} arg1_data
     * @param {Object} arg2_meta
     * @returns {Promise<void>}
     */
    async extractEcuadorAndPeru (arg0_ctx, arg1_data, arg2_meta) {
      let ctx = arg0_ctx;
      let data = arg1_data;
      let meta = arg2_meta;
      let srcs = ctx.srcs;
      let hist_env = data.preta_hist_env;
      let mod_env = data.preta_modern_env;
      let pe_meta = meta.peru_ecuador_splits;
      let per_a1 = data.per_adm1;

      let g_6782_1900 = await ctx.defactoUnion(6782, 1900);
      let g_6180_1890 = await ctx.defactoUnion(6180, 1890);
      let g_6180_1930 = await ctx.defactoUnion(6180, 1930);
      let ecu_specs = [
        ["ecu_oriente", "Oriente", pl.ts(1861, 5, 29), pl.ts(1920, 12, 15), 1890, g_6180_1890],
        ["ecu_napo_pastaza", "Napo Pastaza", pl.ts(1920, 12, 15), pl.ts(1942, 1, 29), 1930, g_6180_1930],
        ["ecu_santiago_zamora", "Santiago Zamora", pl.ts(1920, 12, 15), pl.ts(1942, 1, 29), 1930, g_6180_1930]
      ];
      let ecu_geoms_by_epoch = [];
      for (let i = 0; i < ecu_specs.length; i++) {
        let spec = ecu_specs[i];
        let ek = spec[0];
        let ohm_nm = spec[1];
        let ohme = await ctx.getOhm(spec[4], new Set([ohm_nm]));
        if (!ohme[ohm_nm]) continue;
        let ge = await lib.clipGeom(ohme[ohm_nm], hist_env);
        if (spec[5]) ge = await lib.clipGeom(ge, await GeosFramework.buffer(spec[5], 0.02));
        if (g_6782_1900) ge = await lib.diffGeom(ge, g_6782_1900);
        ge = await pl.keepSignificantComponents(ge, 0.03);
        if (!ge) continue;
        ecu_geoms_by_epoch.push([spec[2], spec[3], ge]);
        let em = pe_meta[ek];
        await ctx.emit(`PRETA::${ek.toUpperCase()}`, 1, [{
          adm_level: 1,
          endonym: em.endonym,
          geom: ge,
          name: em.name,
          source: srcs.ohm_ecu,
          t_end: spec[3],
          t_start: spec[2]
        }], false, false, em.crk, [6476, 6543, 6626, 6627, 6747, 6123]);
      }

      let per_neighbor_excl = [6122, 6147, 6180, 6201, 6747, 6782, 7489];
      let ecu_union_1861 = await lib.uGeoms(ecu_geoms_by_epoch.map(function (x) { return x[2]; }));
      let per_amz = per_a1.Amazonas;
      let lor_full = await lib.uGeoms([per_a1.Loreto, per_a1["San Martín"], per_a1.Ucayali].filter(Boolean));
      if (per_amz) {
        let em = pe_meta.per_amazonas;
        let amz_full = await pl.keepSignificantComponents(await lib.uGeoms([per_amz, lor_full].filter(Boolean)), 0.03);
        let amz_ivs = [];
        if (amz_full) amz_ivs.push({ adm_level: 1, endonym: em.endonym, geom: amz_full, name: em.name, source: srcs.gb_per, t_end: pl.ts(1853, 3, 10), t_start: pl.ts(1832, 11, 21) });
        amz_ivs.push({ adm_level: 1, endonym: em.endonym, geom: per_amz, name: em.name, source: srcs.gb_per, t_end: END_TS, t_start: pl.ts(1853, 3, 10) });
        await ctx.emit("PRETA::PER_AMAZONAS", 1, amz_ivs, false, false, em.crk, per_neighbor_excl);
      }

      let lor_1906 = await lib.uGeoms([per_a1.Loreto, per_a1.Ucayali].filter(Boolean));
      let lor_1980 = per_a1.Loreto;
      let lor_specs = [
        [pl.ts(1853, 3, 10), pl.ts(1861, 5, 29), lor_full],
        [pl.ts(1861, 5, 29), pl.ts(1906, 9, 4), ecu_union_1861 ? (await lib.diffGeom(lor_full, ecu_union_1861)) : lor_full],
        [pl.ts(1906, 9, 4), pl.ts(1942, 1, 29), ecu_union_1861 ? (await lib.diffGeom(lor_1906, ecu_union_1861)) : lor_1906],
        [pl.ts(1942, 1, 29), pl.ts(1980, 6, 18), lor_1906],
        [pl.ts(1980, 6, 18), END_TS, lor_1980]
      ];
      let lor_ivs = [];
      for (let i = 0; i < lor_specs.length; i++) {
        let gc = await pl.keepSignificantComponents(lor_specs[i][2], 0.03);
        if (gc) lor_ivs.push({ adm_level: 1, endonym: pe_meta.per_loreto.endonym, geom: gc, name: pe_meta.per_loreto.name, source: srcs.gb_per, t_end: lor_specs[i][1], t_start: lor_specs[i][0] });
      }
      await ctx.emit("PRETA::PER_LORETO", 1, lor_ivs, false, false, pe_meta.per_loreto.crk, per_neighbor_excl);

      if (per_a1["San Martín"]) {
        let em = pe_meta.per_san_martin;
        await ctx.emit("PRETA::PER_SAN_MARTIN", 1, [{ adm_level: 1, endonym: em.endonym, geom: per_a1["San Martín"], name: em.name, source: srcs.gb_per, t_end: END_TS, t_start: pl.ts(1906, 9, 4) }], false, false, em.crk);
      }
      if (per_a1.Ucayali) {
        let em = pe_meta.per_ucayali;
        await ctx.emit("PRETA::PER_UCAYALI", 1, [{ adm_level: 1, endonym: em.endonym, geom: per_a1.Ucayali, name: em.name, source: srcs.gb_per, t_end: END_TS, t_start: pl.ts(1980, 6, 18) }], false, false, em.crk);
      }
      if (per_a1["Madre de Dios"]) {
        let em_cus = pe_meta.per_cusco;
        let cus_clip = per_a1.Cusco ? (await lib.clipGeom(per_a1.Cusco, mod_env)) : null;
        let cus_low = await pl.keepSignificantComponents(await lib.uGeoms([per_a1["Madre de Dios"], cus_clip].filter(Boolean)), 0.03);
        if (cus_low) {
          await ctx.emit("PRETA::PER_CUSCO_PRE1912", 1, [{ adm_level: 1, endonym: em_cus.endonym, geom: cus_low, name: em_cus.name, source: srcs.gb_per, t_end: pl.ts(1912, 12, 26), t_start: pl.ts(1825, 1, 1) }], false, false, em_cus.crk, [6147]);
        }
        let em_md = pe_meta.per_madre_de_dios;
        await ctx.emit("PRETA::PER_MADRE_DE_DIOS", 1, [{ adm_level: 1, endonym: em_md.endonym, geom: per_a1["Madre de Dios"], name: em_md.name, source: srcs.gb_per, t_end: END_TS, t_start: pl.ts(1912, 12, 26) }], false, false, em_md.crk);
      }

      let per_amz_u = await lib.uGeoms(["Amazonas", "Loreto", "San Martín", "Madre de Dios", "Ucayali"].map(function (k) { return per_a1[k]; }).filter(Boolean));
      if (per_amz_u) {
        let ucayali_split_provs = new Set(["atalaya", "padre abad", "purus"]);
        let ucayali_pre82_geoms = [];
        let per_adm2_clean = [];
        for (let i = 0; i < data.per_adm2.length; i++) {
          let ft = data.per_adm2[i];
          let pt_p = await GeosFramework.representativePoint(ft.geom);
          if (!pt_p || !(await GeosFramework.contains(per_amz_u, { coordinates: pt_p, type: "Point" }))) continue;
          let raw_p2 = ft.name;
          let lat_dec = Buffer.from(raw_p2, "latin1").toString("utf8");
          if (!lat_dec.includes("\uFFFD")) raw_p2 = lat_dec;
          raw_p2 = raw_p2.replace(/\s+/g, " ").trim();
          if (raw_p2 === "Datem del Marañon") raw_p2 = "Datem del Marañón";
          else if (raw_p2 === "Mariscal Ramon Castilla") raw_p2 = "Mariscal Ramón Castilla";
          else if (raw_p2 === "Bongara") raw_p2 = "Bongará";
          let gp2 = await pl.keepSignificantComponents(await lib.clipGeom(ft.geom, per_amz_u), 0.001);
          if (!gp2) continue;
          per_adm2_clean.push([ft.idx, raw_p2, gp2]);
          let nkp2 = pl.normKey(raw_p2);
          if (ucayali_split_provs.has(nkp2) || nkp2 === "coronel portillo") ucayali_pre82_geoms.push(gp2);
        }
        let cp_pre82 = ucayali_pre82_geoms.length > 0 ? (await lib.uGeoms(ucayali_pre82_geoms)) : null;
        let t_ucayali_80 = pl.ts(1980, 6, 18);
        let t_ucayali_82 = pl.ts(1982, 6, 1);
        for (let i = 0; i < per_adm2_clean.length; i++) {
          let idx_p2 = per_adm2_clean[i][0];
          let raw_p2 = per_adm2_clean[i][1];
          let gp2 = per_adm2_clean[i][2];
          let nkp2 = pl.normKey(raw_p2);
          let ivs_p2 = (nkp2 === "coronel portillo" && cp_pre82)
            ? [
                { adm_level: 2, endonym: `Provincia de ${raw_p2}`, geom: cp_pre82, name: `${raw_p2} Province`, source: srcs.gb_per, state_id_override: 6123, t_end: t_ucayali_82, t_start: t_ucayali_80 },
                { adm_level: 2, endonym: `Provincia de ${raw_p2}`, geom: gp2, name: `${raw_p2} Province`, source: srcs.gb_per, state_id_override: 6123, t_end: END_TS, t_start: t_ucayali_82 }
              ]
            : [{ adm_level: 2, endonym: `Provincia de ${raw_p2}`, geom: gp2, name: `${raw_p2} Province`, source: srcs.gb_per, state_id_override: 6123, t_end: END_TS, t_start: ucayali_split_provs.has(nkp2) ? t_ucayali_82 : t_ucayali_80 }];
          await ctx.emit(`PRETA::PER_ADM2_${String(idx_p2).padStart(3, "0")}`, 2, ivs_p2);
        }

        for (let i = 0; i < data.per_adm3.length; i++) {
          let ft = data.per_adm3[i];
          let raw_p3 = ft.name.replace(/([a-zñáéíóúü])([A-ZÁÉÍÓÚÑ])/g, "$1 $2").replace(/\s+/g, " ").trim();
          let gp3 = await pl.keepSignificantComponents(await lib.clipGeom(ft.geom, per_amz_u), 0.0005);
          if (!gp3) continue;
          gp3 = await sc.repairAndNormaliseGeom(gp3, 0.0006);
          if (!gp3) continue;
          await ctx.emit(`PRETA::PER_ADM3_${String(ft.idx).padStart(4, "0")}`, 3, [{
            adm_level: 3,
            endonym: `Distrito de ${raw_p3}`,
            geom: gp3,
            name: raw_p3,
            source: srcs.gadm_per3,
            state_id_override: 6123,
            t_end: END_TS,
            t_start: pl.ts(1993, 7, 11)
          }]);
        }
      }
    },

    /**
     * Extracts Section 7 (Guyana, Suriname, French Guiana 1700-2026).
     * @alias preta_andes_guianas.extractGuianas
     *
     * @param {Object} arg0_ctx
     * @param {Object} arg1_data
     * @param {Object} arg2_meta
     * @returns {Promise<void>}
     */
    async extractGuianas (arg0_ctx, arg1_data, arg2_meta) {
      let ctx = arg0_ctx;
      let data = arg1_data;
      let meta = arg2_meta;
      let srcs = ctx.srcs;

      // 7A. Guyana
      let guy_a1 = Object.assign({}, data.guy_adm1);
      if (guy_a1["Barina-Waini"]) {
        guy_a1["Barima-Waini"] = guy_a1["Barina-Waini"];
        delete guy_a1["Barina-Waini"];
      }
      let ess_regs = ["Barima-Waini", "Pomeroon-Supenaam", "Essequibo Islands-West Demerara", "Cuyuni-Mazaruni", "Potaro-Siparuni", "Upper Takutu-Upper Essequibo"];
      let dem_regs = ["Demerara-Mahaica", "Mahaica-Berbice"];
      let ber_regs = ["East Berbice-Corentyne", "Upper Demerara-Berbice"];
      let ess_g = await lib.uGeoms(ess_regs.map(function (k) { return guy_a1[k]; }).filter(Boolean));
      let dem_g = await lib.uGeoms(dem_regs.map(function (k) { return guy_a1[k]; }).filter(Boolean));
      let ber_g = await lib.uGeoms(ber_regs.map(function (k) { return guy_a1[k]; }).filter(Boolean));
      let guy_excl = [4191, 4983, 6046, 6089, 6202];
      let guy_col_specs = [
        ["dutch_ess", pl.ts(1700, 1, 1), pl.ts(1745, 1, 1), await lib.uGeoms([ess_g, dem_g].filter(Boolean)), "Colony of Essequibo", "Kolonie Essequebo"],
        ["col_ess", pl.ts(1745, 1, 1), pl.ts(1814, 8, 13), ess_g, "Colony of Essequibo", "Kolonie Essequebo"],
        ["col_dem", pl.ts(1745, 1, 1), pl.ts(1814, 8, 13), dem_g, "Colony of Demerara", "Kolonie Demerary"],
        ["col_dem_ess", pl.ts(1814, 8, 13), pl.ts(1831, 7, 21), await lib.uGeoms([ess_g, dem_g].filter(Boolean)), "Colony of Demerara-Essequibo", "Colony of Demerara-Essequibo"],
        ["col_ber", pl.ts(1700, 1, 1), pl.ts(1831, 7, 21), ber_g, "Colony of Berbice", "Kolonie Berbice"]
      ];
      for (let i = 0; i < guy_col_specs.length; i++) {
        let sp = guy_col_specs[i];
        if (!sp[3]) continue;
        await ctx.emit(`PRETA::GUY_COL_${sp[0]}`, 1, [{
          adm_level: 1,
          endonym: sp[5],
          geom: sp[3],
          name: sp[4],
          source: `${srcs.ohm_guy}; ${srcs.gb_guy}`,
          t_end: sp[2],
          t_start: sp[1]
        }], false, false, null, guy_excl);
      }

      let ohm_guy = await ctx.getOhm(1890, new Set(["Essequibo", "Demerara", "Berbice"]));
      for (let pair of [["Essequibo", ess_g], ["Demerara", dem_g], ["Berbice", ber_g]]) {
        let cnm = pair[0];
        let cg = ohm_guy[cnm] || pair[1];
        if (!cg) continue;
        await ctx.emit(`PRETA::GUY_CNTY_${pl.normKey(cnm)}`, 1, [{
          adm_level: 1,
          endonym: `County of ${cnm}`,
          geom: cg,
          name: `${cnm} County`,
          source: srcs.ohm_guy,
          t_end: pl.ts(1958, 1, 1),
          t_start: pl.ts(1831, 7, 21)
        }], false, false, null, guy_excl);
      }

      let guy_a2 = data.guy_adm2;
      let reg3 = guy_a1["Essequibo Islands-West Demerara"];
      let ei_parts = guy_a2.filter(function (r) {
        return r.name === "III-1 Essequibo Islands" || r.name === "Essequibo I./L.B.E.River";
      }).map(function (r) { return r.geom; });
      let ei_g = await lib.clipGeom(await lib.uGeoms(ei_parts), reg3);
      let wd_g = ei_g ? (await lib.clipGeom(await lib.diffGeom(reg3, ei_g), reg3)) : reg3;
      let guy_9dist = {
        "East Berbice": guy_a1["East Berbice-Corentyne"],
        "East Demerara": await lib.uGeoms([guy_a1["Demerara-Mahaica"], guy_a1["Upper Demerara-Berbice"]].filter(Boolean)),
        Essequibo: guy_a1["Pomeroon-Supenaam"],
        "Essequibo Islands": ei_g,
        "Mazaruni-Potaro": await lib.uGeoms([guy_a1["Cuyuni-Mazaruni"], guy_a1["Potaro-Siparuni"]].filter(Boolean)),
        "North West": guy_a1["Barima-Waini"],
        Rupununi: guy_a1["Upper Takutu-Upper Essequibo"],
        "West Berbice": guy_a1["Mahaica-Berbice"],
        "West Demerara": wd_g
      };
      for (let [dnm, dg] of Object.entries(guy_9dist).sort(function (a, b) { return a[0].localeCompare(b[0]); })) {
        if (!dg) continue;
        let slug = pl.normKey(dnm).replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "");
        await ctx.emit(`PRETA::GUY_DIST_${slug}`, 1, [{
          adm_level: 1,
          endonym: `${dnm} District`,
          geom: dg,
          name: `${dnm} District`,
          source: srcs.gb_guy,
          t_end: pl.ts(1980, 1, 1),
          t_start: pl.ts(1958, 1, 1)
        }]);
      }

      for (let [rnm, rg] of Object.entries(guy_a1).sort(function (a, b) { return a[0].localeCompare(b[0]); })) {
        let slug = pl.normKey(rnm).replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "");
        await ctx.emit(`PRETA::GUY_ADM1_${slug}`, 1, [{
          adm_level: 1,
          endonym: `${rnm} Region`,
          geom: rg,
          name: rnm,
          source: srcs.gb_guy,
          t_end: END_TS,
          t_start: pl.ts(1980, 1, 1)
        }]);
      }

      let guy_adm2_map = meta.guy_adm2_names;
      for (let i = 0; i < guy_a2.length; i++) {
        let ft = guy_a2[i];
        let clean_nm = guy_adm2_map[ft.name] || ft.name;
        await ctx.emit(`PRETA::GUY_ADM2_${String(ft.idx).padStart(2, "0")}`, 2, [{
          adm_level: 2,
          endonym: clean_nm,
          geom: ft.geom,
          name: clean_nm,
          source: srcs.gb_guy,
          state_id_override: 7508,
          t_end: END_TS,
          t_start: pl.ts(1980, 1, 1)
        }]);
      }

      let guy_u_clip = await lib.uGeoms(Object.values(guy_a1));
      for (let i = 0; i < data.guy_adm3.length; i++) {
        let ft = data.guy_adm3[i];
        let raw_g3 = ft.name.replace(/([a-z\)])([A-Z])/g, "$1 $2").replace(/([A-Za-z])(\d)/g, "$1 $2");
        raw_g3 = raw_g3.replace(/Restof/g, "Rest of").replace(/Cityof/g, "City of").replace(/\(Mataka(?!i)/g, "(Matakai)");
        raw_g3 = raw_g3.replace(/\s+/g, " ").replace(/^[ /]+|[ /]+$/g, "");
        if (!raw_g3) continue;
        let g3_clip = await pl.keepSignificantComponents(await lib.clipGeom(ft.geom, guy_u_clip), 0.0005);
        if (!g3_clip) continue;
        await ctx.emit(`PRETA::GUY_ADM3_${String(ft.idx).padStart(3, "0")}`, 3, [{
          adm_level: 3,
          endonym: raw_g3,
          geom: g3_clip,
          name: raw_g3,
          source: srcs.gadm_guy2,
          state_id_override: 7508,
          t_end: END_TS,
          t_start: pl.ts(1992, 1, 1)
        }]);
      }

      // 7B. Suriname
      let sur1 = data.sur_adm1;
      let sur2 = data.sur_adm2;
      let sur_adm1_meta = meta.sur_adm1_names;
      let sur2_by_nm = {};
      for (let i = 0; i < sur2.length; i++) sur2_by_nm[sur2[i].name] = sur2[i].geom;
      let sur_u_all = await lib.uGeoms(Object.values(sur1));
      let sip_g = sur1.Sipaliwini;
      let kab_coe = await lib.clipGeom(await lib.uGeoms([sur2_by_nm.Kabalebo, sur2_by_nm.Coeroeni].filter(Boolean)), sip_g);
      let bov_cop_sar = await lib.clipGeom(await lib.uGeoms([sur2_by_nm["Boven Coppename"], sur2_by_nm["Boven Saramacca"]].filter(Boolean)), sip_g);
      let bov_sur = await lib.clipGeom(sur2_by_nm["Boven Suriname"], sip_g);
      let tap_g = await lib.clipGeom(sur2_by_nm.Tapanahony, sip_g);
      let sur_excl = [4191, 4196, 4860, 5609, 5795, 5799, 5801, 5991, 6199, 7508];

      if (sur_u_all) {
        await ctx.emit("PRETA::SUR_COLONY_suriname", 1, [{
          adm_level: 1,
          allow_large_constituent: true,
          endonym: "Kolonie Suriname",
          geom: sur_u_all,
          name: "Colony of Suriname",
          source: srcs.ohm_sur_col,
          t_end: pl.ts(1851, 8, 1),
          t_start: pl.ts(1668, 1, 1)
        }], false, false, null, sur_excl);
      }

      let sur_hist_epochs = [
        [pl.ts(1851, 8, 1), pl.ts(1894, 1, 1), {
          Commewijne: await lib.uGeoms([sur1.Commewijne, sur1.Marowijne, tap_g].filter(Boolean)),
          Coronie: sur1.Coronie,
          Nickerie: await lib.uGeoms([sur1.Nickerie, kab_coe].filter(Boolean)),
          Paramaribo: sur1.Paramaribo,
          Saramacca: await lib.uGeoms([sur1.Saramacca, bov_cop_sar].filter(Boolean)),
          "Suriname District": await lib.uGeoms([sur1.Wanica, sur1.Para, sur1.Brokopondo, bov_sur].filter(Boolean))
        }],
        [pl.ts(1894, 1, 1), pl.ts(1959, 1, 1), {
          Commewijne: sur1.Commewijne,
          Coronie: sur1.Coronie,
          Marowijne: await lib.uGeoms([sur1.Marowijne, tap_g].filter(Boolean)),
          Nickerie: await lib.uGeoms([sur1.Nickerie, kab_coe].filter(Boolean)),
          Paramaribo: sur1.Paramaribo,
          Saramacca: await lib.uGeoms([sur1.Saramacca, bov_cop_sar].filter(Boolean)),
          "Suriname District": await lib.uGeoms([sur1.Wanica, sur1.Para, sur1.Brokopondo, bov_sur].filter(Boolean))
        }],
        [pl.ts(1959, 1, 1), pl.ts(1966, 1, 1), {
          Brokopondo: await lib.uGeoms([sur1.Brokopondo, bov_sur].filter(Boolean)),
          Commewijne: sur1.Commewijne,
          Coronie: sur1.Coronie,
          Marowijne: await lib.uGeoms([sur1.Marowijne, tap_g].filter(Boolean)),
          Nickerie: await lib.uGeoms([sur1.Nickerie, kab_coe].filter(Boolean)),
          Paramaribo: sur1.Paramaribo,
          Saramacca: await lib.uGeoms([sur1.Saramacca, bov_cop_sar].filter(Boolean)),
          "Suriname District": await lib.uGeoms([sur1.Wanica, sur1.Para].filter(Boolean))
        }],
        [pl.ts(1966, 1, 1), pl.ts(1985, 1, 1), {
          Brokopondo: await lib.uGeoms([sur1.Brokopondo, bov_sur].filter(Boolean)),
          Commewijne: sur1.Commewijne,
          Coronie: sur1.Coronie,
          Marowijne: await lib.uGeoms([sur1.Marowijne, tap_g].filter(Boolean)),
          Nickerie: await lib.uGeoms([sur1.Nickerie, kab_coe].filter(Boolean)),
          Para: sur1.Para,
          Paramaribo: sur1.Paramaribo,
          Saramacca: await lib.uGeoms([sur1.Saramacca, bov_cop_sar].filter(Boolean)),
          "Suriname District": sur1.Wanica
        }]
      ];
      let sur_hist_timelines = {};
      for (let i = 0; i < sur_hist_epochs.length; i++) {
        let ep = sur_hist_epochs[i];
        for (let [snm, sg] of Object.entries(ep[2]).sort(function (a, b) { return a[0].localeCompare(b[0]); })) {
          if (!sg) continue;
          let sm = sur_adm1_meta[snm] || { endonym: `District ${snm}`, name: `${snm} District` };
          if (!sur_hist_timelines[snm]) sur_hist_timelines[snm] = [];
          sur_hist_timelines[snm].push({
            adm_level: 1,
            endonym: sm.endonym,
            geom: sg,
            name: sm.name,
            source: srcs.sur_hist,
            t_end: ep[1],
            t_start: ep[0]
          });
        }
      }
      for (let [snm, ivs] of Object.entries(sur_hist_timelines).sort(function (a, b) { return a[0].localeCompare(b[0]); })) {
        let slug = pl.normKey(snm).replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "");
        await ctx.emit(`PRETA::SUR_HIST_${slug}`, 1, ivs, false, false, null, sur_excl);
      }
      for (let [snm, sg] of Object.entries(sur1).sort(function (a, b) { return a[0].localeCompare(b[0]); })) {
        if (!sg) continue;
        let sm = sur_adm1_meta[snm] || { endonym: `District ${snm}`, name: `${snm} District` };
        let slug = pl.normKey(snm).replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "");
        await ctx.emit(`PRETA::SUR_ADM1_${slug}`, 1, [{
          adm_level: 1,
          endonym: sm.endonym,
          geom: sg,
          name: sm.name,
          source: srcs.gb_sur,
          t_end: END_TS,
          t_start: pl.ts(1985, 1, 1)
        }], false, false, null, sur_excl);
      }

      let sur_fixes = meta.sur_adm2_fixes;
      let hdx_sur = data.hdx_sur_adm2;
      let sur_parent_list = Object.entries(sur1);
      for (let i = 0; i < sur2.length; i++) {
        let ft = sur2[i];
        let raw_nm = ft.name;
        let par_dist = sur_parent_list[0][0];
        let best_a = -1.0;
        for (let x = 0; x < sur_parent_list.length; x++) {
          let inter = await lib.clipGeom(ft.geom, sur_parent_list[x][1]);
          let a = inter ? pl.geomAreaSync(inter) : 0.0;
          if (a > best_a) {
            best_a = a;
            par_dist = sur_parent_list[x][0];
          }
        }
        let fixed_nm = sur_fixes[raw_nm] || hdx_sur[`${pl.normKey(par_dist)}|${pl.normKey(raw_nm)}`] || raw_nm;
        let disp_nm = fixed_nm;
        let endo_nm = `Ressort ${fixed_nm}`;
        if ((fixed_nm === "Noord" || fixed_nm === "Oost" || fixed_nm === "Zuid") && par_dist === "Para") {
          disp_nm = `Para ${fixed_nm}`;
          endo_nm = `Ressort Para-${fixed_nm}`;
        } else if (fixed_nm === "Centrum" || fixed_nm === "Welgelegen") {
          disp_nm = `${par_dist} ${fixed_nm}`;
          endo_nm = `Ressort ${par_dist}-${fixed_nm}`;
        }
        await ctx.emit(`PRETA::SUR_ADM2_${String(ft.idx).padStart(2, "0")}`, 2, [{
          adm_level: 2,
          endonym: endo_nm,
          geom: ft.geom,
          name: disp_nm,
          source: srcs.gb_sur,
          state_id_override: 7554,
          t_end: END_TS,
          t_start: pl.ts(1985, 1, 1)
        }]);
      }

      // 7C. French Guiana
      let guf_c = data.guf_communes;
      let inini_codes = new Set(["97352", "97353", "97356", "97357", "97358", "97360", "97362"]);
      let slm_codes = new Set(["97306", "97311", "97352", "97353", "97357", "97360", "97361", "97362"]);
      let sg_codes = new Set(["97301", "97308", "97314", "97356"]);
      let g_inini = await lib.uGeoms(Object.entries(guf_c).filter(function (e) { return inini_codes.has(e[0]); }).map(function (e) { return e[1].geom; }));
      let g_cay_coast = await lib.uGeoms(Object.entries(guf_c).filter(function (e) { return !inini_codes.has(e[0]); }).map(function (e) { return e[1].geom; }));
      let g_4860_1700 = await ctx.defactoUnion(4860, 1700);
      let g_4860_1900 = await ctx.defactoUnion(4860, 1900);
      let ks_codes = new Set(["97303", "97304", "97306", "97311", "97312", "97361"]);
      let g_ks_mask = await lib.uGeoms(Object.entries(guf_c).filter(function (e) { return ks_codes.has(e[0]); }).map(function (e) { return e[1].geom; }));
      let g_ks_col = null;
      let g_cay_col = g_cay_coast;
      if (g_4860_1700 && g_ks_mask) {
        g_ks_col = await pl.keepSignificantComponents(await lib.clipGeom(g_4860_1700, await GeosFramework.buffer(g_ks_mask, 0.05)), 0.01);
        g_cay_col = g_ks_col ? (await pl.keepSignificantComponents(await lib.diffGeom(g_4860_1700, g_ks_col), 0.01)) : g_4860_1700;
      }
      let g_cay_1900 = g_4860_1900 ? (await lib.clipGeom(g_cay_coast, g_4860_1900)) : g_cay_coast;
      let g_inini_1900 = (g_4860_1900 && g_cay_1900) ? (await lib.diffGeom(g_4860_1900, g_cay_1900)) : g_inini;
      let g_slm = await lib.uGeoms(Object.entries(guf_c).filter(function (e) { return slm_codes.has(e[0]); }).map(function (e) { return e[1].geom; }));
      let g_sg = await lib.uGeoms(Object.entries(guf_c).filter(function (e) { return sg_codes.has(e[0]); }).map(function (e) { return e[1].geom; }));
      let g_cay_arr_pre22 = await lib.uGeoms(Object.entries(guf_c).filter(function (e) { return !slm_codes.has(e[0]); }).map(function (e) { return e[1].geom; }));
      let g_cay_arr_post22 = await lib.uGeoms(Object.entries(guf_c).filter(function (e) { return !slm_codes.has(e[0]) && !sg_codes.has(e[0]); }).map(function (e) { return e[1].geom; }));
      let guf_excl = [4191, 4196, 4983, 6020, 6122, 6782, 7391, 7489, 7554];

      if (g_ks_col) {
        await ctx.emit("PRETA::GUF_KOUROU_SINNAMARY", 1, [{
          adm_level: 1,
          endonym: "Quartiers de Kourou et Sinnamary",
          geom: g_ks_col,
          name: "Kourou and Sinnamary Quarters",
          source: srcs.insee_guf,
          t_end: pl.ts(1801, 6, 6),
          t_start: pl.ts(1676, 12, 20)
        }], false, false, null, guf_excl);
      }
      await ctx.emit("PRETA::GUF_ININI", 1, [
        { adm_level: 1, endonym: "Haute-Guyane (Maroni et Oyapock)", geom: g_inini_1900, name: "Upper French Guiana (Interior)", source: srcs.insee_guf, t_end: pl.ts(1930, 6, 6), t_start: pl.ts(1801, 6, 6) },
        { adm_level: 1, endonym: "Territoire de l'Inini", geom: g_inini, name: "Territory of Inini", source: srcs.insee_guf, t_end: pl.ts(1969, 3, 17), t_start: pl.ts(1930, 6, 6) }
      ], false, false, null, guf_excl);
      await ctx.emit("PRETA::GUF_CAYENNE_COAST", 1, [
        { adm_level: 1, endonym: "Quartiers de Cayenne et d'Oyapock", geom: g_cay_col, name: "Cayenne (East Coastal Guyane)", source: srcs.insee_guf, t_end: pl.ts(1801, 6, 6), t_start: pl.ts(1676, 12, 20) },
        { adm_level: 1, endonym: "Guyane (Arrondissement de Cayenne)", geom: g_cay_1900, name: "Cayenne (Coastal Guyane)", source: srcs.insee_guf, t_end: pl.ts(1930, 6, 6), t_start: pl.ts(1801, 6, 6) },
        { adm_level: 1, endonym: "Guyane (Arrondissement de Cayenne)", geom: g_cay_coast, name: "Cayenne (Coastal Guyane)", source: srcs.insee_guf, t_end: pl.ts(1969, 3, 17), t_start: pl.ts(1930, 6, 6) }
      ], false, false, null, guf_excl);
      await ctx.emit("PRETA::GUF_ARR_CAYENNE", 1, [
        { adm_level: 1, endonym: "Arrondissement de Cayenne", geom: g_cay_arr_pre22, name: "Arrondissement of Cayenne", source: srcs.insee_guf, t_end: pl.ts(2022, 10, 26), t_start: pl.ts(1969, 3, 17) },
        { adm_level: 1, endonym: "Arrondissement de Cayenne", geom: g_cay_arr_post22, name: "Arrondissement of Cayenne", source: srcs.insee_guf, t_end: END_TS, t_start: pl.ts(2022, 10, 26) }
      ]);
      await ctx.emit("PRETA::GUF_ARR_SLM", 1, [{ adm_level: 1, endonym: "Arrondissement de Saint-Laurent-du-Maroni", geom: g_slm, name: "Arrondissement of Saint-Laurent-du-Maroni", source: srcs.insee_guf, t_end: END_TS, t_start: pl.ts(1969, 3, 17) }]);
      await ctx.emit("PRETA::GUF_ARR_SAINT_GEORGES", 1, [{ adm_level: 1, endonym: "Arrondissement de Saint-Georges", geom: g_sg, name: "Arrondissement of Saint-Georges", source: srcs.insee_guf, t_end: END_TS, t_start: pl.ts(2022, 10, 26) }]);

      let vowel_init = new Set(["a", "e", "i", "o", "u", "y", "h"]);
      for (let [code, cobj] of Object.entries(guf_c).sort(function (a, b) { return a[0].localeCompare(b[0]); })) {
        let cnm = cobj.name;
        let prep_s = vowel_init.has(pl.normKey(cnm.slice(0, 1))) ? "d'" : "de ";
        await ctx.emit(`PRETA::GUF_ADM2_${code}`, 2, [{
          adm_level: 2,
          endonym: `Commune ${prep_s}${cnm}`,
          geom: cobj.geom,
          name: cnm,
          source: srcs.insee_guf,
          state_id_override: 5609,
          t_end: END_TS,
          t_start: pl.ts(1969, 3, 17)
        }]);
      }
    },

    /**
     * Extracts Section 5 (Lowland Bolivia 1826-2026: ADM1 + ADM2 Provincias + ADM3 Municipios).
     * @alias preta_andes_guianas.extractLowlandBolivia
     *
     * @param {Object} arg0_ctx
     * @param {Object} arg1_data
     * @param {Object} arg2_meta
     * @returns {Promise<void>}
     */
    async extractLowlandBolivia (arg0_ctx, arg1_data, arg2_meta) {
      let ctx = arg0_ctx;
      let data = arg1_data;
      let meta = arg2_meta;
      let srcs = ctx.srcs;
      let hist_env = data.preta_hist_env;
      let bol_meta = meta.bol_departments;
      let bol24_depts = data.bol24_depts;

      let g_6147_1850 = await ctx.defactoUnion(6147, 1850);
      let g_6147_1880 = await ctx.defactoUnion(6147, 1880);
      let g_6147_1900 = await ctx.defactoUnion(6147, 1900);
      let g_6147_1920 = await ctx.defactoUnion(6147, 1920);
      let g_6122_1850 = await ctx.defactoUnion(6122, 1850);
      let g_6782_1900 = await ctx.defactoUnion(6782, 1900);
      let g_6782_1920 = await ctx.defactoUnion(6782, 1920);
      let g_5944_1850 = await ctx.defactoUnion(5944, 1850);
      let g_5944_1920 = await ctx.defactoUnion(5944, 1920);
      let pry_u_bol = await lib.uGeoms(Object.values(data.pry_adm1));
      let bol_preta_env = await lib.uGeoms([bol24_depts.Beni, bol24_depts.Pando, bol24_depts["Santa Cruz"], pry_u_bol].filter(Boolean));
      let scz_24_south = bol24_depts["Santa Cruz"] ? (await lib.clipGeom(bol24_depts["Santa Cruz"], GeosFramework.makeBox(-64.9, -20.6, -61.8, -19.8))) : null;

      let bol_hist_specs = [
        ["Santa Cruz", pl.ts(1826, 1, 23), pl.ts(1842, 11, 18), 1835, g_6147_1850, g_6122_1850, g_5944_1850, true],
        ["Santa Cruz", pl.ts(1842, 11, 18), pl.ts(1867, 3, 27), 1850, g_6147_1850, g_6122_1850, g_5944_1850, true],
        ["Santa Cruz", pl.ts(1867, 3, 27), pl.ts(1938, 7, 21), 1920, g_6147_1920, g_6782_1920, g_5944_1920, true],
        ["Santa Cruz", pl.ts(1938, 7, 21), pl.ts(1941, 1, 1), 1920, g_6147_1920, g_6782_1920, g_5944_1920, false],
        ["Beni", pl.ts(1842, 11, 18), pl.ts(1867, 3, 27), 1855, g_6147_1850, g_6122_1850, null, false],
        ["Beni", pl.ts(1867, 3, 27), pl.ts(1900, 3, 8), 1880, g_6147_1880, g_6782_1900, null, false],
        ["Beni", pl.ts(1900, 3, 8), pl.ts(1941, 1, 1), 1920, g_6147_1920, g_6782_1920, null, false],
        ["National Territory of the Colonies", pl.ts(1900, 3, 8), pl.ts(1904, 4, 7), 1902, g_6147_1900, g_6782_1900, null, false],
        ["National Territory of the Colonies", pl.ts(1904, 4, 7), pl.ts(1938, 9, 24), 1920, g_6147_1920, g_6782_1920, null, false]
      ];
      let bol_adm1_ivs = {};
      for (let i = 0; i < bol_hist_specs.length; i++) {
        let sp = bol_hist_specs[i];
        let bnm = sp[0];
        let ohm_b = await ctx.getOhm(sp[3], new Set([bnm]), null, ["4"]);
        if (!ohm_b[bnm]) continue;
        let g_b = await lib.clipGeom(ohm_b[bnm], sp[7] ? bol_preta_env : hist_env);
        if (bnm === "Santa Cruz" && scz_24_south && g_b) {
          g_b = await lib.uGeoms([await lib.diffGeom(g_b, GeosFramework.makeBox(-64.9, -20.6, -61.8, -19.8)), scz_24_south].filter(Boolean));
        }
        if (sp[7] && sp[4] && g_b) {
          let chaco_fill = await lib.clipGeom(sp[4], await lib.clipGeom(bol_preta_env, GeosFramework.makeBox(-63.5, -23.0, -57.4, -19.2)));
          if (chaco_fill) {
            if (sp[6]) chaco_fill = await lib.diffGeom(chaco_fill, sp[6]);
            g_b = await lib.uGeoms([g_b, chaco_fill].filter(Boolean));
          }
        }
        if (sp[4] && g_b) g_b = await lib.clipGeom(g_b, await GeosFramework.buffer(sp[4], 0.02));
        if (sp[5] && g_b) g_b = await lib.diffGeom(g_b, sp[5]);
        g_b = await pl.keepSignificantComponents(g_b, 0.03);
        if (g_b) {
          let bm = bol_meta[bnm];
          if (!bol_adm1_ivs[bnm]) bol_adm1_ivs[bnm] = [];
          bol_adm1_ivs[bnm].push({
            adm_level: 1,
            endonym: bm.endonym,
            geom: g_b,
            name: bm.name,
            source: srcs.ohm_bol,
            t_end: sp[2],
            t_start: sp[1]
          });
        }
      }

      for (let pair of [["Beni", pl.ts(1941, 1, 1)], ["Santa Cruz", pl.ts(1941, 1, 1)], ["Pando", pl.ts(1938, 9, 24)]]) {
        let bnm = pair[0];
        let g_b = bol24_depts[bnm];
        if (g_b) {
          let bm = bol_meta[bnm];
          if (!bol_adm1_ivs[bnm]) bol_adm1_ivs[bnm] = [];
          bol_adm1_ivs[bnm].push({
            adm_level: 1,
            endonym: bm.endonym,
            geom: g_b,
            name: bm.name,
            source: srcs.bol_2024,
            t_end: END_TS,
            t_start: pair[1]
          });
        }
      }
      for (let [bnm, ivs] of Object.entries(bol_adm1_ivs).sort(function (a, b) { return a[0].localeCompare(b[0]); })) {
        let slug = pl.normKey(bnm).replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "");
        await ctx.emit(`PRETA::BOL_ADM1_${slug}`, 1, ivs, false, false, bol_meta[bnm].crk, (bnm === "Beni") ? [6782] : null);
      }

      let bol_prov_fixes = { "Vaca Diez": "Vaca Díez" };
      let bol_mun_fixes = { "San Antonio de Lomerio": "San Antonio de Lomerío" };
      let bol_provs = {};
      for (let i = 0; i < data.bol24_muns.length; i++) {
        let m = data.bol24_muns[i];
        if (!m.prov) continue;
        let pnm = bol_prov_fixes[m.prov] || m.prov;
        let k = `${m.dep}|${m.iprov}|${pnm}`;
        if (!bol_provs[k]) bol_provs[k] = [];
        bol_provs[k].push(m.geom);
      }
      for (let [k, glist] of Object.entries(bol_provs).sort(function (a, b) { return a[0].localeCompare(b[0]); })) {
        let pg = await lib.uGeoms(glist);
        if (!pg) continue;
        let pts = k.split("|");
        let dep = pts[0];
        let prov = pts[2];
        let p_en = (prov === "Territorio Indígena Multiétnico") ? "Multiethnic Indigenous Territory" : `${prov} Province`;
        let p_endo = (prov === "Territorio Indígena Multiétnico") ? "Territorio Indígena Multiétnico" : `Provincia de ${prov}`;
        let slug = pl.normKey(`${dep}_${prov}`).replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "");
        await ctx.emit(`PRETA::BOL_ADM2_${slug}`, 2, [{
          adm_level: 2,
          endonym: p_endo,
          geom: pg,
          name: p_en,
          source: srcs.bol_2024,
          t_end: END_TS,
          t_start: dep === "Pando" ? pl.ts(1938, 9, 24) : pl.ts(1941, 1, 1)
        }]);
      }

      for (let i = 0; i < data.bol24_muns.length; i++) {
        let m = data.bol24_muns[i];
        let mun_raw = m.mun.replace(/^TIOC[- ]+/g, "").trim();
        let mun_nm = bol_mun_fixes[mun_raw] || mun_raw;
        let m_en = (mun_nm === "Territorio Indígena Multiétnico") ? "Multiethnic Indigenous Territory" : mun_nm;
        let m_endo = (mun_nm === "Territorio Indígena Multiétnico") ? "Territorio Indígena Multiétnico" : `Municipio de ${mun_nm}`;
        await ctx.emit(`PRETA::BOL_ADM3_${m.idep}_${m.iprov}_${m.imun}`, 3, [{
          adm_level: 3,
          endonym: m_endo,
          geom: m.geom,
          name: m_en,
          source: srcs.bol_2024,
          t_end: END_TS,
          t_start: pl.ts(1994, 4, 20)
        }]);
      }
    },

    /**
     * Extracts Section 6 (Paraguay 1811-2026: historical + modern ADM1 & 247 ADM2 Distritos).
     * @alias preta_andes_guianas.extractParaguay
     *
     * @param {Object} arg0_ctx
     * @param {Object} arg1_data
     * @param {Object} arg2_meta
     * @returns {Promise<void>}
     */
    async extractParaguay (arg0_ctx, arg1_data, arg2_meta) {
      let ctx = arg0_ctx;
      let data = arg1_data;
      let meta = arg2_meta;
      let srcs = ctx.srcs;
      let pry_a1 = data.pry_adm1;
      let pry_u = await lib.uGeoms(Object.values(pry_a1));
      let pry_hist_meta = meta.pry_historical;
      let pry_adm1_meta = meta.pry_adm1;
      let pry_excl = [4191, 5920, 6122, 6147, 6241, 6530];

      let lookupPryMeta = function (pnm) {
        if (pry_hist_meta[pnm]) return pry_hist_meta[pnm];
        let nk = pl.normKey(pnm);
        for (let [k, v] of Object.entries(pry_adm1_meta)) {
          if (pl.normKey(k) === nk) return v;
        }
        return { endonym: `Departamento de ${pnm}`, name: pnm };
      };

      let pre1906_groups = {
        "Asunción y Central": await lib.uGeoms([pry_a1.ASUNCION, pry_a1.CENTRAL]),
        "Concepción y San Pedro": await lib.uGeoms([pry_a1.CONCEPCION, pry_a1["SAN PEDRO"], pry_a1.AMAMBAY]),
        "Cordillera y Paraguarí": await lib.uGeoms([pry_a1.CORDILLERA, pry_a1.PARAGUARI]),
        "Gran Chaco Boreal": await lib.uGeoms([pry_a1["PRESIDENTE HAYES"], pry_a1.BOQUERON, pry_a1["ALTO PARAGUAY"]]),
        "Guairá, Caaguazú y Caazapá": await lib.uGeoms([pry_a1.GUAIRA, pry_a1.CAAGUAZU, pry_a1.CAAZAPA, pry_a1["ALTO PARANA"], pry_a1.CANINDEYU]),
        "Misiones, Itapúa y Pilar": await lib.uGeoms([pry_a1.MISIONES, pry_a1.ITAPUA, pry_a1["ÑEEMBUCU"]])
      };
      for (let [pnm, pg] of Object.entries(pre1906_groups).sort(function (a, b) { return a[0].localeCompare(b[0]); })) {
        if (!pg) continue;
        let pm = pry_hist_meta[pnm];
        let slug = pl.normKey(pnm).replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "");
        await ctx.emit(`PRETA::PRY_1811_${slug}`, 1, [{
          adm_level: 1,
          endonym: pm.endonym,
          geom: pg,
          name: pm.name,
          source: `${srcs.ohm_pry}; ${srcs.gb_pry}`,
          t_end: pl.ts(1906, 8, 25),
          t_start: pl.ts(1811, 5, 14)
        }], false, false, pm.crk, pry_excl);
      }

      let pbox = GeosFramework.makeBox(-62.8, -27.7, -54.2, -19.2);
      let ohm06 = await ctx.getOhm(1920, null, pbox);
      let keep06_east = new Set(["Caazapá", "Caraguatay", "Concepción", "Encarnación", "Guairá", "Pilar", "San Ignacio", "San Pedro", "Yhú"]);
      let g_5944_1920_pry = await ctx.defactoUnion(5944, 1920);
      let raw06_east = {};
      for (let [k, v] of Object.entries(ohm06)) {
        if (keep06_east.has(k)) raw06_east[k] = await lib.clipGeom(v, g_5944_1920_pry || pry_u);
      }
      raw06_east["Asunción"] = pry_a1.ASUNCION;
      raw06_east.Central = pry_a1.CENTRAL;
      raw06_east["Paraguarí"] = pry_a1.PARAGUARI;
      let cov06_east = await lib.uGeoms(Object.values(raw06_east).filter(Boolean));
      let chaco_pre38 = g_5944_1920_pry ? (await pl.keepSignificantComponents(await lib.diffGeom(g_5944_1920_pry, cov06_east), 0.04)) : null;
      let raw06_pre38 = Object.assign({}, raw06_east);
      if (chaco_pre38 && pl.geomAreaSync(chaco_pre38) > 0.1) raw06_pre38["Región Occidental (Chaco Boreal)"] = chaco_pre38;
      for (let [pnm, pg] of Object.entries(raw06_pre38).sort(function (a, b) { return a[0].localeCompare(b[0]); })) {
        if (!pg) continue;
        let pm = lookupPryMeta(pnm);
        let slug = pl.normKey(pnm).replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "");
        await ctx.emit(`PRETA::PRY_1906_${slug}`, 1, [{
          adm_level: 1,
          endonym: pm.endonym,
          geom: pg,
          name: pm.name,
          source: srcs.ohm_pry,
          t_end: pl.ts(1938, 7, 21),
          t_start: pl.ts(1906, 8, 25)
        }], false, false, pm.crk, pry_excl);
      }

      let raw38 = {};
      for (let [k, v] of Object.entries(ohm06)) {
        if (keep06_east.has(k) || k === "Presidente Hayes") raw38[k] = await lib.clipGeom(v, pry_u);
      }
      raw38["Asunción"] = pry_a1.ASUNCION;
      raw38.Central = pry_a1.CENTRAL;
      raw38["Paraguarí"] = pry_a1.PARAGUARI;
      let cov38 = await lib.uGeoms(Object.values(raw38).filter(Boolean));
      let rem_chaco38 = await pl.keepSignificantComponents(
        await lib.clipGeom(await lib.diffGeom(pry_u, cov38), await lib.uGeoms([pry_a1["PRESIDENTE HAYES"], pry_a1.BOQUERON, pry_a1["ALTO PARAGUAY"]])),
        0.04
      );
      if (rem_chaco38 && pl.geomAreaSync(rem_chaco38) > 0.1) raw38["Región Occidental (Chaco Boreal)"] = rem_chaco38;
      for (let [pnm, pg] of Object.entries(raw38).sort(function (a, b) { return a[0].localeCompare(b[0]); })) {
        if (!pg) continue;
        let pm = lookupPryMeta(pnm);
        let slug = pl.normKey(pnm).replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "");
        await ctx.emit(`PRETA::PRY_1938_${slug}`, 1, [{
          adm_level: 1,
          endonym: pm.endonym,
          geom: pg,
          name: pm.name,
          source: srcs.ohm_pry,
          t_end: pl.ts(1945, 7, 10),
          t_start: pl.ts(1938, 7, 21)
        }], false, false, pm.crk, pry_excl);
      }

      let ohm45 = await ctx.getOhm(1955, null, pbox);
      let keep45 = new Set([
        "Alto Paraná", "Amambay", "Boquerón", "Caaguazú", "Caazapá", "Capital District",
        "Central", "Concepción", "Cordillera", "Guairá", "Itapúa", "Misiones",
        "Paraguarí", "Pilar", "Presidente Hayes", "San Pedro"
      ]);
      let raw45 = {};
      for (let [k, v] of Object.entries(ohm45)) {
        if (!keep45.has(k)) continue;
        let out_k = (k === "Capital District") ? "Asunción" : ((k === "Pilar") ? "Ñeembucú" : k);
        raw45[out_k] = await lib.clipGeom(v, pry_u);
      }
      let cov45 = await lib.uGeoms(Object.values(raw45).filter(Boolean));
      let olimpo_g = await pl.keepSignificantComponents(await lib.clipGeom(await lib.diffGeom(pry_u, cov45), pry_u), 0.25);
      if (olimpo_g && pl.geomAreaSync(olimpo_g) > 0.05) raw45.Olimpo = olimpo_g;
      for (let [pnm, pg] of Object.entries(raw45).sort(function (a, b) { return a[0].localeCompare(b[0]); })) {
        if (!pg) continue;
        let pm = lookupPryMeta(pnm);
        let slug = pl.normKey(pnm).replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "");
        await ctx.emit(`PRETA::PRY_1945_${slug}`, 1, [{
          adm_level: 1,
          endonym: pm.endonym,
          geom: pg,
          name: pm.name,
          source: srcs.ohm_pry,
          t_end: pl.ts(1973, 12, 7),
          t_start: pl.ts(1945, 7, 10)
        }]);
      }

      let ohm73 = await ctx.getOhm(1975, null, pbox);
      let keep73 = new Set([
        "Alto Paraguay", "Alto Paraná", "Amambay", "Boquerón", "Caaguazú", "Caazapá",
        "Canindeyu", "Capital District", "Central", "Chaco", "Concepción", "Cordillera",
        "Guairá", "Itapúa", "Misiones", "Nueva Asuncion", "Paraguarí", "Presidente Hayes",
        "San Pedro", "Ñeembucú"
      ]);
      let remap73 = { "Capital District": "Asunción", Canindeyu: "Canindeyú", "Nueva Asuncion": "Nueva Asunción" };
      let raw73 = {};
      for (let [k, v] of Object.entries(ohm73)) {
        if (keep73.has(k)) raw73[remap73[k] || k] = await lib.clipGeom(v, pry_u);
      }
      for (let [pnm, pg] of Object.entries(raw73).sort(function (a, b) { return a[0].localeCompare(b[0]); })) {
        if (!pg) continue;
        let pm = lookupPryMeta(pnm);
        let slug = pl.normKey(pnm).replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "");
        await ctx.emit(`PRETA::PRY_1973_${slug}`, 1, [{
          adm_level: 1,
          endonym: pm.endonym,
          geom: pg,
          name: pm.name,
          source: srcs.ohm_pry,
          t_end: pl.ts(1992, 11, 6),
          t_start: pl.ts(1973, 12, 7)
        }]);
      }

      for (let [raw_k, pg] of Object.entries(pry_a1).sort(function (a, b) { return a[0].localeCompare(b[0]); })) {
        let pm = pry_adm1_meta[raw_k] || { endonym: `Departamento de ${raw_k}`, name: raw_k };
        let slug = pl.normKey(raw_k).replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "");
        await ctx.emit(`PRETA::PRY_ADM1_${slug}`, 1, [{
          adm_level: 1,
          endonym: pm.endonym,
          geom: pg,
          name: pm.name,
          source: srcs.gb_pry,
          t_end: END_TS,
          t_start: pl.ts(1992, 11, 6)
        }]);
      }

      let hdx_pry_adm2 = data.hdx_pry_adm2;
      let pry_adm2_fixes = meta.pry_adm2_fixes;
      let pry_adm2_fixes_nk = {};
      for (let [k, v] of Object.entries(pry_adm2_fixes)) pry_adm2_fixes_nk[pl.normKey(k)] = v;
      let pry_a1_items = Object.entries(pry_a1);
      let pryParentDept = async function (arg0_geom) {
        let best_d = pry_a1_items[0][0];
        let best_a = -1.0;
        for (let i = 0; i < pry_a1_items.length; i++) {
          let inter = await lib.clipGeom(arg0_geom, pry_a1_items[i][1]);
          let a = inter ? pl.geomAreaSync(inter) : 0.0;
          if (a > best_a) {
            best_a = a;
            best_d = pry_a1_items[i][0];
          }
        }
        return best_d;
      };

      let pry_adm2_dissolved = {};
      let max_idx = 0;
      for (let i = 0; i < data.pry_adm2.length; i++) {
        if (data.pry_adm2[i].idx > max_idx) max_idx = data.pry_adm2[i].idx;
      }
      let next_extra_idx = max_idx + 1;
      for (let i = 0; i < data.pry_adm2.length; i++) {
        let ft = data.pry_adm2[i];
        let raw_nm = ft.name;
        let base_nm = pry_adm2_fixes[raw_nm] || pry_adm2_fixes_nk[pl.normKey(raw_nm)] || hdx_pry_adm2[pl.normKey(raw_nm)] || raw_nm;
        let fg = ft.geom;
        let parts = (fg.type === "Polygon") ? [fg] : (fg.coordinates || []).map(function (c) { return { coordinates: c, type: "Polygon" }; });
        let by_dept = {};
        for (let x = 0; x < parts.length; x++) {
          if (pl.geomAreaSync(parts[x]) <= 1e-8) continue;
          let pd = await pryParentDept(parts[x]);
          if (!by_dept[pd]) by_dept[pd] = [];
          by_dept[pd].push(parts[x]);
        }
        let sub_entries = [];
        let dept_keys = Object.keys(by_dept);
        if (dept_keys.length > 1) {
          let dept_polys = {};
          let pts = [];
          for (let d of dept_keys) {
            let u = await lib.uGeoms(by_dept[d]);
            if (u) {
              dept_polys[d] = u;
              let cp = await GeosFramework.centroid(u);
              if (cp) pts.push(cp);
            }
          }
          let max_spread = 0.0;
          for (let a = 0; a < pts.length; a++) {
            for (let b = 0; b < pts.length; b++) {
              let dist = Math.hypot(pts[a][0] - pts[b][0], pts[a][1] - pts[b][1]);
              if (dist > max_spread) max_spread = dist;
            }
          }
          if (max_spread > 0.5) {
            let sorted_depts = Object.entries(dept_polys).sort(function (a, b) {
              return pl.geomAreaSync(b[1]) - pl.geomAreaSync(a[1]);
            });
            for (let rank = 0; rank < sorted_depts.length; rank++) {
              let par_dept = sorted_depts[rank][0];
              let dg = sorted_depts[rank][1];
              let sub_nm = (pl.normKey(base_nm) === "bella vista" && par_dept === "AMAMBAY") ? "Bella Vista Norte" : base_nm;
              let sub_idx = (rank === 0) ? ft.idx : next_extra_idx;
              if (rank > 0) next_extra_idx += 1;
              sub_entries.push([sub_idx, par_dept, sub_nm, dg]);
            }
          } else {
            let par_dept = await pryParentDept(fg);
            let sub_nm = (pl.normKey(base_nm) === "bella vista" && par_dept === "AMAMBAY") ? "Bella Vista Norte" : base_nm;
            sub_entries = [[ft.idx, par_dept, sub_nm, fg]];
          }
        } else {
          let par_dept = (dept_keys.length > 0) ? dept_keys[0] : (await pryParentDept(fg));
          let sub_nm = (pl.normKey(base_nm) === "bella vista" && par_dept === "AMAMBAY") ? "Bella Vista Norte" : base_nm;
          sub_entries = [[ft.idx, par_dept, sub_nm, fg]];
        }
        for (let x = 0; x < sub_entries.length; x++) {
          let se = sub_entries[x];
          let dkey = `${se[1]}|${se[2]}`;
          if (!pry_adm2_dissolved[dkey]) pry_adm2_dissolved[dkey] = { geoms: [se[3]], idx: se[0], name: se[2], par_dept: se[1] };
          else pry_adm2_dissolved[dkey].geoms.push(se[3]);
        }
      }

      let nm_dept_counts = {};
      for (let pobj of Object.values(pry_adm2_dissolved)) {
        nm_dept_counts[pobj.name] = (nm_dept_counts[pobj.name] || 0) + 1;
      }
      let sorted_pry2 = Object.values(pry_adm2_dissolved).sort(function (a, b) { return a.idx - b.idx; });
      for (let i = 0; i < sorted_pry2.length; i++) {
        let pobj = sorted_pry2[i];
        let pg = await lib.uGeoms(pobj.geoms);
        if (!pg) continue;
        let par_disp = (pry_adm1_meta[pobj.par_dept] || {}).name || pobj.par_dept;
        let disp_nm = (nm_dept_counts[pobj.name] > 1) ? `${pobj.name} (${par_disp})` : pobj.name;
        let endo = (pl.normKey(pobj.name) === "asuncion") ? "Distrito Capital (Asunción)" : `Distrito de ${disp_nm}`;
        await ctx.emit(`PRETA::PRY_ADM2_${String(pobj.idx).padStart(3, "0")}`, 2, [{
          adm_level: 2,
          endonym: endo,
          geom: pg,
          name: disp_nm,
          source: srcs.gb_pry,
          state_id_override: 5944,
          t_end: END_TS,
          t_start: pl.ts(1992, 11, 6)
        }]);
      }
      console.log(`[extract_preta] Section 5-6 (Bolivia + Paraguay) complete: ${ctx.records.length} entities`);
    }
  };

  module.exports = preta_andes_guianas;
}
