"use strict";

/**
 * MAGNETIC section 10 sub-extractor for the 42 NSDAP Gaue and Reichsgaue (1933-1945).
 * @module magnetic/mag_iw_nazi_gaue
 */

let adm_core = require("./mag_adm23_core");
let lib = require("../region_extractor_lib");
let mc = require("./mag_common");
let iwb = require("./mag_iw_bridges");
let iwc = require("./mag_iw_common");

let GeosFramework = lib.GeosFramework;
let approxKm2 = lib.approxKm2;
let cleanName = mc.cleanName;
let cleanSimpleGeom = mc.cleanSimpleGeom;
let clipGeom = mc.clipGeom;
let diffGeom = iwc.strictDiffGeom;
let emitDefactoClippedSlice = iwc.emitDefactoClippedSlice;
let findGeojson = mc.findGeojson;
let loadGeojsonFeatures = mc.loadGeojsonFeatures;
let sc = lib.sc;
let ts = lib.ts;
let unionGeoms = mc.unionGeoms;

let ESSEN_KREISE = new Set(["KLEVE", "GELDERN", "MORS", "REES", "DUISBURG", "ESSEN"]);
let GAU_ORDER = [
  "Berlin", "Hamburg", "Vienna", "Essen", "Düsseldorf", "Cologne-Aachen", "Moselland",
  "Westmark", "Baden", "Weser-Ems", "Westphalia-North", "Westphalia-South",
  "East Hanover", "South Hanover-Brunswick", "Schleswig-Holstein", "Mecklenburg",
  "Pomerania", "Brandenburg", "Magdeburg-Anhalt", "Halle-Merseburg", "Thuringia",
  "Kurhessen", "Hesse-Nassau", "Saxony", "Württemberg-Hohenzollern", "Swabia",
  "Munich-Upper Bavaria", "Franconia", "Main-Franconia", "Bayreuth", "Silesia",
  "Lower Silesia", "Upper Silesia", "East Prussia", "Sudetenland",
  "Danzig-West Prussia", "Wartheland", "Salzburg", "Upper Danube", "Lower Danube",
  "Styria", "Carinthia"
];


/**
 * Builds the historical 15 October 1938 Greater Vienna (Groß-Wien) polygon from Austrian LAU municipalities.
 * @alias magnetic.mag_iw_nazi_gaue.buildGrossWienGeom
 * @returns {Promise<Object|null>}
 */
async function buildGrossWienGeom () {
  //Declare local instance variables.
  let gw_ids = new Set([
    "90001",
    "30802", "30819", "30821", "30822", "30834", "30849", "31235",
    "30729", "30730", "30731", "30732", "30733", "30734", "30735", "30736",
    "30737", "30738", "30739", "30740", "30741",
    "31949", "31950", "31951", "31952", "31953", "31954",
    "32144", "31201", "31214"
  ]);
  let gs = [];
  let lau_at = await adm_core.loadLauRows("LAU_RG_01M_2021_4326.gpkg", "LAU_RG_01M_2021_4326", ["AT"]);
  let rows = lau_at.AT || [];

  for (let i = 0; i < rows.length; i++) {
    let lid = String(rows[i][0] || "");
    if (gw_ids.has(lid) || lid.startsWith("317")) gs.push(rows[i][2]);
  }

  //Return statement
  return gs.length > 0 ? await unionGeoms(gs) : null;
}


/**
 * Splits annexed 1941-1945 CdZ Slovenia (`Ostmark 1941 - Ostmark 1939`) into Upper Carniola (Carinthia) and Lower Styria (Styria) using 1910 Gerichtsbezirke, closing internal/border holes inside 6607.
 * @alias magnetic.mag_iw_nazi_gaue.buildSloveniaCdzSplit
 * @param {Object|null} arg0_ostm41
 * @param {Object|null} arg1_ostm39
 * @param {Object} [arg2_proxy]
 * @returns {Promise<Object>}
 */
async function buildSloveniaCdzSplit (arg0_ostm41, arg1_ostm39, arg2_proxy) {
  //Convert from parameters
  let ostm39 = arg1_ostm39;
  let ostm41 = arg0_ostm41;
  let proxy = arg2_proxy;

  //Declare local instance variables.
  let di = loadGeojsonFeatures(findGeojson("mpidr_austria_hungary_1910_districts.geojson"));
  let oberkrain_gb = new Set([
    "Kronau/Kranjska Gora", "Radmannsdorf/Radovljica", "Bischoflack/skofja Loka",
    "Krainburg/Kranj", "Neumarktl/Trszic", "Stein/Kamnik", "Egg/Brdo (ceplje )",
    "Laibach Umgebung/Ljublja"
  ]);
  let ok_gs = [];

  for (let i = 0; i < di.length; i++) {
    let ft = di[i];
    let p = ft.properties || {};
    let ld = String(p.LAND || "");
    let nm = String(p.NAME || "");
    if (ld === "KAERNTEN" || (ld === "KRAIN" && oberkrain_gb.has(nm))) {
      let g = await cleanSimpleGeom(ft.geometry);
      if (g) ok_gs.push(g);
    }
  }

  let ok_mask = await unionGeoms(ok_gs);
  let svn_raw = (ostm41 && ostm39) ? await diffGeom(ostm41, ostm39) : null;
  let uc = (svn_raw && ok_mask) ? await clipGeom(svn_raw, ok_mask) : null;
  let ls = (svn_raw && uc) ? await diffGeom(svn_raw, uc) : svn_raw;

  if (proxy && svn_raw) {
    let p6607_u = await unionGeoms([
      await iwc.getBasePolityUnion(proxy, 6607, ts(1942, 6, 1)),
      await iwc.getBasePolityUnion(proxy, 6607, ts(1944, 6, 1))
    ].filter(Boolean));
    if (p6607_u) {
      let comps = mc.splitPolygons(p6607_u);
      let env_parts = [];
      for (let i = 0; i < comps.length; i++) {
        if (await GeosFramework.intersects(comps[i], svn_raw)) env_parts.push(comps[i]);
      }
      let svn_env = env_parts.length > 0 ? await unionGeoms(env_parts) : null;
      if (svn_env) {
        let cdz_tups = [];
        if (uc) cdz_tups.push([uc, "uc", "uc", false, "uc"]);
        if (ls) cdz_tups.push([ls, "ls", "ls", false, "ls"]);
        await iwb.fillEnvelopeHoles(cdz_tups, svn_env, 0.30, 8000.0);
        for (let i = 0; i < cdz_tups.length; i++) {
          if (cdz_tups[i][4] === "uc") uc = cdz_tups[i][0];
          else ls = cdz_tups[i][0];
        }
      }
    }
  }
  let svn_full_cdz = await unionGeoms([uc, ls].filter(Boolean)) || svn_raw;

  //Return statement
  return { ls: ls, svn_full_cdz: svn_full_cdz, uc: uc };
}


