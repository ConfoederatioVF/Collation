"use strict";

/**
 * Interwar/WWII ADM2 and ADM3 regional gap-fill emitters for MAGNETIC sections 10 and 11.
 * @module magnetic/mag_iw_adm23_fill
 */

let fs = require("node:fs");
let path = require("node:path");
let lib = require("../region_extractor_lib");
let mc = require("./mag_common");
let adm_core = require("./mag_adm23_core");
let iwb = require("./mag_iw_bridges");
let iwc = require("./mag_iw_common");

let GeosFramework = lib.GeosFramework;
let approxKm2 = lib.approxKm2;
let cleanName = mc.cleanName;
let cleanSimpleGeom = mc.cleanSimpleGeom;
let clipGeom = mc.clipGeom;
let emitDefactoClippedSlice = iwc.emitDefactoClippedSlice;
let findGeojson = mc.findGeojson;
let getBasePolityUnion = iwc.getBasePolityUnion;
let loadGeojsonFeatures = mc.loadGeojsonFeatures;
let repairGeom = lib.repairGeom;
let sc = lib.sc;
let strictDiffGeom = iwc.strictDiffGeom;
let ts = lib.ts;
let unionGeoms = mc.unionGeoms;


/**
 * Emits Germany Part A ADM2 border seams (Waldeck, Wetzlar/Koblenz, Memel/Gumbinnen, Eupen/Aachen, Post-38 Grenzmark) + Mazury 1945 ADM2.
 * @alias magnetic.mag_iw_adm23_fill.emitDeAdm2Fixes
 * @param {Object} arg0_ctx
 * @returns {Promise<void>}
 */
async function emitDeAdm2Fixes (arg0_ctx) {
  //Convert from parameters
  let ctx = arg0_ctx || {};

  //Declare local instance variables.
  let de2_items = ctx.de2_items;
  let de_1914 = ctx.de_1914 || [];
  let grenzmark_de1_g = ctx.grenzmark_de1_g;
  let l5_early_u = ctx.l5_early_u;
  let l5_reich_u = ctx.l5_reich_u;
  let l5_weimar_u = ctx.l5_weimar_u;
  let mpidr_all = ctx.mpidr_all || [];
  let t_start_iw = ctx.t_start_iw;
  let t_ve = ctx.t_ve;

  let wal_gs = [];
  let eupen_gs = [];
  for (let i = 0; i < mpidr_all.length; i++) {
    let m = mpidr_all[i];
    if (m.land === 12200) wal_gs.push(m.geom);
    let knm_up = String(m.name || "").toUpperCase();
    if (knm_up === "EUPEN" || knm_up === "MALMEDY") eupen_gs.push(m.geom);
  }
  if (wal_gs.length > 0) {
    let wal_u = await unionGeoms(wal_gs);
    let wal_pre = (wal_u && l5_early_u) ? await strictDiffGeom(wal_u, l5_early_u) : wal_u;
    if (wal_pre && (await approxKm2(wal_pre)) >= 40.0) {
      de2_items.push({ geom: wal_pre, name: "Free State of Waldeck", endonym: "Freistaat Waldeck", t_start: t_start_iw, t_end: ts(1929, 5, 1), group_key: "Waldeck_FB" });
    }
  }
  let koblenz_14_g = null;
  let gumbinnen_14_g = null;
  for (let i = 0; i < de_1914.length; i++) {
    let p = de_1914[i].properties || {};
    let rnm = cleanName(p.REG_NAME || "");
    if (rnm === "Koblenz" || rnm === "Gumbinnen") {
      let g = await cleanSimpleGeom(de_1914[i].geometry);
      if (rnm === "Koblenz") koblenz_14_g = g;
      else gumbinnen_14_g = g;
    }
  }
  if (koblenz_14_g && l5_early_u) {
    let wetzlar_g = await strictDiffGeom(koblenz_14_g, l5_early_u);
    if (wetzlar_g && (await approxKm2(wetzlar_g)) >= 40.0) {
      de2_items.push({ geom: wetzlar_g, name: "Koblenz Region", endonym: "Regierungsbezirk Koblenz", t_start: t_start_iw, t_end: ts(1932, 10, 1), group_key: "Wetzlar_Koblenz" });
    }
  }
  if (gumbinnen_14_g && l5_weimar_u) {
    let memel_g = await strictDiffGeom(gumbinnen_14_g, l5_weimar_u);
    if (memel_g && (await approxKm2(memel_g)) >= 40.0) {
      de2_items.push({ geom: memel_g, name: "Gumbinnen Region", endonym: "Regierungsbezirk Gumbinnen", t_start: ts(1939, 3, 22), t_end: ts(1939, 11, 20), group_key: "Memel_Gumbinnen" });
    }
  }
  if (eupen_gs.length > 0 && l5_reich_u) {
    let eupen_rem = await strictDiffGeom(await unionGeoms(eupen_gs), l5_reich_u);
    if (eupen_rem && (await approxKm2(eupen_rem)) >= 30.0) {
      de2_items.push({ geom: eupen_rem, name: "Aachen Region", endonym: "Regierungsbezirk Aachen", t_start: ts(1940, 5, 18), t_end: t_ve, group_key: "Eupen_Aachen" });
    }
  }
  if (grenzmark_de1_g) {
    let gm_ex38 = await unionGeoms([ctx.rb_grenzmark_g, l5_reich_u].filter(Boolean));
    let gm_post38 = gm_ex38 ? await strictDiffGeom(grenzmark_de1_g, gm_ex38) : null;
    if (gm_post38 && (await approxKm2(gm_post38)) >= 40.0) {
      let gm_n = await clipGeom(gm_post38, GeosFramework.makeBox(14.0, 52.0, 18.0, 54.0));
      let gm_s = await clipGeom(gm_post38, GeosFramework.makeBox(14.0, 51.0, 18.0, 52.0));
      if (gm_n && (await approxKm2(gm_n)) >= 40.0) {
        de2_items.push({ geom: gm_n, name: "Frankfurt Region", endonym: "Regierungsbezirk Frankfurt", t_start: ts(1938, 10, 1), t_end: t_ve, group_key: "Frankfurt_GM38" });
      }
      if (gm_s && (await approxKm2(gm_s)) >= 40.0) {
        de2_items.push({ geom: gm_s, name: "Liegnitz Region", endonym: "Regierungsbezirk Liegnitz", t_start: ts(1938, 10, 1), t_end: t_ve, group_key: "Liegnitz_GM38" });
      }
    }
  }
}


