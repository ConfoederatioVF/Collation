//Import modules
let crypto = require("node:crypto");
let fs = require("node:fs");
let path = require("node:path");
let readline = require("node:readline");
let _fb_mod = require("flatbush");
let Flatbush = _fb_mod.default || _fb_mod;
let { PNG } = require("pngjs");

let SVEA_ROOT = path.resolve(__dirname, "../../../../../..");
let SUBADMIN_CLEAN_DIR = path.join(SVEA_ROOT, "histmap/2.data_cleaning/subadmin_Atlas");
let MAG_SHARED = path.join(SVEA_ROOT, "histmap/1.data_raw/population_regional/MAGNETIC/_shared");
let DEFAULT_CACHE_ROOT = path.join(MAG_SHARED, "gis/node_specs");

let { DefactoIndex } = require(path.join(SUBADMIN_CLEAN_DIR, "A_build_defacto_index.js"));
let { uf_time } = require(path.join(SUBADMIN_CLEAN_DIR, "uf_time.js"));
let { viscount_adm123_raster_builder } = require(path.join(SVEA_ROOT, "histmap/1.data_raw/population_regional/_shared/lib/viscount_adm123_raster_builder.js"));
let { viscount_subadmin_io } = require(path.join(SVEA_ROOT, "histmap/1.data_raw/population_regional/_shared/lib/viscount_subadmin_io.js"));
let h = require(path.join(__dirname, "magnetic_spec_helpers.js"));

//Initialise constants
let GRID_H = 2160;
let GRID_W = 4320;

let BUILD_YEARS = (function () {
  let yrs = [];
  for (let y = -500; y < 1700; y += 100) yrs.push(y);
  for (let y = 1700; y < 1950; y += 10) yrs.push(y);
  for (let y = 1950; y <= 2026; y += 1) yrs.push(y);
  return yrs;
})();

let QA_YEARS_REQ = new Set((function () {
  let q = [];
  for (let y = -500; y <= 1700; y += 100) q.push(y);
  for (let y = 1710; y <= 1950; y += 10) q.push(y);
  return q.concat([1960, 1970, 1974, 1980, 1990, 2000, 2010, 2020, 2024, 2025, 2026]);
})());

let PREFIX_CC = [
  ["MAG_DK_FO_", "FO"], ["MAG_BA_", "BA"], ["MAG_MD_", "MD"], ["MAG_XK_", "XK"],
  ["MAG_ME_", "ME"], ["MAG_TR_", "TR"], ["MAG_UK_", "UK"], ["MAG_AD_", "AD"],
  ["MAG_MC_", "MC"], ["MAG_SM_", "SM"], ["MAG_VA_", "VA"], ["MAG_LI_", "LI"], ["MAG_CY_", "CY"]
];

let HIST_EMPIRE_MAP = {
  HU: ["HU", "AH"], SK: ["SK", "AH", "CS"], CZ: ["CZ", "AH", "CS"],
  HR: ["HR", "AH", "YU"], SI: ["SI", "AH", "YU"], AT: ["AT", "AH"],
  BA: ["BA", "AH", "YU"], RS: ["RS", "YU"], ME: ["ME", "YU"], MK: ["MK", "YU"], XK: ["XK", "YU", "RS"],
  PL: ["PL", "AH", "DE"], RO: ["RO", "AH"], IT: ["IT", "AH"], FR: ["FR", "DE"]
};

let LAU_UID_PREFIXES = [
  "MAG_LAU_", "MAG_UK_LAD", "MAG_AT_GEM", "MAG_CH_GEM", "MAG_SK_OBC", "MAG_PL_GMI",
  "MAG_PT_CONC", "MAG_EL_DIM", "MAG_NO_KOM", "MAG_FI_KUN", "MAG_LU_COM", "MAG_NL_MUN"
];

let SMALL_ADM1_CCS = new Set([
  "AL", "AT", "BG", "CH", "CY", "CZ", "DK", "EE", "FI", "HR", "HU", "IE", "IS", "LI",
  "LT", "LU", "LV", "ME", "MK", "MT", "NO", "PT", "RO", "RS", "SI", "SK", "XK"
]);

