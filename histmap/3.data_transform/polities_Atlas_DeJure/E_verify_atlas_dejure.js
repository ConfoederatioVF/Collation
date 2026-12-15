//Import modules
let assert = require("node:assert/strict");
let crypto = require("node:crypto");
let fs = require("node:fs");
let path = require("node:path");
let readline = require("node:readline");

let SVEA_ROOT = path.resolve(__dirname, "../../..");
global.global = global;
if (!global.ve) global.ve = {};
require(path.join(SVEA_ROOT, "UF/js/date/date_basic.js"));
require(path.join(SVEA_ROOT, "UF/js/date/date_conversion.js"));
require(path.join(SVEA_ROOT, "UF/js/vercengen/db_shared/NDJSON_history.js"));
let { uf_time } = require(path.join(SVEA_ROOT, "histmap/2.data_cleaning/subadmin_Atlas/uf_time.js"));

//Initialise constants
let DEFACTO_PATH = path.join(SVEA_ROOT, "saves/atlas_defacto.naissance");
let DEJURE_PATH = path.join(SVEA_ROOT, "saves/atlas_dejure.naissance");
let BACKUP_PATH = path.join(SVEA_ROOT, "tests/atlas_dejure_state_id/atlas_dejure.naissance.pre_state_id.bak");
let CACHE_DIR = path.join(SVEA_ROOT, "saves/.cache/atlas_dejure");
let LEDGER_PATH = path.join(__dirname, "config/dejure_defacto_state_id_map.json");
let REPORT_PATH = path.join(SVEA_ROOT, "tests/diagnostics/atlas_dejure_state_id/audit_report.json");
let END_2026 = uf_time.dateToTs(2026, 1, 1);

