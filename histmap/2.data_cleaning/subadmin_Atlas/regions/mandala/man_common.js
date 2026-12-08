"use strict";

/**
 * Shared helpers, constants, and I/O loaders for MANDALA HGIS vector extraction.
 * @module mandala/man_common
 */

let fs = require("node:fs");
let path = require("node:path");
let lib = require("../region_extractor_lib");

let GeosFramework = lib.GeosFramework;
let approxKm2 = lib.approxKm2;
let repairGeom = lib.repairGeom;
let sc = lib.sc;
let ts = lib.ts;

let REGIONS_DIR = path.resolve(__dirname, "..");
let ATLAS_DIR = path.resolve(REGIONS_DIR, "..");
let SVEA_ROOT = path.resolve(ATLAS_DIR, "..", "..", "..");
let MANDALA_SHARED = path.join(SVEA_ROOT, "histmap", "1.data_raw", "population_regional", "MANDALA", "_shared");
let SUBADMIN_HGIS = path.join(MANDALA_SHARED, "subadmin");
let RAW_SOURCES = path.join(SUBADMIN_HGIS, "raw_sources");
let GEOREF_DIR = path.join(SUBADMIN_HGIS, "georef");
let PARSED_DIR = path.join(SUBADMIN_HGIS, "parsed");
let CENSUS_CACHE = path.join(MANDALA_SHARED, "censuses", "cache");
let SHARED_GB = path.join(SVEA_ROOT, "histmap", "1.data_raw", "population_regional", "_shared", "gis_cache", "global_municipal_boundaries");
let META_PATH = path.join(ATLAS_DIR, "config", "regions", "mandala_metadata.json5");
let END_TS = ts(2026, 1, 2);

let MANDALA_TABLES = null;


/**
 * Read-only proxy over `DefactoIndex` suppressing transient occupations, rebels, and foreign slivers.
 * @alias mandala.man_common.DefactoFilterProxy
 */
class DefactoFilterProxy {
  /**
   * @param {Object} arg0_base
   * @param {Iterable<number>} arg1_exclude_ids
   */
  constructor (arg0_base, arg1_exclude_ids) {
    this._base = arg0_base;
    this._excl = new Set(Array.from(arg1_exclude_ids || [], (arg0_x) => Math.trunc(arg0_x)));
  }

  /**
   * Delegates polity metadata lookup to underlying `DefactoIndex`.
   * @param {number} arg0_sid
   * @returns {Object|null}
   */
  getPolityInfo (arg0_sid) {
    //Return statement
    return this._base.getPolityInfo(arg0_sid);
  }

  /**
   * Delegates Admin-0 duplicate detection to underlying `DefactoIndex`.
   * @param {Object} arg0_geom
   * @param {number} arg1_ts
   * @param {number} [arg2_iou=0.90]
   * @returns {Promise<Array>}
   */
  async checkSovereignDuplicate (arg0_geom, arg1_ts, arg2_iou) {
    //Return statement
    return await this._base.checkSovereignDuplicate(arg0_geom, arg1_ts, arg2_iou !== undefined ? arg2_iou : 0.90);
  }

  /**
   * Expands sovereignty transitions while filtering out suppressed polities.
   * @param {Object} arg0_geom
   * @param {number} arg1_t_start
   * @param {number} arg2_t_end
   * @param {boolean} [arg3_is_island=false]
   * @param {boolean} [arg4_allow_remote=false]
   * @param {Iterable<number>|null} [arg5_exclude_state_ids=null]
   * @returns {Promise<Array<Array>>}
   */
  async expandSovereigntyTransitions (
    arg0_geom,
    arg1_t_start,
    arg2_t_end,
    arg3_is_island,
    arg4_allow_remote,
    arg5_exclude_state_ids
  ) {
    let comb = new Set(this._excl);
    if (arg5_exclude_state_ids) {
      let arr = Array.from(arg5_exclude_state_ids);
      for (let i = 0; i < arr.length; i++) comb.add(Math.trunc(arr[i]));
    }
    //Return statement
    return await this._base.expandSovereigntyTransitions(
      arg0_geom,
      arg1_t_start,
      arg2_t_end,
      Boolean(arg3_is_island),
      Boolean(arg4_allow_remote),
      comb
    );
  }
}


