//Import modules
let cp = require("node:child_process");
let crypto = require("node:crypto");
let fs = require("node:fs");
let os = require("node:os");
let path = require("node:path");
let readline = require("node:readline");
let { Worker } = require("node:worker_threads");

let SCRIPTS_DIR = __dirname;
let MAG_SHARED = path.resolve(SCRIPTS_DIR, "..");
let SUBADMIN_HGIS = path.join(MAG_SHARED, "subadmin");
let RASTERS_DIR = path.join(SUBADMIN_HGIS, "rasters");
let QA_DIR = path.join(SUBADMIN_HGIS, "qa_visuals");
let SVEA_ROOT = path.resolve(MAG_SHARED, "..", "..", "..", "..", "..");
let SHARD_PATH = path.join(SVEA_ROOT, "histmap", "2.data_cleaning", "subadmin_Atlas", "shards", "MAGNETIC.jsonl");
let SPECS_DIR = path.join(MAG_SHARED, "gis", "node_specs");
let CACHE_DIR = path.join(MAG_SHARED, "gis", "node_raster_cache");
let GRIDS_DIR = path.join(CACHE_DIR, "grids");
let HASHES_PATH = path.join(CACHE_DIR, "year_hashes.json");
let PYTHON_EXE = "C:\\Users\\htmlp\\anaconda3\\envs\\sam_env\\python.exe";

