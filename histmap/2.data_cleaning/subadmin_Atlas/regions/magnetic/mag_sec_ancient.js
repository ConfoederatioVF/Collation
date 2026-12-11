//Import libraries
let fs = require("fs");
let path = require("path");

let lib = require("../region_extractor_lib.js");
let mc = require("./mag_common.js");

let approxKm2 = lib.approxKm2;
let GeosFramework = lib.GeosFramework;
let sc = lib.sc;
let uf_time = lib.uf_time;

/**
 * Generates Voronoi polygon cells for `arg0_points` bounded by `arg1_bbox`.
 * @alias magnetic.mag_sec_ancient.voronoiCells
 * @param {Array<Array<number>>} arg0_points
 * @param {Object} arg1_bbox
 * @returns {Promise<Array<Object>>}
 */
async function voronoiCells (arg0_points, arg1_bbox) {
  let bbox = arg1_bbox;
  let points = arg0_points;
  let cells = [];
  let p_env = 0;
  let p_mp = 0;
  let p_vor = 0;

  if (!Array.isArray(points) || points.length < 4) return cells;
  let { geos, helpers } = await GeosFramework.initGeos();
  try {
    p_mp = helpers.geojsonToGeosGeom({ type: "MultiPoint", coordinates: points }, geos);
    if (bbox) p_env = helpers.geojsonToGeosGeom(bbox, geos);
    p_vor = geos.GEOSVoronoiDiagram(p_mp, p_env, 0.0, 0);
    if (!p_vor || geos.GEOSisEmpty(p_vor)) return cells;
    let vor_gj = helpers.geosGeomToGeojson(p_vor, geos);
    cells = mc.splitPolygons(vor_gj);
  } finally {
    if (p_vor) geos.GEOSGeom_destroy(p_vor);
    if (p_env) geos.GEOSGeom_destroy(p_env);
    if (p_mp) geos.GEOSGeom_destroy(p_mp);
  }
  //Return statement
  return cells;
}

/**
 * Extracts Classical, Late Antique, and Early/High/Late Medieval crisp plates.
 * @alias magnetic.mag_sec_ancient.extractAncientAndMedieval
 * @param {Array<Object>} arg0_out
 * @param {Array<Object>} arg1_excluded
 * @param {Object} arg2_proxy
 * @param {Object} arg3_meta
 * @returns {Promise<void>}
 */
