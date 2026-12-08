//Import modules
let AdmZip = require("adm-zip");
let cheerio = require("cheerio");
let { XMLParser } = require("fast-xml-parser");
let fs = require("node:fs");
let path = require("node:path");
let shapefile = require("shapefile");
let XLSX = require("xlsx");
let GeosFramework = require(path.resolve(__dirname, "../../../../UF/js/geospatiale/geos_framework.js"));
let { approxKm2, DefactoIndex, repairGeom } = require(path.resolve(__dirname, "../A_build_defacto_index.js"));
let E_audit = require(path.resolve(__dirname, "../E_audit_and_spotcheck.js"));
let { ResourceGuard } = require(path.resolve(__dirname, "../resource_guard.js"));
let sc = require(path.resolve(__dirname, "../subadmin_common.js"));
let { DAY_MINUTES, uf_time } = require(path.resolve(__dirname, "../uf_time.js"));

//Initialise constants
let CONFIG_REGIONS_DIR = path.resolve(__dirname, "../config/regions");
let SVEA_ROOT = sc.SVEA_ROOT;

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

  let region_extractor_lib = {
    approxKm2: approxKm2,
    CONFIG_REGIONS_DIR: CONFIG_REGIONS_DIR,
    DAY_MINUTES: DAY_MINUTES,
    DefactoIndex: DefactoIndex,
    findStraightRuns: E_audit.findStraightRuns,
    GeosFramework: GeosFramework,
    iterOuterRings: E_audit.iterOuterRings,
    pointInGeojson: pointInGeojson,
    pointInRing: pointInRing,
    repairGeom: repairGeom,
    ResourceGuard: ResourceGuard,
    ringSignedArea: E_audit.ringSignedArea,
    sc: sc,
    SVEA_ROOT: SVEA_ROOT,
    uf_time: uf_time,

    /**
     * Shorthand wrapper around `uf_time.dateToTs`.
     * @alias region_extractor_lib.ts
     */
    ts (arg0_y, arg1_m, arg2_d) {
      let m = (arg1_m !== undefined) ? arg1_m : 1;
      let d = (arg2_d !== undefined) ? arg2_d : 1;
      //Return statement
      return uf_time.dateToTs(arg0_y, m, d);
    },

    /**
     * Loads `config/regions/<slug>_tables.json5` (returning `{}` if absent).
     * @alias region_extractor_lib.loadRegionTables
     */
    loadRegionTables (arg0_slug) {
      let p = path.join(CONFIG_REGIONS_DIR, `${String(arg0_slug).toLowerCase()}_tables.json5`);
      if (!fs.existsSync(p)) return {};
      let parsed = sc.loadJson5(p);
      //Return statement
      return (parsed && parsed.tables) ? parsed.tables : parsed;
    },

    /**
     * Loads and parses a JSON file cleanly.
     * @alias region_extractor_lib.loadJson
     */
    loadJson (arg0_path) {
      //Return statement
      return JSON.parse(fs.readFileSync(arg0_path, "utf8"));
    },

    /**
     * Repairs and unions an array of GeoJSON polygonal geometries.
     * @alias region_extractor_lib.uGeoms
     */
    async uGeoms (arg0_list) {
      let valid = [];
      for (let i = 0; i < (arg0_list || []).length; i++) {
        if (!arg0_list[i]) continue;
        let g = await repairGeom(arg0_list[i]);
        if (g) valid.push(g);
      }
      if (valid.length === 0) return null;
      if (valid.length === 1) return valid[0];
      let u = await GeosFramework.unionGeoms(valid);
      if (u) {
        let rep = await repairGeom(u);
        if (rep) return rep;
      }
      let acc = valid[0];
      for (let i = 1; i < valid.length; i++) {
        let next_u = await GeosFramework.unionGeoms([acc, valid[i]]);
        let rep_u = next_u ? await repairGeom(next_u) : null;
        if (rep_u) acc = rep_u;
      }
      //Return statement
      return acc;
    },

    /**
     * Safely intersects `arg0_geom` with `arg1_clip`.
     * @alias region_extractor_lib.clipGeom
     */
    async clipGeom (arg0_geom, arg1_clip) {
      let a = await repairGeom(arg0_geom);
      let b = await repairGeom(arg1_clip);
      if (!a || !b) return null;
      let inter = await GeosFramework.intersection(a, b);
      //Return statement
      return inter ? repairGeom(inter) : null;
    },

    /**
     * Safely subtracts `arg1_sub` from `arg0_geom`.
     * @alias region_extractor_lib.diffGeom
     */
    async diffGeom (arg0_geom, arg1_sub) {
      let a = await repairGeom(arg0_geom);
      if (!a) return null;
      let b = await repairGeom(arg1_sub);
      if (!b) return a;
      let diff = await GeosFramework.difference(a, b);
      let rep = diff ? await repairGeom(diff) : null;
      //Return statement
      return rep || a;
    },

    /**
     * Keeps polygonal components whose representative point satisfies `arg1_pred(lat, lon)`.
     * @alias region_extractor_lib.filterParts
     */
    async filterParts (arg0_geom, arg1_pred) {
      let g = await repairGeom(arg0_geom);
      if (!g) return null;
      let polys = (g.type === "Polygon") ? [g.coordinates] : (g.type === "MultiPolygon" ? g.coordinates : []);
      let kept = [];
      for (let i = 0; i < polys.length; i++) {
        let poly_g = { coordinates: polys[i], type: "Polygon" };
        let area_val = await GeosFramework.area(poly_g);
        if (area_val <= 0) continue;
        let rp = await GeosFramework.representativePoint(poly_g);
        if (rp && arg1_pred(rp[1], rp[0])) kept.push(poly_g);
      }
      //Return statement
      return this.uGeoms(kept);
    },

    /**
     * Loads GeoJSON features grouped by `arg2_prop` with optional component predicate `arg3_pred(lat, lon)`.
     * @alias region_extractor_lib.loadGeojsonByProp
     */
    async loadGeojsonByProp (arg0_dir, arg1_fn, arg2_prop, arg3_pred) {
      let fp = arg1_fn ? path.join(arg0_dir, arg1_fn) : arg0_dir;
      let feats = JSON.parse(fs.readFileSync(fp, "utf8")).features || [];
      let by_name = new Map();
      for (let i = 0; i < feats.length; i++) {
        let f = feats[i];
        let props = f.properties || {};
        let nm = String(props[arg2_prop] !== undefined && props[arg2_prop] !== null ? props[arg2_prop] : "").trim();
        if (!nm || !f.geometry) continue;
        let g = await repairGeom(f.geometry);
        if (!g) continue;
        if (arg3_pred) {
          g = await this.filterParts(g, arg3_pred);
          if (!g) continue;
        }
        if (!by_name.has(nm)) by_name.set(nm, []);
        by_name.get(nm).push(g);
      }
      let out = {};
      for (let [nm, list] of by_name.entries()) {
        let u = await this.uGeoms(list);
        if (u) out[nm] = u;
      }
      //Return statement
      return out;
    },

    /**
     * Loads raw GeoJSON properties paired with repaired geometries `[props, geom]`.
     * @alias region_extractor_lib.loadGeojsonFeatures
     */
    async loadGeojsonFeatures (arg0_dir, arg1_fn, arg2_pred) {
      let fp = arg1_fn ? path.join(arg0_dir, arg1_fn) : arg0_dir;
      let feats = JSON.parse(fs.readFileSync(fp, "utf8")).features || [];
      let out = [];
      for (let i = 0; i < feats.length; i++) {
        let f = feats[i];
        if (!f.geometry) continue;
        let g = await repairGeom(f.geometry);
        if (!g) continue;
        if (arg2_pred) {
          g = await this.filterParts(g, arg2_pred);
          if (!g) continue;
        }
        out.push([f.properties || {}, g]);
      }
      //Return statement
      return out;
    },

    /**
     * Loads and unions all GeoJSON geometries in `arg1_fn`.
     * @alias region_extractor_lib.loadGeojsonUnion
     */
    async loadGeojsonUnion (arg0_dir, arg1_fn, arg2_pred) {
      let fp = arg1_fn ? path.join(arg0_dir, arg1_fn) : arg0_dir;
      let feats = JSON.parse(fs.readFileSync(fp, "utf8")).features || [];
      let gs = [];
      for (let i = 0; i < feats.length; i++) {
        let f = feats[i];
        if (!f.geometry) continue;
        let g = await repairGeom(f.geometry);
        if (!g) continue;
        if (arg2_pred) g = await this.filterParts(g, arg2_pred);
        if (g) gs.push(g);
      }
      //Return statement
      return this.uGeoms(gs);
    },

    /**
     * Reads all features `[properties, geom]` from a Shapefile `.shp` (and companion `.dbf`) or Buffer pair.
     * @alias region_extractor_lib.loadShapefileFeatures
     */
    async loadShapefileFeatures (arg0_shp_or_buf, arg1_dbf_or_opts, arg2_encoding) {
      let enc = arg2_encoding || "utf8";
      let opts = (typeof arg1_dbf_or_opts === "object" && !Buffer.isBuffer(arg1_dbf_or_opts)) ? arg1_dbf_or_opts : { encoding: enc };
      let dbf_arg = Buffer.isBuffer(arg1_dbf_or_opts) ? arg1_dbf_or_opts : undefined;
      let source = await shapefile.open(arg0_shp_or_buf, dbf_arg, opts);
      let out = [];
      while (true) {
        let rec = await source.read();
        if (rec.done) break;
        if (rec.value && rec.value.geometry) {
          let g = await repairGeom(rec.value.geometry);
          if (g) out.push([rec.value.properties || {}, g]);
        }
      }
      //Return statement
      return out;
    },

    /**
     * Reads a Shapefile inside a `.zip` archive (matching `.shp` suffix or exact entry prefix) -> `[props, geom][]`.
     * @alias region_extractor_lib.loadZipShapefileFeatures
     */
    async loadZipShapefileFeatures (arg0_zip_path, arg1_shp_name_regex, arg2_encoding) {
      let zip = new AdmZip(arg0_zip_path);
      let entries = zip.getEntries();
      let shp_ent = entries.find(function (e) {
        return !e.isDirectory && e.entryName.toLowerCase().endsWith(".shp")
          && (!arg1_shp_name_regex || arg1_shp_name_regex.test(e.entryName));
      });
      if (!shp_ent) return [];
      let base = shp_ent.entryName.slice(0, -4);
      let dbf_ent = entries.find(function (e) { return e.entryName.toLowerCase() === `${base.toLowerCase()}.dbf`; });
      let shp_buf = shp_ent.getData();
      let dbf_buf = dbf_ent ? dbf_ent.getData() : undefined;
      //Return statement
      return this.loadShapefileFeatures(shp_buf, dbf_buf, arg2_encoding || "utf8");
    },

    /**
     * Opens a `.zip` archive via `adm-zip`.
     * @alias region_extractor_lib.openZip
     */
    openZip (arg0_zip_path) {
      //Return statement
      return new AdmZip(arg0_zip_path);
    },

    /**
     * Queries rows synchronously from a SQLite / GeoPackage database using Node 24's built-in `node:sqlite`.
     * @alias region_extractor_lib.readSqliteRows
     */
    readSqliteRows (arg0_db_path, arg1_sql, arg2_params) {
      let { DatabaseSync } = require("node:sqlite");
      let db = new DatabaseSync(arg0_db_path, { open: true, readOnly: true });
      try {
        let stmt = db.prepare(arg1_sql);
        let rows = arg2_params ? stmt.all(...arg2_params) : stmt.all();
        //Return statement
        return rows;
      } finally {
        db.close();
      }
    },

    /**
     * Parses Excel workbooks (`.xlsx` / `.xls`) into sheet arrays via SheetJS `xlsx`.
     * @alias region_extractor_lib.readExcelSheets
     */
    readExcelSheets (arg0_path) {
      let wb = XLSX.readFile(arg0_path);
      let out = {};
      for (let i = 0; i < wb.SheetNames.length; i++) {
        let sn = wb.SheetNames[i];
        out[sn] = XLSX.utils.sheet_to_json(wb.Sheets[sn], { defval: "" });
      }
      //Return statement
      return out;
    },

    /**
     * Parses XML text into JS object via `fast-xml-parser`.
     * @alias region_extractor_lib.parseXml
     */
    parseXml (arg0_xml_text, arg1_options) {
      let parser = new XMLParser(arg1_options || { ignoreAttributes: false });
      //Return statement
      return parser.parse(arg0_xml_text);
    },

    /**
     * Loads HTML into `cheerio` DOM selector.
     * @alias region_extractor_lib.loadHtml
     */
    loadHtml (arg0_html) {
      //Return statement
      return cheerio.load(arg0_html);
    },

    /**
     * Checks if `arg1_geom` at `arg2_ts` resolves within `1.50 deg` of an active Defacto polity.
     * @alias region_extractor_lib.canLinkDefacto
     */
    async canLinkDefacto (arg0_defacto_idx, arg1_geom, arg2_ts) {
      let g = await sc.repairAndNormaliseGeom(arg1_geom);
      if (!g) return false;
      let m = await arg0_defacto_idx.matchPolity(g, arg2_ts, true, true);
      if (!m) return false;
      let near = arg0_defacto_idx.queryActiveCandidates(g, arg2_ts, 1.50);
      for (let i = 0; i < near.length; i++) {
        let [iv, poly] = near[i];
        if (parseInt(iv.state_id, 10) !== parseInt(m.state_id, 10)) continue;
        if ((await GeosFramework.intersects(g, poly)) || (await GeosFramework.distance(g, poly)) <= 1.50) return true;
      }
      //Return statement
      return false;
    },

    /**
     * Drops transient occupation `state_id`s and bridges consecutive identical civil polities.
     * @alias region_extractor_lib.stripTransientOccupations
     */
    stripTransientOccupations (arg0_tl, arg1_occ_set) {
      if (!arg0_tl || !arg1_occ_set || arg1_occ_set.size === 0) return arg0_tl;
      let out = [];
      let last_active = null;
      for (let i = 0; i < arg0_tl.length; i++) {
        let ev = arg0_tl[i];
        if (!ev.geom) {
          out.push(ev);
          last_active = null;
          continue;
        }
        let sid = ev.state_id;
        if (arg1_occ_set.has(sid)) {
          if (typeof ev.geom === "object" && last_active !== null) {
            let patched = Object.assign({}, ev, { state_id: last_active.state_id });
            out.push(patched);
            last_active = patched;
          }
          continue;
        }
        if (
          ev.geom === "SAME"
          && last_active !== null
          && last_active.state_id === sid
          && last_active.name === ev.name
          && last_active.endonym === ev.endonym
          && last_active.adm_level === ev.adm_level
          && last_active.source === ev.source
        ) {
          continue;
        }
        out.push(ev);
        last_active = ev;
      }
      //Return statement
      return out;
    },

    /**
     * Appends an entity spec object to `arg0_specs`.
     * @alias region_extractor_lib.addEntity
     */
    addEntity (arg0_specs, arg1_uid, arg2_adm_level, arg3_intervals, arg4_is_island, arg5_allow_remote, arg6_crk) {
      arg0_specs.push({
        adm_level: parseInt(arg2_adm_level, 10),
        allow_remote_polity: Boolean(arg5_allow_remote),
        cross_region_key: arg6_crk !== undefined ? arg6_crk : null,
        entity_uid: arg1_uid,
        intervals: arg3_intervals,
        is_island: Boolean(arg4_is_island)
      });
    },

    /**
     * Reprojects a WGS84-or-Xian80-GK19 GeoJSON geometry to WGS84 cleanly and repairs it.
     * @alias region_extractor_lib.reprojectXian80Geom
     */
    async reprojectXian80Geom (arg0_geom) {
      let g = arg0_geom;
      if (!g || !g.coordinates) return null;
      let bb = GeosFramework.bounds(g);
      if (bb && (bb[2] > 180.0 || bb[0] > 180.0)) {
        let a = 6378140.0;
        let f = 1.0/298.257;
        let e2 = 2.0*f - f*f;
        let ep2 = e2/(1.0 - e2);
        let e1 = (1.0 - Math.sqrt(1.0 - e2))/(1.0 + Math.sqrt(1.0 - e2));
        let mu_den = a*(1.0 - e2/4.0 - 3.0*e2*e2/64.0 - 5.0*e2*e2*e2/256.0);
        let convPt = function (pt) {
          let dx = pt[0] - 19500000.0;
          let mu = pt[1]/mu_den;
          let phi1 = (
            mu
            + (3.0*e1/2.0 - 27.0*(e1**3)/32.0)*Math.sin(2.0*mu)
            + (21.0*(e1**2)/16.0 - 55.0*(e1**4)/32.0)*Math.sin(4.0*mu)
            + (151.0*(e1**3)/96.0)*Math.sin(6.0*mu)
            + (1097.0*(e1**4)/512.0)*Math.sin(8.0*mu)
          );
          let sp = Math.sin(phi1);
          let cp = Math.cos(phi1);
          let tp = Math.tan(phi1);
          let n1 = a/Math.sqrt(1.0 - e2*sp*sp);
          let t1 = tp*tp;
          let c1 = ep2*cp*cp;
          let r1 = a*(1.0 - e2)/((1.0 - e2*sp*sp)**1.5);
          let d = dx/n1;
          let lat_r = phi1 - (n1*tp/r1)*(
            (d**2)/2.0
            - (5.0 + 3.0*t1 + 10.0*c1 - 4.0*c1*c1 - 9.0*ep2)*(d**4)/24.0
            + (61.0 + 90.0*t1 + 298.0*c1 + 45.0*t1*t1 - 252.0*ep2 - 3.0*c1*c1)*(d**6)/720.0
          );
          let lon_r = (111.0*Math.PI/180.0) + (
            d - (1.0 + 2.0*t1 + c1)*(d**3)/6.0
            + (5.0 - 2.0*c1 + 28.0*t1 - 3.0*c1*c1 + 8.0*ep2 + 24.0*t1*t1)*(d**5)/120.0
          )/cp;
          return [lon_r*180.0/Math.PI, lat_r*180.0/Math.PI];
        };
        let xform = function (c) {
          return (typeof c[0] === "number") ? convPt(c) : c.map(xform);
        };
        g = { coordinates: xform(g.coordinates), type: g.type };
      }
      //Return statement
      return repairGeom(g);
    },

    /**
     * Resolves all entity specs against `DefactoIndex`, strips occupations, and writes `shards/<REGION>.jsonl`.
     * @alias region_extractor_lib.resolveAndWriteRegionShard
     */
    async resolveAndWriteRegionShard (arg0_region, arg1_defacto_idx, arg2_specs, arg3_occ_set, arg4_exclude_sov_self) {
      let reg = String(arg0_region).toUpperCase();
      let excl_sov = (arg4_exclude_sov_self !== undefined) ? arg4_exclude_sov_self : true;
      let occ_set = arg3_occ_set instanceof Set ? arg3_occ_set : new Set(arg3_occ_set || []);
      let records = [];
      let excluded = [];
      let t0 = Date.now();

      for (let i = 0; i < arg2_specs.length; i++) {
        let sp = arg2_specs[i];
        let [tl, excl_reason] = await sc.resolveTimelineWithDefacto(
          sp.intervals,
          arg1_defacto_idx,
          sp.is_island,
          sp.allow_remote_polity,
          excl_sov
        );
        if (tl && tl.length > 0 && occ_set.size > 0) tl = this.stripTransientOccupations(tl, occ_set);
        if ((i + 1)%100 === 0 || (i + 1) === arg2_specs.length) {
          console.log(`  [extract_${reg.toLowerCase()}] ${i + 1}/${arg2_specs.length} resolved (${((Date.now() - t0)/1000.0).toFixed(1)}s)`);
        }
        if (!tl || tl.length === 0) {
          excluded.push({ entity_uid: sp.entity_uid, reason: excl_reason });
          continue;
        }
        records.push({
          adm_level: sp.adm_level,
          allow_remote_polity: sp.allow_remote_polity,
          cross_region_key: sp.cross_region_key,
          entity_uid: sp.entity_uid,
          is_island: sp.is_island,
          region: reg,
          timeline: tl
        });
      }

      let shard_path = sc.writeShardJsonl(reg, records, excluded);
      console.log(`[extract_${reg.toLowerCase()}] Wrote ${records.length} active entities (${excluded.length} excluded) to ${shard_path} in ${((Date.now() - t0)/1000.0).toFixed(1)}s`);
      //Return statement
      return { excluded: excluded, records: records, shard_path: shard_path };
    }
  };

  if (typeof global !== "undefined") global.region_extractor_lib = region_extractor_lib;
  if (typeof module !== "undefined" && module.exports) module.exports = region_extractor_lib;
}
