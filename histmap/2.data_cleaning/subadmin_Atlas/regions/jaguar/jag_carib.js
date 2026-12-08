//Import libraries
let lib = require("../region_extractor_lib.js");
let jh = require("./jag_helpers.js");

let approxKm2 = lib.approxKm2;
let GeosFramework = lib.GeosFramework;
let uf_time = lib.uf_time;

/**
 * Builds JAGUAR Section 5 (Caribbean and Atlantic Islands 1645-2026) entities.
 * @alias jaguar.jag_carib.buildCaribbean
 * @param {Object} arg0_ctx
 * @returns {Promise<void>}
 */
async function buildCaribbean (arg0_ctx) {
  //Convert from parameters
  let ctx = arg0_ctx;

  //Declare local instance variables.
  let adm2_fixes = ctx.meta.adm2_fixes || {};
  let C = ctx.data.countries;
  let data = ctx.data;
  let emit = ctx.emit;
  let gb_extra = data.gb_extra || {};
  let gb1 = data.gb_adm1;
  let gb2 = data.gb_adm2;
  let hti_adm2_names = ctx.meta.hti_adm2_names || {};
  let ISL = data.islands;
  let meta = ctx.meta;
  let srcs = meta.sources;
  let tables = ctx.tables || {};

  // 5A. Cuba
  let cub_map = {};
  for (let i = 0; i < gb1.CUB.length; i++) cub_map[gb1.CUB[i].norm] = gb1.CUB[i];
  let cub_meta = meta.caribbean_names.CUB;
  let gtmo_g = C["US Naval Base Guantanamo Bay"] || null;
  let t_1878 = uf_time.dateToTs(1878, 6, 9);
  let t_1976 = uf_time.dateToTs(1976, 7, 5);
  let t_2011 = uf_time.dateToTs(2011, 1, 1);

  let cub_6 = [
    ["PR", "Pinar del Río", "Provincia de Pinar del Río", cub_map["pinar del rio"].geom],
    ["LH", "Havana", "Provincia de La Habana", await jh.safeUnion(["havana", "artemisa", "mayabeque", "isle of youth"].map((arg0_k) => cub_map[arg0_k].geom))],
    ["MT", "Matanzas", "Provincia de Matanzas", cub_map.matanzas.geom],
    ["LV", "Las Villas (Santa Clara)", "Provincia de Las Villas", await jh.safeUnion(["villa clara", "cienfuegos", "sancti spiritus"].map((arg0_k) => cub_map[arg0_k].geom))],
    ["CM", "Camagüey", "Provincia de Camagüey", await jh.safeUnion(["camaguey", "ciego de avila"].map((arg0_k) => cub_map[arg0_k].geom))],
    ["OR", "Oriente", "Provincia de Oriente", await jh.safeDiff(await jh.safeUnion(["las tunas", "holguin", "granma", "santiago de cuba", "guantanamo"].map((arg0_k) => cub_map[arg0_k].geom)), gtmo_g)]
  ];
  for (let i = 0; i < cub_6.length; i++) {
    let [ck, cnm, cendo, cg] = cub_6[i];
    await emit(
      `JAGUAR::CUB_HIST_${ck}`, 1,
      [{ t_start: t_1878, t_end: t_1976, geom: cg, name: cnm, endonym: cendo, adm_level: 1, source: srcs.gb_cub }],
      true
    );
  }
  for (let i = 0; i < gb1.CUB.length; i++) {
    let u = gb1.CUB[i];
    let unm = u.norm;
    let m = cub_meta[u.name] || { name: u.name, endonym: u.name };
    let g = (unm === "guantanamo") ? await jh.safeDiff(u.geom, gtmo_g) : u.geom;
    let ivs = null;
    if (unm === "artemisa" || unm === "mayabeque") {
      ivs = [{ t_start: t_2011, t_end: jh.END_TS, geom: g, name: m.name, endonym: m.endonym, adm_level: 1, source: srcs.gb_cub }];
    } else if (unm === "havana") {
      ivs = [
        { t_start: t_1976, t_end: t_2011, geom: g, name: "City of Havana", endonym: "Ciudad de La Habana", adm_level: 1, source: srcs.gb_cub },
        { t_start: t_2011, t_end: jh.END_TS, geom: g, name: "Havana", endonym: "La Habana", adm_level: 1, source: srcs.gb_cub }
      ];
    } else {
      ivs = [{ t_start: t_1976, t_end: jh.END_TS, geom: g, name: m.name, endonym: m.endonym, adm_level: 1, source: srcs.gb_cub }];
    }
    await emit(`JAGUAR::CUB_ADM1_${String(u.idx).padStart(2, "0")}`, 1, ivs, true);
  }
  let outer_lh = await jh.safeUnion([cub_map.artemisa.geom, cub_map.mayabeque.geom]);
  await emit(
    "JAGUAR::CUB_LA_HABANA_OUTER", 1,
    [{ t_start: t_1976, t_end: t_2011, geom: outer_lh, name: "Havana Province", endonym: "Provincia de La Habana", adm_level: 1, source: srcs.gb_cub }],
    true
  );
  let cub_fixes = adm2_fixes.CUB || {};
  for (let i = 0; i < gb2.CUB.length; i++) {
    let u = gb2.CUB[i];
    let g = await jh.safeDiff(u.geom, gtmo_g);
    if (!g || (await approxKm2(g)) < 0.5) continue;
    let [nm, endo] = jh.fixAdm2Name(u.name, cub_fixes);
    await emit(
      `JAGUAR::CUB_ADM2_${String(u.idx).padStart(3, "0")}`, 2,
      [{ t_start: t_1976, t_end: jh.END_TS, geom: g, name: nm, endonym: endo, adm_level: 2, source: srcs.gb_cub }],
      true, false, true
    );
  }

  // 5B. Haiti
  let hti_map = {};
  for (let i = 0; i < gb1.HTI.length; i++) hti_map[gb1.HTI[i].norm] = gb1.HTI[i];
  let hti_meta = meta.caribbean_names.HTI;
  let t_1804 = uf_time.dateToTs(1804, 1, 1);
  let t_1971 = uf_time.dateToTs(1971, 1, 1);
  let t_2003 = uf_time.dateToTs(2003, 9, 4);

  let ht_5 = [
    ["NO", "Nord-Ouest", "Département du Nord-Ouest", hti_map["nord ouest department"].geom],
    ["ND", "Nord", "Département du Nord", await jh.safeUnion([hti_map["departement du nord"].geom, hti_map["nord est department"].geom])],
    ["AR", "Artibonite", "Département de l'Artibonite", await jh.safeUnion([hti_map["artibonite department"].geom, hti_map["centre department"].geom])],
    ["OU", "Ouest", "Département de l'Ouest", await jh.safeUnion([hti_map["departement de l ouest"].geom, hti_map["departement du sud est"].geom])],
    ["SU", "Sud", "Département du Sud", await jh.safeUnion([hti_map["sud department"].geom, hti_map["departement de la grande anse"].geom, hti_map["departement des nippes"].geom])]
  ];
  for (let i = 0; i < ht_5.length; i++) {
    let [hk, hnm, hendo, hg] = ht_5[i];
    await emit(
      `JAGUAR::HTI_HIST_${hk}`, 1,
      [{ t_start: t_1804, t_end: t_1971, geom: hg, name: hnm, endonym: hendo, adm_level: 1, source: srcs.gb_hti }],
      true
    );
  }
  for (let i = 0; i < gb1.HTI.length; i++) {
    let u = gb1.HTI[i];
    let unm = u.norm;
    let m = hti_meta[u.name] || { name: u.name, endonym: u.name };
    let ivs = null;
    if (unm === "departement des nippes") {
      ivs = [{ t_start: t_2003, t_end: jh.END_TS, geom: u.geom, name: m.name, endonym: m.endonym, adm_level: 1, source: srcs.gb_hti }];
    } else if (unm === "departement de la grande anse") {
      ivs = [
        { t_start: t_1971, t_end: t_2003, geom: await jh.safeUnion([u.geom, hti_map["departement des nippes"].geom]), name: m.name, endonym: m.endonym, adm_level: 1, source: srcs.gb_hti },
        { t_start: t_2003, t_end: jh.END_TS, geom: u.geom, name: m.name, endonym: m.endonym, adm_level: 1, source: srcs.gb_hti }
      ];
    } else {
      ivs = [{ t_start: t_1971, t_end: jh.END_TS, geom: u.geom, name: m.name, endonym: m.endonym, adm_level: 1, source: srcs.gb_hti }];
    }
    await emit(`JAGUAR::HTI_ADM1_${String(u.idx).padStart(2, "0")}`, 1, ivs, true);
  }
  for (let i = 0; i < gb2.HTI.length; i++) {
    let u = gb2.HTI[i];
    let [nm, endo] = jh.fixAdm2Name(u.name, hti_adm2_names);
    await emit(
      `JAGUAR::HTI_ADM2_${String(u.idx).padStart(2, "0")}`, 2,
      [{ t_start: t_1971, t_end: jh.END_TS, geom: u.geom, name: nm, endonym: endo, adm_level: 2, source: srcs.gb_hti }],
      true, false, true
    );
  }
  let hti_adm3 = gb_extra.HTI_ADM3 || [];
  for (let i = 0; i < hti_adm3.length; i++) {
    let u = hti_adm3[i];
    await emit(
      `JAGUAR::HTI_ADM3_${String(u.idx).padStart(3, "0")}`, 3,
      [{ t_start: t_1971, t_end: jh.END_TS, geom: u.geom, name: u.name, endonym: `Commune de ${u.name}`, adm_level: 3, source: srcs.gb_hti }],
      true, false, true
    );
  }

  // 5C. Dominican Republic
  await emit(
    "JAGUAR::DOM_HAITIAN_RULE", 1,
    [{ t_start: uf_time.dateToTs(1822, 2, 9), t_end: uf_time.dateToTs(1844, 2, 27), geom: C["Dominican Republic"], name: "Eastern Part of Hispaniola (Santo Domingo)", endonym: "Partie-de-l'Est (Santo Domingo)", adm_level: 1, source: srcs.gb_dom }],
    true
  );
  let dom_map = {};
  for (let i = 0; i < gb1.DOM.length; i++) dom_map[gb1.DOM[i].norm] = gb1.DOM[i];
  let dom_meta = meta.caribbean_names.DOM;
  let t_1844 = uf_time.dateToTs(1844, 11, 6);
  let t_1935 = uf_time.dateToTs(1935, 1, 1);

  let dom_1844_groups = [
    ["AZ", "Azua", "Provincia de Azua", ["azua", "san juan", "la estrelleta", "bahoruco", "barahona", "independencia", "pedernales"]],
    ["ES", "El Seibo", "Provincia de El Seibo", ["el seybo", "hato mayor", "la altagracia", "la romana", "san pedro de macoris"]],
    ["LV", "La Vega", "Provincia de La Vega", ["la vega", "monsenor nouel", "sanchez ramirez", "duarte", "espaillat", "maria trinidad sanchez", "samana", "hermanas"]],
    ["ST", "Santiago", "Provincia de Santiago", ["santiago", "valverde", "santiago rodriguez", "monte cristi", "dajabon", "puerto plata"]],
    ["SD", "Santo Domingo", "Provincia de Santo Domingo", ["distrito nacional", "santo domingo", "san cristobal", "monte plata", "peravia", "san jose de ocoa"]]
  ];
  for (let i = 0; i < dom_1844_groups.length; i++) {
    let [dk, dnm, dendo, dkeys] = dom_1844_groups[i];
    let dg = await jh.safeUnion(dkeys.filter((arg0_k) => Boolean(dom_map[arg0_k])).map((arg0_k) => dom_map[arg0_k].geom));
    if (dg) {
      await emit(
        `JAGUAR::DOM_1844_${dk}`, 1,
        [{ t_start: t_1844, t_end: t_1935, geom: dg, name: dnm, endonym: dendo, adm_level: 1, source: srcs.gb_dom }],
        true
      );
    }
  }

  let t_1982 = uf_time.dateToTs(1982, 8, 20);
  let t_1984 = uf_time.dateToTs(1984, 12, 3);
  let t_2000 = uf_time.dateToTs(2000, 9, 6);
  let t_2001 = uf_time.dateToTs(2001, 10, 16);
  let t_2007 = uf_time.dateToTs(2007, 11, 21);
  for (let i = 0; i < gb1.DOM.length; i++) {
    let u = gb1.DOM[i];
    let unm = u.norm;
    let m = dom_meta[u.name] || { name: u.name, endonym: `Provincia ${u.name}` };
    let ivs = null;
    if (unm === "santo domingo") {
      ivs = [{ t_start: t_2001, t_end: jh.END_TS, geom: u.geom, name: m.name, endonym: m.endonym, adm_level: 1, source: srcs.gb_dom }];
    } else if (unm === "san jose de ocoa") {
      ivs = [{ t_start: t_2000, t_end: jh.END_TS, geom: u.geom, name: m.name, endonym: m.endonym, adm_level: 1, source: srcs.gb_dom }];
    } else if (unm === "hato mayor") {
      ivs = [{ t_start: t_1984, t_end: jh.END_TS, geom: u.geom, name: m.name, endonym: m.endonym, adm_level: 1, source: srcs.gb_dom }];
    } else if (unm === "monte plata" || unm === "monsenor nouel") {
      ivs = [{ t_start: t_1982, t_end: jh.END_TS, geom: u.geom, name: m.name, endonym: m.endonym, adm_level: 1, source: srcs.gb_dom }];
    } else if (unm === "distrito nacional") {
      ivs = [
        { t_start: t_1935, t_end: t_2001, geom: await jh.safeUnion([u.geom, dom_map["santo domingo"].geom]), name: m.name, endonym: m.endonym, adm_level: 1, source: srcs.gb_dom },
        { t_start: t_2001, t_end: jh.END_TS, geom: u.geom, name: m.name, endonym: m.endonym, adm_level: 1, source: srcs.gb_dom }
      ];
    } else if (unm === "peravia") {
      ivs = [
        { t_start: t_1935, t_end: t_2000, geom: await jh.safeUnion([u.geom, dom_map["san jose de ocoa"].geom]), name: m.name, endonym: m.endonym, adm_level: 1, source: srcs.gb_dom },
        { t_start: t_2000, t_end: jh.END_TS, geom: u.geom, name: m.name, endonym: m.endonym, adm_level: 1, source: srcs.gb_dom }
      ];
    } else if (unm === "el seybo") {
      ivs = [
        { t_start: t_1935, t_end: t_1984, geom: await jh.safeUnion([u.geom, dom_map["hato mayor"].geom]), name: m.name, endonym: m.endonym, adm_level: 1, source: srcs.gb_dom },
        { t_start: t_1984, t_end: jh.END_TS, geom: u.geom, name: m.name, endonym: m.endonym, adm_level: 1, source: srcs.gb_dom }
      ];
    } else if (unm === "san cristobal") {
      ivs = [
        { t_start: t_1935, t_end: t_1982, geom: await jh.safeUnion([u.geom, dom_map["monte plata"].geom]), name: m.name, endonym: m.endonym, adm_level: 1, source: srcs.gb_dom },
        { t_start: t_1982, t_end: jh.END_TS, geom: u.geom, name: m.name, endonym: m.endonym, adm_level: 1, source: srcs.gb_dom }
      ];
    } else if (unm === "la vega") {
      ivs = [
        { t_start: t_1935, t_end: t_1982, geom: await jh.safeUnion([u.geom, dom_map["monsenor nouel"].geom]), name: m.name, endonym: m.endonym, adm_level: 1, source: srcs.gb_dom },
        { t_start: t_1982, t_end: jh.END_TS, geom: u.geom, name: m.name, endonym: m.endonym, adm_level: 1, source: srcs.gb_dom }
      ];
    } else if (unm === "hermanas") {
      ivs = [
        { t_start: uf_time.dateToTs(1958, 3, 3), t_end: t_2007, geom: u.geom, name: "Salcedo", endonym: "Provincia de Salcedo", adm_level: 1, source: srcs.gb_dom },
        { t_start: t_2007, t_end: jh.END_TS, geom: u.geom, name: m.name, endonym: m.endonym, adm_level: 1, source: srcs.gb_dom }
      ];
    } else {
      ivs = [{ t_start: t_1935, t_end: jh.END_TS, geom: u.geom, name: m.name, endonym: m.endonym, adm_level: 1, source: srcs.gb_dom }];
    }
    await emit(`JAGUAR::DOM_ADM1_${String(u.idx).padStart(2, "0")}`, 1, ivs, true);
  }

  let dom_fixes = adm2_fixes.DOM || {};
  let t_dom_1961 = uf_time.dateToTs(1961, 1, 1);
  let sd_pre01_mask = await jh.safeUnion([dom_map["distrito nacional"].geom, dom_map["santo domingo"].geom]);
  let dn_pre01_adm2_parts = [];
  for (let i = 0; i < gb2.DOM.length; i++) {
    let u = gb2.DOM[i];
    let [nm, endo] = jh.fixAdm2Name(u.name, dom_fixes);
    let in_sd01 = false;
    if (sd_pre01_mask) {
      let rp = await GeosFramework.representativePoint(u.geom);
      if (rp && (await GeosFramework.contains(sd_pre01_mask, rp))) in_sd01 = true;
    }
    let t0_dom = t_dom_1961;
    if (in_sd01) {
      dn_pre01_adm2_parts.push(u.geom);
      t0_dom = t_2001;
    }
    await emit(
      `JAGUAR::DOM_ADM2_${String(u.idx).padStart(3, "0")}`, 2,
      [{ t_start: t0_dom, t_end: jh.END_TS, geom: u.geom, name: nm, endonym: endo, adm_level: 2, source: srcs.gb_dom }],
      true, false, true
    );
  }
  if (dn_pre01_adm2_parts.length > 0) {
    let dn_u = await jh.safeUnion(dn_pre01_adm2_parts);
    if (dn_u) {
      await emit(
        "JAGUAR::DOM_ADM2_DN_PRE01", 2,
        [{ t_start: t_dom_1961, t_end: t_2001, geom: dn_u, name: "Distrito Nacional Municipality", endonym: "Municipio del Distrito Nacional", adm_level: 2, source: srcs.gb_dom }],
        true, false, true
      );
    }
  }

  // 5D. Puerto Rico
  let pr_1899_map = tables.pr_1899_map || {};
  let t_pri_1952 = uf_time.dateToTs(1952, 7, 25);
  let pr_buckets = new Map();
  for (let i = 0; i < gb2.PRI.length; i++) {
    let u = gb2.PRI[i];
    let dept = pr_1899_map[u.norm];
    if (dept) {
      if (!pr_buckets.has(dept)) pr_buckets.set(dept, []);
      pr_buckets.get(dept).push(u.geom);
    }
    await emit(
      `JAGUAR::PRI_ADM2_${String(u.idx).padStart(2, "0")}`, 2,
      [{ t_start: uf_time.dateToTs(1898, 12, 10), t_end: t_pri_1952, geom: u.geom, name: u.name, endonym: `Municipio de ${u.name}`, adm_level: 2, source: srcs.gb_pri }],
      true, false, true
    );
    await emit(
      `JAGUAR::PRI_MUN_L1_${String(u.idx).padStart(2, "0")}`, 1,
      [{ t_start: t_pri_1952, t_end: jh.END_TS, geom: u.geom, name: u.name, endonym: `Municipio de ${u.name}`, adm_level: 1, source: srcs.gb_pri }],
      true, false, true
    );
  }
  for (let dnm of Array.from(pr_buckets.keys()).sort()) {
    let dg = await jh.safeUnion(pr_buckets.get(dnm));
    if (dg) {
      await emit(
        `JAGUAR::PRI_DEPT_${jh.normKey(dnm)}`, 1,
        [{ t_start: uf_time.dateToTs(1899, 1, 1), t_end: t_pri_1952, geom: dg, name: `Department of ${dnm}`, endonym: `Departamento de ${dnm}`, adm_level: 1, source: srcs.gb_pri }],
        true
      );
    }
  }
  let pri_adm3 = gb_extra.PRI_ADM3 || [];
  for (let i = 0; i < pri_adm3.length; i++) {
    let u = pri_adm3[i];
    await emit(
      `JAGUAR::PRI_BARRIO_${String(u.idx).padStart(3, "0")}`, 2,
      [{ t_start: t_pri_1952, t_end: jh.END_TS, geom: u.geom, name: u.name, endonym: `Barrio ${u.name}`, adm_level: 2, source: srcs.gb_pri }],
      true, false, true
    );
  }

  // 5E. Jamaica
  let t_1655_jam = uf_time.dateToTs(1655, 5, 10);
  let t_1867_jam = uf_time.dateToTs(1867, 1, 1);
  let jam_g = ISL.JAM || null;
  if (jam_g) {
    let jam_sp_parts = [
      ["W", "Western Spanish Jamaica (Oristán)", "Oristán (Jamaica)", await jh.safeClip(jam_g, GeosFramework.makeBox(-79.0, 17.0, -77.3, 19.0))],
      ["E", "Eastern Spanish Jamaica (Villa de la Vega)", "Villa de la Vega (Jamaica)", await jh.safeClip(jam_g, GeosFramework.makeBox(-77.3, 17.0, -76.0, 19.0))]
    ];
    for (let i = 0; i < jam_sp_parts.length; i++) {
      let [jk, jnm, jendo, jg] = jam_sp_parts[i];
      if (jg && (await approxKm2(jg)) >= 10.0) {
        await emit(
          `JAGUAR::JAM_SPANISH_${jk}`, 1,
          [{ t_start: uf_time.dateToTs(1515, 1, 1), t_end: t_1655_jam, geom: jg, name: jnm, endonym: jendo, adm_level: 1, source: srcs.decm_16c, state_id_override: 4191 }],
          true
        );
      }
    }
    let jam_counties = [
      ["CORNWALL", "Cornwall County", ["westmoreland", "hanover", "saint james", "trelawny", "saint elizabeth"]],
      ["MIDDLESEX", "Middlesex County", ["manchester", "clarendon", "saint ann", "saint catherine", "saint mary"]],
      ["SURREY", "Surrey County", ["saint andrew", "kingston", "portland", "saint thomas"]]
    ];
    let jam_by_n = {};
    for (let i = 0; i < gb1.JAM.length; i++) {
      let u = gb1.JAM[i];
      jam_by_n[u.norm.replace(/\bst\b/g, "saint")] = u.geom;
    }
    for (let i = 0; i < jam_counties.length; i++) {
      let [ck, cnm, pkeys] = jam_counties[i];
      let cg = await jh.safeUnion(pkeys.filter((arg0_pk) => Boolean(jam_by_n[arg0_pk])).map((arg0_pk) => jam_by_n[arg0_pk]));
      if (cg) {
        await emit(
          `JAGUAR::JAM_COUNTY_${ck}`, 1,
          [{ t_start: t_1655_jam, t_end: t_1867_jam, geom: cg, name: cnm, endonym: cnm, adm_level: 1, source: srcs.gb_jam }],
          true
        );
      }
    }
  }
  for (let i = 0; i < gb1.JAM.length; i++) {
    let u = gb1.JAM[i];
    await emit(
      `JAGUAR::JAM_COL_PARISH_${String(u.idx).padStart(2, "0")}`, 2,
      [{ t_start: t_1655_jam, t_end: t_1867_jam, geom: u.geom, name: `${u.name} Parish`, endonym: `${u.name} Parish`, adm_level: 2, source: srcs.gb_jam }],
      true
    );
    await emit(
      `JAGUAR::JAM_ADM1_${String(u.idx).padStart(2, "0")}`, 1,
      [{ t_start: t_1867_jam, t_end: jh.END_TS, geom: u.geom, name: `${u.name} Parish`, endonym: `${u.name} Parish`, adm_level: 1, source: srcs.gb_jam }],
      true
    );
  }
  let jam_adm2 = gb2.JAM || [];
  for (let i = 0; i < jam_adm2.length; i++) {
    let u = jam_adm2[i];
    await emit(
      `JAGUAR::JAM_ADM2_${String(u.idx).padStart(3, "0")}`, 2,
      [{ t_start: uf_time.dateToTs(1962, 8, 6), t_end: jh.END_TS, geom: u.geom, name: u.name, endonym: u.name, adm_level: 2, source: srcs.gb_jam }],
      true, false, true
    );
  }

  // 5F. The Bahamas
  let t_1670_bhs = uf_time.dateToTs(1670, 11, 1);
  let t_1996_bhs = uf_time.dateToTs(1996, 1, 1);
  let bhs_hist_groups = tables.bhs_hist_groups || [];
  let bhs_assigned = new Set();
  for (let i = 0; i < bhs_hist_groups.length; i++) {
    let [bk, bnm, x0, y0, x1, y1] = bhs_hist_groups[i];
    let bx = GeosFramework.makeBox(x0, y0, x1, y1);
    let parts = [];
    for (let x = 0; x < gb1.BHS.length; x++) {
      let u = gb1.BHS[x];
      if (bhs_assigned.has(u.idx)) continue;
      let rp = await GeosFramework.representativePoint(u.geom);
      if (!rp) continue;
      let rpy = rp.coordinates[1];
      if ((await GeosFramework.contains(bx, rp)) || (bk === "INAGUA" && rpy < 22.6)) {
        parts.push(u.geom);
        bhs_assigned.add(u.idx);
      }
    }
    if (parts.length > 0) {
      await emit(
        `JAGUAR::BHS_HIST_${bk}`, 1,
        [{ t_start: t_1670_bhs, t_end: t_1996_bhs, geom: await jh.safeUnion(parts), name: bnm, endonym: bnm, adm_level: 1, source: srcs.gb_bhs }],
        true, true
      );
    }
  }
  for (let i = 0; i < gb1.BHS.length; i++) {
    let u = gb1.BHS[i];
    await emit(
      `JAGUAR::BHS_ADM1_${String(u.idx).padStart(2, "0")}`, 1,
      [{ t_start: t_1996_bhs, t_end: jh.END_TS, geom: u.geom, name: u.name, endonym: u.name, adm_level: 1, source: srcs.gb_bhs }],
      true, true
    );
  }

  // 5G. Trinidad and Tobago
  let t_1797_tto = uf_time.dateToTs(1797, 2, 18);
  let t_1889 = uf_time.dateToTs(1889, 1, 1);
  let t_1990 = uf_time.dateToTs(1990, 9, 13);
  let trinidad_g = await jh.safeUnion(gb1.TTO.filter((arg0_u) => arg0_u.norm !== "tobago").map((arg0_u) => arg0_u.geom));
  let trini_splits = [
    ["N", "Northern Trinidad (Port of Spain and Arima)", GeosFramework.makeBox(-62.0, 10.35, -60.5, 11.0)],
    ["S", "Southern Trinidad (San Fernando and Mayaro)", GeosFramework.makeBox(-62.0, 9.9, -60.5, 10.35)]
  ];
  for (let i = 0; i < trini_splits.length; i++) {
    let [tk, tnm, tbx] = trini_splits[i];
    let tg = await jh.safeClip(trinidad_g, tbx);
    if (tg && (await approxKm2(tg)) >= 10.0) {
      await emit(
        `JAGUAR::TTO_COLONY_BRIT_${tk}`, 1,
        [{ t_start: t_1797_tto, t_end: t_1889, geom: tg, name: tnm, endonym: tnm, adm_level: 1, source: srcs.gb_tto }],
        true
      );
    }
  }
  let tobago_u = gb1.TTO.find((arg0_u) => arg0_u.norm === "tobago");
  if (tobago_u) {
    let tob_splits = [
      ["W", "Western Tobago (Scarborough)", GeosFramework.makeBox(-61.0, 11.0, -60.65, 11.5)],
      ["E", "Eastern Tobago (Roxborough)", GeosFramework.makeBox(-60.65, 11.0, -60.3, 11.5)]
    ];
    for (let i = 0; i < tob_splits.length; i++) {
      let [tk, tnm, tbx] = tob_splits[i];
      let tg = await jh.safeClip(tobago_u.geom, tbx);
      if (tg && (await approxKm2(tg)) >= 2.0) {
        await emit(
          `JAGUAR::TTO_TOBAGO_EARLY_${tk}`, 1,
          [{ t_start: uf_time.dateToTs(1763, 2, 10), t_end: t_1889, geom: tg, name: tnm, endonym: tnm, adm_level: 1, source: srcs.gb_tto }],
          true
        );
      }
    }
  }
  await emit(
    "JAGUAR::TTO_TRINIDAD_HIST", 1,
    [{ t_start: t_1889, t_end: t_1990, geom: trinidad_g, name: "Trinidad", endonym: "Trinidad", adm_level: 1, source: srcs.gb_tto }],
    true
  );
  for (let i = 0; i < gb1.TTO.length; i++) {
    let u = gb1.TTO[i];
    let t0 = (u.norm === "tobago") ? t_1889 : t_1990;
    await emit(
      `JAGUAR::TTO_ADM1_${String(u.idx).padStart(2, "0")}`, 1,
      [{ t_start: t0, t_end: jh.END_TS, geom: u.geom, name: u.name, endonym: u.name, adm_level: 1, source: srcs.gb_tto }],
      true
    );
  }

  // 5H. Lesser Antilles
  let lesser_adm1_specs = [
    ["BRB", uf_time.dateToTs(1645, 1, 1), (arg0_n) => `${arg0_n} Parish`],
    ["ATG", uf_time.dateToTs(1860, 1, 1), (arg0_n) => (arg0_n === "Barbuda" || arg0_n === "Redonda") ? arg0_n : `${arg0_n} Parish`],
    ["DMA", uf_time.dateToTs(1763, 2, 10), (arg0_n) => `${arg0_n} Parish`],
    ["GRD", uf_time.dateToTs(1763, 2, 10), (arg0_n) => (arg0_n.indexOf("Grenadine") !== -1) ? "Carriacou and Petite Martinique" : `${arg0_n} Parish`],
    ["KNA", uf_time.dateToTs(1883, 1, 1), (arg0_n) => `${arg0_n} Parish`],
    ["LCA", uf_time.dateToTs(1814, 5, 30), (arg0_n) => (arg0_n === "Anse la Raya") ? "Anse la Raye Quarter" : `${arg0_n} Quarter`],
    ["VCT", uf_time.dateToTs(1763, 2, 10), (arg0_n) => (arg0_n === "Grenadines") ? "Grenadines Parish" : `${arg0_n} Parish`]
  ];
  for (let i = 0; i < lesser_adm1_specs.length; i++) {
    let [iso, t0, fmt_fn] = lesser_adm1_specs[i];
    let rows = gb1[iso] || [];
    for (let x = 0; x < rows.length; x++) {
      let u = rows[x];
      let clean_nm = fmt_fn(u.name);
      let u_t0 = (iso === "ATG" && u.norm === "redonda") ? uf_time.dateToTs(1872, 3, 26) : t0;
      await emit(
        `JAGUAR::${iso}_ADM1_${String(u.idx).padStart(2, "0")}`, 1,
        [{ t_start: u_t0, t_end: jh.END_TS, geom: u.geom, name: clean_nm, endonym: clean_nm, adm_level: 1, source: srcs.gb_lesser }],
        true, iso === "ATG" && u.norm === "redonda"
      );
    }
  }

  // 5I. US Virgin Islands, French Antilles, Dutch Antilles
  let t_1917_vi = uf_time.dateToTs(1917, 3, 31);
  if (ISL.VIR_STX) {
    await emit(
      "JAGUAR::VIR_STX", 1,
      [
        { t_start: uf_time.dateToTs(1733, 6, 15), t_end: t_1917_vi, geom: ISL.VIR_STX, name: "Saint Croix", endonym: "Sankt Croix", adm_level: 1, source: srcs.gb_adm0 },
        { t_start: t_1917_vi, t_end: jh.END_TS, geom: ISL.VIR_STX, name: "Saint Croix", endonym: "Saint Croix", adm_level: 1, source: srcs.gb_adm0 }
      ],
      true
    );
  }
  if (ISL.VIR_STT_STJ) {
    await emit(
      "JAGUAR::VIR_STT_STJ", 1,
      [
        { t_start: uf_time.dateToTs(1694, 1, 1), t_end: t_1917_vi, geom: ISL.VIR_STT_STJ, name: "Saint Thomas and Saint John", endonym: "Sankt Thomas og Sankt Jan", adm_level: 1, source: srcs.gb_adm0 },
        { t_start: t_1917_vi, t_end: jh.END_TS, geom: ISL.VIR_STT_STJ, name: "Saint Thomas and Saint John", endonym: "Saint Thomas and Saint John", adm_level: 1, source: srcs.gb_adm0 }
      ],
      true
    );
  }

  let t_1946 = uf_time.dateToTs(1946, 3, 19);
  let t_2007_fr = uf_time.dateToTs(2007, 2, 22);
  let glp_communes = gb_extra.GLP_ADM4 || [];
  if (ISL.GLP) {
    await emit(
      "JAGUAR::FR_GLP", 1,
      [{ t_start: uf_time.dateToTs(1675, 1, 1), t_end: t_1946, geom: ISL.GLP, name: "Guadeloupe", endonym: "Guadeloupe", adm_level: 1, source: srcs.gb_adm0 }],
      true
    );
    if (glp_communes.length > 0) {
      let glp_bt_names = new Set([
        "baie mahault", "baillif", "basse terre", "bouillante", "capesterre belle eau",
        "deshaies", "gourbeyre", "goyave", "lamentin", "petit bourg", "pointe noire",
        "saint claude", "sainte rose", "terre de bas", "terre de haut", "trois rivieres",
        "vieux habitants", "vieux fort"
      ]);
      let glp_bt = glp_communes.filter((arg0_u) => glp_bt_names.has(arg0_u.norm)).map((arg0_u) => arg0_u.geom);
      let glp_ptp = glp_communes.filter((arg0_u) => !glp_bt_names.has(arg0_u.norm)).map((arg0_u) => arg0_u.geom);
      let glp_arrs = [
        ["BT", "Basse-Terre Arrondissement", "Arrondissement de Basse-Terre", glp_bt],
        ["GT", "Pointe-à-Pitre Arrondissement", "Arrondissement de Pointe-à-Pitre", glp_ptp]
      ];
      for (let i = 0; i < glp_arrs.length; i++) {
        let [gk, gnm, gendo, gparts] = glp_arrs[i];
        let gg = await jh.safeUnion(gparts);
        if (gg && (await approxKm2(gg)) >= 5.0) {
          await emit(
            `JAGUAR::FR_GLP_${gk}`, 1,
            [{ t_start: t_1946, t_end: jh.END_TS, geom: gg, name: gnm, endonym: gendo, adm_level: 1, source: srcs.gb_fr_dom, state_id_override: 7316 }],
            true
          );
        }
      }
      for (let i = 0; i < glp_communes.length; i++) {
        let u = glp_communes[i];
        await emit(
          `JAGUAR::GLP_ADM2_${String(u.idx).padStart(2, "0")}`, 2,
          [{ t_start: t_1946, t_end: jh.END_TS, geom: u.geom, name: u.name, endonym: u.name, adm_level: 2, source: srcs.gb_fr_dom, state_id_override: 7316 }],
          true, false, true
        );
      }
    }
  }
  let mtq_arr = gb_extra.MTQ_ADM3 || [];
  let mtq_communes = gb_extra.MTQ_ADM4 || [];
  if (ISL.MTQ) {
    await emit(
      "JAGUAR::FR_MTQ", 1,
      [{ t_start: uf_time.dateToTs(1675, 1, 1), t_end: t_1946, geom: ISL.MTQ, name: "Martinique", endonym: "Martinique", adm_level: 1, source: srcs.gb_adm0 }],
      true
    );
    for (let i = 0; i < mtq_arr.length; i++) {
      let u = mtq_arr[i];
      await emit(
        `JAGUAR::FR_MTQ_${String(u.idx).padStart(2, "0")}`, 1,
        [{ t_start: t_1946, t_end: jh.END_TS, geom: u.geom, name: `${u.name} Arrondissement`, endonym: `Arrondissement de ${u.name}`, adm_level: 1, source: srcs.gb_fr_dom, state_id_override: 7314 }],
        true
      );
    }
    for (let i = 0; i < mtq_communes.length; i++) {
      let u = mtq_communes[i];
      await emit(
        `JAGUAR::MTQ_ADM2_${String(u.idx).padStart(2, "0")}`, 2,
        [{ t_start: t_1946, t_end: jh.END_TS, geom: u.geom, name: u.name, endonym: u.name, adm_level: 2, source: srcs.gb_fr_dom, state_id_override: 7314 }],
        true, false, true
      );
    }
  }
  if (ISL.BLM) {
    await emit(
      "JAGUAR::FR_BLM", 1,
      [{ t_start: t_1946, t_end: t_2007_fr, geom: ISL.BLM, name: "Saint Barthélemy", endonym: "Saint-Barthélemy", adm_level: 1, source: srcs.gb_adm0 }],
      true
    );
  }
  if (ISL.MAF) {
    await emit(
      "JAGUAR::FR_MAF", 1,
      [{ t_start: t_1946, t_end: t_2007_fr, geom: ISL.MAF, name: "Saint Martin", endonym: "Saint-Martin", adm_level: 1, source: srcs.gb_adm0 }],
      true
    );
  }

  let t_1648 = uf_time.dateToTs(1648, 1, 30);
  let t_1954 = uf_time.dateToTs(1954, 12, 15);
  let t_1986 = uf_time.dateToTs(1986, 1, 1);
  let t_2010 = uf_time.dateToTs(2010, 10, 10);
  if (ISL.ABW) {
    let abw_splits = [
      ["W", "Oranjestad and Noord (Western Aruba)", "Oranjestad en Noord (West-Aruba)", GeosFramework.makeBox(-70.2, 12.4, -69.96, 12.7)],
      ["E", "San Nicolas and Santa Cruz (Eastern Aruba)", "San Nicolas en Santa Cruz (Oost-Aruba)", GeosFramework.makeBox(-69.96, 12.3, -69.7, 12.7)]
    ];
    for (let i = 0; i < abw_splits.length; i++) {
      let [ak, anm, aendo, abx] = abw_splits[i];
      let ag = await jh.safeClip(ISL.ABW, abx);
      if (ag && (await approxKm2(ag)) >= 2.0) {
        await emit(
          `JAGUAR::NL_ABW_HIST_${ak}`, 1,
          [{ t_start: t_1648, t_end: t_1954, geom: ag, name: anm, endonym: aendo, adm_level: 1, source: srcs.gb_adm0 }],
          true, true
        );
      }
    }
  }
  if (ISL.CUW) {
    let cuw_splits = [
      ["W", "Bandabou (Western Curaçao)", "Bandabou (West-Curaçao)", GeosFramework.makeBox(-69.3, 12.0, -68.93, 12.5)],
      ["E", "Willemstad and Bandariba (Eastern Curaçao)", "Willemstad en Bandariba (Oost-Curaçao)", GeosFramework.makeBox(-68.93, 11.9, -68.6, 12.4)]
    ];
    for (let i = 0; i < cuw_splits.length; i++) {
      let [ck, cnm, cendo, cbx] = cuw_splits[i];
      let cg = await jh.safeClip(ISL.CUW, cbx);
      if (cg && (await approxKm2(cg)) >= 2.0) {
        await emit(
          `JAGUAR::NL_CUW_HIST_${ck}`, 1,
          [{ t_start: t_1648, t_end: t_1954, geom: cg, name: cnm, endonym: cendo, adm_level: 1, source: srcs.gb_adm0 }],
          true, true
        );
      }
    }
  }
  let dutch_islands = [
    ["ABW", ISL.ABW, "Aruba", "Aruba", t_1954, t_1986],
    ["CUW", ISL.CUW, "Curaçao", "Curaçao", t_1954, t_2010],
    ["BON", ISL.BES_BON, "Bonaire", "Bonaire", t_1648, t_2010],
    ["SXM", ISL.SXM, "Sint Maarten", "Sint Maarten", t_1648, t_2010],
    ["SSS", ISL.BES_SSS, "Sint Eustatius and Saba", "Sint Eustatius en Saba", t_1648, t_2010]
  ];
  for (let i = 0; i < dutch_islands.length; i++) {
    let [dk, dg, dnm, dendo, dstart, dend] = dutch_islands[i];
    if (dg) {
      await emit(
        `JAGUAR::NL_${dk}`, 1,
        [{ t_start: dstart, t_end: dend, geom: dg, name: dnm, endonym: dendo, adm_level: 1, source: srcs.gb_adm0 }],
        true, true
      );
    }
  }

  // 5J. UK Caribbean Overseas Territories
  let uk_island_splits = [
    ["CYM", 1670, 7, 18, "Grand Cayman", "Sister Islands (Cayman Brac and Little Cayman)", GeosFramework.makeBox(-82.0, 19.0, -80.5, 20.0), GeosFramework.makeBox(-80.5, 19.0, -79.5, 20.0)],
    ["TCA", 1799, 1, 1, "Caicos Islands", "Turks Islands", GeosFramework.makeBox(-72.8, 21.0, -71.35, 22.2), GeosFramework.makeBox(-71.35, 21.0, -70.8, 22.2)],
    ["VGB", 1672, 1, 1, "Tortola and Jost Van Dyke", "Virgin Gorda and Anegada", GeosFramework.makeBox(-65.0, 18.2, -64.56, 18.8), GeosFramework.makeBox(-64.56, 18.2, -64.1, 18.9)],
    ["AIA", 1650, 1, 1, "Western Anguilla (West End–The Valley)", "Eastern Anguilla (East End–Island Harbour)", GeosFramework.makeBox(-63.5, 18.0, -63.06, 18.4), GeosFramework.makeBox(-63.06, 18.0, -62.8, 18.4)],
    ["MSR", 1633, 1, 1, "Saint Anthony and Saint Georges Parishes", "Saint Peter Parish", GeosFramework.makeBox(-62.3, 16.6, -62.0, 16.74), GeosFramework.makeBox(-62.3, 16.74, -62.0, 16.85)]
  ];
  for (let i = 0; i < uk_island_splits.length; i++) {
    let [u_iso, u_y, u_m, u_d, nm_a, nm_b, bx_a, bx_b] = uk_island_splits[i];
    let ug = ISL[u_iso];
    if (!ug) continue;
    let ga = await jh.safeClip(ug, bx_a);
    let gb_p = await jh.safeClip(ug, bx_b);
    let t0_u = uf_time.dateToTs(u_y, u_m, u_d);
    let pairs = [["A", nm_a, ga], ["B", nm_b, gb_p]];
    for (let x = 0; x < pairs.length; x++) {
      let [sk, snm, sg] = pairs[x];
      if (sg && (await approxKm2(sg)) >= 1.0) {
        await emit(
          `JAGUAR::UK_${u_iso}_${sk}`, 1,
          [{ t_start: t0_u, t_end: jh.END_TS, geom: sg, name: snm, endonym: snm, adm_level: 1, source: srcs.gb_adm0 }],
          true, true
        );
      }
    }
  }
}

module.exports = {
  buildCaribbean: buildCaribbean
};
