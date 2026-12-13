//TypeSafe Jev Harness Orchestrator for Stadestér 2.0 Duplicate, Toponymy & Capital Remediation
//Streams 1 shard at a time (~250 MB lightweight index), checkpoints every 250 batches, enforces cumulative
//1% max deletion cap against immutable step3_baseline.json, and validates post-merge MLA-9 .source integrity.

let fs = require("fs");
let JSON5 = require("json5");
let path = require("path");

require("./JevApiClient.js");
require("./JevBatchBuilder.js");
require("./JevRegressionGuard.js");
let {
  REGISTRY_PATH,
  StadesterShardStreamUtils
} = require("../stadester_shard_stream_utils.js");

let CONFIG_PATH = path.join(__dirname, "config/jev_harness_config.json5");

/**
 * Loads harness JSON5 configuration.
 * @returns {Object}
 */
function loadConfig () {
  return JSON5.parse(fs.readFileSync(CONFIG_PATH, "utf8"));
}

/**
 * Parses CLI flags cleanly without switch statements.
 * @param {Array<string>} arg0_argv
 * @returns {Object}
 */
function parseArgs (arg0_argv) {
  let args = Array.isArray(arg0_argv) ? arg0_argv : [];
  let opts = {
    apply: false,
    budget_usd: 200.0,
    concurrency: 16,
    max_batches: Infinity,
    mock: false,
    mode: "all",
    smoke_test: false
  };
  for (let i = 0; i < args.length; i++) {
    let tok = String(args[i] || "");
    if (tok === "--apply") opts.apply = true;
    else if (tok === "--mock") opts.mock = true;
    else if (tok === "--smoke-test") opts.smoke_test = true;
    else if (tok.startsWith("--mode=")) opts.mode = tok.slice(7).trim().toLowerCase();
    else if (tok.startsWith("--concurrency=")) opts.concurrency = Math.min(16, Math.max(1, Number(tok.slice(14)) || 16));
    else if (tok.startsWith("--budget-usd=")) opts.budget_usd = Math.min(200.0, Math.max(0.01, Number(tok.slice(13)) || 200.0));
    else if (tok.startsWith("--max-batches=")) opts.max_batches = Math.max(1, Number(tok.slice(14)) || Infinity);
  }
  return opts;
}

/**
 * Streams all `stadester_2.0` shards one by one to construct a compact lightweight index (~250 MB heap)
 * without keeping `population`, `area`, `density`, `radial_buffers`, or `centre_density` maps in RAM.
 *
 * @param {string} arg0_visu_dir
 *
 * @returns {{ records: Array<Object>, shard_files: Array<Object>, manifest: Object|null, sources_dict: Object }}
 */
function loadLightweightStadesterIndex (arg0_visu_dir) {
  let visu_dir = path.resolve(arg0_visu_dir);
  let { manifest, shard_files } = StadesterShardStreamUtils.getShardFilesFromManifest(visu_dir);
  let src_obj = global.StadesterSourceMap.readSourceMap(visu_dir) || { sources: {} };
  let sources_dict = src_obj.sources || {};
  let records = [];

  for (let i = 0; i < shard_files.length; i++) {
    let sf = shard_files[i];
    let obj = JSON.parse(fs.readFileSync(path.join(visu_dir, sf.fn), "utf8"));
    for (let [ck, c] of Object.entries(obj)) {
      if (!c || typeof c !== "object") continue;
      let pop_yrs = c.population ?
        Object.keys(c.population).map(Number).filter(function (y) { return Number.isFinite(y) && Number(c.population[y]) > 0; }).sort(function (a, b) { return a - b; }) :
        [];
      let sample_pops = {};
      if (pop_yrs.length > 0) {
        sample_pops[pop_yrs[0]] = c.population[pop_yrs[0]];
        sample_pops[pop_yrs[Math.floor(pop_yrs.length / 2)]] = c.population[pop_yrs[Math.floor(pop_yrs.length / 2)]];
        sample_pops[pop_yrs[pop_yrs.length - 1]] = c.population[pop_yrs[pop_yrs.length - 1]];
      }
      records.push({
        city: {
          active_years: pop_yrs,
          coords: Array.isArray(c.coords) ? c.coords : [],
          country: c.country || "",
          name: c.name || "",
          other_names: Array.isArray(c.other_names) ? c.other_names.slice(0, 8) : [],
          pop_span: pop_yrs.length > 0 ? [pop_yrs[0], pop_yrs[pop_yrs.length - 1]] : [],
          sample_pops: sample_pops
        },
        key: ck,
        proj_code: sf.proj_code,
        shard: sf.fn
      });
    }
    obj = null;
    if (typeof global.gc === "function") global.gc();
  }

  return { manifest: manifest, records: records, shard_files: shard_files, sources_dict: sources_dict };
}