/**
 * Returns loaded `mandala_tables.json5` tables.
 * @alias mandala.man_common.getMandalaTables
 * @returns {Object}
 */
function getMandalaTables () {
  if (!MANDALA_TABLES) MANDALA_TABLES = lib.loadRegionTables("mandala") || {};
  //Return statement
  return MANDALA_TABLES;
}


/**
 * Returns NFC-normalised whitespace-collapsed string.
 * @alias mandala.man_common.nfc
 * @param {string} arg0_text
 * @returns {string}
 */
function nfc (arg0_text) {
  //Return statement
  return String(arg0_text || "").trim().normalize("NFC").replace(/\s+/g, " ");
}


/**
 * Normalises Latin administrative names (including Đ/đ -> D/d) to lowercase ASCII key.
 * @alias mandala.man_common.normKey
 * @param {string} arg0_text
 * @returns {string}
 */
function normKey (arg0_text) {
  let t = String(arg0_text || "")
    .replace(/Đ/g, "D")
    .replace(/đ/g, "d")
    .replace(/\u00d0/g, "D")
    .replace(/\u00f0/g, "d");
  let ascii = t.normalize("NFKD").replace(/[\u0300-\u036f]/g, "").replace(/[^\x00-\x7f]/g, "");
  //Return statement
  return ascii.toLowerCase().trim().replace(/[^a-z0-9]+/g, "");
}


/**
 * Repairs and unions a list of GeoJSON geometries cleanly.
 * @alias mandala.man_common.uGeoms
 * @param {Array<Object|null>} arg0_list
 * @returns {Promise<Object|null>}
 */
async function uGeoms (arg0_list) {
  let gs = [];
  let items = arg0_list || [];
  for (let i = 0; i < items.length; i++) {
    if (!items[i]) continue;
    let rep = await repairGeom(items[i]);
    if (rep) gs.push(rep);
  }
  if (gs.length === 0) return null;
  if (gs.length === 1) return gs[0];
  let u = await GeosFramework.unionGeoms(gs);
  let rep_u = u ? await repairGeom(u) : null;
  if (rep_u) return rep_u;
  let acc = gs[0];
  for (let i = 1; i < gs.length; i++) {
    let nxt = await GeosFramework.unionGeoms([acc, gs[i]]);
    let rn = nxt ? await repairGeom(nxt) : null;
    if (rn) acc = rn;
  }
  //Return statement
  return acc;
}


/**
 * Safely subtracts `arg1_sub` from `arg0_geom`, returning `null` if empty.
 * @alias mandala.man_common.safeDiff
 * @param {Object|null} arg0_geom
 * @param {Object|null} arg1_sub
 * @returns {Promise<Object|null>}
 */
async function safeDiff (arg0_geom, arg1_sub) {
  let a = await repairGeom(arg0_geom);
  if (!a) return null;
  let b = await repairGeom(arg1_sub);
  if (!b) return a;
  let d = await GeosFramework.difference(a, b);
  //Return statement
  return d ? await repairGeom(d) : null;
}


/**
 * Safely intersects `arg0_geom` with `arg1_clip`.
 * @alias mandala.man_common.safeInter
 * @param {Object|null} arg0_geom
 * @param {Object|null} arg1_clip
 * @returns {Promise<Object|null>}
 */
async function safeInter (arg0_geom, arg1_clip) {
  let a = await repairGeom(arg0_geom);
  let b = await repairGeom(arg1_clip);
  if (!a || !b) return null;
  let inter = await GeosFramework.intersection(a, b);
  //Return statement
  return inter ? await repairGeom(inter) : null;
}


/**
 * Applies gentle topology-preserving simplification for polygons >= 300 km2.
 * @alias mandala.man_common.simp
 * @param {Object|null} arg0_geom
 * @param {number} [arg1_tol=0.0006]
 * @returns {Promise<Object|null>}
 */
