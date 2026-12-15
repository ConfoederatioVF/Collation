//Import modules
let fs = require("node:fs");
let path = require("node:path");
let shapefile = require("shapefile");
let lib = require(path.join(__dirname, "..", "region_extractor_lib.js"));

//Initialise constants
let GeosFramework = lib.GeosFramework;
let uf_time = lib.uf_time;

let HB_SHARED = path.join(lib.SVEA_ROOT, "histmap", "1.data_raw", "population_regional", "HANDBOOK", "_shared");
let HB_GIS = path.join(HB_SHARED, "gis");
let HB_SG = path.join(HB_GIS, "scraped_hgis");
let HB_GB = path.join(HB_GIS, "historical_subadmin", "geoboundaries");
let HB_PLATES = path.join(HB_SHARED, "subadmin", "parsed");
let HB_CC = path.join(HB_SHARED, "censuses", "cache");
let SHARED_GIS = path.join(lib.SVEA_ROOT, "histmap", "1.data_raw", "population_regional", "_shared", "gis_cache");
let NICETHI_GB = path.join(lib.SVEA_ROOT, "histmap", "1.data_raw", "population_regional", "NICETHI", "_shared", "gis", "scraped_hgis", "modern_admins", "geoboundaries");
let META_PATH = path.join(lib.SVEA_ROOT, "histmap", "2.data_cleaning", "subadmin_Atlas", "config", "regions", "handbook_metadata.json5");