/**
 * Loads Dataview `city_metadata` overlay records and fuses `state_capitals.json` timelines for Pass C auditing.
 *
 * @param {string} arg0_meta_dir
 * @param {string} [arg1_state_capitals_path]
 *
 * @returns {{ meta_map: Map<string, Object>, capitals: Array<Object> }}
 */
function loadCityMetadataAndCapitals (arg0_meta_dir, arg1_state_capitals_path) {
  let meta_dir = path.resolve(arg0_meta_dir);
  let state_cap_path = arg1_state_capitals_path ?
    path.resolve(arg1_state_capitals_path) :
    path.join(path.dirname(path.dirname(meta_dir)), "state_capitals.json");
  let meta_map = new Map();
  let cap_by_key = new Map();

  if (fs.existsSync(meta_dir)) {
    let files = fs.readdirSync(meta_dir).filter(function (f) { return f.endsWith(".json") && !f.includes("manifest"); }).sort();
    for (let i = 0; i < files.length; i++) {
      let arr = JSON.parse(fs.readFileSync(path.join(meta_dir, files[i]), "utf8"));
      if (!Array.isArray(arr)) continue;
      for (let x = 0; x < arr.length; x++) {
        let m = arr[x];
        if (!m || !m.key) continue;
        if (!meta_map.has(m.key) || files[i] === "00_capitals.json") meta_map.set(m.key, m);
        if (files[i] === "00_capitals.json" || (m.capital && Object.keys(m.capital).length > 0))
          cap_by_key.set(m.key, Object.assign({ state_timeline_refs: [] }, m));
      }
    }
  }

  if (fs.existsSync(state_cap_path)) {
    let sc = JSON.parse(fs.readFileSync(state_cap_path, "utf8"));
    for (let [sid, entry] of Object.entries(sc)) {
      if (!entry || entry.acapital || !Array.isArray(entry.timeline)) continue;
      for (let idx = 0; idx < entry.timeline.length; idx++) {
        let tl = entry.timeline[idx];
        if (!tl || !tl.key) continue;
        if (!cap_by_key.has(tl.key)) {
          let meta_rec = meta_map.get(tl.key) || {};
          cap_by_key.set(tl.key, {
            capital: {},
            coords: meta_rec.coords || tl.coords || [0, 0],
            country: meta_rec.country || "",
            historical_names: meta_rec.historical_names || [],
            key: tl.key,
            name: meta_rec.name || tl.city || tl.key,
            region_shard: meta_rec.region_shard || "",
            state_timeline_refs: []
          });
        }
        cap_by_key.get(tl.key).state_timeline_refs.push({
          idx: idx,
          sid: sid,
          start: tl.start,
          stop: tl.stop || null
        });
      }
    }
  }

  return { capitals: Array.from(cap_by_key.values()), meta_map: meta_map };
}

/**
 * Loads already-completed Jev batch results from a JSONL checkpoint file.
 * @param {string} arg0_ckpt_path
 * @returns {Map<string, Object>}
 */
function loadCheckpointMap (arg0_ckpt_path) {
  let out = new Map();
  if (!arg0_ckpt_path || !fs.existsSync(arg0_ckpt_path)) return out;
  let lines = fs.readFileSync(arg0_ckpt_path, "utf8").split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    let s = lines[i].trim();
    if (!s) continue;
    try {
      let obj = JSON.parse(s);
      if (obj && obj.batch_id) out.set(obj.batch_id, obj.resp);
    } catch (e) {}
  }
  return out;
}