/**
 * Indexes OHM DE1 cleaned geometries by trimmed feature name while preserving declaration order.
 * @alias magnetic.mag_iw_nazi_gaue.indexOhmFeatures
 * @param {Array<Object>} arg0_ohm_de1
 * @returns {Promise<Map<string, Array<Object>>>}
 */
async function indexOhmFeatures (arg0_ohm_de1) {
  //Convert from parameters
  let ohm_de1 = arg0_ohm_de1 || [];

  //Declare local instance variables.
  let by_name = new Map();

  for (let i = 0; i < ohm_de1.length; i++) {
    let ft = ohm_de1[i];
    let p = ft.properties || {};
    let nm = cleanName(p.name || "");
    if (!nm || !ft.geometry) continue;
    let g = await cleanSimpleGeom(ft.geometry);
    if (!g) continue;
    if (!by_name.has(nm)) by_name.set(nm, []);
    by_name.get(nm).push({
      geom: g,
      raw_ed: String(p.end_date || "").trim(),
      raw_sd: String(p.start_date || "").trim()
    });
  }

  //Return statement
  return by_name;
}


/**
 * Picks the first cleaned OHM DE1 geometry matching `arg1_name` and optional `start_date` prefix.
 * @alias magnetic.mag_iw_nazi_gaue.pickOhmGeom
 * @param {Map<string, Array<Object>>} arg0_by_name
 * @param {string} arg1_name
 * @param {string} [arg2_sd_prefix=""]
 * @returns {Object|null}
 */
function pickOhmGeom (arg0_by_name, arg1_name, arg2_sd_prefix) {
  //Convert from parameters
  let by_name = arg0_by_name;
  let name = arg1_name;
  let sd_prefix = String(arg2_sd_prefix || "");

  //Declare local instance variables.
  let list = by_name.get(name) || [];

  for (let i = 0; i < list.length; i++) {
    if (!sd_prefix || list[i].raw_sd.startsWith(sd_prefix)) {
      //Return statement
      return list[i].geom;
    }
  }

  //Return statement
  return list.length > 0 ? list[0].geom : null;
}


/**
 * Partitions a parent province polygon cleanly using an ordered list of `[key, cutter_geom, buf_deg]` rules.
 * @alias magnetic.mag_iw_nazi_gaue.partitionProvinceByCutters
 * @param {Object|null} arg0_prov_geom
 * @param {Array<Array>} arg1_cutters
 * @returns {Promise<Object>}
 */
async function partitionProvinceByCutters (arg0_prov_geom, arg1_cutters) {
  //Convert from parameters
  let cutters = arg1_cutters || [];
  let rem = arg0_prov_geom;

  //Declare local instance variables.
  let parts = {};

  if (!rem || cutters.length === 0) {
    //Return statement
    return parts;
  }

  for (let i = 0; i < cutters.length - 1; i++) {
    let [key, cgeom, buf_deg] = cutters[i];
    if (!cgeom || !rem) continue;
    let others = [];
    for (let x = 0; x < cutters.length; x++) {
      if (x !== i && cutters[x][1]) others.push(cutters[x][1]);
    }
    let other_u = others.length > 0 ? await unionGeoms(others) : null;
    let cbuf = await GeosFramework.buffer(cgeom, buf_deg || 0.08);
    let ext = (cbuf && other_u) ? await diffGeom(cbuf, other_u) : (cbuf || cgeom);
    let part = ext ? await clipGeom(ext, rem) : null;
    if (part && (await approxKm2(part)) >= 2.0) {
      parts[key] = part;
      rem = await diffGeom(rem, part);
    }
  }

  let last_key = cutters[cutters.length - 1][0];
  if (rem && (await approxKm2(rem)) >= 2.0) parts[last_key] = rem;

  //Return statement
  return parts;
}


/**
 * Enforces strict zero internal overlap and polity-bounded hole filling across all Gau slices on every atomic temporal interval `[t0, t1)`.
 * @alias magnetic.mag_iw_nazi_gaue.enforceDisjointGaueByEra
 * @param {Array<Object>} arg0_items
 * @param {Object} [arg1_proxy]
 * @returns {Promise<Array<Object>>}
 */
