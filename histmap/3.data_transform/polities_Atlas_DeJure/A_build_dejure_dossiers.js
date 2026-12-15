//Import modules
let fs = require("node:fs");
let path = require("node:path");
let readline = require("node:readline");
let polylabel_pkg = require("polylabel");
let polylabel_fn = (typeof polylabel_pkg === "function") ? polylabel_pkg : polylabel_pkg.default;
let { DefactoIndex } = require(path.resolve(__dirname, "../../2.data_cleaning/subadmin_Atlas/A_build_defacto_index.js"));
let { DAY_MINUTES, uf_time } = require(path.resolve(__dirname, "../../2.data_cleaning/subadmin_Atlas/uf_time.js"));

//Initialise constants
let SVEA_ROOT = path.resolve(__dirname, "../../..");
let CORR_MAP_PATH = path.join(SVEA_ROOT, "histmap/2.data_cleaning/polities_Atlas.correlation/polity_correlation_map.txt");
let DEFACTO_PATH = path.join(SVEA_ROOT, "saves/atlas_defacto.naissance");
let DEJURE_PATH = path.join(SVEA_ROOT, "saves/atlas_dejure.naissance");
let OUT_DIR = path.join(SVEA_ROOT, "tests/atlas_dejure_state_id");
let BATCHES_DIR = path.join(OUT_DIR, "batches");
let CATALOG_PATH = path.join(OUT_DIR, "defacto_catalog.json");
let BATCH_SIZE = 50;
let END_2026 = uf_time.dateToTs(2026, 1, 1);