async function simp (arg0_geom, arg1_tol) {
  let tol = arg1_tol !== undefined ? arg1_tol : 0.0006;
  let g = await repairGeom(arg0_geom);
  if (!g) return null;
  if ((await approxKm2(g)) < 300.0) return g;
  let s = await GeosFramework.simplify(g, tol, true);
  let gs = s ? await repairGeom(s) : null;
  //Return statement
  return gs || g;
}


/**
 * Parses RFC-4180 CSV text into an array of row objects keyed by header names.
 * @alias mandala.man_common.parseCsvRecords
 * @param {string} arg0_csv_path
 * @returns {Array<Object>}
 */
function parseCsvRecords (arg0_csv_path) {
  if (!fs.existsSync(arg0_csv_path)) return [];
  let text = fs.readFileSync(arg0_csv_path, "utf8");
  if (text.charCodeAt(0) === 0xFEFF) text = text.slice(1);
  let rows = [];
  let row = [];
  let field = "";
  let in_q = false;

  for (let i = 0; i < text.length; i++) {
    let ch = text[i];
    if (in_q) {
      if (ch === "\"") {
        if (i + 1 < text.length && text[i + 1] === "\"") {
          field += "\"";
          i += 1;
        } else {
          in_q = false;
        }
      } else {
        field += ch;
      }
    } else if (ch === "\"") {
      in_q = true;
    } else if (ch === ",") {
      row.push(field);
      field = "";
    } else if (ch === "\n" || ch === "\r") {
      if (ch === "\r" && i + 1 < text.length && text[i + 1] === "\n") i += 1;
      row.push(field);
      field = "";
      if (row.length > 1 || row[0] !== "") rows.push(row);
      row = [];
    } else {
      field += ch;
    }
  }
  if (field.length > 0 || row.length > 0) {
    row.push(field);
    rows.push(row);
  }
  if (rows.length < 2) return [];
  let hdr = rows[0];
  let out = [];
  for (let i = 1; i < rows.length; i++) {
    let obj = {};
    for (let x = 0; x < hdr.length; x++) {
      obj[hdr[x]] = x < rows[i].length ? rows[i][x] : "";
    }
    out.push(obj);
  }
  //Return statement
  return out;
}


/**
 * Reads a worksheet from an `.xlsx` file cleanly using `region_extractor_lib.readExcelSheets`.
 * @alias mandala.man_common.readXlsxSheet
 * @param {string} arg0_path
 * @param {string|number} arg1_sheet
 * @returns {Array<Object>}
 */
function readXlsxSheet (arg0_path, arg1_sheet) {
  if (!fs.existsSync(arg0_path)) return [];
  let sheets = lib.readExcelSheets(arg0_path) || {};
  if (typeof arg1_sheet === "number") {
    let vals = Object.values(sheets);
    return vals[arg1_sheet] || [];
  }
  //Return statement
  return sheets[arg1_sheet] || [];
}


/**
 * Bridges short wartime occupation gaps (up to ~4.5 yr WWII) and brief blips.
 * @alias mandala.man_common.healShortDefactoGaps
 * @param {Array<Object>} arg0_events
 * @param {number} [arg1_max_gap_days=1650]
 * @returns {Array<Object>}
 */
function healShortDefactoGaps (arg0_events, arg1_max_gap_days) {
  let max_gap_days = arg1_max_gap_days !== undefined ? arg1_max_gap_days : 1650;
  let events = arg0_events;
  if (!events || events.length === 0) return events;
  let out = [];
  let i = 0;
  let n = events.length;
  while (i < n) {
    let ev = events[i];
    if (
      (ev.geom === null || ev.geom === undefined)
      && out.length > 0
      && out[out.length - 1].geom !== null
      && out[out.length - 1].geom !== undefined
      && i + 1 < n
      && events[i + 1].geom !== null
      && events[i + 1].geom !== undefined
    ) {
      let nxt = events[i + 1];
      let gap_days = (Number(nxt.ts) - Number(ev.ts))/1440.0;
      if (gap_days <= max_gap_days) {
        let prev = out[out.length - 1];
        let same_meta = (
          prev.state_id === nxt.state_id
          && prev.name === nxt.name
          && prev.endonym === nxt.endonym
          && prev.adm_level === nxt.adm_level
          && prev.source === nxt.source
          && nxt.geom === "SAME"
        );
        i += same_meta ? 2 : 1;
        continue;
      }
    }
    out.push(ev);
    i += 1;
  }
  //Return statement
  return out;
}


