//Import modules
let fs = require("node:fs");
let path = require("node:path");
let lib = require("../region_extractor_lib.js");
let {
  collapseIntervals,
  fastPrepGeom,
  loadCoastlineMasks,
  normTitleUs,
  parseOhmDate,
  RAW_SH,
  TS_2026_END
} = require("./helpers.js");

//Initialise functions
{
  let extractYmd = function (arg0_date_val, arg1_int_fallback) {
    if (arg0_date_val === null || arg0_date_val === undefined) return null;
    if (arg0_date_val instanceof Date && !Number.isNaN(arg0_date_val.getTime())) {
      return [arg0_date_val.getFullYear(), arg0_date_val.getMonth() + 1, arg0_date_val.getDate()];
    }
    let s = String(arg0_date_val).trim();
    if (!s) return null;
    let m = /^(-?\d{1,4})-(\d{1,2})-(\d{1,2})/.exec(s);
    if (m) return [parseInt(m[1], 10), parseInt(m[2], 10), parseInt(m[3], 10)];
    if (arg1_int_fallback !== null && arg1_int_fallback !== undefined) {
      let n = parseInt(arg1_int_fallback, 10);
      if (!Number.isNaN(n) && n > 0) return [Math.trunc(n/10000), Math.trunc(n/100)%100, n%100];
    }
    //Return statement
    return null;
  };

  let geomDiff = async function (arg0_a, arg1_b) {
    if (!arg0_a) return null;
    if (!arg1_b) return arg0_a;
    let d = await lib.GeosFramework.difference(arg0_a, arg1_b);
    //Return statement
    return d ? await lib.repairGeom(d) : null;
  };

  /**
   * Loads US Census Cartographic Boundary county/district shapefile.
   * @alias centaur.us_adm23.loadCbCounties
   *
   * @param {string} arg0_zip_path
   *
   * @returns {Promise<Array<Object>>}
   */
  let loadCbCounties = async function (arg0_zip_path) {
    //Convert from parameters
    let zip_path = arg0_zip_path;

    //Declare local instance variables
    let feats = await lib.loadZipShapefileFeatures(zip_path, /\.shp$/i, "utf8");
    let out = [];
    let skip_sts = new Set(["PR", "VI", "GU", "MP"]);

    for (let i = 0; i < feats.length; i++) {
      let [r, g] = feats[i];
      let st = String(r.STUSPS || "");
      if (skip_sts.has(st)) continue;
      if (!g) continue;
      out.push({
        geoid: String(r.GEOID || "").padStart(5, "0"),
        st: st,
        name: String(r.NAME || ""),
        namelsad: String(r.NAMELSAD || ""),
        geom: g
      });
    }
    //Return statement
    return out;
  };

  /**
   * Builds US county/parish/borough/census-area timelines from AtlasHCB (1629-2000) + CB2020/CB2024 (2001-2026).
   * @alias centaur.us_adm23.buildUsCountyEntities
   *
   * @param {Object} arg0_meta
   * @param {Object} arg1_tables
   * @param {Array<Object>} arg2_ahcb_recs
   * @param {Array<Object>} arg3_ahcb_shapes
   * @param {Array<Object>} arg4_cb20
   * @param {Array<Object>} arg5_cb24
   *
   * @returns {Promise<Array<Object>>}
   */
  let buildUsCountyEntities = async function (arg0_meta, arg1_tables, arg2_ahcb_recs, arg3_ahcb_shapes, arg4_cb20, arg5_cb24) {
    //Convert from parameters
    let ahcb_recs = arg2_ahcb_recs;
    let ahcb_shapes = arg3_ahcb_shapes;
    let cb20 = arg4_cb20;
    let cb24 = arg5_cb24;
    let meta = arg0_meta;
    let tables = arg1_tables || {};

    //Declare local instance variables
    let ak_periods = tables.ak_periods || [];
    let excl_ids = new Set(meta.excluded_ahcb_ids || []);
    let fips_alias = { "02158": "aks_wadehampton", "46102": "sds_shannon" };
    let fips_to_ahcb_id = {};
    let fips_to_state_name = {};
    let grouped = {};
    let hi_endo_map = meta.hawaii_county_endonyms || {};
    let sc_circuit_dists = new Set(["scs_camdendist", "scs_cherawsdist", "scs_ninetysixdist", "scs_pinckneydist", "scs_washingtondist"]);
    let sc_county_spans = {};
    let srcs = meta.sources;
    let st_1866 = new Set(tables._st_1866 || []);
    let st_abbr_full = tables.st_abbr_full || {};
    let st_north_1845 = new Set([
      "Connecticut", "Delaware", "District of Columbia", "Illinois", "Indiana", "Massachusetts",
      "Michigan", "New Hampshire", "New Jersey", "New York", "Ohio", "Pennsylvania",
      "Rhode Island", "Vermont", "Wisconsin"
    ]);
    let treated_nca_names = {
      gas_nca: ["Creek-Cherokee Frontier (Georgia)", "Creek-Cherokee Treaty Lands"],
      scs_nca5: ["Cherokee Territory (South Carolina)", "Cherokee Lands"],
      tns_nca1: ["Cherokee-Chickasaw Indian Lands (Tennessee)", "Cherokee-Chickasaw Lands"],
      tns_nca2: ["Cherokee-Cumberland Frontier (Tennessee)", "Cherokee-Cumberland Lands"]
    };

    for (let i = 0; i < ahcb_recs.length; i++) {
      let r = ahcb_recs[i];
      let fp_raw = String(r.FIPS !== undefined && r.FIPS !== null ? r.FIPS : "").trim();
      let fp = fp_raw ? fp_raw.padStart(5, "0") : "";
      let rid = String(r.ID || "").trim();
      if (fp && parseInt(r.END_N, 10) === 20001231 && !excl_ids.has(rid)) {
        fips_to_ahcb_id[fp] = rid;
        fips_to_state_name[fp] = String(r.STATE_TERR || "").trim();
      }
      let st_sc = String(r.STATE_TERR || "").trim();
      let ct_sc = String(r.CNTY_TYPE || "").trim();
      if ((st_sc === "South Carolina Colony" || st_sc === "South Carolina") && ct_sc === "County") {
        if (!sc_county_spans[rid]) sc_county_spans[rid] = [];
        sc_county_spans[rid].push([parseInt(r.START_N, 10), parseInt(r.END_N, 10)]);
      }
    }

    for (let i = 0; i < ahcb_recs.length; i++) {
      let r = ahcb_recs[i];
      let rid = String(r.ID || "").trim();
      let nm_raw = String(r.NAME || "").trim();
      if (excl_ids.has(rid)) continue;
      if (!treated_nca_names[rid] && (rid.toLowerCase().includes("_nca") || /\bNCA\b/.test(nm_raw.toUpperCase()))) continue;
      let st_terr = String(r.STATE_TERR || "").trim();
      let ct = String(r.CNTY_TYPE || "").trim();
      let d0_ymd = extractYmd(r.START_DATE, r.START_N);
      let d1_ymd = extractYmd(r.END_DATE, r.END_N);
      if (!d0_ymd || !d1_ymd) continue;
      let start_n = parseInt(r.START_N, 10);
      let end_n = parseInt(r.END_N, 10);
      let [d0_yr, d0_mo, d0_dy] = d0_ymd;
      let [d1_yr, d1_mo, d1_dy] = d1_ymd;

      if (st_terr === "South Carolina Colony" || st_terr === "South Carolina") {
        if (ct === "County" && start_n >= 17060101 && start_n < 17850101) continue;
        if (ct === "Parish" && (start_n >= 17690729 || end_n > 17690729)) {
          if (start_n >= 17690729) continue;
          d1_yr = 1769;
          d1_mo = 7;
          d1_dy = 28;
        }
        if (ct === "District") {
          let base_sc = rid.endsWith("dist") ? rid.slice(0, -4) : "";
          let spans = sc_county_spans[base_sc] || [];
          let has_dup_cnty = spans.some(function (sp) { return sp[0] <= end_n && sp[1] > Math.max(start_n, 17850101); });
          if (sc_circuit_dists.has(rid) || has_dup_cnty) {
            if (start_n >= 17850101) continue;
            if (end_n > 17850101) {
              d1_yr = 1785;
              d1_mo = 1;
              d1_dy = 1;
            }
          }
        }
      }

      if (rid === "aks_northerndist" || rid === "aks_southerndist") {
        if (end_n <= 19000531) continue;
        if (start_n < 19000601) {
          d0_yr = 1900;
          d0_mo = 6;
          d0_dy = 1;
        }
      }

      if (st_terr === "Hawaii Territory") {
        if (end_n < 19050701) continue;
        if (start_n < 19050701) {
          d0_yr = 1905;
          d0_mo = 7;
          d0_dy = 1;
        }
      }

      let ts0 = lib.ts(d0_yr, d0_mo, d0_dy);
      let ts1 = lib.ts(d1_yr, d1_mo, d1_dy) + lib.DAY_MINUTES;
      if (ts1 <= ts0) continue;

      let g = await fastPrepGeom(ahcb_shapes[i]);
      if (!g) continue;

      let adm_lvl = 2;
      let disp_nm = "";
      let endo = "";
      let fp = "";
      if (treated_nca_names[rid]) {
        [disp_nm, endo] = treated_nca_names[rid];
      } else {
        disp_nm = normTitleUs(nm_raw, ct, st_terr, String(r.CHANGE || ""));
        let fp_s = String(r.FIPS !== undefined && r.FIPS !== null ? r.FIPS : "").trim();
        fp = fp_s ? fp_s.padStart(5, "0") : "";
        endo = (hi_endo_map[fp] !== undefined) ? hi_endo_map[fp] : disp_nm;
      }

      let key = `${rid}|${adm_lvl}`;
      if (!grouped[key]) grouped[key] = [];
      let ts_cut = lib.ts(1913, 1, 1);
      if (fp.startsWith("02") || fp.startsWith("15") || st_terr.toLowerCase().includes("alaska") || st_terr.toLowerCase().includes("hawaii")) {
        ts_cut = lib.ts(1959, 8, 21);
      } else if (st_north_1845.has(st_terr)) {
        ts_cut = lib.ts(1845, 1, 1);
      } else if (st_1866.has(st_terr)) {
        ts_cut = lib.ts(1866, 1, 1);
      }

      let base_iv = {
        geom: g, name: disp_nm, endonym: endo,
        adm_level: adm_lvl, source: srcs.ahcb,
        fips: fp, st_terr: st_terr
      };
      if (ts0 >= ts_cut) {
        grouped[key].push(Object.assign({}, base_iv, { t_start: ts0, t_end: ts1, state_id_override: 5486 }));
      } else if (ts1 > ts_cut) {
        grouped[key].push(Object.assign({}, base_iv, { t_start: ts0, t_end: ts_cut }));
        grouped[key].push(Object.assign({}, base_iv, { t_start: ts_cut, t_end: ts1, state_id_override: 5486 }));
      } else {
        grouped[key].push(Object.assign({}, base_iv, { t_start: ts0, t_end: ts1 }));
      }
    }

    let ts_2001 = lib.ts(2001, 1, 1);
    let ts_2022 = lib.ts(2022, 6, 6);
    let addCb = async function (arg0_items, arg1_ts_a, arg2_ts_b, arg3_is_cb24) {
      for (let i = 0; i < arg0_items.length; i++) {
        let it = arg0_items[i];
        if (it.st === "AS") continue;
        let fp = it.geoid;
        let rid = fips_alias[fp] || fips_to_ahcb_id[fp] || `cb_${fp}`;
        if (!arg3_is_cb24 && fp === "51560") continue;
        let ts_start_use = arg1_ts_a;
        let ts_end_use = (!arg3_is_cb24 && fp === "51515") ? lib.ts(2013, 7, 1) : arg2_ts_b;
        let g = await fastPrepGeom(it.geom);
        if (!g) continue;
        let disp_nm = it.namelsad ? it.namelsad : it.name;
        if (fp === "11001") {
          disp_nm = "District of Columbia";
        } else if (String(disp_nm).includes("(IC)") || (["VA", "MD", "MO", "NV"].includes(it.st) && disp_nm.toLowerCase().includes("city") && !disp_nm.toLowerCase().endsWith("city and borough"))) {
          disp_nm = disp_nm.replace(/\s+city$/i, " (Independent City)");
        }
        let endo = (hi_endo_map[fp] !== undefined) ? hi_endo_map[fp] : disp_nm;
        let key = `${rid}|2`;
        if (!grouped[key]) grouped[key] = [];
        grouped[key].push({
          t_start: ts_start_use, t_end: ts_end_use, geom: g,
          name: disp_nm, endonym: endo,
          adm_level: 2, source: srcs.us_census_cb,
          fips: fp, st_terr: st_abbr_full[it.st] || it.st,
          state_id_override: 5486
        });
      }
    };
    await addCb(cb20, ts_2001, ts_2022, false);
    await addCb(cb24, ts_2022, TS_2026_END, true);

    let ak_land = (await loadCoastlineMasks()).ak_land;
    if (ak_land) {
      for (let i = 0; i < ak_periods.length; i++) {
        let [rid_list, north_pair, south_pair] = ak_periods[i];
        let north_k = `${north_pair[0]}|${north_pair[1]}`;
        let south_k = `${south_pair[0]}|${south_pair[1]}`;
        if (!grouped[north_k] || !grouped[south_k]) continue;
        let cov_parts = [];
        for (let x = 0; x < rid_list.length; x++) {
          let rk_ivs = grouped[`${rid_list[x]}|2`] || [];
          for (let y = 0; y < rk_ivs.length; y++) {
            if (rk_ivs[y].geom) cov_parts.push(rk_ivs[y].geom);
          }
        }
        if (cov_parts.length === 0) continue;
        let cov_u = await lib.uGeoms(cov_parts);
        if (!cov_u) continue;
        let rem_ak = await geomDiff(ak_land, cov_u);
        if (!rem_ak) continue;
        let rem_geoms = (rem_ak.type === "Polygon") ? [rem_ak] : (rem_ak.coordinates || []).map(function (c) { return { type: "Polygon", coordinates: c }; });
        let n_extra = [];
        let s_extra = [];
        for (let x = 0; x < rem_geoms.length; x++) {
          let pg = rem_geoms[x];
          if ((await lib.GeosFramework.area(pg)) < 0.002) continue;
          let c_pt = await lib.GeosFramework.representativePoint(pg);
          if (c_pt && (c_pt[0] > 170.0 || c_pt[1] < 60.0)) s_extra.push(pg);
          else n_extra.push(pg);
        }
        let merge_targets = [[north_k, n_extra], [south_k, s_extra]];
        for (let x = 0; x < merge_targets.length; x++) {
          let [dst_k, extra_parts] = merge_targets[x];
          if (extra_parts.length === 0) continue;
          let ex_u = await lib.uGeoms(extra_parts);
          if (!ex_u) continue;
          for (let y = 0; y < grouped[dst_k].length; y++) {
            let iv_a = grouped[dst_k][y];
            if (iv_a.geom) {
              let merged_g = await fastPrepGeom(await lib.uGeoms([iv_a.geom, ex_u]));
              if (merged_g) iv_a.geom = merged_g;
            }
          }
        }
      }
    }

    let entities = [];
    let keys = Object.keys(grouped).sort();
    for (let i = 0; i < keys.length; i++) {
      let key = keys[i];
      let sep = key.lastIndexOf("|");
      let rid = key.slice(0, sep);
      let adm_lvl = parseInt(key.slice(sep + 1), 10);
      let collapsed = await collapseIntervals(grouped[key]);
      let is_isl = collapsed.some(function (iv) { return iv.st_terr === "Hawaii" || iv.st_terr === "Hawaii Territory"; });
      let rid_l = rid.toLowerCase();
      let is_rem_ak = rid_l.includes("aleutian") || rid_l.includes("unalaska") || rid_l.includes("kodiak")
        || collapsed.some(function (iv) { return ["02010", "02013", "02016", "02150"].includes(iv.fips); });
      entities.push({
        entity_uid: `CENTAUR_US_L${adm_lvl}_${rid}`,
        adm_level: adm_lvl,
        is_island: is_isl || is_rem_ak,
        allow_remote: is_isl || is_rem_ak,
        intervals: collapsed
      });
    }
    //Return statement
    return entities;
  };

  /**
   * Builds US County Subdivision / MCD / CCD (ADM3, 2000-2026) entities from CB2019, CB2020 & CB2024.
   * @alias centaur.us_adm23.buildUsCousubEntities
   *
   * @param {Object} arg0_meta
   * @param {Object} arg1_tables
   *
   * @returns {Promise<Array<Object>>}
   */
  let buildUsCousubEntities = async function (arg0_meta, arg1_tables) {
    //Convert from parameters
    let meta = arg0_meta;
    let tables = arg1_tables || {};

    //Declare local instance variables
    let cb_specs = [
      ["cb_2019_us_cousub_500k.zip", lib.ts(2000, 1, 1), lib.ts(2020, 1, 1)],
      ["cb_2020_us_cousub_500k.zip", lib.ts(2020, 1, 1), lib.ts(2022, 6, 6)],
      ["cb_2024_us_cousub_500k.zip", lib.ts(2022, 6, 6), TS_2026_END]
    ];
    let grouped = {};
    let lsad_prefix = { "28": "District", "30": "Precinct", "45": "Township" };
    let srcs = meta.sources;
    let st_fp_map = tables.st_fp_map || {};

    for (let i = 0; i < cb_specs.length; i++) {
      let [zname, ts0, ts1] = cb_specs[i];
      let zp = path.join(RAW_SH, zname);
      if (!fs.existsSync(zp)) continue;
      let feats = await lib.loadZipShapefileFeatures(zp, /\.shp$/i, "utf8");
      for (let x = 0; x < feats.length; x++) {
        let [r, raw_g] = feats[x];
        let stfp = String(r.STATEFP || "").trim().padStart(2, "0");
        let st = st_fp_map[stfp];
        if (!st || String(r.COUSUBFP || "").trim() === "00000") continue;
        let g = await fastPrepGeom(raw_g, 0.0008);
        if (!g) continue;
        let geoid = String(r.GEOID || "").trim().padStart(10, "0");
        let ns_id = String(r.COUSUBNS || "").trim();
        let key_u = (stfp === "09" && ns_id) ? `09_NS_${ns_id}` : geoid;
        let disp = String(r.NAMELSAD || r.NAME || "").trim();
        if (/^\d+$/.test(disp)) {
          let lsad = String(r.LSAD || "").trim();
          disp = `${lsad_prefix[lsad] || "District"} ${disp}`;
        }
        if (!grouped[key_u]) grouped[key_u] = [];
        grouped[key_u].push({
          t_start: ts0, t_end: ts1, geom: g,
          name: `${disp} (${st})`, endonym: disp,
          adm_level: 3, source: srcs.us_census_cousub,
          state_id_override: 5486,
          is_island: st === "HI"
        });
      }
    }

    let entities = [];
    let keys = Object.keys(grouped).sort();
    for (let i = 0; i < keys.length; i++) {
      let key_u = keys[i];
      let collapsed = await collapseIntervals(grouped[key_u]);
      let is_isl = collapsed.some(function (iv) { return Boolean(iv.is_island); });
      entities.push({
        entity_uid: `CENTAUR_US_ADM3_${key_u}`,
        adm_level: 3,
        is_island: is_isl,
        allow_remote: is_isl,
        intervals: collapsed
      });
    }
    //Return statement
    return entities;
  };

  /**
   * Builds historical pre-2000 US towns & civil townships (ADM3) from OHM admin_level=7/8.
   * @alias centaur.us_adm23.buildOhmUsTownsEntities
   *
   * @param {Object} arg0_meta
   * @param {Object} arg1_rels
   * @param {Function} arg2_poly_rel
   *
   * @returns {Promise<Array<Object>>}
   */
  let buildOhmUsTownsEntities = async function (arg0_meta, arg1_rels, arg2_poly_rel) {
    //Convert from parameters
    let meta = arg0_meta;
    let polyRel = arg2_poly_rel;
    let rels = arg1_rels;

    //Declare local instance variables
    let grouped = {};
    let srcs = meta.sources;
    let ts_2000 = lib.ts(2000, 1, 1);

    let rids = Object.keys(rels);
    for (let i = 0; i < rids.length; i++) {
      let rid = rids[i];
      let r = rels[rid];
      let t = r.tags || {};
      if (t.boundary !== "administrative" || (t.admin_level !== "7" && t.admin_level !== "8")) continue;
      let ts0 = parseOhmDate(t.start_date, false);
      let ts1 = parseOhmDate(t.end_date, true);
      if (ts0 === null || ts1 <= ts0 || ts0 >= ts_2000) continue;
      ts1 = Math.min(ts1, ts_2000);
      let g = await fastPrepGeom(await polyRel(rid), 0.0004);
      if (!g) continue;
      let c_pt = await lib.GeosFramework.centroid(g);
      if (!c_pt) continue;
      let cx = Math.round(c_pt[0]*10)/10;
      let cy = Math.round(c_pt[1]*10)/10;
      if (!(cx >= -95.0 && cx <= -65.0 && cy >= 24.0 && cy <= 48.0)) continue;
      let nm = String(t["name:en"] || t.name || "").trim();
      if (!nm || lib.sc.BAD_NAME_RE.test(nm)) continue;
      let slug = nm.toUpperCase().replace(/[^A-Z0-9]+/g, "_").replace(/^_+|_+$/g, "").slice(0, 28);
      let gk = `${t.admin_level}_${slug}_${Math.trunc((cx + 100)*10)}_${Math.trunc(cy*10)}`;
      let ts_us_cut = lib.ts(cy < 39.7 ? 1866 : 1845, 1, 1);
      let is_core_us_ohm = (cy < 41.6) || (cx > -73.0 && cy < 44.9);
      if (!grouped[gk]) grouped[gk] = [];
      if (is_core_us_ohm && ts0 >= ts_us_cut) {
        grouped[gk].push({
          t_start: ts0, t_end: ts1, geom: g,
          name: nm, endonym: nm,
          adm_level: 3, source: srcs.ohm_us_towns,
          state_id_override: 5486
        });
      } else if (is_core_us_ohm && ts1 > ts_us_cut) {
        grouped[gk].push({
          t_start: ts0, t_end: ts_us_cut, geom: g,
          name: nm, endonym: nm,
          adm_level: 3, source: srcs.ohm_us_towns
        });
        grouped[gk].push({
          t_start: ts_us_cut, t_end: ts1, geom: g,
          name: nm, endonym: nm,
          adm_level: 3, source: srcs.ohm_us_towns,
          state_id_override: 5486
        });
      } else {
        grouped[gk].push({
          t_start: ts0, t_end: ts1, geom: g,
          name: nm, endonym: nm,
          adm_level: 3, source: srcs.ohm_us_towns
        });
      }
    }

    let entities = [];
    let keys = Object.keys(grouped).sort();
    for (let i = 0; i < keys.length; i++) {
      let gk = keys[i];
      let ivs_s = grouped[gk].slice().sort(function (a, b) {
        return (a.t_start !== b.t_start) ? (a.t_start - b.t_start) : (a.t_end - b.t_end);
      });
      let fixed = [];
      for (let x = 0; x < ivs_s.length; x++) {
        let iv = ivs_s[x];
        if (fixed.length > 0 && iv.t_start < fixed[fixed.length - 1].t_end) {
          iv = Object.assign({}, iv, { t_start: fixed[fixed.length - 1].t_end });
        }
        if (iv.t_end > iv.t_start) fixed.push(iv);
      }
      if (fixed.length === 0) continue;
      let collapsed = await collapseIntervals(fixed);
      entities.push({
        entity_uid: `CENTAUR_US_ADM3_OHM_${gk}`,
        adm_level: 3, is_island: false, allow_remote: false,
        intervals: collapsed
      });
    }
    //Return statement
    return entities;
  };

  module.exports = {
    buildOhmUsTownsEntities: buildOhmUsTownsEntities,
    buildUsCountyEntities: buildUsCountyEntities,
    buildUsCousubEntities: buildUsCousubEntities,
    loadCbCounties: loadCbCounties
  };
}
