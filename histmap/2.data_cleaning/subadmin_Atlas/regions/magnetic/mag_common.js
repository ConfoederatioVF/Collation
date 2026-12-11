//Import libraries
let fs = require("fs");
let path = require("path");

let lib = require("../region_extractor_lib.js");

let approxKm2 = lib.approxKm2;
let GeosFramework = lib.GeosFramework;
let sc = lib.sc;
let uf_time = lib.uf_time;

let REPO_ROOT = lib.SVEA_ROOT;
let MAG_SHARED = path.join(REPO_ROOT, "histmap", "1.data_raw", "population_regional", "MAGNETIC", "_shared");
let CENTAUR_NE1 = path.join(REPO_ROOT, "histmap", "1.data_raw", "population_regional", "CENTAUR", "_shared", "gis", "ne_10m_admin_1_states_provinces.geojson");
let META_PATH = path.join(REPO_ROOT, "histmap", "2.data_cleaning", "subadmin_Atlas", "config", "regions", "magnetic_metadata.json5");
let RAW_ROOT = MAG_SHARED;
let SECTIONS_CACHE_DIR = path.join(REPO_ROOT, "histmap", "2.data_cleaning", "subadmin_Atlas", "cache", "magnetic_sections");
let SETTLEMENT_RAW = path.join(MAG_SHARED, "settlements", "sources");
let SUBADMIN_DIR = path.join(MAG_SHARED, "subadmin");
let SUBADMIN_RAW = path.join(SUBADMIN_DIR, "raw_sources");

let GREEK_TO_LATIN = {
  "\u0391": "A", "\u0392": "V", "\u0393": "G", "\u0394": "D", "\u0395": "E", "\u0396": "Z", "\u0397": "I", "\u0398": "Th",
  "\u0399": "I", "\u039A": "K", "\u039B": "L", "\u039C": "M", "\u039D": "N", "\u039E": "X", "\u039F": "O", "\u03A0": "P",
  "\u03A1": "R", "\u03A3": "S", "\u03A4": "T", "\u03A5": "Y", "\u03A6": "F", "\u03A7": "Ch", "\u03A8": "Ps", "\u03A9": "O",
  "\u0386": "A", "\u0388": "E", "\u0389": "I", "\u038A": "I", "\u038C": "O", "\u038E": "Y", "\u038F": "O", "\u03AA": "I", "\u03AB": "Y",
  "\u03B1": "a", "\u03B2": "v", "\u03B3": "g", "\u03B4": "d", "\u03B5": "e", "\u03B6": "z", "\u03B7": "i", "\u03B8": "th",
  "\u03B9": "i", "\u03BA": "k", "\u03BB": "l", "\u03BC": "m", "\u03BD": "n", "\u03BE": "x", "\u03BF": "o", "\u03C0": "p",
  "\u03C1": "r", "\u03C3": "s", "\u03C2": "s", "\u03C4": "t", "\u03C5": "y", "\u03C6": "f", "\u03C7": "ch", "\u03C8": "ps", "\u03C9": "o",
  "\u03AC": "a", "\u03AD": "e", "\u03AE": "i", "\u03AF": "i", "\u03CC": "o", "\u03CD": "y", "\u03CE": "o", "\u03CA": "i", "\u03CB": "y",
  "\u0390": "i", "\u03B0": "y"
};

let CYR_TO_LATIN = {
  "\u0410": "A", "\u0411": "B", "\u0412": "V", "\u0413": "G", "\u0414": "D", "\u0415": "E", "\u0401": "Yo", "\u0416": "Zh",
  "\u0417": "Z", "\u0418": "I", "\u0419": "Y", "\u041A": "K", "\u041B": "L", "\u041C": "M", "\u041D": "N", "\u041E": "O",
  "\u041F": "P", "\u0420": "R", "\u0421": "S", "\u0422": "T", "\u0423": "U", "\u0424": "F", "\u0425": "Kh", "\u0426": "Ts",
  "\u0427": "Ch", "\u0428": "Sh", "\u0429": "Sht", "\u042A": "A", "\u042B": "Y", "\u042C": "", "\u042D": "E", "\u042E": "Yu", "\u042F": "Ya",
  "\u0408": "J", "\u0409": "Lj", "\u040A": "Nj", "\u0403": "Gj", "\u040C": "Kj", "\u0405": "Dz", "\u040F": "Dz", "\u0402": "Dj", "\u040B": "C",
  "\u0430": "a", "\u0431": "b", "\u0432": "v", "\u0433": "g", "\u0434": "d", "\u0435": "e", "\u0451": "yo", "\u0436": "zh",
  "\u0437": "z", "\u0438": "i", "\u0439": "y", "\u043A": "k", "\u043B": "l", "\u043C": "m", "\u043D": "n", "\u043E": "o",
  "\u043F": "p", "\u0440": "r", "\u0441": "s", "\u0442": "t", "\u0443": "u", "\u0444": "f", "\u0445": "kh", "\u0446": "ts",
  "\u0447": "ch", "\u0448": "sh", "\u0449": "sht", "\u044A": "a", "\u044B": "y", "\u044C": "", "\u044D": "e", "\u044E": "yu", "\u044F": "ya",
  "\u0458": "j", "\u0459": "lj", "\u045A": "nj", "\u0453": "gj", "\u045C": "kj", "\u0455": "dz", "\u045F": "dz", "\u0452": "dj", "\u045B": "c"
};

