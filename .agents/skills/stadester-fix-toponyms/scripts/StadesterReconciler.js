//Import modules
let child_process = require("child_process");
let crypto = require("crypto");
let fs = require("fs");
let http = require("http");
let os = require("os");
let path = require("path");

let SVEA_DEFAULT_ROOT = "f:/Active Projects/Project 1509 - SVEA";
let JSON5 = require(path.join(SVEA_DEFAULT_ROOT, "node_modules/json5"));
let { reconciler_diff_engine } = require("./reconciler_diff_engine");
let { reconciler_lease_manager } = require("./reconciler_lease_manager");
let { reconciler_retention_guard } = require("./reconciler_retention_guard");

class StadesterReconciler {
  /**
   * Constructs a non-blocking FIFO diff-queue Reconciler daemon and lease coordinator.
   * @alias StadesterReconciler
   *
   * @param {Object} [arg0_options]
   */
  constructor (arg0_options) {
    //Convert from parameters
    let options = (arg0_options) ? arg0_options : {};

    //Declare local instance variables
    this.config_path = options.config_path || path.resolve(__dirname, "../config/reconciler_config.json5");
    this.config = this.loadConfig(this.config_path, options);
    this.state_dir = path.resolve(options.state_dir || this.config.paths.state_dir);
    this.queue_dir = path.join(this.state_dir, "queue");
    this.host = (this.config.daemon && this.config.daemon.host) || "127.0.0.1";
    this.port = Number(options.port !== undefined ? options.port : ((this.config.daemon && this.config.daemon.port) || 0));
    this.token = crypto.randomBytes(24).toString("hex");
    this.started_at_ms = Date.now();
    this.last_activity_ms = Date.now();
    this.base_cpu = process.cpuUsage();
    this.peak_rss_mb = Number((process.memoryUsage().rss/(1024*1024)).toFixed(2));
    this.diff_bytes_received = 0;
    this.io_bytes_written = 0;
    this.jobs_committed = 0;
    this.jobs_rejected_mass_culling = 0;
    this.jobs_rejected_stale = 0;
    this.compile_runs = 0;
    this.compile_pending = false;
    this.compiling = false;
    this.compile_needs_rerun = false;
    this.compile_timer = null;
    this.compile_last_ms = 0;
    this.compile_last_error = "";
    this.idle_timer = null;
    this.drain_scheduled = false;
    this.draining = false;
    this.drain_again = false;
    this.shutting_down = false;
    this.shutdown_waiters = [];
    this.jobs = new Map();
    this.pending_queue = [];
    this.server = null;

    fs.mkdirSync(this.queue_dir, { recursive: true });
    this.engine_state = this.loadEngineState();
    this.lease_state = reconciler_lease_manager.loadState(this.state_dir);
    this.universe = reconciler_lease_manager.buildUniverse(this.config);
    this.retention_baseline_status = reconciler_retention_guard.loadOrInitBaseline(this.state_dir, this.config, { allow_build: true });
    this.retention_baseline = (this.retention_baseline_status && this.retention_baseline_status.baseline) ? this.retention_baseline_status.baseline : null;
  }

  /**
   * Loads JSON5 configuration and applies environment/CLI overrides.
   * @alias StadesterReconciler#loadConfig
   *
   * @param {string} arg0_config_path
   * @param {Object} [arg1_options]
   *
   * @returns {Object}
   */
  loadConfig (arg0_config_path, arg1_options) {
    //Convert from parameters
    let config_path = arg0_config_path;
    let options = (arg1_options) ? arg1_options : {};

    //Declare local instance variables
    let parsed = JSON5.parse(fs.readFileSync(config_path, "utf8"));

    //Function body
    if (!parsed.daemon) parsed.daemon = {};
    if (!parsed.lease) parsed.lease = {};
    if (!parsed.paths) parsed.paths = {};

    if (options.state_dir) parsed.paths.state_dir = options.state_dir;
    if (options.skip_compile || process.env.STADESTER_RECONCILER_SKIP_COMPILE === "1") {
      parsed.paths.compile_enabled = false;
    }
    if (options.host) parsed.daemon.host = options.host;
    if (options.idle_shutdown_ms !== undefined) parsed.daemon.idle_shutdown_ms = Number(options.idle_shutdown_ms);

    //Return statement
    return parsed;
  }

