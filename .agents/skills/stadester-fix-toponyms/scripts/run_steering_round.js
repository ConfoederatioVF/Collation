//Import modules
let child_process = require("child_process");
let fs = require("fs");
let path = require("path");

let SVEA_DEFAULT_ROOT = "f:/Active Projects/Project 1509 - SVEA";
let JSON5 = require(path.join(SVEA_DEFAULT_ROOT, "node_modules/json5"));
let { reconciler_client } = require("./reconciler_client");
let { reconciler_retention_guard } = require("./reconciler_retention_guard");

//Initialise functions
{
  let DEFAULT_CONFIG_PATH = path.resolve(__dirname, "../config/reconciler_config.json5");

  let round_driver = {
    /**
     * Normalises a label identically to validate_steering_gate.js for >= 85% coverage checks.
     * @alias round_driver.normLabel
     *
     * @param {string} arg0_s
     *
     * @returns {string}
     */
    normLabel (arg0_s) {
      return String(arg0_s || "")
        .normalize("NFD")
        .replace(/[\u0300-\u036f]/g, "")
        .toLowerCase()
        .replace(/\([^)]*\)/g, "")
        .replace(/[^a-z0-9]/g, "");
    },

    /**
     * Partitions panel definitions into balanced batches respecting max_panels (default 6).
     * @alias round_driver.partitionBatches
     *
     * @param {Array<Object>} arg0_panels
     * @param {number} [arg1_max_per_batch=6]
     *
     * @returns {Array<Array<Object>>}
     */
    partitionBatches (arg0_panels, arg1_max_per_batch) {
      //Convert from parameters
      let max_per = Math.max(1, Number(arg1_max_per_batch || 6));
      let panels = Array.isArray(arg0_panels) ? arg0_panels : [];

      //Declare local instance variables
      let batch_count = Math.max(1, Math.ceil(panels.length/max_per));
      let batches = [];
      let base_size = Math.floor(panels.length/batch_count);
      let extra = panels.length % batch_count;
      let cursor = 0;

      //Function body
      for (let i = 0; i < batch_count; i++) {
        let size = base_size + (i >= (batch_count - extra) ? 1 : 0);
        batches.push(panels.slice(cursor, cursor + size));
        cursor += size;
      }

      //Return statement
      return batches;
    },

    /**
     * Executes a child script synchronously and throws a clear error if non-zero.
     * @alias round_driver.runToolSync
     *
     * @param {string} arg0_bin
     * @param {Array<string>} arg1_args
     * @param {string} arg2_cwd
     *
     * @returns {Object}
     */
    runToolSync (arg0_bin, arg1_args, arg2_cwd) {
      let res = child_process.spawnSync(arg0_bin, arg1_args, {
        cwd: arg2_cwd,
        encoding: "utf8",
        env: Object.assign({}, process.env, { CUDA_VISIBLE_DEVICES: "" }),
        windowsHide: true
      });
      if (res.status !== 0) {
        throw new Error(`Command failed (${arg0_bin} ${arg1_args.join(" ")}): ${res.stderr || res.stdout}`);
      }
      return res;
    },

    /**
     * Prepares an isolated round workspace with a disjoint Reconciler lease, exports, PNGs, and auditor batches.
     * @alias round_driver.prepareRound
     *
     * @param {Object} arg0_opts
     *
     * @returns {Promise<Object>}
     */
    async prepareRound (arg0_opts) {
      //Convert from parameters
      let opts = (arg0_opts) ? arg0_opts : {};

      //Declare local instance variables
      let cfg_path = path.resolve(opts.config_path || DEFAULT_CONFIG_PATH);
      let cfg = JSON5.parse(fs.readFileSync(cfg_path, "utf8"));
      let max_rounds = opts.max_rounds !== undefined ? Number(opts.max_rounds) : null;
      let mode = opts.mode === "full_certification" ? "full_certification" : "parallel_slice";
      let round_num = Math.max(1, Number(opts.round || 1));
      let swarm_id = String(opts.swarm_id || `swarm_${process.pid}`).trim();
      let swarms_root = path.resolve(opts.swarm_root || cfg.paths.swarms_dir);

      // Optional test-only cap; production runs have max_rounds === null (unbounded).
      if (max_rounds !== null && Number.isFinite(max_rounds) && round_num > max_rounds) {
        return {
          max_rounds: max_rounds,
          ok: false,
          reason: `TEST_MAX_ROUNDS_REACHED (round=${round_num} > max_rounds=${max_rounds})`,
          round: round_num,
          swarm_id: swarm_id
        };
      }

      //Function body
      let lease_res = await reconciler_client.acquireLease({
        count: Number(opts.cells || (cfg.lease && cfg.lease.default_cells_per_swarm) || 6),
        mode: mode,
        pid: process.pid,
        reuse_existing: true,
        swarm_id: swarm_id
      }, opts);

      if (!lease_res.ok) return lease_res;

      let round_dir = path.join(swarms_root, swarm_id, `round_${round_num}`);
      let swarm_dir = path.join(swarms_root, swarm_id);
      let state_dir = path.resolve(opts.state_dir || cfg.paths.state_dir);
      let baseline_path = path.join(state_dir, "retention_baseline.json");
      let round_baseline_path = path.join(swarm_dir, "round_1_panel_baseline.json");
      let export_dir = path.join(round_dir, "exports");
      let png_dir = path.join(round_dir, "pngs");
      let receipts_dir = path.join(round_dir, "receipts");
      let spec_path = path.join(round_dir, "panel_spec.json");
      let man_out_path = path.join(round_dir, "rendered_manifest_audit.json");

      fs.mkdirSync(export_dir, { recursive: true });
      fs.mkdirSync(png_dir, { recursive: true });
      fs.mkdirSync(receipts_dir, { recursive: true });
      fs.writeFileSync(spec_path, JSON.stringify(lease_res.panels, null, 2), "utf8");

      if (!opts.skip_export) {
        let exporter_path = path.join(cfg.paths.dataview_root, "scripts/export_live_dataview_panels.ts");
        let renderer_path = path.join(cfg.paths.svea_root, "tests/alignment/render_steering_panels.py");
        let verifier_path = path.join(cfg.paths.svea_root, "tests/alignment/verify_rendered_manifest.js");

        this.runToolSync(process.execPath, [
          exporter_path,
          `--panel-spec=${spec_path}`,
          `--output-dir=${export_dir}`,
          "--no-prune-rand"
        ], cfg.paths.dataview_root);

        let render_args = [
          renderer_path,
          `--export-dir=${export_dir}`,
          `--png-dir=${png_dir}`
        ];
        if (fs.existsSync(baseline_path)) render_args.push(`--baseline=${baseline_path}`);
        if (fs.existsSync(round_baseline_path)) render_args.push(`--round-baseline=${round_baseline_path}`);
        this.runToolSync("python", render_args, cfg.paths.svea_root);

        this.runToolSync(process.execPath, [
          verifier_path,
          `--png-dir=${png_dir}`,
          `--out=${man_out_path}`
        ], cfg.paths.svea_root);

        let sidecars = fs.readdirSync(png_dir).filter(function (arg0_f) { return arg0_f.endsWith(".labels.json"); }).sort();
        if (round_num === 1 && !fs.existsSync(round_baseline_path)) {
          let r1_bl = {};
          for (let scf of sidecars) {
            let sc = JSON.parse(fs.readFileSync(path.join(png_dir, scf), "utf8"));
            r1_bl[sc.panel_id] = {
              label_keys: (sc.labels || []).map(function (arg0_l) { return arg0_l.key; }).filter(Boolean),
              raw_total_active_in_bbox: Number(sc.raw_total_active_in_bbox || sc.total_active_in_bbox || 0),
              total_active_in_bbox: Number(sc.total_active_in_bbox || 0)
            };
          }
          fs.writeFileSync(round_baseline_path, JSON.stringify(r1_bl, null, 2), "utf8");
        } else if (round_num > 1) {
          let policy = reconciler_retention_guard.getPolicy(cfg);
          let r1_map = fs.existsSync(round_baseline_path) ? JSON.parse(fs.readFileSync(round_baseline_path, "utf8")) : {};
          for (let scf of sidecars) {
            let sc = JSON.parse(fs.readFileSync(path.join(png_dir, scf), "utf8"));
            let base_cnt = Number(sc.baseline_active_in_bbox || (r1_map[sc.panel_id] && r1_map[sc.panel_id].raw_total_active_in_bbox) || 0);
            let cur_cnt = Number(sc.raw_total_active_in_bbox || sc.total_active_in_bbox || 0);
            if (base_cnt >= 20 && (cur_cnt/base_cnt) < policy.min_panel_active_retention_ratio) {
              let reason = `SC-32 panel_retention_floor breached on '${sc.panel_id}' at round ${round_num}: ${cur_cnt}/${base_cnt} (${((cur_cnt/base_cnt)*100).toFixed(1)}%) < ${(policy.min_panel_active_retention_ratio*100).toFixed(0)}%`;
              reconciler_retention_guard.recordViolationAndTripwire(state_dir, {
                category: "panel_retention_floor",
                counts: { baseline: base_cnt, current: cur_cnt, panel: sc.panel_id, round: round_num },
                reason: reason,
                source: "run_steering_round",
                swarm_id: swarm_id
              }, {
                arm_tripwire: Boolean(policy.arm_agent_tripwire_on_violation),
                fatal_exit_code: Number(policy.fatal_exit_code || 42)
              });
              return {
                error: reason,
                fatal_exit_code: Number(policy.fatal_exit_code || 42),
                ok: false,
                terminated: true,
                violation_code: "SC-32"
              };
            }
            let r1_keys = (r1_map[sc.panel_id] && Array.isArray(r1_map[sc.panel_id].label_keys))
              ? r1_map[sc.panel_id].label_keys
              : [];
            if (r1_keys.length >= 15) {
              let cur_keys = new Set((sc.labels || []).map(function (arg0_l) { return arg0_l.key; }).filter(Boolean));
              let peeled = 0;
              for (let rk of r1_keys) {
                if (!cur_keys.has(rk)) peeled++;
              }
              let churn_ratio = peeled/r1_keys.length;
              if (churn_ratio > policy.max_round_label_peel_churn_ratio) {
                let reason = `SC-32 peel_churn_circuit_breaker tripped on '${sc.panel_id}' at round ${round_num}: ${peeled}/${r1_keys.length} (${(churn_ratio*100).toFixed(1)}%) Round-1 label keys disappeared (> ${(policy.max_round_label_peel_churn_ratio*100).toFixed(0)}%)`;
                reconciler_retention_guard.recordViolationAndTripwire(state_dir, {
                  category: "peel_churn_circuit_breaker",
                  counts: { baseline_keys: r1_keys.length, panel: sc.panel_id, peeled_keys: peeled, ratio: Number(churn_ratio.toFixed(4)), round: round_num },
                  reason: reason,
                  source: "run_steering_round",
                  swarm_id: swarm_id
                }, {
                  arm_tripwire: Boolean(policy.arm_agent_tripwire_on_violation),
                  fatal_exit_code: Number(policy.fatal_exit_code || 42)
                });
                return {
                  error: reason,
                  fatal_exit_code: Number(policy.fatal_exit_code || 42),
                  ok: false,
                  terminated: true,
                  violation_code: "SC-32"
                };
              }
            }
          }
        }
      }

      let batches = this.partitionBatches(lease_res.panels, 6);

      //Return statement
      return {
        batch_count: batches.length,
        batches: batches.map(function (arg0_b, arg1_idx) {
          return {
            batch_index: arg1_idx + 1,
            filenames: arg0_b.map(function (arg0_p) { return `${arg0_p.id}.png`; }),
            panel_ids: arg0_b.map(function (arg0_p) { return arg0_p.id; })
          };
        }),
        export_dir: export_dir,
        lease_id: lease_res.lease_id,
        manifest_audit_path: man_out_path,
        mode: mode,
        ok: true,
        panel_spec_path: spec_path,
        panels_assigned: lease_res.panels.length,
        png_dir: png_dir,
        receipts_dir: receipts_dir,
        round: round_num,
        round_dir: round_dir,
        swarm_id: swarm_id
      };
    },

    /**
     * Checks Pro blind visual receipts (>= 85% coverage, non-reused Pro IDs) and retires IDs on rejection.
     * @alias round_driver.checkReceipts
     *
     * @param {Object} arg0_opts
     *
     * @returns {Promise<Object>}
     */
    async checkReceipts (arg0_opts) {
      //Convert from parameters
      let opts = (arg0_opts) ? arg0_opts : {};

      //Declare local instance variables
      let cfg_path = path.resolve(opts.config_path || DEFAULT_CONFIG_PATH);
      let cfg = JSON5.parse(fs.readFileSync(cfg_path, "utf8"));
      let errors = [];
      let history_path = path.resolve(opts.history_path || cfg.paths.history_path);
      let min_cov = Number(opts.min_coverage || 0.85);
      let png_dir = path.resolve(opts.png_dir || path.join(cfg.paths.svea_root, "tests/diagnostics/stadester_uud/steering_pngs/steering_v2"));
      let retire_records = [];
      let total_defects = 0;
      let total_panels = 0;
      let vis_files = Array.isArray(opts.visual_receipts) ? opts.visual_receipts : [];

      //Function body
      let retired_ids = new Set();
      if (fs.existsSync(history_path)) {
        for (let ln of fs.readFileSync(history_path, "utf8").split(/\r?\n/)) {
          if (!ln.trim()) continue;
          try {
            let rec = JSON.parse(ln);
            if (rec.conversationId) retired_ids.add(rec.conversationId);
          } catch (e) {}
        }
      }

      let batch_seen_ids = new Set();
      let coverages = {};

      for (let i = 0; i < vis_files.length; i++) {
        let vf = vis_files[i];
        let r = JSON.parse(fs.readFileSync(vf, "utf8"));
        let cid = String(r.conversationId || "");
        if (!cid) errors.push(`Missing conversationId in ${vf}`);
        else if (retired_ids.has(cid) || batch_seen_ids.has(cid)) errors.push(`Reused conversationId ${cid} in ${vf}`);
        if (cid) {
          batch_seen_ids.add(cid);
          retire_records.push({
            conversationId: cid,
            file: vf,
            role: "blind_visual_auditor",
            status: "CONSUMED"
          });
        }
        if (String(r.model || "").toLowerCase() !== "pro") {
          errors.push(`Invalid model=${r.model} in ${vf}, expected 'pro'`);
        }

        let audits = Array.isArray(r.panel_audits) ? r.panel_audits : [];
        for (let x = 0; x < audits.length; x++) {
          let pa = audits[x];
          total_panels++;
          let fname = path.basename(String(pa.filename || ""));
          let lpath = path.join(png_dir, fname.replace(/\.png$/i, ".labels.json"));
          if (!fs.existsSync(lpath)) {
            errors.push(`Missing sidecar labels.json for ${fname}`);
            continue;
          }
          let gt = JSON.parse(fs.readFileSync(lpath, "utf8"));
          let gt_labels = Array.isArray(gt.labels) ? gt.labels : [];
          let trans = Array.isArray(pa.transcribed_labels) ? pa.transcribed_labels : [];
          let trans_norms = new Set(trans.map(function (arg0_t) { return round_driver.normLabel(arg0_t.label); }).filter(Boolean));
          let matched = 0;
          for (let y = 0; y < gt_labels.length; y++) {
            if (trans_norms.has(this.normLabel(gt_labels[y].label))) matched++;
          }
          let cov = gt_labels.length > 0 ? matched/gt_labels.length : 1.0;
          coverages[fname] = Number(cov.toFixed(3));
          if (cov < min_cov) {
            errors.push(`Skim rejected on ${fname}: coverage=${(cov*100).toFixed(1)}% < ${(min_cov*100).toFixed(0)}%`);
          }
          let df = Number(pa.defects_found || 0);
          total_defects += df;
          if (df > 0) errors.push(`Visual defects found on ${fname}: ${df}`);
        }
      }

      if (vis_files.length === 0) errors.push("No visual receipts provided");

      let passed = errors.length === 0 && total_defects === 0;
      let retired_ids_out = [];

      if (!passed && opts.retire_on_fail !== false && retire_records.length > 0) {
        let sub = await reconciler_client.submitDiff({
          history_ops: [{ op: "append_auditor_history", records: retire_records }],
          swarm_id: opts.swarm_id || "round_driver_retire"
        }, opts);
        await reconciler_client.waitJob(sub.job_id, opts);
        retired_ids_out = retire_records.map(function (arg0_r) { return arg0_r.conversationId; });
      }

      //Return statement
      return {
        coverages: coverages,
        errors: errors,
        passed: passed,
        redteam_allowed: passed,
        retired_ids: retired_ids_out,
        total_defects: total_defects,
        total_panels: total_panels
      };
    },

    /**
     * Submits a diff file to the Reconciler FIFO queue and waits for commit (and compile if requested).
     * @alias round_driver.commitDiff
     *
     * @param {Object} arg0_opts
     *
     * @returns {Promise<Object>}
     */
    async commitDiff (arg0_opts) {
      let opts = (arg0_opts) ? arg0_opts : {};
      let diff_obj = JSON.parse(fs.readFileSync(opts.file, "utf8"));
      let sub = await reconciler_client.submitDiff(diff_obj, opts);
      if (sub.http_status === 403 || sub.terminated === true || sub.violation_code === "SC-32") {
        return sub;
      }
      let waited = await reconciler_client.waitJob(sub.job_id, {
        config_path: opts.config_path,
        state_dir: opts.state_dir,
        wait_compile: Boolean(opts.wait_compile)
      });
      if (waited && waited.job && waited.job.status === "rejected_mass_culling_terminated") {
        waited.fatal_exit_code = Number(waited.job.fatal_exit_code || 42);
        waited.terminated = true;
        waited.violation_code = "SC-32";
      }
      return waited;
    },

    /**
     * Runs final validate_steering_gate.js certification and releases lease cleanly.
     * @alias round_driver.certifyRound
     *
     * @param {Object} arg0_opts
     *
     * @returns {Promise<Object>}
     */
    async certifyRound (arg0_opts) {
      let opts = (arg0_opts) ? arg0_opts : {};
      let cfg_path = path.resolve(opts.config_path || DEFAULT_CONFIG_PATH);
      let cfg = JSON5.parse(fs.readFileSync(cfg_path, "utf8"));
      let validator_path = path.join(cfg.paths.svea_root, "tests/alignment/validate_steering_gate.js");

      let cli_args = [
        validator_path,
        `--visual-receipts=${(opts.visual_receipts || []).join(",")}`,
        `--redteam-receipt=${opts.redteam_receipt || ""}`
      ];
      if (opts.png_dir) cli_args.push(`--png-dir=${opts.png_dir}`);
      if (opts.history_path) cli_args.push(`--history=${opts.history_path}`);
      if (opts.signoff_path) cli_args.push(`--signoff=${opts.signoff_path}`);
      if (opts.global_scan_path) cli_args.push(`--global-scan=${opts.global_scan_path}`);
      if (opts.manifest_audit_path) cli_args.push(`--manifest-audit=${opts.manifest_audit_path}`);
      if (opts.retention_audit_path) cli_args.push(`--retention-audit=${opts.retention_audit_path}`);
      if (opts.state_dir) cli_args.push(`--state-dir=${opts.state_dir}`);
      if (opts.contract_path) cli_args.push(`--contract=${opts.contract_path}`);
      if (opts.sandbox_dirs_path) cli_args.push(`--sandbox-dirs=${opts.sandbox_dirs_path}`);

      let proc = child_process.spawnSync(process.execPath, cli_args, {
        cwd: cfg.paths.svea_root,
        encoding: "utf8",
        env: Object.assign({}, process.env, { VISCOUNT_STEERING_GATE_TOKEN: "AUTHORIZED_GATE_WRITE" }),
        windowsHide: true
      });

      let parsed = {};
      try { parsed = JSON.parse(proc.stdout || "{}"); } catch (e) { parsed = { ok: false, stdout: proc.stdout, stderr: proc.stderr }; }

      if (proc.status === 0 && parsed.ok && opts.release_lease && opts.swarm_id) {
        await reconciler_client.releaseLease({ swarm_id: opts.swarm_id }, opts);
      }

      return Object.assign({ exit_code: proc.status }, parsed);
    }
  };

  if (require.main === module) {
    let args = process.argv.slice(2);
    let cmd = String(args[0] || "prepare");
    let opts = {};

    for (let i = 1; i < args.length; i++) {
      let tok = String(args[i] || "");
      if (tok.startsWith("--config=")) opts.config_path = tok.slice(9).trim();
      else if (tok.startsWith("--state-dir=")) opts.state_dir = tok.slice(12).trim();
      else if (tok.startsWith("--swarm-id=")) opts.swarm_id = tok.slice(11).trim();
      else if (tok.startsWith("--swarm-root=")) opts.swarm_root = tok.slice(13).trim();
      else if (tok.startsWith("--round=")) opts.round = Number(tok.slice(8));
      else if (tok.startsWith("--max-rounds=")) opts.max_rounds = Number(tok.slice(13));
      else if (tok.startsWith("--mode=")) opts.mode = tok.slice(7).trim();
      else if (tok.startsWith("--cells=")) opts.cells = Number(tok.slice(8));
      else if (tok === "--skip-export") opts.skip_export = true;
      else if (tok === "--skip-compile") opts.skip_compile = true;
      else if (tok === "--wait-compile") opts.wait_compile = true;
      else if (tok === "--release-lease") opts.release_lease = true;
      else if (tok === "--no-retire-on-fail") opts.retire_on_fail = false;
      else if (tok.startsWith("--png-dir=")) opts.png_dir = tok.slice(10).trim();
      else if (tok.startsWith("--history=")) opts.history_path = tok.slice(10).trim();
      else if (tok.startsWith("--signoff=")) opts.signoff_path = tok.slice(10).trim();
      else if (tok.startsWith("--global-scan=")) opts.global_scan_path = tok.slice(14).trim();
      else if (tok.startsWith("--manifest-audit=")) opts.manifest_audit_path = tok.slice(17).trim();
      else if (tok.startsWith("--retention-audit=")) opts.retention_audit_path = tok.slice(18).trim();
      else if (tok.startsWith("--contract=")) opts.contract_path = tok.slice(11).trim();
      else if (tok.startsWith("--sandbox-dirs=")) opts.sandbox_dirs_path = tok.slice(15).trim();
      else if (tok.startsWith("--visual-receipts=")) {
        opts.visual_receipts = tok.slice(18).split(",").map(function (arg0_s) { return arg0_s.trim(); }).filter(Boolean);
      } else if (tok.startsWith("--redteam-receipt=")) {
        opts.redteam_receipt = tok.slice(18).trim();
      } else if (tok.startsWith("--file=")) {
        opts.file = tok.slice(7).trim();
      }
    }

    let execCmd = async function () {
      let out = null;
      if (cmd === "prepare") out = await round_driver.prepareRound(opts);
      else if (cmd === "check-receipts") out = await round_driver.checkReceipts(opts);
      else if (cmd === "commit-diff") out = await round_driver.commitDiff(opts);
      else if (cmd === "certify") out = await round_driver.certifyRound(opts);
      else if (cmd === "release") out = await reconciler_client.releaseLease({ swarm_id: opts.swarm_id }, opts);
      else throw new Error(`Unknown run_steering_round command: ${cmd}`);

      console.log(JSON.stringify(out, null, 2));
      if (out && (
        out.terminated === true ||
        out.violation_code === "SC-32" ||
        (out.job && out.job.status === "rejected_mass_culling_terminated")
      )) {
        console.error(`[FATAL SC-32 ANTI-CULLING TERMINATION] ${out.error || (out.job && out.job.conflicts && out.job.conflicts[0] && out.job.conflicts[0].reason) || "Swarm terminated and blacklisted."}`);
        process.exit(42);
      }
      if (out && (out.ok === false || out.passed === false)) process.exit(1);
    };

    execCmd().catch(function (arg0_err) {
      console.error(`[run_steering_round] ${arg0_err.stack || arg0_err.message}`);
      process.exit(1);
    });
  } else {
    module.exports = { round_driver: round_driver };
  }
}