/**
 * Executes an array of Jev batch requests using a bounded `concurrency` pool (max 16),
 * resuming from `arg3_ckpt_path` and appending durable JSONL checkpoints every 250 completed batches.
 *
 * @param {Object} arg0_client
 * @param {Array<Object>} arg1_batches
 * @param {number} arg2_concurrency
 * @param {string} [arg3_ckpt_path]
 *
 * @returns {Promise<Array<Object>>}
 */
async function executeBatchesParallel (arg0_client, arg1_batches, arg2_concurrency, arg3_ckpt_path) {
  let batches = arg1_batches;
  let ckpt_path = arg3_ckpt_path ? path.resolve(arg3_ckpt_path) : "";
  let client = arg0_client;
  let concurrency = Math.min(16, Math.max(1, Number(arg2_concurrency) || 16));
  let prior = loadCheckpointMap(ckpt_path);
  let results = new Array(batches.length);
  let pending_indices = [];
  let pending_lines = [];
  let cursor = 0;

  for (let i = 0; i < batches.length; i++) {
    let b = batches[i];
    if (prior.has(b.batch_id)) {
      results[i] = { batch_id: b.batch_id, resp: prior.get(b.batch_id) };
    } else {
      pending_indices.push(i);
    }
  }

  let flushCheckpoint = function () {
    if (!ckpt_path || pending_lines.length === 0) return;
    fs.mkdirSync(path.dirname(ckpt_path), { recursive: true });
    fs.appendFileSync(ckpt_path, pending_lines.join(""), "utf8");
    pending_lines = [];
  };

  async function worker () {
    while (cursor < pending_indices.length) {
      let b_idx = pending_indices[cursor++];
      let batch = batches[b_idx];
      let resp = await client.evaluate(batch.payload);
      results[b_idx] = { batch_id: batch.batch_id, resp: resp };
      if (ckpt_path) {
        pending_lines.push(JSON.stringify({ batch_id: batch.batch_id, resp: resp }) + "\n");
        if (pending_lines.length >= 250) flushCheckpoint();
      }
    }
  }

  let pool = [];
  for (let i = 0; i < Math.min(concurrency, pending_indices.length); i++) pool.push(worker());
  await Promise.all(pool);
  flushCheckpoint();
  client.saveLedger();
  return results;
}

/**
 * Merges `arg1_src` settlement cleanly into `arg0_dst` while enforcing MLA-9 `.source` integrity
 * and case-by-case Jev historical backfill decisions (`arg4_allow_earlier_backfill`).
 * Never overwrites `>= 1975` GHS-POP or existing survivor population years or Tier-1 wartime/shock years.
 *
 * @param {Object} arg0_dst
 * @param {Object} arg1_src
 * @param {Object} arg2_sources_dict
 * @param {Object} [arg3_registry]
 * @param {boolean} [arg4_allow_earlier_backfill=false]
 *
 * @returns {{ ok: boolean, invalid_target_citations: Array<Object>, filtered_source_citations: Array<Object> }}
 */