  /**
   * Loads or initialises persistent engine revision & tombstone state.
   * @alias StadesterReconciler#loadEngineState
   *
   * @returns {Object}
   */
  loadEngineState () {
    //Declare local instance variables
    let state_obj = {
      binary_rev: 0,
      key_revs: {},
      retention_live: null,
      revision: 0,
      seq: 0,
      swarm_destructive_totals: {},
      terminated_swarms: {},
      tombstones: {}
    };
    let state_path = path.join(this.state_dir, "state.json");

    //Function body
    if (fs.existsSync(state_path)) {
      try {
        let parsed = JSON.parse(fs.readFileSync(state_path, "utf8"));
        state_obj = {
          binary_rev: Number(parsed.binary_rev || 0),
          key_revs: (parsed.key_revs && typeof parsed.key_revs === "object") ? parsed.key_revs : {},
          retention_live: (parsed.retention_live && typeof parsed.retention_live === "object") ? parsed.retention_live : null,
          revision: Number(parsed.revision || 0),
          seq: Number(parsed.seq || 0),
          swarm_destructive_totals: (parsed.swarm_destructive_totals && typeof parsed.swarm_destructive_totals === "object") ? parsed.swarm_destructive_totals : {},
          terminated_swarms: (parsed.terminated_swarms && typeof parsed.terminated_swarms === "object") ? parsed.terminated_swarms : {},
          tombstones: (parsed.tombstones && typeof parsed.tombstones === "object") ? parsed.tombstones : {}
        };
      } catch (err) {
        console.error(`[StadesterReconciler] Failed reading state.json: ${err.message}`);
      }
    }

    this.pruneKeyRevs(state_obj);

    //Return statement
    return state_obj;
  }

  /**
   * Prunes old key_revs entries when key count exceeds threshold to stay well below V8 NameDictionary cap.
   * @param {Object} arg0_state - Engine state object
   * @alias StadesterReconciler#pruneKeyRevs
   */
  pruneKeyRevs (arg0_state) {
    //Convert from parameters
    let state = arg0_state;

    //Guard clauses
    if (!state || !state.key_revs || typeof state.key_revs !== "object") return;

    //Declare local instance variables
    let all_keys = Object.keys(state.key_revs);
    let cutoff_rev = Math.max(1, Number(state.revision || 0) - 20);
    let kept = {};

    //Guard clause for small key_revs
    if (all_keys.length <= 250000) return;

    //Function body
    for (let i = 0; i < all_keys.length; i++) {
      let key = all_keys[i];
      if (Number(state.key_revs[key] || 0) >= cutoff_rev) kept[key] = state.key_revs[key];
    }

    state.key_revs = kept;
  }

  /**
   * Persists engine state atomically to disk.
   * @alias StadesterReconciler#saveEngineState
   */
  saveEngineState () {
    //Declare local instance variables
    let state_path = path.join(this.state_dir, "state.json");

    //Function body
    this.pruneKeyRevs(this.engine_state);
    reconciler_diff_engine.atomicWriteFileSync(state_path, JSON.stringify(this.engine_state));
  }

  /**
   * Samples current process memory usage and updates peak RSS telemetry.
   * @alias StadesterReconciler#sampleMemory
   *
   * @returns {{ rss_mb: number, heap_used_mb: number, peak_rss_mb: number }}
   */
  sampleMemory () {
    //Declare local instance variables
    let mu = process.memoryUsage();
    let rss_mb = Number((mu.rss/(1024*1024)).toFixed(2));
    let heap_used_mb = Number((mu.heapUsed/(1024*1024)).toFixed(2));

    //Function body
    this.peak_rss_mb = Math.max(this.peak_rss_mb, rss_mb);

    //Return statement
    return {
      heap_used_mb: heap_used_mb,
      peak_rss_mb: this.peak_rss_mb,
      rss_mb: rss_mb
    };
  }

  /**
   * Builds the live telemetry object for GET /health and GET /status.
   * @alias StadesterReconciler#buildHealthPayload
   *
   * @returns {Object}
   */
  buildHealthPayload () {
    //Declare local instance variables
    let cpu = process.cpuUsage(this.base_cpu);
    let mem = this.sampleMemory();
    let uptime_ms = Date.now() - this.started_at_ms;

    let policy = reconciler_retention_guard.getPolicy(this.config);

    //Return statement
    return {
      active_leases: this.lease_state.active_leases.length,
      anti_culling_enabled: Boolean(policy.enabled),
      binary_rev: this.engine_state.binary_rev,
      compile_last_error: this.compile_last_error,
      compile_last_ms: this.compile_last_ms,
      compile_pending: this.compile_pending || this.compiling,
      compile_runs: this.compile_runs,
      cpu_count: os.cpus().length,
      cpu_system_us: cpu.system,
      cpu_user_us: cpu.user,
      diff_bytes_received: this.diff_bytes_received,
      gpu_pct: 0,
      heap_used_mb: mem.heap_used_mb,
      host: this.host,
      io_bytes_written: this.io_bytes_written,
      jobs_committed: this.jobs_committed,
      jobs_rejected_mass_culling: this.jobs_rejected_mass_culling,
      jobs_rejected_stale: this.jobs_rejected_stale,
      ok: true,
      peak_rss_mb: mem.peak_rss_mb,
      pid: process.pid,
      port: this.port,
      priority: "BELOW_NORMAL",
      queue_depth: this.pending_queue.length,
      revision: this.engine_state.revision,
      rss_mb: mem.rss_mb,
      seq: this.engine_state.seq,
      state_dir: this.state_dir,
      terminated_swarm_count: Object.keys(this.engine_state.terminated_swarms || {}).length,
      uptime_ms: uptime_ms
    };
  }


