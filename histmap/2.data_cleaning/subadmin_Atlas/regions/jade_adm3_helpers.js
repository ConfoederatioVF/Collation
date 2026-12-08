//Import modules
let fs = require("node:fs");
let path = require("node:path");
let { pinyin } = require("pinyin-pro");
let shapefile = require("shapefile");
let lib = require(path.join(__dirname, "region_extractor_lib.js"));

//Initialise constants
let GeosFramework = lib.GeosFramework;
let JADE_SHARED_DIR = path.join(lib.SVEA_ROOT, "histmap", "1.data_raw", "population_regional", "JADE", "_shared");
let CENSUS_CACHE_DIR = path.join(JADE_SHARED_DIR, "censuses", "cache");
let GIS_CACHE_DIR = path.join(JADE_SHARED_DIR, "gis");
let GLOBAL_MUNI_DIR = path.join(lib.SVEA_ROOT, "histmap", "1.data_raw", "population_regional", "_shared", "gis_cache", "global_municipal_boundaries");
let RAW_SOURCES_DIR = path.join(JADE_SHARED_DIR, "subadmin", "raw_sources");

let ACCENT_MAP = {
  "ā": "a", "á": "a", "ǎ": "a", "à": "a", "ä": "a", "â": "a",
  "ē": "e", "é": "e", "ě": "e", "è": "e", "ë": "e", "ê": "e",
  "ī": "i", "í": "i", "ǐ": "i", "ì": "i", "ï": "i", "î": "i",
  "ō": "o", "ó": "o", "ǒ": "o", "ò": "o", "ö": "o", "ô": "o",
  "ū": "u", "ú": "u", "ǔ": "u", "ù": "u", "ü": "u", "û": "u",
  "ǖ": "u", "ǘ": "u", "ǚ": "u", "ǜ": "u",
  "Ā": "A", "Á": "A", "Ǎ": "A", "À": "A", "Ä": "A",
  "Ē": "E", "É": "E", "Ě": "E", "È": "E",
  "Ī": "I", "Í": "I", "Ǐ": "I", "Ì": "I",
  "Ō": "O", "Ó": "O", "Ǒ": "O", "Ò": "O", "Ö": "O",
  "Ū": "U", "Ú": "U", "Ǔ": "U", "Ù": "U", "Ü": "U",
  "\u2019": "'", "\u2018": "'", "\u2013": "-", "\u2014": "-"
};
let CJK_CYR_RE = /[\u0600-\u06FF\u0400-\u04FF\u4E00-\u9FFF\u3040-\u30FF\uAC00-\uD7AF\u0F00-\u0FFF\u1800-\u18AF]+/g;
let ETHNIC_ZH_RE = /(?:维吾尔|哈萨克|柯尔克孜|蒙古|藏族|羌族|回族|壮族|苗族|彝族|布依族|侗族|瑶族|白族|土家族|哈尼族|傣族|黎族|傈僳族|佤族|畲族|高山族|拉祜族|水族|东乡族|纳西族|景颇族|土族|达斡尔族|仫佬族|锡伯族|保安族|裕固族|京族|塔塔尔族|独龙族|鄂伦春族|赫哲族|门巴族|珞巴族|基诺族|朝鲜族|满族|各族|族)+/g;

let _static_leiii_zh_map = null;
let _jade_tables_cache = null;

