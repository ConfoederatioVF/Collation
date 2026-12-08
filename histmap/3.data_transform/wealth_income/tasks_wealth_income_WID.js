if (!global.GeoPNG) global.GeoPNG = {};
if (!global.GeoPNG.tasks) global.GeoPNG.tasks = {};

//Initialise WID wealth/income raster interpolation task (Relocated from UF/)
{
  /**
   * Interpolates WID raster with missing data fallback.
   *
   * @param {Object} arg0_task
   *  @param {string} arg0_task.brushed_target_path - Brushed end-state raster.
   *  @param {string} arg0_task.clamped_source - Clamped historical source raster.
   *  @param {number[]} [arg0_task.interp_domain=[1700, 1800]] - Domain boundary years.
   *  @param {string} arg0_task.output_path - Output file path.
   *  @param {string} arg0_task.source_path - Baseline OLS source raster.
   *  @param {number} arg0_task.year - Target year.
   *
   * @returns {Promise<string>}
   */
  GeoPNG.tasks.interpolate_wid_raster = async function (arg0_task) {
    //Convert from parameters
    let task = (arg0_task) ? arg0_task : {};

    //Declare local instance variables
    let brushed_target_path = task.brushed_target_path;
    let clamped_source = task.clamped_source;
    let generated = false;
    let interp_domain = task.interp_domain || [1700, 1800];
    let interp_gap = interp_domain[1] - interp_domain[0];
    let output_path = task.output_path;
    let source_path = task.source_path;
    let year = task.year;

    let out_dir = path.dirname(output_path);
    if (!fs.existsSync(out_dir)) fs.mkdirSync(out_dir, { recursive: true });

    if (year < interp_domain[0]) {
      if (fs.existsSync(source_path)) {
        fs.copyFileSync(source_path, output_path);
        generated = true;
      }
    } else if (year >= interp_domain[0] && year < interp_domain[1]) {
      if (fs.existsSync(source_path) && fs.existsSync(brushed_target_path)) {
        let fraction = (year - interp_domain[0])/interp_gap;
        GeoPNG.linearInterpolation(source_path, brushed_target_path, output_path, {
          format: "float32",
          fraction: fraction,
          lower_value_threshold: 0,
          threshold_fraction: 0
        });
        generated = true;
      }
    } else {
      if (fs.existsSync(clamped_source)) {
        fs.copyFileSync(clamped_source, output_path);
        generated = true;
      }
    }

    if (generated && fs.existsSync(output_path)) {
      let out_raster = GeoPNG.loadNumberRasterImage(output_path, { format: "float32" });
      let clamped_raster = fs.existsSync(clamped_source) ? GeoPNG.loadNumberRasterImage(clamped_source, { format: "float32" }) : null;
      let ols_raster = fs.existsSync(source_path) ? GeoPNG.loadNumberRasterImage(source_path, { format: "float32" }) : null;
      let modified = false;

      for (let j = 0; j < out_raster.data.length; j++) {
        if (out_raster.data[j] === 0) {
          if (clamped_raster && clamped_raster.data[j] !== 0) {
            out_raster.data[j] = clamped_raster.data[j];
            modified = true;
          } else if (ols_raster && ols_raster.data[j] !== 0) {
            out_raster.data[j] = ols_raster.data[j];
            modified = true;
          }
        }
      }

      if (modified) {
        GeoPNG.saveNumberRasterImage({
          file_path: output_path,
          format: "float32",
          height: out_raster.height,
          width: out_raster.width,
          function: (idx) => out_raster.data[idx]
        });
      }
    }

    //Return statement
    return output_path;
  };
}