  /**
   * Executes the SC-32 kill switch: permanently blacklists swarm, revokes leases, logs penalty, and arms tripwire.
   * @alias StadesterReconciler#triggerMassCullingTermination
   *
   * @param {string} arg0_swarm_id
   * @param {string} arg1_job_id
   * @param {Object} arg2_violation
   *
   * @returns {Object}
   */
  triggerMassCullingTermination (arg0_swarm_id, arg1_job_id, arg2_violation) {
    //Convert from parameters
    let job_id = String(arg1_job_id || "");
    let swarm_id = String(arg0_swarm_id || "unknown");
    let violation = (arg2_violation) ? arg2_violation : {};

    //Declare local instance variables
    let policy = reconciler_retention_guard.getPolicy(this.config);
    let now_iso = new Date().toISOString();
    let penalty = {
      category: String(violation.category || "mass_culling"),
      counts: violation.counts || {},
      fatal_exit_code: Number(policy.fatal_exit_code || 42),
      job_id: job_id,
      reason: String(violation.reason || "SC-32 Anti-Mass-Culling violation"),
      revoked_lease: null,
      swarm_id: swarm_id,
      terminated_at_gmt0: now_iso,
      thresholds: violation.thresholds || {},
      violation_code: "SC-32"
    };

    //Function body
    if (!this.engine_state.terminated_swarms || typeof this.engine_state.terminated_swarms !== "object") {
      this.engine_state.terminated_swarms = {};
    }
    if (policy.terminate_swarm_on_violation) {
      this.engine_state.terminated_swarms[swarm_id] = {
        category: penalty.category,
        job_id: job_id,
        reason: penalty.reason,
        terminated_at_gmt0: now_iso,
        violation_code: "SC-32"
      };
      penalty.revoked_lease = reconciler_lease_manager.revokeSwarmLease(this.lease_state, this.state_dir, swarm_id, penalty.reason);
    }

    reconciler_retention_guard.recordViolationAndTripwire(this.state_dir, {
      category: penalty.category,
      counts: penalty.counts,
      job_id: job_id,
      reason: penalty.reason,
      source: "reconciler",
      swarm_id: swarm_id,
      thresholds: penalty.thresholds
    }, {
      arm_tripwire: Boolean(policy.arm_agent_tripwire_on_violation),
      fatal_exit_code: penalty.fatal_exit_code
    });

    this.jobs_rejected_mass_culling++;
    this.saveEngineState();

    //Return statement
    return penalty;
  }

  /**
   * Reloads uncommitted WAL diff files from queue_dir on daemon startup.
   * @alias StadesterReconciler#replayResidualWal
   */
  replayResidualWal () {
    //Declare local instance variables
    let files = fs.readdirSync(this.queue_dir).filter(function (arg0_f) {
      return arg0_f.endsWith(".diff.json");
    }).sort();

    //Function body
    for (let i = 0; i < files.length; i++) {
      let fp = path.join(this.queue_dir, files[i]);
      try {
        let job = JSON.parse(fs.readFileSync(fp, "utf8"));
        job.wal_path = fp;
        this.engine_state.seq = Math.max(this.engine_state.seq, Number(job.seq || 0));
        this.jobs.set(job.job_id, {
          conflicts: [],
          job_id: job.job_id,
          ops_applied: 0,
          queued_at: job.queued_at || new Date().toISOString(),
          seq: job.seq,
          status: "queued",
          swarm_id: job.swarm_id || "unknown"
        });
        this.pending_queue.push(job);
      } catch (err) {
        console.error(`[StadesterReconciler] Skipping corrupt WAL ${files[i]}: ${err.message}`);
      }
    }

    if (this.pending_queue.length > 0) {
      this.pending_queue.sort(function (arg0_a, arg1_b) { return arg0_a.seq - arg1_b.seq; });
      this.scheduleDrain();
    }
  }

