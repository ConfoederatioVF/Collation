//Import libraries
let fs = require("fs");
let JSON5 = require("json5");
let path = require("path");
let { PNG } = require("pngjs");

let WIDTH_5M = 4320;
let HEIGHT_5M = 2160;
let TOTAL_PIXELS = WIDTH_5M*HEIGHT_5M;
let DEFAULT_YEARS = [2020, 2021, 2022, 2023, 2024, 2025, 2026];

/**
 * Decodes a 4-channel big-endian Float32 PNG file into a `Float32Array`.
 * @alias adjust_modern_substrata.readFloat32Png
 *
 * @param {string} arg0_file_path
 *
 * @returns {Float32Array}
 */
function readFloat32Png (arg0_file_path) {
  //Convert from parameters
  let file_path = arg0_file_path;

  //Declare local instance variables.
  let png = PNG.sync.read(fs.readFileSync(file_path));
  let out = new Float32Array(png.width*png.height);

  //Function body
  for (let i = 0; i < out.length; i++) {
    let v = png.data.readFloatBE(i*4);
    out[i] = (Number.isFinite(v) && v > 0) ? v : 0;
  }

  //Return statement
  return out;
}

/**
 * Encodes a `Float32Array` into a 4-channel big-endian RGBA Float32 PNG file.
 * @alias adjust_modern_substrata.writeFloat32Png
 *
 * @param {string} arg0_file_path
 * @param {Float32Array} arg1_data
 */
function writeFloat32Png (arg0_file_path, arg1_data) {
  //Convert from parameters
  let file_path = arg0_file_path;
  let data = arg1_data;

  //Declare local instance variables.
  let png = new PNG({ height: HEIGHT_5M, width: WIDTH_5M });

  //Function body
  for (let i = 0; i < TOTAL_PIXELS; i++) {
    let v = data[i];
    if (!Number.isFinite(v) || v < 0) v = 0;
    png.data.writeFloatBE(v, i*4);
  }

  fs.mkdirSync(path.dirname(file_path), { recursive: true });
  fs.writeFileSync(file_path, PNG.sync.write(png, { colorType: 6, inputColorType: 6 }));
}

/**
 * Encodes a `Float32Array` into a rounded big-endian Int32 RGBA GeoPNG (`rasters_5.geopng_int32`).
 * @alias adjust_modern_substrata.writeInt32Png
 *
 * @param {string} arg0_file_path
 * @param {Float32Array} arg1_data
 */
function writeInt32Png (arg0_file_path, arg1_data) {
  //Convert from parameters
  let file_path = arg0_file_path;
  let data = arg1_data;

  //Declare local instance variables.
  let png = new PNG({ height: HEIGHT_5M, width: WIDTH_5M });

  //Function body
  for (let i = 0; i < TOTAL_PIXELS; i++) {
    let v = data[i];
    let iv = (Number.isFinite(v) && v > 0) ? Math.round(v) : 0;
    png.data.writeInt32BE(iv, i*4);
  }

  fs.mkdirSync(path.dirname(file_path), { recursive: true });
  fs.writeFileSync(file_path, PNG.sync.write(png, { colorType: 6, inputColorType: 6 }));
}

/**
 * Sums all 36 WorldPop `CN_1km_R2025A_UA_v1_5arc.png` cohort rasters for a given year.
 * @alias adjust_modern_substrata.sumWorldPopCohorts
 *
 * @param {string} arg0_worldpop_dir
 * @param {number} arg1_year
 *
 * @returns {Float32Array|null}
 */
function sumWorldPopCohorts (arg0_worldpop_dir, arg1_year) {
  //Convert from parameters
  let worldpop_dir = arg0_worldpop_dir;
  let year = arg1_year;

  //Guard clause
  if (!fs.existsSync(worldpop_dir)) return null;

  //Declare local instance variables.
  let pattern = `_${year}_CN_1km_R2025A_UA_v1_5arc.png`;
  let files = fs.readdirSync(worldpop_dir).filter((f) => f.endsWith(pattern)).sort();
  if (files.length === 0) return null;

  let accum = new Float32Array(TOTAL_PIXELS);

  //Function body
  for (let i = 0; i < files.length; i++) {
    let d = readFloat32Png(path.join(worldpop_dir, files[i]));
    for (let p = 0; p < TOTAL_PIXELS; p++) {
      let v = d[p];
      if (v > 0) accum[p] += v;
    }
  }

  //Return statement
  return accum;
}

