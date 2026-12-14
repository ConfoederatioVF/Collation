//Implements $10-tranche changelog inspection, antipattern regression auditing, and multi-zoom Dataview-representative
//read-only camera viewport spot-check exporting for the TypeSafe Jev Harness System.

let fs = require("fs");
let JSON5 = require("json5");
let path = require("path");
let { spawnSync } = require("child_process");

require("./JevBatchBuilder.js");
require("./JevRegressionGuard.js");
let { StadesterShardStreamUtils } = require("../stadester_shard_stream_utils.js");

let CONFIG_PATH = path.join(__dirname, "config/jev_harness_config.json5");

let REGION_COLOURS = {
  "AUSTRAL": "#14b8a6",
  "CASTLE": "#ef4444",
  "CENTAUR": "#0ea5e9",
  "HANDBOOK": "#eab308",
  "INDUS": "#ec4899",
  "JADE": "#ef4444",
  "JAGUAR": "#10b981",
  "MAGNETIC": "#6366f1",
  "MANDALA": "#8b5cf6",
  "NICETHI": "#f97316",
  "POLARIS": "#3b82f6",
  "PRETA": "#10b981",
  "QUIPU": "#10b981",
  "SARAY": "#a855f7"
};

let NON_LATIN_RE = /[\u0370-\u03FF\u0400-\u052F\u0600-\u06FF\u0900-\u0DFF\u0E00-\u10FF\u3040-\u30FF\u4E00-\u9FFF\uAC00-\uD7AF]/;
let SURVEY_OR_POI_RE = /(?:\b(?:Shopping Cent|Railway Station|Power Station|Cemetery|Airport|Sewage Works)\b|^\d{1,5}\s+[A-Z][a-z]+.*\b(?:Street|St|Ave|Avenue|Road|Rd|Lane|Ln|Blvd|Drive|Dr)\b|^[A-Z]{1,4}\d{3,}$)/i;

