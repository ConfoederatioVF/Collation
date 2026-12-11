//Import modules
let { execFileSync, fork } = require("node:child_process");
let fs = require("node:fs");
let path = require("node:path");
let readline = require("node:readline");
let GeosFramework = require(path.resolve(__dirname, "../../../UF/js/geospatiale/geos_framework.js"));
let { approxKm2, DefactoIndex, repairGeom } = require(path.join(__dirname, "A_build_defacto_index.js"));
let sc = require(path.join(__dirname, "subadmin_common.js"));
let { uf_time } = require(path.join(__dirname, "uf_time.js"));

//Initialise constants
let CENTENNIAL_MONITOR_REGIONS = new Set([
  "AUSTRAL", "CASTLE", "CENTAUR", "HANDBOOK", "INDUS", "JADE", "JAGUAR",
  "MAGNETIC", "MANDALA", "NICETHI", "POLARIS", "PRETA", "QUIPU", "SARAY"
]);
let CENTENNIAL_YEARS = [1000, 1100, 1200, 1300, 1400, 1500, 1600, 1700, 1800, 1900, 2000];
let PLOTTER_SCRIPT = path.join(__dirname, "E_spotcheck_plotter.py");
let PYTHON_EXE = fs.existsSync("C:\\Users\\htmlp\\anaconda3\\envs\\sam_env\\python.exe") ?
  "C:\\Users\\htmlp\\anaconda3\\envs\\sam_env\\python.exe" : "python";
