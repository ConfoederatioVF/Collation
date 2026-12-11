"use strict";

/**
 * MAGNETIC section 11 extractor: 1919-1949 Western/Eastern Occupied Europe, Italy, Danube, and Balkans.
 * @module magnetic/mag_sec_interwar_ww2_b
 */

let fs = require("node:fs");
let path = require("node:path");
let lib = require("../region_extractor_lib");
let mc = require("./mag_common");
let adm_core = require("./mag_adm23_core");
let iwc = require("./mag_iw_common");
let iwb = require("./mag_iw_bridges");
let iw_fill = require("./mag_iw_adm23_fill");

let GeosFramework = lib.GeosFramework;
let approxKm2 = lib.approxKm2;
let cleanName = mc.cleanName;
let cleanSimpleGeom = mc.cleanSimpleGeom;
let clipGeom = mc.clipGeom;
let collectSidsAtPointsExact = iwc.collectSidsAtPointsExact;
let diffGeom = iwc.strictDiffGeom;
let emitDefactoClippedSlice = iwc.emitDefactoClippedSlice;
let findGeojson = mc.findGeojson;
let getBasePolityUnion = iwc.getBasePolityUnion;
let getIwTables = iwc.getIwTables;
let loadGeojsonFeatures = mc.loadGeojsonFeatures;
let parseOhmTs = iwc.parseOhmTs;
let repairGeom = lib.repairGeom;
let sc = lib.sc;
let ts = lib.ts;
let unionGeoms = mc.unionGeoms;


/**
 * Dissolves `yug53` municipalities into named groups, assigning any unmapped interior pieces cleanly to nearest group.
 * @alias magnetic.mag_sec_interwar_ww2_b.dissolveYugGroups
 * @param {Map<string, Object>} arg0_yug_by_key
 * @param {Object} arg1_groups_def
 * @param {Set<string>|null} [arg2_skip_keys=null]
 * @returns {Promise<Map<string, Object>>}
 */
async function dissolveYugGroups (arg0_yug_by_key, arg1_groups_def, arg2_skip_keys) {
  //Convert from parameters
  let groups_def = arg1_groups_def || {};
  let skip_keys = arg2_skip_keys || new Set();
  let yug_by_key = arg0_yug_by_key;

  //Declare local instance variables.
  let assigned = new Set();
  let group_parts = new Map();

  for (let gnm of Object.keys(groups_def)) {
    let def = groups_def[gnm];
    let iso_set = new Set(def.isos || []);
    let item_set = new Set(def.items || []);
    let gs = [];
    for (let [k, rec] of yug_by_key.entries()) {
      if (skip_keys.has(k)) continue;
      if (iso_set.has(rec.iso) || item_set.has(k)) {
        gs.push(rec.geom);
        assigned.add(k);
      }
    }
    group_parts.set(gnm, { endonym: def.endonym || gnm, gs: gs });
  }

  let out_map = new Map();
  for (let [gnm, entry] of group_parts.entries()) {
    let ug = await unionGeoms(entry.gs);
    if (ug) out_map.set(gnm, { endonym: entry.endonym, geom: ug });
  }

  //Assign any unmapped yug53 item inside same region to nearest group if needed later; return map + assigned
  //Return statement
  return { assigned: assigned, groups: out_map };
}


/**
 * Extracts occupied West/North Europe, RK Ostland/Ukraine, wartime Italy, Slovakia, Hungary, Romania/Transnistria, Yugoslavia, Bulgaria, Greece, Albania.
 * @alias magnetic.mag_sec_interwar_ww2_b.extractInterwarWw2PartB
 * @param {Array<Object>} arg0_out
 * @param {Array<Object>} arg1_excluded
 * @param {Object} arg2_proxy
 * @param {Object} arg3_meta
 * @returns {Promise<void>}
 */
