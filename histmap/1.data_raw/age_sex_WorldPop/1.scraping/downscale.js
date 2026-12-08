//Import modules
let child_process = require("node:child_process");
let fs = require("node:fs");
let path = require("node:path");

//Initialise functions
{
  let downscale_worldpop = {
    /**
     * Builds exact `gdalwarp` CLI arguments to aggregate input TIFF pixels to 5 arcminutes.
     * @alias downscale_worldpop.buildGdalwarpArgs
     *
     * @param {string} arg0_input_file
     * @param {string} arg1_output_file
     * @param {Object} [arg2_options]
     *  @param {string} [arg2_options.resolution="0.083333333333333"]
     *
     * @returns {Array<string>}
     */
    buildGdalwarpArgs (arg0_input_file, arg1_output_file, arg2_options) {
      //Convert from parameters
      let input_file = String(arg0_input_file || "");
      let output_file = String(arg1_output_file || "");
      let options = (arg2_options) ? arg2_options : {};

      //Initialise options
      let resolution = String(options.resolution || "0.083333333333333");

      //Return statement
      return [
        "-tr", resolution, resolution,
        "-te", "-180", "-90", "180", "90",
        "-r", "sum",
        "-tap",
        "-multi",
        "-wo", "NUM_THREADS=ALL_CPUS",
        "-co", "COMPRESS=LZW",
        "-co", "PREDICTOR=2",
        input_file,
        output_file
      ];
    },

    /**
     * Resolves the `gdalwarp` executable path from CONDA_PREFIX when present.
     * @alias downscale_worldpop.resolveGdalwarpPath
     *
     * @param {Object} [arg0_env]
     *
     * @returns {string}
     */
    resolveGdalwarpPath (arg0_env) {
      //Convert from parameters
      let env = (arg0_env) ? arg0_env : process.env;

      //Declare local instance variables
      let conda_prefix = (env && env.CONDA_PREFIX) ? String(env.CONDA_PREFIX) : "";

      //Function body
      if (conda_prefix) {
        let possible_path = path.join(conda_prefix, "Library", "bin", "gdalwarp.exe");
        if (fs.existsSync(possible_path)) return possible_path;
      }

      //Return statement
      return "gdalwarp";
    },

    /**
     * Downscales all `.tif` files in `input_folder` to `output_folder` via `gdalwarp`.
     * @alias downscale_worldpop.runBatch
     *
     * @param {Object} [arg0_options]
     *  @param {string} [arg0_options.input_folder="5arcmin"]
     *  @param {string} [arg0_options.output_folder="5arcmin_out"]
     *  @param {string} [arg0_options.resolution="0.083333333333333"]
     *
     * @returns {{ processed: number, failed: number }}
     */
    runBatch (arg0_options) {
      //Convert from parameters
      let options = (arg0_options) ? arg0_options : {};

      //Initialise options
      let input_folder = String(options.input_folder || "5arcmin");
      let output_folder = String(options.output_folder || "5arcmin_out");

      //Declare local instance variables
      let failed = 0;
      let files = [];
      let gdalwarp_path = this.resolveGdalwarpPath(options.env);
      let processed = 0;

      //Guard clauses
      if (!fs.existsSync(input_folder)) {
        console.error(`[downscale_worldpop] Input folder not found: ${input_folder}`);
        return { processed: 0, failed: 0 };
      }

      //Function body
      if (!fs.existsSync(output_folder)) {
        fs.mkdirSync(output_folder, { recursive: true });
      }
      files = fs.readdirSync(input_folder)
        .filter(function (arg0_name) { return arg0_name.toLowerCase().endsWith(".tif"); })
        .sort()
        .map(function (arg0_name) { return path.join(input_folder, arg0_name); });

      console.log(`Using GDAL from: ${gdalwarp_path}`);
      console.log(`Found ${files.length} files to process.`);

      for (let i = 0; i < files.length; i++) {
        let file_name = path.basename(files[i]);
        let out_name = file_name.replace(/\.tif$/i, "_5arc.tif");
        let output_path = path.join(output_folder, out_name);
        let args = this.buildGdalwarpArgs(files[i], output_path, options);

        console.log(`Processing: ${file_name}...`);
        let res = child_process.spawnSync(gdalwarp_path, args, { stdio: "inherit" });
        if (res.status !== 0) {
          failed++;
          console.error(`Error processing ${file_name}: exit code ${res.status}`);
        } else {
          processed++;
        }
      }
      console.log("Batch processing complete.");

      //Return statement
      return { processed: processed, failed: failed };
    }
  };

  if (require.main === module) {
    let summary = downscale_worldpop.runBatch();
    process.exit((summary.failed > 0) ? 1 : 0);
  } else {
    module.exports = { downscale_worldpop: downscale_worldpop };
  }
}
