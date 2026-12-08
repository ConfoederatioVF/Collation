//Import libraries
let lib = require("../region_extractor_lib.js");
let jh = require("./jag_helpers.js");

let approxKm2 = lib.approxKm2;
let GeosFramework = lib.GeosFramework;
let uf_time = lib.uf_time;

/**
 * Builds JAGUAR Section 3 (Mexico 1821-2026) and Section 4 (Central America 1821-2026) entities.
 * @alias jaguar.jag_mex_ca.buildMexicoAndCa
 * @param {Object} arg0_ctx
 * @returns {Promise<void>}
 */
async function buildMexicoAndCa (arg0_ctx) {
  //Convert from parameters
  let ctx = arg0_ctx;

  //Declare local instance variables.
  let adm2_fixes = ctx.meta.adm2_fixes || {};
  let C = ctx.data.countries;
  let data = ctx.data;
  let emit = ctx.emit;
  let gb1 = data.gb_adm1;
  let gb2 = data.gb_adm2;
  let meta = ctx.meta;
  let srcs = meta.sources;

  // 3. MEXICO POST-INDEPENDENCE (1821-2026): ADM1 + ADM2
  let mx_meta = meta.mex_state_names;
  let mx36_meta = meta.mex_1836_depts;

  // 3A. 1821-1836 Bexar 1824
  for (let idx = 0; idx < data.bexar_1824.length; idx++) {
    let b = data.bexar_1824[idx];
    let m = mx_meta[b.name] || { name: b.name, endonym: b.name };
    await emit(
      `JAGUAR::MX1824_${String(idx).padStart(2, "0")}`, 1,
      [{ t_start: uf_time.dateToTs(1821, 9, 27), t_end: uf_time.dateToTs(1836, 12, 30), geom: b.geom, name: m.name, endonym: m.endonym, adm_level: 1, source: srcs.bexar_1824 }]
    );
  }

  // 3B. 1836-1846 Centralist Republic Departments
  let kctcs_disp = (data.kctcs_1836 && data.kctcs_1836["Disputed Territory"]) || null;
  for (let i = 0; i < data.mexico_1836.length; i++) {
    let f = data.mexico_1836[i];
    let m = mx36_meta[f.name] || { name: f.name, endonym: f.name };
    let is_disp = kctcs_disp && (await GeosFramework.intersects(f.geom, kctcs_disp));
    let src_36 = is_disp ? `${srcs.mexico_1836_svg}; ${srcs.kctcs_1836}` : srcs.mexico_1836_svg;
    await emit(
      `JAGUAR::MX1836_${String(f.id).padStart(2, "0")}`, 1,
      [{ t_start: uf_time.dateToTs(1836, 12, 30), t_end: uf_time.dateToTs(1846, 8, 22), geom: f.geom, name: m.name, endonym: m.endonym, adm_level: 1, source: src_36 }]
    );
  }

  // 3C. 1846-1920 Lurtz 1900 States
  let lurtz_by_norm = {};
  for (let i = 0; i < data.lurtz_states.length; i++) lurtz_by_norm[data.lurtz_states[i].norm] = data.lurtz_states[i];
  let qroo_1902 = data.ohm_special.quintana_roo_1902 || null;
  let t_1914_rev = uf_time.dateToTs(1914, 9, 1);
  let t_1920_mex = uf_time.dateToTs(1920, 7, 22);
  let lurtz_regimes = [
    [uf_time.dateToTs(1846, 8, 22), uf_time.dateToTs(1849, 10, 27), "pre_gue", null],
    [uf_time.dateToTs(1849, 10, 27), uf_time.dateToTs(1856, 2, 19), "with_gue", null],
    [uf_time.dateToTs(1856, 2, 19), uf_time.dateToTs(1858, 5, 3), "nl_coa", null],
    [uf_time.dateToTs(1858, 5, 3), uf_time.dateToTs(1864, 2, 26), "nl_coa_cam", null],
    [uf_time.dateToTs(1864, 2, 26), uf_time.dateToTs(1869, 1, 16), "split_coa", null],
    [uf_time.dateToTs(1869, 1, 16), uf_time.dateToTs(1884, 12, 12), "with_hid_mor", null],
    [uf_time.dateToTs(1884, 12, 12), uf_time.dateToTs(1902, 11, 24), "with_tepic", null],
    [uf_time.dateToTs(1902, 11, 24), t_1914_rev, "with_qroo", null],
    [t_1914_rev, uf_time.dateToTs(1917, 2, 5), "with_qroo", 6577],
    [uf_time.dateToTs(1917, 2, 5), t_1920_mex, "post_1917", 6577]
  ];

  for (let i = 0; i < data.lurtz_states.length; i++) {
    let u = data.lurtz_states[i];
    let unorm = u.norm;
    let ivs = [];
    for (let x = 0; x < lurtz_regimes.length; x++) {
      let [t0, t1, rtag, sid_ov] = lurtz_regimes[x];
      if (unorm === "guerrero" && rtag === "pre_gue") continue;
      if (unorm === "coahuila" && (rtag === "nl_coa" || rtag === "nl_coa_cam")) continue;
      if (unorm === "campeche" && (rtag === "pre_gue" || rtag === "with_gue" || rtag === "nl_coa")) continue;
      if ((unorm === "hidalgo" || unorm === "morelos") && (rtag === "pre_gue" || rtag === "with_gue" || rtag === "nl_coa" || rtag === "nl_coa_cam" || rtag === "split_coa")) continue;
      if (unorm === "territorio de tepic" && rtag !== "with_tepic" && rtag !== "with_qroo" && rtag !== "post_1917") continue;

      let g = u.geom;
      let nm_raw = u.name;
      if (unorm === "jalisco" && rtag !== "with_tepic" && rtag !== "with_qroo" && rtag !== "post_1917") {
        g = await jh.safeUnion([g, lurtz_by_norm["territorio de tepic"].geom]);
      } else if (unorm === "territorio de tepic" && rtag === "post_1917") {
        nm_raw = "Nayarit";
      } else if (unorm === "yucatan") {
        if (rtag === "pre_gue" || rtag === "with_gue" || rtag === "nl_coa") {
          g = await jh.safeUnion([g, lurtz_by_norm.campeche.geom]);
        }
        if ((rtag === "with_qroo" || rtag === "post_1917") && qroo_1902) {
          g = await jh.safeDiff(g, qroo_1902);
        }
      } else if (unorm === "mexico") {
        let parts = [g];
        if (rtag === "pre_gue") parts.push(lurtz_by_norm.guerrero.geom);
        if (rtag === "pre_gue" || rtag === "with_gue" || rtag === "nl_coa" || rtag === "nl_coa_cam" || rtag === "split_coa") {
          parts.push(lurtz_by_norm.hidalgo.geom, lurtz_by_norm.morelos.geom);
        }
        g = await jh.safeUnion(parts);
      } else if (unorm === "nuevo leon" && (rtag === "nl_coa" || rtag === "nl_coa_cam")) {
        g = await jh.safeUnion([g, lurtz_by_norm.coahuila.geom]);
        nm_raw = "Nuevo León y Coahuila";
      } else if (unorm === "baja california") {
        nm_raw = "Territorio de Baja California";
      }
      let m = mx_meta[nm_raw] || { name: nm_raw, endonym: nm_raw };
      let src_str = (unorm === "yucatan" && (rtag === "with_qroo" || rtag === "post_1917")) ? `${srcs.lurtz_1900}; ${srcs.ohm}` : srcs.lurtz_1900;
      let iv_rec = { t_start: t0, t_end: t1, geom: g, name: m.name, endonym: m.endonym, adm_level: 1, source: src_str };
      if (sid_ov !== null && sid_ov !== undefined) iv_rec.state_id_override = sid_ov;
      ivs.push(iv_rec);
    }
    if (ivs.length > 0) await emit(`JAGUAR::MX19C_${unorm.replace(/ /g, "_")}`, 1, ivs);
  }

  if (qroo_1902) {
    await emit(
      "JAGUAR::MX19C_quintana_roo", 1,
      [
        { t_start: uf_time.dateToTs(1902, 11, 24), t_end: t_1914_rev, geom: qroo_1902, name: "Territory of Quintana Roo", endonym: "Territorio de Quintana Roo", adm_level: 1, source: srcs.ohm },
        { t_start: t_1914_rev, t_end: t_1920_mex, geom: qroo_1902, name: "Territory of Quintana Roo", endonym: "Territorio de Quintana Roo", adm_level: 1, source: srcs.ohm, state_id_override: 6577 }
      ]
    );
  }

  // 3D. 1884-1920 Lurtz 1900 Districts
  let lurtz_fixes = adm2_fixes.LURTZ || {};
  for (let idx = 0; idx < data.lurtz_districts.length; idx++) {
    let d = data.lurtz_districts[idx];
    let [d_nm, d_endo] = jh.fixAdm2Name(d.district, lurtz_fixes);
    let is_col_med = (d.district === "Medellín" && jh.normKey(d.state || "") === "colima");
    if (is_col_med) {
      d_nm = "Medellín (Colima)";
      d_endo = "Medellín";
    }
    if (d.district === "Monclova" && jh.normKey(d.state || "") === "coahuila") {
      let sub_boxes = [
        ["W", "Sierra Mojada and Ocampo", "Sierra Mojada y Ocampo", GeosFramework.makeBox(-106.0, 25.0, -102.3, 30.0)],
        ["C", "Cuatro Ciénegas and San Buenaventura", "Cuatro Ciénegas y San Buenaventura", GeosFramework.makeBox(-102.3, 25.0, -101.35, 30.0)],
        ["E", "Monclova and Sabinas", "Monclova y Sabinas", GeosFramework.makeBox(-101.35, 25.0, -98.0, 30.0)]
      ];
      for (let x = 0; x < sub_boxes.length; x++) {
        let [sk, snm, sendo, sbx] = sub_boxes[x];
        let sg = await jh.safeClip(d.geom, sbx);
        if (sg && (await approxKm2(sg)) >= 20.0) {
          await emit(
            `JAGUAR::MX1900D_${String(idx).padStart(3, "0")}_${sk}`, 2,
            [
              { t_start: uf_time.dateToTs(1884, 12, 12), t_end: t_1914_rev, geom: sg, name: snm, endonym: sendo, adm_level: 2, source: srcs.lurtz_1900 },
              { t_start: t_1914_rev, t_end: t_1920_mex, geom: sg, name: snm, endonym: sendo, adm_level: 2, source: srcs.lurtz_1900, state_id_override: 6577 }
            ],
            false, false, true
          );
        }
      }
      continue;
    }
    await emit(
      `JAGUAR::MX1900D_${String(idx).padStart(3, "0")}`, 2,
      [
        { t_start: uf_time.dateToTs(1884, 12, 12), t_end: t_1914_rev, geom: d.geom, name: d_nm, endonym: d_endo, adm_level: 2, source: srcs.lurtz_1900 },
        { t_start: t_1914_rev, t_end: t_1920_mex, geom: d.geom, name: d_nm, endonym: d_endo, adm_level: 2, source: srcs.lurtz_1900, state_id_override: 6577 }
      ],
      false, is_col_med, true
    );
  }

  // 3E. 1920-2026 Modern Mexico ADM1/ADM2 + Oaxaca ADM3 & 30 Distritos
  let oax_u = gb1.MEX.find((arg0_u) => arg0_u.norm === "oaxaca");
  let oax_adm1_geom = oax_u ? oax_u.geom : null;
  let oax_bounds = oax_adm1_geom ? GeosFramework.bounds(oax_adm1_geom) : null;
  let oax_lurtz_dists = data.lurtz_districts
    .filter((arg0_d) => jh.normKey(arg0_d.state || "") === "oaxaca")
    .map((arg0_d) => [arg0_d.district, arg0_d.geom]);
  let oax_ltree = oax_lurtz_dists.length > 0
    ? GeosFramework.buildSpatialIndex(oax_lurtz_dists.map((arg0_pair) => GeosFramework.bounds(arg0_pair[1]) || [0, 0, 0, 0]))
    : null;

  let toNormSet = (arg0_arr) => new Set(arg0_arr.map((arg0_s) => jh.normKey(arg0_s)));
  let oax_mixe = toNormSet([
    "Asunción Cacalotepec", "Mixistlán de la Reforma", "Mixistlán de Madero", "San Juan Cotzocón",
    "San Juan Juquila Mixes", "San Juan Mazatlán", "San Lucas Camotlán", "San Miguel Quetzaltepec",
    "San Pedro Ocotepec", "San Pedro y San Pablo Ayutla", "Santa María Alotepec", "Santa María Tepantlali",
    "Santa María Tlahuitoltepec", "Santiago Atitlán", "Santiago Ixcuintepec", "Santiago Zacatepec",
    "Santo Domingo Tepuxtepec", "Tamazulápam del Espíritu Santo", "Totontepec Villa de Morelos"
  ]);
  let oax_putla = toNormSet([
    "Constancia del Rosario", "Mesones Hidalgo", "Putla Villa de Guerrero", "La Reforma",
    "San Andrés Cabecera Nueva", "San Pedro Amuzgos", "Santa Cruz Itundujia",
    "Santa Lucía Monteverde", "Santa María Ipalapa", "Santa María Zacatepec"
  ]);
  let oax_sola = toNormSet([
    "San Francisco Cahuacuá", "San Francisco Sola", "San Ildefonso Sola", "San Jacinto Tlacotepec",
    "San Lorenzo Texmelúcan", "San Mateo Yucutindoo", "San Vicente Lachixío", "Santa Cruz Zenzontepec",
    "Santa María Lachixío", "Santa María Sola", "Santa María Zaniza", "Santiago Amoltepec",
    "Santiago Minas", "Santiago Textitlán", "Santo Domingo Teojomulco", "Villa Sola de Vega"
  ]);
  let oax_zaa = toNormSet([
    "San Antonio Huitepec", "San Miguel Peras", "San Pablo Cuatro Venados",
    "Santa Inés del Monte", "Trinidad Zaachila", "Villa de Zaachila"
  ]);

  for (let i = 0; i < gb1.MEX.length; i++) {
    let u = gb1.MEX[i];
    let unm = u.name;
    let base_m = mx_meta[unm] || { name: unm, endonym: unm };
    let ivs = null;
    if (unm === "Distrito Federal") {
      ivs = [
        { t_start: t_1920_mex, t_end: uf_time.dateToTs(2016, 1, 29), geom: u.geom, name: "Federal District", endonym: "Distrito Federal", adm_level: 1, source: srcs.gb_mex },
        { t_start: uf_time.dateToTs(2016, 1, 29), t_end: jh.END_TS, geom: u.geom, name: "Mexico City", endonym: "Ciudad de México", adm_level: 1, source: srcs.gb_mex }
      ];
    } else if (unm === "Baja California") {
      ivs = [
        { t_start: t_1920_mex, t_end: uf_time.dateToTs(1952, 1, 16), geom: u.geom, name: "Northern Territory of Baja California", endonym: "Territorio Norte de Baja California", adm_level: 1, source: srcs.gb_mex },
        { t_start: uf_time.dateToTs(1952, 1, 16), t_end: jh.END_TS, geom: u.geom, name: "Baja California", endonym: "Baja California", adm_level: 1, source: srcs.gb_mex }
      ];
    } else if (unm === "Baja California Sur") {
      ivs = [
        { t_start: t_1920_mex, t_end: uf_time.dateToTs(1974, 10, 8), geom: u.geom, name: "Southern Territory of Baja California", endonym: "Territorio Sur de Baja California", adm_level: 1, source: srcs.gb_mex },
        { t_start: uf_time.dateToTs(1974, 10, 8), t_end: jh.END_TS, geom: u.geom, name: "Baja California Sur", endonym: "Baja California Sur", adm_level: 1, source: srcs.gb_mex }
      ];
    } else if (unm === "Quintana Roo") {
      ivs = [
        { t_start: t_1920_mex, t_end: uf_time.dateToTs(1974, 10, 8), geom: u.geom, name: "Territory of Quintana Roo", endonym: "Territorio de Quintana Roo", adm_level: 1, source: srcs.gb_mex },
        { t_start: uf_time.dateToTs(1974, 10, 8), t_end: jh.END_TS, geom: u.geom, name: "Quintana Roo", endonym: "Quintana Roo", adm_level: 1, source: srcs.gb_mex }
      ];
    } else {
      ivs = [{ t_start: t_1920_mex, t_end: jh.END_TS, geom: u.geom, name: base_m.name, endonym: base_m.endonym, adm_level: 1, source: srcs.gb_mex }];
    }
    await emit(`JAGUAR::MEX_ADM1_${String(u.idx).padStart(2, "0")}`, 1, ivs);
  }

  let mex_fixes = adm2_fixes.MEX || {};
  let oax_dist_buckets = new Map();
  for (let i = 0; i < gb2.MEX.length; i++) {
    let u = gb2.MEX[i];
    let raw_nm = u.name;
    let [nm, endo] = jh.fixAdm2Name(raw_nm, mex_fixes);
    if (nm === raw_nm && /-Dto\.\s*\d+/.test(nm)) {
      nm = nm.replace(/\s*-Dto\.\s*\d+\s*-?\s*$/, "").trim();
      endo = nm;
    }
    let is_oax_mun = false;
    let rp_cached = null;
    if (oax_adm1_geom && oax_bounds) {
      let ub = GeosFramework.bounds(u.geom);
      if (ub && !(ub[2] < oax_bounds[0] || ub[0] > oax_bounds[2] || ub[3] < oax_bounds[1] || ub[1] > oax_bounds[3])) {
        rp_cached = await GeosFramework.representativePoint(u.geom);
        if (rp_cached && (await GeosFramework.contains(oax_adm1_geom, rp_cached))) is_oax_mun = true;
      }
    }
    if (is_oax_mun) {
      await emit(
        `JAGUAR::OAX_ADM3_${String(u.idx).padStart(4, "0")}`, 3,
        [{ t_start: t_1920_mex, t_end: jh.END_TS, geom: u.geom, name: nm, endonym: endo, adm_level: 3, source: srcs.gb_mex }],
        false, false, true
      );
      let nk_m = jh.normKey(raw_nm.replace(/\s*-Dto\.\s*\d+\s*-?\s*$/, ""));
      let d_nm = "Centro";
      if (oax_mixe.has(nk_m)) {
        d_nm = "Mixe";
      } else if (oax_putla.has(nk_m)) {
        d_nm = "Putla";
      } else if (oax_sola.has(nk_m)) {
        d_nm = "Sola de Vega";
      } else if (oax_zaa.has(nk_m)) {
        d_nm = "Zaachila";
      } else if (oax_ltree) {
        let rp = rp_cached || (await GeosFramework.representativePoint(u.geom));
        let hits = oax_ltree.search(rp.coordinates[0], rp.coordinates[1], rp.coordinates[0], rp.coordinates[1]);
        let found_d = null;
        for (let hi = 0; hi < hits.length; hi++) {
          let pair = oax_lurtz_dists[Number(hits[hi])];
          if (await GeosFramework.contains(pair[1], rp)) {
            found_d = pair[0];
            break;
          }
        }
        if (!found_d) {
          let best_d = Infinity;
          for (let x = 0; x < oax_lurtz_dists.length; x++) {
            let d = await GeosFramework.distance(rp, oax_lurtz_dists[x][1]);
            if (d < best_d) {
              best_d = d;
              found_d = oax_lurtz_dists[x][0];
            }
          }
        }
        d_nm = found_d || "Centro";
      }
      if (!oax_dist_buckets.has(d_nm)) oax_dist_buckets.set(d_nm, []);
      oax_dist_buckets.get(d_nm).push(u.geom);
    } else {
      await emit(
        `JAGUAR::MEX_ADM2_${String(u.idx).padStart(4, "0")}`, 2,
        [{ t_start: t_1920_mex, t_end: jh.END_TS, geom: u.geom, name: nm, endonym: endo, adm_level: 2, source: srcs.gb_mex }],
        false, false, true
      );
    }
  }

  let d_idx = 0;
  for (let d_nm of Array.from(oax_dist_buckets.keys()).sort()) {
    d_idx += 1;
    let dg = await jh.safeUnion(oax_dist_buckets.get(d_nm));
    if (dg && (await approxKm2(dg)) >= 5.0) {
      await emit(
        `JAGUAR::OAX_DTO_${String(d_idx).padStart(2, "0")}`, 2,
        [{ t_start: t_1920_mex, t_end: jh.END_TS, geom: dg, name: `${d_nm} District (Oaxaca)`, endonym: `Distrito de ${d_nm}`, adm_level: 2, source: srcs.oaxaca_30_distritos }],
        false, false, true
      );
    }
  }

  // 4. CENTRAL AMERICA POST-INDEPENDENCE (1821-2026)
  let mosq_g = await jh.safeClip(data.ohm_special.mosquito_kingdom || null, await jh.safeUnion([C.Honduras, C.Nicaragua]));
  let los_altos_g = await jh.safeClip(data.ohm_special.los_altos_1838 || null, C.Guatemala);
  let t_1821 = uf_time.dateToTs(1821, 9, 15);
  let t_1850 = uf_time.dateToTs(1850, 1, 1);

  let ca_early = [
    ["CA_GTM", "State of Guatemala", "Estado de Guatemala", C.Guatemala, false],
    ["CA_SLV", "State of El Salvador", "Estado de El Salvador", C["El Salvador"], false],
    ["CA_HND", "State of Honduras", "Estado de Honduras", await jh.safeDiff(C.Honduras, mosq_g), false],
    ["CA_NIC", "State of Nicaragua", "Estado de Nicaragua", await jh.safeDiff(C.Nicaragua, mosq_g), false],
    ["CA_CRI", "State of Costa Rica", "Estado de Costa Rica", C["Costa Rica"], false],
    ["CA_PAN", "Department of the Isthmus (Panama)", "Departamento del Istmo (Panamá)", C.Panama, false]
  ];
  for (let i = 0; i < ca_early.length; i++) {
    let [code, nm, endo, g, is_isl] = ca_early[i];
    if (!g) continue;
    let ivs = null;
    if (code === "CA_GTM" && los_altos_g) {
      ivs = [
        { t_start: t_1821, t_end: uf_time.dateToTs(1838, 2, 2), geom: g, name: nm, endonym: endo, adm_level: 1, source: srcs.ohm },
        { t_start: uf_time.dateToTs(1838, 2, 2), t_end: uf_time.dateToTs(1840, 1, 27), geom: await jh.safeDiff(g, los_altos_g), name: nm, endonym: endo, adm_level: 1, source: srcs.ohm },
        { t_start: uf_time.dateToTs(1840, 1, 27), t_end: t_1850, geom: g, name: nm, endonym: endo, adm_level: 1, source: srcs.ohm }
      ];
    } else {
      ivs = [{ t_start: t_1821, t_end: t_1850, geom: g, name: nm, endonym: endo, adm_level: 1, source: srcs.ohm }];
    }
    await emit(`JAGUAR::${code}_EARLY`, 1, ivs, is_isl);
  }
  if (los_altos_g) {
    await emit(
      "JAGUAR::CA_LOS_ALTOS", 1,
      [{ t_start: uf_time.dateToTs(1838, 2, 2), t_end: uf_time.dateToTs(1840, 1, 27), geom: los_altos_g, name: "State of Los Altos", endonym: "Estado de Los Altos", adm_level: 1, source: srcs.ohm }]
    );
  }
  if (mosq_g) {
    await emit(
      "JAGUAR::CA_MOSQUITIA", 1,
      [{ t_start: uf_time.dateToTs(1740, 1, 1), t_end: uf_time.dateToTs(1860, 1, 28), geom: mosq_g, name: "Mosquito Kingdom", endonym: "Moskitia", adm_level: 1, source: srcs.ohm }]
    );
  }

  // 4B. Modern Central America ADM1
  let gtm_map = {};
  for (let i = 0; i < gb1.GTM.length; i++) gtm_map[gb1.GTM[i].norm] = gb1.GTM[i];
  let t_ep = uf_time.dateToTs(1908, 4, 13);
  for (let i = 0; i < gb1.GTM.length; i++) {
    let u = gb1.GTM[i];
    let ivs = null;
    if (u.norm === "el progreso") {
      ivs = [{ t_start: t_ep, t_end: jh.END_TS, geom: u.geom, name: u.name, endonym: `Departamento de ${u.name}`, adm_level: 1, source: srcs.gb_gtm }];
    } else if (u.norm === "guatemala") {
      ivs = [
        { t_start: t_1850, t_end: t_ep, geom: await jh.safeUnion([u.geom, gtm_map["el progreso"].geom]), name: u.name, endonym: `Departamento de ${u.name}`, adm_level: 1, source: srcs.gb_gtm },
        { t_start: t_ep, t_end: jh.END_TS, geom: u.geom, name: u.name, endonym: `Departamento de ${u.name}`, adm_level: 1, source: srcs.gb_gtm }
      ];
    } else {
      ivs = [{ t_start: t_1850, t_end: jh.END_TS, geom: u.geom, name: u.name, endonym: `Departamento de ${u.name}`, adm_level: 1, source: srcs.gb_gtm }];
    }
    await emit(`JAGUAR::GTM_ADM1_${String(u.idx).padStart(2, "0")}`, 1, ivs);
  }

  for (let i = 0; i < gb1.BLZ.length; i++) {
    let u = gb1.BLZ[i];
    await emit(
      `JAGUAR::BLZ_ADM1_${String(u.idx).padStart(2, "0")}`, 1,
      [{ t_start: uf_time.dateToTs(1900, 1, 1), t_end: jh.END_TS, geom: u.geom, name: `${u.name} District`, endonym: `${u.name} District`, adm_level: 1, source: srcs.gb_blz }]
    );
  }

  for (let i = 0; i < gb1.SLV.length; i++) {
    let u = gb1.SLV[i];
    let clean_nm = u.name.replace(/^Departamento de\s+/, "").trim();
    await emit(
      `JAGUAR::SLV_ADM1_${String(u.idx).padStart(2, "0")}`, 1,
      [{ t_start: t_1850, t_end: jh.END_TS, geom: u.geom, name: clean_nm, endonym: `Departamento de ${clean_nm}`, adm_level: 1, source: srcs.gb_slv }]
    );
  }

  let hnd_map = {};
  for (let i = 0; i < gb1.HND.length; i++) hnd_map[gb1.HND[i].norm] = gb1.HND[i];
  let hnd_meta = meta.central_america_names.HND;
  let t_atl = uf_time.dateToTs(1902, 2, 24);
  let t_gd = uf_time.dateToTs(1957, 2, 21);
  for (let i = 0; i < gb1.HND.length; i++) {
    let u = gb1.HND[i];
    let unm = u.norm;
    let m = hnd_meta[u.name] || { name: u.name, endonym: `Departamento de ${u.name}` };
    let ivs = null;
    if (unm === "atlantida") {
      ivs = [{ t_start: t_atl, t_end: jh.END_TS, geom: u.geom, name: m.name, endonym: m.endonym, adm_level: 1, source: srcs.gb_hnd }];
    } else if (unm === "gracias a dios") {
      ivs = [{ t_start: t_gd, t_end: jh.END_TS, geom: u.geom, name: m.name, endonym: m.endonym, adm_level: 1, source: srcs.gb_hnd }];
    } else if (unm === "colon") {
      let g_pre02 = await jh.safeUnion([u.geom, hnd_map.atlantida.geom, hnd_map["gracias a dios"].geom]);
      let g_02_57 = await jh.safeUnion([u.geom, hnd_map["gracias a dios"].geom]);
      ivs = [
        { t_start: t_1850, t_end: t_atl, geom: g_pre02, name: m.name, endonym: m.endonym, adm_level: 1, source: srcs.gb_hnd },
        { t_start: t_atl, t_end: t_gd, geom: g_02_57, name: m.name, endonym: m.endonym, adm_level: 1, source: srcs.gb_hnd },
        { t_start: t_gd, t_end: jh.END_TS, geom: u.geom, name: m.name, endonym: m.endonym, adm_level: 1, source: srcs.gb_hnd }
      ];
    } else {
      ivs = [{ t_start: t_1850, t_end: jh.END_TS, geom: u.geom, name: m.name, endonym: m.endonym, adm_level: 1, source: srcs.gb_hnd }];
    }
    await emit(`JAGUAR::HND_ADM1_${String(u.idx).padStart(2, "0")}`, 1, ivs, unm === "bay islands");
  }

  let nic_map = {};
  for (let i = 0; i < gb1.NIC.length; i++) nic_map[gb1.NIC[i].norm] = gb1.NIC[i];
  let nic_meta = meta.central_america_names.NIC;
  let raccn_n = "north carribean coast autonomous region";
  let raccs_n = "south atlantic autonomous region";
  let t_rsj = uf_time.dateToTs(1949, 6, 13);
  let t_aut = uf_time.dateToTs(1987, 9, 2);
  for (let i = 0; i < gb1.NIC.length; i++) {
    let u = gb1.NIC[i];
    let unm = u.norm;
    let m = nic_meta[u.name] || { name: u.name, endonym: `Departamento de ${u.name}` };
    let ivs = null;
    if (unm === raccn_n || unm === raccs_n) {
      ivs = [{ t_start: t_aut, t_end: jh.END_TS, geom: u.geom, name: m.name, endonym: m.endonym, adm_level: 1, source: srcs.gb_nic }];
    } else if (unm === "rio san juan") {
      ivs = [{ t_start: t_rsj, t_end: jh.END_TS, geom: u.geom, name: m.name, endonym: m.endonym, adm_level: 1, source: srcs.gb_nic }];
    } else if (unm === "chontales") {
      ivs = [
        { t_start: t_1850, t_end: t_rsj, geom: await jh.safeUnion([u.geom, nic_map["rio san juan"].geom]), name: m.name, endonym: m.endonym, adm_level: 1, source: srcs.gb_nic },
        { t_start: t_rsj, t_end: jh.END_TS, geom: u.geom, name: m.name, endonym: m.endonym, adm_level: 1, source: srcs.gb_nic }
      ];
    } else {
      ivs = [{ t_start: t_1850, t_end: jh.END_TS, geom: u.geom, name: m.name, endonym: m.endonym, adm_level: 1, source: srcs.gb_nic }];
    }
    await emit(`JAGUAR::NIC_ADM1_${String(u.idx).padStart(2, "0")}`, 1, ivs);
  }
  let zel_g = await jh.safeUnion([nic_map[raccn_n].geom, nic_map[raccs_n].geom]);
  await emit(
    "JAGUAR::NIC_ZELAYA", 1,
    [
      { t_start: uf_time.dateToTs(1860, 1, 28), t_end: uf_time.dateToTs(1894, 11, 20), geom: zel_g, name: "Mosquito Reserve", endonym: "Reserva Mosquitia", adm_level: 1, source: srcs.gb_nic },
      { t_start: uf_time.dateToTs(1894, 11, 20), t_end: t_aut, geom: zel_g, name: "Zelaya", endonym: "Departamento de Zelaya", adm_level: 1, source: srcs.gb_nic }
    ]
  );

  let cri_map = {};
  for (let i = 0; i < gb1.CRI.length; i++) cri_map[gb1.CRI[i].norm] = gb1.CRI[i];
  let cri_meta = meta.central_america_names.CRI;
  let t_lim = uf_time.dateToTs(1870, 6, 6);
  for (let i = 0; i < gb1.CRI.length; i++) {
    let u = gb1.CRI[i];
    let unm = u.norm;
    let m = cri_meta[u.name] || { name: u.name, endonym: u.name };
    let ivs = null;
    if (unm === "provincia limon") {
      ivs = [{ t_start: t_lim, t_end: jh.END_TS, geom: u.geom, name: m.name, endonym: m.endonym, adm_level: 1, source: srcs.gb_cri }];
    } else if (unm === "provincia cartago") {
      ivs = [
        { t_start: t_1850, t_end: t_lim, geom: await jh.safeUnion([u.geom, cri_map["provincia limon"].geom]), name: m.name, endonym: m.endonym, adm_level: 1, source: srcs.gb_cri },
        { t_start: t_lim, t_end: jh.END_TS, geom: u.geom, name: m.name, endonym: m.endonym, adm_level: 1, source: srcs.gb_cri }
      ];
    } else {
      ivs = [{ t_start: t_1850, t_end: jh.END_TS, geom: u.geom, name: m.name, endonym: m.endonym, adm_level: 1, source: srcs.gb_cri }];
    }
    await emit(`JAGUAR::CRI_ADM1_${String(u.idx).padStart(2, "0")}`, 1, ivs);
  }

  let pan_map = {};
  for (let i = 0; i < gb1.PAN.length; i++) pan_map[gb1.PAN[i].norm] = gb1.PAN[i];
  let pan_meta = meta.central_america_names.PAN;
  let pcz_g = data.ohm_special.panama_canal_zone || null;
  let ngb_g = pan_map["comarca ngabe bugle"].geom;
  let ngb_to_bocas = [];
  let ngb_to_chir = [];
  let ngb_to_ver = [];
  for (let i = 0; i < gb2.PAN.length; i++) {
    let ov = await jh.safeClip(gb2.PAN[i].geom, ngb_g);
    if (!ov || (await GeosFramework.area(ov)) < 0.005) continue;
    let rp = await GeosFramework.representativePoint(ov);
    let rpx = rp ? rp.coordinates[0] : 0.0;
    let rpy = rp ? rp.coordinates[1] : 0.0;
    if (rpx < -81.7 && rpy >= 8.75) {
      ngb_to_bocas.push(ov);
    } else if (rpx < -81.65) {
      ngb_to_chir.push(ov);
    } else {
      ngb_to_ver.push(ov);
    }
  }
  let t_1903_pan = uf_time.dateToTs(1903, 11, 3);
  let t_1903 = uf_time.dateToTs(1903, 11, 18);
  let t_1979 = uf_time.dateToTs(1979, 10, 1);
  let t_1983 = uf_time.dateToTs(1983, 11, 8);
  let t_1999_pan = uf_time.dateToTs(1999, 12, 31);
  let t_2014 = uf_time.dateToTs(2014, 1, 1);
  for (let i = 0; i < gb1.PAN.length; i++) {
    let u = gb1.PAN[i];
    let unm = u.norm;
    let m = pan_meta[u.name] || { name: u.name, endonym: u.name };
    let ivs = null;
    if (unm === "provincia de panama oeste") {
      ivs = [{ t_start: t_2014, t_end: jh.END_TS, geom: u.geom, name: m.name, endonym: m.endonym, adm_level: 1, source: srcs.gb_pan }];
    } else if (unm === "comarca embera wounaan") {
      ivs = [{ t_start: t_1983, t_end: jh.END_TS, geom: u.geom, name: m.name, endonym: m.endonym, adm_level: 1, source: srcs.gb_pan }];
    } else if (unm === "comarca ngabe bugle") {
      ivs = [{ t_start: t_1999_pan, t_end: jh.END_TS, geom: u.geom, name: m.name, endonym: m.endonym, adm_level: 1, source: srcs.gb_pan }];
    } else if (unm === "provincia de darien") {
      let g_pre83 = await jh.safeUnion([u.geom, pan_map["comarca embera wounaan"].geom]);
      ivs = [
        { t_start: t_1850, t_end: t_1903_pan, geom: g_pre83, name: m.name, endonym: m.endonym, adm_level: 1, source: srcs.gb_pan },
        { t_start: t_1903_pan, t_end: t_1983, geom: g_pre83, name: m.name, endonym: m.endonym, adm_level: 1, source: srcs.gb_pan },
        { t_start: t_1983, t_end: jh.END_TS, geom: u.geom, name: m.name, endonym: m.endonym, adm_level: 1, source: srcs.gb_pan }
      ];
    } else if (unm === "provincia de bocas del toro" || unm === "provincia de chiriqui" || unm === "provincia de veraguas") {
      let extra = (unm.indexOf("bocas") !== -1) ? ngb_to_bocas : ((unm.indexOf("chiriqui") !== -1) ? ngb_to_chir : ngb_to_ver);
      let g_pre97 = await jh.safeUnion([u.geom].concat(extra));
      ivs = [
        { t_start: t_1850, t_end: t_1903_pan, geom: g_pre97, name: m.name, endonym: m.endonym, adm_level: 1, source: srcs.gb_pan },
        { t_start: t_1903_pan, t_end: t_1999_pan, geom: g_pre97, name: m.name, endonym: m.endonym, adm_level: 1, source: srcs.gb_pan },
        { t_start: t_1999_pan, t_end: jh.END_TS, geom: u.geom, name: m.name, endonym: m.endonym, adm_level: 1, source: srcs.gb_pan }
      ];
    } else if (unm === "provincia de panama" || unm === "colon province") {
      let g_base = (unm.indexOf("panama") !== -1) ? await jh.safeUnion([u.geom, pan_map["provincia de panama oeste"].geom]) : u.geom;
      let g_no_pcz = pcz_g ? await jh.safeDiff(g_base, pcz_g) : g_base;
      ivs = [
        { t_start: t_1850, t_end: t_1903_pan, geom: g_base, name: m.name, endonym: m.endonym, adm_level: 1, source: srcs.gb_pan },
        { t_start: t_1903_pan, t_end: t_1903, geom: g_base, name: m.name, endonym: m.endonym, adm_level: 1, source: srcs.gb_pan },
        { t_start: t_1903, t_end: t_1979, geom: g_no_pcz, name: m.name, endonym: m.endonym, adm_level: 1, source: `${srcs.gb_pan}; ${srcs.ohm}` }
      ];
      if (unm.indexOf("panama") !== -1) {
        ivs.push({ t_start: t_1979, t_end: t_2014, geom: g_base, name: m.name, endonym: m.endonym, adm_level: 1, source: srcs.gb_pan });
        ivs.push({ t_start: t_2014, t_end: jh.END_TS, geom: u.geom, name: m.name, endonym: m.endonym, adm_level: 1, source: srcs.gb_pan });
      } else {
        ivs.push({ t_start: t_1979, t_end: jh.END_TS, geom: u.geom, name: m.name, endonym: m.endonym, adm_level: 1, source: srcs.gb_pan });
      }
    } else {
      ivs = [
        { t_start: t_1850, t_end: t_1903_pan, geom: u.geom, name: m.name, endonym: m.endonym, adm_level: 1, source: srcs.gb_pan },
        { t_start: t_1903_pan, t_end: jh.END_TS, geom: u.geom, name: m.name, endonym: m.endonym, adm_level: 1, source: srcs.gb_pan }
      ];
    }
    await emit(`JAGUAR::PAN_ADM1_${String(u.idx).padStart(2, "0")}`, 1, ivs);
  }

  // 4C. Modern Central America ADM2 & ADM3
  let t_ca_adm2 = uf_time.dateToTs(1950, 1, 1);
  let t_slv_2024 = uf_time.dateToTs(2024, 5, 1);
  let slv_aliases = meta.slv_2024_geo_aliases || {};
  let slv_dist_to_mun = data.slv_dist_to_mun || {};
  let slv_mun44_buckets = new Map();
  let ca_adm2_specs = [
    ["GTM", srcs.gb_gtm, false],
    ["SLV", srcs.gb_slv, false],
    ["HND", srcs.gb_hnd, false],
    ["NIC", srcs.gb_nic, false],
    ["CRI", srcs.gb_cri, false],
    ["PAN", srcs.gb_pan, false],
    ["BLZ", srcs.gb_blz, false]
  ];
  for (let i = 0; i < ca_adm2_specs.length; i++) {
    let [iso, src_s, is_isl] = ca_adm2_specs[i];
    let iso_fixes = adm2_fixes[iso] || {};
    let rows = gb2[iso] || [];
    for (let x = 0; x < rows.length; x++) {
      let u = rows[x];
      let raw_nm = u.name;
      if (iso === "NIC") {
        raw_nm = raw_nm.replace(/\s*\(Mun[i]?c[i]?pio\)\s*$/i, "").trim();
        raw_nm = raw_nm.replace(/^Mun[i]?c[i]?pio(?:\s+del?)?\s+/i, "").trim();
        raw_nm = raw_nm.replace(/^(?:de|del)\s+/, "").trim();
      }
      let [nm, endo] = jh.fixAdm2Name(raw_nm, iso_fixes);
      let t0 = (iso === "BLZ") ? uf_time.dateToTs(2008, 1, 1) : t_ca_adm2;
      if (iso === "SLV") {
        await emit(
          `JAGUAR::SLV_ADM2_${String(u.idx).padStart(3, "0")}`, 2,
          [{ t_start: t0, t_end: t_slv_2024, geom: u.geom, name: nm, endonym: endo, adm_level: 2, source: src_s }],
          is_isl, false, true
        );
        await emit(
          `JAGUAR::SLV_ADM3_${String(u.idx).padStart(3, "0")}`, 3,
          [{ t_start: t_slv_2024, t_end: jh.END_TS, geom: u.geom, name: nm, endonym: endo, adm_level: 3, source: src_s }],
          is_isl, false, true
        );
        let alias_nm = slv_aliases[raw_nm] || nm;
        let mun44 = null;
        if (alias_nm === "Santa Tecla") {
          mun44 = "La Libertad Sur";
        } else if (alias_nm === "San Francisco Gotera") {
          mun44 = "Morazán Sur";
        } else {
          mun44 = slv_dist_to_mun[jh.normKey(alias_nm)] || slv_dist_to_mun[jh.normKey(raw_nm)] || null;
        }
        if (mun44) {
          if (!slv_mun44_buckets.has(mun44)) slv_mun44_buckets.set(mun44, []);
          slv_mun44_buckets.get(mun44).push(u.geom);
        }
        continue;
      }
      await emit(
        `JAGUAR::${iso}_ADM2_${String(u.idx).padStart(3, "0")}`, 2,
        [{ t_start: t0, t_end: jh.END_TS, geom: u.geom, name: nm, endonym: endo, adm_level: 2, source: src_s }],
        is_isl, false, true
      );
    }
  }

  let m_idx = 0;
  for (let m_nm of Array.from(slv_mun44_buckets.keys()).sort()) {
    m_idx += 1;
    let mg = await jh.safeUnion(slv_mun44_buckets.get(m_nm));
    if (mg && (await approxKm2(mg)) >= 2.0) {
      await emit(
        `JAGUAR::SLV_MUN44_${String(m_idx).padStart(2, "0")}`, 2,
        [{ t_start: t_slv_2024, t_end: jh.END_TS, geom: mg, name: m_nm, endonym: m_nm, adm_level: 2, source: srcs.gb_slv }],
        false, false, true
      );
    }
  }

  let gb_extra = data.gb_extra || {};
  let cri_adm3 = gb_extra.CRI_ADM3 || [];
  for (let i = 0; i < cri_adm3.length; i++) {
    let u = cri_adm3[i];
    let [nm, endo] = jh.fixAdm2Name(u.name, adm2_fixes.CRI || {});
    await emit(
      `JAGUAR::CRI_ADM3_${String(u.idx).padStart(3, "0")}`, 3,
      [{ t_start: uf_time.dateToTs(1970, 1, 1), t_end: jh.END_TS, geom: u.geom, name: nm, endonym: endo, adm_level: 3, source: srcs.gb_cri }],
      false, false, true
    );
  }
  let pan_adm3 = gb_extra.PAN_ADM3 || [];
  for (let i = 0; i < pan_adm3.length; i++) {
    let u = pan_adm3[i];
    let nm = (u.name === u.name.toUpperCase())
      ? u.name.toLowerCase().replace(/\b\w/g, (arg0_c) => arg0_c.toUpperCase())
      : u.name;
    await emit(
      `JAGUAR::PAN_ADM3_${String(u.idx).padStart(3, "0")}`, 3,
      [{ t_start: uf_time.dateToTs(1980, 1, 1), t_end: jh.END_TS, geom: u.geom, name: nm, endonym: nm, adm_level: 3, source: srcs.gb_pan }],
      false, false, true
    );
  }
}

module.exports = {
  buildMexicoAndCa: buildMexicoAndCa
};
