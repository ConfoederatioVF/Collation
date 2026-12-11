"use strict";

/**
 * Province-envelope Germany ADM2 extractor (1919-1945): Rhineland, Unified Laender, Prussian RBs, Reichsgaue, & CdZ.
 * @module magnetic/mag_iw_de_adm2
 */

let lib = require("../region_extractor_lib");
let mc = require("./mag_common");
let iwc = require("./mag_iw_common");
let iwb = require("./mag_iw_bridges");
let nazi_gaue = require("./mag_iw_nazi_gaue");

let GeosFramework = lib.GeosFramework;
let approxKm2 = lib.approxKm2;
let cleanName = mc.cleanName;
let cleanSimpleGeom = mc.cleanSimpleGeom;
let clipGeom = mc.clipGeom;
let diffGeom = iwc.strictDiffGeom;
let emitDefactoClippedSlice = iwc.emitDefactoClippedSlice;
let loadGeojsonFeatures = mc.loadGeojsonFeatures;
let parseOhmTs = iwc.parseOhmTs;
let repairGeom = lib.repairGeom;
let sc = lib.sc;
let ts = lib.ts;
let unionGeoms = mc.unionGeoms;

let ADM2_PRIORITY_ORDER = [
  "Berlin", "Hamburg", "Bremen", "Lübeck", "Free City of Danzig", "Saarland", "Vienna",
  "Sigmaringen", "Schaumburg-Lippe", "Lippe", "Waldeck", "Anhalt", "Brunswick", "Oldenburg",
  "Thuringia", "Saxony", "Württemberg", "Hesse", "Luxembourg", "Alsace", "Lorraine",
  "Aachen", "Düsseldorf", "Köln", "Koblenz", "Trier",
  "Münster", "Minden", "Arnsberg",
  "Aurich", "Osnabrück", "Stade", "Lüneburg", "Hannover", "Hildesheim",
  "Kassel", "Wiesbaden", "Erfurt", "Merseburg", "Magdeburg",
  "Schleswig", "Mecklenburg", "Potsdam", "Frankfurt", "Stettin", "Stralsund", "Köslin", "Schneidemühl",
  "Königsberg", "Gumbinnen", "Allenstein", "Zichenau", "West Prussia", "Danzig", "Marienwerder", "Bromberg",
  "Posen", "Hohensalza", "Kalisch", "Litzmannstadt", "Liegnitz", "Breslau", "Oppeln", "Kattowitz",
  "Pfalz", "Oberbayern", "Niederbayern", "Oberpfalz", "Niederbayern-Oberpfalz", "Oberfranken",
  "Mittelfranken", "Oberfranken-Mittelfranken", "Unterfranken", "Schwaben",
  "Freiburg", "Karlsruhe", "Konstanz", "Mannheim",
  "Eger", "Aussig", "Troppau",
  "Upper Danube", "Lower Danube", "Salzburg", "Tyrol-Vorarlberg", "Carinthia", "Styria"
];

let EGER_OKRESY = new Set([
  "Aš", "Cheb", "Kraslice", "Falknov nad Ohří", "Tachov", "Mariánské Lázně",
  "Nejdek", "Loket", "Domažlice", "Horšovský Týn", "Planá", "Teplá",
  "Karlovy Vary", "Jáchymov", "Stříbro", "Přísečnice", "Žlutice", "Kralovice",
  "Kadaň", "Podbořany", "Žatec"
]);

let AUSSIG_OKRESY = new Set([
  "Chomutov", "Most", "Duchcov", "Teplice-Šanov", "Ústí nad Labem", "Litoměřice",
  "Děčín", "Šluknov", "Rumburk", "Dubá", "Varnsdorf", "Česká Lípa",
  "Německé Jablonné", "Mnichovo Hradiště", "Turnov", "Liberec", "Frýdlant",
  "Jablonec nad Nisou", "Semily", "Jilemnice", "Vrchlabí", "Dvůr Králové nad Labem",
  "Trutnov", "Broumov", "Nové Město nad Metují"
]);

let SKIP_OHM_DE2 = new Set([
  "Regierungsbezirk Düsseldorf", "Regierungsbezirk Trier", "Regierungsbezirk Pfalz",
  "Regierungsbezirk Hannover", "Regierungsbezirk Hildesheim", "Regierungsbezirk Lüneburg",
  "Regierungsbezirk Stade", "Regierungsbezirk Aurich", "Regierungsbezirk Osnabrück",
  "Provinz Oberhessen", "Kreishauptmannschaft Chemnitz", "Kreishauptmannschaft Zwickau",
  "Regierungsbezirk Chemnitz/Erzgebirge", "Regierungsbezirk Zwickau-Südwestsachsen",
  "Landeskommissärbezirk Freiburg", "Landeskommissärbezirk Karlsruhe",
  "Landeskommissärbezirk Konstanz", "Landeskommissärbezirk Mannheim"
]);


/**
 * Builds cleaned timeline slices for one OHM DE1 feature name within `[t_start_iw, t_ve)`.
 * @alias magnetic.mag_iw_de_adm2.collectOhmProvinceTimeline
 * @param {Map<string, Array<Object>>} arg0_by_nm
 * @param {string} arg1_name
 * @param {number} arg2_t0
 * @param {number} arg3_t1
 * @param {Set<string>} [arg4_skip_sd]
 * @returns {Array<Object>}
 */
function collectOhmProvinceTimeline (arg0_by_nm, arg1_name, arg2_t0, arg3_t1, arg4_skip_sd) {
  //Convert from parameters
  let by_nm = arg0_by_nm;
  let name = arg1_name;
  let skip_sd = arg4_skip_sd || new Set();
  let t0 = arg2_t0;
  let t1 = arg3_t1;

  //Declare local instance variables.
  let out = [];
  let raw = by_nm.get(name) || [];

  for (let i = 0; i < raw.length; i++) {
    let cur = raw[i];
    if (skip_sd.has(cur.raw_sd)) continue;
    let sd = Math.max(t0, parseOhmTs(cur.raw_sd, ts(1900)));
    let ed = Math.min(t1, parseOhmTs(cur.raw_ed, t1, true));
    if (ed >= ts(1945, 3, 1)) ed = t1;
    if (ed <= sd) continue;
    out.push({ geom: cur.geom, raw_ed: cur.raw_ed, raw_sd: cur.raw_sd, sd: sd, ed: ed });
  }
  out.sort((a, b) => a.sd - b.sd);
  for (let i = 1; i < out.length; i++) {
    let prev = out[i - 1];
    let cur = out[i];
    if (cur.sd < prev.ed) {
      if (cur.sd > prev.sd) prev.ed = cur.sd;
      else cur.sd = prev.ed;
    }
    if (cur.sd > prev.ed && (cur.sd - prev.ed) < 95*1440) prev.ed = cur.sd;
  }

  //Return statement
  return out.filter((arg0_x) => arg0_x.ed > arg0_x.sd);
}