let JevTrancheAuditor = {
  /**
   * Appends a structured decision/mutation record into `tranche_<N>_changelog.jsonl`.
   *
   * @param {string} arg0_changelogs_dir
   * @param {number} arg1_tranche_index
   * @param {Object} arg2_entry
   */
  appendChangelogEntry: function (arg0_changelogs_dir, arg1_tranche_index, arg2_entry) {
    let dir = path.resolve(arg0_changelogs_dir);
    let idx = Math.max(1, Number(arg1_tranche_index) || 1);
    let entry = Object.assign({ timestamp_gmt0: new Date().toISOString(), tranche_index: idx }, arg2_entry || {});
    fs.mkdirSync(dir, { recursive: true });
    fs.appendFileSync(path.join(dir, `tranche_${idx}_changelog.jsonl`), JSON.stringify(entry) + "\n", "utf8");
  },


  /**
   * Appends an array of changelog entries in a single batched atomic append for speed.
   *
   * @param {string} arg0_changelogs_dir
   * @param {number} arg1_tranche_index
   * @param {Array<Object>} arg2_entries
   */
  appendChangelogBatch: function (arg0_changelogs_dir, arg1_tranche_index, arg2_entries) {
    if (!Array.isArray(arg2_entries) || arg2_entries.length === 0) return;
    let dir = path.resolve(arg0_changelogs_dir);
    let idx = Math.max(1, Number(arg1_tranche_index) || 1);
    let ts = new Date().toISOString();
    let lines = [];
    for (let i = 0; i < arg2_entries.length; i++) {
      let row = Object.assign({ timestamp_gmt0: ts, tranche_index: idx }, arg2_entries[i] || {});
      lines.push(JSON.stringify(row) + "\n");
    }
    fs.mkdirSync(dir, { recursive: true });
    fs.appendFileSync(path.join(dir, `tranche_${idx}_changelog.jsonl`), lines.join(""), "utf8");
  },


  /**
   * Deterministic Mulberry32 PRNG for reproducible stratified random spot-check selection.
   *
   * @param {number} arg0_seed
   * @returns {Function}
   */
  createSeededRng: function (arg0_seed) {
    let a = (Number(arg0_seed) || 1009) >>> 0;
    return function () {
      a |= 0;
      a = (a + 0x6D2B79F5) | 0;
      let t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  },


  /**
   * Interpolates a settlement population at `arg1_year` cleanly from its timeline object.
   *
   * @param {Object} arg0_pop_map
   * @param {number} arg1_year
   *
   * @returns {number}
   */
  interpolateCityPopAtYear: function (arg0_pop_map, arg1_year) {
    let pop_map = arg0_pop_map || {};
    let yr = Number(arg1_year);
    if (pop_map[String(yr)] !== undefined && pop_map[String(yr)] !== null) {
      let v = Number(pop_map[String(yr)]);
      return Number.isFinite(v) ? v : 0;
    }
    let yrs = Object.keys(pop_map).map(Number).filter(function (y) {
      return Number.isFinite(y) && Number(pop_map[String(y)]) > 0;
    }).sort(function (a, b) { return a - b; });
    if (yrs.length === 0) return 0;
    if (yr < yrs[0] || yr > yrs[yrs.length - 1]) return 0;
    for (let i = 0; i < yrs.length - 1; i++) {
      let y0 = yrs[i], y1 = yrs[i + 1];
      if (y0 <= yr && yr <= y1) {
        let p0 = Number(pop_map[String(y0)]);
        let p1 = Number(pop_map[String(y1)]);
        let t = (yr - y0) / (y1 - y0);
        return p0 * Math.pow(p1 / p0, t);
      }
    }
    return 0;
  },


  /**
   * Resolves whether a settlement held sovereign capital status at `arg1_year`.
   *
   * @param {Object|null} arg0_cap_meta
   * @param {number} arg1_year
   *
   * @returns {boolean}
   */
  isCapitalAtYear: function (arg0_cap_meta, arg1_year) {
    let meta = arg0_cap_meta;
    let year = Number(arg1_year);
    if (!meta || !meta.capital || typeof meta.capital !== "object") return false;
    let best_frac = -1e18;
    let best_val = null;
    for (let [dstr, val] of Object.entries(meta.capital)) {
      let is_neg = dstr.startsWith("-");
      let parts = (is_neg ? dstr.slice(1) : dstr).split(".");
      let yr = (parseInt(parts[0], 10) || 0) * (is_neg ? -1 : 1);
      let mo = parseInt(parts[1] || "1", 10) || 1;
      let dy = parseInt(parts[2] || "1", 10) || 1;
      let frac = yr + (mo - 1) / 12.0 + (dy - 1) / 366.0;
      if (frac <= year + 0.5 && frac > best_frac) {
        best_frac = frac;
        best_val = val;
      }
    }
    return best_val !== null && best_val !== undefined;
  },


  /**
   * Audits a tranche's JSONL changelog against budget telemetry, deletion caps, protected pairs,
   * 1975-2026 GHS-POP immutability, MLA-9 source integrity, uniform stamping, and script/POI regressions.
   *
   * @param {Object} arg0_options
   *
   * @returns {Object} Structured tranche audit summary with `verdict: "PROCEED" | "MODIFY_HARNESS"`
   */
  inspectTrancheChangelog: function (arg0_options) {
    let options = (arg0_options) ? arg0_options : {};
    let cfg = JSON5.parse(fs.readFileSync(CONFIG_PATH, "utf8"));
    let tranche_idx = Math.max(1, Number(options.tranche_index) || 1);
    let ledger_dir = path.resolve(options.ledger_dir || cfg.paths.ledger_dir);
    let changelogs_dir = path.resolve(options.changelogs_dir || cfg.paths.changelogs_dir || path.join(ledger_dir, "changelogs"));
    let changelog_path = path.join(changelogs_dir, `tranche_${tranche_idx}_changelog.jsonl`);
    let protected_set = new Set(cfg.protected_pairs || []);

    let budget_ledger = fs.existsSync(path.join(ledger_dir, "budget_ledger.json")) ?
      JSON.parse(fs.readFileSync(path.join(ledger_dir, "budget_ledger.json"), "utf8")) :
      { requests_completed: 0, total_input_tokens: 0, total_spent_usd: 0, tranche_index: tranche_idx };
    let del_ledger = fs.existsSync(path.join(ledger_dir, "deletion_ledger.json")) ?
      JSON.parse(fs.readFileSync(path.join(ledger_dir, "deletion_ledger.json"), "utf8")) :
      { cumulative_deleted: 0 };
    let baseline_obj = fs.existsSync(path.join(ledger_dir, "step3_baseline.json")) ?
      JSON.parse(fs.readFileSync(path.join(ledger_dir, "step3_baseline.json"), "utf8")) :
      { n_start: Number(options.baseline_count || 673860) };

    let n_start = Math.max(1, Number(baseline_obj.n_start || baseline_obj.total_entries || options.baseline_count || 673860));
    let cum_deleted = Math.max(0, Number(del_ledger.cumulative_deleted || 0));
    let hard_cap_deletions = Math.floor(n_start * Number(cfg.constraints.max_deletion_ratio || 0.01));
    let cum_del_pct = (cum_deleted / n_start) * 100.0;

    let entries = [];
    if (fs.existsSync(changelog_path)) {
      let lines = fs.readFileSync(changelog_path, "utf8").split(/\r?\n/);
      for (let i = 0; i < lines.length; i++) {
        let s = lines[i].trim();
        if (!s) continue;
        try { entries.push(JSON.parse(s)); } catch (e) {}
      }
    }

    let action_counts = {};
    let pass_counts = {};
    let region_counts = {};
    let after_name_freq = new Map();
    let protected_violations = [];
    let ghs_pop_violations = [];
    let source_violations = [];
    let script_poi_regressions = [];
    let distinct_batches = new Set();
    let capital_removals = 0;
    let capital_total = 0;
    let renames_total = 0;
    let merges_planned = 0;

    for (let i = 0; i < entries.length; i++) {
      let e = entries[i];
      let act = String(e.action || "unknown");
      let ps = String(e.pass || "unknown");
      let reg = String(e.shard || e.country || "GLOBAL").replace(/_\d+\.json$|\.json$/, "");
      action_counts[act] = (action_counts[act] || 0) + 1;
      pass_counts[ps] = (pass_counts[ps] || 0) + 1;
      region_counts[reg] = (region_counts[reg] || 0) + 1;
      if (e.batch_id) distinct_batches.add(e.batch_id);

      if (act === "merge_keep_a" || act === "merge_keep_b" || act === "merge_planned") {
        merges_planned++;
        if (e.key && e.partner_key) {
          let sig1 = `${e.key}|${e.partner_key}`;
          let sig2 = `${e.partner_key}|${e.key}`;
          if (protected_set.has(sig1) || protected_set.has(sig2))
            protected_violations.push({ action: act, key: e.key, partner_key: e.partner_key });
        }
      }

      //Verify >= 1975 GHS-POP immutability
      if (e.before_pop_sample && e.after_pop_sample) {
        for (let [yk, bv] of Object.entries(e.before_pop_sample)) {
          if (Number(yk) >= 1975 && e.after_pop_sample[yk] !== undefined && Number(e.after_pop_sample[yk]) !== Number(bv))
            ghs_pop_violations.push({ after: e.after_pop_sample[yk], before: bv, key: e.key, year: Number(yk) });
        }
      }

      if (e.sources_after_count !== undefined && Number(e.sources_after_count) <= 0)
        source_violations.push({ key: e.key, reason: "zero_sources_after_mutation" });

      if (ps === "pass_b_toponyms" || act.includes("rename") || act === "needs_llm_research") {
        if (act === "toponym_renamed") {
          renames_total++;
          let aname = String(e.after_name || "").trim();
          if (aname) {
            after_name_freq.set(aname, (after_name_freq.get(aname) || 0) + 1);
            if (NON_LATIN_RE.test(aname) || SURVEY_OR_POI_RE.test(aname))
              script_poi_regressions.push({ after_name: aname, key: e.key });
          }
        }
      }

      if (ps === "pass_c_capitals") {
        capital_total++;
        if (act === "remove_false_capital") capital_removals++;
      }
    }

    //Uniform name stamping check (e.g. >35% of >=20 renames collapsing to same string)
    let uniform_stamp_alerts = [];
    if (renames_total >= 20) {
      for (let [nm, cnt] of after_name_freq.entries()) {
        if (cnt / renames_total > 0.35)
          uniform_stamp_alerts.push({ count: cnt, name: nm, share: Number((cnt / renames_total).toFixed(3)) });
      }
    }

    let mass_cap_strip = (capital_removals >= 250);
    let stalled_progress = (Number(budget_ledger.requests_completed || 0) >= 20 && entries.length === 0);

    let regression_flags = [];
    let advisory_warnings = [];
    if (cum_deleted > hard_cap_deletions)
      regression_flags.push(`CRITICAL: Cumulative deletions ${cum_deleted} exceed 1% cap ${hard_cap_deletions}`);
    else if (cum_deleted >= Math.floor(hard_cap_deletions * 0.8))
      advisory_warnings.push(`ADVISORY: Cumulative deletions ${cum_deleted}/${hard_cap_deletions} reached >=80% of 1% cap`);
    if (protected_violations.length > 0)
      regression_flags.push(`CRITICAL: ${protected_violations.length} protected-pair merge violation(s)`);
    if (ghs_pop_violations.length > 0)
      regression_flags.push(`CRITICAL: ${ghs_pop_violations.length} post-1975 GHS-POP mutation violation(s)`);
    if (source_violations.length > 0)
      regression_flags.push(`CRITICAL: ${source_violations.length} settlement(s) left with zero MLA-9 sources`);
    if (script_poi_regressions.length > 0)
      regression_flags.push(`WARNING: ${script_poi_regressions.length} non-Latin/survey/POI regression(s) in renames`);
    if (uniform_stamp_alerts.length > 0)
      regression_flags.push(`CRITICAL: Uniform placeholder stamping detected (${JSON.stringify(uniform_stamp_alerts)})`);
    if (mass_cap_strip)
      regression_flags.push(`WARNING: Mass capital stripping (${capital_removals}/${capital_total})`);
    if (stalled_progress)
      regression_flags.push("CRITICAL: Zero changelog entries despite >=20 API requests completed (stalled progress)");

    let verdict = regression_flags.length > 0 ? "MODIFY_HARNESS" : "PROCEED";

    return {
      action_counts: action_counts,
      advisory_warnings: advisory_warnings,
      antipattern_checks: {
        ghs_pop_violations: ghs_pop_violations,
        mass_capital_strip: mass_cap_strip,
        protected_pair_violations: protected_violations,
        script_poi_regressions: script_poi_regressions.slice(0, 20),
        source_violations: source_violations.slice(0, 20),
        stalled_progress: stalled_progress,
        uniform_stamp_alerts: uniform_stamp_alerts
      },
      baseline_n_start: n_start,
      budget_cap_usd: Number(budget_ledger.budget_cap_usd || cfg.budget.hard_cap_usd || 200.0),
      changelog_path: changelog_path,
      cumulative_deleted: cum_deleted,
      cumulative_deletion_pct: Number(cum_del_pct.toFixed(4)),
      distinct_batches_in_tranche: distinct_batches.size,
      entries: entries,
      hard_cap_deletions: hard_cap_deletions,
      merges_planned: merges_planned,
      pass_counts: pass_counts,
      region_counts: region_counts,
      regression_flags: regression_flags,
      requests_completed: Number(budget_ledger.requests_completed || 0),
      total_entries: entries.length,
      total_spent_usd: Number(budget_ledger.total_spent_usd || 0),
      tranche_checkpoint_usd: Number(cfg.budget.tranche_checkpoint_usd || 10.0),
      tranche_index: tranche_idx,
      tranche_spend_ceiling_usd: Number(budget_ledger.tranche_spend_ceiling_usd || 10.0),
      verdict: verdict
    };
  },


  /**
   * Selects stratified random spot-check sites across the tranche's changelog-space and exports
   * read-only camera viewport panel JSONs at 3 Dataview zoom levels (Macro z5-6, Provincial z8-9, Local z11-12).
   *
   * @param {Object} arg0_options
   *
   * @returns {Object} `{ tranche_dir, report_path, audit_json_path, spotchecks }`
   */
  exportMultiZoomSpotChecks: function (arg0_options) {
    let options = (arg0_options) ? arg0_options : {};
    let cfg = JSON5.parse(fs.readFileSync(CONFIG_PATH, "utf8"));
    let audit = options.audit || this.inspectTrancheChangelog(options);
    let tranche_idx = audit.tranche_index;
    let diag_root = path.resolve(options.diagnostics_tranche_dir || cfg.paths.diagnostics_tranche_dir || "tests/diagnostics/jev_tranche_reports");
    let tranche_dir = path.join(diag_root, `tranche_${tranche_idx}`);
    fs.mkdirSync(tranche_dir, { recursive: true });

    let visu_dir = path.resolve(options.visu_dir || cfg.paths.visu_dir);
    let dv_meta_dir = path.resolve(options.dv_meta_dir || cfg.paths.dv_meta_dir);

    //Stratified random sample of up to 6 entries covering actionable decisions across changelog-space
    let entries = audit.entries || [];
    let actionable = entries.filter(function (e) {
      return Array.isArray(e.coords) && e.coords.length >= 2 &&
        e.action !== "keep_current" && e.action !== "distinct_keep_both" && e.action !== "confirm_accurate";
    });
    let pool = actionable.length > 0 ? actionable : entries.filter(function (e) {
      return Array.isArray(e.coords) && e.coords.length >= 2;
    });

    let rng = this.createSeededRng(tranche_idx * 1009 + pool.length);
    let by_bucket = new Map();
    for (let i = 0; i < pool.length; i++) {
      let bk = `${pool[i].pass || "p"}|${pool[i].action || "a"}`;
      if (!by_bucket.has(bk)) by_bucket.set(bk, []);
      by_bucket.get(bk).push(pool[i]);
    }

    let picked = [];
    let picked_keys = new Set();
    for (let arr of by_bucket.values()) {
      if (picked.length >= 6) break;
      let idx = Math.floor(rng() * arr.length);
      let ch = arr[idx];
      if (!picked_keys.has(ch.key)) {
        picked.push(ch);
        picked_keys.add(ch.key);
      }
    }
    while (picked.length < Math.min(6, pool.length)) {
      let ch = pool[Math.floor(rng() * pool.length)];
      if (!picked_keys.has(ch.key)) {
        picked.push(ch);
        picked_keys.add(ch.key);
      } else {
        break;
      }
    }

    //Build camera viewport boxes for Macro (z5-6), Provincial (z8-9), and Local (z11-12) levels
    let ZOOM_DEFS = [
      { dlat: 4.0, dlng: 6.0, id: "zoom_macro", label: "Macro (z5-6)" },
      { dlat: 1.0, dlng: 1.5, id: "zoom_provincial", label: "Provincial (z8-9)" },
      { dlat: 0.18, dlng: 0.25, id: "zoom_local", label: "Local (z11-12)" }
    ];

    let spot_specs = picked.map(function (e, idx) {
      let clat = Number(e.coords[0]);
      let clng = Number(e.coords[1]);
      let byr = Number.isFinite(Number(e.benchmark_year)) ? Number(e.benchmark_year) :
        (Array.isArray(e.era_span) && e.era_span.length > 0 ? Number(e.era_span[0]) : 1950);
      let slug = String(e.key || `site_${idx + 1}`).replace(/[^A-Za-z0-9_-]+/g, "_").slice(0, 42);
      return {
        benchmark_year: byr,
        center_lat: clat,
        center_lng: clng,
        changelog_entry: e,
        filename: `spotcheck_${tranche_idx}_${idx + 1}_${slug}_${byr}.png`,
        macro_bbox: [clng - 6.0, clng + 6.0, clat - 4.0, clat + 4.0],
        points_by_zoom: { zoom_local: [], zoom_macro: [], zoom_provincial: [] },
        slug: slug,
        spot_id: `sc_${tranche_idx}_${idx + 1}`,
        zooms: ZOOM_DEFS.map(function (z) {
          return {
            bbox: [clng - z.dlng, clng + z.dlng, clat - z.dlat, clat + z.dlat],
            id: z.id,
            label: z.label
          };
        })
      };
    });

    //Load city_metadata read-only to match exact Dataview runtime toponyms & capital stars
    let meta_map = new Map();
    if (fs.existsSync(dv_meta_dir)) {
      let mfiles = fs.readdirSync(dv_meta_dir).filter(function (f) { return f.endsWith(".json") && !f.includes("manifest"); }).sort();
      for (let mf of mfiles) {
        let arr = JSON.parse(fs.readFileSync(path.join(dv_meta_dir, mf), "utf8"));
        if (!Array.isArray(arr)) continue;
        for (let m of arr) {
          if (m && m.key && (!meta_map.has(m.key) || mf === "00_capitals.json")) meta_map.set(m.key, m);
        }
      }
    }

    //Stream Stadestér shards 1-by-1 (READ-ONLY) to populate live Dataview settlements inside spot-check camera viewports
    if (spot_specs.length > 0 && fs.existsSync(visu_dir)) {
      let { shard_files } = StadesterShardStreamUtils.getShardFilesFromManifest(visu_dir);
      for (let sf of shard_files) {
        let obj = JSON.parse(fs.readFileSync(path.join(visu_dir, sf.fn), "utf8"));
        let r_col = REGION_COLOURS[sf.proj_code] || "#f0b429";
        for (let [ck, c] of Object.entries(obj)) {
          if (!c || !Array.isArray(c.coords) || c.coords.length < 2) continue;
          let lat = Number(c.coords[0]);
          let lng = Number(c.coords[1]);
          if (!Number.isFinite(lat) || !Number.isFinite(lng)) continue;

          for (let sp of spot_specs) {
            let mb = sp.macro_bbox;
            if (lng < mb[0] || lng > mb[1] || lat < mb[2] || lat > mb[3]) continue;
            let pop = this.interpolateCityPopAtYear(c.population, sp.benchmark_year);
            if (!(pop > 0) && ck !== sp.changelog_entry.key) continue;
            let meta = meta_map.get(ck) || null;
            let disp_name = global.JevBatchBuilder.resolveToponymAtYear(c, meta, sp.benchmark_year);
            if (ck === sp.changelog_entry.key && sp.changelog_entry.after_name)
              disp_name = sp.changelog_entry.after_name;
            let is_cap = this.isCapitalAtYear(meta, sp.benchmark_year);
            if (ck === sp.changelog_entry.key && sp.changelog_entry.after_capital !== undefined)
              is_cap = Boolean(sp.changelog_entry.after_capital);

            let role = (ck === sp.changelog_entry.key) ? (sp.changelog_entry.action || "target") :
              (ck === sp.changelog_entry.partner_key ? "partner" : "context");

            let pt = {
              change_role: role,
              country: c.country || "",
              isCapital: is_cap,
              key: ck,
              lat: lat,
              lng: lng,
              name: disp_name,
              population: Math.round(pop || 100),
              region_colour: r_col
            };
            for (let z of sp.zooms) {
              if (lng >= z.bbox[0] && lng <= z.bbox[1] && lat >= z.bbox[2] && lat <= z.bbox[3]) {
                sp.points_by_zoom[z.id].push(pt);
              }
            }
          }
        }
        obj = null;
        if (typeof global.gc === "function") global.gc();
      }
    }

    //Cap Macro & Provincial context scatter points by top-population so plots render sharply in milliseconds
    for (let sp of spot_specs) {
      for (let zid of ["zoom_macro", "zoom_provincial", "zoom_local"]) {
        let arr = sp.points_by_zoom[zid];
        arr.sort(function (a, b) {
          let ap = (a.change_role !== "context" ? 1e12 : 0) + a.population;
          let bp = (b.change_role !== "context" ? 1e12 : 0) + b.population;
          return bp - ap;
        });
        let limit = zid === "zoom_macro" ? 450 : (zid === "zoom_provincial" ? 350 : 250);
        if (arr.length > limit) sp.points_by_zoom[zid] = arr.slice(0, limit);
      }
    }

    let specs_payload = {
      spotchecks: spot_specs,
      tranche_index: tranche_idx
    };
    let panel_specs_path = path.join(tranche_dir, "panel_specs.json");
    let audit_out = Object.assign({}, audit);
    delete audit_out.entries;
    audit_out.spotcheck_files = spot_specs.map(function (s) { return s.filename; });
    let audit_json_path = path.join(tranche_dir, "tranche_audit.json");

    fs.writeFileSync(panel_specs_path, JSON.stringify(specs_payload, null, 2), "utf8");
    fs.writeFileSync(audit_json_path, JSON.stringify(audit_out, null, 2), "utf8");

    //Write structured Orchestrator Report Markdown
    let md = [
      `# Jev Tranche ${tranche_idx} Orchestrator Report`,
      "",
      `- **Timestamp (GMT+0):** ${new Date().toISOString()}`,
      `- **Spend:** \$${audit_out.total_spent_usd.toFixed(4)} / \$${audit_out.budget_cap_usd.toFixed(2)} (Tranche ceiling: \$${audit_out.tranche_spend_ceiling_usd.toFixed(2)})`,
      `- **Requests / Batches:** ${audit_out.requests_completed} requests across ${audit_out.distinct_batches_in_tranche} batches`,
      `- **Cumulative Deletions:** ${audit_out.cumulative_deleted} / ${audit_out.hard_cap_deletions} max allowed (${audit_out.cumulative_deletion_pct.toFixed(4)}% of ${audit_out.baseline_n_start})`,
      `- **Verdict:** **${audit_out.verdict}**`,
      "",
      "## A) Visual Verifications & Random Multi-Zoom Spot Checks (Dataview Equivalent)",
      ""
    ];
    if (spot_specs.length === 0) {
      md.push("_No geolocated changelog entries in this tranche; see `tranche_" + tranche_idx + "_changelog_overview.png`._");
    } else {
      for (let sp of spot_specs) {
        let ce = sp.changelog_entry;
        md.push(`- **${sp.filename}** (\`${ce.key}\` @ year \`${sp.benchmark_year}\`, action=\`${ce.action}\`, before=\`${ce.before_name || "-"}\`, after=\`${ce.after_name || "-"}\`): Macro=\`${sp.points_by_zoom.zoom_macro.length}\`, Provincial=\`${sp.points_by_zoom.zoom_provincial.length}\`, Local=\`${sp.points_by_zoom.zoom_local.length}\` pts.`);
      }
    }
    md.push("", "## B) Changelog Inspection & Antipattern Audit", "");
    md.push(`- **Action breakdown:** \`${JSON.stringify(audit_out.action_counts)}\``);
    md.push(`- **Pass breakdown:** \`${JSON.stringify(audit_out.pass_counts)}\``);
    md.push(`- **Regression flags (${audit_out.regression_flags.length}):** ${audit_out.regression_flags.length === 0 ? "NONE (0 violations)" : audit_out.regression_flags.join("; ")}`);
    if (Array.isArray(audit_out.advisory_warnings) && audit_out.advisory_warnings.length > 0) {
      md.push(`- **Advisories (${audit_out.advisory_warnings.length}):** ${audit_out.advisory_warnings.join("; ")}`);
    }
    md.push("");
    let report_path = path.join(tranche_dir, "orchestrator_report.md");
    fs.writeFileSync(report_path, md.join("\n"), "utf8");

    return {
      audit: audit_out,
      audit_json_path: audit_json_path,
      panel_specs_path: panel_specs_path,
      report_path: report_path,
      spotchecks: spot_specs,
      tranche_dir: tranche_dir
    };
  },


  /**
   * Invokes the Python Matplotlib multi-zoom Dataview plotter for `arg0_tranche_dir`.
   *
   * @param {string} arg0_tranche_dir
   *
   * @returns {{ ok: boolean, stdout: string, stderr: string }}
   */
  renderVisualPlots: function (arg0_tranche_dir) {
    let py_cands = [
      "C:/Users/htmlp/AppData/Local/Programs/Python/Python310/python.exe",
      process.env.PYTHON_EXECUTABLE || "python"
    ];
    let py_exe = py_cands.find(function (p) { return p === "python" || fs.existsSync(p); }) || "python";
    let script = path.join(__dirname, "render_jev_tranche_spotchecks.py");
    let res = spawnSync(py_exe, [script, `--tranche-dir=${path.resolve(arg0_tranche_dir)}`], {
      encoding: "utf8",
      maxBuffer: 20 * 1024 * 1024
    });
    return {
      ok: res.status === 0,
      stderr: String(res.stderr || ""),
      stdout: String(res.stdout || "")
    };
  }
};

global.JevTrancheAuditor = JevTrancheAuditor;
module.exports = { JevTrancheAuditor, REGION_COLOURS };
