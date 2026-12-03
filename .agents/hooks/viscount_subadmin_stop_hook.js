//Import modules
let fs = require("node:fs");
let path = require("node:path");

//Initialise functions
{
  let HOOKS_DIR = path.resolve(__dirname, "../../tests/subadmin_stop_hooks");
  let WORKER_ACTIVE_STATES = new Set([
    "CURATING_SOURCES",
    "GCP_ALIGNMENT",
    "TRACING_AND_BUILD",
    "WORKER_SCRAPE_AND_BUILD"
  ]);
  let TERMINAL_REASONS = new Set([
    "USER_CANCELED",
    "ERROR",
    "MAX_INVOCATIONS",
    "MAX_FORCED_INVOCATIONS",
    "MAX_TOKEN_BUDGET_EXCEEDED",
    "TERMINAL_CUSTOM_HOOK",
    "TERMINAL_STEP_TYPE"
  ]);

  let viscount_subadmin_stop_hook = {
    /**
     * Evaluates Stop hook stdin payload against region and master orchestrator lock files.
     * @alias viscount_subadmin_stop_hook.evaluatePayload
     *
     * @param {Object} arg0_payload
     *
     * @returns {{ decision: string, reason?: string }}
     */
    evaluatePayload (arg0_payload) {
      //Convert from parameters
      let payload = arg0_payload || {};

      //Declare local instance variables
      let conv_id = String(payload.conversationId || "");
      let term_reason = String(payload.terminationReason || "");

      //Guard clauses
      if (TERMINAL_REASONS.has(term_reason) || !conv_id || !fs.existsSync(HOOKS_DIR))
        return { decision: "stop" };

      //Function body
      let files = fs.readdirSync(HOOKS_DIR).filter(function (arg0_f) { return arg0_f.endsWith(".lock.json"); });
      for (let i = 0; i < files.length; i++) {
        let lock_path = path.join(HOOKS_DIR, files[i]);
        let lock = null;
        try {
          lock = JSON.parse(fs.readFileSync(lock_path, "utf8"));
        } catch (err) {
          continue;
        }
        if (!lock || lock.active !== true) continue;

        if (files[i] === "MASTER_ORCHESTRATOR.lock.json") {
          if (lock.conv_id === conv_id) {
            if (lock.waiting_for_subagents === true) return { decision: "stop" };
            let regions = lock.regions || {};
            let rkeys = Object.keys(regions);
            let pending = rkeys.filter(function (arg0_k) { return regions[arg0_k] !== "ORCHESTRATOR_APPROVED"; });
            if (lock.swarm_stop_order === true || lock.env_standardised_verified !== true || lock.harbinger_cv_smoke_verified !== true) {
              return {
                decision: "continue",
                reason: "VISCOUNT SUBADMIN MASTER STOP HOOK (Protocol 8.0): STOP ORDER / ENV / CV SMOKE GATE ACTIVE. Verify standardised sam_env CUDA runtime (--record-env-verified) and complete the 3-plate Harbinger.Segmentation CV + zoom-crop visual smoke proof (--record-harbinger-smoke) under 3-tier HGIS -> SVG -> Raster precedence before resuming regional waves."
              };
            }
            if (pending.length > 0) {
              return {
                decision: "continue",
                reason: `VISCOUNT SUBADMIN MASTER STOP HOOK (Protocol 8.0): ${pending.length} region(s) remain below ORCHESTRATOR_APPROVED (${pending.slice(0, 6).join(", ")}). Enforce zero-grandfathering 14/14 re-audit, 3-tier HGIS -> SVG -> Harbinger.Segmentation precedence, separate (Worker, Read-Only Auditor) pairs via send_message, and *_blind_blend.png + *_zoom_crops.png visual checks (or set --set-waiting true while waiting reactively).`
              };
            }
            if (!lock.final_audit_passed) {
              return {
                decision: "continue",
                reason: "VISCOUNT SUBADMIN MASTER STOP HOOK: All 14 regions ORCHESTRATOR_APPROVED; run audit_areal_masks.js --require-auditor-signoff --audit-subadmin --require-subadmin-signoff on all 14 and record --record-final-audit --passed=true."
              };
            }
            if (!lock.nwm_verified) {
              return {
                decision: "continue",
                reason: "VISCOUNT SUBADMIN MASTER STOP HOOK: Verify NWM Stage A/B mass conservation (<= 1e-4) and compositing (1 -> 2 -> 3), then run --record-nwm-verify --passed=true."
              };
            }
            return {
              decision: "continue",
              reason: "VISCOUNT SUBADMIN MASTER STOP HOOK: Run viscount_subadmin_controller.js --lift-master-hook before completing."
            };
          }
          continue;
        }

        let findings_str = Array.isArray(lock.findings) && lock.findings.length > 0 ?
          ` Open findings: ${lock.findings.slice(0, 3).join("; ")}` : "";
        if (lock.worker_id === conv_id && WORKER_ACTIVE_STATES.has(lock.state)) {
          return {
            decision: "continue",
            reason: `VISCOUNT SUBADMIN WORKER STOP HOOK (Protocol 8.0, ${lock.region}, state=${lock.state}, round=${lock.round || 1}): Enforce HGIS -> SVG -> Harbinger.Segmentation (sam_env), warp at --trace-scale 0, send BOTH *_blind_blend.png and *_zoom_crops.png to peer auditor ${lock.auditor_id || ""} via send_message until alignment PASS, build lossless rasters + qa_visuals PNGs, pass audit_areal_masks.js --audit-subadmin, and run --submit-for-audit ${lock.region}.${findings_str}`
          };
        }
        if (lock.auditor_id === conv_id && lock.state === "AUDITOR_INSPECT") {
          return {
            decision: "continue",
            reason: `VISCOUNT SUBADMIN AUDITOR STOP HOOK (Protocol 8.0, ${lock.region}, round=${lock.round || 1}): Visually inspect *_blind_blend.png + *_zoom_crops.png + qa_visuals PNGs FIRST via read_file before audit_areal_masks.js --audit-subadmin, then reply directly to worker ${lock.worker_id || ""} via send_message or run --approve/--reject ${lock.region}.`
          };
        }
      }

      //Return statement
      return { decision: "stop" };
    },

    /**
     * Reads complete stdin asynchronously.
     * @alias viscount_subadmin_stop_hook.readStdin
     *
     * @returns {Promise<string>}
     */
    readStdin () {
      //Return statement
      return new Promise(function (arg0_resolve) {
        let data = "";
        process.stdin.setEncoding("utf8");
        process.stdin.on("data", function (arg0_chunk) { data += arg0_chunk; });
        process.stdin.on("end", function () { arg0_resolve(data); });
      });
    }
  };

  if (require.main === module) {
    viscount_subadmin_stop_hook.readStdin().then(function (arg0_raw) {
      let parsed = {};
      try {
        if (arg0_raw && arg0_raw.trim()) parsed = JSON.parse(arg0_raw);
      } catch (err) {
        parsed = {};
      }
      let out = viscount_subadmin_stop_hook.evaluatePayload(parsed);
      process.stdout.write(JSON.stringify(out));
      process.exit(0);
    });
  } else {
    module.exports = { viscount_subadmin_stop_hook: viscount_subadmin_stop_hook };
  }
}
