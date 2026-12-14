//Initialise libraries
{
  let fs = require("fs");
  let path = require("path");

  /**
   * TypeSafe AI System One (Jev) API client with strict secret redaction,
   * rate limiting, exponential backoff, and hard $200 budget enforcement.
   *
   * @class JevApiClient
   */
  global.JevApiClient = class {
    /**
     * Constructs a Jev API client bound to a persistent budget ledger.
     * @alias JevApiClient.constructor
     *
     * @param {Object} [arg0_options]
     *  @param {string} [arg0_options.api_key]
     *  @param {number} [arg0_options.budget_cap_usd=200.0]
     *  @param {string} [arg0_options.endpoint="https://api.typesafe.ai/v1/systemone"]
     *  @param {string} [arg0_options.ledger_path]
     *  @param {number} [arg0_options.max_input_tokens_per_sec=85000]
     *  @param {number} [arg0_options.max_rps=60]
     *  @param {boolean} [arg0_options.mock=false]
     *  @param {Function} [arg0_options.mock_handler]
     *  @param {string} [arg0_options.model="jev-latest"]
     *  @param {number} [arg0_options.price_per_million_input_tokens=0.042]
     *  @param {number} [arg0_options.request_timeout_ms=45000]
     *  @param {number} [arg0_options.soft_stop_usd=195.0]
     */
    constructor (arg0_options) {
      //Convert from parameters
      let options = (arg0_options) ? arg0_options : {};

      //Declare local instance variables
      this._mock_handler = (typeof options.mock_handler === "function") ? options.mock_handler : null;
      this._mock_mode = Boolean(options.mock);
      this._pending_chain = Promise.resolve();
      this._window_requests = [];
      this._window_tokens = [];

      this.budget_cap_usd = Number(options.budget_cap_usd !== undefined ? options.budget_cap_usd : 200.0);
      this.chars_per_token = Number(options.chars_per_token_estimate || 3.6);
      this.endpoint = String(options.endpoint || process.env.TYPESAFE_API_BASE_URL || "https://api.typesafe.ai/v1/systemone");
      this.ledger_path = options.ledger_path ? path.resolve(options.ledger_path) :
        path.resolve("tests/jev_harness/budget_ledger.json");
      this.max_input_tokens_per_sec = Number(options.max_input_tokens_per_sec || 85000);
      this.max_retries = Number(options.max_retries || 5);
      this.max_rps = Number(options.max_rps || 60);
      this.model = String(options.model || process.env.TYPESAFE_JEV_MODEL || "jev-latest");
      this.price_per_m_input = Number(options.price_per_million_input_tokens !== undefined ?
        options.price_per_million_input_tokens : 0.042);
      this.request_timeout_ms = Number(options.request_timeout_ms || 45000);
      this.soft_stop_usd = Math.min(this.budget_cap_usd, Number(options.soft_stop_usd !== undefined ?
        options.soft_stop_usd : 195.0));
      this.tranche_checkpoint_usd = Math.max(0.000001, Number(options.tranche_checkpoint_usd !== undefined ?
        options.tranche_checkpoint_usd : 10.0));

      this._api_key = this.resolveApiKey(options.api_key);
      this.ledger = this.loadLedger();
    }


    /**
     * Loads API key from environment or untracked `.env.local` without ever logging or persisting the key.
     * @alias JevApiClient.resolveApiKey
     *
     * @param {string} [arg0_explicit_key]
     *
     * @returns {string}
     */
    resolveApiKey (arg0_explicit_key) {
      //Convert from parameters
      let explicit_key = arg0_explicit_key;

      //Guard clauses
      if (explicit_key && String(explicit_key).trim())
        return String(explicit_key).trim();
      if (process.env.TYPESAFE_API_KEY && process.env.TYPESAFE_API_KEY.trim())
        return process.env.TYPESAFE_API_KEY.trim();
      if (process.env.JEV_API_KEY && process.env.JEV_API_KEY.trim())
        return process.env.JEV_API_KEY.trim();
      if (process.env.TYPESAFE_JEV_API_KEY && process.env.TYPESAFE_JEV_API_KEY.trim())
        return process.env.TYPESAFE_JEV_API_KEY.trim();

      //Check untracked local .env.local in repo root or user home (never committed)
      let home_dir = process.env.USERPROFILE || process.env.HOME || "";
      let candidate_envs = [
        path.resolve(".env.local"),
        home_dir ? path.join(home_dir, ".typesafe_jev.env") : ""
      ].filter(Boolean);

      for (let i = 0; i < candidate_envs.length; i++) {
        let ep = candidate_envs[i];
        if (!fs.existsSync(ep)) continue;
        try {
          let lines = fs.readFileSync(ep, "utf8").split(/\r?\n/);
          for (let x = 0; x < lines.length; x++) {
            let m = /^\s*(?:TYPESAFE_API_KEY|JEV_API_KEY|TYPESAFE_JEV_API_KEY)\s*=\s*["']?([^"'\r\n#]+)["']?\s*$/.exec(lines[x]);
            if (m && m[1].trim()) return m[1].trim();
          }
        } catch (e) {}
      }

      //Return statement
      return "";
    }


    /**
     * Checks whether a live API key is configured without returning or exposing the secret itself.
     * @alias JevApiClient.hasApiKey
     *
     * @returns {boolean}
     */
    hasApiKey () {
      //Return statement
      return Boolean(this._api_key && this._api_key.length > 0);
    }


    /**
     * Strips any bearer token or API key substring from strings before logging or throwing.
     * @alias JevApiClient.redactSecrets
     *
     * @param {string} arg0_text
     *
     * @returns {string}
     */
    redactSecrets (arg0_text) {
      //Convert from parameters
      let text = String(arg0_text || "");

      //Function body
      if (this._api_key)
        text = text.split(this._api_key).join("[REDACTED_API_KEY]");
      text = text.replace(/Bearer\s+[A-Za-z0-9._-]+/gi, "Bearer [REDACTED]");
      text = text.replace(/sk-[A-Za-z0-9_-]{12,}/g, "[REDACTED_SK]");

      //Return statement
      return text;
    }


    /**
     * Loads or initialises the persistent USD budget ledger.
     * @alias JevApiClient.loadLedger
     *
     * @returns {Object}
     */
    loadLedger () {
      //Declare local instance variables
      let initial_ceiling = Math.min(this.soft_stop_usd, this.tranche_checkpoint_usd);
      let default_ledger = {
        budget_cap_usd: this.budget_cap_usd,
        last_updated_gmt0: new Date().toISOString(),
        requests_completed: 0,
        soft_stop_usd: this.soft_stop_usd,
        total_input_tokens: 0,
        total_spent_usd: 0.0,
        tranche_index: 1,
        tranche_reports_completed: [],
        tranche_spend_ceiling_usd: initial_ceiling
      };

      //Function body
      if (fs.existsSync(this.ledger_path)) {
        try {
          let parsed = JSON.parse(fs.readFileSync(this.ledger_path, "utf8"));
          if (parsed && typeof parsed === "object") {
            let merged = Object.assign(default_ledger, parsed);
            if (!Array.isArray(merged.tranche_reports_completed)) merged.tranche_reports_completed = [];
            if (!(merged.tranche_index >= 1)) merged.tranche_index = 1;
            if (!(merged.tranche_spend_ceiling_usd > 0)) merged.tranche_spend_ceiling_usd = initial_ceiling;
            return merged;
          }
        } catch (e) {}
      }

      //Return statement
      return default_ledger;
    }


    /**
     * Records a completed tranche Orchestrator report and unlocks the next spend tranche.
     * @alias JevApiClient.advanceTranche
     *
     * @param {string} [arg0_verified_report_path]
     *
     * @returns {Object} Updated ledger state
     */
    advanceTranche (arg0_verified_report_path) {
      let report_path = arg0_verified_report_path ? String(arg0_verified_report_path) : "";
      let cur_idx = Number(this.ledger.tranche_index || 1);
      if (!Array.isArray(this.ledger.tranche_reports_completed))
        this.ledger.tranche_reports_completed = [];
      let already_recorded = this.ledger.tranche_reports_completed.some(function (x) {
        return Number(typeof x === "object" ? x.tranche_index : x) === cur_idx;
      });
      if (!already_recorded) {
        this.ledger.tranche_reports_completed.push({
          completed_at_gmt0: new Date().toISOString(),
          report_path: report_path,
          spent_usd: Number(this.ledger.total_spent_usd.toFixed(6)),
          tranche_index: cur_idx
        });
      }
      this.ledger.tranche_index = cur_idx + 1;
      let next_ceiling = Number((this.ledger.tranche_spend_ceiling_usd + this.tranche_checkpoint_usd).toFixed(6));
      this.ledger.tranche_spend_ceiling_usd = Math.min(this.soft_stop_usd, next_ceiling);
      this.saveLedger();

      //Return statement
      return this.ledger;
    }


    /**
     * Persists the budget ledger atomically without exposing any secrets.
     * @alias JevApiClient.saveLedger
     */
    saveLedger () {
      //Declare local instance variables
      let dir = path.dirname(this.ledger_path);
      let tmp = `${this.ledger_path}.tmp.${process.pid}`;

      //Function body
      if (!fs.existsSync(dir)) fs.mkdirSync(dir, { recursive: true });
      this.ledger.last_updated_gmt0 = new Date().toISOString();
      fs.writeFileSync(tmp, JSON.stringify(this.ledger, null, 2), "utf8");
      if (fs.existsSync(this.ledger_path)) {
        try { fs.unlinkSync(this.ledger_path); } catch (e) {}
      }
      fs.renameSync(tmp, this.ledger_path);
    }


    /**
     * Conservatively estimates input tokens for a System One payload prior to dispatch.
     * @alias JevApiClient.estimateInputTokens
     *
     * @param {Object} arg0_payload
     *
     * @returns {number}
     */
    estimateInputTokens (arg0_payload) {
      //Convert from parameters
      let raw = JSON.stringify(arg0_payload || {});

      //Return statement
      return Math.max(16, Math.ceil(raw.length / this.chars_per_token));
    }


    /**
     * Enforces rolling 1-second request and input-token rate limits plus pre-flight budget check.
     * @alias JevApiClient.acquireRateSlot
     *
     * @param {number} arg0_est_tokens
     *
     * @returns {Promise<void>}
     */
    async acquireRateSlot (arg0_est_tokens) {
      //Convert from parameters
      let est_tokens = Math.max(1, Number(arg0_est_tokens) || 1);
      let est_cost = (est_tokens / 1000000.0) * this.price_per_m_input;

      //Serialise slot reservation to avoid concurrent budget or tranche overshoots
      let slot_promise = this._pending_chain.then(async () => {
        if (this.ledger.total_spent_usd + est_cost > this.soft_stop_usd) {
          this.saveLedger();
          throw new Error(
            `[JevApiClient] BUDGET_LIMIT_REACHED: spent=$${this.ledger.total_spent_usd.toFixed(4)} + ` +
            `est=$${est_cost.toFixed(6)} exceeds soft_stop=$${this.soft_stop_usd.toFixed(2)} (hard_cap=$${this.budget_cap_usd.toFixed(2)}).`
          );
        }

        let ceiling = Number(this.ledger.tranche_spend_ceiling_usd || this.tranche_checkpoint_usd);
        if (ceiling < this.soft_stop_usd && this.ledger.total_spent_usd + est_cost >= ceiling) {
          this.saveLedger();
          let err = new Error(
            `[JevApiClient] TRANCHE_CHECKPOINT_REACHED: tranche=${this.ledger.tranche_index}, ` +
            `spent=$${this.ledger.total_spent_usd.toFixed(6)}, ceiling=$${ceiling.toFixed(6)}.`
          );
          err.code = "TRANCHE_CHECKPOINT_REACHED";
          err.exit_code = 43;
          err.tranche_index = Number(this.ledger.tranche_index || 1);
          err.spent_usd = this.ledger.total_spent_usd;
          throw err;
        }

        for (let iter = 0; iter < 120; iter++) {
          let now = Date.now();
          let cutoff = now - 1000;
          this._window_requests = this._window_requests.filter(ts => ts > cutoff);
          this._window_tokens = this._window_tokens.filter(item => item.ts > cutoff);

          let cur_tokens = 0;
          for (let i = 0; i < this._window_tokens.length; i++)
            cur_tokens += this._window_tokens[i].tokens;

          if (this._window_requests.length < this.max_rps &&
              cur_tokens + est_tokens <= this.max_input_tokens_per_sec) {
            this._window_requests.push(now);
            this._window_tokens.push({ ts: now, tokens: est_tokens });
            return;
          }

          await new Promise(resolve => setTimeout(resolve, 40));
        }
      });

      this._pending_chain = slot_promise.catch(() => {});

      //Return statement
      return slot_promise;
    }


    /**
     * Sends a single TypeSafe System One evaluation call with retries and budget accounting.
     * @alias JevApiClient.evaluate
     *
     * @param {Object} arg0_request
     *  @param {any} arg0_request.state
     *  @param {Object} arg0_request.questions
     *  @param {string} [arg0_request.model]
     *
     * @returns {Promise<Object>}
     */
    async evaluate (arg0_request) {
      //Convert from parameters
      let req = (arg0_request) ? arg0_request : {};
      let payload = {
        model: req.model || this.model,
        state: req.state,
        questions: req.questions
      };

      //Guard clauses
      if (!this._mock_mode && !this.hasApiKey())
        throw new Error("[JevApiClient] Missing TYPESAFE_API_KEY (or JEV_API_KEY). Configure API key before live execution.");
      if (!payload.questions || typeof payload.questions !== "object")
        throw new Error("[JevApiClient] Missing questions object in System One request.");

      //Declare local instance variables
      let est_tokens = this.estimateInputTokens(payload);
      let last_err = null;

      //Function body
      for (let attempt = 0; attempt <= this.max_retries; attempt++) {
        await this.acquireRateSlot(est_tokens);

        if (this._mock_mode) {
          let mock_resp = this._mock_handler ?
            await this._mock_handler(payload, est_tokens) :
            this.buildDefaultMockResponse(payload, est_tokens);
          let tok_used = Number(mock_resp?.usage?.input_tokens || mock_resp?.usage?.prompt_tokens || est_tokens);
          this.recordUsage(tok_used);
          return mock_resp;
        }

        let ctrl = new AbortController();
        let timer = setTimeout(() => ctrl.abort(), this.request_timeout_ms);

        try {
          let resp = await fetch(this.endpoint, {
            method: "POST",
            headers: {
              "Authorization": `Bearer ${this._api_key}`,
              "Content-Type": "application/json"
            },
            body: JSON.stringify(payload),
            signal: ctrl.signal
          });
          clearTimeout(timer);

          if (resp.status === 429 || resp.status >= 500) {
            let wait_ms = Math.min(15000, Number(this.base_backoff_ms || 500) * Math.pow(2, attempt));
            let err_txt = this.redactSecrets(await resp.text().catch(() => ""));
            last_err = new Error(`[JevApiClient] HTTP ${resp.status}: ${err_txt.slice(0, 240)}`);
            if (attempt < this.max_retries) {
              await new Promise(resolve => setTimeout(resolve, wait_ms));
              continue;
            }
            throw last_err;
          }

          if (!resp.ok) {
            let err_txt = this.redactSecrets(await resp.text().catch(() => ""));
            throw new Error(`[JevApiClient] HTTP ${resp.status}: ${err_txt.slice(0, 320)}`);
          }

          let data = await resp.json();
          let actual_tokens = Number(
            data?.usage?.input_tokens ||
            data?.usage?.prompt_tokens ||
            data?.input_tokens ||
            est_tokens
          );
          this.recordUsage(actual_tokens);
          return data;
        } catch (err) {
          clearTimeout(timer);
          if (err && err.code === "TRANCHE_CHECKPOINT_REACHED") throw err;
          let safe_msg = this.redactSecrets(err && err.message ? err.message : String(err));
          last_err = new Error(safe_msg);
          if (safe_msg.includes("BUDGET_LIMIT_REACHED") || safe_msg.includes("TRANCHE_CHECKPOINT_REACHED") || attempt >= this.max_retries)
            throw last_err;
          let wait_ms = Math.min(15000, 500 * Math.pow(2, attempt));
          await new Promise(resolve => setTimeout(resolve, wait_ms));
        }
      }

      throw last_err || new Error("[JevApiClient] Unknown request failure.");
    }


    /**
     * Records completed tokens and USD spend into the persistent budget ledger.
     * @alias JevApiClient.recordUsage
     *
     * @param {number} arg0_input_tokens
     */
    recordUsage (arg0_input_tokens) {
      //Convert from parameters
      let tok = Math.max(0, Number(arg0_input_tokens) || 0);

      //Function body
      this.ledger.requests_completed += 1;
      this.ledger.total_input_tokens += tok;
      this.ledger.total_spent_usd += (tok / 1000000.0) * this.price_per_m_input;
      if (this.ledger.requests_completed % 10 === 0 || this.ledger.total_spent_usd >= this.soft_stop_usd * 0.95)
        this.saveLedger();
    }


    /**
     * Deterministic fallback mock response builder for offline test suites.
     * @alias JevApiClient.buildDefaultMockResponse
     *
     * @param {Object} arg0_payload
     * @param {number} arg1_est_tokens
     *
     * @returns {Object}
     */
    buildDefaultMockResponse (arg0_payload, arg1_est_tokens) {
      //Convert from parameters
      let payload = arg0_payload || {};
      let questions = payload.questions || {};
      let answers = {};

      //Function body
      for (let [qkey, qspec] of Object.entries(questions)) {
        if (qspec.type === "noul") {
          answers[qkey] = { noul: 0.5, probability: 0.5 };
        } else if (qspec.type === "choice") {
          let keys = qspec.criteria ? Object.keys(qspec.criteria) : ["unknown"];
          let first = keys[0] || "unknown";
          answers[qkey] = { choice: first, confidence: 0.5, probabilities: { [first]: 0.5 } };
        } else if (qspec.type === "score") {
          answers[qkey] = { score: 2.0, confidence: 0.5 };
        }
      }

      //Return statement
      return {
        answers: answers,
        results: answers,
        usage: { input_tokens: arg1_est_tokens, output_tokens: 0 }
      };
    }


    /**
     * Executes a single lightweight smoke-test question (< $0.00001) to validate live API connectivity.
     * @alias JevApiClient.runSmokeTest
     *
     * @returns {Promise<Object>}
     */
    async runSmokeTest () {
      //Declare local instance variables
      let res = await this.evaluate({
        state: {
          a: { name: "'s-Hertogenbosch", country: "Netherlands", coords: [51.69, 5.30] },
          b: { name: "Hertogenbosch", country: "Netherlands", coords: [51.69, 5.30] }
        },
        questions: {
          is_same: {
            type: "noul",
            instructions: "Are entries a and b the same historical settlement?"
          }
        }
      });
      this.saveLedger();

      //Return statement
      return {
        ok: Boolean(res && (res.answers || res.results || res.outputs)),
        spent_usd: this.ledger.total_spent_usd,
        tokens: this.ledger.total_input_tokens
      };
    }
  };
}
