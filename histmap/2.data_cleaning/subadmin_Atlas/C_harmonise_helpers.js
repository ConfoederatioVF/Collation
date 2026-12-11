//Import modules
let crypto = require("node:crypto");
let fs = require("node:fs");
let path = require("node:path");
let GeosFramework = require(path.resolve(__dirname, "../../../UF/js/geospatiale/geos_framework.js"));
let sc = require(path.join(__dirname, "subadmin_common.js"));
let { DAY_MINUTES, uf_time } = require(path.join(__dirname, "uf_time.js"));

//Initialise constants
let CHUNKS_DIR = path.join(__dirname, "cache/chunks");
let CHUNK_MANIFEST_JSON = path.join(CHUNKS_DIR, "chunk_manifest.json");
let CHUNK_SCHEMA_VERSION = 4;
let GLOBAL_SOURCES_JSON = path.join(CHUNKS_DIR, "subadmin_global_sources.json");
let SEAM_REPORT_JSON = path.join(sc.REPORTS_DIR, "seam_harmonisation_report.json");
let SVEA_ROOT = path.resolve(__dirname, "../../..");

//Initialise functions
{
  let harmonise_helpers = {
    CHUNK_MANIFEST_JSON,
    CHUNKS_DIR,
    CHUNK_SCHEMA_VERSION,
    GLOBAL_SOURCES_JSON,
    SEAM_REPORT_JSON,

    /**
     * Normalises unit names for cross-region split matching.
     * @param {string} arg0_name
     * @returns {string}
     */
    normUnitName (arg0_name) {
      let s = String(arg0_name || "").normalize("NFKD").replace(/[\u0300-\u036f]/g, "");
      s = s.toLowerCase().trim().replace(/\([^)]*\)/g, "").replace(/[^a-z0-9]+/g, " ").trim();
      //Return statement
      return s;
    },

    /**
     * Reads `spatial_reference` from `atlas_defacto.naissance` and builds chunk `map_settings`.
     * @returns {Object}
     */
    extractMapSettingsFast () {
      let defacto_path = path.join(SVEA_ROOT, "saves/atlas_defacto.naissance");
      let default_res = [
        156543.03392804097, 78271.51696402048, 39135.75848201024, 19567.87924100512,
        9783.93962050256, 4891.96981025128, 2445.98490512564, 1222.99245256282,
        611.49622628141, 305.748113140705, 152.8740565703525, 76.43702828517625,
        38.21851414258813, 19.109257071294063, 9.554628535647032, 4.777314267823516,
        2.388657133911758, 1.194328566955879, 0.5971642834779395, 0.29858214173896974,
        0.14929107086948487, 0.07464553543474244, 0.03732276771737122
      ];
      let spatial_ref = {
        fullExtent: {
          bottom: -20037508.342789244,
          left: -20037508.342789244,
          right: 20037508.342789244,
          top: 20037508.342789244
        },
        projection: "EPSG:3857",
        resolutions: default_res
      };
      if (fs.existsSync(defacto_path)) {
        try {
          let fd = fs.openSync(defacto_path, "r");
          let buf = Buffer.allocUnsafe(65536);
          let n_read = fs.readSync(fd, buf, 0, buf.length, 0);
          fs.closeSync(fd);
          let head = buf.subarray(0, n_read).toString("utf8");
          let m_idx = head.indexOf("\"map_settings\":");
          if (m_idx !== -1) {
            let start = head.indexOf("{", m_idx);
            let depth = 0;
            let end = -1;
            let in_str = false;
            for (let i = start; i < head.length; i++) {
              let ch = head[i];
              if (ch === "\"" && head[i - 1] !== "\\") in_str = !in_str;
              if (!in_str) {
                if (ch === "{") depth++;
                else if (ch === "}") {
                  depth--;
                  if (depth === 0) { end = i + 1; break; }
                }
              }
            }
            if (end !== -1) {
              let parsed = JSON.parse(head.slice(start, end));
              if (parsed && parsed.spatial_reference) spatial_ref = parsed.spatial_reference;
            }
          }
        } catch (e) {}
      }

      //Return statement
      return {
        date: JSON.stringify({ year: 2026, month: 1, day: 1, hour: 0, minute: 0 }),
        settings: { autoload_last_date: true },
        spatial_reference: spatial_ref
      };
    },

    /**
     * Merges two optional `[minx, miny, maxx, maxy]` bounding boxes.
     */
    mergeBbox (arg0_b1, arg1_b2) {
      if (!arg0_b1) return arg1_b2;
      if (!arg1_b2) return arg0_b1;
      //Return statement
      return [
        Math.min(arg0_b1[0], arg1_b2[0]),
        Math.min(arg0_b1[1], arg1_b2[1]),
        Math.max(arg0_b1[2], arg1_b2[2]),
        Math.max(arg0_b1[3], arg1_b2[3])
      ];
    },

    /**
     * Splits `> 120 deg` wide MultiPolygons conservatively into up to 4 longitude-bucket bboxes.
     */
    geojsonBucketBboxes (arg0_gj) {
      if (!arg0_gj || !arg0_gj.coordinates) return [];
      if (arg0_gj.type !== "MultiPolygon") {
        let bb = GeosFramework.bounds(arg0_gj);
        return bb ? [bb] : [];
      }
      let part_bbs = [];
      let overall = null;
      for (let i = 0; i < arg0_gj.coordinates.length; i++) {
        let bb = GeosFramework.bounds({ coordinates: arg0_gj.coordinates[i], type: "Polygon" });
        if (bb) {
          part_bbs.push(bb);
          overall = this.mergeBbox(overall, bb);
        }
      }
      if (!overall) return [];
      if ((overall[2] - overall[0]) <= 120.0) return [overall];
      let buckets = new Map();
      for (let i = 0; i < part_bbs.length; i++) {
        let bb = part_bbs[i];
        let cx = 0.5*(bb[0] + bb[2]);
        let bk = (cx < -90.0) ? 0 : ((cx < 0.0) ? 1 : ((cx < 90.0) ? 2 : 3));
        buckets.set(bk, this.mergeBbox(buckets.get(bk), bb));
      }
      let keys = Array.from(buckets.keys()).sort(function (a, b) { return a - b; });
      //Return statement
      return keys.map(function (k) { return buckets.get(k); });
    },

    /**
     * Reduces a timeline's bbox list to `[overall, bucket_list]`.
     */
    collapseBucketBboxes (arg0_bbs) {
      if (!arg0_bbs || arg0_bbs.length === 0) return [null, []];
      let overall = null;
      for (let i = 0; i < arg0_bbs.length; i++) overall = this.mergeBbox(overall, arg0_bbs[i]);
      if (!overall) return [null, []];
      if ((overall[2] - overall[0]) <= 120.0) return [overall, [overall]];
      let buckets = new Map();
      for (let i = 0; i < arg0_bbs.length; i++) {
        let bb = arg0_bbs[i];
        let cx = 0.5*(bb[0] + bb[2]);
        let bk = (cx < -90.0) ? 0 : ((cx < 0.0) ? 1 : ((cx < 90.0) ? 2 : 3));
        buckets.set(bk, this.mergeBbox(buckets.get(bk), bb));
      }
      let keys = Array.from(buckets.keys()).sort(function (a, b) { return a - b; });
      //Return statement
      return [overall, keys.map(function (k) { return buckets.get(k); })];
    },

    /**
     * Returns `[t_min, t_max]` across active intervals of a timeline.
     */
    computeTimelineSpan (arg0_tl) {
      if (!arg0_tl || arg0_tl.length === 0) return [0, 0];
      let tl = arg0_tl.slice().sort(function (a, b) { return Math.trunc(a.ts) - Math.trunc(b.ts); });
      let t_min = null;
      let t_max = null;
      let default_end = uf_time.dateToTs(2026, 1, 2);
      for (let i = 0; i < tl.length; i++) {
        let ev = tl[i];
        if (!ev.geom) continue;
        let ts = Math.trunc(ev.ts);
        let t_end = (i + 1 < tl.length) ? Math.trunc(tl[i + 1].ts) : default_end;
        if (t_min === null || ts < t_min) t_min = ts;
        if (t_max === null || t_end > t_max) t_max = t_end;
      }
      if (t_min === null || t_max === null) return [0, 0];
      //Return statement
      return [t_min, t_max];
    },

    splitAtomicCitations (arg0_raw_source) {
      let cleaned = sc.cleanSourceString(arg0_raw_source);
      if (!cleaned) return [];
      return cleaned.split(";").map(function (p) { return p.trim(); }).filter(Boolean);
    },

    compressSourceStr (arg0_source, arg1_cit_to_id, arg2_used_ids) {
      let cits = this.splitAtomicCitations(arg0_source);
      if (cits.length === 0) return "";
      let id_nums = [];
      let seen = new Set();
      for (let i = 0; i < cits.length; i++) {
        let sid = arg1_cit_to_id.get(cits[i]);
        if (sid && !seen.has(sid)) {
          seen.add(sid);
          id_nums.push(parseInt(sid, 10));
          if (arg2_used_ids) arg2_used_ids.add(sid);
        }
      }
      id_nums.sort(function (a, b) { return a - b; });
      //Return statement
      return id_nums.join(";");
    },

    /**
     * Converts a shard record's timeline events into explicit interval objects.
     */
    async materialiseIntervals (arg0_record) {
      let tl = (arg0_record.timeline || []).slice().sort(function (a, b) { return Math.trunc(a.ts) - Math.trunc(b.ts); });
      let intervals = [];
      let last_gj = null;
      let default_end = uf_time.dateToTs(2026, 1, 2);

      for (let i = 0; i < tl.length; i++) {
        let ev = tl[i];
        let ts = Math.trunc(ev.ts);
        let next_ts = (i + 1 < tl.length) ? Math.trunc(tl[i + 1].ts) : default_end;
        if (!ev.geom) continue;
        let gj = (ev.geom === "SAME") ? last_gj : ev.geom;
        last_gj = gj;
        let sg = await GeosFramework.repairPolygonal(gj);
        if (!sg) continue;
        intervals.push({
          adm_level: parseInt(ev.adm_level, 10),
          endonym: String(ev.endonym),
          geom: sg,
          name: String(ev.name),
          source: sc.cleanSourceString(ev.source),
          state_id: parseInt(ev.state_id, 10),
          t_end: next_ts,
          t_start: ts
        });
      }
      //Return statement
      return intervals;
    },

    timelineToSnapshotsFast (arg0_record) {
      let tl = (arg0_record.timeline || []).slice().sort(function (a, b) { return Math.trunc(a.ts) - Math.trunc(b.ts); });
      let snapshots = [];
      let last_gj = null;
      for (let i = 0; i < tl.length; i++) {
        let ev = tl[i];
        let ts = Math.trunc(ev.ts);
        if (!ev.geom) {
          if (snapshots.length > 0 && snapshots[snapshots.length - 1][1] !== null) {
            snapshots.push([ts, null, null]);
          }
          continue;
        }
        let gj = (ev.geom === "SAME") ? last_gj : ev.geom;
        last_gj = gj;
        if (!gj) continue;
        snapshots.push([
          ts,
          gj,
          {
            adm_level: parseInt(ev.adm_level, 10),
            endonym: String(ev.endonym),
            name: String(ev.name),
            source: sc.cleanSourceString(ev.source),
            state_id: parseInt(ev.state_id, 10)
          }
        ]);
      }
      if (!snapshots.some(function (s) { return s[1] !== null; })) return [];
      //Return statement
      return snapshots;
    },

    intervalsToSnapshots (arg0_ivs) {
      if (!arg0_ivs || arg0_ivs.length === 0) return [];
      let sorted = arg0_ivs.slice().sort(function (a, b) {
        if (Math.trunc(a.t_start) !== Math.trunc(b.t_start)) return Math.trunc(a.t_start) - Math.trunc(b.t_start);
        return Math.trunc(a.t_end) - Math.trunc(b.t_end);
      });
      let snapshots = [];
      let last_end = null;
      for (let i = 0; i < sorted.length; i++) {
        let iv = sorted[i];
        if (last_end !== null && iv.t_start > last_end + 30*1440 && snapshots.length > 0) {
          snapshots.push([Math.trunc(last_end), null, null]);
        }
        let gj = sc.geomToCleanGeojson(iv.geom, 4);
        if (!gj) continue;
        snapshots.push([
          Math.trunc(iv.t_start),
          gj,
          {
            adm_level: parseInt(iv.adm_level, 10),
            endonym: String(iv.endonym),
            name: String(iv.name),
            source: sc.cleanSourceString(iv.source),
            state_id: parseInt(iv.state_id, 10)
          }
        ]);
        last_end = Math.trunc(iv.t_end);
      }
      let ts_2026 = uf_time.dateToTs(2026, 1, 1);
      if (snapshots.length > 0 && last_end !== null && last_end < ts_2026) {
        snapshots.push([Math.trunc(last_end), null, null]);
      }
      if (!snapshots.some(function (s) { return s[1] !== null; })) return [];
      //Return statement
      return snapshots;
    },

    /**
     * Reads one JSONL record at exact `(offset, length)` using a cached file descriptor map.
     * @alias harmonise_helpers.readRecordAt
     */
    readRecordAt (arg0_handles, arg1_path, arg2_offset, arg3_length) {
      let fh = arg0_handles.get(arg1_path);
      if (fh === undefined) {
        fh = fs.openSync(arg1_path, "r");
        arg0_handles.set(arg1_path, fh);
      }
      let buf = Buffer.allocUnsafe(arg3_length);
      fs.readSync(fh, buf, 0, arg3_length, arg2_offset);
      //Return statement
      return JSON.parse(buf.toString("utf8"));
    },

    /**
     * Streams a regional JSONL shard into compact offset/bbox/time index entries + atomic citation registry.
     * @alias harmonise_helpers.indexShardFile
     */
    indexShardFile (arg0_reg, arg1_path) {
      let reg = arg0_reg;
      let sp = arg1_path;
      let h = crypto.createHash("sha256");
      let seen_line_hashes = new Set();
      let entries = [];
      let reg_cits = new Set();

      let fd = fs.openSync(sp, "r");
      let chunk_size = 4*1024*1024;
      let buf = Buffer.allocUnsafe(chunk_size);
      let leftover = Buffer.alloc(0);
      let file_offset = 0;

      try {
        let bytes_read = 0;
        let self = this;
        let processLine = function (arg0_raw_buf, arg1_line_offset) {
          h.update(arg0_raw_buf);
          let s = arg0_raw_buf.toString("utf8").trim();
          if (!s) return;
          let lh = crypto.createHash("sha256").update(s, "utf8").digest("base64");
          if (seen_line_hashes.has(lh)) return;
          seen_line_hashes.add(lh);

          let rec = JSON.parse(s);
          let tl = rec.timeline || [];
          let raw_bbs = [];
          let first_act = null;
          let active_lvls = new Set();

          for (let i = 0; i < tl.length; i++) {
            let ev = tl[i];
            let g = ev.geom;
            if (!g) continue;
            if (first_act === null) first_act = ev;
            if (ev.adm_level !== undefined && ev.adm_level !== null) active_lvls.add(parseInt(ev.adm_level, 10));
            if (ev.source) {
              let cits = self.splitAtomicCitations(ev.source);
              for (let x = 0; x < cits.length; x++) reg_cits.add(cits[x]);
            }
            if (typeof g === "object") {
              let bbs = self.geojsonBucketBboxes(g);
              for (let x = 0; x < bbs.length; x++) raw_bbs.push(bbs[x]);
            }
          }

          let [bbox, bboxes] = self.collapseBucketBboxes(raw_bbs);
          let [t_min, t_max] = self.computeTimelineSpan(tl);
          let sig = null;
          if (first_act !== null) {
            sig = `${parseInt(first_act.state_id, 10)}|${parseInt(first_act.adm_level, 10)}|${self.normUnitName(first_act.name)}`;
          }
          entries.push({
            active_adm_levels: Array.from(active_lvls).sort(function (a, b) { return a - b; }),
            adm_level: parseInt(rec.adm_level, 10),
            bbox: bbox,
            bboxes: bboxes,
            cross_region_key: rec.cross_region_key,
            entity_uid: rec.entity_uid,
            length: arg0_raw_buf.length,
            offset: arg1_line_offset,
            path: sp,
            region: rec.region,
            sig: sig,
            t_max: t_max,
            t_min: t_min
          });
        };

        while ((bytes_read = fs.readSync(fd, buf, 0, chunk_size, null)) > 0) {
          let combined = leftover.length > 0 ? Buffer.concat([leftover, buf.subarray(0, bytes_read)]) : buf.subarray(0, bytes_read);
          let start = 0;
          let nl = combined.indexOf(10, start);
          while (nl !== -1) {
            let raw_line = combined.subarray(start, nl + 1);
            processLine(raw_line, file_offset);
            file_offset += raw_line.length;
            start = nl + 1;
            nl = combined.indexOf(10, start);
          }
          leftover = combined.subarray(start).length > 0 ? Buffer.from(combined.subarray(start)) : Buffer.alloc(0);
        }
        if (leftover.length > 0) processLine(leftover, file_offset);
      } finally {
        fs.closeSync(fd);
      }

      //Return statement
      return {
        digest: h.digest("hex"),
        entries: entries,
        reg: reg,
        reg_cits: Array.from(reg_cits).sort()
      };
    },

    /**
     * Merges multiple cross-region fragments of the same division over all unioned breakpoints.
     * @alias harmonise_helpers.mergeEntityGroup
     */
    async mergeEntityGroup (arg0_members, arg1_z_map, arg2_defacto_idx) {
      let members = arg0_members.slice().sort(function (a, b) {
        return (arg1_z_map.get(b.region) || 0) - (arg1_z_map.get(a.region) || 0);
      });
      let all_ivs = [];
      let bp_set = new Set();
      for (let i = 0; i < members.length; i++) {
        let ivs = await this.materialiseIntervals(members[i]);
        all_ivs.push([members[i], ivs]);
        for (let x = 0; x < ivs.length; x++) {
          bp_set.add(ivs[x].t_start);
          bp_set.add(ivs[x].t_end);
        }
      }
      let breakpoints = Array.from(bp_set).sort(function (a, b) { return a - b; });
      if (breakpoints.length < 2) return null;

      let is_island = members.some(function (m) { return Boolean(m.is_island); });
      let allow_rem = members.some(function (m) { return Boolean(m.allow_remote_polity); });
      let primary = members[0];
      let merged_events = [];
      let last_end = null;

      for (let i = 0; i < breakpoints.length - 1; i++) {
        let t0 = breakpoints[i];
        let t1 = breakpoints[i + 1];
        if (t1 <= t0) continue;

        let active_parts = [];
        for (let m_i = 0; m_i < all_ivs.length; m_i++) {
          let ivs = all_ivs[m_i][1];
          for (let iv_i = 0; iv_i < ivs.length; iv_i++) {
            let iv = ivs[iv_i];
            if (iv.t_start <= t0 && t1 <= iv.t_end) {
              active_parts.push(iv);
              break;
            }
          }
        }
        if (active_parts.length === 0) {
          if (merged_events.length > 0 && last_end !== null && last_end <= t0) {
            merged_events.push({ geom: null, ts: t0 });
          }
          continue;
        }
        if (last_end !== null && t0 > last_end + 30*DAY_MINUTES && merged_events.length > 0) {
          merged_events.push({ geom: null, ts: last_end });
        }

        let u_raw = await GeosFramework.unionGeoms(active_parts.map(function (iv) { return iv.geom; }));
        let u_geom = u_raw ? await sc.repairAndNormaliseGeom(u_raw) : null;
        if (!u_geom) continue;

        let srcs = sc.cleanSourceString(active_parts.map(function (iv) { return iv.source; }));
        let best_iv = active_parts[0];
        let sid_set = new Set(active_parts.map(function (iv) { return iv.state_id; }));
        let sid = best_iv.state_id;
        if (sid_set.size !== 1) {
          let m_pol = await arg2_defacto_idx.matchPolity(u_geom, t0, is_island, allow_rem);
          if (m_pol) sid = parseInt(m_pol.state_id, 10);
        }

        let gj = sc.geomToCleanGeojson(u_geom, 4);
        if (!gj) continue;
        merged_events.push({
          adm_level: best_iv.adm_level,
          endonym: best_iv.endonym,
          geom: gj,
          name: best_iv.name,
          source: srcs,
          state_id: sid,
          ts: t0
        });
        last_end = t1;
      }

      let ts_2026 = uf_time.dateToTs(2026, 1, 1);
      if (merged_events.length > 0 && last_end !== null && last_end < ts_2026) {
        merged_events.push({ geom: null, ts: Math.trunc(last_end) });
      }
      if (merged_events.length === 0) return null;

      //Return statement
      return {
        adm_level: parseInt(primary.adm_level, 10),
        allow_remote_polity: allow_rem,
        entity_uid: `MERGED::${primary.entity_uid}`,
        is_island: is_island,
        merged_from: members.map(function (m) { return m.entity_uid; }),
        region: primary.region,
        source_regions: Array.from(new Set(members.map(function (m) { return m.region; }))).sort(),
        timeline: merged_events
      };
    },

    /**
     * Splits any record spanning multiple `adm_level` epochs into pure single-level records.
     * @alias harmonise_helpers.splitRecordByAdmLevel
     */
    splitRecordByAdmLevel (arg0_record) {
      let rec = arg0_record;
      let active_levels = new Set();
      let last_gj = null;
      let resolved_tl = [];
      let tl = (rec.timeline || []).slice().sort(function (a, b) { return Math.trunc(a.ts) - Math.trunc(b.ts); });

      for (let i = 0; i < tl.length; i++) {
        let ev = tl[i];
        let g = ev.geom;
        if (!g) {
          resolved_tl.push({ geom: null, ts: Math.trunc(ev.ts) });
          continue;
        }
        let gj = (g === "SAME") ? last_gj : g;
        last_gj = gj;
        if (!gj) continue;
        let lvl = parseInt(ev.adm_level, 10);
        active_levels.add(lvl);
        resolved_tl.push({
          adm_level: lvl,
          endonym: String(ev.endonym),
          geom: gj,
          name: String(ev.name),
          source: sc.cleanSourceString(ev.source),
          state_id: parseInt(ev.state_id, 10),
          ts: Math.trunc(ev.ts)
        });
      }

      if (active_levels.size === 0) return [];
      let sorted_levels = Array.from(active_levels).sort(function (a, b) { return a - b; });
      if (sorted_levels.length === 1 && sorted_levels[0] === parseInt(rec.adm_level !== undefined ? rec.adm_level : -1, 10)) {
        //Return statement
        return [rec];
      }

      let out_recs = [];
      let multi = sorted_levels.length > 1;
      for (let li = 0; li < sorted_levels.length; li++) {
        let lvl = sorted_levels[li];
        let sub_tl = [];
        let currently_active = false;
        for (let i = 0; i < resolved_tl.length; i++) {
          let ev = resolved_tl[i];
          if (ev.geom !== null && parseInt(ev.adm_level, 10) === lvl) {
            sub_tl.push(ev);
            currently_active = true;
          } else if (currently_active) {
            sub_tl.push({ geom: null, ts: Math.trunc(ev.ts) });
            currently_active = false;
          }
        }
        if (!sub_tl.some(function (e) { return e.geom !== null; })) continue;
        let sub_rec = {
          adm_level: lvl,
          allow_remote_polity: Boolean(rec.allow_remote_polity),
          entity_uid: multi ? `${rec.entity_uid}__L${lvl}` : rec.entity_uid,
          is_island: Boolean(rec.is_island),
          region: rec.region,
          source_regions: (rec.source_regions || [rec.region]).slice(),
          timeline: sub_tl
        };
        if (rec.merged_from !== undefined) sub_rec.merged_from = rec.merged_from;
        out_recs.push(sub_rec);
      }

      //Return statement
      return out_recs;
    },

    /**
     * Splits a record by `adm_level` and appends pure single-level records into `arg0_merged_pool`.
     * @alias harmonise_helpers.appendPureMemRecords
     */
    appendPureMemRecords (arg0_merged_pool, arg1_record) {
      let sub_recs = this.splitRecordByAdmLevel(arg1_record);
      for (let i = 0; i < sub_recs.length; i++) {
        let sub_rec = sub_recs[i];
        let raw_bbs = [];
        let tl = sub_rec.timeline || [];
        for (let x = 0; x < tl.length; x++) {
          if (tl[x].geom && typeof tl[x].geom === "object") {
            let bbs = this.geojsonBucketBboxes(tl[x].geom);
            for (let b = 0; b < bbs.length; b++) raw_bbs.push(bbs[b]);
          }
        }
        let [bbox, bboxes] = this.collapseBucketBboxes(raw_bbs);
        let [t_min, t_max] = this.computeTimelineSpan(tl);
        arg0_merged_pool.push({
          adm_level: parseInt(sub_rec.adm_level, 10),
          bbox: bbox,
          bboxes: bboxes,
          entity_uid: sub_rec.entity_uid,
          rec: sub_rec,
          region: sub_rec.region,
          source_regions: (sub_rec.source_regions || [sub_rec.region]).slice(),
          t_max: t_max,
          t_min: t_min
        });
      }

      //Return statement
      return sub_recs.length;
    },

    /**
     * Builds `.naissance` delta keyframes for one `(adm_level, region)` chunk atomically.
     * @alias harmonise_helpers.compileChunk
     */
    async compileChunk (arg0_task, arg1_handles) {
      let { adm_lvl, chunk_key, chunk_path, cit_to_id, map_settings, precomputed_seam_entities, reg, unclipped_items } = arg0_task;
      let tmp_path = `${chunk_path}.tmp_${process.pid}`;
      let ent_count = 0;
      let kf_count = 0;
      let layer_refs = [];
      let chunk_uids = [];
      let used_source_ids = new Set();
      let self = this;

      let compressSnaps = function (arg_snaps) {
        for (let i = 0; i < arg_snaps.length; i++) {
          let snap = arg_snaps[i];
          if (snap[2] !== null) {
            if (parseInt(snap[2].adm_level, 10) !== parseInt(adm_lvl, 10)) {
              throw new Error(`Mixed adm_level in chunk ${chunk_key}: got ${snap[2].adm_level} expected ${adm_lvl}`);
            }
            if (cit_to_id && snap[2].source) {
              snap[2].source = self.compressSourceStr(snap[2].source, cit_to_id, used_source_ids);
            }
          }
        }
      };

      let fd = fs.openSync(tmp_path, "w");
      let write_buf = [];
      let write_len = 0;
      let flushWrite = function () {
        if (write_len === 0) return;
        fs.writeSync(fd, write_buf.join(""));
        write_buf.length = 0;
        write_len = 0;
      };
      let pushWrite = function (arg0_str) {
        write_buf.push(arg0_str);
        write_len += arg0_str.length;
        if (write_len >= 4*1024*1024) flushWrite();
      };
      try {
        pushWrite("{\n");
        pushWrite(`"map_settings":${JSON.stringify(map_settings)}`);
        let next_id = 1;

        for (let i = 0; i < unclipped_items.length; i++) {
          let item = unclipped_items[i];
          let rec_i = (item.kind === "disk") ? this.readRecordAt(arg1_handles, item.path, item.offset, item.length) : item.rec;
          let u_key = item.unique_key || rec_i.entity_uid;
          let snaps = this.timelineToSnapshotsFast(rec_i);
          if (snaps.length === 0) continue;
          compressSnaps(snaps);
          let sym = { lineWidth: 1, polygonFill: sc.colorForEntity(u_key, adm_lvl) };
          let kfs = await sc.buildDeltaHistory(snaps, sym, 4);
          if (Object.keys(kfs).length === 0) continue;
          let eid = String(next_id++);
          ent_count++;
          kf_count += Object.keys(kfs).length;
          chunk_uids.push(u_key);
          layer_refs.push({ class_name: "GeometryPolygon", id: eid });
          let ent_obj = { class_name: "GeometryPolygon", history: kfs, id: eid, metadata: {}, type: "geometry" };
          pushWrite(`,\n"${eid}":${JSON.stringify(ent_obj)}`);
        }

        for (let i = 0; i < precomputed_seam_entities.length; i++) {
          let [ent_uid, snaps] = precomputed_seam_entities[i];
          if (!snaps || snaps.length === 0) continue;
          compressSnaps(snaps);
          let sym = { lineWidth: 1, polygonFill: sc.colorForEntity(ent_uid, adm_lvl) };
          let kfs = await sc.buildDeltaHistory(snaps, sym, 4);
          if (Object.keys(kfs).length === 0) continue;
          let eid = String(next_id++);
          ent_count++;
          kf_count += Object.keys(kfs).length;
          chunk_uids.push(ent_uid);
          layer_refs.push({ class_name: "GeometryPolygon", id: eid });
          let ent_obj = { class_name: "GeometryPolygon", history: kfs, id: eid, metadata: {}, type: "geometry" };
          pushWrite(`,\n"${eid}":${JSON.stringify(ent_obj)}`);
        }

        let lid = String(90000000000 + parseInt(adm_lvl, 10));
        let layer_val = {
          _type: "default",
          entities: layer_refs,
          id: lid,
          metadata: { show_layer_features: true },
          name: `${reg} — Admin Level ${adm_lvl}`,
          options: {}
        };
        let layer_obj = {
          class_name: "FeatureLayer",
          id: lid,
          metadata: { show_layer_features: true },
          type: "feature",
          value: JSON.stringify(layer_val)
        };
        pushWrite(`,\n"${lid}":${JSON.stringify(layer_obj)}\n}`);
        flushWrite();
        fs.closeSync(fd);
        fd = null;
        fs.renameSync(tmp_path, chunk_path);
      } finally {
        if (fd !== null) {
          try { fs.closeSync(fd); } catch (e) {}
        }
        if (fs.existsSync(tmp_path)) {
          try { fs.unlinkSync(tmp_path); } catch (e) {}
        }
      }

      //Return statement
      return {
        adm_level: parseInt(adm_lvl, 10),
        chunk_key: chunk_key,
        entity_count: ent_count,
        keyframe_count: kf_count,
        path: chunk_path,
        region: reg,
        uids: chunk_uids,
        used_source_ids: Array.from(used_source_ids).sort(function (a, b) { return parseInt(a, 10) - parseInt(b, 10); })
      };
    }
  };

  if (typeof module !== "undefined" && module.exports) module.exports = harmonise_helpers;
}
