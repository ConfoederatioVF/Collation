//TypeSafe Jev Harness Orchestrator for Stadestér 2.0 Duplicate, Toponymy & Capital Remediation
//Streams 1 shard at a time (~250 MB lightweight index), checkpoints every 250 batches, enforces cumulative
//1% max deletion cap against immutable step3_baseline.json, and validates post-merge MLA-9 .source integrity.

let crypto = require("crypto");
let fs = require("fs");
let JSON5 = require("json5");
let path = require("path");

let ARCH_WRAPPER_RE = /\b(hinterland|place near|cova |cave |site \d+|shelter|mound group|barrows)\b/i;
let NON_LATIN_NAME_RE = /[\u0370-\u03FF\u0400-\u052F\u0600-\u06FF\u0900-\u0DFF\u0E00-\u10FF\u3040-\u30FF\u4E00-\u9FFF\uAC00-\uD7AF]/;
let CLONE_TAG_RE = /(?:_\d+$|\(\d+\.\d+,\s*-?\d+\.\d+\)|Iron Age Hillfort|Eneolithic Hillfort|Mediaeval Hillfort|Classical Polis|Stone Age Hillfort)/i;

require("./JevApiClient.js");
require("./JevBatchBuilder.js");
require("./JevRegressionGuard.js");
require("./JevTrancheAuditor.js");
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
    advance_tranche: false,
    apply: false,
    audit_tranche: 0,
    budget_usd: 200.0,
    concurrency: 16,
    fresh_checkpoint: false,
    max_batches: Infinity,
    mock: false,
    mode: "all",
    only_keys_file: "",
    out_subdir: "",
    skip_report: false,
    smoke_test: false,
    tranche_usd: null
  };
  for (let i = 0; i < args.length; i++) {
    let tok = String(args[i] || "");
    if (tok === "--apply") opts.apply = true;
    else if (tok === "--mock") opts.mock = true;
    else if (tok === "--smoke-test") opts.smoke_test = true;
    else if (tok === "--advance-tranche") opts.advance_tranche = true;
    else if (tok === "--fresh-checkpoint") opts.fresh_checkpoint = true;
    else if (tok === "--skip-report") opts.skip_report = true;
    else if (tok.startsWith("--audit-tranche=")) opts.audit_tranche = Math.max(1, Number(tok.slice(16)) || 1);
    else if (tok.startsWith("--tranche-usd=")) opts.tranche_usd = Math.max(0.000001, Number(tok.slice(14)) || 10.0);
    else if (tok.startsWith("--mode=")) opts.mode = tok.slice(7).trim().toLowerCase();
    else if (tok.startsWith("--only-keys-file=")) opts.only_keys_file = tok.slice(17).trim();
    else if (tok.startsWith("--out-subdir=")) opts.out_subdir = tok.slice(13).trim();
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
          other_names: Array.isArray(c.other_names) ? c.other_names.slice(0, 16) : [],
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
        if (!meta_map.has(m.key) || files[i] === "00_capitals.json") {
          m._meta_file = files[i];
          meta_map.set(m.key, m);
        }
        if (m.capital && Object.keys(m.capital).length > 0)
          cap_by_key.set(m.key, Object.assign({ state_timeline_refs: [] }, m));
      }
    }
  }

  if (fs.existsSync(state_cap_path)) {
    let sc = JSON.parse(fs.readFileSync(state_cap_path, "utf8"));
    let states_path = path.join(path.dirname(path.dirname(path.dirname(meta_dir))), "atlas", "temp", "states.json");
    let state_name_by_id = new Map();
    if (fs.existsSync(states_path)) {
      let s_raw = JSON.parse(fs.readFileSync(states_path, "utf8"));
      let s_list = Array.isArray(s_raw) ? s_raw : Object.values(s_raw);
      for (let s_idx = 0; s_idx < s_list.length; s_idx++) {
        let st = s_list[s_idx];
        if (st && st.state_id !== undefined) state_name_by_id.set(String(st.state_id), String(st.name || ""));
      }
    }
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
          city: String(tl.city || ""),
          idx: idx,
          polity: state_name_by_id.get(String(sid)) || "",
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
  let checkpoint_err = null;
  let stop_flag = false;
  let cursor = 0;

  for (let i = 0; i < batches.length; i++) {
    let b = batches[i];
    if (prior.has(b.batch_id)) {
      results[i] = { batch_id: b.batch_id, from_checkpoint: true, resp: prior.get(b.batch_id) };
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
    while (!stop_flag && cursor < pending_indices.length) {
      let b_idx = pending_indices[cursor++];
      let batch = batches[b_idx];
      try {
        let resp = await client.evaluate(batch.payload);
        results[b_idx] = { batch_id: batch.batch_id, from_checkpoint: false, resp: resp };
        if (ckpt_path) {
          pending_lines.push(JSON.stringify({ batch_id: batch.batch_id, resp: resp }) + "\n");
          if (pending_lines.length >= 250) flushCheckpoint();
        }
      } catch (err) {
        if (err && (err.code === "TRANCHE_CHECKPOINT_REACHED" || err.exit_code === 43)) {
          stop_flag = true;
          if (!checkpoint_err) checkpoint_err = err;
          return;
        }
        throw err;
      }
    }
  }

  let pool = [];
  for (let i = 0; i < Math.min(concurrency, pending_indices.length); i++) pool.push(worker());
  await Promise.all(pool);
  flushCheckpoint();
  client.saveLedger();
  return {
    checkpoint_err: checkpoint_err,
    results: results,
    tranche_interrupted: Boolean(checkpoint_err)
  };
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
  let dst_has_ghspop = dst_yrs.some(function (y) { return y >= 1975; });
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
    //Never overwrite >= 1975 GHS-POP or existing survivor entries; only copy >= 1975 if survivor lacks any GHS-POP
    if (yn >= 1975 && dst_has_ghspop) continue;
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
 * Resolves transitive merge chains (`A -> B`, `B -> C`) via Union-Find and picks one canonical
 * surviving root per connected component based on capital status, GHS-POP presence, script cleanliness,
 * clone tags, Jev votes, and timeline richness.
 *
 * @param {Array<Object>} arg0_merges
 * @param {Map<string, Object>} arg1_rec_by_key
 * @param {Set<string>} arg2_cap_key_set
 *
 * @returns {{ resolved_merges: Array<Object>, key_remaps: Object, drop_count: number }}
 */
function resolveUnionFindMergePlan (arg0_merges, arg1_rec_by_key, arg2_cap_key_set) {
  let planned = Array.isArray(arg0_merges) ? arg0_merges : [];
  let rec_by_key = arg1_rec_by_key instanceof Map ? arg1_rec_by_key : new Map();
  let cap_set = arg2_cap_key_set instanceof Set ? arg2_cap_key_set : new Set();

  let parent = new Map();
  let nodes = new Set();
  let jev_keep_votes = new Map();
  let edge_info_by_pair = new Map();

  let find = function (arg0_x) {
    let cur = arg0_x;
    while (parent.get(cur) !== cur) {
      let p = parent.get(cur);
      parent.set(cur, parent.get(p));
      cur = parent.get(cur);
    }
    return cur;
  };

  for (let m of planned) {
    if (!m || !m.keep || !m.drop || m.keep.key === m.drop.key) continue;
    let kk = m.keep.key;
    let dk = m.drop.key;
    nodes.add(kk);
    nodes.add(dk);
    if (!parent.has(kk)) parent.set(kk, kk);
    if (!parent.has(dk)) parent.set(dk, dk);
    jev_keep_votes.set(kk, (jev_keep_votes.get(kk) || 0) + 1);
    let sig = kk < dk ? `${kk}|${dk}` : `${dk}|${kk}`;
    edge_info_by_pair.set(sig, m);
  }

  for (let m of planned) {
    if (!m || !m.keep || !m.drop || m.keep.key === m.drop.key) continue;
    let rk = find(m.keep.key);
    let rd = find(m.drop.key);
    if (rk !== rd) parent.set(rd, rk);
  }

  let comps = new Map();
  for (let k of nodes) {
    let r = find(k);
    if (!comps.has(r)) comps.set(r, []);
    comps.get(r).push(k);
  }

  let scoreKey = function (arg0_k) {
    let k = arg0_k;
    let rec = rec_by_key.get(k);
    let c = (rec && rec.city) ? rec.city : {};
    let nm = String(c.name || k);
    let is_cap = cap_set.has(k) ? 1 : 0;
    let has_ghspop = (Array.isArray(c.pop_span) && c.pop_span.length >= 2 && Number(c.pop_span[1]) >= 1975) ? 1 : 0;
    let is_clean_latin = (!NON_LATIN_NAME_RE.test(nm) && !/&(?:apos|amp|quot|lt|gt);/i.test(nm)) ? 1 : 0;
    let is_not_clone_tag = (!CLONE_TAG_RE.test(k)) ? 1 : 0;
    let votes = jev_keep_votes.get(k) || 0;
    let yrs_len = Array.isArray(c.active_years) ? Math.min(c.active_years.length, 200) : 0;
    return is_cap*100000 + has_ghspop*10000 + is_clean_latin*5000 + is_not_clone_tag*2000 + votes*100 + yrs_len;
  };

  let resolved_merges = [];
  let key_remaps = {};
  for (let comp of comps.values()) {
    if (comp.length < 2) continue;
    let scored = comp.map(function (k) { return { key: k, score: scoreKey(k) }; });
    scored.sort(function (a, b) {
      return (b.score !== a.score) ? (b.score - a.score) : a.key.localeCompare(b.key);
    });
    let root_key = scored[0].key;
    let root_rec = rec_by_key.get(root_key) || { city: { country: "", name: root_key }, key: root_key, shard: "" };
    let comp_edges = [];
    for (let m of planned) {
      if (comp.includes(m.keep.key) && comp.includes(m.drop.key)) comp_edges.push(m);
    }

    for (let s_i = 1; s_i < scored.length; s_i++) {
      let drop_key = scored[s_i].key;
      let drop_rec = rec_by_key.get(drop_key) || { city: { country: "", name: drop_key }, key: drop_key, shard: "" };
      let incident = comp_edges.filter(function (e) { return e.keep.key === drop_key || e.drop.key === drop_key; });
      let ref_edge = incident[0] || comp_edges[0];
      let allow_bf = incident.some(function (e) { return Boolean(e.allow_earlier_backfill); });
      key_remaps[drop_key] = root_key;
      resolved_merges.push({
        allow_earlier_backfill: allow_bf,
        batch_id: ref_edge ? ref_edge.batch_id : "uf_resolved",
        choice: "uf_canonical_merge",
        confidence: ref_edge ? ref_edge.confidence : 3,
        dist_km: ref_edge ? ref_edge.dist_km : 0,
        drop: drop_rec,
        keep: root_rec,
        same_prob: ref_edge ? ref_edge.same_prob : 0.9
      });
    }
  }

  return {
    drop_count: resolved_merges.length,
    key_remaps: key_remaps,
    resolved_merges: resolved_merges
  };
}

/**
 * Synchronises `city_metadata/*.json` and `city_metadata_manifest.json` after Pass A merges.
 *
 * @param {string} arg0_dv_meta_dir
 * @param {Set<string>} arg1_drop_set
 * @param {Object} arg2_key_remaps
 * @param {Map<string, Array<Object>>} arg3_donor_hist_by_root
 * @param {Set<string>} arg4_cap_key_set
 */
function syncCityMetadataAfterMerges (arg0_dv_meta_dir, arg1_drop_set, arg2_key_remaps, arg3_donor_hist_by_root, arg4_cap_key_set) {
  let meta_dir = path.resolve(arg0_dv_meta_dir);
  if (!fs.existsSync(meta_dir)) return { meta_files_updated: 0, meta_removed: 0 };
  let drop_set = arg1_drop_set;
  let cap_set = arg4_cap_key_set instanceof Set ? arg4_cap_key_set : new Set();
  let donor_hist_by_root = arg3_donor_hist_by_root instanceof Map ? arg3_donor_hist_by_root : new Map();

  let meta_files = fs.readdirSync(meta_dir).filter(function (f) { return f.endsWith(".json") && !f.includes("manifest"); }).sort();
  let man_path = path.join(meta_dir, "city_metadata_manifest.json");
  let man = fs.existsSync(man_path) ? JSON.parse(fs.readFileSync(man_path, "utf8")) : { dataset: "stadester_2.0", schema_version: "2.0", shards: [] };
  let meta_files_updated = 0;
  let meta_removed = 0;
  let shard_counts = new Map();
  let shard_hashes = new Map();

  for (let mf of meta_files) {
    let mp = path.join(meta_dir, mf);
    let raw_str = fs.readFileSync(mp, "utf8");
    let arr = JSON.parse(raw_str);
    if (!Array.isArray(arr)) continue;
    let changed = false;
    let out_arr = [];

    for (let m of arr) {
      if (!m || !m.key) { out_arr.push(m); continue; }
      if (drop_set.has(m.key) && !cap_set.has(m.key)) {
        meta_removed++;
        changed = true;
        continue;
      }
      let extra_hn = donor_hist_by_root.get(m.key);
      if (extra_hn && extra_hn.length > 0 && (!Array.isArray(m.historical_names) || m.historical_names.length === 0)) {
        m.historical_names = extra_hn;
        changed = true;
      }
      out_arr.push(m);
    }

    let final_str = raw_str;
    if (changed) {
      final_str = JSON.stringify(out_arr, null, 2);
      StadesterShardStreamUtils.atomicWriteSync(mp, final_str);
      meta_files_updated++;
    }
    shard_counts.set(mf, out_arr.length);
    shard_hashes.set(mf, crypto.createHash("sha256").update(final_str).digest("hex"));
  }

  let sum_all = 0;
  if (Array.isArray(man.shards)) {
    for (let s of man.shards) {
      if (shard_counts.has(s.file)) {
        s.count = shard_counts.get(s.file);
        s.sha256 = shard_hashes.get(s.file);
      }
      sum_all += Number(s.count || 0);
    }
  }
  let now_iso = new Date().toISOString();
  man.generated_at_gmt0 = now_iso;
  man.updated_at_gmt0 = now_iso;
  man.total_entries = sum_all;
  man.total_records = sum_all;
  StadesterShardStreamUtils.atomicWriteSync(man_path, JSON.stringify(man, null, 2));

  return { meta_files_updated: meta_files_updated, meta_removed: meta_removed, total_records: sum_all };
}

/**
 * Commits verified Pass A duplicate merges in streaming 2-pass fashion across TRANS, STAD5, and DV.
 *
 * @param {Array<Object>} arg0_merges
 * @param {Object} arg1_cfg
 * @param {Object} arg2_guard
 * @param {string} arg3_del_ledger_file
 * @param {Object} [arg4_key_remaps]
 * @param {Set<string>} [arg5_cap_key_set]
 */
function commitDuplicateMergesStreaming (arg0_merges, arg1_cfg, arg2_guard, arg3_del_ledger_file, arg4_key_remaps, arg5_cap_key_set) {
  let cfg = arg1_cfg;
  let guard = arg2_guard;
  let planned = arg0_merges;
  let key_remaps = arg4_key_remaps || {};
  let cap_set = arg5_cap_key_set instanceof Set ? arg5_cap_key_set : new Set();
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
  let root_by_drop = new Map();

  for (let m of planned) {
    if (drop_set.has(m.keep.key) || drop_set.has(m.drop.key) || m.keep.key === m.drop.key) continue;
    drop_set.add(m.drop.key);
    needed_drops.add(m.drop.key);
    root_by_drop.set(m.drop.key, m.keep.key);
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
  let donor_hist_by_root = new Map();
  for (let sf of shard_files) {
    let obj = JSON.parse(fs.readFileSync(path.join(visu_dir, sf.fn), "utf8"));
    for (let ck of Object.keys(obj)) {
      if (needed_drops.has(ck) && obj[ck] && typeof obj[ck] === "object") {
        donor_records.set(ck, obj[ck]);
        let rkey = root_by_drop.get(ck);
        if (rkey && Array.isArray(obj[ck].historical_names) && obj[ck].historical_names.length > 0 && !donor_hist_by_root.has(rkey)) {
          donor_hist_by_root.set(rkey, obj[ck].historical_names);
        }
      }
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

  let meta_sync = syncCityMetadataAfterMerges(cfg.paths.dv_meta_dir, drop_set, key_remaps, donor_hist_by_root, cap_set);

  let ledger_dir = path.dirname(arg3_del_ledger_file);
  StadesterShardStreamUtils.atomicWriteSync(path.join(ledger_dir, "pass_a_key_remaps.json"), JSON.stringify(key_remaps, null, 2));

  guard.recordCommittedDeletions(actual_deleted);
  StadesterShardStreamUtils.atomicWriteSync(arg3_del_ledger_file, JSON.stringify({
    baseline_n_start: guard.baseline_count,
    cumulative_deleted: guard.cumulative_deleted,
    last_stage: "pass_a_duplicates",
    last_updated_gmt0: new Date().toISOString()
  }, null, 2));

  console.log(`[JevHarness] Pass A committed ${actual_deleted} deletions/merges (total_entries=${mirror_res.total_entries}, meta_updated=${meta_sync.meta_files_updated}, meta_removed=${meta_sync.meta_removed}, cumulative_deleted=${guard.cumulative_deleted}/${Math.floor(guard.baseline_count * 0.01)}).`);
}

/**
 * Runs structured changelog inspection + multi-zoom Dataview visual spot-check export + PNG rendering
 * for `arg0_tranche_index` cleanly.
 *
 * @param {Object} arg0_cfg
 * @param {number} arg1_tranche_index
 * @param {number} [arg2_baseline_count]
 *
 * @returns {Object}
 */
function generateTrancheOrchestratorReport (arg0_cfg, arg1_tranche_index, arg2_baseline_count) {
  let cfg = arg0_cfg;
  let t_idx = Math.max(1, Number(arg1_tranche_index) || 1);
  let exp = global.JevTrancheAuditor.exportMultiZoomSpotChecks({
    baseline_count: arg2_baseline_count,
    changelogs_dir: cfg.paths.changelogs_dir,
    diagnostics_tranche_dir: cfg.paths.diagnostics_tranche_dir,
    dv_meta_dir: cfg.paths.dv_meta_dir,
    ledger_dir: cfg.paths.ledger_dir,
    tranche_index: t_idx,
    visu_dir: cfg.paths.visu_dir
  });
  let plot_res = global.JevTrancheAuditor.renderVisualPlots(exp.tranche_dir);
  console.log(`[JevHarness] Tranche ${t_idx} Orchestrator report: ${exp.report_path} (verdict=${exp.audit.verdict}, spotchecks=${exp.spotchecks.length}, plots_ok=${plot_res.ok}).`);
  if (!plot_res.ok && plot_res.stderr) console.error("[JevHarness] Plot stderr:", plot_res.stderr.slice(0, 400));
  return Object.assign({}, exp, { plots_ok: plot_res.ok });
}

async function main () {
  let cfg = loadConfig();
  let opts = parseArgs(process.argv.slice(2));
  let ledger_dir = path.resolve(cfg.paths.ledger_dir);
  let changelogs_dir = path.resolve(cfg.paths.changelogs_dir || path.join(ledger_dir, "changelogs"));
  let diag_tranche_dir = path.resolve(cfg.paths.diagnostics_tranche_dir || "tests/diagnostics/jev_tranche_reports");
  if (!fs.existsSync(ledger_dir)) fs.mkdirSync(ledger_dir, { recursive: true });

  let tranche_usd = opts.tranche_usd !== null ? opts.tranche_usd : Number(cfg.budget.tranche_checkpoint_usd || 10.0);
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
    soft_stop_usd: Math.min(cfg.budget.soft_stop_usd, opts.budget_usd),
    tranche_checkpoint_usd: tranche_usd
  });

  if (opts.audit_tranche > 0) {
    generateTrancheOrchestratorReport(cfg, opts.audit_tranche);
    return;
  }

  if (opts.advance_tranche) {
    let cur_t = Number(client.ledger.tranche_index || 1);
    let rep_md = path.join(diag_tranche_dir, `tranche_${cur_t}`, "orchestrator_report.md");
    if (!fs.existsSync(rep_md)) {
      throw new Error(`[JevHarness] Cannot advance from tranche ${cur_t}: missing Orchestrator report at ${rep_md}. Run --audit-tranche=${cur_t} and inspect first.`);
    }
    let updated_ledger = client.advanceTranche(rep_md);
    console.log(`[JevHarness] Advanced to tranche ${updated_ledger.tranche_index} (next ceiling=$${updated_ledger.tranche_spend_ceiling_usd.toFixed(2)}).`);
    return;
  }

  if (opts.smoke_test) {
    let smoke = await client.runSmokeTest();
    console.log("[JevHarness] Smoke test:", JSON.stringify(smoke));
    return;
  }

  let active_tranche = Number(client.ledger.tranche_index || 1);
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

  console.log(`[JevHarness] Streaming index loaded: ${records.length} settlements (baseline N_start=${del_state.n_start}, cumDel=${del_state.cumulative_deleted}), tranche=${active_tranche} (ceiling=$${Number(client.ledger.tranche_spend_ceiling_usd || 10).toFixed(2)}), ${capitals.length} capitals, ${benchmark_years.length} benchmark years.`);

  let summary = {
    baseline_count: del_state.n_start,
    benchmark_years_count: benchmark_years.length,
    capitals: null,
    duplicates: null,
    spent_usd: 0,
    toponyms: null,
    tranche_index: active_tranche
  };
  let tranche_err = null;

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
    let exec_a = await executeBatchesParallel(client, dup_batches, opts.concurrency, path.join(ledger_dir, "pass_a_checkpoint.jsonl"));
    let dup_res = exec_a.results;

    let raw_planned_merges = [];
    let escalated = [];
    let escalated_cl_rows = [];
    for (let i = 0; i < dup_batches.length; i++) {
      if (!dup_res[i] || !dup_res[i].resp) continue;
      let b = dup_batches[i];
      let is_new = !dup_res[i].from_checkpoint;
      let ans = (dup_res[i].resp && (dup_res[i].resp.answers || dup_res[i].resp.results)) || {};
      for (let p_i = 0; p_i < b.pairs.length; p_i++) {
        let pid = `p${p_i}`;
        let same_p = Number(ans[`same_${pid}`]?.noul ?? ans[`same_${pid}`]?.probability ?? 0);
        let choice = String(ans[`act_${pid}`]?.choice || "distinct_keep_both");
        let act_probs = (ans[`act_${pid}`] && ans[`act_${pid}`].probabilities) || {};
        let act_p = Number(act_probs[choice] || 0);
        let distinct_p = Number(act_probs.distinct_keep_both || 0);
        let conf = Number(ans[`conf_${pid}`]?.score ?? 0);
        let backfill_p = Number(ans[`backfill_${pid}`]?.noul ?? ans[`backfill_${pid}`]?.probability ?? 0.5);
        let pair = b.pairs[p_i];

        if (
          (choice === "merge_keep_a" || choice === "merge_keep_b") &&
          conf >= 2.5 &&
          distinct_p <= 0.15 &&
          same_p >= 0.90 &&
          act_p >= 0.65 &&
          !ARCH_WRAPPER_RE.test(pair.a.key) &&
          !ARCH_WRAPPER_RE.test(pair.b.key)
        ) {
          let keep_rec = choice === "merge_keep_a" ? pair.a : pair.b;
          let drop_rec = choice === "merge_keep_a" ? pair.b : pair.a;
          raw_planned_merges.push({
            allow_earlier_backfill: backfill_p >= 0.5,
            batch_id: b.batch_id,
            choice: choice,
            confidence: conf,
            dist_km: pair.dist_km,
            drop: drop_rec,
            is_new: is_new,
            keep: keep_rec,
            same_prob: same_p
          });
        } else if (
          choice === "uncertain_escalate" ||
          (same_p >= 0.45 && same_p < 0.90) ||
          ((choice === "merge_keep_a" || choice === "merge_keep_b") && same_p >= 0.35 && pair.dist_km <= 2.5)
        ) {
          escalated.push({ a: pair.a.key, b: pair.b.key, choice: choice, dist_km: pair.dist_km, same_prob: same_p });
          if (is_new) {
            escalated_cl_rows.push({
              action: "uncertain_escalate",
              after_name: pair.a.city.name,
              batch_id: b.batch_id,
              before_name: pair.b.city.name,
              benchmark_year: (pair.a.city.pop_span || [1950])[0] || 1950,
              confidence: conf,
              coords: pair.a.city.coords,
              country: pair.a.city.country,
              key: pair.a.key,
              partner_coords: pair.b.city.coords,
              partner_key: pair.b.key,
              pass: "pass_a_duplicates",
              prob: same_p,
              shard: pair.a.shard
            });
          }
        }
      }
    }

    let rec_by_key = new Map();
    for (let r of records) rec_by_key.set(r.key, r);
    let cap_key_set = new Set(capitals.map(function (c) { return c.key; }));
    let uf_plan = resolveUnionFindMergePlan(raw_planned_merges, rec_by_key, cap_key_set);
    let planned_merges = uf_plan.resolved_merges;

    let cl_file = path.join(changelogs_dir, `tranche_${active_tranche}_changelog.jsonl`);
    let write_all_planned_to_cl = !fs.existsSync(cl_file);
    let cl_rows = escalated_cl_rows.slice();
    for (let m of planned_merges) {
      if (write_all_planned_to_cl) {
        let span = m.keep.city.pop_span || [];
        cl_rows.push({
          action: "merge_planned",
          after_name: m.keep.city.name,
          allow_earlier_backfill: m.allow_earlier_backfill,
          batch_id: m.batch_id,
          before_name: m.drop.city.name,
          before_pop_sample: m.keep.city.sample_pops || {},
          benchmark_year: span.length >= 2 ? Number(span[span.length - 1]) : 1950,
          confidence: m.confidence,
          coords: m.keep.city.coords,
          country: m.keep.city.country,
          key: m.keep.key,
          partner_coords: m.drop.city.coords,
          partner_key: m.drop.key,
          pass: "pass_a_duplicates",
          prob: m.same_prob,
          shard: m.keep.shard
        });
      }
    }
    global.JevTrancheAuditor.appendChangelogBatch(changelogs_dir, active_tranche, cl_rows);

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
      planned_count: planned_merges.length,
      raw_edges_count: raw_planned_merges.length
    }, null, 2), "utf8");

    if (opts.apply && planned_merges.length > 0 && !exec_a.tranche_interrupted) {
      commitDuplicateMergesStreaming(planned_merges, cfg, guard, del_state.ledger_file, uf_plan.key_remaps, cap_key_set);
    }

    summary.duplicates = { batches: dup_batches.length, escalated: escalated.length, planned_merges: planned_merges.length, raw_edges: raw_planned_merges.length };
    if (exec_a.tranche_interrupted) tranche_err = exec_a.checkpoint_err;
  }

  //Pass B: 219 Benchmark-Year Toponyms
  if (!tranche_err && (opts.mode === "all" || opts.mode === "toponyms")) {
    let topo_batches = global.JevBatchBuilder.buildToponymyBenchmarkBatches(records, meta_map, benchmark_years, {
      items_per_batch: 25
    });
    if (topo_batches.length > opts.max_batches) topo_batches = topo_batches.slice(0, opts.max_batches);
    console.log(`[JevHarness] Pass B (219-Year Toponyms): ${topo_batches.length} batches.`);
    let exec_b = await executeBatchesParallel(client, topo_batches, opts.concurrency, path.join(ledger_dir, "pass_b_checkpoint.jsonl"));
    let topo_res = exec_b.results;

    let llm_research_queue = [];
    let cl_rows = [];
    for (let i = 0; i < topo_batches.length; i++) {
      if (!topo_res[i] || !topo_res[i].resp) continue;
      let b = topo_batches[i];
      let is_new = !topo_res[i].from_checkpoint;
      let ans = (topo_res[i].resp && (topo_res[i].resp.answers || topo_res[i].resp.results)) || {};
      for (let x = 0; x < b.items.length; x++) {
        let tid = `t${x}`;
        let defect_p = Number(ans[`defect_${tid}`]?.noul ?? ans[`defect_${tid}`]?.probability ?? 0);
        let cat = String(ans[`cat_${tid}`]?.choice || "ok_valid");
        let ok_p = Number(ans[`cat_${tid}`]?.probabilities?.ok_valid ?? 1);
        if (defect_p >= 0.72 || (cat !== "ok_valid" && defect_p >= 0.65 && ok_p <= 0.30)) {
          let it = b.items[x];
          llm_research_queue.push({
            benchmark_count: Array.isArray(it.benchmark_years) ? it.benchmark_years.length : 1,
            category: cat,
            coords: it.coords,
            country: it.country,
            defect_prob: defect_p,
            displayed_name: it.displayed_name,
            era_span: it.era_span,
            key: it.key,
            ok_prob: ok_p,
            shard: it.shard
          });
          if (is_new) {
            cl_rows.push({
              action: cat === "ok_valid" ? "anachronistic_or_wrong_era" : cat,
              after_name: it.displayed_name,
              batch_id: b.batch_id,
              before_name: it.displayed_name,
              benchmark_year: it.era_span ? Number(it.era_span[0]) : 1950,
              coords: it.coords,
              country: it.country,
              era_span: it.era_span,
              key: it.key,
              pass: "pass_b_toponyms",
              prob: defect_p,
              shard: it.shard
            });
          }
        }
      }
    }
    global.JevTrancheAuditor.appendChangelogBatch(changelogs_dir, active_tranche, cl_rows);

    fs.writeFileSync(path.join(ledger_dir, "pass_b_toponymy_research_queue.json"), JSON.stringify({
      flagged_count: llm_research_queue.length,
      items: llm_research_queue
    }, null, 2), "utf8");
    summary.toponyms = { batches: topo_batches.length, flagged_for_remediation: llm_research_queue.length };
    if (exec_b.tranche_interrupted) tranche_err = exec_b.checkpoint_err;
  }

  //Pass B-Indigenous: Anachronistic Indigenous & Pre-Contact/Colonial Toponymy Audit across all 14 macro-regions
  if (!tranche_err && (opts.mode === "indigenous" || opts.mode === "all")) {
    let out_dir = opts.out_subdir ? path.resolve(ledger_dir, opts.out_subdir) : path.resolve(ledger_dir, "indigenous_toponymy");
    fs.mkdirSync(out_dir, { recursive: true });

    let only_keys = null;
    if (opts.only_keys_file && fs.existsSync(path.resolve(opts.only_keys_file))) {
      let parsed_keys = JSON.parse(fs.readFileSync(path.resolve(opts.only_keys_file), "utf8"));
      if (Array.isArray(parsed_keys)) only_keys = new Set(parsed_keys);
    }

    let indig_built = global.JevBatchBuilder.buildIndigenousToponymyAuditBatches(records, meta_map, benchmark_years, {
      items_per_batch: 25,
      only_keys: only_keys
    });
    let indig_batches = indig_built.batches;
    if (indig_batches.length > opts.max_batches) indig_batches = indig_batches.slice(0, opts.max_batches);
    console.log(`[JevHarness] Pass B-Indigenous: ${indig_built.stats.candidates_selected} candidates -> ${indig_batches.length} batches (by_signal=${JSON.stringify(indig_built.stats.by_signal)}).`);

    let ckpt_p = path.join(out_dir, "pass_b_indigenous_checkpoint.jsonl");
    if (opts.fresh_checkpoint && fs.existsSync(ckpt_p)) fs.unlinkSync(ckpt_p);

    let exec_ind = await executeBatchesParallel(client, indig_batches, opts.concurrency, ckpt_p);
    let ind_res = exec_ind.results;

    let flagged_queue = [];
    let all_evaluated = [];
    let cat_counts = {};
    let cl_rows = [];

    for (let i = 0; i < indig_batches.length; i++) {
      if (!ind_res[i] || !ind_res[i].resp) continue;
      let b = indig_batches[i];
      let is_new = !ind_res[i].from_checkpoint;
      let ans = (ind_res[i].resp && (ind_res[i].resp.answers || ind_res[i].resp.results || ind_res[i].resp.outputs)) || {};

      for (let x = 0; x < b.items.length; x++) {
        let iid = `i${x}`;
        let anach_p = Number(ans[`anach_${iid}`]?.noul ?? ans[`anach_${iid}`]?.probability ?? 0);
        let cat_obj = ans[`cat_${iid}`] || {};
        let cat = String(cat_obj.choice || "ok_valid");
        let cat_probs = cat_obj.probabilities || {};
        let ok_p = Number(cat_probs.ok_valid !== undefined ? cat_probs.ok_valid : (cat === "ok_valid" ? 1 : 0));
        let it = b.items[x];
        let meta_rec = meta_map.get(it.key) || null;
        let meta_file = (meta_rec && meta_rec._meta_file) ? meta_rec._meta_file : "";

        //Flag conservatively on high recall so the specialist agent swarm verifies & fixes all true defects
        let is_flagged = (anach_p >= 0.55) || (cat !== "ok_valid" && anach_p >= 0.40 && ok_p <= 0.50);
        let row = {
          anach_prob: Number(anach_p.toFixed(4)),
          category: cat,
          city_name: it.city_name,
          coords: it.coords,
          country: it.country,
          displayed_1850: it.displayed_1850,
          displayed_1950: it.displayed_1950,
          displayed_early: it.displayed_early,
          displayed_late: it.displayed_late,
          historical_names: it.historical_names,
          is_capital: it.is_capital,
          key: it.key,
          meta_file: meta_file,
          meta_name: it.meta_name,
          ok_prob: Number(ok_p.toFixed(4)),
          other_names: it.other_names,
          pop_modern: it.pop_modern,
          pop_span: it.pop_span,
          proj_code: it.proj_code,
          shard: it.shard,
          signals: it.signals
        };
        if (only_keys) all_evaluated.push(row);

        if (is_flagged) {
          let eff_cat = (cat === "ok_valid") ? "indigenous_persists_modern" : cat;
          row.category = eff_cat;
          cat_counts[eff_cat] = (cat_counts[eff_cat] || 0) + 1;
          flagged_queue.push(row);
          if (is_new) {
            cl_rows.push({
              action: eff_cat,
              after_name: it.displayed_late,
              batch_id: b.batch_id,
              before_name: it.displayed_early,
              benchmark_year: it.pop_span ? Number(it.pop_span[1]) : 1950,
              coords: it.coords,
              country: it.country,
              key: it.key,
              pass: "pass_b_indigenous",
              prob: anach_p,
              shard: it.shard
            });
          }
        }
      }
    }

    global.JevTrancheAuditor.appendChangelogBatch(changelogs_dir, active_tranche, cl_rows);
    fs.writeFileSync(path.join(out_dir, "indigenous_candidate_stats.json"), JSON.stringify(indig_built.stats, null, 2), "utf8");
    fs.writeFileSync(path.join(out_dir, "pass_b_indigenous_research_queue.json"), JSON.stringify({
      batches_evaluated: indig_batches.length,
      candidates_selected: indig_built.stats.candidates_selected,
      category_counts: cat_counts,
      flagged_count: flagged_queue.length,
      generated_at_gmt0: new Date().toISOString(),
      items: flagged_queue,
      spent_usd: Number(client.ledger.total_spent_usd.toFixed(6))
    }, null, 2), "utf8");
    if (only_keys) {
      fs.writeFileSync(path.join(out_dir, "pass_b_indigenous_calibration_all.json"), JSON.stringify(all_evaluated, null, 2), "utf8");
    }

    summary.indigenous = {
      batches: indig_batches.length,
      candidates_selected: indig_built.stats.candidates_selected,
      category_counts: cat_counts,
      flagged_for_remediation: flagged_queue.length
    };
    if (exec_ind.tranche_interrupted) tranche_err = exec_ind.checkpoint_err;
  }

  //Pass C: Capitals across all 219 benchmark years
  if (!tranche_err && (opts.mode === "all" || opts.mode === "capitals")) {
    let cap_batches = global.JevBatchBuilder.buildCapitalAuditBatches(capitals, benchmark_years, {
      items_per_batch: 15
    });
    if (cap_batches.length > opts.max_batches) cap_batches = cap_batches.slice(0, opts.max_batches);
    console.log(`[JevHarness] Pass C (Capitals): ${cap_batches.length} batches.`);
    let exec_c = await executeBatchesParallel(client, cap_batches, opts.concurrency, path.join(ledger_dir, "pass_c_checkpoint.jsonl"));
    let cap_res = exec_c.results;

    let cap_queue = [];
    let cl_rows = [];
    for (let i = 0; i < cap_batches.length; i++) {
      if (!cap_res[i] || !cap_res[i].resp) continue;
      let b = cap_batches[i];
      let is_new = !cap_res[i].from_checkpoint;
      let ans = (cap_res[i].resp && (cap_res[i].resp.answers || cap_res[i].resp.results)) || {};
      for (let x = 0; x < b.capitals.length; x++) {
        let cid = `c${x}`;
        let cap_defect_p = Number(ans[`cap_defect_${cid}`]?.noul ?? ans[`cap_defect_${cid}`]?.probability ?? 0);
        let cat = String(ans[`cap_cat_${cid}`]?.choice || "ok_valid");
        let ok_p = Number(ans[`cap_cat_${cid}`]?.probabilities?.ok_valid ?? (cat === "ok_valid" ? 1 : 0));
        let is_flagged = (cap_defect_p >= 0.80) || (cat !== "ok_valid" && cap_defect_p >= 0.72 && ok_p <= 0.12);
        if (is_flagged) {
          let cp = b.capitals[x];
          let action_label = (cat === "ok_valid") ? "correct_span_dates" : cat;
          cap_queue.push({
            capital_transitions: cp.capital || {},
            choice: action_label,
            country: cp.country,
            defect_prob: cap_defect_p,
            key: cp.key,
            name: cp.name,
            ok_prob: ok_p,
            state_timeline_refs: cp.state_timeline_refs || []
          });
          if (is_new && Array.isArray(cp.coords) && cp.coords.length >= 2) {
            cl_rows.push({
              action: action_label,
              after_name: cp.name,
              batch_id: b.batch_id,
              before_capital: cp.capital || {},
              before_name: cp.name,
              benchmark_year: 1950,
              coords: [cp.coords[1], cp.coords[0]],
              country: cp.country,
              key: cp.key,
              pass: "pass_c_capitals",
              prob: cap_defect_p,
              shard: cp.region_shard || "GLOBAL"
            });
          }
        }
      }
    }
    global.JevTrancheAuditor.appendChangelogBatch(changelogs_dir, active_tranche, cl_rows);

    fs.writeFileSync(path.join(ledger_dir, "pass_c_capitals_queue.json"), JSON.stringify({
      flagged_count: cap_queue.length,
      items: cap_queue
    }, null, 2), "utf8");
    summary.capitals = { batches: cap_batches.length, flagged_for_remediation: cap_queue.length };
    if (exec_c.tranche_interrupted) tranche_err = exec_c.checkpoint_err;
  }

  summary.spent_usd = Number(client.ledger.total_spent_usd.toFixed(6));
  fs.writeFileSync(path.join(ledger_dir, "jev_run_summary.json"), JSON.stringify(summary, null, 2), "utf8");
  console.log("[JevHarness] Completed summary:", JSON.stringify(summary));

  //Always produce visual & changelog Orchestrator report at tranche boundary OR pass end
  if (!opts.skip_report) {
    generateTrancheOrchestratorReport(cfg, active_tranche, del_state.n_start);
  }

  if (tranche_err) {
    throw tranche_err;
  }
}

if (require.main === module) {
  main().catch(function (err) {
    let exit_code = (err && err.exit_code) ? err.exit_code : 1;
    console.error("[JevHarness] Fatal/Checkpoint notice:", err && err.message ? err.message : err);
    process.exit(exit_code);
  });
}

module.exports = {
  commitDuplicateMergesStreaming,
  generateTrancheOrchestratorReport,
  loadCityMetadataAndCapitals,
  loadLightweightStadesterIndex,
  loadPersistentDeletionState,
  mergeSettlementRecords,
  resolveUnionFindMergePlan
};
