//Import modules
let fs = require("node:fs");
let path = require("node:path");
let { uf_time } = require(path.resolve(__dirname, "../../2.data_cleaning/subadmin_Atlas/uf_time.js"));

//Initialise constants
let SVEA_ROOT = path.resolve(__dirname, "../../..");
let WORK_DIR = path.join(SVEA_ROOT, "tests/atlas_dejure_state_id");
let BATCHES_DIR = path.join(WORK_DIR, "batches");
let OUTPUTS_DIR = path.join(WORK_DIR, "outputs");
let CATALOG_PATH = path.join(WORK_DIR, "defacto_catalog.json");
let CONFIG_DIR = path.join(__dirname, "config");
let LEDGER_PATH = path.join(CONFIG_DIR, "dejure_defacto_state_id_map.json");

//Initialise functions
{
  let mechanical_preaudit = {
    /**
     * Checks whether a timestamp falls inside at least one active `[t_start, t_end)` span.
     * @alias mechanical_preaudit.isInsideActiveSpan
     *
     * @param {number} arg0_ts
     * @param {Array<Object>} arg1_spans
     *
     * @returns {boolean}
     */
    isInsideActiveSpan (arg0_ts, arg1_spans) {
      let spans = arg1_spans || [];
      let ts = arg0_ts;
      for (let i = 0; i < spans.length; i++) {
        if (ts >= spans[i].t_start && ts < spans[i].t_end) return true;
      }

      //Return statement
      return false;
    },

    /**
     * Loads `defacto_catalog.json` into an array and ID-keyed Map.
     * @alias mechanical_preaudit.loadCatalog
     *
     * @returns {{ catalog: Array<Object>, by_id: Map<number, Object> }}
     */
    loadCatalog () {
      let by_id = new Map();
      let catalog = JSON.parse(fs.readFileSync(CATALOG_PATH, "utf8"));
      for (let i = 0; i < catalog.length; i++) by_id.set(catalog[i].state_id, catalog[i]);

      //Return statement
      return { by_id: by_id, catalog: catalog };
    },

    /**
     * Normalises a string for case/diacritic-insensitive comparison.
     * @alias mechanical_preaudit.normStr
     *
     * @param {string} arg0_str
     *
     * @returns {string}
     */
    normStr (arg0_str) {
      //Return statement
      return String(arg0_str || "")
        .normalize("NFKD")
        .replace(/[\u0300-\u036f]/g, "")
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, " ")
        .trim();
    },

    /**
     * Validates a single batch mapping JSON file against its input dossier batch.
     * @alias mechanical_preaudit.auditBatch
     *
     * @param {string} arg0_batch_id
     * @param {Map<number, Object>} arg1_by_id
     *
     * @returns {{ batch_id: string, defects: Array<Object>, mapped_count: number, passed: boolean, unmapped_count: number }}
     */
    auditBatch (arg0_batch_id, arg1_by_id) {
      let batch_id = arg0_batch_id;
      let by_id = arg1_by_id;
      let batch_path = path.join(BATCHES_DIR, `${batch_id}.json`);
      let out_path = path.join(OUTPUTS_DIR, `${batch_id}_map.json`);
      let defects = [];

      if (!fs.existsSync(batch_path)) {
        return { batch_id: batch_id, defects: [{ code: "MISSING_INPUT", detail: batch_path }], mapped_count: 0, passed: false, unmapped_count: 0 };
      }
      if (!fs.existsSync(out_path)) {
        return { batch_id: batch_id, defects: [{ code: "MISSING_OUTPUT", detail: out_path }], mapped_count: 0, passed: false, unmapped_count: 0 };
      }

      let batch_data;
      let out_data;
      try {
        batch_data = JSON.parse(fs.readFileSync(batch_path, "utf8"));
      } catch (e) {
        return { batch_id: batch_id, defects: [{ code: "INVALID_INPUT_JSON", detail: e.message }], mapped_count: 0, passed: false, unmapped_count: 0 };
      }
      try {
        out_data = JSON.parse(fs.readFileSync(out_path, "utf8"));
      } catch (e) {
        return { batch_id: batch_id, defects: [{ code: "INVALID_OUTPUT_JSON", detail: e.message }], mapped_count: 0, passed: false, unmapped_count: 0 };
      }

      let out_map = (out_data && out_data.mappings && typeof out_data.mappings === "object")
        ? out_data.mappings
        : out_data;

      if (!out_map || typeof out_map !== "object" || Array.isArray(out_map)) {
        return { batch_id: batch_id, defects: [{ code: "BAD_SCHEMA", detail: "Expected object keyed by entity_key or { mappings: {...} }" }], mapped_count: 0, passed: false, unmapped_count: 0 };
      }

      let entities = batch_data.entities || [];
      let expected_keys = new Set();
      let evidence_counts = new Map();
      let mapped_count = 0;
      let unmapped_count = 0;

      for (let i = 0; i < entities.length; i++) {
        let ent = entities[i];
        let ek = String(ent.entity_key);
        expected_keys.add(ek);
        let rec = out_map[ek];

        if (!rec || typeof rec !== "object") {
          defects.push({ code: "MISSING_KEY", entity_key: ek, detail: `Missing mapping record for ${ek} (${ent.names[0] || ""})` });
          continue;
        }

        let ev = String(rec.evidence_basis || "").trim();
        if (ev.length < 15) {
          defects.push({ code: "EMPTY_EVIDENCE", entity_key: ek, detail: `evidence_basis too short (${ev.length} chars)` });
        } else {
          evidence_counts.set(ev, (evidence_counts.get(ev) || 0) + 1);
        }

        let segs = Array.isArray(rec.segments) ? rec.segments : [];
        let is_unmapped = Boolean(rec.unmapped);

        if (is_unmapped) {
          unmapped_count++;
          if (segs.length !== 0) {
            defects.push({ code: "UNMAPPED_HAS_SEGMENTS", entity_key: ek, detail: "unmapped: true must have segments: []" });
          }
          continue;
        }

        mapped_count++;
        if (segs.length === 0) {
          defects.push({ code: "EMPTY_SEGMENTS", entity_key: ek, detail: "Mapped entity must have >= 1 segment" });
          continue;
        }

        if (Number(segs[0].ts) !== Number(ent.first_ts)) {
          defects.push({
            code: "FIRST_TS_MISMATCH",
            entity_key: ek,
            detail: `First segment ts=${segs[0].ts} must equal entity.first_ts=${ent.first_ts}`
          });
        }

        let prev_sid = null;
        let prev_ts = null;
        let is_dj_occ = ent.names.some(function (n) { return /occupation|occupied/i.test(n); });

        for (let si = 0; si < segs.length; si++) {
          let seg = segs[si];
          let ts = Number(seg.ts);
          let sid = Number(seg.state_id);
          let df_name = String(seg.defacto_name || "").trim();

          if (!Number.isInteger(ts)) {
            defects.push({ code: "BAD_TS", entity_key: ek, detail: `Segment ${si} ts is not an integer: ${seg.ts}` });
            continue;
          }
          if (prev_ts !== null && ts <= prev_ts) {
            defects.push({ code: "NON_INCREASING_TS", entity_key: ek, detail: `Segment ${si} ts=${ts} <= prev_ts=${prev_ts}` });
          }
          prev_ts = ts;

          if (!this.isInsideActiveSpan(ts, ent.active_spans)) {
            defects.push({ code: "TS_OUTSIDE_ACTIVE_SPAN", entity_key: ek, detail: `Segment ${si} ts=${ts} (${uf_time.tsToDate(ts)[0]}) falls outside active_spans` });
          }

          if (!Number.isInteger(sid) || !by_id.has(sid)) {
            defects.push({ code: "INVALID_STATE_ID", entity_key: ek, detail: `Segment ${si} invalid state_id=${seg.state_id}` });
            continue;
          }

          if (prev_sid !== null && sid === prev_sid) {
            defects.push({ code: "CONSECUTIVE_DUPLICATE_ID", entity_key: ek, detail: `Segment ${si} repeats state_id=${sid}` });
          }
          prev_sid = sid;

          let df_ent = by_id.get(sid);
          if (df_ent.is_occ && !is_dj_occ) {
            defects.push({ code: "OCCUPATION_POLLUTION", entity_key: ek, detail: `Mapped non-occupation polity to Military Occupation state_id=${sid} (${df_ent.names[0]})` });
          }

          //Check defacto_name matches one of that state_id's actual names
          let norm_supplied = this.normStr(df_name);
          let name_ok = df_ent.names.some(function (n) { return mechanical_preaudit.normStr(n) === norm_supplied; });
          if (!name_ok) {
            defects.push({
              code: "NAME_ID_MISMATCH",
              entity_key: ek,
              detail: `state_id=${sid} belongs to ${JSON.stringify(df_ent.names)}, not ${JSON.stringify(df_name)}`
            });
          }

          //Check temporal plausibility (+/- 50 years against segment interval)
          let seg_y0 = uf_time.tsToDate(ts)[0];
          let next_seg_ts = (si + 1 < segs.length) ? Number(segs[si + 1].ts) : ent.last_ts;
          let seg_y1 = uf_time.tsToDate(next_seg_ts)[0];
          if (df_ent.y1 < seg_y0 - 50 || df_ent.y0 > seg_y1 + 50) {
            defects.push({
              code: "ANACHRONISM",
              entity_key: ek,
              detail: `Segment [${seg_y0}..${seg_y1}] mapped to state_id=${sid} (${df_ent.names[0]}, [${df_ent.y0}..${df_ent.y1}]) outside +/-50y`
            });
          }
        }
      }

      for (let ok in out_map) {
        if (!expected_keys.has(ok)) {
          defects.push({ code: "EXTRA_KEY", entity_key: ok, detail: `Unexpected extra key ${ok} in ${batch_id}_map.json` });
        }
      }

      if (entities.length >= 10) {
        evidence_counts.forEach(function (cnt, txt) {
          if (cnt >= Math.max(5, Math.floor(entities.length*0.25))) {
            defects.push({ code: "PLACEHOLDER_OR_UNIFORM", detail: `Identical evidence_basis repeated ${cnt} times: "${txt.slice(0, 80)}"` });
          }
        });
      }

      //Return statement
      return {
        batch_id: batch_id,
        defects: defects,
        mapped_count: mapped_count,
        passed: defects.length === 0,
        unmapped_count: unmapped_count
      };
    },

    /**
     * Generates `lookup_round.json` for all entities with `unmapped: true` or `needs_lookup_queries`,
     * searching across the full 7,835-polity `defacto_catalog.json`.
     * @alias mechanical_preaudit.expandLookups
     *
     * @returns {Object}
     */
    expandLookups () {
      let { catalog } = this.loadCatalog();
      let batch_files = fs.readdirSync(BATCHES_DIR).filter(function (f) { return /^batch_\d+\.json$/.test(f); }).sort();
      let lookup_items = [];
      let stop_words = new Set(["and", "city", "colony", "crown", "dynasty", "empire", "grand", "kingdom", "modern", "of", "principality", "protectorate", "republic", "state", "states", "sultanate", "the"]);

      for (let bi = 0; bi < batch_files.length; bi++) {
        let batch_id = batch_files[bi].replace(/\.json$/, "");
        let out_path = path.join(OUTPUTS_DIR, `${batch_id}_map.json`);
        if (!fs.existsSync(out_path)) continue;

        let batch_data = JSON.parse(fs.readFileSync(path.join(BATCHES_DIR, batch_files[bi]), "utf8"));
        let out_raw = JSON.parse(fs.readFileSync(out_path, "utf8"));
        let out_map = (out_raw && out_raw.mappings) ? out_raw.mappings : out_raw;

        for (let ei = 0; ei < batch_data.entities.length; ei++) {
          let ent = batch_data.entities[ei];
          let rec = out_map[ent.entity_key];
          if (!rec) continue;
          let queries = Array.isArray(rec.needs_lookup_queries) ? rec.needs_lookup_queries.filter(Boolean) : [];
          if (!rec.unmapped && queries.length === 0) continue;

          let tok_set = new Set();
          let all_q = queries.concat(ent.names || []).concat(ent.corr_map_names || []).concat(ent.seshat_ids || []);
          for (let qi = 0; qi < all_q.length; qi++) {
            let parts = this.normStr(all_q[qi]).split(" ");
            for (let pi = 0; pi < parts.length; pi++) {
              if (parts[pi].length >= 3 && !stop_words.has(parts[pi])) tok_set.add(parts[pi]);
            }
          }

          let scored = [];
          for (let ci = 0; ci < catalog.length; ci++) {
            let df_e = catalog[ci];
            let hay = this.normStr([df_e.names.join(" "), df_e.link || "", df_e.desc_first || "", df_e.parent || ""].join(" "));
            let hits = 0;
            tok_set.forEach(function (tk) {
              if (hay.includes(tk)) hits++;
            });
            let temporal_ok = (df_e.y1 >= ent.y0 - 100 && df_e.y0 <= ent.y1 + 100);
            if (hits > 0 && (temporal_ok || hits >= 2)) {
              let score = hits*25 + (temporal_ok ? 20 : 0) - (df_e.is_occ ? 30 : 0);
              scored.push({ df: df_e, score: score });
            }
          }
          scored.sort(function (a, b) { return b.score - a.score; });

          lookup_items.push({
            active_spans: ent.active_spans,
            batch_id: batch_id,
            corr_map_names: ent.corr_map_names,
            current_mapping: rec,
            desc: ent.desc,
            entity_key: ent.entity_key,
            expanded_candidates: scored.slice(0, 30).map(function (x) { return x.df; }),
            first_ts: ent.first_ts,
            last_ts: ent.last_ts,
            names: ent.names,
            region_group: ent.region_group,
            seshat_ids: ent.seshat_ids,
            spatial_timeline: ent.spatial_timeline,
            y0: ent.y0,
            y1: ent.y1
          });
        }
      }

      let out_lookup = path.join(BATCHES_DIR, "lookup_round.json");
      fs.writeFileSync(out_lookup, JSON.stringify({ count: lookup_items.length, items: lookup_items }, null, 2), "utf8");
      console.log(`[B_mechanical_preaudit] Wrote ${lookup_items.length} lookup item(s) to ${out_lookup}`);

      //Return statement
      return { count: lookup_items.length, path: out_lookup };
    },

    /**
     * Merges resolved lookup overrides (`lookup_round_map.json`) back into their source `batch_XX_map.json` files.
     * @alias mechanical_preaudit.mergeLookupOverrides
     *
     * @param {string} arg0_lookup_map_path
     */
    mergeLookupOverrides (arg0_lookup_map_path) {
      let lp = path.resolve(arg0_lookup_map_path || path.join(OUTPUTS_DIR, "lookup_round_map.json"));
      if (!fs.existsSync(lp)) throw new Error(`Missing lookup map: ${lp}`);
      let raw = JSON.parse(fs.readFileSync(lp, "utf8"));
      let overrides = (raw && raw.mappings) ? raw.mappings : raw;

      let batch_files = fs.readdirSync(BATCHES_DIR).filter(function (f) { return /^batch_\d+\.json$/.test(f); }).sort();
      let updated_batches = new Set();

      for (let bi = 0; bi < batch_files.length; bi++) {
        let batch_id = batch_files[bi].replace(/\.json$/, "");
        let out_path = path.join(OUTPUTS_DIR, `${batch_id}_map.json`);
        if (!fs.existsSync(out_path)) continue;
        let out_raw = JSON.parse(fs.readFileSync(out_path, "utf8"));
        let out_map = (out_raw && out_raw.mappings) ? out_raw.mappings : out_raw;
        let changed = false;

        for (let ek in out_map) {
          if (overrides[ek]) {
            out_map[ek] = overrides[ek];
            changed = true;
            updated_batches.add(batch_id);
          }
        }
        if (changed) {
          fs.writeFileSync(out_path, JSON.stringify(out_raw, null, 2), "utf8");
        }
      }

      console.log(`[B_mechanical_preaudit] Merged lookup overrides into ${updated_batches.size} batch(es): ${Array.from(updated_batches).join(", ")}`);
    },

    /**
     * Merges all 36 audited `batch_XX_map.json` files into the permanent ledger
     * `histmap/3.data_transform/polities_Atlas_DeJure/config/dejure_defacto_state_id_map.json`.
     * @alias mechanical_preaudit.mergeLedger
     */
    mergeLedger () {
      let { by_id } = this.loadCatalog();
      let batch_files = fs.readdirSync(BATCHES_DIR).filter(function (f) { return /^batch_\d+\.json$/.test(f); }).sort();
      let all_defects = [];
      let merged = {};
      let sid_to_dj = new Map();
      let total_mapped = 0;
      let total_segments = 0;
      let unmapped_list = [];

      for (let bi = 0; bi < batch_files.length; bi++) {
        let batch_id = batch_files[bi].replace(/\.json$/, "");
        let res = this.auditBatch(batch_id, by_id);
        if (!res.passed) {
          all_defects.push({ batch_id: batch_id, defects: res.defects });
          continue;
        }
        let batch_data = JSON.parse(fs.readFileSync(path.join(BATCHES_DIR, batch_files[bi]), "utf8"));
        let out_raw = JSON.parse(fs.readFileSync(path.join(OUTPUTS_DIR, `${batch_id}_map.json`), "utf8"));
        let out_map = (out_raw && out_raw.mappings) ? out_raw.mappings : out_raw;

        for (let ei = 0; ei < batch_data.entities.length; ei++) {
          let ent = batch_data.entities[ei];
          let ek = ent.entity_key;
          let rec = out_map[ek];
          merged[ek] = {
            confidence: rec.confidence || "medium",
            dejure_names: ent.names,
            evidence_basis: rec.evidence_basis,
            segments: rec.segments || [],
            unmapped: Boolean(rec.unmapped)
          };
          if (rec.unmapped) {
            unmapped_list.push({ entity_key: ek, names: ent.names, y0: ent.y0, y1: ent.y1, evidence_basis: rec.evidence_basis });
          } else {
            total_mapped++;
            total_segments += (rec.segments || []).length;
            for (let si = 0; si < rec.segments.length; si++) {
              let sid = rec.segments[si].state_id;
              if (!sid_to_dj.has(sid)) sid_to_dj.set(sid, []);
              sid_to_dj.get(sid).push({ entity_key: ek, name: ent.names[0], y0: ent.y0, y1: ent.y1 });
            }
          }
        }
      }

      if (all_defects.length > 0) {
        console.error("[B_mechanical_preaudit] Cannot merge ledger; failing batches:", JSON.stringify(all_defects, null, 2));
        process.exit(1);
      }

      let sorted_keys = Object.keys(merged).sort();
      let ordered_mappings = {};
      for (let i = 0; i < sorted_keys.length; i++) ordered_mappings[sorted_keys[i]] = merged[sorted_keys[i]];

      let high_clusters = [];
      sid_to_dj.forEach(function (arr, sid) {
        if (arr.length >= 4) {
          let df_e = by_id.get(sid);
          high_clusters.push({ count: arr.length, defacto_name: df_e ? df_e.names[0] : "", entities: arr, state_id: sid });
        }
      });
      high_clusters.sort(function (a, b) { return b.count - a.count; });

      fs.mkdirSync(CONFIG_DIR, { recursive: true });
      let ledger_obj = {
        generated_utc: new Date().toISOString(),
        high_multiplicity_clusters: high_clusters,
        mappings: ordered_mappings,
        stats: {
          mapped_entities: total_mapped,
          total_entities: sorted_keys.length,
          total_segments: total_segments,
          unmapped_entities: unmapped_list.length
        },
        unmapped_entities: unmapped_list
      };
      fs.writeFileSync(LEDGER_PATH, JSON.stringify(ledger_obj, null, 2), "utf8");
      console.log(`[B_mechanical_preaudit] Merged ledger -> ${LEDGER_PATH}: ${JSON.stringify(ledger_obj.stats)}`);
    }
  };

  if (typeof module !== "undefined" && module.exports) module.exports = mechanical_preaudit;

  if (require.main === module) {
    let args = process.argv.slice(2);
    let batch_arg = args.find(function (a) { return a.startsWith("--batch="); });
    if (args.includes("--expand-lookups")) {
      mechanical_preaudit.expandLookups();
    } else if (args.some(function (a) { return a.startsWith("--merge-lookup"); })) {
      let ml = args.find(function (a) { return a.startsWith("--merge-lookup="); });
      mechanical_preaudit.mergeLookupOverrides(ml ? ml.split("=")[1] : undefined);
    } else if (args.includes("--merge-ledger")) {
      mechanical_preaudit.mergeLedger();
    } else {
      let { by_id } = mechanical_preaudit.loadCatalog();
      let targets = [];
      if (batch_arg) {
        targets = batch_arg.split("=")[1].split(",").map(function (s) { return s.trim(); }).filter(Boolean);
      } else {
        targets = fs.readdirSync(BATCHES_DIR)
          .filter(function (f) { return /^batch_\d+\.json$/.test(f); })
          .sort()
          .map(function (f) { return f.replace(/\.json$/, ""); });
      }
      let results = [];
      let failed = 0;
      for (let i = 0; i < targets.length; i++) {
        let r = mechanical_preaudit.auditBatch(targets[i], by_id);
        results.push(r);
        if (!r.passed) failed++;
      }
      console.log(JSON.stringify({ checked: results.length, failed: failed, results: results }, null, 2));
      if (failed > 0) process.exit(1);
    }
  }
}
