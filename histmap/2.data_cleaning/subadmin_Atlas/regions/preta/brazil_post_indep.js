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
  let preta_bra_post = {
    /**
     * Extracts Section 4 (Brazil post-independence 1822-2026: ADM1, 5570 ADM2, Historical ADM2, 10698 ADM3).
     * @alias preta_bra_post.extractBrazilPostIndep
     *
     * @param {Object} arg0_ctx
     * @param {Object} arg1_data
     * @param {Object} arg2_meta
     * @returns {Promise<void>}
     */
    async extractBrazilPostIndep (arg0_ctx, arg1_data, arg2_meta) {
      let ctx = arg0_ctx;
      let data = arg1_data;
      let meta = arg2_meta;
      let srcs = ctx.srcs;
      let geobr = data.geobr;
      let bra_adm1 = data.bra_adm1;

      let unionPop = async function (m, k1, k2, target) {
        let g1 = m[k1];
        let g2 = m[k2];
        delete m[k1];
        delete m[k2];
        m[target || k1] = await lib.uGeoms([g1, g2].filter(Boolean));
      };
      let prep1822 = async function () {
        let m = Object.assign({}, geobr[1872]);
        await unionPop(m, "Pará", "Amazonas", "Grão-Pará");
        await unionPop(m, "São Paulo", "Paraná", "São Paulo");
        await unionPop(m, "Rio de Janeiro", "Município neutro", "Rio de Janeiro");
        return m;
      };
      let prep1834 = async function () {
        let m = Object.assign({}, geobr[1872]);
        await unionPop(m, "Pará", "Amazonas", "Grão-Pará");
        await unionPop(m, "São Paulo", "Paraná", "São Paulo");
        return m;
      };
      let prep1850 = async function () {
        let m = Object.assign({}, geobr[1872]);
        await unionPop(m, "São Paulo", "Paraná", "São Paulo");
        return m;
      };
      let prep1956 = function () {
        let m = Object.assign({}, geobr[1950]);
        if (m["Território do Guaporé"]) {
          m["Território de Rondônia"] = m["Território do Guaporé"];
          delete m["Território do Guaporé"];
        }
        return m;
      };
      let prep1962 = function () {
        let m = Object.assign({}, geobr[1960]);
        if (m["Território de Rio Branco"]) {
          m["Território de Roraima"] = m["Território de Rio Branco"];
          delete m["Território de Rio Branco"];
        } else if (m["Território do Rio Branco"]) {
          m["Território de Roraima"] = m["Território do Rio Branco"];
          delete m["Território do Rio Branco"];
        }
        if (m["Território do Acre"]) {
          m.Acre = m["Território do Acre"];
          delete m["Território do Acre"];
        }
        return m;
      };
      let prep1963 = async function () {
        let m = prep1962();
        if (m["Litígio MG/ES"]) {
          m["Minas Gerais"] = await lib.uGeoms([m["Minas Gerais"], m["Litígio MG/ES"]].filter(Boolean));
          delete m["Litígio MG/ES"];
        }
        return m;
      };
      let prep1975 = async function () {
        let m = Object.assign({}, geobr[1970]);
        if (m.Guanabara) {
          m["Rio de Janeiro"] = await lib.uGeoms([m["Rio de Janeiro"], m.Guanabara].filter(Boolean));
          delete m.Guanabara;
        }
        return m;
      };
      let prep1981 = function () {
        let m = Object.assign({}, geobr[1980]);
        if (m["Território de Rondônia"]) {
          m["Rondônia"] = m["Território de Rondônia"];
          delete m["Território de Rondônia"];
        }
        return m;
      };
      let prep1988 = async function () {
        let m = Object.assign({}, geobr[1991]);
        if (m["Distrito estadual de Fernando de Noronha (PE)"] && m.Pernambuco) {
          m.Pernambuco = await lib.uGeoms([m.Pernambuco, m["Distrito estadual de Fernando de Noronha (PE)"]]);
          delete m["Distrito estadual de Fernando de Noronha (PE)"];
        }
        return m;
      };

      let gb_uf_to_ibge = {
        Amapa: "Amapá",
        Ceara: "Ceará",
        "Espirito Santo": "Espírito Santo",
        Goias: "Goiás",
        Maranhao: "Maranhão",
        Para: "Pará",
        Paraiba: "Paraíba",
        Parana: "Paraná",
        Piaui: "Piauí",
        "Rio Granda do Norte": "Rio Grande do Norte",
        "Rio de Jeneiro": "Rio de Janeiro",
        Rondonia: "Rondônia",
        "Sao Paulo": "São Paulo"
      };
      let bra_adm1_parts = {};
      let u_keys = Object.keys(bra_adm1);
      for (let i = 0; i < data.bra_adm2.length; i++) {
        let ft = data.bra_adm2[i];
        let best_u = u_keys[0];
        let best_a = -1.0;
        for (let x = 0; x < u_keys.length; x++) {
          let u = u_keys[x];
          let a = 0.0;
          if (await GeosFramework.intersects(bra_adm1[u], ft.geom)) {
            let inter = await lib.clipGeom(ft.geom, bra_adm1[u]);
            a = inter ? pl.geomAreaSync(inter) : 0.0;
          }
          if (a > best_a) {
            best_a = a;
            best_u = u;
          }
        }
        let uf_nm = gb_uf_to_ibge[best_u] || best_u;
        if (!bra_adm1_parts[uf_nm]) bra_adm1_parts[uf_nm] = [];
        bra_adm1_parts[uf_nm].push(ft.geom);
      }
      let bra_adm1_exact = {};
      for (let [uf_nm, gs] of Object.entries(bra_adm1_parts)) {
        bra_adm1_exact[uf_nm] = await pl.stripSmallInteriors(await lib.uGeoms(gs), 1.5);
      }

      let bra_epochs = [
        [pl.ts(1822, 9, 7), pl.ts(1834, 8, 12), await prep1822(), srcs.ibge_geobr, 1822],
        [pl.ts(1834, 8, 12), pl.ts(1850, 9, 5), await prep1834(), srcs.ibge_geobr, 1840],
        [pl.ts(1850, 9, 5), pl.ts(1853, 8, 29), await prep1850(), srcs.ibge_geobr, 1851],
        [pl.ts(1853, 8, 29), pl.ts(1889, 11, 15), Object.assign({}, geobr[1872]), srcs.ibge_geobr, 1872],
        [pl.ts(1889, 11, 15), pl.ts(1904, 2, 25), Object.assign({}, geobr[1900]), srcs.ibge_geobr, 1900],
        [pl.ts(1904, 2, 25), pl.ts(1920, 1, 1), Object.assign({}, geobr[1911]), srcs.ibge_geobr, 1911],
        [pl.ts(1920, 1, 1), pl.ts(1933, 1, 1), Object.assign({}, geobr[1920]), srcs.ibge_geobr, 1920],
        [pl.ts(1933, 1, 1), pl.ts(1940, 1, 1), Object.assign({}, geobr[1933]), srcs.ibge_geobr, 1933],
        [pl.ts(1940, 1, 1), pl.ts(1943, 9, 13), Object.assign({}, geobr[1940]), srcs.ibge_geobr, 1940],
        [pl.ts(1943, 9, 13), pl.ts(1956, 2, 17), Object.assign({}, geobr[1950]), srcs.ibge_geobr, 1950],
        [pl.ts(1956, 2, 17), pl.ts(1960, 4, 21), prep1956(), srcs.ibge_geobr, 1958],
        [pl.ts(1960, 4, 21), pl.ts(1962, 6, 15), Object.assign({}, geobr[1960]), srcs.ibge_geobr, 1960],
        [pl.ts(1962, 6, 15), pl.ts(1963, 9, 15), prep1962(), srcs.ibge_geobr, 1962],
        [pl.ts(1963, 9, 15), pl.ts(1975, 3, 15), await prep1963(), srcs.ibge_geobr, 1970],
        [pl.ts(1975, 3, 15), pl.ts(1979, 1, 1), await prep1975(), srcs.ibge_geobr, 1975],
        [pl.ts(1979, 1, 1), pl.ts(1981, 12, 22), Object.assign({}, geobr[1980]), srcs.ibge_geobr, 1980],
        [pl.ts(1981, 12, 22), pl.ts(1988, 10, 5), prep1981(), srcs.ibge_geobr, 1985],
        [pl.ts(1988, 10, 5), pl.ts(1992, 1, 1), await prep1988(), srcs.ibge_geobr, 1991],
        [pl.ts(1992, 1, 1), END_TS, bra_adm1_exact, srcs.gb_bra, 2020]
      ];

      let bra_adm1_timelines = {};
      for (let i = 0; i < bra_epochs.length; i++) {
        let ep = bra_epochs[i];
        let t0 = ep[0];
        let t1 = ep[1];
        let state_dict = ep[2];
        let src_s = ep[3];
        let ref_yr = ep[4];
        for (let [raw_nm, g] of Object.entries(state_dict).sort(function (a, b) { return a[0].localeCompare(b[0]); })) {
          let nk = pl.normKey(raw_nm);
          let is_noronha = nk.includes("noronha");
          let clean_g = is_noronha ? g : (await pl.keepSignificantComponents(g, 0.02));
          if (!clean_g) continue;
          if (nk === "pernambuco" && ref_yr >= 1991 && data.noronha_geom) {
            clean_g = await lib.uGeoms([clean_g, data.noronha_geom]);
          }
          let [c_slug, en_nm, endo] = pl.braStateNames(raw_nm, ref_yr, meta);
          let tkey = `${c_slug}|${is_noronha ? 1 : 0}`;
          if (!bra_adm1_timelines[tkey]) bra_adm1_timelines[tkey] = { is_noronha: is_noronha, ivs: [], slug: c_slug };
          bra_adm1_timelines[tkey].ivs.push({
            adm_level: 1,
            allow_remote: is_noronha,
            endonym: endo,
            geom: clean_g,
            is_island: is_noronha,
            name: en_nm,
            source: src_s,
            t_end: t1,
            t_start: t0
          });
        }
      }

      let bra_neighbor_excl = [5944, 6123, 6147, 6169, 6180, 6198, 6199, 6201, 6241, 6747, 7391, 7508, 7554, 7749];
      for (let tkey of Object.keys(bra_adm1_timelines).sort()) {
        let entry = bra_adm1_timelines[tkey];
        if (entry.slug === "acre" && entry.ivs.length > 0) {
          entry.ivs[0].t_start = Math.max(Math.trunc(entry.ivs[0].t_start), pl.ts(1904, 4, 7));
        }
        await ctx.emit(`PRETA::BRA_ADM1_${entry.slug}`, 1, entry.ivs, entry.is_noronha, entry.is_noronha, null, bra_neighbor_excl);
      }

      // 4B. Brazil ADM2: 5,570 Municipios (1997-2026)
      let bra_m2_fixes = meta.bra_adm2_fixes;
      let ibge_set = data.ibge_mun_names;
      let ibge_by_nk = data.ibge_by_nk;
      let t_bra_adm2 = pl.ts(1997, 1, 1);
      let island_mun_norms = new Set([
        "fernando de noronha", "ilhabela", "ilha comprida", "ilha de itamaraca",
        "ilha grande", "itaparica", "vera cruz", "cairu", "madre de deus",
        "florianopolis", "vitoria", "sao luis", "sao francisco do sul"
      ]);
      for (let i = 0; i < data.bra_adm2.length; i++) {
        let ft = data.bra_adm2[i];
        let raw_nm = ft.name;
        let fixed_nm = bra_m2_fixes[raw_nm] || raw_nm;
        if (!ibge_set.has(fixed_nm)) {
          let cands = ibge_by_nk[pl.normKey(fixed_nm)] || [];
          if (cands.length === 1) fixed_nm = cands[0];
        }
        fixed_nm = fixed_nm.replace(/\bD'([AEIOUÁÉÍÓÚÂÊÔÃÕ])/g, "d'$1");
        let nk = pl.normKey(fixed_nm);
        let is_noronha = (nk === "fernando de noronha");
        let is_remote_isl = is_noronha || (nk === "vitoria");
        let is_isl = is_remote_isl || island_mun_norms.has(nk);
        let endo = is_noronha ? "Distrito Estadual de Fernando de Noronha" : `Município de ${fixed_nm}`;
        await ctx.emit(`PRETA::BRA_ADM2_${String(ft.idx).padStart(4, "0")}`, 2, [{
          adm_level: 2,
          allow_remote: is_remote_isl,
          endonym: endo,
          geom: ft.geom,
          is_island: is_isl,
          name: fixed_nm,
          source: srcs.gb_bra,
          state_id_override: 7489,
          t_end: END_TS,
          t_start: is_noronha ? pl.ts(1988, 10, 5) : t_bra_adm2
        }], is_isl, is_remote_isl);
      }

      // 4B-Hist. Brazil Historical ADM2 (1872-1997)
      let geobr_mun_epochs = [
        [1872, pl.ts(1872, 8, 1), pl.ts(1900, 1, 1)],
        [1900, pl.ts(1900, 1, 1), pl.ts(1911, 1, 1)],
        [1911, pl.ts(1911, 1, 1), pl.ts(1920, 1, 1)],
        [1920, pl.ts(1920, 1, 1), pl.ts(1933, 1, 1)],
        [1933, pl.ts(1933, 1, 1), pl.ts(1940, 1, 1)],
        [1940, pl.ts(1940, 1, 1), pl.ts(1950, 1, 1)],
        [1950, pl.ts(1950, 1, 1), pl.ts(1960, 1, 1)],
        [1960, pl.ts(1960, 1, 1), pl.ts(1970, 1, 1)],
        [1970, pl.ts(1970, 1, 1), pl.ts(1980, 1, 1)],
        [1980, pl.ts(1980, 1, 1), pl.ts(1991, 1, 1)],
        [1991, pl.ts(1991, 1, 1), t_bra_adm2]
      ];
      let t_bra_rep = pl.ts(1889, 11, 15);
      let t_bra_mil = pl.ts(1964, 4, 1);
      let hist_muns_by_code = {};
      for (let i = 0; i < geobr_mun_epochs.length; i++) {
        let ge = geobr_mun_epochs[i];
        let rows = data.geobr_muns[ge[0]] || [];
        for (let x = 0; x < rows.length; x++) {
          let r = rows[x];
          if (!hist_muns_by_code[r.code]) hist_muns_by_code[r.code] = [];
          hist_muns_by_code[r.code].push([ge[0], ge[1], ge[2], r]);
        }
      }
      let hist_isl_norms = new Set(Array.from(island_mun_norms).concat([
        "sao salvador", "salvador", "belem", "afua", "affua", "chaves", "parana", "alcantara", "marahu"
      ]));
      let sorted_codes = Object.keys(hist_muns_by_code).map(function (c) { return Math.trunc(Number(c)); }).sort(function (a, b) { return a - b; });
      for (let c_i = 0; c_i < sorted_codes.length; c_i++) {
        let cm_i = sorted_codes[c_i];
        let entries = hist_muns_by_code[cm_i];
        let ivs_h = [];
        let any_isl = false;
        let any_rem = false;
        for (let x = 0; x < entries.length; x++) {
          let ey = entries[x][0];
          let et0 = entries[x][1];
          let et1 = entries[x][2];
          let row = entries[x][3];
          let fixed_nm = bra_m2_fixes[row.name] || row.name;
          if (!ibge_set.has(fixed_nm)) {
            let cands = ibge_by_nk[pl.normKey(fixed_nm)] || [];
            if (cands.length === 1) fixed_nm = cands[0];
          }
          fixed_nm = fixed_nm.replace(/\bD'([AEIOUÁÉÍÓÚÂÊÔÃÕ])/g, "d'$1");
          let nk = pl.normKey(fixed_nm);
          let is_nor = (nk === "fernando de noronha" || cm_i === 2000107);
          if (is_nor && ey >= 1991) continue;
          if (is_nor && et1 > pl.ts(1988, 10, 5)) et1 = pl.ts(1988, 10, 5);
          if (et1 <= et0) continue;
          let is_rem = is_nor || (nk === "vitoria" || nk === "victoria");
          let is_i = is_rem || hist_isl_norms.has(nk);
          any_isl = any_isl || is_i;
          any_rem = any_rem || is_rem;
          let endo_h = `Município de ${fixed_nm}`;
          if ((nk === "municipio neutro" || nk === "distrito federal" || nk === "districto federal") && ey < 1960) {
            endo_h = ey < 1890 ? "Município Neutro" : "Distrito Federal";
          } else if (is_nor) {
            endo_h = ey >= 1942 ? "Território Federal de Fernando de Noronha" : "Arquipélago de Fernando de Noronha";
          }
          let sub_splits = [];
          if (et0 < t_bra_rep && t_bra_rep < et1) sub_splits = [[et0, t_bra_rep, 6122], [t_bra_rep, et1, 6782]];
          else if (et0 < t_bra_mil && t_bra_mil < et1) sub_splits = [[et0, t_bra_mil, 6782], [t_bra_mil, et1, 7489]];
          else if (et1 <= t_bra_rep) sub_splits = [[et0, et1, 6122]];
          else if (et1 <= t_bra_mil) sub_splits = [[et0, et1, 6782]];
          else sub_splits = [[et0, et1, 7489]];
          for (let s_i = 0; s_i < sub_splits.length; s_i++) {
            ivs_h.push({
              adm_level: 2,
              allow_remote: is_rem,
              endonym: endo_h,
              geom: row.geom,
              is_island: is_i,
              name: fixed_nm,
              source: srcs.ibge_geobr,
              state_id_override: sub_splits[s_i][2],
              t_end: sub_splits[s_i][1],
              t_start: sub_splits[s_i][0]
            });
          }
        }
        if (ivs_h.length > 0) await ctx.emit(`PRETA::BRA_HIST_ADM2_${String(cm_i).padStart(7, "0")}`, 2, ivs_h, any_isl, any_rem);
      }

      // 4C. Brazil ADM3: 10,698 IBGE Distritos (2010-2026)
      let bra_adm3 = data.bra_adm3;
      let d10_set = data.sidra_dist_2010;
      let t_bra_d10 = pl.ts(2010, 8, 1);
      let t_bra_d22 = pl.ts(2022, 8, 1);
      let new_mun_parent_dist = {
        "1504752": "150680705",
        "4212650": "420940905",
        "4220000": "420700705",
        "5006275": "500325605"
      };
      let absorbed_to_parent = {};
      for (let [cd_s, dobj] of Object.entries(bra_adm3)) {
        if (d10_set.has(cd_s)) continue;
        let cm_s = dobj.cd_mun;
        let cand_05 = `${cm_s}05`;
        let parent_cd = (d10_set.has(cand_05) && bra_adm3[cand_05]) ? cand_05 : new_mun_parent_dist[cm_s];
        if (parent_cd && bra_adm3[parent_cd]) {
          if (!absorbed_to_parent[parent_cd]) absorbed_to_parent[parent_cd] = [];
          absorbed_to_parent[parent_cd].push(dobj.geom);
        }
      }
      for (let [cd_s, dobj] of Object.entries(bra_adm3).sort(function (a, b) { return a[0].localeCompare(b[0]); })) {
        let dnm = dobj.name.replace(/\bD'([AEIOUÁÉÍÓÚÂÊÔÃÕ])/g, "d'$1");
        let cm_s = dobj.cd_mun;
        let nk_d = pl.normKey(dnm);
        let is_nor = (cd_s === "260545905" || nk_d === "fernando de noronha");
        let is_rem = is_nor || (cm_s === "3205309");
        let is_i = is_rem || island_mun_norms.has(nk_d);
        let endo_d = `Distrito de ${dnm}`;
        let ivs_d = [];
        if (d10_set.has(cd_s)) {
          let ex_gs = absorbed_to_parent[cd_s];
          if (ex_gs && ex_gs.length > 0) {
            let g_2010 = (await sc.repairAndNormaliseGeom(await lib.uGeoms([dobj.geom].concat(ex_gs)), 0.0007)) || dobj.geom;
            ivs_d = [
              { adm_level: 3, allow_remote: is_rem, endonym: endo_d, geom: g_2010, is_island: is_i, name: dnm, source: srcs.ibge_distritos_2022, state_id_override: 7489, t_end: t_bra_d22, t_start: t_bra_d10 },
              { adm_level: 3, allow_remote: is_rem, endonym: endo_d, geom: dobj.geom, is_island: is_i, name: dnm, source: srcs.ibge_distritos_2022, state_id_override: 7489, t_end: END_TS, t_start: t_bra_d22 }
            ];
          } else {
            ivs_d = [{ adm_level: 3, allow_remote: is_rem, endonym: endo_d, geom: dobj.geom, is_island: is_i, name: dnm, source: srcs.ibge_distritos_2022, state_id_override: 7489, t_end: END_TS, t_start: t_bra_d10 }];
          }
        } else {
          ivs_d = [{ adm_level: 3, allow_remote: is_rem, endonym: endo_d, geom: dobj.geom, is_island: is_i, name: dnm, source: srcs.ibge_distritos_2022, state_id_override: 7489, t_end: END_TS, t_start: t_bra_d22 }];
        }
        await ctx.emit(`PRETA::BRA_ADM3_${cd_s}`, 3, ivs_d, is_i, is_rem);
      }
      console.log(`[extract_preta] Section 4 (Brazil post-1822 ADM1+ADM2+ADM3) complete: ${ctx.records.length} entities`);
    }
  };

  module.exports = preta_bra_post;
}
