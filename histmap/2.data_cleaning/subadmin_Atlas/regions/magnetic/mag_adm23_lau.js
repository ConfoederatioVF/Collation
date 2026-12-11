//Import libraries
let lib = require("../region_extractor_lib.js");
let mc = require("./mag_common.js");
let core = require("./mag_adm23_core.js");

let approxKm2 = lib.approxKm2;
let GeosFramework = lib.GeosFramework;

/**
 * Extracts modern NUTS-2 ADM1/ADM2, Eastern Thrace TR, and Eurostat LAU ADM2/ADM3.
 * @alias magnetic.mag_adm23_lau.extractModernNuts2TrAndLau
 * @param {Array<Object>} arg0_out
 * @param {Array<Object>} arg1_excluded
 * @param {Object} arg2_proxy
 * @param {Object} arg3_meta
 * @returns {Promise<void>}
 */
async function extractModernNuts2TrAndLau (arg0_out, arg1_excluded, arg2_proxy, arg3_meta) {
  //Convert from parameters
  let excluded = arg1_excluded;
  let meta = arg3_meta;
  let out = arg0_out;
  let proxy = arg2_proxy;

  //Declare local instance variables.
  let tables = mc.getMagneticTables();
  let ts = lib.ts;
  let n2_feats = mc.loadJsonFeatures("eurostat_nuts2_2021_10m.geojson");
  let n3_24 = mc.loadJsonFeatures("eurostat_nuts3_2024_03m.geojson");

  // A. Eurostat NUTS-2 at ADM1 & ADM2
  let n2_specs = [
    ["SE", 1998, null, 1, "se_swehist"],
    ["NO", 1998, null, 1, "no_kartverket"],
    ["DK", 2007, null, 1, "dk_digdag"],
    ["RO", 1998, null, 1, "eurostat_nuts"],
    ["PT", 1976, null, 1, "portugal_modern"],
    ["DE", 1990, null, 2, "de_modern"]
  ];
  for (let i = 0; i < n2_specs.length; i++) {
    let [cc, y0, y1, adm_l, skey] = n2_specs[i];
    let sub = n2_feats.filter((arg0_ft) => String((arg0_ft.properties && arg0_ft.properties.id) || "").startsWith(cc));
    await mc.addSingleLayer(
      out, excluded, proxy, meta,
      sub, `MAG_N2_${cc}`, ts(y0), y1 ? ts(y1) : null, adm_l, skey,
      (arg0_ft) => {
        let nm = mc.cleanName((arg0_ft.properties && arg0_ft.properties.na) || "");
        return [nm, nm];
      },
      null, null, null, null, null, true
    );
  }

  let n3_specs = [["DK", 2007, 2, "dk_digdag"], ["RO", 1998, 2, "eurostat_nuts"]];
  for (let i = 0; i < n3_specs.length; i++) {
    let [cc, y0, adm_l, skey] = n3_specs[i];
    let sub = n3_24.filter((arg0_ft) => arg0_ft.properties && arg0_ft.properties.CNTR_CODE === cc);
    await mc.addSingleLayer(
      out, excluded, proxy, meta,
      sub, `MAG_N3_${cc}_${y0}`, ts(y0), null, adm_l, skey,
      (arg0_ft) => {
        let nm = mc.cleanName((arg0_ft.properties && arg0_ft.properties.NUTS_NAME) || "");
        return [nm, nm];
      },
      null, null, null, null, null, true
    );
  }

  // Turkey-in-Europe (Eastern Thrace TR10/TR21 ADM1 + TR100/TR211/TR212/TR213 ADM2)
  let balkan_eur_poly = {
    type: "Polygon",
    coordinates: [[[25.9, 40.0], [26.9, 40.55], [29.06, 41.02], [29.06, 42.3], [25.9, 42.3], [25.9, 40.0]]]
  };
  let tr2_sub = [];
  for (let i = 0; i < n2_feats.length; i++) {
    let ft = n2_feats[i];
    let fid = String((ft.properties && ft.properties.id) || "");
    if (fid === "TR10" || fid === "TR21") {
      let gc = await mc.clipGeom(ft.geometry, balkan_eur_poly);
      if (gc && (await approxKm2(gc)) >= 50.0) {
        tr2_sub.push(Object.assign({}, ft, { geometry: gc }));
      }
    }
  }
  await mc.addSingleLayer(
    out, excluded, proxy, meta,
    tr2_sub, "MAG_TR_N2", ts(1923), null, 1, "tr_nuts",
    (arg0_ft) => {
      let nm = mc.cleanName((arg0_ft.properties && arg0_ft.properties.na) || "");
      return [nm, nm];
    },
    null, null, null, null, null, true
  );
  let tr3_ids = new Set(["TR100", "TR211", "TR212", "TR213"]);
  let tr3_sub = [];
  for (let i = 0; i < n3_24.length; i++) {
    let ft = n3_24[i];
    let nid = String((ft.properties && ft.properties.NUTS_ID) || "");
    if (tr3_ids.has(nid)) {
      let gc = await mc.clipGeom(ft.geometry, balkan_eur_poly);
      if (gc && (await approxKm2(gc)) >= 50.0) {
        tr3_sub.push(Object.assign({}, ft, { geometry: gc }));
      }
    }
  }
  await mc.addSingleLayer(
    out, excluded, proxy, meta,
    tr3_sub, "MAG_TR_N3", ts(1923), null, 2, "tr_nuts",
    (arg0_ft) => {
      let nm = mc.cleanName((arg0_ft.properties && arg0_ft.properties.NUTS_NAME) || "");
      return [nm, nm];
    },
    null, null, null, null, null, true
  );

  // B. Eurostat LAU 2019 & LAU 2021
  let gn = core.loadGeonamesAdminLookup();
  let best_nm = gn.best_name;
  let lau19 = await core.loadLauRows("LAU_RG_01M_2019_4326.gpkg", "LAU_RG_01M_2019_4326.gpkg", ["UK", "NO"]);
  let lau21 = await core.loadLauRows("LAU_RG_01M_2021_4326.gpkg", "LAU_RG_01M_2021_4326", null);

  let uk_items = (lau19.UK || []).map((arg0_r) => [arg0_r[2], arg0_r[1], arg0_r[1], false]);
  await core.appendFastSovereignLayer(out, excluded, proxy, meta, uk_items, "MAG_UK_LAD", ts(1996), null, 3, "eurostat_lau", [7178], 0.004);

  let no19_items = (lau19.NO || []).map((arg0_r) => [arg0_r[2], arg0_r[1], arg0_r[1], false]);
  let no21_items = (lau21.NO || []).map((arg0_r) => [arg0_r[2], arg0_r[1], arg0_r[1], false]);
  await core.appendFastSovereignLayer(out, excluded, proxy, meta, no19_items, "MAG_NO_KOM19", ts(1998), ts(2020), 3, "eurostat_lau", [2149], 0.005);
  await core.appendFastSovereignLayer(out, excluded, proxy, meta, no21_items, "MAG_NO_KOM21", ts(2020), null, 3, "eurostat_lau", [2149], 0.005);

  // 1) Portugal 308 Concelhos
  let pt_conc = new Map();
  let pt_rows = lau21.PT || [];
  for (let i = 0; i < pt_rows.length; i++) {
    let [lid, lnm, g] = pt_rows[i];
    let k = lid.slice(0, 4);
    if (!pt_conc.has(k)) pt_conc.set(k, []);
    pt_conc.get(k).push([lnm, g]);
  }
  let pt_conc_items = [];
  for (let k of Array.from(pt_conc.keys()).sort()) {
    let xs = pt_conc.get(k);
    let cnm = best_nm[`PT\u0000${k}`] || xs[0][0];
    let ug = await mc.unionGeoms(xs.map((arg0_x) => arg0_x[1]));
    if (ug) pt_conc_items.push([ug, cnm, cnm, false]);
  }
  let pt_sids = await core.resolveSidsAtPoints(proxy, [[-9.14, 38.72]], ts(1976), null);
  await core.appendFastSovereignLayer(out, excluded, proxy, meta, pt_conc_items, "MAG_PT_CONC", ts(1976), null, 3, "eurostat_lau", pt_sids, 0.004);

  // 2) Greece 333 Dimoi
  let el_dim = new Map();
  let el_rows = lau21.EL || [];
  for (let i = 0; i < el_rows.length; i++) {
    let [lid, lnm, g] = el_rows[i];
    let k = lid.slice(0, 4);
    if (!el_dim.has(k)) el_dim.set(k, []);
    el_dim.get(k).push([lnm, g]);
  }
  let el_dim_items = [];
  for (let k of Array.from(el_dim.keys()).sort()) {
    let xs = el_dim.get(k);
    let ug = await mc.unionGeoms(xs.map((arg0_x) => arg0_x[1]));
    if (ug) el_dim_items.push([ug, mc.toLatinName(xs[0][0]), xs[0][0], false]);
  }
  let el_sids = await core.resolveSidsAtPoints(proxy, [[23.72, 37.98]], ts(2011), null);
  await core.appendFastSovereignLayer(out, excluded, proxy, meta, el_dim_items, "MAG_EL_DIM", ts(2011), null, 3, "eurostat_lau", el_sids, 0.004);

  // 3) Austria Bezirke + Gemeinden
  let at_bez = new Map();
  let at_gem_items = [];
  let at_rows = lau21.AT || [];
  for (let i = 0; i < at_rows.length; i++) {
    let [lid, lnm, g] = at_rows[i];
    let k = lid.slice(0, 3);
    if (!at_bez.has(k)) at_bez.set(k, []);
    at_bez.get(k).push([lnm, g]);
    at_gem_items.push([g, lnm, lnm, false]);
  }
  let at_bez_items = [];
  for (let xs of at_bez.values()) {
    let ug = await mc.unionGeoms(xs.map((arg0_x) => arg0_x[1]));
    if (ug) at_bez_items.push([ug, `${xs[0][0]} District`, `Bezirk ${xs[0][0]}`, false]);
  }
  let at_sids = await core.resolveSidsAtPoints(proxy, [[16.37, 48.21], [14.29, 48.31], [11.39, 47.27], [15.44, 47.07]], ts(1955, 7, 27), null);
  await core.appendFastSovereignLayer(out, excluded, proxy, meta, at_bez_items, "MAG_AT_BEZ", ts(1955, 7, 27), null, 2, "eurostat_lau", at_sids, 0.004);
  await core.appendFastSovereignLayer(out, excluded, proxy, meta, at_gem_items, "MAG_AT_GEM", ts(1995), null, 3, "eurostat_lau", [7414], 0.008);

  // 4) Poland Powiats + Gminy
  let pl_pow = new Map();
  let pl_gmi_items = [];
  let pl_rows = lau21.PL || [];
  for (let i = 0; i < pl_rows.length; i++) {
    let [lid, lnm, g] = pl_rows[i];
    let pkey = (lid.length >= 11) ? (lid.slice(4, 6) + lid.slice(9, 11)) : lid.slice(0, 4);
    if (!pl_pow.has(pkey)) pl_pow.set(pkey, []);
    pl_pow.get(pkey).push([lnm, g]);
    pl_gmi_items.push([g, lnm, lnm, false]);
  }
  let pl_pow_items = [];
  for (let xs of pl_pow.values()) {
    let ug = await mc.unionGeoms(xs.map((arg0_x) => arg0_x[1]));
    if (ug) pl_pow_items.push([ug, `${xs[0][0]} County`, `Powiat ${xs[0][0]}`, false]);
  }
  await core.appendFastSovereignLayer(out, excluded, proxy, meta, pl_pow_items, "MAG_PL_POW99", ts(1999), null, 2, "eurostat_lau", [7631], 0.004);
  await core.appendFastSovereignLayer(out, excluded, proxy, meta, pl_gmi_items, "MAG_PL_GMI99", ts(1999), null, 3, "eurostat_lau", [7631], 0.007);

  // 5) France Modern Arrondissements
  let fr_arr_gs = new Map();
  let fr_rows = lau21.FR || [];
  for (let i = 0; i < fr_rows.length; i++) {
    let [lid, , g] = fr_rows[i];
    let a3 = gn.fr_a4_to_a3[lid];
    if (!a3) {
      let cands = gn.fr_pts_by_dep[lid.slice(0, 2)] || [];
      if (cands.length > 0) {
        let pt = await GeosFramework.representativePoint(g);
        if (pt) {
          let px = Array.isArray(pt) ? pt[0] : pt.coordinates[0];
          let py = Array.isArray(pt) ? pt[1] : pt.coordinates[1];
          let best_d = Infinity;
          for (let x = 0; x < cands.length; x++) {
            let d = (cands[x][0] - px)*(cands[x][0] - px) + (cands[x][1] - py)*(cands[x][1] - py);
            if (d < best_d) {
              best_d = d;
              a3 = cands[x][2];
            }
          }
        }
      }
    }
    if (a3) {
      if (!fr_arr_gs.has(a3)) fr_arr_gs.set(a3, []);
      fr_arr_gs.get(a3).push(g);
    }
  }
  let fr_arr_items = [];
  for (let k of Array.from(fr_arr_gs.keys()).sort()) {
    let snm = best_nm[`FR\u0000${k}`] || k;
    let ug = await mc.unionGeoms(fr_arr_gs.get(k));
    if (ug) fr_arr_items.push([ug, `Arrondissement of ${snm}`, `Arrondissement de ${snm}`, false]);
  }
  let fr_sids = await core.resolveSidsAtPoints(proxy, [[2.35, 48.85]], ts(1982), null);
  await core.appendFastSovereignLayer(out, excluded, proxy, meta, fr_arr_items, "MAG_FR_ARR82", ts(1982), null, 3, "eurostat_lau", fr_sids, 0.004);

  // 6) Switzerland Bezirke + Gemeinden
  let ch_bez_gs = new Map();
  let ch_gem_items = [];
  let ch_all_pts = [];
  for (let pts of Object.values(gn.ch_pts_by_canton || {})) {
    for (let i = 0; i < pts.length; i++) ch_all_pts.push(pts[i]);
  }
  let ch_rows = lau21.CH || [];
  for (let i = 0; i < ch_rows.length; i++) {
    let [lid, lnm, g] = ch_rows[i];
    ch_gem_items.push([g, lnm, lnm, false]);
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
          if (d < best_d) {
            best_d = d;
            bez = ch_all_pts[x][2];
          }
        }
      }
    }
    if (bez) {
      if (!ch_bez_gs.has(bez)) ch_bez_gs.set(bez, []);
      ch_bez_gs.get(bez).push(g);
    }
  }
  let ch_sids = await core.resolveSidsAtPoints(proxy, [[7.44, 46.95]], ts(1919), null);
  let ch_bez_items = [];
  for (let k of Array.from(ch_bez_gs.keys()).sort()) {
    let snm = best_nm[`CH\u0000${k}`] || k;
    let ug = await mc.unionGeoms(ch_bez_gs.get(k));
    if (ug) ch_bez_items.push([ug, `${snm} District`, `Bezirk ${snm}`, false]);
  }
  await core.appendFastSovereignLayer(out, excluded, proxy, meta, ch_bez_items, "MAG_CH_BEZ", ts(1919), null, 2, "eurostat_lau", ch_sids, 0.004);
  await core.appendFastSovereignLayer(out, excluded, proxy, meta, ch_gem_items, "MAG_CH_GEM", ts(1990), null, 3, "eurostat_lau", ch_sids, 0.008);

  // 7) Slovakia Okresy + Obce
  let sk_okr_gs = new Map();
  let sk_obc_items = [];
  let sk_rows = lau21.SK || [];
  for (let i = 0; i < sk_rows.length; i++) {
    let [lid, lnm, g] = sk_rows[i];
    sk_obc_items.push([g, lnm, lnm, false]);
    let okr = gn.sk_a3_to_a2[lid];
    if (!okr && gn.sk_pts && gn.sk_pts.length > 0) {
      let pt = await GeosFramework.representativePoint(g);
      if (pt) {
        let px = Array.isArray(pt) ? pt[0] : pt.coordinates[0];
        let py = Array.isArray(pt) ? pt[1] : pt.coordinates[1];
        let best_d = Infinity;
        for (let x = 0; x < gn.sk_pts.length; x++) {
          let d = (gn.sk_pts[x][0] - px)*(gn.sk_pts[x][0] - px) + (gn.sk_pts[x][1] - py)*(gn.sk_pts[x][1] - py);
          if (d < best_d) {
            best_d = d;
            okr = gn.sk_pts[x][2];
          }
        }
      }
    }
    if (okr) {
      if (!sk_okr_gs.has(okr)) sk_okr_gs.set(okr, []);
      sk_okr_gs.get(okr).push(g);
    }
  }
  let sk_okr_items = [];
  for (let k of Array.from(sk_okr_gs.keys()).sort()) {
    let snm = best_nm[`SK\u0000${k}`] || k;
    let ug = await mc.unionGeoms(sk_okr_gs.get(k));
    if (ug) sk_okr_items.push([ug, `${snm} District`, `Okres ${snm}`, false]);
  }
  await core.appendFastSovereignLayer(out, excluded, proxy, meta, sk_okr_items, "MAG_SK_OKR", ts(1996), null, 2, "eurostat_lau", [7685], 0.004);
  await core.appendFastSovereignLayer(out, excluded, proxy, meta, sk_obc_items, "MAG_SK_OBC", ts(1996), null, 3, "eurostat_lau", [7685], 0.008);

  // 8) Direct LAU municipalities
  let lau_direct_cfg = tables.lau_direct_cfg || [];
  for (let i = 0; i < lau_direct_cfg.length; i++) {
    let [cc, y0, y1, adm_l, [lon_r, lat_r], tol, sfx] = lau_direct_cfg[i];
    let rows = lau21[cc] || [];
    if (rows.length === 0) continue;
    let t1_v = y1 ? ts(y1) : null;
    let sids = await core.resolveSidsAtPoints(proxy, [[lon_r, lat_r]], ts(y0), t1_v);
    if (!sids || sids.length === 0) continue;
    let is_isl_cc = (cc === "IS" || cc === "MT");
    let items = rows.map((arg0_r) => [arg0_r[2], mc.toLatinName(arg0_r[1]), arg0_r[1], is_isl_cc]);
    await core.appendFastSovereignLayer(out, excluded, proxy, meta, items, `MAG_LAU_${cc}${sfx}`, ts(y0), t1_v, adm_l, "eurostat_lau", sids, tol);
  }
}

module.exports = {
  extractModernNuts2TrAndLau: extractModernNuts2TrAndLau
};
