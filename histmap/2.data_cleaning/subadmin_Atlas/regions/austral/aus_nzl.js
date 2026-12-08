//Import modules
let fs = require("node:fs");
let path = require("node:path");
let lib = require("../region_extractor_lib.js");

//Initialise functions
{
  let diffOrNull = async function (arg0_geom, arg1_sub) {
    //Convert from parameters
    let a = await lib.repairGeom(arg0_geom);
    if (!a) return null;
    let b = await lib.repairGeom(arg1_sub);
    if (!b) return a;

    let diff = await lib.GeosFramework.difference(a, b);
    //Return statement
    return diff ? await lib.repairGeom(diff) : null;
  };

  let pointInBbox = function (arg0_lon, arg1_lat, arg2_bbox) {
    if (!arg2_bbox) return false;
    //Return statement
    return (
      arg0_lon >= arg2_bbox[0]
      && arg0_lon <= arg2_bbox[2]
      && arg1_lat >= arg2_bbox[1]
      && arg1_lat <= arg2_bbox[3]
    );
  };

  /**
   * Builds Australian historical (1788-1901) & modern (1901-2026) ADM1, ADM2, and ADM3 entity specs.
   * @alias austral.aus_nzl.buildAustraliaSpecs
   *
   * @param {Object} arg0_meta
   * @param {Object} arg1_tables
   * @param {string} arg2_raw_dir
   * @param {string} arg3_parsed_dir
   * @param {Array<Object>} arg4_specs
   *
   * @returns {Promise<void>}
   */
  let buildAustraliaSpecs = async function (arg0_meta, arg1_tables, arg2_raw_dir, arg3_parsed_dir, arg4_specs) {
    //Convert from parameters
    let meta = arg0_meta;
    let parsed_dir = arg3_parsed_dir;
    let raw_dir = arg2_raw_dir;
    let specs = arg4_specs;
    let tables = arg1_tables || {};

    //Declare local instance variables
    let min_lon = Number(meta.australia_min_lon);
    let src = meta.sources;
    let aus_raw = await lib.loadGeojsonByProp(
      raw_dir,
      "geoboundaries_aus_adm1.geojson",
      "shapeName",
      function (arg0_lat, arg1_lon) { return arg1_lon >= min_lon && arg0_lat >= -56.0; }
    );
    let other_t = aus_raw["Other Territories"] || null;
    let jervis_g = other_t ? await lib.filterParts(other_t, function (arg0_lat, arg1_lon) { return arg1_lon > 149.5 && arg1_lon < 152.0; }) : null;
    let norfolk_g = other_t ? await lib.filterParts(other_t, function (arg0_lat, arg1_lon) { return arg1_lon > 165.0; }) : null;

    let sa4_by_code = await lib.loadGeojsonByProp(
      raw_dir,
      "abs_asgs2021_sa4.geojson",
      "sa4_code_2021",
      function (arg0_lat, arg1_lon) { return arg1_lon >= min_lon && arg0_lat >= -56.0; }
    );
    let tr36_aus = await lib.loadGeojsonByProp(parsed_dir, "traced_aus_1836.geojson", "name");
    let tr59_aus = await lib.loadGeojsonByProp(parsed_dir, "traced_aus_1859.geojson", "name");
    await lib.clipGeom(tr36_aus["Colony of New South Wales"] || null, lib.GeosFramework.makeBox(129.0, -45.0, 155.0, -9.0));
    await lib.clipGeom(tr59_aus["Colony of Queensland"] || null, lib.GeosFramework.makeBox(138.0, -30.0, 155.0, -9.0));
    let sa4_groups = meta.aus_sa4_colonial_districts;

    let act_g = aus_raw["Australian Capital Territory"];
    let nsw_g = aus_raw["New South Wales"];
    let qld_g = aus_raw["Queensland"];
    let nt_g = await diffOrNull(aus_raw["Northern Territory"], qld_g);
    let sa_g = await diffOrNull(aus_raw["South Australia"], qld_g);
    let tas_g = aus_raw["Tasmania"];
    let vic_g = aus_raw["Victoria"];
    let wa_g = aus_raw["Western Australia"];

    let col_src_1836 = `${src.aus_colonial_early}; ${src.aus_1836_1859_plates}`;
    let nt_east135 = await lib.clipGeom(nt_g, lib.GeosFramework.makeBox(135.0, -26.5, 138.5, -10.0));
    let qld_138_141 = await lib.clipGeom(qld_g, lib.GeosFramework.makeBox(137.9, -30.0, 141.0, -9.0));
    let qld_east141 = await lib.clipGeom(qld_g, lib.GeosFramework.makeBox(141.0, -30.0, 155.0, -9.0));
    let sa_full_g = sa_g;
    let sa_129_132 = await lib.clipGeom(sa_full_g, lib.GeosFramework.makeBox(129.0, -35.0, 132.0, -25.8));
    let sa_east132 = await lib.clipGeom(sa_full_g, lib.GeosFramework.makeBox(132.0, -40.0, 141.5, -25.8));
    let sa_east135 = await lib.clipGeom(sa_full_g, lib.GeosFramework.makeBox(135.0, -40.0, 141.5, -25.8));

    let nsw_1788 = await lib.uGeoms([nsw_g, vic_g, act_g, jervis_g, tas_g, qld_east141, qld_138_141, sa_east135, nt_east135]);
    let nsw_1803 = await lib.uGeoms([nsw_g, vic_g, act_g, jervis_g, qld_east141, qld_138_141, sa_east135, nt_east135]);
    let nsw_1825 = await lib.uGeoms([nsw_g, vic_g, act_g, jervis_g, qld_g, sa_full_g, nt_g]);
    let nsw_1836 = await lib.uGeoms([nsw_g, vic_g, act_g, jervis_g, qld_g, sa_129_132, nt_g]);
    let nsw_1851 = await lib.uGeoms([nsw_g, act_g, jervis_g, qld_g, sa_129_132, nt_g]);
    let nsw_1859 = await lib.uGeoms([nsw_g, act_g, jervis_g, qld_138_141, sa_129_132, nt_g]);
    let nsw_1861 = await lib.uGeoms([nsw_g, act_g, jervis_g, qld_138_141, nt_g]);
    let nsw_1862 = await lib.uGeoms([nsw_g, act_g, jervis_g, nt_g]);
    let nsw_1863 = await lib.uGeoms([nsw_g, act_g, jervis_g]);

    lib.addEntity(specs, "AUSTRAL::AUS_TAS", 1, [
      { adm_level: 1, allow_large_constituent: true, endonym: "Van Diemen's Land", geom: tas_g, name: "Van Diemen's Land", source: src.aus_colonial_early, t_end: lib.ts(1856, 1, 1), t_start: lib.ts(1803, 9, 12) },
      { adm_level: 1, allow_large_constituent: true, endonym: "Colony of Tasmania", geom: tas_g, name: "Tasmania", source: src.aus_colonial_early, t_end: lib.ts(1901, 1, 1), t_start: lib.ts(1856, 1, 1) },
      { adm_level: 1, endonym: "Tasmania", geom: tas_g, name: "Tasmania", source: src.aus_fed_adm1, t_end: null, t_start: lib.ts(1901, 1, 1) }
    ], true);

    lib.addEntity(specs, "AUSTRAL::AUS_WA", 1, [
      { adm_level: 1, allow_large_constituent: true, endonym: "Swan River Colony", geom: wa_g, name: "Swan River Colony", source: src.aus_colonial_early, t_end: lib.ts(1832, 2, 6), t_start: lib.ts(1829, 5, 2) },
      { adm_level: 1, allow_large_constituent: true, endonym: "Colony of Western Australia", geom: wa_g, name: "Western Australia", source: src.aus_colonial_early, t_end: lib.ts(1901, 1, 1), t_start: lib.ts(1832, 2, 6) },
      { adm_level: 1, endonym: "Western Australia", geom: wa_g, name: "Western Australia", source: src.aus_fed_adm1, t_end: null, t_start: lib.ts(1901, 1, 1) }
    ]);

    let sa_ivs = [];
    if (sa_east132) {
      sa_ivs.push({ adm_level: 1, allow_large_constituent: true, endonym: "Province of South Australia", geom: sa_east132, name: "South Australia", source: src.aus_colonial_1836, t_end: lib.ts(1861, 10, 10), t_start: lib.ts(1836, 2, 19) });
    }
    sa_ivs.push(
      { adm_level: 1, allow_large_constituent: true, endonym: "Province of South Australia", geom: sa_full_g, name: "South Australia", source: src.aus_colonial_1836, t_end: lib.ts(1863, 7, 6), t_start: lib.ts(1861, 10, 10) },
      { adm_level: 1, allow_large_constituent: true, endonym: "Province of South Australia", geom: sa_full_g, name: "South Australia", source: src.aus_sa_nt_1863, t_end: lib.ts(1901, 1, 1), t_start: lib.ts(1863, 7, 6) },
      { adm_level: 1, endonym: "South Australia", geom: sa_full_g, name: "South Australia", source: src.aus_fed_adm1, t_end: null, t_start: lib.ts(1901, 1, 1) }
    );
    lib.addEntity(specs, "AUSTRAL::AUS_SA", 1, sa_ivs);

    lib.addEntity(specs, "AUSTRAL::AUS_VIC", 1, [
      { adm_level: 1, allow_large_constituent: true, endonym: "Colony of Victoria", geom: vic_g, name: "Victoria", source: src.aus_colonial_early, t_end: lib.ts(1901, 1, 1), t_start: lib.ts(1851, 7, 1) },
      { adm_level: 1, endonym: "Victoria", geom: vic_g, name: "Victoria", source: src.aus_fed_adm1, t_end: null, t_start: lib.ts(1901, 1, 1) }
    ]);

    let qld_ivs = [];
    if (qld_east141) {
      qld_ivs.push({ adm_level: 1, allow_large_constituent: true, endonym: "Colony of Queensland", geom: qld_east141, name: "Queensland", source: src.aus_colonial_1859, t_end: lib.ts(1862, 3, 13), t_start: lib.ts(1859, 6, 6) });
    }
    qld_ivs.push(
      { adm_level: 1, allow_large_constituent: true, endonym: "Colony of Queensland", geom: qld_g, name: "Queensland", source: src.aus_colonial_1859, t_end: lib.ts(1901, 1, 1), t_start: lib.ts(1862, 3, 13) },
      { adm_level: 1, endonym: "Queensland", geom: qld_g, name: "Queensland", source: src.aus_fed_adm1, t_end: null, t_start: lib.ts(1901, 1, 1) }
    );
    lib.addEntity(specs, "AUSTRAL::AUS_QLD", 1, qld_ivs);

    if (norfolk_g) {
      lib.addEntity(specs, "AUSTRAL::AUS_NORFOLK", 1, [
        { adm_level: 1, endonym: "Norfolk Island", geom: norfolk_g, name: "Norfolk Island Settlement", source: src.aus_norfolk_continuous, t_end: lib.ts(1814, 2, 15), t_start: lib.ts(1788, 3, 6) },
        { adm_level: 1, endonym: "Norfolk Island", geom: norfolk_g, name: "Norfolk Island Dependency (New South Wales)", source: src.aus_norfolk_continuous, t_end: lib.ts(1844, 9, 29), t_start: lib.ts(1825, 6, 6) },
        { adm_level: 1, endonym: "Norfolk Island", geom: norfolk_g, name: "Norfolk Island Dependency (Van Diemen's Land)", source: src.aus_norfolk_continuous, t_end: lib.ts(1856, 11, 1), t_start: lib.ts(1844, 9, 29) },
        { adm_level: 1, allow_large_constituent: true, endonym: "Norf'k Ailen (Norfolk Island)", geom: norfolk_g, name: "Territory of Norfolk Island", source: src.aus_norfolk_continuous, t_end: null, t_start: lib.ts(1856, 11, 1) }
      ], true, true);
    }

    let nsw_1901 = await lib.uGeoms([nsw_g, act_g, jervis_g]);
    let nsw_1911 = await lib.uGeoms([nsw_g, jervis_g]);
    lib.addEntity(specs, "AUSTRAL::AUS_NSW", 1, [
      { adm_level: 1, allow_large_constituent: true, endonym: "Colony of New South Wales", geom: nsw_1788, name: "New South Wales", source: src.aus_colonial_early, t_end: lib.ts(1803, 9, 12), t_start: lib.ts(1788, 1, 26) },
      { adm_level: 1, allow_large_constituent: true, endonym: "Colony of New South Wales", geom: nsw_1803, name: "New South Wales", source: src.aus_colonial_early, t_end: lib.ts(1825, 7, 16), t_start: lib.ts(1803, 9, 12) },
      { adm_level: 1, allow_large_constituent: true, endonym: "Colony of New South Wales", geom: nsw_1825, name: "New South Wales", source: col_src_1836, t_end: lib.ts(1836, 2, 19), t_start: lib.ts(1825, 7, 16) },
      { adm_level: 1, allow_large_constituent: true, endonym: "Colony of New South Wales", geom: nsw_1836, name: "New South Wales", source: col_src_1836, t_end: lib.ts(1851, 7, 1), t_start: lib.ts(1836, 2, 19) },
      { adm_level: 1, allow_large_constituent: true, endonym: "Colony of New South Wales", geom: nsw_1851, name: "New South Wales", source: col_src_1836, t_end: lib.ts(1859, 6, 6), t_start: lib.ts(1851, 7, 1) },
      { adm_level: 1, allow_large_constituent: true, endonym: "Colony of New South Wales", geom: nsw_1859, name: "New South Wales", source: col_src_1836, t_end: lib.ts(1861, 10, 10), t_start: lib.ts(1859, 6, 6) },
      { adm_level: 1, allow_large_constituent: true, endonym: "Colony of New South Wales", geom: nsw_1861, name: "New South Wales", source: src.aus_colonial_early, t_end: lib.ts(1862, 3, 13), t_start: lib.ts(1861, 10, 10) },
      { adm_level: 1, allow_large_constituent: true, endonym: "Colony of New South Wales", geom: nsw_1862, name: "New South Wales", source: src.aus_colonial_early, t_end: lib.ts(1863, 7, 6), t_start: lib.ts(1862, 3, 13) },
      { adm_level: 1, allow_large_constituent: true, endonym: "Colony of New South Wales", geom: nsw_1863, name: "New South Wales", source: src.aus_colonial_early, t_end: lib.ts(1901, 1, 1), t_start: lib.ts(1863, 7, 6) },
      { adm_level: 1, endonym: "New South Wales", geom: nsw_1901, name: "New South Wales", source: src.aus_fed_adm1, t_end: lib.ts(1911, 1, 1), t_start: lib.ts(1901, 1, 1) },
      { adm_level: 1, endonym: "New South Wales", geom: nsw_1911, name: "New South Wales", source: src.aus_fed_adm1, t_end: lib.ts(1915, 9, 4), t_start: lib.ts(1911, 1, 1) },
      { adm_level: 1, endonym: "New South Wales", geom: nsw_g, name: "New South Wales", source: src.aus_fed_adm1, t_end: null, t_start: lib.ts(1915, 9, 4) }
    ]);

    lib.addEntity(specs, "AUSTRAL::AUS_NT", 1, [
      { adm_level: 1, endonym: "Northern Territory", geom: nt_g, name: "Northern Territory of South Australia", source: src.aus_sa_nt_1863, t_end: lib.ts(1911, 1, 1), t_start: lib.ts(1863, 7, 6) },
      { adm_level: 1, endonym: "Northern Territory", geom: nt_g, name: "Northern Territory", source: src.aus_fed_adm1, t_end: lib.ts(1927, 2, 1), t_start: lib.ts(1911, 1, 1) },
      { adm_level: 1, endonym: "Northern Territory", geom: nt_g, name: "Northern Territory", source: src.aus_fed_adm1, t_end: null, t_start: lib.ts(1931, 6, 12) }
    ]);

    let north_au_g = await lib.clipGeom(nt_g, lib.GeosFramework.makeBox(128.0, -20.0, 140.0, -10.0));
    let cent_au_g = await lib.clipGeom(nt_g, lib.GeosFramework.makeBox(128.0, -27.0, 140.0, -20.0));
    lib.addEntity(specs, "AUSTRAL::AUS_NORTH_AU", 1, [
      { adm_level: 1, endonym: "North Australia", geom: north_au_g, name: "North Australia", source: src.aus_nt_split_1927, t_end: lib.ts(1931, 6, 12), t_start: lib.ts(1927, 2, 1) }
    ]);
    lib.addEntity(specs, "AUSTRAL::AUS_CENT_AU", 1, [
      { adm_level: 1, endonym: "Central Australia", geom: cent_au_g, name: "Central Australia", source: src.aus_nt_split_1927, t_end: lib.ts(1931, 6, 12), t_start: lib.ts(1927, 2, 1) }
    ]);

    let act_jb_g = await lib.uGeoms([act_g, jervis_g]);
    lib.addEntity(specs, "AUSTRAL::AUS_ACT", 1, [
      { adm_level: 1, endonym: "Federal Capital Territory", geom: act_g, name: "Federal Capital Territory", source: src.aus_fed_adm1, t_end: lib.ts(1915, 9, 4), t_start: lib.ts(1911, 1, 1) },
      { adm_level: 1, endonym: "Federal Capital Territory", geom: act_jb_g, name: "Federal Capital Territory", source: src.aus_fed_adm1, t_end: lib.ts(1938, 7, 29), t_start: lib.ts(1915, 9, 4) },
      { adm_level: 1, endonym: "Australian Capital Territory", geom: act_jb_g, name: "Australian Capital Territory", source: src.aus_fed_adm1, t_end: lib.ts(1989, 5, 11), t_start: lib.ts(1938, 7, 29) },
      { adm_level: 1, endonym: "Australian Capital Territory", geom: act_g, name: "Australian Capital Territory", source: src.aus_fed_adm1, t_end: null, t_start: lib.ts(1989, 5, 11) }
    ]);

    if (jervis_g) {
      lib.addEntity(specs, "AUSTRAL::AUS_JERVIS_BAY", 1, [
        { adm_level: 1, endonym: "Jervis Bay Territory", geom: jervis_g, name: "Jervis Bay Territory", source: src.aus_fed_adm1, t_end: null, t_start: lib.ts(1989, 5, 11) }
      ]);
    }

    let toTitle = function (arg0_str) {
      return String(arg0_str || "").toLowerCase().replace(/\b[a-z]/g, function (arg0_c) { return arg0_c.toUpperCase(); });
    };

    let nsw_counties = await lib.loadGeojsonByProp(raw_dir, "nsw_counties.geojson", "countyname");
    let nsw_entries = Object.entries(nsw_counties).sort(function (a, b) { return a[0] < b[0] ? -1 : (a[0] > b[0] ? 1 : 0); });
    for (let i = 0; i < nsw_entries.length; i++) {
      let [cnm, g] = nsw_entries[i];
      let lbl = `County of ${toTitle(cnm)}`;
      lib.addEntity(specs, `AUSTRAL::AUS_CNTY_NSW_${String(i).padStart(3, "0")}`, 2, [
        { adm_level: 2, endonym: lbl, geom: g, name: lbl, source: src.aus_cadastral_counties, t_end: lib.ts(1946, 1, 1), t_start: lib.ts(1851, 1, 1) }
      ]);
    }

    let sa_counties = await lib.loadGeojsonByProp(raw_dir, "sa_counties.geojson", "county");
    let sa_cnty_parts = [];
    let sa_entries = Object.entries(sa_counties).sort(function (a, b) { return a[0] < b[0] ? -1 : (a[0] > b[0] ? 1 : 0); });
    for (let i = 0; i < sa_entries.length; i++) {
      let [cnm, g] = sa_entries[i];
      sa_cnty_parts.push(g);
      let lbl = `County of ${toTitle(cnm)}`;
      lib.addEntity(specs, `AUSTRAL::AUS_CNTY_SA_${String(i).padStart(2, "0")}`, 2, [
        { adm_level: 2, endonym: lbl, geom: g, name: lbl, source: src.aus_cadastral_counties, t_end: lib.ts(1946, 1, 1), t_start: lib.ts(1851, 1, 1) }
      ]);
    }
    let sa_g_simp = await lib.GeosFramework.simplify(sa_g, 0.002, true);
    let sa_parts_u = await lib.uGeoms(sa_cnty_parts);
    let sa_parts_simp = sa_parts_u ? await lib.GeosFramework.simplify(sa_parts_u, 0.002, true) : null;
    let sa_out = await diffOrNull(sa_g_simp, sa_parts_simp);
    if (sa_out) {
      lib.addEntity(specs, "AUSTRAL::AUS_CNTY_SA_OUTBACK", 2, [
        { adm_level: 2, endonym: "Far North Pastoral (Out of Counties)", geom: sa_out, name: "Far North Pastoral (Out of Counties)", source: src.aus_cadastral_counties, t_end: lib.ts(1946, 1, 1), t_start: lib.ts(1851, 1, 1) }
      ]);
    }

    let tas_lds = await lib.loadGeojsonByProp(raw_dir, "tas_land_districts.geojson", "LAND_DIST");
    let tas_entries = Object.entries(tas_lds).sort(function (a, b) { return a[0] < b[0] ? -1 : (a[0] > b[0] ? 1 : 0); });
    for (let i = 0; i < tas_entries.length; i++) {
      let [dnm, g] = tas_entries[i];
      let lbl = `${toTitle(dnm.replace(/_/g, " "))} Land District`;
      lib.addEntity(specs, `AUSTRAL::AUS_LD_TAS_${String(i).padStart(2, "0")}`, 2, [
        { adm_level: 2, endonym: lbl, geom: g, name: lbl, source: src.aus_cadastral_counties, t_end: lib.ts(1946, 1, 1), t_start: lib.ts(1851, 1, 1) }
      ], true);
    }

    for (let i = 0; i < sa4_groups.wa.length; i++) {
      let item = sa4_groups.wa[i];
      let dg = await lib.uGeoms(item.sa4.map(function (arg0_c) { return sa4_by_code[arg0_c]; }));
      if (dg) {
        lib.addEntity(specs, `AUSTRAL::AUS_LD_WA_EARLY_${item.uid}`, 2, [
          { adm_level: 2, endonym: item.name, geom: dg, name: item.name, source: src.aus_cadastral_counties, t_end: lib.ts(1890, 1, 1), t_start: lib.ts(1851, 1, 1) }
        ]);
      }
    }
    let wa_lds = await lib.loadGeojsonByProp(raw_dir, "wa_land_districts.geojson", "name");
    let wa_entries = Object.entries(wa_lds).sort(function (a, b) { return a[0] < b[0] ? -1 : (a[0] > b[0] ? 1 : 0); });
    for (let i = 0; i < wa_entries.length; i++) {
      let [dnm, g] = wa_entries[i];
      let lbl = `${toTitle(dnm)} Land District`;
      lib.addEntity(specs, `AUSTRAL::AUS_LD_WA_${String(i).padStart(2, "0")}`, 2, [
        { adm_level: 2, endonym: lbl, geom: g, name: lbl, source: src.aus_cadastral_counties, t_end: lib.ts(1946, 1, 1), t_start: lib.ts(1890, 1, 1) }
      ]);
    }

    let sd_feats = await lib.loadGeojsonFeatures(
      raw_dir,
      "abs_asgc2011_sd.geojson",
      function (arg0_lat, arg1_lon) { return arg1_lon >= min_lon && arg0_lat >= -56.0; }
    );
    let sd_by_code = {};
    for (let i = 0; i < sd_feats.length; i++) {
      let [props, g] = sd_feats[i];
      let c = String(props.sd_code_2011 || "");
      let nm = String(props.sd_name_2011 || "");
      sd_by_code[c] = [nm, g];
      if (c.startsWith("2")) {
        lib.addEntity(specs, `AUSTRAL::AUS_HIST_VIC_${c}`, 2, [
          { adm_level: 2, endonym: `${nm} District`, geom: g, name: `${nm} District`, source: src.aus_cadastral_counties, t_end: lib.ts(1946, 1, 1), t_start: lib.ts(1851, 7, 1) }
        ]);
      }
    }
    for (let i = 0; i < meta.qld_historical_sd_groups.length; i++) {
      let item = meta.qld_historical_sd_groups[i];
      let q_list = [];
      for (let x = 0; x < item.sds.length; x++) {
        if (sd_by_code[item.sds[x]]) q_list.push(sd_by_code[item.sds[x]][1]);
      }
      let qg = await lib.uGeoms(q_list);
      if (qg) {
        lib.addEntity(specs, `AUSTRAL::${item.uid}`, 2, [
          { adm_level: 2, endonym: item.name, geom: qg, name: item.name, source: src.aus_cadastral_counties, t_end: lib.ts(1946, 1, 1), t_start: lib.ts(1859, 6, 6) }
        ]);
      }
    }

    if (nt_g) {
      lib.addEntity(specs, "AUSTRAL::AUS_NT_SA_ADM2", 2, [
        { adm_level: 2, endonym: "Northern Territory", geom: nt_g, name: "Northern Territory (South Australia)", source: src.aus_cadastral_counties, t_end: lib.ts(1911, 1, 1), t_start: lib.ts(1863, 7, 6) }
      ]);
    }
    let nt_pds = await lib.loadGeojsonByProp(raw_dir, "nt_pastoral_districts.geojson", "DISTRICT");
    let nt_parts = [];
    let nt_entries = Object.entries(nt_pds).sort(function (a, b) { return a[0] < b[0] ? -1 : (a[0] > b[0] ? 1 : 0); });
    for (let i = 0; i < nt_entries.length; i++) {
      let [dnm, g] = nt_entries[i];
      nt_parts.push(g);
      let lbl = `${dnm} Pastoral District`;
      lib.addEntity(specs, `AUSTRAL::AUS_PD_NT_${String(i).padStart(2, "0")}`, 2, [
        { adm_level: 2, endonym: lbl, geom: g, name: lbl, source: src.aus_cadastral_counties, t_end: lib.ts(1946, 1, 1), t_start: lib.ts(1911, 1, 1) }
      ]);
    }
    let nt_g_simp = await lib.GeosFramework.simplify(nt_g, 0.002, true);
    let nt_parts_u = await lib.uGeoms(nt_parts);
    let nt_parts_simp = nt_parts_u ? await lib.GeosFramework.simplify(nt_parts_u, 0.002, true) : null;
    let nt_res = await diffOrNull(nt_g_simp, nt_parts_simp);
    if (nt_res) {
      lib.addEntity(specs, "AUSTRAL::AUS_PD_NT_RESERVES", 2, [
        { adm_level: 2, endonym: "Arnhem Land and Central Reserves", geom: nt_res, name: "Arnhem Land and Central Australian Reserves", source: src.aus_cadastral_counties, t_end: lib.ts(1946, 1, 1), t_start: lib.ts(1911, 1, 1) }
      ]);
    }
    if (act_g) {
      lib.addEntity(specs, "AUSTRAL::AUS_ACT_ADM2_HIST", 2, [
        { adm_level: 2, endonym: "Federal Capital Territory", geom: act_g, name: "Federal Capital Territory", source: src.aus_cadastral_counties, t_end: lib.ts(1946, 1, 1), t_start: lib.ts(1911, 1, 1) }
      ]);
    }

    let uninc_renames = tables.uninc_renames || {};
    let lga01_feats = await lib.loadGeojsonFeatures(
      raw_dir,
      "abs_asgc2001_lga.geojson",
      function (arg0_lat, arg1_lon) { return arg1_lon >= min_lon && arg0_lat >= -56.0; }
    );
    for (let i = 0; i < lga01_feats.length; i++) {
      let [props, g] = lga01_feats[i];
      let raw_nm = String(props.lga_name || "").trim();
      if (!raw_nm || raw_nm === "Christmas Island" || raw_nm === "Cocos Islands") continue;
      let clean_nm = uninc_renames[raw_nm] || raw_nm;
      let code01 = String(props.lga_code || String(i).padStart(4, "0"));
      lib.addEntity(specs, `AUSTRAL::AUS_LGA01_${code01}_${String(i).padStart(3, "0")}`, 2, [
        { adm_level: 2, endonym: clean_nm, geom: g, name: clean_nm, source: src.aus_historical_lga, t_end: lib.ts(2016, 5, 12), t_start: lib.ts(1946, 1, 1) }
      ]);
    }

    let lga16_by_code = {};
    let lga16_feats = await lib.loadGeojsonFeatures(
      raw_dir,
      "abs_asgs2016_lga.geojson",
      function (arg0_lat, arg1_lon) { return arg1_lon >= min_lon && arg0_lat >= -56.0; }
    );
    for (let i = 0; i < lga16_feats.length; i++) {
      let [props, g] = lga16_feats[i];
      let c = String(props.lga_code_2016 || "");
      let nm = String(props.lga_name_2016 || "").trim();
      let low = nm.toLowerCase();
      if (nm && nm !== "Christmas Island" && nm !== "Cocos Islands" && !low.includes("migratory") && !low.includes("no usual")) {
        lga16_by_code[c] = [uninc_renames[nm] || nm, g];
      }
    }
    let lga21_by_code = {};
    let lga21_feats = await lib.loadGeojsonFeatures(
      raw_dir,
      "abs_asgs2021_lga.geojson",
      function (arg0_lat, arg1_lon) { return arg1_lon >= min_lon && arg0_lat >= -56.0; }
    );
    for (let i = 0; i < lga21_feats.length; i++) {
      let [props, g] = lga21_feats[i];
      let c = String(props.lga_code_2021 || "");
      let nm = String(props.lga_name_2021 || "").trim();
      let low = nm.toLowerCase();
      if (nm && nm !== "Christmas Island" && nm !== "Cocos Islands" && !low.includes("migratory") && !low.includes("no usual")) {
        lga21_by_code[c] = [uninc_renames[nm] || nm, g];
      }
    }
    let all_lga_codes = Array.from(new Set(Object.keys(lga16_by_code).concat(Object.keys(lga21_by_code)))).sort();
    for (let i = 0; i < all_lga_codes.length; i++) {
      let code = all_lga_codes[i];
      let ivs_lga = [];
      if (lga16_by_code[code]) {
        let [nm16, g16] = lga16_by_code[code];
        ivs_lga.push({ adm_level: 2, endonym: nm16, geom: g16, name: nm16, source: src.aus_lga_adm2, t_end: lib.ts(2021, 7, 1), t_start: lib.ts(2016, 5, 12) });
      }
      if (lga21_by_code[code]) {
        let [nm21, g21] = lga21_by_code[code];
        ivs_lga.push({ adm_level: 2, endonym: nm21, geom: g21, name: nm21, source: src.aus_lga_adm2, t_end: null, t_start: lib.ts(2021, 7, 1) });
      }
      if (ivs_lga.length > 0) lib.addEntity(specs, `AUSTRAL::AUS_LGA_${code}`, 2, ivs_lga);
    }

    let sa_hunds = await lib.loadGeojsonFeatures(
      raw_dir,
      "sa_hundreds.geojson",
      function (arg0_lat, arg1_lon) { return arg1_lon >= min_lon && arg0_lat >= -56.0; }
    );
    for (let i = 0; i < sa_hunds.length; i++) {
      let [props, g] = sa_hunds[i];
      let hnm = toTitle(String(props.hundred || "").trim());
      if (hnm) {
        let lbl = `Hundred of ${hnm}`;
        lib.addEntity(specs, `AUSTRAL::AUS_SA_HUND_${String(i).padStart(3, "0")}`, 3, [
          { adm_level: 3, endonym: lbl, geom: g, name: lbl, source: src.aus_cadastral_counties, t_end: lib.ts(1946, 1, 1), t_start: lib.ts(1851, 1, 1) }
        ]);
      }
    }

    let sa2_feats = await lib.loadGeojsonFeatures(
      raw_dir,
      "abs_asgs2021_sa2.geojson",
      function (arg0_lat, arg1_lon) { return arg1_lon >= min_lon && arg0_lat >= -56.0; }
    );
    for (let i = 0; i < sa2_feats.length; i++) {
      let [props, g] = sa2_feats[i];
      let c = String(props.sa2_code_2021 || "").trim();
      let nm = String(props.sa2_name_2021 || "").trim();
      let low = nm.toLowerCase();
      if (!c || !nm || nm === "Christmas Island" || nm === "Cocos Islands" || low.includes("migratory") || low.includes("no usual")) continue;
      lib.addEntity(specs, `AUSTRAL::AUS_SA2_${c}`, 3, [
        { adm_level: 3, endonym: nm, geom: g, name: nm, source: src.aus_asgs_sa2, t_end: null, t_start: lib.ts(1991, 1, 1) }
      ]);
    }
  };

  /**
   * Builds New Zealand 1788-2026 ADM1, ADM2, and ADM3 entity specs.
   * @alias austral.aus_nzl.buildNewZealandSpecs
   *
   * @param {Object} arg0_meta
   * @param {string} arg1_raw_dir
   * @param {string} arg2_parsed_dir
   * @param {Array<Object>} arg3_specs
   *
   * @returns {Promise<void>}
   */
  let buildNewZealandSpecs = async function (arg0_meta, arg1_raw_dir, arg2_parsed_dir, arg3_specs) {
    //Convert from parameters
    let meta = arg0_meta;
    let parsed_dir = arg2_parsed_dir;
    let raw_dir = arg1_raw_dir;
    let specs = arg3_specs;

    //Declare local instance variables
    let src = meta.sources;
    let nzl_adm1 = await lib.loadGeojsonByProp(raw_dir, "geoboundaries_nzl_adm1.geojson", "shapeName");
    let nzl_adm2 = await lib.loadGeojsonByProp(raw_dir, "geoboundaries_nzl_adm2.geojson", "shapeName");
    let chatham_g = nzl_adm1["Chatham Islands Territory"] || nzl_adm2["Chatham Islands Territory"] || null;
    let nzl_main_parts = [];
    for (let [k, g] of Object.entries(nzl_adm1)) {
      if (!k.includes("Chatham")) nzl_main_parts.push(g);
    }
    let nzl_main_g = await lib.uGeoms(nzl_main_parts);

    let rohe_geoms = await lib.loadGeojsonByProp(parsed_dir, "traced_nz_maori_rohe_1800.geojson", "code");
    let rohe_map = meta.nzl_rohe_map;
    let rohe_entries = Object.entries(rohe_geoms).sort(function (a, b) { return a[0] < b[0] ? -1 : (a[0] > b[0] ? 1 : 0); });
    for (let i = 0; i < rohe_entries.length; i++) {
      let [code, g] = rohe_entries[i];
      let info = rohe_map[code] || { endonym: code, name: code };
      lib.addEntity(specs, `AUSTRAL::${code}`, 1, [
        { adm_level: 1, endonym: info.endonym, geom: g, name: info.name, source: src.nzl_maori_rohe_1800, t_end: lib.ts(1848, 1, 1), t_start: lib.ts(1788, 1, 26) }
      ], true, code.includes("MORIORI"));
    }

    let nu_g = await lib.clipGeom(nzl_main_g, lib.GeosFramework.makeBox(165.0, -39.78, 180.0, -33.0));
    let nm_g = await lib.uGeoms([
      await lib.clipGeom(nzl_main_g, lib.GeosFramework.makeBox(165.0, -48.0, 180.0, -39.78)),
      chatham_g
    ]);
    lib.addEntity(specs, "AUSTRAL::NZL_NEW_ULSTER", 1, [
      { adm_level: 1, endonym: "Province of New Ulster", geom: nu_g, name: "Province of New Ulster", source: src.nzl_ulster_munster, t_end: lib.ts(1853, 1, 17), t_start: lib.ts(1848, 1, 1) }
    ], true);
    lib.addEntity(specs, "AUSTRAL::NZL_NEW_MUNSTER", 1, [
      { adm_level: 1, endonym: "Province of New Munster", geom: nm_g, name: "Province of New Munster", source: src.nzl_ulster_munster, t_end: lib.ts(1853, 1, 17), t_start: lib.ts(1848, 1, 1) }
    ], true);

    let tr52 = await lib.loadGeojsonByProp(parsed_dir, "traced_nz_provinces_1852.geojson", "name");
    let tr61 = await lib.loadGeojsonByProp(parsed_dir, "traced_nz_provinces_1861.geojson", "name");
    let tr73 = await lib.loadGeojsonByProp(parsed_dir, "traced_nz_provinces_1873.geojson", "name");

    let ot73_g = tr73["Otago Province"];
    let sth61_g = tr61["Southland Province"];
    let ot_diff = await diffOrNull(ot73_g, sth61_g);
    let ot73_only = ot_diff;
    if (ot_diff && ot_diff.type === "MultiPolygon") {
      let ot_parts = [];
      for (let i = 0; i < ot_diff.coordinates.length; i++) {
        let p_g = { coordinates: ot_diff.coordinates[i], type: "Polygon" };
        if ((await lib.GeosFramework.area(p_g)) >= 0.004) ot_parts.push(p_g);
      }
      ot73_only = (await lib.uGeoms(ot_parts)) || ot_diff;
    }

    lib.addEntity(specs, "AUSTRAL::NZL_PROV_AUCKLAND", 1, [
      { adm_level: 1, endonym: "Auckland Province", geom: tr52["Auckland Province"], name: "Auckland Province", source: src.nzl_prov_1852, t_end: lib.ts(1876, 11, 1), t_start: lib.ts(1853, 1, 17) },
      { adm_level: 1, endonym: "Auckland Land District", geom: tr73["Auckland Province"], name: "Auckland Land District", source: src.nzl_land_districts_1876, t_end: lib.ts(1989, 11, 1), t_start: lib.ts(1876, 11, 1) }
    ], true);
    lib.addEntity(specs, "AUSTRAL::NZL_PROV_TARANAKI", 1, [
      { adm_level: 1, endonym: "New Plymouth Province", geom: tr52["New Plymouth Province"], name: "New Plymouth Province", source: src.nzl_prov_1852, t_end: lib.ts(1859, 1, 1), t_start: lib.ts(1853, 1, 17) },
      { adm_level: 1, endonym: "Taranaki Province", geom: tr61["Taranaki Province"], name: "Taranaki Province", source: src.nzl_prov_1861, t_end: lib.ts(1876, 11, 1), t_start: lib.ts(1859, 1, 1) },
      { adm_level: 1, endonym: "Taranaki Land District", geom: tr73["Taranaki Province"], name: "Taranaki Land District", source: src.nzl_land_districts_1876, t_end: lib.ts(1989, 11, 1), t_start: lib.ts(1876, 11, 1) }
    ], true);
    lib.addEntity(specs, "AUSTRAL::NZL_PROV_HAWKES_BAY", 1, [
      { adm_level: 1, endonym: "Hawke's Bay Province", geom: tr61["Hawke's Bay Province"], name: "Hawke's Bay Province", source: src.nzl_prov_1861, t_end: lib.ts(1876, 11, 1), t_start: lib.ts(1858, 11, 1) },
      { adm_level: 1, endonym: "Hawke's Bay Land District", geom: tr73["Hawke's Bay Province"], name: "Hawke's Bay Land District", source: src.nzl_land_districts_1876, t_end: lib.ts(1989, 11, 1), t_start: lib.ts(1876, 11, 1) }
    ], true);
    lib.addEntity(specs, "AUSTRAL::NZL_PROV_WELLINGTON", 1, [
      { adm_level: 1, endonym: "Wellington Province", geom: tr52["Wellington Province"], name: "Wellington Province", source: src.nzl_prov_1852, t_end: lib.ts(1858, 11, 1), t_start: lib.ts(1853, 1, 17) },
      { adm_level: 1, endonym: "Wellington Province", geom: tr61["Wellington Province"], name: "Wellington Province", source: src.nzl_prov_1861, t_end: lib.ts(1876, 11, 1), t_start: lib.ts(1858, 11, 1) },
      { adm_level: 1, endonym: "Wellington Land District", geom: tr73["Wellington Province"], name: "Wellington Land District", source: src.nzl_land_districts_1876, t_end: lib.ts(1989, 11, 1), t_start: lib.ts(1876, 11, 1) }
    ], true);
    lib.addEntity(specs, "AUSTRAL::NZL_PROV_NELSON", 1, [
      { adm_level: 1, endonym: "Nelson Province", geom: tr52["Nelson Province"], name: "Nelson Province", source: src.nzl_prov_1852, t_end: lib.ts(1859, 11, 1), t_start: lib.ts(1853, 1, 17) },
      { adm_level: 1, endonym: "Nelson Province", geom: tr61["Nelson Province"], name: "Nelson Province", source: src.nzl_prov_1861, t_end: lib.ts(1876, 11, 1), t_start: lib.ts(1859, 11, 1) },
      { adm_level: 1, endonym: "Nelson Land District", geom: tr73["Nelson Province"], name: "Nelson Land District", source: src.nzl_land_districts_1876, t_end: lib.ts(1989, 11, 1), t_start: lib.ts(1876, 11, 1) }
    ], true);
    lib.addEntity(specs, "AUSTRAL::NZL_PROV_MARLBOROUGH", 1, [
      { adm_level: 1, endonym: "Marlborough Province", geom: tr61["Marlborough Province"], name: "Marlborough Province", source: src.nzl_prov_1861, t_end: lib.ts(1876, 11, 1), t_start: lib.ts(1859, 11, 1) },
      { adm_level: 1, endonym: "Marlborough Land District", geom: tr73["Marlborough Province"], name: "Marlborough Land District", source: src.nzl_land_districts_1876, t_end: lib.ts(1989, 11, 1), t_start: lib.ts(1876, 11, 1) }
    ], true);
    lib.addEntity(specs, "AUSTRAL::NZL_PROV_CANTERBURY", 1, [
      { adm_level: 1, endonym: "Canterbury Province", geom: tr52["Canterbury Province"], name: "Canterbury Province", source: src.nzl_prov_1852, t_end: lib.ts(1868, 1, 1), t_start: lib.ts(1853, 1, 17) },
      { adm_level: 1, endonym: "Canterbury Province", geom: tr73["Canterbury Province"], name: "Canterbury Province", source: src.nzl_prov_1861, t_end: lib.ts(1876, 11, 1), t_start: lib.ts(1868, 1, 1) },
      { adm_level: 1, endonym: "Canterbury Land District", geom: tr73["Canterbury Province"], name: "Canterbury Land District", source: src.nzl_land_districts_1876, t_end: lib.ts(1989, 11, 1), t_start: lib.ts(1876, 11, 1) }
    ], true);
    lib.addEntity(specs, "AUSTRAL::NZL_PROV_WESTLAND", 1, [
      { adm_level: 1, endonym: "County of Westland", geom: tr73["Westland Province"], name: "County of Westland", source: src.nzl_prov_1861, t_end: lib.ts(1873, 12, 1), t_start: lib.ts(1868, 1, 1) },
      { adm_level: 1, endonym: "Westland Province", geom: tr73["Westland Province"], name: "Westland Province", source: src.nzl_prov_1861, t_end: lib.ts(1876, 11, 1), t_start: lib.ts(1873, 12, 1) },
      { adm_level: 1, endonym: "Westland Land District", geom: tr73["Westland Province"], name: "Westland Land District", source: src.nzl_land_districts_1876, t_end: lib.ts(1989, 11, 1), t_start: lib.ts(1876, 11, 1) }
    ], true);
    lib.addEntity(specs, "AUSTRAL::NZL_PROV_OTAGO", 1, [
      { adm_level: 1, endonym: "Otago Province", geom: tr52["Otago Province"], name: "Otago Province", source: src.nzl_prov_1852, t_end: lib.ts(1861, 4, 1), t_start: lib.ts(1853, 1, 17) },
      { adm_level: 1, endonym: "Otago Province", geom: tr61["Otago Province"], name: "Otago Province", source: src.nzl_prov_1861, t_end: lib.ts(1870, 10, 6), t_start: lib.ts(1861, 4, 1) },
      { adm_level: 1, endonym: "Otago Province", geom: tr73["Otago Province"], name: "Otago Province", source: src.nzl_prov_1861, t_end: lib.ts(1876, 11, 1), t_start: lib.ts(1870, 10, 6) },
      { adm_level: 1, endonym: "Otago Land District", geom: ot73_only, name: "Otago Land District", source: src.nzl_land_districts_1876, t_end: lib.ts(1989, 11, 1), t_start: lib.ts(1876, 11, 1) }
    ], true);
    lib.addEntity(specs, "AUSTRAL::NZL_PROV_SOUTHLAND", 1, [
      { adm_level: 1, endonym: "Southland Province", geom: sth61_g, name: "Southland Province", source: src.nzl_prov_1861, t_end: lib.ts(1870, 10, 6), t_start: lib.ts(1861, 4, 1) },
      { adm_level: 1, endonym: "Southland Land District", geom: sth61_g, name: "Southland Land District", source: src.nzl_land_districts_1876, t_end: lib.ts(1989, 11, 1), t_start: lib.ts(1876, 11, 1) }
    ], true);

    if (chatham_g) {
      lib.addEntity(specs, "AUSTRAL::NZL_CHATHAMS", 1, [
        { adm_level: 1, endonym: "Wharekauri / Chatham Islands", geom: chatham_g, name: "Chatham Islands", source: src.nzl_land_districts_1876, t_end: lib.ts(1989, 11, 1), t_start: lib.ts(1853, 1, 17) },
        { adm_level: 1, endonym: meta.nzl_adm1_endonyms["Chatham Islands Territory"], geom: chatham_g, name: "Chatham Islands Territory", source: src.nzl_adm1_modern, t_end: null, t_start: lib.ts(1989, 11, 1) }
      ], true, true);
    }

    let subant_g = await lib.loadGeojsonUnion(
      raw_dir,
      "tpk_tkm_nzl_iwi_rohe.geojson",
      function (arg0_lat, arg1_lon) { return arg0_lat < -48.0 && arg1_lon >= 165.0 && arg1_lon <= 180.0; }
    );
    if (subant_g) {
      lib.addEntity(specs, "AUSTRAL::NZL_SUBANTARCTIC", 1, [
        { adm_level: 1, endonym: "Motu Ihupuku (Auckland Islands)", geom: subant_g, name: "New Zealand Subantarctic Islands", source: src.nzl_outer_islands, t_end: null, t_start: lib.ts(1876, 1, 1) }
      ], true, true);
    }
    let kerm_g = await lib.loadGeojsonUnion(
      raw_dir,
      "tpk_tkm_nzl_iwi_rohe.geojson",
      function (arg0_lat, arg1_lon) { return arg0_lat > -33.5 && arg1_lon < -175.0; }
    );
    if (kerm_g) {
      lib.addEntity(specs, "AUSTRAL::NZL_KERMADEC", 1, [
        { adm_level: 1, endonym: "Rangitāhua (Kermadec Islands)", geom: kerm_g, name: "Kermadec Islands", source: src.nzl_outer_islands, t_end: null, t_start: lib.ts(1887, 8, 17) }
      ], true, true);
    }
    let outside_ta = nzl_adm2["Area Outside Territorial Authority"] || null;
    if (outside_ta) {
      lib.addEntity(specs, "AUSTRAL::NZL_TA_OUTSIDE", 2, [
        { adm_level: 2, endonym: "Tūhua / Offshore Islands", geom: outside_ta, name: "Offshore Islands Outside Territorial Authority", source: src.nzl_outer_islands, t_end: null, t_start: lib.ts(1989, 11, 1) }
      ], true);
    }

    let endo_map = meta.nzl_adm1_endonyms;
    let rc_entries = Object.entries(nzl_adm1).sort(function (a, b) { return a[0] < b[0] ? -1 : (a[0] > b[0] ? 1 : 0); });
    for (let i = 0; i < rc_entries.length; i++) {
      let [rnm, g] = rc_entries[i];
      if (rnm.includes("Chatham")) continue;
      lib.addEntity(specs, `AUSTRAL::NZL_RC_${String(i).padStart(2, "0")}`, 1, [
        { adm_level: 1, endonym: endo_map[rnm] || rnm, geom: g, name: rnm, source: src.nzl_adm1_modern, t_end: null, t_start: lib.ts(1989, 11, 1) }
      ], true);
    }

    let nz_wards = await lib.loadGeojsonByProp(raw_dir, "geoboundaries_nzl_adm3.geojson", "shapeName");
    let nz_hist_path = path.join(path.dirname(raw_dir), "..", "settlements", "sources", "enriched_nzl_colonial_historical.json");
    if (fs.existsSync(nz_hist_path)) {
      let nz_hist_obj = lib.loadJson(nz_hist_path);
      let nz_hist_rows = Object.values(nz_hist_obj.settlements || {});
      let nz_counties = [];
      for (let i = 0; i < nz_hist_rows.length; i++) {
        let r = nz_hist_rows[i];
        if ((r.historical_types || []).includes("rural_county") && r.coords) {
          nz_counties.push({ lat: Number(r.coords[0]), lon: Number(r.coords[1]), name: r.name });
        }
      }
      if (nz_counties.length > 0) {
        let cnty_geoms = {};
        let ward_feats = await lib.loadGeojsonFeatures(raw_dir, "geoboundaries_nzl_adm3.geojson");
        for (let i = 0; i < ward_feats.length; i++) {
          let [props, wg] = ward_feats[i];
          let wnm = String(props.shapeName || "");
          if (wnm.includes("Chatham")) continue;
          let parts = (wg.type === "MultiPolygon") ? wg.coordinates.map(function (c) { return { coordinates: c, type: "Polygon" }; }) : [wg];
          for (let x = 0; x < parts.length; x++) {
            let wp = parts[x];
            let rp = await lib.GeosFramework.representativePoint(wp);
            if (!rp) continue;
            let wp_bb = lib.GeosFramework.bounds(wp);
            let inside = [];
            for (let y = 0; y < nz_counties.length; y++) {
              let c = nz_counties[y];
              if (!pointInBbox(c.lon, c.lat, wp_bb)) continue;
              if (await lib.GeosFramework.contains(wp, { coordinates: [c.lon, c.lat], type: "Point" })) inside.push(c);
            }
            let best = null;
            if (inside.length > 0) {
              let best_d = Infinity;
              for (let y = 0; y < inside.length; y++) {
                let c = inside[y];
                let d2 = (c.lon - rp[0])**2 + (c.lat - rp[1])**2;
                if (d2 < best_d) { best_d = d2; best = c; }
              }
            } else {
              let best_d = Infinity;
              for (let y = 0; y < nz_counties.length; y++) {
                let c = nz_counties[y];
                let d2 = (c.lon - rp[0])**2 + (c.lat - rp[1])**2;
                if (d2 < best_d) { best_d = d2; best = c; }
              }
              if (!best || best_d > 2.0) continue;
            }
            if (!cnty_geoms[best.name]) cnty_geoms[best.name] = [];
            cnty_geoms[best.name].push(wp);
          }
        }
        let cnty_entries = Object.entries(cnty_geoms).sort(function (a, b) { return a[0] < b[0] ? -1 : (a[0] > b[0] ? 1 : 0); });
        for (let i = 0; i < cnty_entries.length; i++) {
          let [cnm, gs] = cnty_entries[i];
          let cg = await lib.uGeoms(gs);
          if (cg) {
            let lbl = `${cnm} County`;
            lib.addEntity(specs, `AUSTRAL::NZL_CNTY_${String(i).padStart(3, "0")}`, 2, [
              { adm_level: 2, endonym: lbl, geom: cg, name: lbl, source: src.nzl_historical_counties, t_end: lib.ts(1989, 11, 1), t_start: lib.ts(1876, 11, 1) }
            ], true);
          }
        }
      }
    }

    let name_fixes = meta.nzl_adm2_name_fixes;
    let endo_fixes = meta.nzl_adm2_endonym_fixes;
    let ta_entries = Object.entries(nzl_adm2).sort(function (a, b) { return a[0] < b[0] ? -1 : (a[0] > b[0] ? 1 : 0); });
    for (let i = 0; i < ta_entries.length; i++) {
      let [raw_nm, g] = ta_entries[i];
      if (raw_nm.includes("Area Outside")) continue;
      let clean_nm = name_fixes[raw_nm] || raw_nm;
      let endo_nm = endo_fixes[clean_nm] || clean_nm;
      let is_ak_board = clean_nm.includes("Local Board Area");
      let t0 = is_ak_board ? lib.ts(2010, 11, 1) : lib.ts(1989, 11, 1);
      lib.addEntity(specs, `AUSTRAL::NZL_TA_${String(i).padStart(3, "0")}`, 2, [
        { adm_level: 2, endonym: endo_nm, geom: g, name: clean_nm, source: src.nzl_adm2_modern, t_end: null, t_start: t0 }
      ], true, clean_nm.includes("Chatham"));
    }

    let ward_entries = Object.entries(nz_wards).sort(function (a, b) { return a[0] < b[0] ? -1 : (a[0] > b[0] ? 1 : 0); });
    for (let i = 0; i < ward_entries.length; i++) {
      let [wnm, wg] = ward_entries[i];
      lib.addEntity(specs, `AUSTRAL::NZL_WARD_${String(i).padStart(3, "0")}`, 3, [
        { adm_level: 3, endonym: wnm, geom: wg, name: wnm, source: src.nzl_adm3_wards, t_end: lib.ts(2013, 3, 5), t_start: lib.ts(1989, 11, 1) }
      ], true, wnm.includes("Chatham"));
    }

    let nz_sa2_feats = await lib.loadGeojsonFeatures(raw_dir, "statsnz_2023_census_sa2.geojson");
    for (let i = 0; i < nz_sa2_feats.length; i++) {
      let [props, g] = nz_sa2_feats[i];
      let code = String(props.SA22023_V1_00 || "").trim();
      let nm = String(props.SA22023_V1_00_NAME || "").trim();
      let low = nm.toLowerCase();
      if (!code || !nm || (props.LAND_AREA_SQ_KM || 0) <= 0 || low.includes("inland water") || low.includes("oceanic") || low.includes("inlet") || low.includes("outside")) {
        continue;
      }
      lib.addEntity(specs, `AUSTRAL::NZL_SA2_${code}`, 3, [
        { adm_level: 3, endonym: nm, geom: g, name: nm, source: src.nzl_statsnz_sa2, t_end: null, t_start: lib.ts(2013, 3, 5) }
      ], true, low.includes("chatham"));
    }
  };

  module.exports = {
    buildAustraliaSpecs: buildAustraliaSpecs,
    buildNewZealandSpecs: buildNewZealandSpecs,
    diffOrNull: diffOrNull
  };
}
