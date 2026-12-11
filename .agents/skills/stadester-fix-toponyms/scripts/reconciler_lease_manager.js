//Import modules
let crypto = require("crypto");
let fs = require("fs");
let path = require("path");

//Initialise functions
{
  let LEASE_BUSY_CODES = new Set(["EACCES", "EBUSY", "EPERM"]);

  let reconciler_lease_manager = {
    /**
     * Builds all cell records and canonical lookup structures from contract and config.
     * @alias reconciler_lease_manager.buildUniverse
     *
     * @param {Object} arg0_config
     *
     * @returns {Object}
     */
    buildUniverse (arg0_config) {
      //Convert from parameters
      let config = (arg0_config) ? arg0_config : {};

      //Declare local instance variables
      let canonical_cells = new Set();
      let canonical_panels = [];
      let contract_path = config.paths && config.paths.steering_contract_path;
      let epoch_list = [];
      let region_map = new Map();
      let universe = [];

      //Function body
      if (contract_path && fs.existsSync(contract_path)) {
        try {
          let raw_contract = JSON.parse(fs.readFileSync(contract_path, "utf8"));
          canonical_panels = Array.isArray(raw_contract.canonical_panels) ? raw_contract.canonical_panels : [];
          for (let i = 0; i < canonical_panels.length; i++) {
            let p = canonical_panels[i];
            canonical_cells.add(`${p.region}|${Number(p.year)}`);
          }
        } catch (err) {
          console.error(`[LeaseManager] Failed reading STEERING_CONTRACT.json5: ${err.message}`);
        }
      }

      let grid = config.spatiotemporal_grid || {};
      epoch_list = Array.isArray(grid.epochs) ? grid.epochs : [-8000, -2000, -588, 100, 1000, 1300, 1532, 1814, 1950, 2025];
      let region_list = Array.isArray(grid.regions) ? grid.regions : [];

      for (let i = 0; i < region_list.length; i++) {
        let reg = region_list[i];
        region_map.set(reg.region, reg.bbox);
        for (let x = 0; x < epoch_list.length; x++) {
          let yr = Number(epoch_list[x]);
          let ckey = `${reg.region}|${yr}`;
          let yr_tag = yr < 0 ? `${Math.abs(yr)}bc` : `${yr}ad`;
          universe.push({
            bbox: reg.bbox,
            cell_key: ckey,
            is_canonical: canonical_cells.has(ckey),
            region: reg.region,
            year: yr,
            year_tag: yr_tag
          });
        }
      }

      //Return statement
      return {
        canonical_cells: canonical_cells,
        canonical_panels: canonical_panels,
        epochs: epoch_list,
        region_map: region_map,
        universe: universe
      };
    },

    /**
     * Checks whether a numeric OS PID is currently alive.
     * @alias reconciler_lease_manager.isPidAlive
     *
     * @param {number} arg0_pid
     *
     * @returns {boolean}
     */
    isPidAlive (arg0_pid) {
      //Convert from parameters
      let pid = Number(arg0_pid || 0);

      //Guard clauses
      if (!Number.isFinite(pid) || pid <= 0)
        return false;

      //Function body
      try {
        process.kill(pid, 0);
        return true;
      } catch (err) {
        return Boolean(err && err.code === "EPERM");
      }
    },

    /**
     * Atomically writes JSON to disk using a temporary file and rename with Windows retry.
     * @alias reconciler_lease_manager.atomicWriteJsonSync
     *
     * @param {string} arg0_file_path
     * @param {Object} arg1_data
     */
    atomicWriteJsonSync (arg0_file_path, arg1_data) {
      //Convert from parameters
      let data = arg1_data;
      let file_path = arg0_file_path;

      //Declare local instance variables
      let dir_path = path.dirname(file_path);
      let tmp_path = `${file_path}.tmp.${process.pid}.${Date.now()}`;

      //Function body
      fs.mkdirSync(dir_path, { recursive: true });
      fs.writeFileSync(tmp_path, JSON.stringify(data, null, 2), "utf8");
      for (let i = 0; i < 12; i++) {
        try {
          fs.renameSync(tmp_path, file_path);
          return;
        } catch (err) {
          if (!err || !LEASE_BUSY_CODES.has(err.code) || i === 11) {
            if (fs.existsSync(tmp_path)) {
              try { fs.unlinkSync(tmp_path); } catch (e) {}
            }
            throw err;
          }
          let wait_until = Date.now() + 20*(i + 1);
          while (Date.now() < wait_until) {}
        }
      }
    },

    /**
     * Tests whether two [west, east, south, north] bounding boxes overlap.
     * @alias reconciler_lease_manager.bboxesOverlap
     *
     * @param {Array<number>} arg0_a
     * @param {Array<number>} arg1_b
     *
     * @returns {boolean}
     */
    bboxesOverlap (arg0_a, arg1_b) {
      //Convert from parameters
      let a = Array.isArray(arg0_a) ? arg0_a : [0, 0, 0, 0];
      let b = Array.isArray(arg1_b) ? arg1_b : [0, 0, 0, 0];

      //Return statement
      return !(a[1] < b[0] || b[1] < a[0] || a[3] < b[2] || b[3] < a[2]);
    },

    /**
     * Loads the persisted lease registry from disk or initialises a clean one.
     * @alias reconciler_lease_manager.loadState
     *
     * @param {string} arg0_state_dir
     *
     * @returns {Object}
     */
    loadState (arg0_state_dir) {
      //Convert from parameters
      let state_dir = arg0_state_dir;

      //Declare local instance variables
      let lease_path = path.join(state_dir, "leases.json");

      //Function body
      if (fs.existsSync(lease_path)) {
        try {
          let parsed = JSON.parse(fs.readFileSync(lease_path, "utf8"));
          return {
            active_leases: Array.isArray(parsed.active_leases) ? parsed.active_leases : [],
            cell_history: parsed.cell_history && typeof parsed.cell_history === "object" ? parsed.cell_history : {},
            revoked_swarms: parsed.revoked_swarms && typeof parsed.revoked_swarms === "object" ? parsed.revoked_swarms : {}
          };
        } catch (err) {
          console.error(`[LeaseManager] Failed reading leases.json, re-initialising: ${err.message}`);
        }
      }

      //Return statement
      return {
        active_leases: [],
        cell_history: {},
        revoked_swarms: {}
      };
    },

    /**
     * Reclaims expired or dead-PID leases and frees their cells for future swarms.
     * @alias reconciler_lease_manager.reclaimExpiredLeases
     *
     * @param {Object} arg0_state
     * @param {number} [arg1_now_ms]
     *
     * @returns {Array<Object>}
     */
    reclaimExpiredLeases (arg0_state, arg1_now_ms) {
      //Convert from parameters
      let now_ms = Number(arg1_now_ms || Date.now());
      let state = arg0_state;

      //Declare local instance variables
      let kept = [];
      let now_iso = new Date(now_ms).toISOString();
      let reclaimed = [];

      //Function body
      for (let i = 0; i < state.active_leases.length; i++) {
        let lease = state.active_leases[i];
        let expired = Number(lease.expires_at_ms || 0) <= now_ms;
        let dead_pid = Number(lease.pid || 0) > 0 && !this.isPidAlive(Number(lease.pid));
        if (expired || dead_pid) {
          reclaimed.push({
            lease_id: lease.lease_id,
            reason: dead_pid ? "dead_pid" : "ttl_expired",
            swarm_id: lease.swarm_id
          });
          let keys = Array.isArray(lease.cell_keys) ? lease.cell_keys : [];
          for (let x = 0; x < keys.length; x++) {
            let ck = keys[x];
            let rec = state.cell_history[ck] || { audit_count: 0 };
            rec.last_released_at_ms = now_ms;
            rec.last_released_at = now_iso;
            rec.last_swarm_id = lease.swarm_id;
            state.cell_history[ck] = rec;
          }
        } else {
          kept.push(lease);
        }
      }
      state.active_leases = kept;

      //Return statement
      return reclaimed;
    },

    /**
     * Acquires an exclusive disjoint spatiotemporal lease for a swarm.
     * @alias reconciler_lease_manager.acquireLease
     *
     * @param {Object} arg0_state
     * @param {Object} arg1_universe
     * @param {Object} arg2_config
     * @param {string} arg3_state_dir
     * @param {Object} [arg4_request]
     *
     * @returns {Object}
     */
    acquireLease (arg0_state, arg1_universe, arg2_config, arg3_state_dir, arg4_request) {
      //Convert from parameters
      let config = arg2_config;
      let req = (arg4_request) ? arg4_request : {};
      let state = arg0_state;
      let state_dir = arg3_state_dir;
      let universe = arg1_universe;

      //Declare local instance variables
      let default_count = Number((config.lease && config.lease.default_cells_per_swarm) || 6);
      let default_ttl = Number((config.lease && config.lease.ttl_ms) || 900000);
      let mode = req.mode === "full_certification" ? "full_certification" : "parallel_slice";
      let now_ms = Date.now();
      let req_count = Math.max(1, Math.min(32, Number(req.count || default_count)));
      let swarm_id = String(req.swarm_id || "").trim();
      let ttl_ms = Math.max(1000, Number(req.ttl_ms || default_ttl));

      //Guard clauses
      if (!swarm_id)
        return { error: "Missing required swarm_id", ok: false, status: 400 };

      //Function body
      this.reclaimExpiredLeases(state, now_ms);

      let existing = state.active_leases.find(function (arg0_l) {
        return arg0_l.swarm_id === swarm_id;
      });
      if (existing) {
        if (req.reuse_existing) {
          existing.expires_at_ms = now_ms + ttl_ms;
          existing.expires_at = new Date(existing.expires_at_ms).toISOString();
          this.atomicWriteJsonSync(path.join(state_dir, "leases.json"), state);
          return {
            active_lease_count: state.active_leases.length,
            expires_at: existing.expires_at,
            lease_id: existing.lease_id,
            mode: existing.mode,
            ok: true,
            panels: existing.panels,
            reused: true,
            status: 200,
            swarm_id: swarm_id
          };
        }
        return {
          error: `Swarm '${swarm_id}' already holds active lease '${existing.lease_id}'`,
          ok: false,
          status: 409
        };
      }

      if (mode === "full_certification") {
        let cert_busy = state.active_leases.find(function (arg0_l) {
          return arg0_l.mode === "full_certification";
        });
        if (cert_busy) {
          return {
            error: `Full certification already held by swarm '${cert_busy.swarm_id}'`,
            ok: false,
            status: 409
          };
        }
      }

      let held_keys = new Set();
      let held_boxes = [];
      for (let i = 0; i < state.active_leases.length; i++) {
        let l = state.active_leases[i];
        let l_panels = Array.isArray(l.panels) ? l.panels : [];
        for (let x = 0; x < l_panels.length; x++) {
          let p = l_panels[x];
          held_keys.add(`${p.region}|${Number(p.year)}`);
          held_boxes.push({ bbox: p.bbox, region: p.region, year: Number(p.year) });
        }
      }

      let pref_regions = new Set(Array.isArray(req.preferred_regions) ? req.preferred_regions : []);
      let pref_epochs = new Set(Array.isArray(req.preferred_epochs) ? req.preferred_epochs.map(Number) : []);
      let exclude_canonical = (req.exclude_canonical !== undefined)
        ? Boolean(req.exclude_canonical)
        : (mode === "parallel_slice");

      let free_cells = universe.universe.filter(function (arg0_cell) {
        if (held_keys.has(arg0_cell.cell_key)) return false;
        for (let i = 0; i < held_boxes.length; i++) {
          let hb = held_boxes[i];
          if (hb.year === arg0_cell.year && reconciler_lease_manager.bboxesOverlap(hb.bbox, arg0_cell.bbox)) {
            return false;
          }
        }
        return true;
      });

      if (exclude_canonical) {
        let non_canon = free_cells.filter(function (arg0_c) { return !arg0_c.is_canonical; });
        if (non_canon.length >= req_count) free_cells = non_canon;
      }

      free_cells.sort(function (arg0_a, arg1_b) {
        let pa = (pref_regions.size === 0 || pref_regions.has(arg0_a.region)) && (pref_epochs.size === 0 || pref_epochs.has(arg0_a.year)) ? 0 : 1;
        let pb = (pref_regions.size === 0 || pref_regions.has(arg1_b.region)) && (pref_epochs.size === 0 || pref_epochs.has(arg1_b.year)) ? 0 : 1;
        if (pa !== pb) return pa - pb;

        let ha = state.cell_history[arg0_a.cell_key] || {};
        let hb = state.cell_history[arg1_b.cell_key] || {};
        let ca = Number(ha.audit_count || 0);
        let cb = Number(hb.audit_count || 0);
        if (ca !== cb) return ca - cb;

        let la = Number(ha.last_released_at_ms || 0);
        let lb = Number(hb.last_released_at_ms || 0);
        if (la !== lb) return la - lb;

        if (arg0_a.region !== arg1_b.region) return arg0_a.region.localeCompare(arg1_b.region);
        return arg0_a.year - arg1_b.year;
      });

      let chosen_random = free_cells.slice(0, req_count);
      if (chosen_random.length < req_count) {
        return {
          error: `Insufficient free disjoint cells (requested=${req_count}, available=${chosen_random.length})`,
          ok: false,
          status: 409
        };
      }

      let assigned_panels = [];
      if (mode === "full_certification") {
        for (let i = 0; i < universe.canonical_panels.length; i++) {
          let cp = universe.canonical_panels[i];
          let ckey = `${cp.region}|${Number(cp.year)}`;
          if (held_keys.has(ckey)) {
            return {
              error: `Canonical panel cell '${ckey}' is currently leased by an active swarm`,
              ok: false,
              status: 409
            };
          }
          assigned_panels.push({
            bbox: cp.bbox,
            cell_key: ckey,
            id: cp.id,
            is_random: false,
            region: cp.region,
            title: cp.title,
            year: Number(cp.year)
          });
        }
      }

      for (let i = 0; i < chosen_random.length; i++) {
        let rc = chosen_random[i];
        let idx_str = String(i + 1).padStart(2, "0");
        assigned_panels.push({
          bbox: rc.bbox,
          cell_key: rc.cell_key,
          id: `rand_${idx_str}_${rc.region}_${rc.year_tag}`,
          is_random: true,
          region: rc.region,
          title: `Spot Check (${rc.region}, ${rc.year < 0 ? `${Math.abs(rc.year)} BC` : `${rc.year} AD`})`,
          year: rc.year
        });
      }

      let lease_id = crypto.randomUUID();
      let now_iso = new Date(now_ms).toISOString();
      let exp_ms = now_ms + ttl_ms;
      let exp_iso = new Date(exp_ms).toISOString();
      let lease_record = {
        acquired_at: now_iso,
        acquired_at_ms: now_ms,
        cell_keys: assigned_panels.map(function (arg0_p) { return arg0_p.cell_key; }),
        expires_at: exp_iso,
        expires_at_ms: exp_ms,
        lease_id: lease_id,
        mode: mode,
        panels: assigned_panels,
        pid: Number(req.pid || 0),
        swarm_id: swarm_id
      };
      state.active_leases.push(lease_record);
      this.atomicWriteJsonSync(path.join(state_dir, "leases.json"), state);

      //Return statement
      return {
        active_lease_count: state.active_leases.length,
        expires_at: exp_iso,
        lease_id: lease_id,
        mode: mode,
        ok: true,
        panels: assigned_panels,
        status: 200,
        swarm_id: swarm_id
      };
    },

    /**
     * Extends an active lease's TTL via heartbeat.
     * @alias reconciler_lease_manager.heartbeatLease
     *
     * @param {Object} arg0_state
     * @param {Object} arg1_config
     * @param {string} arg2_state_dir
     * @param {Object} [arg3_request]
     *
     * @returns {Object}
     */
    heartbeatLease (arg0_state, arg1_config, arg2_state_dir, arg3_request) {
      //Convert from parameters
      let config = arg1_config;
      let req = (arg3_request) ? arg3_request : {};
      let state = arg0_state;
      let state_dir = arg2_state_dir;

      //Declare local instance variables
      let default_ttl = Number((config.lease && config.lease.ttl_ms) || 900000);
      let lease_id = String(req.lease_id || "").trim();
      let now_ms = Date.now();
      let swarm_id = String(req.swarm_id || "").trim();
      let ttl_ms = Math.max(1000, Number(req.ttl_ms || default_ttl));

      //Guard clauses
      if (!lease_id && !swarm_id)
        return { error: "Missing lease_id or swarm_id", ok: false, status: 400 };

      //Function body
      this.reclaimExpiredLeases(state, now_ms);
      let target = state.active_leases.find(function (arg0_l) {
        return (lease_id && arg0_l.lease_id === lease_id) || (swarm_id && arg0_l.swarm_id === swarm_id);
      });
      if (!target)
        return { error: "Active lease not found", ok: false, status: 404 };

      target.expires_at_ms = now_ms + ttl_ms;
      target.expires_at = new Date(target.expires_at_ms).toISOString();
      this.atomicWriteJsonSync(path.join(state_dir, "leases.json"), state);

      //Return statement
      return {
        expires_at: target.expires_at,
        lease_id: target.lease_id,
        ok: true,
        status: 200,
        swarm_id: target.swarm_id
      };
    },

    /**
     * Releases an active lease and records audit history so cells become eligible for revisit.
     * @alias reconciler_lease_manager.releaseLease
     *
     * @param {Object} arg0_state
     * @param {string} arg1_state_dir
     * @param {Object} [arg2_request]
     *
     * @returns {Object}
     */
    releaseLease (arg0_state, arg1_state_dir, arg2_request) {
      //Convert from parameters
      let req = (arg2_request) ? arg2_request : {};
      let state = arg0_state;
      let state_dir = arg1_state_dir;

      //Declare local instance variables
      let lease_id = String(req.lease_id || "").trim();
      let now_ms = Date.now();
      let now_iso = new Date(now_ms).toISOString();
      let released = [];
      let swarm_id = String(req.swarm_id || "").trim();

      //Guard clauses
      if (!lease_id && !swarm_id)
        return { error: "Missing lease_id or swarm_id", ok: false, status: 400 };

      //Function body
      let next_active = [];
      for (let i = 0; i < state.active_leases.length; i++) {
        let l = state.active_leases[i];
        let matched = (lease_id && l.lease_id === lease_id) || (swarm_id && l.swarm_id === swarm_id);
        if (matched) {
          released.push(l);
          let keys = Array.isArray(l.cell_keys) ? l.cell_keys : [];
          for (let x = 0; x < keys.length; x++) {
            let ck = keys[x];
            let rec = state.cell_history[ck] || { audit_count: 0 };
            rec.audit_count = Number(rec.audit_count || 0) + 1;
            rec.last_audited_at = now_iso;
            rec.last_released_at = now_iso;
            rec.last_released_at_ms = now_ms;
            rec.last_swarm_id = l.swarm_id;
            state.cell_history[ck] = rec;
          }
        } else {
          next_active.push(l);
        }
      }
      state.active_leases = next_active;
      this.atomicWriteJsonSync(path.join(state_dir, "leases.json"), state);

      //Return statement
      return {
        active_lease_count: state.active_leases.length,
        freed_for_revisit: true,
        ok: true,
        released_cells: released.reduce(function (arg0_acc, arg1_l) {
          return arg0_acc.concat(arg1_l.cell_keys || []);
        }, []),
        released_count: released.length,
        status: 200
      };
    },


    /**
     * Immediately revokes all active leases for a swarm terminated by SC-32 and records revocation.
     * @alias reconciler_lease_manager.revokeSwarmLease
     *
     * @param {Object} arg0_state
     * @param {string} arg1_state_dir
     * @param {string} arg2_swarm_id
     * @param {string} [arg3_reason]
     *
     * @returns {{ released_cells: Array<string>, revoked_count: number }}
     */
    revokeSwarmLease (arg0_state, arg1_state_dir, arg2_swarm_id, arg3_reason) {
      //Convert from parameters
      let reason = String(arg3_reason || "SC-32 Anti-Mass-Culling violation");
      let state = arg0_state;
      let state_dir = arg1_state_dir;
      let swarm_id = String(arg2_swarm_id || "").trim();

      //Guard clauses
      if (!state || !swarm_id)
        return { released_cells: [], revoked_count: 0 };

      //Declare local instance variables
      let next_active = [];
      let now_iso = new Date().toISOString();
      let now_ms = Date.now();
      let released_cells = [];
      let revoked_count = 0;

      //Function body
      if (!state.revoked_swarms || typeof state.revoked_swarms !== "object") {
        state.revoked_swarms = {};
      }
      state.revoked_swarms[swarm_id] = {
        reason: reason,
        revoked_at: now_iso,
        revoked_at_ms: now_ms,
        status: "revoked_sc32"
      };

      for (let i = 0; i < (state.active_leases || []).length; i++) {
        let l = state.active_leases[i];
        if (l && l.swarm_id === swarm_id) {
          revoked_count++;
          let keys = Array.isArray(l.cell_keys) ? l.cell_keys : [];
          for (let x = 0; x < keys.length; x++) {
            let ck = keys[x];
            released_cells.push(ck);
            let rec = state.cell_history[ck] || { audit_count: 0 };
            rec.last_released_at = now_iso;
            rec.last_released_at_ms = now_ms;
            rec.last_swarm_id = swarm_id;
            state.cell_history[ck] = rec;
          }
        } else {
          next_active.push(l);
        }
      }

      state.active_leases = next_active;
      this.atomicWriteJsonSync(path.join(state_dir, "leases.json"), state);

      //Return statement
      return {
        released_cells: released_cells,
        revoked_count: revoked_count
      };
    }
  };

  if (require.main !== module) {
    module.exports = { reconciler_lease_manager: reconciler_lease_manager };
  }
}
