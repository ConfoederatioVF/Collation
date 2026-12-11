//Import modules
let child_process = require("child_process");
let fs = require("fs");
let http = require("http");
let path = require("path");

let SVEA_DEFAULT_ROOT = "f:/Active Projects/Project 1509 - SVEA";
let JSON5 = require(path.join(SVEA_DEFAULT_ROOT, "node_modules/json5"));
let { reconciler_lease_manager } = require("./reconciler_lease_manager");

//Initialise functions
{
  let DEFAULT_CONFIG_PATH = path.resolve(__dirname, "../config/reconciler_config.json5");
  let DAEMON_SCRIPT_PATH = path.resolve(__dirname, "./StadesterReconciler.js");

  let reconciler_client = {
    /**
     * Resolves the state directory from options or reconciler_config.json5.
     * @alias reconciler_client.resolveStateDir
     *
     * @param {Object} [arg0_options]
     *
     * @returns {string}
     */
    resolveStateDir (arg0_options) {
      //Convert from parameters
      let options = (arg0_options) ? arg0_options : {};

      //Guard clauses
      if (options.state_dir) return path.resolve(options.state_dir);

      //Declare local instance variables
      let cfg_path = path.resolve(options.config_path || DEFAULT_CONFIG_PATH);
      let cfg = JSON5.parse(fs.readFileSync(cfg_path, "utf8"));

      //Return statement
      return path.resolve(cfg.paths.state_dir);
    },

    /**
     * Reads daemon.json discovery metadata if present.
     * @alias reconciler_client.readDaemonInfo
     *
     * @param {string} arg0_state_dir
     *
     * @returns {Object|null}
     */
    readDaemonInfo (arg0_state_dir) {
      //Declare local instance variables
      let dpath = path.join(arg0_state_dir, "daemon.json");

      //Guard clauses
      if (!fs.existsSync(dpath)) return null;

      //Function body
      try {
        return JSON.parse(fs.readFileSync(dpath, "utf8"));
      } catch (e) {
        return null;
      }
    },

    /**
     * Sends an HTTP JSON request to the Reconciler daemon.
     * @alias reconciler_client.httpRequest
     *
     * @param {Object} arg0_daemon
     * @param {string} arg1_method
     * @param {string} arg2_path
     * @param {Object|null} [arg3_body]
     * @param {number} [arg4_timeout_ms=15000]
     *
     * @returns {Promise<{ status: number, body: Object }>}
     */
    httpRequest (arg0_daemon, arg1_method, arg2_path, arg3_body, arg4_timeout_ms) {
      //Convert from parameters
      let body_obj = arg3_body;
      let daemon = arg0_daemon;
      let method = String(arg1_method || "GET").toUpperCase();
      let req_path = arg2_path;
      let timeout_ms = Number(arg4_timeout_ms || 15000);

      //Declare local instance variables
      let payload = body_obj ? JSON.stringify(body_obj) : "";
      let headers = {};
      if (daemon.token) headers["Authorization"] = `Bearer ${daemon.token}`;
      if (payload) {
        headers["Content-Type"] = "application/json; charset=utf-8";
        headers["Content-Length"] = Buffer.byteLength(payload, "utf8");
      }

      //Return statement
      return new Promise(function (arg0_resolve, arg1_reject) {
        let req = http.request({
          headers: headers,
          host: daemon.host || "127.0.0.1",
          method: method,
          path: req_path,
          port: Number(daemon.port),
          timeout: timeout_ms
        }, function (arg0_res) {
          let chunks = [];
          arg0_res.on("data", function (arg0_c) { chunks.push(arg0_c); });
          arg0_res.on("end", function () {
            let raw = Buffer.concat(chunks).toString("utf8");
            let parsed = {};
            try { parsed = raw ? JSON.parse(raw) : {}; } catch (e) { parsed = { raw: raw }; }
            arg0_resolve({ body: parsed, status: Number(arg0_res.statusCode || 0) });
          });
        });
        req.on("timeout", function () {
          req.destroy(new Error(`Reconciler HTTP timeout (${timeout_ms} ms)`));
        });
        req.on("error", arg1_reject);
        if (payload) req.write(payload);
        req.end();
      });
    },

    /**
     * Sleeps asynchronously without blocking Node's event loop.
     * @alias reconciler_client.sleep
     *
     * @param {number} arg0_ms
     *
     * @returns {Promise<void>}
     */
    sleep (arg0_ms) {
      //Return statement
      return new Promise(function (arg0_resolve) {
        setTimeout(arg0_resolve, Math.max(10, Number(arg0_ms || 25)));
      });
    },

    /**
     * Acquires a short exclusive boot lockfile in state_dir with stale-PID recovery.
     * @alias reconciler_client.acquireBootLock
     *
     * @param {string} arg0_state_dir
     *
     * @returns {Promise<string>}
     */
    async acquireBootLock (arg0_state_dir) {
      //Declare local instance variables
      let deadline = Date.now() + 12000;
      let lock_path = path.join(arg0_state_dir, "daemon_boot.lock");

      //Function body
      fs.mkdirSync(arg0_state_dir, { recursive: true });
      while (Date.now() < deadline) {
        try {
          let fd = fs.openSync(lock_path, "wx");
          try {
            fs.writeSync(fd, JSON.stringify({ pid: process.pid, started_at: new Date().toISOString() }));
          } finally {
            fs.closeSync(fd);
          }
          return lock_path;
        } catch (err) {
          if (!err || err.code !== "EEXIST") throw err;
          let owner_pid = 0;
          try {
            let parsed = JSON.parse(fs.readFileSync(lock_path, "utf8"));
            owner_pid = Number(parsed.pid || 0);
          } catch (e) {}
          if (owner_pid <= 0 || !reconciler_lease_manager.isPidAlive(owner_pid)) {
            try { fs.unlinkSync(lock_path); continue; } catch (e) {}
          }
          await this.sleep(50);
        }
      }
      throw new Error("Timed out waiting for Reconciler daemon_boot.lock");
    },

    /**
     * Ensures the singleton Reconciler daemon is alive and returns its connection descriptor + health.
     * @alias reconciler_client.ensureDaemon
     *
     * @param {Object} [arg0_options]
     *
     * @returns {Promise<Object>}
     */
    async ensureDaemon (arg0_options) {
      //Convert from parameters
      let options = (arg0_options) ? arg0_options : {};
      let state_dir = this.resolveStateDir(options);
      let cfg_path = path.resolve(options.config_path || DEFAULT_CONFIG_PATH);

      //Function body
      let checkAlive = async () => {
        let info = this.readDaemonInfo(state_dir);
        if (!info || !info.port) return null;
        if (info.pid && !reconciler_lease_manager.isPidAlive(info.pid)) return null;
        try {
          let h = await this.httpRequest(info, "GET", "/health", null, 1500);
          if (h.status === 200 && h.body && h.body.ok) return { daemon: info, health: h.body };
        } catch (e) {}
        return null;
      };

      let existing = await checkAlive();
      if (existing) return existing;

      let lock_path = await this.acquireBootLock(state_dir);
      try {
        let recheck = await checkAlive();
        if (recheck) return recheck;

        let dpath = path.join(state_dir, "daemon.json");
        if (fs.existsSync(dpath)) {
          try { fs.unlinkSync(dpath); } catch (e) {}
        }

        let spawn_args = [
          DAEMON_SCRIPT_PATH,
          `--config=${cfg_path}`,
          `--state-dir=${state_dir}`
        ];
        if (options.skip_compile) spawn_args.push("--skip-compile");
        if (options.idle_shutdown_ms !== undefined) spawn_args.push(`--idle-shutdown-ms=${options.idle_shutdown_ms}`);

        let child = child_process.spawn(process.execPath, spawn_args, {
          cwd: path.dirname(DAEMON_SCRIPT_PATH),
          detached: true,
          stdio: "ignore",
          windowsHide: true
        });
        child.unref();

        let wait_deadline = Date.now() + 10000;
        while (Date.now() < wait_deadline) {
          let ready = await checkAlive();
          if (ready) return ready;
          await this.sleep(75);
        }
        throw new Error(`Reconciler failed to respond on /health within 10s (state_dir=${state_dir})`);
      } finally {
        if (fs.existsSync(lock_path)) {
          try {
            let own = JSON.parse(fs.readFileSync(lock_path, "utf8"));
            if (Number(own.pid) === process.pid) fs.unlinkSync(lock_path);
          } catch (e) {}
        }
      }
    },

    /**
     * Gets full Reconciler daemon status.
     * @alias reconciler_client.getStatus
     *
     * @param {Object} [arg0_options]
     *
     * @returns {Promise<Object>}
     */
    async getStatus (arg0_options) {
      let ensure_res = await this.ensureDaemon(arg0_options);
      let resp = await this.httpRequest(ensure_res.daemon, "GET", "/status", null, 5000);
      return resp.body;
    },

    /**
     * Acquires a disjoint spatiotemporal lease for a swarm.
     * @alias reconciler_client.acquireLease
     *
     * @param {Object} arg0_payload
     * @param {Object} [arg1_options]
     *
     * @returns {Promise<Object>}
     */
    async acquireLease (arg0_payload, arg1_options) {
      let ensure_res = await this.ensureDaemon(arg1_options);
      let body = Object.assign({ pid: process.pid }, arg0_payload || {});
      let resp = await this.httpRequest(ensure_res.daemon, "POST", "/lease/acquire", body, 10000);
      return Object.assign({ http_status: resp.status }, resp.body);
    },

    /**
     * Sends a heartbeat to extend an active lease TTL.
     * @alias reconciler_client.heartbeatLease
     *
     * @param {Object} arg0_payload
     * @param {Object} [arg1_options]
     *
     * @returns {Promise<Object>}
     */
    async heartbeatLease (arg0_payload, arg1_options) {
      let ensure_res = await this.ensureDaemon(arg1_options);
      let resp = await this.httpRequest(ensure_res.daemon, "POST", "/lease/heartbeat", arg0_payload || {}, 5000);
      return resp.body;
    },

    /**
     * Releases an active lease so freed territory can be revisited.
     * @alias reconciler_client.releaseLease
     *
     * @param {Object} arg0_payload
     * @param {Object} [arg1_options]
     *
     * @returns {Promise<Object>}
     */
    async releaseLease (arg0_payload, arg1_options) {
      let ensure_res = await this.ensureDaemon(arg1_options);
      let resp = await this.httpRequest(ensure_res.daemon, "POST", "/lease/release", arg0_payload || {}, 5000);
      return resp.body;
    },

    /**
     * Submits a compact diff payload to the non-blocking FIFO queue (returns 202 receipt).
     * @alias reconciler_client.submitDiff
     *
     * @param {Object} arg0_diff
     * @param {Object} [arg1_options]
     *
     * @returns {Promise<Object>}
     */
    async submitDiff (arg0_diff, arg1_options) {
      let ensure_res = await this.ensureDaemon(arg1_options);
      let resp = await this.httpRequest(ensure_res.daemon, "POST", "/queue/diff", arg0_diff || {}, 15000);
      return Object.assign({ http_status: resp.status }, resp.body);
    },

    /**
     * Polls until a queued diff job reaches a terminal state (and optionally compile finishes).
     * @alias reconciler_client.waitJob
     *
     * @param {string} arg0_job_id
     * @param {Object} [arg1_options]
     *
     * @returns {Promise<Object>}
     */
    async waitJob (arg0_job_id, arg1_options) {
      //Convert from parameters
      let job_id = String(arg0_job_id || "");
      let options = (arg1_options) ? arg1_options : {};

      //Declare local instance variables
      let daemon_res = await this.ensureDaemon(options);
      let deadline = Date.now() + Number(options.timeout_ms || 120000);
      let wait_compile = Boolean(options.wait_compile);

      //Function body
      while (Date.now() < deadline) {
        try {
          let resp = await this.httpRequest(daemon_res.daemon, "GET", `/queue/job/${encodeURIComponent(job_id)}`, null, 15000);
          if (resp.status === 200 && resp.body && resp.body.job) {
            let st = resp.body.job.status;
            let done_status = st === "committed" ||
              st === "rejected_stale" ||
              st === "rejected_geometric_clipping" ||
              st === "rejected_mass_culling_terminated" ||
              st === "failed";
            if (done_status && (!wait_compile || !resp.body.compile_pending)) {
              return resp.body;
            }
          }
        } catch (err) {
          if (daemon_res.daemon.pid && !reconciler_lease_manager.isPidAlive(daemon_res.daemon.pid)) {
            throw new Error(`Reconciler daemon PID ${daemon_res.daemon.pid} exited while waiting for job '${job_id}': ${err.message}`);
          }
        }
        await this.sleep(75);
      }
      throw new Error(`Timed out waiting for Reconciler job '${job_id}'`);
    },

    /**
     * Gracefully shuts down the Reconciler daemon if running and waits for its PID to exit.
     * @alias reconciler_client.shutdownDaemon
     *
     * @param {Object} [arg0_options]
     *
     * @returns {Promise<Object>}
     */
    async shutdownDaemon (arg0_options) {
      //Convert from parameters
      let options = (arg0_options) ? arg0_options : {};
      let state_dir = this.resolveStateDir(options);
      let info = this.readDaemonInfo(state_dir);

      //Guard clauses
      if (!info) return { already_stopped: true, ok: true };

      //Function body
      try {
        await this.httpRequest(info, "POST", "/shutdown", {}, 5000);
      } catch (e) {}

      let deadline = Date.now() + 10000;
      while (Date.now() < deadline) {
        if (!info.pid || !reconciler_lease_manager.isPidAlive(info.pid)) {
          return { ok: true, pid: info.pid, stopped: true };
        }
        await this.sleep(50);
      }
      return { ok: false, pid: info.pid, stopped: false };
    }
  };

  if (require.main === module) {
    let args = process.argv.slice(2);
    let cmd = String(args[0] || "status");
    let opts = {};
    let params = {};
    let file_arg = "";

    for (let i = 1; i < args.length; i++) {
      let tok = String(args[i] || "");
      if (tok.startsWith("--config=")) opts.config_path = tok.slice(9).trim();
      else if (tok.startsWith("--state-dir=")) opts.state_dir = tok.slice(12).trim();
      else if (tok === "--skip-compile") opts.skip_compile = true;
      else if (tok === "--wait-compile") opts.wait_compile = true;
      else if (tok.startsWith("--timeout-ms=")) opts.timeout_ms = Number(tok.slice(13));
      else if (tok.startsWith("--swarm-id=")) params.swarm_id = tok.slice(11).trim();
      else if (tok.startsWith("--lease-id=")) params.lease_id = tok.slice(11).trim();
      else if (tok.startsWith("--mode=")) params.mode = tok.slice(7).trim();
      else if (tok.startsWith("--count=")) params.count = Number(tok.slice(8));
      else if (tok.startsWith("--ttl-ms=")) params.ttl_ms = Number(tok.slice(9));
      else if (tok.startsWith("--job-id=")) params.job_id = tok.slice(9).trim();
      else if (tok.startsWith("--file=")) file_arg = tok.slice(7).trim();
      else if (tok === "--reuse-existing") params.reuse_existing = true;
    }

    let run = async function () {
      let out = null;
      if (cmd === "ensure") out = await reconciler_client.ensureDaemon(opts);
      else if (cmd === "status") out = await reconciler_client.getStatus(opts);
      else if (cmd === "acquire-lease") out = await reconciler_client.acquireLease(params, opts);
      else if (cmd === "heartbeat") out = await reconciler_client.heartbeatLease(params, opts);
      else if (cmd === "release-lease") out = await reconciler_client.releaseLease(params, opts);
      else if (cmd === "submit-diff") {
        let raw_txt = file_arg ? fs.readFileSync(file_arg, "utf8") : fs.readFileSync(0, "utf8");
        out = await reconciler_client.submitDiff(JSON.parse(raw_txt), opts);
      } else if (cmd === "wait-job") {
        out = await reconciler_client.waitJob(params.job_id, opts);
      } else if (cmd === "shutdown") {
        out = await reconciler_client.shutdownDaemon(opts);
      } else {
        throw new Error(`Unknown reconciler_client command: ${cmd}`);
      }
      console.log(JSON.stringify(out, null, 2));
      if (out && (
        out.terminated === true ||
        out.status === "rejected_mass_culling_terminated" ||
        (out.job && out.job.status === "rejected_mass_culling_terminated") ||
        out.violation_code === "SC-32"
      )) {
        console.error(`[FATAL SC-32 ANTI-CULLING TERMINATION] ${out.error || (out.job && out.job.conflicts && out.job.conflicts[0] && out.job.conflicts[0].reason) || "Swarm terminated and blacklisted."}`);
        process.exit(42);
      }
      if (out && out.ok === false) process.exit(1);
    };

    run().catch(function (arg0_err) {
      console.error(`[reconciler_client] ${arg0_err.stack || arg0_err.message}`);
      process.exit(1);
    });
  } else {
    module.exports = { reconciler_client: reconciler_client };
  }
}
