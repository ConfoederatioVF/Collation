//Import modules
let lib = require("../region_extractor_lib.js");

//Initialise functions
{
  let loadKiribatiGroups = async function (arg0_raw_dir) {
    //Convert from parameters
    let raw_dir = arg0_raw_dir;

    //Declare local instance variables
    let kir_all = await lib.loadGeojsonUnion(raw_dir, "geoboundaries_kir_adm1.geojson");

    //Return statement
    return {
      "Gilbert Islands": await lib.filterParts(kir_all, function (arg0_lat, arg1_lon) { return arg1_lon >= 168.0 && arg1_lon <= 180.0; }),
      "Line Islands": await lib.filterParts(kir_all, function (arg0_lat, arg1_lon) { return arg1_lon >= -163.0 && arg1_lon <= -149.0; }),
      "Phoenix Islands": await lib.filterParts(kir_all, function (arg0_lat, arg1_lon) { return arg1_lon >= -175.5 && arg1_lon <= -169.0; })
    };
  };

  /**
   * Builds FSM, Palau, Marshall Islands, CNMI, Guam, Kiribati, and Nauru specs.
   * @alias austral.micro_polynesia.buildMicronesiaSpecs
   *
   * @param {Object} arg0_meta
   * @param {string} arg1_raw_dir
   * @param {Object} arg2_defacto_idx
   * @param {Array<Object>} arg3_specs
   *
   * @returns {Promise<void>}
   */
  let buildMicronesiaSpecs = async function (arg0_meta, arg1_raw_dir, arg2_defacto_idx, arg3_specs) {
    //Convert from parameters
    let defacto_idx = arg2_defacto_idx;
    let meta = arg0_meta;
    let raw_dir = arg1_raw_dir;
    let specs = arg3_specs;

    //Declare local instance variables
    let src = meta.sources;

    let fsm_adm1 = await lib.loadGeojsonByProp(raw_dir, "geoboundaries_fsm_adm1.geojson", "shapeName");
    let fsm_adm2 = await lib.loadGeojsonByProp(raw_dir, "geoboundaries_fsm_adm2.geojson", "shapeName");

    let nan_madol_g = fsm_adm2.Madolenihmw || null;
    let pni_west_g = await lib.uGeoms(["Kitti", "Kolonia", "Nett", "Sokehs", "U"].map(function (arg0_k) { return fsm_adm2[arg0_k]; }));
    if (nan_madol_g) {
      lib.addEntity(specs, "AUSTRAL::FSM_PRE_NAN_MADOL", 1, [
        { adm_level: 1, endonym: "Nan Madol (Madolenihmw)", geom: nan_madol_g, name: "Nan Madol (Madolenihmw)", source: src.fsm_precolonial, t_end: lib.ts(1629, 1, 1), t_start: lib.ts(1101, 1, 1) },
        { adm_level: 1, endonym: "Madolenihmw", geom: nan_madol_g, name: "Madolenihmw Chiefdom (Pohnpei)", source: src.fsm_precolonial, t_end: lib.ts(1885, 1, 1), t_start: lib.ts(1629, 1, 1) }
      ], true, true);
    }
    if (pni_west_g) {
      lib.addEntity(specs, "AUSTRAL::FSM_PRE_POHNPEI_WEST", 1, [
        { adm_level: 1, endonym: "Kitti, Sokehs, Nett me U", geom: pni_west_g, name: "Western Pohnpei (Saudeleur Realm)", source: src.fsm_precolonial, t_end: lib.ts(1629, 1, 1), t_start: lib.ts(1101, 1, 1) },
        { adm_level: 1, endonym: "Kitti, Sokehs, Nett me U", geom: pni_west_g, name: "Western Pohnpei Chiefdoms", source: src.fsm_precolonial, t_end: lib.ts(1885, 1, 1), t_start: lib.ts(1629, 1, 1) }
      ], true, true);
    }

    let pni_kos_g = await lib.uGeoms([fsm_adm1.Pohnpei, fsm_adm1.Kosrae]);
    lib.addEntity(specs, "AUSTRAL::FSM_YAP", 1, [
      { adm_level: 1, endonym: "Wa'ab (Yap)", geom: fsm_adm1.Yap, name: "Yap State", source: src.fsm_adm1, t_end: null, t_start: lib.ts(1686, 1, 1) }
    ], true, true);
    lib.addEntity(specs, "AUSTRAL::FSM_CHUUK", 1, [
      { adm_level: 1, endonym: "Chuuk", geom: fsm_adm1.Chuuk, name: "Truk District", source: src.fsm_adm1, t_end: lib.ts(1986, 11, 3), t_start: lib.ts(1686, 1, 1) },
      { adm_level: 1, endonym: "Chuuk", geom: fsm_adm1.Chuuk, name: "Chuuk State", source: src.fsm_adm1, t_end: null, t_start: lib.ts(1986, 11, 3) }
    ], true, true);
    lib.addEntity(specs, "AUSTRAL::FSM_POHNPEI", 1, [
      { adm_level: 1, endonym: "Pohnpei", geom: pni_kos_g, name: "Ponape District", source: src.fsm_adm1, t_end: lib.ts(1977, 5, 10), t_start: lib.ts(1885, 1, 1) },
      { adm_level: 1, endonym: "Pohnpei", geom: fsm_adm1.Pohnpei, name: "Pohnpei State", source: src.fsm_adm1, t_end: null, t_start: lib.ts(1977, 5, 10) }
    ], true, true);
    lib.addEntity(specs, "AUSTRAL::FSM_KOSRAE", 1, [
      { adm_level: 1, endonym: "Kosrae", geom: fsm_adm1.Kosrae, name: "Kosrae State", source: src.fsm_adm1, t_end: null, t_start: lib.ts(1977, 5, 10) }
    ], true, true);

    let ts_fsm = lib.ts(1986, 11, 3);
    let fsm_fixes = meta.fsm_adm2_fixes;
    let fsm2_entries = Object.entries(fsm_adm2).sort(function (a, b) { return a[0] < b[0] ? -1 : (a[0] > b[0] ? 1 : 0); });
    for (let i = 0; i < fsm2_entries.length; i++) {
      let [raw_mnm, g] = fsm2_entries[i];
      let info = fsm_fixes[raw_mnm] || { endonym: raw_mnm, name: raw_mnm };
      let iv_fsm = { adm_level: 2, endonym: info.endonym, geom: g, name: info.name, source: src.fsm_adm2, t_end: null, t_start: ts_fsm };
      if (!(await lib.canLinkDefacto(defacto_idx, g, ts_fsm))) iv_fsm.state_id_override = 7622;
      lib.addEntity(specs, `AUSTRAL::FSM_MUN_${String(i).padStart(2, "0")}`, 2, [iv_fsm], true, true);
    }

    let plw_adm1 = await lib.loadGeojsonByProp(raw_dir, "geoboundaries_plw_adm1.geojson", "shapeName");
    let plw_south_set = new Set(["Koror", "Peleliu", "Angaur", "Sonsorol", "Hatohobei"]);
    let plw_n_list = [];
    let plw_s_list = [];
    for (let [k, g] of Object.entries(plw_adm1)) {
      if (plw_south_set.has(k)) plw_s_list.push(g);
      else plw_n_list.push(g);
    }
    let plw_north_g = await lib.uGeoms(plw_n_list);
    let plw_south_g = await lib.uGeoms(plw_s_list);
    if (plw_north_g) {
      lib.addEntity(specs, "AUSTRAL::PLW_PRE_BABELDAOB", 1, [
        { adm_level: 1, endonym: "Babeldaob", geom: plw_north_g, name: "Babeldaob and Northern Palau", source: src.plw_colonial, t_end: lib.ts(1981, 1, 1), t_start: lib.ts(1686, 1, 1) }
      ], true, true);
    }
    if (plw_south_g) {
      lib.addEntity(specs, "AUSTRAL::PLW_PRE_KOROR", 1, [
        { adm_level: 1, endonym: "Oreor me Beliliou", geom: plw_south_g, name: "Koror and Southern Palau", source: src.plw_colonial, t_end: lib.ts(1981, 1, 1), t_start: lib.ts(1686, 1, 1) }
      ], true, true);
    }

    let plw1_entries = Object.entries(plw_adm1).sort(function (a, b) { return a[0] < b[0] ? -1 : (a[0] > b[0] ? 1 : 0); });
    for (let i = 0; i < plw1_entries.length; i++) {
      let [snm, g] = plw1_entries[i];
      lib.addEntity(specs, `AUSTRAL::PLW_S_${String(i).padStart(2, "0")}`, 1, [
        { adm_level: 1, endonym: snm, geom: g, name: `${snm} State`, source: src.plw_adm1, t_end: null, t_start: lib.ts(1981, 1, 1) }
      ], true, true);
    }

    let plw_adm2 = await lib.loadGeojsonByProp(raw_dir, "geoboundaries_plw_adm2.geojson", "shapeName");
    let plw2_entries = Object.entries(plw_adm2).sort(function (a, b) { return a[0] < b[0] ? -1 : (a[0] > b[0] ? 1 : 0); });
    for (let i = 0; i < plw2_entries.length; i++) {
      let [hnm, g] = plw2_entries[i];
      lib.addEntity(specs, `AUSTRAL::PLW_HAM_${String(i).padStart(2, "0")}`, 2, [
        { adm_level: 2, endonym: hnm, geom: g, name: hnm, source: src.plw_adm2, t_end: null, t_start: lib.ts(1981, 1, 1) }
      ], true, true);
    }

    let mhl_adm1_raw = await lib.loadGeojsonByProp(raw_dir, "geoboundaries_mhl_adm1.geojson", "shapeName");
    let mhl_adm1 = {};
    for (let [k, g] of Object.entries(mhl_adm1_raw)) {
      if ((await lib.GeosFramework.area(g)) > 0.02) {
        let b = lib.GeosFramework.bounds(g);
        let c = await lib.GeosFramework.centroid(g);
        if (k === "Ailuk") {
          mhl_adm1[k] = await lib.repairGeom(await lib.GeosFramework.buffer({ coordinates: [b[2] - 0.012, c[1]], type: "Point" }, 0.005));
        } else if (k === "Lae") {
          mhl_adm1[k] = await lib.repairGeom(await lib.GeosFramework.buffer({ coordinates: [b[0] + 0.012, c[1]], type: "Point" }, 0.005));
        } else {
          mhl_adm1[k] = await lib.repairGeom(await lib.GeosFramework.buffer({ coordinates: [c[0], c[1]], type: "Point" }, 0.004));
        }
      } else {
        mhl_adm1[k] = g;
      }
    }

    let ratak_set = new Set(meta.mhl_ratak_atolls);
    let ratak_list = [];
    let ralik_list = [];
    for (let [k, g] of Object.entries(mhl_adm1)) {
      if (ratak_set.has(k)) ratak_list.push(g);
      else ralik_list.push(g);
    }
    let ratak_g = await lib.uGeoms(ratak_list);
    let ralik_g = await lib.uGeoms(ralik_list);
    lib.addEntity(specs, "AUSTRAL::MHL_RALIK", 1, [
      { adm_level: 1, endonym: "Rālik", geom: ralik_g, name: "Ralik Chain", source: src.mhl_adm1, t_end: null, t_start: lib.ts(1686, 1, 1) }
    ], true, true);
    lib.addEntity(specs, "AUSTRAL::MHL_RATAK", 1, [
      { adm_level: 1, endonym: "Ratak", geom: ratak_g, name: "Ratak Chain", source: src.mhl_adm1, t_end: null, t_start: lib.ts(1686, 1, 1) }
    ], true, true);

    let ts_mhl = lib.ts(1979, 5, 1);
    let mhl_entries = Object.entries(mhl_adm1).sort(function (a, b) { return a[0] < b[0] ? -1 : (a[0] > b[0] ? 1 : 0); });
    for (let i = 0; i < mhl_entries.length; i++) {
      let [anm, g] = mhl_entries[i];
      let ivs_mhl;
      if (await lib.canLinkDefacto(defacto_idx, g, ts_mhl)) {
        ivs_mhl = [{ adm_level: 2, endonym: anm, geom: g, name: `${anm} Atoll`, source: src.mhl_adm2, t_end: null, t_start: ts_mhl }];
      } else {
        ivs_mhl = [
          { adm_level: 2, endonym: anm, geom: g, name: `${anm} Atoll`, source: src.mhl_adm2, state_id_override: 7334, t_end: lib.ts(1986, 10, 21), t_start: ts_mhl },
          { adm_level: 2, endonym: anm, geom: g, name: `${anm} Atoll`, source: src.mhl_adm2, state_id_override: 7621, t_end: null, t_start: lib.ts(1986, 10, 21) }
        ];
      }
      lib.addEntity(specs, `AUSTRAL::MHL_ATOLL_${String(i).padStart(2, "0")}`, 2, ivs_mhl, true, true);
    }

    let mnp_adm1 = await lib.loadGeojsonByProp(
      raw_dir,
      "gadm41_mnp_adm1.geojson",
      "NAME_1",
      function (arg0_lat) { return arg0_lat <= 21.0; }
    );
    let mnp_gadm_fixes = meta.mnp_gadm_fixes;
    let mnp_endos = meta.mnp_adm1_endonyms;
    let mnp_entries = Object.entries(mnp_adm1).sort(function (a, b) { return a[0] < b[0] ? -1 : (a[0] > b[0] ? 1 : 0); });
    for (let i = 0; i < mnp_entries.length; i++) {
      let [raw_mnm, g] = mnp_entries[i];
      let mnm = mnp_gadm_fixes[raw_mnm] || raw_mnm;
      lib.addEntity(specs, `AUSTRAL::MNP_M_${String(i).padStart(2, "0")}`, 1, [
        { adm_level: 1, endonym: mnp_endos[mnm] || mnm, geom: g, name: `${mnm} Municipality`, source: src.mnp_adm1, t_end: null, t_start: lib.ts(1668, 6, 15) }
      ], true, true);
    }

    let gum_adm1 = await lib.loadGeojsonByProp(raw_dir, "gadm41_gum_adm1.geojson", "NAME_1");
    let gum_fixes = meta.gum_adm1_fixes;
    let gum_entries = Object.entries(gum_adm1).sort(function (a, b) { return a[0] < b[0] ? -1 : (a[0] > b[0] ? 1 : 0); });
    for (let i = 0; i < gum_entries.length; i++) {
      let [raw_nm, g] = gum_entries[i];
      let info = gum_fixes[raw_nm] || { endonym: raw_nm, name: raw_nm };
      lib.addEntity(specs, `AUSTRAL::GUM_M_${String(i).padStart(2, "0")}`, 1, [
        { adm_level: 1, endonym: info.endonym, geom: g, name: info.name, source: src.gum_adm1, t_end: null, t_start: lib.ts(1668, 6, 15) }
      ], true, true);
    }

    let kir_groups = await loadKiribatiGroups(raw_dir);
    let kir_endo = {
      "Gilbert Islands": "Tungaru (Gilbert Islands)",
      "Line Islands": "Line Islands",
      "Phoenix Islands": "Rawaki (Phoenix Islands)"
    };
    let kir_entries = Object.entries(kir_groups).sort(function (a, b) { return a[0] < b[0] ? -1 : (a[0] > b[0] ? 1 : 0); });
    for (let i = 0; i < kir_entries.length; i++) {
      let [gnm, g] = kir_entries[i];
      if (!g) continue;
      lib.addEntity(specs, `AUSTRAL::KIR_G_${String(i).padStart(2, "0")}`, 1, [
        { adm_level: 1, endonym: kir_endo[gnm] || gnm, geom: g, name: gnm, source: src.kir_adm1, t_end: null, t_start: lib.ts(1892, 5, 27) }
      ], true, true);
    }

    let kir_adm2 = await lib.loadGeojsonByProp(raw_dir, "geoboundaries_kir_adm2.geojson", "shapeName");
    let kir2_entries = Object.entries(kir_adm2).sort(function (a, b) { return a[0] < b[0] ? -1 : (a[0] > b[0] ? 1 : 0); });
    for (let i = 0; i < kir2_entries.length; i++) {
      let [icnm, g] = kir2_entries[i];
      lib.addEntity(specs, `AUSTRAL::KIR_IC_${String(i).padStart(2, "0")}`, 2, [
        { adm_level: 2, endonym: icnm, geom: g, name: `${icnm} Island Council`, source: src.kir_adm2, t_end: null, t_start: lib.ts(1979, 7, 12) }
      ], true, true);
    }

    let nru_adm1 = await lib.loadGeojsonByProp(raw_dir, "geoboundaries_nru_adm1.geojson", "shapeName");
    let nru_entries = Object.entries(nru_adm1).sort(function (a, b) { return a[0] < b[0] ? -1 : (a[0] > b[0] ? 1 : 0); });
    for (let i = 0; i < nru_entries.length; i++) {
      let [dnm, g] = nru_entries[i];
      lib.addEntity(specs, `AUSTRAL::NRU_D_${String(i).padStart(2, "0")}`, 1, [
        { adm_level: 1, endonym: dnm, geom: g, name: `${dnm} District`, source: src.nru_adm1, t_end: null, t_start: lib.ts(1888, 4, 16) }
      ], true, true);
    }
  };

  /**
   * Builds Tonga, Samoa, French Polynesia, Cook Islands, Niue, Tokelau, Tuvalu, WLF, and Rapa Nui specs.
   * @alias austral.micro_polynesia.buildPolynesiaSpecs
   *
   * @param {Object} arg0_meta
   * @param {string} arg1_raw_dir
   * @param {Object} arg2_defacto_idx
   * @param {Array<Object>} arg3_specs
   *
   * @returns {Promise<void>}
   */
  let buildPolynesiaSpecs = async function (arg0_meta, arg1_raw_dir, arg2_defacto_idx, arg3_specs) {
    //Convert from parameters
    let defacto_idx = arg2_defacto_idx;
    let meta = arg0_meta;
    let raw_dir = arg1_raw_dir;
    let specs = arg3_specs;

    //Declare local instance variables
    let src = meta.sources;

    let ton_adm1 = await lib.loadGeojsonByProp(raw_dir, "geoboundaries_ton_adm1.geojson", "shapeName");
    let ton_adm2 = await lib.loadGeojsonByProp(raw_dir, "geoboundaries_ton_adm2.geojson", "shapeName");
    let ton_main = ["Tongatapu", "'Eua", "Ha'apai"];
    for (let i = 0; i < ton_main.length; i++) {
      let dnm = ton_main[i];
      let g = ton_adm1[dnm];
      if (!g) continue;
      let nm_pre = `${dnm} Chiefdom`;
      let nm_mod = `${dnm} Division`;
      lib.addEntity(specs, `AUSTRAL::TON_${dnm.toUpperCase().replace(/'/g, "")}`, 1, [
        { adm_level: 1, endonym: dnm, geom: g, name: nm_pre, source: src.ton_precolonial, t_end: lib.ts(1956, 1, 1), t_start: lib.ts(1000, 1, 1) },
        { adm_level: 1, endonym: dnm, geom: g, name: nm_mod, source: src.ton_adm1, t_end: lib.ts(1970, 6, 4), t_start: lib.ts(1956, 1, 1) },
        { adm_level: 1, endonym: dnm, geom: g, name: nm_mod, source: src.ton_adm1, t_end: null, t_start: lib.ts(1970, 6, 4) }
      ], true, true);
    }

    let ton_outer = [["Vava'u", 1000, "Vava'u"], ["Niuas", 1200, "Ongo Niua"]];
    for (let i = 0; i < ton_outer.length; i++) {
      let [dnm, y0, endo] = ton_outer[i];
      let g = ton_adm1[dnm];
      if (!g) continue;
      lib.addEntity(specs, `AUSTRAL::TON_${dnm.toUpperCase()}`, 1, [
        { adm_level: 1, endonym: endo, geom: g, name: `${dnm} Chiefdom`, source: src.ton_precolonial, t_end: lib.ts(1601, 1, 1), t_start: lib.ts(y0, 1, 1) },
        { adm_level: 1, endonym: endo, geom: g, name: `${dnm} Chiefdom`, source: src.ton_precolonial, state_id_override: 2195, t_end: lib.ts(1900, 5, 18), t_start: lib.ts(1601, 1, 1) },
        { adm_level: 1, endonym: endo, geom: g, name: `${dnm} Governorship`, source: src.ton_precolonial, state_id_override: 6633, t_end: lib.ts(1953, 1, 1), t_start: lib.ts(1900, 5, 18) },
        { adm_level: 1, endonym: endo, geom: g, name: `${dnm} Governorship`, source: src.ton_adm1, state_id_override: 7378, t_end: lib.ts(1956, 1, 1), t_start: lib.ts(1953, 1, 1) },
        { adm_level: 1, endonym: endo, geom: g, name: `${dnm} Division`, source: src.ton_adm1, state_id_override: 7378, t_end: lib.ts(1970, 6, 4), t_start: lib.ts(1956, 1, 1) },
        { adm_level: 1, endonym: endo, geom: g, name: `${dnm} Division`, source: src.ton_adm1, state_id_override: 2195, t_end: null, t_start: lib.ts(1970, 6, 4) }
      ], true, true);
    }

    let ts_ton = lib.ts(1956, 1, 1);
    let ton_fixes = meta.ton_adm2_fixes;
    let ton2_entries = Object.entries(ton_adm2).sort(function (a, b) { return a[0] < b[0] ? -1 : (a[0] > b[0] ? 1 : 0); });
    for (let i = 0; i < ton2_entries.length; i++) {
      let [raw_dnm, g] = ton2_entries[i];
      let clean_d = raw_dnm.replace(/`/g, "'");
      let info = ton_fixes[raw_dnm] || { endonym: clean_d, name: `${clean_d} District` };
      let iv1 = { adm_level: 2, endonym: info.endonym, geom: g, name: info.name, source: src.ton_adm2, t_end: lib.ts(1970, 6, 4), t_start: ts_ton };
      let iv2 = { adm_level: 2, endonym: info.endonym, geom: g, name: info.name, source: src.ton_adm2, t_end: null, t_start: lib.ts(1970, 6, 4) };
      if (!(await lib.canLinkDefacto(defacto_idx, g, ts_ton))) {
        iv1.state_id_override = 7378;
        iv2.state_id_override = 2195;
      }
      lib.addEntity(specs, `AUSTRAL::TON_DIST_${String(i).padStart(2, "0")}`, 2, [iv1, iv2], true, true);
    }

    let max_wsm_lon = Number(meta.samoa_max_lon);
    let wsm_pred = function (arg0_lat, arg1_lon) { return arg1_lon <= max_wsm_lon; };
    let wsm_adm1 = await lib.loadGeojsonByProp(raw_dir, "geoboundaries_wsm_adm1.geojson", "shapeName", wsm_pred);
    let wsm_adm2_raw = await lib.loadGeojsonByProp(raw_dir, "geoboundaries_wsm_adm2.geojson", "shapeName", wsm_pred);
    let wsm_adm2 = {};
    for (let [raw_fnm, g] of Object.entries(wsm_adm2_raw)) {
      let base_fnm = raw_fnm.replace(" (PART)", "").trim();
      wsm_adm2[base_fnm] = wsm_adm2[base_fnm] ? await lib.uGeoms([wsm_adm2[base_fnm], g]) : g;
    }
    let wsm_fixes = meta.wsm_adm1_fixes;
    let wsm_adm2_fixes = meta.wsm_adm2_fixes;

    let savaii_toks = ["fa'asalele", "gaga'emauga", "gaga'ifomauga", "palauli", "satupa", "vaisigano"];
    let savaii_parts = [];
    for (let [k, g] of Object.entries(wsm_adm1)) {
      let low = k.toLowerCase();
      if (savaii_toks.some(function (arg0_t) { return low.includes(arg0_t); })) savaii_parts.push(g);
    }
    let savaii_g = await lib.uGeoms(savaii_parts);
    let atua_g = await lib.uGeoms([wsm_adm1.Atua, wsm_adm1["Va'a-o-Fonoti"]]);
    let aana_g = await lib.uGeoms([wsm_adm1["A'ana"], wsm_adm1["Aiga-i-le-Tai"]]);
    let tuam_g = wsm_adm1.Tuamasaga || null;

    let wsm_pre = [
      ["WSM_PRE_ATUA", "Atua Itumalo", "Atua", atua_g],
      ["WSM_PRE_TUAM", "Tuamasaga Itumalo", "Tuamasaga", tuam_g],
      ["WSM_PRE_AANA", "A'ana and Aiga-i-le-Tai Itumalo", "ʻĀʻana ma ʻĀiga-i-le-Tai", aana_g],
      ["WSM_PRE_SAVA", "Savai'i (Pule Confederacy)", "Savaiʻi", savaii_g]
    ];
    for (let i = 0; i < wsm_pre.length; i++) {
      let [code, nm, endo, g] = wsm_pre[i];
      if (g) {
        lib.addEntity(specs, `AUSTRAL::${code}`, 1, [
          { adm_level: 1, endonym: endo, geom: g, name: nm, source: src.wsm_precolonial, t_end: lib.ts(1900, 2, 16), t_start: lib.ts(1251, 1, 1) }
        ], true, true);
      }
    }

    let wsm1_entries = Object.entries(wsm_adm1).sort(function (a, b) { return a[0] < b[0] ? -1 : (a[0] > b[0] ? 1 : 0); });
    for (let i = 0; i < wsm1_entries.length; i++) {
      let [raw_nm, g] = wsm1_entries[i];
      let info = wsm_fixes[raw_nm] || { endonym: raw_nm, name: `${raw_nm} District` };
      lib.addEntity(specs, `AUSTRAL::WSM_DIST_${String(i).padStart(2, "0")}`, 1, [
        { adm_level: 1, endonym: info.endonym, geom: g, name: info.name, source: src.wsm_adm1, t_end: null, t_start: lib.ts(1900, 2, 16) }
      ], true, true);
    }

    let wsm2_entries = Object.entries(wsm_adm2).sort(function (a, b) { return a[0] < b[0] ? -1 : (a[0] > b[0] ? 1 : 0); });
    for (let i = 0; i < wsm2_entries.length; i++) {
      let [raw_fnm, g] = wsm2_entries[i];
      let info = wsm_adm2_fixes[raw_fnm] || { endonym: raw_fnm, name: raw_fnm };
      lib.addEntity(specs, `AUSTRAL::WSM_FAIPULE_${String(i).padStart(2, "0")}`, 2, [
        { adm_level: 2, endonym: info.endonym, geom: g, name: info.name, source: src.wsm_adm2, t_end: null, t_start: lib.ts(1962, 1, 1) }
      ], true, true);
    }

    let pyf_adm1 = await lib.loadGeojsonByProp(raw_dir, "gadm41_pyf_adm1.geojson", "NAME_1");
    let pyf_map = meta.pyf_adm1_map;
    let idv = pyf_adm1["ÎlesduVent"] || null;
    let pyf_pre = [
      ["PYF_PRE_TAHN", "Tahiti Nui (Porionu'u and Aharoa)", "Tahiti Nui", await lib.clipGeom(idv, lib.GeosFramework.makeBox(-149.70, -17.64, -149.00, -17.30))],
      ["PYF_PRE_TEVA", "Tahiti Teva and Taiarapu", "Teva i Uta e Teva i Tai", await lib.clipGeom(idv, lib.GeosFramework.makeBox(-149.70, -18.10, -148.90, -17.64))],
      ["PYF_PRE_MOOR", "Mo'orea (Aimeo)", "Mo'orea", await lib.clipGeom(idv, lib.GeosFramework.makeBox(-150.20, -17.80, -149.70, -17.30))]
    ];
    for (let i = 0; i < pyf_pre.length; i++) {
      let [code, nm, endo, g] = pyf_pre[i];
      if (g) {
        lib.addEntity(specs, `AUSTRAL::${code}`, 1, [
          { adm_level: 1, endonym: endo, geom: g, name: nm, source: src.pyf_precolonial, t_end: lib.ts(1880, 6, 29), t_start: lib.ts(1791, 1, 1) }
        ], true, true);
      }
    }

    let pyf1_entries = Object.entries(pyf_adm1).sort(function (a, b) { return a[0] < b[0] ? -1 : (a[0] > b[0] ? 1 : 0); });
    for (let i = 0; i < pyf1_entries.length; i++) {
      let [raw_nm, g] = pyf1_entries[i];
      let info = pyf_map[raw_nm] || { endonym: raw_nm, name: raw_nm };
      let t0 = (raw_nm === "ÎlesduVent" || raw_nm === "ÎlesSous-le-Vent" || raw_nm === "ÎlesMarquises") ? lib.ts(1903, 1, 1) : lib.ts(1946, 10, 27);
      lib.addEntity(specs, `AUSTRAL::PYF_SUB_${String(i).padStart(2, "0")}`, 1, [
        { adm_level: 1, endonym: info.endonym, geom: g, name: info.name, source: src.pyf_adm1, t_end: null, t_start: t0 }
      ], true, true);
    }

    let pyf_adm2 = await lib.loadGeojsonByProp(raw_dir, "tefenua_pyf_communes_adm2.geojson", "Commune");
    let pyf2_entries = Object.entries(pyf_adm2).sort(function (a, b) { return a[0] < b[0] ? -1 : (a[0] > b[0] ? 1 : 0); });
    for (let i = 0; i < pyf2_entries.length; i++) {
      let [cnm, g] = pyf2_entries[i];
      lib.addEntity(specs, `AUSTRAL::PYF_COM_${String(i).padStart(2, "0")}`, 2, [
        { adm_level: 2, endonym: `Commune de ${cnm}`, geom: g, name: cnm, source: src.pyf_adm2, t_end: null, t_start: lib.ts(1972, 1, 1) }
      ], true, true);
    }

    let pyf_adm3 = await lib.loadGeojsonByProp(raw_dir, "tefenua_pyf_communes_associees_adm3.geojson", "Comas");
    let pyf3_entries = Object.entries(pyf_adm3).sort(function (a, b) { return a[0] < b[0] ? -1 : (a[0] > b[0] ? 1 : 0); });
    for (let i = 0; i < pyf3_entries.length; i++) {
      let [anm, g] = pyf3_entries[i];
      lib.addEntity(specs, `AUSTRAL::PYF_COMAS_${String(i).padStart(3, "0")}`, 3, [
        { adm_level: 3, endonym: anm, geom: g, name: anm, source: src.pyf_adm3, t_end: null, t_start: lib.ts(1972, 1, 1) }
      ], true, true);
    }

    let cok_adm1 = await lib.loadGeojsonByProp(raw_dir, "gadm41_cok_adm1.geojson", "NAME_1");
    let cok_full = await lib.uGeoms(Object.values(cok_adm1));
    if (cok_full) {
      lib.addEntity(specs, "AUSTRAL::COK_TERR", 1, [
        { adm_level: 1, endonym: "Kūki 'Airani", geom: cok_full, name: "Cook Islands", source: src.cok_adm1, t_end: null, t_start: lib.ts(1901, 6, 11) }
      ], true, true);
    }

    let cok_fixes = meta.cok_adm1_fixes;
    let ts_cok = lib.ts(1901, 6, 11);
    let cok_entries = Object.entries(cok_adm1).sort(function (a, b) { return a[0] < b[0] ? -1 : (a[0] > b[0] ? 1 : 0); });
    for (let i = 0; i < cok_entries.length; i++) {
      let [raw_nm, g] = cok_entries[i];
      let clean_nm = cok_fixes[raw_nm] || raw_nm;
      let ivs_cok;
      if (await lib.canLinkDefacto(defacto_idx, g, ts_cok)) {
        ivs_cok = [{ adm_level: 2, endonym: clean_nm, geom: g, name: `${clean_nm} Island Council`, source: src.cok_adm1, t_end: null, t_start: ts_cok }];
      } else {
        ivs_cok = [
          { adm_level: 2, endonym: clean_nm, geom: g, name: `${clean_nm} Island Council`, source: src.cok_adm1, state_id_override: 6809, t_end: lib.ts(1902, 1, 1), t_start: ts_cok },
          { adm_level: 2, endonym: clean_nm, geom: g, name: `${clean_nm} Island Council`, source: src.cok_adm1, state_id_override: 6277, t_end: lib.ts(1907, 9, 26), t_start: lib.ts(1902, 1, 1) },
          { adm_level: 2, endonym: clean_nm, geom: g, name: `${clean_nm} Island Council`, source: src.cok_adm1, state_id_override: 6913, t_end: lib.ts(1947, 11, 25), t_start: lib.ts(1907, 9, 26) },
          { adm_level: 2, endonym: clean_nm, geom: g, name: `${clean_nm} Island Council`, source: src.cok_adm1, state_id_override: 7340, t_end: null, t_start: lib.ts(1947, 11, 25) }
        ];
      }
      lib.addEntity(specs, `AUSTRAL::COK_ISL_${String(i).padStart(2, "0")}`, 2, ivs_cok, true, true);
    }

    let niu_adm1 = await lib.loadGeojsonByProp(raw_dir, "geoboundaries_niu_adm1.geojson", "shapeName");
    let niu_entries = Object.entries(niu_adm1).sort(function (a, b) { return a[0] < b[0] ? -1 : (a[0] > b[0] ? 1 : 0); });
    for (let i = 0; i < niu_entries.length; i++) {
      let [vnm, g] = niu_entries[i];
      lib.addEntity(specs, `AUSTRAL::NIU_V_${String(i).padStart(2, "0")}`, 1, [
        { adm_level: 1, endonym: vnm, geom: g, name: vnm, source: src.niu_adm1, t_end: null, t_start: lib.ts(1900, 4, 20) }
      ], true, true);
    }

    let tkl_adm1 = await lib.loadGeojsonByProp(raw_dir, "gadm41_tkl_adm1.geojson", "NAME_1");
    let tkl_fixes = meta.tkl_adm1_fixes;
    let tkl_entries = Object.entries(tkl_adm1).sort(function (a, b) { return a[0] < b[0] ? -1 : (a[0] > b[0] ? 1 : 0); });
    for (let i = 0; i < tkl_entries.length; i++) {
      let [raw_nm, g] = tkl_entries[i];
      let clean_nm = tkl_fixes[raw_nm] || raw_nm;
      lib.addEntity(specs, `AUSTRAL::TKL_A_${String(i).padStart(2, "0")}`, 1, [
        { adm_level: 1, endonym: clean_nm, geom: g, name: `${clean_nm} Atoll`, source: src.tkl_adm1, t_end: null, t_start: lib.ts(1889, 6, 20) }
      ], true, true);
    }

    let tuv_adm1 = await lib.loadGeojsonByProp(raw_dir, "geoboundaries_tuv_adm1.geojson", "shapeName");
    let tuv1_entries = Object.entries(tuv_adm1).sort(function (a, b) { return a[0] < b[0] ? -1 : (a[0] > b[0] ? 1 : 0); });
    for (let i = 0; i < tuv1_entries.length; i++) {
      let [inm, g] = tuv1_entries[i];
      lib.addEntity(specs, `AUSTRAL::TUV_I_${String(i).padStart(2, "0")}`, 1, [
        { adm_level: 1, endonym: inm, geom: g, name: inm, source: src.tuv_adm1, t_end: lib.ts(1976, 1, 1), t_start: lib.ts(1892, 10, 9) },
        { adm_level: 1, endonym: inm, geom: g, name: inm, source: src.tuv_adm1, t_end: lib.ts(1978, 10, 1), t_start: lib.ts(1976, 1, 1) },
        { adm_level: 1, endonym: inm, geom: g, name: inm, source: src.tuv_adm1, t_end: null, t_start: lib.ts(1978, 10, 1) }
      ], true, true);
    }

    let tuv_adm2 = await lib.loadGeojsonByProp(raw_dir, "geoboundaries_tuv_adm2.geojson", "shapeName");
    let tuv2_entries = Object.entries(tuv_adm2).sort(function (a, b) { return a[0] < b[0] ? -1 : (a[0] > b[0] ? 1 : 0); });
    for (let i = 0; i < tuv2_entries.length; i++) {
      let [vnm, g] = tuv2_entries[i];
      lib.addEntity(specs, `AUSTRAL::TUV_VIL_${String(i).padStart(2, "0")}`, 2, [
        { adm_level: 2, endonym: vnm, geom: g, name: vnm, source: src.tuv_adm2, t_end: null, t_start: lib.ts(1978, 10, 1) }
      ], true, true);
    }

    let wlf_adm1 = await lib.loadGeojsonByProp(raw_dir, "gadm41_wlf_adm1.geojson", "NAME_1");
    let wlf_fixes = meta.wlf_adm1_fixes;
    let wlf_entries = Object.entries(wlf_adm1).sort(function (a, b) { return a[0] < b[0] ? -1 : (a[0] > b[0] ? 1 : 0); });
    for (let i = 0; i < wlf_entries.length; i++) {
      let [raw_nm, g] = wlf_entries[i];
      let info = wlf_fixes[raw_nm] || { endonym: raw_nm, name: raw_nm };
      lib.addEntity(specs, `AUSTRAL::WLF_K_${String(i).padStart(2, "0")}`, 1, [
        { adm_level: 1, endonym: info.endonym, geom: g, name: info.name, source: src.wlf_adm1, t_end: null, t_start: lib.ts(1888, 3, 5) }
      ], true, true);
    }

    let rpn_g = await lib.loadGeojsonUnion(raw_dir, "geoboundaries_chl_rapanui_adm2.geojson");
    if (rpn_g) {
      lib.addEntity(specs, "AUSTRAL::RPN_PROVINCE", 2, [
        { adm_level: 2, endonym: "Provincia de Isla de Pascua (Rapa Nui)", geom: rpn_g, name: "Easter Island Province", source: src.rapanui_adm2, t_end: null, t_start: lib.ts(1888, 9, 9) }
      ], true, true);
    }
    let rpn_g3 = await lib.loadGeojsonUnion(raw_dir, "geoboundaries_chl_rapanui_adm3.geojson");
    if (rpn_g3) {
      lib.addEntity(specs, "AUSTRAL::RPN_COMUNA", 3, [
        { adm_level: 3, endonym: "Comuna de Isla de Pascua (Rapa Nui)", geom: rpn_g3, name: "Isla de Pascua Commune", source: src.rapanui_adm2, t_end: null, t_start: lib.ts(1966, 3, 1) }
      ], true, true);
    }
  };

  module.exports = {
    buildMicronesiaSpecs: buildMicronesiaSpecs,
    buildPolynesiaSpecs: buildPolynesiaSpecs
  };
}