/**
 * Loads an audited traced GeoJSON plate from `georef/<plate_id>/traced_<plate_id>.geojson`.
 * @alias mandala.man_common.loadTracedPlate
 * @param {string} arg0_plate_id
 * @returns {Promise<Object>}
 */
async function loadTracedPlate (arg0_plate_id) {
  let fp = path.join(GEOREF_DIR, arg0_plate_id, `traced_${arg0_plate_id}.geojson`);
  let gj = JSON.parse(fs.readFileSync(fp, "utf8"));
  let out = {};
  let feats = gj.features || [];
  for (let i = 0; i < feats.length; i++) {
    let f = feats[i];
    let nm = String((f.properties || {}).name || "").trim();
    let g = await simp(f.geometry, 0.0005);
    if (nm && g) {
      out[nm] = out[nm] ? await uGeoms([out[nm], g]) : g;
    }
  }
  //Return statement
  return out;
}


/**
 * Parses an OHM ISO/year date string such as `-200`, `1767-04-07`, or `9999`.
 * @alias mandala.man_common.parseOhmYr
 * @param {string|number} arg0_val
 * @param {number} arg1_default
 * @returns {number}
 */
function parseOhmYr (arg0_val, arg1_default) {
  let s = String(arg0_val !== undefined && arg0_val !== null ? arg0_val : "").trim();
  if (!s) return arg1_default;
  let m = /^(-?\d+)/.exec(s);
  //Return statement
  return m ? parseInt(m[1], 10) : arg1_default;
}


/**
 * Merges `ohm_geoms.json` with any additional features present in `ohm_mandala_polygons.geojson`.
 * @alias mandala.man_common.loadOhmArchive
 * @param {Array<Object>} arg0_base_ohm
 * @returns {Promise<Array<Object>>}
 */
async function loadOhmArchive (arg0_base_ohm) {
  let merged = Array.isArray(arg0_base_ohm) ? arg0_base_ohm.slice() : [];
  let seen_ids = new Set();
  for (let i = 0; i < merged.length; i++) {
    if (merged[i].ohm_id !== undefined && merged[i].ohm_id !== null) {
      seen_ids.add(Math.trunc(merged[i].ohm_id));
    }
  }
  let gj_path = path.join(SUBADMIN_HGIS, "ohm_cache", "ohm_mandala_polygons.geojson");
  if (fs.existsSync(gj_path)) {
    let gj = JSON.parse(fs.readFileSync(gj_path, "utf8"));
    let feats = gj.features || [];
    for (let i = 0; i < feats.length; i++) {
      let f = feats[i];
      let p = f.properties || {};
      let oid = parseInt(p.ohm_id || 0, 10);
      if (seen_ids.has(oid)) continue;
      let g = await simp(f.geometry, 0.0006);
      if (!g) continue;
      let nm = String(p.name_en || p.int_name || p.name || "").trim();
      let sy = parseOhmYr(p.start_date, -9999);
      let ey = parseOhmYr(p.end_date, 9999);
      let alvl = String(p.admin_level || "2").trim();
      merged.push({
        admin_level: alvl,
        area: await GeosFramework.area(g),
        end_year: ey,
        geometry: g,
        name: nm,
        name_raw: String(p.name || ""),
        ohm_id: oid,
        start_year: sy
      });
      seen_ids.add(oid);
    }
  }
  //Return statement
  return merged;
}


