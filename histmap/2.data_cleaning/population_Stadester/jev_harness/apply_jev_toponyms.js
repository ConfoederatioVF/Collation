//Applies verified Pass B toponymy / historical_names / deletion patches from `tests/jev_harness/pass_b_patches.json`
//to Dataview `city_metadata/*.json` and streams Stadestér 2.0 shards 1-by-1 while enforcing the 1% deletion cap
//and MLA-9 `.source` integrity.

let crypto = require("crypto");
let fs = require("fs");
let JSON5 = require("json5");
let path = require("path");

require("./JevRegressionGuard.js");
require("./JevTrancheAuditor.js");
let {
  REGISTRY_PATH,
  StadesterShardStreamUtils
} = require("../stadester_shard_stream_utils.js");
let CONFIG_PATH = path.join(__dirname, "config/jev_harness_config.json5");

/**
 * Applies `tests/jev_harness/pass_b_patches.json` across `city_metadata` and Stadestér 2.0 shards.
 * Supports `--dry-run` (default) and `--apply`.
 */
function applyToponymPatches (arg0_options) {
  let options = (arg0_options) ? arg0_options : {};
  let apply_mode = Boolean(options.apply);
  let cfg = JSON5.parse(fs.readFileSync(CONFIG_PATH, "utf8"));
  let ledger_dir = path.resolve(options.ledger_dir || cfg.paths.ledger_dir);
  let patch_path = path.resolve(options.patch_path || path.join(ledger_dir, "pass_b_patches.json"));
  let dv_dir = path.resolve(options.dv_dir || cfg.paths.dv_dir);
  let dv_meta_dir = path.resolve(options.dv_meta_dir || cfg.paths.dv_meta_dir);
  let trans_dir = path.resolve(options.trans_dir || cfg.paths.transform_dir);
  let visu_dir = path.resolve(options.visu_dir || cfg.paths.visu_dir);

  if (!fs.existsSync(patch_path)) {
    throw new Error(`[ApplyJevToponyms] Missing patch file: ${patch_path}`);
  }

  let raw_patch = JSON.parse(fs.readFileSync(patch_path, "utf8"));
  let delete_keys = new Set(Array.isArray(raw_patch.delete_keys) ? raw_patch.delete_keys : []);
  let rename_map = new Map();
  for (let item of (Array.isArray(raw_patch.renames) ? raw_patch.renames : [])) {
    if (item && item.key) rename_map.set(item.key, item);
  }

  let baseline_p = path.join(ledger_dir, "step3_baseline.json");
  let del_ledger_p = path.join(ledger_dir, "deletion_ledger.json");
  let baseline_count = fs.existsSync(baseline_p) ? Number(JSON.parse(fs.readFileSync(baseline_p, "utf8")).n_start || 0) : 0;
  let cum_deleted = fs.existsSync(del_ledger_p) ? Number(JSON.parse(fs.readFileSync(del_ledger_p, "utf8")).cumulative_deleted || 0) : 0;
  let { manifest: cur_man, shard_files } = StadesterShardStreamUtils.getShardFilesFromManifest(visu_dir);

  if (baseline_count <= 0 && cur_man && cur_man.total_entries > 0) baseline_count = cur_man.total_entries;

  let guard = new global.JevRegressionGuard({
    baseline_count: baseline_count,
    cumulative_deleted: cum_deleted,
    log_path: path.join(ledger_dir, "behavioural_regression_log.jsonl"),
    max_deletion_ratio: cfg.constraints.max_deletion_ratio
  });

  guard.validateBatchPreCommit({
    batch_deletions: delete_keys.size,
    erroneous_merges: [],
    stage: "pass_b_toponyms_preflight"
  });

  let stats = {
    apply_mode: apply_mode,
    deleted: 0,
    meta_files_updated: 0,
    renamed: 0
  };

  if (!apply_mode) {
    console.log(`[ApplyJevToponyms] Dry-run OK: queued renames=${rename_map.size}, delete_keys=${delete_keys.size}, projected_deleted=${cum_deleted + delete_keys.size}/${Math.floor(baseline_count * 0.01)}.`);
    return stats;
  }

  //1. Stream shards one by one in Pass 1 to rename/patch historical_names or delete invalid POI/junk records
  let cur_src_map = global.StadesterSourceMap.readSourceMap(visu_dir) || { sources: {} };
  let cur_old_dict = cur_src_map.sources || {};
  let registry = JSON5.parse(fs.readFileSync(REGISTRY_PATH, "utf8"));
  let buf_years = StadesterShardStreamUtils.getBufferYears();
  let dens_lists = StadesterShardStreamUtils.initDensityLists(buf_years);
  let dirty_keys_by_shard = new Map();
  let cit_to_tmp_id = new Map();
  let tmp_id_to_cit = new Map();
  let tmp_seq = 0;
  let unique_cits_set = new Set();
  let erroneous_sources = [];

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

  let budget_p = path.join(ledger_dir, "budget_ledger.json");
  let active_tranche = fs.existsSync(budget_p) ? Number(JSON.parse(fs.readFileSync(budget_p, "utf8")).tranche_index || 1) : 1;
  let changelogs_dir = path.resolve(cfg.paths.changelogs_dir || path.join(ledger_dir, "changelogs"));
  let cl_rows = [];

  for (let sf of shard_files) {
    let obj = JSON.parse(fs.readFileSync(path.join(visu_dir, sf.fn), "utf8"));
    let dirty_set = new Set();

    for (let ck of Object.keys(obj)) {
      if (delete_keys.has(ck)) {
        let dead = obj[ck];
        if (dead && typeof dead === "object") {
          cl_rows.push({
            action: "toponym_deleted",
            after_name: "",
            before_name: dead.name || ck,
            benchmark_year: 1950,
            coords: dead.coords || [],
            country: dead.country || "",
            key: ck,
            pass: "pass_b_toponyms",
            shard: sf.fn
          });
        }
        delete obj[ck];
        stats.deleted++;
      }
    }

    for (let ck of Object.keys(obj)) {
      let city = obj[ck];
      if (!city || typeof city !== "object") continue;

      let resolved_before = StadesterShardStreamUtils.resolveCleanCitations(city, sf.proj_code, cur_old_dict, registry, []);
      let patch = rename_map.get(ck);
      let old_name = city.name || "";
      if (patch) {
        if (patch.new_name && String(patch.new_name).trim()) {
          if (!Array.isArray(city.other_names)) city.other_names = [];
          if (city.name && city.name !== patch.new_name && !city.other_names.includes(city.name))
            city.other_names.push(city.name);
          city.name = String(patch.new_name).trim();
        }
        if (Array.isArray(patch.historical_names)) city.historical_names = patch.historical_names;
        if (Array.isArray(patch.sources) && patch.sources.length > 0) city._granular_sources = patch.sources;
        dirty_set.add(ck);
        stats.renamed++;
      }

      let resolved = StadesterShardStreamUtils.resolveCleanCitations(city, sf.proj_code, cur_old_dict, registry, []);
      for (let rc of resolved) {
        let chk = global.JevRegressionGuard.isValidMlaCitationForCountry(rc, city.country || "");
        if (!chk.ok) erroneous_sources.push({ key: ck, reason: chk.reason });
      }
      if (patch) {
        cl_rows.push({
          action: "toponym_renamed",
          after_name: city.name || "",
          before_name: old_name,
          benchmark_year: Number(patch.benchmark_year || 1950),
          coords: city.coords || [],
          country: city.country || "",
          key: ck,
          pass: "pass_b_toponyms",
          shard: sf.fn,
          sources_after_count: resolved.length,
          sources_before_count: resolved_before.length
        });
      }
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
    batch_deletions: stats.deleted,
    erroneous_merges: erroneous_sources,
    stage: "pass_b_toponyms_commit"
  });
  global.JevTrancheAuditor.appendChangelogBatch(changelogs_dir, active_tranche, cl_rows);

  //2. Update city_metadata/*.json cleanly
  if (fs.existsSync(dv_meta_dir)) {
    let meta_files = fs.readdirSync(dv_meta_dir).filter(function (f) { return f.endsWith(".json") && !f.includes("manifest"); }).sort();
    let shard_counts = new Map();
    let shard_hashes = new Map();
    for (let mf of meta_files) {
      let mp = path.join(dv_meta_dir, mf);
      let raw_str = fs.readFileSync(mp, "utf8");
      let arr = JSON.parse(raw_str);
      if (!Array.isArray(arr)) continue;
      let changed = false;
      let out_arr = [];
      for (let m of arr) {
        if (!m || !m.key) { out_arr.push(m); continue; }
        if (delete_keys.has(m.key)) { changed = true; continue; }
        let patch = rename_map.get(m.key);
        if (patch) {
          if (patch.new_name && String(patch.new_name).trim()) {
            if (!Array.isArray(m.other_names)) m.other_names = [];
            if (m.name && m.name !== patch.new_name && !m.other_names.includes(m.name))
              m.other_names.push(m.name);
            m.name = String(patch.new_name).trim();
          }
          if (Array.isArray(patch.historical_names)) m.historical_names = patch.historical_names;
          changed = true;
        }
        out_arr.push(m);
      }
      let final_str = raw_str;
      if (changed) {
        final_str = JSON.stringify(out_arr, null, 2);
        StadesterShardStreamUtils.atomicWriteSync(mp, final_str);
        stats.meta_files_updated++;
      }
      shard_counts.set(mf, out_arr.length);
      shard_hashes.set(mf, crypto.createHash("sha256").update(final_str).digest("hex"));
    }
    let man_path = path.join(dv_meta_dir, "city_metadata_manifest.json");
    if (fs.existsSync(man_path)) {
      let man = JSON.parse(fs.readFileSync(man_path, "utf8"));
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
    }
  }

  //3. Pass 2 density recomputation & mirror across TRANS, STAD5, DV
  StadesterShardStreamUtils.runPass2DensityAndSourceMirror({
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

  guard.recordCommittedDeletions(stats.deleted);
  StadesterShardStreamUtils.atomicWriteSync(del_ledger_p, JSON.stringify({
    baseline_n_start: guard.baseline_count,
    cumulative_deleted: guard.cumulative_deleted,
    last_stage: "pass_b_toponyms",
    last_updated_gmt0: new Date().toISOString()
  }, null, 2));

  console.log(`[ApplyJevToponyms] Applied: renamed=${stats.renamed}, deleted=${stats.deleted}, meta_files_updated=${stats.meta_files_updated}`);
  return stats;
}

if (require.main === module) {
  let apply_flag = process.argv.includes("--apply");
  applyToponymPatches({ apply: apply_flag });
}

module.exports = { applyToponymPatches };
