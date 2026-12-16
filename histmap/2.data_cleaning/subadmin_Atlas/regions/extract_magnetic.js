"use strict";

/**
 * Parallel, section-cached MAGNETIC HGIS vector shard extractor.
 * @module regions/extract_magnetic
 */

let child_process = require("node:child_process");
let crypto = require("node:crypto");
let fs = require("node:fs");
let os = require("node:os");
let path = require("node:path");

let lib = require("./region_extractor_lib");
let { ResourceGuard } = require("../resource_guard.js");
let mc = require("./magnetic/mag_common");
let adm23 = require("./magnetic_adm23_layers");
let sec_ancient = require("./magnetic/mag_sec_ancient");
let sec_iberia_it = require("./magnetic/mag_sec_iberia_italy");
let sec_fr_ben = require("./magnetic/mag_sec_fr_benelux_ch");
let sec_central = require("./magnetic/mag_sec_central_pl");
let sec_uk_nordics = require("./magnetic/mag_sec_uk_nordics");
let sec_balkans = require("./magnetic/mag_sec_balkans_mod");
let sec_iw_a = require("./magnetic/mag_sec_interwar_ww2_a");
let sec_iw_b = require("./magnetic/mag_sec_interwar_ww2_b");

let DefactoIndex = lib.DefactoIndex;
let sc = lib.sc;

let TABLES = mc.getMagneticTables();
let SECTIONS_CACHE_DIR = mc.SECTIONS_CACHE_DIR;
let SECTION_SPECS = TABLES.SECTION_SPECS || [
  ["01_ancient_medieval", "extract_magnetic", "extract_ancient_and_medieval"],
  ["02_iberia_italy", "extract_magnetic", "extract_spain_portugal_italy"],
  ["03_france_benelux_ch", "extract_magnetic", "extract_france_benelux_swiss"],
  ["04_central_poland", "extract_magnetic", "extract_central_europe_and_poland"],
  ["05_uk_nordics", "extract_magnetic", "extract_uk_ireland_nordics"],
  ["06_balkans_modern", "extract_magnetic", "extract_balkans_ottoman_and_modern"],
  ["07_adm23_ancient", "magnetic_adm23_layers", "extract_ancient_and_medieval_gaps"],
  ["08_adm23_hist", "magnetic_adm23_layers", "extract_historical_gaps_and_adm3"],
  ["09_adm23_modern_lau", "magnetic_adm23_layers", "extract_modern_nuts2_tr_and_lau"],
  ["10_interwar_ww2_a", "extract_magnetic", "extract_interwar_ww2_part_a"],
  ["11_interwar_ww2_b", "extract_magnetic", "extract_interwar_ww2_part_b"]
];

let SECTION_DISPATCH = {
  extract_ancient_and_medieval: sec_ancient.extractAncientAndMedieval,
  extract_spain_portugal_italy: sec_iberia_it.extractSpainPortugalItaly,
  extract_france_benelux_swiss: sec_fr_ben.extractFranceBeneluxSwiss,
  extract_central_europe_and_poland: sec_central.extractCentralEuropeAndPoland,
  extract_uk_ireland_nordics: sec_uk_nordics.extractUkIrelandNordics,
  extract_balkans_ottoman_and_modern: sec_balkans.extractBalkansOttomanAndModern,
  extract_ancient_and_medieval_gaps: adm23.extractAncientAndMedievalGaps,
  extract_historical_gaps_and_adm3: adm23.extractHistoricalGapsAndAdm3,
  extract_modern_nuts2_tr_and_lau: adm23.extractModernNuts2TrAndLau,
  extract_interwar_ww2_part_a: sec_iw_a.extractInterwarWw2PartA,
  extract_interwar_ww2_part_b: sec_iw_b.extractInterwarWw2PartB
};

let WORKER_CTX = null;


/**
 * Loads `DefactoIndex` + `FilteredDefactoProxy` once per worker process.
 * @alias regions.extract_magnetic.initSectionWorker
 * @returns {Promise<Array>}
 */
async function initSectionWorker () {
  if (WORKER_CTX) return WORKER_CTX;
  let meta = sc.loadJson5(mc.META_PATH);
  let base_idx = await DefactoIndex.load();
  let excl_ids = mc.buildExcludeStateIds(base_idx, meta);
  let proxy = new mc.FilteredDefactoProxy(base_idx, excl_ids);
  WORKER_CTX = [meta, proxy, excl_ids.size];

  //Return statement
  return WORKER_CTX;
}


