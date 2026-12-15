"use strict";

/**
 * MAGNETIC section 06 part A: Ottoman Balkans, Bosnia Kreise, Romania 1930, and Yugoslavia.
 * @module magnetic/mag_sec_balkans_a
 */

let lib = require("../region_extractor_lib");
let mc = require("./mag_common");

let GeosFramework = lib.GeosFramework;
let addSingleLayer = mc.addSingleLayer;
let approxKm2 = lib.approxKm2;
let cleanName = mc.cleanName;
let cleanSimpleGeom = mc.cleanSimpleGeom;
let clipGeom = mc.clipGeom;
let diffGeom = mc.diffGeom;
let findGeojson = mc.findGeojson;
let getPolityGeom = mc.getPolityGeom;
let loadGeojsonFeatures = mc.loadGeojsonFeatures;
let parseTsSafe = mc.parseTsSafe;
let repairGeom = lib.repairGeom;
let resolveAndAppend = mc.resolveAndAppend;
let sc = lib.sc;
let slugUid = mc.slugUid;
let ts = lib.ts;
let unionGeoms = mc.unionGeoms;
let yuResolve = mc.yuResolve;


/**
 * Extracts Ottoman Balkans, Bosnia Kreise, Wallachia/Moldavia/Romania, and SFRY/SHS/YU layers.
 * @alias magnetic.mag_sec_balkans_a.extractBalkansPartA
 * @param {Array<Object>} arg0_out
 * @param {Array<Object>} arg1_excluded
 * @param {Object} arg2_proxy
 * @param {Object} arg3_meta
 * @returns {Promise<void>}
 */