let CP1252_REV = {
  0x20AC: 0x80, 0x201A: 0x82, 0x0192: 0x83, 0x201E: 0x84, 0x2026: 0x85, 0x2020: 0x86,
  0x2021: 0x87, 0x02C6: 0x88, 0x2030: 0x89, 0x0160: 0x8A, 0x2039: 0x8B, 0x0152: 0x8C,
  0x017D: 0x8E, 0x2018: 0x91, 0x2019: 0x92, 0x201C: 0x93, 0x201D: 0x94, 0x2022: 0x95,
  0x2013: 0x96, 0x2014: 0x97, 0x02DC: 0x98, 0x2122: 0x99, 0x0161: 0x9A, 0x203A: 0x9B,
  0x0153: 0x9C, 0x017E: 0x9E, 0x0178: 0x9F
};

let _MAG_TABLES_CACHE = null;
let _SUBADMIN_WALK_CACHE = null;
let _RAW_WALK_CACHE = null;

/**
 * Loads `magnetic_tables.json5` once per process.
 * @alias magnetic.mag_common.getMagneticTables
 * @returns {Object}
 */
function getMagneticTables () {
  if (!_MAG_TABLES_CACHE) _MAG_TABLES_CACHE = lib.loadRegionTables("magnetic");
  //Return statement
  return _MAG_TABLES_CACHE;
}

/**
 * Proxy over `DefactoIndex` suppressing wartime occupations & transient border slivers.
 * @alias magnetic.mag_common.FilteredDefactoProxy
 */
class FilteredDefactoProxy {
  /**
   * @param {Object} arg0_base
   * @param {Iterable<number>} arg1_exclude_ids
   */
  constructor (arg0_base, arg1_exclude_ids) {
    //Convert from parameters
    this._base = arg0_base;
    this.base = arg0_base;
    this._exclude_ids = new Set(Array.from(arg1_exclude_ids || [], (arg0_x) => Number(arg0_x)));
    this.intervals = arg0_base.intervals;
    this.polities = arg0_base.polities;
    this._polity_by_id = arg0_base._polity_by_id;
    this._geom_to_intervals = arg0_base._geom_to_intervals;
    this._tree = arg0_base._tree;
  }

  /**
   * Proxies `DefactoIndex.getGeom`.
   * @alias magnetic.mag_common.FilteredDefactoProxy.getGeom
   */
  getGeom (arg0_idx) {
    return this._base.getGeom(arg0_idx);
  }

  /**
   * Proxies `DefactoIndex.getPolityInfo`.
   * @alias magnetic.mag_common.FilteredDefactoProxy.getPolityInfo
   */
  getPolityInfo (arg0_sid) {
    return this._base.getPolityInfo(arg0_sid);
  }

  /**
   * Proxies `DefactoIndex.queryActiveCandidates`.
   * @alias magnetic.mag_common.FilteredDefactoProxy.queryActiveCandidates
   */
  queryActiveCandidates (arg0_geom, arg1_ts, arg2_buf) {
    return this._base.queryActiveCandidates(arg0_geom, arg1_ts, arg2_buf);
  }

  /**
   * Proxies `DefactoIndex.matchPolity`.
   * @alias magnetic.mag_common.FilteredDefactoProxy.matchPolity
   */
  async matchPolity (arg0_geom, arg1_ts, arg2_is_island, arg3_allow_remote, arg4_exclude_sids) {
    return await this._base.matchPolity(arg0_geom, arg1_ts, arg2_is_island, arg3_allow_remote, arg4_exclude_sids);
  }

  /**
   * Proxies `DefactoIndex.checkSovereignDuplicate`.
   * @alias magnetic.mag_common.FilteredDefactoProxy.checkSovereignDuplicate
   */
  async checkSovereignDuplicate (arg0_geom, arg1_ts, arg2_iou_thresh) {
    return await this._base.checkSovereignDuplicate(arg0_geom, arg1_ts, arg2_iou_thresh);
  }

  /**
   * Expands sovereignty transitions while defeating thin sliver hijacks and <3-year occupations.
   * @alias magnetic.mag_common.FilteredDefactoProxy.expandSovereigntyTransitions
   */
  async expandSovereigntyTransitions (arg0_geom, arg1_t_start, arg2_t_end, arg3_is_island, arg4_allow_remote, arg5_exclude_state_ids) {
    //Convert from parameters
    let allow_remote = Boolean(arg4_allow_remote);
    let geom = arg0_geom;
    let is_island = Boolean(arg3_is_island);
    let t_end = arg2_t_end;
    let t_start = arg1_t_start;

    //Declare local instance variables.
    let cleaned = [];
    let excl = new Set(this._exclude_ids);
    let raw_trans = null;
    let rep_geom = null;
    let rep_pt = null;
    let three_yr_mins = 3*366*1440;
    let verified = [];

    if (arg5_exclude_state_ids) {
      for (let sid of arg5_exclude_state_ids) excl.add(Number(sid));
    }
    raw_trans = await this._base.expandSovereigntyTransitions(geom, t_start, t_end, is_island, allow_remote, excl);
    if (raw_trans.length <= 1) {
      //Return statement
      return raw_trans;
    }

    rep_pt = await GeosFramework.representativePoint(geom);
    rep_geom = rep_pt ? await GeosFramework.buffer(Array.isArray(rep_pt) ? { type: "Point", coordinates: rep_pt } : rep_pt, 0.0005) : geom;
    for (let i = 0; i < raw_trans.length; i++) {
      let t_sub = raw_trans[i][0];
      let m = raw_trans[i][1];
      let sid = Number(m.state_id);
      let pt_m = await this._base.matchPolity(rep_geom, t_sub, is_island, allow_remote, excl);
      if (pt_m && Number(pt_m.state_id) !== sid && !excl.has(Number(pt_m.state_id))) {
        verified.push([t_sub, pt_m]);
      } else {
        verified.push([t_sub, m]);
      }
    }

    for (let idx_t = 0; idx_t < verified.length; idx_t++) {
      let item = verified[idx_t];
      if (idx_t > 0 && idx_t < verified.length - 1) {
        let [t_cur, m_cur] = item;
        let [, m_prev] = cleaned[cleaned.length - 1];
        let [t_next, m_next] = verified[idx_t + 1];
        if (
          Number(m_prev.state_id) === Number(m_next.state_id) &&
          Number(m_cur.state_id) !== Number(m_prev.state_id) &&
          (t_next - t_cur) < three_yr_mins
        ) {
          continue;
        }
      }
      if (cleaned.length > 0 && Number(cleaned[cleaned.length - 1][1].state_id) === Number(item[1].state_id)) {
        continue;
      }
      cleaned.push(item);
    }

    //Return statement
    return cleaned;
  }
}