function mergeSettlementRecords (arg0_dst, arg1_src, arg2_sources_dict, arg3_registry, arg4_allow_earlier_backfill) {
  let allow_earlier_backfill = Boolean(arg4_allow_earlier_backfill);
  let dst = arg0_dst;
  let src = arg1_src;
  let cit_check = global.JevRegressionGuard.filterSafeCitationsForMerge(dst, src, arg2_sources_dict);
  let target_rejects = cit_check.rejected.filter(function (r) { return !r.from_source; });

  if (!dst.population) dst.population = {};
  let dst_yrs = Object.keys(dst.population).map(Number).filter(function (y) { return Number.isFinite(y) && Number(dst.population[y]) > 0; });
  let dst_min_yr = dst_yrs.length > 0 ? Math.min.apply(null, dst_yrs) : 9999;
  let dst_max_pop = 0;
  for (let y of dst_yrs) {
    let pv = Number(dst.population[String(y)]);
    if (pv > dst_max_pop) dst_max_pop = pv;
  }
  let has_shock_protect = Boolean(
    dst._war_displacement === true ||
    dst._tier2_ww_areal === true ||
    (Array.isArray(dst._shock_years) && dst._shock_years.length > 0) ||
    dst_max_pop >= 25000
  );

  for (let [yr, pop] of Object.entries(src.population || {})) {
    let yn = Number(yr);
    let pv = Number(pop);
    if (!Number.isFinite(yn) || !(pv > 0)) continue;
    //Never overwrite >= 1975 GHS-POP or existing survivor entries
    if (yn >= 1975) continue;
    if (dst.population[yr] !== undefined && dst.population[yr] !== null) continue;
    //Protect Tier-1 / Tier-2 WWI & WWII shock windows if survivor carries shock entries
    if (has_shock_protect && ((yn >= 1914 && yn <= 1921) || (yn >= 1937 && yn <= 1950))) continue;
    //Only carry over earlier (< dst_min_yr) census history when Jev explicitly authorised historical backfill
    if (yn < dst_min_yr && !allow_earlier_backfill) continue;
    dst.population[yr] = pv;
  }

  let aliases = [];
  if (Array.isArray(dst.other_names)) aliases.push.apply(aliases, dst.other_names);
  if (Array.isArray(src.other_names)) aliases.push.apply(aliases, src.other_names);
  if (src.name && src.name !== dst.name) aliases.push(src.name);
  let seen_low = new Set([String(dst.name || "").trim().toLowerCase()]);
  let clean_aliases = [];
  for (let i = 0; i < aliases.length; i++) {
    let a = String(aliases[i] || "").trim();
    let low = a.toLowerCase();
    if (!a || seen_low.has(low)) continue;
    seen_low.add(low);
    clean_aliases.push(a);
  }
  dst.other_names = clean_aliases;
  dst._granular_sources = cit_check.citations.slice();
  if (arg3_registry && global.StadesterSourceMap) {
    let expanded = global.StadesterSourceMap.expandCitationTokens(cit_check.citations, dst, arg3_registry);
    dst._granular_sources = expanded;
  }

  return {
    filtered_source_citations: cit_check.rejected.filter(function (r) { return r.from_source; }),
    invalid_target_citations: target_rejects,
    ok: target_rejects.length === 0 && cit_check.citations.length > 0
  };
}

/**
 * Reads persistent Step 3 baseline count (`N_start`) and cumulative deletion counter.
 * @param {string} arg0_ledger_dir
 * @param {number} arg1_fallback_count
 * @returns {{ n_start: number, cumulative_deleted: number, ledger_file: string }}
 */
function loadPersistentDeletionState (arg0_ledger_dir, arg1_fallback_count) {
  let baseline_file = path.join(arg0_ledger_dir, "step3_baseline.json");
  let del_file = path.join(arg0_ledger_dir, "deletion_ledger.json");
  let n_start = arg1_fallback_count;
  if (fs.existsSync(baseline_file)) {
    try {
      let bp = JSON.parse(fs.readFileSync(baseline_file, "utf8"));
      if (Number(bp.n_start) > 0) n_start = Number(bp.n_start);
      else if (Number(bp.total_entries) > 0) n_start = Number(bp.total_entries);
    } catch (e) {}
  }
  let cumulative_deleted = 0;
  if (fs.existsSync(del_file)) {
    try {
      let dp = JSON.parse(fs.readFileSync(del_file, "utf8"));
      cumulative_deleted = Math.max(0, Number(dp.cumulative_deleted) || 0);
    } catch (e) {}
  }
  return { cumulative_deleted: cumulative_deleted, ledger_file: del_file, n_start: n_start };
}

/**
 * Commits verified Pass A duplicate merges in streaming 2-pass fashion across TRANS, STAD5, and DV.
 *
 * @param {Array<Object>} arg0_merges
 * @param {Object} arg1_cfg
 * @param {Object} arg2_guard
 * @param {string} arg3_del_ledger_file
 */