let QA_MAPS_DIR = path.join(sc.REPORTS_DIR, "qa_maps");
let SPOTCHECK_DIR = path.join(sc.REPORTS_DIR, "spotchecks");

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

  let pointInGeojson = function (arg0_lon, arg1_lat, arg2_gj) {
    if (!arg2_gj || !arg2_gj.coordinates) return false;
    let polys = (arg2_gj.type === "Polygon") ? [arg2_gj.coordinates] : (arg2_gj.type === "MultiPolygon" ? arg2_gj.coordinates : []);
    for (let i = 0; i < polys.length; i++) {
      let rings = polys[i];
      if (!rings || rings.length === 0 || !pointInRing(arg0_lon, arg1_lat, rings[0])) continue;
      let in_hole = false;
      for (let h = 1; h < rings.length; h++) {
        if (pointInRing(arg0_lon, arg1_lat, rings[h])) { in_hole = true; break; }
      }
      if (!in_hole) return true;
    }
    //Return statement
    return false;
  };

  let computeExpectedQaMaps = function (arg0_region, arg1_sample_years) {
    let sorted_yrs = Array.from(arg1_sample_years).sort(function (a, b) { return a - b; });
    let yr_set = new Set();
    if (sorted_yrs.length > 0) {
      let idxs = [0, Math.floor(sorted_yrs.length/4), Math.floor(sorted_yrs.length/2), Math.floor(3*sorted_yrs.length/4), sorted_yrs.length - 1];
      for (let i = 0; i < idxs.length; i++) yr_set.add(sorted_yrs[idxs[i]]);
    }
    if (CENTENNIAL_MONITOR_REGIONS.has(arg0_region)) {
      for (let i = 0; i < CENTENNIAL_YEARS.length; i++) yr_set.add(CENTENNIAL_YEARS[i]);
    }
    //Return statement
    return Array.from(yr_set).sort(function (a, b) { return a - b; }).map(function (yr) {
      return path.join(QA_MAPS_DIR, `${arg0_region}_${yr}.png`);
    });
  };

  let makeMulberryRng = function (arg0_seed) {
    let a = (parseInt(arg0_seed, 10) || 42) >>> 0;
    //Return statement
    return {
      next () {
        a = (a + 0x6D2B79F5) >>> 0;
        let t = Math.imul(a ^ (a >>> 15), 1 | a);
        t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
        return ((t ^ (t >>> 14)) >>> 0)/4294967296.0;
      },
      shuffle (arr) {
        for (let i = arr.length - 1; i > 0; i--) {
          let j = Math.floor(this.next()*(i + 1));
          let tmp = arr[i];
          arr[i] = arr[j];
          arr[j] = tmp;
        }
        return arr;
      }
    };
  };

  let subadmin_audit = {
    /**
     * Detects straight collinear boundary runs along an exterior ring in `O(n)`.
     * @alias subadmin_audit.findStraightRuns
     *
     * @param {Array<Array<number>>} arg0_ring
     * @param {number} [arg1_min_len=0.55]
     * @param {number} [arg2_max_perp=0.02]
     *
     * @returns {Array<Array>} `[x0, y0, x1, y1, seg_len, axis]`
     */
    findStraightRuns (arg0_ring, arg1_min_len, arg2_max_perp) {
      let max_perp = (arg2_max_perp !== undefined) ? arg2_max_perp : 0.02;
      let min_len = (arg1_min_len !== undefined) ? arg1_min_len : 0.55;
      let ring = arg0_ring || [];
      let n = ring.length;
      if (n < 3) return [];

      let runs = [];
      let i = 0;
      while (i < n - 1) {
        let x0 = ring[i][0];
        let y0 = ring[i][1];
        let j = i + 1;
        while (j < n && Math.hypot(ring[j][0] - x0, ring[j][1] - y0) < 1e-6) j++;
        if (j >= n) break;
        let ux = ring[j][0] - x0;
        let uy = ring[j][1] - y0;
        let ul = Math.hypot(ux, uy);
        ux /= ul;
        uy /= ul;
        let best_j = j;
        let k = j + 1;
        while (k < n) {
          let dx = ring[k][0] - x0;
          let dy = ring[k][1] - y0;
          let seg_l = Math.hypot(dx, dy);
          if (seg_l < 1e-9) { k++; continue; }
          let perp = Math.abs(dx*uy - dy*ux);
          let sx = ring[k][0] - ring[k - 1][0];
          let sy = ring[k][1] - ring[k - 1][1];
          let step_l = Math.hypot(sx, sy);
          if (step_l > 1e-7) {
            let cos_a = (sx*ux + sy*uy)/step_l;
            if (cos_a < 0.996 || perp > max_perp) break;
          }
          if (perp <= max_perp) {
            best_j = k;
            if (seg_l > 2.0*ul) {
              ux = dx/seg_l;
              uy = dy/seg_l;
              ul = seg_l;
            }
          }
          k++;
        }
        let x1 = ring[best_j][0];
        let y1 = ring[best_j][1];
        let seg_l = Math.hypot(x1 - x0, y1 - y0);
        if (seg_l >= min_len) {
          let ang = ((Math.atan2(y1 - y0, x1 - x0)*180.0/Math.PI)%180.0 + 180.0)%180.0;
          let axis = (ang < 2.0 || ang > 178.0) ? "H" : (Math.abs(ang - 90.0) < 2.0 ? "V" : `D(${Math.round(ang)})`);
          runs.push([x0, y0, x1, y1, seg_l, axis]);
        }
        i = Math.max(i + 1, best_j);
      }

      //Return statement
      return runs;
    },

    /**
     * Returns exterior coordinate rings from a Polygon/MultiPolygon GeoJSON object.
     * @alias subadmin_audit.iterOuterRings
     *
     * @param {Object} arg0_geojson
     *
     * @returns {Array<Array<Array<number>>>}
     */
    iterOuterRings (arg0_geojson) {
      if (!arg0_geojson) return [];
      let coords = arg0_geojson.coordinates || [];
      if (arg0_geojson.type === "Polygon" && coords.length > 0) return [coords[0]];
      if (arg0_geojson.type === "MultiPolygon") {
        let out = [];
        for (let i = 0; i < coords.length; i++) {
          if (coords[i] && coords[i][0]) out.push(coords[i][0]);
        }
        return out;
      }
      //Return statement
      return [];
    },

    /**
     * Computes signed shoelace area of a closed ring for outward normal orientation.
     * @alias subadmin_audit.ringSignedArea
     *
     * @param {Array<Array<number>>} arg0_ring
     *
     * @returns {number}
     */
    ringSignedArea (arg0_ring) {
      let acc = 0.0;
      for (let i = 0; i < arg0_ring.length - 1; i++) {
        acc += arg0_ring[i][0]*arg0_ring[i + 1][1] - arg0_ring[i + 1][0]*arg0_ring[i][1];
      }
      //Return statement
      return 0.5*acc;
    },

    /**
     * Flags suspicious axis-aligned / trace-frame cutoffs terminating inside active `atlas_defacto` polities.
     * @alias subadmin_audit.detectSharpFrameCutoffs
     */
    detectSharpFrameCutoffs (arg0_entities, arg1_defacto_idx, arg2_years) {
      let years = arg2_years || CENTENNIAL_YEARS;
      let traced_tokens = [
        "traced", "plate", "svg", "georef", "schwartzberg", "joppen", "maya", "aztec",
        "meso", "pre-col", "precol", "historical atlas", "rumsey", "euratlas",
        "centennia", "decm", "stangl", "hgis", "map"
      ];
      let grouped = new Map();

      for (let yi = 0; yi < years.length; yi++) {
        let yr = parseInt(years[yi], 10);
        let yts = uf_time.dateToTs(yr, 7, 1);
        let active = [];
        for (let ei = 0; ei < arg0_entities.length; ei++) {
          let rec = arg0_entities[ei];
          let cur = null;
          let gj = null;
          let tl = rec.timeline || [];
          for (let ti = 0; ti < tl.length; ti++) {
            let ev = tl[ti];
            if (Math.trunc(ev.ts) > yts) break;
            if (!ev.geom) cur = null;
            else {
              cur = ev;
              if (ev.geom !== "SAME") gj = ev.geom;
            }
          }
          if (cur !== null && gj && typeof gj === "object") active.push([rec.entity_uid || "", cur, gj]);
        }
        if (active.length === 0) continue;

        let cand_runs = [];
        let needed_adms = new Set();
        for (let ai = 0; ai < active.length; ai++) {
          let [uid, cur, gj] = active[ai];
          let adm = parseInt(cur.adm_level !== undefined ? cur.adm_level : 1, 10);
          if (adm !== 1 && yr >= 1900) continue;
          let src_l = String(cur.source || "").toLowerCase();
          let is_traced = traced_tokens.some(function (tok) { return src_l.includes(tok); });
          let min_len = (yr < 1850 || is_traced) ? 0.55 : 1.20;
          let rings = this.iterOuterRings(gj);
          for (let ri = 0; ri < rings.length; ri++) {
            let ring = rings[ri];
            if (ring.length < 4) continue;
            let runs = this.findStraightRuns(ring, min_len);
            if (runs.length === 0) continue;
            let sarea = this.ringSignedArea(ring);
            for (let r_i = 0; r_i < runs.length; r_i++) {
              let [x0, y0, x1, y1, seg_l, axis] = runs[r_i];
              if (axis.startsWith("D") && seg_l < (is_traced ? 1.0 : 2.0)) continue;
              cand_runs.push([uid, cur, adm, sarea, x0, y0, x1, y1, seg_l, axis]);
              needed_adms.add(adm);
            }
          }
        }
        if (cand_runs.length === 0) continue;

        let trees = new Map();
        let geoms_by_adm = new Map();
        for (let adm of needed_adms) {
          let gs = [];
          let bbs = [];
          for (let ai = 0; ai < active.length; ai++) {
            let cur_item = active[ai][1];
            let gj_item = active[ai][2];
            if (parseInt(cur_item.adm_level !== undefined ? cur_item.adm_level : 1, 10) === adm) {
              let bb = GeosFramework.bounds(gj_item);
              if (bb) { gs.push(gj_item); bbs.push(bb); }
            }
          }
          geoms_by_adm.set(adm, gs);
          trees.set(adm, gs.length > 0 ? GeosFramework.buildSpatialIndex(bbs) : null);
        }

        for (let ci = 0; ci < cand_runs.length; ci++) {
          let [uid, cur, adm, sarea, x0, y0, x1, y1, seg_l, axis] = cand_runs[ci];
          let dx = (x1 - x0)/seg_l;
          let dy = (y1 - y0)/seg_l;
          let nx = (sarea >= 0.0) ? dy : -dy;
          let ny = (sarea >= 0.0) ? -dx : dx;
          let sid = parseInt(cur.state_id, 10);
          let out_def_same = 0;
          let out_uncov = 0;
          let tree = trees.get(adm);
          let gs = geoms_by_adm.get(adm);
          let fracs = [0.25, 0.5, 0.75];

          for (let fi = 0; fi < fracs.length; fi++) {
            let frac = fracs[fi];
            let px = x0 + frac*(x1 - x0) + 0.08*nx;
            let py = y0 + frac*(y1 - y0) + 0.08*ny;
            let pt_g = { coordinates: [px, py], type: "Point" };
            let hit_any = false;
            let hit_same = false;
            let cands = arg1_defacto_idx.queryActiveCandidates(pt_g, yts, 0.0);
            for (let k = 0; k < cands.length; k++) {
              let [iv, poly] = cands[k];
              if (pointInGeojson(px, py, poly)) {
                hit_any = true;
                if (parseInt(iv.state_id, 10) === sid) hit_same = true;
              }
            }
            if (hit_any) {
              if (hit_same) out_def_same++;
              let cov = false;
              if (tree !== null) {
                let hits = tree.search(px, py, px, py);
                for (let hi = 0; hi < hits.length; hi++) {
                  if (pointInGeojson(px, py, gs[hits[hi]])) { cov = true; break; }
                }
              }
              if (!cov) out_uncov++;
            }
          }

          if (out_uncov >= 2 && (axis === "H" || axis === "V" || out_def_same >= 2)) {
            let coord = (axis === "V") ? (0.5*(x0 + x1)).toFixed(2) : ((axis === "H") ? (0.5*(y0 + y1)).toFixed(2) : JSON.stringify([Number(x0.toFixed(1)), Number(y0.toFixed(1))]));
            let key = `${axis}|${coord}`;
            if (!grouped.has(key)) grouped.set(key, { axis: axis, coord: String(coord), rows: [] });
            grouped.get(key).rows.push({
              adm_level: adm,
              entity_uid: uid,
              length_deg: Number(seg_l.toFixed(2)),
              name: cur.name || "",
              out_same_state_id: out_def_same,
              seg: [Number(x0.toFixed(2)), Number(y0.toFixed(2)), Number(x1.toFixed(2)), Number(y1.toFixed(2))],
              source: String(cur.source || "").slice(0, 80),
              state_id: sid,
              year: yr
            });
          }
        }
      }

      let findings = [];
      for (let entry of grouped.values()) {
        let arr = entry.rows;
        let yrs = Array.from(new Set(arr.map(function (x) { return x.year; }))).sort(function (a, b) { return a - b; });
        let max_same = Math.max.apply(null, arr.map(function (x) { return x.out_same_state_id; }));
        let max_l = Math.max.apply(null, arr.map(function (x) { return x.length_deg; }));
        let uids = Array.from(new Set(arr.map(function (x) { return x.entity_uid; }))).sort();
        if (
          ((entry.axis === "H" || entry.axis === "V") && (max_same >= 2 || (yrs[0] < 1900 && (uids.length >= 2 || max_l >= 0.8))))
          || (max_same >= 2 && yrs[0] < 1850 && max_l >= 1.2)
        ) {
          let rep = arr.reduce(function (a, b) { return (b.length_deg > a.length_deg) ? b : a; });
          findings.push({
            axis: entry.axis,
            coord: entry.coord,
            entity_count: uids.length,
            max_length_deg: max_l,
            max_out_same_state_id: max_same,
            sample_name: rep.name,
            sample_seg: rep.seg,
            sample_source: rep.source,
            sample_uid: rep.entity_uid,
            years: yrs
          });
        }
      }
      findings.sort(function (a, b) {
        let sa = -(a.axis === "H" || a.axis === "V" ? 10 : 0) - (a.max_out_same_state_id >= 2 ? 10 : 0) - a.entity_count*2 - a.max_length_deg;
        let sb = -(b.axis === "H" || b.axis === "V" ? 10 : 0) - (b.max_out_same_state_id >= 2 ? 10 : 0) - b.entity_count*2 - b.max_length_deg;
        return sa - sb;
      });

      //Return statement
      return findings;
    },

    /**
     * Runs programmatic QA on `shards/<REGION>.jsonl` and delegates QA map rendering to `E_spotcheck_plotter.py`.
     * @alias subadmin_audit.auditShard
     */
    async auditShard (arg0_region, arg1_options) {
      let opts = arg1_options || {};
      let reg = String(arg0_region).toUpperCase();
      let shard_path = path.join(sc.SHARDS_DIR, `${reg}.jsonl`);
      if (!fs.existsSync(shard_path)) throw new Error(`Shard not found: ${shard_path}`);

      let cfg = sc.loadConfig();
      let banned_regs = sc.getBannedSourceRegexes(cfg);
      let defacto_idx = await DefactoIndex.load();

      let entities = [];
      let errors = [];
      let warnings = [];
      let units_table = [];
      let adm_counts = {};
      let state_ids_used = new Set();
      let sources_used = new Set();
      let sample_years = new Set();

      let rl = readline.createInterface({
        crlfDelay: Infinity,
        input: fs.createReadStream(shard_path, { encoding: "utf8" })
      });
      for await (let line of rl) {
        let s = line.trim();
        if (!s) continue;
        let rec = JSON.parse(s);
        entities.push(rec);
        let uid = rec.entity_uid;
        let tl = rec.timeline || [];
        if (tl.length === 0) {
          errors.push({ entity: uid, err: "empty_timeline" });
          continue;
        }

        let prev_ts = null;
        let last_gj = null;
        let has_active = false;
        for (let ei = 0; ei < tl.length; ei++) {
          let ev = tl[ei];
          let ts = ev.ts;
          if (ts === undefined || ts === null || typeof ts !== "number") {
            errors.push({ entity: uid, err: `invalid_ts:${ts}` });
            continue;
          }
          if (prev_ts !== null && ts < prev_ts) errors.push({ entity: uid, err: `unsorted_ts:${prev_ts}>${ts}` });
          prev_ts = ts;

          let geom = ev.geom;
          if (!geom) continue;
          has_active = true;
          let gj = (geom === "SAME") ? last_gj : geom;
          if (geom !== "SAME") last_gj = geom;
          if (!gj || typeof gj !== "object" || (gj.type !== "Polygon" && gj.type !== "MultiPolygon")) {
            errors.push({ entity: uid, err: "invalid_geom_type", ts: ts });
            continue;
          }

          let req_keys = ["state_id", "name", "endonym", "adm_level", "source"];
          for (let rk_i = 0; rk_i < req_keys.length; rk_i++) {
            let rk = req_keys[rk_i];
            if (ev[rk] === undefined || ev[rk] === null || String(ev[rk]).trim() === "") {
              errors.push({ entity: uid, err: `missing_${rk}`, ts: ts });
            }
          }

          let sid = ev.state_id;
          if (typeof sid !== "number" || !defacto_idx.getPolityInfo(sid)) {
            errors.push({ entity: uid, err: `invalid_state_id:${sid}`, ts: ts });
          } else {
            state_ids_used.add(sid);
          }

          let nm = String(ev.name || "");
          let endo = String(ev.endonym || "");
          if (sc.BAD_NAME_RE.test(nm) || sc.BAD_NAME_RE.test(endo)) {
            errors.push({ entity: uid, err: `bad_name_or_endonym:${nm}|${endo}`, ts: ts });
          }

          let adm = ev.adm_level;
          if (typeof adm !== "number" || adm < 1 || adm > 5) {
            errors.push({ entity: uid, err: `invalid_adm_level:${adm}`, ts: ts });
          } else {
            adm_counts[adm] = (adm_counts[adm] || 0) + 1;
          }

          let src = String(ev.source || "");
          let bpat = sc.checkBannedSource(src, banned_regs);
          if (bpat) errors.push({ entity: uid, err: `banned_source:${bpat}:${src}`, ts: ts });
          sources_used.add(src);
          sample_years.add(uf_time.tsToDate(ts)[0]);
        }

        if (!has_active) {
          errors.push({ entity: uid, err: "no_active_events" });
        } else {
          let first_act = tl.find(function (e) { return e.geom !== null && e.geom !== undefined; });
          let last_ev = tl[tl.length - 1];
          let fsid = first_act.state_id;
          if (typeof fsid === "number" && defacto_idx.getPolityInfo(fsid) && typeof first_act.geom === "object") {
            let shp_first = await repairGeom(first_act.geom);
            if (shp_first) {
              let search_rad = rec.allow_remote_polity ? 12.0 : 1.50;
              let near_cands = defacto_idx.queryActiveCandidates(shp_first, first_act.ts, search_rad);
              let linked = false;
              for (let ci = 0; ci < near_cands.length; ci++) {
                let [iv, poly] = near_cands[ci];
                if (parseInt(iv.state_id, 10) !== fsid) continue;
                if ((await GeosFramework.intersects(shp_first, poly)) || (await GeosFramework.distance(shp_first, poly)) <= search_rad) {
                  linked = true;
                  break;
                }
              }
              if (!linked) errors.push({ entity: uid, err: `spatial_state_id_mismatch:${fsid}`, ts: first_act.ts });
            }
          }

          let sids = Array.from(new Set(tl.filter(function (e) { return e.state_id !== undefined && e.state_id !== null; }).map(function (e) { return e.state_id; }))).sort(function (a, b) { return a - b; });
          let state_polities = sids.map(function (sid) {
            let pinfo = defacto_idx.getPolityInfo(sid);
            let pname = (pinfo && pinfo.names && pinfo.names.length > 0) ? pinfo.names[pinfo.names.length - 1] : "?";
            return `${sid}: ${pname}`;
          });
          units_table.push({
            adm_level: first_act.adm_level,
            cross_region_key: rec.cross_region_key !== undefined ? rec.cross_region_key : null,
            end_year: (!last_ev.geom) ? uf_time.tsToDate(last_ev.ts)[0] : 2026,
            endonyms: Array.from(new Set(tl.map(function (e) { return e.endonym; }).filter(Boolean))),
            entity_uid: uid,
            first_year: uf_time.tsToDate(first_act.ts)[0],
            names: Array.from(new Set(tl.map(function (e) { return e.name; }).filter(Boolean))),
            sources: Array.from(new Set(tl.map(function (e) { return e.source; }).filter(Boolean))),
            state_ids: sids,
            state_polities: state_polities
          });
        }
      }

      if (!opts.skip_plots && fs.existsSync(PLOTTER_SCRIPT)) {
        execFileSync(PYTHON_EXE, [PLOTTER_SCRIPT, "--render-region", reg, "--clean-old"], { cwd: sc.SVEA_ROOT, stdio: "inherit" });
      }
      let rendered_maps = opts.skip_plots ? [] : computeExpectedQaMaps(reg, sample_years).filter(function (p) { return fs.existsSync(p); });
      let sharp_cutoffs = this.detectSharpFrameCutoffs(entities, defacto_idx, CENTENNIAL_YEARS);
      let sorted_yrs = Array.from(sample_years).sort(function (a, b) { return a - b; });

      let audit_report = {
        adm_event_counts: adm_counts,
        entity_count: entities.length,
        error_count: errors.length,
        errors: errors.slice(0, 100),
        qa_maps: rendered_maps,
        region: reg,
        sharp_frame_cutoff_count: sharp_cutoffs.length,
        sharp_frame_cutoffs: sharp_cutoffs.slice(0, 50),
        unique_sources: Array.from(sources_used).sort(),
        unique_state_ids: state_ids_used.size,
        warning_count: warnings.length,
        warnings: warnings.slice(0, 50),
        year_span: sorted_yrs.length > 0 ? [sorted_yrs[0], sorted_yrs[sorted_yrs.length - 1]] : null
      };

      fs.mkdirSync(sc.REPORTS_DIR, { recursive: true });
      fs.writeFileSync(path.join(sc.REPORTS_DIR, `${reg}_audit.json`), JSON.stringify(audit_report, null, 2), "utf8");
      fs.writeFileSync(path.join(sc.REPORTS_DIR, `${reg}_units_table.json`), JSON.stringify(units_table, null, 2), "utf8");
      console.log(
        `[audit_shard] ${reg}: entities=${entities.length}, errors=${errors.length}, ` +
        `sharp_frame_cutoffs=${sharp_cutoffs.length}, state_ids=${state_ids_used.size}, ` +
        `adm=${JSON.stringify(adm_counts)}, qa_maps=${rendered_maps.length}`
      );

      //Return statement
      return errors.length === 0 ? 0 : 1;
    },

    resolveCompiledPaths (arg0_arg) {
      let raw = String(arg0_arg || "").trim();
      if (raw.toUpperCase() === "AUTO") {
        let saves_dir = path.join(sc.SVEA_ROOT, "saves");
        if (!fs.existsSync(saves_dir)) return [];
        let files = fs.readdirSync(saves_dir);
        let uni = files.filter(function (fn) { return /^atlas_adm\d+\.naissance$/i.test(fn); })
          .sort(function (a, b) { return parseInt(a.replace(/\D+/g, "") || "0", 10) - parseInt(b.replace(/\D+/g, "") || "0", 10); })
          .map(function (fn) { return path.join(saves_dir, fn); });
        let adm3 = files.filter(function (fn) { return /^atlas_adm[3-9]_[a-z0-9_]+\.naissance$/i.test(fn); })
          .sort()
          .map(function (fn) { return path.join(saves_dir, fn); });
        //Return statement
        return uni.concat(adm3);
      }
      //Return statement
      return raw.split(",").map(function (s) { return s.trim(); }).filter(Boolean);
    },

    auditSingleCompiled (arg0_path, arg1_defacto_idx, arg2_banned_regs) {
      let bn = path.basename(arg0_path);
      let m_lvl = /^(?:atlas_adm|atlas_subadmin)(\d+)\.naissance$/i.exec(bn) || /^(?:atlas_adm|adm)(\d+)_[a-z0-9_]+\.naissance$/i.exec(bn);
      let expected_adm = m_lvl ? parseInt(m_lvl[1], 10) : null;

      let geom_count = 0;
      let layer_count = 0;
      let errors = [];
      let redundant_deltas = 0;
      let invalid_sids = 0;
      let missing_props = 0;
      let bad_names = 0;
      let banned_srcs = 0;
      let adm_counts = {};
      let state_ids = new Set();
      let has_map_settings = false;

      let lines = fs.readFileSync(arg0_path, "utf8").split(/\r?\n/);
      for (let i = 0; i < lines.length; i++) {
        let s = lines[i].trim();
        if (!s || s === "{" || s === "}") continue;
        if (s.endsWith(",")) s = s.slice(0, -1);
        if (s.startsWith("\"map_settings\":")) {
          JSON.parse(s.slice("\"map_settings\":".length));
          has_map_settings = true;
          continue;
        }
        if (!s.startsWith("\"")) continue;
        let cidx = s.indexOf("\":");
        if (cidx < 2) continue;
        let key = s.slice(1, cidx);
        let obj = JSON.parse(s.slice(cidx + 2));
        if (obj.type === "feature") { layer_count++; continue; }
        if (obj.class_name !== "GeometryPolygon") continue;

        geom_count++;
        let kfs = Object.entries(obj.history || {}).map(function ([ts_s, v]) { return [parseInt(ts_s, 10), v]; })
          .sort(function (a, b) { return a[0] - b[0]; });
        if (kfs.length === 0) {
          errors.push({ err: "empty_history", file: bn, id: key });
          continue;
        }

        let cur_props = {};
        let is_active = false;
        for (let k_idx = 0; k_idx < kfs.length; k_idx++) {
          let [ts, val] = kfs[k_idx];
          if (val.length === 1 && val[0] === null) {
            if (!is_active) errors.push({ err: "null_while_inactive", file: bn, id: key, ts: ts });
            is_active = false;
            continue;
          }
          if (val.length > 0 && val[0] !== "undefined" && val[0] !== null) {
            let g = val[0];
            if (!g || typeof g !== "object" || (g.type !== "Polygon" && g.type !== "MultiPolygon")) {
              errors.push({ err: "invalid_geojson_slot0", file: bn, id: key, ts: ts });
            }
            is_active = true;
          }
          if (val.length > 2 && val[2] && typeof val[2] === "object") {
            for (let [pk, pv] of Object.entries(val[2])) {
              if (k_idx > 0 && cur_props[pk] === pv) {
                redundant_deltas++;
                if (errors.length < 100) errors.push({ err: `redundant_prop:${pk}=${pv}`, file: bn, id: key, ts: ts });
              }
              cur_props[pk] = pv;
            }
          }
          if (is_active) {
            let req = ["state_id", "name", "endonym", "adm_level", "source"];
            for (let r = 0; r < req.length; r++) {
              let rk = req[r];
              if (cur_props[rk] === undefined || cur_props[rk] === null || String(cur_props[rk]).trim() === "") {
                missing_props++;
                if (errors.length < 100) errors.push({ err: `missing_${rk}`, file: bn, id: key, ts: ts });
              }
            }
            let sid = cur_props.state_id;
            if (typeof sid !== "number" || !arg1_defacto_idx.getPolityInfo(sid)) invalid_sids++;
            else state_ids.add(sid);
            if (sc.BAD_NAME_RE.test(String(cur_props.name || "")) || sc.BAD_NAME_RE.test(String(cur_props.endonym || ""))) bad_names++;
            if (sc.checkBannedSource(String(cur_props.source || ""), arg2_banned_regs)) banned_srcs++;
            if (expected_adm !== null && cur_props.adm_level !== expected_adm && errors.length < 100) {
              errors.push({ err: `wrong_adm_level_file:expected_${expected_adm}_got_${cur_props.adm_level}`, file: bn, id: key, ts: ts });
            }
          }
        }
        if (cur_props.adm_level !== undefined && cur_props.adm_level !== null) {
          adm_counts[cur_props.adm_level] = (adm_counts[cur_props.adm_level] || 0) + 1;
        }
      }
      if (expected_adm !== null && layer_count !== 1) {
        errors.push({ err: `expected_single_feature_layer_got_${layer_count}`, file: bn });
      }

      //Return statement
      return {
        adm_counts: adm_counts,
        bad_names: bad_names,
        banned_sources: banned_srcs,
        error_count: errors.length,
        errors: errors.slice(0, 100),
        expected_adm_level: expected_adm,
        file: arg0_path,
        geometry_count: geom_count,
        has_map_settings: has_map_settings,
        invalid_state_ids: invalid_sids,
        layer_count: layer_count,
        missing_props: missing_props,
        redundant_property_keyframes: redundant_deltas,
        state_ids_set: state_ids,
        unique_state_ids: state_ids.size
      };
    },

    /**
     * Validates compiled `.naissance` file(s) for schema and delta purity.
     * @alias subadmin_audit.auditCompiled
     */
    async auditCompiled (arg0_path) {
      let cfg = sc.loadConfig();
      let banned_regs = sc.getBannedSourceRegexes(cfg);
      let defacto_idx = await DefactoIndex.load();
      let paths = this.resolveCompiledPaths(arg0_path);

      let per_file = [];
      let total_layers = 0;
      let total_geoms = 0;
      let total_redundant = 0;
      let total_invalid_sids = 0;
      let total_missing = 0;
      let total_bad_names = 0;
      let total_banned = 0;
      let all_errors = [];
      let all_adm = {};
      let all_sids = new Set();
      let all_ok = true;

      if (paths.length <= 1) {
        for (let i = 0; i < paths.length; i++) {
          per_file.push(this.auditSingleCompiled(paths[i], defacto_idx, banned_regs));
        }
      } else {
        let tmp_dir = path.join(sc.REPORTS_DIR, `.tmp_audit_${process.pid}`);
        fs.mkdirSync(tmp_dir, { recursive: true });
        per_file = new Array(paths.length);
        let next_i = 0;
        let max_w = Math.min(8, paths.length);
        try {
          let runWorker = async function () {
            while (next_i < paths.length) {
              let idx = next_i++;
              let out_fp = path.join(tmp_dir, `audit_${idx}.json`);
              await new Promise(function (resolve, reject) {
                let ch = fork(__filename, ["--audit-compiled-single", paths[idx], out_fp], { stdio: "inherit" });
                ch.on("exit", function (code) {
                  if (code === 0) resolve();
                  else reject(new Error(`Audit worker failed (${code}) for ${paths[idx]}`));
                });
                ch.on("error", reject);
              });
              per_file[idx] = JSON.parse(fs.readFileSync(out_fp, "utf8"));
            }
          };
          let pool = [];
          for (let wi = 0; wi < max_w; wi++) pool.push(runWorker());
          await Promise.all(pool);
        } finally {
          try { fs.rmSync(tmp_dir, { force: true, recursive: true }); } catch (e) {}
        }
      }

      for (let i = 0; i < per_file.length; i++) {
        let res = per_file[i];
        let sids_arr = Array.isArray(res.state_ids_arr) ? res.state_ids_arr : Array.from(res.state_ids_set || []);
        delete res.state_ids_set;
        delete res.state_ids_arr;
        for (let s of sids_arr) all_sids.add(s);
        total_layers += res.layer_count;
        total_geoms += res.geometry_count;
        total_redundant += res.redundant_property_keyframes;
        total_invalid_sids += res.invalid_state_ids;
        total_missing += res.missing_props;
        total_bad_names += res.bad_names;
        total_banned += res.banned_sources;
        for (let e = 0; e < res.errors.length; e++) all_errors.push(res.errors[e]);
        for (let [k_adm, cnt] of Object.entries(res.adm_counts)) all_adm[k_adm] = (all_adm[k_adm] || 0) + cnt;
        if (!(res.has_map_settings && res.geometry_count > 0 && res.error_count === 0 && res.redundant_property_keyframes === 0 && res.invalid_state_ids === 0 && res.missing_props === 0 && res.bad_names === 0 && res.banned_sources === 0)) {
          all_ok = false;
        }
      }

      let report = (per_file.length === 1) ? Object.assign({}, per_file[0]) : {
        adm_counts: all_adm,
        bad_names: total_bad_names,
        banned_sources: total_banned,
        error_count: all_errors.length,
        errors: all_errors.slice(0, 100),
        files: per_file,
        geometry_count: total_geoms,
        has_map_settings: per_file.every(function (r) { return r.has_map_settings; }),
        invalid_state_ids: total_invalid_sids,
        layer_count: total_layers,
        missing_props: total_missing,
        redundant_property_keyframes: total_redundant,
        unique_state_ids: all_sids.size
      };

      fs.mkdirSync(sc.REPORTS_DIR, { recursive: true });
      fs.writeFileSync(path.join(sc.REPORTS_DIR, "compiled_audit.json"), JSON.stringify(report, null, 2), "utf8");
      console.log(JSON.stringify(report, null, 2));

      //Return statement
      return all_ok ? 0 : 1;
    },

    /**
     * Draws stratified random samples across compiled `.naissance` files and delegates overlay plotting.
     * @alias subadmin_audit.randomSpotcheck
     */
    async randomSpotcheck (arg0_path, arg1_n, arg2_seed, arg3_options) {
      let opts = arg3_options || {};
      let n_target = parseInt(arg1_n || 42, 10);
      let seed = parseInt(arg2_seed || 42, 10);
      let rng = makeMulberryRng(seed);
      let defacto_idx = await DefactoIndex.load();
      let paths = this.resolveCompiledPaths(arg0_path);

      let summaries = [];
      for (let pi = 0; pi < paths.length; pi++) {
        let fpath = paths[pi];
        let bn = path.basename(fpath);
        let m_lvl = /^(?:atlas_adm|atlas_subadmin)(\d+)\.naissance$/i.exec(bn);
        let m_adm = /^(?:atlas_adm|adm)(\d+)_([a-z0-9_]+)\.naissance$/i.exec(bn);
        let file_tag = m_lvl ? `L${m_lvl[1]}` : (m_adm ? `L${m_adm[1]}_${m_adm[2]}` : path.parse(bn).name);
        let lines = fs.readFileSync(fpath, "utf8").split(/\r?\n/);
        for (let li = 0; li < lines.length; li++) {
          let s = lines[li].trim();
          if (!s.startsWith("\"") || s.startsWith("\"map_settings\":")) continue;
          if (s.endsWith(",")) s = s.slice(0, -1);
          let cidx = s.indexOf("\":");
          if (cidx < 2) continue;
          let key = s.slice(1, cidx);
          let obj = JSON.parse(s.slice(cidx + 2));
          if (obj.class_name !== "GeometryPolygon") continue;
          let kfs = Object.entries(obj.history || {}).map(function ([ts_s, v]) { return [parseInt(ts_s, 10), v]; })
            .sort(function (a, b) { return a[0] - b[0]; });
          if (kfs.length === 0) continue;
          let g0 = kfs[0][1][0];
          let p0 = kfs[0][1].length > 2 ? kfs[0][1][2] : {};
          let rp = await GeosFramework.representativePoint(g0);
          if (!rp) continue;
          summaries.push([`${file_tag}_${key}`, rp[0], rp[1], p0.adm_level || 1, kfs[0][0], kfs.length, fpath, key]);
        }
      }

      let buckets = [
        ["AUSTRAL", function (x, y) { return x >= 110 && y <= -10; }],
        ["CASTLE", function (x, y) { return 124 <= x && x <= 146 && 30 <= y && y <= 46; }],
        ["JADE", function (x, y) { return 73 <= x && x <= 135 && 18 <= y && y <= 54; }],
        ["INDUS", function (x, y) { return 60 <= x && x <= 98 && 5 <= y && y <= 37; }],
        ["MANDALA", function (x, y) { return 92 <= x && x <= 141 && -11 <= y && y <= 28; }],
        ["SARAY", function (x, y) { return 46 <= x && x <= 88 && 29 <= y && y <= 56; }],
        ["HANDBOOK", function (x, y) { return -17 <= x && x <= 63 && 12 <= y && y <= 43; }],
        ["NICETHI", function (x, y) { return -18 <= x && x <= 52 && -35 <= y && y <= 16; }],
        ["MAGNETIC", function (x, y) { return -25 <= x && x <= 32 && 35 <= y && y <= 72; }],
        ["POLARIS", function (x, y) { return 23 <= x && x <= 180 && 44 <= y && y <= 82; }],
        ["CENTAUR", function (x, y) { return -179 <= x && x <= -12 && 24 <= y && y <= 84; }],
        ["JAGUAR", function (x, y) { return -118 <= x && x <= -59 && 7 <= y && y <= 33; }],
        ["PRETA", function (x, y) { return -74 <= x && x <= -34 && -28 <= y && y <= 9; }],
        ["QUIPU", function (x, y) { return -82 <= x && x <= -53 && -56 <= y && y <= 13; }]
      ];

      let picked_ids = new Map();
      let picked_meta = new Map();
      let per_bucket = Math.max(1, Math.floor(n_target/buckets.length));
      for (let bi = 0; bi < buckets.length; bi++) {
        let [bname, pred] = buckets[bi];
        let cands = rng.shuffle(summaries.filter(function (row) { return pred(row[1], row[2]) && !picked_ids.has(row[0]); }));
        let chosen = [];
        let a1 = cands.find(function (c) { return c[3] === 1; });
        let a2 = cands.find(function (c) { return c[3] === 2; });
        let a3 = cands.find(function (c) { return c[3] >= 3; });
        if (a1) chosen.push(a1);
        if (a2 && chosen.length < per_bucket) chosen.push(a2);
        if (a3 && chosen.length < per_bucket) chosen.push(a3);
        for (let ci = 0; ci < cands.length && chosen.length < per_bucket; ci++) {
          if (!chosen.includes(cands[ci])) chosen.push(cands[ci]);
        }
        for (let ci = 0; ci < chosen.length; ci++) {
          picked_ids.set(chosen[ci][0], bname);
          picked_meta.set(chosen[ci][0], [chosen[ci][6], chosen[ci][7]]);
        }
      }
      while (picked_ids.size < n_target && picked_ids.size < summaries.length) {
        let c = summaries[Math.floor(rng.next()*summaries.length)];
        if (!picked_ids.has(c[0])) {
          picked_ids.set(c[0], "EXTRA");
          picked_meta.set(c[0], [c[6], c[7]]);
        }
      }

      let needed_by_file = new Map();
      for (let [uid_key, [fpath, raw_key]] of picked_meta.entries()) {
        if (!needed_by_file.has(fpath)) needed_by_file.set(fpath, new Map());
        needed_by_file.get(fpath).set(raw_key, uid_key);
      }
      let selected_objs = new Map();
      for (let [fpath, raw_to_uid] of needed_by_file.entries()) {
        let lines = fs.readFileSync(fpath, "utf8").split(/\r?\n/);
        for (let li = 0; li < lines.length; li++) {
          let s = lines[li].trim();
          if (!s.startsWith("\"") || s.startsWith("\"map_settings\":")) continue;
          if (s.endsWith(",")) s = s.slice(0, -1);
          let cidx = s.indexOf("\":");
          if (cidx < 2) continue;
          let key = s.slice(1, cidx);
          if (raw_to_uid.has(key)) selected_objs.set(raw_to_uid.get(key), JSON.parse(s.slice(cidx + 2)));
        }
      }

      fs.mkdirSync(SPOTCHECK_DIR, { recursive: true });
      let dossiers = [];
      let spot_errors = 0;
      let s_idx = 0;
      for (let [eid, bucket] of picked_ids.entries()) {
        s_idx++;
        let obj = selected_objs.get(eid);
        let kfs = Object.entries(obj.history || {}).map(function ([ts_s, v]) { return [parseInt(ts_s, 10), v]; })
          .sort(function (a, b) { return a[0] - b[0]; });
        let active_kfs = [];
        for (let i = 0; i < kfs.length; i++) {
          let v = kfs[i][1];
          if (v.length > 0 && v[0] !== null && v[0] !== "undefined") active_kfs.push(i);
        }
        let pick_i = active_kfs.length > 0 ? active_kfs[Math.floor(rng.next()*active_kfs.length)] : 0;
        let sample_ts = kfs[pick_i][0];
        let next_ts = (pick_i + 1 < kfs.length) ? kfs[pick_i + 1][0] : uf_time.dateToTs(2026, 1, 1);
        let probe_ts = sample_ts + Math.max(0, Math.min(365*1440, Math.floor((next_ts - sample_ts)/2)));

        let cur_geom = null;
        let cur_props = {};
        for (let i = 0; i < kfs.length; i++) {
          let [ts, val] = kfs[i];
          if (ts > probe_ts) break;
          if (val.length > 0 && val[0] !== "undefined") cur_geom = val[0];
          if (val.length > 2 && val[2] && typeof val[2] === "object") Object.assign(cur_props, val[2]);
        }

        let sg = cur_geom ? await repairGeom(cur_geom) : null;
        let coded_sid = cur_props.state_id;
        let polity_info = defacto_idx.getPolityInfo(coded_sid);
        let best_match = sg ? await defacto_idx.matchPolity(sg, probe_ts, true, true) : null;

        let coded_overlap = 0.0;
        if (sg && coded_sid !== undefined && coded_sid !== null) {
          let sg_area = Math.max(1e-12, await GeosFramework.area(sg));
          let cands = defacto_idx.queryActiveCandidates(sg, probe_ts, 0.25);
          for (let ci = 0; ci < cands.length; ci++) {
            let [iv, poly] = cands[ci];
            if (parseInt(iv.state_id, 10) !== parseInt(coded_sid, 10)) continue;
            let inter = await GeosFramework.intersection(sg, poly);
            if (inter) coded_overlap = Math.max(coded_overlap, (await GeosFramework.area(inter))/sg_area);
          }
        }

        let yr_tuple = uf_time.tsToDate(probe_ts);
        let png_path = path.join(SPOTCHECK_DIR, `spot_${String(s_idx).padStart(2, "0")}_${bucket}_${eid}.png`);
        let auto_ok = Boolean(
          sg && polity_info
          && !sc.BAD_NAME_RE.test(String(cur_props.name || ""))
          && !sc.BAD_NAME_RE.test(String(cur_props.endonym || ""))
          && !sc.checkBannedSource(String(cur_props.source || ""))
        );
        if (!auto_ok) spot_errors++;

        dossiers.push({
          area_km2: sg ? Number((await approxKm2(sg)).toFixed(2)) : 0.0,
          auto_ok: auto_ok,
          bucket: bucket,
          coded_overlap_ratio: Number(coded_overlap.toFixed(4)),
          coded_polity_names: polity_info ? polity_info.names : null,
          defacto_best_match: best_match,
          entity_id: eid,
          idx: s_idx,
          keyframe_count: kfs.length,
          png_path: png_path,
          probe_date: `${yr_tuple[0]}-${String(yr_tuple[1]).padStart(2, "0")}-${String(yr_tuple[2]).padStart(2, "0")}`,
          probe_geojson: sg,
          probe_ts: probe_ts,
          props: cur_props,
          source_file: path.basename(picked_meta.get(eid)[0])
        });
      }

      let out_json = path.join(SPOTCHECK_DIR, `spotcheck_seed_${seed}.json`);
      fs.writeFileSync(out_json, JSON.stringify({ auto_errors: spot_errors, count: dossiers.length, samples: dossiers, seed: seed }, null, 2), "utf8");
      if (!opts.skip_plots && fs.existsSync(PLOTTER_SCRIPT)) {
        execFileSync(PYTHON_EXE, [PLOTTER_SCRIPT, "--render-spotchecks", out_json], { cwd: sc.SVEA_ROOT, stdio: "inherit" });
      }
      console.log(`[random_spotcheck] Wrote ${dossiers.length} samples (auto_errors=${spot_errors}) -> ${out_json}`);

      //Return statement
      return spot_errors === 0 ? 0 : 1;
    }
  };

  if (typeof global !== "undefined") global.subadmin_audit = subadmin_audit;
  if (typeof module !== "undefined" && module.exports) module.exports = subadmin_audit;
  if (require.main === module) {
    (async function () {
      let argv = process.argv.slice(2);
      let skip_plots = argv.includes("--skip-plots");
      let getFlag = function (name) {
        let i = argv.indexOf(name);
        return (i !== -1 && argv[i + 1]) ? argv[i + 1] : null;
      };
      let rc = 0;
      let a_shard = getFlag("--audit-shard");
      let a_comp = getFlag("--audit-compiled");
      let r_spot = getFlag("--random-spotcheck");
      let r_regs = getFlag("--render-regions");
      let yrs = getFlag("--years");
      let ac_single = getFlag("--audit-compiled-single");
      if (ac_single && argv.includes("--audit-compiled-single")) {
        let si = argv.indexOf("--audit-compiled-single");
        let out_fp = argv[si + 2];
        let cfg = sc.loadConfig();
        let banned_regs = sc.getBannedSourceRegexes(cfg);
        let defacto_idx = await DefactoIndex.load();
        let res = subadmin_audit.auditSingleCompiled(ac_single, defacto_idx, banned_regs);
        res.state_ids_arr = Array.from(res.state_ids_set || []);
        delete res.state_ids_set;
        fs.writeFileSync(out_fp, JSON.stringify(res), "utf8");
        process.exit(0);
      }
      if (a_shard) rc |= await subadmin_audit.auditShard(a_shard, { skip_plots: skip_plots });
      if (a_comp) rc |= await subadmin_audit.auditCompiled(a_comp);
      if (r_spot) rc |= await subadmin_audit.randomSpotcheck(r_spot, getFlag("--n") || 42, getFlag("--seed") || 42, { skip_plots: skip_plots });
      if (argv.includes("--render-all-qa-maps") && fs.existsSync(PLOTTER_SCRIPT)) {
        execFileSync(PYTHON_EXE, [PLOTTER_SCRIPT, "--render-all-qa-maps"], { cwd: sc.SVEA_ROOT, stdio: "inherit" });
      }
      if (r_regs && fs.existsSync(PLOTTER_SCRIPT)) {
        if (!yrs) throw new Error("--years is required when using --render-regions");
        execFileSync(PYTHON_EXE, [PLOTTER_SCRIPT, "--render-regions", r_regs, "--years", yrs], { cwd: sc.SVEA_ROOT, stdio: "inherit" });
      }
      process.exit(rc);
    })().catch(function (err) {
      console.error(err);
      process.exit(1);
    });
  }
}