//Initialise functions
{
  let getJadeTables = function () {
    if (_jade_tables_cache === null) _jade_tables_cache = lib.loadRegionTables("jade");
    //Return statement
    return _jade_tables_cache;
  };

  let getStaticLeiiiZhMap = function () {
    if (_static_leiii_zh_map === null) {
      _static_leiii_zh_map = {};
      let cands = [
        path.join(JADE_SHARED_DIR, "scripts", "leiii_zh_latin_lookup.json"),
        path.join(JADE_SHARED_DIR, "subadmin", "leiii_zh_latin_lookup.json")
      ];
      for (let i = 0; i < cands.length; i++) {
        if (fs.existsSync(cands[i])) {
          let d = JSON.parse(fs.readFileSync(cands[i], "utf8"));
          _static_leiii_zh_map = Object.assign({}, d.by_zh || {});
          break;
        }
      }
    }
    //Return statement
    return _static_leiii_zh_map;
  };

  /**
   * Strips tone diacritics to clean ASCII Latin.
   * @alias jade_adm3_helpers.asciiPinyinFallback
   *
   * @param {string} arg0_text
   *
   * @returns {string}
   */
  let asciiPinyinFallback = function (arg0_text) {
    //Convert from parameters
    let text = String(arg0_text || "");

    //Return statement
    return text.normalize("NFKD").replace(/[\u0300-\u036f]/g, "").replace(/[^\x00-\x7F]/g, "").trim();
  };

  /**
   * Collapses whitespace and strips leading/trailing space.
   * @alias jade_adm3_helpers.cleanLatin
   *
   * @param {string} arg0_text
   *
   * @returns {string}
   */
  let cleanLatin = function (arg0_text) {
    //Convert from parameters
    let text = String(arg0_text || "").trim();

    //Return statement
    return text.replace(/\s+/g, " ");
  };

  /**
   * Returns true if string contains any CJK Unified Ideograph.
   * @alias jade_adm3_helpers.isCjk
   *
   * @param {string} arg0_text
   *
   * @returns {boolean}
   */
  let isCjk = function (arg0_text) {
    //Convert from parameters
    let text = String(arg0_text || "");

    //Return statement
    return /[\u4e00-\u9fff]/.test(text);
  };

  /**
   * Returns true if string contains any Cyrillic character.
   * @alias jade_adm3_helpers.isCyrl
   *
   * @param {string} arg0_text
   *
   * @returns {boolean}
   */
  let isCyrl = function (arg0_text) {
    //Convert from parameters
    let text = String(arg0_text || "");

    //Return statement
    return /[\u0400-\u04ff]/.test(text);
  };

  /**
   * Normalises Mongolian Latin names across BGN/PCGN and NSO transliterations.
   * @alias jade_adm3_helpers.normMngKey
   *
   * @param {string} arg0_text
   *
   * @returns {string}
   */
  let normMngKey = function (arg0_text) {
    //Convert from parameters
    let s = asciiPinyinFallback(arg0_text).toLowerCase();

    //Function body
    s = s.replace(/'/g, "").replace(/-/g, "").replace(/ /g, "");
    s = s.replace(/kh/g, "x").replace(/ts/g, "c").replace(/zh/g, "j").replace(/ch/g, "c");
    s = s.replace(/oo/g, "u").replace(/o/g, "u");

    //Return statement
    return s;
  };

  /**
   * Normalises Taiwan township Romanisation across Wade-Giles, Tongyong, and Hanyu Pinyin.
   * @alias jade_adm3_helpers.normTwnKey
   *
   * @param {string} arg0_text
   *
   * @returns {string}
   */
  let normTwnKey = function (arg0_text) {
    //Convert from parameters
    let s = asciiPinyinFallback(arg0_text).toLowerCase().replace(/[^a-z]/g, "");

    //Declare local instance variables
    let suffixes = ["district", "township", "city", "town"];

    //Function body
    for (let i = 0; i < suffixes.length; i++) {
      let suf = suffixes[i];
      if (s.endsWith(suf) && s.length > suf.length + 1) {
        s = s.slice(0, -suf.length);
        break;
      }
    }

    //Return statement
    return s;
  };

  /**
   * Parses RFC-4180 CSV text (including large quoted WKT fields) into row objects.
   * @alias jade_adm3_helpers.parseCsvRows
   *
   * @param {string} arg0_text
   *
   * @returns {Array<Object>}
   */
  let parseCsvRows = function (arg0_text) {
    //Convert from parameters
    let raw = String(arg0_text || "");
    if (raw.charCodeAt(0) === 0xFEFF) raw = raw.slice(1);

    //Declare local instance variables
    let field = "";
    let in_quotes = false;
    let out_rows = [];
    let row = [];

    //Function body
    for (let i = 0; i < raw.length; i++) {
      let ch = raw[i];
      if (in_quotes) {
        if (ch === "\"") {
          if (i + 1 < raw.length && raw[i + 1] === "\"") {
            field += "\"";
            i++;
          } else {
            in_quotes = false;
          }
        } else {
          field += ch;
        }
      } else {
        if (ch === "\"") {
          in_quotes = true;
        } else if (ch === ",") {
          row.push(field);
          field = "";
        } else if (ch === "\r" || ch === "\n") {
          if (ch === "\r" && i + 1 < raw.length && raw[i + 1] === "\n") i++;
          row.push(field);
          field = "";
          if (row.length > 1 || row[0] !== "") out_rows.push(row);
          row = [];
        } else {
          field += ch;
        }
      }
    }
    if (field.length > 0 || row.length > 0) {
      row.push(field);
      if (row.length > 1 || row[0] !== "") out_rows.push(row);
    }
    if (out_rows.length < 2) return [];

    let headers = out_rows[0];
    let records = [];
    for (let i = 1; i < out_rows.length; i++) {
      let cells = out_rows[i];
      let obj = {};
      for (let x = 0; x < headers.length; x++) {
        obj[headers[x]] = (x < cells.length) ? cells[x] : "";
      }
      records.push(obj);
    }

    //Return statement
    return records;
  };

  /**
   * Parses WKT `POLYGON` or `MULTIPOLYGON` text cleanly into a GeoJSON geometry object.
   * @alias jade_adm3_helpers.parseWktGeom
   *
   * @param {string} arg0_wkt
   *
   * @returns {Object|null}
   */
  let parseWktGeom = function (arg0_wkt) {
    //Convert from parameters
    let s = String(arg0_wkt || "").trim();
    if (!s) return null;

    let parseRing = function (arg0_ring_str) {
      let parts = arg0_ring_str.trim().split(",");
      let ring = [];
      for (let i = 0; i < parts.length; i++) {
        let nums = parts[i].trim().split(/\s+/);
        if (nums.length >= 2) {
          let x = parseFloat(nums[0]);
          let y = parseFloat(nums[1]);
          if (Number.isFinite(x) && Number.isFinite(y)) ring.push([x, y]);
        }
      }
      if (ring.length >= 3 && (ring[0][0] !== ring[ring.length - 1][0] || ring[0][1] !== ring[ring.length - 1][1])) {
        ring.push([ring[0][0], ring[0][1]]);
      }
      return ring;
    };

    let splitTopLevelGroups = function (arg0_inner) {
      let groups = [];
      let depth = 0;
      let start = -1;
      for (let i = 0; i < arg0_inner.length; i++) {
        let c = arg0_inner[i];
        if (c === "(") {
          if (depth === 0) start = i + 1;
          depth++;
        } else if (c === ")") {
          depth--;
          if (depth === 0 && start >= 0) {
            groups.push(arg0_inner.slice(start, i));
            start = -1;
          }
        }
      }
      return groups;
    };

    let parsePolyBody = function (arg0_body) {
      let ring_strs = splitTopLevelGroups(arg0_body);
      let rings = [];
      for (let i = 0; i < ring_strs.length; i++) {
        let r = parseRing(ring_strs[i]);
        if (r.length >= 4) rings.push(r);
      }
      return rings;
    };

    let up = s.toUpperCase();
    let idx = s.indexOf("(");
    if (idx < 0) return null;
    let body = s.slice(idx + 1, s.lastIndexOf(")"));

    if (up.startsWith("MULTIPOLYGON")) {
      let poly_strs = splitTopLevelGroups(body);
      let polys = [];
      for (let i = 0; i < poly_strs.length; i++) {
        let rings = parsePolyBody(poly_strs[i]);
        if (rings.length > 0) polys.push(rings);
      }
      if (polys.length === 0) return null;
      //Return statement
      return (polys.length === 1) ? { coordinates: polys[0], type: "Polygon" } : { coordinates: polys, type: "MultiPolygon" };
    }
    if (up.startsWith("POLYGON")) {
      let rings = parsePolyBody(body);
      if (rings.length === 0) return null;
      //Return statement
      return { coordinates: rings, type: "Polygon" };
    }

    //Return statement
    return null;
  };

  /**
   * Converts any string to clean Latin transliteration with zero CJK/Cyrillic/Arabic.
   * @alias jade_adm3_helpers.toCleanLatin
   *
   * @param {string} arg0_text
   *
   * @returns {string}
   */
  let toCleanLatin = function (arg0_text) {
    //Convert from parameters
    let raw = String(arg0_text || "").trim();

    //Declare local instance variables
    let s = "";

    //Function body
    for (let i = 0; i < raw.length; i++) {
      let ch = raw[i];
      s += (ACCENT_MAP[ch] !== undefined) ? ACCENT_MAP[ch] : ch;
    }
    s = s.replace(/\(\s*\d{3,4}\s*-\s*\d{0,4}\s*\)/g, "");
    s = s.replace(CJK_CYR_RE, " ");
    s = s.replace(/[^A-Za-z0-9\s\-\.'()/]+/g, " ");
    s = s.replace(/\s+/g, " ").replace(/^[ \-_,;.]+|[ \-_,;.]+$/g, "");
    if (/^\d+$/.test(s)) return "";

    //Return statement
    return s;
  };

  /**
   * Transliterates a Chinese prefecture/city CJK name into clean English/Pinyin.
   * @alias jade_adm3_helpers.zhPrefectureToLatin
   *
   * @param {string} arg0_zh
   *
   * @returns {string}
   */
  let zhPrefectureToLatin = function (arg0_zh) {
    //Convert from parameters
    let s = String(arg0_zh || "").trim();

    //Declare local instance variables
    let special_cities = getJadeTables().SPECIAL_ZH_CITIES || {};
    let static_map = getStaticLeiiiZhMap();

    //Guard clauses
    if (!s) return "";
    if (special_cities[s]) return special_cities[s];
    if (static_map[s]) return static_map[s];

    //Function body
    let s_clean = s.replace(ETHNIC_ZH_RE, "");
    s_clean = s_clean.replace(/(?:特别行政区|自治州|自治区|自治县|地区|林区|市|盟|县|区)$/, "").trim();
    if (!s_clean) s_clean = s;
    if (special_cities[`${s_clean}市`]) return special_cities[`${s_clean}市`];
    if (static_map[`${s_clean}市`]) return static_map[`${s_clean}市`];

    let raw_py = pinyin(s_clean, { toneType: "none", type: "array" }) || [];
    let toks = [];
    for (let i = 0; i < raw_py.length; i++) {
      let tok = String(raw_py[i] || "").trim();
      if (/^[A-Za-z]+$/.test(tok)) toks.push(tok);
    }
    if (toks.length === 0) return "";

    let joined = toks.join("");
    let py = joined.charAt(0).toUpperCase() + joined.slice(1).toLowerCase();
    if (s.endsWith("地区")) return `${py} Prefecture`;
    if (s.endsWith("盟")) return `${py} League`;
    if (s.endsWith("县")) return `${py} County`;

    //Return statement
    return py;
  };

  /**
   * Loads 369 PRC+HK+MO prefecture-level units with WKT geometries and 2010/2020 census populations.
   * @alias jade_adm3_helpers.loadLeiiiPrefectures
   *
   * @returns {Promise<Array<Object>>}
   */
  let loadLeiiiPrefectures = async function () {
    //Declare local instance variables
    let p = path.join(CENSUS_CACHE_DIR, "leiii_census_city_2010-2020_v1.csv");
    let rows = parseCsvRows(fs.readFileSync(p, "utf8"));
    let tbls = getJadeTables();
    let homonym_map = tbls.HOMONYM_BY_ADCODE || {};
    let units = [];
    let xpcc_cities = tbls.XPCC_CITIES || {};
    let zh_prov_map = tbls._zh_prov_map || {};

    //Function body
    for (let i = 0; i < rows.length; i++) {
      let r = rows[i];
      let city_zh = String(r.city || "").trim();
      if (city_zh === "三沙市") continue;
      let wkt_s = String(r.coord || "").trim();
      if (!wkt_s) continue;
      let g_raw = parseWktGeom(wkt_s);
      if (!g_raw) continue;
      let g = await lib.reprojectXian80Geom(g_raw);
      if (!g || (await GeosFramework.area(g)) <= 0) continue;

      let adcode = String(r.city_code || "").trim();
      let nm = homonym_map[adcode] || zhPrefectureToLatin(city_zh);
      if (!nm) continue;

      let code = `prc_${adcode || (units.length + 1)}`;
      let p10_raw = parseFloat(r.popu_2010);
      let p20_raw = parseFloat(r.popu_2020);
      let p10 = Number.isFinite(p10_raw) ? p10_raw : null;
      let p20 = Number.isFinite(p20_raw) ? p20_raw : null;

      let xpcc_info = xpcc_cities[code];
      if (xpcc_info) {
        let xs = xpcc_info.series || {};
        let vals = Object.values(xs);
        p10 = Number(xs["2010"] !== undefined ? xs["2010"] : Math.min(...vals));
        p20 = Number(xs["2020"] !== undefined ? xs["2020"] : Math.max(...vals));
      }
      if (p10 === null && p20 !== null) p10 = Math.round(p20*0.92);
      if (p20 === null && p10 !== null) p20 = Math.round(p10*1.05);

      let prov_zh = String(r.province || "").trim();
      let prov_en = zh_prov_map[prov_zh] || zhPrefectureToLatin(prov_zh);
      let is_cs = ["香港特别行政区", "澳门特别行政区", "北京市", "上海市", "天津市"].includes(city_zh);
      let is_isl = (prov_zh === "海南省") || (city_zh === "舟山市");

      units.push({
        code: code,
        created: xpcc_info ? parseInt(xpcc_info.created, 10) : 1949,
        geometry: g,
        is_city_state: is_cs,
        is_island: is_isl,
        name: nm,
        parent: xpcc_info ? xpcc_info.parent : null,
        pop_2010: p10,
        pop_2020: p20,
        prov_en: prov_en,
        xpcc_series: xpcc_info ? xpcc_info.series : null
      });
    }

    //Return statement
    return units;
  };

  /**
   * Loads Taiwan township/district CJK names and points from `geonames_TW.zip`.
   * @alias jade_adm3_helpers.loadGeonamesTwnLookup
   *
   * @returns {{ name_map: Object, pts: Array<Array> }}
   */
  let loadGeonamesTwnLookup = function () {
    //Declare local instance variables
    let name_map = {};
    let pts = [];
    let zp = path.join(CENSUS_CACHE_DIR, "geonames_TW.zip");

    //Guard clauses
    if (!fs.existsSync(zp)) return { name_map: name_map, pts: pts };

    //Function body
    let zf = lib.openZip(zp);
    let ent = zf.getEntry("TW.txt");
    if (!ent) return { name_map: name_map, pts: pts };
    let lines = ent.getData().toString("utf8").split(/\r?\n/);

    for (let i = 0; i < lines.length; i++) {
      let parts = lines[i].split("\t");
      if (parts.length < 8) continue;
      let fclass = parts[6];
      let fcode = parts[7];
      if (fclass !== "A" && !["PPL", "PPLA", "PPLA2", "PPLA3", "PPLX"].includes(fcode)) continue;
      let alts = parts[3].split(",").map(function (t) { return t.trim(); }).filter(Boolean);
      let cjk_alts = alts.filter(isCjk);
      if (cjk_alts.length === 0) continue;
      let cjk_best = cjk_alts.find(function (t) { return /[區鄉鎮市]$/.test(t); }) || cjk_alts[0];
      let cands = [parts[1], parts[2]].concat(alts);
      for (let x = 0; x < cands.length; x++) {
        if (!isCjk(cands[x])) {
          let k = normTwnKey(cands[x]);
          if (k && name_map[k] === undefined) name_map[k] = cjk_best;
        }
      }
      let lat = parseFloat(parts[4]);
      let lon = parseFloat(parts[5]);
      if (Number.isFinite(lat) && Number.isFinite(lon)) {
        if (fclass === "A" || /[區鄉鎮市]$/.test(cjk_best)) {
          pts.push([{ coordinates: [lon, lat], type: "Point" }, cjk_best, fcode]);
        }
      }
    }

    //Return statement
    return { name_map: name_map, pts: pts };
  };

  /**
   * Loads Mongolia sum Cyrillic names and points from `geonames_MN.zip`.
   * @alias jade_adm3_helpers.loadGeonamesMngLookup
   *
   * @returns {{ name_map: Object, pts: Array<Array> }}
   */
  let loadGeonamesMngLookup = function () {
    //Declare local instance variables
    let name_map = {};
    let pts = [];
    let zp = path.join(CENSUS_CACHE_DIR, "geonames_MN.zip");

    //Guard clauses
    if (!fs.existsSync(zp)) return { name_map: name_map, pts: pts };

    //Function body
    let zf = lib.openZip(zp);
    let ent = zf.getEntry("MN.txt");
    if (!ent) return { name_map: name_map, pts: pts };
    let lines = ent.getData().toString("utf8").split(/\r?\n/);

    for (let i = 0; i < lines.length; i++) {
      let parts = lines[i].split("\t");
      if (parts.length < 8) continue;
      let fclass = parts[6];
      let fcode = parts[7];
      if (fclass !== "A" && !["PPL", "PPLA", "PPLA2"].includes(fcode)) continue;
      let alts = parts[3].split(",").map(function (t) { return t.trim(); }).filter(Boolean);
      let cy_alts = alts.filter(isCyrl);
      if (cy_alts.length === 0) continue;
      let cy_best = cy_alts[0];
      let cands = [parts[1], parts[2]].concat(alts);
      for (let x = 0; x < cands.length; x++) {
        if (!isCyrl(cands[x])) {
          let k = normMngKey(cands[x]);
          if (k && name_map[k] === undefined) name_map[k] = cy_best;
        }
      }
      let lat = parseFloat(parts[4]);
      let lon = parseFloat(parts[5]);
      if (Number.isFinite(lat) && Number.isFinite(lon)) {
        if (fclass === "A" || fcode.startsWith("PPL")) {
          pts.push([{ coordinates: [lon, lat], type: "Point" }, cy_best, fcode]);
        }
      }
    }

    //Return statement
    return { name_map: name_map, pts: pts };
  };

  /**
   * Loads Hartwell county shapefiles (`_c.shp`) while deduplicating by `code`.
   * @alias jade_adm3_helpers.loadHartwellCounties
   *
   * @param {Array<string>} arg0_shp_paths
   * @param {Object} arg1_zh_map
   * @param {Function} arg2_load_fn
   *
   * @returns {Promise<Array<Object>>}
   */
  let loadHartwellCounties = async function (arg0_shp_paths, arg1_zh_map, arg2_load_fn) {
    //Convert from parameters
    let load_fn = arg2_load_fn;
    let shp_paths = arg0_shp_paths;
    let zh_map = arg1_zh_map;

    //Declare local instance variables
    let out = [];
    let rows = await load_fn(shp_paths, true, zh_map, 1.0);
    let seen_codes = new Set();

    //Function body
    for (let i = 0; i < rows.length; i++) {
      let r = rows[i];
      let cd = r.code || "";
      if (cd.startsWith("Y9") || cd.startsWith("Y12")) continue;
      if (cd && seen_codes.has(cd)) continue;
      if (cd) seen_codes.add(cd);
      out.push(r);
    }

    //Return statement
    return out;
  };

  /**
   * Loads CHGIS v6 1911 county polygons (`v6_1911_cnty_pgn_utf.shp`) in WGS84.
   * @alias jade_adm3_helpers.loadChgis1911Counties
   *
   * @param {Function} [arg0_reproj_fn]
   *
   * @returns {Promise<Array<Object>>}
   */
  let loadChgis1911Counties = async function (arg0_reproj_fn) {
    //Convert from parameters
    let reproj_fn = arg0_reproj_fn || lib.reprojectXian80Geom;

    //Declare local instance variables
    let out = [];
    let zp = path.join(GIS_CACHE_DIR, "chgis_v6_1911_utf8_v6_1911_cnty_pgn_utf.zip");

    //Function body
    let zf = lib.openZip(zp);
    let entries = zf.getEntries();
    let shp_ent = entries.find(function (e) { return !e.isDirectory && e.entryName.endsWith(".shp"); });
    if (!shp_ent) return out;
    let base = shp_ent.entryName.slice(0, -4);
    let dbf_ent = entries.find(function (e) { return e.entryName === `${base}.dbf`; });
    let src = await shapefile.open(shp_ent.getData(), dbf_ent ? dbf_ent.getData() : undefined, { encoding: "utf8" });

    while (true) {
      let rec = await src.read();
      if (rec.done) break;
      if (!rec.value || !rec.value.geometry) continue;
      let pr = rec.value.properties || {};
      let nm = cleanLatin(pr.NAME_PY);
      let endo = String(pr.NAME_FT || "").trim();
      let ty = cleanLatin(pr.TYPE_PY);
      let lev1 = cleanLatin(pr.LEV1_PY);
      let sys_id = String(pr.SYS_ID || "").trim();
      if (!nm || !endo || lev1 === "Xizang" || ty === "Gedifang") continue;
      let g = await lib.repairGeom(await reproj_fn(rec.value.geometry));
      if (!g || (await lib.approxKm2(g)) < 1.0) continue;
      out.push({
        endonym: endo,
        geometry: g,
        lev1_py: lev1,
        name: nm,
        sys_id: sys_id,
        type_py: ty
      });
    }

    //Return statement
    return out;
  };

  /**
   * Loads PRC 1990 county polygons (`v5_1900_cnty_1990.shp`) with clean UTF-8 endonyms.
   * @alias jade_adm3_helpers.loadPrc1990Counties
   *
   * @param {Object} arg0_leiii_by_cd
   * @param {Object} arg1_s2t_map
   * @param {Function} [arg2_reproj_fn]
   *
   * @returns {Promise<Array<Object>>}
   */
  let loadPrc1990Counties = async function (arg0_leiii_by_cd, arg1_s2t_map, arg2_reproj_fn) {
    //Convert from parameters
    let leiii_by_cd = arg0_leiii_by_cd || {};
    let reproj_fn = arg2_reproj_fn || lib.reprojectXian80Geom;
    let s2t_map = arg1_s2t_map || {};

    //Declare local instance variables
    let out = [];
    let t2s_map = {};
    let zp = path.join(GIS_CACHE_DIR, "v5_Hartwell_2010.zip");

    //Function body
    for (let [k, v] of Object.entries(s2t_map)) {
      if (k.length === 1 && v.length === 1) t2s_map[v] = k;
    }
    let zf = lib.openZip(zp);
    let base = "v5_Hartwell/v5_1900_cnty_1990";
    let shp_ent = zf.getEntry(`${base}.shp`);
    let dbf_ent = zf.getEntry(`${base}.dbf`);
    if (!shp_ent || !dbf_ent) return out;
    let src = await shapefile.open(shp_ent.getData(), dbf_ent.getData(), { encoding: "big5" });

    let idx = 0;
    while (true) {
      let rec = await src.read();
      if (rec.done) break;
      idx++;
      if (!rec.value || !rec.value.geometry) continue;
      let pr = rec.value.properties || {};
      let cd = String(pr.GB_CODE_EN || "").trim();
      let nm = cleanLatin(pr.PINYIN_NAM);
      if (!nm) continue;
      let endo = leiii_by_cd[cd] || "";
      if (!endo) {
        let raw_ch = String(pr.CHARACTER_ || "").trim().replace(/ㄦ/g, "兒");
        let buf = "";
        for (let i = 0; i < raw_ch.length; i++) buf += (t2s_map[raw_ch[i]] || raw_ch[i]);
        endo = buf;
      }
      if (!endo || endo.includes("\ufffd")) continue;
      let g = await lib.repairGeom(await reproj_fn(rec.value.geometry));
      if (!g || (await lib.approxKm2(g)) < 1.0) continue;
      out.push({
        endonym: endo,
        gb_code: cd,
        geometry: g,
        idx: idx,
        name: nm
      });
    }

    //Return statement
    return out;
  };

  /**
   * Loads all 2,777 PRC county/district polygons from LEIII with clean Latin names.
   * @alias jade_adm3_helpers.loadLeiii20102020Counties
   *
   * @param {Object} arg0_fixes_by_code
   * @param {Function} [arg1_jcd_fn]
   *
   * @returns {Promise<{ rows: Array<Object>, by_code: Object }>}
   */
  let loadLeiii20102020Counties = async function (arg0_fixes_by_code, arg1_jcd_fn) {
    //Convert from parameters
    let fixes_by_code = arg0_fixes_by_code || {};
    let jcd_fn = arg1_jcd_fn || zhPrefectureToLatin;

    //Declare local instance variables
    let by_code = {};
    let csv_p = path.join(CENSUS_CACHE_DIR, "leiii_census_county_2010-2020_v1.csv");
    let gb_p = path.join(GLOBAL_MUNI_DIR, "gb_CHN_ADM3.geojson");
    let hw1990_nm = {};
    let out = [];
    let zp = path.join(GIS_CACHE_DIR, "v5_Hartwell_2010.zip");

    //Function body
    let zf = lib.openZip(zp);
    let base = "v5_Hartwell/v5_1900_cnty_1990";
    let shp_ent = zf.getEntry(`${base}.shp`);
    let dbf_ent = zf.getEntry(`${base}.dbf`);
    if (shp_ent && dbf_ent) {
      let src = await shapefile.open(shp_ent.getData(), dbf_ent.getData(), { encoding: "big5" });
      while (true) {
        let rec = await src.read();
        if (rec.done) break;
        let pr = (rec.value && rec.value.properties) ? rec.value.properties : {};
        let cd = String(pr.GB_CODE_EN || "").trim();
        let py = cleanLatin(pr.PINYIN_NAM);
        if (cd && py) hw1990_nm[cd] = py;
      }
    }

    let gb_feats = JSON.parse(fs.readFileSync(gb_p, "utf8")).features || [];
    let gb_geoms = [];
    let gb_names = [];
    let gb_boxes = [];
    for (let i = 0; i < gb_feats.length; i++) {
      let ft = gb_feats[i];
      if (!ft.geometry) continue;
      let bb = GeosFramework.bounds(ft.geometry);
      if (!bb) continue;
      gb_geoms.push(ft.geometry);
      gb_names.push(String((ft.properties || {}).shapeName || "").trim());
      gb_boxes.push(bb);
    }
    let tree = GeosFramework.buildSpatialIndex(gb_boxes);

    let rows = parseCsvRows(fs.readFileSync(csv_p, "utf8"));
    let isl_codes = new Set(["330902", "330903", "330921", "330922", "350128", "350527", "370681", "330305", "440881", "440823"]);

    for (let i = 0; i < rows.length; i++) {
      let row = rows[i];
      let cd = String(row.county_code || "").trim();
      let endo = String(row.county || "").trim();
      let p_cd = String(row.province_code || "").trim();
      if (!cd || !endo || ["810000", "820000", "710000"].includes(p_cd) || cd === "350527") continue;
      by_code[cd] = endo;
      let wkt_s = String(row.coord || "").trim();
      if (!wkt_s) continue;
      let g_raw = parseWktGeom(wkt_s);
      if (!g_raw) continue;
      let g = await lib.reprojectXian80Geom(g_raw);
      if (!g || (await lib.approxKm2(g)) < 1.0) continue;

      let lat_nm = fixes_by_code[cd];
      if (!lat_nm && hw1990_nm[cd]) lat_nm = hw1990_nm[cd];
      if (!lat_nm && typeof jcd_fn === "function") {
        let cand = jcd_fn(endo);
        if (cand && !isCjk(cand) && !cand.startsWith("Unit")) lat_nm = cand;
      }
      if (!lat_nm) {
        let rp = await GeosFramework.representativePoint(g);
        if (rp) {
          let rp_pt = { coordinates: rp, type: "Point" };
          let hit = null;
          let cands = tree.search(rp[0], rp[1], rp[0], rp[1]);
          for (let x = 0; x < cands.length; x++) {
            let gi = cands[x];
            if (await GeosFramework.contains(gb_geoms[gi], rp_pt)) {
              hit = gb_names[gi];
              break;
            }
          }
          if (hit && !isCjk(hit)) lat_nm = asciiPinyinFallback(hit);
        }
      }
      if (!lat_nm || isCjk(lat_nm)) lat_nm = `County ${cd}`;
      lat_nm = asciiPinyinFallback(lat_nm);
      let is_isl = cd.startsWith("46") || isl_codes.has(cd);
      out.push({
        county_code: cd,
        endonym: endo,
        geometry: g,
        is_island: is_isl,
        name: lat_nm
      });
    }

    //Return statement
    return { by_code: by_code, rows: out };
  };

  /**
   * Loads 368 Taiwan ADM2 townships/districts with Traditional Chinese endonyms.
   * @alias jade_adm3_helpers.loadTaiwanAdm2Townships
   *
   * @returns {Promise<Array<Object>>}
   */
  let loadTaiwanAdm2Townships = async function () {
    //Declare local instance variables
    let gb_p = path.join(RAW_SOURCES_DIR, "gb_TWN_ADM2.geojson");
    let feats = JSON.parse(fs.readFileSync(gb_p, "utf8")).features || [];
    let { name_map, pts } = loadGeonamesTwnLookup();
    let manual_twn = getJadeTables().manual_twn || {};
    let out = [];

    //Function body
    for (let i = 0; i < feats.length; i++) {
      let ft = feats[i];
      let nm = cleanLatin((ft.properties || {}).shapeName || "");
      let g = await lib.repairGeom(ft.geometry);
      if (!nm || !g || (await lib.approxKm2(g)) < 0.5) continue;
      let k = normTwnKey(nm);
      let endo = manual_twn[k] || name_map[k] || null;
      if (!endo) {
        let best_d = 0.35;
        let cen = await GeosFramework.centroid(g);
        for (let x = 0; x < pts.length; x++) {
          let [pt, cjk, fcd] = pts[x];
          if (await GeosFramework.contains(g, pt)) {
            endo = cjk;
            if (fcd.startsWith("ADM")) break;
          } else if (cen) {
            let d = Math.hypot(cen[0] - pt.coordinates[0], cen[1] - pt.coordinates[1]);
            if (d < best_d) {
              best_d = d;
              endo = cjk;
            }
          }
        }
      }
      if (!endo) endo = nm;
      out.push({
        endonym: endo,
        geometry: g,
        idx: i + 1,
        name: nm
      });
    }

    //Return statement
    return out;
  };

  /**
   * Loads 339 Mongolia ADM2 sums with Cyrillic endonyms.
   * @alias jade_adm3_helpers.loadMongoliaAdm2Sums
   *
   * @returns {Promise<Array<Object>>}
   */
  let loadMongoliaAdm2Sums = async function () {
    //Declare local instance variables
    let gb_p = path.join(GLOBAL_MUNI_DIR, "gb_MNG_ADM2.geojson");
    let feats = JSON.parse(fs.readFileSync(gb_p, "utf8")).features || [];
    let { name_map, pts } = loadGeonamesMngLookup();
    let manual_mng = getJadeTables().manual_mng || {};
    let out = [];

    //Function body
    for (let i = 0; i < feats.length; i++) {
      let ft = feats[i];
      let nm = cleanLatin((ft.properties || {}).shapeName || "");
      let g = await lib.repairGeom(ft.geometry);
      if (!nm || !g || (await lib.approxKm2(g)) < 0.5) continue;
      let k = normMngKey(nm);
      let endo = manual_mng[k] || name_map[k] || null;
      if (!endo) {
        let best_d = 0.5;
        let cen = await GeosFramework.centroid(g);
        for (let x = 0; x < pts.length; x++) {
          let [pt, cy, fcd] = pts[x];
          if (await GeosFramework.contains(g, pt)) {
            endo = cy;
            if (fcd === "ADM2") break;
          } else if (cen) {
            let d = Math.hypot(cen[0] - pt.coordinates[0], cen[1] - pt.coordinates[1]);
            if (d < best_d) {
              best_d = d;
              endo = cy;
            }
          }
        }
      }
      if (!endo) endo = nm;
      out.push({
        endonym: endo,
        geometry: g,
        idx: i + 1,
        name: nm
      });
    }

    //Return statement
    return out;
  };

  let jade_adm3_helpers = {
    asciiPinyinFallback: asciiPinyinFallback,
    CENSUS_CACHE_DIR: CENSUS_CACHE_DIR,
    cleanLatin: cleanLatin,
    GIS_CACHE_DIR: GIS_CACHE_DIR,
    GLOBAL_MUNI_DIR: GLOBAL_MUNI_DIR,
    isCjk: isCjk,
    isCyrl: isCyrl,
    JADE_SHARED_DIR: JADE_SHARED_DIR,
    loadChgis1911Counties: loadChgis1911Counties,
    loadGeonamesMngLookup: loadGeonamesMngLookup,
    loadGeonamesTwnLookup: loadGeonamesTwnLookup,
    loadHartwellCounties: loadHartwellCounties,
    loadLeiii20102020Counties: loadLeiii20102020Counties,
    loadLeiiiPrefectures: loadLeiiiPrefectures,
    loadMongoliaAdm2Sums: loadMongoliaAdm2Sums,
    loadPrc1990Counties: loadPrc1990Counties,
    loadTaiwanAdm2Townships: loadTaiwanAdm2Townships,
    normMngKey: normMngKey,
    normTwnKey: normTwnKey,
    parseCsvRows: parseCsvRows,
    parseWktGeom: parseWktGeom,
    RAW_SOURCES_DIR: RAW_SOURCES_DIR,
    toCleanLatin: toCleanLatin,
    zhPrefectureToLatin: zhPrefectureToLatin
  };

  if (typeof global !== "undefined") global.jade_adm3_helpers = jade_adm3_helpers;
  if (typeof module !== "undefined" && module.exports) module.exports = jade_adm3_helpers;

  if (require.main === module) {
    console.log("[jade_adm3_helpers] Module ready:", Object.keys(jade_adm3_helpers).join(", "));
  }
}
