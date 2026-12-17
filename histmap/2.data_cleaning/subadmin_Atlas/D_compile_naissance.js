//Import modules
let fs = require("node:fs");
let path = require("node:path");
let readline = require("node:readline");
let { CHUNK_MANIFEST_JSON, extractMapSettingsFast, GLOBAL_SOURCES_JSON } = require(path.join(__dirname, "C_harmonise_helpers.js"));
let { ResourceGuard } = require(path.join(__dirname, "resource_guard.js"));

//Initialise constants
let CITATIONS_CONFIG_JSON = path.join(__dirname, "config", "subadmin_source_citations.json");
let DATAVIEW_ATLAS_DIR = "F:\\Active Projects\\Project 1436 - Dataview\\data\\atlas";
let OUTPUT_DIR = path.resolve(__dirname, "../../../saves");
let OUTPUT_PREFIX = "atlas_adm";

//Initialise functions
{
  let atlas_naissance_compiler = {
    /**
     * Atomically commits a temporary file onto its destination path with Windows lock retry and copy fallback.
     * @alias atlas_naissance_compiler.commitAtomicFile
     *
     * @param {string} arg0_tmp_path
     * @param {string} arg1_dst_path
     *
     * @returns {void}
     */
    commitAtomicFile (arg0_tmp_path, arg1_dst_path) {
      //Convert from parameters
      let dst_path = arg1_dst_path;
      let tmp_path = arg0_tmp_path;

      //Declare local instance variables
      let delay_sab = new Int32Array(new SharedArrayBuffer(4));

      //Function body
      for (let attempt = 0; attempt < 4; attempt++) {
        try {
          fs.renameSync(tmp_path, dst_path);
          return;
        } catch (arg0_err) {
          let code = arg0_err && arg0_err.code;
          if (code === "EPERM" || code === "EBUSY" || code === "EACCES") {
            if (attempt < 3) {
              try { Atomics.wait(delay_sab, 0, 0, 60); } catch (e) {}
              continue;
            }
            fs.copyFileSync(tmp_path, dst_path);
            try { fs.unlinkSync(tmp_path); } catch (e) {}
            return;
          }
          try { fs.unlinkSync(tmp_path); } catch (e) {}
          throw arg0_err;
        }
      }
    },

    /**
     * Emits `<macroregion>_subadmin_sources.json` maps resolved strictly by canonical raw source string
     * (never by stale sequential numeric index) into both `out_dir` and Dataview's atlas directory.
     * @alias atlas_naissance_compiler.emitSubadminSourceMaps
     *
     * @param {string} [arg0_output_dir]
     *
     * @returns {number} Number of macroregion source maps emitted.
     */
    emitSubadminSourceMaps (arg0_output_dir) {
      //Convert from parameters
      let out_dir = arg0_output_dir || OUTPUT_DIR;

      //Guard clauses
      if (!fs.existsSync(GLOBAL_SOURCES_JSON)) return 0;

      //Declare local instance variables
      let cit_by_raw = {};
      let cit_hash_matches = false;
      let cit_id_map = {};
      let dv_exists = fs.existsSync(DATAVIEW_ATLAS_DIR);
      let gen_ts = new Date().toISOString().replace(/\.\d{3}Z$/, "Z");
      let gs_data = JSON.parse(fs.readFileSync(GLOBAL_SOURCES_JSON, "utf8"));
      let id_to_raw = gs_data.sources || {};
      let missing_citations = [];
      let reg_id_map = gs_data.region_source_ids || {};
      let reg_keys = Object.keys(reg_id_map).sort();
      let source_map_dirs = dv_exists ? [out_dir, DATAVIEW_ATLAS_DIR] : [out_dir];

      //Function body
      if (fs.existsSync(CITATIONS_CONFIG_JSON)) {
        let cfg_data = JSON.parse(fs.readFileSync(CITATIONS_CONFIG_JSON, "utf8"));
        cit_by_raw = cfg_data.citations_by_raw_source || {};
        cit_id_map = cfg_data.sources || {};
        cit_hash_matches = Boolean(
          cfg_data.global_source_hash &&
          gs_data.global_source_hash &&
          cfg_data.global_source_hash === gs_data.global_source_hash
        );
      }

      let resolved_global = {};
      let global_keys = Object.keys(id_to_raw).sort(function (a, b) { return parseInt(a, 10) - parseInt(b, 10); });
      for (let gi = 0; gi < global_keys.length; gi++) {
        let k = String(global_keys[gi]);
        let raw_label = String(id_to_raw[k] || "").trim();
        let formatted = cit_by_raw[raw_label];
        if (!formatted && cit_hash_matches && cit_id_map[k]) formatted = cit_id_map[k];
        if (!formatted) {
          formatted = raw_label;
          if (raw_label) missing_citations.push([k, raw_label]);
        }
        resolved_global[k] = formatted;
      }

      if (missing_citations.length > 0) {
        console.warn(
          `[D_compile_naissance] WARNING: ${missing_citations.length} subadmin source(s) lack MLA-9 entries in ` +
          `${path.basename(CITATIONS_CONFIG_JSON)}; falling back to raw labels (first: [${missing_citations[0][0]}] ${missing_citations[0][1]}).`
        );
      }

      for (let ri = 0; ri < reg_keys.length; ri++) {
        let rk = reg_keys[ri];
        let reg_slug = rk.toLowerCase();
        let used_ids = reg_id_map[rk] || [];
        let reg_sources = {};
        for (let ui = 0; ui < used_ids.length; ui++) {
          let k = String(used_ids[ui]);
          let resolved_val = resolved_global[k];
          if (resolved_val !== undefined) reg_sources[k] = resolved_val;
        }
        let payload = {
          citation_format: "MLA-9-Markdown",
          delimiter: ";",
          domain: `atlas_subadmin:${reg_slug}`,
          generated_at_gmt0: gen_ts,
          global_source_hash: gs_data.global_source_hash || undefined,
          schema_version: "2.0",
          sources: reg_sources,
          total_sources: Object.keys(reg_sources).length
        };
        let payload_str = JSON.stringify(payload, null, 2);
        for (let di = 0; di < source_map_dirs.length; di++) {
          let od = source_map_dirs[di];
          fs.mkdirSync(od, { recursive: true });
          let sm_path = path.join(od, `${reg_slug}_subadmin_sources.json`);
          let sm_tmp = `${sm_path}.tmp_${process.pid}`;
          fs.writeFileSync(sm_tmp, payload_str, "utf8");
          this.commitAtomicFile(sm_tmp, sm_path);
        }
      }
      console.log(`[D_compile_naissance] Emitted ${reg_keys.length} <macroregion>_subadmin_sources.json maps to ${source_map_dirs.join(", ")}`);

      //Return statement
      return reg_keys.length;
    },

    /**
     * Removes stale subadmin saves/caches while preserving `atlas_defacto` and `atlas_dejure`.
     * @alias atlas_naissance_compiler.cleanupStaleArtefacts
     *
     * @param {string} arg0_output_dir
     * @param {string} arg1_prefix
     * @param {Array<string>} arg2_written_paths
     */
    cleanupStaleArtefacts (arg0_output_dir, arg1_prefix, arg2_written_paths) {
      let protected_set = new Set(["atlas_defacto", "atlas_dejure", "atlas_defacto.naissance", "atlas_dejure.naissance"]);
      let written_norm = new Set((arg2_written_paths || []).map(function (p) { return path.resolve(p).toLowerCase(); }));
      let esc = String(arg1_prefix || "atlas_adm").replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      let save_pat = new RegExp(`^(?:${esc}\\d*|atlas_subadmin\\d*|atlas_adm[3-9]_[a-z0-9_]+|adm[3-9]_[a-z0-9_]+)\\.naissance(?:\\.tmp_\\d+)?$`, "i");
      let cache_pat = new RegExp(`^(?:${esc}\\d*|atlas_subadmin\\d*|atlas_adm[3-9]_[a-z0-9_]+|adm[3-9]_[a-z0-9_]+)$`, "i");

      let removed = [];
      if (fs.existsSync(arg0_output_dir)) {
        let files = fs.readdirSync(arg0_output_dir).sort();
        for (let i = 0; i < files.length; i++) {
          let fn = files[i];
          let low = fn.toLowerCase();
          if (protected_set.has(low) || low.includes("defacto") || low.includes("dejure")) continue;
          if (!save_pat.test(fn)) continue;
          let fp = path.join(arg0_output_dir, fn);
          if (written_norm.has(path.resolve(fp).toLowerCase())) continue;
          if (fs.statSync(fp).isFile()) {
            fs.unlinkSync(fp);
            removed.push(fp);
          }
        }
      }

      let cache_root = path.join(arg0_output_dir, ".cache");
      if (fs.existsSync(cache_root)) {
        let dirs = fs.readdirSync(cache_root).sort();
        for (let i = 0; i < dirs.length; i++) {
          let dn = dirs[i];
          let low = dn.toLowerCase();
          if (protected_set.has(low) || low.includes("defacto") || low.includes("dejure")) continue;
          if (!cache_pat.test(dn)) continue;
          let dp = path.join(cache_root, dn);
          if (fs.statSync(dp).isDirectory()) {
            fs.rmSync(dp, { force: true, recursive: true });
            removed.push(dp);
          }
        }
      }
      if (removed.length > 0) {
        console.log(`[D_compile_naissance] Cleaned ${removed.length} stale save/cache artefact(s).`);
      }
    },

    /**
     * Streams one or more disjoint chunks into an atomic standalone `.naissance` file.
     * @alias atlas_naissance_compiler.streamChunksToNaissance
     *
     * @returns {Promise<Array<number>>} `[entity_count, keyframe_count, out_bytes]`
     */
    async streamChunksToNaissance (arg0_guard, arg1_out_path, arg2_chunks, arg3_map_settings, arg4_layer_id, arg5_layer_name) {
      let geom_marker = ",\"class_name\":\"GeometryPolygon\"";
      let tmp_path = `${arg1_out_path}.tmp_${process.pid}`;
      let layer_entities = [];
      let next_id = 1;
      let lvl_keyframes = 0;

      let out_fd = fs.openSync(tmp_path, "w");
      arg0_guard.registerHandle(out_fd);
      let write_buf = [];
      let write_len = 0;
      let flushOut = function () {
        if (write_len === 0) return;
        fs.writeSync(out_fd, write_buf.join(""));
        write_buf.length = 0;
        write_len = 0;
      };
      let pushOut = function (arg0_str) {
        write_buf.push(arg0_str);
        write_len += arg0_str.length;
        if (write_len >= 4*1024*1024) flushOut();
      };
      try {
        pushOut("{\n");
        pushOut(`"map_settings":${JSON.stringify(arg3_map_settings)}`);

        for (let ci = 0; ci < arg2_chunks.length; ci++) {
          let [ckey, cmeta] = arg2_chunks[ci];
          let cpath = cmeta.path;
          let expected_cnt = parseInt(cmeta.entity_count, 10);
          lvl_keyframes += parseInt(cmeta.keyframe_count || 0, 10);
          if (!fs.existsSync(cpath)) throw new Error(`Missing chunk file: ${cpath}`);

          let seen_in_chunk = 0;
          let rl = readline.createInterface({
            crlfDelay: Infinity,
            input: fs.createReadStream(cpath, { encoding: "utf8", highWaterMark: 4*1024*1024 })
          });
          for await (let raw_line of rl) {
            let idx = raw_line.indexOf(geom_marker);
            if (idx >= 0 && idx <= 96) {
              let line_body = raw_line.slice(idx).replace(/,\s*$/, "");
              let ent_id = String(next_id++);
              seen_in_chunk++;
              pushOut(`,\n"${ent_id}":{"id":"${ent_id}"${line_body}`);
              layer_entities.push({ class_name: "GeometryPolygon", id: ent_id });
              continue;
            }
            let alt_idx = raw_line.indexOf("{\"class_name\":\"GeometryPolygon\",");
            if (alt_idx >= 0 && alt_idx <= 96) {
              let ent_id = String(next_id++);
              let raw_body = raw_line.slice(alt_idx).replace(/,\s*$/, "");
              let clean_body = raw_body.replace(/,"id":"\d+",(?="metadata":)/, `,"id":"${ent_id}",`);
              seen_in_chunk++;
              pushOut(`,\n"${ent_id}":${clean_body}`);
              layer_entities.push({ class_name: "GeometryPolygon", id: ent_id });
            }
          }
          if (seen_in_chunk !== expected_cnt) {
            throw new Error(`Chunk ${ckey} count mismatch: streamed ${seen_in_chunk}, expected ${expected_cnt}`);
          }
        }

        let lid = String(arg4_layer_id);
        let layer_val = {
          _type: "default",
          entities: layer_entities,
          id: lid,
          metadata: { show_layer_features: true },
          name: arg5_layer_name,
          options: {}
        };
        let layer_obj = {
          class_name: "FeatureLayer",
          id: lid,
          metadata: { show_layer_features: true },
          type: "feature",
          value: JSON.stringify(layer_val)
        };
        pushOut(`,\n"${lid}":${JSON.stringify(layer_obj)}\n}`);
        flushOut();
        fs.closeSync(out_fd);
        out_fd = null;
        fs.renameSync(tmp_path, arg1_out_path);
      } finally {
        if (out_fd !== null) {
          try { fs.closeSync(out_fd); } catch (e) {}
        }
        if (fs.existsSync(tmp_path)) {
          try { fs.unlinkSync(tmp_path); } catch (e) {}
        }
      }

      //Return statement
      return [next_id - 1, lvl_keyframes, fs.statSync(arg1_out_path).size];
    },

    /**
     * Compiles unified `atlas_adm{1,2}.naissance` and per-macroregion `atlas_adm3_<slug>.naissance` files.
     * @alias atlas_naissance_compiler.compileNaissance
     *
     * @param {string} [arg0_output_dir]
     * @param {string} [arg1_prefix="atlas_adm"]
     *
     * @returns {Promise<Array<string>>}
     */
    async compileNaissance (arg0_output_dir, arg1_prefix) {
      let out_dir = arg0_output_dir || OUTPUT_DIR;
      let prefix = arg1_prefix || OUTPUT_PREFIX;
      let t0 = Date.now();

      if (!fs.existsSync(CHUNK_MANIFEST_JSON)) {
        throw new Error(`Missing chunk manifest: ${CHUNK_MANIFEST_JSON} (run C_harmonise_and_join.js first)`);
      }
      let manifest = JSON.parse(fs.readFileSync(CHUNK_MANIFEST_JSON, "utf8"));
      let chunks = manifest.chunks || {};
      if (Object.keys(chunks).length === 0) throw new Error(`No chunks listed in ${CHUNK_MANIFEST_JSON}`);

      fs.mkdirSync(out_dir, { recursive: true });
      let map_settings = extractMapSettingsFast();
      let base_layer_id = 90000000001;

      let by_level = new Map();
      for (let [ckey, cmeta] of Object.entries(chunks)) {
        let lvl = parseInt(cmeta.adm_level, 10);
        if (!by_level.has(lvl)) by_level.set(lvl, []);
        by_level.get(lvl).push([ckey, cmeta]);
      }

      let written_paths = [];
      let total_entities = 0;
      let total_keyframes = 0;
      let total_bytes = 0;
      let guard = new ResourceGuard("D_compile_naissance").enter();

      let runPool = async function (arg0_jobs, arg1_concurrency, arg2_fn) {
        let idx = 0;
        let workers = [];
        let n_w = Math.min(arg1_concurrency, arg0_jobs.length);
        for (let wi = 0; wi < n_w; wi++) {
          workers.push((async function () {
            while (idx < arg0_jobs.length) {
              let cur_i = idx++;
              await arg2_fn(arg0_jobs[cur_i], cur_i);
            }
          })());
        }
        await Promise.all(workers);
      };

      try {
        let lvls = Array.from(by_level.keys()).sort(function (a, b) { return a - b; });
        let jobs = [];
        for (let li = 0; li < lvls.length; li++) {
          let adm_lvl = lvls[li];
          let level_chunks = by_level.get(adm_lvl).sort(function (a, b) {
            return String(a[1].region).localeCompare(String(b[1].region));
          });
          if (adm_lvl <= 2) {
            jobs.push({
              adm_lvl: adm_lvl,
              chunks: level_chunks,
              label: `L${adm_lvl}`,
              lid: String(base_layer_id + adm_lvl),
              lname: `Subadministrative Divisions — Admin Level ${adm_lvl}`,
              out_path: path.join(out_dir, `${prefix}${adm_lvl}.naissance`)
            });
          } else {
            for (let ri = 0; ri < level_chunks.length; ri++) {
              let [ckey, cmeta] = level_chunks[ri];
              let reg_name = String(cmeta.region).toUpperCase();
              jobs.push({
                adm_lvl: adm_lvl,
                chunks: [[ckey, cmeta]],
                label: `L${adm_lvl} (${reg_name})`,
                lid: String(base_layer_id + adm_lvl*100 + ri + 1),
                lname: `Subadministrative Divisions — Admin Level ${adm_lvl} (${reg_name})`,
                out_path: path.join(out_dir, `${prefix}${adm_lvl}_${reg_name.toLowerCase()}.naissance`)
              });
            }
          }
        }
        let job_results = new Array(jobs.length);
        let self = this;
        await runPool(jobs, 6, async function (arg0_job, arg1_ji) {
          let t_j = Date.now();
          let [n_ent, n_kf, j_bytes] = await self.streamChunksToNaissance(guard, arg0_job.out_path, arg0_job.chunks, map_settings, arg0_job.lid, arg0_job.lname);
          job_results[arg1_ji] = [arg0_job.out_path, n_ent, n_kf, j_bytes, ((Date.now() - t_j)/1000.0).toFixed(2), arg0_job.label, arg0_job.adm_lvl, arg0_job.chunks.length];
        });
        for (let ji = 0; ji < job_results.length; ji++) {
          let [op, n_ent, n_kf, j_bytes, sec_s, lbl, alvl, n_ck] = job_results[ji];
          written_paths.push(op);
          total_entities += n_ent;
          total_keyframes += n_kf;
          total_bytes += j_bytes;
          let msg = (alvl <= 2) ? `composited ${n_ck} chunks into ${op}` : `streamed chunk into ${op}`;
          console.log(`[D_compile_naissance] ${lbl}: ${msg} in ${sec_s}s (entities=${n_ent}, keyframes=${n_kf}, size=${(j_bytes/1048576.0).toFixed(2)} MB)`);
        }
      } finally {
        guard.exit();
      }

      this.cleanupStaleArtefacts(out_dir, prefix, written_paths);

      let dv_exists = fs.existsSync(DATAVIEW_ATLAS_DIR);
      if (dv_exists) {
        let self_ref = this;
        let copy_list = written_paths.filter(function (arg0_fp) {
          let fname = path.basename(arg0_fp).toLowerCase();
          return !fname.includes("defacto") && !fname.includes("dejure");
        });
        await runPool(copy_list, 6, async function (arg0_src) {
          let dst_fp = path.join(DATAVIEW_ATLAS_DIR, path.basename(arg0_src));
          let tmp_dst = `${dst_fp}.tmp_${process.pid}`;
          await fs.promises.copyFile(arg0_src, tmp_dst);
          self_ref.commitAtomicFile(tmp_dst, dst_fp);
        });
        console.log(`[D_compile_naissance] Mirrored ${copy_list.length} subadmin .naissance files to ${DATAVIEW_ATLAS_DIR}`);
      }

      this.emitSubadminSourceMaps(out_dir);

      console.log(
        `[D_compile_naissance] ALL DONE: ${written_paths.length} files (${Object.keys(chunks).length} chunks) in ` +
        `${((Date.now() - t0)/1000.0).toFixed(2)}s: total_entities=${total_entities}, total_keyframes=${total_keyframes}, ` +
        `total_size=${(total_bytes/1048576.0).toFixed(2)} MB`
      );

      //Return statement
      return written_paths;
    }
  };

  if (typeof global !== "undefined") global.atlas_naissance_compiler = atlas_naissance_compiler;
  if (typeof module !== "undefined" && module.exports) module.exports = atlas_naissance_compiler;
  if (require.main === module) {
    if (process.argv.includes("--sources-only")) {
      atlas_naissance_compiler.emitSubadminSourceMaps();
    } else {
      atlas_naissance_compiler.compileNaissance().catch(function (err) {
        console.error(err);
        process.exit(1);
      });
    }
  }
}
