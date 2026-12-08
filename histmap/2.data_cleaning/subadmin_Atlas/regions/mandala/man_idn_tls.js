"use strict";

/**
 * MANDALA extractors for Indonesia and Timor-Leste.
 * @module mandala/man_idn_tls
 */

let path = require("node:path");
let lib = require("../region_extractor_lib");
let mc = require("./man_common");

let END_TS = mc.END_TS;
let GeosFramework = lib.GeosFramework;
let addEntity = mc.addEntity;
let loadTracedPlate = mc.loadTracedPlate;
let normKey = mc.normKey;
let safeDiff = mc.safeDiff;
let safeInter = mc.safeInter;
let simp = mc.simp;
let ts = mc.ts;
let uGeoms = mc.uGeoms;


/**
 * Builds Pre-Majapahit, Majapahit, Mataram, Giyanti, Outer Nusantara, Raffles, DEI Volkstelling 1930, Modern IDN, and Timor-Leste specs.
 * @alias mandala.man_idn_tls.buildIndonesiaTimorSpecs
 * @param {Object} arg0_meta
 * @param {Object} arg1_mg
 * @param {Array<Object>} arg2_ohm
 * @param {Array<Object>} arg3_specs
 * @returns {Promise<void>}
 */
async function buildIndonesiaTimorSpecs (arg0_meta, arg1_mg, arg2_ohm, arg3_specs) {
  let meta = arg0_meta;
  let mg = arg1_mg;
  let specs = arg3_specs;
  let src = meta.sources;
  let tables = mc.getMandalaTables();

  let excl_idn = new Set([
    4364, 7720, 7728, 7464, 7480, 7404, 6079, 6154, 6767, 7615, 6764, 6773, 7322, 7324, 7323,
    6891, 7210, 4374, 6853
  ]);
  let addExcl = (arg0_extra) => new Set(Array.from(excl_idn).concat(arg0_extra));

  //1. Pre-Majapahit Java & Sunda, Majapahit Empire (1293-1527), Post-Majapahit
  let p_maj = await loadTracedPlate("majapahit_admin_java");
  let sunda_g = p_maj["Kingdom of Sunda"];
  if (sunda_g) {
    let sbox = GeosFramework.makeBox(104.5, -9.0, 107.75, -5.0);
    let sunda_w = await safeInter(sunda_g, sbox);
    let sunda_e = await safeDiff(sunda_g, sbox);
    let excl_sunda = addExcl([4622, 5626]);
    let s_defs = [
      ["SUNDA_WEST", sunda_w, "Pajajaran (West Sunda)", "Pakuan Pajajaran (Sunda Kulon)"],
      ["SUNDA_EAST", sunda_e, "Galuh and Cirebon (East Sunda)", "Karajaan Galuh jeung Cirebon"]
    ];
    for (let i = 0; i < s_defs.length; i++) {
      let [key, sg, nm, endo] = s_defs[i];
      if (sg) {
        addEntity(specs, `MANDALA::IDN_PRE_${key}`, 1, [{
          t_start: ts(932, 1, 1), t_end: ts(1587, 1, 1), geom: sg, name: nm, endonym: endo, adm_level: 1, source: src.majapahit_1365
        }], false, false, null, excl_sunda);
      }
    }
  }

  let pre_java_groups = [
    ["Kalingga–Mataram (Central Java)", "Karajaan Kalingga lan Mataram", ["Manukan", "Paguhan", "Kembang", "Mataram", "Kalingga", "Lasem", "Pajang"], false],
    ["Kediri–Wengker (Western East Java)", "Karajaan Kediri lan Wengker", ["Padanalas", "Wengker", "Matahun", "Kabalan", "Tuban", "Kertabhumi", "Lodaya", "Daha (Kediri)", "Keling"], false],
    ["Janggala–Singhasari (Brantas Basin)", "Karajaan Janggala lan Singhasari", ["Kahuripan (Janggala)", "Tumapel (Singhasari) and Pamotan", "Singhapura"], false],
    ["Blambangan–Madura (Oosthoek)", "Kadipaten Blambangan lan Madura", ["Madura", "Blambangan"], true]
  ];
  let excl_5626 = addExcl([5626]);
  for (let i = 0; i < pre_java_groups.length; i++) {
    let [nm_pj, endo_pj, parts_pj, isl_pj] = pre_java_groups[i];
    let g_pj = await uGeoms(parts_pj.map((arg0_m) => p_maj[arg0_m]).filter(Boolean));
    if (g_pj) {
      addEntity(specs, `MANDALA::IDN_PREJAVA_${normKey(nm_pj).slice(0, 18)}`, 1, [
        { t_start: ts(1000, 1, 1), t_end: ts(1293, 1, 1), geom: g_pj, name: nm_pj, endonym: endo_pj, adm_level: 1, source: src.majapahit_1365, is_island: isl_pj },
        { t_start: ts(1527, 1, 1), t_end: ts(1587, 1, 1), geom: g_pj, name: `${nm_pj} (Demak–Pajang Era)`, endonym: endo_pj, adm_level: 1, source: src.majapahit_1365, is_island: isl_pj }
      ], isl_pj, false, null, excl_5626);
    }
  }

  let maj_entries = Object.entries(meta.idn_majapahit_endonyms || {});
  for (let i = 0; i < maj_entries.length; i++) {
    let [nm, endo] = maj_entries[i];
    let g = p_maj[nm];
    if (g) {
      let is_isl = nm.toLowerCase().indexOf("madura") !== -1;
      addEntity(specs, `MANDALA::IDN_MAJ_${normKey(nm).slice(0, 22)}`, 1, [{
        t_start: ts(1293, 1, 1), t_end: ts(1527, 1, 1), geom: g, name: nm, endonym: endo, adm_level: 1, source: src.majapahit_1365, is_island: is_isl
      }], is_isl, false, null, excl_5626);
    }
  }

  //2. Mataram Sultanate (1587-1755) + Giyanti Partition (1755-1815)
  let p_mat = await loadTracedPlate("mataram_agung_svg");
  let p_giy = await loadTracedPlate("central_java_1757_giyanti");
  let mat_meta = meta.idn_mataram_endonyms || {};
  let excl_mat = excl_5626;
  let mat_keys = Object.keys(p_mat).sort();
  for (let i = 0; i < mat_keys.length; i++) {
    let raw_nm = mat_keys[i];
    if (!mat_meta[raw_nm]) continue;
    let g = p_mat[raw_nm];
    let info = mat_meta[raw_nm];
    let nk_m = normKey(raw_nm);
    if (raw_nm === "Bali") {
      let bbox = GeosFramework.makeBox(114.3, -9.2, 115.22, -7.8);
      let bali_w = await safeInter(g, bbox);
      let bali_e = await safeDiff(g, bbox);
      let b_defs = [
        ["BALI_W", bali_w, "West Bali (Buleleng and Mengwi)", "Kerajaan Buleleng lan Mengwi"],
        ["BALI_E", bali_e, "East Bali (Gelgel and Klungkung)", "Kerajaan Gelgel–Klungkung"]
      ];
      for (let x = 0; x < b_defs.length; x++) {
        let [bk, bg, bnm, bendo] = b_defs[x];
        if (bg) {
          addEntity(specs, `MANDALA::IDN_MAT_${bk}`, 1, [
            { t_start: ts(1000, 1, 1), t_end: ts(1587, 1, 1), geom: bg, name: bnm, endonym: bendo, adm_level: 1, source: src.nusantara_precolonial, is_island: true, allow_remote: true },
            { t_start: ts(1587, 1, 1), t_end: ts(1870, 1, 1), geom: bg, name: bnm, endonym: bendo, adm_level: 1, source: src.mataram_1625, is_island: true, allow_remote: true }
          ], true, true, null, excl_mat);
        }
      }
      continue;
    }
    if (raw_nm === "Mataram Sultanate Core (prior to 1613)") {
      let mbox = GeosFramework.makeBox(108.0, -9.0, 110.50, -6.0);
      let mat_w = await safeInter(g, mbox);
      let mat_e = await safeDiff(g, mbox);
      let m_defs = [
        ["CORE_W", mat_w, "Mataram and Bagelen Core (Yogyakarta)", "Negara Agung Mataram (Kedu–Bagelen)"],
        ["CORE_E", mat_e, "Pajang and Mancanegara Core (Surakarta)", "Negara Agung Pajang–Surakarta"]
      ];
      for (let x = 0; x < m_defs.length; x++) {
        let [mk, mg_sub, mnm, mendo] = m_defs[x];
        if (mg_sub) {
          addEntity(specs, `MANDALA::IDN_MAT_${mk}`, 1, [{
            t_start: ts(1587, 1, 1), t_end: ts(1755, 2, 13), geom: mg_sub, name: mnm, endonym: mendo, adm_level: 1, source: src.mataram_1625
          }], false, false, null, excl_mat);
        }
      }
      continue;
    }
    if (raw_nm === "Sultanate of Banten") {
      let btn_box = GeosFramework.makeBox(104.5, -6.32, 107.0, -5.0);
      let btn_n = await safeInter(g, btn_box);
      let btn_s = await safeDiff(g, btn_box);
      let btn_defs = [
        ["BANTEN_N", btn_n, "Banten Royal Capital (Serang)", "Kesultanan Banten (Kota Surosowan)"],
        ["BANTEN_S", btn_s, "South Banten (Pandeglang and Lebak)", "Banten Kidul (Pandeglang–Lebak)"]
      ];
      for (let x = 0; x < btn_defs.length; x++) {
        let [bk, bg, bnm, bendo] = btn_defs[x];
        if (bg) {
          addEntity(specs, `MANDALA::IDN_MAT_${bk}`, 1, [{
            t_start: ts(1587, 1, 1), t_end: ts(1755, 2, 13), geom: bg, name: bnm, endonym: bendo, adm_level: 1, source: src.mataram_1625
          }], false, false, null, excl_mat);
        }
      }
      continue;
    }
    let is_isl = nk_m.indexOf("madura") !== -1;
    addEntity(specs, `MANDALA::IDN_MAT_${nk_m.slice(0, 22)}`, 1, [{
      t_start: ts(1587, 1, 1), t_end: ts(1755, 2, 13), geom: g, name: info.name, endonym: info.endonym, adm_level: 1, source: src.mataram_1625, is_island: is_isl
    }], is_isl, false, null, excl_mat);
  }

  let giy_union = await uGeoms(Object.values(p_giy));
  let giy_keys = Object.keys(p_giy).sort();
  for (let i = 0; i < giy_keys.length; i++) {
    let raw_nm = giy_keys[i];
    if (!mat_meta[raw_nm]) continue;
    let info = mat_meta[raw_nm];
    let nk_g = normKey(raw_nm);
    let giy_ex = addExcl([5891, 5398]);
    if (nk_g.indexOf("yogyakarta") !== -1) giy_ex.add(5399);
    else if (nk_g.indexOf("voc") !== -1) {
      giy_ex.add(5399);
      giy_ex.add(5400);
      giy_ex.add(5397);
    }
    addEntity(specs, `MANDALA::IDN_GIY_${nk_g.slice(0, 22)}`, 1, [{
      t_start: ts(1755, 2, 13), t_end: ts(1815, 1, 1), geom: p_giy[raw_nm], name: info.name, endonym: info.endonym, adm_level: 1, source: src.giyanti_1757
    }], false, false, null, giy_ex);
  }

  let giy_ext_names = [
    "Sultanate of Banten", "Batavia (VOC)", "Priangan and Galuh (Mataram Expansion 1613-1645)",
    "Sultanate of Cirebon (Mataram Vassal 1617)", "Surabaya and Jipang (Mataram Expansion 1613-1645)",
    "Madura (Mataram Expansion 1624)", "Blambangan"
  ];
  for (let i = 0; i < giy_ext_names.length; i++) {
    let raw_nm = giy_ext_names[i];
    let mg_raw = p_mat[raw_nm];
    if (!mg_raw) continue;
    let mg_clip = giy_union ? await safeDiff(mg_raw, giy_union) : mg_raw;
    if (!mg_clip) continue;
    let info = mat_meta[raw_nm];
    let nk_c = normKey(raw_nm);
    let is_isl = nk_c.indexOf("madura") !== -1;
    if (raw_nm === "Sultanate of Banten") {
      let btn_box = GeosFramework.makeBox(104.5, -6.32, 107.0, -5.0);
      let btn_n = await safeInter(mg_clip, btn_box);
      let btn_s = await safeDiff(mg_clip, btn_box);
      let bd = [["BANTEN_N", btn_n, "Banten Sultanate (Serang)", "Kesultanan Banten"], ["BANTEN_S", btn_s, "South Banten (Pandeglang–Lebak)", "Banten Kidul"]];
      for (let x = 0; x < bd.length; x++) {
        let [bk, bg, bnm, bendo] = bd[x];
        if (bg) {
          addEntity(specs, `MANDALA::IDN_GIYEXT_${bk}`, 1, [{
            t_start: ts(1755, 2, 13), t_end: ts(1815, 1, 1), geom: bg, name: bnm, endonym: bendo, adm_level: 1, source: src.giyanti_1757
          }], false, false, null, excl_idn);
        }
      }
    } else {
      addEntity(specs, `MANDALA::IDN_GIYEXT_${nk_c.slice(0, 18)}`, 1, [{
        t_start: ts(1755, 2, 13), t_end: ts(1815, 1, 1), geom: mg_clip, name: info.name, endonym: info.endonym, adm_level: 1, source: src.giyanti_1757, is_island: is_isl
      }], is_isl, false, null, excl_idn);
    }
  }

  let dei_vassals = [
    5037, 4208, 3629, 3615, 5983, 4812, 5240, 4576, 4067, 5246, 6145, 5891, 3927, 6853,
    5045, 5046, 5047, 5048, 5049, 5050, 5051, 5052, 5053, 5054, 5055,
    5399, 5400, 5398, 5397, 7208, 6638, 6693, 6620, 7330
  ];
  let excl_dei = addExcl(dei_vassals);

  //3. Volkstelling 1930 Shapefile
  let wng_subdivs = new Set([
    "westnieuwguinee", "sorong", "manokwari", "jappengroep", "hollandia",
    "schouteneilanden", "zuidnieuwguinee", "bovendigoel"
  ]);
  let vt_csv = {};
  let vt_rows = mc.parseCsvRecords(path.join(mc.RAW_SOURCES, "vt1930_data_administrative_units.csv"));
  for (let i = 0; i < vt_rows.length; i++) {
    let r = vt_rows[i];
    vt_csv[`${normKey(r.AREA_2)}\u0000${normKey(r.NAME_2)}`] = r;
  }
  let vt_shp_feats = await lib.loadShapefileFeatures(path.join(mc.RAW_SOURCES, "vt1930_map1930.shp"), undefined, "latin1");
  let vt_adm2_raw = {};
  let vt_adm2_meta = {};
  for (let i = 0; i < vt_shp_feats.length; i++) {
    let [d, g] = vt_shp_feats[i];
    let area2 = String(d.AREA_2 || "").trim();
    let name2 = String(d.NAME_2 || "").trim();
    let nk2 = normKey(name2);
    if (wng_subdivs.has(nk2) || !g) continue;
    let row = vt_csv[`${normKey(area2)}\u0000${nk2}`];
    let gkey = null;
    if (area2 === "JAVA EN MADOERA" && row) {
      let prov = String(row.province || "West Java").trim();
      let reg = String(row.regency || name2).trim();
      gkey = `JAVA::${prov}::${reg}`;
      vt_adm2_meta[gkey] = [prov, reg, true];
    } else {
      gkey = `OUTER::${area2}::${name2}`;
      vt_adm2_meta[gkey] = [area2, name2, false];
    }
    if (!vt_adm2_raw[gkey]) vt_adm2_raw[gkey] = [];
    vt_adm2_raw[gkey].push(g);
  }

  let vt_adm2_geoms = {};
  let gk_list = Object.keys(vt_adm2_raw);
  for (let i = 0; i < gk_list.length; i++) {
    let gk = gk_list[i];
    let sg = await simp(await uGeoms(vt_adm2_raw[gk]), 0.0006);
    if (sg) vt_adm2_geoms[gk] = sg;
  }

  //3a. Raffles 1815-1870 Java Residencies
  let java_by_reg = {};
  let vt_geoms_keys = Object.keys(vt_adm2_geoms);
  for (let i = 0; i < vt_geoms_keys.length; i++) {
    let gk = vt_geoms_keys[i];
    if (vt_adm2_meta[gk][2]) java_by_reg[vt_adm2_meta[gk][1]] = vt_adm2_geoms[gk];
  }
  let raffles_defs = tables.raffles_defs || [];
  for (let i = 0; i < raffles_defs.length; i++) {
    let [rnm, rendo, regs] = raffles_defs[i];
    let rg = await uGeoms(regs.map((arg0_r) => java_by_reg[arg0_r]));
    if (rg) {
      let is_isl = rnm.toLowerCase().indexOf("madura") !== -1;
      addEntity(specs, `MANDALA::IDN_RAF_${normKey(rnm).slice(0, 22)}`, 1, [{
        t_start: ts(1815, 1, 1), t_end: ts(1870, 1, 1), geom: rg, name: rnm, endonym: rendo, adm_level: 1, source: src.raffles_1815, is_island: is_isl
      }], is_isl, false, null, excl_dei);
    }
  }

  //3b. Outer Nusantara Pre-1870 Principalities
  let gew_geoms = {};
  let outer_by_gew = {};
  for (let i = 0; i < vt_geoms_keys.length; i++) {
    let gk = vt_geoms_keys[i];
    let g = vt_adm2_geoms[gk];
    let gew_key = vt_adm2_meta[gk][0];
    if (!gew_geoms[gew_key]) gew_geoms[gew_key] = [];
    gew_geoms[gew_key].push(g);
    if (!vt_adm2_meta[gk][2]) {
      if (!outer_by_gew[gew_key]) outer_by_gew[gew_key] = [];
      outer_by_gew[gew_key].push([vt_adm2_meta[gk][1], g]);
    }
  }

  let aceh_list = (outer_by_gew["GOUVT. ATJEH EN ONDERHOORIGHEDEN"] || []).slice().sort((a, b) => a[0].localeCompare(b[0]));
  for (let i = 0; i < aceh_list.length; i++) {
    let [anm, ag] = aceh_list[i];
    let clean_anm = anm.replace(/\s*\(in [^)]+\)$/, "").trim();
    addEntity(specs, `MANDALA::IDN_PRE_ACEH_${normKey(clean_anm).slice(0, 18)}`, 1, [{
      t_start: ts(1000, 1, 1), t_end: ts(1904, 1, 1), geom: ag, name: `Aceh (${clean_anm})`,
      endonym: `Nanggroë Acèh (${clean_anm})`, adm_level: 1, source: src.srivijaya_sumatra, is_island: true, allow_remote: true
    }], true, true, null, excl_5626);
  }

  let lombok_g = await uGeoms((outer_by_gew["BALI EN LOMBOK"] || []).filter(([anm]) => anm.toLowerCase().indexOf("lombok") !== -1).map((arg0_e) => arg0_e[1]));
  if (lombok_g) {
    let lbox = GeosFramework.makeBox(115.7, -9.2, 116.28, -8.0);
    let lom_w = await safeInter(lombok_g, lbox);
    let lom_e = await safeDiff(lombok_g, lbox);
    let lom_defs = [
      ["LOMBOK_W", lom_w, "West Lombok (Selaparang–Mataram)", "Kerajaan Selaparang (Lombok Barat)"],
      ["LOMBOK_E", lom_e, "East Lombok (Pejanggik)", "Kerajaan Pejanggik (Lombok Timur)"]
    ];
    for (let i = 0; i < lom_defs.length; i++) {
      let [lk, lg, lnm, lendo] = lom_defs[i];
      if (lg) {
        addEntity(specs, `MANDALA::IDN_PRE_${lk}`, 1, [{
          t_start: ts(1000, 1, 1), t_end: ts(1870, 1, 1), geom: lg, name: lnm, endonym: lendo,
          adm_level: 1, source: src.nusantara_precolonial, is_island: true, allow_remote: true
        }], true, true, null, excl_idn);
      }
    }
  }

  let pre1870_outer_defs = [
    ["SUM_MINANG", "Minangkabau Realm (Pagaruyung)", "Alam Minangkabau (Pagaruyuang)", ["GOUVT. WESTKUST VAN SUMATRA", "TAPANOELI"], src.srivijaya_sumatra, false],
    ["SUM_EAST", "Deli, Siak and East Sumatra", "Kesultanan Deli–Siak Sri Indrapura", ["GOUVT. OOSTKUST VAN SUMATRA"], src.srivijaya_sumatra, false],
    ["SUM_PALEMBANG", "Palembang and Srivijaya Realm", "Kedatuan Sriwijaya / Kesultanan Palembang", ["PALEMBANG", "BANGKA EN ONDERHOORIGHEDEN"], src.srivijaya_sumatra, true],
    ["SUM_JAMBI", "Melayu Jambi Realm", "Kerajaan Melayu–Kesultanan Jambi", ["DJAMBI"], src.srivijaya_sumatra, false],
    ["SUM_SOUTH", "Bengkulu and Lampung Principalities", "Kesultanan Banten (Lampung) dan Bengkulu", ["BENGKOELEN", "LAMPONGSCHE DISTRICTEN"], src.srivijaya_sumatra, false],
    ["SUM_RIAU", "Riau-Lingga Sultanate", "Kesultanan Riau-Lingga", ["RIOUW EN ONDERHOORIGHEDEN"], src.srivijaya_sumatra, true],
    ["KAL_WEST", "Sambas and Pontianak (West Borneo)", "Kesultanan Sambas dan Pontianak", ["WESTERAFD. VAN BORNEO"], src.nusantara_precolonial, true],
    ["KAL_SE", "Banjar and Kutai (South-East Borneo)", "Kesultanan Banjar dan Kutai Kartanegara", ["ZUIDER- EN OOSTERAFD. VAN BORNEO"], src.nusantara_precolonial, false],
    ["SUL_NORTH", "Minahasa and Gorontalo Confederations", "Tanah Minahasa dan Gorontalo", ["MANADO"], src.nusantara_precolonial, true],
    ["SUL_SOUTH", "Gowa-Tallo and Bone Sultanates", "Kesultanan Gowa-Tallo dan Kerajaan Bone", ["CELEBES EN ONDERHOORIGHEDEN"], src.nusantara_precolonial, true],
    ["MAL_NORTH", "Ternate and Tidore Sultanates", "Kesultanan Ternate dan Tidore", ["TERNATE"], src.nusantara_precolonial, true],
    ["MAL_SOUTH", "Ambon, Seram and Banda Islands", "Nusa Ina (Ambon, Seram dan Banda)", ["AMBOINA"], src.nusantara_precolonial, true],
    ["NTT_WEST", "West Timor and Flores–Sumbawa", "Nusa Tenggara (Sumbawa, Flores dan Timor Barat)", ["TIMOR EN ONDERHOORIGHEDEN"], src.nusantara_precolonial, true]
  ];
  let split_outer_pks = new Set(["SUM_JAMBI", "SUM_RIAU", "KAL_SE", "KAL_WEST", "SUL_SOUTH", "MAL_NORTH", "MAL_SOUTH"]);
  for (let i = 0; i < pre1870_outer_defs.length; i++) {
    let [pk, pnm, pendo, ge_list, psrc, prem] = pre1870_outer_defs[i];
    let pts_g = [];
    for (let x = 0; x < ge_list.length; x++) {
      let gl = gew_geoms[ge_list[x]] || [];
      for (let z = 0; z < gl.length; z++) pts_g.push(gl[z]);
    }
    let ug = await simp(await uGeoms(pts_g), 0.0008);
    if (!ug) continue;
    let first_list = outer_by_gew[ge_list[0]] || [];
    if (ge_list.length === 1 && first_list.length >= 2 && split_outer_pks.has(pk)) {
      let sorted_o = first_list.slice().sort((a, b) => a[0].localeCompare(b[0]));
      for (let x = 0; x < sorted_o.length; x++) {
        let [anm, ag] = sorted_o[x];
        let clean_anm = anm.replace(/\s*\(in [^)]+\)$/, "").trim();
        addEntity(specs, `MANDALA::IDN_PRE_${pk}_${normKey(clean_anm).slice(0, 14)}`, 1, [{
          t_start: ts(1000, 1, 1), t_end: ts(1870, 1, 1), geom: ag, name: `${pnm} (${clean_anm})`,
          endonym: `${pendo} (${clean_anm})`, adm_level: 1, source: psrc, is_island: true, allow_remote: prem
        }], true, prem, null, excl_idn);
      }
    } else {
      addEntity(specs, `MANDALA::IDN_PRE_${pk}`, 1, [{
        t_start: ts(1000, 1, 1), t_end: ts(1870, 1, 1), geom: ug, name: pnm, endonym: pendo,
        adm_level: 1, source: psrc, is_island: true, allow_remote: prem
      }], true, prem, null, excl_idn);
    }
  }

  //3c. DEI 1870-1949 Gewesten & Afdeelingen
  let dei_meta = meta.dei_gewest_names || {};
  let java_gews = new Set(["West Java", "Midden-Java", "Oost-Java", "Jogjakarta", "Soerakarta"]);
  let rem_gews = new Set(["AMBOINA", "TERNATE", "TIMOR EN ONDERHOORIGHEDEN", "RIOUW EN ONDERHOORIGHEDEN", "CELEBES EN ONDERHOORIGHEDEN", "MANADO", "BALI EN LOMBOK", "BANGKA EN ONDERHOORIGHEDEN"]);
  let gew_keys = Object.keys(gew_geoms).sort();
  for (let i = 0; i < gew_keys.length; i++) {
    let gew_key = gew_keys[i];
    let ug = await simp(await uGeoms(gew_geoms[gew_key]), 0.0007);
    if (!ug) continue;
    let info = dei_meta[gew_key];
    let is_isl = !java_gews.has(gew_key);
    let allow_rem = rem_gews.has(gew_key);
    let t0_dei1 = gew_key.toUpperCase().indexOf("ATJEH") !== -1 ? ts(1904, 1, 1) : ts(1870, 1, 1);
    addEntity(specs, `MANDALA::IDN_DEI1_${normKey(gew_key).slice(0, 22)}`, 1, [{
      t_start: t0_dei1, t_end: ts(1949, 12, 27), geom: ug, name: info.name, endonym: info.endonym,
      adm_level: 1, source: src.vt1930, is_island: is_isl, allow_remote: allow_rem
    }], is_isl, allow_rem, null, excl_dei);
  }

  let seen_dei2_uids = new Set();
  let excl_dei2 = addExcl([4208, 6853, 7208, 6638, 6693, 6620, 7330]);
  let sorted_gks = vt_geoms_keys.slice().sort();
  for (let i = 0; i < sorted_gks.length; i++) {
    let gk = sorted_gks[i];
    let [gew_key, unit_nm, is_java] = vt_adm2_meta[gk];
    let clean_unm = unit_nm === "Kotta mangkoenegaran" ? "Mangkunegaran" : unit_nm;
    clean_unm = clean_unm.replace(/\s*\(in [^)]+\)$/, "").trim().replace("de Karolanden", "Karolanden");
    let disp_u = is_java ? `${clean_unm} Regency` : clean_unm;
    let endo_u = is_java ? (clean_unm !== "Mangkunegaran" ? `Regentschap ${clean_unm}` : "Kota Mangkoenegaran") : `Afdeeling ${clean_unm}`;
    let allow_rem = !is_java;
    let t0_dei2 = gew_key.toUpperCase().indexOf("ATJEH") !== -1 ? ts(1904, 1, 1) : ts(1900, 1, 1);
    let base_uid = `MANDALA::IDN_DEI2_${normKey(gew_key).slice(0, 10)}_${normKey(clean_unm).slice(0, 24)}`;
    let uid2 = base_uid;
    let sfx = 2;
    while (seen_dei2_uids.has(uid2)) {
      uid2 = `${base_uid}_${sfx}`;
      sfx += 1;
    }
    seen_dei2_uids.add(uid2);
    addEntity(specs, uid2, 2, [{
      t_start: t0_dei2, t_end: ts(1949, 12, 27), geom: vt_adm2_geoms[gk], name: disp_u, endonym: endo_u,
      adm_level: 2, source: src.vt1930, is_island: !is_java, allow_remote: allow_rem
    }], !is_java, allow_rem, null, excl_dei2);
  }

  //4. Modern Indonesia 1949-2026 ADM1 Provinces
  let simpDict = async (arg0_m) => {
    let out = {};
    let ents = Object.entries(arg0_m || {});
    for (let i = 0; i < ents.length; i++) out[ents[i][0]] = await simp(ents[i][1], 0.0005);
    return out;
  };
  let idn_raw = await simpDict((mg.gb_adm1 || {}).IDN);
  let idn1_endo = meta.idn_modern_adm1_endonyms || {};
  let tls_raw = await simpDict((mg.gb_adm1 || {}).TLS);
  let tls_full = await uGeoms(Object.values(tls_raw));

  let idn_mega = [
    ["Central Sumatra", ["West Sumatra", "Riau", "Riau Islands", "Jambi"], ts(1949, 12, 27), ts(1957, 8, 9)],
    ["Kalimantan", ["West Kalimantan", "Central Kalimantan", "South Kalimantan", "East Kalimantan", "North Kalimantan"], ts(1949, 12, 27), ts(1956, 12, 7)],
    ["Lesser Sunda Islands", ["Bali", "West Nusa Tenggara", "East Nusa Tenggara"], ts(1949, 12, 27), ts(1958, 8, 14)],
    ["Sulawesi", ["North Sulawesi", "Gorontalo", "Central Sulawesi", "South Sulawesi", "West Sulawesi", "Southeast Sulawesi"], ts(1949, 12, 27), ts(1960, 12, 13)]
  ];
  for (let i = 0; i < idn_mega.length; i++) {
    let [mnm, parts, t0, t1] = idn_mega[i];
    let mg_g = await uGeoms(parts.map((arg0_p) => idn_raw[arg0_p]));
    addEntity(specs, `MANDALA::IDN_MEGA_${normKey(mnm).toUpperCase()}`, 1, [{
      t_start: t0, t_end: t1, geom: mg_g, name: mnm, endonym: idn1_endo[mnm],
      adm_level: 1, source: src.bps_idn, is_island: true, allow_remote: true
    }], true, true, null, excl_idn);
  }

  let idn_start = {
    "North Sumatra": ts(1949, 12, 27), Aceh: ts(1956, 12, 7), "South Sumatra": ts(1949, 12, 27),
    Lampung: ts(1964, 3, 18), Bengkulu: ts(1967, 11, 18), "Bangka-Belitung Islands": ts(2000, 12, 4),
    "West Sumatra": ts(1957, 8, 9), Jambi: ts(1957, 8, 9), Riau: ts(1957, 8, 9), "Riau Islands": ts(2002, 10, 25),
    "West Java": ts(1949, 12, 27), Banten: ts(2000, 10, 17), "Jakarta Special Capital Region": ts(1949, 12, 27),
    "Central Java": ts(1949, 12, 27), "Special Region of Yogyakarta": ts(1949, 12, 27), "East Java": ts(1949, 12, 27),
    Bali: ts(1958, 8, 14), "West Nusa Tenggara": ts(1958, 8, 14), "East Nusa Tenggara": ts(1958, 8, 14),
    "West Kalimantan": ts(1956, 12, 7), "South Kalimantan": ts(1956, 12, 7), "Central Kalimantan": ts(1957, 5, 23),
    "East Kalimantan": ts(1956, 12, 7), "North Kalimantan": ts(2012, 11, 16), "North Sulawesi": ts(1960, 12, 13),
    "Central Sulawesi": ts(1964, 4, 13), Gorontalo: ts(2000, 12, 22), "South Sulawesi": ts(1960, 12, 13),
    "Southeast Sulawesi": ts(1964, 4, 27), "West Sulawesi": ts(2004, 10, 5), Maluku: ts(1949, 12, 27), "North Maluku": ts(1999, 10, 4)
  };
  let idn_parent_children = {
    "North Sumatra": [["Aceh", ts(1956, 12, 7)]],
    "South Sumatra": [["Lampung", ts(1964, 3, 18)], ["Bengkulu", ts(1967, 11, 18)], ["Bangka-Belitung Islands", ts(2000, 12, 4)]],
    Riau: [["Riau Islands", ts(2002, 10, 25)]],
    "West Java": [["Banten", ts(2000, 10, 17)]],
    "South Kalimantan": [["Central Kalimantan", ts(1957, 5, 23)]],
    "East Kalimantan": [["North Kalimantan", ts(2012, 11, 16)]],
    "North Sulawesi": [["Central Sulawesi", ts(1964, 4, 13)], ["Gorontalo", ts(2000, 12, 22)]],
    "South Sulawesi": [["Southeast Sulawesi", ts(1964, 4, 27)], ["West Sulawesi", ts(2004, 10, 5)]],
    Maluku: [["North Maluku", ts(1999, 10, 4)]]
  };
  let idn_rem_kws = ["maluku", "riau", "nusa tenggara", "sulawesi", "kalimantan", "bangka", "bali", "aceh"];
  let idn_keys = Object.keys(idn_raw).sort();
  for (let i = 0; i < idn_keys.length; i++) {
    let pnm = idn_keys[i];
    let pg = idn_raw[pnm];
    let t0 = idn_start[pnm];
    let endo = idn1_endo[pnm];
    let allow_rem = idn_rem_kws.some((arg0_k) => pnm.toLowerCase().indexOf(arg0_k) !== -1);
    if (idn_parent_children[pnm]) {
      let evs = idn_parent_children[pnm].slice().sort((a, b) => a[1] - b[1]);
      let pt_set = new Set([t0, END_TS]);
      for (let x = 0; x < evs.length; x++) if (evs[x][1] > t0) pt_set.add(evs[x][1]);
      let pts = Array.from(pt_set).sort((a, b) => a - b);
      let ivs = [];
      for (let x = 0; x < pts.length - 1; x++) {
        let [sa, sb] = [pts[x], pts[x + 1]];
        let active_ch = evs.filter(([, dt]) => sa < dt).map(([ch]) => idn_raw[ch]);
        let cur_g = await uGeoms([pg].concat(active_ch));
        ivs.push({
          t_start: sa, t_end: sb, geom: cur_g, name: pnm, endonym: endo,
          adm_level: 1, source: src.bps_idn, is_island: true, allow_remote: allow_rem
        });
      }
      addEntity(specs, `MANDALA::IDN_ADM1_${normKey(pnm).toUpperCase()}`, 1, ivs, true, allow_rem, null, excl_idn);
    } else {
      addEntity(specs, `MANDALA::IDN_ADM1_${normKey(pnm).toUpperCase()}`, 1, [{
        t_start: t0, t_end: END_TS, geom: pg, name: pnm, endonym: endo,
        adm_level: 1, source: src.bps_idn, is_island: true, allow_remote: allow_rem
      }], true, allow_rem, null, excl_idn);
    }
  }

  if (tls_full) {
    addEntity(specs, "MANDALA::IDN_ADM1_TIMORTIMUR", 1, [{
      t_start: ts(1976, 7, 17), t_end: ts(1999, 10, 25), geom: tls_full,
      name: "East Timor (Timor Timur)", endonym: "Provinsi Timor Timur",
      adm_level: 1, source: src.bps_idn, is_island: true, allow_remote: true
    }], true, true, null, excl_idn);
  }

  //5. Modern Indonesia Regencies & Cities (ADM2)
  let non_admin_re = /^(danau|hutan|waduk|situ|rawa|telaga|bendungan|embung|perairan|laut|selat|cagar|kawasan)\b/i;
  let idn2_keys = Object.keys(mg.idn_adm2 || {}).sort();
  let adm2_rem_kws = ["maluku", "kepulauan", "nusa tenggara", "sulawesi", "kalimantan", "aceh", "sumatera", "riau", "bangka"];
  for (let i = 0; i < idn2_keys.length; i++) {
    let knm = idn2_keys[i];
    if (non_admin_re.test(knm.trim())) continue;
    let info = mg.idn_adm2[knm];
    let kg = await simp(info.geometry, 0.0004);
    if (!kg) continue;
    let disp_k = knm.startsWith("Kota ") ? `${knm.slice(5)} City` : `${knm} Regency`;
    let endo_k = knm.startsWith("Kota ") ? knm : `Kabupaten ${knm}`;
    let adm1_l = String(info.adm1 || "").toLowerCase();
    let allow_rem = adm2_rem_kws.some((arg0_x) => adm1_l.indexOf(arg0_x) !== -1);
    addEntity(specs, `MANDALA::IDN_ADM2_${normKey(knm).toUpperCase()}`, 2, [{
      t_start: ts(1971, 1, 1), t_end: END_TS, geom: kg, name: disp_k, endonym: endo_k,
      adm_level: 2, source: src.bps_idn, is_island: true, allow_remote: allow_rem
    }], true, allow_rem, null, excl_idn);
  }

  //6. Timor-Leste
  let tls_hist_defs = [
    ["WEST", "Western Timor Realms (Liquica–Bobonaro)", "Liurai Wehali–Manufahi Kulon", ["Liquica", "Ermera", "Bobonaro", "Cova Lima", "Ainaro"]],
    ["CENT", "Central Timor (Dili–Manatuto–Oecusse)", "Governo de Díli e Oé-Cusse", ["Dili", "Aileu", "Manatuto", "Manufahi", "Oecusse"]],
    ["EAST", "Eastern Timor (Baucau–Lautem–Viqueque)", "Liurai Baucau–Lautém", ["Baucau", "Viqueque", "Lautem"]]
  ];
  for (let i = 0; i < tls_hist_defs.length; i++) {
    let [hkey, hnm, hendo, hparts] = tls_hist_defs[i];
    let hg = await uGeoms(hparts.map((arg0_p) => tls_raw[arg0_p]));
    if (hg) {
      addEntity(specs, `MANDALA::TLS_PRE_${hkey}`, 1, [{
        t_start: ts(1350, 1, 1), t_end: ts(1870, 1, 1), geom: hg, name: hnm, endonym: hendo,
        adm_level: 1, source: src.pt_timor, is_island: true, allow_remote: true
      }], true, true, null, new Set([5626]));
    }
  }

  let dili_g = tls_raw.Dili;
  let dili_parts = [];
  if (dili_g) {
    if (dili_g.type === "Polygon") dili_parts.push(dili_g);
    else if (dili_g.type === "MultiPolygon") {
      for (let i = 0; i < dili_g.coordinates.length; i++) dili_parts.push({ type: "Polygon", coordinates: dili_g.coordinates[i] });
    }
  }
  let atauro_parts = [];
  let dili_main_parts = [];
  for (let i = 0; i < dili_parts.length; i++) {
    let c = await GeosFramework.centroid(dili_parts[i]);
    if (c && c[1] > -8.35) atauro_parts.push(dili_parts[i]);
    else dili_main_parts.push(dili_parts[i]);
  }
  let atauro_g = atauro_parts.length > 0 ? await uGeoms(atauro_parts) : null;
  let dili_main_g = (atauro_parts.length > 0 && dili_main_parts.length > 0) ? await uGeoms(dili_main_parts) : dili_g;

  let tl_meta = meta.tls_endonyms || {};
  let tl_keys = Object.keys(tls_raw).sort();
  for (let i = 0; i < tl_keys.length; i++) {
    let tnm = tl_keys[i];
    let tg = tls_raw[tnm];
    let info = tl_meta[tnm];
    if (tnm === "Aileu") {
      addEntity(specs, "MANDALA::TLS_AILEU", 1, [
        { t_start: ts(1973, 7, 1), t_end: ts(1975, 11, 28), geom: tg, name: "Aileu Concelho", endonym: info.pt, adm_level: 1, source: src.pt_timor, is_island: true, allow_remote: true },
        { t_start: ts(1976, 7, 17), t_end: ts(1999, 10, 25), geom: tg, name: "Aileu Regency", endonym: info.id, adm_level: 2, source: src.bps_idn, is_island: true, allow_remote: true },
        { t_start: ts(1999, 10, 25), t_end: END_TS, geom: tg, name: "Aileu Municipality", endonym: info.tl, adm_level: 1, source: src.inetl_tls, is_island: true, allow_remote: true }
      ], true, true, null, new Set([5626]));
      continue;
    }
    if (tnm === "Dili" && atauro_g) {
      let g_pre73 = await uGeoms([tg, tls_raw.Aileu]);
      addEntity(specs, "MANDALA::TLS_DILI", 1, [
        { t_start: ts(1870, 1, 1), t_end: ts(1973, 7, 1), geom: g_pre73, name: "Dili Concelho", endonym: info.pt, adm_level: 1, source: src.pt_timor, is_island: true, allow_remote: true },
        { t_start: ts(1973, 7, 1), t_end: ts(1975, 11, 28), geom: tg, name: "Dili Concelho", endonym: info.pt, adm_level: 1, source: src.pt_timor, is_island: true, allow_remote: true },
        { t_start: ts(1976, 7, 17), t_end: ts(1999, 10, 25), geom: tg, name: "Dili Regency", endonym: info.id, adm_level: 2, source: src.bps_idn, is_island: true, allow_remote: true },
        { t_start: ts(1999, 10, 25), t_end: ts(2022, 1, 1), geom: tg, name: "Dili Municipality", endonym: info.tl, adm_level: 1, source: src.inetl_tls, is_island: true, allow_remote: true },
        { t_start: ts(2022, 1, 1), t_end: END_TS, geom: dili_main_g, name: "Dili Municipality", endonym: info.tl, adm_level: 1, source: src.inetl_tls, is_island: true, allow_remote: true }
      ], true, true, null, new Set([5626]));
      addEntity(specs, "MANDALA::TLS_ATAURO", 1, [{
        t_start: ts(2022, 1, 1), t_end: END_TS, geom: atauro_g, name: "Atauro Municipality", endonym: tl_meta.Atauro.tl,
        adm_level: 1, source: src.inetl_tls, is_island: true, allow_remote: true
      }], true, true);
      continue;
    }
    addEntity(specs, `MANDALA::TLS_${normKey(tnm).toUpperCase()}`, 1, [
      { t_start: ts(1870, 1, 1), t_end: ts(1975, 11, 28), geom: tg, name: `${tnm} Concelho`, endonym: info.pt, adm_level: 1, source: src.pt_timor, is_island: true, allow_remote: true },
      { t_start: ts(1976, 7, 17), t_end: ts(1999, 10, 25), geom: tg, name: `${tnm} Regency`, endonym: info.id, adm_level: 2, source: src.bps_idn, is_island: true, allow_remote: true },
      { t_start: ts(1999, 10, 25), t_end: END_TS, geom: tg, name: `${tnm} Municipality`, endonym: info.tl, adm_level: 1, source: src.inetl_tls, is_island: true, allow_remote: true }
    ], true, true, null, new Set([5626]));
  }
}

module.exports = {
  buildIndonesiaTimorSpecs
};
