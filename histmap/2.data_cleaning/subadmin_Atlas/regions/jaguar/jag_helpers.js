//Import libraries
let path = require("path");

let lib = require("../region_extractor_lib.js");

let GeosFramework = lib.GeosFramework;
let sc = lib.sc;
let uf_time = lib.uf_time;

let END_TS = uf_time.dateToTs(2026, 1, 2);
let JAGUAR_GIS_DIR = path.join(lib.SVEA_ROOT, "histmap", "1.data_raw", "population_regional", "JAGUAR", "_shared", "gis");
let JAGUAR_PLATES_DIR = path.join(lib.SVEA_ROOT, "histmap", "1.data_raw", "population_regional", "JAGUAR", "_shared", "subadmin", "parsed", "plates");
let JAGUAR_RAW_DIR = path.join(lib.SVEA_ROOT, "histmap", "1.data_raw", "population_regional", "JAGUAR", "_shared", "subadmin", "raw_sources");
let META_PATH = path.join(lib.SVEA_ROOT, "histmap", "2.data_cleaning", "subadmin_Atlas", "config", "regions", "jaguar_metadata.json5");

/**
 * Splits a Polygon or MultiPolygon GeoJSON geometry into single Polygon parts.
 * @alias jaguar.jag_helpers.splitPolygons
 * @param {Object|null} arg0_geom
 * @returns {Array<Object>}
 */
function splitPolygons (arg0_geom) {
  //Convert from parameters
  let geom = arg0_geom;

  //Declare local instance variables.
  let out = [];

  if (!geom || !geom.type) {
    //Return statement
    return out;
  }
  if (geom.type === "Polygon") {
    out.push(geom);
  } else if (geom.type === "MultiPolygon" && Array.isArray(geom.coordinates)) {
    for (let i = 0; i < geom.coordinates.length; i++) {
      out.push({ type: "Polygon", coordinates: geom.coordinates[i] });
    }
  } else if (geom.type === "GeometryCollection" && Array.isArray(geom.geometries)) {
    for (let i = 0; i < geom.geometries.length; i++) {
      let sub = splitPolygons(geom.geometries[i]);
      for (let x = 0; x < sub.length; x++) out.push(sub[x]);
    }
  }

  //Return statement
  return out;
}

/**
 * Returns ASCII-folded lowercase alphanumeric key for deterministic lookups.
 * @alias jaguar.jag_helpers.normKey
 * @param {*} arg0_s
 * @returns {string}
 */
function normKey (arg0_s) {
  //Convert from parameters
  let s_raw = arg0_s;

  //Declare local instance variables.
  let ascii_s = String(s_raw === undefined || s_raw === null ? "" : s_raw)
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^\x00-\x7F]/g, "");
  let out = ascii_s.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();

  //Return statement
  return out;
}

/**
 * Repairs and unions a list of GeoJSON geometries safely.
 * @alias jaguar.jag_helpers.safeUnion
 * @param {Array<Object|null>} arg0_geoms
 * @returns {Promise<Object|null>}
 */
async function safeUnion (arg0_geoms) {
  //Convert from parameters
  let geoms = arg0_geoms;

  //Declare local instance variables.
  let cleaned = [];
  let res = null;

  if (!Array.isArray(geoms) || geoms.length === 0) {
    //Return statement
    return null;
  }
  for (let i = 0; i < geoms.length; i++) {
    let g = geoms[i];
    if (!g) continue;
    let rg = await lib.repairGeom(g);
    if (rg) cleaned.push(rg);
  }
  if (cleaned.length === 0) {
    //Return statement
    return null;
  }
  if (cleaned.length === 1) {
    //Return statement
    return cleaned[0];
  }
  try {
    res = await lib.uGeoms(cleaned);
  } catch (e) {
    let buffered = [];
    for (let i = 0; i < cleaned.length; i++) {
      let bg = await GeosFramework.buffer(cleaned[i], 0.0);
      if (bg) buffered.push(bg);
    }
    res = buffered.length > 0 ? await lib.uGeoms(buffered) : null;
  }

  //Return statement
  return res;
}