/**
 * Computes deterministic SHA-256 fingerprint for one extraction section from source files & stats.
 * @alias regions.extract_magnetic.computeSectionHash
 * @param {string} arg0_sec_id
 * @param {string} arg1_mod_name
 * @param {string} arg2_fn_name
 * @returns {string}
 */
function computeSectionHash (arg0_sec_id, arg1_mod_name, arg2_fn_name) {
  //Convert from parameters
  let fn_name = arg2_fn_name;
  let mod_name = arg1_mod_name;
  let sec_id = arg0_sec_id;

  //Declare local instance variables.
  let defacto_p = path.join(mc.REPO_ROOT, "saves", "atlas_defacto.naissance");
  let h = crypto.createHash("sha256");
  let mag_dir = path.join(__dirname, "magnetic");
  let sec_files_map = {
    "01_ancient_medieval": ["mag_sec_ancient.js"],
    "02_iberia_italy": ["mag_sec_iberia_italy.js"],
    "03_france_benelux_ch": ["mag_sec_fr_benelux_ch.js"],
    "04_central_poland": ["mag_sec_central_pl.js", "mag_sec_central_pl_a.js"],
    "05_uk_nordics": ["mag_sec_uk_nordics.js"],
    "06_balkans_modern": ["mag_sec_balkans_mod.js", "mag_sec_balkans_a.js"],
    "10_interwar_ww2_a": ["mag_iw_common.js", "mag_iw_bridges.js", "mag_iw_adm23_fill.js", "mag_iw_nazi_gaue.js", "mag_iw_de_adm2.js", "mag_sec_interwar_ww2_a.js"],
    "11_interwar_ww2_b": ["mag_iw_common.js", "mag_iw_bridges.js", "mag_iw_adm23_fill.js", "mag_sec_interwar_ww2_b.js"]
  };
  let src_files = [
    path.join(mag_dir, "mag_common.js"),
    __filename,
    path.resolve(__dirname, "../config/regions/magnetic_tables.json5")
  ];

  h.update(`${sec_id}\u0000${mod_name}\u0000${fn_name}`);

  if (mod_name === "extract_magnetic") {
    let sec_deps = sec_files_map[sec_id] || [];
    for (let i = 0; i < sec_deps.length; i++) src_files.push(path.join(mag_dir, sec_deps[i]));
    if (sec_id === "10_interwar_ww2_a" || sec_id === "11_interwar_ww2_b") {
      src_files.push(path.resolve(__dirname, "../config/regions/magnetic_interwar_ww2_tables.json5"));
    }
  } else {
    src_files.push(path.join(__dirname, "magnetic_adm23_layers.js"));
    let adm_files = [
      "mag_adm23_core.js",
      "mag_adm23_hist.js",
      "mag_adm23_lau.js"
    ];
    if (sec_id === "08_adm23_hist") {
      adm_files.push("mag_plc_parishes.js");
      src_files.push(path.resolve(__dirname, "../config/regions/plc_16c_parish_metadata.json5"));
    }
    for (let i = 0; i < adm_files.length; i++) src_files.push(path.join(mag_dir, adm_files[i]));
  }

  let seen_paths = new Set();
  for (let i = 0; i < src_files.length; i++) {
    let fp = src_files[i];
    if (seen_paths.has(fp) || !fs.existsSync(fp)) continue;
    seen_paths.add(fp);
    h.update(fs.readFileSync(fp));
  }

  if (fs.existsSync(mc.META_PATH)) {
    let st_m = fs.statSync(mc.META_PATH);
    h.update(`meta:${(st_m.mtimeMs/1000.0).toFixed(3)}:${st_m.size}`);
  }
  if (fs.existsSync(defacto_p)) {
    let st_d = fs.statSync(defacto_p);
    h.update(`defacto:${(st_d.mtimeMs/1000.0).toFixed(3)}:${st_d.size}`);
  }

  //Return statement
  return h.digest("hex").slice(0, 24);
}


/**
 * Executes one section cleanly in-process and persists atomic section cache files.
 * @alias regions.extract_magnetic.runSectionTask
 * @param {Array} arg0_task
 * @returns {Promise<Array>}
 */