/**
 * Builds a pixel-indexed country ID map from `admin_modern/geocodes.png` and `country_targets_2020_2026.json5`.
 * @alias adjust_modern_substrata.loadCountryPixelIndex
 *
 * @param {string} arg0_geocodes_png
 * @param {Object} arg1_targets_cfg
 *
 * @returns {{ iso_list: Array<string>, pixel_iso_idx: Int16Array }}
 */
function loadCountryPixelIndex (arg0_geocodes_png, arg1_targets_cfg) {
  //Convert from parameters
  let geocodes_png_path = arg0_geocodes_png;
  let targets_cfg = arg1_targets_cfg;

  //Declare local instance variables.
  let colour_to_idx = new Map();
  let countries = (targets_cfg && targets_cfg.countries) ? targets_cfg.countries : {};
  let iso_list = Object.keys(countries);
  let pixel_iso_idx = new Int16Array(TOTAL_PIXELS);

  pixel_iso_idx.fill(-1);

  //Function body
  for (let i = 0; i < iso_list.length; i++) {
    let c = countries[iso_list[i]];
    if (c && Array.isArray(c.colour) && c.colour.length >= 3) {
      let key = (c.colour[0] << 16) | (c.colour[1] << 8) | c.colour[2];
      colour_to_idx.set(key, i);
    }
  }

  let png = PNG.sync.read(fs.readFileSync(geocodes_png_path));
  for (let i = 0; i < TOTAL_PIXELS; i++) {
    let r = png.data[i*4];
    let g = png.data[i*4 + 1];
    let b = png.data[i*4 + 2];
    let a = png.data[i*4 + 3];
    if (a === 0) continue;

    let idx = colour_to_idx.get((r << 16) | (g << 8) | b);
    if (idx !== undefined) pixel_iso_idx[i] = idx;
  }

  //Return statement
  return { iso_list: iso_list, pixel_iso_idx: pixel_iso_idx };
}

/**
 * Calibrates a spatial base raster pixel-by-pixel to empirical UN WPP country targets for `year`.
 * @alias adjust_modern_substrata.calibrateGridToCountryTargets
 *
 * @param {Float32Array} arg0_base_grid
 * @param {number} arg1_year
 * @param {Object} arg2_targets_cfg
 * @param {{ iso_list: Array<string>, pixel_iso_idx: Int16Array }} arg3_country_index
 *
 * @returns {{ calibrated: Float32Array, total_pop: number }}
 */
