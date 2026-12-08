//Import libraries
let lib = require("../region_extractor_lib.js");
let jh = require("./jag_helpers.js");

let approxKm2 = lib.approxKm2;
let GeosFramework = lib.GeosFramework;
let uf_time = lib.uf_time;

/**
 * Builds JAGUAR Section 1 (Pre-Columbian) and Section 2A (Colonial ADM1) entities.
 * @alias jaguar.jag_precol_col_adm1.buildPrecolAndColAdm1
 * @param {Object} arg0_ctx
 * @returns {Promise<Object>}
 */
async function buildPrecolAndColAdm1 (arg0_ctx) {
  //Convert from parameters
  let ctx = arg0_ctx;

  //Declare local instance variables.
  let C = ctx.data.countries;
  let data = ctx.data;
  let defacto_idx = ctx.defacto_idx;
  let emit = ctx.emit;
  let gb1 = data.gb_adm1;
  let ISL = data.islands;
  let meta = ctx.meta;
  let precol_meta = meta.precol_names || {};
  let srcs = meta.sources;
  let tables = ctx.tables || {};

  let cleanPrecolLabel = (arg0_raw, arg1_aztec) => {
    let raw_s = String(arg0_raw || "").trim();
    let m = precol_meta[raw_s];
    if (m) return [m.name, m.endonym];
    let clean_en = raw_s.replace(/\s*&\s*/g, " and ");
    clean_en = clean_en.replace(/^Senorio de /, "Lordship of ");
    clean_en = clean_en.replace(/^Senorios /, "Lordships of ");
    clean_en = clean_en.replace(/^Republica de /, "Republic of ");
    let endo_base = raw_s.replace(/\s*\([^)]*\)/g, "").trim();
    let endo = endo_base.replace(/\s*&\s*/g, arg1_aztec ? " ihuan " : " yéetel ").trim();
    endo = endo.replace("Senorio de ", "").replace("Senorios ", "").replace("Republica de ", "").trim();
    return [clean_en, endo];
  };

  // 1A. Maya & Mesoamerican Sequenced Plates
  let azt_by_nk = {};
  for (let i = 0; i < data.aztec_1519.length; i++) {
    let f = data.aztec_1519[i];
    azt_by_nk[jh.normKey(f.name)] = f.geom;
  }
  let meso_by_nk = new Map();
  for (let i = 0; i < data.mesoamerica_16c.length; i++) {
    let mf = data.mesoamerica_16c[i];
    let mk = jh.normKey(mf.name);
    if (!meso_by_nk.has(mk)) meso_by_nk.set(mk, []);
    meso_by_nk.get(mk).push(mf.geom);
  }
  let acuna_by_nk = {};
  for (let i = 0; i < data.acuna_polys.length; i++) {
    let ap = data.acuna_polys[i];
    acuna_by_nk[jh.normKey(ap.name)] = ap.geom;
  }

  let pickAzt = (arg0_keys) => {
    let out = [];
    for (let i = 0; i < arg0_keys.length; i++) {
      if (azt_by_nk[arg0_keys[i]]) out.push(azt_by_nk[arg0_keys[i]]);
    }
    return out;
  };

  let totonac_parts = pickAzt(["tlatlauhquitepec", "tlapacoyan", "tetzapotitlan", "tochpan tuxpan", "cuauhtochco huatusco", "cuetlaxtlan"]);
  if (acuna_by_nk.totonacapan) totonac_parts.push(acuna_by_nk.totonacapan);
  let totonac_west = await jh.safeUnion(totonac_parts);

  let zapotec_parts = pickAzt(["coyolapan", "coixtlahuacan", "tepeyacac tepeaca"]).concat(meso_by_nk.get("za achila o tehuantepec") || []);
  let zapotec_west = await jh.safeUnion(zapotec_parts);

  let mixtec_parts = pickAzt(["tlachquiauhco tlaxiaco", "yohualtepec yoaltepec"]);
  let mix_keys = ["la mixteca", "mixteca alta", "mixteca baja"];
  for (let i = 0; i < mix_keys.length; i++) {
    if (acuna_by_nk[mix_keys[i]]) mixtec_parts.push(acuna_by_nk[mix_keys[i]]);
  }
  let mixtec_west = await jh.safeUnion(mixtec_parts);

  let teotihuacan_west = await jh.safeUnion(pickAzt([
    "acolman", "texcoco acolhuacan", "mexico tenochtitlan", "citlaltepec",
    "cuauhtitlan cuauhuacan petlacalco", "tlacopan tacuba toluca",
    "atotonilco el grande", "atotonilco de tula", "axocopan", "hueypoxtla",
    "chalco atenco", "huaxtepec oaxtepec cuauhnahuac", "xilotepec"
  ]));

  let skip_maya1221_west = new Set([
    "zapotecs papaloapan sierra", "mixtecs", "tehuacan popoloca", "huaxteques", "papantla"
  ]);
  let maya_1221_healed = [];
  for (let i = 0; i < data.maya_1221_1441ce.length; i++) {
    let f = data.maya_1221_1441ce[i];
    let fnk = jh.normKey(f.name);
    if (skip_maya1221_west.has(fnk)) continue;
    let fg = f.geom;
    if (fnk === "totonacapan zempoala veracruz") {
      let pap_f = data.maya_1221_1441ce.find((arg0_x) => jh.normKey(arg0_x.name) === "papantla");
      let pap_g = pap_f ? pap_f.geom : null;
      fg = await jh.safeUnion([fg, pap_g, totonac_west].filter(Boolean));
    } else if (fnk === "oaxaca") {
      let fb = GeosFramework.bounds(fg);
      if (fb && fb[0] <= -96.5 && zapotec_west) fg = await jh.safeUnion([fg, zapotec_west]);
    }
    maya_1221_healed.push({ id: f.id, name: f.name, geom: fg });
  }

  let healEarlyMayaPlate = async (arg0_feats) => {
    let out_f = [];
    for (let i = 0; i < arg0_feats.length; i++) {
      let f = arg0_feats[i];
      let fg = f.geom;
      let fnk = jh.normKey(f.name);
      let fb = GeosFramework.bounds(fg);
      if (fb && fb[0] <= -96.5) {
        if (fnk.indexOf("teotihuacan") !== -1 && teotihuacan_west) {
          fg = await jh.safeUnion([fg, teotihuacan_west]);
        } else if ((fnk.indexOf("veracruz") !== -1 || fnk.indexOf("olmeques") !== -1) && totonac_west) {
          fg = await jh.safeUnion([fg, totonac_west]);
        } else if ((fnk.indexOf("zapotec") !== -1 || fnk.indexOf("otomangues") !== -1 || fnk.indexOf("chontal") !== -1) && zapotec_west) {
          fg = await jh.safeUnion([fg, zapotec_west]);
        } else if (fnk.indexOf("mixteq") !== -1 && mixtec_west) {
          fg = await jh.safeUnion([fg, mixtec_west]);
        } else if (fnk.indexOf("tehuacan") !== -1 || fnk.indexOf("popoloca") !== -1) {
          let teot_g = await jh.safeUnion((meso_by_nk.get("teotitlan") || []).concat(meso_by_nk.get("zoquitlan") || []));
          if (teot_g) fg = await jh.safeUnion([fg, teot_g]);
        }
      }
      out_f.push({ id: f.id, name: f.name, geom: fg });
    }
    return out_f;
  };

  let plate_eras = [
    ["MAYA600BCE", await healEarlyMayaPlate(data.maya_600bce), uf_time.dateToTs(-600, 1, 1), uf_time.dateToTs(100, 1, 1), srcs.maya_plates_svg],
    ["MAYA100CE", await healEarlyMayaPlate(data.maya_100_200ce), uf_time.dateToTs(100, 1, 1), uf_time.dateToTs(300, 1, 1), srcs.maya_plates_svg],
    ["MAYA300CE", await healEarlyMayaPlate(data.maya_300ce), uf_time.dateToTs(300, 1, 1), uf_time.dateToTs(535, 1, 1), srcs.maya_plates_svg],
    ["MAYA535CE", await healEarlyMayaPlate(data.maya_535ce), uf_time.dateToTs(535, 1, 1), uf_time.dateToTs(900, 1, 1), srcs.maya_plates_svg],
    ["MAYA1221", maya_1221_healed, uf_time.dateToTs(1221, 1, 1), uf_time.dateToTs(1441, 1, 1), srcs.maya_plates_svg]
  ];
  for (let i = 0; i < plate_eras.length; i++) {
    let [tag, feats, t0, t1, src_u] = plate_eras[i];
    let seen_plate = [];
    for (let x = 0; x < feats.length; x++) {
      let f = feats[x];
      let fg_clean = seen_plate.length > 0 ? await jh.safeDiff(f.geom, await jh.safeUnion(seen_plate)) : f.geom;
      if (!fg_clean || (await approxKm2(fg_clean)) < 15.0) continue;
      seen_plate.push(fg_clean);
      let [nm, endo] = cleanPrecolLabel(f.name, false);
      await emit(
        `JAGUAR::${tag}_${String(f.id).padStart(2, "0")}`, 1,
        [{ t_start: t0, t_end: t1, geom: fg_clean, name: nm, endonym: endo, adm_level: 1, source: src_u }]
      );
    }
  }

  // 1B. Toltec Culture Plate (900..1168 / 1221)
  let toltec_t0 = uf_time.dateToTs(900, 1, 1);
  let toltec_core_end = uf_time.dateToTs(1168, 1, 1);
  let toltec_maya_end = uf_time.dateToTs(1221, 1, 1);
  let toltec_core_mask = null;
  let toltec_full_mask = await jh.safeUnion(data.toltec_1000ce.map((arg0_f) => arg0_f.geom));
  for (let i = 0; i < data.toltec_1000ce.length; i++) {
    let f = data.toltec_1000ce[i];
    let [nm, endo] = cleanPrecolLabel(f.name, false);
    let is_core = jh.normKey(f.name).indexOf("core") !== -1;
    if (is_core) toltec_core_mask = f.geom;
    await emit(
      `JAGUAR::TOLTEC_${String(f.id).padStart(2, "0")}`, 1,
      [{
        t_start: toltec_t0,
        t_end: is_core ? toltec_core_end : toltec_maya_end,
        geom: f.geom,
        name: nm,
        endonym: endo,
        adm_level: 1,
        source: srcs.toltec_svg
      }]
    );
  }

  // 1C. Aztec Empire 1519 & Yucatan Cacicazgos
  let enclaves_1519 = new Set(["senorio de metztitlan", "republica de tlaxcala", "senorio de teotitlan", "yopitzinco"]);
  let aztec_union = await jh.safeUnion(data.aztec_1519.map((arg0_f) => arg0_f.geom));
  for (let i = 0; i < data.aztec_1519.length; i++) {
    let f = data.aztec_1519[i];
    let nk = jh.normKey(f.name);
    let [clean_nm, endo] = cleanPrecolLabel(f.name, true);
    let is_enclave = enclaves_1519.has(nk);
    let t0_a = (nk.indexOf("xoconochco") !== -1) ? uf_time.dateToTs(1515, 1, 1) : uf_time.dateToTs(1441, 1, 1);
    let iv = {
      t_start: t0_a,
      t_end: uf_time.dateToTs(1521, 8, 13),
      geom: f.geom,
      name: is_enclave ? clean_nm : `Aztec Province of ${clean_nm}`,
      endonym: endo,
      adm_level: 1,
      source: srcs.aztec_svg
    };
    if (!is_enclave) iv.state_id_override = 4017;
    await emit(`JAGUAR::AZT1519_${String(f.id).padStart(2, "0")}`, 1, [iv]);
  }

  let yuc_union = await jh.safeUnion(data.yucatan_1500.map((arg0_f) => arg0_f.geom));
  for (let i = 0; i < data.yucatan_1500.length; i++) {
    let f = data.yucatan_1500[i];
    let [nm, endo] = cleanPrecolLabel(f.name, false);
    await emit(
      `JAGUAR::YUC1500_${String(f.id).padStart(2, "0")}`, 1,
      [{
        t_start: uf_time.dateToTs(1441, 1, 1),
        t_end: uf_time.dateToTs(1542, 1, 6),
        geom: f.geom,
        name: nm,
        endonym: endo,
        adm_level: 1,
        source: srcs.yucatan_svg
      }]
    );
  }

  // 1D. Mesoamerica Pre-Hispanic Regional Polities
  let maya_1221_union = await jh.safeUnion(maya_1221_healed.map((arg0_f) => arg0_f.geom));
  let late_1441_union = await jh.safeUnion([aztec_union, yuc_union]);
  let peten_late_keys = new Set(["tah itza", "kowoj", "mopanes", "yalain"]);
  let yts_1500 = uf_time.dateToTs(1500, 7, 1);
  let pur_box = GeosFramework.makeBox(-102.3, 17.75, -101.0, 18.45);
  let pur_cands = defacto_idx.queryActiveCandidates(pur_box, yts_1500, 0.0);
  let pur_parts = [];
  for (let i = 0; i < pur_cands.length; i++) {
    let [iv, g] = pur_cands[i];
    if (Number(iv.state_id) === 3631 && (await GeosFramework.intersects(g, pur_box))) {
      let gc = await jh.safeClip(g, pur_box);
      if (gc) pur_parts.push(gc);
    }
  }
  let s3631_pur_patch = await jh.safeUnion(pur_parts);
  let meso_union_all = await jh.safeUnion(
    data.mesoamerica_16c.filter((arg0_f) => jh.normKey(arg0_f.name) !== "excan tlahtoloyan").map((arg0_f) => arg0_f.geom)
  );
  let toltec_maya_only = await jh.safeDiff(toltec_full_mask, toltec_core_mask);

  for (let i = 0; i < data.mesoamerica_16c.length; i++) {
    let f = data.mesoamerica_16c[i];
    let nk = jh.normKey(f.name);
    let [nm, endo] = cleanPrecolLabel(f.name, false);
    if (nk === "excan tlahtoloyan") continue;
    let fg_base = f.geom;
    if (nk.indexOf("irechecua tzintzuntzani") !== -1 && s3631_pur_patch) {
      let pur_ext = await jh.safeDiff(s3631_pur_patch, await jh.safeUnion([meso_union_all, aztec_union].filter(Boolean)));
      if (pur_ext && (await approxKm2(pur_ext)) >= 10.0) {
        fg_base = await jh.safeUnion([fg_base, pur_ext]);
      }
    }
    let ivs = [];
    let g_900 = await jh.safeDiff(fg_base, toltec_full_mask);
    if (g_900 && (await GeosFramework.area(g_900)) >= 0.01) {
      ivs.push({ t_start: toltec_t0, t_end: toltec_core_end, geom: g_900, name: nm, endonym: endo, adm_level: 1, source: srcs.mesoamerica_svg });
    }
    let g_1168 = await jh.safeDiff(fg_base, toltec_maya_only);
    if (g_1168 && (await GeosFramework.area(g_1168)) >= 0.01) {
      ivs.push({ t_start: toltec_core_end, t_end: toltec_maya_end, geom: g_1168, name: nm, endonym: endo, adm_level: 1, source: srcs.mesoamerica_svg });
    }
    let g_1221 = await jh.safeDiff(fg_base, maya_1221_union);
    if (g_1221 && (await GeosFramework.area(g_1221)) >= 0.01) {
      ivs.push({ t_start: toltec_maya_end, t_end: uf_time.dateToTs(1441, 1, 1), geom: g_1221, name: nm, endonym: endo, adm_level: 1, source: srcs.mesoamerica_svg });
    }
    let g_1441 = await jh.safeDiff(fg_base, late_1441_union);
    if (g_1441 && (await GeosFramework.area(g_1441)) >= 0.01) {
      let t_pre_end = uf_time.dateToTs(1524, 1, 1);
      if (peten_late_keys.has(nk)) {
        t_pre_end = uf_time.dateToTs(1535, 10, 12);
      } else if (nk.indexOf("xoconochco") !== -1) {
        t_pre_end = uf_time.dateToTs(1515, 1, 1);
      }
      ivs.push({ t_start: uf_time.dateToTs(1441, 1, 1), t_end: t_pre_end, geom: g_1441, name: nm, endonym: endo, adm_level: 1, source: srcs.mesoamerica_svg });
    }
    if (ivs.length > 0) await emit(`JAGUAR::MESO16C_${String(f.id).padStart(3, "0")}`, 1, ivs);
  }

  // 1E. Pre-Columbian Caribbean
  let taino_diacritics = {
    "Cacicazgo de Marien": ["Marién Chiefdom", "Cacicazgo de Marién"],
    "Cacicazgo de Magua": ["Maguá Chiefdom", "Cacicazgo de Maguá"],
    "Cacicazgo de Maguana": ["Maguana Chiefdom", "Cacicazgo de Maguana"],
    "Cacicazgo de Jaragua": ["Jaragua Chiefdom", "Cacicazgo de Jaragua"],
    "Cacicazgo de Higuey": ["Higüey Chiefdom", "Cacicazgo de Higüey"]
  };
  for (let i = 0; i < data.taino_1500.length; i++) {
    let f = data.taino_1500[i];
    let pair = taino_diacritics[f.name] || [f.name, f.name];
    await emit(
      `JAGUAR::TAINO_${String(f.id).padStart(2, "0")}`, 1,
      [{
        t_start: uf_time.dateToTs(1400, 1, 1),
        t_end: uf_time.dateToTs(1515, 1, 1),
        geom: f.geom,
        name: pair[0],
        endonym: pair[1],
        adm_level: 1,
        source: srcs.taino_svg,
        state_id_override: 1453
      }],
      true, true
    );
  }

  if (ISL.PRI) {
    await emit(
      "JAGUAR::PRE_PRI_BORIKEN", 1,
      [{
        t_start: uf_time.dateToTs(1000, 1, 1),
        t_end: uf_time.dateToTs(1509, 1, 1),
        geom: ISL.PRI,
        name: "Borikén Taíno Chiefdoms",
        endonym: "Borikén",
        adm_level: 1,
        source: srcs.taino_svg,
        state_id_override: 1453
      }],
      true, true
    );
  }

  let kalinago_islands = tables.kalinago_islands || [
    ["DMA", "Waitikubuli (Dominica) Kalinago", "Waitikubuli", 1701, 2067],
    ["LCA", "Hewanorra (Saint Lucia) Kalinago", "Hewanorra", 1701, 2067],
    ["VCT", "Yurumein (Saint Vincent) Kalinago", "Yurumein", 1701, 2067],
    ["GRD", "Camajuya (Grenada) Kalinago", "Camajuya", 1650, 2067],
    ["GLP", "Karukera (Guadeloupe) Kalinago", "Karukera", 1635, 2067],
    ["MTQ", "Madinina (Martinique) Kalinago", "Madinina", 1635, 2067]
  ];
  for (let i = 0; i < kalinago_islands.length; i++) {
    let [k_iso, k_en, k_end, k_yend, k_sid] = kalinago_islands[i];
    if (ISL[k_iso]) {
      await emit(
        `JAGUAR::PRE_KAL_${k_iso}`, 1,
        [{
          t_start: uf_time.dateToTs(1000, 1, 1),
          t_end: uf_time.dateToTs(k_yend, 1, 1),
          geom: ISL[k_iso],
          name: k_en,
          endonym: k_end,
          adm_level: 1,
          source: srcs.gb_lesser,
          state_id_override: k_sid,
          allow_large_constituent: true
        }],
        true, true
      );
    }
  }

  // 2. COLONIAL ADM1
  let allowed_sa_eids = new Set(["PRNGPA00", "PRNGVE00", "PRNGDA00", "PRVETR00", "JUNGPAPB"]);
  let skip_indias_exact = new Set(["PRGDNM00", "PRSDFL00", "PRSDLU00", "PRGDTX00", "INVECA00"]);
  let skip_ind_north_pfx = ["JUSDFL", "PTSDFL", "JUGDNM", "PTGDNM", "JUGDTX", "PTGDTX", "JUSDLU", "PTSDLU"];
  let skip_ind_sa_pfx = ["PRQU", "PRVE", "PRNG", "JUQU", "JUVE", "JUNG", "JUCC", "PTNG", "PTVE", "PTQU"];

  let isSkippedIndiasEid = (arg0_eid) => {
    if (skip_indias_exact.has(arg0_eid)) return true;
    if (skip_ind_north_pfx.some((arg0_p) => arg0_eid.startsWith(arg0_p))) return true;
    if (skip_ind_sa_pfx.some((arg0_p) => arg0_eid.startsWith(arg0_p)) && !allowed_sa_eids.has(arg0_eid)) return true;
    return false;
  };

  let prov_meta = meta.hgis_indias_provincias;
  let int_meta = meta.hgis_indias_intendencias;
  let peten_mask_16 = (data.indias_pm[1705].MIGUGUPE && data.indias_pm[1705].MIGUGUPE.geom) || null;
  let sd_fr_full = data.ohm_special.saint_domingue_1697 || null;
  let full_hispaniola = await jh.safeUnion([C.Haiti, C["Dominican Republic"]]);
  let mosq_col_mask = await jh.safeClip(data.ohm_special.mosquito_kingdom || null, await jh.safeUnion([C.Honduras, C.Nicaragua]));
  let blz_full = C.Belize || null;
  let south_jag_clip = data.jag_south_mask;
  let mex_mainland_clip = await jh.safeUnion([C.Mexico, south_jag_clip]);

  let clipColSouth = async (arg0_g) => {
    if (!arg0_g) return null;
    let b = GeosFramework.bounds(arg0_g);
    if (!b) return null;
    if (b[1] >= 14.5) return arg0_g;
    return await jh.safeClip(arg0_g, mex_mainland_clip);
  };

  let cal_south_env = await jh.safeUnion([data.baja_unified, await jh.safeClip(C.Mexico, GeosFramework.makeBox(-125.0, 22.0, -108.0, 33.0))]);
  let cal_baja_safe = await jh.safeClip(C.Mexico, GeosFramework.makeBox(-118.5, 22.5, -114.0, 31.8));
  let son_ohm_u = await jh.safeUnion([data.ohm_special.ohm_sonora_gila, data.ohm_special.ohm_arizpe].filter(Boolean));
  let s4191_m = data.s4191_masks;
  let s4191_raw_m = s4191_m.raw || {};
  let cm_non_crk_all = data.centaur_non_crk_masks;
  let alta_cal_1804_g = data.centaur_alta_cal_1804;
  let crk_by_eid = {
    PRNECL00: "CENTAUR_JAGUAR_CALIFORNIAS",
    PRGDSS00: "CENTAUR_JAGUAR_ARIZPE_SONORA",
    PRGDDU00: "CENTAUR_JAGUAR_NUEVA_VIZCAYA",
    PRGDCO00: "CENTAUR_JAGUAR_TEXAS"
  };

  let clipCalifornias = async (arg0_g, arg1_s4191_yr, arg2_post_1804) => {
    if (!arg0_g) return null;
    let s4_m = s4191_raw_m[arg1_s4191_yr] || s4191_m[arg1_s4191_yr] || null;
    let s4_nw = s4_m ? await jh.safeClip(s4_m, GeosFramework.makeBox(-127.0, 22.0, -108.0, 45.0)) : null;
    if (arg2_post_1804) {
      let env = await jh.safeUnion([cal_south_env, s4_nw].filter(Boolean));
      let out = env ? await jh.safeClip(await jh.safeUnion([arg0_g, data.baja_unified]), env) : await jh.safeClip(arg0_g, cal_south_env);
      if (alta_cal_1804_g && out) out = await jh.safeDiff(out, alta_cal_1804_g);
      return out;
    }
    if ((arg1_s4191_yr === 1705 || arg1_s4191_yr === 1750) && s4_nw && son_ohm_u) {
      let rem_c = await jh.safeDiff(s4_nw, son_ohm_u);
      let rem_parts = jh.splitPolygons(rem_c);
      let west_c = [];
      for (let i = 0; i < rem_parts.length; i++) {
        let pb = GeosFramework.bounds(rem_parts[i]);
        if (pb && pb[0] < -116.0 && (await GeosFramework.area(rem_parts[i])) > 1.0) {
          west_c.push(rem_parts[i]);
        }
      }
      if (west_c.length > 0) return await jh.safeUnion([arg0_g].concat(west_c));
    }
    let out_pre = await jh.safeUnion([arg0_g, cal_baja_safe].filter(Boolean));
    if (s4_nw && out_pre) {
      out_pre = await jh.safeClip(out_pre, await jh.safeUnion([cal_baja_safe, s4_nw].filter(Boolean)));
    }
    return out_pre;
  };

  let snapClosest = async (arg0_raw_p, arg1_env, arg2_cands, arg3_fallback_cands, arg4_min_area, arg5_max_dist, arg6_hole_tol) => {
    let cov = await jh.safeUnion(arg2_cands.map((arg0_e) => arg0_raw_p[arg0_e].geom));
    let gap = cov ? await jh.safeDiff(arg1_env, cov) : null;
    if (!gap || (await GeosFramework.area(gap)) < arg4_min_area) return;
    let pieces = jh.splitPolygons(gap);
    let add = new Map();
    for (let i = 0; i < pieces.length; i++) {
      let pc = pieces[i];
      if ((await GeosFramework.area(pc)) < 0.002) continue;
      let pool_c = arg2_cands;
      if (arg3_fallback_cands && arg3_fallback_cands.length > 0) {
        let rp = await GeosFramework.representativePoint(pc);
        if (rp && rp.coordinates[1] > 23.0) pool_c = arg3_fallback_cands;
      }
      let best_e = pool_c[0];
      let best_d = Infinity;
      for (let x = 0; x < pool_c.length; x++) {
        let d = await GeosFramework.distance(arg0_raw_p[pool_c[x]].geom, pc);
        if (d < best_d) {
          best_d = d;
          best_e = pool_c[x];
        }
      }
      if (best_d <= arg5_max_dist) {
        if (!add.has(best_e)) add.set(best_e, []);
        add.get(best_e).push(pc);
      }
    }
    for (let [e, plist] of add.entries()) {
      arg0_raw_p[e] = {
        geom: await jh.stripSmallInteriors(await jh.safeUnion([arg0_raw_p[e].geom].concat(plist)), arg6_hole_tol),
        nombre: arg0_raw_p[e].nombre
      };
    }
  };

  let buildEpochProvs = async (arg0_yr_base, arg1_s4191_yr) => {
    let raw_p = {};
    let src_prov = data.indias_prov[arg0_yr_base];
    let p_keys = Object.keys(src_prov);
    for (let i = 0; i < p_keys.length; i++) {
      if (!isSkippedIndiasEid(p_keys[i])) {
        raw_p[p_keys[i]] = { geom: src_prov[p_keys[i]].geom, nombre: src_prov[p_keys[i]].nombre };
      }
    }
    let raw_f = data.indias_front[arg0_yr_base];
    let p_fallback = data.indias_prov[1705];
    if (arg0_yr_base === 1600) {
      let fb_keys = Object.keys(p_fallback);
      for (let i = 0; i < fb_keys.length; i++) {
        let eid = fb_keys[i];
        let rec = p_fallback[eid];
        if (isSkippedIndiasEid(eid)) continue;
        if (!raw_p[eid]) {
          let g = rec.geom;
          if (eid === "PRSDSD00") g = full_hispaniola;
          if (eid === "PRGUGU00" && peten_mask_16) g = await jh.safeDiff(g, peten_mask_16);
          if (g) raw_p[eid] = { geom: g, nombre: rec.nombre };
        } else if (eid === "PRGDDU00" && rec.geom) {
          raw_p[eid] = { geom: await jh.safeUnion([raw_p[eid].geom, rec.geom]), nombre: raw_p[eid].nombre };
        }
      }
    }
    if (raw_p.PRGUCY00) {
      let cy_parts = [raw_p.PRGUCY00.geom];
      if (raw_f.FRGUCYTA) cy_parts.push(raw_f.FRGUCYTA.geom);
      raw_p.PRGUCY00 = { geom: await jh.safeClip(await jh.safeUnion(cy_parts), C.Honduras), nombre: raw_p.PRGUCY00.nombre };
    }
    if (raw_p.PRGUNI00) {
      let ni_parts = [raw_p.PRGUNI00.geom];
      if (raw_f.FRGUNITO) ni_parts.push(raw_f.FRGUNITO.geom);
      raw_p.PRGUNI00 = { geom: await jh.safeClip(await jh.safeUnion(ni_parts), C.Nicaragua), nombre: raw_p.PRGUNI00.nombre };
    }
    if (raw_p.PRGUCY00 && raw_p.PRGUCY00.geom) {
      let h_env = (arg0_yr_base >= 1750 && mosq_col_mask) ? await jh.safeDiff(C.Honduras, mosq_col_mask) : C.Honduras;
      let h_gap = await jh.safeDiff(h_env, raw_p.PRGUCY00.geom);
      if (h_gap && (await GeosFramework.area(h_gap)) >= 0.002) {
        raw_p.PRGUCY00 = { geom: await jh.stripSmallInteriors(await jh.safeUnion([raw_p.PRGUCY00.geom, h_gap]), 0.05), nombre: raw_p.PRGUCY00.nombre };
      }
    }
    if (raw_p.PRGUNI00 && raw_p.PRGUNI00.geom) {
      let n_env = (arg0_yr_base >= 1750 && mosq_col_mask) ? await jh.safeDiff(C.Nicaragua, mosq_col_mask) : C.Nicaragua;
      let n_gap = await jh.safeDiff(n_env, raw_p.PRGUNI00.geom);
      if (n_gap && (await GeosFramework.area(n_gap)) >= 0.002) {
        raw_p.PRGUNI00 = { geom: await jh.stripSmallInteriors(await jh.safeUnion([raw_p.PRGUNI00.geom, n_gap]), 0.05), nombre: raw_p.PRGUNI00.nombre };
      }
    }

    let s4_raw_ep = s4191_raw_m[arg1_s4191_yr] || s4191_m[arg1_s4191_yr] || null;
    if (raw_p.PRGDSS00) {
      let f_parts = [raw_p.PRGDSS00.geom];
      if (raw_f.FRANSSPA) f_parts.push(raw_f.FRANSSPA.geom);
      if (raw_f.FRANSSSE) f_parts.push(raw_f.FRANSSSE.geom);
      if (son_ohm_u && arg0_yr_base >= 1705) f_parts.push(son_ohm_u);
      let ss_u = await jh.safeUnion(f_parts);
      raw_p.PRGDSS00 = { geom: s4_raw_ep ? await jh.safeClip(ss_u, await jh.safeUnion([C.Mexico, s4_raw_ep])) : ss_u, nombre: raw_p.PRGDSS00.nombre };
    }
    if (raw_p.PRGDDU00) {
      let du_parts = [raw_p.PRGDDU00.geom];
      if (raw_f.FRQVBMXX) du_parts.push(raw_f.FRQVBMXX.geom);
      if (raw_f.FRQVNMNT) du_parts.push(raw_f.FRQVNMNT.geom);
      let du_u = await jh.safeUnion(du_parts);
      raw_p.PRGDDU00 = { geom: s4_raw_ep ? await jh.safeClip(du_u, await jh.safeUnion([C.Mexico, s4_raw_ep])) : du_u, nombre: raw_p.PRGDDU00.nombre };
    }
    let rg_eids = ["PRGDCO00", "PRNESL00"];
    for (let i = 0; i < rg_eids.length; i++) {
      let r_eid = rg_eids[i];
      if (raw_p[r_eid]) {
        let rg_cl = await jh.safeClip(raw_p[r_eid].geom, C.Mexico);
        if (rg_cl) raw_p[r_eid] = { geom: rg_cl, nombre: raw_p[r_eid].nombre };
      }
    }
    if (raw_p.PRNECL00) {
      let g_cl = await clipCalifornias(raw_p.PRNECL00.geom, arg1_s4191_yr, false);
      if (g_cl) raw_p.PRNECL00 = { geom: g_cl, nombre: raw_p.PRNECL00.nombre };
    }

    let cm = cm_non_crk_all[arg1_s4191_yr] || null;
    let mex_snap_zone = await jh.safeUnion([
      await jh.safeClip(C.Mexico, GeosFramework.makeBox(-116.0, 14.0, -86.0, 30.8)),
      await jh.safeClip(C.Mexico, GeosFramework.makeBox(-104.5, 27.5, -96.5, 30.8))
    ]);
    let mex_snap_env = (mex_snap_zone && cm) ? await jh.safeDiff(mex_snap_zone, cm) : mex_snap_zone;
    let mex_cands = Object.keys(raw_p).filter((arg0_e) => (
      (arg0_e.startsWith("PRGD") || arg0_e.startsWith("PRNE") || arg0_e.startsWith("JUNE") || arg0_e.startsWith("PRGUCH")) &&
      arg0_e !== "JUNEBEBE"
    ));
    let north_snap_set = new Set(["PRGDCO00", "PRGDDU00", "PRGDNL00", "PRGDNS00", "PRGDSS00", "PRNECL00", "PRGDGD00", "PRNESL00"]);
    let north_snap_cands = mex_cands.filter((arg0_e) => north_snap_set.has(arg0_e));
    if (mex_snap_env && mex_cands.length > 0) {
      await snapClosest(raw_p, mex_snap_env, mex_cands, north_snap_cands, 0.005, 3.5, 0.05);
    }

    let cub_cands = ["PRSDLH00", "PRSDCU00"].filter((arg0_e) => Boolean(raw_p[arg0_e]));
    if (cub_cands.length > 0 && C.Cuba) {
      let c_cov = await jh.safeUnion(cub_cands.map((arg0_e) => raw_p[arg0_e].geom));
      let c_gap = c_cov ? await jh.safeDiff(C.Cuba, c_cov) : null;
      if (c_gap && (await GeosFramework.area(c_gap)) >= 0.002) {
        let pcs = jh.splitPolygons(c_gap);
        let c_adds = new Map();
        for (let i = 0; i < pcs.length; i++) {
          let pc = pcs[i];
          if ((await GeosFramework.area(pc)) < 0.001) continue;
          let best_c = cub_cands[0];
          let best_d = Infinity;
          for (let x = 0; x < cub_cands.length; x++) {
            let d = await GeosFramework.distance(raw_p[cub_cands[x]].geom, pc);
            if (d < best_d) {
              best_d = d;
              best_c = cub_cands[x];
            }
          }
          if (!c_adds.has(best_c)) c_adds.set(best_c, []);
          c_adds.get(best_c).push(pc);
        }
        for (let [e, plist] of c_adds.entries()) {
          raw_p[e] = { geom: await jh.stripSmallInteriors(await jh.safeUnion([raw_p[e].geom].concat(plist)), 0.05), nombre: raw_p[e].nombre };
        }
      }
    }

    if (raw_p.PRGUGU00 && C.Guatemala) {
      let gu_excl = [];
      if (peten_mask_16) gu_excl.push(peten_mask_16);
      if (arg0_yr_base >= 1705 && blz_full) gu_excl.push(blz_full);
      let gu_env = gu_excl.length > 0 ? await jh.safeDiff(C.Guatemala, await jh.safeUnion(gu_excl)) : C.Guatemala;
      let gu_gap = gu_env ? await jh.safeDiff(gu_env, raw_p.PRGUGU00.geom) : null;
      if (gu_gap && (await GeosFramework.area(gu_gap)) >= 0.002) {
        raw_p.PRGUGU00 = { geom: await jh.stripSmallInteriors(await jh.safeUnion([raw_p.PRGUGU00.geom, gu_gap]), 0.05), nombre: raw_p.PRGUGU00.nombre };
      }
    }

    let base_prio = [
      "PRGDDU00", "PRGDSS00", "PRNECL00", "PRGDCO00", "PRGDNL00", "PRGDNS00",
      "PRGDGD00", "PRGDZA00", "PRNESL00", "PRNEMX00"
    ];
    let base_prio_set = new Set(base_prio);
    let priority_order = base_prio.concat(Object.keys(raw_p).filter((arg0_k) => !base_prio_set.has(arg0_k)).sort());
    let seen_cov = [];
    if (peten_mask_16) seen_cov.push(peten_mask_16);
    if (blz_full && arg0_yr_base >= 1705) seen_cov.push(blz_full);

    let mex_cand_set = new Set(mex_cands);
    let cleaned_p = {};
    for (let i = 0; i < priority_order.length; i++) {
      let eid = priority_order[i];
      if (!raw_p[eid]) continue;
      let g_e = await jh.stripSmallInteriors(raw_p[eid].geom, 0.05);
      if (mex_cand_set.has(eid)) {
        if (!crk_by_eid[eid] && cm && g_e) {
          g_e = await jh.safeDiff(g_e, cm);
        } else if (crk_by_eid[eid] && s4_raw_ep && g_e) {
          g_e = await jh.safeClip(g_e, await jh.safeUnion([C.Mexico, s4_raw_ep]));
        }
        if (eid === "PRNECL00") g_e = await clipCalifornias(g_e, arg1_s4191_yr, false);
      } else if (eid === "PRNGPA00" || eid === "PRNGVE00" || eid === "PRNGDA00" || eid === "JUNGPAPB") {
        g_e = await jh.safeClip(g_e, C.Panama);
      } else if (eid === "PRVETR00") {
        g_e = await jh.safeClip(g_e, C["Trinidad and Tobago"]);
      } else {
        g_e = await clipColSouth(g_e);
      }
      if (g_e && seen_cov.length > 0) g_e = await jh.safeDiff(g_e, await jh.safeUnion(seen_cov));
      if (!g_e || (await approxKm2(g_e)) < 25.0) continue;
      g_e = await jh.stripSmallInteriors(g_e, 0.002);
      if (g_e && (await approxKm2(g_e)) >= 25.0) {
        cleaned_p[eid] = { geom: g_e, nombre: raw_p[eid].nombre };
        seen_cov.push(g_e);
      }
    }
    return cleaned_p;
  };

  let prov_1600_fixed = await buildEpochProvs(1600, 1600);
  let yuc_1600_g = (prov_1600_fixed.PRNEYU00 && prov_1600_fixed.PRNEYU00.geom) || null;
  let yts_1600 = uf_time.dateToTs(1600, 7, 1);
  let s1667_box = GeosFramework.makeBox(-92.3, 15.5, -88.0, 20.5);
  let s1667_cands = defacto_idx.queryActiveCandidates(s1667_box, yts_1600, 0.0);
  let s1667_parts = [];
  for (let i = 0; i < s1667_cands.length; i++) {
    let [iv, g] = s1667_cands[i];
    if (Number(iv.state_id) === 1667 && (await GeosFramework.intersects(g, s1667_box))) {
      let gc = await jh.safeClip(g, s1667_box);
      if (gc) s1667_parts.push(gc);
    }
  }
  let s1667_1600 = await jh.safeUnion(s1667_parts);
  let peten_full_pre = peten_mask_16;
  if (s1667_1600 && yuc_1600_g) {
    let p16_cov = await jh.safeUnion([
      peten_mask_16, yuc_1600_g,
      prov_1600_fixed.PRGUGU00 && prov_1600_fixed.PRGUGU00.geom,
      prov_1600_fixed.PRNEMX00 && prov_1600_fixed.PRNEMX00.geom
    ].filter(Boolean));
    let s1667_gap = p16_cov ? await jh.safeDiff(s1667_1600, p16_cov) : null;
    if (s1667_gap && (await approxKm2(s1667_gap)) >= 20.0) {
      peten_full_pre = await jh.safeUnion([peten_mask_16, s1667_gap].filter(Boolean));
    }
  }

  let t_1697_peten = uf_time.dateToTs(1697, 3, 13);
  let t_1670_blz = uf_time.dateToTs(1670, 7, 18);
  if (peten_full_pre) {
    let p_itza = await jh.safeClip(peten_full_pre, GeosFramework.makeBox(-92.5, 15.5, -89.65, 20.8));
    let p_kowoj = await jh.safeClip(peten_full_pre, GeosFramework.makeBox(-89.65, 15.5, -88.0, 20.8));
    let peten_defs = [
      ["ITZA", "Itzá Petén (Nojpetén)", "Nojpetén (Itza')", p_itza, 1667],
      ["KOWOJ", "Kowoj and Mopan Petén", "Kowoj", p_kowoj, 4044]
    ];
    for (let i = 0; i < peten_defs.length; i++) {
      let [pk, pnm, pend, pg, psid] = peten_defs[i];
      if (pg && (await approxKm2(pg)) >= 20.0) {
        if (blz_full && (await GeosFramework.intersects(pg, blz_full))) {
          let pg_post_blz = await jh.safeDiff(pg, blz_full);
          let ivs_pt = [{ t_start: uf_time.dateToTs(1535, 10, 12), t_end: t_1670_blz, geom: pg, name: pnm, endonym: pend, adm_level: 1, source: srcs.hgis_indias, state_id_override: psid }];
          if (pg_post_blz && (await approxKm2(pg_post_blz)) >= 20.0) {
            ivs_pt.push({ t_start: t_1670_blz, t_end: t_1697_peten, geom: pg_post_blz, name: pnm, endonym: pend, adm_level: 1, source: srcs.hgis_indias, state_id_override: psid });
          }
          await emit(`JAGUAR::PETEN_${pk}_EARLY`, 1, ivs_pt);
        } else {
          await emit(`JAGUAR::PETEN_${pk}_EARLY`, 1, [{ t_start: uf_time.dateToTs(1535, 10, 12), t_end: t_1697_peten, geom: pg, name: pnm, endonym: pend, adm_level: 1, source: srcs.hgis_indias, state_id_override: psid }]);
        }
      }
    }
  }

  if (C.Belize) {
    let blz_n = await jh.safeClip(C.Belize, GeosFramework.makeBox(-90.0, 17.5, -87.0, 19.0));
    let blz_s = await jh.safeClip(C.Belize, GeosFramework.makeBox(-90.0, 15.5, -87.0, 17.5));
    let blz_defs = [
      ["N", "Northern Belize Settlement (Corozal–Orange Walk)", "Northern Belize Settlement", blz_n],
      ["S", "Belize District Settlement (St. George's Caye–Sibun)", "Belize District Settlement", blz_s]
    ];
    for (let i = 0; i < blz_defs.length; i++) {
      let [bk, bnm, ben, bg] = blz_defs[i];
      if (bg && (await approxKm2(bg)) >= 10.0) {
        await emit(
          `JAGUAR::BLZ_SETTLEMENT_${bk}`, 1,
          [{ t_start: uf_time.dateToTs(1670, 7, 18), t_end: uf_time.dateToTs(1900, 1, 1), geom: bg, name: bnm, endonym: ben, adm_level: 1, source: srcs.decm_16c, state_id_override: 4836 }]
        );
      }
    }
  }

  let eids_1600 = Object.keys(prov_1600_fixed).sort();
  for (let i = 0; i < eids_1600.length; i++) {
    let eid = eids_1600[i];
    if (isSkippedIndiasEid(eid)) continue;
    let rec = prov_1600_fixed[eid];
    let g = rec.geom;
    let is_carib = eid.startsWith("PRSD") || eid.startsWith("PRNG") || eid.startsWith("JUSD") || eid.startsWith("JUNG") || eid.startsWith("PRVETR");
    if (eid === "PRSDLH00" || eid === "PRSDCU00" || eid === "JUSDLHCV") {
      g = await jh.safeClip(g, C.Cuba);
    } else if (eid === "PRSDSD00") {
      g = full_hispaniola;
    }
    if (!g || (await approxKm2(g)) < 20.0) continue;
    let m = prov_meta[eid] || { name: rec.nombre, endonym: rec.nombre };
    let t0_p = is_carib ? uf_time.dateToTs(1515, 1, 1) : uf_time.dateToTs(1535, 10, 12);
    let t1_p = (eid === "PRSDSD00") ? uf_time.dateToTs(1697, 9, 20) : uf_time.dateToTs(1687, 1, 1);
    if (eid === "PRNEYU00" && blz_full) {
      let g_post_blz = await jh.safeDiff(g, blz_full);
      let ivs_yu = [{ t_start: t0_p, t_end: uf_time.dateToTs(1670, 7, 18), geom: g, name: m.name, endonym: m.endonym, adm_level: 1, source: srcs.hgis_indias }];
      if (g_post_blz && (await approxKm2(g_post_blz)) >= 20.0) {
        ivs_yu.push({ t_start: uf_time.dateToTs(1670, 7, 18), t_end: t1_p, geom: g_post_blz, name: m.name, endonym: m.endonym, adm_level: 1, source: srcs.hgis_indias });
      }
      await emit(`JAGUAR::IND1600_${eid}`, 1, ivs_yu, is_carib, false, false, crk_by_eid[eid]);
      continue;
    }
    await emit(
      `JAGUAR::IND1600_${eid}`, 1,
      [{ t_start: t0_p, t_end: t1_p, geom: g, name: m.name, endonym: m.endonym, adm_level: 1, source: srcs.hgis_indias }],
      is_carib, false, false, crk_by_eid[eid]
    );
  }

  let prov_1705_fixed = await buildEpochProvs(1705, 1705);
  let prov_1750_fixed = await buildEpochProvs(1750, 1750);
  let all_eids_18c = Array.from(new Set(Object.keys(prov_1705_fixed).concat(Object.keys(prov_1750_fixed)))).sort();
  for (let i = 0; i < all_eids_18c.length; i++) {
    let eid = all_eids_18c[i];
    if (isSkippedIndiasEid(eid)) continue;
    let ivs = [];
    let is_isl = eid.startsWith("PRSD") || eid.startsWith("JUSD") || eid === "PRVETR00";
    let reg_defs = [
      [1705, prov_1705_fixed, uf_time.dateToTs(1687, 1, 1), uf_time.dateToTs(1740, 1, 1)],
      [1750, prov_1750_fixed, uf_time.dateToTs(1740, 1, 1), uf_time.dateToTs(1786, 12, 4)]
    ];
    for (let x = 0; x < reg_defs.length; x++) {
      let [yr_tag, prov_reg, t0, t1] = reg_defs[x];
      let rec = prov_reg[eid];
      if (!rec) continue;
      let g = rec.geom;
      if (eid === "PRSDSD00") {
        t0 = Math.max(t0, uf_time.dateToTs(1697, 9, 20));
        if (sd_fr_full) g = await jh.safeDiff(g, sd_fr_full);
      } else if (eid === "PRSDLH00" || eid === "PRSDCU00" || eid === "JUSDLHCV") {
        g = await jh.safeClip(g, C.Cuba);
      } else if (yr_tag === 1705 && eid === "PRGUGU00" && peten_mask_16) {
        let m_gu = prov_meta[eid] || { name: rec.nombre, endonym: rec.nombre };
        let g_pet_gu = await jh.safeUnion([g, peten_mask_16]);
        if (blz_full) g_pet_gu = await jh.safeDiff(g_pet_gu, blz_full);
        ivs.push({ t_start: t0, t_end: t_1697_peten, geom: g, name: m_gu.name, endonym: m_gu.endonym, adm_level: 1, source: srcs.hgis_indias });
        if (g_pet_gu && (await approxKm2(g_pet_gu)) >= 20.0) {
          ivs.push({ t_start: t_1697_peten, t_end: t1, geom: g_pet_gu, name: m_gu.name, endonym: m_gu.endonym, adm_level: 1, source: srcs.hgis_indias });
        }
        continue;
      } else if (yr_tag === 1750 && eid === "PRGUGU00" && peten_mask_16) {
        g = await jh.safeUnion([g, peten_mask_16]);
        if (blz_full) g = await jh.safeDiff(g, blz_full);
      } else if (yr_tag === 1750 && (eid === "PRGUCY00" || eid === "PRGUNI00") && mosq_col_mask) {
        g = await jh.safeDiff(g, mosq_col_mask);
      }
      if (!g || (await approxKm2(g)) < 20.0) continue;
      let m = prov_meta[eid] || { name: rec.nombre, endonym: rec.nombre };
      ivs.push({ t_start: t0, t_end: t1, geom: g, name: m.name, endonym: m.endonym, adm_level: 1, source: srcs.hgis_indias });
    }
    if (ivs.length > 0) await emit(`JAGUAR::IND18C_${eid}`, 1, ivs, is_isl, false, false, crk_by_eid[eid]);
  }

  if (sd_fr_full) {
    let hti_map_pre = {};
    for (let i = 0; i < gb1.HTI.length; i++) hti_map_pre[gb1.HTI[i].norm] = gb1.HTI[i].geom;
    let sd_provs = [
      ["NORD", "Northern Province of Saint-Domingue", "Province du Nord", await jh.safeUnion([hti_map_pre["departement du nord"], hti_map_pre["nord est department"], hti_map_pre["nord ouest department"], hti_map_pre["artibonite department"]])],
      ["OUEST", "Western Province of Saint-Domingue", "Province de l'Ouest", await jh.safeUnion([hti_map_pre["departement de l ouest"], hti_map_pre["centre department"], hti_map_pre["departement du sud est"]])],
      ["SUD", "Southern Province of Saint-Domingue", "Province du Sud", await jh.safeUnion([hti_map_pre["sud department"], hti_map_pre["departement de la grande anse"], hti_map_pre["departement des nippes"]])]
    ];
    for (let i = 0; i < sd_provs.length; i++) {
      let [sk, snm, sendo, smask] = sd_provs[i];
      let sg = await jh.safeClip(sd_fr_full, smask);
      if (sg && (await approxKm2(sg)) >= 20.0) {
        await emit(
          `JAGUAR::STD_FR_${sk}`, 1,
          [{ t_start: uf_time.dateToTs(1697, 9, 20), t_end: uf_time.dateToTs(1804, 1, 1), geom: sg, name: snm, endonym: sendo, adm_level: 1, source: srcs.ohm, state_id_override: 4951 }],
          true
        );
      }
    }
  }

  // 1786..1821 Bourbon Intendencias + residual Provincias
  let int_90 = {};
  for (let eid of Object.keys(data.indias_int[1790])) {
    if (!isSkippedIndiasEid(eid)) int_90[eid] = data.indias_int[1790][eid];
  }
  let prov_90 = {};
  for (let eid of Object.keys(data.indias_prov[1790])) {
    if (!isSkippedIndiasEid(eid)) prov_90[eid] = data.indias_prov[1790][eid];
  }
  let front_90 = data.indias_front[1790];
  let skip_90_prov = new Set(Object.keys(int_90).concat(["PRSDLH00", "PRNEYU00", "JUNEBEBE"]));

  let adm1_1790 = [];
  let s4_raw_90 = s4191_raw_m[1790] || s4191_m[1790] || null;
  for (let eid of Object.keys(int_90).sort()) {
    let rec = int_90[eid];
    let parts = [rec.geom];
    if (prov_90[eid]) parts.push(prov_90[eid].geom);
    if (eid === "PRGDSS00") {
      if (front_90.FRANSSPA) parts.push(front_90.FRANSSPA.geom);
      if (front_90.FRANSSSE) parts.push(front_90.FRANSSSE.geom);
      if (son_ohm_u) parts.push(son_ohm_u);
    } else if (eid === "PRGDDU00") {
      if (front_90.FRQVBMXX) parts.push(front_90.FRQVBMXX.geom);
      if (front_90.FRQVNMNT) parts.push(front_90.FRQVNMNT.geom);
      if (data.indias_prov[1705].PRGDDU00) parts.push(data.indias_prov[1705].PRGDDU00.geom);
    } else if (eid === "PRGUCH00") {
      if (front_90.FRGUMOCH) parts.push(await jh.safeClip(front_90.FRGUMOCH.geom, C.Mexico));
      if (prov_90.JUGUCHSO) parts.push(prov_90.JUGUCHSO.geom);
    } else if (eid === "PRGUCY00" && front_90.FRGUCYTA) {
      parts.push(front_90.FRGUCYTA.geom);
    } else if (eid === "PRGUNI00" && front_90.FRGUNITO) {
      parts.push(front_90.FRGUNITO.geom);
    }
    let g = await jh.safeUnion(parts);
    if (eid === "INSDLH00") {
      g = await jh.safeClip(g, C.Cuba);
    } else if (eid === "PRNESL00") {
      g = await jh.safeClip(g, C.Mexico);
    } else if ((eid === "PRGUCY00" || eid === "PRGUNI00") && mosq_col_mask) {
      g = await jh.safeDiff(g, mosq_col_mask);
    }
    let m = int_meta[eid] || { name: `Intendancy of ${rec.nombre}`, endonym: `Intendencia de ${rec.nombre}` };
    let is_isl = eid === "INSDLH00" || eid === "PRSDPR00";
    let t_end = uf_time.dateToTs(1821, 9, 27);
    if (eid === "INSDLH00") {
      t_end = uf_time.dateToTs(1878, 6, 9);
    } else if (eid === "PRSDPR00") {
      t_end = uf_time.dateToTs(1898, 12, 10);
    }
    adm1_1790.push({ uid: `JAGUAR::INT1786_${eid}`, eid: eid, geom: g, name: m.name, endonym: m.endonym, is_isl: is_isl, t_end: t_end });
  }

  for (let eid of Object.keys(prov_90).sort()) {
    if (skip_90_prov.has(eid)) continue;
    let rec = prov_90[eid];
    let parts = [rec.geom];
    if (eid === "PRGUGU00" && front_90.FRGUMOCH) {
      parts.push(await jh.safeClip(front_90.FRGUMOCH.geom, C.Guatemala));
    } else if (eid === "PRNGDA00" && front_90.FRNGCUXX) {
      parts.push(front_90.FRNGCUXX.geom);
    }
    let g = await jh.safeUnion(parts);
    if (eid === "PRSDSD00") {
      if (sd_fr_full) g = await jh.safeDiff(g, sd_fr_full);
    } else if (eid === "JUSDLHCV" || eid === "PRSDCU00") {
      g = await jh.safeClip(g, C.Cuba);
    } else if (eid === "PRNGPA00" || eid === "PRNGVE00" || eid === "PRNGDA00" || eid === "JUNGPAPB") {
      g = await jh.safeClip(g, C.Panama);
    } else if (eid === "PRVETR00") {
      g = await jh.safeClip(g, C["Trinidad and Tobago"]);
    } else if (eid === "PRNECL00") {
      g = await clipCalifornias(g, 1790, false);
    } else if (eid === "PRGDCO00") {
      g = await jh.safeClip(g, C.Mexico);
    } else {
      g = await clipColSouth(g);
    }
    if (!g) continue;
    let m = prov_meta[eid] || { name: rec.nombre, endonym: rec.nombre };
    let is_isl = eid.startsWith("PRSD") || eid === "JUSDLHCV" || eid === "PRVETR00";
    let t_end = uf_time.dateToTs(1821, 9, 27);
    if (eid === "PRSDCU00" || eid === "JUSDLHCV") {
      t_end = uf_time.dateToTs(1878, 6, 9);
    } else if (eid === "PRVETR00") {
      t_end = uf_time.dateToTs(1797, 2, 18);
    }
    adm1_1790.push({ uid: `JAGUAR::PROV1786_${eid}`, eid: eid, geom: g, name: m.name, endonym: m.endonym, is_isl: is_isl, t_end: t_end });
  }

  let snap1790Gaps = async (arg0_envelope, arg1_eid_set) => {
    let cands = adm1_1790.filter((arg0_it) => arg1_eid_set.has(arg0_it.eid) && arg0_it.geom);
    if (cands.length === 0 || !arg0_envelope) return;
    let cov = await jh.safeUnion(cands.map((arg0_it) => arg0_it.geom));
    let gap = cov ? await jh.safeDiff(arg0_envelope, cov) : arg0_envelope;
    if (!gap || (await GeosFramework.area(gap)) < 0.001) return;
    let pieces = jh.splitPolygons(gap);
    let additions = new Map();
    for (let i = 0; i < pieces.length; i++) {
      let pc = pieces[i];
      if ((await GeosFramework.area(pc)) < 0.001) continue;
      let best_it = cands[0];
      let best_d = Infinity;
      for (let x = 0; x < cands.length; x++) {
        let d = await GeosFramework.distance(cands[x].geom, pc);
        if (d < best_d) {
          best_d = d;
          best_it = cands[x];
        }
      }
      if (!additions.has(best_it.eid)) additions.set(best_it.eid, []);
      additions.get(best_it.eid).push(pc);
    }
    for (let i = 0; i < cands.length; i++) {
      if (additions.has(cands[i].eid)) {
        cands[i].geom = await jh.safeUnion([cands[i].geom].concat(additions.get(cands[i].eid)));
      }
    }
  };

  let mex_1790_eids = new Set(adm1_1790.filter((arg0_it) => (arg0_it.eid.startsWith("PRGD") || arg0_it.eid.startsWith("PRNE") || arg0_it.eid.startsWith("JUNE") || arg0_it.eid.startsWith("PRGUCH")) && arg0_it.eid !== "JUNEBEBE").map((arg0_it) => arg0_it.eid));
  let mex_1790_env = await jh.safeUnion([await jh.safeClip(C.Mexico, GeosFramework.makeBox(-116.0, 14.0, -86.0, 30.8)), await jh.safeClip(C.Mexico, GeosFramework.makeBox(-104.5, 27.5, -96.5, 30.8))]);
  let snap_1790_pairs = [
    [C.Cuba, ["INSDLH00", "JUSDLHCV", "PRSDCU00"]], [mex_1790_env, mex_1790_eids], [C.Guatemala, ["PRGUGU00"]],
    [C["El Salvador"], ["PRGUSS00"]], [mosq_col_mask ? await jh.safeDiff(C.Honduras, mosq_col_mask) : C.Honduras, ["PRGUCY00"]],
    [mosq_col_mask ? await jh.safeDiff(C.Nicaragua, mosq_col_mask) : C.Nicaragua, ["PRGUNI00"]], [C["Costa Rica"], ["PRGUCR00"]],
    [C.Panama, ["PRNGPA00", "PRNGVE00", "PRNGDA00"]]
  ];
  for (let i = 0; i < snap_1790_pairs.length; i++) await snap1790Gaps(snap_1790_pairs[i][0], new Set(snap_1790_pairs[i][1]));

  let seen_90 = blz_full ? [blz_full] : [];
  for (let i = 0; i < adm1_1790.length; i++) {
    let item = adm1_1790[i];
    if (!item.geom) continue;
    if (seen_90.length > 0) item.geom = await jh.safeDiff(item.geom, await jh.safeUnion(seen_90));
    if (item.geom && (await approxKm2(item.geom)) >= 20.0) {
      seen_90.push(item.geom);
    } else {
      item.geom = null;
    }
  }

  let t_1786 = uf_time.dateToTs(1786, 12, 4);
  let t_1804_ac = uf_time.dateToTs(1804, 3, 26);
  let cm_90 = cm_non_crk_all[1790] || null;
  for (let i = 0; i < adm1_1790.length; i++) {
    let item = adm1_1790[i];
    let g_base = await jh.stripSmallInteriors(item.geom, 0.002);
    if (!g_base) continue;
    let g_pre = g_base;
    if (mex_1790_eids.has(item.eid) && !crk_by_eid[item.eid] && cm_90) {
      g_pre = await jh.safeDiff(g_base, cm_90);
    } else if (crk_by_eid[item.eid] && s4_raw_90) {
      g_pre = await jh.safeClip(g_base, await jh.safeUnion([C.Mexico, s4_raw_90]));
    }
    if (g_pre && (await approxKm2(g_pre)) >= 20.0) {
      item.geom = g_pre;
      if (item.eid === "PRNECL00") {
        let g_baja = await clipCalifornias(g_pre, 1790, true);
        let son_90_it = adm1_1790.find((arg0_it) => arg0_it.eid === "PRGDSS00" && arg0_it.geom);
        if (g_baja && son_90_it) g_baja = await jh.safeDiff(g_baja, son_90_it.geom);
        let ivs_cl = [{ t_start: t_1786, t_end: t_1804_ac, geom: g_pre, name: item.name, endonym: item.endonym, adm_level: 1, source: srcs.hgis_indias }];
        if (g_baja && (await approxKm2(g_baja)) >= 20.0) {
          ivs_cl.push({ t_start: t_1804_ac, t_end: item.t_end, geom: g_baja, name: "Old California", endonym: "Antigua California", adm_level: 1, source: srcs.hgis_indias });
        }
        await emit(item.uid, 1, ivs_cl, item.is_isl, false, false, crk_by_eid[item.eid]);
      } else {
        await emit(
          item.uid, 1,
          [{ t_start: t_1786, t_end: item.t_end, geom: g_pre, name: item.name, endonym: item.endonym, adm_level: 1, source: srcs.hgis_indias }],
          item.is_isl, false, false, crk_by_eid[item.eid]
        );
      }
    }
  }

  //Return statement
  return {
    adm1_1790, blz_full, clipCalifornias, clipColSouth, cm_90, cm_non_crk_all,
    int_meta, isSkippedIndiasEid, mosq_col_mask, peten_mask_16,
    prov_1600_fixed, prov_1705_fixed, prov_1750_fixed, prov_meta,
    t_1697_peten, t_1786, t_1804_ac
  };
}

module.exports = { buildPrecolAndColAdm1 };
