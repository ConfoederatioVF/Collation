//Import modules
let fs = require("node:fs");
let path = require("node:path");
let zlib = require("node:zlib");
let readline = require("node:readline");
let GeosFramework = require(path.resolve(__dirname, "../../../../../UF/js/geospatiale/geos_framework.js"));

//Initialise constants
let BC_LEAP_YEARS = new Set([-45, -42, -39, -36, -33, -30, -27, -24, -21, -18, -15, -12, -9]);
let MONTH_DAYS = [31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
let OVERLAP_AREA_EPS = 1e-10;
let REGIONS = [
  "MAGNETIC", "CENTAUR", "NICETHI", "PRETA", "JADE", "MANDALA", "QUIPU",
  "INDUS", "POLARIS", "HANDBOOK", "JAGUAR", "AUSTRAL", "CASTLE", "SARAY"
];
let RELIABILITY_RANK = {
  attested_hgis: 2,
  census_direct: 5,
  fiscal_enumeration: 4,
  interpolated_census: 3,
  scholarly_estimate: 2,
  unenumerated: 1
};
let SHARDS_DIR = path.resolve(__dirname, "../../../../2.data_cleaning/subadmin_Atlas/shards");
let SVEA_ROOT = path.resolve(__dirname, "../../../../..");
let UNPARSED = Symbol("UNPARSED");

//Initialise functions
{
  let _year_ts_cache = new Map();

  let subadmin_overlap_resolver = {
    /**
     * Converts `(year, month, day, hour, minute)` to a UF minute timestamp matching `uf_time.date_to_ts`.
     * @alias subadmin_overlap_resolver.dateToTs
     *
     * @param {number} arg0_year
     * @param {number} [arg1_month=1]
     * @param {number} [arg2_day=1]
     * @param {number} [arg3_hour=0]
     * @param {number} [arg4_minute=0]
     *
     * @returns {number}
     */
    dateToTs (arg0_year, arg1_month, arg2_day, arg3_hour, arg4_minute) {
      //Convert from parameters
      let day = (arg2_day !== undefined) ? Math.trunc(arg2_day) : 1;
      let hour = (arg3_hour !== undefined) ? Math.trunc(arg3_hour) : 0;
      let minute = (arg4_minute !== undefined) ? Math.trunc(arg4_minute) : 0;
      let month = (arg1_month !== undefined) ? Math.trunc(arg1_month) : 1;
      let year = Math.trunc(arg0_year);

      //Function body
      if (minute >= 60) {
        hour += Math.floor(minute/60);
        minute = ((minute%60) + 60)%60;
      }
      if (hour >= 24) {
        day += Math.floor(hour/24);
        hour = ((hour%24) + 24)%24;
      }
      while (month > 12) {
        month -= 12;
        year += 1;
      }
      while (month < 1) {
        month += 12;
        year -= 1;
      }

      let key = `${year},${month},${day},${hour},${minute}`;
      if (_year_ts_cache.has(key)) {
        //Return statement
        return _year_ts_cache.get(key);
      }

      let isLeap = function (y) {
        if (BC_LEAP_YEARS.has(y)) return true;
        return ((y%4 === 0) && (y%100 !== 0)) || ((y%400 === 0) && y !== 4);
      };

      let minutes = 0;
      if (year > 0) {
        for (let i = 0; i < year; i++) minutes += (isLeap(i) ? 366 : 365)*1440;
      } else if (year < 0) {
        for (let i = -1; i > year - 1; i--) minutes -= (isLeap(i) ? 366 : 365)*1440;
      }

      let leap = isLeap(year);
      for (let i = 1; i < month; i++) {
        let dim = (i === 2 && leap) ? 29 : MONTH_DAYS[i - 1];
        minutes += dim*1440;
      }
      minutes += (day - 1)*1440 + hour*60 + minute;
      _year_ts_cache.set(key, minutes);

      //Return statement
      return minutes;
    },

    /**
     * Counts vertices inside a GeoJSON polygonal geometry.
     * @alias subadmin_overlap_resolver.countVertices
     *
     * @param {Object|null} arg0_geom
     *
     * @returns {number}
     */
    countVertices (arg0_geom) {
      //Convert from parameters
      let geom = arg0_geom;

      //Guard clauses
      if (!geom || !Array.isArray(geom.coordinates)) return 0;

      //Function body
      if (geom.type === "Polygon") {
        let n = 0;
        for (let i = 0; i < geom.coordinates.length; i++) n += geom.coordinates[i].length;
        //Return statement
        return n;
      }
      if (geom.type === "MultiPolygon") {
        let n = 0;
        for (let i = 0; i < geom.coordinates.length; i++) {
          let poly = geom.coordinates[i];
          for (let x = 0; x < poly.length; x++) n += poly[x].length;
        }
        //Return statement
        return n;
      }

      //Return statement
      return 0;
    },

    /**
     * Resolves `"SAME"` delta geometry entries into normalised `[ts_int, box_entry, name]` arrays.
     * @alias subadmin_overlap_resolver.buildNormTimeline
     *
     * @param {Array<Object>} arg0_timeline
     *
     * @returns {Array<Array>}
     */
    buildNormTimeline (arg0_timeline) {
      //Convert from parameters
      let timeline = arg0_timeline || [];

      //Declare local instance variables
      let tl_sorted = [];

      //Function body
      for (let i = 0; i < timeline.length; i++) {
        let kf = timeline[i];
        if (!kf || kf.ts === undefined || kf.ts === null) continue;
        tl_sorted.push([Math.trunc(Number(kf.ts)), i, kf]);
      }
      tl_sorted.sort(function (a, b) {
        if (a[0] !== b[0]) return a[0] - b[0];
        return a[1] - b[1];
      });

      let out = [];
      let last_box = null;
      let last_nm = "";
      for (let i = 0; i < tl_sorted.length; i++) {
        let [ts_int, , kf] = tl_sorted[i];
        let g_raw = kf.geom;
        let nm = String(kf.name || "").trim().toLowerCase() || last_nm;
        if (nm) last_nm = nm;

        let box_entry = null;
        if (typeof g_raw === "string" && g_raw.toUpperCase() === "SAME") {
          box_entry = last_box;
        } else if (g_raw && typeof g_raw === "object") {
          box_entry = [g_raw, UNPARSED, 0];
          last_box = box_entry;
        } else {
          last_box = null;
        }
        out.push([ts_int, box_entry, nm]);
      }

      //Return statement
      return out;
    },

    /**
     * Selects the active keyframe box at `arg1_ts`, falling back to first non-null geometry.
     * @alias subadmin_overlap_resolver.selectActiveBox
     *
     * @param {Array<Array>} arg0_norm_timeline
     * @param {number} arg1_ts
     *
     * @returns {Array|null}
     */
    selectActiveBox (arg0_norm_timeline, arg1_ts) {
      //Convert from parameters
      let norm_tl = arg0_norm_timeline;
      let ts = arg1_ts;

      //Declare local instance variables
      let best_box = null;
      let found_le = false;

      //Function body
      for (let i = 0; i < norm_tl.length; i++) {
        let [ts_int, box_entry] = norm_tl[i];
        if (ts_int <= ts) {
          best_box = box_entry;
          found_le = true;
        } else {
          break;
        }
      }
      if (found_le) {
        //Return statement
        return best_box;
      }
      for (let i = 0; i < norm_tl.length; i++) {
        if (norm_tl[i][1] !== null) {
          //Return statement
          return norm_tl[i][1];
        }
      }

      //Return statement
      return null;
    },

    /**
     * Lazily repairs & caches polygonal GeoJSON and vertex count inside a timeline box.
     * @alias subadmin_overlap_resolver.getGeomAndVerts
     *
     * @param {Array|null} arg0_box
     *
     * @returns {Promise<Array>}
     */
    async getGeomAndVerts (arg0_box) {
      //Convert from parameters
      let box = arg0_box;

      //Guard clauses
      if (!box) return [null, 0];

      //Function body
      if (box[1] === UNPARSED) {
        let g_raw = box[0];
        let g = (g_raw && typeof g_raw === "object") ? await GeosFramework.repairPolygonal(g_raw) : null;
        let v = g ? this.countVertices(g) : 0;
        box[1] = g;
        box[2] = v;
        box[0] = null;
      }

      //Return statement
      return [box[1], box[2]];
    },

    /**
     * Safe intersection with precision snap fallback matching `A_resolve_subadmin_overlaps.py`.
     * @alias subadmin_overlap_resolver.safeIntersection
     *
     * @param {Object|null} arg0_ga
     * @param {Object|null} arg1_gb
     *
     * @returns {Promise<Object|null>}
     */
    async safeIntersection (arg0_ga, arg1_gb) {
      //Convert from parameters
      let ga = arg0_ga;
      let gb = arg1_gb;

      //Guard clauses
      if (!ga || !gb) return null;

      //Function body
      try {
        return await GeosFramework.intersection(ga, gb);
      } catch (e) {
        try {
          let pa = await GeosFramework.repairPolygonal(await GeosFramework.setPrecision(ga, 1e-6));
          let pb = await GeosFramework.repairPolygonal(await GeosFramework.setPrecision(gb, 1e-6));
          if (!pa || !pb) return null;
          return await GeosFramework.intersection(pa, pb);
        } catch (e2) {
          return null;
        }
      }
    },

    /**
     * Safe difference returning polygonal GeoJSON or `null`.
     * @alias subadmin_overlap_resolver.safeDifference
     *
     * @param {Object|null} arg0_ga
     * @param {Object|null} arg1_gb
     *
     * @returns {Promise<Object|null>}
     */
    async safeDifference (arg0_ga, arg1_gb) {
      //Convert from parameters
      let ga = arg0_ga;
      let gb = arg1_gb;

      //Guard clauses
      if (!ga) return null;
      if (!gb) return ga;

      //Function body
      try {
        return await GeosFramework.repairPolygonal(await GeosFramework.difference(ga, gb));
      } catch (e) {
        try {
          let pa = await GeosFramework.repairPolygonal(await GeosFramework.setPrecision(ga, 1e-6));
          let pb = await GeosFramework.repairPolygonal(await GeosFramework.setPrecision(gb, 1e-6));
          if (!pa || !pb) return pa;
          return await GeosFramework.repairPolygonal(await GeosFramework.difference(pa, pb));
        } catch (e2) {
          return ga;
        }
      }
    },

    /**
     * Deterministically resolves pairwise overlaps inside a `(region, level, year)` snapshot using `GeosFramework` + `Flatbush`.
     * @alias subadmin_overlap_resolver.resolveSnapshotPairs
     *
     * @param {Array<Object>} arg0_items
     *
     * @returns {Promise<Object>}
     */
    async resolveSnapshotPairs (arg0_items) {
      //Convert from parameters
      let items = arg0_items || [];
      let n = items.length;

      //Guard clauses
      if (n < 2) {
        //Return statement
        return { enclave_carves: 0, items: items, sliver_subtractions: 0, unresolved: 0 };
      }

      //Declare local instance variables
      let areas = new Array(n);
      let bboxes = new Array(n);
      let enclave_carves = 0;
      let geoms = new Array(n);
      let sliver_subtractions = 0;
      let verts = new Array(n);

      //Function body
      for (let i = 0; i < n; i++) {
        geoms[i] = items[i].geom;
        areas[i] = await GeosFramework.area(geoms[i]);
        verts[i] = (items[i].verts !== undefined && items[i].verts !== null) ? Number(items[i].verts) : this.countVertices(geoms[i]);
        bboxes[i] = GeosFramework.bounds(geoms[i]);
      }

      let idx1 = GeosFramework.buildSpatialIndex(bboxes);
      let pairs = [];
      let seen_p = new Set();
      for (let i = 0; i < n; i++) {
        let b = bboxes[i];
        if (!b) continue;
        let cands = idx1.search(b[0], b[1], b[2], b[3]);
        for (let x = 0; x < cands.length; x++) {
          let j = cands[x];
          if (j <= i) continue;
          let key = `${i}_${j}`;
          if (seen_p.has(key)) continue;
          if (await GeosFramework.intersects(geoms[i], geoms[j])) {
            seen_p.add(key);
            pairs.push([i, j]);
          }
        }
      }

      pairs.sort(function (a, b) {
        let ma = -Math.min(areas[a[0]], areas[a[1]]);
        let mb = -Math.min(areas[b[0]], areas[b[1]]);
        if (ma !== mb) return ma - mb;
        let u0 = String(items[a[0]].uid_str || "");
        let v0 = String(items[b[0]].uid_str || "");
        if (u0 < v0) return -1;
        if (u0 > v0) return 1;
        let u1 = String(items[a[1]].uid_str || "");
        let v1 = String(items[b[1]].uid_str || "");
        if (u1 < v1) return -1;
        if (u1 > v1) return 1;
        return 0;
      });

      for (let p = 0; p < pairs.length; p++) {
        let [a_i, b_i] = pairs[p];
        let ga = geoms[a_i];
        let gb = geoms[b_i];
        if (!ga || !gb) continue;

        let inter = await this.safeIntersection(ga, gb);
        if (!inter) continue;
        let inter_area = await GeosFramework.area(inter);
        if (inter_area <= OVERLAP_AREA_EPS) continue;

        let area_a = await GeosFramework.area(ga);
        let area_b = await GeosFramework.area(gb);
        let min_area = Math.max(1e-12, Math.min(area_a, area_b));
        let containment = inter_area/min_area;

        if (containment >= 0.80) {
          let inner_idx = (area_a <= area_b) ? a_i : b_i;
          let outer_idx = (area_a <= area_b) ? b_i : a_i;
          geoms[outer_idx] = await this.safeDifference(geoms[outer_idx], geoms[inner_idx]);
          enclave_carves++;
        } else {
          let ra = items[a_i].reliability_rank;
          let rb = items[b_i].reliability_rank;
          let ua = items[a_i].uid_str || "";
          let ub = items[b_i].uid_str || "";
          let a_wins = (ra > rb) ||
            (ra === rb && verts[a_i] > verts[b_i]) ||
            (ra === rb && verts[a_i] === verts[b_i] && ua < ub);
          let hi_idx = a_wins ? a_i : b_i;
          let lo_idx = a_wins ? b_i : a_i;
          geoms[lo_idx] = await this.safeDifference(geoms[lo_idx], geoms[hi_idx]);
          sliver_subtractions++;
        }
      }

      //Final strict verification pass guaranteeing 0 unresolved overlaps > OVERLAP_AREA_EPS
      let active_indices = [];
      let act_bboxes = [];
      for (let i = 0; i < n; i++) {
        if (geoms[i]) {
          active_indices.push(i);
          act_bboxes.push(GeosFramework.bounds(geoms[i]));
        }
      }
      let unresolved = 0;
      if (active_indices.length >= 2) {
        let idx2 = GeosFramework.buildSpatialIndex(act_bboxes);
        for (let r_a = 0; r_a < active_indices.length; r_a++) {
          let b = act_bboxes[r_a];
          if (!b) continue;
          let cands = idx2.search(b[0], b[1], b[2], b[3]);
          for (let x = 0; x < cands.length; x++) {
            let r_b = cands[x];
            if (r_b <= r_a) continue;
            let ia = active_indices[r_a];
            let ib = active_indices[r_b];
            let ga = geoms[ia];
            let gb = geoms[ib];
            if (!ga || !gb) continue;
            if (!(await GeosFramework.intersects(ga, gb))) continue;
            let inter2 = await this.safeIntersection(ga, gb);
            let ov_a = inter2 ? await GeosFramework.area(inter2) : 0.0;
            if (ov_a > OVERLAP_AREA_EPS) {
              let aa = await GeosFramework.area(ga);
              let ab = await GeosFramework.area(gb);
              if (aa >= ab) geoms[ia] = await this.safeDifference(ga, gb);
              else geoms[ib] = await this.safeDifference(gb, ga);
              let inter3 = await this.safeIntersection(geoms[ia], geoms[ib]);
              let ov3 = inter3 ? await GeosFramework.area(inter3) : 0.0;
              if (ov3 > OVERLAP_AREA_EPS) unresolved++;
            }
          }
        }
      }

      for (let i = 0; i < n; i++) items[i].geom = geoms[i];

      //Return statement
      return {
        enclave_carves: enclave_carves,
        items: items,
        sliver_subtractions: sliver_subtractions,
        unresolved: unresolved
      };
    },

    /**
     * Resolves all snapshots for one macro-region and emits `disjoint_adm<L>_<year>.wkb.json.gz` + `subadmin_overlap_audit.json`.
     * @alias subadmin_overlap_resolver.processRegion
     *
     * @param {string} arg0_region
     *
     * @returns {Promise<Object>}
     */
    async processRegion (arg0_region) {
      //Convert from parameters
      let reg = arg0_region;

      //Declare local instance variables
      let t0 = Date.now();
      let shard_path = path.join(SHARDS_DIR, `${reg}.jsonl`);
      let sub_dir = path.join(SVEA_ROOT, "histmap/1.data_raw/population_regional", reg, "_shared/subadmin");
      let rasters_dir = path.join(sub_dir, "rasters");
      let cache_dir = path.join(sub_dir, "cache");
      let audit_path = path.join(sub_dir, "subadmin_overlap_audit.json");

      //Function body
      fs.mkdirSync(cache_dir, { recursive: true });
      if (fs.existsSync(audit_path)) {
        try {
          let prev_audit = JSON.parse(fs.readFileSync(audit_path, "utf8"));
          if (parseInt(prev_audit.unresolved_overlaps || 1, 10) === 0 && parseInt(prev_audit.snapshots_checked || 0, 10) > 0) {
            let n_caches = fs.readdirSync(cache_dir).filter(function (fn) {
              return fn.endsWith(".wkb.json.gz") || fn.endsWith(".pkl.gz");
            }).length;
            if (n_caches >= parseInt(prev_audit.snapshots_checked || 0, 10)) {
              //Return statement
              return prev_audit;
            }
          }
        } catch (e) {}
      }

      let uid_timelines = new Map();
      let name_lvl_timelines = new Map();
      if (fs.existsSync(shard_path)) {
        let rl = readline.createInterface({
          crlfDelay: Infinity,
          input: fs.createReadStream(shard_path, { encoding: "utf8" })
        });
        for await (let line of rl) {
          let trimmed = line.trim();
          if (!trimmed) continue;
          let rec = JSON.parse(trimmed);
          let uid = String(rec.entity_uid || "");
          let tl = rec.timeline || [];
          if (!tl.length) continue;
          let norm_tl = this.buildNormTimeline(tl);
          if (!norm_tl.length) continue;
          if (uid) uid_timelines.set(uid, norm_tl);
          let lvl = parseInt(rec.adm_level || 1, 10);
          let seen_names = new Set();
          for (let i = 0; i < norm_tl.length; i++) {
            let nm = norm_tl[i][2];
            if (nm && !seen_names.has(nm)) {
              seen_names.add(nm);
              let k = `${lvl}|${nm}`;
              if (!name_lvl_timelines.has(k)) name_lvl_timelines.set(k, norm_tl);
            }
          }
        }
      }

      let snapshots_checked = 0;
      let total_units = 0;
      let matched_units = 0;
      let total_enclaves = 0;
      let total_slivers = 0;
      let total_unresolved = 0;
      let snapshot_reports = [];
      let meta_re = /^subadmin_adm([123])_meta_(-?\d+)\.json$/;

      for (let lvl of [3, 2, 1]) {
        let ldir = path.join(rasters_dir, `adm${lvl}`);
        if (!fs.existsSync(ldir)) continue;
        let files = fs.readdirSync(ldir).sort();
        for (let fi = 0; fi < files.length; fi++) {
          let fn = files[fi];
          let m = meta_re.exec(fn);
          if (!m) continue;
          let yr = parseInt(m[2], 10);
          let ts_yr = this.dateToTs(yr, 7, 1);
          let meta = JSON.parse(fs.readFileSync(path.join(ldir, fn), "utf8"));
          let units = meta.units || [];
          if (!units.length) continue;

          let items = [];
          for (let ui = 0; ui < units.length; ui++) {
            let u = units[ui];
            let uid_num = parseInt(u.id || u.rgb_id || 0, 10);
            if (uid_num <= 0) continue;
            let euid = String(u.entity_uid || "");
            let code = String(u.code || "");
            let nm = String(u.name || "").trim().toLowerCase();
            let tl = uid_timelines.get(euid) || uid_timelines.get(code) || name_lvl_timelines.get(`${lvl}|${nm}`);
            total_units++;
            if (!tl) continue;
            let box_entry = this.selectActiveBox(tl, ts_yr);
            let [g, v_cnt] = await this.getGeomAndVerts(box_entry);
            if (!g) continue;
            matched_units++;
            let rel_str = String(u.population_reliability || "scholarly_estimate").toLowerCase();
            let rel_rank = RELIABILITY_RANK[rel_str] || 2;
            items.push({
              geom: g,
              id: uid_num,
              reliability_rank: rel_rank,
              uid_str: euid || code || `${uid_num}`,
              verts: v_cnt
            });
          }

          let res = await this.resolveSnapshotPairs(items);
          snapshots_checked++;
          total_enclaves += res.enclave_carves;
          total_slivers += res.sliver_subtractions;
          total_unresolved += res.unresolved;

          let out_dict = {};
          for (let i = 0; i < res.items.length; i++) {
            let it = res.items[i];
            if (it.geom) {
              let wkb_buf = await GeosFramework.geojsonToWkb(it.geom);
              if (wkb_buf) out_dict[String(it.id)] = wkb_buf.toString("base64");
            }
          }

          let cache_path = path.join(cache_dir, `disjoint_adm${lvl}_${yr}.wkb.json.gz`);
          fs.writeFileSync(cache_path, zlib.gzipSync(JSON.stringify(out_dict), { level: 1 }));

          if (res.enclave_carves > 0 || res.sliver_subtractions > 0 || res.unresolved > 0) {
            snapshot_reports.push({
              adm_level: lvl,
              enclave_carves: res.enclave_carves,
              matched_units: items.length,
              sliver_subtractions: res.sliver_subtractions,
              unresolved_overlaps: res.unresolved,
              year: yr
            });
          }
        }
      }

      let match_pct = (total_units > 0) ? (100.0*matched_units/total_units) : 100.0;
      let audit = {
        elapsed_sec: Number(((Date.now() - t0)/1000.0).toFixed(2)),
        enclave_carves: total_enclaves,
        matched_vector_units: matched_units,
        nonzero_snapshots: snapshot_reports,
        region: reg,
        schema_version: "1.0_subadmin_overlap_audit",
        sliver_subtractions: total_slivers,
        snapshots_checked: snapshots_checked,
        total_units: total_units,
        unresolved_overlaps: total_unresolved,
        vector_match_pct: Number(match_pct.toFixed(2))
      };
      fs.writeFileSync(audit_path, JSON.stringify(audit, null, 2), "utf8");

      //Return statement
      return audit;
    },

    /**
     * Runs overlap resolution sequentially/cleanly across all 14 Viscount macro-regions.
     * @alias subadmin_overlap_resolver.runAll
     *
     * @returns {Promise<number>} Total unresolved overlaps
     */
    async runAll () {
      let t0 = Date.now();
      let total_unres = 0;

      for (let i = 0; i < REGIONS.length; i++) {
        let res = await this.processRegion(REGIONS[i]);
        total_unres += res.unresolved_overlaps;
        console.log(
          `[A_resolve_subadmin_overlaps] ${res.region}: snaps=${res.snapshots_checked}, ` +
          `match=${res.matched_vector_units}/${res.total_units} (${res.vector_match_pct}%), ` +
          `enclaves=${res.enclave_carves}, slivers=${res.sliver_subtractions}, ` +
          `unresolved=${res.unresolved_overlaps} (${res.elapsed_sec}s)`
        );
      }
      console.log(`[A_resolve_subadmin_overlaps] COMPLETE all 14 regions in ${((Date.now() - t0)/1000.0).toFixed(1)}s (total unresolved=${total_unres}).`);

      //Return statement
      return total_unres;
    }
  };

  if (typeof global !== "undefined") global.subadmin_overlap_resolver = subadmin_overlap_resolver;
  if (typeof module !== "undefined" && module.exports) {
    module.exports = {
      OVERLAP_AREA_EPS,
      REGIONS,
      RELIABILITY_RANK,
      subadmin_overlap_resolver
    };
  }
  if (require.main === module) {
    subadmin_overlap_resolver.runAll().then(function (total_unres) {
      if (total_unres > 0) process.exit(1);
    }).catch(function (err) {
      console.error(err);
      process.exit(1);
    });
  }
}
