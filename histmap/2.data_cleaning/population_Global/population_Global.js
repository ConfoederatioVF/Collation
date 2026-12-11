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
      let anchor_obj = {};
      let hyde_years = (options.years) ?
        options.years : ((global.config?.defines?.NWM?.years) ?
          config.defines.NWM.years.slice().sort((a, b) => a - b) :
          ((global.landuse_HYDE && landuse_HYDE.hyde_years) ? landuse_HYDE.hyde_years : []));
      let return_obj = {};
      let source_year_obj = {};
      let world_pop_obj = JSON5.parse(fs.readFileSync(this.input_global_population_json, "utf8"));

      //Collect per-year and per-source raw estimates so overlapping modern sources can be harmonised continuously
      Object.iterate(world_pop_obj, (local_key, local_value) => {
        Object.iterate(local_value, (local_subkey, local_subvalue) => {
          let local_num = Number(local_subvalue);
          let year_key = (local_subkey === "1") ? "0" : local_subkey;

          if (!Number.isFinite(local_num) || local_num <= 0) return;
          if (!return_obj[year_key]) return_obj[year_key] = [];
          if (!source_year_obj[year_key]) source_year_obj[year_key] = {};
          return_obj[year_key].push(local_num);
          source_year_obj[year_key][local_key] = local_num;
        });
      });

      //Iterate over all years in return_obj and set them to their raw weighted geometric mean
      Object.iterate(return_obj, (local_key, local_value) => {
        let gmean = Math.weightedGeometricMean(local_value);
        return_obj[local_key] = gmean;
        anchor_obj[parseInt(local_key)] = gmean;
      });

      //Chained growth-rate harmonisation across 1950..2026 anchored to un_wpp_2024_medium
      let raw_anchor_years = Object.keys(anchor_obj).map(Number).filter(Number.isFinite).sort((a, b) => a - b);
      let max_raw_year = (raw_anchor_years.length > 0) ? raw_anchor_years[raw_anchor_years.length - 1] : 2026;

      if (max_raw_year >= 1955 && source_year_obj[2020]?.un_wpp_2024_medium) {
        let chain_log = {};
        let log_growth = {};
        let min_chain_year = 1950;
        let taper_end_year = 2017;

        for (let i = min_chain_year + 1; i <= max_raw_year; i++) {
          let cur_map = source_year_obj[i] || {};
          let prev_map = source_year_obj[i - 1] || {};
          let ratio_array = [];

          for (let src_key in cur_map) {
            if (prev_map[src_key] > 0 && cur_map[src_key] > 0) {
              let weight = (src_key === "un_wpp_2024_medium") ? 8 : 1;
              ratio_array.push({ r: Math.log(cur_map[src_key]/prev_map[src_key]), w: weight });
            }
          }
          if (ratio_array.length > 0) {
            let acc_w = 0;
            let total_w = 0;

            ratio_array.sort((a, b) => a.r - b.r);
            for (let x = 0; x < ratio_array.length; x++) total_w += ratio_array[x].w;
            log_growth[i] = ratio_array[0].r;
            for (let x = 0; x < ratio_array.length; x++) {
              acc_w += ratio_array[x].w;
              if (acc_w >= total_w*0.5) {
                log_growth[i] = ratio_array[x].r;
                break;
              }
            }
          } else {
            log_growth[i] = null;
          }
        }
        for (let i = min_chain_year + 1; i <= max_raw_year; i++) {
          if (log_growth[i] === null) {
            let next_y = null;
            let prev_y = null;

            for (let x = i - 1; x > min_chain_year; x--) {
              if (log_growth[x] !== null) {
                prev_y = x;
                break;
              }
            }
            for (let x = i + 1; x <= max_raw_year; x++) {
              if (log_growth[x] !== null) {
                next_y = x;
                break;
              }
            }
            if (prev_y !== null && next_y !== null) {
              log_growth[i] = 0.5*(log_growth[prev_y] + log_growth[next_y]);
            } else {
              log_growth[i] = (prev_y !== null) ? log_growth[prev_y] : (next_y !== null ? log_growth[next_y] : 0);
            }
          }
        }
        chain_log[max_raw_year] = Math.log(
          source_year_obj[max_raw_year]?.un_wpp_2024_medium || anchor_obj[max_raw_year]
        );
        for (let i = max_raw_year - 1; i >= min_chain_year; i--) {
          chain_log[i] = (source_year_obj[i]?.un_wpp_2024_medium) ?
            Math.log(source_year_obj[i].un_wpp_2024_medium) :
            (chain_log[i + 1] - log_growth[i + 1]);
        }

        //Taper level offset smoothly from raw 1950 geomean (0% break from pre-1950 history) into UN WPP 2024 by 2017
        let delta_1950 = (anchor_obj[min_chain_year] > 0) ?
          (chain_log[min_chain_year] - Math.log(anchor_obj[min_chain_year])) : 0;

        for (let i = min_chain_year; i <= max_raw_year; i++) {
          let taper = (i < taper_end_year) ?
            ((taper_end_year - i)/(taper_end_year - min_chain_year)) : 0;
          let harm_val = Math.exp(chain_log[i] - delta_1950*taper);

          return_obj[String(i)] = harm_val;
          anchor_obj[i] = harm_val;
        }
      }
      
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