/**
 * Collects military occupation, civil-war faction, and transient state IDs.
 * @alias magnetic.mag_common.buildExcludeStateIds
 * @param {Object} arg0_idx
 * @param {Object} arg1_meta
 * @returns {Set<number>}
 */
function buildExcludeStateIds (arg0_idx, arg1_meta) {
  //Convert from parameters
  let idx = arg0_idx;
  let meta = arg1_meta || {};

  //Declare local instance variables.
  let excl = new Set((meta.transient_occupation_state_ids || []).map((arg0_x) => Number(arg0_x)));

  for (let [sid, info] of idx._polity_by_id.entries()) {
    let ct = String(info.control_type || "");
    let names = (info.names || []).map((arg0_n) => String(arg0_n)).join(" | ").toLowerCase();
    if (ct === "Military Occupation" || names.indexOf("military occupation") !== -1 || names.indexOf("occupation)") !== -1) {
      excl.add(Number(sid));
    }
  }

  //Return statement
  return excl;
}

/**
 * Attempts single-byte latin1 or cp1252 mojibake UTF-8 re-decoding.
 * @alias magnetic.mag_common.tryDecodeMojibake
 * @param {string} arg0_str
 * @param {string} arg1_enc
 * @returns {string|null}
 */
function tryDecodeMojibake (arg0_str, arg1_enc) {
  //Convert from parameters
  let enc = arg1_enc;
  let src = (enc === "latin1") ? arg0_str.replace(/\u2013/g, "\x96") : arg0_str;

  //Declare local instance variables.
  let bytes = [];
  let decoded = "";

  for (let i = 0; i < src.length; i++) {
    let code = src.charCodeAt(i);
    if (code <= 0xFF) {
      bytes.push(code);
    } else if (enc === "cp1252" && CP1252_REV[code] !== undefined) {
      bytes.push(CP1252_REV[code]);
    } else {
      //Return statement
      return null;
    }
  }
  try {
    decoded = new TextDecoder("utf-8", { fatal: true }).decode(Uint8Array.from(bytes));
  } catch (e) {
    //Return statement
    return null;
  }

  //Return statement
  return decoded;
}

/**
 * Repairs single or double UTF-8-in-Latin1/CP1252 mojibake cleanly.
 * @alias magnetic.mag_common.fixMojibake
 * @param {*} arg0_str
 * @returns {string}
 */
function fixMojibake (arg0_str) {
  //Convert from parameters
  let raw = arg0_str;

  //Declare local instance variables.
  let s = "";
  let triggers = ["Ã", "Â", "Å", "Ä", "È", "É"];

  if (!raw) {
    //Return statement
    return "";
  }
  s = String(raw).trim();
  for (let pass = 0; pass < 2; pass++) {
    let has_trigger = triggers.some((arg0_ch) => s.indexOf(arg0_ch) !== -1);
    if (!has_trigger) break;
    let fixed_lat = tryDecodeMojibake(s, "latin1");
    if (fixed_lat && fixed_lat !== s) {
      s = fixed_lat;
      continue;
    }
    let fixed_cp = tryDecodeMojibake(s, "cp1252");
    if (fixed_cp && fixed_cp !== s) {
      s = fixed_cp;
      continue;
    }
    break;
  }
  s = s.replace(/KrÄƒn/g, "Kranj").replace(/MenteÅŸe/g, "Menteşe").replace(/Ã–sel-Wiek/g, "Ösel-Wiek");

  //Return statement
  return s;
}

/**
 * Sanitises shapefile whitespace, line breaks, and punctuation glitches.
 * @alias magnetic.mag_common.cleanName
 * @param {*} arg0_str
 * @returns {string}
 */
function cleanName (arg0_str) {
  //Convert from parameters
  let raw = arg0_str;

  //Declare local instance variables.
  let s = fixMojibake(raw);

  s = s.replace(/[\r\n]/g, " ").replace(/_/g, " ");
  s = s.replace(/\s*&\s*/g, " and ");
  s = s.replace(/\s+/g, " ").replace(/^[ ,;\-\/]+|[ ,;\-\/]+$/g, "");

  //Return statement
  return s;
}

/**
 * Transliterates Greek and Cyrillic strings into clean Latin text.
 * @alias magnetic.mag_common.toLatinName
 * @param {*} arg0_str
 * @returns {string}
 */
function toLatinName (arg0_str) {
  //Convert from parameters
  let txt = String(arg0_str === undefined || arg0_str === null ? "" : arg0_str).trim();

  //Declare local instance variables.
  let out = "";

  if (!txt) {
    //Return statement
    return "";
  }
  for (let i = 0; i < txt.length; i++) {
    let ch = txt[i];
    if (GREEK_TO_LATIN[ch] !== undefined) {
      out += GREEK_TO_LATIN[ch];
    } else if (CYR_TO_LATIN[ch] !== undefined) {
      out += CYR_TO_LATIN[ch];
    } else {
      out += ch;
    }
  }

  //Return statement
  return out;
}

