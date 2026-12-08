//Import libraries
let fs = require("fs");
let path = require("path");
let { PNG } = require("pngjs");

let DEFAULT_HYDE_POPULATION_SPECS = [
  { file: "population.nc", prefix: "popc_", var_name: "population" },
  { file: "population_density.nc", prefix: "popd_", var_name: "population_density" },
  { file: "rural_population.nc", prefix: "rurc_", var_name: "rural_population" },
  { file: "urban_population.nc", prefix: "urbc_", var_name: "urban_population" }
];

/**
 * Formats an integer year into the canonical HYDE suffix (`10000BC`, `0AD`, `2025AD`).
 * @alias extract_hyde35.formatHydeYearSuffix
 *
 * @param {number} arg0_year
 *
 * @returns {string}
 */
function formatHydeYearSuffix (arg0_year) {
  //Convert from parameters
  let year = Math.round(Number(arg0_year));

  //Return statement
  return (year < 0) ? `${Math.abs(year)}BC` : `${year}AD`;
}

/**
 * Encodes a Float32Array into a 4-channel big-endian RGBA Float32 PNG file.
 * @alias extract_hyde35.writeFloat32Png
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
  let width = (arg2_width !== undefined) ? arg2_width : 4320;
  let height = (arg3_height !== undefined) ? arg3_height : 2160;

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
  let buffer = PNG.sync.write(png, { colorType: 6, inputColorType: 6 });
  fs.writeFileSync(file_path, buffer);
}

/**
 * Extracts all population NetCDF-4 variables from `1.data_raw/landuse_HYDE3.5` into 5-arcmin float32 PNGs.
 * Land-use layers are omitted intentionally because Hollinger provides all 14 land-use indicators.
 * @alias extract_hyde35.extractAllHyde
 *
 * @param {string} [arg0_input_dir]
 * @param {string} [arg1_output_dir]
 * @param {Object} [arg2_options]
 *  @param {boolean} [arg2_options.overwrite=true]
 *  @param {Array<number>} [arg2_options.years]
 *  @param {Array<Object>} [arg2_options.specs]
 *
 * @returns {Promise<{ extracted: number, skipped: number, variables: Array<string> }>}
 */
async function extractAllHyde (arg0_input_dir, arg1_output_dir, arg2_options) {
  //Convert from parameters
  let input_dir = (arg0_input_dir) ? arg0_input_dir : __dirname;
  let output_dir = (arg1_output_dir) ? arg1_output_dir : path.resolve(__dirname, "../../2.data_cleaning/landuse_HYDE/rasters");
  let options = (arg2_options) ? arg2_options : {};

  //Initialise options
  let overwrite = (options.overwrite !== undefined) ? Boolean(options.overwrite) : true;
  if (options.skip_existing === true) overwrite = false;
  let target_years_set = Array.isArray(options.years) ? new Set(options.years.map(Number)) : null;
  let specs = Array.isArray(options.specs) ? options.specs : DEFAULT_HYDE_POPULATION_SPECS;

  //Declare local instance variables.
  let extracted = 0;
  let h5 = await import("h5wasm/node");
  let processed_vars = [];
  let skipped = 0;

  await h5.ready;
  fs.mkdirSync(output_dir, { recursive: true });

  //Function body
  for (let i = 0; i < specs.length; i++) {
    let spec = specs[i];
    let nc_path = path.join(input_dir, spec.file);

    if (!fs.existsSync(nc_path)) {
      console.warn(`[extract_hyde35] Missing NetCDF file, skipping: ${nc_path}`);
      continue;
    }

    let h5_file = new h5.File(nc_path, "r");
    try {
      let time_vals = Array.from(h5_file.get("time").value);
      let ds = h5_file.get(spec.var_name);
      let height = ds.shape[1] || 2160;
      let width = ds.shape[2] || 4320;
      let raw_fill = ds.attrs && ds.attrs._FillValue && ds.attrs._FillValue.value ? Number(ds.attrs._FillValue.value[0]) : -9999;

      for (let x = 0; x < time_vals.length; x++) {
        let yr = Math.round(1 + Number(time_vals[x])/365);
        if (target_years_set && !target_years_set.has(yr)) continue;

        let out_name = `${spec.prefix}${formatHydeYearSuffix(yr)}.png`;
        let out_path = path.join(output_dir, out_name);

        if (!overwrite && fs.existsSync(out_path) && fs.statSync(out_path).size > 67) {
          skipped++;
          continue;
        }

        let slice = ds.slice([[x, x + 1], [0, height], [0, width]]);
        let clean = new Float32Array(width*height);

        for (let y = 0; y < clean.length; y++) {
          let v = slice[y];
          clean[y] = (Number.isFinite(v) && v !== raw_fill && v >= 0) ? v : 0;
        }

        writeFloat32Png(out_path, clean, width, height);
        extracted++;
      }

      processed_vars.push(spec.var_name);
    } finally {
      h5_file.close();
    }
  }

  //Return statement
  return { extracted: extracted, skipped: skipped, variables: processed_vars };
}

module.exports = {
  DEFAULT_HYDE_POPULATION_SPECS: DEFAULT_HYDE_POPULATION_SPECS,
  extractAllHyde: extractAllHyde,
  formatHydeYearSuffix: formatHydeYearSuffix,
  writeFloat32Png: writeFloat32Png
};

if (require.main === module) {
  let cli_input = process.argv[2] || __dirname;
  let cli_output = process.argv[3] || path.resolve(__dirname, "../../2.data_cleaning/landuse_HYDE/rasters");
  let overwrite_flag = !process.argv.includes("--no-overwrite");

  extractAllHyde(cli_input, cli_output, { overwrite: overwrite_flag }).then((arg0_summary) => {
    console.log(`[extract_hyde35] Complete:`, arg0_summary);
  }).catch((arg0_err) => {
    console.error(`[extract_hyde35] Failed:`, arg0_err);
    process.exit(1);
  });
}
