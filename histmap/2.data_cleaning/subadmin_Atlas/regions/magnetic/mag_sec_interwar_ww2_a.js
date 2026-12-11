"use strict";

/**
 * MAGNETIC section 10 extractor: 1919-1949 Germany, Austria, Czechoslovakia, and Poland (ADM1-ADM3).
 * @module magnetic/mag_sec_interwar_ww2_a
 */

let lib = require("../region_extractor_lib");
let mc = require("./mag_common");
let iwc = require("./mag_iw_common");
let iwb = require("./mag_iw_bridges");

let GeosFramework = lib.GeosFramework;
let approxKm2 = lib.approxKm2;
let cleanMpidrName = iwc.cleanMpidrName;
let cleanName = mc.cleanName;
let cleanSimpleGeom = mc.cleanSimpleGeom;
let clipGeom = mc.clipGeom;
let diffGeom = iwc.strictDiffGeom;
let emitDefactoClippedSlice = iwc.emitDefactoClippedSlice;
let findGeojson = mc.findGeojson;
let getIwTables = iwc.getIwTables;
let loadGeojsonFeatures = mc.loadGeojsonFeatures;
let parseOhmTs = iwc.parseOhmTs;
let repairGeom = lib.repairGeom;
let resolveDeAdm1Name = iwc.resolveDeAdm1Name;
let sc = lib.sc;
let ts = lib.ts;
let unionGeoms = mc.unionGeoms;


/**
 * Extracts 1919-1949 Germany & Austria ADM1/ADM2/ADM3, Czechoslovakia/Protectorate, and Poland/GG/Bialystok.
 * @alias magnetic.mag_sec_interwar_ww2_a.extractInterwarWw2PartA
 * @param {Array<Object>} arg0_out
 * @param {Array<Object>} arg1_excluded
 * @param {Object} arg2_proxy
 * @param {Object} arg3_meta
 * @returns {Promise<void>}
 */
