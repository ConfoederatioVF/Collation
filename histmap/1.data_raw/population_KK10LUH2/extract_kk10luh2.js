//Import libraries
let fs = require("fs");
let JSON5 = require("json5");
let path = require("path");
let { PNG } = require("pngjs");

let WIDTH_5M = 4320;
let HEIGHT_5M = 2160;
let DEFAULT_LUH2_VARS = [
  ["c3ann", "c3ann"],
  ["c3nfx", "c3nfx"],
  ["c3per", "c3per"],
  ["c4ann", "c4ann"],
  ["c4per", "c4per"],
  ["pastr", "pasture"],
  ["urban", "urban"]
];

/**
 * Reads a big-endian 4-channel RGBA Float32 PNG into a `Float32Array`.
 * @alias extract_kk10luh2.readFloat32Png
 *
 * @param {string} arg0_file_path
 *
 * @returns {{ data: Float32Array, height: number, width: number }}
 */
function readFloat32Png (arg0_file_path) {
  //Convert from parameters
  let file_path = arg0_file_path;

  //Declare local instance variables.
  let png = PNG.sync.read(fs.readFileSync(file_path));
  let total_pixels = png.width*png.height;
  let out = new Float32Array(total_pixels);

  //Function body
  for (let i = 0; i < total_pixels; i++) out[i] = png.data.readFloatBE(i*4);

  //Return statement
  return { data: out, height: png.height, width: png.width };
}

/**
 * Writes a `Float32Array` to a big-endian 4-channel RGBA Float32 PNG.
 * @alias extract_kk10luh2.writeFloat32Png
 *
 * @param {string} arg0_file_path
 * @param {Float32Array} arg1_data
 * @param {number} [arg2_width=4320]
 * @param {number} [arg3_height=2160]
 */
function writeFloat32Png (arg0_file_path, arg1_data, arg2_width, arg3_height) {
  //Convert from parameters
  let file_path = arg0_file_path;
  let data = arg1_data;
  let width = (arg2_width !== undefined) ? arg2_width : WIDTH_5M;
  let height = (arg3_height !== undefined) ? arg3_height : HEIGHT_5M;

  //Declare local instance variables.
  let png = new PNG({ height: height, width: width });
  let total_pixels = width*height;

  //Function body
  for (let i = 0; i < total_pixels; i++) {
    let val = data[i];
    if (!Number.isFinite(val) || val < 0) val = 0;
    png.data.writeFloatBE(val, i*4);
  }

  fs.mkdirSync(path.dirname(file_path), { recursive: true });
  fs.writeFileSync(file_path, PNG.sync.write(png, { colorType: 6, inputColorType: 6 }));
}

/**
 * Loads the binary habitable land mask (`> 0`) from Hollinger `land_area_2026.png`.
 * Excludes oceans (`0`) and glaciated ice (`< 0`).
 * @alias extract_kk10luh2.loadHollingerLandMask
 *
 * @param {string} [arg0_root_dir]
 *
 * @returns {Uint8Array}
 */
function loadHollingerLandMask (arg0_root_dir) {
  //Convert from parameters
  let root_dir = (arg0_root_dir) ? arg0_root_dir : path.resolve(__dirname, "../../..");

  //Declare local instance variables.
  let land_path = path.join(root_dir, "histmap/1.data_raw/landuse_Hollinger/landarea/3.rasters/land_area_2026.png");
  let img = readFloat32Png(land_path);
  let mask = new Uint8Array(img.width*img.height);

  //Function body
  for (let i = 0; i < img.data.length; i++) mask[i] = (img.data[i] > 0) ? 1 : 0;

  //Return statement
  return mask;
}

/**
 * Loads sorted canonical NWM years from `common/defines/nwm_defines.json5`.
 * @alias extract_kk10luh2.loadCanonicalNwmYears
 *
 * @param {string} [arg0_root_dir]
 *
 * @returns {Array<number>}
 */
