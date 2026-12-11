//Import modules
let fs = require("node:fs");
let path = require("node:path");
let { PNG } = require("pngjs");
let GeosFramework = require(path.resolve(__dirname, "../../../UF/js/geospatiale/geos_framework.js"));
let { DefactoIndex } = require(path.join(__dirname, "A_build_defacto_index.js"));
let sc = require(path.join(__dirname, "subadmin_common.js"));
let { uf_time } = require(path.join(__dirname, "uf_time.js"));
let { GRID_H, GRID_W, viscount_subadmin_io } = require(path.resolve(
  __dirname,
  "../../1.data_raw/population_regional/_shared/lib/viscount_subadmin_io.js"
));

//Initialise constants
let REGIONS = [
  "CENTAUR", "POLARIS", "PRETA", "JADE", "INDUS", "CASTLE", "MANDALA",
  "SARAY", "HANDBOOK", "MAGNETIC", "QUIPU", "JAGUAR", "AUSTRAL", "NICETHI"
];
let REPORTS_DIR = path.join(__dirname, "reports");
let SVEA_ROOT = path.resolve(__dirname, "../../..");

//Initialise functions
{
  let pointInRing = function (arg0_lon, arg1_lat, arg2_ring) {
    let inside = false;
    let n = arg2_ring.length;
    for (let i = 0, j = n - 1; i < n; j = i++) {
      let xi = arg2_ring[i][0];
      let yi = arg2_ring[i][1];
      let xj = arg2_ring[j][0];
      let yj = arg2_ring[j][1];
      if ((yi > arg1_lat) !== (yj > arg1_lat)) {
        let denom = Math.abs(yj - yi) < 1e-12 ? 1e-12 : (yj - yi);
        let x_int = xj + (arg1_lat - yj)*(xi - xj)/denom;
        if (arg0_lon < x_int) inside = !inside;
      }
    }
    //Return statement
    return inside;
  };

  let pointInSinglePolygon = function (arg0_lon, arg1_lat, arg2_rings) {
    if (!arg2_rings || arg2_rings.length === 0) return false;
    if (!pointInRing(arg0_lon, arg1_lat, arg2_rings[0])) return false;
    for (let i = 1; i < arg2_rings.length; i++) {
      if (pointInRing(arg0_lon, arg1_lat, arg2_rings[i])) return false;
    }
    //Return statement
    return true;
  };

  let pointInGeojson = function (arg0_lon, arg1_lat, arg2_gj) {
    if (!arg2_gj || !arg2_gj.coordinates) return false;
    if (arg2_gj.type === "Polygon") {
      //Return statement
      return pointInSinglePolygon(arg0_lon, arg1_lat, arg2_gj.coordinates);
    }
    if (arg2_gj.type === "MultiPolygon") {
      for (let i = 0; i < arg2_gj.coordinates.length; i++) {
        if (pointInSinglePolygon(arg0_lon, arg1_lat, arg2_gj.coordinates[i])) return true;
      }
    }
    //Return statement
    return false;
  };

  let adm_comprehensiveness_audit = {
    /**
     * Returns canonical VISCOUNT/HYDE years from `-3000` to `2026`.
     * @alias adm_comprehensiveness_audit.getAuditYears
     *
     * @returns {Array<number>}
     */
    getAuditYears () {
      let yrs = [];
      for (let y = -3000; y <= 1700; y += 100) yrs.push(y);
      for (let y = 1710; y <= 1950; y += 10) yrs.push(y);
      for (let y = 1951; y <= 2026; y += 1) yrs.push(y);

      //Return statement
      return yrs;
    },

    /**
     * Loads `2160x4320` boolean domain mask for a region with JSON5 fallback.
     * @alias adm_comprehensiveness_audit.loadRegionDomainMaskFixed
     *
     * @param {string} arg0_region
     *
     * @returns {Uint8Array|null}
     */
    loadRegionDomainMaskFixed (arg0_region) {
      let reg = String(arg0_region).toUpperCase();
      let dom = viscount_subadmin_io.loadProjectMacroDomainMask(SVEA_ROOT, reg);
      if (dom) {
        for (let i = 0; i < dom.length; i++) {
          if (dom[i]) return dom;
        }
      }

      let reg_dir = path.join(SVEA_ROOT, "histmap/1.data_raw/population_regional", reg);
      if (!fs.existsSync(reg_dir)) return null;
      let man_dir = path.join(reg_dir, "manifests");
      let scan_dirs = fs.existsSync(man_dir) ? [man_dir, reg_dir] : [reg_dir];
      let manifest_path = null;
      for (let d = 0; d < scan_dirs.length && !manifest_path; d++) {
        let files = fs.readdirSync(scan_dirs[d]).sort();
        for (let i = 0; i < files.length; i++) {
          if (/areal_masks.*\.json5?$/i.test(files[i])) {
            manifest_path = path.join(scan_dirs[d], files[i]);
            break;
          }
        }
      }
      if (!manifest_path) return null;

      let raw_txt = fs.readFileSync(manifest_path, "utf8");
      let re_dm = /(?:domain_mask_png|mask_path)["']?\s*:\s*["']([^"']+)["']/g;
      let m;
      let union_dom = null;
      while ((m = re_dm.exec(raw_txt)) !== null) {
        let mp = path.join(SVEA_ROOT, m[1]);
        if (!fs.existsSync(mp)) continue;
        let png = PNG.sync.read(fs.readFileSync(mp));
        if (!union_dom) union_dom = new Uint8Array(GRID_H*GRID_W);
        for (let p = 0; p < union_dom.length; p++) {
          let o = p*4;
          if (png.data[o + 3] > 0 && (png.data[o] + png.data[o + 1] + png.data[o + 2]) > 0) union_dom[p] = 1;
        }
      }

      //Return statement
      return union_dom;
    },

    /**
     * Samples global land pixels at `arg1_step` spacing (`~0,83 deg`) with `km2` weights.
     * @alias adm_comprehensiveness_audit.buildGlobalSampleGrid
     *
     * @param {Uint8Array} arg0_land_mask
     * @param {number} [arg1_step=10]
     *
     * @returns {Object}
     */
    buildGlobalSampleGrid (arg0_land_mask, arg1_step) {
      let step = (arg1_step !== undefined) ? Math.max(1, Math.trunc(arg1_step)) : 10;
      let ys = [];
      let xs = [];
      let lons = [];
      let lats = [];
      let km2_w = [];

      for (let r = 0; r < GRID_H; r += step) {
        let lat = 90.0 - (r + 0.5)*(180.0/GRID_H);
        let w = Math.max(0.01, Math.cos(lat*Math.PI/180.0))*85.44*(step*step);
        let row_off = r*GRID_W;
        for (let c = 0; c < GRID_W; c += step) {
          if (arg0_land_mask[row_off + c]) {
            ys.push(r);
            xs.push(c);
            lons.push(-180.0 + (c + 0.5)*(360.0/GRID_W));
            lats.push(lat);
            km2_w.push(w);
          }
        }
      }

      //Return statement
      return {
        full_xs: Int32Array.from(xs),
        full_ys: Int32Array.from(ys),
        km2_w: Float64Array.from(km2_w),
        lats: Float64Array.from(lats),
        lons: Float64Array.from(lons)
      };
    },

    /**
     * Finds indices of sample points inside `arg0_geom` using Flatbush bbox prefiltering + exact ring ray-casting.
     * @alias adm_comprehensiveness_audit.mapGeomsToPoints
     *
     * @param {Object|null} arg0_geom
     * @param {Float64Array} arg1_lons
     * @param {Float64Array} arg2_lats
     * @param {Object|null} arg3_pt_tree
     *
     * @returns {Array<number>}
     */
    mapGeomsToPoints (arg0_geom, arg1_lons, arg2_lats, arg3_pt_tree) {
      if (!arg0_geom || !arg3_pt_tree) return [];
      let b = GeosFramework.bounds(arg0_geom);
      if (!b) return [];
      let hits = arg3_pt_tree.search(b[0], b[1], b[2], b[3]);
      if (!hits || hits.length === 0) return [];
      let out = [];
      for (let i = 0; i < hits.length; i++) {
        let pi = hits[i];
        if (pointInGeojson(arg1_lons[pi], arg2_lats[pi], arg0_geom)) out.push(pi);
      }

      //Return statement
      return out;
    },

    /**
     * Loads `shards/<REGION>.jsonl` records via UTF-8 safe chunked streaming to bypass V8 string limits.
     * @alias adm_comprehensiveness_audit.loadShardRecords
     */
    loadShardRecords (arg0_region) {
      let sp = path.join(sc.SHARDS_DIR, `${arg0_region}.jsonl`);
      if (!fs.existsSync(sp)) return [];
      let recs = [];
      let fd = fs.openSync(sp, "r");
      let chunk_sz = 16*1024*1024;
      let buf = Buffer.allocUnsafe(chunk_sz);
      let rem = Buffer.alloc(0);
      try {
        while (true) {
          let n = fs.readSync(fd, buf, 0, chunk_sz, null);
          if (n <= 0) break;
          let combined = rem.length > 0 ? Buffer.concat([rem, buf.subarray(0, n)]) : buf.subarray(0, n);
          let last_nl = combined.lastIndexOf(10);
          if (last_nl === -1) {
            rem = Buffer.from(combined);
            continue;
          }
          let text_part = combined.subarray(0, last_nl).toString("utf8");
          let lines = text_part.split(/\r?\n/);
          for (let i = 0; i < lines.length; i++) {
            let s = lines[i].trim();
            if (s) recs.push(JSON.parse(s));
          }
          rem = Buffer.from(combined.subarray(last_nl + 1));
        }
        if (rem.length > 0) {
          let tail = rem.toString("utf8").trim();
          if (tail) recs.push(JSON.parse(tail));
        }
      } finally {
        fs.closeSync(fd);
      }
      //Return statement
      return recs;
    },

    /**
     * Scans `rasters/` and `rasters/adm{1,2,3}/` metadata JSONs for per-year stats.
     * @alias adm_comprehensiveness_audit.scanRegionRasters
     */
    scanRegionRasters (arg0_sub_dir) {
      let rdir = path.join(arg0_sub_dir, "rasters");
      let by_year = new Map();
      if (fs.existsSync(rdir) && fs.statSync(rdir).isDirectory()) {
        let files = fs.readdirSync(rdir);
        for (let i = 0; i < files.length; i++) {
          let m = /^subadmin_meta_(-?\d+)\.json$/i.exec(files[i]);
          if (!m) continue;
          let yr = parseInt(m[1], 10);
          try {
            let d = JSON.parse(fs.readFileSync(path.join(rdir, files[i]), "utf8"));
            let raw_u = d.units || [];
            let units = Array.isArray(raw_u) ? raw_u : Object.values(raw_u);
            let enum_cnt = 0;
            let adm_tagged = 0;
            let rel_cnt = {};
            for (let x = 0; x < units.length; x++) {
              let u = units[x];
              if (u.adm_level !== undefined && u.adm_level !== null) adm_tagged++;
              if (u.population !== undefined && u.population !== null) enum_cnt++;
              let rel = String(u.population_reliability || ((u.population !== undefined && u.population !== null) ? "legacy_enumerated" : "unenumerated"));
              rel_cnt[rel] = (rel_cnt[rel] || 0) + 1;
            }
            by_year.set(yr, {
              adm_tagged: adm_tagged,
              enum_count: enum_cnt,
              rel_counts: rel_cnt,
              unit_count: units.length
            });
          } catch (e) {}
        }
      }

      let per_level_years = { 1: new Set(), 2: new Set(), 3: new Set() };
      for (let lvl = 1; lvl <= 3; lvl++) {
        let ldir = path.join(rdir, `adm${lvl}`);
        if (fs.existsSync(ldir) && fs.statSync(ldir).isDirectory()) {
          let re_lvl = new RegExp(`^subadmin_adm${lvl}_meta_(-?\\d+)\\.json$`, "i");
          let files = fs.readdirSync(ldir);
          for (let i = 0; i < files.length; i++) {
            let m = re_lvl.exec(files[i]);
            if (m && fs.existsSync(path.join(ldir, `subadmin_adm${lvl}_id_${m[1]}.png`))) {
              per_level_years[lvl].add(parseInt(m[1], 10));
            }
          }
        }
      }

      //Return statement
      return [by_year, per_level_years];
    },

    /**
     * Audits one macroregion across all canonical years and ADM1/ADM2/ADM3 tiers.
     * @alias adm_comprehensiveness_audit.evaluateRegion
     */
    async evaluateRegion (arg0_region, arg1_defacto, arg2_global_grid, arg3_years) {
      let reg = String(arg0_region).toUpperCase();
      let reg_dir = path.join(SVEA_ROOT, "histmap/1.data_raw/population_regional", reg);
      let sub_dir = path.join(reg_dir, "_shared/subadmin");
      let { full_xs, full_ys, g_km2, g_lats, g_lons, g_pt_to_defacto } = arg2_global_grid;

      let dom_mask = this.loadRegionDomainMaskFixed(reg);
      let reg_indices = [];
      if (dom_mask) {
        for (let i = 0; i < full_ys.length; i++) {
          if (dom_mask[full_ys[i]*GRID_W + full_xs[i]]) reg_indices.push(i);
        }
      } else {
        for (let i = 0; i < g_lons.length; i++) reg_indices.push(i);
      }

      let n_pts = reg_indices.length;
      let lons = new Float64Array(n_pts);
      let lats = new Float64Array(n_pts);
      let km2_w = new Float64Array(n_pts);
      let pt_bboxes = new Array(n_pts);
      let total_dom_km2 = 0.0;
      let pt_to_defacto_geoms = new Map();

      for (let i = 0; i < n_pts; i++) {
        let g_i = reg_indices[i];
        lons[i] = g_lons[g_i];
        lats[i] = g_lats[g_i];
        km2_w[i] = g_km2[g_i];
        total_dom_km2 += km2_w[i];
        pt_bboxes[i] = [lons[i], lats[i], lons[i], lats[i]];
        let dg = g_pt_to_defacto.get(g_i);
        if (dg && dg.length > 0) pt_to_defacto_geoms.set(i, dg);
      }
      let pt_tree = n_pts > 0 ? GeosFramework.buildSpatialIndex(pt_bboxes) : null;

      let recs = this.loadShardRecords(reg);
      let rec_timelines = [];
      for (let ri = 0; ri < recs.length; ri++) {
        let tl = (recs[ri].timeline || []).slice().sort(function (a, b) { return Math.trunc(a.ts) - Math.trunc(b.ts); });
        let ev_pts = [];
        let last_pts = null;
        for (let ei = 0; ei < tl.length; ei++) {
          let ev = tl[ei];
          let g = ev.geom;
          if (!g) {
            ev_pts.push([Math.trunc(ev.ts), null, null]);
            continue;
          }
          let cset;
          if (g === "SAME" && last_pts !== null) {
            cset = last_pts;
          } else {
            let sg = await GeosFramework.repairPolygonal(g);
            cset = sg ? this.mapGeomsToPoints(sg, lons, lats, pt_tree) : [];
            last_pts = cset;
          }
          ev_pts.push([Math.trunc(ev.ts), cset, parseInt(ev.adm_level !== undefined ? ev.adm_level : 1, 10)]);
        }
        rec_timelines.push(ev_pts);
      }

      let [raster_by_yr, per_level_rasters] = this.scanRegionRasters(sub_dir);
      let attest_present = fs.existsSync(path.join(sub_dir, "adm_level_attestation.json"));
      let enum_present = fs.existsSync(path.join(sub_dir, "subadmin_adm_enumerations.json"));

      let audit_rep_path = path.join(REPORTS_DIR, `${reg}_audit.json`);
      let sharp_cutoffs = 0;
      if (fs.existsSync(audit_rep_path)) {
        try { sharp_cutoffs = parseInt(JSON.parse(fs.readFileSync(audit_rep_path, "utf8")).sharp_frame_cutoff_count || 0, 10); } catch (e) {}
      }

      let year_rows = [];
      let pt_cursors = new Int32Array(rec_timelines.length);
      let pt_states = new Array(rec_timelines.length).fill(null);

      for (let yi = 0; yi < arg3_years.length; yi++) {
        let yr = arg3_years[yi];
        let ty = uf_time.dateToTs(yr, 7, 1);

        let cnt_lvl = { 1: 0, 2: 0, 3: 0 };
        let cov_pts = { 1: new Set(), 2: new Set(), 3: new Set() };
        for (let ri = 0; ri < rec_timelines.length; ri++) {
          let tl = rec_timelines[ri];
          let c = pt_cursors[ri];
          while (c < tl.length && tl[c][0] <= ty) {
            pt_states[ri] = (tl[c][1] === null) ? null : [tl[c][1], tl[c][2]];
            c++;
          }
          pt_cursors[ri] = c;
          let st = pt_states[ri];
          if (st !== null) {
            let [cset, lvl] = st;
            if (lvl >= 1 && lvl <= 3) {
              cnt_lvl[lvl]++;
              for (let k = 0; k < cset.length; k++) cov_pts[lvl].add(cset[k]);
            }
          }
        }

        let def_km2 = 0.0;
        let polity_pts = new Map();
        let polity_names = new Map();
        for (let [pi, g_idxs] of pt_to_defacto_geoms.entries()) {
          let matched_sid = null;
          for (let gi = 0; gi < g_idxs.length && matched_sid === null; gi++) {
            let iv_list = arg1_defacto._geom_to_intervals[g_idxs[gi]];
            for (let xi = 0; xi < iv_list.length; xi++) {
              let iv = arg1_defacto.intervals[iv_list[xi]];
              if (iv.t_start <= ty && ty < iv.t_end) {
                matched_sid = parseInt(iv.state_id, 10);
                polity_names.set(matched_sid, iv.name);
                break;
              }
            }
          }
          if (matched_sid !== null) {
            def_km2 += km2_w[pi];
            if (!polity_pts.has(matched_sid)) polity_pts.set(matched_sid, []);
            polity_pts.get(matched_sid).push(pi);
          }
        }

        let cov_pct = {};
        let uncovered_polities = { 1: [], 2: [], 3: [] };
        let denom = def_km2 > 0 ? def_km2 : total_dom_km2;
        for (let lvl = 1; lvl <= 3; lvl++) {
          let cset = cov_pts[lvl];
          let cov_km2 = 0.0;
          for (let pi of cset) cov_km2 += km2_w[pi];
          cov_pct[lvl] = denom > 0 ? Number(Math.min(100.0, 100.0*cov_km2/denom).toFixed(1)) : 0.0;

          if (cnt_lvl[lvl] === 0 && polity_pts.size > 0) {
            let top_p = Array.from(polity_pts.entries()).sort(function (a, b) { return b[1].length - a[1].length; }).slice(0, 4);
            uncovered_polities[lvl] = top_p.map(function (kv) { return polity_names.get(kv[0]); });
          } else if (polity_pts.size > 0) {
            let gaps = [];
            for (let [sid, pis] of polity_pts.entries()) {
              if (pis.length < 2) continue;
              let hit = 0;
              for (let k = 0; k < pis.length; k++) {
                if (cset.has(pis[k])) hit++;
              }
              if (hit/pis.length < 0.35) gaps.push([pis.length, polity_names.get(sid)]);
            }
            gaps.sort(function (a, b) {
              if (b[0] !== a[0]) return b[0] - a[0];
              return String(b[1]).localeCompare(String(a[1]));
            });
            uncovered_polities[lvl] = gaps.slice(0, 4).map(function (g) { return g[1]; });
          }
        }

        let rmeta = raster_by_yr.get(yr) || {};
        let r_units = parseInt(rmeta.unit_count || 0, 10);
        let r_enum = parseInt(rmeta.enum_count || 0, 10);
        let enum_pct = r_units > 0 ? Number((100.0*r_enum/r_units).toFixed(1)) : 0.0;

        year_rows.push({
          adm_tagged_units: parseInt(rmeta.adm_tagged || 0, 10),
          defacto_km2: Math.round(def_km2),
          defacto_polities: polity_pts.size,
          has_l1_raster: per_level_rasters[1].has(yr),
          has_l2_raster: per_level_rasters[2].has(yr),
          has_l3_raster: per_level_rasters[3].has(yr),
          l1_cov_pct: cov_pct[1],
          l1_gaps: uncovered_polities[1],
          l1_units: cnt_lvl[1],
          l2_cov_pct: cov_pct[2],
          l2_gaps: uncovered_polities[2],
          l2_units: cnt_lvl[2],
          l3_cov_pct: cov_pct[3],
          l3_gaps: uncovered_polities[3],
          l3_units: cnt_lvl[3],
          raster_enum: r_enum,
          raster_enum_pct: enum_pct,
          raster_units: r_units,
          year: yr
        });
      }

      let mean_fn = function (arr) {
        if (arr.length === 0) return 0.0;
        let s = 0.0;
        for (let i = 0; i < arr.length; i++) s += arr[i];
        return Number((s/arr.length).toFixed(1));
      };

      let l1_cov_vals = year_rows.filter(function (r) { return r.defacto_polities > 0; }).map(function (r) { return r.l1_cov_pct; });
      let l2_cov_vals = year_rows.filter(function (r) { return r.year >= 1800; }).map(function (r) { return r.l2_cov_pct; });
      let l3_cov_vals = year_rows.filter(function (r) { return r.year >= 1900; }).map(function (r) { return r.l3_cov_pct; });
      let enum_vals = year_rows.filter(function (r) { return r.raster_units > 0; }).map(function (r) { return r.raster_enum_pct; });

      let summary = {
        attestation_ledger_present: attest_present,
        domain_km2: Math.round(total_dom_km2),
        enum_ledger_present: enum_present,
        mean_l1_cov_when_polities: mean_fn(l1_cov_vals),
        mean_l2_cov_1800_2026: mean_fn(l2_cov_vals),
        mean_l3_cov_1900_2026: mean_fn(l3_cov_vals),
        mean_raster_enum_pct: mean_fn(enum_vals),
        per_level_raster_counts: {
          "1": per_level_rasters[1].size,
          "2": per_level_rasters[2].size,
          "3": per_level_rasters[3].size
        },
        region: reg,
        shard_entities: recs.length,
        sharp_frame_cutoffs: sharp_cutoffs,
        signoff_v9_present: fs.existsSync(path.join(sub_dir, "adm123_audit_signoff.json")),
        years_audited: year_rows.length,
        years_with_l1: year_rows.filter(function (r) { return r.l1_units > 0; }).length,
        years_with_l2: year_rows.filter(function (r) { return r.l2_units > 0; }).length,
        years_with_l3: year_rows.filter(function (r) { return r.l3_units > 0; }).length
      };

      //Return statement
      return { summary: summary, years: year_rows };
    },

    /**
     * Formats human-readable `.txt` comprehensiveness report across audited regions.
     * @alias adm_comprehensiveness_audit.formatTxtReport
     */
    formatTxtReport (arg0_results, arg1_elapsed) {
      let lines = [];
      let utc = new Date().toISOString().replace("T", " ").replace(/\.\d+Z$/, " UTC");
      let n_yrs = (arg0_results.length > 0) ? arg0_results[0].years.length : 149;

      lines.push("================================================================================");
      lines.push("VISCOUNT ADM1 / ADM2 / ADM3 YEAR-BY-YEAR COMPREHENSIVENESS AUDIT");
      lines.push(`Generated: ${utc} | Elapsed: ${arg1_elapsed.toFixed(1)}s`);
      lines.push(`Scope: 14 canonical macroregions | Years: -3000..2026 (${n_yrs} canonical HYDE windows)`);
      lines.push("================================================================================");
      lines.push("");
      lines.push("1. GLOBAL SUMMARY MATRIX");
      lines.push("-".repeat(118));
      lines.push(
        `${"REGION".padEnd(9)} | ${"SHARD".padStart(6)} | ${"YRS_L1".padStart(6)} | ${"YRS_L2".padStart(6)} | ${"YRS_L3".padStart(6)} | ` +
        `${"L1_COV%".padStart(7)} | ${"L2_1800+%".padStart(9)} | ${"L3_1900+%".padStart(9)} | ${"ENUM%".padStart(6)} | ` +
        `${"RAST(1/2/3)".padStart(11)} | ${"CUTOFF".padStart(6)} | ${"ATTEST".padStart(6)}`
      );
      lines.push("-".repeat(118));

      for (let i = 0; i < arg0_results.length; i++) {
        let s = arg0_results[i].summary;
        let pl = s.per_level_raster_counts;
        let rast_str = `${pl["1"]}/${pl["2"]}/${pl["3"]}`;
        let att_str = s.attestation_ledger_present ? "YES" : "NO";
        lines.push(
          `${String(s.region).padEnd(9)} | ${String(s.shard_entities).padStart(6)} | ${String(s.years_with_l1).padStart(6)} | ` +
          `${String(s.years_with_l2).padStart(6)} | ${String(s.years_with_l3).padStart(6)} | ` +
          `${s.mean_l1_cov_when_polities.toFixed(1).padStart(6)}% | ${s.mean_l2_cov_1800_2026.toFixed(1).padStart(8)}% | ` +
          `${s.mean_l3_cov_1900_2026.toFixed(1).padStart(8)}% | ${s.mean_raster_enum_pct.toFixed(1).padStart(5)}% | ` +
          `${rast_str.padStart(11)} | ${String(s.sharp_frame_cutoffs).padStart(6)} | ${att_str.padStart(6)}`
        );
      }
      lines.push("");

      for (let i = 0; i < arg0_results.length; i++) {
        let res = arg0_results[i];
        let s = res.summary;
        lines.push("================================================================================");
        lines.push(`REGION: ${s.region} (domain=${s.domain_km2.toFixed(0)} km2, shard_entities=${s.shard_entities}, sharp_cutoffs=${s.sharp_frame_cutoffs})`);
        lines.push("================================================================================");
        lines.push(
          `${"YEAR".padStart(6)} | ${"DEF".padStart(4)} | ${"L1_U".padStart(5)} ${"L1%".padStart(5)} | ` +
          `${"L2_U".padStart(5)} ${"L2%".padStart(5)} | ${"L3_U".padStart(5)} ${"L3%".padStart(5)} | ` +
          `${"R_UN".padStart(5)} ${"EN%".padStart(5)} ${"TAG".padStart(5)} | TOP GAPS / NOTES`
        );
        lines.push("-".repeat(118));
        for (let y = 0; y < res.years.length; y++) {
          let row = res.years[y];
          let gap_parts = [];
          if (row.defacto_polities > 0 && row.l1_gaps.length > 0) gap_parts.push(`L1:${row.l1_gaps.slice(0, 2).join(",")}`);
          if (row.defacto_polities > 0 && row.year >= 1500 && row.l2_gaps.length > 0) gap_parts.push(`L2:${row.l2_gaps.slice(0, 2).join(",")}`);
          if (row.defacto_polities > 0 && row.year >= 1850 && row.l3_gaps.length > 0) gap_parts.push(`L3:${row.l3_gaps.slice(0, 2).join(",")}`);
          let gap_str = gap_parts.join(" | ").slice(0, 70);
          lines.push(
            `${String(row.year).padStart(6)} | ${String(row.defacto_polities).padStart(4)} | ` +
            `${String(row.l1_units).padStart(5)} ${row.l1_cov_pct.toFixed(0).padStart(4)}% | ` +
            `${String(row.l2_units).padStart(5)} ${row.l2_cov_pct.toFixed(0).padStart(4)}% | ` +
            `${String(row.l3_units).padStart(5)} ${row.l3_cov_pct.toFixed(0).padStart(4)}% | ` +
            `${String(row.raster_units).padStart(5)} ${row.raster_enum_pct.toFixed(0).padStart(4)}% ${String(row.adm_tagged_units).padStart(5)} | ${gap_str}`
          );
        }
        lines.push("");
      }

      //Return statement
      return lines.join("\n");
    },

    /**
     * Runs the comprehensiveness audit across one or all 14 macroregions.
     * @alias adm_comprehensiveness_audit.runAudit
     */
    async runAudit (arg0_options) {
      let opts = arg0_options || {};
      let save_baseline = Boolean(opts.save_baseline);
      let single_reg = opts.region ? String(opts.region).toUpperCase() : "";
      let t0 = Date.now();
      fs.mkdirSync(REPORTS_DIR, { recursive: true });

      let defacto = await DefactoIndex.load();
      let land_mask = await viscount_subadmin_io.loadDomainLandMask(SVEA_ROOT);
      let years = this.getAuditYears();
      let grid = this.buildGlobalSampleGrid(land_mask, 10);

      let g_pt_bboxes = new Array(grid.lons.length);
      for (let i = 0; i < grid.lons.length; i++) g_pt_bboxes[i] = [grid.lons[i], grid.lats[i], grid.lons[i], grid.lats[i]];
      let g_tree = GeosFramework.buildSpatialIndex(g_pt_bboxes);
      let g_pt_to_defacto = new Map();
      for (let g_idx = 0; g_idx < defacto.geom_count; g_idx++) {
        let pis = this.mapGeomsToPoints(defacto.getGeom(g_idx), grid.lons, grid.lats, g_tree);
        for (let k = 0; k < pis.length; k++) {
          let pi = pis[k];
          if (!g_pt_to_defacto.has(pi)) g_pt_to_defacto.set(pi, []);
          g_pt_to_defacto.get(pi).push(g_idx);
        }
      }

      let global_grid = {
        full_xs: grid.full_xs,
        full_ys: grid.full_ys,
        g_km2: grid.km2_w,
        g_lats: grid.lats,
        g_lons: grid.lons,
        g_pt_to_defacto: g_pt_to_defacto
      };
      console.log(`[G_audit] Global sample grid (${grid.lons.length} land pts) & DefactoIndex mapped in ${((Date.now() - t0)/1000.0).toFixed(1)}s`);

      let target_regs = single_reg ? [single_reg] : REGIONS;
      let results = [];
      for (let i = 0; i < target_regs.length; i++) {
        let reg = target_regs[i];
        let t_r = Date.now();
        let res = await this.evaluateRegion(reg, defacto, global_grid, years);
        results.push(res);
        let s = res.summary;
        console.log(
          `[G_audit] ${reg.padEnd(9)} (${((Date.now() - t_r)/1000.0).toFixed(1)}s) | L1_yrs=${String(s.years_with_l1).padStart(3)} (${s.mean_l1_cov_when_polities.toFixed(1).padStart(5)}%) ` +
          `| L2_yrs=${String(s.years_with_l2).padStart(3)} (${s.mean_l2_cov_1800_2026.toFixed(1).padStart(5)}%) ` +
          `| L3_yrs=${String(s.years_with_l3).padStart(3)} (${s.mean_l3_cov_1900_2026.toFixed(1).padStart(5)}%) | enum=${s.mean_raster_enum_pct.toFixed(1).padStart(5)}%`
        );
      }

      let elapsed = (Date.now() - t0)/1000.0;
      let txt_body = this.formatTxtReport(results, elapsed);
      let out_txt = path.join(REPORTS_DIR, "viscount_adm123_comprehensiveness_audit.txt");
      let out_json = path.join(REPORTS_DIR, "viscount_adm123_comprehensiveness_audit.json");
      fs.writeFileSync(out_txt, txt_body, "utf8");
      if (save_baseline) {
        fs.writeFileSync(path.join(REPORTS_DIR, "viscount_adm123_comprehensiveness_audit_baseline.txt"), txt_body, "utf8");
      }
      fs.writeFileSync(out_json, JSON.stringify({
        generated_at_utc: new Date().toISOString().replace(/\.\d+Z$/, "Z"),
        regions: results
      }, null, 2), "utf8");
      console.log(`[G_audit] Wrote ${out_txt} and ${out_json} in ${elapsed.toFixed(1)}s`);

      //Return statement
      return { out_json: out_json, out_txt: out_txt, results: results };
    }
  };

  if (typeof global !== "undefined") global.adm_comprehensiveness_audit = adm_comprehensiveness_audit;
  if (typeof module !== "undefined" && module.exports) module.exports = adm_comprehensiveness_audit;
  if (require.main === module) {
    let argv = process.argv.slice(2);
    let save_base = argv.includes("--save-baseline");
    let reg_idx = argv.indexOf("--region");
    let reg = (reg_idx !== -1 && argv[reg_idx + 1]) ? argv[reg_idx + 1] : "";
    adm_comprehensiveness_audit.runAudit({ region: reg, save_baseline: save_base }).catch(function (err) {
      console.error(err);
      process.exit(1);
    });
  }
}
