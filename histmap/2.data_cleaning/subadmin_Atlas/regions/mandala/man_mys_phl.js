"use strict";

/**
 * MANDALA extractors for Malaysia, Singapore, Brunei, and the Philippines.
 * @module mandala/man_mys_phl
 */

let path = require("node:path");
let lib = require("../region_extractor_lib");
let mc = require("./man_common");

let END_TS = mc.END_TS;
let GeosFramework = lib.GeosFramework;
let addEntity = mc.addEntity;
let findNearestAdminKey = mc.findNearestAdminKey;
let loadGbGeojson = mc.loadGbGeojson;
let loadTracedPlate = mc.loadTracedPlate;
let normKey = mc.normKey;
let safeDiff = mc.safeDiff;
let safeInter = mc.safeInter;
let simp = mc.simp;
let ts = mc.ts;
let uGeoms = mc.uGeoms;


/**
 * Builds Malaysia, Singapore, and Brunei specs.
 * @alias mandala.man_mys_phl.buildMalaysiaSgpBrnSpecs
 * @param {Object} arg0_meta
 * @param {Object} arg1_mg
 * @param {Array<Object>} arg2_ohm
 * @param {Array<Object>} arg3_specs
 * @returns {Promise<void>}
 */
async function buildMalaysiaSgpBrnSpecs (arg0_meta, arg1_mg, arg2_ohm, arg3_specs) {
  let meta = arg0_meta;
  let mg = arg1_mg;
  let ohm = arg2_ohm;
  let specs = arg3_specs;
  let src = meta.sources;

  let excl_mys = new Set([5626, 7370, 7302, 5510, 7197, 7323, 4374, 4208]);
  let unionArr = (arg0_a, arg1_arr) => new Set(Array.from(arg0_a).concat(arg1_arr));
  let ss_excl = unionArr(excl_mys, [6827, 6619, 6620, 6621, 6766, 6693, 6919, 6920, 6921, 6922, 6301, 5933, 6644, 6764, 6773]);
  let fms_excl = unionArr(excl_mys, [6154, 6693, 6919, 6920, 6921, 6922, 6301, 5933]);
  let ums_all = [6693, 6919, 6920, 6921, 6922, 6301, 6134];

  let simpDict = async (arg0_m, arg1_tol) => {
    let out = {};
    let ents = Object.entries(arg0_m || {});
    for (let i = 0; i < ents.length; i++) out[ents[i][0]] = await simp(ents[i][1], arg1_tol);
    return out;
  };
  let mys_raw = await simpDict((mg.gb_adm1 || {}).MYS, 0.0005);
  let sgp_raw = await simpDict((mg.gb_adm1 || {}).SGP, 0.0004);
  let sgp_whole = await uGeoms(Object.values(sgp_raw));
  let brn_raw = await simpDict((mg.gb_adm1 || {}).BRN, 0.0005);
  let p_mal22 = await loadTracedPlate("malaya_1922_svg");

  //1. OHM Colonial Straits Settlements sub-units
  let ohm_by_id = {};
  for (let i = 0; i < ohm.length; i++) ohm_by_id[Math.trunc(ohm[i].ohm_id)] = ohm[i];
  let penang_isl = await uGeoms([2960388, 2960389, 2960387, 2960386, 2960385].filter((arg0_o) => ohm_by_id[arg0_o]).map((arg0_o) => ohm_by_id[arg0_o].geometry));
  let prov_well = await uGeoms([2960394, 2960393, 2960390, 2960392].filter((arg0_o) => ohm_by_id[arg0_o]).map((arg0_o) => ohm_by_id[arg0_o].geometry));
  let dindings_g = ohm_by_id[2894201] ? ohm_by_id[2894201].geometry : null;

  let excl_mys_no_siam = new Set(Array.from(excl_mys).filter((arg0_x) => arg0_x !== 5510));
  let perak_box = GeosFramework.makeBox(99.5, 4.65, 102.5, 6.2);
  let pahang_box = GeosFramework.makeBox(101.0, 3.85, 104.5, 5.2);
  let pre_penin = [
    ["PRE_PENANG", ts(1000, 1, 1), ts(1786, 8, 11), mys_raw.Penang, "Langkasuka–Kedah (Pulau Pinang)", "Pulau Pinang (Kesultanan Kedah)", true, unionArr(excl_mys, [6827, 6154])],
    ["PRE_MALACCA", ts(1000, 1, 1), ts(1826, 8, 14), mys_raw.Malacca, "Melaka Principality", "Kesultanan Melayu Melaka", false, unionArr(excl_mys, [6827, 6154])],
    ["PRE_PERAK_N", ts(1000, 1, 1), ts(1896, 7, 1), await safeInter(mys_raw.Perak, perak_box), "Upper Perak (Kuala Kangsar and Hulu Perak)", "Hulu Perak dan Kuala Kangsar", false, fms_excl],
    ["PRE_PERAK_S", ts(1000, 1, 1), ts(1896, 7, 1), await safeDiff(mys_raw.Perak, perak_box), "Lower Perak (Beruas and Hilir Perak)", "Beruas dan Hilir Perak", false, fms_excl],
    ["PRE_SELANGOR", ts(1000, 1, 1), ts(1896, 7, 1), await uGeoms([mys_raw.Selangor, mys_raw["Kuala Lumpur"], mys_raw.Putrajaya]), "Selangor–Klang Principality", "Kesultanan Selangor (Klang)", false, fms_excl],
    ["PRE_NS", ts(1000, 1, 1), ts(1896, 7, 1), mys_raw["Negeri Sembilan"], "Sembilan Minangkabau Luaks", "Luak-Luak Negeri Sembilan", false, fms_excl],
    ["PRE_PAHANG_N", ts(1000, 1, 1), ts(1896, 7, 1), await safeInter(mys_raw.Pahang, pahang_box), "Ulu Pahang and Tembeling (Jelai–Lipis)", "Hulu Pahang (Jelai dan Lipis)", false, fms_excl],
    ["PRE_PAHANG_S", ts(1000, 1, 1), ts(1896, 7, 1), await safeDiff(mys_raw.Pahang, pahang_box), "Pekan and Pahang Coast (Inderapura)", "Kesultanan Pahang (Inderapura–Pekan)", false, fms_excl],
    ["PRE_JOHOR", ts(1000, 1, 1), ts(1885, 12, 11), mys_raw.Johor, "Johor–Ujong Tanah Realm", "Kesultanan Johor (Ujong Tanah)", false, unionArr(excl_mys, [6827, 6154])],
    ["PRE_SGP", ts(1000, 1, 1), ts(1826, 8, 14), sgp_whole, "Temasek (Singapura)", "Temasek (Kerajaan Singapura)", true, unionArr(excl_mys, [6827, 6154])]
  ];
  for (let i = 0; i < pre_penin.length; i++) {
    let [pk, t0_p, t1_p, pg, pnm, pendo, pisl, pex] = pre_penin[i];
    if (pg) {
      addEntity(specs, `MANDALA::MYS_${pk}`, 1, [{
        t_start: t0_p, t_end: t1_p, geom: pg, name: pnm, endonym: pendo, adm_level: 1, source: src.british_malaya, is_island: pisl
      }], pisl, false, null, pex);
    }
  }

  let kkt_defs = [
    ["KEDAH", "Kedah", 5.92, "Northern Kedah (Kota Setar and Kubang Pasu)", "Kesultanan Kedah (Kota Setar)", "Southern Kedah (Kuala Muda and Kulim)", "Kedah Selatan (Kuala Muda–Kulim)", true, 6919],
    ["KELANTAN", "Kelantan", 5.75, "Lower Kelantan (Kota Bharu and Delta)", "Kesultanan Kelantan (Kota Bharu)", "Upper Kelantan (Kuala Krai and Ulu Nenggiri)", "Hulu Kelantan (Kuala Krai–Nenggiri)", false, 6920],
    ["TERENGGANU", "Terengganu", 5.05, "Northern Terengganu (Kuala Terengganu and Besut)", "Kesultanan Terengganu (Kuala Terengganu)", "Southern Terengganu (Dungun and Kemaman)", "Terengganu Selatan (Dungun–Kemaman)", false, 6921]
  ];
  for (let i = 0; i < kkt_defs.length; i++) {
    let [slug, st_nm, cut_lat, n_nm, n_endo, s_nm, s_endo, isl_n, keep_sid] = kkt_defs[i];
    let st_g = mys_raw[st_nm];
    let cbox = GeosFramework.makeBox(99.0, cut_lat, 105.0, 7.0);
    let gn = await safeInter(st_g, cbox);
    let gs = await safeDiff(st_g, cbox);
    let k_excl = unionArr(excl_mys_no_siam, [6827, 6154, 6619, 6620, 6621, 6766].concat(ums_all.filter((arg0_s) => arg0_s !== keep_sid)));
    let halves = [["N", gn, n_nm, n_endo, isl_n], ["S", gs, s_nm, s_endo, false]];
    for (let x = 0; x < halves.length; x++) {
      let [subk, sg2, nm2, endo2, is_i] = halves[x];
      if (sg2) {
        addEntity(specs, `MANDALA::MYS_PRE_${slug}_${subk}`, 1, [
          { t_start: ts(1000, 1, 1), t_end: ts(1782, 1, 1), geom: sg2, name: nm2, endonym: endo2, adm_level: 1, source: src.srivijaya_sumatra, is_island: is_i },
          { t_start: ts(1782, 1, 1), t_end: ts(1946, 4, 1), geom: sg2, name: nm2, endonym: endo2, adm_level: 1, source: src.british_malaya, is_island: is_i }
        ], is_i, false, null, k_excl);
      }
    }
  }

  if (penang_isl) {
    addEntity(specs, "MANDALA::MYS_COL_PENANG_ISL", 1, [{
      t_start: ts(1786, 8, 11), t_end: ts(1909, 7, 9), geom: await simp(penang_isl, 0.0004),
      name: "Penang Island (Prince of Wales Island)", endonym: "Pulau Pinang", adm_level: 1, source: src.british_malaya, is_island: true
    }], true, false, null, ss_excl);
  }
  if (prov_well) {
    addEntity(specs, "MANDALA::MYS_COL_WELLESLEY", 1, [{
      t_start: ts(1800, 1, 1), t_end: ts(1909, 7, 9), geom: await simp(prov_well, 0.0004),
      name: "Province Wellesley", endonym: "Seberang Perai", adm_level: 1, source: src.british_malaya
    }], false, false, null, ss_excl);
  }
  if (dindings_g) {
    let ds = await simp(dindings_g, 0.0004);
    addEntity(specs, "MANDALA::MYS_COL_DINDINGS", 1, [
      { t_start: ts(1874, 1, 20), t_end: ts(1909, 7, 9), geom: ds, name: "Dindings (Straits Settlements)", endonym: "Dinding (Negeri-Negeri Selat)", adm_level: 1, source: src.british_malaya },
      { t_start: ts(1909, 7, 9), t_end: ts(1935, 2, 16), geom: p_mal22.Dinding || ds, name: "Dindings (Straits Settlements)", endonym: "Dinding (Negeri-Negeri Selat)", adm_level: 1, source: src.malaya_1922 }
    ], false, false, null, ss_excl);
  }

  let mal22_ss_fms = [
    ["Penang", "Settlement of Penang (with Province Wellesley)", "Negeri Selat Pulau Pinang", true, ss_excl],
    ["Malacca", "Settlement of Malacca", "Negeri Selat Melaka", false, ss_excl],
    ["Selangor", "State of Selangor (FMS)", "Negeri Selangor (FMS)", false, fms_excl],
    ["Negeri Sembilan", "Negri Sembilan (FMS)", "Negeri Sembilan (FMS)", false, fms_excl],
    ["Pahang", "State of Pahang (FMS)", "Negeri Pahang (FMS)", false, fms_excl]
  ];
  for (let i = 0; i < mal22_ss_fms.length; i++) {
    let [mnm, mdisp, mendo, misl, mex] = mal22_ss_fms[i];
    let mg22 = p_mal22[mnm];
    if (mg22) {
      addEntity(specs, `MANDALA::MYS_1922_${normKey(mnm).toUpperCase()}`, 1, [{
        t_start: ts(1909, 7, 9), t_end: ts(1946, 4, 1), geom: mg22, name: mdisp, endonym: mendo, adm_level: 1, source: src.malaya_1922, is_island: misl
      }], misl, false, null, mex);
    }
  }
  if (p_mal22.Perak) {
    let perak_22 = p_mal22.Perak;
    let din_22 = p_mal22.Dinding;
    let perak_22_full = din_22 ? await uGeoms([perak_22, din_22]) : perak_22;
    addEntity(specs, "MANDALA::MYS_1922_PERAK", 1, [
      { t_start: ts(1909, 7, 9), t_end: ts(1935, 2, 16), geom: perak_22, name: "State of Perak (FMS)", endonym: "Negeri Perak (FMS)", adm_level: 1, source: src.malaya_1922 },
      { t_start: ts(1935, 2, 16), t_end: ts(1946, 4, 1), geom: perak_22_full, name: "State of Perak (FMS)", endonym: "Negeri Perak (FMS)", adm_level: 1, source: src.malaya_1922 }
    ], false, false, null, fms_excl);
  }

  let perlis_22 = p_mal22.Perlis || mys_raw.Perlis;
  let perlis_box = GeosFramework.makeBox(99.5, 6.48, 101.0, 7.0);
  let perlis_n = await safeInter(perlis_22, perlis_box);
  let perlis_s = await safeDiff(perlis_22, perlis_box);
  let p_pairs = [
    ["PERLIS_N", perlis_n, "Northern Perlis (Padang Besar–Chuping)", "Perlis Utara (Chuping)"],
    ["PERLIS_S", perlis_s, "Southern Perlis (Kangar–Arau)", "Perlis Selatan (Kangar–Arau)"]
  ];
  for (let i = 0; i < p_pairs.length; i++) {
    let [pkey, pg2, pnm2, pendo2] = p_pairs[i];
    if (pg2) {
      addEntity(specs, `MANDALA::MYS_${pkey}`, 1, [
        { t_start: ts(1000, 1, 1), t_end: ts(1909, 7, 9), geom: pg2, name: pnm2, endonym: pendo2, adm_level: 1, source: src.siam_1900 },
        { t_start: ts(1909, 7, 9), t_end: ts(1946, 4, 1), geom: pg2, name: pnm2, endonym: pendo2, adm_level: 1, source: src.malaya_1922 }
      ], false, false, null, excl_mys_no_siam);
    }
  }

  //2. Malaysia States & Federal Territories
  let m1_endo = meta.mys_adm1_endonyms || {};
  let pre57_penin = [
    ["Malacca", ts(1826, 8, 14), mys_raw.Malacca, true],
    ["Perak", ts(1896, 7, 1), dindings_g ? await safeDiff(mys_raw.Perak, dindings_g) : mys_raw.Perak, true],
    ["Selangor", ts(1896, 7, 1), await uGeoms([mys_raw.Selangor, mys_raw["Kuala Lumpur"], mys_raw.Putrajaya]), true],
    ["Negeri Sembilan", ts(1896, 7, 1), mys_raw["Negeri Sembilan"], true],
    ["Pahang", ts(1896, 7, 1), mys_raw.Pahang, true],
    ["Johor", ts(1946, 4, 1), mys_raw.Johor, false],
    ["Kedah", ts(1946, 4, 1), mys_raw.Kedah, false],
    ["Perlis", ts(1946, 4, 1), mys_raw.Perlis, false],
    ["Kelantan", ts(1946, 4, 1), mys_raw.Kelantan, false],
    ["Terengganu", ts(1946, 4, 1), mys_raw.Terengganu, false]
  ];
  for (let i = 0; i < pre57_penin.length; i++) {
    let [snm, t0, sg, has_1922] = pre57_penin[i];
    let endo_c = m1_endo[snm].colonial;
    let endo_m = m1_endo[snm].modern;
    if (snm === "Perak") {
      addEntity(specs, "MANDALA::MYS_ADM1_PERAK", 1, [
        { t_start: t0, t_end: ts(1909, 7, 9), geom: sg, name: snm, endonym: endo_c, adm_level: 1, source: src.british_malaya },
        { t_start: ts(1946, 4, 1), t_end: ts(1957, 8, 31), geom: mys_raw.Perak, name: snm, endonym: endo_c, adm_level: 1, source: src.british_malaya },
        { t_start: ts(1957, 8, 31), t_end: END_TS, geom: mys_raw.Perak, name: snm, endonym: endo_m, adm_level: 1, source: src.dosm_mys }
      ], false, false, null, fms_excl);
    } else if (snm === "Selangor") {
      let g_pre74 = await uGeoms([mys_raw.Selangor, mys_raw["Kuala Lumpur"], mys_raw.Putrajaya]);
      let g_pre01 = await uGeoms([mys_raw.Selangor, mys_raw.Putrajaya]);
      addEntity(specs, "MANDALA::MYS_ADM1_SELANGOR", 1, [
        { t_start: t0, t_end: ts(1909, 7, 9), geom: g_pre74, name: snm, endonym: endo_c, adm_level: 1, source: src.british_malaya },
        { t_start: ts(1946, 4, 1), t_end: ts(1957, 8, 31), geom: g_pre74, name: snm, endonym: endo_c, adm_level: 1, source: src.british_malaya },
        { t_start: ts(1957, 8, 31), t_end: ts(1974, 2, 1), geom: g_pre74, name: snm, endonym: endo_m, adm_level: 1, source: src.dosm_mys },
        { t_start: ts(1974, 2, 1), t_end: ts(2001, 2, 1), geom: g_pre01, name: snm, endonym: endo_m, adm_level: 1, source: src.dosm_mys },
        { t_start: ts(2001, 2, 1), t_end: END_TS, geom: mys_raw.Selangor, name: snm, endonym: endo_m, adm_level: 1, source: src.dosm_mys }
      ], false, false, null, fms_excl);
    } else if (has_1922) {
      let snm_excl = snm === "Malacca" ? ss_excl : fms_excl;
      addEntity(specs, `MANDALA::MYS_ADM1_${normKey(snm).toUpperCase()}`, 1, [
        { t_start: t0, t_end: ts(1909, 7, 9), geom: sg, name: snm, endonym: endo_c, adm_level: 1, source: src.british_malaya },
        { t_start: ts(1946, 4, 1), t_end: ts(1957, 8, 31), geom: sg, name: snm, endonym: endo_c, adm_level: 1, source: src.british_malaya },
        { t_start: ts(1957, 8, 31), t_end: END_TS, geom: sg, name: snm, endonym: endo_m, adm_level: 1, source: src.dosm_mys }
      ], false, false, null, snm_excl);
    } else {
      let snm_excl = unionArr(excl_mys, [6827, 6154].concat(ums_all));
      addEntity(specs, `MANDALA::MYS_ADM1_${normKey(snm).toUpperCase()}`, 1, [
        { t_start: t0, t_end: ts(1957, 8, 31), geom: sg, name: snm, endonym: endo_c, adm_level: 1, source: src.british_malaya },
        { t_start: ts(1957, 8, 31), t_end: END_TS, geom: sg, name: snm, endonym: endo_m, adm_level: 1, source: src.dosm_mys }
      ], false, false, null, snm_excl);
    }
  }

  addEntity(specs, "MANDALA::MYS_ADM1_PENANG", 1, [
    { t_start: ts(1946, 4, 1), t_end: ts(1957, 8, 31), geom: mys_raw.Penang, name: "Penang", endonym: m1_endo.Penang.colonial, adm_level: 1, source: src.british_malaya, is_island: true },
    { t_start: ts(1957, 8, 31), t_end: END_TS, geom: mys_raw.Penang, name: "Penang", endonym: m1_endo.Penang.modern, adm_level: 1, source: src.dosm_mys, is_island: true }
  ], true, false, null, ss_excl);
  addEntity(specs, "MANDALA::MYS_ADM1_KUALALUMPUR", 1, [{
    t_start: ts(1974, 2, 1), t_end: END_TS, geom: mys_raw["Kuala Lumpur"], name: "Kuala Lumpur", endonym: m1_endo["Kuala Lumpur"].modern, adm_level: 1, source: src.dosm_mys
  }], false, false, null, excl_mys);
  addEntity(specs, "MANDALA::MYS_ADM1_PUTRAJAYA", 1, [{
    t_start: ts(2001, 2, 1), t_end: END_TS, geom: mys_raw.Putrajaya, name: "Putrajaya", endonym: m1_endo.Putrajaya.modern, adm_level: 1, source: src.dosm_mys
  }], false, false, null, excl_mys);

  addEntity(specs, "MANDALA::MYS_ADM1_SARAWAK", 1, [{
    t_start: ts(1963, 9, 16), t_end: END_TS, geom: mys_raw.Sarawak, name: "Sarawak", endonym: m1_endo.Sarawak.modern, adm_level: 1, source: src.dosm_mys
  }], false, false, null, unionArr(excl_mys, [7615, 6767, 6764, 7324]));
  let sabah_pre84 = await uGeoms([mys_raw.Sabah, mys_raw.Labuan]);
  addEntity(specs, "MANDALA::MYS_ADM1_SABAH", 1, [
    { t_start: ts(1963, 9, 16), t_end: ts(1984, 4, 16), geom: sabah_pre84, name: "Sabah", endonym: m1_endo.Sabah.modern, adm_level: 1, source: src.dosm_mys },
    { t_start: ts(1984, 4, 16), t_end: END_TS, geom: mys_raw.Sabah, name: "Sabah", endonym: m1_endo.Sabah.modern, adm_level: 1, source: src.dosm_mys }
  ], false, false, null, unionArr(excl_mys, [7615, 6767, 6773, 7322]));
  addEntity(specs, "MANDALA::MYS_ADM1_LABUAN_COL", 1, [{
    t_start: ts(1890, 1, 1), t_end: ts(1905, 1, 1), geom: mys_raw.Labuan, name: "Labuan (British North Borneo)", endonym: "Pulau Labuan (Borneo Utara)", adm_level: 1, source: src.british_malaya, is_island: true
  }], true, false, null, unionArr(excl_mys, [6325, 6344, 7615, 6767, 6773, 7322, 6827]));
  addEntity(specs, "MANDALA::MYS_ADM1_LABUAN", 1, [
    { t_start: ts(1907, 1, 1), t_end: ts(1946, 7, 15), geom: mys_raw.Labuan, name: "Labuan (Straits Settlements)", endonym: "Pulau Labuan (Negeri-Negeri Selat)", adm_level: 1, source: src.british_malaya, is_island: true },
    { t_start: ts(1984, 4, 16), t_end: END_TS, geom: mys_raw.Labuan, name: "Labuan", endonym: m1_endo.Labuan.modern, adm_level: 1, source: src.dosm_mys, is_island: true }
  ], true, false, null, unionArr(excl_mys, [6325, 6344, 7615, 6767, 6773, 7322, 6764, 7324, 6827]));

  //3. Malaysia 156 ADM2 Districts
  let mys_gb2 = await loadGbGeojson(path.join(mc.SHARED_GB, "gb_MYS_ADM2.geojson"), 0.0004);
  let mys_fixes = meta.mys_adm2_fixes || {};
  let mys_items = Object.entries(mys_raw);
  let ums_host_sid = { Johor: 6693, Kedah: 6919, Kelantan: 6920, Terengganu: 6921 };
  let isl_mys_d = new Set(["Langkawi", "Timur Laut", "Barat Daya"]);
  let fms_st = new Set(["Perak", "Selangor", "Negeri Sembilan", "Pahang", "Kuala Lumpur", "Putrajaya"]);

  for (let i = 0; i < mys_gb2.length; i++) {
    let [dnm, dg] = mys_gb2[i];
    if (dnm === "Perlis" || dnm === "Kuala Lumpur" || dnm === "Labuan") continue;
    let rp = await GeosFramework.representativePoint(dg);
    if (!rp) continue;
    let st = await findNearestAdminKey(mys_items, rp);
    let clean_d = mys_fixes[dnm] || dnm;
    let endo_d = st === "Kelantan" ? `Jajahan ${clean_d}` : `Daerah ${clean_d}`;
    let is_isl = isl_mys_d.has(clean_d);
    let t0 = ts(1957, 8, 31);
    let d_excl = unionArr(ss_excl, [7615, 6767]);
    if (ums_host_sid[st] && st !== "Johor") {
      let host = ums_host_sid[st];
      let ums_other = ums_all.filter((arg0_s) => arg0_s !== host);
      d_excl = unionArr(excl_mys, [6827, 6154, 6619, 6620, 6621, 6766].concat(ums_other));
      addEntity(specs, `MANDALA::MYS_PRE_SIAM_${normKey(st)}_${normKey(clean_d)}`, 2, [{
        t_start: ts(1782, 1, 1), t_end: ts(1909, 7, 9), geom: dg, name: `${clean_d} District`, endonym: endo_d, adm_level: 2, source: src.siam_1900, is_island: is_isl
      }], is_isl, false, null, unionArr(excl_mys_no_siam, [6827, 6154, 6619, 6620, 6621, 6766].concat(ums_other)));
      t0 = ts(1909, 7, 9);
    } else if (st === "Johor") {
      t0 = ts(1885, 12, 11);
      d_excl = unionArr(excl_mys, [6827, 6154, 6619, 6620, 6621, 6766, 6134].concat(ums_all.filter((arg0_s) => arg0_s !== 6693)));
    } else if (fms_st.has(st)) {
      t0 = ts(1896, 7, 1);
      d_excl = fms_excl;
    } else if (st === "Sabah" || st === "Sarawak") {
      t0 = ts(1963, 9, 16);
      d_excl = unionArr(excl_mys, [7615, 6767].concat(st === "Sabah" ? [6773, 7322] : [6764, 7324]));
    }
    let ivs2 = t0 < ts(1957, 8, 31)
      ? [
        { t_start: t0, t_end: ts(1957, 8, 31), geom: dg, name: `${clean_d} District`, endonym: endo_d, adm_level: 2, source: src.british_malaya, is_island: is_isl },
        { t_start: ts(1957, 8, 31), t_end: END_TS, geom: dg, name: `${clean_d} District`, endonym: endo_d, adm_level: 2, source: src.dosm_mys, is_island: is_isl }
      ]
      : [{ t_start: t0, t_end: END_TS, geom: dg, name: `${clean_d} District`, endonym: endo_d, adm_level: 2, source: src.dosm_mys, is_island: is_isl }];
    addEntity(specs, `MANDALA::MYS_ADM2_${normKey(st)}_${normKey(clean_d)}`, 2, ivs2, is_isl, false, null, d_excl);
  }

  let mys2_map = {};
  for (let i = 0; i < mys_gb2.length; i++) mys2_map[mys_fixes[mys_gb2[i][0]] || mys_gb2[i][0]] = mys_gb2[i][1];
  let swk_divs = {
    "First Division (Kuching)": ["Bahagian Pertama (Kuching)", "Santubong and Samarahan (Brunei)", "Wilayah Santubong dan Samarahan (Brunei)", "Kuching (Raj of Sarawak)", "Negeri Sarawak (Kuching)", ["Kuching", "Bau", "Lundu", "Samarahan", "Serian", "Simunjan", "Asajaya", "Tebedu"]],
    "Second Division (Simanggang)": ["Bahagian Kedua (Simanggang)", "Kalaka and Saribas (Brunei)", "Wilayah Kalaka dan Saribas (Brunei)", "Batang Lupar and Saribas (Raj of Sarawak)", "Batang Lupar dan Saribas (Sarawak)", ["Sri Aman", "Betong", "Lubok Antu", "Saratok", "Kabong", "Pusa"]],
    "Third Division (Sibu)": ["Bahagian Ketiga (Sibu)", "Melanau and Rejang Basin (Brunei)", "Wilayah Melanau dan Rejang (Brunei)", "Rejang Basin (Raj of Sarawak)", "Lembangan Rejang (Sarawak)", ["Sibu", "Sarikei", "Maradong", "Julau", "Pakan", "Kanowit", "Kapit", "Song", "Belaga", "Mukah", "Dalat", "Daro", "Matu", "Selangau", "Tanjung Manis", "Bukit Mabong"]],
    "Fourth Division (Miri)": ["Bahagian Keempat (Miri)", "Bintulu and Baram (Brunei)", "Wilayah Bintulu dan Baram (Brunei)", "Baram and Bintulu (Brunei–Sarawak)", "Wilayah Baram dan Bintulu", ["Miri", "Bintulu", "Marudi", "Subis", "Beluru", "Telang Usan", "Tatau", "Sebauh"]],
    "Fifth Division (Limbang)": ["Bahagian Kelima (Limbang)", "Limbang and Trusan (Brunei)", "Wilayah Limbang dan Trusan (Brunei)", "Limbang and Lawas (Brunei)", "Wilayah Limbang dan Lawas (Brunei)", ["Limbang", "Lawas"]]
  };
  let swk_entries = Object.entries(swk_divs);
  let swk_excl = unionArr(excl_mys, [7615, 6767, 6764, 7324, 6154, 6325, 6344]);
  for (let i = 0; i < swk_entries.length; i++) {
    let [dnm, [endo_swk, pre_nm, pre_endo, brk_nm, brk_endo, members]] = swk_entries[i];
    let dg = await uGeoms(members.map((arg0_m) => mys2_map[arg0_m]));
    if (dg) {
      addEntity(specs, `MANDALA::MYS_SWK_COL_${normKey(dnm).slice(0, 16)}`, 1, [
        { t_start: ts(1368, 1, 1), t_end: ts(1841, 9, 24), geom: dg, name: pre_nm, endonym: pre_endo, adm_level: 1, source: src.nusantara_precolonial },
        { t_start: ts(1841, 9, 24), t_end: ts(1889, 1, 1), geom: dg, name: brk_nm, endonym: brk_endo, adm_level: 1, source: src.british_malaya },
        { t_start: ts(1889, 1, 1), t_end: ts(1963, 9, 16), geom: dg, name: dnm, endonym: endo_swk, adm_level: 1, source: src.british_malaya }
      ], false, false, null, swk_excl);
    }
  }
  let nb_res = {
    "West Coast Residency": ["Residensi Pantai Barat", "Kimanis and Kinabalu Coast (Brunei)", "Pesisir Kimanis dan Kinabalu (Brunei)", ["Kota Kinabalu", "Papar", "Penampang", "Putatan", "Tuaran", "Kota Belud", "Ranau", "Kudat", "Kota Marudu", "Pitas"]],
    "Sandakan Residency": ["Residensi Sandakan", "Kinabatangan and Sugut (Sulu)", "Kinabatangan dan Sugut (Kasultanan Sulu)", ["Sandakan", "Beluran", "Kinabatangan", "Telupid", "Tongod"]],
    "Tawau Residency": ["Residensi Tawau", "Darvel Bay and Tawau (Sulu–Tidong)", "Teluk Darvel dan Tawau (Sulu–Tidung)", ["Tawau", "Lahad Datu", "Kunak", "Semporna", "Kalabakan"]],
    "Interior Residency": ["Residensi Pedalaman", "Padas and Keningau Uplands (Murut)", "Pedalaman Padas dan Keningau", ["Keningau", "Beaufort", "Kuala Penyu", "Sipitang", "Tambunan", "Tenom", "Nabawan"]]
  };
  let nb_entries = Object.entries(nb_res);
  let nb_excl = unionArr(excl_mys, [6773, 7322, 7615, 6767, 6154, 6325, 6344]);
  for (let i = 0; i < nb_entries.length; i++) {
    let [rnm, [endo_nb, pre_nb_nm, pre_nb_endo, members]] = nb_entries[i];
    let rg = await uGeoms(members.map((arg0_m) => mys2_map[arg0_m]));
    if (rg) {
      addEntity(specs, `MANDALA::MYS_NB_COL_${normKey(rnm).slice(0, 16)}`, 1, [
        { t_start: ts(1368, 1, 1), t_end: ts(1888, 5, 12), geom: rg, name: pre_nb_nm, endonym: pre_nb_endo, adm_level: 1, source: src.nusantara_precolonial },
        { t_start: ts(1888, 5, 12), t_end: ts(1963, 9, 16), geom: rg, name: rnm, endonym: endo_nb, adm_level: 1, source: src.british_malaya }
      ], false, false, null, nb_excl);
    }
  }

  //4. Singapore
  let excl_sgp = unionArr(excl_mys, [6693, 7404, 7317, 7344, 6827, 6134, 6145]);
  if (sgp_whole) {
    let ivs_sgp = [{ t_start: ts(1826, 8, 14), t_end: ts(1909, 7, 9), geom: sgp_whole, name: "Singapore (Straits Settlements)", endonym: "Singapura (Negeri-Negeri Selat)", adm_level: 1, source: src.british_malaya, is_island: true }];
    if (p_mal22.Singapore) {
      ivs_sgp.push({ t_start: ts(1909, 7, 9), t_end: ts(1946, 4, 1), geom: p_mal22.Singapore, name: "Settlement of Singapore", endonym: "Singapura (Negeri-Negeri Selat)", adm_level: 1, source: src.malaya_1922, is_island: true });
    } else {
      ivs_sgp.push({ t_start: ts(1909, 7, 9), t_end: ts(1946, 4, 1), geom: sgp_whole, name: "Singapore (Straits Settlements)", endonym: "Singapura (Negeri-Negeri Selat)", adm_level: 1, source: src.british_malaya, is_island: true });
    }
    ivs_sgp.push({ t_start: ts(1963, 9, 16), t_end: ts(1965, 8, 9), geom: sgp_whole, name: "State of Singapore", endonym: "Negeri Singapura", adm_level: 1, source: src.singstat_sgp, is_island: true });
    addEntity(specs, "MANDALA::SGP_SUBADMIN_HIST", 1, ivs_sgp, true, false, null, excl_sgp);
  }
  let sgp_endo = meta.sgp_adm1_endonyms || {};
  let sgp_keys = Object.keys(sgp_raw).sort();
  let sgp_mod_excl = unionArr(excl_sgp, [7464]);
  for (let i = 0; i < sgp_keys.length; i++) {
    let rnm = sgp_keys[i];
    let info = sgp_endo[rnm];
    addEntity(specs, `MANDALA::SGP_ADM1_${normKey(rnm).toUpperCase()}`, 1, [{
      t_start: ts(1965, 8, 9), t_end: END_TS, geom: sgp_raw[rnm], name: info.name, endonym: info.endonym, adm_level: 1, source: src.singstat_sgp, is_island: true
    }], true, false, null, sgp_mod_excl);
  }

  //5. Brunei
  let brn_endo = meta.brn_adm1_endonyms || {};
  let excl_brn = unionArr(excl_mys, [6154, 6325, 6344, 6644, 6773, 7322, 6764, 7324, 7464]);
  let brn_keys = Object.keys(brn_raw).sort();
  for (let i = 0; i < brn_keys.length; i++) {
    let bnm = brn_keys[i];
    addEntity(specs, `MANDALA::BRN_ADM1_${normKey(bnm).toUpperCase()}`, 1, [
      { t_start: ts(1368, 1, 1), t_end: ts(1888, 9, 17), geom: brn_raw[bnm], name: `${bnm} Mukim Province`, endonym: brn_endo[bnm], adm_level: 1, source: src.nusantara_precolonial },
      { t_start: ts(1888, 9, 17), t_end: END_TS, geom: brn_raw[bnm], name: `${bnm} District`, endonym: brn_endo[bnm], adm_level: 1, source: src.deps_brn }
    ], false, false, null, excl_brn);
  }
}


