//Import modules
let fs = require("fs");
let path = require("path");

//Initialise functions
{
  let DATAVIEW_ROOT = "f:/active projects/project 1436 - dataview";
  let ROOT_ALLOWED_FILES = new Set([
    ".gitignore",
    ".oxlintrc.json",
    "autobuild.bat",
    "autobuild.sh",
    "autodoc.bat",
    "autodoc.sh",
    "autorun.bat",
    "autorun.sh",
    "index.html",
    "jsdoc.json",
    "license",
    "main.js",
    "package-lock.json",
    "package.json",
    "settings.json",
    "svea_settings.json",
    "tsconfig.app.json",
    "tsconfig.json",
    "tsconfig.node.json",
    "vite.config.ts"
  ]);
  let SVEA_ROOT = "f:/active projects/project 1509 - svea";

  let root_clutter_guard = {
    /**
     * Evaluates a PreToolUse write_file payload and blocks root-directory clutter or common/stadester writes.
     * @alias root_clutter_guard.evaluatePayload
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
      if (tool_name !== "write_file")
        return { decision: "allow" };

      //Function body
      let raw_path = String(tool_args.Path || tool_args.path || "");
      if (!raw_path)
        return { decision: "allow" };

      let norm_path = path.resolve(raw_path).replace(/\\/g, "/").toLowerCase();
      let dir_name = path.posix.dirname(norm_path);
      let base_name = path.posix.basename(norm_path);

      if (norm_path.startsWith(`${SVEA_ROOT}/common/stadester/`) || norm_path === `${SVEA_ROOT}/common/stadester`) {
        return {
          decision: "deny",
          reason: "SC-27 violation: common/stadester/ is prohibited. Place Stadestér config files in histmap/2.data_cleaning/population_Stadester/config/."
        };
      }
      if (norm_path.startsWith(`${SVEA_ROOT}/common/atlas_subadmin/`) || norm_path === `${SVEA_ROOT}/common/atlas_subadmin` ||
          norm_path.startsWith(`${SVEA_ROOT}/common/subadmin_atlas/`) || norm_path === `${SVEA_ROOT}/common/subadmin_atlas`) {
        return {
          decision: "deny",
          reason: "SC-27 violation: common/atlas_subadmin/ and common/subadmin_Atlas/ are prohibited. Place Atlas subadmin config files in histmap/2.data_cleaning/subadmin_Atlas/config/."
        };
      }
      if (norm_path.startsWith(`${SVEA_ROOT}/temp_jobs/`) || norm_path === `${SVEA_ROOT}/temp_jobs`) {
        return {
          decision: "deny",
          reason: "SC-26 violation: /temp_jobs/ is prohibited. Place temporary job artefacts in /tests/<job_subdir>/ and clean up once complete."
        };
      }

      if ((dir_name === SVEA_ROOT || dir_name === DATAVIEW_ROOT) && !ROOT_ALLOWED_FILES.has(base_name)) {
        return {
          decision: "deny",
          reason: `SC-26 violation: Temporary or unapproved file "${base_name}" cannot be written to the project root. Use /tests/ and clean up when expired.`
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
    let verdict = root_clutter_guard.evaluatePayload(parsed_payload);
    process.stdout.write(JSON.stringify(verdict));
  } else {
    module.exports = root_clutter_guard;
  }
}