//Initialise functions
{
  let dossier_builder = {
    /**
     * Streams `saves/atlas_defacto.naissance` to construct a compact catalog of all 7,835 polities.
     * @alias dossier_builder.buildDefactoCatalog
     *
     * @returns {Promise<Array<Object>>}
     */
    async buildDefactoCatalog () {
      //Declare local instance variables
      let catalog = [];
      let rl = readline.createInterface({
        crlfDelay: Infinity,
        input: fs.createReadStream(DEFACTO_PATH, { encoding: "utf8", highWaterMark: 4*1024*1024 })
      });

      //Function body
      for await (let line of rl) {
        let s = line.trim();
        if (!s || s === "{" || s === "}" || !s.startsWith("\"") || s.startsWith("\"map_settings\":")) continue;
        if (s.endsWith(",")) s = s.slice(0, -1);
        let ci = s.indexOf("\":");
        if (ci < 2) continue;

        let ent;
        try { ent = JSON.parse(s.slice(ci + 2)); } catch (e) { continue; }
        if (!ent || ent.class_name !== "GeometryPolygon" || !ent.history) continue;

        let hist = (typeof ent.history === "string") ? JSON.parse(ent.history) : ent.history;
        if (hist && hist.keyframes) hist = hist.keyframes;
        let ts_arr = Object.keys(hist || {}).map(Number).sort(function (a, b) { return a - b; });
        if (ts_arr.length === 0) continue;

        let control_type = null;
        let cur_geom_active = false;
        let fills = [];
        let fills_set = new Set();
        let first_active_ts = null;
        let label = null;
        let last_active_end_ts = null;
        let link = null;
        let name_events = [];
        let names = [];
        let names_set = new Set();
        let parent = null;
        let sid = null;

        for (let i = 0; i < ts_arr.length; i++) {
          let ts = ts_arr[i];
          let next_ts = (i + 1 < ts_arr.length) ? ts_arr[i + 1] : END_2026;
          let kf = hist[String(ts)];
          if (!Array.isArray(kf)) continue;

          if (kf[0] === null || kf[0] === "null") {
            cur_geom_active = false;
          } else if (kf[0] !== undefined && kf[0] !== "undefined") {
            cur_geom_active = true;
          }

          if (kf[1] && typeof kf[1] === "object" && kf[1].polygonFill) {
            let hex = String(kf[1].polygonFill).trim().toLowerCase();
            if (hex && !fills_set.has(hex)) {
              fills_set.add(hex);
              fills.push(hex);
            }
          }

          if (kf[2] && typeof kf[2] === "object") {
            let p = kf[2];
            if (p.state_id !== undefined && sid === null) sid = parseInt(p.state_id, 10);
            if (p.link && !link) link = String(p.link);
            if (p.label && !label) label = String(p.label);
            if (p.parent !== undefined && p.parent !== null) parent = String(p.parent);
            if (p.control_type !== undefined && p.control_type !== null) control_type = String(p.control_type);
            if (p.name) {
              let nm = String(p.name).trim();
              if (nm) {
                name_events.push({ name: nm, ts: ts, y: uf_time.tsToDate(ts)[0] });
                if (!names_set.has(nm)) {
                  names_set.add(nm);
                  names.push(nm);
                }
              }
            }
            if (p.hidden === true) cur_geom_active = false;
            else if (p.hidden === false && kf[0] !== null) cur_geom_active = true;
          }

          if (cur_geom_active) {
            if (first_active_ts === null) first_active_ts = ts;
            let span_end = Math.max(ts, Math.min(next_ts, END_2026));
            if (last_active_end_ts === null || span_end > last_active_end_ts) last_active_end_ts = span_end;
          }
        }

        if (sid === null || !Number.isFinite(sid)) sid = parseInt(ent.id, 10);
        if (first_active_ts === null) first_active_ts = ts_arr[0];
        if (last_active_end_ts === null) last_active_end_ts = ts_arr[ts_arr.length - 1];

        let raw_desc = (ent.metadata && ent.metadata.description) ? String(ent.metadata.description) : "";
        let desc_first = raw_desc.split(/\r?\n\r?\n/)[0].split(/(?<=[.!?])\s+/)[0].slice(0, 240);
        let is_occ = (control_type === "Military Occupation") || names.some(function (n) {
          return /\(military occupation\)/i.test(n);
        });

        catalog.push({
          control_type: control_type,
          desc_first: desc_first,
          fills: fills,
          first_ts: first_active_ts,
          is_occ: is_occ,
          label: label,
          last_ts: last_active_end_ts,
          link: link,
          name_events: name_events,
          names: names,
          parent: parent,
          state_id: sid,
          y0: uf_time.tsToDate(first_active_ts)[0],
          y1: uf_time.tsToDate(last_active_end_ts)[0]
        });
      }

      catalog.sort(function (a, b) { return a.state_id - b.state_id; });

      //Return statement
      return catalog;
    },

    /**
     * Decimates a coordinate ring to at most `arg1_max_pts` vertices for fast interior point extraction.
     * @alias dossier_builder.decimateRing
     *
     * @param {Array<number[]>} arg0_ring
     * @param {number} [arg1_max_pts=80]
     *
     * @returns {Array<number[]>}
     */
    decimateRing (arg0_ring, arg1_max_pts) {
      let max_pts = arg1_max_pts || 80;
      let ring = arg0_ring;
      if (!ring || ring.length <= max_pts) return ring;

      let out = [];
      let stride = Math.ceil(ring.length/max_pts);
      for (let i = 0; i < ring.length; i += stride) out.push(ring[i]);
      let last = ring[ring.length - 1];
      if (out[out.length - 1][0] !== last[0] || out[out.length - 1][1] !== last[1]) out.push(last);

      //Return statement
      return out;
    },

    /**
     * Computes outer bounds `[minX, minY, maxX, maxY]` of a GeoJSON Polygon/MultiPolygon.
     * @alias dossier_builder.geomBounds
     *
     * @param {Object} arg0_geom
     *
     * @returns {number[]|null}
     */
    geomBounds (arg0_geom) {
      let geom = arg0_geom;
      if (!geom || !geom.coordinates) return null;
      let parts = (geom.type === "Polygon") ? [geom.coordinates] : ((geom.type === "MultiPolygon") ? geom.coordinates : []);
      if (parts.length === 0) return null;

      let max_x = -180;
      let max_y = -90;
      let min_x = 180;
      let min_y = 90;
      let valid = false;

      for (let p = 0; p < parts.length; p++) {
        let ring = parts[p][0];
        if (!ring) continue;
        let step = Math.max(1, Math.floor(ring.length/120));
        for (let i = 0; i < ring.length; i += step) {
          let x = ring[i][0];
          let y = ring[i][1];
          if (x < min_x) min_x = x;
          if (y < min_y) min_y = y;
          if (x > max_x) max_x = x;
          if (y > max_y) max_y = y;
          valid = true;
        }
      }

      //Return statement
      return valid ? [min_x, min_y, max_x, max_y] : null;
    },

    /**
     * Extracts up to `arg1_max_parts` interior poles of inaccessibility for a GeoJSON geometry.
     * @alias dossier_builder.getTopPois
     *
     * @param {Object} arg0_geom
     * @param {number} [arg1_max_parts=2]
     *
     * @returns {Array<number[]>}
     */
    getTopPois (arg0_geom, arg1_max_parts) {
      let geom = arg0_geom;
      let max_parts = arg1_max_parts || 2;
      if (!geom || !geom.coordinates) return [];

      let parts = (geom.type === "Polygon") ? [geom.coordinates] : ((geom.type === "MultiPolygon") ? geom.coordinates : []);
      if (parts.length === 0) return [];

      let ranked = [];
      for (let i = 0; i < parts.length; i++) {
        let ring = parts[i][0];
        if (!ring || ring.length < 4) continue;
        let max_x = -180;
        let max_y = -90;
        let min_x = 180;
        let min_y = 90;
        let step = Math.max(1, Math.floor(ring.length/40));
        for (let j = 0; j < ring.length; j += step) {
          let x = ring[j][0];
          let y = ring[j][1];
          if (x < min_x) min_x = x;
          if (y < min_y) min_y = y;
          if (x > max_x) max_x = x;
          if (y > max_y) max_y = y;
        }
        ranked.push({
          area: (max_x - min_x)*(max_y - min_y),
          coords: parts[i],
          cx: 0.5*(min_x + max_x),
          cy: 0.5*(min_y + max_y)
        });
      }
      ranked.sort(function (a, b) { return b.area - a.area; });

      let pois = [];
      for (let i = 0; i < Math.min(max_parts, ranked.length); i++) {
        try {
          let dec = [this.decimateRing(ranked[i].coords[0], 80)];
          let p = polylabel_fn(dec, 0.5);
          if (p && Number.isFinite(p[0]) && Number.isFinite(p[1])) pois.push([p[0], p[1]]);
          else pois.push([ranked[i].cx, ranked[i].cy]);
        } catch (e) {
          pois.push([ranked[i].cx, ranked[i].cy]);
        }
      }

      //Return statement
      return pois;
    },

    /**
     * Loads `polity_correlation_map.txt` aliases keyed by Atlas entity ID.
     * @alias dossier_builder.loadCorrelationAliases
     *
     * @returns {Map<string, Array<string>>}
     */
    loadCorrelationAliases () {
      let alias_map = new Map();
      if (!fs.existsSync(CORR_MAP_PATH)) return alias_map;

      let lines = fs.readFileSync(CORR_MAP_PATH, "utf8").split(/\r?\n/);
      for (let i = 0; i < lines.length; i++) {
        let line = lines[i].trim();
        if (!line || line.startsWith("#")) continue;
        let parts = line.split("|").map(function (s) { return s.trim(); });
        if (parts.length < 5) continue;
        let aid = parts[0];
        if (!alias_map.has(aid)) alias_map.set(aid, []);
        let arr = alias_map.get(aid);
        let a_name = parts[3];
        let c_name = parts[4];
        if (a_name && !arr.includes(a_name)) arr.push(a_name);
        if (c_name && !arr.includes(c_name)) arr.push(c_name);
      }

      //Return statement
      return alias_map;
    },

    /**
     * Normalises a polity name for exact/fuzzy matching.
     * @alias dossier_builder.normName
     *
     * @param {string} arg0_str
     *
     * @returns {string}
     */
    normName (arg0_str) {
      //Return statement
      return String(arg0_str || "")
        .normalize("NFKD")
        .replace(/[\u0300-\u036f]/g, "")
        .toLowerCase()
        .replace(/\([^)]*\)/g, " ")
        .replace(/[^a-z0-9]+/g, " ")
        .trim();
    },

    /**
     * Tests point-in-polygon against GeoJSON Polygon/MultiPolygon with holes.
     * @alias dossier_builder.pointInPoly
     *
     * @param {number[]} arg0_pt
     * @param {Object} arg1_geom
     *
     * @returns {boolean}
     */
    pointInPoly (arg0_pt, arg1_geom) {
      let geom = arg1_geom;
      let pt = arg0_pt;
      if (!geom || !geom.coordinates) return false;

      let polys = (geom.type === "Polygon") ? [geom.coordinates] : ((geom.type === "MultiPolygon") ? geom.coordinates : []);
      for (let p = 0; p < polys.length; p++) {
        let rings = polys[p];
        if (!rings || rings.length === 0) continue;
        if (this.pointInRing(pt, rings[0])) {
          let in_hole = false;
          for (let h = 1; h < rings.length; h++) {
            if (this.pointInRing(pt, rings[h])) {
              in_hole = true;
              break;
            }
          }
          if (!in_hole) return true;
        }
      }

      //Return statement
      return false;
    },

    /**
     * Tests point-in-ring using ray casting.
     * @alias dossier_builder.pointInRing
     *
     * @param {number[]} arg0_pt
     * @param {Array<number[]>} arg1_ring
     *
     * @returns {boolean}
     */
    pointInRing (arg0_pt, arg1_ring) {
      let inside = false;
      let ring = arg1_ring;
      let x = arg0_pt[0];
      let y = arg0_pt[1];

      for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
        let xi = ring[i][0];
        let xj = ring[j][0];
        let yi = ring[i][1];
        let yj = ring[j][1];
        if (((yi > y) !== (yj > y)) && (x < (xj - xi)*(y - yi)/(yj - yi) + xi)) inside = !inside;
      }

      //Return statement
      return inside;
    },

    /**
     * Runs the full Stage A dossier generation pipeline.
     * @alias dossier_builder.run
     *
     * @returns {Promise<void>}
     */
    async run () {
      let t0 = Date.now();
      fs.mkdirSync(BATCHES_DIR, { recursive: true });

      console.log("[A_build_dejure_dossiers] Streaming atlas_defacto.naissance catalog...");
      let catalog = await this.buildDefactoCatalog();
      fs.writeFileSync(CATALOG_PATH, JSON.stringify(catalog), "utf8");
      console.log(`[A_build_dejure_dossiers] Wrote ${catalog.length} polities to ${CATALOG_PATH} (${((Date.now() - t0)/1000).toFixed(1)}s)`);

      let df_by_id = new Map();
      let df_by_fill = new Map();
      let df_by_norm = new Map();
      let df_tokens = [];
      let stop_words = new Set(["and", "city", "dynasty", "empire", "grand", "kingdom", "modern", "of", "principality", "republic", "state", "states", "sultanate", "the"]);

      for (let i = 0; i < catalog.length; i++) {
        let p = catalog[i];
        df_by_id.set(p.state_id, p);
        for (let fi = 0; fi < p.fills.length; fi++) {
          let hex = p.fills[fi];
          if (!df_by_fill.has(hex)) df_by_fill.set(hex, []);
          df_by_fill.get(hex).push(p);
        }
        let tok_set = new Set();
        for (let ni = 0; ni < p.names.length; ni++) {
          let nn = this.normName(p.names[ni]);
          if (nn) {
            if (!df_by_norm.has(nn)) df_by_norm.set(nn, []);
            if (!df_by_norm.get(nn).includes(p)) df_by_norm.get(nn).push(p);
            let parts = nn.split(" ");
            for (let ti = 0; ti < parts.length; ti++) {
              if (parts[ti].length >= 3 && !stop_words.has(parts[ti])) tok_set.add(parts[ti]);
            }
          }
        }
        if (p.link) {
          let slug = this.normName(decodeURIComponent(p.link.split("/").pop() || "").replace(/_/g, " "));
          if (slug) {
            let parts = slug.split(" ");
            for (let ti = 0; ti < parts.length; ti++) {
              if (parts[ti].length >= 3 && !stop_words.has(parts[ti])) tok_set.add(parts[ti]);
            }
          }
        }
        df_tokens.push({ p: p, tokens: tok_set });
      }

      console.log("[A_build_dejure_dossiers] Loading DefactoIndex...");
      let df_idx = await DefactoIndex.load();
      let orig_get_geom = df_idx.getGeom.bind(df_idx);
      let big_cache = new Map();
      df_idx.getGeom = function (arg0_idx) {
        if (big_cache.has(arg0_idx)) return big_cache.get(arg0_idx);
        let g = orig_get_geom(arg0_idx);
        if (big_cache.size > 6000) big_cache.delete(big_cache.keys().next().value);
        big_cache.set(arg0_idx, g);
        return g;
      };

      let g_min_t = new Float64Array(df_idx.geom_count).fill(Infinity);
      let g_max_t = new Float64Array(df_idx.geom_count).fill(-Infinity);
      for (let i = 0; i < df_idx.intervals.length; i++) {
        let iv = df_idx.intervals[i];
        if (iv.t_start < g_min_t[iv.geom_idx]) g_min_t[iv.geom_idx] = iv.t_start;
        if (iv.t_end > g_max_t[iv.geom_idx]) g_max_t[iv.geom_idx] = iv.t_end;
      }

      let corr_aliases = this.loadCorrelationAliases();
      console.log("[A_build_dejure_dossiers] Loading atlas_dejure.naissance...");
      let dj_data = JSON.parse(fs.readFileSync(DEJURE_PATH, "utf8"));

      let entity_to_group = new Map();
      for (let k in dj_data) {
        let obj = dj_data[k];
        if (obj && obj.class_name === "FeatureGroup") {
          let fg_val = (typeof obj.value === "string") ? JSON.parse(obj.value) : obj.value;
          let g_name = (fg_val && fg_val.name) ? String(fg_val.name) : k;
          if (fg_val && Array.isArray(fg_val.entities)) {
            for (let ei = 0; ei < fg_val.entities.length; ei++) {
              entity_to_group.set(String(fg_val.entities[ei].id), g_name);
            }
          }
        }
      }

      let dossiers = [];
      let dj_keys = Object.keys(dj_data).filter(function (k) {
        return dj_data[k] && dj_data[k].class_name === "GeometryPolygon" && dj_data[k].history;
      });
      console.log(`[A_build_dejure_dossiers] Building dossiers for ${dj_keys.length} entities...`);

      for (let ki = 0; ki < dj_keys.length; ki++) {
        let k = dj_keys[ki];
        let ent = dj_data[k];
        let ts_arr = Object.keys(ent.history).map(Number).sort(function (a, b) { return a - b; });
        let cur_geom = null;
        let cur_props = {};
        let cur_sym = {};

        let active_spans = [];
        let all_cows = [];
        let all_fills = [];
        let all_gws = [];
        let all_names = [];
        let all_seshats = [];
        let first_geom = null;
        let key_keyframes = [];
        let span_open = null;

        let spatial_stats = new Map();
        let spatial_timeline = [];

        for (let i = 0; i < ts_arr.length; i++) {
          let ts = ts_arr[i];
          let next_ts = (i + 1 < ts_arr.length) ? ts_arr[i + 1] : END_2026;
          let kf = ent.history[String(ts)];
          if (!Array.isArray(kf)) continue;

          if (kf[0] === null || kf[0] === "null") {
            cur_geom = null;
            if (span_open !== null) {
              span_open.t_end = ts;
              span_open.y_end = uf_time.tsToDate(ts)[0];
              active_spans.push(span_open);
              span_open = null;
            }
            continue;
          }

          if (kf[0] !== undefined && kf[0] !== "undefined") {
            cur_geom = kf[0].feature?.geometry || kf[0].geometry || kf[0];
            if (!first_geom && cur_geom) first_geom = cur_geom;
          }

          let prev_fill = cur_sym.polygonFill || null;
          let prev_name = cur_props.name || null;
          let prev_seshat = cur_props.seshat_id || null;
          let prev_cow = cur_props.cow_code || null;

          if (kf[1] && typeof kf[1] === "object") {
            Object.assign(cur_sym, kf[1]);
            if (kf[1].polygonFill) {
              let hx = String(kf[1].polygonFill).trim().toLowerCase();
              if (!all_fills.includes(hx)) all_fills.push(hx);
            }
          }
          if (kf[2] && typeof kf[2] === "object") {
            Object.assign(cur_props, kf[2]);
            if (kf[2].name && !all_names.includes(kf[2].name)) all_names.push(kf[2].name);
            if (kf[2].seshat_id && !all_seshats.includes(kf[2].seshat_id)) all_seshats.push(kf[2].seshat_id);
            if (kf[2].cow_code !== undefined && !all_cows.includes(kf[2].cow_code)) all_cows.push(kf[2].cow_code);
            if (kf[2].gwcode !== undefined && !all_gws.includes(kf[2].gwcode)) all_gws.push(kf[2].gwcode);
          }

          if (cur_props.hidden === true || !cur_geom) {
            if (span_open !== null) {
              span_open.t_end = ts;
              span_open.y_end = uf_time.tsToDate(ts)[0];
              active_spans.push(span_open);
              span_open = null;
            }
            continue;
          }

          let is_reactivation = (span_open === null);
          if (span_open === null) {
            span_open = { t_end: END_2026, t_start: ts, y_end: 2026, y_start: uf_time.tsToDate(ts)[0] };
          }

          if (
            is_reactivation ||
            cur_props.name !== prev_name ||
            cur_props.seshat_id !== prev_seshat ||
            cur_props.cow_code !== prev_cow ||
            (cur_sym.polygonFill || null) !== prev_fill
          ) {
            key_keyframes.push({
              cow_code: cur_props.cow_code,
              fill: (cur_sym.polygonFill || "").toLowerCase(),
              name: cur_props.name,
              seshat_id: cur_props.seshat_id,
              ts: ts,
              y: uf_time.tsToDate(ts)[0]
            });
          }

          //Channel 1: Per-interval spatial POI containment
          let t_end = Math.max(ts + DAY_MINUTES, Math.min(next_ts, END_2026));
          let pois = this.getTopPois(cur_geom, 2);
          let interval_hits = new Map();

          for (let pi = 0; pi < pois.length; pi++) {
            let pt = pois[pi];
            let g_idxs = df_idx._tree.search(pt[0], pt[1], pt[0], pt[1]);
            for (let gi = 0; gi < g_idxs.length; gi++) {
              let g_idx = g_idxs[gi];
              if (g_max_t[g_idx] <= ts || g_min_t[g_idx] >= t_end) continue;
              let iv_list = df_idx._geom_to_intervals[g_idx];
              let overlap_ivs = null;
              for (let xi = 0; xi < iv_list.length; xi++) {
                let iv = df_idx.intervals[iv_list[xi]];
                if (iv.t_end > ts && iv.t_start < t_end) {
                  if (!overlap_ivs) overlap_ivs = [];
                  overlap_ivs.push(iv);
                }
              }
              if (!overlap_ivs) continue;
              let poly = df_idx.getGeom(g_idx);
              if (poly && this.pointInPoly(pt, poly)) {
                for (let oi = 0; oi < overlap_ivs.length; oi++) {
                  let iv = overlap_ivs[oi];
                  let sid = parseInt(iv.state_id, 10);
                  let df_ent = df_by_id.get(sid);
                  let is_occ = (df_ent && df_ent.is_occ) || iv.control_type === "Military Occupation" || /\(military occupation\)/i.test(iv.name || "");
                  let c_start = Math.max(iv.t_start, ts);
                  let c_end = Math.min(iv.t_end, t_end);
                  let dur = Math.max(1, c_end - c_start);

                  if (!spatial_stats.has(sid)) {
                    spatial_stats.set(sid, { dur: 0, hits: 0, is_occ: is_occ, sid: sid });
                  }
                  spatial_stats.get(sid).dur += dur;
                  spatial_stats.get(sid).hits += 1;

                  if (!is_occ) {
                    if (!interval_hits.has(sid)) interval_hits.set(sid, []);
                    interval_hits.get(sid).push({
                      name: iv.name,
                      sid: sid,
                      t_end: c_end,
                      t_start: c_start
                    });
                  }
                }
              }
            }
          }

          //Build chronological spatial sub-intervals within [ts, t_end)
          if (interval_hits.size > 0) {
            let bps_set = new Set([ts, t_end]);
            interval_hits.forEach(function (arr) {
              for (let ai = 0; ai < arr.length; ai++) {
                bps_set.add(arr[ai].t_start);
                bps_set.add(arr[ai].t_end);
              }
            });
            let bps = Array.from(bps_set).sort(function (a, b) { return a - b; });
            for (let bi = 0; bi < bps.length - 1; bi++) {
              let sub_s = bps[bi];
              let sub_e = bps[bi + 1];
              if (sub_e <= sub_s) continue;
              let best_sid = null;
              let best_name = null;
              let best_area = -1;
              interval_hits.forEach(function (arr, sid) {
                for (let ai = 0; ai < arr.length; ai++) {
                  if (arr[ai].t_start <= sub_s && sub_e <= arr[ai].t_end) {
                    let df_e = df_by_id.get(sid);
                    let score = df_e && df_e.control_type === null ? 2 : 1;
                    if (score > best_area) {
                      best_area = score;
                      best_sid = sid;
                      best_name = arr[ai].name;
                    }
                    break;
                  }
                }
              });
              if (best_sid !== null) {
                let prev_tl = spatial_timeline[spatial_timeline.length - 1];
                if (prev_tl && prev_tl.state_id === best_sid && prev_tl.t_end === sub_s) {
                  prev_tl.t_end = sub_e;
                  prev_tl.y_end = uf_time.tsToDate(sub_e)[0];
                  prev_tl.dur_yr = Number(((prev_tl.t_end - prev_tl.ts)/(365.25*1440)).toFixed(1));
                } else {
                  spatial_timeline.push({
                    dur_yr: Number(((sub_e - sub_s)/(365.25*1440)).toFixed(1)),
                    name: best_name,
                    state_id: best_sid,
                    t_end: sub_e,
                    ts: sub_s,
                    y_end: uf_time.tsToDate(sub_e)[0],
                    y_start: uf_time.tsToDate(sub_s)[0]
                  });
                }
              }
            }
          }
        }

        if (span_open !== null) {
          span_open.t_end = END_2026;
          span_open.y_end = 2026;
          active_spans.push(span_open);
        }

        let first_ts = (active_spans.length > 0) ? active_spans[0].t_start : ts_arr[0];
        let last_ts = (active_spans.length > 0) ? active_spans[active_spans.length - 1].t_end : ts_arr[ts_arr.length - 1];
        let y0 = uf_time.tsToDate(first_ts)[0];
        let y1 = uf_time.tsToDate(last_ts)[0];

        //Fallback read-only tree candidate search for micro-states/islands with zero POI hits
        let micro_nearby = new Set();
        if (spatial_stats.size === 0 && first_geom) {
          let gb = this.geomBounds(first_geom);
          if (gb) {
            let g_idxs = df_idx._tree.search(gb[0] - 0.5, gb[1] - 0.5, gb[2] + 0.5, gb[3] + 0.5);
            for (let gi = 0; gi < g_idxs.length; gi++) {
              let iv_list = df_idx._geom_to_intervals[g_idxs[gi]];
              for (let xi = 0; xi < iv_list.length; xi++) {
                let iv = df_idx.intervals[iv_list[xi]];
                if (iv.t_end >= first_ts && iv.t_start <= last_ts) {
                  micro_nearby.add(parseInt(iv.state_id, 10));
                }
              }
            }
          }
        }

        //Channel 2 & 3: Name, correlation alias, Seshat, and Fill Colour matches
        let corr_names = corr_aliases.get(k) || [];
        let query_names = [];
        for (let ni = 0; ni < all_names.length; ni++) query_names.push(all_names[ni]);
        for (let ci = 0; ci < corr_names.length; ci++) {
          if (!query_names.includes(corr_names[ci])) query_names.push(corr_names[ci]);
        }

        let cand_scores = new Map();
        let addCand = function (arg0_sid, arg1_score, arg2_reason) {
          let df_e = df_by_id.get(arg0_sid);
          if (!df_e || df_e.is_occ) return;
          if (!cand_scores.has(arg0_sid)) {
            cand_scores.set(arg0_sid, {
              color_match: false,
              name_match: false,
              reasons: [],
              score: 0,
              sid: arg0_sid,
              spatial_yr: 0
            });
          }
          let rec = cand_scores.get(arg0_sid);
          rec.score += arg1_score;
          if (arg2_reason && !rec.reasons.includes(arg2_reason)) rec.reasons.push(arg2_reason);
        };

        spatial_stats.forEach(function (st, sid) {
          if (st.is_occ) return;
          let yr = Number((st.dur/(365.25*1440)).toFixed(1));
          addCand(sid, 40 + Math.min(40, yr*0.5), `spatial:${yr}y`);
          let rec = cand_scores.get(sid);
          if (rec) rec.spatial_yr = yr;
        });

        micro_nearby.forEach(function (sid) {
          addCand(sid, 15, "nearby_micro");
        });

        //Exact normalised name matches
        let dj_tok_set = new Set();
        for (let qi = 0; qi < query_names.length; qi++) {
          let nn = this.normName(query_names[qi]);
          if (!nn) continue;
          let hits = df_by_norm.get(nn) || [];
          for (let hi = 0; hi < hits.length; hi++) {
            let p = hits[hi];
            let temporal_ok = (p.y1 >= y0 - 80 && p.y0 <= y1 + 80);
            addCand(p.state_id, temporal_ok ? 70 : 25, "exact_name");
            let rec = cand_scores.get(p.state_id);
            if (rec) rec.name_match = true;
          }
          let parts = nn.split(" ");
          for (let ti = 0; ti < parts.length; ti++) {
            if (parts[ti].length >= 3 && !stop_words.has(parts[ti])) dj_tok_set.add(parts[ti]);
          }
        }
        for (let si = 0; si < all_seshats.length; si++) {
          let s_parts = this.normName(all_seshats[si]).split(" ");
          for (let ti = 0; ti < s_parts.length; ti++) {
            if (s_parts[ti].length >= 4 && !stop_words.has(s_parts[ti])) dj_tok_set.add(s_parts[ti]);
          }
        }

        //Fuzzy token matches within temporal window [y0 - 80, y1 + 80]
        if (dj_tok_set.size > 0) {
          for (let di = 0; di < df_tokens.length; di++) {
            let item = df_tokens[di];
            if (item.p.is_occ) continue;
            if (item.p.y1 < y0 - 80 || item.p.y0 > y1 + 80) continue;
            let overlap = 0;
            dj_tok_set.forEach(function (tk) {
              if (item.tokens.has(tk)) overlap++;
            });
            if (overlap > 0) {
              addCand(item.p.state_id, overlap*22, `tok:${overlap}`);
            }
          }
        }

        //Exact hex fill colour matches
        for (let fi = 0; fi < all_fills.length; fi++) {
          let hex = all_fills[fi];
          let f_hits = df_by_fill.get(hex) || [];
          for (let hi = 0; hi < f_hits.length; hi++) {
            let p = f_hits[hi];
            let temporal_ok = (p.y1 >= y0 - 150 && p.y0 <= y1 + 150);
            if (temporal_ok || f_hits.length <= 2) {
              addCand(p.state_id, temporal_ok ? 35 : 15, `fill:${hex}`);
              let rec = cand_scores.get(p.state_id);
              if (rec) rec.color_match = true;
            }
          }
        }

        let candidates = Array.from(cand_scores.values())
          .sort(function (a, b) { return b.score - a.score || b.spatial_yr - a.spatial_yr; })
          .slice(0, 25)
          .map(function (c) {
            let p = df_by_id.get(c.sid);
            return {
              color_match: c.color_match,
              control_type: p.control_type,
              desc_first: p.desc_first,
              fills: p.fills,
              first_ts: p.first_ts,
              last_ts: p.last_ts,
              link: p.link,
              name_events: p.name_events.slice(0, 6),
              names: p.names,
              parent: p.parent,
              reasons: c.reasons,
              score: Math.round(c.score),
              spatial_yr: c.spatial_yr,
              state_id: p.state_id,
              y0: p.y0,
              y1: p.y1
            };
          });

        let raw_dj_desc = (ent.metadata && ent.metadata.description) ? String(ent.metadata.description) : "";
        dossiers.push({
          active_spans: active_spans,
          corr_map_names: corr_names,
          cow_codes: all_cows,
          desc: raw_dj_desc.replace(/\s+/g, " ").slice(0, 220),
          entity_key: k,
          fills: all_fills,
          first_ts: first_ts,
          gwcodes: all_gws,
          key_keyframes: key_keyframes,
          last_ts: last_ts,
          names: all_names,
          region_group: entity_to_group.get(k) || "Ungrouped",
          seshat_ids: all_seshats,
          spatial_timeline: spatial_timeline.slice(0, 40),
          candidates: candidates,
          y0: y0,
          y1: y1
        });

        if ((ki + 1) % 300 === 0 || ki === dj_keys.length - 1) {
          console.log(`[A_build_dejure_dossiers] Processed ${ki + 1}/${dj_keys.length} entities (${((Date.now() - t0)/1000).toFixed(1)}s)`);
        }
      }

      dossiers.sort(function (a, b) {
        if (a.region_group !== b.region_group) return a.region_group.localeCompare(b.region_group);
        if (a.y0 !== b.y0) return a.y0 - b.y0;
        return a.entity_key.localeCompare(b.entity_key);
      });

      let total_batches = Math.ceil(dossiers.length/BATCH_SIZE);
      for (let bi = 0; bi < total_batches; bi++) {
        let batch_id = `batch_${String(bi + 1).padStart(2, "0")}`;
        let slice = dossiers.slice(bi*BATCH_SIZE, (bi + 1)*BATCH_SIZE);
        let batch_path = path.join(BATCHES_DIR, `${batch_id}.json`);
        //Write compact-per-entity JSON lines so workers/auditors read batches cleanly in 1-2 chunks
        let lines = [`{"batch_id":${JSON.stringify(batch_id)},"entity_count":${slice.length},"entities":[`];
        for (let ei = 0; ei < slice.length; ei++) {
          let e = slice[ei];
          let comma = (ei < slice.length - 1) ? "," : "";
          let ent_lines = [
            "  {",
            `    "entity_key":${JSON.stringify(e.entity_key)},"region_group":${JSON.stringify(e.region_group)},"y0":${e.y0},"y1":${e.y1},"first_ts":${e.first_ts},"last_ts":${e.last_ts},`,
            `    "names":${JSON.stringify(e.names)},"seshat_ids":${JSON.stringify(e.seshat_ids)},"cow_codes":${JSON.stringify(e.cow_codes)},"gwcodes":${JSON.stringify(e.gwcodes)},"fills":${JSON.stringify(e.fills)},"corr_map_names":${JSON.stringify(e.corr_map_names)},`,
            `    "desc":${JSON.stringify(e.desc)},`,
            `    "active_spans":${JSON.stringify(e.active_spans)},`,
            `    "key_keyframes":${JSON.stringify(e.key_keyframes)},`,
            `    "spatial_timeline":${JSON.stringify(e.spatial_timeline)},`,
            `    "candidates":[`
          ];
          for (let ci = 0; ci < e.candidates.length; ci++) {
            let c_comma = (ci < e.candidates.length - 1) ? "," : "";
            ent_lines.push(`      ${JSON.stringify(e.candidates[ci])}${c_comma}`);
          }
          ent_lines.push(`    ]`);
          ent_lines.push(`  }${comma}`);
          lines.push(ent_lines.join("\n"));
        }
        lines.push("]}");
        fs.writeFileSync(batch_path, lines.join("\n") + "\n", "utf8");
      }

      console.log(`[A_build_dejure_dossiers] DONE! Wrote ${total_batches} batches (${dossiers.length} entities) in ${((Date.now() - t0)/1000).toFixed(1)}s.`);
    }
  };

  if (typeof module !== "undefined" && module.exports) module.exports = dossier_builder;
  if (require.main === module) {
    dossier_builder.run().catch(function (err) {
      console.error("[A_build_dejure_dossiers] Fatal:", err);
      process.exit(1);
    });
  }
}