function commitDuplicateMergesStreaming (arg0_merges, arg1_cfg, arg2_guard, arg3_del_ledger_file) {
  let cfg = arg1_cfg;
  let guard = arg2_guard;
  let planned = arg0_merges;
  let visu_dir = path.resolve(cfg.paths.visu_dir);
  let trans_dir = path.resolve(cfg.paths.transform_dir);
  let dv_dir = path.resolve(cfg.paths.dv_dir);

  let { manifest: cur_man, shard_files } = StadesterShardStreamUtils.getShardFilesFromManifest(visu_dir);
  let cur_src_map = global.StadesterSourceMap.readSourceMap(visu_dir) || { sources: {} };
  let cur_old_dict = cur_src_map.sources || {};
  let registry = JSON5.parse(fs.readFileSync(REGISTRY_PATH, "utf8"));

  let drop_set = new Set();
  let merges_by_keep = new Map();
  let needed_drops = new Set();

  for (let m of planned) {
    if (drop_set.has(m.keep.key) || drop_set.has(m.drop.key)) continue;
    drop_set.add(m.drop.key);
    needed_drops.add(m.drop.key);
    if (!merges_by_keep.has(m.keep.key)) merges_by_keep.set(m.keep.key, []);
    merges_by_keep.get(m.keep.key).push({
      allow_earlier_backfill: Boolean(m.allow_earlier_backfill),
      drop_key: m.drop.key
    });
  }

  guard.validateBatchPreCommit({
    batch_deletions: drop_set.size,
    erroneous_merges: [],
    stage: "pass_a_duplicates_preflight"
  });

  //Preload donor records only (~few thousand at most)
  let donor_records = new Map();
  for (let sf of shard_files) {
    let obj = JSON.parse(fs.readFileSync(path.join(visu_dir, sf.fn), "utf8"));
    for (let ck of Object.keys(obj)) {
      if (needed_drops.has(ck) && obj[ck] && typeof obj[ck] === "object") donor_records.set(ck, obj[ck]);
    }
    obj = null;
    if (typeof global.gc === "function") global.gc();
  }

  let buf_years = StadesterShardStreamUtils.getBufferYears();
  let dens_lists = StadesterShardStreamUtils.initDensityLists(buf_years);
  let dirty_keys_by_shard = new Map();
  let cit_to_tmp_id = new Map();
  let tmp_id_to_cit = new Map();
  let tmp_seq = 0;
  let unique_cits_set = new Set();
  let actual_deleted = 0;
  let erroneous_merges = [];

  let assignTmpCitIds = function (arg0_cits) {
    let out = [];
    for (let c of arg0_cits) {
      if (!c) continue;
      unique_cits_set.add(c);
      if (!cit_to_tmp_id.has(c)) {
        tmp_seq++;
        let ts = String(tmp_seq);
        cit_to_tmp_id.set(c, ts);
        tmp_id_to_cit.set(ts, c);
      }
      out.push(cit_to_tmp_id.get(c));
    }
    return out.join(";");
  };

  for (let sf of shard_files) {
    let obj = JSON.parse(fs.readFileSync(path.join(visu_dir, sf.fn), "utf8"));
    let dirty_set = new Set();

    for (let ck of Object.keys(obj)) {
      if (drop_set.has(ck)) {
        delete obj[ck];
        actual_deleted++;
      }
    }

    for (let ck of Object.keys(obj)) {
      let city = obj[ck];
      if (!city || typeof city !== "object") continue;

      let drops_for_keep = merges_by_keep.get(ck);
      if (drops_for_keep && drops_for_keep.length > 0) {
        for (let m_entry of drops_for_keep) {
          let src_city = donor_records.get(m_entry.drop_key);
          if (!src_city) continue;
          let m_res = mergeSettlementRecords(city, src_city, cur_old_dict, registry, m_entry.allow_earlier_backfill);
          if (!m_res.ok) {
            erroneous_merges.push({ drop: m_entry.drop_key, invalid_target_citations: m_res.invalid_target_citations, keep: ck });
          }
          dirty_set.add(ck);
        }
      }

      let resolved = StadesterShardStreamUtils.resolveCleanCitations(city, sf.proj_code, cur_old_dict, registry, []);
      city.source = assignTmpCitIds(resolved);
      if (city.sources !== undefined) delete city.sources;
      if (city._granular_sources !== undefined) delete city._granular_sources;
      StadesterShardStreamUtils.recordCityDensities(city, buf_years, dens_lists);
    }

    dirty_keys_by_shard.set(sf.fn, dirty_set);
    let entries = Object.entries(obj);
    obj = null;
    StadesterShardStreamUtils.streamWriteSingleShardAtomic(path.join(trans_dir, sf.fn), entries);
    entries = null;
    if (typeof global.gc === "function") global.gc();
  }

  guard.validateBatchPreCommit({
    batch_deletions: actual_deleted,
    erroneous_merges: erroneous_merges,
    stage: "pass_a_duplicates_commit"
  });

  let mirror_res = StadesterShardStreamUtils.runPass2DensityAndSourceMirror({
    buf_years: buf_years,
    cur_man: cur_man,
    dens_lists: dens_lists,
    dirty_keys_by_shard: dirty_keys_by_shard,
    dv_dir: dv_dir,
    shard_files: shard_files,
    stad5_dir: visu_dir,
    tmp_id_to_cit: tmp_id_to_cit,
    trans_dir: trans_dir,
    unique_cits_set: unique_cits_set
  });

  guard.recordCommittedDeletions(actual_deleted);
  StadesterShardStreamUtils.atomicWriteSync(arg3_del_ledger_file, JSON.stringify({
    baseline_n_start: guard.baseline_count,
    cumulative_deleted: guard.cumulative_deleted,
    last_stage: "pass_a_duplicates",
    last_updated_gmt0: new Date().toISOString()
  }, null, 2));

  console.log(`[JevHarness] Pass A committed ${actual_deleted} deletions/merges (total_entries=${mirror_res.total_entries}, cumulative_deleted=${guard.cumulative_deleted}/${Math.floor(guard.baseline_count * 0.01)}).`);
}

