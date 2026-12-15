//Import modules
let fs = require("node:fs");
let path = require("node:path");
let { uf_time } = require(path.resolve(__dirname, "../../2.data_cleaning/subadmin_Atlas/uf_time.js"));

//Initialise constants
let SVEA_ROOT = path.resolve(__dirname, "../../..");
let DEJURE_PATH = path.join(SVEA_ROOT, "saves/atlas_dejure.naissance");
let BACKUP_PATH = path.join(SVEA_ROOT, "tests/atlas_dejure_state_id/atlas_dejure.naissance.pre_state_id.bak");
let LEDGER_PATH = path.join(__dirname, "config/dejure_defacto_state_id_map.json");

//Initialise functions
{
  let repackager = {
    /**
     * Checks whether a timestamp falls strictly inside an active `[t_start, t_end)` geometry span.
     * @alias repackager.buildActiveSpans
     *
     * @param {Object} arg0_history
     *
     * @returns {Array<{ t_end: number, t_start: number }>}
     */
    buildActiveSpans (arg0_history) {
      let hist = arg0_history || {};
      let ts_arr = Object.keys(hist).map(Number).sort(function (a, b) { return a - b; });
      let spans = [];
      let open_start = null;
      let cur_hidden = false;
      let end_2026 = uf_time.dateToTs(2026, 1, 1);

      for (let i = 0; i < ts_arr.length; i++) {
        let ts = ts_arr[i];
        let kf = hist[String(ts)];
        if (!Array.isArray(kf)) continue;

        if (kf[2] && typeof kf[2] === "object" && kf[2].hidden !== undefined) {
          cur_hidden = Boolean(kf[2].hidden);
        }

        if (kf[0] === null || kf[0] === "null" || cur_hidden) {
          if (open_start !== null) {
            spans.push({ t_end: ts, t_start: open_start });
            open_start = null;
          }
        } else if (kf[0] !== undefined && kf[0] !== "undefined") {
          if (open_start === null) open_start = ts;
        }
      }

      if (open_start !== null) {
        let last_ts = ts_arr[ts_arr.length - 1];
        spans.push({ t_end: Math.max(last_ts + 1440, end_2026), t_start: open_start });
      }

      //Return statement
      return spans;
    },

    /**
     * Checks whether `arg0_ts` falls inside any active span.
     * @alias repackager.isActiveAt
     *
     * @param {number} arg0_ts
     * @param {Array<{ t_end: number, t_start: number }>} arg1_spans
     *
     * @returns {boolean}
     */
    isActiveAt (arg0_ts, arg1_spans) {
      let spans = arg1_spans || [];
      let ts = arg0_ts;
      for (let i = 0; i < spans.length; i++) {
        if (ts >= spans[i].t_start && ts < spans[i].t_end) return true;
      }

      //Return statement
      return false;
    },

    /**
     * Applies diff-minimal `state_id` and `atlas_id` properties onto all mapped `GeometryPolygon` entities.
     * @alias repackager.run
     */
    run () {
      if (!fs.existsSync(LEDGER_PATH)) {
        throw new Error(`Missing ledger file: ${LEDGER_PATH}`);
      }

      fs.mkdirSync(path.dirname(BACKUP_PATH), { recursive: true });
      if (!fs.existsSync(BACKUP_PATH)) {
        console.log(`[C_repackage_atlas_dejure] Creating immutable pre-edit backup at ${BACKUP_PATH}...`);
        fs.copyFileSync(DEJURE_PATH, BACKUP_PATH);
      } else {
        console.log(`[C_repackage_atlas_dejure] Reading clean baseline from existing backup ${BACKUP_PATH}...`);
      }

      let dj_data = JSON.parse(fs.readFileSync(BACKUP_PATH, "utf8"));
      let ledger = JSON.parse(fs.readFileSync(LEDGER_PATH, "utf8"));
      let mappings = ledger.mappings || {};

      let inserted_prop_only_kfs = 0;
      let mapped_entities = 0;
      let merged_into_existing_kfs = 0;
      let skipped_redundant = 0;
      let unmapped_entities = 0;

      let top_keys = Object.keys(dj_data);
      for (let ki = 0; ki < top_keys.length; ki++) {
        let k = top_keys[ki];
        let ent = dj_data[k];
        if (!ent || ent.class_name !== "GeometryPolygon" || !ent.history) continue;

        let map_rec = mappings[k];
        if (!map_rec || map_rec.unmapped || !Array.isArray(map_rec.segments) || map_rec.segments.length === 0) {
          unmapped_entities++;
          continue;
        }
        mapped_entities++;

        let active_spans = this.buildActiveSpans(ent.history);
        let seg_by_ts = new Map();
        for (let si = 0; si < map_rec.segments.length; si++) {
          let seg = map_rec.segments[si];
          let sts = Number(seg.ts);
          let sid = parseInt(seg.state_id, 10);
          if (Number.isInteger(sts) && Number.isInteger(sid)) {
            seg_by_ts.set(sts, sid);
          }
        }

        //Clone history entries cleanly and add segment timestamps
        let orig_hist = ent.history;
        let ts_set = new Set(Object.keys(orig_hist).map(Number));
        seg_by_ts.forEach(function (sid, sts) {
          if (repackager.isActiveAt(sts, active_spans)) ts_set.add(sts);
        });

        let sorted_ts = Array.from(ts_set).sort(function (a, b) { return a - b; });
        let last_emitted_sid;
        let rebuilt_hist = {};

        for (let ti = 0; ti < sorted_ts.length; ti++) {
          let ts = sorted_ts[ti];
          let ts_str = String(ts);
          let has_orig = Object.prototype.hasOwnProperty.call(orig_hist, ts_str);
          let has_seg = seg_by_ts.has(ts);
          let target_sid = has_seg ? seg_by_ts.get(ts) : undefined;

          if (has_orig) {
            let orig_kf = orig_hist[ts_str];
            let kf = Array.isArray(orig_kf) ? orig_kf.slice() : orig_kf;
            if (Array.isArray(kf)) {
              let is_active_kf = (kf[0] !== null && kf[0] !== "null");
              if (has_seg && is_active_kf) {
                if (target_sid !== last_emitted_sid) {
                  if (kf.length === 1) {
                    kf = [kf[0], "undefined", { atlas_id: target_sid, state_id: target_sid }];
                  } else if (kf.length === 2) {
                    kf = [kf[0], kf[1], { atlas_id: target_sid, state_id: target_sid }];
                  } else {
                    let existing_props = (kf[2] && typeof kf[2] === "object" && kf[2] !== null && kf[2] !== "undefined")
                      ? Object.assign({}, kf[2])
                      : {};
                    existing_props.atlas_id = target_sid;
                    existing_props.state_id = target_sid;
                    kf[2] = existing_props;
                  }
                  last_emitted_sid = target_sid;
                  merged_into_existing_kfs++;
                } else {
                  skipped_redundant++;
                }
              }
            }
            rebuilt_hist[ts_str] = kf;
          } else if (has_seg && this.isActiveAt(ts, active_spans)) {
            if (target_sid !== last_emitted_sid) {
              rebuilt_hist[ts_str] = ["undefined", "undefined", { atlas_id: target_sid, state_id: target_sid }];
              last_emitted_sid = target_sid;
              inserted_prop_only_kfs++;
            } else {
              skipped_redundant++;
            }
          }
        }

        ent.history = rebuilt_hist;
      }

      let tmp_path = `${DEJURE_PATH}.tmp_${process.pid}`;
      let ws = fs.createWriteStream(tmp_path, { encoding: "utf8" });
      ws.write("{\n");
      for (let i = 0; i < top_keys.length; i++) {
        let tk = top_keys[i];
        let comma = (i < top_keys.length - 1) ? "," : "";
        ws.write(`  ${JSON.stringify(tk)}: ${JSON.stringify(dj_data[tk])}${comma}\n`);
      }
      ws.write("}\n");
      ws.end();

      return new Promise(function (resolve, reject) {
        ws.on("finish", function () {
          fs.renameSync(tmp_path, DEJURE_PATH);
          console.log(JSON.stringify({
            inserted_prop_only_kfs: inserted_prop_only_kfs,
            mapped_entities: mapped_entities,
            merged_into_existing_kfs: merged_into_existing_kfs,
            output_bytes: fs.statSync(DEJURE_PATH).size,
            skipped_redundant: skipped_redundant,
            unmapped_entities: unmapped_entities
          }, null, 2));
          resolve();
        });
        ws.on("error", reject);
      });
    }
  };

  if (typeof module !== "undefined" && module.exports) module.exports = repackager;
  if (require.main === module) {
    Promise.resolve(repackager.run()).catch(function (err) {
      console.error("[C_repackage_atlas_dejure] Fatal:", err);
      process.exit(1);
    });
  }
}