let ISLAND_RE = new RegExp(
  "(cyprus|kypros|kibris|bahrain|muharraq|socotra|qeshm|kish|hormuz|arwad|djerba|bozcaada|gokceada|adalar|failaka|bubiyan|hidaybu|qalansiyah)",
  "i"
);
let NON_ADMIN_FACILITY_RE = new RegExp(
  "(airport|aeropuerto|aéroport|flughafen|bandara|airfield|runway|" +
  "saif\\s*zone|free\\s*zone|freezone|university\\s*city|bee['’]?ah|flag\\s*island|mina\\s*al\\s*arab|" +
  "sharjah\\s*port|shuwaikh\\s*port|minaa\\s*salman|mina\\s*doha|" +
  "police\\s*department|port\\s+.*police|cemeter|makaber|sikrab|scrap|" +
  "racing\\s*track|camel\\s*racing|mubarakiya\\s*camps|green\\s*belt|sea\\s*front|coast\\s*strip|" +
  "diplomatic\\s*area|ardhiya\\s*(?:herafiya|hkomeya|makhzen)|" +
  "shuwaikh\\s*(?:health|educational|commercial|industrial)|" +
  "(?:ajman|al\\s*jerf|jahra|sulaibiya|sitra|salman)\\s*industrial|" +
  "industrial\\s*area|emirates\\s*industrial\\s*city|al\\s*sajaa\\s*industrial\\s*suburb|" +
  "national\\s*park|military\\s*base|reservoir|waterbody|water\\s*body|unincorporated\\s*reserve)",
  "i"
);
let REMOTE_ISLAND_RE = /(socotra|hidaybu|qalansiyah)/i;
let NON_ARABIC_PERSO_RE = /[\u06c1\u06d2\u0679\u0688\u0691\u06ba\u06d5\u06c6\u06ce\u06b5\u06a4\u067e\u0686\u0698\u06af\u06a9\u06ab\u06bc\u06d0\u06cd\u06c7]/;
let ARABIC_PURE_RE = /^[\u0621-\u064A\u064B-\u065F\u0660-\u0669\u0670\u0671\s\-\.\(\)\'\/،0-9]+$/;
let PERSIAN_PURE_RE = /^[\u0621-\u064A\u067E\u0686\u0698\u06AF\u06A9\u06CC\u064B-\u065F\u0660-\u0669\u06F0-\u06F9\s\-\.\(\)\'\/،0-9]+$/;
let HEBREW_RE = /^[\u0590-\u05FF\s\-\.\(\)\'\"\/]+$/;
let GREEK_RE = /^[\u0370-\u03FF\u1F00-\u1FFF\s\-\.\(\)\'\/]+$/;
let ARMENIAN_RE = /^[\u0530-\u058F\s\-\.\(\)\'\/]+$/;
let GEORGIAN_RE = /^[\u10A0-\u10FF\s\-\.\(\)\'\/]+$/;
let NON_LATIN_ANY_RE = new RegExp(
  "[\\u0600-\\u06FF\\u0750-\\u077F\\u08A0-\\u08FF\\u0400-\\u04FF\\u0370-\\u03FF\\u1F00-\\u1FFF" +
  "\\u0530-\\u058F\\u0590-\\u05FF\\u10A0-\\u10FF\\u2D30-\\u2D7F\\u0700-\\u074F\\u1200-\\u137F\\u2C80-\\u2CFF]",
  "g"
);

let _hb_tables_cache = null;

//Initialise functions
{
  /**
   * Loads and caches static lookup tables from `config/regions/handbook_tables.json5`.
   * @alias handbook_utils.getHandbookTables
   *
   * @returns {Object}
   */
  let getHandbookTables = function () {
    if (_hb_tables_cache === null) _hb_tables_cache = lib.loadRegionTables("handbook");
    //Return statement
    return _hb_tables_cache;
  };

  /**
   * Parses RFC-4180 CSV text into row objects keyed by header names.
   * @alias handbook_utils.parseCsvRows
   *
   * @param {string} arg0_text
   *
   * @returns {Array<Object>}
   */
  let parseCsvRows = function (arg0_text) {
    let text = String(arg0_text || "").replace(/^\uFEFF/, "");
    let rows = [];
    let row = [];
    let field = "";
    let in_q = false;

    for (let i = 0; i < text.length; i++) {
      let ch = text[i];
      if (in_q) {
        if (ch === '"') {
          if (i + 1 < text.length && text[i + 1] === '"') {
            field += '"';
            i++;
          } else {
            in_q = false;
          }
        } else {
          field += ch;
        }
      } else if (ch === '"') {
        in_q = true;
      } else if (ch === ",") {
        row.push(field);
        field = "";
      } else if (ch === "\n" || ch === "\r") {
        if (ch === "\r" && i + 1 < text.length && text[i + 1] === "\n") i++;
        row.push(field);
        rows.push(row);
        row = [];
        field = "";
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
      let r = rows[i];
      if (r.length === 1 && r[0] === "") continue;
      let obj = {};
      for (let x = 0; x < hdr.length; x++) obj[hdr[x]] = (x < r.length) ? r[x] : "";
      out.push(obj);
    }
    //Return statement
    return out;
  };

  /**
   * Computes Ratcliff-Obershelp similarity ratio in `[0, 1]` matching Python `difflib.SequenceMatcher.ratio()`.
   * @alias handbook_utils.seqMatchRatio
   *
   * @param {string} arg0_a
   * @param {string} arg1_b
   *
   * @returns {number}
   */
  let seqMatchRatio = function (arg0_a, arg1_b) {
    let a = String(arg0_a || "");
    let b = String(arg1_b || "");
    let len_sum = a.length + b.length;
    if (len_sum === 0) return 1.0;

    let countMatches = function (arg_a0, arg_a1, arg_b0, arg_b1) {
      let best_len = 0;
      let best_ia = arg_a0;
      let best_ib = arg_b0;
      let dp = new Array(arg_b1 - arg_b0 + 1).fill(0);
      for (let i = arg_a0; i < arg_a1; i++) {
        let next_dp = new Array(arg_b1 - arg_b0 + 1).fill(0);
        for (let j = arg_b0; j < arg_b1; j++) {
          if (a[i] === b[j]) {
            let l = dp[j - arg_b0] + 1;
            next_dp[j - arg_b0 + 1] = l;
            if (l > best_len) {
              best_len = l;
              best_ia = i - l + 1;
              best_ib = j - l + 1;
            }
          }
        }
        dp = next_dp;
      }
      if (best_len === 0) return 0;
      //Return statement
      return best_len
        + countMatches(arg_a0, best_ia, arg_b0, best_ib)
        + countMatches(best_ia + best_len, arg_a1, best_ib + best_len, arg_b1);
    };

    //Return statement
    return (2.0*countMatches(0, a.length, 0, b.length))/len_sum;
  };

  /**
   * Normalises Latin administrative names for dictionary and lineage matching.
   * @alias handbook_utils.normKey
   *
   * @param {string} arg0_text
   *
   * @returns {string}
   */
  let normKey = function (arg0_text) {
    let s = String(arg0_text || "").replace(/\u200e/g, "").replace(/\u200f/g, "").trim();
    if (!s) return "";
    s = s.normalize("NFKD").replace(/[\u0300-\u036f]/g, "").toLowerCase();
    let pairs = [
      ["ı", "i"], ["ş", "s"], ["ğ", "g"], ["ü", "u"], ["ö", "o"], ["ç", "c"],
      ["ə", "e"], ["ʿ", ""], ["ʾ", ""], ["`", ""], ["'", ""], ["’", ""], ["‘", ""]
    ];
    for (let i = 0; i < pairs.length; i++) s = s.split(pairs[i][0]).join(pairs[i][1]);
    s = s.replace(/-/g, " ").replace(/_/g, " ");
    s = s.replace(
      /\b(governorate|governate|province|district|county|prefecture|wilaya|wilayat|muhafazah|muhafaza|shahrestan|ostan|ilce|markaz|kism|qism|mintaqah|qada|qaza|liwa|subdistrict|municipality|rayon|raion|marz|delegation|daira|baladiyat|emirate|region|de|du|des|el|al|as|ash|ar|an|ad|at|az)\b/g,
      " "
    );
    //Return statement
    return s.replace(/[^a-z0-9 ]+/g, " ").replace(/\s+/g, " ").trim();
  };

  /**
   * Matches normalised admin names against keywords without short-token false positives.
   * @alias handbook_utils.kwMatch
   *
   * @param {string} arg0_name
   * @param {Array<string>} arg1_kws
   *
   * @returns {boolean}
   */
  let kwMatch = function (arg0_name, arg1_kws) {
    let nk = normKey(arg0_name);
    let toks = new Set(nk ? nk.split(" ") : []);
    for (let i = 0; i < (arg1_kws || []).length; i++) {
      let k = normKey(arg1_kws[i]);
      if (!k) continue;
      if (k === "kerman" && toks.has("kermanshah")) continue;
      if (k === "mus" && toks.has("gumushane")) continue;
      if (toks.has(k)) return true;
      if (k.length >= 5 && nk.includes(k)) return true;
    }
    //Return statement
    return false;
  };

  /**
   * Cleans directional marks, shapefile punctuation glitches, and mixed-script strings.
   * @alias handbook_utils.cleanLatinDisplay
   *
   * @param {string} arg0_text
   *
   * @returns {string}
   */
  let cleanLatinDisplay = function (arg0_text) {
    let s = String(arg0_text || "").replace(/\u200e/g, "").replace(/\u200f/g, "").replace(/\xa0/g, " ").trim();
    s = s.replace(NON_LATIN_ANY_RE, "").replace(/_/g, " ");
    s = s.replace(/\s*&\s*/g, " and ").replace(/\s*\/\s*/g, " - ");
    s = s.replace("(CIty)", "(City)").replace("Governate", "Governorate");
    s = s.replace(/([a-z]{2,})([UI])([rn]?\b)/g, function (_m, p1, p2, p3) { return p1 + p2.toLowerCase() + p3; });
    s = s.replace(/([a-zəğıöüşç])([A-ZƏĞİÖÜŞÇ])/g, "$1 $2");
    s = s.replace(/([a-zəğıöüşçA-ZƏĞİÖÜŞÇ])([0-9]+)/g, "$1 $2");
    s = s.replace(/\)\(/g, ") (");
    s = s.replace(/([A-Za-zəğıöüşçƏĞİÖÜŞÇ])\(/g, "$1 (");
    s = s.replace(/(?<!\s)-\s+/g, "-");
    s = s.replace(/\s+-([A-Za-zƏĞİÖÜŞÇ])/g, " - $1");
    s = s.replace(/^(.+?),\s*al-?$/i, "El-$1");
    s = s.replace(/\s+/g, " ").replace(/^[ \/|\-,;]+|[ \/|\-,;]+$/g, "");
    if (s && s[0] >= "a" && s[0] <= "z" && !["el-", "en-", "er-", "esh-"].some(function (p) { return s.startsWith(p); })) {
      s = s[0].toUpperCase() + s.slice(1);
    }
    //Return statement
    return s;
  };

  /**
   * Parses ISO/OHM date string or integer year to UF timestamp.
   * @alias handbook_utils.parseDateTs
   *
   * @param {string|number} arg0_val
   * @param {number|null} [arg1_default_yr=null]
   * @param {boolean} [arg2_is_end=false]
   *
   * @returns {number|null}
   */
  let parseDateTs = function (arg0_val, arg1_default_yr, arg2_is_end) {
    let def_yr = (arg1_default_yr !== undefined) ? arg1_default_yr : null;
    let is_end = Boolean(arg2_is_end);
    if (arg0_val === undefined || arg0_val === null || String(arg0_val).trim() === "") {
      if (def_yr === null) return null;
      //Return statement
      return uf_time.dateToTs(parseInt(def_yr, 10), 1, is_end ? 2 : 1);
    }
    let parsed = uf_time.parseDateStr(String(arg0_val));
    if (!parsed) {
      if (def_yr === null) return null;
      //Return statement
      return uf_time.dateToTs(parseInt(def_yr, 10), 1, is_end ? 2 : 1);
    }
    //Return statement
    return uf_time.dateToTs(parsed[0], parsed[1], parsed[2]);
  };

  /**
   * Repairs and unions an array of GeoJSON geometries.
   * @alias handbook_utils.uUnion
   *
   * @param {Array<Object>} arg0_geoms
   *
   * @returns {Promise<Object|null>}
   */
  let uUnion = async function (arg0_geoms) {
    //Return statement
    return lib.uGeoms(arg0_geoms);
  };

  /**
   * Safely computes `a \ b` returning `null` if empty.
   * @alias handbook_utils.safeDiff
   *
   * @param {Object} arg0_a
   * @param {Object} arg1_b
   *
   * @returns {Promise<Object|null>}
   */
  let safeDiff = async function (arg0_a, arg1_b) {
    if (!arg0_a || !arg1_b) return arg0_a || null;
    let d = await GeosFramework.difference(arg0_a, arg1_b);
    //Return statement
    return d ? await lib.repairGeom(d) : null;
  };

  /**
   * Converts EPSG:32636 (UTM Zone 36N) coordinates to `[lon, lat]` degrees.
   * @alias handbook_utils.utm36nToWgs84
   *
   * @param {number} arg0_easting
   * @param {number} arg1_northing
   *
   * @returns {Array<number>}
   */
  let utm36nToWgs84 = function (arg0_easting, arg1_northing) {
    let a = 6378137.0;
    let e2 = 0.00669437999014;
    let k0 = 0.9996;
    let x = parseFloat(arg0_easting) - 500000.0;
    let y = parseFloat(arg1_northing);
    let m_val = y/k0;
    let mu = m_val/(a*(1.0 - e2/4.0 - 3.0*e2*e2/64.0 - 5.0*Math.pow(e2, 3)/256.0));
    let sq = Math.sqrt(1.0 - e2);
    let e1 = (1.0 - sq)/(1.0 + sq);
    let phi1 = (
      mu
      + (3.0*e1/2.0 - 27.0*Math.pow(e1, 3)/32.0)*Math.sin(2.0*mu)
      + (21.0*e1*e1/16.0 - 55.0*Math.pow(e1, 4)/32.0)*Math.sin(4.0*mu)
      + (151.0*Math.pow(e1, 3)/96.0)*Math.sin(6.0*mu)
    );
    let sin_p = Math.sin(phi1);
    let cos_p = Math.cos(phi1);
    let tan_p = Math.tan(phi1);
    let n1 = a/Math.sqrt(1.0 - e2*sin_p*sin_p);
    let t1 = tan_p*tan_p;
    let c1 = (e2/(1.0 - e2))*cos_p*cos_p;
    let r1 = a*(1.0 - e2)/Math.pow(1.0 - e2*sin_p*sin_p, 1.5);
    let d_val = x/(n1*k0);
    let ep2 = e2/(1.0 - e2);
    let lat = phi1 - (n1*tan_p/r1)*(
      0.5*d_val*d_val
      - (5.0 + 3.0*t1 + 10.0*c1 - 4.0*c1*c1 - 9.0*ep2)*Math.pow(d_val, 4)/24.0
    );
    let lon = (33.0*Math.PI/180.0) + (
      d_val
      - (1.0 + 2.0*t1 + c1)*Math.pow(d_val, 3)/6.0
      + (5.0 - 2.0*c1 + 28.0*t1 - 3.0*c1*c1 + 8.0*ep2 + 24.0*t1*t1)*Math.pow(d_val, 5)/120.0
    )/Math.max(1e-9, cos_p);
    //Return statement
    return [lon*180.0/Math.PI, lat*180.0/Math.PI];
  };

  let reprojectGeomUtm36n = function (arg0_gj) {
    if (!arg0_gj || !arg0_gj.coordinates) return null;
    let mapRing = function (ring) {
      let out = [];
      for (let i = 0; i < ring.length; i++) out.push(utm36nToWgs84(ring[i][0], ring[i][1]));
      if (out.length > 0 && (out[0][0] !== out[out.length - 1][0] || out[0][1] !== out[out.length - 1][1])) {
        out.push(out[0].slice());
      }
      //Return statement
      return out;
    };
    if (arg0_gj.type === "Polygon") {
      //Return statement
      return { coordinates: arg0_gj.coordinates.map(mapRing), type: "Polygon" };
    }
    if (arg0_gj.type === "MultiPolygon") {
      //Return statement
      return {
        coordinates: arg0_gj.coordinates.map(function (p) { return p.map(mapRing); }),
        type: "MultiPolygon"
      };
    }
    //Return statement
    return null;
  };

  /**
   * Loads projected UTM36N Egypt Zenodo 13789329 shapefile into clean WGS84 GeoJSON geometries.
   * @alias handbook_utils.loadEgyptUtmShp
   *
   * @param {string} arg0_shp_path
   * @param {Object|null} [arg1_clip=null]
   * @param {number} [arg2_min_km2=0.05]
   *
   * @returns {Promise<Array<Array>>} Array of `[props, geom]`
   */
  let loadEgyptUtmShp = async function (arg0_shp_path, arg1_clip, arg2_min_km2) {
    let min_km2 = (arg2_min_km2 !== undefined) ? arg2_min_km2 : 0.05;
    if (!fs.existsSync(arg0_shp_path)) return [];

    let dbf_path = `${arg0_shp_path.slice(0, -4)}.dbf`;
    let src = await shapefile.open(arg0_shp_path, fs.existsSync(dbf_path) ? dbf_path : undefined, { encoding: "cp1256" });
    let out = [];
    while (true) {
      let rec = await src.read();
      if (rec.done) break;
      if (!rec.value || !rec.value.geometry) continue;
      let w_gj = reprojectGeomUtm36n(rec.value.geometry);
      let g = w_gj ? await lib.repairGeom(w_gj) : null;
      if (!g) continue;
      if (arg1_clip) {
        if (!(await GeosFramework.intersects(g, arg1_clip))) continue;
        g = await lib.clipGeom(g, arg1_clip);
        if (!g) continue;
      }
      if ((await lib.approxKm2(g)) < min_km2) continue;
      out.push([rec.value.properties || {}, g]);
    }

    //Return statement
    return out;
  };

  /**
   * Transliterates Persian/Arabic administrative place names into readable Latin ASCII.
   * @alias handbook_utils.translitPersianArabic
   *
   * @param {string} arg0_text
   * @param {boolean} [arg1_persian=true]
   *
   * @returns {string}
   */
  let translitPersianArabic = function (arg0_text, arg1_persian) {
    let is_per = (arg1_persian !== undefined) ? Boolean(arg1_persian) : true;
    let s = String(arg0_text || "").replace(/\u200c/g, " ").replace(/\u200e/g, "").replace(/\u200f/g, "").trim();
    if (!s) return "";
    s = s.replace(/[\u064B-\u065F\u0670]/g, "");
    if (is_per) s = s.replace(/^بخش\s+/, "").trim();
    let char_map = {
      ا: "a", أ: "a", إ: "i", آ: "a", ء: "", ئ: "y", ؤ: "w",
      ب: "b", پ: "p", ت: "t", ث: "th", ج: "j", چ: "ch",
      ح: "h", خ: "kh", د: "d", ذ: "dh", ر: "r", ز: "z", ژ: "zh",
      س: "s", ش: "sh", ص: "s", ض: "d", ط: "t", ظ: "z",
      ع: "a", غ: "gh", ف: "f", ق: is_per ? "gh" : "q",
      ک: "k", ك: "k", گ: "g", ل: "l", م: "m", ن: "n",
      و: is_per ? "v" : "ou", ه: "h", ة: "a", ى: "a", ي: "i", ی: "i"
    };
    let words_out = [];
    let raw_ws = s.split(/\s+/);
    for (let i = 0; i < raw_ws.length; i++) {
      let raw_w = raw_ws[i];
      if (!raw_w) continue;
      let prefix = "";
      if (raw_w.startsWith("ال") && raw_w.length > 2 && !is_per) {
        raw_w = raw_w.slice(2);
        prefix = "El ";
      }
      let buf = [];
      for (let ci = 0; ci < raw_w.length; ci++) {
        let ch = raw_w[ci];
        if (char_map[ch] !== undefined) buf.push(char_map[ch]);
        else if (/^[A-Za-z0-9\-']$/.test(ch)) buf.push(ch);
      }
      let tok = (prefix + buf.join("")).trim();
      if (tok) {
        words_out.push(tok.toLowerCase().replace(/(^|[\s\-'])([a-z])/g, function (_m, p1, p2) {
          return p1 + p2.toUpperCase();
        }));
      }
    }
    let res = words_out.join(" ").replace(/\s+/g, " ").trim();
    //Return statement
    return res || "District";
  };

  let smoothRingOrganic = function (arg0_ring, arg1_max_seg, arg2_amp) {
    let max_seg = (arg1_max_seg !== undefined) ? arg1_max_seg : 0.22;
    let amp_cap = (arg2_amp !== undefined) ? arg2_amp : 0.055;
    if (!arg0_ring || arg0_ring.length < 4) return arg0_ring;
    let pts = arg0_ring.slice();
    if (pts[0][0] !== pts[pts.length - 1][0] || pts[0][1] !== pts[pts.length - 1][1]) pts.push(pts[0]);
    let out = [pts[0]];
    for (let i = 0; i < pts.length - 1; i++) {
      let x0 = pts[i][0];
      let y0 = pts[i][1];
      let x1 = pts[i + 1][0];
      let y1 = pts[i + 1][1];
      let dx = x1 - x0;
      let dy = y1 - y0;
      let seg_l = Math.hypot(dx, dy);
      if (seg_l >= 0.42) {
        let n_sub = Math.max(3, Math.ceil(seg_l/max_seg));
        let nx = -dy/seg_l;
        let ny = dx/seg_l;
        let amp = Math.min(amp_cap, 0.09*seg_l);
        let phase = ((x0*3.7 + y0*5.3)%(2.0*Math.PI) + 2.0*Math.PI)%(2.0*Math.PI);
        for (let s_i = 1; s_i < n_sub; s_i++) {
          let t = s_i/n_sub;
          let disp = amp*Math.sin(Math.PI*t)*Math.sin(3.0*Math.PI*t + phase);
          out.push([Number((x0 + t*dx + disp*nx).toFixed(5)), Number((y0 + t*dy + disp*ny).toFixed(5))]);
        }
      }
      out.push([x1, y1]);
    }
    //Return statement
    return out;
  };

  /**
   * Applies smooth physiographic boundary curvature to eliminate synthetic straight cuts.
   * @alias handbook_utils.smoothOrganicGeom
   *
   * @param {Object} arg0_geom
   * @param {number} [arg1_max_seg=0.22]
   * @param {number} [arg2_amp=0.055]
   *
   * @returns {Promise<Object|null>}
   */
  let smoothOrganicGeom = async function (arg0_geom, arg1_max_seg, arg2_amp) {
    if (!arg0_geom) return null;
    let g = await lib.repairGeom(arg0_geom);
    if (!g) return null;
    let polys = (g.type === "Polygon") ? [g.coordinates] : ((g.type === "MultiPolygon") ? g.coordinates : []);
    let out_polys = [];
    for (let i = 0; i < polys.length; i++) {
      let rings = polys[i];
      let ext = smoothRingOrganic(rings[0], arg1_max_seg, arg2_amp);
      let holes = rings.slice(1).map(function (ir) { return smoothRingOrganic(ir, arg1_max_seg, arg2_amp); });
      let rp = await lib.repairGeom({ coordinates: [ext].concat(holes), type: "Polygon" });
      if (rp) out_polys.push(rp);
    }
    if (out_polys.length === 0) return g;
    //Return statement
    return (await uUnion(out_polys)) || g;
  };

  /**
   * Loads GeoJSON features, optionally clipping to `arg1_clip` and filtering small slivers.
   * @alias handbook_utils.loadGeojsonFeats
   *
   * @param {string} arg0_path
   * @param {Object|null} [arg1_clip=null]
   * @param {number} [arg2_min_km2=1.0]
   *
   * @returns {Promise<Array<Array>>} Array of `[props, geom, in_frac]`
   */
  let loadGeojsonFeats = async function (arg0_path, arg1_clip, arg2_min_km2) {
    let min_km2 = (arg2_min_km2 !== undefined) ? arg2_min_km2 : 1.0;
    if (!fs.existsSync(arg0_path)) return [];
    let gj = JSON.parse(fs.readFileSync(arg0_path, "utf8"));
    let feats = gj.features || [];
    let out = [];
    for (let i = 0; i < feats.length; i++) {
      let f = feats[i];
      if (!f.geometry) continue;
      let g = await lib.repairGeom(f.geometry);
      if (!g) continue;
      let tot_km2 = await lib.approxKm2(g);
      if (arg1_clip) {
        if (!(await GeosFramework.intersects(g, arg1_clip))) continue;
        g = await lib.clipGeom(g, arg1_clip);
        if (!g) continue;
      }
      let in_km2 = await lib.approxKm2(g);
      if (in_km2 < min_km2) continue;
      out.push([f.properties || {}, g, in_km2/Math.max(1.0, tot_km2)]);
    }
    //Return statement
    return out;
  };

  /**
   * Loads the 27-territory HANDBOOK union, Western Sahara clip, and Afghanistan exclusion geometry.
   * @alias handbook_utils.loadHandbookDomain
   *
   * @returns {Promise<Object>}
   */
  let loadHandbookDomain = async function () {
    let meta = lib.sc.loadJson5(META_PATH);
    let adm0_set = new Set(meta.handbook_adm0 || []);
    let ne0 = JSON.parse(fs.readFileSync(path.join(SHARED_GIS, "ne_10m_admin_0_countries.geojson"), "utf8"));
    let geoms = [];
    let esh_geoms = [];
    let afg_geoms = [];

    for (let i = 0; i < (ne0.features || []).length; i++) {
      let f = ne0.features[i];
      let adm = (f.properties || {}).ADMIN;
      if (adm !== "Afghanistan" && !adm0_set.has(adm)) continue;
      let g = await lib.repairGeom(f.geometry);
      if (!g) continue;
      if (adm === "Afghanistan") afg_geoms.push(g);
      if (adm0_set.has(adm)) {
        geoms.push(g);
        if (adm === "Western Sahara") esh_geoms.push(g);
      }
    }

    //Return statement
    return {
      afg_geom: await uUnion(afg_geoms),
      esh_geom: await uUnion(esh_geoms),
      hb_union: await uUnion(geoms),
      meta: meta
    };
  };

  /**
   * Appends an interval to `arg0_store[arg1_uid]`.
   * @alias handbook_utils.addInterval
   *
   * @param {Object} arg0_store
   * @param {string} arg1_uid
   * @param {Object} arg2_iv
   * @param {Object|null} [arg3_meta_flags=null]
   */
  let addInterval = function (arg0_store, arg1_uid, arg2_iv, arg3_meta_flags) {
    let flags = arg3_meta_flags || {};
    if (!arg0_store[arg1_uid]) {
      arg0_store[arg1_uid] = {
        adm_level: parseInt(arg2_iv.adm_level, 10),
        allow_remote_polity: Boolean(flags.allow_remote_polity),
        cross_region_key: flags.cross_region_key || null,
        entity_uid: arg1_uid,
        intervals: [],
        is_island: Boolean(flags.is_island),
        region: "HANDBOOK"
      };
    }
    let rec = arg0_store[arg1_uid];
    if (flags.is_island) rec.is_island = true;
    if (flags.allow_remote_polity) rec.allow_remote_polity = true;
    if (flags.cross_region_key) rec.cross_region_key = flags.cross_region_key;
    rec.intervals.push(arg2_iv);
  };

  let handbook_utils = {
    addInterval: addInterval,
    cleanLatinDisplay: cleanLatinDisplay,
    getHandbookTables: getHandbookTables,
    HB_CC: HB_CC,
    HB_GB: HB_GB,
    HB_GIS: HB_GIS,
    HB_PLATES: HB_PLATES,
    HB_SG: HB_SG,
    HB_SHARED: HB_SHARED,
    ISLAND_RE: ISLAND_RE,
    kwMatch: kwMatch,
    loadEgyptUtmShp: loadEgyptUtmShp,
    loadGeojsonFeats: loadGeojsonFeats,
    loadHandbookDomain: loadHandbookDomain,
    META_PATH: META_PATH,
    NICETHI_GB: NICETHI_GB,
    NON_ADMIN_FACILITY_RE: NON_ADMIN_FACILITY_RE,
    normKey: normKey,
    parseCsvRows: parseCsvRows,
    parseDateTs: parseDateTs,
    REMOTE_ISLAND_RE: REMOTE_ISLAND_RE,
    safeDiff: safeDiff,
    seqMatchRatio: seqMatchRatio,
    SHARED_GIS: SHARED_GIS,
    smoothOrganicGeom: smoothOrganicGeom,
    translitPersianArabic: translitPersianArabic,
    utm36nToWgs84: utm36nToWgs84,
    uUnion: uUnion
  };

  if (typeof global !== "undefined") global.handbook_utils = handbook_utils;
  if (typeof module !== "undefined" && module.exports) module.exports = handbook_utils;
}