/**
 * Builds a deterministic ASCII entity_uid from prefix and name.
 * @alias magnetic.mag_common.slugUid
 * @param {string} arg0_prefix
 * @param {string} arg1_text
 * @returns {string}
 */
function slugUid (arg0_prefix, arg1_text) {
  //Convert from parameters
  let prefix = arg0_prefix;
  let text = String(arg1_text || "");

  //Declare local instance variables.
  let s = text.replace(/[^A-Za-z0-9]+/g, "_").replace(/^_+|_+$/g, "").toUpperCase();

  //Return statement
  return `${prefix}_${s.slice(0, 48)}`;
}

/**
 * Indexes all files under a root directory by basename for O(1) lookup.
 * @alias magnetic.mag_common.walkDirIndex
 * @param {string} arg0_root
 * @param {boolean} arg1_skip_hist_basemaps
 * @returns {Map<string, string>}
 */
function walkDirIndex (arg0_root, arg1_skip_hist_basemaps) {
  //Convert from parameters
  let root = arg0_root;
  let skip_hb = arg1_skip_hist_basemaps;

  //Declare local instance variables.
  let map = new Map();
  let stack = [root];

  while (stack.length > 0) {
    let cur = stack.pop();
    if (!fs.existsSync(cur)) continue;
    let entries = fs.readdirSync(cur, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name));
    for (let i = 0; i < entries.length; i++) {
      let ent = entries[i];
      let full = path.join(cur, ent.name);
      if (skip_hb && full.indexOf("historical_basemaps") !== -1) continue;
      if (ent.isDirectory()) {
        stack.push(full);
      } else if (!map.has(ent.name)) {
        map.set(ent.name, full);
      }
    }
  }

  //Return statement
  return map;
}

/**
 * Locates a named GeoJSON anywhere under `MAG_SHARED/subadmin`.
 * @alias magnetic.mag_common.findGeojson
 * @param {string} arg0_filename
 * @returns {string|null}
 */
function findGeojson (arg0_filename) {
  if (!_SUBADMIN_WALK_CACHE) _SUBADMIN_WALK_CACHE = walkDirIndex(SUBADMIN_DIR, true);
  //Return statement
  return _SUBADMIN_WALK_CACHE.get(arg0_filename) || null;
}

/**
 * Locates a raw GIS file inside `SUBADMIN_RAW`.
 * @alias magnetic.mag_common.findRawFile
 * @param {string} arg0_filename
 * @returns {string}
 */
function findRawFile (arg0_filename) {
  //Declare local instance variables.
  let direct = path.join(SUBADMIN_RAW, arg0_filename);

  if (fs.existsSync(direct)) {
    //Return statement
    return direct;
  }
  if (!_RAW_WALK_CACHE) _RAW_WALK_CACHE = walkDirIndex(SUBADMIN_RAW, false);
  let hit = _RAW_WALK_CACHE.get(arg0_filename);
  if (!hit) throw new Error(`Missing MAGNETIC raw source: ${arg0_filename}`);

  //Return statement
  return hit;
}

/**
 * Loads GeoJSON features list safely from an absolute path.
 * @alias magnetic.mag_common.loadGeojsonFeatures
 * @param {string|null} arg0_path
 * @returns {Array<Object>}
 */
function loadGeojsonFeatures (arg0_path) {
  if (!arg0_path || !fs.existsSync(arg0_path)) {
    //Return statement
    return [];
  }
  let data = lib.loadJson(arg0_path);
  //Return statement
  return data.features || [];
}

/**
 * Loads GeoJSON features from a `SUBADMIN_RAW` relative path.
 * @alias magnetic.mag_common.loadJsonFeatures
 * @param {string} arg0_rel_path
 * @returns {Array<Object>}
 */
function loadJsonFeatures (arg0_rel_path) {
  //Return statement
  return loadGeojsonFeatures(path.join(SUBADMIN_RAW, arg0_rel_path));
}

/**
 * Strips GeoPackage binary header and parses WKB geometry into GeoJSON.
 * @alias magnetic.mag_common.parseGpkgGeom
 * @param {Buffer|Uint8Array|null} arg0_blob
 * @returns {Promise<Object|null>}
 */
async function parseGpkgGeom (arg0_blob) {
  //Convert from parameters
  let blob = arg0_blob;

  //Declare local instance variables.
  let buf = null;
  let env_sizes = [0, 32, 48, 48, 64];
  let env_type = 0;
  let hdr_len = 0;

  if (!blob || blob.length < 8) {
    //Return statement
    return null;
  }
  buf = Buffer.isBuffer(blob) ? blob : Buffer.from(blob);
  if (buf[0] !== 0x47 || buf[1] !== 0x50) {
    try {
      return await GeosFramework.wkbToGeojson(buf);
    } catch (e) {
      return null;
    }
  }
  env_type = (buf[3] >> 1) & 0x07;
  if (env_type >= env_sizes.length) {
    //Return statement
    return null;
  }
  hdr_len = 8 + env_sizes[env_type];
  if (buf.length <= hdr_len) {
    //Return statement
    return null;
  }
  try {
    //Return statement
    return await GeosFramework.wkbToGeojson(buf.subarray(hdr_len));
  } catch (e) {
    //Return statement
    return null;
  }
}

/**
 * Splits polygonal GeoJSON into single Polygon parts.
 * @alias magnetic.mag_common.splitPolygons
 * @param {Object|null} arg0_geom
 * @returns {Array<Object>}
 */
function splitPolygons (arg0_geom) {
  let g = GeosFramework.extractPolygonalGeojson(arg0_geom);
  if (!g) return [];
  if (g.type === "Polygon") return [g];
  if (g.type === "MultiPolygon") return g.coordinates.map((arg0_c) => ({ type: "Polygon", coordinates: arg0_c }));
  return [];
}

