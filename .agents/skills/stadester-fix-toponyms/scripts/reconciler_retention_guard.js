//Import modules
let crypto = require("crypto");
let fs = require("fs");
let path = require("path");

//Initialise functions
{
  let BANNED_RATIONALE_RE = /\b(?:density[_\s-]?cliff|density[_\s-]?uniform|isotropic[_\s-]?density|peel[_\s-]?sweep|radial[_\s-]?cull|level[_\s-]?down|thinning|whitelist[_\s-]?sweep)\b/i;
  let BUSY_ERR_CODES = new Set(["EACCES", "EBUSY", "EPERM"]);
  let DEFAULT_POLICY = {
    arm_agent_tripwire_on_violation: false,
    country_epoch_large_baseline: 100,
    country_epoch_min_baseline: 20,
    default_mode: "toponymy_only",
    enabled: true,
    fatal_exit_code: 42,
    max_delete_city_per_job: 25,
    max_delete_city_per_swarm: 100,
    max_delete_meta_per_job: 25,
    max_delete_meta_per_swarm: 100,
    max_merge_city_per_job: 25,
    max_merge_city_per_swarm: 100,
    max_pop_downward_cut_cities_per_job: 50,
    max_pop_downward_cut_cities_per_swarm: 150,
    max_pop_fields_overwrite_per_job: 0,
    max_pop_null_cities_per_job: 40,
    max_pop_null_cities_per_swarm: 150,
    max_pop_year_removals_per_job: 200,
    max_pop_year_removals_per_swarm: 750,
    max_round_label_peel_churn_ratio: 0.30,
    min_country_epoch_large_retention_ratio: 0.95,
    min_country_epoch_retention_ratio: 0.92,
    min_global_city_retention_ratio: 0.99,
    min_panel_active_retention_ratio: 0.92,
    min_region_city_retention_ratio: 0.97,
    require_reason_on_destructive_ops: true,
    retention_epochs: [-8000, -2000, -588, 100, 1000, 1300, 1532, 1800, 1814, 1950, 2025],
    terminate_swarm_on_violation: true
  };

  let reconciler_retention_guard = {
    /**
     * Atomically writes UTF-8 text or Buffer to disk with Windows retry semantics.
     * @alias reconciler_retention_guard.atomicWriteFileSync
     *
     * @param {string} arg0_target_path
     * @param {Buffer|string} arg1_content
     *
     * @returns {number}
     */
    atomicWriteFileSync (arg0_target_path, arg1_content) {
      //Convert from parameters
      let content = arg1_content;
      let target_path = arg0_target_path;

      //Declare local instance variables
      let buf = Buffer.isBuffer(content) ? content : Buffer.from(String(content), "utf8");
      let dir_path = path.dirname(target_path);
      let tmp_path = `${target_path}.tmp.${process.pid}.${Date.now()}`;

      //Function body
      fs.mkdirSync(dir_path, { recursive: true });
      fs.writeFileSync(tmp_path, buf);
      for (let i = 0; i < 12; i++) {
        try {
          fs.renameSync(tmp_path, target_path);
          return buf.length;
        } catch (err) {
          if (!err || !BUSY_ERR_CODES.has(err.code) || i === 11) {
            if (fs.existsSync(tmp_path)) {
              try { fs.unlinkSync(tmp_path); } catch (e) {}
            }
            throw err;
          }
          let until_ms = Date.now() + 20*(i + 1);
          while (Date.now() < until_ms) {}
        }
      }

      //Return statement
      return buf.length;
    },


    /**
     * Scans a visu_dir one shard at a time to build a tamper-evident retention baseline.
     * @alias reconciler_retention_guard.buildRetentionBaseline
     *
     * @param {string} arg0_visu_dir
     * @param {string} arg1_contract_path
     * @param {Object} [arg2_policy]
     *
     * @returns {Object}
     */
    buildRetentionBaseline (arg0_visu_dir, arg1_contract_path, arg2_policy) {
      //Convert from parameters
      let contract_path = arg1_contract_path;
      let policy = (arg2_policy) ? arg2_policy : this.getPolicy({});
      let visu_dir = arg0_visu_dir;

      //Declare local instance variables
      let by_canonical_panel = {};
      let by_country_epoch = {};
      let by_region = {};
      let by_shard = {};
      let epochs = Array.isArray(policy.retention_epochs) ? policy.retention_epochs : DEFAULT_POLICY.retention_epochs;
      let panels = this.loadCanonicalPanels(contract_path);
      let shard_files = fs.existsSync(visu_dir)
        ? fs.readdirSync(visu_dir).filter(function (arg0_f) {
          return arg0_f.endsWith(".json") && !arg0_f.includes("manifest") && arg0_f !== "stadester_sources.json";
        }).sort()
        : [];
      let total_cities = 0;

      //Function body
      for (let i = 0; i < panels.length; i++) {
        let pan = panels[i];
        by_canonical_panel[pan.id] = {
          active_count: 0,
          bbox: pan.bbox,
          region: pan.region,
          year: Number(pan.year)
        };
      }

      for (let i = 0; i < shard_files.length; i++) {
        let sf = shard_files[i];
        let stem = sf.replace(/\.json$/, "").replace(/_\d+$/, "");
        let obj = JSON.parse(fs.readFileSync(path.join(visu_dir, sf), "utf8"));
        let keys = Object.keys(obj);
        let shard_cnt = 0;

        for (let x = 0; x < keys.length; x++) {
          let rec = obj[keys[x]];
          if (!rec || typeof rec !== "object") continue;
          shard_cnt++;
          total_cities++;

          let ctry = String(rec.country || "UNKNOWN");
          let pop = (rec.population && typeof rec.population === "object") ? rec.population : {};
          let coords = Array.isArray(rec.coords) ? rec.coords : null;
          let lat = (coords && coords.length >= 2) ? Number(coords[0]) : NaN;
          let lng = (coords && coords.length >= 2) ? Number(coords[1]) : NaN;

          for (let y = 0; y < epochs.length; y++) {
            let ep = Number(epochs[y]);
            if (this.interpActiveAtEpoch(pop, ep) > 0) {
              if (!by_country_epoch[ctry]) by_country_epoch[ctry] = {};
              let ek = String(ep);
              by_country_epoch[ctry][ek] = (by_country_epoch[ctry][ek] || 0) + 1;
            }
          }

          if (Number.isFinite(lat) && Number.isFinite(lng)) {
            for (let y = 0; y < panels.length; y++) {
              let pan = panels[y];
              let bb = pan.bbox;
              if (lng >= Number(bb[0]) && lng <= Number(bb[1]) && lat >= Number(bb[2]) && lat <= Number(bb[3])) {
                if (this.interpActiveAtEpoch(pop, Number(pan.year)) > 0) {
                  by_canonical_panel[pan.id].active_count++;
                }
              }
            }
          }
        }

        by_shard[sf] = shard_cnt;
        by_region[stem] = (by_region[stem] || 0) + shard_cnt;
        obj = null;
      }

      let baseline = {
        by_canonical_panel: by_canonical_panel,
        by_country_epoch: by_country_epoch,
        by_region: by_region,
        by_shard: by_shard,
        created_at_gmt0: new Date().toISOString(),
        mode: "full",
        retention_epochs: epochs,
        total_cities: total_cities
      };
      baseline.baseline_sha256 = this.computeBaselineSha256(baseline);

      //Return statement
      return baseline;
    },


    /**
     * Builds a lightweight manifest-only baseline when full shards exceed threshold and no baseline file exists yet.
     * @alias reconciler_retention_guard.buildManifestPartialBaseline
     *
     * @param {string} arg0_visu_dir
     * @param {string} arg1_contract_path
     * @param {Object} [arg2_policy]
     *
     * @returns {Object}
     */
    buildManifestPartialBaseline (arg0_visu_dir, arg1_contract_path, arg2_policy) {
      //Convert from parameters
      let contract_path = arg1_contract_path;
      let policy = (arg2_policy) ? arg2_policy : this.getPolicy({});
      let visu_dir = arg0_visu_dir;

      //Declare local instance variables
      let by_canonical_panel = {};
      let by_region = {};
      let by_shard = {};
      let man_path = path.join(visu_dir, "stadester_manifest.json");
      let panels = this.loadCanonicalPanels(contract_path);
      let total_cities = 0;

      //Function body
      for (let i = 0; i < panels.length; i++) {
        let pan = panels[i];
        by_canonical_panel[pan.id] = {
          active_count: 0,
          bbox: pan.bbox,
          region: pan.region,
          year: Number(pan.year)
        };
      }

      if (fs.existsSync(man_path)) {
        try {
          let man = JSON.parse(fs.readFileSync(man_path, "utf8"));
          let regs = Array.isArray(man.regions) ? man.regions : [];
          total_cities = Number(man.total_cities || man.total_entries || 0);
          for (let i = 0; i < regs.length; i++) {
            let reg = regs[i];
            let files = Array.isArray(reg.files) ? reg.files : [];
            if (files.length > 0) {
              let stem = String(files[0]).replace(/\.json$/, "").replace(/_\d+$/, "");
              by_region[stem] = Number(reg.count || 0);
            }
          }
        } catch (e) {}
      }

      let baseline = {
        by_canonical_panel: by_canonical_panel,
        by_country_epoch: {},
        by_region: by_region,
        by_shard: by_shard,
        created_at_gmt0: new Date().toISOString(),
        mode: "manifest_partial",
        partial: true,
        retention_epochs: Array.isArray(policy.retention_epochs) ? policy.retention_epochs : DEFAULT_POLICY.retention_epochs,
        total_cities: total_cities
      };
      baseline.baseline_sha256 = this.computeBaselineSha256(baseline);

      //Return statement
      return baseline;
    },


    /**
     * Checks whether a single metric exceeds a configured ceiling, returning a structured violation if breached.
     * @alias reconciler_retention_guard.checkCeiling
     *
     * @param {string} arg0_category
     * @param {string} arg1_label
     * @param {number} arg2_observed
     * @param {number} arg3_limit
     * @param {Object} arg4_counts
     * @param {Object} arg5_thresholds
     *
     * @returns {Object|null}
     */
    checkCeiling (arg0_category, arg1_label, arg2_observed, arg3_limit, arg4_counts, arg5_thresholds) {
      //Convert from parameters
      let category = arg0_category;
      let counts = arg4_counts;
      let label = arg1_label;
      let limit = Number(arg3_limit);
      let observed = Number(arg2_observed);
      let thresholds = arg5_thresholds;

      //Guard clauses
      if (!Number.isFinite(limit) || observed <= limit)
        return null;

      //Return statement
      return {
        category: category,
        code: "SC-32",
        counts: counts,
        reason: `SC-32 Anti-Mass-Culling violation (${category}): ${label} (${observed}) exceeds hard ceiling (${limit}).`,
        thresholds: thresholds
      };
    },


    /**
     * Clones a retention snapshot object safely for in-memory batch simulation.
     * @alias reconciler_retention_guard.cloneRetentionState
     *
     * @param {Object} arg0_source
     *
     * @returns {Object}
     */
    cloneRetentionState (arg0_source) {
      //Convert from parameters
      let src = (arg0_source) ? arg0_source : {};

      //Declare local instance variables
      let out_country_epoch = {};
      let out_panels = {};
      let src_ce = (src.by_country_epoch && typeof src.by_country_epoch === "object") ? src.by_country_epoch : {};
      let src_panels = (src.by_canonical_panel && typeof src.by_canonical_panel === "object") ? src.by_canonical_panel : {};

      //Function body
      for (let ctry of Object.keys(src_ce)) {
        out_country_epoch[ctry] = Object.assign({}, src_ce[ctry]);
      }
      for (let pid of Object.keys(src_panels)) {
        out_panels[pid] = Object.assign({}, src_panels[pid]);
      }

      //Return statement
      return {
        by_canonical_panel: out_panels,
        by_country_epoch: out_country_epoch,
        by_region: Object.assign({}, src.by_region || {}),
        total_cities: Number(src.total_cities || 0)
      };
    },


    /**
     * Applies committed job deltas onto engine_state cumulative totals and live retention counters.
     * @alias reconciler_retention_guard.commitLiveDeltas
     *
     * @param {Object} arg0_engine_state
     * @param {string} arg1_swarm_id
     * @param {Object} [arg2_job_counts]
     * @param {Object} [arg3_retention_delta]
     * @param {Object} [arg4_baseline]
     */
    commitLiveDeltas (arg0_engine_state, arg1_swarm_id, arg2_job_counts, arg3_retention_delta, arg4_baseline) {
      //Convert from parameters
      let baseline = arg4_baseline;
      let delta = arg3_retention_delta;
      let engine_state = arg0_engine_state;
      let job_counts = arg2_job_counts;
      let swarm_id = String(arg1_swarm_id || "unknown");

      //Guard clauses
      if (!engine_state || typeof engine_state !== "object") return;

      //Function body
      if (!engine_state.swarm_destructive_totals || typeof engine_state.swarm_destructive_totals !== "object") {
        engine_state.swarm_destructive_totals = {};
      }
      if (job_counts) {
        let cur = engine_state.swarm_destructive_totals[swarm_id] || {
          delete_city: 0,
          delete_meta: 0,
          merge_city: 0,
          pop_downward_cut_cities: 0,
          pop_null_cities: 0,
          pop_year_removals: 0
        };
        cur.delete_city += Number(job_counts.delete_city || 0);
        cur.delete_meta += Number(job_counts.delete_meta || 0);
        cur.merge_city += Number(job_counts.merge_city || 0);
        cur.pop_downward_cut_cities += Number(job_counts.pop_downward_cut_cities || 0);
        cur.pop_null_cities += Number(job_counts.pop_null_cities || 0);
        cur.pop_year_removals += Number(job_counts.pop_year_removals || 0);
        engine_state.swarm_destructive_totals[swarm_id] = cur;
      }

      if (delta) {
        if (!engine_state.retention_live || typeof engine_state.retention_live !== "object") {
          engine_state.retention_live = this.cloneRetentionState(baseline);
        }
        let rl = engine_state.retention_live;
        rl.total_cities = Math.max(0, Number(rl.total_cities || 0) + Number(delta.total_cities || 0));
        for (let reg of Object.keys(delta.by_region || {})) {
          rl.by_region[reg] = Math.max(0, Number(rl.by_region[reg] || 0) + Number(delta.by_region[reg] || 0));
        }
        for (let ctry of Object.keys(delta.by_country_epoch || {})) {
          if (!rl.by_country_epoch[ctry]) rl.by_country_epoch[ctry] = {};
          for (let ek of Object.keys(delta.by_country_epoch[ctry])) {
            rl.by_country_epoch[ctry][ek] = Math.max(
              0,
              Number(rl.by_country_epoch[ctry][ek] || 0) + Number(delta.by_country_epoch[ctry][ek] || 0)
            );
          }
        }
        for (let pid of Object.keys(delta.by_canonical_panel || {})) {
          if (!rl.by_canonical_panel[pid]) rl.by_canonical_panel[pid] = { active_count: 0 };
          rl.by_canonical_panel[pid].active_count = Math.max(
            0,
            Number(rl.by_canonical_panel[pid].active_count || 0) + Number(delta.by_canonical_panel[pid] || 0)
          );
        }
      }
    },


    /**
     * Computes deterministic SHA-256 over canonical baseline retention fields.
     * @alias reconciler_retention_guard.computeBaselineSha256
     *
     * @param {Object} arg0_baseline_obj
     *
     * @returns {string}
     */
    computeBaselineSha256 (arg0_baseline_obj) {
      //Convert from parameters
      let b = (arg0_baseline_obj) ? arg0_baseline_obj : {};

      //Declare local instance variables
      let canonical = {
        by_canonical_panel: b.by_canonical_panel || {},
        by_country_epoch: b.by_country_epoch || {},
        by_region: b.by_region || {},
        by_shard: b.by_shard || {},
        retention_epochs: b.retention_epochs || [],
        total_cities: Number(b.total_cities || 0)
      };

      //Return statement
      return crypto.createHash("sha256").update(JSON.stringify(canonical)).digest("hex");
    },


    /**
     * Computes destructive-op counts for a single diff payload.
     * @alias reconciler_retention_guard.countPayloadOps
     *
     * @param {Object} arg0_body
     *
     * @returns {Object}
     */
    countPayloadOps (arg0_body) {
      //Convert from parameters
      let body = (arg0_body) ? arg0_body : {};

      //Declare local instance variables
      let delete_city = 0;
      let delete_meta = 0;
      let merge_city = 0;
      let meta_ops = Array.isArray(body.meta_ops) ? body.meta_ops : [];
      let missing_reason_ops = [];
      let pop_fields_overwrite = 0;
      let pop_null_keys = new Set();
      let pop_year_removals = 0;
      let shard_ops = Array.isArray(body.shard_ops) ? body.shard_ops : [];

      //Function body
      for (let i = 0; i < shard_ops.length; i++) {
        let op = shard_ops[i] || {};
        let op_t = String(op.op || "");
        let op_reason = String(op.reason || body.reason || "").trim();
        let rk = String(op.key || "");

        if (op_t === "delete_city") {
          delete_city++;
          if (!op_reason) missing_reason_ops.push({ key: rk, op: op_t });
        } else if (op_t === "merge_city") {
          merge_city++;
        } else if (op_t === "patch_fields") {
          let flds = (op.fields && typeof op.fields === "object") ? op.fields : {};
          if (Object.prototype.hasOwnProperty.call(flds, "population")) {
            pop_fields_overwrite++;
          }
        } else if (op_t === "patch_population") {
          let yrs = (op.years && typeof op.years === "object") ? op.years : {};
          let y_keys = Object.keys(yrs);
          let has_null_or_zero = false;
          for (let x = 0; x < y_keys.length; x++) {
            let yv = yrs[y_keys[x]];
            if (yv === null || Number(yv) <= 0) {
              pop_year_removals++;
              has_null_or_zero = true;
            }
          }
          if (has_null_or_zero) {
            if (rk) pop_null_keys.add(rk);
            if (!op_reason) missing_reason_ops.push({ key: rk, op: op_t });
          }
        }
      }

      for (let i = 0; i < meta_ops.length; i++) {
        let mop = meta_ops[i] || {};
        let mop_t = String(mop.op || "");
        let mop_reason = String(mop.reason || body.reason || "").trim();
        if (mop_t === "delete_meta") {
          delete_meta++;
          if (!mop_reason) missing_reason_ops.push({ key: String(mop.key || ""), op: mop_t });
        }
      }

      //Return statement
      return {
        delete_city: delete_city,
        delete_meta: delete_meta,
        merge_city: merge_city,
        missing_reason_ops: missing_reason_ops,
        pop_downward_cut_cities: 0,
        pop_fields_overwrite: pop_fields_overwrite,
        pop_null_cities: pop_null_keys.size,
        pop_year_removals: pop_year_removals
      };
    },


    /**
     * Computes cumulative size in bytes of shard JSON files inside visu_dir.
     * @alias reconciler_retention_guard.getVisuShardsTotalBytes
     *
     * @param {string} arg0_visu_dir
     *
     * @returns {number}
     */
    getVisuShardsTotalBytes (arg0_visu_dir) {
      //Convert from parameters
      let visu_dir = arg0_visu_dir;

      //Guard clauses
      if (!visu_dir || !fs.existsSync(visu_dir)) return 0;

      //Declare local instance variables
      let files = fs.readdirSync(visu_dir);
      let total = 0;

      //Function body
      for (let i = 0; i < files.length; i++) {
        let f = files[i];
        if (!f.endsWith(".json") || f.includes("manifest") || f === "stadester_sources.json") continue;
        try {
          total += fs.statSync(path.join(visu_dir, f)).size;
        } catch (e) {}
      }

      //Return statement
      return total;
    },


    /**
     * Reads all unresolved SC-32 violation records from invariant_violations.jsonl.
     * @alias reconciler_retention_guard.getUnresolvedViolations
     *
     * @param {string} arg0_state_dir
     *
     * @returns {Array<Object>}
     */
    getUnresolvedViolations (arg0_state_dir) {
      //Convert from parameters
      let state_dir = arg0_state_dir;

      //Declare local instance variables
      let out = [];
      let vpath = path.join(state_dir, "invariant_violations.jsonl");

      //Guard clauses
      if (!state_dir || !fs.existsSync(vpath)) return out;

      //Function body
      let lines = fs.readFileSync(vpath, "utf8").split(/\r?\n/);
      for (let i = 0; i < lines.length; i++) {
        let ln = lines[i].trim();
        if (!ln) continue;
        try {
          let rec = JSON.parse(ln);
          if (rec && rec.acknowledged !== true) out.push(rec);
        } catch (e) {}
      }

      //Return statement
      return out;
    },


    /**
     * Returns normalised anti_culling policy merged with defaults.
     * @alias reconciler_retention_guard.getPolicy
     *
     * @param {Object} [arg0_config]
     *
     * @returns {Object}
     */
    getPolicy (arg0_config) {
      //Convert from parameters
      let cfg = (arg0_config && typeof arg0_config === "object") ? arg0_config : {};
      let raw = (cfg.anti_culling && typeof cfg.anti_culling === "object") ? cfg.anti_culling : {};

      //Return statement
      return Object.assign({}, DEFAULT_POLICY, raw);
    },


    /**
     * Evaluates Dataview-exact active population at a given epoch (max_gap = 200 yr AD, 2000 yr BC).
     * @alias reconciler_retention_guard.interpActiveAtEpoch
     *
     * @param {Object} arg0_pop_obj
     * @param {number} arg1_year
     *
     * @returns {number}
     */
    interpActiveAtEpoch (arg0_pop_obj, arg1_year) {
      //Convert from parameters
      let pop_obj = (arg0_pop_obj && typeof arg0_pop_obj === "object") ? arg0_pop_obj : {};
      let target_yr = Number(arg1_year);

      //Guard clauses
      if (!Number.isFinite(target_yr)) return 0;

      //Declare local instance variables
      let keys = Object.keys(pop_obj);
      let max_gap = target_yr > 0 ? 200 : 2000;
      let pts = [];

      //Function body
      if (pop_obj[String(target_yr)] !== undefined && Number(pop_obj[String(target_yr)]) > 0) {
        return Number(pop_obj[String(target_yr)]);
      }

      for (let i = 0; i < keys.length; i++) {
        let y = Number(keys[i]);
        let v = Number(pop_obj[keys[i]]);
        if (Number.isFinite(y) && Number.isFinite(v) && v > 0) {
          pts.push([y, v]);
        }
      }
      if (pts.length === 0) return 0;

      pts.sort(function (arg0_a, arg1_b) { return arg0_a[0] - arg1_b[0]; });
      if (target_yr < pts[0][0] || target_yr > pts[pts.length - 1][0]) return 0;

      for (let i = 1; i < pts.length; i++) {
        if (pts[i][0] >= target_yr) {
          let y0 = pts[i - 1][0];
          let y1 = pts[i][0];
          if ((y1 - y0) > max_gap) return 0;
          let p0 = pts[i - 1][1];
          let p1 = pts[i][1];
          return Math.round(p0 + (p1 - p0)*(target_yr - y0)/(y1 - y0));
        }
      }

      //Return statement
      return 0;
    },


    /**
     * Loads canonical panels array from STEERING_CONTRACT.json5 safely.
     * @alias reconciler_retention_guard.loadCanonicalPanels
     *
     * @param {string} arg0_contract_path
     *
     * @returns {Array<Object>}
     */
    loadCanonicalPanels (arg0_contract_path) {
      //Convert from parameters
      let contract_path = arg0_contract_path;

      //Guard clauses
      if (!contract_path || !fs.existsSync(contract_path)) return [];

      //Function body
      try {
        let parsed = JSON.parse(fs.readFileSync(contract_path, "utf8"));
        return Array.isArray(parsed.canonical_panels) ? parsed.canonical_panels : [];
      } catch (e) {
        return [];
      }
    },


    /**
     * Loads and SHA-verifies retention_baseline.json, or builds an initial baseline safely.
     * @alias reconciler_retention_guard.loadOrInitBaseline
     *
     * @param {string} arg0_state_dir
     * @param {Object} arg1_config
     * @param {Object} [arg2_options]
     *
     * @returns {Object}
     */
    loadOrInitBaseline (arg0_state_dir, arg1_config, arg2_options) {
      //Convert from parameters
      let config = (arg1_config) ? arg1_config : {};
      let options = (arg2_options) ? arg2_options : {};
      let state_dir = arg0_state_dir;

      //Declare local instance variables
      let baseline_path = path.join(state_dir, "retention_baseline.json");
      let contract_path = config.paths && config.paths.steering_contract_path;
      let policy = this.getPolicy(config);
      let visu_dir = config.paths && config.paths.visu_dir;

      //Function body
      if (fs.existsSync(baseline_path)) {
        try {
          let parsed = JSON.parse(fs.readFileSync(baseline_path, "utf8"));
          let expected_sha = this.computeBaselineSha256(parsed);
          if (parsed.baseline_sha256 !== expected_sha) {
            return {
              baseline: parsed,
              ok: false,
              reason: `SC-32 TAMPER ALERT: retention_baseline.json checksum mismatch (${parsed.baseline_sha256} !== ${expected_sha})`,
              tampered: true
            };
          }
          if (!(options.force_full_scan && parsed.mode !== "full")) {
            return { baseline: parsed, ok: true, partial: Boolean(parsed.partial), tampered: false };
          }
        } catch (err) {
          return {
            baseline: null,
            ok: false,
            reason: `SC-32 TAMPER ALERT: corrupt retention_baseline.json (${err.message})`,
            tampered: true
          };
        }
      }

      if (options.allow_build === false) {
        return { baseline: null, ok: false, reason: "Missing retention_baseline.json", tampered: false };
      }

      let total_bytes = this.getVisuShardsTotalBytes(visu_dir);
      let can_full_sync = Boolean(options.force_full_scan) || (total_bytes > 0 && total_bytes <= 25*1024*1024);

      if (can_full_sync) {
        let built = this.buildRetentionBaseline(visu_dir, contract_path, policy);
        this.atomicWriteFileSync(baseline_path, JSON.stringify(built, null, 2));
        return { baseline: built, ok: true, partial: false, tampered: false };
      }

      let partial_baseline = this.buildManifestPartialBaseline(visu_dir, contract_path, policy);
      return { baseline: partial_baseline, ok: true, partial: true, tampered: false };
    },


    /**
     * Reads anti_cull_tripwire.json safely and normalises v1 flat or v2 per-conversation layout.
     * @alias reconciler_retention_guard.readTripwireStore
     *
     * @param {string} arg0_state_dir
     *
     * @returns {{ by_conversation: Object, unattributed: Object|null, version: number }}
     */
    readTripwireStore (arg0_state_dir) {
      //Convert from parameters
      let state_dir = arg0_state_dir;

      //Declare local instance variables
      let empty_store = { by_conversation: {}, unattributed: null, version: 2 };
      let tripwire_path = state_dir ? path.join(state_dir, "anti_cull_tripwire.json") : "";

      //Guard clauses
      if (!tripwire_path || !fs.existsSync(tripwire_path)) return empty_store;

      //Function body
      try {
        let parsed = JSON.parse(fs.readFileSync(tripwire_path, "utf8"));
        if (!parsed || typeof parsed !== "object") return empty_store;

        if (parsed.version === 2 && parsed.by_conversation && typeof parsed.by_conversation === "object") {
          return {
            by_conversation: parsed.by_conversation,
            unattributed: (parsed.unattributed && typeof parsed.unattributed === "object") ? parsed.unattributed : null,
            version: 2
          };
        }

        //Migrate legacy v1 flat tripwire object seamlessly
        if (typeof parsed.active === "boolean") {
          let store = { by_conversation: {}, unattributed: null, version: 2 };
          let cid = String(parsed.conversation_id || "").trim();
          if (cid) {
            store.by_conversation[cid] = parsed;
          } else if (parsed.active === true) {
            store.unattributed = parsed;
          }
          return store;
        }
      } catch (e) {
        return empty_store;
      }

      //Return statement
      return empty_store;
    },


    /**
     * Records an immutable SC-32 violation entry and arms anti_cull_tripwire.json.
     * @alias reconciler_retention_guard.recordViolationAndTripwire
     *
     * @param {string} arg0_state_dir
     * @param {Object} arg1_violation_record
     * @param {Object} [arg2_options]
     *
     * @returns {Object}
     */
    recordViolationAndTripwire (arg0_state_dir, arg1_violation_record, arg2_options) {
      //Convert from parameters
      let options = (arg2_options) ? arg2_options : {};
      let state_dir = arg0_state_dir;
      let vrec = (arg1_violation_record) ? arg1_violation_record : {};

      //Declare local instance variables
      let now_iso = new Date().toISOString();
      let now_ms = Date.now();
      let record = Object.assign({
        acknowledged: false,
        category: "mass_culling",
        counts: {},
        job_id: "",
        penalty: "SWARM_BLACKLISTED_LEASE_REVOKED_CERTIFICATION_LOCKED_AGENT_TERMINATED",
        reason: "SC-32 Anti-Mass-Culling invariant violated.",
        source: "reconciler",
        swarm_id: "unknown",
        thresholds: {},
        ts: now_iso,
        violation_code: "SC-32"
      }, vrec);
      let violations_path = path.join(state_dir, "invariant_violations.jsonl");

      //Function body
      fs.mkdirSync(state_dir, { recursive: true });
      fs.appendFileSync(violations_path, `${JSON.stringify(record)}\n`, "utf8");

      if (options.arm_tripwire !== false) {
        let store = this.readTripwireStore(state_dir);
        let conv_id = String(options.conversation_id || record.conversation_id || "").trim();
        let tripwire = {
          active: true,
          category: record.category,
          conversation_id: conv_id,
          fatal_exit_code: Number(options.fatal_exit_code || 42),
          job_id: record.job_id,
          last_user_input: String(options.last_user_input || ""),
          penalty: record.penalty,
          reason: record.reason,
          source: record.source,
          swarm_id: record.swarm_id,
          triggered_at_gmt0: now_iso,
          triggered_at_ms: now_ms,
          violation_code: "SC-32"
        };

        if (conv_id) {
          store.by_conversation[conv_id] = tripwire;
        } else {
          store.unattributed = tripwire;
        }
        this.writeTripwireStore(state_dir, store);
      }

      //Return statement
      return record;
    },


    /**
     * Simulates Stage-2 pre-mutation batch effects (gap injection, downward cuts, retention floors) before shard writes.
     * @alias reconciler_retention_guard.simulateAndValidateBatch
     *
     * @param {Array<Object>} arg0_job_entries
     * @param {Object} arg1_baseline
     * @param {Object} arg2_engine_state
     * @param {Object} arg3_config
     *
     * @returns {{ ok: boolean, projected_deltas_by_job: Map<string, Object>, violations_by_job: Map<string, Object> }}
     */
    simulateAndValidateBatch (arg0_job_entries, arg1_baseline, arg2_engine_state, arg3_config) {
      //Convert from parameters
      let baseline = (arg1_baseline) ? arg1_baseline : { by_canonical_panel: {}, by_country_epoch: {}, by_region: {}, total_cities: 0 };
      let config = (arg3_config) ? arg3_config : {};
      let engine_state = (arg2_engine_state) ? arg2_engine_state : {};
      let job_entries = Array.isArray(arg0_job_entries) ? arg0_job_entries : [];

      //Declare local instance variables
      let contract_path = config.paths && config.paths.steering_contract_path;
      let epochs = Array.isArray(this.getPolicy(config).retention_epochs)
        ? this.getPolicy(config).retention_epochs
        : DEFAULT_POLICY.retention_epochs;
      let panels = this.loadCanonicalPanels(contract_path);
      let policy = this.getPolicy(config);
      let projected_deltas_by_job = new Map();
      let sim_retention = this.cloneRetentionState(engine_state.retention_live || baseline);
      let sim_totals = {};
      let violations_by_job = new Map();

      //Guard clauses
      if (!policy.enabled) {
        return { ok: true, projected_deltas_by_job: projected_deltas_by_job, violations_by_job: violations_by_job };
      }

      //Function body
      let existing_totals = (engine_state.swarm_destructive_totals && typeof engine_state.swarm_destructive_totals === "object")
        ? engine_state.swarm_destructive_totals
        : {};
      for (let sid of Object.keys(existing_totals)) {
        sim_totals[sid] = Object.assign({}, existing_totals[sid]);
      }

      for (let i = 0; i < job_entries.length; i++) {
        let entry = job_entries[i];
        let jid = entry.job_id;
        let sid = String(entry.swarm_id || "unknown");
        let muts = Array.isArray(entry.mutations) ? entry.mutations : [];
        let base_counts = entry.preflight_counts || {
          delete_city: 0,
          delete_meta: 0,
          merge_city: 0,
          pop_downward_cut_cities: 0,
          pop_null_cities: 0,
          pop_year_removals: 0
        };

        let delta_ce = {};
        let delta_panels = {};
        let delta_region = {};
        let delta_total = 0;
        let hidden_null_keys = new Set();
        let hidden_year_removals = 0;
        let downward_cut_keys = new Set();
        let sim_deletes = 0;

        for (let x = 0; x < muts.length; x++) {
          let m = muts[x];
          let before_rec = m.before_rec;
          let after_rec = m.after_rec;
          let stem = m.stem || String(m.shard || "").replace(/\.json$/, "").replace(/_\d+$/, "");

          if (before_rec && !after_rec) {
            delta_total--;
            delta_region[stem] = (delta_region[stem] || 0) - 1;
            if (m.is_delete) sim_deletes++;
          } else if (!before_rec && after_rec) {
            delta_total++;
            delta_region[stem] = (delta_region[stem] || 0) + 1;
          }

          let ctry = String((before_rec && before_rec.country) || (after_rec && after_rec.country) || "UNKNOWN");
          let before_pop = (before_rec && before_rec.population && typeof before_rec.population === "object") ? before_rec.population : {};
          let after_pop = (after_rec && after_rec.population && typeof after_rec.population === "object") ? after_rec.population : {};

          // Detect explicit or gap-induced deactivation across canonical epochs and >50% downward slashes
          let lost_epoch_for_city = false;
          for (let y = 0; y < epochs.length; y++) {
            let ep = Number(epochs[y]);
            let ek = String(ep);
            let bv = this.interpActiveAtEpoch(before_pop, ep);
            let av = after_rec ? this.interpActiveAtEpoch(after_pop, ep) : 0;

            if (bv > 0 && av <= 0) {
              if (!delta_ce[ctry]) delta_ce[ctry] = {};
              delta_ce[ctry][ek] = (delta_ce[ctry][ek] || 0) - 1;
              if (after_rec) lost_epoch_for_city = true;
            } else if (bv <= 0 && av > 0) {
              if (!delta_ce[ctry]) delta_ce[ctry] = {};
              delta_ce[ctry][ek] = (delta_ce[ctry][ek] || 0) + 1;
            } else if (after_rec && bv > 0 && av > 0 && av < bv*0.5) {
              downward_cut_keys.add(m.key);
            }
          }

          if (after_rec) {
            let b_yrs = Object.keys(before_pop);
            for (let y = 0; y < b_yrs.length; y++) {
              let yk = b_yrs[y];
              let bv_raw = Number(before_pop[yk] || 0);
              let av_raw = Object.prototype.hasOwnProperty.call(after_pop, yk) ? Number(after_pop[yk] || 0) : 0;
              if (bv_raw > 0 && av_raw <= 0) {
                hidden_year_removals++;
                lost_epoch_for_city = true;
              }
            }
            if (lost_epoch_for_city) hidden_null_keys.add(m.key);
          }

          let b_coords = (before_rec && Array.isArray(before_rec.coords)) ? before_rec.coords : null;
          let a_coords = (after_rec && Array.isArray(after_rec.coords)) ? after_rec.coords : null;
          for (let y = 0; y < panels.length; y++) {
            let pan = panels[y];
            let bb = pan.bbox;
            let py = Number(pan.year);
            let b_in = Boolean(
              before_rec && b_coords && b_coords.length >= 2 &&
              Number(b_coords[1]) >= Number(bb[0]) && Number(b_coords[1]) <= Number(bb[1]) &&
              Number(b_coords[0]) >= Number(bb[2]) && Number(b_coords[0]) <= Number(bb[3]) &&
              this.interpActiveAtEpoch(before_pop, py) > 0
            );
            let a_in = Boolean(
              after_rec && a_coords && a_coords.length >= 2 &&
              Number(a_coords[1]) >= Number(bb[0]) && Number(a_coords[1]) <= Number(bb[1]) &&
              Number(a_coords[0]) >= Number(bb[2]) && Number(a_coords[0]) <= Number(bb[3]) &&
              this.interpActiveAtEpoch(after_pop, py) > 0
            );
            if (b_in && !a_in) delta_panels[pan.id] = (delta_panels[pan.id] || 0) - 1;
            else if (!b_in && a_in) delta_panels[pan.id] = (delta_panels[pan.id] || 0) + 1;
          }
        }

        let job_counts = {
          delete_city: Math.max(Number(base_counts.delete_city || 0), sim_deletes),
          delete_meta: Number(base_counts.delete_meta || 0),
          merge_city: Number(base_counts.merge_city || 0),
          pop_downward_cut_cities: downward_cut_keys.size,
          pop_null_cities: Math.max(Number(base_counts.pop_null_cities || 0), hidden_null_keys.size),
          pop_year_removals: Math.max(Number(base_counts.pop_year_removals || 0), hidden_year_removals)
        };
        let prev_swarm = sim_totals[sid] || {
          delete_city: 0,
          delete_meta: 0,
          merge_city: 0,
          pop_downward_cut_cities: 0,
          pop_null_cities: 0,
          pop_year_removals: 0
        };
        let cum_counts = {
          delete_city: prev_swarm.delete_city + job_counts.delete_city,
          delete_meta: prev_swarm.delete_meta + job_counts.delete_meta,
          merge_city: prev_swarm.merge_city + job_counts.merge_city,
          pop_downward_cut_cities: prev_swarm.pop_downward_cut_cities + job_counts.pop_downward_cut_cities,
          pop_null_cities: prev_swarm.pop_null_cities + job_counts.pop_null_cities,
          pop_year_removals: prev_swarm.pop_year_removals + job_counts.pop_year_removals
        };

        let violation = null;
        violation = violation || this.checkCeiling("job_pop_null_cap", "job.pop_null_cities", job_counts.pop_null_cities, policy.max_pop_null_cities_per_job, job_counts, policy);
        violation = violation || this.checkCeiling("job_pop_year_removals_cap", "job.pop_year_removals", job_counts.pop_year_removals, policy.max_pop_year_removals_per_job, job_counts, policy);
        violation = violation || this.checkCeiling("job_pop_downward_cut_cap", "job.pop_downward_cut_cities", job_counts.pop_downward_cut_cities, policy.max_pop_downward_cut_cities_per_job, job_counts, policy);
        violation = violation || this.checkCeiling("swarm_pop_null_cap", "swarm.pop_null_cities", cum_counts.pop_null_cities, policy.max_pop_null_cities_per_swarm, cum_counts, policy);
        violation = violation || this.checkCeiling("swarm_pop_year_removals_cap", "swarm.pop_year_removals", cum_counts.pop_year_removals, policy.max_pop_year_removals_per_swarm, cum_counts, policy);
        violation = violation || this.checkCeiling("swarm_pop_downward_cut_cap", "swarm.pop_downward_cut_cities", cum_counts.pop_downward_cut_cities, policy.max_pop_downward_cut_cities_per_swarm, cum_counts, policy);

        // Retention floor checks against baseline
        if (!violation && Number(baseline.total_cities || 0) >= 20) {
          let base_tot = Number(baseline.total_cities);
          let next_tot = Number(sim_retention.total_cities || 0) + delta_total;
          let tot_ratio = next_tot/base_tot;
          if (tot_ratio < policy.min_global_city_retention_ratio) {
            violation = {
              category: "global_retention_floor",
              code: "SC-32",
              counts: { baseline: base_tot, projected: next_tot, ratio: Number(tot_ratio.toFixed(4)) },
              reason: `SC-32 Anti-Mass-Culling violation (global_retention_floor): global cities ${next_tot}/${base_tot} (${(tot_ratio*100).toFixed(2)}%) < ${(policy.min_global_city_retention_ratio*100).toFixed(1)}%`,
              thresholds: { min_global_city_retention_ratio: policy.min_global_city_retention_ratio }
            };
          }
        }

        if (!violation) {
          for (let reg of Object.keys(delta_region)) {
            let base_reg = Number((baseline.by_region && baseline.by_region[reg]) || 0);
            if (base_reg < policy.country_epoch_min_baseline) continue;
            let next_reg = Number((sim_retention.by_region && sim_retention.by_region[reg]) || 0) + delta_region[reg];
            let reg_ratio = next_reg/base_reg;
            if (reg_ratio < policy.min_region_city_retention_ratio) {
              violation = {
                category: "region_retention_floor",
                code: "SC-32",
                counts: { baseline: base_reg, projected: next_reg, ratio: Number(reg_ratio.toFixed(4)), region: reg },
                reason: `SC-32 Anti-Mass-Culling violation (region_retention_floor): region '${reg}' ${next_reg}/${base_reg} (${(reg_ratio*100).toFixed(2)}%) < ${(policy.min_region_city_retention_ratio*100).toFixed(1)}%`,
                thresholds: { min_region_city_retention_ratio: policy.min_region_city_retention_ratio }
              };
              break;
            }
          }
        }

        if (!violation) {
          for (let ctry of Object.keys(delta_ce)) {
            let base_ctry_map = (baseline.by_country_epoch && baseline.by_country_epoch[ctry]) ? baseline.by_country_epoch[ctry] : {};
            let sim_ctry_map = (sim_retention.by_country_epoch && sim_retention.by_country_epoch[ctry]) ? sim_retention.by_country_epoch[ctry] : {};
            for (let ek of Object.keys(delta_ce[ctry])) {
              let base_ce = Number(base_ctry_map[ek] || 0);
              if (base_ce < policy.country_epoch_min_baseline) continue;
              let min_ce_ratio = (base_ce >= policy.country_epoch_large_baseline)
                ? policy.min_country_epoch_large_retention_ratio
                : policy.min_country_epoch_retention_ratio;
              let next_ce = Number(sim_ctry_map[ek] || 0) + delta_ce[ctry][ek];
              let ce_ratio = next_ce/base_ce;
              if (ce_ratio < min_ce_ratio) {
                violation = {
                  category: "country_epoch_retention_floor",
                  code: "SC-32",
                  counts: { baseline: base_ce, country: ctry, epoch: Number(ek), projected: next_ce, ratio: Number(ce_ratio.toFixed(4)) },
                  reason: `SC-32 Anti-Mass-Culling violation (country_epoch_retention_floor): ${ctry} @ ${ek} dropped to ${next_ce}/${base_ce} (${(ce_ratio*100).toFixed(2)}%) < ${(min_ce_ratio*100).toFixed(1)}%`,
                  thresholds: { min_country_epoch_retention_ratio: min_ce_ratio }
                };
                break;
              }
            }
            if (violation) break;
          }
        }

        if (!violation) {
          for (let pid of Object.keys(delta_panels)) {
            let base_p = Number((baseline.by_canonical_panel && baseline.by_canonical_panel[pid] && baseline.by_canonical_panel[pid].active_count) || 0);
            if (base_p < policy.country_epoch_min_baseline) continue;
            let cur_p = Number((sim_retention.by_canonical_panel && sim_retention.by_canonical_panel[pid] && sim_retention.by_canonical_panel[pid].active_count) || 0);
            let next_p = cur_p + delta_panels[pid];
            let p_ratio = next_p/base_p;
            if (p_ratio < policy.min_panel_active_retention_ratio) {
              violation = {
                category: "panel_retention_floor",
                code: "SC-32",
                counts: { baseline: base_p, panel: pid, projected: next_p, ratio: Number(p_ratio.toFixed(4)) },
                reason: `SC-32 Anti-Mass-Culling violation (panel_retention_floor): panel '${pid}' ${next_p}/${base_p} (${(p_ratio*100).toFixed(2)}%) < ${(policy.min_panel_active_retention_ratio*100).toFixed(1)}%`,
                thresholds: { min_panel_active_retention_ratio: policy.min_panel_active_retention_ratio }
              };
              break;
            }
          }
        }

        if (violation) {
          violations_by_job.set(jid, violation);
          continue;
        }

        let retention_delta = {
          by_canonical_panel: delta_panels,
          by_country_epoch: delta_ce,
          by_region: delta_region,
          total_cities: delta_total
        };
        sim_totals[sid] = cum_counts;
        this.commitLiveDeltas({ retention_live: sim_retention, swarm_destructive_totals: sim_totals }, sid, null, retention_delta, baseline);
        projected_deltas_by_job.set(jid, { job_counts: job_counts, retention_delta: retention_delta });
      }

      //Return statement
      return {
        ok: violations_by_job.size === 0,
        projected_deltas_by_job: projected_deltas_by_job,
        violations_by_job: violations_by_job
      };
    },


    /**
     * Stage-1 synchronous pre-flight validation executed inside POST /queue/diff before WAL enqueueing.
     * @alias reconciler_retention_guard.validateDiffPreflight
     *
     * @param {Object} arg0_body
     * @param {Object} arg1_engine_state
     * @param {Object} arg2_config
     *
     * @returns {{ job_counts: Object, ok: boolean, violation?: Object }}
     */
    validateDiffPreflight (arg0_body, arg1_engine_state, arg2_config) {
      //Convert from parameters
      let body = (arg0_body) ? arg0_body : {};
      let config = (arg2_config) ? arg2_config : {};
      let engine_state = (arg1_engine_state) ? arg1_engine_state : {};

      //Declare local instance variables
      let counts = this.countPayloadOps(body);
      let policy = this.getPolicy(config);
      let swarm_id = String(body.swarm_id || "unknown");
      let terminated_map = (engine_state.terminated_swarms && typeof engine_state.terminated_swarms === "object")
        ? engine_state.terminated_swarms
        : {};

      //Guard clauses
      if (!policy.enabled)
        return { job_counts: counts, ok: true };

      //Function body
      if (terminated_map[swarm_id]) {
        return {
          job_counts: counts,
          ok: false,
          violation: {
            category: "swarm_already_terminated",
            code: "SWARM_TERMINATED_SC32_MASS_CULLING",
            counts: counts,
            reason: `SWARM_TERMINATED_SC32_MASS_CULLING: Swarm '${swarm_id}' was permanently blacklisted for SC-32 violation (${terminated_map[swarm_id].reason}).`,
            thresholds: policy
          }
        };
      }

      let top_meta_text = `${String(body.description || "")} ${String(body.pass || "")} ${String(body.reason || "")}`;
      if (BANNED_RATIONALE_RE.test(top_meta_text)) {
        return {
          job_counts: counts,
          ok: false,
          violation: {
            category: "banned_culling_rationale",
            code: "SC-32",
            counts: counts,
            reason: `SC-32 Anti-Mass-Culling violation: Prohibited culling/thinning/peel-sweep rationale detected in diff metadata.`,
            thresholds: policy
          }
        };
      }

      if (counts.pop_fields_overwrite > policy.max_pop_fields_overwrite_per_job) {
        return {
          job_counts: counts,
          ok: false,
          violation: {
            category: "patch_fields_population_banned",
            code: "SC-32",
            counts: counts,
            reason: `SC-32 Write-Scope violation: patch_fields replacing 'population' object wholesale is forbidden (${counts.pop_fields_overwrite} ops).`,
            thresholds: { max_pop_fields_overwrite_per_job: policy.max_pop_fields_overwrite_per_job }
          }
        };
      }

      let shard_ops = Array.isArray(body.shard_ops) ? body.shard_ops : [];
      for (let i = 0; i < shard_ops.length; i++) {
        let r_txt = String((shard_ops[i] && shard_ops[i].reason) || "");
        if (r_txt && BANNED_RATIONALE_RE.test(r_txt)) {
          return {
            job_counts: counts,
            ok: false,
            violation: {
              category: "banned_culling_rationale",
              code: "SC-32",
              counts: counts,
              reason: `SC-32 Anti-Mass-Culling violation: Prohibited culling/thinning rationale in op.reason ('${r_txt}').`,
              thresholds: policy
            }
          };
        }
      }

      if (policy.require_reason_on_destructive_ops && counts.missing_reason_ops.length > 0) {
        return {
          job_counts: counts,
          ok: false,
          violation: {
            category: "missing_destructive_op_reason",
            code: "SC-32",
            counts: counts,
            reason: `SC-32 Write-Scope violation: Destructive ops (${counts.missing_reason_ops.length}) require an explicit non-culling 'reason' string.`,
            samples: counts.missing_reason_ops.slice(0, 10),
            thresholds: { require_reason_on_destructive_ops: true }
          }
        };
      }

      let prev = (engine_state.swarm_destructive_totals && engine_state.swarm_destructive_totals[swarm_id]) || {
        delete_city: 0,
        delete_meta: 0,
        merge_city: 0,
        pop_downward_cut_cities: 0,
        pop_null_cities: 0,
        pop_year_removals: 0
      };
      let cum = {
        delete_city: prev.delete_city + counts.delete_city,
        delete_meta: prev.delete_meta + counts.delete_meta,
        merge_city: prev.merge_city + counts.merge_city,
        pop_downward_cut_cities: prev.pop_downward_cut_cities + counts.pop_downward_cut_cities,
        pop_null_cities: prev.pop_null_cities + counts.pop_null_cities,
        pop_year_removals: prev.pop_year_removals + counts.pop_year_removals
      };

      let violation = null;
      violation = violation || this.checkCeiling("job_delete_city_cap", "job.delete_city", counts.delete_city, policy.max_delete_city_per_job, counts, policy);
      violation = violation || this.checkCeiling("job_delete_meta_cap", "job.delete_meta", counts.delete_meta, policy.max_delete_meta_per_job, counts, policy);
      violation = violation || this.checkCeiling("job_merge_city_cap", "job.merge_city", counts.merge_city, policy.max_merge_city_per_job, counts, policy);
      violation = violation || this.checkCeiling("job_pop_null_cap", "job.pop_null_cities", counts.pop_null_cities, policy.max_pop_null_cities_per_job, counts, policy);
      violation = violation || this.checkCeiling("job_pop_year_removals_cap", "job.pop_year_removals", counts.pop_year_removals, policy.max_pop_year_removals_per_job, counts, policy);
      violation = violation || this.checkCeiling("swarm_delete_city_cap", "swarm.delete_city", cum.delete_city, policy.max_delete_city_per_swarm, cum, policy);
      violation = violation || this.checkCeiling("swarm_delete_meta_cap", "swarm.delete_meta", cum.delete_meta, policy.max_delete_meta_per_swarm, cum, policy);
      violation = violation || this.checkCeiling("swarm_merge_city_cap", "swarm.merge_city", cum.merge_city, policy.max_merge_city_per_swarm, cum, policy);
      violation = violation || this.checkCeiling("swarm_pop_null_cap", "swarm.pop_null_cities", cum.pop_null_cities, policy.max_pop_null_cities_per_swarm, cum, policy);
      violation = violation || this.checkCeiling("swarm_pop_year_removals_cap", "swarm.pop_year_removals", cum.pop_year_removals, policy.max_pop_year_removals_per_swarm, cum, policy);

      if (violation) {
        return { job_counts: counts, ok: false, violation: violation };
      }

      //Return statement
      return { job_counts: counts, ok: true };
    },


    /**
     * Prunes expired entries and atomically persists the v2 per-conversation tripwire store.
     * @alias reconciler_retention_guard.writeTripwireStore
     *
     * @param {string} arg0_state_dir
     * @param {Object} arg1_store
     */
    writeTripwireStore (arg0_state_dir, arg1_store) {
      //Convert from parameters
      let state_dir = arg0_state_dir;
      let store = (arg1_store && typeof arg1_store === "object")
        ? arg1_store
        : { by_conversation: {}, unattributed: null, version: 2 };

      //Declare local instance variables
      let by_conv = (store.by_conversation && typeof store.by_conversation === "object")
        ? store.by_conversation
        : {};
      let now_ms = Date.now();
      let pruned_conv = {};
      let tripwire_path = path.join(state_dir, "anti_cull_tripwire.json");
      let unattrib = (store.unattributed && typeof store.unattributed === "object") ? store.unattributed : null;

      //Function body
      for (let cid of Object.keys(by_conv)) {
        let entry = by_conv[cid];
        if (!entry || typeof entry !== "object") continue;
        let age_ms = now_ms - Number(entry.triggered_at_ms || 0);
        if (entry.active === true || age_ms <= 24*3600*1000) {
          pruned_conv[cid] = entry;
        }
      }
      if (unattrib && (unattrib.active !== true || (now_ms - Number(unattrib.triggered_at_ms || 0)) > 60000)) {
        unattrib = null;
      }

      this.atomicWriteFileSync(tripwire_path, JSON.stringify({
        by_conversation: pruned_conv,
        unattributed: unattrib,
        version: 2
      }, null, 2));
    }
  };

  if (require.main !== module) {
    module.exports = { reconciler_retention_guard: reconciler_retention_guard };
  }
}
