//Import modules
let fs = require("node:fs");
let path = require("node:path");
let zlib = require("node:zlib");
let { PNG } = require("pngjs");
let GeosFramework = require(path.resolve(__dirname, "../../../../../UF/js/geospatiale/geos_framework.js"));

//Initialise constants
let GRID_H = 2160;
let GRID_W = 4320;
let HOLLINGER_DIR = path.resolve(__dirname, "../../../../1.data_raw/landuse_Hollinger/landarea/3.rasters");
let INV_SUB2 = 1.0/(16*16);
let REGIONS = [
  "AUSTRAL", "CASTLE", "CENTAUR", "HANDBOOK", "INDUS", "JADE", "JAGUAR",
  "MAGNETIC", "MANDALA", "NICETHI", "POLARIS", "PRETA", "QUIPU", "SARAY"
];
let SUB_RES = 16;
let SVEA_ROOT = path.resolve(__dirname, "../../../../..");

//Initialise functions
{
  let subadmin_frac_weights = {
    /**
     * Lists available Hollinger `land_area_<yr>.png` years sorted ascending.
     * @alias subadmin_frac_weights.getHollingerYears
     *
     * @returns {Array<number>}
     */
    getHollingerYears () {
      let yrs = [];
      if (fs.existsSync(HOLLINGER_DIR)) {
        let files = fs.readdirSync(HOLLINGER_DIR);
        for (let i = 0; i < files.length; i++) {
          let m = files[i].match(/^land_area_(-?\d+)\.png$/);
          if (m) yrs.push(parseInt(m[1], 10));
        }
      }
      yrs.sort(function (a, b) { return a - b; });

      //Return statement
      return yrs;
    },

    /**
     * Loads and caches boolean Hollinger habitable land mask (`> 0` and non-transparent) nearest `arg0_yr`.
     * @alias subadmin_frac_weights.loadLandMask
     *
     * @param {number} arg0_yr
     * @param {Array<number>} arg1_avail_yrs
     * @param {Map<number, Uint8Array>} arg2_cache
     *
     * @returns {Uint8Array}
     */
    loadLandMask (arg0_yr, arg1_avail_yrs, arg2_cache) {
      //Convert from parameters
      let avail_yrs = arg1_avail_yrs;
      let cache = arg2_cache;
      let yr = arg0_yr;

      //Guard clauses
      if (!avail_yrs || avail_yrs.length === 0) {
        let full = new Uint8Array(GRID_H*GRID_W);
        full.fill(1);
        //Return statement
        return full;
      }

      //Declare local instance variables
      let best_d = Infinity;
      let best_yr = avail_yrs[0];

      //Function body
      for (let i = 0; i < avail_yrs.length; i++) {
        let d = Math.abs(avail_yrs[i] - yr);
        if (d < best_d) {
          best_d = d;
          best_yr = avail_yrs[i];
        }
      }
      if (cache.has(best_yr)) {
        //Return statement
        return cache.get(best_yr);
      }

      let lp = path.join(HOLLINGER_DIR, `land_area_${best_yr}.png`);
      let png = PNG.sync.read(fs.readFileSync(lp));
      let raw = png.data;
      let dv = new DataView(raw.buffer, raw.byteOffset, raw.byteLength);
      let n_px = GRID_H*GRID_W;
      let land = new Uint8Array(n_px);

      for (let i = 0; i < n_px; i++) {
        let o = i*4;
        if ((raw[o] | raw[o + 1] | raw[o + 2] | raw[o + 3]) === 0) continue;
        let v = dv.getFloat32(o, false);
        if (Number.isFinite(v) && v > 0.0) land[i] = 1;
      }
      if (cache.size >= 8) cache.delete(cache.keys().next().value);
      cache.set(best_yr, land);

      //Return statement
      return land;
    },

    /**
     * Reads dominant unit ID PNG (`rgb24_big_endian` or legacy 16-bit R|G).
     * @alias subadmin_frac_weights.readDominantIdGrid
     *
     * @param {string} arg0_png_path
     * @param {boolean} arg1_is_rgb24
     *
     * @returns {Uint32Array}
     */
    readDominantIdGrid (arg0_png_path, arg1_is_rgb24) {
      //Convert from parameters
      let is_rgb24 = arg1_is_rgb24;
      let png_path = arg0_png_path;

      //Declare local instance variables
      let png = PNG.sync.read(fs.readFileSync(png_path));
      let raw = png.data;
      let n_px = GRID_H*GRID_W;
      let ids = new Uint32Array(n_px);

      //Function body
      for (let i = 0; i < n_px; i++) {
        let o = i*4;
        if (raw[o + 3] === 0) continue;
        ids[i] = is_rgb24 ?
          ((raw[o] << 16) | (raw[o + 1] << 8) | raw[o + 2]) >>> 0 :
          ((raw[o] << 8) | raw[o + 1]) >>> 0;
      }

      //Return statement
      return ids;
    },

    /**
     * Scanline-fills a ring in sub-pixel coordinates onto a binary canvas (`arg4_val` = `1` fill or `0` carve hole).
     * @alias subadmin_frac_weights.fillSubRing
     *
     * @param {Uint8Array} arg0_canvas
     * @param {number} arg1_w
     * @param {number} arg2_h
     * @param {Array<Array<number>>} arg3_ring
     * @param {number} arg4_val
     * @param {number} arg5_sx
     * @param {number} arg6_sy
     * @param {number} arg7_ox
     * @param {number} arg8_oy
     */
    fillSubRing (arg0_canvas, arg1_w, arg2_h, arg3_ring, arg4_val, arg5_sx, arg6_sy, arg7_ox, arg8_oy) {
      //Convert from parameters
      let canvas = arg0_canvas;
      let h = arg2_h;
      let ox = arg7_ox;
      let oy = arg8_oy;
      let ring = arg3_ring;
      let sx = arg5_sx;
      let sy = arg6_sy;
      let val = arg4_val;
      let w = arg1_w;

      //Guard clauses
      if (!ring || ring.length < 3) return;

      //Declare local instance variables
      let min_y = h;
      let max_y = -1;
      let n = ring.length;
      let pts_x = new Float64Array(n);
      let pts_y = new Float64Array(n);

      //Function body
      for (let i = 0; i < n; i++) {
        let px = (ring[i][0] + 180.0)*sx - ox;
        let py = (90.0 - ring[i][1])*sy - oy;
        pts_x[i] = px;
        pts_y[i] = py;
        if (py < min_y) min_y = py;
        if (py > max_y) max_y = py;
      }

      let r_lo = Math.max(0, Math.floor(min_y));
      let r_hi = Math.min(h - 1, Math.ceil(max_y));
      let xs = [];

      for (let r = r_lo; r <= r_hi; r++) {
        let py = r + 0.5;
        xs.length = 0;
        for (let i = 0, j = n - 1; i < n; j = i++) {
          let yi = pts_y[i];
          let yj = pts_y[j];
          if ((yi > py) !== (yj > py)) {
            let x_int = pts_x[j] + (py - yj)*(pts_x[i] - pts_x[j])/(yi - yj);
            xs.push(x_int);
          }
        }
        if (xs.length < 2) continue;
        xs.sort(function (a, b) { return a - b; });
        let row_off = r*w;
        for (let k = 0; k + 1 < xs.length; k += 2) {
          let c0 = Math.max(0, Math.ceil(xs[k] - 0.5));
          let c1 = Math.min(w - 1, Math.floor(xs[k + 1] - 0.5));
          for (let c = c0; c <= c1; c++) canvas[row_off + c] = val;
        }
      }
    },

    /**
     * Computes `16x16` sub-pixel fractional coverage over Hollinger land cells for one GeoJSON Polygon/MultiPolygon.
     * @alias subadmin_frac_weights.rasterisePolygonFractions
     *
     * @param {Object} arg0_geom
     * @param {Uint8Array} arg1_land_bool
     *
     * @returns {Promise<Object>} `{ fracs: Float32Array, px: Uint32Array }`
     */
    async rasterisePolygonFractions (arg0_geom, arg1_land_bool) {
      //Convert from parameters
      let geom = arg0_geom;
      let land_bool = arg1_land_bool;

      //Guard clauses
      if (!geom || !geom.coordinates) {
        //Return statement
        return { fracs: new Float32Array(0), px: new Uint32Array(0) };
      }

      //Declare local instance variables
      let b = GeosFramework.bounds(geom);
      if (!b) return { fracs: new Float32Array(0), px: new Uint32Array(0) };
      let [minx, miny, maxx, maxy] = b;
      let c0 = Math.max(0, Math.min(GRID_W - 1, Math.floor((minx + 180.0)/360.0*GRID_W)));
      let c1 = Math.max(c0, Math.min(GRID_W - 1, Math.floor((maxx + 180.0)/360.0*GRID_W)));
      let r0 = Math.max(0, Math.min(GRID_H - 1, Math.floor((90.0 - maxy)/180.0*GRID_H)));
      let r1 = Math.max(r0, Math.min(GRID_H - 1, Math.floor((90.0 - miny)/180.0*GRID_H)));
      let w_cells = c1 - c0 + 1;
      let h_cells = r1 - r0 + 1;

      //Function body
      if (w_cells*h_cells > 400000 && geom.type === "MultiPolygon") {
        let agg = new Map();
        for (let i = 0; i < geom.coordinates.length; i++) {
          let part = { coordinates: geom.coordinates[i], type: "Polygon" };
          let sub = await this.rasterisePolygonFractions(part, land_bool);
          for (let x = 0; x < sub.px.length; x++) {
            let k = sub.px[x];
            let prev = agg.get(k) || 0.0;
            agg.set(k, Math.min(1.0, prev + sub.fracs[x]));
          }
        }
        let n_out = agg.size;
        let out_px = new Uint32Array(n_out);
        let out_fr = new Float32Array(n_out);
        let idx = 0;
        for (let [k, v] of agg.entries()) {
          out_px[idx] = k;
          out_fr[idx] = v;
          idx++;
        }
        //Return statement
        return { fracs: out_fr, px: out_px };
      }

      let sub_w = w_cells*SUB_RES;
      let sub_h = h_cells*SUB_RES;
      let canvas = new Uint8Array(sub_w*sub_h);
      let sx = (GRID_W/360.0)*SUB_RES;
      let sy = (GRID_H/180.0)*SUB_RES;
      let ox = c0*SUB_RES;
      let oy = r0*SUB_RES;

      let polys = (geom.type === "Polygon") ? [geom.coordinates] : geom.coordinates;
      for (let i = 0; i < polys.length; i++) {
        let rings = polys[i];
        if (!rings || rings.length === 0) continue;
        this.fillSubRing(canvas, sub_w, sub_h, rings[0], 1, sx, sy, ox, oy);
        for (let h_i = 1; h_i < rings.length; h_i++) {
          this.fillSubRing(canvas, sub_w, sub_h, rings[h_i], 0, sx, sy, ox, oy);
        }
      }

      let out_px_list = [];
      let out_fr_list = [];
      for (let dr = 0; dr < h_cells; dr++) {
        let gr = r0 + dr;
        for (let dc = 0; dc < w_cells; dc++) {
          let gc = c0 + dc;
          let g_idx = gr*GRID_W + gc;
          if (!land_bool[g_idx]) continue;

          let sr0 = dr*SUB_RES;
          let sc0 = dc*SUB_RES;
          let sum = 0;
          for (let sy_i = 0; sy_i < SUB_RES; sy_i++) {
            let off = (sr0 + sy_i)*sub_w + sc0;
            for (let sx_i = 0; sx_i < SUB_RES; sx_i++) sum += canvas[off + sx_i];
          }
          if (sum > 0) {
            out_px_list.push(g_idx >>> 0);
            out_fr_list.push(sum*INV_SUB2);
          }
        }
      }

      if (out_px_list.length > 0) {
        //Return statement
        return { fracs: new Float32Array(out_fr_list), px: new Uint32Array(out_px_list) };
      }

      //Micro-enclave smaller than 1/256 cell: map to representative point if terrestrial
      let rp = await GeosFramework.representativePoint(geom);
      if (rp) {
        let rc = Math.max(0, Math.min(GRID_W - 1, Math.floor((rp[0] + 180.0)/360.0*GRID_W)));
        let rr = Math.max(0, Math.min(GRID_H - 1, Math.floor((90.0 - rp[1])/180.0*GRID_H)));
        if (land_bool[rr*GRID_W + rc]) {
          let cell_area = (180.0/GRID_H)*(360.0/GRID_W);
          let geom_area = await GeosFramework.area(geom);
          let f_val = Math.max(INV_SUB2, Math.min(1.0, geom_area/Math.max(1e-12, cell_area)));
          //Return statement
          return {
            fracs: new Float32Array([f_val]),
            px: new Uint32Array([(rr*GRID_W + rc) >>> 0])
          };
        }
      }

      //Return statement
      return { fracs: new Float32Array(0), px: new Uint32Array(0) };
    },

    /**
     * Emits exact `VSFR` v1 binary file (`16`-byte header + `10`-byte `<IIH` records).
     * @alias subadmin_frac_weights.writeVsfrBinary
     *
     * @param {string} arg0_bin_path
     * @param {number} arg1_lvl
     * @param {number} arg2_yr
     * @param {Uint32Array} arg3_px
     * @param {Uint32Array} arg4_uid
     * @param {Uint16Array} arg5_u16
     */
    writeVsfrBinary (arg0_bin_path, arg1_lvl, arg2_yr, arg3_px, arg4_uid, arg5_u16) {
      //Convert from parameters
      let bin_path = arg0_bin_path;
      let lvl = arg1_lvl;
      let n = arg3_px.length;
      let px = arg3_px;
      let u16 = arg5_u16;
      let uid = arg4_uid;
      let yr = arg2_yr;

      //Declare local instance variables
      let out = Buffer.allocUnsafe(16 + n*10);

      //Function body
      out.write("VSFR", 0, 4, "ascii");
      out.writeUInt16LE(1, 4);
      out.writeUInt16LE(lvl, 6);
      out.writeInt32LE(yr, 8);
      out.writeUInt32LE(n >>> 0, 12);

      for (let i = 0; i < n; i++) {
        let off = 16 + i*10;
        out.writeUInt32LE(px[i] >>> 0, off);
        out.writeUInt32LE(uid[i] >>> 0, off + 4);
        out.writeUInt16LE(u16[i], off + 8);
      }
      fs.writeFileSync(bin_path, out);
    },

    /**
     * Builds all fractional coverage `.bin` files for one macro-region and updates `subadmin_adm<L>_meta_<year>.json`.
     * @alias subadmin_frac_weights.processRegion
     *
     * @param {string} arg0_region
     *
     * @returns {Promise<Object>}
     */
    async processRegion (arg0_region) {
      //Convert from parameters
      let reg = arg0_region;

      //Declare local instance variables
      let t0 = Date.now();
      let sub_dir = path.join(SVEA_ROOT, "histmap/1.data_raw/population_regional", reg, "_shared/subadmin");
      let rasters_dir = path.join(sub_dir, "rasters");
      let cache_dir = path.join(sub_dir, "cache");
      let hollinger_yrs = this.getHollingerYears();
      let la_cache = new Map();
      let snaps_built = 0;
      let total_records = 0;
      let max_pixel_sum_viol = 0;
      let meta_re = /^subadmin_adm([123])_meta_(-?\d+)\.json$/;

      //Function body
      for (let lvl of [3, 2, 1]) {
        let ldir = path.join(rasters_dir, `adm${lvl}`);
        if (!fs.existsSync(ldir)) continue;
        let files = fs.readdirSync(ldir).sort();

        for (let fi = 0; fi < files.length; fi++) {
          let fn = files[fi];
          let m = meta_re.exec(fn);
          if (!m) continue;
          let yr = parseInt(m[2], 10);
          let meta_path = path.join(ldir, fn);
          let png_path = path.join(ldir, `subadmin_adm${lvl}_id_${yr}.png`);
          let cache_path = path.join(cache_dir, `disjoint_adm${lvl}_${yr}.wkb.json.gz`);
          let bin_name = `subadmin_adm${lvl}_frac_${yr}.bin`;
          let bin_path = path.join(ldir, bin_name);

          let meta = JSON.parse(fs.readFileSync(meta_path, "utf8"));
          let land_bool = this.loadLandMask(yr, hollinger_yrs, la_cache);
          let wkb_map = {};
          if (fs.existsSync(cache_path)) {
            wkb_map = JSON.parse(zlib.gunzipSync(fs.readFileSync(cache_path)).toString("utf8"));
          }

          let is_rgb24 = (meta.encoding === "rgb24_big_endian" || meta.id_encoding === "rgb24_big_endian" || meta.schema_version === "3.0_attested_subadmin");
          let dom_grid = fs.existsSync(png_path) ? this.readDominantIdGrid(png_path, is_rgb24) : null;

          let rec_px = [];
          let rec_uid = [];
          let rec_f = [];
          let vec_uids = new Set();

          let sorted_uids = Object.keys(wkb_map).map(function (k) { return parseInt(k, 10); }).sort(function (a, b) { return a - b; });
          for (let ui = 0; ui < sorted_uids.length; ui++) {
            let uid_int = sorted_uids[ui];
            vec_uids.add(uid_int);
            let wkb_buf = Buffer.from(wkb_map[String(uid_int)], "base64");
            let geom = await GeosFramework.wkbToGeojson(wkb_buf);
            if (!geom) continue;
            let { fracs, px } = await this.rasterisePolygonFractions(geom, land_bool);
            for (let k = 0; k < px.length; k++) {
              rec_px.push(px[k]);
              rec_uid.push(uid_int >>> 0);
              rec_f.push(fracs[k]);
            }
          }

          if (dom_grid) {
            for (let p = 0; p < dom_grid.length; p++) {
              let du = dom_grid[p];
              if (du > 0 && !vec_uids.has(du)) {
                rec_px.push(p >>> 0);
                rec_uid.push(du >>> 0);
                rec_f.push(1.0);
              }
            }
          }

          let n_rec = rec_px.length;
          if (n_rec > 0) {
            let n_px = GRID_H*GRID_W;
            let px_float_sum = new Float64Array(n_px);
            for (let i = 0; i < n_rec; i++) px_float_sum[rec_px[i]] += rec_f[i];

            let all_u16 = new Uint16Array(n_rec);
            let px_sum_u16 = new Int32Array(n_px);
            for (let i = 0; i < n_rec; i++) {
              let f = rec_f[i];
              let s = px_float_sum[rec_px[i]];
              if (s > 1.0) f = f/s;
              let q = Math.min(65535, Math.max(1, Math.round(f*65535.0)));
              all_u16[i] = q;
              px_sum_u16[rec_px[i]] += q;
            }

            //Exact integer rounding guard so per-pixel quantised sum NEVER exceeds 65535
            let bad_map = new Map();
            for (let i = 0; i < n_rec; i++) {
              let p = rec_px[i];
              if (px_sum_u16[p] > 65535) {
                let arr = bad_map.get(p);
                if (!arr) {
                  arr = [];
                  bad_map.set(p, arr);
                }
                arr.push(i);
              }
            }
            for (let [bp, idxs] of bad_map.entries()) {
              let excess = px_sum_u16[bp] - 65535;
              for (let k = 0; k < idxs.length && excess > 0; k++) {
                let idx_k = idxs[k];
                let take = Math.min(excess, all_u16[idx_k] - 1);
                if (take > 0) {
                  all_u16[idx_k] -= take;
                  px_sum_u16[bp] -= take;
                  excess -= take;
                }
              }
              if (px_sum_u16[bp] > 65535) max_pixel_sum_viol++;
            }

            let order = new Int32Array(n_rec);
            for (let i = 0; i < n_rec; i++) order[i] = i;
            order.sort(function (a, b) {
              if (rec_uid[a] !== rec_uid[b]) return rec_uid[a] - rec_uid[b];
              return rec_px[a] - rec_px[b];
            });

            let s_px = new Uint32Array(n_rec);
            let s_uid = new Uint32Array(n_rec);
            let s_u16 = new Uint16Array(n_rec);
            for (let i = 0; i < n_rec; i++) {
              let oi = order[i];
              s_px[i] = rec_px[oi];
              s_uid[i] = rec_uid[oi];
              s_u16[i] = all_u16[oi];
            }

            this.writeVsfrBinary(bin_path, lvl, yr, s_px, s_uid, s_u16);
            total_records += n_rec;
            meta.frac_bin = bin_name;
            meta.frac_records = n_rec;
            fs.writeFileSync(meta_path, JSON.stringify(meta, null, 2), "utf8");
            snaps_built++;
          }

          if (fs.existsSync(cache_path)) {
            try { fs.unlinkSync(cache_path); } catch (e) {}
          }
        }
      }

      //Return statement
      return {
        elapsed_sec: Number(((Date.now() - t0)/1000.0).toFixed(2)),
        max_sum_violations: max_pixel_sum_viol,
        region: reg,
        snapshots: snaps_built,
        total_records: total_records
      };
    },

    /**
     * Runs VSFR fractional weight generation across all 14 macro-regions.
     * @alias subadmin_frac_weights.runAll
     *
     * @returns {Promise<number>} Total pixel sum violations
     */
    async runAll () {
      let t0 = Date.now();
      let total_viol = 0;

      for (let i = 0; i < REGIONS.length; i++) {
        let res = await this.processRegion(REGIONS[i]);
        total_viol += res.max_sum_violations;
        console.log(
          `[B_build_subadmin_fractional_weights] ${res.region}: snaps=${res.snapshots}, ` +
          `records=${res.total_records}, sum_violations=${res.max_sum_violations} (${res.elapsed_sec}s)`
        );
      }
      console.log(`[B_build_subadmin_fractional_weights] COMPLETE all 14 regions in ${((Date.now() - t0)/1000.0).toFixed(1)}s (violations=${total_viol}).`);

      //Return statement
      return total_viol;
    }
  };

  if (typeof global !== "undefined") global.subadmin_frac_weights = subadmin_frac_weights;
  if (typeof module !== "undefined" && module.exports) module.exports = { GRID_H, GRID_W, INV_SUB2, REGIONS, SUB_RES, subadmin_frac_weights };
  if (require.main === module) {
    subadmin_frac_weights.runAll().then(function (total_viol) {
      if (total_viol > 0) process.exit(1);
    }).catch(function (err) {
      console.error(err);
      process.exit(1);
    });
  }
}
