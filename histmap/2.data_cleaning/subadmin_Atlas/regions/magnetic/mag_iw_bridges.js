"use strict";

/**
 * Interwar/WWII border-transition bridge emitters for MAGNETIC sections 10 and 11.
 * @module magnetic/mag_iw_bridges
 */

let lib = require("../region_extractor_lib");
let mc = require("./mag_common");
let iwc = require("./mag_iw_common");

let GeosFramework = lib.GeosFramework;
let approxKm2 = lib.approxKm2;
let cleanName = mc.cleanName;
let clipGeom = mc.clipGeom;
let emitDefactoClippedSlice = iwc.emitDefactoClippedSlice;
let strictDiffGeom = iwc.strictDiffGeom;
let ts = lib.ts;
let unionGeoms = mc.unionGeoms;


/**
 * Emits Part A 1919/1939/1945 border bridges (Slovakia 1919, Subcarpathia 1945, E. Poland Sep-Dec 1939, Koenigsberg 1945).
 * @alias magnetic.mag_iw_bridges.emitIwPartABridges
 * @param {Array<Object>} arg0_out
 * @param {Array<Object>} arg1_excluded
 * @param {Object} arg2_proxy
 * @param {Object} arg3_meta
 * @param {Object} arg4_ctx
 * @returns {Promise<void>}
 */