/**
 * Enforces strict zero internal overlap and polity-bounded hole filling across atomic German ADM2 eras.
 * @alias magnetic.mag_iw_de_adm2.enforceDisjointDeAdm2ByEra
 * @param {Array<Object>} arg0_items
 * @param {Object} [arg1_proxy]
 * @returns {Promise<Array<Object>>}
 */
async function enforceDisjointDeAdm2ByEra (arg0_items, arg1_proxy) {
  //Convert from parameters
  let proxy = arg1_proxy;
  let raw_items = arg0_items || [];

  //Declare local instance variables.
  let bp_set = new Set();
  let order_idx = new Map();
  let resolved_by_key = new Map();
  let result = [];

  for (let i = 0; i < ADM2_PRIORITY_ORDER.length; i++) order_idx.set(ADM2_PRIORITY_ORDER[i], i);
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
      let pa = a.rank_key || a.group_key;
      let pb = b.rank_key || b.group_key;
      let oa = order_idx.has(pa) ? order_idx.get(pa) : 999;
      let ob = order_idx.has(pb) ? order_idx.get(pb) : 999;
      if (oa !== ob) return oa - ob;
      return String(a.group_key).localeCompare(String(b.group_key));
    });

    let era_tuples = [];
    let era_meta = [];
    let seen_u = null;
    for (let x = 0; x < active.length; x++) {
      let it = active[x];
      let g_rem = seen_u ? await diffGeom(it.geom, seen_u) : it.geom;
      if (!g_rem || (await approxKm2(g_rem)) < 8.0) continue;
      seen_u = seen_u ? await unionGeoms([seen_u, g_rem]) : g_rem;
      era_tuples.push([g_rem, it.name, it.endonym, false]);
      era_meta.push(it);
    }

    if (proxy && era_tuples.length > 0) {
      let era_sids = [7049, 7200, 7100, 7122, 7097, 7071];
      if (t0 < ts(1930, 7, 1)) era_sids.push(3709, 4934, 5490, 6973, 7139);
      let sample_ts = [Math.floor((t0 + t1)/2)];
      if ((t1 - t0) > 15*1440) sample_ts.push(t0 + 1440, t1 - 1440);
      let env_parts = [];
      for (let sid of era_sids) {
        for (let st of sample_ts) {
          let pg = await iwc.getBasePolityUnion(proxy, sid, st);
          if (pg) env_parts.push(pg);
        }
      }
      let era_env = env_parts.length > 0 ? await unionGeoms(env_parts) : null;
      if (era_env) await iwb.fillEnvelopeHoles(era_tuples, era_env, 0.25, 8000.0);
    }

    for (let x = 0; x < era_tuples.length; x++) {
      let g_rem = era_tuples[x][0];
      let it = era_meta[x];
      let k = `${it.group_key}\u0000${it.name}\u0000${it.endonym}`;
      if (!resolved_by_key.has(k)) resolved_by_key.set(k, []);
      let arr = resolved_by_key.get(k);
      let prev = arr.length > 0 ? arr[arr.length - 1] : null;
      if (prev && prev.t_end === t0 &&
          (prev.geom === g_rem || (await GeosFramework.equalsExact(prev.geom, g_rem, 1e-4)))) {
        prev.t_end = t1;
      } else {
        arr.push({
          geom: g_rem,
          name: it.name,
          endonym: it.endonym,
          t_start: t0,
          t_end: t1,
          group_key: it.group_key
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
 * Builds cleaned cutter dictionaries from DE 1914, BKG 1955, MPIDR Eupen-Malmedy, and OHM DE2 Baden.
 * @alias magnetic.mag_iw_de_adm2.buildAdm2CutterMaps
 * @param {Object} arg0_ctx
 * @returns {Promise<Object>}
 */
async function buildAdm2CutterMaps (arg0_ctx) {
  //Convert from parameters
  let ctx = arg0_ctx || {};

  //Declare local instance variables.
  let baden_rbs = {};
  let bkg_map = {};
  let de14_map = {};
  let eupen_gs = [];

  for (let i = 0; i < (ctx.de_1914 || []).length; i++) {
    let f = ctx.de_1914[i];
    let rnm = cleanName((f.properties || {}).REG_NAME || "");
    if (!rnm || !f.geometry) continue;
    let g = await cleanSimpleGeom(f.geometry);
    if (g) de14_map[rnm] = g;
  }

  let bkg_lists = {};
  for (let i = 0; i < (ctx.bkg55 || []).length; i++) {
    let f = ctx.bkg55[i];
    let p = f.properties || {};
    if (String(p.STG || "") !== "DEU" || !f.geometry) continue;
    let v3 = String(p.VGHID3_REGBEZ || "");
    if (!v3 || v3.startsWith("-")) continue;
    let g = await repairGeom(f.geometry);
    if (g) {
      if (!bkg_lists[v3]) bkg_lists[v3] = [];
      bkg_lists[v3].push(g);
    }
  }
  for (let [k, gs] of Object.entries(bkg_lists)) bkg_map[k] = await unionGeoms(gs);

  for (let i = 0; i < (ctx.mp_1871 || []).length; i++) {
    let f = ctx.mp_1871[i];
    let knm = cleanName((f.properties || {}).NAME || "").toUpperCase();
    if (knm === "EUPEN" || knm === "MALMEDY") {
      let g = await cleanSimpleGeom(f.geometry);
      if (g) eupen_gs.push(g);
    }
  }

  for (let i = 0; i < (ctx.ohm_de2 || []).length; i++) {
    let f = ctx.ohm_de2[i];
    let nm = cleanName((f.properties || {}).name || "");
    if (!nm.startsWith("Landeskommissärbezirk ") || !f.geometry) continue;
    let g = await cleanSimpleGeom(f.geometry);
    if (g) baden_rbs[nm] = g;
  }

  //Return statement
  return {
    baden_rbs: baden_rbs,
    bkg: bkg_map,
    de14: de14_map,
    eupen_u: eupen_gs.length > 0 ? await unionGeoms(eupen_gs) : null
  };
}


/**
 * Emits all 1919-1945 Germany, Reichsgaue, and CdZ ADM2 divisions with province-envelope integrity.
 * @alias magnetic.mag_iw_de_adm2.emitGermanyIwAdm2
 * @param {Array<Object>} arg0_out
 * @param {Array<Object>} arg1_excluded
 * @param {Object} arg2_proxy
 * @param {Object} arg3_meta
 * @param {Object} arg4_ctx
 * @returns {Promise<void>}
 */
async function emitGermanyIwAdm2 (arg0_out, arg1_excluded, arg2_proxy, arg3_meta, arg4_ctx) {
  //Convert from parameters
  let ctx = arg4_ctx || {};
  let excluded = arg1_excluded;
  let meta = arg3_meta;
  let out = arg0_out;
  let proxy = arg2_proxy;

  //Declare local instance variables.
  let by_nm = await nazi_gaue.indexOhmFeatures(ctx.ohm_de1);
  let cuts = await buildAdm2CutterMaps(ctx);
  let de_rb_meta = Object.assign({}, meta.de_rb_names || {}, iwc.getIwTables().de_rb_extra || {});
  let items = [];
  let t0_iw = ctx.t_start_iw;
  let t_ve = ctx.t_ve;

  let pushAdm2 = (arg0_gk, arg1_rk, arg2_en, arg3_endo, arg4_s, arg5_e, arg6_g) => {
    if (!arg6_g || arg5_e <= arg4_s) return;
    items.push({
      geom: arg6_g,
      name: arg2_en,
      endonym: arg3_endo,
      t_start: arg4_s,
      t_end: arg5_e,
      group_key: arg0_gk,
      rank_key: arg1_rk
    });
  };

  let pushSplitPeriods = (arg0_s, arg1_e, arg2_cuts, arg3_fn) => {
    let pts = [arg0_s, arg1_e];
    for (let c = 0; c < arg2_cuts.length; c++) {
      if (arg2_cuts[c] > arg0_s && arg2_cuts[c] < arg1_e) pts.push(arg2_cuts[c]);
    }
    pts.sort((a, b) => a - b);
    for (let c = 0; c < pts.length - 1; c++) {
      if (pts[c + 1] > pts[c]) arg3_fn(pts[c], pts[c + 1]);
    }
  };

  // 1. Rhineland (5 Regierungsbezirke: Düsseldorf, Köln, Aachen, Koblenz, Trier) + Saarland + Birkenfeld
  let rh_cuts = [
    ["dues", cuts.bkg["05DUES"], 0.04],
    ["koel", cuts.bkg["05KOEL"], 0.04],
    ["aach", await unionGeoms([cuts.bkg["05AACH"], cuts.eupen_u].filter(Boolean)), 0.04],
    ["kobl", await unionGeoms([cuts.bkg["07KOBL"], cuts.de14["Koblenz"], cuts.de14["Fürstentum Birkenfeld"]].filter(Boolean)), 0.04],
    ["trie", null, 0.04]
  ];
  let rh_tl = collectOhmProvinceTimeline(by_nm, "Rheinprovinz", t0_iw, t_ve, new Set(["1945-04-30"]));
  let rh_labels = [
    ["dues", "Düsseldorf", "Düsseldorf Region", "Regierungsbezirk Düsseldorf"],
    ["koel", "Köln", "Cologne Region", "Regierungsbezirk Köln"],
    ["aach", "Aachen", "Aachen Region", "Regierungsbezirk Aachen"],
    ["kobl", "Koblenz", "Koblenz Region", "Regierungsbezirk Koblenz"],
    ["trie", "Trier", "Trier Region", "Regierungsbezirk Trier"]
  ];
  for (let sl of rh_tl) {
    let pts = await nazi_gaue.partitionProvinceByCutters(sl.geom, rh_cuts);
    for (let [pk, rk, en, endo] of rh_labels) {
      pushAdm2(`RH_${pk}`, rk, en, endo, sl.sd, sl.ed, pts[pk]);
    }
  }
  for (let sl of collectOhmProvinceTimeline(by_nm, "Saargebiet", t0_iw, t_ve)) {
    pushAdm2("SAAR", "Saarland", "Saar Basin Territory", "Saargebiet", sl.sd, sl.ed, sl.geom);
  }
  for (let sl of collectOhmProvinceTimeline(by_nm, "Saarland", t0_iw, t_ve)) {
    pushAdm2("SAAR", "Saarland", "Saarland", "Saarland", sl.sd, sl.ed, sl.geom);
  }

  // 2. Unified Laender & Pre-Merger Reforms (Württemberg 1924, Saxony 1932/1943, Hesse 1937, Mecklenburg 1934)
  let t_wue_uni = ts(1924, 4, 1);
  let t_nazi = ts(1933, 1, 30);
  let wue_cuts = [
    ["neck", cuts.de14["Neckarkreis"], 0.04],
    ["schw", cuts.de14["Schwarzwaldkreis"], 0.04],
    ["jags", cuts.de14["Jagstkreis"], 0.04],
    ["dona", null, 0.04]
  ];
  for (let sl of collectOhmProvinceTimeline(by_nm, "Württemberg", t0_iw, t_ve)) {
    if (sl.sd < t_wue_uni) {
      let wp = await nazi_gaue.partitionProvinceByCutters(sl.geom, wue_cuts);
      let s1 = Math.min(sl.ed, t_wue_uni);
      pushAdm2("WUE_N", "Württemberg", "Neckar District", "Neckarkreis", sl.sd, s1, wp.neck);
      pushAdm2("WUE_S", "Württemberg", "Black Forest District", "Schwarzwaldkreis", sl.sd, s1, wp.schw);
      pushAdm2("WUE_J", "Württemberg", "Jagst District", "Jagstkreis", sl.sd, s1, wp.jags);
      pushAdm2("WUE_D", "Württemberg", "Danube District", "Donaukreis", sl.sd, s1, wp.dona);
    }
    if (sl.ed > t_wue_uni) {
      let s0 = Math.max(sl.sd, t_wue_uni);
      pushSplitPeriods(s0, sl.ed, [t_nazi], (p0, p1) => {
        let is_re = p0 >= t_nazi;
        pushAdm2("WUE_U", "Württemberg", "Württemberg", is_re ? "Land Württemberg" : "Volksstaat Württemberg", p0, p1, sl.geom);
      });
    }
  }
  for (let hnm of ["Hohenzollernsche Lande", "Hohenzollerische Lande"]) {
    for (let sl of collectOhmProvinceTimeline(by_nm, hnm, t0_iw, t_ve)) {
      pushAdm2("SIG", "Sigmaringen", "Sigmaringen Region", "Regierungsbezirk Sigmaringen", sl.sd, sl.ed, sl.geom);
    }
  }

  let sax_cuts = [
    ["leip", cuts.de14["Leipzig"], 0.04],
    ["chem", cuts.de14["Chemnitz"], 0.04],
    ["zwic", cuts.de14["Zwickau"], 0.04],
    ["baut", cuts.de14["Bautzen"], 0.04],
    ["dres", null, 0.04]
  ];
  let t_sax_32 = ts(1932, 7, 1);
  for (let sl of collectOhmProvinceTimeline(by_nm, "Freistaat Sachsen", t0_iw, t_ve)) {
    let sp = await nazi_gaue.partitionProvinceByCutters(sl.geom, sax_cuts);
    let dr_ba = await unionGeoms([sp.dres, sp.baut].filter(Boolean));
    pushSplitPeriods(sl.sd, sl.ed, [t_sax_32, t_nazi], (p0, p1) => {
      if (p0 >= t_nazi) {
        pushAdm2("SAX_U", "Saxony", "Saxony", "Land Sachsen", p0, p1, sl.geom);
      } else if (p0 >= t_sax_32) {
        pushAdm2("SAX_DB", "Saxony", "Dresden-Bautzen District", "Kreishauptmannschaft Dresden-Bautzen", p0, p1, dr_ba);
        pushAdm2("SAX_C", "Saxony", "Chemnitz District", "Kreishauptmannschaft Chemnitz", p0, p1, sp.chem);
        pushAdm2("SAX_L", "Saxony", "Leipzig District", "Kreishauptmannschaft Leipzig", p0, p1, sp.leip);
        pushAdm2("SAX_Z", "Saxony", "Zwickau District", "Kreishauptmannschaft Zwickau", p0, p1, sp.zwic);
      } else {
        pushAdm2("SAX_B", "Saxony", "Bautzen District", "Kreishauptmannschaft Bautzen", p0, p1, sp.baut);
        pushAdm2("SAX_D", "Saxony", "Dresden District", "Kreishauptmannschaft Dresden", p0, p1, sp.dres);
        pushAdm2("SAX_C", "Saxony", "Chemnitz District", "Kreishauptmannschaft Chemnitz", p0, p1, sp.chem);
        pushAdm2("SAX_L", "Saxony", "Leipzig District", "Kreishauptmannschaft Leipzig", p0, p1, sp.leip);
        pushAdm2("SAX_Z", "Saxony", "Zwickau District", "Kreishauptmannschaft Zwickau", p0, p1, sp.zwic);
      }
    });
  }

  let hes_cuts = [
    ["rh", cuts.de14["Rheinhessen"], 0.04],
    ["oh", cuts.de14["Oberhessen (H.-Darmstadt)"], 0.04],
    ["st", null, 0.04]
  ];
  let t_hes_37 = ts(1937, 4, 1);
  for (let sl of collectOhmProvinceTimeline(by_nm, "Hessen", t0_iw, t_ve)) {
    let hp = await nazi_gaue.partitionProvinceByCutters(sl.geom, hes_cuts);
    pushSplitPeriods(sl.sd, sl.ed, [t_hes_37], (p0, p1) => {
      if (p0 >= t_hes_37) {
        pushAdm2("HES_U", "Hesse", "Hesse", "Land Hessen", p0, p1, sl.geom);
      } else {
        pushAdm2("HES_ST", "Hesse", "Starkenburg Province", "Provinz Starkenburg", p0, p1, hp.st);
        pushAdm2("HES_OH", "Hesse", "Upper Hesse Province", "Provinz Oberhessen", p0, p1, hp.oh);
        pushAdm2("HES_RH", "Hesse", "Rhenish Hesse Province", "Provinz Rheinhessen", p0, p1, hp.rh);
      }
    });
  }

  // 3. Bavaria (8 -> 6 RBs), Baden (4 Landeskommissärbezirke), Westphalia (3 RBs), Schleswig-Holstein (1 RB)
  let bay_cuts = [
    ["pfalz", await unionGeoms([cuts.bkg["07PFAL"], cuts.de14["Pfalz"]].filter(Boolean)), 0.04],
    ["obba", cuts.bkg["09OBBA"] || cuts.de14["Oberbayern"], 0.04],
    ["schw", cuts.bkg["09SCHW"] || cuts.de14["Schwaben und Neuburg"], 0.04],
    ["unfr", cuts.bkg["09UNFR"] || cuts.de14["Unterfranken und Aschaffenburg"], 0.04],
    ["obfr", await unionGeoms([cuts.bkg["09OBFR"] || cuts.de14["Oberfranken"], cuts.de14["Herzogtum Coburg"]].filter(Boolean)), 0.04],
    ["mifr", cuts.bkg["09MIFR"] || cuts.de14["Mittelfranken"], 0.04],
    ["niba", cuts.bkg["09NIBA"] || cuts.de14["Niederbayern"], 0.04],
    ["obpf", null, 0.04]
  ];
  let t_bay_32 = ts(1932, 4, 1);
  let t_bay_33 = ts(1933, 1, 1);
  let t_bay_38 = ts(1938, 1, 1);
  for (let sl of collectOhmProvinceTimeline(by_nm, "Bayern", t0_iw, t_ve)) {
    let bp = await nazi_gaue.partitionProvinceByCutters(sl.geom, bay_cuts);
    let niba_obpf = await unionGeoms([bp.niba, bp.obpf].filter(Boolean));
    let obfr_mifr = await unionGeoms([bp.obfr, bp.mifr].filter(Boolean));
    pushSplitPeriods(sl.sd, sl.ed, [t_bay_32, t_bay_33, t_bay_38], (p0, p1) => {
      pushAdm2("BAY_PF", "Pfalz", "Palatinate Region", "Regierungsbezirk Pfalz", p0, p1, bp.pfalz);
      pushAdm2("BAY_OB", "Oberbayern", "Upper Bavaria Region", "Regierungsbezirk Oberbayern", p0, p1, bp.obba);
      if (p0 >= t_bay_38) {
        pushAdm2("BAY_SW", "Schwaben", "Swabia Region", "Regierungsbezirk Schwaben", p0, p1, bp.schw);
        pushAdm2("BAY_MF", "Unterfranken", "Main-Franconia Region", "Regierungsbezirk Mainfranken", p0, p1, bp.unfr);
      } else {
        pushAdm2("BAY_SW", "Schwaben", "Swabia and Neuburg Region", "Regierungsbezirk Schwaben und Neuburg", p0, p1, bp.schw);
        pushAdm2("BAY_MF", "Unterfranken", "Lower Franconia Region", "Regierungsbezirk Unterfranken und Aschaffenburg", p0, p1, bp.unfr);
      }
      if (p0 >= t_bay_32) pushAdm2("BAY_NO", "Niederbayern-Oberpfalz", "Lower Bavaria–Upper Palatinate Region", "Regierungsbezirk Niederbayern-Oberpfalz", p0, p1, niba_obpf);
      else {
        pushAdm2("BAY_NB", "Niederbayern", "Lower Bavaria Region", "Regierungsbezirk Niederbayern", p0, p1, bp.niba);
        pushAdm2("BAY_OP", "Oberpfalz", "Upper Palatinate and Regensburg Region", "Regierungsbezirk Oberpfalz und Regensburg", p0, p1, bp.obpf);
      }
      if (p0 >= t_bay_33) pushAdm2("BAY_OM", "Oberfranken-Mittelfranken", "Upper and Middle Franconia Region", "Regierungsbezirk Oberfranken und Mittelfranken", p0, p1, obfr_mifr);
      else {
        pushAdm2("BAY_OF", "Oberfranken", "Upper Franconia Region", "Regierungsbezirk Oberfranken", p0, p1, bp.obfr);
        pushAdm2("BAY_MR", "Mittelfranken", "Middle Franconia Region", "Regierungsbezirk Mittelfranken", p0, p1, bp.mifr);
      }
    });
  }

  let baden_cuts = [
    ["fr", cuts.baden_rbs["Landeskommissärbezirk Freiburg"] || cuts.de14["Freiburg"], 0.04],
    ["ka", cuts.baden_rbs["Landeskommissärbezirk Karlsruhe"] || cuts.de14["Karlsruhe"], 0.04],
    ["ma", cuts.baden_rbs["Landeskommissärbezirk Mannheim"] || cuts.de14["Mannheim"], 0.04],
    ["ko", null, 0.04]
  ];
  for (let sl of collectOhmProvinceTimeline(by_nm, "Baden", t0_iw, t_ve)) {
    let bap = await nazi_gaue.partitionProvinceByCutters(sl.geom, baden_cuts);
    pushAdm2("BAD_FR", "Freiburg", "Freiburg District", "Landeskommissärbezirk Freiburg", sl.sd, sl.ed, bap.fr);
    pushAdm2("BAD_KA", "Karlsruhe", "Karlsruhe District", "Landeskommissärbezirk Karlsruhe", sl.sd, sl.ed, bap.ka);
    pushAdm2("BAD_MA", "Mannheim", "Mannheim District", "Landeskommissärbezirk Mannheim", sl.sd, sl.ed, bap.ma);
    pushAdm2("BAD_KO", "Konstanz", "Konstanz District", "Landeskommissärbezirk Konstanz", sl.sd, sl.ed, bap.ko);
  }

  let wf_cuts = [
    ["muen", cuts.bkg["05MUEN"] || cuts.de14["Münster"], 0.04],
    ["mind", cuts.bkg["05DETM"] || cuts.de14["Minden"], 0.04],
    ["arns", null, 0.04]
  ];
  for (let sl of collectOhmProvinceTimeline(by_nm, "Westfalen", t0_iw, t_ve)) {
    let wfp = await nazi_gaue.partitionProvinceByCutters(sl.geom, wf_cuts);
    pushAdm2("WF_MU", "Münster", "Münster Region", "Regierungsbezirk Münster", sl.sd, sl.ed, wfp.muen);
    pushAdm2("WF_MI", "Minden", "Minden Region", "Regierungsbezirk Minden", sl.sd, sl.ed, wfp.mind);
    pushAdm2("WF_AR", "Arnsberg", "Arnsberg Region", "Regierungsbezirk Arnsberg", sl.sd, sl.ed, wfp.arns);
  }
  for (let sl of collectOhmProvinceTimeline(by_nm, "Provinz Schleswig-Holstein", t0_iw, t_ve)) {
    pushAdm2("SH_SC", "Schleswig", "Schleswig Region", "Regierungsbezirk Schleswig", sl.sd, sl.ed, sl.geom);
  }

  let han_cuts = [
    ["auri", cuts.bkg["03AURI"], 0.04],
    ["osna", cuts.bkg["03OSNA"], 0.04],
    ["stad", cuts.bkg["03STAD"], 0.04],
    ["luen", cuts.bkg["03LUEN"], 0.04],
    ["hild", cuts.bkg["03HILD"], 0.04],
    ["hann", null, 0.04]
  ];
  for (let sl of collectOhmProvinceTimeline(by_nm, "Hannover", t0_iw, t_ve)) {
    let hp_n = await nazi_gaue.partitionProvinceByCutters(sl.geom, han_cuts);
    pushAdm2("HAN_AU", "Aurich", "Aurich Region", "Regierungsbezirk Aurich", sl.sd, sl.ed, hp_n.auri);
    pushAdm2("HAN_OS", "Osnabrück", "Osnabrück Region", "Regierungsbezirk Osnabrück", sl.sd, sl.ed, hp_n.osna);
    pushAdm2("HAN_ST", "Stade", "Stade Region", "Regierungsbezirk Stade", sl.sd, sl.ed, hp_n.stad);
    pushAdm2("HAN_LU", "Lüneburg", "Lüneburg Region", "Regierungsbezirk Lüneburg", sl.sd, sl.ed, hp_n.luen);
    pushAdm2("HAN_HI", "Hildesheim", "Hildesheim Region", "Regierungsbezirk Hildesheim", sl.sd, sl.ed, hp_n.hild);
    pushAdm2("HAN_HA", "Hannover", "Hanover Region", "Regierungsbezirk Hannover", sl.sd, sl.ed, hp_n.hann);
  }

  // 4. Unified Non-RB Laender directly from OHM DE1 (republican & Land names, no monarchical titles)
  let t_gh = ts(1937, 4, 1);
  let t_th_merge = ts(1920, 5, 1);
  for (let [raw_nm, gk, rk, en_pre, endo_pre, en_post, endo_post, cut_t, skip_sds] of [
    ["Berlin", "BER", "Berlin", "Berlin", "Stadt Berlin", "Berlin", "Reichshauptstadt Berlin", t_gh, []],
    ["Freie und Hansestadt Hamburg", "HH", "Hamburg", "Free and Hanseatic City of Hamburg", "Freie und Hansestadt Hamburg", "Free and Hanseatic City of Hamburg", "Freie und Hansestadt Hamburg", t_nazi, []],
    ["Hamburg", "HH", "Hamburg", "Hanseatic City of Hamburg", "Hansestadt Hamburg", "Hanseatic City of Hamburg", "Hansestadt Hamburg", t_nazi, []],
    ["Bremen", "HB", "Bremen", "Free Hanseatic City of Bremen", "Freie Hansestadt Bremen", "Hanseatic City of Bremen", "Hansestadt Bremen", t_gh, []],
    ["Freie und Hansestadt Lübeck", "HL", "Lübeck", "Free and Hanseatic City of Lübeck", "Freie und Hansestadt Lübeck", "Free and Hanseatic City of Lübeck", "Freie und Hansestadt Lübeck", t_nazi, []],
    ["Oldenburg", "OLD", "Oldenburg", "Free State of Oldenburg", "Freistaat Oldenburg", "Oldenburg", "Land Oldenburg", t_nazi, []],
    ["Freistaat Anhalt", "ANH", "Anhalt", "Free State of Anhalt", "Freistaat Anhalt", "Anhalt", "Land Anhalt", t_nazi, []],
    ["Braunschweig", "BRS", "Brunswick", "Free State of Brunswick", "Freistaat Braunschweig", "Brunswick", "Land Braunschweig", t_nazi, []],
    ["Freistaat Lippe", "LIP", "Lippe", "Free State of Lippe", "Freistaat Lippe", "Lippe", "Land Lippe", t_nazi, []],
    ["Schaumburg-Lippe", "SLI", "Schaumburg-Lippe", "Free State of Schaumburg-Lippe", "Freistaat Schaumburg-Lippe", "Schaumburg-Lippe", "Land Schaumburg-Lippe", t_nazi, []],
    ["Freistaat Mecklenburg-Schwerin", "MSW", "Mecklenburg", "Free State of Mecklenburg-Schwerin", "Freistaat Mecklenburg-Schwerin", "Mecklenburg-Schwerin", "Freistaat Mecklenburg-Schwerin", t_nazi, []],
    ["Freistaat Mecklenburg-Strelitz", "MST", "Mecklenburg", "Free State of Mecklenburg-Strelitz", "Freistaat Mecklenburg-Strelitz", "Mecklenburg-Strelitz", "Freistaat Mecklenburg-Strelitz", t_nazi, []],
    ["Land Mecklenburg", "MEK", "Mecklenburg", "Mecklenburg", "Land Mecklenburg", "Mecklenburg", "Land Mecklenburg", t_nazi, []],
    ["Waldeck-Pyrmont", "WAL", "Waldeck", "Free State of Waldeck-Pyrmont", "Freistaat Waldeck-Pyrmont", "Free State of Waldeck-Pyrmont", "Freistaat Waldeck-Pyrmont", t_nazi, []],
    ["Waldeck", "WAL", "Waldeck", "Free State of Waldeck", "Freistaat Waldeck", "Free State of Waldeck", "Freistaat Waldeck", t_nazi, []],
    ["Coburg", "COB", "Thuringia", "Free State of Coburg", "Freistaat Coburg", "Free State of Coburg", "Freistaat Coburg", t_nazi, []]
  ]) {
    for (let sl of collectOhmProvinceTimeline(by_nm, raw_nm, t0_iw, t_ve, new Set(skip_sds))) {
      let ed_sl = (raw_nm === "Bremen" && sl.ed >= ts(1939, 1, 1)) ? t_ve : sl.ed;
      pushSplitPeriods(sl.sd, ed_sl, [cut_t], (p0, p1) => {
        let post = p0 >= cut_t;
        pushAdm2(gk, rk, post ? en_post : en_pre, post ? endo_post : endo_pre, p0, p1, sl.geom);
      });
    }
  }
  for (let th_raw of ["Thüringen"]) {
    let th_tl = collectOhmProvinceTimeline(by_nm, th_raw, t_th_merge, t_ve, new Set(["1944-07-01"]));
    if (th_tl.length > 0 && th_tl[th_tl.length - 1].ed < t_ve) th_tl[th_tl.length - 1].ed = t_ve;
    for (let sl of th_tl) {
      pushSplitPeriods(sl.sd, sl.ed, [t_nazi], (p0, p1) => {
        pushAdm2("THU", "Thuringia", "Thuringia", p0 >= t_nazi ? "Land Thüringen" : "Freistaat Thüringen", p0, p1, sl.geom);
      });
    }
  }
  let th_pre_gs = [];
  for (let pre_nm of ["Freistaat Sachsen-Altenburg", "Freistaat Sachsen-Meiningen", "Freistaat Sachsen-Weimar-Eisenach", "Freistaat Schwarzburg-Rudolstadt", "Freistaat Schwarzburg-Sondershausen", "Volksstaat Reuß", "Reuß-Gera", "Reuß-Greiz", "Freistaat Gotha"]) {
    for (let sl of collectOhmProvinceTimeline(by_nm, pre_nm, t0_iw, t_th_merge)) {
      if (sl.geom) th_pre_gs.push([pre_nm, sl.sd, Math.min(sl.ed, t_th_merge), sl.geom]);
    }
  }
  for (let [pnm, s0, s1, g] of th_pre_gs) {
    pushAdm2(`TH_PRE_${pnm}`, "Thuringia", pnm, pnm, s0, s1, g);
  }
  if (ctx.danzig_free_g) {
    pushAdm2("DAN_FC", "Free City of Danzig", "Free City of Danzig", "Freie Stadt Danzig", ts(1920, 1, 10), ts(1939, 9, 2), ctx.danzig_free_g);
  }

  // 5. Remaining OHM DE2 Prussian RBs (Ostpreußen, Pommern, Brandenburg, Schlesien, Prov. Sachsen, Hannover, Hessen-Nassau, Posen/Westpreußen)
  let ohm_de2_filtered = (ctx.ohm_de2 || []).filter((arg0_f) => !SKIP_OHM_DE2.has(cleanName((arg0_f.properties || {}).name || "")));
  let rb_norm = await iwc.normaliseOhmDe2Items(ohm_de2_filtered, ctx.berlin_20_g, de_rb_meta, t0_iw, t_ve);
  let posen_rb_g = rb_norm.posen_rb_g;
  let kalisch_rb_g = rb_norm.kalisch_rb_g;
  let litz_rb_g = rb_norm.litz_rb_g;

  let rb_caps = {
    Breslau: ts(1938, 10, 1),
    Erfurt: ts(1935, 1, 1),
    Frankfurt: ts(1938, 10, 1),
    Liegnitz: ts(1938, 10, 1),
    Magdeburg: ts(1935, 1, 1),
    Merseburg: ts(1935, 1, 1),
    Potsdam: ts(1938, 10, 1)
  };
  for (let it of rb_norm.de2_items) {
    let rk = it.name.replace(/^Regierungsbezirk\s+/i, "").replace(/\s*\/\s*Oder/i, "").replace(/\s+Region$/i, "").trim();
    let t1_rb = rb_caps[rk] ? Math.min(it.t_end, rb_caps[rk]) : it.t_end;
    if (t1_rb > it.t_start) pushAdm2(it.group_key, rk, it.name, it.endonym, it.t_start, t1_rb, it.geom);
  }

  // 6. Clean OHM DE1 Boundary Deltas for RBs (Grenzmark 1920-38, Post-38 Brandenburg/Silesia/Saxony partitions, Memel in Gumbinnen)
  let grenz_38_g = nazi_gaue.pickOhmGeom(by_nm, "Grenzmark Posen-Westpreußen", "1922");
  if (grenz_38_g) {
    pushAdm2("GM_20", "Schneidemühl", "Schneidemühl Region", "Regierungsbezirk Schneidemühl", ts(1920, 1, 10), ts(1938, 10, 1), grenz_38_g);
  }
  let mb_39_g = nazi_gaue.pickOhmGeom(by_nm, "Mark Brandenburg", "1939-04-01") || nazi_gaue.pickOhmGeom(by_nm, "Provinz Brandenburg", "1938-10-01");
  if (mb_39_g) {
    let mb_p = await nazi_gaue.partitionProvinceByCutters(mb_39_g, [["pots", cuts.de14["Potsdam"], 0.04], ["fran", null, 0.04]]);
    pushAdm2("PO_BR39", "Potsdam", "Potsdam Region", "Regierungsbezirk Potsdam", ts(1938, 10, 1), t_ve, mb_p.pots);
    pushAdm2("FF_BR39", "Frankfurt", "Frankfurt / Oder Region", "Regierungsbezirk Frankfurt / Oder", ts(1938, 10, 1), t_ve, mb_p.fran);
  }
  let sachs_42_g = nazi_gaue.pickOhmGeom(by_nm, "Provinz Sachsen", "1942-04-01");
  if (sachs_42_g) {
    let ps_p = await nazi_gaue.partitionProvinceByCutters(sachs_42_g, [["magd", cuts.de14["Magdeburg"], 0.04], ["erfu", cuts.de14["Erfurt"], 0.04], ["mers", null, 0.04]]);
    pushAdm2("MAG_PS42", "Magdeburg", "Magdeburg Region", "Regierungsbezirk Magdeburg", ts(1935, 1, 1), t_ve, ps_p.magd);
    pushAdm2("ERF_PS42", "Erfurt", "Erfurt Region", "Regierungsbezirk Erfurt", ts(1935, 1, 1), t_ve, ps_p.erfu);
    pushAdm2("MER_PS42", "Merseburg", "Merseburg Region", "Regierungsbezirk Merseburg", ts(1935, 1, 1), t_ve, ps_p.mers);
  }
  let nsil_41_g = nazi_gaue.pickOhmGeom(by_nm, "Provinz Niederschlesien", "1941-01-27");
  if (nsil_41_g) {
    let ns_p = await nazi_gaue.partitionProvinceByCutters(nsil_41_g, [["bres", cuts.de14["Breslau"], 0.04], ["lieg", null, 0.04]]);
    pushAdm2("BR_NS41", "Breslau", "Breslau Region", "Regierungsbezirk Breslau", ts(1938, 10, 1), t_ve, ns_p.bres);
    pushAdm2("LI_NS41", "Liegnitz", "Liegnitz Region", "Regierungsbezirk Liegnitz", ts(1938, 10, 1), t_ve, ns_p.lieg);
  }
  let op_39m_g = nazi_gaue.pickOhmGeom(by_nm, "Provinz Ostpreußen", "1939-03-22");
  let op_22_g = nazi_gaue.pickOhmGeom(by_nm, "Provinz Ostpreußen", "1922-07-01");
  let memel_39_g = (op_39m_g && op_22_g) ? await diffGeom(op_39m_g, op_22_g) : null;
  if (memel_39_g && (await approxKm2(memel_39_g)) >= 40.0) {
    pushAdm2("GUM_MEM39", "Gumbinnen", "Gumbinnen Region", "Regierungsbezirk Gumbinnen", ts(1939, 3, 22), t_ve, memel_39_g);
  }

  // 7. Annexed Reichsgaue (1938-1945): Danzig-Westpreußen, Wartheland, Sudetenland, 7 Austrian Reichsgaue, Alsace, Lorraine, Luxembourg, Slovenia CdZ
  let dw_westpr_g = nazi_gaue.pickOhmGeom(by_nm, "Reichsgau Danzig-Westpreußen", "1939");
  if (dw_westpr_g) {
    let dw_cuts = [
      ["Danzig", cuts.de14["Danzig"], 0.04],
      ["Marienwerder", cuts.de14["Marienwerder"], 0.04],
      ["Bromberg", null, 0.04]
    ];
    let dw_parts = await nazi_gaue.partitionProvinceByCutters(dw_westpr_g, dw_cuts);
    let t_dw = ts(1939, 9, 2);
    for (let dn of ["Danzig", "Marienwerder", "Bromberg"]) {
      pushAdm2(`DW_${dn}`, dn, `${dn} Region`, `Regierungsbezirk ${dn}`, t_dw, t_ve, dw_parts[dn]);
    }
  }
  let warthe_g = nazi_gaue.pickOhmGeom(by_nm, "Reichsgau Wartheland", "1940") || nazi_gaue.pickOhmGeom(by_nm, "Reichsgau Posen", "1939");
  if (warthe_g) {
    let wr_cov = await unionGeoms([posen_rb_g, kalisch_rb_g, litz_rb_g].filter(Boolean));
    let hoh_g = wr_cov ? await diffGeom(warthe_g, wr_cov) : null;
    if (hoh_g && (await approxKm2(hoh_g)) >= 120.0) {
      pushAdm2("WR_HOH", "Hohensalza", "Hohensalza Region", "Regierungsbezirk Hohensalza", ts(1939, 10, 26), t_ve, hoh_g);
    }
  }
  let sudeten_g = nazi_gaue.pickOhmGeom(by_nm, "Reichsgau Sudetenland", "1939");
  if (sudeten_g) {
    let eg_gs = [];
    let au_gs = [];
    for (let i = 0; i < (ctx.cz30_pol || []).length; i++) {
      let f = ctx.cz30_pol[i];
      let nm = cleanName((f.properties || {}).NAZEV || "");
      if (!EGER_OKRESY.has(nm) && !AUSSIG_OKRESY.has(nm)) continue;
      let g = await cleanSimpleGeom(f.geometry);
      if (!g) continue;
      if (EGER_OKRESY.has(nm)) eg_gs.push(g);
      else au_gs.push(g);
    }
    let sud_cuts = [
      ["eger", await unionGeoms(eg_gs), 0.04],
      ["aussig", await unionGeoms(au_gs), 0.04],
      ["troppau", null, 0.04]
    ];
    let sp = await nazi_gaue.partitionProvinceByCutters(sudeten_g, sud_cuts);
    pushAdm2("SUD_EG", "Eger", "Eger Region", "Regierungsbezirk Eger", ts(1938, 10, 10), t_ve, sp.eger);
    pushAdm2("SUD_AU", "Aussig", "Aussig Region", "Regierungsbezirk Aussig", ts(1938, 10, 10), t_ve, sp.aussig);
    pushAdm2("SUD_TR", "Troppau", "Troppau Region", "Regierungsbezirk Troppau", ts(1938, 10, 10), t_ve, sp.troppau);
  }

  let rg_od = nazi_gaue.pickOhmGeom(by_nm, "Reichsgau Oberdonau", "1939");
  let rg_sb = nazi_gaue.pickOhmGeom(by_nm, "Reichsgau Salzburg", "1939");
  let rg_tv = nazi_gaue.pickOhmGeom(by_nm, "Reichsgau Tirol-Vorarlberg", "1939");
  let rg_st39 = nazi_gaue.pickOhmGeom(by_nm, "Reichsgau Steiermark", "1939");
  let rg_st41 = nazi_gaue.pickOhmGeom(by_nm, "Reichsgau Steiermark", "1941") || rg_st39;
  let rg_kt39 = nazi_gaue.pickOhmGeom(by_nm, "Reichsgau Kärnten", "1939");
  let rg_kt41 = nazi_gaue.pickOhmGeom(by_nm, "Reichsgau Kärnten", "1941") || rg_kt39;
  let ostm_39 = nazi_gaue.pickOhmGeom(by_nm, "Ostmark", "1939");
  let ostm_41 = nazi_gaue.pickOhmGeom(by_nm, "Ostmark", "1941");
  let svn_split = await nazi_gaue.buildSloveniaCdzSplit(ostm_41, ostm_39, proxy);
  if (svn_split.uc) rg_kt41 = await unionGeoms([rg_kt41, svn_split.uc].filter(Boolean));
  if (svn_split.ls) rg_st41 = await unionGeoms([rg_st41, svn_split.ls].filter(Boolean));
  let other5_u = await unionGeoms([rg_od, rg_sb, rg_tv, rg_st39, rg_kt39].filter(Boolean));
  let rest_ost = (ostm_39 && other5_u) ? await diffGeom(ostm_39, other5_u) : null;
  let gw_raw = await nazi_gaue.buildGrossWienGeom();
  let wien_g = (rest_ost && gw_raw) ? await clipGeom(rest_ost, gw_raw) : gw_raw;
  let ndon_g = (rest_ost && wien_g) ? await diffGeom(rest_ost, wien_g) : rest_ost;
  let t_at_gau = ts(1938, 5, 24);
  let t_yu_cdz = ts(1941, 4, 14);
  pushAdm2("AT_WN", "Vienna", "Reichsgau Vienna", "Reichsgau Wien", t_at_gau, t_ve, wien_g);
  pushAdm2("AT_ND", "Lower Danube", "Reichsgau Lower Danube", "Reichsgau Niederdonau", t_at_gau, t_ve, ndon_g);
  pushAdm2("AT_OD", "Upper Danube", "Reichsgau Upper Danube", "Reichsgau Oberdonau", t_at_gau, t_ve, rg_od);
  pushAdm2("AT_SB", "Salzburg", "Reichsgau Salzburg", "Reichsgau Salzburg", t_at_gau, t_ve, rg_sb);
  pushAdm2("AT_TV", "Tyrol-Vorarlberg", "Reichsgau Tyrol-Vorarlberg", "Reichsgau Tirol-Vorarlberg", t_at_gau, t_ve, rg_tv);
  pushAdm2("AT_ST", "Styria", "Reichsgau Styria", "Reichsgau Steiermark", t_at_gau, t_yu_cdz, rg_st39);
  pushAdm2("AT_ST", "Styria", "Reichsgau Styria", "Reichsgau Steiermark", t_yu_cdz, t_ve, rg_st41);
  pushAdm2("AT_KT", "Carinthia", "Reichsgau Carinthia", "Reichsgau Kärnten", t_at_gau, t_yu_cdz, rg_kt39);
  pushAdm2("AT_KT", "Carinthia", "Reichsgau Carinthia", "Reichsgau Kärnten", t_yu_cdz, t_ve, rg_kt41);

  if (ctx.elsass_cdz_g) {
    pushAdm2("CDZ_ELS", "Alsace", "Alsace (CdZ Territory)", "CdZ-Gebiet Elsass", ts(1940, 6, 25), t_ve, ctx.elsass_cdz_g);
  }
  if (ctx.loth_cdz_g) {
    pushAdm2("CDZ_LOT", "Lorraine", "Lorraine (CdZ Territory)", "CdZ-Gebiet Lothringen", ts(1940, 6, 25), t_ve, ctx.loth_cdz_g);
  }
  if (ctx.lux_cdz_g) {
    pushAdm2("CDZ_LUX", "Luxembourg", "Luxembourg (CdZ Territory)", "CdZ-Gebiet Luxemburg", ts(1940, 5, 10), ts(1944, 9, 10), ctx.lux_cdz_g);
  }

  let clean_items = await enforceDisjointDeAdm2ByEra(items, proxy);
  await emitDefactoClippedSlice(
    out, excluded, proxy, meta, clean_items, "MAG_DE_IW_ADM2",
    t0_iw, t_ve, 2, ctx.de_rb_src,
    [7049, 4934, 3709, 5490, 6973, 7139, 7100, 7122, 7097, 7200, 7227, 7071], 0.003, 5.0
  );

  //Strict 6607 CdZ ADM2 continuations (Luxembourg 1940-42, Upper Carniola & Lower Styria 1941-45)
  let cdz6607 = [];
  if (ctx.lux_cdz_g) {
    cdz6607.push({ geom: ctx.lux_cdz_g, name: "Luxembourg (CdZ Territory)", endonym: "CdZ-Gebiet Luxemburg", t_start: ts(1940, 5, 10), t_end: ts(1942, 8, 30), group_key: "CDZ6607_LUX" });
  }
  if (svn_split.uc && (await approxKm2(svn_split.uc)) >= 50.0) {
    cdz6607.push({ geom: svn_split.uc, name: "Upper Carniola", endonym: "CdZ-Gebiet Kärnten und Krain (Oberkrain)", t_start: t_yu_cdz, t_end: t_ve, group_key: "CDZ6607_UC" });
  }
  if (svn_split.ls && (await approxKm2(svn_split.ls)) >= 50.0) {
    cdz6607.push({ geom: svn_split.ls, name: "Lower Styria", endonym: "CdZ-Gebiet Untersteiermark", t_start: t_yu_cdz, t_end: t_ve, group_key: "CDZ6607_LS" });
  }
  if (cdz6607.length > 0) {
    let mask_6607 = await unionGeoms([ctx.lux_cdz_g, svn_split.svn_full_cdz].filter(Boolean));
    await emitDefactoClippedSlice(
      out, excluded, proxy, meta, cdz6607, "MAG_DE_CDZ6607_ADM2",
      ts(1940, 5, 10), t_ve, 2, ctx.de_rb_src, [6607], 0.003, 5.0, { 6607: mask_6607 }
    );
  }
}

module.exports = {
  buildAdm2CutterMaps: buildAdm2CutterMaps,
  collectOhmProvinceTimeline: collectOhmProvinceTimeline,
  emitGermanyIwAdm2: emitGermanyIwAdm2,
  enforceDisjointDeAdm2ByEra: enforceDisjointDeAdm2ByEra
};
