//Import modules
let fs = require("node:fs");
let path = require("node:path");

//Initialise functions
{
  let AUDITOR_ALLOWED_TOOLS = new Set([
    "exit_plan_mode",
    "finish",
    "read_file",
    "run_command",
    "search_web",
    "update_focus"
  ]);
  let AUDITOR_TAG = "[VISCOUNT_SUBADMIN_AUDITOR]";
  let WORKER_TAG = "[VISCOUNT_SUBADMIN_WORKER]";

  let viscount_subadmin_perm_guard = {
    /**
     * Detects whether a PreToolUse payload belongs to a Viscount subadmin worker or read-only auditor.
     * @alias viscount_subadmin_perm_guard.detectRole
     *
     * @param {Object} arg0_payload
     *
     * @returns {"auditor"|"none"|"worker"}
     */
    detectRole (arg0_payload) {
      //Convert from parameters
      let payload = arg0_payload || {};

      //Declare local instance variables
      let last_input = String(payload.lastUserInput || "");
      let transcript_path = String(payload.transcriptPath || "");

      //Function body
      if (last_input.includes(AUDITOR_TAG)) return "auditor";
      if (last_input.includes(WORKER_TAG)) return "worker";

      if (transcript_path && fs.existsSync(transcript_path)) {
        try {
          let fd = fs.openSync(transcript_path, "r");
          let buf = Buffer.alloc(16384);
          let bytes_read = fs.readSync(fd, buf, 0, 16384, 0);
          fs.closeSync(fd);
          let head = buf.toString("utf8", 0, bytes_read);
          if (head.includes(AUDITOR_TAG)) return "auditor";
          if (head.includes(WORKER_TAG)) return "worker";
        } catch (err) {
          return "none";
        }
      }

      //Return statement
      return "none";
    },

    /**
     * Enforces separate read-only auditor boundaries and protects stop-hook/signoff integrity from workers.
     * @alias viscount_subadmin_perm_guard.evaluatePayload
     *
     * @param {Object} arg0_payload
     *
     * @returns {{ decision: string, reason?: string }}
     */
    evaluatePayload (arg0_payload) {
      //Convert from parameters
      let payload = arg0_payload || {};

      //Declare local instance variables
      let role = this.detectRole(payload);
      let tool_call = payload.toolCall || {};
      let tool_args = tool_call.args || {};
      let tool_name = String(tool_call.name || "").toLowerCase();

      //Guard clauses
      if (role === "none") return { decision: "allow" };

      //Function body
      if (role === "auditor") {
        if (!AUDITOR_ALLOWED_TOOLS.has(tool_name)) {
          return {
            decision: "deny",
            reason: "Viscount subadmin auditor is read-only (no write_file/edit_file). Reject defects back to worker or use viscount_subadmin_controller.js --approve/--reject."
          };
        }
        if (tool_name === "run_command") {
          let cmd = String(tool_args.CommandLine || "");
          let is_allowed_cmd = /audit_areal_masks\.js|inspect_subadmin_summary\.js|viscount_subadmin_controller\.js\s+--(?:approve|reject)|^(?:\s*(?:Get-ChildItem|dir|ls)\b)/i.test(cmd);
          let has_shell_write = />\s*[^&|]|Set-Content|Out-File|Add-Content|Remove-Item|Move-Item|Copy-Item|\b(?:rm|mv|cp)\b|python\s+-c|node\s+-e/i.test(cmd);
          if (!is_allowed_cmd || has_shell_write) {
            return {
              decision: "deny",
              reason: "Viscount subadmin auditor run_command is restricted to read-only directory listings, audit_areal_masks.js, inspect_subadmin_summary.js, and viscount_subadmin_controller.js --approve/--reject."
            };
          }
        }
      } else if (role === "worker") {
        if (tool_name === "write_file" || tool_name === "edit_file") {
          let raw_path = String(tool_args.Path || tool_args.path || "");
          let norm = path.resolve(raw_path).replace(/\\/g, "/").toLowerCase();
          if (norm.includes("subadmin_stop_hooks/") || norm.includes("subadmin_audit_signoff.json")) {
            return {
              decision: "deny",
              reason: "Worker cannot modify subadmin_stop_hooks locks or auditor signoff files."
            };
          }
        }
        if (tool_name === "run_command") {
          let cmd = String(tool_args.CommandLine || "");
          if (/viscount_subadmin_controller\.js.*--(?:approve|reject|bind-auditor|init-master|lift-master-hook|record-final-audit|record-nwm-verify)/i.test(cmd)) {
            return {
              decision: "deny",
              reason: "Worker cannot call privileged auditor/orchestrator flags on viscount_subadmin_controller.js; use --submit-for-audit only."
            };
          }
          if (/subadmin_audit_signoff\.json|MASTER_ORCHESTRATOR\.lock\.json/i.test(cmd)) {
            return {
              decision: "deny",
              reason: "Worker cannot mutate signoff or master lock files via shell."
            };
          }
        }
      }

      //Return statement
      return { decision: "allow" };
    }
  };

  if (require.main === module) {
    let raw_stdin = fs.readFileSync(0, "utf8");
    let parsed = {};
    try {
      parsed = JSON.parse(raw_stdin || "{}");
    } catch (err) {
      parsed = {};
    }
    let out = viscount_subadmin_perm_guard.evaluatePayload(parsed);
    process.stdout.write(JSON.stringify(out));
    process.exit(0);
  } else {
    module.exports = { viscount_subadmin_perm_guard: viscount_subadmin_perm_guard };
  }
}
