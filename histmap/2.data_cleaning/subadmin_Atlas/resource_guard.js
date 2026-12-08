//Import modules
let os = require("node:os");

//Initialise functions
{
  let _active_guards = [];
  let _exit_registered = false;

  let ensureExitHook = function () {
    if (_exit_registered) return;
    _exit_registered = true;
    process.on("exit", function () {
      for (let i = 0; i < _active_guards.length; i++) {
        try { _active_guards[i].cleanup(true); } catch (e) {}
      }
    });
  };

  /**
   * Returns a bounded worker pool size respecting `VISCOUNT_MAX_WORKERS` and host CPU count.
   *
   * @param {number} [arg0_cap=4]
   *
   * @returns {number}
   */
  let getSafeWorkerCount = function (arg0_cap) {
    //Convert from parameters
    let cap_val = (arg0_cap !== undefined) ? Math.trunc(arg0_cap) : 4;

    //Declare local instance variables
    let env_val = String(process.env.VISCOUNT_MAX_WORKERS || "").trim();
    let host_cpus = (os.cpus() || []).length || 2;
    let parsed = parseInt(env_val, 10);
    let requested = (env_val && Number.isFinite(parsed)) ? parsed : cap_val;
    let cap = Math.max(1, Math.min(cap_val, host_cpus));

    //Return statement
    return Math.max(1, Math.min(cap, requested));
  };

  /**
   * Deterministic resource/handle/callback scope guard with `SIGINT`/`SIGTERM` cleanup.
   */
  class ResourceGuard {
    /**
     * @param {string} [arg0_label="subadmin_Atlas"]
     * @param {boolean} [arg1_install_signals=true]
     */
    constructor (arg0_label, arg1_install_signals) {
      //Convert from parameters
      let install_signals = (arg1_install_signals !== undefined) ? Boolean(arg1_install_signals) : true;
      let label = String(arg0_label || "subadmin_Atlas");

      //Declare local instance variables
      this.callbacks = [];
      this.cleaned = false;
      this.handles = [];
      this.install_signals = install_signals;
      this.label = label;
      this.pools = [];
      this._sigint_handler = null;
      this._sigterm_handler = null;
      ensureExitHook();
    }

    /**
     * Arms signal handlers and enters scope.
     * @returns {ResourceGuard}
     */
    enter () {
      this.cleaned = false;
      if (!_active_guards.includes(this)) _active_guards.push(this);
      if (this.install_signals) {
        let onSig = (arg0_sig) => {
          try { this.cleanup(true); } finally { process.exit(130); }
        };
        this._sigint_handler = () => onSig("SIGINT");
        this._sigterm_handler = () => onSig("SIGTERM");
        process.on("SIGINT", this._sigint_handler);
        process.on("SIGTERM", this._sigterm_handler);
      }

      //Return statement
      return this;
    }

    /**
     * Exits scope, tearing down pools/handles/callbacks and detaching signal listeners.
     * @param {boolean} [arg0_force=false]
     */
    exit (arg0_force) {
      this.cleanup(Boolean(arg0_force));
      if (this._sigint_handler) {
        process.off("SIGINT", this._sigint_handler);
        this._sigint_handler = null;
      }
      if (this._sigterm_handler) {
        process.off("SIGTERM", this._sigterm_handler);
        this._sigterm_handler = null;
      }
      let idx = _active_guards.indexOf(this);
      if (idx !== -1) _active_guards.splice(idx, 1);
    }

    /**
     * Registers a zero-argument teardown callback.
     * @param {Function} arg0_fn
     */
    registerCallback (arg0_fn) {
      if (typeof arg0_fn === "function") this.callbacks.push(arg0_fn);
    }

    /**
     * Registers a file/stream handle supporting `.close()`.
     * @param {Object} arg0_handle
     * @returns {Object}
     */
    registerHandle (arg0_handle) {
      if (arg0_handle && !this.handles.includes(arg0_handle)) this.handles.push(arg0_handle);
      //Return statement
      return arg0_handle;
    }

    /**
     * Registers a pool/worker object supporting `.destroy()` or `.terminate()`.
     * @param {Object} arg0_pool
     * @returns {Object}
     */
    registerPool (arg0_pool) {
      if (arg0_pool && !this.pools.includes(arg0_pool)) this.pools.push(arg0_pool);
      //Return statement
      return arg0_pool;
    }

    /**
     * Idempotently runs teardown callbacks, shuts down pools, and closes open handles.
     * @param {boolean} [arg0_force=false]
     */
    cleanup (arg0_force) {
      if (this.cleaned) return;
      this.cleaned = true;

      for (let i = this.callbacks.length - 1; i >= 0; i--) {
        try { this.callbacks[i](); } catch (e) {}
      }
      this.callbacks.length = 0;

      for (let i = this.pools.length - 1; i >= 0; i--) {
        let pool = this.pools[i];
        try {
          if (typeof pool.destroy === "function") pool.destroy();
          else if (typeof pool.terminate === "function") pool.terminate();
          else if (typeof pool.close === "function") pool.close();
        } catch (e) {}
      }
      this.pools.length = 0;

      for (let i = this.handles.length - 1; i >= 0; i--) {
        let fh = this.handles[i];
        try {
          if (typeof fh.close === "function") fh.close();
          else if (typeof fh === "number") require("node:fs").closeSync(fh);
        } catch (e) {}
      }
      this.handles.length = 0;
    }
  }

  let releaseGpuMemory = function () {
    if (typeof global.gc === "function") {
      try { global.gc(); } catch (e) {}
    }
  };

  if (typeof global !== "undefined") {
    global.ResourceGuard = ResourceGuard;
    global.getSafeWorkerCount = getSafeWorkerCount;
  }
  if (typeof module !== "undefined" && module.exports) {
    module.exports = { getSafeWorkerCount, releaseGpuMemory, ResourceGuard };
  }
}
