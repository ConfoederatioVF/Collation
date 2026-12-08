if (!global.GeoPNG) global.GeoPNG = {};
if (!global.GeoPNG.tasks) global.GeoPNG.tasks = {};

//Initialise composite raster tasks
{
  /**
   * Overlays top raster where top > 0 onto base raster.
   * 
   * @param {Object} arg0_task
   *  @param {string} arg0_task.base_file_path - Path to background raster.
   *  @param {string} [arg0_task.dest_path] - Output destination path alias.
   *  @param {string} [arg0_task.output_file_path] - Output destination path.
   *  @param {string} arg0_task.top_file_path - Path to foreground overlay raster.
   * 
   * @returns {Promise<string>}
   */
  GeoPNG.tasks.composite_overlay = async function (arg0_task) {
    //Convert from parameters
    let task = (arg0_task) ? arg0_task : {};

    //Declare local instance variables
    let base_file = task.base_file_path;
    let out_file = task.output_file_path || task.dest_path;
    let top_file = task.top_file_path;
    let out_dir = path.dirname(out_file);

    if (!fs.existsSync(out_dir)) fs.mkdirSync(out_dir, { recursive: true });

    if (!fs.existsSync(top_file)) {
      if (fs.existsSync(base_file)) fs.copyFileSync(base_file, out_file);
      return out_file;
    }
    if (!fs.existsSync(base_file)) {
      fs.copyFileSync(top_file, out_file);
      return out_file;
    }

    let base_raster = await GeoPNG.loadNumberRasterImageAsync(base_file, { format: "float32" });
    let top_raster = await GeoPNG.loadNumberRasterImageAsync(top_file, { format: "float32" });
    let out_data = new Float32Array(base_raster.data.length);

    for (let i = 0; i < out_data.length; i++) {
      let top_val = top_raster.data[i];
      out_data[i] = (top_val > 0 && !isNaN(top_val)) ? top_val : base_raster.data[i];
    }

    await GeoPNG.saveNumberRasterImageAsync({
      data: out_data,
      file_path: out_file,
      format: "float32",
      height: base_raster.height,
      width: base_raster.width
    });

    //Return statement
    return out_file;
  };
}