/**
 * Pre-simplifies and repairs raw GeoJSON geometry cleanly.
 * @alias magnetic.mag_common.cleanSimpleGeom
 * @param {Object|null} arg0_raw
 * @returns {Promise<Object|null>}
 */
async function cleanSimpleGeom (arg0_raw) {
  if (!arg0_raw) return null;
  let g = await lib.repairGeom(arg0_raw);
  if (!g) return null;
  let gs = await GeosFramework.simplify(g, 0.0008);
  //Return statement
  return await lib.repairGeom(gs || g);
}

/**
 * Safely unions a list of GeoJSON geometries and repairs result.
 * @alias magnetic.mag_common.unionGeoms
 * @param {Array<Object|null>} arg0_list
 * @returns {Promise<Object|null>}
 */
async function unionGeoms (arg0_list) {
  let valid = (arg0_list || []).filter(Boolean);
  if (valid.length === 0) return null;
  if (valid.length === 1) return await lib.repairGeom(valid[0]);
  //Return statement
  return await lib.uGeoms(valid);
}

/**
 * Safely intersects two GeoJSON geometries and repairs result.
 * @alias magnetic.mag_common.clipGeom
 * @param {Object|null} arg0_a
 * @param {Object|null} arg1_b
 * @returns {Promise<Object|null>}
 */
async function clipGeom (arg0_a, arg1_b) {
  if (!arg0_a || !arg1_b) return null;
  //Return statement
  return await lib.clipGeom(arg0_a, arg1_b);
}

/**
 * Safely subtracts geometry B from A and repairs result.
 * @alias magnetic.mag_common.diffGeom
 * @param {Object|null} arg0_a
 * @param {Object|null} arg1_b
 * @returns {Promise<Object|null>}
 */
async function diffGeom (arg0_a, arg1_b) {
  if (!arg0_a) return null;
  //Return statement
  return await lib.diffGeom(arg0_a, arg1_b);
}

/**
 * Returns repaired union geometry for a polity `state_id` active at a UF timestamp.
 * @alias magnetic.mag_common.getPolityGeom
 * @param {Object} arg0_proxy
 * @param {number} arg1_sid
 * @param {number} arg2_ts
 * @returns {Promise<Object|null>}
 */
async function getPolityGeom (arg0_proxy, arg1_sid, arg2_ts) {
  let search_box = GeosFramework.makeBox(-35, 24, 42, 84);
  let cands = arg0_proxy.queryActiveCandidates(search_box, arg2_ts, 0.0);
  let parts = [];
  for (let i = 0; i < cands.length; i++) {
    let [iv, poly] = cands[i];
    if (Number(iv.state_id) === Number(arg1_sid) && poly) parts.push(poly);
  }
  //Return statement
  return parts.length > 0 ? await unionGeoms(parts) : null;
}

/**
 * Parses ISO/OHM date string to UF timestamp, falling back cleanly.
 * @alias magnetic.mag_common.parseTsSafe
 * @param {string|null} arg0_str
 * @param {number|null} arg1_fallback
 * @returns {number|null}
 */
function parseTsSafe (arg0_str, arg1_fallback) {
  let ymd = uf_time.parseDateStr(arg0_str || "");
  if (!ymd) return arg1_fallback;
  //Return statement
  return uf_time.dateToTs(ymd[0], ymd[1], ymd[2]);
}

/**
 * Detects island and remote-polity flags from metadata keyword lists.
 * @alias magnetic.mag_common.detectIslandRemote
 */
function detectIslandRemote (arg0_name, arg1_meta, arg2_force_island, arg3_force_remote) {
  let nl = String(arg0_name || "").toLowerCase();
  let is_isl = Boolean(arg2_force_island) || (arg1_meta.island_unit_keywords || []).some((arg0_k) => nl.indexOf(arg0_k) !== -1);
  let is_rem = Boolean(arg3_force_remote) || (arg1_meta.remote_polity_keywords || []).some((arg0_k) => nl.indexOf(arg0_k) !== -1);
  //Return statement
  return [is_isl, is_rem];
}

/**
 * Returns grammatically elided French département endonym.
 * @alias magnetic.mag_common.frenchDepEndonym
 */
function frenchDepEndonym (arg0_nm, arg1_meta) {
  let nm = cleanName(arg0_nm).replace(/\u2019/g, "'");
  let sgf = arg1_meta.french_sgf_codes || {};
  let entries = Object.values(sgf);
  for (let i = 0; i < entries.length; i++) {
    if (entries[i].name.toLowerCase() === nm.toLowerCase()) return entries[i].endonym;
  }
  let nml = nm.toLowerCase();
  if (nm === "Paris") return "Ville de Paris";
  if (nm === "Territoire de Belfort") return "Territoire de Belfort";
  if (["charente-maritime", "corse", "corse-du-sud", "côte-d'or", "haute-corse", "loire-atlantique", "seine-maritime", "seine-saint-denis"].indexOf(nml) !== -1) {
    return `Département de la ${nm}`;
  }
  if (nml === "essonne") return `Département de l'${nm}`;
  if (["alpes-de-haute-provence", "côtes-d'armor", "hauts-de-seine", "pyrénées-atlantiques", "yvelines"].indexOf(nml) !== -1) {
    return `Département des ${nm}`;
  }
  if (["bec-d'ambès", "golo", "liamone", "mont-blanc", "mont-terrible", "rhône-et-loire", "val-d'oise", "val-de-marne"].indexOf(nml) !== -1) {
    return `Département du ${nm}`;
  }
  if ("aeiouyéèêîh".indexOf(nml[0]) !== -1) {
    if (nml.startsWith("haut")) {
      return nml.endsWith("s") ? `Département des ${nm}` : `Département de la ${nm}`;
    }
    return `Département de l'${nm}`;
  }
  //Return statement
  return `Département de ${nm}`;
}

