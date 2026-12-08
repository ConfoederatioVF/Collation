//Import libraries
let lib = require("../region_extractor_lib.js");
let jh = require("./jag_helpers.js");

let approxKm2 = lib.approxKm2;
let GeosFramework = lib.GeosFramework;
let uf_time = lib.uf_time;

/**
 * Builds JAGUAR Section 2B (Colonial ADM2) and Section 2C (Colonial ADM3) entities.
 * @alias jaguar.jag_col_adm23.buildColonialAdm23
 * @param {Object} arg0_ctx
 * @param {Object} arg1_col1
 * @returns {Promise<void>}
 */
async function buildColonialAdm23 (arg0_ctx, arg1_col1) {
  //Convert from parameters
  let col1 = arg1_col1;
  let ctx = arg0_ctx;

  //Declare local instance variables.
  let adm1_1790 = col1.adm1_1790;
  let blz_full = col1.blz_full;
  let C = ctx.data.countries;
  let clipCalifornias = col1.clipCalifornias;
  let clipColSouth = col1.clipColSouth;
  let cm_90 = col1.cm_90;
  let cm_non_crk_all = col1.cm_non_crk_all;
  let data = ctx.data;
  let emit = ctx.emit;
  let getRecords = ctx.getRecords;
  let indpm_names = ctx.meta.indpm_names || {};
  let int_meta = col1.int_meta;
  let isSkippedIndiasEid = col1.isSkippedIndiasEid;
  let meta = ctx.meta;
  let mosq_col_mask = col1.mosq_col_mask;
  let peten_mask_16 = col1.peten_mask_16;
  let prov_1600_fixed = col1.prov_1600_fixed;
  let prov_1705_fixed = col1.prov_1705_fixed;
  let prov_1750_fixed = col1.prov_1750_fixed;
  let prov_meta = col1.prov_meta;
  let srcs = meta.sources;
  let t_1697_peten = col1.t_1697_peten;
  let t_1786 = col1.t_1786;
  let t_1804_ac = col1.t_1804_ac;

  let pm_epochs = [
    [1600, uf_time.dateToTs(1535, 10, 12), uf_time.dateToTs(1687, 1, 1)],
    [1705, uf_time.dateToTs(1687, 1, 1), uf_time.dateToTs(1740, 1, 1)],
    [1750, uf_time.dateToTs(1740, 1, 1), uf_time.dateToTs(1786, 12, 4)]
  ];

  let splitScatteredIndpm = async (arg0_eid, arg1_geom) => {
    let parts = jh.splitPolygons(arg1_geom);
    if (arg0_eid === "JUGDSSSO") {
      let buckets = new Map();
      let meta_so = {};
      for (let i = 0; i < parts.length; i++) {
        let p = parts[i];
        if ((await GeosFramework.area(p)) < 0.0002) continue;
        let rp = await GeosFramework.representativePoint(p);
        let lat = rp ? rp.coordinates[1] : 0.0;
        let k = "HP";
        let nm_k = "San Miguel de Horcasitas";
        let en_k = "San Miguel de Horcasitas";
        if (lat >= 30.2) {
          k = "PA"; nm_k = "Pimería Alta"; en_k = "Pimería Alta";
        } else if (lat >= 29.35) {
          k = "AZ"; nm_k = "San Juan Bautista de Sonora"; en_k = "San Juan Bautista de Sonora";
        }
        if (!buckets.has(k)) buckets.set(k, []);
        buckets.get(k).push(p);
        meta_so[k] = [nm_k, en_k];
      }
      if (buckets.size === 0) return [["PA", "Pimería Alta", "Pimería Alta", arg1_geom]];
      let out = [];
      for (let k of Array.from(buckets.keys()).sort()) {
        let ug = await jh.safeUnion(buckets.get(k));
        if (ug) out.push([k, meta_so[k][0], meta_so[k][1], ug]);
      }
      return out;
    }
    if (arg0_eid !== "SENEDA00" && arg0_eid !== "SENEMV00" && arg0_eid !== "JUNEGJLE" && arg0_eid !== "JUNEMIMA") {
      return [["", null, null, arg1_geom]];
    }
    let buckets = new Map();
    let meta_map = {};
    for (let i = 0; i < parts.length; i++) {
      let p = parts[i];
      if ((await GeosFramework.area(p)) < 0.0002) continue;
      let rp = await GeosFramework.representativePoint(p);
      let lon = rp ? rp.coordinates[0] : 0.0;
      let lat = rp ? rp.coordinates[1] : 0.0;
      let k = "";
      let nm_k = "";
      let en_k = "";
      if (arg0_eid === "SENEDA00") {
        if (lon < -98.8) {
          k = "TULA"; nm_k = "Atrisco (Tula)"; en_k = "Señorío de Atrisco (Tula)";
        } else if (lon >= -97.0) {
          k = "OAXACA"; nm_k = "Atrisco (Oaxaca)"; en_k = "Señorío de Atrisco (Oaxaca)";
        } else if (lat >= 19.7) {
          k = "PUEBLA_NORTE"; nm_k = "Atrisco (Northern Puebla)"; en_k = "Señorío de Atrisco (Puebla Norte)";
        } else {
          k = "ATLIXCO"; nm_k = "Atrisco (Atlixco)"; en_k = "Señorío de Atrisco (Atlixco)";
        }
      } else if (arg0_eid === "SENEMV00") {
        if (lon <= -100.2) {
          k = "CHARO"; nm_k = "Marquesado del Valle (Charo)"; en_k = "Marquesado del Valle (Charo)";
        } else if (lon < -98.0) {
          k = "CUERNAVACA"; nm_k = "Marquesado del Valle (Cuernavaca)"; en_k = "Marquesado del Valle (Cuernavaca)";
        } else if (lat >= 17.8) {
          k = "TUXTLAS"; nm_k = "Marquesado del Valle (Los Tuxtlas)"; en_k = "Marquesado del Valle (Los Tuxtlas)";
        } else if (lon <= -96.0) {
          k = "OAXACA"; nm_k = "Marquesado del Valle (Oaxaca)"; en_k = "Marquesado del Valle (Oaxaca)";
        } else {
          k = "JALAPA"; nm_k = "Marquesado del Valle (Jalapa del Marqués)"; en_k = "Marquesado del Valle (Jalapa del Marqués)";
        }
      } else if (arg0_eid === "JUNEGJLE") {
        if (lat >= 19.5) {
          k = ""; nm_k = "Villa de León"; en_k = "Villa de León";
        } else {
          k = "ZAC"; nm_k = "Zacatula (León y Zacatula)"; en_k = "Zacatula (León y Zacatula)";
        }
      } else {
        if (lon >= -102.0) {
          k = ""; nm_k = "Maravatío"; en_k = "Maravatío";
        } else {
          k = "OCC"; nm_k = "Maravatío (Western Michoacán)"; en_k = "Maravatío (Michoacán Occidental)";
        }
      }
      if (!buckets.has(k)) buckets.set(k, []);
      buckets.get(k).push(p);
      meta_map[k] = [nm_k, en_k];
    }
    let out = [];
    for (let k of Array.from(buckets.keys()).sort()) {
      let ug = await jh.safeUnion(buckets.get(k));
      if (ug) out.push([k, meta_map[k][0], meta_map[k][1], ug]);
    }
    return out;
  };

  let skip_pm_prefixes = [
    "PR", "FR", "AU", "SU", "IN", "JUNG", "JUQU", "JUVE", "JUCC", "PTNG",
    "PTVE", "PTQU", "JUSDFL", "JUSDLU", "JUGDTX", "PMGDTX", "JUGDNM"
  ];
  let skip_pm_exact = new Set([
    "JUSDLHCV", "JUNETBTB", "JUNETLTL", "JUGUCHSO", "JUNEMXAC", "JUNEBEBE", "JUNECNCA", "MIGUGUPE"
  ]);

  let pm_1600_aug = Object.assign({}, data.indias_pm[1600]);
  let ca_1600_mask = await jh.safeUnion(
    ["PRGUGU00", "PRGUSS00", "PRGUCY00", "PRGUNI00", "PRGUCR00"]
      .filter((arg0_k) => Boolean(prov_1600_fixed[arg0_k]))
      .map((arg0_k) => prov_1600_fixed[arg0_k].geom)
  );
  for (let eid_fb of Object.keys(data.indias_pm[1705])) {
    let rec_fb = data.indias_pm[1705][eid_fb];
    if (pm_1600_aug[eid_fb] || skip_pm_exact.has(eid_fb)) continue;
    if (eid_fb.startsWith("JUGU") || eid_fb.startsWith("MIGUGUVP") || eid_fb === "PRGUCR00") {
      let g_fb = ca_1600_mask ? await jh.safeClip(rec_fb.geom, ca_1600_mask) : rec_fb.geom;
      if (peten_mask_16 && g_fb) g_fb = await jh.safeDiff(g_fb, peten_mask_16);
      if (g_fb && (await approxKm2(g_fb)) >= 15.0) {
        pm_1600_aug[eid_fb] = { geom: g_fb, nombre: rec_fb.nombre };
      }
    }
  }
  let pm_regimes = {
    1600: pm_1600_aug,
    1705: Object.assign({}, data.indias_pm[1705]),
    1750: Object.assign({}, data.indias_pm[1750])
  };
  let yr_pr_pairs = [[1705, prov_1705_fixed], [1750, prov_1750_fixed]];
  for (let i = 0; i < yr_pr_pairs.length; i++) {
    let [yr_r, pr_reg] = yr_pr_pairs[i];
    if (pr_reg.PRNEYU00 && pm_regimes[yr_r].JUNEYUME) {
      let yu_l2_cov = await jh.safeUnion(
        ["JUNEYUCA", "JUNEYUME", "JUNEYUVA"].filter((arg0_k) => Boolean(pm_regimes[yr_r][arg0_k])).map((arg0_k) => pm_regimes[yr_r][arg0_k].geom)
      );
      let yu_target = blz_full ? await jh.safeDiff(pr_reg.PRNEYU00.geom, blz_full) : pr_reg.PRNEYU00.geom;
      let yu_gap = (yu_target && yu_l2_cov) ? await jh.safeDiff(yu_target, yu_l2_cov) : null;
      if (yu_gap && (await GeosFramework.area(yu_gap)) >= 0.002) {
        pm_regimes[yr_r].JUNEYUME = { geom: await jh.safeUnion([pm_regimes[yr_r].JUNEYUME.geom, yu_gap]), nombre: pm_regimes[yr_r].JUNEYUME.nombre };
      }
    }
    if (pr_reg.PRGUCH00 && pm_regimes[yr_r].JUGUCHCR) {
      let ch_17_cov = await jh.safeUnion(
        Object.keys(pm_regimes[yr_r]).filter((arg0_k) => arg0_k.startsWith("JUGUCH")).map((arg0_k) => pm_regimes[yr_r][arg0_k].geom)
      );
      let ch_17_gap = ch_17_cov ? await jh.safeDiff(pr_reg.PRGUCH00.geom, ch_17_cov) : null;
      if (ch_17_gap && (await GeosFramework.area(ch_17_gap)) >= 0.002) {
        pm_regimes[yr_r].JUGUCHCR = { geom: await jh.safeUnion([pm_regimes[yr_r].JUGUCHCR.geom, ch_17_gap]), nombre: pm_regimes[yr_r].JUGUCHCR.nombre };
      }
    }
  }

  let all_pm_set = new Set();
  for (let i = 0; i < pm_epochs.length; i++) {
    let yr_r = pm_epochs[i][0];
    Object.keys(pm_regimes[yr_r]).forEach((arg0_k) => all_pm_set.add(arg0_k));
  }
  for (let eid of Array.from(all_pm_set).sort()) {
    if ((skip_pm_prefixes.some((arg0_p) => eid.startsWith(arg0_p)) && eid !== "PRGUCR00") || skip_pm_exact.has(eid)) continue;
    let sub_buckets = new Map();
    for (let i = 0; i < pm_epochs.length; i++) {
      let [yr_r, t0, t1] = pm_epochs[i];
      let rec = pm_regimes[yr_r][eid];
      if (!rec) continue;
      let raw_nm = rec.nombre.replace(/_/g, "").replace(/\s+/g, " ").trim();
      let base_nm = indpm_names[eid] || raw_nm;
      let cm_yr = cm_non_crk_all[yr_r] || null;
      let split_list = await splitScatteredIndpm(eid, rec.geom);
      for (let x = 0; x < split_list.length; x++) {
        let [sub_k, sub_nm, sub_en, sub_g] = split_list[x];
        let sg_c = (cm_yr && (eid.startsWith("JUGD") || eid.startsWith("PRGD"))) ? await jh.safeDiff(sub_g, cm_yr) : sub_g;
        sg_c = await clipColSouth(sg_c);
        if (!sg_c || (await approxKm2(sg_c)) < 10.0) continue;
        let uid_sfx = sub_k ? `${eid}_${sub_k}` : eid;
        if (!sub_buckets.has(uid_sfx)) sub_buckets.set(uid_sfx, []);
        sub_buckets.get(uid_sfx).push({
          t_start: t0, t_end: t1, geom: sg_c,
          name: sub_nm || base_nm, endonym: sub_en || base_nm,
          adm_level: 2, source: srcs.hgis_indias
        });
      }
    }
    for (let uid_sfx of Array.from(sub_buckets.keys()).sort()) {
      await emit(`JAGUAR::INDPM_${uid_sfx}`, 2, sub_buckets.get(uid_sfx), false, false, true);
    }
  }

  // Peten ADM2 + Tologalpa/Mosquitia + Taguzgalpa + Belize L2
  let gu_90_rec = adm1_1790.find((arg0_it) => arg0_it.eid === "PRGUGU00");
  let gu_90_g = gu_90_rec ? gu_90_rec.geom : C.Guatemala;
  let yu_1705_l2 = await jh.safeUnion(["JUNEYUCA", "JUNEYUME", "JUNEYUVA"].filter((arg0_k) => Boolean(pm_regimes[1705][arg0_k])).map((arg0_k) => pm_regimes[1705][arg0_k].geom));
  let yu_1790_l2 = await jh.safeUnion(Object.keys(data.indias_jur90).filter((arg0_k) => arg0_k.startsWith("JUNEYU")).map((arg0_k) => data.indias_jur90[arg0_k].geom));
  let peten_excl = await jh.safeUnion([blz_full, yu_1705_l2, yu_1790_l2].filter(Boolean));
  let peten_1705_l2 = (peten_mask_16 && peten_excl) ? await jh.safeDiff(peten_mask_16, peten_excl) : peten_mask_16;
  let jur90_gugu = Object.keys(data.indias_jur90).filter((arg0_k) => (arg0_k.startsWith("JUGUGU") || arg0_k.startsWith("JUGUCH")) && arg0_k !== "MIGUGUPE").map((arg0_k) => data.indias_jur90[arg0_k].geom);
  if (peten_excl) jur90_gugu.push(peten_excl);
  let peten_1790_l2 = await jh.safeDiff(gu_90_g, await jh.safeUnion(jur90_gugu));
  let peten_l2_u = await jh.safeUnion([peten_1705_l2, peten_1790_l2].filter(Boolean));
  if (peten_l2_u && (await approxKm2(peten_l2_u)) >= 20.0) {
    await emit(
      "JAGUAR::INDPM_MIGUGUPE_COL", 2,
      [{ t_start: t_1697_peten, t_end: uf_time.dateToTs(1821, 9, 27), geom: peten_l2_u, name: "Corregimiento of El Petén", endonym: "Corregimiento de El Petén", adm_level: 2, source: srcs.hgis_indias }],
      false, false, true
    );
  }

  let ni_1705_l2_cov = await jh.safeUnion(
    ["JUGUNIMG", "JUGUNINC", "JUGUNIRE", "JUGUNISU"].filter((arg0_k) => Boolean(data.indias_pm[1705][arg0_k])).map((arg0_k) => data.indias_pm[1705][arg0_k].geom)
  );
  let tolog_pre_mosq = ni_1705_l2_cov ? await jh.safeDiff(C.Nicaragua, ni_1705_l2_cov) : null;
  let tolog_post_mosq = (tolog_pre_mosq && mosq_col_mask) ? await jh.safeDiff(tolog_pre_mosq, mosq_col_mask) : tolog_pre_mosq;
  let ivs_tolog = [];
  if (tolog_pre_mosq && (await approxKm2(tolog_pre_mosq)) >= 20.0) {
    ivs_tolog.push({ t_start: uf_time.dateToTs(1535, 10, 12), t_end: uf_time.dateToTs(1740, 1, 1), geom: tolog_pre_mosq, name: "Tologalpa (Matagalpa–Chontales)", endonym: "Tologalpa y Matagalpa", adm_level: 2, source: srcs.hgis_indias });
  }
  if (tolog_post_mosq && (await approxKm2(tolog_post_mosq)) >= 20.0) {
    ivs_tolog.push({ t_start: uf_time.dateToTs(1740, 1, 1), t_end: uf_time.dateToTs(1821, 9, 27), geom: tolog_post_mosq, name: "Tologalpa (Matagalpa–Chontales)", endonym: "Tologalpa y Matagalpa", adm_level: 2, source: srcs.hgis_indias });
  }
  if (ivs_tolog.length > 0) await emit("JAGUAR::INDPM_JUGUNITO", 2, ivs_tolog, false, false, true);
  if (mosq_col_mask && (await approxKm2(mosq_col_mask)) >= 20.0) {
    await emit(
      "JAGUAR::INDPM_MOSQUITIA", 2,
      [{ t_start: uf_time.dateToTs(1740, 1, 1), t_end: uf_time.dateToTs(1860, 1, 28), geom: mosq_col_mask, name: "Mosquito Coast", endonym: "Moskitia", adm_level: 2, source: srcs.ohm }],
      false, false, true
    );
  }

  let cy_l2_cov_17 = await jh.safeUnion(Object.keys(pm_regimes[1705]).filter((arg0_k) => arg0_k.startsWith("JUGUCY")).map((arg0_k) => pm_regimes[1705][arg0_k].geom));
  let taguz_pre = cy_l2_cov_17 ? await jh.safeDiff(C.Honduras, cy_l2_cov_17) : null;
  let taguz_post = (taguz_pre && mosq_col_mask) ? await jh.safeDiff(taguz_pre, mosq_col_mask) : taguz_pre;
  let cy_l2_cov_90 = await jh.safeUnion(Object.keys(data.indias_jur90).filter((arg0_k) => arg0_k.startsWith("JUGUCY")).map((arg0_k) => data.indias_jur90[arg0_k].geom));
  let taguz_90 = (cy_l2_cov_90 && mosq_col_mask) ? await jh.safeDiff(await jh.safeDiff(C.Honduras, cy_l2_cov_90), mosq_col_mask) : taguz_post;
  let ivs_taguz = [];
  if (taguz_pre && (await approxKm2(taguz_pre)) >= 20.0) {
    ivs_taguz.push({ t_start: uf_time.dateToTs(1535, 10, 12), t_end: uf_time.dateToTs(1740, 1, 1), geom: taguz_pre, name: "Taguzgalpa (Eastern Honduras)", endonym: "Taguzgalpa", adm_level: 2, source: srcs.hgis_indias });
  }
  if (taguz_post && (await approxKm2(taguz_post)) >= 20.0) {
    ivs_taguz.push({ t_start: uf_time.dateToTs(1740, 1, 1), t_end: t_1786, geom: taguz_post, name: "Taguzgalpa (Eastern Honduras)", endonym: "Taguzgalpa", adm_level: 2, source: srcs.hgis_indias });
  }
  if (taguz_90 && (await approxKm2(taguz_90)) >= 20.0) {
    ivs_taguz.push({ t_start: t_1786, t_end: uf_time.dateToTs(1821, 9, 27), geom: taguz_90, name: "Taguzgalpa (Eastern Honduras)", endonym: "Taguzgalpa", adm_level: 2, source: srcs.hgis_indias });
  }
  if (ivs_taguz.length > 0) await emit("JAGUAR::INDPM_JUGUCYTA", 2, ivs_taguz, false, false, true);

  if (C.Belize) {
    let blz_n_l2 = await jh.safeClip(C.Belize, GeosFramework.makeBox(-90.0, 17.5, -87.0, 19.0));
    let blz_s_l2 = await jh.safeClip(C.Belize, GeosFramework.makeBox(-90.0, 15.5, -87.0, 17.5));
    let blz_l2_defs = [
      ["N", "Hondo and New River Logging Works", "Hondo and New River Logging Works", blz_n_l2],
      ["S", "Belize and Sibun River Logging Works", "Belize and Sibun River Logging Works", blz_s_l2]
    ];
    for (let i = 0; i < blz_l2_defs.length; i++) {
      let [bk2, bnm2, ben2, bg2] = blz_l2_defs[i];
      if (bg2 && (await approxKm2(bg2)) >= 10.0) {
        await emit(
          `JAGUAR::BLZ_SETTLEMENT_L2_${bk2}`, 2,
          [{ t_start: uf_time.dateToTs(1670, 7, 18), t_end: uf_time.dateToTs(1900, 1, 1), geom: bg2, name: bnm2, endonym: ben2, adm_level: 2, source: srcs.decm_16c, state_id_override: 4836 }],
          false, false, true
        );
      }
    }
  }

  // 1786..1821 ADM2: 1790 Jurisdicciones
  let ch_90_rec = adm1_1790.find((arg0_it) => arg0_it.eid === "PRGUCH00");
  let ch_l2_cov = await jh.safeUnion(Object.keys(data.indias_jur90).filter((arg0_k) => arg0_k.startsWith("JUGUCH")).map((arg0_k) => data.indias_jur90[arg0_k].geom));
  let ch_lac_gap = (ch_90_rec && ch_90_rec.geom && ch_l2_cov) ? await jh.safeDiff(ch_90_rec.geom, ch_l2_cov) : null;
  let jur90_cov_list = [];
  for (let eid of Object.keys(data.indias_jur90).sort()) {
    if (skip_pm_prefixes.some((arg0_p) => eid.startsWith(arg0_p)) || skip_pm_exact.has(eid)) continue;
    let rec = data.indias_jur90[eid];
    let g_j = rec.geom;
    if (eid === "JUNECLCN") {
      g_j = await clipCalifornias(g_j, 1790, false);
    } else if (eid === "JUGUCHCO" && ch_lac_gap) {
      g_j = await jh.safeUnion([g_j, ch_lac_gap]);
    } else if (cm_90 && (eid.startsWith("JUGD") || eid.startsWith("JUNECL"))) {
      g_j = await jh.safeDiff(g_j, cm_90);
    }
    g_j = await clipColSouth(g_j);
    if (!g_j || (await approxKm2(g_j)) < 15.0) continue;
    jur90_cov_list.push(g_j);
    let raw_nm = rec.nombre.replace(/_/g, "").replace(/\s+/g, " ").trim();
    let base_nm = indpm_names[eid] || raw_nm;
    let split_list = await splitScatteredIndpm(eid, g_j);
    for (let x = 0; x < split_list.length; x++) {
      let [sub_k, sub_nm, sub_en, sub_g] = split_list[x];
      let uid_sfx = sub_k ? `${eid}_${sub_k}` : eid;
      let is_isl_j = eid.startsWith("JUSD") || eid === "JUGUGUIS";
      await emit(
        `JAGUAR::INDJUR90_${uid_sfx}`, 2,
        [{ t_start: t_1786, t_end: uf_time.dateToTs(1821, 9, 27), geom: sub_g, name: sub_nm || base_nm, endonym: sub_en || base_nm, adm_level: 2, source: srcs.hgis_indias }],
        is_isl_j, false, true
      );
    }
  }

  let jur90_cov_u = await jh.safeUnion(jur90_cov_list.concat([peten_l2_u, tolog_post_mosq, mosq_col_mask, taguz_90, blz_full].filter(Boolean)));
  for (let i = 0; i < adm1_1790.length; i++) {
    let it = adm1_1790[i];
    let aeid = it.eid;
    if (aeid === "PRVETR00" || !it.geom) continue;
    let res_j = jur90_cov_u ? await jh.safeDiff(it.geom, jur90_cov_u) : it.geom;
    res_j = await jh.stripSmallInteriors(res_j, 0.005);
    if (!res_j || (await approxKm2(res_j)) < 25.0) continue;
    let res_parts = jh.splitPolygons(res_j);
    let keep_j = [];
    for (let x = 0; x < res_parts.length; x++) {
      if ((await approxKm2(res_parts[x])) >= 15.0) keep_j.push(res_parts[x]);
    }
    let res_jc = await jh.safeUnion(keep_j);
    if (!res_jc || (await approxKm2(res_jc)) < 25.0) continue;
    let am_j = prov_meta[aeid] || int_meta[aeid] || { name: it.name, endonym: it.endonym };
    let is_isl_jr = aeid.startsWith("PRSD") || aeid.startsWith("INSD") || aeid.startsWith("JUSD");
    await emit(
      `JAGUAR::INDJUR90_${aeid}_RESIDUAL`, 2,
      [{ t_start: t_1786, t_end: uf_time.dateToTs(1821, 9, 27), geom: res_jc, name: `${am_j.name} (Undivided Jurisdictions)`, endonym: `${am_j.endonym} (Jurisdicciones indivisas)`, adm_level: 2, source: srcs.hgis_indias }],
      is_isl_jr, false, true
    );
  }

  // Cuba & Puerto Rico colonial Jurisdicciones
  let sdo_demo_names = meta.cuba_pr_demo_names || {};
  for (let eid of Object.keys(data.demo_sdo).sort()) {
    let drec = data.demo_sdo[eid];
    if (eid === "JUSDLHCV" || drec.nivel !== "Jurisdiccion") continue;
    let is_pr = eid.startsWith("JUSDPR");
    let dm = sdo_demo_names[eid] || { name: `Jurisdiction of ${drec.label}`, endonym: `Jurisdicción de ${drec.label}` };
    await emit(
      `JAGUAR::CUB_DEMO_${eid}`, 2,
      [{
        t_start: uf_time.dateToTs(1750, 1, 1),
        t_end: is_pr ? uf_time.dateToTs(1898, 12, 10) : uf_time.dateToTs(1878, 6, 9),
        geom: drec.geom,
        name: dm.name,
        endonym: dm.endonym,
        adm_level: 2,
        source: srcs.hgis_indias
      }],
      true, false, true
    );
  }

  // DECM 16c Acuna + Gerhard/Moreno Voronoi
  let pm_1600_cov = await jh.safeUnion(Object.values(data.indias_pm[1600]).map((arg0_r) => arg0_r.geom));
  let central_1600_provs = await jh.safeUnion(
    ["PRNEMX00", "PRNEPU00", "PRNEOA00", "PRNEVC00", "PRNEMI00", "PRNEGJ00", "PRNESL00", "PRGDGD00", "PRGDZA00"]
      .filter((arg0_k) => Boolean(prov_1600_fixed[arg0_k])).map((arg0_k) => prov_1600_fixed[arg0_k].geom)
  );
  let gap_1600_mex = (central_1600_provs && pm_1600_cov) ? await jh.safeDiff(central_1600_provs, pm_1600_cov) : central_1600_provs;
  if (data.centaur_masks[1600] && gap_1600_mex) gap_1600_mex = await jh.safeDiff(gap_1600_mex, data.centaur_masks[1600]);

  let acuna_skip = new Set(["Nueva Vizcaya", "Sonora", "Yucatán", "Xalisco", "Chiyapan", "Teotlixco"]);
  let acuna_used = [];
  for (let idx_a = 0; idx_a < data.acuna_polys.length; idx_a++) {
    let ap = data.acuna_polys[idx_a];
    let ag = gap_1600_mex ? await jh.safeClip(ap.geom, gap_1600_mex) : ap.geom;
    if (!ag || (await approxKm2(ag)) < 40.0) continue;
    if (acuna_skip.has(ap.name)) continue;
    acuna_used.push(ag);
    await emit(
      `JAGUAR::DECM_ACUNA_${String(idx_a).padStart(2, "0")}`, 2,
      [{ t_start: uf_time.dateToTs(1535, 10, 12), t_end: uf_time.dateToTs(1687, 1, 1), geom: ag, name: ap.name, endonym: ap.name, adm_level: 2, source: srcs.decm_16c }],
      false, false, true
    );
  }

  let rem_gap_16 = acuna_used.length > 0 ? await jh.safeDiff(gap_1600_mex, await jh.safeUnion(acuna_used)) : gap_1600_mex;
  if (rem_gap_16 && (await GeosFramework.area(rem_gap_16)) >= 0.05) {
    let v_pts = [];
    let v_meta = [];
    let seen_cell = new Set();
    let rg_b = GeosFramework.bounds(rem_gap_16);
    let pt_srcs = ["moreno", "gerhard_se", "gerhard_ns"];
    for (let i = 0; i < pt_srcs.length; i++) {
      let pts_arr = data.decm_pts[pt_srcs[i]] || [];
      for (let x = 0; x < pts_arr.length; x++) {
        let pt = pts_arr[x];
        if (rg_b && (pt.x < rg_b[0] || pt.x > rg_b[2] || pt.y < rg_b[1] || pt.y > rg_b[3])) continue;
        let pt_gj = { type: "Point", coordinates: [pt.x, pt.y] };
        if (!(await GeosFramework.contains(rem_gap_16, pt_gj))) continue;
        let gk = `${Math.round(pt.x * 2.0)},${Math.round(pt.y * 2.0)}`;
        if (seen_cell.has(gk)) continue;
        seen_cell.add(gk);
        v_pts.push(pt_gj);
        v_meta.push(pt);
      }
    }
    if (v_pts.length >= 4) {
      let vor_polys = await jh.voronoiCells(v_pts.map((arg0_p) => arg0_p.coordinates), rem_gap_16);
      let vor_boxes = vor_polys.map((arg0_g) => GeosFramework.bounds(arg0_g) || [0, 0, 0, 0]);
      let vor_tree = GeosFramework.buildSpatialIndex(vor_boxes);
      for (let idx_v = 0; idx_v < v_pts.length; idx_v++) {
        let p_geom = v_pts[idx_v];
        let px = p_geom.coordinates[0];
        let py = p_geom.coordinates[1];
        let hits = vor_tree.search(px, py, px, py);
        let cell = null;
        for (let hi = 0; hi < hits.length; hi++) {
          let cand = vor_polys[Number(hits[hi])];
          if (await GeosFramework.covers(cand, p_geom)) {
            cell = cand;
            break;
          }
        }
        if (!cell) continue;
        let cg = await jh.safeClip(cell, rem_gap_16);
        if (cg && (await approxKm2(cg)) >= 25.0) {
          let ctr = await GeosFramework.centroid(cg);
          if (ctr && (await GeosFramework.distance(ctr, p_geom)) <= 1.5) {
            await emit(
              `JAGUAR::DECM_VOR_${String(idx_v).padStart(3, "0")}`, 2,
              [{ t_start: uf_time.dateToTs(1535, 10, 12), t_end: uf_time.dateToTs(1687, 1, 1), geom: cg, name: v_meta[idx_v].name, endonym: v_meta[idx_v].name, adm_level: 2, source: srcs.decm_16c }],
              false, false, true
            );
          }
        }
      }
    }
  }

  // 2C. Colonial ADM3 (1687-1821): HGIS Partidos
  let adm1_1790_map = {};
  for (let i = 0; i < adm1_1790.length; i++) {
    let it = adm1_1790[i];
    if (it.geom) adm1_1790_map[it.eid] = { geom: it.geom, nombre: it.name };
  }
  let epoch_adm1_maps = { 1705: prov_1705_fixed, 1750: prov_1750_fixed, 1790: adm1_1790_map };
  let partido_epochs = [
    [1705, uf_time.dateToTs(1687, 1, 1), uf_time.dateToTs(1740, 1, 1)],
    [1750, uf_time.dateToTs(1740, 1, 1), uf_time.dateToTs(1786, 12, 4)],
    [1790, uf_time.dateToTs(1786, 12, 4), uf_time.dateToTs(1821, 9, 27)]
  ];
  let partido_buckets = new Map();
  let baja_1804_cl = adm1_1790_map.PRNECL00 ? await clipCalifornias(adm1_1790_map.PRNECL00.geom, 1790, true) : null;
  if (baja_1804_cl && adm1_1790_map.PRGDSS00 && adm1_1790_map.PRGDSS00.geom) {
    baja_1804_cl = await jh.safeDiff(baja_1804_cl, adm1_1790_map.PRGDSS00.geom);
  }
  for (let i = 0; i < partido_epochs.length; i++) {
    let [yr_p, pt0, pt1] = partido_epochs[i];
    let adm1_yr_map = epoch_adm1_maps[yr_p];
    let adm1_yr_union = await jh.safeUnion(
      Object.keys(adm1_yr_map).filter((arg0_k) => arg0_k !== "PRVETR00" && adm1_yr_map[arg0_k].geom).map((arg0_k) => adm1_yr_map[arg0_k].geom)
    );
    let pt_cov_list = [];
    let part_list = data.indias_partido[yr_p].slice().sort((a, b) => (a.eid + "\u0000" + a.nombre).localeCompare(b.eid + "\u0000" + b.nombre));
    for (let x = 0; x < part_list.length; x++) {
      let prec = part_list[x];
      let eid = prec.eid;
      if (isSkippedIndiasEid(eid)) continue;
      let g_pt = prec.geom;
      let b_pt = g_pt ? GeosFramework.bounds(g_pt) : null;
      if (adm1_yr_union && g_pt && b_pt && b_pt[3] >= 27.5) g_pt = await jh.safeClip(g_pt, adm1_yr_union);
      g_pt = await clipColSouth(g_pt);
      if (!g_pt || (await approxKm2(g_pt)) < 10.0) continue;
      let raw_pnm = prec.nombre.replace(/_/g, "").replace(/\s+/g, " ").trim();
      let p_nm = (indpm_names[eid] && jh.normKey(raw_pnm) === jh.normKey(indpm_names[eid])) ? indpm_names[eid] : raw_pnm;
      if (!p_nm) continue;
      let slug = jh.normKey(`${eid}_${raw_pnm}`).replace(/ /g, "_").slice(0, 48);
      let is_isl_pt = eid.startsWith("JUSD") || eid.startsWith("PTSD") || eid === "JUGUGUIS";
      let bk_key = `${slug}\u0000${is_isl_pt ? "1" : "0"}`;
      if (!partido_buckets.has(bk_key)) partido_buckets.set(bk_key, { slug: slug, is_isl_pt: is_isl_pt, ivs: [] });
      pt_cov_list.push(g_pt);
      if (yr_p === 1790 && (eid.startsWith("JUNECL") || eid.startsWith("PTNECL")) && baja_1804_cl) {
        let g_pt_baja = await jh.safeClip(g_pt, baja_1804_cl);
        partido_buckets.get(bk_key).ivs.push({ t_start: pt0, t_end: t_1804_ac, geom: g_pt, name: p_nm, endonym: p_nm, adm_level: 3, source: srcs.hgis_indias });
        if (g_pt_baja && (await approxKm2(g_pt_baja)) >= 10.0) {
          partido_buckets.get(bk_key).ivs.push({ t_start: t_1804_ac, t_end: pt1, geom: g_pt_baja, name: p_nm, endonym: p_nm, adm_level: 3, source: srcs.hgis_indias });
        }
      } else {
        partido_buckets.get(bk_key).ivs.push({ t_start: pt0, t_end: pt1, geom: g_pt, name: p_nm, endonym: p_nm, adm_level: 3, source: srcs.hgis_indias });
      }
    }
    let pt_cov_u = await jh.safeUnion(pt_cov_list);
    for (let aeid of Object.keys(adm1_yr_map).sort()) {
      let arec = adm1_yr_map[aeid];
      if (aeid === "PRVETR00" || !arec.geom) continue;
      let res_g = pt_cov_u ? await jh.safeDiff(arec.geom, pt_cov_u) : arec.geom;
      res_g = await jh.stripSmallInteriors(res_g, 0.005);
      if (!res_g || (await approxKm2(res_g)) < 25.0) continue;
      let res_parts = jh.splitPolygons(res_g);
      let keep_parts = [];
      for (let z = 0; z < res_parts.length; z++) {
        if ((await approxKm2(res_parts[z])) >= 15.0) keep_parts.push(res_parts[z]);
      }
      let res_clean = await jh.safeUnion(keep_parts);
      if (!res_clean || (await approxKm2(res_clean)) < 25.0) continue;
      let am = prov_meta[aeid] || int_meta[aeid] || { name: arec.nombre, endonym: arec.nombre };
      let r_nm = `${am.name} (Undivided Partidos)`;
      let r_en = `${am.endonym} (Partidos indivisos)`;
      let is_isl_r = aeid.startsWith("PRSD") || aeid.startsWith("INSD") || aeid.startsWith("JUSD");
      let r_slug = `${aeid}_RESIDUAL`;
      let r_key = `${r_slug}\u0000${is_isl_r ? "1" : "0"}`;
      if (!partido_buckets.has(r_key)) partido_buckets.set(r_key, { slug: r_slug, is_isl_pt: is_isl_r, ivs: [] });
      if (yr_p === 1790 && aeid === "PRNECL00" && baja_1804_cl) {
        let res_baja = await jh.safeClip(res_clean, baja_1804_cl);
        partido_buckets.get(r_key).ivs.push({ t_start: pt0, t_end: t_1804_ac, geom: res_clean, name: r_nm, endonym: r_en, adm_level: 3, source: srcs.hgis_indias });
        if (res_baja && (await approxKm2(res_baja)) >= 25.0) {
          partido_buckets.get(r_key).ivs.push({ t_start: t_1804_ac, t_end: pt1, geom: res_baja, name: r_nm, endonym: r_en, adm_level: 3, source: srcs.hgis_indias });
        }
      } else {
        partido_buckets.get(r_key).ivs.push({ t_start: pt0, t_end: pt1, geom: res_clean, name: r_nm, endonym: r_en, adm_level: 3, source: srcs.hgis_indias });
      }
    }
  }
  for (let bk_key of Array.from(partido_buckets.keys()).sort()) {
    let entry = partido_buckets.get(bk_key);
    await emit(`JAGUAR::INDPART_${entry.slug}`, 3, entry.ivs, entry.is_isl_pt, false, true);
  }
  if (mosq_col_mask && (await approxKm2(mosq_col_mask)) >= 20.0) {
    await emit(
      "JAGUAR::INDPART_MOSQUITIA", 3,
      [{ t_start: uf_time.dateToTs(1740, 1, 1), t_end: uf_time.dateToTs(1821, 9, 27), geom: mosq_col_mask, name: "Mosquito Coast (Undivided Districts)", endonym: "Moskitia (Partidos indivisos)", adm_level: 3, source: srcs.ohm }],
      false, false, true
    );
  }
  console.log(`[extract_jaguar] Section 1-2 (Pre-Columbian + Indias + DECM + Partidos) complete: ${getRecords().length} entities`);
}

module.exports = {
  buildColonialAdm23: buildColonialAdm23
};
