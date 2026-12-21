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

let REGION_META_FILE_BY_PREFIX = {
  "01_centaur": "01_centaur.json",
  "02_polaris": "02_polaris.json",
  "03_preta": "03_preta.json",
  "04_jade": "04_jade.json",
  "05_indus": "05_indus.json",
  "06_castle": "06_castle.json",
  "07_mandala": "07_mandala.json",
  "08_saray": "08_saray.json",
  "09_handbook": "09_handbook.json",
  "10_magnetic": "10_magnetic.json",
  "11_quipu": "11_quipu.json",
  "12_jaguar": "12_jaguar.json",
  "13_austral": "13_austral.json",
  "14_nicethi": "14_nicethi.json"
};

/**
 * Parses a Stadestér historical date (`YYYY.M.D` or `-YYYY.M.D`) into a numeric sortable year fraction.
 *
 * @param {string} arg0_date
 *
 * @returns {number}
 */
function parseHistoricalDateFrac (arg0_date) {
  let s = String(arg0_date || "").trim();
  let m = /^(-?\d+)\.(\d+)\.(\d+)$/.exec(s);
  if (!m) return NaN;
  let yr = parseInt(m[1], 10);
  let mo = parseInt(m[2], 10);
  let dy = parseInt(m[3], 10);
  return yr + (mo - 1)/12.0 + (dy - 1)/366.0;
}

/**
 * Normalises and chronologically sorts a `historical_names` array, stripping empty/duplicate consecutive entries.
 *
 * @param {Array<Object>} arg0_hns
 *
 * @returns {Array<{ date: string, name: string }>}
 */
function normaliseHistoricalNames (arg0_hns) {
  if (!Array.isArray(arg0_hns)) return [];
  let parsed = [];
  for (let i = 0; i < arg0_hns.length; i++) {
    let item = arg0_hns[i];
    if (!item || typeof item !== "object") continue;
    let d_str = String(item.date || "").trim();
    let n_str = String(item.name || "").trim();
    let frac = parseHistoricalDateFrac(d_str);
    if (!n_str || !Number.isFinite(frac)) continue;
    parsed.push({ date: d_str, frac: frac, name: n_str });
  }
  parsed.sort(function (a, b) { return a.frac - b.frac; });
  let dedup = [];
  for (let i = 0; i < parsed.length; i++) {
    let cur = parsed[i];
    if (dedup.length > 0 && dedup[dedup.length - 1].date === cur.date) {
      dedup[dedup.length - 1] = { date: cur.date, name: cur.name };
    } else if (dedup.length === 0 || dedup[dedup.length - 1].name.toLowerCase() !== cur.name.toLowerCase()) {
      dedup.push({ date: cur.date, name: cur.name });
    }
  }
  return dedup;
}

/**
 * Merges alias strings into an `other_names` array cleanly (case-insensitive deduplication, excluding active name and historical names).
 *
 * @param {Array<string>} arg0_existing
 * @param {Array<string>} arg1_extra
 * @param {string} arg2_primary_name
 * @param {Array<Object>} [arg3_historical_names]
 *
 * @returns {Array<string>}
 */
function mergeOtherNamesClean (arg0_existing, arg1_extra, arg2_primary_name, arg3_historical_names) {
  let out = [];
  let seen = new Set();
  if (arg2_primary_name) seen.add(String(arg2_primary_name).trim().toLowerCase());
  if (Array.isArray(arg3_historical_names)) {
    for (let i = 0; i < arg3_historical_names.length; i++) {
      let hn = String(arg3_historical_names[i] && arg3_historical_names[i].name || "").trim().toLowerCase();
      if (hn) seen.add(hn);
    }
  }
  let all = (Array.isArray(arg0_existing) ? arg0_existing : []).concat(Array.isArray(arg1_extra) ? arg1_extra : []);
  for (let i = 0; i < all.length; i++) {
    let s = String(all[i] || "").trim();
    let low = s.toLowerCase();
    if (!s || seen.has(low)) continue;
    seen.add(low);
    out.push(s);
  }
  return out;
}

