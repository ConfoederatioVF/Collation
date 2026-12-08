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

      let level_years_map = { 1: new Map(), 2: new Map(), 3: new Map(), legacy: new Map() };
      let rdir = path.join(project_dir, "_shared/subadmin_hgis/rasters");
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
      for (let i = 0; i < split_lvls.length; i++) {
        let lvl = split_lvls[i];
        if (disc.level_years_map[lvl] && disc.level_years_map[lvl].has(year)) {
          let sn = this.B_loadSubadminSnapshotForYear(project_dir, year, lvl);
          if (sn) ordered.push(sn);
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
     * Step C: Applies mass-conserving pycnophylactic scaling per enumerated sub-administrative division
     * strictly in `adm3 > adm2 > adm1` order onto `rural_valid`, locking finer-level pixels before
     * scaling uncovered residual pixels at coarser levels.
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
      let snaps = this.B_loadSubadminHierarchyForYear(project_dir, year);

      //Guard clauses
      if (!snaps || snaps.length === 0) return { applied: false, scaled_units: 0 };

      //Function body
      let base_rural = options.base_rural || null;
      let init_rural = base_rural || Float32Array.from(rural_valid);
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
      let dy_km = (Math.PI/180)*(1/12)*6371.0088;
      let final_yr = ccf_active ? (Number(ccf_cfg.final_boundary_reference_year) || Number(ccf_cfg.end_year) || 1870) : year;
      let grid_h = Number(context.height) || 2160;
      let grid_w = Number(context.width) || 4320;
      let locked_frac = new Float32Array(context.n_valid);
      let locked_mass = new Float64Array(context.n_valid);
      let max_err_by_level = { adm1: 0, adm2: 0, adm3: 0, legacy: 0 };
      let max_unit_rel_err = 0;
      let orig_len = Array.isArray(zone_targets_by_id) ? zone_targets_by_id.length : 0;
      let claimed_count = new Int32Array(orig_len);
      let rem_sum = new Float64Array(orig_len);
      let residual_exhausted = 0;
      let scaled_units = 0;
      let scaled_units_by_level = { adm1: 0, adm2: 0, adm3: 0, legacy: 0 };
      let sum_project_total = 0;
      let superseded_by_finer = 0;
      let total_actual_pop = 0;
      let total_target_pop = 0;

      if (year < 1800) {
        for (let v = 0; v < context.n_valid; v++)
          if (init_rural[v] > 0) sum_project_total += init_rural[v];
      }

      for (let s_i = 0; s_i < snaps.length; s_i++) {
        let snap = snaps[s_i];
        let is_legacy = (snap.adm_level === "legacy");
        let lvl_num = is_legacy ? 0 : Number(snap.adm_level || 1);
        let lvl_key = is_legacy ? "legacy" : `adm${lvl_num}`;
        let allow_fiscal_mult = (snap.adm_level === 1 || snap.adm_level === "legacy");
        let final_snap = (ccf_active && year < final_yr) ?
          (this.B_loadSubadminSnapshotForYear(project_dir, final_yr, snap.adm_level) || this.B_loadSubadminSnapshotForYear(project_dir, final_yr)) :
          null;
        let prev_locked_frac = Float32Array.from(locked_frac);
        let prev_locked_mass = Float64Array.from(locked_mass);
        let sum_chapter_cov = 0;
        let sum_sub_raw = 0;
        let unit_recs = [];

        snap.unit_by_id.forEach(function (arg0_u, arg1_uid) {
          let u = arg0_u;
          let frac_ent = (snap.has_frac_weights && snap.unit_fracs) ? snap.unit_fracs.get(arg1_uid) : null;
          let dom_px = snap.unit_pixels.get(arg1_uid) || [];
          let use_frac = Boolean(frac_ent && frac_ent.pixels && frac_ent.pixels.length > 0);
          let raw_len = use_frac ? frac_ent.pixels.length : dom_px.length;
          if (!u || raw_len === 0) return;
          if (!ViscountSubadminScaler.isUnitPopulationScalable(u)) return;

          let pop_raw = (u.population !== undefined) ? u.population : u.pop;
          let raw_target = Number(pop_raw);
          let f_total_raw = 0;
          let f_total_valid = 0;
          let free_v = [];
          let free_f = [];
          let all_valid_v = [];
          let all_valid_f = [];
          let locked_child_mass = 0;
          let locked_v_count = 0;
          let free_base_sum = 0;
          let free_curr_sum = 0;
          let total_base_sum = 0;
          let total_settled_sum = 0;
          let area_km2 = 0;
          let f_counts = null;
          let is_settler_census = Boolean(ccf_active && /^ahcb_|^borealis_|^ohm_colonial_provinces/i.test(String(u.source || "")));

          if (is_settler_census && final_snap) f_counts = new Map();

          for (let i = 0; i < raw_len; i++) {
            let px = use_frac ? frac_ent.pixels[i] : dom_px[i];
            let f = use_frac ? frac_ent.fracs[i] : 1.0;
            if (!(f > 0)) continue;
            f_total_raw += f;

            let v_idx = context.pixel_to_valid[px];
            if (v_idx < 0) continue;
            f_total_valid += f;
            all_valid_v.push(v_idx);
            all_valid_f.push(f);

            let prev_lf = prev_locked_frac[v_idx];
            let f_avail = Math.max(0, Math.min(f, 1.0 - prev_lf));
            let f_child = Math.max(0, f - f_avail);

            if (f_child > 1e-7) {
              locked_v_count++;
              if (prev_lf > 1e-7) locked_child_mass += prev_locked_mass[v_idx]*(f_child/prev_lf);
            }

            let base_v = (init_rural[v_idx] > 0) ? init_rural[v_idx] : 0;
            if (base_v > 0) total_base_sum += f*base_v;
            if (urban_valid && urban_valid[v_idx] > 0) total_settled_sum += f*urban_valid[v_idx];

            if (f_avail > 1e-7) {
              free_v.push(v_idx);
              free_f.push(f_avail);
              if (base_v > 0) {
                free_base_sum += f_avail*base_v;
                free_curr_sum += f_avail*base_v;
              }
            }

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
          if (all_valid_v.length === 0 || f_total_raw <= 0) return;

          //Proportional fraction keeps frontier-straddling divisions mass-consistent across z-priority boundaries
          let dom_frac = Math.min(1.0, f_total_valid/f_total_raw);
          let unit_target = raw_target*dom_frac;
          let total_curr_sum = locked_child_mass + free_curr_sum;

          let u_c = 1.0;
          if (is_settler_census) {
            let u_bnd = 1.0;
            if (f_counts) {
              let hhi = 0;
              f_counts.forEach(function (arg0_cnt) {
                let frac = arg0_cnt/Math.max(1e-6, f_total_valid);
                hhi += frac*frac;
              });
              let m_bnd = Math.sqrt(Math.max(0, Math.min(1, hhi)));
              let t_b = Math.max(0, Math.min(1, (m_bnd - bnd_min)/Math.max(1e-4, bnd_max - bnd_min)));
              u_bnd = t_b*t_b*(3 - 2*t_b);
            }
            let c_dens = unit_target/Math.max(1, area_km2);
            let t_d = Math.max(0, Math.min(1, (c_dens - 1.2)/1.8));
            let u_dens = t_d*t_d*(3 - 2*t_d);
            u_c = Math.max(u_bnd, u_dens);
          }

          sum_chapter_cov += total_curr_sum;
          sum_sub_raw += unit_target;
          if (free_v.length === 0) {
            superseded_by_finer++;
            return;
          }
          unit_recs.push({
            free_base_sum: free_base_sum,
            free_curr_sum: free_curr_sum,
            free_f: free_f,
            free_v: free_v,
            locked_count: locked_v_count,
            locked_mass: locked_child_mass,
            target_pop: unit_target,
            total_base_sum: total_base_sum,
            total_curr_sum: total_curr_sum,
            total_settled_sum: total_settled_sum,
            u_c: u_c
          });
        });

        let fiscal_mult = (allow_fiscal_mult && year < 1800 && sum_project_total > 0 && sum_chapter_cov >= 0.40*sum_project_total && sum_sub_raw > 0 && sum_sub_raw < 0.70*sum_chapter_cov) ?
          (sum_chapter_cov/sum_sub_raw) : 1.0;

        for (let r = 0; r < unit_recs.length; r++) {
          let rec = unit_recs[r];
          let free_f = rec.free_f;
          let free_v = rec.free_v;
          let free_curr_sum = rec.free_curr_sum;
          let target_pop = rec.target_pop*fiscal_mult;

          if (rec.u_c < 0.999 && rec.total_base_sum > target_pop)
            target_pop = rec.total_base_sum;
          if (year < 1800 && rec.total_settled_sum > target_pop && rec.total_curr_sum > target_pop)
            target_pop = Math.min(rec.total_curr_sum, 1.25*rec.total_settled_sum);

          let residual_target = target_pop - rec.locked_mass;

          //Strict adm3 > adm2 > adm1: finer level locked fractions NEVER get reduced
          if (rec.locked_count > 0 && residual_target <= 0) {
            residual_exhausted++;
            continue;
          }

          let rural_target_pop = (target_pop === 0 && rec.locked_count === 0) ? 0 : Math.max(0, residual_target);

          if (active_zone_of_v && zone_targets_by_id) {
            let z_id = zone_targets_by_id.length;
            zone_targets_by_id.push({
              adm_level: lvl_num,
              is_subadmin: true,
              rural_target_pop: rural_target_pop,
              settled_scale: 0.0,
              target_pop: rural_target_pop
            });
            for (let i = 0; i < free_v.length; i++) {
              let v_idx = free_v[i];
              let prev_z = active_zone_of_v[v_idx];
              if (prev_z >= 0 && prev_z < orig_len) claimed_count[prev_z]++;
              active_zone_of_v[v_idx] = z_id;
            }
          }

          let free_actual = 0;
          if (rural_target_pop === 0 && rec.locked_count === 0) {
            for (let i = 0; i < free_v.length; i++) {
              let v_idx = free_v[i];
              locked_frac[v_idx] = Math.min(1.0, locked_frac[v_idx] + free_f[i]);
              if (touched) touched[v_idx] = 0;
            }
          } else if (free_curr_sum > 0 && rural_target_pop > 0) {
            let scalar = rural_target_pop/free_curr_sum;
            for (let i = 0; i < free_v.length; i++) {
              let v_idx = free_v[i];
              let base_v = (init_rural[v_idx] > 0) ? init_rural[v_idx] : 0;
              let add_m = free_f[i]*base_v*scalar;
              locked_mass[v_idx] += add_m;
              locked_frac[v_idx] = Math.min(1.0, locked_frac[v_idx] + free_f[i]);
              free_actual += add_m;
              if (touched && add_m > 0) touched[v_idx] = 1;
            }
          } else if (free_curr_sum === 0 && rural_target_pop > 0) {
            let seed_idx = [];
            if (free_v.length > 25 && context.fallback_hab_mask) {
              for (let i = 0; i < free_v.length; i++) {
                let v_idx = free_v[i];
                if (context.fallback_hab_mask[context.valid_indices[v_idx]] === 1) seed_idx.push(i);
              }
            }
            if (seed_idx.length === 0) {
              for (let i = 0; i < free_v.length; i++) seed_idx.push(i);
            }
            let sum_seed_f = 0;
            for (let i = 0; i < seed_idx.length; i++) sum_seed_f += free_f[seed_idx[i]];
            let per_f = (sum_seed_f > 0) ? (rural_target_pop/sum_seed_f) : 0;
            for (let i = 0; i < seed_idx.length; i++) {
              let k = seed_idx[i];
              let v_idx = free_v[k];
              let add_m = free_f[k]*per_f;
              locked_mass[v_idx] += add_m;
              if (init_rural[v_idx] <= 0) init_rural[v_idx] = per_f;
              if (touched) touched[v_idx] = 1;
              free_actual += add_m;
            }
            for (let i = 0; i < free_v.length; i++)
              locked_frac[free_v[i]] = Math.min(1.0, locked_frac[free_v[i]] + free_f[i]);
          }

          let eff_total = rec.locked_mass + rural_target_pop;
          let unit_actual = rec.locked_mass + free_actual;
          let u_err = Math.abs(unit_actual - eff_total)/Math.max(1.0, eff_total);

          if (u_err > max_unit_rel_err) max_unit_rel_err = u_err;
          if (u_err > (max_err_by_level[lvl_key] || 0)) max_err_by_level[lvl_key] = u_err;
          total_actual_pop += unit_actual;
          total_target_pop += eff_total;
          scaled_units++;
          scaled_units_by_level[lvl_key] = (scaled_units_by_level[lvl_key] || 0) + 1;
        }
      }

      //Finalise pixel densities by blending fractional locked mass with remaining uncovered unenumerated fraction
      for (let v = 0; v < context.n_valid; v++) {
        let lf = locked_frac[v];
        if (lf > 0) {
          let rem_f = Math.max(0.0, 1.0 - lf);
          let base_v = (init_rural[v] > 0) ? init_rural[v] : 0;
          let final_v = locked_mass[v] + rem_f*base_v;
          rural_valid[v] = (final_v > 0) ? Math.max(1e-8, final_v) : 0;
        }
      }

      if (active_zone_of_v && zone_targets_by_id) {
        for (let v = 0; v < context.n_valid; v++) {
          let z = active_zone_of_v[v];
          if (z >= 0 && z < orig_len && rural_valid[v] > 0) rem_sum[z] += rural_valid[v];
        }
        for (let z = 0; z < orig_len; z++) {
          if (claimed_count[z] === 0) continue;
          let zt = zone_targets_by_id[z];
          if (!zt) continue;
          let rem = rem_sum[z];
          zt.rural_target_pop = (rem > 0) ? rem : -1;
          zt.target_pop = (rem > 0) ? rem : -1;
        }
      }

      //Return statement
      return {
        applied: scaled_units > 0,
        max_err_by_level: max_err_by_level,
        max_unit_rel_err: max_unit_rel_err,
        residual_exhausted: residual_exhausted,
        scaled_units: scaled_units,
        scaled_units_by_level: scaled_units_by_level,
        superseded_by_finer: superseded_by_finer,
        total_actual_pop: total_actual_pop,
        total_target_pop: total_target_pop
      };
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
      let project_dir = (proj.manifest_dir) ? proj.manifest_dir :
        (proj.key ? path.join(root_dir, "histmap/1.data_raw/population_regional", proj.key) : "");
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
     * to `_shared/subadmin_hgis/subadmin_mass_conservation_audit.json` and mirrors into any existing
     * domain `config/subadmin_mass_conservation_audit.json`.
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
      let hgis_dir = path.join(project_dir, "_shared/subadmin_hgis");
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
        scaling_order: "strict_adm3_gt_adm2_gt_adm1_then_higher",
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
      if (ctx.manifest_dir) return ctx.manifest_dir;
      if (ctx.project_dir) return ctx.project_dir;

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