function calibrateGridToCountryTargets (arg0_base_grid, arg1_year, arg2_targets_cfg, arg3_country_index) {
  //Convert from parameters
  let base_grid = arg0_base_grid;
  let year = arg1_year;
  let targets_cfg = arg2_targets_cfg;
  let country_index = arg3_country_index;

  //Declare local instance variables.
  let countries = targets_cfg.countries || {};
  let iso_list = country_index.iso_list;
  let n_iso = iso_list.length;
  let cur_sums = new Float64Array(n_iso);
  let pixel_iso_idx = country_index.pixel_iso_idx;
  let scalars = new Float64Array(n_iso);
  let unmapped_base_sum = 0;
  let mapped_target_sum = 0;

  //Function body
  for (let i = 0; i < TOTAL_PIXELS; i++) {
    let v = base_grid[i];
    if (v <= 0) continue;

    let ci = pixel_iso_idx[i];
    if (ci >= 0) cur_sums[ci] += v;
    else unmapped_base_sum += v;
  }

  for (let i = 0; i < n_iso; i++) {
    let iso = iso_list[i];
    let target = countries[iso] && countries[iso].years ? countries[iso].years[String(year)] : undefined;
    if (Number.isFinite(target) && cur_sums[i] > 0) {
      scalars[i] = target/cur_sums[i];
      mapped_target_sum += target;
    } else {
      scalars[i] = 1.0;
      mapped_target_sum += cur_sums[i];
    }
  }

  let world_target = (targets_cfg.world_targets && Number.isFinite(targets_cfg.world_targets[String(year)])) ?
    targets_cfg.world_targets[String(year)] : mapped_target_sum + unmapped_base_sum;
  let unmapped_target = Math.max(0, world_target - mapped_target_sum);
  let world_fallback_scalar = (unmapped_base_sum > 0) ? (unmapped_target/unmapped_base_sum) : 1.0;
  if (!Number.isFinite(world_fallback_scalar) || world_fallback_scalar < 0) world_fallback_scalar = 1.0;

  let calibrated = new Float32Array(TOTAL_PIXELS);
  let total_pop = 0;

  for (let i = 0; i < TOTAL_PIXELS; i++) {
    let v = base_grid[i];
    if (v <= 0) continue;

    let ci = pixel_iso_idx[i];
    let out_v = (ci >= 0) ? v*scalars[ci] : v*world_fallback_scalar;
    calibrated[i] = out_v;
    total_pop += out_v;
  }

  //Return statement
  return { calibrated: calibrated, total_pop: total_pop };
}

/**
 * Cleans the 9 known corrupt GHSL float signatures and the `x=0, y=1283..1546` vertical seam strip in-place.
 * @alias adjust_modern_substrata.cleanCorruptGhslPixels
 *
 * @param {Float32Array} arg0_grid
 *
 * @returns {Float32Array}
 */
function cleanCorruptGhslPixels (arg0_grid) {
  //Convert from parameters
  let grid = arg0_grid;

  //Declare local instance variables.
  let corrupt_floats = [];
  let corrupt_raw_bytes = [
    [57, 13, 4, 233],
    [58, 165, 73, 10],
    [58, 7, 249, 128],
    [59, 15, 12, 72],
    [59, 83, 37, 167],
    [59, 6, 253, 177],
    [58, 19, 101, 94],
    [58, 26, 67, 72],
    [58, 166, 243, 123]
  ];

  //Function body
  for (let i = 0; i < corrupt_raw_bytes.length; i++) {
    let ab = new ArrayBuffer(4);
    let dv = new DataView(ab);

    for (let j = 0; j < 4; j++) dv.setUint8(j, corrupt_raw_bytes[i][j]);
    corrupt_floats.push(dv.getFloat32(0, true));
    corrupt_floats.push(dv.getFloat32(0, false));
  }
  for (let y = 1283; y < 1283 + 264; y++)
    grid[y*WIDTH_5M] = 0;
  for (let p = 0; p < grid.length; p++) {
    let v = grid[p];
    if (v > 0 && corrupt_floats.includes(v)) grid[p] = 0;
  }

  //Return statement
  return grid;
}

/**
 * Calibrates a post-2020 GHS-POP grid (`2021..2026`) by replacing GHS-POP's pre-COVID country growth
 * projection with empirical UN WPP 2024 country growth ratios relative to `2020`, avoiding baseline
 * boundary-quantisation cliffs at `2020 -> 2021` whilst matching real-life post-2020 country dynamics.
 * @alias adjust_modern_substrata.calibrateGhslDeltaToCountryTargets
 *
 * @param {Float32Array} arg0_raw_grid_yr
 * @param {Float32Array} arg1_raw_grid_2020
 * @param {number} arg2_year
 * @param {Object} arg3_targets_cfg
 * @param {{ iso_list: Array<string>, pixel_iso_idx: Int16Array }} arg4_country_index
 *
 * @returns {{ calibrated: Float32Array, total_pop: number }}
 */