function loadCanonicalNwmYears (arg0_root_dir) {
  //Convert from parameters
  let root_dir = (arg0_root_dir) ? arg0_root_dir : path.resolve(__dirname, "../../..");

  //Declare local instance variables.
  let defines_path = path.join(root_dir, "common/defines/nwm_defines.json5");
  let parsed = JSON5.parse(fs.readFileSync(defines_path, "utf8"));

  //Return statement
  return (Array.isArray(parsed.years) ? parsed.years : []).slice().sort((a, b) => a - b);
}

/**
 * Resamples a north-up source Float32Array to `(dst_w x dst_h)` using exact PIL pixel-centre
 * bilinear interpolation `(x + 0.5)*src_dim/dst_dim - 0.5` and applies the Hollinger land mask.
 * @alias extract_kk10luh2.bilinearResizeAndMask
 *
 * @param {Float32Array} arg0_src
 * @param {number} arg1_src_w
 * @param {number} arg2_src_h
 * @param {number} arg3_dst_w
 * @param {number} arg4_dst_h
 * @param {Uint8Array} [arg5_land_mask]
 *
 * @returns {Float32Array}
 */
function bilinearResizeAndMask (arg0_src, arg1_src_w, arg2_src_h, arg3_dst_w, arg4_dst_h, arg5_land_mask) {
  //Convert from parameters
  let src = arg0_src;
  let src_w = arg1_src_w;
  let src_h = arg2_src_h;
  let dst_w = arg3_dst_w;
  let dst_h = arg4_dst_h;
  let land_mask = arg5_land_mask;

  //Declare local instance variables.
  let dst = new Float32Array(dst_w*dst_h);
  let scale_x = src_w/dst_w;
  let scale_y = src_h/dst_h;
  let x0_arr = new Int32Array(dst_w);
  let x1_arr = new Int32Array(dst_w);
  let wx_arr = new Float32Array(dst_w);

  //Function body
  for (let dx = 0; dx < dst_w; dx++) {
    let sx = Math.min(src_w - 1, Math.max(0, (dx + 0.5)*scale_x - 0.5));
    let x0 = Math.floor(sx);
    x0_arr[dx] = x0;
    x1_arr[dx] = Math.min(src_w - 1, x0 + 1);
    wx_arr[dx] = sx - x0;
  }

  for (let dy = 0; dy < dst_h; dy++) {
    let sy = Math.min(src_h - 1, Math.max(0, (dy + 0.5)*scale_y - 0.5));
    let y0 = Math.floor(sy);
    let y1 = Math.min(src_h - 1, y0 + 1);
    let wy = sy - y0;
    let one_minus_wy = 1 - wy;
    let row0 = y0*src_w;
    let row1 = y1*src_w;
    let dst_row = dy*dst_w;

    for (let dx = 0; dx < dst_w; dx++) {
      let out_idx = dst_row + dx;
      if (land_mask && land_mask[out_idx] === 0) continue;

      let x0 = x0_arr[dx];
      let x1 = x1_arr[dx];
      let wx = wx_arr[dx];
      let one_minus_wx = 1 - wx;
      let top_val = src[row0 + x0]*one_minus_wx + src[row0 + x1]*wx;
      let bot_val = src[row1 + x0]*one_minus_wx + src[row1 + x1]*wx;
      let v = top_val*one_minus_wy + bot_val*wy;

      dst[out_idx] = (v > 1) ? 1 : ((v > 0) ? v : 0);
    }
  }

  //Return statement
  return dst;
}

/**
 * Extracts `KK10.nc` (`-6051..1850`) and `LUH2_GCB2019_states.nc4` (`850..luh2_max`)
 * to 5-arcmin big-endian float32 PNGs masked by Hollinger `land_area_2026.png > 0`.
 * @alias extract_kk10luh2.extractKK10LUH2
 *
 * @param {Object} [arg0_options]
 *  @param {boolean} [arg0_options.force=false]
 *  @param {boolean} [arg0_options.overwrite]
 *  @param {boolean} [arg0_options.extract_kk10=true]
 *  @param {boolean} [arg0_options.extract_luh2=true]
 *  @param {Array<Array<string>>} [arg0_options.luh2_vars]
 *  @param {string} [arg0_options.output_dir]
 *  @param {string} [arg0_options.raw_dir]
 *  @param {Array<number>} [arg0_options.years]
 *
 * @returns {Promise<{ kk10_written: number, kk10_skipped: number, luh2_written: number, luh2_skipped: number }>}
 */