/**
 * Clips geometry safely to mask geometry.
 * @alias jaguar.jag_helpers.safeClip
 * @param {Object|null} arg0_geom
 * @param {Object|null} arg1_mask
 * @returns {Promise<Object|null>}
 */
async function safeClip (arg0_geom, arg1_mask) {
  //Convert from parameters
  let geom = arg0_geom;
  let mask = arg1_mask;

  //Declare local instance variables.
  let out = null;

  if (!geom || !mask) {
    //Return statement
    return null;
  }
  out = await lib.clipGeom(geom, mask);

  //Return statement
  return out;
}

/**
 * Subtracts geometry B from geometry A safely.
 * @alias jaguar.jag_helpers.safeDiff
 * @param {Object|null} arg0_a
 * @param {Object|null} arg1_b
 * @returns {Promise<Object|null>}
 */
async function safeDiff (arg0_a, arg1_b) {
  //Convert from parameters
  let geom_a = arg0_a;
  let geom_b = arg1_b;

  //Declare local instance variables.
  let out = null;

  if (!geom_a) {
    //Return statement
    return null;
  }
  out = await lib.diffGeom(geom_a, geom_b);

  //Return statement
  return out;
}

/**
 * Filters MultiPolygon parts by representative point inside lat/lon limits.
 * @alias jaguar.jag_helpers.filterPartsByBounds
 * @param {Object|null} arg0_geom
 * @param {number} arg1_min_lon
 * @param {number} arg2_min_lat
 * @param {number} arg3_max_lon
 * @param {number} arg4_max_lat
 * @returns {Promise<Object|null>}
 */
async function filterPartsByBounds (arg0_geom, arg1_min_lon, arg2_min_lat, arg3_max_lon, arg4_max_lat) {
  //Convert from parameters
  let geom = arg0_geom;
  let max_lat = arg4_max_lat;
  let max_lon = arg3_max_lon;
  let min_lat = arg2_min_lat;
  let min_lon = arg1_min_lon;

  //Declare local instance variables.
  let out = null;

  if (!geom) {
    //Return statement
    return null;
  }
  out = await lib.filterParts(geom, (arg0_lat, arg1_lon) => {
    return (
      arg1_lon >= min_lon &&
      arg1_lon <= max_lon &&
      arg0_lat >= min_lat &&
      arg0_lat <= max_lat
    );
  });

  //Return statement
  return out;
}

/**
 * Removes tiny interior enclave holes smaller than `arg1_max_deg2`.
 * @alias jaguar.jag_helpers.stripSmallInteriors
 * @param {Object|null} arg0_geom
 * @param {number} [arg1_max_deg2=0.30]
 * @returns {Promise<Object|null>}
 */
async function stripSmallInteriors (arg0_geom, arg1_max_deg2) {
  //Convert from parameters
  let geom = arg0_geom;
  let max_deg2 = (arg1_max_deg2 !== undefined) ? arg1_max_deg2 : 0.30;

  //Declare local instance variables.
  let cleaned = [];
  let polys = [];
  let repaired = null;

  repaired = await lib.repairGeom(geom);
  if (!repaired) {
    //Return statement
    return null;
  }
  polys = splitPolygons(repaired);
  for (let i = 0; i < polys.length; i++) {
    let rings = polys[i].coordinates;
    if (!Array.isArray(rings) || rings.length === 0) continue;
    let keep = [rings[0]];
    for (let x = 1; x < rings.length; x++) {
      let hole_area = Math.abs(lib.ringSignedArea(rings[x]));
      if (hole_area >= max_deg2) keep.push(rings[x]);
    }
    cleaned.push({ type: "Polygon", coordinates: keep });
  }

  //Return statement
  return await safeUnion(cleaned);
}

