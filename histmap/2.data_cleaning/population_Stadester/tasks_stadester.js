if (!global.GeoPNG) global.GeoPNG = {};
if (!global.GeoPNG.tasks) global.GeoPNG.tasks = {};

//Initialise Stadestér worker raster tasks (Relocated from UF/)
{
  /**
   * Generates Stadestér base raster for specified year.
   *
   * @param {Object} arg0_task
   *  @param {Object} [arg0_task.options={}]
   *  @param {number} arg0_task.year
   *
   * @returns {Promise<any>}
   */
  GeoPNG.tasks.stadester_base_raster = async function (arg0_task) {
    //Convert from parameters
    let task = (arg0_task) ? arg0_task : {};

    //Return statement
    return await population_Stadester_rasters.generateStadesterBaseRaster(task.year, task.options || {});
  };


  /**
   * Generates Stadestér total population raster for specified year.
   *
   * @param {Object} arg0_task
   *  @param {Object} [arg0_task.options={}]
   *  @param {number} arg0_task.year
   *
   * @returns {Promise<any>}
   */
  GeoPNG.tasks.stadester_population_raster = async function (arg0_task) {
    //Convert from parameters
    let task = (arg0_task) ? arg0_task : {};

    //Return statement
    return await population_Stadester_rasters.generateStadesterPopulationRaster(task.year, task.options || {});
  };


  /**
   * Generates Stadestér rural population raster for specified year.
   *
   * @param {Object} arg0_task
   *  @param {Object} [arg0_task.options={}]
   *  @param {number} arg0_task.year
   *
   * @returns {Promise<any>}
   */
  GeoPNG.tasks.stadester_rural_raster = async function (arg0_task) {
    //Convert from parameters
    let task = (arg0_task) ? arg0_task : {};

    //Return statement
    return await population_Stadester_rasters.generateStadesterRuralRaster(task.year, task.options || {});
  };


  /**
   * Generates Stadestér urban population raster for specified year.
   *
   * @param {Object} arg0_task
   *  @param {Object} [arg0_task.options={}]
   *  @param {number} arg0_task.year
   *
   * @returns {Promise<any>}
   */
  GeoPNG.tasks.stadester_urban_raster = async function (arg0_task) {
    //Convert from parameters
    let task = (arg0_task) ? arg0_task : {};

    //Return statement
    return await population_Stadester_rasters.generateStadesterUrbanRaster(task.year, task.options || {});
  };
}
