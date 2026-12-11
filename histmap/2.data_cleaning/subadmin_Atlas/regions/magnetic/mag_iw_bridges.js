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
let cleanSimpleGeom = mc.cleanSimpleGeom;
let clipGeom = mc.clipGeom;
let collectSidsAtPointsExact = iwc.collectSidsAtPointsExact;
let emitDefactoClippedSlice = iwc.emitDefactoClippedSlice;
let getBasePolityUnion = iwc.getBasePolityUnion;
let sc = lib.sc;
let strictDiffGeom = iwc.strictDiffGeom;
let ts = lib.ts;
let unionGeoms = mc.unionGeoms;


/**
 * Deprecated no-op shim retained only if external callers import `snapPolygonListOutward`.
 * @alias magnetic.mag_iw_bridges.snapPolygonListOutward
 * @returns {Promise<void>}
 */
async function snapPolygonListOutward () {
  return;
}


/**
 * Fills interior and boundary holes inside `arg1_envelope` strictly without inflating exterior borders.
 * @alias magnetic.mag_iw_bridges.fillEnvelopeHoles
 * @param {Array<Array>} arg0_items
 * @param {Object|null} arg1_envelope
 * @param {number} [arg2_max_dist_deg=0.15]
 * @param {number} [arg3_max_hole_km2=Infinity]
 * @returns {Promise<void>}
 */