/**
 * Parses a GeoPackage WKB blob safely into a repaired GeoJSON geometry.
 * @alias jaguar.jag_helpers.parseGpkgWkb
 * @param {Buffer|Uint8Array|null} arg0_blob
 * @returns {Promise<Object|null>}
 */
async function parseGpkgWkb (arg0_blob) {
  //Convert from parameters
  let blob = arg0_blob;

  //Declare local instance variables.
  let buf = null;
  let eb = 0;
  let flags = 0;
  let gj = null;

  if (!blob || blob.length < 10) {
    //Return statement
    return null;
  }
  buf = Buffer.isBuffer(blob) ? blob : Buffer.from(blob);
  if (buf[0] !== 0x47 || buf[1] !== 0x50) {
    //Return statement
    return null;
  }
  flags = (buf[3] >> 1) & 0x07;
  if (flags === 1) {
    eb = 32;
  } else if (flags === 2 || flags === 3) {
    eb = 48;
  } else if (flags === 4) {
    eb = 64;
  } else {
    eb = 0;
  }
  try {
    gj = await GeosFramework.wkbToGeojson(buf.subarray(8 + eb));
    if (!gj) {
      //Return statement
      return null;
    }
    //Return statement
    return await lib.repairGeom(gj);
  } catch (e) {
    //Return statement
    return null;
  }
}

/**
 * Parses RFC-4180 CSV text (with optional UTF-8 BOM) into an array of header-keyed objects.
 * @alias jaguar.jag_helpers.parseCsvRecords
 * @param {string} arg0_text
 * @returns {Array<Object>}
 */
function parseCsvRecords (arg0_text) {
  //Convert from parameters
  let text = String(arg0_text || "").replace(/^\uFEFF/, "");

  //Declare local instance variables.
  let cur = "";
  let headers = null;
  let in_quotes = false;
  let out = [];
  let row = [];

  for (let i = 0; i < text.length; i++) {
    let ch = text[i];
    if (in_quotes) {
      if (ch === "\"") {
        if (i + 1 < text.length && text[i + 1] === "\"") {
          cur += "\"";
          i += 1;
        } else {
          in_quotes = false;
        }
      } else {
        cur += ch;
      }
      continue;
    }
    if (ch === "\"") {
      in_quotes = true;
    } else if (ch === ",") {
      row.push(cur);
      cur = "";
    } else if (ch === "\r" || ch === "\n") {
      if (ch === "\r" && i + 1 < text.length && text[i + 1] === "\n") i += 1;
      row.push(cur);
      cur = "";
      if (row.length > 1 || (row.length === 1 && row[0] !== "")) {
        if (!headers) {
          headers = row;
        } else {
          let rec = {};
          for (let x = 0; x < headers.length; x++) {
            rec[headers[x]] = x < row.length ? row[x] : "";
          }
          out.push(rec);
        }
      }
      row = [];
    } else {
      cur += ch;
    }
  }
  if (cur.length > 0 || row.length > 0) {
    row.push(cur);
    if (headers && (row.length > 1 || (row.length === 1 && row[0] !== ""))) {
      let rec = {};
      for (let x = 0; x < headers.length; x++) {
        rec[headers[x]] = x < row.length ? row[x] : "";
      }
      out.push(rec);
    }
  }

  //Return statement
  return out;
}

/**
 * Reads shapefile records + GeoJSON geometries cleanly, handling mixed UTF-8 / Latin-1 DBFs.
 * @alias jaguar.jag_helpers.readShpRows
 * @param {string} arg0_path
 * @returns {Promise<Array<{ properties: Object, geometry: Object }>>}
 */
async function readShpRows (arg0_path) {
  //Convert from parameters
  let shp_path = arg0_path;

  //Declare local instance variables.
  let features = await lib.loadShapefileFeatures(shp_path, undefined, "utf8");
  let has_bad = false;

  for (let i = 0; i < features.length; i++) {
    let props = features[i].properties || {};
    let vals = Object.values(props);
    for (let x = 0; x < vals.length; x++) {
      if (typeof vals[x] === "string" && vals[x].indexOf("\uFFFD") !== -1) {
        has_bad = true;
        break;
      }
    }
    if (has_bad) break;
  }
  if (has_bad) {
    features = await lib.loadShapefileFeatures(shp_path, undefined, "latin1");
  }

  //Return statement
  return features;
}