async function runSectionTask (arg0_task) {
  //Convert from parameters
  let [sec_id, _mod_name, fn_name, sec_hash] = arg0_task;

  //Declare local instance variables.
  let [meta, proxy] = await initSectionWorker();
  let t0 = Date.now();
  let records = [];
  let excluded = [];
  let fn = SECTION_DISPATCH[fn_name];

  if (typeof fn !== "function") {
    throw new Error(`Unknown MAGNETIC section function: ${fn_name} (${sec_id})`);
  }
  await fn(records, excluded, proxy, meta);

  fs.mkdirSync(SECTIONS_CACHE_DIR, { recursive: true });
  let jsonl_p = path.join(SECTIONS_CACHE_DIR, `${sec_id}.jsonl`);
  let excl_p = path.join(SECTIONS_CACHE_DIR, `${sec_id}_excluded.json`);
  let hash_p = path.join(SECTIONS_CACHE_DIR, `${sec_id}.hash`);

  let tmp_j = `${jsonl_p}.tmp.${process.pid}`;
  let lines = records.map((arg0_r) => `${JSON.stringify(arg0_r)}\n`).join("");
  fs.writeFileSync(tmp_j, lines, "utf8");
  fs.renameSync(tmp_j, jsonl_p);

  let tmp_e = `${excl_p}.tmp.${process.pid}`;
  fs.writeFileSync(tmp_e, JSON.stringify(excluded), "utf8");
  fs.renameSync(tmp_e, excl_p);

  fs.writeFileSync(hash_p, String(sec_hash), "utf8");
  let dt = (Date.now() - t0)/1000.0;

  //Return statement
  return [sec_id, records.length, excluded.length, dt];
}


/**
 * Runs one section inside a forked Node worker subprocess and returns timing summary.
 * @alias regions.extract_magnetic.runSectionSubprocess
 * @param {Array} arg0_task
 * @returns {Promise<Array>}
 */
function runSectionSubprocess (arg0_task) {
  let [sec_id, _mod_name, _fn_name, sec_hash] = arg0_task;
  //Return statement
  return new Promise((resolve, reject) => {
    let child = child_process.fork(__filename, ["--run-section", sec_id, sec_hash], {
      stdio: ["ignore", "pipe", "pipe", "ipc"]
    });
    let result_msg = null;
    let stderr_chunks = [];
    child.on("message", (arg0_msg) => {
      if (arg0_msg && arg0_msg.sec_id) result_msg = arg0_msg;
    });
    if (child.stdout) {
      child.stdout.on("data", (arg0_d) => process.stdout.write(arg0_d));
    }
    if (child.stderr) {
      child.stderr.on("data", (arg0_d) => {
        stderr_chunks.push(arg0_d);
        process.stderr.write(arg0_d);
      });
    }
    child.on("exit", (arg0_code) => {
      if (arg0_code !== 0) {
        let err_txt = Buffer.concat(stderr_chunks).toString("utf8").slice(-500);
        reject(new Error(`Section worker ${sec_id} exited with code ${arg0_code}: ${err_txt}`));
        return;
      }
      if (result_msg) {
        resolve([result_msg.sec_id, result_msg.kept, result_msg.excluded, result_msg.dt]);
      } else {
        resolve([sec_id, 0, 0, 0]);
      }
    });
  });
}


/**
 * Merges cached section JSONLs in canonical order with fast UID deduplication.
 * @alias regions.extract_magnetic.mergeCachedSections
 * @returns {Array<number>}
 */
