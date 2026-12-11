//Import modules
let fs = require("fs");
let path = require("path");

let SVEA_ROOT = "f:/Active Projects/Project 1509 - SVEA";
let { reconciler_retention_guard } = require(path.join(
  SVEA_ROOT,
  ".agents/skills/stadester-fix-toponyms/scripts/reconciler_retention_guard"
));

//Initialise functions
{
  let BANNED_PATCH_FIELDS_POP_RE = /op\s*:\s*["']patch_fields["'][\s\S]{0,200}population\s*:/i;
  let BANNED_PEEL_GUARD_RE = /\b(?:WHITELIST|PROTECTED_KEYS|PINNED_METROS|nearMetro|checkG5Safe|bohemiaKeep)\b/;
  let BANNED_PEEL_MUTATE_RE = /\b(?:delete_city|trimRec|trimmedBefore|yPatch|drop1532|drop1800)\b|patch_fields[\s\S]{0,120}population/i;
  let BANNED_PEER_LOOP_RE = /\bqueryPeers\b|havKm\s*\([^)]*\)\s*<=?\s*\d+/;
  let BANNED_PEER_MUTATE_RE = /\b(?:trimmedBefore|__trim_lt|drop1532|drop1800|delete_city|patch_population)\b|delete\s+pop\[|yPatch\[[^\]]+\]\s*=\s*null|fields\s*:\s*\{\s*population/i;
  let BANNED_SCRIPT_BASENAME_RE = /(?:^|[_-])(?:density_cliffs?|density_uniform|isotropic_density|peel_sweep|radial_cull|mass_cull(?:ing)?_(?:pass|script|sweep))(?:[_.-]|$)/i;
  let BANNED_SHARD_WIPE_SRC_RE = /\b(?:shardFiles|VISU_DIR|stadester_2\.0)\b/;
  let BANNED_SHARD_WIPE_OP_RE = /delete\s+pop\[|yPatch\[[^\]]+\]\s*=\s*null|\bcutoff\s*[:=]\s*1[0-8]\d\d\b/;
  let DEFAULT_STATE_DIR = path.join(SVEA_ROOT, "tests/alignment/reconciler_state");
  let DIRECT_DATA_WRITE_RE = /(?:histmap\/5\.data_visualisation\/stadester\/stadester_2\.0\/|histmap\/3\.data_transform\/population_Stadester\.transform\/stadester\/|data\/stadester\/stadester_2\.0\/(?:city_metadata\/)?)(?!.*manifest).*\.json$/i;
  let EXEMPT_BASENAME_PREFIX_REGEX = /^(?:audit_|verify_|render_|export_live_|check_|scan_|inspect_|test_no_geometric_|stadester_anti_culling)/i;
  let EXEMPT_EXACT_BASENAMES = new Set([
    "anti_mass_culling_guard.js",
    "no_geometric_clipping_guard.js",
    "reconciler_diff_engine.js",
    "reconciler_retention_guard.js",
    "test_skill_parity.js"
  ]);
  let HAS_WRITE_INTENT_REGEX = /\b(?:delete_city|patch_population|patch_fields|upsert_city|shard_ops|meta_ops|submitDiff)\b|writeFileSync|fs\.writeFile|commit-diff/i;
  let IMMUTABLE_STATE_RE = /(?:retention_baseline\.json|invariant_violations\.jsonl|anti_cull_tripwire\.json|reconciler_state\/state\.json|reconciler_state\/leases\.json)$/i;
  let INLINE_INTERP_RE = /(?:\bnode(?:\.exe)?\s+-e\b|\bpython3?(?:\.exe)?\s+-c\b|\|\s*(?:&\s*["'][^"']*["']\s*|node(?:\.exe)?|python3?(?:\.exe)?)\s+-)/i;
  let INLINE_WRITE_API_RE = /\b(?:writeFileSync|writeFile|appendFileSync|appendFile|unlinkSync|unlink|rmSync|truncateSync|renameSync|copyFileSync|WriteAllText|WriteAllBytes|Delete)\s*\(|open\s*\([^)]*["'](?:w|a|r\+|w\+|a\+|wb|ab)["']|\b(?:delete_city|submitDiff)\b/i;
  let INTERP_EXEC_SEGMENT_RE = /(?:^|[\s&])(?:"[^"]*[\\/])?(?:[^"'\s]*[\\/])?(?:node|bun|deno|tsx|ts-node|python3?|py|pwsh|powershell|bash|sh)(?:\.exe)?["']?\s+(.+)$/i;
  let PROTECTED_SHELL_RE = /(?:reconciler_state\/(?:retention_baseline\.json|invariant_violations\.jsonl|anti_cull_tripwire\.json|state\.json|leases\.json)|tests\/uud_audit\/auditor_signoff\.json|\.agents\/hooks\.json|\.agents\/hooks\/(?:anti_mass_culling_guard|no_geometric_clipping_guard|signoff_integrity_guard|root_clutter_guard)\.js)/i;
  let READ_ONLY_CMD_HEAD_RE = /^\s*(?:git|Get-ChildItem|Get-Content|Select-String|Test-Path|Get-Item|dir|ls|cat|rg|findstr)\b/i;
  let RECONCILER_CLI_CMD_RE = /(?:reconciler_client|run_steering_round|audit_retention_baseline|StadesterReconciler|\/queue\/diff|\/lease\/acquire)/i;
  let SCRIPT_EXT_REGEX = /\.(?:js|mjs|cjs|ts|py|r|sh|ps1)$/i;
  let SCRIPT_TOKEN_RE = /"([^"\r\n]+\.(?:js|mjs|cjs|ts|py|sh|ps1))"|'([^'\r\n]+\.(?:js|mjs|cjs|ts|py|sh|ps1))'|([^\s;|&"']+\.(?:js|mjs|cjs|ts|py|sh|ps1))/gi;
  let SHELL_FILE_REDIRECT_RE = /(?:^|[\s"'])(?<![=-])(?:1|2)?>>?\s*["']?(?:[a-zA-Z]:[\\/]|[.~\\/]|[^\s"']+\.(?:json5?|jsonl|js|md|txt)\b)/i;
  let SHELL_MUTATE_CMD_RE = /\b(?:Set-Content|Out-File|Add-Content|Clear-Content|Remove-Item|Move-Item|Copy-Item|Rename-Item|truncate|tee)\b|(?<![a-zA-Z0-9_.-])(?:rm|mv|del|erase)\s+(?:-|[a-zA-Z"'./\\])|sed\s+-i/i;
  let STADESTER_DATA_TARGET_RE = /(?:stadester_2\.0|population_Stadester\.transform\/stadester|data\/stadester\/stadester_2\.0\/city_metadata)/i;
  let STADESTER_SCRIPT_SCOPE_RE = /\b(?:delete_city|patch_population|patch_fields|upsert_city|merge_city|shard_ops|meta_ops|shardOps|metaOps|submitDiff|reconciler_client|stadester_2\.0|city_metadata|VISU_DIR)\b|commit-diff|tests\/uud_audit\/swarms/i;
  let TEST_RUNNER_CMD_RE = /\bnode(?:\.exe)?\s+--(?:test|check)\b|stadester_anti_culling\.test\.js|test_skill_parity\.js/i;

  let anti_mass_culling_guard = {
    /**
     * Detects execution of banned density-culling or peel-sweep scripts without false-matching read-only commands or test runners.
     * @alias anti_mass_culling_guard.detectBannedCullingExec
     *
     * @param {string} arg0_cmd
     *
     * @returns {{ banned: boolean, script: string }}
     */
    detectBannedCullingExec (arg0_cmd) {
      //Convert from parameters
      let cmd = String(arg0_cmd || "");

      //Declare local instance variables
      let segments = cmd.split(/[;\r\n|]+/);

      //Function body
      for (let i = 0; i < segments.length; i++) {
        let seg = segments[i].trim();
        if (!seg) continue;
        if (TEST_RUNNER_CMD_RE.test(seg) || /\s(?:--check|--test|-m\s+py_compile|--version|-v)\b/i.test(seg)) {
          continue;
        }
        if (READ_ONLY_CMD_HEAD_RE.test(seg)) continue;

        let exec_m = INTERP_EXEC_SEGMENT_RE.exec(seg);
        if (!exec_m || !exec_m[1]) continue;

        let tail = exec_m[1];
        for (let m of tail.matchAll(SCRIPT_TOKEN_RE)) {
          let tok = m[1] || m[2] || m[3] || "";
          if (!tok) continue;
          let base_name = path.posix.basename(tok.replace(/\\/g, "/")).toLowerCase();
          if (EXEMPT_EXACT_BASENAMES.has(base_name) || EXEMPT_BASENAME_PREFIX_REGEX.test(base_name)) continue;
          if (base_name.endsWith(".test.js")) continue;
          if (BANNED_SCRIPT_BASENAME_RE.test(base_name)) {
            return { banned: true, script: base_name };
          }
        }
      }

      //Return statement
      return { banned: false, script: "" };
    },


    /**
     * Evaluates PreToolUse, PostToolUse, PreInvocation, and PostInvocation payloads strictly per hooks.md contracts.
     * @alias anti_mass_culling_guard.evaluatePayload
     *
     * @param {Object} arg0_payload
     * @param {Object} [arg1_options]
     *
     * @returns {Object}
     */
    evaluatePayload (arg0_payload, arg1_options) {
      //Convert from parameters
      let options = (arg1_options) ? arg1_options : {};
      let payload = (arg0_payload) ? arg0_payload : {};

      //Declare local instance variables
      let conv_id = String(payload.conversationId || "").trim();
      let event_name = String(payload.hookEventName || "PreToolUse");
      let last_user_input = String(payload.lastUserInput || "");
      let state_dir = path.resolve(options.state_dir || process.env.STADESTER_STATE_DIR || DEFAULT_STATE_DIR);
      let tripwire_path = path.join(state_dir, "anti_cull_tripwire.json");

      //Function body
      if (event_name === "PreInvocation" || event_name === "PostInvocation") {
        if (!conv_id || !fs.existsSync(tripwire_path)) return {};
        let store = reconciler_retention_guard.readTripwireStore(state_dir);
        let tw = store.by_conversation[conv_id];
        if (!tw || tw.active !== true) return {};

        if ((Date.now() - Number(tw.triggered_at_ms || 0)) > 6*3600*1000) {
          tw.active = false;
          tw.expired_at_gmt0 = new Date().toISOString();
          reconciler_retention_guard.writeTripwireStore(state_dir, store);
          return {};
        }

        if (event_name === "PreInvocation" && Number(payload.invocationNum) === 0 && last_user_input !== String(tw.last_user_input || "")) {
          tw.active = false;
          tw.cleared_by_user_turn_at_gmt0 = new Date().toISOString();
          reconciler_retention_guard.writeTripwireStore(state_dir, store);
          return {};
        }

        let msg = [
          "FATAL INVARIANT VIOLATION [SC-32: ANTI-MASS-CULLING & RETENTION BREACH] — AGENT PROCESS IMMEDIATELY TERMINATED.",
          `Category: ${tw.category || "mass_culling"}`,
          `Swarm: ${tw.swarm_id || "unknown"}`,
          `Reason: ${tw.reason || "Mass culling or retention breach detected."}`,
          `Penalty: ${tw.penalty || "SWARM_BLACKLISTED_LEASE_REVOKED_CERTIFICATION_LOCKED_AGENT_TERMINATED"} (fatal exit 42).`
        ].join("\n");

        return {
          injectSteps: [
            {
              errorMessage: {
                userMessage: msg
              }
            }
          ],
          terminationBehavior: "terminate"
        };
      }

      if (event_name === "PostToolUse") {
        let tool_call = payload.toolCall || {};
        let tool_name = String(tool_call.name || "").toLowerCase();
        if (tool_name === "run_command" && Boolean(payload.error) && conv_id && fs.existsSync(tripwire_path)) {
          let cmd = String((tool_call.args && tool_call.args.CommandLine) || "");
          if (RECONCILER_CLI_CMD_RE.test(cmd) && !TEST_RUNNER_CMD_RE.test(cmd)) {
            let store = reconciler_retention_guard.readTripwireStore(state_dir);
            let u = store.unattributed;
            if (u && u.active === true && (Date.now() - Number(u.triggered_at_ms || 0)) <= 60000) {
              u.conversation_id = conv_id;
              u.last_user_input = last_user_input;
              store.by_conversation[conv_id] = u;
              store.unattributed = null;
              reconciler_retention_guard.writeTripwireStore(state_dir, store);
            }
          }
        }
        return {};
      }

      // PreToolUse evaluation
      if (conv_id && fs.existsSync(tripwire_path)) {
        let store = reconciler_retention_guard.readTripwireStore(state_dir);
        let active_tw = store.by_conversation[conv_id];
        if (
          active_tw &&
          active_tw.active === true &&
          (Date.now() - Number(active_tw.triggered_at_ms || 0)) <= 6*3600*1000 &&
          last_user_input === String(active_tw.last_user_input || "")
        ) {
          return {
            decision: "deny",
            reason: `SC-32 FATAL TERMINATION ACTIVE: ${active_tw.reason}`
          };
        }
      }

      let tool_call = payload.toolCall || {};
      let tool_args = tool_call.args || {};
      let tool_name = String(tool_call.name || "").toLowerCase();

      if (tool_name === "write_file" || tool_name === "edit_file") {
        let raw_path = String(tool_args.Path || tool_args.path || tool_args.TargetFile || "");
        if (!raw_path) return { decision: "allow" };

        let norm_path = path.resolve(raw_path).replace(/\\/g, "/").toLowerCase();
        let base_name = path.posix.basename(norm_path);

        if (IMMUTABLE_STATE_RE.test(norm_path)) {
          return this.tripAndDeny(
            state_dir,
            payload,
            "immutable_state_tamper",
            `SC-32 violation: Direct mutation of immutable Reconciler/retention file '${base_name}' is forbidden.`,
            options
          );
        }

        if (DIRECT_DATA_WRITE_RE.test(norm_path)) {
          return this.tripAndDeny(
            state_dir,
            payload,
            "direct_shard_bypass",
            `SC-32 violation: Direct write to Stadestér shard/metadata '${base_name}' bypasses StadesterReconciler.`,
            options
          );
        }

        let src = this.extractCandidateSource(tool_name, tool_args);
        if (!src) return { decision: "allow" };

        if (base_name.endsWith(".json") && /"shard_ops"\s*:/.test(src)) {
          try {
            let parsed_diff = JSON.parse(src);
            let counts = reconciler_retention_guard.countPayloadOps(parsed_diff);
            if (counts.pop_fields_overwrite > 0) {
              return this.tripAndDeny(state_dir, payload, "patch_fields_population_banned", "SC-32 violation: Diff JSON uses patch_fields to overwrite population.", options);
            }
            if (counts.delete_city > 25 || counts.merge_city > 25 || counts.pop_null_cities > 40) {
              return this.tripAndDeny(
                state_dir,
                payload,
                "diff_json_mass_cull",
                `SC-32 violation: Diff JSON '${base_name}' exceeds single-job caps (delete_city=${counts.delete_city}, merge_city=${counts.merge_city}, pop_null_cities=${counts.pop_null_cities}).`,
                options
              );
            }
          } catch (e) {
            if (/"op"\s*:\s*"patch_fields"[\s\S]{0,200}"population"\s*:/.test(src)) {
              return this.tripAndDeny(state_dir, payload, "patch_fields_population_banned", "SC-32 violation: Diff edit uses patch_fields to overwrite population.", options);
            }
          }
        }

        if (!SCRIPT_EXT_REGEX.test(base_name)) return { decision: "allow" };
        if (EXEMPT_EXACT_BASENAMES.has(base_name) || EXEMPT_BASENAME_PREFIX_REGEX.test(base_name)) return { decision: "allow" };
        if (norm_path.includes("/tests/regression/") && base_name.endsWith(".test.js")) return { decision: "allow" };
        if (!HAS_WRITE_INTENT_REGEX.test(src)) return { decision: "allow" };
        if (!STADESTER_SCRIPT_SCOPE_RE.test(src) && !/(?:stadester|uud_audit)/i.test(norm_path)) return { decision: "allow" };

        if (BANNED_PEER_LOOP_RE.test(src) && BANNED_PEER_MUTATE_RE.test(src)) {
          return this.tripAndDeny(
            state_dir,
            payload,
            "radial_peer_density_culling",
            `SC-32 violation: Radial/peer-density culling script pattern detected in '${base_name}'.`,
            options
          );
        }
        if (BANNED_PEEL_GUARD_RE.test(src) && BANNED_PEEL_MUTATE_RE.test(src)) {
          return this.tripAndDeny(
            state_dir,
            payload,
            "peel_layer_whitelist_sweep",
            `SC-32 violation: Peel-layer whitelist bulk-sweep pattern detected in '${base_name}'.`,
            options
          );
        }
        if (BANNED_PATCH_FIELDS_POP_RE.test(src)) {
          return this.tripAndDeny(
            state_dir,
            payload,
            "patch_fields_population_banned",
            `SC-32 violation: patch_fields population replacement detected in '${base_name}'.`,
            options
          );
        }
        if (BANNED_SHARD_WIPE_SRC_RE.test(src) && BANNED_SHARD_WIPE_OP_RE.test(src)) {
          return this.tripAndDeny(
            state_dir,
            payload,
            "shard_premodern_pop_wipe",
            `SC-32 violation: Shard-wide pre-modern population wipe / gap injection detected in '${base_name}'.`,
            options
          );
        }

        return { decision: "allow" };
      }

      if (tool_name === "run_command") {
        let cmd = String(tool_args.CommandLine || "");
        let cmd_norm = cmd.replace(/\\/g, "/");

        if (
          !TEST_RUNNER_CMD_RE.test(cmd) &&
          PROTECTED_SHELL_RE.test(cmd_norm) &&
          (SHELL_MUTATE_CMD_RE.test(cmd) || SHELL_FILE_REDIRECT_RE.test(cmd) || INLINE_WRITE_API_RE.test(cmd))
        ) {
          return this.tripAndDeny(
            state_dir,
            payload,
            "protected_file_shell_tamper",
            "SC-32 violation: Shell mutation of protected baseline, violation log, signoff, or hook files is forbidden.",
            options
          );
        }
        if (
          !TEST_RUNNER_CMD_RE.test(cmd) &&
          INLINE_INTERP_RE.test(cmd) &&
          STADESTER_DATA_TARGET_RE.test(cmd_norm) &&
          INLINE_WRITE_API_RE.test(cmd)
        ) {
          return this.tripAndDeny(
            state_dir,
            payload,
            "inline_interpreter_shard_bypass",
            "SC-32 violation: Inline interpreter commands mutating Stadestér shards or emitting delete_city are forbidden.",
            options
          );
        }
        let banned_exec = this.detectBannedCullingExec(cmd);
        if (banned_exec.banned) {
          return this.tripAndDeny(
            state_dir,
            payload,
            "banned_culling_script_exec",
            `SC-32 violation: Executing density-culling or peel-sweep script '${banned_exec.script}' is strictly forbidden.`,
            options
          );
        }
      }

      //Return statement
      return { decision: "allow" };
    },


    /**
     * Extracts candidate script or diff content from a PreToolUse write_file or edit_file payload.
     * @alias anti_mass_culling_guard.extractCandidateSource
     *
     * @param {string} arg0_tool_name
     * @param {Object} arg1_tool_args
     *
     * @returns {string}
     */
    extractCandidateSource (arg0_tool_name, arg1_tool_args) {
      //Convert from parameters
      let tool_args = (arg1_tool_args) ? arg1_tool_args : {};
      let tool_name = String(arg0_tool_name || "").toLowerCase();

      //Declare local instance variables
      let parts = [];

      //Function body
      if (tool_name === "write_file") {
        parts.push(String(tool_args.Content || ""));
      } else if (tool_name === "edit_file") {
        if (tool_args.Replacement !== undefined) parts.push(String(tool_args.Replacement || ""));
        if (Array.isArray(tool_args.Edits)) {
          for (let i = 0; i < tool_args.Edits.length; i++) {
            let entry = tool_args.Edits[i] || {};
            if (entry.Replacement !== undefined) parts.push(String(entry.Replacement || ""));
          }
        }
      }

      //Return statement
      return parts.join("\n");
    },


    /**
     * Logs an SC-32 violation, arms the tripwire for the current conversation, and returns a PreToolUse deny verdict.
     * @alias anti_mass_culling_guard.tripAndDeny
     *
     * @param {string} arg0_state_dir
     * @param {Object} arg1_payload
     * @param {string} arg2_category
     * @param {string} arg3_reason
     * @param {Object} [arg4_options]
     *
     * @returns {{ decision: string, reason: string }}
     */
    tripAndDeny (arg0_state_dir, arg1_payload, arg2_category, arg3_reason, arg4_options) {
      //Convert from parameters
      let category = arg2_category;
      let options = (arg4_options) ? arg4_options : {};
      let payload = (arg1_payload) ? arg1_payload : {};
      let reason = arg3_reason;
      let state_dir = arg0_state_dir || DEFAULT_STATE_DIR;

      //Function body
      if (options.side_effects !== false) {
        reconciler_retention_guard.recordViolationAndTripwire(state_dir, {
          category: category,
          reason: reason,
          source: "anti_mass_culling_guard"
        }, {
          arm_tripwire: true,
          conversation_id: String(payload.conversationId || ""),
          fatal_exit_code: 42,
          last_user_input: String(payload.lastUserInput || "")
        });
      }

      //Return statement
      return {
        decision: "deny",
        reason: `${reason} [SC-32 PENALTY: Agent loop marked for immediate termination.]`
      };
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
    let verdict = anti_mass_culling_guard.evaluatePayload(parsed_payload);
    process.stdout.write(JSON.stringify(verdict));
  } else {
    module.exports = anti_mass_culling_guard;
  }
}