/**
 * Computes Voronoi polygon cells from `[x, y]` points bounded by `arg1_envelope_geom`.
 * @alias jaguar.jag_helpers.voronoiCells
 * @param {Array<Array<number>>} arg0_points
 * @param {Object|null} arg1_envelope_geom
 * @returns {Promise<Array<Object>>}
 */
async function voronoiCells (arg0_points, arg1_envelope_geom) {
  //Convert from parameters
  let envelope_geom = arg1_envelope_geom;
  let points = arg0_points;

  //Declare local instance variables.
  let b = GeosFramework.bounds(envelope_geom);
  let cells = [];
  let env_gj = null;
  let mp_gj = { type: "MultiPoint", coordinates: points };
  let p_env = 0;
  let p_mp = 0;
  let p_vor = 0;
  let vor_gj = null;

  if (!Array.isArray(points) || points.length < 4) {
    //Return statement
    return cells;
  }
  if (b) {
    env_gj = GeosFramework.makeBox(b[0], b[1], b[2], b[3]);
  }
  let { geos, helpers } = await GeosFramework.initGeos();
  try {
    p_mp = helpers.geojsonToGeosGeom(mp_gj, geos);
    if (env_gj) p_env = helpers.geojsonToGeosGeom(env_gj, geos);
    p_vor = geos.GEOSVoronoiDiagram(p_mp, p_env, 0.0, 0);
    if (!p_vor || geos.GEOSisEmpty(p_vor)) {
      //Return statement
      return cells;
    }
    vor_gj = helpers.geosGeomToGeojson(p_vor, geos);
    cells = splitPolygons(vor_gj);
  } finally {
    if (p_vor) geos.GEOSGeom_destroy(p_vor);
    if (p_env) geos.GEOSGeom_destroy(p_env);
    if (p_mp) geos.GEOSGeom_destroy(p_mp);
  }

  //Return statement
  return cells;
}

/**
 * Resolves display name and endonym pair from an ADM2 fixes lookup table.
 * @alias jaguar.jag_helpers.fixAdm2Name
 * @param {string} arg0_raw_nm
 * @param {Object} arg1_table
 * @param {string|null} [arg2_default_endo=null]
 * @returns {Array<string>}
 */
function fixAdm2Name (arg0_raw_nm, arg1_table, arg2_default_endo) {
  //Convert from parameters
  let default_endo = (arg2_default_endo !== undefined) ? arg2_default_endo : null;
  let raw_nm = arg0_raw_nm;
  let table = arg1_table || {};

  //Declare local instance variables.
  let val = table[raw_nm];

  if (val === undefined || val === null) {
    //Return statement
    return [raw_nm, default_endo || raw_nm];
  }
  if (typeof val === "object") {
    //Return statement
    return [val.name || raw_nm, val.endonym || raw_nm];
  }

  //Return statement
  return [String(val), String(val)];
}

/**
 * Creates JAGUAR entity emitter with occupation stripping and sovereign-duplicate filtering.
 * @alias jaguar.jag_helpers.makeEmitter
 * @param {Object} arg0_defacto_idx
 * @returns {Object}
 */
