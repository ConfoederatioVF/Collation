//Import libraries
let fs = require("fs");
let readline = require("readline");

let lib = require("../region_extractor_lib.js");
let mc = require("./mag_common.js");
let core = require("./mag_adm23_core.js");
let iwb = require("./mag_iw_bridges.js");
let iwc = require("./mag_iw_common.js");

let approxKm2 = lib.approxKm2;
let GeosFramework = lib.GeosFramework;
let sc = lib.sc;
let uf_time = lib.uf_time;

/**
 * Fills Carolingian 768-843, Late Roman Dioceses, and 1500 Euratlas ADM2 gaps.
 * @alias magnetic.mag_adm23_hist.extractAncientAndMedievalGaps
 * @param {Array<Object>} arg0_out
 * @param {Array<Object>} arg1_excluded
 * @param {Object} arg2_proxy
 * @param {Object} arg3_meta
 * @returns {Promise<void>}
 */
async function extractAncientAndMedievalGaps (arg0_out, arg1_excluded, arg2_proxy, arg3_meta) {
  //Convert from parameters
  let excluded = arg1_excluded;
  let meta = arg3_meta;
  let out = arg0_out;
  let proxy = arg2_proxy;

  //Declare local instance variables.
  let ts = lib.ts;

  let dioc_400 = mc.loadJsonFeatures("scraped_south_ancient/roman_medieval_hgis/awmc_notitia_dignitatum_dioceses_c400ce.geojson");
  let eu_dioc = new Set([
    "Britanniae", "Galliae", "Septem Provinciae", "Viennensis", "Hispaniae", "Italia",
    "Italia Annonaria", "Italia Suburbicaria", "Pannoniae", "Illyricum", "Dacia",
    "Daciae", "Macedonia", "Thracia", "Thraciae", "Moesiae"
  ]);
  await mc.addSingleLayer(
    out, excluded, proxy, meta,
    dioc_400, "MAG_ROM_DIOC293", ts(293), ts(395), 1, "awmc_notitia",
    (arg0_ft) => {
      let nm = mc.cleanName((arg0_ft.properties && arg0_ft.properties.Name) || "");
      return eu_dioc.has(nm) ? [`Diocese of ${nm}`, `Dioecesis ${nm}`] : null;
    },
    null, null, null, null, null, true
  );

  let prov_303 = mc.loadJsonFeatures("scraped_south_ancient/roman_medieval_hgis/darmc_roman_provinces_303_324ce_diocletian.geojson");
  let rom_excl = new Set(meta.roman_excluded_provinces || []);
  await mc.addSingleLayer(
    out, excluded, proxy, meta,
    prov_303, "MAG_ROM_PROV303", ts(293), ts(476), 2, "darmc_diocletian",
    (arg0_ft) => {
      let p = arg0_ft.properties || {};
      let nm = mc.cleanName(p.name || p.NAME || "");
      return (nm && !rom_excl.has(nm.toLowerCase())) ? [nm, nm] : null;
    },
    null, null, null, null, null, true
  );

  let dk_814 = mc.loadJsonFeatures("scraped_south_ancient/roman_medieval_hgis/darmc_medieval_kingdoms_814ce.geojson");
  let carol_names = new Set([
    "Kingdom of Charlemagne", "Kingdom of Louis", "Kingdom of Pippin", "Papal States",
    "Duchy of Benevento", "Celtic Brittany", "Area of East Frankish Influence"
  ]);
  await mc.addSingleLayer(
    out, excluded, proxy, meta,
    dk_814, "MAG_MED_814", ts(768), ts(843), 1, "darmc_med_kingdoms",
    (arg0_ft) => {
      let nm = mc.cleanName((arg0_ft.properties && arg0_ft.properties.REGIONNAME) || "");
      return carol_names.has(nm) ? [nm, nm] : null;
    },
    null, null, null, null, null, true
  );

  let dk_1000 = mc.loadJsonFeatures("scraped_south_ancient/roman_medieval_hgis/darmc_medieval_kingdoms_1000ce.geojson");
  let keep_1000 = new Set([
    "Duchy of Flanders", "Normandy", "Eastern march of Holy Roman Empire",
    "Lower Lotharingia", "Kingdom of Burgundy", "Kingdom of Italy", "Franconia"
  ]);
  await mc.addSingleLayer(
    out, excluded, proxy, meta,
    dk_1000, "MAG_MED_1000", ts(962), ts(1150), 1, "darmc_med_kingdoms",
    (arg0_ft) => {
      let nm = mc.cleanName((arg0_ft.properties && arg0_ft.properties.REGIONNAME) || "");
      return keep_1000.has(nm) ? [nm, nm] : null;
    },
    null, null, null, null, null, true
  );

  let eu2_1500 = mc.loadJsonFeatures("scraped_south_ancient/italy_preunification/harvard_worldmap_europe_2nd_level_divisions_1500.geojson");
  let eu2_keep_south = new Set(["Canary Islands", "Island of Madeira", "Kingdom of Cyprus"]);
  await mc.addSingleLayer(
    out, excluded, proxy, meta,
    eu2_1500, "MAG_EU1500_L2", ts(1450), ts(1600), 2, "euratlas_1500",
    (arg0_ft) => {
      let p = arg0_ft.properties || {};
      let nm = mc.cleanName(p.long_name || p.short_name || "");
      let snm = mc.cleanName(p.short_name || p.long_name || "");
      if (!nm || nm.indexOf("Podolia") !== -1) return null;
      let b = GeosFramework.bounds(arg0_ft.geometry);
      if (!b) return null;
      if (b[3] >= 60.15 || (b[2] > 30.2 && !eu2_keep_south.has(nm)) || (b[1] < 35.8 && !eu2_keep_south.has(nm))) {
        return null;
      }
      return [nm, snm];
    },
    null, null, null, null, null, true
  );
}

