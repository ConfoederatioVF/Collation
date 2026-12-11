"use strict";

/**
 * MAGNETIC section 06 part B: Eurostat NUTS-2/3, Baltics, Nordics, Balkans, and microstates.
 * @module magnetic/mag_sec_balkans_mod
 */

let lib = require("../region_extractor_lib");
let mc = require("./mag_common");
let adm_core = require("./mag_adm23_core");
let balkans_a = require("./mag_sec_balkans_a");

let GeosFramework = lib.GeosFramework;
let addSingleLayer = mc.addSingleLayer;
let approxKm2 = lib.approxKm2;
let cleanName = mc.cleanName;
let cleanSimpleGeom = mc.cleanSimpleGeom;
let clipGeom = mc.clipGeom;
let diffGeom = mc.diffGeom;
let findGeojson = mc.findGeojson;
let frenchDepEndonym = mc.frenchDepEndonym;
let getPolityGeom = mc.getPolityGeom;
let loadGeojsonFeatures = mc.loadGeojsonFeatures;
let repairGeom = lib.repairGeom;
let resolveAndAppend = mc.resolveAndAppend;
let sc = lib.sc;
let slugUid = mc.slugUid;
let ts = lib.ts;
let unionGeoms = mc.unionGeoms;


/**
 * Builds resolved English and endonym label pair for a NUTS-3 2024 feature.
 * @alias magnetic.mag_sec_balkans_mod.resolveNuts3Name
 * @param {Object} arg0_ft
 * @param {string} arg1_cntr
 * @param {Object} arg2_meta
 * @returns {Array<string>}
 */
function resolveNuts3Name (arg0_ft, arg1_cntr, arg2_meta) {
  //Convert from parameters
  let c = arg1_cntr;
  let ft = arg0_ft;
  let meta = arg2_meta;

  //Declare local instance variables.
  let al_map = meta.albania_qarku || {};
  let bg_map = meta.bulgaria_oblasti || {};
  let cz_sk_en = meta.cz_sk_nuts3_english || {};
  let el3_map = meta.el_nuts3_english || {};
  let lv_map = meta.lv_regions_en || {};
  let mk_map = meta.north_macedonia_regions || {};
  let nid = String((ft.properties || {}).NUTS_ID || "");
  let raw = cleanName((ft.properties || {}).NUTS_NAME || "");
  let rs_map = meta.serbia_okruzi || {};
  let se_map = meta.se_counties_en || {};
  let si_map = meta.slovenia_regions || {};
  let xk_map = meta.kosovo_districts || {};

  if (c === "EL" && el3_map[nid]) return [el3_map[nid].name, el3_map[nid].endonym];
  if (c === "BG" && bg_map[nid]) return [bg_map[nid].name, bg_map[nid].endonym];
  if (c === "RS" && rs_map[nid]) return [rs_map[nid].name, rs_map[nid].endonym];
  if (c === "MK" && mk_map[nid]) return [mk_map[nid].name, mk_map[nid].endonym];
  if (c === "AL" && al_map[raw]) return [al_map[raw].name, al_map[raw].endonym];
  if (c === "SI" && si_map[raw]) return [si_map[raw].name, si_map[raw].endonym];
  if (c === "XK" && xk_map[raw]) return [xk_map[raw].name, xk_map[raw].endonym];
  if (c === "MT") return nid === "MT001" ? ["Malta", "Malta"] : ["Gozo and Comino", "Għawdex u Kemmuna"];
  if (c === "DE") {
    if (raw.indexOf(", Kreisfreie Stadt") !== -1) {
      let city = raw.replace(", Kreisfreie Stadt", "").trim();
      return [`${city} (Urban District)`, raw];
    }
    if (raw.indexOf(", Stadtkreis") !== -1) {
      let city = raw.replace(", Stadtkreis", "").trim();
      return [`${city} (Urban District)`, raw];
    }
    if (raw.endsWith(", Landkreis")) {
      let city = raw.slice(0, raw.length - ", Landkreis".length).trim();
      return [`${city} District`, `Landkreis ${city}`];
    }
    if (raw.startsWith("Landkreis ")) {
      let city = raw.slice("Landkreis ".length).trim();
      return [`${city} District`, raw];
    }
    if (raw === "Region Hannover") return ["Hanover Region", raw];
    if (raw.startsWith("Regionalverband ")) {
      let city = raw.slice("Regionalverband ".length).trim();
      return [`${city} Regional Association`, raw];
    }
    if (raw.startsWith("Städteregion ")) {
      let city = raw.slice("Städteregion ".length).trim();
      return [`${city} City Region`, raw];
    }
    if (raw.endsWith("kreis") || raw.endsWith("Kreis")) return [raw, raw];
    return [`${raw} District`, `Landkreis ${raw}`];
  }
  if (c === "FR") return [raw, frenchDepEndonym(raw, meta)];
  if (c === "AT") {
    let en_at = raw
      .replace("Wien", "Vienna")
      .replace("Niederösterreich-Süd", "Southern Lower Austria")
      .replace("Niederösterreich", "Lower Austria")
      .replace("Oberösterreich", "Upper Austria")
      .replace("Westliche Obersteiermark", "Western Upper Styria")
      .replace("Östliche Obersteiermark", "Eastern Upper Styria")
      .replace("West- und Südsteiermark", "West and South Styria")
      .replace("Oststeiermark", "East Styria")
      .replace("Steiermark", "Styria")
      .replace("Unterkärnten", "Lower Carinthia")
      .replace("Oberkärnten", "Upper Carinthia")
      .replace("Kärnten", "Carinthia")
      .replace("Osttirol", "East Tyrol")
      .replace("Tirol", "Tyrol")
      .replace("Nordburgenland", "North Burgenland")
      .replace("Mittelburgenland", "Central Burgenland")
      .replace("Südburgenland", "South Burgenland")
      .replace("Wiener Umland/Nordteil", "Vienna Surroundings North")
      .replace("Wiener Umland/Südteil", "Vienna Surroundings South")
      .replace("Salzburg und Umgebung", "Salzburg and Surroundings");
    return [en_at, raw];
  }
  if (c === "SE") return [se_map[raw] || raw.replace(" län", " County"), raw];
  if (c === "LV" && lv_map[raw]) return [lv_map[raw].name, lv_map[raw].endonym];
  if (c === "IT") return [`${raw} Province`, `Provincia di ${raw}`];
  if ((c === "CZ" || c === "SK") && cz_sk_en[raw]) return [cz_sk_en[raw], raw];
  if (c === "HU") return [`${raw} County`, raw === "Budapest" ? raw : `${raw} vármegye`];
  if (c === "RO") return [`${raw} County`, raw.indexOf("Bucure") !== -1 ? `Municipiul ${raw}` : `Județul ${raw}`];
  if (c === "HR") return [`${raw.replace(" županija", "")} County`, raw];
  if (c === "LT") return [`${raw.replace(" apskritis", "")} County`, raw];
  if (c === "PL") return [`${raw} Subregion`, `Podregion ${raw}`];

  //Return statement
  return [raw, raw];
}


