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
  let CANONICAL_SCOPE_INVARIANTS = {
    afg_owner: "SARAY",
    andean_peru_bolivia_owner: "QUIPU",
    attested_frontier_provinces: ["INDUS:NWFP_1901+", "MAGNETIC:Military_Frontier"],
    mrt_esh_sdn_owner: "HANDBOOK",
    nicethi_local_plates_only: "histmap/1.data_raw/population_regional/_references/Africa Research Files/ (0 web searches)",
    ottoman_full_census_required: "HANDBOOK (never solitary token Anadolu Eyalet)",
    polaris_magnetic_seam_1700_1945: "POLARIS covers 1815-1917 Poland/Finland/Baltics/Bessarabia/Ukraine/Belarus/Kazakhstan/Siberia & 1920-1939 Soviet de facto; MAGNETIC covers Galizien/Bukowina 1815-1917 & interwar Poland/Baltics/Bessarabia/Viipuri 1920-1939 + 1000 AD Norway/Sweden fix + pre-1500 overhaul",
    ssd_owner: "NICETHI"
  };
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
      if (!lock.auditor_id || lock.auditor_id === "PENDING_AUDITOR" || lock.auditor_id === lock.worker_id) {
        console.error(`[viscount_subadmin_controller] Cannot approve ${region} without real separate paired auditor_id (found ${lock.auditor_id}).`);
        return { ok: false, error: "MISSING_SEPARATE_AUDITOR" };
      }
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

      let ov_entries = Array.isArray(options.overlay_entries) ? options.overlay_entries : [];
      if (Array.isArray(lock.traced_overlays) && lock.traced_overlays.length > 0 && ov_entries.length === 0) {
        console.error(`[viscount_subadmin_controller] Approval requires inspected overlay notes for ${region} (${lock.traced_overlays.length} traced_overlays).`);
        return { ok: false, error: "MISSING_OVERLAY_NOTES" };
      }

      let signoff_obj = {
        aligned_plates: Array.isArray(lock.aligned_plates) ? lock.aligned_plates : [],
        approved_at: new Date().toISOString(),
        auditor_conv_id: lock.auditor_id || "auditor",
        auditor_role: "viscount_subadmin_auditor",
        inspected_blind_overlays: (Array.isArray(lock.plate_audits) ? lock.plate_audits : []).filter(function (arg0_a) {
          return arg0_a && arg0_a.status === "PASS" && arg0_a.blind_overlay;
        }).map(function (arg0_a) {
          return { blind_overlay: arg0_a.blind_overlay, notes: arg0_a.notes, plate_id: arg0_a.plate_id };
        }),
        inspected_overlay_pngs: ov_entries,
        inspected_visual_pngs: insp,
        plate_audits: Array.isArray(lock.plate_audits) ? lock.plate_audits : [],
        plate_manifest: lock.plate_manifest || "",
        region: region,
        round: Number(lock.round || 0),
        schema_version: "7.0_swarm",
        status: "APPROVED",
        traced_overlays: Array.isArray(lock.traced_overlays) ? lock.traced_overlays : [],
        verified_by_separate_auditor: true,
        worker_conv_id: lock.worker_id || "worker",
        worker_role: "viscount_subadmin_worker"
      };
      if (!fs.existsSync(sub_dir)) fs.mkdirSync(sub_dir, { recursive: true });
      this.writeJson(path.join(sub_dir, "subadmin_audit_signoff.json"), signoff_obj);

      lock.active = false;
      lock.findings = [];
      lock.needs_orchestrator_escalation = false;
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
     * Returns a compact summary of the master orchestrator and all 14 regional stop-hook locks.
     * @alias viscount_subadmin_controller.getSummary
     *
     * @param {Object} [arg0_options]
     *
     * @returns {Object}
     */
    getSummary (arg0_options) {
      //Convert from parameters
      let options = arg0_options || {};

      //Declare local instance variables
      let hooks_dir = options.hooks_dir || DEFAULT_HOOKS_DIR;
      let master_path = path.join(hooks_dir, "MASTER_ORCHESTRATOR.lock.json");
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
            aligned_plates: Array.isArray(lk.aligned_plates) ? lk.aligned_plates.length : 0,
            needs_orchestrator_escalation: Boolean(lk.needs_orchestrator_escalation || Number(lk.round || 0) >= 4),
            round: Number(lk.round || 0),
            state: lk.state || "UNKNOWN"
          };
        } else {
          reg_rows[rk] = {
            active: false,
            aligned_plates: 0,
            needs_orchestrator_escalation: false,
            round: 0,
            state: (master && master.regions && master.regions[rk]) ? master.regions[rk] : "UNINITIALISED"
          };
        }
      }

      //Return statement
      return {
        master_state: master ? master.state : "NONE",
        nwm_verified: Boolean(master && master.nwm_verified),
        ok: true,
        regions: reg_rows
      };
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
        harbinger_v6_converged: false,
        harbinger_v7_converged: false,
        harbinger_v7_gt_score: 0.0,
        nwm_verified: false,
        protocol_version: "7.0_peer_worker_auditor_swarm",
        regional_scope_invariants: CANONICAL_SCOPE_INVARIANTS,
        regions: reg_map,
        required_ground_truth_score: 0.95,
        state: "BATCH_PROCESSING",
        stop_order_reason: "",
        swarm_stop_order: false,
        updated_at: new Date().toISOString(),
        waiting_for_subagents: false
      };
      this.writeJson(master_path, payload);

      //Return statement
      return { ok: true, master_path: master_path };
    },

    /**
     * Initialises a region lock for a separate worker + read-only auditor pair, enforcing active stop-order & >=95% GT gates.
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
      let master_path = path.join(hooks_dir, "MASTER_ORCHESTRATOR.lock.json");

      //Guard clauses
      if (!CANONICAL_REGIONS.includes(region) || !worker_id || !auditor_id || worker_id === auditor_id || (auditor_id === "PENDING_AUDITOR" && !options.allow_pending_auditor)) {
        console.error(`[viscount_subadmin_controller] Invalid initRegion params for ${region} (real separate peer auditor_id required).`);
        return { ok: false, error: "INVALID_PARAMS" };
      }
      if (!options.bypass_stop_order && fs.existsSync(master_path)) {
        let master = this.readJson(master_path);
        if (master.swarm_stop_order === true || Number(master.harbinger_v7_gt_score || 0) < 0.95) {
          console.error(`[viscount_subadmin_controller] Cannot initRegion ${region}: SWARM STOP ORDER ACTIVE or harbinger_v7_gt_score=${master.harbinger_v7_gt_score || 0} < 0.95.`);
          return { ok: false, error: "STOP_ORDER_ACTIVE", required_gt_score: 0.95 };
        }
      }

      //Function body
      let payload = {
        active: true,
        auditor_id: auditor_id,
        findings: [],
        plate_audits: [],
        protocol_version: "7.0_peer_worker_auditor_swarm",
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
     * Invalidates a region's flawed/legacy v4 sign-off & lock state so it is redone under Trace v6 Peer Worker-Auditor Swarm.
     * @alias viscount_subadmin_controller.invalidateRegion
     *
     * @param {string} arg0_region
     * @param {string} arg1_reason
     * @param {Object} [arg2_options]
     *
     * @returns {Object}
     */
    invalidateRegion (arg0_region, arg1_reason, arg2_options) {
      //Convert from parameters
      let options = arg2_options || {};
      let reason = String(arg1_reason || "").trim() || "Invalidated for Trace v6 Peer Worker-Auditor Swarm redo";
      let region = String(arg0_region || "").trim().toUpperCase();

      //Declare local instance variables
      let hooks_dir = options.hooks_dir || DEFAULT_HOOKS_DIR;
      let lock_path = path.join(hooks_dir, `${region}.lock.json`);
      let reg_dir = options.region_dir || path.join(SVEA_ROOT, "histmap/1.data_raw/population_regional", region);
      let signoff_path = path.join(reg_dir, "_shared/subadmin_hgis/subadmin_audit_signoff.json");

      //Guard clauses
      if (!CANONICAL_REGIONS.includes(region)) {
        console.error(`[viscount_subadmin_controller] Unknown region for invalidation: ${region}`);
        return { ok: false, error: "UNKNOWN_REGION" };
      }

      //Function body
      let signoff_removed = false;
      if (fs.existsSync(signoff_path)) {
        fs.rmSync(signoff_path, { force: true });
        signoff_removed = true;
      }
      let prev = fs.existsSync(lock_path) ? this.readJson(lock_path) : {};
      let payload = {
        active: true,
        aligned_plates: [],
        auditor_id: "PENDING_AUDITOR",
        findings: [reason],
        invalidated_at: new Date().toISOString(),
        invalidation_reason: reason,
        plate_audits: [],
        protocol_version: "6.0_peer_worker_auditor_swarm",
        region: region,
        round: Number(prev.round || 0) + 1,
        state: "INVALIDATED_NEEDS_SWARM_REDO",
        traced_overlays: [],
        updated_at: new Date().toISOString(),
        worker_id: "INVALIDATED"
      };
      this.writeJson(lock_path, payload);
      this.updateMasterRegionState(region, "INVALIDATED_NEEDS_SWARM_REDO", hooks_dir);

      //Return statement
      return { ok: true, region: region, signoff_removed: signoff_removed, state: payload.state };
    },

    /**
     * Lifts the master orchestrator stop hook once all 14 regions, Harbinger v6 convergence, final audit, and NWM checks pass.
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
      if (master.swarm_stop_order === true || master.harbinger_v7_converged !== true || Number(master.harbinger_v7_gt_score || 0) < 0.95) {
        console.error(`[viscount_subadmin_controller] Cannot lift hook: swarm_stop_order=${Boolean(master.swarm_stop_order)}, harbinger_v7_converged=${Boolean(master.harbinger_v7_converged)}, gt_score=${master.harbinger_v7_gt_score || 0} (requires >= 0.95).`);
        return { ok: false, error: "HARBINGER_V7_NOT_CONVERGED" };
      }
      let unapproved = [];
      let req_orch = options.require_orchestrator_approve === undefined ? true : Boolean(options.require_orchestrator_approve);
      for (let i = 0; i < CANONICAL_REGIONS.length; i++) {
        let rk = CANONICAL_REGIONS[i];
        let st = master.regions ? master.regions[rk] : "";
        let ok_st = req_orch ? (st === "ORCHESTRATOR_APPROVED") : (st === "APPROVED" || st === "ORCHESTRATOR_APPROVED");
        if (!ok_st) unapproved.push(rk);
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
     * Records plate/source manifest curation and transitions the region to `GCP_ALIGNMENT`.
     * @alias viscount_subadmin_controller.recordCuration
     *
     * @param {string} arg0_region
     * @param {string} arg1_manifest_path
     * @param {Object} [arg2_options]
     *
     * @returns {Object}
     */
    recordCuration (arg0_region, arg1_manifest_path, arg2_options) {
      //Convert from parameters
      let manifest_path = String(arg1_manifest_path || "").trim();
      let options = arg2_options || {};
      let region = String(arg0_region || "").trim().toUpperCase();

      //Declare local instance variables
      let hooks_dir = options.hooks_dir || DEFAULT_HOOKS_DIR;
      let lock_path = path.join(hooks_dir, `${region}.lock.json`);

      //Guard clauses
      if (!fs.existsSync(lock_path) || !manifest_path || !fs.existsSync(manifest_path)) {
        console.error(`[viscount_subadmin_controller] Missing lock or manifest for recordCuration(${region}).`);
        return { ok: false, error: "INVALID_CURATION" };
      }

      //Function body
      let lock = this.readJson(lock_path);
      lock.plate_manifest = manifest_path;
      lock.state = "GCP_ALIGNMENT";
      lock.updated_at = new Date().toISOString();
      this.writeJson(lock_path, lock);
      this.updateMasterRegionState(region, "GCP_ALIGNMENT", hooks_dir);

      //Return statement
      return { ok: true, region: region, state: lock.state };
    },

    /**
     * Records GCP coastline-alignment validation (`rms_px <= 2.5`) and transitions to `TRACING_AND_BUILD`.
     * @alias viscount_subadmin_controller.recordGcpAlignment
     *
     * @param {string} arg0_region
     * @param {string} arg1_plate_id
     * @param {number} arg2_rms_px
     * @param {string} arg3_overlay_path
     * @param {Object} [arg4_options]
     *
     * @returns {Object}
     */
    recordGcpAlignment (arg0_region, arg1_plate_id, arg2_rms_px, arg3_overlay_path, arg4_options) {
      //Convert from parameters
      let options = arg4_options || {};
      let overlay_path = String(arg3_overlay_path || "").trim();
      let plate_id = String(arg1_plate_id || "").trim();
      let region = String(arg0_region || "").trim().toUpperCase();
      let rms_px = Number(arg2_rms_px);

      //Declare local instance variables
      let hooks_dir = options.hooks_dir || DEFAULT_HOOKS_DIR;
      let lock_path = path.join(hooks_dir, `${region}.lock.json`);
      let report_path = String(options.report_path || "").trim();

      //Guard clauses
      if (!fs.existsSync(lock_path) || !plate_id || !Number.isFinite(rms_px) || !overlay_path || !fs.existsSync(overlay_path)) {
        console.error(`[viscount_subadmin_controller] Invalid GCP alignment args for ${region}.`);
        return { ok: false, error: "INVALID_GCP_ARGS" };
      }
      if (rms_px > 2.5) {
        this.rejectRegion(region, `GCP alignment failed for plate "${plate_id}": LOO RMS=${rms_px.toFixed(2)} px (> 2.5 px ceiling).`, options);
        return { ok: false, error: "GCP_RMS_EXCEEDED", rms_px: rms_px };
      }

      //Independent NE 10m coastline/river + Jacobian verification gate
      let active_tiles = 0;
      let coast_med = options.coast_median !== undefined ? Number(options.coast_median) : null;
      let coast_p80 = options.coast_p80 !== undefined ? Number(options.coast_p80) : null;
      let coast_rec = options.coast_inliers !== undefined ? Number(options.coast_inliers) : null;
      let edge_f1 = options.edge_f1 !== undefined ? Number(options.edge_f1) : null;
      let land_iou = options.land_iou !== undefined ? Number(options.land_iou) : null;
      let max_aniso = options.max_aniso !== undefined ? Number(options.max_aniso) : null;
      let min_jdet = options.min_jdet !== undefined ? Number(options.min_jdet) : 1.0;
      let part_cnt = 0;
      let part_mode = "single";
      let water_params_path = "";
      let worst_tile_med = 0.0;
      let worst_tile_rec = 1.0;

      if (report_path) {
        if (!fs.existsSync(report_path)) {
          console.error(`[viscount_subadmin_controller] Missing GCP report JSON: ${report_path}`);
          return { ok: false, error: "MISSING_GCP_REPORT" };
        }
        let rep = this.readJson(report_path);
        let cm = rep.coastline_metrics || {};
        let jm = rep.jacobian_metrics || {};
        active_tiles = Number(cm.active_tile_count || 0);
        part_cnt = Array.isArray(rep.partitions) ? rep.partitions.length : 0;
        part_mode = String(rep.partition_mode || "single");
        water_params_path = String(rep.water_params_path || "");
        coast_med = Number(cm.coast_chamfer_median_px !== undefined ? cm.coast_chamfer_median_px : cm.coast_shift_median_px);
        coast_p80 = Number(cm.coast_chamfer_p80_px !== undefined ? cm.coast_chamfer_p80_px : cm.coast_shift_p80_px);
        coast_rec = Number(cm.edge_recall_3px !== undefined ? cm.edge_recall_3px : cm.coast_inlier_3px_ratio);
        edge_f1 = Number(cm.edge_f1_3px !== undefined ? cm.edge_f1_3px : 1.0);
        land_iou = Number(cm.land_water_iou !== undefined ? cm.land_water_iou : 1.0);
        max_aniso = Number(jm.max_jacobian_anisotropy !== undefined ? jm.max_jacobian_anisotropy : 1.0);
        min_jdet = Number(jm.min_jacobian_det_ratio !== undefined ? jm.min_jacobian_det_ratio : 1.0);
        worst_tile_med = Number(cm.worst_tile_median_px !== undefined ? cm.worst_tile_median_px : 0.0);
        worst_tile_rec = Number(cm.worst_tile_recall_3px !== undefined ? cm.worst_tile_recall_3px : 1.0);
        let iou_fail = Boolean(cm.coastal_iou_applicable) && Number.isFinite(land_iou) && land_iou < 0.85;
        let ne_edges = Number(cm.ne_edge_px !== undefined ? cm.ne_edge_px : (cm.coast_stations_total || 0));
        let excl_coast_ratio = Number(cm.excluded_ne_coast_ratio || 0);
        let excl_coast_fail = excl_coast_ratio > 0.015 || (Array.isArray(rep.fail_reasons) && rep.fail_reasons.includes("COASTLINE_MASKED_BY_EXCLUDE_BOX"));
        let local_tile_fail = active_tiles >= 2 && (
          !Number.isFinite(worst_tile_med) || worst_tile_med > 3.5 ||
          !Number.isFinite(worst_tile_rec) || worst_tile_rec < 0.45
        );
        let coast_fail = excl_coast_fail || (ne_edges >= 20 && (
          !Number.isFinite(coast_med) || coast_med > 2.5 ||
          !Number.isFinite(coast_p80) || coast_p80 > 4.8 ||
          !Number.isFinite(coast_rec) || coast_rec < 0.65 ||
          !Number.isFinite(edge_f1) || edge_f1 < 0.55 ||
          iou_fail ||
          local_tile_fail
        ));
        if (rep.ok !== true || coast_fail || max_aniso > 2.5 || min_jdet <= 0.20) {
          let freas = Array.isArray(rep.fail_reasons) ? rep.fail_reasons.join(",") : "COASTLINE_GATE_FAILED";
          this.rejectRegion(region, `Coastline/LocalTile/CoastMask/Jacobian alignment failed for "${plate_id}": ${freas} (med=${coast_med}, rec=${coast_rec}, iou=${land_iou}, excl_coast=${excl_coast_ratio}, wtile_med=${worst_tile_med}, wtile_rec=${worst_tile_rec}, aniso=${max_aniso}).`, options);
          return { ok: false, error: "COASTLINE_ALIGNMENT_FAILED", fail_reasons: rep.fail_reasons || [] };
        }
      } else if (!Number.isFinite(coast_med) || !Number.isFinite(coast_rec) || !Number.isFinite(max_aniso)) {
        console.error(`[viscount_subadmin_controller] Missing --report <gcp_report.json> for coastline verification of ${plate_id}.`);
        return { ok: false, error: "MISSING_COASTLINE_REPORT" };
      } else if (coast_med > 2.5 || coast_rec < 0.65 || max_aniso > 2.5) {
        this.rejectRegion(region, `Coastline metrics failed for "${plate_id}": med=${coast_med}, rec=${coast_rec}, aniso=${max_aniso}.`, options);
        return { ok: false, error: "COASTLINE_ALIGNMENT_FAILED" };
      }

      //Function body
      let lock = this.readJson(lock_path);
      let list = Array.isArray(lock.aligned_plates) ? lock.aligned_plates : [];
      list = list.filter(function (arg0_item) { return arg0_item && arg0_item.plate_id !== plate_id; });
      list.push({
        coast_chamfer_median_px: Number(Number(coast_med).toFixed(3)),
        edge_f1_3px: Number.isFinite(edge_f1) ? Number(Number(edge_f1).toFixed(4)) : null,
        land_water_iou: Number.isFinite(land_iou) ? Number(Number(land_iou).toFixed(4)) : null,
        max_jacobian_anisotropy: Number(Number(max_aniso).toFixed(4)),
        overlay_path: overlay_path,
        partition_count: part_cnt,
        partition_mode: part_mode,
        plate_id: plate_id,
        report_path: report_path || null,
        rms_px: Number(rms_px.toFixed(3)),
        verified_at: new Date().toISOString(),
        water_params_path: water_params_path || null,
        worst_tile_median_px: Number.isFinite(worst_tile_med) ? Number(Number(worst_tile_med).toFixed(3)) : null,
        worst_tile_recall_3px: Number.isFinite(worst_tile_rec) ? Number(Number(worst_tile_rec).toFixed(4)) : null
      });
      lock.aligned_plates = list;
      lock.state = "TRACING_AND_BUILD";
      lock.updated_at = new Date().toISOString();
      this.writeJson(lock_path, lock);
      this.updateMasterRegionState(region, "TRACING_AND_BUILD", hooks_dir);

      //Return statement
      return { ok: true, aligned_count: list.length, plate_id: plate_id, region: region, state: lock.state };
    },

    /**
     * Upgrades a visual-auditor `APPROVED` region to `ORCHESTRATOR_APPROVED` after cross-seam inspection.
     * @alias viscount_subadmin_controller.recordOrchestratorApprove
     *
     * @param {string} arg0_region
     * @param {string} arg1_notes
     * @param {Object} [arg2_options]
     *
     * @returns {Object}
     */
    recordOrchestratorApprove (arg0_region, arg1_notes, arg2_options) {
      //Convert from parameters
      let notes = String(arg1_notes || "").trim();
      let options = arg2_options || {};
      let region = String(arg0_region || "").trim().toUpperCase();

      //Declare local instance variables
      let hooks_dir = options.hooks_dir || DEFAULT_HOOKS_DIR;
      let lock_path = path.join(hooks_dir, `${region}.lock.json`);

      //Guard clauses
      if (!fs.existsSync(lock_path) || notes.length < 15) {
        console.error(`[viscount_subadmin_controller] Orchestrator approval requires valid lock and >= 15-char notes for ${region}.`);
        return { ok: false, error: "INVALID_ORCHESTRATOR_APPROVE" };
      }
      let lock = this.readJson(lock_path);
      if (lock.state !== "APPROVED" && lock.state !== "ORCHESTRATOR_APPROVED") {
        console.error(`[viscount_subadmin_controller] Region ${region} must be APPROVED before ORCHESTRATOR_APPROVED (state=${lock.state}).`);
        return { ok: false, error: "NOT_AUDITOR_APPROVED" };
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
     * Records Harbinger-Next (Trace v7) >=95% ground-truth benchmark convergence and blind blended-overlay proof on `MASTER_ORCHESTRATOR.lock.json`.
     * @alias viscount_subadmin_controller.recordHarbingerConverged
     *
     * @param {string} arg0_auditor_id
     * @param {string} arg1_proof_dir
     * @param {string} arg2_benchmark_report_path
     * @param {Object} [arg3_options]
     *
     * @returns {Object}
     */
    recordHarbingerConverged (arg0_auditor_id, arg1_proof_dir, arg2_benchmark_report_path, arg3_options) {
      //Convert from parameters
      let auditor_id = String(arg0_auditor_id || "").trim();
      let bench_path = String(arg2_benchmark_report_path || "").trim();
      let options = arg3_options || {};
      let proof_dir = String(arg1_proof_dir || "").trim();

      //Declare local instance variables
      let hooks_dir = options.hooks_dir || DEFAULT_HOOKS_DIR;
      let master_path = path.join(hooks_dir, "MASTER_ORCHESTRATOR.lock.json");

      //Guard clauses
      if (!fs.existsSync(master_path) || !auditor_id || !proof_dir || !fs.existsSync(proof_dir) || !bench_path || !fs.existsSync(bench_path)) {
        console.error("[viscount_subadmin_controller] Missing master lock, auditor_id, proof_dir, or --benchmark-report for --record-harbinger-converged.");
        return { ok: false, error: "INVALID_HARBINGER_PROOF" };
      }
      let blind_pngs = fs.readdirSync(proof_dir).filter(function (arg0_f) {
        return arg0_f.toLowerCase().endsWith("_blind_blend.png");
      });
      if (blind_pngs.length < 4) {
        console.error(`[viscount_subadmin_controller] Proof directory requires >= 4 *_blind_blend.png visual proofs (found ${blind_pngs.length}): ${proof_dir}`);
        return { ok: false, error: "MISSING_BLIND_PROOFS" };
      }
      let bench = this.readJson(bench_path);
      let sample_cnt = Number(bench.sample_count || 0);
      let mean_gt = Number(bench.mean_gt_score || 0);
      let min_gt = Number(bench.min_sample_gt_score || 0);
      let real_blind_ok = Boolean(bench.real_plates_blind_pass);
      if (sample_cnt < 24 || mean_gt < 0.95 || min_gt < 0.90 || !real_blind_ok) {
        console.error(`[viscount_subadmin_controller] Harbinger benchmark below >=95% GT / blind gate: samples=${sample_cnt}, mean=${mean_gt}, min=${min_gt}, real_blind=${real_blind_ok}.`);
        return { ok: false, error: "HARBINGER_GT_BELOW_95" };
      }

      //Function body
      let master = this.readJson(master_path);
      master.harbinger_auditor_id = auditor_id;
      master.harbinger_benchmark_report = bench_path;
      master.harbinger_converged_at = new Date().toISOString();
      master.harbinger_proof_dir = proof_dir;
      master.harbinger_v6_converged = true;
      master.harbinger_v7_converged = true;
      master.harbinger_v7_gt_score = Number(mean_gt.toFixed(4));
      master.protocol_version = "7.0_peer_worker_auditor_swarm";
      master.regional_scope_invariants = CANONICAL_SCOPE_INVARIANTS;
      master.required_ground_truth_score = 0.95;
      master.stop_order_reason = "";
      master.swarm_stop_order = false;
      master.updated_at = new Date().toISOString();
      this.writeJson(master_path, master);

      //Return statement
      return {
        blind_proof_pngs: blind_pngs.length,
        harbinger_v7_converged: true,
        harbinger_v7_gt_score: master.harbinger_v7_gt_score,
        ok: true,
        swarm_stop_order: false
      };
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
     * Records a peer-to-peer per-plate VLM audit verdict (`PASS` or `REJECT`) from a read-only regional auditor.
     * @alias viscount_subadmin_controller.recordPlateAudit
     *
     * @param {string} arg0_region
     * @param {string} arg1_plate_id
     * @param {string} arg2_auditor_id
     * @param {string} arg3_status
     * @param {string} arg4_notes
     * @param {Object} [arg5_options]
     *
     * @returns {Object}
     */
    recordPlateAudit (arg0_region, arg1_plate_id, arg2_auditor_id, arg3_status, arg4_notes, arg5_options) {
      //Convert from parameters
      let auditor_id = String(arg2_auditor_id || "").trim();
      let notes = String(arg4_notes || "").trim();
      let options = arg5_options || {};
      let plate_id = String(arg1_plate_id || "").trim();
      let region = String(arg0_region || "").trim().toUpperCase();
      let status = String(arg3_status || "").trim().toUpperCase();

      //Declare local instance variables
      let blind_ov = String(options.blind_overlay || "").trim();
      let hooks_dir = options.hooks_dir || DEFAULT_HOOKS_DIR;
      let iterations = Math.max(1, Number(options.iterations || 1));
      let lock_path = path.join(hooks_dir, `${region}.lock.json`);

      //Guard clauses
      if (!CANONICAL_REGIONS.includes(region) || !plate_id || !fs.existsSync(lock_path) || !["PASS", "REJECT"].includes(status) || notes.length < 35) {
        console.error(`[viscount_subadmin_controller] Invalid --record-plate-audit args for ${region} plate=${plate_id} (notes >= 35 chars required).`);
        return { ok: false, error: "INVALID_PLATE_AUDIT_ARGS" };
      }
      if (!options.allow_legacy_plate_audit && (!blind_ov || !fs.existsSync(blind_ov) || !blind_ov.toLowerCase().includes("blind_blend"))) {
        console.error(`[viscount_subadmin_controller] Peer plate audit requires valid --blind-overlay <*_blind_blend.png> path (got "${blind_ov}").`);
        return { ok: false, error: "MISSING_BLIND_OVERLAY" };
      }

      //Function body
      let lock = this.readJson(lock_path);
      if (!auditor_id || auditor_id === "PENDING_AUDITOR" || auditor_id !== lock.auditor_id || auditor_id === lock.worker_id) {
        console.error(`[viscount_subadmin_controller] Peer plate audit denied: auditor_id="${auditor_id}" does not match locked separate auditor "${lock.auditor_id}".`);
        return { ok: false, error: "AUDITOR_MISMATCH" };
      }
      let audits = Array.isArray(lock.plate_audits) ? lock.plate_audits : [];
      audits = audits.filter(function (arg0_item) { return arg0_item && arg0_item.plate_id !== plate_id; });
      audits.push({
        audited_at: new Date().toISOString(),
        auditor_id: auditor_id,
        blind_overlay: blind_ov || null,
        iterations: iterations,
        notes: notes,
        plate_id: plate_id,
        status: status
      });
      lock.plate_audits = audits;
      lock.updated_at = new Date().toISOString();
      this.writeJson(lock_path, lock);

      //Return statement
      return { ok: true, audited_plates: audits.length, plate_id: plate_id, region: region, status: status };
    },

    /**
     * Records verified 4-panel Harbinger+VLM compositing, anti-decimation, and survey-wobble QA (`render_side_by_side_qa.py --out-report`).
     * @alias viscount_subadmin_controller.recordTraceQa
     *
     * @param {string} arg0_region
     * @param {number} arg1_year
     * @param {string} arg2_report_path
     * @param {Object} [arg3_options]
     *
     * @returns {Object}
     */
    recordTraceQa (arg0_region, arg1_year, arg2_report_path, arg3_options) {
      //Convert from parameters
      let options = arg3_options || {};
      let region = String(arg0_region || "").trim().toUpperCase();
      let report_path = String(arg2_report_path || "").trim();
      let year = Number(arg1_year);

      //Declare local instance variables
      let hooks_dir = options.hooks_dir || DEFAULT_HOOKS_DIR;
      let lock_path = path.join(hooks_dir, `${region}.lock.json`);

      //Guard clauses
      if (!fs.existsSync(lock_path) || !Number.isFinite(year) || !report_path || !fs.existsSync(report_path)) {
        console.error(`[viscount_subadmin_controller] Invalid --record-trace-qa args for ${region} year=${arg1_year} report=${report_path}.`);
        return { ok: false, error: "INVALID_TRACE_QA_ARGS" };
      }

      //Function body
      let rep = this.readJson(report_path);
      let ahist_cnt = Number(rep.ahistorical_unit_count || 0);
      let blind_ov = String(rep.blind_overlay_png || "").trim();
      let dom_app = Boolean(rep.domain_applicable);
      let dom_iou = rep.domain_iou !== undefined && rep.domain_iou !== null ? Number(rep.domain_iou) : 1.0;
      let edge_f1 = rep.trace_edge_f1_3px !== undefined && rep.trace_edge_f1_3px !== null ? Number(rep.trace_edge_f1_3px) : 0.0;
      let tp_str = String(rep.trace_params_path || "").trim();
      let has_tp = Boolean(tp_str && fs.existsSync(tp_str));
      let heavy_decim = Number(rep.heavy_decimation_count || 0);
      let hr_scale = Number(rep.hr_scale || 1);
      let inlier_3px = rep.trace_precision_3px !== undefined && rep.trace_precision_3px !== null ? Number(rep.trace_precision_3px) : (rep.trace_inlier_3px_ratio !== undefined && rep.trace_inlier_3px_ratio !== null ? Number(rep.trace_inlier_3px_ratio) : 0.0);
      let native_norm = rep.native_resolution_normalised !== false;
      let ov_png = String(rep.overlay_png || "").trim();
      let rec_3px = rep.trace_recall_3px !== undefined && rep.trace_recall_3px !== null ? Number(rep.trace_recall_3px) : 0.0;
      let straight_only = Boolean(rep.survey_straight_only);
      let trace_med = Number(rep.trace_edge_median_px || 0);
      let trace_p80 = Number(rep.trace_edge_p80_px || 0);
      let wobble_px = Number(rep.survey_max_wobble_px || 0);
      let wtile_med = rep.worst_tile_median_px !== undefined && rep.worst_tile_median_px !== null ? Number(rep.worst_tile_median_px) : 0.0;
      let wtile_rec = rep.worst_tile_recall_3px !== undefined && rep.worst_tile_recall_3px !== null ? Number(rep.worst_tile_recall_3px) : 1.0;
      let has_ov = Boolean(ov_png && fs.existsSync(ov_png));
      let has_blind_ov = Boolean(blind_ov && fs.existsSync(blind_ov));
      let has_shift = Number(rep.b_int_clean_px || 0) >= 20 && Number(rep.plate_edge_px || 0) >= 20 && (trace_med > 1.5 || trace_p80 > 4.5 || inlier_3px < 0.92);
      let has_edges = Number(rep.plate_edge_px || 0) >= 20;
      let has_v7_fail = heavy_decim > 0 || (!has_tp && !straight_only) || (!straight_only && !native_norm) || (!straight_only && !has_blind_ov && !rep.allow_missing_blind_ov) || (!straight_only && hr_scale < 2) || (has_edges && (rec_3px < 0.90 || edge_f1 < 0.92 || wtile_med > 2.5 || wtile_rec < 0.75)) || (dom_app && dom_iou < 0.93);

      if (rep.ok !== true || ahist_cnt > 0 || wobble_px > 2.0 || has_shift || has_v7_fail || !has_ov) {
        let freas = Array.isArray(rep.fail_reasons) && rep.fail_reasons.length > 0 ? rep.fail_reasons.join(",") : "TRACE_QA_FAILED";
        this.rejectRegion(region, `Trace v7 compositing/segmentation QA failed for year ${year}: ${freas} (decim=${heavy_decim}, has_tp=${has_tp}, blind_ov=${has_blind_ov}, native=${native_norm}, hr_scale=${hr_scale}, ahist=${ahist_cnt}, wobble=${wobble_px}, trace_med=${trace_med}, prec=${inlier_3px}, rec=${rec_3px}, f1=${edge_f1}, dom_iou=${dom_iou}, overlay_exists=${has_ov}).`, options);
        return { ok: false, error: "TRACE_QA_FAILED", fail_reasons: rep.fail_reasons || [] };
      }

      let lock = this.readJson(lock_path);
      let list = Array.isArray(lock.traced_overlays) ? lock.traced_overlays : [];
      list = list.filter(function (arg0_item) { return arg0_item && Number(arg0_item.year) !== year; });
      list.push({
        blind_overlay_png: blind_ov || null,
        domain_iou: Number(dom_iou.toFixed(4)),
        hr_scale: hr_scale,
        native_hr_resolution: Array.isArray(rep.native_hr_resolution) ? rep.native_hr_resolution : null,
        native_resolution_normalised: native_norm,
        overlay_png: ov_png,
        report_path: report_path,
        survey_max_wobble_px: Number(wobble_px.toFixed(3)),
        trace_edge_f1_3px: Number(edge_f1.toFixed(4)),
        trace_edge_median_px: Number(trace_med.toFixed(3)),
        trace_edge_p80_px: Number(trace_p80.toFixed(3)),
        trace_params_path: String(rep.trace_params_path || "") || null,
        trace_precision_3px: Number(inlier_3px.toFixed(4)),
        trace_recall_3px: Number(rec_3px.toFixed(4)),
        verified_at: new Date().toISOString(),
        year: year
      });
      lock.traced_overlays = list;
      lock.updated_at = new Date().toISOString();
      this.writeJson(lock_path, lock);

      //Return statement
      return { ok: true, region: region, traced_count: list.length, year: year };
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
      let next_round = Number(lock.round || 0) + 1;
      lock.active = true;
      lock.findings = Array.isArray(lock.findings) ? lock.findings : [];
      lock.findings.unshift(`[round ${lock.round || 1}] ${reason}`);
      lock.findings = lock.findings.slice(0, 12);
      lock.needs_orchestrator_escalation = Number(lock.round || 1) >= 3;
      lock.round = next_round;
      lock.state = lock.needs_orchestrator_escalation ? "ESCALATED_TO_ORCHESTRATOR" : "WORKER_SCRAPE_AND_BUILD";
      lock.updated_at = new Date().toISOString();
      this.writeJson(lock_path, lock);
      this.updateMasterRegionState(region, lock.state, hooks_dir);

      //Return statement
      return {
        escalated: lock.needs_orchestrator_escalation,
        ok: true,
        region: region,
        round: lock.round,
        state: lock.state
      };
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
        let ov_png = path.join(tmp_reg, "_shared/subadmin_hgis/qa_visuals/overlay_checks/test_calib_1700.png");
        let blind_png = path.join(tmp_reg, "_shared/subadmin_hgis/qa_visuals/overlay_checks/test_calib_1700_blind_blend.png");
        let blind_p2 = path.join(tmp_reg, "_shared/subadmin_hgis/qa_visuals/overlay_checks/p2_blind_blend.png");
        let blind_p3 = path.join(tmp_reg, "_shared/subadmin_hgis/qa_visuals/overlay_checks/p3_blind_blend.png");
        let blind_p4 = path.join(tmp_reg, "_shared/subadmin_hgis/qa_visuals/overlay_checks/p4_blind_blend.png");
        let man_path = path.join(tmp_reg, "_shared/subadmin_hgis/plate_manifest.json5");

        //Function body
        try {
          if (fs.existsSync(tmp_hooks)) fs.rmSync(tmp_hooks, { recursive: true, force: true });
          if (fs.existsSync(tmp_reg)) fs.rmSync(tmp_reg, { recursive: true, force: true });
          fs.mkdirSync(path.dirname(ov_png), { recursive: true });
          fs.writeFileSync(qa_png, Buffer.from([137, 80, 78, 71]));
          fs.writeFileSync(ov_png, Buffer.from([137, 80, 78, 71]));
          fs.writeFileSync(blind_png, Buffer.from([137, 80, 78, 71]));
          fs.writeFileSync(blind_p2, Buffer.from([137, 80, 78, 71]));
          fs.writeFileSync(blind_p3, Buffer.from([137, 80, 78, 71]));
          fs.writeFileSync(blind_p4, Buffer.from([137, 80, 78, 71]));
          fs.writeFileSync(man_path, "{ version: '1.0', plates: [] }\n", "utf8");

          this.initMaster("master-conv", { hooks_dir: tmp_hooks });
          this.setWaiting(true, { hooks_dir: tmp_hooks });
          let stop_on = this.setStopOrder(true, "Self-test stop order active", { hooks_dir: tmp_hooks });
          let bad_stop_init = this.initRegion("CENTAUR", "worker-1", "auditor-1", { hooks_dir: tmp_hooks });
          let bad_init = this.initRegion("CENTAUR", "worker-1", "PENDING_AUDITOR", { bypass_stop_order: true, hooks_dir: tmp_hooks });
          this.initRegion("CENTAUR", "worker-1", "auditor-1", { bypass_stop_order: true, hooks_dir: tmp_hooks });
        let cur = this.recordCuration("CENTAUR", man_path, { hooks_dir: tmp_hooks });
        let bad_gcp = this.recordGcpAlignment("CENTAUR", "p1", 3.8, ov_png, { coast_inliers: 0.9, coast_median: 1.0, hooks_dir: tmp_hooks, max_aniso: 1.05 });
        let bad_coast = this.recordGcpAlignment("CENTAUR", "p1", 1.2, ov_png, { coast_inliers: 0.2, coast_median: 15.0, hooks_dir: tmp_hooks, max_aniso: 1.05 });
        let bad_loc_path = path.join(tmp_reg, "bad_local_rep.json");
        fs.writeFileSync(bad_loc_path, JSON.stringify({
          coastline_metrics: {
            active_tile_count: 4,
            coast_chamfer_median_px: 1.0,
            coast_chamfer_p80_px: 1.8,
            coastal_iou_applicable: true,
            edge_f1_3px: 0.90,
            edge_recall_3px: 0.88,
            land_water_iou: 0.95,
            ne_edge_px: 400,
            worst_tile_median_px: 9.2,
            worst_tile_recall_3px: 0.14
          },
          fail_reasons: ["LOCAL_TILE_MEDIAN_EXCEEDED", "LOCAL_TILE_RECALL_LOW"],
          jacobian_metrics: { max_jacobian_anisotropy: 1.1, min_jacobian_det_ratio: 0.9 },
          ok: true
        }));
        let bad_local = this.recordGcpAlignment("CENTAUR", "p1", 1.2, ov_png, { hooks_dir: tmp_hooks, report_path: bad_loc_path });
        let bad_excl_path = path.join(tmp_reg, "bad_excl_coast_rep.json");
        fs.writeFileSync(bad_excl_path, JSON.stringify({
          coastline_metrics: {
            active_tile_count: 3,
            coast_chamfer_median_px: 1.0,
            coast_chamfer_p80_px: 1.4,
            coastal_iou_applicable: true,
            edge_f1_3px: 0.94,
            edge_recall_3px: 0.93,
            excluded_ne_coast_px: 38,
            excluded_ne_coast_ratio: 0.085,
            land_water_iou: 0.93,
            ne_edge_px: 450,
            worst_tile_median_px: 1.2,
            worst_tile_recall_3px: 0.88
          },
          fail_reasons: ["COASTLINE_MASKED_BY_EXCLUDE_BOX"],
          jacobian_metrics: { max_jacobian_anisotropy: 1.2, min_jacobian_det_ratio: 0.9 },
          ok: true
        }));
        let bad_excl_coast = this.recordGcpAlignment("CENTAUR", "p1", 1.1, ov_png, { hooks_dir: tmp_hooks, report_path: bad_excl_path });
        let good_gcp = this.recordGcpAlignment("CENTAUR", "p1", 1.4, ov_png, { coast_inliers: 0.88, coast_median: 1.1, hooks_dir: tmp_hooks, max_aniso: 1.15 });
        let missing_trace = this.submitForAudit("CENTAUR", "Should fail without trace QA", { hooks_dir: tmp_hooks });
        let bad_tqa_path = path.join(tmp_reg, "bad_trace_qa.json");
        fs.writeFileSync(bad_tqa_path, JSON.stringify({
          ahistorical_unit_count: 1,
          b_int_clean_px: 120,
          fail_reasons: ["AHISTORICAL_FRONTIER_FILL"],
          ok: false,
          overlay_png: ov_png,
          plate_edge_px: 400,
          survey_max_wobble_px: 0.0,
          trace_edge_median_px: 0.5,
          trace_edge_p80_px: 1.5,
          trace_inlier_3px_ratio: 0.95
        }));
        let bad_tqa = this.recordTraceQa("CENTAUR", 1700, bad_tqa_path, { hooks_dir: tmp_hooks });
        let bad_v5_path = path.join(tmp_reg, "bad_v5_trace_qa.json");
        fs.writeFileSync(bad_v5_path, JSON.stringify({
          ahistorical_unit_count: 0,
          b_int_clean_px: 120,
          domain_applicable: true,
          domain_iou: 0.62,
          fail_reasons: ["HEAVY_POLYGON_DECIMATION", "TRACE_EDGE_RECALL_LOW"],
          heavy_decimation_count: 2,
          ok: true,
          overlay_png: ov_png,
          plate_edge_px: 400,
          survey_max_wobble_px: 0.0,
          trace_edge_f1_3px: 0.52,
          trace_edge_median_px: 1.0,
          trace_edge_p80_px: 2.0,
          trace_params_path: man_path,
          trace_precision_3px: 0.90,
          trace_recall_3px: 0.37
        }));
        let bad_v5_tqa = this.recordTraceQa("CENTAUR", 1700, bad_v5_path, { hooks_dir: tmp_hooks });
        let good_tqa_path = path.join(tmp_reg, "good_trace_qa.json");
        fs.writeFileSync(good_tqa_path, JSON.stringify({
          ahistorical_unit_count: 0,
          b_int_clean_px: 120,
          blind_overlay_png: blind_png,
          domain_applicable: true,
          domain_iou: 0.96,
          fail_reasons: [],
          heavy_decimation_count: 0,
          hr_scale: 3,
          native_hr_resolution: [600, 500],
          native_resolution_normalised: true,
          ok: true,
          overlay_png: ov_png,
          plate_edge_px: 400,
          survey_max_wobble_px: 0.5,
          trace_edge_f1_3px: 0.95,
          trace_edge_median_px: 0.5,
          trace_edge_p80_px: 1.2,
          trace_inlier_3px_ratio: 0.96,
          trace_params_path: man_path,
          trace_precision_3px: 0.96,
          trace_recall_3px: 0.94,
          worst_tile_median_px: 1.0,
          worst_tile_recall_3px: 0.85
        }));
        let good_tqa = this.recordTraceQa("CENTAUR", 1700, good_tqa_path, { hooks_dir: tmp_hooks });
        let sub_no_pa = this.submitForAudit("CENTAUR", "Should fail without per-plate auditor PASS", { hooks_dir: tmp_hooks });
        let bad_pa_wrk = this.recordPlateAudit("CENTAUR", "p1", "worker-1", "PASS", "Worker cannot self-audit plate trace quality or inspect blind blend.", { blind_overlay: blind_png, hooks_dir: tmp_hooks });
        let bad_pa_noblind = this.recordPlateAudit("CENTAUR", "p1", "auditor-1", "PASS", "Inspected overlay without passing blind blended overlay path.", { hooks_dir: tmp_hooks });
        let good_pa = this.recordPlateAudit("CENTAUR", "p1", "auditor-1", "PASS", "Inspected blind_blend overlay: crisp borders, zero river-chasing or pixelation.", { blind_overlay: blind_png, hooks_dir: tmp_hooks, iterations: 2 });
        let sub = this.submitForAudit("CENTAUR", "Built traced layers", { hooks_dir: tmp_hooks });
        let rej2 = this.rejectRegion("CENTAUR", "Minor coastal shift", { hooks_dir: tmp_hooks });
        let rej3 = this.rejectRegion("CENTAUR", "Escalation check on 3rd round", { hooks_dir: tmp_hooks });
        let notes = JSON.stringify([{
          file: qa_png,
          notes: "Inspected CENTAUR 1700 QA PNG: zero coastal scanlines, contemporaneous colonial provinces verified."
        }]);
        this.submitForAudit("CENTAUR", "Fixed after peer auditor guidance", { hooks_dir: tmp_hooks });
        let app_no_ov = this.approveRegion("CENTAUR", notes, {
          hooks_dir: tmp_hooks,
          region_dir: tmp_reg,
          skip_external_audit: true
        });
        let app = this.approveRegion("CENTAUR", notes, {
          hooks_dir: tmp_hooks,
          overlay_entries: [{ file: ov_png, notes: "Aligned calibration overlay within 1.4 px RMS." }],
          region_dir: tmp_reg,
          skip_external_audit: true
        });
        let orch_app = this.recordOrchestratorApprove("CENTAUR", "Verified seamless border and QA overlay.", { hooks_dir: tmp_hooks });
        let early_lift = this.liftMasterHook({ hooks_dir: tmp_hooks });
        if (!stop_on.ok || bad_stop_init.ok || !bad_init || bad_init.ok || !cur.ok || bad_gcp.ok || bad_coast.ok || bad_local.ok || bad_excl_coast.ok || !good_gcp.ok || missing_trace.ok || bad_tqa.ok || bad_v5_tqa.ok || !good_tqa.ok || sub_no_pa.ok || bad_pa_wrk.ok || bad_pa_noblind.ok || !good_pa.ok || !sub.ok || !rej2.ok || !rej3.escalated || app_no_ov.ok || !app.ok || !orch_app.ok || early_lift.ok)
          return { ok: false, error: "SELF_TEST_ASSERTION_FAILED" };

        let master = this.readJson(path.join(tmp_hooks, "MASTER_ORCHESTRATOR.lock.json"));
        for (let i = 0; i < CANONICAL_REGIONS.length; i++)
          master.regions[CANONICAL_REGIONS[i]] = "APPROVED";
        this.writeJson(path.join(tmp_hooks, "MASTER_ORCHESTRATOR.lock.json"), master);
        this.recordFinalAudit(true, { hooks_dir: tmp_hooks });
        this.recordNwmVerify(true, { hooks_dir: tmp_hooks });
        let no_harb_lift = this.liftMasterHook({ hooks_dir: tmp_hooks });
        let bad_bench_path = path.join(tmp_reg, "bad_bench.json");
        fs.writeFileSync(bad_bench_path, JSON.stringify({ mean_gt_score: 0.91, min_sample_gt_score: 0.85, real_plates_blind_pass: true, sample_count: 32 }));
        let bad_harb_conv = this.recordHarbingerConverged("harbinger-auditor-1", path.dirname(ov_png), bad_bench_path, { hooks_dir: tmp_hooks });
        let good_bench_path = path.join(tmp_reg, "good_bench.json");
        fs.writeFileSync(good_bench_path, JSON.stringify({ mean_gt_score: 0.962, min_sample_gt_score: 0.925, real_plates_blind_pass: true, sample_count: 32 }));
        let harb_conv = this.recordHarbingerConverged("harbinger-auditor-1", path.dirname(ov_png), good_bench_path, { hooks_dir: tmp_hooks });
        let no_orch_lift = this.liftMasterHook({ hooks_dir: tmp_hooks });
        master = this.readJson(path.join(tmp_hooks, "MASTER_ORCHESTRATOR.lock.json"));
        for (let i = 0; i < CANONICAL_REGIONS.length; i++)
          master.regions[CANONICAL_REGIONS[i]] = "ORCHESTRATOR_APPROVED";
        this.writeJson(path.join(tmp_hooks, "MASTER_ORCHESTRATOR.lock.json"), master);
        let full_lift = this.liftMasterHook({ hooks_dir: tmp_hooks });
        let inv = this.invalidateRegion("CENTAUR", "Self-test invalidation reset check", { hooks_dir: tmp_hooks, region_dir: tmp_reg });

        //Return statement
        return { ok: Boolean(harb_conv.ok && bad_harb_conv.ok === false && no_harb_lift.ok === false && no_orch_lift.ok === false && full_lift.ok && inv.ok && !early_lift.ok), state: full_lift.state };
      } finally {
        if (fs.existsSync(tmp_hooks)) fs.rmSync(tmp_hooks, { recursive: true, force: true });
        if (fs.existsSync(tmp_reg)) fs.rmSync(tmp_reg, { recursive: true, force: true });
      }
    },

    /**
     * Activates or clears a master stop order halting all regional workers and swarms until Harbinger >=95% GT benchmark passes.
     * @alias viscount_subadmin_controller.setStopOrder
     *
     * @param {boolean} arg0_active
     * @param {string} [arg1_reason]
     * @param {Object} [arg2_options]
     *
     * @returns {Object}
     */
    setStopOrder (arg0_active, arg1_reason, arg2_options) {
      //Convert from parameters
      let active = String(arg0_active) === "true" || arg0_active === true;
      let options = arg2_options || {};
      let reason = String(arg1_reason || "").trim() || (active ? "STOP ORDER: Awaiting Harbinger >=95% ground-truth benchmark & blind blended-overlay proof." : "");

      //Declare local instance variables
      let hooks_dir = options.hooks_dir || DEFAULT_HOOKS_DIR;
      let master_path = path.join(hooks_dir, "MASTER_ORCHESTRATOR.lock.json");

      //Guard clauses
      if (!fs.existsSync(master_path)) return { ok: false, error: "MISSING_MASTER" };

      //Function body
      let master = this.readJson(master_path);
      if (!active && Number(master.harbinger_v7_gt_score || 0) < 0.95 && !options.force) {
        console.error(`[viscount_subadmin_controller] Cannot clear stop order before harbinger_v7_gt_score >= 0.95 (got ${master.harbinger_v7_gt_score || 0}).`);
        return { ok: false, error: "HARBINGER_GT_BELOW_95" };
      }
      master.required_ground_truth_score = 0.95;
      master.stop_order_reason = active ? reason : "";
      master.swarm_stop_order = active;
      if (active) master.waiting_for_subagents = false;
      master.updated_at = new Date().toISOString();
      this.writeJson(master_path, master);

      //Return statement
      return { ok: true, swarm_stop_order: active, stop_order_reason: master.stop_order_reason };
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
      let lock = this.readJson(lock_path);
      if (!lock.auditor_id || lock.auditor_id === "PENDING_AUDITOR" || lock.auditor_id === lock.worker_id) {
        console.error(`[viscount_subadmin_controller] Cannot submit ${region} without paired peer auditor_id.`);
        return { ok: false, error: "MISSING_SEPARATE_AUDITOR" };
      }
      if (Array.isArray(lock.aligned_plates) && lock.aligned_plates.length > 0 && (!Array.isArray(lock.traced_overlays) || lock.traced_overlays.length === 0) && !options.skip_trace_qa_check) {
        console.error(`[viscount_subadmin_controller] Cannot submit ${region}: aligned plates exist (${lock.aligned_plates.length}) without --record-trace-qa compositing verification.`);
        return { ok: false, error: "MISSING_TRACE_QA" };
      }
      if (Array.isArray(lock.aligned_plates) && lock.aligned_plates.length > 0 && !options.skip_plate_audit_check) {
        let passed_plates = new Set((Array.isArray(lock.plate_audits) ? lock.plate_audits : []).filter(function (arg0_a) {
          return arg0_a && arg0_a.status === "PASS";
        }).map(function (arg0_a) { return arg0_a.plate_id; }));
        let missing_pa = lock.aligned_plates.map(function (arg0_p) { return arg0_p.plate_id; }).filter(function (arg0_id) {
          return !passed_plates.has(arg0_id);
        });
        if (missing_pa.length > 0) {
          console.error(`[viscount_subadmin_controller] Cannot submit ${region}: aligned plate(s) missing peer auditor PASS via --record-plate-audit: ${missing_pa.join(", ")}.`);
          return { ok: false, error: "MISSING_PLATE_AUDIT_PASS", missing_plates: missing_pa };
        }
      }

      //Function body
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
     * Synchronises canonical regional scope invariants and v6 swarm protocol fields onto `MASTER_ORCHESTRATOR.lock.json` without clobbering region states.
     * @alias viscount_subadmin_controller.syncMasterInvariants
     *
     * @param {Object} [arg0_options]
     *
     * @returns {Object}
     */
    syncMasterInvariants (arg0_options) {
      //Convert from parameters
      let options = arg0_options || {};

      //Declare local instance variables
      let hooks_dir = options.hooks_dir || DEFAULT_HOOKS_DIR;
      let master_path = path.join(hooks_dir, "MASTER_ORCHESTRATOR.lock.json");

      //Guard clauses
      if (!fs.existsSync(master_path)) return { ok: false, error: "MISSING_MASTER" };

      //Function body
      let master = this.readJson(master_path);
      master.harbinger_v6_converged = Boolean(master.harbinger_v6_converged);
      master.harbinger_v7_converged = Boolean(master.harbinger_v7_converged);
      master.harbinger_v7_gt_score = Number(master.harbinger_v7_gt_score || 0);
      master.protocol_version = "7.0_peer_worker_auditor_swarm";
      master.regional_scope_invariants = CANONICAL_SCOPE_INVARIANTS;
      master.required_ground_truth_score = 0.95;
      master.swarm_stop_order = Boolean(master.swarm_stop_order);
      master.updated_at = new Date().toISOString();
      this.writeJson(master_path, master);

      //Return statement
      return {
        harbinger_v7_converged: master.harbinger_v7_converged,
        harbinger_v7_gt_score: master.harbinger_v7_gt_score,
        ok: true,
        protocol_version: master.protocol_version,
        swarm_stop_order: master.swarm_stop_order
      };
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
    } else if (args["set-stop-order"] !== undefined) {
      res = viscount_subadmin_controller.setStopOrder(args.active !== undefined ? args.active : args["set-stop-order"], args.reason || "", { force: Boolean(args.force) });
    } else if (args["set-waiting"] !== undefined) {
      res = viscount_subadmin_controller.setWaiting(args["set-waiting"]);
    } else if (args["init-region"]) {
      res = viscount_subadmin_controller.initRegion(args["init-region"], args["worker-id"], args["auditor-id"] || "PENDING_AUDITOR", { allow_pending_auditor: Boolean(args["allow-pending-auditor"]), bypass_stop_order: Boolean(args["bypass-stop-order"]) });
    } else if (args["invalidate-region"]) {
      res = viscount_subadmin_controller.invalidateRegion(args["invalidate-region"], args.reason || "");
    } else if (args["bind-auditor"]) {
      res = viscount_subadmin_controller.bindAuditor(args["bind-auditor"], args["auditor-id"]);
    } else if (args["submit-for-audit"]) {
      res = viscount_subadmin_controller.submitForAudit(args["submit-for-audit"], args.notes || "");
    } else if (args.reject) {
      res = viscount_subadmin_controller.rejectRegion(args.reject, args.reason || "");
    } else if (args.approve) {
      let qa_entries = [];
      let overlay_entries = [];
      for (let q = 1; q <= 10; q++) {
        let raw_q = args[`qa-note-${q}`];
        if (typeof raw_q === "string" && raw_q.includes("::")) {
          let sep = raw_q.indexOf("::");
          qa_entries.push({ file: raw_q.slice(0, sep).trim(), notes: raw_q.slice(sep + 2).trim() });
        }
        let raw_ov = args[`overlay-note-${q}`];
        if (typeof raw_ov === "string" && raw_ov.includes("::")) {
          let sep2 = raw_ov.indexOf("::");
          overlay_entries.push({ file: raw_ov.slice(0, sep2).trim(), notes: raw_ov.slice(sep2 + 2).trim() });
        }
      }
      res = viscount_subadmin_controller.approveRegion(args.approve, args["qa-notes-json"] || args.notes || "", {
        notes_b64: args["qa-notes-b64"] || "",
        overlay_entries: overlay_entries,
        qa_entries: qa_entries
      });
    } else if (args["record-curation"]) {
      res = viscount_subadmin_controller.recordCuration(args["record-curation"], args.manifest || "");
    } else if (args["record-gcp-alignment"]) {
      res = viscount_subadmin_controller.recordGcpAlignment(args["record-gcp-alignment"], args["plate-id"] || "", Number(args.rms), args.overlay || "", {
        coast_inliers: args["coast-inliers"],
        coast_median: args["coast-median"],
        max_aniso: args["max-aniso"],
        report_path: args.report || ""
      });
    } else if (args["record-plate-audit"]) {
      res = viscount_subadmin_controller.recordPlateAudit(args["record-plate-audit"], args["plate-id"] || "", args["auditor-id"] || "", args.status || "", args.notes || "", { blind_overlay: args["blind-overlay"] || "", iterations: args.iterations });
    } else if (args["record-harbinger-converged"]) {
      res = viscount_subadmin_controller.recordHarbingerConverged(args["auditor-id"] || "", args["proof-dir"] || "", args["benchmark-report"] || "");
    } else if (args["record-trace-qa"]) {
      res = viscount_subadmin_controller.recordTraceQa(args["record-trace-qa"], Number(args.year), args.report || "");
    } else if (args["sync-master-invariants"]) {
      res = viscount_subadmin_controller.syncMasterInvariants();
    } else if (args["orchestrator-approve"]) {
      res = viscount_subadmin_controller.recordOrchestratorApprove(args["orchestrator-approve"], args.notes || "");
    } else if (args.summary) {
      res = viscount_subadmin_controller.getSummary();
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