function mergeCachedSections () {
  fs.mkdirSync(sc.SHARDS_DIR, { recursive: true });
  fs.mkdirSync(sc.REPORTS_DIR, { recursive: true });
  let shard_path = path.join(sc.SHARDS_DIR, "MAGNETIC.jsonl");
  let tmp_shard = `${shard_path}.tmp.${process.pid}`;
  let uid_re = /"entity_uid"\s*:\s*"([^"]+)"/;
  let uid_counts = {};
  let kept_total = 0;
  let excluded_all = [];

  let out_fd = fs.openSync(tmp_shard, "w");
  try {
    for (let i = 0; i < SECTION_SPECS.length; i++) {
      let sec_id = SECTION_SPECS[i][0];
      let jsonl_p = path.join(SECTIONS_CACHE_DIR, `${sec_id}.jsonl`);
      let excl_p = path.join(SECTIONS_CACHE_DIR, `${sec_id}_excluded.json`);
      if (fs.existsSync(excl_p)) {
        let ex_arr = JSON.parse(fs.readFileSync(excl_p, "utf8"));
        for (let x = 0; x < ex_arr.length; x++) excluded_all.push(ex_arr[x]);
      }
      if (!fs.existsSync(jsonl_p)) continue;
      let raw_lines = fs.readFileSync(jsonl_p, "utf8").split(/\r?\n/);
      for (let x = 0; x < raw_lines.length; x++) {
        let line = raw_lines[x];
        if (!line.trim()) continue;
        kept_total += 1;
        let m = uid_re.exec(line.slice(0, 256));
        let u = m ? m[1] : "";
        let parsed = null;
        if (!u) {
          parsed = JSON.parse(line);
          u = parsed.entity_uid;
        }
        uid_counts[u] = (uid_counts[u] || 0) + 1;
        if (uid_counts[u] > 1) {
          let rec = parsed || JSON.parse(line);
          rec.entity_uid = `${u}_${uid_counts[u]}`;
          fs.writeSync(out_fd, `${JSON.stringify(rec)}\n`, null, "utf8");
        } else {
          fs.writeSync(out_fd, `${line}\n`, null, "utf8");
        }
      }
    }
  } finally {
    fs.closeSync(out_fd);
  }
  fs.renameSync(tmp_shard, shard_path);

  let excl_path = path.join(sc.REPORTS_DIR, "MAGNETIC_excluded.json");
  fs.writeFileSync(excl_path, JSON.stringify({
    region: "MAGNETIC",
    excluded_count: excluded_all.length,
    excluded: excluded_all
  }, null, 2), "utf8");

  //Return statement
  return [kept_total, excluded_all.length];
}


/**
 * Parses CLI flags for MAGNETIC extractor.
 * @alias regions.extract_magnetic.parseCliArgs
 * @param {Array<string>} arg0_argv
 * @returns {Object}
 */
function parseCliArgs (arg0_argv) {
  let cpus = (os.cpus() || []).length || 4;
  let default_workers = Math.min(9, Math.max(2, Math.floor(cpus/3)));
  let opts = {
    force: false,
    only: null,
    run_section: null,
    run_hash: null,
    workers: default_workers
  };
  let args = arg0_argv || process.argv.slice(2);
  for (let i = 0; i < args.length; i++) {
    let a = args[i];
    if (a === "--force") opts.force = true;
    else if (a === "--only" && i + 1 < args.length) {
      opts.only = args[++i];
    } else if (a.startsWith("--only=")) {
      opts.only = a.slice("--only=".length);
    } else if (a === "--workers" && i + 1 < args.length) {
      opts.workers = parseInt(args[++i], 10) || default_workers;
    } else if (a.startsWith("--workers=")) {
      opts.workers = parseInt(a.slice("--workers=".length), 10) || default_workers;
    } else if (a === "--run-section" && i + 1 < args.length) {
      opts.run_section = args[++i];
      if (i + 1 < args.length && !args[i + 1].startsWith("-")) opts.run_hash = args[++i];
    }
  }

  //Return statement
  return opts;
}


/**
 * Executes parallel, section-cached MAGNETIC HGIS vector extraction.
 * @alias regions.extract_magnetic.main
 * @param {Array<string>} [arg0_argv]
 * @returns {Promise<void>}
 */