/**
 * Loads a geoBoundaries GeoJSON into a list of `[shapeName, geometry]` tuples.
 * @alias mandala.man_common.loadGbGeojson
 * @param {string} arg0_path
 * @param {number} [arg1_simplify=0.0005]
 * @returns {Promise<Array<Array>>}
 */
async function loadGbGeojson (arg0_path, arg1_simplify) {
  let tol = arg1_simplify !== undefined ? arg1_simplify : 0.0005;
  let gj = JSON.parse(fs.readFileSync(arg0_path, "utf8"));
  let out = [];
  let feats = gj.features || [];
  for (let i = 0; i < feats.length; i++) {
    let f = feats[i];
    let nm = String((f.properties || {}).shapeName || "").trim();
    let g = await simp(f.geometry, tol);
    if (nm && g) out.push([nm, g]);
  }
  //Return statement
  return out;
}


/**
 * Builds set of transient occupation, rebel, and non-MANDALA `state_id`s to suppress.
 * @alias mandala.man_common.buildGlobalExcludedIds
 * @param {Object} arg0_idx
 * @param {Object} arg1_meta
 * @returns {Set<number>}
 */
function buildGlobalExcludedIds (arg0_idx, arg1_meta) {
  let excl = new Set((arg1_meta.suppressed_state_ids || []).map((arg0_x) => Math.trunc(arg0_x)));
  let pols = arg0_idx.polities || [];
  for (let i = 0; i < pols.length; i++) {
    let p = pols[i];
    let sid = Math.trunc(p.state_id);
    let names = (p.names || []).join(" ");
    let ct = String(p.control_type || "");
    if (names.indexOf("(Military Occupation)") !== -1 || ct === "Military Occupation") {
      excl.add(sid);
    } else if (ct === "Concession" || names.indexOf("Concession in ") !== -1 || names.indexOf("Legation Quarter") !== -1) {
      excl.add(sid);
    }
  }
  //Return statement
  return excl;
}


/**
 * Loads authentic Thai, Vietnamese, and Lao native-script dictionaries from HDX tables.
 * @alias mandala.man_common.buildHdxLookups
 * @returns {Object}
 */
function buildHdxLookups () {
  let tha_xlsx = path.join(CENSUS_CACHE, "hdx_tha_tha_adminboundaries_tabulardata.xlsx");
  let vnm_xlsx = path.join(CENSUS_CACHE, "hdx_vnm_vnm_admgz.xlsx");

  let tha1 = {};
  let tha1_rows = readXlsxSheet(tha_xlsx, "ADM1");
  for (let i = 0; i < tha1_rows.length; i++) {
    let r = tha1_rows[i];
    let en = String(r.ADM1_EN || "").trim();
    let th = nfc(r.ADM1_TH || "");
    if (en && th) tha1[normKey(en)] = th;
  }

  let tha2_by_a1 = {};
  let tha2_any = {};
  let tha2_rows = readXlsxSheet(tha_xlsx, "ADM2");
  for (let i = 0; i < tha2_rows.length; i++) {
    let r = tha2_rows[i];
    let a1 = String(r.ADM1_EN || "").trim();
    let a2 = String(r.ADM2_EN || "").trim();
    let th = nfc(r.ADM2_TH || "");
    if (a2 && th) {
      let nk2 = normKey(a2);
      tha2_by_a1[`${normKey(a1)}\u0000${nk2}`] = th;
      if (!tha2_any[nk2]) tha2_any[nk2] = th;
    }
  }

  let vnm1 = {};
  let vnm1_rows = readXlsxSheet(vnm_xlsx, "ADM1");
  let city_keys = new Set(["hanoi", "hochiminh", "haiphong", "danang", "cantho"]);
  for (let i = 0; i < vnm1_rows.length; i++) {
    let r = vnm1_rows[i];
    let raw_en = String(r.ADM1_EN || "").trim();
    let en = raw_en.replace(/\s+(?:city|province)$/i, "").trim();
    let vi = nfc(r.ADM1_VI || "");
    if (en && vi) {
      let nk = normKey(en);
      let is_city = raw_en.toLowerCase().indexOf("city") !== -1 || city_keys.has(nk);
      let pref = is_city ? "Thành phố " : "Tỉnh ";
      vnm1[nk] = (vi.startsWith("Tỉnh ") || vi.startsWith("Thành phố ")) ? vi : `${pref}${vi}`;
    }
  }

  let vnm2_by_a1 = {};
  let vnm2_any = {};
  let vnm2_rows = readXlsxSheet(vnm_xlsx, "ADM2");
  for (let i = 0; i < vnm2_rows.length; i++) {
    let r = vnm2_rows[i];
    let a1 = String(r.ADM1_EN || "").trim().replace(/\s+(?:city|province)$/i, "");
    let a2 = String(r.ADM2_EN || "").trim();
    let vi = nfc(r.ADM2_VI || "");
    if (a2 && vi) {
      let nk2 = normKey(a2);
      vnm2_by_a1[`${normKey(a1)}\u0000${nk2}`] = vi;
      if (!vnm2_any[nk2]) vnm2_any[nk2] = vi;
    }
  }

  //Return statement
  return { tha1, tha2_by_a1, tha2_any, vnm1, vnm2_by_a1, vnm2_any };
}


