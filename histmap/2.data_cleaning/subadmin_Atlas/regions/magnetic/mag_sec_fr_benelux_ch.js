//Import libraries
let lib = require("../region_extractor_lib.js");
let mc = require("./mag_common.js");

let sc = lib.sc;

/**
 * Extracts France (1600-2026), Savoy, Belgium, Netherlands, Luxembourg, Switzerland.
 * @alias magnetic.mag_sec_fr_benelux_ch.extractFranceBeneluxSwiss
 * @param {Array<Object>} arg0_out
 * @param {Array<Object>} arg1_excluded
 * @param {Object} arg2_proxy
 * @param {Object} arg3_meta
 * @returns {Promise<void>}
 */
async function extractFranceBeneluxSwiss (arg0_out, arg1_excluded, arg2_proxy, arg3_meta) {
  //Convert from parameters
  let excluded = arg1_excluded;
  let meta = arg3_meta;
  let out = arg0_out;
  let proxy = arg2_proxy;

  //Declare local instance variables.
  let ts = lib.ts;

  // France Generalites (1600-1790 ADM1)
  let gen_feats = mc.loadGeojsonFeatures(mc.findGeojson("fr_1789_generalites_brette_dissolved.geojson"));
  await mc.addSingleLayer(
    out, excluded, proxy, meta,
    gen_feats, "MAG_FR_GEN", ts(1600), ts(1790), 1, "fr_brette_1789",
    (arg0_ft) => {
      let raw = mc.cleanName((arg0_ft.properties && arg0_ft.properties.generalite_name) || "");
      let tit = raw.toLowerCase().replace(/\b\w/g, (arg0_c) => arg0_c.toUpperCase());
      return [`Généralité of ${tit}`, `Généralité de ${tit}`];
    },
    null, null, null, null, null, true
  );

  // Duchy of Savoy Provinces, Mont-Blanc & Nice
  let sav_feats = mc.loadGeojsonFeatures(mc.findGeojson("savoy_1780_historical_gis_chambru_savoy_provinces_b1780.geojson"));
  let sav_src = sc.cleanSourceString(meta.sources.fr_savoy);
  let fr_ch_src = sc.cleanSourceString(meta.sources.fr_chambru_1790);
  let fr_94_feats = mc.loadGeojsonFeatures(mc.findGeojson("fr_1794_departements_chambru.geojson"));
  let sav_grp = new Map();
  for (let i = 0; i < sav_feats.length; i++) {
    let pnm_s = mc.cleanName((sav_feats[i].properties && sav_feats[i].properties.province_name) || "");
    let gs_s = await mc.cleanSimpleGeom(sav_feats[i].geometry);
    if (pnm_s && gs_s) {
      if (!sav_grp.has(pnm_s)) sav_grp.set(pnm_s, []);
      sav_grp.get(pnm_s).push(gs_s);
    }
  }
  let sav_union_parts = [];
  for (let pnm_s of Array.from(sav_grp.keys()).sort()) {
    let ug_s = await mc.unionGeoms(sav_grp.get(pnm_s));
    if (!ug_s) continue;
    sav_union_parts.push(ug_s);
    let ivs_sv = [
      { t_start: ts(1700), t_end: ts(1792, 11, 27), geom: ug_s, name: `Province of ${pnm_s}`, endonym: `Province de ${pnm_s}`, adm_level: 1, source: sav_src, allow_large_constituent: true },
      { t_start: ts(1815, 6, 9), t_end: ts(1860, 6, 14), geom: ug_s, name: `Province of ${pnm_s}`, endonym: `Province de ${pnm_s}`, adm_level: 1, source: sav_src, allow_large_constituent: true }
    ];
    await mc.resolveAndAppend(out, excluded, mc.slugUid("MAG_SAVOY_1780", pnm_s), ivs_sv, proxy, meta);
  }
  let mb_gs = [];
  let nice_gs = [];
  for (let i = 0; i < fr_94_feats.length; i++) {
    let dnm = mc.cleanName((fr_94_feats[i].properties && fr_94_feats[i].properties.dept_name_1794) || "");
    if (dnm === "Mont-Blanc" || dnm === "Alpes-Maritimes") {
      let g = await mc.cleanSimpleGeom(fr_94_feats[i].geometry);
      if (g) {
        if (dnm === "Mont-Blanc") {
          mb_gs.push(g);
        } else {
          nice_gs.push(g);
        }
      }
    }
  }
  let mb_u = await mc.unionGeoms(sav_union_parts.concat(mb_gs));
  if (mb_u) {
    await mc.resolveAndAppend(out, excluded, "MAG_FR_SAVOY_NAP", [
      { t_start: ts(1792, 11, 27), t_end: ts(1815, 6, 9), geom: mb_u, name: "Mont-Blanc", endonym: "Département du Mont-Blanc", adm_level: 1, source: fr_ch_src, allow_large_constituent: true }
    ], proxy, meta);
  }
  let nice_u = await mc.unionGeoms(nice_gs);
  if (nice_u) {
    await mc.resolveAndAppend(out, excluded, "MAG_NICE_HIST", [
      { t_start: ts(1700), t_end: ts(1793, 1, 31), geom: nice_u, name: "County of Nice", endonym: "Contea di Nizza / Comté de Nice", adm_level: 1, source: sav_src, allow_large_constituent: true },
      { t_start: ts(1793, 1, 31), t_end: ts(1814, 5, 30), geom: nice_u, name: "Alpes-Maritimes", endonym: "Département des Alpes-Maritimes", adm_level: 1, source: fr_ch_src, allow_large_constituent: true },
      { t_start: ts(1814, 5, 30), t_end: ts(1860, 6, 14), geom: nice_u, name: "Division of Nice", endonym: "Divisione di Nizza", adm_level: 1, source: sav_src, allow_large_constituent: true }
    ], proxy, meta);
  }

  // France 1790-1794 & 1794-1801 (Chambru)
  let ch_skip = new Set(["Mont-Blanc", "Alpes-Maritimes", "Forêts"]);
  let ch_specs = [
    ["fr_1790_departements_chambru.geojson", 1790, 1794, "dept_name_1790", null],
    ["fr_1794_departements_chambru.geojson", 1794, 1801, "dept_name_1794", (arg0_ft) => !ch_skip.has(mc.cleanName((arg0_ft.properties && arg0_ft.properties.dept_name_1794) || ""))]
  ];
  for (let i = 0; i < ch_specs.length; i++) {
    let [fn, y0, y1, key_nm, flt_ch] = ch_specs[i];
    let feats = mc.loadGeojsonFeatures(mc.findGeojson(fn));
    if (feats.length > 0 && feats[0].properties[key_nm] === undefined) {
      key_nm = Object.keys(feats[0].properties).find((arg0_k) => arg0_k.toLowerCase().indexOf("name") !== -1) || key_nm;
    }
    let kn_use = key_nm;
    await mc.addSingleLayer(
      out, excluded, proxy, meta,
      feats, `MAG_FR_CH_${y0}`, ts(y0), ts(y1), 1, "fr_chambru_1790",
      (arg0_ft) => {
        let nm = mc.cleanName((arg0_ft.properties && arg0_ft.properties[kn_use]) || "");
        return [nm, mc.frenchDepEndonym(nm, meta)];
      },
      null, flt_ch, null, null, null, true
    );
  }

  // SGF France Historical Departements (1801-1870)
  let sgf_feats = mc.loadGeojsonFeatures(mc.findGeojson("sgf_france_dep_histo.geojson"));
  let sgf_map = meta.french_sgf_codes;
  let sgf_specs = [[1801.0, 1801, 1826], [1826.0, 1826, 1860], [1866.0, 1860, 1870]];
  for (let i = 0; i < sgf_specs.length; i++) {
    let [yr, y0, y1] = sgf_specs[i];
    let sub = sgf_feats.filter((arg0_ft) => arg0_ft.properties && Number(arg0_ft.properties.ANNEE_GEOGRAPHIE) === yr);
    await mc.addSingleLayer(
      out, excluded, proxy, meta,
      sub, `MAG_FR_SGF_${y0}`, ts(y0), ts(y1), 1, "fr_sgf_histo",
      (arg0_ft) => {
        let cg = String((arg0_ft.properties && arg0_ft.properties.CODGEO) || "").padStart(2, "0");
        return sgf_map[cg] ? [sgf_map[cg].name, sgf_map[cg].endonym] : null;
      },
      null, null, null, null, null, true
    );
  }

  // France TRF-GIS Departements & Arrondissements
  let trf_fix = meta.french_trfgis_name_fixes;
  let trf_specs = [[1870, 1870, 1871], [1872, 1871, 1914], [1914, 1914, 1919], [1920, 1919, 1939], [1939, 1939, [1940, 6, 25]]];
  for (let i = 0; i < trf_specs.length; i++) {
    let [yr, y0, y1] = trf_specs[i];
    let t0_f = Array.isArray(y0) ? ts(y0[0], y0[1], y0[2]) : ts(y0);
    let t1_f = Array.isArray(y1) ? ts(y1[0], y1[1], y1[2]) : ts(y1);
    let df_feats = mc.loadGeojsonFeatures(mc.findGeojson(`fr_trfgis_departements_${yr}.geojson`));
    await mc.addSingleLayer(
      out, excluded, proxy, meta,
      df_feats, `MAG_FR_TRF_${yr}`, t0_f, t1_f, 1, "fr_trfgis",
      (arg0_ft) => {
        let raw = mc.cleanName((arg0_ft.properties && arg0_ft.properties.dep_name) || "").toUpperCase();
        let nm = trf_fix[raw] || raw.toLowerCase().replace(/\b\w/g, (arg0_c) => arg0_c.toUpperCase());
        nm = nm.replace(/-(Et|De|Du|Des|D'|En|Sur|Sous|Les|La|Le)-/g, (arg0_m, arg1_w) => `-${arg1_w.toLowerCase()}-`);
        return [nm, mc.frenchDepEndonym(nm, meta)];
      },
      null, null, null, null, null, true
    );
    if (yr === 1914) {
      let arr_feats = mc.loadGeojsonFeatures(mc.findGeojson(`fr_trfgis_arrondissements_${yr}.geojson`));
      await mc.addSingleLayer(
        out, excluded, proxy, meta,
        arr_feats, `MAG_FR_ARR_${yr}`, ts(1871), ts(1919), 2, "fr_trfgis",
        (arg0_ft) => {
          let p = arg0_ft.properties || {};
          let raw = mc.cleanName(p.arr_name || p.name || "");
          if (!raw) return null;
          let nm = (raw === raw.toUpperCase())
            ? raw.toLowerCase().replace(/\b\w/g, (arg0_c) => arg0_c.toUpperCase())
            : raw;
          return [`Arrondissement of ${nm}`, `Arrondissement de ${nm}`];
        },
        null, null, null, null, null, true
      );
    }
  }

  // France Cold War & Modern Regions
  let n2_feats = mc.loadGeojsonFeatures(mc.findGeojson("eurostat_nuts2_2021_10m.geojson"));
  let fr_n2 = n2_feats.filter((arg0_ft) => {
    let fid = String((arg0_ft.properties && arg0_ft.properties.id) || "");
    return fid.startsWith("FR") && !fid.startsWith("FRY");
  });
  let fr82_map = meta.fr_regions_82_en;
  await mc.addSingleLayer(
    out, excluded, proxy, meta,
    fr_n2, "MAG_FR_REG82", ts(1982), ts(2016), 1, "fr_modern",
    (arg0_ft) => {
      let raw = mc.cleanName((arg0_ft.properties && arg0_ft.properties.na) || "");
      return fr82_map[raw] ? [fr82_map[raw].name, fr82_map[raw].endonym] : [raw, `Région ${raw}`];
    },
    null, null, null, null, null, true
  );
  let fr16_map = meta.french_regions_2016;
  for (let pref of Object.keys(fr16_map).sort()) {
    let info = fr16_map[pref];
    let gs = [];
    for (let i = 0; i < fr_n2.length; i++) {
      if (String((fr_n2[i].properties && fr_n2[i].properties.id) || "").startsWith(pref)) {
        let g = await mc.cleanSimpleGeom(fr_n2[i].geometry);
        if (g) gs.push(g);
      }
    }
    if (gs.length === 0) continue;
    let iv = {
      t_start: ts(2016), t_end: null, geom: await mc.unionGeoms(gs),
      name: info.name, endonym: info.endonym, adm_level: 1,
      source: sc.cleanSourceString(meta.sources.fr_modern),
      is_island: Boolean(info.island), allow_remote: false
    };
    await mc.resolveAndAppend(out, excluded, `MAG_FR_REG16_${pref}`, [iv], proxy, meta, Boolean(info.island));
  }

  // Netherlands NLGIS + Modern
  let nl_map = meta.nl_provinces_en;
  let nlNm = (arg0_ft, arg1_pref) => {
    let p = arg0_ft.properties || {};
    let pref = arg1_pref || "Provincie";
    let raw = mc.cleanName(p.province_name || p.name || p.provincienaam || "");
    return nl_map[raw] ? [nl_map[raw].name, nl_map[raw].endonym] : [raw, `${pref} ${raw}`];
  };
  let nl_1830 = mc.loadGeojsonFeatures(mc.findGeojson("nl_1830_provinces_nlgis.geojson"));
  await mc.addSingleLayer(
    out, excluded, proxy, meta,
    nl_1830, "MAG_NL_1581", ts(1581), ts(1795), 1, "nl_nlgis",
    (arg0_ft) => {
      let pn = mc.cleanName((arg0_ft.properties && arg0_ft.properties.province_name) || "");
      return (pn !== "Limburg" && pn !== "Noord-Brabant") ? nlNm(arg0_ft, "Gewest") : null;
    },
    null, null, null, null, null, true
  );
  await mc.addSingleLayer(
    out, excluded, proxy, meta,
    nl_1830, "MAG_NL_1648_GEN", ts(1648), ts(1795), 1, "nl_nlgis",
    (arg0_ft) => {
      let pn = mc.cleanName((arg0_ft.properties && arg0_ft.properties.province_name) || "");
      if (pn === "Noord-Brabant") return ["States-Brabant", "Staats-Brabant"];
      if (pn === "Limburg") return ["States-Overmaas", "Staats-Overmaas"];
      return null;
    },
    null, null, null, null, null, true
  );
  let nl_eras = [
    [1795, 1815, "nl_1830_provinces_nlgis.geojson"],
    [1815, 1860, "nl_1830_provinces_nlgis.geojson"],
    [1860, 1920, "nl_1860_provinces_nlgis.geojson"],
    [1920, [1940, 5, 15], "nl_1920_provinces_nlgis.geojson"],
    [[1945, 5, 5], 1950, "nl_1920_provinces_nlgis.geojson"],
    [1950, 1986, "nl_1950_provinces_nlgis.geojson"]
  ];
  for (let i = 0; i < nl_eras.length; i++) {
    let [y0, y1, fn] = nl_eras[i];
    let t0_nl = Array.isArray(y0) ? ts(y0[0], y0[1], y0[2]) : ts(y0);
    let t1_nl = Array.isArray(y1) ? ts(y1[0], y1[1], y1[2]) : ts(y1);
    let tag_nl = Array.isArray(y0) ? `${y0[0]}_POST` : `${y0}`;
    let feats = mc.loadGeojsonFeatures(mc.findGeojson(fn));
    await mc.addSingleLayer(
      out, excluded, proxy, meta,
      feats, `MAG_NL_${tag_nl}`, t0_nl, t1_nl, 1, "nl_nlgis",
      (arg0_ft) => nlNm(arg0_ft, "Provincie"),
      null, null, null, null, null, true
    );
  }
  let nl_mod = mc.loadGeojsonFeatures(mc.findGeojson("netherlands_provinces.geojson"));
  await mc.addSingleLayer(
    out, excluded, proxy, meta,
    nl_mod, "MAG_NL_MOD", ts(1986), null, 1, "nl_nlgis",
    (arg0_ft) => nlNm(arg0_ft, "Provincie"),
    null, null, null, null, null, true
  );

  // Belgium NUTS-2
  let be_n2 = n2_feats.filter((arg0_ft) => String((arg0_ft.properties && arg0_ft.properties.id) || "").startsWith("BE"));
  let be_map = meta.be_provinces_en;
  let brabant_set = new Set(["BE10", "BE24", "BE31"]);
  let brabant_gs = [];
  for (let i = 0; i < be_n2.length; i++) {
    if (brabant_set.has(be_n2[i].properties.id)) {
      let g = await mc.cleanSimpleGeom(be_n2[i].geometry);
      if (g) brabant_gs.push(g);
    }
  }
  if (brabant_gs.length > 0) {
    let ug_br = await mc.unionGeoms(brabant_gs);
    let ivs_br = [
      {
        t_start: ts(1795), t_end: ts(1940, 5, 28), geom: ug_br,
        name: "Province of Brabant", endonym: "Provincie Brabant / Province de Brabant",
        adm_level: 1, source: sc.cleanSourceString(meta.sources.be_modern)
      },
      {
        t_start: ts(1944, 9, 3), t_end: ts(1995), geom: ug_br,
        name: "Province of Brabant", endonym: "Provincie Brabant / Province de Brabant",
        adm_level: 1, source: sc.cleanSourceString(meta.sources.be_modern)
      }
    ];
    await mc.resolveAndAppend(out, excluded, "MAG_BE_BRABANT_1830", ivs_br, proxy, meta);
  }
  for (let i = 0; i < be_n2.length; i++) {
    let ft = be_n2[i];
    let bid = ft.properties.id;
    let b_info = be_map[bid];
    let b_en = b_info ? b_info.name : mc.cleanName(ft.properties.na).replace(" (BE)", "").replace("Prov. ", "");
    let b_end = b_info ? b_info.endonym : b_en;
    let g_be = await mc.cleanSimpleGeom(ft.geometry);
    if (!brabant_set.has(bid)) {
      let iv1_pre = {
        t_start: (bid === "BE34") ? ts(1815, 6, 9) : ts(1795), t_end: ts(1940, 5, 28), geom: g_be,
        name: b_en, endonym: b_end, adm_level: 1,
        source: sc.cleanSourceString(meta.sources.be_modern)
      };
      let iv1_post = {
        t_start: ts(1944, 9, 3), t_end: ts(1995), geom: g_be,
        name: b_en, endonym: b_end, adm_level: 1,
        source: sc.cleanSourceString(meta.sources.be_modern)
      };
      await mc.resolveAndAppend(out, excluded, `MAG_BE_H_${bid}`, [iv1_pre, iv1_post], proxy, meta);
    }
    let iv2 = {
      t_start: ts(1995), t_end: null, geom: g_be,
      name: b_en, endonym: b_end, adm_level: 2,
      source: sc.cleanSourceString(meta.sources.be_modern)
    };
    await mc.resolveAndAppend(out, excluded, `MAG_BE_M_${bid}`, [iv2], proxy, meta);
  }
  let be_regs = [
    ["BE1", "Brussels-Capital Region", "Région de Bruxelles-Capitale / Brussels Hoofdstedelijk Gewest"],
    ["BE2", "Flemish Region", "Vlaams Gewest"],
    ["BE3", "Walloon Region", "Région wallonne"]
  ];
  for (let i = 0; i < be_regs.length; i++) {
    let [rpref, rnm, rendo] = be_regs[i];
    let gs = [];
    for (let x = 0; x < be_n2.length; x++) {
      if (be_n2[x].properties.id.startsWith(rpref)) {
        let g = await mc.cleanSimpleGeom(be_n2[x].geometry);
        if (g) gs.push(g);
      }
    }
    if (gs.length > 0) {
      let iv = {
        t_start: ts(1995), t_end: null, geom: await mc.unionGeoms(gs),
        name: rnm, endonym: rendo, adm_level: 1,
        source: sc.cleanSourceString(meta.sources.be_modern)
      };
      await mc.resolveAndAppend(out, excluded, `MAG_BE_REG_${rpref}`, [iv], proxy, meta);
    }
  }

  // Luxembourg
  let lu_feats = mc.loadGeojsonFeatures(mc.findGeojson("lu_1979_2005_communes_act.geojson"));
  let be34_gs = [];
  for (let i = 0; i < be_n2.length; i++) {
    if (be_n2[i].properties.id === "BE34") {
      let g = await mc.cleanSimpleGeom(be_n2[i].geometry);
      if (g) be34_gs.push(g);
    }
  }
  let be34_g = await mc.unionGeoms(be34_gs);
  let lu_dist = new Map();
  let lu_cant = new Map();
  for (let i = 0; i < lu_feats.length; i++) {
    let g = await mc.cleanSimpleGeom(lu_feats[i].geometry);
    if (!g) continue;
    let d = mc.cleanName((lu_feats[i].properties && lu_feats[i].properties.DISTRICT) || "");
    let c = mc.cleanName((lu_feats[i].properties && lu_feats[i].properties.CANTON) || "");
    if (d) {
      if (!lu_dist.has(d)) lu_dist.set(d, []);
      lu_dist.get(d).push(g);
    }
    if (c) {
      if (!lu_cant.has(c)) lu_cant.set(c, []);
      lu_cant.get(c).push(g);
    }
  }
  let lu_src = sc.cleanSourceString(meta.sources.lu_act);
  let lu_all_parts = [];
  for (let gs of lu_dist.values()) {
    let ug = await mc.unionGeoms(gs);
    if (ug) lu_all_parts.push(ug);
  }
  if (be34_g) lu_all_parts.push(be34_g);
  let lu_full_u = await mc.unionGeoms(lu_all_parts);
  if (lu_full_u) {
    await mc.resolveAndAppend(out, excluded, "MAG_FR_FORETS_1795", [
      { t_start: ts(1795), t_end: ts(1815, 6, 9), geom: lu_full_u, name: "Forêts", endonym: "Département des Forêts", adm_level: 1, source: fr_ch_src, allow_large_constituent: true }
    ], proxy, meta);
  }
  for (let d of Array.from(lu_dist.keys()).sort()) {
    let dg_u = await mc.unionGeoms(lu_dist.get(d));
    let ivs_lud = [
      { t_start: ts(1815, 6, 9), t_end: ts(1839, 4, 19), geom: dg_u, name: `${d} District`, endonym: `Distrikt ${d} / District de ${d}`, adm_level: 1, source: lu_src, state_id_override: 6009, allow_large_constituent: true },
      { t_start: ts(1839, 4, 19), t_end: ts(1940, 5, 10), geom: dg_u, name: `${d} District`, endonym: `Distrikt ${d} / District de ${d}`, adm_level: 1, source: lu_src, state_id_override: 6263, allow_large_constituent: true },
      { t_start: ts(1944, 9, 10), t_end: ts(2015, 10, 3), geom: dg_u, name: `${d} District`, endonym: `Distrikt ${d} / District de ${d}`, adm_level: 1, source: lu_src, state_id_override: 6263, allow_large_constituent: true }
    ];
    await mc.resolveAndAppend(out, excluded, mc.slugUid("MAG_LU_D", d), ivs_lud, proxy, meta);
  }
  for (let c of Array.from(lu_cant.keys()).sort()) {
    let ug = await mc.unionGeoms(lu_cant.get(c));
    let iv_a_pre = { t_start: ts(1843), t_end: ts(1940, 5, 10), geom: ug, name: `Canton of ${c}`, endonym: `Kanton ${c} / Canton de ${c}`, adm_level: 2, source: lu_src, state_id_override: 6263 };
    let iv_a_post = { t_start: ts(1944, 9, 10), t_end: ts(2015, 10, 3), geom: ug, name: `Canton of ${c}`, endonym: `Kanton ${c} / Canton de ${c}`, adm_level: 2, source: lu_src, state_id_override: 6263 };
    let iv_b = { t_start: ts(2015, 10, 3), t_end: null, geom: ug, name: `Canton of ${c}`, endonym: `Kanton ${c} / Canton de ${c}`, adm_level: 1, source: lu_src, state_id_override: 6263, is_island: true, allow_large_constituent: true };
    await mc.resolveAndAppend(out, excluded, mc.slugUid("MAG_LU_C_H", c), [iv_a_pre, iv_a_post], proxy, meta);
    await mc.resolveAndAppend(out, excluded, mc.slugUid("MAG_LU_C_M", c), [iv_b], proxy, meta, true);
  }

  // Switzerland Cantons & Associates
  let ch_feats = mc.loadGeojsonFeatures(mc.findGeojson("switzerland_cantons.geojson"));
  let ch_map = meta.ch_cantons_en;
  let ch_by_nm = {};
  for (let i = 0; i < ch_feats.length; i++) {
    let cnm = mc.cleanName((ch_feats[i].properties && ch_feats[i].properties.name) || "");
    let cg = await mc.cleanSimpleGeom(ch_feats[i].geometry);
    if (cnm && cg) ch_by_nm[cnm] = cg;
  }
  let ch_src = sc.cleanSourceString(meta.sources.ch_modern);
  let be_pre1798 = ["Bern", "Jura", "Aargau", "Vaud"].filter((arg0_k) => Boolean(ch_by_nm[arg0_k])).map((arg0_k) => ch_by_nm[arg0_k]);
  let be_pre1979 = ["Bern", "Jura"].filter((arg0_k) => Boolean(ch_by_nm[arg0_k])).map((arg0_k) => ch_by_nm[arg0_k]);
  if (be_pre1798.length > 0) {
    let ivs_be = [
      { t_start: ts(1513), t_end: ts(1798), geom: await mc.unionGeoms(be_pre1798), name: "Canton of Bern", endonym: "Stand Bern / État de Berne", adm_level: 1, source: ch_src },
      { t_start: ts(1798), t_end: ts(1979), geom: await mc.unionGeoms(be_pre1979), name: "Canton of Bern", endonym: "Kanton Bern / Canton de Berne", adm_level: 1, source: ch_src },
      { t_start: ts(1979), t_end: null, geom: ch_by_nm.Bern, name: "Canton of Bern", endonym: "Kanton Bern / Canton de Berne", adm_level: 1, source: ch_src }
    ];
    await mc.resolveAndAppend(out, excluded, "MAG_CH_BERN", ivs_be, proxy, meta);
  }
  if (ch_by_nm["Basel-Stadt"] && ch_by_nm["Basel-Landschaft"]) {
    let iv_bs = { t_start: ts(1513), t_end: ts(1833), geom: await mc.unionGeoms([ch_by_nm["Basel-Stadt"], ch_by_nm["Basel-Landschaft"]]), name: "Canton of Basel", endonym: "Stand Basel / Kanton Basel", adm_level: 1, source: ch_src };
    await mc.resolveAndAppend(out, excluded, "MAG_CH_BASEL_PRE1833", [iv_bs], proxy, meta);
  }
  if (ch_by_nm["Appenzell Ausserrhoden"] && ch_by_nm["Appenzell Innerrhoden"]) {
    let iv_ap = { t_start: ts(1513), t_end: ts(1597), geom: await mc.unionGeoms([ch_by_nm["Appenzell Ausserrhoden"], ch_by_nm["Appenzell Innerrhoden"]]), name: "Canton of Appenzell", endonym: "Land Appenzell", adm_level: 1, source: ch_src };
    await mc.resolveAndAppend(out, excluded, "MAG_CH_APPENZELL_PRE1597", [iv_ap], proxy, meta);
  }
  for (let cnm of Object.keys(ch_by_nm).sort()) {
    if (cnm === "Bern") continue;
    let y0 = 1513;
    if (cnm === "Jura") {
      y0 = 1979;
    } else if (cnm === "Aargau" || cnm === "Vaud") {
      y0 = 1798;
    } else if (cnm === "Basel-Stadt" || cnm === "Basel-Landschaft") {
      y0 = 1833;
    } else if (cnm === "Appenzell Ausserrhoden" || cnm === "Appenzell Innerrhoden") {
      y0 = 1597;
    }
    let cinfo = ch_map[cnm] || { name: `Canton of ${cnm}`, endonym: `Kanton ${cnm}` };
    let iv = { t_start: ts(y0), t_end: null, geom: ch_by_nm[cnm], name: cinfo.name, endonym: cinfo.endonym, adm_level: 1, source: ch_src };
    await mc.resolveAndAppend(out, excluded, mc.slugUid("MAG_CH", cnm), [iv], proxy, meta);
  }
}

module.exports = {
  extractFranceBeneluxSwiss: extractFranceBeneluxSwiss
};