//Initialise functions
{
  let verifier = {
    /**
     * Computes a compact SHA-256 hash of a JSON-serialisable object.
     * @alias verifier.hashJson
     *
     * @param {*} arg0_val
     *
     * @returns {string}
     */
    hashJson (arg0_val) {
      //Return statement
      return crypto.createHash("sha256").update(JSON.stringify(arg0_val === undefined ? null : arg0_val)).digest("hex").slice(0, 16);
    },

    /**
     * Streams `saves/atlas_defacto.naissance` to extract all valid `.state_id`s and their primary names.
     * @alias verifier.loadDefactoIds
     *
     * @returns {Promise<Map<number, Array<string>>>}
     */
    async loadDefactoIds () {
      let df_map = new Map();
      let rl = readline.createInterface({
        crlfDelay: Infinity,
        input: fs.createReadStream(DEFACTO_PATH, { encoding: "utf8", highWaterMark: 4*1024*1024 })
      });

      for await (let line of rl) {
        let s = line.trim();
        if (!s || s === "{" || s === "}" || !s.startsWith("\"") || s.startsWith("\"map_settings\":")) continue;
        if (s.endsWith(",")) s = s.slice(0, -1);
        let ci = s.indexOf("\":");
        if (ci < 2) continue;
        let ent;
        try { ent = JSON.parse(s.slice(ci + 2)); } catch (e) { continue; }
        if (!ent || ent.class_name !== "GeometryPolygon" || !ent.history) continue;

        let sid = null;
        let names = [];
        let ts_keys = Object.keys(ent.history).sort(function (a, b) { return Number(a) - Number(b); });
        for (let i = 0; i < ts_keys.length; i++) {
          let kf = ent.history[ts_keys[i]];
          if (Array.isArray(kf) && kf[2] && typeof kf[2] === "object") {
            if (kf[2].state_id !== undefined && sid === null) sid = parseInt(kf[2].state_id, 10);
            if (kf[2].name && !names.includes(kf[2].name)) names.push(kf[2].name);
          }
        }
        if (sid === null || !Number.isFinite(sid)) sid = parseInt(ent.id, 10);
        df_map.set(sid, names);
      }

      //Return statement
      return df_map;
    },

    /**
     * Runs `History.cleanKeyframes` over a raw `.history` map and counts removable keyframes.
     * @alias verifier.countCleanableKeyframes
     *
     * @param {Object} arg0_history
     *
     * @returns {number}
     */
    countCleanableKeyframes (arg0_history) {
      let kfs = arg0_history || {};
      let timestamps = History.getTimestamps(kfs);
      let wrapped = {};
      for (let i = 0; i < timestamps.length; i++) {
        let ts = timestamps[i];
        let orig = kfs[ts];
        let arr = Array.isArray(orig) ? orig.slice() : orig;
        if (Array.isArray(arr)) {
          if (arr[0] === "undefined") arr[0] = undefined;
          if (arr.length >= 2 && arr[1] === "undefined") arr[1] = undefined;
        }
        wrapped[ts] = { value: arr };
      }
      let before = Object.keys(wrapped).length;
      History.cleanKeyframes(wrapped);
      let after = Object.keys(wrapped).length;

      //Return statement
      return before - after;
    },

    /**
     * Executes all 8 verification checks on `saves/atlas_dejure.naissance` and its NDJSON cache.
     * @alias verifier.run
     *
     * @returns {Promise<void>}
     */
    async run () {
      let t0 = Date.now();
      console.log("[E_verify_atlas_dejure] Loading atlas_defacto.naissance IDs...");
      let df_map = await this.loadDefactoIds();
      console.log(`[E_verify_atlas_dejure] Loaded ${df_map.size} valid state_ids from atlas_defacto.naissance`);

      let dj_data = JSON.parse(fs.readFileSync(DEJURE_PATH, "utf8"));
      let bak_data = fs.existsSync(BACKUP_PATH) ? JSON.parse(fs.readFileSync(BACKUP_PATH, "utf8")) : null;
      let ledger = JSON.parse(fs.readFileSync(LEDGER_PATH, "utf8"));

      //Check 1: Schema & entity count parity
      let top_keys = Object.keys(dj_data);
      let poly_keys = top_keys.filter(function (k) { return dj_data[k] && dj_data[k].class_name === "GeometryPolygon"; });
      let non_poly_keys = top_keys.filter(function (k) { return !dj_data[k] || dj_data[k].class_name !== "GeometryPolygon"; });
      assert.equal(poly_keys.length, 1796, `Expected 1796 GeometryPolygons, got ${poly_keys.length}`);
      assert.equal(non_poly_keys.length, 17, `Expected 17 non-polygon keys, got ${non_poly_keys.length}`);
      assert.equal(top_keys.length, 1813, `Expected 1813 total keys, got ${top_keys.length}`);

      //Check 2, 3, 4, 5
      let backup_redundant_total = 0;
      let empty_prop_kfs = 0;
      let invalid_id_kfs = 0;
      let invalid_prop_only_kfs = 0;
      let mapped_count = 0;
      let mismatch_atlas_state = 0;
      let preservation_failures = [];
      let redundant_id_kfs = 0;
      let total_id_kfs = 0;
      let total_kfs = 0;
      let unmapped_count = 0;
      let unresolved_active_pts = 0;
      let updated_redundant_total = 0;

      for (let i = 0; i < non_poly_keys.length; i++) {
        let npk = non_poly_keys[i];
        if (bak_data) {
          assert.equal(this.hashJson(dj_data[npk]), this.hashJson(bak_data[npk]), `Non-polygon key ${npk} was mutated`);
        }
      }

      for (let i = 0; i < poly_keys.length; i++) {
        let k = poly_keys[i];
        let ent = dj_data[k];
        let hist = ent.history || {};
        let ts_arr = Object.keys(hist).map(Number).sort(function (a, b) { return a - b; });
        total_kfs += ts_arr.length;

        let cur_geom_active = false;
        let last_emitted_sid;
        let has_any_id = false;
        let active_spans = [];
        let open_start = null;

        for (let ti = 0; ti < ts_arr.length; ti++) {
          let ts = ts_arr[ti];
          let kf = hist[String(ts)];
          assert.ok(Array.isArray(kf), `Entity ${k} ts=${ts} keyframe is not an Array`);

          if (kf[0] === null || kf[0] === "null") {
            cur_geom_active = false;
            if (open_start !== null) {
              active_spans.push([open_start, ts]);
              open_start = null;
            }
          } else if (kf[0] !== undefined && kf[0] !== "undefined") {
            cur_geom_active = true;
            if (open_start === null) open_start = ts;
          } else if (kf[0] === "undefined" || kf[0] === undefined) {
            if (!cur_geom_active) invalid_prop_only_kfs++;
          }

          if (kf.length >= 3 && kf[2] !== undefined && kf[2] !== null && kf[2] !== "undefined") {
            assert.equal(typeof kf[2], "object", `Entity ${k} ts=${ts} kf[2] must be an object`);
            let p_keys = Object.keys(kf[2]);
            if (p_keys.length === 0) empty_prop_kfs++;

            let has_s = (kf[2].state_id !== undefined);
            let has_a = (kf[2].atlas_id !== undefined);
            if (has_s || has_a) {
              has_any_id = true;
              total_id_kfs++;
              if (!has_s || !has_a || kf[2].state_id !== kf[2].atlas_id) {
                mismatch_atlas_state++;
              }
              let sid = kf[2].state_id;
              if (!Number.isInteger(sid) || !df_map.has(sid)) {
                invalid_id_kfs++;
              }
              if (last_emitted_sid !== undefined && sid === last_emitted_sid) {
                redundant_id_kfs++;
              }
              last_emitted_sid = sid;
            }
          }
        }
        if (open_start !== null) {
          active_spans.push([open_start, Math.max(ts_arr[ts_arr.length - 1] + 1440, END_2026)]);
        }

        let map_rec = ledger.mappings[k];
        if (map_rec && !map_rec.unmapped) {
          mapped_count++;
          assert.ok(has_any_id, `Mapped entity ${k} has no state_id/atlas_id keyframes`);
          for (let si = 0; si < active_spans.length; si++) {
            let [s_ts, e_ts] = active_spans[si];
            let mid_ts = Math.floor((s_ts + e_ts)/2);
            let end_probe = Math.max(s_ts, e_ts - 1440);
            let probes = [s_ts, mid_ts, end_probe];
            for (let pi = 0; pi < probes.length; pi++) {
              let resolved = History.getKeyframe(hist, probes[pi]);
              let rp = (resolved && resolved[2]) ? resolved[2] : {};
              if (!Number.isInteger(rp.state_id) || !Number.isInteger(rp.atlas_id) || rp.state_id !== rp.atlas_id || !df_map.has(rp.state_id)) {
                unresolved_active_pts++;
              }
            }
          }
        } else {
          unmapped_count++;
        }

        //Check 4 & 5 against backup
        updated_redundant_total += this.countCleanableKeyframes(hist);
        if (bak_data && bak_data[k]) {
          let b_ent = bak_data[k];
          let b_hist = b_ent.history || {};
          backup_redundant_total += this.countCleanableKeyframes(b_hist);

          let b_ts = Object.keys(b_hist).sort(function (a, b) { return Number(a) - Number(b); });
          for (let bi = 0; bi < b_ts.length; bi++) {
            let ts_str = b_ts[bi];
            let b_kf = b_hist[ts_str];
            let u_kf = hist[ts_str];
            if (!u_kf) {
              preservation_failures.push(`${k}@${ts_str}: missing original keyframe`);
              continue;
            }
            if (this.hashJson(b_kf[0]) !== this.hashJson(u_kf[0])) {
              preservation_failures.push(`${k}@${ts_str}: kf[0] geometry mutated`);
            }
            let b_sym = (b_kf.length >= 2 && b_kf[1] !== undefined) ? b_kf[1] : null;
            let u_sym = (u_kf.length >= 2 && u_kf[1] !== undefined) ? u_kf[1] : null;
            if (b_sym !== null && this.hashJson(b_sym) !== this.hashJson(u_sym)) {
              preservation_failures.push(`${k}@${ts_str}: kf[1] symbol mutated`);
            }
            if (b_kf.length >= 3 && b_kf[2] && typeof b_kf[2] === "object") {
              for (let pk in b_kf[2]) {
                if (pk === "state_id" || pk === "atlas_id") continue;
                if (this.hashJson(b_kf[2][pk]) !== this.hashJson(u_kf[2]?.[pk])) {
                  preservation_failures.push(`${k}@${ts_str}: kf[2].${pk} mutated`);
                }
              }
            }
          }
        }
      }

      assert.equal(invalid_id_kfs, 0, `Found ${invalid_id_kfs} keyframes with invalid state_id`);
      assert.equal(mismatch_atlas_state, 0, `Found ${mismatch_atlas_state} keyframes where atlas_id !== state_id`);
      assert.equal(redundant_id_kfs, 0, `Found ${redundant_id_kfs} keyframes repeating unchanged state_id`);
      assert.equal(empty_prop_kfs, 0, `Found ${empty_prop_kfs} keyframes with empty {} at kf[2]`);
      assert.equal(invalid_prop_only_kfs, 0, `Found ${invalid_prop_only_kfs} property-only keyframes outside active spans`);
      assert.equal(unresolved_active_pts, 0, `Found ${unresolved_active_pts} active span probe points failing History.getKeyframe resolution`);
      assert.equal(preservation_failures.length, 0, `Preservation failures: ${preservation_failures.slice(0, 5).join("; ")}`);
      assert.ok(updated_redundant_total <= backup_redundant_total, `History.cleanKeyframes detected new redundant keyframes: updated=${updated_redundant_total} > backup=${backup_redundant_total}`);

      //Check 6: Historical multi-regime probes via History.getKeyframe
      let probe_specs = [
        { key: "61209628530", year: 1875, expect_sid: 6606, label: "Germany_1875" },
        { key: "61209628530", year: 1925, expect_sid: 7049, label: "Germany_1925" },
        { key: "61209628530", year: 1938, expect_sid: 7200, label: "Germany_1938" },
        { key: "61181628372", year: 1960, expect_sid: 7358, label: "FRG_1960" },
        { key: "61181628372", year: 2000, expect_sid: 7358, label: "Germany_2000" },
        { key: "61313628240", year: 1830, expect_sid: 2385, label: "France_1830" },
        { key: "61313628240", year: 1850, expect_sid: 6335, label: "France_1850" },
        { key: "61313628240", year: 1860, expect_sid: 6438, label: "France_1860" },
        { key: "61313628240", year: 1900, expect_sid: 6598, label: "France_1900" },
        { key: "61313628240", year: 1950, expect_sid: 7327, label: "France_1950" },
        { key: "61313628240", year: 1970, expect_sid: 7412, label: "France_1970" },
        { key: "60087627344", year: 1850, expect_sid: 5230, label: "Russia_1850" },
        { key: "60087627344", year: 1950, expect_name_re: /Soviet/i, label: "USSR_1950" },
        { key: "60087627344", year: 2000, expect_sid: 7669, label: "Russia_2000" },
        { key: "56891632530", year: 1950, expect_sid: 7155, label: "Turkey_1950" },
        { key: "75951536", year: 1780, expect_sid: 5197, label: "Liechtenstein_1780" },
        { key: "5823015", year: 500, expect_sid: 1789, label: "Lombards_500" },
        { key: "5823015", year: 580, expect_sid: 1861, label: "Lombards_580" },
        { key: "999152906", year: 1850, expect_sid: 5486, label: "USA_1850" },
        { key: "2003978348", year: 1610, expect_sid: 4703, label: "Jamestown_1610" },
        { key: "229431307", year: 1860, expect_sid: 6288, label: "Sarawak_1860" },
        { key: "87028005715", year: 1815, expect_sid: 5972, label: "Malta_1815" },
        { key: "54746635003", year: 1950, expect_sid: 6079, label: "Singapore_1950" },
        { key: "54746635003", year: 1966, expect_sid: 7480, label: "Singapore_1966" }
      ];
      let probe_results = [];
      let probe_failures = 0;

      for (let pi = 0; pi < probe_specs.length; pi++) {
        let pr = probe_specs[pi];
        let ent = dj_data[pr.key];
        assert.ok(ent, `Probe entity ${pr.key} (${pr.label}) missing`);
        let ts = uf_time.dateToTs(pr.year, 7, 1);
        let res = History.getKeyframe(ent.history, ts);
        let props = (res && res[2]) ? res[2] : {};
        let sid = props.state_id;
        let aid = props.atlas_id;
        let df_names = df_map.get(sid) || [];
        let ok = Number.isInteger(sid) && sid === aid;
        if (pr.expect_sid !== undefined) ok = ok && (sid === pr.expect_sid);
        if (pr.expect_name_re) ok = ok && df_names.some(function (n) { return pr.expect_name_re.test(n); });
        if (!ok) probe_failures++;
        probe_results.push({
          atlas_id: aid,
          defacto_names: df_names,
          key: pr.key,
          label: pr.label,
          ok: ok,
          state_id: sid,
          year: pr.year
        });
      }
      assert.equal(probe_failures, 0, `Historical probe failures: ${JSON.stringify(probe_results.filter(function (x) { return !x.ok; }))}`);

      //Check 7: Baked NDJSON cache parity
      let meta_path = path.join(CACHE_DIR, "metadata.json");
      assert.ok(fs.existsSync(meta_path), `Missing ${meta_path}`);
      let dj_mtime = fs.statSync(DEJURE_PATH).mtimeMs;
      let meta_mtime = fs.statSync(meta_path).mtimeMs;
      assert.ok(meta_mtime >= dj_mtime - 2000, `Cache metadata.json is older than saves/atlas_dejure.naissance`);

      let cached_count = 0;
      let cached_sample_checked = 0;
      for (let p = 0; p < 8; p++) {
        let p_path = path.join(CACHE_DIR, `partition_${p}.ndjson`);
        assert.ok(fs.existsSync(p_path), `Missing ${p_path}`);
        let lines = fs.readFileSync(p_path, "utf8").split(/\r?\n/).filter(Boolean);
        cached_count += lines.length;
        for (let li = 0; li < lines.length; li++) {
          let line = lines[li];
          let ci = line.indexOf("\":");
          let ek = line.slice(1, ci);
          if (ek === "61209628530" || ek === "61313628240" || ek === "75951536") {
            let obj = JSON.parse(line.slice(ci + 2));
            assert.equal(this.hashJson(obj.history), this.hashJson(dj_data[ek].history), `Cache partition mismatch for ${ek}`);
            cached_sample_checked++;
          }
        }
      }
      assert.equal(cached_count, 1812, `Expected 1812 cached entities across 8 partitions, got ${cached_count}`);
      assert.equal(cached_sample_checked, 3, `Expected 3 sampled entities in cache, got ${cached_sample_checked}`);

      //Check 8: Dataview loader compatibility smoke check
      let dv_compat_ok = true;
      for (let i = 0; i < poly_keys.length; i++) {
        let ent = dj_data[poly_keys[i]];
        let map_rec = ledger.mappings[poly_keys[i]];
        if (!map_rec || map_rec.unmapped) continue;
        let first_ts = Object.keys(ent.history).map(Number).sort(function (a, b) { return a - b; })[0];
        let rf_props = ent.history[String(first_ts)]?.[2] || {};
        let explicit_sid = (rf_props.state_id !== undefined && rf_props.state_id !== null && Number.isFinite(Number(rf_props.state_id)))
          ? Number(rf_props.state_id) : -1;
        if (explicit_sid < 0 || rf_props.atlas_id !== explicit_sid) {
          dv_compat_ok = false;
          break;
        }
      }
      assert.ok(dv_compat_ok, "Dataview state_id/atlas_id compatibility smoke check failed");

      let report = {
        backup_cleanable_kfs: backup_redundant_total,
        cached_entities: cached_count,
        elapsed_sec: Number(((Date.now() - t0)/1000).toFixed(2)),
        empty_prop_kfs: empty_prop_kfs,
        entity_counts: {
          geometry_polygons: poly_keys.length,
          mapped_entities: mapped_count,
          non_polygon_entities: non_poly_keys.length,
          total_top_keys: top_keys.length,
          unmapped_entities: unmapped_count
        },
        invalid_id_kfs: invalid_id_kfs,
        invalid_prop_only_kfs: invalid_prop_only_kfs,
        mismatch_atlas_state: mismatch_atlas_state,
        preservation_failures: preservation_failures.length,
        probe_results: probe_results,
        redundant_id_kfs: redundant_id_kfs,
        status: "PASS",
        total_id_kfs: total_id_kfs,
        total_kfs: total_kfs,
        unresolved_active_pts: unresolved_active_pts,
        updated_cleanable_kfs: updated_redundant_total,
        verified_utc: new Date().toISOString()
      };

      fs.mkdirSync(path.dirname(REPORT_PATH), { recursive: true });
      fs.writeFileSync(REPORT_PATH, JSON.stringify(report, null, 2), "utf8");
      console.log(JSON.stringify(report, null, 2));
    }
  };

  if (typeof module !== "undefined" && module.exports) module.exports = verifier;
  if (require.main === module) {
    verifier.run().catch(function (err) {
      console.error("[E_verify_atlas_dejure] VERIFICATION FAILED:", err);
      process.exit(1);
    });
  }
}
