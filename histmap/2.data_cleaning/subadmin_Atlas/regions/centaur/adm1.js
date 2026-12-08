//Import modules
let fs = require("node:fs");
let path = require("node:path");
let lib = require("../region_extractor_lib.js");
let { buildW3Adm1Extras } = require("./adm1_extras.js");
let {
  clipNorm,
  collapseIntervals,
  fastPrepGeom,
  GIS_CACHE,
  loadCoastlineMasks,
  parseOhmDate,
  RAW_CC,
  RAW_SH,
  TS_2026_END
} = require("./helpers.js");

//Initialise functions
{
  let geomDiff = async function (arg0_a, arg1_b) {
    if (!arg0_a) return null;
    if (!arg1_b) return arg0_a;
    let d = await lib.GeosFramework.difference(arg0_a, arg1_b);
    //Return statement
    return d ? await lib.repairGeom(d) : null;
  };

  /**
   * Constructs all ADM1 units (US states, colonial borderlands, Canadian provinces, Hawaii, Greenland, SPM, Bermuda, American Samoa, Indian Territory).
   * @alias centaur.adm1.buildAdm1Entities
   *
   * @param {Object} arg0_meta
   * @param {Object} arg1_tables
   * @param {Object} arg2_rels
   * @param {Function} arg3_poly_rel
   * @param {Array<Object>} arg4_cb24
   * @param {Array<Object>} arg5_ahcb_recs
   * @param {Array<Object>} arg6_ahcb_shapes
   *
   * @returns {Promise<Array<Object>>}
   */
  let buildAdm1Entities = async function (arg0_meta, arg1_tables, arg2_rels, arg3_poly_rel, arg4_cb24, arg5_ahcb_recs, arg6_ahcb_shapes) {
    //Convert from parameters
    let ahcb_recs = arg5_ahcb_recs;
    let ahcb_shapes = arg6_ahcb_shapes;
    let cb24 = arg4_cb24;
    let meta = arg0_meta;
    let polyRel = arg3_poly_rel;
    let rels = arg2_rels;
    let tables = arg1_tables || {};

    //Declare local instance variables
    let ca_prov_by_name = {};
    for (let v of Object.values(meta.canada_province_names)) ca_prov_by_name[v.name] = v;
    let entities = [];
    let excluded_ohm = new Set(meta.excluded_ohm_names || []);
    let masks = await loadCoastlineMasks();
    let ca_land = masks.ca_land;
    let ca_us_land = masks.ca_us_land;
    let gl_land = masks.gl_land;
    let srcs = meta.sources;
    let us_endo_map = meta.us_state_endonyms;
    let us_l48 = masks.us_l48;
    let us_states_set = new Set(meta.us_state_names || []);

    let us_state_intervals = {};
    let pushUsIv = function (arg0_k, arg1_iv) {
      if (!us_state_intervals[arg0_k]) us_state_intervals[arg0_k] = [];
      us_state_intervals[arg0_k].push(arg1_iv);
    };

    for (let [rid_str, r] of Object.entries(rels)) {
      let rid = parseInt(rid_str, 10);
      let t = r.tags;
      if (!t || Object.keys(t).length === 0) continue;
      let nm = String(t["name:en"] || t.name || "").trim();
      let raw_nm = String(t.name || nm).trim();
      if (excluded_ohm.has(nm) || excluded_ohm.has(raw_nm)) continue;
      if (t.admin_level !== "3" && t.admin_level !== "4") continue;
      if (!us_states_set.has(nm) && !us_states_set.has(raw_nm)) continue;
      let st_key = us_states_set.has(nm) ? nm : raw_nm;
      let ts0 = parseOhmDate(t.start_date, false);
      let ts1 = parseOhmDate(t.end_date, true);
      if (ts0 === null || ts1 <= ts0) continue;
      if (ts1 <= lib.ts(1700, 1, 1)) continue;
      if (st_key === "Texas" && ts1 <= lib.ts(1845, 12, 29)) continue;
      if (st_key === "Utah") {
        let ts_utah = lib.ts(1896, 1, 4);
        if (ts0 < ts_utah) ts0 = ts_utah;
        if (ts1 <= ts0) continue;
      }
      let g = await fastPrepGeom(await polyRel(rid));
      if (!g) continue;
      if (st_key === "Michigan" && ts1 <= lib.ts(1947, 10, 12) && us_l48) {
        let mi_cb = cb24.filter(function (it) { return it.st === "MI"; }).map(function (it) { return it.geom; });
        if (mi_cb.length > 0) g = await fastPrepGeom(await lib.clipGeom(await lib.uGeoms([g].concat(mi_cb)), us_l48));
      } else if (st_key === "New York" && ts1 <= lib.ts(1830, 1, 1) && us_l48) {
        let ny_cb = cb24.filter(function (it) { return it.st === "NY"; }).map(function (it) { return it.geom; });
        let ny_ont = await lib.clipGeom(us_l48, lib.GeosFramework.makeBox(-79.9, 43.1, -76.0, 44.3));
        g = await fastPrepGeom(await lib.clipGeom(await lib.uGeoms([g].concat(ny_cb, ny_ont ? [ny_ont] : [])), us_l48));
      }
      if (!g) continue;
      let endo = us_endo_map[st_key] || st_key;
      if (st_key === "Rhode Island") {
        let ts_2020 = lib.ts(2020, 11, 3);
        if (ts0 < ts_2020 && ts_2020 < ts1) {
          pushUsIv(st_key, { adm_level: 1, endonym: "State of Rhode Island and Providence Plantations", geom: g, name: st_key, source: srcs.ohm_us_ca_gl, t_end: ts_2020, t_start: ts0 });
          pushUsIv(st_key, { adm_level: 1, endonym: "State of Rhode Island", geom: g, name: st_key, source: srcs.ohm_us_ca_gl, t_end: ts1, t_start: ts_2020 });
          continue;
        }
        endo = (ts1 <= ts_2020) ? "State of Rhode Island and Providence Plantations" : "State of Rhode Island";
      }
      pushUsIv(st_key, { adm_level: 1, endonym: endo, geom: g, name: st_key, source: srcs.ohm_us_ca_gl, t_end: ts1, t_start: ts0 });
    }

    let ts_1776 = lib.ts(1776, 7, 4);
    let ts_1784 = lib.ts(1784, 3, 1);
    let orig_13 = [
      "Connecticut", "Delaware", "Georgia", "Maryland", "Massachusetts", "New Hampshire",
      "New Jersey", "New York", "North Carolina", "Pennsylvania", "Rhode Island",
      "South Carolina", "Virginia"
    ];
    for (let i = 0; i < orig_13.length; i++) {
      let st_key = orig_13[i];
      let ivs = (us_state_intervals[st_key] || []).slice().sort(function (a, b) { return a.t_start - b.t_start; });
      if (ivs.length === 0) continue;
      if (ivs[0].t_start > ts_1776) {
        let first = Object.assign({}, ivs[0], { t_end: ivs[0].t_start, t_start: ts_1776 });
        ivs.unshift(first);
      }
      let filled = [];
      for (let idx_i = 0; idx_i < ivs.length; idx_i++) {
        let cur = ivs[idx_i];
        if (filled.length > 0 && cur.t_start > filled[filled.length - 1].t_end + 30*lib.DAY_MINUTES) {
          let gap_s = filled[filled.length - 1].t_end;
          let gap_e = cur.t_start;
          if (st_key === "Virginia" && gap_s < ts_1784 && ts_1784 < gap_e) {
            filled.push(Object.assign({}, filled[filled.length - 1], { t_end: ts_1784, t_start: gap_s }));
            filled.push(Object.assign({}, cur, { t_end: gap_e, t_start: ts_1784 }));
          } else {
            filled.push(Object.assign({}, cur, { t_end: gap_e, t_start: gap_s }));
          }
        }
        filled.push(cur);
      }
      us_state_intervals[st_key] = filled;
    }

    let hi_parts = cb24.filter(function (it) { return it.st === "HI"; }).map(function (it) { return it.geom; });
    if (hi_parts.length > 0) {
      let hi_g = await lib.sc.repairAndNormaliseGeom(await lib.uGeoms(hi_parts));
      if (hi_g) {
        pushUsIv("Hawaii Territory", {
          adm_level: 1, allow_large_constituent: true, endonym: "Territory of Hawaii", geom: hi_g,
          name: "Territory of Hawaii", source: srcs.us_census_cb, t_end: lib.ts(1959, 8, 21), t_start: lib.ts(1905, 7, 1)
        });
        pushUsIv("Hawaii", {
          adm_level: 1, endonym: us_endo_map.Hawaii, geom: hi_g, name: "Hawaii",
          source: srcs.us_census_cb, t_end: TS_2026_END, t_start: lib.ts(1959, 8, 21)
        });
      }
    }

    let us_terr_ohm = new Set(tables.us_terr_ohm || []);
    for (let [rid_str, r] of Object.entries(rels)) {
      let rid = parseInt(rid_str, 10);
      let t = r.tags;
      if (!t || (t.admin_level !== "3" && t.admin_level !== "4")) continue;
      let nm = String(t["name:en"] || t.name || "").trim();
      let raw_nm = String(t.name || nm).trim();
      let t_key = us_terr_ohm.has(nm) ? nm : (us_terr_ohm.has(raw_nm) ? raw_nm : null);
      if (!t_key) continue;
      let ts0 = parseOhmDate(t.start_date, false);
      let ts1 = parseOhmDate(t.end_date, true);
      if (ts0 === null || ts1 <= ts0) continue;
      let t_grp;
      let g_t;
      if (t_key === "Department of Alaska" || t_key === "District of Alaska" || t_key === "Alaska Territory") {
        t_grp = "Alaska Territory";
        let g_raw_t = await polyRel(rid);
        g_t = (g_raw_t && masks.ak_land) ? await fastPrepGeom(await lib.clipGeom(g_raw_t, masks.ak_land)) : await fastPrepGeom(g_raw_t);
        if (t_key === "District of Alaska" && ts1 === lib.ts(1903, 3, 3)) {
          let g_1903_12 = await polyRel(2693746);
          if (g_1903_12) {
            g_1903_12 = masks.ak_land ? await fastPrepGeom(await lib.clipGeom(g_1903_12, masks.ak_land)) : await fastPrepGeom(g_1903_12);
            if (g_1903_12) {
              pushUsIv(t_grp, {
                adm_level: 1, allow_large_constituent: true, endonym: t_key, geom: g_1903_12,
                name: t_key, source: srcs.ohm_us_ca_gl, t_end: lib.ts(1912, 8, 24), t_start: ts1
              });
            }
          }
        }
      } else {
        t_grp = t_key;
        let g_raw_t = await polyRel(rid);
        g_t = (g_raw_t && us_l48) ? await fastPrepGeom(await lib.clipGeom(g_raw_t, us_l48)) : await fastPrepGeom(g_raw_t);
      }
      if (g_t && ts1 > ts0) {
        pushUsIv(t_grp, {
          adm_level: 1, allow_large_constituent: true, endonym: t_key, geom: g_t,
          name: t_key, source: srcs.ohm_us_ca_gl, t_end: ts1, t_start: ts0
        });
      }
    }

    let col_13_names = new Set(Object.keys(meta.colonial_us_polity_map || {}));
    let col_ahcb_groups = {};
    let excl_ahcb_ids_13 = new Set(meta.excluded_ahcb_ids || []);
    for (let idx_c = 0; idx_c < ahcb_recs.length; idx_c++) {
      let rc = ahcb_recs[idx_c];
      let st_c = String(rc.STATE_TERR || "").trim();
      let rid_c = String(rc.ID || "").trim();
      if (!col_13_names.has(st_c) || excl_ahcb_ids_13.has(rid_c) || rid_c.toLowerCase().includes("_nca")) continue;
      let s_n = parseInt(rc.START_N, 10);
      let e_n = Math.min(parseInt(rc.END_N, 10), 17760703);
      if (e_n < s_n) continue;
      if (!col_ahcb_groups[st_c]) col_ahcb_groups[st_c] = [];
      col_ahcb_groups[st_c].push([idx_c, s_n, e_n]);
    }
    let dec_probes = [16350601, 16450601, 16550601, 16650601, 16750601, 16850601, 16950601, 17000601, 17100601, 17200601, 17300601, 17400601, 17500601, 17600601, 17700601, 17750601];
    for (let st_c of Object.keys(col_ahcb_groups).sort()) {
      let clist = col_ahcb_groups[st_c];
      let cut_set = new Set();
      for (let x = 0; x < clist.length; x++) {
        cut_set.add(clist[x][1]);
        cut_set.add(Math.min(17760704, clist[x][2] + 1));
      }
      let cuts = Array.from(cut_set).sort(function (a, b) { return a - b; });
      if (cuts.length < 2) continue;
      let key_set = new Set([cuts[0], cuts[cuts.length - 1]]);
      for (let x = 0; x < dec_probes.length; x++) {
        if (cuts[0] < dec_probes[x] && dec_probes[x] < cuts[cuts.length - 1]) key_set.add(dec_probes[x]);
      }
      let key_cuts = Array.from(key_set).sort(function (a, b) { return a - b; });
      if (key_cuts.length < 2) key_cuts = [cuts[0], cuts[cuts.length - 1]];
      for (let k_i = 0; k_i < key_cuts.length - 1; k_i++) {
        let da = key_cuts[k_i];
        let db = key_cuts[k_i + 1];
        let mid_raw = (Math.trunc(da/10000) === Math.trunc(db/10000)) ? (Math.trunc(da/10000)*10000 + 601) : da;
        let mid_d = Math.max(da, Math.min(db - 1, mid_raw));
        let parts_c = [];
        for (let x = 0; x < clist.length; x++) {
          let [ic, sn, en] = clist[x];
          if (sn <= mid_d && mid_d <= en) {
            let p = await lib.repairGeom(ahcb_shapes[ic]);
            if (p) parts_c.push(p);
          }
        }
        if (parts_c.length === 0) continue;
        let gc_u = await fastPrepGeom(await lib.uGeoms(parts_c));
        if (!gc_u) continue;
        let ya = Math.trunc(da/10000); let ma = Math.trunc(da/100)%100; let dda = da%100;
        let yb = Math.trunc(db/10000); let mb = Math.trunc(db/100)%100; let ddb = db%100;
        let ts_a_c = lib.ts(ya, Math.max(1, ma), Math.max(1, dda));
        let ts_b_c = lib.ts(yb, Math.max(1, mb), Math.max(1, ddb));
        if (ts_b_c > ts_a_c) {
          pushUsIv(st_c, {
            adm_level: 1, allow_large_constituent: true, endonym: st_c, geom: gc_u,
            name: st_c, source: srcs.ahcb, st_terr: st_c, t_end: ts_b_c, t_start: ts_a_c
          });
        }
      }
    }

    for (let st_key of Object.keys(us_state_intervals).sort()) {
      let ivs = us_state_intervals[st_key];
      let slug = st_key.toUpperCase().replace(/[^A-Z0-9]+/g, "_").replace(/^_+|_+$/g, "");
      entities.push({
        adm_level: 1,
        allow_remote: (st_key === "Hawaii" || st_key === "Hawaii Territory" || st_key === "Alaska" || st_key === "Alaska Territory"),
        entity_uid: `CENTAUR_US_ADM1_${slug}`,
        intervals: await collapseIntervals(ivs),
        is_island: (st_key === "Hawaii" || st_key === "Hawaii Territory")
      });
    }

    let border_specs = [
      ["CENTAUR_COL_LA_FLORIDA", "Spanish Florida", [
        [2744900, lib.ts(1565, 9, 8), lib.ts(1763, 2, 10), "La Florida"],
        [2744901, lib.ts(1784, 5, 12), lib.ts(1810, 9, 23), "La Florida"],
        [2747243, lib.ts(1810, 9, 23), lib.ts(1813, 4, 12), "La Florida"],
        [2744902, lib.ts(1813, 4, 1), lib.ts(1821, 2, 22), "La Florida"]
      ], null],
      ["CENTAUR_COL_NUEVO_MEXICO", "New Mexico", [
        [2841310, lib.ts(1598, 1, 1), lib.ts(1821, 2, 22), "Santa Fe de Nuevo México"],
        [2841309, lib.ts(1821, 2, 22), lib.ts(1848, 2, 2), "Territorio de Nuevo México"]
      ], null],
      ["CENTAUR_COL_SPANISH_TEXAS", "Spanish Texas", [
        [2841307, lib.ts(1687, 1, 1), lib.ts(1722, 1, 1), "Nueva Extremadura"],
        [2841306, lib.ts(1722, 1, 1), lib.ts(1821, 2, 22), "Nuevas Filipinas"],
        [2841306, lib.ts(1821, 2, 22), lib.ts(1824, 5, 7), "Provincia de Texas"]
      ], "CENTAUR_JAGUAR_TEXAS"],
      ["CENTAUR_COL_COAHUILA_Y_TEJAS", "Coahuila and Texas", [
        [2841297, lib.ts(1824, 5, 7), lib.ts(1835, 12, 15), "Coahuila y Tejas"],
        [2841293, lib.ts(1835, 12, 15), lib.ts(1836, 3, 2), "Departamento de Tejas"]
      ], "MX_COAHUILA_Y_TEJAS"],
      ["CENTAUR_COL_NUEVO_LEON_COL", "New Kingdom of León", [
        [2841322, lib.ts(1582, 1, 1), lib.ts(1643, 1, 1), "Nuevo Reino de León"]
      ], "CENTAUR_JAGUAR_NUEVO_LEON"],
      ["CENTAUR_COL_COAHUILA_EXTREMADURA", "Coahuila (Nueva Extremadura)", [
        [2841308, lib.ts(1722, 1, 1), lib.ts(1785, 5, 21), "Nueva Extremadura"],
        [2964429, lib.ts(1785, 5, 21), lib.ts(1824, 5, 7), "Nueva Extremadura"]
      ], "CENTAUR_JAGUAR_COAHUILA"],
      ["CENTAUR_COL_NUEVO_SANTANDER", "Nuevo Santander", [
        [2841305, lib.ts(1747, 1, 1), lib.ts(1776, 1, 1), "Colonia del Nuevo Santander"],
        [2841304, lib.ts(1776, 1, 1), lib.ts(1821, 9, 27), "Provincia del Nuevo Santander"]
      ], "CENTAUR_JAGUAR_NUEVO_SANTANDER"],
      ["CENTAUR_COL_UPPER_LOUISIANA", "Upper Louisiana", [
        [2861312, lib.ts(1674, 1, 1), lib.ts(1717, 1, 1), "Pays des Illinois"],
        [2861311, lib.ts(1717, 1, 1), lib.ts(1763, 2, 10), "La Haute-Louisiane"]
      ], null],
      ["CENTAUR_COL_SPANISH_LOUISIANA", "Spanish Louisiana", [
        [2807216, lib.ts(1762, 11, 23), lib.ts(1801, 3, 21), "Provincia de La Luisiana"]
      ], null],
      ["CENTAUR_COL_INDIAN_RESERVE", "Indian Reserve", [
        [2919246, lib.ts(1768, 11, 5), lib.ts(1774, 6, 22), "Indian Reserve"]
      ], null]
    ];
    let g_wfl = await polyRel(2744899);
    for (let i = 0; i < border_specs.length; i++) {
      let [uid, disp_nm, segs, crk] = border_specs[i];
      let ivs = [];
      for (let x = 0; x < segs.length; x++) {
        let [rid, ts0, ts1, endo] = segs[x];
        let raw_g = await polyRel(rid);
        if (raw_g && rid === 2744900 && g_wfl && us_l48) {
          let wfl_buf = await lib.GeosFramework.buffer({ coordinates: [-86.5, 30.5], type: "Point" }, 1.8);
          let wfl_pan = await lib.clipGeom(await lib.clipGeom(g_wfl, us_l48), wfl_buf);
          raw_g = await lib.uGeoms([raw_g, wfl_pan].filter(Boolean));
        }
        if (raw_g && uid === "CENTAUR_COL_LA_FLORIDA" && us_l48) raw_g = await lib.clipGeom(raw_g, us_l48);
        let g = await fastPrepGeom(raw_g);
        if (g) {
          let iv_b = { adm_level: 1, endonym: endo, geom: g, name: disp_nm, source: srcs.ohm_us_ca_gl, t_end: ts1, t_start: ts0 };
          if (uid === "CENTAUR_COL_UPPER_LOUISIANA") iv_b.state_id_override = 4427;
          ivs.push(iv_b);
        }
      }
      if (ivs.length > 0) {
        entities.push({
          adm_level: 1, allow_remote: false, cross_region_key: crk,
          entity_uid: uid, intervals: await collapseIntervals(ivs), is_island: false
        });
      }
    }

    let la_ivs = [];
    let la_segs = [
      [2847817, lib.ts(1682, 1, 1), lib.ts(1712, 1, 1), "La Louisiane"],
      [2861205, lib.ts(1712, 1, 1), lib.ts(1717, 1, 1), "Colonie de la Louisiane"]
    ];
    for (let i = 0; i < la_segs.length; i++) {
      let [rid, ts0, ts1, endo] = la_segs[i];
      let g = await fastPrepGeom(await polyRel(rid));
      if (g) la_ivs.push({ adm_level: 1, endonym: endo, geom: g, name: "French Louisiana", source: srcs.ohm_us_ca_gl, t_end: ts1, t_start: ts0 });
    }
    let g_full = await polyRel(2861206);
    let g_up = await polyRel(2861311);
    if (g_full && g_up) {
      let g_low = await lib.sc.repairAndNormaliseGeom(await geomDiff(g_full, g_up));
      if (g_low) la_ivs.push({ adm_level: 1, endonym: "La Basse-Louisiane", geom: g_low, name: "Lower Louisiana", source: srcs.ohm_us_ca_gl, t_end: lib.ts(1762, 11, 23), t_start: lib.ts(1717, 1, 1) });
    }
    if (la_ivs.length > 0) {
      entities.push({ adm_level: 1, allow_remote: false, entity_uid: "CENTAUR_COL_FRENCH_LOUISIANA", intervals: await collapseIntervals(la_ivs), is_island: false });
    }

    let it_geoms = [];
    for (let i = 0; i < ahcb_recs.length; i++) {
      let r = ahcb_recs[i];
      if (String(r.ID) === "okt_indianterr" && parseInt(r.START_N, 10) <= 19000601 && parseInt(r.END_N, 10) >= 19000601) {
        let ig = await lib.repairGeom(ahcb_shapes[i]);
        if (ig) it_geoms.push(ig);
      }
    }
    if (it_geoms.length > 0) {
      let it_poly = await lib.uGeoms(it_geoms);
      if (it_poly) {
        let nat_parts = {};
        let ok_cmap = meta.indian_territory_county_map;
        for (let i_ok = 0; i_ok < ahcb_recs.length; i_ok++) {
          let r_ok = ahcb_recs[i_ok];
          if (parseInt(r_ok.START_N, 10) <= 19100415 && parseInt(r_ok.END_N, 10) >= 19100415 && String(r_ok.STATE_TERR || "").toUpperCase() === "OKLAHOMA") {
            let nk = ok_cmap[String(r_ok.NAME || "").toUpperCase().trim()];
            if (nk) {
              let cg = await lib.repairGeom(ahcb_shapes[i_ok]);
              if (cg) {
                let inter = await lib.clipGeom(cg, it_poly);
                if (inter) {
                  if (!nat_parts[nk]) nat_parts[nk] = [];
                  nat_parts[nk].push(inter);
                }
              }
            }
          }
        }
        let ts_it0 = lib.ts(1854, 5, 30);
        let ts_it1 = lib.ts(1907, 11, 16);
        for (let nk of Object.keys(nat_parts).sort()) {
          let ng = await lib.sc.repairAndNormaliseGeom(await lib.uGeoms(nat_parts[nk]));
          if (ng) {
            let nmeta = meta.indian_territory_nations[nk];
            entities.push({
              adm_level: 1, allow_remote: false, entity_uid: `CENTAUR_IT_${nk}`,
              intervals: [{ adm_level: 1, endonym: nmeta.endonym, geom: ng, name: nmeta.name, source: srcs.us_indian_terr, t_end: ts_it1, t_start: ts_it0 }],
              is_island: false
            });
          }
        }
      }
    }

    let hm_gj = lib.loadJson(path.join(GIS_CACHE, "hawaii_moku.geojson"));
    let ts_hi0 = lib.ts(1791, 1, 1);
    let ts_hi1 = lib.ts(1905, 7, 1);
    let seen_moku = {};
    let seen_isl_gov = {};
    let hm_fts = hm_gj.features || [];
    for (let i = 0; i < hm_fts.length; i++) {
      let f = hm_fts[i];
      let g = await lib.repairGeom(f.geometry);
      if (!g) continue;
      let p = f.properties || {};
      let moku = String(p.moku || "").trim();
      let isl = String(p.mokupuni || "").trim();
      if (!moku || !isl) continue;
      let mk = `${moku}\u0000${isl}`;
      if (!seen_moku[mk]) seen_moku[mk] = { glist: [], isl: isl, moku: moku };
      seen_moku[mk].glist.push(g);
      let gov_k = (isl === "Maui" || isl === "Moloka'i" || isl === "Molokai" || isl === "Lāna'i" || isl === "Lanai" || isl === "Kaho'olawe" || isl === "Kahoolawe")
        ? "Maui Nui"
        : ((isl === "Kaua'i" || isl === "Kauai" || isl === "Ni'ihau") ? "Kaua'i and Ni'ihau" : isl);
      if (!seen_isl_gov[gov_k]) seen_isl_gov[gov_k] = [];
      seen_isl_gov[gov_k].push(g);
    }
    for (let gov_k of Object.keys(seen_isl_gov).sort()) {
      let ig = await lib.sc.repairAndNormaliseGeom(await lib.uGeoms(seen_isl_gov[gov_k]), 0.0004, 0.0003);
      if (!ig) continue;
      let slug = gov_k.toUpperCase().replace(/[^A-Z0-9]+/g, "_").replace(/^_+|_+$/g, "");
      entities.push({
        adm_level: 1, allow_remote: true, entity_uid: `CENTAUR_HI_ISL_${slug}`,
        intervals: [{ adm_level: 1, allow_large_constituent: true, endonym: `Mokupuni o ${gov_k}`, geom: ig, name: `${gov_k} Island Governorship`, source: srcs.hawaii_moku, t_end: ts_hi1, t_start: ts_hi0 }],
        is_island: true
      });
    }
    for (let mk of Object.keys(seen_moku).sort()) {
      let { glist, isl, moku } = seen_moku[mk];
      let mg = await lib.sc.repairAndNormaliseGeom(await lib.uGeoms(glist), 0.0004, 0.0003);
      if (!mg) continue;
      let slug = `${isl}_${moku}`.toUpperCase().replace(/[^A-Z0-9]+/g, "_").replace(/^_+|_+$/g, "");
      entities.push({
        adm_level: 2, allow_remote: true, entity_uid: `CENTAUR_HI_MOKU_${slug}`,
        intervals: [{ adm_level: 2, endonym: `Moku o ${moku} (${isl})`, geom: mg, name: `${moku} District (${isl})`, source: srcs.hawaii_moku, t_end: ts_hi1, t_start: ts_hi0 }],
        is_island: true
      });
    }

    let ahupuaa_p = path.join(GIS_CACHE, "hawaii_ahupuaa.geojson");
    if (fs.existsSync(ahupuaa_p)) {
      let ah_fts = lib.loadJson(ahupuaa_p).features || [];
      let seen_ahu = {};
      for (let idx_a = 0; idx_a < ah_fts.length; idx_a++) {
        let f = ah_fts[idx_a];
        let g = await lib.repairGeom(f.geometry);
        if (!g) continue;
        let p = f.properties || {};
        let ahu = String(p.ahupuaa || p.name || `Ahupuaa_${idx_a}`).trim();
        let moku = String(p.moku || "").trim();
        let isl = String(p.mokupuni || "").trim();
        let oid = String(p.objectid !== undefined ? p.objectid : idx_a);
        if (!ahu || ["N/A", "NA", "NONE", "NULL"].includes(ahu.toUpperCase())) ahu = `Unnamed Ahupuaa ${oid}`;
        let ak = `${isl}\u0000${moku}\u0000${ahu}\u0000${oid}`;
        if (!seen_ahu[ak]) seen_ahu[ak] = { ahu: ahu, glist: [], isl: isl, moku: moku, oid: oid };
        seen_ahu[ak].glist.push(g);
      }
      for (let ak of Object.keys(seen_ahu).sort()) {
        let { ahu, glist, isl, moku, oid } = seen_ahu[ak];
        let ag = await fastPrepGeom(await lib.uGeoms(glist), 0.0004);
        if (!ag) continue;
        let slug = `${isl}_${moku}_${ahu}_${oid}`.toUpperCase().replace(/[^A-Z0-9]+/g, "_").replace(/^_+|_+$/g, "");
        entities.push({
          adm_level: 3, allow_remote: true, entity_uid: `CENTAUR_HI_AHU_${slug}`,
          intervals: [{ adm_level: 3, endonym: `Ahupuaʻa o ${ahu}`, geom: ag, name: `${ahu} (${moku}, ${isl})`, source: srcs.hawaii_ahupuaa || srcs.hawaii_moku, t_end: ts_hi1, t_start: ts_hi0 }],
          is_island: true
        });
      }
    }

    let as_defs = meta.american_samoa_divisions;
    for (let i = 0; i < cb24.length; i++) {
      let it = cb24[i];
      if (it.st === "AS" && as_defs[it.geoid]) {
        let d = as_defs[it.geoid];
        let ag = await lib.sc.repairAndNormaliseGeom(it.geom, 0.0004, 0.0002);
        if (ag) {
          entities.push({
            adm_level: 1, allow_remote: true, entity_uid: `CENTAUR_AS_${it.geoid}`,
            intervals: [{ adm_level: 1, endonym: d.endonym, geom: ag, name: d.name, source: srcs.us_census_as, t_end: TS_2026_END, t_start: lib.ts(d.start_year, d.start_month, d.start_day) }],
            is_island: true
          });
        }
      }
    }

    let gj71 = lib.loadJson(path.join(RAW_CC, "ca_cd_1871.geojson"));
    let ca71_by_pr = {};
    for (let i = 0; i < (gj71.features || []).length; i++) {
      let feat = gj71.features[i];
      let gid = String((feat.properties || {}).geosid || "");
      let g = await lib.repairGeom(feat.geometry);
      if (g) {
        let pr = gid.slice(0, 2);
        if (!ca71_by_pr[pr]) ca71_by_pr[pr] = [];
        ca71_by_pr[pr].push(g);
      }
    }

    let ca_prov_ivs = {};
    let pushCaIv = function (arg0_k, arg1_iv) {
      if (!ca_prov_ivs[arg0_k]) ca_prov_ivs[arg0_k] = [];
      ca_prov_ivs[arg0_k].push(arg1_iv);
    };
    let ca_col_specs = [
      ["Province of Quebec", "Province de Québec", 2830938, lib.ts(1763, 10, 7), lib.ts(1774, 6, 22)],
      ["Province of Quebec", "Province de Québec", 2830937, lib.ts(1774, 6, 22), lib.ts(1783, 9, 3)],
      ["Province of Quebec", "Province de Québec", 2830936, lib.ts(1783, 9, 3), lib.ts(1791, 12, 26)],
      ["Lower Canada", "Bas-Canada", 2830999, lib.ts(1791, 12, 26), lib.ts(1841, 2, 10)],
      ["Canada East", "Canada-Est", 2830999, lib.ts(1841, 2, 10), lib.ts(1867, 7, 1)],
      ["Upper Canada", "Upper Canada", 2831002, lib.ts(1791, 12, 26), lib.ts(1841, 2, 10)],
      ["Canada West", "Canada West", 2831002, lib.ts(1841, 2, 10), lib.ts(1867, 7, 1)],
      ["Rupert's Land", "Rupert's Land", 2831229, lib.ts(1670, 5, 2), lib.ts(1763, 2, 10)],
      ["Rupert's Land", "Rupert's Land", 2861322, lib.ts(1763, 2, 10), lib.ts(1819, 1, 29)],
      ["St. John's Island", "St. John's Island", 2830906, lib.ts(1763, 2, 10), lib.ts(1769, 6, 28)]
    ];
    for (let i = 0; i < ca_col_specs.length; i++) {
      let [nm, endo, rid, ts0, ts1] = ca_col_specs[i];
      let raw_c = await polyRel(rid);
      if (raw_c && rid === 2831229 && ca_land) {
        let mar_u = await lib.uGeoms((ca71_by_pr.NB || []).concat(ca71_by_pr.NS || [], ca71_by_pr.PE || []));
        let nf_excl = await lib.uGeoms([await polyRel(2861307), mar_u].filter(Boolean));
        let bna_fill = await lib.clipGeom(ca_land, lib.GeosFramework.makeBox(-120.0, 48.0, -57.0, 72.0));
        if (nf_excl && bna_fill) bna_fill = await geomDiff(bna_fill, nf_excl);
        raw_c = await lib.uGeoms([raw_c, bna_fill].filter(Boolean));
      }
      if (raw_c && ca_us_land) raw_c = await lib.clipGeom(raw_c, ca_us_land);
      let g = await fastPrepGeom(raw_c);
      if (g) {
        let key_p = (nm === "Province of Quebec") ? "Province of Quebec" : ((nm === "Lower Canada" || nm === "Canada East") ? "Lower Canada / Canada East" : ((nm === "Upper Canada" || nm === "Canada West") ? "Upper Canada / Canada West" : nm));
        pushCaIv(key_p, { adm_level: 1, endonym: endo, geom: g, name: nm, source: srcs.ohm_us_ca_gl, t_end: ts1, t_start: ts0 });
      }
    }

    let acadia_g = await lib.sc.repairAndNormaliseGeom(await lib.uGeoms((ca71_by_pr.NB || []).concat(ca71_by_pr.NS || [], ca71_by_pr.PE || [])));
    if (acadia_g) pushCaIv("Acadia", { adm_level: 1, endonym: "Acadie", geom: acadia_g, name: "Acadia", source: srcs.borealis_ccri, t_end: lib.ts(1713, 4, 11), t_start: lib.ts(1604, 1, 1) });
    let ns_pre = await lib.sc.repairAndNormaliseGeom(await lib.uGeoms(ca71_by_pr.NS || []));
    if (ns_pre) pushCaIv("Nova Scotia", { adm_level: 1, endonym: "Nova Scotia", geom: ns_pre, name: "Nova Scotia", source: srcs.borealis_ccri, t_end: lib.ts(1867, 7, 1), t_start: lib.ts(1713, 4, 11) });
    let nb_pre = await lib.sc.repairAndNormaliseGeom(await lib.uGeoms(ca71_by_pr.NB || []));
    if (nb_pre) pushCaIv("New Brunswick", { adm_level: 1, endonym: "New Brunswick", geom: nb_pre, name: "New Brunswick", source: srcs.borealis_ccri, t_end: lib.ts(1867, 7, 1), t_start: lib.ts(1784, 8, 16) });
    let pe_pre = await lib.sc.repairAndNormaliseGeom(await lib.uGeoms(ca71_by_pr.PE || []));
    if (pe_pre) pushCaIv("Prince Edward Island", { adm_level: 1, endonym: "Prince Edward Island", geom: pe_pre, name: "Prince Edward Island", source: srcs.borealis_ccri, t_end: lib.ts(1873, 7, 1), t_start: lib.ts(1769, 6, 28) });
    if ((ca71_by_pr.BC || []).length > 0) {
      let bc_pre = await lib.sc.repairAndNormaliseGeom(await lib.uGeoms(ca71_by_pr.BC));
      if (bc_pre) pushCaIv("British Columbia", { adm_level: 1, endonym: "British Columbia", geom: bc_pre, name: "British Columbia", source: srcs.borealis_ccri, t_end: lib.ts(1871, 7, 20), t_start: lib.ts(1858, 8, 2) });
    }
    if ((ca71_by_pr.NT || []).length > 0) {
      let rl_late = await fastPrepGeom(await lib.uGeoms(ca71_by_pr.NT.concat(ca71_by_pr.MB || [])));
      if (rl_late) pushCaIv("Rupert's Land", { adm_level: 1, endonym: "Rupert's Land and North-Western Territory", geom: rl_late, name: "Rupert's Land and North-Western Territory", source: srcs.borealis_ccri, t_end: lib.ts(1870, 7, 15), t_start: lib.ts(1819, 1, 29) });
    }

    let g_lab_dom_pre27 = null;
    if ((ca71_by_pr.NL || []).length > 0) {
      let nl_isl_g = await lib.sc.repairAndNormaliseGeom(await lib.uGeoms(ca71_by_pr.NL));
      if (nl_isl_g) {
        pushCaIv("Dominion_NL_Island", { adm_level: 1, endonym: "Newfoundland Island", geom: nl_isl_g, name: "Newfoundland Island", source: srcs.borealis_ccri, t_end: lib.ts(1949, 3, 31), t_start: lib.ts(1908, 1, 1) });
        let nl_buf = await lib.GeosFramework.buffer(nl_isl_g, 0.05);
        let dom_segs = [
          [2828507, lib.ts(1908, 1, 1), lib.ts(1927, 3, 1), "Coast of Labrador"],
          [2830879, lib.ts(1927, 3, 1), lib.ts(1934, 2, 16), "Labrador"],
          [2830878, lib.ts(1934, 2, 16), lib.ts(1949, 3, 31), "Labrador"]
        ];
        for (let i = 0; i < dom_segs.length; i++) {
          let [rid, ts0, ts1, lab_nm] = dom_segs[i];
          let g_dom = await polyRel(rid);
          if (g_dom) {
            if (ca_land) g_dom = await lib.clipGeom(g_dom, ca_land);
            let g_lab = await fastPrepGeom(await geomDiff(g_dom, nl_buf));
            if (g_lab) {
              if (rid === 2828507) g_lab_dom_pre27 = g_lab;
              pushCaIv("Dominion_NL_Labrador", { adm_level: 1, endonym: lab_nm, geom: g_lab, name: lab_nm, source: srcs.ohm_us_ca_gl, t_end: ts1, t_start: ts0 });
            }
          }
        }
      }
    }

    let ca_ohm_names = tables.ca_ohm_names || {};
    for (let [rid_str, r] of Object.entries(rels)) {
      let rid = parseInt(rid_str, 10);
      let t = r.tags;
      if (!t || t.admin_level !== "4") continue;
      let nm = String(t["name:en"] || t.name || "").trim();
      if (!ca_ohm_names[nm]) continue;
      let pkey = ca_ohm_names[nm];
      let ts0 = parseOhmDate(t.start_date, false);
      let ts1 = parseOhmDate(t.end_date, true);
      if (ts0 === null || ts1 <= ts0) continue;
      let g_raw = await polyRel(rid);
      if (g_raw && ca_land) g_raw = await lib.clipGeom(g_raw, ca_land);
      if (g_raw && pkey === "Quebec" && g_lab_dom_pre27 && ts0 < lib.ts(1927, 3, 1)) {
        let ts_1908 = lib.ts(1908, 1, 1);
        if (ts0 < ts_1908 && ts_1908 < ts1) {
          let g_early_q = await fastPrepGeom(g_raw);
          let g_late_q = await fastPrepGeom(await geomDiff(g_raw, g_lab_dom_pre27));
          if (g_early_q) pushCaIv(pkey, { adm_level: 1, endonym: "Québec", geom: g_early_q, name: pkey, source: srcs.ohm_us_ca_gl, t_end: ts_1908, t_start: ts0 });
          if (g_late_q) pushCaIv(pkey, { adm_level: 1, endonym: "Québec", geom: g_late_q, name: pkey, source: srcs.ohm_us_ca_gl, t_end: ts1, t_start: ts_1908 });
          continue;
        }
        if (ts0 >= ts_1908) g_raw = await geomDiff(g_raw, g_lab_dom_pre27);
      }
      let g = await fastPrepGeom(g_raw);
      if (!g) continue;
      let pinfo = ca_prov_by_name[pkey];
      let disp_nm = (nm === "Newfoundland" || nm === "North-West Territories" || nm === "Yukon Territory") ? nm : pkey;
      let endo = pinfo ? pinfo.endonym : disp_nm;
      if (nm === "Newfoundland") endo = "Newfoundland";
      else if (nm === "New Brunswick" && ts1 <= lib.ts(1969, 4, 18)) endo = "New Brunswick";
      else if (pkey === "Northwest Territories" && ts0 >= lib.ts(1984, 1, 1)) endo = "Northwest Territories / Territoires du Nord-Ouest";
      pushCaIv(pkey, { adm_level: 1, endonym: endo, geom: g, name: disp_nm, source: srcs.ohm_us_ca_gl, t_end: ts1, t_start: ts0 });
    }

    for (let pkey of Object.keys(ca_prov_ivs).sort()) {
      let ivs = ca_prov_ivs[pkey];
      let slug = pkey.toUpperCase().replace(/[^A-Z0-9]+/g, "_").replace(/^_+|_+$/g, "");
      let is_isl = (pkey === "Prince Edward Island" || pkey === "Newfoundland Colony" || pkey === "Dominion_NL_Island" || pkey === "St. John's Island");
      entities.push({
        adm_level: 1, allow_remote: is_isl, entity_uid: `CENTAUR_CA_ADM1_${slug}`,
        intervals: await collapseIntervals(ivs), is_island: is_isl
      });
    }

    let ne1 = lib.loadJson(path.join(GIS_CACHE, "ne_10m_admin_1_states_provinces.geojson"));
    let ne1_gl = {};
    let ne1_pm = {};
    let ne1_bm = {};
    for (let i = 0; i < (ne1.features || []).length; i++) {
      let f = ne1.features[i];
      let p = f.properties || {};
      let iso = p.iso_a2;
      if (iso === "GL") ne1_gl[p.name] = await lib.repairGeom(f.geometry);
      else if (iso === "PM") ne1_pm[p.name] = await lib.repairGeom(f.geometry);
      else if (iso === "BM") ne1_bm[p.name] = await lib.repairGeom(f.geometry);
    }

    let grl_gb = lib.loadJson(path.join(RAW_SH, "grl_geoboundaries_adm1.geojson"));
    let grl_gb_geoms = {};
    for (let i = 0; i < (grl_gb.features || []).length; i++) {
      let f = grl_gb.features[i];
      grl_gb_geoms[f.properties.shapeName] = await lib.repairGeom(f.geometry);
    }

    let gl_thule = await clipNorm(await polyRel(2870633), gl_land, 0.0005, 0.0002);
    let gl_npk_ne = await clipNorm(ne1_gl.Nationalparken || null, gl_land, 0.001, 0.0005);
    let gl_ivs = {};
    let pushGlIv = function (arg0_k, arg1_iv) {
      if (!gl_ivs[arg0_k]) gl_ivs[arg0_k] = [];
      gl_ivs[arg0_k].push(arg1_iv);
    };

    let g_gl_early = await clipNorm(await polyRel(2870660), gl_land, 0.001, 0.0005);
    if (g_gl_early) {
      pushGlIv("GL_MISSIONS", {
        adm_level: 1, endonym: "Kalaallit Nunaat (Grønlands Missionsdistrikter)", geom: g_gl_early,
        name: "Greenland (Danish Trade & Mission Stations)", source: srcs.ohm_us_ca_gl,
        state_id_override: 5252, t_end: lib.ts(1782, 1, 1), t_start: lib.ts(1728, 8, 29)
      });
    }

    let ts_1814 = lib.ts(1814, 1, 14);
    let gl_insp_defs = [
      ["GL_SYD", "Southern Inspectorate of Greenland", "Sydgrønlands Inspektorat", 2870654, lib.ts(1782, 1, 1), lib.ts(1874, 1, 1)],
      ["GL_SYD", "Southern Inspectorate of Greenland", "Sydgrønlands Inspektorat", 2870651, lib.ts(1874, 1, 1), lib.ts(1951, 1, 1)],
      ["GL_NORD", "Northern Inspectorate of Greenland", "Nordgrønlands Inspektorat", 2870655, lib.ts(1782, 1, 1), lib.ts(1874, 1, 1)],
      ["GL_NORD", "Northern Inspectorate of Greenland", "Nordgrønlands Inspektorat", 2870652, lib.ts(1874, 1, 1), lib.ts(1951, 1, 1)]
    ];
    for (let i = 0; i < gl_insp_defs.length; i++) {
      let [key_g, disp_g, endo_g, rid, ts0, ts1] = gl_insp_defs[i];
      let g = await clipNorm(await polyRel(rid), gl_land, 0.001, 0.0005);
      if (g) {
        if (ts0 < ts_1814 && ts_1814 < ts1) {
          pushGlIv(key_g, { adm_level: 1, endonym: endo_g, geom: g, name: disp_g, source: srcs.ohm_us_ca_gl, state_id_override: 5252, t_end: ts_1814, t_start: ts0 });
          pushGlIv(key_g, { adm_level: 1, endonym: endo_g, geom: g, name: disp_g, source: srcs.ohm_us_ca_gl, state_id_override: 5986, t_end: ts1, t_start: ts_1814 });
        } else {
          pushGlIv(key_g, { adm_level: 1, endonym: endo_g, geom: g, name: disp_g, source: srcs.ohm_us_ca_gl, state_id_override: 5986, t_end: ts1, t_start: ts0 });
        }
      }
    }

    let ts_1979 = lib.ts(1979, 5, 1);
    let landsdel_defs = [
      ["GL_KITAA", "West Greenland", "Vestgrønland", "Kitaa", [
        [2870642, lib.ts(1951, 1, 1), ts_1979],
        [2870641, ts_1979, lib.ts(1999, 4, 7)],
        [2870640, lib.ts(1999, 4, 7), lib.ts(2009, 1, 1)]
      ]],
      ["GL_TUNU", "East Greenland", "Østgrønland", "Tunu", [
        [2870645, lib.ts(1951, 1, 1), ts_1979],
        [2870644, ts_1979, lib.ts(2009, 1, 1)]
      ]],
      ["GL_AVANNAA", "North Greenland", "Nordgrønland", "Avannaa", [
        [2870648, lib.ts(1951, 1, 1), lib.ts(1974, 3, 13)],
        [2874695, lib.ts(1974, 3, 13), ts_1979],
        [2870647, ts_1979, lib.ts(2009, 1, 1)]
      ]]
    ];
    let ts_npk = lib.ts(1974, 5, 22);
    for (let i = 0; i < landsdel_defs.length; i++) {
      let [k_ld, nm_ld, dk_endo, kl_endo, segs] = landsdel_defs[i];
      for (let x = 0; x < segs.length; x++) {
        let [rid, ts0, ts1] = segs[x];
        let raw_ld = await polyRel(rid);
        if (!raw_ld) continue;
        let base_g = gl_land ? await lib.clipGeom(raw_ld, gl_land) : raw_ld;
        let sub_spans = (ts0 < ts_npk && ts_npk < ts1) ? [[ts0, ts_npk], [ts_npk, ts1]] : [[ts0, ts1]];
        for (let y = 0; y < sub_spans.length; y++) {
          let [s0, s1] = sub_spans[y];
          let g_cur = base_g;
          if (s0 >= ts_npk && gl_npk_ne && g_cur) g_cur = await geomDiff(g_cur, gl_npk_ne);
          if (gl_thule && g_cur) g_cur = await geomDiff(g_cur, gl_thule);
          g_cur = await lib.sc.repairAndNormaliseGeom(g_cur);
          if (g_cur) {
            let endo = (s1 <= ts_1979) ? dk_endo : kl_endo;
            pushGlIv(k_ld, { adm_level: 1, endonym: endo, geom: g_cur, name: nm_ld, source: srcs.ohm_us_ca_gl, t_end: s1, t_start: s0 });
          }
        }
      }
    }

    if (gl_npk_ne) {
      let g_npk_clean = await lib.sc.repairAndNormaliseGeom(gl_npk_ne);
      if (g_npk_clean) {
        pushGlIv("GL_NPK", { adm_level: 1, endonym: "Kalaallit Nunaanni Nuna Allanngutsaaliugaq", geom: g_npk_clean, name: "Northeast Greenland National Park", source: srcs.ne10m_gl, t_end: lib.ts(2009, 1, 1), t_start: ts_npk });
      }
    }
    if (gl_thule) {
      let g_th_clean = await lib.sc.repairAndNormaliseGeom(gl_thule);
      if (g_th_clean) {
        pushGlIv("GL_PITUFFIK", { adm_level: 1, endonym: "Thule Air Base (Pituffik)", geom: g_th_clean, name: "Pituffik (Thule Air Base)", source: srcs.ohm_us_ca_gl, t_end: ts_1979, t_start: lib.ts(1951, 1, 1) });
        pushGlIv("GL_PITUFFIK", { adm_level: 1, endonym: "Pituffik", geom: g_th_clean, name: "Pituffik (Thule Air Base)", source: srcs.ohm_us_ca_gl, t_end: lib.ts(2009, 1, 1), t_start: ts_1979 });
      }
    }

    let ts_2009 = lib.ts(2009, 1, 1);
    let ts_2018 = lib.ts(2018, 1, 1);
    let ne_gl_map = tables.ne_gl_map || [];
    for (let i = 0; i < ne_gl_map.length; i++) {
      let [k_g, ne_nm, disp_nm, endo_nm] = ne_gl_map[i];
      if (ne1_gl[ne_nm]) {
        let gn = await clipNorm(ne1_gl[ne_nm], gl_land, 0.001, 0.0005);
        if (gn) pushGlIv(k_g, { adm_level: 1, endonym: endo_nm, geom: gn, name: disp_nm, source: srcs.ne10m_gl, t_end: ts_2018, t_start: ts_2009 });
      }
    }

    let gb_gl_map = tables.gb_gl_map || [];
    let pit_g = await clipNorm(ne1_gl.Pituffik || gl_thule, gl_land, 0.0005, 0.0002);
    for (let i = 0; i < gb_gl_map.length; i++) {
      let [k_g, gb_nm, disp_nm, endo_nm] = gb_gl_map[i];
      if (grl_gb_geoms[gb_nm]) {
        let gg = gl_land ? await lib.clipGeom(grl_gb_geoms[gb_nm], gl_land) : grl_gb_geoms[gb_nm];
        if (k_g === "GL_AVANNAATA" && pit_g && gg) gg = await geomDiff(gg, pit_g);
        gg = await lib.sc.repairAndNormaliseGeom(gg);
        if (gg) pushGlIv(k_g, { adm_level: 1, endonym: endo_nm, geom: gg, name: disp_nm, source: srcs.gb_gl, t_end: TS_2026_END, t_start: ts_2018 });
      }
    }
    if (pit_g) {
      let gp = await lib.sc.repairAndNormaliseGeom(pit_g);
      if (gp) pushGlIv("GL_PITUFFIK", { adm_level: 1, endonym: "Pituffik", geom: gp, name: "Pituffik (Thule Air Base)", source: srcs.ne10m_gl, t_end: TS_2026_END, t_start: ts_2018 });
    }

    for (let k_g of Object.keys(gl_ivs).sort()) {
      entities.push({
        adm_level: 1, allow_remote: false, cross_region_key: `CENTAUR_MAGNETIC_${k_g}`,
        entity_uid: `CENTAUR_${k_g}`, intervals: await collapseIntervals(gl_ivs[k_g]), is_island: false
      });
    }

    let ts_spm = lib.ts(1763, 2, 10);
    let pm_names = ["Saint-Pierre", "Miquelon-Langlade"];
    for (let i = 0; i < pm_names.length; i++) {
      let pm_nm = pm_names[i];
      if (ne1_pm[pm_nm]) {
        let pg = await lib.sc.repairAndNormaliseGeom(ne1_pm[pm_nm], 0.0004, 0.0002);
        if (pg) {
          let slug = pm_nm.toUpperCase().replace(/[^A-Z0-9]+/g, "_").replace(/^_+|_+$/g, "");
          entities.push({
            adm_level: 1, allow_remote: true, entity_uid: `CENTAUR_PM_${slug}`,
            intervals: [{ adm_level: 1, endonym: pm_nm, geom: pg, name: pm_nm, source: srcs.ne10m_pm, t_end: TS_2026_END, t_start: ts_spm }],
            is_island: true
          });
        }
      }
    }

    let ts_bm = lib.ts(1616, 1, 1);
    for (let [bm_raw, bm_disp] of Object.entries(meta.bermuda_parish_types)) {
      if (ne1_bm[bm_raw]) {
        let bg = await lib.sc.repairAndNormaliseGeom(ne1_bm[bm_raw], 0.0002, 0.0001);
        if (bg) {
          let slug = bm_raw.toUpperCase().replace(/[^A-Z0-9]+/g, "_").replace(/^_+|_+$/g, "");
          entities.push({
            adm_level: 1, allow_remote: true, cross_region_key: `CENTAUR_JAGUAR_BM_${slug}`,
            entity_uid: `CENTAUR_BM_${slug}`,
            intervals: [{ adm_level: 1, endonym: bm_disp, geom: bg, name: bm_disp, source: srcs.ne10m_bm, t_end: TS_2026_END, t_start: ts_bm }],
            is_island: true
          });
        }
      }
    }

    let w3_extras = await buildW3Adm1Extras(meta, rels, polyRel, masks, ahcb_recs, ahcb_shapes, ca71_by_pr);
    //Return statement
    return entities.concat(w3_extras);
  };

  module.exports = {
    buildAdm1Entities: buildAdm1Entities
  };
}
