//Import modules
let fs = require("node:fs");
let path = require("node:path");
let lib = require(path.join(__dirname, "..", "region_extractor_lib.js"));
let ip = require(path.join(__dirname, "indus_pool.js"));

//Initialise constants
let GeosFramework = lib.GeosFramework;
let uf_time = lib.uf_time;

let INDUS_RAW = path.join(lib.SVEA_ROOT, "histmap", "1.data_raw", "population_regional", "INDUS", "_shared", "subadmin");
let META_PATH = path.join(lib.SVEA_ROOT, "histmap", "2.data_cleaning", "subadmin_Atlas", "config", "regions", "indus_metadata.json5");

let RAJ_REGIMES = [
  [uf_time.dateToTs(1600, 1, 1), uf_time.dateToTs(1858, 8, 2), 4717],
  [uf_time.dateToTs(1858, 8, 2), uf_time.dateToTs(1947, 8, 15), 6477]
];
let LKA_REGIMES = [
  [uf_time.dateToTs(1796, 2, 14), uf_time.dateToTs(1948, 2, 4), 5590],
  [uf_time.dateToTs(1948, 2, 4), uf_time.dateToTs(1972, 5, 22), 7345],
  [uf_time.dateToTs(1972, 5, 22), uf_time.dateToTs(1978, 9, 7), 7526],
  [uf_time.dateToTs(1978, 9, 7), uf_time.dateToTs(2026, 1, 2), 7586]
];
let IND_REGIMES = [
  [uf_time.dateToTs(1947, 8, 15), uf_time.dateToTs(1950, 1, 26), 7336],
  [uf_time.dateToTs(1950, 1, 26), uf_time.dateToTs(2026, 1, 2), 7365]
];
let PAK_REGIMES = [
  [uf_time.dateToTs(1947, 8, 14), uf_time.dateToTs(1956, 3, 23), 7335],
  [uf_time.dateToTs(1956, 3, 23), uf_time.dateToTs(2026, 1, 2), 7399]
];

