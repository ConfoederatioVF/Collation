//Import modules
let fs = require("node:fs");
let path = require("node:path");
let lib = require(path.join(__dirname, "..", "region_extractor_lib.js"));
let ip = require(path.join(__dirname, "indus_pool.js"));
let iu = require(path.join(__dirname, "indus_utils.js"));

//Initialise constants
let GeosFramework = lib.GeosFramework;
let uf_time = lib.uf_time;

//Initialise functions
{
  let ohmG = async function (arg0_ctx, arg1_oid) {
    let f = arg0_ctx.ohm_by_id[arg1_oid];
    if (!f || !f.geometry) return null;
    let g = await lib.repairGeom(f.geometry);
    if (!g) return null;
    let gs = await GeosFramework.simplify(g, 0.0005, true);
    //Return statement
    return gs ? await lib.repairGeom(gs) : g;
  };

  let ohmIv = async function (
    arg0_ctx,
    arg1_oid,
    arg2_name,
    arg3_endo,
    arg4_adm,
    arg5_src_key,
    arg6_override,
    arg7_end_dt,
    arg8_start_dt,
    arg9_island,
    arg10_allow_large
  ) {
    let ctx = arg0_ctx;
    let pr = ctx.ohm_by_id[arg1_oid].properties || {};
    let adm = (arg4_adm !== undefined) ? arg4_adm : 1;
    let src_key = arg5_src_key || "ohm";
    let t0 = iu.parseOhmTs(arg8_start_dt || pr.start_date, false);
    let t1 = iu.parseOhmTs((arg7_end_dt !== undefined && arg7_end_dt !== null) ? arg7_end_dt : pr.end_date, true);
    //Return statement
    return {
      adm_level: adm,
      allow_large_constituent: Boolean(arg10_allow_large),
      endonym: arg3_endo || ctx.adm1_endo[arg2_name] || arg2_name,
      geom: await ohmG(ctx, arg1_oid),
      is_island: Boolean(arg9_island),
      name: arg2_name,
      source: ctx.src_tbl[src_key],
      state_id_override: (arg6_override !== undefined) ? arg6_override : null,
      t_end: t1,
      t_start: t0
    };
  };

  /**
   * Emits INDUS ADM1 entities across classical, medieval, early modern, British Raj, and post-1947 eras.
   * @alias indus_adm1.addHistoricalAndModernAdm1
   *
   * @param {Object} arg0_ctx
   */
  let addHistoricalAndModernAdm1 = async function (arg0_ctx) {
    //Convert from parameters
    let ctx = arg0_ctx;

    //Declare local instance variables
    let adm1_endo = ctx.adm1_endo;
    let addEntity = ctx.addEntity;
    let clipToIndus = ctx.clipToIndus;
    let defacto_idx = ctx.defacto_idx;
    let dist_pool = ctx.dist_pool;
    let geoms = ctx.geoms;
    let indus_core_poly = ctx.indus_core_poly;
    let ohm_by_id = ctx.ohm_by_id;
    let raw_dir = ctx.raw_dir;
    let src_tbl = ctx.src_tbl;
    let tbls = ip.getIndusTables();

    // 1. Classical & Medieval ADM1 Provinces
    let p_maurya = await iu.loadTracedPlate("maurya_250bce_joppen");
    let maurya_map = [
      ["Empire of Asoka (Mauryan Core)", "Mauryan Core Provinces (Magadha and Madhyadesha)", "maurya_core", null],
      ["Ceded by Seleukus Nikator (Mauryan Western Provinces)", "Uttarapatha (Mauryan Western Provinces)", "maurya_uttarapatha", "maurya_uttarapatha"],
      ["Kashmir (Mauryan Province)", "Kashmir (Mauryan Province)", "maurya_kashmir", null]
    ];
    for (let i = 0; i < maurya_map.length; i++) {
      let [raw_nm, clean_nm, slug, crk] = maurya_map[i];
      if (p_maurya[raw_nm]) {
        addEntity(`INDUS::adm1::${slug}`, 1, [{
          adm_level: 1, endonym: adm1_endo[clean_nm], geom: p_maurya[raw_nm], name: clean_nm,
          source: src_tbl.joppen_maurya, state_id_override: 1371,
          t_end: uf_time.dateToTs(-185, 1, 1), t_start: uf_time.dateToTs(-300, 1, 1)
        }], false, false, crk);
      }
    }

    let p_gupta = await iu.loadTracedPlate("joppen_350ce_gupta");
    let gupta_map = [
      ["Gupta Empire (Direct Core)", "Gupta Core Provinces (Madhyadesha and Magadha)", "gupta_core"],
      ["Samatata (Gupta Eastern Tributary)", "Samatata", "gupta_samatata"],
      ["Protected Frontier Tribes (Arjunayana and Malava)", "Arjunayana and Malava Frontier", "gupta_arjunayana_malava"]
    ];
    for (let i = 0; i < gupta_map.length; i++) {
      let [raw_nm, clean_nm, slug] = gupta_map[i];
      if (p_gupta[raw_nm]) {
        addEntity(`INDUS::adm1::${slug}`, 1, [{
          adm_level: 1, endonym: adm1_endo[clean_nm], geom: p_gupta[raw_nm], name: clean_nm,
          source: src_tbl.joppen_gupta, state_id_override: 1628,
          t_end: uf_time.dateToTs(500, 1, 1), t_start: uf_time.dateToTs(350, 1, 1)
        }]);
      }
    }

    let p_kanauj = await iu.loadTracedPlate("kanauj_triangle_800_svg");
    for (let nm_k of ["Rashtrakuta Empire", "Gurjara-Pratihara Empire", "Pala Empire"]) {
      if (p_kanauj[nm_k]) {
        let gk = await clipToIndus(p_kanauj[nm_k]);
        if (gk && (await GeosFramework.area(gk)) >= 0.1) {
          addEntity(`INDUS::adm1::kanauj_${iu.normKey(nm_k)}`, 1, [{
            adm_level: 1, allow_large_constituent: true, endonym: adm1_endo[nm_k], geom: gk, name: nm_k,
            source: src_tbl.kanauj_800, t_end: uf_time.dateToTs(950, 1, 1), t_start: uf_time.dateToTs(780, 1, 1)
          }]);
        }
      }
    }

    let p_chola = await iu.loadTracedPlate("chola_mandalams_11c_svg");
    ctx.p_chola = p_chola;
    let chola_mandalams = tbls.chola_mandalams;
    for (let i = 0; i < chola_mandalams.length; i++) {
      let [nm, sid, is_isl, y_end_c] = chola_mandalams[i];
      if (p_chola[nm]) {
        addEntity(`INDUS::adm1::chola_${iu.normKey(nm)}`, 1, [{
          adm_level: 1, endonym: adm1_endo[nm], geom: p_chola[nm], is_island: is_isl, name: nm,
          source: src_tbl.chola_11c, state_id_override: sid,
          t_end: uf_time.dateToTs(y_end_c, 1, 1), t_start: uf_time.dateToTs(985, 1, 1)
        }], is_isl);
      }
    }

    let sl_chola_specs = [
      ["Rajarata (Mummudichola-mandalam)", 993, ["Jaffna", "Kilinochchi", "Mannar", "Vavuniya", "Mullaitivu", "Anuradhapura", "Polonnaruwa", "Trincomalee", "Batticaloa", "Puttalam", "Kurunegala", "Matale"]],
      ["Ruhuna-Maya (Chola Ceylon)", 993, ["Colombo", "Gampaha", "Kalutara", "Kandy", "Nuwara Eliya", "Kegalle", "Ratnapura", "Badulla", "Monaragala", "Ampara", "Galle", "Matara", "Hambantota"]]
    ];
    for (let i = 0; i < sl_chola_specs.length; i++) {
      let [nm_sc, y0_sc, dists_sc] = sl_chola_specs[i];
      let g_sc = await ip.dissolve(dist_pool, dists_sc);
      if (g_sc) {
        addEntity(`INDUS::adm1::chola_${iu.normKey(nm_sc)}`, 1, [{
          adm_level: 1, endonym: adm1_endo[nm_sc], geom: g_sc, is_island: true, name: nm_sc,
          source: `${src_tbl.chola_11c}; ${src_tbl.sl_hgis}`, state_id_override: 1345,
          t_end: uf_time.dateToTs(1070, 1, 1), t_start: uf_time.dateToTs(y0_sc, 1, 1)
        }], true);
      }
    }

    let p_1525 = await iu.loadTracedPlate("india_1525_joppen_svg");
    ctx.p_1525 = p_1525;
    for (let [nm_15, g_15] of Object.entries(p_1525)) {
      let gc_15 = null;
      if (nm_15 === "Bengal Sultanate") {
        gc_15 = (await ip.snapPolygonToDistricts(g_15, dist_pool, 0.45, indus_core_poly)) || (await clipToIndus(g_15));
      } else {
        gc_15 = await clipToIndus(g_15);
      }
      if (gc_15 && (await GeosFramework.area(gc_15)) >= 0.08) {
        addEntity(`INDUS::adm1::joppen1525_${iu.normKey(nm_15)}`, 1, [{
          adm_level: 1, allow_large_constituent: true, endonym: adm1_endo[nm_15] || nm_15, geom: gc_15, name: nm_15,
          source: src_tbl.joppen_1525, t_end: uf_time.dateToTs(1560, 1, 1), t_start: uf_time.dateToTs(1490, 1, 1)
        }]);
      }
    }

    // 2. Mughal Subahs & Maratha Confederacy
    let p_082a = await iu.loadTracedPlate("schwartzberg_082a_mughal_1605");
    let p_083c = await iu.loadTracedPlate("schwartzberg_083c_mughal_1707");
    let p_1605 = await iu.loadTracedPlate("india_1605_mughal_subahs_svg");
    ctx.p_083c = p_083c;

    let subah_geoms_082a = [];
    for (let i = 0; i < tbls.mughal_082a_defs.length; i++) {
      let [raw_nm, clean_nm, y0, y1, crk] = tbls.mughal_082a_defs[i];
      if (!p_082a[raw_nm]) continue;
      let g_sub = null;
      if (raw_nm === "Tippera (Eastern Vassal)") {
        g_sub = (await ip.snapPolygonToDistricts(p_082a[raw_nm], dist_pool, 0.35, indus_core_poly, p_082a["Subah Bangala"])) || (await clipToIndus(p_082a[raw_nm]));
      } else if (raw_nm === "Subah Kabul" || raw_nm === "Subah Bangala") {
        g_sub = await clipToIndus(p_082a[raw_nm]);
      } else {
        g_sub = p_082a[raw_nm];
      }
      if (!g_sub) continue;
      subah_geoms_082a.push(g_sub);
      addEntity(`INDUS::adm1::mughal_${iu.normKey(clean_nm)}`, 1, [{
        adm_level: 1, endonym: adm1_endo[clean_nm], geom: g_sub, name: clean_nm,
        source: src_tbl.schwartzberg_082a, state_id_override: 4385,
        t_end: uf_time.dateToTs(y1, 1, 1), t_start: uf_time.dateToTs(y0, 1, 1)
      }], false, false, crk);
    }

    let u_082a_core = (subah_geoms_082a.length > 0) ? await lib.uGeoms(subah_geoms_082a) : null;
    ctx.u_082a_core = u_082a_core;

    let geoms_1605_south = [];
    for (let i = 0; i < tbls.deccan_1605_defs.length; i++) {
      let [nm_d, y0_d, y1_d, m1_d, d1_d] = tbls.deccan_1605_defs[i];
      if (!p_1605[nm_d]) continue;
      let gd = p_1605[nm_d];
      if (u_082a_core && y1_d > 1595 && (await GeosFramework.intersects(gd, u_082a_core))) {
        let gd_sub = await ip.safeDiff(gd, u_082a_core);
        if (gd_sub && (await GeosFramework.area(gd_sub)) >= 0.15) gd = gd_sub;
      }
      geoms_1605_south.push(gd);
      addEntity(`INDUS::adm1::deccan1605_${iu.normKey(nm_d)}`, 1, [{
        adm_level: 1, allow_large_constituent: true, endonym: adm1_endo[nm_d], geom: gd, name: nm_d,
        source: src_tbl.mughal_1605_svg, t_end: uf_time.dateToTs(y1_d, m1_d, d1_d), t_start: uf_time.dateToTs(y0_d, 1, 1)
      }]);
    }
    ctx.geoms_1605_south = geoms_1605_south;

    if (p_082a["Subah Ahmadnagar (1605 Annexation)"] && p_083c["Subah Ahmadnagar (Aurangabad)"]) {
      addEntity("INDUS::adm1::mughal_subah_ahmadnagar", 1, [
        { adm_level: 1, endonym: adm1_endo["Subah Ahmadnagar"], geom: p_082a["Subah Ahmadnagar (1605 Annexation)"], name: "Subah Ahmadnagar", source: src_tbl.schwartzberg_082a, state_id_override: 4385, t_end: uf_time.dateToTs(1686, 9, 12), t_start: uf_time.dateToTs(1600, 8, 18) },
        { adm_level: 1, endonym: adm1_endo["Subah Aurangabad"], geom: p_083c["Subah Ahmadnagar (Aurangabad)"], name: "Subah Aurangabad", source: src_tbl.schwartzberg_083c, state_id_override: 4385, t_end: uf_time.dateToTs(1724, 10, 11), t_start: uf_time.dateToTs(1686, 9, 12) }
      ]);
    }

    let mughal_083c_defs = [
      ["Subah Bidar (Telingana)", "Subah Bidar", 1656, 1724],
      ["Subah Bijapur (Aurangzeb 1686-1707)", "Subah Bijapur", 1686, 1724],
      ["Subah Golconda (Haidarabad)", "Subah Golconda", 1687, 1724],
      ["Subah Sira and Karnatak (Aurangzeb 1687-1707)", "Subah Sira and Carnatic", 1687, 1724]
    ];
    for (let i = 0; i < mughal_083c_defs.length; i++) {
      let [raw_nm, clean_nm, y0, y1] = mughal_083c_defs[i];
      if (p_083c[raw_nm]) {
        addEntity(`INDUS::adm1::mughal_${iu.normKey(clean_nm)}`, 1, [{
          adm_level: 1, endonym: adm1_endo[clean_nm], geom: p_083c[raw_nm], name: clean_nm,
          source: src_tbl.schwartzberg_083c, state_id_override: 4385,
          t_end: uf_time.dateToTs(y1, 1, 1), t_start: uf_time.dateToTs(y0, 1, 1)
        }]);
      }
    }

    let indep_south_nm = "Independent Southern Kingdoms (Mysore, Keladi, Madurai and Travancore)";
    if (p_083c[indep_south_nm]) {
      let g_isouth = p_083c[indep_south_nm];
      let ex_083 = ["Subah Bijapur (Aurangzeb 1686-1707)", "Subah Golconda (Haidarabad)", "Subah Sira and Karnatak (Aurangzeb 1687-1707)"]
        .map(function (k) { return p_083c[k]; }).filter(Boolean);
      if (ex_083.length > 0) {
        let ex_u = await lib.uGeoms(ex_083);
        let g_is_sub = ex_u ? await ip.safeDiff(g_isouth, ex_u) : null;
        if (g_is_sub && (await GeosFramework.area(g_is_sub)) >= 0.2) g_isouth = g_is_sub;
      }
      addEntity("INDUS::adm1::south1707_independent_kingdoms", 1, [{
        adm_level: 1, allow_large_constituent: true, endonym: adm1_endo[indep_south_nm], geom: g_isouth, name: indep_south_nm,
        source: src_tbl.schwartzberg_083c, t_end: uf_time.dateToTs(1760, 1, 1), t_start: uf_time.dateToTs(1686, 1, 1)
      }]);
    }

    let gond_plate = p_083c["Gondwana and Eastern Tribal Chiefdoms"];
    let g_gond = null;
    if (gond_plate) {
      let adj_mughal = [
        "Subah Allahabad", "Subah Malwa", "Subah Bihar", "Subah Bangala", "Subah Orisa",
        "Subah Barar", "Orchha (Bundela Vassal)", "Jharkhand (Rohtas Vassal)"
      ].map(function (k) { return p_082a[k]; }).filter(Boolean).concat(
        ["Subah Bidar (Telingana)", "Subah Golconda (Haidarabad)"].map(function (k) { return p_083c[k]; }).filter(Boolean)
      );
      let adj_u = (adj_mughal.length > 0) ? await lib.uGeoms(adj_mughal) : null;
      g_gond = await ip.snapPolygonToDistricts(gond_plate, dist_pool, 0.45, indus_core_poly, adj_u);
      if (!g_gond || (await GeosFramework.area(g_gond)) < 0.5) {
        g_gond = await clipToIndus(gond_plate);
        if (adj_u && g_gond) {
          let g_gond_sub = await ip.safeDiff(g_gond, adj_u);
          if (g_gond_sub && (await GeosFramework.area(g_gond_sub)) >= 0.5) g_gond = g_gond_sub;
        }
      }
      if (g_gond) {
        g_gond = await ip.simplifyRepair(g_gond, 0.001);
        addEntity("INDUS::adm1::mughal_gondwanaandeasterntribalchiefdoms", 1, [{
          adm_level: 1, allow_large_constituent: true, endonym: adm1_endo["Gondwana and Eastern Tribal Chiefdoms"],
          geom: g_gond, name: "Gondwana and Eastern Tribal Chiefdoms", source: src_tbl.schwartzberg_083c,
          t_end: uf_time.dateToTs(1739, 1, 1), t_start: uf_time.dateToTs(1560, 1, 1)
        }]);
      }
    }
    ctx.g_gond = g_gond;

    let p_mar = await iu.loadTracedPlate("maratha_confederacy_1760_subas");
    ctx.p_mar = p_mar;
    let pg_mar_1780 = await ip.polityGeomAt(defacto_idx, 5001, uf_time.dateToTs(1780, 7, 1));
    for (let i = 0; i < tbls.mar_defs.length; i++) {
      let [raw_nm, clean_nm, y0, y1] = tbls.mar_defs[i];
      if (!p_mar[raw_nm]) continue;
      let g_m = p_mar[raw_nm];
      if (pg_mar_1780 && (await GeosFramework.intersects(g_m, pg_mar_1780))) {
        let g_mc = await lib.clipGeom(g_m, pg_mar_1780);
        if (g_mc && (await GeosFramework.area(g_mc)) >= 0.2) g_m = g_mc;
      }
      addEntity(`INDUS::adm1::maratha_${iu.normKey(clean_nm)}`, 1, [{
        adm_level: 1, endonym: adm1_endo[clean_nm], geom: g_m, name: clean_nm,
        source: src_tbl.maratha_1760, state_id_override: 5001,
        t_end: uf_time.dateToTs(y1, 1, 1), t_start: uf_time.dateToTs(y0, 1, 1)
      }]);
    }

    // 3. Portuguese India, French India, Omani Gwadar
    addEntity("INDUS::adm1::portuguese_goa", 1, [
      await ohmIv(ctx, 2860979, "Portuguese Goa", null, 1, "ohm", 4264),
      await ohmIv(ctx, 2965457, "Portuguese Goa", null, 1, "ohm", 4264),
      await ohmIv(ctx, 2922053, "Portuguese Goa", null, 1, "ohm", 4264),
      await ohmIv(ctx, 2965456, "Portuguese Goa", null, 1, "ohm", 4264),
      await ohmIv(ctx, 2965455, "Portuguese Goa", null, 1, "ohm", 4264, "1961-12-18")
    ]);
    addEntity("INDUS::adm1::portuguese_diu", 1, [
      await ohmIv(ctx, 2860995, "Portuguese Diu", null, 1, "ohm", 4264, "1961-12-18")
    ], false, true);
    addEntity("INDUS::adm1::portuguese_daman", 1, [
      await ohmIv(ctx, 2922068, "Portuguese Daman", null, 1, "ohm", 4264),
      await ohmIv(ctx, 2922069, "Portuguese Daman", null, 1, "ohm", 4264),
      await ohmIv(ctx, 2922072, "Portuguese Daman", null, 1, "ohm", 4264, "1961-12-18")
    ], false, true);
    addEntity("INDUS::adm1::portuguese_nagar_haveli", 1, [
      await ohmIv(ctx, 2922070, "Portuguese Nagar Haveli", null, 1, "ohm", 4264, "1954-07-22", "1785-01-01")
    ], false, true);
    addEntity("INDUS::adm1::portuguese_dadra", 1, [
      await ohmIv(ctx, 2922073, "Portuguese Dadra", null, 1, "ohm", 4264, "1954-07-22")
    ], false, true);
    let pt_np_oids = [2962705, 2962699, 2962704, 2962701, 2962703, 2962702, 2962692];
    let pt_np_ivs = [];
    for (let i = 0; i < pt_np_oids.length; i++) {
      pt_np_ivs.push(await ohmIv(ctx, pt_np_oids[i], "Northern Province (Portuguese India)", adm1_endo["Northern Province (Portuguese India)"], 1, "ohm", 4264));
    }
    addEntity("INDUS::adm1::portuguese_northern_province", 1, pt_np_ivs);
    addEntity("INDUS::adm1::french_pondicherry", 1, [{
      adm_level: 1, endonym: adm1_endo["Pondicherry (French India)"], geom: geoms.ind_parts.puducherry,
      name: "Pondicherry (French India)", source: `${src_tbl.ohm}; ${src_tbl.datameet_india}`,
      state_id_override: 4977, t_end: uf_time.dateToTs(1954, 11, 1), t_start: uf_time.dateToTs(1766, 1, 1)
    }]);
    addEntity("INDUS::adm1::omani_gwadar", 1, [
      await ohmIv(ctx, 2920522, "Omani Gwadar", null, 1, "ohm", 6464, "1892-01-01", "1860-01-01", false, true),
      await ohmIv(ctx, 2920522, "Omani Gwadar", null, 1, "ohm", 6801, "1958-09-08", "1892-01-01", false, true)
    ], false, true);

    // 4. British EIC & British India
    let p_1857 = await iu.loadTracedPlate("schwartzberg_097a_admin_1857");
    let p_1920 = await iu.loadTracedPlate("british_india_1920_divisions");
    let p_1858_vec = {};
    let p_1858_path = path.join(lib.SVEA_ROOT, "histmap", "1.data_raw", "population_regional", "INDUS", "_shared", "subadmin", "parsed", "india_1858_provinces", "india_1858_provinces.geojson");
    if (fs.existsSync(p_1858_path)) {
      let feats_58 = (lib.loadJson(p_1858_path).features || []);
      for (let i = 0; i < feats_58.length; i++) {
        let nm58 = String((feats_58[i].properties || {}).name || "").trim();
        let g58 = feats_58[i].geometry ? (await lib.repairGeom(feats_58[i].geometry)) : null;
        if (nm58 && g58) p_1858_vec[nm58] = [g58, String((feats_58[i].properties || {}).endonym || nm58).trim()];
      }
    }
    let bp = geoms.british_provinces;

    addEntity("INDUS::adm1::raj_bengal_presidency", 1, [
      { adm_level: 1, endonym: "Bengal Presidency", geom: p_1857["Bengal Presidency"], name: "Bengal Presidency", source: src_tbl.schwartzberg_097a, state_id_override: 4717, t_end: uf_time.dateToTs(1858, 8, 2), t_start: uf_time.dateToTs(1836, 6, 1) },
      { adm_level: 1, endonym: "Bengal Presidency", geom: p_1857["Bengal Presidency"], name: "Bengal Presidency", source: src_tbl.schwartzberg_097a, state_id_override: 6477, t_end: uf_time.dateToTs(1874, 2, 6), t_start: uf_time.dateToTs(1858, 8, 2) },
      { adm_level: 1, endonym: "Bengal Presidency", geom: bp.bengal_pre1905, name: "Bengal Presidency", source: src_tbl.british_india_1920, state_id_override: 6477, t_end: uf_time.dateToTs(1905, 10, 16), t_start: uf_time.dateToTs(1874, 2, 6) },
      { adm_level: 1, endonym: "Bengal Presidency", geom: bp.bengal_1905_1911, name: "Bengal Presidency", source: src_tbl.british_india_1920, state_id_override: 6477, t_end: uf_time.dateToTs(1912, 3, 22), t_start: uf_time.dateToTs(1905, 10, 16) },
      await ohmIv(ctx, 2923747, "Bengal Presidency", "Bengal Presidency", 1, "ohm", 6477)
    ]);
    addEntity("INDUS::adm1::raj_eastern_bengal_assam", 1, [{
      adm_level: 1, endonym: "Eastern Bengal and Assam", geom: bp.eastern_bengal_assam_1905_1911,
      name: "Eastern Bengal and Assam", source: src_tbl.british_india_1920, state_id_override: 6477,
      t_end: uf_time.dateToTs(1912, 3, 22), t_start: uf_time.dateToTs(1905, 10, 16)
    }]);
    addEntity("INDUS::adm1::raj_assam_province", 1, [
      { adm_level: 1, endonym: "Assam Province", geom: p_1857["Assam and Cachar (Bengal)"], name: "Assam Province", source: src_tbl.schwartzberg_097a, state_id_override: 4717, t_end: uf_time.dateToTs(1858, 8, 2), t_start: uf_time.dateToTs(1836, 6, 1) },
      { adm_level: 1, endonym: "Assam Province", geom: p_1857["Assam and Cachar (Bengal)"], name: "Assam Province", source: src_tbl.schwartzberg_097a, state_id_override: 6477, t_end: uf_time.dateToTs(1874, 2, 6), t_start: uf_time.dateToTs(1858, 8, 2) },
      { adm_level: 1, endonym: "Assam Province", geom: bp.assam_1874_1947, name: "Assam Province", source: src_tbl.british_india_1920, state_id_override: 6477, t_end: uf_time.dateToTs(1905, 10, 16), t_start: uf_time.dateToTs(1874, 2, 6) },
      await ohmIv(ctx, 2923711, "Assam Province", "Assam Province", 1, "ohm", 6477, "1947-08-15")
    ]);
    addEntity("INDUS::adm1::raj_bihar_and_orissa", 1, [await ohmIv(ctx, 2922166, "Bihar and Orissa Province", "Bihar and Orissa Province", 1, "ohm", 6477)]);
    addEntity("INDUS::adm1::raj_bihar_province", 1, [await ohmIv(ctx, 2922167, "Bihar Province", "Bihar Province", 1, "ohm", 6477)]);
    addEntity("INDUS::adm1::raj_orissa_province", 1, [await ohmIv(ctx, 2922169, "Orissa Province", "Orissa Province", 1, "ohm", 6477)]);

    addEntity("INDUS::adm1::raj_united_provinces", 1, iu.splitByRegimes([
      { adm_level: 1, endonym: "North-Western Provinces", geom: p_1857["North-Western Provinces"], name: "North-Western Provinces", source: src_tbl.schwartzberg_097a, t_end: uf_time.dateToTs(1877, 1, 1), t_start: uf_time.dateToTs(1836, 6, 1) },
      { adm_level: 1, endonym: "North-Western Provinces and Oudh", geom: p_1920["United Provinces of Agra and Oudh"], name: "North-Western Provinces and Oudh", source: src_tbl.british_india_1920, state_id_override: 6477, t_end: uf_time.dateToTs(1902, 3, 22), t_start: uf_time.dateToTs(1877, 1, 1) },
      { adm_level: 1, endonym: "United Provinces of Agra and Oudh", geom: p_1920["United Provinces of Agra and Oudh"], name: "United Provinces of Agra and Oudh", source: src_tbl.british_india_1920, state_id_override: 6477, t_end: uf_time.dateToTs(1947, 8, 15), t_start: uf_time.dateToTs(1902, 3, 22) }
    ], iu.RAJ_REGIMES));
    addEntity("INDUS::adm1::raj_oudh_province", 1, iu.splitByRegimes([
      { adm_level: 1, allow_large_constituent: true, endonym: adm1_endo["Kingdom of Awadh (Oudh)"], geom: p_1857["Oudh Province"], name: "Kingdom of Awadh (Oudh)", source: src_tbl.schwartzberg_097a, t_end: uf_time.dateToTs(1856, 2, 7), t_start: uf_time.dateToTs(1765, 1, 1) },
      { adm_level: 1, endonym: "Oudh Province", geom: p_1857["Oudh Province"], name: "Oudh Province", source: src_tbl.schwartzberg_097a, t_end: uf_time.dateToTs(1877, 1, 1), t_start: uf_time.dateToTs(1856, 2, 7) }
    ], iu.RAJ_REGIMES));
    addEntity("INDUS::adm1::raj_punjab_province", 1, iu.splitByRegimes([
      await ohmIv(ctx, 2857298, "Punjab Province", "Punjab Province", 1, "ohm"),
      await ohmIv(ctx, 2857297, "Punjab Province", "Punjab Province", 1, "ohm"),
      await ohmIv(ctx, 2857296, "Punjab Province", "Punjab Province", 1, "ohm"),
      await ohmIv(ctx, 2857295, "Punjab Province", "Punjab Province", 1, "ohm")
    ], iu.RAJ_REGIMES));
    addEntity("INDUS::adm1::raj_nwfp", 1, [await ohmIv(ctx, 2857278, "North-West Frontier Province", "North-West Frontier Province", 1, "ohm", 6477, "1947-08-14")]);
    addEntity("INDUS::adm1::raj_delhi_province", 1, [{
      adm_level: 1, endonym: "Delhi Province", geom: p_1920["Delhi Province"], name: "Delhi Province",
      source: src_tbl.british_india_1920, state_id_override: 6477,
      t_end: uf_time.dateToTs(1947, 8, 15), t_start: uf_time.dateToTs(1912, 10, 1)
    }]);

    let bombay_1858 = await lib.uGeoms([p_1920["Bombay Presidency"], p_1920["Sind (Bombay Presidency)"]]);
    addEntity("INDUS::adm1::raj_bombay_presidency", 1, [
      { adm_level: 1, endonym: "Bombay Presidency", geom: p_1857["Bombay Presidency"], name: "Bombay Presidency", source: src_tbl.schwartzberg_097a, state_id_override: 4717, t_end: uf_time.dateToTs(1858, 8, 2), t_start: uf_time.dateToTs(1818, 6, 3) },
      { adm_level: 1, endonym: "Bombay Presidency", geom: bombay_1858, name: "Bombay Presidency", source: src_tbl.british_india_1920, state_id_override: 6477, t_end: uf_time.dateToTs(1936, 4, 1), t_start: uf_time.dateToTs(1858, 8, 2) },
      { adm_level: 1, endonym: "Bombay Presidency", geom: p_1920["Bombay Presidency"], name: "Bombay Presidency", source: src_tbl.british_india_1920, state_id_override: 6477, t_end: uf_time.dateToTs(1947, 8, 15), t_start: uf_time.dateToTs(1936, 4, 1) }
    ]);
    addEntity("INDUS::adm1::raj_sind_province", 1, [
      { adm_level: 1, endonym: "Sind (Bombay Presidency)", geom: p_1857["Sind (Bombay Presidency)"], name: "Sind (Bombay Presidency)", source: src_tbl.schwartzberg_097a, state_id_override: 4717, t_end: uf_time.dateToTs(1858, 8, 2), t_start: uf_time.dateToTs(1843, 3, 24) },
      await ohmIv(ctx, 2857283, "Sind Province", "Sind Province", 1, "ohm", 6477, "1947-08-14")
    ]);
    addEntity("INDUS::adm1::raj_saugor_nerbudda", 1, [await ohmIv(ctx, 2923412, "Saugor and Nerbudda Territories", "Saugor and Nerbudda Territories", 1, "ohm", 4717)]);
    addEntity("INDUS::adm1::raj_nagpur_princely", 1, [
      await ohmIv(ctx, 2923410, "Princely State of Nagpur", adm1_endo["Princely State of Nagpur"], 1, "ohm", 4717),
      await ohmIv(ctx, 2923411, "Nagpur Province", "Nagpur Province", 1, "ohm", 4717)
    ]);
    addEntity("INDUS::adm1::raj_central_provinces_berar", 1, [
      await ohmIv(ctx, 2922174, "Central Provinces", "Central Provinces", 1, "ohm", 6477),
      await ohmIv(ctx, 2922175, "Central Provinces and Berar", "Central Provinces and Berar", 1, "ohm", 6477, "1947-08-15")
    ]);

    let pg_eic_1700 = await ip.polityGeomAt(defacto_idx, 4717, uf_time.dateToTs(1700, 7, 1));
    let mad_g_2961604 = await ohmG(ctx, 2961604);
    let g_mad_1700 = (pg_eic_1700 && mad_g_2961604) ? await lib.clipGeom(mad_g_2961604, pg_eic_1700) : null;
    let madras_ivs = [];
    if (g_mad_1700 && (await GeosFramework.area(g_mad_1700)) >= 0.005) {
      madras_ivs.push({
        adm_level: 1, endonym: "Madras Presidency", geom: g_mad_1700, name: "Madras Presidency",
        source: src_tbl.ohm, state_id_override: 4717, t_end: uf_time.dateToTs(1755, 1, 1), t_start: uf_time.dateToTs(1639, 3, 1)
      });
    }
    madras_ivs.push(
      await ohmIv(ctx, 2961604, "Madras Presidency", "Madras Presidency", 1, "ohm", 4717, null, "1755-01-01"),
      await ohmIv(ctx, 2961606, "Madras Presidency", "Madras Presidency", 1, "ohm", 4717),
      await ohmIv(ctx, 2961602, "Madras Presidency", "Madras Presidency", 1, "ohm"),
      await ohmIv(ctx, 2961605, "Madras Province", "Madras Province", 1, "ohm", 6477)
    );
    if (p_1858_vec["Pudukkottai State"]) {
      let g_pud = p_1858_vec["Pudukkottai State"][0];
      let ts_pud0 = uf_time.dateToTs(1801, 7, 31);
      for (let i = 0; i < madras_ivs.length; i++) {
        if (madras_ivs[i] && madras_ivs[i].geom && (madras_ivs[i].t_end === null || madras_ivs[i].t_end > ts_pud0)) {
          let m_sub = await ip.safeDiff(madras_ivs[i].geom, g_pud);
          if (m_sub && (await GeosFramework.area(m_sub)) >= 0.01) madras_ivs[i].geom = m_sub;
        }
      }
      addEntity("INDUS::adm1::pr1858_pudukkottai", 1, [{
        adm_level: 1, allow_large_constituent: true, endonym: p_1858_vec["Pudukkottai State"][1],
        geom: g_pud, name: "Pudukkottai State", source: src_tbl.india_1858_preserves || src_tbl.schwartzberg_097a,
        t_end: uf_time.dateToTs(1948, 3, 3), t_start: ts_pud0
      }]);
    }
    addEntity("INDUS::adm1::raj_madras_presidency", 1, iu.splitByRegimes(madras_ivs, iu.RAJ_REGIMES));
    addEntity("INDUS::adm1::raj_thanjavur_maratha", 1, [
      await ohmIv(ctx, 2961603, "Thanjavur Maratha Kingdom", adm1_endo["Thanjavur Maratha Kingdom"], 1, "ohm", 4717)
    ]);
    addEntity("INDUS::adm1::raj_baluchistan", 1, [await ohmIv(ctx, 2922443, "British Baluchistan", "Baluchistan Province", 1, "ohm", 6477, "1947-08-14")]);
    let ajmer_ivs = [];
    if (p_1858_vec["Ajmer-Merwara Province"]) {
      let g_ajm = p_1858_vec["Ajmer-Merwara Province"][0];
      let src_58 = src_tbl.india_1858_preserves || src_tbl.schwartzberg_097a;
      ajmer_ivs.push(
        { adm_level: 1, endonym: p_1858_vec["Ajmer-Merwara Province"][1], geom: g_ajm, name: "Ajmer-Merwara", source: src_58, state_id_override: 4717, t_end: uf_time.dateToTs(1858, 8, 2), t_start: uf_time.dateToTs(1818, 6, 25) },
        { adm_level: 1, endonym: p_1858_vec["Ajmer-Merwara Province"][1], geom: g_ajm, name: "Ajmer-Merwara", source: src_58, state_id_override: 6477, t_end: uf_time.dateToTs(1871, 4, 1), t_start: uf_time.dateToTs(1858, 8, 2) }
      );
    }
    ajmer_ivs.push(await ohmIv(ctx, 2923118, "Ajmer-Merwara", "Ajmer-Merwara", 1, "ohm", 6477, "1947-08-15"));
    addEntity("INDUS::adm1::raj_ajmer_merwara", 1, ajmer_ivs);
    addEntity("INDUS::adm1::raj_coorg", 1, iu.splitByRegimes([await ohmIv(ctx, 2921972, "Coorg Province", "Coorg Province", 1, "ohm", null, "1947-08-15")], iu.RAJ_REGIMES));
    addEntity("INDUS::adm1::raj_andaman_nicobar", 1, [await ohmIv(ctx, 2848178, "Andaman and Nicobar Islands", "Andaman and Nicobar Islands", 1, "ohm", 6477, null, "1858-08-02", true)], true);
    addEntity("INDUS::adm1::raj_khasi_jaintia", 1, [
      await ohmIv(ctx, 2923710, "Khasi and Jaintia Hills", "Khasi and Jaintia Hills", 1, "ohm", 4717, "1858-08-02"),
      await ohmIv(ctx, 2923710, "Khasi and Jaintia Hills", "Khasi and Jaintia Hills", 1, "ohm", 6477, null, "1858-08-02")
    ]);

    // 4b. britishraj_atemporal.shp
    let sf_raj_feats = await lib.loadShapefileFeatures(path.join(raw_dir, "britishindia_1948", "britishraj_atemporal.shp"));
    let brit_prov_geoms = [];
    let raj_shp_records = [];
    for (let i = 0; i < sf_raj_feats.length; i++) {
      let [d, g_raw] = sf_raj_feats[i];
      let nm = String(d.NAME_2 || "").trim();
      let tp = String(d.TYPE || "").trim();
      let po = String(d.PART_OF || "").trim();
      if (!nm || po === "Burma" || po === "Persian Gulf Residency" || nm === "Aden Protectorate" || tp === "foreign") continue;
      let g = await ip.simplifyRepair(g_raw, 0.0008);
      raj_shp_records.push([nm, tp, po, g]);
      if ((tp === "prov" || tp === "frontier") && po !== "Jammu and Kashmir" && nm !== "Bhavnagar") {
        brit_prov_geoms.push(g);
      }
    }
    let brit_mask = (brit_prov_geoms.length > 0) ? await lib.uGeoms(brit_prov_geoms) : null;
    ctx.brit_mask = brit_mask;
    ctx.raj_shp_records = raj_shp_records;

    // 4c. Pre-1872 & 1872-1947 Princely Agencies + Himalayan States
    let ts_1872_p = uf_time.dateToTs(1872, 1, 1);
    let ts_1947_p = uf_time.dateToTs(1947, 8, 15);
    let ts_1853_b = uf_time.dateToTs(1853, 5, 21);
    let hyd_1857 = await lib.uGeoms([p_1857["Hyderabad State (Nizam Dominions)"], p_1857["Berar (Hyderabad Assigned Districts)"]].filter(Boolean));
    let rajputana_1857_g = p_1857["Rajputana Agency"];
    if (rajputana_1857_g && p_1858_vec["Ajmer-Merwara Province"]) {
      let r_sub = await ip.safeDiff(rajputana_1857_g, p_1858_vec["Ajmer-Merwara Province"][0]);
      if (r_sub && (await GeosFramework.area(r_sub)) >= 0.1) rajputana_1857_g = r_sub;
    }
    let princely_1857_specs = [
      ["pr1857_rajputana", "Rajputana Agency", rajputana_1857_g, 1818, 1872],
      ["pr1857_central_india", "Central India Agency", p_1857["Central India Agency (Gwalior, Indore, Rewah)"], 1818, 1872],
      ["pr1857_bhopal", "Bhopal State", p_1857["Bhopal State"], 1818, 1872],
      ["pr1857_kathiawar_guj", "Kathiawar, Baroda and Gujarat States", p_1857["Kathiawar, Baroda and Gujarat States"], 1818, 1872],
      ["pr1857_cutch", "Cutch State", p_1857["Cutch State"], 1819, 1872],
      ["pr1857_khairpur", "Khairpur State", p_1857["Khairpur State"], 1843, 1872],
      ["pr1857_bahawalpur", "Bahawalpur State", p_1857["Bahawalpur State"], 1833, 1872],
      ["pr1857_cis_sutlej", "Cis-Sutlej and Punjab Hill States", p_1857["Cis-Sutlej and Punjab Hill States"], 1815, 1872],
      ["pr1857_jammu_kashmir", "Jammu and Kashmir", p_1857["Jammu and Kashmir"], 1846, 1872],
      ["pr1857_mysore", "Mysore State", p_1857["Mysore State"], 1799, 1872],
      ["pr1857_travancore_cochin", "Travancore and Cochin States", p_1857["Travancore and Cochin States"], 1795, 1872],
      ["pr1857_chota_orissa_trib", "Chota Nagpur and Orissa Tributary States", p_1857["Chota Nagpur and Orissa Tributary States"], 1818, 1872],
      ["pr1857_hill_tipperah", "Hill Tipperah (Tripura)", p_1857["Hill Tipperah (Tripura)"], 1818, 1872],
      ["pr1857_manipur", "Manipur State", p_1857["Manipur State"], 1826, 1872]
    ];
    if (p_1858_vec["Bastar State"] && p_1858_vec["Jeypore Estate"]) {
      let src_58_bj = src_tbl.india_1858_preserves || src_tbl.schwartzberg_097a;
      let bj_clip = p_1857["Bastar and Jeypore States"];
      let g_bas = bj_clip ? (await lib.clipGeom(p_1858_vec["Bastar State"][0], bj_clip)) || p_1858_vec["Bastar State"][0] : p_1858_vec["Bastar State"][0];
      let g_jey = bj_clip ? (await lib.clipGeom(p_1858_vec["Jeypore Estate"][0], bj_clip)) || p_1858_vec["Jeypore Estate"][0] : p_1858_vec["Jeypore Estate"][0];
      if (g_bas) {
        addEntity("INDUS::adm1::pr1858_bastar", 1, [{
          adm_level: 1, allow_large_constituent: true, endonym: p_1858_vec["Bastar State"][1],
          geom: g_bas, name: "Bastar State", source: src_58_bj,
          t_end: uf_time.dateToTs(1872, 1, 1), t_start: uf_time.dateToTs(1818, 1, 1)
        }]);
      }
      if (g_jey) {
        addEntity("INDUS::adm1::pr1858_jeypore", 1, [{
          adm_level: 1, allow_large_constituent: true, endonym: p_1858_vec["Jeypore Estate"][1],
          geom: g_jey, name: "Jeypore Estate", source: src_58_bj,
          t_end: uf_time.dateToTs(1872, 1, 1), t_start: uf_time.dateToTs(1818, 1, 1)
        }]);
      }
    } else if (p_1857["Bastar and Jeypore States"]) {
      princely_1857_specs.push(["pr1857_bastar_jeypore", "Bastar and Jeypore States", p_1857["Bastar and Jeypore States"], 1818, 1872]);
    }
    for (let i = 0; i < princely_1857_specs.length; i++) {
      let [slug_p, nm_p, gp_p, y0_p, y1_p] = princely_1857_specs[i];
      if (gp_p) {
        addEntity(`INDUS::adm1::${slug_p}`, 1, [{
          adm_level: 1, allow_large_constituent: true, endonym: adm1_endo[nm_p], geom: gp_p, name: nm_p,
          source: src_tbl.schwartzberg_097a, t_end: uf_time.dateToTs(y1_p, 1, 1), t_start: uf_time.dateToTs(y0_p, 1, 1)
        }]);
      }
    }
    addEntity("INDUS::adm1::pr1857_hyderabad", 1, [
      { adm_level: 1, allow_large_constituent: true, endonym: adm1_endo["Hyderabad State (Nizam Dominions)"], geom: hyd_1857, name: "Hyderabad State (Nizam Dominions)", source: src_tbl.schwartzberg_097a, t_end: ts_1853_b, t_start: uf_time.dateToTs(1800, 1, 1) },
      { adm_level: 1, allow_large_constituent: true, endonym: adm1_endo["Hyderabad State (Nizam Dominions)"], geom: p_1857["Hyderabad State (Nizam Dominions)"], name: "Hyderabad State (Nizam Dominions)", source: src_tbl.schwartzberg_097a, t_end: ts_1872_p, t_start: ts_1853_b }
    ]);

    let rajputana_1920_g = await lib.uGeoms(["Rajputana Agency", "Banswara-Jhalawar Enclave", "Sironj Enclave (Tonk State)"].map(function (k) { return p_1920[k]; }).filter(Boolean));
    let princely_1920_specs = [
      ["pr1920_hyderabad", "Hyderabad State (Nizam Dominions)", p_1920["Hyderabad State (Nizam Dominions)"]],
      ["pr1920_mysore", "Mysore State", p_1920["Mysore State"]],
      ["pr1920_jammu_kashmir", "Jammu and Kashmir", p_1920["Jammu and Kashmir"]],
      ["pr1920_rajputana", "Rajputana Agency", rajputana_1920_g],
      ["pr1920_central_india", "Central India Agency", p_1920["Central India Agency"]],
      ["pr1920_baroda_guj", "Baroda and Gujarat States", p_1920["Baroda and Gujarat States"]],
      ["pr1920_kathiawar", "Kathiawar and Western India States", p_1920["Kathiawar and Western India States"]],
      ["pr1920_kutch", "Kutch State", p_1920["Kutch State"]],
      ["pr1920_bahawalpur", "Bahawalpur State", p_1920["Bahawalpur State"]],
      ["pr1920_punjab_states", "Punjab States (Patiala, Phulkian and Hill States)", p_1920["Punjab States (Patiala, Phulkian and Hill States)"]],
      ["pr1920_baluch_states", "Baluchistan States (Kalat, Las Bela, Kharan)", p_1920["Baluchistan States (Kalat, Las Bela, Kharan)"]],
      ["pr1920_travancore", "Travancore State", p_1920["Travancore State"]],
      ["pr1920_cochin", "Cochin State", p_1920["Cochin State"]],
      ["pr1920_manipur", "Manipur State", p_1920["Manipur State"]],
      ["pr1920_cooch_behar", "Cooch Behar State", p_1920["Cooch Behar State"]],
      ["pr1920_tripura", "Tripura (Hill Tipperah)", p_1920["Tripura (Hill Tipperah)"]]
    ];
    for (let i = 0; i < princely_1920_specs.length; i++) {
      let [slug_p, nm_p, gp_p] = princely_1920_specs[i];
      if (gp_p) {
        addEntity(`INDUS::adm1::${slug_p}`, 1, [{
          adm_level: 1, allow_large_constituent: true, endonym: adm1_endo[nm_p], geom: gp_p, name: nm_p,
          source: src_tbl.british_india_1920, t_end: ts_1947_p, t_start: ts_1872_p
        }]);
      }
    }

    let npl_whole_g = (await lib.uGeoms(Object.values(geoms.npl_provs))) || p_1920["Kingdom of Nepal"];
    let btn_whole_g = (await lib.uGeoms(geoms.btn_adm1.map(function (u) { return u.geometry; }))) || p_1920["Kingdom of Bhutan"];
    let skm_whole_g = p_1920["Kingdom of Sikkim"] || p_1857["Kingdom of Sikkim"];
    if (npl_whole_g) {
      addEntity("INDUS::adm1::kingdom_of_nepal", 1, [{
        adm_level: 1, allow_large_constituent: true, endonym: adm1_endo["Kingdom of Nepal"], geom: npl_whole_g,
        name: "Kingdom of Nepal", source: src_tbl.british_india_1920,
        t_end: uf_time.dateToTs(1961, 4, 13), t_start: uf_time.dateToTs(1768, 1, 1)
      }]);
    }
    if (btn_whole_g) {
      addEntity("INDUS::adm1::kingdom_of_bhutan", 1, [{
        adm_level: 1, allow_large_constituent: true, endonym: adm1_endo["Kingdom of Bhutan"], geom: btn_whole_g,
        name: "Kingdom of Bhutan", source: `${src_tbl.british_india_1920}; ${src_tbl.geoboundaries_btn}`,
        t_end: uf_time.dateToTs(1992, 1, 1), t_start: uf_time.dateToTs(1768, 1, 1)
      }]);
    }
    if (skm_whole_g) {
      addEntity("INDUS::adm1::kingdom_of_sikkim", 1, [{
        adm_level: 1, allow_large_constituent: true, endonym: adm1_endo["Kingdom of Sikkim"], geom: skm_whole_g,
        name: "Kingdom of Sikkim", source: src_tbl.british_india_1920,
        t_end: uf_time.dateToTs(1975, 5, 16), t_start: uf_time.dateToTs(1817, 1, 1)
      }]);
    }

    let frontier_map = tbls.FRONTIER_MAP;
    for (let i = 0; i < raj_shp_records.length; i++) {
      let [nm, tp, po, g] = raj_shp_records[i];
      if (nm === "Berar") {
        let g_had_58 = p_1858_vec["Berar (Hyderabad Assigned Districts)"] ? p_1858_vec["Berar (Hyderabad Assigned Districts)"][0] : g;
        let src_had_58 = p_1858_vec["Berar (Hyderabad Assigned Districts)"] ? (src_tbl.india_1858_preserves || src_tbl.british_india_hgis) : src_tbl.british_india_hgis;
        addEntity("INDUS::adm1::raj_berar_assigned", 1, [
          { adm_level: 1, endonym: adm1_endo["Berar (Hyderabad Assigned Districts)"], geom: g_had_58, name: "Berar (Hyderabad Assigned Districts)", source: src_had_58, state_id_override: 4717, t_end: uf_time.dateToTs(1858, 8, 2), t_start: uf_time.dateToTs(1853, 5, 21) },
          { adm_level: 1, endonym: adm1_endo["Berar (Hyderabad Assigned Districts)"], geom: g_had_58, name: "Berar (Hyderabad Assigned Districts)", source: src_had_58, state_id_override: 6477, t_end: uf_time.dateToTs(1860, 12, 1), t_start: uf_time.dateToTs(1858, 8, 2) },
          { adm_level: 1, endonym: adm1_endo["Berar (Hyderabad Assigned Districts)"], geom: g, name: "Berar (Hyderabad Assigned Districts)", source: src_tbl.british_india_hgis, state_id_override: 6477, t_end: uf_time.dateToTs(1903, 10, 1), t_start: uf_time.dateToTs(1860, 12, 1) }
        ]);
      } else if (frontier_map[nm] && po !== "Jammu and Kashmir") {
        let [ag_nm, y0] = frontier_map[nm];
        addEntity(`INDUS::adm1::raj_ag_${iu.normKey(ag_nm)}`, 1, [{
          adm_level: 1, endonym: adm1_endo[ag_nm], geom: g, name: ag_nm,
          source: src_tbl.british_india_hgis, state_id_override: 6477,
          t_end: uf_time.dateToTs(1947, 8, 15), t_start: uf_time.dateToTs(y0, 1, 1)
        }]);
      }
    }

    // 5. Ceylon / Sri Lanka ADM1
    let ts_lka_ind = uf_time.dateToTs(1948, 2, 4);
    for (let i = 0; i < tbls.lka_prov_ohm.length; i++) {
      let [p_nm, segs] = tbls.lka_prov_ohm[i];
      let ivs = [];
      for (let x = 0; x < segs.length; x++) {
        let [oid, s_ov, e_ov] = segs[x];
        let pr = ohm_by_id[oid].properties || {};
        let t0 = iu.parseOhmTs(s_ov || pr.start_date, false);
        let t1 = iu.parseOhmTs((e_ov !== undefined && e_ov !== null) ? e_ov : pr.end_date, true);
        let g = await ohmG(ctx, oid);
        if (t0 < ts_lka_ind && t1 > ts_lka_ind) {
          ivs.push(
            { adm_level: 1, endonym: p_nm, geom: g, is_island: true, name: p_nm, source: src_tbl.ohm, t_end: ts_lka_ind, t_start: t0 },
            { adm_level: 1, endonym: adm1_endo[p_nm], geom: g, is_island: true, name: p_nm, source: src_tbl.ohm, t_end: t1, t_start: ts_lka_ind }
          );
        } else {
          let endo = (t1 <= ts_lka_ind) ? p_nm : adm1_endo[p_nm];
          ivs.push({ adm_level: 1, endonym: endo, geom: g, is_island: true, name: p_nm, source: src_tbl.ohm, t_end: t1, t_start: t0 });
        }
      }
      addEntity(`INDUS::adm1::lka_${iu.normKey(p_nm)}`, 1, iu.splitByRegimes(ivs, iu.LKA_REGIMES), true);
    }

    // 6. Post-1947 India States & UTs ADM1
    let ind_parts = geoms.ind_parts;
    let ne10_path = path.join(lib.SVEA_ROOT, "histmap", "1.data_raw", "population_regional", "_shared", "gis_cache", "ne_10m_admin_0_countries.geojson");
    let ne_mdv = null;
    let ne_lak = null;
    if (fs.existsSync(ne10_path)) {
      let ne_feats = JSON.parse(fs.readFileSync(ne10_path, "utf8")).features || [];
      let lak_box = GeosFramework.makeBox(71.0, 8.0, 75.0, 13.0);
      for (let i = 0; i < ne_feats.length; i++) {
        let ft = ne_feats[i];
        let iso_ne = ft.properties.ISO_A3 || ft.properties.ADM0_A3;
        if (iso_ne === "MDV") {
          ne_mdv = await lib.repairGeom(ft.geometry);
        } else if (iso_ne === "IND") {
          let g_ind = await lib.repairGeom(ft.geometry);
          if (g_ind) ne_lak = await lib.clipGeom(g_ind, lak_box);
        }
      }
    }
    let ts_2000_c = uf_time.dateToTs(2000, 7, 1);
    let df_mdv = await ip.polityGeomAt(defacto_idx, 7507, ts_2000_c);
    let df_lak_raw = await ip.polityGeomAt(defacto_idx, 7365, ts_2000_c);
    let df_lak = df_lak_raw ? await lib.clipGeom(df_lak_raw, GeosFramework.makeBox(71.0, 8.0, 75.0, 13.0)) : null;
    let mdv_land = await lib.uGeoms([ne_mdv, df_mdv].filter(Boolean));
    let lak_land = await lib.uGeoms([ne_lak, df_lak, await ohmG(ctx, 2921735)].filter(Boolean));

    let india_adm1_specs = [
      ["in_uttar_pradesh", false, [
        { adm_level: 1, endonym: adm1_endo["United Provinces"], geom: await ohmG(ctx, 2921762), name: "United Provinces", source: src_tbl.ohm, state_id_override: 7336, t_end: uf_time.dateToTs(1950, 1, 24), t_start: uf_time.dateToTs(1947, 8, 15) },
        await ohmIv(ctx, 2921762, "Uttar Pradesh"),
        await ohmIv(ctx, 2923784, "Uttar Pradesh")
      ]],
      ["in_uttarakhand", false, [await ohmIv(ctx, 2921761, "Uttarakhand")]],
      ["in_bihar", false, [await ohmIv(ctx, 2923742, "Bihar", null, 1, "ohm", 7336), await ohmIv(ctx, 2923741, "Bihar"), await ohmIv(ctx, 2921751, "Bihar")]],
      ["in_jharkhand", false, [await ohmIv(ctx, 2921745, "Jharkhand")]],
      ["in_west_bengal", false, [await ohmIv(ctx, 2921760, "West Bengal"), await ohmIv(ctx, 2923743, "West Bengal")]],
      ["in_odisha", false, [await ohmIv(ctx, 2922168, "Orissa"), await ohmIv(ctx, 2921768, "Odisha")]],
      ["in_assam", false, [await ohmIv(ctx, 2923711, "Assam Province", adm1_endo.Assam, 1, "ohm", 7336, null, "1947-08-15"), await ohmIv(ctx, 2921752, "Assam"), await ohmIv(ctx, 2923685, "Assam"), await ohmIv(ctx, 2923678, "Assam")]],
      ["in_nagaland", false, [await ohmIv(ctx, 2921769, "Nagaland")]],
      ["in_meghalaya", false, [await ohmIv(ctx, 2921771, "Meghalaya")]],
      ["in_manipur", false, [await ohmIv(ctx, 2923680, "Manipur"), await ohmIv(ctx, 2921772, "Manipur")]],
      ["in_tripura", false, [await ohmIv(ctx, 2923674, "Tripura"), await ohmIv(ctx, 2921763, "Tripura")]],
      ["in_mizoram", false, [await ohmIv(ctx, 2923679, "Mizoram"), await ohmIv(ctx, 2921770, "Mizoram")]],
      ["in_arunachal_pradesh", false, [await ohmIv(ctx, 2923684, "Arunachal Pradesh"), await ohmIv(ctx, 2921753, "Arunachal Pradesh")]],
      ["in_sikkim", false, [await ohmIv(ctx, 2921765, "Sikkim")]],
      ["in_madhya_pradesh", false, [await ohmIv(ctx, 2923783, "Central Provinces and Berar", adm1_endo["Central Provinces and Berar (India)"], 1, "ohm", 7336, null, "1947-08-15"), await ohmIv(ctx, 2922155, "Madhya Pradesh"), await ohmIv(ctx, 2921774, "Madhya Pradesh")]],
      ["in_chhattisgarh", false, [await ohmIv(ctx, 2921750, "Chhattisgarh")]],
      ["in_madhya_bharat", false, [await ohmIv(ctx, 2922147, "Madhya Bharat", null, 1, "ohm", null, null, "1948-06-15")]],
      ["in_vindhya_pradesh", false, [await ohmIv(ctx, 2922118, "Union of Baghelkhand and Bundelkhand States"), await ohmIv(ctx, 2922117, "Vindhya Pradesh")]],
      ["in_bhopal", false, [await ohmIv(ctx, 2922133, "Bhopal")]],
      ["in_rajasthan", false, [await ohmIv(ctx, 2921766, "Rajasthan", null, 1, "ohm", null, null, "1948-03-25"), await ohmIv(ctx, 2922131, "Rajasthan")]],
      ["in_ajmer", false, [await ohmIv(ctx, 2923119, "Ajmer", null, 1, "ohm", null, null, "1947-08-15")]],
      ["in_bombay", false, [await ohmIv(ctx, 2922010, "Bombay", null, 1, "ohm", null, null, "1947-08-15"), await ohmIv(ctx, 2922007, "Bombay")]],
      ["in_maharashtra", false, [await ohmIv(ctx, 2921773, "Maharashtra")]],
      ["in_gujarat", false, [await ohmIv(ctx, 2921748, "Gujarat")]],
      ["in_saurashtra", false, [await ohmIv(ctx, 2922113, "Saurashtra"), await ohmIv(ctx, 2922112, "Saurashtra")]],
      ["in_kutch", false, [await ohmIv(ctx, 2922110, "Kutch", null, 1, "ohm", null, null, "1949-01-01")]],
      ["in_punjab", false, [await ohmIv(ctx, 2923768, "East Punjab"), await ohmIv(ctx, 2923767, "East Punjab"), await ohmIv(ctx, 2923769, "East Punjab"), await ohmIv(ctx, 2923770, "Punjab"), await ohmIv(ctx, 2923780, "Punjab"), await ohmIv(ctx, 2921767, "Punjab")]],
      ["in_haryana", false, [await ohmIv(ctx, 2921747, "Haryana")]],
      ["in_chandigarh", false, [await ohmIv(ctx, 2921759, "Chandigarh")]],
      ["in_pepsu", false, [await ohmIv(ctx, 2923771, "Patiala and East Punjab States Union")]],
      ["in_himachal_pradesh", false, [await ohmIv(ctx, 2923772, "Punjab Hill States Union"), await ohmIv(ctx, 2923766, "Himachal Pradesh"), await ohmIv(ctx, 2923774, "Himachal Pradesh"), await ohmIv(ctx, 2923779, "Himachal Pradesh"), await ohmIv(ctx, 2921746, "Himachal Pradesh")]],
      ["in_bilaspur", false, [await ohmIv(ctx, 2923776, "Bilaspur"), await ohmIv(ctx, 2923775, "Bilaspur")]],
      ["in_delhi", false, [
        { adm_level: 1, endonym: adm1_endo.Delhi, geom: await ohmG(ctx, 2921757), name: "Delhi", source: src_tbl.ohm, state_id_override: 7336, t_end: uf_time.dateToTs(1956, 11, 1), t_start: uf_time.dateToTs(1947, 8, 15) },
        await ohmIv(ctx, 2921757, "Delhi")
      ]],
      ["in_jammu_and_kashmir", false, [await ohmIv(ctx, 2922314, "Jammu and Kashmir", null, 1, "ohm", 7336), await ohmIv(ctx, 2922313, "Jammu and Kashmir"), await ohmIv(ctx, 2921756, "Jammu and Kashmir")]],
      ["in_ladakh", false, [await ohmIv(ctx, 2921755, "Ladakh")]],
      ["in_hyderabad", false, [await ohmIv(ctx, 2922157, "Hyderabad", null, 1, "ohm", 7336), await ohmIv(ctx, 2921810, "Hyderabad")]],
      ["in_andhra_pradesh", false, [await ohmIv(ctx, 2921808, "Andhra"), await ohmIv(ctx, 2921809, "Andhra Pradesh"), await ohmIv(ctx, 2921754, "Andhra Pradesh")]],
      ["in_telangana", false, [await ohmIv(ctx, 2921764, "Telangana")]],
      ["in_tamil_nadu", false, [await ohmIv(ctx, 2921811, "Madras"), await ohmIv(ctx, 2921812, "Madras"), await ohmIv(ctx, 2921736, "Madras"), await ohmIv(ctx, 2921738, "Madras"), await ohmIv(ctx, 2921661, "Tamil Nadu")]],
      ["in_kerala", false, [await ohmIv(ctx, 2922414, "Kingdom of Travancore", adm1_endo["Kingdom of Travancore"]), await ohmIv(ctx, 2921737, "Travancore-Cochin"), await ohmIv(ctx, 2921739, "Kerala")]],
      ["in_karnataka", false, [await ohmIv(ctx, 2922159, "Mysore"), await ohmIv(ctx, 2921977, "Mysore"), await ohmIv(ctx, 2921744, "Mysore"), await ohmIv(ctx, 2921978, "Karnataka")]],
      ["in_coorg", false, [await ohmIv(ctx, 2921973, "Coorg")]],
      ["in_goa", false, [await ohmIv(ctx, 2922013, "Goa, Daman and Diu"), await ohmIv(ctx, 2921749, "Goa")]],
      ["in_daman_and_diu", false, [await ohmIv(ctx, 2922011, "Daman and Diu")]],
      ["in_dadra_and_nagar_haveli", false, [
        { adm_level: 1, endonym: adm1_endo["Dadra and Nagar Haveli"], geom: ind_parts.dnh, name: "Dadra and Nagar Haveli", source: src_tbl.datameet_india, t_end: uf_time.dateToTs(2020, 1, 26), t_start: uf_time.dateToTs(1961, 8, 11) },
        await ohmIv(ctx, 2921758, "Dadra and Nagar Haveli and Daman and Diu")
      ]],
      ["in_puducherry", false, [await ohmIv(ctx, 2921659, "Puducherry", null, 1, "ohm", null, null, "1954-11-01"), await ohmIv(ctx, 2921658, "Puducherry"), await ohmIv(ctx, 2921660, "Puducherry")]],
      ["in_andaman_and_nicobar", true, [
        { adm_level: 1, endonym: adm1_endo["Andaman and Nicobar Islands (India)"], geom: await ohmG(ctx, 2921693), is_island: true, name: "Andaman and Nicobar Islands", source: src_tbl.ohm, t_end: uf_time.dateToTs(1956, 1, 1), t_start: uf_time.dateToTs(1947, 8, 15) },
        await ohmIv(ctx, 2921693, "Andaman and Nicobar Islands", adm1_endo["Andaman and Nicobar Islands (India)"], 1, "ohm", null, null, null, true)
      ]],
      ["in_lakshadweep", true, [{
        adm_level: 1, endonym: adm1_endo.Lakshadweep, geom: lak_land || (await ohmG(ctx, 2921735)),
        is_island: true, name: "Lakshadweep", source: `${src_tbl.ohm}; ${src_tbl.datameet_india}`,
        t_end: null, t_start: uf_time.dateToTs(1956, 11, 1)
      }]]
    ];
    for (let i = 0; i < india_adm1_specs.length; i++) {
      let [slug, is_isl, ivs] = india_adm1_specs[i];
      addEntity(`INDUS::adm1::${slug}`, 1, iu.splitByRegimes(ivs, iu.IND_REGIMES), is_isl, is_isl);
    }

    // 7. Pakistan ADM1
    addEntity("INDUS::adm1::pak_punjab", 1, iu.splitByRegimes([await ohmIv(ctx, 2857301, "West Punjab"), await ohmIv(ctx, 2857294, "Punjab (Pakistan)"), await ohmIv(ctx, 2857302, "Punjab (Pakistan)")], iu.PAK_REGIMES));
    addEntity("INDUS::adm1::pak_sindh", 1, iu.splitByRegimes([await ohmIv(ctx, 2857283, "Sindh", null, 1, "ohm", null, null, "1947-08-14"), await ohmIv(ctx, 2857304, "Sindh"), await ohmIv(ctx, 2857284, "Sindh"), await ohmIv(ctx, 2857285, "Sindh")], iu.PAK_REGIMES));
    addEntity("INDUS::adm1::pak_karachi_fct", 1, iu.splitByRegimes([await ohmIv(ctx, 2857305, "Karachi Federal Capital Territory")], iu.PAK_REGIMES));
    addEntity("INDUS::adm1::pak_kpk", 1, iu.splitByRegimes([await ohmIv(ctx, 2857278, "North-West Frontier Province (Pakistan)", null, 1, "ohm", null, null, "1947-08-14"), await ohmIv(ctx, 2857279, "North-West Frontier Province (Pakistan)"), await ohmIv(ctx, 2857280, "Khyber Pakhtunkhwa", null, 1, "ohm", null, null, "2010-04-19"), await ohmIv(ctx, 2857270, "Khyber Pakhtunkhwa")], iu.PAK_REGIMES));
    addEntity("INDUS::adm1::pak_fata", 1, iu.splitByRegimes([await ohmIv(ctx, 2857275, "Federally Administered Tribal Areas")], iu.PAK_REGIMES));
    addEntity("INDUS::adm1::pak_balochistan", 1, iu.splitByRegimes([await ohmIv(ctx, 2922443, "Balochistan", null, 1, "ohm", null, null, "1947-08-14"), await ohmIv(ctx, 2857286, "Balochistan")], iu.PAK_REGIMES));
    addEntity("INDUS::adm1::pak_baluchistan_states", 1, iu.splitByRegimes([await ohmIv(ctx, 2922442, "Baluchistan States Union")], iu.PAK_REGIMES));
    addEntity("INDUS::adm1::pak_kalat_post1948", 1, iu.splitByRegimes([await ohmIv(ctx, 2922432, "Khanate of Kalat")], iu.PAK_REGIMES));
    addEntity("INDUS::adm1::pak_kharan_post1948", 1, iu.splitByRegimes([await ohmIv(ctx, 2922434, "Princely State of Kharan")], iu.PAK_REGIMES));
    addEntity("INDUS::adm1::pak_makran_post1948", 1, iu.splitByRegimes([await ohmIv(ctx, 2922437, "Princely State of Makran")], iu.PAK_REGIMES));
    addEntity("INDUS::adm1::pak_west_pakistan", 1, iu.splitByRegimes([await ohmIv(ctx, 2857277, "West Pakistan", null, 1, "ohm", null, null, null, false, true), await ohmIv(ctx, 2920521, "West Pakistan", null, 1, "ohm", null, null, null, false, true), await ohmIv(ctx, 2857303, "West Pakistan", null, 1, "ohm", null, null, null, false, true), await ohmIv(ctx, 2857306, "West Pakistan", null, 1, "ohm", null, null, null, false, true)], iu.PAK_REGIMES));
    addEntity("INDUS::adm1::pak_east_pakistan", 1, iu.splitByRegimes([await ohmIv(ctx, 2922323, "East Bengal", null, 1, "ohm", 7335, null, "1947-08-14"), await ohmIv(ctx, 2922322, "East Pakistan")], iu.PAK_REGIMES));
    addEntity("INDUS::adm1::pak_islamabad", 1, iu.splitByRegimes([await ohmIv(ctx, 2857307, "Islamabad Capital Territory")], iu.PAK_REGIMES));
    addEntity("INDUS::adm1::pak_azad_kashmir", 1, [
      { adm_level: 1, endonym: adm1_endo["Azad Kashmir"], geom: await ohmG(ctx, 2922325), name: "Azad Kashmir", source: src_tbl.ohm, state_id_override: 7335, t_end: uf_time.dateToTs(1956, 3, 23), t_start: uf_time.dateToTs(1947, 10, 24) },
      { adm_level: 1, endonym: adm1_endo["Azad Kashmir"], geom: await ohmG(ctx, 2922325), name: "Azad Kashmir", source: src_tbl.ohm, state_id_override: 7399, t_end: uf_time.dateToTs(2026, 1, 2), t_start: uf_time.dateToTs(1956, 3, 23) }
    ]);
    addEntity("INDUS::adm1::pak_gilgit_baltistan", 1, iu.splitByRegimes([
      { adm_level: 1, endonym: adm1_endo.Gilgit, geom: await ohmG(ctx, 2922319), name: "Gilgit", source: src_tbl.ohm, state_id_override: 7335, t_end: uf_time.dateToTs(1949, 1, 1), t_start: uf_time.dateToTs(1947, 10, 26) },
      { adm_level: 1, endonym: adm1_endo.Gilgit, geom: await ohmG(ctx, 2922320), name: "Gilgit", source: src_tbl.ohm, state_id_override: 7335, t_end: uf_time.dateToTs(1956, 3, 23), t_start: uf_time.dateToTs(1949, 1, 1) },
      { adm_level: 1, endonym: adm1_endo.Gilgit, geom: await ohmG(ctx, 2922320), name: "Gilgit", source: src_tbl.ohm, state_id_override: 7399, t_end: uf_time.dateToTs(1972, 8, 1), t_start: uf_time.dateToTs(1956, 3, 23) },
      await ohmIv(ctx, 2922320, "Northern Areas"),
      await ohmIv(ctx, 2926484, "Northern Areas"),
      await ohmIv(ctx, 2922321, "Gilgit-Baltistan")
    ], iu.PAK_REGIMES));
    addEntity("INDUS::adm1::pak_hunza_post1947", 1, iu.splitByRegimes([await ohmIv(ctx, 2926485, "Princely State of Hunza")], iu.PAK_REGIMES));
    addEntity("INDUS::adm1::pak_nagar_post1947", 1, iu.splitByRegimes([await ohmIv(ctx, 2926490, "Princely State of Nagar")], iu.PAK_REGIMES));

    // 8. Bangladesh ADM1
    let bdivs = geoms.bgd_divs;
    let bgd_div_pairs = [
      ["bgd_dhaka_div", "Dhaka Division", ["Dhaka", "Mymensingh"], [2015, 9, 14], "bgd_mymensingh_div", "Mymensingh Division", "Mymensingh"],
      ["bgd_chittagong_div", "Chittagong Division", ["Chittagong", "Sylhet"], [1995, 8, 1], "bgd_sylhet_div", "Sylhet Division", "Sylhet"],
      ["bgd_rajshahi_div", "Rajshahi Division", ["Rajshahi", "Rangpur"], [2010, 1, 25], "bgd_rangpur_div", "Rangpur Division", "Rangpur"],
      ["bgd_khulna_div", "Khulna Division", ["Khulna", "Barisal"], [1993, 1, 1], "bgd_barisal_div", "Barisal Division", "Barisal"]
    ];
    for (let i = 0; i < bgd_div_pairs.length; i++) {
      let [u_p, nm_p, pair_ks, [sy, sm, sd], u_c, nm_c, k_c] = bgd_div_pairs[i];
      let ts_split = uf_time.dateToTs(sy, sm, sd);
      addEntity(`INDUS::adm1::${u_p}`, 1, [
        { adm_level: 1, endonym: adm1_endo[nm_p], geom: await lib.uGeoms([bdivs[pair_ks[0]], bdivs[pair_ks[1]]]), name: nm_p, source: src_tbl.geoboundaries_bgd, state_id_override: 7522, t_end: ts_split, t_start: uf_time.dateToTs(1971, 12, 16) },
        { adm_level: 1, endonym: adm1_endo[nm_p], geom: bdivs[pair_ks[0]], name: nm_p, source: src_tbl.geoboundaries_bgd, state_id_override: 7522, t_end: null, t_start: ts_split }
      ]);
      addEntity(`INDUS::adm1::${u_c}`, 1, [{
        adm_level: 1, endonym: adm1_endo[nm_c], geom: bdivs[k_c], name: nm_c,
        source: src_tbl.geoboundaries_bgd, state_id_override: 7522, t_end: null, t_start: ts_split
      }]);
    }

    // 9. Nepal ADM1, Bhutan, Maldives
    let npl_by_nm = {};
    for (let i = 0; i < geoms.npl_adm2.length; i++) {
      npl_by_nm[geoms.npl_adm2[i].name] = geoms.npl_adm2[i].geometry;
    }
    let s_npl_html = fs.readFileSync(path.join(raw_dir, "statoids_npl.html"), "utf8");
    let npl_zones_map = {};
    let npl_fix = tbls.NPL_STATOIDS_FIX;
    let $npl = lib.loadHtml(s_npl_html);
    $npl("tr").each(function (_i, tr) {
      let tds = $npl(tr).find("td").map(function (_j, td) { return $npl(td).text().trim(); }).get();
      if (tds.length >= 11 && tds[1].startsWith("NP.")) {
        let d_raw_n = npl_fix[tds[0]] || tds[0];
        let z_raw_n = tds[10];
        if (npl_by_nm[d_raw_n]) {
          if (!npl_zones_map[z_raw_n]) npl_zones_map[z_raw_n] = [];
          npl_zones_map[z_raw_n].push(npl_by_nm[d_raw_n]);
        }
      }
    });
    for (let z_nm_n of Object.keys(npl_zones_map).sort()) {
      let z_disp = `${z_nm_n} Zone`;
      let g_zn = await ip.simplifyRepair(await lib.uGeoms(npl_zones_map[z_nm_n]), 0.0008);
      if (g_zn) {
        addEntity(`INDUS::adm1::npl_zone_${iu.normKey(z_nm_n)}`, 1, [{
          adm_level: 1, endonym: adm1_endo[z_disp], geom: g_zn, name: z_disp,
          source: `${src_tbl.statoids_npl}; ${src_tbl.geoboundaries_npl}`, state_id_override: 5454,
          t_end: uf_time.dateToTs(1972, 6, 28), t_start: uf_time.dateToTs(1961, 4, 13)
        }]);
      }
    }

    for (let [k, g] of Object.entries(geoms.npl_dev)) {
      let nm = `${k} Development Region`;
      addEntity(`INDUS::adm1::npl_dev_${iu.normKey(k)}`, 1, [
        { adm_level: 1, endonym: adm1_endo[nm], geom: g, name: nm, source: src_tbl.geoboundaries_npl, state_id_override: 5454, t_end: uf_time.dateToTs(2008, 5, 28), t_start: uf_time.dateToTs(1972, 6, 28) },
        { adm_level: 1, endonym: adm1_endo[nm], geom: g, name: nm, source: src_tbl.geoboundaries_npl, state_id_override: 7747, t_end: uf_time.dateToTs(2015, 9, 20), t_start: uf_time.dateToTs(2008, 5, 28) }
      ]);
    }
    for (let [k, g] of Object.entries(geoms.npl_provs)) {
      let nm = `${k} Province`;
      addEntity(`INDUS::adm1::npl_prov_${iu.normKey(k)}`, 1, [{
        adm_level: 1, endonym: adm1_endo[nm], geom: g, name: nm,
        source: src_tbl.geoboundaries_npl, state_id_override: 7747, t_end: null, t_start: uf_time.dateToTs(2015, 9, 20)
      }]);
    }
    for (let i = 0; i < geoms.btn_adm1.length; i++) {
      let u = geoms.btn_adm1[i];
      let clean_nm = (u.name === "Thimpu") ? "Thimphu Dzongkhag" : `${u.name} Dzongkhag`;
      addEntity(`INDUS::adm1::btn_${iu.normKey(clean_nm)}`, 1, [{
        adm_level: 1, endonym: adm1_endo[clean_nm], geom: u.geometry, name: clean_nm,
        source: src_tbl.geoboundaries_btn, state_id_override: 4776, t_end: null, t_start: uf_time.dateToTs(1992, 1, 1)
      }]);
    }

    let mdv_atolls = [];
    let mdv_buf = mdv_land ? await GeosFramework.buffer(mdv_land, 0.008, 4) : null;
    for (let i = 0; i < (ctx.mdv_gj.features || []).length; i++) {
      let f = ctx.mdv_gj.features[i];
      let raw_nm = f.properties.shapeName;
      let clean_nm = (raw_nm === "Malé") ? "Malé" : `${raw_nm} Atoll`;
      let g = await lib.repairGeom(f.geometry);
      if (!g) continue;
      if ((await GeosFramework.area(g)) > 0.01 && mdv_land) {
        let g_clip = await lib.clipGeom(g, mdv_land);
        if (!g_clip && mdv_buf) g_clip = await lib.clipGeom(g, mdv_buf);
        if (g_clip) g = g_clip;
      }
      mdv_atolls.push([raw_nm, clean_nm, g]);
    }

    if (mdv_land && mdv_atolls.length > 0) {
      let cov_mdv = await lib.uGeoms(mdv_atolls.map(function (x) { return x[2]; }));
      let cov_buf = cov_mdv ? await GeosFramework.buffer(cov_mdv, 0.002, 4) : null;
      let uncov_mdv = cov_buf ? await ip.safeDiff(mdv_land, cov_buf) : null;
      if (uncov_mdv) {
        let parts_u = (uncov_mdv.type === "MultiPolygon")
          ? uncov_mdv.coordinates.map(function (coords) { return { coordinates: coords, type: "Polygon" }; })
          : [uncov_mdv];
        for (let i = 0; i < parts_u.length; i++) {
          let pu = parts_u[i];
          let best_i = -1;
          let best_d = 999.0;
          for (let x = 0; x < mdv_atolls.length; x++) {
            let d = await GeosFramework.distance(pu, mdv_atolls[x][2]);
            if (d < best_d) {
              best_d = d;
              best_i = x;
            }
          }
          if (best_i >= 0 && best_d <= 0.35) {
            mdv_atolls[best_i][2] = (await lib.uGeoms([mdv_atolls[best_i][2], pu])) || mdv_atolls[best_i][2];
          }
        }
      }
    }

    if (mdv_land) {
      addEntity("INDUS::adm1::mdv_sultanate_pre1968", 1, [{
        adm_level: 1, allow_large_constituent: true, allow_remote: true,
        endonym: adm1_endo["Sultanate of the Maldives"], geom: mdv_land, is_island: true,
        name: "Sultanate of the Maldives", source: `${src_tbl.maldives_hgis}; ${src_tbl.geoboundaries_mdv}`,
        t_end: uf_time.dateToTs(1968, 11, 11), t_start: uf_time.dateToTs(-600, 1, 1)
      }], true, true);
    }
    for (let i = 0; i < mdv_atolls.length; i++) {
      let [raw_nm, clean_nm, g] = mdv_atolls[i];
      if (g) {
        addEntity(`INDUS::adm1::mdv_${iu.normKey(raw_nm)}`, 1, [
          { adm_level: 1, allow_remote: true, endonym: adm1_endo[clean_nm], geom: g, is_island: true, name: clean_nm, source: src_tbl.geoboundaries_mdv, state_id_override: 7479, t_end: uf_time.dateToTs(1970, 1, 1), t_start: uf_time.dateToTs(1968, 11, 11) },
          { adm_level: 1, allow_remote: true, endonym: adm1_endo[clean_nm], geom: g, is_island: true, name: clean_nm, source: src_tbl.geoboundaries_mdv, state_id_override: 7507, t_end: null, t_start: uf_time.dateToTs(1970, 1, 1) }
        ], true, true);
      }
    }

    ctx.ohmG = ohmG;
    ctx.ohmIv = ohmIv;
  };

  let indus_adm1 = {
    addHistoricalAndModernAdm1: addHistoricalAndModernAdm1,
    ohmG: ohmG,
    ohmIv: ohmIv
  };

  if (typeof global !== "undefined") global.indus_adm1 = indus_adm1;
  if (typeof module !== "undefined" && module.exports) module.exports = indus_adm1;
}
