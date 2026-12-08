//Import modules
let fs = require("node:fs");
let path = require("node:path");
let lib = require("../region_extractor_lib.js");
let {
  ahcbActiveUnion,
  clipNorm,
  collapseIntervals,
  decodeGpkgWkb,
  dissolveAhcbCounties,
  fastPrepGeom,
  parseOhmDate,
  RAW_SH,
  voronoiPartition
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
   * Builds Wave 3a pre-1700, 1700 colonial, and 1800 Pacific/Alaskan/NWT subadministrative ADM1 entities.
   * @alias centaur.adm1_extras.buildW3Adm1Extras
   *
   * @param {Object} arg0_meta
   * @param {Object} arg1_rels
   * @param {Function} arg2_poly_rel
   * @param {Object} arg3_masks
   * @param {Array<Object>} arg4_ahcb_recs
   * @param {Array<Object>} arg5_ahcb_shapes
   * @param {Object} arg6_ca71_by_pr
   *
   * @returns {Promise<Array<Object>>}
   */
  let buildW3Adm1Extras = async function (arg0_meta, arg1_rels, arg2_poly_rel, arg3_masks, arg4_ahcb_recs, arg5_ahcb_shapes, arg6_ca71_by_pr) {
    //Convert from parameters
    let ahcb_recs = arg4_ahcb_recs;
    let ahcb_shapes = arg5_ahcb_shapes;
    let ca71_by_pr = arg6_ca71_by_pr || {};
    let masks = arg3_masks;
    let meta = arg0_meta;
    let polyRel = arg2_poly_rel;
    let rels = arg1_rels;

    //Declare local instance variables
    let ak_land = masks.ak_land;
    let ca_land = masks.ca_land;
    let ca_us_land = masks.ca_us_land;
    let excl_ahcb_ids = new Set(meta.excluded_ahcb_ids || []);
    let gl_land = masks.gl_land;
    let out = [];
    let srcs = meta.sources;
    let us_l48 = masks.us_l48;

    let addEnt = async function (arg0_uid, arg1_ivs, arg2_is_isl, arg3_allow_rem, arg4_crk) {
      let clean = (arg1_ivs || []).filter(function (iv) { return Boolean(iv.geom); });
      if (clean.length > 0) {
        let rec = {
          adm_level: 1,
          allow_remote: Boolean(arg3_allow_rem),
          entity_uid: arg0_uid,
          intervals: await collapseIntervals(clean),
          is_island: Boolean(arg2_is_isl)
        };
        if (arg4_crk) rec.cross_region_key = arg4_crk;
        out.push(rec);
      }
    };

    if (gl_land) {
      let ts_986 = lib.ts(986, 1, 1);
      let ts_1545 = lib.ts(1545, 1, 1);
      let gl_buf = await lib.GeosFramework.buffer({ coordinates: [-47.5, 62.5], type: "Point" }, 4.8);
      let gl_norse = await clipNorm(gl_land, gl_buf, 0.002, 0.001);
      let [g_norse_e, g_norse_w] = await voronoiPartition(gl_norse, [[-45.5, 60.9], [-50.2, 64.2]], 0.002, 0.001);
      await addEnt("CENTAUR_NORSE_GL_EAST", [{
        adm_level: 1, endonym: "Eystribygð", geom: g_norse_e, name: "Eastern Settlement",
        source: srcs.norse_gl, t_end: ts_1545, t_start: ts_986
      }]);
      await addEnt("CENTAUR_NORSE_GL_WEST", [{
        adm_level: 1, endonym: "Vestribygð", geom: g_norse_w, name: "Western Settlement",
        source: srcs.norse_gl, t_end: ts_1545, t_start: ts_986
      }]);
    }

    if (us_l48) {
      let ts_1000 = lib.ts(1000, 1, 1);
      let ts_1300 = lib.ts(1300, 1, 1);
      let cah_buf = await lib.GeosFramework.buffer({ coordinates: [-90.065, 38.655], type: "Point" }, 0.05);
      let cah_base = await clipNorm(cah_buf, us_l48, 0.0001, 0.00001);
      let [g_cah_e, g_cah_w] = await voronoiPartition(cah_base, [[-90.045, 38.660], [-90.085, 38.650]], 0.0001, 0.00001);
      await addEnt("CENTAUR_CAHOKIA_EAST", [{
        adm_level: 1, endonym: "Monks Mound Ceremonial Precinct", geom: g_cah_e, name: "Monks Mound Ceremonial Precinct",
        source: srcs.cahokia_hgis, t_end: ts_1300, t_start: ts_1000
      }]);
      await addEnt("CENTAUR_CAHOKIA_WEST", [{
        adm_level: 1, endonym: "Western American Bottom Precinct", geom: g_cah_w, name: "Western American Bottom Precinct",
        source: srcs.cahokia_hgis, t_end: ts_1300, t_start: ts_1000
      }]);
    }

    let va_col = await polyRel(2847760);
    if (va_col && us_l48) {
      let pow_buf = await lib.GeosFramework.buffer({ coordinates: [-76.8, 37.6], type: "Point" }, 1.4);
      let pow_clip = await lib.clipGeom(us_l48, pow_buf);
      let pow_base = await clipNorm(va_col, pow_clip, 0.001, 0.0002);
      if (pow_base) {
        let ts_1575 = lib.ts(1575, 1, 1);
        let ts_1677 = lib.ts(1677, 5, 29);
        let [g_pow_s, g_pow_n] = await voronoiPartition(pow_base, [[-76.9, 37.25], [-76.8, 38.35]], 0.001, 0.0002);
        await addEnt("CENTAUR_POWHATAN_CORE", [{
          adm_level: 1, endonym: "Tsenacommacah (Pamunkey-Powhatan)", geom: g_pow_s, name: "Powhatan-Pamunkey Core Chiefdoms",
          source: srcs.powhatan_hgis, t_end: ts_1677, t_start: ts_1575
        }]);
        await addEnt("CENTAUR_POWHATAN_NORTH", [{
          adm_level: 1, endonym: "Rappahannock-Patawomeck", geom: g_pow_n, name: "Rappahannock-Patawomeck Chiefdoms",
          source: srcs.powhatan_hgis, t_end: ts_1677, t_start: ts_1575
        }]);
      }
    }

    let ahcb_1700 = await ahcbActiveUnion(ahcb_recs, ahcb_shapes, 17000101, excl_ahcb_ids);
    let ny_oh = await polyRel(2693675);
    let qc_oh = await polyRel(2830937);
    let nw_oh = await polyRel(2693305);
    let pa_oh = await polyRel(2685031);
    let va_oh = await polyRel(2693698);
    if (pa_oh && ahcb_1700) pa_oh = await geomDiff(pa_oh, ahcb_1700);
    let va_app = null;
    if (va_oh) {
      let va_base = ahcb_1700 ? await geomDiff(va_oh, ahcb_1700) : va_oh;
      let va_buf = await lib.GeosFramework.buffer({ coordinates: [-81.5, 38.5], type: "Point" }, 4.5);
      va_app = va_base ? await lib.clipGeom(va_base, va_buf) : null;
    }
    let ir_res = await polyRel(2919246);
    let lake_ont_box = lib.GeosFramework.makeBox(-80.0, 43.1, -76.0, 44.3);
    let ir_core_parts = [ny_oh, qc_oh].filter(Boolean);
    if (ir_res) {
      let ir_lake = await lib.clipGeom(ir_res, lake_ont_box);
      if (ir_lake) ir_core_parts.push(ir_lake);
    }
    let ir_parts = [ny_oh, qc_oh, nw_oh, pa_oh, va_app, ir_res].filter(Boolean);
    if (ir_parts.length > 0 && ca_us_land) {
      let ir_core = (ir_core_parts.length > 0) ? await lib.clipGeom(await lib.uGeoms(ir_core_parts), ca_us_land) : null;
      let ir_full_raw = await lib.clipGeom(await lib.uGeoms(ir_parts), ca_us_land);
      if (ahcb_1700 && ir_full_raw) ir_full_raw = await geomDiff(ir_full_raw, ahcb_1700);
      if (us_l48) {
        let us_lake = await lib.clipGeom(us_l48, lake_ont_box);
        ir_full_raw = await lib.uGeoms([ir_full_raw, us_lake].filter(Boolean));
      }
      let ir_full = await lib.repairGeom(ir_full_raw);
      let ts_1451 = lib.ts(1451, 1, 1);
      let ts_1650 = lib.ts(1650, 1, 1);
      let ts_1768 = lib.ts(1768, 11, 5);
      let ts_1783 = lib.ts(1783, 9, 3);
      if (ir_core && ir_full) {
        let [ir_c_e, ir_c_w] = await voronoiPartition(ir_core, [[-74.6, 43.0], [-76.9, 42.8]]);
        let [ir_f_e, ir_f_w, ir_f_oh] = await voronoiPartition(ir_full, [[-74.6, 43.0], [-76.9, 42.8], [-82.0, 41.2]]);
        await addEnt("CENTAUR_IROQUOIS_EAST", [
          { adm_level: 1, endonym: "Kanien'kehá:ka-Onyota'a:ka", geom: ir_c_e, name: "Mohawk and Oneida Homeland", source: srcs.iroquois_hgis, t_end: ts_1650, t_start: ts_1451 },
          { adm_level: 1, endonym: "Kanien'kehá:ka-Onyota'a:ka", geom: ir_f_e, name: "Mohawk and Oneida Homeland", source: srcs.iroquois_hgis, t_end: ts_1783, t_start: ts_1650 }
        ]);
        await addEnt("CENTAUR_IROQUOIS_WEST", [
          { adm_level: 1, endonym: "Onöñda'gega'-Gayogo̱hó:nǫ'-Onöndowa'ga:'", geom: ir_c_w, name: "Onondaga, Cayuga and Seneca Homeland", source: srcs.iroquois_hgis, t_end: ts_1650, t_start: ts_1451 },
          { adm_level: 1, endonym: "Onöñda'gega'-Gayogo̱hó:nǫ'-Onöndowa'ga:'", geom: ir_f_w, name: "Onondaga, Cayuga and Seneca Homeland", source: srcs.iroquois_hgis, t_end: ts_1783, t_start: ts_1650 }
        ]);
        await addEnt("CENTAUR_IROQUOIS_OHIO", [{
          adm_level: 1, endonym: "Ohi:yo' Haudenosaunee Hunting Lands", geom: ir_f_oh, name: "Ohio-Erie Hunting Territory",
          source: srcs.iroquois_hgis, t_end: ts_1768, t_start: ts_1650
        }]);
      }
    }

    let md_oh = await polyRel(2693704);
    if (md_oh && us_l48) {
      let md_rem = await lib.clipGeom(md_oh, us_l48);
      if (ahcb_1700 && md_rem) md_rem = await geomDiff(md_rem, ahcb_1700);
      md_rem = await fastPrepGeom(md_rem, 0.0008);
      if (md_rem && (await lib.GeosFramework.area(md_rem)) > 0.01) {
        await addEnt("CENTAUR_COL_MARYLAND_APP", [{
          adm_level: 1, endonym: "Province of Maryland", geom: md_rem, name: "Appalachian Frontier (Province of Maryland)",
          source: srcs.us_frontier_hgis, state_id_override: 4808, t_end: lib.ts(1776, 7, 4), t_start: lib.ts(1632, 6, 20)
        }]);
      }
    }

    let g_can = await polyRel(2861307);
    let g_lab_raw = null;
    if (ca_land) {
      let gpkg_91 = path.join(RAW_SH, "ca_cd_1991.gpkg");
      if (fs.existsSync(gpkg_91)) {
        let meta_rows = lib.readSqliteRows(gpkg_91, "SELECT table_name, column_name FROM gpkg_geometry_columns LIMIT 1");
        if (meta_rows.length > 0) {
          let t91 = meta_rows[0].table_name;
          let gcol91 = meta_rows[0].column_name;
          let rows91 = lib.readSqliteRows(gpkg_91, `SELECT ${gcol91} AS geom_blob FROM ${t91} WHERE geosid='1010' LIMIT 1`);
          if (rows91.length > 0 && rows91[0].geom_blob) {
            g_lab_raw = await lib.repairGeom(await decodeGpkgWkb(rows91[0].geom_blob));
            if (g_lab_raw) {
              let g_lab_c = await lib.clipGeom(g_lab_raw, ca_land);
              let [g_lab_s, g_lab_n] = await voronoiPartition(g_lab_c, [[-57.5, 52.5], [-61.5, 57.5]]);
              let ts_1585 = lib.ts(1585, 1, 1);
              let ts_1612 = lib.ts(1612, 1, 1);
              await addEnt("CENTAUR_CA_ENGLAND_LABRADOR_S", [{
                adm_level: 1, endonym: "Labrador Coast", geom: g_lab_s, name: "Southern Labrador Coast",
                source: srcs.unicen_statcan, t_end: ts_1612, t_start: ts_1585
              }], false, true);
              await addEnt("CENTAUR_CA_ENGLAND_LABRADOR_N", [{
                adm_level: 1, endonym: "Labrador and Meta Incognita Coast", geom: g_lab_n, name: "Northern Labrador and Ungava",
                source: srcs.unicen_statcan, t_end: ts_1612, t_start: ts_1585
              }], false, true);
            }
          }
        }
      }
    }

    let g_ill = await polyRel(2861312);
    let g_rup_early = await polyRel(2831229);
    if (g_can && ca_us_land) {
      let ts_1598 = lib.ts(1598, 1, 1);
      let ts_1608 = lib.ts(1608, 7, 3);
      let ts_1660 = lib.ts(1660, 1, 1);
      let ts_1763 = lib.ts(1763, 2, 10);
      let nf_buf = await lib.GeosFramework.buffer({ coordinates: [-63.5, 48.0], type: "Point" }, 6.0);
      let nf_early = await lib.clipGeom(await lib.clipGeom(g_can, ca_us_land), nf_buf);
      if (nf_early && g_lab_raw) nf_early = await geomDiff(nf_early, g_lab_raw);
      if (nf_early) {
        let [g_gaspe, g_tadou] = await voronoiPartition(nf_early, [[-64.8, 48.2], [-67.5, 48.6]]);
        await addEnt("CENTAUR_NF_GASPE", [{
          adm_level: 1, endonym: "Gaspé-Baie des Chaleurs", geom: g_gaspe, name: "Gaspé-Baie des Chaleurs",
          source: srcs.new_france_hgis, t_end: ts_1608, t_start: ts_1598
        }]);
        await addEnt("CENTAUR_NF_TADOUSSAC", [{
          adm_level: 1, endonym: "Domaine du Roi (Tadoussac)", geom: g_tadou, name: "Tadoussac-Côte-Nord",
          source: srcs.new_france_hgis, t_end: ts_1608, t_start: ts_1598
        }]);
      }

      let nf_base = await lib.clipGeom(g_can, ca_us_land);
      if (nf_base && g_ill) nf_base = await geomDiff(nf_base, g_ill);
      if (nf_base) {
        let [nf_e_qc, nf_e_tr, nf_e_mtl] = await voronoiPartition(nf_base, [[-70.2, 46.9], [-72.5, 46.4], [-74.1, 45.5]]);
        let mn_north = await dissolveAhcbCounties(
          ahcb_recs, ahcb_shapes, new Set(["Minnesota", "Minnesota Territory"]), 18800101,
          ["Lake", "Cook", "St. Louis", "Koochiching", "Itasca", "Beltrami", "Roseau", "Kittson", "Marshall"]
        );
        let ph_parts = [nf_base];
        if (mn_north && us_l48) {
          let mn_c = await lib.clipGeom(mn_north, us_l48);
          if (g_ill && mn_c) mn_c = await geomDiff(mn_c, g_ill);
          if (g_rup_early && mn_c) mn_c = await geomDiff(mn_c, g_rup_early);
          if (mn_c) ph_parts.push(mn_c);
        }
        let nf_late_u = await lib.uGeoms(ph_parts);
        let [nf_l_qc, nf_l_tr, nf_l_mtl, nf_l_ph] = await voronoiPartition(
          nf_late_u, [[-70.2, 46.9], [-72.5, 46.4], [-74.1, 45.5], [-84.7, 45.8]]
        );
        await addEnt("CENTAUR_NF_GOV_QUEBEC", [
          { adm_level: 1, endonym: "Gouvernement de Québec", geom: nf_e_qc, name: "Government of Quebec", source: srcs.new_france_hgis, t_end: ts_1660, t_start: ts_1608 },
          { adm_level: 1, endonym: "Gouvernement de Québec", geom: nf_l_qc, name: "Government of Quebec", source: srcs.new_france_hgis, t_end: ts_1763, t_start: ts_1660 }
        ]);
        await addEnt("CENTAUR_NF_GOV_TR", [
          { adm_level: 1, endonym: "Gouvernement des Trois-Rivières", geom: nf_e_tr, name: "Government of Trois-Rivières", source: srcs.new_france_hgis, t_end: ts_1660, t_start: ts_1608 },
          { adm_level: 1, endonym: "Gouvernement des Trois-Rivières", geom: nf_l_tr, name: "Government of Trois-Rivières", source: srcs.new_france_hgis, t_end: ts_1763, t_start: ts_1660 }
        ]);
        await addEnt("CENTAUR_NF_GOV_MTL", [
          { adm_level: 1, endonym: "Gouvernement de Montréal", geom: nf_e_mtl, name: "Government of Montreal", source: srcs.new_france_hgis, t_end: ts_1660, t_start: ts_1608 },
          { adm_level: 1, endonym: "Gouvernement de Montréal", geom: nf_l_mtl, name: "Government of Montreal", source: srcs.new_france_hgis, t_end: ts_1763, t_start: ts_1660 }
        ]);
        await addEnt("CENTAUR_NF_PAYS_HAUT", [{
          adm_level: 1, endonym: "Pays d'en Haut", geom: nf_l_ph, name: "Pays d'en Haut",
          source: srcs.new_france_hgis, t_end: ts_1763, t_start: ts_1660
        }]);
      }
    }

    let g_rup = await polyRel(2861322);
    let g_lou1 = await polyRel(2847817);
    let g_lou2 = await polyRel(2807216);
    if (ca_us_land) {
      let rr_buf = await lib.GeosFramework.buffer({ coordinates: [-99.5, 48.0], type: "Point" }, 5.5);
      let rr_mask = await lib.clipGeom(ca_us_land, rr_buf);
      let rr_base_early = rr_mask;
      for (let ex_g of [g_rup_early, g_lou1, g_ill]) {
        if (ex_g && rr_base_early) rr_base_early = await geomDiff(rr_base_early, ex_g);
      }
      let rr_clean_early = await lib.sc.repairAndNormaliseGeom(rr_base_early);
      let rr_base_late = rr_mask;
      for (let ex_g of [g_rup, g_lou2]) {
        if (ex_g && rr_base_late) rr_base_late = await geomDiff(rr_base_late, ex_g);
      }
      let rr_clean_late = await lib.sc.repairAndNormaliseGeom(rr_base_late);
      let rr_ivs = [];
      if (rr_clean_early) {
        rr_ivs.push({ adm_level: 1, endonym: "Assiniboia (Red River Settlement)", geom: rr_clean_early, name: "Red River Basin (Assiniboia)", source: srcs.ohm_us_ca_gl, t_end: lib.ts(1763, 2, 10), t_start: lib.ts(1670, 5, 2) });
      }
      if (rr_clean_late) {
        rr_ivs.push({ adm_level: 1, endonym: "Assiniboia (Red River Settlement)", geom: rr_clean_late, name: "Red River Basin (Assiniboia)", source: srcs.ohm_us_ca_gl, t_end: lib.ts(1818, 10, 20), t_start: lib.ts(1763, 2, 10) });
      }
      await addEnt("CENTAUR_CA_ASSINIBOIA_RED_RIVER", rr_ivs);
    }

    let nt_parts = ca71_by_pr.NT || [];
    let bc_parts = ca71_by_pr.BC || [];
    let bc_u = (bc_parts.length > 0 && ca_land) ? await clipNorm(await lib.uGeoms(bc_parts), ca_land) : null;
    if (nt_parts.length > 0 && ca_land) {
      let nwt_pre = await lib.clipGeom(await lib.uGeoms(nt_parts), ca_land);
      if (nwt_pre && g_rup) nwt_pre = await geomDiff(nwt_pre, g_rup);
      if (nwt_pre && bc_u) nwt_pre = await geomDiff(nwt_pre, bc_u);
      if (nwt_pre) {
        let [g_ath_e, g_ath_w] = await voronoiPartition(nwt_pre, [[-116.0, 61.5], [-135.0, 64.0]]);
        let ts_1763_ath = lib.ts(1763, 2, 10);
        let ts_1819_ath = lib.ts(1819, 1, 29);
        await addEnt("CENTAUR_CA_ATHABASCA_E", [{
          adm_level: 1, endonym: "Athabasca and Mackenzie District", geom: g_ath_e, name: "Athabasca and Mackenzie District",
          source: srcs.borealis_ccri, t_end: ts_1819_ath, t_start: ts_1763_ath
        }], false, true);
        await addEnt("CENTAUR_CA_ATHABASCA_W", [{
          adm_level: 1, endonym: "North-Western Territory (Yukon)", geom: g_ath_w, name: "Yukon and Western Arctic Territory",
          source: srcs.borealis_ccri, t_end: ts_1819_ath, t_start: ts_1763_ath
        }], false, true);
      }
    }

    let nl_parts = ca71_by_pr.NL || [];
    let nl_isl_g = (nl_parts.length > 0 && ca_land) ? await clipNorm(await lib.uGeoms(nl_parts), ca_land) : null;
    let g_avalon = await clipNorm(await polyRel(2830963), ca_land);
    let ts_1583 = lib.ts(1583, 1, 1);
    let ts_1655 = lib.ts(1655, 1, 1);
    let ts_1713 = lib.ts(1713, 4, 11);
    let ts_1824 = lib.ts(1824, 1, 1);
    let ts_1908 = lib.ts(1908, 1, 1);
    if (g_avalon) {
      await addEnt("CENTAUR_NL_AVALON", [{
        adm_level: 1, endonym: "Colony of Newfoundland", geom: g_avalon, name: "Newfoundland Colony",
        source: srcs.ohm_us_ca_gl, t_end: ts_1713, t_start: ts_1583
      }], true, true);
    }
    if (nl_isl_g) {
      let nl_fr_base = g_avalon ? await geomDiff(nl_isl_g, g_avalon) : nl_isl_g;
      let [nl_fr_s, nl_fr_w] = await voronoiPartition(nl_fr_base, [[-54.0, 47.2], [-57.5, 49.8]]);
      await addEnt("CENTAUR_NL_PLAISANCE_S", [{
        adm_level: 1, endonym: "Gouvernement de Plaisance", geom: nl_fr_s, name: "Plaisance (Southern Newfoundland)",
        source: srcs.new_france_hgis, t_end: ts_1713, t_start: ts_1655
      }], true, true);
      await addEnt("CENTAUR_NL_PLAISANCE_W", [{
        adm_level: 1, endonym: "Côte française de Terre-Neuve", geom: nl_fr_w, name: "French Shore (Western Newfoundland)",
        source: srcs.new_france_hgis, t_end: ts_1713, t_start: ts_1655
      }], true, true);
    }
    let g_nf_1763 = await clipNorm(await polyRel(2861327), ca_land);
    let g_nf_1824 = await clipNorm(await polyRel(2828508), ca_land);
    let nf_late_ivs_e = [];
    let nf_late_ivs_w = [];
    if (nl_isl_g) {
      let [nl_u_e, nl_u_w] = await voronoiPartition(nl_isl_g, [[-54.5, 48.2], [-58.2, 49.3]]);
      nf_late_ivs_e.push({ adm_level: 1, endonym: "Colony of Newfoundland", geom: nl_u_e, name: "Newfoundland Colony (Eastern Coast)", source: srcs.ohm_us_ca_gl, t_end: lib.ts(1763, 2, 10), t_start: ts_1713 });
      nf_late_ivs_w.push({ adm_level: 1, endonym: "Colony of Newfoundland", geom: nl_u_w, name: "Newfoundland Colony (Western Coast)", source: srcs.ohm_us_ca_gl, t_end: lib.ts(1763, 2, 10), t_start: ts_1713 });
    }
    let nf_segs = [[g_nf_1763, lib.ts(1763, 2, 10), ts_1824], [g_nf_1824, ts_1824, ts_1908]];
    for (let i = 0; i < nf_segs.length; i++) {
      let [g_nf, t_a, t_b] = nf_segs[i];
      if (g_nf) {
        let [nf_b_e, nf_b_w] = await voronoiPartition(g_nf, [[-54.5, 48.2], [-58.2, 49.3]]);
        nf_late_ivs_e.push({ adm_level: 1, endonym: "Colony of Newfoundland", geom: nf_b_e, name: "Newfoundland Colony (Eastern Coast)", source: srcs.ohm_us_ca_gl, t_end: t_b, t_start: t_a });
        nf_late_ivs_w.push({ adm_level: 1, endonym: "Colony of Newfoundland", geom: nf_b_w, name: "Newfoundland Colony (Western Coast and Labrador)", source: srcs.ohm_us_ca_gl, t_end: t_b, t_start: t_a });
      }
    }
    await addEnt("CENTAUR_NL_COLONY_E", nf_late_ivs_e, true, true);
    await addEnt("CENTAUR_NL_COLONY_W", nf_late_ivs_w, true, true);

    let g_nm = await clipNorm(await polyRel(2841310), null);
    let g_ariz = await clipNorm(await polyRel(2867406), null);
    let g_son1 = await clipNorm(await polyRel(2841240), null);
    let g_cal1770 = await clipNorm(await polyRel(2841226), null);
    let g_cal1786 = await clipNorm(await polyRel(2867047), null);
    let g_cal1804 = await clipNorm(await polyRel(2841225), null);
    let g_cal1821 = await clipNorm(await polyRel(2841224), null);
    let g_cal1836 = await clipNorm(await polyRel(2841223), null);

    let nv_ivs = [];
    let nv_defs = [
      [2841301, lib.ts(1562, 1, 1), lib.ts(1785, 5, 21), "Nueva Vizcaya (Trans-Pecos)", "Nueva Vizcaya", "new_spain_hgis"],
      [2964427, lib.ts(1785, 5, 21), lib.ts(1786, 12, 4), "Nueva Vizcaya (Trans-Pecos)", "Nueva Vizcaya", "new_spain_hgis"],
      [2964428, lib.ts(1786, 12, 4), lib.ts(1822, 1, 1), "Intendancy of Durango (Trans-Pecos)", "Intendencia de Durango", "new_spain_hgis"],
      [2841299, lib.ts(1824, 5, 7), lib.ts(1848, 2, 2), "Chihuahua (Trans-Pecos)", "Chihuahua", "ohm_us_ca_gl"]
    ];
    for (let i = 0; i < nv_defs.length; i++) {
      let [rid_nv, ts0_nv, ts1_nv, nm_nv, en_nv, src_k] = nv_defs[i];
      let g_nv_c = await clipNorm(await polyRel(rid_nv), null);
      if (g_nv_c) {
        nv_ivs.push({ adm_level: 1, endonym: en_nv, geom: g_nv_c, name: nm_nv, source: srcs[src_k], t_end: ts1_nv, t_start: ts0_nv });
      }
    }
    await addEnt("CENTAUR_COL_NUEVA_VIZCAYA_US", nv_ivs, false, false, "CENTAUR_JAGUAR_NUEVA_VIZCAYA");

    if (us_l48) {
      let az_moqui = await dissolveAhcbCounties(
        ahcb_recs, ahcb_shapes, new Set(["Arizona Territory", "Utah Territory"]), 18700101,
        ["Apache", "Navajo", "Yavapai", "Gila", "Pinal", "Graham", "Greenlee", "Cochise", "Kane", "Garfield", "San Juan", "Washington"]
      );
      if (az_moqui) {
        let g_mq = await lib.clipGeom(az_moqui, us_l48);
        if (g_nm && g_mq) g_mq = await geomDiff(g_mq, g_nm);
        if (g_ariz && g_mq) g_mq = await geomDiff(g_mq, g_ariz);
        let g_mq_clean = await lib.sc.repairAndNormaliseGeom(g_mq);
        if (g_mq_clean) {
          await addEnt("CENTAUR_COL_MOQUI_GILA", [{
            adm_level: 1, endonym: "Provincia de Moqui y Gila", geom: g_mq_clean, name: "Moqui and Gila Frontier (Western New Mexico)",
            source: srcs.new_spain_hgis, t_end: lib.ts(1699, 1, 1), t_start: lib.ts(1598, 1, 1)
          }]);
        }
      }
    }

    let son_ivs = [];
    if (g_ariz) {
      son_ivs.push(
        { adm_level: 1, endonym: "Sonora y Sinaloa", geom: g_ariz, name: "Sonora and Sinaloa (Pimería Alta)", source: srcs.new_spain_hgis, t_end: lib.ts(1788, 1, 1), t_start: lib.ts(1565, 1, 1) },
        { adm_level: 1, endonym: "Intendencia de Arizpe", geom: g_ariz, name: "Intendancy of Arizpe (Pimería Alta)", source: srcs.ohm_us_ca_gl, t_end: lib.ts(1821, 9, 27), t_start: lib.ts(1788, 1, 1) }
      );
    }
    if (g_son1) {
      son_ivs.push({ adm_level: 1, endonym: "Sonora", geom: g_son1, name: "Sonora (Gila Frontier)", source: srcs.ohm_us_ca_gl, t_end: lib.ts(1854, 6, 8), t_start: lib.ts(1830, 1, 1) });
    }
    await addEnt("CENTAUR_COL_ARIZPE_SONORA", son_ivs, false, false, "CENTAUR_JAGUAR_ARIZPE_SONORA");

    let cal_ivs = [];
    if (g_cal1770) {
      let cal_early = g_cal1770;
      if (g_nm && cal_early) cal_early = await geomDiff(cal_early, g_nm);
      if (g_ariz && cal_early) cal_early = await geomDiff(cal_early, g_ariz);
      let cal_early_c = await lib.sc.repairAndNormaliseGeom(cal_early);
      if (cal_early_c) {
        cal_ivs.push({ adm_level: 1, endonym: "Provincia de las Californias", geom: cal_early_c, name: "Alta California (Las Californias)", source: srcs.new_spain_hgis, t_end: lib.ts(1770, 6, 3), t_start: lib.ts(1699, 1, 1) });
      }
      cal_ivs.push({ adm_level: 1, endonym: "Las Californias", geom: g_cal1770, name: "Alta California", source: srcs.ohm_us_ca_gl, t_end: lib.ts(1786, 1, 1), t_start: lib.ts(1770, 6, 3) });
    }
    let cal_segs = [
      [g_cal1786, lib.ts(1786, 1, 1), lib.ts(1804, 3, 26), "Las Californias"],
      [g_cal1804, lib.ts(1804, 3, 26), lib.ts(1821, 2, 22), "Alta California"],
      [g_cal1821, lib.ts(1821, 2, 22), lib.ts(1836, 3, 2), "Alta California"],
      [g_cal1836, lib.ts(1836, 3, 2), lib.ts(1848, 2, 2), "Alta California"]
    ];
    for (let i = 0; i < cal_segs.length; i++) {
      let [g_c, t_a, t_b, en_c] = cal_segs[i];
      if (g_c) cal_ivs.push({ adm_level: 1, endonym: en_c, geom: g_c, name: "Alta California", source: srcs.ohm_us_ca_gl, t_end: t_b, t_start: t_a });
    }
    await addEnt("CENTAUR_COL_ALTA_CALIFORNIA", cal_ivs, false, false, "CENTAUR_JAGUAR_CALIFORNIAS");

    if (us_l48) {
      let car1 = await polyRel(2847713);
      let car_n = await polyRel(2847711);
      let car_s = await polyRel(2847712);
      let car_ivs_n = [];
      let car_ivs_s = [];
      if (car1) {
        let c_rem = await lib.clipGeom(car1, us_l48);
        if (ahcb_1700 && c_rem) c_rem = await geomDiff(c_rem, ahcb_1700);
        let [c_n, c_s] = await voronoiPartition(c_rem, [[-76.8, 35.9], [-80.2, 32.8]]);
        car_ivs_n.push({ adm_level: 1, endonym: "Province of Carolina (Albemarle)", geom: c_n, name: "Albemarle-Pamlico Precincts (Northern Carolina)", source: srcs.us_frontier_hgis, t_end: lib.ts(1712, 1, 24), t_start: lib.ts(1663, 3, 24) });
        car_ivs_s.push({ adm_level: 1, endonym: "Province of Carolina (Charles Town)", geom: c_s, name: "Craven-Colleton Interior (Southern Carolina)", source: srcs.us_frontier_hgis, t_end: lib.ts(1712, 1, 24), t_start: lib.ts(1663, 3, 24) });
      }
      if (car_n && car_s) {
        let cn_r = await lib.clipGeom(car_n, us_l48);
        let cs_r = await lib.clipGeom(car_s, us_l48);
        if (ahcb_1700 && cn_r) cn_r = await geomDiff(cn_r, ahcb_1700);
        if (ahcb_1700 && cs_r) cs_r = await geomDiff(cs_r, ahcb_1700);
        car_ivs_n.push({ adm_level: 1, endonym: "Province of North Carolina", geom: await lib.sc.repairAndNormaliseGeom(cn_r), name: "Province of North Carolina", source: srcs.ohm_us_ca_gl, t_end: lib.ts(1729, 7, 25), t_start: lib.ts(1712, 1, 24) });
        car_ivs_s.push({ adm_level: 1, endonym: "Province of South Carolina", geom: await lib.sc.repairAndNormaliseGeom(cs_r), name: "Province of South Carolina", source: srcs.ohm_us_ca_gl, t_end: lib.ts(1729, 7, 25), t_start: lib.ts(1712, 1, 24) });
      }
      await addEnt("CENTAUR_COL_CAROLINA_N", car_ivs_n);
      await addEnt("CENTAUR_COL_CAROLINA_S", car_ivs_s);

      if (ny_oh) {
        let vt_oh = await polyRel(2693680);
        let ny_base = await lib.uGeoms([ny_oh, vt_oh].filter(Boolean));
        let ny_buf = await lib.GeosFramework.buffer({ coordinates: [-73.6, 42.9], type: "Point" }, 3.0);
        let ny_rem = await lib.clipGeom(await lib.clipGeom(ny_base, us_l48), ny_buf);
        if (ahcb_1700 && ny_rem) ny_rem = await geomDiff(ny_rem, ahcb_1700);
        let [ny_u, ny_w] = await voronoiPartition(ny_rem, [[-73.3, 43.4], [-74.6, 41.7]]);
        let ts_ny0 = lib.ts(1665, 1, 1);
        let ts_ny1 = lib.ts(1776, 7, 4);
        await addEnt("CENTAUR_COL_NY_UPPER", [{ adm_level: 1, endonym: "Province of New York", geom: ny_u, name: "Upper Hudson-Champlain Frontier (New York)", source: srcs.us_frontier_hgis, state_id_override: 4969, t_end: ts_ny1, t_start: ts_ny0 }]);
        await addEnt("CENTAUR_COL_NY_WEST", [{ adm_level: 1, endonym: "Province of New York", geom: ny_w, name: "Catskill-Delaware Frontier (New York)", source: srcs.us_frontier_hgis, state_id_override: 4969, t_end: ts_ny1, t_start: ts_ny0 }]);
      }

      let nh_oh = await polyRel(2693679);
      if (nh_oh) {
        let nh_g = await lib.clipGeom(nh_oh, us_l48);
        let [nh_n, nh_s] = await voronoiPartition(nh_g, [[-71.5, 44.3], [-71.0, 43.0]]);
        let ts_nh0 = lib.ts(1680, 1, 1);
        let ts_nh1 = lib.ts(1776, 7, 4);
        await addEnt("CENTAUR_COL_NH_COOS", [{ adm_level: 1, endonym: "Province of New Hampshire", geom: nh_n, name: "Upper Merrimack-Coös Frontier (New Hampshire)", source: srcs.us_frontier_hgis, t_end: ts_nh1, t_start: ts_nh0 }]);
        await addEnt("CENTAUR_COL_NH_COAST", [{ adm_level: 1, endonym: "Province of New Hampshire", geom: nh_s, name: "Piscataqua-Rockingham Coast (New Hampshire)", source: srcs.us_frontier_hgis, t_end: ts_nh1, t_start: ts_nh0 }]);
      }

      let me_oh = await polyRel(2692883);
      if (me_oh) {
        await addEnt("CENTAUR_COL_MAINE_COL", [{
          adm_level: 1, endonym: "District of Maine", geom: await clipNorm(me_oh, us_l48),
          name: "District of Maine (Massachusetts Bay)", source: srcs.us_frontier_hgis,
          t_end: lib.ts(1776, 7, 4), t_start: lib.ts(1691, 10, 7)
        }]);
      }

      let nwt_w_ivs = [];
      let nwt_e_ivs = [];
      let nwt_segs = [
        [2693305, lib.ts(1787, 7, 13), lib.ts(1788, 7, 27)],
        [2693306, lib.ts(1788, 7, 27), lib.ts(1796, 8, 15)],
        [2693308, lib.ts(1796, 8, 15), lib.ts(1800, 7, 4)],
        [2693307, lib.ts(1800, 7, 4), lib.ts(1803, 3, 1)]
      ];
      for (let i = 0; i < nwt_segs.length; i++) {
        let [rid, ts0, ts1] = nwt_segs[i];
        let g_nw = await polyRel(rid);
        if (!g_nw) continue;
        let g_clean = await lib.clipGeom(g_nw, us_l48);
        let [nw_w, nw_e] = await voronoiPartition(g_clean, [[-88.5, 42.0], [-82.8, 40.5]]);
        nwt_w_ivs.push({ adm_level: 1, endonym: "Territory Northwest of the River Ohio", geom: nw_w, name: "Wabash-Illinois-Wisconsin District (Northwest Territory)", source: srcs.ohm_us_ca_gl, t_end: ts1, t_start: ts0 });
        nwt_e_ivs.push({ adm_level: 1, endonym: "Territory Northwest of the River Ohio", geom: nw_e, name: "Ohio-Michigan District (Northwest Territory)", source: srcs.ohm_us_ca_gl, t_end: ts1, t_start: ts0 });
      }
      await addEnt("CENTAUR_COL_NWT_WEST", nwt_w_ivs);
      await addEnt("CENTAUR_COL_NWT_EAST", nwt_e_ivs);

      let plains_seeds = [[-105.5, 47.5], [-104.8, 43.2], [-96.5, 41.5], [-94.5, 45.8]];
      let plains_meta = [
        ["CENTAUR_COL_PLAINS_UPMO", "Upper Missouri Country (Fort Union)", "Upper Missouri Country"],
        ["CENTAUR_COL_PLAINS_POWDER", "Powder River and Black Hills (Fort Laramie)", "Powder River Country"],
        ["CENTAUR_COL_PLAINS_PLATTE", "Platte and Niobrara Plains", "Platte Country"],
        ["CENTAUR_COL_PLAINS_COTEAU", "Coteau des Prairies (Upper Mississippi)", "Coteau des Prairies"]
      ];
      let plains_ivs = [[], [], [], []];
      let mo_rids = [2692879, 2692878, 2692880, 2692803, 2692804, 2692805, 2692933, 2692980, 2692932, 2692982, 2692984, 2693361, 2692992, 2692996, 2692997, 2692998];
      let ts_1804 = lib.ts(1804, 3, 10);
      let ts_1854 = lib.ts(1854, 5, 30);
      for (let i = 0; i < mo_rids.length; i++) {
        let rid_m = mo_rids[i];
        let r_m = rels[rid_m];
        if (!r_m || !r_m.tags) continue;
        let t_m = r_m.tags;
        let ts0_m = parseOhmDate(t_m.start_date, false);
        let ts1_m = parseOhmDate(t_m.end_date, true);
        if (ts0_m === null || ts1_m <= ts0_m) continue;
        ts0_m = Math.max(ts0_m, ts_1804);
        ts1_m = Math.min(ts1_m, ts_1854);
        if (ts1_m <= ts0_m) continue;
        let g_mo = await polyRel(rid_m);
        if (!g_mo) continue;
        let g_mo_c = await lib.clipGeom(g_mo, us_l48);
        let [y_mid, m_mid, d_mid] = lib.uf_time.tsToDate(Math.trunc((ts0_m + ts1_m)/2));
        let ahcb_mid = await ahcbActiveUnion(ahcb_recs, ahcb_shapes, y_mid*10000 + m_mid*100 + d_mid, excl_ahcb_ids);
        if (ahcb_mid && g_mo_c) g_mo_c = await geomDiff(g_mo_c, ahcb_mid);
        g_mo_c = await lib.repairGeom(g_mo_c);
        if (!g_mo_c || (await lib.GeosFramework.area(g_mo_c)) < 0.05) continue;
        let parts_m = await voronoiPartition(g_mo_c, plains_seeds);
        for (let idx_p = 0; idx_p < parts_m.length; idx_p++) {
          let g_pm = parts_m[idx_p];
          if (g_pm) {
            let [, nm_p, en_p] = plains_meta[idx_p];
            plains_ivs[idx_p].push({
              adm_level: 1, endonym: en_p, geom: g_pm, name: nm_p,
              source: srcs.missouri_terr_hgis, t_end: ts1_m, t_start: ts0_m
            });
          }
        }
      }
      for (let idx_p = 0; idx_p < plains_ivs.length; idx_p++) {
        await addEnt(plains_meta[idx_p][0], plains_ivs[idx_p]);
      }
    }

    let g_or1 = await polyRel(2692771);
    let g_or2 = await polyRel(2841617);
    if (g_or1 && ca_us_land) {
      let ts_1790 = lib.ts(1790, 10, 28);
      let ts_1818 = lib.ts(1818, 10, 20);
      let ts_1821 = lib.ts(1821, 2, 22);
      let ts_1846 = lib.ts(1846, 6, 15);
      let ts_1858 = lib.ts(1858, 8, 2);
      let pnw_seeds = [[-124.2, 54.4], [-122.7, 45.6], [-116.5, 43.6]];
      let bc_n_ivs = [];
      let or_n_ivs = [];
      let or_s_ivs = [];
      let bc_s_ivs = [];
      let or_segs = [[g_or1, ts_1790, ts_1818], [g_or1, ts_1818, ts_1821], [g_or2, ts_1821, ts_1846]];
      for (let i = 0; i < or_segs.length; i++) {
        let [g_o, t_a, t_b] = or_segs[i];
        if (!g_o) continue;
        let pnw_parts = [await lib.clipGeom(g_o, ca_us_land)];
        if (bc_u) pnw_parts.push(bc_u);
        let pnw_u = await lib.uGeoms(pnw_parts.filter(Boolean));
        if (g_cal1786 && pnw_u) pnw_u = await geomDiff(pnw_u, g_cal1786);
        let [p_nc, p_col, p_snk] = await voronoiPartition(pnw_u, pnw_seeds);
        let nm_col = (t_a === ts_1790) ? "Nootka-Columbia District" : "Columbia District (Oregon Country)";
        let en_col = (t_a === ts_1790) ? "Costa del Noroeste / Columbia District" : "Columbia District / Oregon Country";
        bc_n_ivs.push({ adm_level: 1, endonym: "New Caledonia", geom: p_nc, name: "New Caledonia (Northern Pacific Slope)", source: srcs.borealis_ccri, t_end: t_b, t_start: t_a });
        or_n_ivs.push({ adm_level: 1, endonym: en_col, geom: p_col, name: nm_col, source: srcs.ohm_us_ca_gl, t_end: t_b, t_start: t_a });
        or_s_ivs.push({ adm_level: 1, endonym: "Oregon Country (Snake Country)", geom: p_snk, name: "Oregon Country (Snake River District)", source: srcs.ohm_us_ca_gl, t_end: t_b, t_start: t_a });
      }
      if (bc_u) {
        let [bc_post_n, bc_post_s] = await voronoiPartition(bc_u, [[-124.2, 54.4], [-122.9, 49.3]]);
        bc_n_ivs.push({ adm_level: 1, endonym: "New Caledonia", geom: bc_post_n, name: "New Caledonia (Northern British Columbia)", source: srcs.borealis_ccri, t_end: ts_1858, t_start: ts_1846 });
        bc_s_ivs.push({ adm_level: 1, endonym: "Colony of Vancouver Island / Columbia District", geom: bc_post_s, name: "Vancouver Island and Fraser District", source: srcs.borealis_ccri, t_end: ts_1858, t_start: ts_1846 });
      }
      await addEnt("CENTAUR_COL_BC_NORTH", bc_n_ivs);
      await addEnt("CENTAUR_COL_OREGON_N", or_n_ivs);
      await addEnt("CENTAUR_COL_OREGON_S", or_s_ivs);
      await addEnt("CENTAUR_COL_BC_SOUTH", bc_s_ivs);
    }

    if (ak_land) {
      let ak_w = await lib.clipGeom(ak_land, lib.GeosFramework.makeBox(-180.0, 49.0, -128.0, 73.0));
      let ak_e = await lib.clipGeom(ak_land, lib.GeosFramework.makeBox(170.0, 49.0, 180.0, 61.0));
      if (ak_w) {
        let ts_1799 = lib.ts(1799, 7, 8);
        let ts_1867 = lib.ts(1867, 10, 18);
        let [g_una_w, g_kod, g_sit, g_mik] = await voronoiPartition(
          ak_w, [[-166.5, 53.9], [-152.4, 57.8], [-135.3, 57.1], [-162.0, 63.5]]
        );
        let g_una = await lib.sc.repairAndNormaliseGeom(await lib.uGeoms([g_una_w, ak_e].filter(Boolean)));
        let rac_defs = [
          ["CENTAUR_COL_RAC_UNALASKA", "Unalaska District (Russian America)", "Уналашкинский отдел", g_una],
          ["CENTAUR_COL_RAC_KODIAK", "Kodiak District (Russian America)", "Кадьякский отдел", g_kod],
          ["CENTAUR_COL_RAC_SITKA", "Novo-Arkhangelsk District (Russian America)", "Новоархангельский отдел", g_sit],
          ["CENTAUR_COL_RAC_NORTHERN", "Northern (Mikhailovsky) District (Russian America)", "Северный (Михайловский) отдел", g_mik]
        ];
        for (let i = 0; i < rac_defs.length; i++) {
          let [uid, nm_r, en_r, g_r] = rac_defs[i];
          await addEnt(uid, [{ adm_level: 1, endonym: en_r, geom: g_r, name: nm_r, source: srcs.russian_america, t_end: ts_1867, t_start: ts_1799 }], false, true);
        }
      }
    }

    //Return statement
    return out;
  };

  module.exports = {
    buildW3Adm1Extras: buildW3Adm1Extras
  };
}