/**
 * Extracts Eurostat NUTS-2/3 and NE1 non-NUTS/Baltics/Balkans/microstate layers.
 * @alias magnetic.mag_sec_balkans_mod.extractBalkansModernPartB
 * @param {Array<Object>} arg0_out
 * @param {Array<Object>} arg1_excluded
 * @param {Object} arg2_proxy
 * @param {Object} arg3_meta
 * @returns {Promise<void>}
 */
async function extractBalkansModernPartB (arg0_out, arg1_excluded, arg2_proxy, arg3_meta) {
  //Convert from parameters
  let excluded = arg1_excluded;
  let meta = arg3_meta;
  let out = arg0_out;
  let proxy = arg2_proxy;

  //Declare local instance variables.
  let tables = mc.getMagneticTables();
  let n2_feats = await loadGeojsonFeatures(findGeojson("eurostat_nuts2_2021_10m.geojson"));
  let n3_24 = await loadGeojsonFeatures(findGeojson("eurostat_nuts3_2024_03m.geojson"));
  let n3_21 = await loadGeojsonFeatures(findGeojson("eurostat_nuts3_2021_03m.geojson"));

  //Greece 13 Perifereies (1987+)
  let el_map = meta.greece_perifereies || {};
  for (let i = 0; i < n2_feats.length; i++) {
    let ft = n2_feats[i];
    let nid = String((ft.properties || {}).id || "");
    if (el_map[nid]) {
      let info = el_map[nid];
      let iv = {
        t_start: ts(1987), t_end: null, geom: await repairGeom(ft.geometry),
        name: info.name, endonym: info.endonym, adm_level: 1,
        source: sc.cleanSourceString(meta.sources.eurostat_nuts),
        is_island: Boolean(info.island), allow_remote: false
      };
      await resolveAndAppend(out, excluded, `MAG_EL_PER_${nid}`, [iv], proxy, meta, Boolean(info.island));
    }
  }

  //Germany 16 Bundeslaender (1990+)
  let de_map = meta.german_modern_laender || {};
  let de_geoms = {};
  for (let i = 0; i < n3_24.length; i++) {
    let nid = String((n3_24[i].properties || {}).NUTS_ID || "");
    if (nid.startsWith("DE") && nid.length >= 3 && de_map[nid.slice(0, 3)]) {
      let g = await cleanSimpleGeom(n3_24[i].geometry);
      if (g) {
        let k = nid.slice(0, 3);
        if (!de_geoms[k]) de_geoms[k] = [];
        de_geoms[k].push(g);
      }
    }
  }
  let de_keys = Object.keys(de_geoms).sort();
  for (let i = 0; i < de_keys.length; i++) {
    let k = de_keys[i];
    let info = de_map[k];
    await resolveAndAppend(out, excluded, `MAG_DE_MOD_${k}`, [{
      t_start: ts(1990), t_end: null, geom: await unionGeoms(de_geoms[k]),
      name: info.name, endonym: info.endonym, adm_level: 1,
      source: sc.cleanSourceString(meta.sources.de_modern)
    }], proxy, meta);
  }

  //Austria 9 Bundeslaender (1918-1938 & 1955+)
  let at_n2 = n2_feats.filter((arg0_ft) => String((arg0_ft.properties || {}).id || "").startsWith("AT"));
  let at_l_map = meta.at_laender_en || {};
  await addSingleLayer(
    out, excluded, proxy, meta,
    at_n2, "MAG_AT_L_PRE", ts(1918, 11, 12), ts(1938, 3, 12), 1, "eurostat_nuts",
    (arg0_ft) => {
      let raw = cleanName((arg0_ft.properties || {}).na || "");
      return at_l_map[raw] ? [at_l_map[raw].name, at_l_map[raw].endonym] : [raw, raw];
    },
    null, null, null, null, null, true
  );
  await addSingleLayer(
    out, excluded, proxy, meta,
    at_n2, "MAG_AT_L_POST", ts(1955, 7, 27), null, 1, "eurostat_nuts",
    (arg0_ft) => {
      let raw = cleanName((arg0_ft.properties || {}).na || "");
      return at_l_map[raw] ? [at_l_map[raw].name, at_l_map[raw].endonym] : [raw, raw];
    },
    null, null, null, null, null, true
  );

  //UK 12 Countries/Regions (1996+)
  let uk_n1 = meta.uk_nuts1_regions || {};
  let uk_geoms = {};
  for (let i = 0; i < n2_feats.length; i++) {
    let nid = String((n2_feats[i].properties || {}).id || "");
    if (nid.startsWith("UK") && uk_n1[nid.slice(0, 3)]) {
      let g = await cleanSimpleGeom(n2_feats[i].geometry);
      if (g) {
        let k = nid.slice(0, 3);
        if (!uk_geoms[k]) uk_geoms[k] = [];
        uk_geoms[k].push(g);
      }
    }
  }
  let uk_keys = Object.keys(uk_geoms).sort();
  for (let i = 0; i < uk_keys.length; i++) {
    let k = uk_keys[i];
    let info = uk_n1[k];
    await resolveAndAppend(out, excluded, `MAG_UK_N1_${k}`, [{
      t_start: ts(1996), t_end: null, geom: await unionGeoms(uk_geoms[k]),
      name: info.name, endonym: info.endonym, adm_level: 1,
      source: sc.cleanSourceString(meta.sources.eurostat_nuts)
    }], proxy, meta);
  }

  //Italy 21 Regioni (1970+)
  let it_map = meta.italy_regioni || {};
  for (let i = 0; i < n2_feats.length; i++) {
    let ft = n2_feats[i];
    let nid = String((ft.properties || {}).id || "");
    if (it_map[nid]) {
      let info = it_map[nid];
      let ig = await cleanSimpleGeom(ft.geometry);
      if (ig) {
        await resolveAndAppend(out, excluded, `MAG_IT_REG_${nid}`, [{
          t_start: ts(1970), t_end: null, geom: ig,
          name: info.name, endonym: info.endonym, adm_level: 1,
          source: sc.cleanSourceString(meta.sources.italy_modern),
          is_island: Boolean(info.island), allow_remote: false
        }], proxy, meta, Boolean(info.island));
      }
    }
  }

  //Poland 16 Voivodeships (1999+)
  let pl_map = meta.poland_voivodeships_modern || {};
  let pl_geoms = {};
  for (let i = 0; i < n2_feats.length; i++) {
    let nid = String((n2_feats[i].properties || {}).id || "");
    if (nid.startsWith("PL")) {
      let k = nid.startsWith("PL9") ? "PL9" : nid;
      if (pl_map[k]) {
        let g = await cleanSimpleGeom(n2_feats[i].geometry);
        if (g) {
          if (!pl_geoms[k]) pl_geoms[k] = [];
          pl_geoms[k].push(g);
        }
      }
    }
  }
  let pl_keys = Object.keys(pl_geoms).sort();
  for (let i = 0; i < pl_keys.length; i++) {
    let k = pl_keys[i];
    let info = pl_map[k];
    await resolveAndAppend(out, excluded, `MAG_PL_MOD_${k}`, [{
      t_start: ts(1999), t_end: null, geom: await unionGeoms(pl_geoms[k]),
      name: info.name, endonym: info.endonym, adm_level: 1,
      source: sc.cleanSourceString(meta.sources.pl_modern)
    }], proxy, meta);
  }

  //Norway NUTS-3 2021 & 2024 + Svalbard/Jan Mayen
  let no_clean = meta.norway_nuts3_clean || {};
  let no_n3_parts = [];
  for (let i = 0; i < n3_24.length; i++) {
    let pr = n3_24[i].properties || {};
    if (pr.CNTR_CODE === "NO" && pr.NUTS_ID !== "NO0B1" && pr.NUTS_ID !== "NO0B2") {
      let g = await cleanSimpleGeom(n3_24[i].geometry);
      if (g) no_n3_parts.push(g);
    }
  }
  let no_land_n3 = await unionGeoms(no_n3_parts);
  let no_n3_specs = [[n3_21, 2020, 2024, "NO21"], [n3_24, 2024, null, "NO24"]];
  for (let i = 0; i < no_n3_specs.length; i++) {
    let [feats_n3, y0, y1, tag] = no_n3_specs[i];
    let no_sub = feats_n3.filter((arg0_ft) => {
      let pr = arg0_ft.properties || {};
      return pr.CNTR_CODE === "NO" || String(pr.id || "").startsWith("NO");
    });
    if (tag === "NO21" && no_land_n3) {
      let clipped_no = [];
      for (let x = 0; x < no_sub.length; x++) {
        let ft = no_sub[x];
        let pr = ft.properties || {};
        let nid_n = String(pr.NUTS_ID || pr.id || "");
        if (nid_n === "NO0B1" || nid_n === "NO0B2") continue;
        let gn = await cleanSimpleGeom(ft.geometry);
        if (gn) {
          let gc = await clipGeom(gn, no_land_n3);
          if (!gc) gc = gn;
          if (gc && (await approxKm2(gc)) >= 5.0) {
            clipped_no.push(Object.assign({}, ft, { geometry: gc }));
          }
        }
      }
      no_sub = clipped_no;
    }
    await addSingleLayer(
      out, excluded, proxy, meta,
      no_sub, `MAG_${tag}`, ts(y0), y1 ? ts(y1) : null, 2, "no_kartverket",
      (arg0_ft) => {
        let pr = arg0_ft.properties || {};
        let nid_n = String(pr.NUTS_ID || pr.id || "");
        let raw = cleanName(pr.NUTS_NAME || pr.na || "");
        if (nid_n === "NO0B1" || nid_n === "NO0B2") return null;
        if (no_clean[raw]) return [no_clean[raw].name, no_clean[raw].endonym];
        return [raw, `${raw} fylke`];
      },
      null, null, null, null, null, true
    );
  }

  let no_arctic_sids = await adm_core.resolveSidsAtPoints(proxy, [[10.75, 59.91]], ts(1925), ts(2025));
  let no_arctic_defs = [["NO0B1", "Jan Mayen", "Jan Mayen"], ["NO0B2", "Svalbard", "Svalbard"]];
  for (let i = 0; i < no_arctic_defs.length; i++) {
    let [nid, nm, endo] = no_arctic_defs[i];
    let items_n = [];
    for (let x = 0; x < n3_24.length; x++) {
      if ((n3_24[x].properties || {}).NUTS_ID === nid) {
        let g = await cleanSimpleGeom(n3_24[x].geometry);
        if (g) items_n.push([g, nm, endo, true]);
      }
    }
    if (items_n.length > 0 && no_arctic_sids.length > 0) {
      await adm_core.appendFastSovereignLayer(
        out, excluded, proxy, meta,
        items_n, `MAG_NO_${nid}`, ts(1925), null, 1, "no_kartverket",
        no_arctic_sids, 0.0
      );
    }
  }

  //NUTS-3 2024 across EU/EFTA/Balkans/Baltics
  let nuts3_rules = tables.nuts3_rules || {};
  let nuts_pts = tables.nuts_pts || {};
  let nuts3_cntrs = Object.keys(nuts3_rules).sort();
  for (let i = 0; i < nuts3_cntrs.length; i++) {
    let cntr = nuts3_cntrs[i];
    let [y0, y1, adm_l] = nuts3_rules[cntr];
    let sub = n3_24.filter((arg0_ft) => {
      let pr = arg0_ft.properties || {};
      return pr.CNTR_CODE === cntr && !String(pr.NUTS_ID || "").startsWith("FRY");
    });
    let t0_n3 = Array.isArray(y0) ? ts(y0[0], y0[1], y0[2]) : ts(y0);
    let t1_n3 = y1 ? (Array.isArray(y1) ? ts(y1[0], y1[1], y1[2]) : ts(y1)) : null;
    let grp_n3 = new Map();
    for (let x = 0; x < sub.length; x++) {
      let nm_pair = resolveNuts3Name(sub[x], cntr, meta);
      if (nm_pair && nm_pair[0]) {
        let g = await repairGeom(sub[x].geometry);
        if (g) {
          let key = `${nm_pair[0]}\u0000${nm_pair[1]}`;
          if (!grp_n3.has(key)) grp_n3.set(key, [nm_pair[0], nm_pair[1], []]);
          grp_n3.get(key)[2].push(g);
        }
      }
    }
    let items_n3 = [];
    for (let [en, end, gs] of grp_n3.values()) {
      let ug = gs.length > 1 ? await unionGeoms(gs) : gs[0];
      if (ug) items_n3.push([ug, en, end, false]);
    }
    let n3_sids = await adm_core.resolveSidsAtPoints(proxy, nuts_pts[cntr] || [], t0_n3, t1_n3);
    if (cntr === "RO") n3_sids = n3_sids.filter((arg0_s) => Number(arg0_s) !== 7150);
    else if (cntr === "BE") n3_sids = [6182];

    await adm_core.appendFastSovereignLayer(
      out, excluded, proxy, meta,
      items_n3, `MAG_N3_${cntr}`, t0_n3, t1_n3, adm_l, "eurostat_nuts",
      n3_sids, 0.002
    );
    if (cntr === "FR") {
      let fr82_sids = await adm_core.resolveSidsAtPoints(proxy, nuts_pts.FR || [], ts(1982), null);
      await adm_core.appendFastSovereignLayer(
        out, excluded, proxy, meta,
        items_n3, "MAG_FR_DEP82", ts(1982), null, 2, "fr_modern",
        fr82_sids, 0.002
      );
    } else if (cntr === "HU") {
      let hu99_sids = await adm_core.resolveSidsAtPoints(proxy, nuts_pts.HU || [], ts(1999), null);
      await adm_core.appendFastSovereignLayer(
        out, excluded, proxy, meta,
        items_n3, "MAG_N3_HU_ADM2", ts(1999), null, 2, "eurostat_nuts",
        hu99_sids, 0.002
      );
    } else if (cntr === "BG") {
      let bg07_sids = await adm_core.resolveSidsAtPoints(proxy, nuts_pts.BG || [], ts(2007), null);
      await adm_core.appendFastSovereignLayer(
        out, excluded, proxy, meta,
        items_n3, "MAG_N3_BG_ADM2", ts(2007), null, 2, "eurostat_nuts",
        bg07_sids, 0.002
      );
    }
  }

  //NUTS-2 Modern ADM1 for Hungary (1999+) & Bulgaria (2007+)
  let n2_en_map = tables.n2_en_map || {};
  let n2_pts = { HU: [[19.04, 47.50], [21.63, 47.53]], BG: [[23.32, 42.70], [27.91, 43.21]] };
  let n2_cfgs = [["HU", 1999], ["BG", 2007]];
  for (let i = 0; i < n2_cfgs.length; i++) {
    let [c2, y2] = n2_cfgs[i];
    let sub2 = n2_feats.filter((arg0_ft) => String((arg0_ft.properties || {}).id || "").startsWith(c2));
    let grp_n2 = new Map();
    for (let x = 0; x < sub2.length; x++) {
      let pr = sub2[x].properties || {};
      let nid2 = String(pr.id || "");
      let raw2 = cleanName(pr.na || "");
      let nm_pair = n2_en_map[nid2] || [raw2, raw2];
      if (nm_pair && nm_pair[0]) {
        let g = await repairGeom(sub2[x].geometry);
        if (g) {
          let key = `${nm_pair[0]}\u0000${nm_pair[1]}`;
          if (!grp_n2.has(key)) grp_n2.set(key, [nm_pair[0], nm_pair[1], []]);
          grp_n2.get(key)[2].push(g);
        }
      }
    }
    let items_n2 = [];
    for (let [en, end, gs] of grp_n2.values()) {
      let ug = gs.length > 1 ? await unionGeoms(gs) : gs[0];
      if (ug) items_n2.push([ug, en, end, false]);
    }
    let n2_sids = await adm_core.resolveSidsAtPoints(proxy, n2_pts[c2], ts(y2), null);
    await adm_core.appendFastSovereignLayer(
      out, excluded, proxy, meta,
      items_n2, `MAG_N2_${c2}`, ts(y2), null, 1, "eurostat_nuts",
      n2_sids, 0.002
    );
  }

  //NE1 Modern Non-NUTS / Microstates / Baltics / Balkans
  let ne1_feats = await loadGeojsonFeatures(mc.CENTAUR_NE1);
  let dk_ne = ne1_feats.filter((arg0_ft) => (arg0_ft.properties || {}).iso_a2 === "DK");
  let dk_rmap = meta.dk_regions_en || {};
  await addSingleLayer(
    out, excluded, proxy, meta,
    dk_ne, "MAG_DK_REG07", ts(2007), null, 1, "ne_modern",
    (arg0_ft) => {
      let raw = cleanName((arg0_ft.properties || {}).name || "");
      return dk_rmap[raw] ? [dk_rmap[raw].name, dk_rmap[raw].endonym] : [raw, raw];
    },
    null, null, null, null, null, true
  );

  //Estonia Historical & Modern
  let ee_ne = ne1_feats.filter((arg0_ft) => (arg0_ft.properties || {}).iso_a2 === "EE");
  await addSingleLayer(
    out, excluded, proxy, meta,
    ee_ne, "MAG_EE_MK", ts(1991), null, 1, "baltics_hist",
    (arg0_ft) => {
      let nm = cleanName((arg0_ft.properties || {}).name || "");
      return [`${nm} County`, `${nm} maakond`];
    },
    null, null, null, null, null, true
  );
  await addSingleLayer(
    out, excluded, proxy, meta,
    ee_ne, "MAG_EE_IW", ts(1918, 2, 24), ts(1940, 6, 17), 1, "baltics_hist",
    (arg0_ft) => {
      let nm = cleanName((arg0_ft.properties || {}).name || "");
      return [`${nm} County`, `${nm} maakond`];
    },
    null, null, null, null, null, true
  );

  let ee_by_nm = {};
  for (let i = 0; i < ee_ne.length; i++) {
    let enm_e = cleanName((ee_ne[i].properties || {}).name || "");
    let eg = await cleanSimpleGeom(ee_ne[i].geometry);
    if (enm_e && eg) {
      ee_by_nm[enm_e] = ee_by_nm[enm_e] ? await unionGeoms([ee_by_nm[enm_e], eg]) : eg;
    }
  }
  let balt_src = sc.cleanSourceString(meta.sources.baltics_hist);
  let liv_1400_gs = [];
  for (let i = 0; i < out.length; i++) {
    let rec_e = out[i];
    if (String(rec_e.entity_uid || "").toUpperCase().indexOf("LIVONIAN") !== -1) {
      let tl = rec_e.timeline || [];
      for (let x = 0; x < tl.length; x++) {
        let gg_e = tl[x].geom;
        if (gg_e && gg_e !== "SAME" && typeof gg_e === "object") liv_1400_gs.push(gg_e);
      }
    }
  }
  let liv_1400_u = await unionGeoms(liv_1400_gs);
  let tm_defs = [
    ["MAG_EE_DORPAT_1450", "Bishopric of Dorpat", "Bistum Dorpat / Tartu piiskopkond", ["Tartu", "Jõgeva", "Põlva", "Võru", "Valga"]],
    ["MAG_EE_OSELWIEK_1450", "Bishopric of Ösel-Wiek", "Bistum Ösel-Wiek / Saare-Lääne piiskopkond", ["Saare", "Hiiu", "Lääne"]],
    ["MAG_EE_ESTLAND_1450", "Bailiwick of Estonia", "Gebiet Estland / Eestimaa", ["Harju", "Rapla", "Järva", "Lääne-Viru", "Ida-Viru"]]
  ];
  for (let i = 0; i < tm_defs.length; i++) {
    let [uid_tm, en_tm, endo_tm, mbrs_tm] = tm_defs[i];
    let gs_tm = mbrs_tm.map((arg0_m) => ee_by_nm[arg0_m]).filter(Boolean);
    if (gs_tm.length > 0) {
      let ug_tm = await unionGeoms(gs_tm);
      if (liv_1400_u && ug_tm) ug_tm = await diffGeom(ug_tm, liv_1400_u);
      if (ug_tm && (await approxKm2(ug_tm)) >= 100.0) {
        await resolveAndAppend(out, excluded, uid_tm, [{
          t_start: ts(1450), t_end: ts(1561), geom: ug_tm,
          name: en_tm, endonym: endo_tm, adm_level: 1, source: balt_src, state_id_override: 3258
        }], proxy, meta);
      }
    }
  }

  let ee_swe_defs = [
    ["MAG_EE_SWE_HARRIEN", "Harrien County (Estonia)", "Harrien / Harjumaa", ["Harju", "Rapla"], ts(1561)],
    ["MAG_EE_SWE_WIERLAND", "Wierland County (Estonia)", "Wierland / Virumaa", ["Lääne-Viru", "Ida-Viru"], ts(1561)],
    ["MAG_EE_SWE_JERWEN", "Jerwen County (Estonia)", "Jerwen / Järvamaa", ["Järva"], ts(1561)],
    ["MAG_EE_SWE_WIEK", "Wiek County (Estonia)", "Wiek / Läänemaa", ["Lääne", "Hiiu"], ts(1561)],
    ["MAG_EE_OSEL", "Ösel (Saaremaa)", "Ösel / Saaremaa", ["Saare"], ts(1559)]
  ];
  for (let i = 0; i < ee_swe_defs.length; i++) {
    let [uid_se, en_se, endo_se, mbrs_se, t0_se] = ee_swe_defs[i];
    let gs_se = mbrs_se.map((arg0_m) => ee_by_nm[arg0_m]).filter(Boolean);
    if (gs_se.length > 0) {
      let ug_se = await unionGeoms(gs_se);
      if (!ug_se) continue;
      let ivs_se = uid_se === "MAG_EE_OSEL"
        ? [
          { t_start: ts(1559), t_end: ts(1645, 8, 13), geom: ug_se, name: en_se, endonym: endo_se, adm_level: 1, source: balt_src, is_island: true },
          { t_start: ts(1645, 8, 13), t_end: ts(1721, 9, 10), geom: ug_se, name: en_se, endonym: endo_se, adm_level: 1, source: balt_src, is_island: true }
        ]
        : [{ t_start: t0_se, t_end: ts(1721, 9, 10), geom: ug_se, name: en_se, endonym: endo_se, adm_level: 1, source: balt_src }];
      await resolveAndAppend(out, excluded, uid_se, ivs_se, proxy, meta, uid_se === "MAG_EE_OSEL");
    }
  }

  let ee_plc_defs = [
    ["MAG_EE_PLC_DORPAT", "Dorpat Voivodeship", "Województwo dorpackie / Tartu", ["Tartu", "Jõgeva", "Põlva", "Võru", "Valga"]],
    ["MAG_EE_PLC_PERNAU", "Parnawa Voivodeship", "Województwo parnawskie / Pärnu", ["Pärnu", "Viljandi"]]
  ];
  for (let i = 0; i < ee_plc_defs.length; i++) {
    let [uid_plv, en_plv, endo_plv, mbrs_plv] = ee_plc_defs[i];
    let gs_pv = mbrs_plv.map((arg0_m) => ee_by_nm[arg0_m]).filter(Boolean);
    if (gs_pv.length > 0) {
      let ug_pv = await unionGeoms(gs_pv);
      if (ug_pv) {
        await resolveAndAppend(out, excluded, uid_plv, [{
          t_start: ts(1561), t_end: ts(1629), geom: ug_pv, name: en_plv, endonym: endo_plv, adm_level: 1, source: balt_src
        }], proxy, meta);
      }
    }
  }

  let ee_slv_defs = [
    ["MAG_EE_SWE_DORPAT", "Swedish Estonia (Tartu Circle)", "Tartu / Dorpat", ["Tartu", "Jõgeva", "Põlva", "Võru", "Valga"]],
    ["MAG_EE_SWE_PERNAU", "Swedish Livonia (Pärnu Circle)", "Pärnu / Pernau", ["Pärnu", "Viljandi"]]
  ];
  for (let i = 0; i < ee_slv_defs.length; i++) {
    let [uid_slv, en_slv, endo_slv, mbrs_slv] = ee_slv_defs[i];
    let gs_sv = mbrs_slv.map((arg0_m) => ee_by_nm[arg0_m]).filter(Boolean);
    if (gs_sv.length > 0) {
      let ug_sv = await unionGeoms(gs_sv);
      if (ug_sv) {
        await resolveAndAppend(out, excluded, uid_slv, [{
          t_start: ts(1629), t_end: ts(1721, 9, 10), geom: ug_sv, name: en_slv, endonym: endo_slv, adm_level: 1, source: balt_src
        }], proxy, meta);
      }
    }
  }

  //Swedish Ingria & Kexholm County (1617-1721)
  let pol_2966_1700 = await getPolityGeom(proxy, 2966, ts(1700, 6, 1));
  if (pol_2966_1700) {
    let ee_all_u = Object.keys(ee_by_nm).length > 0 ? await unionGeoms(Object.values(ee_by_nm)) : null;
    let fi_raw = await loadGeojsonFeatures(findGeojson("finland_historic_20_maakunta_1998_mml.geojson"));
    let fi_parts = [];
    for (let i = 0; i < fi_raw.length; i++) {
      let fg = await cleanSimpleGeom(fi_raw[i].geometry);
      if (fg) fi_parts.push(fg);
    }
    let fi_all_u = await unionGeoms(fi_parts);
    let ex_2966 = await unionGeoms([ee_all_u, fi_all_u]);
    let kex_poly = {
      type: "Polygon",
      coordinates: [[[27.5, 60.45], [28.6, 60.58], [29.45, 60.35], [29.95, 60.15], [30.7, 60.22], [31.3, 60.45], [32.9, 60.95], [34.5, 61.3], [34.5, 63.2], [27.5, 63.2], [27.5, 60.45]]]
    };
    let ing_poly = {
      type: "Polygon",
      coordinates: [[[27.4, 58.3], [33.8, 58.3], [34.5, 61.3], [32.9, 60.95], [31.3, 60.45], [30.7, 60.22], [29.95, 60.15], [29.45, 60.35], [28.6, 60.58], [27.5, 60.45], [27.4, 58.3]]]
    };
    let kex_raw = await diffGeom(await clipGeom(pol_2966_1700, kex_poly), ex_2966);
    let ing_raw = await diffGeom(await clipGeom(pol_2966_1700, ing_poly), ex_2966);
    if (kex_raw && (await approxKm2(kex_raw)) >= 200.0) {
      await resolveAndAppend(out, excluded, "MAG_SWE_KEXHOLM", [{
        t_start: ts(1617, 2, 27), t_end: ts(1721, 9, 10), geom: kex_raw,
        name: "Kexholm County", endonym: "Käkisalmen lääni / Kexholms län",
        adm_level: 1, source: balt_src, state_id_override: 2966
      }], proxy, meta);
    }
    if (ing_raw && (await approxKm2(ing_raw)) >= 200.0) {
      await resolveAndAppend(out, excluded, "MAG_SWE_INGRIA", [{
        t_start: ts(1617, 2, 27), t_end: ts(1721, 9, 10), geom: ing_raw,
        name: "Swedish Ingria", endonym: "Svenska Ingermanland / Inkeri",
        adm_level: 1, source: balt_src, state_id_override: 2966
      }], proxy, meta);
    }
  }

  //Interwar Lithuania Counties (1918-1940)
  let lt_1930_pol = await getPolityGeom(proxy, 7045, ts(1930, 6, 1));
  if (lt_1930_pol) {
    for (let i = 0; i < n3_24.length; i++) {
      let ft_lt = n3_24[i];
      if ((ft_lt.properties || {}).CNTR_CODE !== "LT") continue;
      let raw_lt = cleanName((ft_lt.properties || {}).NUTS_NAME || "");
      let g_lt = await cleanSimpleGeom(ft_lt.geometry);
      if (!g_lt) continue;
      let c_lt = await clipGeom(g_lt, lt_1930_pol);
      if (c_lt && (await approxKm2(c_lt)) >= 150.0) {
        let nid_lt = (ft_lt.properties || {}).NUTS_ID;
        let t0_lt = (nid_lt === "LT023") ? ts(1923, 1, 19) : ts(1918, 2, 16);
        let t1_lt = (nid_lt === "LT023") ? ts(1939, 3, 23) : ts(1940, 6, 15);
        await resolveAndAppend(out, excluded, `MAG_LT_IW_${nid_lt}`, [{
          t_start: t0_lt, t_end: t1_lt, geom: c_lt,
          name: `${raw_lt.replace(" apskritis", "")} County`, endonym: raw_lt, adm_level: 1, source: balt_src
        }], proxy, meta);
      }
    }
  }

  //Latvia 5 Historical Lands
  let lv_hist = await loadGeojsonFeatures(findGeojson("latvia_historical_lands_vesturiskas_zemes.geojson"));
  let lv_rmap = meta.lv_regions_en || {};
  let lv_src = sc.cleanSourceString(meta.sources.baltics_hist);
  for (let i = 0; i < lv_hist.length; i++) {
    let ft = lv_hist[i];
    let lnm = cleanName((ft.properties || {}).name || "");
    let lg = await cleanSimpleGeom(ft.geometry);
    if (!lnm || !lg) continue;
    let linfo = lv_rmap[lnm] || { name: lnm, endonym: lnm };
    if (lnm === "Kurzeme" || lnm === "Zemgale" || lnm === "Sēlija") {
      await resolveAndAppend(out, excluded, slugUid("MAG_LV_COURLAND", lnm), [{
        t_start: ts(1561), t_end: ts(1795, 3, 28), geom: lg,
        name: linfo.name, endonym: linfo.endonym, adm_level: 1, source: lv_src
      }], proxy, meta);
    } else if (lnm === "Vidzeme") {
      await resolveAndAppend(out, excluded, "MAG_LV_VIDZEME_1629", [{
        t_start: ts(1629), t_end: ts(1721, 9, 10), geom: lg,
        name: "Swedish Livonia", endonym: "Svenska Livland / Vidzeme", adm_level: 1, source: lv_src
      }], proxy, meta);
    } else if (lnm === "Latgale") {
      await resolveAndAppend(out, excluded, "MAG_LV_LATGALE_1561", [{
        t_start: ts(1561), t_end: ts(1772, 8, 5), geom: lg,
        name: "Polish Livonia (Inflanty)", endonym: "Województwo inflanckie / Latgale", adm_level: 1, source: lv_src
      }], proxy, meta);
    }
    await resolveAndAppend(out, excluded, slugUid("MAG_LV_HIST", lnm), [
      { t_start: ts(1918, 11, 18), t_end: ts(1940, 6, 17), geom: lg, name: linfo.name, endonym: linfo.endonym, adm_level: 1, source: lv_src },
      { t_start: ts(1991, 8, 21), t_end: ts(2009, 7, 1), geom: lg, name: linfo.name, endonym: linfo.endonym, adm_level: 1, source: lv_src }
    ], proxy, meta);
  }

  //Moldova & Montenegro
  let md_ne = ne1_feats.filter((arg0_ft) => (arg0_ft.properties || {}).iso_a2 === "MD");
  let md_rmap = meta.md_raions_clean || {};
  await addSingleLayer(
    out, excluded, proxy, meta,
    md_ne, "MAG_MD_RAI", ts(1991), null, 1, "ne_modern",
    (arg0_ft) => {
      let raw = cleanName((arg0_ft.properties || {}).name || "");
      if (md_rmap[raw]) return [md_rmap[raw].name, md_rmap[raw].endonym];
      if (raw === "Transnistria") return ["Transnistria", "Unitățile Administrativ-Teritoriale din Stînga Nistrului"];
      return [`${raw} District`, `Raionul ${raw}`];
    },
    null, null, null, null, null, true
  );

  let me_ne = ne1_feats.filter((arg0_ft) => (arg0_ft.properties || {}).iso_a2 === "ME");
  await addSingleLayer(
    out, excluded, proxy, meta,
    me_ne, "MAG_ME_OPC", ts(1992), null, 1, "ne_modern",
    (arg0_ft) => {
      let nm = cleanName((arg0_ft.properties || {}).name || "");
      return [`${nm} Municipality`, `Opština ${nm}`];
    },
    null, null, null, null, null, true
  );
  let me_1900_pol = await getPolityGeom(proxy, 6436, ts(1900, 6, 1));
  if (me_1900_pol) {
    let me_hist_src = sc.cleanSourceString(meta.sources.ne_modern);
    for (let i = 0; i < me_ne.length; i++) {
      let mnm = cleanName((me_ne[i].properties || {}).name || "");
      let mg = await cleanSimpleGeom(me_ne[i].geometry);
      if (!mnm || !mg) continue;
      let mc_g = await clipGeom(mg, me_1900_pol);
      if (!mc_g || (await approxKm2(mc_g)) < 30.0) continue;
      await resolveAndAppend(out, excluded, slugUid("MAG_ME_HIST", mnm), [{
        t_start: ts(1878, 7, 13), t_end: ts(1918, 12, 1), geom: mc_g,
        name: `${mnm} Municipality`, endonym: `Opština ${mnm}`, adm_level: 1, source: me_hist_src
      }], proxy, meta);
    }
  }

  //Pre-WWI Serbia, Bulgaria, multi-era Greece, and Ionian Islands
  let nuts_src = sc.cleanSourceString(meta.sources.eurostat_nuts);
  let rs_spans = [
    [ts(1804, 2, 14), ts(1813, 10, 7), await getPolityGeom(proxy, 5818, ts(1810, 6, 1))],
    [ts(1815, 11, 6), ts(1867, 4, 18), await getPolityGeom(proxy, 6040, ts(1850, 6, 1))],
    [ts(1867, 4, 18), ts(1878, 7, 13), await getPolityGeom(proxy, 6574, ts(1870, 6, 1))],
    [ts(1878, 7, 13), ts(1918, 12, 1), await getPolityGeom(proxy, 6653, ts(1900, 6, 1))]
  ];
  let bg_spans = [
    [ts(1878, 7, 13), ts(1885, 9, 18), await getPolityGeom(proxy, 6636, ts(1880, 6, 1))],
    [ts(1885, 9, 18), ts(1913, 8, 10), await getPolityGeom(proxy, 6636, ts(1900, 6, 1))],
    [ts(1949, 1, 1), ts(1999, 1, 1), await getPolityGeom(proxy, 7325, ts(1960, 6, 1))]
  ];
  let rs_map = meta.serbia_okruzi || {};
  let bg_map = meta.bulgaria_oblasti || {};
  let hist_cfgs = [["RS", "MAG_RS_HIST", 40.0, rs_spans], ["BG", "MAG_BG_HIST", 150.0, bg_spans]];
  for (let i = 0; i < hist_cfgs.length; i++) {
    let [cntr_h, tag_h, min_km2, sp_list] = hist_cfgs[i];
    for (let x = 0; x < n3_24.length; x++) {
      let ft = n3_24[x];
      if ((ft.properties || {}).CNTR_CODE !== cntr_h) continue;
      let nid_h = String((ft.properties || {}).NUTS_ID || "");
      let raw_h = cleanName((ft.properties || {}).NUTS_NAME || "");
      let gh = await cleanSimpleGeom(ft.geometry);
      if (!gh) continue;
      let hen = raw_h;
      let hend = raw_h;
      if (cntr_h === "RS" && rs_map[nid_h]) {
        hen = rs_map[nid_h].name;
        hend = rs_map[nid_h].endonym;
      } else if (cntr_h === "BG" && bg_map[nid_h]) {
        hen = bg_map[nid_h].name;
        hend = bg_map[nid_h].endonym;
      }
      let ivs_h = [];
      for (let z = 0; z < sp_list.length; z++) {
        let [s0_h, s1_h, pol_h] = sp_list[z];
        if (!pol_h) continue;
        let ch = await clipGeom(gh, pol_h);
        if (ch && (await approxKm2(ch)) >= min_km2) {
          ivs_h.push({ t_start: s0_h, t_end: s1_h, geom: ch, name: hen, endonym: hend, adm_level: 1, source: nuts_src });
        }
      }
      if (ivs_h.length > 0) await resolveAndAppend(out, excluded, `${tag_h}_${nid_h}`, ivs_h, proxy, meta);
    }
  }

  let el_1920_pol = await getPolityGeom(proxy, 6206, ts(1920, 6, 1));
  let el_1930_pol = await getPolityGeom(proxy, 7157, ts(1930, 6, 1));
  let el_iw_pol = await unionGeoms([el_1920_pol, el_1930_pol]);
  let el_eras = [
    [ts(1830, 2, 3), ts(1864, 5, 28), await getPolityGeom(proxy, 6206, ts(1850, 6, 1))],
    [ts(1864, 5, 28), ts(1881, 7, 2), await getPolityGeom(proxy, 6206, ts(1870, 6, 1))],
    [ts(1881, 7, 2), ts(1913, 5, 30), await getPolityGeom(proxy, 6206, ts(1900, 6, 1))],
    [ts(1913, 5, 30), ts(1941, 4, 27), el_iw_pol],
    [ts(1944, 10, 18), ts(1947, 2, 10), el_iw_pol],
    [ts(1947, 2, 10), ts(1987, 1, 1), null]
  ];
  let el3_map = meta.el_nuts3_english || {};
  let el_attica_gs = [];
  let ionian_ids = new Set(["EL621", "EL622", "EL623", "EL624"]);
  for (let i = 0; i < n3_24.length; i++) {
    let ft = n3_24[i];
    if ((ft.properties || {}).CNTR_CODE !== "EL") continue;
    let nid_h = String((ft.properties || {}).NUTS_ID || "");
    let raw_h = cleanName((ft.properties || {}).NUTS_NAME || "");
    let gh = await cleanSimpleGeom(ft.geometry);
    if (!gh) continue;
    if (nid_h.startsWith("EL30")) {
      el_attica_gs.push(gh);
      continue;
    }
    let hen = el3_map[nid_h] ? el3_map[nid_h].name : raw_h;
    let hend = el3_map[nid_h] ? el3_map[nid_h].endonym : raw_h;
    let ivs_el = [];
    for (let x = 0; x < el_eras.length; x++) {
      let [e0, e1, epol] = el_eras[x];
      let ch = epol ? await clipGeom(gh, epol) : gh;
      if (ch && (await approxKm2(ch)) >= 25.0) {
        ivs_el.push({ t_start: e0, t_end: e1, geom: ch, name: hen, endonym: hend, adm_level: 1, source: nuts_src });
      }
    }
    if (ivs_el.length > 0) await resolveAndAppend(out, excluded, `MAG_EL_HIST_${nid_h}`, ivs_el, proxy, meta);
    if (ionian_ids.has(nid_h)) {
      await resolveAndAppend(out, excluded, `MAG_EL_IONIAN_${nid_h}`, [{
        t_start: ts(1815, 11, 5), t_end: ts(1864, 5, 28), geom: gh,
        name: hen, endonym: hend, adm_level: 1, source: nuts_src, is_island: true
      }], proxy, meta, true);
    }
  }
  if (el_attica_gs.length > 0) {
    let att_u = await unionGeoms(el_attica_gs);
    if (att_u) {
      await resolveAndAppend(out, excluded, "MAG_EL_HIST_EL30", [
        { t_start: ts(1830, 2, 3), t_end: ts(1941, 4, 27), geom: att_u, name: "Attica", endonym: "Αττική", adm_level: 1, source: nuts_src },
        { t_start: ts(1944, 10, 18), t_end: ts(1987, 1, 1), geom: att_u, name: "Attica", endonym: "Αττική", adm_level: 1, source: nuts_src }
      ], proxy, meta);
    }
  }
  let el_lau_rows = await adm_core.loadLauRows("LAU_RG_01M_2021_4326.gpkg", "LAU_RG_01M_2021_4326", ["EL"]);
  let athos_row = (el_lau_rows.EL || []).find((arg0_r) => String(arg0_r[0] || "") === "99010000");
  if (athos_row && athos_row[2]) {
    let athos_src = sc.cleanSourceString(meta.sources.eurostat_lau);
    await resolveAndAppend(out, excluded, "MAG_EL_ATHOS", [{
      t_start: ts(1912, 11, 2), t_end: null, geom: athos_row[2],
      name: "Mount Athos", endonym: "Άγιον Όρος", adm_level: 1, source: athos_src
    }], proxy, meta);
  }

  //Bosnia & Herzegovina Entities (1995+) & Cantons/Regions
  let ba_ne = ne1_feats.filter((arg0_ft) => (arg0_ft.properties || {}).iso_a2 === "BA");
  let ba_endo = meta.bosnia_endonyms || {};
  let ba_ents = {};
  for (let i = 0; i < ba_ne.length; i++) {
    let pr = ba_ne[i].properties || {};
    let reg = cleanName(pr.region || "").replace("Repuplika Srpska", "Republika Srpska");
    let nm = cleanName(pr.name || "");
    if (nm === "Brčko Distrikt") reg = "Brčko District";
    let g = await repairGeom(ba_ne[i].geometry);
    if (g && reg) {
      if (!ba_ents[reg]) ba_ents[reg] = [];
      ba_ents[reg].push(g);
    }
  }
  let ba_keys = Object.keys(ba_ents).sort();
  for (let i = 0; i < ba_keys.length; i++) {
    let reg = ba_keys[i];
    let enm = "Brčko District";
    let endo = "Brčko distrikt / Брчко дистрикт";
    if (reg.indexOf("Federacija") !== -1) {
      enm = "Federation of Bosnia and Herzegovina";
      endo = "Federacija Bosne i Hercegovine";
    } else if (reg.indexOf("Srpska") !== -1) {
      enm = "Republika Srpska";
      endo = "Република Српска (Republika Srpska)";
    }
    await resolveAndAppend(out, excluded, slugUid("MAG_BA_ENT", enm), [{
      t_start: ts(1995), t_end: null, geom: await unionGeoms(ba_ents[reg]),
      name: enm, endonym: endo, adm_level: 1, source: sc.cleanSourceString(meta.sources.ne_modern)
    }], proxy, meta);
  }
  await addSingleLayer(
    out, excluded, proxy, meta,
    ba_ne, "MAG_BA_SUB", ts(1995), null, 2, "ne_modern",
    (arg0_ft) => {
      let nm = cleanName((arg0_ft.properties || {}).name || "");
      return ba_endo[nm] ? [ba_endo[nm].name, ba_endo[nm].endonym] : null;
    },
    null, null, null, null, null, true
  );

  //Microstates & Faroe Islands
  let micro_defs = [
    ["AD", 1815, "AD_PAR", "Parish of ", "Parròquia d'", 2388],
    ["LI", 1815, "LI_GEM", "", "Gemeinde ", 5197],
    ["SM", 1815, "SM_CAS", "Castello of ", "Castello di ", 2463]
  ];
  for (let i = 0; i < micro_defs.length; i++) {
    let [iso, y0, tag, suf_en, pre_end, sid_ov] = micro_defs[i];
    let sub = ne1_feats.filter((arg0_ft) => (arg0_ft.properties || {}).iso_a2 === iso);
    await addSingleLayer(
      out, excluded, proxy, meta,
      sub, `MAG_${tag}`, ts(y0), null, 1, "ne_modern",
      (arg0_ft) => {
        let nm = cleanName((arg0_ft.properties || {}).name || "");
        return [`${suf_en}${nm}`.trim(), `${pre_end}${nm}`.trim()];
      },
      null, null, null, null, null, true, null, sid_ov
    );
  }

  let fo_ne = ne1_feats.filter((arg0_ft) => (arg0_ft.properties || {}).iso_a2 === "FO");
  await addSingleLayer(
    out, excluded, proxy, meta,
    fo_ne, "MAG_DK_FO", ts(1536), ts(1948), 1, "ne_modern",
    () => ["Faroe Islands", "Føroyar / Færøerne"],
    null, null, () => true, () => true, null, true
  );
}


/**
 * Extracts Ottoman Balkans, SFR Yugoslavia, 1930 Romania, and Eurostat NUTS / NE1 modern Europe.
 * @alias magnetic.mag_sec_balkans_mod.extractBalkansOttomanAndModern
 * @param {Array<Object>} arg0_out
 * @param {Array<Object>} arg1_excluded
 * @param {Object} arg2_proxy
 * @param {Object} arg3_meta
 * @returns {Promise<void>}
 */
async function extractBalkansOttomanAndModern (arg0_out, arg1_excluded, arg2_proxy, arg3_meta) {
  await balkans_a.extractBalkansPartA(arg0_out, arg1_excluded, arg2_proxy, arg3_meta);
  await extractBalkansModernPartB(arg0_out, arg1_excluded, arg2_proxy, arg3_meta);
}

module.exports = {
  extractBalkansModernPartB,
  extractBalkansOttomanAndModern,
  resolveNuts3Name
};