  /**
   * Schedules asynchronous FIFO queue drain on the next event-loop tick.
   * @alias StadesterReconciler#scheduleDrain
   */
  scheduleDrain () {
    //Guard clauses
    if (this.drain_scheduled) return;

    //Function body
    this.drain_scheduled = true;
    setImmediate(() => {
      this.drain_scheduled = false;
      this.drainQueue();
    });
  }

  /**
   * Drains one FIFO batch asynchronously per tick so HTTP endpoints remain responsive.
   * @alias StadesterReconciler#drainQueue
   */
  async drainQueue () {
    //Function body
    if (this.draining) {
      this.drain_again = true;
      return;
    }
    if (this.pending_queue.length === 0) return;

    this.draining = true;
    let mem_poll = setInterval(() => { this.sampleMemory(); }, 50);
    try {
      let max_batch = Math.max(1, Number((this.config.daemon && this.config.daemon.max_batch_jobs) || 8));
      let batch = this.pending_queue.splice(0, max_batch);
      for (let i = 0; i < batch.length; i++) {
        let rec = this.jobs.get(batch[i].job_id);
        if (rec) rec.status = "processing";
      }

      this.sampleMemory();
      let res = await reconciler_diff_engine.applyBatch(batch, this.engine_state, this.config, this.retention_baseline);
      this.sampleMemory();
      this.io_bytes_written += Number(res.io_bytes_written || 0);
      this.last_activity_ms = Date.now();

      let term_map = new Map();
      let term_list = Array.isArray(res.terminated_jobs) ? res.terminated_jobs : [];
      for (let i = 0; i < term_list.length; i++) {
        let t = term_list[i];
        let pen = this.triggerMassCullingTermination(t.swarm_id, t.job_id, t.violation);
        term_map.set(t.job_id, pen);
      }

      for (let i = 0; i < batch.length; i++) {
        let job = batch[i];
        let recpt = res.receipts.get(job.job_id);
        if (recpt) {
          recpt.committed_at = new Date().toISOString();
          recpt.binary_rev = this.engine_state.binary_rev;
          recpt.compile_pending = Boolean(res.needs_compile && this.config.paths.compile_enabled);
          if (term_map.has(job.job_id)) {
            recpt.fatal_exit_code = term_map.get(job.job_id).fatal_exit_code;
            recpt.penalty = term_map.get(job.job_id);
            recpt.terminated = true;
            recpt.violation_code = "SC-32";
          }
          this.jobs.set(job.job_id, recpt);
          if (recpt.status === "rejected_mass_culling_terminated") {
            // Counted inside triggerMassCullingTermination
          } else if (recpt.status === "rejected_stale" || recpt.status === "rejected_geometric_clipping") {
            this.jobs_rejected_stale++;
          } else {
            this.jobs_committed++;
          }
        }
        if (job.wal_path && fs.existsSync(job.wal_path)) {
          try { fs.unlinkSync(job.wal_path); } catch (e) {}
        }
      }

      this.saveEngineState();
      if (res.needs_compile && this.config.paths.compile_enabled) {
        this.scheduleCompile();
      }
    } catch (err) {
      console.error(`[StadesterReconciler] Queue drain error: ${err.stack || err.message}`);
    } finally {
      clearInterval(mem_poll);
      this.draining = false;
      if (this.drain_again || this.pending_queue.length > 0) {
        this.drain_again = false;
        this.scheduleDrain();
      } else {
        this.resolveShutdownWaitersIfReady();
      }
    }
  }

  /**
   * Coalesces burst shard updates and runs Dataview's incremental compiler once at BELOW_NORMAL priority.
   * @alias StadesterReconciler#scheduleCompile
   */
  scheduleCompile () {
    //Guard clauses
    if (!this.config.paths || !this.config.paths.compile_enabled) return;

    //Function body
    this.compile_pending = true;
    if (this.compiling) {
      this.compile_needs_rerun = true;
      return;
    }
    if (this.compile_timer) clearTimeout(this.compile_timer);
    let debounce_ms = Math.max(50, Number((this.config.daemon && this.config.daemon.compile_debounce_ms) || 1500));
    this.compile_timer = setTimeout(() => {
      this.compile_timer = null;
      this.runCompileProcess();
    }, debounce_ms);
  }

