"use strict";

/**
 * MAGNETIC section 10 extractor: 1919-1949 Germany, Austria, Czechoslovakia, and Poland (ADM1-ADM3).
 * @module magnetic/mag_sec_interwar_ww2_a
 */

let lib = require("../region_extractor_lib");
let mc = require("./mag_common");
let iwc = require("./mag_iw_common");
let iwb = require("./mag_iw_bridges");
let de_adm2 = require("./mag_iw_de_adm2");
let nazi_gaue = require("./mag_iw_nazi_gaue");

let GeosFramework = lib.GeosFramework;
let approxKm2 = lib.approxKm2;
let cleanMpidrName = iwc.cleanMpidrName;
let cleanName = mc.cleanName;
let cleanSimpleGeom = mc.cleanSimpleGeom;
let clipGeom = mc.clipGeom;
let diffGeom = iwc.strictDiffGeom;
let emitDefactoClippedSlice = iwc.emitDefactoClippedSlice;
let findGeojson = mc.findGeojson;
let getBasePolityUnion = iwc.getBasePolityUnion;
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

  let de_adm1_sids = [7049, 4934, 3709, 5490, 6973, 7139, 7100, 7122, 7097, 7227, 7150, 7168, 7313, 7071];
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
  let cz1921_zeme = loadGeojsonFeatures(findGeojson("cz_1921_zeme.geojson"));
  let cz_all_gs = [];
  for (let i = 0; i < cz1921_zeme.length; i++) {
    let g_cz = await cleanSimpleGeom(cz1921_zeme[i].geometry);
    if (g_cz) cz_all_gs.push(g_cz);
  }
  let cz_all_u = cz_all_gs.length > 0 ? await unionGeoms(cz_all_gs) : null;
  let pl_rec_u = await unionGeoms(pl_rec_gs);
  let pl_post45_u = await unionGeoms(pl_prl_gs.concat(pl_rec_gs));
  let de_post_east_box = GeosFramework.makeBox(8.5, 47.0, 15.15, 55.2);
  let de_ex_union = await unionGeoms([pl_post45_u, at_union, cz_all_u].filter(Boolean));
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
    let ed = parseOhmTs(raw_ed, t_end_de, true);
    if (ed <= t_start_iw || sd >= t_end_gdr) continue;
    if (at_reich_names.has(nm)) continue;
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
    let keep_nazi = (arg0_nm === "Saargebiet" || arg0_nm === "Freie Stadt Danzig" || arg0_nm === "Danzig unter alliierter Verwaltung");
    let cuts = [arg1_t0, arg2_t1];
    if (t_nazi > arg1_t0 && t_nazi < arg2_t1) cuts.push(t_nazi);
    if (t_ve > arg1_t0 && t_ve < arg2_t1) cuts.push(t_ve);
    cuts.sort((a, b) => a - b);
    for (let c = 0; c < cuts.length - 1; c++) {
      let c0 = cuts[c];
      let c1 = cuts[c + 1];
      if (c1 <= c0) continue;
      if (!keep_nazi && c0 >= t_nazi && c0 < t_ve) continue;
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

  //Capture Rheinprovinz 1940, Nordrhein, Saarland 1938 once for Weimar/Post-war seam closure
  let nordrhein_g = null;
  let rheinprovinz_40_g = null;
  let saarland_38_g = null;
  for (let i = 0; i < ohm_de1.length; i++) {
    let ft_r = ohm_de1[i];
    let pr_r = ft_r.properties || {};
    let nm_r = cleanName(pr_r.name || "");
    let sd_r = String(pr_r.start_date || "").trim();
    if (nm_r === "Nordrhein" && ft_r.geometry) nordrhein_g = await cleanSimpleGeom(ft_r.geometry);
    else if (nm_r === "Rheinprovinz" && sd_r === "1940-06-01" && ft_r.geometry) rheinprovinz_40_g = await cleanSimpleGeom(ft_r.geometry);
    else if (nm_r === "Saarland" && sd_r === "1938-04-01" && ft_r.geometry) saarland_38_g = await cleanSimpleGeom(ft_r.geometry);
  }
  let saarburg_bridge_g = null;
  if (rheinprovinz_40_g) {
    let ex_rh = await unionGeoms([nordrhein_g, saarland_38_g, hessen_pfalz_g].filter(Boolean));
    saarburg_bridge_g = ex_rh ? await diffGeom(rheinprovinz_40_g, ex_rh) : rheinprovinz_40_g;
  }

  for (let [nm, vers] of by_raw_name.entries()) {
    if (nm === "CdZ-Gebiet Luxemburg" || nm === "CdZ-Gebiet Lothringen") continue;
    let filtered_vers = [];

    for (let i = 0; i < vers.length; i++) {
      let cur = vers[i];
      if (nm === "Rheinprovinz" && cur.raw_sd === "1945-04-30") continue;
      if (nm === "Provinz Sachsen" && cur.raw_sd === "1945-07-17" && cur.raw_ed === "1945-07-23") continue;
      if (nm === "Provinz Ostpreußen" && cur.raw_sd === "1920-08-15" && cur.raw_ed === "1922-07-01") continue;
      if (nm === "Provinz Ostpreußen" && cur.raw_sd === "1922-07-01") cur.sd = ts(1920, 8, 15);
      if (nm === "Provinz Pommern" && cur.raw_ed === "1919") cur.ed = ts(1919, 12, 1);
      if (nm === "Provinz Westpreußen" && cur.raw_ed === "1919-12-01") cur.ed = ts(1920, 1, 10);
      if (nm === "Grenzmark Posen-Westpreußen" && cur.raw_sd === "1922-07-01") cur.sd = ts(1920, 1, 10);
      if (nm === "Freie Stadt Danzig" && cur.raw_ed === "1939-09-01") cur.ed = ts(1939, 9, 2);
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
      if (nm === "Berlin" && cur.raw_ed === "1920") cur.ed = ts(1920, 10, 1);
      if (nm === "Berlin" && cur.raw_sd === "1920") {
        cur.sd = ts(1920, 10, 1);
        if (cur.raw_ed === "1945") cur.ed = t_end_gdr;
      }
      if (nm === "Mark Brandenburg" && cur.raw_sd === "1945") {
        cur.sd = ts(1945, 7, 8);
        cur.ed = t_end_gdr;
      }
      if (nm === "Bayern" && cur.raw_sd === "1946") {
        cur.sd = ts(1946, 8, 30);
        cur.ed = t_end_de;
      }
      if (nm === "Nordrhein") cur.ed = Math.min(cur.ed, ts(1946, 8, 23));
      if (nm === "Rheinland-Hessen-Nassau" && cur.raw_sd === "1945-06-05" && saarburg_bridge_g) {
        cur.g = await unionGeoms([cur.g, saarburg_bridge_g].filter(Boolean)) || cur.g;
      }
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
        let prev = filtered_vers[i - 1];
        let prev_ed = prev._final_ed;
        if (prev_ed && s0 < prev_ed) {
          if (s0 > prev._final_sd) prev._final_ed = s0;
          else s0 = prev_ed;
        }
        if (prev_ed && s0 > prev_ed && (s0 - prev_ed) < 95*1440) {
          prev._final_ed = s0;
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

  //Special post-war bridges for Bremen & Wuerttemberg; compute elsass_cdz_g for ADM2/ADM3; Allied Occupation Austria (1945-1955)
  if (bremen_39_g) splitAndPushDe("Bremen", t_ve, t_end_de, bremen_39_g);
  if (wuerrt_g) splitAndPushDe("Württemberg", t_ve, ts(1945, 12, 1), wuerrt_g);
  if (gau_baden_elsass_g && baden_ww2_g) {
    let elsass_g = await diffGeom(gau_baden_elsass_g, baden_ww2_g);
    if (elsass_g && (await approxKm2(elsass_g)) >= 500.0) elsass_cdz_g = elsass_g;
  }
  let at_occ_items = [];
  for (let nid of Object.keys(at_n2_by_id).sort()) {
    let [raw_at, g_at] = at_n2_by_id[nid];
    let info = at_l_map[raw_at] || { name: raw_at, endonym: raw_at };
    at_occ_items.push([g_at, info.name, info.endonym, false]);
  }
  let at_occ_masks = { 7150: at_union, 7168: at_union, 4934: at_union, 5490: at_union, 3709: at_union, 7227: at_union };
  await emitDefactoClippedSlice(
    out, excluded, proxy, meta, at_occ_items, "MAG_AT_OCC45",
    ts(1945, 3, 29), ts(1955, 7, 27), 1, sc.cleanSourceString(meta.sources.eurostat_nuts),
    [7150, 7168, 4934, 5490, 3709, 7227], 0.002, 15.0, at_occ_masks
  );

  await emitDefactoClippedSlice(
    out, excluded, proxy, meta, de1_items, "MAG_DE_OHM1",
    t_start_iw, t_end_gdr, 1, ohm_src, de_adm1_sids, 0.002, 12.0, de_sid_masks
  );

  let de_post_env_gs = [];
  for (let i = 0; i < de1_items.length; i++) {
    if (de1_items[i].t_start >= t_ve && de1_items[i].geom) de_post_env_gs.push(de1_items[i].geom);
  }

  let de_1914 = loadGeojsonFeatures(findGeojson("eu_hist_germany_1914.geojson"));
  let mp_1871 = loadGeojsonFeatures(findGeojson("mpidr_german_empire_1871_districts.geojson"));
  await nazi_gaue.emitNaziGaueAdm1(out, excluded, proxy, meta, {
    at_l_map: at_l_map,
    at_n2_by_id: at_n2_by_id,
    de_1914: de_1914,
    mp_1871: mp_1871,
    ohm_de1: ohm_de1,
    ohm_occ: ohm_occ
  });

  // 2. Germany ADM2 (1919-1949)
  let ohm_de2 = loadGeojsonFeatures(findGeojson("ohm_de_1919_1946_adm2_rb.geojson"));
  let bkg55 = loadGeojsonFeatures(findGeojson("de_frg_rb_gdr_bezirke_1955_bkg.geojson"));
  let cz30_pol = loadGeojsonFeatures(findGeojson("cz_1930_pol_okresy.geojson"));
  await de_adm2.emitGermanyIwAdm2(out, excluded, proxy, meta, {
    at_n2_by_id: at_n2_by_id,
    berlin_20_g: berlin_20_g,
    bkg55: bkg55,
    cz30_pol: cz30_pol,
    danzig_free_g: danzig_free_g,
    de_1914: de_1914,
    de_rb_src: de_rb_src,
    elsass_cdz_g: elsass_cdz_g,
    loth_cdz_g: loth_cdz_g,
    lux_cdz_g: lux_cdz_g,
    mp_1871: mp_1871,
    ohm_de1: ohm_de1,
    ohm_de2: ohm_de2,
    ohm_occ: ohm_occ,
    t_start_iw: t_start_iw,
    t_ve: t_ve
  });

  //Germany post-war ADM2 (1945-05-08..1949-01-01) from BKG 1955 Bezirke/Regierungsbezirke
  let sbz_45_map = {
    "QQB": { name: "East Berlin", endonym: "Berlin (Sowjetischer Sektor)" },
    "QQC": { name: "Brandenburg", endonym: "Provinz Mark Brandenburg" },
    "QQD": { name: "Saxony", endonym: "Land Sachsen" },
    "QQE": { name: "Thuringia", endonym: "Land Thüringen" },
    "QQF": { name: "Brandenburg", endonym: "Provinz Mark Brandenburg" },
    "QQG": { name: "Thuringia", endonym: "Land Thüringen" },
    "QQH": { name: "Saxony-Anhalt", endonym: "Provinz Sachsen-Anhalt" },
    "QQK": { name: "Saxony", endonym: "Land Sachsen" },
    "QQL": { name: "Saxony", endonym: "Land Sachsen" },
    "QQM": { name: "Saxony-Anhalt", endonym: "Provinz Sachsen-Anhalt" },
    "QQN": { name: "Mecklenburg-Western Pomerania", endonym: "Land Mecklenburg-Vorpommern" },
    "QQP": { name: "Brandenburg", endonym: "Provinz Mark Brandenburg" },
    "QQR": { name: "Mecklenburg-Western Pomerania", endonym: "Land Mecklenburg-Vorpommern" },
    "QQS": { name: "Mecklenburg-Western Pomerania", endonym: "Land Mecklenburg-Vorpommern" },
    "QQU": { name: "Thuringia", endonym: "Land Thüringen" }
  };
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
    de_post_env_gs.push(g);
    let v2 = String(pr.VGHID2_LAND_BEZIRK || "");
    let v3 = String(pr.VGHID3_REGBEZ || "");
    let info = null;
    if ((stg === "DDR" || stg === "XOB") && sbz_45_map[v2]) info = sbz_45_map[v2];
    else if (frg_r_map[v3]) info = frg_r_map[v3];
    else if (frg_l_map[v2]) info = frg_l_map[v2];
    if (!info) continue;
    let bk = `${info.name}\u0000${info.endonym}`;
    if (!bkg_by_key.has(bk)) bkg_by_key.set(bk, [info.name, info.endonym, []]);
    bkg_by_key.get(bk)[2].push(g);
  }
  let de_post45_raw_u = de_post_env_gs.length > 0 ? await unionGeoms(de_post_env_gs) : null;
  let de_post45_env = (de_post45_raw_u && de_ex_union) ? await diffGeom(de_post45_raw_u, de_ex_union) : de_post45_raw_u;
  let de_post45_masks = de_post45_env
    ? { 7150: de_post45_env, 7168: de_post45_env, 4934: de_post45_env, 5490: de_post45_env, 3709: de_post45_env, 7227: de_post45_env, 7313: de_post45_env }
    : de_sid_masks;
  let bkg2_items = [];
  for (let [en, endo, gs] of bkg_by_key.values()) {
    let ug = await unionGeoms(gs);
    if (ug) bkg2_items.push([ug, en, endo, false]);
  }
  await iwb.fillEnvelopeHoles(bkg2_items, de_post45_env, 0.12);
  await emitDefactoClippedSlice(
    out, excluded, proxy, meta, bkg2_items, "MAG_DE_POST45_RB",
    t_ve, ts(1949, 1, 1), 2, bkg_src, [7227, 7150, 4934, 5490, 3709, 7168, 7313], 0.003, 5.0, de_post45_masks
  );

  //Austria ADM2 (1919-1955-07-27) split across First Republic, Anschluss pre-Gau, and Allied Occupation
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
  await iwb.fillEnvelopeHoles(at2_items, at_union, 0.12);
  let at_src_c = sc.cleanSourceString(meta.sources.ah_crownlands);
  await emitDefactoClippedSlice(out, excluded, proxy, meta, at2_items, "MAG_AT_IW_ADM2_PRE", t_start_iw, ts(1938, 3, 12), 2, at_src_c, [6995, 7089], 0.003, 5.0);
  await emitDefactoClippedSlice(out, excluded, proxy, meta, at2_items, "MAG_AT_IW_ADM2_ANS", ts(1938, 3, 12), ts(1938, 5, 24), 2, at_src_c, [7200], 0.003, 5.0);
  await emitDefactoClippedSlice(
    out, excluded, proxy, meta, at2_items, "MAG_AT_IW_ADM2_OCC",
    ts(1945, 3, 29), ts(1955, 7, 27), 2, at_src_c,
    [7150, 7168, 4934, 5490, 3709, 7227], 0.003, 5.0, at_occ_masks
  );

  // 3. Germany ADM3 (1919-1949)
  let mpidr_all_cleaned = [];
  for (let i = 0; i < mp_1871.length; i++) {
    let ft = mp_1871[i];
    let p = ft.properties || {};
    let g = await cleanSimpleGeom(ft.geometry);
    if (!g) continue;
    mpidr_all_cleaned.push({ geom: g, name: cleanMpidrName(p.NAME || "", spell_fix), land: Number(p.LAND || 0), id: p.ID });
  }
  let de7200_42 = await getBasePolityUnion(proxy, 7200, ts(1942, 6, 1));
  let al_arr39_clipped = [];
  if (elsass_cdz_g || loth_cdz_g || de7200_42) {
    let fr_arr39 = loadGeojsonFeatures(findGeojson("fr_trfgis_arrondissements_1939.geojson"));
    let al_mask = await unionGeoms([elsass_cdz_g, loth_cdz_g, de7200_42].filter(Boolean));
    for (let i = 0; i < fr_arr39.length; i++) {
      let anm = cleanName((fr_arr39[i].properties || {}).ar_name || "").toLowerCase().replace(/\b\w/g, (arg0_c) => arg0_c.toUpperCase());
      let g = await cleanSimpleGeom(fr_arr39[i].geometry);
      if (!anm || !g || !al_mask || !(await GeosFramework.intersects(al_mask, g))) continue;
      let gc = await clipGeom(g, al_mask);
      if (gc && (await approxKm2(gc)) >= 15.0) al_arr39_clipped.push([i, anm, gc]);
    }
  }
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
    if (ed >= ts(1944, 1, 1)) ed = t_ve;
    ed = Math.min(t_ve, ed);
    if (ed <= sd) continue;
    if (!de3_by_nm.has(nm)) de3_by_nm.set(nm, []);
    de3_by_nm.get(nm).push({ sd: sd, ed: ed, g: g });
  }
  let de3_coal = iwc.coalesceNamedOhmVersions(de3_by_nm, t_start_iw, t_ve);
  let ohm_de3_38_gs = [];
  let ohm_de3_39feb_gs = [];
  let ohm_de3_39_gs = [];
  let ohm_de3_gs = [];
  let t_de3_38 = ts(1938, 11, 15);
  let t_de3_39feb = ts(1939, 2, 15);
  let t_de3_39 = ts(1939, 11, 15);
  for (let [nm, vers] of de3_coal.entries()) {
    for (let v of vers) {
      ohm_de3_gs.push(v.g);
      if (v.sd <= t_de3_38 && t_de3_38 < v.ed) ohm_de3_38_gs.push(v.g);
      if (v.sd <= t_de3_39feb && t_de3_39feb < v.ed) ohm_de3_39feb_gs.push(v.g);
      if (v.sd <= t_de3_39 && t_de3_39 < v.ed) ohm_de3_39_gs.push(v.g);
      de3_items.push({ geom: v.g, name: nm, endonym: nm, t_start: v.sd, t_end: v.ed, group_key: `${nm}_OHM` });
    }
  }
  let ohm_de3_38_u = await unionGeoms(ohm_de3_38_gs);
  let ohm_de3_39feb_u = await unionGeoms(ohm_de3_39feb_gs);
  let ohm_de3_39_u = await unionGeoms(ohm_de3_39_gs);
  let ohm_de3_u = await unionGeoms(ohm_de3_gs);
  let mpidr_u = await unionGeoms(mpidr_all_cleaned.map((arg0_m) => arg0_m.geom));
  let de3_cov38_u = await unionGeoms([ohm_de3_38_u, mpidr_u].filter(Boolean));
  let de3_cov39feb_u = await unionGeoms([ohm_de3_39feb_u, mpidr_u].filter(Boolean));
  let de3_cov39_u = await unionGeoms([ohm_de3_39_u, mpidr_u].filter(Boolean));
  let de3_cov_u = await unionGeoms([ohm_de3_u, mpidr_u].filter(Boolean));
  let mpidr_de3_items = await iwc.buildMpidrWithOhmDe3(mpidr_all_cleaned, de3_coal, t_start_iw, t_ve);
  for (let i = 0; i < mpidr_de3_items.length; i++) de3_items.push(mpidr_de3_items[i]);
  //Annexed Wartheland / Zichenau / Sudetenland / Alsace-Lorraine / Luxembourg ADM3 inside 7200
  let ihpan_31 = loadGeojsonFeatures(findGeojson("ihpan_iirp_1931_powiaty_stats.geojson"));
  let t_zich_ohm = ts(1941, 5, 21);
  for (let i = 0; i < ihpan_31.length; i++) {
    let p = ihpan_31[i].properties || {};
    let pnm = cleanName(p.nazwa || p.powiat || "");
    let g = await cleanSimpleGeom(ihpan_31[i].geometry);
    if (!pnm || !g) continue;
    let rem_39 = de3_cov39_u ? await diffGeom(g, de3_cov39_u) : g;
    let rem_41 = de3_cov_u ? await diffGeom(g, de3_cov_u) : g;
    if (rem_39 && (await approxKm2(rem_39)) >= 4.0) {
      de3_items.push({ geom: rem_39, name: pnm, endonym: pnm, t_start: ts(1939, 10, 8), t_end: t_zich_ohm, group_key: `${pnm}_PL31_39_${i}` });
    }
    if (rem_41 && (await approxKm2(rem_41)) >= 4.0) {
      de3_items.push({ geom: rem_41, name: pnm, endonym: pnm, t_start: t_zich_ohm, t_end: t_ve, group_key: `${pnm}_PL31_41_${i}` });
    }
  }
  let t_sud_jan39 = ts(1939, 1, 1);
  let t_sud_may39 = ts(1939, 5, 1);
  for (let i = 0; i < cz30_pol.length; i++) {
    let nm = cleanName((cz30_pol[i].properties || {}).NAZEV || "");
    let g = await cleanSimpleGeom(cz30_pol[i].geometry);
    if (nm && g) {
      let rem_38 = de3_cov38_u ? await diffGeom(g, de3_cov38_u) : g;
      let rem_39feb = de3_cov39feb_u ? await diffGeom(g, de3_cov39feb_u) : g;
      let rem = de3_cov_u ? await diffGeom(g, de3_cov_u) : g;
      if (rem_38 && (await approxKm2(rem_38)) >= 4.0) {
        de3_items.push({ geom: rem_38, name: nm, endonym: nm, t_start: ts(1938, 10, 10), t_end: t_sud_jan39, group_key: `${nm}_CZ30_38_${i}` });
      }
      if (rem_39feb && (await approxKm2(rem_39feb)) >= 4.0) {
        de3_items.push({ geom: rem_39feb, name: nm, endonym: nm, t_start: t_sud_jan39, t_end: t_sud_may39, group_key: `${nm}_CZ30_39F_${i}` });
      }
      if (rem && (await approxKm2(rem)) >= 4.0) {
        de3_items.push({ geom: rem, name: nm, endonym: nm, t_start: t_sud_may39, t_end: t_ve, group_key: `${nm}_CZ30_${i}` });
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
      de3_items.push({ geom: g, name: cnm, endonym: cnm, t_start: ts(1940, 5, 10), t_end: ts(1944, 9, 10), group_key: `LU3_${cnm}_${i}` });
    }
  }
  let at3_items = [];
  for (let [g_a, en_a, end_a] of at2_items) {
    let rem_a = de3_cov_u ? await diffGeom(g_a, de3_cov_u) : g_a;
    if (rem_a && (await approxKm2(rem_a)) >= 1.0) at3_items.push([rem_a, en_a, end_a, false]);
  }
  let de3_env_42 = await unionGeoms([
    await getBasePolityUnion(proxy, 7200, ts(1939, 11, 15)),
    de7200_42,
    await getBasePolityUnion(proxy, 7200, ts(1944, 7, 1))
  ].filter(Boolean));
  if (de3_env_42) {
    let t_probe_42 = ts(1942, 12, 15);
    let fill_tups = [];
    let fill_refs = [];
    for (let i = 0; i < de3_items.length; i++) {
      let it = de3_items[i];
      if (Number(it.t_start) <= t_probe_42 && Number(it.t_end) > t_probe_42) {
        fill_tups.push([it.geom, it.name, it.endonym, false]);
        fill_refs.push(["de3", i]);
      }
    }
    for (let i = 0; i < at3_items.length; i++) {
      fill_tups.push([at3_items[i][0], at3_items[i][1], at3_items[i][2], false]);
      fill_refs.push(["at3", i]);
    }
    await iwb.fillEnvelopeHoles(fill_tups, de3_env_42, 0.25, 4000.0);
    for (let i = 0; i < fill_refs.length; i++) {
      let [kind, idx] = fill_refs[i];
      if (kind === "de3") de3_items[idx].geom = fill_tups[i][0];
      else at3_items[idx][0] = fill_tups[i][0];
    }
  }
  await emitDefactoClippedSlice(
    out, excluded, proxy, meta, de3_items, "MAG_DE_KR_IW",
    t_start_iw, t_ve, 3, de_kr_src, [7049, 4934, 3709, 5490, 6973, 7139, 7100, 7122, 7097, 7200, 7227, 7071], 0.004, 0.5
  );
  await emitDefactoClippedSlice(
    out, excluded, proxy, meta, at3_items, "MAG_AT_REICH_KR",
    t_start_iw, t_ve, 3, sc.cleanSourceString(meta.sources.ah_crownlands), [6995, 7089, 7200], 0.004, 0.5
  );

  let bkg55_kr = loadGeojsonFeatures(findGeojson("de_frg_gdr_1955_kreise_bkg.geojson"));
  let kr55_items = [];
  for (let i = 0; i < bkg55_kr.length; i++) {
    let gnm = cleanName((bkg55_kr[i].properties || {}).GEN || "");
    let g = await repairGeom(bkg55_kr[i].geometry);
    if (gnm && g) kr55_items.push([g, gnm, gnm, false]);
  }
  await iwb.fillEnvelopeHoles(kr55_items, de_post45_env, 0.12);
  await emitDefactoClippedSlice(
    out, excluded, proxy, meta, kr55_items, "MAG_DE_POST45_KR",
    t_ve, ts(1949, 1, 1), 3, bkg_src, [7227, 7150, 4934, 5490, 3709, 7168, 7313], 0.004, 0.5, de_post45_masks
  );

  // 4. Czechoslovakia & Protectorate (7218)
  let cz_land_nm = {
    "Čechy": ["Bohemia", "Land Böhmen / Země česká"],
    "Morava": ["Moravia", "Land Mähren / Země moravská"],
    "Slezsko": ["Moravia", "Land Mähren / Země moravská"]
  };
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

  let prot_pol_7218 = await getBasePolityUnion(proxy, 7218, ts(1942, 6, 1));
  let prot_kraje = loadGeojsonFeatures(findGeojson("cz_1942_1945_protektorat_kraje.geojson"));
  let prot2_items = [];
  for (let i = 0; i < prot_kraje.length; i++) {
    let pr = prot_kraje[i].properties || {};
    let nm_de = cleanName(pr["Kraj_neměcky"] || pr["Kraj_německy"] || pr["Kraj_česky"] || "");
    let nm_cz = cleanName(pr["Kraj_česky"] || nm_de);
    let g = await cleanSimpleGeom(prot_kraje[i].geometry);
    if (nm_de && g) prot2_items.push([g, `${nm_de} District`, `Oberlandratsbezirk ${nm_de} / ${nm_cz}`, false]);
  }
  if (prot_pol_7218) await iwb.fillEnvelopeHoles(prot2_items, prot_pol_7218, 0.15);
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
  if (prot_pol_7218) await iwb.fillEnvelopeHoles(prot3_items, prot_pol_7218, 0.15);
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
  let cz45_items = cz30_items.map((arg0_r) => arg0_r.slice());
  let sk_kraje_gs = [];
  for (let f of loadGeojsonFeatures(findGeojson("csr_1949_1960_sr_kraje_1949_1960_simpl2000.geojson"))) {
    let g = await cleanSimpleGeom(f.geometry);
    if (g) sk_kraje_gs.push(g);
  }
  let sk_u = sk_kraje_gs.length > 0 ? await unionGeoms(sk_kraje_gs) : null;
  let csr46_pol = await getBasePolityUnion(proxy, 7036, ts(1946, 7, 1));
  let cz45_env = (csr46_pol && sk_u) ? await diffGeom(csr46_pol, sk_u) : (cz_all_u || csr46_pol);
  if (cz45_env) await iwb.fillEnvelopeHoles(cz45_items, cz45_env, 0.15);
  await emitDefactoClippedSlice(out, excluded, proxy, meta, cz21_items, "MAG_CZ_OKR21", t_start_iw, ts(1931), 2, cz_src, [7036], 0.002, 2.0);
  await emitDefactoClippedSlice(out, excluded, proxy, meta, cz30_items, "MAG_CZ_OKR30", ts(1931), ts(1939, 3, 15), 2, cz_src, [7036], 0.002, 2.0);
  await emitDefactoClippedSlice(out, excluded, proxy, meta, cz45_items, "MAG_CZ_OKR45", ts(1945, 5, 11), ts(1949, 2, 1), 2, cz_src, [7036, 7150], 0.002, 2.0, cz45_env ? { 7150: cz45_env, 7036: cz45_env } : null);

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
  let gg_pol = await getBasePolityUnion(proxy, 7224, ts(1942, 6, 1));
  let gg_all_u = await unionGeoms(Array.from(gg_dist_gs.values()).flat());
  if (gg_pol && gg_all_u) {
    let rem_gal = [];
    for (let uft of loadGeojsonFeatures(findGeojson("geoboundaries_ukr_adm2.geojson"))) {
      let unm = cleanName((uft.properties || {}).shapeName || "");
      let ug = await cleanSimpleGeom(uft.geometry);
      if (!unm || !ug || !(await GeosFramework.intersects(gg_pol, ug))) continue;
      let cg = await diffGeom(await clipGeom(ug, gg_pol), gg_all_u);
      if (cg && (await approxKm2(cg)) >= 15.0) {
        rem_gal.push(cg);
        gg2_items.push({ geom: cg, name: `${unm} District`, endonym: `Kreishauptmannschaft ${unm}`, t_start: ts(1941, 8, 1), t_end: ts(1945, 1, 20), group_key: `Galizien_REM_${unm}` });
      }
    }
    let stan_u = await unionGeoms(rem_gal);
    if (stan_u) {
      let gal_en = gg1_items.find((arg0_x) => arg0_x.group_key === "Galizien");
      if (gal_en) gal_en.geom = await unionGeoms([gal_en.geom, stan_u]) || gal_en.geom;
    }
  }
  let gg_pol40 = await getBasePolityUnion(proxy, 7224, ts(1940, 10, 1));
  let fillObjSubset = async (arg0_arr, arg1_pred, arg2_env, arg3_deg) => {
    let sel = arg0_arr.filter(arg1_pred);
    if (sel.length === 0 || !arg2_env) return;
    let tups = sel.map((arg0_o) => [arg0_o.geom, arg0_o.name, arg0_o.endonym, false]);
    await iwb.fillEnvelopeHoles(tups, arg2_env, arg3_deg);
    for (let x = 0; x < sel.length; x++) sel[x].geom = tups[x][0];
  };
  await fillObjSubset(gg1_items, (arg0_o) => arg0_o.t_start < ts(1941, 1, 1), gg_pol40, 0.16);
  await fillObjSubset(gg1_items, () => true, gg_pol, 0.16);
  await fillObjSubset(gg2_items, (arg0_o) => arg0_o.t_start < ts(1941, 1, 1), gg_pol40, 0.16);
  await fillObjSubset(gg2_items, () => true, gg_pol, 0.16);
  await emitDefactoClippedSlice(out, excluded, proxy, meta, gg1_items, "MAG_GG_DIST", ts(1939, 10, 12), ts(1945, 1, 20), 1, gg_src, [7224], 0.002, 10.0);
  await emitDefactoClippedSlice(out, excluded, proxy, meta, gg2_items, "MAG_GG_KREIS", ts(1939, 10, 12), ts(1945, 1, 20), 2, gg_src, [7224], 0.002, 3.0);

  //District of Bialystok (7266) ADM1 & ADM2
  let bia_pol_7266 = await unionGeoms([
    await getBasePolityUnion(proxy, 7266, ts(1942, 6, 1)),
    await getBasePolityUnion(proxy, 7266, ts(1944, 7, 1))
  ].filter(Boolean));
  let bia1_items = [];
  for (let i = 0; i < ohm_occ.length; i++) {
    let pr = ohm_occ[i].properties || {};
    if (cleanName(pr.name || "") !== "Bezirk Bialystok") continue;
    let g = await cleanSimpleGeom(ohm_occ[i].geometry);
    if (g) bia1_items.push([g, "Białystok District", "Bezirk Bialystok", false]);
  }
  if (bia1_items.length > 0 || bia_pol_7266) {
    let ug_b = await unionGeoms(bia1_items.map((arg0_x) => arg0_x[0]).concat(bia_pol_7266 ? [bia_pol_7266] : []));
    await emitDefactoClippedSlice(
      out, excluded, proxy, meta,
      [[ug_b, "Białystok District", "Bezirk Bialystok", false]], "MAG_BIA_L1",
      ts(1941, 7, 1), ts(1944, 8, 15), 1, ohm_src, [7266], 0.002, 10.0
    );
  }
  let bia2_items = [];
  for (let i = 0; i < pl31_items.length; i++) {
    if (!bia_pol_7266 || (await GeosFramework.intersects(bia_pol_7266, pl31_items[i][0]))) {
      bia2_items.push(pl31_items[i].slice());
    }
  }
  if (bia_pol_7266 && bia2_items.length > 0) await iwb.fillEnvelopeHoles(bia2_items, bia_pol_7266, 0.30, 8000.0);
  await emitDefactoClippedSlice(
    out, excluded, proxy, meta, bia2_items, "MAG_BIA_L2",
    ts(1941, 7, 1), ts(1944, 8, 15), 2, pl_src, [7266], 0.003, 3.0
  );

  //Poland 1945-1950 Recovered Territories + 14/17 Voivodeships (covering 7150 Soviet & 7051 Poland)
  let tables_main = mc.getMagneticTables();
  let pl46_pol_7051 = await getBasePolityUnion(proxy, 7051, ts(1946, 7, 1));
  let pl_7051_mask = await unionGeoms([pl_post45_u, pl46_pol_7051].filter(Boolean));
  let pl_mask = { 7150: pl_post45_u, 7051: pl_7051_mask };
  let pl45_1_items = [];
  let pl45_tups = [];
  let pl45_meta = [];
  let seen_rec = new Set();
  for (let i = 0; i < ohm_occ.length; i++) {
    let pr = ohm_occ[i].properties || {};
    let nm = cleanName(pr.name || "");
    if (!pl_rec_names.has(nm) || !ohm_occ[i].geometry) continue;
    let sd = parseOhmTs(pr.start_date, t_ve);
    let ed = parseOhmTs(pr.end_date, ts(1946, 6, 28), true);
    let k = `${nm}_${sd}`;
    if (seen_rec.has(k)) continue;
    seen_rec.add(k);
    let g = await cleanSimpleGeom(ohm_occ[i].geometry);
    if (g) {
      let s0 = (sd <= ts(1945, 5, 1)) ? ts(1945, 1, 12) : sd;
      pl45_tups.push([g, nm, nm, false]);
      pl45_meta.push({ endonym: nm, group_key: nm, name: nm, source: ohm_src, t_end: ed, t_start: s0 });
    }
  }
  let skip_45_woj = new Set(["olsztyńskie", "szczecińskie", "wrocławskie", "koszalińskie", "zielonogórskie", "opolskie"]);
  let woj_en_map = tables_main.woj_en_map || {};
  let pre50_merge = {
    "koszalińskie": ["Szczecin Voivodeship", "Województwo szczecińskie", "Szczecin"],
    "zielonogórskie": ["Wrocław Voivodeship", "Województwo wrocławskie", "Wrocław"],
    "opolskie": ["Silesia Voivodeship", "Województwo śląskie", "Silesia"]
  };
  let pre50_gs = {};
  for (let i = 0; i < pl_prl50.length; i++) {
    let pr = pl_prl50[i].properties || {};
    let raw_w = cleanName(pr._1950_woj || "");
    let low_w = raw_w.toLowerCase();
    let g = await cleanSimpleGeom(pl_prl50[i].geometry);
    if (!raw_w || !g) continue;
    let target = pre50_merge[low_w] || [`${woj_en_map[low_w] || raw_w} Voivodeship`, `Województwo ${low_w}`, woj_en_map[low_w] || raw_w];
    if (low_w === "szczecińskie") target = ["Szczecin Voivodeship", "Województwo szczecińskie", "Szczecin"];
    else if (low_w === "wrocławskie") target = ["Wrocław Voivodeship", "Województwo wrocławskie", "Wrocław"];
    else if (low_w === "katowickie") target = ["Silesia Voivodeship", "Województwo śląskie", "Silesia"];
    if (!pre50_gs[target[2]]) pre50_gs[target[2]] = [target[0], target[1], []];
    pre50_gs[target[2]][2].push(g);
    if (skip_45_woj.has(low_w)) continue;
    let gr = pl_rec_u ? await diffGeom(g, pl_rec_u) : g;
    if (gr && (await approxKm2(gr)) >= 150.0) {
      let w_en = woj_en_map[low_w] || raw_w;
      pl45_tups.push([gr, `${w_en} Voivodeship`, `Województwo ${low_w}`, false]);
      pl45_meta.push({
        endonym: `Województwo ${low_w}`,
        group_key: w_en,
        name: `${w_en} Voivodeship`,
        source: prl_src,
        t_end: ts(1946, 6, 28),
        t_start: ts(1945, 1, 12)
      });
    }
  }
  await iwb.fillEnvelopeHoles(pl45_tups, pl_post45_u, 0.15);
  for (let i = 0; i < pl45_tups.length; i++) {
    pl45_1_items.push(Object.assign({}, pl45_meta[i], { geom: pl45_tups[i][0] }));
  }
  let pl46_tups = [];
  let pl46_keys = [];
  for (let [gk, [en, endo, gs]] of Object.entries(pre50_gs)) {
    let ug = await unionGeoms(gs);
    if (ug) {
      pl46_tups.push([ug, en, endo, false]);
      pl46_keys.push(gk);
    }
  }
  await iwb.fillEnvelopeHoles(pl46_tups, pl_7051_mask, 0.15);
  for (let i = 0; i < pl46_tups.length; i++) {
    pl45_1_items.push({
      geom: pl46_tups[i][0],
      name: pl46_tups[i][1],
      endonym: pl46_tups[i][2],
      t_start: ts(1946, 6, 28),
      t_end: ts(1950, 7, 6),
      group_key: `PL46_${pl46_keys[i]}`,
      source: prl_src
    });
  }
  await emitDefactoClippedSlice(
    out, excluded, proxy, meta, pl45_1_items, "MAG_PL_45_L1",
    ts(1945, 1, 12), ts(1950, 7, 6), 1, ohm_src, [7150, 7051], 0.002, 20.0, pl_mask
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

  let pl_prl_u = await unionGeoms(pl_prl_gs);
  await iwb.emitIwPartABridges(out, excluded, proxy, meta, {
    at2_items: at2_items,
    at_src: sc.cleanSourceString(meta.sources.ah_crownlands),
    at_union: at_union,
    cz30_pol: cz30_pol,
    cz_src: cz_src,
    ihpan_31: ihpan_31,
    ohm_occ: ohm_occ,
    ohm_src: ohm_src,
    pl50_pow: pl50_pow,
    pl_post45_u: pl_post45_u,
    pl_prl_u: pl_prl_u,
    pl_rec_u: pl_rec_u,
    pl_src: pl_src,
    ukr_src: sc.cleanSourceString(meta.sources.gb_ukr_adm2)
  });
}

module.exports = {
  extractInterwarWw2PartA: extractInterwarWw2PartA
};
