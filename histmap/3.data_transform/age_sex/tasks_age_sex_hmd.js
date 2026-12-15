if (!global.GeoPNG) global.GeoPNG = {};
if (!global.GeoPNG.tasks) global.GeoPNG.tasks = {};

//Initialise HMD empirical cohort compositing worker task
{
  /**
   * Composite age-sex cohorts with empirical actuals (e.g. HMD pre-1950).
   *
   * @param {Object} arg0_task
   *  @param {string} arg0_task.clamped_folder - Source folder for clamped cohort rasters.
   *  @param {string[]} arg0_task.cohorts - List of cohort keys.
   *  @param {string} [arg0_task.hmd_folder] - Folder containing HMD empirical rasters.
   *  @param {string} arg0_task.output_folder - Destination folder for composite rasters.
   *  @param {string} [arg0_task.popc_path] - Path to reference population raster.
   *  @param {number} arg0_task.year - Target year.
   *
   * @returns {Promise<boolean|null>}
   */
  GeoPNG.tasks.composite_cohorts_hmd = async function (arg0_task) {
    //Convert from parameters
    let task = (arg0_task) ? arg0_task : {};

    //Declare local instance variables
    let clamped_folder = task.clamped_folder;
    let cohorts = task.cohorts || [];
    let hmd_folder = task.hmd_folder || (global.h2 ? path.join(global.h2, "age_sex_HMD/2.clamped_to_stadester/") : null);
    let output_folder = task.output_folder;
    let popc_path = task.popc_path;
    let year = task.year;

    if (!fs.existsSync(output_folder)) fs.mkdirSync(output_folder, { recursive: true });

    let num_cohorts = cohorts.length;
    let clamped_rasters = {};
    for (let c = 0; c < num_cohorts; c++) {
      let p = path.join(clamped_folder, `global_${cohorts[c]}_${year}.png`);
      if (!fs.existsSync(p)) return null;
      clamped_rasters[cohorts[c]] = await GeoPNG.loadNumberRasterImageAsync(p, { float32_output: true, format: "float32" });
    }

    let width = clamped_rasters[cohorts[0]].width;
    let height = clamped_rasters[cohorts[0]].height;
    let total_pixels = width*height;

    let has_hmd = false;
    let hmd_rasters = {};
    let hmd_total = null;
    if (year < 1950 && hmd_folder && fs.existsSync(hmd_folder)) {
      let test_path = path.join(hmd_folder, `global_${cohorts[0]}_${year}.png`);
      if (fs.existsSync(test_path)) {
        has_hmd = true;
        hmd_total = new Float32Array(total_pixels);
        for (let c = 0; c < num_cohorts; c++) {
          let hmd_path = path.join(hmd_folder, `global_${cohorts[c]}_${year}.png`);
          if (fs.existsSync(hmd_path)) {
            let r = await GeoPNG.loadNumberRasterImageAsync(hmd_path, { float32_output: true, format: "float32" });
            hmd_rasters[cohorts[c]] = r;
            for (let i = 0; i < total_pixels; i++) {
              let val = r.data[i];
              if (val > 0) hmd_total[i] += val;
            }
          }
        }
      }
    }

    let popc_raster = (popc_path && fs.existsSync(popc_path)) ?
      await GeoPNG.loadNumberRasterImageAsync(popc_path, { float32_output: true, format: "float32" }) : null;

    let out_buffers = new Array(num_cohorts);
    for (let c = 0; c < num_cohorts; c++)
      out_buffers[c] = new Float32Array(total_pixels);

    for (let i = 0; i < total_pixels; i++) {
      if (has_hmd && hmd_total[i] > 0) {
        let stade_pop = popc_raster ? popc_raster.data[i] : hmd_total[i];
        let hmd_scale = (stade_pop > 0 && hmd_total[i] > 0) ? (stade_pop/hmd_total[i]) : 1.0;
        for (let c = 0; c < num_cohorts; c++) {
          let val = (hmd_rasters[cohorts[c]]) ? hmd_rasters[cohorts[c]].data[i] : 0;
          out_buffers[c][i] = val*hmd_scale;
        }
      } else {
        for (let c = 0; c < num_cohorts; c++)
          out_buffers[c][i] = clamped_rasters[cohorts[c]].data[i];
      }
    }

    clamped_rasters = null;
    hmd_rasters = null;
    hmd_total = null;
    popc_raster = null;

    for (let c = 0; c < num_cohorts; c++) {
      let out_path = path.join(output_folder, `${cohorts[c]}_${year}.png`);
      await GeoPNG.saveNumberRasterImageAsync({
        data: out_buffers[c],
        file_path: out_path,
        format: "float32",
        height: height,
        return_data: false,
        width: width
      });
      out_buffers[c] = null;
    }

    //Return statement
    return true;
  };

  /**
   * Composites empirical 1950+ (UNWPP/WorldPop) age-sex cohorts and enforces exact pixel-level
   * population conservation against the Velkscala anchor raster, filling unmapped cells (e.g. Svalbard)
   * from modeled clamped multinomial cohorts or global baseline proportions.
   *
   * @param {Object} arg0_task
   *  @param {string} arg0_task.clamped_folder - Fallback modeled clamped cohort folder.
   *  @param {string[]} arg0_task.cohorts - Ordered 36 cohort keys.
   *  @param {string} arg0_task.output_folder - Destination composite cohort folder.
   *  @param {string} arg0_task.popc_path - Velkscala total population anchor raster.
   *  @param {Object<string, string>} arg0_task.primary_paths - Map of cohort -> empirical UNWPP/WorldPop path.
   *  @param {number} arg0_task.year - Target year.
   *
   * @returns {Promise<boolean|null>}
   */
  GeoPNG.tasks.composite_cohorts_empirical = async function (arg0_task) {
    //Convert from parameters
    let task = (arg0_task) ? arg0_task : {};

    //Declare local instance variables
    let clamped_folder = task.clamped_folder;
    let cohorts = task.cohorts || [];
    let num_cohorts = cohorts.length;
    let output_folder = task.output_folder;
    let popc_path = task.popc_path;
    let primary_paths = task.primary_paths || {};
    let year = task.year;

    //Guard clauses
    if (num_cohorts === 0 || !popc_path || !fs.existsSync(popc_path)) return null;
    if (!fs.existsSync(output_folder)) fs.mkdirSync(output_folder, { recursive: true });

    let popc_raster = await GeoPNG.loadNumberRasterImageAsync(popc_path, { float32_output: true, format: "float32" });
    let height = popc_raster.height;
    let width = popc_raster.width;
    let total_pixels = width*height;

    let clamped_rasters = {};
    let primary_rasters = {};
    let global_totals = new Float64Array(num_cohorts);
    let global_sum = 0;

    for (let c = 0; c < num_cohorts; c++) {
      let ck = cohorts[c];
      let p_path = primary_paths[ck];
      let c_path = clamped_folder ? path.join(clamped_folder, `global_${ck}_${year}.png`) : null;

      if (p_path && fs.existsSync(p_path))
        primary_rasters[ck] = (await GeoPNG.loadNumberRasterImageAsync(p_path, { float32_output: true, format: "float32" })).data;
      if (c_path && fs.existsSync(c_path))
        clamped_rasters[ck] = (await GeoPNG.loadNumberRasterImageAsync(c_path, { float32_output: true, format: "float32" })).data;

      let ref_arr = primary_rasters[ck] || clamped_rasters[ck];
      if (ref_arr) {
        let c_acc = 0;
        for (let i = 0; i < total_pixels; i++) {
          let v = ref_arr[i];
          if (v > 0 && Number.isFinite(v)) c_acc += v;
        }
        global_totals[c] = c_acc;
        global_sum += c_acc;
      }
    }

    let global_shares = new Float64Array(num_cohorts);
    for (let c = 0; c < num_cohorts; c++)
      global_shares[c] = (global_sum > 0) ? (global_totals[c]/global_sum) : (1/num_cohorts);

    let out_buffers = new Array(num_cohorts);
    for (let c = 0; c < num_cohorts; c++)
      out_buffers[c] = new Float32Array(total_pixels);

    for (let i = 0; i < total_pixels; i++) {
      let anchor_pop = popc_raster.data[i];
      if (!(anchor_pop > 0) || !Number.isFinite(anchor_pop)) continue;

      let p_sum = 0;
      for (let c = 0; c < num_cohorts; c++) {
        let p_arr = primary_rasters[cohorts[c]];
        let v = (p_arr) ? p_arr[i] : 0;
        if (v > 0 && Number.isFinite(v)) p_sum += v;
      }

      if (p_sum > 0) {
        let scale = anchor_pop/p_sum;
        for (let c = 0; c < num_cohorts; c++) {
          let p_arr = primary_rasters[cohorts[c]];
          let v = (p_arr) ? p_arr[i] : 0;
          out_buffers[c][i] = (v > 0 && Number.isFinite(v)) ? (v*scale) : 0;
        }
        continue;
      }

      let c_sum = 0;
      for (let c = 0; c < num_cohorts; c++) {
        let c_arr = clamped_rasters[cohorts[c]];
        let v = (c_arr) ? c_arr[i] : 0;
        if (v > 0 && Number.isFinite(v)) c_sum += v;
      }

      if (c_sum > 0) {
        let scale = anchor_pop/c_sum;
        for (let c = 0; c < num_cohorts; c++) {
          let c_arr = clamped_rasters[cohorts[c]];
          let v = (c_arr) ? c_arr[i] : 0;
          out_buffers[c][i] = (v > 0 && Number.isFinite(v)) ? (v*scale) : 0;
        }
        continue;
      }

      for (let c = 0; c < num_cohorts; c++)
        out_buffers[c][i] = anchor_pop*global_shares[c];
    }

    clamped_rasters = null;
    primary_rasters = null;
    popc_raster = null;

    for (let c = 0; c < num_cohorts; c++) {
      let out_path = path.join(output_folder, `${cohorts[c]}_${year}.png`);
      await GeoPNG.saveNumberRasterImageAsync({
        data: out_buffers[c],
        file_path: out_path,
        format: "float32",
        height: height,
        return_data: false,
        width: width
      });
      out_buffers[c] = null;
    }

    //Return statement
    return true;
  };
}