/**
 * Resolves clean English name and authentic native period endonym for Euratlas 1400 CE units.
 * @alias magnetic.mag_common.eu1400Resolve
 */
async function eu1400Resolve (arg0_ft, arg1_raw_nm, arg2_meta) {
  let exp = arg2_meta.eu_1400_explicit || {};
  if (exp[arg1_raw_nm]) return [exp[arg1_raw_nm].name, exp[arg1_raw_nm].endonym];

  let ctr = await GeosFramework.centroid(arg0_ft.geometry);
  let ctr_xy = Array.isArray(ctr) ? ctr : (ctr ? ctr.coordinates : [0.0, 0.0]);
  let cx = ctr_xy[0];
  let cy = ctr_xy[1];
  let nm = arg1_raw_nm;

  if (nm.startsWith("Sanjak of ")) {
    let stem = nm.slice("Sanjak of ".length);
    let tr = getMagneticTables().tr || {};
    let clean_en = nm.replace("Karlieli", "Karlıeli").replace("Vucitrin", "Vučitrn");
    return [clean_en, tr[stem] || `سنجاق ${stem}`];
  }
  if (nm.endsWith(" County") && cx > 16.0 && cx < 26.0 && cy > 44.5 && cy < 49.6) {
    let stem = nm.slice(0, -7).trim();
    let hu_fix = { Szatmar: "Szatmár", Maramaros: "Máramaros", Valko: "Valkó" };
    let stem_c = hu_fix[stem] || stem;
    return [`${stem_c} County`, `${stem_c} vármegye`];
  }
  if (nm.startsWith("Swiss Bailiwick of ") || nm.startsWith("Swiss Bailiwicks of ")) {
    return [nm, nm.replace("Swiss Bailiwick of ", "Gemeine Herrschaft ").replace("Swiss Bailiwicks of ", "Gemeine Herrschaften ")];
  }

  let is_italy = (cx >= 6.6 && cx <= 18.5 && cy < 46.2);
  let is_portugal = (cx < -6.15 && cy < 42.3);
  let is_spain = (cx >= -9.5 && cx <= 4.5 && cy < 43.8 && !is_portugal);
  let is_iberia = is_portugal || is_spain;
  let is_france = (cx >= -5.5 && cx < 6.5 && cy >= 42.3 && cy < 51.0 && !is_italy && !is_iberia);
  let is_ireland = (cx < -5.8 && cy > 51.0 && cy < 55.5);

  let pref_rows = [
    ["Duchy of ", "Duché ", "Herzogtum ", "Ducato di ", "Ducado de ", "Ducado de "],
    ["County of ", "Comté ", "Grafschaft ", "Contea di ", "Condado de ", "Condado de "],
    ["Viscounty of ", "Vicomté ", "Vizegrafschaft ", "Viscontea di ", "Viscondado de ", "Vizcondado de "],
    ["Principality of ", "Principauté ", "Fürstentum ", "Principato di ", "Principado de ", "Principado de "],
    ["Margravate of ", "Marquisat ", "Markgrafschaft ", "Marchesato di ", "Marquesado de ", "Marquesado de "],
    ["Marquisate of ", "Marquisat ", "Markgrafschaft ", "Marchesato di ", "Marquesado de ", "Marquesado de "],
    ["Lordship of ", "Seigneurie ", "Herrschaft ", "Signoria di ", "Senhorio de ", "Señorío de "],
    ["Bishopric of ", "Évêché ", "Hochstift ", "Vescovado di ", "Bispado de ", "Obispado de "],
    ["March of ", "Marche ", "Mark ", "Marca d'", "Marca de ", "Marca de "],
    ["Republic of ", "République ", "Republik ", "Repubblica di ", "República de ", "República de "],
    ["City of ", "Ville ", "Stadt ", "Città di ", "Cidade de ", "Ciudad de "],
    ["Province of ", "Province ", "Provinz ", "Provincia di ", "Província de ", "Provincia de "],
    ["Kingdom of ", "Royaume ", "Königreich ", "Regno di ", "Reino de ", "Reino de "]
  ];
  for (let i = 0; i < pref_rows.length; i++) {
    let [pref, fr_p, de_p, it_p, pt_p, es_p] = pref_rows[i];
    if (nm.startsWith(pref)) {
      let stem = nm.slice(pref.length);
      if (is_ireland) return [nm, nm];
      if (is_italy) {
        let en_nm = nm.replace("Margravate", "Marquisate").replace("Forli", "Forlì");
        return [en_nm, `${it_p}${stem}`.replace("di Forli", "di Forlì")];
      }
      if (is_portugal) return [nm, `${pt_p}${stem}`];
      if (is_spain) return [nm, `${es_p}${stem}`];
      if (is_france) {
        let el = (stem && "aeiouyéèêh".indexOf(stem[0].toLowerCase()) !== -1) ? "d'" : "de ";
        return [nm, `${fr_p}${el}${stem}`];
      }
      return [nm, `${de_p}${stem}`];
    }
  }
  //Return statement
  return [nm, nm];
}

/**
 * Maps German Cisleithanian Kreis/Bezirk names to clean English + German endonym.
 * @alias magnetic.mag_common.ahBezirkResolve
 */
function ahBezirkResolve (arg0_raw, arg1_meta) {
  let ex = arg1_meta.ah_bezirke_exonyms || {};
  let raw = cleanName(arg0_raw);
  if (ex[raw]) return [ex[raw], raw];
  let en = raw.replace(/\(Landbezirk\)/g, "(Rural District)").replace(/\(Stadt\)/g, "(City)");
  en = en.replace(/\s+Stadt$/, " City").replace(/\s+Kreis$/, " Circle");
  let entries = Object.entries(ex).sort((a, b) => b[0].length - a[0].length);
  for (let i = 0; i < entries.length; i++) {
    let [de_w, en_w] = entries[i];
    if (de_w.length >= 4) {
      let esc = de_w.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      en = en.replace(new RegExp(`(?<!\\w)${esc}(?!\\w)`, "g"), en_w);
    }
  }
  //Return statement
  return [en, raw];
}