//Initialise functions
{
  let _parent_link_cache = new Map();
  let _ussr_euro_cache = new Map();

  let getUssrEuropeMask = async function (arg0_yr, arg1_defacto_idx) {
    let yr_k = (arg0_yr < 1955) ? 1950 : (arg0_yr < 1975 ? 1960 : 1980);
    if (_ussr_euro_cache.has(yr_k)) return _ussr_euro_cache.get(yr_k);
    let mask = new Uint8Array(GRID_H*GRID_W);
    let tv = uf_time.dateToTs(yr_k, 6, 1);
    let hits = await arg1_defacto_idx.queryActiveCandidates({ bbox: [18.0, 44.0, 42.0, 72.0] }, tv, 0.0);
    for (let i = 0; i < hits.length; i++) {
      let [iv, poly] = hits[i];
      if (parseInt(iv.state_id || 0, 10) !== 7150 || !poly) continue;
      h.rasterisePolygonListMask(h.extractGjPolys(poly), mask, 1);
    }
    _ussr_euro_cache.set(yr_k, mask);
    return mask;
  };

  let readPngForeground = function (arg0_png_path) {
    let mask = new Uint8Array(GRID_H*GRID_W);
    if (!arg0_png_path || !fs.existsSync(arg0_png_path)) return mask;
    let png = PNG.sync.read(fs.readFileSync(arg0_png_path));
    for (let i = 0; i < mask.length; i++) {
      let o = i*4;
      if (png.data[o + 3] > 0 && (png.data[o] + png.data[o + 1] + png.data[o + 2]) > 0) mask[i] = 1;
    }
    return mask;
  };

  let export_magnetic_year_specs = {
    BUILD_YEARS: BUILD_YEARS,
    QA_YEARS_REQ: QA_YEARS_REQ,

    parseYearsArg (arg0_years_str) {
      if (!arg0_years_str) return null;
      let out = new Set();
      let toks = String(arg0_years_str).split(",");
      for (let i = 0; i < toks.length; i++) {
        let tok = toks[i].trim();
        if (!tok) continue;
        let dash_idx = tok.indexOf("-", tok.startsWith("-") ? 1 : 0);
        if (dash_idx !== -1) {
          let a = parseInt(tok.slice(0, dash_idx), 10);
          let b = parseInt(tok.slice(dash_idx + 1), 10);
          let lo = Math.min(a, b);
          let hi = Math.max(a, b);
          for (let yi = 0; yi < BUILD_YEARS.length; yi++) {
            if (BUILD_YEARS[yi] >= lo && BUILD_YEARS[yi] <= hi) out.add(BUILD_YEARS[yi]);
          }
        } else {
          out.add(parseInt(tok, 10));
        }
      }
      //Return statement
      return out;
    },

    async loadIndexedShardRecords () {
      let shard_p = path.join(SUBADMIN_CLEAN_DIR, "shards/MAGNETIC.jsonl");
      let st = fs.statSync(shard_p);
      let records = [];
      let rl = readline.createInterface({
        input: fs.createReadStream(shard_p, { encoding: "utf8" }),
        crlfDelay: Infinity
      });
      for await (let line of rl) {
        if (!line || !line.trim()) continue;
        let rec = JSON.parse(line);
        let tl = rec.timeline || [];
        for (let ev_idx = 0; ev_idx < tl.length; ev_idx++) {
          let ev = tl[ev_idx];
          ev._ev_idx = ev_idx;
          if (ev.geom && ev.geom !== "SAME") {
            let cg = h.compileGeojsonGeom(ev.geom);
            if (cg) {
              ev._shape = cg;
              ev._area = cg.area_km2;
              ev._rep_xy = cg.rep_xy;
            }
            ev.geom = null;
          }
        }
        records.push(rec);
      }
      //Return statement
      return { records: records, shard_mtime: st.mtimeMs/1000.0, shard_size: st.size };
    },

    extractActiveFeaturesAtYear (arg0_records, arg1_year) {
      let yr = parseInt(arg1_year, 10);
      let ts = uf_time.dateToTs(yr, 7, 1);
      let by_level = { 1: [], 2: [], 3: [] };
      for (let i = 0; i < arg0_records.length; i++) {
        let rec = arg0_records[i];
        let tl = rec.timeline || [];
        let active_ev = null;
        let last_ev_geom = null;
        for (let ei = 0; ei < tl.length; ei++) {
          let ev = tl[ei];
          if (ev.ts > ts) break;
          if (ev._shape) last_ev_geom = ev;
          if (!ev._shape && ev.geom === null) active_ev = null;
          else active_ev = ev;
        }
        if (!active_ev || !last_ev_geom || !last_ev_geom._shape) continue;
        let adm_l = parseInt(active_ev.adm_level || rec.adm_level || 1, 10);
        let nm_lat = h.toLatinName(active_ev.name || rec.entity_uid || "");
        if (!nm_lat) continue;
        if (!by_level[adm_l]) by_level[adm_l] = [];
        by_level[adm_l].push({
          adm_level: adm_l,
          area_km2: last_ev_geom._area,
          border_source: String(active_ev.border_source || "primary_hgis"),
          endonym: String(active_ev.endonym || nm_lat),
          entity_uid: rec.entity_uid,
          enumeration_method: "unenumerated_boundaries_only",
          enumeration_source: "Unenumerated historical boundaries",
          enumeration_year: yr,
          geometry: last_ev_geom._shape,
          historically_invariant_border: Boolean(rec.historically_invariant_border),
          is_city_state: false,
          is_island: Boolean(rec.is_island),
          is_survey_border: Boolean(rec.is_survey_border),
          name: nm_lat,
          parent_unit_name: "",
          population: null,
          population_reliability: "unenumerated",
          priority: Number(active_ev.priority || 0.0),
          source: String(active_ev.source || ""),
          state_id: parseInt(active_ev.state_id || 0, 10),
          uncertainty_pct: null,
          _ev_ref: last_ev_geom,
          _parent_ref: null
        });
      }
      //Return statement
      return by_level;
    },

    linkParentsSpatial (arg0_children, arg1_parents) {
      if (!arg0_children || arg0_children.length === 0 || !arg1_parents || arg1_parents.length === 0) return;
      let ckey = arg0_children.map(function (c) { return `${c.entity_uid}:${c._ev_ref._ev_idx}`; }).join("|") +
        "=>" + arg1_parents.map(function (p) { return `${p.entity_uid}:${p._ev_ref._ev_idx}`; }).join("|");
      let cached = _parent_link_cache.get(ckey);
      if (cached) {
        for (let i = 0; i < arg0_children.length; i++) {
          let pidx = cached[i];
          if (pidx !== null && pidx !== undefined) {
            arg0_children[i].parent_unit_name = arg1_parents[pidx].name;
            arg0_children[i]._parent_ref = arg1_parents[pidx];
          }
        }
        return;
      }

      let tree = new Flatbush(arg1_parents.length);
      for (let i = 0; i < arg1_parents.length; i++) {
        let b = arg1_parents[i].geometry.bbox;
        tree.add(b[0], b[1], b[2], b[3]);
      }
      tree.finish();

      let idx_out = new Array(arg0_children.length).fill(null);
      for (let i = 0; i < arg0_children.length; i++) {
        let ch = arg0_children[i];
        let pt = ch._ev_ref._rep_xy;
        let cands = tree.search(pt[0], pt[1], pt[0], pt[1]);
        let chosen = null;
        for (let ci = 0; ci < cands.length; ci++) {
          if (h.pointInGeom(pt[0], pt[1], arg1_parents[cands[ci]].geometry)) {
            chosen = cands[ci];
            break;
          }
        }
        if (chosen === null) {
          let cb = ch.geometry.bbox;
          let cands2 = tree.search(cb[0], cb[1], cb[2], cb[3]);
          let best_a = 0.0;
          for (let ci = 0; ci < cands2.length; ci++) {
            let pb = arg1_parents[cands2[ci]].geometry.bbox;
            let iw = Math.max(0.0, Math.min(cb[2], pb[2]) - Math.max(cb[0], pb[0]));
            let ih = Math.max(0.0, Math.min(cb[3], pb[3]) - Math.max(cb[1], pb[1]));
            let ia = iw*ih;
            if (ia > best_a) { best_a = ia; chosen = cands2[ci]; }
          }
        }
        idx_out[i] = chosen;
        if (chosen !== null) {
          ch.parent_unit_name = arg1_parents[chosen].name;
          ch._parent_ref = arg1_parents[chosen];
        }
      }
      if (_parent_link_cache.size >= 24) _parent_link_cache.clear();
      _parent_link_cache.set(ckey, idx_out);
    },

    lookupDirect (arg0_cstore, arg1_name, arg2_year, arg3_cntr_hint, arg4_adm_level, arg5_uid) {
      let n_full = h.normName(arg1_name);
      let n_stem = h.stemName(arg1_name);
      let uid_s = String(arg5_uid || "");
      let yr = parseInt(arg2_year, 10);
      let is_lau = false;
      for (let i = 0; i < LAU_UID_PREFIXES.length; i++) {
        if (uid_s.startsWith(LAU_UID_PREFIXES[i])) { is_lau = true; break; }
      }

      if (yr >= 1988 && !is_lau) {
        let nlvl_order = [1, 2, 3];
        if (arg4_adm_level === 3) nlvl_order = [3];
        else if (arg4_adm_level === 2) nlvl_order = [2, 3];
        else if (arg4_adm_level === 1) nlvl_order = (SMALL_ADM1_CCS.has(arg3_cntr_hint)) ? [1, 2, 3] : [1, 2];

        let tries = [n_full, n_stem];
        for (let ti = 0; ti < tries.length; ti++) {
          let nm_try = tries[ti];
          let nid = null;
          if (arg3_cntr_hint) {
            for (let ni = 0; ni < nlvl_order.length; ni++) {
              nid = arg0_cstore.nuts_cc_lvl_name_to_code[`${arg3_cntr_hint}|${nlvl_order[ni]}|${nm_try}`];
              if (nid) break;
            }
          } else {
            nid = arg0_cstore.nuts_name_to_code[nm_try];
          }
          if (nid && arg0_cstore.by_code[nid]) {
            let [val, tag] = h.interpSeries(arg0_cstore.by_code[nid], yr, 12);
            if (val !== null) {
              let rel = (tag[0] === "direct") ? "census_direct" : "interpolated_census";
              let src = arg0_cstore.src_label[`${nid}|${tag[1]}`] || "Eurostat DEMO_R_PJANAGGR3";
              return [val, rel, src, (rel === "census_direct") ? 3.0 : 8.0];
            }
          }
        }
      }

      let cands = arg3_cntr_hint ? (HIST_EMPIRE_MAP[arg3_cntr_hint] || [arg3_cntr_hint]) : Object.keys(arg0_cstore.by_country_name);
      let is_sub_hier = (uid_s.length > 0 && !is_lau) || /\b(arrondissement|concelho|comarca|bezirk|okres|powiat|kreis|canton|jaras|srez|plasa|kotar)\b/.test(n_full);

      let dict_order;
      if (uid_s.startsWith("MAG_PT_CONC") || uid_s.startsWith("MAG_EL_DIM")) {
        dict_order = [arg0_cstore.by_country_sub_name, arg0_cstore.by_country_lau_name];
      } else if (uid_s.startsWith("MAG_NL_MUN")) {
        dict_order = [arg0_cstore.by_country_lau_name, arg0_cstore.by_country_name];
      } else if (uid_s.startsWith("MAG_DE30_KR") || uid_s.startsWith("MAG_ES_PJ") || is_lau) {
        dict_order = [arg0_cstore.by_country_lau_name, arg0_cstore.by_country_sub_name];
      } else if (arg4_adm_level === 3 && !is_sub_hier) {
        dict_order = [arg0_cstore.by_country_lau_name, arg0_cstore.by_country_sub_name, arg0_cstore.by_country_name];
      } else if (arg4_adm_level === 2) {
        dict_order = [arg0_cstore.by_country_sub_name, arg0_cstore.by_country_name];
      } else if (arg4_adm_level === 3) {
        dict_order = [arg0_cstore.by_country_sub_name, arg0_cstore.by_country_lau_name, arg0_cstore.by_country_name];
      } else if (arg4_adm_level === 1) {
        dict_order = [arg0_cstore.by_country_name];
      } else {
        dict_order = [arg0_cstore.by_country_name, arg0_cstore.by_country_sub_name, arg0_cstore.by_country_lau_name];
      }

      let nm_tries = [n_full, n_stem];
      for (let di = 0; di < dict_order.length; di++) {
        let dmap = dict_order[di];
        let is_lau_dict = (dmap === arg0_cstore.by_country_lau_name);
        for (let idx_nm = 0; idx_nm < nm_tries.length; idx_nm++) {
          let nm_try = nm_tries[idx_nm];
          if (!nm_try) continue;
          if (idx_nm === 1 && nm_try === n_stem && is_sub_hier && is_lau_dict) continue;
          for (let ci = 0; ci < cands.length; ci++) {
            let cc = cands[ci];
            let cmap = dmap[cc];
            if (cmap && cmap[nm_try]) {
              let max_gap = is_lau_dict ? 6 : (yr >= 1850 ? 18 : (yr <= 1780 ? 110 : 35));
              let [val, tag] = h.interpSeries(cmap[nm_try], yr, max_gap);
              if (val !== null) {
                let rel = (yr <= 1780) ? "scholarly_estimate" : ((tag[0] === "direct") ? "census_direct" : "interpolated_census");
                let src = arg0_cstore.src_label[`${nm_try}|${tag[1]}`] || `National Census Series (${cc})`;
                return [val, rel, src, (yr <= 1780) ? 20.0 : ((rel === "census_direct") ? 4.0 : 9.0)];
              }
            }
          }
        }
      }

      if (!is_lau) {
        let g_gap = (yr >= 1850) ? 18 : (yr <= 1780 ? 110 : 35);
        for (let ti = 0; ti < nm_tries.length; ti++) {
          let nm_try = nm_tries[ti];
          if (nm_try && arg0_cstore.by_global_name[nm_try]) {
            let [val, tag] = h.interpSeries(arg0_cstore.by_global_name[nm_try], yr, g_gap);
            if (val !== null) {
              let rel = (yr <= 1780) ? "scholarly_estimate" : ((tag[0] === "direct") ? "census_direct" : "interpolated_census");
              let src = arg0_cstore.src_label[`${nm_try}|${tag[1]}`] || "Historical Census / Scholarly Synthesis";
              return [val, rel, src, (yr <= 1780) ? 25.0 : 10.0];
            }
          }
        }
      }
      //Return statement
      return [null, "unenumerated", "", 100.0];
    },

    populateEnumerationsForYear (arg0_by_level, arg1_year, arg2_cstore, arg3_lau_index) {
      let yr = parseInt(arg1_year, 10);
      let lau_rows = arg3_lau_index.rows;
      let lau_tree = arg3_lau_index.tree;

      for (let lvl = 1; lvl <= 3; lvl++) {
        let feats = arg0_by_level[lvl] || [];
        for (let i = 0; i < feats.length; i++) {
          let f = feats[i];
          let ev_ref = f._ev_ref;
          let cc = (ev_ref && ev_ref._cc !== undefined) ? ev_ref._cc : null;
          if (!cc) {
            let uid = f.entity_uid || "";
            if (uid.startsWith("MAG_LAU_") && uid.length >= 10) cc = uid.slice(8, 10);
            else if ((uid.startsWith("MAG_N3_") || uid.startsWith("MAG_N2_")) && uid.length >= 9) cc = uid.slice(7, 9);
            else if (uid.startsWith("MAG_YU91_BIH")) cc = "BA";
            else {
              for (let pi = 0; pi < PREFIX_CC.length; pi++) {
                if (uid.startsWith(PREFIX_CC[pi][0])) { cc = PREFIX_CC[pi][1]; break; }
              }
            }
            if (!cc) {
              let pt = ev_ref._rep_xy;
              let nearest_idx = lau_tree.neighbors(pt[0], pt[1], 1)[0];
              if (nearest_idx !== undefined) {
                let row = lau_rows[nearest_idx];
                if (Math.hypot(pt[0] - row[0], pt[1] - row[1]) < 4.0) cc = row[3];
              }
            }
            if (ev_ref) ev_ref._cc = cc || "";
          }
          let [val, rel, src, unc] = this.lookupDirect(arg2_cstore, f.name, yr, cc || null, f.adm_level, f.entity_uid);
          if (val !== null && val > 0) {
            f.population = Math.max(1, Math.round(val));
            f.population_reliability = rel;
            f.enumeration_source = src;
            f.enumeration_method = (rel === "census_direct") ? "Direct census match" : "Interpolated census series";
            f.uncertainty_pct = unc;
          }
        }
      }

      let children_by_parent = new Map();
      let feats_l3 = arg0_by_level[3] || [];
      for (let i = 0; i < feats_l3.length; i++) {
        let pref = feats_l3[i]._parent_ref;
        if (pref && pref.population !== null) {
          if (!children_by_parent.has(pref)) children_by_parent.set(pref, []);
          children_by_parent.get(pref).push(feats_l3[i]);
        }
      }
      for (let [pref, flist] of children_by_parent.entries()) {
        let missing = flist.some(function (f) { return f.population === null; });
        if (!missing && yr >= 1990 && flist.every(function (f) { return f.enumeration_source === "Eurostat LAU 2021"; })) {
          let cur_s = 0.0;
          for (let i = 0; i < flist.length; i++) cur_s += flist[i].population;
          if (cur_s > 0) {
            let ratio = pref.population/cur_s;
            for (let i = 0; i < flist.length; i++) {
              flist[i].population = Math.max(1, Math.round(flist[i].population*ratio));
              flist[i].population_reliability = (yr !== 2021) ? "interpolated_census" : "census_direct";
              flist[i].enumeration_source = `Eurostat LAU 2021 scaled to ${pref.enumeration_source}`;
              flist[i].enumeration_method = "Parent-child mass-reconciled census scaling";
              flist[i].uncertainty_pct = (yr !== 2021) ? 6.0 : 3.0;
            }
          }
        }
      }

      if (yr >= 1880) {
        let pairs = [[2, 3], [1, 2], [1, 3]];
        for (let pi = 0; pi < pairs.length; pi++) {
          let [parent_lvl, child_lvl] = pairs[pi];
          let p_children = new Map();
          let chs_all = arg0_by_level[child_lvl] || [];
          for (let i = 0; i < chs_all.length; i++) {
            let pref = chs_all[i]._parent_ref;
            if (pref && parseInt(pref.adm_level || 0, 10) === parent_lvl) {
              if (!p_children.has(pref)) p_children.set(pref, []);
              p_children.get(pref).push(chs_all[i]);
            }
          }
          for (let [pr, chs] of p_children.entries()) {
            if (pr.population !== null || chs.length === 0) continue;
            let pop_chs = chs.filter(function (c) { return c.population !== null; });
            if (pop_chs.length >= Math.max(1, Math.ceil(0.90*chs.length))) {
              let area_ch = 0.0;
              let tot_ch = 0.0;
              for (let i = 0; i < pop_chs.length; i++) {
                area_ch += Number(pop_chs[i].area_km2 || 0.0);
                tot_ch += Number(pop_chs[i].population);
              }
              if (area_ch >= 0.70*Math.max(1.0, Number(pr.area_km2 || 0.0)) && tot_ch > 0) {
                let is_dir = pop_chs.every(function (c) { return c.population_reliability === "census_direct"; });
                pr.population = Math.max(1, Math.round(tot_ch));
                pr.population_reliability = is_dir ? "census_direct" : "interpolated_census";
                pr.enumeration_source = `Bottom-up census sum (${pop_chs[0].enumeration_source || "Official municipal census"})`;
                pr.enumeration_method = "Bottom-up exact census aggregation from official sub-units";
                pr.uncertainty_pct = is_dir ? 4.0 : 8.0;
              }
            }
          }
        }
      }

      for (let lvl = 1; lvl <= 3; lvl++) {
        let feats = arg0_by_level[lvl] || [];
        for (let i = 0; i < feats.length; i++) {
          let f = feats[i];
          if (f.population !== null && f.area_km2 > 0) {
            let dens = f.population/f.area_km2;
            if (dens > 22000.0 && f.area_km2 < 2500.0) f.is_city_state = true;
            else if (dens > 24500.0) f.population = Math.round(24000.0*f.area_km2);
          }
        }
      }
    },

    disambiguateNames (arg0_feats) {
      let counts = new Map();
      for (let i = 0; i < arg0_feats.length; i++) {
        let k = arg0_feats[i].name.trim().toLowerCase();
        counts.set(k, (counts.get(k) || 0) + 1);
      }
      let used = new Set(counts.keys());
      let seen = new Map();
      for (let i = 0; i < arg0_feats.length; i++) {
        let f = arg0_feats[i];
        let low = f.name.trim().toLowerCase();
        if (counts.get(low) > 1) {
          let sc = (seen.get(low) || 0) + 1;
          seen.set(low, sc);
          if (sc > 1) {
            let p_sfx = f.parent_unit_name;
            let cand = p_sfx ? `${f.name} (${p_sfx})` : "";
            if (cand && !used.has(cand.toLowerCase())) f.name = cand;
            else {
              let k_idx = sc;
              while (used.has(`${f.name} (${k_idx})`.toLowerCase())) k_idx++;
              f.name = `${f.name} (${k_idx})`;
            }
            used.add(f.name.trim().toLowerCase());
          }
        }
      }
    },

    async buildDomainBases () {
      let mag = viscount_subadmin_io.loadProjectMacroDomainMask(SVEA_ROOT, "MAGNETIC");
      let cen = viscount_subadmin_io.loadProjectMacroDomainMask(SVEA_ROOT, "CENTAUR");
      let mag_clean = new Uint8Array(mag);
      let cen_adj = new Uint8Array(GRID_H*GRID_W);
      if (cen) {
        for (let i = 0; i < mag_clean.length; i++) {
          if (cen[i]) { mag_clean[i] = 0; cen_adj[i] = 1; }
        }
      }

      let ne_land = new Uint8Array(GRID_H*GRID_W);
      let ne_p = path.join(SVEA_ROOT, "histmap/1.data_raw/population_regional/_shared/gis_cache/ne_10m_admin_0_countries.geojson");
      if (fs.existsSync(ne_p)) {
        let gj = JSON.parse(fs.readFileSync(ne_p, "utf8"));
        for (let fi = 0; fi < (gj.features || []).length; fi++) {
          let polys = h.extractGjPolys(gj.features[fi].geometry);
          let keep = [];
          for (let pi = 0; pi < polys.length; pi++) {
            let bb = h.ringBbox(polys[pi][0]);
            if (bb[2] >= -35.0 && bb[0] <= 45.0 && bb[3] >= 25.0) keep.push(polys[pi]);
          }
          if (keep.length > 0) h.rasterisePolygonListMask(keep, ne_land, 1);
        }
      }

      let pol_base = readPngForeground(path.join(SVEA_ROOT, "histmap/1.data_raw/population_regional/POLARIS/1.entire_country/8.post_soviet_space/post_soviet_space_areal_mask.png"));
      let hb_base = readPngForeground(path.join(SVEA_ROOT, "histmap/1.data_raw/population_regional/HANDBOOK/_shared/sites_handbook_mena/config/handbook_domain_mask.png"));
      let pol_rasters_dir = path.join(SVEA_ROOT, "histmap/1.data_raw/population_regional/POLARIS/_shared/subadmin/rasters");
      let pfg_1950 = readPngForeground(path.join(pol_rasters_dir, "subadmin_id_1950.png"));

      let seam_raw = new Uint8Array(GRID_H*GRID_W);
      let ext_part = new Uint8Array(GRID_H*GRID_W);
      let svalbard_box = new Uint8Array(GRID_H*GRID_W);
      for (let r = 0; r < GRID_H; r++) {
        let lat = 90.0 - (r + 0.5)*(180.0/GRID_H);
        let r_off = r*GRID_W;
        for (let c = 0; c < GRID_W; c++) {
          let lon = -180.0 + (c + 0.5)*(360.0/GRID_W);
          let idx = r_off + c;
          if (lat >= 74.0 && lon >= 8.0 && lon <= 36.0) svalbard_box[idx] = 1;
          let in_box = ((lat >= 44.5 && lat <= 63.0 && lon >= 16.0 && lon <= 33.5) || (lat > 63.0 && lat <= 71.5 && lon >= 16.0 && lon <= 32.0));
          let sr = (mag_clean[idx] || ((pol_base[idx] || pfg_1950[idx]) && in_box)) && !hb_base[idx];
          if (sr) {
            seam_raw[idx] = 1;
            if (!mag_clean[idx]) ext_part[idx] = 1;
          }
        }
      }
      let d_mag = h.binaryDilate3x3(mag_clean);
      let d_ext = h.binaryDilate3x3(ext_part);
      let seam_corridor = new Uint8Array(GRID_H*GRID_W);
      for (let i = 0; i < seam_corridor.length; i++) {
        seam_corridor[i] = (seam_raw[i] || (d_mag[i] && d_ext[i] && ne_land[i] && !hb_base[i])) ? 1 : 0;
      }
      return { cen_adj: cen_adj, hb_base: hb_base, mag_clean: mag_clean, pol_base: pol_base, pol_rasters_dir: pol_rasters_dir, seam_corridor: seam_corridor, svalbard_box: svalbard_box };
    },

    async ensureYearLandMask (arg0_yr, arg1_bases, arg2_defacto_idx, arg3_land_mask_dir, arg4_written) {
      let yr = parseInt(arg0_yr, 10);
      let b = arg1_bases;
      let pol_fg = b.pol_base;
      if (yr >= 1700 && yr < 1991) {
        let pol_p = path.join(b.pol_rasters_dir, `subadmin_id_${yr}.png`);
        if (fs.existsSync(pol_p)) pol_fg = readPngForeground(pol_p);
      }
      let lm = new Uint8Array(GRID_H*GRID_W);
      let px_cnt = 0;
      if (yr >= 1700 && yr < 1945) {
        for (let i = 0; i < lm.length; i++) {
          if (yr < 1925 && b.svalbard_box[i]) continue;
          let dom = b.seam_corridor[i] && !pol_fg[i];
          let adj = (b.cen_adj[i] || pol_fg[i] || b.hb_base[i]) && !dom;
          if (dom && !adj) { lm[i] = 1; px_cnt++; }
        }
      } else if (yr >= 1945 && yr < 1991) {
        let ussr_m = await getUssrEuropeMask(yr, arg2_defacto_idx);
        for (let i = 0; i < lm.length; i++) {
          let pol_all = b.pol_base[i] || pol_fg[i] || ussr_m[i];
          let dom = b.mag_clean[i] && !pol_all;
          let adj = (b.cen_adj[i] || pol_all || b.hb_base[i]) && !dom;
          if (dom && !adj) { lm[i] = 1; px_cnt++; }
        }
      } else {
        for (let i = 0; i < lm.length; i++) {
          if (yr < 1925 && b.svalbard_box[i]) continue;
          let dom = b.mag_clean[i] && !b.pol_base[i];
          let adj = (b.cen_adj[i] || b.pol_base[i] || b.hb_base[i]) && !dom;
          if (dom && !adj) { lm[i] = 1; px_cnt++; }
        }
      }

      let h12 = crypto.createHash("sha1").update(lm).digest("hex").slice(0, 12);
      if (!arg4_written.has(h12)) {
        let out_p = path.join(arg3_land_mask_dir, `${h12}.bin`);
        if (!fs.existsSync(out_p) || fs.statSync(out_p).size !== lm.length) fs.writeFileSync(out_p, lm);
        arg4_written.add(h12);
      }
      return [h12, px_cnt];
    },

    async exportSpecs (arg0_options) {
      let opts = arg0_options || {};
      let t0 = Date.now();
      let cache_root = opts.out_dir ? path.resolve(opts.out_dir) : DEFAULT_CACHE_ROOT;
      let land_mask_dir = path.join(cache_root, "land_masks");
      let pkl_dir = path.join(DEFAULT_CACHE_ROOT, "pkl");
      fs.mkdirSync(cache_root, { recursive: true });
      fs.mkdirSync(land_mask_dir, { recursive: true });

      let years_filter = opts.years_filter || null;
      let { records, shard_mtime, shard_size } = await this.loadIndexedShardRecords();
      let cstore = JSON.parse(fs.readFileSync(path.join(MAG_SHARED, "censuses/processed/magnetic_census_store.json"), "utf8"));
      let lau_raw = JSON.parse(fs.readFileSync(path.join(MAG_SHARED, "censuses/processed/lau_spatial_anchor.json"), "utf8"));
      let lau_tree = new Flatbush(lau_raw.rows.length);
      for (let i = 0; i < lau_raw.rows.length; i++) lau_tree.add(lau_raw.rows[i][0], lau_raw.rows[i][1], lau_raw.rows[i][0], lau_raw.rows[i][1]);
      lau_tree.finish();
      let lau_index = { rows: lau_raw.rows, tree: lau_tree };

      let yd_cache_p = path.join(pkl_dir, "year_domain_cache.json");
      let year_domain_cache = fs.existsSync(yd_cache_p) ? JSON.parse(fs.readFileSync(yd_cache_p, "utf8")) : {};
      let bases = null;
      let defacto_idx = null;
      let written_masks = new Set();

      let skipped_rows = [];
      for (let yr = -10000; yr < -500; yr += 100) {
        skipped_rows.push({
          attested_earliest_year: -500,
          reason: "Pre-state Palaeolithic, Mesolithic, Neolithic, Bronze Age, and Early Iron Age European societies lacked territorial sub-administrative divisions or cadastres.",
          year: yr
        });
      }
      let emitted_years = [];

      for (let yi = 0; yi < BUILD_YEARS.length; yi++) {
        let yr = BUILD_YEARS[yi];
        if (years_filter && !years_filter.has(yr)) continue;
        let by_level = this.extractActiveFeaturesAtYear(records, yr);
        if (by_level[1].length === 0 && by_level[2].length === 0 && by_level[3].length === 0) {
          skipped_rows.push({
            attested_earliest_year: -500,
            reason: "Transitional classical antiquity gap between Achaemenid Thrace (-513..-479) and Roman provincial expansion (-241 onward).",
            year: yr
          });
          continue;
        }

        this.linkParentsSpatial(by_level[2], by_level[1]);
        this.linkParentsSpatial(by_level[3], by_level[2]);
        let unlinked_3 = by_level[3].filter(function (f) { return !f._parent_ref; });
        if (unlinked_3.length > 0 && by_level[1].length > 0) this.linkParentsSpatial(unlinked_3, by_level[1]);

        this.populateEnumerationsForYear(by_level, yr, cstore, lau_index);
        for (let lvl = 1; lvl <= 3; lvl++) this.disambiguateNames(by_level[lvl]);
        for (let lvl = 2; lvl <= 3; lvl++) {
          for (let i = 0; i < by_level[lvl].length; i++) {
            let f = by_level[lvl][i];
            if (f._parent_ref) f.parent_unit_name = f._parent_ref.name;
          }
        }

        let yr_k = String(yr);
        let land_hash;
        let land_px;
        let cached_dm = year_domain_cache[yr_k];
        let src_bin = cached_dm ? path.join(DEFAULT_CACHE_ROOT, "land_masks", `${cached_dm[0]}.bin`) : null;
        if (!opts.force && cached_dm && fs.existsSync(src_bin)) {
          land_hash = cached_dm[0];
          land_px = parseInt(cached_dm[1], 10);
          let dst_bin = path.join(land_mask_dir, `${land_hash}.bin`);
          if (!fs.existsSync(dst_bin)) fs.copyFileSync(src_bin, dst_bin);
        } else {
          if (!bases) bases = await this.buildDomainBases();
          if (!defacto_idx) defacto_idx = await DefactoIndex.load();
          [land_hash, land_px] = await this.ensureYearLandMask(yr, bases, defacto_idx, land_mask_dir, written_masks);
          year_domain_cache[yr_k] = [land_hash, land_px];
        }

        let levels_payload = {};
        for (let lvl = 1; lvl <= 3; lvl++) {
          let feats = by_level[lvl] || [];
          if (feats.length === 0) continue;
          levels_payload[String(lvl)] = feats.map(function (f) {
            return {
              border_source: f.border_source,
              endonym: f.endonym,
              entity_uid: f.entity_uid,
              enumeration_method: f.enumeration_method,
              enumeration_source: f.enumeration_source,
              enumeration_year: yr,
              ev_idx: f._ev_ref._ev_idx,
              historically_invariant_border: f.historically_invariant_border,
              is_city_state: f.is_city_state,
              is_island: f.is_island,
              is_survey_border: f.is_survey_border,
              name: viscount_subadmin_io.sanitizeLatinName(f.name),
              parent_unit_name: f.parent_unit_name || "",
              population: (f.population === null || f.population === undefined) ? null : Math.trunc(f.population),
              population_reliability: f.population_reliability,
              priority: f.priority,
              rep_xy: f._ev_ref._rep_xy || [0.0, 0.0],
              source: f.source || "attested_hgis",
              source_year: yr,
              uncertainty_pct: f.uncertainty_pct
            };
          });
        }

        let yr_spec = {
          land_hash: land_hash,
          land_px: land_px,
          levels: levels_payload,
          render_comp_qa: QA_YEARS_REQ.has(yr),
          render_lvl_qa: viscount_adm123_raster_builder.shouldRenderLevelQaYear(yr, BUILD_YEARS),
          year: yr
        };
        fs.writeFileSync(path.join(cache_root, `year_${yr}.json`), JSON.stringify(yr_spec), "utf8");
        emitted_years.push(yr);
      }

      let manifest_p = path.join(cache_root, "specs_manifest.json");
      let written_masks_count = written_masks.size;
      if (years_filter && fs.existsSync(manifest_p)) {
        let old_mf = JSON.parse(fs.readFileSync(manifest_p, "utf8"));
        emitted_years = Array.from(new Set([].concat(old_mf.emitted_years || [], emitted_years))).sort(function (a, b) { return a - b; });
        let skip_map = new Map();
        for (let i = 0; i < (old_mf.skipped_rows || []).length; i++) skip_map.set(parseInt(old_mf.skipped_rows[i].year, 10), old_mf.skipped_rows[i]);
        for (let i = 0; i < skipped_rows.length; i++) skip_map.set(parseInt(skipped_rows[i].year, 10), skipped_rows[i]);
        skipped_rows = Array.from(skip_map.keys()).sort(function (a, b) { return a - b; }).map(function (k) { return skip_map.get(k); });
        written_masks_count = Math.max(parseInt(old_mf.land_mask_count || 0, 10), written_masks_count);
      }

      let manifest = {
        build_years: BUILD_YEARS,
        emitted_years: emitted_years,
        land_mask_count: written_masks_count,
        shard_mtime: shard_mtime,
        shard_size: shard_size,
        skipped_rows: skipped_rows
      };
      if (!opts.out_dir && opts.force) fs.writeFileSync(yd_cache_p, JSON.stringify(year_domain_cache, null, 2), "utf8");
      fs.writeFileSync(manifest_p, JSON.stringify(manifest, null, 2), "utf8");
      console.log(`[export_magnetic_year_specs.js] Exported ${emitted_years.length} year specs (${written_masks_count} new masks) in ${((Date.now() - t0)/1000).toFixed(2)}s`);
      return manifest;
    }
  };

  if (typeof global !== "undefined") global.export_magnetic_year_specs = export_magnetic_year_specs;
  if (typeof module !== "undefined" && module.exports) module.exports = export_magnetic_year_specs;
  if (require.main === module) {
    let argv = process.argv.slice(2);
    let getFlag = function (name) {
      let i = argv.indexOf(name);
      return (i !== -1 && argv[i + 1]) ? argv[i + 1] : null;
    };
    let years_filter = export_magnetic_year_specs.parseYearsArg(getFlag("--years"));
    let out_dir = getFlag("--out-dir");
    let force = argv.includes("--force");
    export_magnetic_year_specs.exportSpecs({ force: force, out_dir: out_dir, years_filter: years_filter }).catch(function (err) {
      console.error(err);
      process.exit(1);
    });
  }
}
