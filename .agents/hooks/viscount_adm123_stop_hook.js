//Import modules
let fs = require("node:fs");
let path = require("node:path");

//Initialise functions
{
  let HOOKS_DIR = path.resolve(__dirname, "../../tests/adm123_stop_hooks");
  let TERMINAL_REASONS = new Set([
    "ERROR",
    "MAX_FORCED_INVOCATIONS",
    "MAX_INVOCATIONS",
    "MAX_TOKEN_BUDGET_EXCEEDED",
    "TERMINAL_CUSTOM_HOOK",
    "TERMINAL_STEP_TYPE",
    "USER_CANCELED"
  ]);
  let WORKER_ACTIVE_STATES = new Set([
    "ACQUIRING_AND_TRACING",
    "ENUMERATING_AND_BUILDING"
  ]);

  let viscount_adm123_stop_hook = {
    /**
     * Evaluates Stop hook stdin payload against ADM1/2/3 master and regional lock files.
     * @alias viscount_adm123_stop_hook.evaluatePayload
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

        if (files[i] === "MASTER_ADM123.lock.json") {
          if (lock.conv_id !== conv_id) continue;
          if (lock.waiting_for_subagents === true) return { decision: "stop" };
          if (!lock.baseline_audit_recorded) {
            return {
              decision: "continue",
              reason: "VISCOUNT ADM123 MASTER STOP HOOK (Protocol 9.0): Run G_audit_adm_comprehensiveness.py --save-baseline and record --record-baseline-audit before proceeding."
            };
          }
          let regions = lock.regions || {};
          let rkeys = Object.keys(regions);
          let pending = rkeys.filter(function (arg0_k) { return regions[arg0_k] !== "ORCHESTRATOR_APPROVED"; });
          if (pending.length > 0) {
            return {
              decision: "continue",
              reason: `VISCOUNT ADM123 MASTER STOP HOOK (Protocol 9.0): ${pending.length} region(s) remain below ORCHESTRATOR_APPROVED (${pending.slice(0, 6).join(", ")}). Complete all 14 macroregions across adm1, adm2, adm3 with separate Worker + Read-Only Auditor visual verification (or call --set-waiting true when waiting for subagents).`
            };
          }
          if (!lock.global_harmonisation_passed) {
            return {
              decision: "continue",
              reason: "VISCOUNT ADM123 MASTER STOP HOOK: All 14 regions ORCHESTRATOR_APPROVED; run C_harmonise_and_join.py, D_compile_naissance.py, E_audit_and_spotcheck.py, and F_verify_naissance_node.js, then call --record-global-compile --passed=true."
            };
          }
          if (!lock.regional_gatekeepers_passed || !lock.final_comprehensiveness_audit_passed) {
            return {
              decision: "continue",
              reason: "VISCOUNT ADM123 MASTER STOP HOOK: Run audit_areal_masks.js --audit-subadmin across all 14 regions, ViscountSubadminScaler verification, and final G_audit_adm_comprehensiveness.py, then call --record-final-audit --passed=true."
            };
          }
          return {
            decision: "continue",
            reason: "VISCOUNT ADM123 MASTER STOP HOOK: All gates passed; call viscount_adm123_controller.js --lift-master-hook before completing."
          };
        }

        let findings_str = (Array.isArray(lock.findings) && lock.findings.length > 0) ?
          ` Open findings: ${lock.findings.slice(0, 3).join("; ")}` : "";
        if (lock.worker_id === conv_id && WORKER_ACTIVE_STATES.has(lock.state)) {
          return {
            decision: "continue",
            reason: `VISCOUNT ADM123 WORKER STOP HOOK (${lock.region}, state=${lock.state}, round=${lock.round || 1}): Acquire historically attested ADM1/2/3 layers, populate credible enumerations + rasters + extract shard, render labelled PNGs, record --record-layer-qa, and submit via --submit-region ${lock.region}.${findings_str}`
          };
        }
        if (lock.auditor_id === conv_id && lock.state === "VISUAL_AUDIT_PENDING") {
          return {
            decision: "continue",
            reason: `VISCOUNT ADM123 AUDITOR STOP HOOK (${lock.region}, round=${lock.round || 1}): Visually inspect EVERY labelled PNG via read_file, verify historical attestation & enumerations, record --record-visual-audit per layer, and run --approve-region or --reject-region ${lock.region}.`
          };
        }
      }

      //Return statement
      return { decision: "stop" };
    },

    /**
     * Reads complete stdin asynchronously.
     * @alias viscount_adm123_stop_hook.readStdin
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
    viscount_adm123_stop_hook.readStdin().then(function (arg0_raw) {
      let parsed = {};
      try {
        if (arg0_raw && arg0_raw.trim()) parsed = JSON.parse(arg0_raw);
      } catch (err) {
        parsed = {};
      }
      let out = viscount_adm123_stop_hook.evaluatePayload(parsed);
      process.stdout.write(JSON.stringify(out));
      process.exit(0);
    });
  } else {
    module.exports = { viscount_adm123_stop_hook: viscount_adm123_stop_hook };
  }
}