async function main (arg0_argv) {
  let opts = parseCliArgs(arg0_argv);

  if (opts.run_section) {
    let spec = SECTION_SPECS.find((arg0_s) => arg0_s[0] === opts.run_section);
    if (!spec) throw new Error(`Unknown section: ${opts.run_section}`);
    let sec_hash = opts.run_hash || computeSectionHash(spec[0], spec[1], spec[2]);
    let [sec_id, kept, excluded, dt] = await runSectionTask([spec[0], spec[1], spec[2], sec_hash]);
    if (typeof process.send === "function") {
      process.send({ sec_id, kept, excluded, dt });
    }
    return;
  }

  let only_tokens = opts.only
    ? String(opts.only).split(",").map((arg0_t) => arg0_t.trim().toLowerCase()).filter(Boolean)
    : null;
  let t_start = Date.now();
  let guard = new ResourceGuard("extract_magnetic").enter();

  try {
    fs.mkdirSync(SECTIONS_CACHE_DIR, { recursive: true });
    let dirty_tasks = [];
    let cached_names = [];

    for (let i = 0; i < SECTION_SPECS.length; i++) {
      let [sec_id, mod_name, fn_name] = SECTION_SPECS[i];
      let sec_hash = computeSectionHash(sec_id, mod_name, fn_name);
      let jsonl_p = path.join(SECTIONS_CACHE_DIR, `${sec_id}.jsonl`);
      let hash_p = path.join(SECTIONS_CACHE_DIR, `${sec_id}.hash`);
      let cache_valid = false;
      if (!opts.force && fs.existsSync(jsonl_p) && fs.existsSync(hash_p)) {
        let prev_h = fs.readFileSync(hash_p, "utf8").trim();
        if (only_tokens !== null) {
          let is_sel = only_tokens.some((arg0_tok) => sec_id.toLowerCase().startsWith(arg0_tok) || sec_id.toLowerCase().indexOf(arg0_tok) !== -1);
          cache_valid = !is_sel;
        } else {
          cache_valid = (prev_h === sec_hash);
        }
      } else if (only_tokens !== null && fs.existsSync(jsonl_p)) {
        let is_sel = only_tokens.some((arg0_tok) => sec_id.toLowerCase().startsWith(arg0_tok) || sec_id.toLowerCase().indexOf(arg0_tok) !== -1);
        cache_valid = !is_sel;
      }

      if (cache_valid) cached_names.push(sec_id);
      else dirty_tasks.push([sec_id, mod_name, fn_name, sec_hash]);
    }

    let n_w = Math.max(1, Math.min(Number(opts.workers), Math.max(1, dirty_tasks.length)));
    console.log(`[extract_magnetic] Sections: ${cached_names.length} cached, ${dirty_tasks.length} to build (workers=${n_w})`);

    if (dirty_tasks.length === 1) {
      let [sec_id, cnt, exc, dt] = await runSectionTask(dirty_tasks[0]);
      console.log(`  -> ${sec_id}: ${cnt} kept, ${exc} excluded in ${dt.toFixed(1)}s`);
    } else if (dirty_tasks.length > 1) {
      let next_idx = 0;
      let runNext = async () => {
        while (next_idx < dirty_tasks.length) {
          let idx = next_idx++;
          let [sec_id, cnt, exc, dt] = await runSectionSubprocess(dirty_tasks[idx]);
          console.log(`  -> ${sec_id}: ${cnt} kept, ${exc} excluded in ${dt.toFixed(1)}s`);
        }
      };
      let workers = [];
      for (let i = 0; i < n_w; i++) workers.push(runNext());
      await Promise.all(workers);
    }

    let [kept_n, exc_n] = mergeCachedSections();
    let total_dt = (Date.now() - t_start)/1000.0;
    console.log(`FINAL MAGNETIC: ${kept_n} records kept, ${exc_n} excluded in ${total_dt.toFixed(1)}s.`);
  } finally {
    guard.exit();
  }
}

if (require.main === module) {
  main().catch((arg0_err) => {
    console.error(arg0_err);
    process.exit(1);
  });
}

module.exports = {
  SECTION_DISPATCH,
  SECTION_SPECS,
  SECTIONS_CACHE_DIR,
  computeSectionHash,
  extractAncientAndMedieval: sec_ancient.extractAncientAndMedieval,
  extractBalkansOttomanAndModern: sec_balkans.extractBalkansOttomanAndModern,
  extractCentralEuropeAndPoland: sec_central.extractCentralEuropeAndPoland,
  extractFranceBeneluxSwiss: sec_fr_ben.extractFranceBeneluxSwiss,
  extractInterwarWw2PartA: sec_iw_a.extractInterwarWw2PartA,
  extractInterwarWw2PartB: sec_iw_b.extractInterwarWw2PartB,
  extractSpainPortugalItaly: sec_iberia_it.extractSpainPortugalItaly,
  extractUkIrelandNordics: sec_uk_nordics.extractUkIrelandNordics,
  initSectionWorker,
  main,
  mergeCachedSections,
  parseCliArgs,
  runSectionSubprocess,
  runSectionTask
};
