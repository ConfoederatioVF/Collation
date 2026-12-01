//Import modules
let fs = require("node:fs");
let path = require("node:path");

//Initialise functions
{
  let HOOKS_DIR = path.resolve(__dirname, "../../tests/subadmin_stop_hooks");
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
            let pending = rkeys.filter(function (arg0_k) { return regions[arg0_k] !== "APPROVED"; });
            if (pending.length > 0) {
              return {
                decision: "continue",
                reason: `VISCOUNT SUBADMIN MASTER STOP HOOK: ${pending.length} region(s) remain unapproved (${pending.slice(0, 6).join(", ")}). Complete linear n=3 batches (or set --set-waiting true before ending turn for reactive wakeup).`
              };
            }
            if (!lock.final_audit_passed) {
              return {
                decision: "continue",
                reason: "VISCOUNT SUBADMIN MASTER STOP HOOK: All 14 regions approved; complete Step 3 final visual & gatekeeper audit and run viscount_subadmin_controller.js --record-final-audit --passed=true."
              };
            }
            if (!lock.nwm_verified) {
              return {
                decision: "continue",
                reason: "VISCOUNT SUBADMIN MASTER STOP HOOK: Verify NWM Stage A/B compositing (1 -> 2 -> 3) in Step 4 and run viscount_subadmin_controller.js --record-nwm-verify --passed=true."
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
        if (lock.worker_id === conv_id && lock.state === "WORKER_SCRAPE_AND_BUILD") {
          return {
            decision: "continue",
            reason: `VISCOUNT SUBADMIN WORKER STOP HOOK (${lock.region}, round=${lock.round || 1}): Complete contemporaneous OHM/HGIS scraping, render rasters + qa_visuals PNGs, and run viscount_subadmin_controller.js --submit-for-audit ${lock.region}.${findings_str}`
          };
        }
        if (lock.auditor_id === conv_id && lock.state === "AUDITOR_INSPECT") {
          return {
            decision: "continue",
            reason: `VISCOUNT SUBADMIN AUDITOR STOP HOOK (${lock.region}, round=${lock.round || 1}): Inspect qa_visuals PNGs via read_file + audit_areal_masks.js --audit-subadmin, then run --reject ${lock.region} or --approve ${lock.region}.`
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
