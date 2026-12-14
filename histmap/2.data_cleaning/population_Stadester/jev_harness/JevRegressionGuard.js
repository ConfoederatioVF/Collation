//Initialise libraries
{
  let fs = require("fs");
  let path = require("path");

  if (!global.StadesterSourceMap) {
    try {
      require(path.resolve(__dirname, "../StadesterSourceMap.js"));
    } catch (e) {}
  }

  /**
   * Enforces hard behavioural regression invariants across Stadestér Step 3 & Jev mutations:
   * 1. Cumulative settlement deletions/merges MUST NOT exceed 1% of the baseline N_start count.
   * 2. All settlement `.source` fields MUST resolve to valid, country-scoped MLA-9 citations;
   *    merging erroneous, non-MLA, or cross-country citations triggers an immediate regression failure.
   *
   * @class JevRegressionGuard
   */
  global.JevRegressionGuard = class {
    /**
     * Initialises the regression guard against baseline city count and log directory.
     * @alias JevRegressionGuard.constructor
     *
     * @param {Object} [arg0_options]
     *  @param {number} [arg0_options.baseline_count]
     *  @param {string} [arg0_options.log_path]
     *  @param {number} [arg0_options.max_deletion_ratio=0.01]
     */
    constructor (arg0_options) {
      //Convert from parameters
      let options = (arg0_options) ? arg0_options : {};

      //Declare local instance variables
      this.baseline_count = Number(options.baseline_count || 0);
      this.cumulative_deleted = Number(options.cumulative_deleted || 0);
      this.log_path = options.log_path ? path.resolve(options.log_path) :
        path.resolve("tests/jev_harness/behavioural_regression_log.jsonl");
      this.max_deletion_ratio = Number(options.max_deletion_ratio !== undefined ? options.max_deletion_ratio : 0.01);
    }


    /**
     * Checks whether a single citation string conforms to MLA-9 Markdown rules and belongs to `arg1_country`.
     * @alias JevRegressionGuard.isValidMlaCitationForCountry
     *
     * @param {string} arg0_citation
     * @param {string} arg1_country
     *
     * @returns {{ ok: boolean, reason: string }}
     */
    static isValidMlaCitationForCountry (arg0_citation, arg1_country) {
      //Convert from parameters
      let cit = String(arg0_citation || "").trim();
      let country = String(arg1_country || "").trim();

      //Guard clauses
      if (!cit) return { ok: false, reason: "empty_citation" };
      if (/chapter\s+gazetteer\s+source:/i.test(cit))
        return { ok: false, reason: "unstripped_chapter_prefix" };
      if (global.StadesterSourceMap) {
        if (global.StadesterSourceMap.isMalformedOrProseCitation(cit))
          return { ok: false, reason: "malformed_or_prose_fragment" };
        if (country && !global.StadesterSourceMap.isCitationAllowedForCountry(cit, country))
          return { ok: false, reason: `cross_country_citation_mismatch (${country})` };
      }

      //Guard against parenthetical agency suffixes where \)\b fails in upstream regexes
      if (country) {
        let low_ctry = country.toLowerCase();
        if (/\bStatistisches Bundesamt\b|\bDestatis\b/i.test(cit) &&
            !["germany", "poland", "russia", "lithuania", "czechia", "czech republic", "austria", "france"].includes(low_ctry))
          return { ok: false, reason: `cross_country_citation_mismatch (${country})` };
      }

      //Require structural MLA markers: italicised title (`*...*`), quoted title, single-quoted archival work, or URL/year
      let has_title_or_link = /(\*[^*]{3,}\*|\[[^\]]+\]\(https?:\/\/|https?:\/\/|"[^"]{4,}"|\b(?:1[5-9]\d{2}|20[0-2]\d)\b)/.test(cit) ||
        (/'[^']{4,}'/.test(cit) && /\b(?:Archivo|Archive|Biblioth|Fond|Contaduria|MISCELANEA)\b/i.test(cit));
      if (!has_title_or_link)
        return { ok: false, reason: "missing_mla_title_or_link" };

      //Return statement
      return { ok: true, reason: "ok" };
    }


    /**
     * Filters and validates citations when merging `arg1_source_city` into `arg0_target_city`,
     * preventing erroneous or cross-country citations from contaminating the target settlement.
     * @alias JevRegressionGuard.filterSafeCitationsForMerge
     *
     * @param {Object} arg0_target_city
     * @param {Object} arg1_source_city
     * @param {Object} arg2_sources_dict
     *
     * @returns {{ citations: Array<string>, rejected: Array<Object> }}
     */
    static filterSafeCitationsForMerge (arg0_target_city, arg1_source_city, arg2_sources_dict) {
      //Convert from parameters
      let target = arg0_target_city || {};
      let source = arg1_source_city || {};
      let sources_dict = arg2_sources_dict || {};

      //Declare local instance variables
      let kept = [];
      let rejected = [];
      let seen = new Set();
      let target_country = String(target.country || "").trim();

      let collectFrom = function (arg0_city, arg1_is_source) {
        let raw_str = String(arg0_city.source || "").trim();
        if (!raw_str) return;
        let parts = global.StadesterSourceMap ?
          global.StadesterSourceMap.splitTopLevelSemicolons(raw_str) : raw_str.split(";");

        for (let i = 0; i < parts.length; i++) {
          let tok = parts[i].trim();
          if (!tok) continue;
          let resolved = (/^\d+$/.test(tok) && sources_dict[tok]) ? String(sources_dict[tok]) : tok;
          if (/^\d+$/.test(resolved)) {
            rejected.push({ from_source: arg1_is_source, token: tok, reason: "unresolved_numeric_source_id" });
            continue;
          }
          let chk = JevRegressionGuard.isValidMlaCitationForCountry(resolved, target_country);
          if (!chk.ok) {
            rejected.push({ from_source: arg1_is_source, citation: resolved.slice(0, 140), reason: chk.reason });
            continue;
          }
          if (!seen.has(resolved)) {
            seen.add(resolved);
            kept.push(resolved);
          }
        }
      };

      //Function body
      collectFrom(target, false);
      collectFrom(source, true);

      //Return statement
      return { citations: kept, rejected: rejected };
    }


    /**
     * Logs a fatal behavioural regression failure (`BEHAVIOURAL_REGRESSION_FAILURE`) cleanly to JSONL.
     * @alias JevRegressionGuard.logRegressionFailure
     *
     * @param {string} arg0_code
     * @param {string} arg1_detail
     * @param {Object} [arg2_meta]
     *
     * @returns {Object}
     */
    logRegressionFailure (arg0_code, arg1_detail, arg2_meta) {
      //Convert from parameters
      let code = String(arg0_code || "UNKNOWN_REGRESSION");
      let detail = String(arg1_detail || "");
      let meta = (arg2_meta) ? arg2_meta : {};

      //Declare local instance variables
      let dir = path.dirname(this.log_path);
      let entry = {
        code: code,
        detail: detail,
        meta: meta,
        timestamp_gmt0: new Date().toISOString()
      };

      //Function body
      if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
      fs.appendFileSync(this.log_path, JSON.stringify(entry) + "\n", "utf8");
      console.error(`[BEHAVIOURAL_REGRESSION_FAILURE] ${code}: ${detail}`);

      //Return statement
      return entry;
    }


    /**
     * Pre-flight validation before committing a mutation batch. Throws on any 1% deletion breach
     * or erroneous MLA citation merge.
     * @alias JevRegressionGuard.validateBatchPreCommit
     *
     * @param {Object} arg0_params
     *  @param {number} arg0_params.batch_deletions
     *  @param {Array<Object>} [arg0_params.erroneous_merges]
     *  @param {string} [arg0_params.stage]
     *
     * @returns {{ ok: boolean, projected_deleted: number, max_allowed: number }}
     */
    validateBatchPreCommit (arg0_params) {
      //Convert from parameters
      let params = (arg0_params) ? arg0_params : {};
      let batch_deletions = Math.max(0, Number(params.batch_deletions) || 0);
      let erroneous_merges = Array.isArray(params.erroneous_merges) ? params.erroneous_merges : [];
      let stage = String(params.stage || "unknown");

      //Declare local instance variables
      let max_allowed = Math.floor(this.baseline_count * this.max_deletion_ratio);
      let projected = this.cumulative_deleted + batch_deletions;

      //Guard clauses
      if (this.baseline_count <= 0)
        throw new Error("[JevRegressionGuard] Invalid baseline_count <= 0.");

      if (projected > max_allowed) {
        this.logRegressionFailure(
          "DELETION_CAP_EXCEEDED",
          `Projected deletions ${projected}/${this.baseline_count} (${((projected / this.baseline_count) * 100).toFixed(3)}%) > 1.000% cap (${max_allowed}) at stage ${stage}.`,
          { batch_deletions: batch_deletions, baseline_count: this.baseline_count, max_allowed: max_allowed, projected: projected, stage: stage }
        );
        let err = new Error(`BEHAVIOURAL_REGRESSION_FAILURE: Deletion cap 1% exceeded (${projected} > ${max_allowed}).`);
        err.exit_code = 42;
        throw err;
      }

      if (erroneous_merges.length > 0) {
        this.logRegressionFailure(
          "ERRONEOUS_CITATION_MERGE",
          `Blocked ${erroneous_merges.length} erroneous/non-MLA citation merge(s) at stage ${stage}.`,
          { samples: erroneous_merges.slice(0, 10), stage: stage }
        );
        let err = new Error(`BEHAVIOURAL_REGRESSION_FAILURE: Erroneous citation merge detected (${erroneous_merges.length}).`);
        err.exit_code = 42;
        throw err;
      }

      //Return statement
      return {
        max_allowed: max_allowed,
        ok: true,
        projected_deleted: projected
      };
    }


    /**
     * Advances cumulative deletion counter after a verified commit.
     * @alias JevRegressionGuard.recordCommittedDeletions
     *
     * @param {number} arg0_count
     */
    recordCommittedDeletions (arg0_count) {
      this.cumulative_deleted += Math.max(0, Number(arg0_count) || 0);
    }
  };
}