  /**
   * Executes compile_stadester.ts as a bounded low-priority child process (0% GPU).
   * @alias StadesterReconciler#runCompileProcess
   */
  runCompileProcess () {
    //Guard clauses
    if (this.compiling || this.shutting_down) return;

    //Declare local instance variables
    let compile_script = this.config.paths.compile_script;
    let dataset_id = this.config.paths.compile_dataset_id || "stadester_2.0";
    let dv_root = this.config.paths.dataview_root;
    let start_ms = Date.now();

    //Function body
    this.compiling = true;
    this.compile_pending = false;
    this.compile_needs_rerun = false;

    let child_env = Object.assign({}, process.env, {
      CUDA_VISIBLE_DEVICES: "",
      OMP_NUM_THREADS: "1"
    });
    let child = child_process.spawn(
      process.execPath,
      ["--max-old-space-size=2048", compile_script, dataset_id],
      {
        cwd: dv_root,
        env: child_env,
        stdio: ["ignore", "pipe", "pipe"],
        windowsHide: true
      }
    );

    try {
      if (child.pid && os.setPriority) {
        os.setPriority(child.pid, os.constants.priority.PRIORITY_BELOW_NORMAL);
      }
    } catch (e) {}

    let stderr_tail = "";
    child.stderr.on("data", function (arg0_chunk) {
      stderr_tail = (stderr_tail + String(arg0_chunk)).slice(-1500);
    });

    child.on("close", (arg0_code) => {
      this.compiling = false;
      this.compile_runs++;
      this.compile_last_ms = Date.now() - start_ms;
      this.last_activity_ms = Date.now();

      if (arg0_code === 0) {
        this.engine_state.binary_rev++;
        this.compile_last_error = "";
        this.saveEngineState();
      } else {
        this.compile_last_error = `compile exited with code ${arg0_code}: ${stderr_tail}`;
        console.error(`[StadesterReconciler] ${this.compile_last_error}`);
      }

      if (this.compile_needs_rerun && !this.shutting_down) {
        this.scheduleCompile();
      } else {
        this.resolveShutdownWaitersIfReady();
      }
    });
  }

  /**
   * Resolves pending shutdown callbacks once queue drain and compilation have quiesced.
   * @alias StadesterReconciler#resolveShutdownWaitersIfReady
   */
  resolveShutdownWaitersIfReady () {
    //Guard clauses
    if (this.draining || this.pending_queue.length > 0 || this.compiling) return;

    //Function body
    while (this.shutdown_waiters.length > 0) {
      let cb = this.shutdown_waiters.shift();
      cb();
    }
  }

  /**
   * Checks bearer token authorisation on incoming HTTP requests.
   * @alias StadesterReconciler#isAuthorised
   *
   * @param {http.IncomingMessage} arg0_req
   *
   * @returns {boolean}
   */
  isAuthorised (arg0_req) {
    //Declare local instance variables
    let auth = String((arg0_req.headers && arg0_req.headers.authorization) || "");

    //Return statement
    return auth === `Bearer ${this.token}`;
  }

  /**
   * Sends a JSON HTTP response cleanly.
   * @alias StadesterReconciler#sendJson
   *
   * @param {http.ServerResponse} arg0_res
   * @param {number} arg1_status
   * @param {Object} arg2_payload
   */
  sendJson (arg0_res, arg1_status, arg2_payload) {
    //Declare local instance variables
    let body = JSON.stringify(arg2_payload);

    //Function body
    arg0_res.writeHead(arg1_status, {
      "Content-Length": Buffer.byteLength(body, "utf8"),
      "Content-Type": "application/json; charset=utf-8"
    });
    arg0_res.end(body);
  }

  /**
   * Reads a JSON request body from an HTTP stream.
   * @alias StadesterReconciler#readJsonBody
   *
   * @param {http.IncomingMessage} arg0_req
   * @param {Function} arg1_cb
   */
  readJsonBody (arg0_req, arg1_cb) {
    //Declare local instance variables
    let chunks = [];

    //Function body
    arg0_req.on("data", function (arg0_c) { chunks.push(arg0_c); });
    arg0_req.on("end", function () {
      let raw = Buffer.concat(chunks).toString("utf8");
      if (!raw.trim()) {
        arg1_cb(null, {}, raw);
        return;
      }
      try {
        arg1_cb(null, JSON.parse(raw), raw);
      } catch (err) {
        arg1_cb(err, null, raw);
      }
    });
  }