/**
 * Cleans Yugoslav municipality/srez English name & authentic endonym.
 * @alias magnetic.mag_common.yuResolve
 */
function yuResolve (arg0_raw, arg1_iso, arg2_year, arg3_meta) {
  let dmap = arg3_meta.yu_diacritics_map || {};
  let cleaned = cleanName(arg0_raw);
  let raw = (String(arg0_raw || "") === String(arg0_raw || "").toUpperCase())
    ? cleaned.toLowerCase().replace(/\b\w/g, (arg0_c) => arg0_c.toUpperCase())
    : cleaned;
  let is_city = raw.endsWith(" Grad");
  let base = is_city ? raw.slice(0, -5).trim() : raw;
  let clean_base = dmap[raw] || dmap[base] || base;
  if (arg2_year === 1953) {
    if (arg1_iso === "SRB" && raw === "Porecki") return ["Poreč District (Serbia)", "Porečki srez"];
    if (arg1_iso === "SRB" && raw === "Kljucki") return ["Ključ District (Serbia)", "Ključki srez"];
    if (arg1_iso === "SRB" && raw === "Gracanicki") return ["Gračanica District (Kosovo)", "Gračanički srez"];
    let en_base = (clean_base === "Beograd") ? "Belgrade" : clean_base;
    let en = is_city ? `City of ${en_base}` : `${en_base} District`;
    let endo = `Srez ${clean_base}`;
    if (is_city) {
      endo = `Grad ${clean_base}`;
    } else if (arg1_iso === "HRV") {
      endo = `Kotar ${clean_base}`;
    } else if (arg1_iso === "SVN") {
      endo = `Okraj ${clean_base}`;
    }
    return [en, endo];
  }
  if (arg1_iso === "MKD") {
    let mk_map = arg3_meta.mk_yug91_cyrillic || {};
    if (mk_map[raw]) return [mk_map[raw].name, mk_map[raw].endonym];
    if (mk_map[clean_base]) return [mk_map[clean_base].name, mk_map[clean_base].endonym];
    return [`${clean_base} Municipality`, `Општина ${clean_base}`];
  }
  if (arg1_iso === "SVN") return [`${clean_base} Municipality`, `Občina ${clean_base}`];
  if (arg1_iso === "HRV") return [`${clean_base} Municipality`, `Općina ${clean_base}`];
  if (arg1_iso === "BIH") return [`${clean_base} Municipality`, `Općina / Opština ${clean_base}`];
  if (arg1_iso === "SRB" || arg1_iso === "MNE") return [`${clean_base} Municipality`, `Opština ${clean_base}`];
  //Return statement
  return [`${clean_base} Municipality`, `Opština / Općina ${clean_base}`];
}

/**
 * Looks up shared `cross_region_key` for seam units.
 * @alias magnetic.mag_common.detectCrossKey
 */
function detectCrossKey (arg0_name, arg1_meta) {
  let nl = cleanName(arg0_name).toLowerCase();
  //Return statement
  return (arg1_meta.cross_region_keys || {})[nl] || null;
}

/**
 * Resolves timeline against `DefactoIndex` and appends valid MAGNETIC record.
 * @alias magnetic.mag_common.resolveAndAppend
 */
async function resolveAndAppend (arg0_out, arg1_excluded, arg2_uid, arg3_intervals, arg4_proxy, arg5_meta, arg6_is_island, arg7_allow_remote, arg8_cross_key) {
  if (!arg3_intervals || arg3_intervals.length === 0) return;
  let is_isl = Boolean(arg6_is_island) || arg3_intervals.some((arg0_iv) => Boolean(arg0_iv.is_island));
  let is_rem = Boolean(arg7_allow_remote) || arg3_intervals.some((arg0_iv) => Boolean(arg0_iv.allow_remote));
  let adm_lvl = Number(arg3_intervals[0].adm_level);
  let [events, reason] = await sc.resolveTimelineWithDefacto(arg3_intervals, arg4_proxy, is_isl, is_rem, true);
  if (!events || events.length === 0) {
    arg1_excluded.push({ entity_uid: arg2_uid, reason: reason || "empty_events" });
    return;
  }
  let rec = {
    entity_uid: arg2_uid,
    region: "MAGNETIC",
    adm_level: adm_lvl,
    is_island: is_isl,
    allow_remote_polity: is_rem,
    timeline: events
  };
  let ckey = arg8_cross_key || detectCrossKey(events[0].name, arg5_meta);
  if (ckey) rec.cross_region_key = ckey;
  arg0_out.push(rec);
}

/**
 * Extracts a single GeoJSON vector layer (optionally dissolving by unit name).
 * Accepts `arg10_name_fn` returning either `[nm, endo]` (sync or async) or string.
 * @alias magnetic.mag_common.addSingleLayer
 */
