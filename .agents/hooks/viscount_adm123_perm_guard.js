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
    "send_message",
    "update_focus",
    "update_steps"
  ]);
  let AUDITOR_TAG = "[VISCOUNT_ADM123_AUDITOR]";
  let HOOKS_DIR = path.resolve(__dirname, "../../tests/adm123_stop_hooks");
  let WORKER_TAG = "[VISCOUNT_ADM123_WORKER]";

  let viscount_adm123_perm_guard = {
    /**
     * Detects whether a PreToolUse payload belongs to an ADM123 worker or read-only auditor.
     * @alias viscount_adm123_perm_guard.detectRole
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
          let files = fs.readdirSync(HOOKS_DIR).filter(function (arg0_f) {
            return arg0_f.endsWith(".lock.json") && arg0_f !== "MASTER_ADM123.lock.json";
          });
          for (let i = 0; i < files.length; i++) {
            let lock = null;
            try {
              lock = JSON.parse(fs.readFileSync(path.join(HOOKS_DIR, files[i]), "utf8"));
            } catch (err) {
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
     * Enforces read-only boundaries for auditors and protects lock/signoff/hook files from workers.
     * @alias viscount_adm123_perm_guard.evaluatePayload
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
            reason: "Viscount ADM123 auditor is strictly read-only (no write_file/edit_file). Reject defects back to worker via --reject-region and send_message."
          };
        }
        if (tool_name === "run_command") {
          let cmd = String(tool_args.CommandLine || "");
          let is_allowed_cmd = /E_audit_and_spotcheck\.py|G_audit_adm_comprehensiveness\.py|audit_areal_masks\.js|viscount_adm123_controller\.js\s+--(?:record-visual-audit|approve-region|reject-region|status)|^(?:\s*(?:Get-ChildItem|dir|ls)\b)/i.test(cmd);
          let has_shell_write = />\s*[^&|]|Set-Content|Out-File|Add-Content|Remove-Item|Move-Item|Copy-Item|\b(?:rm|mv|cp)\b|python\s+-c|node\s+-e/i.test(cmd);
          if (!is_allowed_cmd || has_shell_write) {
            return {
              decision: "deny",
              reason: "Viscount ADM123 auditor run_command is restricted to read-only audits and viscount_adm123_controller.js --record-visual-audit/--approve-region/--reject-region/--status."
            };
          }
        }
      } else if (role === "worker") {
        if (tool_name === "write_file" || tool_name === "edit_file") {
          let raw_path = String(tool_args.Path || tool_args.path || tool_args.TargetFile || "");
          let norm = path.resolve(raw_path).replace(/\\/g, "/").toLowerCase();
          if (
            norm.includes("adm123_stop_hooks/") ||
            norm.includes("adm123_audit_signoff.json") ||
            norm.includes(".agents/hooks/") ||
            norm.endsWith("/.agents/hooks.json")
          ) {
            return {
              decision: "deny",
              reason: "Worker cannot modify adm123_stop_hooks, adm123_audit_signoff.json, or .agents/hooks files."
            };
          }
        }
        if (tool_name === "run_command") {
          let cmd = String(tool_args.CommandLine || "");
          if (/viscount_adm123_controller\.js.*--(?:record-visual-audit|approve-region|reject-region|orchestrator-approve|bind-auditor|init-master|init-region|set-waiting|record-baseline-audit|record-global-compile|record-final-audit|lift-master-hook)/i.test(cmd)) {
            return {
              decision: "deny",
              reason: "Worker cannot invoke auditor or master flags on viscount_adm123_controller.js; use --record-layer-qa and --submit-region only."
            };
          }
          if (/adm123_audit_signoff\.json|MASTER_ADM123\.lock\.json|adm123_stop_hooks/i.test(cmd)) {
            return {
              decision: "deny",
              reason: "Worker cannot mutate signoff or stop-hook lock files via shell."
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
    let out = viscount_adm123_perm_guard.evaluatePayload(parsed);
    process.stdout.write(JSON.stringify(out));
    process.exit(0);
  } else {
    module.exports = { viscount_adm123_perm_guard: viscount_adm123_perm_guard };
  }
}