async function emitIwPartABridges (arg0_out, arg1_excluded, arg2_proxy, arg3_meta, arg4_ctx) {
  //Convert from parameters
  let ctx = arg4_ctx || {};
  let excluded = arg1_excluded;
  let meta = arg3_meta;
  let out = arg0_out;
  let proxy = arg2_proxy;

  //Declare local instance variables.
  let sk19_gs = [];
  for (let f of mc.loadGeojsonFeatures(mc.findGeojson("csr_1949_1960_sr_kraje_1949_1960_simpl2000.geojson"))) {
    let g = await mc.cleanSimpleGeom(f.geometry);
    if (g) sk19_gs.push(g);
  }
  let sk19_u = await unionGeoms(sk19_gs);
  if (sk19_u) {
    await emitDefactoClippedSlice(out, excluded, proxy, meta, [[sk19_u, "Slovak Land", "Slovenská krajina", false]], "MAG_SK_1919", ts(1918, 10, 28), ts(1919, 8, 1), 1, ctx.cz_src, [7036, 7041], 0.002, 10.0);
  }

  let podk_gs = [];
  let kg_gs = [];
  for (let f of ctx.ohm_occ) {
    let fnm = cleanName((f.properties || {}).name || "");
    if (!f.geometry) continue;
    if (fnm === "Podkarpatská Rus") {
      let g = await mc.cleanSimpleGeom(f.geometry);
      if (g) podk_gs.push(g);
    } else if (fnm === "Калининградская область") {
      let g = await mc.cleanSimpleGeom(f.geometry);
      if (g) kg_gs.push(g);
    }
  }
  let podk_u = await unionGeoms(podk_gs);
  if (podk_u) {
    await emitDefactoClippedSlice(out, excluded, proxy, meta, [[podk_u, "Subcarpathian Rus", "Podkarpatská Rus / Підкарпатська Русь", false]], "MAG_CS_SUBCARP45", ts(1945, 5, 8), ts(1945, 11, 22), 1, ctx.ohm_src, [7036], 0.002, 10.0);
  }

  let woj31_names = {
    "białostockie": ["Białystok Voivodeship", "Województwo białostockie"],
    "lubelskie": ["Lublin Voivodeship", "Województwo lubelskie"],
    "lwowskie": ["Lwów Voivodeship", "Województwo lwowskie"],
    "nowogródzkie": ["Navahrudak Voivodeship", "Województwo nowogródzkie"],
    "poleskie": ["Polesie Voivodeship", "Województwo poleskie"],
    "stanisławowskie": ["Stanisławów Voivodeship", "Województwo stanisławowskie"],
    "tarnopolskie": ["Tarnopol Voivodeship", "Województwo tarnopolskie"],
    "warszawskie": ["Warsaw Voivodeship", "Województwo warszawskie"],
    "wileńskie": ["Vilnius Voivodeship", "Województwo wileńskie"],
    "wołyńskie": ["Volhynia Voivodeship", "Województwo wołyńskie"]
  };
  let pl31_by_w = new Map();
  let pl31_all_gs = [];
  for (let i = 0; i < ctx.ihpan_31.length; i++) {
    let pr = ctx.ihpan_31[i].properties || {};
    let wk = cleanName(pr.P2_stat_B || "").toLowerCase();
    let g = await mc.cleanSimpleGeom(ctx.ihpan_31[i].geometry);
    if (!g) continue;
    pl31_all_gs.push(g);
    if (woj31_names[wk]) {
      if (!pl31_by_w.has(wk)) pl31_by_w.set(wk, []);
      pl31_by_w.get(wk).push(g);
    }
  }
  let pl_sov39_items = [];
  for (let [wk, gs] of pl31_by_w.entries()) {
    let ug = await unionGeoms(gs);
    if (ug) pl_sov39_items.push([ug, woj31_names[wk][0], woj31_names[wk][1], false]);
  }
  let pl31_u = await unionGeoms(pl31_all_gs);
  if (pl_sov39_items.length > 0 && pl31_u) {
    await emitDefactoClippedSlice(out, excluded, proxy, meta, pl_sov39_items, "MAG_PL_SOV39", ts(1939, 9, 17), ts(1939, 12, 4), 1, ctx.pl_src, [7150], 0.002, 15.0, { 7150: pl31_u });
  }
  let kg_u = await unionGeoms(kg_gs);
  let kg_g = (kg_u && ctx.pl_post45_u) ? await strictDiffGeom(kg_u, ctx.pl_post45_u) : kg_u;
  if (kg_g && (await approxKm2(kg_g)) >= 100.0) {
    await emitDefactoClippedSlice(
      out, excluded, proxy, meta,
      [[kg_g, "Königsberg Special Military District", "Особый военный округ (Кёнигсберг)", false]],
      "MAG_KOENIGSBERG45", ts(1945, 4, 9), ts(1946, 4, 7), 1, ctx.ohm_src, [7150], 0.002, 20.0, { 7150: kg_g }
    );
  }
  if (podk_u) {
    let ukr_a2 = mc.loadGeojsonFeatures(mc.findGeojson("geoboundaries_ukr_adm2.geojson"));
    let sc2_items = [];
    for (let i = 0; i < ukr_a2.length; i++) {
      let rnm = cleanName((ukr_a2[i].properties || {}).shapeName || "");
      let g = await mc.cleanSimpleGeom(ukr_a2[i].geometry);
      if (!rnm || !g || !(await GeosFramework.intersects(podk_u, g))) continue;
      let gc = await clipGeom(g, podk_u);
      if (gc && (await approxKm2(gc)) >= 10.0) sc2_items.push([gc, `${rnm} District`, rnm, false]);
    }
    let sc_src = ctx.ukr_src || ctx.cz_src;
    if (sc2_items.length > 0) {
      await emitDefactoClippedSlice(out, excluded, proxy, meta, sc2_items, "MAG_CS_SUBCARP_L2", ts(1919, 1, 1), ts(1939, 3, 15), 2, sc_src, [7036], 0.003, 2.0, { 7036: podk_u });
      await emitDefactoClippedSlice(out, excluded, proxy, meta, sc2_items, "MAG_CS_SUBCARP45_L2", ts(1945, 5, 8), ts(1945, 11, 22), 2, sc_src, [7036], 0.003, 2.0, { 7036: podk_u });
    }
  }
  let pl_gap_items = [];
  for (let i = 0; i < (ctx.pl50_pow || []).length; i++) {
    let pr = ctx.pl50_pow[i].properties || {};
    let pnm = cleanName(pr._1950_pow || "");
    let g = await mc.cleanSimpleGeom(ctx.pl50_pow[i].geometry);
    if (!pnm || !g) continue;
    let rem = pl31_u ? await strictDiffGeom(g, pl31_u) : null;
    if (rem && (await approxKm2(rem)) >= 15.0) pl_gap_items.push([rem, pnm, pnm, false]);
  }
  if (pl_gap_items.length > 0) {
    await emitDefactoClippedSlice(out, excluded, proxy, meta, pl_gap_items, "MAG_PL_IW_GAP_L2", ts(1919, 1, 1), ts(1939, 9, 28), 2, ctx.pl_src, [7051], 0.003, 3.0);
  }
  if (ctx.at2_items && ctx.at2_items.length > 0 && ctx.at_union) {
    let at_occ3 = ctx.at2_items.map((arg0_a) => [arg0_a[0], arg0_a[1], arg0_a[2], false]);
    await emitDefactoClippedSlice(
      out, excluded, proxy, meta, at_occ3, "MAG_AT_OCC45_KR",
      ts(1945, 5, 8), ts(1955, 7, 27), 3, ctx.at_src, [7150, 7168, 4934, 5490, 3709, 7227], 0.004, 0.5,
      { 7150: ctx.at_union, 7168: ctx.at_union }
    );
  }
}