async function extractAncientAndMedieval (arg0_out, arg1_excluded, arg2_proxy, arg3_meta) {
  //Convert from parameters
  let excluded = arg1_excluded;
  let meta = arg3_meta;
  let out = arg0_out;
  let proxy = arg2_proxy;

  //Declare local instance variables.
  let rom_end = meta.roman_endonyms;
  let rom_excl = new Set(meta.roman_excluded_provinces || []);
  let rom_fix = meta.roman_name_fixes;
  let t_clean = meta.traced_unit_clean;
  let tables = mc.getMagneticTables();
  let ts = lib.ts;

  let tracedHelper = async (arg0_fn, arg1_uid, arg2_t0, arg3_t1, arg4_src, arg5_skip, arg6_clip) => {
    let feats = mc.loadGeojsonFeatures(mc.findGeojson(arg0_fn));
    if (arg6_clip) {
      let clipped_fs = [];
      for (let i = 0; i < feats.length; i++) {
        let ft = feats[i];
        let gf = await mc.cleanSimpleGeom(ft.geometry);
        if (gf) {
          let gc = (await mc.clipGeom(gf, arg6_clip)) || gf;
          if (gc && (await approxKm2(gc)) >= 20.0) {
            clipped_fs.push(Object.assign({}, ft, { geometry: gc }));
          }
        }
      }
      feats = clipped_fs;
    }
    let sk = new Set(arg5_skip || []);
    let nmFn = (arg0_ft) => {
      let p = arg0_ft.properties || {};
      let raw = mc.cleanName(p.unit_name || p.name || "");
      if (sk.has(raw)) return null;
      if (t_clean[raw]) return [t_clean[raw].name, t_clean[raw].endonym];
      if (rom_end[raw]) return [raw, rom_end[raw]];
      return [raw, raw];
    };
    let islFn = (arg0_ft) => {
      let p = arg0_ft.properties || {};
      let raw = mc.cleanName(p.unit_name || p.name || "");
      return Boolean((t_clean[raw] || {}).island);
    };
    let lgFn = (arg0_ft) => {
      let p = arg0_ft.properties || {};
      let raw = mc.cleanName(p.unit_name || p.name || "");
      return Boolean((t_clean[raw] || {}).large_constituent);
    };
    await mc.addSingleLayer(
      out, excluded, proxy, meta,
      feats, arg1_uid, arg2_t0, arg3_t1, 1, arg4_src, nmFn,
      null, null, islFn, null, lgFn, true
    );
  };

  // Era -1 Classical
  await tracedHelper("traced_achaemenid_satrapies_500bc.geojson", "MAG_ACH", ts(-500), ts(-476), "achaemenid_500bc");

  // Classical & Early Hellenistic Greek Poleis Voronoi
  let hansen_p = path.join(mc.SUBADMIN_RAW, "scraped_south_ancient", "greek_poleis_hansen", "stanford_polis_hansen_greek_poleis_v5.geojson");
  let dare_feats_pre = mc.loadGeojsonFeatures(mc.findGeojson("dare_provinces.geojson"));
  if (fs.existsSync(hansen_p) && dare_feats_pre.length > 0) {
    let gr_set = new Set(["achaia", "epirus", "macedonia", "thracia", "crete", "creta"]);
    let gr_land_parts = [];
    for (let i = 0; i < dare_feats_pre.length; i++) {
      let p_nm = String((dare_feats_pre[i].properties && dare_feats_pre[i].properties.name) || "").trim().toLowerCase();
      if (gr_set.has(p_nm)) {
        let g = await mc.cleanSimpleGeom(dare_feats_pre[i].geometry);
        if (g) gr_land_parts.push(g);
      }
    }
    let gr_land_u = await mc.clipGeom(await mc.unionGeoms(gr_land_parts), GeosFramework.makeBox(18.5, 34.5, 29.1, 43.0));
    let hansen_gj = lib.loadJson(hansen_p);
    let h_name_map = tables.h_name_map || {};
    let pts_h = [];
    let pt_reg_h = {};
    let features_h = hansen_gj.features || [];
    for (let i = 0; i < features_h.length; i++) {
      let pr = features_h[i].properties || {};
      let rn = String(pr["Region name"] || "").trim();
      if (rn === "Saronic Gulf") rn = "Attika";
      let lon_h = pr.Longitude;
      let lat_h = pr.Latitude;
      if (h_name_map[rn] && lon_h !== null && lon_h !== undefined && lat_h !== null && lat_h !== undefined) {
        let lx = Number(lon_h);
        let ly = Number(lat_h);
        if (lx >= 18.5 && lx <= 29.1 && ly >= 34.5 && ly <= 43.0) {
          let r_lx = Number(lx.toFixed(4));
          let r_ly = Number(ly.toFixed(4));
          let key_h = `${r_lx},${r_ly}`;
          if (!pt_reg_h[key_h]) {
            pt_reg_h[key_h] = rn;
            pts_h.push([r_lx, r_ly]);
          }
        }
      }
    }
    if (pts_h.length >= 4 && gr_land_u) {
      let cells = await voronoiCells(pts_h, GeosFramework.makeBox(18.0, 34.0, 29.5, 43.5));
      let reg_cells = new Map();
      let pt_geoms = pts_h.map((arg0_xy) => ({ type: "Point", coordinates: arg0_xy }));
      for (let i = 0; i < cells.length; i++) {
        let cell = cells[i];
        let cb = GeosFramework.bounds(cell);
        for (let x = 0; x < pts_h.length; x++) {
          let [px, py] = pts_h[x];
          if (cb && (px < cb[0] || px > cb[2] || py < cb[1] || py > cb[3])) continue;
          if (await GeosFramework.contains(cell, pt_geoms[x])) {
            let rn = pt_reg_h[`${px},${py}`];
            if (!reg_cells.has(rn)) reg_cells.set(rn, []);
            reg_cells.get(rn).push(cell);
            break;
          }
        }
      }
      let hansen_feats = [];
      for (let rn of Array.from(reg_cells.keys()).sort()) {
        let ru = await mc.clipGeom(await mc.unionGeoms(reg_cells.get(rn)), gr_land_u);
        if (ru && (await approxKm2(ru)) >= 350.0) {
          let [en_nm, endo_nm] = h_name_map[rn];
          hansen_feats.push({ type: "Feature", properties: { en_name: en_nm, endo_name: endo_nm }, geometry: ru });
        }
      }
      await mc.addSingleLayer(
        out, excluded, proxy, meta,
        hansen_feats, "MAG_GR_POLIS", ts(-476), ts(-200), 1, "hansen_polis_2004",
        (arg0_ft) => [arg0_ft.properties.en_name, arg0_ft.properties.endo_name],
        null, null, null, null, null, true
      );
    }
  }

  await tracedHelper("traced_hispania_republic_197bc.geojson", "MAG_ROM_HISP", ts(-197), ts(-27), "roman_rep_hispania");
  await tracedHelper("traced_roman_republic_shepherd_200_100bc.geojson", "MAG_ROM_REP", ts(-200), ts(-27), "roman_rep_shepherd");

  // Era 0 DARE Roman Principate
  let dare_feats = mc.loadGeojsonFeatures(mc.findGeojson("dare_provinces.geojson"));
  await mc.addSingleLayer(
    out, excluded, proxy, meta,
    dare_feats, "MAG_ROM_DARE", ts(-27), ts(293), 1, "dare_provinces",
    (arg0_ft) => {
      let raw = mc.cleanName((arg0_ft.properties && arg0_ft.properties.name) || "");
      if (rom_excl.has(raw.toLowerCase())) return null;
      let nm = rom_fix[raw] || raw;
      let endo = rom_end[nm] || (nm.indexOf("Regio") !== -1 ? nm : `Provincia ${nm}`);
      return [nm, endo];
    },
    null, null, null, null, null, true
  );

  // Era 0 DARMC Diocletian
  let dioc_feats = mc.loadGeojsonFeatures(mc.findGeojson("darmc_roman_provinces_303_324ce_diocletian.geojson"));
  await mc.addSingleLayer(
    out, excluded, proxy, meta,
    dioc_feats, "MAG_ROM_DIOC", ts(293), ts(395), 1, "darmc_diocletian",
    (arg0_ft) => {
      let raw = mc.cleanName((arg0_ft.properties && arg0_ft.properties.PROV_NAME) || "");
      if (!raw || rom_excl.has(raw.toLowerCase())) return null;
      let tit = raw.toLowerCase().replace(/\b\w/g, (arg0_c) => arg0_c.toUpperCase());
      let nm = rom_fix[tit] || tit;
      nm = nm.replace(/\bIv\b/g, "IV").replace(/\bIi\b/g, "II").replace(/\bIii\b/g, "III");
      nm = rom_fix[nm] || nm;
      let latin_nm = nm.replace(/\band\b/g, "et");
      let endo = rom_end[latin_nm] || `Provincia ${latin_nm}`;
      return [nm, endo];
    },
    null, null, null, null, null, true
  );

  // Era 0 AWMC Notitia Dignitatum
  let awmc_feats = mc.loadGeojsonFeatures(mc.findGeojson("awmc_notitia_dignitatum_provinces_c400ce.geojson"));
  await mc.addSingleLayer(
    out, excluded, proxy, meta,
    awmc_feats, "MAG_ROM_ND", ts(395), ts(476), 1, "awmc_notitia",
    (arg0_ft) => {
      let raw = mc.cleanName((arg0_ft.properties && arg0_ft.properties.Name) || "");
      if (!raw || rom_excl.has(raw.toLowerCase()) || raw.toLowerCase().indexOf("mauretania") !== -1) return null;
      let nm = rom_fix[raw] || raw;
      let latin_nm = nm.replace(/\band\b/g, "et");
      let endo = rom_end[latin_nm] || `Provincia ${latin_nm}`;
      return [nm, endo];
    },
    null, null, null, null, null, true
  );

  // Era 0 DARMC Late Roman East
  let d500_feats = mc.loadGeojsonFeatures(mc.findGeojson("darmc_roman_provinces_500ce_late_roman.geojson"));
  let d500_map = meta.darmc_500ce_european;
  await mc.addSingleLayer(
    out, excluded, proxy, meta,
    d500_feats, "MAG_ROM_500", ts(476), ts(637), 1, "darmc_late_roman",
    (arg0_ft) => {
      let raw = mc.cleanName((arg0_ft.properties && arg0_ft.properties.PROV_NAME) || "").toUpperCase();
      return d500_map[raw] ? [d500_map[raw].name, d500_map[raw].endonym] : null;
    },
    null, null,
    (arg0_ft) => {
      let raw = mc.cleanName((arg0_ft.properties && arg0_ft.properties.PROV_NAME) || "").toUpperCase();
      return Boolean((d500_map[raw] || {}).island);
    },
    null, null, true
  );

  // Migration & Early Medieval
  await tracedHelper("traced_ostrogothic_italy_508.geojson", "MAG_OSTRO", ts(493), ts(553), "ostrogothic_508");
  await tracedHelper("traced_visigothic_586_711.geojson", "MAG_VISI", ts(507), ts(711), "visigothic_586", ["Septa"]);
  await tracedHelper("traced_merovingian_gaul_628.geojson", "MAG_MERO", ts(511), ts(751), "merovingian_628", ["Septimania (Visigothic)"]);

  let byz_eur_clip = {
    type: "Polygon",
    coordinates: [[[14.0, 34.5], [28.2, 34.5], [28.2, 39.9], [26.9, 40.55], [29.06, 41.02], [29.06, 47.0], [14.0, 47.0], [14.0, 34.5]]]
  };
  await tracedHelper(
    "traced_byzantine_greece_900.geojson", "MAG_BYZ_900", ts(700), ts(976),
    "byzantine_greece_900",
    ["Opsician Theme", "Thracesian Theme", "Cibyrrhaeot Theme", "Emirate of Crete", "Bulgarian Empire, Thrace & Macedonia", "Bulgarian Empire, Thrace and Macedonia"],
    byz_eur_clip
  );
  await tracedHelper(
    "traced_byzantine_themes_1025.geojson", "MAG_BYZ_1025", ts(976), ts(1185),
    "byzantine_themes_1025",
    ["Theme of Cherson", "Emirate of Sicily", "Kingdom of Croatia", "Principality of Bosnia", "Principality of Serbia", "Principality of Duklja", "Zahumlje and Travunia", "Zahumlje & Travunia"]
  );

  await tracedHelper("traced_cordoba_coras_900.geojson", "MAG_CORDOBA_900", ts(756), ts(929), "cordoba_coras_900", ["Reino de Leon"]);
  await tracedHelper(
    "traced_cordoba_caliphate_1000.geojson", "MAG_CORDOBA_1000", ts(929), ts(1031),
    "cordoba_caliphate_1000",
    ["Emirate of Nekor", "Tanja", "Kingdom of Leon", "County of Castile", "Kingdom of Navarre", "County of Ribagorza", "County of Barcelona", "Kingdom of France"]
  );

  await tracedHelper("traced_carolingian_verdun_843.geojson", "MAG_CAROL", ts(843), ts(987), "carolingian_843");
  await tracedHelper("traced_france_1000.geojson", "MAG_FR_1000", ts(987), ts(1154), "france_1000");
  await tracedHelper("traced_france_1154.geojson", "MAG_FR_1154", ts(1154), ts(1350), "france_1154");
  await tracedHelper("traced_hre_11c.geojson", "MAG_HRE_11C", ts(962), ts(1250), "hre_11c", ["Republic of Venice"]);

  // DARMC Medieval Kingdoms 1200 CE
  let d1200_feats = mc.loadGeojsonFeatures(mc.findGeojson("darmc_medieval_kingdoms_1200ce.geojson"));
  let d1200_keep = {
    "Kingdom of Bohemia": ["Kingdom of Bohemia", "České království (Königreich Böhmen)", true],
    "Kingdom of Burgundy": ["Kingdom of Burgundy (Arles)", "Regnum Burgundiae", true],
    "Kingdom of Italy": ["Kingdom of Italy", "Regnum Italiae", true],
    "Papal States": ["Papal States", "Patrimonium Sancti Petri", false],
    "Pomerania": ["Duchy of Pomerania", "Herzogtum Pommern", false]
  };
  await mc.addSingleLayer(
    out, excluded, proxy, meta,
    d1200_feats, "MAG_DARMC_1200", ts(1180), ts(1350), 1, "darmc_med_kingdoms",
    (arg0_ft) => {
      let rnm = mc.cleanName((arg0_ft.properties && arg0_ft.properties.REGIONNAME) || "");
      return d1200_keep[rnm] ? [d1200_keep[rnm][0], d1200_keep[rnm][1]] : null;
    },
    null, null, null, null,
    (arg0_ft) => {
      let rnm = mc.cleanName((arg0_ft.properties && arg0_ft.properties.REGIONNAME) || "");
      return d1200_keep[rnm] ? d1200_keep[rnm][2] : false;
    },
    true
  );

  // Late Medieval Poland (1320-1500)
  let plc_en = meta.plc_english_voivodeships;
  let pl_med = mc.loadGeojsonFeatures(mc.findGeojson("ihpan_poland_late_medieval_voivodeships.geojson"));
  await mc.addSingleLayer(
    out, excluded, proxy, meta,
    pl_med, "MAG_PL_MED", ts(1320), ts(1500), 1, "ihpan_medieval_plc",
    (arg0_ft) => {
      let w = mc.cleanName((arg0_ft.properties && arg0_ft.properties.wojewodztwo_interesanta) || "");
      if (!w) return null;
      let wl = w.toLowerCase();
      let cap_w = w.charAt(0).toUpperCase() + w.slice(1).toLowerCase();
      let tit_w = w.toLowerCase().replace(/\b\w/g, (arg0_c) => arg0_c.toUpperCase());
      if (wl.indexOf("ziemia") !== -1) return [plc_en[wl] || tit_w, cap_w];
      if (wl.startsWith("księstwo") || wl.startsWith("książęstwo")) return [plc_en[wl] || tit_w, cap_w];
      let en_w = plc_en[wl] || tit_w;
      return [`${en_w} Voivodeship`, `Województwo ${wl}`];
    },
    null, null, null, null, null, true
  );

  // Late Medieval Euratlas 1300 CE
  let e1300 = mc.loadGeojsonFeatures(mc.findGeojson("harvard_worldmap_euratlas_states_1300ce.geojson"));
  let e1300_skip = new Set(tables.e1300_skip || []);
  let e1300_explicit = tables.e1300_explicit || {};
  let e1300_bad_kw = [
    "beylik", "khanate", "sultanate", "mamluk", "caliphate", "ibadi", "guanche", "zhytomyr",
    "lutsk", "pinsk", "polotsk", "galicia-volhynia", "imere", "trebizond", "mtiuleti", "argveti", "pervâne"
  ];
  await mc.addSingleLayer(
    out, excluded, proxy, meta,
    e1300, "MAG_EU_1300", ts(1250), ts(1350), 1, "euratlas_1300",
    async (arg0_ft) => {
      let ln = mc.cleanName((arg0_ft.properties && arg0_ft.properties.LONG_NAME) || "");
      if (e1300_explicit[ln]) return e1300_explicit[ln];
      return await mc.eu1400Resolve(arg0_ft, ln, meta);
    },
    null,
    async (arg0_ft) => {
      let c = await GeosFramework.centroid(arg0_ft.geometry);
      if (!c) return false;
      let cx = Array.isArray(c) ? c[0] : c.coordinates[0];
      let cy = Array.isArray(c) ? c[1] : c.coordinates[1];
      if (!(cx >= -10.5 && cx <= 26.8 && cy >= 35.5 && cy <= 60.5)) return false;
      if ((cy < 37.3 && cx > -1.0 && cx < 11.8) || (cy < 36.0 && cx < 12.0)) return false;
      if (cx >= -8.5 && cx <= 1.8 && cy >= 50.0 && cy <= 60.9) return false;
      let ln = mc.cleanName((arg0_ft.properties && arg0_ft.properties.LONG_NAME) || "");
      if (!ln || e1300_skip.has(ln)) return false;
      let lnl = ln.toLowerCase();
      if (e1300_bad_kw.some((arg0_k) => lnl.indexOf(arg0_k) !== -1)) return false;
      return true;
    },
    null, null, null, true
  );

  // DARMC Medieval Dioceses
  let darmc_countries = new Set(["Germany", "Austria", "Switzerland", "Czech Republic", "Netherlands", "Belgium", "Slovenia", "Luxembourg", "Italy"]);
  let darmc_endo_pref = {
    Germany: "Bistum ", Austria: "Bistum ", Switzerland: "Bistum ", Slovenia: "Bistum ",
    Italy: "Diocesi di ", Belgium: "Diocèse de ", Luxembourg: "Diocèse de ",
    Netherlands: "Bisdom ", "Czech Republic": "Diecéze "
  };
  let dioc_specs = [
    ["darmc_medieval_dioceses_1250ce.geojson", 1200, 1350, "DARMC_DIOC_1250"],
    ["darmc_medieval_dioceses_1450ce.geojson", 1350, 1500, "DARMC_DIOC_1450"]
  ];
  for (let i = 0; i < dioc_specs.length; i++) {
    let [fn_d, y0_d, y1_d, tag_d] = dioc_specs[i];
    let dfs = mc.loadGeojsonFeatures(mc.findGeojson(fn_d));
    await mc.addSingleLayer(
      out, excluded, proxy, meta,
      dfs, `MAG_${tag_d}`, ts(y0_d), ts(y1_d), 2, "darmc_dioceses",
      (arg0_ft) => {
        let p = arg0_ft.properties || {};
        let raw = mc.cleanName(p.Dioc_Prov_ || "");
        let stem = raw.replace(/\s*\([^)]*\)$/, "").trim() || raw;
        let pref = darmc_endo_pref[p.Country_Mo || ""] || "Dioecesis ";
        return [`Diocese of ${stem}`, `${pref}${stem}`];
      },
      null,
      (arg0_ft) => {
        let p = arg0_ft.properties || {};
        return darmc_countries.has(p.Country_Mo) && Boolean(mc.cleanName(p.Dioc_Prov_ || ""));
      },
      null, null, null, true
    );
  }

  // Late Medieval Continental Subdivisions (1350-1512)
  let hw1500 = mc.loadGeojsonFeatures(mc.findGeojson("harvard_worldmap_europe_2nd_level_divisions_1500.geojson"));
  let hw_skip_sub = tables.hw_skip_sub || [];
  let hw_name_fix = {
    "Gy?r County": ["Győr County", "Győr vármegye"],
    "Banate of Ma?va": ["Banate of Mačva", "Мачванска бановина / Macsó bánság"]
  };
  await mc.addSingleLayer(
    out, excluded, proxy, meta,
    hw1500, "MAG_EU_1400", ts(1350), ts(1512), 1, "euratlas_1500",
    async (arg0_ft) => {
      let p = arg0_ft.properties || {};
      let ln = mc.cleanName(p.long_name || p.short_name || "").replace(/\s+under\s+.*$/i, "").trim();
      if (hw_name_fix[ln]) return hw_name_fix[ln];
      if (!ln) return null;
      return await mc.eu1400Resolve(arg0_ft, ln, meta);
    },
    null,
    async (arg0_ft) => {
      let c = await GeosFramework.centroid(arg0_ft.geometry);
      if (!c) return false;
      let cx = Array.isArray(c) ? c[0] : c.coordinates[0];
      let cy = Array.isArray(c) ? c[1] : c.coordinates[1];
      if (!(cx >= -9.6 && cx <= 26.5 && cy >= 35.8 && cy <= 70.5)) return false;
      if ((cy < 37.3 && cx > -1.0 && cx < 11.8) || (cy < 36.0 && cx < 12.0)) return false;
      if (cx >= -8.5 && cx <= 1.8 && cy >= 50.0 && cy <= 60.9) return false;
      let p = arg0_ft.properties || {};
      let ln = mc.cleanName(p.long_name || p.short_name || "").toLowerCase();
      if (!ln || hw_skip_sub.some((arg0_sk) => ln.indexOf(arg0_sk) !== -1)) return false;
      if (ln === "kingdom of norway" || ln === "kingdom of sweden" || ln === "duchy of finland") return false;
      return true;
    },
    null, null, null, true
  );

  // Full-latitude Norway, Sweden & Finland (1350-1512)
  let n3_24_sc = mc.loadGeojsonFeatures(mc.findGeojson("eurostat_nuts3_2024_03m.geojson"));
  let no_parts_14 = [];
  for (let i = 0; i < n3_24_sc.length; i++) {
    let p = n3_24_sc[i].properties || {};
    if (p.CNTR_CODE === "NO" && p.NUTS_ID !== "NO0B1" && p.NUTS_ID !== "NO0B2") {
      let g = await mc.cleanSimpleGeom(n3_24_sc[i].geometry);
      if (g) no_parts_14.push(g);
    }
  }
  let no_land_14 = await mc.unionGeoms(no_parts_14);
  let fi_20_fs = mc.loadGeojsonFeatures(mc.findGeojson("finland_historic_20_maakunta_1998_mml.geojson"));
  let fi_parts_14 = [];
  for (let i = 0; i < fi_20_fs.length; i++) {
    let g = await mc.cleanSimpleGeom(fi_20_fs[i].geometry);
    if (g) fi_parts_14.push(g);
  }
  let fi_u_14 = await mc.unionGeoms(fi_parts_14);
  let se_1750_14 = mc.loadGeojsonFeatures(mc.findGeojson("sweden_counties_1750.geojson"));
  let jamt_gs = [];
  let se_north_gs = [];
  for (let i = 0; i < se_1750_14.length; i++) {
    let g = await mc.cleanSimpleGeom(se_1750_14[i].geometry);
    if (!g) continue;
    let nm = mc.cleanName((se_1750_14[i].properties && se_1750_14[i].properties.name) || "").toLowerCase();
    if (nm.indexOf("jämtland") !== -1) {
      jamt_gs.push(g);
    } else {
      se_north_gs.push(g);
    }
  }
  let north_box = GeosFramework.makeBox(-10.0, 59.95, 35.0, 72.0);
  let no_south_gs = [];
  let se_south_gs = [];
  let fi_south_gs = [];
  for (let i = 0; i < hw1500.length; i++) {
    let p = hw1500[i].properties || {};
    let ln0 = mc.cleanName(p.long_name || p.short_name || "").replace(/\s+under\s+.*$/i, "").trim();
    if (ln0 === "Kingdom of Norway" || ln0 === "Kingdom of Sweden" || ln0 === "Duchy of Finland") {
      let g0 = await mc.cleanSimpleGeom(hw1500[i].geometry);
      if (g0) {
        if (ln0 === "Kingdom of Norway") {
          no_south_gs.push(g0);
        } else if (ln0 === "Kingdom of Sweden") {
          se_south_gs.push(g0);
        } else {
          fi_south_gs.push(g0);
        }
      }
    }
  }
  let sc_src14 = sc.cleanSourceString(`${meta.sources.euratlas_1500}; ${meta.sources.no_kartverket}; ${meta.sources.se_swehist}`);
  let no_n_parts = [await mc.clipGeom(no_land_14, north_box)];
  for (let i = 0; i < jamt_gs.length; i++) no_n_parts.push(await mc.clipGeom(jamt_gs[i], north_box));
  let no_full_14 = await mc.unionGeoms(no_south_gs.concat(no_n_parts));
  if (no_full_14) {
    await mc.resolveAndAppend(out, excluded, "MAG_EU_1400_KINGDOM_OF_NORWAY", [
      { t_start: ts(1350), t_end: ts(1512), geom: no_full_14, name: "Kingdom of Norway", endonym: "Kongeriget Norge / Norgesveldet", adm_level: 1, source: sc_src14 }
    ], proxy, meta);
  }
  let se_n_clipped = [];
  for (let i = 0; i < se_north_gs.length; i++) se_n_clipped.push(await mc.clipGeom(se_north_gs[i], north_box));
  let se_north_u = await mc.unionGeoms(se_n_clipped);
  if (se_north_u) se_north_u = await mc.diffGeom(await mc.diffGeom(se_north_u, no_land_14), fi_u_14);
  let se_full_14 = await mc.unionGeoms(se_south_gs.concat(se_north_u ? [se_north_u] : []));
  if (se_full_14) {
    let se_1500_g = await mc.diffGeom(se_full_14, fi_u_14);
    let ivs_se14 = [{ t_start: ts(1350), t_end: ts(1500), geom: se_full_14, name: "Kingdom of Sweden", endonym: "Konungariket Sverige", adm_level: 1, source: sc_src14 }];
    if (se_1500_g) ivs_se14.push({ t_start: ts(1500), t_end: ts(1512), geom: se_1500_g, name: "Kingdom of Sweden", endonym: "Konungariket Sverige", adm_level: 1, source: sc_src14 });
    await mc.resolveAndAppend(out, excluded, "MAG_EU_1400_KINGDOM_OF_SWEDEN", ivs_se14, proxy, meta);
  }
  let fi_3902_14 = await mc.getPolityGeom(proxy, 3902, ts(1400, 6, 1));
  let fi_n_14 = fi_3902_14 ? await mc.clipGeom(fi_u_14, fi_3902_14) : fi_u_14;
  let fi_full_14 = await mc.unionGeoms(fi_south_gs.concat([fi_n_14]));
  if (fi_full_14) {
    if (se_full_14) fi_full_14 = await mc.diffGeom(fi_full_14, se_full_14);
    if (fi_full_14) {
      let fi_src14 = sc.cleanSourceString(`${meta.sources.euratlas_1500}; ${meta.sources.fi_mml}`);
      await mc.resolveAndAppend(out, excluded, "MAG_EU_1400_DUCHY_OF_FINLAND", [
        { t_start: ts(1350), t_end: ts(1500), geom: fi_full_14, name: "Duchy of Finland", endonym: "Österland / Suomi", adm_level: 1, source: fi_src14 }
      ], proxy, meta);
    }
  }
}

module.exports = {
  extractAncientAndMedieval: extractAncientAndMedieval
};