async function enforceDisjointGaueByEra (arg0_items, arg1_proxy) {
  //Convert from parameters
  let proxy = arg1_proxy;
  let raw_items = arg0_items || [];

  //Declare local instance variables.
  let bp_set = new Set();
  let order_idx = new Map();
  let resolved_by_key = new Map();
  let result = [];

  for (let i = 0; i < GAU_ORDER.length; i++) order_idx.set(GAU_ORDER[i], i);
  for (let i = 0; i < raw_items.length; i++) {
    let it = raw_items[i];
    if (!it.geom || it.t_end <= it.t_start) continue;
    bp_set.add(Number(it.t_start));
    bp_set.add(Number(it.t_end));
  }
  let bps = Array.from(bp_set).sort((a, b) => a - b);

  for (let i = 0; i < bps.length - 1; i++) {
    let t0 = bps[i];
    let t1 = bps[i + 1];
    if (t1 <= t0) continue;
    let active = [];
    for (let x = 0; x < raw_items.length; x++) {
      let it = raw_items[x];
      if (Number(it.t_start) <= t0 && Number(it.t_end) >= t1) active.push(it);
    }
    active.sort((a, b) => {
      let oa = order_idx.has(a.group_key) ? order_idx.get(a.group_key) : 999;
      let ob = order_idx.has(b.group_key) ? order_idx.get(b.group_key) : 999;
      if (oa !== ob) return oa - ob;
      return String(a.group_key).localeCompare(String(b.group_key));
    });

    let era_placed = [];
    let seen_u = null;
    for (let x = 0; x < active.length; x++) {
      let it = active[x];
      let g_rem = seen_u ? await diffGeom(it.geom, seen_u) : it.geom;
      if (!g_rem || (await approxKm2(g_rem)) < 8.0) continue;
      seen_u = seen_u ? await unionGeoms([seen_u, g_rem]) : g_rem;
      era_placed.push({ geom: g_rem, item: it });
    }
    if (proxy && era_placed.length > 0) {
      let sample_ts = [Math.floor((t0 + t1)/2)];
      if ((t1 - t0) > 15*1440) sample_ts.push(t0 + 1440, t1 - 1440);
      let env_parts = [];
      for (let st of sample_ts) {
        let pg = await iwc.getBasePolityUnion(proxy, 7200, st);
        if (pg) env_parts.push(pg);
      }
      let era_env = env_parts.length > 0 ? await unionGeoms(env_parts) : null;
      if (era_env) {
        let era_tups = era_placed.map((arg0_ep) => [arg0_ep.geom, arg0_ep.item.name, arg0_ep.item.endonym, false]);
        await iwb.fillEnvelopeHoles(era_tups, era_env, 0.30, 8000.0);
        for (let x = 0; x < era_placed.length; x++) era_placed[x].geom = era_tups[x][0];
      }
    }
    for (let x = 0; x < era_placed.length; x++) {
      let g_rem = era_placed[x].geom;
      let it = era_placed[x].item;
      let k = it.group_key;
      if (!resolved_by_key.has(k)) resolved_by_key.set(k, []);
      let arr = resolved_by_key.get(k);
      let prev = arr.length > 0 ? arr[arr.length - 1] : null;
      if (prev && prev.t_end === t0 && prev.name === it.name && prev.endonym === it.endonym &&
          (prev.geom === g_rem || (await GeosFramework.equalsExact(prev.geom, g_rem, 1e-4)))) {
        prev.t_end = t1;
      } else {
        arr.push({
          geom: g_rem,
          name: it.name,
          endonym: it.endonym,
          t_start: t0,
          t_end: t1,
          group_key: k
        });
      }
    }
  }

  for (let arr of resolved_by_key.values()) {
    for (let i = 0; i < arr.length; i++) result.push(arr[i]);
  }

  //Return statement
  return result;
}


/**
 * Builds cleaned HGIS RB/Kreis cutter geometries needed to decompose Prussian Provinces and Bavaria into Gaue.
 * @alias magnetic.mag_iw_nazi_gaue.buildGauCutters
 * @param {Array<Object>} arg0_de1914
 * @param {Array<Object>} arg1_mpidr
 * @returns {Promise<Object>}
 */
async function buildGauCutters (arg0_de1914, arg1_mpidr) {
  //Convert from parameters
  let de_1914 = arg0_de1914 || [];
  let mp_1871 = arg1_mpidr || [];

  //Declare local instance variables.
  let duess_gs = [];
  let essen_gs = [];
  let rb14 = {};

  for (let i = 0; i < de_1914.length; i++) {
    let p = de_1914[i].properties || {};
    let rnm = cleanName(p.REG_NAME || "");
    if (!rnm || !de_1914[i].geometry) continue;
    let g = await cleanSimpleGeom(de_1914[i].geometry);
    if (g) rb14[rnm] = g;
  }

  for (let i = 0; i < mp_1871.length; i++) {
    let p = mp_1871[i].properties || {};
    if (String(p.RB || "") !== "DUS" || !mp_1871[i].geometry) continue;
    let g = await cleanSimpleGeom(mp_1871[i].geometry);
    if (!g) continue;
    let nm_up = String(p.NAME || "").trim().toUpperCase();
    if (ESSEN_KREISE.has(nm_up)) essen_gs.push(g);
    else duess_gs.push(g);
  }

  let cut = {
    aur_osn: await unionGeoms([rb14["Aurich"], rb14["Osnabrück"]].filter(Boolean)),
    birk: rb14["Fürstentum Birkenfeld"] || null,
    duess: await unionGeoms(duess_gs),
    essen: await unionGeoms(essen_gs),
    hann_hil: await unionGeoms([rb14["Hannover"], rb14["Hildesheim"]].filter(Boolean)),
    ka: await unionGeoms([rb14["Köln"], rb14["Aachen"]].filter(Boolean)),
    lueb_old: rb14["Fürstentum Lübeck"] || null,
    lun_sta: await unionGeoms([rb14["Lüneburg"], rb14["Stade"]].filter(Boolean)),
    mfrk: rb14["Unterfranken und Aschaffenburg"] || null,
    minden_muenster: await unionGeoms([rb14["Münster"], rb14["Minden"]].filter(Boolean)),
    mittelfrk: rb14["Mittelfranken"] || null,
    oberbay: rb14["Oberbayern"] || null,
    schwaben: rb14["Schwaben und Neuburg"] || null,
    westf_s: rb14["Arnsberg"] || null
  };

  //Return statement
  return cut;
}


/**
 * Emits all 42 NSDAP Gaue / Reichsgaue (1933-1945) on `state_id=7200` and strict CdZ continuations on `6607`.
 * @alias magnetic.mag_iw_nazi_gaue.emitNaziGaueAdm1
 * @param {Array<Object>} arg0_out
 * @param {Array<Object>} arg1_excluded
 * @param {Object} arg2_proxy
 * @param {Object} arg3_meta
 * @param {Object} arg4_ctx
 * @returns {Promise<void>}
 */