/**
 * Emits Part B interwar/WWII bridge slices (Baltics/Moldova/N. Bukovina SSR 7150, Italy 1919, Slovenia CdZ, Hungary 1919).
 * @alias magnetic.mag_iw_bridges.emitIwPartBBridges
 * @param {Array<Object>} arg0_out
 * @param {Array<Object>} arg1_excluded
 * @param {Object} arg2_proxy
 * @param {Object} arg3_meta
 * @param {Object} arg4_ctx
 * @returns {Promise<void>}
 */
async function emitIwPartBBridges (arg0_out, arg1_excluded, arg2_proxy, arg3_meta, arg4_ctx) {
  //Convert from parameters
  let ctx = arg4_ctx || {};
  let excluded = arg1_excluded;
  let meta = arg3_meta;
  let out = arg0_out;
  let proxy = arg2_proxy;

  //Declare local instance variables.
  let [e0, e1, n_u] = [ts(1940, 8, 6), ts(1991, 8, 20), await unionGeoms(ctx.ee_items.map((arg0_x) => arg0_x[0]))];
  if (n_u) {
    let ee_s = [
      { geom: n_u, name: "Estonian SSR", endonym: "Eesti NSV / Эстонская ССР", t_start: e0, t_end: ts(1941, 10, 1), group_key: "EE_SSR" },
      { geom: n_u, name: "Estonian SSR", endonym: "Eesti NSV / Эстонская ССР", t_start: ts(1944, 9, 22), t_end: e1, group_key: "EE_SSR" }
    ];
    await emitDefactoClippedSlice(out, excluded, proxy, meta, ee_s, "MAG_EE_SSR", e0, e1, 1, ctx.balt_src, [7150], 0.002, 15.0, { 7150: n_u });
  }
  let mda_gs = [];
  for (let f of mc.loadGeojsonFeatures(mc.findGeojson("geoboundaries_mda_adm1.geojson"))) {
    let g = await mc.cleanSimpleGeom(f.geometry);
    if (g) mda_gs.push(g);
  }
  let mda_u = await unionGeoms(mda_gs);
  if (mda_u) {
    await emitDefactoClippedSlice(out, excluded, proxy, meta, [[mda_u, "Moldavian SSR", "RSS Moldovenească / Молдавская ССР", false]], "MAG_MD_SSR40", ts(1940, 6, 28), ts(1941, 7, 26), 1, ctx.ro_src, [7150], 0.002, 15.0, { 7150: mda_u });
  }
  let nbuk_set = new Set(["Cernăuți", "Storojineț", "Hotin"]);
  let [nbuk_gs, ro30_gs] = [[], []];
  for (let f of ctx.ro_30) {
    let jnm = cleanName((f.properties || {}).Nume || "");
    let g = await mc.cleanSimpleGeom(f.geometry);
    if (!g) continue;
    ro30_gs.push(g);
    if (nbuk_set.has(jnm)) nbuk_gs.push(g);
  }
  let nbuk_u = await unionGeoms(nbuk_gs);
  if (nbuk_u) {
    let ch_items = [
      { geom: nbuk_u, name: "Chernivtsi Oblast", endonym: "Чернівецька область", t_start: ts(1940, 6, 28), t_end: ts(1941, 7, 5), group_key: "NBUK_SSR" },
      { geom: nbuk_u, name: "Chernivtsi Oblast", endonym: "Чернівецька область", t_start: ts(1944, 4, 1), t_end: ts(1991, 8, 24), group_key: "NBUK_SSR" }
    ];
    await emitDefactoClippedSlice(out, excluded, proxy, meta, ch_items, "MAG_CHERNIVTSI_SSR", ts(1940, 6, 28), ts(1991, 8, 24), 1, ctx.ro_src, [7150], 0.002, 15.0, { 7150: nbuk_u });
  }
  let it19_map = new Map();
  let vg27_g = null;
  for (let f of ctx.ohm_occ) {
    let pr = f.properties || {};
    let nm = cleanName(pr.name || "");
    if ((nm === "Venezia Tridentina" || nm === "Venezia Giulia") && f.geometry) {
      let g = await mc.cleanSimpleGeom(f.geometry);
      if (g) {
        if (nm === "Venezia Giulia" && String(pr.start_date || "").startsWith("1927")) vg27_g = g;
        if (!it19_map.has(nm)) it19_map.set(nm, []);
        it19_map.get(nm).push(g);
      }
    }
  }
  let it19_items = [];
  for (let [nm, gs] of it19_map.entries()) {
    let ug = await unionGeoms(gs);
    if (ug) it19_items.push([ug, nm, nm, false]);
  }
  if (it19_items.length > 0) await emitDefactoClippedSlice(out, excluded, proxy, meta, it19_items, "MAG_IT_OCC19", ts(1918, 11, 4), ts(1920, 11, 12), 1, ctx.ohm_src, [6571], 0.002, 10.0);
  let vg_east = (vg27_g && ctx.it36_u) ? await strictDiffGeom(vg27_g, ctx.it36_u) : null;
  if (vg_east && (await approxKm2(vg_east)) >= 30.0) {
    await emitDefactoClippedSlice(out, excluded, proxy, meta, [[vg_east, "Venezia Giulia", "Venezia Giulia", false]], "MAG_IT_VG20_L1", ts(1920, 11, 12), ts(1943, 9, 10), 1, ctx.ohm_src, [6520], 0.002, 10.0);
    await emitDefactoClippedSlice(out, excluded, proxy, meta, [[vg_east, "Pola and Fiume (Istria)", "Provincia di Pola e Fiume", false]], "MAG_IT_VG20_L2", ts(1920, 11, 12), ts(1943, 9, 10), 2, ctx.ohm_src, [6520], 0.002, 5.0);
  }
  let it_occ41_excl = await unionGeoms([ctx.it36_u, vg27_g].filter(Boolean));
  let it_yu_mask = (ctx.svn_u || ctx.hrv_u) ? await strictDiffGeom(await unionGeoms([ctx.svn_u, ctx.hrv_u].filter(Boolean)), it_occ41_excl) : null;
  if (it_yu_mask && ctx.yu2_items && ctx.yu2_items.length > 0) {
    await emitDefactoClippedSlice(out, excluded, proxy, meta, ctx.yu2_items, "MAG_IT_LJUB_DALM_L2", ts(1941, 4, 20), ts(1943, 9, 10), 2, ctx.yu_src, [6520], 0.003, 2.0, { 6520: it_yu_mask });
  }
  if (ctx.balt_all && ctx.balt_all.length > 0) {
    await emitDefactoClippedSlice(
      out, excluded, proxy, meta, ctx.balt_all, "MAG_BALT_IW_L2",
      ts(1919, 1, 1), ts(1940, 8, 6), 2, ctx.balt_src, [7045, 7058, 7059, 7079, 7120, 7221, 7223], 0.002, 15.0
    );
  }
  if (ctx.rk_wr_u) {
    let ih31 = mc.loadGeojsonFeatures(mc.findGeojson("ihpan_iirp_1931_powiaty_stats.geojson"));
    let wr_items = [];
    let wr_cov_gs = [];
    for (let i = 0; i < ih31.length; i++) {
      let pr = ih31[i].properties || {};
      let pnm = cleanName(pr.nazwa || pr.powiat || "");
      let g = await mc.cleanSimpleGeom(ih31[i].geometry);
      if (!pnm || !g || !(await GeosFramework.intersects(ctx.rk_wr_u, g))) continue;
      let gc = await clipGeom(g, ctx.rk_wr_u);
      if (gc && (await approxKm2(gc)) >= 15.0) {
        wr_cov_gs.push(gc);
        wr_items.push([gc, `${pnm} County`, `Powiat ${pnm}`, false]);
      }
    }
    let wr_cov_u = await unionGeoms(wr_cov_gs);
    let wr_east = wr_cov_u ? await strictDiffGeom(ctx.rk_wr_u, wr_cov_u) : ctx.rk_wr_u;
    if (wr_east && (await approxKm2(wr_east)) >= 100.0) {
      wr_items.push([wr_east, "Minsk District", "Gebietskommissariat Minsk", false]);
    }
    if (wr_items.length > 0) {
      await emitDefactoClippedSlice(out, excluded, proxy, meta, wr_items, "MAG_RK_BLR_A2", ts(1941, 6, 22), ts(1944, 11, 1), 2, ctx.ohm_src, [6607], 0.004, 10.0, { 6607: ctx.rk_wr_u });
    }
  }
  if (ctx.svn_u) {
    let svn_cl = ctx.it36_u ? await strictDiffGeom(ctx.svn_u, ctx.it36_u) : ctx.svn_u;
    if (svn_cl) {
      let svn_items = [];
      let uc = await clipGeom(svn_cl, GeosFramework.makeBox(13.3, 45.3, 14.75, 46.9));
      let ls = await clipGeom(svn_cl, GeosFramework.makeBox(14.75, 45.3, 16.7, 46.9));
      if (uc && (await approxKm2(uc)) >= 50.0) svn_items.push([uc, "Upper Carniola (CdZ Territory)", "CdZ-Gebiet Kärnten und Krain", false]);
      if (ls && (await approxKm2(ls)) >= 50.0) svn_items.push([ls, "Lower Styria (CdZ Territory)", "CdZ-Gebiet Untersteiermark", false]);
      if (svn_items.length > 0) await emitDefactoClippedSlice(out, excluded, proxy, meta, svn_items, "MAG_SVN_CDZ41", ts(1941, 4, 14), ts(1945, 5, 8), 1, ctx.ohm_src, [6607], 0.002, 10.0, { 6607: ctx.svn_u });
    }
  }
  let ro30_u = await unionGeoms(ro30_gs);
  if (ro30_u && ctx.hu1_items && ctx.hu1_items.length > 0) {
    let hu_ro19 = [];
    for (let [g_h, en_h, end_h] of ctx.hu1_items) {
      let d_h = await strictDiffGeom(g_h, ro30_u);
      if (d_h && (await approxKm2(d_h)) >= 20.0) hu_ro19.push([d_h, en_h, end_h, false]);
    }
    if (hu_ro19.length > 0) await emitDefactoClippedSlice(out, excluded, proxy, meta, hu_ro19, "MAG_HU_RO19", ts(1919, 4, 15), ts(1920, 4, 1), 1, ctx.ro_src, [6650], 0.002, 10.0);
  }
}

module.exports = {
  emitIwPartABridges: emitIwPartABridges,
  emitIwPartBBridges: emitIwPartBBridges
};
