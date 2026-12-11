//Import modules
let fs = require("fs");
let path = require("path");

//Initialise functions
{
  let BANNED_BBOX_HELPERS_REGEX = /\b(?:inBbox|in_bbox|bbox_clip|clip_bbox|filter_by_bbox|bboxFilter)\b|shapely\.geometry\.box\s*\(/i;
  let BANNED_CIRCLE_HELPERS_REGEX = /\b(?:circle_clip|clip_circle|radial_clip|radial_cull|annular_cull|annular_clip|cull_radius|clip_radius|ring_cull)\b/i;
  let BANNED_LAT_RANGE_REGEX = /\blat\s*>=?\s*-?\d+(?:\.\d+)?\s*(?:&&|and)\s*lat\s*<=?\s*-?\d+(?:\.\d+)?/i;
  let BANNED_LON_RANGE_REGEX = /\b(?:lon|lng)\s*>=?\s*-?\d+(?:\.\d+)?\s*(?:&&|and)\s*(?:lon|lng)\s*<=?\s*-?\d+(?:\.\d+)?/i;
  let BANNED_VORONOI_GRID_REGEX = /\b(?:voronoi_diagram|scipy\.spatial\.Voronoi|d3\.Delaunay|d3\.voronoi|Thiessen|voronoiClip|clip_voronoi|voronoi_partition|hex_grid_clip|square_grid_clip|regular_grid_clip)\b|\bVoronoi\s*\(/i;
  let CULL_CLIP_VERBS_REGEX = /\b(?:delete_city|cull|prune|decimate|thin|clip|ring|annul|circle|radial|trimmedBefore|__trim_lt|drop1532|drop1800|queryPeers|density_cap|density_cliff)\b/i;
  let DIST_METRIC_REGEX = /\b(?:haversine|hav_km|havKm|dist_km|distKm|greatCircle|geodesic|Math\.hypot)\b/i;
  let EXEMPT_BASENAME_PREFIX_REGEX = /^(?:audit_|verify_|render_|export_live_|check_|scan_|inspect_|test_no_geometric_|stadester_anti_culling)/i;
  let EXEMPT_CV_KRIGING_REGEX = /(?:^|\/)(?:harbinger_|ViscountMaternKriging)/i;
  let EXEMPT_EXACT_BASENAMES = new Set([
    "anti_mass_culling_guard.js",
    "no_geometric_clipping_guard.js",
    "reconciler_diff_engine.js",
    "reconciler_retention_guard.js",
    "test_skill_parity.js"
  ]);
  let HAS_WRITE_INTENT_REGEX = /\b(?:delete_city|patch_population|patch_fields|upsert_city|shard_ops|meta_ops|submitDiff)\b|writeFileSync|fs\.writeFile|\.to_file\s*\(|rasterio\.open\s*\([^)]*["']w|cv2\.imwrite|commit-diff/i;
  let PEER_DENSITY_CULL_REGEX = /(?:queryPeers\s*\(|havKm\s*\([^)]*\)\s*<=?\s*\d+)[\s\S]{0,6000}?(?:trimmedBefore|__trim_lt|delete_city|patch_population|delete\s+pop\[|yPatch\[[^\]]+\]\s*=\s*null)/i;
  let RADIUS_CUTOFF_REGEX = /(?:<=?|>=?)\s*(?:\d+(?:\.\d+)?|[a-zA-Z_]*(?:radius|max_km|min_km|cutoff|ring)[a-zA-Z_]*)/i;
  let SCRIPT_EXT_REGEX = /\.(?:js|mjs|cjs|ts|py|r|sh|ps1)$/i;

  let no_geometric_clipping_guard = {
    /**
     * Collects candidate script text from a PreToolUse write_file or edit_file payload.
     * @alias no_geometric_clipping_guard.extractCandidateSource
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
     * Evaluates a PreToolUse payload and blocks regular geometric clipping or spatial heuristic writes.
     * @alias no_geometric_clipping_guard.evaluatePayload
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

      let raw_path = String(tool_args.Path || tool_args.path || tool_args.TargetFile || "");
      if (!raw_path)
        return { decision: "allow" };

      let norm_path = path.resolve(raw_path).replace(/\\/g, "/").toLowerCase();
      let base_name = path.posix.basename(norm_path);

      if (!SCRIPT_EXT_REGEX.test(base_name))
        return { decision: "allow" };
      if (EXEMPT_EXACT_BASENAMES.has(base_name) || EXEMPT_BASENAME_PREFIX_REGEX.test(base_name))
        return { decision: "allow" };
      if (norm_path.includes("/tests/regression/") && base_name.endsWith(".test.js"))
        return { decision: "allow" };
      if (EXEMPT_CV_KRIGING_REGEX.test(norm_path))
        return { decision: "allow" };

      //Function body
      let src = this.extractCandidateSource(tool_name, tool_args);
      if (!src || !HAS_WRITE_INTENT_REGEX.test(src))
        return { decision: "allow" };

      let violation_category = "";

      if ((BANNED_LAT_RANGE_REGEX.test(src) && BANNED_LON_RANGE_REGEX.test(src)) || BANNED_BBOX_HELPERS_REGEX.test(src)) {
        violation_category = "rectangular_bbox_clipping";
      } else if (BANNED_VORONOI_GRID_REGEX.test(src)) {
        violation_category = "voronoi_or_regular_grid_clipping";
      } else if (
        BANNED_CIRCLE_HELPERS_REGEX.test(src) ||
        PEER_DENSITY_CULL_REGEX.test(src) ||
        (DIST_METRIC_REGEX.test(src) && RADIUS_CUTOFF_REGEX.test(src) && CULL_CLIP_VERBS_REGEX.test(src))
      ) {
        violation_category = "circular_or_radial_clipping";
      }

      //Return statement
      if (violation_category) {
        return {
          decision: "deny",
          reason: `SC-31 / NO-GEOMETRIC-CLIPPING violation (${violation_category}): Regular geometric shapes and synthetic spatial heuristics (bboxes, rectangles, circles, radial rings, Voronoi/Thiessen, regular lattices) are strictly forbidden for clipping, culling, or automated write tasks. Use contemporaneous historical/administrative polygons, canonical coastlines, or primary gazetteer/city_metadata attestations instead.`
        };
      }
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
    let verdict = no_geometric_clipping_guard.evaluatePayload(parsed_payload);
    process.stdout.write(JSON.stringify(verdict));
  } else {
    module.exports = no_geometric_clipping_guard;
  }
}