function calibrateGhslDeltaToCountryTargets (arg0_raw_grid_yr, arg1_raw_grid_2020, arg2_year, arg3_targets_cfg, arg4_country_index) {
  //Convert from parameters
  let raw_yr = arg0_raw_grid_yr;
  let raw_20 = arg1_raw_grid_2020;
  let year = arg2_year;
  let targets_cfg = arg3_targets_cfg;
  let country_index = arg4_country_index;

  //Declare local instance variables.
  let countries = targets_cfg.countries || {};
  let iso_list = country_index.iso_list;
  let n_iso = iso_list.length;
  let pixel_iso_idx = country_index.pixel_iso_idx;
  let scalars = new Float64Array(n_iso);
  let sum_20 = new Float64Array(n_iso);
  let sum_yr = new Float64Array(n_iso);
  let tot_20 = 0;
  let tot_yr = 0;

  //Function body
  for (let i = 0; i < TOTAL_PIXELS; i++) {
    let v20 = raw_20[i];
    let vyr = raw_yr[i];
    let ci = pixel_iso_idx[i];

    if (v20 > 0) {
      tot_20 += v20;
      if (ci >= 0) sum_20[ci] += v20;
    }
    if (vyr > 0) {
      tot_yr += vyr;
      if (ci >= 0) sum_yr[ci] += vyr;
    }
  }

  let wpp_w20 = (targets_cfg.world_targets && Number.isFinite(targets_cfg.world_targets["2020"])) ?
    targets_cfg.world_targets["2020"] : tot_20;
  let wpp_wyr = (targets_cfg.world_targets && Number.isFinite(targets_cfg.world_targets[String(year)])) ?
    targets_cfg.world_targets[String(year)] : tot_yr;
  let base_global_scale = (tot_20 > 0 && wpp_w20 > 0) ? (wpp_w20/tot_20) : 1.0;
  let world_delta = (wpp_w20 > 0 && wpp_wyr > 0) ? (wpp_wyr/wpp_w20) : 1.0;
  let raw_world_delta = (tot_20 > 0 && tot_yr > 0) ? (tot_yr/tot_20) : 1.0;
  let unmapped_scalar = base_global_scale*(world_delta/Math.max(1e-6, raw_world_delta));

  for (let i = 0; i < n_iso; i++) {
    let iso = iso_list[i];
    let yrs_obj = countries[iso] && countries[iso].years ? countries[iso].years : null;
    let t20 = yrs_obj ? yrs_obj["2020"] : undefined;
    let tyr = yrs_obj ? yrs_obj[String(year)] : undefined;

    if (Number.isFinite(t20) && t20 > 0 && Number.isFinite(tyr) && tyr > 0 && sum_20[i] > 0 && sum_yr[i] > 0) {
      let wpp_ratio = tyr/t20;
      let raw_ratio = sum_yr[i]/sum_20[i];

      scalars[i] = base_global_scale*(wpp_ratio/Math.max(1e-6, raw_ratio));
    } else {
      scalars[i] = unmapped_scalar;
    }
  }

  let calibrated = new Float32Array(TOTAL_PIXELS);
  let pre_total = 0;

  for (let i = 0; i < TOTAL_PIXELS; i++) {
    let v = raw_yr[i];

    if (v <= 0) continue;
    let ci = pixel_iso_idx[i];
    let out_v = (ci >= 0) ? v*scalars[ci] : v*unmapped_scalar;

    calibrated[i] = out_v;
    pre_total += out_v;
  }

  //Gentle global closure onto UN WPP world total (~0.1% adjustment)
  let total_pop = pre_total;
  if (pre_total > 0 && Number.isFinite(wpp_wyr) && wpp_wyr > 0) {
    let closure = wpp_wyr/pre_total;
    total_pop = 0;
    for (let i = 0; i < TOTAL_PIXELS; i++) {
      if (calibrated[i] > 0) {
        calibrated[i] *= closure;
        total_pop += calibrated[i];
      }
    }
  }

  //Return statement
  return { calibrated: calibrated, total_pop: total_pop };
}

