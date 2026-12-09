//Initialise functions
{
  if (!global.population_Global) global.population_Global = {};
  if (!global.JSON5) try { global.JSON5 = require("json5"); } catch (e) {}
  if (!global.cubic_spline) try { global.cubic_spline = require("cubic-spline"); } catch (e) {}
  
  global.population_Global = class {
    static input_global_population_json = `${h1}/population_Global/global_population_estimates.json5`;
    
    /**
     * Aggregates scholarly historical population estimates via weighted geometric mean
     * and interpolates across target HYDE years in base units.
     * @alias population_Global.A_getWorldPopulationObject
     * 
     * @param {Object} [arg0_options]
     *  @param {Array<number>} [arg0_options.years] - Target years to interpolate over. Defaults to landuse_HYDE.hyde_years.
     * 
     * @returns {Object} { [year]: population_in_persons }
     */
    static A_getWorldPopulationObject (arg0_options) {
      //Convert from parameters
      let options = (arg0_options) ? arg0_options : {};
      
      //Declare local instance variables
      let nwm_years = (global.config?.defines?.NWM?.years) ?
        config.defines.NWM.years.slice().sort((a, b) => a - b) : landuse_HYDE.hyde_years;
      let hyde_years = (options.years) ?
        options.years : nwm_years;
      let anchor_obj = {};
      let return_obj = {};
      let world_pop_obj = JSON5.parse(fs.readFileSync(this.input_global_population_json, "utf8"));
      
      //Iterate over all_estimates and geomean them in return_obj
      Object.iterate(world_pop_obj, (local_key, local_value) => {
        Object.iterate(local_value, (local_subkey, local_subvalue) => {
          let year_key = (local_subkey === "1") ? "0" : local_subkey;
          if (!return_obj[year_key]) return_obj[year_key] = [];
          return_obj[year_key].push(local_subvalue);
        });
      });
      
      //Iterate over all years in return_obj and set them to their weighted geometric mean
      Object.iterate(return_obj, (local_key, local_value) => {
        let gmean = Math.weightedGeometricMean(local_value);
        return_obj[local_key] = gmean;
        anchor_obj[parseInt(local_key)] = gmean;
      });
      
      let anchor_years = Object.keys(anchor_obj).map(Number).filter(Number.isFinite).sort((a, b) => a - b);
      let min_anchor = anchor_years[0];
      let max_anchor = anchor_years[anchor_years.length - 1];
      let prev_anchor = anchor_years[Math.max(0, anchor_years.length - 6)];
      let dt_anchor = Math.max(1, max_anchor - prev_anchor);
      let trailing_cagr = (anchor_obj[prev_anchor] > 0 && anchor_obj[max_anchor] > 0) ?
        Math.pow(anchor_obj[max_anchor]/anchor_obj[prev_anchor], 1/dt_anchor) - 1 : 0;
      trailing_cagr = Math.min(0.05, Math.max(-0.05, trailing_cagr));
      
      return_obj = Object.cubicSplineInterpolation(return_obj, { years: hyde_years });
      
      //Clamp before earliest empirical anchor; fail loudly if any year exceeds max_anchor rather than extrapolating
      for (let i = 0; i < hyde_years.length; i++) {
        let yr = hyde_years[i];
        if (return_obj[yr] === undefined || !Number.isFinite(return_obj[yr])) {
          if (yr > max_anchor) {
            console.error(`population_Global: missing empirical global population estimate for ${yr} (max_anchor=${max_anchor}).`);
          } else if (yr < min_anchor) {
            return_obj[yr] = anchor_obj[min_anchor];
          }
        }
      }
      
      return_obj = Object.multiply(return_obj, 1000000); //Figures are given in millions, so multiply them by a million
      return_obj = Object.operate(return_obj, `Math.round(n)`);
      
      //Return statement
      return Object.sortKeys(return_obj, { type: "ascending" });
    }
  };
}
