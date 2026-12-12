//Initialise functions
{
  let fs = global.fs || require("fs");
  let path = global.path || require("path");
  let { PNG } = global.pngjs || require("pngjs");
  let hier_path = (typeof __dirname !== "undefined") ?
    path.join(__dirname, "ViscountSubadminHierarchy.js") :
    path.resolve(process.cwd(), "histmap/3.data_transform/population_Substrata.viscount/ViscountSubadminHierarchy.js");

  if (!global.ViscountSubadminHierarchy && typeof require !== "undefined" && fs.existsSync(hier_path))
    require(hier_path);

  /**
   * Manages Operation Viscount Stage A pycnophylactic sub-administrative division scaling and
   * Stage B areal mask stamping across all 14 macro-regions with strict `adm3 > adm2 > adm1`
   * hierarchy enforcement and automatic legacy fallback when split level rasters are absent.
   *
   * @class ViscountSubadminScaler
   */
  global.ViscountSubadminScaler = class {
    /**
     * Step A: Discovers attested per-level (`rasters/adm{1,2,3}/subadmin_adm<L>_id_<year>.png`) and
     * legacy root (`rasters/subadmin_id_<year>.png`) files plus metadata JSONs for a project.
     * @alias ViscountSubadminScaler.A_discoverSubadminRasters
     *
     * @param {string} arg0_project_dir
     *
     * @returns {Object}
     */
    static A_discoverSubadminRasters (arg0_project_dir) {
      //Convert from parameters
      let project_dir = String(arg0_project_dir || "");

      //Declare local instance variables
      let empty_levels = { 1: new Map(), 2: new Map(), 3: new Map(), legacy: new Map() };

      //Guard clauses
      if (!project_dir) return { level_years_map: empty_levels, present: false, rdir: "", years_map: new Map() };

      if (!global._viscount_subadmin_discovery_cache)
        global._viscount_subadmin_discovery_cache = new Map();
      let cached = global._viscount_subadmin_discovery_cache.get(project_dir);
      if (cached) return cached;

      let legacy_rdir = path.join(project_dir, "_shared/subadmin/rasters");
      let level_years_map = { 1: new Map(), 2: new Map(), 3: new Map(), legacy: new Map() };
      let primary_rdir = path.join(project_dir, "_shared/subadmin/rasters");
      let rdir = fs.existsSync(primary_rdir) ? primary_rdir : legacy_rdir;
      let years_map = new Map();

      //Function body
      if (fs.existsSync(rdir)) {
        //1. Scan split adm3, adm2, adm1 subdirectories first so years_map prefers finest available
        let split_lvls = [3, 2, 1];
        for (let x = 0; x < split_lvls.length; x++) {
          let lvl = split_lvls[x];
          let ldir = path.join(rdir, `adm${lvl}`);
          if (!fs.existsSync(ldir)) continue;

          let l_files = fs.readdirSync(ldir);
          let re_id = new RegExp(`^subadmin_adm${lvl}_id_(-?\\d+)\\.png$`, "i");
          for (let i = 0; i < l_files.length; i++) {
            let m = l_files[i].match(re_id);
            if (!m) continue;
            let yr = Number(m[1]);
            let meta_path = path.join(ldir, `subadmin_adm${lvl}_meta_${yr}.json`);
            let png_path = path.join(ldir, l_files[i]);
            let frac_path = path.join(ldir, `subadmin_adm${lvl}_frac_${yr}.bin`);
            if (fs.existsSync(meta_path)) {
              let ent = {
                adm_level: lvl,
                frac_path: fs.existsSync(frac_path) ? frac_path : null,
                meta_path: meta_path,
                png_path: png_path
              };
              level_years_map[lvl].set(yr, ent);
              if (!years_map.has(yr)) years_map.set(yr, ent);
            }
          }
        }

        //2. Scan legacy root directory
        let files = fs.readdirSync(rdir);
        for (let i = 0; i < files.length; i++) {
          let m = files[i].match(/^subadmin_id_(-?\d+)\.png$/i);
          if (!m) continue;
          let yr = Number(m[1]);
          let meta_path = path.join(rdir, `subadmin_meta_${yr}.json`);
          let png_path = path.join(rdir, files[i]);
          if (fs.existsSync(meta_path)) {
            let ent = { adm_level: "legacy", meta_path: meta_path, png_path: png_path };
            level_years_map.legacy.set(yr, ent);
            if (!years_map.has(yr)) years_map.set(yr, ent);
          }
        }
      }

      let out = {
        level_years_map: level_years_map,
        present: years_map.size > 0,
        rdir: rdir,
        years_map: years_map
      };
      global._viscount_subadmin_discovery_cache.set(project_dir, out);

      //Return statement
      return out;
    }

    /**
     * Step B (Hierarchy): Loads all attested sub-administrative snapshots for `(project_dir, year)`
     * ordered strictly `adm3 > adm2 > adm1`, falling back to legacy root ONLY if no split level exists.
     * @alias ViscountSubadminScaler.B_loadSubadminHierarchyForYear
     *
     * @param {string} arg0_project_dir
     * @param {number} arg1_year
     *
     * @returns {Array<Object>}
     */
    static B_loadSubadminHierarchyForYear (arg0_project_dir, arg1_year) {
      //Convert from parameters
      let project_dir = String(arg0_project_dir || "");
      let year = Number(arg1_year);

      //Declare local instance variables
      let disc = this.A_discoverSubadminRasters(project_dir);
      let ordered = [];

      //Guard clauses
      if (!disc.present || !Number.isFinite(year)) return ordered;

      //Function body
      let split_lvls = [3, 2, 1];
      let offsets = [1, -1, 2, -2];

      for (let i = 0; i < split_lvls.length; i++) {
        let lvl = split_lvls[i];
        if (disc.level_years_map[lvl] && disc.level_years_map[lvl].has(year)) {
          let sn = this.B_loadSubadminSnapshotForYear(project_dir, year, lvl);
          if (sn) ordered.push(sn);
        } else if (year < 1950 && disc.level_years_map[lvl]) {
          //Match nearby attested off-decade split-level census per level (e.g. PRETA 1872 adm2 + 1870 adm1, AUSTRAL 1861/1881/1911)
          for (let o = 0; o < offsets.length; o++) {
            let cand_yr = year + offsets[o];
            if (disc.level_years_map[lvl].has(cand_yr)) {
              let sn = this.B_loadSubadminSnapshotForYear(project_dir, cand_yr, lvl);
              if (sn) {
                ordered.push(sn);
                break;
              }
            }
          }
        }
      }

      if (ordered.length === 0 && disc.level_years_map.legacy && disc.level_years_map.legacy.has(year)) {
        let leg = this.B_loadSubadminSnapshotForYear(project_dir, year, "legacy");
        if (leg) ordered.push(leg);
      }

      //Return statement
      return ordered;
    }

    /**
     * Step B: Loads and caches the decoded RGB24/16-bit unit-ID grid and metadata for one `(project_dir, year, adm_level)`.
     * @alias ViscountSubadminScaler.B_loadSubadminSnapshotForYear
     *
     * @param {string} arg0_project_dir
     * @param {number} arg1_year
     * @param {number|string} [arg2_adm_level]
     *
     * @returns {Object|null}
     */
    static B_loadSubadminSnapshotForYear (arg0_project_dir, arg1_year, arg2_adm_level) {
      //Convert from parameters
      let project_dir = String(arg0_project_dir || "");
      let year = Number(arg1_year);

      //Declare local instance variables
      let disc = this.A_discoverSubadminRasters(project_dir);
      let entry = null;
      let level_key = "auto";

      //Guard clauses
      if (!disc.present || !Number.isFinite(year)) return null;

      if (arg2_adm_level !== undefined && arg2_adm_level !== null) {
        let req_lvl = (String(arg2_adm_level).toLowerCase() === "legacy") ? "legacy" : Number(arg2_adm_level);
        if (disc.level_years_map[req_lvl] && disc.level_years_map[req_lvl].has(year)) {
          entry = disc.level_years_map[req_lvl].get(year);
          level_key = req_lvl;
        }
      } else if (disc.years_map.has(year)) {
        entry = disc.years_map.get(year);
        level_key = entry.adm_level !== undefined ? entry.adm_level : "legacy";
      }
      if (!entry) return null;

      //Function body
      if (!global._viscount_subadmin_snapshot_lru)
        global._viscount_subadmin_snapshot_lru = new Map();
      let ckey = `${project_dir}|${year}|${level_key}`;
      if (global._viscount_subadmin_snapshot_lru.has(ckey))
        return global._viscount_subadmin_snapshot_lru.get(ckey);

      let meta = JSON.parse(fs.readFileSync(entry.meta_path, "utf8"));
      let png = PNG.sync.read(fs.readFileSync(entry.png_path));
      let w = png.width;
      let h = png.height;
      let n_px = w*h;
      let buf = png.data;
      let id_grid = new Uint32Array(n_px);
      let is_rgb24 = (meta.encoding === "rgb24_big_endian" || meta.id_encoding === "rgb24_big_endian" || meta.schema_version === "3.0_attested_subadmin");
      let unit_by_id = new Map();
      let unit_pixels = new Map();

      let units_raw = meta.units;
      let units = Array.isArray(units_raw) ? units_raw :
        (units_raw && typeof units_raw === "object" ? Object.values(units_raw) : []);
      for (let i = 0; i < units.length; i++) {
        let u = units[i] || {};
        let uid = Number(u.id !== undefined ? u.id : u.rgb_id);
        if (Number.isFinite(uid) && uid > 0) {
          unit_by_id.set(uid, u);
          unit_pixels.set(uid, []);
        }
      }

      for (let i = 0; i < n_px; i++) {
        let p4 = i*4;
        if (buf[p4 + 3] === 0) continue;
        let uid = is_rgb24 ?
          ((buf[p4] << 16) | (buf[p4 + 1] << 8) | buf[p4 + 2]) :
          ((buf[p4] << 8) | buf[p4 + 1]);
        if (uid > 0 && unit_pixels.has(uid)) {
          id_grid[i] = uid;
          unit_pixels.get(uid).push(i);
        }
      }

      let unit_fracs = new Map();
      let has_frac_weights = false;
      if (entry.frac_path && fs.existsSync(entry.frac_path)) {
        try {
          let fbuf = fs.readFileSync(entry.frac_path);
          if (fbuf.length >= 16 && fbuf.toString("ascii", 0, 4) === "VSFR") {
            let num_rec = fbuf.readUInt32LE(12);
            let cnt_by_uid = new Map();
            let max_off = Math.min(fbuf.length, 16 + num_rec*10);
            for (let off = 16; off + 10 <= max_off; off += 10) {
              let uid = fbuf.readUInt32LE(off + 4);
              if (!unit_by_id.has(uid)) continue;
              cnt_by_uid.set(uid, (cnt_by_uid.get(uid) || 0) + 1);
            }
            let pos_by_uid = new Map();
            cnt_by_uid.forEach(function (arg0_cnt, arg1_uid) {
              unit_fracs.set(arg1_uid, { fracs: new Float32Array(arg0_cnt), pixels: new Uint32Array(arg0_cnt) });
              pos_by_uid.set(arg1_uid, 0);
            });
            for (let off = 16; off + 10 <= max_off; off += 10) {
              let uid = fbuf.readUInt32LE(off + 4);
              let dst = unit_fracs.get(uid);
              if (!dst) continue;
              let idx_k = pos_by_uid.get(uid);
              dst.pixels[idx_k] = fbuf.readUInt32LE(off);
              dst.fracs[idx_k] = fbuf.readUInt16LE(off + 8)/65535.0;
              pos_by_uid.set(uid, idx_k + 1);
            }
            has_frac_weights = (unit_fracs.size > 0);
          }
        } catch (e) {
          console.error(`[ViscountSubadminScaler] Failed reading ${entry.frac_path}:`, e);
        }
      }

      let snap = {
        adm_level: level_key,
        has_frac_weights: has_frac_weights,
        height: h,
        id_grid: id_grid,
        meta: meta,
        unit_by_id: unit_by_id,
        unit_fracs: unit_fracs,
        unit_pixels: unit_pixels,
        width: w,
        year: year
      };

      if (global._viscount_subadmin_snapshot_lru.size >= 24) {
        let oldest = global._viscount_subadmin_snapshot_lru.keys().next().value;
        global._viscount_subadmin_snapshot_lru.delete(oldest);
      }
      global._viscount_subadmin_snapshot_lru.set(ckey, snap);

      //Return statement
      return snap;
    }

    /**
     * Step C: Applies Top-Down Normalised Hierarchical Pycnophylactic Scaling (`adm1 -> adm2 -> adm3`, or `legacy`)
     * onto `rural_valid` using union-exact enclosing parent budgets, homonymous/small-footprint child guards,
     * Prior-Anchored Proportional Raking (`T_eff / (S_C + B_rem)`), and bounded log-ratio re-normalisation on
     * finer levels so subadmin divisions conserve parent totals cleanly with zero temporal flashing or zero-holes.
     * @alias ViscountSubadminScaler.C_applyPycnophylacticScalingForYear
     *
     * @param {Object} arg0_context
     * @param {number} arg1_year
     * @param {Float32Array} arg2_rural_valid
     * @param {Float32Array} arg3_urban_valid
     * @param {Int32Array} arg4_active_zone_of_v
     * @param {Uint8Array|null} arg5_touched
     * @param {Array<Object>} arg6_zone_targets_by_id
     * @param {Object} [arg7_options]
     *
     * @returns {Object}
     */
    static C_applyPycnophylacticScalingForYear (
      arg0_context,
      arg1_year,
      arg2_rural_valid,
      arg3_urban_valid,
      arg4_active_zone_of_v,
      arg5_touched,
      arg6_zone_targets_by_id,
      arg7_options
    ) {
      //Convert from parameters
      let active_zone_of_v = arg4_active_zone_of_v;
      let context = arg0_context;
      let options = arg7_options || {};
      let rural_valid = arg2_rural_valid;
      let touched = arg5_touched;
      let urban_valid = arg3_urban_valid;
      let year = Number(arg1_year);
      let zone_targets_by_id = arg6_zone_targets_by_id;

      //Declare local instance variables
      let project_dir = this.resolveProjectDirFromContext(context);
      let snaps_desc = this.B_loadSubadminHierarchyForYear(project_dir, year);

      //Guard clauses
      if (!snaps_desc || snaps_desc.length === 0) return { applied: false, scaled_units: 0 };

      //Function body
      let base_rural = options.base_rural || null;
      let base_rural_arr = Float32Array.from(base_rural || rural_valid);
      let bnd_max = 0.85;
      let bnd_min = 0.15;
      let ccf_cfg = (options.ccf_cfg && options.ccf_cfg.enabled) ? options.ccf_cfg : null;
      let ccf_active = Boolean(
        ccf_cfg &&
        year >= Number(ccf_cfg.start_year || 1700) &&
        year <= Number(ccf_cfg.end_year || 1870)
      );
      if (ccf_active) {
        bnd_max = Number(ccf_cfg.boundary_maturity_max) || 0.85;
        bnd_min = Number(ccf_cfg.boundary_maturity_min) || 0.15;
      }
      let cum_hi = Number.isFinite(options.cum_ratio_max) ? Number(options.cum_ratio_max) : 4.0;
      let cum_lo = Number.isFinite(options.cum_ratio_min) ? Number(options.cum_ratio_min) : 0.25;
      let cov_lvl = new Uint8Array(context.n_valid);
      let cur_rural = Float32Array.from(base_rural_arr);
      let dy_km = (Math.PI/180)*(1/12)*6371.0088;
      let final_yr = ccf_active ? (Number(ccf_cfg.final_boundary_reference_year) || Number(ccf_cfg.end_year) || 1870) : year;
      let grid_h = Number(context.height) || 2160;
      let grid_w = Number(context.width) || 4320;
      let iso_grid = (year >= 1800) ? this.loadIsoCountryGrid(context.root_dir) : null;
      let max_err_by_level = { adm1: 0, adm2: 0, adm3: 0, legacy: 0 };
      let max_unit_rel_err = 0;
      let n_valid = context.n_valid;
      let next_comp_id = 1;
      let orig_len = Array.isArray(zone_targets_by_id) ? zone_targets_by_id.length : 0;
      let claimed_count = new Int32Array(orig_len);
      let parent_id_of_v = new Int32Array(n_valid).fill(0);
      let rem_sum = new Float64Array(orig_len);
      let rejected_groups = 0;
      let rejected_homonyms = 0;
      let scaled_units = 0;
      let scaled_units_by_level = { adm1: 0, adm2: 0, adm3: 0, legacy: 0 };
      let snaps = snaps_desc.slice().reverse(); //Top-down: legacy / adm1 -> adm2 -> adm3
      let total_actual_pop = 0;
      let total_target_pop = 0;

      //Initialise Level-0 sovereign / chapter grouping: preserve active_zone_of_v continuity across 1800 boundary,
      //falling back to iso_grid only on unzoned valid pixels
      if (active_zone_of_v) {
        for (let v = 0; v < n_valid; v++) {
          if (active_zone_of_v[v] >= 0) {
            parent_id_of_v[v] = 2000000 + active_zone_of_v[v];
          } else if (iso_grid) {
            let iso_id = iso_grid[context.valid_indices[v]];
            if (iso_id > 0) parent_id_of_v[v] = 1000000 + iso_id;
          }
        }
      } else if (iso_grid) {
        for (let v = 0; v < n_valid; v++) {
          let iso_id = iso_grid[context.valid_indices[v]];
          if (iso_id > 0) parent_id_of_v[v] = 1000000 + iso_id;
        }
      }

      for (let s_i = 0; s_i < snaps.length; s_i++) {
        let snap = snaps[s_i];
        let is_legacy = (snap.adm_level === "legacy");
        let is_finer_sub = (s_i > 0);
        let lvl_num = is_legacy ? 0 : Number(snap.adm_level || 1);
        let lvl_key = is_legacy ? "legacy" : `adm${lvl_num}`;
        let final_snap = (ccf_active && year < final_yr) ?
          (this.B_loadSubadminSnapshotForYear(project_dir, final_yr, snap.adm_level) || this.B_loadSubadminSnapshotForYear(project_dir, final_yr)) :
          null;
        let units = [];
        let cov_frac_total = new Float32Array(n_valid);

        //Post-1950 adm2/adm3 units are strictly nested inside modern sovereign ISO3 states:
        //intersect parent_id_of_v with iso_id so a corrupted country (e.g. NICETHI 1960 BFA)
        //can never steal mass from or dump mass into a neighbouring sovereign state (CIV)
        if (is_finer_sub && year >= 1950 && iso_grid) {
          let pair_map = new Map();
          for (let v = 0; v < n_valid; v++) {
            let pid_v = parent_id_of_v[v];
            let iso_v = iso_grid[context.valid_indices[v]];
            if (pid_v > 0 && iso_v > 0) {
              let pkey = `${pid_v}:${iso_v}`;
              let npid = pair_map.get(pkey);
              if (npid === undefined) {
                npid = next_comp_id++;
                pair_map.set(pkey, npid);
              }
              parent_id_of_v[v] = npid;
            }
          }
        }

        snap.unit_by_id.forEach(function (arg0_u, arg1_uid) {
          let u = arg0_u;
          let frac_ent = (snap.has_frac_weights && snap.unit_fracs) ? snap.unit_fracs.get(arg1_uid) : null;
          let dom_px = snap.unit_pixels.get(arg1_uid) || [];
          let use_frac = Boolean(frac_ent && frac_ent.pixels && frac_ent.pixels.length > 0);
          let raw_len = use_frac ? frac_ent.pixels.length : dom_px.length;
          if (!u || raw_len === 0) return;
          if (!ViscountSubadminScaler.isUnitPopulationScalable(u)) return;

          let pop_raw = Number((u.population !== undefined) ? u.population : u.pop);
          if (!(pop_raw >= 0) || !Number.isFinite(pop_raw)) return;

          let area_km2 = 0;
          let base_prior_sum = 0;
          let f_counts = null;
          let f_raw = 0;
          let f_val = 0;
          let fs_arr = [];
          let is_settler_census = Boolean(ccf_active && /^ahcb_|^borealis_|^ohm_colonial_provinces/i.test(String(u.source || "")));
          let parent_mass = new Map();
          let prior_sum = 0;
          let vs = [];

          if (is_settler_census && final_snap) f_counts = new Map();

          for (let i = 0; i < raw_len; i++) {
            let px = use_frac ? frac_ent.pixels[i] : dom_px[i];
            let f = use_frac ? frac_ent.fracs[i] : 1.0;
            if (!(f > 0)) continue;
            f_raw += f;

            let v_idx = context.pixel_to_valid[px];
            if (v_idx < 0) continue;
            f_val += f;
            vs.push(v_idx);
            fs_arr.push(f);

            let bpv = (base_rural_arr[v_idx] > 0) ? base_rural_arr[v_idx] : 0;
            let pv = (cur_rural[v_idx] > 0) ? cur_rural[v_idx] : 0;
            let pm = f*pv;
            base_prior_sum += f*bpv;
            prior_sum += pm;

            let pid = parent_id_of_v[v_idx];
            parent_mass.set(pid, (parent_mass.get(pid) || 0) + ((pm > 0) ? pm : f*1e-6));

            if (is_settler_census) {
              let r = Math.floor(px/grid_w);
              let lat_rad = (90 - (r + 0.5)*(180/grid_h))*(Math.PI/180);
              area_km2 += f*dy_km*dy_km*Math.max(0.05, Math.cos(lat_rad));
              if (f_counts) {
                let fid = final_snap.id_grid[px];
                if (fid > 0) f_counts.set(fid, (f_counts.get(fid) || 0) + f);
              }
            }
          }
          if (vs.length === 0 || f_raw <= 0) return;

          //Never let an unenumerated `pop === 0` historical stub erase populated prior pixels unless explicitly flagged
          if (pop_raw === 0 && prior_sum > 0 && u.explicit_zero !== true) return;
          //Skip uniform flat seeding across huge empty wilderness polygons (>64 zero-prior pixels)
          if (prior_sum === 0 && vs.length > 64) return;

          let dom_frac = Math.min(1.0, f_val/f_raw);
          let raw_target = pop_raw*dom_frac;

          if (is_settler_census) {
            let u_bnd = 1.0;
            if (f_counts) {
              let hhi = 0;
              f_counts.forEach(function (arg0_cnt) {
                let frac = arg0_cnt/Math.max(1e-6, f_val);
                hhi += frac*frac;
              });
              let m_bnd = Math.sqrt(Math.max(0, Math.min(1, hhi)));
              let t_b = Math.max(0, Math.min(1, (m_bnd - bnd_min)/Math.max(1e-4, bnd_max - bnd_min)));
              u_bnd = t_b*t_b*(3 - 2*t_b);
            }
            let c_dens = raw_target/Math.max(1, area_km2);
            let t_d = Math.max(0, Math.min(1, (c_dens - 1.2)/1.8));
            let u_dens = t_d*t_d*(3 - 2*t_d);
            let u_c = Math.max(u_bnd, u_dens);
            if (u_c < 0.999 && prior_sum > raw_target) raw_target = prior_sum;
          }

          let best_pid = 0;
          let best_pm = -1;
          parent_mass.forEach(function (arg0_m, arg1_pid) {
            if (arg0_m > best_pm) {
              best_pm = arg0_m;
              best_pid = arg1_pid;
            }
          });

          units.push({
            base_prior_sum: base_prior_sum,
            f_val: f_val,
            fs: fs_arr,
            pid: best_pid,
            prior_sum: prior_sum,
            raw_target: raw_target,
            uid: arg1_uid,
            vs: vs
          });
        });

        if (units.length === 0) continue;

        let by_parent = new Map();
        for (let i = 0; i < units.length; i++) {
          let u = units[i];
          if (!by_parent.has(u.pid)) by_parent.set(u.pid, []);
          by_parent.get(u.pid).push(u);
          for (let k = 0; k < u.vs.length; k++)
            cov_frac_total[u.vs[k]] = Math.min(1.0, cov_frac_total[u.vs[k]] + u.fs[k]);
        }

        //Compute per-parent uncovered remainder mass `B_rem` (current & base) and pixel count `N_parent`
        let parent_B_rem = new Map();
        let parent_B_rem_base = new Map();
        let parent_N = new Map();
        for (let v = 0; v < n_valid; v++) {
          let pid = parent_id_of_v[v];
          parent_N.set(pid, (parent_N.get(pid) || 0) + 1);
          let rem_f = Math.max(0.0, 1.0 - cov_frac_total[v]);
          if (rem_f > 1e-7) {
            if (cur_rural[v] > 0)
              parent_B_rem.set(pid, (parent_B_rem.get(pid) || 0) + rem_f*cur_rural[v]);
            if (base_rural_arr[v] > 0)
              parent_B_rem_base.set(pid, (parent_B_rem_base.get(pid) || 0) + rem_f*base_rural_arr[v]);
          }
        }

        let new_parent_id = Int32Array.from(parent_id_of_v);
        let next_frac = new Float32Array(n_valid);
        let next_val = new Float64Array(n_valid);
        let parent_rem_scalar = new Map();
        let unit_stamp_records = [];

        by_parent.forEach(function (arg0_plist, arg1_pid) {
          let plist = arg0_plist;
          let pid = arg1_pid;
          let B_rem_base = parent_B_rem.get(pid) || 0;
          let B_rem_orig = parent_B_rem_base.get(pid) || 0;
          let N_A = parent_N.get(pid) || 1;
          let sum_B_all = 0;
          for (let j = 0; j < plist.length; j++) sum_B_all += plist[j].prior_sum;
          let T_all = sum_B_all + B_rem_base;
          if (T_all <= 0) return;

          //1. Single-unit homonymous / parent-duplication filter (adm2/adm3 only)
          let active = [];
          let extra_rem_B = 0;
          let extra_rem_B_orig = 0;
          if (pid > 0 && is_finer_sub) {
            for (let j = 0; j < plist.length; j++) {
              let u = plist[j];
              let q_c = u.raw_target/T_all;
              let a_c = u.f_val/N_A;
              let w_c = u.prior_sum/T_all;
              if (q_c >= 0.85 && a_c < 0.40 && w_c < 0.70) {
                rejected_homonyms++;
                extra_rem_B += u.prior_sum;
                extra_rem_B_orig += u.base_prior_sum;
                continue;
              }
              active.push(u);
            }
          } else {
            active = plist;
          }
          if (active.length === 0) return;

          //1b. Per-unit extreme outlier corruption filter (>12.5x discrepancy vs BOTH calibrated prior & sibling median)
          //Rejects single-unit census transcription/unit errors (e.g. Zeeland 1840/1890, UGA Kabula 1961-62, SEN Casamance 1920, BRA ADM2)
          if (pid > 0 && active.length >= 2) {
            let rel_ratios = [];
            for (let j = 0; j < active.length; j++) {
              let u = active[j];
              if (u.prior_sum >= 500 && u.f_val >= 3 && u.raw_target > 0)
                rel_ratios.push(u.raw_target/u.prior_sum);
            }
            if (rel_ratios.length >= 2) {
              rel_ratios.sort((a, b) => a - b);
              let med_r = rel_ratios[Math.floor(rel_ratios.length/2)];
              if (med_r > 0) {
                let filtered = [];
                for (let j = 0; j < active.length; j++) {
                  let u = active[j];
                  if (u.prior_sum >= 500 && u.f_val >= 3 && u.raw_target > 0) {
                    let r_rel = (u.raw_target/u.prior_sum)/med_r;
                    if (r_rel < 0.08 || r_rel > 12.5) {
                      rejected_homonyms++;
                      extra_rem_B += u.prior_sum;
                      extra_rem_B_orig += u.base_prior_sum;
                      continue;
                    }
                  }
                  filtered.push(u);
                }
                active = filtered;
                if (active.length === 0) return;
              }
            }
          }

          let B_C = 0;
          let N_C = 0;
          let S_C = 0;
          for (let j = 0; j < active.length; j++) {
            B_C += active[j].prior_sum;
            N_C += active[j].f_val;
            S_C += active[j].raw_target;
          }
          let B_R = B_rem_base + extra_rem_B;
          let T_eff = B_C + B_R; //Union-exact budget: handles cross-border realms without clipping!
          if (T_eff <= 0) return;

          //2. Joint small-footprint total-absorption filter (adm2/adm3 only, e.g. 1920 NWT 153/119627 px)
          if (pid > 0 && is_finer_sub && B_R > 0) {
            if ((S_C/T_eff) >= 0.80 && (N_C/N_A) < 0.20 && (B_C/T_eff) < 0.25) {
              rejected_groups += active.length;
              return;
            }
          }

          //3. Severely under-enumerated group guard (adm2/adm3 <0.30, adm1 <0.15 when covering >=50% of parent, or <0.22 when >=15% of parent)
          if (pid > 0 && T_eff > 0 && B_C > 0) {
            let under_thresh = is_finer_sub ? 0.30 : 0.15;
            let cov_thresh = is_finer_sub ? 0.35 : 0.50;
            let cov_r = B_C/T_eff;
            let enum_r = S_C/Math.max(1e-9, B_C);
            if ((cov_r >= cov_thresh && enum_r < under_thresh) || (cov_r >= 0.15 && enum_r < 0.22)) {
              rejected_groups += active.length;
              return;
            }
          }

          //3b. Area-proportional / uniform-density sibling corruption guard (`pop ~ area^alpha` or constant density)
          if (active.length >= 4) {
            let dens_base = [];
            let dens_tgt = [];
            let log_pts = [];

            for (let j = 0; j < active.length; j++) {
              let u = active[j];
              let pc_u = Math.max(1, u.f_val);

              if (u.raw_target > 0 && pc_u > 2) {
                dens_tgt.push(u.raw_target/pc_u);
                if (u.base_prior_sum > 0) dens_base.push(u.base_prior_sum/pc_u);
                log_pts.push({ x: Math.log(pc_u), y: Math.log(u.raw_target) });
              }
            }
            if (log_pts.length >= 4) {
              let mx = 0;
              let my = 0;
              let sxx = 0;
              let sxy = 0;
              let syy = 0;

              for (let j = 0; j < log_pts.length; j++) {
                mx += log_pts[j].x;
                my += log_pts[j].y;
              }
              mx /= log_pts.length;
              my /= log_pts.length;
              for (let j = 0; j < log_pts.length; j++) {
                let dx = log_pts[j].x - mx;
                let dy = log_pts[j].y - my;
                sxx += dx*dx;
                syy += dy*dy;
                sxy += dx*dy;
              }
              let r2_area = (sxx > 0 && syy > 0) ? (sxy*sxy)/(sxx*syy) : 0;
              let slope_area = (sxx > 0) ? sxy/sxx : 0;
              let mt = dens_tgt.reduce((a, b) => a + b, 0)/dens_tgt.length;
              let sdt = Math.sqrt(dens_tgt.reduce((a, b) => a + (b - mt)*(b - mt), 0)/dens_tgt.length);
              let cv_tgt = (mt > 0) ? (sdt/mt) : 0;
              let cv_base = 0;

              if (dens_base.length >= 4) {
                let mb = dens_base.reduce((a, b) => a + b, 0)/dens_base.length;
                let sdb = Math.sqrt(dens_base.reduce((a, b) => a + (b - mb)*(b - mb), 0)/dens_base.length);
                cv_base = (mb > 0) ? (sdb/mb) : 0;
              }
              if ((r2_area > 0.96 && slope_area > 0.35) || (cv_tgt < 0.08 && cv_base > 0.40)) {
                rejected_groups += active.length;
                return;
              }
            }
          }

          //4. Empirical Bayes shrinkage + Bounded Water-Filling Simplex Projection anchored to base_rural
          let eff_targets = new Float64Array(active.length);
          let rem_scalar = 1.0;

          if (pid > 0) {
            let eb_targets = new Float64Array(active.length);
            let n_items = active.length + ((B_R > 0) ? 1 : 0);
            let rho_0 = is_finer_sub ? 2.0 : 0.5;
            let s_eb = 0;

            for (let j = 0; j < active.length; j++) {
              let u = active[j];
              if (u.prior_sum > 0 && u.raw_target > 0) {
                let b_ref = (u.base_prior_sum > 0) ? u.base_prior_sum : u.prior_sum;
                let rho = Math.max(b_ref, u.raw_target)/Math.max(1.0, u.f_val);
                let alpha = rho/(rho + rho_0);
                let ratio_raw = u.raw_target/u.prior_sum;

                eb_targets[j] = u.prior_sum*Math.pow(Math.max(1e-6, ratio_raw), alpha);
              } else {
                eb_targets[j] = u.raw_target;
              }
              s_eb += eb_targets[j];
            }

            let frozen = new Uint8Array(n_items);
            let hi = new Float64Array(n_items);
            let lo = new Float64Array(n_items);
            let norm_k = T_eff/Math.max(1e-9, s_eb + B_R);
            let x = new Float64Array(n_items);

            for (let j = 0; j < active.length; j++) {
              let u = active[j];
              x[j] = eb_targets[j]*norm_k;
              if (u.prior_sum > 0) {
                let b_ref = (u.base_prior_sum > 0) ? u.base_prior_sum : u.prior_sum;
                lo[j] = Math.min(u.prior_sum, b_ref*cum_lo);
                hi[j] = Math.max(u.prior_sum, b_ref*cum_hi);
              } else {
                lo[j] = 0;
                hi[j] = Math.max(x[j], u.raw_target);
              }
            }
            if (B_R > 0) {
              let br_base = B_rem_orig + extra_rem_B_orig;
              let br_ref = (br_base > 0) ? br_base : B_R;
              let r_idx = active.length;

              x[r_idx] = B_R*norm_k;
              lo[r_idx] = Math.min(B_R, br_ref*0.45);
              hi[r_idx] = Math.max(B_R, br_ref*1.35);
            }

            for (let iter = 0; iter < 16; iter++) {
              let changed = false;
              let free_sum = 0;
              let frozen_sum = 0;

              for (let q = 0; q < n_items; q++) {
                if (frozen[q]) {
                  frozen_sum += x[q];
                } else if (x[q] < lo[q] - 1e-9) {
                  x[q] = lo[q];
                  frozen[q] = 1;
                  frozen_sum += x[q];
                  changed = true;
                } else if (x[q] > hi[q] + 1e-9) {
                  x[q] = hi[q];
                  frozen[q] = 1;
                  frozen_sum += x[q];
                  changed = true;
                } else {
                  free_sum += x[q];
                }
              }
              let rem_budget = T_eff - frozen_sum;
              if (free_sum > 1e-12 && rem_budget >= 0) {
                let f_sc = rem_budget/free_sum;
                for (let q = 0; q < n_items; q++)
                  if (!frozen[q]) x[q] *= f_sc;
              }
              let still_viol = false;
              for (let q = 0; q < n_items; q++) {
                if (!frozen[q] && (x[q] < lo[q] - 1e-9 || x[q] > hi[q] + 1e-9)) {
                  still_viol = true;
                  break;
                }
              }
              if (!changed && !still_viol) break;
            }

            //Exact monotone bisection safeguard if simultaneous clamping left any residual drift
            let sum_wf = 0;
            for (let q = 0; q < n_items; q++) sum_wf += x[q];
            if (Math.abs(sum_wf - T_eff) > 1e-6*Math.max(1.0, T_eff)) {
              let l_lo = 0;
              let l_hi = 1e6;
              let w_pos = new Float64Array(n_items);
              for (let j = 0; j < active.length; j++)
                w_pos[j] = (eb_targets[j] > 0) ? eb_targets[j]*norm_k : (active[j].prior_sum > 0 ? active[j].prior_sum*1e-4 : 0);
              if (B_R > 0) w_pos[active.length] = B_R*norm_k;
              for (let b_it = 0; b_it < 48; b_it++) {
                let l_mid = 0.5*(l_lo + l_hi);
                let g_val = 0;
                for (let q = 0; q < n_items; q++) {
                  let vq = w_pos[q]*l_mid;
                  if (vq < lo[q]) vq = lo[q];
                  else if (vq > hi[q]) vq = hi[q];
                  g_val += vq;
                }
                if (g_val < T_eff) l_lo = l_mid;
                else l_hi = l_mid;
              }
              let l_opt = 0.5*(l_lo + l_hi);
              for (let q = 0; q < n_items; q++) {
                let vq = w_pos[q]*l_opt;
                if (vq < lo[q]) vq = lo[q];
                else if (vq > hi[q]) vq = hi[q];
                x[q] = vq;
              }
            }

            for (let j = 0; j < active.length; j++)
              eff_targets[j] = x[j];
            rem_scalar = (B_R > 0) ? (x[active.length]/B_R) : 1.0;
          } else {
            for (let j = 0; j < active.length; j++)
              eff_targets[j] = active[j].raw_target;
          }

          for (let j = 0; j < active.length; j++) {
            let u = active[j];
            let tgt = eff_targets[j];
            let comp_id = next_comp_id++;
            let u_actual = 0;

            if (u.prior_sum > 0 && tgt > 0) {
              let sc = tgt/u.prior_sum;
              for (let k = 0; k < u.vs.length; k++) {
                let v_idx = u.vs[k];
                let f = u.fs[k];
                let pv = (cur_rural[v_idx] > 0) ? cur_rural[v_idx] : 0;
                let add_m = f*pv*sc;

                next_val[v_idx] += add_m;
                next_frac[v_idx] += f;
                u_actual += add_m;
                if (f >= 0.5) new_parent_id[v_idx] = comp_id;
                if (touched && add_m > 0) touched[v_idx] = 1;
              }
            } else if (u.prior_sum === 0 && tgt > 0) {
              let seed_idx = [];
              if (u.vs.length > 25 && context.fallback_hab_mask) {
                for (let k = 0; k < u.vs.length; k++) {
                  if (context.fallback_hab_mask[context.valid_indices[u.vs[k]]] === 1) seed_idx.push(k);
                }
              }
              if (seed_idx.length === 0) {
                for (let k = 0; k < u.vs.length; k++) seed_idx.push(k);
              }
              let sum_sf = 0;
              for (let k = 0; k < seed_idx.length; k++) sum_sf += u.fs[seed_idx[k]];
              let per_f = (sum_sf > 0) ? (tgt/sum_sf) : 0;
              for (let k = 0; k < seed_idx.length; k++) {
                let idx_k = seed_idx[k];
                let v_idx = u.vs[idx_k];
                let f = u.fs[idx_k];
                let add_m = f*per_f;

                next_val[v_idx] += add_m;
                u_actual += add_m;
                if (touched && add_m > 0) touched[v_idx] = 1;
              }
              for (let k = 0; k < u.vs.length; k++) {
                let v_idx = u.vs[k];
                next_frac[v_idx] += u.fs[k];
                if (u.fs[k] >= 0.5) new_parent_id[v_idx] = comp_id;
              }
            }

            let u_cov_tag = is_legacy ? 4 : Math.max(1, Math.min(3, lvl_num));
            for (let k = 0; k < u.vs.length; k++) {
              let v_cov = u.vs[k];
              if (u_cov_tag > cov_lvl[v_cov] && (cov_lvl[v_cov] !== 4 || !is_legacy))
                cov_lvl[v_cov] = u_cov_tag;
            }
            let u_err = Math.abs(u_actual - tgt)/Math.max(1.0, tgt);
            if (u_err > max_unit_rel_err) max_unit_rel_err = u_err;
            if (u_err > (max_err_by_level[lvl_key] || 0)) max_err_by_level[lvl_key] = u_err;
            total_actual_pop += u_actual;
            total_target_pop += tgt;
            scaled_units++;
            scaled_units_by_level[lvl_key] = (scaled_units_by_level[lvl_key] || 0) + 1;

            if (active_zone_of_v && zone_targets_by_id) {
              unit_stamp_records.push({
                adm_level: lvl_num,
                target_pop: tgt,
                vs: u.vs
              });
            }
          }

          parent_rem_scalar.set(pid, rem_scalar);
        });

        //Materialise level surface onto `cur_rural`
        for (let v = 0; v < n_valid; v++) {
          let nf = next_frac[v];
          let pid = parent_id_of_v[v];
          let r_sc = parent_rem_scalar.has(pid) ? parent_rem_scalar.get(pid) : 1.0;

          if (nf > 0) {
            let val_c = (nf > 1.0) ? (next_val[v]/nf) : next_val[v];
            let rem_f = Math.max(0.0, 1.0 - nf);
            let pv = (cur_rural[v] > 0) ? cur_rural[v] : 0;
            let final_v = val_c + rem_f*pv*r_sc;

            cur_rural[v] = (final_v > 0) ? Math.max(1e-8, final_v) : 0;
          } else if (r_sc !== 1.0 && cur_rural[v] > 0) {
            cur_rural[v] = Math.max(1e-8, cur_rural[v]*r_sc);
          }
        }

        if (active_zone_of_v && zone_targets_by_id && unit_stamp_records.length > 0) {
          for (let r_i = 0; r_i < unit_stamp_records.length; r_i++) {
            let rec = unit_stamp_records[r_i];
            let z_id = zone_targets_by_id.length;

            zone_targets_by_id.push({
              adm_level: rec.adm_level,
              is_subadmin: true,
              rural_target_pop: rec.target_pop,
              settled_scale: 0.0,
              target_pop: rec.target_pop
            });
            for (let k = 0; k < rec.vs.length; k++) {
              let v_idx = rec.vs[k];
              let prev_z = active_zone_of_v[v_idx];

              if (prev_z >= 0 && prev_z < orig_len) claimed_count[prev_z]++;
              active_zone_of_v[v_idx] = z_id;
            }
          }
        }

        parent_id_of_v = new_parent_id;
      }

      //Write final normalised densities back into `rural_valid`
      for (let v = 0; v < n_valid; v++)
        rural_valid[v] = cur_rural[v];

      if (active_zone_of_v && zone_targets_by_id && zone_targets_by_id.length > 0) {
        let total_zones = zone_targets_by_id.length;
        let final_cnt = new Int32Array(total_zones);
        let final_sum = new Float64Array(total_zones);

        for (let v = 0; v < n_valid; v++) {
          let z = active_zone_of_v[v];
          if (z >= 0 && z < total_zones) {
            final_cnt[z]++;
            if (rural_valid[v] > 0) final_sum[z] += rural_valid[v];
          }
        }
        for (let z = 0; z < total_zones; z++) {
          let zt = zone_targets_by_id[z];
          if (!zt || zt.target_pop === 0) continue;
          let rem = (final_cnt[z] > 0 && final_sum[z] > 0) ? final_sum[z] : -1;
          zt.rural_target_pop = rem;
          zt.target_pop = rem;
        }
      }

      //Return statement
      let finest_split_level = 0;
      if (scaled_units_by_level.adm3 > 0) finest_split_level = 3;
      else if (scaled_units_by_level.adm2 > 0) finest_split_level = 2;
      else if (scaled_units_by_level.adm1 > 0) finest_split_level = 1;

      return {
        applied: scaled_units > 0,
        cov_lvl: cov_lvl,
        finest_split_level: finest_split_level,
        max_err_by_level: max_err_by_level,
        max_unit_rel_err: max_unit_rel_err,
        rejected_groups: rejected_groups,
        rejected_homonyms: rejected_homonyms,
        scaled_units: scaled_units,
        scaled_units_by_level: scaled_units_by_level,
        total_actual_pop: total_actual_pop,
        total_target_pop: total_target_pop
      };
    }


    /**
     * Step C2: Smoothly interpolates pixel-level subadmin log-scalars across unattested annual years
     * in sparse snapshot series (`1950..1974`, e.g. `AUSTRAL`, `CASTLE`, `CENTAUR`, `MANDALA`) while
     * conserving each enclosing chapter/national zone total, eliminating 5- or 10-year strobe flashing.
     * @alias ViscountSubadminScaler.C2_interpolateSubadminAcrossSparseGaps
     *
     * @param {Object} arg0_context
     * @param {Array<number>} arg1_hyde_years
     * @param {Array<Float32Array|null>} arg2_pre_subadmin_series
     * @param {Array<Float32Array>} arg3_calibrated_series
     * @param {Array<Int32Array|null>} arg4_active_zone_series
     * @param {Array<boolean>} arg5_applied_flags
     *
     * @returns {number} Count of unattested years smoothly interpolated
     */
    static C2_interpolateSubadminAcrossSparseGaps (
      arg0_context,
      arg1_hyde_years,
      arg2_pre_subadmin_series,
      arg3_calibrated_series,
      arg4_active_zone_series,
      arg5_applied_flags,
      arg6_cov_series
    ) {
      //Convert from parameters
      let active_zone_series = arg4_active_zone_series;
      let applied_flags = arg5_applied_flags;
      let calibrated_series = arg3_calibrated_series;
      let context = arg0_context;
      let cov_series = Array.isArray(arg6_cov_series) ? arg6_cov_series : null;
      let hyde_years = arg1_hyde_years;
      let pre_series = arg2_pre_subadmin_series;

      //Guard clauses
      if (!context || !Array.isArray(hyde_years) || !Array.isArray(pre_series) || !Array.isArray(calibrated_series) || !Array.isArray(applied_flags))
        return 0;

      //Declare local instance variables
      let attested_indices = [];
      let interpolated_years = 0;
      let n_valid = context.n_valid;

      //Function body
      //Compute anchor_min_lvl separately per era (1800..1949 vs 1950..1974) so projects with historical adm2
      //and modern annual adm1 (e.g. JADE, SARAY) never discard their modern adm1 detail
      let max_lvl_hist = 0;
      let max_lvl_mod = 0;
      for (let i = 0; i < hyde_years.length; i++) {
        let yr = hyde_years[i];
        if (yr < 1800 || yr >= 1975 || !pre_series[i] || !calibrated_series[i]) continue;
        let fl = Number(applied_flags[i]);
        if (yr < 1950) {
          if (fl > max_lvl_hist) max_lvl_hist = fl;
        } else {
          if (fl > max_lvl_mod) max_lvl_mod = fl;
        }
      }
      let anchor_min_hist = (max_lvl_hist >= 2) ? 2 : ((max_lvl_hist >= 1) ? 1 : 0);
      let anchor_min_mod = (max_lvl_mod >= 2) ? 2 : ((max_lvl_mod >= 1) ? 1 : 0);
      let getMinAnchorForYear = function (arg0_yr) { return (arg0_yr < 1950) ? anchor_min_hist : anchor_min_mod; };

      for (let i = 0; i < hyde_years.length; i++) {
        let yr = hyde_years[i];
        if (yr >= 1800 && yr < 1975 && pre_series[i] && calibrated_series[i]) {
          if (Number(applied_flags[i]) >= getMinAnchorForYear(yr)) attested_indices.push(i);
        }
      }
      if (attested_indices.length === 0) {
        for (let i = 0; i < hyde_years.length; i++) {
          if (hyde_years[i] < 1975 && pre_series[i] && calibrated_series[i] && Number(applied_flags[i]) >= 0)
            attested_indices.push(i);
        }
      }
      if (attested_indices.length === 0) return 0;

      let iso_grid = this.loadIsoCountryGrid(context.root_dir);
      //Snapshot anchor rasters before mutating non-anchor years
      let orig_cal_snap = new Map();
      for (let k = 0; k < attested_indices.length; k++) {
        let ai = attested_indices[k];
        orig_cal_snap.set(ai, Float32Array.from(calibrated_series[ai]));
      }

      for (let i = 0; i < hyde_years.length; i++) {
        let yr = hyde_years[i];
        let req_lvl = getMinAnchorForYear(yr);
        let cur_lvl = Number(applied_flags[i]);
        let is_anchor = (cur_lvl >= req_lvl);

        if (yr < 1800 || yr >= 1975 || is_anchor || !pre_series[i] || !calibrated_series[i]) continue;

        let i0 = -1;
        let i1 = -1;
        for (let k = 0; k < attested_indices.length; k++) {
          let ai = attested_indices[k];
          if (hyde_years[ai] < yr) i0 = ai;
          else if (hyde_years[ai] > yr) { i1 = ai; break; }
        }
        let max_gap_yr = (yr < 1950) ? 35 : 15;
        let has_i0 = (i0 >= 0 && (yr - hyde_years[i0]) <= max_gap_yr);
        let has_i1 = (i1 >= 0 && (hyde_years[i1] - yr) <= max_gap_yr);
        //Allow short pre-onset ramp-in so onset never flashes in 1 frame
        let pre_onset_win = (yr < 1950) ? 30 : 5;
        let is_pre_onset = (!has_i0 && has_i1 && (hyde_years[i1] - yr) <= pre_onset_win);
        if (!has_i0 && !is_pre_onset) continue;

        let pre_cur = pre_series[i];
        let out_cur = calibrated_series[i];
        let has_adm1_cur = (cur_lvl === 1 && active_zone_series && active_zone_series[i]);
        let adm1_target_cur = has_adm1_cur ? Float32Array.from(out_cur) : null;
        let pre_0 = has_i0 ? pre_series[i0] : null;
        let post_0 = has_i0 ? (orig_cal_snap.get(i0) || calibrated_series[i0]) : null;
        let pre_1 = has_i1 ? pre_series[i1] : null;
        let post_1 = has_i1 ? (orig_cal_snap.get(i1) || calibrated_series[i1]) : null;
        let t = (has_i0 && has_i1) ?
          ((yr - hyde_years[i0])/Math.max(1, hyde_years[i1] - hyde_years[i0])) :
          (is_pre_onset ? Math.max(0.0, Math.min(1.0, 1.0 - (hyde_years[i1] - yr)/Math.max(1, pre_onset_win))) : 0.0);

        let grp_pre = new Map();
        let grp_post = new Map();
        let az_cur = has_adm1_cur ? active_zone_series[i] : null;

        for (let v = 0; v < n_valid; v++) {
          let base_v = pre_cur[v];
          if (!(base_v > 0)) {
            let p0 = (has_i0 && post_0[v] > 0) ? post_0[v] : 0;
            let p1 = (has_i1 && post_1[v] > 0) ? post_1[v] : p0;
            let v_lin = (has_i0 && has_i1) ? ((1.0 - t)*p0 + t*p1) : (is_pre_onset ? (t*p1) : p0);

            out_cur[v] = (v_lin > 0) ? Math.max(1e-8, v_lin) : 0;
            continue;
          }

          let r0 = has_i0 ? ((pre_0[v] > 0) ? (post_0[v]/pre_0[v]) : -1) : 1.0;
          //Hold trailing subadmin spatial refinement (`r1 = r0`) up to 1974 rather than decaying back to 1.0!
          let r1 = has_i1 ? ((pre_1[v] > 0) ? (post_1[v]/pre_1[v]) : -1) : r0;
          let new_v = base_v;

          if (r0 === 0 && r1 === 0) {
            new_v = 0;
          } else if (r0 > 0 && r1 > 0) {
            let ls0 = Math.log(Math.max(1e-4, Math.min(1e4, r0)));
            let ls1 = Math.log(Math.max(1e-4, Math.min(1e4, r1)));

            new_v = Math.max(1e-8, base_v*Math.exp((1.0 - t)*ls0 + t*ls1));
          } else if (r0 >= 0 && r1 >= 0) {
            let r_lin = (1.0 - t)*r0 + t*r1;
            new_v = (r_lin > 0) ? Math.max(1e-8, base_v*r_lin) : 0;
          } else if (r0 > 0) {
            if (has_i0 && !has_i1 && yr < 1950) {
              let decay = Math.max(0.0, 1.0 - (yr - hyde_years[i0])/35.0);
              let ls0 = Math.log(Math.max(1e-4, Math.min(1e4, r0)));
              new_v = Math.max(1e-8, base_v*Math.exp(decay*ls0));
            } else {
              new_v = Math.max(1e-8, base_v*Math.max(1e-4, Math.min(1e4, r0)));
            }
          } else if (r1 > 0) {
            new_v = Math.max(1e-8, base_v*Math.max(1e-4, Math.min(1e4, r1)));
          }

          out_cur[v] = new_v;
          //Conserve attested adm1 polygon budget when cur_lvl === 1 (e.g. POLARIS annual adm1), else sovereign ISO3 total
          let g_id = (has_adm1_cur && az_cur[v] >= 0) ?
            (2000000 + az_cur[v]) :
            (iso_grid ? iso_grid[context.valid_indices[v]] : 0);
          let ref_v = has_adm1_cur ? ((adm1_target_cur[v] > 0) ? adm1_target_cur[v] : 0) : base_v;
          grp_pre.set(g_id, (grp_pre.get(g_id) || 0) + ref_v);
          grp_post.set(g_id, (grp_post.get(g_id) || 0) + new_v);
        }

        //Conserve every adm1/ISO3 total strictly without reverting sub-provincial interpolation
        let grp_sc = new Map();
        grp_pre.forEach(function (arg0_pre, arg1_g) {
          let psum = grp_post.get(arg1_g) || 0;
          grp_sc.set(arg1_g, (psum > 0 && arg0_pre > 0) ? (arg0_pre/psum) : 1.0);
        });
        for (let v = 0; v < n_valid; v++) {
          if (!(out_cur[v] > 0)) continue;
          let g_id = (has_adm1_cur && az_cur[v] >= 0) ?
            (2000000 + az_cur[v]) :
            (iso_grid ? iso_grid[context.valid_indices[v]] : 0);
          let sc = grp_sc.get(g_id);
          if (sc !== undefined && sc !== 1.0)
            out_cur[v] = Math.max(1e-8, out_cur[v]*sc);
        }

        //Clear stale pre-interpolation legacy zone assignments so downstream pinhole conservation never reverts interpolated cells
        if (active_zone_series && active_zone_series[i])
          active_zone_series[i].fill(-1);

        interpolated_years++;
      }

      //Per-pixel unenumerated-unit gap fill (e.g. PRETA Mato Grosso/Goias/Minas Gerais pop=0 in 1840,
      //or single-province missing censuses inside an otherwise-scaled year)
      if (cov_series) {
        let pre_idx = [];
        for (let i = 0; i < hyde_years.length; i++) {
          if (hyde_years[i] >= 1700 && hyde_years[i] < 1975 && pre_series[i] && calibrated_series[i])
            pre_idx.push(i);
        }
        let m = pre_idx.length;
        if (m >= 3) {
          let left_k = new Array(m);
          let left_l = new Array(m);
          let prev_k = new Int16Array(n_valid).fill(-1);
          let prev_l = new Float32Array(n_valid);

          for (let k = 0; k < m; k++) {
            let ti = pre_idx[k];
            let cv = cov_series[ti];
            let p_arr = pre_series[ti];
            let c_arr = calibrated_series[ti];
            let lk = new Int16Array(n_valid);
            let ll = new Float32Array(n_valid);

            for (let v = 0; v < n_valid; v++) {
              if (cv && cv[v] > 0 && p_arr[v] > 0 && c_arr[v] > 0) {
                prev_k[v] = k;
                prev_l[v] = Math.max(-4.0, Math.min(4.0, Math.log(c_arr[v]/p_arr[v])));
              }
              lk[v] = prev_k[v];
              ll[v] = prev_l[v];
            }
            left_k[k] = lk;
            left_l[k] = ll;
          }

          let next_k = new Int16Array(n_valid).fill(-1);
          let next_l = new Float32Array(n_valid);

          for (let k = m - 1; k >= 0; k--) {
            let ti = pre_idx[k];
            let yr = hyde_years[ti];
            let cv = cov_series[ti];
            let p_arr = pre_series[ti];
            let c_arr = calibrated_series[ti];
            let lk = left_k[k];
            let ll = left_l[k];
            let max_gap = (yr < 1950) ? 35 : 15;
            let pre_win = (yr < 1950) ? 60 : 5;
            let mod_px = 0;
            let grp_pre = new Map();
            let grp_post = new Map();

            for (let v = 0; v < n_valid; v++) {
              if (cv && cv[v] > 0) {
                if (p_arr[v] > 0 && c_arr[v] > 0) {
                  next_k[v] = k;
                  next_l[v] = Math.max(-4.0, Math.min(4.0, Math.log(c_arr[v]/p_arr[v])));
                }
                continue;
              }
              if (!(p_arr[v] > 0)) continue;
              let ka = lk[v];
              let kb = next_k[v];
              let ok_a = (ka >= 0 && (yr - hyde_years[pre_idx[ka]]) <= max_gap);
              let ok_b = (kb >= 0 && (hyde_years[pre_idx[kb]] - yr) <= max_gap);
              let is_pre = (!ok_a && ok_b && (hyde_years[pre_idx[kb]] - yr) <= pre_win);
              let l_new = NaN;

              if (ok_a && ok_b) {
                let ya = hyde_years[pre_idx[ka]];
                let yb = hyde_years[pre_idx[kb]];
                let u = (yr - ya)/Math.max(1, yb - ya);
                l_new = (1.0 - u)*ll[v] + u*next_l[v];
              } else if (is_pre) {
                let u = Math.max(0.0, Math.min(1.0, 1.0 - (hyde_years[pre_idx[kb]] - yr)/Math.max(1, pre_win)));
                l_new = u*next_l[v];
              } else if (ok_a && yr >= 1800) {
                l_new = ll[v];
              }

              if (Number.isFinite(l_new) && Math.abs(l_new) > 1e-4) {
                c_arr[v] = Math.max(1e-8, p_arr[v]*Math.exp(l_new));
                mod_px++;
              }
            }

            if (mod_px > 0) {
              for (let v = 0; v < n_valid; v++) {
                let g_id = iso_grid ? iso_grid[context.valid_indices[v]] : 0;
                if (p_arr[v] > 0) grp_pre.set(g_id, (grp_pre.get(g_id) || 0) + p_arr[v]);
                if (c_arr[v] > 0) grp_post.set(g_id, (grp_post.get(g_id) || 0) + c_arr[v]);
              }
              let grp_sc = new Map();
              grp_pre.forEach(function (arg0_pre, arg1_g) {
                let ps = grp_post.get(arg1_g) || 0;
                grp_sc.set(arg1_g, (ps > 0 && arg0_pre > 0) ? (arg0_pre/ps) : 1.0);
              });
              for (let v = 0; v < n_valid; v++) {
                if (!(c_arr[v] > 0)) continue;
                let g_id = iso_grid ? iso_grid[context.valid_indices[v]] : 0;
                let sc = grp_sc.get(g_id);
                if (sc !== undefined && sc !== 1.0) c_arr[v] = Math.max(1e-8, c_arr[v]*sc);
              }
              if (active_zone_series && active_zone_series[ti])
                active_zone_series[ti].fill(-1);
              interpolated_years++;
            }
          }
        }
      }

      //Return statement
      return interpolated_years;
    }


    /**
     * Step C4: Smooths abrupt inter-epoch step discontinuities strictly in the within-country/chapter
     * subadmin log-multiplier field `L(v, t) = log(cal[t][v] / pre[t][v])` (leaving `pre[t][v]` and all
     * historical macro shocks untouched) whilst conserving exact enclosing sovereign ISO3 / chapter mass.
     * Eliminates administrative reorganisation & `adm1 <-> adm2` onset cliffs (`PRETA`, `POLARIS`, `AUSTRAL`,
     * `NICETHI`, `JADE`, `CENTAUR`).
     * @alias ViscountSubadminScaler.C4_smoothSubadminLogScalars
     *
     * @param {Object} arg0_context
     * @param {Array<number>} arg1_hyde_years
     * @param {Array<Float32Array|null>} arg2_pre_subadmin_series
     * @param {Array<Float32Array>} arg3_calibrated_series
     * @param {Array<Int32Array|null>} arg4_active_zone_series
     * @param {Array<Array<Object>|null>} arg5_zone_targets_series
     * @param {Array<Uint8Array|null>} [arg6_cov_series]
     *
     * @returns {number} Count of smoothed epochs
     */
    static C4_smoothSubadminLogScalars (
      arg0_context,
      arg1_hyde_years,
      arg2_pre_subadmin_series,
      arg3_calibrated_series,
      arg4_active_zone_series,
      arg5_zone_targets_series,
      arg6_cov_series,
      arg7_macro_zone_series
    ) {
      //Convert from parameters
      let active_zone_series = arg4_active_zone_series;
      let calibrated_series = arg3_calibrated_series;
      let context = arg0_context;
      let hyde_years = arg1_hyde_years;
      let macro_zone_series = Array.isArray(arg7_macro_zone_series) ? arg7_macro_zone_series : null;
      let pre_series = arg2_pre_subadmin_series;
      let zone_targets_series = arg5_zone_targets_series;

      //Guard clauses
      if (!context || !Array.isArray(hyde_years) || !Array.isArray(pre_series) || !Array.isArray(calibrated_series))
        return 0;

      //Declare local instance variables
      let iso_grid = this.loadIsoCountryGrid(context.root_dir);
      let n_valid = context.n_valid;
      let pre_idx = [];

      for (let t = 0; t < hyde_years.length; t++) {
        if (hyde_years[t] >= -200 && hyde_years[t] < 1975 && pre_series[t] && calibrated_series[t])
          pre_idx.push(t);
      }
      let m = pre_idx.length;
      if (m < 3) return 0;

      //Precompute log-multiplier series `L[k][v] = log(cal / pre)` and detect cliff pixels
      let l_series = new Array(m);
      let has_l = new Array(m);
      let orig_sum_by_k = new Array(m);

      for (let k = 0; k < m; k++) {
        let ti = pre_idx[k];
        let p_arr = pre_series[ti];
        let c_arr = calibrated_series[ti];
        let lk = new Float32Array(n_valid);
        let hk = new Uint8Array(n_valid);

        for (let v = 0; v < n_valid; v++) {
          if (p_arr[v] > 0 && c_arr[v] > 0) {
            lk[v] = Math.max(-4.0, Math.min(4.0, Math.log(c_arr[v]/p_arr[v])));
            hk[v] = 1;
          }
        }
        l_series[k] = lk;
        has_l[k] = hk;
      }

      //Identify (k, v) slots touching an abrupt subadmin multiplier jump
      let active_mask = new Array(m);
      let any_hit = false;
      for (let k = 0; k < m; k++) active_mask[k] = new Uint8Array(n_valid);

      for (let k = 1; k < m; k++) {
        let dt = hyde_years[pre_idx[k]] - hyde_years[pre_idx[k - 1]];
        let tau = (dt <= 5) ? Math.log(1.12) : Math.log(1.18);
        let lk0 = l_series[k - 1];
        let lk1 = l_series[k];
        let hk0 = has_l[k - 1];
        let hk1 = has_l[k];
        let half_w = (dt <= 10) ? 4 : 2;

        for (let v = 0; v < n_valid; v++) {
          if (hk0[v] === 0 || hk1[v] === 0) continue;
          if (Math.abs(lk1[v] - lk0[v]) > tau) {
            let k_lo = Math.max(0, k - half_w);
            let k_hi = Math.min(m - 1, k + half_w);
            for (let kk = k_lo; kk <= k_hi; kk++) active_mask[kk][v] = 1;
            any_hit = true;
          }
        }
      }
      if (!any_hit) return 0;

      //Record exact pre-smoothing per-group totals on epochs that will be modified
      let touched_epochs = new Uint8Array(m);
      for (let k = 0; k < m; k++) {
        let am = active_mask[k];
        for (let v = 0; v < n_valid; v++) {
          if (am[v]) { touched_epochs[k] = 1; break; }
        }
        if (touched_epochs[k]) {
          let ti = pre_idx[k];
          let yr = hyde_years[ti];
          let c_arr = calibrated_series[ti];
          let az = active_zone_series ? active_zone_series[ti] : null;
          let m_az = (macro_zone_series && macro_zone_series[ti]) ? macro_zone_series[ti] : az;
          let g_map = new Map();

          for (let v = 0; v < n_valid; v++) {
            if (!(c_arr[v] > 0)) continue;
            let gid = (yr >= 1800 && iso_grid) ?
              iso_grid[context.valid_indices[v]] :
              ((m_az && m_az[v] >= 0) ? (2000000 + m_az[v]) : (iso_grid ? iso_grid[context.valid_indices[v]] : 0));
            g_map.set(gid, (g_map.get(gid) || 0) + c_arr[v]);
          }
          orig_sum_by_k[k] = g_map;
        }
      }

      //7 passes of local time-weighted Gaussian smoothing strictly on cliff-affected (k, v) entries
      for (let pass = 0; pass < 7; pass++) {
        let next_l = new Array(m);
        for (let k = 0; k < m; k++) next_l[k] = Float32Array.from(l_series[k]);

        for (let k = 0; k < m; k++) {
          if (!touched_epochs[k]) continue;
          let yr_k = hyde_years[pre_idx[k]];
          let am = active_mask[k];
          let hk = has_l[k];
          let dt_l = (k > 0) ? (yr_k - hyde_years[pre_idx[k - 1]]) : 10;
          let dt_r = (k + 1 < m) ? (hyde_years[pre_idx[k + 1]] - yr_k) : dt_l;
          let sigma = Math.max(1.0, Math.min(dt_l, dt_r)*1.6);
          let inv_2s2 = 0.5/(sigma*sigma);
          let k_lo = Math.max(0, k - 4);
          let k_hi = Math.min(m - 1, k + 4);
          let w_k = [];

          for (let kk = k_lo; kk <= k_hi; kk++) {
            let dy = hyde_years[pre_idx[kk]] - yr_k;
            w_k.push(Math.exp(-(dy*dy)*inv_2s2));
          }

          let dst = next_l[k];
          for (let v = 0; v < n_valid; v++) {
            if (!am[v] || !hk[v]) continue;
            let acc = 0;
            let wsum = 0;
            for (let kk = k_lo; kk <= k_hi; kk++) {
              if (!has_l[kk][v]) continue;
              let wt = w_k[kk - k_lo];
              acc += wt*l_series[kk][v];
              wsum += wt;
            }
            if (wsum > 0) dst[v] = acc/wsum;
          }
        }
        l_series = next_l;
      }

      //Materialise smoothed subadmin multipliers and conserve exact enclosing group totals
      let smoothed_epochs = 0;
      for (let k = 0; k < m; k++) {
        if (!touched_epochs[k]) continue;
        let ti = pre_idx[k];
        let yr = hyde_years[ti];
        let am = active_mask[k];
        let hk = has_l[k];
        let lk = l_series[k];
        let p_arr = pre_series[ti];
        let c_arr = calibrated_series[ti];
        let az = active_zone_series ? active_zone_series[ti] : null;
        let m_az = (macro_zone_series && macro_zone_series[ti]) ? macro_zone_series[ti] : az;
        let pre_g = orig_sum_by_k[k];
        let post_g = new Map();

        for (let v = 0; v < n_valid; v++) {
          if (am[v] && hk[v] && p_arr[v] > 0)
            c_arr[v] = Math.max(1e-8, p_arr[v]*Math.exp(lk[v]));
          if (c_arr[v] > 0) {
            let gid = (yr >= 1800 && iso_grid) ?
              iso_grid[context.valid_indices[v]] :
              ((m_az && m_az[v] >= 0) ? (2000000 + m_az[v]) : (iso_grid ? iso_grid[context.valid_indices[v]] : 0));
            post_g.set(gid, (post_g.get(gid) || 0) + c_arr[v]);
          }
        }

        let g_sc = new Map();
        if (pre_g) {
          pre_g.forEach(function (arg0_pre, arg1_g) {
            let ps = post_g.get(arg1_g) || 0;
            g_sc.set(arg1_g, (ps > 0 && arg0_pre > 0) ? (arg0_pre/ps) : 1.0);
          });
        }
        for (let v = 0; v < n_valid; v++) {
          if (!(c_arr[v] > 0)) continue;
          let gid = (yr >= 1800 && iso_grid) ?
            iso_grid[context.valid_indices[v]] :
            ((m_az && m_az[v] >= 0) ? (2000000 + m_az[v]) : (iso_grid ? iso_grid[context.valid_indices[v]] : 0));
          let sc = g_sc.get(gid);
          if (sc !== undefined && sc !== 1.0) c_arr[v] = Math.max(1e-8, c_arr[v]*sc);
        }

        if (az && zone_targets_series && Array.isArray(zone_targets_series[ti])) {
          let zts = zone_targets_series[ti];
          let f_cnt = new Int32Array(zts.length);
          let f_sum = new Float64Array(zts.length);
          for (let v = 0; v < n_valid; v++) {
            let z = az[v];
            if (z >= 0 && z < zts.length) {
              f_cnt[z]++;
              if (c_arr[v] > 0) f_sum[z] += c_arr[v];
            }
          }
          for (let z = 0; z < zts.length; z++) {
            if (!zts[z] || zts[z].target_pop === 0) continue;
            let rem = (f_cnt[z] > 0 && f_sum[z] > 0) ? f_sum[z] : -1;
            zts[z].rural_target_pop = rem;
            zts[z].target_pop = rem;
          }
        }
        smoothed_epochs++;
      }

      //Return statement
      return smoothed_epochs;
    }

    /**
     * Step C3: Clamps isolated single-epoch inter-census subadmin multiplier spikes/drops (`1800-1974`)
     * against bracketing censuses using tight low-density tolerances while conserving ISO3 totals
     * and keeping active zone targets synchronised for downstream pinhole infill.
     * @alias ViscountSubadminScaler.C3_despikeSubadminTransients
     *
     * @param {Object} arg0_context
     * @param {Array<number>} arg1_hyde_years
     * @param {Array<Float32Array|null>} arg2_pre_subadmin_series
     * @param {Array<Float32Array>} arg3_calibrated_series
     * @param {Array<Int32Array|null>} arg4_active_zone_series
     * @param {Array<Array<Object>|null>} arg5_zone_targets_series
     * @param {Array<number>} arg6_applied_flags
     *
     * @returns {number} Count of despiked interior epochs
     */
    static C3_despikeSubadminTransients (
      arg0_context,
      arg1_hyde_years,
      arg2_pre_subadmin_series,
      arg3_calibrated_series,
      arg4_active_zone_series,
      arg5_zone_targets_series,
      arg6_applied_flags
    ) {
      //Convert from parameters
      let active_zone_series = arg4_active_zone_series;
      let applied_flags = arg6_applied_flags;
      let calibrated_series = arg3_calibrated_series;
      let context = arg0_context;
      let hyde_years = arg1_hyde_years;
      let pre_series = arg2_pre_subadmin_series;
      let zone_targets_series = arg5_zone_targets_series;

      //Guard clauses
      if (!context || !Array.isArray(hyde_years) || !Array.isArray(pre_series) || !Array.isArray(calibrated_series) || !Array.isArray(applied_flags))
        return 0;

      //Declare local instance variables
      let anchors = [];
      let despiked_epochs = 0;
      let has_split_anchors = false;
      let iso_grid = this.loadIsoCountryGrid(context.root_dir);
      let n_valid = context.n_valid;

      //Function body
      for (let i = 0; i < hyde_years.length; i++) {
        if (hyde_years[i] >= 1950 && hyde_years[i] < 1975 && Number(applied_flags[i]) >= 1 && pre_series[i] && calibrated_series[i]) {
          has_split_anchors = true;
          break;
        }
      }
      for (let i = 0; i < hyde_years.length; i++) {
        let yr = hyde_years[i];
        if (yr >= 1975 || !pre_series[i] || !calibrated_series[i]) continue;
        let is_anchor = (yr < 1950) ?
          (Number(applied_flags[i]) >= 0) :
          (has_split_anchors ? (Number(applied_flags[i]) >= 1) : (Number(applied_flags[i]) >= 0));
        if (is_anchor) anchors.push(i);
      }
      if (anchors.length < 3) return 0;

      let orig_cal = [];
      for (let k = 0; k < anchors.length; k++)
        orig_cal.push(Float32Array.from(calibrated_series[anchors[k]]));

      let tau_high = Math.log(1.30);
      let tau_low = Math.log(1.20);
      let tau_s_high = Math.log(1.60);
      let tau_s_low = Math.log(1.35);

      for (let k = 1; k < anchors.length - 1; k++) {
        let ia = anchors[k - 1];
        let ib = anchors[k];
        let ic = anchors[k + 1];
        let yr_b = hyde_years[ib];
        let max_dt = (yr_b <= 1700) ? 250 : ((yr_b <= 1950) ? 25 : 5);

        if ((yr_b - hyde_years[ia]) > max_dt || (hyde_years[ic] - yr_b) > max_dt) continue;

        let c0_arr = orig_cal[k - 1];
        let c1_arr = orig_cal[k];
        let c2_arr = orig_cal[k + 1];
        let grp_after = new Map();
        let grp_before = new Map();
        let out_arr = calibrated_series[ib];
        let p0_arr = pre_series[ia];
        let p1_arr = pre_series[ib];
        let p2_arr = pre_series[ic];
        let t0_map = new Map();
        let t1_map = new Map();
        let t2_map = new Map();
        let touched_px = 0;

        for (let v = 0; v < n_valid; v++) {
          let g_id = iso_grid ? iso_grid[context.valid_indices[v]] : 0;
          if (c0_arr[v] > 0) t0_map.set(g_id, (t0_map.get(g_id) || 0) + c0_arr[v]);
          if (c1_arr[v] > 0) t1_map.set(g_id, (t1_map.get(g_id) || 0) + c1_arr[v]);
          if (c2_arr[v] > 0) t2_map.set(g_id, (t2_map.get(g_id) || 0) + c2_arr[v]);
        }

        for (let v = 0; v < n_valid; v++) {
          let c0 = c0_arr[v];
          let c1 = c1_arr[v];
          let c2 = c2_arr[v];
          let g_id = iso_grid ? iso_grid[context.valid_indices[v]] : 0;
          let new_v = c1;
          let p0 = p0_arr[v];
          let p1 = p1_arr[v];
          let p2 = p2_arr[v];

          if (p1 > 0 && p0 > 0 && p2 > 0 && c0 > 0 && c2 > 0) {
            let l0 = Math.log(Math.max(1e-4, Math.min(1e4, c0/p0)));
            let l2 = Math.log(Math.max(1e-4, Math.min(1e4, c2/p2)));
            let l_hi = Math.max(l0, l2);
            let l_lo = Math.min(l0, l2);

            if (c1 <= 0) {
              new_v = Math.max(1e-8, p1*Math.exp(0.5*(l0 + l2)));
              touched_px++;
            } else {
              let l1 = Math.log(Math.max(1e-4, Math.min(1e4, c1/p1)));
              let tau = (p1 < 5.0) ? tau_low : tau_high;

              if (l1 < l_lo - tau) {
                new_v = Math.max(1e-8, p1*Math.exp(l_lo - tau));
                touched_px++;
              } else if (l1 > l_hi + tau) {
                new_v = Math.max(1e-8, p1*Math.exp(l_hi + tau));
                touched_px++;
              }
            }
          }

          //Also clamp isolated single-epoch raw kriging share dropouts/spikes against bracketing censuses
          let t0_val = t0_map.get(g_id) || 0;
          let t1_val = t1_map.get(g_id) || 0;
          let t2_val = t2_map.get(g_id) || 0;
          if (t0_val > 0 && t1_val > 0 && t2_val > 0 && c0 > 0 && c2 > 0) {
            let s0 = Math.log(Math.max(1e-12, c0/t0_val));
            let s2 = Math.log(Math.max(1e-12, c2/t2_val));
            let s_hi = Math.max(s0, s2);
            let s_lo = Math.min(s0, s2);
            let tau_s = (Math.max(c0, c2) < 5.0) ? tau_s_low : tau_s_high;

            if (new_v <= 0 && Math.min(c0, c2) >= 0.05) {
              new_v = Math.max(1e-8, t1_val*Math.exp(0.5*(s0 + s2)));
              touched_px++;
            } else if (new_v > 0) {
              let s1 = Math.log(Math.max(1e-12, new_v/t1_val));
              if (s1 < s_lo - tau_s) {
                new_v = Math.max(1e-8, t1_val*Math.exp(s_lo - tau_s));
                touched_px++;
              } else if (s1 > s_hi + tau_s) {
                new_v = Math.max(1e-8, t1_val*Math.exp(s_hi + tau_s));
                touched_px++;
              }
            }
          }

          out_arr[v] = new_v;
          if (c1 > 0) grp_before.set(g_id, (grp_before.get(g_id) || 0) + c1);
          if (new_v > 0) grp_after.set(g_id, (grp_after.get(g_id) || 0) + new_v);
        }

        if (touched_px > 0) {
          let dt_span = Math.max(1, hyde_years[ic] - hyde_years[ia]);
          let w_frac = (hyde_years[ib] - hyde_years[ia])/dt_span;
          let grp_sc = new Map();

          grp_before.forEach(function (arg0_pre, arg1_g) {
            let post_s = grp_after.get(arg1_g) || 0;
            let t0_g = t0_map.get(arg1_g) || 0;
            let t2_g = t2_map.get(arg1_g) || 0;
            let target_g = arg0_pre;

            //When an entire sovereign/ISO group experiences a single-year A->B->A glitch (>25% vs bracketing anchor trend,
            //such as NICETHI 1960 Burkina Faso / Cote d'Ivoire), conserve the interpolated bracket trend rather than reverting!
            if (t0_g > 0 && t2_g > 0 && arg0_pre > 0) {
              let exp_g = Math.exp((1.0 - w_frac)*Math.log(t0_g) + w_frac*Math.log(t2_g));
              if (Math.abs(Math.log(arg0_pre/exp_g)) > Math.log(1.25))
                target_g = exp_g;
            }
            grp_sc.set(arg1_g, (post_s > 0 && target_g > 0) ? (target_g/post_s) : 1.0);
          });
          for (let v = 0; v < n_valid; v++) {
            if (!(out_arr[v] > 0)) continue;
            let g_id = iso_grid ? iso_grid[context.valid_indices[v]] : 0;
            let sc = grp_sc.get(g_id);
            if (sc !== undefined && sc !== 1.0)
              out_arr[v] = Math.max(1e-8, out_arr[v]*sc);
          }

          if (active_zone_series && active_zone_series[ib] && zone_targets_series && Array.isArray(zone_targets_series[ib])) {
            let az = active_zone_series[ib];
            let zts = zone_targets_series[ib];
            let final_cnt = new Int32Array(zts.length);
            let final_sum = new Float64Array(zts.length);

            for (let v = 0; v < n_valid; v++) {
              let z = az[v];
              if (z >= 0 && z < zts.length) {
                final_cnt[z]++;
                if (out_arr[v] > 0) final_sum[z] += out_arr[v];
              }
            }
            for (let z = 0; z < zts.length; z++) {
              let zt = zts[z];
              if (!zt || zt.target_pop === 0) continue;
              let rem = (final_cnt[z] > 0 && final_sum[z] > 0) ? final_sum[z] : -1;
              zt.rural_target_pop = rem;
              zt.target_pop = rem;
            }
          }
          despiked_epochs++;
        }
      }

      //Second pass: clamp isolated 2-consecutive-epoch subadmin transients (`ia, ib1, ib2, ic`) with ISO3 mass conservation
      let tau2 = Math.log(1.40);
      for (let k = 1; k < anchors.length - 2; k++) {
        let ia = anchors[k - 1];
        let ib1 = anchors[k];
        let ib2 = anchors[k + 1];
        let ic = anchors[k + 2];
        let yr_b1 = hyde_years[ib1];
        let max_span2 = (yr_b1 < 1700) ? 450 : ((yr_b1 < 1950) ? 45 : 10);
        if (yr_b1 < 0 || (hyde_years[ic] - hyde_years[ia]) > max_span2) continue;

        let c0_arr = calibrated_series[ia];
        let c1_arr = calibrated_series[ib1];
        let c2_arr = calibrated_series[ib2];
        let c3_arr = calibrated_series[ic];
        let p0_arr = pre_series[ia];
        let p1_arr = pre_series[ib1];
        let p2_arr = pre_series[ib2];
        let p3_arr = pre_series[ic];
        let g1_pre = new Map();
        let g1_post = new Map();
        let g2_pre = new Map();
        let g2_post = new Map();
        let t_mod = 0;

        for (let v = 0; v < n_valid; v++) {
          let gid = iso_grid ? iso_grid[context.valid_indices[v]] : 0;
          if (c1_arr[v] > 0) g1_pre.set(gid, (g1_pre.get(gid) || 0) + c1_arr[v]);
          if (c2_arr[v] > 0) g2_pre.set(gid, (g2_pre.get(gid) || 0) + c2_arr[v]);
          if (p0_arr[v] > 0 && p1_arr[v] > 0 && p2_arr[v] > 0 && p3_arr[v] > 0 && c0_arr[v] > 0 && c1_arr[v] > 0 && c2_arr[v] > 0 && c3_arr[v] > 0) {
            let l0 = Math.log(Math.max(1e-4, Math.min(1e4, c0_arr[v]/p0_arr[v])));
            let l1 = Math.log(Math.max(1e-4, Math.min(1e4, c1_arr[v]/p1_arr[v])));
            let l2 = Math.log(Math.max(1e-4, Math.min(1e4, c2_arr[v]/p2_arr[v])));
            let l3 = Math.log(Math.max(1e-4, Math.min(1e4, c3_arr[v]/p3_arr[v])));
            let l_lo = Math.min(l0, l3);
            let l_hi = Math.max(l0, l3);

            if (l1 < l_lo - tau2 && l2 < l_lo - tau2) {
              c1_arr[v] = Math.max(1e-8, p1_arr[v]*Math.exp(l_lo - tau2));
              c2_arr[v] = Math.max(1e-8, p2_arr[v]*Math.exp(l_lo - tau2));
              t_mod++;
            } else if (l1 > l_hi + tau2 && l2 > l_hi + tau2) {
              c1_arr[v] = Math.max(1e-8, p1_arr[v]*Math.exp(l_hi + tau2));
              c2_arr[v] = Math.max(1e-8, p2_arr[v]*Math.exp(l_hi + tau2));
              t_mod++;
            }
          }
          if (c1_arr[v] > 0) g1_post.set(gid, (g1_post.get(gid) || 0) + c1_arr[v]);
          if (c2_arr[v] > 0) g2_post.set(gid, (g2_post.get(gid) || 0) + c2_arr[v]);
        }
        if (t_mod > 0) {
          let sc1 = new Map();
          let sc2 = new Map();
          g1_pre.forEach((arg0_v, arg1_g) => { let p = g1_post.get(arg1_g) || 0; sc1.set(arg1_g, (p > 0 && arg0_v > 0) ? arg0_v/p : 1.0); });
          g2_pre.forEach((arg0_v, arg1_g) => { let p = g2_post.get(arg1_g) || 0; sc2.set(arg1_g, (p > 0 && arg0_v > 0) ? arg0_v/p : 1.0); });
          for (let v = 0; v < n_valid; v++) {
            let gid = iso_grid ? iso_grid[context.valid_indices[v]] : 0;
            if (c1_arr[v] > 0) { let s = sc1.get(gid); if (s !== undefined && s !== 1.0) c1_arr[v] = Math.max(1e-8, c1_arr[v]*s); }
            if (c2_arr[v] > 0) { let s = sc2.get(gid); if (s !== undefined && s !== 1.0) c2_arr[v] = Math.max(1e-8, c2_arr[v]*s); }
          }
          despiked_epochs++;
        }
      }

      //Return statement
      return despiked_epochs;
    }

    /**
     * Clears in-memory discovery and snapshot LRU caches so rebuilt subadmin rasters are reloaded.
     * @alias ViscountSubadminScaler.clearCaches
     */
    static clearCaches () {
      //Function body
      global._viscount_subadmin_discovery_cache = new Map();
      global._viscount_subadmin_snapshot_lru = new Map();
    }

    /**
     * Step D: Collects strictly disjoint Stage B areal mask stamps across `adm3 > adm2 > adm1`
     * (or legacy root fallback), appending deterministic level-aware cache-signature tags.
     * @alias ViscountSubadminScaler.D_collectStampsForProjectYear
     *
     * @param {Object} arg0_proj
     * @param {number} arg1_year
     * @param {string} [arg2_root_dir]
     * @param {Uint8Array|null} [arg3_owner_z_grid]
     *
     * @returns {{ sig_tag: string, stamps: Array<{ label: string, pixels: Array<number> }> }}
     */
    static D_collectStampsForProjectYear (arg0_proj, arg1_year, arg2_root_dir, arg3_owner_z_grid) {
      //Convert from parameters
      let owner_z_grid = arg3_owner_z_grid || null;
      let proj = arg0_proj || {};
      let root_dir = arg2_root_dir || proj.root_dir || process.cwd();
      let year = Number(arg1_year);

      //Declare local instance variables
      let project_dir = this.resolveProjectDirFromContext({ manifest_dir: proj.manifest_dir, project_dir: proj.project_dir, root_dir: root_dir, key: proj.key });
      let proj_z = Number(proj.z_priority || 0);
      let sig_tag = "";
      let snaps = this.B_loadSubadminHierarchyForYear(project_dir, year);
      let stamps = [];

      //Guard clauses
      if (!snaps || snaps.length === 0) return { sig_tag: sig_tag, stamps: stamps };

      //Function body
      let buckets = { 0: [], 1: [], 2: [], 3: [] };
      let claimed_px = new Uint8Array(snaps[0].width*snaps[0].height);

      for (let s_i = 0; s_i < snaps.length; s_i++) {
        let snap = snaps[s_i];
        let lvl_tag = (snap.adm_level === "legacy") ? 0 : Number(snap.adm_level || 1);
        let unit_ids = Array.from(snap.unit_pixels.keys()).sort(function (arg0_a, arg1_b) { return arg0_a - arg1_b; });

        for (let i = 0; i < unit_ids.length; i++) {
          let uid = unit_ids[i];
          let u = snap.unit_by_id.get(uid);
          let raw_px = snap.unit_pixels.get(uid) || [];
          if (!u || raw_px.length === 0) continue;
          if (!this.isUnitPopulationScalable(u)) continue;

          let px_arr = [];
          for (let k = 0; k < raw_px.length; k++) {
            let p_idx = raw_px[k];
            if (claimed_px[p_idx]) continue;
            if (owner_z_grid && proj_z > 0 && owner_z_grid[p_idx] !== proj_z) continue;
            px_arr.push(p_idx);
          }
          if (px_arr.length === 0) continue;

          for (let k = 0; k < px_arr.length; k++) claimed_px[px_arr[k]] = 1;
          buckets[lvl_tag].push({
            adm_level: lvl_tag,
            full_entity_population: (u.full_entity_population !== undefined) ? Number(u.full_entity_population) : null,
            label: `V:${proj.key}:SUBADMIN_${year}:L${lvl_tag}:${uid}`,
            linked_entity_id: u.linked_entity_id ? String(u.linked_entity_id) : null,
            pixels: px_arr,
            split_across_regions: Array.isArray(u.split_across_regions) ? u.split_across_regions.slice() : null
          });
        }
      }

      //Emit stamps coarsest-to-finest (disjoint by claimed_px; finer stamps last as extra guard)
      let emit_order = [0, 1, 2, 3];
      for (let i = 0; i < emit_order.length; i++) {
        let b = buckets[emit_order[i]];
        for (let x = 0; x < b.length; x++) stamps.push(b[x]);
      }
      if (stamps.length > 0)
        sig_tag = `SUB_${proj.key}_${year}_L3_${buckets[3].length}_L2_${buckets[2].length}_L1_${buckets[1].length}_LG_${buckets[0].length}`;

      //Return statement
      return { sig_tag: sig_tag, stamps: stamps };
    }

    /**
     * Step E: Verifies gracefully split cross-boundary sub-administrative entities across Viscount macro-regions,
     * namespaced per `(adm_level, linked_entity_id)`.
     * @alias ViscountSubadminScaler.E_collectLinkedSplitEntities
     *
     * @param {string} arg0_root_dir
     * @param {number} arg1_year
     * @param {Array<string>} [arg2_project_keys]
     *
     * @returns {{ errors: Array<string>, linked_entities: Map<string, Object> }}
     */
    static E_collectLinkedSplitEntities (arg0_root_dir, arg1_year, arg2_project_keys) {
      //Convert from parameters
      let project_keys = Array.isArray(arg2_project_keys) && arg2_project_keys.length > 0 ?
        arg2_project_keys : ["HANDBOOK", "SARAY", "NICETHI", "PRETA", "QUIPU"];
      let root_dir = String(arg0_root_dir || process.cwd());
      let year = Number(arg1_year);

      //Declare local instance variables
      let errors = [];
      let linked_entities = new Map();

      //Function body
      for (let i = 0; i < project_keys.length; i++) {
        let pkey = String(project_keys[i]).toUpperCase();
        let pdir = path.join(root_dir, "histmap/1.data_raw/population_regional", pkey);
        let snaps = this.B_loadSubadminHierarchyForYear(pdir, year);
        for (let s_i = 0; s_i < snaps.length; s_i++) {
          let snap = snaps[s_i];
          let lvl_tag = (snap.adm_level === "legacy") ? "L0" : `L${snap.adm_level}`;
          snap.unit_by_id.forEach(function (arg0_unit, arg1_uid) {
            let lid_raw = arg0_unit && arg0_unit.linked_entity_id ? String(arg0_unit.linked_entity_id) : "";
            if (!lid_raw) return;
            let lid = `${lvl_tag}::${lid_raw}`;

            let px_arr = snap.unit_pixels.get(arg1_uid) || [];
            if (!linked_entities.has(lid)) {
              linked_entities.set(lid, {
                adm_level: snap.adm_level,
                expected_regions: Array.isArray(arg0_unit.split_across_regions) ? arg0_unit.split_across_regions.slice() : [],
                full_entity_population: (arg0_unit.full_entity_population !== undefined && arg0_unit.full_entity_population !== null) ?
                  Number(arg0_unit.full_entity_population) : null,
                linked_entity_id: lid,
                pieces: []
              });
            }
            linked_entities.get(lid).pieces.push({
              pixels: px_arr,
              population: (arg0_unit.population !== undefined && arg0_unit.population !== null) ?
                Number(arg0_unit.population) : null,
              region: pkey,
              split_share: Number(arg0_unit.split_share || 0),
              unit_id: arg1_uid,
              unit_name: String(arg0_unit.name || arg0_unit.unit_name || "")
            });
          });
        }
      }

      linked_entities.forEach(function (arg0_ent, arg1_lid) {
        let has_finite_pop = false;
        let pieces = arg0_ent.pieces;
        let pop_sum = 0;
        let seen_px = new Set();
        let seen_regs = new Set();
        let share_sum = 0;

        for (let i = 0; i < pieces.length; i++) {
          let pc = pieces[i];
          seen_regs.add(pc.region);
          share_sum += pc.split_share;
          if (pc.population !== null && Number.isFinite(pc.population)) {
            pop_sum += pc.population;
            has_finite_pop = true;
          }
          for (let x = 0; x < pc.pixels.length; x++) {
            let p_idx = pc.pixels[x];
            if (seen_px.has(p_idx)) {
              errors.push(`[SPLIT_OVERLAP] ${arg1_lid} shares pixel ${p_idx} across macro-regions.`);
              break;
            }
            seen_px.add(p_idx);
          }
        }

        for (let i = 0; i < arg0_ent.expected_regions.length; i++) {
          let exp_r = String(arg0_ent.expected_regions[i]).toUpperCase();
          if (!seen_regs.has(exp_r))
            errors.push(`[SPLIT_MISSING_PIECE] ${arg1_lid} (${year}) expects ${exp_r} in split_across_regions.`);
        }
        if (Math.abs(share_sum - 1.0) > 1e-2)
          errors.push(`[SPLIT_SHARE] ${arg1_lid} (${year}) split_share sum=${share_sum.toFixed(4)} != 1.0.`);
        if (arg0_ent.full_entity_population !== null && Number.isFinite(arg0_ent.full_entity_population) && has_finite_pop) {
          let tol = Math.max(2.0, arg0_ent.full_entity_population*1e-3);
          if (Math.abs(pop_sum - arg0_ent.full_entity_population) > tol)
            errors.push(`[SPLIT_MASS] ${arg1_lid} (${year}) sum(population)=${pop_sum} != full_entity_population=${arg0_ent.full_entity_population}.`);
        }
      });

      //Return statement
      return { errors: errors, linked_entities: linked_entities };
    }

    /**
     * Step F: Writes discrete scanline Stage A sub-administrative mass-conservation audit JSONs
     * to `_shared/subadmin/subadmin_mass_conservation_audit.json` (with `_shared/subadmin` fallback)
     * and mirrors into any existing domain `config/subadmin_mass_conservation_audit.json`.
     * @alias ViscountSubadminScaler.F_writeMassConservationAudit
     *
     * @param {string} arg0_project_dir
     * @param {Object} arg1_year_stats
     *
     * @returns {Object|null}
     */
    static F_writeMassConservationAudit (arg0_project_dir, arg1_year_stats) {
      //Convert from parameters
      let project_dir = String(arg0_project_dir || "");
      let year_stats = (arg1_year_stats && typeof arg1_year_stats === "object") ? arg1_year_stats : {};

      //Declare local instance variables
      let legacy_hgis_dir = path.join(project_dir, "_shared/subadmin");
      let primary_hgis_dir = path.join(project_dir, "_shared/subadmin");
      let hgis_dir = fs.existsSync(primary_hgis_dir) ? primary_hgis_dir : legacy_hgis_dir;
      let shared_dir = path.join(project_dir, "_shared");
      let yr_keys = Object.keys(year_stats).map(Number).filter(Number.isFinite).sort(function (arg0_a, arg1_b) { return arg0_a - arg1_b; });

      //Guard clauses
      if (!project_dir || !fs.existsSync(hgis_dir) || yr_keys.length === 0) return null;

      //Function body
      let sample_years = {};
      let worst_unit_rel_err = 0;

      for (let i = 0; i < yr_keys.length; i++) {
        let yr = yr_keys[i];
        let st = year_stats[yr];
        if (!st) continue;
        let u_err = Number(st.max_unit_rel_err) || 0;

        if (u_err > worst_unit_rel_err) worst_unit_rel_err = u_err;
        if (yr % 100 === 0 || yr === 1750 || yr === 1790 || yr === 1820 || yr === 1850 || yr === 1955 || yr === 1970 || yr === 1980 || yr === 2020) {
          sample_years[String(yr)] = {
            active_units: Number(st.scaled_units) || 0,
            max_unit_rel_err: Number(u_err.toExponential(3)),
            scaled_units_by_level: st.scaled_units_by_level || {},
            total_actual_pop: Math.round(Number(st.total_actual_pop) || 0),
            total_target_pop: Math.round(Number(st.total_target_pop) || 0)
          };
        }
      }

      let audit_out = {
        generated_at_gmt0: new Date().toISOString(),
        mass_conservation_passed: (worst_unit_rel_err <= 1e-4),
        sample_years: sample_years,
        scaling_mode: "discrete_scanline",
        scaling_order: "chapter_then_topdown_normalised_adm1_to_adm3",
        worst_unit_rel_err: Number(worst_unit_rel_err.toExponential(3)),
        years_scaled: yr_keys.length
      };
      let json_str = JSON.stringify(audit_out, null, 2);

      fs.writeFileSync(path.join(hgis_dir, "subadmin_mass_conservation_audit.json"), json_str);
      if (fs.existsSync(shared_dir)) {
        let subdirs = fs.readdirSync(shared_dir);
        for (let i = 0; i < subdirs.length; i++) {
          let d_name = subdirs[i];
          if (!d_name.startsWith("sites_")) continue;
          let cand_audit = path.join(shared_dir, d_name, "config/subadmin_mass_conservation_audit.json");
          if (fs.existsSync(cand_audit)) fs.writeFileSync(cand_audit, json_str);
        }
      }

      //Return statement
      return audit_out;
    }

    /**
     * Merges uncovered sub-administrative zone ownership (`sub_az[v] >= 0`) into a higher-level
     * `active_zone_of_v` / `zone_targets` pair after bottom-up delegate calibration.
     * @alias ViscountSubadminScaler.G_mergeResidualSubadminZones
     *
     * @param {Int32Array} arg0_active_zone_of_v
     * @param {Array<Object>} arg1_zone_targets
     * @param {Float32Array} arg2_calibrated
     * @param {Int32Array} arg3_sub_az
     * @param {Array<Object>} arg4_sub_zt
     *
     * @returns {number} Count of merged residual subadmin zones
     */
    static G_mergeResidualSubadminZones (arg0_active_zone_of_v, arg1_zone_targets, arg2_calibrated, arg3_sub_az, arg4_sub_zt) {
      //Convert from parameters
      let active_zone_of_v = arg0_active_zone_of_v;
      let calibrated = arg2_calibrated;
      let sub_az = arg3_sub_az;
      let sub_zt = arg4_sub_zt;
      let zone_targets = arg1_zone_targets;

      //Guard clauses
      if (!active_zone_of_v || !Array.isArray(zone_targets) || !calibrated || !sub_az || !Array.isArray(sub_zt) || sub_zt.length === 0)
        return 0;

      //Declare local instance variables
      let n_sub = sub_zt.length;
      let n_valid = Math.min(active_zone_of_v.length, sub_az.length, calibrated.length);
      let remap = new Int32Array(n_sub).fill(-1);
      let sub_init_cnt = new Int32Array(n_sub);
      let sub_rem_cnt = new Int32Array(n_sub);
      let sub_rem_sum = new Float64Array(n_sub);

      //Function body
      for (let v = 0; v < n_valid; v++) {
        let sz = sub_az[v];
        if (sz < 0 || sz >= n_sub) continue;
        sub_init_cnt[sz]++;
        if (active_zone_of_v[v] < 0) {
          sub_rem_cnt[sz]++;
          if (calibrated[v] > 0) sub_rem_sum[sz] += calibrated[v];
        }
      }

      let merged_cnt = 0;
      for (let sz = 0; sz < n_sub; sz++) {
        if (sub_rem_cnt[sz] === 0) continue;
        let orig = sub_zt[sz];
        if (!orig) continue;
        let cloned = { ...orig };
        if (sub_rem_cnt[sz] < sub_init_cnt[sz]) {
          cloned.rural_target_pop = (sub_rem_sum[sz] > 0) ? sub_rem_sum[sz] : -1;
          cloned.target_pop = cloned.rural_target_pop;
        }
        remap[sz] = zone_targets.length;
        zone_targets.push(cloned);
        merged_cnt++;
      }

      if (merged_cnt > 0) {
        for (let v = 0; v < n_valid; v++) {
          if (active_zone_of_v[v] >= 0) continue;
          let sz = sub_az[v];
          if (sz >= 0 && sz < n_sub && remap[sz] >= 0) active_zone_of_v[v] = remap[sz];
        }
      }

      //Return statement
      return merged_cnt;
    }

    /**
     * Step H: Builds a strictly pixel-disjoint `adm3 > adm2 > adm1` hierarchy for regional kriging engines.
     * @alias ViscountSubadminScaler.H_buildStrictDisjointUnitHierarchy
     *
     * @param {string} arg0_project_dir
     * @param {number} arg1_year
     * @param {Array<number>|Int32Array|Uint32Array} arg2_valid_indices
     * @param {Float32Array} arg3_base_w
     * @param {Object} [arg4_options]
     *
     * @returns {Object}
     */
    static H_buildStrictDisjointUnitHierarchy (arg0_project_dir, arg1_year, arg2_valid_indices, arg3_base_w, arg4_options) {
      //Return statement
      return global.ViscountSubadminHierarchy.buildStrictDisjointUnitHierarchy(
        this,
        arg0_project_dir,
        arg1_year,
        arg2_valid_indices,
        arg3_base_w,
        arg4_options
      );
    }

    /**
     * Checks whether a sub-administrative unit carries a reliable, non-synthetic population target.
     * @alias ViscountSubadminScaler.isUnitPopulationScalable
     *
     * @param {Object} arg0_unit
     *
     * @returns {boolean}
     */
    static isUnitPopulationScalable (arg0_unit) {
      //Convert from parameters
      let unit = arg0_unit;

      //Guard clauses
      if (!unit || typeof unit !== "object") return false;
      if (unit.do_not_scale === true || unit.is_synthetic_population === true) return false;
      let reliability = String(unit.population_reliability || "").trim().toLowerCase();
      if (reliability === "unenumerated" || reliability === "unreliable" || reliability === "synthetic")
        return false;

      //Declare local instance variables
      let pop_raw = (unit.population !== undefined) ? unit.population : unit.pop;

      //Guard clauses
      if (pop_raw === null || pop_raw === undefined) return false;
      let pop_val = Number(pop_raw);
      if (!Number.isFinite(pop_val) || pop_val < 0) return false;

      //Return statement
      return true;
    }

    /**
     * Loads and caches a compact modern sovereign-country integer ID grid (`admin_modern/geocodes.png`)
     * used to group post-1800 `adm1` subdivisions into union-exact national raking compartments.
     * @alias ViscountSubadminScaler.loadIsoCountryGrid
     *
     * @param {string} [arg0_root_dir]
     *
     * @returns {Int32Array|null}
     */
    static loadIsoCountryGrid (arg0_root_dir) {
      //Convert from parameters
      let root_dir = String(arg0_root_dir || process.cwd());

      //Guard clauses
      if (global._viscount_subadmin_iso_grid) return global._viscount_subadmin_iso_grid;

      //Declare local instance variables
      let col_map = new Map();
      let geo_path = path.join(root_dir, "histmap/1.data_raw/admin_modern/geocodes.png");
      let next_id = 1;

      if (!fs.existsSync(geo_path)) return null;

      //Function body
      let g_png = PNG.sync.read(fs.readFileSync(geo_path));
      let n_px = g_png.width*g_png.height;
      let out = new Int32Array(n_px);

      for (let i = 0; i < n_px; i++) {
        let p4 = i*4;
        if (g_png.data[p4 + 3] === 0) continue;
        let k = (g_png.data[p4] << 16) | (g_png.data[p4 + 1] << 8) | g_png.data[p4 + 2];
        if (k === 0) continue;
        let id = col_map.get(k);
        if (id === undefined) {
          id = next_id++;
          col_map.set(k, id);
        }
        out[i] = id;
      }
      global._viscount_subadmin_iso_grid = out;

      //Return statement
      return out;
    }

    /**
     * Resolves a Viscount project directory path from a Mosaic/Pipeline context object.
     * @alias ViscountSubadminScaler.resolveProjectDirFromContext
     *
     * @param {Object} arg0_context
     *
     * @returns {string}
     */
    static resolveProjectDirFromContext (arg0_context) {
      //Convert from parameters
      let ctx = arg0_context || {};

      //Guard clauses
      if (ctx.project_dir) return ctx.project_dir;
      if (ctx.manifest_dir) {
        return (path.basename(ctx.manifest_dir).toLowerCase() === "manifests") ?
          path.dirname(ctx.manifest_dir) : ctx.manifest_dir;
      }

      //Function body
      let root = ctx.root_dir || process.cwd();
      if (ctx.key)
        return path.join(root, "histmap/1.data_raw/population_regional", String(ctx.key).toUpperCase());

      //Return statement
      return "";
    }
  };
}

if (typeof module !== "undefined" && module.exports)
  module.exports = { ViscountSubadminScaler: global.ViscountSubadminScaler };
