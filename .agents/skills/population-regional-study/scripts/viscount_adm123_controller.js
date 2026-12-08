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
  let AUDIT_MASK_SCRIPT = path.join(SVEA_ROOT, ".agents/skills/population-regional-study/scripts/audit_areal_masks.js");
  let DEFAULT_HOOKS_DIR = path.join(SVEA_ROOT, "tests/adm123_stop_hooks");
  let PYTHON_EXE = fs.existsSync("C:\\Users\\htmlp\\anaconda3\\envs\\sam_env\\python.exe") ?
    "C:\\Users\\htmlp\\anaconda3\\envs\\sam_env\\python.exe" : "python";
  let { viscount_adm123_qa_check } = require(path.join(__dirname, "viscount_adm123_qa_check.js"));
  let SPOTCHECK_SCRIPT = path.join(SVEA_ROOT, "histmap/2.data_cleaning/subadmin_Atlas/E_audit_and_spotcheck.js");

  let viscount_adm123_controller = {
    /**
     * Approves a region after verifying per-layer visual audits and running shard + mask gatekeepers.
     * @alias viscount_adm123_controller.approveRegion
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
      let sub_dir = path.join(reg_dir, "_shared/subadmin");

      //Guard clauses
      if (!CANONICAL_REGIONS.includes(region)) {
        console.error(`[viscount_adm123_controller] Unknown region: ${region}`);
        return { error: "UNKNOWN_REGION", ok: false };
      }
      if (!fs.existsSync(lock_path)) {
        console.error(`[viscount_adm123_controller] Missing lock file for ${region}: ${lock_path}`);
        return { error: "MISSING_LOCK", ok: false };
      }

      let lock = this.readJson(lock_path);
      if (!lock.auditor_id || lock.auditor_id === "PENDING_AUDITOR" || lock.auditor_id === lock.worker_id) {
        console.error(`[viscount_adm123_controller] Cannot approve ${region} without separate auditor_id.`);
        return { error: "MISSING_SEPARATE_AUDITOR", ok: false };
      }

      //Function body
      let layers = Array.isArray(lock.layers) ? lock.layers : [];
      let visual_audits = Array.isArray(lock.visual_audits) ? lock.visual_audits : [];
      if (layers.length === 0) {
        this.rejectRegion(region, "No layers recorded via --record-layer-qa before approval.", options);
        return { error: "NO_RECORDED_LAYERS", ok: false };
      }

      let passed_lids = new Set();
      for (let i = 0; i < visual_audits.length; i++) {
        let va = visual_audits[i];
        if (va && va.status === "PASS") passed_lids.add(va.layer_id);
      }

      let missing_va = [];
      for (let i = 0; i < layers.length; i++) {
        if (!passed_lids.has(layers[i].layer_id)) missing_va.push(layers[i].layer_id);
      }
      if (missing_va.length > 0) {
        console.error(`[viscount_adm123_controller] Layers missing PASS visual audit: ${missing_va.join(", ")}`);
        return { error: "MISSING_VISUAL_AUDIT_PASS", missing: missing_va, ok: false };
      }

      if (!options.skip_external_audit) {
        let lvl_qa = viscount_adm123_qa_check.verifyPerLevelRastersAndQa(region, sub_dir, options);
        if (!lvl_qa.ok) {
          console.error(`[viscount_adm123_controller] ${region} failed per-level visual QA check: ${lvl_qa.errors.join("; ")}`);
          return { details: lvl_qa.errors, error: "MISSING_PER_LEVEL_QA_PLOTS", ok: false };
        }
        let missing_lvl_va = [];
        for (let i = 0; i < lvl_qa.present_levels.length; i++) {
          let lv = lvl_qa.present_levels[i];
          let re_lv = new RegExp(`adm${lv}|_l${lv}_|qa_adm${lv}_`, "i");
          let has_lv = visual_audits.some(function (arg0_va) {
            return arg0_va && arg0_va.status === "PASS" && (re_lv.test(String(arg0_va.layer_id || "")) || re_lv.test(String(arg0_va.png || "")));
          });
          if (!has_lv) missing_lvl_va.push(`ADM${lv}`);
        }
        if (missing_lvl_va.length > 0) {
          console.error(`[viscount_adm123_controller] Missing PASS visual audit covering built level(s): ${missing_lvl_va.join(", ")}`);
          return { error: "MISSING_PER_LEVEL_VISUAL_AUDIT", missing: missing_lvl_va, ok: false };
        }
      }

      let summary_notes = [];
      if (notes_arg) {
        let raw = fs.existsSync(notes_arg) ? fs.readFileSync(notes_arg, "utf8") : notes_arg;
        try {
          let parsed = JSON.parse(raw);
          if (Array.isArray(parsed)) summary_notes = parsed;
          else if (parsed && Array.isArray(parsed.notes)) summary_notes = parsed.notes;
          else summary_notes = [parsed];
        } catch (err) {
          summary_notes = [{ note: raw }];
        }
      }

      if (!options.skip_external_audit) {
        try {
          execFileSync(process.execPath, [SPOTCHECK_SCRIPT, "--audit-shard", region], {
            cwd: SVEA_ROOT,
            encoding: "utf8",
            stdio: ["ignore", "pipe", "pipe"]
          });
        } catch (err) {
          let err_msg = String((err && err.stderr) || (err && err.stdout) || err.message || "E_audit_and_spotcheck failed");
          let short_msg = err_msg.split(/\r?\n/).filter(Boolean).slice(0, 6).join(" | ");
          this.rejectRegion(region, `Shard audit failed: ${short_msg}`, options);
          return { details: short_msg, error: "SHARD_AUDIT_FAILED", ok: false };
        }

        try {
          execFileSync(process.execPath, [AUDIT_MASK_SCRIPT, reg_dir, "--audit-subadmin"], {
            cwd: SVEA_ROOT,
            encoding: "utf8",
            stdio: ["ignore", "pipe", "pipe"]
          });
        } catch (err) {
          let err_msg = String((err && err.stderr) || (err && err.stdout) || err.message || "audit_areal_masks failed");
          let short_msg = err_msg.split(/\r?\n/).filter(Boolean).slice(0, 6).join(" | ");
          this.rejectRegion(region, `Subadmin mask audit failed: ${short_msg}`, options);
          return { details: short_msg, error: "MASK_AUDIT_FAILED", ok: false };
        }
      }

      let signoff_obj = {
        approved_at: new Date().toISOString(),
        auditor_conv_id: lock.auditor_id,
        auditor_role: "viscount_adm123_auditor",
        layers_verified: layers,
        protocol_version: "9.0_adm123_swarm",
        region: region,
        round: Number(lock.round || 1),
        status: "APPROVED",
        summary_notes: summary_notes,
        verified_by_separate_auditor: true,
        visual_audits: visual_audits,
        worker_conv_id: lock.worker_id
      };
      this.writeJson(path.join(sub_dir, "adm123_audit_signoff.json"), signoff_obj);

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
     * Binds a separate read-only auditor conversationId to a region lock.
     * @alias viscount_adm123_controller.bindAuditor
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
        console.error(`[viscount_adm123_controller] Invalid bindAuditor params for ${region}.`);
        return { error: "INVALID_BIND_AUDITOR", ok: false };
      }

      let lock = this.readJson(lock_path);
      if (lock.worker_id === auditor_id) {
        console.error(`[viscount_adm123_controller] Auditor ID cannot match worker ID for ${region}.`);
        return { error: "SAME_WORKER_AND_AUDITOR", ok: false };
      }

      //Function body
      lock.auditor_id = auditor_id;
      if (lock.state === "AWAITING_AUDITOR_BIND") {
        lock.state = "VISUAL_AUDIT_PENDING";
        this.updateMasterRegionState(region, "VISUAL_AUDIT_PENDING", hooks_dir);
      }
      lock.updated_at = new Date().toISOString();
      this.writeJson(lock_path, lock);

      //Return statement
      return { auditor_id: auditor_id, ok: true, region: region, state: lock.state };
    },

    /**
     * Returns status summary for the master orchestrator and all 14 macroregions.
     * @alias viscount_adm123_controller.getStatus
     *
     * @param {Object} [arg0_options]
     *
     * @returns {Object}
     */
    getStatus (arg0_options) {
      //Convert from parameters
      let options = arg0_options || {};

      //Declare local instance variables
      let hooks_dir = options.hooks_dir || DEFAULT_HOOKS_DIR;
      let master_path = path.join(hooks_dir, "MASTER_ADM123.lock.json");
      let master = fs.existsSync(master_path) ? this.readJson(master_path) : null;
      let reg_rows = {};

      //Function body
      for (let i = 0; i < CANONICAL_REGIONS.length; i++) {
        let rk = CANONICAL_REGIONS[i];
        let lp = path.join(hooks_dir, `${rk}.lock.json`);
        if (fs.existsSync(lp)) {
          let lk = this.readJson(lp);
          reg_rows[rk] = {
            active: Boolean(lk.active),
            layers: Array.isArray(lk.layers) ? lk.layers.length : 0,
            round: Number(lk.round || 0),
            state: lk.state || "UNKNOWN",
            visual_audits: Array.isArray(lk.visual_audits) ? lk.visual_audits.length : 0
          };
        } else {
          reg_rows[rk] = {
            active: false,
            layers: 0,
            round: 0,
            state: (master && master.regions && master.regions[rk]) ? master.regions[rk] : "PENDING",
            visual_audits: 0
          };
        }
      }

      //Return statement
      return {
        active: Boolean(master && master.active),
        baseline_audit_recorded: Boolean(master && master.baseline_audit_recorded),
        final_comprehensiveness_audit_passed: Boolean(master && master.final_comprehensiveness_audit_passed),
        global_harmonisation_passed: Boolean(master && master.global_harmonisation_passed),
        master_state: master ? master.state : "NONE",
        ok: true,
        regional_gatekeepers_passed: Boolean(master && master.regional_gatekeepers_passed),
        regions: reg_rows
      };
    },

    /**
     * Initialises the master ADM1/2/3 orchestrator stop-hook lock file.
     * @alias viscount_adm123_controller.initMaster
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
      let master_path = path.join(hooks_dir, "MASTER_ADM123.lock.json");
      let reg_map = {};

      //Guard clauses
      if (!conv_id) {
        console.error("[viscount_adm123_controller] --init-master requires --conv-id <CID>.");
        return { error: "MISSING_CONV_ID", ok: false };
      }

      //Function body
      for (let i = 0; i < CANONICAL_REGIONS.length; i++)
        reg_map[CANONICAL_REGIONS[i]] = "PENDING";
      let payload = {
        active: true,
        baseline_audit_json: "",
        baseline_audit_recorded: false,
        baseline_audit_txt: "",
        conv_id: conv_id,
        created_at: new Date().toISOString(),
        final_comprehensiveness_audit_passed: false,
        global_harmonisation_passed: false,
        protocol_version: "9.0_adm123_swarm",
        regional_gatekeepers_passed: false,
        regions: reg_map,
        state: "BASELINE_AUDIT",
        updated_at: new Date().toISOString(),
        waiting_for_subagents: false
      };
      this.writeJson(master_path, payload);

      //Return statement
      return { master_path: master_path, ok: true };
    },

    /**
     * Initialises a region lock for a separate worker + read-only auditor pair.
     * @alias viscount_adm123_controller.initRegion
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
      let auditor_id = String(arg2_auditor_id || "PENDING_AUDITOR").trim();
      let options = arg3_options || {};
      let region = String(arg0_region || "").trim().toUpperCase();
      let worker_id = String(arg1_worker_id || "").trim();

      //Declare local instance variables
      let gaps_json = String(options.gaps_json || "").trim();
      let hooks_dir = options.hooks_dir || DEFAULT_HOOKS_DIR;
      let lock_path = path.join(hooks_dir, `${region}.lock.json`);

      //Guard clauses
      if (!CANONICAL_REGIONS.includes(region) || !worker_id || worker_id === auditor_id) {
        console.error(`[viscount_adm123_controller] Invalid initRegion params for ${region}.`);
        return { error: "INVALID_INIT_REGION", ok: false };
      }

      //Function body
      let payload = {
        active: true,
        auditor_id: auditor_id,
        findings: [],
        gaps_json: gaps_json,
        layers: [],
        protocol_version: "9.0_adm123_swarm",
        region: region,
        round: 1,
        state: "ACQUIRING_AND_TRACING",
        updated_at: new Date().toISOString(),
        visual_audits: [],
        worker_id: worker_id
      };
      this.writeJson(lock_path, payload);
      this.updateMasterRegionState(region, "ACQUIRING_AND_TRACING", hooks_dir);

      //Return statement
      return { lock_path: lock_path, ok: true, region: region, state: payload.state };
    },

    /**
     * Lifts the master ADM1/2/3 stop hook once all 14 regions, global compile, and final audit pass.
     * @alias viscount_adm123_controller.liftMasterHook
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
      let master_path = path.join(hooks_dir, "MASTER_ADM123.lock.json");

      //Guard clauses
      if (!fs.existsSync(master_path)) {
        console.error("[viscount_adm123_controller] Missing MASTER_ADM123.lock.json.");
        return { error: "MISSING_MASTER", ok: false };
      }

      let master = this.readJson(master_path);
      let pending = [];
      for (let i = 0; i < CANONICAL_REGIONS.length; i++) {
        let rk = CANONICAL_REGIONS[i];
        if (!master.regions || master.regions[rk] !== "ORCHESTRATOR_APPROVED") pending.push(rk);
      }
      if (pending.length > 0) {
        console.error(`[viscount_adm123_controller] Regions below ORCHESTRATOR_APPROVED: ${pending.join(", ")}`);
        return { error: "UNAPPROVED_REGIONS", ok: false, pending: pending };
      }
      if (
        !master.baseline_audit_recorded ||
        !master.global_harmonisation_passed ||
        !master.regional_gatekeepers_passed ||
        !master.final_comprehensiveness_audit_passed
      ) {
        console.error("[viscount_adm123_controller] Global harmonisation, regional gatekeepers, or final audit not passed.");
        return { error: "INCOMPLETE_VERIFICATION", ok: false };
      }

      //Function body
      master.active = false;
      master.lifted_at = new Date().toISOString();
      master.state = "COMPLETE";
      master.updated_at = new Date().toISOString();
      master.waiting_for_subagents = false;
      this.writeJson(master_path, master);

      //Return statement
      return { ok: true, state: "COMPLETE" };
    },

    /**
     * Upgrades an auditor-APPROVED region to ORCHESTRATOR_APPROVED.
     * @alias viscount_adm123_controller.orchestratorApprove
     *
     * @param {string} arg0_region
     * @param {string} arg1_notes
     * @param {Object} [arg2_options]
     *
     * @returns {Object}
     */
    orchestratorApprove (arg0_region, arg1_notes, arg2_options) {
      //Convert from parameters
      let notes = String(arg1_notes || "").trim();
      let options = arg2_options || {};
      let region = String(arg0_region || "").trim().toUpperCase();

      //Declare local instance variables
      let hooks_dir = options.hooks_dir || DEFAULT_HOOKS_DIR;
      let lock_path = path.join(hooks_dir, `${region}.lock.json`);

      //Guard clauses
      if (!fs.existsSync(lock_path) || notes.length < 15) {
        console.error(`[viscount_adm123_controller] Orchestrator approval requires valid lock and >= 15-char notes for ${region}.`);
        return { error: "INVALID_ORCHESTRATOR_APPROVE", ok: false };
      }

      let lock = this.readJson(lock_path);
      if (lock.state !== "APPROVED" && lock.state !== "ORCHESTRATOR_APPROVED") {
        console.error(`[viscount_adm123_controller] Region ${region} must be APPROVED first (state=${lock.state}).`);
        return { error: "NOT_AUDITOR_APPROVED", ok: false };
      }

      //Function body
      lock.active = false;
      lock.orchestrator_notes = notes;
      lock.state = "ORCHESTRATOR_APPROVED";
      lock.updated_at = new Date().toISOString();
      this.writeJson(lock_path, lock);
      this.updateMasterRegionState(region, "ORCHESTRATOR_APPROVED", hooks_dir);

      //Return statement
      return { ok: true, region: region, state: lock.state };
    },

    /**
     * Parses CLI arguments into a structured options map.
     * @alias viscount_adm123_controller.parseCli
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
     * Reads a JSON file safely.
     * @alias viscount_adm123_controller.readJson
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
     * Records baseline comprehensiveness audit artefacts on MASTER_ADM123.lock.json.
     * @alias viscount_adm123_controller.recordBaselineAudit
     *
     * @param {string} arg0_audit_txt
     * @param {string} arg1_audit_json
     * @param {Object} [arg2_options]
     *
     * @returns {Object}
     */
    recordBaselineAudit (arg0_audit_txt, arg1_audit_json, arg2_options) {
      //Convert from parameters
      let audit_json = String(arg1_audit_json || "").trim();
      let audit_txt = String(arg0_audit_txt || "").trim();
      let options = arg2_options || {};

      //Declare local instance variables
      let hooks_dir = options.hooks_dir || DEFAULT_HOOKS_DIR;
      let master_path = path.join(hooks_dir, "MASTER_ADM123.lock.json");

      //Guard clauses
      if (!fs.existsSync(master_path) || !audit_txt || !fs.existsSync(audit_txt) || !audit_json || !fs.existsSync(audit_json)) {
        console.error("[viscount_adm123_controller] Missing master lock or baseline audit files.");
        return { error: "MISSING_BASELINE_AUDIT", ok: false };
      }

      //Function body
      let master = this.readJson(master_path);
      master.baseline_audit_json = audit_json;
      master.baseline_audit_recorded = true;
      master.baseline_audit_txt = audit_txt;
      master.state = "REGIONAL_WAVES";
      master.updated_at = new Date().toISOString();
      this.writeJson(master_path, master);

      //Return statement
      return { baseline_audit_recorded: true, ok: true, state: master.state };
    },

    /**
     * Records final comprehensiveness audit and regional gatekeeper completion on MASTER_ADM123.lock.json.
     * @alias viscount_adm123_controller.recordFinalAudit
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
      let master_path = path.join(hooks_dir, "MASTER_ADM123.lock.json");

      //Guard clauses
      if (!fs.existsSync(master_path)) return { error: "MISSING_MASTER", ok: false };

      //Function body
      let master = this.readJson(master_path);
      master.final_comprehensiveness_audit_passed = passed;
      master.regional_gatekeepers_passed = passed;
      master.updated_at = new Date().toISOString();
      this.writeJson(master_path, master);

      //Return statement
      return { final_comprehensiveness_audit_passed: passed, ok: true };
    },

    /**
     * Records global harmonisation and .naissance compilation pass status on MASTER_ADM123.lock.json.
     * @alias viscount_adm123_controller.recordGlobalCompile
     *
     * @param {boolean} arg0_passed
     * @param {Object} [arg1_options]
     *
     * @returns {Object}
     */
    recordGlobalCompile (arg0_passed, arg1_options) {
      //Convert from parameters
      let options = arg1_options || {};
      let passed = Boolean(arg0_passed);

      //Declare local instance variables
      let hooks_dir = options.hooks_dir || DEFAULT_HOOKS_DIR;
      let master_path = path.join(hooks_dir, "MASTER_ADM123.lock.json");

      //Guard clauses
      if (!fs.existsSync(master_path)) return { error: "MISSING_MASTER", ok: false };

      //Function body
      let master = this.readJson(master_path);
      master.global_harmonisation_passed = passed;
      master.state = passed ? "FINAL_AUDIT" : "GLOBAL_COMPILE";
      master.updated_at = new Date().toISOString();
      this.writeJson(master_path, master);

      //Return statement
      return { global_harmonisation_passed: passed, ok: true };
    },

    /**
     * Registers a worker-produced subadministrative layer with labelled PNGs for visual auditing.
     * @alias viscount_adm123_controller.recordLayerQa
     *
     * @param {string} arg0_region
     * @param {Object} arg1_layer_info
     * @param {Object} [arg2_options]
     *
     * @returns {Object}
     */
    recordLayerQa (arg0_region, arg1_layer_info, arg2_options) {
      //Convert from parameters
      let info = arg1_layer_info || {};
      let options = arg2_options || {};
      let region = String(arg0_region || "").trim().toUpperCase();

      //Declare local instance variables
      let adm_level = Number(info.adm_level);
      let hooks_dir = options.hooks_dir || DEFAULT_HOOKS_DIR;
      let layer_id = String(info.layer_id || "").trim();
      let lock_path = path.join(hooks_dir, `${region}.lock.json`);
      let pngs = Array.isArray(info.pngs) ? info.pngs : [];
      let source = String(info.source || "").trim();
      let tier = String(info.tier || "").trim();

      //Guard clauses
      if (
        !CANONICAL_REGIONS.includes(region) ||
        !fs.existsSync(lock_path) ||
        !layer_id ||
        ![1, 2, 3].includes(adm_level) ||
        !["hgis_vector", "svg_vector", "raster_traced"].includes(tier) ||
        pngs.length === 0 ||
        !source
      ) {
        console.error(`[viscount_adm123_controller] Invalid --record-layer-qa args for ${region}.`);
        return { error: "INVALID_LAYER_QA_ARGS", ok: false };
      }

      for (let i = 0; i < pngs.length; i++) {
        if (!fs.existsSync(pngs[i])) {
          console.error(`[viscount_adm123_controller] Labelled PNG not found: ${pngs[i]}`);
          return { error: "MISSING_LAYER_PNG", ok: false, path: pngs[i] };
        }
      }

      //Function body
      let lock = this.readJson(lock_path);
      let layers = Array.isArray(lock.layers) ? lock.layers : [];
      layers = layers.filter(function (arg0_item) { return arg0_item && arg0_item.layer_id !== layer_id; });
      layers.push({
        adm_level: adm_level,
        layer_id: layer_id,
        pngs: pngs,
        recorded_at: new Date().toISOString(),
        source: source,
        tier: tier
      });
      lock.layers = layers;
      lock.updated_at = new Date().toISOString();
      this.writeJson(lock_path, lock);

      //Return statement
      return { layer_count: layers.length, layer_id: layer_id, ok: true, region: region };
    },

    /**
     * Records a read-only auditor's visual inspection verdict on a labelled PNG.
     * @alias viscount_adm123_controller.recordVisualAudit
     *
     * @param {string} arg0_region
     * @param {Object} arg1_audit_info
     * @param {Object} [arg2_options]
     *
     * @returns {Object}
     */
    recordVisualAudit (arg0_region, arg1_audit_info, arg2_options) {
      //Convert from parameters
      let info = arg1_audit_info || {};
      let options = arg2_options || {};
      let region = String(arg0_region || "").trim().toUpperCase();

      //Declare local instance variables
      let hooks_dir = options.hooks_dir || DEFAULT_HOOKS_DIR;
      let layer_id = String(info.layer_id || "").trim();
      let lock_path = path.join(hooks_dir, `${region}.lock.json`);
      let notes = String(info.notes || "").trim();
      let png_path = String(info.png || "").trim();
      let status = String(info.status || "").trim().toUpperCase();

      //Guard clauses
      if (
        !CANONICAL_REGIONS.includes(region) ||
        !fs.existsSync(lock_path) ||
        !layer_id ||
        !png_path ||
        !fs.existsSync(png_path) ||
        !["PASS", "REJECT"].includes(status) ||
        notes.length < 45
      ) {
        console.error(`[viscount_adm123_controller] Invalid --record-visual-audit args for ${region} (notes >= 45 chars and existing PNG required).`);
        return { error: "INVALID_VISUAL_AUDIT_ARGS", ok: false };
      }

      //Function body
      let lock = this.readJson(lock_path);
      let audits = Array.isArray(lock.visual_audits) ? lock.visual_audits : [];
      audits = audits.filter(function (arg0_item) {
        return arg0_item && (arg0_item.layer_id !== layer_id || arg0_item.png !== png_path);
      });
      audits.push({
        audited_at: new Date().toISOString(),
        auditor_id: lock.auditor_id,
        layer_id: layer_id,
        notes: notes,
        png: png_path,
        status: status
      });
      lock.visual_audits = audits;
      lock.updated_at = new Date().toISOString();
      this.writeJson(lock_path, lock);

      //Return statement
      return { layer_id: layer_id, ok: true, region: region, status: status, visual_audits: audits.length };
    },

    /**
     * Rejects a region back to ACQUIRING_AND_TRACING with explicit auditor findings.
     * @alias viscount_adm123_controller.rejectRegion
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
        console.error(`[viscount_adm123_controller] Invalid rejectRegion args for ${region}.`);
        return { error: "INVALID_REJECT", ok: false };
      }

      //Function body
      let lock = this.readJson(lock_path);
      let findings = Array.isArray(lock.findings) ? lock.findings : [];
      findings.push(reason);
      lock.active = true;
      lock.findings = findings;
      lock.round = Number(lock.round || 1) + 1;
      lock.state = "ACQUIRING_AND_TRACING";
      lock.updated_at = new Date().toISOString();
      this.writeJson(lock_path, lock);
      this.updateMasterRegionState(region, "ACQUIRING_AND_TRACING", hooks_dir);

      //Return statement
      return { ok: true, region: region, round: lock.round, state: lock.state };
    },

    /**
     * Sets waiting_for_subagents on MASTER_ADM123.lock.json for reactive wakeup.
     * @alias viscount_adm123_controller.setWaiting
     *
     * @param {boolean|string} arg0_waiting
     * @param {Object} [arg1_options]
     *
     * @returns {Object}
     */
    setWaiting (arg0_waiting, arg1_options) {
      //Convert from parameters
      let options = arg1_options || {};
      let waiting = (arg0_waiting === true || String(arg0_waiting).toLowerCase() === "true");

      //Declare local instance variables
      let hooks_dir = options.hooks_dir || DEFAULT_HOOKS_DIR;
      let master_path = path.join(hooks_dir, "MASTER_ADM123.lock.json");

      //Guard clauses
      if (!fs.existsSync(master_path)) return { error: "MISSING_MASTER", ok: false };

      //Function body
      let master = this.readJson(master_path);
      master.waiting_for_subagents = waiting;
      master.updated_at = new Date().toISOString();
      this.writeJson(master_path, master);

      //Return statement
      return { ok: true, waiting_for_subagents: waiting };
    },

    /**
     * Submits a completed region to its paired read-only auditor (VISUAL_AUDIT_PENDING).
     * @alias viscount_adm123_controller.submitRegion
     *
     * @param {string} arg0_region
     * @param {Object} [arg1_options]
     *
     * @returns {Object}
     */
    submitRegion (arg0_region, arg1_options) {
      //Convert from parameters
      let options = arg1_options || {};
      let region = String(arg0_region || "").trim().toUpperCase();

      //Declare local instance variables
      let hooks_dir = options.hooks_dir || DEFAULT_HOOKS_DIR;
      let lock_path = path.join(hooks_dir, `${region}.lock.json`);
      let shard_path = path.join(SVEA_ROOT, "histmap/2.data_cleaning/subadmin_Atlas/shards", `${region}.jsonl`);
      let sub_dir = path.join(SVEA_ROOT, "histmap/1.data_raw/population_regional", region, "_shared/subadmin");

      //Guard clauses
      if (!fs.existsSync(lock_path)) return { error: "MISSING_LOCK", ok: false };
      let lock = this.readJson(lock_path);
      if (lock.auditor_id && lock.auditor_id === lock.worker_id) {
        console.error(`[viscount_adm123_controller] Auditor ID cannot match worker ID for ${region}.`);
        return { error: "SAME_WORKER_AND_AUDITOR", ok: false };
      }
      if (!fs.existsSync(shard_path)) {
        console.error(`[viscount_adm123_controller] Missing shard for ${region}: ${shard_path}`);
        return { error: "MISSING_SHARD", ok: false };
      }
      if (!fs.existsSync(path.join(sub_dir, "adm_level_attestation.json")) || !fs.existsSync(path.join(sub_dir, "subadmin_adm_enumerations.json"))) {
        console.error(`[viscount_adm123_controller] Missing adm_level_attestation.json or subadmin_adm_enumerations.json in ${sub_dir}`);
        return { error: "MISSING_ATTESTATION_OR_ENUMERATION_JSON", ok: false };
      }
      if (!Array.isArray(lock.layers) || lock.layers.length === 0) {
        console.error(`[viscount_adm123_controller] No layers recorded via --record-layer-qa for ${region}.`);
        return { error: "NO_RECORDED_LAYERS", ok: false };
      }
      if (!options.skip_external_audit) {
        let lvl_qa = viscount_adm123_qa_check.verifyPerLevelRastersAndQa(region, sub_dir, options);
        if (!lvl_qa.ok) {
          console.error(
            `[viscount_adm123_controller] Per-level visual QA incomplete for ${region}: ${lvl_qa.errors.join("; ")} | ` +
            `Run node histmap/1.data_raw/population_regional/_shared/lib/viscount_adm123_raster_builder.js --render-level-qa --region ${region} and H_render_labelled_adm_qa.py --region ${region} --levels 1,2,3`
          );
          return { details: lvl_qa.errors, error: "MISSING_PER_LEVEL_QA_PLOTS", ok: false };
        }
      }

      //Function body
      let needs_bind = (!lock.auditor_id || lock.auditor_id === "PENDING_AUDITOR");
      lock.active = true;
      lock.state = needs_bind ? "AWAITING_AUDITOR_BIND" : "VISUAL_AUDIT_PENDING";
      lock.updated_at = new Date().toISOString();
      this.writeJson(lock_path, lock);
      this.updateMasterRegionState(region, lock.state, hooks_dir);

      //Return statement
      return { ok: true, region: region, state: lock.state };
    },

    /**
     * Updates a region's state inside MASTER_ADM123.lock.json.
     * @alias viscount_adm123_controller.updateMasterRegionState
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
      let master_path = path.join(hooks_dir, "MASTER_ADM123.lock.json");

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
     * Writes formatted JSON cleanly, creating parent directories if needed.
     * @alias viscount_adm123_controller.writeJson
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
    let args = viscount_adm123_controller.parseCli(process.argv.slice(2));
    let res = null;

    if (args["init-master"]) {
      res = viscount_adm123_controller.initMaster(args["conv-id"] || "");
    } else if (args["set-waiting"] !== undefined) {
      res = viscount_adm123_controller.setWaiting(args["set-waiting"]);
    } else if (args["record-baseline-audit"]) {
      res = viscount_adm123_controller.recordBaselineAudit(args["audit-txt"] || "", args["audit-json"] || "");
    } else if (args["init-region"]) {
      res = viscount_adm123_controller.initRegion(args["init-region"], args["worker-id"] || "", args["auditor-id"] || "PENDING_AUDITOR", {
        gaps_json: args["gaps-json"] || ""
      });
    } else if (args["bind-auditor"]) {
      res = viscount_adm123_controller.bindAuditor(args["bind-auditor"], args["auditor-id"] || "");
    } else if (args["record-layer-qa"]) {
      let png_list = String(args.pngs || "").split(",").map(function (arg0_s) { return arg0_s.trim(); }).filter(Boolean);
      res = viscount_adm123_controller.recordLayerQa(args["record-layer-qa"], {
        adm_level: args["adm-level"],
        layer_id: args["layer-id"],
        pngs: png_list,
        source: args.source,
        tier: args.tier
      });
    } else if (args["submit-region"]) {
      res = viscount_adm123_controller.submitRegion(args["submit-region"]);
    } else if (args["record-visual-audit"]) {
      res = viscount_adm123_controller.recordVisualAudit(args["record-visual-audit"], {
        layer_id: args["layer-id"],
        notes: args.notes,
        png: args.png,
        status: args.status
      });
    } else if (args["approve-region"]) {
      res = viscount_adm123_controller.approveRegion(args["approve-region"], args["notes-json"] || args.notes || "");
    } else if (args["reject-region"]) {
      res = viscount_adm123_controller.rejectRegion(args["reject-region"], args.reason || "");
    } else if (args["orchestrator-approve"]) {
      res = viscount_adm123_controller.orchestratorApprove(args["orchestrator-approve"], args.notes || "");
    } else if (args["record-global-compile"] !== undefined) {
      res = viscount_adm123_controller.recordGlobalCompile(String(args.passed || args["record-global-compile"]) === "true");
    } else if (args["record-final-audit"] !== undefined) {
      res = viscount_adm123_controller.recordFinalAudit(String(args.passed || args["record-final-audit"]) === "true");
    } else if (args["lift-master-hook"]) {
      res = viscount_adm123_controller.liftMasterHook();
    } else if (args.status) {
      res = viscount_adm123_controller.getStatus();
    } else {
      console.error("[viscount_adm123_controller] No recognised action flag provided.");
      process.exit(1);
    }

    console.log(JSON.stringify(res, null, 2));
    process.exit(res && res.ok ? 0 : 1);
  } else {
    module.exports = { viscount_adm123_controller: viscount_adm123_controller };
  }
}
