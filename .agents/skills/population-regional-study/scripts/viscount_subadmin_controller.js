//Import modules
let { execFileSync } = require("node:child_process");
let fs = require("node:fs");
let path = require("node:path");

//Initialise functions
{
  let CANONICAL_REGIONS = [
    "CENTAUR", "POLARIS", "PRETA", "JADE", "INDUS", "CASTLE", "MANDALA",
    "SARAY", "HANDBOOK", "MAGNETIC", "QUIPU", "JAGUAR", "AUSTRAL", "NICETHI"
  ];
  let SVEA_ROOT = path.resolve(__dirname, "../../../..");
  let AUDIT_SCRIPT = path.join(SVEA_ROOT, ".agents/skills/population-regional-study/scripts/audit_areal_masks.js");
  let DEFAULT_HOOKS_DIR = path.join(SVEA_ROOT, "tests/subadmin_stop_hooks");

  let viscount_subadmin_controller = {
    /**
     * Approves a region after running `audit_areal_masks.js --audit-subadmin` and checking QA visual inspection notes.
     * @alias viscount_subadmin_controller.approveRegion
     *
     * @param {string} arg0_region
     * @param {string} arg1_notes_arg
     * @param {Object} [arg2_options]
     *
     * @returns {Object}
     */
    approveRegion (arg0_region, arg1_notes_arg, arg2_options) {
      //Convert from parameters
      let notes_arg = String(arg1_notes_arg || "").trim();
      let options = arg2_options || {};
      let region = String(arg0_region || "").trim().toUpperCase();

      //Declare local instance variables
      let hooks_dir = options.hooks_dir || DEFAULT_HOOKS_DIR;
      let lock_path = path.join(hooks_dir, `${region}.lock.json`);
      let reg_dir = options.region_dir || path.join(SVEA_ROOT, "histmap/1.data_raw/population_regional", region);
      let sub_dir = path.join(reg_dir, "_shared/subadmin_hgis");

      //Guard clauses
      if (!CANONICAL_REGIONS.includes(region)) {
        console.error(`[viscount_subadmin_controller] Unknown region: ${region}`);
        return { ok: false, error: "UNKNOWN_REGION" };
      }
      if (!fs.existsSync(lock_path)) {
        console.error(`[viscount_subadmin_controller] Missing lock file for ${region}: ${lock_path}`);
        return { ok: false, error: "MISSING_LOCK" };
      }

      //Function body
      let lock = this.readJson(lock_path);
      if (!options.skip_external_audit) {
        try {
          execFileSync(process.execPath, [AUDIT_SCRIPT, reg_dir, "--audit-subadmin"], {
            encoding: "utf8",
            stdio: ["ignore", "pipe", "pipe"]
          });
        } catch (err) {
          let err_out = String((err && err.stderr) || (err && err.stdout) || err.message || "audit_areal_masks failed");
          let short_msg = err_out.split(/\r?\n/).filter(Boolean).slice(0, 6).join(" | ");
          this.rejectRegion(region, `Programmatic audit failed: ${short_msg}`, options);
          return { ok: false, error: "AUDIT_FAILED", details: short_msg };
        }
      }

      let insp = [];
      if (Array.isArray(options.qa_entries) && options.qa_entries.length > 0) {
        insp = options.qa_entries;
      }
      if (options.notes_b64) {
        try {
          notes_arg = Buffer.from(String(options.notes_b64), "base64").toString("utf8");
        } catch (e) {}
      }
      if (insp.length === 0 && notes_arg) {
        let raw_json = notes_arg;
        if (fs.existsSync(notes_arg)) raw_json = fs.readFileSync(notes_arg, "utf8");
        try {
          let parsed = JSON.parse(raw_json);
          if (Array.isArray(parsed)) insp = parsed;
          else if (parsed && Array.isArray(parsed.inspected_visual_pngs)) insp = parsed.inspected_visual_pngs;
        } catch (e) {
          insp = [{ file: "qa_visuals", notes: notes_arg }];
        }
      }

      let qa_dir = path.join(sub_dir, "qa_visuals");
      if (insp.length === 0 && fs.existsSync(qa_dir)) {
        console.error(`[viscount_subadmin_controller] Approval requires explicit --qa-notes-json inspecting qa_visuals PNGs for ${region}.`);
        return { ok: false, error: "MISSING_QA_NOTES" };
      }

      let seen = new Set();
      for (let i = 0; i < insp.length; i++) {
        let item = insp[i] || {};
        let ntxt = String(item.notes || "").trim();
        let fref = String(item.file || item.path || "").trim();
        if (ntxt.length < 30 || seen.has(ntxt)) {
          console.error(`[viscount_subadmin_controller] Invalid/duplicate QA inspection note at index ${i}.`);
          return { ok: false, error: "INVALID_QA_NOTES" };
        }
        seen.add(ntxt);
        if (!fref || (!fs.existsSync(fref) && !fs.existsSync(path.join(qa_dir, path.basename(fref))))) {
          console.error(`[viscount_subadmin_controller] QA PNG file not found for sign-off: ${fref}`);
          return { ok: false, error: "MISSING_QA_FILE" };
        }
      }

      let signoff_obj = {
        approved_at: new Date().toISOString(),
        auditor_conv_id: lock.auditor_id || "auditor",
        auditor_role: "viscount_subadmin_auditor",
        inspected_visual_pngs: insp,
        region: region,
        round: Number(lock.round || 0),
        status: "APPROVED",
        verified_by_separate_auditor: true,
        worker_conv_id: lock.worker_id || "worker",
        worker_role: "viscount_subadmin_worker"
      };
      if (!fs.existsSync(sub_dir)) fs.mkdirSync(sub_dir, { recursive: true });
      this.writeJson(path.join(sub_dir, "subadmin_audit_signoff.json"), signoff_obj);

      lock.active = false;
      lock.findings = [];
      lock.state = "APPROVED";
      lock.updated_at = new Date().toISOString();
      this.writeJson(lock_path, lock);
      this.updateMasterRegionState(region, "APPROVED", hooks_dir);

      //Return statement
      return { ok: true, region: region, state: "APPROVED" };
    },

    /**
     * Binds a freshly spawned read-only auditor `conversationId` to an existing region lock.
     * @alias viscount_subadmin_controller.bindAuditor
     *
     * @param {string} arg0_region
     * @param {string} arg1_auditor_id
     * @param {Object} [arg2_options]
     *
     * @returns {Object}
     */
    bindAuditor (arg0_region, arg1_auditor_id, arg2_options) {
      //Convert from parameters
      let auditor_id = String(arg1_auditor_id || "").trim();
      let options = arg2_options || {};
      let region = String(arg0_region || "").trim().toUpperCase();

      //Declare local instance variables
      let hooks_dir = options.hooks_dir || DEFAULT_HOOKS_DIR;
      let lock_path = path.join(hooks_dir, `${region}.lock.json`);

      //Guard clauses
      if (!CANONICAL_REGIONS.includes(region) || !auditor_id || !fs.existsSync(lock_path)) {
        console.error(`[viscount_subadmin_controller] Invalid bindAuditor params for ${region}.`);
        return { ok: false, error: "INVALID_BIND_AUDITOR" };
      }

      //Function body
      let lock = this.readJson(lock_path);
      if (lock.worker_id === auditor_id) {
        console.error(`[viscount_subadmin_controller] Auditor ID cannot match worker ID for ${region}.`);
        return { ok: false, error: "SAME_WORKER_AND_AUDITOR" };
      }
      lock.auditor_id = auditor_id;
      lock.updated_at = new Date().toISOString();
      this.writeJson(lock_path, lock);

      //Return statement
      return { ok: true, auditor_id: auditor_id, region: region };
    },

    /**
     * Initialises the master orchestrator stop-hook lock file.
     * @alias viscount_subadmin_controller.initMaster
     *
     * @param {string} arg0_conv_id
     * @param {Object} [arg1_options]
     *
     * @returns {Object}
     */
    initMaster (arg0_conv_id, arg1_options) {
      //Convert from parameters
      let conv_id = String(arg0_conv_id || "").trim();
      let options = arg1_options || {};

      //Declare local instance variables
      let hooks_dir = options.hooks_dir || DEFAULT_HOOKS_DIR;
      let master_path = path.join(hooks_dir, "MASTER_ORCHESTRATOR.lock.json");
      let reg_map = {};

      //Function body
      for (let i = 0; i < CANONICAL_REGIONS.length; i++)
        reg_map[CANONICAL_REGIONS[i]] = "PENDING";
      let payload = {
        active: true,
        conv_id: conv_id,
        created_at: new Date().toISOString(),
        final_audit_passed: false,
        nwm_verified: false,
        regions: reg_map,
        state: "BATCH_PROCESSING",
        updated_at: new Date().toISOString(),
        waiting_for_subagents: false
      };
      this.writeJson(master_path, payload);

      //Return statement
      return { ok: true, master_path: master_path };
    },

    /**
     * Initialises a region lock for a separate worker + read-only auditor pair.
     * @alias viscount_subadmin_controller.initRegion
     *
     * @param {string} arg0_region
     * @param {string} arg1_worker_id
     * @param {string} arg2_auditor_id
     * @param {Object} [arg3_options]
     *
     * @returns {Object}
     */
    initRegion (arg0_region, arg1_worker_id, arg2_auditor_id, arg3_options) {
      //Convert from parameters
      let auditor_id = String(arg2_auditor_id || "").trim();
      let options = arg3_options || {};
      let region = String(arg0_region || "").trim().toUpperCase();
      let worker_id = String(arg1_worker_id || "").trim();

      //Declare local instance variables
      let hooks_dir = options.hooks_dir || DEFAULT_HOOKS_DIR;
      let lock_path = path.join(hooks_dir, `${region}.lock.json`);

      //Guard clauses
      if (!CANONICAL_REGIONS.includes(region) || !worker_id || !auditor_id || worker_id === auditor_id) {
        console.error(`[viscount_subadmin_controller] Invalid initRegion params for ${region}.`);
        return { ok: false, error: "INVALID_PARAMS" };
      }

      //Function body
      let payload = {
        active: true,
        auditor_id: auditor_id,
        findings: [],
        region: region,
        round: 1,
        state: "WORKER_SCRAPE_AND_BUILD",
        updated_at: new Date().toISOString(),
        worker_id: worker_id
      };
      this.writeJson(lock_path, payload);
      this.updateMasterRegionState(region, "WORKER_SCRAPE_AND_BUILD", hooks_dir);

      //Return statement
      return { ok: true, lock_path: lock_path };
    },

    /**
     * Lifts the master orchestrator stop hook once all 14 regions, final audit, and NWM checks pass.
     * @alias viscount_subadmin_controller.liftMasterHook
     *
     * @param {Object} [arg0_options]
     *
     * @returns {Object}
     */
    liftMasterHook (arg0_options) {
      //Convert from parameters
      let options = arg0_options || {};

      //Declare local instance variables
      let hooks_dir = options.hooks_dir || DEFAULT_HOOKS_DIR;
      let master_path = path.join(hooks_dir, "MASTER_ORCHESTRATOR.lock.json");

      //Guard clauses
      if (!fs.existsSync(master_path)) {
        console.error("[viscount_subadmin_controller] Missing MASTER_ORCHESTRATOR.lock.json.");
        return { ok: false, error: "MISSING_MASTER" };
      }

      //Function body
      let master = this.readJson(master_path);
      let unapproved = [];
      for (let i = 0; i < CANONICAL_REGIONS.length; i++) {
        let rk = CANONICAL_REGIONS[i];
        if (!master.regions || master.regions[rk] !== "APPROVED") unapproved.push(rk);
      }
      if (unapproved.length > 0) {
        console.error(`[viscount_subadmin_controller] Cannot lift hook; unapproved regions: ${unapproved.join(", ")}`);
        return { ok: false, error: "UNAPPROVED_REGIONS", unapproved: unapproved };
      }
      if (!master.final_audit_passed || !master.nwm_verified) {
        console.error("[viscount_subadmin_controller] Cannot lift hook before final_audit_passed and nwm_verified are true.");
        return { ok: false, error: "INCOMPLETE_VERIFICATION" };
      }

      master.active = false;
      master.lifted_at = new Date().toISOString();
      master.state = "READY_FOR_VELKSCALA";
      master.updated_at = new Date().toISOString();
      master.waiting_for_subagents = false;
      this.writeJson(master_path, master);

      //Return statement
      return { ok: true, state: "READY_FOR_VELKSCALA" };
    },

    /**
     * Parses CLI arguments into an action descriptor.
     * @alias viscount_subadmin_controller.parseCli
     *
     * @param {Array<string>} arg0_argv
     *
     * @returns {Object}
     */
    parseCli (arg0_argv) {
      //Convert from parameters
      let argv = Array.isArray(arg0_argv) ? arg0_argv : [];

      //Declare local instance variables
      let out = { positional: [] };

      //Function body
      for (let i = 0; i < argv.length; i++) {
        let tok = String(argv[i] || "");
        if (tok.startsWith("--")) {
          let eq = tok.indexOf("=");
          if (eq !== -1) {
            out[tok.slice(2, eq)] = tok.slice(eq + 1);
          } else {
            let key = tok.slice(2);
            let nxt = argv[i + 1];
            if (nxt !== undefined && !String(nxt).startsWith("--")) {
              out[key] = String(nxt);
              i++;
            } else {
              out[key] = true;
            }
          }
        } else {
          out.positional.push(tok);
        }
      }

      //Return statement
      return out;
    },

    /**
     * Reads JSON safely.
     * @alias viscount_subadmin_controller.readJson
     *
     * @param {string} arg0_path
     *
     * @returns {Object}
     */
    readJson (arg0_path) {
      //Return statement
      return JSON.parse(fs.readFileSync(arg0_path, "utf8"));
    },

    /**
     * Records orchestrator final audit status on `MASTER_ORCHESTRATOR.lock.json`.
     * @alias viscount_subadmin_controller.recordFinalAudit
     *
     * @param {boolean} arg0_passed
     * @param {Object} [arg1_options]
     *
     * @returns {Object}
     */
    recordFinalAudit (arg0_passed, arg1_options) {
      //Convert from parameters
      let options = arg1_options || {};
      let passed = Boolean(arg0_passed);

      //Declare local instance variables
      let hooks_dir = options.hooks_dir || DEFAULT_HOOKS_DIR;
      let master_path = path.join(hooks_dir, "MASTER_ORCHESTRATOR.lock.json");

      //Guard clauses
      if (!fs.existsSync(master_path)) return { ok: false, error: "MISSING_MASTER" };

      //Function body
      let master = this.readJson(master_path);
      master.final_audit_passed = passed;
      master.state = passed ? "NWM_VERIFICATION" : "BATCH_PROCESSING";
      master.updated_at = new Date().toISOString();
      this.writeJson(master_path, master);

      //Return statement
      return { ok: true, final_audit_passed: passed };
    },

    /**
     * Records NWM Stage A/B compositing verification status on `MASTER_ORCHESTRATOR.lock.json`.
     * @alias viscount_subadmin_controller.recordNwmVerify
     *
     * @param {boolean} arg0_passed
     * @param {Object} [arg1_options]
     *
     * @returns {Object}
     */
    recordNwmVerify (arg0_passed, arg1_options) {
      //Convert from parameters
      let options = arg1_options || {};
      let passed = Boolean(arg0_passed);

      //Declare local instance variables
      let hooks_dir = options.hooks_dir || DEFAULT_HOOKS_DIR;
      let master_path = path.join(hooks_dir, "MASTER_ORCHESTRATOR.lock.json");

      //Guard clauses
      if (!fs.existsSync(master_path)) return { ok: false, error: "MISSING_MASTER" };

      //Function body
      let master = this.readJson(master_path);
      master.nwm_verified = passed;
      master.updated_at = new Date().toISOString();
      this.writeJson(master_path, master);

      //Return statement
      return { ok: true, nwm_verified: passed };
    },

    /**
     * Rejects a region back to worker remediation while keeping its stop hook active.
     * @alias viscount_subadmin_controller.rejectRegion
     *
     * @param {string} arg0_region
     * @param {string} arg1_reason
     * @param {Object} [arg2_options]
     *
     * @returns {Object}
     */
    rejectRegion (arg0_region, arg1_reason, arg2_options) {
      //Convert from parameters
      let options = arg2_options || {};
      let reason = String(arg1_reason || "").trim();
      let region = String(arg0_region || "").trim().toUpperCase();

      //Declare local instance variables
      let hooks_dir = options.hooks_dir || DEFAULT_HOOKS_DIR;
      let lock_path = path.join(hooks_dir, `${region}.lock.json`);

      //Guard clauses
      if (!fs.existsSync(lock_path) || !reason) {
        console.error(`[viscount_subadmin_controller] rejectRegion requires existing lock and non-empty --reason for ${region}.`);
        return { ok: false, error: "INVALID_REJECT" };
      }

      //Function body
      let lock = this.readJson(lock_path);
      lock.active = true;
      lock.findings = Array.isArray(lock.findings) ? lock.findings : [];
      lock.findings.unshift(`[round ${lock.round || 1}] ${reason}`);
      lock.findings = lock.findings.slice(0, 12);
      lock.round = Number(lock.round || 0) + 1;
      lock.state = "WORKER_SCRAPE_AND_BUILD";
      lock.updated_at = new Date().toISOString();
      this.writeJson(lock_path, lock);
      this.updateMasterRegionState(region, "WORKER_SCRAPE_AND_BUILD", hooks_dir);

      //Return statement
      return { ok: true, region: region, round: lock.round, state: lock.state };
    },

    /**
     * Runs a temporary isolated state-machine self-test and cleans up temporary test files.
     * @alias viscount_subadmin_controller.runSelfTest
     *
     * @returns {Object}
     */
    runSelfTest () {
      //Declare local instance variables
      let tmp_hooks = path.join(DEFAULT_HOOKS_DIR, "_selftest_hooks");
      let tmp_reg = path.join(DEFAULT_HOOKS_DIR, "_selftest_region");
      let qa_png = path.join(tmp_reg, "_shared/subadmin_hgis/qa_visuals/test_1700.png");

      //Function body
      try {
        if (fs.existsSync(tmp_hooks)) fs.rmSync(tmp_hooks, { recursive: true, force: true });
        if (fs.existsSync(tmp_reg)) fs.rmSync(tmp_reg, { recursive: true, force: true });
        fs.mkdirSync(path.dirname(qa_png), { recursive: true });
        fs.writeFileSync(qa_png, Buffer.from([137, 80, 78, 71]));

        this.initMaster("master-conv", { hooks_dir: tmp_hooks });
        this.setWaiting(true, { hooks_dir: tmp_hooks });
        this.initRegion("CENTAUR", "worker-1", "auditor-1", { hooks_dir: tmp_hooks });
        let sub = this.submitForAudit("CENTAUR", "Built test layers", { hooks_dir: tmp_hooks });
        let rej = this.rejectRegion("CENTAUR", "Missing 1890 census divisions", { hooks_dir: tmp_hooks });
        let notes = JSON.stringify([{
          file: qa_png,
          notes: "Inspected CENTAUR 1700 QA PNG: zero coastal scanlines, contemporaneous colonial provinces verified."
        }]);
        this.submitForAudit("CENTAUR", "Fixed 1890 census divisions", { hooks_dir: tmp_hooks });
        let app = this.approveRegion("CENTAUR", notes, {
          hooks_dir: tmp_hooks,
          region_dir: tmp_reg,
          skip_external_audit: true
        });
        let early_lift = this.liftMasterHook({ hooks_dir: tmp_hooks });
        if (!sub.ok || !rej.ok || !app.ok || early_lift.ok)
          return { ok: false, error: "SELF_TEST_ASSERTION_FAILED" };

        let master = this.readJson(path.join(tmp_hooks, "MASTER_ORCHESTRATOR.lock.json"));
        for (let i = 0; i < CANONICAL_REGIONS.length; i++)
          master.regions[CANONICAL_REGIONS[i]] = "APPROVED";
        this.writeJson(path.join(tmp_hooks, "MASTER_ORCHESTRATOR.lock.json"), master);
        this.recordFinalAudit(true, { hooks_dir: tmp_hooks });
        this.recordNwmVerify(true, { hooks_dir: tmp_hooks });
        let full_lift = this.liftMasterHook({ hooks_dir: tmp_hooks });

        //Return statement
        return { ok: Boolean(full_lift.ok && !early_lift.ok), state: full_lift.state };
      } finally {
        if (fs.existsSync(tmp_hooks)) fs.rmSync(tmp_hooks, { recursive: true, force: true });
        if (fs.existsSync(tmp_reg)) fs.rmSync(tmp_reg, { recursive: true, force: true });
      }
    },

    /**
     * Toggles `waiting_for_subagents` so the master orchestrator can sleep reactively between batches.
     * @alias viscount_subadmin_controller.setWaiting
     *
     * @param {boolean} arg0_waiting
     * @param {Object} [arg1_options]
     *
     * @returns {Object}
     */
    setWaiting (arg0_waiting, arg1_options) {
      //Convert from parameters
      let options = arg1_options || {};
      let waiting = String(arg0_waiting) === "true" || arg0_waiting === true;

      //Declare local instance variables
      let hooks_dir = options.hooks_dir || DEFAULT_HOOKS_DIR;
      let master_path = path.join(hooks_dir, "MASTER_ORCHESTRATOR.lock.json");

      //Guard clauses
      if (!fs.existsSync(master_path)) return { ok: false, error: "MISSING_MASTER" };

      //Function body
      let master = this.readJson(master_path);
      master.waiting_for_subagents = waiting;
      master.updated_at = new Date().toISOString();
      this.writeJson(master_path, master);

      //Return statement
      return { ok: true, waiting_for_subagents: waiting };
    },

    /**
     * Submits a worker's completed region outputs to the read-only auditor.
     * @alias viscount_subadmin_controller.submitForAudit
     *
     * @param {string} arg0_region
     * @param {string} [arg1_notes]
     * @param {Object} [arg2_options]
     *
     * @returns {Object}
     */
    submitForAudit (arg0_region, arg1_notes, arg2_options) {
      //Convert from parameters
      let notes = String(arg1_notes || "").trim();
      let options = arg2_options || {};
      let region = String(arg0_region || "").trim().toUpperCase();

      //Declare local instance variables
      let hooks_dir = options.hooks_dir || DEFAULT_HOOKS_DIR;
      let lock_path = path.join(hooks_dir, `${region}.lock.json`);

      //Guard clauses
      if (!fs.existsSync(lock_path)) return { ok: false, error: "MISSING_LOCK" };

      //Function body
      let lock = this.readJson(lock_path);
      lock.active = true;
      lock.state = "AUDITOR_INSPECT";
      lock.updated_at = new Date().toISOString();
      if (notes) lock.worker_notes = notes;
      this.writeJson(lock_path, lock);
      this.updateMasterRegionState(region, "AUDITOR_INSPECT", hooks_dir);

      //Return statement
      return { ok: true, region: region, state: lock.state };
    },

    /**
     * Updates one region's status inside `MASTER_ORCHESTRATOR.lock.json`.
     * @alias viscount_subadmin_controller.updateMasterRegionState
     *
     * @param {string} arg0_region
     * @param {string} arg1_state
     * @param {string} arg2_hooks_dir
     */
    updateMasterRegionState (arg0_region, arg1_state, arg2_hooks_dir) {
      //Convert from parameters
      let hooks_dir = arg2_hooks_dir || DEFAULT_HOOKS_DIR;
      let region = String(arg0_region || "").trim().toUpperCase();
      let state = String(arg1_state || "").trim();

      //Declare local instance variables
      let master_path = path.join(hooks_dir, "MASTER_ORCHESTRATOR.lock.json");

      //Guard clauses
      if (!fs.existsSync(master_path)) return;

      //Function body
      let master = this.readJson(master_path);
      if (!master.regions || typeof master.regions !== "object") master.regions = {};
      master.regions[region] = state;
      master.updated_at = new Date().toISOString();
      this.writeJson(master_path, master);
    },

    /**
     * Writes formatted JSON atomically, creating parent directories if needed.
     * @alias viscount_subadmin_controller.writeJson
     *
     * @param {string} arg0_path
     * @param {Object} arg1_obj
     */
    writeJson (arg0_path, arg1_obj) {
      //Convert from parameters
      let dir_p = path.dirname(arg0_path);

      //Function body
      if (!fs.existsSync(dir_p)) fs.mkdirSync(dir_p, { recursive: true });
      fs.writeFileSync(arg0_path, JSON.stringify(arg1_obj, null, 2));
    }
  };

  if (require.main === module) {
    let args = viscount_subadmin_controller.parseCli(process.argv.slice(2));
    let res = null;
    if (args["self-test"]) {
      res = viscount_subadmin_controller.runSelfTest();
    } else if (args["init-master"]) {
      res = viscount_subadmin_controller.initMaster(args["conv-id"] || "");
    } else if (args["set-waiting"] !== undefined) {
      res = viscount_subadmin_controller.setWaiting(args["set-waiting"]);
    } else if (args["init-region"]) {
      res = viscount_subadmin_controller.initRegion(args["init-region"], args["worker-id"], args["auditor-id"] || "PENDING_AUDITOR");
    } else if (args["bind-auditor"]) {
      res = viscount_subadmin_controller.bindAuditor(args["bind-auditor"], args["auditor-id"]);
    } else if (args["submit-for-audit"]) {
      res = viscount_subadmin_controller.submitForAudit(args["submit-for-audit"], args.notes || "");
    } else if (args.reject) {
      res = viscount_subadmin_controller.rejectRegion(args.reject, args.reason || "");
    } else if (args.approve) {
      let qa_entries = [];
      for (let q = 1; q <= 10; q++) {
        let raw_q = args[`qa-note-${q}`];
        if (typeof raw_q === "string" && raw_q.includes("::")) {
          let sep = raw_q.indexOf("::");
          qa_entries.push({ file: raw_q.slice(0, sep).trim(), notes: raw_q.slice(sep + 2).trim() });
        }
      }
      res = viscount_subadmin_controller.approveRegion(args.approve, args["qa-notes-json"] || args.notes || "", {
        notes_b64: args["qa-notes-b64"] || "",
        qa_entries: qa_entries
      });
    } else if (args["record-final-audit"] !== undefined) {
      res = viscount_subadmin_controller.recordFinalAudit(String(args.passed || args["record-final-audit"]) === "true");
    } else if (args["record-nwm-verify"] !== undefined) {
      res = viscount_subadmin_controller.recordNwmVerify(String(args.passed || args["record-nwm-verify"]) === "true");
    } else if (args["lift-master-hook"]) {
      res = viscount_subadmin_controller.liftMasterHook();
    } else {
      console.error("[viscount_subadmin_controller] No recognised action flag provided.");
      process.exit(1);
    }
    console.log(JSON.stringify(res));
    process.exit(res && res.ok ? 0 : 1);
  } else {
    module.exports = { viscount_subadmin_controller: viscount_subadmin_controller };
  }
}
