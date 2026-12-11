//Import modules
let assert = require("node:assert/strict");
let crypto = require("node:crypto");
let fs = require("node:fs");
let path = require("node:path");
let readline = require("node:readline");
let zlib = require("node:zlib");
let GeosFramework = require(path.resolve(__dirname, "../../../UF/js/geospatiale/geos_framework.js"));
let { DAY_MINUTES, uf_time } = require(path.join(__dirname, "uf_time.js"));

//Initialise constants
let CACHE_DIR = path.join(__dirname, "cache");
let INDEX_CACHE_GZ = path.join(CACHE_DIR, "defacto_index.wkb.ndjson.gz");
let INF_TS = 1e15;
let POLITY_TABLE_JSON = path.join(CACHE_DIR, "defacto_polity_table.json");
let SVEA_ROOT = path.resolve(__dirname, "../../..");
let DEFACTO_PATH = path.join(SVEA_ROOT, "saves/atlas_defacto.naissance");

//Initialise functions
{
  let extractPolygonal = function (arg0_geom) {
    //Return statement
    return GeosFramework.extractPolygonalGeojson(arg0_geom);
  };

  let repairGeom = async function (arg0_geom) {
    //Return statement
    return GeosFramework.repairPolygonal(arg0_geom);
  };

  let approxKm2 = async function (arg0_geom) {
    if (!arg0_geom) return 0.0;
    let b = GeosFramework.bounds(arg0_geom);
    if (!b) return 0.0;
    let mid_lat = Math.max(-85.0, Math.min(85.0, 0.5*(b[1] + b[3])));
    let cos_lat = Math.max(0.05, Math.cos(mid_lat*Math.PI/180.0));
    let area = await GeosFramework.area(arg0_geom);

    //Return statement
    return area*12321.0*cos_lat;
  };

  let isOccupationPolity = function (arg0_name, arg1_control_type) {
    let ct = String(arg1_control_type || "").trim().toLowerCase();
    let nm = String(arg0_name || "").trim().toLowerCase();
    //Return statement
    return ct === "military occupation" || nm.includes("(military occupation)");
  };

  let extractRawGeojson = function (arg0_slot) {
    if (!arg0_slot || typeof arg0_slot !== "object") return null;
    if (arg0_slot.feature && typeof arg0_slot.feature === "object") return arg0_slot.feature.geometry || null;
    if (arg0_slot.geometry && typeof arg0_slot.geometry === "object") return arg0_slot.geometry;
    if (arg0_slot.type && arg0_slot.coordinates) return arg0_slot;
    //Return statement
    return null;
  };

  let decodeWkbSync = function (arg0_buf) {
    let buf = arg0_buf;
    if (!buf || buf.length < 9) return null;
    let off = 0;
    let readPolyRings = function () {
      let le = buf[off] === 1;
      off += 1;
      let gtype = le ? buf.readUInt32LE(off) : buf.readUInt32BE(off);
      off += 4;
      if ((gtype & 0xFF) === 6) {
        let np = le ? buf.readUInt32LE(off) : buf.readUInt32BE(off);
        off += 4;
        let polys = new Array(np);
        for (let p = 0; p < np; p++) polys[p] = readPolyRings().coordinates;
        return { coordinates: polys, type: "MultiPolygon" };
      }
      let nr = le ? buf.readUInt32LE(off) : buf.readUInt32BE(off);
      off += 4;
      let rings = new Array(nr);
      for (let r = 0; r < nr; r++) {
        let npts = le ? buf.readUInt32LE(off) : buf.readUInt32BE(off);
        off += 4;
        let pts = new Array(npts);
        for (let k = 0; k < npts; k++) {
          let x = le ? buf.readDoubleLE(off) : buf.readDoubleBE(off);
          let y = le ? buf.readDoubleLE(off + 8) : buf.readDoubleBE(off + 8);
          off += 16;
          pts[k] = [x, y];
        }
        rings[r] = pts;
      }
      return { coordinates: rings, type: "Polygon" };
    };
    //Return statement
    return readPolyRings();
  };

  /**
   * In-memory spatial-temporal index over `saves/atlas_defacto.naissance` using Flatbush + lazy WKB decoding.
   */
  class DefactoIndex {
    /**
     * @param {Array<Object|string>} arg0_geoms_or_wkb_b64
     * @param {Array<Object>} arg1_intervals
     * @param {Array<Object>} arg2_polities
     * @param {Array<Array<number>>} [arg3_bboxes]
     */
    constructor (arg0_geoms_or_wkb_b64, arg1_intervals, arg2_polities, arg3_bboxes) {
      let raw = arg0_geoms_or_wkb_b64 || [];
      this._is_wkb = raw.length > 0 && typeof raw[0] === "string";
      this._wkbs = this._is_wkb ? raw : null;
      this._direct_geoms = this._is_wkb ? null : raw;
      this._geom_cache = new Map();
      this.geom_count = raw.length;
      this.intervals = arg1_intervals || [];
      this.polities = arg2_polities || [];
      if (arg3_bboxes && arg3_bboxes.length === raw.length) {
        this.bboxes = arg3_bboxes;
      } else {
        this.bboxes = new Array(raw.length);
        for (let i = 0; i < raw.length; i++) this.bboxes[i] = GeosFramework.bounds(this.getGeom(i)) || [0, 0, 0, 0];
      }
      this._tree = GeosFramework.buildSpatialIndex(this.bboxes);
      this._geom_to_intervals = new Array(this.geom_count);
      for (let i = 0; i < this.geom_count; i++) this._geom_to_intervals[i] = [];
      for (let iv_idx = 0; iv_idx < this.intervals.length; iv_idx++) {
        this._geom_to_intervals[this.intervals[iv_idx].geom_idx].push(iv_idx);
      }
      this._polity_by_id = new Map();
      for (let i = 0; i < this.polities.length; i++) {
        this._polity_by_id.set(parseInt(this.polities[i].state_id, 10), this.polities[i]);
      }
    }

    /**
     * Lazily decodes geometry `arg0_idx` with bounded LRU caching.
     * @param {number} arg0_idx
     * @returns {Object|null}
     */
    getGeom (arg0_idx) {
      if (!this._is_wkb) return this._direct_geoms[arg0_idx] || null;
      if (this._geom_cache.has(arg0_idx)) {
        let g = this._geom_cache.get(arg0_idx);
        this._geom_cache.delete(arg0_idx);
        this._geom_cache.set(arg0_idx, g);
        return g;
      }
      let g = decodeWkbSync(Buffer.from(this._wkbs[arg0_idx], "base64"));
      this._geom_cache.set(arg0_idx, g);
      if (this._geom_cache.size > 512) {
        this._geom_cache.delete(this._geom_cache.keys().next().value);
      }
      //Return statement
      return g;
    }

    /**
     * Loads cached DefactoIndex from gzipped NDJSON stream cleanly with lazy WKB decoding.
     * @param {string} [arg0_cache_path]
     * @returns {Promise<DefactoIndex>}
     */
    static async load (arg0_cache_path) {
      let cache_p = arg0_cache_path || INDEX_CACHE_GZ;
      if (!fs.existsSync(cache_p)) {
        //Return statement
        return buildDefactoIndex(false);
      }
      let polities = [];
      let intervals = [];
      let geoms_bbox = [];
      let geoms_wkb_b64 = [];
      let rl = readline.createInterface({
        crlfDelay: Infinity,
        input: fs.createReadStream(cache_p).pipe(zlib.createGunzip())
      });
      for await (let line of rl) {
        if (!line) continue;
        let obj = JSON.parse(line);
        if (obj.kind === "meta") {
          polities = obj.polities || [];
          intervals = obj.intervals || [];
          geoms_bbox = obj.geoms_bbox || [];
        } else if (obj.kind === "wkb_batch") {
          let items = obj.items || [];
          for (let i = 0; i < items.length; i++) geoms_wkb_b64.push(items[i]);
        }
      }
      //Return statement
      return new DefactoIndex(geoms_wkb_b64, intervals, polities, geoms_bbox);
    }

    /**
     * Returns metadata object for a given `state_id` or `null`.
     * @param {number|null} arg0_state_id
     * @returns {Object|null}
     */
    getPolityInfo (arg0_state_id) {
      if (arg0_state_id === undefined || arg0_state_id === null) return null;
      //Return statement
      return this._polity_by_id.get(parseInt(arg0_state_id, 10)) || null;
    }

    /**
     * Returns active `[interval, polity_geom, geom_idx]` near `arg0_geom` at `arg1_ts`.
     * @param {Object} arg0_geom
     * @param {number} arg1_ts
     * @param {number} [arg2_buffer_deg=0.0]
     * @returns {Array<Array>}
     */
    queryActiveCandidates (arg0_geom, arg1_ts, arg2_buffer_deg) {
      let buf = Number(arg2_buffer_deg || 0.0);
      let b = GeosFramework.bounds(arg0_geom);
      if (!b) return [];
      let hit_g_idxs = this._tree.search(b[0] - buf, b[1] - buf, b[2] + buf, b[3] + buf);
      let ts = Math.trunc(arg1_ts);
      let out = [];
      for (let i = 0; i < hit_g_idxs.length; i++) {
        let g_idx = hit_g_idxs[i];
        let iv_list = this._geom_to_intervals[g_idx];
        let poly = null;
        for (let x = 0; x < iv_list.length; x++) {
          let iv = this.intervals[iv_list[x]];
          if (iv.t_start <= ts && ts < iv.t_end) {
            if (!poly) poly = this.getGeom(g_idx);
            if (poly) out.push([iv, poly, g_idx]);
          }
        }
      }
      //Return statement
      return out;
    }

    /**
     * Matches `arg0_geom` at `arg1_ts` to its authoring `atlas_defacto` polity.
     * @returns {Promise<Object|null>}
     */
    async matchPolity (arg0_geom, arg1_ts, arg2_is_island, arg3_allow_remote, arg4_exclude_state_ids) {
      let geom = arg0_geom;
      if (!geom) return null;
      let ts = Math.trunc(arg1_ts);
      let excl = new Set(arg4_exclude_state_ids || []);
      let g_area = Math.max(1e-12, await GeosFramework.area(geom));
      let g_area_km2 = await approxKm2(geom);
      let g_b = GeosFramework.bounds(geom);

      let cands = this.queryActiveCandidates(geom, ts, 0.0);
      let scored = [];
      for (let i = 0; i < cands.length; i++) {
        let [iv, poly, g_idx] = cands[i];
        let sid = parseInt(iv.state_id, 10);
        if (excl.has(sid)) continue;
        let pb = this.bboxes[g_idx];
        if (pb[2] <= g_b[0] || g_b[2] <= pb[0] || pb[3] <= g_b[1] || g_b[3] <= pb[1]) continue;

        let i_area = 0.0;
        if (await GeosFramework.covers(poly, geom)) {
          i_area = g_area;
        } else {
          let inter = await GeosFramework.intersection(geom, poly);
          i_area = inter ? await GeosFramework.area(inter) : 0.0;
        }
        if (i_area <= 0.0) continue;

        let ratio = i_area/g_area;
        let p_km2 = Number(iv.area_km2);
        scored.push({
          control_type: iv.control_type,
          distance_deg: 0.0,
          is_occ: isOccupationPolity(iv.name, iv.control_type),
          is_tiny: (p_km2 < 50.0) && (g_area_km2 > 100.0),
          name: iv.name,
          overlap_ratio: ratio,
          parent: iv.parent,
          poly_area_km2: p_km2,
          state_id: sid
        });
      }

      if (scored.length > 0) {
        let non_shielded = scored.filter(function (s) {
          return !(s.is_occ && s.overlap_ratio < 0.60) && !(s.is_tiny && s.overlap_ratio < 0.60);
        });
        let pool = (non_shielded.length > 0) ? non_shielded : scored;
        pool.sort(function (a, b) {
          if (b.overlap_ratio !== a.overlap_ratio) return b.overlap_ratio - a.overlap_ratio;
          return b.poly_area_km2 - a.poly_area_km2;
        });
        let best = pool[0];
        //Return statement
        return {
          control_type: best.control_type,
          distance_deg: 0.0,
          name: best.name,
          overlap_ratio: Number(best.overlap_ratio.toFixed(6)),
          parent: best.parent,
          state_id: best.state_id
        };
      }

      //Coastal / micro-island proximity fallback
      let radii = [0.15];
      if (arg2_is_island || g_area_km2 < 1200.0) radii.push(0.50);
      if (arg3_allow_remote) radii.push(1.50);

      for (let ri = 0; ri < radii.length; ri++) {
        let rad = radii[ri];
        let near = this.queryActiveCandidates(geom, ts, rad);
        let near_scored = [];
        for (let i = 0; i < near.length; i++) {
          let [iv, poly] = near[i];
          let sid = parseInt(iv.state_id, 10);
          if (excl.has(sid)) continue;
          let dist = await GeosFramework.distance(geom, poly);
          if (dist <= rad) {
            near_scored.push({
              control_type: iv.control_type,
              distance_deg: dist,
              is_occ: isOccupationPolity(iv.name, iv.control_type),
              name: iv.name,
              overlap_ratio: 0.0,
              parent: iv.parent,
              poly_area_km2: Number(iv.area_km2),
              state_id: sid
            });
          }
        }
        if (near_scored.length > 0) {
          let non_occ = near_scored.filter(function (s) { return !s.is_occ; });
          let pool = (non_occ.length > 0) ? non_occ : near_scored;
          pool.sort(function (a, b) {
            if (a.distance_deg !== b.distance_deg) return a.distance_deg - b.distance_deg;
            return b.poly_area_km2 - a.poly_area_km2;
          });
          let best = pool[0];
          //Return statement
          return {
            control_type: best.control_type,
            distance_deg: Number(best.distance_deg.toFixed(6)),
            name: best.name,
            overlap_ratio: 0.0,
            parent: best.parent,
            state_id: best.state_id
          };
        }
      }

      //Return statement
      return null;
    }

    /**
     * Returns sorted list of `[ts, match_obj]` across `[arg1_t_start, arg2_t_end)`.
     * @returns {Promise<Array<Array>>}
     */
    async expandSovereigntyTransitions (arg0_geom, arg1_t_start, arg2_t_end, arg3_is_island, arg4_allow_remote, arg5_exclude_state_ids) {
      let geom = arg0_geom;
      let t_start = Math.trunc(arg1_t_start);
      let t_end = Math.trunc(arg2_t_end);
      if (!geom || t_end <= t_start) return [];

      let excl = new Set(arg5_exclude_state_ids || []);
      let g_area = Math.max(1e-12, await GeosFramework.area(geom));
      let g_area_km2 = await approxKm2(geom);
      let rp = await GeosFramework.representativePoint(geom);
      let rp_geom = rp ? { coordinates: rp, type: "Point" } : null;
      let gb = GeosFramework.bounds(geom);

      let exact_g_idxs = this._tree.search(gb[0], gb[1], gb[2], gb[3]);
      let exact_ivs = [];
      let exact_cand_times = new Set([t_start]);
      let seen_g = new Set();

      let prep_geom = await GeosFramework.createPrepared(geom);
      try {
        for (let k = 0; k < exact_g_idxs.length; k++) {
          let g_idx = exact_g_idxs[k];
          if (seen_g.has(g_idx)) continue;
          seen_g.add(g_idx);
          let matching_ivs = [];
          let iv_idxs = this._geom_to_intervals[g_idx];
          for (let xi = 0; xi < iv_idxs.length; xi++) {
            let iv = this.intervals[iv_idxs[xi]];
            if (!excl.has(parseInt(iv.state_id, 10)) && iv.t_end > t_start && iv.t_start < t_end) {
              matching_ivs.push(iv);
            }
          }
          if (matching_ivs.length === 0) continue;
          let cand_g = this.getGeom(g_idx);
          let does_hit = prep_geom ? prep_geom.intersects(cand_g) : (await GeosFramework.intersects(geom, cand_g));
          if (!does_hit) continue;
          for (let mi = 0; mi < matching_ivs.length; mi++) {
            let iv = matching_ivs[mi];
            exact_ivs.push([iv, g_idx]);
            if (t_start < iv.t_start && iv.t_start < t_end) exact_cand_times.add(iv.t_start);
            if (t_start < iv.t_end && iv.t_end < t_end) {
              exact_cand_times.add(iv.t_end);
              if (iv.t_end + DAY_MINUTES < t_end) exact_cand_times.add(iv.t_end + DAY_MINUTES);
            }
          }
        }
      } finally {
        if (prep_geom) prep_geom.destroy();
      }

      let exact_times = Array.from(exact_cand_times).sort(function (a, b) { return a - b; });
      let rp_hit_cache = new Map();
      let inter_area_cache = new Map();
      let buf_bps = null;
      let pad = 1e-6;

      let rpHit = async (g_idx) => {
        if (!rp_hit_cache.has(g_idx)) {
          let hit = rp_geom ? await GeosFramework.contains(this.getGeom(g_idx), rp_geom) : false;
          rp_hit_cache.set(g_idx, hit);
        }
        return rp_hit_cache.get(g_idx);
      };

      let interArea = async (g_idx) => {
        if (!inter_area_cache.has(g_idx)) {
          let poly = this.getGeom(g_idx);
          if (await GeosFramework.covers(poly, geom)) {
            inter_area_cache.set(g_idx, g_area);
            return g_area;
          }
          let clipped = await GeosFramework.clipByRect(poly, gb[0] - pad, gb[1] - pad, gb[2] + pad, gb[3] + pad);
          let inter = clipped ? await GeosFramework.intersection(geom, clipped) : null;
          inter_area_cache.set(g_idx, inter ? await GeosFramework.area(inter) : 0.0);
        }
        return inter_area_cache.get(g_idx);
      };

      let getBufBps = () => {
        if (buf_bps !== null) return buf_bps;
        let rad = (arg3_is_island || arg4_allow_remote) ? 0.50 : 0.15;
        let hit_b = this._tree.search(gb[0] - rad, gb[1] - rad, gb[2] + rad, gb[3] + rad);
        let bps = new Set();
        for (let k = 0; k < hit_b.length; k++) {
          let iv_idxs = this._geom_to_intervals[hit_b[k]];
          for (let xi = 0; xi < iv_idxs.length; xi++) {
            let iv = this.intervals[iv_idxs[xi]];
            if (excl.has(parseInt(iv.state_id, 10)) || iv.t_end <= t_start || iv.t_start >= t_end) continue;
            if (t_start < iv.t_start && iv.t_start < t_end) bps.add(iv.t_start);
            if (t_start < iv.t_end && iv.t_end < t_end) {
              bps.add(iv.t_end);
              if (iv.t_end + DAY_MINUTES < t_end) bps.add(iv.t_end + DAY_MINUTES);
            }
          }
        }
        buf_bps = bps;
        return buf_bps;
      };

      let raw_matches = [];
      for (let idx = 0; idx < exact_times.length; idx++) {
        let t = exact_times[idx];
        let next_t = (idx + 1 < exact_times.length) ? exact_times[idx + 1] : t_end;
        let active_exact = exact_ivs.filter(function ([iv]) { return iv.t_start <= t && t < iv.t_end; });
        let sids = new Set(active_exact.map(function ([iv]) { return parseInt(iv.state_id, 10); }));
        let seg_match = null;

        if (sids.size === 1) {
          let hit_iv = null;
          for (let k = 0; k < active_exact.length; k++) {
            if (await rpHit(active_exact[k][1])) {
              hit_iv = active_exact[k][0];
              break;
            }
          }
          if (hit_iv) {
            seg_match = {
              control_type: hit_iv.control_type, distance_deg: 0.0, name: hit_iv.name,
              overlap_ratio: 1.0, parent: hit_iv.parent, state_id: parseInt(hit_iv.state_id, 10)
            };
          } else {
            let best_iv = null;
            let best_r = -1.0;
            let best_km2 = -1.0;
            for (let k = 0; k < active_exact.length; k++) {
              let [iv, g_idx] = active_exact[k];
              let ia = await interArea(g_idx);
              if (ia > 0.0) {
                let r = ia/g_area;
                let km2 = Number(iv.area_km2);
                if (r > best_r || (r === best_r && km2 > best_km2)) {
                  best_r = r;
                  best_km2 = km2;
                  best_iv = iv;
                }
              }
            }
            if (best_iv) {
              seg_match = {
                control_type: best_iv.control_type, distance_deg: 0.0, name: best_iv.name,
                overlap_ratio: Number(best_r.toFixed(6)), parent: best_iv.parent, state_id: parseInt(best_iv.state_id, 10)
              };
            }
          }
        } else if (sids.size >= 2) {
          let scored = [];
          for (let k = 0; k < active_exact.length; k++) {
            let [iv, g_idx] = active_exact[k];
            let ia = await interArea(g_idx);
            if (ia <= 0.0) continue;
            let r = ia/g_area;
            let p_km2 = Number(iv.area_km2);
            scored.push({
              control_type: iv.control_type,
              is_occ: isOccupationPolity(iv.name, iv.control_type),
              is_tiny: (p_km2 < 50.0) && (g_area_km2 > 100.0),
              name: iv.name,
              overlap_ratio: r,
              parent: iv.parent,
              poly_area_km2: p_km2,
              state_id: parseInt(iv.state_id, 10)
            });
          }
          if (scored.length > 0) {
            let non_shielded = scored.filter(function (s) {
              return !(s.is_occ && s.overlap_ratio < 0.60) && !(s.is_tiny && s.overlap_ratio < 0.60);
            });
            let pool = (non_shielded.length > 0) ? non_shielded : scored;
            pool.sort(function (a, b) {
              if (b.overlap_ratio !== a.overlap_ratio) return b.overlap_ratio - a.overlap_ratio;
              return b.poly_area_km2 - a.poly_area_km2;
            });
            let best = pool[0];
            seg_match = {
              control_type: best.control_type, distance_deg: 0.0, name: best.name,
              overlap_ratio: Number(best.overlap_ratio.toFixed(6)), parent: best.parent, state_id: best.state_id
            };
          }
        }

        if (seg_match) {
          raw_matches.push([t, seg_match]);
        } else {
          let bps = getBufBps();
          let seg_times_set = new Set([t]);
          for (let bp of bps) if (t < bp && bp < next_t) seg_times_set.add(bp);
          let seg_times = Array.from(seg_times_set).sort(function (a, b) { return a - b; });
          for (let si = 0; si < seg_times.length; si++) {
            let t_p = seg_times[si];
            let m = await this.matchPolity(geom, t_p, arg3_is_island, arg4_allow_remote, arg5_exclude_state_ids);
            raw_matches.push([t_p, m]);
          }
        }
      }

      let bridged = [];
      for (let i = 0; i < raw_matches.length; i++) {
        let [t, m] = raw_matches[i];
        if (!m && i + 1 < raw_matches.length) {
          let [next_t, next_m] = raw_matches[i + 1];
          if (next_m && (next_t - t) <= 30*DAY_MINUTES) continue;
        }
        bridged.push([t, m]);
      }

      let out = [];
      let last_sid = null;
      for (let i = 0; i < bridged.length; i++) {
        let [t, m] = bridged[i];
        if (!m) continue;
        if (m.state_id !== last_sid) {
          out.push([t, m]);
          last_sid = m.state_id;
        }
      }

      //Return statement
      return out;
    }

    /**
     * Checks whether `arg0_geom` at `arg1_ts` duplicates an `atlas_defacto` entity `1:1`.
     * @returns {Promise<Array>} `[is_dup, state_id, name, iou]`
     */
    async checkSovereignDuplicate (arg0_geom, arg1_ts, arg2_iou_thresh) {
      let geom = arg0_geom;
      let iou_thresh = (arg2_iou_thresh !== undefined) ? arg2_iou_thresh : 0.85;
      if (!geom) return [false, null, null, 0.0];
      let g_area = await GeosFramework.area(geom);
      if (g_area <= 0.0) return [false, null, null, 0.0];

      let cands = this.queryActiveCandidates(geom, Math.trunc(arg1_ts), 0.0);
      let best_iou = 0.0;
      let best_iv = null;
      for (let i = 0; i < cands.length; i++) {
        let [iv, poly] = cands[i];
        let p_area = await GeosFramework.area(poly);
        if (Math.min(g_area, p_area)/Math.max(g_area, p_area) < iou_thresh*0.75) continue;
        let inter_g = await GeosFramework.intersection(geom, poly);
        let inter = inter_g ? await GeosFramework.area(inter_g) : 0.0;
        let union = g_area + p_area - inter;
        let iou = (union > 0) ? (inter/union) : 0.0;
        if (iou > best_iou) {
          best_iou = iou;
          best_iv = iv;
        }
      }
      if (best_iv && best_iou >= iou_thresh) {
        //Return statement
        return [true, parseInt(best_iv.state_id, 10), best_iv.name, Number(best_iou.toFixed(4))];
      }
      //Return statement
      return [false, null, null, Number(best_iou.toFixed(4))];
    }
  }

  /**
   * Streams `saves/atlas_defacto.naissance` and builds `cache/defacto_index.wkb.json.gz`.
   * @param {boolean} [arg0_force=false]
   * @returns {Promise<DefactoIndex>}
   */
  let buildDefactoIndex = async function (arg0_force) {
    fs.mkdirSync(CACHE_DIR, { recursive: true });
    if (!arg0_force && fs.existsSync(INDEX_CACHE_GZ)) {
      if (fs.statSync(INDEX_CACHE_GZ).mtimeMs >= fs.statSync(DEFACTO_PATH).mtimeMs) {
        //Return statement
        return DefactoIndex.load(INDEX_CACHE_GZ);
      }
    }

    let t0 = Date.now();
    console.log(`[A_build_defacto_index] Streaming ${DEFACTO_PATH}...`);
    let raw_hash_to_idx = new Map();
    let wkb_to_idx = new Map();
    let geoms_bbox = [];
    let geoms_wkb_b64 = [];
    let geoms_km2 = [];
    let intervals = [];
    let polities = [];
    let entity_count = 0;
    let invalid_repaired = 0;
    let dropped_empty = 0;

    let rl = readline.createInterface({
      crlfDelay: Infinity,
      input: fs.createReadStream(DEFACTO_PATH, { encoding: "utf8" })
    });
    for await (let line of rl) {
      let s = line.trim();
      if (!s || s === "{" || s === "}" || !s.startsWith("\"") || s.startsWith("\"map_settings\":")) continue;
      if (s.endsWith(",")) s = s.slice(0, -1);
      let colon_idx = s.indexOf("\":");
      if (colon_idx < 2) continue;
      let ent_key = s.slice(1, colon_idx);
      let ent;
      try { ent = JSON.parse(s.slice(colon_idx + 2)); } catch (e) { continue; }
      if (!ent || typeof ent !== "object" || ent.class_name !== "GeometryPolygon") continue;

      entity_count++;
      if (entity_count%500 === 0) {
        console.log(`  [A_build_defacto_index] Processed ${entity_count} entities, unique_geoms=${geoms_wkb_b64.length} (${((Date.now() - t0)/1000.0).toFixed(1)}s)`);
      }
      let hist = ent.history || {};
      if (typeof hist === "string") hist = JSON.parse(hist);
      if (hist && typeof hist === "object" && hist.keyframes) hist = hist.keyframes;
      if (!hist || typeof hist !== "object") continue;

      let kfs = Object.entries(hist).map(function ([ts_s, val]) { return [parseInt(ts_s, 10), val]; })
        .sort(function (a, b) { return a[0] - b[0]; });
      if (kfs.length === 0) continue;

      let cur_geom_idx = null;
      let cur_props = {};
      let ent_intervals = [];
      let all_names = [];
      let first_ts = kfs[0][0];
      let last_ts = kfs[kfs.length - 1][0];

      for (let i = 0; i < kfs.length; i++) {
        let [ts, val] = kfs[i];
        if (!Array.isArray(val)) continue;
        let next_ts = (i + 1 < kfs.length) ? kfs[i + 1][0] : INF_TS;

        if (val.length > 0) {
          let g_slot = val[0];
          if (g_slot === null || g_slot === "null") {
            cur_geom_idx = null;
          } else if (g_slot !== "undefined") {
            let raw_g = extractRawGeojson(g_slot);
            if (raw_g) {
              let raw_h = crypto.createHash("sha256").update(JSON.stringify(raw_g)).digest("hex").slice(0, 32);
              if (raw_hash_to_idx.has(raw_h)) {
                let c_idx = raw_hash_to_idx.get(raw_h);
                cur_geom_idx = (c_idx >= 0) ? c_idx : null;
              } else {
                let sg_s = await GeosFramework.simplify(raw_g, 0.002, false);
                let rg = sg_s ? await GeosFramework.repairPolygonal(sg_s) : null;
                if (!rg) rg = await GeosFramework.repairPolygonal(raw_g);
                if (rg) {
                  let wkb = await GeosFramework.geojsonToWkb(rg);
                  let wkb_hash = crypto.createHash("sha256").update(wkb).digest("hex").slice(0, 32);
                  let g_idx = wkb_to_idx.get(wkb_hash);
                  if (g_idx === undefined) {
                    g_idx = geoms_wkb_b64.length;
                    wkb_to_idx.set(wkb_hash, g_idx);
                    geoms_wkb_b64.push(wkb.toString("base64"));
                    geoms_bbox.push(GeosFramework.bounds(rg) || [0, 0, 0, 0]);
                    geoms_km2.push(await approxKm2(rg));
                  }
                  raw_hash_to_idx.set(raw_h, g_idx);
                  cur_geom_idx = g_idx;
                } else {
                  raw_hash_to_idx.set(raw_h, -1);
                  cur_geom_idx = null;
                  dropped_empty++;
                }
              }
            }
          }
        }

        if (val.length > 2 && val[2] && typeof val[2] === "object") {
          Object.assign(cur_props, val[2]);
          if (val[2].name && !all_names.includes(val[2].name)) all_names.push(val[2].name);
        }

        let is_hidden = Boolean(cur_props.hidden);
        if (cur_geom_idx !== null && !is_hidden && next_ts > ts) {
          let sid = parseInt(cur_props.state_id || ent.id || ent_key, 10);
          let nm = String(cur_props.name || `Polity ${sid}`);
          let parent = cur_props.parent !== undefined ? cur_props.parent : null;
          let ct = cur_props.control_type !== undefined ? cur_props.control_type : null;
          let prev = ent_intervals[ent_intervals.length - 1];
          if (prev && prev.t_end === ts && prev.geom_idx === cur_geom_idx && prev.state_id === sid &&
              prev.name === nm && prev.parent === parent && prev.control_type === ct) {
            prev.t_end = next_ts;
          } else {
            ent_intervals.push({
              area_km2: geoms_km2[cur_geom_idx],
              control_type: ct,
              geom_idx: cur_geom_idx,
              name: nm,
              parent: parent,
              state_id: sid,
              t_end: next_ts,
              t_start: ts
            });
          }
        }
      }

      intervals.push(...ent_intervals);
      polities.push({
        control_type: cur_props.control_type !== undefined ? cur_props.control_type : null,
        first_ts: first_ts,
        intervals: ent_intervals.length,
        last_ts: last_ts,
        names: all_names,
        parent: cur_props.parent !== undefined ? cur_props.parent : null,
        state_id: parseInt(cur_props.state_id || ent.id || ent_key, 10)
      });
    }

    let tmp_gz = `${INDEX_CACHE_GZ}.tmp_${process.pid}`;
    let gz = zlib.createGzip({ level: 1 });
    let ws = fs.createWriteStream(tmp_gz);
    let writeDone = new Promise(function (resolve, reject) {
      ws.on("finish", resolve);
      ws.on("error", reject);
      gz.on("error", reject);
    });
    gz.pipe(ws);
    let writeLine = async function (arg0_str) {
      if (!gz.write(arg0_str)) {
        await new Promise(function (resolve) { gz.once("drain", resolve); });
      }
    };
    await writeLine(`${JSON.stringify({ geoms_bbox: geoms_bbox, intervals: intervals, kind: "meta", polities: polities })}\n`);
    for (let i = 0; i < geoms_wkb_b64.length; i += 250) {
      await writeLine(`${JSON.stringify({ items: geoms_wkb_b64.slice(i, i + 250), kind: "wkb_batch" })}\n`);
    }
    gz.end();
    await writeDone;
    fs.renameSync(tmp_gz, INDEX_CACHE_GZ);
    fs.writeFileSync(POLITY_TABLE_JSON, JSON.stringify({
      entity_count: entity_count,
      interval_count: intervals.length,
      polities: polities,
      unique_geoms: geoms_wkb_b64.length
    }, null, 2), "utf8");

    console.log(
      `[A_build_defacto_index] Built in ${((Date.now() - t0)/1000.0).toFixed(1)}s: ` +
      `entities=${entity_count}, unique_geoms=${geoms_wkb_b64.length}, intervals=${intervals.length}, ` +
      `repaired=${invalid_repaired}, dropped_empty=${dropped_empty}`
    );

    //Return statement
    return new DefactoIndex(geoms_wkb_b64, intervals, polities, geoms_bbox);
  };

  let verifyIndex = async function () {
    let idx = await buildDefactoIndex(false);
    assert.equal(idx.polities.length, 7835, `Expected 7835 polities, got ${idx.polities.length}`);
    let probes = [
      ["Beijing_1820", 116.40, 39.90, 1820, "Qing"],
      ["Moscow_1856", 37.60, 55.75, 1856, "Russian Empire"],
      ["Paris_1789", 2.35, 48.85, 1789, "France"],
      ["Istanbul_1600", 28.97, 41.00, 1600, "Ottoman"],
      ["Sydney_1920", 151.20, -33.86, 1920, "Australia"],
      ["Tonga_2020", -175.20, -21.15, 2020, "Tonga"]
    ];
    let failures = 0;
    for (let i = 0; i < probes.length; i++) {
      let [label, lon, lat, yr, expected] = probes[i];
      let box_g = GeosFramework.makeBox(lon - 0.25, lat - 0.25, lon + 0.25, lat + 0.25);
      let ts = uf_time.dateToTs(yr, 7, 1);
      let m = await idx.matchPolity(box_g, ts, label.includes("Tonga"), label.includes("Tonga"));
      let ok = Boolean(m && m.name.toLowerCase().includes(expected.toLowerCase()));
      console.log(`  [${ok ? "PASS" : "FAIL"}] ${label.padEnd(16, " ")} -> ${JSON.stringify(m)}`);
      if (!ok) failures++;
    }
    assert.equal(failures, 0, `${failures} probe(s) failed!`);
    console.log(`VERIFIED: ${idx.polities.length}/7835 entities indexed; ${probes.length}/${probes.length} probes passed`);
  };

  if (typeof global !== "undefined") global.DefactoIndex = DefactoIndex;
  if (typeof module !== "undefined" && module.exports) {
    module.exports = { approxKm2, buildDefactoIndex, DefactoIndex, extractPolygonal, repairGeom, verifyIndex };
  }
  if (require.main === module) {
    (async function () {
      if (process.argv.includes("--rebuild")) await buildDefactoIndex(true);
      if (process.argv.includes("--verify")) await verifyIndex();
    })().catch(function (err) {
      console.error(err);
      process.exit(1);
    });
  }
}