//Initialise functions
{
  let build_magnetic_rasters = {
    /**
     * Converts a GeoJSON Polygon/MultiPolygon into flat Float64Array rings + bbox.
     * @alias build_magnetic_rasters.compileGeometryRings
     *
     * @param {Object} arg0_geom
     *
     * @returns {Object|null}
     */
    compileGeometryRings (arg0_geom) {
      //Convert from parameters
      let g = arg0_geom;

      //Guard clauses
      if (!g || !g.coordinates) return null;

      //Declare local instance variables.
      let minx = Infinity;
      let miny = Infinity;
      let maxx = -Infinity;
      let maxy = -Infinity;
      let rings = [];

      let _pushRing = function (arg0_ring) {
        if (!Array.isArray(arg0_ring) || arg0_ring.length < 3) return;
        let closed = (arg0_ring[0][0] === arg0_ring[arg0_ring.length - 1][0] && arg0_ring[0][1] === arg0_ring[arg0_ring.length - 1][1]);
        let cnt = arg0_ring.length + (closed ? 0 : 1);
        let arr = new Float64Array(cnt*2);

        for (let i = 0; i < arg0_ring.length; i++) {
          let x = Number(arg0_ring[i][0]);
          let y = Number(arg0_ring[i][1]);

          arr[i*2] = x;
          arr[i*2 + 1] = y;
          if (x < minx) minx = x;
          if (x > maxx) maxx = x;
          if (y < miny) miny = y;
          if (y > maxy) maxy = y;
        }
        if (!closed) {
          arr[(cnt - 1)*2] = arr[0];
          arr[(cnt - 1)*2 + 1] = arr[1];
        }
        rings.push(arr);
      };

      //Function body
      if (g.type === "Polygon") {
        for (let i = 0; i < g.coordinates.length; i++) _pushRing(g.coordinates[i]);
      } else if (g.type === "MultiPolygon") {
        for (let pi = 0; pi < g.coordinates.length; pi++) {
          let poly = g.coordinates[pi];

          for (let ri = 0; ri < poly.length; ri++) _pushRing(poly[ri]);
        }
      } else {
        return null;
      }

      if (rings.length === 0 || !Number.isFinite(minx)) return null;

      //Return statement
      return { bbox: [minx, miny, maxx, maxy], rings: rings };
    },


    /**
     * Formats CSV scalar safely with quotes when needed.
     * @alias build_magnetic_rasters.csvCell
     *
     * @param {*} arg0_val
     *
     * @returns {string}
     */
    csvCell (arg0_val) {
      //Convert from parameters
      let val = (arg0_val === null || arg0_val === undefined) ? "" : String(arg0_val);

      //Return statement
      if (val.includes(",") || val.includes("\"") || val.includes("\n")) {
        return `"${val.replace(/"/g, "\"\"")}"`;
      }
      return val;
    },


    /**
     * Streams `shards/MAGNETIC.jsonl` once to load only requested `(entity_uid|ev_idx)` geometries.
     * @alias build_magnetic_rasters.loadNeededGeometries
     *
     * @param {Set<string>} arg0_needed_keys
     *
     * @returns {Promise<Object>}
     */
    async loadNeededGeometries (arg0_needed_keys) {
      //Convert from parameters
      let needed = arg0_needed_keys;

      //Guard clauses
      if (!needed || needed.size === 0) return {};

      //Declare local instance variables.
      let geom_map = {};
      let needed_uids = new Set();

      for (let key of needed) {
        let sep = key.lastIndexOf("|");

        if (sep > 0) needed_uids.add(key.slice(0, sep));
      }

      //Function body
      let rl = readline.createInterface({
        input: fs.createReadStream(SHARD_PATH, { encoding: "utf8", highWaterMark: 4*1024*1024 }),
        crlfDelay: Infinity
      });

      for await (let line of rl) {
        if (!line) continue;
        let rec = JSON.parse(line);
        let uid = rec.entity_uid;

        if (!needed_uids.has(uid)) continue;
        let tl = rec.timeline || [];

        for (let ei = 0; ei < tl.length; ei++) {
          let k = `${uid}|${ei}`;

          if (needed.has(k) && tl[ei].geom && tl[ei].geom !== "SAME") {
            let compiled = this.compileGeometryRings(tl[ei].geom);

            if (compiled) geom_map[k] = compiled;
          }
        }
      }

      //Return statement
      return geom_map;
    },


    /**
     * Parses CLI options cleanly.
     * @alias build_magnetic_rasters.parseArgs
     *
     * @param {Array<string>} arg0_argv
     *
     * @returns {Object}
     */
    parseArgs (arg0_argv) {
      //Convert from parameters
      let argv = arg0_argv || [];

      //Declare local instance variables.
      let opts = {
        force: false,
        skip_export: false,
        workers: Math.min(16, Math.max(4, (os.cpus() || []).length - 8)),
        years: null
      };

      //Function body
      for (let i = 0; i < argv.length; i++) {
        let a = argv[i];

        if (a === "--force") opts.force = true;
        else if (a === "--skip-export") opts.skip_export = true;
        else if (a === "--workers" && i + 1 < argv.length) opts.workers = Math.max(1, Number(argv[++i]) || opts.workers);
        else if (a.startsWith("--workers=")) opts.workers = Math.max(1, Number(a.slice(10)) || opts.workers);
        else if (a === "--years" && i + 1 < argv.length) opts.years = argv[++i];
        else if (a.startsWith("--years=")) opts.years = a.slice(8);
      }

      //Return statement
      return opts;
    },


    /**
     * Dispatches a batch of independent tasks across a Node.js `worker_threads` pool.
     * @alias build_magnetic_rasters.runWorkerPool
     *
     * @param {Array<Object>} arg0_jobs
     * @param {number} arg1_num_workers
     *
     * @returns {Promise<Array<Object>>}
     */
    async runWorkerPool (arg0_jobs, arg1_num_workers) {
      //Convert from parameters
      let jobs = arg0_jobs || [];
      let num_workers = Math.max(1, Math.min(Number(arg1_num_workers) || 4, jobs.length || 1));

      //Guard clauses
      if (jobs.length === 0) return [];

      //Declare local instance variables.
      let next_idx = 0;
      let results = new Array(jobs.length);
      let worker_path = path.join(SCRIPTS_DIR, "magnetic_raster_worker.js");

      //Function body
      let _runOneWorker = function () {
        return new Promise(function (resolve, reject) {
          let w = new Worker(worker_path);
          let cur_job_idx = -1;

          let _dispatchNext = function () {
            if (next_idx >= jobs.length) {
              w.terminate().then(function () { resolve(); }).catch(function () { resolve(); });
              return;
            }
            cur_job_idx = next_idx++;
            let job = jobs[cur_job_idx];

            job.id = cur_job_idx;
            w.postMessage(job);
          };

          w.on("message", function (arg0_msg) {
            if (!arg0_msg.ok) {
              w.terminate().finally(function () {
                reject(new Error(arg0_msg.error || `Worker failed job ${cur_job_idx}`));
              });
              return;
            }
            results[arg0_msg.id] = arg0_msg;
            _dispatchNext();
          });
          w.on("error", function (arg0_err) { reject(arg0_err); });
          _dispatchNext();
        });
      };

      let pool = [];

      for (let i = 0; i < num_workers; i++) pool.push(_runOneWorker());
      await Promise.all(pool);

      //Return statement
      return results;
    },


    /**
     * Computes deterministic SHA-256 hex digest prefix.
     * @alias build_magnetic_rasters.sha256Short
     *
     * @param {string} arg0_text
     *
     * @returns {string}
     */
    sha256Short (arg0_text) {
      //Return statement
      return crypto.createHash("sha256").update(arg0_text).digest("hex").slice(0, 16);
    },


    /**
     * Writes global MAGNETIC ledgers (`adm_level_attestation.json`, `subadmin_adm_enumerations.json`, CSV).
     * @alias build_magnetic_rasters.writeGlobalLedgers
     *
     * @param {Object} arg0_manifest
     * @param {Map<number, Object>} arg1_specs_by_year
     */
    writeGlobalLedgers (arg0_manifest, arg1_specs_by_year) {
      //Convert from parameters
      let manifest = arg0_manifest;
      let specs_by_year = arg1_specs_by_year;

      //Declare local instance variables.
      let all_years = manifest.build_years || [];
      let attestation_rows = [];
      let by_yr_lvl_parent = new Map();
      let by_yr_lvl_units = new Map();
      let enum_records = [];
      let now_utc = new Date().toISOString().replace(/\.\d{3}Z$/, "Z");

      for (let yr = -10000; yr < -500; yr += 100) {
        for (let lvl = 1; lvl <= 3; lvl++) {
          attestation_rows.push({
            year: yr,
            adm_level: lvl,
            status: "NOT_ATTESTED",
            coverage_pct: 0.0,
            unit_count: 0,
            notes: "Pre-state Palaeolithic/Neolithic/Bronze/Early Iron Age societies lacked territorial sub-administrative divisions."
          });
        }
      }

      //Function body
      for (let yi = 0; yi < all_years.length; yi++) {
        let yr = all_years[yi];
        let spec = specs_by_year.get(yr);

        if (!spec) {
          for (let lvl = 1; lvl <= 3; lvl++) {
            attestation_rows.push({
              year: yr,
              adm_level: lvl,
              status: "NOT_ATTESTED",
              coverage_pct: 0.0,
              unit_count: 0,
              notes: "No attested territorial sub-administrative units survive for this transitional antiquity year."
            });
          }
          continue;
        }
        let land_px = Math.max(1.0, Number(spec.land_px || 1));

        for (let lvl = 1; lvl <= 3; lvl++) {
          let mpath = path.join(RASTERS_DIR, `adm${lvl}`, `subadmin_adm${lvl}_meta_${yr}.json`);

          if (fs.existsSync(mpath)) {
            let meta = JSON.parse(fs.readFileSync(mpath, "utf8"));
            let units_meta = meta.units || [];

            if (units_meta.length > 0) {
              let px_sum = 0;
              let yr_rows = [];

              for (let ui = 0; ui < units_meta.length; ui++) {
                let u = units_meta[ui];
                let upop = (u.population !== null && u.population !== undefined) ? Math.round(Number(u.population)) : null;

                px_sum += Number(u.pixel_count || 0);
                let rec = {
                  year: yr,
                  adm_level: lvl,
                  entity_uid: u.entity_uid || "",
                  name: u.name,
                  population: upop,
                  parent_unit_name: u.parent_unit_name || "",
                  population_reliability: u.population_reliability || "unenumerated",
                  enumeration_source: u.enumeration_source || (upop === null ? "Unenumerated historical boundaries" : ""),
                  enumeration_method: u.enumeration_method || (upop === null ? "unenumerated_boundaries_only" : ""),
                  uncertainty_pct: (u.uncertainty_pct !== undefined) ? u.uncertainty_pct : null
                };

                enum_records.push(rec);
                yr_rows.push(rec);
                if (upop !== null && rec.parent_unit_name) {
                  let pk = `${yr}|${lvl}|${rec.parent_unit_name.trim().toLowerCase()}`;

                  by_yr_lvl_parent.set(pk, (by_yr_lvl_parent.get(pk) || 0) + upop);
                }
              }
              by_yr_lvl_units.set(`${yr}|${lvl}`, yr_rows);
              attestation_rows.push({
                year: yr,
                adm_level: lvl,
                status: "ATTESTED_COVERED",
                coverage_pct: Math.round((100.0*px_sum/land_px)*100)/100,
                unit_count: units_meta.length,
                notes: `Attested European ADM${lvl} polygons from primary HGIS/official GIS sources.`
              });
              continue;
            }
          }
          let reason = (lvl === 2)
            ? "ADM2 divisions unattested in classical antiquity / early medieval Europe."
            : "ADM3 local municipal/district cadastres unattested prior to early modern / modern fiscal registers.";

          attestation_rows.push({
            year: yr,
            adm_level: lvl,
            status: "NOT_ATTESTED",
            coverage_pct: 0.0,
            unit_count: 0,
            notes: reason
          });
        }
      }

      let reconciliation = [];

      for (let yi = 0; yi < all_years.length; yi++) {
        let yr = all_years[yi];

        for (let lvl = 1; lvl <= 2; lvl++) {
          let rows = by_yr_lvl_units.get(`${yr}|${lvl}`) || [];

          for (let ri = 0; ri < rows.length; ri++) {
            let p_rec = rows[ri];

            if (p_rec.population === null || p_rec.population <= 0) continue;
            let pk = `${yr}|${lvl + 1}|${String(p_rec.name || "").trim().toLowerCase()}`;
            let child_sum = by_yr_lvl_parent.get(pk) || 0;

            if (child_sum > 0) {
              let rel_diff = Math.abs(child_sum - p_rec.population)/p_rec.population;

              reconciliation.push({
                year: yr,
                parent_level: lvl,
                parent_name: p_rec.name,
                parent_pop: Math.round(p_rec.population*100)/100,
                children_sum: Math.round(child_sum*100)/100,
                rel_diff: Math.round(rel_diff*100000)/100000
              });
            }
          }
        }
      }

      fs.writeFileSync(
        path.join(SUBADMIN_HGIS, "subadmin_skipped_years.json"),
        JSON.stringify({
          schema_version: "3.0_attested_subadmin",
          region: "MAGNETIC",
          skipped_years: manifest.skipped_rows || []
        }, null, 2),
        "utf8"
      );

      fs.writeFileSync(
        path.join(SUBADMIN_HGIS, "adm_level_attestation.json"),
        JSON.stringify({
          schema_version: "4.0_adm123_attestation",
          region: "MAGNETIC",
          updated_at_utc: now_utc,
          entries: attestation_rows
        }, null, 2),
        "utf8"
      );

      fs.writeFileSync(
        path.join(SUBADMIN_HGIS, "subadmin_adm_enumerations.json"),
        JSON.stringify({
          schema_version: "4.0_adm123_enumerations",
          region: "MAGNETIC",
          updated_at_utc: now_utc,
          record_count: enum_records.length,
          reconciliation_checks: reconciliation.slice(0, 500),
          records: enum_records
        }, null, 2),
        "utf8"
      );

      let csv_lines = ["region,year,adm_level,entity_uid,name,parent_unit_name,population,reliability,source,method,uncertainty_pct"];

      for (let i = 0; i < enum_records.length; i++) {
        let r = enum_records[i];

        csv_lines.push([
          "MAGNETIC", r.year, r.adm_level,
          this.csvCell(r.entity_uid),
          this.csvCell(r.name),
          this.csvCell(r.parent_unit_name),
          r.population === null ? "" : r.population,
          this.csvCell(r.population_reliability),
          this.csvCell(r.enumeration_source),
          this.csvCell(r.enumeration_method),
          r.uncertainty_pct === null ? "" : r.uncertainty_pct
        ].join(","));
      }
      fs.writeFileSync(
        path.join(SUBADMIN_HGIS, "subadmin_enumerations_for_literature_reviews.csv"),
        `${csv_lines.join("\n")}\n`,
        "utf8"
      );
    },


    /**
     * Orchestrates fast multi-threaded MAGNETIC raster, composite, QA, and ledger compilation.
     * @alias build_magnetic_rasters.main
     *
     * @param {Array<string>} arg0_argv
     */
    async main (arg0_argv) {
      //Convert from parameters
      let opts = this.parseArgs(arg0_argv);

      //Declare local instance variables.
      let t_start = Date.now();

      console.log(`[MAGNETIC Node Builder] workers=${opts.workers}, force=${opts.force}, skip_export=${opts.skip_export}`);

      if (!opts.skip_export) {
        let t_exp = Date.now();
        let exp_args = [path.join(SCRIPTS_DIR, "export_magnetic_year_specs.js")];

        if (opts.years) exp_args.push("--years", opts.years);
        if (opts.force) exp_args.push("--force");
        let res = cp.spawnSync(process.execPath, exp_args, { stdio: "inherit" });

        if (res.status !== 0) process.exit(res.status || 1);
        console.log(`[1/5] Exported specs in ${((Date.now() - t_exp)/1000).toFixed(2)}s`);
      }

      fs.mkdirSync(CACHE_DIR, { recursive: true });
      fs.mkdirSync(GRIDS_DIR, { recursive: true });
      fs.mkdirSync(QA_DIR, { recursive: true });
      fs.mkdirSync(RASTERS_DIR, { recursive: true });
      for (let lvl = 1; lvl <= 3; lvl++) {
        fs.mkdirSync(path.join(RASTERS_DIR, `adm${lvl}`), { recursive: true });
        fs.mkdirSync(path.join(QA_DIR, `adm${lvl}`), { recursive: true });
      }

      let manifest = JSON.parse(fs.readFileSync(path.join(SPECS_DIR, "specs_manifest.json"), "utf8"));
      let prev_hashes = (!opts.force && fs.existsSync(HASHES_PATH)) ? JSON.parse(fs.readFileSync(HASHES_PATH, "utf8")) : {};
      let new_hashes = Object.assign({}, prev_hashes);
      let specs_by_year = new Map();
      let emitted_years = manifest.emitted_years || [];

      for (let i = 0; i < emitted_years.length; i++) {
        let yr = emitted_years[i];
        let sp = path.join(SPECS_DIR, `year_${yr}.json`);

        if (fs.existsSync(sp)) specs_by_year.set(yr, JSON.parse(fs.readFileSync(sp, "utf8")));
      }

      //Wipe obsolete rasters for skipped years (only on full-timeline runs)
      let emitted_set = new Set(emitted_years);
      let build_years = manifest.build_years || [];

      if (!opts.years) {
        for (let i = 0; i < build_years.length; i++) {
          let yr = build_years[i];

          if (!emitted_set.has(yr)) {
            for (let p of [
              path.join(RASTERS_DIR, `subadmin_id_${yr}.png`),
              path.join(RASTERS_DIR, `subadmin_meta_${yr}.json`),
              path.join(QA_DIR, `qa_magnetic_${yr}.png`)
            ]) {
              if (fs.existsSync(p)) fs.unlinkSync(p);
            }
          }
        }
      }

      //Partition dirty vs clean per-level and composite groups
      let level_groups = new Map();
      let needed_keys = new Set();
      let clean_levels = 0;
      let yr_sigs = new Map();

      for (let yi = 0; yi < emitted_years.length; yi++) {
        let yr = emitted_years[yi];
        let spec = specs_by_year.get(yr);

        if (!spec) continue;
        let prev_y = prev_hashes[String(yr)] || {};
        let lvl_sigs = {};

        new_hashes[String(yr)] = new_hashes[String(yr)] || { levels: {} };
        for (let lvl = 1; lvl <= 3; lvl++) {
          let units = spec.levels[String(lvl)] || [];

          if (units.length === 0) continue;
          let g_parts = [spec.land_hash, String(lvl)];
          let m_parts = [];

          for (let ui = 0; ui < units.length; ui++) {
            let u = units[ui];

            g_parts.push(`${u.entity_uid}|${u.ev_idx}|${u.is_island ? 1 : 0}|${u.priority}`);
            m_parts.push(`${u.name}|${u.parent_unit_name}|${u.population}|${u.population_reliability}|${u.enumeration_source}`);
          }
          let gsig = this.sha256Short(g_parts.join(";"));
          let full_h = this.sha256Short(`${gsig}#${m_parts.join(";")}`);
          let png_p = path.join(RASTERS_DIR, `adm${lvl}`, `subadmin_adm${lvl}_id_${yr}.png`);
          let meta_p = path.join(RASTERS_DIR, `adm${lvl}`, `subadmin_adm${lvl}_meta_${yr}.json`);
          let qa_p = spec.render_lvl_qa ? path.join(QA_DIR, `adm${lvl}`, `qa_adm${lvl}_${yr}.png`) : null;
          let grid_p = path.join(GRIDS_DIR, `L${lvl}_${gsig}.zlib`);

          lvl_sigs[lvl] = { gsig: gsig, full_h: full_h, grid_p: grid_p };
          let is_clean = !opts.force && prev_y.levels && prev_y.levels[String(lvl)] === full_h &&
            fs.existsSync(png_p) && fs.existsSync(meta_p) && fs.existsSync(grid_p) &&
            (!qa_p || fs.existsSync(qa_p));

          if (is_clean) {
            clean_levels++;
            continue;
          }
          new_hashes[String(yr)].levels[String(lvl)] = full_h;
          let gkey = `${lvl}|${gsig}|${spec.land_hash}`;

          if (!level_groups.has(gkey)) {
            let base_units = units.map(function (arg0_u) {
              return {
                entity_uid: arg0_u.entity_uid,
                ev_idx: arg0_u.ev_idx,
                border_source: arg0_u.border_source,
                priority: arg0_u.priority,
                is_island: arg0_u.is_island,
                is_city_state: arg0_u.is_city_state,
                is_survey_border: arg0_u.is_survey_border,
                historically_invariant_border: arg0_u.historically_invariant_border,
                rep_xy: arg0_u.rep_xy
              };
            });

            for (let ui = 0; ui < units.length; ui++) needed_keys.add(`${units[ui].entity_uid}|${units[ui].ev_idx}`);
            level_groups.set(gkey, {
              type: "level_group",
              lvl: lvl,
              gsig: gsig,
              land_mask_path: path.join(SPECS_DIR, "land_masks", `${spec.land_hash}.bin`),
              grid_cache_path: grid_p,
              base_units: base_units,
              years: []
            });
          }
          let overrides = units.map(function (arg0_u) {
            return {
              name: arg0_u.name,
              parent_unit_name: arg0_u.parent_unit_name,
              population: arg0_u.population,
              population_reliability: arg0_u.population_reliability,
              enumeration_source: arg0_u.enumeration_source,
              enumeration_method: arg0_u.enumeration_method,
              uncertainty_pct: arg0_u.uncertainty_pct,
              source: arg0_u.source,
              is_city_state: arg0_u.is_city_state
            };
          });

          level_groups.get(gkey).years.push({
            year: yr,
            png_path: png_p,
            meta_path: meta_p,
            qa_path: qa_p,
            unit_overrides: overrides
          });
        }
        yr_sigs.set(yr, lvl_sigs);
      }

      let lvl_jobs = Array.from(level_groups.values());

      console.log(`[2/5] Level tasks: ${lvl_jobs.length} unique geometry groups (${clean_levels} level-years cached); loading ${needed_keys.size} geometry slices...`);
      let t_geom = Date.now();
      let geom_map = await this.loadNeededGeometries(needed_keys);

      console.log(`[3/5] Loaded ${Object.keys(geom_map).length} geometries in ${((Date.now() - t_geom)/1000).toFixed(2)}s; rasterising across ${opts.workers} workers...`);

      for (let i = 0; i < lvl_jobs.length; i++) {
        let j = lvl_jobs[i];
        let sub_g = {};

        for (let ui = 0; ui < j.base_units.length; ui++) {
          let gk = `${j.base_units[ui].entity_uid}|${j.base_units[ui].ev_idx}`;

          if (geom_map[gk]) sub_g[gk] = geom_map[gk];
        }
        j.geom_map = sub_g;
      }

      let t_r = Date.now();

      await this.runWorkerPool(lvl_jobs, opts.workers);
      geom_map = null;
      console.log(`[4/5] Level rasters + QA finished in ${((Date.now() - t_r)/1000).toFixed(2)}s; building composites...`);

      //Composite groups
      let comp_groups = new Map();
      let clean_comp = 0;

      for (let yi = 0; yi < emitted_years.length; yi++) {
        let yr = emitted_years[yi];
        let spec = specs_by_year.get(yr);

        if (!spec) continue;
        let ls = yr_sigs.get(yr) || {};
        let s1 = ls[1] || null;
        let s2 = ls[2] || null;

        if (!s1 && !s2) continue;
        let c_gsig = this.sha256Short(`${spec.land_hash}|${s1 ? s1.gsig : "none"}|${s2 ? s2.gsig : "none"}`);
        let c_full = this.sha256Short(`${spec.land_hash}|${s1 ? s1.full_h : "none"}|${s2 ? s2.full_h : "none"}`);
        let png_p = path.join(RASTERS_DIR, `subadmin_id_${yr}.png`);
        let meta_p = path.join(RASTERS_DIR, `subadmin_meta_${yr}.json`);
        let qa_p = spec.render_comp_qa ? path.join(QA_DIR, `qa_magnetic_${yr}.png`) : null;
        let prev_y = prev_hashes[String(yr)] || {};

        if (!opts.force && prev_y.comp === c_full && fs.existsSync(png_p) && fs.existsSync(meta_p) && (!qa_p || fs.existsSync(qa_p))) {
          clean_comp++;
          continue;
        }
        new_hashes[String(yr)].comp = c_full;
        if (!comp_groups.has(c_gsig)) {
          let u1_raw = spec.levels["1"] || [];
          let u2_raw = spec.levels["2"] || [];

          comp_groups.set(c_gsig, {
            type: "comp_group",
            land_mask_path: path.join(SPECS_DIR, "land_masks", `${spec.land_hash}.bin`),
            grid1_cache_path: s1 ? s1.grid_p : null,
            grid2_cache_path: s2 ? s2.grid_p : null,
            base_u1: u1_raw.map(function (arg0_u, arg1_i) {
              return { id: arg1_i + 1, entity_uid: arg0_u.entity_uid, adm_level: 1, source: arg0_u.source, border_source: arg0_u.border_source, is_island: arg0_u.is_island, is_city_state: arg0_u.is_city_state, is_survey_border: arg0_u.is_survey_border, historically_invariant_border: arg0_u.historically_invariant_border };
            }),
            base_u2: u2_raw.map(function (arg0_u, arg1_i) {
              return { id: arg1_i + 1, entity_uid: arg0_u.entity_uid, adm_level: 2, source: arg0_u.source, border_source: arg0_u.border_source, is_island: arg0_u.is_island, is_city_state: arg0_u.is_city_state, is_survey_border: arg0_u.is_survey_border, historically_invariant_border: arg0_u.historically_invariant_border };
            }),
            years: []
          });
        }
        comp_groups.get(c_gsig).years.push({
          year: yr,
          png_path: png_p,
          meta_path: meta_p,
          qa_path: qa_p,
          u1: spec.levels["1"] || [],
          u2: spec.levels["2"] || []
        });
      }

      let comp_jobs = Array.from(comp_groups.values());
      let t_c = Date.now();

      await this.runWorkerPool(comp_jobs, opts.workers);
      console.log(`[5/5] Composites (${comp_jobs.length} unique, ${clean_comp} cached) + ledgers finished in ${((Date.now() - t_c)/1000).toFixed(2)}s`);

      let specs_by_year_all = new Map(specs_by_year);

      for (let i = 0; i < build_years.length; i++) {
        let yr = build_years[i];

        if (!specs_by_year_all.has(yr)) {
          let sp_all = path.join(SPECS_DIR, `year_${yr}.json`);

          if (fs.existsSync(sp_all)) specs_by_year_all.set(yr, JSON.parse(fs.readFileSync(sp_all, "utf8")));
        }
      }
      this.writeGlobalLedgers(manifest, specs_by_year_all);
      fs.writeFileSync(HASHES_PATH, JSON.stringify(new_hashes, null, 2), "utf8");
      console.log(`DONE MAGNETIC Node pipeline in ${((Date.now() - t_start)/1000).toFixed(2)}s`);
    }
  };

  if (require.main === module) {
    build_magnetic_rasters.main(process.argv.slice(2)).catch(function (arg0_err) {
      console.error(arg0_err);
      process.exit(1);
    });
  } else {
    module.exports = { build_magnetic_rasters: build_magnetic_rasters };
  }
}