async function emitNaziGaueAdm1 (arg0_out, arg1_excluded, arg2_proxy, arg3_meta, arg4_ctx) {
  //Convert from parameters
  let ctx = arg4_ctx || {};
  let excluded = arg1_excluded;
  let meta = arg3_meta;
  let out = arg0_out;
  let proxy = arg2_proxy;

  //Declare local instance variables.
  let at_l_map = ctx.at_l_map || {};
  let at_n2_by_id = ctx.at_n2_by_id || {};
  let by_nm = await indexOhmFeatures(ctx.ohm_de1);
  let cut = await buildGauCutters(ctx.de_1914, ctx.mp_1871);
  let gau_src = sc.cleanSourceString([meta.sources.ohm_adm_boundaries, meta.sources.de_empire_1871, meta.sources.eurostat_lau, meta.sources.ah_crownlands]);
  let items = [];
  let ohm_src = sc.cleanSourceString(meta.sources.ohm_adm_boundaries);

  let t_nazi = ts(1933, 1, 30);
  let t_saar = ts(1935, 3, 1);
  let t_gh = ts(1937, 4, 1);
  let t_anschl = ts(1938, 3, 12);
  let t_at_gau = ts(1938, 5, 24);
  let t_grenz = ts(1938, 10, 1);
  let t_munich = ts(1938, 10, 10);
  let t_memel = ts(1939, 3, 22);
  let t_ostm = ts(1939, 5, 1);
  let t_danzig = ts(1939, 9, 2);
  let t_pl_ann = ts(1939, 9, 28);
  let t_warthe_rn = ts(1940, 1, 29);
  let t_kurm_rn = ts(1940, 1, 31);
  let t_west = ts(1940, 5, 18);
  let t_fr_arm = ts(1940, 6, 25);
  let t_als_cdz = ts(1940, 8, 2);
  let t_wm_rn = ts(1940, 12, 7);
  let t_mos_rn = ts(1941, 1, 24);
  let t_sil_sp = ts(1941, 1, 27);
  let t_yu_cdz = ts(1941, 4, 14);
  let t_bayr_rn = ts(1942, 6, 6);
  let t_end = ts(1945, 5, 23);

  let pushGau = (arg0_key, arg1_en, arg2_endo, arg3_t0, arg4_t1, arg5_geom) => {
    if (!arg5_geom || arg4_t1 <= arg3_t0) return;
    items.push({
      geom: arg5_geom,
      name: arg1_en,
      endonym: arg2_endo,
      t_start: arg3_t0,
      t_end: arg4_t1,
      group_key: arg0_key
    });
  };

  //Resolve base OHM DE1 polygons
  let baden_g = pickOhmGeom(by_nm, "Baden", "1918");
  let gau_be_g = pickOhmGeom(by_nm, "Gau Baden-Elsaß", "1941");
  let gau_wm_g = pickOhmGeom(by_nm, "Gau Westmark", "1940");
  let saar_g = pickOhmGeom(by_nm, "Saarland", "1938");
  let loth_g = pickOhmGeom(by_nm, "CdZ-Gebiet Lothringen", "1940");
  let lux_g = pickOhmGeom(by_nm, "CdZ-Gebiet Luxemburg", "1940");
  let saar_loth_u = await unionGeoms([saar_g, loth_g].filter(Boolean));
  let pfalz_g = (gau_wm_g && saar_loth_u) ? await diffGeom(gau_wm_g, saar_loth_u) : null;
  let saarpfalz_g = (gau_wm_g && loth_g) ? await diffGeom(gau_wm_g, loth_g) : gau_wm_g;

  let bayern_33_raw = pickOhmGeom(by_nm, "Bayern", "1920-07-01");
  let bayern_39_raw = pickOhmGeom(by_nm, "Bayern", "1939-05-01");
  let bayern_33_g = (bayern_33_raw && pfalz_g) ? await diffGeom(bayern_33_raw, pfalz_g) : bayern_33_raw;
  let bayern_39_g = (bayern_39_raw && pfalz_g) ? await diffGeom(bayern_39_raw, pfalz_g) : bayern_39_raw;
  let berlin_g = pickOhmGeom(by_nm, "Berlin", "1920");

  // 1-5: Bavaria (5 Gaue)
  let bay_cuts = [
    ["mob", cut.oberbay, 0.05],
    ["schw", cut.schwaben, 0.05],
    ["frk", cut.mittelfrk, 0.05],
    ["mfrk", cut.mfrk, 0.05],
    ["bayr", null, 0.05]
  ];
  let b33_parts = await partitionProvinceByCutters(bayern_33_g, bay_cuts);
  let b39_parts = await partitionProvinceByCutters(bayern_39_g || bayern_33_g, bay_cuts);
  let bay_specs = [
    ["mob", "Munich-Upper Bavaria", "Gau Munich-Upper Bavaria", "Gau München-Oberbayern"],
    ["schw", "Swabia", "Gau Swabia", "Gau Schwaben"],
    ["frk", "Franconia", "Gau Franconia", "Gau Franken"],
    ["mfrk", "Main-Franconia", "Gau Main-Franconia", "Gau Mainfranken"]
  ];
  for (let [bk, gkey, en, endo] of bay_specs) {
    pushGau(gkey, en, endo, t_nazi, t_munich, b33_parts[bk]);
    pushGau(gkey, en, endo, t_munich, t_end, b39_parts[bk] || b33_parts[bk]);
  }
  pushGau("Bayreuth", "Gau Bavarian Eastern March", "Gau Bayerische Ostmark", t_nazi, t_munich, b33_parts.bayr);
  pushGau("Bayreuth", "Gau Bavarian Eastern March", "Gau Bayerische Ostmark", t_munich, t_bayr_rn, b39_parts.bayr || b33_parts.bayr);
  pushGau("Bayreuth", "Gau Bayreuth", "Gau Bayreuth", t_bayr_rn, t_end, b39_parts.bayr || b33_parts.bayr);

  // 6-9: Rhine Province + Birkenfeld + Luxembourg (4 Gaue)
  let rh_32 = pickOhmGeom(by_nm, "Rheinprovinz", "1932-09-30");
  let rh_37 = pickOhmGeom(by_nm, "Rheinprovinz", "1937-04-01");
  let rh_40 = pickOhmGeom(by_nm, "Rheinprovinz", "1940-06-01") || rh_37;
  let rh_cuts = [
    ["essen", cut.essen, 0.05],
    ["duess", cut.duess, 0.05],
    ["ka", cut.ka, 0.16],
    ["mosel", null, 0.05]
  ];
  let r32 = await partitionProvinceByCutters(rh_32, rh_cuts);
  let r37 = await partitionProvinceByCutters(rh_37, rh_cuts);
  let r40 = await partitionProvinceByCutters(rh_40, rh_cuts);
  for (let [rk, gkey, en, endo] of [
    ["essen", "Essen", "Gau Essen", "Gau Essen"],
    ["duess", "Düsseldorf", "Gau Düsseldorf", "Gau Düsseldorf"],
    ["ka", "Cologne-Aachen", "Gau Cologne-Aachen", "Gau Köln-Aachen"]
  ]) {
    pushGau(gkey, en, endo, t_nazi, t_gh, r32[rk]);
    pushGau(gkey, en, endo, t_gh, t_west, r37[rk]);
    pushGau(gkey, en, endo, t_west, t_end, r40[rk]);
  }
  let mos_33 = await unionGeoms([r32.mosel, cut.birk].filter(Boolean));
  let mos_40_lux = await unionGeoms([r40.mosel, lux_g].filter(Boolean));
  pushGau("Moselland", "Gau Koblenz-Trier", "Gau Koblenz-Trier", t_nazi, t_gh, mos_33);
  pushGau("Moselland", "Gau Koblenz-Trier", "Gau Koblenz-Trier", t_gh, t_west, r37.mosel);
  pushGau("Moselland", "Gau Koblenz-Trier", "Gau Koblenz-Trier", t_west, t_mos_rn, mos_40_lux || r40.mosel);
  pushGau("Moselland", "Gau Moselland", "Gau Moselland", t_mos_rn, ts(1944, 9, 10), mos_40_lux || r40.mosel);
  pushGau("Moselland", "Gau Moselland", "Gau Moselland", ts(1944, 9, 10), t_end, r40.mosel);

  // 10-11: Westphalia + Lippe + Schaumburg-Lippe (2 Gaue)
  let westf_g = pickOhmGeom(by_nm, "Westfalen", "1866");
  let lippe_g = pickOhmGeom(by_nm, "Freistaat Lippe", "1918");
  let sch_lippe_g = pickOhmGeom(by_nm, "Schaumburg-Lippe", "1918");
  let wf_parts = await partitionProvinceByCutters(westf_g, [["wn", cut.minden_muenster, 0.05], ["ws", cut.westf_s, 0.05]]);
  let wn_g = await unionGeoms([wf_parts.wn, lippe_g, sch_lippe_g].filter(Boolean));
  pushGau("Westphalia-North", "Gau Westphalia-North", "Gau Westfalen-Nord", t_nazi, t_end, wn_g);
  pushGau("Westphalia-South", "Gau Westphalia-South", "Gau Westfalen-Süd", t_nazi, t_end, wf_parts.ws);

  // 12-14: Hanover + Oldenburg + Bremen + Brunswick (3 Gaue)
  let hann_32 = pickOhmGeom(by_nm, "Hannover", "1932-10-01");
  let hann_37 = pickOhmGeom(by_nm, "Hannover", "1937-04-01");
  let hann_41 = pickOhmGeom(by_nm, "Hannover", "1941-06-25") || hann_37;
  let braun_33 = pickOhmGeom(by_nm, "Braunschweig", "1918-11-10");
  let braun_41 = pickOhmGeom(by_nm, "Braunschweig", "1941-06-25") || braun_33;
  let old_33 = pickOhmGeom(by_nm, "Oldenburg", "1918-11-11");
  let old_37 = pickOhmGeom(by_nm, "Oldenburg", "1937-04-01") || old_33;
  let bremen_g = pickOhmGeom(by_nm, "Bremen", "1867-07-01");
  let h_cuts = [["we", cut.aur_osn, 0.06], ["oh", cut.lun_sta, 0.06], ["shb", cut.hann_hil, 0.06]];
  let h32 = await partitionProvinceByCutters(hann_32, h_cuts);
  let h37 = await partitionProvinceByCutters(hann_37, h_cuts);
  let h41 = await partitionProvinceByCutters(hann_41, h_cuts);
  let old_main_33 = (old_33 && cut.lueb_old) ? await diffGeom(old_33, cut.lueb_old) : old_33;
  pushGau("Weser-Ems", "Gau Weser-Ems", "Gau Weser-Ems", t_nazi, t_gh, await unionGeoms([h32.we, old_main_33, bremen_g].filter(Boolean)));
  pushGau("Weser-Ems", "Gau Weser-Ems", "Gau Weser-Ems", t_gh, ts(1941, 6, 25), await unionGeoms([h37.we, old_37, bremen_g].filter(Boolean)));
  pushGau("Weser-Ems", "Gau Weser-Ems", "Gau Weser-Ems", ts(1941, 6, 25), t_end, await unionGeoms([h41.we, old_37, bremen_g].filter(Boolean)));
  pushGau("East Hanover", "Gau East Hanover", "Gau Ost-Hannover", t_nazi, t_gh, h32.oh);
  pushGau("East Hanover", "Gau East Hanover", "Gau Ost-Hannover", t_gh, ts(1941, 6, 25), h37.oh);
  pushGau("East Hanover", "Gau East Hanover", "Gau Ost-Hannover", ts(1941, 6, 25), t_end, h41.oh);
  pushGau("South Hanover-Brunswick", "Gau South Hanover-Brunswick", "Gau Südhannover-Braunschweig", t_nazi, t_gh, await unionGeoms([h32.shb, braun_33].filter(Boolean)));
  pushGau("South Hanover-Brunswick", "Gau South Hanover-Brunswick", "Gau Südhannover-Braunschweig", t_gh, ts(1941, 6, 25), await unionGeoms([h37.shb, braun_33].filter(Boolean)));
  pushGau("South Hanover-Brunswick", "Gau South Hanover-Brunswick", "Gau Südhannover-Braunschweig", ts(1941, 6, 25), t_end, await unionGeoms([h41.shb, braun_41].filter(Boolean)));

  // 15-31: Central, North, Southwest, East Altreich Gaue
  let sh_33 = await unionGeoms([pickOhmGeom(by_nm, "Provinz Schleswig-Holstein", "1920-06-15"), pickOhmGeom(by_nm, "Freie und Hansestadt Lübeck", "1890"), cut.lueb_old].filter(Boolean));
  let sh_37 = pickOhmGeom(by_nm, "Provinz Schleswig-Holstein", "1937-04-01") || sh_33;
  pushGau("Schleswig-Holstein", "Gau Schleswig-Holstein", "Gau Schleswig-Holstein", t_nazi, t_gh, sh_33);
  pushGau("Schleswig-Holstein", "Gau Schleswig-Holstein", "Gau Schleswig-Holstein", t_gh, t_end, sh_37);
  pushGau("Hamburg", "Gau Hamburg", "Gau Hamburg", t_nazi, t_gh, pickOhmGeom(by_nm, "Freie und Hansestadt Hamburg", "1867"));
  pushGau("Hamburg", "Gau Hamburg", "Gau Hamburg", t_gh, t_end, pickOhmGeom(by_nm, "Hamburg", "1937-04-01"));
  pushGau("Mecklenburg", "Gau Mecklenburg", "Gau Mecklenburg", t_nazi, t_gh, pickOhmGeom(by_nm, "Land Mecklenburg", "1934"));
  pushGau("Mecklenburg", "Gau Mecklenburg", "Gau Mecklenburg", t_gh, t_end, pickOhmGeom(by_nm, "Land Mecklenburg", "1937-04-01"));

  pushGau("Pomerania", "Gau Pomerania", "Gau Pommern", t_nazi, t_gh, pickOhmGeom(by_nm, "Provinz Pommern", "1920-01-10"));
  pushGau("Pomerania", "Gau Pomerania", "Gau Pommern", t_gh, t_grenz, pickOhmGeom(by_nm, "Provinz Pommern", "1937-04-01"));
  pushGau("Pomerania", "Gau Pomerania", "Gau Pommern", t_grenz, t_end, pickOhmGeom(by_nm, "Provinz Pommern", "1938-10-01"));

  let br_33 = await unionGeoms([pickOhmGeom(by_nm, "Provinz Brandenburg", "1924"), pickOhmGeom(by_nm, "Grenzmark Posen-Westpreußen", "1922")].filter(Boolean));
  let br_39 = pickOhmGeom(by_nm, "Mark Brandenburg", "1939-04-01") || pickOhmGeom(by_nm, "Provinz Brandenburg", "1938-10-01");
  pushGau("Brandenburg", "Gau Kurmark", "Gau Kurmark", t_nazi, t_grenz, br_33);
  pushGau("Brandenburg", "Gau Kurmark", "Gau Kurmark", t_grenz, t_kurm_rn, br_39);
  pushGau("Brandenburg", "Gau March of Brandenburg", "Gau Mark Brandenburg", t_kurm_rn, t_end, br_39);
  pushGau("Berlin", "Gau Berlin", "Gau Berlin", t_nazi, t_end, berlin_g);

  let magd_g = await unionGeoms([pickOhmGeom(by_nm, "Provinz Magdeburg", "1944"), pickOhmGeom(by_nm, "Freistaat Anhalt", "1942")].filter(Boolean));
  pushGau("Magdeburg-Anhalt", "Gau Magdeburg-Anhalt", "Gau Magdeburg-Anhalt", t_nazi, t_end, magd_g);
  pushGau("Halle-Merseburg", "Gau Halle-Merseburg", "Gau Halle-Merseburg", t_nazi, t_end, pickOhmGeom(by_nm, "Provinz Halle-Merseburg", "1944"));
  pushGau("Thuringia", "Gau Thuringia", "Gau Thüringen", t_nazi, t_end, pickOhmGeom(by_nm, "Thüringen", "1944"));
  pushGau("Kurhessen", "Gau Kurhessen", "Gau Kurhessen", t_nazi, t_end, pickOhmGeom(by_nm, "Kurhessen", "1944"));
  pushGau("Hesse-Nassau", "Gau Hesse-Nassau", "Gau Hessen-Nassau", t_nazi, t_end, await unionGeoms([pickOhmGeom(by_nm, "Hessen", "1932"), pickOhmGeom(by_nm, "Nassau", "1944")].filter(Boolean)));
  pushGau("Saxony", "Gau Saxony", "Gau Sachsen", t_nazi, t_end, pickOhmGeom(by_nm, "Freistaat Sachsen", "1928"));
  pushGau("Württemberg-Hohenzollern", "Gau Württemberg-Hohenzollern", "Gau Württemberg-Hohenzollern", t_nazi, t_end, await unionGeoms([pickOhmGeom(by_nm, "Württemberg", "1918"), pickOhmGeom(by_nm, "Hohenzollerische Lande", "1928")].filter(Boolean)));

  pushGau("Baden", "Gau Baden", "Gau Baden", t_nazi, t_fr_arm, baden_g);
  pushGau("Baden", "Gau Baden", "Gau Baden", t_fr_arm, t_als_cdz, gau_be_g || baden_g);
  pushGau("Baden", "Gau Baden-Elsaß", "Gau Baden-Elsaß", t_als_cdz, t_end, gau_be_g || baden_g);
  pushGau("Westmark", "Gau Palatinate", "Gau Rheinpfalz", t_nazi, t_saar, pfalz_g);
  pushGau("Westmark", "Gau Saarpfalz", "Gau Saarpfalz", t_saar, t_fr_arm, saarpfalz_g);
  pushGau("Westmark", "Gau Saarpfalz", "Gau Saarpfalz", t_fr_arm, t_wm_rn, gau_wm_g || saarpfalz_g);
  pushGau("Westmark", "Gau Westmark", "Gau Westmark", t_wm_rn, t_end, gau_wm_g || saarpfalz_g);

  let cz_slez_gs = [];
  for (let ft_cz of loadGeojsonFeatures(findGeojson("cz_1921_zeme.geojson"))) {
    if (cleanName((ft_cz.properties || {}).NAZEV || "") === "Slezsko" && ft_cz.geometry) {
      let gz = await cleanSimpleGeom(ft_cz.geometry);
      if (gz) cz_slez_gs.push(gz);
    }
  }
  let cz_slez_u = await unionGeoms(cz_slez_gs);
  let sil_33 = await unionGeoms([pickOhmGeom(by_nm, "Provinz Niederschlesien", "1920"), pickOhmGeom(by_nm, "Provinz Oberschlesien", "1922")].filter(Boolean));
  let sil_38 = pickOhmGeom(by_nm, "Provinz Schlesien", "1938-10-01") || pickOhmGeom(by_nm, "Provinz Schlesien", "1938-04-01");
  let sil_39_raw = pickOhmGeom(by_nm, "Provinz Schlesien", "1939-10-08") || sil_38;
  let sil_39 = await unionGeoms([sil_39_raw, cz_slez_u].filter(Boolean)) || sil_39_raw;
  let osil_41_raw = pickOhmGeom(by_nm, "Provinz Oberschlesien", "1941-01-27");
  let osil_41 = await unionGeoms([osil_41_raw, cz_slez_u].filter(Boolean)) || osil_41_raw;
  pushGau("Silesia", "Gau Silesia", "Gau Schlesien", t_nazi, ts(1938, 4, 1), sil_33);
  pushGau("Silesia", "Gau Silesia", "Gau Schlesien", ts(1938, 4, 1), t_pl_ann, sil_38);
  pushGau("Silesia", "Gau Silesia", "Gau Schlesien", t_pl_ann, t_sil_sp, sil_39);
  pushGau("Lower Silesia", "Gau Lower Silesia", "Gau Niederschlesien", t_sil_sp, t_end, pickOhmGeom(by_nm, "Provinz Niederschlesien", "1941-01-27"));
  pushGau("Upper Silesia", "Gau Upper Silesia", "Gau Oberschlesien", t_sil_sp, t_end, osil_41);

  pushGau("East Prussia", "Gau East Prussia", "Gau Ostpreußen", t_nazi, t_memel, pickOhmGeom(by_nm, "Provinz Ostpreußen", "1922-07-01"));
  pushGau("East Prussia", "Gau East Prussia", "Gau Ostpreußen", t_memel, t_pl_ann, pickOhmGeom(by_nm, "Provinz Ostpreußen", "1939-03-22"));
  pushGau("East Prussia", "Gau East Prussia", "Gau Ostpreußen", t_pl_ann, t_end, pickOhmGeom(by_nm, "Provinz Ostpreußen", "1939-11-20"));

  // 32-34: Reichsgaue Sudetenland, Danzig-Westpreussen, Wartheland
  let sudeten_g = pickOhmGeom(by_nm, "Reichsgau Sudetenland", "1939");
  pushGau("Sudetenland", "Gau Sudetenland", "Gau Sudetenland", t_munich, t_ostm, sudeten_g);
  pushGau("Sudetenland", "Reichsgau Sudetenland", "Reichsgau Sudetenland", t_ostm, t_end, sudeten_g);
  pushGau("Danzig-West Prussia", "Reichsgau Danzig-West Prussia", "Reichsgau Danzig-Westpreußen", t_danzig, t_end, pickOhmGeom(by_nm, "Reichsgau Danzig-Westpreußen", "1939"));
  pushGau("Wartheland", "Reichsgau Posen", "Reichsgau Posen", t_pl_ann, t_warthe_rn, pickOhmGeom(by_nm, "Reichsgau Posen", "1939"));
  pushGau("Wartheland", "Reichsgau Wartheland", "Reichsgau Wartheland", t_warthe_rn, t_end, pickOhmGeom(by_nm, "Reichsgau Wartheland", "1940"));

  // 35-42: 7 Ostmark / Alpen- und Donau-Reichsgaue + brief 10-week Anschluss (1938-03-12..1938-05-24)
  let at_names = new Set(["Vorarlberg", "Tirol", "Salzburg", "Kärnten", "Steiermark", "Oberösterreich", "Niederösterreich", "Burgenland"]);
  for (let i = 0; i < (ctx.ohm_occ || []).length; i++) {
    let ft = ctx.ohm_occ[i];
    let nm = cleanName((ft.properties || {}).name || "");
    if (!at_names.has(nm) || !ft.geometry) continue;
    let g = await cleanSimpleGeom(ft.geometry);
    if (!g) continue;
    let info = at_l_map[nm] || { name: nm, endonym: nm };
    pushGau(`AT38_${nm}`, info.name, info.endonym, t_anschl, t_at_gau, g);
  }
  if (at_n2_by_id.AT13) pushGau("AT38_Wien", "Vienna", "Wien", t_anschl, t_at_gau, at_n2_by_id.AT13[1]);

  let rg_od = pickOhmGeom(by_nm, "Reichsgau Oberdonau", "1939");
  let rg_sb = pickOhmGeom(by_nm, "Reichsgau Salzburg", "1939");
  let rg_tv = pickOhmGeom(by_nm, "Reichsgau Tirol-Vorarlberg", "1939");
  let rg_st39 = pickOhmGeom(by_nm, "Reichsgau Steiermark", "1939");
  let rg_st41 = pickOhmGeom(by_nm, "Reichsgau Steiermark", "1941") || rg_st39;
  let rg_kt39 = pickOhmGeom(by_nm, "Reichsgau Kärnten", "1939");
  let rg_kt41 = pickOhmGeom(by_nm, "Reichsgau Kärnten", "1941") || rg_kt39;
  let ostm_39 = pickOhmGeom(by_nm, "Ostmark", "1939");
  let ostm_41 = pickOhmGeom(by_nm, "Ostmark", "1941");
  let other5_u = await unionGeoms([rg_od, rg_sb, rg_tv, rg_st39, rg_kt39].filter(Boolean));
  let rest_ost = (ostm_39 && other5_u) ? await diffGeom(ostm_39, other5_u) : null;
  let svn_split = await buildSloveniaCdzSplit(ostm_41, ostm_39, proxy);
  if (svn_split.uc) rg_kt41 = await unionGeoms([rg_kt41, svn_split.uc].filter(Boolean));
  if (svn_split.ls) rg_st41 = await unionGeoms([rg_st41, svn_split.ls].filter(Boolean));
  let gw_raw = await buildGrossWienGeom();
  let wien_g = null;
  let ndon_g = rest_ost;
  if (rest_ost && gw_raw) {
    wien_g = await clipGeom(rest_ost, gw_raw);
    if (wien_g && (await approxKm2(wien_g)) >= 100.0) ndon_g = await diffGeom(rest_ost, wien_g);
  } else if (gw_raw) {
    wien_g = gw_raw;
  }
  for (let [gkey, en_38, end_38, en_39, end_39, g39, g41] of [
    ["Vienna", "Gau Vienna", "Gau Wien", "Reichsgau Vienna", "Reichsgau Wien", wien_g, wien_g],
    ["Lower Danube", "Gau Lower Danube", "Gau Niederdonau", "Reichsgau Lower Danube", "Reichsgau Niederdonau", ndon_g, ndon_g],
    ["Upper Danube", "Gau Upper Danube", "Gau Oberdonau", "Reichsgau Upper Danube", "Reichsgau Oberdonau", rg_od, rg_od],
    ["Salzburg", "Gau Salzburg", "Gau Salzburg", "Reichsgau Salzburg", "Reichsgau Salzburg", rg_sb, rg_sb],
    ["Tyrol-Vorarlberg", "Gau Tyrol-Vorarlberg", "Gau Tirol-Vorarlberg", "Reichsgau Tyrol-Vorarlberg", "Reichsgau Tirol-Vorarlberg", rg_tv, rg_tv],
    ["Styria", "Gau Styria", "Gau Steiermark", "Reichsgau Styria", "Reichsgau Steiermark", rg_st39, rg_st41],
    ["Carinthia", "Gau Carinthia", "Gau Kärnten", "Reichsgau Carinthia", "Reichsgau Kärnten", rg_kt39, rg_kt41]
  ]) {
    pushGau(gkey, en_38, end_38, t_at_gau, t_ostm, g39);
    if (g41 && g41 !== g39) {
      pushGau(gkey, en_39, end_39, t_ostm, t_yu_cdz, g39);
      pushGau(gkey, en_39, end_39, t_yu_cdz, t_end, g41);
    } else {
      pushGau(gkey, en_39, end_39, t_ostm, t_end, g39);
    }
  }

  let clean_gaue = await enforceDisjointGaueByEra(items, proxy);
  await emitDefactoClippedSlice(out, excluded, proxy, meta, clean_gaue, "MAG_DE_GAU", t_nazi, t_end, 1, gau_src, [7200], 0.002, 12.0);

  //Strict 6607 CdZ continuations (Luxembourg 1940-42, Lower Styria & Upper Carniola 1941-45)
  let cdz6607_items = [];
  if (lux_g) {
    cdz6607_items.push({ geom: lux_g, name: "Gau Koblenz-Trier", endonym: "Gau Koblenz-Trier", t_start: ts(1940, 5, 10), t_end: t_mos_rn, group_key: "LU_MOS_6607" });
    cdz6607_items.push({ geom: lux_g, name: "Gau Moselland", endonym: "Gau Moselland", t_start: t_mos_rn, t_end: ts(1942, 8, 30), group_key: "LU_MOS_6607" });
  }
  let svn_full_cdz = svn_split.svn_full_cdz;
  if (svn_split.uc && (await approxKm2(svn_split.uc)) >= 50.0) {
    cdz6607_items.push({ geom: svn_split.uc, name: "Reichsgau Carinthia", endonym: "Reichsgau Kärnten", t_start: t_yu_cdz, t_end: ts(1945, 5, 8), group_key: "UC_CDZ_6607" });
  }
  if (svn_split.ls && (await approxKm2(svn_split.ls)) >= 50.0) {
    cdz6607_items.push({ geom: svn_split.ls, name: "Reichsgau Styria", endonym: "Reichsgau Steiermark", t_start: t_yu_cdz, t_end: ts(1945, 5, 8), group_key: "LS_CDZ_6607" });
  }
  if (cdz6607_items.length > 0 && (lux_g || svn_full_cdz)) {
    let mask_6607 = await unionGeoms([lux_g, svn_full_cdz].filter(Boolean));
    await emitDefactoClippedSlice(out, excluded, proxy, meta, cdz6607_items, "MAG_DE_GAU_CDZ6607", ts(1940, 5, 10), ts(1945, 5, 8), 1, ohm_src, [6607], 0.002, 10.0, { 6607: mask_6607 });
  }
}

module.exports = {
  buildGauCutters: buildGauCutters,
  buildGrossWienGeom: buildGrossWienGeom,
  buildSloveniaCdzSplit: buildSloveniaCdzSplit,
  emitNaziGaueAdm1: emitNaziGaueAdm1,
  enforceDisjointGaueByEra: enforceDisjointGaueByEra,
  indexOhmFeatures: indexOhmFeatures,
  partitionProvinceByCutters: partitionProvinceByCutters,
  pickOhmGeom: pickOhmGeom
};