async function extractInterwarWw2PartA (arg0_out, arg1_excluded, arg2_proxy, arg3_meta) {
  //Convert from parameters
  let excluded = arg1_excluded;
  let meta = arg3_meta;
  let out = arg0_out;
  let proxy = arg2_proxy;

  //Declare local instance variables.
  let base_idx = proxy.base || proxy;
  let iw = getIwTables();
  let spell_fix = iw.mpidr_spelling_fix || {};
  let t_end_de = ts(1949, 5, 23);
  let t_end_gdr = ts(1949, 10, 7);
  let t_nazi = ts(1933, 1, 30);
  let t_start_iw = ts(1919, 1, 1);
  let t_ve = ts(1945, 5, 8);

  let de_adm1_sids = [7049, 4934, 3709, 5490, 6973, 7139, 7100, 7122, 7097, 7200, 7227, 7150, 7168, 7313, 7071];
  let ohm_src = sc.cleanSourceString(meta.sources.ohm_adm_boundaries);
  let bkg_src = sc.cleanSourceString(meta.sources.de_bkg_coldwar);
  let cz_src = sc.cleanSourceString(meta.sources.cz_hgis);
  let pl_src = sc.cleanSourceString(meta.sources.ihpan_iirp);
  let prl_src = sc.cleanSourceString(meta.sources.ihpan_prl);
  let de_rb_src = sc.cleanSourceString([meta.sources.ohm_adm_boundaries, meta.sources.de_empire_1871]);
  let de_kr_src = sc.cleanSourceString([meta.sources.de_mpidr_1871, meta.sources.de_weimar, meta.sources.ohm_adm_boundaries]);

  //Load raw OHM files
  let ohm_de1 = loadGeojsonFeatures(findGeojson("ohm_de_1919_1946_adm1.geojson"));
  let ohm_occ = loadGeojsonFeatures(findGeojson("ohm_occupied_europe_1939_1946.geojson"));
  let n2_feats = loadGeojsonFeatures(findGeojson("eurostat_nuts2_2021_10m.geojson"));

  let at_n2_by_id = {};
  let at_l_map = meta.at_laender_en || {};
  let at_union_gs = [];
  for (let i = 0; i < n2_feats.length; i++) {
    let nid = String((n2_feats[i].properties || {}).id || "");
    if (nid.startsWith("AT") && n2_feats[i].geometry) {
      let g = await cleanSimpleGeom(n2_feats[i].geometry);
      if (g) {
        at_n2_by_id[nid] = [cleanName((n2_feats[i].properties || {}).na || ""), g];
        at_union_gs.push(g);
      }
    }
  }
  let at_union = await unionGeoms(at_union_gs);

  //Build Poland 1945 Recovered Territories & PRL land mask + Austria union to isolate 7150/7168 Germany
  let pl_rec_gs = [];
  let pl_rec_names = new Set([
    "Okręg Śląsk Opolski (I)", "Okręg Dolny Śląsk (II)",
    "Okręg Pomorze Zachodnie (III)", "Okręg mazurski (IV)"
  ]);
  for (let i = 0; i < ohm_occ.length; i++) {
    let nm = cleanName((ohm_occ[i].properties || {}).name || "");
    if (pl_rec_names.has(nm) && ohm_occ[i].geometry) {
      let g = await cleanSimpleGeom(ohm_occ[i].geometry);
      if (g) pl_rec_gs.push(g);
    }
  }
  let pl_prl50 = loadGeojsonFeatures(findGeojson("ihpan_prl_1950_17voivodeships.geojson"));
  let pl_prl_gs = [];
  for (let i = 0; i < pl_prl50.length; i++) {
    if (pl_prl50[i].geometry) {
      let g = await cleanSimpleGeom(pl_prl50[i].geometry);
      if (g) pl_prl_gs.push(g);
    }
  }
  let pl_rec_u = await unionGeoms(pl_rec_gs);
  let pl_post45_u = await unionGeoms(pl_prl_gs.concat(pl_rec_gs));
  let de_post_east_box = GeosFramework.makeBox(8.5, 47.0, 15.15, 55.2);
  let de_ex_union = await unionGeoms([pl_post45_u, at_union].filter(Boolean));
  let de_7150_mask = de_ex_union ? await diffGeom(de_post_east_box, de_ex_union) : de_post_east_box;
  let de_sid_masks = { 7150: de_7150_mask, 7168: de_7150_mask };

  // 1. Germany ADM1 (1919-1949)
  let at_reich_names = new Set([
    "Reichsgau Kärnten", "Reichsgau Oberdonau", "Reichsgau Salzburg",
    "Reichsgau Steiermark", "Reichsgau Tirol-Vorarlberg"
  ]);
  let skip_de_l3 = new Set([
    "Alpen- und Donau-Reichsgaue", "Gau Baden", "Gau Baden-Elsaß",
    "Gau Westmark", "Land Österreich", "Ostmark", "Fürstentum Reuß jüngerer Linie"
  ]);
  let gau_baden_elsass_g = null;
  let baden_ww2_g = null;
  let ostmark_g = null;
  let austria_5gaue_gs = [];
  let berlin_20_g = null;
  let bremen_39_g = null;
  let danzig_free_g = null;
  let grenzmark_de1_g = null;
  let hessen_pfalz_g = null;
  let rh_hessen_nassau_g = null;
  let sudeten_g = null;
  let wuerrt_g = null;
  let lux_cdz_g = null;
  let loth_cdz_g = null;
  let elsass_cdz_g = null;
  let dw_westpr_g = null;
  let warthe_g = null;
  let posen_rb_g = null;
  let kalisch_rb_g = null;
  let litz_rb_g = null;
  let at_by_raw_name = new Map();
  let by_raw_name = new Map();

  for (let i = 0; i < ohm_de1.length; i++) {
    let ft = ohm_de1[i];
    let p = ft.properties || {};
    let nm = cleanName(p.name || "");
    if (!nm || !ft.geometry) continue;
    let g = await cleanSimpleGeom(ft.geometry);
    if (!g) continue;

    if (nm === "Gau Baden-Elsaß") gau_baden_elsass_g = g;
    if (nm === "Baden" && String(p.start_date || "").startsWith("1918")) baden_ww2_g = g;
    if (nm === "Ostmark" && String(p.start_date || "").startsWith("1939")) ostmark_g = g;
    if (["Reichsgau Oberdonau", "Reichsgau Salzburg", "Reichsgau Tirol-Vorarlberg"].indexOf(nm) !== -1) {
      austria_5gaue_gs.push(g);
    }
    if ((nm === "Reichsgau Steiermark" || nm === "Reichsgau Kärnten") && String(p.start_date || "").startsWith("1939")) {
      austria_5gaue_gs.push(g);
    }
    if (nm === "Berlin" && String(p.start_date || "").startsWith("1920")) berlin_20_g = g;
    if (nm === "Bremen") bremen_39_g = g;
    if (nm === "Reichsgau Sudetenland") sudeten_g = g;
    if (nm === "Württemberg") wuerrt_g = g;
    if (nm === "CdZ-Gebiet Luxemburg") lux_cdz_g = g;
    if (nm === "CdZ-Gebiet Lothringen") loth_cdz_g = g;
    if (nm === "Reichsgau Danzig-Westpreußen") dw_westpr_g = g;
    if (nm === "Reichsgau Wartheland") warthe_g = g;
    if (nm === "Grenzmark Posen-Westpreußen") grenzmark_de1_g = g;
    if (nm === "Hessen-Pfalz") hessen_pfalz_g = g;
    if (nm === "Rheinland-Hessen-Nassau") rh_hessen_nassau_g = g;
    if (nm === "Freie Stadt Danzig" && (!danzig_free_g || String(p.start_date || "").startsWith("1920-12-24"))) {
      danzig_free_g = g;
    }

    if (skip_de_l3.has(nm)) continue;
    let raw_sd = String(p.start_date || "").trim();
    let raw_ed = String(p.end_date || "").trim();
    let sd = parseOhmTs(raw_sd, ts(1900));
    let ed = parseOhmTs(raw_ed, t_end_de);
    if (ed <= t_start_iw || sd >= t_end_gdr) continue;
    if (at_reich_names.has(nm)) {
      if (!at_by_raw_name.has(nm)) at_by_raw_name.set(nm, []);
      at_by_raw_name.get(nm).push({ nm: nm, sd: sd, ed: ed, raw_sd: raw_sd, raw_ed: raw_ed, g: g });
      continue;
    }
    if (!by_raw_name.has(nm)) by_raw_name.set(nm, []);
    by_raw_name.get(nm).push({ nm: nm, sd: sd, ed: ed, raw_sd: raw_sd, raw_ed: raw_ed, g: g });
  }

  let de1_items = [];
  let post_extend_names = new Set([
    "Bayern", "Baden", "Württemberg-Baden", "Württemberg-Hohenzollern", "Hessen",
    "Rheinland-Pfalz", "Nordrhein-Westfalen", "Niedersachsen", "Schleswig-Holstein",
    "Hamburg", "Mecklenburg(-Vorpommern)", "Mark Brandenburg", "Provinz Sachsen(-Anhalt)",
    "Freistaat Sachsen", "Thüringen", "Saarprotektorat"
  ]);
  let splitAndPushDe = (arg0_nm, arg1_t0, arg2_t1, arg3_geom) => {
    let cuts = [arg1_t0, arg2_t1];
    if (t_nazi > arg1_t0 && t_nazi < arg2_t1) cuts.push(t_nazi);
    if (t_ve > arg1_t0 && t_ve < arg2_t1) cuts.push(t_ve);
    cuts.sort((a, b) => a - b);
    for (let c = 0; c < cuts.length - 1; c++) {
      let c0 = cuts[c];
      let c1 = cuts[c + 1];
      if (c1 <= c0) continue;
      let [en, endo] = resolveDeAdm1Name(arg0_nm, c0, iw.de_adm1_meta);
      let is_post = c0 >= t_ve;
      let is_ddr = is_post && new Set([
        "Mecklenburg(-Vorpommern)", "Mecklenburg-Vorpommern", "Mark Brandenburg",
        "Provinz Sachsen", "Provinz Sachsen(-Anhalt)", "Freistaat Sachsen", "Thüringen", "Berlin"
      ]).has(arg0_nm);
      let max_cap = is_ddr ? t_end_gdr : t_end_de;
      if (c1 > max_cap) c1 = max_cap;
      if (c1 <= c0) continue;
      de1_items.push({
        geom: arg3_geom,
        name: en,
        endonym: endo,
        t_start: c0,
        t_end: c1,
        group_key: en
      });
    }
  };

  for (let [nm, vers] of by_raw_name.entries()) {
    if (nm === "CdZ-Gebiet Luxemburg" || nm === "CdZ-Gebiet Lothringen") continue;
    let filtered_vers = [];
    for (let i = 0; i < vers.length; i++) {
      let cur = vers[i];
      if (nm === "Rheinprovinz" && cur.raw_sd === "1945-04-30") continue;
      if (nm === "Provinz Sachsen" && cur.raw_sd === "1945-07-17" && cur.raw_ed === "1945-07-23") continue;
      if (nm === "Provinz Pommern" && cur.raw_ed === "1919") cur.ed = ts(1919, 12, 1);
      if (nm === "Provinz Ostpreußen" && cur.raw_sd === "1943-10-20") cur.ed = Math.min(cur.ed, t_ve);
      if (nm === "Saarland" && cur.raw_sd === "1938-04-01") cur.ed = ts(1946, 6, 1);
      if (nm === "Saarland" && cur.raw_sd === "1946-08-01") cur.sd = ts(1946, 6, 1);
      if (nm === "Bayern" && cur.raw_sd === "1945-06-05" && hessen_pfalz_g) {
        let dg_b = await diffGeom(cur.g, hessen_pfalz_g);
        if (dg_b) cur.g = dg_b;
      }
      if (nm === "Hessen" && cur.raw_sd === "1932-10-01" && cur.raw_ed === "1945-09-19" && hessen_pfalz_g) {
        let t_cut = ts(1945, 6, 5);
        let dg_h = await diffGeom(cur.g, hessen_pfalz_g);
        filtered_vers.push({ nm: cur.nm, sd: cur.sd, ed: t_cut, raw_sd: cur.raw_sd, raw_ed: "1945-06-05", g: cur.g });
        filtered_vers.push({ nm: cur.nm, sd: t_cut, ed: cur.ed, raw_sd: "1945-06-05", raw_ed: cur.raw_ed, g: dg_h || cur.g });
        continue;
      }
      if (nm === "Nassau" && cur.raw_sd === "1944-06-01" && cur.raw_ed === "1945-09-19" && rh_hessen_nassau_g) {
        let t_cut = ts(1945, 6, 5);
        let dg_n = await diffGeom(cur.g, rh_hessen_nassau_g);
        filtered_vers.push({ nm: cur.nm, sd: cur.sd, ed: t_cut, raw_sd: cur.raw_sd, raw_ed: "1945-06-05", g: cur.g });
        filtered_vers.push({ nm: cur.nm, sd: t_cut, ed: cur.ed, raw_sd: "1945-06-05", raw_ed: cur.raw_ed, g: dg_n || cur.g });
        continue;
      }
      if (nm === "Berlin" && cur.raw_ed === "1945") cur.ed = t_end_gdr;
      if (nm === "Mark Brandenburg" && cur.raw_sd === "1945") {
        cur.sd = ts(1945, 7, 8);
        cur.ed = t_end_gdr;
      }
      if (nm === "Bayern" && cur.raw_sd === "1946") {
        cur.sd = ts(1946, 8, 30);
        cur.ed = t_end_de;
      }
      if (nm === "Nordrhein") cur.ed = Math.min(cur.ed, ts(1946, 8, 23));
      if (nm === "Rheinprovinz" && cur.raw_sd === "1940-06-01") cur.ed = ts(1945, 6, 5);
      if (nm === "Hohenzollerische Lande" && cur.raw_ed === "1945-10") cur.ed = ts(1945, 12, 1);
      filtered_vers.push(cur);
    }
    filtered_vers.sort((a, b) => a.sd - b.sd);
    for (let i = 0; i < filtered_vers.length; i++) {
      let cur = filtered_vers[i];
      let s0 = Math.max(t_start_iw, cur.sd);
      let s1 = Math.min(t_end_gdr, cur.ed);
      if (i > 0) {
        let prev_ed = filtered_vers[i - 1]._final_ed;
        if (prev_ed && s0 < prev_ed) s0 = prev_ed;
        if (prev_ed && s0 > prev_ed && (s0 - prev_ed) < 95*1440) {
          filtered_vers[i - 1]._final_ed = s0;
        }
      }
      if (i === filtered_vers.length - 1 && post_extend_names.has(nm)) {
        let is_ddr = ["Mecklenburg(-Vorpommern)", "Mark Brandenburg", "Provinz Sachsen(-Anhalt)", "Freistaat Sachsen", "Thüringen"].indexOf(nm) !== -1;
        s1 = is_ddr ? t_end_gdr : t_end_de;
      }
      cur._final_sd = s0;
      cur._final_ed = s1;
    }
    for (let i = 0; i < filtered_vers.length; i++) {
      let cur = filtered_vers[i];
      if (cur._final_ed > cur._final_sd) {
        splitAndPushDe(nm, cur._final_sd, cur._final_ed, cur.g);
      }
    }
  }

  //Special bridges for Bremen, Wuerttemberg, Sudetenland; isolate CdZ Elsass/Lothringen (7200) & Luxemburg (6607/7200)
  if (bremen_39_g) splitAndPushDe("Bremen", ts(1939, 1, 1), t_end_de, bremen_39_g);
  if (wuerrt_g) splitAndPushDe("Württemberg", t_ve, ts(1945, 12, 1), wuerrt_g);
  if (sudeten_g) {
    de1_items.push({
      geom: sudeten_g,
      name: "Sudetenland",
      endonym: "Reichsgau Sudetenland",
      t_start: ts(1938, 10, 10),
      t_end: ts(1939, 5, 1),
      group_key: "Reichsgau Sudetenland"
    });
  }
  let cdz_al_items = [];
  if (gau_baden_elsass_g && baden_ww2_g) {
    let elsass_g = await diffGeom(gau_baden_elsass_g, baden_ww2_g);
    if (elsass_g && (await approxKm2(elsass_g)) >= 500.0) {
      elsass_cdz_g = elsass_g;
      let [en_e, end_e] = resolveDeAdm1Name("CdZ-Gebiet Elsass", ts(1941), iw.de_adm1_meta);
      cdz_al_items.push({ geom: elsass_g, name: en_e, endonym: end_e, t_start: ts(1940, 6, 25), t_end: t_ve, group_key: en_e });
    }
  }
  if (loth_cdz_g) {
    let [en_lo, end_lo] = resolveDeAdm1Name("CdZ-Gebiet Lothringen", ts(1941), iw.de_adm1_meta);
    cdz_al_items.push({ geom: loth_cdz_g, name: en_lo, endonym: end_lo, t_start: ts(1940, 6, 25), t_end: t_ve, group_key: en_lo });
  }
  if (cdz_al_items.length > 0) {
    await emitDefactoClippedSlice(out, excluded, proxy, meta, cdz_al_items, "MAG_DE_CDZ_AL", ts(1940, 6, 25), t_ve, 1, ohm_src, [7200], 0.002, 12.0);
  }
  if (lux_cdz_g) {
    let [en_lx, end_lx] = resolveDeAdm1Name("CdZ-Gebiet Luxemburg", ts(1941), iw.de_adm1_meta);
    await emitDefactoClippedSlice(
      out, excluded, proxy, meta,
      [{ geom: lux_cdz_g, name: en_lx, endonym: end_lx, t_start: ts(1940, 5, 10), t_end: ts(1944, 9, 10), group_key: en_lx }],
      "MAG_DE_CDZ_LU", ts(1940, 5, 10), ts(1944, 9, 10), 1, ohm_src, [6607, 7200], 0.002, 12.0
    );
  }

  //Austria Anschluss transition (1938-03-12..1939-05-01), 7 Reichsgaue (1939-05-01..t_ve) isolated to 7200, & Allied Occupation (1945-03-29..1955-07-27)
  let at_reich_items = [];
  for (let [nm, vers] of at_by_raw_name.entries()) {
    vers.sort((a, b) => a.sd - b.sd);
    for (let i = 0; i < vers.length; i++) {
      let cur = vers[i];
      let s0 = Math.max(ts(1939, 5, 1), cur.sd);
      let s1 = (i === vers.length - 1 && cur.ed >= ts(1945, 4, 20) && cur.ed <= t_ve) ? t_ve : Math.min(t_ve, cur.ed);
      if (i > 0) {
        let prev_ed = vers[i - 1]._final_ed;
        if (prev_ed && s0 < prev_ed) s0 = prev_ed;
        if (prev_ed && s0 > prev_ed && (s0 - prev_ed) < 95*1440) vers[i - 1]._final_ed = s0;
      }
      cur._final_sd = s0;
      cur._final_ed = s1;
    }
    for (let i = 0; i < vers.length; i++) {
      let cur = vers[i];
      if (cur._final_ed > cur._final_sd) {
        let [en, endo] = resolveDeAdm1Name(nm, cur._final_sd, iw.de_adm1_meta);
        at_reich_items.push({ geom: cur.g, name: en, endonym: endo, t_start: cur._final_sd, t_end: cur._final_ed, group_key: en });
      }
    }
  }
  let at_ohm_names = new Set(["Vorarlberg", "Tirol", "Salzburg", "Kärnten", "Steiermark", "Oberösterreich", "Niederösterreich", "Burgenland"]);
  for (let i = 0; i < ohm_occ.length; i++) {
    let nm = cleanName((ohm_occ[i].properties || {}).name || "");
    if (at_ohm_names.has(nm) && ohm_occ[i].geometry) {
      let g = await cleanSimpleGeom(ohm_occ[i].geometry);
      if (g) {
        let info = at_l_map[nm] || { name: nm, endonym: nm };
        at_reich_items.push({ geom: g, name: info.name, endonym: info.endonym, t_start: ts(1938, 3, 12), t_end: ts(1939, 5, 1), group_key: `AT38_${nm}` });
      }
    }
  }
  if (at_n2_by_id.AT13) {
    at_reich_items.push({ geom: at_n2_by_id.AT13[1], name: "Vienna", endonym: "Wien", t_start: ts(1938, 3, 12), t_end: ts(1939, 5, 1), group_key: "AT38_Wien" });
  }
  if (ostmark_g && austria_5gaue_gs.length >= 5) {
    let other5_u = await unionGeoms(austria_5gaue_gs);
    let rest_ost = other5_u ? await diffGeom(ostmark_g, other5_u) : null;
    if (rest_ost && at_n2_by_id.AT13) {
      let wien_g = await clipGeom(rest_ost, await GeosFramework.buffer(at_n2_by_id.AT13[1], 0.08));
      let ndon_g = wien_g ? await diffGeom(rest_ost, wien_g) : rest_ost;
      if (wien_g && (await approxKm2(wien_g)) >= 100.0) {
        let [w_en, w_end] = resolveDeAdm1Name("Reichsgau Wien", ts(1941), iw.de_adm1_meta);
        at_reich_items.push({ geom: wien_g, name: w_en, endonym: w_end, t_start: ts(1939, 5, 1), t_end: t_ve, group_key: w_en });
      }
      if (ndon_g && (await approxKm2(ndon_g)) >= 500.0) {
        let [n_en, n_end] = resolveDeAdm1Name("Reichsgau Niederdonau", ts(1941), iw.de_adm1_meta);
        at_reich_items.push({ geom: ndon_g, name: n_en, endonym: n_end, t_start: ts(1939, 5, 1), t_end: t_ve, group_key: n_en });
      }
    }
  }
  if (at_reich_items.length > 0) {
    await emitDefactoClippedSlice(out, excluded, proxy, meta, at_reich_items, "MAG_AT_REICH", ts(1938, 3, 12), t_ve, 1, ohm_src, [7200], 0.002, 12.0);
  }
  //Allied Occupation Austria (1945-03-29..1955-07-27)
  let at_occ_items = [];
  for (let nid of Object.keys(at_n2_by_id).sort()) {
    let [raw_at, g_at] = at_n2_by_id[nid];
    let info = at_l_map[raw_at] || { name: raw_at, endonym: raw_at };
    at_occ_items.push([g_at, info.name, info.endonym, false]);
  }
  await emitDefactoClippedSlice(
    out, excluded, proxy, meta, at_occ_items, "MAG_AT_OCC45",
    ts(1945, 3, 29), ts(1955, 7, 27), 1, sc.cleanSourceString(meta.sources.eurostat_nuts),
    [7150, 7168, 4934, 5490, 3709, 7227], 0.002, 15.0, { 7150: at_union, 7168: at_union }
  );

  await emitDefactoClippedSlice(
    out, excluded, proxy, meta, de1_items, "MAG_DE_OHM1",
    t_start_iw, t_end_gdr, 1, ohm_src, de_adm1_sids, 0.002, 12.0, de_sid_masks
  );

  // 2. Germany ADM2 (1919-1949)
  let ohm_de2 = loadGeojsonFeatures(findGeojson("ohm_de_1919_1946_adm2_rb.geojson"));
  let de_rb_meta = Object.assign({}, meta.de_rb_names || {}, iw.de_rb_extra || {});
  let rb_norm = await iwc.normaliseOhmDe2Items(ohm_de2, berlin_20_g, de_rb_meta, t_start_iw, t_ve);
  let de2_items = rb_norm.de2_items;
  posen_rb_g = rb_norm.posen_rb_g;
  kalisch_rb_g = rb_norm.kalisch_rb_g;
  litz_rb_g = rb_norm.litz_rb_g;

  //Fallback ADM2 where OHM L5 doesn't cover (Bavaria, Wuerttemberg, rest of Prussia, non-RB Laender, Sudetenland)
  let l5_weimar_u = rb_norm.l5_weimar_u;
  let l5_reich_u = rb_norm.l5_reich_u;
  let de_1914 = loadGeojsonFeatures(findGeojson("eu_hist_germany_1914.geojson"));
  let mp_1871 = loadGeojsonFeatures(findGeojson("mpidr_german_empire_1871_districts.geojson"));
  let ceded_1919 = new Set(["oberelsaß", "unterelsaß", "lothringen", "posen", "bromberg", "danzig", "marienwerder"]);
  let norb_lands = new Set(iw.mpidr_non_rb_lands || []);
  let norb_th_lands = new Set([14100, 14150, 14200, 14300, 14350, 14400, 14450, 14600]);
  let norb_by_land = new Map();
  let mpidr_all_cleaned = [];

  for (let i = 0; i < mp_1871.length; i++) {
    let ft = mp_1871[i];
    let p = ft.properties || {};
    let g = await cleanSimpleGeom(ft.geometry);
    if (!g) continue;
    let ld = Number(p.LAND || 0);
    let knm = cleanMpidrName(p.NAME || "", spell_fix);
    mpidr_all_cleaned.push({ geom: g, name: knm, land: ld, id: p.ID });
    if (norb_lands.has(ld)) {
      let lkey = norb_th_lands.has(ld) ? "Thüringen" : String(ld);
      if (!norb_by_land.has(lkey)) norb_by_land.set(lkey, []);
      norb_by_land.get(lkey).push(g);
    }
  }

  let tables_main = mc.getMagneticTables();
  let minor_st = tables_main.de_minor_states || {};
  let fallback_raw = [];
  if (berlin_20_g) fallback_raw.push([berlin_20_g, "Berlin", "Stadt Berlin"]);
  if (norb_by_land.has("Thüringen")) {
    let ug_th = await unionGeoms(norb_by_land.get("Thüringen"));
    if (ug_th) fallback_raw.push([ug_th, "Thuringia", "Land Thüringen"]);
  }
  for (let lkey of Array.from(norb_by_land.keys()).sort()) {
    if (lkey === "Thüringen") continue;
    let ug = await unionGeoms(norb_by_land.get(lkey));
    if (!ug) continue;
    if (minor_st[lkey]) fallback_raw.push([ug, minor_st[lkey][0], minor_st[lkey][1]]);
    else if (lkey === "6000") fallback_raw.push([ug, "Oldenburg", "Land Oldenburg"]);
  }
  for (let i = 0; i < de_1914.length; i++) {
    let p = de_1914[i].properties || {};
    let rnm = cleanName(p.REG_NAME || "");
    if (!rnm || ceded_1919.has(rnm.toLowerCase()) || cleanName(p.STAAT_NAME || "").toLowerCase() === "elsaß-lothringen") continue;
    let g = await cleanSimpleGeom(de_1914[i].geometry);
    if (!g) continue;
    let rec = de_rb_meta[rnm] || de_rb_meta[`Regierungsbezirk ${rnm}`];
    let en = rec ? (Array.isArray(rec) ? rec[0] : rec.name) : `${rnm} Region`;
    let endo = rec ? (Array.isArray(rec) ? rec[1] : rec.endonym) : `Regierungsbezirk ${rnm}`;
    fallback_raw.push([g, en, endo]);
  }

  let fb_accum_u = null;
  let fallback_de2 = [];
  for (let [g, en, endo] of fallback_raw) {
    let g_rem = fb_accum_u ? await diffGeom(g, fb_accum_u) : g;
    if (!g_rem || (await approxKm2(g_rem)) < 40.0) continue;
    fallback_de2.push([g_rem, en, endo]);
    fb_accum_u = fb_accum_u ? await unionGeoms([fb_accum_u, g_rem]) : g_rem;
  }

  for (let [g, en, endo] of fallback_de2) {
    let gw = l5_weimar_u ? await diffGeom(g, l5_weimar_u) : g;
    if (gw && (await approxKm2(gw)) >= 40.0) {
      de2_items.push({ geom: gw, name: en, endonym: endo, t_start: t_start_iw, t_end: ts(1938, 10, 10), group_key: `${en}_FBW` });
    }
    let gr = l5_reich_u ? await diffGeom(g, l5_reich_u) : g;
    if (gr && (await approxKm2(gr)) >= 40.0) {
      de2_items.push({ geom: gr, name: en, endonym: endo, t_start: ts(1938, 10, 10), t_end: t_ve, group_key: `${en}_FBR` });
    }
  }
  if (danzig_free_g) {
    de2_items.push({
      geom: danzig_free_g,
      name: "Free City of Danzig",
      endonym: "Freie Stadt Danzig",
      t_start: ts(1920, 1, 10),
      t_end: ts(1939, 9, 1),
      group_key: "DW_Danzig_FC"
    });
  }

  //Sudetenland 3 Regierungsbezirke (Eger, Aussig, Troppau) from cz_1930_pol_okresy clipped to Sudetenland
  let cz30_pol = loadGeojsonFeatures(findGeojson("cz_1930_pol_okresy.geojson"));
  if (sudeten_g) {
    let srb_gs = { eger: [], aussig: [], troppau: [] };
    for (let i = 0; i < cz30_pol.length; i++) {
      let g = await cleanSimpleGeom(cz30_pol[i].geometry);
      if (!g) continue;
      let gc = await clipGeom(g, sudeten_g);
      if (!gc || (await approxKm2(gc)) < 15.0) continue;
      let ctr = await GeosFramework.centroid(gc);
      let lon = ctr ? (Array.isArray(ctr) ? ctr[0] : ctr.coordinates[0]) : 14.0;
      if (lon < 13.45) srb_gs.eger.push(gc);
      else if (lon < 16.35) srb_gs.aussig.push(gc);
      else srb_gs.troppau.push(gc);
    }
    let srb_meta = [
      ["eger", "Eger Region", "Regierungsbezirk Eger"],
      ["aussig", "Aussig Region", "Regierungsbezirk Aussig"],
      ["troppau", "Troppau Region", "Regierungsbezirk Troppau"]
    ];
    for (let [sk, sen, sendo] of srb_meta) {
      let ug = await unionGeoms(srb_gs[sk]);
      if (ug) de2_items.push({ geom: ug, name: sen, endonym: sendo, t_start: ts(1938, 10, 10), t_end: t_ve, group_key: `${sen}_SUD` });
    }
  }

  //Danzig-Westpreussen RBs (Danzig, Marienwerder, Bromberg) & Wartheland Hohensalza RB (1939-1945)
  if (dw_westpr_g) {
    let dw_parts_ex = [];
    for (let i = 0; i < de_1914.length; i++) {
      let rn_d = cleanName((de_1914[i].properties || {}).REG_NAME || "");
      if (rn_d === "Danzig" || rn_d === "Marienwerder" || rn_d === "Bromberg") {
        let dg = await clipGeom(await cleanSimpleGeom(de_1914[i].geometry), dw_westpr_g);
        if (dg && (await approxKm2(dg)) >= 80.0) {
          dw_parts_ex.push(dg);
          de2_items.push({
            geom: dg,
            name: `${rn_d} Region`,
            endonym: `Regierungsbezirk ${rn_d}`,
            t_start: ts(1939, 10, 8),
            t_end: t_ve,
            group_key: `DW_${rn_d}`
          });
        }
      }
    }
    let dw_used = await unionGeoms(dw_parts_ex);
    let dw_rem = dw_used ? await diffGeom(dw_westpr_g, dw_used) : null;
    if (dw_rem && (await approxKm2(dw_rem)) >= 120.0) {
      de2_items.push({
        geom: dw_rem,
        name: "Bromberg Region",
        endonym: "Regierungsbezirk Bromberg",
        t_start: ts(1939, 10, 8),
        t_end: t_ve,
        group_key: "DW_Bromberg_rem"
      });
    }
  }
  if (warthe_g) {
    let wr_cov = await unionGeoms([posen_rb_g, kalisch_rb_g, litz_rb_g].filter(Boolean));
    let hoh_g = wr_cov ? await diffGeom(warthe_g, wr_cov) : null;
    if (hoh_g && (await approxKm2(hoh_g)) >= 120.0) {
      de2_items.push({
        geom: hoh_g,
        name: "Hohensalza Region",
        endonym: "Regierungsbezirk Hohensalza",
        t_start: ts(1939, 10, 26),
        t_end: t_ve,
        group_key: "WR_Hohensalza"
      });
    }
  }
  if (grenzmark_de1_g) {
    let gm_g = l5_weimar_u ? await diffGeom(grenzmark_de1_g, l5_weimar_u) : grenzmark_de1_g;
    if (gm_g && (await approxKm2(gm_g)) >= 40.0) {
      de2_items.push({ geom: gm_g, name: "Schneidemühl Region", endonym: "Regierungsbezirk Schneidemühl", t_start: ts(1920, 1, 10), t_end: ts(1938, 10, 1), group_key: "Schneidemuehl_GM" });
    }
  }
  let al_arr39_clipped = [];
  if (elsass_cdz_g || loth_cdz_g) {
    let fr_arr39 = loadGeojsonFeatures(findGeojson("fr_trfgis_arrondissements_1939.geojson"));
    let al_mask = await unionGeoms([elsass_cdz_g, loth_cdz_g].filter(Boolean));
    let al_buf = al_mask ? await GeosFramework.buffer(al_mask, 0.15) : null;
    for (let i = 0; i < fr_arr39.length; i++) {
      let anm = cleanName((fr_arr39[i].properties || {}).ar_name || "").toLowerCase().replace(/\b\w/g, (arg0_c) => arg0_c.toUpperCase());
      let g = await cleanSimpleGeom(fr_arr39[i].geometry);
      if (!anm || !g || !al_buf || !(await GeosFramework.intersects(al_buf, g))) continue;
      let gc = await clipGeom(g, al_buf);
      if (gc && (await approxKm2(gc)) >= 15.0) {
        al_arr39_clipped.push([i, anm, gc]);
        if ((await approxKm2(gc)) >= 25.0) de2_items.push({ geom: gc, name: `${anm} District`, endonym: `Kreis ${anm}`, t_start: ts(1940, 6, 25), t_end: t_ve, group_key: `AL_${anm}_${i}` });
      }
    }
  }
  let t_r_chk = ts(1942, 7, 1);
  let r2_gs = de2_items.filter((arg0_d) => Number(arg0_d.t_start) <= t_r_chk && t_r_chk < Number(arg0_d.t_end)).map((arg0_d) => arg0_d.geom).filter(Boolean);
  let de2_reich_u = await unionGeoms(r2_gs);
  if (de2_reich_u) {
    for (let i = 0; i < cz30_pol.length; i++) {
      let nm = cleanName((cz30_pol[i].properties || {}).NAZEV || "");
      let g = await cleanSimpleGeom(cz30_pol[i].geometry);
      let rem = (nm && g) ? await diffGeom(g, de2_reich_u) : null;
      if (rem && (await approxKm2(rem)) >= 15.0) de2_items.push({ geom: rem, name: `${nm} District`, endonym: `Landkreis ${nm}`, t_start: ts(1938, 10, 10), t_end: t_ve, group_key: `SUD_REM_${nm}_${i}` });
    }
  }

  await emitDefactoClippedSlice(
    out, excluded, proxy, meta, de2_items, "MAG_DE_IW_ADM2",
    t_start_iw, t_ve, 2, de_rb_src, [7049, 4934, 3709, 5490, 6973, 7139, 7100, 7122, 7097, 7200, 7227, 7071], 0.003, 5.0
  );

  //Germany post-war ADM2 (1945-05-08..1949-01-01) from BKG 1955 Bezirke/Regierungsbezirke
  let bkg55 = loadGeojsonFeatures(findGeojson("de_frg_rb_gdr_bezirke_1955_bkg.geojson"));
  let gdr_map = meta.bkg_gdr_bezirke || {};
  let frg_l_map = meta.bkg_frg_laender || {};
  let frg_r_map = meta.bkg_frg_regbez || {};
  let bkg_by_key = new Map();
  let stg_ok = new Set(["DDR", "DEU", "XSL", "XWB", "XOB"]);

  for (let i = 0; i < bkg55.length; i++) {
    let pr = bkg55[i].properties || {};
    let stg = String(pr.STG || "");
    if (!stg_ok.has(stg)) continue;
    let g = await repairGeom(bkg55[i].geometry);
    if (!g) continue;
    let v2 = String(pr.VGHID2_LAND_BEZIRK || "");
    let v3 = String(pr.VGHID3_REGBEZ || "");
    let info = null;
    if ((stg === "DDR" || stg === "XOB") && gdr_map[v2]) info = gdr_map[v2];
    else if (frg_r_map[v3]) info = frg_r_map[v3];
    else if (frg_l_map[v2]) info = frg_l_map[v2];
    if (!info) continue;
    let bk = `${info.name}\u0000${info.endonym}`;
    if (!bkg_by_key.has(bk)) bkg_by_key.set(bk, [info.name, info.endonym, []]);
    bkg_by_key.get(bk)[2].push(g);
  }
  let bkg2_items = [];
  for (let [en, endo, gs] of bkg_by_key.values()) {
    let ug = await unionGeoms(gs);
    if (ug) bkg2_items.push([ug, en, endo, false]);
  }
  await emitDefactoClippedSlice(
    out, excluded, proxy, meta, bkg2_items, "MAG_DE_POST45_RB",
    t_ve, ts(1949, 1, 1), 2, bkg_src, [7227, 7150, 4934, 5490, 3709, 7168, 7313], 0.003, 5.0, de_sid_masks
  );

  //Austria ADM2 (1919-1955-07-27) from 1910 Cisleithania + Vienna/Burgenland NUTS3 fallback, strictly clipped to at_union
  let at_bez10 = loadGeojsonFeatures(findGeojson("univie_cisleithania_austria_1910_pol_bez.geojson"));
  let at2_items = [];
  let at_bez10_gs = [];
  for (let i = 0; i < at_bez10.length; i++) {
    let nm = cleanName((at_bez10[i].properties || {}).NAME || "");
    let g = await cleanSimpleGeom(at_bez10[i].geometry);
    if (!nm || !g) continue;
    if (at_union) {
      if (!(await GeosFramework.intersects(at_union, g))) continue;
      g = await clipGeom(g, at_union);
      if (!g || (await approxKm2(g)) < 15.0) continue;
    }
    let [en, endo] = mc.ahBezirkResolve(nm, meta);
    at2_items.push([g, en, endo, false]);
    at_bez10_gs.push(g);
  }
  let at_bez10_u = await unionGeoms(at_bez10_gs);
  let n3_24 = loadGeojsonFeatures(findGeojson("eurostat_nuts3_2024_03m.geojson"));
  for (let i = 0; i < n3_24.length; i++) {
    let pr = n3_24[i].properties || {};
    if (pr.CNTR_CODE !== "AT") continue;
    let g = await cleanSimpleGeom(n3_24[i].geometry);
    if (!g) continue;
    let diff_g = at_bez10_u ? await diffGeom(g, at_bez10_u) : g;
    if (diff_g && (await approxKm2(diff_g)) >= 40.0) {
      let rnm = cleanName(pr.NUTS_NAME || "");
      at2_items.push([diff_g, `${rnm} Region`, rnm, false]);
    }
  }
  await emitDefactoClippedSlice(
    out, excluded, proxy, meta, at2_items, "MAG_AT_IW_ADM2",
    t_start_iw, ts(1955, 7, 27), 2, sc.cleanSourceString(meta.sources.ah_crownlands),
    [6995, 7089, 7200, 7150, 7168, 4934, 5490, 3709, 7227], 0.003, 5.0, { 7150: at_union, 7168: at_union }
  );

  // 3. Germany ADM3 (1919-1949)
  let ohm_de3 = loadGeojsonFeatures(findGeojson("ohm_de_1919_1945_adm3_kreise.geojson"));
  let de3_by_nm = new Map();
  let de3_items = [];
  for (let i = 0; i < ohm_de3.length; i++) {
    let p = ohm_de3[i].properties || {};
    let nm = cleanName(p.name || "");
    if (!nm || !ohm_de3[i].geometry) continue;
    let g = await cleanSimpleGeom(ohm_de3[i].geometry);
    if (!g) continue;
    let sd = Math.max(t_start_iw, parseOhmTs(p.start_date, ts(1900)));
    let ed = parseOhmTs(p.end_date, t_ve);
    if (ed >= ts(1945, 3, 1)) ed = t_ve;
    ed = Math.min(t_ve, ed);
    if (ed <= sd) continue;
    if (!de3_by_nm.has(nm)) de3_by_nm.set(nm, []);
    de3_by_nm.get(nm).push({ sd: sd, ed: ed, g: g });
  }
  let de3_coal = iwc.coalesceNamedOhmVersions(de3_by_nm, t_start_iw, t_ve);
  let ohm_de3_gs = [];
  for (let [nm, vers] of de3_coal.entries()) {
    for (let v of vers) {
      ohm_de3_gs.push(v.g);
      de3_items.push({ geom: v.g, name: nm, endonym: nm, t_start: v.sd, t_end: v.ed, group_key: `${nm}_OHM` });
    }
  }
  let ohm_de3_u = await unionGeoms(ohm_de3_gs);
  let mpidr_u = await unionGeoms(mpidr_all_cleaned.map((arg0_m) => arg0_m.geom));
  let de3_cov_u = await unionGeoms([ohm_de3_u, mpidr_u].filter(Boolean));
  let mpidr_de3_items = await iwc.buildMpidrWithOhmDe3(mpidr_all_cleaned, de3_coal, t_start_iw, t_ve);
  for (let i = 0; i < mpidr_de3_items.length; i++) de3_items.push(mpidr_de3_items[i]);
  //Annexed Wartheland / Sudetenland / Alsace-Lorraine / Luxembourg ADM3 inside 7200
  let ihpan_31 = loadGeojsonFeatures(findGeojson("ihpan_iirp_1931_powiaty_stats.geojson"));
  for (let i = 0; i < ihpan_31.length; i++) {
    let p = ihpan_31[i].properties || {};
    let pnm = cleanName(p.nazwa || p.powiat || "");
    let g = await cleanSimpleGeom(ihpan_31[i].geometry);
    if (pnm && g) {
      let rem = de3_cov_u ? await diffGeom(g, de3_cov_u) : g;
      if (rem && (await approxKm2(rem)) >= 4.0) {
        de3_items.push({ geom: rem, name: pnm, endonym: pnm, t_start: ts(1939, 10, 8), t_end: t_ve, group_key: `${pnm}_PL31_${i}` });
      }
    }
  }
  for (let i = 0; i < cz30_pol.length; i++) {
    let nm = cleanName((cz30_pol[i].properties || {}).NAZEV || "");
    let g = await cleanSimpleGeom(cz30_pol[i].geometry);
    if (nm && g) {
      let rem = de3_cov_u ? await diffGeom(g, de3_cov_u) : g;
      if (rem && (await approxKm2(rem)) >= 4.0) {
        de3_items.push({ geom: rem, name: nm, endonym: nm, t_start: ts(1938, 10, 10), t_end: t_ve, group_key: `${nm}_CZ30_${i}` });
      }
    }
  }
  for (let [i, anm, gc] of al_arr39_clipped) {
    let rem = de3_cov_u ? await diffGeom(gc, de3_cov_u) : gc;
    if (rem && (await approxKm2(rem)) >= 5.0) de3_items.push({ geom: rem, name: `${anm} District`, endonym: `Kreis ${anm}`, t_start: ts(1940, 6, 25), t_end: t_ve, group_key: `AL3_${anm}_${i}` });
  }
  let lu_com20 = loadGeojsonFeatures(findGeojson("lu_1920_1977_communes_act.geojson"));
  for (let i = 0; i < lu_com20.length; i++) {
    let cnm = cleanName((lu_com20[i].properties || {}).COMMUNE || "");
    let g = await cleanSimpleGeom(lu_com20[i].geometry);
    if (cnm && g) {
      de3_items.push({ geom: g, name: cnm, endonym: cnm, t_start: ts(1942, 8, 30), t_end: ts(1944, 9, 10), group_key: `LU3_${cnm}_${i}` });
    }
  }
  await emitDefactoClippedSlice(
    out, excluded, proxy, meta, de3_items, "MAG_DE_KR_IW",
    t_start_iw, t_ve, 3, de_kr_src, [7049, 4934, 3709, 5490, 6973, 7139, 7100, 7122, 7097, 7200, 7227, 7071], 0.004, 0.5
  );
  let at3_items = [];
  for (let [g_a, en_a, end_a] of at2_items) {
    let rem_a = de3_cov_u ? await diffGeom(g_a, de3_cov_u) : g_a;
    if (rem_a && (await approxKm2(rem_a)) >= 1.0) at3_items.push([rem_a, en_a, end_a, false]);
  }
  await emitDefactoClippedSlice(
    out, excluded, proxy, meta, at3_items, "MAG_AT_REICH_KR",
    ts(1938, 3, 12), t_ve, 3, sc.cleanSourceString(meta.sources.ah_crownlands), [7200], 0.004, 0.5
  );

  let bkg55_kr = loadGeojsonFeatures(findGeojson("de_frg_gdr_1955_kreise_bkg.geojson"));
  let kr55_items = [];
  for (let i = 0; i < bkg55_kr.length; i++) {
    let gnm = cleanName((bkg55_kr[i].properties || {}).GEN || "");
    let g = await repairGeom(bkg55_kr[i].geometry);
    if (gnm && g) kr55_items.push([g, gnm, gnm, false]);
  }
  await emitDefactoClippedSlice(
    out, excluded, proxy, meta, kr55_items, "MAG_DE_POST45_KR",
    t_ve, ts(1949, 1, 1), 3, bkg_src, [7227, 7150, 4934, 5490, 3709, 7168, 7313], 0.004, 0.5, de_sid_masks
  );

  // 4. Czechoslovakia & Protectorate (7218)
  let cz_land_nm = {
    "Čechy": ["Bohemia", "Land Böhmen / Země česká"],
    "Morava": ["Moravia", "Land Mähren / Země moravská"],
    "Slezsko": ["Moravia", "Land Mähren / Země moravská"]
  };
  let cz1921_zeme = loadGeojsonFeatures(findGeojson("cz_1921_zeme.geojson"));
  let cz_prot1 = [];
  for (let i = 0; i < cz1921_zeme.length; i++) {
    let nm = cleanName((cz1921_zeme[i].properties || {}).NAZEV || "");
    let g = await cleanSimpleGeom(cz1921_zeme[i].geometry);
    if (nm && g && cz_land_nm[nm]) cz_prot1.push([g, cz_land_nm[nm][0], cz_land_nm[nm][1], false]);
  }
  await emitDefactoClippedSlice(
    out, excluded, proxy, meta, cz_prot1, "MAG_CZ_RUMP38",
    ts(1938, 10, 10), ts(1939, 3, 15), 1, cz_src, [7036], 0.002, 10.0
  );
  await emitDefactoClippedSlice(
    out, excluded, proxy, meta, cz_prot1, "MAG_CZ_PROT_L1",
    ts(1939, 3, 15), ts(1945, 5, 11), 1, sc.cleanSourceString([meta.sources.cz_hgis, meta.sources.ohm_adm_boundaries]),
    [7218], 0.002, 10.0
  );

  let prot_kraje = loadGeojsonFeatures(findGeojson("cz_1942_1945_protektorat_kraje.geojson"));
  let prot2_items = [];
  for (let i = 0; i < prot_kraje.length; i++) {
    let pr = prot_kraje[i].properties || {};
    let nm_de = cleanName(pr["Kraj_neměcky"] || pr["Kraj_německy"] || pr["Kraj_česky"] || "");
    let nm_cz = cleanName(pr["Kraj_česky"] || nm_de);
    let g = await cleanSimpleGeom(prot_kraje[i].geometry);
    if (nm_de && g) prot2_items.push([g, `${nm_de} District`, `Oberlandratsbezirk ${nm_de} / ${nm_cz}`, false]);
  }
  await emitDefactoClippedSlice(
    out, excluded, proxy, meta, prot2_items, "MAG_CZ_PROT_L2",
    ts(1939, 3, 15), ts(1945, 5, 11), 2, cz_src, [7218], 0.002, 5.0
  );

  let prot_okr = loadGeojsonFeatures(findGeojson("cz_1942_1945_protektorat_okresy.geojson"));
  let prot3_items = [];
  for (let i = 0; i < prot_okr.length; i++) {
    let pr = prot_okr[i].properties || {};
    let nm_de = cleanName(pr["Okres_německy"] || pr["Okres_česky"] || "");
    let nm_cz = cleanName(pr["Okres_česky"] || nm_de);
    let g = await cleanSimpleGeom(prot_okr[i].geometry);
    if (nm_de && g) prot3_items.push([g, `${nm_de} District`, `${nm_de} / ${nm_cz}`, false]);
  }
  await emitDefactoClippedSlice(
    out, excluded, proxy, meta, prot3_items, "MAG_CZ_PROT_L3",
    ts(1939, 3, 15), ts(1945, 5, 11), 3, cz_src, [7218], 0.002, 1.0
  );

  let cz21_pol = loadGeojsonFeatures(findGeojson("cz_1921_pol_okresy.geojson"));
  let cz21_items = [];
  let cz30_items = [];
  for (let i = 0; i < cz21_pol.length; i++) {
    let nm = cleanName((cz21_pol[i].properties || {}).NAZEV || "");
    let g = await cleanSimpleGeom(cz21_pol[i].geometry);
    if (nm && g) cz21_items.push([g, `${nm} District`, `Okres ${nm}`, false]);
  }
  for (let i = 0; i < cz30_pol.length; i++) {
    let nm = cleanName((cz30_pol[i].properties || {}).NAZEV || "");
    let g = await cleanSimpleGeom(cz30_pol[i].geometry);
    if (nm && g) cz30_items.push([g, `${nm} District`, `Okres ${nm}`, false]);
  }
  await emitDefactoClippedSlice(out, excluded, proxy, meta, cz21_items, "MAG_CZ_OKR21", t_start_iw, ts(1931), 2, cz_src, [7036], 0.002, 2.0);
  await emitDefactoClippedSlice(out, excluded, proxy, meta, cz30_items, "MAG_CZ_OKR30", ts(1931), ts(1939, 3, 15), 2, cz_src, [7036], 0.002, 2.0);
  await emitDefactoClippedSlice(out, excluded, proxy, meta, cz30_items, "MAG_CZ_OKR45", ts(1945, 5, 11), ts(1949, 2, 1), 2, cz_src, [7036, 7150], 0.002, 2.0, { 7150: GeosFramework.makeBox(12.0, 48.5, 22.6, 51.1) });

  // 5. Poland: Second Republic ADM2, General Government (7224), Bialystok (7266), 1945-46 Recovered Territories
  let ihpan_21 = loadGeojsonFeatures(findGeojson("ihpan_iirp_1921_powiaty_stats.geojson"));
  let pl21_items = [];
  let pl31_items = [];
  for (let i = 0; i < ihpan_21.length; i++) {
    let nm = cleanName((ihpan_21[i].properties || {}).nazwa || "");
    let g = await cleanSimpleGeom(ihpan_21[i].geometry);
    if (nm && g) pl21_items.push([g, `${nm} County`, `Powiat ${nm}`, false]);
  }
  for (let i = 0; i < ihpan_31.length; i++) {
    let p = ihpan_31[i].properties || {};
    let nm = cleanName(p.nazwa || p.powiat || "");
    let g = await cleanSimpleGeom(ihpan_31[i].geometry);
    if (nm && g) pl31_items.push([g, `${nm} County`, `Powiat ${nm}`, false]);
  }
  await emitDefactoClippedSlice(out, excluded, proxy, meta, pl21_items, "MAG_PL_POW21", t_start_iw, ts(1931), 2, pl_src, [7051], 0.003, 3.0);
  await emitDefactoClippedSlice(out, excluded, proxy, meta, pl31_items, "MAG_PL_POW31", ts(1931), ts(1939, 9, 28), 2, pl_src, [7051], 0.003, 3.0);

  //General Government (7224) ADM1 & ADM2
  let gg_pow = loadGeojsonFeatures(findGeojson("ihpan_general_government_1943_powiaty.geojson"));
  let gg_dist_en = { Krakau: "Kraków", Lublin: "Lublin", Radom: "Radom", Warschau: "Warsaw", Galizien: "Galicia" };
  let gg_dist_gs = new Map();
  let gg2_items = [];
  for (let i = 0; i < gg_pow.length; i++) {
    let pr = gg_pow[i].properties || {};
    let dnm = cleanName(pr.distrikt || "");
    let knm = cleanName(pr.kreis || "");
    let g = await cleanSimpleGeom(gg_pow[i].geometry);
    if (!dnm || !knm || !g) continue;
    let sd_gg = (dnm === "Galizien") ? ts(1941, 8, 1) : ts(1939, 10, 12);
    if (!gg_dist_gs.has(dnm)) gg_dist_gs.set(dnm, []);
    gg_dist_gs.get(dnm).push(g);
    gg2_items.push({ geom: g, name: `${knm} District`, endonym: `Kreishauptmannschaft ${knm}`, t_start: sd_gg, t_end: ts(1945, 1, 20), group_key: `${dnm}_${knm}_${i}` });
  }
  let gg1_items = [];
  for (let [dnm, gs] of gg_dist_gs.entries()) {
    let ug = await unionGeoms(gs);
    if (!ug) continue;
    let sd_gg = (dnm === "Galizien") ? ts(1941, 8, 1) : ts(1939, 10, 12);
    gg1_items.push({
      geom: ug,
      name: `${gg_dist_en[dnm] || dnm} District`,
      endonym: `Distrikt ${dnm}`,
      t_start: sd_gg,
      t_end: ts(1945, 1, 20),
      group_key: dnm
    });
  }
  let gg_src = sc.cleanSourceString([meta.sources.ihpan_iirp, meta.sources.ohm_adm_boundaries]);
  await emitDefactoClippedSlice(out, excluded, proxy, meta, gg1_items, "MAG_GG_DIST", ts(1939, 10, 12), ts(1945, 1, 20), 1, gg_src, [7224], 0.002, 10.0);
  await emitDefactoClippedSlice(out, excluded, proxy, meta, gg2_items, "MAG_GG_KREIS", ts(1939, 10, 12), ts(1945, 1, 20), 2, gg_src, [7224], 0.002, 3.0);

  //District of Bialystok (7266) ADM1 & ADM2
  let bia1_items = [];
  for (let i = 0; i < ohm_occ.length; i++) {
    let pr = ohm_occ[i].properties || {};
    if (cleanName(pr.name || "") !== "Bezirk Bialystok") continue;
    let g = await cleanSimpleGeom(ohm_occ[i].geometry);
    if (g) bia1_items.push([g, "Białystok District", "Bezirk Bialystok", false]);
  }
  if (bia1_items.length > 0) {
    let ug_b = await unionGeoms(bia1_items.map((arg0_x) => arg0_x[0]));
    await emitDefactoClippedSlice(
      out, excluded, proxy, meta,
      [[ug_b, "Białystok District", "Bezirk Bialystok", false]], "MAG_BIA_L1",
      ts(1941, 7, 1), ts(1944, 8, 15), 1, ohm_src, [7266], 0.002, 10.0
    );
  }
  await emitDefactoClippedSlice(
    out, excluded, proxy, meta, pl31_items, "MAG_BIA_L2",
    ts(1941, 7, 1), ts(1944, 8, 15), 2, pl_src, [7266], 0.003, 3.0
  );

  //Poland 1945-1946 Recovered Territories + Restored Voivodeships (covering 7150 Soviet & 7051 Poland)
  let pl_mask = { 7150: pl_post45_u, 7051: pl_post45_u };
  let pl45_1_items = [];
  let seen_rec = new Set();
  for (let i = 0; i < ohm_occ.length; i++) {
    let pr = ohm_occ[i].properties || {};
    let nm = cleanName(pr.name || "");
    if (!pl_rec_names.has(nm) || !ohm_occ[i].geometry) continue;
    let sd = parseOhmTs(pr.start_date, t_ve);
    let ed = parseOhmTs(pr.end_date, ts(1946, 6, 28));
    let k = `${nm}_${sd}`;
    if (seen_rec.has(k)) continue;
    seen_rec.add(k);
    let g = await cleanSimpleGeom(ohm_occ[i].geometry);
    if (g) {
      let s0 = (sd <= ts(1945, 5, 1)) ? ts(1945, 1, 12) : sd;
      pl45_1_items.push({ geom: g, name: nm, endonym: nm, t_start: s0, t_end: ed, group_key: nm });
    }
  }
  let woj_en_map = tables_main.woj_en_map || {};
  for (let i = 0; i < pl_prl50.length; i++) {
    let pr = pl_prl50[i].properties || {};
    let raw_w = cleanName(pr._1950_woj || "");
    let g = await cleanSimpleGeom(pl_prl50[i].geometry);
    if (!raw_w || !g) continue;
    let gr = pl_rec_u ? await diffGeom(g, pl_rec_u) : g;
    if (gr && (await approxKm2(gr)) >= 150.0) {
      let w_en = woj_en_map[raw_w.toLowerCase()] || raw_w;
      pl45_1_items.push({
        geom: gr,
        name: `${w_en} Voivodeship`,
        endonym: `Województwo ${raw_w.toLowerCase()}`,
        t_start: ts(1945, 1, 12),
        t_end: ts(1946, 6, 28),
        group_key: w_en,
        source: prl_src
      });
    }
  }
  await emitDefactoClippedSlice(
    out, excluded, proxy, meta, pl45_1_items, "MAG_PL_45_L1",
    ts(1945, 1, 12), ts(1946, 6, 28), 1, ohm_src, [7150, 7051], 0.002, 20.0, pl_mask
  );

  let pl50_pow = loadGeojsonFeatures(findGeojson("ihpan_prl_1950_powiaty.geojson"));
  let pl45_2_items = [];
  for (let i = 0; i < pl50_pow.length; i++) {
    let pr = pl50_pow[i].properties || {};
    let nm = cleanName(pr._1950_pow || "");
    let g = await cleanSimpleGeom(pl50_pow[i].geometry);
    if (nm && g) pl45_2_items.push([g, nm, nm, false]);
  }
  await emitDefactoClippedSlice(
    out, excluded, proxy, meta, pl45_2_items, "MAG_PL_45_POW",
    ts(1945, 1, 12), ts(1950, 1, 1), 2, prl_src, [7150, 7051], 0.003, 3.0, pl_mask
  );

  await iwb.emitIwPartABridges(out, excluded, proxy, meta, {
    at2_items: at2_items,
    at_src: sc.cleanSourceString(meta.sources.ah_crownlands),
    at_union: at_union,
    cz_src: cz_src,
    ihpan_31: ihpan_31,
    ohm_occ: ohm_occ,
    ohm_src: ohm_src,
    pl50_pow: pl50_pow,
    pl_post45_u: pl_post45_u,
    pl_src: pl_src,
    ukr_src: sc.cleanSourceString(meta.sources.gb_ukr_adm2)
  });
}

module.exports = {
  extractInterwarWw2PartA: extractInterwarWw2PartA
};