/**
 * Builds cleaned historical geometries shared across 1919-1946 ADM2/ADM3 fill layers.
 * @alias magnetic.mag_iw_adm23_fill.collectAdm23FillInputs
 */
async function collectAdm23FillInputs (arg0_proxy) {
  //Convert from parameters
  let proxy = arg0_proxy;

  //Declare local instance variables.
  let at_u_gs = [];
  for (let f of loadGeojsonFeatures(findGeojson("eurostat_nuts2_2021_10m.geojson"))) {
    if (String((f.properties || {}).id || "").startsWith("AT") && f.geometry) {
      let g = await cleanSimpleGeom(f.geometry);
      if (g) at_u_gs.push(g);
    }
  }
  let cz_u_gs = [];
  for (let f of loadGeojsonFeatures(findGeojson("cz_1921_zeme.geojson"))) {
    let g = await cleanSimpleGeom(f.geometry);
    if (g) cz_u_gs.push(g);
  }
  let pl_rec_gs = [];
  let pl_rec_nm = new Set(["Okręg Śląsk Opolski (I)", "Okręg Dolny Śląsk (II)", "Okręg Pomorze Zachodnie (III)", "Okręg mazurski (IV)"]);
  let kg_gs = [];
  for (let f of loadGeojsonFeatures(findGeojson("ohm_occupied_europe_1939_1946.geojson"))) {
    let nm = cleanName((f.properties || {}).name || "");
    if (pl_rec_nm.has(nm) && f.geometry) {
      let g = await cleanSimpleGeom(f.geometry);
      if (g) pl_rec_gs.push(g);
    } else if (nm === "Калининградская область" && f.geometry) {
      let g = await cleanSimpleGeom(f.geometry);
      if (g) kg_gs.push(g);
    }
  }
  let pl_prl50 = loadGeojsonFeatures(findGeojson("ihpan_prl_1950_17voivodeships.geojson"));
  let pl_prl_gs = [];
  for (let f of pl_prl50) {
    let g = await cleanSimpleGeom(f.geometry);
    if (g) pl_prl_gs.push(g);
  }
  let pl_post45_u = await unionGeoms(pl_prl_gs.concat(pl_rec_gs));
  let pl46_pol_7051 = proxy ? await getBasePolityUnion(proxy, 7051, ts(1946, 7, 1)) : null;
  let pl_7051_46_u = await unionGeoms([pl_post45_u, pl46_pol_7051].filter(Boolean));
  let kg_u = await unionGeoms(kg_gs);
  let kg_g = (kg_u && pl_post45_u) ? await strictDiffGeom(kg_u, pl_post45_u) : kg_u;

  let ep_clip = await unionGeoms([kg_g, pl_7051_46_u].filter(Boolean));
  let mpidr_ep = [];
  for (let f of loadGeojsonFeatures(findGeojson("mpidr_german_empire_1871_districts.geojson"))) {
    let p = f.properties || {};
    let g = await cleanSimpleGeom(f.geometry);
    if (g && ep_clip && (await GeosFramework.intersects(ep_clip, g))) {
      mpidr_ep.push([g, cleanName(p.NAME || ""), cleanName(p.NAME || ""), false]);
    }
  }
  let pl50_items = [];
  let pl50_gs = [];
  for (let f of loadGeojsonFeatures(findGeojson("ihpan_prl_1950_powiaty.geojson"))) {
    let pnm = cleanName((f.properties || {})._1950_pow || "");
    let g = await cleanSimpleGeom(f.geometry);
    if (pnm && g) {
      pl50_items.push([g, pnm, pnm, false]);
      pl50_gs.push(g);
    }
  }
  let pl50_u = await unionGeoms(pl50_gs);
  let pl_maz_rem = [];
  for (let [g, nm, endo] of mpidr_ep) {
    if (pl_7051_46_u) {
      let gc = await clipGeom(g, pl_7051_46_u);
      let rem = (gc && pl50_u) ? await strictDiffGeom(gc, pl50_u) : gc;
      if (rem && (await approxKm2(rem)) >= 5.0) pl_maz_rem.push([rem, `${nm} County`, `Powiat ${nm}`, false]);
    }
  }
  let pl21_items = [];
  for (let f of loadGeojsonFeatures(findGeojson("ihpan_iirp_1921_powiaty_stats.geojson"))) {
    let pnm = cleanName((f.properties || {}).nazwa || "");
    let g = await cleanSimpleGeom(f.geometry);
    if (pnm && g) pl21_items.push([g, `${pnm} County`, `Powiat ${pnm}`, false]);
  }
  let ih31 = loadGeojsonFeatures(findGeojson("ihpan_iirp_1931_powiaty_stats.geojson"));
  let pl31_items = [];
  let pl31_gs = [];
  for (let f of ih31) {
    let p = f.properties || {};
    let pnm = cleanName(p.nazwa || p.powiat || "");
    let g = await cleanSimpleGeom(f.geometry);
    if (pnm && g) {
      pl31_items.push([g, `${pnm} County`, `Powiat ${pnm}`, false]);
      pl31_gs.push(g);
    }
  }
  let pl31_u = await unionGeoms(pl31_gs);
  let gg_items = [];
  let gg_gs = [];
  for (let f of loadGeojsonFeatures(findGeojson("ihpan_general_government_1943_powiaty.geojson"))) {
    let pr = f.properties || {};
    let dnm = cleanName(pr.distrikt || "");
    let knm = cleanName(pr.kreis || "");
    let g = await cleanSimpleGeom(f.geometry);
    if (!dnm || !knm || !g) continue;
    let sd_gg = (dnm === "Galizien") ? ts(1941, 8, 1) : ts(1939, 10, 12);
    gg_gs.push(g);
    gg_items.push({ geom: g, name: `${knm} District`, endonym: `Kreishauptmannschaft ${knm}`, t_start: sd_gg, t_end: ts(1945, 1, 20), group_key: `${dnm}_${knm}` });
  }
  let gg_all_u = await unionGeoms(gg_gs);
  let gg_pol = proxy ? await getBasePolityUnion(proxy, 7224, ts(1942, 6, 1)) : null;
  if (gg_all_u && gg_pol) {
    for (let uft of loadGeojsonFeatures(findGeojson("geoboundaries_ukr_adm2.geojson"))) {
      let unm = cleanName((uft.properties || {}).shapeName || "");
      let ug = await cleanSimpleGeom(uft.geometry);
      if (!unm || !ug || !(await GeosFramework.intersects(gg_pol, ug))) continue;
      let cg = await strictDiffGeom(await clipGeom(ug, gg_pol), gg_all_u);
      if (cg && (await approxKm2(cg)) >= 15.0) {
        gg_items.push({ geom: cg, name: `${unm} District`, endonym: `Kreishauptmannschaft ${unm}`, t_start: ts(1941, 8, 1), t_end: ts(1945, 1, 20), group_key: `Galizien_REM_${unm}` });
      }
    }
  }
  //Return statement
  return {
    at_union: await unionGeoms(at_u_gs),
    cz_u: await unionGeoms(cz_u_gs),
    gg_items: gg_items,
    kg_g: kg_g,
    mpidr_ep: mpidr_ep,
    pl21_items: pl21_items,
    pl31_items: pl31_items,
    pl31_u: pl31_u,
    pl50_items: pl50_items.concat(pl_maz_rem),
    pl_7051_46_u: pl_7051_46_u,
    pl_maz_rem: pl_maz_rem,
    pl_post45_u: pl_post45_u
  };
}