/**
 * Builds Pre-Spanish & Muslim Sultanates, Spanish Philippines 1880, US/Commonwealth, and 1972-2026 Regions+Provinces.
 * @alias mandala.man_mys_phl.buildPhilippinesSpecs
 * @param {Object} arg0_meta
 * @param {Object} arg1_mg
 * @param {Array<Object>} arg2_ohm
 * @param {Array<Object>} arg3_specs
 * @returns {Promise<void>}
 */
async function buildPhilippinesSpecs (arg0_meta, arg1_mg, arg2_ohm, arg3_specs) {
  let meta = arg0_meta;
  let mg = arg1_mg;
  let ohm = arg2_ohm;
  let specs = arg3_specs;
  let src = meta.sources;
  let tables = mc.getMandalaTables();

  let excl_phl = new Set([5626, 7370, 7464, 6764, 7324, 1626]);
  let addEx = (arg0_arr) => new Set(Array.from(excl_phl).concat(arg0_arr));

  //1. Pre-Spanish Polities & Mindanao/Sulu Sultanates
  let p_phl80 = await loadTracedPlate("phl_1880_svg");
  let ohm_by_id = {};
  for (let i = 0; i < ohm.length; i++) ohm_by_id[Math.trunc(ohm[i].ohm_id)] = ohm[i];
  let gOhm = (arg0_id) => (ohm_by_id[arg0_id] ? ohm_by_id[arg0_id].geometry : null);

  let mag_1515 = gOhm(2860766);
  let mag_1616 = gOhm(2860765);
  let mag_1703 = gOhm(2860764);
  let mag_1705 = gOhm(2860763);
  let lanao_g = gOhm(2860735);
  let sulu_1457 = gOhm(2860770);
  let sulu_1703 = gOhm(2860769);

  let mag_ivs_w = [];
  let mag_ivs_e = [];
  let mag_box = GeosFramework.makeBox(121.0, 5.0, 124.55, 9.0);
  let mag_wins = [
    [ts(1515, 1, 1), ts(1616, 1, 1), mag_1515],
    [ts(1616, 1, 1), ts(1703, 1, 1), mag_1616],
    [ts(1703, 1, 1), ts(1705, 1, 1), mag_1703],
    [ts(1705, 1, 1), ts(1861, 1, 1), mag_1705],
    [ts(1861, 1, 1), ts(1898, 8, 13), mag_1705]
  ];
  for (let i = 0; i < mag_wins.length; i++) {
    let [dt0, dt1, mg_raw] = mag_wins[i];
    if (!mg_raw) continue;
    let gw = await safeInter(mg_raw, mag_box);
    let ge = await safeDiff(mg_raw, mag_box);
    if (dt1 <= ts(1861, 1, 1) && gw) {
      mag_ivs_w.push({
        t_start: dt0, t_end: dt1, geom: await simp(gw, 0.0006),
        name: "Lower Maguindanao (Sa-Ilud / Cotabato)", endonym: "Sultanat nu Magindanao (Sa-Ilud)",
        adm_level: 1, source: src.phl_precolonial, is_island: true, allow_remote: true
      });
    }
    if (ge) {
      let g_east = (dt0 >= ts(1848, 1, 1) && p_phl80.Davao) ? await safeDiff(ge, p_phl80.Davao) : ge;
      if (dt0 >= ts(1861, 1, 1) && p_phl80.Cotabato && g_east) g_east = await safeDiff(g_east, p_phl80.Cotabato);
      if (g_east) {
        mag_ivs_e.push({
          t_start: dt0, t_end: dt1, geom: await simp(g_east, 0.0006),
          name: "Upper Maguindanao (Sa-Raya / Buayan)", endonym: "Sultanat nu Magindanao (Sa-Raya / Buayan)",
          adm_level: 1, source: src.phl_precolonial, is_island: true, allow_remote: true
        });
      }
    }
  }
  if (mag_ivs_w.length > 0) addEntity(specs, "MANDALA::PHL_MAGUINDANAO_W", 1, mag_ivs_w, true, true, null, addEx([4374]));
  if (mag_ivs_e.length > 0) addEntity(specs, "MANDALA::PHL_MAGUINDANAO_E", 1, mag_ivs_e, true, true, null, addEx([4374]));

  if (lanao_g) {
    let lan_box = GeosFramework.makeBox(123.0, 7.92, 125.5, 9.0);
    let lan_n = await safeInter(lanao_g, lan_box);
    let lan_s = await safeDiff(lanao_g, lan_box);
    let lan_defs = [
      ["LANAO_N", lan_n, "Northern Lanao Confederation (Bayabao–Balo-i)", "Pat a Pangampong ko Ranao (Bayabao)"],
      ["LANAO_S", lan_s, "Southern Lanao Confederation (Unayan–Masiu)", "Pat a Pangampong ko Ranao (Unayan–Masiu)"]
    ];
    for (let i = 0; i < lan_defs.length; i++) {
      let [lk, lg, lnm, lendo] = lan_defs[i];
      if (lg) {
        addEntity(specs, `MANDALA::PHL_${lk}`, 1, [{
          t_start: ts(1616, 1, 1), t_end: ts(1898, 8, 13), geom: await simp(lg, 0.0006),
          name: lnm, endonym: lendo, adm_level: 1, source: src.phl_precolonial, is_island: true, allow_remote: true
        }], true, true, null, excl_phl);
      }
    }
  }

  let sulu_clip = GeosFramework.makeBox(118.5, 4.4, 122.6, 6.8);
  let sulu_split_box = GeosFramework.makeBox(118.5, 4.4, 120.7, 6.8);
  let sulu_pre_w = [];
  let sulu_pre_e = [];
  let sulu_wins = [[ts(1405, 1, 1), ts(1703, 1, 1), sulu_1457], [ts(1703, 1, 1), ts(1878, 7, 22), sulu_1703]];
  for (let i = 0; i < sulu_wins.length; i++) {
    let [dt0, dt1, sg_raw] = sulu_wins[i];
    if (!sg_raw) continue;
    let sg_phl = await safeInter(sg_raw, sulu_clip);
    if (!sg_phl) continue;
    let sw = await safeInter(sg_phl, sulu_split_box);
    let se = await safeDiff(sg_phl, sulu_split_box);
    if (sw) {
      sulu_pre_w.push({
        t_start: dt0, t_end: dt1, geom: await simp(sw, 0.0005),
        name: "Tawi-Tawi (Sultanate of Sulu)", endonym: "Kasultanan sin Sūg (Tawi-Tawi)",
        adm_level: 1, source: src.phl_precolonial, is_island: true, allow_remote: true
      });
    }
    if (se) {
      sulu_pre_e.push({
        t_start: dt0, t_end: dt1, geom: await simp(se, 0.0005),
        name: "Lupah Sug / Jolo (Sultanate of Sulu)", endonym: "Lūpah Sūg (Kasultanan sin Sūg)",
        adm_level: 1, source: src.phl_precolonial, is_island: true, allow_remote: true
      });
    }
  }
  if (sulu_pre_w.length > 0) addEntity(specs, "MANDALA::PHL_SULU_TAWITAWI", 1, sulu_pre_w, true, true, null, addEx([4374]));
  if (sulu_pre_e.length > 0) addEntity(specs, "MANDALA::PHL_SULU_JOLO", 1, sulu_pre_e, true, true, null, addEx([4374]));

  let pre_phl_regions = [
    ["ILOCOS_PANG", "Caboloan and Ilocos Polities", "Caboloan ken Samtoy", ["Ilocos Norte", "Ilocos Sur", "Abra", "La Union", "Pangasinan", "Bontoc", "Lepanto", "Benguet"], ts(1000, 1, 1), ts(1700, 1, 1)],
    ["CAGAYAN", "Cagayan Valley Polities", "Irraya (Lambak ng Cagayan)", ["Batanes", "Cagayan", "Isabela", "Nueva Vizcaya", "El Principe"], ts(1000, 1, 1), ts(1700, 1, 1)],
    ["TONDO_CEN", "Tondo and Kapampangan Realm", "Lakanato ng Tondo at Kapampangan", ["Zambales", "Tarlac", "Nueva Ecija", "Pampanga", "Bulacan", "Bataan", "Manila"], ts(1000, 1, 1), ts(1700, 1, 1)],
    ["NAMAYAN_ST", "Namayan, Ma-i and Southern Tagalog", "Kaharian ng Namayan at Ma-i", ["Infanta", "Morong", "Laguna", "Cavite", "Batangas", "Tayabas", "Mindoro", "Romblon", "Calamianes", "Paragua (Palawan)"], ts(1000, 1, 1), ts(1700, 1, 1)],
    ["IBALON", "Ibalon (Bicol Polities)", "Ibalong (Kabikolan)", ["Camarines Norte", "Camarines Sur", "Albay", "Burias", "Masbate and Ticao"], ts(1000, 1, 1), ts(1700, 1, 1)],
    ["PANAY", "Madya-as Confederation (Panay)", "Kumpederasyon ng Madya-as (Panay)", ["Capiz", "Antique", "Iloilo", "Concepcion"], ts(1000, 1, 1), ts(1700, 1, 1)],
    ["BUGLAS", "Buglas and Escalante (Negros)", "Buglas (Negros)", ["Negros", "Escalante"], ts(1000, 1, 1), ts(1700, 1, 1)],
    ["SUGBU", "Sugbu and Bohol Rajahnates", "Kaharian sa Sugbu ug Bohol", ["Cebu", "Bohol"], ts(1000, 1, 1), ts(1700, 1, 1)],
    ["VIS_EAST", "Leyte and Samar Waray Polities", "Kandaya (Leyte–Samar)", ["Samar", "Leyte"], ts(1000, 1, 1), ts(1700, 1, 1)],
    ["BUTUAN", "Butuan and Caraga Realm", "Kaharian sa Butuan", ["Surigao", "Misamis", "Davao"], ts(1000, 1, 1), ts(1700, 1, 1)]
  ];
  let pre_phl_ex = addEx([4349, 4362, 3968, 4603, 3175]);
  for (let i = 0; i < pre_phl_regions.length; i++) {
    let [pk, pnm, pendo, members, pt0, pt1] = pre_phl_regions[i];
    let pg = await uGeoms(members.map((arg0_m) => p_phl80[arg0_m]).filter(Boolean));
    if (pg) {
      let rem = pk === "CAGAYAN" || pk === "NAMAYAN_ST";
      addEntity(specs, `MANDALA::PHL_PRE_${pk}`, 1, [{
        t_start: pt0, t_end: pt1, geom: pg, name: pnm, endonym: pendo, adm_level: 1, source: src.phl_precolonial, is_island: true, allow_remote: rem
      }], true, rem, null, pre_phl_ex);
    }
  }

  //2. Spanish Philippines 1880
  let ph80_meta = meta.phl_1880_endonyms || {};
  let indep_1800_mask = await uGeoms([mag_1705, lanao_g, sulu_1703].filter(Boolean));
  let non_isl_80 = new Set(["Cagayan", "Isabela", "Nueva Vizcaya", "El Principe", "Nueva Ecija", "Tarlac", "Pampanga", "Bulacan", "Manila", "Morong", "Laguna", "Cavite", "Batangas", "Tayabas"]);
  let rem_80 = new Set(["Batanes", "Sulu", "Paragua (Palawan)", "Calamianes", "Basilan", "Cotabato", "Davao"]);
  let ph80_ex = addEx([4349, 4362, 3968, 4603]);
  let ph80_keys = Object.keys(p_phl80).sort();
  for (let i = 0; i < ph80_keys.length; i++) {
    let raw_nm = ph80_keys[i];
    let pg = p_phl80[raw_nm];
    let info = ph80_meta[raw_nm];
    let is_isl = !non_isl_80.has(raw_nm);
    let allow_rem = rem_80.has(raw_nm);
    let t0 = ts(1700, 1, 1);
    if (raw_nm === "Cotabato") t0 = ts(1861, 1, 1);
    else if (raw_nm === "Davao" || raw_nm === "Basilan") t0 = ts(1848, 1, 1);
    else if (raw_nm === "Sulu") t0 = ts(1878, 7, 22);

    if ((raw_nm === "Zamboanga" || raw_nm === "Misamis" || raw_nm === "Surigao") && indep_1800_mask) {
      let pg_pre61 = await safeDiff(pg, indep_1800_mask);
      let ivs_80 = [];
      if (pg_pre61) {
        ivs_80.push({ t_start: ts(1700, 1, 1), t_end: ts(1861, 1, 1), geom: await simp(pg_pre61, 0.0005), name: info.name, endonym: info.endonym, adm_level: 1, source: src.phl_1880, is_island: is_isl, allow_remote: allow_rem });
      }
      ivs_80.push({ t_start: ts(1861, 1, 1), t_end: ts(1898, 8, 13), geom: pg, name: info.name, endonym: info.endonym, adm_level: 1, source: src.phl_1880, is_island: is_isl, allow_remote: allow_rem });
      addEntity(specs, `MANDALA::PHL_1880_${normKey(raw_nm).toUpperCase()}`, 1, ivs_80, is_isl, allow_rem, null, ph80_ex);
    } else {
      addEntity(specs, `MANDALA::PHL_1880_${normKey(raw_nm).toUpperCase()}`, 1, [{
        t_start: t0, t_end: ts(1898, 8, 13), geom: pg, name: info.name, endonym: info.endonym, adm_level: 1, source: src.phl_1880, is_island: is_isl, allow_remote: allow_rem
      }], is_isl, allow_rem, null, ph80_ex);
    }
  }

  //3. Modern Philippines 17 Regions & 85 Provinces
  let simpDict = async (arg0_m, arg1_tol) => {
    let out = {};
    let ents = Object.entries(arg0_m || {});
    for (let i = 0; i < ents.length; i++) out[ents[i][0]] = await simp(ents[i][1], arg1_tol);
    return out;
  };
  let phl_adm1 = await simpDict((mg.gb_adm1 || {}).PHL, 0.0005);
  let phl_adm2_raw = await simpDict(mg.phl_adm2, 0.0004);
  let phl_provs = {};
  let ncr_dists = {};
  let mag_splits = {};
  let p2_entries = Object.entries(phl_adm2_raw);
  for (let i = 0; i < p2_entries.length; i++) {
    let [k, g] = p2_entries[i];
    if (k === "Maguindanao del Norte" || k === "Maguindanao del Sur") mag_splits[k] = g;
    else if (k.startsWith("NCR")) ncr_dists[k] = g;
    else if (k === "City of Isabela") phl_provs.Basilan = await uGeoms([phl_provs.Basilan, g]);
    else if (k === "Cotabato City") phl_provs.Maguindanao = await uGeoms([phl_provs.Maguindanao, g]);
    else phl_provs[k] = await uGeoms([phl_provs[k], g]);
  }

  let ph1_endo = meta.phl_adm1_endonyms || {};
  let st_1972 = await uGeoms([phl_adm1.Calabarzon, phl_adm1.Mimaropa, phl_adm1.NCR]);
  let st_1975 = await uGeoms([phl_adm1.Calabarzon, phl_adm1.Mimaropa]);
  addEntity(specs, "MANDALA::PHL_REG_SOUTHERN_TAGALOG", 1, [
    { t_start: ts(1972, 9, 24), t_end: ts(1975, 11, 7), geom: st_1972, name: "Southern Tagalog Region", endonym: "Rehiyon ng Timog Katagalugan", adm_level: 1, source: src.psa_phl, is_island: true },
    { t_start: ts(1975, 11, 7), t_end: ts(2002, 5, 17), geom: st_1975, name: "Southern Tagalog Region", endonym: "Rehiyon ng Timog Katagalugan", adm_level: 1, source: src.psa_phl, is_island: true }
  ], true, false, null, excl_phl);

  let phl1_keys = Object.keys(phl_adm1).sort();
  let rem_regs = new Set(["Mimaropa", "Cagayan Valley", "Zamboanga Peninsula", "ARMM"]);
  for (let i = 0; i < phl1_keys.length; i++) {
    let rnm = phl1_keys[i];
    let rg = phl_adm1[rnm];
    let info = ph1_endo[rnm];
    if (rnm === "ARMM") {
      addEntity(specs, "MANDALA::PHL_REG_BARMM", 1, [
        { t_start: ts(1989, 8, 1), t_end: ts(2019, 2, 26), geom: rg, name: "Autonomous Region in Muslim Mindanao", endonym: "Awtonomong Rehiyon sa Muslim Mindanao", adm_level: 1, source: src.psa_phl, is_island: true, allow_remote: true },
        { t_start: ts(2019, 2, 26), t_end: END_TS, geom: rg, name: info.name, endonym: info.endonym, adm_level: 1, source: src.psa_phl, is_island: true, allow_remote: true }
      ], true, true, null, excl_phl);
      continue;
    }
    let t0 = ts(1972, 9, 24);
    if (rnm === "Calabarzon" || rnm === "Mimaropa") t0 = ts(2002, 5, 17);
    else if (rnm === "NCR") t0 = ts(1975, 11, 7);
    else if (rnm === "CAR") t0 = ts(1987, 7, 15);
    else if (rnm === "Caraga") t0 = ts(1995, 2, 23);
    let allow_rem = rem_regs.has(rnm);
    addEntity(specs, `MANDALA::PHL_REG_${normKey(rnm).toUpperCase()}`, 1, [{
      t_start: t0, t_end: END_TS, geom: rg, name: info.name, endonym: info.endonym, adm_level: 1, source: src.psa_phl, is_island: true, allow_remote: allow_rem
    }], true, allow_rem, null, excl_phl);
  }

  let phl_splits = tables.phl_splits || [];
  let split_start = {};
  let ch_by_par = {};
  for (let i = 0; i < phl_splits.length; i++) {
    let [y, m, d, ch, par] = phl_splits[i];
    let t_s = ts(y, m, d);
    split_start[ch] = t_s;
    if (!ch_by_par[par]) ch_by_par[par] = [];
    ch_by_par[par].push([t_s, ch]);
  }
  let phl_prov_endo_map = meta.phl_prov_endonyms || {};
  let phlProvEndo = (arg0_nm) => phl_prov_endo_map[arg0_nm] || `Lalawigan ng ${arg0_nm}`;
  let t_reg = ts(1972, 9, 24);
  let t_us = ts(1898, 8, 13);
  let ncr_union = await uGeoms(Object.values(ncr_dists));
  let rem_prov_keys = new Set(["Batanes", "Palawan", "Sulu", "Tawi-Tawi", "Basilan", "Mindoro", "Zamboanga", "Surigao", "Davao"]);

  function emitPhlProv (arg0_key, arg1_segs) {
    let ivs = [];
    let allow_rem = rem_prov_keys.has(arg0_key);
    for (let i = 0; i < arg1_segs.length; i++) {
      let [sa, sb, sg, nm, endo] = arg1_segs[i];
      if (sa < t_reg && t_reg < sb) {
        ivs.push({ t_start: sa, t_end: t_reg, geom: sg, name: nm, endonym: endo, adm_level: 1, source: src.psa_phl, is_island: true, allow_remote: allow_rem });
        ivs.push({ t_start: t_reg, t_end: sb, geom: sg, name: nm, endonym: endo, adm_level: 2, source: src.psa_phl, is_island: true, allow_remote: allow_rem });
      } else {
        let alvl = sb <= t_reg ? 1 : 2;
        ivs.push({ t_start: sa, t_end: sb, geom: sg, name: nm, endonym: endo, adm_level: alvl, source: src.psa_phl, is_island: true, allow_remote: allow_rem });
      }
    }
    let adm_base = ivs[0].adm_level;
    addEntity(specs, `MANDALA::PHL_PROV_${normKey(arg0_key).toUpperCase()}`, adm_base, ivs, true, allow_rem, null, excl_phl);
  }

  let phl_unified_parents = [
    ["Misamis", ts(1929, 11, 2), ["Misamis Occidental", "Misamis Oriental", "Camiguin"]],
    ["Mindoro", ts(1950, 6, 13), ["Occidental Mindoro", "Oriental Mindoro"]],
    ["Zamboanga", ts(1952, 6, 6), ["Zamboanga del Norte", "Zamboanga del Sur", "Zamboanga Sibugay", "Basilan"]],
    ["Lanao", ts(1959, 5, 22), ["Lanao del Norte", "Lanao del Sur"]],
    ["Surigao", ts(1960, 6, 19), ["Surigao del Norte", "Surigao del Sur", "Dinagat Islands"]],
    ["Davao", ts(1967, 5, 8), ["Davao del Norte", "Davao del Sur", "Davao Oriental", "Compostela Valley", "Davao Occidental"]],
    ["Agusan", ts(1967, 6, 17), ["Agusan del Norte", "Agusan del Sur"]]
  ];
  for (let i = 0; i < phl_unified_parents.length; i++) {
    let [unm, t_spl, parts] = phl_unified_parents[i];
    let ug = await uGeoms(parts.map((arg0_p) => phl_provs[arg0_p]).filter(Boolean));
    if (ug) emitPhlProv(unm, [[t_us, t_spl, ug, unm, phlProvEndo(unm)]]);
  }
  split_start["Misamis Occidental"] = ts(1929, 11, 2);
  split_start["Misamis Oriental"] = ts(1929, 11, 2);
  split_start["Occidental Mindoro"] = ts(1950, 6, 13);
  split_start["Oriental Mindoro"] = ts(1950, 6, 13);
  split_start["Zamboanga del Norte"] = ts(1952, 6, 6);
  split_start["Zamboanga del Sur"] = ts(1952, 6, 6);
  split_start["Lanao del Norte"] = ts(1959, 5, 22);
  split_start["Lanao del Sur"] = ts(1959, 5, 22);
  split_start["Surigao del Norte"] = ts(1960, 6, 19);
  split_start["Surigao del Sur"] = ts(1960, 6, 19);
  split_start["Davao del Norte"] = ts(1967, 5, 8);
  split_start["Davao Oriental"] = ts(1967, 5, 8);
  split_start["Davao del Sur"] = ts(1967, 5, 8);
  split_start["Agusan del Norte"] = ts(1967, 6, 17);
  split_start["Agusan del Sur"] = ts(1967, 6, 17);

  let prov_keys = Object.keys(phl_provs).sort();
  for (let i = 0; i < prov_keys.length; i++) {
    let pnm = prov_keys[i];
    let pg = phl_provs[pnm];
    if (pnm === "Maguindanao") {
      emitPhlProv("Maguindanao", [[ts(1973, 11, 22), ts(2022, 9, 18), pg, "Maguindanao", "Lalawigan ng Maguindanao"]]);
      continue;
    }
    if (pnm === "Quezon") {
      let g_pre79 = await uGeoms([pg, phl_provs.Aurora]);
      let t_q = ts(1946, 9, 7);
      emitPhlProv("Quezon", [
        [t_us, t_q, g_pre79, "Tayabas", "Lalawigan ng Tayabas"],
        [t_q, ts(1979, 8, 13), g_pre79, "Quezon", "Lalawigan ng Quezon"],
        [ts(1979, 8, 13), END_TS, pg, "Quezon", "Lalawigan ng Quezon"]
      ]);
      continue;
    }
    if (pnm === "Compostela Valley") {
      emitPhlProv(pnm, [
        [ts(1998, 3, 7), ts(2019, 12, 7), pg, "Compostela Valley", "Lalawigan ng Lambak ng Compostela"],
        [ts(2019, 12, 7), END_TS, pg, "Davao de Oro", "Lalawigan ng Davao de Oro"]
      ]);
      continue;
    }
    if (pnm === "Rizal") {
      let g_pre75 = await uGeoms([pg, ncr_union]);
      emitPhlProv("Rizal", [
        [t_us, ts(1975, 11, 7), g_pre75, "Rizal", "Lalawigan ng Rizal"],
        [ts(1975, 11, 7), END_TS, pg, "Rizal", "Lalawigan ng Rizal"]
      ]);
      continue;
    }

    let t0 = split_start[pnm] !== undefined ? split_start[pnm] : t_us;
    if (ch_by_par[pnm]) {
      let evs = ch_by_par[pnm].slice().sort((a, b) => a[0] - b[0]);
      let all_desc = evs.slice();
      if (pnm === "Cotabato") all_desc.push([ts(1992, 3, 16), "Sarangani"]);
      else if (pnm === "Mountain Province") all_desc.push([ts(1995, 2, 14), "Apayao"]);
      else if (pnm === "Davao del Norte") all_desc.push([ts(2013, 10, 28), "Davao Occidental"]);
      let pt_set = new Set([t0, END_TS]);
      for (let x = 0; x < evs.length; x++) if (evs[x][0] > t0) pt_set.add(evs[x][0]);
      let pts = Array.from(pt_set).sort((a, b) => a - b);
      let segs = [];
      for (let x = 0; x < pts.length - 1; x++) {
        let [sa, sb] = [pts[x], pts[x + 1]];
        let use_evs = (
          (pnm === "Cotabato" && sa >= ts(1966, 7, 18))
          || (pnm === "Mountain Province" && sa >= ts(1966, 6, 18))
          || (pnm === "Davao del Norte" && sa >= ts(1967, 5, 8))
        ) ? evs : all_desc;
        let active_ch = use_evs.filter(([dt, ch]) => sa < dt && phl_provs[ch]).map(([, ch]) => phl_provs[ch]);
        let cur_g = await uGeoms([pg].concat(active_ch));
        segs.push([sa, sb, cur_g, pnm, phlProvEndo(pnm)]);
      }
      emitPhlProv(pnm, segs);
    } else {
      emitPhlProv(pnm, [[t0, END_TS, pg, pnm, phlProvEndo(pnm)]]);
    }
  }

  let mag_keys = Object.keys(mag_splits).sort();
  for (let i = 0; i < mag_keys.length; i++) {
    let mnm = mag_keys[i];
    addEntity(specs, `MANDALA::PHL_PROV_${normKey(mnm).toUpperCase()}`, 2, [{
      t_start: ts(2022, 9, 18), t_end: END_TS, geom: mag_splits[mnm], name: mnm, endonym: phlProvEndo(mnm), adm_level: 2, source: src.psa_phl, is_island: true
    }], true, false, null, excl_phl);
  }

  let ncr_names = {
    "NCR, City of Manila, First District": ["Manila (First NCR District)", "Unang Distrito ng Kalakhang Maynila (Maynila)"],
    "NCR, Second District": ["Eastern Manila (Second NCR District)", "Ikalawang Distrito ng Kalakhang Maynila"],
    "NCR, Third District": ["Northern Manila (Third NCR District)", "Ikatlong Distrito ng Kalakhang Maynila"],
    "NCR, Fourth District": ["Southern Manila (Fourth NCR District)", "Ikaapat na Distrito ng Kalakhang Maynila"]
  };
  let ncr_keys = Object.keys(ncr_dists).sort();
  for (let i = 0; i < ncr_keys.length; i++) {
    let raw_k = ncr_keys[i];
    let [disp_n, endo_n] = ncr_names[raw_k];
    addEntity(specs, `MANDALA::PHL_NCR_${normKey(disp_n).slice(0, 18)}`, 2, [{
      t_start: ts(1975, 11, 7), t_end: END_TS, geom: ncr_dists[raw_k], name: disp_n, endonym: endo_n, adm_level: 2, source: src.psa_phl, is_island: true
    }], true, false, null, excl_phl);
  }
}

module.exports = {
  buildMalaysiaSgpBrnSpecs,
  buildPhilippinesSpecs
};
