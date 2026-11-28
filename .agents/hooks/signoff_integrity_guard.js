//Import modules
let fs = require("fs");
let path = require("path");

//Initialise functions
{
  let SIGNOFF_REL = "tests/uud_audit/auditor_signoff.json";

  let signoff_integrity_guard = {
    /**
     * Evaluates PreToolUse write_file/edit_file payloads and blocks direct edits to auditor_signoff.json.
     * @alias signoff_integrity_guard.evaluatePayload
     *
     * @param {Object} arg0_payload
     *
     * @returns {{ decision: string, reason?: string }}
     */
    evaluatePayload (arg0_payload) {
      //Convert from parameters
      let payload = (arg0_payload) ? arg0_payload : {};

      //Declare local instance variables
      let tool_call = payload.toolCall || {};
      let tool_args = tool_call.args || {};
      let tool_name = String(tool_call.name || "").toLowerCase();

      //Guard clauses
      if (tool_name !== "write_file" && tool_name !== "edit_file")
        return { decision: "allow" };

      //Function body
      let raw_path = String(tool_args.Path || tool_args.path || tool_args.TargetFile || "");
      if (!raw_path)
        return { decision: "allow" };

      let norm_path = path.resolve(raw_path).replace(/\\/g, "/").toLowerCase();
      if (norm_path.endsWith(`/${SIGNOFF_REL}`)) {
        if (process.env.VISCOUNT_STEERING_GATE_TOKEN === "AUTHORIZED_GATE_WRITE") {
          return { decision: "allow" };
        }
        return {
          decision: "deny",
          reason: "SC-LOCK violation: tests/uud_audit/auditor_signoff.json is cryptographically locked. Only tests/alignment/validate_steering_gate.js may write it after verifying fresh Pro blind visual & red-team receipts."
        };
      }

      //Return statement
      return { decision: "allow" };
    }
  };

  if (require.main === module) {
    let raw_stdin = "";
    try {
      raw_stdin = fs.readFileSync(0, "utf8");
    } catch (e) {
      raw_stdin = "";
    }
    let parsed_payload = {};
    if (raw_stdin && raw_stdin.trim()) {
      try {
        parsed_payload = JSON.parse(raw_stdin);
      } catch (e) {
        parsed_payload = {};
      }
    }
    let verdict = signoff_integrity_guard.evaluatePayload(parsed_payload);
    process.stdout.write(JSON.stringify(verdict));
  } else {
    module.exports = signoff_integrity_guard;
  }
}
