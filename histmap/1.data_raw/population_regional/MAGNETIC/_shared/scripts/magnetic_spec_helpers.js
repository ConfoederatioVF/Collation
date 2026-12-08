//Import modules
let { viscount_subadmin_io } = require("../../../_shared/lib/viscount_subadmin_io.js");

//Initialise constants
let GRID_H = 2160;
let GRID_W = 4320;

let SUFFIX_WORDS = new Set([
  "county", "counties", "province", "provinces", "prov", "region", "regions", "district", "districts",
  "okres", "kraj", "powiat", "bezirk", "gmina", "municipio", "comune", "commune",
  "departement", "arrondissement", "canton", "obcina", "opstina", "municipality",
  "city", "stadt", "landkreis", "kreisfreie", "stadtkreis", "regierungsbezirk",
  "judetul", "tinutul", "plasa", "eyalet", "vilayet", "sanjak", "voivodeship",
  "wojewodztwo", "laani", "maakunta", "fylke", "amt", "herred", "sogn", "parish",
  "hundred", "harad", "tingslag", "lan", "kommun", "kunta", "obshtina", "bashki",
  "zupanija", "okrug", "qarku", "megye", "varmegye", "jaras", "kotar", "urban",
  "subdelegation", "generalite", "principality", "duchy", "grand", "kingdom", "republic",
  "margraviate", "landgraviate", "electorate", "imperial", "archduchy", "crownland",
  "apskritis", "free", "autonomous", "greater", "of", "de", "di", "du", "des", "del", "della"
]);

let GREEK_LATIN_MAP = {
  "\u0391": "A", "\u0392": "V", "\u0393": "G", "\u0394": "D", "\u0395": "E", "\u0396": "Z", "\u0397": "I", "\u0398": "Th",
  "\u0399": "I", "\u039A": "K", "\u039B": "L", "\u039C": "M", "\u039D": "N", "\u039E": "X", "\u039F": "O", "\u03A0": "P",
  "\u03A1": "R", "\u03A3": "S", "\u03A4": "T", "\u03A5": "Y", "\u03A6": "F", "\u03A7": "Ch", "\u03A8": "Ps", "\u03A9": "O",
  "\u03B1": "a", "\u03B2": "v", "\u03B3": "g", "\u03B4": "d", "\u03B5": "e", "\u03B6": "z", "\u03B7": "i", "\u03B8": "th",
  "\u03B9": "i", "\u03BA": "k", "\u03BB": "l", "\u03BC": "m", "\u03BD": "n", "\u03BE": "x", "\u03BF": "o", "\u03C0": "p",
  "\u03C1": "r", "\u03C3": "s", "\u03C2": "s", "\u03C4": "t", "\u03C5": "y", "\u03C6": "f", "\u03C7": "ch", "\u03C8": "ps", "\u03C9": "o"
};

let CYR_LATIN_MAP = {
  "\u0410": "A", "\u0411": "B", "\u0412": "V", "\u0413": "G", "\u0414": "D", "\u0415": "E", "\u0401": "Yo", "\u0416": "Zh",
  "\u0417": "Z", "\u0418": "I", "\u0419": "Y", "\u041A": "K", "\u041B": "L", "\u041C": "M", "\u041D": "N", "\u041E": "O",
  "\u041F": "P", "\u0420": "R", "\u0421": "S", "\u0422": "T", "\u0423": "U", "\u0424": "F", "\u0425": "Kh", "\u0426": "Ts",
  "\u0427": "Ch", "\u0428": "Sh", "\u0429": "Sht", "\u042A": "A", "\u042B": "Y", "\u042C": "", "\u042D": "E", "\u042E": "Yu", "\u042F": "Ya",
  "\u0430": "a", "\u0431": "b", "\u0432": "v", "\u0433": "g", "\u0434": "d", "\u0435": "e", "\u0451": "yo", "\u0436": "zh",
  "\u0437": "z", "\u0438": "i", "\u0439": "y", "\u043A": "k", "\u043B": "l", "\u043C": "m", "\u043D": "n", "\u043E": "o",
  "\u043F": "p", "\u0440": "r", "\u0441": "s", "\u0442": "t", "\u0443": "u", "\u0444": "f", "\u0445": "kh", "\u0446": "ts",
  "\u0447": "ch", "\u0448": "sh", "\u0449": "sht", "\u044A": "a", "\u044B": "y", "\u044C": "", "\u044D": "e", "\u044E": "yu", "\u044F": "ya"
};