/**
 * Generates/calibrates modern GHSL & Substrata population rasters (`2020-2026`):
 * - `2020`: verbatim empirical GHS-POP (`raw/2.rasters/GHS_POP_2020.png`) cleaned & globally closed to `world_targets[2020]`
 * - `2021-2026`: empirical GHS-POP (`raw/2.rasters/GHS_POP_<min(yr,2025)>.png`) delta-adjusted per country to
 *   UN WPP 2024 real-life totals (`config/country_targets_2020_2026.json5`) to correct GHS-POP's pre-COVID 2025 projection.
 * @alias adjust_modern_substrata.adjustModernSubstrata
 *
 * @param {Object} [arg0_options]
 *  @param {boolean} [arg0_options.overwrite=true]
 *  @param {Array<number>} [arg0_options.years]
 *  @param {string} [arg0_options.ghsl_out_dir]
 *  @param {string} [arg0_options.ghsl_raw_dir]
 *  @param {string} [arg0_options.substrata_r4_dir]
 *  @param {string} [arg0_options.substrata_r5_dir]
 *  @param {string} [arg0_options.targets_path]
 *  @param {string} [arg0_options.geocodes_png]
 *  @param {boolean} [arg0_options.write_substrata=false]
 *
 * @returns {{ written: Array<Object>, skipped: Array<number> }}
 */
