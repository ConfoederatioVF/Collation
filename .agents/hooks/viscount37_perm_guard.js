//Import modules
let fs = require("fs");
let path = require("path");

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
  let AUDITOR_TAG = "[VISCOUNT37_AUDITOR_EXEC]";
  let AUDIT_LOG_PATH = "f:/Active Projects/Project 1509 - SVEA/tests/toponymy_batches/viscount37_10k/_perm_guard_audit.jsonl";
  let PARENT_CONVERSATION_ID = "283d1e77-db44-4128-9811-5d81bee74d4f";
  let WORKER_ALLOWED_TOOLS = new Set([
    "edit_file",
    "exit_plan_mode",
    "finish",
    "read_file",
    "search_web",
    "update_focus",
    "write_file"
  ]);
  let WORKER_TAG = "[VISCOUNT37_WORKER_NO_EXEC]";
  let WORKER_WRITE_ROOT = "f:/active projects/project 1509 - svea/tests/toponymy_batches/viscount37_10k/";

  let viscount37_perm_guard = {
    /**
     * Detects whether a PreToolUse payload belongs to a VISCOUNT3.7 worker or auditor agent.
     * @alias viscount37_perm_guard.detectRole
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
      if (last_input.includes(WORKER_TAG)) return "worker";
      if (last_input.includes(AUDITOR_TAG)) return "auditor";

      if (transcript_path && fs.existsSync(transcript_path)) {
        try {
          let fd = fs.openSync(transcript_path, "r");
          let buf = Buffer.alloc(16384);
          let bytes_read = fs.readSync(fd, buf, 0, 16384, 0);
          fs.closeSync(fd);
          let head = buf.toString("utf8", 0, bytes_read);
          if (head.includes(WORKER_TAG)) return "worker";
          if (head.includes(AUDITOR_TAG)) return "auditor";
        } catch (e) {
          return "none";
        }
      }

      //Return statement
      return "none";
    },

    /**
     * Evaluates a PreToolUse hook payload and returns the `{ decision, reason? }` object.
     * @alias viscount37_perm_guard.evaluatePayload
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
      let tool_call = payload.toolCall || {};
      let tool_args = tool_call.args || {};
      let tool_name = String(tool_call.name || "").toLowerCase();

      //Guard clauses
      if (conv_id === PARENT_CONVERSATION_ID)
        return { decision: "allow" };

      //Function body
      let role = this.detectRole(payload);
      let result = { decision: "allow" };

      if (role === "worker") {
        if (!WORKER_ALLOWED_TOOLS.has(tool_name)) {
          result = {
            decision: "deny",
            reason: "VISCOUNT3.7 permission boundary: worker swarm agents only have read_file, write_file, edit_file, and search_web permissions. Script/command execution is strictly reserved for the auditor agent."
          };
        } else if (tool_name === "write_file" || tool_name === "edit_file") {
          let raw_path = String(tool_args.Path || tool_args.path || "");
          let norm_path = path.resolve(raw_path).replace(/\\/g, "/").toLowerCase();
          if (!norm_path.startsWith(WORKER_WRITE_ROOT)) {
            result = {
              decision: "deny",
              reason: "VISCOUNT3.7 worker write scope restricted to tests/toponymy_batches/viscount37_10k/."
            };
          }
        }
      } else if (role === "auditor") {
        if (!AUDITOR_ALLOWED_TOOLS.has(tool_name)) {
          result = {
            decision: "deny",
            reason: "VISCOUNT3.7 permission boundary: auditor agent has read/search/script-execution permissions only; file writes must be delegated back to the worker agent."
          };
        }
      }

      if (role === "worker" || role === "auditor") {
        try {
          let log_dir = path.dirname(AUDIT_LOG_PATH);
          if (!fs.existsSync(log_dir)) fs.mkdirSync(log_dir, { recursive: true });
          fs.appendFileSync(AUDIT_LOG_PATH, JSON.stringify({ ts: new Date().toISOString(), role: role, tool: tool_name, decision: result.decision }) + "\n");
        } catch (e) {
          //Never fail hook evaluation on log write error
        }
      }

      //Return statement
      return result;
    }
  };

  if (require.main === module) {
    let raw_stdin = fs.readFileSync(0, "utf8");
    let parsed = {};
    try {
      parsed = JSON.parse(raw_stdin || "{}");
    } catch (e) {
      parsed = {};
    }
    let decision_obj = viscount37_perm_guard.evaluatePayload(parsed);
    process.stdout.write(JSON.stringify(decision_obj));
    process.exit(0);
  } else {
    module.exports = { viscount37_perm_guard: viscount37_perm_guard };
  }
}
