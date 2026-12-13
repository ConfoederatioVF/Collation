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
     * Counts scalable vs total units in a subadmin JSON metadata file, memoised by `meta_path`.
     * @alias ViscountSubadminScaler.A_countScalableUnitsForMeta
     *
     * @param {string} arg0_meta_path
     *
     * @returns {{ scalable_count: number, total_count: number }}
     */
    static A_countScalableUnitsForMeta (arg0_meta_path) {
      //Convert from parameters
      let meta_path = String(arg0_meta_path || "");

      //Guard clauses
      if (!meta_path || !fs.existsSync(meta_path)) return { scalable_count: 0, total_count: 0 };

      //Declare local instance variables
      if (!global._viscount_subadmin_scalable_count_cache)
        global._viscount_subadmin_scalable_count_cache = new Map();
      let cached = global._viscount_subadmin_scalable_count_cache.get(meta_path);
      if (cached) return cached;

      //Function body
      let scalable_count = 0;
      let total_count = 0;
      try {
        let meta = JSON.parse(fs.readFileSync(meta_path, "utf8"));
        let units_raw = meta.units;
        let units = Array.isArray(units_raw) ? units_raw :
          (units_raw && typeof units_raw === "object" ? Object.values(units_raw) : []);
        total_count = units.length;
        for (let i = 0; i < units.length; i++) {
          if (this.isUnitPopulationScalable(units[i])) scalable_count++;
        }
      } catch (e) {}

      let out = { scalable_count: scalable_count, total_count: total_count };
      global._viscount_subadmin_scalable_count_cache.set(meta_path, out);

      //Return statement
      return out;
    }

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
     * Step B (Boundary Hierarchy): Loads sub-administrative snapshots for areal-mask geometry persistence
     * across inter-census years (`adm3 > adm2 > adm1`, falling back to legacy only if split levels absent).
     * @alias ViscountSubadminScaler.B_loadSubadminBoundaryHierarchyForYear
     *
     * @param {string} arg0_project_dir
     * @param {number} arg1_year
     *
     * @returns {Array<Object>}
     */
    static B_loadSubadminBoundaryHierarchyForYear (arg0_project_dir, arg1_year) {
      //Convert from parameters
      let project_dir = String(arg0_project_dir || "");
      let year = Number(arg1_year);

      //Declare local instance variables
      let disc = this.A_discoverSubadminRasters(project_dir);
      let max_bracket_span = (year >= 1950) ? 25 : ((year >= 1800) ? 60 : 250);
      let max_tail_lag = (year >= 1950) ? 15 : 2;
      let ordered = [];
      let resolveClosestYearForMap = function (arg0_map) {
        if (!arg0_map || arg0_map.size === 0) return null;
        if (arg0_map.has(year)) return year;
        let yrs = Array.from(arg0_map.keys()).sort(function (arg0_a, arg1_b) { return arg0_a - arg1_b; });
        let next_yr = null;
        let prev_yr = null;

        for (let k = 0; k < yrs.length; k++) {
          let yk = yrs[k];
          if (yk <= year) prev_yr = yk;
          if (yk >= year && next_yr === null) next_yr = yk;
        }
        if (prev_yr !== null && next_yr !== null && (next_yr - prev_yr) <= max_bracket_span) {
          let d_prev = year - prev_yr;
          let d_next = next_yr - year;
          return (d_prev <= d_next) ? prev_yr : next_yr;
        }
        if (prev_yr !== null && year < 1975 && (year - prev_yr) <= max_tail_lag)
          return prev_yr;
        return null;
      };

      //Guard clauses
      if (!disc.present || !Number.isFinite(year)) return ordered;

      //Function body
      let split_lvls = [3, 2, 1];
      for (let i = 0; i < split_lvls.length; i++) {
        let lvl = split_lvls[i];
        let matched_yr = resolveClosestYearForMap(disc.level_years_map[lvl]);
        if (matched_yr !== null) {
          let sn = this.B_loadSubadminSnapshotForYear(project_dir, matched_yr, lvl);
          if (sn) ordered.push(sn);
        }
      }

      if (ordered.length === 0 && disc.level_years_map.legacy) {
        let leg_yr = resolveClosestYearForMap(disc.level_years_map.legacy);
        if (leg_yr !== null) {
          let leg = this.B_loadSubadminSnapshotForYear(project_dir, leg_yr, "legacy");
          if (leg) ordered.push(leg);
        }
      }

      //Return statement
      return ordered;
    }

    /**
     * Step B (Bracketing Partitions): Resolves either a single exact subadmin partition (`is_bracketed: false`)
     * or the nearest bracketing partitions `(snaps_a, snaps_b, w)` (including per-level `level_brackets`)
     * for convex in-between mask reconciliation (`year < 1975`; `>= 1975 AD` strictly bypassed).
     * @alias ViscountSubadminScaler.B_loadSubadminBracketingPartitionsForYear
     *
     * @param {string} arg0_project_dir
     * @param {number} arg1_year
     *
     * @returns {{ is_bracketed: boolean, level_brackets: Object, snaps_a: Array<Object>, snaps_b: Array<Object>, w: number }}
     */
    static B_loadSubadminBracketingPartitionsForYear (arg0_project_dir, arg1_year) {
      //Convert from parameters
      let project_dir = String(arg0_project_dir || "");
      let year = Number(arg1_year);

      //Guard clauses
      if (!Number.isFinite(year) || year >= 1975)
        return { is_bracketed: false, level_brackets: {}, snaps_a: [], snaps_b: [], w: 0 };

      let disc = this.A_discoverSubadminRasters(project_dir);
      if (!disc.present)
        return { is_bracketed: false, level_brackets: {}, snaps_a: [], snaps_b: [], w: 0 };

      //Declare local instance variables
      let max_bracket_span = (year >= 1950) ? 25 : ((year >= 1800) ? 60 : 250);
      let max_tail_lag = (year >= 1950) ? 25 : 2;
      let offsets = (year < 1950) ? [0, 1, -1, 2, -2] : [0];
      let self = this;

      let resolveLevelBracket = function (arg0_map) {
        if (!arg0_map || arg0_map.size === 0) return null;
        let entries = [];
        arg0_map.forEach(function (arg0_ent, arg1_yr) {
          let cnt = self.A_countScalableUnitsForMeta(arg0_ent.meta_path).scalable_count;
          if (cnt > 0) entries.push({ count: cnt, yr: Number(arg1_yr) });
        });
        if (entries.length === 0) return null;
        entries.sort(function (arg0_a, arg1_b) { return arg0_a.yr - arg1_b.yr; });

        let exact_it = null;
        for (let o = 0; o < offsets.length && !exact_it; o++) {
          let target_y = year + offsets[o];
          exact_it = entries.find(function (arg0_e) { return arg0_e.yr === target_y; }) || null;
        }
        if (exact_it) {
          //Detect partial-coverage intermediate stub (e.g. 3-10 units vs 73-103 in full census brackets)
          let next_full = null;
          let prev_full = null;
          for (let i = 0; i < entries.length; i++) {
            let e = entries[i];
            if (e.yr < exact_it.yr && e.count >= 2*exact_it.count) prev_full = e;
          }
          for (let i = 0; i < entries.length; i++) {
            let e = entries[i];
            let min_next = prev_full ? Math.max(2*exact_it.count, Math.ceil(0.88*prev_full.count)) : 2*exact_it.count;
            if (e.yr > exact_it.yr && e.count >= min_next) {
              next_full = e;
              break;
            }
          }
          if (prev_full && next_full && next_full.count >= 2*prev_full.count) {
            let better_prev = null;
            for (let i = 0; i < entries.length; i++) {
              let e = entries[i];
              if (e.yr < exact_it.yr && e.count >= Math.max(2*exact_it.count, Math.ceil(0.88*next_full.count)))
                better_prev = e;
            }
            if (better_prev) prev_full = better_prev;
          }
          if (prev_full && next_full && (next_full.yr - prev_full.yr) <= max_bracket_span) {
            return {
              w: (year - prev_full.yr)/Math.max(1, next_full.yr - prev_full.yr),
              ya: prev_full.yr,
              yb: next_full.yr
            };
          }
          return { w: 0, ya: exact_it.yr, yb: exact_it.yr };
        }

        let prev_it = null;
        let next_it = null;
        for (let i = 0; i < entries.length; i++) {
          let e = entries[i];
          if (e.yr < year) prev_it = e;
          if (e.yr > year && !next_it) next_it = e;
        }
        if (prev_it && next_it && (next_it.yr - prev_it.yr) <= max_bracket_span) {
          return {
            w: (year - prev_it.yr)/Math.max(1, next_it.yr - prev_it.yr),
            ya: prev_it.yr,
            yb: next_it.yr
          };
        }
        if (prev_it && (year - prev_it.yr) <= max_tail_lag)
          return { w: 0, ya: prev_it.yr, yb: prev_it.yr };
        return null;
      };

      //Function body
      let any_bracketed = false;
      let chosen_w = 0;
      let level_brackets = { 0: null, 1: null, 2: null, 3: null };
      let snaps_a = [];
      let snaps_b = [];
      let split_lvls = [3, 2, 1];

      for (let i = 0; i < split_lvls.length; i++) {
        let lvl = split_lvls[i];
        let br = resolveLevelBracket(disc.level_years_map[lvl]);
        if (!br) continue;
        let sa = this.B_loadSubadminSnapshotForYear(project_dir, br.ya, lvl);
        let sb = (br.yb === br.ya) ? sa : this.B_loadSubadminSnapshotForYear(project_dir, br.yb, lvl);
        if (sa) snaps_a.push(sa);
        if (sb) snaps_b.push(sb);
        level_brackets[lvl] = { snap_a: sa, snap_b: sb, w: (br.w > 0 && br.w < 1) ? br.w : 0 };
        if (br.w > 0 && br.w < 1 && !any_bracketed) {
          any_bracketed = true;
          chosen_w = br.w;
        }
      }

      if (snaps_a.length === 0 && snaps_b.length === 0 && disc.level_years_map.legacy) {
        let has_split_file_at_yr = Boolean(
          (disc.level_years_map[3] && disc.level_years_map[3].has(year)) ||
          (disc.level_years_map[2] && disc.level_years_map[2].has(year)) ||
          (disc.level_years_map[1] && disc.level_years_map[1].has(year))
        );
        if (!has_split_file_at_yr) {
          let lbr = resolveLevelBracket(disc.level_years_map.legacy);
          if (lbr) {
            let lsa = this.B_loadSubadminSnapshotForYear(project_dir, lbr.ya, "legacy");
            let lsb = (lbr.yb === lbr.ya) ? lsa : this.B_loadSubadminSnapshotForYear(project_dir, lbr.yb, "legacy");
            if (lsa) snaps_a.push(lsa);
            if (lsb) snaps_b.push(lsb);
            level_brackets[0] = { snap_a: lsa, snap_b: lsb, w: (lbr.w > 0 && lbr.w < 1) ? lbr.w : 0 };
            if (lbr.w > 0 && lbr.w < 1) {
              any_bracketed = true;
              chosen_w = lbr.w;
            }
          }
        }
      }

      //Return statement
      return {
        is_bracketed: any_bracketed,
        level_brackets: level_brackets,
        snaps_a: snaps_a,
        snaps_b: snaps_b,
        w: any_bracketed ? chosen_w : 0
      };
    }

    /**
     * Step B (Decode): Decodes an RGBA buffer + JSON metadata + optional VSFR fractional table into a
     * compact sub-administrative snapshot (`Int32Array` per-unit pixel lists, omitting bulky `9,33M`-cell grids).
     * @alias ViscountSubadminScaler.B_decodeSubadminSnapshotFromRGBA
     *
     * @param {Object} arg0_entry
     * @param {number|string} arg1_level_key
     * @param {number} arg2_year
     * @param {Buffer|Uint8Array} arg3_rgba_buf
     * @param {number} arg4_width
     * @param {number} arg5_height
     *
     * @returns {Object}
     */
    static B_decodeSubadminSnapshotFromRGBA (arg0_entry, arg1_level_key, arg2_year, arg3_rgba_buf, arg4_width, arg5_height) {
      //Convert from parameters
      let buf = arg3_rgba_buf;
      let entry = arg0_entry;
      let h = Number(arg5_height) || 2160;
      let level_key = arg1_level_key;
      let w = Number(arg4_width) || 4320;
      let year = Number(arg2_year);

      //Declare local instance variables
      let has_frac_weights = false;
      let is_rgb24 = false;
      let meta = JSON.parse(fs.readFileSync(entry.meta_path, "utf8"));
      let n_px = w*h;
      let unit_by_id = new Map();
      let unit_counts = new Map();
      let unit_fracs = new Map();
      let unit_pixels = new Map();
      let unit_pos = new Map();
      let units_raw = meta.units;
      let units = Array.isArray(units_raw) ? units_raw :
        (units_raw && typeof units_raw === "object" ? Object.values(units_raw) : []);

      //Function body
      is_rgb24 = (meta.encoding === "rgb24_big_endian" || meta.id_encoding === "rgb24_big_endian" || meta.schema_version === "3.0_attested_subadmin");
      for (let i = 0; i < units.length; i++) {
        let u = units[i] || {};
        let uid = Number(u.id !== undefined ? u.id : u.rgb_id);

        if (Number.isFinite(uid) && uid > 0) {
          unit_by_id.set(uid, u);
          unit_counts.set(uid, 0);
        }
      }

      //Two-pass compact Int32Array build: count pixels per unit ID, then write flat typed pixel lists (6x smaller RAM)
      for (let i = 0; i < n_px; i++) {
        let p4 = i*4;
        if (buf[p4 + 3] === 0) continue;
        let uid = is_rgb24 ?
          ((buf[p4] << 16) | (buf[p4 + 1] << 8) | buf[p4 + 2]) :
          ((buf[p4] << 8) | buf[p4 + 1]);

        if (uid > 0 && unit_counts.has(uid))
          unit_counts.set(uid, unit_counts.get(uid) + 1);
      }

      unit_counts.forEach(function (arg0_cnt, arg1_uid) {
        unit_pixels.set(arg1_uid, new Int32Array(arg0_cnt));
        unit_pos.set(arg1_uid, 0);
      });

      for (let i = 0; i < n_px; i++) {
        let p4 = i*4;
        if (buf[p4 + 3] === 0) continue;
        let uid = is_rgb24 ?
          ((buf[p4] << 16) | (buf[p4 + 1] << 8) | buf[p4 + 2]) :
          ((buf[p4] << 8) | buf[p4 + 1]);

        if (uid > 0) {
          let dst_arr = unit_pixels.get(uid);
          if (dst_arr) {
            let k_pos = unit_pos.get(uid);
            dst_arr[k_pos] = i;
            unit_pos.set(uid, k_pos + 1);
          }
        }
      }

      if (entry.frac_path && fs.existsSync(entry.frac_path)) {
        try {
          let fbuf = fs.readFileSync(entry.frac_path);
          if (fbuf.length >= 16 && fbuf.toString("ascii", 0, 4) === "VSFR") {
            let cnt_by_uid = new Map();
            let num_rec = fbuf.readUInt32LE(12);
            let max_off = Math.min(fbuf.length, 16 + num_rec*10);
            let pos_by_uid = new Map();

            for (let off = 16; off + 10 <= max_off; off += 10) {
              let uid = fbuf.readUInt32LE(off + 4);
              if (!unit_by_id.has(uid)) continue;
              cnt_by_uid.set(uid, (cnt_by_uid.get(uid) || 0) + 1);
            }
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

      //Return statement
      return {
        adm_level: level_key,
        has_frac_weights: has_frac_weights,
        height: h,
        meta: meta,
        unit_by_id: unit_by_id,
        unit_fracs: unit_fracs,
        unit_pixels: unit_pixels,
        width: w,
        year: year
      };
    }


    /**
     * Step B (Preload Async): Decodes unique required subadmin PNG snapshots in parallel using native C++ sharp
     * (`GeoPNG.loadRawRGBAAsync`) into `_viscount_subadmin_snapshot_lru` to eliminate single-threaded PNG thrashing.
     * @alias ViscountSubadminScaler.B_preloadSubadminSnapshotsAsync
     *
     * @param {string} arg0_project_dir
     * @param {Array<number>} arg1_years
     * @param {Array<number|string>} [arg2_levels]
     * @param {number} [arg3_concurrency=6]
     *
     * @returns {Promise<number>}
     */
    static async B_preloadSubadminSnapshotsAsync (arg0_project_dir, arg1_years, arg2_levels, arg3_concurrency) {
      //Convert from parameters
      let conc = Number.isFinite(arg3_concurrency) ? Math.max(1, Math.min(12, Math.floor(Number(arg3_concurrency)))) : 6;
      let levels = Array.isArray(arg2_levels) && arg2_levels.length > 0 ? arg2_levels : [3, 2, 1, "legacy"];
      let project_dir = String(arg0_project_dir || "");
      let years = Array.isArray(arg1_years) ? arg1_years : [];

      //Declare local instance variables
      let disc = this.A_discoverSubadminRasters(project_dir);
      let has_async_png = Boolean(global.GeoPNG && typeof global.GeoPNG.loadRawRGBAAsync === "function");
      let loaded_cnt = 0;
      let lru_cap = Math.max(256, Number(global._viscount_subadmin_lru_cap) || 256);
      let seen = new Set();
      let self = this;
      let tasks = [];

      //Guard clauses
      if (!disc.present || years.length === 0) return 0;
      if (!global._viscount_subadmin_snapshot_lru)
        global._viscount_subadmin_snapshot_lru = new Map();

      //Function body
      let queueEntry = function (arg0_yr, arg1_lvl, arg2_ent) {
        if (!arg2_ent) return;
        if (self.A_countScalableUnitsForMeta(arg2_ent.meta_path).scalable_count <= 0) return;
        let ckey = `${project_dir}|${arg0_yr}|${arg1_lvl}`;
        if (seen.has(ckey) || global._viscount_subadmin_snapshot_lru.has(ckey)) return;
        seen.add(ckey);
        tasks.push({ ckey: ckey, entry: arg2_ent, level_key: arg1_lvl, year: arg0_yr });
      };

      let hasSplitForPreloadYear = function (arg0_yr) {
        for (let sl of [3, 2, 1]) {
          let smap = disc.level_years_map[sl];
          if (!smap || smap.size === 0) continue;
          if (smap.has(arg0_yr)) return true;
          if (arg0_yr < 1950) {
            for (let cy of [arg0_yr + 1, arg0_yr - 1, arg0_yr + 2, arg0_yr - 2]) {
              if (smap.has(cy)) return true;
            }
          }
        }
        return false;
      };

      for (let x = 0; x < levels.length; x++) {
        let lvl = levels[x];
        let lmap = disc.level_years_map[lvl];
        if (!lmap || lmap.size === 0) continue;
        let avail_yrs = Array.from(lmap.keys()).sort(function (arg0_a, arg1_b) { return arg0_a - arg1_b; });

        for (let i = 0; i < years.length; i++) {
          let yr = Number(years[i]);
          if (!Number.isFinite(yr) || yr >= 1975) continue;
          if (lvl === "legacy" && hasSplitForPreloadYear(yr)) continue;
          if (lmap.has(yr)) {
            queueEntry(yr, lvl, lmap.get(yr));
          } else {
            let prev_yr = null;
            let next_yr = null;
            for (let k = 0; k < avail_yrs.length; k++) {
              let ay = avail_yrs[k];
              if (ay <= yr) prev_yr = ay;
              if (ay >= yr && next_yr === null) next_yr = ay;
            }
            if (prev_yr !== null) queueEntry(prev_yr, lvl, lmap.get(prev_yr));
            if (next_yr !== null) queueEntry(next_yr, lvl, lmap.get(next_yr));
          }
        }
      }

      for (let i = 0; i < tasks.length; i += conc) {
        let batch = tasks.slice(i, i + conc);
        let loaded_batch = await Promise.all(batch.map(async (arg0_t) => {
          let raw = has_async_png ? await global.GeoPNG.loadRawRGBAAsync(arg0_t.entry.png_path) : null;
          if (!raw) {
            let png = PNG.sync.read(fs.readFileSync(arg0_t.entry.png_path));
            raw = { data: png.data, height: png.height, width: png.width };
          }
          return { task: arg0_t, raw: raw };
        }));

        for (let b = 0; b < loaded_batch.length; b++) {
          let item = loaded_batch[b];
          if (!item.raw || !item.raw.data) continue;
          let snap = this.B_decodeSubadminSnapshotFromRGBA(
            item.task.entry,
            item.task.level_key,
            item.task.year,
            item.raw.data,
            item.raw.width,
            item.raw.height
          );
          if (global._viscount_subadmin_snapshot_lru.size >= lru_cap) {
            let oldest = global._viscount_subadmin_snapshot_lru.keys().next().value;
            global._viscount_subadmin_snapshot_lru.delete(oldest);
          }
          global._viscount_subadmin_snapshot_lru.set(item.task.ckey, snap);
          loaded_cnt++;
        }
      }

      //Return statement
      return loaded_cnt;
    }


    /**
     * Step B: Loads and caches the decoded RGB24/16-bit unit-ID pixel lists and metadata for one `(project_dir, year, adm_level)`.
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
      let lru_cap = Math.max(256, Number(global._viscount_subadmin_lru_cap) || 256);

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
      if (global._viscount_subadmin_snapshot_lru.has(ckey)) {
        let hit = global._viscount_subadmin_snapshot_lru.get(ckey);
        //Touch LRU entry
        global._viscount_subadmin_snapshot_lru.delete(ckey);
        global._viscount_subadmin_snapshot_lru.set(ckey, hit);
        return hit;
      }

      let png = PNG.sync.read(fs.readFileSync(entry.png_path));
      let snap = this.B_decodeSubadminSnapshotFromRGBA(entry, level_key, year, png.data, png.width, png.height);

      if (global._viscount_subadmin_snapshot_lru.size >= lru_cap) {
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
      if (year >= 1975 || !snaps_desc || snaps_desc.length === 0) return { applied: false, scaled_units: 0 };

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
      let orig_active_zone = active_zone_of_v ? Int32Array.from(active_zone_of_v) : null;
      let pre_chapter_arr = Float32Array.from(base_rural_arr);
      let rejected_groups = 0;
      let rejected_homonyms = 0;
      let scaled_units = 0;
      let scaled_units_by_level = { adm1: 0, adm2: 0, adm3: 0, legacy: 0 };
      let snaps = snaps_desc; //Linear sequential finer-to-coarser: adm3 -> adm2 -> adm1 (or legacy)
      let total_actual_pop = 0;
      let total_target_pop = 0;

      for (let s_i = 0; s_i < snaps.length; s_i++) {
        let snap = snaps[s_i];
        let is_legacy = (snap.adm_level === "legacy");
        let lvl_num = is_legacy ? 0 : Number(snap.adm_level || 1);
        let lvl_key = is_legacy ? "legacy" : `adm${lvl_num}`;
        let final_snap = (ccf_active && year < final_yr) ?
          (this.B_loadSubadminSnapshotForYear(project_dir, final_yr, snap.adm_level) || this.B_loadSubadminSnapshotForYear(project_dir, final_yr)) :
          null;
        let final_id_grid = null;
        if (final_snap) {
          if (!final_snap._lazy_id_grid) {
            let fg = new Uint32Array(final_snap.width*final_snap.height);
            final_snap.unit_pixels.forEach(function (arg0_pxs, arg1_uid) {
              for (let k = 0; k < arg0_pxs.length; k++) fg[arg0_pxs[k]] = arg1_uid;
            });
            final_snap._lazy_id_grid = fg;
          }
          final_id_grid = final_snap._lazy_id_grid;
        }
        let next_frac = new Float32Array(n_valid);
        let next_val = new Float64Array(n_valid);
        let unit_stamp_records = [];
        let units = [];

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
          let f_counts = null;
          let f_raw = 0;
          let f_val = 0;
          let fs_arr = [];
          let u_name_str = String(u.name || u.unit_name || "");
          let u_src_str = String(u.source || "");
          let is_austral_settler = Boolean(year < 1967 && /\bABS\b/i.test(u_src_str));
          let is_colonial_brazil_settler = Boolean(year < 1872 && /Colonial Brazil.*Alden/i.test(u_src_str));
          let is_settler_census = Boolean(
            ccf_active &&
            (/^ahcb_|^borealis_|^ohm_colonial_provinces/i.test(u_src_str) ||
              /North American Colonial Provincial Compendia|Historical Atlas of Canada|Rupert's Land/i.test(u_src_str))
          );
          let is_subarctic_can = Boolean(
            year <= 1940 &&
            /Keewatin|North-West Territories|Northwest Territories|Rupert|Unorganized|Yukon|New Québec|Nouveau-Québec/i.test(u_name_str)
          );
          let need_area = Boolean(is_settler_census || is_austral_settler || is_colonial_brazil_settler || is_subarctic_can);
          let prior_sum = 0;
          let vs = [];

          if (is_settler_census && final_id_grid) f_counts = new Map();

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

            let pv = (cur_rural[v_idx] > 0) ? cur_rural[v_idx] : 0;
            prior_sum += f*pv;

            if (need_area) {
              let r = Math.floor(px/grid_w);
              let lat_rad = (90 - (r + 0.5)*(180/grid_h))*(Math.PI/180);
              area_km2 += f*dy_km*dy_km*Math.max(0.05, Math.cos(lat_rad));
              if (is_settler_census && f_counts) {
                let fid = final_id_grid[px];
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
          } else if (is_austral_settler && (raw_target/Math.max(1, area_km2)) < 1.2 && prior_sum > raw_target) {
            raw_target = prior_sum;
          } else if (is_colonial_brazil_settler && (raw_target/Math.max(1, area_km2)) < 0.5 && prior_sum > raw_target) {
            raw_target = prior_sum;
          } else if (is_subarctic_can && (raw_target/Math.max(1, area_km2)) < 0.05 && prior_sum > raw_target) {
            raw_target = prior_sum;
          }

          units.push({
            fs: fs_arr,
            prior_sum: prior_sum,
            raw_target: raw_target,
            explicit_zero: (u.explicit_zero === true),
            vs: vs
          });
        });

        if (units.length === 0) continue;

        for (let j = 0; j < units.length; j++) {
          let u = units[j];
          let tgt = u.raw_target;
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
            for (let k = 0; k < u.vs.length; k++)
              next_frac[u.vs[k]] += u.fs[k];
          } else if (tgt === 0 && u.explicit_zero) {
            for (let k = 0; k < u.vs.length; k++)
              next_frac[u.vs[k]] += u.fs[k];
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

        //Materialise level surface onto `cur_rural` immediately before next coarser level
        for (let v = 0; v < n_valid; v++) {
          let nf = next_frac[v];
          if (nf > 0) {
            let val_c = (nf > 1.0) ? (next_val[v]/nf) : next_val[v];
            let rem_f = Math.max(0.0, 1.0 - nf);
            let pv = (cur_rural[v] > 0) ? cur_rural[v] : 0;
            let final_v = val_c + rem_f*pv;

            cur_rural[v] = (final_v > 0) ? Math.max(1e-8, final_v) : 0;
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
            for (let k = 0; k < rec.vs.length; k++)
              active_zone_of_v[rec.vs[k]] = z_id;
          }
        }
      }

      //Final coarse pass: scale each enclosing Chapter zone multiplicatively only where attested
      if (scaled_units > 0 && orig_active_zone) {
        let coarse_t = new Map();
        let coarse_s = new Map();

        for (let v = 0; v < n_valid; v++) {
          let az_v = orig_active_zone[v];
          if (az_v < 0) continue;
          let gid = 2000000 + az_v;
          if (pre_chapter_arr[v] > 0) coarse_t.set(gid, (coarse_t.get(gid) || 0) + pre_chapter_arr[v]);
          if (cur_rural[v] > 0) coarse_s.set(gid, (coarse_s.get(gid) || 0) + cur_rural[v]);
        }

        let coarse_sc = new Map();
        coarse_t.forEach(function (arg0_t, arg1_gid) {
          let s_c = coarse_s.get(arg1_gid) || 0;
          if (s_c > 0 && arg0_t > 0) coarse_sc.set(arg1_gid, arg0_t/s_c);
        });
        for (let v = 0; v < n_valid; v++) {
          if (!(cur_rural[v] > 0)) continue;
          let az_v = orig_active_zone[v];
          if (az_v < 0) continue;
          let sc = coarse_sc.get(2000000 + az_v);
          if (sc !== undefined && sc !== 1.0)
            cur_rural[v] = Math.max(1e-8, cur_rural[v]*sc);
        }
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
     * Step C (Level-Ordered Temporal Scaling + Bridging): Executes linear sequential non-claiming
     * multiplicative scaling across `ADM3 -> ADM2 -> ADM1 -> Legacy` over the entire pre-1975 timeline,
     * bridging spatial share factors `rho_L` strictly between attested epochs (`<= 250 / 60 / 25 yr` spans)
     * without ever mutating attested units, before conserving enclosing Chapter totals (`>= 1975 AD` exempt).
     * @alias ViscountSubadminScaler.C_applyLevelOrderedTemporalSubadminScaling
     *
     * @param {Object} arg0_context
     * @param {Array<number>} arg1_hyde_years
     * @param {Array<Float32Array>} arg2_calibrated_series
     * @param {Array<Float32Array>} arg3_urban_series
     * @param {Array<Int32Array|null>} arg4_active_zone_series
     * @param {Array<Array<Object>>} arg5_zone_targets_series
     * @param {Object} [arg6_options]
     *
     * @returns {Object} Per-year mass conservation statistics map
     */
    static C_applyLevelOrderedTemporalSubadminScaling (
      arg0_context,
      arg1_hyde_years,
      arg2_calibrated_series,
      arg3_urban_series,
      arg4_active_zone_series,
      arg5_zone_targets_series,
      arg6_options
    ) {
      //Convert from parameters
      let active_zone_series = arg4_active_zone_series;
      let calibrated_series = arg2_calibrated_series;
      let context = arg0_context;
      let hyde_years = arg1_hyde_years;
      let options = arg6_options || {};
      let urban_series = arg3_urban_series;
      let zone_targets_series = arg5_zone_targets_series;

      //Declare local instance variables
      let project_dir = this.resolveProjectDirFromContext(context);
      let subadmin_year_stats = {};

      //Guard clauses
      if (!context || !Array.isArray(hyde_years) || !Array.isArray(calibrated_series) || !project_dir)
        return subadmin_year_stats;

      let disc = this.A_discoverSubadminRasters(project_dir);
      if (!disc.present) return subadmin_year_stats;

      //Function body
      let ccf_cfg = (options.ccf_cfg && options.ccf_cfg.enabled) ? options.ccf_cfg : null;
      let ccf_cls = options.ccf_cls || global.ViscountCountyCensusFrontier || null;
      let dy_km = (Math.PI/180)*(1/12)*6371.0088;
      let grid_h = Number(context.height) || 2160;
      let grid_w = Number(context.width) || 4320;
      let iso_grid = this.loadIsoCountryGrid(context.root_dir);
      let n_valid = context.n_valid;
      let pre_indices = [];

      for (let i = 0; i < hyde_years.length; i++) {
        if (hyde_years[i] < 1975 && calibrated_series[i]) pre_indices.push(i);
      }
      if (pre_indices.length === 0) return subadmin_year_stats;

      let m = pre_indices.length;
      let orig_active_zone_series = new Array(m);
      let pre_chapter_series = new Array(m);
      let year_touched = new Uint8Array(m);

      for (let k = 0; k < m; k++) {
        let ti = pre_indices[k];
        pre_chapter_series[k] = Float32Array.from(calibrated_series[ti]);
        orig_active_zone_series[k] = (active_zone_series && active_zone_series[ti]) ?
          Int32Array.from(active_zone_series[ti]) : null;
      }

      let has_split_snap = new Uint8Array(m);
      let matchEntryForYearLevel = (arg0_yr, arg1_lvl) => {
        let lmap = disc.level_years_map[arg1_lvl];
        if (!lmap) return null;
        if (lmap.has(arg0_yr)) {
          let ent = lmap.get(arg0_yr);
          if (this.A_countScalableUnitsForMeta(ent.meta_path).scalable_count > 0)
            return { entry: ent, matched_yr: arg0_yr };
        }
        if (arg0_yr < 1950 && arg1_lvl !== "legacy") {
          let offsets = [1, -1, 2, -2];
          for (let o = 0; o < offsets.length; o++) {
            let cy = arg0_yr + offsets[o];
            if (lmap.has(cy)) {
              let ent = lmap.get(cy);
              if (this.A_countScalableUnitsForMeta(ent.meta_path).scalable_count > 0)
                return { entry: ent, matched_yr: cy };
            }
          }
        }
        return null;
      };

      let hasSplitFileForYear = (arg0_yr) => {
        for (let sl of [3, 2, 1]) {
          let lmap = disc.level_years_map[sl];
          if (!lmap) continue;
          if (lmap.has(arg0_yr)) return true;
          if (arg0_yr < 1950) {
            for (let cy of [arg0_yr + 1, arg0_yr - 1, arg0_yr + 2, arg0_yr - 2]) {
              if (lmap.has(cy)) return true;
            }
          }
        }
        return false;
      };

      let split_yr_set = new Set();
      for (let sl of [3, 2, 1]) {
        let lmap = disc.level_years_map[sl];
        if (!lmap) continue;
        lmap.forEach(function (arg0_ent, arg1_yr) {
          if (arg1_yr < 1975) split_yr_set.add(arg1_yr);
        });
      }
      let all_split_years = Array.from(split_yr_set).sort(function (arg0_a, arg1_b) { return arg0_a - arg1_b; });

      for (let k = 0; k < m; k++) {
        let yr = hyde_years[pre_indices[k]];
        if (hasSplitFileForYear(yr)) {
          has_split_snap[k] = 1;
          continue;
        }
        if (all_split_years.length > 0) {
          let prev_s = -Infinity;
          let next_s = Infinity;
          for (let x = 0; x < all_split_years.length; x++) {
            let sy = all_split_years[x];
            if (sy <= yr && sy > prev_s) prev_s = sy;
            if (sy > yr && sy < next_s) { next_s = sy; break; }
          }
          let max_span_yr = (yr < 1800) ? 250 : ((yr < 1950) ? 60 : 25);
          if (Number.isFinite(prev_s) && Number.isFinite(next_s) && prev_s < yr && yr < next_s && (next_s - prev_s) <= max_span_yr) {
            has_split_snap[k] = 1;
          } else if (yr >= 1950 && yr < 1975 && Number.isFinite(prev_s) && (yr - prev_s) <= 25) {
            has_split_snap[k] = 1;
          }
        }
      }

      let finer_cov_series = new Array(m);
      for (let k = 0; k < m; k++) finer_cov_series[k] = new Uint8Array(n_valid);

      let level_seq = [3, 2, 1, "legacy"];
      for (let l_i = 0; l_i < level_seq.length; l_i++) {
        let lvl = level_seq[l_i];
        let is_legacy = (lvl === "legacy");
        let lvl_num = is_legacy ? 0 : Number(lvl);
        let lvl_key = is_legacy ? "legacy" : `adm${lvl_num}`;
        let any_attested_in_level = false;
        let cov_series = new Array(m);
        let prev_level_series = new Array(m);

        for (let k = 0; k < m; k++) {
          let ti = pre_indices[k];
          let yr = hyde_years[ti];
          let cur_arr = calibrated_series[ti];
          prev_level_series[k] = Float32Array.from(cur_arr);
          let cov = new Uint8Array(n_valid);
          cov_series[k] = cov;

          if (is_legacy && has_split_snap[k] === 1) continue;
          let matched = matchEntryForYearLevel(yr, lvl);
          if (!matched) continue;
          let snap = this.B_loadSubadminSnapshotForYear(project_dir, matched.matched_yr, lvl);
          if (!snap) continue;

          let bnd_max = 0.85;
          let bnd_min = 0.15;
          let ccf_active = Boolean(ccf_cfg && ccf_cls && yr >= Number(ccf_cfg.start_year || 1700) && yr <= Number(ccf_cfg.end_year || 1870));
          if (ccf_active) {
            bnd_max = Number(ccf_cfg.boundary_maturity_max) || 0.85;
            bnd_min = Number(ccf_cfg.boundary_maturity_min) || 0.15;
          }
          let final_yr = ccf_active ? (Number(ccf_cfg.final_boundary_reference_year) || Number(ccf_cfg.end_year) || 1870) : yr;
          let final_snap = (ccf_active && yr < final_yr) ?
            (this.B_loadSubadminSnapshotForYear(project_dir, final_yr, lvl) || this.B_loadSubadminSnapshotForYear(project_dir, final_yr)) :
            null;
          let final_id_grid = null;
          if (final_snap) {
            if (!final_snap._lazy_id_grid) {
              let fg = new Uint32Array(final_snap.width*final_snap.height);
              final_snap.unit_pixels.forEach(function (arg0_pxs, arg1_uid) {
                for (let x = 0; x < arg0_pxs.length; x++) fg[arg0_pxs[x]] = arg1_uid;
              });
              final_snap._lazy_id_grid = fg;
            }
            final_id_grid = final_snap._lazy_id_grid;
          }

          let next_frac = new Float32Array(n_valid);
          let next_val = new Float64Array(n_valid);
          let unit_stamp_records = [];
          let units = [];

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
            let f_counts = null;
            let f_raw = 0;
            let f_val = 0;
            let fs_arr = [];
            let u_name_str = String(u.name || u.unit_name || "");
            let u_src_str = String(u.source || "");
            let is_austral_settler = Boolean(yr < 1967 && /\bABS\b/i.test(u_src_str));
            let is_colonial_brazil_settler = Boolean(yr < 1872 && /Colonial Brazil.*Alden/i.test(u_src_str));
            let is_settler_census = Boolean(
              ccf_active &&
              (/^ahcb_|^borealis_|^ohm_colonial_provinces/i.test(u_src_str) ||
                /North American Colonial Provincial Compendia|Historical Atlas of Canada|Rupert's Land/i.test(u_src_str))
            );
            let is_subarctic_can = Boolean(
              yr <= 1940 &&
              /Keewatin|North-West Territories|Northwest Territories|Rupert|Unorganized|Yukon|New Québec|Nouveau-Québec/i.test(u_name_str)
            );
            let need_area = Boolean(is_settler_census || is_austral_settler || is_colonial_brazil_settler || is_subarctic_can);
            let prior_sum = 0;
            let vs = [];

            if (is_settler_census && final_id_grid) f_counts = new Map();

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

              let pv = (cur_arr[v_idx] > 0) ? cur_arr[v_idx] : 0;
              prior_sum += f*pv;

              if (need_area) {
                let r = Math.floor(px/grid_w);
                let lat_rad = (90 - (r + 0.5)*(180/grid_h))*(Math.PI/180);
                area_km2 += f*dy_km*dy_km*Math.max(0.05, Math.cos(lat_rad));
                if (is_settler_census && f_counts) {
                  let fid = final_id_grid[px];
                  if (fid > 0) f_counts.set(fid, (f_counts.get(fid) || 0) + f);
                }
              }
            }
            if (vs.length === 0 || f_raw <= 0) return;
            if (pop_raw === 0 && prior_sum > 0 && u.explicit_zero !== true) return;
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
            } else if (is_austral_settler && (raw_target/Math.max(1, area_km2)) < 1.2 && prior_sum > raw_target) {
              raw_target = prior_sum;
            } else if (is_colonial_brazil_settler && (raw_target/Math.max(1, area_km2)) < 0.5 && prior_sum > raw_target) {
              raw_target = prior_sum;
            } else if (is_subarctic_can && (raw_target/Math.max(1, area_km2)) < 0.05 && prior_sum > raw_target) {
              raw_target = prior_sum;
            }

            units.push({
              explicit_zero: (u.explicit_zero === true),
              fs: fs_arr,
              prior_sum: prior_sum,
              raw_target: raw_target,
              vs: vs
            });
          });

          if (units.length === 0) continue;

          if (!subadmin_year_stats[yr]) {
            subadmin_year_stats[yr] = {
              applied: true,
              finest_split_level: lvl_num,
              max_err_by_level: { adm1: 0, adm2: 0, adm3: 0, legacy: 0 },
              max_unit_rel_err: 0,
              scaled_units: 0,
              scaled_units_by_level: { adm1: 0, adm2: 0, adm3: 0, legacy: 0 },
              total_actual_pop: 0,
              total_target_pop: 0
            };
          }
          let st_yr = subadmin_year_stats[yr];
          if (lvl_num > st_yr.finest_split_level) st_yr.finest_split_level = lvl_num;

          for (let j = 0; j < units.length; j++) {
            let u = units[j];
            let tgt = u.raw_target;
            let u_actual = 0;

            if (u.prior_sum > 0 && tgt > 0) {
              let sc = tgt/u.prior_sum;
              for (let x = 0; x < u.vs.length; x++) {
                let v_idx = u.vs[x];
                let f = u.fs[x];
                let pv = (cur_arr[v_idx] > 0) ? cur_arr[v_idx] : 0;
                let add_m = f*pv*sc;

                next_val[v_idx] += add_m;
                next_frac[v_idx] += f;
                u_actual += add_m;
              }
            } else if (u.prior_sum === 0 && tgt > 0) {
              let seed_idx = [];
              if (u.vs.length > 25 && context.fallback_hab_mask) {
                for (let x = 0; x < u.vs.length; x++) {
                  if (context.fallback_hab_mask[context.valid_indices[u.vs[x]]] === 1) seed_idx.push(x);
                }
              }
              if (seed_idx.length === 0) {
                for (let x = 0; x < u.vs.length; x++) seed_idx.push(x);
              }
              let sum_sf = 0;
              for (let x = 0; x < seed_idx.length; x++) sum_sf += u.fs[seed_idx[x]];
              let per_f = (sum_sf > 0) ? (tgt/sum_sf) : 0;
              for (let x = 0; x < seed_idx.length; x++) {
                let idx_k = seed_idx[x];
                let v_idx = u.vs[idx_k];
                let f = u.fs[idx_k];
                let add_m = f*per_f;

                next_val[v_idx] += add_m;
                u_actual += add_m;
              }
              for (let x = 0; x < u.vs.length; x++)
                next_frac[u.vs[x]] += u.fs[x];
            } else if (tgt === 0 && u.explicit_zero) {
              for (let x = 0; x < u.vs.length; x++)
                next_frac[u.vs[x]] += u.fs[x];
            }

            for (let x = 0; x < u.vs.length; x++) cov[u.vs[x]] = 1;
            let u_err = Math.abs(u_actual - tgt)/Math.max(1.0, tgt);
            if (u_err > st_yr.max_unit_rel_err) st_yr.max_unit_rel_err = u_err;
            if (u_err > (st_yr.max_err_by_level[lvl_key] || 0)) st_yr.max_err_by_level[lvl_key] = u_err;
            st_yr.total_actual_pop += u_actual;
            st_yr.total_target_pop += tgt;
            st_yr.scaled_units++;
            st_yr.scaled_units_by_level[lvl_key] = (st_yr.scaled_units_by_level[lvl_key] || 0) + 1;
            any_attested_in_level = true;
            year_touched[k] = 1;

            if (active_zone_series && active_zone_series[ti] && zone_targets_series && zone_targets_series[ti])
              unit_stamp_records.push({ adm_level: lvl_num, target_pop: tgt, vs: u.vs });
          }

          for (let v = 0; v < n_valid; v++) {
            let nf = next_frac[v];
            if (nf > 0) {
              let val_c = (nf > 1.0) ? (next_val[v]/nf) : next_val[v];
              let rem_f = Math.max(0.0, 1.0 - nf);
              let pv = (cur_arr[v] > 0) ? cur_arr[v] : 0;
              let final_v = val_c + rem_f*pv;
              cur_arr[v] = (final_v > 0) ? Math.max(1e-8, final_v) : 0;
            }
          }

          if (active_zone_series && active_zone_series[ti] && zone_targets_series && zone_targets_series[ti] && unit_stamp_records.length > 0) {
            let az_t = active_zone_series[ti];
            let zt_t = zone_targets_series[ti];
            for (let r_i = 0; r_i < unit_stamp_records.length; r_i++) {
              let rec = unit_stamp_records[r_i];
              let z_id = zt_t.length;
              zt_t.push({
                adm_level: rec.adm_level,
                is_subadmin: true,
                rural_target_pop: rec.target_pop,
                settled_scale: 0.0,
                target_pop: rec.target_pop
              });
              for (let x = 0; x < rec.vs.length; x++) az_t[rec.vs[x]] = z_id;
            }
          }
        }

        //Substep 1b: Log-linear spatial allocation bridging strictly between attested years on unattested pixels (`cov === 0`)
        if (any_attested_in_level && m >= 2) {
          let left_k = new Array(m);
          let left_rho = new Array(m);
          let left_val = new Array(m);
          let prev_k = new Int16Array(n_valid).fill(-1);
          let prev_rho = new Float32Array(n_valid);
          let prev_val = new Float32Array(n_valid);

          for (let k = 0; k < m; k++) {
            let cov = cov_series[k];
            let cur_arr = calibrated_series[pre_indices[k]];
            let p_lvl = prev_level_series[k];
            let lk = new Int16Array(n_valid);
            let lr = new Float32Array(n_valid);
            let lv = new Float32Array(n_valid);

            for (let v = 0; v < n_valid; v++) {
              if (cov[v] === 1) {
                prev_k[v] = k;
                prev_val[v] = (cur_arr[v] > 0) ? cur_arr[v] : 0;
                prev_rho[v] = (p_lvl[v] > 0) ? Math.max(0, cur_arr[v]/p_lvl[v]) : ((cur_arr[v] > 0) ? 1.0 : 0);
              }
              lk[v] = prev_k[v];
              lr[v] = prev_rho[v];
              lv[v] = prev_val[v];
            }
            left_k[k] = lk;
            left_rho[k] = lr;
            left_val[k] = lv;
          }

          let next_k = new Int16Array(n_valid).fill(-1);
          let next_rho = new Float32Array(n_valid);
          let next_val = new Float32Array(n_valid);

          for (let k = m - 1; k >= 0; k--) {
            let ti = pre_indices[k];
            let yr = hyde_years[ti];
            let cov = cov_series[k];
            let cur_arr = calibrated_series[ti];
            let p_lvl = prev_level_series[k];
            let lk = left_k[k];
            let lr = left_rho[k];
            let lv = left_val[k];
            let max_span = (yr < 1800) ? 250 : ((yr < 1950) ? 60 : 25);
            let bridged_cnt = 0;

            for (let v = 0; v < n_valid; v++) {
              if (cov[v] === 1) {
                next_k[v] = k;
                next_val[v] = (cur_arr[v] > 0) ? cur_arr[v] : 0;
                next_rho[v] = (p_lvl[v] > 0) ? Math.max(0, cur_arr[v]/p_lvl[v]) : ((cur_arr[v] > 0) ? 1.0 : 0);
                continue; //NEVER mutate attested unit pixels!
              }
              let pv = p_lvl[v];
              if (!(pv > 0)) continue;
              if (finer_cov_series[k][v] === 1) continue;

              let ka = lk[v];
              let kb = next_k[v];
              let has_bracket = (ka >= 0 && kb >= 0 && (hyde_years[pre_indices[kb]] - hyde_years[pre_indices[ka]]) <= max_span);
              if (has_bracket) {
                let ya = hyde_years[pre_indices[ka]];
                let yb = hyde_years[pre_indices[kb]];
                let w = (yr - ya)/Math.max(1, yb - ya);
                let c0 = lv[v];
                let c1 = next_val[v];
                let bridged_v = (c0 > 0 && c1 > 0)
                  ? Math.exp((1.0 - w)*Math.log(c0) + w*Math.log(c1))
                  : (1.0 - w)*Math.max(0, c0) + w*Math.max(0, c1);

                cur_arr[v] = (bridged_v > 0) ? Math.max(1e-8, bridged_v) : 0;
                finer_cov_series[k][v] = 1;
                bridged_cnt++;
                continue;
              }

              let is_trailing_modern = (yr >= 1950 && yr < 1975 && ka >= 0 && kb < 0 && (yr - hyde_years[pre_indices[ka]]) <= 25);
              let rho_tilde = NaN;

              if (is_trailing_modern) {
                rho_tilde = lr[v];
              } else if (ka >= 0) {
                let ya = hyde_years[pre_indices[ka]];
                let dt = yr - ya;
                let decay_span = (yr < 1800) ? 400 : 60;

                if (dt > 0 && dt < decay_span) {
                  let w_hold = 1.0 - dt/decay_span;
                  let r0 = lr[v];

                  if (r0 > 0) {
                    rho_tilde = Math.exp(w_hold*Math.log(Math.max(1e-4, Math.min(1e4, r0))));
                  } else {
                    rho_tilde = (1.0 - w_hold)*1.0 + w_hold*Math.max(0, r0);
                  }
                }
              }

              if (Number.isFinite(rho_tilde)) {
                cur_arr[v] = (rho_tilde > 0) ? Math.max(1e-8, pv*rho_tilde) : 0;
                bridged_cnt++;
              }
            }

            if (bridged_cnt > 0) year_touched[k] = 1;
          }
          left_k = null;
          left_rho = null;
          left_val = null;
        }
        for (let k = 0; k < m; k++) {
          let cov = cov_series[k];
          let fcov = finer_cov_series[k];
          for (let v = 0; v < n_valid; v++) {
            if (cov[v] === 1) fcov[v] = 1;
          }
        }
        prev_level_series = null;
        cov_series = null;
      }
      finer_cov_series = null;

      //Final Coarser Pass: Scale each enclosing Chapter zone (or fallback ISO3) multiplicatively across all valid cells, then refresh pinhole targets
      for (let k = 0; k < m; k++) {
        if (year_touched[k] !== 1) continue;
        let ti = pre_indices[k];
        let cur_arr = calibrated_series[ti];
        let pre_chap = pre_chapter_series[k];
        let orig_az = orig_active_zone_series[k];

        if (orig_az || iso_grid) {
          let coarse_s = new Map();
          let coarse_t = new Map();

          for (let v = 0; v < n_valid; v++) {
            let az_v = orig_az ? orig_az[v] : -1;
            let gid = (az_v >= 0) ? (2000000 + az_v) : (iso_grid ? iso_grid[context.valid_indices[v]] : -1);
            if (gid < 0) continue;
            if (pre_chap[v] > 0) coarse_t.set(gid, (coarse_t.get(gid) || 0) + pre_chap[v]);
            if (cur_arr[v] > 0) coarse_s.set(gid, (coarse_s.get(gid) || 0) + cur_arr[v]);
          }
          let coarse_sc = new Map();
          coarse_t.forEach(function (arg0_t, arg1_gid) {
            let s_c = coarse_s.get(arg1_gid) || 0;
            if (s_c > 0 && arg0_t > 0) coarse_sc.set(arg1_gid, arg0_t/s_c);
          });
          for (let v = 0; v < n_valid; v++) {
            if (!(cur_arr[v] > 0)) continue;
            let az_v = orig_az ? orig_az[v] : -1;
            let gid = (az_v >= 0) ? (2000000 + az_v) : (iso_grid ? iso_grid[context.valid_indices[v]] : -1);
            if (gid < 0) continue;
            let sc = coarse_sc.get(gid);
            if (sc !== undefined && sc !== 1.0)
              cur_arr[v] = Math.max(1e-8, cur_arr[v]*sc);
          }
        }

        if (active_zone_series && active_zone_series[ti] && zone_targets_series && zone_targets_series[ti] && zone_targets_series[ti].length > 0) {
          let az_t = active_zone_series[ti];
          let zt_t = zone_targets_series[ti];
          let total_zones = zt_t.length;
          let final_cnt = new Int32Array(total_zones);
          let final_sum = new Float64Array(total_zones);

          for (let v = 0; v < n_valid; v++) {
            let z = az_t[v];
            if (z >= 0 && z < total_zones) {
              final_cnt[z]++;
              if (cur_arr[v] > 0) final_sum[z] += cur_arr[v];
            }
          }
          for (let z = 0; z < total_zones; z++) {
            let zt = zt_t[z];
            if (!zt || zt.target_pop === 0) continue;
            let rem = (final_cnt[z] > 0 && final_sum[z] > 0) ? final_sum[z] : -1;
            zt.rural_target_pop = rem;
            zt.target_pop = rem;
          }
        }
      }

      //Return statement
      return subadmin_year_stats;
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
      let first_adm2_hist_yr = 1950;
      let max_lvl_hist = 0;
      let max_lvl_mod = 0;
      for (let i = 0; i < hyde_years.length; i++) {
        let yr = hyde_years[i];
        if (yr < 1800 || yr >= 1975 || !pre_series[i] || !calibrated_series[i]) continue;
        let fl = Number(applied_flags[i]);
        if (yr < 1950) {
          if (fl > max_lvl_hist) max_lvl_hist = fl;
          if (fl >= 2 && yr < first_adm2_hist_yr) first_adm2_hist_yr = yr;
        } else {
          if (fl > max_lvl_mod) max_lvl_mod = fl;
        }
      }
      let anchor_min_hist = (max_lvl_hist >= 2) ? 2 : ((max_lvl_hist >= 1) ? 1 : 0);
      let anchor_min_mod = (max_lvl_mod >= 2) ? 2 : ((max_lvl_mod >= 1) ? 1 : 0);
      let getMinAnchorForYear = function (arg0_yr) {
        if (arg0_yr >= 1950) return anchor_min_mod;
        if (max_lvl_hist >= 1 && arg0_yr < first_adm2_hist_yr) return 1;
        return anchor_min_hist;
      };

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
        let is_post1950_trail = (yr >= 1950 && yr < 1975 && has_i0 && !has_i1);
        if (!(has_i0 && has_i1) && !is_post1950_trail) continue;

        let pre_cur = pre_series[i];
        let out_cur = calibrated_series[i];
        let has_adm1_cur = (cur_lvl === 1 && active_zone_series && active_zone_series[i]);
        let adm1_target_cur = has_adm1_cur ? Float32Array.from(out_cur) : null;
        let pre_0 = has_i0 ? pre_series[i0] : null;
        let post_0 = has_i0 ? (orig_cal_snap.get(i0) || calibrated_series[i0]) : null;
        let pre_1 = has_i1 ? pre_series[i1] : null;
        let post_1 = has_i1 ? (orig_cal_snap.get(i1) || calibrated_series[i1]) : null;
        let t = (has_i0 && has_i1) ?
          ((yr - hyde_years[i0])/Math.max(1, hyde_years[i1] - hyde_years[i0])) : 0.0;

        let grp_pre = new Map();
        let grp_post = new Map();
        let az_cur = has_adm1_cur ? active_zone_series[i] : null;

        for (let v = 0; v < n_valid; v++) {
          let base_v = pre_cur[v];
          let g_id_base = (has_adm1_cur && az_cur[v] >= 0) ?
            (2000000 + az_cur[v]) :
            (iso_grid ? iso_grid[context.valid_indices[v]] : 0);
          let ref_v = has_adm1_cur ? ((adm1_target_cur[v] > 0) ? adm1_target_cur[v] : 0) : ((base_v > 0) ? base_v : 0);

          if (!(base_v > 0)) {
            let p0 = (has_i0 && post_0[v] > 0) ? post_0[v] : 0;
            let p1 = (has_i1 && post_1[v] > 0) ? post_1[v] : p0;
            let v_lin = (has_i0 && has_i1) ? ((1.0 - t)*p0 + t*p1) : p0;

            out_cur[v] = (v_lin > 0) ? Math.max(1e-8, v_lin) : 0;
            if (ref_v > 0) grp_pre.set(g_id_base, (grp_pre.get(g_id_base) || 0) + ref_v);
            if (out_cur[v] > 0) grp_post.set(g_id_base, (grp_post.get(g_id_base) || 0) + out_cur[v]);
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
            new_v = Math.max(1e-8, base_v*Math.max(1e-4, Math.min(1e4, r0)));
          } else if (r1 > 0) {
            new_v = Math.max(1e-8, base_v*Math.max(1e-4, Math.min(1e4, r1)));
          }

          out_cur[v] = new_v;
          //Conserve attested adm1 polygon budget when cur_lvl === 1 (e.g. POLARIS annual adm1), else sovereign ISO3 total
          grp_pre.set(g_id_base, (grp_pre.get(g_id_base) || 0) + ref_v);
          grp_post.set(g_id_base, (grp_post.get(g_id_base) || 0) + new_v);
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
            let mod_mask = new Uint8Array(n_valid);
            let mod_px = 0;
            let grp_pre = new Map();
            let grp_tot_post = new Map();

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
              let l_new = NaN;

              if (ok_a && ok_b) {
                let ya = hyde_years[pre_idx[ka]];
                let yb = hyde_years[pre_idx[kb]];
                let u = (yr - ya)/Math.max(1, yb - ya);
                l_new = (1.0 - u)*ll[v] + u*next_l[v];
              } else if (ok_a && yr >= 1950 && yr < 1975) {
                l_new = ll[v];
              }

              if (Number.isFinite(l_new) && Math.abs(l_new) > 1e-4) {
                c_arr[v] = Math.max(1e-8, p_arr[v]*Math.exp(l_new));
                mod_mask[v] = 1;
                mod_px++;
              }
            }

            if (mod_px > 0) {
              for (let v = 0; v < n_valid; v++) {
                if (mod_mask[v] !== 1) continue;
                let g_id = iso_grid ? iso_grid[context.valid_indices[v]] : 0;
                if (p_arr[v] > 0) grp_pre.set(g_id, (grp_pre.get(g_id) || 0) + p_arr[v]);
                if (c_arr[v] > 0) grp_tot_post.set(g_id, (grp_tot_post.get(g_id) || 0) + c_arr[v]);
              }
              let grp_sc = new Map();
              grp_pre.forEach(function (arg0_pre, arg1_g) {
                let tot_p = grp_tot_post.get(arg1_g) || 0;
                grp_sc.set(arg1_g, (tot_p > 0 && arg0_pre > 0) ? (arg0_pre/tot_p) : 1.0);
              });
              for (let v = 0; v < n_valid; v++) {
                if (mod_mask[v] !== 1 || !(c_arr[v] > 0)) continue;
                let g_id = iso_grid ? iso_grid[context.valid_indices[v]] : 0;
                let sc = grp_sc.get(g_id);
                if (sc !== undefined && sc !== 1.0)
                  c_arr[v] = Math.max(1e-8, c_arr[v]*sc);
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
     * Clears module-level subadmin discovery, snapshot LRU, and ISO3 country grid caches.
     * @alias ViscountSubadminScaler.clearCaches
     */
    static clearCaches () {
      //Declare local instance variables
      global._viscount_subadmin_discovery_cache = null;
      global._viscount_subadmin_iso_grid = null;
      global._viscount_subadmin_scalable_count_cache = null;
      global._viscount_subadmin_snapshot_lru = null;
    }



    /**
     * Step D (Bracketing Partitions): Collects unclaimed per-level bracketing masks (`level_blocks` plus compat
     * `levels_a`/`levels_b`) across `adm3 -> adm2 -> adm1 -> legacy` without pixel claiming (`< 1975 AD`).
     * @alias ViscountSubadminScaler.D_collectBracketingLevelMasksForProjectYear
     *
     * @param {Object} arg0_proj
     * @param {number} arg1_year
     * @param {string} [arg2_root_dir]
     * @param {Uint8Array|null} [arg3_owner_z_grid]
     *
     * @returns {{ is_bracketed: boolean, level_blocks: Object, levels_a: Object, levels_b: Object, sig_a: string, sig_b: string, w: number }}
     */
    static D_collectBracketingLevelMasksForProjectYear (arg0_proj, arg1_year, arg2_root_dir, arg3_owner_z_grid) {
      //Convert from parameters
      let owner_z_grid = arg3_owner_z_grid || null;
      let proj = arg0_proj || {};
      let root_dir = arg2_root_dir || proj.root_dir || process.cwd();
      let year = Number(arg1_year);

      //Declare local instance variables
      let project_dir = this.resolveProjectDirFromContext({ manifest_dir: proj.manifest_dir, project_dir: proj.project_dir, root_dir: root_dir, key: proj.key });
      let proj_z = Number(proj.z_priority || 0);
      let part = this.B_loadSubadminBracketingPartitionsForYear(project_dir, year);
      let self = this;

      let extractOneSnapMasks = function (arg0_snap) {
        if (!arg0_snap) return { masks: [], tag: "" };
        let lvl_tag = (arg0_snap.adm_level === "legacy") ? 0 : Number(arg0_snap.adm_level || 1);
        let masks = [];
        let unit_ids = Array.from(arg0_snap.unit_pixels.keys()).sort(function (arg0_a, arg1_b) { return arg0_a - arg1_b; });

        for (let i = 0; i < unit_ids.length; i++) {
          let uid = unit_ids[i];
          let u = arg0_snap.unit_by_id.get(uid);
          let raw_px = arg0_snap.unit_pixels.get(uid) || [];
          if (!u || raw_px.length === 0) continue;
          if (!self.isUnitPopulationScalable(u)) continue;

          let px_arr = [];
          for (let k = 0; k < raw_px.length; k++) {
            let p_idx = raw_px[k];
            if (owner_z_grid && proj_z > 0 && owner_z_grid[p_idx] !== proj_z) continue;
            px_arr.push(p_idx);
          }
          if (px_arr.length === 0) continue;

          masks.push({
            adm_level: lvl_tag,
            label: `V:${proj.key}:SUBADMIN_${year}:L${lvl_tag}:${uid}`,
            pixels: px_arr
          });
        }
        return { masks: masks, tag: `L${lvl_tag}_${arg0_snap.year}_${masks.length}` };
      };

      //Function body
      let any_lvl_bracketed = false;
      let level_blocks = { 0: null, 1: null, 2: null, 3: null };
      let levels_a = { 0: [], 1: [], 2: [], 3: [] };
      let levels_b = { 0: [], 1: [], 2: [], 3: [] };
      let sig_a_parts = [];
      let sig_b_parts = [];
      let lvls = [3, 2, 1, 0];
      let lb_map = part.level_brackets || {};

      for (let i = 0; i < lvls.length; i++) {
        let lvl = lvls[i];
        let lb = lb_map[lvl];
        if (!lb || !lb.snap_a) continue;

        let ext_a = extractOneSnapMasks(lb.snap_a);
        let is_same_snap = (!lb.snap_b || lb.snap_b === lb.snap_a || lb.snap_b.year === lb.snap_a.year);
        let ext_b = is_same_snap ? ext_a : extractOneSnapMasks(lb.snap_b);
        let w_lvl = (!is_same_snap && lb.w > 0 && lb.w < 1) ? lb.w : 0;

        if (ext_a.masks.length === 0 && ext_b.masks.length === 0) continue;
        levels_a[lvl] = ext_a.masks;
        levels_b[lvl] = ext_b.masks;
        level_blocks[lvl] = {
          masks_a: ext_a.masks,
          masks_b: ext_b.masks,
          w: w_lvl
        };
        if (w_lvl > 0) any_lvl_bracketed = true;
        if (ext_a.tag) sig_a_parts.push(ext_a.tag);
        if (ext_b.tag) sig_b_parts.push(ext_b.tag);
      }

      let sig_a = (sig_a_parts.length > 0) ? `SUB_${proj.key}_${year}_${sig_a_parts.join("_")}` : "";
      let sig_b = (sig_b_parts.length > 0) ? `SUB_${proj.key}_${year}_${sig_b_parts.join("_")}` : "";

      //Return statement
      return {
        is_bracketed: any_lvl_bracketed,
        level_blocks: level_blocks,
        levels_a: levels_a,
        levels_b: levels_b,
        sig_a: sig_a,
        sig_b: sig_b,
        w: part.w || 0
      };
    }



    /**
     * Step D: Collects unclaimed per-level areal masks across `adm3`, `adm2`, `adm1`, and `legacy`
     * without pixel claiming.
     * @alias ViscountSubadminScaler.D_collectLevelMasksForProjectYear
     *
     * @param {Object} arg0_proj
     * @param {number} arg1_year
     * @param {string} [arg2_root_dir]
     * @param {Uint8Array|null} [arg3_owner_z_grid]
     *
     * @returns {{ levels: Object, sig_tag: string }}
     */
    static D_collectLevelMasksForProjectYear (arg0_proj, arg1_year, arg2_root_dir, arg3_owner_z_grid) {
      //Convert from parameters
      let owner_z_grid = arg3_owner_z_grid || null;
      let proj = arg0_proj || {};
      let root_dir = arg2_root_dir || proj.root_dir || process.cwd();
      let year = Number(arg1_year);

      //Declare local instance variables
      let levels = { 0: [], 1: [], 2: [], 3: [] };
      let project_dir = this.resolveProjectDirFromContext({ manifest_dir: proj.manifest_dir, project_dir: proj.project_dir, root_dir: root_dir, key: proj.key });
      let proj_z = Number(proj.z_priority || 0);
      let sig_tag = "";
      let snap_tags = [];
      let snaps = this.B_loadSubadminBoundaryHierarchyForYear(project_dir, year);

      //Guard clauses
      if (!snaps || snaps.length === 0) return { levels: levels, sig_tag: sig_tag };

      //Function body
      for (let s_i = 0; s_i < snaps.length; s_i++) {
        let snap = snaps[s_i];
        let lvl_tag = (snap.adm_level === "legacy") ? 0 : Number(snap.adm_level || 1);
        snap_tags.push(`L${lvl_tag}_${snap.year}`);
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
            if (owner_z_grid && proj_z > 0 && owner_z_grid[p_idx] !== proj_z) continue;
            px_arr.push(p_idx);
          }
          if (px_arr.length === 0) continue;

          levels[lvl_tag].push({
            adm_level: lvl_tag,
            label: `V:${proj.key}:SUBADMIN_${year}:L${lvl_tag}:${uid}`,
            pixels: px_arr
          });
        }
      }

      if (levels[3].length + levels[2].length + levels[1].length + levels[0].length > 0)
        sig_tag = `SUB_${proj.key}_${year}_L3_${levels[3].length}_L2_${levels[2].length}_L1_${levels[1].length}_LG_${levels[0].length}_${snap_tags.join("_")}`;

      //Return statement
      return { levels: levels, sig_tag: sig_tag };
    }

    /**
     * Step D (compat): Collects unclaimed subadmin areal masks across levels.
     * @alias ViscountSubadminScaler.D_collectStampsForProjectYear
     *
     * @param {Object} arg0_proj
     * @param {number} arg1_year
     * @param {string} [arg2_root_dir]
     * @param {Uint8Array|null} [arg3_owner_z_grid]
     *
     * @returns {{ sig_tag: string, stamps: Array<{ adm_level: number, label: string, pixels: Array<number> }> }}
     */
    static D_collectStampsForProjectYear (arg0_proj, arg1_year, arg2_root_dir, arg3_owner_z_grid) {
      let res = this.D_collectLevelMasksForProjectYear(arg0_proj, arg1_year, arg2_root_dir, arg3_owner_z_grid);
      let stamps = [];
      let emit_order = [3, 2, 1, 0];

      for (let i = 0; i < emit_order.length; i++) {
        let b = res.levels[emit_order[i]];
        for (let x = 0; x < b.length; x++) stamps.push(b[x]);
      }

      //Return statement
      return { sig_tag: res.sig_tag, stamps: stamps };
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
        scaling_order: "linear_sequential_adm3_to_adm2_to_adm1_to_chapter",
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
      if (unit.enumeration_source === null || unit.enumeration_source === undefined || String(unit.enumeration_source).trim() === "")
        return false;
      let reliability = String(unit.population_reliability || "").trim().toLowerCase();
      if (reliability === "unenumerated" || reliability === "unreliable" || reliability === "synthetic")
        return false;
      let enum_method = String(unit.enumeration_method || "").trim().toLowerCase();
      if (enum_method === "unenumerated_boundaries_only")
        return false;
      if (/(areal_prop|constant_ratio|uniform_density|_area_disaggregation|_pixel_disaggregation|_residual_disaggregation|_density_disaggregation)/i.test(enum_method))
        return false;
      if (/^(bottom_up_adm[23]_sum|child_adm[23]_sum)$/i.test(enum_method))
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