//Initialise functions
{
  let _norm_cache = new Map();
  let _stem_cache = new Map();

  let ringAreaSigned = function (arg0_ring) {
    if (!Array.isArray(arg0_ring) || arg0_ring.length < 3) return 0.0;
    let sum = 0.0;
    let n = arg0_ring.length;
    for (let i = 0; i < n; i++) {
      let a = arg0_ring[i];
      let b = arg0_ring[(i + 1) % n];
      sum += Number(a[0])*Number(b[1]) - Number(b[0])*Number(a[1]);
    }
    return 0.5*sum;
  };

  let ringBbox = function (arg0_ring) {
    let minx = Infinity;
    let miny = Infinity;
    let maxx = -Infinity;
    let maxy = -Infinity;
    for (let i = 0; i < arg0_ring.length; i++) {
      let x = Number(arg0_ring[i][0]);
      let y = Number(arg0_ring[i][1]);
      if (x < minx) minx = x;
      if (x > maxx) maxx = x;
      if (y < miny) miny = y;
      if (y > maxy) maxy = y;
    }
    return [minx, miny, maxx, maxy];
  };

  let pointInRing = function (arg0_x, arg1_y, arg2_ring) {
    let inside = false;
    let n = arg2_ring.length;
    for (let i = 0, j = n - 1; i < n; j = i++) {
      let xi = Number(arg2_ring[i][0]);
      let yi = Number(arg2_ring[i][1]);
      let xj = Number(arg2_ring[j][0]);
      let yj = Number(arg2_ring[j][1]);
      if (((yi > arg1_y) !== (yj > arg1_y)) && (arg0_x < ((xj - xi)*(arg1_y - yi)/((yj - yi) || 1e-18) + xi))) {
        inside = !inside;
      }
    }
    return inside;
  };

  let interiorPointOfRings = function (arg0_rings) {
    let ext = arg0_rings[0];
    let bb = ringBbox(ext);
    let my = 0.5*(bb[1] + bb[3]);
    let xs = [];
    for (let r = 0; r < arg0_rings.length; r++) {
      let ring = arg0_rings[r];
      for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
        let y1 = Number(ring[j][1]);
        let y2 = Number(ring[i][1]);
        if ((y1 <= my && y2 > my) || (y2 <= my && y1 > my)) {
          let x1 = Number(ring[j][0]);
          let x2 = Number(ring[i][0]);
          xs.push(x1 + (my - y1)*(x2 - x1)/(y2 - y1));
        }
      }
    }
    xs.sort(function (a, b) { return a - b; });
    if (xs.length >= 2) {
      let best_len = -1.0;
      let best_x = 0.5*(xs[0] + xs[1]);
      for (let i = 0; i + 1 < xs.length; i += 2) {
        let seg = xs[i + 1] - xs[i];
        if (seg > best_len) {
          best_len = seg;
          best_x = 0.5*(xs[i] + xs[i + 1]);
        }
      }
      return [best_x, my];
    }
    return [0.5*(bb[0] + bb[2]), my];
  };

  let magnetic_spec_helpers = {
    ringBbox: ringBbox,

    /**
     * Dilates a binary `2160x4320` uint8 mask with a 3x3 structuring element.
     * @alias magnetic_spec_helpers.binaryDilate3x3
     */
    binaryDilate3x3 (arg0_u8) {
      let out = new Uint8Array(GRID_H*GRID_W);
      for (let r = 0; r < GRID_H; r++) {
        let r0 = Math.max(0, r - 1);
        let r1 = Math.min(GRID_H - 1, r + 1);
        for (let c = 0; c < GRID_W; c++) {
          let hit = 0;
          let c0 = Math.max(0, c - 1);
          let c1 = Math.min(GRID_W - 1, c + 1);
          for (let rr = r0; rr <= r1 && !hit; rr++) {
            let off = rr*GRID_W;
            for (let cc = c0; cc <= c1; cc++) {
              if (arg0_u8[off + cc]) { hit = 1; break; }
            }
          }
          out[r*GRID_W + c] = hit;
        }
      }
      //Return statement
      return out;
    },

    /**
     * Compiles GeoJSON Polygon/MultiPolygon into spherical area (km2), bbox, rings, and interior point.
     * @alias magnetic_spec_helpers.compileGeojsonGeom
     */
    compileGeojsonGeom (arg0_gj) {
      if (!arg0_gj || !arg0_gj.coordinates) return null;
      let polys = this.extractGjPolys(arg0_gj);
      if (polys.length === 0) return null;

      let minx = Infinity;
      let miny = Infinity;
      let maxx = -Infinity;
      let maxy = -Infinity;
      let deg_area = 0.0;
      let best_poly_idx = 0;
      let best_poly_area = -1.0;

      for (let p = 0; p < polys.length; p++) {
        let poly = polys[p];
        if (!poly || !poly[0] || poly[0].length < 3) continue;
        let ext_a = Math.abs(ringAreaSigned(poly[0]));
        let p_area = ext_a;
        for (let h = 1; h < poly.length; h++) p_area -= Math.abs(ringAreaSigned(poly[h]));
        p_area = Math.max(0.0, p_area);
        deg_area += p_area;
        if (p_area > best_poly_area) {
          best_poly_area = p_area;
          best_poly_idx = p;
        }
        let bb = ringBbox(poly[0]);
        if (bb[0] < minx) minx = bb[0];
        if (bb[1] < miny) miny = bb[1];
        if (bb[2] > maxx) maxx = bb[2];
        if (bb[3] > maxy) maxy = bb[3];
      }

      if (!Number.isFinite(minx)) return null;
      let mid_lat = Math.max(-85.0, Math.min(85.0, 0.5*(miny + maxy)))*Math.PI/180.0;
      let area_km2 = deg_area*111.32*(111.32*Math.cos(mid_lat));
      let pt = interiorPointOfRings(polys[best_poly_idx]);
      //Return statement
      return {
        area_km2: area_km2,
        bbox: [minx, miny, maxx, maxy],
        polys: polys,
        rep_xy: [Math.round(pt[0]*1e5)/1e5, Math.round(pt[1]*1e5)/1e5]
      };
    },

    extractGjPolys (arg0_gj) {
      if (!arg0_gj || !arg0_gj.coordinates) return [];
      if (arg0_gj.type === "Polygon") return [arg0_gj.coordinates];
      if (arg0_gj.type === "MultiPolygon") return arg0_gj.coordinates;
      return [];
    },

    /**
     * Log-linear interpolation matching Python `interp_series`.
     * @alias magnetic_spec_helpers.interpSeries
     */
    interpSeries (arg0_series, arg1_year, arg2_max_dist) {
      let max_dist = (arg2_max_dist !== undefined) ? arg2_max_dist : 30;
      if (!arg0_series) return [null, null];
      let yr_s = String(arg1_year);
      if (arg0_series[yr_s] !== undefined && arg0_series[yr_s] > 0) {
        return [Number(arg0_series[yr_s]), ["direct", arg1_year]];
      }
      let yrs = [];
      for (let k in arg0_series) {
        if (arg0_series[k] > 0) yrs.push(parseInt(k, 10));
      }
      if (yrs.length === 0) return [null, null];
      yrs.sort(function (a, b) { return a - b; });

      let lo = null;
      let hi = null;
      for (let i = 0; i < yrs.length; i++) {
        let y = yrs[i];
        if (y <= arg1_year && (lo === null || y > lo)) lo = y;
        if (y >= arg1_year && (hi === null || y < hi)) hi = y;
      }
      if (lo !== null && hi !== null && lo !== hi && (hi - lo) <= max_dist*2) {
        let w = (arg1_year - lo)/(hi - lo);
        let val = Math.exp((1.0 - w)*Math.log(arg0_series[String(lo)]) + w*Math.log(arg0_series[String(hi)]));
        let tag_yr = (Math.abs(arg1_year - lo) <= Math.abs(hi - arg1_year)) ? lo : hi;
        return [val, ["interp", tag_yr]];
      }
      let nearest = yrs[0];
      let best_d = Math.abs(yrs[0] - arg1_year);
      for (let i = 1; i < yrs.length; i++) {
        let d = Math.abs(yrs[i] - arg1_year);
        if (d < best_d) { best_d = d; nearest = yrs[i]; }
      }
      if (best_d <= max_dist) return [Number(arg0_series[String(nearest)]), ["nearest", nearest]];
      //Return statement
      return [null, null];
    },

    normName (arg0_text) {
      let key = String(arg0_text || "");
      if (_norm_cache.has(key)) return _norm_cache.get(key);
      let txt = key.replace(/\x8d/g, "").replace(/\x8f/g, "a").normalize("NFKD").replace(/[\u0300-\u036f]/g, "");
      txt = txt.toLowerCase().replace(/ß/g, "ss").replace(/æ/g, "ae").replace(/ø/g, "o").replace(/ł/g, "l").replace(/đ/g, "d");
      txt = txt.replace(/\([^)]*\)/g, " ").replace(/[^a-z0-9]+/g, " ").trim();
      if (_norm_cache.size > 65536) _norm_cache.clear();
      _norm_cache.set(key, txt);
      return txt;
    },

    pointInGeom (arg0_x, arg1_y, arg2_geom) {
      if (!arg2_geom || arg0_x < arg2_geom.bbox[0] || arg0_x > arg2_geom.bbox[2] || arg1_y < arg2_geom.bbox[1] || arg1_y > arg2_geom.bbox[3]) {
        return false;
      }
      let polys = arg2_geom.polys;
      for (let p = 0; p < polys.length; p++) {
        let rings = polys[p];
        if (!rings || rings.length === 0 || !pointInRing(arg0_x, arg1_y, rings[0])) continue;
        let in_hole = false;
        for (let h = 1; h < rings.length; h++) {
          if (pointInRing(arg0_x, arg1_y, rings[h])) { in_hole = true; break; }
        }
        if (!in_hole) return true;
      }
      return false;
    },

    rasterisePolygonListMask (arg0_geom_polys, arg1_buf_u8, arg2_fill) {
      let fill = (arg2_fill !== undefined) ? arg2_fill : 1;
      let inv_dlon = GRID_W/360.0;
      let inv_dlat = GRID_H/180.0;

      for (let pi = 0; pi < arg0_geom_polys.length; pi++) {
        let rings = arg0_geom_polys[pi];
        let ext = rings[0];
        if (!ext || ext.length < 3) continue;
        let bb = ringBbox(ext);
        let r0 = Math.max(0, Math.floor((90.0 - bb[3])*inv_dlat));
        let r1 = Math.min(GRID_H - 1, Math.ceil((90.0 - bb[1])*inv_dlat));
        for (let r = r0; r <= r1; r++) {
          let lat = 90.0 - (r + 0.5)/inv_dlat;
          let xs = [];
          for (let ri = 0; ri < rings.length; ri++) {
            let ring = rings[ri];
            for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
              let y1 = Number(ring[j][1]);
              let y2 = Number(ring[i][1]);
              if ((y1 <= lat && y2 > lat) || (y2 <= lat && y1 > lat)) {
                xs.push(Number(ring[j][0]) + (lat - y1)*(Number(ring[i][0]) - Number(ring[j][0]))/(y2 - y1));
              }
            }
          }
          if (xs.length < 2) continue;
          xs.sort(function (a, b) { return a - b; });
          let row_off = r*GRID_W;
          for (let i = 0; i + 1 < xs.length; i += 2) {
            let c0 = Math.max(0, Math.ceil((xs[i] + 180.0)*inv_dlon - 0.5));
            let c1 = Math.min(GRID_W - 1, Math.floor((xs[i + 1] + 180.0)*inv_dlon - 0.5));
            for (let c = c0; c <= c1; c++) arg1_buf_u8[row_off + c] = fill;
          }
        }
      }
    },

    stemName (arg0_text) {
      let key = String(arg0_text || "");
      if (_stem_cache.has(key)) return _stem_cache.get(key);
      let base = this.normName(key);
      let toks = base ? base.split(" ").filter(function (t) { return !SUFFIX_WORDS.has(t); }) : [];
      let res = toks.length > 0 ? toks.join(" ") : base;
      if (_stem_cache.size > 65536) _stem_cache.clear();
      _stem_cache.set(key, res);
      return res;
    },

    toLatinName (arg0_text) {
      let raw = String(arg0_text || "").trim().replace(/\s+/g, " ");
      if (!raw) return "";
      let out = "";
      for (let i = 0; i < raw.length; i++) {
        let ch = raw[i];
        if (GREEK_LATIN_MAP[ch] !== undefined) out += GREEK_LATIN_MAP[ch];
        else if (CYR_LATIN_MAP[ch] !== undefined) out += CYR_LATIN_MAP[ch];
        else out += ch;
      }
      return viscount_subadmin_io.sanitizeLatinName(out);
    }
  };

  if (typeof module !== "undefined" && module.exports) module.exports = magnetic_spec_helpers;
}