/**
 * Registers an entity specification for Defacto timeline resolution.
 * @alias mandala.man_common.addEntity
 */
function addEntity (
  arg0_specs,
  arg1_uid,
  arg2_adm_level,
  arg3_intervals,
  arg4_is_island,
  arg5_allow_remote,
  arg6_crk,
  arg7_excl
) {
  arg0_specs.push({
    adm_level: Math.trunc(arg2_adm_level),
    allow_remote_polity: Boolean(arg5_allow_remote),
    cross_region_key: arg6_crk !== undefined ? arg6_crk : null,
    entity_uid: arg1_uid,
    exclude_sids: arg7_excl ? new Set(Array.from(arg7_excl, (arg0_x) => Math.trunc(arg0_x))) : null,
    intervals: arg3_intervals,
    is_island: Boolean(arg4_is_island)
  });
}


/**
 * Finds nearest `[key, geom]` entry in `arg0_items` to representative point `arg1_rp`.
 * @alias mandala.man_common.findNearestAdminKey
 * @param {Array<Array>} arg0_items
 * @param {Array<number>} arg1_rp
 * @returns {Promise<string>}
 */
async function findNearestAdminKey (arg0_items, arg1_rp) {
  let pt = { type: "Point", coordinates: arg1_rp };
  for (let i = 0; i < arg0_items.length; i++) {
    let [k, pg] = arg0_items[i];
    if (pg && (await GeosFramework.contains(pg, pt))) return k;
  }
  let best_k = arg0_items[0][0];
  let best_d = Infinity;
  for (let i = 0; i < arg0_items.length; i++) {
    let [k, pg] = arg0_items[i];
    if (!pg) continue;
    let d = await GeosFramework.distance(pg, pt);
    if (d < best_d) {
      best_d = d;
      best_k = k;
    }
  }
  //Return statement
  return best_k;
}

module.exports = {
  ATLAS_DIR,
  CENSUS_CACHE,
  DefactoFilterProxy,
  END_TS,
  GEOREF_DIR,
  MANDALA_SHARED,
  META_PATH,
  PARSED_DIR,
  RAW_SOURCES,
  REGIONS_DIR,
  SHARED_GB,
  SUBADMIN_HGIS,
  SVEA_ROOT,
  addEntity,
  buildGlobalExcludedIds,
  buildHdxLookups,
  findNearestAdminKey,
  getMandalaTables,
  healShortDefactoGaps,
  loadGbGeojson,
  loadOhmArchive,
  loadTracedPlate,
  nfc,
  normKey,
  parseCsvRecords,
  parseOhmYr,
  readXlsxSheet,
  safeDiff,
  safeInter,
  simp,
  ts,
  uGeoms
};
