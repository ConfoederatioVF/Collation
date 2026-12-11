//Import modules
let fs = require("fs");
let path = require("path");
let { reconciler_retention_guard } = require("./reconciler_retention_guard");
let { reconciler_stream_patcher } = require("./reconciler_stream_patcher");

//Initialise functions
{
  let BUSY_ERR_CODES = new Set(["EACCES", "EBUSY", "EPERM"]);

  let reconciler_diff_engine = {
    /**
     * Atomically writes a Buffer or UTF-8 string to disk with Windows-safe rename retries.
     * @alias reconciler_diff_engine.atomicWriteFileSync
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
     * Atomically replicates a single file via temporary staging and rename.
     * @alias reconciler_diff_engine.atomicCopyFileSync
     *
     * @param {string} arg0_src_path
     * @param {string} arg1_dest_path
     *
     * @returns {number}
     */
    atomicCopyFileSync (arg0_src_path, arg1_dest_path) {
      //Convert from parameters
      let dest_path = arg1_dest_path;
      let src_path = arg0_src_path;

      //Declare local instance variables
      let dir_path = path.dirname(dest_path);
      let size = fs.statSync(src_path).size;
      let tmp_path = `${dest_path}.tmp.${process.pid}.${Date.now()}`;

      //Function body
      fs.mkdirSync(dir_path, { recursive: true });
      fs.copyFileSync(src_path, tmp_path);
      for (let i = 0; i < 12; i++) {
        try {
          fs.renameSync(tmp_path, dest_path);
          return size;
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
      return size;
    },

    /**
     * Parses a Stadestér historical_names date string into numeric decimal year for sorting.
     * @alias reconciler_diff_engine.parseHistoricalDate
     *
     * @param {string} arg0_date_str
     *
     * @returns {number}
     */
    parseHistoricalDate (arg0_date_str) {
      //Convert from parameters
      let parts = String(arg0_date_str || "0").split(".");

      //Function body
      let yr = Number(parts[0] || 0);
      let mo = Number(parts[1] || 1);
      let dy = Number(parts[2] || 1);

      //Return statement
      return yr + (mo - 1)/12 + (dy - 1)/366;
    },

    /**
     * Evaluates field-level optimistic concurrency against state.key_revs and resolves via FIFO policy.
     * @alias reconciler_diff_engine.checkFieldConflict
     *
     * @param {Object} arg0_engine_state
     * @param {string} arg1_rev_key
     * @param {number} arg2_base_rev
     * @param {string} arg3_policy
     * @param {Object} arg4_receipt
     * @param {Object} arg5_context
     *
     * @returns {boolean}
     */
    checkFieldConflict (arg0_engine_state, arg1_rev_key, arg2_base_rev, arg3_policy, arg4_receipt, arg5_context) {
      //Convert from parameters
      let base_rev = Number(arg2_base_rev);
      let ctx = (arg5_context) ? arg5_context : {};
      let engine_state = arg0_engine_state;
      let policy = String(arg3_policy || "fifo_first_wins");
      let receipt = arg4_receipt;
      let rev_key = arg1_rev_key;

      //Declare local instance variables
      let last_rev = Number(engine_state.key_revs[rev_key] || 0);

      //Guard clauses
      if (!Number.isFinite(base_rev) || last_rev <= base_rev)
        return true;

      //Function body
      let resolution = "kept_earlier_fifo";
      let allow_write = false;
      if (policy === "fifo_last_wins") {
        resolution = "overwrote_earlier_fifo";
        allow_write = true;
      } else if (policy === "reject_on_stale") {
        resolution = "rejected_stale";
        allow_write = false;
      }

      receipt.conflicts.push({
        base_rev: base_rev,
        current_rev: last_rev,
        field: ctx.field || rev_key,
        key: ctx.key || "",
        policy: policy,
        resolution: resolution,
        shard: ctx.shard || "",
        shard_type: ctx.shard_type || "city",
        type: "field_conflict"
      });

      //Return statement
      return allow_write;
    },

    /**
     * Merges array fields cleanly preserving insertion order and case-exact uniqueness.
     * @alias reconciler_diff_engine.mergeUniqueArray
     *
     * @param {Array<string>} arg0_target_arr
     * @param {Array<string>} arg1_extra_arr
     *
     * @returns {Array<string>}
     */
    mergeUniqueArray (arg0_target_arr, arg1_extra_arr) {
      //Convert from parameters
      let extra_arr = Array.isArray(arg1_extra_arr) ? arg1_extra_arr : [];
      let target_arr = Array.isArray(arg0_target_arr) ? [...arg0_target_arr] : [];

      //Declare local instance variables
      let seen = new Set(target_arr);

      //Function body
      for (let i = 0; i < extra_arr.length; i++) {
        let item = extra_arr[i];
        if (item !== undefined && item !== null && !seen.has(item)) {
          seen.add(item);
          target_arr.push(item);
        }
      }

      //Return statement
      return target_arr;
    },

    /**
     * Applies one city shard operation onto an in-memory single-shard map.
     * @alias reconciler_diff_engine.applySingleCityOp
     *
     * @param {Object} arg0_shard_obj
     * @param {Object} arg1_item
     * @param {Object} arg2_engine_state
     * @param {number} arg3_commit_rev
     * @param {Object} arg4_receipt
     * @param {Map<string, Object>} arg5_transfer_sources
     * @param {Array<Object>} arg6_deferred_ops
     *
     * @returns {boolean}
     */
    applySingleCityOp (arg0_shard_obj, arg1_item, arg2_engine_state, arg3_commit_rev, arg4_receipt, arg5_transfer_sources, arg6_deferred_ops) {
      //Convert from parameters
      let commit_rev = arg3_commit_rev;
      let deferred_ops = arg6_deferred_ops;
      let engine_state = arg2_engine_state;
      let item = arg1_item;
      let op = item.op;
      let receipt = arg4_receipt;
      let shard_obj = arg0_shard_obj;
      let transfer_sources = arg5_transfer_sources;

      //Declare local instance variables
      let base_rev = item.base_rev;
      let conflict_policy = item.conflict_policy;
      let current_shard = item.shard;
      let op_type = String(op.op || "");
      let dirty = false;

      //Function body
      if (op_type === "merge_city") {
        let src_key = String(op.source_key || "");
        let src_shard = String(op.source_shard || current_shard);
        let tgt_key = String(op.target_key || "");
        let tgt_shard = String(op.target_shard || current_shard);
        if (!src_key || !tgt_key || src_key === tgt_key) {
          receipt.conflicts.push({ msg: "Invalid merge_city source/target key", op: op_type, type: "invalid_op" });
          return false;
        }
        if (item.phase !== "merge_into_target" && engine_state.tombstones[src_key]) {
          receipt.conflicts.push({ key: src_key, op: op_type, shard: current_shard, type: "tombstone_conflict" });
          return false;
        }

        if (item.phase === "extract_source") {
          let src_rec = shard_obj[src_key];
          if (src_rec) {
            transfer_sources.set(`${src_shard}|${src_key}`, JSON.parse(JSON.stringify(src_rec)));
            delete shard_obj[src_key];
            dirty = true;
          }
          deferred_ops.push({
            base_rev: base_rev,
            conflict_policy: conflict_policy,
            job_id: item.job_id,
            op: op,
            phase: "merge_into_target",
            seq: item.seq,
            shard: tgt_shard,
            swarm_id: item.swarm_id
          });
          return dirty;
        }

        let src_data = null;
        if (src_shard === current_shard) {
          src_data = shard_obj[src_key] || null;
          if (src_data) {
            delete shard_obj[src_key];
            dirty = true;
          }
        } else {
          src_data = transfer_sources.get(`${src_shard}|${src_key}`) || null;
        }

        let tgt_data = shard_obj[tgt_key];
        if (!tgt_data && src_data) {
          tgt_data = JSON.parse(JSON.stringify(src_data));
          tgt_data.key = tgt_key;
          shard_obj[tgt_key] = tgt_data;
          dirty = true;
        } else if (tgt_data && src_data) {
          tgt_data.other_names = this.mergeUniqueArray(tgt_data.other_names, src_data.other_names);
          tgt_data.original_names = this.mergeUniqueArray(tgt_data.original_names, src_data.original_names);
          tgt_data.sources = this.mergeUniqueArray(tgt_data.sources, src_data.sources);
          if (!tgt_data.population) tgt_data.population = {};
          let src_pop = src_data.population || {};
          let src_years = Object.keys(src_pop);
          for (let i = 0; i < src_years.length; i++) {
            let yk = src_years[i];
            if (tgt_data.population[yk] === undefined) tgt_data.population[yk] = src_pop[yk];
          }
          dirty = true;
        } else if (!src_data && !tgt_data) {
          receipt.conflicts.push({ key: src_key, shard: current_shard, target_key: tgt_key, type: "missing_merge_source" });
          return false;
        }

        engine_state.tombstones[src_key] = {
          action: "merged",
          rev: commit_rev,
          seq: item.seq,
          swarm_id: item.swarm_id,
          target_key: tgt_key,
          target_shard: tgt_shard
        };
        engine_state.key_revs[`city:${tgt_key}:merged`] = commit_rev;
        receipt.ops_applied++;
        return dirty;
      }

      let raw_key = String(op.key || "");
      let target_key = raw_key;
      let tomb = engine_state.tombstones[raw_key];
      if (tomb) {
        if (tomb.action === "deleted" && op_type !== "upsert_city") {
          receipt.conflicts.push({ key: raw_key, op: op_type, shard: current_shard, type: "tombstone_conflict" });
          return false;
        }
        if (tomb.action === "merged" && op_type !== "upsert_city" && op_type !== "delete_city") {
          receipt.conflicts.push({
            op: op_type,
            original_key: raw_key,
            target_key: tomb.target_key,
            target_shard: tomb.target_shard,
            type: "tombstone_redirect"
          });
          if (tomb.target_shard && tomb.target_shard !== current_shard && item.redirected !== true) {
            let redirected_op = JSON.parse(JSON.stringify(op));
            redirected_op.key = tomb.target_key;
            redirected_op.shard = tomb.target_shard;
            deferred_ops.push({
              base_rev: base_rev,
              conflict_policy: conflict_policy,
              job_id: item.job_id,
              op: redirected_op,
              redirected: true,
              seq: item.seq,
              shard: tomb.target_shard,
              swarm_id: item.swarm_id
            });
            return false;
          }
          target_key = tomb.target_key;
        }
      }

      if (op_type === "upsert_city") {
        let city_obj = JSON.parse(JSON.stringify(op.data || {}));
        city_obj.key = target_key;
        shard_obj[target_key] = city_obj;
        delete engine_state.tombstones[target_key];
        engine_state.key_revs[`city:${target_key}:__upsert`] = commit_rev;
        receipt.ops_applied++;
        return true;
      }

      if (op_type === "delete_city") {
        if (shard_obj[target_key] !== undefined) {
          delete shard_obj[target_key];
          dirty = true;
        }
        engine_state.tombstones[target_key] = {
          action: "deleted",
          rev: commit_rev,
          seq: item.seq,
          swarm_id: item.swarm_id
        };
        receipt.ops_applied++;
        return dirty;
      }

      let city_rec = shard_obj[target_key];
      if (!city_rec) {
        receipt.conflicts.push({ key: target_key, op: op_type, shard: current_shard, type: "missing_key" });
        return false;
      }

      if (op_type === "patch_fields") {
        let fields = (op.fields && typeof op.fields === "object") ? op.fields : {};
        let f_keys = Object.keys(fields);
        let applied_any = false;
        for (let i = 0; i < f_keys.length; i++) {
          let fk = f_keys[i];
          let rev_key = `city:${target_key}:field.${fk}`;
          let allow = this.checkFieldConflict(engine_state, rev_key, base_rev, conflict_policy, receipt, {
            field: `field.${fk}`,
            key: target_key,
            shard: current_shard,
            shard_type: "city"
          });
          if (!allow) continue;
          if (fields[fk] === null) delete city_rec[fk];
          else city_rec[fk] = fields[fk];
          engine_state.key_revs[rev_key] = commit_rev;
          dirty = true;
          applied_any = true;
        }
        if (applied_any) receipt.ops_applied++;
        return dirty;
      }

      if (op_type === "patch_population") {
        let years = (op.years && typeof op.years === "object") ? op.years : {};
        let bulk_recalibrate = (op.bulk_recalibrate === true);
        if (!city_rec.population || typeof city_rec.population !== "object") city_rec.population = {};
        let y_keys = Object.keys(years);
        let applied_any = false;
        for (let i = 0; i < y_keys.length; i++) {
          let yk = y_keys[i];
          let rev_key = `city:${target_key}:population.${yk}`;
          let allow = this.checkFieldConflict(engine_state, rev_key, base_rev, conflict_policy, receipt, {
            field: `population.${yk}`,
            key: target_key,
            shard: current_shard,
            shard_type: "city"
          });
          if (!allow) continue;
          if (years[yk] === null) delete city_rec.population[yk];
          else city_rec.population[yk] = Number(years[yk]);
          if (!bulk_recalibrate) engine_state.key_revs[rev_key] = commit_rev;
          dirty = true;
          applied_any = true;
        }
        if (applied_any) {
          if (bulk_recalibrate) engine_state.key_revs[`shard:${current_shard}:bulk_recalibrate_pop`] = commit_rev;
          receipt.ops_applied++;
        }
        return dirty;
      }

      receipt.conflicts.push({ key: target_key, op: op_type, shard: current_shard, type: "unknown_op" });
      return false;
    },

    /**
     * Applies one metadata shard operation onto a metadata shard container (Array or Object).
     * @alias reconciler_diff_engine.applySingleMetaOp
     *
     * @param {Array|Object} arg0_meta_raw
     * @param {Map<string, number>|null} arg1_idx_map
     * @param {Object} arg2_item
     * @param {Object} arg3_engine_state
     * @param {number} arg4_commit_rev
     * @param {Object} arg5_receipt
     * @param {Array<Object>} arg6_deferred_meta_ops
     *
     * @returns {boolean}
     */
    applySingleMetaOp (arg0_meta_raw, arg1_idx_map, arg2_item, arg3_engine_state, arg4_commit_rev, arg5_receipt, arg6_deferred_meta_ops) {
      //Convert from parameters
      let commit_rev = arg4_commit_rev;
      let deferred_meta_ops = arg6_deferred_meta_ops;
      let engine_state = arg3_engine_state;
      let idx_map = arg1_idx_map;
      let item = arg2_item;
      let meta_raw = arg0_meta_raw;
      let op = item.op;
      let receipt = arg5_receipt;

      //Declare local instance variables
      let base_rev = item.base_rev;
      let conflict_policy = item.conflict_policy;
      let current_shard = item.shard;
      let is_array = Array.isArray(meta_raw);
      let op_type = String(op.op || "");
      let raw_key = String(op.key || "");
      let target_key = raw_key;

      //Function body
      let tomb = engine_state.tombstones[raw_key];
      if (tomb) {
        if (tomb.action === "deleted" && op_type !== "upsert_meta" && op_type !== "delete_meta") {
          receipt.conflicts.push({ key: raw_key, op: op_type, shard: current_shard, shard_type: "meta", type: "tombstone_conflict" });
          return false;
        }
        if (tomb.action === "merged" && op_type !== "upsert_meta" && op_type !== "delete_meta") {
          receipt.conflicts.push({
            op: op_type,
            original_key: raw_key,
            shard_type: "meta",
            target_key: tomb.target_key,
            target_shard: tomb.target_shard,
            type: "tombstone_redirect"
          });
          if (tomb.target_shard && tomb.target_shard !== current_shard && item.redirected !== true) {
            let redir = JSON.parse(JSON.stringify(op));
            redir.key = tomb.target_key;
            redir.shard = tomb.target_shard;
            deferred_meta_ops.push({
              base_rev: base_rev,
              conflict_policy: conflict_policy,
              job_id: item.job_id,
              op: redir,
              redirected: true,
              seq: item.seq,
              shard: tomb.target_shard,
              swarm_id: item.swarm_id
            });
            return false;
          }
          target_key = tomb.target_key;
        }
      }

      let getRecord = function (arg0_k) {
        if (is_array) {
          let pos = idx_map.get(arg0_k);
          return (pos !== undefined && meta_raw[pos]) ? meta_raw[pos] : null;
        }
        return meta_raw[arg0_k] || null;
      };

      if (op_type === "upsert_meta") {
        let rec = JSON.parse(JSON.stringify(op.data || {}));
        rec.key = target_key;
        if (is_array) {
          let pos = idx_map.get(target_key);
          if (pos !== undefined) meta_raw[pos] = rec;
          else {
            idx_map.set(target_key, meta_raw.length);
            meta_raw.push(rec);
          }
        } else {
          meta_raw[target_key] = rec;
        }
        engine_state.key_revs[`meta:${target_key}:__upsert`] = commit_rev;
        receipt.ops_applied++;
        return true;
      }

      if (op_type === "delete_meta") {
        if (is_array) {
          let pos = idx_map.get(target_key);
          if (pos === undefined) return false;
          meta_raw[pos] = null;
          idx_map.delete(target_key);
          receipt.ops_applied++;
          return true;
        }
        if (meta_raw[target_key] !== undefined) {
          delete meta_raw[target_key];
          receipt.ops_applied++;
          return true;
        }
        return false;
      }

      let target_rec = getRecord(target_key);
      if (!target_rec) {
        receipt.conflicts.push({ key: target_key, op: op_type, shard: current_shard, shard_type: "meta", type: "missing_key" });
        return false;
      }

      if (op_type === "set_historical_names") {
        let rev_key = `meta:${target_key}:historical_names`;
        let allow = this.checkFieldConflict(engine_state, rev_key, base_rev, conflict_policy, receipt, {
          field: "historical_names",
          key: target_key,
          shard: current_shard,
          shard_type: "meta"
        });
        if (!allow) return false;
        let next_hist = Array.isArray(op.historical_names) ? JSON.parse(JSON.stringify(op.historical_names)) : [];
        next_hist.sort(function (arg0_a, arg1_b) {
          return reconciler_diff_engine.parseHistoricalDate(arg0_a.date) - reconciler_diff_engine.parseHistoricalDate(arg1_b.date);
        });
        target_rec.historical_names = next_hist;
        engine_state.key_revs[rev_key] = commit_rev;
        receipt.ops_applied++;
        return true;
      }

      if (op_type === "patch_historical_names") {
        if (!Array.isArray(target_rec.historical_names)) target_rec.historical_names = [];
        let remove_dates = new Set(Array.isArray(op.remove_dates) ? op.remove_dates.map(String) : []);
        let set_items = Array.isArray(op.set) ? op.set : [];
        let changed = false;

        if (remove_dates.size > 0) {
          let rev_rem = `meta:${target_key}:historical_names.remove`;
          if (this.checkFieldConflict(engine_state, rev_rem, base_rev, conflict_policy, receipt, {
            field: "historical_names.remove",
            key: target_key,
            shard: current_shard,
            shard_type: "meta"
          })) {
            let before_len = target_rec.historical_names.length;
            target_rec.historical_names = target_rec.historical_names.filter(function (arg0_h) {
              return !remove_dates.has(String(arg0_h.date || ""));
            });
            if (target_rec.historical_names.length !== before_len) changed = true;
            engine_state.key_revs[rev_rem] = commit_rev;
          }
        }

        for (let i = 0; i < set_items.length; i++) {
          let entry = set_items[i];
          if (!entry || !entry.date) continue;
          let dt = String(entry.date);
          let rev_dt = `meta:${target_key}:historical_names.${dt}`;
          if (!this.checkFieldConflict(engine_state, rev_dt, base_rev, conflict_policy, receipt, {
            field: `historical_names.${dt}`,
            key: target_key,
            shard: current_shard,
            shard_type: "meta"
          })) {
            continue;
          }
          let existing_h = target_rec.historical_names.find(function (arg0_h) { return String(arg0_h.date || "") === dt; });
          if (existing_h) existing_h.name = entry.name;
          else target_rec.historical_names.push({ date: dt, name: entry.name });
          engine_state.key_revs[rev_dt] = commit_rev;
          changed = true;
        }

        if (changed) {
          target_rec.historical_names.sort(function (arg0_a, arg1_b) {
            return reconciler_diff_engine.parseHistoricalDate(arg0_a.date) - reconciler_diff_engine.parseHistoricalDate(arg1_b.date);
          });
          receipt.ops_applied++;
        }
        return changed;
      }

      if (op_type === "patch_other_names") {
        let rev_key = `meta:${target_key}:other_names`;
        let allow = this.checkFieldConflict(engine_state, rev_key, base_rev, conflict_policy, receipt, {
          field: "other_names",
          key: target_key,
          shard: current_shard,
          shard_type: "meta"
        });
        if (!allow) return false;
        let rem_set = new Set(Array.isArray(op.remove) ? op.remove : []);
        let add_arr = Array.isArray(op.add) ? op.add : [];
        let curr = Array.isArray(target_rec.other_names) ? target_rec.other_names.filter(function (arg0_n) {
          return !rem_set.has(arg0_n);
        }) : [];
        target_rec.other_names = this.mergeUniqueArray(curr, add_arr);
        engine_state.key_revs[rev_key] = commit_rev;
        receipt.ops_applied++;
        return true;
      }

      receipt.conflicts.push({ key: target_key, op: op_type, shard: current_shard, shard_type: "meta", type: "unknown_op" });
      return false;
    },

    /**
     * Computes planar 2D convex hull area via Andrew's monotone chain for read-only shape detection.
     * @alias reconciler_diff_engine.computeHullAreaDeg2
     *
     * @param {Array<Array<number>>} arg0_coords
     *
     * @returns {number}
     */
    computeHullAreaDeg2 (arg0_coords) {
      //Convert from parameters
      let raw = Array.isArray(arg0_coords) ? arg0_coords : [];

      //Guard clauses
      if (raw.length < 3) return 0;

      //Declare local instance variables
      let pts = raw.map(function (arg0_c) {
        return [Number(arg0_c[1]), Number(arg0_c[0])];
      }).sort(function (arg0_a, arg1_b) {
        return (arg0_a[0] !== arg1_b[0]) ? (arg0_a[0] - arg1_b[0]) : (arg0_a[1] - arg1_b[1]);
      });
      let cross = function (arg0_o, arg1_a, arg2_b) {
        return (arg1_a[0] - arg0_o[0])*(arg2_b[1] - arg0_o[1]) - (arg1_a[1] - arg0_o[1])*(arg2_b[0] - arg0_o[0]);
      };
      let lower = [];
      let upper = [];

      //Function body
      for (let i = 0; i < pts.length; i++) {
        let p = pts[i];
        while (lower.length >= 2 && cross(lower[lower.length - 2], lower[lower.length - 1], p) <= 0) lower.pop();
        lower.push(p);
      }
      for (let i = pts.length - 1; i >= 0; i--) {
        let p = pts[i];
        while (upper.length >= 2 && cross(upper[upper.length - 2], upper[upper.length - 1], p) <= 0) upper.pop();
        upper.push(p);
      }
      lower.pop();
      upper.pop();
      let hull = lower.concat(upper);
      if (hull.length < 3) return 0;

      let area2 = 0;
      for (let i = 0; i < hull.length; i++) {
        let j = (i + 1) % hull.length;
        area2 += hull[i][0]*hull[j][1] - hull[j][0]*hull[i][1];
      }

      //Return statement
      return Math.abs(area2)/2;
    },

    /**
     * Computes spherical great-circle distance in km between two lat/lon pairs.
     * @alias reconciler_diff_engine.greatCircleKm
     *
     * @param {number} arg0_lat1
     * @param {number} arg1_lon1
     * @param {number} arg2_lat2
     * @param {number} arg3_lon2
     *
     * @returns {number}
     */
    greatCircleKm (arg0_lat1, arg1_lon1, arg2_lat2, arg3_lon2) {
      //Convert from parameters
      let lat1 = Number(arg0_lat1)*Math.PI/180;
      let lat2 = Number(arg2_lat2)*Math.PI/180;
      let lon1 = Number(arg1_lon1)*Math.PI/180;
      let lon2 = Number(arg3_lon2)*Math.PI/180;

      //Declare local instance variables
      let d_lat = lat2 - lat1;
      let d_lon = lon2 - lon1;
      let s_lat = Math.sin(d_lat/2);
      let s_lon = Math.sin(d_lon/2);
      let a = s_lat*s_lat + Math.cos(lat1)*Math.cos(lat2)*s_lon*s_lon;

      //Return statement
      return 2*6371.0088*Math.asin(Math.min(1, Math.sqrt(Math.max(0, a))));
    },

    /**
     * Read-only detector that rejects synthetic geometric clipping patterns (circles, bboxes, grids).
     * @alias reconciler_diff_engine.detectSyntheticGeometricClipping
     *
     * @param {Array<Array<number>>} arg0_coords_array
     *
     * @returns {{ detected: boolean, metrics?: Object, shape?: string }}
     */
    detectSyntheticGeometricClipping (arg0_coords_array) {
      //Convert from parameters
      let coords = Array.isArray(arg0_coords_array) ? arg0_coords_array : [];

      //Guard clauses
      if (coords.length < 40)
        return { detected: false };

      //Declare local instance variables
      let max_lat = -Infinity;
      let max_lon = -Infinity;
      let min_lat = Infinity;
      let min_lon = Infinity;
      let sum_lat = 0;
      let sum_lon = 0;
      let valid = [];

      //Function body
      for (let i = 0; i < coords.length; i++) {
        let pt = coords[i];
        if (!Array.isArray(pt) || pt.length < 2) continue;
        let lat = Number(pt[0]);
        let lon = Number(pt[1]);
        if (!Number.isFinite(lat) || !Number.isFinite(lon)) continue;
        valid.push([lat, lon]);
        sum_lat += lat;
        sum_lon += lon;
        if (lat < min_lat) min_lat = lat;
        if (lat > max_lat) max_lat = lat;
        if (lon < min_lon) min_lon = lon;
        if (lon > max_lon) max_lon = lon;
      }
      if (valid.length < 40)
        return { detected: false };

      let c_lat = sum_lat/valid.length;
      let c_lon = sum_lon/valid.length;
      let cos_lat = Math.max(0.15, Math.cos(c_lat*Math.PI/180));
      let span_lat = max_lat - min_lat;
      let span_lon = max_lon - min_lon;

      // Check 1: Circular / annular envelope detection via 12 azimuthal sectors
      let sector_max_r = new Array(12).fill(0);
      let sector_occ = new Array(12).fill(false);
      let global_max_r = 0;

      for (let i = 0; i < valid.length; i++) {
        let lat = valid[i][0];
        let lon = valid[i][1];
        let r_km = this.greatCircleKm(c_lat, c_lon, lat, lon);
        if (r_km > global_max_r) global_max_r = r_km;
        let ang = Math.atan2(lat - c_lat, (lon - c_lon)*cos_lat);
        if (ang < 0) ang += 2*Math.PI;
        let sec = Math.min(11, Math.floor(ang/(2*Math.PI)*12));
        sector_occ[sec] = true;
        if (r_km > sector_max_r[sec]) sector_max_r[sec] = r_km;
      }

      let occ_vals = [];
      for (let i = 0; i < 12; i++) {
        if (sector_occ[i]) occ_vals.push(sector_max_r[i]);
      }
      if (occ_vals.length >= 10 && global_max_r >= 15) {
        let mean_r = occ_vals.reduce(function (arg0_s, arg1_v) { return arg0_s + arg1_v; }, 0)/occ_vals.length;
        let var_r = occ_vals.reduce(function (arg0_s, arg1_v) {
          let d = arg1_v - mean_r;
          return arg0_s + d*d;
        }, 0)/occ_vals.length;
        let cv_r = (mean_r > 0) ? (Math.sqrt(var_r)/mean_r) : 1;
        let min_sec_r = Math.min.apply(null, occ_vals);
        let max_sec_r = Math.max.apply(null, occ_vals);
        let ratio_r = (max_sec_r > 0) ? (min_sec_r/max_sec_r) : 0;

        if (cv_r <= 0.14 && ratio_r >= 0.70) {
          return {
            detected: true,
            metrics: {
              count: valid.length,
              cv_sector_max: Number(cv_r.toFixed(4)),
              min_max_ratio: Number(ratio_r.toFixed(4)),
              occupied_sectors: occ_vals.length
            },
            shape: "circle_or_annulus"
          };
        }
      }

      // Check 2: Axis-aligned rectangular bbox fill & corner occupancy
      if (span_lat >= 0.5 && span_lon >= 0.5) {
        let cells = new Set();
        for (let i = 0; i < valid.length; i++) {
          let gy = Math.min(3, Math.floor(((valid[i][0] - min_lat)/span_lat)*4));
          let gx = Math.min(3, Math.floor(((valid[i][1] - min_lon)/span_lon)*4));
          cells.add(`${gy}_${gx}`);
        }
        let corners_ok = cells.has("0_0") && cells.has("0_3") && cells.has("3_0") && cells.has("3_3");
        let bbox_area = span_lat*span_lon;
        let hull_area = this.computeHullAreaDeg2(valid);
        let hull_ratio = (bbox_area > 0) ? (hull_area/bbox_area) : 0;

        if (corners_ok && cells.size >= 14 && hull_ratio >= 0.84) {
          return {
            detected: true,
            metrics: {
              count: valid.length,
              hull_bbox_ratio: Number(hull_ratio.toFixed(4)),
              occupied_cells: cells.size
            },
            shape: "rectangular_bbox"
          };
        }
      }

      // Check 3: Regular square/rectangular lattice detection
      let lat_set = new Set();
      let lon_set = new Set();
      for (let i = 0; i < valid.length; i++) {
        lat_set.add(Math.round(valid[i][0]*10000)/10000);
        lon_set.add(Math.round(valid[i][1]*10000)/10000);
      }
      let uniq_lats = Array.from(lat_set).sort(function (arg0_a, arg1_b) { return arg0_a - arg1_b; });
      let uniq_lons = Array.from(lon_set).sort(function (arg0_a, arg1_b) { return arg0_a - arg1_b; });

      if (uniq_lats.length >= 5 && uniq_lons.length >= 5) {
        let computeModeShare = function (arg0_arr) {
          let diffs = [];
          let counts = new Map();
          for (let i = 1; i < arg0_arr.length; i++) {
            let d = Math.round((arg0_arr[i] - arg0_arr[i - 1])*1000)/1000;
            if (d <= 0) continue;
            diffs.push(arg0_arr[i] - arg0_arr[i - 1]);
            counts.set(d, (counts.get(d) || 0) + 1);
          }
          if (diffs.length < 4) return 0;
          let best_d = 0;
          let best_c = -1;
          for (let [k, c] of counts.entries()) {
            if (c > best_c) {
              best_c = c;
              best_d = k;
            }
          }
          let near_c = 0;
          for (let i = 0; i < diffs.length; i++) {
            if (Math.abs(diffs[i] - best_d) <= 0.0005) near_c++;
          }
          return near_c/diffs.length;
        };
        let lat_share = computeModeShare(uniq_lats);
        let lon_share = computeModeShare(uniq_lons);
        if (lat_share >= 0.65 && lon_share >= 0.65) {
          return {
            detected: true,
            metrics: {
              count: valid.length,
              lat_mode_share: Number(lat_share.toFixed(4)),
              lon_mode_share: Number(lon_share.toFixed(4))
            },
            shape: "regular_grid_lattice"
          };
        }
      }

      //Return statement
      return { detected: false };
    },

    /**
     * Collects all shard entry keys (plus tombstone targets) needed before streaming extraction.
     * @alias reconciler_diff_engine.collectTargetKeys
     *
     * @param {Array<Object>} arg0_ops
     * @param {Object} arg1_engine_state
     *
     * @returns {Set<string>}
     */
    collectTargetKeys (arg0_ops, arg1_engine_state) {
      let keys = new Set();
      let ops = Array.isArray(arg0_ops) ? arg0_ops : [];
      let tombstones = (arg1_engine_state && arg1_engine_state.tombstones) ? arg1_engine_state.tombstones : {};

      for (let i = 0; i < ops.length; i++) {
        let op = (ops[i] && ops[i].op) ? ops[i].op : {};
        for (let k of [op.key, op.source_key, op.target_key]) {
          if (!k) continue;
          let sk = String(k);
          keys.add(sk);
          if (tombstones[sk] && tombstones[sk].target_key) {
            keys.add(String(tombstones[sk].target_key));
          }
        }
      }
      return keys;
    },

    /**
     * Drains a FIFO-ordered batch of queued diff jobs one shard at a time via streaming byte-splicing.
     * @alias reconciler_diff_engine.applyBatch
     *
     * @param {Array<Object>} arg0_jobs
     * @param {Object} arg1_engine_state
     * @param {Object} arg2_config
     * @param {Object} [arg3_baseline]
     *
     * @returns {Promise<Object>}
     */
    async applyBatch (arg0_jobs, arg1_engine_state, arg2_config, arg3_baseline) {
      //Convert from parameters
      let baseline = (arg3_baseline) ? arg3_baseline : null;
      let config = arg2_config;
      let engine_state = arg1_engine_state;
      let jobs = Array.isArray(arg0_jobs) ? [...arg0_jobs] : [];

      //Declare local instance variables
      let default_policy = String(config.conflict_policy || "fifo_first_wins");
      let dv_dir = config.paths.dv_dir;
      let history_path = config.paths.history_path;
      let io_bytes_written = 0;
      let meta_dir = config.paths.meta_dir;
      let policy = reconciler_retention_guard.getPolicy(config);
      let receipts = new Map();
      let terminated_jobs = [];
      let touched_city_shards = [];
      let touched_meta_shards = [];
      let transform_dir = config.paths.transform_dir;
      let visu_dir = config.paths.visu_dir;

      //Function body
      jobs.sort(function (arg0_a, arg1_b) { return Number(arg0_a.seq || 0) - Number(arg1_b.seq || 0); });

      if (!baseline && policy.enabled && config.paths && config.paths.state_dir) {
        let loaded_bl = reconciler_retention_guard.loadOrInitBaseline(config.paths.state_dir, config, { allow_build: true });
        baseline = loaded_bl.baseline || null;
      }

      let blocked_jobs = new Set();
      let city_ops_by_shard = new Map();
      let history_records = [];
      let meta_ops_by_shard = new Map();
      let preflight_by_job = new Map();

      // Stage-1 & Stage-2 Pre-flight Guard (before any shard is mutated)
      let extract_keys_by_shard = new Map();
      let sim_candidates = [];

      for (let i = 0; i < jobs.length; i++) {
        let j = jobs[i];
        let pf = reconciler_retention_guard.validateDiffPreflight(j, engine_state, config);
        preflight_by_job.set(j.job_id, pf.job_counts);
        receipts.set(j.job_id, {
          conflicts: [],
          job_id: j.job_id,
          ops_applied: 0,
          revision: Number(engine_state.revision || 0) + 1,
          seq: j.seq,
          status: "committed",
          swarm_id: j.swarm_id || "unknown"
        });

        if (!pf.ok) {
          blocked_jobs.add(j.job_id);
          let recpt = receipts.get(j.job_id);
          recpt.fatal_exit_code = policy.fatal_exit_code || 42;
          recpt.status = "rejected_mass_culling_terminated";
          recpt.terminated = true;
          recpt.violation_code = "SC-32";
          recpt.conflicts.push({
            category: pf.violation.category,
            counts: pf.violation.counts,
            reason: pf.violation.reason,
            thresholds: pf.violation.thresholds,
            type: "mass_culling_terminated"
          });
          terminated_jobs.push({ job_id: j.job_id, swarm_id: j.swarm_id || "unknown", violation: pf.violation });
          continue;
        }

        let s_ops = Array.isArray(j.shard_ops) ? j.shard_ops : [];
        let needs_stage2 = pf.job_counts.delete_city > 0 || pf.job_counts.delete_meta > 0 || pf.job_counts.merge_city > 0 || pf.job_counts.pop_null_cities > 0 || pf.job_counts.pop_year_removals > 0;
        for (let x = 0; x < s_ops.length; x++) {
          let sop = s_ops[x] || {};
          let op_t = String(sop.op || "");
          if (op_t === "patch_population" || op_t === "upsert_city" || op_t === "delete_city" || op_t === "merge_city") {
            needs_stage2 = true;
          }
        }

        if (needs_stage2) {
          sim_candidates.push(j);
          for (let x = 0; x < s_ops.length; x++) {
            let sop = s_ops[x] || {};
            let sh = String(sop.shard || sop.source_shard || "");
            if (sh) {
              if (!extract_keys_by_shard.has(sh)) extract_keys_by_shard.set(sh, new Set());
              for (let k of [sop.key, sop.source_key, sop.target_key]) {
                if (!k) continue;
                let sk = String(k);
                extract_keys_by_shard.get(sh).add(sk);
                if (engine_state.tombstones && engine_state.tombstones[sk] && engine_state.tombstones[sk].target_key) {
                  extract_keys_by_shard.get(sh).add(String(engine_state.tombstones[sk].target_key));
                }
              }
            }
            if (sop.target_shard) {
              let tsh = String(sop.target_shard);
              if (!extract_keys_by_shard.has(tsh)) extract_keys_by_shard.set(tsh, new Set());
              if (sop.target_key) extract_keys_by_shard.get(tsh).add(String(sop.target_key));
            }
          }
        }
      }

      let committed_deltas_by_job = new Map();
      if (sim_candidates.length > 0 && policy.enabled) {
        let sim_shards = new Map();
        let sim_tombstones = Object.assign({}, engine_state.tombstones || {});
        for (let [sh, kset] of extract_keys_by_shard.entries()) {
          let sp = path.join(visu_dir, sh);
          let extracted = await reconciler_stream_patcher.extractKeysFromJsonObjectFile(sp, kset);
          sim_shards.set(sh, extracted);
        }

        let epochs_check = Array.isArray(policy.retention_epochs) ? policy.retention_epochs : [-8000, -2000, -588, 100, 1000, 1300, 1532, 1800, 1814, 1950, 2025];
        for (let i = 0; i < sim_candidates.length; i++) {
          let j = sim_candidates[i];
          let j_id = j.job_id;
          let j_muts = [];
          let j_removed_coords = [];
          let s_ops = Array.isArray(j.shard_ops) ? j.shard_ops : [];
          let touched_pairs = new Map();
          let local_snapshots = new Map();
          let local_tombstones = Object.assign({}, sim_tombstones);

          let getSimRec = function (arg0_sh, arg1_k) {
            let pk = `${arg0_sh}|${arg1_k}`;
            if (!local_snapshots.has(pk)) {
              let sh_obj = sim_shards.get(arg0_sh) || {};
              let orig = sh_obj[arg1_k] ? JSON.parse(JSON.stringify(sh_obj[arg1_k])) : null;
              local_snapshots.set(pk, { before: orig ? JSON.parse(JSON.stringify(orig)) : null, current: orig, is_delete: false, shard: arg0_sh, key: arg1_k });
            }
            return local_snapshots.get(pk);
          };

          for (let x = 0; x < s_ops.length; x++) {
            let sop = s_ops[x] || {};
            let op_t = String(sop.op || "");
            if (op_t === "merge_city") {
              let src_sh = String(sop.source_shard || sop.shard || "");
              let src_k = String(sop.source_key || "");
              let tgt_sh = String(sop.target_shard || src_sh);
              let tgt_k = String(sop.target_key || "");
              if (!src_sh || !src_k || !tgt_sh || !tgt_k || src_k === tgt_k) continue;
              let s_entry = getSimRec(src_sh, src_k);
              let t_entry = getSimRec(tgt_sh, tgt_k);
              if (s_entry.current) {
                if (!t_entry.current) {
                  t_entry.current = JSON.parse(JSON.stringify(s_entry.current));
                  t_entry.current.key = tgt_k;
                } else {
                  if (!t_entry.current.population) t_entry.current.population = {};
                  let spop = s_entry.current.population || {};
                  for (let yk of Object.keys(spop)) {
                    if (t_entry.current.population[yk] === undefined) t_entry.current.population[yk] = spop[yk];
                  }
                }
                s_entry.current = null;
                local_tombstones[src_k] = { action: "merged", target_key: tgt_k, target_shard: tgt_sh };
              }
              continue;
            }

            let sh = String(sop.shard || "");
            let rk = String(sop.key || "");
            if (!sh || !rk) continue;
            let eff_sh = sh;
            let eff_k = rk;
            let tb = local_tombstones[rk];
            if (tb && tb.action === "merged" && op_t !== "upsert_city" && op_t !== "delete_city") {
              eff_k = String(tb.target_key || rk);
              if (tb.target_shard) eff_sh = String(tb.target_shard);
            }
            let entry = getSimRec(eff_sh, eff_k);
            touched_pairs.set(`${eff_sh}|${eff_k}`, entry);

            if (op_t === "delete_city") {
              if (entry.current) {
                entry.current = null;
                entry.is_delete = true;
              }
              local_tombstones[eff_k] = { action: "deleted" };
            } else if (op_t === "upsert_city") {
              let up_obj = JSON.parse(JSON.stringify(sop.data || {}));
              up_obj.key = eff_k;
              entry.current = up_obj;
              delete local_tombstones[eff_k];
            } else if (op_t === "patch_population" && entry.current) {
              if (!entry.current.population || typeof entry.current.population !== "object") entry.current.population = {};
              let yrs = (sop.years && typeof sop.years === "object") ? sop.years : {};
              for (let yk of Object.keys(yrs)) {
                if (yrs[yk] === null) delete entry.current.population[yk];
                else entry.current.population[yk] = Number(yrs[yk]);
              }
            } else if (op_t === "patch_fields" && entry.current && sop.fields && typeof sop.fields === "object") {
              for (let fk of Object.keys(sop.fields)) {
                if (sop.fields[fk] === null) delete entry.current[fk];
                else entry.current[fk] = sop.fields[fk];
              }
            }
          }

          for (let entry of local_snapshots.values()) {
            let b_rec = entry.before;
            let a_rec = entry.current;
            j_muts.push({
              after_rec: a_rec,
              before_rec: b_rec,
              is_delete: entry.is_delete,
              key: entry.key,
              shard: entry.shard,
              stem: entry.shard.replace(/\.json$/, "").replace(/_\d+$/, "")
            });
            if (b_rec && Array.isArray(b_rec.coords) && b_rec.coords.length >= 2) {
              let lost_any_ep = !a_rec;
              if (!lost_any_ep) {
                let b_pop = b_rec.population || {};
                let a_pop = a_rec.population || {};
                for (let e_i = 0; e_i < epochs_check.length; e_i++) {
                  let ep = Number(epochs_check[e_i]);
                  if (reconciler_retention_guard.interpActiveAtEpoch(b_pop, ep) > 0 && reconciler_retention_guard.interpActiveAtEpoch(a_pop, ep) <= 0) {
                    lost_any_ep = true;
                    break;
                  }
                }
              }
              if (lost_any_ep) j_removed_coords.push(b_rec.coords);
            }
          }

          let geo_chk = this.detectSyntheticGeometricClipping(j_removed_coords);
          if (geo_chk.detected) {
            blocked_jobs.add(j_id);
            let recpt = receipts.get(j_id);
            if (recpt) {
              recpt.status = "rejected_geometric_clipping";
              recpt.conflicts.push({
                metrics: geo_chk.metrics,
                reason: "SC-31 / NO-GEOMETRIC-CLIPPING violation: synthetic geometric deletion or clipping pattern detected",
                shape: geo_chk.shape,
                type: "geometric_clipping_rejected"
              });
            }
            continue;
          }

          let sim_res = reconciler_retention_guard.simulateAndValidateBatch(
            [{ job_id: j_id, mutations: j_muts, preflight_counts: preflight_by_job.get(j_id), swarm_id: j.swarm_id || "unknown" }],
            baseline,
            engine_state,
            config
          );
          if (!sim_res.ok && sim_res.violations_by_job.has(j_id)) {
            let viol = sim_res.violations_by_job.get(j_id);
            blocked_jobs.add(j_id);
            let recpt = receipts.get(j_id);
            if (recpt) {
              recpt.fatal_exit_code = policy.fatal_exit_code || 42;
              recpt.status = "rejected_mass_culling_terminated";
              recpt.terminated = true;
              recpt.violation_code = "SC-32";
              recpt.conflicts.push({
                category: viol.category,
                counts: viol.counts,
                reason: viol.reason,
                thresholds: viol.thresholds,
                type: "mass_culling_terminated"
              });
            }
            terminated_jobs.push({ job_id: j_id, swarm_id: j.swarm_id || "unknown", violation: viol });
            continue;
          }

          if (sim_res.projected_deltas_by_job.has(j_id)) {
            let pd = sim_res.projected_deltas_by_job.get(j_id);
            committed_deltas_by_job.set(j_id, pd);
            reconciler_retention_guard.commitLiveDeltas(engine_state, j.swarm_id || "unknown", pd.job_counts, pd.retention_delta, baseline);
          } else {
            let pf_cnt = preflight_by_job.get(j_id);
            reconciler_retention_guard.commitLiveDeltas(engine_state, j.swarm_id || "unknown", pf_cnt, null, baseline);
          }

          for (let entry of local_snapshots.values()) {
            let sh_map = sim_shards.get(entry.shard);
            if (!sh_map) continue;
            if (entry.current === null) delete sh_map[entry.key];
            else sh_map[entry.key] = entry.current;
          }
          sim_tombstones = local_tombstones;
        }
        sim_shards.clear();
      }

      let batch_commit_rev = Number(engine_state.revision || 0) + 1;

      for (let i = 0; i < jobs.length; i++) {
        let j = jobs[i];
        if (blocked_jobs.has(j.job_id)) continue;

        let j_policy = String(j.conflict_policy || default_policy);
        let j_base_rev = (j.base_rev !== undefined && j.base_rev !== null) ? Number(j.base_rev) : Number(j.enqueued_rev || 0);

        let s_ops = Array.isArray(j.shard_ops) ? j.shard_ops : [];
        for (let x = 0; x < s_ops.length; x++) {
          let sop = s_ops[x];
          if (String(sop.op || "") === "merge_city") {
            let src_sh = String(sop.source_shard || sop.shard || "");
            let tgt_sh = String(sop.target_shard || src_sh);
            let target_bucket_shard = src_sh;
            let phase = (src_sh === tgt_sh) ? "inline" : "extract_source";
            if (!city_ops_by_shard.has(target_bucket_shard)) city_ops_by_shard.set(target_bucket_shard, []);
            city_ops_by_shard.get(target_bucket_shard).push({
              base_rev: j_base_rev,
              conflict_policy: j_policy,
              job_id: j.job_id,
              op: sop,
              op_idx: x,
              phase: phase,
              seq: j.seq,
              shard: target_bucket_shard,
              swarm_id: j.swarm_id
            });
          } else {
            let sh = String(sop.shard || "");
            if (!sh) continue;
            if (!city_ops_by_shard.has(sh)) city_ops_by_shard.set(sh, []);
            city_ops_by_shard.get(sh).push({
              base_rev: j_base_rev,
              conflict_policy: j_policy,
              job_id: j.job_id,
              op: sop,
              op_idx: x,
              phase: "normal",
              seq: j.seq,
              shard: sh,
              swarm_id: j.swarm_id
            });
          }
        }

        let m_ops = Array.isArray(j.meta_ops) ? j.meta_ops : [];
        for (let x = 0; x < m_ops.length; x++) {
          let mop = m_ops[x];
          let msh = String(mop.shard || "");
          if (!msh) continue;
          if (!meta_ops_by_shard.has(msh)) meta_ops_by_shard.set(msh, []);
          meta_ops_by_shard.get(msh).push({
            base_rev: j_base_rev,
            conflict_policy: j_policy,
            job_id: j.job_id,
            op: mop,
            op_idx: x,
            seq: j.seq,
            shard: msh,
            swarm_id: j.swarm_id
          });
        }

        let h_ops = Array.isArray(j.history_ops) ? j.history_ops : [];
        for (let x = 0; x < h_ops.length; x++) {
          let hop = h_ops[x];
          if (String(hop.op || "") === "append_auditor_history") {
            let recs = Array.isArray(hop.records) ? hop.records : [];
            for (let y = 0; y < recs.length; y++) {
              history_records.push({ job_id: j.job_id, record: recs[y] });
            }
          }
        }
      }

      // Process city shards strictly one shard at a time via streaming patcher
      let transfer_sources = new Map();
      let city_deltas = new Map();
      let max_city_passes = 3;
      let pending_city_map = city_ops_by_shard;

      for (let pass = 0; pass < max_city_passes && pending_city_map.size > 0; pass++) {
        let deferred_list = [];
        let shard_names = Array.from(pending_city_map.keys()).sort();
        for (let i = 0; i < shard_names.length; i++) {
          let sf = shard_names[i];
          let ops = pending_city_map.get(sf) || [];
          ops.sort(function (arg0_a, arg1_b) {
            if (arg0_a.seq !== arg1_b.seq) return arg0_a.seq - arg1_b.seq;
            return Number(arg0_a.op_idx || 0) - Number(arg1_b.op_idx || 0);
          });

          let sp = path.join(visu_dir, sf);
          if (!fs.existsSync(sp)) {
            for (let x = 0; x < ops.length; x++) {
              let recpt = receipts.get(ops[x].job_id);
              if (recpt) recpt.conflicts.push({ shard: sf, type: "missing_shard" });
            }
            continue;
          }

          let target_keys = this.collectTargetKeys(ops, engine_state);
          let tmp_sp = `${sp}.tmp.${process.pid}.${Date.now()}`;
          let self = this;

          let patch_res = await reconciler_stream_patcher.patchJsonObjectFile(sp, tmp_sp, target_keys, function (arg0_extracted) {
            let orig_keys = new Set(Object.keys(arg0_extracted));
            let shard_dirty = false;
            let deleted_keys = new Set();
            let inserted_keys = [];
            let replaced_keys = new Set();

            // Pre-flight SC-31 geometric-clipping check per job before mutating this shard
            let job_removed_coords = new Map();
            for (let x = 0; x < ops.length; x++) {
              let item = ops[x];
              let jid = item.job_id;
              if (blocked_jobs.has(jid)) continue;
              let sop = item.op || {};
              let op_t = String(sop.op || "");
              let rk = String(sop.key || "");
              let rec = arg0_extracted[rk];
              if (!rec || !Array.isArray(rec.coords) || rec.coords.length < 2) continue;

              let removes_record = (op_t === "delete_city");
              if (!removes_record && op_t === "patch_population" && rec.population && sop.years) {
                let rem_pos = false;
                let existing_yrs = Object.keys(rec.population);
                for (let y_i = 0; y_i < existing_yrs.length; y_i++) {
                  let yk = existing_yrs[y_i];
                  let next_v = Object.prototype.hasOwnProperty.call(sop.years, yk) ? sop.years[yk] : rec.population[yk];
                  if (next_v !== null && Number(next_v) > 0) {
                    rem_pos = true;
                    break;
                  }
                }
                let new_yrs = Object.keys(sop.years);
                for (let y_i = 0; y_i < new_yrs.length; y_i++) {
                  let yk = new_yrs[y_i];
                  if (sop.years[yk] !== null && Number(sop.years[yk]) > 0) {
                    rem_pos = true;
                    break;
                  }
                }
                if (!rem_pos) removes_record = true;
              }

              if (removes_record) {
                if (!job_removed_coords.has(jid)) job_removed_coords.set(jid, []);
                job_removed_coords.get(jid).push(rec.coords);
              }
            }

            for (let [jid, coord_list] of job_removed_coords.entries()) {
              let geo_chk = self.detectSyntheticGeometricClipping(coord_list);
              if (geo_chk.detected) {
                blocked_jobs.add(jid);
                let recpt = receipts.get(jid);
                if (recpt) {
                  recpt.status = "rejected_geometric_clipping";
                  recpt.conflicts.push({
                    metrics: geo_chk.metrics,
                    reason: "SC-31 / NO-GEOMETRIC-CLIPPING violation: synthetic geometric deletion or clipping pattern detected",
                    shape: geo_chk.shape,
                    shard: sf,
                    type: "geometric_clipping_rejected"
                  });
                }
              }
            }

            for (let x = 0; x < ops.length; x++) {
              let item = ops[x];
              if (blocked_jobs.has(item.job_id)) continue;
              let recpt = receipts.get(item.job_id);
              let did_mutate = self.applySingleCityOp(
                arg0_extracted,
                item,
                engine_state,
                batch_commit_rev,
                recpt,
                transfer_sources,
                deferred_list
              );
              if (did_mutate) {
                shard_dirty = true;
                let sop = item.op;
                for (let k_cand of [sop.key, sop.source_key, sop.target_key]) {
                  if (!k_cand) continue;
                  let k_str = String(k_cand);
                  let eff_key = (engine_state.tombstones[k_str] && engine_state.tombstones[k_str].action === "merged")
                    ? String(engine_state.tombstones[k_str].target_key)
                    : k_str;
                  if (arg0_extracted[eff_key] !== undefined) {
                    if (orig_keys.has(eff_key)) replaced_keys.add(eff_key);
                    else if (!inserted_keys.includes(eff_key)) inserted_keys.push(eff_key);
                  }
                  if (arg0_extracted[k_str] === undefined && orig_keys.has(k_str)) {
                    deleted_keys.add(k_str);
                  }
                }
              }
            }

            return {
              deleted_keys: deleted_keys,
              dirty: shard_dirty,
              inserted_keys: inserted_keys,
              replaced_keys: replaced_keys
            };
          });

          if (patch_res.dirty) {
            reconciler_stream_patcher.atomicRenameWithRetry(tmp_sp, sp);
            io_bytes_written += patch_res.new_bytes;
            io_bytes_written += await reconciler_stream_patcher.streamCopyFileAtomic(sp, path.join(transform_dir, sf));
            io_bytes_written += await reconciler_stream_patcher.streamCopyFileAtomic(sp, path.join(dv_dir, sf));

            let prev_d = city_deltas.get(sf) || { delta_bytes: 0, delta_count: 0 };
            prev_d.delta_count += (patch_res.new_count - patch_res.old_count);
            prev_d.delta_bytes += (patch_res.new_bytes - patch_res.old_bytes);
            city_deltas.set(sf, prev_d);
            if (!touched_city_shards.includes(sf)) touched_city_shards.push(sf);
            await reconciler_stream_patcher.yieldTick();
          }
        }

        pending_city_map = new Map();
        for (let i = 0; i < deferred_list.length; i++) {
          let d = deferred_list[i];
          if (!pending_city_map.has(d.shard)) pending_city_map.set(d.shard, []);
          pending_city_map.get(d.shard).push(d);
        }
      }

      if (city_deltas.size > 0) {
        let man_path = path.join(visu_dir, "stadester_manifest.json");
        if (fs.existsSync(man_path)) {
          let manifest = JSON.parse(fs.readFileSync(man_path, "utf8"));
          let regs = Array.isArray(manifest.regions) ? manifest.regions : [];
          let delta_entries = Array.from(city_deltas.entries());
          for (let i = 0; i < delta_entries.length; i++) {
            let [sf, d] = delta_entries[i];
            for (let x = 0; x < regs.length; x++) {
              if (Array.isArray(regs[x].files) && regs[x].files.includes(sf)) {
                regs[x].bytes = Math.max(0, Number(regs[x].bytes || 0) + d.delta_bytes);
                regs[x].count = Math.max(0, Number(regs[x].count || 0) + d.delta_count);
                break;
              }
            }
          }
          let total_cities = 0;
          for (let i = 0; i < regs.length; i++) total_cities += Number(regs[i].count || 0);
          manifest.generated_at = new Date().toISOString();
          manifest.total_cities = total_cities;
          manifest.total_entries = total_cities;

          let man_buf = Buffer.from(JSON.stringify(manifest, null, 2), "utf8");
          io_bytes_written += this.atomicWriteFileSync(man_path, man_buf);
          io_bytes_written += this.atomicWriteFileSync(path.join(transform_dir, "stadester_manifest.json"), man_buf);
          io_bytes_written += this.atomicWriteFileSync(path.join(dv_dir, "stadester_manifest.json"), man_buf);
        }
      }

      // Process metadata shards strictly one shard at a time via streaming patcher
      let meta_updates = new Map();
      let pending_meta_map = meta_ops_by_shard;
      for (let pass = 0; pass < 2 && pending_meta_map.size > 0; pass++) {
        let deferred_meta = [];
        let mfiles = Array.from(pending_meta_map.keys()).sort();
        for (let i = 0; i < mfiles.length; i++) {
          let mf = mfiles[i];
          let ops = pending_meta_map.get(mf) || [];
          ops.sort(function (arg0_a, arg1_b) {
            if (arg0_a.seq !== arg1_b.seq) return arg0_a.seq - arg1_b.seq;
            return Number(arg0_a.op_idx || 0) - Number(arg1_b.op_idx || 0);
          });

          let mp = path.join(meta_dir, mf);
          if (!fs.existsSync(mp)) {
            for (let x = 0; x < ops.length; x++) {
              let recpt = receipts.get(ops[x].job_id);
              if (recpt) recpt.conflicts.push({ shard: mf, shard_type: "meta", type: "missing_shard" });
            }
            continue;
          }

          let target_keys = this.collectTargetKeys(ops, engine_state);
          let tmp_mp = `${mp}.tmp.${process.pid}.${Date.now()}`;
          let self = this;

          let mpatch_res = await reconciler_stream_patcher.patchJsonShardAuto(mp, tmp_mp, target_keys, function (arg0_extracted) {
            let orig_keys = new Set(Object.keys(arg0_extracted));
            let deleted_keys = new Set();
            let inserted_keys = [];
            let meta_dirty = false;
            let replaced_keys = new Set();

            for (let x = 0; x < ops.length; x++) {
              let item = ops[x];
              if (blocked_jobs.has(item.job_id)) continue;
              let recpt = receipts.get(item.job_id);
              let changed = self.applySingleMetaOp(
                arg0_extracted,
                null,
                item,
                engine_state,
                batch_commit_rev,
                recpt,
                deferred_meta
              );
              if (changed) {
                meta_dirty = true;
                let mk = String((item.op && item.op.key) || "");
                let m_op_type = String((item.op && item.op.op) || "");
                if (mk) {
                  let eff_mk = (
                    m_op_type !== "delete_meta" &&
                    m_op_type !== "upsert_meta" &&
                    engine_state.tombstones[mk] &&
                    engine_state.tombstones[mk].action === "merged"
                  )
                    ? String(engine_state.tombstones[mk].target_key)
                    : mk;
                  if (arg0_extracted[eff_mk] !== undefined) {
                    if (orig_keys.has(eff_mk)) replaced_keys.add(eff_mk);
                    else if (!inserted_keys.includes(eff_mk)) inserted_keys.push(eff_mk);
                  }
                  if (arg0_extracted[mk] === undefined && orig_keys.has(mk)) {
                    deleted_keys.add(mk);
                  }
                }
              }
            }

            return {
              deleted_keys: deleted_keys,
              dirty: meta_dirty,
              inserted_keys: inserted_keys,
              replaced_keys: replaced_keys
            };
          });

          if (mpatch_res.dirty) {
            reconciler_stream_patcher.atomicRenameWithRetry(tmp_mp, mp);
            io_bytes_written += mpatch_res.new_bytes;
            meta_updates.set(mf, { count: mpatch_res.new_count, sha256: mpatch_res.sha256 });
            if (!touched_meta_shards.includes(mf)) touched_meta_shards.push(mf);
            await reconciler_stream_patcher.yieldTick();
          }
        }

        pending_meta_map = new Map();
        for (let i = 0; i < deferred_meta.length; i++) {
          let dm = deferred_meta[i];
          if (!pending_meta_map.has(dm.shard)) pending_meta_map.set(dm.shard, []);
          pending_meta_map.get(dm.shard).push(dm);
        }
      }

      if (meta_updates.size > 0) {
        let cm_path = path.join(meta_dir, "city_metadata_manifest.json");
        if (fs.existsSync(cm_path)) {
          let cm = JSON.parse(fs.readFileSync(cm_path, "utf8"));
          let shards = Array.isArray(cm.shards) ? cm.shards : [];
          let total_meta = 0;
          for (let i = 0; i < shards.length; i++) {
            let sh = shards[i];
            let upd = meta_updates.get(sh.file);
            if (upd) {
              sh.count = upd.count;
              sh.sha256 = upd.sha256;
            }
            total_meta += Number(sh.count || 0);
          }
          let now_iso = new Date().toISOString();
          cm.generated_at_gmt0 = now_iso;
          cm.updated_at_gmt0 = now_iso;
          cm.total_entries = total_meta;
          cm.total_records = total_meta;
          io_bytes_written += this.atomicWriteFileSync(cm_path, JSON.stringify(cm, null, 2));
        }
      }

      if (history_records.length > 0 && history_path) {
        fs.mkdirSync(path.dirname(history_path), { recursive: true });
        let seen_ids = new Set();
        if (fs.existsSync(history_path)) {
          let existing_lines = fs.readFileSync(history_path, "utf8").split(/\r?\n/);
          for (let i = 0; i < existing_lines.length; i++) {
            let ln = existing_lines[i].trim();
            if (!ln) continue;
            try {
              let parsed = JSON.parse(ln);
              if (parsed.conversationId) seen_ids.add(parsed.conversationId);
            } catch (e) {}
          }
        }
        let append_lines = [];
        let now_iso = new Date().toISOString();
        for (let i = 0; i < history_records.length; i++) {
          let hr = history_records[i];
          let r = Object.assign({}, hr.record);
          let cid = String(r.conversationId || "");
          let recpt = receipts.get(hr.job_id);
          if (cid && seen_ids.has(cid)) {
            if (recpt) recpt.conflicts.push({ conversationId: cid, type: "duplicate_history_id" });
            continue;
          }
          if (cid) seen_ids.add(cid);
          if (!r.logged_at) r.logged_at = now_iso;
          append_lines.push(`${JSON.stringify(r)}\n`);
          if (recpt) recpt.ops_applied++;
        }
        if (append_lines.length > 0) {
          let chunk = Buffer.from(append_lines.join(""), "utf8");
          fs.appendFileSync(history_path, chunk);
          io_bytes_written += chunk.length;
        }
      }

      for (let recpt of receipts.values()) {
        let has_sc32_reject = recpt.conflicts.some(function (arg0_c) {
          return arg0_c.type === "mass_culling_terminated";
        });
        if (has_sc32_reject) {
          recpt.fatal_exit_code = policy.fatal_exit_code || 42;
          recpt.status = "rejected_mass_culling_terminated";
          recpt.terminated = true;
          recpt.violation_code = "SC-32";
          continue;
        }
        let has_geo_reject = recpt.conflicts.some(function (arg0_c) {
          return arg0_c.type === "geometric_clipping_rejected";
        });
        if (has_geo_reject) {
          recpt.status = "rejected_geometric_clipping";
          continue;
        }
        let all_rejected = recpt.ops_applied === 0 && recpt.conflicts.some(function (arg0_c) {
          return arg0_c.resolution === "rejected_stale";
        });
        if (all_rejected) recpt.status = "rejected_stale";
      }

      if (touched_city_shards.length > 0 || touched_meta_shards.length > 0) {
        engine_state.revision = batch_commit_rev;
      } else {
        for (let recpt of receipts.values()) recpt.revision = engine_state.revision;
      }

      //Return statement
      return {
        io_bytes_written: io_bytes_written,
        needs_compile: touched_city_shards.length > 0 || touched_meta_shards.length > 0,
        receipts: receipts,
        revision: engine_state.revision,
        terminated_jobs: terminated_jobs,
        touched_city_shards: touched_city_shards,
        touched_meta_shards: touched_meta_shards
      };
    }
  };

  if (require.main !== module) {
    module.exports = { reconciler_diff_engine: reconciler_diff_engine };
  }
}