async function extractKK10LUH2 (arg0_options) {
  //Convert from parameters
  let options = (arg0_options) ? arg0_options : {};

  //Initialise options
  let force = (options.force !== undefined) ? Boolean(options.force) :
    ((options.overwrite !== undefined) ? Boolean(options.overwrite) : false);
  let raw_dir = (options.raw_dir) ? options.raw_dir : __dirname;
  let out_dir = (options.output_dir) ? options.output_dir : raw_dir;
  let root_dir = path.resolve(__dirname, "../../..");
  let extract_kk10 = (options.extract_kk10 !== undefined) ? Boolean(options.extract_kk10) : true;
  let extract_luh2 = (options.extract_luh2 !== undefined) ? Boolean(options.extract_luh2) : true;
  let luh2_vars = Array.isArray(options.luh2_vars) ? options.luh2_vars : DEFAULT_LUH2_VARS;

  //Declare local instance variables.
  let h5 = await import("h5wasm/node");
  let kk10_skipped = 0;
  let kk10_written = 0;
  let land_mask = loadHollingerLandMask(root_dir);
  let luh2_skipped = 0;
  let luh2_written = 0;
  let nwm_years = loadCanonicalNwmYears(root_dir);
  let target_years = Array.isArray(options.years) ?
    options.years.map(Number).filter(Number.isFinite).sort((a, b) => a - b) : nwm_years;

  await h5.ready;

  //1. Extract KK10.nc
  if (extract_kk10) {
    let kk10_nc = path.join(raw_dir, "KK10.nc");
    if (fs.existsSync(kk10_nc)) {
      let kk10_out_dir = path.join(out_dir, "KK10");
      fs.mkdirSync(kk10_out_dir, { recursive: true });
      let f_kk = new h5.File(kk10_nc, "r");

      try {
        let years_arr = Array.from(f_kk.get("year").value);
        let year_idx_map = new Map();
        for (let i = 0; i < years_arr.length; i++) year_idx_map.set(Number(years_arr[i]), i);

        let ds = f_kk.get("land_use");
        let scale_factor = (ds.attrs && ds.attrs.scale_factor && ds.attrs.scale_factor.value) ?
          Number(ds.attrs.scale_factor.value[0]) : 1e-4;
        let fill_val = (ds.attrs && ds.attrs._FillValue && ds.attrs._FillValue.value) ?
          Number(ds.attrs._FillValue.value[0]) : -32768;

        for (let i = 0; i < target_years.length; i++) {
          let yr = target_years[i];
          if (yr < -6051 || yr > 1850) continue;

          let out_path = path.join(kk10_out_dir, `KK10_${yr}.png`);
          if (!force && fs.existsSync(out_path) && fs.statSync(out_path).size > 67) {
            kk10_skipped++;
            continue;
          }

          let lookup_yr = (yr === 0) ? -1 : yr;
          let ti = year_idx_map.get(lookup_yr);
          if (ti === undefined) continue;

          let raw = ds.slice([[ti, ti + 1], [0, HEIGHT_5M], [0, WIDTH_5M]]);
          let out = new Float32Array(WIDTH_5M*HEIGHT_5M);

          for (let dr = 0; dr < HEIGHT_5M; dr++) {
            let sr = HEIGHT_5M - 1 - dr;
            let src_row = sr*WIDTH_5M;
            let dst_row = dr*WIDTH_5M;

            for (let dc = 0; dc < WIDTH_5M; dc++) {
              let idx = dst_row + dc;
              if (land_mask[idx] === 0) continue;

              let raw_v = raw[src_row + dc];
              if (raw_v === fill_val || raw_v < 0) continue;

              let scaled = raw_v*scale_factor;
              out[idx] = (scaled > 1) ? 1 : ((scaled > 0) ? scaled : 0);
            }
          }

          writeFloat32Png(out_path, out, WIDTH_5M, HEIGHT_5M);
          kk10_written++;
        }
      } finally {
        f_kk.close();
      }
    }
  }

  //2. Extract LUH2_GCB2019_states.nc4
  if (extract_luh2) {
    let luh2_nc = path.join(raw_dir, "LUH2_GCB2019_states.nc4");
    if (fs.existsSync(luh2_nc)) {
      let f_luh2 = new h5.File(luh2_nc, "r");

      try {
        let time_vals = Array.from(f_luh2.get("time").value);
        let year_idx_map = new Map();
        let max_luh2_yr = 850;

        for (let i = 0; i < time_vals.length; i++) {
          let yr = Math.floor(850 + Number(time_vals[i])/365);
          year_idx_map.set(yr, i);
          if (yr > max_luh2_yr) max_luh2_yr = yr;
        }

        let src_h = 720;
        let src_w = 1440;
        let flipped_buf = new Float32Array(src_h*src_w);

        for (let x = 0; x < luh2_vars.length; x++) {
          let nc_var = luh2_vars[x][0];
          let out_var = luh2_vars[x][1];
          let ds = f_luh2.get(nc_var);
          if (!ds) continue;

          let var_out_dir = path.join(out_dir, "LUH2", out_var);
          fs.mkdirSync(var_out_dir, { recursive: true });

          for (let y = 0; y < target_years.length; y++) {
            let yr = target_years[y];
            if (yr < 850 || yr > max_luh2_yr) continue;

            let out_path = path.join(var_out_dir, `LUH2_${out_var}_${yr}.png`);
            if (!force && fs.existsSync(out_path) && fs.statSync(out_path).size > 67) {
              luh2_skipped++;
              continue;
            }

            let ti = year_idx_map.get(yr);
            if (ti === undefined) continue;

            let slice = ds.slice([[0, src_h], [0, src_w], [ti, ti + 1]]);
            for (let r = 0; r < src_h; r++) {
              let sr = src_h - 1 - r;
              let s_row = sr*src_w;
              let d_row = r*src_w;

              for (let c = 0; c < src_w; c++) {
                let v = slice[s_row + c];
                flipped_buf[d_row + c] = (Number.isFinite(v) && v >= 0 && v <= 1) ? v : 0;
              }
            }

            let out_grid = bilinearResizeAndMask(flipped_buf, src_w, src_h, WIDTH_5M, HEIGHT_5M, land_mask);
            writeFloat32Png(out_path, out_grid, WIDTH_5M, HEIGHT_5M);
            luh2_written++;
          }
        }
      } finally {
        f_luh2.close();
      }
    }
  }

  //Return statement
  return {
    kk10_skipped: kk10_skipped,
    kk10_written: kk10_written,
    luh2_skipped: luh2_skipped,
    luh2_written: luh2_written
  };
}

module.exports = {
  bilinearResizeAndMask: bilinearResizeAndMask,
  extractKK10LUH2: extractKK10LUH2,
  loadCanonicalNwmYears: loadCanonicalNwmYears,
  loadHollingerLandMask: loadHollingerLandMask,
  readFloat32Png: readFloat32Png,
  writeFloat32Png: writeFloat32Png
};

if (require.main === module) {
  let force_flag = process.argv.includes("--force") || process.argv.includes("--overwrite");
  extractKK10LUH2({ force: force_flag }).then((arg0_summary) => {
    console.log(`[extract_kk10luh2] Complete:`, arg0_summary);
  }).catch((arg0_err) => {
    console.error(`[extract_kk10luh2] Failed:`, arg0_err);
    process.exit(1);
  });
}