//Initialise functions
{
  let asArray = function (arg0_v) {
    if (arg0_v === undefined || arg0_v === null) return [];
    //Return statement
    return Array.isArray(arg0_v) ? arg0_v : [arg0_v];
  };

  let extractXmlText = function (arg0_node) {
    if (arg0_node === undefined || arg0_node === null) return "";
    if (typeof arg0_node === "string" || typeof arg0_node === "number") return String(arg0_node);
    if (Array.isArray(arg0_node)) return arg0_node.map(extractXmlText).join("");
    if (typeof arg0_node === "object") {
      if (arg0_node["#text"] !== undefined) return String(arg0_node["#text"]);
      let out = "";
      for (let [k, v] of Object.entries(arg0_node)) {
        if (!k.startsWith("@_")) out += extractXmlText(v);
      }
      //Return statement
      return out;
    }
    //Return statement
    return "";
  };

  /**
   * Normalises text to lowercase ASCII alphanumeric key.
   * @alias indus_utils.normKey
   *
   * @param {string} arg0_text
   *
   * @returns {string}
   */
  let normKey = function (arg0_text) {
    //Return statement
    return ip.nk(arg0_text);
  };

  /**
   * Normalises shapefile typos in Indian state/UT names.
   * @alias indus_utils.cleanIndiaStateName
   *
   * @param {string} arg0_state
   *
   * @returns {string}
   */
  let cleanIndiaStateName = function (arg0_state) {
    //Convert from parameters
    let s = String(arg0_state || "").trim();
    let fixes = ip.getIndusTables().fixes || {};
    //Return statement
    return fixes[s] || s;
  };

  /**
   * Normalises census shapefile typos, spacing, ampersands, and abbreviations in Indian district names.
   * @alias indus_utils.cleanIndiaDistrictName
   *
   * @param {string} arg0_dist
   *
   * @returns {string}
   */
  let cleanIndiaDistrictName = function (arg0_dist) {
    //Convert from parameters
    let s = String(arg0_dist || "").trim().replace(/\s+/g, " ");

    //Guard clauses
    if (s === "Leh (ladakh)" || s === "Leh (Ladakh)") return "Leh";
    if (s === "Y.s.r.") return "YSR Kadapa";
    if (s === "Senapati (Excl. 3 sub-divisions)") return "Senapati";
    if (s === "Sant Ravi Das Nagar(bhadohi)" || s === "Sant Ravidas Nagar Bhadohi") {
      return "Sant Ravidas Nagar (Bhadohi)";
    }
    if (s === "24 - Parganas") return "24 Parganas";
    if (s === "Lahul & Spiti") return "Lahaul and Spiti";

    //Function body
    s = s.replace(/&/g, " and ").replace(/\s+/g, " ").trim();
    s = s.replace(/\s*\(/g, " (").replace(/\s*-\s*/g, "-");
    s = s.replace(/([(-])([a-z])/g, function (m, p1, p2) { return p1 + p2.toUpperCase(); });

    //Return statement
    return s;
  };

  /**
   * Normalises shapefile typos in Pakistani district/division names.
   * @alias indus_utils.cleanPakistanName
   *
   * @param {string} arg0_name
   *
   * @returns {string}
   */
  let cleanPakistanName = function (arg0_name) {
    //Convert from parameters
    let s = String(arg0_name || "").trim().replace(/\s+/g, " ");
    //Return statement
    return (s === "Sheikhpura") ? "Sheikhupura" : s;
  };

  /**
   * Normalises raw geoBoundaries ADM3 names to clean Latin English strings.
   * @alias indus_utils.cleanAdm3Name
   *
   * @param {string} arg0_raw
   *
   * @returns {string}
   */
  let cleanAdm3Name = function (arg0_raw) {
    //Convert from parameters
    let s = String(arg0_raw || "").replace(/\*/g, "").replace(/_/g, " ").trim();

    //Declare local instance variables
    let alpha = s.replace(/[^a-zA-Z]/g, "");
    let upper_cnt = 0;

    //Function body
    for (let i = 0; i < alpha.length; i++) {
      if (alpha[i] >= "A" && alpha[i] <= "Z") upper_cnt++;
    }
    if (s === s.toUpperCase() || (s.length > 4 && alpha.length > 0 && upper_cnt > 0.7*alpha.length)) {
      s = s.toLowerCase().replace(/(^|[\s(-])([a-z])/g, function (m, p1, p2) {
        return p1 + p2.toUpperCase();
      });
    }
    s = s.replace(/\s*\(M\)$/, "").replace(/\s+ST$/, "").replace(/\s+Ii$/, " II");
    s = s.replace(/([a-zA-Z])\(/g, "$1 (").replace(/\.([A-Za-z])/g, ". $1");

    //Return statement
    return s.replace(/\s+/g, " ").trim();
  };

  /**
   * Returns curated authentic regional-script endonym for an Indian ADM2 district.
   * @alias indus_utils.getIndiaAdm2Endonym
   *
   * @param {string} arg0_dist
   * @param {string} arg1_state
   * @param {Object} arg2_ind_endo
   *
   * @returns {string}
   */
  let getIndiaAdm2Endonym = function (arg0_dist, arg1_state, arg2_ind_endo) {
    //Convert from parameters
    let dk = normKey(arg0_dist);
    let st_clean = cleanIndiaStateName(arg1_state).toLowerCase();
    let state_to_grp = ip.getIndusTables().STATE_TO_SCRIPT_GRP || {};
    let grp = state_to_grp[st_clean];

    //Function body
    let tbl = arg2_ind_endo[grp];
    if (!tbl || tbl[dk] === undefined) {
      throw new Error(`Missing curated Indian ADM2 endonym for (${grp}, '${arg0_dist}' -> '${dk}') in '${st_clean}'`);
    }

    //Return statement
    return tbl[dk];
  };

  /**
   * Returns curated authentic Urdu script endonym for a Pakistani division or district.
   * @alias indus_utils.getPakistanAdm2Endonym
   *
   * @param {string} arg0_name
   * @param {Object} arg1_pak_divs
   * @param {Object} arg2_pak_dists
   * @param {boolean} [arg3_is_div=false]
   *
   * @returns {string}
   */
  let getPakistanAdm2Endonym = function (arg0_name, arg1_pak_divs, arg2_pak_dists, arg3_is_div) {
    //Convert from parameters
    let nk_val = normKey(arg0_name);
    let tbl = arg3_is_div ? arg1_pak_divs : arg2_pak_dists;

    //Guard clauses
    if (!tbl || tbl[nk_val] === undefined) {
      throw new Error(`Missing curated Pakistani ADM2 endonym for (div=${Boolean(arg3_is_div)}, '${arg0_name}' -> '${nk_val}')`);
    }

    //Return statement
    return tbl[nk_val];
  };

  /**
   * Parses OHM date strings cleanly to UF timestamps.
   * @alias indus_utils.parseOhmTs
   *
   * @param {string} arg0_str
   * @param {boolean} [arg1_is_end=false]
   *
   * @returns {number|null}
   */
  let parseOhmTs = function (arg0_str, arg1_is_end) {
    if (!arg0_str || String(arg0_str).trim() === "") {
      //Return statement
      return arg1_is_end ? uf_time.dateToTs(2026, 1, 2) : null;
    }
    let parsed = uf_time.parseDateStr(String(arg0_str));
    if (!parsed) return null;
    //Return statement
    return uf_time.dateToTs(parsed[0], parsed[1], parsed[2]);
  };

  /**
   * Loads a traced HGIS GeoJSON plate keyed by feature name.
   * @alias indus_utils.loadTracedPlate
   *
   * @param {string} arg0_name
   *
   * @returns {Promise<Object>}
   */
  let loadTracedPlate = async function (arg0_name) {
    //Convert from parameters
    let p = path.join(INDUS_RAW, "georef", `traced_${arg0_name}.geojson`);
    let gj = JSON.parse(fs.readFileSync(p, "utf8"));
    let feats = gj.features || [];
    let out = {};

    //Function body
    for (let i = 0; i < feats.length; i++) {
      let f = feats[i];
      let nm = (f.properties || {}).name;
      let g = f.geometry ? await lib.repairGeom(f.geometry) : null;
      if (nm && g) out[nm] = g;
    }

    //Return statement
    return out;
  };

  /**
   * Reads sheet 1 rows from an `.xlsx` workbook into an array of row arrays.
   * @alias indus_utils.readXlsxRows
   *
   * @param {string} arg0_path
   *
   * @returns {Array<Array<string>>}
   */
  let readXlsxRows = function (arg0_path) {
    //Declare local instance variables
    let rows = [];
    let sst = [];
    let zf = lib.openZip(arg0_path);

    //Function body
    let sst_ent = zf.getEntry("xl/sharedStrings.xml");
    if (sst_ent) {
      let sst_xml = lib.parseXml(sst_ent.getData().toString("utf8"), { ignoreAttributes: false, trimValues: false });
      let sis = asArray((sst_xml.sst || {}).si);
      for (let i = 0; i < sis.length; i++) {
        sst.push(extractXmlText(sis[i]));
      }
    }

    let sh_ent = zf.getEntry("xl/worksheets/sheet1.xml");
    if (!sh_ent) return rows;
    let sh_xml = lib.parseXml(sh_ent.getData().toString("utf8"), { ignoreAttributes: false, trimValues: false });
    let sheet_data = (sh_xml.worksheet || {}).sheetData || {};
    let row_elems = asArray(sheet_data.row);

    for (let i = 0; i < row_elems.length; i++) {
      let cells = asArray(row_elems[i].c);
      let row_vals = [];
      for (let x = 0; x < cells.length; x++) {
        let c = cells[x];
        let tp = c["@_t"];
        let v = c.v;
        if (v === undefined || v === null) {
          row_vals.push("");
        } else if (tp === "s") {
          row_vals.push(sst[parseInt(v, 10)] || "");
        } else {
          row_vals.push(String(v));
        }
      }
      rows.push(row_vals);
    }

    //Return statement
    return rows;
  };

  /**
   * Splits intervals along known sovereign regime boundaries `[[t_start, t_end, state_id], ...]`.
   * @alias indus_utils.splitByRegimes
   *
   * @param {Array<Object>} arg0_ivs
   * @param {Array<Array<number>>} arg1_regimes
   *
   * @returns {Array<Object>}
   */
  let splitByRegimes = function (arg0_ivs, arg1_regimes) {
    //Declare local instance variables
    let end_cap = uf_time.dateToTs(2026, 1, 2);
    let out = [];

    //Function body
    for (let i = 0; i < arg0_ivs.length; i++) {
      let iv = arg0_ivs[i];
      if (iv.state_id_override !== undefined && iv.state_id_override !== null) {
        out.push(iv);
        continue;
      }
      let a = parseInt(iv.t_start, 10);
      let b = (iv.t_end !== undefined && iv.t_end !== null) ? parseInt(iv.t_end, 10) : end_cap;
      let matched_any = false;
      for (let x = 0; x < arg1_regimes.length; x++) {
        let [r0, r1, rsid] = arg1_regimes[x];
        let s0 = Math.max(a, r0);
        let s1 = Math.min(b, r1);
        if (s1 > s0) {
          let sub = Object.assign({}, iv, { state_id_override: rsid, t_end: s1, t_start: s0 });
          out.push(sub);
          matched_any = true;
        }
      }
      if (!matched_any) out.push(iv);
    }

    //Return statement
    return out;
  };

  /**
   * Loads `INDUS/_shared/subadmin/parsed/modern_geoms.json`.
   * @alias indus_utils.loadModernGeomsJson
   *
   * @returns {Object}
   */
  let loadModernGeomsJson = function () {
    let p = path.join(INDUS_RAW, "parsed", "modern_geoms.json");
    //Return statement
    return JSON.parse(fs.readFileSync(p, "utf8"));
  };

  /**
   * Loads `INDUS/_shared/subadmin/parsed/atlas_sa_cache.json` if present on disk.
   * @alias indus_utils.loadAtlasSaCacheJson
   *
   * @returns {Object|null}
   */
  let loadAtlasSaCacheJson = function () {
    let p = path.join(INDUS_RAW, "parsed", "atlas_sa_cache.json");
    if (!fs.existsSync(p)) return null;
    //Return statement
    return JSON.parse(fs.readFileSync(p, "utf8"));
  };

  /**
   * Builds the simplified natural land boundary polygon for INDUS (`indus_core_poly`).
   * @alias indus_utils.buildIndusCorePoly
   *
   * @param {Object} arg0_geoms
   * @param {string} arg1_raw_dir
   *
   * @returns {Promise<Object|null>}
   */
  let buildIndusCorePoly = async function (arg0_geoms, arg1_raw_dir) {
    //Declare local instance variables
    let dom_geoms = [];
    let simpBuf = async function (arg_g) {
      if (!arg_g) return;
      let gs = await GeosFramework.simplify(arg_g, 0.015, true);
      let gb = gs ? await lib.repairGeom(gs) : await lib.repairGeom(arg_g);
      if (gb) dom_geoms.push(gb);
    };

    //Function body
    let pak_vals = Array.isArray(arg0_geoms.pak_adm1) ? arg0_geoms.pak_adm1 : Object.values(arg0_geoms.pak_adm1 || {});
    for (let i = 0; i < pak_vals.length; i++) {
      let item = pak_vals[i];
      await simpBuf((item && item.geometry) ? item.geometry : item);
    }
    for (let g of Object.values(arg0_geoms.lka_provs || {})) await simpBuf(g);
    for (let g of Object.values(arg0_geoms.bgd_divs || {})) await simpBuf(g);
    for (let g of Object.values(arg0_geoms.npl_provs || {})) await simpBuf(g);
    for (let u of (arg0_geoms.btn_adm1 || [])) await simpBuf(u.geometry);

    let dm_feats = await lib.loadShapefileFeatures(path.join(arg1_raw_dir, "dm_2001_Dist.shp"));
    for (let i = 0; i < dm_feats.length; i++) {
      await simpBuf(dm_feats[i][1]);
    }
    if (dom_geoms.length === 0) return null;

    let u = await lib.uGeoms(dom_geoms);
    if (!u) return null;
    let ub = await GeosFramework.buffer(u, 0.025, 4);
    let us = ub ? await GeosFramework.simplify(ub, 0.008, true) : null;

    //Return statement
    return us ? await lib.repairGeom(us) : u;
  };

  /**
   * Returns historical British India province regime timeline for `(state_key, dist_key)`.
   * @alias indus_utils.britishProvinceRegimes
   *
   * @param {string} arg0_sk
   * @param {string} arg1_dk
   *
   * @returns {Array<Array>}
   */
  let britishProvinceRegimes = function (arg0_sk, arg1_dk) {
    //Convert from parameters
    let dk = arg1_dk;
    let sk = arg0_sk;

    //Declare local instance variables
    let berar_dists = new Set(["akola", "amravati", "amraoti", "buldana", "washim", "yavatmal", "yeotmal"]);
    let east_bengal_1905 = new Set(["malda", "jalpaiguri", "dinajpur"]);
    let oudh_dists = new Set(["bahraich", "barabanki", "faizabad", "gonda", "hardoi", "kheri", "lucknow", "pratapgarh", "rae bareli", "raebareli", "sitapur", "sultanpur", "unnao"]);

    //Function body
    if (sk === "uttarpradesh" || sk === "uttarakhand") {
      if (oudh_dists.has(dk)) {
        return [
          [1872, 1, 1, 1877, 1, 1, "Oudh Province"],
          [1877, 1, 1, 1902, 3, 22, "North-Western Provinces and Oudh"],
          [1902, 3, 22, 1947, 8, 15, "United Provinces of Agra and Oudh"]
        ];
      }
      return [
        [1872, 1, 1, 1877, 1, 1, "North-Western Provinces"],
        [1877, 1, 1, 1902, 3, 22, "North-Western Provinces and Oudh"],
        [1902, 3, 22, 1947, 8, 15, "United Provinces of Agra and Oudh"]
      ];
    }
    if (sk === "bihar" || sk === "jharkhand") {
      return [
        [1872, 1, 1, 1912, 3, 22, "Bengal Presidency"],
        [1912, 3, 22, 1936, 4, 1, "Bihar and Orissa Province"],
        [1936, 4, 1, 1947, 8, 15, "Bihar Province"]
      ];
    }
    if (sk === "odisha") {
      if (dk === "sambalpur") {
        return [
          [1872, 1, 1, 1905, 10, 16, "Central Provinces"],
          [1905, 10, 16, 1912, 3, 22, "Bengal Presidency"],
          [1912, 3, 22, 1936, 4, 1, "Bihar and Orissa Province"],
          [1936, 4, 1, 1947, 8, 15, "Orissa Province"]
        ];
      }
      if (dk === "ganjam") {
        return [
          [1872, 1, 1, 1936, 4, 1, "Madras Presidency"],
          [1936, 4, 1, 1947, 8, 15, "Orissa Province"]
        ];
      }
      return [
        [1872, 1, 1, 1912, 3, 22, "Bengal Presidency"],
        [1912, 3, 22, 1936, 4, 1, "Bihar and Orissa Province"],
        [1936, 4, 1, 1947, 8, 15, "Orissa Province"]
      ];
    }
    if (sk === "westbengal") {
      if (dk === "manbhum") {
        return [
          [1872, 1, 1, 1912, 3, 22, "Bengal Presidency"],
          [1912, 3, 22, 1936, 4, 1, "Bihar and Orissa Province"],
          [1936, 4, 1, 1947, 8, 15, "Bihar Province"]
        ];
      }
      if (east_bengal_1905.has(dk)) {
        return [
          [1872, 1, 1, 1905, 10, 16, "Bengal Presidency"],
          [1905, 10, 16, 1912, 3, 22, "Eastern Bengal and Assam"],
          [1912, 3, 22, 1947, 8, 15, "Bengal Presidency"]
        ];
      }
      return [[1872, 1, 1, 1947, 8, 15, "Bengal Presidency"]];
    }
    if (["assam", "meghalaya", "mizoram", "nagaland"].includes(sk)) {
      return [
        [1872, 1, 1, 1874, 2, 6, "Bengal Presidency"],
        [1874, 2, 6, 1905, 10, 16, "Assam Province"],
        [1905, 10, 16, 1912, 3, 22, "Eastern Bengal and Assam"],
        [1912, 3, 22, 1947, 8, 15, "Assam Province"]
      ];
    }
    if (["madhyapradesh", "chhattisgarh", "maharashtra"].includes(sk) && berar_dists.has(dk)) {
      return [
        [1872, 1, 1, 1903, 10, 1, "Berar"],
        [1903, 10, 1, 1947, 8, 15, "Central Provinces and Berar"]
      ];
    }
    if (sk === "madhyapradesh" || sk === "chhattisgarh" || (sk === "maharashtra" && ["bhandara", "chanda", "nagpur", "wardha"].includes(dk))) {
      return [
        [1872, 1, 1, 1903, 10, 1, "Central Provinces"],
        [1903, 10, 1, 1947, 8, 15, "Central Provinces and Berar"]
      ];
    }
    if (["gujarat", "maharashtra", "karnataka"].includes(sk) && !["bellary", "coorg", "southkanara"].includes(dk)) {
      return [[1872, 1, 1, 1947, 8, 15, "Bombay Presidency"]];
    }
    if (["andhrapradesh", "tamilnadu", "kerala", "karnataka"].includes(sk) && dk !== "coorg") {
      return [
        [1872, 1, 1, 1937, 4, 1, "Madras Presidency"],
        [1937, 4, 1, 1947, 8, 15, "Madras Province"]
      ];
    }
    if (dk === "coorg") return [[1872, 1, 1, 1947, 8, 15, "Coorg Province"]];
    if (dk === "ajmer") return [[1872, 1, 1, 1947, 8, 15, "Ajmer-Merwara"]];
    if (dk === "delhi") {
      return [
        [1872, 1, 1, 1912, 10, 1, "Punjab Province"],
        [1912, 10, 1, 1947, 8, 15, "Delhi Province"]
      ];
    }
    if (["punjab", "haryana", "himachalpradesh"].includes(sk)) {
      return [[1872, 1, 1, 1947, 8, 15, "Punjab Province"]];
    }
    if (sk === "andamanandnicobarislands") {
      return [[1872, 1, 1, 1947, 8, 15, "Andaman and Nicobar Islands"]];
    }

    //Return statement
    return [[1872, 1, 1, 1947, 8, 15, "Bengal Presidency"]];
  };

  let indus_utils = {
    britishProvinceRegimes: britishProvinceRegimes,
    buildIndusCorePoly: buildIndusCorePoly,
    cleanAdm3Name: cleanAdm3Name,
    cleanIndiaDistrictName: cleanIndiaDistrictName,
    cleanIndiaStateName: cleanIndiaStateName,
    cleanPakistanName: cleanPakistanName,
    getIndiaAdm2Endonym: getIndiaAdm2Endonym,
    getPakistanAdm2Endonym: getPakistanAdm2Endonym,
    IND_REGIMES: IND_REGIMES,
    INDUS_RAW: INDUS_RAW,
    LKA_REGIMES: LKA_REGIMES,
    loadAtlasSaCacheJson: loadAtlasSaCacheJson,
    loadModernGeomsJson: loadModernGeomsJson,
    loadTracedPlate: loadTracedPlate,
    META_PATH: META_PATH,
    normKey: normKey,
    PAK_REGIMES: PAK_REGIMES,
    parseOhmTs: parseOhmTs,
    RAJ_REGIMES: RAJ_REGIMES,
    readXlsxRows: readXlsxRows,
    splitByRegimes: splitByRegimes
  };

  if (typeof global !== "undefined") global.indus_utils = indus_utils;
  if (typeof module !== "undefined" && module.exports) module.exports = indus_utils;
}