async function extractBalkansPartA (arg0_out, arg1_excluded, arg2_proxy, arg3_meta) {
  //Convert from parameters
  let excluded = arg1_excluded;
  let meta = arg3_meta;
  let out = arg0_out;
  let proxy = arg2_proxy;

  //Declare local instance variables.
  let tables = mc.getMagneticTables();

  //Ottoman 1566 Balkans & Transylvania
  let ott_1566 = await loadGeojsonFeatures(findGeojson("traced_ottoman_1566.geojson"));
  let ott1566_src = sc.cleanSourceString(meta.sources.ottoman_1566);
  let balkans_clip = GeosFramework.makeBox(14.0, 36.0, 29.2, 48.0);
  for (let i = 0; i < ott_1566.length; i++) {
    let ft = ott_1566[i];
    let unm = cleanName((ft.properties || {}).unit_name || "");
    let ug = await cleanSimpleGeom(ft.geometry);
    if (!ug) continue;
    if (unm === "Ottoman Empire (Core and Rumelia)" || unm === "Ottoman Empire (Core & Rumelia)") {
      let bg = await clipGeom(ug, balkans_clip);
      if (bg) {
        let iv = {
          t_start: ts(1526),
          t_end: ts(1650),
          geom: bg,
          name: "Rumelia Eyalet",
          endonym: "ایالت روم إيلي",
          adm_level: 1,
          source: ott1566_src,
          state_id_override: 4090,
          allow_large_constituent: true
        };
        await resolveAndAppend(out, excluded, "MAG_OTT_1566_RUMELIA", [iv], proxy, meta);
      }
    } else if (unm === "Eastern Kingdom of Hungary (Transylvania)") {
      //Superseded by 27 pure-vector Unio Trium Nationum divisions (transylvania_1810.geojson) wired below
      continue;
    }
  }

  //Principality of Transylvania (1526-1683): 27 authentic Unio Trium Nationum counties, Partium districts, Székely & Saxon seats
  let tr_1810_path = findGeojson("transylvania_1810.geojson");
  if (tr_1810_path) {
    let tr_1810_feats = await loadGeojsonFeatures(tr_1810_path);
    let tr_1810_src = sc.cleanSourceString(meta.sources.transylvania_1810 || meta.sources.ottoman_1566);
    for (let i = 0; i < tr_1810_feats.length; i++) {
      let ft = tr_1810_feats[i];
      let pr = ft.properties || {};
      let tr_nm = cleanName(pr.name || "");
      let tr_endo = cleanName(pr.endonym || tr_nm);
      let tr_g = await cleanSimpleGeom(ft.geometry);
      if (!tr_nm || !tr_g || (await approxKm2(tr_g)) < 5.0) continue;
      await resolveAndAppend(out, excluded, slugUid("MAG_TR1810_A1", tr_nm), [{
        t_start: ts(1526, 8, 29),
        t_end: ts(1683, 9, 12),
        geom: tr_g,
        name: tr_nm,
        endonym: tr_endo,
        adm_level: 1,
        source: tr_1810_src
      }], proxy, meta);
    }
  }

  //Rumelia 1530 Sanjaks & Archipelago base
  let rum_1530 = await loadGeojsonFeatures(findGeojson("traced_rumelia_1530_sanjaks.geojson"));
  let t_clean = meta.traced_unit_clean || {};
  let rum_src2 = sc.cleanSourceString(meta.sources.ottoman_rumelia_1530);
  let n3_24_all = await loadGeojsonFeatures(findGeojson("eurostat_nuts3_2024_03m.geojson"));
  let n3_24_el = n3_24_all.filter((arg0_ft) => (arg0_ft.properties || {}).CNTR_CODE === "EL");

  let east_aegean_ids = new Set(["EL411", "EL412", "EL413", "EL421"]);
  let ea_parts = [];
  let cyc_parts = [];
  for (let i = 0; i < n3_24_el.length; i++) {
    let nid = String((n3_24_el[i].properties || {}).NUTS_ID || "");
    if (east_aegean_ids.has(nid)) {
      let ge = await cleanSimpleGeom(n3_24_el[i].geometry);
      if (ge) ea_parts.push(ge);
    } else if (nid === "EL422") {
      let gc = await cleanSimpleGeom(n3_24_el[i].geometry);
      if (gc) cyc_parts.push(gc);
    }
  }
  let east_aegean_g = await unionGeoms(ea_parts);
  let cyclades_g = await unionGeoms(cyc_parts);

  let sanjak_groups = new Map();
  for (let i = 0; i < rum_1530.length; i++) {
    let ft = rum_1530[i];
    let raw_sn = cleanName((ft.properties || {}).name || "");
    if (t_clean[raw_sn]) {
      let gs = await cleanSimpleGeom(ft.geometry);
      if (gs) {
        if (!sanjak_groups.has(raw_sn)) sanjak_groups.set(raw_sn, []);
        sanjak_groups.get(raw_sn).push(gs);
      }
    }
  }

  let balkan_eur_poly = {
    type: "Polygon",
    coordinates: [[[14.0, 34.5], [26.2, 34.5], [26.2, 40.0], [26.9, 40.55], [29.06, 41.02], [29.06, 47.0], [14.0, 47.0], [14.0, 34.5]]]
  };
  let ott_clip_wins = [];
  let ott_win_defs = [[1650, 1699, 1660], [1699, 1739, 1720], [1739, 1830, 1777], [1830, 1867, 1850]];
  for (let i = 0; i < ott_win_defs.length; i++) {
    let [wy0, wy1, wy_ref] = ott_win_defs[i];
    let wpol = await getPolityGeom(proxy, 4090, ts(wy_ref, 6, 1));
    if (wpol) {
      let weur = await clipGeom(wpol, balkan_eur_poly);
      if (weur) ott_clip_wins.push([wy0, wy1, weur]);
    }
  }

  let sorted_sanjaks = Array.from(sanjak_groups.entries()).sort((a, b) => a[0].localeCompare(b[0]));
  for (let i = 0; i < sorted_sanjaks.length; i++) {
    let [raw_sn, gs] = sorted_sanjaks[i];
    let s_en = t_clean[raw_sn].name;
    let s_end = t_clean[raw_sn].endonym;
    let base_sg = await unionGeoms(gs);
    if (!base_sg) continue;
    if (raw_sn === "Sanjak of Aegean Islands" && east_aegean_g) {
      base_sg = await unionGeoms([base_sg, east_aegean_g]);
    }
    let ivs_sj = [{
      t_start: ts(1453),
      t_end: ts(1650),
      geom: base_sg,
      name: s_en,
      endonym: s_end,
      adm_level: 2,
      source: rum_src2
    }];
    for (let x = 0; x < ott_clip_wins.length; x++) {
      let [wy0, wy1, weur] = ott_clip_wins[x];
      let wsg = await clipGeom(base_sg, weur);
      if (wsg && (await approxKm2(wsg)) >= 50.0) {
        ivs_sj.push({
          t_start: ts(wy0),
          t_end: ts(wy1),
          geom: wsg,
          name: s_en,
          endonym: s_end,
          adm_level: 2,
          source: rum_src2
        });
      }
    }
    await resolveAndAppend(out, excluded, slugUid("MAG_OTT_1530", s_en), ivs_sj, proxy, meta);
  }

  //OHM Ottoman Balkans Eyalets/Vilayets/Sanjaks (1650-1913)
  let ohm_ott = await loadGeojsonFeatures(findGeojson("ohm_ottoman_balkans_eyalets_vilayets_sanjaks_1650_1913_wgs84.geojson"));
  let ott_ov = meta.ohm_ottoman_overrides || {};
  let ott_src = sc.cleanSourceString(meta.sources.ottoman_ohm_balkans);
  let ott_by_raw = {};
  for (let i = 0; i < ohm_ott.length; i++) {
    let ft = ohm_ott[i];
    let rnm = cleanName((ft.properties || {}).name || "");
    let fg = await cleanSimpleGeom(ft.geometry);
    if (rnm && fg) {
      if (!ott_by_raw[rnm]) ott_by_raw[rnm] = [];
      ott_by_raw[rnm].push([ft, fg]);
    }
  }

  let ro_30_all = await loadGeojsonFeatures(findGeojson("rohgis_rohgis_judete_1930_wgs84.geojson"));
  let wall_mold_set = new Set(tables.wall_mold_set || []);
  let wm_parts = [];
  for (let i = 0; i < ro_30_all.length; i++) {
    let ft = ro_30_all[i];
    if (wall_mold_set.has(cleanName((ft.properties || {}).Nume || "")) && ft.geometry) {
      let g = await cleanSimpleGeom(ft.geometry);
      if (g) wm_parts.push(g);
    }
  }
  let wall_mold_u = await unionGeoms(wm_parts);
  let bosnia_g = ott_by_raw["Bosnia Eyalet"] ? ott_by_raw["Bosnia Eyalet"][0][1] : null;
  let silistria_g = ott_by_raw["Silistria (1850)"] ? ott_by_raw["Silistria (1850)"][0][1] : null;
  let morea_g = ott_by_raw["Eyalet of the Morea"] ? ott_by_raw["Eyalet of the Morea"][0][1] : null;
  let edirne_g = ott_by_raw["Edirne Eyalet"] ? ott_by_raw["Edirne Eyalet"][0][1] : null;
  let sal_g = ott_by_raw["Salonica Eyalet"] ? ott_by_raw["Salonica Eyalet"][0][1] : null;
  let ioan_g = ott_by_raw["Ioannina Eyalet"] ? ott_by_raw["Ioannina Eyalet"][0][1] : null;
  let nis_g = ott_by_raw["Niš Eyalet"] ? ott_by_raw["Niš Eyalet"][0][1] : null;
  let vidin_g = ott_by_raw["Vidin eyalet"] ? ott_by_raw["Vidin eyalet"][0][1] : null;
  let rum_1846_g = ott_by_raw["Rumelia Eyalet"]
    ? await unionGeoms(ott_by_raw["Rumelia Eyalet"].map((arg0_x) => arg0_x[1]))
    : null;
  let kosovo_g = ott_by_raw["Kosovo vilayet"] ? ott_by_raw["Kosovo vilayet"][0][1] : null;

  let arch_parts = [];
  let arch_keys = ["Sanjak of Agriboz", "Sanjak of Karliili", "Sanjak of Aegean Islands"];
  for (let i = 0; i < arch_keys.length; i++) {
    if (sanjak_groups.has(arch_keys[i])) {
      let ug = await unionGeoms(sanjak_groups.get(arch_keys[i]));
      if (ug) arch_parts.push(ug);
    }
  }
  if (east_aegean_g) arch_parts.push(east_aegean_g);
  if (cyclades_g) arch_parts.push(cyclades_g);
  let arch_base_pre = await unionGeoms(arch_parts);

  let carp_raw = await loadGeojsonFeatures(findGeojson("gista_hungary_1910_varmegyek_counties_wgs84.geojson"));
  let carp_parts = [];
  for (let i = 0; i < carp_raw.length; i++) {
    let gc = await cleanSimpleGeom(carp_raw[i].geometry);
    if (gc) carp_parts.push(gc);
  }
  let carp_ott_ex = await unionGeoms(carp_parts);
  let rum_pre1800_ex = await unionGeoms([bosnia_g, silistria_g, morea_g, arch_base_pre, carp_ott_ex, wall_mold_u]);
  let rum_post1800_ex = await unionGeoms([bosnia_g, silistria_g, morea_g, carp_ott_ex, wall_mold_u]);

  let ott_entities = new Map();
  function pushOttEntity (arg0_adm, arg1_en, arg2_endo, arg3_sid, arg4_t0, arg5_t1, arg6_geom) {
    let key = `${arg0_adm}\u0000${arg1_en}\u0000${arg2_endo}\u0000${arg3_sid === null ? "NONE" : arg3_sid}`;
    if (!ott_entities.has(key)) ott_entities.set(key, [[arg0_adm, arg1_en, arg2_endo, arg3_sid], []]);
    ott_entities.get(key)[1].push([arg4_t0, arg5_t1, arg6_geom]);
  }

  for (let i = 0; i < ohm_ott.length; i++) {
    let ft = ohm_ott[i];
    let pr = ft.properties || {};
    let raw = cleanName(pr.name || "");
    let ov = ott_ov[raw];
    let en = null;
    let endo = null;
    let adm_v = 1;
    let sid_v = 4090;
    let s0_s = null;
    let s1_s = null;
    if (ov) {
      en = ov.name;
      endo = ov.endonym;
      adm_v = Number(ov.adm_level);
      sid_v = Number(ov.state_id);
      s0_s = ov.start_date || pr.start_date;
      s1_s = ov.end_date || pr.end_date;
    } else {
      en = raw
        .replace(/\bsanjak\b/g, "Sanjak")
        .replace(/\bvilayet\b/g, "Vilayet")
        .replace(/\beyalet\b/g, "Eyalet");
      endo = cleanName(pr.name_local || en);
      adm_v = String(pr.admin_level || "") === "6" ? 2 : 1;
      sid_v = 4090;
      s0_s = pr.start_date;
      s1_s = pr.end_date;
    }

    let fg = await cleanSimpleGeom(ft.geometry);
    if (!fg) continue;
    let t0_o = parseTsSafe(s0_s, ts(1650));
    let t1_o = parseTsSafe(s1_s, ts(1913));

    if (en === "Rumelia Eyalet" && raw === "Rumelia eyalet" && t0_o < ts(1800)) {
      let r_wins = [
        [1650, 1699, 1660], [1699, 1718, 1705], [1718, 1739, 1720],
        [1739, 1804, 1777], [1804, 1813, 1810], [1813, 1826, 1820]
      ];
      for (let x = 0; x < r_wins.length; x++) {
        let [ry0, ry1, rref] = r_wins[x];
        let r_parts = [await getPolityGeom(proxy, 4090, ts(rref, 6, 1))];
        if (ry0 >= 1800) {
          r_parts.push(await getPolityGeom(proxy, 5407, ts(rref, 6, 1)));
          r_parts.push(await getPolityGeom(proxy, 5478, ts(rref, 6, 1)));
          r_parts.push(await getPolityGeom(proxy, 5539, ts(rref, 6, 1)));
        }
        let rpol = await unionGeoms(r_parts);
        if (rpol) {
          let rex = ry0 >= 1800 ? rum_post1800_ex : rum_pre1800_ex;
          let rfg = await diffGeom(await clipGeom(rpol, balkan_eur_poly), rex);
          if (rfg && (await approxKm2(rfg)) >= 200.0) {
            pushOttEntity(adm_v, en, endo, ry0 >= 1800 ? null : 4090, ts(ry0), ts(ry1), rfg);
          }
        }
      }
      continue;
    } else if (en === "Rumelia Eyalet" && raw === "Rumelia eyalet" && t0_o >= ts(1800)) {
      t0_o = ts(1826);
      t1_o = ts(1846);
      let rpol35 = await unionGeoms([
        await getPolityGeom(proxy, 4090, ts(1835, 6, 1)),
        await getPolityGeom(proxy, 5407, ts(1830, 6, 1)),
        await getPolityGeom(proxy, 5539, ts(1820, 6, 1))
      ]);
      if (rpol35) {
        let ex35 = await unionGeoms([bosnia_g, silistria_g, morea_g, edirne_g, sal_g, ioan_g, carp_ott_ex, wall_mold_u]);
        let rdiff = await diffGeom(await clipGeom(rpol35, balkan_eur_poly), ex35);
        fg = await unionGeoms([fg, rdiff]);
        sid_v = null;
      }
    } else if (en === "Bosnia Eyalet") {
      t0_o = ts(1580);
      t1_o = ts(1878);
      sid_v = null;
    } else if (en === "Silistria Eyalet") {
      let pol_b1700 = await getPolityGeom(proxy, 4090, ts(1700, 6, 1));
      let bud_g = pol_b1700 ? await clipGeom(pol_b1700, GeosFramework.makeBox(27.5, 45.1, 31.0, 47.2)) : null;
      let sil_bud = await unionGeoms([fg, bud_g]);
      if (sil_bud) pushOttEntity(adm_v, en, endo, sid_v, ts(1650), ts(1812, 5, 28), sil_bud);
      t0_o = ts(1812, 5, 28);
      t1_o = ts(1864);
    } else if (en === "Kingdom of the Morea") {
      let pol_1995_1700 = await getPolityGeom(proxy, 1995, ts(1700, 6, 1));
      if (pol_1995_1700) {
        let att_ven = await clipGeom(pol_1995_1700, GeosFramework.makeBox(20.0, 36.0, 25.0, 39.0));
        if (att_ven) fg = await unionGeoms([fg, att_ven]);
      }
    } else if (en === "Eyalet of Crete") {
      t0_o = ts(1669, 9, 27);
      t1_o = ts(1898, 12, 9);
      let iv_candia = {
        t_start: ts(1500),
        t_end: ts(1669, 9, 27),
        geom: fg,
        name: "Kingdom of Candia",
        endonym: "Regno di Candia",
        adm_level: 1,
        source: ott_src,
        is_island: true
      };
      await resolveAndAppend(out, excluded, "MAG_VEN_CANDIA", [iv_candia], proxy, meta, true);
      let crete_ids = new Set(["EL431", "EL432", "EL433", "EL434"]);
      for (let x = 0; x < n3_24_el.length; x++) {
        let ft_cr = n3_24_el[x];
        let nid_cr = String((ft_cr.properties || {}).NUTS_ID || "");
        if (crete_ids.has(nid_cr)) {
          let g_cr = await cleanSimpleGeom(ft_cr.geometry);
          if (g_cr) {
            let cr_info = (meta.el_nuts3_english || {})[nid_cr] || { name: nid_cr, endonym: nid_cr };
            await resolveAndAppend(out, excluded, `MAG_CRETAN_ST_${nid_cr}`, [{
              t_start: ts(1898, 12, 9),
              t_end: ts(1913, 5, 30),
              geom: g_cr,
              name: cr_info.name,
              endonym: cr_info.endonym,
              adm_level: 1,
              source: ott_src,
              is_island: true,
              state_id_override: 6842
            }], proxy, meta, true);
          }
        }
      }
    } else if (en === "Eyalet of the Morea") {
      let m_key = `${adm_v}\u0000${en}\u0000${endo}\u0000NONE`;
      if (!ott_entities.has(m_key)) {
        pushOttEntity(adm_v, en, endo, null, ts(1540), ts(1687), fg);
        pushOttEntity(adm_v, en, endo, null, ts(1715), ts(1830), fg);
      }
      continue;
    }

    if (fg) pushOttEntity(adm_v, en, endo, sid_v, t0_o, t1_o, fg);
  }

  //Bridge 1846-1864 Üsküb Eyalet
  let ott_1850_pol = await getPolityGeom(proxy, 4090, ts(1850, 6, 1));
  if (ott_1850_pol) {
    let ex_1850 = await unionGeoms([bosnia_g, silistria_g, edirne_g, sal_g, ioan_g, nis_g, vidin_g, rum_1846_g, arch_base_pre, carp_ott_ex, wall_mold_u]);
    let uskub_g = await diffGeom(await clipGeom(ott_1850_pol, balkan_eur_poly), ex_1850);
    if (uskub_g && (await approxKm2(uskub_g)) >= 200.0) {
      await resolveAndAppend(out, excluded, "MAG_OTT_USKUB_1846", [{
        t_start: ts(1846),
        t_end: ts(1864),
        geom: uskub_g,
        name: "Üsküb Eyalet",
        endonym: "Üsküb Eyâleti",
        adm_level: 1,
        source: ott_src,
        state_id_override: 4090
      }], proxy, meta);
    }
  }

  let sorted_ott = Array.from(ott_entities.values()).sort((a, b) => {
    let [ka, kb] = [a[0], b[0]];
    if (ka[0] !== kb[0]) return ka[0] - kb[0];
    if (ka[1] !== kb[1]) return ka[1].localeCompare(kb[1]);
    if (ka[2] !== kb[2]) return ka[2].localeCompare(kb[2]);
    return (ka[3] || 0) - (kb[3] || 0);
  });
  for (let i = 0; i < sorted_ott.length; i++) {
    let [[adm_v, en, endo, sid_v], spans] = sorted_ott[i];
    spans.sort((a, b) => a[0] - b[0]);
    let ivs_o = [];
    for (let x = 0; x < spans.length; x++) {
      let [a0, a1, g0] = spans[x];
      if (a1 <= a0 || !g0) continue;
      let ev_o = {
        t_start: a0,
        t_end: a1,
        geom: g0,
        name: en,
        endonym: endo,
        adm_level: adm_v,
        source: ott_src,
        allow_large_constituent: true
      };
      if (sid_v !== null && sid_v !== undefined) ev_o.state_id_override = sid_v;
      ivs_o.push(ev_o);
    }
    if (ivs_o.length > 0) {
      await resolveAndAppend(out, excluded, slugUid("MAG_OTT_OHM", en), ivs_o, proxy, meta);
    }
  }

  //Eyalet of the Archipelago
  if (arch_base_pre) {
    let arch_base = arch_base_pre;
    let morea_no_attica = morea_g ? await clipGeom(morea_g, GeosFramework.makeBox(20.0, 36.0, 23.45, 38.5)) : null;
    if (morea_no_attica) {
      let diff_a = await diffGeom(arch_base, morea_no_attica);
      if (diff_a) arch_base = diff_a;
    }
    let ivs_arch = [];
    let arch_wins = [
      [1533, 1832, await getPolityGeom(proxy, 4090, ts(1777, 6, 1))],
      [1832, 1913, await getPolityGeom(proxy, 4090, ts(1900, 6, 1))]
    ];
    for (let i = 0; i < arch_wins.length; i++) {
      let [ay0, ay1, apol] = arch_wins[i];
      if (!apol) continue;
      let aeur = await clipGeom(apol, balkan_eur_poly);
      let ag = await clipGeom(arch_base, aeur);
      if (ag && (await approxKm2(ag)) >= 50.0) {
        ivs_arch.push({
          t_start: ts(ay0),
          t_end: ts(ay1),
          geom: ag,
          name: "Eyalet of the Archipelago",
          endonym: "Eyâlet-i Cezâyir-i Bahr-i Sefîd",
          adm_level: 1,
          source: rum_src2,
          is_island: true,
          allow_large_constituent: true
        });
      }
    }
    if (ivs_arch.length > 0) {
      await resolveAndAppend(out, excluded, "MAG_OTT_ARCHIPELAGO", ivs_arch, proxy, meta, true);
    }
  }

  let hab_1720_pol = await getPolityGeom(proxy, 3867, ts(1720, 6, 1));
  if (hab_1720_pol) {
    let hab_srb_ex = await unionGeoms([carp_ott_ex, bosnia_g, wall_mold_u]);
    let hab_srb_g = await diffGeom(await clipGeom(hab_1720_pol, balkan_eur_poly), hab_srb_ex);
    if (hab_srb_g && (await approxKm2(hab_srb_g)) >= 200.0) {
      await resolveAndAppend(out, excluded, "MAG_HAB_SERBIA_1718", [{
        t_start: ts(1718, 7, 21),
        t_end: ts(1739, 9, 18),
        geom: hab_srb_g,
        name: "Kingdom of Serbia",
        endonym: "Königreich Serbien / Kraljevina Srbija",
        adm_level: 1,
        source: ott_src,
        state_id_override: 3867,
        allow_large_constituent: true
      }], proxy, meta);
    }
  }

  //Late Ottoman Vilayets in Balkans (1864-1913)
  let ott_1870_raw = await getPolityGeom(proxy, 4090, ts(1870, 6, 1));
  let ott_1870_pol = ott_1870_raw ? await clipGeom(ott_1870_raw, balkan_eur_poly) : null;
  let ott_1900_raw = await getPolityGeom(proxy, 4090, ts(1900, 6, 1));
  let ott_1900_pol = ott_1900_raw ? await clipGeom(ott_1900_raw, balkan_eur_poly) : null;
  let danube_g = null;
  let prizren_g = null;
  if (ott_1870_pol) {
    let danube_parts = [silistria_g, vidin_g, nis_g].filter(Boolean);
    if (danube_parts.length > 0) {
      let ex_dan = await unionGeoms([bosnia_g, wall_mold_u]);
      danube_g = await diffGeom(await clipGeom(await unionGeoms(danube_parts), ott_1870_pol), ex_dan);
      if (danube_g && (await approxKm2(danube_g)) >= 200.0) {
        await resolveAndAppend(out, excluded, "MAG_OTT_DANUBE_1864", [{
          t_start: ts(1864),
          t_end: ts(1878, 7, 13),
          geom: danube_g,
          name: "Danube Vilayet",
          endonym: "Tuna Vilâyeti",
          adm_level: 1,
          source: ott_src,
          state_id_override: 4090,
          allow_large_constituent: true
        }], proxy, meta);
      }
    }
    if (kosovo_g) {
      let ex_prz = await unionGeoms([bosnia_g, danube_g]);
      prizren_g = await diffGeom(await clipGeom(kosovo_g, ott_1870_pol), ex_prz);
      if (prizren_g && (await approxKm2(prizren_g)) >= 200.0) {
        await resolveAndAppend(out, excluded, "MAG_OTT_PRIZREN_1867", [{
          t_start: ts(1867),
          t_end: ts(1878, 7, 13),
          geom: prizren_g,
          name: "Prizren Vilayet",
          endonym: "Prizren Vilâyeti",
          adm_level: 1,
          source: ott_src,
          state_id_override: 4090
        }], proxy, meta);
      }
    }
  }

  async function firstRaw (arg0_sub) {
    let parts = [];
    let keys = Object.keys(ott_by_raw);
    for (let i = 0; i < keys.length; i++) {
      if (keys[i].toLowerCase().indexOf(arg0_sub) !== -1) {
        for (let x = 0; x < ott_by_raw[keys[i]].length; x++) {
          parts.push(ott_by_raw[keys[i]][x][1]);
        }
      }
    }
    //Return statement
    return parts.length > 0 ? await unionGeoms(parts) : null;
  }

  let ott1900_ex = [];
  for (let [, spans] of ott_entities.values()) {
    for (let x = 0; x < spans.length; x++) {
      let [a0, a1, g0] = spans[x];
      if (a0 <= ts(1900, 6, 1) && ts(1900, 6, 1) < a1 && g0) ott1900_ex.push(g0);
    }
  }
  let late_vil_ivs = new Map();
  let late_wins = [
    [ts(1867), ts(1878, 7, 13), ott_1870_pol, [bosnia_g, danube_g, prizren_g, wall_mold_u].filter(Boolean)],
    [ts(1878, 7, 13), ts(1913), ott_1900_pol, ott1900_ex]
  ];
  let vil_defs = [
    ["edirne", "Edirne Vilayet", "Edirne Vilayeti"],
    ["salonica", "Salonica Vilayet", "Selânik Vilayeti"],
    ["ioannina", "Ioannina Vilayet", "Yanya Vilayeti"]
  ];
  for (let i = 0; i < late_wins.length; i++) {
    let [ly0, ly1, lpol, ex_extra] = late_wins[i];
    if (!lpol) continue;
    let rem_ott = lpol;
    if (ex_extra.length > 0) {
      let ex_u = await unionGeoms(ex_extra);
      if (ex_u) rem_ott = await diffGeom(rem_ott, ex_u);
    }
    let claimed_win = [];
    for (let x = 0; x < vil_defs.length; x++) {
      let [kw, vn, ven] = vil_defs[x];
      let kg = await firstRaw(kw);
      if (!kg || !rem_ott) continue;
      let vc = await clipGeom(rem_ott, kg);
      if (vc && (await approxKm2(vc)) >= 100.0) {
        claimed_win.push(vc);
        let k = `${vn}\u0000${ven}`;
        if (!late_vil_ivs.has(k)) late_vil_ivs.set(k, [vn, ven, []]);
        late_vil_ivs.get(k)[2].push({
          t_start: ly0,
          t_end: ly1,
          geom: vc,
          name: vn,
          endonym: ven,
          adm_level: 1,
          source: ott_src,
          state_id_override: 4090,
          allow_large_constituent: true
        });
      }
    }
    if (rem_ott) {
      if (claimed_win.length > 0) {
        let cu = await unionGeoms(claimed_win);
        if (cu) rem_ott = await diffGeom(rem_ott, cu);
      }
      if (rem_ott && (await approxKm2(rem_ott)) >= 150.0) {
        let scutari_box = GeosFramework.makeBox(18.0, 41.15, 20.55, 43.2);
        let g_sc = await clipGeom(rem_ott, scutari_box);
        let g_mn = await diffGeom(rem_ott, scutari_box);
        if (g_sc && (await approxKm2(g_sc)) >= 100.0) {
          let k = "Scutari Vilayet\u0000İşkodra Vilayeti";
          if (!late_vil_ivs.has(k)) late_vil_ivs.set(k, ["Scutari Vilayet", "İşkodra Vilayeti", []]);
          late_vil_ivs.get(k)[2].push({
            t_start: ly0, t_end: ly1, geom: g_sc,
            name: "Scutari Vilayet", endonym: "İşkodra Vilayeti",
            adm_level: 1, source: ott_src, state_id_override: 4090, allow_large_constituent: true
          });
        }
        if (g_mn && (await approxKm2(g_mn)) >= 100.0) {
          let k = "Monastir Vilayet\u0000Manastır Vilayeti";
          if (!late_vil_ivs.has(k)) late_vil_ivs.set(k, ["Monastir Vilayet", "Manastır Vilayeti", []]);
          late_vil_ivs.get(k)[2].push({
            t_start: ly0, t_end: ly1, geom: g_mn,
            name: "Monastir Vilayet", endonym: "Manastır Vilayeti",
            adm_level: 1, source: ott_src, state_id_override: 4090, allow_large_constituent: true
          });
        }
      }
    }
  }
  let sorted_late = Array.from(late_vil_ivs.values()).sort((a, b) => a[0].localeCompare(b[0]));
  for (let i = 0; i < sorted_late.length; i++) {
    let [vn, _ven, ivs_v] = sorted_late[i];
    await resolveAndAppend(out, excluded, slugUid("MAG_OTT_LATE", vn), ivs_v, proxy, meta);
  }

  //Austro-Hungarian Condominium of Bosnia and Herzegovina 6 Kreise
  let ah_ba_feats = await loadGeojsonFeatures(findGeojson("mpidr_austria_hungary_1910_districts.geojson"));
  let ba_kreis_map = tables.ba_kreis_map || {
    "1": ["Banja Luka District", "Okrug Banja Luka / Kreis Banja Luka"],
    "2": ["Bihać District", "Okrug Bihać / Kreis Bihać"],
    "3": ["Mostar District", "Okrug Mostar / Kreis Mostar"],
    "4": ["Mostar District", "Okrug Mostar / Kreis Mostar"],
    "5": ["Sarajevo District", "Okrug Sarajevo / Kreis Sarajevo"],
    "6": ["Sarajevo District", "Okrug Sarajevo / Kreis Sarajevo"],
    "7": ["Travnik District", "Okrug Travnik / Kreis Travnik"],
    "8": ["Donja Tuzla District", "Okrug Donja Tuzla / Kreis Donja Tuzla"]
  };
  let ba_kreis_gs = new Map();
  for (let i = 0; i < ah_ba_feats.length; i++) {
    let pr = ah_ba_feats[i].properties || {};
    if (cleanName(pr.LAND || "") === "BOSNIEN-HERZEGOWINA" && Number(pr.REGION || 0) === 701) {
      let dno = String(Number(pr.DISTRICT || 0));
      if (ba_kreis_map[dno]) {
        let g_ba = await cleanSimpleGeom(ah_ba_feats[i].geometry);
        if (g_ba) {
          let [bk_en, bk_end] = ba_kreis_map[dno];
          let k = `${bk_en}\u0000${bk_end}`;
          if (!ba_kreis_gs.has(k)) ba_kreis_gs.set(k, [bk_en, bk_end, []]);
          ba_kreis_gs.get(k)[2].push(g_ba);
        }
      }
    }
  }
  let ba_kreis_src = sc.cleanSourceString(meta.sources.ah_crownlands);
  let sorted_ba = Array.from(ba_kreis_gs.values()).sort((a, b) => a[0].localeCompare(b[0]));
  for (let i = 0; i < sorted_ba.length; i++) {
    let [bk_en, bk_end, gs] = sorted_ba[i];
    let ug = await unionGeoms(gs);
    if (ug) {
      await resolveAndAppend(out, excluded, slugUid("MAG_BA_KREIS", bk_en), [{
        t_start: ts(1878, 7, 13),
        t_end: ts(1918, 12, 1),
        geom: ug,
        name: bk_en,
        endonym: bk_end,
        adm_level: 1,
        source: ba_kreis_src
      }], proxy, meta);
    }
  }

  //Wallachia, Moldavia, Old Kingdom, and 1930 Romania Judete
  let wall_counties = new Set([
    "Argeș", "Brăila", "Buzău", "Dâmbovița", "Dolj", "Gorj", "Ialomița", "Ilfov",
    "Mehedinți", "Muscel", "Olt", "Prahova", "Romanați", "Râmnicu Sărat",
    "Teleorman", "Vâlcea", "Vlașca"
  ]);
  let mold_west = new Set([
    "Bacău", "Baia", "Botoșani", "Covurlui", "Dorohoi", "Fălciu", "Iași",
    "Neamț", "Putna", "Roman", "Tecuci", "Tutova", "Vaslui"
  ]);
  let mold_buk = new Set(["Câmpulung", "Cernăuți", "Rădăuți", "Suceava"]);
  let mold_bess = new Set(["Bălți", "Cahul", "Lăpușna", "Orhei", "Soroca"]);
  let ro_p_src = sc.cleanSourceString(meta.sources.ro_principates);
  let ro_old_src = sc.cleanSourceString(meta.sources.ro_rohgis);

  for (let i = 0; i < ro_30_all.length; i++) {
    let ft = ro_30_all[i];
    let jnm = cleanName((ft.properties || {}).Nume || "");
    let jg = await cleanSimpleGeom(ft.geometry);
    if (!jnm || !jg) continue;
    if (wall_counties.has(jnm)) {
      await resolveAndAppend(out, excluded, slugUid("MAG_RO_WALL", jnm), [{
        t_start: ts(1450), t_end: ts(1859), geom: jg,
        name: `${jnm} County`, endonym: `Județul ${jnm}`,
        adm_level: 1, source: ro_p_src, state_id_override: 3995
      }], proxy, meta);
    } else if (mold_west.has(jnm)) {
      await resolveAndAppend(out, excluded, slugUid("MAG_RO_MOLD", jnm), [{
        t_start: ts(1450), t_end: ts(1859), geom: jg,
        name: `${jnm} County`, endonym: `Ținutul ${jnm}`,
        adm_level: 1, source: ro_p_src, allow_large_constituent: true
      }], proxy, meta);
    } else if (mold_buk.has(jnm)) {
      await resolveAndAppend(out, excluded, slugUid("MAG_RO_MOLD", jnm), [{
        t_start: ts(1450), t_end: ts(1775, 5, 7), geom: jg,
        name: `${jnm} County`, endonym: `Ținutul ${jnm}`,
        adm_level: 1, source: ro_p_src, allow_large_constituent: true
      }], proxy, meta);
    } else if (mold_bess.has(jnm)) {
      await resolveAndAppend(out, excluded, slugUid("MAG_RO_MOLD", jnm), [{
        t_start: ts(1450), t_end: ts(1812, 5, 28), geom: jg,
        name: `${jnm} County`, endonym: `Ținutul ${jnm}`,
        adm_level: 1, source: ro_p_src, allow_large_constituent: true
      }], proxy, meta);
    }

    if (wall_counties.has(jnm) || mold_west.has(jnm)) {
      await resolveAndAppend(out, excluded, slugUid("MAG_RO_OLD", jnm), [{
        t_start: ts(1859), t_end: ts(1918, 12, 1), geom: jg,
        name: `${jnm} County`, endonym: `Județul ${jnm}`, adm_level: 1, source: ro_old_src
      }], proxy, meta);
    } else if (jnm === "Constanța" || jnm === "Tulcea") {
      await resolveAndAppend(out, excluded, slugUid("MAG_RO_OLD", jnm), [{
        t_start: ts(1878, 7, 13), t_end: ts(1918, 12, 1), geom: jg,
        name: `${jnm} County`, endonym: `Județul ${jnm}`, adm_level: 1, source: ro_old_src
      }], proxy, meta);
    }
  }

  await addSingleLayer(
    out, excluded, proxy, meta,
    ro_30_all, "MAG_RO_1930", ts(1918, 12, 1), ts(1940, 6, 28), 1, "ro_rohgis",
    (arg0_ft) => {
      let jnm = cleanName((arg0_ft.properties || {}).Nume || "");
      return [`${jnm} County`, `Județul ${jnm}`];
    },
    null, null, null, null, null, true
  );

  //SFR Yugoslavia, SHS, YU53, YU91, and Kosovo 1992-2008
  let sfry_rep = await loadGeojsonFeatures(findGeojson("ohm_sfry_yugoslavia_republics_provinces_1946_1991_wgs84.geojson"));
  let yu53_feats = await loadGeojsonFeatures(findGeojson("yugoslavia_sfry_municipalities_1953_yug53_wgs84.geojson"));
  let yu_iso_gs = {};
  for (let i = 0; i < yu53_feats.length; i++) {
    let iso_y = String((yu53_feats[i].properties || {}).ISO || "");
    let gy = await cleanSimpleGeom(yu53_feats[i].geometry);
    if (iso_y && gy) {
      if (!yu_iso_gs[iso_y]) yu_iso_gs[iso_y] = [];
      yu_iso_gs[iso_y].push(gy);
    }
  }
  let kos_parts = [];
  let voj_parts = [];
  for (let i = 0; i < sfry_rep.length; i++) {
    let nm_low = String((sfry_rep[i].properties || {}).name || "").toLowerCase();
    if (nm_low.indexOf("kosovo") !== -1) {
      let g = await cleanSimpleGeom(sfry_rep[i].geometry);
      if (g) kos_parts.push(g);
    } else if (nm_low.indexOf("vojvodina") !== -1) {
      let g = await cleanSimpleGeom(sfry_rep[i].geometry);
      if (g) voj_parts.push(g);
    }
  }
  let kos_u = await unionGeoms(kos_parts);
  let voj_u = await unionGeoms(voj_parts);
  let srb_all = yu_iso_gs.SRB ? await unionGeoms(yu_iso_gs.SRB) : null;
  let srb_ex = await unionGeoms([kos_u, voj_u]);
  let srb_prop = (srb_all && srb_ex) ? await diffGeom(srb_all, srb_ex) : srb_all;
  let yu_src = sc.cleanSourceString(meta.sources.yu_sfry);
  let t_sfry63 = ts(1963, 4, 7);
  let yu_reps_pr = {
    SVN: ["PR Slovenia", "Ljudska republika Slovenija"],
    HRV: ["PR Croatia", "Narodna Republika Hrvatska"],
    BIH: ["PR Bosnia and Herzegovina", "Narodna Republika Bosna i Hercegovina"],
    MNE: ["PR Montenegro", "Narodna Republika Crna Gora / Народна Република Црна Гора"],
    MKD: ["PR Macedonia", "Народна Република Македонија"],
    SRB: ["PR Serbia", "Narodna Republika Srbija / Народна Република Србија"],
    VOJ: ["AP Vojvodina", "Autonomna Pokrajina Vojvodina / Аутономна Покрајина Војводина"],
    KOS: ["AKMO Kosovo-Metohija", "Autonomna Kosovsko-Metohijska Oblast"]
  };
  let yu_reps_cfg = [
    ["SVN", yu_iso_gs.SVN ? await unionGeoms(yu_iso_gs.SVN) : null, ts(1991, 6, 25), "SR Slovenia", "Socialistična republika Slovenija"],
    ["HRV", yu_iso_gs.HRV ? await unionGeoms(yu_iso_gs.HRV) : null, ts(1991, 6, 25), "SR Croatia", "Socijalistička Republika Hrvatska"],
    ["BIH", yu_iso_gs.BIH ? await unionGeoms(yu_iso_gs.BIH) : null, ts(1992, 3, 3), "SR Bosnia and Herzegovina", "Socijalistička Republika Bosna i Hercegovina"],
    ["MNE", yu_iso_gs.MNE ? await unionGeoms(yu_iso_gs.MNE) : null, ts(1992, 4, 27), "SR Montenegro", "Socijalistička Republika Crna Gora / Социјалистичка Република Црна Гора"],
    ["MKD", yu_iso_gs.MKD ? await unionGeoms(yu_iso_gs.MKD) : null, ts(1991, 9, 8), "SR Macedonia", "Социјалистичка Република Македонија (SR Makedonija)"],
    ["SRB", srb_prop, ts(1992, 4, 27), "SR Serbia", "Socijalistička Republika Srbija / Социјалистичка Република Србија"],
    ["VOJ", voj_u, ts(1992, 4, 27), "SAP Vojvodina", "Socijalistička Autonomna Pokrajina Vojvodina / Војводина"],
    ["KOS", kos_u, ts(1992, 4, 27), "SAP Kosovo", "Socijalistička Autonomna Pokrajina Kosovo / Косово / Kosova"]
  ];
  for (let i = 0; i < yu_reps_cfg.length; i++) {
    let [rc_id, rc_g, rc_t1, rc_en, rc_end] = yu_reps_cfg[i];
    if (rc_g) {
      let [pr_en, pr_end] = yu_reps_pr[rc_id];
      let yu_ivs = [{ t_start: ts(1946, 1, 31), t_end: Math.min(t_sfry63, rc_t1), geom: rc_g, name: pr_en, endonym: pr_end, adm_level: 1, source: yu_src }];
      if (rc_t1 > t_sfry63) yu_ivs.push({ t_start: t_sfry63, t_end: rc_t1, geom: rc_g, name: rc_en, endonym: rc_end, adm_level: 1, source: yu_src });
      await resolveAndAppend(out, excluded, `MAG_YU_REP_${rc_id}`, yu_ivs, proxy, meta);
    }
  }
  let koy_feats = (await loadGeojsonFeatures(findGeojson("ohm_balkans_danubian_ottoman_polities_1526_1990_wgs84.geojson")))
    .filter((arg0_ft) => String((arg0_ft.properties || {}).ohm_rel_id || "") === "2747831");
  let koy_parts = [];
  for (let i = 0; i < koy_feats.length; i++) {
    let gk = await cleanSimpleGeom(koy_feats[i].geometry);
    if (gk) koy_parts.push(gk);
  }
  let koy_g = await unionGeoms(koy_parts);
  let shs_names = tables.shs_names || {
    SVN: ["Slovenia", "Dravska / Slovenija"],
    HRV: ["Croatia, Slavonia and Dalmatia", "Hrvatska, Slavonija i Dalmacija"],
    BIH: ["Bosnia and Herzegovina", "Bosna i Hercegovina"],
    MNE: ["Montenegro", "Crna Gora"],
    MKD: ["Southern Serbia (Vardar)", "Južna Srbija (Makedonija)"],
    SRB: ["Northern Serbia", "Severna Srbija"],
    VOJ: ["Banat, Bačka and Baranja", "Banat, Bačka i Baranja"],
    KOS: ["Old Serbia (Kosovo-Metohija)", "Stara Srbija (Kosovo)"]
  };
  if (koy_g) {
    for (let i = 0; i < yu_reps_cfg.length; i++) {
      let [rc_id, rc_g] = yu_reps_cfg[i];
      if (rc_g) {
        let shs_g = await clipGeom(rc_g, koy_g);
        if (shs_g) {
          let [shs_en, shs_end] = shs_names[rc_id];
          await resolveAndAppend(out, excluded, `MAG_YU_SHS_${rc_id}`, [{
            t_start: ts(1918, 12, 1), t_end: ts(1929, 10, 3), geom: shs_g, name: shs_en, endonym: shs_end, adm_level: 1, source: yu_src
          }], proxy, meta);
        }
      }
    }
  }

  let ne1_feats = await loadGeojsonFeatures(mc.CENTAUR_NE1);
  async function unionCode (arg0_feats, arg1_prop, arg2_val) {
    let parts = [];
    for (let i = 0; i < arg0_feats.length; i++) {
      if ((arg0_feats[i].properties || {})[arg1_prop] === arg2_val) {
        let g = await cleanSimpleGeom(arg0_feats[i].geometry);
        if (g) parts.push(g);
      }
    }
    //Return statement
    return await unionGeoms(parts);
  }

  let rep_masks_91 = [
    ["SVN", ts(1991, 6, 25), await unionCode(n3_24_all, "CNTR_CODE", "SI")],
    ["HRV", ts(1991, 6, 25), await unionCode(n3_24_all, "CNTR_CODE", "HR")],
    ["MKD", ts(1991, 9, 8), await unionCode(n3_24_all, "CNTR_CODE", "MK")],
    ["BIH", ts(1992, 3, 3), await unionCode(ne1_feats, "iso_a2", "BA")],
    ["MNE", ts(1992), await unionCode(ne1_feats, "iso_a2", "ME")],
    ["SRB", ts(1992), null]
  ];
  await addSingleLayer(
    out, excluded, proxy, meta,
    yu53_feats, "MAG_YU53", ts(1946, 1, 31), ts(1971), 2, "yu_sfry",
    (arg0_ft) => {
      let pr = arg0_ft.properties || {};
      return yuResolve(pr.NAME_2 || "", pr.ISO || "", 1953, meta);
    },
    null, null, null, null, null, true
  );
  let y91_all = await loadGeojsonFeatures(findGeojson("yugoslavia_sfry_municipalities_1991_yug91_wgs84.geojson"));
  let y91_src = sc.cleanSourceString(meta.sources.yu_sfry);
  for (let i = 0; i < y91_all.length; i++) {
    let ft = y91_all[i];
    let raw_y = (ft.properties || {}).name || "";
    let gy = await cleanSimpleGeom(ft.geometry);
    if (!raw_y || !gy) continue;
    let pt = await GeosFramework.representativePoint(gy);
    let iso_y = "SRB";
    let t_end_y = ts(1992);
    if (pt) {
      let pt_g = Array.isArray(pt) ? { type: "Point", coordinates: pt } : pt;
      for (let x = 0; x < rep_masks_91.length; x++) {
        let [r_iso, r_tend, r_mask] = rep_masks_91[x];
        if (r_mask && (await GeosFramework.contains(r_mask, pt_g))) {
          iso_y = r_iso;
          t_end_y = r_tend;
          break;
        }
      }
    }
    let [y_en, y_end] = yuResolve(raw_y, iso_y, 1991, meta);
    await resolveAndAppend(out, excluded, slugUid("MAG_YU91", `${iso_y}_${y_en}`), [{
      t_start: ts(1971), t_end: t_end_y, geom: gy, name: y_en, endonym: y_end, adm_level: 2, source: y91_src
    }], proxy, meta);
  }

  let xk_2000_pol = await getPolityGeom(proxy, 7717, ts(2000, 6, 1));
  if (xk_2000_pol) {
    let xk_src = sc.cleanSourceString(meta.sources.yu_sfry);
    for (let i = 0; i < y91_all.length; i++) {
      let ft = y91_all[i];
      let pr = ft.properties || {};
      let raw_x = pr.name || "";
      let iso_x = pr.ISO || "";
      let gx = await cleanSimpleGeom(ft.geometry);
      if (!gx) continue;
      let gx_c = await clipGeom(gx, xk_2000_pol);
      if (!gx_c || (await approxKm2(gx_c)) < 20.0) continue;
      let res_x = yuResolve(raw_x, iso_x, 1991, meta);
      if (!res_x || !res_x[0]) continue;
      let [x_en, x_end] = res_x;
      await resolveAndAppend(out, excluded, slugUid("MAG_XK_MUN92", x_en), [{
        t_start: ts(1992), t_end: ts(2008), geom: gx_c, name: x_en, endonym: x_end, adm_level: 1, source: xk_src
      }], proxy, meta);
    }
  }
  let _unused_rep = repairGeom;
}

module.exports = {
  extractBalkansPartA
};