  /**
   * Handles incoming HTTP requests across health, lease, diff queue, and shutdown endpoints.
   * @alias StadesterReconciler#handleRequest
   *
   * @param {http.IncomingMessage} arg0_req
   * @param {http.ServerResponse} arg1_res
   */
  handleRequest (arg0_req, arg1_res) {
    //Declare local instance variables
    let method = String(arg0_req.method || "GET").toUpperCase();
    let req_path = String(arg0_req.url || "/").split("?")[0];

    //Function body
    if (method === "GET" && req_path === "/health") {
      this.sendJson(arg1_res, 200, this.buildHealthPayload());
      return;
    }

    if (!this.isAuthorised(arg0_req)) {
      this.sendJson(arg1_res, 401, { error: "Unauthorised: missing or invalid bearer token", ok: false });
      return;
    }

    this.last_activity_ms = Date.now();

    if (method === "GET" && req_path === "/status") {
      let active_leases = this.lease_state.active_leases.map(function (arg0_l) {
        return {
          acquired_at: arg0_l.acquired_at,
          cell_keys: arg0_l.cell_keys,
          expires_at: arg0_l.expires_at,
          lease_id: arg0_l.lease_id,
          mode: arg0_l.mode,
          swarm_id: arg0_l.swarm_id
        };
      });
      this.sendJson(arg1_res, 200, Object.assign(this.buildHealthPayload(), {
        active_lease_details: active_leases,
        tombstone_count: Object.keys(this.engine_state.tombstones).length
      }));
      return;
    }

    if (method === "GET" && req_path.startsWith("/queue/job/")) {
      let jid = decodeURIComponent(req_path.slice("/queue/job/".length));
      let job_rec = this.jobs.get(jid);
      if (!job_rec) {
        this.sendJson(arg1_res, 404, { error: `Unknown job_id '${jid}'`, ok: false });
        return;
      }
      this.sendJson(arg1_res, 200, {
        binary_rev: this.engine_state.binary_rev,
        compile_pending: this.compile_pending || this.compiling,
        job: job_rec,
        ok: true
      });
      return;
    }

    if (method === "POST" && req_path === "/lease/acquire") {
      this.readJsonBody(arg0_req, (arg0_err, arg1_body) => {
        if (arg0_err) {
          this.sendJson(arg1_res, 400, { error: `Invalid JSON: ${arg0_err.message}`, ok: false });
          return;
        }
        let sid = String((arg1_body && arg1_body.swarm_id) || "").trim();
        let term_rec = sid && this.engine_state.terminated_swarms ? this.engine_state.terminated_swarms[sid] : null;
        if (term_rec) {
          let policy = reconciler_retention_guard.getPolicy(this.config);
          this.sendJson(arg1_res, 403, {
            error: `SWARM_TERMINATED_SC32_MASS_CULLING: Swarm '${sid}' is permanently blacklisted (${term_rec.reason}).`,
            fatal_exit_code: Number(policy.fatal_exit_code || 42),
            ok: false,
            penalty: term_rec,
            terminated: true,
            violation_code: "SC-32"
          });
          return;
        }
        let res = reconciler_lease_manager.acquireLease(this.lease_state, this.universe, this.config, this.state_dir, arg1_body);
        this.sendJson(arg1_res, res.status || (res.ok ? 200 : 400), res);
      });
      return;
    }

    if (method === "POST" && req_path === "/lease/heartbeat") {
      this.readJsonBody(arg0_req, (arg0_err, arg1_body) => {
        if (arg0_err) {
          this.sendJson(arg1_res, 400, { error: `Invalid JSON: ${arg0_err.message}`, ok: false });
          return;
        }
        let sid = String((arg1_body && arg1_body.swarm_id) || "").trim();
        let term_rec = sid && this.engine_state.terminated_swarms ? this.engine_state.terminated_swarms[sid] : null;
        if (term_rec) {
          let policy = reconciler_retention_guard.getPolicy(this.config);
          this.sendJson(arg1_res, 403, {
            error: `SWARM_TERMINATED_SC32_MASS_CULLING: Swarm '${sid}' is permanently blacklisted (${term_rec.reason}).`,
            fatal_exit_code: Number(policy.fatal_exit_code || 42),
            ok: false,
            penalty: term_rec,
            terminated: true,
            violation_code: "SC-32"
          });
          return;
        }
        let res = reconciler_lease_manager.heartbeatLease(this.lease_state, this.config, this.state_dir, arg1_body);
        this.sendJson(arg1_res, res.status || (res.ok ? 200 : 400), res);
      });
      return;
    }

    if (method === "POST" && req_path === "/lease/release") {
      this.readJsonBody(arg0_req, (arg0_err, arg1_body) => {
        if (arg0_err) {
          this.sendJson(arg1_res, 400, { error: `Invalid JSON: ${arg0_err.message}`, ok: false });
          return;
        }
        let res = reconciler_lease_manager.releaseLease(this.lease_state, this.state_dir, arg1_body);
        this.sendJson(arg1_res, res.status || (res.ok ? 200 : 400), res);
      });
      return;
    }

    if (method === "POST" && req_path === "/queue/diff") {
      this.readJsonBody(arg0_req, (arg0_err, arg1_body, arg2_raw) => {
        if (arg0_err) {
          this.sendJson(arg1_res, 400, { error: `Invalid JSON: ${arg0_err.message}`, ok: false });
          return;
        }
        let body = (arg1_body) ? arg1_body : {};
        let shard_ops = Array.isArray(body.shard_ops) ? body.shard_ops : [];
        let meta_ops = Array.isArray(body.meta_ops) ? body.meta_ops : [];
        let history_ops = Array.isArray(body.history_ops) ? body.history_ops : [];
        if (shard_ops.length === 0 && meta_ops.length === 0 && history_ops.length === 0) {
          this.sendJson(arg1_res, 400, { error: "Diff must contain shard_ops, meta_ops, or history_ops", ok: false });
          return;
        }

        if (body.bbox_clip !== undefined || body.circle_clip !== undefined || body.voronoi_clip !== undefined || body.radius_clip !== undefined || body.radial_clip !== undefined || body.rect_clip !== undefined) {
          this.sendJson(arg1_res, 400, {
            error: "SC-31 / NO-GEOMETRIC-CLIPPING violation: prohibited geometric clipping parameters rejected.",
            ok: false
          });
          return;
        }

        let job_id = String(body.job_id || crypto.randomUUID());
        let swarm_id = String(body.swarm_id || "unknown");

        if (this.retention_baseline_status && this.retention_baseline_status.tampered) {
          let tamper_pen = this.triggerMassCullingTermination(swarm_id, job_id, {
            category: "baseline_tampered",
            reason: this.retention_baseline_status.reason
          });
          this.sendJson(arg1_res, 403, {
            error: tamper_pen.reason,
            fatal_exit_code: tamper_pen.fatal_exit_code,
            job_id: job_id,
            ok: false,
            penalty: tamper_pen,
            status: "rejected_mass_culling_terminated",
            terminated: true,
            violation_code: "SC-32"
          });
          return;
        }

        let preflight = reconciler_retention_guard.validateDiffPreflight(body, this.engine_state, this.config);
        if (!preflight.ok) {
          let pen = this.triggerMassCullingTermination(swarm_id, job_id, preflight.violation);
          this.sendJson(arg1_res, 403, {
            error: preflight.violation.reason,
            fatal_exit_code: pen.fatal_exit_code,
            job_id: job_id,
            ok: false,
            penalty: pen,
            status: "rejected_mass_culling_terminated",
            terminated: true,
            violation_code: "SC-32"
          });
          return;
        }

        let seq = ++this.engine_state.seq;
        let safe_jid = job_id.replace(/[^A-Za-z0-9_.-]+/g, "_").slice(0, 48);
        let wal_name = `${String(seq).padStart(10, "0")}_${safe_jid}.diff.json`;
        let wal_path = path.join(this.queue_dir, wal_name);
        let now_iso = new Date().toISOString();
        let enqueued_rev = this.engine_state.revision;
        let job_payload = {
          base_rev: (body.base_rev !== undefined && body.base_rev !== null) ? Number(body.base_rev) : enqueued_rev,
          conflict_policy: body.conflict_policy || this.config.conflict_policy || "fifo_first_wins",
          enqueued_rev: enqueued_rev,
          history_ops: history_ops,
          job_id: job_id,
          lease_id: body.lease_id || "",
          meta_ops: meta_ops,
          queued_at: now_iso,
          seq: seq,
          shard_ops: shard_ops,
          swarm_id: String(body.swarm_id || "unknown")
        };

        this.diff_bytes_received += Buffer.byteLength(arg2_raw || "", "utf8");
        reconciler_diff_engine.atomicWriteFileSync(wal_path, JSON.stringify(job_payload));
        job_payload.wal_path = wal_path;

        this.jobs.set(job_id, {
          conflicts: [],
          job_id: job_id,
          ops_applied: 0,
          queued_at: now_iso,
          seq: seq,
          status: "queued",
          swarm_id: job_payload.swarm_id
        });
        this.pending_queue.push(job_payload);
        this.scheduleDrain();

        this.sendJson(arg1_res, 202, {
          enqueued_rev: enqueued_rev,
          job_id: job_id,
          ok: true,
          queue_depth: this.pending_queue.length,
          seq: seq,
          status: "queued"
        });
      });
      return;
    }

    if (method === "POST" && req_path === "/shutdown") {
      this.sendJson(arg1_res, 200, { ok: true, shutting_down: true });
      this.shutdown();
      return;
    }

    this.sendJson(arg1_res, 404, { error: `Unknown endpoint: ${method} ${req_path}`, ok: false });
  }