function makeEmitter (arg0_defacto_idx) {
  //Convert from parameters
  let defacto_idx = arg0_defacto_idx;

  //Declare local instance variables.
  let excl_sids = new Set([
    4771, 5039, 5556, 5923, 6021, 6164, 6265, 6274, 6279, 6445, 6460,
    6587, 6888, 6946, 6950, 6957, 7165, 7478, 7492
  ]);
  let excluded = [];
  let records = [];
  let span_col_prefixes = [
    "JAGUAR::IND1600_", "JAGUAR::IND18C_", "JAGUAR::INT1786_", "JAGUAR::PROV1786_",
    "JAGUAR::INDPM_", "JAGUAR::INDJUR90_", "JAGUAR::DECM_", "JAGUAR::CUB_DEMO_",
    "JAGUAR::PRI_DEMO_", "JAGUAR::JAM_SPANISH_"
  ];
  let t_1903_pan = uf_time.dateToTs(1903, 11, 3);

  for (let i = 0; i < defacto_idx.polities.length; i++) {
    let pobj = defacto_idx.polities[i];
    let ct_l = String(pobj.control_type || "").toLowerCase();
    let nm_l = String(pobj.name || "").toLowerCase();
    if (ct_l.indexOf("military occupation") !== -1 || nm_l.indexOf("military occupation") !== -1) {
      excl_sids.add(Number(pobj.state_id));
    }
  }

  let getCountryExcl = (arg0_uid) => {
    let uid = arg0_uid;
    let is_span_col = span_col_prefixes.some((arg0_p) => uid.startsWith(arg0_p)) && uid.indexOf("MIGUGUPE") === -1;

    if (is_span_col) return new Set([1667, 4044, 4078, 5308]);
    if (uid.startsWith("JAGUAR::MEX_ADM") || uid.startsWith("JAGUAR::OAX_")) return new Set([6330, 4836, 7532, 7609]);
    if (uid.startsWith("JAGUAR::GTM_ADM")) return new Set([6577, 4836, 7532, 7609, 6253, 6284]);
    if (uid.startsWith("JAGUAR::BLZ_ADM")) return new Set([6577, 6330]);
    if (uid.startsWith("JAGUAR::SLV_ADM") || uid.startsWith("JAGUAR::SLV_MUN44")) return new Set([6330, 6253, 6251]);
    if (uid.startsWith("JAGUAR::HND_ADM")) return new Set([6330, 6284, 6251]);
    if (uid.startsWith("JAGUAR::NIC_ADM") || uid.startsWith("JAGUAR::NIC_ZELAYA")) return new Set([6253, 6259]);
    if (uid.startsWith("JAGUAR::CRI_ADM")) return new Set([6251, 6747, 6901]);
    if (uid.startsWith("JAGUAR::ATG_ADM")) return new Set([4740, 4811, 6660, 7606, 7613]);
    if (uid.startsWith("JAGUAR::HTI_")) return new Set([6545]);
    if (uid.startsWith("JAGUAR::DOM_1844") || uid.startsWith("JAGUAR::DOM_ADM")) return new Set([6489]);
    return new Set();
  };

  let expandWithoutOccupations = async (arg0_uid, arg1_ivs, arg2_adm, arg3_is_isl, arg4_allow_rem) => {
    let expanded_ivs = [];
    let country_excl = getCountryExcl(arg0_uid);
    let is_pan = arg0_uid.startsWith("JAGUAR::PAN_");
    let sorted_ivs = arg1_ivs.slice().sort((a, b) => Number(a.t_start) - Number(b.t_start));

    for (let i = 0; i < sorted_ivs.length; i++) {
      let iv = sorted_ivs[i];
      let t0 = Number(iv.t_start);
      let t1 = (iv.t_end !== undefined && iv.t_end !== null) ? Number(iv.t_end) : END_TS;
      if (t1 <= t0) continue;
      if (iv.state_id_override !== undefined && iv.state_id_override !== null) {
        expanded_ivs.push(iv);
        continue;
      }
      let g_norm = await sc.repairAndNormaliseGeom(iv.geom);
      if (!g_norm) continue;
      let is_isl = Boolean(iv.is_island !== undefined ? iv.is_island : arg3_is_isl);
      let allow_rem = Boolean(iv.allow_remote !== undefined ? iv.allow_remote : arg4_allow_rem);
      let iv_excl = new Set(excl_sids);
      country_excl.forEach((arg0_s) => iv_excl.add(arg0_s));
      if (is_pan) {
        iv_excl.add(6259);
        if (t0 >= t_1903_pan) {
          iv_excl.add(6747);
          iv_excl.add(6902);
        }
      }
      let tr = await defacto_idx.expandSovereigntyTransitions(g_norm, t0, t1, is_isl, allow_rem, iv_excl);
      if (!tr || tr.length === 0) continue;
      let has_direct_overlap = tr.some((arg0_pair) => Number(arg0_pair[1].distance_deg || 0.0) === 0.0);
      let kept = [];
      for (let x = 0; x < tr.length; x++) {
        let t_sub = tr[x][0];
        let match = tr[x][1];
        let dist_deg = Number(match.distance_deg || 0.0);
        if (has_direct_overlap && dist_deg > 0.0) continue;
        let sid = Number(match.state_id);
        let sub_end = (x + 1 < tr.length) ? tr[x + 1][0] : t1;
        if (sub_end <= t_sub) continue;
        if (Number(arg2_adm) === 1 && !iv.allow_large_constituent) {
          let [is_dup] = await defacto_idx.checkSovereignDuplicate(g_norm, t_sub, 0.90);
          if (is_dup) continue;
        }
        if (kept.length > 0 && kept[kept.length - 1].state_id_override === sid) {
          kept[kept.length - 1].t_end = sub_end;
        } else {
          let iv_sub = Object.assign({}, iv, {
            t_start: t_sub,
            t_end: sub_end,
            geom: g_norm,
            state_id_override: sid
          });
          kept.push(iv_sub);
        }
      }
      for (let x = 0; x < kept.length; x++) expanded_ivs.push(kept[x]);
    }
    return expanded_ivs;
  };

  let emit = async (arg0_uid, arg1_adm, arg2_ivs, arg3_is_island, arg4_allow_remote, arg5_fast, arg6_crk) => {
    let is_island = Boolean(arg3_is_island);
    let allow_rem = Boolean(arg4_allow_remote || is_island);
    let resolved_ivs = await expandWithoutOccupations(arg0_uid, arg2_ivs, arg1_adm, is_island, allow_rem);
    if (!resolved_ivs || resolved_ivs.length === 0) {
      excluded.push({ entity_uid: arg0_uid, adm_level: arg1_adm, reason: "no_active_non_occupation_polity" });
      return;
    }
    let [events, reason] = await sc.resolveTimelineWithDefacto(resolved_ivs, defacto_idx, is_island, allow_rem);
    if (!events) {
      excluded.push({ entity_uid: arg0_uid, adm_level: arg1_adm, reason: reason });
      return;
    }
    let rec = {
      entity_uid: arg0_uid,
      region: "JAGUAR",
      adm_level: Number(arg1_adm),
      is_island: is_island,
      allow_remote_polity: allow_rem,
      timeline: events
    };
    if (arg6_crk) rec.cross_region_key = arg6_crk;
    records.push(rec);
    if (records.length % 500 === 0) {
      console.log(`[extract_jaguar] Resolved ${records.length} entities (excluded=${excluded.length})...`);
    }
  };

  //Return statement
  return {
    emit: emit,
    getExcluded: () => excluded,
    getRecords: () => records
  };
}

module.exports = {
  END_TS: END_TS,
  filterPartsByBounds: filterPartsByBounds,
  fixAdm2Name: fixAdm2Name,
  JAGUAR_GIS_DIR: JAGUAR_GIS_DIR,
  JAGUAR_PLATES_DIR: JAGUAR_PLATES_DIR,
  JAGUAR_RAW_DIR: JAGUAR_RAW_DIR,
  makeEmitter: makeEmitter,
  META_PATH: META_PATH,
  normKey: normKey,
  parseCsvRecords: parseCsvRecords,
  parseGpkgWkb: parseGpkgWkb,
  readShpRows: readShpRows,
  safeClip: safeClip,
  safeDiff: safeDiff,
  safeUnion: safeUnion,
  splitPolygons: splitPolygons,
  stripSmallInteriors: stripSmallInteriors,
  voronoiCells: voronoiCells
};
