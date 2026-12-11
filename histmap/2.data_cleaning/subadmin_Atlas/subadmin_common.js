//Import modules
let crypto = require("node:crypto");
let fs = require("node:fs");
let JSON5 = require("json5");
let path = require("node:path");
let GeosFramework = require(path.resolve(__dirname, "../../../UF/js/geospatiale/geos_framework.js"));
let { approxKm2, repairGeom } = require(path.join(__dirname, "A_build_defacto_index.js"));
let { DAY_MINUTES, uf_time } = require(path.join(__dirname, "uf_time.js"));

//Initialise constants
let BAD_NAME_RE = /(?:^\s*$|^\d+$|^unit_\d+$|^département\s+\d+$|^department\s+\d+$|^region_\d+$|\ufffd|\baccp\b|\boblast_\d+\b)/i;
let CONFIG_PATH = path.join(__dirname, "config/atlas_subadmin_config.json5");
let REPORTS_DIR = path.join(__dirname, "reports");
let SHARDS_DIR = path.join(__dirname, "shards");
let SVEA_ROOT = path.resolve(__dirname, "../../..");

//Initialise functions
{
  let subadmin_common = {
    BAD_NAME_RE,
    CONFIG_PATH,
    REPORTS_DIR,
    SHARDS_DIR,
    SVEA_ROOT,

    /**
     * Loads `atlas_subadmin_config.json5`.
     * @returns {Object}
     */
    loadConfig () {
      //Return statement
      return JSON5.parse(fs.readFileSync(CONFIG_PATH, "utf8"));
    },

    /**
     * Loads any JSON5 file cleanly.
     * @param {string} arg0_path
     * @returns {Object}
     */
    loadJson5 (arg0_path) {
      //Return statement
      return JSON5.parse(fs.readFileSync(arg0_path, "utf8"));
    },

    /**
     * Compiles banned source regexes from config.
     * @param {Object|null} [arg0_cfg]
     * @returns {Array<RegExp>}
     */
    getBannedSourceRegexes (arg0_cfg) {
      let cfg = arg0_cfg || this.loadConfig();
      //Return statement
      return (cfg.banned_source_patterns || []).map(function (p) { return new RegExp(p, "i"); });
    },

    /**
     * Returns matched banned pattern string if `arg0_source` violates policy, else `null`.
     * @param {string} arg0_source
     * @param {Array<RegExp>|null} [arg1_regexes]
     * @returns {string|null}
     */
    checkBannedSource (arg0_source, arg1_regexes) {
      let s = String(arg0_source || "");
      let regs = arg1_regexes || this.getBannedSourceRegexes();
      for (let i = 0; i < regs.length; i++) {
        if (regs[i].test(s)) {
          //Return statement
          return regs[i].source;
        }
      }
      //Return statement
      return null;
    },

    /**
     * Normalises and semicolon-conjoins unique non-empty source strings.
     * @param {string|Array<string>|null} arg0_sources
     * @returns {string}
     */
    cleanSourceString (arg0_sources) {
      if (arg0_sources === undefined || arg0_sources === null) return "";
      let parts = [];
      if (typeof arg0_sources === "string") {
        let raw_parts = arg0_sources.split(";");
        for (let i = 0; i < raw_parts.length; i++) parts.push(raw_parts[i].trim());
      } else if (Array.isArray(arg0_sources)) {
        for (let i = 0; i < arg0_sources.length; i++) {
          let item = arg0_sources[i];
          if (item === undefined || item === null) continue;
          let subs = String(item).split(";");
          for (let x = 0; x < subs.length; x++) parts.push(subs[x].trim());
        }
      }
      let seen = new Set();
      let clean = [];
      for (let i = 0; i < parts.length; i++) {
        let p = parts[i];
        if (!p) continue;
        let low = p.toLowerCase();
        if (!seen.has(low)) {
          seen.add(low);
          clean.push(p);
        }
      }
      if (clean.length > 0 && clean.every(function (p) { return /^\d+$/.test(p); })) {
        clean.sort(function (a, b) { return parseInt(a, 10) - parseInt(b, 10); });
        //Return statement
        return clean.join(";");
      }
      //Return statement
      return clean.join("; ");
    },

    /**
     * Recursively rounds GeoJSON coordinate arrays to `arg1_precision` decimal places.
     * @param {Array} arg0_coords
     * @param {number} [arg1_precision=4]
     * @returns {Array}
     */
    roundCoordsList (arg0_coords, arg1_precision) {
      let prec = (arg1_precision !== undefined) ? arg1_precision : 4;
      let f = Math.pow(10, prec);
      let roundNum = function (v) { return Math.round(v*f)/f; };
      let walk = function (c) {
        if (!Array.isArray(c)) return c;
        if (c.length >= 2 && typeof c[0] === "number") {
          let lon = Math.max(-180.0, Math.min(180.0, roundNum(c[0])));
          let lat = Math.max(-89.9999, Math.min(89.9999, roundNum(c[1])));
          return [lon, lat];
        }
        let out = new Array(c.length);
        for (let i = 0; i < c.length; i++) out[i] = walk(c[i]);
        return out;
      };
      //Return statement
      return walk(arg0_coords);
    },

    /**
     * Shifts GeoJSON coordinates horizontally by `+360` (if `< 0`) or explicit delta.
     * @param {Object} arg0_geom
     * @param {Function} arg1_tx_fn
     * @returns {Object}
     */
    transformCoords (arg0_geom, arg1_tx_fn) {
      let walk = function (c) {
        if (!Array.isArray(c)) return c;
        if (c.length >= 2 && typeof c[0] === "number") return arg1_tx_fn(c[0], c[1]);
        return c.map(walk);
      };
      if (arg0_geom.type === "MultiPolygon" || arg0_geom.type === "Polygon") {
        //Return statement
        return { coordinates: walk(arg0_geom.coordinates), type: arg0_geom.type };
      }
      //Return statement
      return arg0_geom;
    },

    /**
     * Splits polygons crossing the antimeridian cleanly into `[-180, 180]` parts.
     * @param {Object|null} arg0_geom
     * @returns {Promise<Object|null>}
     */
    async unwrapAndSplitAntimeridian (arg0_geom) {
      if (!arg0_geom) return null;
      let b = GeosFramework.bounds(arg0_geom);
      if (!b) return null;
      let [minx, , maxx] = b;
      if (maxx <= 180.0 && minx >= -180.0 && (maxx - minx) <= 180.0) {
        //Return statement
        return arg0_geom;
      }

      let shiftEast = (x, y) => [x < 0 ? x + 360.0 : x, y];
      let shiftBack = (x, y) => [x - 360.0, y];

      if ((maxx - minx) > 180.0) {
        let shifted = await repairGeom(this.transformCoords(arg0_geom, shiftEast));
        if (!shifted) return arg0_geom;
        let sb = GeosFramework.bounds(shifted);
        if (sb && (sb[2] - sb[0]) > 180.0) {
          //Return statement
          return await repairGeom(await GeosFramework.clipByRect(arg0_geom, -180.0, -90.0, 180.0, 90.0));
        }
        let west_part = await repairGeom(await GeosFramework.clipByRect(shifted, 0.0, -90.0, 180.0, 90.0));
        let east_raw = await repairGeom(await GeosFramework.clipByRect(shifted, 180.0, -90.0, 360.0, 90.0));
        let pieces = [];
        if (west_part) pieces.push(west_part);
        if (east_raw) {
          let east_part = await repairGeom(this.transformCoords(east_raw, shiftBack));
          if (east_part) pieces.push(east_part);
        }
        if (pieces.length === 0) return null;
        //Return statement
        return await repairGeom(await GeosFramework.unionGeoms(pieces));
      }

      let west_part = await repairGeom(await GeosFramework.clipByRect(arg0_geom, -180.0, -90.0, 180.0, 90.0));
      let east_raw = await repairGeom(await GeosFramework.clipByRect(arg0_geom, 180.0, -90.0, 360.0, 90.0));
      let pieces = [];
      if (west_part) pieces.push(west_part);
      if (east_raw) {
        let east_part = await repairGeom(this.transformCoords(east_raw, shiftBack));
        if (east_part) pieces.push(east_part);
      }
      if (pieces.length === 0) return null;
      //Return statement
      return await repairGeom(await GeosFramework.unionGeoms(pieces));
    },

    /**
     * Repairs, unwraps antimeridian, simplifies cleanly, and rounds a GeoJSON geometry.
     * @param {Object|null} arg0_geom
     * @param {number} [arg1_simplify_tol=0.0008]
     * @param {number} [arg2_small_tol=0.0004]
     * @param {number} [arg3_precision=4]
     * @returns {Promise<Object|null>}
     */
    async repairAndNormaliseGeom (arg0_geom, arg1_simplify_tol, arg2_small_tol, arg3_precision) {
      let prec = (arg3_precision !== undefined) ? arg3_precision : 4;
      let simp_tol = (arg1_simplify_tol !== undefined) ? arg1_simplify_tol : 0.0008;
      let small_tol = (arg2_small_tol !== undefined) ? arg2_small_tol : 0.0004;

      let g = await repairGeom(arg0_geom);
      if (!g || (await GeosFramework.area(g)) < 1e-8) return null;

      g = await this.unwrapAndSplitAntimeridian(g);
      if (!g || (await GeosFramework.area(g)) < 1e-8) return null;

      let km2 = await approxKm2(g);
      let tol = (km2 < 500.0) ? small_tol : simp_tol;
      if (tol > 0) {
        let g_simp = await repairGeom(await GeosFramework.simplify(g, tol, true));
        if (g_simp && (await GeosFramework.area(g_simp)) >= 1e-8) g = g_simp;
      }

      let grid_sz = Math.pow(10.0, -prec);
      let g_prec = await repairGeom(await GeosFramework.setPrecision(g, grid_sz));
      if (g_prec && (await GeosFramework.area(g_prec)) >= 1e-8) g = g_prec;

      g = GeosFramework.orientPolygonal(g);
      if (!g || (await GeosFramework.area(g)) < 1e-8) return null;

      //Return statement
      return g;
    },

    /**
     * Converts a Polygon/MultiPolygon GeoJSON into a pure rounded GeoJSON object.
     * @param {Object|null} arg0_geom
     * @param {number} [arg1_precision=4]
     * @returns {Object|null}
     */
    geomToCleanGeojson (arg0_geom, arg1_precision) {
      let prec = (arg1_precision !== undefined) ? arg1_precision : 4;
      if (!arg0_geom) return null;
      let poly = GeosFramework.extractPolygonalGeojson(arg0_geom);
      if (!poly) return null;
      //Return statement
      return {
        coordinates: this.roundCoordsList(poly.coordinates, prec),
        type: poly.type
      };
    },

    /**
     * Returns `true` when two geometries differ beyond simplification/rounding noise.
     * @param {Object|null} arg0_geom_a
     * @param {Object|null} arg1_geom_b
     * @param {number} [arg2_sym_ratio=0.005]
     * @param {number} [arg3_min_km2=5.0]
     * @returns {Promise<boolean>}
     */
    async isGeomMateriallyChanged (arg0_geom_a, arg1_geom_b, arg2_sym_ratio, arg3_min_km2) {
      let min_km2 = (arg3_min_km2 !== undefined) ? arg3_min_km2 : 5.0;
      let sym_ratio = (arg2_sym_ratio !== undefined) ? arg2_sym_ratio : 0.005;
      let ga = arg0_geom_a;
      let gb = arg1_geom_b;

      if (!ga && !gb) return false;
      if (Boolean(ga) !== Boolean(gb)) return true;
      if (await GeosFramework.equalsExact(ga, gb, 1e-4)) return false;

      let area_a = await GeosFramework.area(ga);
      let area_b = await GeosFramework.area(gb);
      let sym = await GeosFramework.symmetricDifference(ga, gb);
      if (!sym) {
        let ga_r = await repairGeom(ga);
        let gb_r = await repairGeom(gb);
        sym = (ga_r && gb_r) ? await GeosFramework.symmetricDifference(ga_r, gb_r) : null;
      }
      if (!sym) {
        let max_area = Math.max(1e-12, area_a, area_b);
        let area_rel = Math.abs(area_a - area_b)/max_area;
        let ba = GeosFramework.bounds(ga);
        let bb = GeosFramework.bounds(gb);
        let bbox_diff = 0.0;
        if (ba && bb) {
          for (let i = 0; i < 4; i++) bbox_diff = Math.max(bbox_diff, Math.abs(ba[i] - bb[i]));
        }
        //Return statement
        return (area_rel > sym_ratio || bbox_diff > 0.002 || Math.abs(area_a - area_b) > 1e-5);
      }

      let sym_area = await GeosFramework.area(sym);
      if (sym_area <= 1e-9) return false;

      let inter = await GeosFramework.intersection(ga, gb);
      let inter_area = inter ? await GeosFramework.area(inter) : 0.0;
      let min_area = Math.max(1e-12, Math.min(area_a, area_b));
      let union_area = Math.max(1e-12, area_a + area_b - inter_area);
      let rel_sym = sym_area/union_area;
      let sym_km2 = await approxKm2(sym);

      if ((await approxKm2(ga)) < 100.0 || (await approxKm2(gb)) < 100.0) {
        //Return statement
        return (sym_area/min_area) > 0.05;
      }
      //Return statement
      return (rel_sym > sym_ratio) && (sym_km2 > min_km2);
    },

    /**
     * Returns a deterministic, visually distinct hex colour `#RRGGBB` for an entity.
     * @param {string} arg0_key
     * @param {number} [arg1_adm_level=1]
     * @returns {string}
     */
    colorForEntity (arg0_key, arg1_adm_level) {
      let adm_level = (arg1_adm_level !== undefined) ? parseInt(arg1_adm_level, 10) : 1;
      let digest = crypto.createHash("sha256").update(String(arg0_key), "utf8").digest();
      let hue = ((digest[0] << 8) | digest[1])/65535.0;
      let sat = 0.45 + 0.25*(digest[2]/255.0);
      let val = (adm_level === 1 ? 0.72 : 0.62) + 0.16*(digest[3]/255.0);

      let i = Math.trunc(hue*6.0);
      let f = hue*6.0 - i;
      let p = val*(1.0 - sat);
      let q = val*(1.0 - f*sat);
      let t = val*(1.0 - (1.0 - f)*sat);
      let m = ((i%6) + 6)%6;
      let r = 0; let g = 0; let b = 0;
      if (m === 0) { r = val; g = t; b = p; }
      else if (m === 1) { r = q; g = val; b = p; }
      else if (m === 2) { r = p; g = val; b = t; }
      else if (m === 3) { r = p; g = q; b = val; }
      else if (m === 4) { r = t; g = p; b = val; }
      else { r = val; g = p; b = q; }

      let hex2 = function (v) { return Math.trunc(v*255).toString(16).padStart(2, "0").toUpperCase(); };
      //Return statement
      return `#${hex2(r)}${hex2(g)}${hex2(b)}`;
    },

    /**
     * Compiles chronological `[ts, geom_or_null, props_or_null]` snapshots into strict delta keyframes.
     * @param {Array<Array>} arg0_snapshots
     * @param {Object} arg1_symbol_obj
     * @param {number} [arg2_precision=4]
     * @returns {Promise<Object>}
     */
    async buildDeltaHistory (arg0_snapshots, arg1_symbol_obj, arg2_precision) {
      let prec = (arg2_precision !== undefined) ? arg2_precision : 4;
      let by_ts = new Map();
      for (let i = 0; i < arg0_snapshots.length; i++) {
        let [ts_raw, geom_raw, props_raw] = arg0_snapshots[i];
        let ts_int = Math.trunc(ts_raw);
        let list = by_ts.get(ts_int);
        if (!list) { list = []; by_ts.set(ts_int, list); }
        list.push([geom_raw, props_raw]);
      }

      let sorted_ts = Array.from(by_ts.keys()).sort(function (a, b) { return a - b; });
      let coalesced = [];
      for (let ti = 0; ti < sorted_ts.length; ti++) {
        let ts_int = sorted_ts[ti];
        let items = by_ts.get(ts_int);
        let active_items = items.filter(function ([g]) { return Boolean(g); });
        if (active_items.length === 0) {
          coalesced.push([ts_int, null, null]);
          continue;
        }
        if (active_items.length === 1) {
          let [g_raw, p_raw] = active_items[0];
          let p_merged = (p_raw && typeof p_raw === "object") ? Object.assign({}, p_raw) : {};
          coalesced.push([ts_int, g_raw, p_merged]);
        } else {
          let g_list = active_items.map(function ([g]) { return g; }).filter(Boolean);
          let u_g = (g_list.length > 1) ? await GeosFramework.unionGeoms(g_list) : g_list[0];
          let merged_geom = u_g ? await this.repairAndNormaliseGeom(u_g, undefined, undefined, prec) : null;
          if (!merged_geom) continue;
          let merged_props = {};
          let src_list = [];
          for (let ai = 0; ai < active_items.length; ai++) {
            let p_raw = active_items[ai][1];
            if (p_raw && typeof p_raw === "object") {
              for (let [pk, pv] of Object.entries(p_raw)) {
                if (pk === "source") src_list.push(pv);
                else merged_props[pk] = pv;
              }
            }
          }
          if (src_list.length > 0) merged_props.source = this.cleanSourceString(src_list);
          coalesced.push([ts_int, merged_geom, merged_props]);
        }
      }

      let keyframes = {};
      let cur_raw_gj = null;
      let cur_gj = null;
      let cur_props = {};
      let is_active = false;
      let has_emitted_baseline = false;

      for (let ci = 0; ci < coalesced.length; ci++) {
        let [ts_int, g_item, props] = coalesced[ci];
        let ts_key = String(ts_int);
        if (!g_item) {
          if (is_active) {
            keyframes[ts_key] = [null];
            is_active = false;
            cur_raw_gj = null;
            cur_gj = null;
          }
          continue;
        }

        if (!has_emitted_baseline) {
          let gj = this.geomToCleanGeojson(g_item, prec);
          if (!gj) continue;
          keyframes[ts_key] = [gj, Object.assign({}, arg1_symbol_obj), props];
          cur_raw_gj = g_item;
          cur_gj = gj;
          cur_props = Object.assign({}, props);
          is_active = true;
          has_emitted_baseline = true;
          continue;
        }

        let gj = null;
        let geom_changed = false;
        if (is_active) {
          let same_fast = (g_item === cur_raw_gj || g_item === cur_gj || JSON.stringify(g_item) === JSON.stringify(cur_gj));
          if (!same_fast) {
            geom_changed = await this.isGeomMateriallyChanged(cur_gj, g_item);
            if (geom_changed) {
              gj = this.geomToCleanGeojson(g_item, prec);
              if (!gj) continue;
              if (cur_gj && JSON.stringify(gj) === JSON.stringify(cur_gj)) geom_changed = false;
            }
          }
        } else {
          geom_changed = true;
          gj = this.geomToCleanGeojson(g_item, prec);
          if (!gj) continue;
        }

        let prop_delta = {};
        for (let [k, v] of Object.entries(props || {})) {
          if (cur_props[k] !== v) prop_delta[k] = v;
        }
        let has_prop_delta = Object.keys(prop_delta).length > 0;
        if (!geom_changed && !has_prop_delta) continue;

        if (geom_changed) {
          keyframes[ts_key] = has_prop_delta ? [gj, "undefined", prop_delta] : [gj];
          cur_raw_gj = g_item;
          cur_gj = gj;
          is_active = true;
        } else {
          keyframes[ts_key] = ["undefined", "undefined", prop_delta];
        }
        if (has_prop_delta) Object.assign(cur_props, prop_delta);
      }

      //Return statement
      return keyframes;
    },

    /**
     * Expands a regional division's raw intervals against `DefactoIndex` sovereignty transitions.
     * @returns {Promise<Array>} `[events, excluded_reason_or_null]`
     */
    async resolveTimelineWithDefacto (arg0_intervals, arg1_defacto_idx, arg2_is_island, arg3_allow_remote, arg4_exclude_sovereign_self, arg5_simplify_tol, arg6_small_tol, arg7_precision) {
      let exclude_sov = (arg4_exclude_sovereign_self !== undefined) ? arg4_exclude_sovereign_self : true;
      let prec = (arg7_precision !== undefined) ? arg7_precision : 4;
      let simp_tol = (arg5_simplify_tol !== undefined) ? arg5_simplify_tol : 0.0008;
      let small_tol = (arg6_small_tol !== undefined) ? arg6_small_tol : 0.0004;

      if (!arg0_intervals || arg0_intervals.length === 0) return [[], "empty_intervals"];

      let iv_sorted = arg0_intervals.slice().sort(function (a, b) { return Math.trunc(a.t_start) - Math.trunc(b.t_start); });
      let events = [];
      let excluded_info = [];
      let last_end = null;

      for (let i = 0; i < iv_sorted.length; i++) {
        let iv = iv_sorted[i];
        let t_start = Math.trunc(iv.t_start);
        let t_end = (iv.t_end !== undefined && iv.t_end !== null) ? Math.trunc(iv.t_end) : uf_time.dateToTs(2026, 1, 2);
        if (t_end <= t_start) continue;

        if (last_end !== null && t_start > last_end + 30*DAY_MINUTES && events.length > 0) {
          events.push({ geom: null, ts: last_end });
        }

        let g_norm = await this.repairAndNormaliseGeom(iv.geom, simp_tol, small_tol, prec);
        if (!g_norm) {
          excluded_info.push(`degenerate_geom@${t_start}`);
          continue;
        }

        let is_isl = Boolean(iv.is_island !== undefined ? iv.is_island : arg2_is_island);
        let allow_rem = Boolean(iv.allow_remote !== undefined ? iv.allow_remote : arg3_allow_remote);
        let src_clean = this.cleanSourceString(iv.source);

        let transitions = [];
        if (iv.state_id_override !== undefined && iv.state_id_override !== null) {
          transitions = [[t_start, { name: "override", state_id: Math.trunc(iv.state_id_override) }]];
        } else {
          transitions = await arg1_defacto_idx.expandSovereigntyTransitions(g_norm, t_start, t_end, is_isl, allow_rem);
        }

        if (transitions.length === 0) {
          excluded_info.push(`no_active_defacto_polity@${t_start}..${t_end}`);
          if (events.length > 0 && events[events.length - 1].geom !== null) events.push({ geom: null, ts: t_start });
          last_end = t_end;
          continue;
        }

        let adm_lvl = Math.trunc(iv.adm_level);
        let gj = this.geomToCleanGeojson(g_norm, prec);
        let valid_transitions = [];

        for (let ti = 0; ti < transitions.length; ti++) {
          let [t_sub, match] = transitions[ti];
          let sid = Math.trunc(match.state_id);
          if (exclude_sov && adm_lvl === 1 && (iv.state_id_override === undefined || iv.state_id_override === null) && !iv.allow_large_constituent) {
            let [is_dup, dup_sid, , iou] = await arg1_defacto_idx.checkSovereignDuplicate(g_norm, t_sub, 0.90);
            if (is_dup && dup_sid === sid) {
              excluded_info.push(`sovereign_duplicate(sid=${sid},iou=${iou})@${t_sub}`);
              continue;
            }
          }
          valid_transitions.push([t_sub, sid]);
        }

        if (valid_transitions.length === 0) {
          if (events.length > 0 && events[events.length - 1].geom !== null) events.push({ geom: null, ts: t_start });
          last_end = t_end;
          continue;
        }

        for (let sub_i = 0; sub_i < valid_transitions.length; sub_i++) {
          let [t_sub, sid] = valid_transitions[sub_i];
          events.push({
            adm_level: adm_lvl,
            endonym: String(iv.endonym).trim(),
            geom: (sub_i === 0) ? gj : "SAME",
            name: String(iv.name).trim(),
            source: src_clean,
            state_id: sid,
            ts: Math.trunc(t_sub)
          });
        }
        last_end = t_end;
      }

      let ts_2026 = uf_time.dateToTs(2026, 1, 1);
      if (events.length > 0 && last_end !== null && last_end < ts_2026) {
        events.push({ geom: null, ts: Math.trunc(last_end) });
      }
      if (!events.some(function (e) { return e.geom !== null; })) {
        //Return statement
        return [[], excluded_info.length > 0 ? excluded_info.join("; ") : "no_valid_events"];
      }
      //Return statement
      return [events, null];
    },

    /**
     * Writes `shards/<REGION>.jsonl` and `reports/<REGION>_excluded.json`.
     * @param {string} arg0_region
     * @param {Array<Object>} arg1_records
     * @param {Array} [arg2_excluded]
     * @returns {string}
     */
    writeShardJsonl (arg0_region, arg1_records, arg2_excluded) {
      fs.mkdirSync(SHARDS_DIR, { recursive: true });
      fs.mkdirSync(REPORTS_DIR, { recursive: true });
      let reg = String(arg0_region).toUpperCase();
      let shard_path = path.join(SHARDS_DIR, `${reg}.jsonl`);
      let lines = arg1_records.map(function (rec) { return JSON.stringify(rec); });
      fs.writeFileSync(shard_path, lines.length > 0 ? `${lines.join("\n")}\n` : "", "utf8");

      let excl_path = path.join(REPORTS_DIR, `${reg}_excluded.json`);
      let excl_list = arg2_excluded || [];
      fs.writeFileSync(excl_path, JSON.stringify({
        excluded: excl_list,
        excluded_count: excl_list.length,
        region: reg
      }, null, 2), "utf8");

      //Return statement
      return shard_path;
    }
  };

  if (typeof global !== "undefined") global.subadmin_common = subadmin_common;
  if (typeof module !== "undefined" && module.exports) module.exports = subadmin_common;
}
