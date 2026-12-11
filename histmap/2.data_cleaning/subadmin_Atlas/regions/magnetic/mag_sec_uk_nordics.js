"use strict";

/**
 * MAGNETIC section 05 extractor: UK, Ireland, Sweden, Norway, Denmark, Finland, Iceland.
 * @module magnetic/mag_sec_uk_nordics
 */

let lib = require("../region_extractor_lib");
let mc = require("./mag_common");
let adm_core = require("./mag_adm23_core");

let approxKm2 = lib.approxKm2;
let clipGeom = mc.clipGeom;
let cleanName = mc.cleanName;
let cleanSimpleGeom = mc.cleanSimpleGeom;
let diffGeom = mc.diffGeom;
let findGeojson = mc.findGeojson;
let getPolityGeom = mc.getPolityGeom;
let loadGeojsonFeatures = mc.loadGeojsonFeatures;
let repairGeom = lib.repairGeom;
let resolveAndAppend = mc.resolveAndAppend;
let sc = lib.sc;
let slugUid = mc.slugUid;
let ts = lib.ts;
let unionGeoms = mc.unionGeoms;
let addSingleLayer = mc.addSingleLayer;
let GeosFramework = lib.GeosFramework;


/**
 * Clips features against a mask geometry, skipping sub-5 km2 shards.
 * @alias magnetic.mag_sec_uk_nordics.clipFeatsMask
 * @param {Array<Object>} arg0_feats
 * @param {Object|null} arg1_mask_g
 * @returns {Promise<Array<Object>>}
 */
async function clipFeatsMask (arg0_feats, arg1_mask_g) {
  //Convert from parameters
  let feats_in = arg0_feats || [];
  let mask_g = arg1_mask_g;

  //Declare local instance variables.
  let out_fs = [];

  if (!mask_g) return feats_in;
  for (let i = 0; i < feats_in.length; i++) {
    let ft = feats_in[i];
    let g_in = await cleanSimpleGeom(ft.geometry);
    if (!g_in) continue;
    let g_cl = await clipGeom(g_in, mask_g);
    if (!g_cl) g_cl = g_in;
    if (g_cl && (await approxKm2(g_cl)) >= 5.0) {
      let ft_c = Object.assign({}, ft, { geometry: g_cl });
      out_fs.push(ft_c);
    }
  }

  //Return statement
  return out_fs;
}


/**
 * Extracts UK, Ireland, Sweden, Norway, Denmark, Finland, and Iceland layers.
 * @alias magnetic.mag_sec_uk_nordics.extractUkIrelandNordics
 * @param {Array<Object>} arg0_out
 * @param {Array<Object>} arg1_excluded
 * @param {Object} arg2_proxy
 * @param {Object} arg3_meta
 * @returns {Promise<void>}
 */