function adjustModernSubstrata (arg0_options) {
  //Convert from parameters
  let options = (arg0_options) ? arg0_options : {};

  //Initialise options
  let root_dir = path.resolve(__dirname, "../../..");
  let overwrite = (options.overwrite !== undefined) ? Boolean(options.overwrite) : true;
  let years = Array.isArray(options.years) ?
    options.years.map(Number).filter((y) => y >= 2020 && y <= 2026).sort((a, b) => a - b) :
    DEFAULT_YEARS;
  let ghsl_out_dir = (options.ghsl_out_dir) ? options.ghsl_out_dir : path.join(__dirname, "cleaned_rasters");
  let ghsl_raw_dir = (options.ghsl_raw_dir) ? options.ghsl_raw_dir :
    path.join(root_dir, "histmap/1.data_raw/population_GHSL/population_rasters/2.rasters");
  let substrata_r4_dir = (options.substrata_r4_dir) ? options.substrata_r4_dir :
    path.join(root_dir, "histmap/3.data_transform/population_Substrata.outlier_removal/rasters_4.interpolated_to_GHSL");
  let substrata_r5_dir = (options.substrata_r5_dir) ? options.substrata_r5_dir :
    path.join(root_dir, "histmap/3.data_transform/population_Substrata.outlier_removal/rasters_5.geopng_int32");
  let targets_path = (options.targets_path) ? options.targets_path :
    path.join(__dirname, "config/country_targets_2020_2026.json5");
  let geocodes_png = (options.geocodes_png) ? options.geocodes_png :
    path.join(root_dir, "histmap/1.data_raw/admin_modern/geocodes.png");
  let write_substrata = Boolean(options.write_substrata);

  //Declare local instance variables.
  let country_index = null;
  let raw_2020 = null;
  let skipped = [];
  let targets_cfg = null;
  let written = [];

  //Function body
  fs.mkdirSync(ghsl_out_dir, { recursive: true });
  targets_cfg = JSON5.parse(fs.readFileSync(targets_path, "utf8"));
  country_index = loadCountryPixelIndex(geocodes_png, targets_cfg);

  let raw_2020_path = path.join(ghsl_raw_dir, "GHS_POP_2020.png");
  if (fs.existsSync(raw_2020_path))
    raw_2020 = cleanCorruptGhslPixels(readFloat32Png(raw_2020_path));

  //Preload raw empirical grids before overwriting when ghsl_raw_dir === ghsl_out_dir
  let preloaded_raw = {};
  if (path.resolve(ghsl_raw_dir) === path.resolve(ghsl_out_dir)) {
    for (let y_pre = 2021; y_pre <= 2025; y_pre++) {
      let p_pre = path.join(ghsl_raw_dir, `GHS_POP_${y_pre}.png`);
      if (fs.existsSync(p_pre)) preloaded_raw[y_pre] = cleanCorruptGhslPixels(readFloat32Png(p_pre));
    }
  }

  for (let i = 0; i < years.length; i++) {
    let yr = years[i];
    let ghs_path = path.join(ghsl_out_dir, `GHS_POP_${yr}.png`);

    if (!overwrite && fs.existsSync(ghs_path) && fs.statSync(ghs_path).size > 67) {
      skipped.push(yr);
      continue;
    }

    let raw_yr_num = Math.min(2025, Math.max(2020, yr));
    let raw_yr_path = path.join(ghsl_raw_dir, `GHS_POP_${raw_yr_num}.png`);
    if ((!preloaded_raw[raw_yr_num] && !fs.existsSync(raw_yr_path)) || !raw_2020) {
      console.warn(`[adjust_modern_substrata] Missing raw GHS-POP raster (${raw_yr_path}) for ${yr}, skipping.`);
      continue;
    }

    let raw_grid = (raw_yr_num === 2020) ?
      raw_2020 :
      (preloaded_raw[raw_yr_num] || cleanCorruptGhslPixels(readFloat32Png(raw_yr_path)));
    let mode = "";
    let out_grid = null;
    let total_pop = 0;

    if (yr <= 2020) {
      //2020: verbatim empirical GHS-POP globally scaled to world target (continuous with 1975-2019 cleaned GHS-POP)
      let raw_sum = 0;
      for (let p = 0; p < TOTAL_PIXELS; p++) if (raw_grid[p] > 0) raw_sum += raw_grid[p];
      let w20 = (targets_cfg.world_targets && Number.isFinite(targets_cfg.world_targets["2020"])) ?
        targets_cfg.world_targets["2020"] : raw_sum;
      let sc20 = (raw_sum > 0 && w20 > 0) ? (w20/raw_sum) : 1.0;

      out_grid = new Float32Array(TOTAL_PIXELS);
      for (let p = 0; p < TOTAL_PIXELS; p++) {
        if (raw_grid[p] > 0) {
          let v = raw_grid[p]*sc20;
          out_grid[p] = v;
          total_pop += v;
        }
      }
      mode = "ghsl_2020_verbatim";
    } else {
      let cal = calibrateGhslDeltaToCountryTargets(raw_grid, raw_2020, yr, targets_cfg, country_index);
      out_grid = cal.calibrated;
      total_pop = cal.total_pop;
      mode = "ghsl_unwpp_delta_adjusted";
    }

    writeFloat32Png(ghs_path, out_grid);
    if (write_substrata) {
      writeFloat32Png(path.join(substrata_r4_dir, `popc_${yr}.png`), out_grid);
      writeInt32Png(path.join(substrata_r5_dir, `popc_${yr}.png`), out_grid);
    }

    written.push({ mode: mode, path: ghs_path, total_pop: Math.round(total_pop), year: yr });
    console.log(`[adjust_modern_substrata] ${yr} (${mode}): total_pop=${Math.round(total_pop).toLocaleString("en-GB")} -> ${path.basename(ghs_path)}`);
  }

  //Return statement
  return { skipped: skipped, written: written };
}

module.exports = {
  adjustModernSubstrata: adjustModernSubstrata,
  calibrateGhslDeltaToCountryTargets: calibrateGhslDeltaToCountryTargets,
  calibrateGridToCountryTargets: calibrateGridToCountryTargets,
  cleanCorruptGhslPixels: cleanCorruptGhslPixels,
  loadCountryPixelIndex: loadCountryPixelIndex,
  readFloat32Png: readFloat32Png,
  sumWorldPopCohorts: sumWorldPopCohorts,
  writeFloat32Png: writeFloat32Png,
  writeInt32Png: writeInt32Png
};

if (require.main === module) {
  let args = process.argv.slice(2);
  let yrs = null;
  let overwrite_flag = !args.includes("--no-overwrite");
  let write_sub = args.includes("--write-substrata");

  for (let i = 0; i < args.length; i++)
    if (args[i] === "--years" && i + 1 < args.length)
      yrs = args[++i].split(",").map(Number).filter(Number.isFinite);

  adjustModernSubstrata({
    overwrite: overwrite_flag,
    write_substrata: write_sub,
    years: yrs || DEFAULT_YEARS
  });
}