async function fillEnvelopeHoles (arg0_items, arg1_envelope, arg2_max_dist_deg, arg3_max_hole_km2) {
  //Convert from parameters
  let envelope = arg1_envelope;
  let items = arg0_items || [];
  let max_dist = (arg2_max_dist_deg !== undefined && arg2_max_dist_deg !== null) ? Number(arg2_max_dist_deg) : 0.15;
  let max_hole_km2 = (arg3_max_hole_km2 !== undefined && arg3_max_hole_km2 !== null) ? Number(arg3_max_hole_km2) : Infinity;

  //Guard clauses
  if (items.length === 0 || !envelope) return;

  //Declare local instance variables.
  let cov = await unionGeoms(items.map((arg0_x) => arg0_x[0]).filter(Boolean));
  if (!cov) return;
  let raw_holes = await strictDiffGeom(envelope, cov);
  if (!raw_holes) return;

  let hole_polys = [];
  if (raw_holes.type === "Polygon") {
    hole_polys.push(raw_holes);
  } else if (raw_holes.type === "MultiPolygon") {
    for (let i = 0; i < (raw_holes.coordinates || []).length; i++) {
      hole_polys.push({ type: "Polygon", coordinates: raw_holes.coordinates[i] });
    }
  }
  if (hole_polys.length === 0) return;

  let valid_idx = [];
  let item_bbs = [];
  for (let i = 0; i < items.length; i++) {
    let bb = GeosFramework.bounds(items[i][0]);
    if (!bb) continue;
    valid_idx.push(i);
    item_bbs.push(bb);
  }
  if (item_bbs.length === 0) return;

  let tree = GeosFramework.buildSpatialIndex(item_bbs);

  let additions = new Map();
  for (let hi = 0; hi < hole_polys.length; hi++) {
    let hp = hole_polys[hi];
    let area_km2 = await approxKm2(hp);
    if (area_km2 < 0.2 || area_km2 > max_hole_km2) continue;
    let hbb = GeosFramework.bounds(hp);
    if (!hbb) continue;
    let cands = tree.search(hbb[0] - max_dist, hbb[1] - max_dist, hbb[2] + max_dist, hbb[3] + max_dist);
    if (cands.length === 0) continue;

    let best_k = -1;
    let best_dist = Infinity;
    let best_shared = -1.0;
    for (let ci = 0; ci < cands.length; ci++) {
      let item_i = valid_idx[cands[ci]];
      let d = await GeosFramework.distance(hp, items[item_i][0]);
      if (!Number.isFinite(d) || d > max_dist) continue;
      if (d <= 1e-4) {
        let sl = await GeosFramework.sharedBoundaryLength(hp, items[item_i][0]);
        if (best_dist > 1e-4 || sl > best_shared) {
          best_dist = d;
          best_shared = sl;
          best_k = item_i;
        }
      } else if (best_dist > 1e-4 && d < best_dist) {
        best_dist = d;
        best_k = item_i;
      }
    }
    if (best_k !== -1) {
      if (!additions.has(best_k)) additions.set(best_k, []);
      additions.get(best_k).push(hp);
    }
  }

  for (let [item_i, hs] of additions.entries()) {
    let merged = await unionGeoms([items[item_i][0]].concat(hs));
    if (merged) items[item_i][0] = merged;
  }
}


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
      await fillEnvelopeHoles(sc2_items, podk_u, 0.15);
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
    await emitDefactoClippedSlice(out, excluded, proxy, meta, pl_gap_items, "MAG_PL_IW_GAP_L3", ts(1919, 1, 1), ts(1939, 9, 28), 3, ctx.pl_src, [7051], 0.003, 2.0);
  }
  let ukr_a2 = mc.loadGeojsonFeatures(mc.findGeojson("geoboundaries_ukr_adm2.geojson"));
  if (ctx.at2_items && ctx.at2_items.length > 0 && ctx.at_union) {
    let at_occ3 = ctx.at2_items.map((arg0_a) => [arg0_a[0], arg0_a[1], arg0_a[2], false]);
    await emitDefactoClippedSlice(
      out, excluded, proxy, meta, at_occ3, "MAG_AT_OCC45_KR",
      ts(1945, 5, 8), ts(1955, 7, 27), 3, ctx.at_src, [7150, 7168, 4934, 5490, 3709, 7227], 0.004, 0.5,
      { 7150: ctx.at_union, 7168: ctx.at_union, 4934: ctx.at_union, 5490: ctx.at_union, 3709: ctx.at_union, 7227: ctx.at_union }
    );
  }

  //Poland Częstochowa/Kłobuck seam (1919-39), 1920 E. Volhynia (7051), 1938 Zaolzie (7051), 1946 Mazury (7051), 1939-41 San Strip Drohobych (7150)
  let kielce_gap_gs = [];
  for (let [rem_g] of pl_gap_items) {
    let ctr = await GeosFramework.centroid(rem_g);
    let cx = ctr ? (Array.isArray(ctr) ? ctr[0] : ctr.coordinates[0]) : 0.0;
    let cy = ctr ? (Array.isArray(ctr) ? ctr[1] : ctr.coordinates[1]) : 0.0;
    if (cx < 19.2 && cy > 50.3 && cy < 51.3) kielce_gap_gs.push(rem_g);
  }
  let kielce_gap_u = await unionGeoms(kielce_gap_gs);
  if (kielce_gap_u && (await approxKm2(kielce_gap_u)) >= 50.0) {
    await emitDefactoClippedSlice(out, excluded, proxy, meta, [[kielce_gap_u, "Kielce Voivodeship", "Województwo kieleckie", false]], "MAG_PL_KIELCE_GAP", ts(1919, 1, 1), ts(1939, 9, 28), 1, ctx.pl_src, [7051], 0.002, 10.0);
  }
  if (ukr_a2.length > 0) {
    let vol_box = GeosFramework.makeBox(26.0, 48.5, 29.5, 52.5);
    let vol_gs = [];
    for (let i = 0; i < ukr_a2.length; i++) {
      let g = await cleanSimpleGeom(ukr_a2[i].geometry);
      if (g && (await GeosFramework.intersects(vol_box, g))) {
        let gc = await clipGeom(g, vol_box);
        if (gc) vol_gs.push(gc);
      }
    }
    let vol_u = await unionGeoms(vol_gs);
    let vol_rem = (vol_u && pl31_u) ? await strictDiffGeom(vol_u, pl31_u) : vol_u;
    if (vol_rem && (await approxKm2(vol_rem)) >= 150.0) {
      await emitDefactoClippedSlice(out, excluded, proxy, meta, [[vol_rem, "Volhynia Voivodeship", "Województwo wołyńskie", false]], "MAG_PL_VOLH20", ts(1919, 5, 1), ts(1921, 3, 18), 1, ctx.pl_src, [7051], 0.002, 15.0);
    }
  }
  let cz_slez_gs = [];
  for (let ft_cz of mc.loadGeojsonFeatures(mc.findGeojson("cz_1921_zeme.geojson"))) {
    if (cleanName((ft_cz.properties || {}).NAZEV || "") === "Slezsko" && ft_cz.geometry) {
      let gz = await cleanSimpleGeom(ft_cz.geometry);
      if (gz) cz_slez_gs.push(gz);
    }
  }
  let cz_slez_u = await unionGeoms(cz_slez_gs);
  let zaol_g = (cz_slez_u && pl31_u) ? await strictDiffGeom(cz_slez_u, pl31_u) : cz_slez_u;
  if (zaol_g && (await approxKm2(zaol_g)) >= 50.0) {
    await emitDefactoClippedSlice(out, excluded, proxy, meta, [[zaol_g, "Silesian Voivodeship", "Województwo śląskie", false]], "MAG_PL_ZAOL38_L1", ts(1938, 10, 2), ts(1939, 9, 28), 1, ctx.pl_src, [7051], 0.002, 10.0);
  }
  let zaol2_items = [];
  for (let i = 0; i < (ctx.cz30_pol || []).length; i++) {
    let nm = cleanName((ctx.cz30_pol[i].properties || {}).NAZEV || "");
    let g = await cleanSimpleGeom(ctx.cz30_pol[i].geometry);
    if (!nm || !g) continue;
    let rem = pl31_u ? await strictDiffGeom(g, pl31_u) : g;
    if (rem && (await approxKm2(rem)) >= 5.0) zaol2_items.push([rem, `${nm} District`, `Okres ${nm}`, false]);
  }
  if (zaol2_items.length > 0) {
    await emitDefactoClippedSlice(out, excluded, proxy, meta, zaol2_items, "MAG_PL_ZAOL38_L2", ts(1938, 10, 2), ts(1939, 9, 28), 2, ctx.cz_src, [7051], 0.002, 2.0);
    await emitDefactoClippedSlice(out, excluded, proxy, meta, zaol2_items, "MAG_PL_ZAOL38_L3", ts(1938, 10, 2), ts(1939, 9, 28), 3, ctx.cz_src, [7051], 0.002, 2.0);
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
  let nbuk_set = new Set(["Cernăuți", "Storojineț", "Hotin", "Câmpulung", "Rădăuți", "Dorohoi"]);
  let [nbuk_gs, ro30_gs] = [[], []];
  for (let f of ctx.ro_30) {
    let jnm = cleanName((f.properties || {}).Nume || "");
    let g = await mc.cleanSimpleGeom(f.geometry);
    if (!g) continue;
    ro30_gs.push(g);
    if (nbuk_set.has(jnm)) nbuk_gs.push(g);
  }
  let nbuk_u = await unionGeoms(nbuk_gs);
  if (nbuk_u && ctx.ro50_mask) nbuk_u = await strictDiffGeom(nbuk_u, ctx.ro50_mask);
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
  let rk_all_u = await unionGeoms([ctx.rk_wr_u, ctx.rk_ukr_u, ctx.ost_balt_u, ctx.bia_u].filter(Boolean));
  let balt_u_b = await unionGeoms((ctx.balt_all || []).map((arg0_x) => arg0_x[0]));
  let rk_ex_u = await unionGeoms([ctx.ukr_a2_u, balt_u_b].filter(Boolean));
  let rk_blr_mask = (rk_all_u && rk_ex_u) ? await strictDiffGeom(rk_all_u, rk_ex_u) : ctx.rk_wr_u;
  if (rk_blr_mask) {
    let ih31 = mc.loadGeojsonFeatures(mc.findGeojson("ihpan_iirp_1931_powiaty_stats.geojson"));
    let wr_items = [];
    let wr_cov_gs = [];
    for (let i = 0; i < ih31.length; i++) {
      let pr = ih31[i].properties || {};
      let pnm = cleanName(pr.nazwa || pr.powiat || "");
      let g = await mc.cleanSimpleGeom(ih31[i].geometry);
      if (!pnm || !g || !(await GeosFramework.intersects(rk_blr_mask, g))) continue;
      let gc = await clipGeom(g, rk_blr_mask);
      if (gc && (await approxKm2(gc)) >= 15.0) {
        wr_cov_gs.push(gc);
        wr_items.push([gc, `${pnm} County`, `Powiat ${pnm}`, false]);
      }
    }
    let wr_cov_u = await unionGeoms(wr_cov_gs);
    let wr_east = (wr_cov_u && ctx.rk_wr_u) ? await strictDiffGeom(ctx.rk_wr_u, wr_cov_u) : ctx.rk_wr_u;
    if (wr_east && (await approxKm2(wr_east)) >= 100.0) {
      wr_items.push([wr_east, "Minsk District", "Gebietskommissariat Minsk", false]);
    }
    if (wr_items.length > 0) {
      await fillEnvelopeHoles(wr_items, rk_blr_mask, 0.30, 8000.0);
      await emitDefactoClippedSlice(out, excluded, proxy, meta, wr_items, "MAG_RK_BLR_A2", ts(1941, 6, 22), ts(1944, 11, 1), 2, ctx.ohm_src, [6607], 0.004, 10.0, { 6607: rk_blr_mask });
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


/**
 * Emits Albania (1912-1946) across 6990, 3709, 6206, 7293 with strict perimeter clipping.
 * @alias magnetic.mag_iw_bridges.emitAlbaniaWw2
 */
async function emitAlbaniaWw2 (arg0_out, arg1_excluded, arg2_proxy, arg3_meta, arg4_ctx) {
  //Convert from parameters
  let ctx = arg4_ctx || {};
  let excluded = arg1_excluded;
  let meta = arg3_meta;
  let out = arg0_out;
  let proxy = arg2_proxy;

  //Declare local instance variables.
  let al_sids = await collectSidsAtPointsExact(proxy, [[19.82, 41.33], [19.49, 40.47], [20.78, 40.62], [20.14, 40.08]], ts(1912, 11, 28), ts(1945, 1, 1));
  let al_map = ctx.al_map || {};
  let al_items = [];
  for (let i = 0; i < (ctx.n3_24 || []).length; i++) {
    let pr = ctx.n3_24[i].properties || {};
    if (pr.CNTR_CODE !== "AL") continue;
    let raw = cleanName(pr.NUTS_NAME || "");
    let g = await cleanSimpleGeom(ctx.n3_24[i].geometry);
    if (!raw || !g) continue;
    let info = al_map[raw] || { name: `${raw} County`, endonym: `Qarku i ${raw}` };
    al_items.push([g, info.name, info.endonym, false]);
  }
  let al_pol30 = await getBasePolityUnion(proxy, 6691, ts(1930, 7, 1));
  if (al_pol30) await fillEnvelopeHoles(al_items, al_pol30, 0.08);
  let al_snap_self = await unionGeoms(al_items.map((arg0_x) => arg0_x[0]));
  let al_ex_sids = al_snap_self ? { 3709: al_snap_self, 6206: al_snap_self, 6990: al_snap_self } : {};
  if (ctx.kos_u) {
    let k_al = al_snap_self ? await strictDiffGeom(ctx.kos_u, al_snap_self) : ctx.kos_u;
    if (k_al) al_items.push([k_al, "Kosovo Prefecture", "Prefektura e Kosovës", false]);
  }
  if (ctx.mkd_u) {
    let deb_al = await clipGeom(ctx.mkd_u, GeosFramework.makeBox(20.4, 40.8, 21.3, 42.3));
    if (deb_al && al_snap_self) deb_al = await strictDiffGeom(deb_al, al_snap_self);
    if (deb_al && (await approxKm2(deb_al)) >= 100.0) al_items.push([deb_al, "Debar Prefecture", "Prefektura e Dibrës", false]);
  }
  if (ctx.mne_u) {
    let al_ex_u = await unionGeoms([al_snap_self, ctx.kos_u].filter(Boolean));
    let mne_al = al_ex_u ? await strictDiffGeom(ctx.mne_u, al_ex_u) : ctx.mne_u;
    if (mne_al && (await approxKm2(mne_al)) >= 50.0) al_items.push([mne_al, "Ulcinj-Plav Prefecture", "Prefektura e Ulqinit dhe Plavës", false]);
  }
  if (ctx.sandzak_u) {
    let al_ex_s = await unionGeoms([al_snap_self, ctx.kos_u, ctx.mne_u].filter(Boolean));
    let snd_al = al_ex_s ? await strictDiffGeom(ctx.sandzak_u, al_ex_s) : ctx.sandzak_u;
    if (snd_al && (await approxKm2(snd_al)) >= 50.0) al_items.push([snd_al, "Novi Pazar Prefecture", "Prefektura e Pazarit të Ri", false]);
  }
  await emitDefactoClippedSlice(out, excluded, proxy, meta, al_items, "MAG_AL_WW2", ts(1912, 11, 28), ts(1945, 1, 1), 1, ctx.nuts_src, al_sids, 0.002, 10.0, al_ex_sids);
}


/**
 * Emits 1919-1922 Greece occupation (6833), 1918-23/1939-40 Klaipėda, 1940-47 Italy Alpine seam, and Isle of Man (6572).
 * @alias magnetic.mag_iw_bridges.emitGreeceAndIomBridges
 */
async function emitGreeceAndIomBridges (arg0_out, arg1_excluded, arg2_proxy, arg3_meta, arg4_ctx) {
  //Convert from parameters
  let ctx = arg4_ctx || {};
  let excluded = arg1_excluded;
  let meta = arg3_meta;
  let out = arg0_out;
  let proxy = arg2_proxy;

  //Declare local instance variables.
  let n3_24 = ctx.n3_24 || [];
  let tr_occ_map = {
    TR211: ["Tekirdağ Prefecture", "Νομός Ραιδεστού / Tekirdağ"],
    TR212: ["Edirne Prefecture", "Νομός Αδριανουπόλεως / Edirne"],
    TR213: ["Kırklareli Prefecture", "Νομός Σαράντα Εκκλησιών / Kırklareli"],
    TR221: ["Balıkesir Zone", "Περιφέρεια Μπαλικεσίρ / Balıkesir"],
    TR222: ["Çanakkale Zone", "Περιφέρεια Δαρδανελλίων / Çanakkale"],
    TR310: ["Smyrna High Commission", "Ύπατη Αρμοστεία Σμύρνης"],
    TR321: ["Aydın Zone", "Περιφέρεια Αϊδινίου / Aydın"],
    TR331: ["Manisa Zone", "Περιφέρεια Μαγνησίας / Manisa"]
  };
  let gr_occ_items = [];
  let lt023_g = null;
  for (let i = 0; i < n3_24.length; i++) {
    let pr = n3_24[i].properties || {};
    let nid = String(pr.NUTS_ID || "");
    if (tr_occ_map[nid]) {
      let g = await cleanSimpleGeom(n3_24[i].geometry);
      if (g) gr_occ_items.push([g, tr_occ_map[nid][0], tr_occ_map[nid][1], false]);
    } else if (nid === "LT023") {
      lt023_g = await cleanSimpleGeom(n3_24[i].geometry);
    }
  }
  if (gr_occ_items.length > 0) {
    let gr_pol21 = await getBasePolityUnion(proxy, 6833, ts(1921, 7, 1));
    if (gr_pol21) await fillEnvelopeHoles(gr_occ_items, gr_pol21, 0.12);
    await emitDefactoClippedSlice(out, excluded, proxy, meta, gr_occ_items, "MAG_GR_OCC19", ts(1919, 5, 15), ts(1922, 10, 11), 1, sc.cleanSourceString(meta.sources.tr_nuts), [6833], 0.002, 15.0);
  }
  if (lt023_g) {
    let lt_src = sc.cleanSourceString(meta.sources.baltics_hist);
    await emitDefactoClippedSlice(out, excluded, proxy, meta, [[lt023_g, "Klaipėda County", "Klaipėdos apskritis", false]], "MAG_LT_KLAIP_19", ts(1918, 2, 16), ts(1923, 1, 19), 1, lt_src, [7045], 0.002, 15.0);
    await emitDefactoClippedSlice(out, excluded, proxy, meta, [[lt023_g, "Klaipėda County", "Klaipėdos apskritis", false]], "MAG_LT_KLAIP_39", ts(1939, 3, 23), ts(1940, 6, 15), 1, lt_src, [7221], 0.002, 15.0);
  }
  let it36 = mc.loadGeojsonFeatures(mc.findGeojson("province_1936.geojson"));
  let it51 = mc.loadGeojsonFeatures(mc.findGeojson("province_1951.geojson"));
  let all_it_gs = [];
  let tor_g = null;
  let cun_g = null;
  for (let i = 0; i < it36.length; i++) {
    let nm = cleanName((it36[i].properties || {}).DEN_PROV || "");
    let g = await cleanSimpleGeom(it36[i].geometry);
    if (!g) continue;
    all_it_gs.push(g);
    if (nm === "Torino") tor_g = g;
    else if (nm === "Cuneo") cun_g = g;
  }
  for (let i = 0; i < it51.length; i++) {
    let g = await cleanSimpleGeom(it51[i].geometry);
    if (g) all_it_gs.push(g);
  }
  let it_pol41 = await getBasePolityUnion(proxy, 6520, ts(1941, 6, 1));
  let all_it_u = all_it_gs.length > 0 ? await unionGeoms(all_it_gs) : null;
  let raw_alpine = (it_pol41 && all_it_u) ? await strictDiffGeom(it_pol41, all_it_u) : null;
  if (raw_alpine && (tor_g || cun_g)) {
    let gap_polys = [];
    if (raw_alpine.type === "Polygon") gap_polys.push(raw_alpine);
    else if (raw_alpine.type === "MultiPolygon") {
      for (let i = 0; i < (raw_alpine.coordinates || []).length; i++) {
        gap_polys.push({ type: "Polygon", coordinates: raw_alpine.coordinates[i] });
      }
    }
    let tor_gaps = [];
    let cun_gaps = [];
    for (let i = 0; i < gap_polys.length; i++) {
      let gp = gap_polys[i];
      if ((await approxKm2(gp)) < 10.0) continue;
      let dt = tor_g ? await GeosFramework.distance(gp, tor_g) : Infinity;
      let dc = cun_g ? await GeosFramework.distance(gp, cun_g) : Infinity;
      if (Math.min(dt, dc) > 0.05) continue;
      if (dt <= dc) tor_gaps.push(gp);
      else cun_gaps.push(gp);
    }
    let tor_w = tor_gaps.length > 0 ? await unionGeoms(tor_gaps) : null;
    let cun_w = cun_gaps.length > 0 ? await unionGeoms(cun_gaps) : null;
    let pied_west = await unionGeoms([tor_w, cun_w].filter(Boolean));
    if (pied_west && (await approxKm2(pied_west)) >= 20.0) {
      let it_src = sc.cleanSourceString(meta.sources.italy_demopast);
      let it_masks = { 6520: pied_west, 7285: pied_west, 7321: pied_west, 7227: pied_west };
      await emitDefactoClippedSlice(out, excluded, proxy, meta, [[pied_west, "Piedmont", "Piemonte", false]], "MAG_IT_ALPINE_SEAM", ts(1940, 6, 25), ts(1947, 2, 10), 1, it_src, [6520, 7285, 7321, 7227], 0.002, 10.0, it_masks);
      let pied_23 = [];
      if (tor_w && (await approxKm2(tor_w)) >= 10.0) pied_23.push([tor_w, "Torino", "Provincia di Torino", false]);
      if (cun_w && (await approxKm2(cun_w)) >= 10.0) pied_23.push([cun_w, "Cuneo", "Provincia di Cuneo", false]);
      if (pied_23.length > 0) {
        await emitDefactoClippedSlice(out, excluded, proxy, meta, pied_23, "MAG_IT_ALPINE_L2", ts(1940, 6, 25), ts(1947, 2, 10), 2, it_src, [6520, 7285, 7321, 7227], 0.002, 5.0, it_masks);
        await emitDefactoClippedSlice(out, excluded, proxy, meta, pied_23, "MAG_IT_ALPINE_L3", ts(1940, 6, 25), ts(1947, 2, 10), 3, it_src, [6520, 7285, 7321, 7227], 0.002, 5.0, it_masks);
      }
    }
  }
  let iom_g = await getBasePolityUnion(proxy, 6572, ts(1930, 7, 1));
  if (iom_g) {
    let iom_n = await clipGeom(iom_g, GeosFramework.makeBox(-5.2, 54.215, -4.0, 54.5));
    let iom_s = await strictDiffGeom(iom_g, iom_n);
    let iom_items = [];
    if (iom_n && (await approxKm2(iom_n)) >= 15.0) iom_items.push([iom_n, "Isle of Man (Northside)", "Sheyngyn Twoaie", true]);
    if (iom_s && (await approxKm2(iom_s)) >= 15.0) iom_items.push([iom_s, "Isle of Man (Southside)", "Sheyngyn Jiass", true]);
    if (iom_items.length > 0) {
      await emitDefactoClippedSlice(out, excluded, proxy, meta, iom_items, "MAG_IOM_IW", ts(1919, 1, 1), ts(1950, 1, 1), 1, sc.cleanSourceString(meta.sources.uk_ceremonial), [6572], 0.002, 5.0);
    }
  }
}

module.exports = {
  emitAlbaniaWw2: emitAlbaniaWw2,
  emitGreeceAndIomBridges: emitGreeceAndIomBridges,
  emitIwPartABridges: emitIwPartABridges,
  emitIwPartBBridges: emitIwPartBBridges,
  fillEnvelopeHoles: fillEnvelopeHoles,
  snapPolygonListOutward: snapPolygonListOutward
};