async function main () {
  let cfg = loadConfig();
  let opts = parseArgs(process.argv.slice(2));
  let ledger_dir = path.resolve(cfg.paths.ledger_dir);
  if (!fs.existsSync(ledger_dir)) fs.mkdirSync(ledger_dir, { recursive: true });

  let client = new global.JevApiClient({
    budget_cap_usd: Math.min(cfg.budget.hard_cap_usd, opts.budget_usd),
    chars_per_token_estimate: cfg.budget.chars_per_token_estimate,
    endpoint: cfg.api.endpoint,
    ledger_path: path.join(ledger_dir, "budget_ledger.json"),
    max_input_tokens_per_sec: cfg.rate_limits.max_input_tokens_per_second,
    max_retries: cfg.api.max_retries,
    max_rps: cfg.rate_limits.max_requests_per_second,
    mock: opts.mock,
    model: cfg.api.model,
    price_per_million_input_tokens: cfg.budget.price_per_million_input_tokens_usd,
    request_timeout_ms: cfg.api.request_timeout_ms,
    soft_stop_usd: Math.min(cfg.budget.soft_stop_usd, opts.budget_usd)
  });

  if (opts.smoke_test) {
    let smoke = await client.runSmokeTest();
    console.log("[JevHarness] Smoke test:", JSON.stringify(smoke));
    return;
  }

  let { records } = loadLightweightStadesterIndex(cfg.paths.visu_dir);
  let { meta_map, capitals } = loadCityMetadataAndCapitals(cfg.paths.dv_meta_dir);
  let benchmark_years = global.JevBatchBuilder.loadBenchmarkYears(cfg.paths.nwm_defines);
  let del_state = loadPersistentDeletionState(ledger_dir, records.length);

  let guard = new global.JevRegressionGuard({
    baseline_count: del_state.n_start,
    cumulative_deleted: del_state.cumulative_deleted,
    log_path: path.join(ledger_dir, "behavioural_regression_log.jsonl"),
    max_deletion_ratio: cfg.constraints.max_deletion_ratio
  });

  console.log(`[JevHarness] Streaming index loaded: ${records.length} settlements (baseline N_start=${del_state.n_start}, cumDel=${del_state.cumulative_deleted}), ${capitals.length} capitals, ${benchmark_years.length} benchmark years.`);

  let summary = {
    baseline_count: del_state.n_start,
    benchmark_years_count: benchmark_years.length,
    capitals: null,
    duplicates: null,
    spent_usd: 0,
    toponyms: null
  };

  //Pass A: Duplicates
  if (opts.mode === "all" || opts.mode === "duplicates") {
    let report_pairs = [];
    let rep_p = path.resolve("tests/alignment/proximity_duplicates_report.json");
    if (fs.existsSync(rep_p)) {
      try {
        let rep = JSON.parse(fs.readFileSync(rep_p, "utf8"));
        for (let k of ["exact_close_samples", "near_match_samples", "parent_exonym_hijack_samples", "qualifier_dup_samples", "misgeocoded_clone_samples", "suffix2_clone_samples"]) {
          if (Array.isArray(rep[k])) report_pairs.push.apply(report_pairs, rep[k]);
        }
      } catch (e) {}
    }

    let dup_batches = global.JevBatchBuilder.buildDuplicateProximityBatches(records, {
      pairs_per_batch: 12,
      protected_pairs: new Set(cfg.protected_pairs || []),
      report_pair_strings: report_pairs
    });
    if (dup_batches.length > opts.max_batches) dup_batches = dup_batches.slice(0, opts.max_batches);
    console.log(`[JevHarness] Pass A (Duplicates): ${dup_batches.length} proximity batches.`);
    let dup_res = await executeBatchesParallel(client, dup_batches, opts.concurrency, path.join(ledger_dir, "pass_a_checkpoint.jsonl"));

    let planned_merges = [];
    let escalated = [];
    for (let i = 0; i < dup_batches.length; i++) {
      let b = dup_batches[i];
      let ans = (dup_res[i].resp && (dup_res[i].resp.answers || dup_res[i].resp.results)) || {};
      for (let p_i = 0; p_i < b.pairs.length; p_i++) {
        let pid = `p${p_i}`;
        let same_p = Number(ans[`same_${pid}`]?.noul ?? ans[`same_${pid}`]?.probability ?? 0);
        let choice = String(ans[`act_${pid}`]?.choice || "distinct_keep_both");
        let conf = Number(ans[`conf_${pid}`]?.score ?? 0);
        let backfill_p = Number(ans[`backfill_${pid}`]?.noul ?? ans[`backfill_${pid}`]?.probability ?? 0.5);
        let pair = b.pairs[p_i];

        if (same_p >= 0.85 && (choice === "merge_keep_a" || choice === "merge_keep_b") && conf >= 2.5) {
          planned_merges.push({
            allow_earlier_backfill: backfill_p >= 0.5,
            choice: choice,
            confidence: conf,
            dist_km: pair.dist_km,
            drop: choice === "merge_keep_a" ? pair.b : pair.a,
            keep: choice === "merge_keep_a" ? pair.a : pair.b,
            same_prob: same_p
          });
        } else if (choice === "uncertain_escalate" || (same_p >= 0.45 && same_p < 0.85)) {
          escalated.push({ a: pair.a.key, b: pair.b.key, choice: choice, dist_km: pair.dist_km, same_prob: same_p });
        }
      }
    }

    fs.writeFileSync(path.join(ledger_dir, "pass_a_merges_queue.json"), JSON.stringify({
      escalated: escalated,
      escalated_count: escalated.length,
      merges: planned_merges.map(function (m) {
        return {
          allow_earlier_backfill: m.allow_earlier_backfill,
          dist_km: m.dist_km,
          drop: m.drop.key,
          keep: m.keep.key,
          same_prob: m.same_prob
        };
      }),
      planned_count: planned_merges.length
    }, null, 2), "utf8");

    if (opts.apply && planned_merges.length > 0) {
      commitDuplicateMergesStreaming(planned_merges, cfg, guard, del_state.ledger_file);
    }

    summary.duplicates = { batches: dup_batches.length, escalated: escalated.length, planned_merges: planned_merges.length };
  }

  //Pass B: 219 Benchmark-Year Toponyms
  if (opts.mode === "all" || opts.mode === "toponyms") {
    let topo_batches = global.JevBatchBuilder.buildToponymyBenchmarkBatches(records, meta_map, benchmark_years, {
      items_per_batch: 25
    });
    if (topo_batches.length > opts.max_batches) topo_batches = topo_batches.slice(0, opts.max_batches);
    console.log(`[JevHarness] Pass B (219-Year Toponyms): ${topo_batches.length} batches.`);
    let topo_res = await executeBatchesParallel(client, topo_batches, opts.concurrency, path.join(ledger_dir, "pass_b_checkpoint.jsonl"));

    let llm_research_queue = [];
    for (let i = 0; i < topo_batches.length; i++) {
      let b = topo_batches[i];
      let ans = (topo_res[i].resp && (topo_res[i].resp.answers || topo_res[i].resp.results)) || {};
      for (let x = 0; x < b.items.length; x++) {
        let tid = `t${x}`;
        let valid_p = Number(ans[`valid_${tid}`]?.noul ?? ans[`valid_${tid}`]?.probability ?? 1);
        let choice = String(ans[`act_${tid}`]?.choice || "keep_current");
        if (valid_p < 0.7 || choice === "needs_llm_research") {
          llm_research_queue.push({
            benchmark_years: b.items[x].benchmark_years,
            coords: b.items[x].coords,
            country: b.items[x].country,
            displayed_name: b.items[x].displayed_name,
            era_span: b.items[x].era_span,
            key: b.items[x].key,
            shard: b.items[x].shard,
            valid_prob: valid_p
          });
        }
      }
    }

    fs.writeFileSync(path.join(ledger_dir, "pass_b_toponymy_research_queue.json"), JSON.stringify({
      flagged_count: llm_research_queue.length,
      items: llm_research_queue
    }, null, 2), "utf8");
    summary.toponyms = { batches: topo_batches.length, flagged_for_remediation: llm_research_queue.length };
  }

  //Pass C: Capitals across all 219 benchmark years
  if (opts.mode === "all" || opts.mode === "capitals") {
    let cap_batches = global.JevBatchBuilder.buildCapitalAuditBatches(capitals, benchmark_years, {
      items_per_batch: 15
    });
    if (cap_batches.length > opts.max_batches) cap_batches = cap_batches.slice(0, opts.max_batches);
    console.log(`[JevHarness] Pass C (Capitals): ${cap_batches.length} batches.`);
    let cap_res = await executeBatchesParallel(client, cap_batches, opts.concurrency, path.join(ledger_dir, "pass_c_checkpoint.jsonl"));

    let cap_queue = [];
    for (let i = 0; i < cap_batches.length; i++) {
      let b = cap_batches[i];
      let ans = (cap_res[i].resp && (cap_res[i].resp.answers || cap_res[i].resp.results)) || {};
      for (let x = 0; x < b.capitals.length; x++) {
        let cid = `c${x}`;
        let ok_p = Number(ans[`cap_ok_${cid}`]?.noul ?? ans[`cap_ok_${cid}`]?.probability ?? 1);
        let choice = String(ans[`cap_act_${cid}`]?.choice || "confirm_accurate");
        if (ok_p < 0.7 || choice !== "confirm_accurate") {
          cap_queue.push({
            capital_transitions: b.capitals[x].capital || {},
            choice: choice,
            country: b.capitals[x].country,
            key: b.capitals[x].key,
            name: b.capitals[x].name,
            ok_prob: ok_p,
            state_timeline_refs: b.capitals[x].state_timeline_refs || []
          });
        }
      }
    }

    fs.writeFileSync(path.join(ledger_dir, "pass_c_capitals_queue.json"), JSON.stringify({
      flagged_count: cap_queue.length,
      items: cap_queue
    }, null, 2), "utf8");
    summary.capitals = { batches: cap_batches.length, flagged_for_remediation: cap_queue.length };
  }

  summary.spent_usd = Number(client.ledger.total_spent_usd.toFixed(6));
  fs.writeFileSync(path.join(ledger_dir, "jev_run_summary.json"), JSON.stringify(summary, null, 2), "utf8");
  console.log("[JevHarness] Completed summary:", JSON.stringify(summary));
}

if (require.main === module) {
  main().catch(function (err) {
    let exit_code = (err && err.exit_code) ? err.exit_code : 1;
    console.error("[JevHarness] Fatal error:", err && err.message ? err.message : err);
    process.exit(exit_code);
  });
}

module.exports = {
  loadCityMetadataAndCapitals,
  loadLightweightStadesterIndex,
  loadPersistentDeletionState,
  mergeSettlementRecords
};