async function extractInterwarWw2PartB (arg0_out, arg1_excluded, arg2_proxy, arg3_meta) {
  //Convert from parameters
  let excluded = arg1_excluded;
  let meta = arg3_meta;
  let out = arg0_out;
  let proxy = arg2_proxy;

  //Declare local instance variables.
  let iw = getIwTables();
  let tables = mc.getMagneticTables();
  let n2_feats = loadGeojsonFeatures(findGeojson("eurostat_nuts2_2021_10m.geojson"));
  let n3_24 = loadGeojsonFeatures(findGeojson("eurostat_nuts3_2024_03m.geojson"));
  let ohm_occ = loadGeojsonFeatures(findGeojson("ohm_occupied_europe_1939_1946.geojson"));
  let ne1_feats = loadGeojsonFeatures(mc.CENTAUR_NE1);

  let nuts_src = sc.cleanSourceString(meta.sources.eurostat_nuts);
  let ohm_src = sc.cleanSourceString(meta.sources.ohm_adm_boundaries);
  let t_iw0 = ts(1919, 1, 1);

  // 1. Occupied Norway (1940-1945, 6607) & Denmark (1940-1946, 7226/6607/7150 Bornholm)
  let no_mask_gs = [];
  for (let i = 0; i < n3_24.length; i++) {
    let pr = n3_24[i].properties || {};
    if (pr.CNTR_CODE === "NO" && pr.NUTS_ID !== "NO0B1" && pr.NUTS_ID !== "NO0B2") {
      let g = await cleanSimpleGeom(n3_24[i].geometry);
      if (g) no_mask_gs.push(g);
    }
  }
  let no_mask = await unionGeoms(no_mask_gs);
  let no_fylk = loadGeojsonFeatures(findGeojson("norway_historic_20_fylker_amt_1831_1972_kartverket.geojson"));
  let no_amap = meta.no_amter_en || {};
  let no_grp = new Map();
  for (let i = 0; i < no_fylk.length; i++) {
    let raw = cleanName((no_fylk[i].properties || {}).historic_amt_name || (no_fylk[i].properties || {}).navn || "");
    if (!raw || !no_fylk[i].geometry) continue;
    let g = await cleanSimpleGeom(no_fylk[i].geometry);
    if (g && no_mask) g = await clipGeom(g, no_mask);
    if (!g) continue;
    let info = no_amap[raw] || { name: raw, endonym: raw };
    if (!no_grp.has(info.name)) no_grp.set(info.name, [info.name, info.endonym, []]);
    no_grp.get(info.name)[2].push(g);
  }
  let no_occ_items = [];
  for (let [en, endo, gs] of no_grp.values()) {
    let ug = await unionGeoms(gs);
    if (ug) no_occ_items.push([ug, en, endo, false]);
  }
  await emitDefactoClippedSlice(
    out, excluded, proxy, meta, no_occ_items, "MAG_NO_OCC40",
    ts(1940, 4, 9), ts(1945, 5, 8), 1, sc.cleanSourceString(meta.sources.no_kartverket),
    [6607], 0.003, 10.0
  );

  let dk_src = sc.cleanSourceString(meta.sources.dk_digdag);
  let dk_a23 = loadGeojsonFeatures(findGeojson("denmark_historic_23_amter_1920_1970_digdag.geojson"));
  let dk_amt_map = new Map();
  for (let i = 0; i < dk_a23.length; i++) {
    let nm = cleanName((dk_a23[i].properties || {}).AMT || "");
    let g = await cleanSimpleGeom(dk_a23[i].geometry);
    if (nm && g) {
      if (!dk_amt_map.has(nm)) dk_amt_map.set(nm, []);
      dk_amt_map.get(nm).push(g);
    }
  }
  let dk1_items = [];
  for (let [nm, gs] of dk_amt_map.entries()) {
    let ug = await unionGeoms(gs);
    if (ug) dk1_items.push([ug, `${nm} County`, `${nm} Amt`, false]);
  }
  let dk_mask_u = await unionGeoms(dk1_items.map((arg0_x) => arg0_x[0]));
  await emitDefactoClippedSlice(out, excluded, proxy, meta, dk1_items, "MAG_DK_OCC40_L1", ts(1940, 4, 9), ts(1945, 5, 5), 1, dk_src, [7226, 6607], 0.002, 5.0);
  await emitDefactoClippedSlice(out, excluded, proxy, meta, dk1_items, "MAG_DK_BORN45_L1", ts(1945, 5, 9), ts(1946, 4, 5), 1, dk_src, [7150], 0.002, 5.0, { 7150: dk_mask_u });

  let dk_her = loadGeojsonFeatures(findGeojson("denmark_historic_herreder_digdag.geojson"));
  let dk_hmap = meta.dk_herreder_map || {};
  let dk_her_grp = new Map();
  for (let i = 0; i < dk_her.length; i++) {
    let pr = dk_her[i].properties || {};
    let raw = cleanName(pr.HERRED || "");
    let g = await cleanSimpleGeom(dk_her[i].geometry);
    if (!raw || !g) continue;
    let cl = dk_hmap[raw] || raw;
    let amt = cleanName(pr.AMT || "").replace("Hjoerring", "Hjørring");
    let en = amt ? `${cl} Hundred (${amt})` : `${cl} Hundred`;
    let end = amt ? `${cl} Herred (${amt})` : `${cl} Herred`;
    if (!dk_her_grp.has(en)) dk_her_grp.set(en, [en, end, []]);
    dk_her_grp.get(en)[2].push(g);
  }
  let dk2_items = [];
  for (let [en, endo, gs] of dk_her_grp.values()) {
    let ug = await unionGeoms(gs);
    if (ug) dk2_items.push([ug, en, endo, false]);
  }
  await emitDefactoClippedSlice(out, excluded, proxy, meta, dk2_items, "MAG_DK_OCC40_L2", ts(1940, 4, 9), ts(1945, 5, 5), 2, dk_src, [7226, 6607], 0.002, 1.5);
  await emitDefactoClippedSlice(out, excluded, proxy, meta, dk2_items, "MAG_DK_BORN45_L2", ts(1945, 5, 9), ts(1946, 4, 5), 2, dk_src, [7150], 0.002, 1.5, { 7150: dk_mask_u });

  let dk_par = loadGeojsonFeatures(findGeojson("denmark_historic_parishes_digdag_vedel.geojson"));
  let dk3_items = [];
  for (let i = 0; i < dk_par.length; i++) {
    let sogn = cleanName((dk_par[i].properties || {}).SOGN || "");
    let g = await repairGeom(dk_par[i].geometry);
    if (sogn && g) dk3_items.push([g, `${sogn} Parish`, `${sogn} Sogn`, false]);
  }
  await emitDefactoClippedSlice(out, excluded, proxy, meta, dk3_items, "MAG_DK_OCC40_L3", ts(1940, 4, 9), ts(1945, 5, 5), 3, dk_src, [7226, 6607], 0.005, 0.35);
  await emitDefactoClippedSlice(out, excluded, proxy, meta, dk3_items, "MAG_DK_BORN45_L3", ts(1945, 5, 9), ts(1946, 4, 5), 3, dk_src, [7150], 0.005, 0.35, { 7150: dk_mask_u });

  // 2. Occupied Netherlands (6607) & Belgium (6607) & Luxembourg (6607/7200)
  let nl_src = sc.cleanSourceString(meta.sources.nl_nlgis);
  let nl_map = meta.nl_provinces_en || {};
  let nl40 = loadGeojsonFeatures(findGeojson("nl_1940_provinces_nlgis.geojson"));
  let nl1_items = [];
  for (let i = 0; i < nl40.length; i++) {
    let p = nl40[i].properties || {};
    let raw = cleanName(p.province_name || p.name || "");
    let g = await cleanSimpleGeom(nl40[i].geometry);
    if (!raw || !g) continue;
    let info = nl_map[raw] || { name: raw, endonym: `Provincie ${raw}` };
    nl1_items.push([g, info.name, info.endonym, false]);
  }
  await emitDefactoClippedSlice(out, excluded, proxy, meta, nl1_items, "MAG_NL_OCC40_L1", ts(1940, 5, 12), ts(1945, 5, 25), 1, nl_src, [6607], 0.002, 5.0);

  let nl30 = loadGeojsonFeatures(findGeojson("nl_1930_municipalities_nlgis.geojson"));
  let nl2_items = [];
  for (let i = 0; i < nl30.length; i++) {
    let nm = cleanName((nl30[i].properties || {}).name || "");
    let g = await repairGeom(nl30[i].geometry);
    if (nm && g) nl2_items.push([g, nm, nm, false]);
  }
  await emitDefactoClippedSlice(out, excluded, proxy, meta, nl2_items, "MAG_NL_OCC40_L2", ts(1940, 5, 12), ts(1945, 5, 25), 2, nl_src, [6607], 0.004, 1.0);

  //Belgium Occupied ADM1, ADM2, ADM3 (LAU)
  let be_src = sc.cleanSourceString(meta.sources.be_modern);
  let be_map = meta.be_provinces_en || {};
  let be_n2 = n2_feats.filter((arg0_ft) => String((arg0_ft.properties || {}).id || "").startsWith("BE"));
  let be_brab = [];
  let be1_items = [];
  for (let i = 0; i < be_n2.length; i++) {
    let bid = String(be_n2[i].properties.id || "");
    let g = await cleanSimpleGeom(be_n2[i].geometry);
    if (!g) continue;
    if (bid === "BE10" || bid === "BE24" || bid === "BE31") {
      be_brab.push(g);
    } else {
      let info = be_map[bid] || { name: cleanName(be_n2[i].properties.na || ""), endonym: cleanName(be_n2[i].properties.na || "") };
      be1_items.push([g, info.name, info.endonym, false]);
    }
  }
  if (be_brab.length > 0) {
    be1_items.push([await unionGeoms(be_brab), "Province of Brabant", "Provincie Brabant / Province de Brabant", false]);
  }
  await emitDefactoClippedSlice(out, excluded, proxy, meta, be1_items, "MAG_BE_OCC40_L1", ts(1940, 5, 17), ts(1944, 9, 15), 1, be_src, [6607], 0.002, 10.0);

  let be2_items = [];
  for (let i = 0; i < n3_24.length; i++) {
    let pr = n3_24[i].properties || {};
    if (pr.CNTR_CODE !== "BE") continue;
    let rnm = cleanName(pr.NUTS_NAME || "");
    let g = await repairGeom(n3_24[i].geometry);
    if (rnm && g) be2_items.push([g, rnm, rnm, false]);
  }
  await emitDefactoClippedSlice(out, excluded, proxy, meta, be2_items, "MAG_BE_OCC40_L2", ts(1940, 5, 17), ts(1944, 9, 15), 2, nuts_src, [6607], 0.002, 2.5);

  let lau21 = await adm_core.loadLauRows("LAU_RG_01M_2021_4326.gpkg", "LAU_RG_01M_2021_4326", ["BE", "SK"]);
  let be3_items = (lau21.BE || []).map((arg0_r) => [arg0_r[2], arg0_r[1], arg0_r[1], false]);
  await emitDefactoClippedSlice(
    out, excluded, proxy, meta, be3_items, "MAG_BE_OCC40_L3",
    ts(1940, 5, 17), ts(1944, 9, 15), 3, sc.cleanSourceString(meta.sources.eurostat_lau), [6607], 0.005, 0.35
  );

  //Luxembourg ADM2 Cantons (6607 + 7200) & ADM3 Communes (6607; 7200 is emitted in Part A)
  let lu_src = sc.cleanSourceString(meta.sources.lu_act);
  let lu_feats = loadGeojsonFeatures(findGeojson("lu_1920_1977_communes_act.geojson"));
  let lu_cant_gs = new Map();
  let lu3_items = [];
  for (let i = 0; i < lu_feats.length; i++) {
    let pr = lu_feats[i].properties || {};
    let cnm = cleanName(pr.CANTON || "");
    let mnm = cleanName(pr.COMMUNE || "");
    let g = await cleanSimpleGeom(lu_feats[i].geometry);
    if (!g) continue;
    if (cnm) {
      if (!lu_cant_gs.has(cnm)) lu_cant_gs.set(cnm, []);
      lu_cant_gs.get(cnm).push(g);
    }
    if (mnm) lu3_items.push([g, mnm, mnm, false]);
  }
  let lu2_items = [];
  for (let [cnm, gs] of lu_cant_gs.entries()) {
    let ug = await unionGeoms(gs);
    if (ug) lu2_items.push([ug, `Canton of ${cnm}`, `Kanton ${cnm} / Canton de ${cnm}`, false]);
  }
  await emitDefactoClippedSlice(out, excluded, proxy, meta, lu2_items, "MAG_LU_OCC40_L2", ts(1940, 5, 10), ts(1944, 9, 15), 2, lu_src, [6607, 7200], 0.002, 2.5);
  await emitDefactoClippedSlice(out, excluded, proxy, meta, lu3_items, "MAG_LU_OCC40_L3", ts(1940, 5, 10), ts(1942, 8, 30), 3, lu_src, [6607], 0.003, 0.35);

  // 3. Wartime France (1940-06-25..1945-01-01): Occupied 6607, Vichy 7235, Italian 6571, GPRF 7289
  let fr_src = sc.cleanSourceString(meta.sources.fr_trfgis);
  let fr_sids = [6607, 7235, 6571, 7286, 7289];
  let fr_deps = loadGeojsonFeatures(findGeojson("fr_trfgis_departements_1939.geojson"));
  let trf_fix = meta.french_trfgis_name_fixes || {};
  let fr_mask = await unionGeoms((await Promise.all(fr_deps.map((arg0_f) => cleanSimpleGeom(arg0_f.geometry)))).filter(Boolean));
  let fr_sid_masks = { 6607: fr_mask };
  let fr1_items = [];
  for (let i = 0; i < fr_deps.length; i++) {
    let raw = cleanName((fr_deps[i].properties || {}).dep_name || "").toUpperCase();
    let nm = trf_fix[raw] || raw.toLowerCase().replace(/\b\w/g, (arg0_c) => arg0_c.toUpperCase());
    nm = nm.replace(/-(Et|De|Du|Des|D'|En|Sur|Sous|Les|La|Le)-/g, (arg0_m, arg1_w) => `-${arg1_w.toLowerCase()}-`);
    let g = await cleanSimpleGeom(fr_deps[i].geometry);
    if (nm && g) fr1_items.push([g, nm, mc.frenchDepEndonym(nm, meta), false]);
  }
  await emitDefactoClippedSlice(
    out, excluded, proxy, meta, fr1_items, "MAG_FR_WW2_L1",
    ts(1940, 6, 25), ts(1945, 1, 1), 1, fr_src, fr_sids, 0.003, 15.0, fr_sid_masks
  );

  let fr_arrs = loadGeojsonFeatures(findGeojson("fr_trfgis_arrondissements_1939.geojson"));
  let fr_arr_grp = new Map();
  for (let i = 0; i < fr_arrs.length; i++) {
    let raw = cleanName((fr_arrs[i].properties || {}).ar_name || "");
    let nm = raw.toLowerCase().replace(/\b\w/g, (arg0_c) => arg0_c.toUpperCase());
    let g = await repairGeom(fr_arrs[i].geometry);
    if (!nm || !g) continue;
    if (!fr_arr_grp.has(nm)) fr_arr_grp.set(nm, []);
    fr_arr_grp.get(nm).push(g);
  }
  let fr2_items = [];
  for (let [nm, gs] of fr_arr_grp.entries()) {
    let ug = await unionGeoms(gs);
    if (ug) fr2_items.push([ug, `Arrondissement of ${nm}`, `Arrondissement de ${nm}`, false]);
  }
  await emitDefactoClippedSlice(
    out, excluded, proxy, meta, fr2_items, "MAG_FR_WW2_L2",
    ts(1940, 6, 25), ts(1945, 1, 1), 2, fr_src, fr_sids, 0.004, 3.0, fr_sid_masks
  );

  let fr_cant = loadGeojsonFeatures(findGeojson("fr_1806_1896_cantons_francen.geojson"));
  let fr3_items = [];
  for (let i = 0; i < fr_cant.length; i++) {
    let cnm = cleanName((fr_cant[i].properties || {}).CANTNAME || "");
    let g = await repairGeom(fr_cant[i].geometry);
    if (cnm && g) fr3_items.push([g, `Canton of ${cnm}`, `Canton de ${cnm}`, false]);
  }
  await emitDefactoClippedSlice(
    out, excluded, proxy, meta, fr3_items, "MAG_FR_WW2_L3",
    ts(1940, 6, 25), ts(1945, 1, 1), 3, sc.cleanSourceString(meta.sources.fr_cantons), fr_sids, 0.005, 0.5, fr_sid_masks
  );

  // 4. RK Ostland & RK Ukraine (1941-1944, 6607) + 1940 Baltics Transition + UKR/Baltics ADM2
  let rk_gb_meta = {
    "Generalbezirk Estland": ["General District of Estonia", "Generalbezirk Estland"],
    "Generalbezirk Lettland": ["General District of Latvia", "Generalbezirk Lettland"],
    "Generalbezirk Litauen": ["General District of Lithuania", "Generalbezirk Litauen"],
    "Generalbezirk Weißruthenien": ["General District of White Ruthenia", "Generalbezirk Weißruthenien"],
    "Generalbezirk Wolhynien-Podolien": ["General District of Volhynia-Podolia", "Generalbezirk Wolhynien-Podolien"],
    "Generalbezirk Shitomir": ["General District of Zhytomyr", "Generalbezirk Shitomir"],
    "Generalbezirk Kiew": ["General District of Kiev", "Generalbezirk Kiew"],
    "Generalbezirk Nikolajew": ["General District of Nikolayev", "Generalbezirk Nikolajew"],
    "Generalbezirk Dnepropetrowsk": ["General District of Dnepropetrovsk", "Generalbezirk Dnepropetrowsk"],
    "Generalbezirk Krim": ["General District of Crimea", "Generalbezirk Krim (Taurien)"]
  };
  let rk_by_name = new Map();
  let rk_ukr_gs = [];
  let rk_ost_balt_gs = [];
  let rk_wr_gs = [];
  let t_barbarossa = ts(1941, 6, 22);
  let t_rk_end = ts(1944, 11, 15);

  for (let i = 0; i < ohm_occ.length; i++) {
    let pr = ohm_occ[i].properties || {};
    let nm = cleanName(pr.name || "");
    if (!rk_gb_meta[nm] || !ohm_occ[i].geometry) continue;
    let g = await cleanSimpleGeom(ohm_occ[i].geometry);
    if (!g) continue;
    let sd = parseOhmTs(pr.start_date, t_barbarossa);
    let ed = parseOhmTs(pr.end_date, t_rk_end);
    if (!rk_by_name.has(nm)) rk_by_name.set(nm, []);
    rk_by_name.get(nm).push({ nm: nm, sd: sd, ed: ed, g: g });
    if (nm.indexOf("Estland") !== -1 || nm.indexOf("Lettland") !== -1 || nm.indexOf("Litauen") !== -1) rk_ost_balt_gs.push(g);
    else if (nm === "Generalbezirk Weißruthenien") rk_wr_gs.push(g);
    else rk_ukr_gs.push(g);
  }
  let rk_wr_u = await unionGeoms(rk_wr_gs);
  let rk1_items = [];
  for (let [nm, vers] of rk_by_name.entries()) {
    vers.sort((a, b) => a.sd - b.sd);
    for (let i = 0; i < vers.length; i++) {
      let s0 = (i === 0) ? t_barbarossa : Math.max(t_barbarossa, vers[i].sd);
      let s1 = (i === vers.length - 1) ? t_rk_end : Math.min(t_rk_end, vers[i].ed);
      if (i > 0 && s0 < vers[i - 1]._s1) s0 = vers[i - 1]._s1;
      if (i > 0 && s0 > vers[i - 1]._s1) vers[i - 1]._s1 = s0;
      vers[i]._s0 = s0;
      vers[i]._s1 = s1;
    }
    let [en, endo] = rk_gb_meta[nm];
    for (let i = 0; i < vers.length; i++) {
      if (vers[i]._s1 > vers[i]._s0) {
        rk1_items.push({ geom: vers[i].g, name: en, endonym: endo, t_start: vers[i]._s0, t_end: vers[i]._s1, group_key: en });
      }
    }
  }
  let rk_6607_env = await unionGeoms([
    await getBasePolityUnion(proxy, 6607, ts(1942, 6, 1)),
    await getBasePolityUnion(proxy, 6607, ts(1944, 1, 1))
  ].filter(Boolean));
  let wblr40_gs = [];
  let wblr40_keep = new Set(["Brest Oblast", "Pinsk Oblast", "Baranovichi Oblast", "Baranavichy Oblast", "Vileyka Oblast"]);
  let blr40_p = path.join(mc.REPO_ROOT, "histmap/1.data_raw/population_regional/POLARIS/_shared/subadmin/georef/traced_belarus_1940.geojson");
  if (fs.existsSync(blr40_p)) {
    let blr40_f = (lib.loadJson(blr40_p).features || []);
    for (let i = 0; i < blr40_f.length; i++) {
      let rnm = cleanName((blr40_f[i].properties || {}).name || "");
      if (!wblr40_keep.has(rnm)) continue;
      let g = await cleanSimpleGeom(blr40_f[i].geometry);
      if (g) wblr40_gs.push(g);
    }
  }
  let wblr40_raw_u = wblr40_gs.length > 0 ? await unionGeoms(wblr40_gs) : null;
  let wblr40_6607 = (wblr40_raw_u && rk_6607_env) ? await clipGeom(wblr40_raw_u, rk_6607_env) : null;
  let lv_hist_gs = [];
  for (let ft_l of loadGeojsonFeatures(findGeojson("latvia_historical_lands_vesturiskas_zemes.geojson"))) {
    let gl = await cleanSimpleGeom(ft_l.geometry);
    if (gl) lv_hist_gs.push(gl);
  }
  let lv_hist_raw_u = lv_hist_gs.length > 0 ? await unionGeoms(lv_hist_gs) : null;
  let lv_hist_6607 = (lv_hist_raw_u && rk_6607_env) ? await clipGeom(lv_hist_raw_u, rk_6607_env) : null;
  let rk_bp_set = new Set();
  for (let i = 0; i < rk1_items.length; i++) {
    rk_bp_set.add(Number(rk1_items[i].t_start));
    rk_bp_set.add(Number(rk1_items[i].t_end));
  }
  let rk_bps = Array.from(rk_bp_set).sort((a, b) => a - b);
  let rk_by_key = new Map();
  for (let i = 0; i < rk_bps.length - 1; i++) {
    let t0 = rk_bps[i];
    let t1 = rk_bps[i + 1];
    if (t1 <= t0) continue;
    let act = [];
    for (let x = 0; x < rk1_items.length; x++) {
      let it = rk1_items[x];
      if (Number(it.t_start) <= t0 && Number(it.t_end) >= t1) act.push(it);
    }
    if (act.length === 0) continue;
    let era_tups = [];
    let era_meta = [];
    let seen_u = null;
    for (let x = 0; x < act.length; x++) {
      let it = act[x];
      let g_rem = seen_u ? await diffGeom(it.geom, seen_u) : it.geom;
      if (!g_rem || (await approxKm2(g_rem)) < 8.0) continue;
      seen_u = seen_u ? await unionGeoms([seen_u, g_rem]) : g_rem;
      era_tups.push([g_rem, it.name, it.endonym, false]);
      era_meta.push(it);
    }
    if (rk_6607_env && era_tups.length > 0) await iwb.fillEnvelopeHoles(era_tups, rk_6607_env, 0.35, 8000.0);
    if (wblr40_6607 && era_tups.length > 0) await iwb.fillEnvelopeHoles(era_tups, wblr40_6607, 0.35, 8000.0);
    if (lv_hist_6607 && era_tups.length > 0) await iwb.fillEnvelopeHoles(era_tups, lv_hist_6607, 0.35, 8000.0);
    for (let x = 0; x < era_tups.length; x++) {
      let g_fin = era_tups[x][0];
      let it = era_meta[x];
      let prev_arr = rk_by_key.get(it.group_key);
      if (!prev_arr) {
        prev_arr = [];
        rk_by_key.set(it.group_key, prev_arr);
      }
      let prev = prev_arr.length > 0 ? prev_arr[prev_arr.length - 1] : null;
      if (prev && prev.t_end === t0 && prev.name === it.name && prev.endonym === it.endonym &&
          (prev.geom === g_fin || (await GeosFramework.equalsExact(prev.geom, g_fin, 1e-4)))) {
        prev.t_end = t1;
      } else {
        prev_arr.push({ geom: g_fin, name: it.name, endonym: it.endonym, t_start: t0, t_end: t1, group_key: it.group_key });
      }
    }
  }
  let rk1_resolved = [];
  rk_ost_balt_gs = [];
  rk_wr_gs = [];
  rk_ukr_gs = [];
  for (let arr of rk_by_key.values()) {
    for (let i = 0; i < arr.length; i++) {
      let it = arr[i];
      rk1_resolved.push(it);
      if (it.name === "General District of Estonia" || it.name === "General District of Latvia" || it.name === "General District of Lithuania") {
        rk_ost_balt_gs.push(it.geom);
      } else if (it.name === "General District of White Ruthenia") rk_wr_gs.push(it.geom);
      else rk_ukr_gs.push(it.geom);
    }
  }
  rk_wr_u = await unionGeoms(rk_wr_gs);
  await emitDefactoClippedSlice(out, excluded, proxy, meta, rk1_resolved, "MAG_RK_GB", t_barbarossa, t_rk_end, 1, ohm_src, [6607], 0.003, 25.0);

  //RK Ukraine ADM2 from pre-2020 UKR ADM2
  let rk_ukr_u = await unionGeoms(rk_ukr_gs);
  let ukr_a2_u = null;
  if (rk_ukr_u) {
    let ukr_a2 = loadGeojsonFeatures(findGeojson("geoboundaries_ukr_adm2.geojson"));
    let ukr2_items = [];
    let ukr2_gs = [];
    for (let i = 0; i < ukr_a2.length; i++) {
      let nm = cleanName((ukr_a2[i].properties || {}).shapeName || "");
      let g = await cleanSimpleGeom(ukr_a2[i].geometry);
      if (!nm || !g) continue;
      ukr2_gs.push(g);
      if (!(await GeosFramework.intersects(rk_ukr_u, g))) continue;
      let gc = await clipGeom(g, rk_ukr_u);
      if (gc && (await approxKm2(gc)) >= 20.0) ukr2_items.push([gc, `${nm} District`, nm, false]);
    }
    ukr_a2_u = await unionGeoms(ukr2_gs);
    await emitDefactoClippedSlice(
      out, excluded, proxy, meta, ukr2_items, "MAG_RK_UKR_A2",
      t_barbarossa, t_rk_end, 2, sc.cleanSourceString(meta.sources.gb_ukr_adm2), [6607], 0.004, 10.0, { 6607: rk_ukr_u }
    );
  }

  //Baltic 1940-06..08 occupation bridge + RK Ostland Baltic ADM2
  let balt_src = sc.cleanSourceString(meta.sources.baltics_hist);
  let ee_items = [];
  for (let i = 0; i < ne1_feats.length; i++) {
    if ((ne1_feats[i].properties || {}).iso_a2 === "EE") {
      let nm = cleanName((ne1_feats[i].properties || {}).name || "");
      let g = await cleanSimpleGeom(ne1_feats[i].geometry);
      if (nm && g) ee_items.push([g, `${nm} County`, `${nm} maakond`, false]);
    }
  }
  let lv_items = [];
  let lv_hist = loadGeojsonFeatures(findGeojson("latvia_historical_lands_vesturiskas_zemes.geojson"));
  let lv_rmap = meta.lv_regions_en || {};
  for (let i = 0; i < lv_hist.length; i++) {
    let nm = cleanName((lv_hist[i].properties || {}).name || "");
    let g = await cleanSimpleGeom(lv_hist[i].geometry);
    if (nm && g) {
      let info = lv_rmap[nm] || { name: nm, endonym: nm };
      lv_items.push([g, info.name, info.endonym, false]);
    }
  }
  let lt_items = [];
  for (let i = 0; i < n3_24.length; i++) {
    let pr = n3_24[i].properties || {};
    if (pr.CNTR_CODE === "LT") {
      let nm = cleanName(pr.NUTS_NAME || "");
      let g = await cleanSimpleGeom(n3_24[i].geometry);
      if (nm && g) lt_items.push([g, `${nm.replace(" apskritis", "")} County`, nm, false]);
    }
  }
  let balt_all = ee_items.concat(lv_items).concat(lt_items);
  let balt_sids40 = (await collectSidsAtPointsExact(proxy, [[24.75, 59.44], [24.10, 56.95], [25.28, 54.69]], ts(1940, 6, 15), ts(1940, 8, 10)))
    .filter((arg0_s) => Number(arg0_s) !== 7150);
  if (balt_sids40.length > 0) {
    await emitDefactoClippedSlice(out, excluded, proxy, meta, balt_all, "MAG_BALT_40BR", ts(1940, 6, 15), ts(1940, 8, 10), 1, balt_src, balt_sids40, 0.002, 15.0);
  }
  let ost_balt_u = await unionGeoms(rk_ost_balt_gs);
  if (ost_balt_u) {
    let ost_balt_items = balt_all.map((arg0_x) => arg0_x.slice());
    await iwb.fillEnvelopeHoles(ost_balt_items, ost_balt_u, 0.30, 8000.0);
    await emitDefactoClippedSlice(out, excluded, proxy, meta, ost_balt_items, "MAG_OST_BALT_L2", t_barbarossa, t_rk_end, 2, balt_src, [6607], 0.002, 15.0, { 6607: ost_balt_u });
  }

  // 5. Wartime Italy (1941-1945): OZAK (7282), OZAV (7283), RSI (7285), South (6520), Dalmatia/Ljubljana
  let it_src = sc.cleanSourceString(meta.sources.italy_demopast);
  let it36 = loadGeojsonFeatures(findGeojson("province_1936.geojson"));
  let it_p2r = tables.it_prov_to_reg || {};
  let oz_gs = [];
  let oz_items = [];
  for (let i = 0; i < ohm_occ.length; i++) {
    let pr = ohm_occ[i].properties || {};
    let nm = cleanName(pr.name || "");
    if (nm === "Operationszone Adriatisches Küstenland" || nm === "Operationszone Alpenvorland") {
      let g = await cleanSimpleGeom(ohm_occ[i].geometry);
      if (g) {
        let is_alpen = (nm.indexOf("Alpenvorland") !== -1);
        let en = is_alpen ? "Operational Zone of the Alpine Foothills" : "Operational Zone of the Adriatic Littoral";
        oz_items.push([g, en, nm, false, is_alpen]);
      }
    }
  }
  //Load yug53 once early so OZAK (7282) can also cover annexed Ljubljana/Susak cleanly
  let yu53_raw = loadGeojsonFeatures(findGeojson("yugoslavia_sfry_municipalities_1953_yug53_wgs84.geojson"));
  let yug_by_key = new Map();
  let yu2_items = [];
  let svn_all_gs = [];
  let hrv_all_gs = [];
  let mkd_all_gs = [];
  let srb_all_gs = [];
  let bih_all_gs = [];
  let mne_all_gs = [];
  for (let i = 0; i < yu53_raw.length; i++) {
    let pr = yu53_raw[i].properties || {};
    let iso = String(pr.ISO || "");
    let nm2 = String(pr.NAME_2 || "").trim();
    let g = await cleanSimpleGeom(yu53_raw[i].geometry);
    if (!iso || !nm2 || !g) continue;
    let key = `${iso}:${nm2.toUpperCase()}`;
    yug_by_key.set(key, { iso: iso, nm2: nm2, geom: g });
    let [yen, yend] = mc.yuResolve(nm2, iso, 1953, meta);
    yu2_items.push([g, yen, yend, false]);
    if (iso === "SVN") svn_all_gs.push(g);
    else if (iso === "HRV") hrv_all_gs.push(g);
    else if (iso === "MKD") mkd_all_gs.push(g);
    else if (iso === "SRB") srb_all_gs.push(g);
    else if (iso === "BIH") bih_all_gs.push(g);
    else if (iso === "MNE") mne_all_gs.push(g);
  }
  let svn_u = await unionGeoms(svn_all_gs);
  let hrv_u = await unionGeoms(hrv_all_gs);
  let mne_u = await unionGeoms(mne_all_gs);

  let oz_final = [];
  for (let [g_oz, en, nm, isl, is_alpen] of oz_items) {
    if (!is_alpen && (svn_u || hrv_u)) {
      let yu_lj_su = await clipGeom(await unionGeoms([svn_u, hrv_u].filter(Boolean)), GeosFramework.makeBox(13.3, 45.0, 15.8, 46.6));
      if (yu_lj_su) g_oz = await unionGeoms([g_oz, yu_lj_su].filter(Boolean)) || g_oz;
    }
    oz_gs.push(g_oz);
    oz_final.push([g_oz, en, nm, isl]);
  }
  let oz_u = await unionGeoms(oz_gs);
  await emitDefactoClippedSlice(
    out, excluded, proxy, meta, oz_final, "MAG_IT_OZ",
    ts(1943, 9, 10), ts(1945, 5, 10), 1, ohm_src, [7282, 7283, 7227], 0.002, 10.0
  );

  let it_comp_gs = new Map();
  let it36_all_gs = [];
  let it36_items = [];
  for (let i = 0; i < it36.length; i++) {
    let pnm = cleanName((it36[i].properties || {}).DEN_PROV || "");
    let g = await cleanSimpleGeom(it36[i].geometry);
    if (!pnm || !g) continue;
    it36_all_gs.push(g);
    it36_items.push([g, pnm, `Provincia di ${pnm}`, false]);
    let reg = it_p2r[pnm];
    if (reg) {
      if (!it_comp_gs.has(reg)) it_comp_gs.set(reg, []);
      it_comp_gs.get(reg).push(g);
    }
  }
  let it36_u = await unionGeoms(it36_all_gs);
  let it_reg43 = [];
  let it_reg_full = [];
  for (let [reg, gs] of it_comp_gs.entries()) {
    let ug = await unionGeoms(gs);
    if (!ug) continue;
    it_reg_full.push([ug, reg, reg, false]);
    let rem = oz_u ? await diffGeom(ug, oz_u) : ug;
    if (rem && (await approxKm2(rem)) >= 30.0) it_reg43.push([rem, reg, reg, false]);
  }
  await emitDefactoClippedSlice(out, excluded, proxy, meta, it_reg43, "MAG_IT_WW2_L1", ts(1943, 9, 10), ts(1945, 5, 2), 1, it_src, [7285, 6520, 6607, 7227], 0.002, 15.0, { 6607: it36_u });
  await emitDefactoClippedSlice(out, excluded, proxy, meta, it36_items, "MAG_IT_WW2_L2", ts(1943, 9, 10), ts(1945, 5, 2), 2, it_src, [7285, 6520, 6607, 7282, 7283, 7227], 0.002, 3.0, { 6607: it36_u });
  await emitDefactoClippedSlice(out, excluded, proxy, meta, it_reg_full, "MAG_IT_AMG45_L1", ts(1945, 5, 2), ts(1946, 1, 1), 1, it_src, [6520, 7227], 0.002, 15.0);
  await emitDefactoClippedSlice(out, excluded, proxy, meta, it36_items, "MAG_IT_AMG45_L2", ts(1945, 5, 2), ts(1946, 1, 1), 2, it_src, [6520, 7227], 0.002, 3.0);

  let vg27_f = ohm_occ.find((arg0_f) => cleanName((arg0_f.properties || {}).name || "") === "Venezia Giulia" && String((arg0_f.properties || {}).start_date || "").startsWith("1927"));
  let it_vg_ex = await unionGeoms([it36_u, vg27_f ? await cleanSimpleGeom(vg27_f.geometry) : null].filter(Boolean));
  if (svn_u && it_vg_ex) {
    let ljub_g = await diffGeom(svn_u, it_vg_ex);
    if (ljub_g) {
      await emitDefactoClippedSlice(
        out, excluded, proxy, meta, [[ljub_g, "Province of Ljubljana", "Provincia di Lubiana", false]],
        "MAG_IT_LJUB41", ts(1941, 4, 20), ts(1943, 9, 10), 1, it_src, [6520], 0.002, 15.0
      );
    }
  }
  let hrv_mne_u = await unionGeoms([hrv_u, mne_u].filter(Boolean));
  if (hrv_mne_u && it_vg_ex) {
    let dal_g = await diffGeom(hrv_mne_u, it_vg_ex);
    if (dal_g) {
      await emitDefactoClippedSlice(
        out, excluded, proxy, meta, [[dal_g, "Governorate of Dalmatia", "Governatorato della Dalmazia", false]],
        "MAG_IT_DALM41", ts(1941, 5, 18), ts(1943, 9, 10), 1, it_src, [6520], 0.002, 15.0
      );
    }
  }

  // 6. Slovak Republic (7216, 1939-1945) & Slovakia 1919-1996 ADM2
  let svk_a2 = loadGeojsonFeatures(findGeojson("geoboundaries_svk_adm2.geojson"));
  let sk_zupy = iw.sk_zupy_1940 || {};
  let sk_grp = new Map();
  let sk_assigned = new Set();
  let sk_clean_feats = [];
  for (let i = 0; i < svk_a2.length; i++) {
    let snm = cleanName((svk_a2[i].properties || {}).shapeName || "").replace(/^District of\s+/i, "");
    let g = await cleanSimpleGeom(svk_a2[i].geometry);
    if (snm && g) sk_clean_feats.push([i, snm, g]);
  }
  for (let znm of Object.keys(sk_zupy)) {
    let def = sk_zupy[znm];
    let toks = (def.districts || []).map((arg0_t) => arg0_t.toLowerCase());
    let gs = [];
    for (let [idx_s, snm, g] of sk_clean_feats) {
      if (sk_assigned.has(idx_s)) continue;
      let low = snm.toLowerCase();
      if (toks.some((arg0_t) => low.indexOf(arg0_t) !== -1)) {
        gs.push(g);
        sk_assigned.add(idx_s);
      }
    }
    sk_grp.set(znm, { endonym: def.endonym, gs: gs });
  }
  let sk_items = [];
  for (let [znm, entry] of sk_grp.entries()) {
    let ug = await unionGeoms(entry.gs);
    if (ug) sk_items.push([ug, znm, entry.endonym, false]);
  }
  let sk_full_u = await unionGeoms(sk_items.map((arg0_x) => arg0_x[0]));
  await emitDefactoClippedSlice(out, excluded, proxy, meta, sk_items, "MAG_SK_ZUPA40", ts(1939, 3, 14), ts(1945, 5, 8), 1, ohm_src, [7216], 0.002, 10.0);

  let gn = adm_core.loadGeonamesAdminLookup();
  let sk_okr_gs = new Map();
  let sk_rows = lau21.SK || [];
  for (let i = 0; i < sk_rows.length; i++) {
    let [lid, , g] = sk_rows[i];
    let okr = gn.sk_a3_to_a2[lid];
    if (!okr && gn.sk_pts && gn.sk_pts.length > 0) {
      let pt = await GeosFramework.representativePoint(g);
      if (pt) {
        let px_s = Array.isArray(pt) ? pt[0] : pt.coordinates[0];
        let py_s = Array.isArray(pt) ? pt[1] : pt.coordinates[1];
        let best_d = Infinity;
        for (let x = 0; x < gn.sk_pts.length; x++) {
          let d = (gn.sk_pts[x][0] - px_s)*(gn.sk_pts[x][0] - px_s) + (gn.sk_pts[x][1] - py_s)*(gn.sk_pts[x][1] - py_s);
          if (d < best_d) { best_d = d; okr = gn.sk_pts[x][2]; }
        }
      }
    }
    if (okr) {
      if (!sk_okr_gs.has(okr)) sk_okr_gs.set(okr, []);
      sk_okr_gs.get(okr).push(g);
    }
  }
  let sk2_items = [];
  for (let k of Array.from(sk_okr_gs.keys()).sort()) {
    let snm = gn.best_name[`SK\u0000${k}`] || k;
    let ug = await unionGeoms(sk_okr_gs.get(k));
    if (ug) sk2_items.push([ug, `${snm} District`, `Okres ${snm}`, false]);
  }
  await emitDefactoClippedSlice(
    out, excluded, proxy, meta, sk2_items, "MAG_SK_OKR_IW",
    t_iw0, ts(1996, 1, 1), 2, sc.cleanSourceString(meta.sources.eurostat_lau),
    [7036, 7216, 7150], 0.003, 3.0, { 7150: sk_full_u }
  );

  // 7. Hungary (1919-1950, excluding 6650 Romania)
  let hu_src = sc.cleanSourceString(meta.sources.ah_hungary_1910);
  let hu_sids = (await collectSidsAtPointsExact(proxy, [[19.04, 47.50], [21.63, 47.53]], t_iw0, ts(1950, 1, 1))).filter((arg0_s) => Number(arg0_s) !== 6650);
  let hu46_mask = await getBasePolityUnion(proxy, 7312, ts(1947, 1, 1));
  let hu_env = await unionGeoms([
    await getBasePolityUnion(proxy, 2404, ts(1930, 7, 1)),
    await getBasePolityUnion(proxy, 2404, ts(1941, 11, 15)),
    hu46_mask
  ].filter(Boolean));
  let hu_10 = loadGeojsonFeatures(findGeojson("gista_hungary_1910_varmegyek_counties_wgs84.geojson"));
  let hu1_items = [];
  for (let i = 0; i < hu_10.length; i++) {
    let raw = cleanName((hu_10[i].properties || {}).Megye_1910 || "");
    let g = await cleanSimpleGeom(hu_10[i].geometry);
    if (!raw || !g) continue;
    let en = raw.endsWith("vármegye") ? raw : `${raw} County`;
    let endo = raw.endsWith("vármegye") ? raw : `${raw} vármegye`;
    hu1_items.push([g, en, endo, false]);
  }
  await iwb.fillEnvelopeHoles(hu1_items, hu_env, 0.15);
  await emitDefactoClippedSlice(out, excluded, proxy, meta, hu1_items, "MAG_HU_IW_L1", t_iw0, ts(1950, 1, 1), 1, hu_src, hu_sids, 0.002, 10.0, { 7150: hu46_mask });
  let hu_jar = loadGeojsonFeatures(findGeojson("gista_hungary_1910_jarasok_districts_wgs84.geojson"));
  let hu2_items = [];
  for (let i = 0; i < hu_jar.length; i++) {
    let nm = cleanName((hu_jar[i].properties || {}).JarasNev || "");
    let g = await repairGeom(hu_jar[i].geometry);
    if (nm && g) hu2_items.push([g, `${nm} District`, `${nm} járás`, false]);
  }
  await iwb.fillEnvelopeHoles(hu2_items, hu_env, 0.15);
  await emitDefactoClippedSlice(out, excluded, proxy, meta, hu2_items, "MAG_HU_IW_L2", t_iw0, ts(1950, 1, 1), 2, hu_src, hu_sids, 0.003, 2.0, { 7150: hu46_mask });

  // 8. Romania (1940-1968) & Transnistria Governorate (7269, 1941-1944)
  let ro_src = sc.cleanSourceString(meta.sources.ro_rohgis);
  let ro_sids = await collectSidsAtPointsExact(proxy, [[26.10, 44.43]], ts(1940, 6, 28), ts(1968, 1, 1));
  let ro50_mask = await getBasePolityUnion(proxy, 7342, ts(1950, 1, 1));
  let ro_30 = loadGeojsonFeatures(findGeojson("rohgis_rohgis_judete_1930_wgs84.geojson"));
  let ro30_all_gs = [];
  let ro1_items = [];
  for (let i = 0; i < ro_30.length; i++) {
    let jnm = cleanName((ro_30[i].properties || {}).Nume || "");
    let g = await cleanSimpleGeom(ro_30[i].geometry);
    if (jnm && g) { ro30_all_gs.push(g); ro1_items.push([g, `${jnm} County`, `Județul ${jnm}`, false]); }
  }
  let ro30_full_u = await unionGeoms(ro30_all_gs);
  let ro_env = await unionGeoms([ro30_full_u, await getBasePolityUnion(proxy, 6650, ts(1941, 11, 15)), ro50_mask].filter(Boolean));
  await iwb.fillEnvelopeHoles(ro1_items, ro_env, 0.15);
  let ro_bess_seam = [];
  let bess_seam_set = new Set(["Hotin County", "Soroca County", "Orhei County", "Lăpușna County", "Tighina County", "Cetatea Albă County", "Ismail County"]);
  for (let [g_r, en_r, end_r] of ro1_items) {
    if (!bess_seam_set.has(en_r)) continue;
    let dr = ro30_full_u ? await diffGeom(g_r, ro30_full_u) : null;
    if (dr && (await approxKm2(dr)) >= 20.0) ro_bess_seam.push([dr, en_r, end_r, false]);
  }
  if (ro_bess_seam.length > 0) await emitDefactoClippedSlice(out, excluded, proxy, meta, ro_bess_seam, "MAG_RO_BESS_SEAM", ts(1918, 12, 1), ts(1940, 6, 28), 1, ro_src, [6650], 0.002, 10.0);
  await emitDefactoClippedSlice(
    out, excluded, proxy, meta, ro1_items, "MAG_RO_40_68",
    ts(1940, 6, 28), ts(1968, 1, 1), 1, ro_src, ro_sids, 0.002, 10.0, { 7150: ro50_mask }
  );

  let ro_pl = loadGeojsonFeatures(findGeojson("rohgis_rohgis_plasi_1929_1933_wgs84.geojson"));
  let ro2_items = [];
  for (let i = 0; i < ro_pl.length; i++) {
    let nm = cleanName((ro_pl[i].properties || {}).Nume || "");
    let g = await repairGeom(ro_pl[i].geometry);
    if (nm && g) ro2_items.push([g, `${nm} Plasa`, `Plasa ${nm}`, false]);
  }
  await emitDefactoClippedSlice(
    out, excluded, proxy, meta, ro2_items, "MAG_RO_PL_40_50",
    ts(1940, 6, 28), ts(1950, 1, 1), 2, ro_src, ro_sids, 0.003, 2.0, { 7150: ro50_mask }
  );

  //Transnistria (7269) 13 Judete
  let tr_pol = await getBasePolityUnion(proxy, 7269, ts(1942, 6, 1));
  if (tr_pol) {
    let tr_src = sc.cleanSourceString([meta.sources.ohm_adm_boundaries, meta.sources.gb_ukr_adm2]);
    let tr_3_gs = [];
    let tr_items = [];
    for (let i = 0; i < ohm_occ.length; i++) {
      let nm = cleanName((ohm_occ[i].properties || {}).name || "");
      if (nm.indexOf("Jugastru") !== -1 || nm.indexOf("Moghilău") !== -1 || nm.indexOf("Tulcin") !== -1) {
        let g = await cleanSimpleGeom(ohm_occ[i].geometry);
        if (g) {
          let gc = await clipGeom(g, tr_pol);
          if (gc) {
            tr_3_gs.push(gc);
            let stem = nm.replace(/^Jude[țt]ul\s+/i, "").trim();
            tr_items.push([gc, `${stem} County`, `Județul ${stem}`, false]);
          }
        }
      }
    }
    let tr_3_u = await unionGeoms(tr_3_gs);
    let tr_rem_zone = tr_3_u ? await diffGeom(tr_pol, tr_3_u) : tr_pol;
    let ukr_a2 = loadGeojsonFeatures(findGeojson("geoboundaries_ukr_adm2.geojson"));
    let mda_a1 = loadGeojsonFeatures(findGeojson("geoboundaries_mda_adm1.geojson"));
    let tr_def = iw.transnistria_judete || {};
    let tr_rem_parts = [];

    for (let jnm of Object.keys(tr_def)) {
      let def = tr_def[jnm];
      let gs = [];
      let utoks = (def.ukr || []).map((arg0_s) => arg0_s.toLowerCase());
      for (let i = 0; i < ukr_a2.length; i++) {
        let nm = cleanName((ukr_a2[i].properties || {}).shapeName || "").toLowerCase();
        if (utoks.some((arg0_t) => nm.indexOf(arg0_t) !== -1)) {
          let g = await cleanSimpleGeom(ukr_a2[i].geometry);
          if (g) gs.push(g);
        }
      }
      if (def.trans_band) {
        for (let i = 0; i < mda_a1.length; i++) {
          let sn = cleanName((mda_a1[i].properties || {}).shapeName || "");
          if (sn === "Transnistria" || (def.mda || []).indexOf(sn) !== -1) {
            let g = await cleanSimpleGeom(mda_a1[i].geometry);
            if (g) {
              let band = GeosFramework.makeBox(28.0, def.trans_band[0], 30.2, def.trans_band[1]);
              let gc = await clipGeom(g, band);
              if (gc) gs.push(gc);
            }
          }
        }
      }
      let ug = await unionGeoms(gs);
      if (ug && tr_rem_zone) {
        let clipped = await clipGeom(ug, tr_rem_zone);
        if (clipped && (await approxKm2(clipped)) >= 20.0) tr_rem_parts.push([jnm, def.endonym, clipped]);
      }
    }
    let covered_tr = await unionGeoms(tr_3_gs.concat(tr_rem_parts.map((arg0_p) => arg0_p[2])));
    let uncov_tr = covered_tr ? await diffGeom(tr_pol, covered_tr) : null;
    if (uncov_tr && (await approxKm2(uncov_tr)) >= 15.0 && tr_rem_parts.length > 0) {
      let split_u = mc.splitPolygons(uncov_tr);
      let ctrs_tr = [];
      for (let i = 0; i < tr_rem_parts.length; i++) {
        let c = await GeosFramework.centroid(tr_rem_parts[i][2]);
        if (c) ctrs_tr.push([i, Array.isArray(c) ? c[0] : c.coordinates[0], Array.isArray(c) ? c[1] : c.coordinates[1]]);
      }
      for (let p of split_u) {
        if ((await approxKm2(p)) < 5.0) continue;
        let pc = await GeosFramework.centroid(p);
        if (!pc) continue;
        let pc_x = Array.isArray(pc) ? pc[0] : pc.coordinates[0];
        let pc_y = Array.isArray(pc) ? pc[1] : pc.coordinates[1];
        let best_i = 0;
        let best_d = Infinity;
        for (let [idx_c, cx, cy] of ctrs_tr) {
          let d = (cx - pc_x)*(cx - pc_x) + (cy - pc_y)*(cy - pc_y);
          if (d < best_d) { best_d = d; best_i = idx_c; }
        }
        tr_rem_parts[best_i][2] = await unionGeoms([tr_rem_parts[best_i][2], p]);
      }
    }
    for (let [jnm, endo, g] of tr_rem_parts) tr_items.push([g, jnm, endo, false]);
    let ro_tr_mask = ro30_full_u ? await diffGeom(tr_pol, ro30_full_u) : tr_pol;
    await emitDefactoClippedSlice(
      out, excluded, proxy, meta, tr_items, "MAG_TRANSNISTRIA",
      ts(1941, 8, 19), ts(1944, 4, 15), 1, tr_src, [7269, 6607, 6650], 0.002, 15.0, { 6607: tr_pol, 6650: ro_tr_mask }
    );
  }

  // 9. Yugoslavia Banovinas (1929-1941), Axis Partition (1941-1945), DF Yugoslavia (1945), & ADM2 (1919-1946)
  let yu_src = sc.cleanSourceString(meta.sources.yu_sfry);
  let ban_res = await dissolveYugGroups(yug_by_key, iw.yug53_to_banovina_1929 || {});
  let ban29_items = [];
  for (let [nm, entry] of ban_res.groups.entries()) ban29_items.push([entry.geom, nm, entry.endonym, false]);
  await emitDefactoClippedSlice(out, excluded, proxy, meta, ban29_items, "MAG_YU_BAN29", ts(1929, 10, 3), ts(1939, 8, 26), 1, yu_src, [7061, 7185], 0.002, 15.0);

  let cro_adds = new Set(iw.banovina_croatia_additions_1939 || []);
  let ban39_def = {};
  let sav_lit = { endonym: "Banovina Hrvatska", isos: [], items: [] };
  for (let [bnm, def] of Object.entries(iw.yug53_to_banovina_1929 || {})) {
    if (bnm === "Sava Banovina" || bnm === "Littoral Banovina") {
      for (let it of (def.items || [])) sav_lit.items.push(it);
    } else {
      ban39_def[bnm] = {
        endonym: def.endonym,
        isos: def.isos || [],
        items: (def.items || []).filter((arg0_i) => !cro_adds.has(arg0_i))
      };
    }
  }
  for (let it of cro_adds) sav_lit.items.push(it);
  ban39_def["Banovina of Croatia"] = sav_lit;
  let ban39_res = await dissolveYugGroups(yug_by_key, ban39_def);
  let ban39_items = [];
  for (let [nm, entry] of ban39_res.groups.entries()) ban39_items.push([entry.geom, nm, entry.endonym, false]);
  await emitDefactoClippedSlice(out, excluded, proxy, meta, ban39_items, "MAG_YU_BAN39", ts(1939, 8, 26), ts(1941, 4, 20), 1, yu_src, [7185], 0.002, 15.0);

  let ndh_res = await dissolveYugGroups(yug_by_key, iw.ndh_velike_zupe || {});
  let ndh_items = [];
  for (let [nm, entry] of ndh_res.groups.entries()) ndh_items.push([entry.geom, nm, entry.endonym, false]);
  let bia_u = await unionGeoms((await Promise.all(ohm_occ.filter((arg0_f) => cleanName((arg0_f.properties || {}).name || "") === "Bezirk Bialystok").map((arg0_f) => cleanSimpleGeom(arg0_f.geometry)))).filter(Boolean));
  await iwb.emitIwPartBBridges(out, excluded, proxy, meta, {
    balt_all: balt_all, balt_src: balt_src, bia_u: bia_u, ee_items: ee_items, hrv_u: hrv_u, hu1_items: hu1_items, it36_u: it36_u,
    ohm_occ: ohm_occ, ohm_src: ohm_src, ost_balt_u: ost_balt_u, rk_ukr_u: rk_ukr_u, rk_wr_u: rk_wr_u,
    ro_30: ro_30, ro50_mask: ro50_mask, ro_src: ro_src, svn_u: svn_u, ukr_a2_u: ukr_a2_u, yu2_items: yu2_items, yu_src: yu_src
  });

  await emitDefactoClippedSlice(out, excluded, proxy, meta, ndh_items, "MAG_NDH_ZUPA", ts(1941, 4, 10), ts(1945, 5, 8), 1, yu_src, [7259, 7281, 7275], 0.002, 10.0);

  let srb_res = await dissolveYugGroups(yug_by_key, iw.serbia_1941_okruzi || {});
  let srb41_items = [];
  for (let [nm, entry] of srb_res.groups.entries()) srb41_items.push([entry.geom, nm, entry.endonym, false]);
  await emitDefactoClippedSlice(out, excluded, proxy, meta, srb41_items, "MAG_SRB_OKR41", ts(1941, 4, 20), ts(1944, 12, 31), 1, yu_src, [7262, 7270], 0.002, 10.0);

  let sand_keys = new Set(["SRB:PRIBOJSKI", "SRB:ZLATARSKI", "SRB:MILESEVSKI", "SRB:SJENICKI", "SRB:STAVICKI", "SRB:DEZEVSKI"]);
  let sand_gs = [];
  for (let sk of sand_keys) {
    if (yug_by_key.has(sk)) sand_gs.push(yug_by_key.get(sk).geom);
  }
  let sandzak_u = await unionGeoms(sand_gs);
  let mne_41_items = [];
  if (mne_u) mne_41_items.push([mne_u, "Montenegro", "Crna Gora / Црна Гора", false]);
  if (sandzak_u) mne_41_items.push([sandzak_u, "Sandžak", "Санџак / Sandžak", false]);
  if (mne_41_items.length > 0) {
    await emitDefactoClippedSlice(out, excluded, proxy, meta, mne_41_items, "MAG_MNE_41", ts(1941, 4, 17), ts(1945, 1, 1), 1, yu_src, [7261, 7284], 0.002, 15.0);
  }

  //DF Yugoslavia (7287/7150, late 1944 - 1946-01-31) + Yugoslavia ADM2
  let sfry_rep = loadGeojsonFeatures(findGeojson("ohm_sfry_yugoslavia_republics_provinces_1946_1991_wgs84.geojson"));
  let kos_u = await unionGeoms((await Promise.all(sfry_rep.filter((arg0_f) => String((arg0_f.properties || {}).name || "").toLowerCase().indexOf("kosovo") !== -1).map((arg0_f) => cleanSimpleGeom(arg0_f.geometry)))).filter(Boolean));
  let voj_u = await unionGeoms((await Promise.all(sfry_rep.filter((arg0_f) => String((arg0_f.properties || {}).name || "").toLowerCase().indexOf("vojvodina") !== -1).map((arg0_f) => cleanSimpleGeom(arg0_f.geometry)))).filter(Boolean));
  let bih_u = await unionGeoms(bih_all_gs);
  let mkd_u = await unionGeoms(mkd_all_gs);
  let srb_all_u = await unionGeoms(srb_all_gs);
  let yug_all_u = await unionGeoms([svn_u, hrv_u, bih_u, mne_u, mkd_u, srb_all_u].filter(Boolean));
  let yug_7282_mask = (yug_all_u && it36_u) ? await diffGeom(yug_all_u, it36_u) : yug_all_u;
  await emitDefactoClippedSlice(
    out, excluded, proxy, meta, yu2_items, "MAG_YU53_IW_L2", t_iw0, ts(1946, 1, 31), 2, yu_src,
    [7061, 7185, 7259, 7281, 7262, 7261, 7284, 7287, 7270, 7275, 7282, 7150], 0.003, 2.0, { 7150: yug_all_u, 7282: yug_7282_mask }
  );
  let srb_ex = await unionGeoms([kos_u, voj_u].filter(Boolean));
  let srb_prop = (srb_all_u && srb_ex) ? await diffGeom(srb_all_u, srb_ex) : srb_all_u;
  let dfy_items = [
    [svn_u, "FD Slovenia", "Federalna Slovenija"], [hrv_u, "FD Croatia", "Federalna Hrvatska"],
    [bih_u, "FD Bosnia and Herzegovina", "Federalna Bosna i Hercegovina"], [mne_u, "FD Montenegro", "Federalna Crna Gora"],
    [mkd_u, "FD Macedonia", "Демократска Федерална Македонија"], [srb_prop, "FD Serbia", "Federalna Srbija"],
    [voj_u, "Autonomous Province of Vojvodina", "Autonomna Pokrajina Vojvodina"], [kos_u, "Autonomous Kosovo-Metohija Region", "Autonomna Kosovsko-Metohijska Oblast"]
  ].filter((arg0_x) => Boolean(arg0_x[0])).map((arg0_x) => [arg0_x[0], arg0_x[1], arg0_x[2], false]);
  await emitDefactoClippedSlice(out, excluded, proxy, meta, dfy_items, "MAG_YU_DF45", ts(1943, 11, 29), ts(1946, 1, 31), 1, yu_src, [7287, 7150], 0.002, 15.0, { 7150: yug_all_u });

  // 10. Bulgaria (1913-1949), Greece (1941-1944 & Dodecanese), Albania (1912-1945)
  let bg_n3_by_id = {};
  let bg_all_gs = [];
  for (let i = 0; i < n3_24.length; i++) {
    let pr = n3_24[i].properties || {};
    if (pr.CNTR_CODE === "BG") {
      let g = await cleanSimpleGeom(n3_24[i].geometry);
      if (g) {
        bg_n3_by_id[pr.NUTS_ID] = g;
        bg_all_gs.push(g);
      }
    }
  }
  let bg50_base = await getBasePolityUnion(proxy, 7325, ts(1950, 1, 1));
  let bg_ex_u = await unionGeoms([ro50_mask, yug_all_u].filter(Boolean));
  let bg50_mask = (bg50_base && bg_ex_u) ? await diffGeom(bg50_base, bg_ex_u) : bg50_base;
  let bg40_pol = await getBasePolityUnion(proxy, 6917, ts(1940, 10, 1));
  let bg_env = await unionGeoms([bg40_pol, bg50_mask].filter(Boolean));
  let buildBgGroups = async (arg0_def) => {
    let list = [];
    for (let [nm, info] of Object.entries(arg0_def || {})) {
      let gs = (info.nuts || []).map((arg0_k) => bg_n3_by_id[arg0_k]).filter(Boolean);
      let ug = await unionGeoms(gs);
      if (ug) list.push([ug, nm, info.endonym, false]);
    }
    await iwb.fillEnvelopeHoles(list, bg_env, 0.16);
    //Return statement
    return list;
  };
  let bg_ok_19 = await buildBgGroups(iw.bg_okrazi_1919);
  let bg_ob_34 = await buildBgGroups(iw.bg_oblasti_1934);
  let mk_srb_annex = [];
  for (let [, rec] of yug_by_key.entries()) {
    if (rec.iso === "MKD" || rec.iso === "SRB") mk_srb_annex.push(rec.geom);
  }
  let skopje_gs = [];
  let bitola_gs = [];
  for (let g of mk_srb_annex) {
    let c = await GeosFramework.centroid(g);
    let cy = c ? (Array.isArray(c) ? c[1] : c.coordinates[1]) : 42.0;
    if (c && cy < 41.55) bitola_gs.push(g);
    else skopje_gs.push(g);
  }
  let bg_annex_items = [];
  for (let [an_en, an_end, gs] of [
    ["Skopje Oblast", "Скопска област", skopje_gs],
    ["Bitola Oblast", "Битолска област", bitola_gs]
  ]) {
    let ug = await unionGeoms(gs);
    if (ug && bg40_pol) ug = await diffGeom(ug, bg40_pol);
    if (ug && (await approxKm2(ug)) >= 150.0) bg_annex_items.push([ug, an_en, an_end, false]);
  }
  let bel_gs = [];
  for (let i = 0; i < n3_24.length; i++) {
    let pr = n3_24[i].properties || {};
    let nid = String(pr.NUTS_ID || "");
    if (nid.startsWith("EL51") || nid.startsWith("EL52")) {
      let g = await cleanSimpleGeom(n3_24[i].geometry);
      if (g) bel_gs.push(g);
    }
  }
  let bel_u = await unionGeoms(bel_gs);
  if (bel_u && bg40_pol) bel_u = await diffGeom(bel_u, bg40_pol);
  if (bel_u && (await approxKm2(bel_u)) >= 150.0) {
    bg_annex_items.push([bel_u, "Belomorie Oblast", "Беломорска област", false]);
  }
  let bg_annex_u = await unionGeoms(bg_annex_items.map((arg0_x) => arg0_x[0]));
  for (let x of bg_ob_34) if (bg_annex_u) x[0] = (await diffGeom(x[0], bg_annex_u)) || x[0];
  await emitDefactoClippedSlice(out, excluded, proxy, meta, bg_ok_19, "MAG_BG_OKR19", ts(1913, 8, 10), ts(1934, 5, 19), 1, nuts_src, [6917, 6692], 0.002, 15.0);
  await emitDefactoClippedSlice(out, excluded, proxy, meta, bg_ob_34, "MAG_BG_OBL34", ts(1934, 5, 19), ts(1949, 1, 1), 1, nuts_src, [6917, 6692, 7150, 7291, 7325], 0.002, 15.0, { 7150: bg50_mask });
  await emitDefactoClippedSlice(out, excluded, proxy, meta, bg_annex_items, "MAG_BG_ANNEX41", ts(1941, 4, 20), ts(1944, 9, 9), 1, nuts_src, [6917, 6692], 0.002, 25.0);

  //Greece Axis Occupation (1941-04-27..1944-10-18) & Dodecanese Islands (1919-1947)
  let el3_map = meta.el_nuts3_english || {};
  let el_att_gs = [];
  let el_occ_items = [];
  let dodec_gs = [];
  let el_all_gs = [];
  for (let i = 0; i < n3_24.length; i++) {
    let pr = n3_24[i].properties || {};
    if (pr.CNTR_CODE !== "EL") continue;
    let nid = String(pr.NUTS_ID || "");
    let g = await cleanSimpleGeom(n3_24[i].geometry);
    if (!g) continue;
    el_all_gs.push(g);
    if (nid === "EL421") { dodec_gs.push(g); continue; }
    if (nid.startsWith("EL30")) { el_att_gs.push(g); continue; }
    let raw = cleanName(pr.NUTS_NAME || "");
    let en = el3_map[nid] ? el3_map[nid].name : raw;
    let end = el3_map[nid] ? el3_map[nid].endonym : raw;
    el_occ_items.push([g, en, end, false]);
  }
  if (el_att_gs.length > 0) el_occ_items.push([await unionGeoms(el_att_gs), "Attica", "Αττική", false]);
  let el_u = await unionGeoms(el_all_gs);
  await emitDefactoClippedSlice(
    out, excluded, proxy, meta, el_occ_items, "MAG_EL_WW2",
    ts(1941, 4, 27), ts(1944, 10, 18), 1, nuts_src, [7264, 7265, 7253, 7299, 6206, 7157, 6607], 0.002, 10.0, { 6607: el_u }
  );
  if (dodec_gs.length > 0) {
    let dod_u = await unionGeoms(dodec_gs);
    await emitDefactoClippedSlice(
      out, excluded, proxy, meta, [[dod_u, "Dodecanese Islands", "Δωδεκάνησα / Isole Italiane dell'Egeo", true]],
      "MAG_EL_DODEC", t_iw0, ts(1947, 2, 10), 1, nuts_src, [6932, 6607, 7299], 0.002, 5.0, { 6607: dod_u }
    );
  }

  //Albania (1912-1946) including 1919-20 occupations (6990, 3709, 6206), Italian Protectorate / German Occupation, & 1945 DGA (7293)
  await iwb.emitAlbaniaWw2(out, excluded, proxy, meta, {
    al_map: meta.albania_qarku || {}, kos_u: kos_u, mkd_u: mkd_u, mne_u: mne_u, n3_24: n3_24, nuts_src: nuts_src, sandzak_u: sandzak_u
  });
  await iwb.emitGreeceAndIomBridges(out, excluded, proxy, meta, { n3_24: n3_24 });
  await iw_fill.emitIwAdm23Fill(out, excluded, proxy, meta, {
    balt_all: balt_all, balt_src: balt_src, bg50_mask: bg50_mask, dk_mask_u: dk_mask_u, fr3_items: fr3_items,
    hrv_u: hrv_u, hu2_items: hu2_items, hu46_mask: hu46_mask, hu_sids: hu_sids, it36_u: it36_u, lu3_items: lu3_items,
    lu_src: lu_src, ohm_src: ohm_src, ro50_mask: ro50_mask, sk_full_u: sk_full_u, svn_u: svn_u,
    yu2_items: yu2_items, yu_src: yu_src, yug_7282_mask: yug_7282_mask, yug_all_u: yug_all_u
  });
}

module.exports = {
  dissolveYugGroups: dissolveYugGroups,
  extractInterwarWw2PartB: extractInterwarWw2PartB
};