/**
 * Applies `tests/jev_harness/pass_b_patches.json` (or `--patch-file=...`) across `city_metadata`
 * (partitioned + manifest + monolithic `city_metadata.json`) and Stadestér 2.0 3-way mirrors.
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
    if (!item || !item.key) continue;
    let norm_item = Object.assign({}, item);
    if (Array.isArray(item.historical_names)) {
      norm_item.historical_names = normaliseHistoricalNames(item.historical_names);
    }
    rename_map.set(item.key, norm_item);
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
    meta_inserted: 0,
    meta_records_updated: 0,
    mono_inserted: 0,
    mono_updated: 0,
    renamed: 0,
    shards_modified: 0
  };

  if (!apply_mode) {
    console.log(`[ApplyJevToponyms] Dry-run OK: queued patches=${rename_map.size}, delete_keys=${delete_keys.size}, projected_deleted=${cum_deleted + delete_keys.size}/${Math.floor(baseline_count * 0.01)}.`);
    return stats;
  }

  let budget_p = path.join(ledger_dir, "budget_ledger.json");
  let active_tranche = fs.existsSync(budget_p) ? Number(JSON.parse(fs.readFileSync(budget_p, "utf8")).tranche_index || 1) : 1;
  let changelogs_dir = path.resolve(cfg.paths.changelogs_dir || path.join(ledger_dir, "changelogs"));
  let cl_rows = [];
  let shard_info_by_key = new Map();
  let is_nondestructive = (delete_keys.size === 0);

  //Fast, zero-source-mutation streaming shard update when delete_keys is empty and no sources are patched
  let has_source_patches = false;
  for (let p of rename_map.values()) {
    if (Array.isArray(p.sources) && p.sources.length > 0) {
      has_source_patches = true;
      break;
    }
  }

  if (is_nondestructive && !has_source_patches) {
    for (let sf of shard_files) {
      let src_path = path.join(visu_dir, sf.fn);
      let obj = JSON.parse(fs.readFileSync(src_path, "utf8"));
      let shard_dirty = false;
      let prefix = sf.fn.replace(/_\d+\.json$|\.json$/, "");

      for (let ck of Object.keys(obj)) {
        let patch = rename_map.get(ck);
        if (!patch) continue;
        let city = obj[ck];
        if (!city || typeof city !== "object") continue;

        let old_name = String(city.name || "");
        let extra_aliases = Array.isArray(patch.other_names_add) ? patch.other_names_add.slice() : [];
        if (patch.new_name && String(patch.new_name).trim()) {
          let nn = String(patch.new_name).trim();
          if (old_name && old_name.toLowerCase() !== nn.toLowerCase()) extra_aliases.push(old_name);
          if (city.name !== nn) {
            city.name = nn;
            shard_dirty = true;
          }
        }
        if (extra_aliases.length > 0) {
          let merged_o = mergeOtherNamesClean(city.other_names, extra_aliases, city.name);
          if (JSON.stringify(merged_o) !== JSON.stringify(city.other_names || [])) {
            city.other_names = merged_o;
            shard_dirty = true;
          }
        }
        stats.renamed++;
        shard_info_by_key.set(ck, {
          coords: Array.isArray(city.coords) ? city.coords : [0, 0],
          country: String(city.country || ""),
          meta_file: REGION_META_FILE_BY_PREFIX[prefix] || "15_unassigned.json",
          name: String(city.name || ""),
          other_names: Array.isArray(city.other_names) ? city.other_names.slice() : [],
          proj_code: sf.proj_code
        });
        cl_rows.push({
          action: "toponym_renamed",
          after_name: city.name || "",
          before_name: old_name,
          benchmark_year: Number(patch.benchmark_year || 2026),
          coords: city.coords || [],
          country: city.country || "",
          key: ck,
          pass: "pass_b_indigenous",
          shard: sf.fn
        });
      }

      if (shard_dirty) {
        let entries = Object.entries(obj);
        obj = null;
        let vis_out = path.join(visu_dir, sf.fn);
        StadesterShardStreamUtils.streamWriteSingleShardAtomic(vis_out, entries);
        StadesterShardStreamUtils.atomicCopyFileSync(vis_out, path.join(trans_dir, sf.fn));
        StadesterShardStreamUtils.atomicCopyFileSync(vis_out, path.join(dv_dir, sf.fn));
        stats.shards_modified++;
        entries = null;
      } else {
        obj = null;
      }
      if (typeof global.gc === "function") global.gc();
    }
    global.JevTrancheAuditor.appendChangelogBatch(changelogs_dir, active_tranche, cl_rows);
  } else {
    //Full 2-pass streaming shard update when deletions or source patches are present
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

    for (let sf of shard_files) {
      let obj = JSON.parse(fs.readFileSync(path.join(visu_dir, sf.fn), "utf8"));
      let dirty_set = new Set();
      let prefix = sf.fn.replace(/_\d+\.json$|\.json$/, "");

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
          let extra_aliases = Array.isArray(patch.other_names_add) ? patch.other_names_add.slice() : [];
          if (patch.new_name && String(patch.new_name).trim()) {
            let nn = String(patch.new_name).trim();
            if (old_name && old_name.toLowerCase() !== nn.toLowerCase()) extra_aliases.push(old_name);
            city.name = nn;
          }
          if (extra_aliases.length > 0) {
            city.other_names = mergeOtherNamesClean(city.other_names, extra_aliases, city.name);
          }
          if (Array.isArray(patch.sources) && patch.sources.length > 0) city._granular_sources = patch.sources;
          dirty_set.add(ck);
          stats.renamed++;
          shard_info_by_key.set(ck, {
            coords: Array.isArray(city.coords) ? city.coords : [0, 0],
            country: String(city.country || ""),
            meta_file: REGION_META_FILE_BY_PREFIX[prefix] || "15_unassigned.json",
            name: String(city.name || ""),
            other_names: Array.isArray(city.other_names) ? city.other_names.slice() : [],
            proj_code: sf.proj_code
          });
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
  }

  let applyPatchToMetaRecord = function (arg0_m, arg1_patch) {
    let m = arg0_m;
    let patch = arg1_patch;
    let extra_aliases = Array.isArray(patch.other_names_add) ? patch.other_names_add.slice() : [];
    if (patch.new_name && String(patch.new_name).trim()) {
      let nn = String(patch.new_name).trim();
      if (m.name && String(m.name).toLowerCase() !== nn.toLowerCase()) extra_aliases.push(String(m.name));
      m.name = nn;
    }
    if (Array.isArray(patch.historical_names) && patch.historical_names.length > 0) {
      m.historical_names = patch.historical_names.slice();
    }
    m.other_names = mergeOtherNamesClean(m.other_names, extra_aliases, m.name, m.historical_names);
  };

  //2. Update partitioned city_metadata/*.json + insert any patched settlements missing from city_metadata
  let seen_in_meta = new Set();
  if (fs.existsSync(dv_meta_dir)) {
    let meta_files = fs.readdirSync(dv_meta_dir).filter(function (f) { return f.endsWith(".json") && !f.includes("manifest"); }).sort();
    let shard_counts = new Map();
    let shard_hashes = new Map();

    //First pass: update existing entries across all shards (including 00_capitals.json)
    let file_cache = new Map();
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
        seen_in_meta.add(m.key);
        let patch = rename_map.get(m.key);
        if (patch) {
          applyPatchToMetaRecord(m, patch);
          stats.meta_records_updated++;
          changed = true;
        }
        out_arr.push(m);
      }
      file_cache.set(mf, { arr: out_arr, changed: changed, mp: mp, raw_str: raw_str });
    }

    //Insert any patched Stadestér settlement that did not yet have a city_metadata entry
    for (let [ck, patch] of rename_map.entries()) {
      if (seen_in_meta.has(ck) || delete_keys.has(ck)) continue;
      let sinfo = shard_info_by_key.get(ck);
      if (!sinfo) continue;
      let target_mf = sinfo.meta_file;
      let entry = file_cache.get(target_mf);
      if (!entry) continue;
      let new_meta = {
        coords: [Number(sinfo.coords[1]), Number(sinfo.coords[0])],
        country: sinfo.country,
        historical_names: Array.isArray(patch.historical_names) ? patch.historical_names.slice() : [],
        key: ck,
        name: (patch.new_name && String(patch.new_name).trim()) ? String(patch.new_name).trim() : sinfo.name,
        other_names: mergeOtherNamesClean(sinfo.other_names, patch.other_names_add || [], (patch.new_name || sinfo.name), patch.historical_names),
        region_shard: sinfo.proj_code
      };
      entry.arr.push(new_meta);
      entry.changed = true;
      stats.meta_inserted++;
    }

    for (let [mf, entry] of file_cache.entries()) {
      let final_str = entry.raw_str;
      if (entry.changed) {
        final_str = JSON.stringify(entry.arr, null, 2);
        StadesterShardStreamUtils.atomicWriteSync(entry.mp, final_str);
        stats.meta_files_updated++;
      }
      shard_counts.set(mf, entry.arr.length);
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

  //3. Sync legacy monolithic city_metadata.json identically
  let mono_path = path.join(dv_dir, "city_metadata.json");
  if (fs.existsSync(mono_path)) {
    let mono_arr = JSON.parse(fs.readFileSync(mono_path, "utf8"));
    if (Array.isArray(mono_arr)) {
      let mono_changed = false;
      let mono_seen = new Set();
      let out_mono = [];
      for (let m of mono_arr) {
        if (!m || !m.key) { out_mono.push(m); continue; }
        if (delete_keys.has(m.key)) { mono_changed = true; continue; }
        mono_seen.add(m.key);
        let patch = rename_map.get(m.key);
        if (patch) {
          applyPatchToMetaRecord(m, patch);
          stats.mono_updated++;
          mono_changed = true;
        }
        out_mono.push(m);
      }
      for (let [ck, patch] of rename_map.entries()) {
        if (mono_seen.has(ck) || delete_keys.has(ck)) continue;
        let sinfo = shard_info_by_key.get(ck);
        if (!sinfo) continue;
        out_mono.push({
          coords: [Number(sinfo.coords[1]), Number(sinfo.coords[0])],
          country: sinfo.country,
          historical_names: Array.isArray(patch.historical_names) ? patch.historical_names.slice() : [],
          key: ck,
          name: (patch.new_name && String(patch.new_name).trim()) ? String(patch.new_name).trim() : sinfo.name,
          other_names: mergeOtherNamesClean(sinfo.other_names, patch.other_names_add || [], (patch.new_name || sinfo.name), patch.historical_names),
          region_shard: sinfo.proj_code
        });
        stats.mono_inserted++;
        mono_changed = true;
      }
      if (mono_changed) {
        StadesterShardStreamUtils.atomicWriteSync(mono_path, JSON.stringify(out_mono, null, 2));
      }
    }
  }

  if (stats.deleted > 0) {
    guard.recordCommittedDeletions(stats.deleted);
    StadesterShardStreamUtils.atomicWriteSync(del_ledger_p, JSON.stringify({
      baseline_n_start: guard.baseline_count,
      cumulative_deleted: guard.cumulative_deleted,
      last_stage: "pass_b_toponyms",
      last_updated_gmt0: new Date().toISOString()
    }, null, 2));
  }

  console.log(`[ApplyJevToponyms] Applied: ${JSON.stringify(stats)}`);
  return stats;
}

if (require.main === module) {
  let argv = process.argv.slice(2);
  let apply_flag = argv.includes("--apply");
  let patch_arg = argv.find(function (t) { return t.startsWith("--patch-file="); });
  let opts = { apply: apply_flag };
  if (patch_arg) opts.patch_path = patch_arg.slice(13).trim();
  applyToponymPatches(opts);
}

module.exports = { applyToponymPatches, normaliseHistoricalNames };
