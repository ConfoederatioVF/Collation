//Import modules
let fs = require("node:fs");
let JSON5 = require("json5");
let path = require("node:path");
let { viscount_subadmin_io } = require(path.join(__dirname, "viscount_subadmin_io.js"));

//Initialise constants
let SVEA_ROOT = path.resolve(__dirname, "../../../../..");
let POP_REG_DIR = path.join(SVEA_ROOT, "histmap/1.data_raw/population_regional");
let BAD_COMPOUND_RE = /\s+(?:&|and|und|et|y)\s+/i;

//Initialise functions
{
  let haversineKm = function (arg0_lon1, arg1_lat1, arg2_lon2, arg3_lat2) {
    let r = 6371.0;
    let dlat = (arg3_lat2 - arg1_lat1)*Math.PI/180.0;
    let dlon = (arg2_lon2 - arg0_lon1)*Math.PI/180.0;
    let a = Math.sin(dlat/2.0)**2 + Math.cos(arg1_lat1*Math.PI/180.0)*Math.cos(arg3_lat2*Math.PI/180.0)*(Math.sin(dlon/2.0)**2);
    //Return statement
    return 2.0*r*Math.asin(Math.min(1.0, Math.sqrt(a)));
  };

  let normSettlementStem = function (arg0_name) {
    //Return statement
    return String(arg0_name || "").normalize("NFKD").replace(/[\u0300-\u036f]/g, "")
      .toLowerCase().trim().replace(/\([^)]*\)/g, "").replace(/[^a-z0-9]+/g, " ").trim();
  };

  let viscount_gazetteer_census_engine = {
    /**
     * Validates a single settlement's historical observations against Law 3 (evidence-only) and Law 4 (municipal non-decomposition).
     * @alias viscount_gazetteer_census_engine.validateSettlementRecord
     */
    validateSettlementRecord (arg0_rec) {
      let r = Object.assign({}, arg0_rec);
      let errs = [];
      let nm = viscount_subadmin_io.sanitizeLatinName(r.name || "");
      if (!nm) errs.push("missing_name");
      if (BAD_COMPOUND_RE.test(nm)) errs.push(`compound_name:${nm}`);

      let found_yr = (r.foundation_year !== undefined && r.foundation_year !== null) ? Number(r.foundation_year) : null;
      let pops = r.population || r.populations || {};
      let clean_pops = {};
      for (let [yr_s, val] of Object.entries(pops)) {
        let yr = parseInt(yr_s, 10);
        let pv = (val && typeof val === "object") ? Number(val.population !== undefined ? val.population : val.value) : Number(val);
        if (!Number.isFinite(pv) || pv < 0) continue;
        if (found_yr !== null && yr < found_yr) continue;
        clean_pops[yr_s] = val;
      }

      if (Object.keys(clean_pops).length === 0) errs.push("no_valid_population_observations");
      if (!r.population_scope) r.population_scope = "city_proper";

      //Return statement
      return { errors: errs, ok: errs.length === 0, record: Object.assign(r, { name: nm, population: clean_pops }) };
    },

    /**
     * Deduplicates near-identical settlement spellings within `arg1_max_km` (`25 km` default).
     * @alias viscount_gazetteer_census_engine.deduplicateSettlements
     */
    deduplicateSettlements (arg0_records, arg1_max_km) {
      let max_km = (arg1_max_km !== undefined) ? Number(arg1_max_km) : 25.0;
      let by_stem = new Map();
      let out = [];
      let dropped = 0;

      for (let i = 0; i < (arg0_records || []).length; i++) {
        let rec = arg0_records[i];
        let stem = normSettlementStem(rec.name);
        let lon = Number(rec.lon !== undefined ? rec.lon : rec.longitude);
        let lat = Number(rec.lat !== undefined ? rec.lat : rec.latitude);
        let bucket = by_stem.get(stem) || [];
        let is_dup = false;
        for (let b = 0; b < bucket.length; b++) {
          let prev = bucket[b];
          if (haversineKm(lon, lat, prev.lon, prev.lat) <= max_km) {
            is_dup = true;
            break;
          }
        }
        if (is_dup) { dropped++; continue; }
        bucket.push({ lat: lat, lon: lon, rec: rec });
        by_stem.set(stem, bucket);
        out.push(rec);
      }

      //Return statement
      return { deduplicated: out, dropped: dropped };
    },

    /**
     * Detects clusters of distinct nearby settlements (`<= 60 km`) sharing `>= 4` identical
     * high-population (`>= 20 000`) historical `(year, population)` observations (e.g. a parent
     * metropolis curve erroneously copied onto surrounding suburbs).
     * @alias viscount_gazetteer_census_engine.detectClonedPopulationSeries
     *
     * @param {Array<Object>} arg0_records
     * @param {Object} [arg1_options]
     *  @param {number} [arg1_options.max_cluster_km=60]
     *  @param {number} [arg1_options.min_cloned_pop=20000]
     *  @param {number} [arg1_options.min_shared_points=4]
     *
     * @returns {Object} `{ clusters, count }`
     */
    detectClonedPopulationSeries (arg0_records, arg1_options) {
      //Convert from parameters
      let records = Array.isArray(arg0_records) ? arg0_records : [];
      let options = (arg1_options) ? arg1_options : {};

      //Declare local instance variables
      let clusters = [];
      let max_cluster_km = (options.max_cluster_km !== undefined) ? Number(options.max_cluster_km) : 60.0;
      let min_cloned_pop = (options.min_cloned_pop !== undefined) ? Number(options.min_cloned_pop) : 20000;
      let min_shared_points = (options.min_shared_points !== undefined) ? Number(options.min_shared_points) : 4;
      let norm_list = [];
      let pair_buckets = new Map();
      let pair_hits = new Map();

      //Guard clauses
      if (records.length < 2) return { clusters: [], count: 0 };

      //Function body
      for (let i = 0; i < records.length; i++) {
        let rec = records[i];
        if (!rec || typeof rec !== "object") continue;
        let lat = Array.isArray(rec.coords) ? Number(rec.coords[0]) : Number(rec.lat !== undefined ? rec.lat : rec.latitude);
        let lon = Array.isArray(rec.coords) ? Number(rec.coords[1]) : Number(rec.lon !== undefined ? rec.lon : rec.longitude);
        if (!Number.isFinite(lat) || !Number.isFinite(lon)) continue;
        let pops = rec.population || rec.populations || {};
        let clean_map = {};
        let ykeys = Object.keys(pops);
        for (let y = 0; y < ykeys.length; y++) {
          let yr = parseInt(ykeys[y], 10);
          let raw_v = pops[ykeys[y]];
          let pv = (raw_v && typeof raw_v === "object") ?
            Number(raw_v.population !== undefined ? raw_v.population : raw_v.value) : Number(raw_v);
          let rpv = Math.round(pv);
          if (Number.isFinite(yr) && Number.isFinite(rpv) && rpv >= min_cloned_pop)
            clean_map[yr] = rpv;
        }
        let clean_yrs = Object.keys(clean_map);
        if (clean_yrs.length < min_shared_points) continue;

        let idx = norm_list.length;
        norm_list.push({
          key: String(rec.key || rec.name || `#${i}`),
          lat: lat,
          lon: lon,
          name: String(rec.name || rec.key || `#${i}`),
          pops: clean_map,
          stem: normSettlementStem(rec.name || rec.key || "")
        });

        for (let y = 0; y < clean_yrs.length; y++) {
          let bk = `${clean_yrs[y]}|${clean_map[clean_yrs[y]]}`;
          if (!pair_buckets.has(bk)) pair_buckets.set(bk, []);
          pair_buckets.get(bk).push(idx);
        }
      }

      pair_buckets.forEach(function (arg0_idxs, arg1_bk) {
        if (arg0_idxs.length < 2 || arg0_idxs.length > 200) return;
        let parts = arg1_bk.split("|");
        let yr = parseInt(parts[0], 10);
        let pv = parseInt(parts[1], 10);
        for (let i = 0; i < arg0_idxs.length; i++) {
          let a = norm_list[arg0_idxs[i]];
          for (let x = i + 1; x < arg0_idxs.length; x++) {
            let b = norm_list[arg0_idxs[x]];
            if (a.stem && a.stem === b.stem) continue;
            if (Math.abs(a.lat - b.lat) > 0.75) continue;
            if (haversineKm(a.lon, a.lat, b.lon, b.lat) > max_cluster_km) continue;
            let pk = `${arg0_idxs[i]}|${arg0_idxs[x]}`;
            if (!pair_hits.has(pk)) pair_hits.set(pk, []);
            pair_hits.get(pk).push({ pop: pv, yr: yr });
          }
        }
      });

      pair_hits.forEach(function (arg0_hits, arg1_pk) {
        if (arg0_hits.length < min_shared_points) return;
        let distinct_vals = new Set();
        let has_non_coarse = false;
        for (let i = 0; i < arg0_hits.length; i++) {
          distinct_vals.add(arg0_hits[i].pop);
          if (arg0_hits[i].pop % 5000 !== 0) has_non_coarse = true;
        }
        if (distinct_vals.size < 2 && arg0_hits.length < 6) return;
        if (!has_non_coarse && arg0_hits.length < 6) return;

        let parts = arg1_pk.split("|");
        let a = norm_list[parseInt(parts[0], 10)];
        let b = norm_list[parseInt(parts[1], 10)];
        clusters.push({
          a: a.key,
          b: b.key,
          dist_km: Number(haversineKm(a.lon, a.lat, b.lon, b.lat).toFixed(2)),
          shared_points: arg0_hits.length,
          years: arg0_hits.map(function (arg0_h) { return arg0_h.yr; }).sort(function (arg0_x, arg1_y) { return arg0_x - arg1_y; })
        });
      });

      //Return statement
      return { clusters: clusters, count: clusters.length };
    },


    /**
     * Reads and validates settlement gazetteer / census ledgers across a macroregion's manifest.
     * Supports both inline `settlements`/`entries` and multi-chapter `gazetteers[].path` manifests.
     * @alias viscount_gazetteer_census_engine.auditRegionGazetteer
     */
    auditRegionGazetteer (arg0_region) {
      let reg = String(arg0_region).toUpperCase();
      let reg_dir = path.join(POP_REG_DIR, reg);
      let man_dir = path.join(reg_dir, "manifests");
      let scan = fs.existsSync(man_dir) ? [man_dir, reg_dir] : [reg_dir];
      let gaz_p = null;
      for (let i = 0; i < scan.length && !gaz_p; i++) {
        let f = fs.readdirSync(scan[i]).sort().find(function (fn) { return /gazetteers.*\.json5?$/i.test(fn); });
        if (f) gaz_p = path.join(scan[i], f);
      }
      if (!gaz_p) return { error: `Missing gazetteers manifest for ${reg}`, ok: false, region: reg };

      let data = JSON5.parse(fs.readFileSync(gaz_p, "utf8"));
      let list = [];
      let merged_by_key = new Map();
      let chapter_files_loaded = 0;

      if (data.settlements || data.entries) {
        let settlements = data.settlements || data.entries || [];
        list = Array.isArray(settlements) ? settlements : Object.values(settlements);
      } else if (Array.isArray(data.gazetteers)) {
        for (let i = 0; i < data.gazetteers.length; i++) {
          let g_entry = data.gazetteers[i];
          if (!g_entry || !g_entry.path) continue;
          let abs_p = path.isAbsolute(g_entry.path) ? g_entry.path : path.join(SVEA_ROOT, g_entry.path);
          if (!fs.existsSync(abs_p)) continue;
          chapter_files_loaded++;
          let raw_ch = JSON.parse(fs.readFileSync(abs_p, "utf8"));
          let ch_items = Array.isArray(raw_ch) ? raw_ch : Object.entries(raw_ch).map(function (arg0_e) {
            let obj = arg0_e[1];
            if (obj && typeof obj === "object" && !obj.key) obj.key = arg0_e[0];
            return obj;
          });
          for (let x = 0; x < ch_items.length; x++) {
            let item = ch_items[x];
            if (!item || typeof item !== "object") continue;
            list.push(item);
            let mkey = String(item.key || `${normSettlementStem(item.name || "")}|${Array.isArray(item.coords) ? `${Number(item.coords[0]).toFixed(2)},${Number(item.coords[1]).toFixed(2)}` : ""}`);
            let existing = merged_by_key.get(mkey);
            if (!existing) {
              existing = {
                coords: item.coords,
                key: item.key || item.name || mkey,
                lat: item.lat,
                latitude: item.latitude,
                lon: item.lon,
                longitude: item.longitude,
                name: item.name || item.key || mkey,
                population: {}
              };
              merged_by_key.set(mkey, existing);
            }
            let src_pop = item.population || item.populations || {};
            let pyrs = Object.keys(src_pop);
            for (let y = 0; y < pyrs.length; y++)
              existing.population[pyrs[y]] = src_pop[pyrs[y]];
          }
        }
      }

      let invalid = 0;
      for (let i = 0; i < list.length; i++) {
        let v = this.validateSettlementRecord(list[i]);
        if (!v.ok) invalid++;
      }

      let clone_target = (merged_by_key.size > 0) ? Array.from(merged_by_key.values()) : list;
      let clone_report = this.detectClonedPopulationSeries(clone_target);

      //Return statement
      return {
        chapter_files_loaded: chapter_files_loaded,
        cloned_series_clusters: clone_report.clusters.slice(0, 20),
        cloned_series_count: clone_report.count,
        invalid_records: invalid,
        manifest: gaz_p,
        ok: invalid === 0 && clone_report.count === 0 && list.length > 0,
        region: reg,
        total_settlements: list.length
      };
    }
  };

  if (typeof global !== "undefined") global.viscount_gazetteer_census_engine = viscount_gazetteer_census_engine;
  if (typeof module !== "undefined" && module.exports) module.exports = viscount_gazetteer_census_engine;
  if (require.main === module) {
    let reg = process.argv[2] || "AUSTRAL";
    let rep = viscount_gazetteer_census_engine.auditRegionGazetteer(reg);
    console.log(JSON.stringify(rep, null, 2));
    process.exit(rep.ok ? 0 : 1);
  }
}
