//Import modules
let fs = require("node:fs");
let path = require("node:path");

//Initialise functions
{
  let HOOKS_DIR = path.resolve(__dirname, "../../tests/subadmin_stop_hooks");
  let AUDITOR_ALLOWED_TOOLS = new Set([
    "exit_plan_mode",
    "finish",
    "read_file",
    "run_command",
    "search_web",
    "send_message",
    "update_focus",
    "update_steps"
  ]);
  let AUDITOR_TAG = "[VISCOUNT_SUBADMIN_AUDITOR]";
  let WORKER_TAG = "[VISCOUNT_SUBADMIN_WORKER]";

  let viscount_subadmin_perm_guard = {
    /**
     * Detects whether a PreToolUse payload belongs to a Viscount subadmin worker or read-only auditor via prompt tags or active lock-file `conversationId` bindings.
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
      let conv_id = String(payload.conversationId || "").trim();
      let last_input = String(payload.lastUserInput || "");
      let transcript_path = String(payload.transcriptPath || "");

      //Function body
      if (last_input.includes(AUDITOR_TAG)) return "auditor";
      if (last_input.includes(WORKER_TAG)) return "worker";

      if (conv_id && fs.existsSync(HOOKS_DIR)) {
        try {
          let files = fs.readdirSync(HOOKS_DIR).filter(function (arg0_f) { return arg0_f.endsWith(".lock.json") && arg0_f !== "MASTER_ORCHESTRATOR.lock.json"; });
          for (let i = 0; i < files.length; i++) {
            let lock = null;
            try {
              lock = JSON.parse(fs.readFileSync(path.join(HOOKS_DIR, files[i]), "utf8"));
            } catch (e) {
              continue;
            }
            if (!lock) continue;
            if (lock.auditor_id === conv_id && conv_id !== "PENDING_AUDITOR") return "auditor";
            if (lock.worker_id === conv_id) return "worker";
          }
        } catch (err) {}
      }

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
          let is_allowed_cmd = /audit_areal_masks\.js|inspect_subadmin_summary\.js|verify_georef_env\.py|viscount_subadmin_controller\.js\s+--(?:approve|reject|record-plate-audit)|^(?:\s*(?:Get-ChildItem|dir|ls)\b)/i.test(cmd);
          let has_shell_write = />\s*[^&|]|Set-Content|Out-File|Add-Content|Remove-Item|Move-Item|Copy-Item|\b(?:rm|mv|cp)\b|python\s+-c|node\s+-e/i.test(cmd);
          if (!is_allowed_cmd || has_shell_write) {
            return {
              decision: "deny",
              reason: "Viscount subadmin auditor run_command is restricted to read-only directory listings, verify_georef_env.py, audit_areal_masks.js, inspect_subadmin_summary.js, and viscount_subadmin_controller.js --approve/--reject/--record-plate-audit."
            };
          }
        }
      } else if (role === "worker") {
        if (tool_name === "write_file" || tool_name === "edit_file") {
          let raw_path = String(tool_args.Path || tool_args.path || "");
          let norm = path.resolve(raw_path).replace(/\\/g, "/").toLowerCase();
          if (norm.includes("subadmin_stop_hooks/") || norm.includes("subadmin_audit_signoff.json") || norm.includes("georef_runtime.json5")) {
            return {
              decision: "deny",
              reason: "Worker cannot modify subadmin_stop_hooks locks, auditor signoff files, or georef_runtime.json5."
            };
          }
        }
        if (tool_name === "run_command") {
          let cmd = String(tool_args.CommandLine || "");
          if (/viscount_subadmin_controller\.js.*--(?:approve|reject|orchestrator-approve|record-plate-audit|record-env-verified|record-harbinger-smoke|reset-all-for-reaudit|bind-auditor|init-master|init-region|invalidate-region|set-stop-order|set-waiting|lift-master-hook|record-final-audit|record-nwm-verify)/i.test(cmd)) {
            return {
              decision: "deny",
              reason: "Worker cannot call privileged auditor/orchestrator flags on viscount_subadmin_controller.js; coordinate per-plate passes with peer auditor via send_message and use --submit-for-audit only."
            };
          }
          if (/subadmin_audit_signoff\.json|MASTER_ORCHESTRATOR\.lock\.json|georef_runtime\.json5/i.test(cmd)) {
            return {
              decision: "deny",
              reason: "Worker cannot mutate signoff, georef_runtime.json5, or master lock files via shell."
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