  /**
   * Starts the Reconciler HTTP server, sets low OS priority, replays WAL, and writes daemon.json.
   * @alias StadesterReconciler#start
   *
   * @returns {Promise<Object>}
   */
  start () {
    //Function body
    process.env.CUDA_VISIBLE_DEVICES = "";
    try {
      if (os.setPriority) os.setPriority(process.pid, os.constants.priority.PRIORITY_BELOW_NORMAL);
    } catch (e) {}

    this.replayResidualWal();

    return new Promise((arg0_resolve, arg1_reject) => {
      this.server = http.createServer((arg0_req, arg1_res) => {
        this.handleRequest(arg0_req, arg1_res);
      });
      this.server.on("error", arg1_reject);
      this.server.listen(this.port, this.host, () => {
        let addr = this.server.address();
        this.port = addr.port;
        let daemon_info = {
          host: this.host,
          pid: process.pid,
          port: this.port,
          started_at: new Date(this.started_at_ms).toISOString(),
          state_dir: this.state_dir,
          token: this.token
        };
        reconciler_diff_engine.atomicWriteFileSync(
          path.join(this.state_dir, "daemon.json"),
          JSON.stringify(daemon_info, null, 2)
        );

        let idle_ms = Number((this.config.daemon && this.config.daemon.idle_shutdown_ms) || 1800000);
        if (idle_ms > 0) {
          this.idle_timer = setInterval(() => {
            reconciler_lease_manager.reclaimExpiredLeases(this.lease_state, Date.now());
            let idle_elapsed = Date.now() - this.last_activity_ms;
            if (!this.draining && this.pending_queue.length === 0 && this.lease_state.active_leases.length === 0 && !this.compiling && idle_elapsed >= idle_ms) {
              this.shutdown();
            }
          }, Math.min(30000, Math.max(2000, Math.floor(idle_ms/4))));
        }

        arg0_resolve(daemon_info);
      });
    });
  }