async function extractUkIrelandNordics (arg0_out, arg1_excluded, arg2_proxy, arg3_meta) {
  //Convert from parameters
  let excluded = arg1_excluded;
  let meta = arg3_meta;
  let out = arg0_out;
  let proxy = arg2_proxy;

  //Declare local instance variables.
  let tables = mc.getMagneticTables();
  let uk_nat = meta.uk_native_endonyms || {};

  //UK Historic Counties (pre-1844 & 1844-1974) + Ceremonial Counties (1974-1996)
  let uk_a = await loadGeojsonFeatures(findGeojson("uk_historic_counties_defA_pre1844_hct.geojson"));
  await addSingleLayer(
    out, excluded, proxy, meta,
    uk_a, "MAG_UK_HCTA", ts(1066), ts(1801), 1, "uk_hct",
    (arg0_ft) => {
      let nm = cleanName((arg0_ft.properties || {}).NAME || "");
      return [nm, uk_nat[nm] || nm];
    },
    null, null, null, null, null, true
  );
  await addSingleLayer(
    out, excluded, proxy, meta,
    uk_a, "MAG_UK_HCTA2", ts(1801), ts(1844), 2, "uk_hct",
    (arg0_ft) => {
      let nm = cleanName((arg0_ft.properties || {}).NAME || "");
      return [nm, uk_nat[nm] || nm];
    },
    null, null, null, null, null, true
  );
  let uk_b = await loadGeojsonFeatures(findGeojson("uk_historic_counties_defB_post1844_hct.geojson"));
  await addSingleLayer(
    out, excluded, proxy, meta,
    uk_b, "MAG_UK_HCTB", ts(1844), ts(1974), 2, "uk_hct",
    (arg0_ft) => {
      let nm = cleanName((arg0_ft.properties || {}).NAME || "");
      return [nm, uk_nat[nm] || nm];
    },
    null, null, null, null, null, true
  );
  let uk_cer = await loadGeojsonFeatures(findGeojson("uk_ceremonial_counties.geojson"));
  await addSingleLayer(
    out, excluded, proxy, meta,
    uk_cer, "MAG_UK_CER74", ts(1974), ts(1996), 2, "uk_ceremonial",
    (arg0_ft) => {
      let nm = cleanName((arg0_ft.properties || {}).county || "");
      return [nm, uk_nat[nm] || nm];
    },
    null, null, null, null, null, true
  );

  //Ireland 4 Provinces & 32 Counties
  let ie_4 = await loadGeojsonFeatures(findGeojson("ireland_historic_4_provinces_townlands.geojson"));
  let ie_32 = await loadGeojsonFeatures(findGeojson("ireland_historic_32_counties_townlands.geojson"));
  let ie_ga = meta.ireland_counties_gaelic || {};
  let ni_set = new Set(["Antrim", "Armagh", "Derry", "Londonderry", "Down", "Fermanagh", "Tyrone"]);
  let ni_parts = [];
  for (let i = 0; i < ie_32.length; i++) {
    let ft = ie_32[i];
    let cnm_ni = cleanName((ft.properties || {}).NAME_EN || "").replace(/^County\s+/i, "");
    if (ni_set.has(cnm_ni) && ft.geometry) {
      let gp = await cleanSimpleGeom(ft.geometry);
      if (gp) ni_parts.push(gp);
    }
  }
  let ni_u = await unionGeoms(ni_parts);
  let ie_src = sc.cleanSourceString(meta.sources.ie_townlands);
  for (let i = 0; i < ie_4.length; i++) {
    let ft_p = ie_4[i];
    let pr = ft_p.properties || {};
    let en_p = cleanName(pr.NAME_EN || pr.NAME || "");
    let end_p = cleanName(pr.NAME_GA || en_p);
    let gp_i = await cleanSimpleGeom(ft_p.geometry);
    if (!en_p || !gp_i) continue;
    if (en_p === "Ulster" && ni_u) {
      let roi_ul = await diffGeom(gp_i, ni_u);
      let ivs_ul = [{
        t_start: ts(1450),
        t_end: ts(1921, 5, 3),
        geom: gp_i,
        name: en_p,
        endonym: end_p,
        adm_level: 1,
        source: ie_src,
        allow_large_constituent: true
      }];
      if (roi_ul) {
        ivs_ul.push({
          t_start: ts(1921, 5, 3),
          t_end: null,
          geom: roi_ul,
          name: en_p,
          endonym: end_p,
          adm_level: 1,
          source: ie_src,
          allow_large_constituent: true
        });
      }
      await resolveAndAppend(out, excluded, slugUid("MAG_IE_PROV", en_p), ivs_ul, proxy, meta);
    } else {
      await resolveAndAppend(out, excluded, slugUid("MAG_IE_PROV", en_p), [{
        t_start: ts(1450),
        t_end: null,
        geom: gp_i,
        name: en_p,
        endonym: end_p,
        adm_level: 1,
        source: ie_src,
        allow_large_constituent: true
      }], proxy, meta);
    }
  }
  await addSingleLayer(
    out, excluded, proxy, meta,
    ie_32, "MAG_IE_CTY_PRE", ts(1542), null, 2, "ie_townlands",
    (arg0_ft) => {
      let pr = arg0_ft.properties || {};
      let en = cleanName(pr.NAME_EN || "");
      let ga = cleanName(pr.NAME_GA || "") || ie_ga[cleanName(pr.NAME_TAG || "")] || en;
      return [en, ga];
    },
    null, null, null, null, null, true
  );

  //Sweden Counties (1600-1998)
  let se_map = meta.se_counties_en || {};
  let se_1600_pol = await getPolityGeom(proxy, 2966, ts(1600, 6, 1));
  if (se_1600_pol) {
    let se_1750_feats = await loadGeojsonFeatures(findGeojson("sweden_counties_1750.geojson"));
    let nm_k0 = "name";
    if (se_1750_feats.length > 0) {
      let pkeys = Object.keys(se_1750_feats[0].properties || {});
      for (let x = 0; x < pkeys.length; x++) {
        let kl = pkeys[x].toLowerCase();
        if (kl.indexOf("name") !== -1 || kl.indexOf("lan") !== -1 || kl.indexOf("län") !== -1 || kl.indexOf("namn") !== -1) {
          nm_k0 = pkeys[x];
          break;
        }
      }
    }
    let se_1600_src = sc.cleanSourceString(meta.sources.se_swehist);
    for (let idx_s = 0; idx_s < se_1750_feats.length; idx_s++) {
      let ft = se_1750_feats[idx_s];
      let raw_s = cleanName((ft.properties || {})[nm_k0] || "");
      if (!raw_s) continue;
      let g_s = await cleanSimpleGeom(ft.geometry);
      if (!g_s) continue;
      let gc_s = await clipGeom(g_s, se_1600_pol);
      if (!gc_s || (await approxKm2(gc_s)) < 150.0) continue;
      let s_en = se_map[raw_s] || raw_s.replace(" län", " County");
      let iv_s = {
        t_start: ts(1600),
        t_end: ts(1634),
        geom: gc_s,
        name: s_en,
        endonym: raw_s,
        adm_level: 1,
        source: se_1600_src
      };
      await resolveAndAppend(out, excluded, slugUid("MAG_SE_1600", `${raw_s}_${idx_s}`), [iv_s], proxy, meta);
    }
  }

  let se_periods = [
    ["sweden_counties_1750.geojson", 1634, 1800],
    ["sweden_counties_1800.geojson", 1800, 1850],
    ["sweden_counties_1850.geojson", 1850, 1910],
    ["sweden_counties_1910.geojson", 1910, 1960],
    ["sweden_counties_1960.geojson", 1960, 1998]
  ];
  for (let i = 0; i < se_periods.length; i++) {
    let [fn, y0, y1] = se_periods[i];
    let feats = await loadGeojsonFeatures(findGeojson(fn));
    let nm_k = "name";
    if (feats.length > 0) {
      let pkeys = Object.keys(feats[0].properties || {});
      for (let x = 0; x < pkeys.length; x++) {
        let kl = pkeys[x].toLowerCase();
        if (kl.indexOf("name") !== -1 || kl.indexOf("lan") !== -1 || kl.indexOf("län") !== -1 || kl.indexOf("namn") !== -1) {
          nm_k = pkeys[x];
          break;
        }
      }
    }
    await addSingleLayer(
      out, excluded, proxy, meta,
      feats, `MAG_SE_${y0}`, ts(y0), ts(y1), 1, "se_swehist",
      (arg0_ft) => {
        let raw = cleanName((arg0_ft.properties || {})[nm_k] || "");
        return [se_map[raw] || raw.replace(" län", " County"), raw];
      },
      null, null, null, null, null, true
    );
  }

  //Norway Historical Amter / Fylker (1536-2019 clipped to land mask)
  let n3_24_all = await loadGeojsonFeatures(findGeojson("eurostat_nuts3_2024_03m.geojson"));
  let no_mask_parts = [];
  for (let i = 0; i < n3_24_all.length; i++) {
    let pr = n3_24_all[i].properties || {};
    if (pr.CNTR_CODE === "NO" && pr.NUTS_ID !== "NO0B1" && pr.NUTS_ID !== "NO0B2") {
      let gm = await cleanSimpleGeom(n3_24_all[i].geometry);
      if (gm) no_mask_parts.push(gm);
    }
  }
  let no_land_mask = await unionGeoms(no_mask_parts);
  let no_amap = meta.no_amter_en || {};
  let no_pts = [[10.75, 59.91], [5.32, 60.39], [10.39, 63.43], [18.95, 69.65]];
  let no_layers = [
    ["norway_historic_20_fylker_amt_1831_1972_kartverket.geojson", 1536, 1972, "historic_amt_name", "NO_AMT", 1],
    ["norway_historic_19_fylker_1972_2017_kartverket.geojson", 1972, 1998, "fylke_name", "NO_F19_PRE", 1],
    ["norway_historic_19_fylker_1972_2017_kartverket.geojson", 1998, 2018, "fylke_name", "NO_F19_POST", 2],
    ["norway_historic_fylker_2019_kartverket.geojson", 2018, 2020, "navn", "NO_F18", 2]
  ];
  for (let i = 0; i < no_layers.length; i++) {
    let [fn, y0, y1, fld, tag, adm_n] = no_layers[i];
    let feats = await clipFeatsMask(await loadGeojsonFeatures(findGeojson(fn)), no_land_mask);
    if (feats.length > 0 && !Object.prototype.hasOwnProperty.call(feats[0].properties || {}, fld)) {
      let pkeys = Object.keys(feats[0].properties || {});
      for (let x = 0; x < pkeys.length; x++) {
        let kl = pkeys[x].toLowerCase();
        if (kl.indexOf("navn") !== -1 || kl.indexOf("name") !== -1 || kl.indexOf("fylke") !== -1) {
          fld = pkeys[x];
          break;
        }
      }
    }
    let grp_no = new Map();
    for (let x = 0; x < feats.length; x++) {
      let raw = cleanName((feats[x].properties || {})[fld] || "");
      let en = raw;
      let endo = raw;
      if (fld === "historic_amt_name" && no_amap[raw]) {
        en = no_amap[raw].name;
        endo = no_amap[raw].endonym;
      }
      if (!en) continue;
      let g = await repairGeom(feats[x].geometry);
      if (!g) continue;
      let key = `${en}\u0000${endo}`;
      if (!grp_no.has(key)) grp_no.set(key, [en, endo, []]);
      grp_no.get(key)[2].push(g);
    }
    let items_no = [];
    let grp_vals = Array.from(grp_no.values());
    for (let x = 0; x < grp_vals.length; x++) {
      let [en, endo, gs] = grp_vals[x];
      let ug = gs.length > 1 ? await unionGeoms(gs) : gs[0];
      if (ug) items_no.push([ug, en, endo, false]);
    }
    let no_sids = await adm_core.resolveSidsAtPoints(proxy, no_pts, ts(y0), ts(y1));
    await adm_core.appendFastSovereignLayer(
      out, excluded, proxy, meta,
      items_no, `MAG_${tag}`, ts(y0), ts(y1), adm_n, "no_kartverket",
      no_sids, 0.002
    );
  }

  //Denmark Historical Amter (1662-1970, clamped out of 1940-1945 occupation & 1945-1946 Bornholm) & Herreder (1512-1970 ADM2)
  let dk_amt_layers = [
    ["denmark_historic_19_amter_1793_1920_digdag.geojson", ts(1536), ts(1920), "DK_A19", null],
    ["denmark_historic_23_amter_1920_1970_digdag.geojson", ts(1920), ts(1940, 4, 9), "DK_A23_PRE", null],
    ["denmark_historic_23_amter_1920_1970_digdag.geojson", ts(1945, 5, 5), ts(2007), "DK_A23_POST", (arg0_ft) => cleanName((arg0_ft.properties || {}).AMT || "") !== "Bornholm"],
    ["denmark_historic_23_amter_1920_1970_digdag.geojson", ts(1946, 4, 5), ts(2007), "DK_A23_BORN", (arg0_ft) => cleanName((arg0_ft.properties || {}).AMT || "") === "Bornholm"]
  ];
  for (let i = 0; i < dk_amt_layers.length; i++) {
    let [fn, t0_dk, t1_dk, tag, flt_fn] = dk_amt_layers[i];
    let feats = await loadGeojsonFeatures(findGeojson(fn));
    if (flt_fn) feats = feats.filter(flt_fn);
    await addSingleLayer(
      out, excluded, proxy, meta,
      feats, `MAG_${tag}`, t0_dk, t1_dk, 1, "dk_digdag",
      (arg0_ft) => {
        let amt = cleanName((arg0_ft.properties || {}).AMT || "");
        return [`${amt} County`, `${amt} Amt`];
      },
      null, null, null, null, null, true
    );
  }
  let dk_her = await loadGeojsonFeatures(findGeojson("denmark_historic_herreder_digdag.geojson"));
  let dk_hmap = meta.dk_herreder_map || {};
  let dk_her_amts = new Map();
  for (let i = 0; i < dk_her.length; i++) {
    let pr = dk_her[i].properties || {};
    let hr0 = cleanName(pr.HERRED || "");
    let am0 = cleanName(pr.AMT || "");
    if (hr0 && am0) {
      let cl = dk_hmap[hr0] || hr0;
      if (!dk_her_amts.has(cl)) dk_her_amts.set(cl, new Set());
      dk_her_amts.get(cl).add(am0);
    }
  }
  let dk_dup_her = new Set();
  for (let [k, v] of dk_her_amts.entries()) {
    if (v.size > 1) dk_dup_her.add(k);
  }
  let grp_dk_her = new Map();
  for (let i = 0; i < dk_her.length; i++) {
    let ft = dk_her[i];
    let pr = ft.properties || {};
    let raw = cleanName(pr.HERRED || "");
    if (!raw || !ft.geometry) continue;
    let cl = dk_hmap[raw] || raw;
    let amt = cleanName(pr.AMT || "").replace("Hjoerring", "Hjørring");
    let en = (dk_dup_her.has(cl) && amt) ? `${cl} Hundred (${amt})` : `${cl} Hundred`;
    let end = (dk_dup_her.has(cl) && amt) ? `${cl} Herred (${amt})` : `${cl} Herred`;
    let g_dh = await repairGeom(ft.geometry);
    if (!g_dh) continue;
    let key = `${en}\u0000${end}`;
    if (!grp_dk_her.has(key)) grp_dk_her.set(key, [en, end, []]);
    grp_dk_her.get(key)[2].push(g_dh);
  }
  let items_dk_her = [];
  for (let [en, end, gs] of grp_dk_her.values()) {
    let ug = gs.length > 1 ? await unionGeoms(gs) : gs[0];
    if (ug) items_dk_her.push([ug, en, end, false]);
  }
  let dk_her_sids = [2291, 2433, 2966, 3902, 4527, 5153, 6554, 6606, 7049, 7200];
  await adm_core.appendFastSovereignLayer(
    out, excluded, proxy, meta,
    items_dk_her, "MAG_DK_HER", ts(1512), ts(1970), 2, "dk_digdag",
    dk_her_sids, 0.001
  );

  //Finland Swedish-era Lan, 6 Laani (1997-2009), 20 Maakunta (1998-2026)
  let fi_lmap = meta.fi_laani_en || {};
  let fi_mmap = meta.fi_maakunta_en || {};
  let fi_laani = await loadGeojsonFeatures(findGeojson("finland_historic_6_laani_1997_2009_mml.geojson"));
  await addSingleLayer(
    out, excluded, proxy, meta,
    fi_laani, "MAG_FI_LAANI", ts(1997), ts(2010), 1, "fi_mml",
    (arg0_ft) => {
      let lnm = cleanName((arg0_ft.properties || {}).laani_fi || "");
      return fi_lmap[lnm] ? [fi_lmap[lnm].name, fi_lmap[lnm].endonym] : null;
    },
    null, null, null, null, null, true
  );
  let fi_maa = await loadGeojsonFeatures(findGeojson("finland_historic_20_maakunta_1998_mml.geojson"));
  let fi_by_nm = {};
  for (let i = 0; i < fi_maa.length; i++) {
    let mfn = cleanName((fi_maa[i].properties || {}).maakunta_fi || "");
    let mg = await cleanSimpleGeom(fi_maa[i].geometry);
    if (mfn && mg) fi_by_nm[mfn] = mg;
  }

  let se1750 = await loadGeojsonFeatures(findGeojson("sweden_counties_1750.geojson"));
  let vb_gs = [];
  for (let i = 0; i < se1750.length; i++) {
    if (String((se1750[i].properties || {}).name || "").indexOf("Västerbotten") !== -1) {
      let vg = await cleanSimpleGeom(se1750[i].geometry);
      if (vg) vb_gs.push(vg);
    }
  }
  let vb_u = await unionGeoms(vb_gs);
  let se2966_77 = await getPolityGeom(proxy, 2966, ts(1777, 6, 1));
  let fi_src = sc.cleanSourceString(`${meta.sources.fi_mml}; ${meta.sources.se_swehist}`);
  let swe_fin_lans = tables.swe_fin_lans || [
    ["Nyland and Tavastehus County", "Nylands och Tavastehus län / Uudenmaan ja Hämeen lääni", ["Uusimaa", "Itä-Uusimaa", "Kanta-Häme", "Päijät-Häme", "Keski-Suomi"]],
    ["Åbo and Björneborg County", "Åbo och Björneborgs län / Turun ja Porin lääni", ["Varsinais-Suomi", "Satakunta", "Pirkanmaa", "Ahvenanmaan maakunta"]],
    ["Kymmenegård County", "Kymmenegårds län / Kymenkartanon lääni", ["Kymenlaakso", "Etelä-Karjala", "Etelä-Savo"]],
    ["Savonia and Karelia County", "Savolax och Karelens län / Savon ja Karjalan lääni", ["Pohjois-Savo", "Pohjois-Karjala"]],
    ["Vaasa County", "Vasa län / Vaasan lääni", ["Etelä-Pohjanmaa", "Pohjanmaa", "Keski-Pohjanmaa"]],
    ["Oulu County", "Uleåborgs län / Oulun lääni", ["Pohjois-Pohjanmaa", "Kainuu", "Lappi"]]
  ];
  for (let i = 0; i < swe_fin_lans.length; i++) {
    let [l_en, l_end, members] = swe_fin_lans[i];
    let l_gs = [];
    for (let x = 0; x < members.length; x++) {
      if (fi_by_nm[members[x]]) l_gs.push(fi_by_nm[members[x]]);
    }
    if (l_gs.length === 0) continue;
    let ug = await unionGeoms(l_gs);
    if (l_en === "Oulu County" && vb_u && ug) ug = await diffGeom(ug, vb_u);
    if (!ug) continue;
    let ivs_fi = [{
      t_start: ts(1500),
      t_end: ts(1743),
      geom: ug,
      name: l_en,
      endonym: l_end,
      adm_level: 1,
      source: fi_src
    }];
    let g77 = se2966_77 ? await clipGeom(ug, se2966_77) : ug;
    if (g77 && (await approxKm2(g77)) >= 100.0) {
      ivs_fi.push({
        t_start: ts(1743),
        t_end: ts(1809, 9, 17),
        geom: g77,
        name: l_en,
        endonym: l_end,
        adm_level: 1,
        source: fi_src
      });
    }
    await resolveAndAppend(out, excluded, slugUid("MAG_FI_SWE", l_en), ivs_fi, proxy, meta);
  }

  await addSingleLayer(
    out, excluded, proxy, meta,
    fi_maa, "MAG_FI_MAA", ts(1998), ts(2010), 2, "fi_mml",
    (arg0_ft) => {
      let mnm = cleanName((arg0_ft.properties || {}).maakunta_fi || "");
      return fi_mmap[mnm] ? [fi_mmap[mnm].name, fi_mmap[mnm].endonym] : null;
    },
    null, null, null, null, null, true
  );
  await addSingleLayer(
    out, excluded, proxy, meta,
    fi_maa, "MAG_FI_MAA_L1", ts(2010), null, 1, "fi_mml",
    (arg0_ft) => {
      let mnm = cleanName((arg0_ft.properties || {}).maakunta_fi || "");
      return fi_mmap[mnm] ? [fi_mmap[mnm].name, fi_mmap[mnm].endonym] : null;
    },
    null, null, null, null, null, true
  );

  //Iceland Historical Quarters & Modern Umdaemi
  let is_umap = meta.is_umdaemi_en || {};
  let is_um = await loadGeojsonFeatures(findGeojson("iceland_districts_umdaemi_lmi.geojson"));
  let is_by_stem = {};
  for (let i = 0; i < is_um.length; i++) {
    let raw = cleanName((is_um[i].properties || {}).umdaemisyslumanns || "");
    let stem = raw
      .replace("Umdæmi sýslumannsins í ", "")
      .replace("Umdæmi sýslumannsins á ", "")
      .replace("Umdæmi sýslumannsins ", "")
      .trim();
    let ig = await cleanSimpleGeom(is_um[i].geometry);
    if (stem && ig) is_by_stem[stem] = ig;
  }
  let is_src = sc.cleanSourceString(meta.sources.is_lmi);
  let is_quarters = [
    ["South Quarter of Iceland", "Sunnlendingafjórðungur", ["Höfuðborgarsvæðinu", "Suðurnesjum", "Suðurlandi", "Vestmannaeyjum"]],
    ["West Quarter of Iceland", "Vestfirðingafjórðungur", ["Vesturlandi", "Vestfjörðum"]],
    ["North Quarter of Iceland", "Norðlendingafjórðungur", ["Norðurlandi vestra", "Norðurlandi eystra"]],
    ["East Quarter of Iceland", "Austfirðingafjórðungur", ["Austurlandi"]]
  ];
  for (let i = 0; i < is_quarters.length; i++) {
    let [q_en, q_end, stems] = is_quarters[i];
    let q_gs = [];
    for (let x = 0; x < stems.length; x++) {
      if (is_by_stem[stems[x]]) q_gs.push(is_by_stem[stems[x]]);
    }
    if (q_gs.length > 0) {
      let ug_q = await unionGeoms(q_gs);
      if (ug_q) {
        let iv_q = {
          t_start: ts(1500),
          t_end: ts(1944),
          geom: ug_q,
          name: q_en,
          endonym: q_end,
          adm_level: 1,
          source: is_src,
          is_island: true
        };
        await resolveAndAppend(out, excluded, slugUid("MAG_IS_QTR", q_en), [iv_q], proxy, meta, true);
      }
    }
  }
  await addSingleLayer(
    out, excluded, proxy, meta,
    is_um, "MAG_IS_UMD", ts(1944), null, 1, "is_lmi",
    (arg0_ft) => {
      let raw = cleanName((arg0_ft.properties || {}).umdaemisyslumanns || "");
      let stem = raw
        .replace("Umdæmi sýslumannsins í ", "")
        .replace("Umdæmi sýslumannsins á ", "")
        .replace("Umdæmi sýslumannsins ", "")
        .trim();
      if (is_umap[stem]) return [is_umap[stem].name, is_umap[stem].endonym];
      return [stem, raw];
    },
    null, null, () => true, null, null, true
  );
  let _unused_geos = GeosFramework;
}

module.exports = {
  clipFeatsMask,
  extractUkIrelandNordics
};
