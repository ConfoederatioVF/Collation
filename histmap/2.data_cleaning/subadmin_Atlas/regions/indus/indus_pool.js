//Import modules
let path = require("node:path");
let lib = require(path.join(__dirname, "..", "region_extractor_lib.js"));

//Initialise constants
let GeosFramework = lib.GeosFramework;
let uf_time = lib.uf_time;

let POOL_INDEX_CACHE = new WeakMap();
let _indus_tables_cache = null;

//Initialise functions
{
  /**
   * Loads and caches static lookup tables for INDUS from `config/regions/indus_tables.json5`.
   * @alias indus_pool.getIndusTables
   *
   * @returns {Object}
   */
  let getIndusTables = function () {
    if (_indus_tables_cache === null) _indus_tables_cache = lib.loadRegionTables("indus");
    //Return statement
    return _indus_tables_cache;
  };

  /**
   * Normalises text to lowercase ASCII alphanumeric key.
   * @alias indus_pool.nk
   *
   * @param {string} arg0_text
   *
   * @returns {string}
   */
  let nk = function (arg0_text) {
    //Convert from parameters
    let s = String(arg0_text || "").normalize("NFKD").replace(/[\u0300-\u036f]/g, "");
    //Return statement
    return s.toLowerCase().trim().replace(/[^a-z0-9]+/g, "");
  };

  /**
   * Computes `a \ b` and repairs result; returns `null` if difference is empty.
   * @alias indus_pool.safeDiff
   *
   * @param {Object} arg0_a
   * @param {Object} arg1_b
   *
   * @returns {Promise<Object|null>}
   */
  let safeDiff = async function (arg0_a, arg1_b) {
    //Guard clauses
    if (!arg0_a || !arg1_b) return arg0_a || null;

    //Function body
    let diff = await GeosFramework.difference(arg0_a, arg1_b);

    //Return statement
    return diff ? await lib.repairGeom(diff) : null;
  };

  /**
   * Repairs and simplifies a polygonal geometry with fallback to the original geometry.
   * @alias indus_pool.simplifyRepair
   *
   * @param {Object} arg0_geom
   * @param {number} [arg1_tol=0.001]
   *
   * @returns {Promise<Object|null>}
   */
  let simplifyRepair = async function (arg0_geom, arg1_tol) {
    //Convert from parameters
    let geom = arg0_geom;
    let tol = (arg1_tol !== undefined) ? arg1_tol : 0.001;

    //Guard clauses
    if (!geom) return null;

    //Function body
    let gs = await GeosFramework.simplify(geom, tol, true);
    let rep = gs ? await lib.repairGeom(gs) : null;

    //Return statement
    return rep || geom;
  };

  /**
   * Builds cached geometry lookup across `dm_2001_Dist.shp`, `gb_PAK_ADM2`, `gb_BGD_ADM2`, and `gb_LKA_ADM2`.
   * @alias indus_pool.buildDistrictPool
   *
   * @param {Object} arg0_geoms
   * @param {string} arg1_raw_dir
   *
   * @returns {Promise<Object>}
   */
  let buildDistrictPool = async function (arg0_geoms, arg1_raw_dir) {
    //Convert from parameters
    let geoms = arg0_geoms;
    let raw_dir = arg1_raw_dir;

    //Declare local instance variables
    let alias_extra = getIndusTables().ALIAS_EXTRA || {};
    let canon_bboxes = [];
    let canon_raw = [];
    let pool = {};
    let seen_canon = new Set();

    let regCanon = async function (arg_g) {
      if (!arg_g) return;
      let a = await GeosFramework.area(arg_g);
      if (a <= 0.0) return;
      let cen = await GeosFramework.centroid(arg_g);
      let cx = cen ? cen[0] : 0.0;
      let cy = cen ? cen[1] : 0.0;
      let sig = `${a.toFixed(4)}|${cx.toFixed(3)}|${cy.toFixed(3)}`;
      if (!seen_canon.has(sig)) {
        seen_canon.add(sig);
        let gs = await simplifyRepair(arg_g, 0.002);
        let bb = GeosFramework.bounds(gs);
        if (gs && bb) {
          canon_raw.push(gs);
          canon_bboxes.push(bb);
        }
      }
    };

    //Function body
    let sf2_feats = await lib.loadShapefileFeatures(path.join(raw_dir, "dm_2001_Dist.shp"));
    for (let i = 0; i < sf2_feats.length; i++) {
      let f = sf2_feats[i];
      if (!f.geometry) continue;
      let nm = String((f.properties || {}).DISTRICT || "").trim();
      if (!nm || nm === "Data Not Available") continue;
      let g = await lib.repairGeom(f.geometry);
      if (g) {
        await regCanon(g);
        let k = nk(nm);
        if (!pool[k]) pool[k] = [];
        pool[k].push(g);
        let aks = alias_extra[k] || [];
        for (let x = 0; x < aks.length; x++) {
          let ak = aks[x];
          if (!pool[ak]) pool[ak] = [];
          pool[ak].push(g);
        }
      }
    }

    let pak_list = geoms.pak_adm2 || [];
    for (let i = 0; i < pak_list.length; i++) {
      let u = pak_list[i];
      await regCanon(u.geometry);
      let k = nk(u.name);
      if (!pool[k]) pool[k] = [];
      pool[k].push(u.geometry);
      let aks = alias_extra[k] || [];
      for (let x = 0; x < aks.length; x++) {
        let ak = aks[x];
        if (!pool[ak]) pool[ak] = [];
        pool[ak].push(u.geometry);
      }
    }

    let bgd_list = geoms.bgd_adm2 || [];
    for (let i = 0; i < bgd_list.length; i++) {
      let u = bgd_list[i];
      await regCanon(u.geometry);
      let k = nk(u.name);
      if (!pool[k]) pool[k] = [u.geometry];
    }

    let bgd_regs = geoms.bgd_regions || {};
    for (let [k, g] of Object.entries(bgd_regs)) {
      let nkey = nk(k);
      if (!pool[nkey]) pool[nkey] = [];
      pool[nkey].push(g);
    }

    let lka_list = geoms.lka_adm2 || [];
    for (let i = 0; i < lka_list.length; i++) {
      let u = lka_list[i];
      await regCanon(u.geometry);
      let nm_l = String(u.name || "").replace(/\s+District$/, "").trim();
      let nkey = nk(nm_l);
      if (!pool[nkey]) pool[nkey] = [];
      pool[nkey].push(u.geometry);
    }

    let out_pool = {};
    for (let [k, gs] of Object.entries(pool)) {
      let u = (gs.length === 1) ? gs[0] : await lib.uGeoms(gs);
      if (u) out_pool[k] = u;
    }

    if (canon_raw.length > 0) {
      let idx_obj = GeosFramework.buildSpatialIndex(canon_bboxes);
      POOL_INDEX_CACHE.set(out_pool, { canon_raw: canon_raw, tree: idx_obj });
    }

    //Return statement
    return out_pool;
  };

  /**
   * Snaps a coarse/frame-cut polygon onto overlapping natural district boundaries.
   * @alias indus_pool.snapPolygonToDistricts
   *
   * @param {Object} arg0_geom
   * @param {Object} arg1_pool
   * @param {number} [arg2_min_ratio=0.45]
   * @param {Object|null} [arg3_domain_clip=null]
   * @param {Object|null} [arg4_exclude_geom=null]
   *
   * @returns {Promise<Object|null>}
   */
  let snapPolygonToDistricts = async function (
    arg0_geom,
    arg1_pool,
    arg2_min_ratio,
    arg3_domain_clip,
    arg4_exclude_geom
  ) {
    //Convert from parameters
    let domain_clip = arg3_domain_clip || null;
    let exclude_geom = arg4_exclude_geom || null;
    let geom = arg0_geom;
    let min_ratio = (arg2_min_ratio !== undefined) ? arg2_min_ratio : 0.45;
    let pool = arg1_pool;

    //Guard clauses
    if (!geom || !pool) return null;
    let entry = POOL_INDEX_CACHE.get(pool);
    if (!entry) return null;

    //Declare local instance variables
    let bb = GeosFramework.bounds(geom);
    if (!bb) return null;
    let hits = [];

    //Function body
    let cand_idxs = entry.tree.search(bb[0], bb[1], bb[2], bb[3]);
    for (let i = 0; i < cand_idxs.length; i++) {
      let dg = entry.canon_raw[cand_idxs[i]];
      if (!(await GeosFramework.intersects(dg, geom))) continue;
      let inter = await GeosFramework.intersection(dg, geom);
      let ia = inter ? await GeosFramework.area(inter) : 0.0;
      let da = await GeosFramework.area(dg);
      if (ia/Math.max(1e-9, da) >= min_ratio) hits.push(dg);
    }

    if (hits.length === 0) return null;
    let snapped = (hits.length === 1) ? hits[0] : await lib.uGeoms(hits);
    if (!snapped) return null;

    if (domain_clip) {
      if (!(await GeosFramework.contains(domain_clip, snapped))) {
        let sc_g = await lib.clipGeom(snapped, domain_clip);
        if (!sc_g) return null;
        snapped = sc_g;
      }
    }
    if (exclude_geom) {
      if (await GeosFramework.intersects(exclude_geom, snapped)) {
        let se_g = await safeDiff(snapped, exclude_geom);
        if (!se_g) return null;
        snapped = se_g;
      }
    }

    //Return statement
    return await simplifyRepair(snapped, 0.001);
  };

  /**
   * Dissolves a list of district names from `arg0_pool` into one repaired geometry.
   * @alias indus_pool.dissolve
   *
   * @param {Object} arg0_pool
   * @param {Array<string>} arg1_names
   *
   * @returns {Promise<Object|null>}
   */
  let dissolve = async function (arg0_pool, arg1_names) {
    //Convert from parameters
    let names = arg1_names || [];
    let pool = arg0_pool || {};

    //Declare local instance variables
    let gs = [];

    //Function body
    for (let i = 0; i < names.length; i++) {
      let g = pool[nk(names[i])];
      if (g) gs.push(g);
    }
    if (gs.length === 0) return null;
    let res = (gs.length === 1) ? gs[0] : await lib.uGeoms(gs);
    if (!res) return null;

    //Return statement
    return await simplifyRepair(res, 0.001);
  };

  /**
   * Dissolves whole natural districts whose majority overlaps `arg2_pg_ref` to prevent frame cuts.
   * @alias indus_pool.dissolveByPolityMajority
   *
   * @param {Object} arg0_pool
   * @param {Array<string>} arg1_names
   * @param {Object} arg2_pg_ref
   * @param {number} [arg3_min_ratio=0.45]
   *
   * @returns {Promise<Object|null>}
   */
  let dissolveByPolityMajority = async function (arg0_pool, arg1_names, arg2_pg_ref, arg3_min_ratio) {
    //Convert from parameters
    let min_ratio = (arg3_min_ratio !== undefined) ? arg3_min_ratio : 0.45;
    let names = arg1_names || [];
    let pg_ref = arg2_pg_ref;
    let pool = arg0_pool || {};

    //Declare local instance variables
    let whole_hits = [];

    //Function body
    for (let i = 0; i < names.length; i++) {
      let g = pool[nk(names[i])];
      if (!g || !(await GeosFramework.intersects(g, pg_ref))) continue;
      let inter = await GeosFramework.intersection(g, pg_ref);
      let ia = inter ? await GeosFramework.area(inter) : 0.0;
      let ga = await GeosFramework.area(g);
      if (ia/Math.max(1e-9, ga) >= min_ratio) whole_hits.push(g);
    }
    if (whole_hits.length === 0) return null;
    let res = (whole_hits.length === 1) ? whole_hits[0] : await lib.uGeoms(whole_hits);
    if (!res) return null;

    //Return statement
    return await simplifyRepair(res, 0.001);
  };

  /**
   * Returns union geometry of `arg1_sid` in `DefactoIndex` at `arg2_ts`, or `null`.
   * @alias indus_pool.polityGeomAt
   *
   * @param {Object} arg0_idx
   * @param {number} arg1_sid
   * @param {number} arg2_ts
   *
   * @returns {Promise<Object|null>}
   */
  let polityGeomAt = async function (arg0_idx, arg1_sid, arg2_ts) {
    //Convert from parameters
    let idx = arg0_idx;
    let sid = parseInt(arg1_sid, 10);
    let ts_val = arg2_ts;

    //Declare local instance variables
    let gs = [];

    //Function body
    for (let i = 0; i < idx.intervals.length; i++) {
      let iv = idx.intervals[i];
      if (parseInt(iv.state_id, 10) === sid && iv.t_start <= ts_val && ts_val < iv.t_end) {
        let g = idx.getGeom(iv.geom_idx);
        if (g) gs.push(g);
      }
    }
    if (gs.length === 0) return null;

    //Return statement
    return (gs.length === 1) ? gs[0] : await lib.uGeoms(gs);
  };

  /**
   * Returns `[min_t_start, max_t_end]` of `arg1_sid` in `DefactoIndex`, or `null`.
   * @alias indus_pool.politySpan
   *
   * @param {Object} arg0_idx
   * @param {number} arg1_sid
   *
   * @returns {Array<number>|null}
   */
  let politySpan = function (arg0_idx, arg1_sid) {
    //Convert from parameters
    let sid = parseInt(arg1_sid, 10);

    //Declare local instance variables
    let max_t = -Infinity;
    let min_t = Infinity;
    let found = false;

    //Function body
    for (let i = 0; i < arg0_idx.intervals.length; i++) {
      let iv = arg0_idx.intervals[i];
      if (parseInt(iv.state_id, 10) === sid) {
        found = true;
        min_t = Math.min(min_t, parseInt(iv.t_start, 10));
        max_t = Math.max(max_t, parseInt(iv.t_end, 10));
      }
    }
    if (!found) return null;

    //Return statement
    return [min_t, max_t];
  };

  /**
   * Joins named dissolved district zones to a polity's `DefactoIndex` footprint without sharp frame cuts.
   * @alias indus_pool.emitPolityZones
   *
   * @param {Function} arg0_add_fn
   * @param {Object} arg1_idx
   * @param {Object} arg2_pool
   * @param {Object} arg3_endo
   * @param {Object} arg4_spec
   * @param {Object|null} [arg5_domain_clip=null]
   * @param {Object|null} [arg6_exclude_geom=null]
   */
  let emitPolityZones = async function (
    arg0_add_fn,
    arg1_idx,
    arg2_pool,
    arg3_endo,
    arg4_spec,
    arg5_domain_clip,
    arg6_exclude_geom
  ) {
    //Convert from parameters
    let add_fn = arg0_add_fn;
    let domain_clip = arg5_domain_clip || null;
    let endo_map = arg3_endo || {};
    let exclude_geom = arg6_exclude_geom || null;
    let idx = arg1_idx;
    let pool = arg2_pool;
    let spec = arg4_spec;

    //Declare local instance variables
    let sid = parseInt(spec.state_id, 10);
    let span = politySpan(idx, sid);

    //Guard clauses
    if (!span) return;
    let t_start = Math.max(span[0], uf_time.dateToTs(spec.start_ymd[0], spec.start_ymd[1], spec.start_ymd[2]));
    let t_end = Math.min(span[1], uf_time.dateToTs(spec.end_ymd[0], spec.end_ymd[1], spec.end_ymd[2]));
    if (t_end <= t_start) return;

    //Function body
    let ts_ref = uf_time.dateToTs(spec.ref_ymd[0], spec.ref_ymd[1], spec.ref_ymd[2]);
    if (ts_ref < span[0] || ts_ref >= span[1]) ts_ref = Math.floor((t_start + t_end)/2);

    let probes = Array.from(new Set([ts_ref, t_start, Math.floor((t_start + t_end)/2)]));
    let ref_geoms = [];
    for (let i = 0; i < probes.length; i++) {
      let p_ts = probes[i];
      if (span[0] <= p_ts && p_ts < span[1]) {
        let gp = await polityGeomAt(idx, sid, p_ts);
        if (gp) ref_geoms.push(gp);
      }
    }
    if (ref_geoms.length === 0) return;

    let pg_union = (ref_geoms.length === 1) ? ref_geoms[0] : await lib.uGeoms(ref_geoms);
    let pg_ref = (await polityGeomAt(idx, sid, ts_ref)) || pg_union;
    let pg_start = await polityGeomAt(idx, sid, t_start);

    if (domain_clip) {
      let pg_clip_u = (await GeosFramework.contains(domain_clip, pg_union)) ? pg_union : await lib.clipGeom(pg_union, domain_clip);
      let pg_clip_r = (await GeosFramework.contains(domain_clip, pg_ref)) ? pg_ref : await lib.clipGeom(pg_ref, domain_clip);
      if (!pg_clip_u || !pg_clip_r) return;
      pg_union = pg_clip_u;
      pg_ref = pg_clip_r;
      if (pg_start && !(await GeosFramework.contains(domain_clip, pg_start))) {
        pg_start = (await lib.clipGeom(pg_start, domain_clip)) || pg_start;
      }
    }
    if (exclude_geom) {
      let pg_ex_u = (await GeosFramework.intersects(exclude_geom, pg_union)) ? await safeDiff(pg_union, exclude_geom) : pg_union;
      let pg_ex_r = (await GeosFramework.intersects(exclude_geom, pg_ref)) ? await safeDiff(pg_ref, exclude_geom) : pg_ref;
      if (pg_ex_u) pg_union = pg_ex_u;
      if (pg_ex_r) pg_ref = pg_ex_r;
    }

    let built = [];
    let is_isl = Boolean(spec.is_island);
    let min_ratio = (spec.min_dist_ratio !== undefined) ? Number(spec.min_dist_ratio) : 0.45;
    let use_clip = Boolean(spec.clip_strict);

    for (let i = 0; i < spec.zones.length; i++) {
      let [z_nm, z_dists] = spec.zones[i];
      let sg = null;
      if (use_clip) {
        sg = await dissolveByPolityMajority(pool, z_dists, pg_ref, min_ratio);
      } else {
        sg = await dissolveByPolityMajority(pool, z_dists, pg_union, min_ratio);
        if (!sg) sg = await dissolveByPolityMajority(pool, z_dists, pg_union, 0.22);
      }
      if (sg && domain_clip && !(await GeosFramework.contains(domain_clip, sg))) {
        let sg_c = await lib.clipGeom(sg, domain_clip);
        if (sg_c) sg = sg_c;
      }
      if (sg && exclude_geom && (await GeosFramework.intersects(exclude_geom, sg))) {
        let sg_e = await safeDiff(sg, exclude_geom);
        if (sg_e) sg = sg_e;
      }
      if (!sg || (await GeosFramework.area(sg)) < 0.08) continue;
      let dup = await idx.checkSovereignDuplicate(sg, ts_ref, 0.85);
      if (dup[0]) continue;
      let s0 = t_start;
      if (!pg_start || (!(await GeosFramework.intersects(sg, pg_start)) && (await GeosFramework.distance(sg, pg_start)) > 1.2)) {
        s0 = ts_ref;
      }
      if (t_end <= s0) continue;
      sg = await simplifyRepair(sg, 0.001);
      built.push([z_nm, s0, t_end, sg]);
    }

    if (built.length < 2 && !spec.allow_single) return;

    let entry = POOL_INDEX_CACHE.get(pool);
    if (built.length > 0 && entry && !spec.skip_gap_fill) {
      let cov_u = await lib.uGeoms(built.map(function (x) { return x[3]; }));
      let pg_bb = GeosFramework.bounds(pg_ref);
      let pg_ref_area = await GeosFramework.area(pg_ref);
      if (cov_u && pg_bb) {
        let extra_by_idx = {};
        let cands = entry.tree.search(pg_bb[0], pg_bb[1], pg_bb[2], pg_bb[3]);
        for (let i = 0; i < cands.length; i++) {
          let dg = entry.canon_raw[cands[i]];
          if (!(await GeosFramework.intersects(dg, pg_ref))) continue;
          let inter_pg = await GeosFramework.intersection(dg, pg_ref);
          let ia_pg = inter_pg ? await GeosFramework.area(inter_pg) : 0.0;
          let da = await GeosFramework.area(dg);
          if (ia_pg/Math.max(1e-9, da) < 0.50) continue;
          if (await GeosFramework.intersects(dg, cov_u)) {
            let inter_c = await GeosFramework.intersection(dg, cov_u);
            let ia_c = inter_c ? await GeosFramework.area(inter_c) : 0.0;
            if (ia_c/Math.max(1e-9, da) >= 0.35) continue;
          }
          let dg_add = dg;
          if (domain_clip && !(await GeosFramework.contains(domain_clip, dg_add))) {
            dg_add = await lib.clipGeom(dg_add, domain_clip);
          }
          if (dg_add && exclude_geom && (await GeosFramework.intersects(exclude_geom, dg_add))) {
            dg_add = await safeDiff(dg_add, exclude_geom);
          }
          if (!dg_add || (await GeosFramework.area(dg_add)) < 0.02) continue;
          let pt_coords = await GeosFramework.representativePoint(dg_add);
          if (!pt_coords) continue;
          let pt_r = { coordinates: pt_coords, type: "Point" };
          let best_i = 0;
          let best_d = Infinity;
          let best_a = Infinity;
          for (let bi = 0; bi < built.length; bi++) {
            let b_dist = await GeosFramework.distance(built[bi][3], pt_r);
            let b_area = await GeosFramework.area(built[bi][3]);
            if (b_dist < best_d - 1e-12 || (Math.abs(b_dist - best_d) <= 1e-12 && b_area < best_a)) {
              best_d = b_dist;
              best_a = b_area;
              best_i = bi;
            }
          }
          if (!extra_by_idx[best_i]) extra_by_idx[best_i] = [];
          extra_by_idx[best_i].push(dg_add);
        }
        for (let [bi_s, add_list] of Object.entries(extra_by_idx)) {
          let bi = parseInt(bi_s, 10);
          let merged_g = await lib.uGeoms([built[bi][3]].concat(add_list));
          if (merged_g && (await GeosFramework.area(merged_g)) < 0.84*Math.max(1e-6, pg_ref_area)) {
            built[bi][3] = await simplifyRepair(merged_g, 0.001);
          }
        }
      }
    }

    let prefix = spec.uid_prefix;
    let adm = spec.adm_level;
    let src = spec.source;
    for (let i = 0; i < built.length; i++) {
      let [z_nm, s0, s1, sg] = built[i];
      let endo = endo_map[z_nm] || z_nm;
      await add_fn(
        `INDUS::adm${adm}::${prefix}_${nk(z_nm)}`,
        adm,
        [{
          adm_level: adm,
          endonym: endo,
          geom: sg,
          is_island: is_isl,
          name: z_nm,
          source: src,
          state_id_override: sid,
          t_end: s1,
          t_start: s0
        }],
        is_isl
      );
    }
  };

  let indus_pool = {
    buildDistrictPool: buildDistrictPool,
    dissolve: dissolve,
    dissolveByPolityMajority: dissolveByPolityMajority,
    emitPolityZones: emitPolityZones,
    getIndusTables: getIndusTables,
    nk: nk,
    polityGeomAt: polityGeomAt,
    politySpan: politySpan,
    safeDiff: safeDiff,
    simplifyRepair: simplifyRepair,
    snapPolygonToDistricts: snapPolygonToDistricts
  };

  if (typeof global !== "undefined") global.indus_pool = indus_pool;
  if (typeof module !== "undefined" && module.exports) module.exports = indus_pool;
}