/**
 * Extracts historical ADM1/ADM2 gap-closers and historical ADM3 districts.
 * @alias magnetic.mag_adm23_hist.extractHistoricalGapsAndAdm3
 * @param {Array<Object>} arg0_out
 * @param {Array<Object>} arg1_excluded
 * @param {Object} arg2_proxy
 * @param {Object} arg3_meta
 * @returns {Promise<void>}
 */
async function extractHistoricalGapsAndAdm3 (arg0_out, arg1_excluded, arg2_proxy, arg3_meta) {
  //Convert from parameters
  let excluded = arg1_excluded;
  let meta = arg3_meta;
  let out = arg0_out;
  let proxy = arg2_proxy;

  //Declare local instance variables.
  let tables = mc.getMagneticTables();
  let ts = lib.ts;

  // 1. France Subdelegations (1650-1789), Arrondissements (1800-1982), Cantons (1806-1945)
  let fr_sub = mc.loadJsonFeatures("scraped_fr_benelux/fr_1789_subdelegations_larhra.geojson");
  await mc.addSingleLayer(
    out, excluded, proxy, meta,
    fr_sub, "MAG_FR_SUBD", ts(1650), ts(1790), 2, "fr_larhra",
    (arg0_ft) => {
      let c = mc.cleanName((arg0_ft.properties && arg0_ft.properties.CITY_MAP) || "");
      return c ? [`Subdelegation of ${c}`, `Subdélégation de ${c}`] : null;
    },
    null, null, null, null, null, true
  );

  let fr_pts_wide = [
    [2.35, 48.85], [4.83, 45.76], [-0.58, 44.84], [-1.68, 48.11],
    [5.37, 43.30], [7.75, 48.58], [7.26, 43.70], [9.00, 42.15], [6.12, 45.90]
  ];
  let fr_arr_specs = [
    ["fr_trfgis_arrondissements_1870.geojson", 1800, 1871, "FR_ARR1870"],
    ["fr_trfgis_arrondissements_1872.geojson", 1871, 1914, "FR_ARR1872"],
    ["fr_trfgis_arrondissements_1914.geojson", 1914, 1920, "FR_ARR1914"],
    ["fr_trfgis_arrondissements_1920.geojson", 1920, 1939, "FR_ARR1920"],
    ["fr_trfgis_arrondissements_1939.geojson", 1939, [1940, 6, 25], "FR_ARR1939_PRE"],
    ["fr_trfgis_arrondissements_1939.geojson", 1945, 1982, "FR_ARR1939_POST"]
  ];
  for (let i = 0; i < fr_arr_specs.length; i++) {
    let [fn, y0, y1, tag] = fr_arr_specs[i];
    let t0_a = Array.isArray(y0) ? ts(y0[0], y0[1], y0[2]) : ts(y0);
    let t1_a = Array.isArray(y1) ? ts(y1[0], y1[1], y1[2]) : ts(y1);
    let feats = mc.loadJsonFeatures(`scraped_fr_benelux/${fn}`);
    let grp_arr = new Map();
    for (let x = 0; x < feats.length; x++) {
      let ft = feats[x];
      let anm_raw = mc.cleanName((ft.properties && ft.properties.ar_name) || "");
      let anm = anm_raw.toLowerCase().replace(/\b\w/g, (arg0_c) => arg0_c.toUpperCase());
      if (!anm) continue;
      let g = await lib.repairGeom(ft.geometry);
      if (g) {
        let k = `Arrondissement of ${anm}\u0000Arrondissement de ${anm}`;
        if (!grp_arr.has(k)) grp_arr.set(k, { en: `Arrondissement of ${anm}`, end: `Arrondissement de ${anm}`, gs: [] });
        grp_arr.get(k).gs.push(g);
      }
    }
    let items_arr = [];
    for (let entry of grp_arr.values()) {
      let ug = await mc.unionGeoms(entry.gs);
      if (ug) items_arr.push([ug, entry.en, entry.end, false]);
    }
    let arr_sids = await core.resolveSidsAtPoints(proxy, fr_pts_wide, t0_a, t1_a);
    await core.appendFastSovereignLayer(
      out, excluded, proxy, meta,
      items_arr, `MAG_${tag}`, t0_a, t1_a, 2, "fr_trfgis", arr_sids, 0.004
    );
  }

  let fr_cant = mc.loadJsonFeatures("scraped_fr_benelux/fr_1806_1896_cantons_francen.geojson");
  let fr_cant_items = [];
  for (let i = 0; i < fr_cant.length; i++) {
    let ft = fr_cant[i];
    let cnm = mc.cleanName((ft.properties && ft.properties.CANTNAME) || "");
    if (cnm) {
      let g = await lib.repairGeom(ft.geometry);
      if (g) fr_cant_items.push([g, `Canton of ${cnm}`, `Canton de ${cnm}`, false]);
    }
  }
  let fr_hist_sids = await core.resolveSidsAtPoints(proxy, [[2.35, 48.85], [4.83, 45.76]], ts(1806), ts(1940, 6, 25));
  await core.appendFastSovereignLayer(out, excluded, proxy, meta, fr_cant_items, "MAG_FR_CANT", ts(1806), ts(1940, 6, 25), 3, "fr_cantons", fr_hist_sids, 0.005);

  // 2. Spain 1833-1978 Historic Regions (ADM1) & Portugal 1835-1976 Historic Provinces (ADM1)
  let es_prov_to_hist = tables.ES_PROV_TO_HISTORIC_KINGDOM || {};
  let it_prov_to_reg = tables.it_prov_to_reg || {};
  let es_prov = mc.loadJsonFeatures("spain_hist/spain_provinces.geojson");
  let es_reg_groups = new Map();
  for (let i = 0; i < es_prov.length; i++) {
    let ft = es_prov[i];
    let p = ft.properties || {};
    let pnm = String(p.cod_prov || p.name || "").padStart(2, "0");
    let reg = es_prov_to_hist[pnm];
    if (reg) {
      let g = await lib.repairGeom(ft.geometry);
      if (g) {
        if (!es_reg_groups.has(reg)) es_reg_groups.set(reg, []);
        es_reg_groups.get(reg).push(g);
      }
    }
  }
  for (let rnm of Array.from(es_reg_groups.keys()).sort()) {
    let ug = await mc.unionGeoms(es_reg_groups.get(rnm));
    if (ug) {
      let iv = { t_start: ts(1833), t_end: ts(1978), geom: ug, name: rnm, endonym: rnm, adm_level: 1, source: sc.cleanSourceString(meta.sources.spain_1812_ar) };
      await mc.resolveAndAppend(out, excluded, mc.slugUid("MAG_ES_HREG", rnm), [iv], proxy, meta);
    }
  }

  let pt_1500 = mc.loadJsonFeatures("scraped_south_ancient/portugal_historic/portugal_provincias_1500_euratlas.geojson");
  await mc.addSingleLayer(
    out, excluded, proxy, meta,
    pt_1500, "MAG_PT_PROV_HIST", ts(1835), ts(1976), 1, "portugal_1500",
    (arg0_ft) => {
      let p = arg0_ft.properties || {};
      let nm = mc.cleanName(p.long_name || p.short_name || "");
      return [nm, nm];
    },
    null, null, null, null, null, true
  );

  // 3. Italy 1861-1970 Compartimenti/Regioni
  let it_src = sc.cleanSourceString(meta.sources.italy_demopast);
  let it_eras = [[1861, 1861, 1871], [1871, 1871, 1901], [1901, 1901, [1920, 11, 12]], [1931, [1920, 11, 12], [1943, 9, 10]], [1951, [1946, 1, 1], 1970]];
  for (let i = 0; i < it_eras.length; i++) {
    let [yr_p, y0, y1] = it_eras[i];
    let t0_it = Array.isArray(y0) ? ts(y0[0], y0[1], y0[2]) : ts(y0);
    let t1_it = Array.isArray(y1) ? ts(y1[0], y1[1], y1[2]) : ts(y1);
    let pfs = mc.loadJsonFeatures(`demopast_italy/province_${yr_p}.geojson`);
    let reg_gs = new Map();
    for (let x = 0; x < pfs.length; x++) {
      let ft = pfs[x];
      let p = ft.properties || {};
      let pnm = mc.cleanName(p.DEN_PROV || p.NAME || "");
      let reg = it_prov_to_reg[pnm];
      if (!reg && pnm.toLowerCase().startsWith("forl")) reg = "Emilia-Romagna";
      if (reg) {
        let g = await lib.repairGeom(ft.geometry);
        if (g) {
          if (!reg_gs.has(reg)) reg_gs.set(reg, []);
          reg_gs.get(reg).push(g);
        }
      }
    }
    for (let reg of Array.from(reg_gs.keys()).sort()) {
      let ug = await mc.unionGeoms(reg_gs.get(reg));
      if (ug) {
        let iv = { t_start: t0_it, t_end: t1_it, geom: ug, name: reg, endonym: reg, adm_level: 1, source: it_src };
        await mc.resolveAndAppend(out, excluded, mc.slugUid(`MAG_IT_COMP${yr_p}`, reg), [iv], proxy, meta);
      }
    }
  }

  // 4. UK Nations (1801-1974), NUTS-1 (1974-1996), NUTS-2 (1996-2026)
  let uk_b = mc.loadJsonFeatures("scraped_nordics_uk/uk_historic_counties_defB_post1844_hct.geojson");
  let wales_names = new Set(["Anglesey", "Brecknockshire", "Caernarfonshire", "Cardiganshire", "Carmarthenshire", "Denbighshire", "Flintshire", "Glamorgan", "Merionethshire", "Monmouthshire", "Montgomeryshire", "Pembrokeshire", "Radnorshire"]);
  let scot_names = new Set([
    "Aberdeenshire", "Angus", "Argyllshire", "Ayrshire", "Banffshire", "Berwickshire", "Buteshire", "Caithness",
    "Clackmannanshire", "Cromartyshire", "Dunbartonshire", "Dumfriesshire", "East Lothian", "Fife", "Forfarshire",
    "Inverness-shire", "Kincardineshire", "Kinross-shire", "Kirkcudbrightshire", "Lanarkshire", "Midlothian",
    "Morayshire", "Nairnshire", "Orkney", "Peeblesshire", "Perthshire", "Renfrewshire", "Ross and Cromarty",
    "Ross-shire", "Roxburghshire", "Selkirkshire", "Shetland", "Stirlingshire", "Sutherland", "West Lothian", "Wigtownshire"
  ]);
  let ni_names = new Set(["Antrim", "Armagh", "County Antrim", "County Armagh", "County Down", "County Fermanagh", "County Londonderry", "County Tyrone", "Derry", "Down", "Fermanagh", "Londonderry", "Tyrone"]);
  let scot_gs = [];
  let wales_gs = [];
  let eng_gs = [];
  let ni_gs = [];
  for (let i = 0; i < uk_b.length; i++) {
    let ft = uk_b[i];
    let cnm = mc.cleanName((ft.properties && ft.properties.NAME) || "");
    let g = await lib.repairGeom(ft.geometry);
    if (!g) continue;
    if (wales_names.has(cnm)) {
      wales_gs.push(g);
    } else if (scot_names.has(cnm)) {
      scot_gs.push(g);
    } else if (ni_names.has(cnm)) {
      ni_gs.push(g);
    } else {
      eng_gs.push(g);
    }
  }
  let uk_src = sc.cleanSourceString(meta.sources.uk_hct);
  let uk_nats = [["England", eng_gs], ["Scotland", scot_gs], ["Wales", wales_gs]];
  for (let i = 0; i < uk_nats.length; i++) {
    let [nm_nat, gs] = uk_nats[i];
    if (gs.length > 0) {
      let iv = { t_start: ts(1801), t_end: ts(1974), geom: await mc.unionGeoms(gs), name: nm_nat, endonym: nm_nat, adm_level: 1, source: uk_src };
      await mc.resolveAndAppend(out, excluded, mc.slugUid("MAG_UK_NAT", nm_nat), [iv], proxy, meta);
    }
  }
  if (ni_gs.length > 0) {
    let iv_ni = { t_start: ts(1921, 5, 3), t_end: ts(1974), geom: await mc.unionGeoms(ni_gs), name: "Northern Ireland", endonym: "Northern Ireland", adm_level: 1, source: uk_src };
    await mc.resolveAndAppend(out, excluded, mc.slugUid("MAG_UK_NAT", "Northern Ireland"), [iv_ni], proxy, meta);
  }

  let n2_feats = mc.loadJsonFeatures("eurostat_nuts2_2021_10m.geojson");
  let uk_n1 = meta.uk_nuts1_regions;
  let uk_n1_gs = new Map();
  let uk_n2_feats = [];
  for (let i = 0; i < n2_feats.length; i++) {
    let ft = n2_feats[i];
    let nid = String((ft.properties && ft.properties.id) || "");
    if (nid.startsWith("UK")) {
      uk_n2_feats.push(ft);
      let k3 = nid.slice(0, 3);
      if (uk_n1[k3]) {
        let g = await lib.repairGeom(ft.geometry);
        if (g) {
          if (!uk_n1_gs.has(k3)) uk_n1_gs.set(k3, []);
          uk_n1_gs.get(k3).push(g);
        }
      }
    }
  }
  for (let k of Array.from(uk_n1_gs.keys()).sort()) {
    let info = uk_n1[k];
    let iv = { t_start: ts(1974), t_end: ts(1996), geom: await mc.unionGeoms(uk_n1_gs.get(k)), name: info.name, endonym: info.endonym, adm_level: 1, source: sc.cleanSourceString(meta.sources.eurostat_nuts) };
    await mc.resolveAndAppend(out, excluded, `MAG_UK_N1_74_${k}`, [iv], proxy, meta);
  }
  await mc.addSingleLayer(
    out, excluded, proxy, meta,
    uk_n2_feats, "MAG_UK_N2", ts(1996), null, 2, "eurostat_nuts",
    (arg0_ft) => {
      let nm = mc.cleanName((arg0_ft.properties && arg0_ft.properties.na) || "");
      return [nm, nm];
    },
    null, null, null, null, null, true
  );

  // 5. Sweden Hundreds & Denmark Parishes
  let se_her = mc.loadJsonFeatures("scraped_nordics_uk/sweden_historic_hundreds_1900_swehist.geojson");
  await mc.addSingleLayer(
    out, excluded, proxy, meta,
    se_her, "MAG_SE_HER", ts(1600), ts(1990), 2, "se_swehist",
    (arg0_ft) => {
      let raw = mc.cleanName((arg0_ft.properties && arg0_ft.properties.name) || "");
      return [raw.replace(" härad", " Hundred").replace(" tingslag", " District"), raw];
    },
    null, null, null, null, null, true
  );
  let dk_par = mc.loadJsonFeatures("scraped_nordics_uk/denmark_historic_parishes_digdag_vedel.geojson");
  let dk_par_items = [];
  for (let i = 0; i < dk_par.length; i++) {
    let sogn = mc.cleanName((dk_par[i].properties && dk_par[i].properties.SOGN) || "");
    if (sogn) {
      let g = await lib.repairGeom(dk_par[i].geometry);
      if (g) dk_par_items.push([g, `${sogn} Parish`, `${sogn} Sogn`, false]);
    }
  }
  let dk_sids = await core.resolveSidsAtPoints(proxy, [[11.8, 55.5], [9.5, 56.1]], ts(1793), ts(2007));
  await core.appendFastSovereignLayer(out, excluded, proxy, meta, dk_par_items, "MAG_DK_PAR", ts(1793), ts(2007), 3, "dk_digdag", dk_sids, 0.006);

  // 6. Finland Laani/Viipuri/Parishes/Seutukunnat/Kunnat
  let fi_6 = mc.loadJsonFeatures("scraped_nordics_uk/finland_historic_6_laani_1997_2009_mml.geojson");
  let fi_lmap = meta.fi_laani_en;
  await mc.addSingleLayer(
    out, excluded, proxy, meta,
    fi_6, "MAG_FI_LAANI17", ts(1917, 12, 6), ts(1998), 1, "fi_mml",
    (arg0_ft) => {
      let k = mc.cleanName((arg0_ft.properties && arg0_ft.properties.laani_fi) || "");
      return fi_lmap[k] ? [fi_lmap[k].name, fi_lmap[k].endonym] : null;
    },
    null, null, null, null, null, true
  );
  let fi_38 = mc.loadJsonFeatures("scraped_nordics_uk/finland_historic_parishes_1938_kotus_with_karelia.geojson");
  let fi_1925 = core.getSovereignSpans(proxy, [6999], ts(1925), ts(1940));
  let fi_6_gs = [];
  for (let i = 0; i < fi_6.length; i++) {
    let g = await lib.repairGeom(fi_6[i].geometry);
    if (g) fi_6_gs.push(g);
  }
  let fi_6_u = await mc.unionGeoms(fi_6_gs);
  if (fi_1925.length > 0 && fi_6_u) {
    let kar_diff = await mc.diffGeom(fi_1925[0][3], fi_6_u);
    if (kar_diff && (await approxKm2(kar_diff)) >= 500.0) {
      let iv_vp = { t_start: ts(1917, 12, 6), t_end: ts(1944, 9, 19), geom: kar_diff, name: "Viipuri Province", endonym: "Viipurin lääni", adm_level: 1, source: sc.cleanSourceString(meta.sources.fi_kotus) };
      await mc.resolveAndAppend(out, excluded, "MAG_FI_VIIPURI", [iv_vp], proxy, meta);
    }
  }
  let fi_38_items = [];
  for (let i = 0; i < fi_38.length; i++) {
    let nm = mc.cleanName((fi_38[i].properties && fi_38[i].properties.NIMI) || "");
    if (nm) {
      let g = await lib.repairGeom(fi_38[i].geometry);
      if (g) fi_38_items.push([g, nm, nm, false]);
    }
  }
  await core.appendFastSovereignLayer(out, excluded, proxy, meta, fi_38_items, "MAG_FI_PAR38", ts(1917, 12, 6), ts(1945), 2, "fi_kotus", [6999], 0.005);

  let fi_06 = mc.loadJsonFeatures("scraped_nordics_uk/finland_municipalities_laani_2006_mml.geojson");
  let seutu_gs = new Map();
  let fi_kun06 = [];
  for (let i = 0; i < fi_06.length; i++) {
    let p = fi_06[i].properties || {};
    let snm = mc.cleanName(p.SEU2005NI || "");
    let knm_raw = mc.cleanName(p.TEXTTK || p.TEXT || "");
    let knm = knm_raw.toLowerCase().replace(/\b\w/g, (arg0_c) => arg0_c.toUpperCase());
    let g = await lib.repairGeom(fi_06[i].geometry);
    if (!g) continue;
    if (snm) {
      if (!seutu_gs.has(snm)) seutu_gs.set(snm, []);
      seutu_gs.get(snm).push(g);
    }
    if (knm) fi_kun06.push([g, knm, knm, false]);
  }
  let fi_seutu_items = [];
  for (let s of Array.from(seutu_gs.keys()).sort()) {
    let ug = await mc.unionGeoms(seutu_gs.get(s));
    if (ug) fi_seutu_items.push([ug, s, s, false]);
  }
  await core.appendFastSovereignLayer(out, excluded, proxy, meta, fi_seutu_items, "MAG_FI_SEUTU", ts(1945), null, 2, "fi_mml", [6999], 0.004);
  await core.appendFastSovereignLayer(out, excluded, proxy, meta, fi_kun06, "MAG_FI_KUN06", ts(1945), ts(1998), 3, "fi_mml", [6999], 0.005);

  // 7. Germany Historical Kreise & HistoGIS Central Europe
  let de_pts = [[10.4, 51.2], [13.4, 52.5], [11.5, 48.1], [7.0, 51.0]];
  let mp_1871 = mc.loadJsonFeatures("scraped_central_de_cz/mpidr_german_empire_1871_districts.geojson");
  let de71_sids = await core.resolveSidsAtPoints(proxy, de_pts, ts(1871), ts(1919));
  let norb_lands = new Set([2000, 3000, 5100, 5200, 5400, 5500, 8000, 9000, 10000, 11000, 12200, 14100, 14150, 14200, 14300, 14350, 14400, 14450, 14600]);
  let de_norb_items = [];
  for (let i = 0; i < mp_1871.length; i++) {
    let p = mp_1871[i].properties || {};
    let nm = mc.cleanName(p.NAME || "").toLowerCase().replace(/\b\w/g, (arg0_c) => arg0_c.toUpperCase());
    if (norb_lands.has(Number(p.LAND || 0)) && nm) {
      let g = await lib.repairGeom(mp_1871[i].geometry);
      if (g) de_norb_items.push([g, nm, nm, false]);
    }
  }
  if (de_norb_items.length > 0) {
    await core.appendFastSovereignLayer(out, excluded, proxy, meta, de_norb_items, "MAG_DE71_NORB_ADM2", ts(1871, 1, 18), ts(1919), 2, "de_mpidr_1871", de71_sids, 0.004);
  }

  let buildDistrictItems = async (arg0_rel, arg1_prop) => {
    let feats = mc.loadJsonFeatures(arg0_rel);
    let items = [];
    for (let i = 0; i < feats.length; i++) {
      let nm = mc.cleanName((feats[i].properties && feats[i].properties[arg1_prop]) || "");
      if (nm) {
        let g = await lib.repairGeom(feats[i].geometry);
        if (g) items.push([g, nm, nm, false]);
      }
    }
    return items;
  };
  let de_cw_sids = await core.resolveSidsAtPoints(proxy, [[9.5, 50.5], [12.5, 52.0]], ts(1949), ts(1990));
  let de_cw_specs = [
    ["de_frg_gdr_1955_kreise_bkg.geojson", 1949, 1968, "DE55_KR"],
    ["de_frg_gdr_1970_kreise_bkg.geojson", 1968, 1978, "DE70_KR"],
    ["de_frg_gdr_1980_kreise_bkg.geojson", 1978, 1988, "DE80_KR"],
    ["de_frg_gdr_1989_kreise.geojson", 1988, 1990, "DE89_KR"]
  ];
  for (let i = 0; i < de_cw_specs.length; i++) {
    let [fn, y0, y1, tag] = de_cw_specs[i];
    let items = await buildDistrictItems(`scraped_central_de_cz/${fn}`, "GEN");
    await core.appendFastSovereignLayer(out, excluded, proxy, meta, items, `MAG_${tag}`, ts(y0), ts(y1), 3, "de_bkg_coldwar", de_cw_sids, 0.004);
  }

  let hg_path = mc.findRawFile("histogis-dump.jsonl");
  let hg_groups = { 224: [], 180: [], 184: [], 213: [] };
  let hg_rl = readline.createInterface({ input: fs.createReadStream(hg_path, { encoding: "utf8" }), crlfDelay: Infinity });
  for await (let line of hg_rl) {
    if (!line.trim()) continue;
    let obj = JSON.parse(line);
    let src_url = String((obj.properties && obj.properties.source) || "");
    for (let num of ["224", "180", "184", "213"]) {
      if (src_url.indexOf(`/${num}/`) !== -1) {
        hg_groups[num].push(obj);
        break;
      }
    }
  }

  let hg_layer_specs = [
    ["224", 1815, 1849, 2, "HG_HU_15"],
    ["180", 1818, 1858, 2, "HG_BAV_LG18"],
    ["184", 1858, 1871, 2, "HG_BAV_LG58"]
  ];
  for (let i = 0; i < hg_layer_specs.length; i++) {
    let [sid_m, y0, y1, adm_l, tag] = hg_layer_specs[i];
    let feats = hg_groups[sid_m] || [];
    if (feats.length > 0) {
      await mc.addSingleLayer(
        out, excluded, proxy, meta,
        feats, `MAG_${tag}`, ts(y0), ts(y1), adm_l, "histogis_central",
        (arg0_ft) => {
          let nm = mc.cleanName((arg0_ft.properties && arg0_ft.properties.name) || "");
          return [nm, nm];
        },
        null, null, null, null, null, true
      );
    }
  }

  // 8. Austria-Hungary & Czechoslovakia ADM2/ADM3 + CZ Okresy
  let ah_sids = await core.resolveSidsAtPoints(proxy, [[19.0, 47.5], [16.0, 45.8], [15.0, 48.5]], ts(1867), ts(1918));
  let cis_lands = new Set([
    "BOEHMEN", "MAEHREN", "SCHLESIEN", "NIEDEROESTERREICH", "OBEROESTERREICH",
    "STEIERMARK", "TIROL", "KAERNTEN", "KRAIN", "SALZBURG", "BUKOWINA",
    "DALMATIEN", "GALIZIEN", "ISTRIEN", "GOERZ & GRADISCA", "VORARLBERG"
  ]);
  let mp_ah = mc.loadJsonFeatures("scraped_central_de_cz/mpidr_austria_hungary_1910_districts.geojson");
  let cis_ger_items = [];
  let cis_bez_gs = new Map();
  let cis_bez_nm = {};
  for (let i = 0; i < mp_ah.length; i++) {
    let ft = mp_ah[i];
    let pr = ft.properties || {};
    let ld_ah = mc.cleanName(pr.LAND || "").toUpperCase();
    if (!cis_lands.has(ld_ah)) continue;
    let nm_ah = mc.cleanName(pr.NAME || "");
    if (!nm_ah) continue;
    let g_ah = await lib.repairGeom(ft.geometry);
    if (!g_ah) continue;
    cis_ger_items.push([g_ah, nm_ah, nm_ah, false]);
    let key_bz = `${ld_ah}\u0000${pr.REGION || ""}\u0000${pr.DISTRICT || ""}`;
    if (!cis_bez_gs.has(key_bz)) cis_bez_gs.set(key_bz, []);
    cis_bez_gs.get(key_bz).push(g_ah);
    if (!cis_bez_nm[key_bz]) cis_bez_nm[key_bz] = nm_ah.split("/")[0].trim();
  }
  if (cis_ger_items.length > 0) {
    await core.appendFastSovereignLayer(out, excluded, proxy, meta, cis_ger_items, "MAG_AH_CIS_GER", ts(1867), ts(1918, 10, 31), 3, "histogis_central", ah_sids, 0.004);
  }
  let ah_213_gs = [];
  for (let i = 0; i < (hg_groups["213"] || []).length; i++) {
    if (hg_groups["213"][i].geometry) {
      let g = await lib.repairGeom(hg_groups["213"][i].geometry);
      if (g) ah_213_gs.push(g);
    }
  }
  let ah_213_u = ah_213_gs.length > 0 ? await mc.unionGeoms(ah_213_gs) : null;
  let cis_fill_items = [];
  for (let key_bz of Array.from(cis_bez_gs.keys()).sort()) {
    let ubz = await mc.unionGeoms(cis_bez_gs.get(key_bz));
    if (!ubz) continue;
    let rem_bz = ah_213_u ? await mc.diffGeom(ubz, ah_213_u) : ubz;
    if (rem_bz && (await approxKm2(rem_bz)) >= 35.0) {
      let nm_bz = cis_bez_nm[key_bz];
      cis_fill_items.push([rem_bz, `${nm_bz} District`, `Bezirk ${nm_bz}`, false]);
    }
  }
  if (cis_fill_items.length > 0) {
    await core.appendFastSovereignLayer(out, excluded, proxy, meta, cis_fill_items, "MAG_AH_CIS_BEZ_FILL", ts(1867), ts(1918, 10, 31), 2, "histogis_central", ah_sids, 0.004);
  }

  let hu10_items = await buildDistrictItems("scraped_balkans_ottoman/gista_hungary_1910_jarasok_districts_wgs84.geojson", "JarasNev");
  await core.appendFastSovereignLayer(out, excluded, proxy, meta, hu10_items, "MAG_AH_JARAS", ts(1867), ts(1920), 3, "ah_hungary_1910", ah_sids, 0.004);

  let gista_hr = mc.loadJsonFeatures("scraped_balkans_ottoman/gista_croatia_slavonia_1910_districts_wgs84.geojson");
  let hr10_items = [];
  for (let i = 0; i < gista_hr.length; i++) {
    let p = gista_hr[i].properties || {};
    let nm = mc.cleanName(p.JarasNev || "");
    if (nm) {
      let g = await lib.repairGeom(gista_hr[i].geometry);
      if (g) hr10_items.push([g, nm, mc.cleanName(p.Jarasnev_H || p.JarasNev || ""), false]);
    }
  }
  await core.appendFastSovereignLayer(out, excluded, proxy, meta, hr10_items, "MAG_AH_KOTAR", ts(1867), ts(1920), 3, "ah_hungary_1910", ah_sids, 0.004);

  let csr_sids = await core.resolveSidsAtPoints(proxy, [[14.4, 50.1], [17.1, 48.1]], ts(1918), ts(1949));
  let cz21_items = await buildDistrictItems("scraped_central_de_cz/cz_1921_soudni_okresy.geojson", "NAZEV");
  await core.appendFastSovereignLayer(out, excluded, proxy, meta, cz21_items, "MAG_CZ_SOUD21", ts(1918), ts(1931), 3, "cz_hgis", csr_sids, 0.004);
  let cz30_items = await buildDistrictItems("scraped_central_de_cz/cz_1930_soudni_okresy.geojson", "NAZEV");
  await core.appendFastSovereignLayer(out, excluded, proxy, meta, cz30_items, "MAG_CZ_SOUD30_PRE", ts(1931), ts(1938, 10, 10), 3, "cz_hgis", csr_sids, 0.004);
  let sk46_gs = [];
  for (let f_sk of mc.loadJsonFeatures("scraped_central_de_cz/csr_1949_1960_sr_kraje_1949_1960_simpl2000.geojson")) {
    let g_sk = await lib.repairGeom(f_sk.geometry);
    if (g_sk) sk46_gs.push(g_sk);
  }
  let sk46_u = sk46_gs.length > 0 ? await mc.unionGeoms(sk46_gs) : null;
  let cz38_pol = await iwc.getBasePolityUnion(proxy, 7036, ts(1938, 11, 15));
  let cz30_rump = cz30_items.map((arg0_r) => arg0_r.slice());
  if (cz38_pol) {
    let cz38_bm_env = sk46_u ? await iwc.strictDiffGeom(cz38_pol, sk46_u) : cz38_pol;
    if (cz38_bm_env) await iwb.fillEnvelopeHoles(cz30_rump, cz38_bm_env, 0.15);
  }
  await iwc.emitDefactoClippedSlice(
    out, excluded, proxy, meta, cz30_rump, "MAG_CZ_SOUD30_RUMP38",
    ts(1938, 10, 10), ts(1939, 3, 15), 3, sc.cleanSourceString(meta.sources.cz_hgis),
    [7036], 0.002, 1.0
  );
  let cz30_post = cz30_items.map((arg0_r) => arg0_r.slice());
  let cz46_pol = await iwc.getBasePolityUnion(proxy, 7036, ts(1946, 7, 1));
  let cz_bm_env = (cz46_pol && sk46_u) ? await iwc.strictDiffGeom(cz46_pol, sk46_u) : cz46_pol;
  await iwb.fillEnvelopeHoles(cz30_post, cz_bm_env, 0.15);
  await core.appendFastSovereignLayer(out, excluded, proxy, meta, cz30_post, "MAG_CZ_SOUD30_POST", ts(1945, 5, 11), ts(1949), 3, "cz_hgis", csr_sids, 0.004);

  let cz91_k = mc.loadJsonFeatures("scraped_central_de_cz/cz_1991_kraje.geojson");
  await mc.addSingleLayer(
    out, excluded, proxy, meta,
    cz91_k, "MAG_CZ_KRAJ93", ts(1993), ts(2000), 1, "cz_hgis",
    (arg0_ft) => {
      let nm = mc.cleanName((arg0_ft.properties && arg0_ft.properties.NAZEV) || "");
      return [nm, nm];
    },
    null, null, null, null, null, true
  );
  let cz91_items = await buildDistrictItems("scraped_central_de_cz/cz_1991_okresy.geojson", "NAZEV");
  await core.appendFastSovereignLayer(out, excluded, proxy, meta, cz91_items, "MAG_CZ_OKR93", ts(1993), null, 2, "cz_hgis", [7683], 0.003);

  let cz50_o = mc.loadJsonFeatures("scraped_central_de_cz/cz_1950_okresy.geojson");
  let cz50_items = [];
  for (let i = 0; i < cz50_o.length; i++) {
    let nm = mc.cleanName((cz50_o[i].properties && cz50_o[i].properties.NAZEV) || "");
    if (nm) {
      let g = await lib.repairGeom(cz50_o[i].geometry);
      if (g) cz50_items.push([g, `${nm} District`, `Okres ${nm}`, false]);
    }
  }
  if (cz50_items.length > 0) {
    await core.appendFastSovereignLayer(out, excluded, proxy, meta, cz50_items, "MAG_CZ_OKR50", ts(1949, 2, 1), ts(1960, 4, 11), 2, "cz_hgis", [7036], 0.004);
  }
  let sr_k = mc.loadJsonFeatures("scraped_central_de_cz/csr_1960_1990_sr_kraje_1960_1990.geojson");
  await mc.addSingleLayer(
    out, excluded, proxy, meta,
    sr_k, "MAG_SK_KRAJ93", ts(1993), ts(1996), 1, "cz_hgis",
    (arg0_ft) => {
      let nm = mc.cleanName((arg0_ft.properties && arg0_ft.properties.naz_kraj) || "");
      return [nm, nm];
    },
    null, null, null, null, null, true
  );

  // 9. Poland 16c Parishes & PRL 1975 Communes
  let pl_par = mc.loadJsonFeatures("scraped_plc_baltics/ihpan_ahp_16c_parishes.geojson");
  if (pl_par.length > 0) {
    let pk = Object.keys(pl_par[0].properties || {}).find((arg0_k) => {
      let kl = arg0_k.toLowerCase();
      return kl.indexOf("par") !== -1 || kl.indexOf("naz") !== -1 || kl.indexOf("name") !== -1;
    });
    if (pk) {
      let pl_par_items = await buildDistrictItems("scraped_plc_baltics/ihpan_ahp_16c_parishes.geojson", pk);
      let plc_sids = await core.resolveSidsAtPoints(proxy, [[19.9, 50.06], [21.0, 52.23]], ts(1500), ts(1795));
      await core.appendFastSovereignLayer(out, excluded, proxy, meta, pl_par_items, "MAG_PL16_PAR", ts(1500), ts(1795), 3, "ihpan_medieval_plc", plc_sids, 0.006);
    }
  }
  let pl75_items = await buildDistrictItems("scraped_plc_baltics/ihpan_prl_1975_communes.geojson", "JPT_NAZWA_");
  await core.appendFastSovereignLayer(out, excluded, proxy, meta, pl75_items, "MAG_PL75_GM", ts(1975), ts(1999), 2, "ihpan_prl", [7332, 7631], 0.005);

  // 10. Romania Plasi & Benelux historical municipalities
  let ro_pl = mc.loadJsonFeatures("scraped_balkans_ottoman/rohgis_rohgis_plasi_1929_1933_wgs84.geojson");
  let ro_pl_items = [];
  for (let i = 0; i < ro_pl.length; i++) {
    let nm = mc.cleanName((ro_pl[i].properties && ro_pl[i].properties.Nume) || "");
    if (nm) {
      let g = await lib.repairGeom(ro_pl[i].geometry);
      if (g) ro_pl_items.push([g, `${nm} Plasa`, `Plasa ${nm}`, false]);
    }
  }
  await core.appendFastSovereignLayer(out, excluded, proxy, meta, ro_pl_items, "MAG_RO_PLASA", ts(1919), ts(1940, 6, 28), 2, "ro_rohgis", [6650], 0.004);

  let nl_sids = await core.resolveSidsAtPoints(proxy, [[4.9, 52.37]], ts(1830), ts(2000));
  let nl80_items = await buildDistrictItems("scraped_fr_benelux/nl_1880_municipalities_nlgis.geojson", "name");
  await core.appendFastSovereignLayer(out, excluded, proxy, meta, nl80_items, "MAG_NL_MUN80", ts(1830), ts(1970), 2, "nl_nlgis", nl_sids, 0.005);
  let nl85_items = await buildDistrictItems("scraped_fr_benelux/nl_1985_municipalities_nlgis.geojson", "name");
  await core.appendFastSovereignLayer(out, excluded, proxy, meta, nl85_items, "MAG_NL_MUN85", ts(1970), ts(2000), 3, "nl_nlgis", nl_sids, 0.005);

  let lu_sids = await core.resolveSidsAtPoints(proxy, [[6.13, 49.61]], ts(1945), ts(2006));
  let lu_items = await buildDistrictItems("scraped_fr_benelux/lu_1979_2005_communes_act.geojson", "COMMUNE");
  await core.appendFastSovereignLayer(out, excluded, proxy, meta, lu_items, "MAG_LU_COM", ts(1945), ts(2006), 3, "lu_act", lu_sids, 0.004);
}

module.exports = {
  extractAncientAndMedievalGaps: extractAncientAndMedievalGaps,
  extractHistoricalGapsAndAdm3: extractHistoricalGapsAndAdm3
};
