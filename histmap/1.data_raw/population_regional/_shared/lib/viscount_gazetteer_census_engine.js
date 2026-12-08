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
     * Reads and validates settlement gazetteer / census ledgers across a macroregion's manifest.
     * @alias viscount_gazetteer_census_engine.auditRegionGazetteer
     */
    auditRegionGazetteer (arg0_region) {
      let reg = String(arg0_region).toUpperCase();
      let slug = reg.toLowerCase();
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
      let settlements = data.settlements || data.entries || [];
      let list = Array.isArray(settlements) ? settlements : Object.values(settlements);
      let invalid = 0;
      for (let i = 0; i < list.length; i++) {
        let v = this.validateSettlementRecord(list[i]);
        if (!v.ok) invalid++;
      }

      //Return statement
      return {
        invalid_records: invalid,
        manifest: gaz_p,
        ok: invalid === 0 && list.length > 0,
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
