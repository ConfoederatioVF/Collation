//Import modules
let fs = require("node:fs");
let path = require("node:path");
let lib = require("../region_extractor_lib.js");
let { diffOrNull } = require("./aus_nzl.js");

//Initialise functions
{
  let loadOhmTidorePapua = async function (arg0_raw_dir) {
    //Convert from parameters
    let raw_dir = arg0_raw_dir;

    //Declare local instance variables
    let fp = path.join(raw_dir, "ohm_pacific_melanesia.geojson");
    let feats = lib.loadJson(fp).features || [];

    for (let i = 0; i < feats.length; i++) {
      let f = feats[i];
      let p = f.properties || {};
      let nm = String(p["name:en"] || p.name || "").toLowerCase();
      if (nm.includes("tidore") && f.geometry) {
        let g = await lib.filterParts(f.geometry, function (arg0_lat, arg1_lon) {
          return arg1_lon >= 129.5 && arg1_lon <= 133.5 && arg0_lat >= -4.5 && arg0_lat <= 0.8;
        });
        if (g) return g;
      }
    }
    //Return statement
    return null;
  };

  /**
   * Builds Papua New Guinea and Indonesian West New Guinea ADM1, ADM2, and ADM3 specs.
   * @alias austral.new_guinea_melanesia.buildNewGuineaSpecs
   *
   * @param {Object} arg0_meta
   * @param {Object} arg1_tables
   * @param {string} arg2_raw_dir
   * @param {Array<Object>} arg3_specs
   *
   * @returns {Promise<void>}
   */
  let buildNewGuineaSpecs = async function (arg0_meta, arg1_tables, arg2_raw_dir, arg3_specs) {
    //Convert from parameters
    let meta = arg0_meta;
    let raw_dir = arg2_raw_dir;
    let specs = arg3_specs;
    let tables = arg1_tables || {};

    //Declare local instance variables
    let src = meta.sources;
    let png_adm1 = await lib.loadGeojsonByProp(raw_dir, "hdx_codab_png_adm1.geojson", "adm1_name");
    let png_adm2 = await lib.loadGeojsonByProp(raw_dir, "hdx_codab_png_adm2.geojson", "adm2_name");

    for (let i = 0; i < meta.png_colonial_papua.length; i++) {
      let item = meta.png_colonial_papua[i];
      let dg = await lib.uGeoms(item.provs.map(function (arg0_p) { return png_adm1[arg0_p]; }));
      if (dg) {
        lib.addEntity(specs, `AUSTRAL::${item.uid}`, 1, [
          { adm_level: 1, endonym: item.name, geom: dg, name: item.name, source: src.png_colonial_papua, t_end: lib.ts(1945, 10, 30), t_start: lib.ts(1883, 11, 6) }
        ], true);
      }
    }

    for (let i = 0; i < meta.png_colonial_ng.length; i++) {
      let item = meta.png_colonial_ng[i];
      let dg = await lib.uGeoms(item.provs.map(function (arg0_p) { return png_adm1[arg0_p]; }));
      if (dg) {
        let t0_ng = (item.uid === "PNG_GNG_BOUGAINVILLE") ? lib.ts(1885, 5, 1) : lib.ts(1884, 11, 4);
        lib.addEntity(specs, `AUSTRAL::${item.uid}`, 1, [
          { adm_level: 1, endonym: item.endo_pre, geom: dg, name: item.name, source: src.png_colonial_ng, t_end: lib.ts(1914, 9, 17), t_start: t0_ng },
          { adm_level: 1, endonym: item.name, geom: dg, name: item.name, source: src.png_colonial_ng, t_end: lib.ts(1945, 10, 30), t_start: lib.ts(1914, 9, 17) }
        ], true);
      }
    }

    let papua_provs = [
      "Western Province", "Gulf Province", "Central Province", "National Capital District",
      "Milne Bay Province", "Northern (Oro) Province", "Southern Highlands Province", "Hela Province"
    ];
    let papua_g = await lib.uGeoms(papua_provs.map(function (arg0_k) { return png_adm1[arg0_k]; }));
    let tng_list = [];
    for (let [k, v] of Object.entries(png_adm1)) {
      if (!papua_provs.includes(k)) tng_list.push(v);
    }
    let tng_g = await lib.uGeoms(tng_list);
    lib.addEntity(specs, "AUSTRAL::PNG_TPNG_PAPUA", 1, [
      { adm_level: 1, endonym: "Territory of Papua", geom: papua_g, name: "Territory of Papua", source: src.png_tpng, t_end: lib.ts(1975, 9, 16), t_start: lib.ts(1945, 10, 30) }
    ], true);
    lib.addEntity(specs, "AUSTRAL::PNG_TPNG_NEW_GUINEA", 1, [
      { adm_level: 1, endonym: "Territory of New Guinea", geom: tng_g, name: "Territory of New Guinea", source: src.png_tpng, t_end: lib.ts(1975, 9, 16), t_start: lib.ts(1945, 10, 30) }
    ], true);

    let shp_merged = await lib.uGeoms([png_adm1["Southern Highlands Province"], png_adm1["Hela Province"]]);
    let whp_merged = await lib.uGeoms([png_adm1["Western Highlands Province"], png_adm1["Jiwaka Province"]]);
    let png1_entries = Object.entries(png_adm1).sort(function (a, b) { return a[0] < b[0] ? -1 : (a[0] > b[0] ? 1 : 0); });
    for (let i = 0; i < png1_entries.length; i++) {
      let [pnm, g] = png1_entries[i];
      if (pnm === "Hela Province") {
        lib.addEntity(specs, "AUSTRAL::PNG_HELA", 1, [
          { adm_level: 1, endonym: pnm, geom: g, name: pnm, source: src.png_adm1, t_end: null, t_start: lib.ts(2012, 5, 17) }
        ], true);
      } else if (pnm === "Jiwaka Province") {
        lib.addEntity(specs, "AUSTRAL::PNG_JIWAKA", 1, [
          { adm_level: 1, endonym: pnm, geom: g, name: pnm, source: src.png_adm1, t_end: null, t_start: lib.ts(2012, 5, 17) }
        ], true);
      } else if (pnm === "Southern Highlands Province") {
        lib.addEntity(specs, "AUSTRAL::PNG_SHP", 1, [
          { adm_level: 1, endonym: pnm, geom: shp_merged, name: pnm, source: src.png_adm1, t_end: lib.ts(2012, 5, 17), t_start: lib.ts(1975, 9, 16) },
          { adm_level: 1, endonym: pnm, geom: g, name: pnm, source: src.png_adm1, t_end: null, t_start: lib.ts(2012, 5, 17) }
        ], true);
      } else if (pnm === "Western Highlands Province") {
        lib.addEntity(specs, "AUSTRAL::PNG_WHP", 1, [
          { adm_level: 1, endonym: pnm, geom: whp_merged, name: pnm, source: src.png_adm1, t_end: lib.ts(2012, 5, 17), t_start: lib.ts(1975, 9, 16) },
          { adm_level: 1, endonym: pnm, geom: g, name: pnm, source: src.png_adm1, t_end: null, t_start: lib.ts(2012, 5, 17) }
        ], true);
      } else if (pnm === "Autonomous Region of Bougainville") {
        lib.addEntity(specs, "AUSTRAL::PNG_BOUGAINVILLE", 1, [
          { adm_level: 1, endonym: "North Solomons Province", geom: g, name: "North Solomons Province", source: src.png_adm1, t_end: lib.ts(2005, 6, 15), t_start: lib.ts(1975, 9, 16) },
          { adm_level: 1, endonym: pnm, geom: g, name: pnm, source: src.png_adm1, t_end: null, t_start: lib.ts(2005, 6, 15) }
        ], true);
      } else {
        lib.addEntity(specs, `AUSTRAL::PNG_P_${String(i).padStart(2, "0")}`, 1, [
          { adm_level: 1, endonym: pnm, geom: g, name: pnm, source: src.png_adm1, t_end: null, t_start: lib.ts(1975, 9, 16) }
        ], true);
      }
    }

    let png_fixes = meta.png_adm2_fixes;
    let png2_entries = Object.entries(png_adm2).sort(function (a, b) { return a[0] < b[0] ? -1 : (a[0] > b[0] ? 1 : 0); });
    for (let i = 0; i < png2_entries.length; i++) {
      let [raw_dnm, g] = png2_entries[i];
      let dnm = png_fixes[raw_dnm] || raw_dnm;
      lib.addEntity(specs, `AUSTRAL::PNG_DIST_${String(i).padStart(3, "0")}`, 2, [
        { adm_level: 2, endonym: dnm, geom: g, name: dnm, source: src.png_adm2, t_end: null, t_start: lib.ts(2000, 1, 1) }
      ], true);
    }

    let png3_feats = await lib.loadGeojsonFeatures(raw_dir, "hdx_codab_png_adm3.geojson");
    for (let i = 0; i < png3_feats.length; i++) {
      let [props, g] = png3_feats[i];
      let pcode3 = String(props.adm3_pcode || "").trim();
      let nm3 = String(props.adm3_name || "").trim();
      if (pcode3 && nm3) {
        lib.addEntity(specs, `AUSTRAL::PNG_LLG_${pcode3}`, 3, [
          { adm_level: 3, endonym: nm3, geom: g, name: nm3, source: src.png_adm3, t_end: null, t_start: lib.ts(1998, 1, 1) }
        ], true);
      }
    }

    let ng_clip = lib.GeosFramework.makeBox(129.5, -11.3, 141.1, 1.5);
    let ng_pred = function (arg0_lat, arg1_lon) { return arg1_lon >= 129.35 && arg0_lat >= -9.5 && arg0_lat <= 1.0; };
    let idn_p6_raw = await lib.loadGeojsonByProp(raw_dir, "bps_idn_papua_6provinces_2022_adm1.geojson", "PROVINSI", ng_pred);
    let idn_p6 = {};
    for (let [k, g] of Object.entries(idn_p6_raw)) idn_p6[k] = await lib.clipGeom(g, ng_clip);
    let idn_p2_raw = await lib.loadGeojsonByProp(raw_dir, "geoboundaries_idn_papua_adm1.geojson", "shapeName", ng_pred);
    let idn_p2 = {};
    for (let [k, g] of Object.entries(idn_p2_raw)) idn_p2[k] = await lib.clipGeom(g, ng_clip);
    let idn_adm2_raw = await lib.loadGeojsonByProp(raw_dir, "bps_idn_papua_6provinces_2022_adm2.geojson", "WADMKK", ng_pred);
    let idn_adm2 = {};
    for (let [k, g] of Object.entries(idn_adm2_raw)) idn_adm2[k] = await lib.clipGeom(g, ng_clip);
    let idn_full = await lib.uGeoms(Object.values(idn_p6));

    let tid_g = (await loadOhmTidorePapua(raw_dir)) || idn_adm2["Raja Ampat"] || null;
    if (tid_g) {
      lib.addEntity(specs, "AUSTRAL::IDN_TIDORE_PAPUA", 1, [
        { adm_level: 1, endonym: "Kesultanan Tidore (Kalana Fat)", geom: tid_g, name: "Raja Ampat (Sultanate of Tidore)", source: src.idn_tidore_papua, state_id_override: 4085, t_end: lib.ts(1607, 1, 1), t_start: lib.ts(1451, 1, 1) },
        { adm_level: 1, endonym: "Kesultanan Tidore (Kepulauan Raja Ampat)", geom: tid_g, name: "Raja Ampat (Sultanate of Tidore)", source: src.idn_tidore_papua, t_end: lib.ts(1800, 1, 1), t_start: lib.ts(1607, 1, 1) },
        { adm_level: 1, endonym: "Afdeeling Nieuw-Guinea (Tidore)", geom: tid_g, name: "Raja Ampat (Dutch Vassal Sphere)", source: src.idn_tidore_papua, t_end: lib.ts(1880, 1, 1), t_start: lib.ts(1800, 1, 1) }
      ], true, true);
    }

    for (let i = 0; i < meta.idn_tidore_districts.length; i++) {
      let item = meta.idn_tidore_districts[i];
      let dg = await lib.uGeoms(item.kabs.map(function (arg0_k) { return idn_adm2[arg0_k]; }));
      if (dg && tid_g && item.uid === "IDN_TIDORE_DOBERAI") {
        dg = (await diffOrNull(dg, tid_g)) || dg;
      }
      if (dg) {
        lib.addEntity(specs, `AUSTRAL::${item.uid}`, 1, [
          { adm_level: 1, endonym: item.endonym, geom: dg, name: item.name, source: src.idn_tidore_papua, state_id_override: 4085, t_end: lib.ts(1607, 1, 1), t_start: lib.ts(1451, 1, 1) },
          { adm_level: 1, endonym: item.endonym, geom: dg, name: item.name, source: src.idn_tidore_papua, t_end: lib.ts(1880, 1, 1), t_start: lib.ts(1607, 1, 1) }
        ], true, true);
      }
    }

    lib.addEntity(specs, "AUSTRAL::IDN_DUTCH_WNG", 1, [
      { adm_level: 1, endonym: "Nederlandsch Nieuw-Guinea", geom: idn_full, name: "Dutch West New Guinea", source: src.idn_dutch_ng, t_end: lib.ts(1955, 1, 1), t_start: lib.ts(1880, 1, 1) }
    ], true);

    let afd_entries = Object.entries(meta.idn_nng_afdelingen).sort(function (a, b) { return a[0] < b[0] ? -1 : (a[0] > b[0] ? 1 : 0); });
    for (let i = 0; i < afd_entries.length; i++) {
      let [afd_nm, kabs] = afd_entries[i];
      let afd_g = await lib.uGeoms(kabs.map(function (arg0_k) { return idn_adm2[arg0_k]; }));
      if (afd_g) {
        let uid_sfx = afd_nm.toUpperCase().replace(/ /g, "_").replace(/-/g, "_");
        lib.addEntity(specs, `AUSTRAL::IDN_NNG_AFD_${uid_sfx}`, 1, [
          { adm_level: 1, endonym: `Afdeling ${afd_nm}`, geom: afd_g, name: `Afdeling ${afd_nm}`, source: src.idn_nng_afd, t_end: lib.ts(1963, 5, 1), t_start: lib.ts(1955, 1, 1) }
        ], true);
      }
    }

    lib.addEntity(specs, "AUSTRAL::IDN_IRIAN_UNIFIED", 1, [
      { adm_level: 1, endonym: "Provinsi Irian Barat", geom: idn_full, name: "West Irian Province", source: src.idn_papua_adm1, t_end: lib.ts(1973, 3, 1), t_start: lib.ts(1963, 5, 1) },
      { adm_level: 1, endonym: "Provinsi Irian Jaya", geom: idn_full, name: "Irian Jaya Province", source: src.idn_papua_adm1, t_end: lib.ts(2000, 1, 1), t_start: lib.ts(1973, 3, 1) },
      { adm_level: 1, endonym: "Provinsi Papua", geom: idn_full, name: "Papua Province", source: src.idn_papua_adm1, t_end: lib.ts(2003, 2, 7), t_start: lib.ts(2000, 1, 1) }
    ], true);

    let p2_entries = Object.entries(idn_p2).sort(function (a, b) { return a[0] < b[0] ? -1 : (a[0] > b[0] ? 1 : 0); });
    for (let i = 0; i < p2_entries.length; i++) {
      let [pnm, g] = p2_entries[i];
      let low = pnm.toLowerCase();
      let is_west = low.includes("barat") || low.includes("west");
      let en_nm = is_west ? "West Papua Province" : "Papua Province";
      let id_nm = is_west ? "Provinsi Papua Barat" : "Provinsi Papua";
      lib.addEntity(specs, `AUSTRAL::IDN_P2_${is_west ? "PB" : "PA"}`, 1, [
        { adm_level: 1, endonym: id_nm, geom: g, name: en_nm, source: src.idn_papua_adm1, t_end: lib.ts(2022, 11, 11), t_start: lib.ts(2003, 2, 7) }
      ], true);
    }

    let p6_en = tables.p6_en || {};
    let p6_entries = Object.entries(idn_p6).sort(function (a, b) { return a[0] < b[0] ? -1 : (a[0] > b[0] ? 1 : 0); });
    for (let i = 0; i < p6_entries.length; i++) {
      let [pnm, g] = p6_entries[i];
      lib.addEntity(specs, `AUSTRAL::IDN_P6_${String(i).padStart(2, "0")}`, 1, [
        { adm_level: 1, endonym: `Provinsi ${pnm}`, geom: g, name: p6_en[pnm] || pnm, source: src.idn_papua_adm1, t_end: null, t_start: lib.ts(2022, 11, 11) }
      ], true);
    }

    let hist_reg_entries = Object.entries(meta.idn_papua_hist_regencies).sort(function (a, b) { return a[0] < b[0] ? -1 : (a[0] > b[0] ? 1 : 0); });
    for (let i = 0; i < hist_reg_entries.length; i++) {
      let [rnm, kabs] = hist_reg_entries[i];
      let rg = await lib.uGeoms(kabs.map(function (arg0_k) { return idn_adm2[arg0_k]; }));
      if (rg) {
        lib.addEntity(specs, `AUSTRAL::IDN_KAB_HIST_${String(i).padStart(2, "0")}`, 2, [
          { adm_level: 2, endonym: `Kabupaten ${rnm}`, geom: rg, name: `${rnm} Regency`, source: src.idn_papua_hist_regencies, t_end: lib.ts(2003, 1, 1), t_start: lib.ts(1969, 9, 10) }
        ], true);
      }
    }

    let kab_entries = Object.entries(idn_adm2).sort(function (a, b) { return a[0] < b[0] ? -1 : (a[0] > b[0] ? 1 : 0); });
    for (let i = 0; i < kab_entries.length; i++) {
      let [knm, g] = kab_entries[i];
      let en_k = knm.startsWith("Kota ") ? `${knm.slice(5)} City` : `${knm} Regency`;
      let endo_k = knm.startsWith("Kota ") ? knm : `Kabupaten ${knm}`;
      lib.addEntity(specs, `AUSTRAL::IDN_KAB_${String(i).padStart(2, "0")}`, 2, [
        { adm_level: 2, endonym: endo_k, geom: g, name: en_k, source: src.idn_papua_adm2, t_end: null, t_start: lib.ts(2003, 1, 1) }
      ], true);
    }

    let idn3_raw = await lib.loadGeojsonFeatures(raw_dir, "gadm41_idn_papua_adm3.geojson", ng_pred);
    let idn3_counts = {};
    for (let i = 0; i < idn3_raw.length; i++) {
      let n3 = String(idn3_raw[i][0].NAME_3 || "").trim();
      idn3_counts[n3] = (idn3_counts[n3] || 0) + 1;
    }
    for (let i = 0; i < idn3_raw.length; i++) {
      let [props, g] = idn3_raw[i];
      let gid3 = String(props.GID_3 || `P_${String(i).padStart(3, "0")}`).replace(/\./g, "_");
      let n3 = String(props.NAME_3 || "").trim();
      let n2 = String(props.NAME_2 || "").trim();
      if (!n3) continue;
      let disp = (idn3_counts[n3] > 1 && n2) ? `${n3} (${n2})` : n3;
      let clipped_g = (await lib.clipGeom(g, ng_clip)) || g;
      lib.addEntity(specs, `AUSTRAL::IDN_DISTRIK_${gid3}`, 3, [
        { adm_level: 3, endonym: `Distrik ${n3}`, geom: clipped_g, name: disp, source: src.idn_papua_adm3, t_end: null, t_start: lib.ts(2003, 1, 1) }
      ], true);
    }
  };

  /**
   * Builds Fiji, Solomon Islands, Vanuatu, and New Caledonia ADM1, ADM2, and ADM3 specs.
   * @alias austral.new_guinea_melanesia.buildMelanesiaSpecs
   *
   * @param {Object} arg0_meta
   * @param {string} arg1_raw_dir
   * @param {Array<Object>} arg2_specs
   *
   * @returns {Promise<void>}
   */
  let buildMelanesiaSpecs = async function (arg0_meta, arg1_raw_dir, arg2_specs) {
    //Convert from parameters
    let meta = arg0_meta;
    let raw_dir = arg1_raw_dir;
    let specs = arg2_specs;

    //Declare local instance variables
    let src = meta.sources;

    let fji_adm1 = await lib.loadGeojsonByProp(raw_dir, "geoboundaries_fji_adm1.geojson", "shapeName");
    let fji_land_mask = await lib.uGeoms(Object.values(fji_adm1));
    let fji_adm2_raw = await lib.loadGeojsonByProp(raw_dir, "geoboundaries_fji_adm2.geojson", "shapeName");
    let fji_adm2 = {};
    for (let [k, g] of Object.entries(fji_adm2_raw)) {
      if (k === "Rotuma" || !fji_land_mask) fji_adm2[k] = g;
      else fji_adm2[k] = (await lib.clipGeom(g, fji_land_mask)) || g;
    }

    let fji_divs = {};
    for (let [div, ps] of Object.entries(meta.fji_divisions)) {
      fji_divs[div] = fji_adm1[div] || (await lib.uGeoms(ps.map(function (arg0_p) { return fji_adm2[arg0_p]; })));
    }
    fji_divs.Rotuma = fji_adm2.Rotuma || null;

    let fji_pre = [
      ["Eastern", "Lau and Lomaiviti Confederacy", "Yasayasa Vakara kei Lomaiviti"],
      ["Northern", "Vanua Levu Chiefdoms", "Vanua Levu"],
      ["Central", "Eastern Viti Levu Chiefdoms", "Kubuna kei Burebasaga"],
      ["Western", "Western Viti Levu Chiefdoms", "Viti Levu i Ra"]
    ];
    for (let i = 0; i < fji_pre.length; i++) {
      let [dnm, nm_pre, endo_pre] = fji_pre[i];
      let g = fji_divs[dnm];
      if (g) {
        lib.addEntity(specs, `AUSTRAL::FJI_PRE_${dnm.toUpperCase()}`, 1, [
          { adm_level: 1, endonym: endo_pre, geom: g, name: nm_pre, source: src.fji_precolonial, t_end: lib.ts(1601, 1, 1), t_start: lib.ts(1251, 1, 1) }
        ], true, true);
      }
    }

    let fji_endos = meta.fji_division_endonyms;
    let fji_div_entries = Object.entries(fji_divs).sort(function (a, b) { return a[0] < b[0] ? -1 : (a[0] > b[0] ? 1 : 0); });
    for (let i = 0; i < fji_div_entries.length; i++) {
      let [dnm, g] = fji_div_entries[i];
      if (!g) continue;
      let en_nm = (dnm === "Rotuma") ? "Rotuma Dependency" : `${dnm} Division`;
      let endo_nm = fji_endos[dnm] || dnm;
      let t0_div = (dnm === "Rotuma") ? lib.ts(1881, 5, 13) : lib.ts(1874, 10, 6);
      lib.addEntity(specs, `AUSTRAL::FJI_DIV_${dnm.toUpperCase()}`, 1, [
        { adm_level: 1, endonym: endo_nm, geom: g, name: en_nm, source: src.fji_colonial, t_end: lib.ts(1960, 1, 1), t_start: t0_div },
        { adm_level: 1, endonym: endo_nm, geom: g, name: en_nm, source: src.fji_adm1, t_end: null, t_start: lib.ts(1960, 1, 1) }
      ], true, true);
    }

    let fji2_entries = Object.entries(fji_adm2).sort(function (a, b) { return a[0] < b[0] ? -1 : (a[0] > b[0] ? 1 : 0); });
    for (let i = 0; i < fji2_entries.length; i++) {
      let [pnm, g] = fji2_entries[i];
      if (pnm === "Rotuma") continue;
      lib.addEntity(specs, `AUSTRAL::FJI_PROV_${String(i).padStart(2, "0")}`, 2, [
        { adm_level: 2, endonym: `Yasana ko ${pnm}`, geom: g, name: `${pnm} Province`, source: src.fji_adm2, t_end: null, t_start: lib.ts(1960, 1, 1) }
      ], true, true);
    }

    let fji_adm3 = await lib.loadGeojsonByProp(raw_dir, "geoboundaries_fji_adm3.geojson", "shapeName");
    let fji3_entries = Object.entries(fji_adm3).sort(function (a, b) { return a[0] < b[0] ? -1 : (a[0] > b[0] ? 1 : 0); });
    for (let i = 0; i < fji3_entries.length; i++) {
      let [tnm, g_raw] = fji3_entries[i];
      let tg = (tnm === "Rotuma") ? g_raw : ((await lib.clipGeom(g_raw, fji_land_mask)) || g_raw);
      lib.addEntity(specs, `AUSTRAL::FJI_TIK_${String(i).padStart(2, "0")}`, 3, [
        { adm_level: 3, endonym: tnm, geom: tg, name: `${tnm} Tikina`, source: src.fji_adm3, t_end: null, t_start: lib.ts(1966, 1, 1) }
      ], true, true);
    }

    let slb_adm1 = await lib.loadGeojsonByProp(raw_dir, "geoboundaries_slb_adm1.geojson", "shapeName");
    let slb_adm2 = await lib.loadGeojsonByProp(raw_dir, "geoboundaries_slb_adm2.geojson", "shapeName");
    let slb_full = await lib.uGeoms(Object.values(slb_adm1));

    lib.addEntity(specs, "AUSTRAL::SLB_BSIP", 1, [
      { adm_level: 1, endonym: "British Solomon Islands Protectorate", geom: slb_full, name: "British Solomon Islands Protectorate", source: src.slb_bsip, t_end: lib.ts(1978, 7, 7), t_start: lib.ts(1893, 3, 15) }
    ], true, true);

    let west_1978 = await lib.uGeoms([slb_adm1.Western, slb_adm1.Choiseul]);
    let cent_1978 = await lib.uGeoms([slb_adm1.Central, slb_adm1["Rennell and Bellona"]]);
    let slb1_entries = Object.entries(slb_adm1).sort(function (a, b) { return a[0] < b[0] ? -1 : (a[0] > b[0] ? 1 : 0); });
    for (let i = 0; i < slb1_entries.length; i++) {
      let [pnm, g] = slb1_entries[i];
      if (pnm === "Choiseul" || pnm === "Rennell and Bellona") {
        lib.addEntity(specs, `AUSTRAL::SLB_P_${String(i).padStart(2, "0")}`, 1, [
          { adm_level: 1, endonym: `${pnm} Province`, geom: g, name: `${pnm} Province`, source: src.slb_adm1, t_end: null, t_start: lib.ts(1995, 1, 1) }
        ], true, true);
      } else if (pnm === "Western") {
        lib.addEntity(specs, "AUSTRAL::SLB_WESTERN", 1, [
          { adm_level: 1, endonym: "Western Province", geom: west_1978, name: "Western Province", source: src.slb_adm1, t_end: lib.ts(1995, 1, 1), t_start: lib.ts(1978, 7, 7) },
          { adm_level: 1, endonym: "Western Province", geom: g, name: "Western Province", source: src.slb_adm1, t_end: null, t_start: lib.ts(1995, 1, 1) }
        ], true, true);
      } else if (pnm === "Central") {
        lib.addEntity(specs, "AUSTRAL::SLB_CENTRAL", 1, [
          { adm_level: 1, endonym: "Central Province", geom: cent_1978, name: "Central Province", source: src.slb_adm1, t_end: lib.ts(1995, 1, 1), t_start: lib.ts(1978, 7, 7) },
          { adm_level: 1, endonym: "Central Province", geom: g, name: "Central Province", source: src.slb_adm1, t_end: null, t_start: lib.ts(1995, 1, 1) }
        ], true, true);
      } else {
        let disp = pnm.includes("Honiara") ? "Honiara Capital Territory" : `${pnm} Province`;
        lib.addEntity(specs, `AUSTRAL::SLB_P_${String(i).padStart(2, "0")}`, 1, [
          { adm_level: 1, endonym: disp, geom: g, name: disp, source: src.slb_adm1, t_end: null, t_start: lib.ts(1978, 7, 7) }
        ], true, true);
      }
    }

    let slb_fixes = meta.slb_adm2_fixes;
    let slb2_entries = Object.entries(slb_adm2).sort(function (a, b) { return a[0] < b[0] ? -1 : (a[0] > b[0] ? 1 : 0); });
    for (let i = 0; i < slb2_entries.length; i++) {
      let [raw_cnm, g] = slb2_entries[i];
      let cnm = slb_fixes[raw_cnm] || raw_cnm;
      lib.addEntity(specs, `AUSTRAL::SLB_CONST_${String(i).padStart(2, "0")}`, 2, [
        { adm_level: 2, endonym: cnm, geom: g, name: cnm, source: src.slb_adm2, t_end: null, t_start: lib.ts(1995, 1, 1) }
      ], true, true);
    }

    let slb_adm3 = await lib.loadGeojsonByProp(raw_dir, "geoboundaries_slb_adm3.geojson", "shapeName");
    let slb3_entries = Object.entries(slb_adm3).sort(function (a, b) { return a[0] < b[0] ? -1 : (a[0] > b[0] ? 1 : 0); });
    for (let i = 0; i < slb3_entries.length; i++) {
      let [wnm, g] = slb3_entries[i];
      lib.addEntity(specs, `AUSTRAL::SLB_WARD_${String(i).padStart(3, "0")}`, 3, [
        { adm_level: 3, endonym: wnm, geom: g, name: wnm, source: src.slb_adm3, t_end: null, t_start: lib.ts(1995, 1, 1) }
      ], true, true);
    }

    let vut_adm1 = await lib.loadGeojsonByProp(raw_dir, "hdx_codab_vut_adm1.geojson", "adm1_name");
    let vut_adm2 = await lib.loadGeojsonByProp(raw_dir, "hdx_codab_vut_adm2.geojson", "adm2_name");
    for (let i = 0; i < meta.vut_premodern_districts.length; i++) {
      let item = meta.vut_premodern_districts[i];
      let dg = await lib.uGeoms(item.provs.map(function (arg0_p) { return vut_adm1[arg0_p]; }));
      if (dg) {
        lib.addEntity(specs, `AUSTRAL::${item.uid}`, 1, [
          { adm_level: 1, endonym: item.name, geom: dg, name: item.name, source: src.vut_premodern, t_end: lib.ts(1994, 1, 1), t_start: lib.ts(1607, 1, 1) }
        ], true, true);
      }
    }

    let vut1_entries = Object.entries(vut_adm1).sort(function (a, b) { return a[0] < b[0] ? -1 : (a[0] > b[0] ? 1 : 0); });
    for (let i = 0; i < vut1_entries.length; i++) {
      let [pnm, g] = vut1_entries[i];
      lib.addEntity(specs, `AUSTRAL::VUT_P_${String(i).padStart(2, "0")}`, 1, [
        { adm_level: 1, endonym: `${pnm} Province`, geom: g, name: `${pnm} Province`, source: src.vut_adm1, t_end: null, t_start: lib.ts(1994, 1, 1) }
      ], true, true);
    }
    let vut2_entries = Object.entries(vut_adm2).sort(function (a, b) { return a[0] < b[0] ? -1 : (a[0] > b[0] ? 1 : 0); });
    for (let i = 0; i < vut2_entries.length; i++) {
      let [anm, g] = vut2_entries[i];
      lib.addEntity(specs, `AUSTRAL::VUT_AC_${String(i).padStart(2, "0")}`, 2, [
        { adm_level: 2, endonym: anm, geom: g, name: anm, source: src.vut_adm2, t_end: null, t_start: lib.ts(1994, 1, 1) }
      ], true, true);
    }

    let ncl_adm1 = await lib.loadGeojsonByProp(raw_dir, "gadm41_ncl_adm1.geojson", "NAME_1");
    let ncl_adm2 = await lib.loadGeojsonByProp(raw_dir, "gadm41_ncl_adm2.geojson", "NAME_2");
    if (ncl_adm1.Nord) {
      lib.addEntity(specs, "AUSTRAL::NCL_PRE_NORD", 1, [
        { adm_level: 1, endonym: "Nord (Nouvelle-Calédonie)", geom: ncl_adm1.Nord, name: "Northern Grande Terre Circumscription", source: src.ncl_colonial, t_end: lib.ts(1989, 4, 14), t_start: lib.ts(1853, 9, 24) }
      ], true, true);
    }
    if (ncl_adm1.Sud) {
      lib.addEntity(specs, "AUSTRAL::NCL_PRE_SUD", 1, [
        { adm_level: 1, endonym: "Sud (Nouméa)", geom: ncl_adm1.Sud, name: "Noumea and Southern Grande Terre Circumscription", source: src.ncl_colonial, t_end: lib.ts(1989, 4, 14), t_start: lib.ts(1853, 9, 24) }
      ], true, true);
    }
    if (ncl_adm1["ÎlesLoyauté"]) {
      lib.addEntity(specs, "AUSTRAL::NCL_PRE_LOYALTY", 1, [
        { adm_level: 1, endonym: "Îles Loyauté", geom: ncl_adm1["ÎlesLoyauté"], name: "Loyalty Islands Dependency", source: src.ncl_colonial, t_end: lib.ts(1989, 4, 14), t_start: lib.ts(1864, 6, 21) }
      ], true, true);
    }

    let ncl1_map = meta.ncl_adm1_map;
    let ncl1_entries = Object.entries(ncl_adm1).sort(function (a, b) { return a[0] < b[0] ? -1 : (a[0] > b[0] ? 1 : 0); });
    for (let i = 0; i < ncl1_entries.length; i++) {
      let [raw_nm, g] = ncl1_entries[i];
      let info = ncl1_map[raw_nm] || { endonym: raw_nm, name: raw_nm };
      lib.addEntity(specs, `AUSTRAL::NCL_P_${String(i).padStart(2, "0")}`, 1, [
        { adm_level: 1, endonym: info.endonym, geom: g, name: info.name, source: src.ncl_adm1, t_end: null, t_start: lib.ts(1989, 4, 14) }
      ], true, true);
    }

    let ncl2_fixes = meta.ncl_adm2_fixes;
    let ncl2_entries = Object.entries(ncl_adm2).sort(function (a, b) { return a[0] < b[0] ? -1 : (a[0] > b[0] ? 1 : 0); });
    for (let i = 0; i < ncl2_entries.length; i++) {
      let [raw_nm, g] = ncl2_entries[i];
      let info = ncl2_fixes[raw_nm] || { endonym: raw_nm, name: raw_nm };
      lib.addEntity(specs, `AUSTRAL::NCL_COM_${String(i).padStart(2, "0")}`, 2, [
        { adm_level: 2, endonym: info.endonym, geom: g, name: info.name, source: src.ncl_adm2, t_end: null, t_start: lib.ts(1969, 1, 3) }
      ], true, true);
    }
  };

  module.exports = {
    buildMelanesiaSpecs: buildMelanesiaSpecs,
    buildNewGuineaSpecs: buildNewGuineaSpecs
  };
}