/**
 * Emits Western USSR ADM2, Slovenia CdZ ADM2, Liechtenstein ADM2/3, and all 1919-1946 surrounding European ADM3 layers.
 * @alias magnetic.mag_iw_adm23_fill.emitIwAdm23Fill
 */
async function emitIwAdm23Fill (arg0_out, arg1_excluded, arg2_proxy, arg3_meta, arg4_ctx) {
  //Convert from parameters
  let ctx = arg4_ctx || {};
  let excluded = arg1_excluded;
  let meta = arg3_meta;
  let out = arg0_out;
  let proxy = arg2_proxy;

  //Declare local instance variables.
  let balt_all = ctx.balt_all || [];
  let balt_u = await unionGeoms(balt_all.map((arg0_x) => arg0_x[0]));
  let inp = await collectAdm23FillInputs(proxy);
  let t_iw0 = ts(1919, 1, 1);
  let t_end_all = ts(1950, 1, 1);
  let t_ussr_end = ts(1947, 1, 1);

  let pl_src = sc.cleanSourceString(meta.sources.ihpan_iirp);
  let prl_src = sc.cleanSourceString(meta.sources.ihpan_prl);
  let lau_src = sc.cleanSourceString(meta.sources.eurostat_lau);
  let nl_src = sc.cleanSourceString(meta.sources.nl_nlgis);
  let hu_src = sc.cleanSourceString(meta.sources.ah_hungary_1910);
  let it_src = sc.cleanSourceString(meta.sources.italy_demopast);

  // 1. Mazury 1945 ADM2 gap & Liechtenstein ADM2/3
  if (inp.pl_maz_rem.length > 0) {
    await emitDefactoClippedSlice(out, excluded, proxy, meta, inp.pl_maz_rem, "MAG_PL_MAZ45_L2", ts(1945, 1, 12), t_end_all, 2, sc.cleanSourceString(meta.sources.de_mpidr_1871), [7051, 7150], 0.003, 2.0, { 7150: inp.pl_post45_u, 7051: inp.pl_7051_46_u });
  }

  let gn = adm_core.loadGeonamesAdminLookup();
  let lau21 = await adm_core.loadLauRows("LAU_RG_01M_2021_4326.gpkg", "LAU_RG_01M_2021_4326", ["LI", "BE", "CH", "LT", "SE"]);
  let li_items = (lau21.LI || []).map((arg0_r) => [arg0_r[2], arg0_r[1], arg0_r[1], false]);
  if (li_items.length > 0) {
    await emitDefactoClippedSlice(out, excluded, proxy, meta, li_items, "MAG_LI_IW_L2", t_iw0, t_end_all, 2, lau_src, [5197], 0.003, 1.0);
    await emitDefactoClippedSlice(out, excluded, proxy, meta, li_items, "MAG_LI_IW_L3", t_iw0, t_end_all, 3, lau_src, [5197], 0.003, 0.5);
  }

  // 2. Western USSR (7150) ADM2 (1919-1946)
  let central_box = GeosFramework.makeBox(8.5, 45.0, 27.6, 60.2);
  let csr46_pol = await getBasePolityUnion(proxy, 7036, ts(1946, 7, 1));
  let de_sk_hu_ro_u = await unionGeoms([inp.pl_post45_u, inp.at_union, csr46_pol || ctx.sk_full_u, ctx.hu46_mask, ctx.ro50_mask, ctx.yug_all_u, ctx.bg50_mask, ctx.dk_mask_u].filter(Boolean));
  let de_7150_only = await strictDiffGeom(GeosFramework.makeBox(8.5, 47.0, 15.15, 55.2), await unionGeoms([inp.pl_post45_u, inp.at_union].filter(Boolean)));
  let central_non_ussr_ex = await unionGeoms([de_sk_hu_ro_u, de_7150_only].filter(Boolean));

  let ohm_occ_u = loadGeojsonFeatures(findGeojson("ohm_occupied_europe_1939_1946.geojson"));
  let podk_ohm_gs = [];
  for (let i = 0; i < ohm_occ_u.length; i++) {
    if (cleanName((ohm_occ_u[i].properties || {}).name || "") === "Podkarpatská Rus" && ohm_occ_u[i].geometry) {
      let g_p = await cleanSimpleGeom(ohm_occ_u[i].geometry);
      if (g_p) podk_ohm_gs.push(g_p);
    }
  }
  let podk_ohm_u = podk_ohm_gs.length > 0 ? await unionGeoms(podk_ohm_gs) : null;
  let ukr_a2 = loadGeojsonFeatures(findGeojson("geoboundaries_ukr_adm2.geojson"));
  let ukr2_items = [];
  let ukr2_gs = [];
  for (let i = 0; i < ukr_a2.length; i++) {
    let nm = cleanName((ukr_a2[i].properties || {}).shapeName || "");
    let g = await cleanSimpleGeom(ukr_a2[i].geometry);
    if (!nm || !g || !(await GeosFramework.intersects(central_box, g))) continue;
    let gc = await clipGeom(g, central_box);
    if (gc && (await approxKm2(gc)) >= 10.0) {
      ukr2_items.push([gc, `${nm} District`, nm, false]);
    }
  }
  let ukr_raw_u = ukr2_items.length > 0 ? await unionGeoms(ukr2_items.map((arg0_x) => arg0_x[0])) : null;
  let ukr_env_raw = (ukr_raw_u || podk_ohm_u) ? await unionGeoms([ukr_raw_u, podk_ohm_u].filter(Boolean)) : null;
  let ukr_env = (ukr_env_raw && central_non_ussr_ex) ? await strictDiffGeom(ukr_env_raw, central_non_ussr_ex) : ukr_env_raw;
  if (ukr_env) await iwb.fillEnvelopeHoles(ukr2_items, ukr_env, 0.10);
  ukr2_gs = ukr2_items.map((arg0_x) => arg0_x[0]);
  let ukr2_u = await unionGeoms(ukr2_gs);
  let ukr_7150_mask = (ukr2_u && central_non_ussr_ex) ? await strictDiffGeom(ukr2_u, central_non_ussr_ex) : ukr2_u;
  let non_ussr_39_ex = await unionGeoms([inp.at_union, ctx.sk_full_u, ctx.hu46_mask, ctx.ro50_mask, ctx.yug_all_u, ctx.bg50_mask, ctx.dk_mask_u, de_7150_only].filter(Boolean));
  let ukr_39_mask = (ukr2_u && non_ussr_39_ex) ? await strictDiffGeom(ukr2_u, non_ussr_39_ex) : ukr2_u;
  let t_s39 = ts(1939, 9, 17);
  let t_barb = ts(1941, 6, 22);
  let t_lib44 = ts(1944, 7, 1);
  let ukr_src = sc.cleanSourceString(meta.sources.gb_ukr_adm2);
  if (ukr2_items.length > 0 && ukr_7150_mask) {
    await emitDefactoClippedSlice(out, excluded, proxy, meta, ukr2_items, "MAG_USSR_UKR_A2", t_iw0, t_s39, 2, ukr_src, [7150], 0.004, 5.0, { 7150: ukr_7150_mask });
    await emitDefactoClippedSlice(out, excluded, proxy, meta, ukr2_items, "MAG_USSR_UKR44_A2", t_lib44, t_ussr_end, 2, ukr_src, [7150], 0.004, 5.0, { 7150: ukr_7150_mask });
  }
  if (ukr2_items.length > 0 && ukr_39_mask) {
    await emitDefactoClippedSlice(out, excluded, proxy, meta, ukr2_items, "MAG_USSR_UKR39_A2", t_s39, t_barb, 2, ukr_src, [7150], 0.004, 5.0, { 7150: ukr_39_mask });
  }
  let wblr_ex = await unionGeoms([ukr2_u, balt_u, central_non_ussr_ex].filter(Boolean));
  let wblr_mask = inp.pl31_u ? (wblr_ex ? await strictDiffGeom(inp.pl31_u, wblr_ex) : inp.pl31_u) : null;
  let wblr_39_ex = await unionGeoms([ukr2_u, balt_u, non_ussr_39_ex].filter(Boolean));
  let wblr_39_mask = inp.pl31_u ? (wblr_39_ex ? await strictDiffGeom(inp.pl31_u, wblr_39_ex) : inp.pl31_u) : null;
  if (wblr_39_mask && (await approxKm2(wblr_39_mask)) >= 50.0) {
    await emitDefactoClippedSlice(out, excluded, proxy, meta, inp.pl31_items, "MAG_USSR_WBLR39_A2", t_s39, t_barb, 2, pl_src, [7150], 0.003, 5.0, { 7150: wblr_39_mask });
  }
  if (wblr_mask && (await approxKm2(wblr_mask)) >= 50.0) {
    await emitDefactoClippedSlice(out, excluded, proxy, meta, inp.pl31_items, "MAG_USSR_WBLR_A2", t_lib44, t_ussr_end, 2, pl_src, [7150], 0.003, 5.0, { 7150: wblr_mask });
  }
  if (balt_all.length > 0 && balt_u) {
    await emitDefactoClippedSlice(out, excluded, proxy, meta, balt_all, "MAG_USSR_BALT_A2", t_s39, t_ussr_end, 2, ctx.balt_src, [7150], 0.003, 5.0, { 7150: balt_u });
  }
  if (inp.kg_g && (await approxKm2(inp.kg_g)) >= 50.0) {
    await emitDefactoClippedSlice(out, excluded, proxy, meta, inp.mpidr_ep, "MAG_USSR_KALIN_A2", ts(1945, 4, 9), t_ussr_end, 2, sc.cleanSourceString(meta.sources.de_mpidr_1871), [7150], 0.003, 2.0, { 7150: inp.kg_g });
    await emitDefactoClippedSlice(out, excluded, proxy, meta, inp.mpidr_ep, "MAG_USSR_KALIN_L3", ts(1945, 4, 9), t_ussr_end, 3, sc.cleanSourceString(meta.sources.de_mpidr_1871), [7150], 0.004, 1.0, { 7150: inp.kg_g });
  }

  // 3. Surrounding European Polities ADM3 (1919-1949)
  let be3_items = (lau21.BE || []).map((arg0_r) => [arg0_r[2], arg0_r[1], arg0_r[1], false]);
  if (be3_items.length > 0) {
    await emitDefactoClippedSlice(out, excluded, proxy, meta, be3_items, "MAG_BE_PRE40_L3", t_iw0, ts(1940, 5, 17), 3, lau_src, [6182], 0.005, 0.35);
    await emitDefactoClippedSlice(out, excluded, proxy, meta, be3_items, "MAG_BE_POST44_L3", ts(1944, 9, 15), t_end_all, 3, lau_src, [6182], 0.005, 0.35);
  }
  let nl30_items = [];
  for (let f of loadGeojsonFeatures(findGeojson("nl_1930_municipalities_nlgis.geojson"))) {
    let nm = cleanName((f.properties || {}).name || "");
    let g = await repairGeom(f.geometry);
    if (nm && g) nl30_items.push([g, nm, nm, false]);
  }
  if (nl30_items.length > 0) {
    await emitDefactoClippedSlice(out, excluded, proxy, meta, nl30_items, "MAG_NL_IW_L3", t_iw0, t_end_all, 3, nl_src, [6264, 6607], 0.005, 0.35);
  }
  if (ctx.lu3_items && ctx.lu3_items.length > 0) {
    await emitDefactoClippedSlice(out, excluded, proxy, meta, ctx.lu3_items, "MAG_LU_PRE40_L3", t_iw0, ts(1940, 5, 10), 3, ctx.lu_src, [6263], 0.004, 0.35);
    await emitDefactoClippedSlice(out, excluded, proxy, meta, ctx.lu3_items, "MAG_LU_POST44_L3", ts(1944, 9, 15), ts(1945, 1, 1), 3, ctx.lu_src, [6263], 0.004, 0.35);
  }
  if (ctx.fr3_items && ctx.fr3_items.length > 0) {
    await emitDefactoClippedSlice(out, excluded, proxy, meta, ctx.fr3_items, "MAG_FR_POST45_L3", ts(1945, 1, 1), t_end_all, 3, sc.cleanSourceString(meta.sources.fr_cantons), [7289], 0.005, 0.5);
  }

  //Switzerland Bezirke (5792) + Poland / GG / Bialystok / W. USSR + Hungary/Slovakia + Yugoslavia/Slovenia + Italy + Lithuania + S. Sweden
  let ch_bez_gs = new Map();
  let ch_all_pts = [];
  for (let pts of Object.values(gn.ch_pts_by_canton || {})) {
    for (let pt of pts) ch_all_pts.push(pt);
  }
  for (let [lid, , g] of (lau21.CH || [])) {
    let bfs = (lid.startsWith("CH") ? lid.slice(2) : lid).replace(/^0+/, "");
    let bez = gn.ch_bfs_to_bez[bfs];
    if (!bez && ch_all_pts.length > 0) {
      let pt = await GeosFramework.representativePoint(g);
      if (pt) {
        let px = Array.isArray(pt) ? pt[0] : pt.coordinates[0];
        let py = Array.isArray(pt) ? pt[1] : pt.coordinates[1];
        let best_d = Infinity;
        for (let x = 0; x < ch_all_pts.length; x++) {
          let d = (ch_all_pts[x][0] - px)*(ch_all_pts[x][0] - px) + (ch_all_pts[x][1] - py)*(ch_all_pts[x][1] - py);
          if (d < best_d) { best_d = d; bez = ch_all_pts[x][2]; }
        }
      }
    }
    if (bez) {
      if (!ch_bez_gs.has(bez)) ch_bez_gs.set(bez, []);
      ch_bez_gs.get(bez).push(g);
    }
  }
  let ch_bez_items = [];
  for (let k of Array.from(ch_bez_gs.keys()).sort()) {
    let snm = gn.best_name[`CH\u0000${k}`] || k;
    let ug = await unionGeoms(ch_bez_gs.get(k));
    if (ug) ch_bez_items.push([ug, `${snm} District`, `Bezirk ${snm}`, false]);
  }
  if (ch_bez_items.length > 0) {
    await emitDefactoClippedSlice(out, excluded, proxy, meta, ch_bez_items, "MAG_CH_BEZ_L3", t_iw0, t_end_all, 3, lau_src, [5792], 0.004, 1.0);
  }

  let podk_g = await getBasePolityUnion(proxy, 7036, ts(1930, 6, 1));
  let cz_at_ex = await unionGeoms([inp.cz_u, inp.at_union].filter(Boolean));
  let sk_7036_m = (podk_g && cz_at_ex) ? await strictDiffGeom(podk_g, cz_at_ex) : podk_g;
  let hu_sk_ro_7150 = await unionGeoms([ctx.hu46_mask, ctx.sk_full_u, ctx.ro50_mask].filter(Boolean));
  let hu_sids_all = Array.from(new Set((ctx.hu_sids || []).concat([7036, 7216, 6650, 7150])));
  if (ctx.hu2_items && ctx.hu2_items.length > 0) {
    await emitDefactoClippedSlice(
      out, excluded, proxy, meta, ctx.hu2_items, "MAG_HU_SK_IW_L3", ts(1920, 1, 1), t_end_all, 3, hu_src,
      hu_sids_all, 0.003, 1.0, { 7036: sk_7036_m, 7150: hu_sk_ro_7150, 6650: hu_sk_ro_7150 }
    );
  }

  if (inp.pl21_items.length > 0) {
    await emitDefactoClippedSlice(out, excluded, proxy, meta, inp.pl21_items, "MAG_PL_POW21_L3", t_iw0, ts(1931, 1, 1), 3, pl_src, [7051], 0.003, 2.0);
  }
  if (inp.pl31_items.length > 0) {
    await emitDefactoClippedSlice(out, excluded, proxy, meta, inp.pl31_items, "MAG_PL_POW31_L3", ts(1931, 1, 1), ts(1939, 9, 28), 3, pl_src, [7051], 0.003, 2.0);
    let bia_pol_7266 = await unionGeoms([
      await getBasePolityUnion(proxy, 7266, ts(1942, 6, 1)),
      await getBasePolityUnion(proxy, 7266, ts(1944, 7, 1))
    ].filter(Boolean));
    let bia3_items = [];
    for (let i = 0; i < inp.pl31_items.length; i++) {
      if (!bia_pol_7266 || (await GeosFramework.intersects(bia_pol_7266, inp.pl31_items[i][0]))) {
        bia3_items.push(inp.pl31_items[i].slice());
      }
    }
    if (bia_pol_7266 && bia3_items.length > 0) await iwb.fillEnvelopeHoles(bia3_items, bia_pol_7266, 0.30, 8000.0);
    await emitDefactoClippedSlice(out, excluded, proxy, meta, bia3_items, "MAG_BIA_L3", ts(1941, 7, 1), ts(1944, 8, 15), 3, pl_src, [7266], 0.003, 2.0);
  }
  if (inp.gg_items.length > 0) {
    let gg_pol40 = await getBasePolityUnion(proxy, 7224, ts(1940, 10, 1));
    let gg_pol42 = await getBasePolityUnion(proxy, 7224, ts(1942, 6, 1));
    let gg_pre = inp.gg_items.filter((arg0_o) => arg0_o.t_start < ts(1941, 1, 1));
    let gg_tups1 = gg_pre.map((arg0_o) => [arg0_o.geom, arg0_o.name, arg0_o.endonym, false]);
    if (gg_pol40) await iwb.fillEnvelopeHoles(gg_tups1, gg_pol40, 0.16);
    for (let i = 0; i < gg_pre.length; i++) gg_pre[i].geom = gg_tups1[i][0];
    let gg_tups2 = inp.gg_items.map((arg0_o) => [arg0_o.geom, arg0_o.name, arg0_o.endonym, false]);
    if (gg_pol42) await iwb.fillEnvelopeHoles(gg_tups2, gg_pol42, 0.16);
    for (let i = 0; i < inp.gg_items.length; i++) inp.gg_items[i].geom = gg_tups2[i][0];
    await emitDefactoClippedSlice(out, excluded, proxy, meta, inp.gg_items, "MAG_GG_KREIS_L3", ts(1939, 10, 12), ts(1945, 1, 20), 3, sc.cleanSourceString([meta.sources.ihpan_iirp, meta.sources.ohm_adm_boundaries]), [7224], 0.003, 2.0);
  }
  let pol_georef_dir = path.join(mc.REPO_ROOT, "histmap/1.data_raw/population_regional/POLARIS/_shared/subadmin/georef");
  let eblr_ex = await unionGeoms([inp.pl31_u, ukr2_u, balt_u, central_non_ussr_ex, inp.kg_g].filter(Boolean));
  for (let [tag_eb, fn_eb, t0_eb, t1_eb] of [
    ["EBLR26", "traced_belarus_1926.geojson", t_iw0, ts(1939, 12, 4)],
    ["EBLR45", "traced_belarus_1945_1953.geojson", ts(1944, 9, 20), t_ussr_end]
  ]) {
    let fp_eb = path.join(pol_georef_dir, fn_eb);
    let eb_feats = fs.existsSync(fp_eb) ? (lib.loadJson(fp_eb).features || []) : [];
    let eb_items = [];
    let eb_gs = [];
    for (let f of eb_feats) {
      let g = await cleanSimpleGeom(f.geometry);
      let nm = cleanName((f.properties || {}).name || "");
      if (nm && g && (await GeosFramework.intersects(central_box, g))) {
        let gc = await clipGeom(g, central_box);
        if (gc) {
          eb_items.push([gc, nm, nm, false]);
          eb_gs.push(gc);
        }
      }
    }
    let eb_mask = eb_gs.length > 0 ? await unionGeoms(eb_gs) : null;
    if (eb_mask && eblr_ex) eb_mask = await strictDiffGeom(eb_mask, eblr_ex);
    if (eb_mask && (await approxKm2(eb_mask)) >= 50.0) {
      await emitDefactoClippedSlice(out, excluded, proxy, meta, eb_items, `MAG_USSR_${tag_eb}_A2`, t0_eb, t1_eb, 2, ctx.ohm_src || pl_src, [7150], 0.004, 5.0, { 7150: eb_mask });
    }
  }
  if (inp.pl50_items.length > 0) {
    await emitDefactoClippedSlice(out, excluded, proxy, meta, inp.pl50_items, "MAG_PL_45_L3", ts(1945, 1, 12), t_end_all, 3, prl_src, [7051, 7150], 0.003, 2.0, { 7150: inp.pl_post45_u, 7051: inp.pl_7051_46_u });
  }
  let ussr_a3_box = GeosFramework.makeBox(19.0, 47.0, 23.2, 56.0);
  let wblr_39_l3_m = wblr_39_mask ? await clipGeom(wblr_39_mask, ussr_a3_box) : null;
  let wblr_l3_m = wblr_mask ? await clipGeom(wblr_mask, ussr_a3_box) : null;
  let ukr_39_l3_m = ukr_39_mask ? await clipGeom(ukr_39_mask, ussr_a3_box) : null;
  let ukr_l3_m = ukr_7150_mask ? await clipGeom(ukr_7150_mask, ussr_a3_box) : null;
  if (wblr_39_l3_m && (await approxKm2(wblr_39_l3_m)) >= 30.0) {
    await emitDefactoClippedSlice(out, excluded, proxy, meta, inp.pl31_items, "MAG_USSR_WBLR39_L3", t_s39, t_barb, 3, pl_src, [7150], 0.003, 2.0, { 7150: wblr_39_l3_m });
  }
  if (wblr_l3_m && (await approxKm2(wblr_l3_m)) >= 30.0) {
    await emitDefactoClippedSlice(out, excluded, proxy, meta, inp.pl31_items, "MAG_USSR_WBLR_L3", t_lib44, t_ussr_end, 3, pl_src, [7150], 0.003, 2.0, { 7150: wblr_l3_m });
  }
  if (ukr_39_l3_m && (await approxKm2(ukr_39_l3_m)) >= 30.0) {
    await emitDefactoClippedSlice(out, excluded, proxy, meta, ukr2_items, "MAG_USSR_UKR39_L3", t_s39, t_barb, 3, ukr_src, [7150], 0.004, 2.0, { 7150: ukr_39_l3_m });
  }
  if (ukr_l3_m && (await approxKm2(ukr_l3_m)) >= 30.0) {
    await emitDefactoClippedSlice(out, excluded, proxy, meta, ukr2_items, "MAG_USSR_UKR_L3", t_lib44, t_ussr_end, 3, ukr_src, [7150], 0.004, 2.0, { 7150: ukr_l3_m });
  }

  if (ctx.yu2_items && ctx.yu2_items.length > 0) {
    let it_yu_mask = (ctx.svn_u || ctx.hrv_u)
      ? await strictDiffGeom(await unionGeoms([ctx.svn_u, ctx.hrv_u].filter(Boolean)), ctx.it36_u)
      : null;
    let yu3_items = ctx.yu2_items.map((arg0_x) => arg0_x.slice());
    if (ctx.svn_u) {
      let svn3_tups = [];
      let svn3_idx = [];
      for (let i = 0; i < yu3_items.length; i++) {
        if (await GeosFramework.intersects(ctx.svn_u, yu3_items[i][0])) {
          svn3_tups.push(yu3_items[i]);
          svn3_idx.push(i);
        }
      }
      if (svn3_tups.length > 0) await iwb.fillEnvelopeHoles(svn3_tups, ctx.svn_u, 0.25, 4000.0);
    }
    let yu3_m = { 7150: ctx.yug_all_u, 7282: ctx.yug_7282_mask, 6607: ctx.svn_u, 6520: it_yu_mask };
    await emitDefactoClippedSlice(
      out, excluded, proxy, meta, yu3_items, "MAG_YU53_IW_L3", t_iw0, t_end_all, 3, ctx.yu_src,
      [7061, 7185, 7259, 7281, 7262, 7261, 7284, 7287, 7307, 7270, 7275, 7282, 6607, 6520, 7150], 0.003, 1.5, yu3_m
    );
  }
  for (let [tag_i, fn_i, t0_i, t1_i, sids_i] of [
    ["31", "province_1931.geojson", ts(1920, 11, 12), ts(1943, 9, 10), [6520]],
    ["36", "province_1936.geojson", ts(1943, 9, 10), ts(1946, 1, 1), [7285, 7283, 7282, 6520, 7227]],
    ["51", "province_1951.geojson", ts(1946, 1, 1), t_end_all, [6520, 7321]]
  ]) {
    let items_i = [];
    for (let f of loadGeojsonFeatures(findGeojson(fn_i))) {
      let pnm = cleanName((f.properties || {}).DEN_PROV || "");
      if (pnm.toLowerCase().startsWith("forl") && pnm !== "Forlì") pnm = "Forlì";
      let g = await cleanSimpleGeom(f.geometry);
      if (pnm && g) items_i.push([g, pnm, `Provincia di ${pnm}`, false]);
    }
    if (tag_i === "31" || tag_i === "36") {
      let it_env = (tag_i === "31")
        ? await getBasePolityUnion(proxy, 6520, ts(1935, 7, 1))
        : await unionGeoms([await getBasePolityUnion(proxy, 6520, ts(1941, 6, 1)), ctx.it36_u].filter(Boolean));
      if (it_env) await iwb.fillEnvelopeHoles(items_i, it_env, 0.42);
    }
    await emitDefactoClippedSlice(out, excluded, proxy, meta, items_i, `MAG_IT_${tag_i}_L3`, t0_i, t1_i, 3, it_src, sids_i, 0.003, 2.0, { 7227: ctx.it36_u });
  }
  let lt3_items = (lau21.LT || []).map((arg0_r) => [arg0_r[2], mc.toLatinName(arg0_r[1]), arg0_r[1], false]);
  if (lt3_items.length > 0) {
    let lt_u = await unionGeoms(lt3_items.map((arg0_x) => arg0_x[0]));
    await emitDefactoClippedSlice(out, excluded, proxy, meta, lt3_items, "MAG_LT_IW_L3", t_iw0, t_end_all, 3, lau_src, [7045, 7221, 6607, 7150], 0.004, 1.0, { 6607: lt_u, 7150: lt_u });
  }
  let se3_items = (lau21.SE || []).map((arg0_r) => [arg0_r[2], arg0_r[1], arg0_r[1], false]);
  if (se3_items.length > 0) {
    await emitDefactoClippedSlice(out, excluded, proxy, meta, se3_items, "MAG_SE_IW_L3", t_iw0, t_end_all, 3, lau_src, [2966], 0.005, 1.0);
  }
}

module.exports = {
  emitDeAdm2Fixes: emitDeAdm2Fixes,
  emitIwAdm23Fill: emitIwAdm23Fill
};