async function addSingleLayer (
  arg0_out, arg1_excluded, arg2_proxy, arg3_meta,
  arg4_feats, arg5_uid_prefix, arg6_t_start, arg7_t_end,
  arg8_adm_level, arg9_source_key, arg10_name_fn,
  arg11_endonym_fn, arg12_filter_fn, arg13_island_fn,
  arg14_remote_fn, arg15_large_fn, arg16_dissolve,
  arg17_dates_fn, arg18_sid_override
) {
  let src_str = sc.cleanSourceString(arg3_meta.sources[arg9_source_key]);
  let grouped = new Map();

  for (let idx_f = 0; idx_f < arg4_feats.length; idx_f++) {
    let ft = arg4_feats[idx_f];
    if (arg12_filter_fn && !(await arg12_filter_fn(ft))) continue;
    let geom_raw = ft.geometry;
    if (!geom_raw) continue;
    let nm_info = await arg10_name_fn(ft);
    if (!nm_info) continue;
    let nm = null;
    let endo = null;
    if (Array.isArray(nm_info)) {
      nm = nm_info[0];
      endo = nm_info[1];
    } else {
      nm = nm_info;
      endo = arg11_endonym_fn ? await arg11_endonym_fn(ft, nm) : nm;
    }
    nm = cleanName(nm);
    endo = cleanName(endo) || nm;
    if (!nm || sc.BAD_NAME_RE.test(nm) || nm.length < 3 || nm.indexOf("?") !== -1 || endo.indexOf("?") !== -1) continue;
    let geom = await cleanSimpleGeom(geom_raw);
    if (!geom || (await approxKm2(geom)) < 1.0) continue;
    let ts0 = arg6_t_start;
    let ts1 = arg7_t_end;
    if (arg17_dates_fn) {
      let dpair = arg17_dates_fn(ft, ts0, ts1);
      ts0 = dpair[0];
      ts1 = dpair[1];
      if (ts0 === null || ts0 === undefined || (ts1 !== null && ts1 !== undefined && ts1 <= ts0)) continue;
    }
    let is_isl = arg13_island_fn ? Boolean(arg13_island_fn(ft, nm)) : false;
    let is_rem = arg14_remote_fn ? Boolean(arg14_remote_fn(ft, nm)) : false;
    [is_isl, is_rem] = detectIslandRemote(nm, arg3_meta, is_isl, is_rem);
    let is_lg = arg15_large_fn ? Boolean(arg15_large_fn(ft, nm)) : false;
    let gkey = arg16_dissolve ? `${nm}\u0000${ts0}\u0000${ts1}` : `${nm}\u0000${ts0}\u0000${ts1}\u0000${idx_f}`;
    if (!grouped.has(gkey)) grouped.set(gkey, { nm: nm, ts0: ts0, ts1: ts1, items: [] });
    grouped.get(gkey).items.push([geom, nm, endo, is_isl, is_rem, is_lg]);
  }

  let seen_uids = {};
  for (let entry of grouped.values()) {
    let items = entry.items;
    let geom = await unionGeoms(items.map((arg0_it) => arg0_it[0]));
    if (!geom) continue;
    let nm = entry.nm;
    let endo = items[0][2];
    let is_isl = items.some((arg0_it) => arg0_it[3]);
    let is_rem = items.some((arg0_it) => arg0_it[4]);
    let is_lg = items.some((arg0_it) => arg0_it[5]);
    let yr_start = uf_time.tsToDate(entry.ts0)[0];
    let uid = slugUid(arg5_uid_prefix, `${nm}_${yr_start}`);
    seen_uids[uid] = (seen_uids[uid] || 0) + 1;
    if (seen_uids[uid] > 1) uid = `${uid}_${seen_uids[uid]}`;
    let iv = {
      t_start: entry.ts0,
      t_end: entry.ts1,
      geom: geom,
      name: nm,
      endonym: endo,
      adm_level: arg8_adm_level,
      source: src_str,
      is_island: is_isl,
      allow_remote: is_rem,
      allow_large_constituent: is_lg
    };
    if (arg18_sid_override !== undefined && arg18_sid_override !== null) {
      iv.state_id_override = Number(arg18_sid_override);
    }
    await resolveAndAppend(arg0_out, arg1_excluded, uid, [iv], arg2_proxy, arg3_meta, is_isl, is_rem);
  }
}

module.exports = {
  addSingleLayer: addSingleLayer,
  ahBezirkResolve: ahBezirkResolve,
  approxKm2: approxKm2,
  buildExcludeStateIds: buildExcludeStateIds,
  CENTAUR_NE1: CENTAUR_NE1,
  cleanName: cleanName,
  cleanSimpleGeom: cleanSimpleGeom,
  clipGeom: clipGeom,
  CYR_TO_LATIN: CYR_TO_LATIN,
  detectCrossKey: detectCrossKey,
  detectIslandRemote: detectIslandRemote,
  diffGeom: diffGeom,
  eu1400Resolve: eu1400Resolve,
  FilteredDefactoProxy: FilteredDefactoProxy,
  findGeojson: findGeojson,
  findRawFile: findRawFile,
  fixMojibake: fixMojibake,
  frenchDepEndonym: frenchDepEndonym,
  getMagneticTables: getMagneticTables,
  getPolityGeom: getPolityGeom,
  GREEK_TO_LATIN: GREEK_TO_LATIN,
  loadGeojsonFeatures: loadGeojsonFeatures,
  loadJsonFeatures: loadJsonFeatures,
  MAG_SHARED: MAG_SHARED,
  META_PATH: META_PATH,
  parseGpkgGeom: parseGpkgGeom,
  parseTsSafe: parseTsSafe,
  RAW_ROOT: RAW_ROOT,
  REPO_ROOT: REPO_ROOT,
  resolveAndAppend: resolveAndAppend,
  SECTIONS_CACHE_DIR: SECTIONS_CACHE_DIR,
  SETTLEMENT_RAW: SETTLEMENT_RAW,
  slugUid: slugUid,
  splitPolygons: splitPolygons,
  SUBADMIN_DIR: SUBADMIN_DIR,
  SUBADMIN_RAW: SUBADMIN_RAW,
  toLatinName: toLatinName,
  unionGeoms: unionGeoms,
  yuResolve: yuResolve
};