  /**
   * Gracefully shuts down the daemon after draining active batches.
   * @alias StadesterReconciler#shutdown
   */
  shutdown () {
    //Guard clauses
    if (this.shutting_down) return;

    //Function body
    this.shutting_down = true;
    if (this.idle_timer) {
      clearInterval(this.idle_timer);
      this.idle_timer = null;
    }
    if (this.compile_timer) {
      clearTimeout(this.compile_timer);
      this.compile_timer = null;
      this.compile_pending = false;
    }

    let finalize = () => {
      try { this.saveEngineState(); } catch (e) {}
      let daemon_file = path.join(this.state_dir, "daemon.json");
      if (fs.existsSync(daemon_file)) {
        try { fs.unlinkSync(daemon_file); } catch (e) {}
      }
      if (this.server) {
        this.server.close(function () {
          process.exit(0);
        });
        setTimeout(function () { process.exit(0); }, 500);
      } else {
        process.exit(0);
      }
    };

    if (!this.draining && this.pending_queue.length === 0 && !this.compiling) {
      finalize();
    } else {
      this.shutdown_waiters.push(finalize);
      this.resolveShutdownWaitersIfReady();
    }
  }
}

if (require.main === module) {
  let cli_opts = {};
  let args = process.argv.slice(2);
  for (let i = 0; i < args.length; i++) {
    let tok = String(args[i] || "");
    if (tok.startsWith("--config=")) cli_opts.config_path = tok.slice(9).trim();
    else if (tok.startsWith("--state-dir=")) cli_opts.state_dir = tok.slice(12).trim();
    else if (tok.startsWith("--port=")) cli_opts.port = Number(tok.slice(7));
    else if (tok.startsWith("--host=")) cli_opts.host = tok.slice(7).trim();
    else if (tok.startsWith("--idle-shutdown-ms=")) cli_opts.idle_shutdown_ms = Number(tok.slice(19));
    else if (tok === "--skip-compile") cli_opts.skip_compile = true;
  }

  let daemon = new StadesterReconciler(cli_opts);
  process.on("SIGINT", function () { daemon.shutdown(); });
  process.on("SIGTERM", function () { daemon.shutdown(); });

  daemon.start().then(function (arg0_info) {
    console.log(JSON.stringify(arg0_info));
  }).catch(function (arg0_err) {
    console.error(`[StadesterReconciler] Fatal start error: ${arg0_err.stack || arg0_err.message}`);
    process.exit(1);
  });
} else {
  module.exports = { StadesterReconciler: StadesterReconciler };
}
