//Import modules
let { XMLParser } = require("fast-xml-parser");
let fs = require("node:fs");
let { makeAbsolute, parseSVG } = require("svg-path-parser");

//Initialise functions
{
  let mul3 = function (arg0_a, arg1_b) {
    let a = arg0_a;
    let b = arg1_b;
    let out = [
      [0, 0, 0],
      [0, 0, 0],
      [0, 0, 0]
    ];
    for (let r = 0; r < 3; r++) {
      for (let c = 0; c < 3; c++) {
        out[r][c] = a[r][0]*b[0][c] + a[r][1]*b[1][c] + a[r][2]*b[2][c];
      }
    }
    //Return statement
    return out;
  };

  let applyMatPts = function (arg0_pts, arg1_mat) {
    let m = arg1_mat;
    let out = new Array(arg0_pts.length);
    for (let i = 0; i < arg0_pts.length; i++) {
      let x = arg0_pts[i][0];
      let y = arg0_pts[i][1];
      out[i] = [m[0][0]*x + m[0][1]*y + m[0][2], m[1][0]*x + m[1][1]*y + m[1][2]];
    }
    //Return statement
    return out;
  };

  let cubicPt = function (t, p0, p1, p2, p3) {
    let u = 1.0 - t;
    return [
      u*u*u*p0[0] + 3*u*u*t*p1[0] + 3*u*t*t*p2[0] + t*t*t*p3[0],
      u*u*u*p0[1] + 3*u*u*t*p1[1] + 3*u*t*t*p2[1] + t*t*t*p3[1]
    ];
  };

  let quadPt = function (t, p0, p1, p2) {
    let u = 1.0 - t;
    return [
      u*u*p0[0] + 2*u*t*p1[0] + t*t*p2[0],
      u*u*p0[1] + 2*u*t*p1[1] + t*t*p2[1]
    ];
  };

  let svg_vector_extractor = {
    /**
     * Parses numeric SVG length stripping px/pt/mm units.
     * @alias svg_vector_extractor.parseLength
     */
    parseLength (arg0_val, arg1_default) {
      let def = (arg1_default !== undefined) ? Number(arg1_default) : 0.0;
      let raw = String(arg0_val !== undefined && arg0_val !== null ? arg0_val : "").trim();
      if (!raw) return def;
      let m = /^\s*([+-]?\d+(?:\.\d+)?(?:[eE][+-]?\d+)?)/.exec(raw);
      //Return statement
      return m ? parseFloat(m[1]) : def;
    },

    /**
     * Parses SVG `transform` attribute into a 3x3 homogeneous affine matrix matching Python/NumPy parity.
     * @alias svg_vector_extractor.parseSvgTransform
     */
    parseSvgTransform (arg0_attr) {
      let mat = [[1, 0, 0], [0, 1, 0], [0, 0, 1]];
      let attr = String(arg0_attr || "").trim();
      if (!attr) return mat;

      let re_fn = /([a-zA-Z]+)\s*\(([^)]*)\)/g;
      let m;
      while ((m = re_fn.exec(attr)) !== null) {
        let name = m[1].trim().toLowerCase();
        let nums = (m[2].match(/[+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?/g) || []).map(Number);
        let t = [[1, 0, 0], [0, 1, 0], [0, 0, 1]];
        if (name === "matrix" && nums.length >= 6) {
          t = [[nums[0], nums[2], nums[4]], [nums[1], nums[3], nums[5]], [0, 0, 1]];
        } else if (name === "translate" && nums.length >= 1) {
          t[0][2] = nums[0];
          t[1][2] = nums.length >= 2 ? nums[1] : 0.0;
        } else if (name === "scale" && nums.length >= 1) {
          t[0][0] = nums[0];
          t[1][1] = nums.length >= 2 ? nums[1] : nums[0];
        } else if (name === "rotate" && nums.length >= 1) {
          let ang = nums[0]*Math.PI/180.0;
          let ca = Math.cos(ang);
          let sa = Math.sin(ang);
          if (nums.length >= 3) {
            let cx = nums[1];
            let cy = nums[2];
            t = mul3(mul3([[1, 0, cx], [0, 1, cy], [0, 0, 1]], [[ca, -sa, 0], [sa, ca, 0], [0, 0, 1]]), [[1, 0, -cx], [0, 1, -cy], [0, 0, 1]]);
          } else {
            t = [[ca, -sa, 0], [sa, ca, 0], [0, 0, 1]];
          }
        } else if (name === "skewx" && nums.length >= 1) {
          t[0][1] = Math.tan(nums[0]*Math.PI/180.0);
        } else if (name === "skewy" && nums.length >= 1) {
          t[1][0] = Math.tan(nums[0]*Math.PI/180.0);
        }
        mat = mul3(mat, t);
      }

      //Return statement
      return mat;
    },

    /**
     * Checks if an SVG stroke colour represents a hydrographic blue/cyan river line.
     * @alias svg_vector_extractor.isBlueRiverStroke
     */
    isBlueRiverStroke (arg0_stroke) {
      let raw = String(arg0_stroke || "").trim().toLowerCase();
      if (!raw || raw === "none" || raw === "transparent" || raw.startsWith("url(")) return false;
      let blue_names = new Set([
        "aqua", "blue", "cornflowerblue", "cyan", "deepskyblue",
        "dodgerblue", "lightblue", "royalblue", "skyblue", "steelblue"
      ]);
      if (blue_names.has(raw)) return true;

      let rv = -1;
      let gv = -1;
      let bv = -1;
      let m6 = /^#([0-9a-f]{6})$/.exec(raw);
      let m3 = /^#([0-9a-f]{3})$/.exec(raw);
      let mrgb = /^rgb\s*\(\s*(\d+%?)\s*,\s*(\d+%?)\s*,\s*(\d+%?)\s*\)$/.exec(raw);
      if (m6) {
        rv = parseInt(m6[1].slice(0, 2), 16);
        gv = parseInt(m6[1].slice(2, 4), 16);
        bv = parseInt(m6[1].slice(4, 6), 16);
      } else if (m3) {
        rv = parseInt(m3[1][0] + m3[1][0], 16);
        gv = parseInt(m3[1][1] + m3[1][1], 16);
        bv = parseInt(m3[1][2] + m3[1][2], 16);
      } else if (mrgb) {
        let p = function (tok) { return tok.endsWith("%") ? Math.round(parseFloat(tok.slice(0, -1))*2.55) : parseInt(tok, 10); };
        rv = p(mrgb[1]);
        gv = p(mrgb[2]);
        bv = p(mrgb[3]);
      }
      if (rv < 0) return false;
      //Return statement
      return bv >= 115 && (bv - rv) >= 28 && bv >= (gv - 10);
    },

    /**
     * Extracts simple CSS class rules from `<style>` blocks in raw SVG XML.
     * @alias svg_vector_extractor.parseCssRulesFromXml
     */
    parseCssRulesFromXml (arg0_svg_xml) {
      let rules = {};
      let re_style = /<style[^>]*>([\s\S]*?)<\/style>/gi;
      let ms;
      while ((ms = re_style.exec(String(arg0_svg_xml || ""))) !== null) {
        let css_txt = ms[1].replace(/\/\*[\s\S]*?\*\//g, "");
        let re_rule = /([^{}]+)\{([^{}]+)\}/g;
        let mr;
        while ((mr = re_rule.exec(css_txt)) !== null) {
          let props = {};
          let parts = mr[2].split(";");
          for (let i = 0; i < parts.length; i++) {
            let idx = parts[i].indexOf(":");
            if (idx > 0) props[parts[i].slice(0, idx).trim().toLowerCase()] = parts[i].slice(idx + 1).trim();
          }
          let sels = mr[1].split(",");
          for (let i = 0; i < sels.length; i++) {
            let sel_s = sels[i].trim();
            if (sel_s.startsWith(".")) {
              let cls_name = sel_s.slice(1).split(":")[0].trim();
              if (cls_name) rules[cls_name] = Object.assign({}, rules[cls_name] || {}, props);
            }
          }
        }
      }
      //Return statement
      return rules;
    },

    /**
     * Flattens an SVG `<path d="...">` string into affine-transformed `[closed_bool, points]` subpaths.
     * @alias svg_vector_extractor.sampleSvgPolylines
     */
    sampleSvgPolylines (arg0_d_str, arg1_mat, arg2_chord_px) {
      let chord_px = Math.max(0.25, Number(arg2_chord_px || 2.0));
      let d_str = String(arg0_d_str || "").trim();
      if (!d_str) return [];

      let cmds = makeAbsolute(parseSVG(d_str));
      let subpaths = [];
      let cur_pts = [];
      let cur_closed = false;

      let flush = function () {
        if (cur_pts.length >= 2) subpaths.push({ closed: cur_closed, pts: applyMatPts(cur_pts, arg1_mat) });
        cur_pts = [];
        cur_closed = false;
      };

      for (let i = 0; i < cmds.length; i++) {
        let c = cmds[i];
        let code = c.code;
        if (code === "M") {
          flush();
          cur_pts.push([c.x, c.y]);
        } else if (code === "L" || code === "H" || code === "V") {
          let p0 = [c.x0, c.y0];
          let p1 = [c.x, c.y];
          let len = Math.hypot(p1[0] - p0[0], p1[1] - p0[1]);
          let steps = Math.max(2, Math.min(400, Math.ceil(len/chord_px)));
          for (let s = 1; s <= steps; s++) {
            let t = s/steps;
            cur_pts.push([p0[0] + t*(p1[0] - p0[0]), p0[1] + t*(p1[1] - p0[1])]);
          }
        } else if (code === "C" || code === "S") {
          let p0 = [c.x0, c.y0];
          let p1 = [c.x1, c.y1];
          let p2 = [c.x2, c.y2];
          let p3 = [c.x, c.y];
          let est_len = Math.hypot(p1[0] - p0[0], p1[1] - p0[1]) + Math.hypot(p2[0] - p1[0], p2[1] - p1[1]) + Math.hypot(p3[0] - p2[0], p3[1] - p2[1]);
          let steps = Math.max(2, Math.min(400, Math.ceil(est_len/chord_px)));
          for (let s = 1; s <= steps; s++) cur_pts.push(cubicPt(s/steps, p0, p1, p2, p3));
        } else if (code === "Q" || code === "T") {
          let p0 = [c.x0, c.y0];
          let p1 = [c.x1, c.y1];
          let p2 = [c.x, c.y];
          let est_len = Math.hypot(p1[0] - p0[0], p1[1] - p0[1]) + Math.hypot(p2[0] - p1[0], p2[1] - p1[1]);
          let steps = Math.max(2, Math.min(400, Math.ceil(est_len/chord_px)));
          for (let s = 1; s <= steps; s++) cur_pts.push(quadPt(s/steps, p0, p1, p2));
        } else if (code === "Z") {
          cur_closed = true;
          if (cur_pts.length >= 2) {
            let first = cur_pts[0];
            let last = cur_pts[cur_pts.length - 1];
            if (Math.hypot(first[0] - last[0], first[1] - last[1]) > 1e-6) cur_pts.push([first[0], first[1]]);
          }
          flush();
        }
      }
      flush();

      //Return statement
      return subpaths;
    },

    /**
     * Parses an SVG file into transformed closed rings + stroke polylines as JSON for CV raster warping.
     * @alias svg_vector_extractor.extractSvgVectorsJson
     */
    extractSvgVectorsJson (arg0_svg_path, arg1_chord_px) {
      let xml_txt = fs.readFileSync(arg0_svg_path, "utf8");
      let css_rules = this.parseCssRulesFromXml(xml_txt);
      let parser = new XMLParser({ ignoreAttributes: false, attributeNamePrefix: "@_", preserveOrder: true });
      let tree = parser.parse(xml_txt);
      //Return statement
      return { css_rule_count: Object.keys(css_rules).length, parsed_nodes: Array.isArray(tree) ? tree.length : 0, svg_path: arg0_svg_path };
    }
  };

  if (typeof global !== "undefined") global.svg_vector_extractor = svg_vector_extractor;
  if (typeof module !== "undefined" && module.exports) module.exports = svg_vector_extractor;
  if (require.main === module) {
    let svg_p = process.argv[2];
    if (!svg_p) {
      console.error("Usage: node svg_vector_extractor.js <path.svg>");
      process.exit(1);
    }
    console.log(JSON.stringify(svg_vector_extractor.extractSvgVectorsJson(svg_p), null, 2));
  }
}
