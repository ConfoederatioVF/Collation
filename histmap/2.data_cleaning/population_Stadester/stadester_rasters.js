//Initialise functions
{
  if (!global.population_Stadester_rasters) global.population_Stadester_rasters = {};
  if (!global.population_Stadester_config && typeof require !== "undefined")
    try { require(path.join(__dirname, "config", "stadester_config.js")); } catch (e) {}
  if (!global.StadesterPartitionIO && typeof require !== "undefined")
    try { require(path.join(__dirname, "StadesterPartitionIO.js")); } catch (e) {}
  
  /**
   * Builds the joined valid land mask combining HYDE land area (`y_offset = 0`), cleaned 2020+ GHS-POP inhabited pixels (`y_offset = 0`),
   * and pre-2020/JRC GHS-POP island pixels omitted by HYDE (`y_offset = -1`).
   * @alias population_Stadester_rasters.buildJoinedValidLandMask
   * 
   * @param {Object} [arg0_options]
   *  @param {boolean} [arg0_options.force_rebuild=false]
   *  @param {string} [arg0_options.ghs_pop_cleaned_folder]
   *  @param {string} [arg0_options.ghs_pop_raw_fallback_folder]
   *  @param {number} [arg0_options.height=2160]
   *  @param {string} [arg0_options.hyde_land_path] - Optional override path to Hollinger float32 land_area raster.
   *  @param {number} [arg0_options.width=4320]
   * 
   * @returns {Uint8Array} Binary valid land mask (`1` = land/inhabited, `0` = water/glacier)
   */
  population_Stadester_rasters.buildJoinedValidLandMask = function (arg0_options) {
    //Convert from parameters
    let options = (arg0_options) ? arg0_options : {};
    
    //Declare local instance variables
    let cfg = global.population_Stadester_config;
    let cleaned_folder = options.ghs_pop_cleaned_folder || (cfg && cfg.ghs_pop_cleaned_folder) ||
      path.join((typeof h2 !== "undefined") ? h2 : "./histmap/2.data_cleaning", "population_GHSL", "cleaned_rasters");
    let force_rebuild = Boolean(options.force_rebuild);
    let height = options.height || 2160;
    let target_la_yr = (options.year !== undefined) ? parseInt(options.year, 10) : 2026;
    let hyde_land_path = options.land_area_path || options.hyde_land_path ||
      ((global.landuse_Hollinger && typeof landuse_Hollinger.getLandAreaRasterPath === "function") ?
        landuse_Hollinger.getLandAreaRasterPath(target_la_yr) :
        path.join((typeof h1 !== "undefined") ? h1 : "./histmap/1.data_raw", "landuse_Hollinger", "landarea", "3.rasters", `land_area_${target_la_yr}.png`));
    let hyde_mask;
    let joined_mask;
    let jrc_years = [1975, 1980, 1985, 1990, 1995, 2000, 2005, 2010, 2015, 2020, 2025];
    let pngjs_lib = (typeof pngjs !== "undefined") ? pngjs : (global.pngjs || require("pngjs"));
    let raw_fallback_folder = options.ghs_pop_raw_fallback_folder || (cfg && cfg.ghs_pop_raw_fallback_folder) ||
      path.join((typeof h1 !== "undefined") ? h1 : "./histmap/1.data_raw", "population_GHSL", "population_rasters", "2.rasters");
    let raw_y_offset = (cfg && cfg.raw_fallback_y_offset !== undefined) ? cfg.raw_fallback_y_offset : -1;
    let total_px = 0;
    let width = options.width || 4320;
    
    //Guard clauses
    if (!force_rebuild && population_Stadester_rasters._cached_joined_land_mask)
      return population_Stadester_rasters._cached_joined_land_mask;
    
    //Function body
    total_px = width*height;
    hyde_mask = new Uint8Array(total_px);
    joined_mask = new Uint8Array(total_px);
    
    //1. Hollinger dynamic land_area (signed float32 big-endian > 0 = habitable land, < 0 = glaciated)
    if (fs.existsSync(hyde_land_path)) {
      let hyde_png = pngjs_lib.PNG.sync.read(fs.readFileSync(hyde_land_path));
      let hyde_dv = new DataView(hyde_png.data.buffer, hyde_png.data.byteOffset, hyde_png.data.byteLength);
      for (let i = 0; i < total_px; i++) {
        let la_val = hyde_dv.getFloat32(i*4, false);
        if (Number.isFinite(la_val) && la_val > 0) {
          hyde_mask[i] = 1;
          joined_mask[i] = 1;
        }
      }
    }
    
    //2. Cleaned 2020..2026 GHS-POP inhabited pixels (float32 big-endian > 0, y_offset = 0)
    for (let i = 2020; i <= 2026; i++) {
      let cleaned_path = path.join(cleaned_folder, `GHS_POP_${i}.png`);
      if (!fs.existsSync(cleaned_path)) continue;
      let pop_png = pngjs_lib.PNG.sync.read(fs.readFileSync(cleaned_path));
      let pop_dv = new DataView(pop_png.data.buffer, pop_png.data.byteOffset, pop_png.data.byteLength);
      for (let x = 0; x < total_px; x++) {
        let val = pop_dv.getFloat32(x*4, false);
        if (Number.isFinite(val) && val > 0)
          joined_mask[x] = 1;
      }
    }
    
    //3. JRC / pre-2020 GHS-POP island & coastal pixels omitted by HYDE (float32 big-endian > 0, raw_fallback_y_offset = -1)
    for (let i = 0; i < jrc_years.length; i++) {
      let raw_path = path.join(raw_fallback_folder, `GHS_POP_${jrc_years[i]}.png`);
      if (!fs.existsSync(raw_path)) continue;
      let jrc_png = pngjs_lib.PNG.sync.read(fs.readFileSync(raw_path));
      let jrc_dv = new DataView(jrc_png.data.buffer, jrc_png.data.byteOffset, jrc_png.data.byteLength);
      for (let y = 0; y < height; y++) {
        let sy = Math.min(height - 1, Math.max(0, y + raw_y_offset));
        for (let x = 0; x < width; x++) {
          let s_idx = sy*width + x;
          if (hyde_mask[s_idx] > 0) continue;
          let val = jrc_dv.getFloat32(s_idx*4, false);
          if (Number.isFinite(val) && val > 0)
            joined_mask[y*width + x] = 1;
        }
      }
    }
    
    population_Stadester_rasters._cached_joined_land_mask = joined_mask;
    
    //Return statement
    return joined_mask;
  };
  
  /**
   * Detects settlements whose `[lat, lng]` coordinates fall outside the joined GHS-POP + HYDE valid land mask.
   * @alias population_Stadester_rasters.detectOutOfMaskSettlements
   * 
   * @param {Object} arg0_cities_obj
   * @param {Object} [arg1_options]
   *  @param {number} [arg1_options.height=2160]
   *  @param {Uint8Array} [arg1_options.joined_mask]
   *  @param {number} [arg1_options.max_search_px=12]
   *  @param {number} [arg1_options.width=4320]
   * 
   * @returns {{actionable: Array<Object>, all_out_of_mask: Array<Object>, subpixel_islands: Array<Object>, valid_pixel_count: number}}
   */
  population_Stadester_rasters.detectOutOfMaskSettlements = function (arg0_cities_obj, arg1_options) {
    //Convert from parameters
    let cities_obj = arg0_cities_obj;
    let options = (arg1_options) ? arg1_options : {};
    
    //Declare local instance variables
    let actionable = [];
    let all_keys;
    let all_out_of_mask = [];
    let height = options.height || 2160;
    let joined_mask = options.joined_mask || population_Stadester_rasters.buildJoinedValidLandMask(options);
    let max_search_px = (options.max_search_px !== undefined) ? options.max_search_px : 12;
    let subpixel_islands = [];
    let valid_pixel_count = 0;
    let width = options.width || 4320;
    
    //Guard clauses
    if (!cities_obj || !joined_mask) return { actionable: [], all_out_of_mask: [], subpixel_islands: [], valid_pixel_count: 0 };
    
    //Function body
    for (let i = 0; i < joined_mask.length; i++)
      if (joined_mask[i] > 0) valid_pixel_count++;
    
    all_keys = Object.keys(cities_obj);
    for (let i = 0; i < all_keys.length; i++) {
      let key = all_keys[i];
      let city = cities_obj[key];
      if (!city || !Array.isArray(city.coords) || city.coords.length < 2) continue;
      let px_pair = population_Stadester_rasters.getCoordsPixel(city.coords, options);
      let px = px_pair[0];
      let py = px_pair[1];
      if (joined_mask[py*width + px] > 0) continue;
      
      let best_dist_sq = Infinity;
      let best_nx = -1;
      let best_ny = -1;
      for (let r = 1; r <= max_search_px; r++) {
        let found_in_ring = false;
        for (let x = -r; x <= r; x++) {
          let ny = py + x;
          if (ny < 0 || ny >= height) continue;
          for (let y = -r; y <= r; y++) {
            if (Math.max(Math.abs(x), Math.abs(y)) !== r) continue;
            let nx = ((px + y) % width + width) % width;
            if (joined_mask[ny*width + nx] > 0) {
              let dist_sq = x*x + y*y;
              if (dist_sq < best_dist_sq) {
                best_dist_sq = dist_sq;
                best_nx = nx;
                best_ny = ny;
                found_in_ring = true;
              }
            }
          }
        }
        if (found_in_ring) break;
      }
      
      let is_subpixel = (best_dist_sq === Infinity);
      let nearest_px = null;
      let nearest_px_dist = Infinity;
      nearest_px = (is_subpixel) ? null : [best_nx, best_ny];
      nearest_px_dist = (is_subpixel) ? Infinity : Math.sqrt(best_dist_sq);
      let entry = {
        coords: [Number(city.coords[0]), Number(city.coords[1])],
        country: city.country || "",
        is_subpixel_unrepresented_island: is_subpixel,
        key: key,
        name: city.name || key,
        nearest_px: nearest_px,
        nearest_px_dist: nearest_px_dist,
        px: [px, py],
        sources: Array.isArray(city.sources) ? city.sources.slice() : (city.source ? [String(city.source)] : [])
      };
      all_out_of_mask.push(entry);
      if (is_subpixel) {
        subpixel_islands.push(entry);
      } else {
        actionable.push(entry);
      }
    }
    
    //Return statement
    return {
      actionable: actionable,
      all_out_of_mask: all_out_of_mask,
      subpixel_islands: subpixel_islands,
      valid_pixel_count: valid_pixel_count
    };
  };
  
  /**
   * Converts decimal coordinates [lat, lng] to equirectangular pixel coordinates.
   * @alias population_Stadester_rasters.getCoordsPixel
   * 
   * @param {Array<number>} arg0_coords
   * @param {Object} [arg1_options]
   * 
   * @returns {Array<number>} [x, y]
   */
  population_Stadester_rasters.getCoordsPixel = function (arg0_coords, arg1_options) {
    //Convert from parameters
    let coords = arg0_coords;
    let options = (arg1_options) ? arg1_options : {};
    
    //Declare local instance variables
    let cfg = global.population_Stadester_config;
    let height = options.height || 2160;
    let lat;
    let lng;
    let width = options.width || 4320;
    let x;
    let y;
    let y_offset = (cfg && cfg.stadester_y_offset !== undefined) ? cfg.stadester_y_offset : 0;
    
    //Guard clauses
    if (!coords || isNaN(coords[0]) || isNaN(coords[1])) return [0, 0];
    
    lat = Math.max(-90, Math.min(90, coords[0]));
    lng = ((coords[1] + 180) % 360 + 360) % 360 - 180;
    
    x = Math.floor(((lng + 180)/360)*width);
    y = Math.floor(((90 - lat)/180)*height) + y_offset;
    
    x = Math.min(width - 1, Math.max(0, x));
    y = Math.min(height - 1, Math.max(0, y));
    
    //Return statement
    return [x, y];
  };
  
  /**
   * Returns list of pixels [x, y] falling in the annular ring of distance r from center with longitude wrapping.
   * @alias population_Stadester_rasters.getPixelsInAnnulus
   * 
   * @param {Array<number>} arg0_pixel - [cx, cy]
   * @param {number} arg1_distance - ring radius in pixels
   * @param {Object} [arg2_options]
   * 
   * @returns {Array<Array<number>>}
   */
  population_Stadester_rasters.getPixelsInAnnulus = function (arg0_pixel, arg1_distance, arg2_options) {
    //Convert from parameters
    let pixel = arg0_pixel;
    let distance = parseInt(arg1_distance);
    let options = (arg2_options) ? arg2_options : {};
    
    //Declare local instance variables
    let cx = pixel[0];
    let cy = pixel[1];
    let height = options.height || 2160;
    let pixels = [];
    let r = distance;
    let rMax = (r + 0.5)*(r + 0.5);
    let rMin = (r - 0.5)*(r - 0.5);
    let width = options.width || 4320;
    
    for (let dx = -r - 1; dx <= r + 1; dx++) {
      for (let dy = -r - 1; dy <= r + 1; dy++) {
        let distSq = dx*dx + dy*dy;
        if (distSq > rMin && distSq <= rMax) {
          let px = ((cx + dx) % width + width) % width;
          let py = Math.min(height - 1, Math.max(0, cy + dy));
          pixels.push([px, py]);
        }
      }
    }
    
    //Return statement
    return pixels;
  };
  
  /**
   * Resolves the substrata raster file path from population_Substrata.outlier_removal in float32.
   * Checks intermediate_rasters_interpolated (1800-2025), then intermediate_rasters_scaled_to_global (pre-1800),
   * with legacy fallback to intermediate_rasters_geopng_int32.
   * @alias population_Stadester_rasters.getSubstrataRasterPath
   * 
   * @param {number} arg0_year
   * @param {Object} [arg1_options]
   *  @param {string} [arg1_options.input_substrata_folder]
   *  @param {string} [arg1_options.substrata_folder]
   * 
   * @returns {string} substrata raster file path
   */
  population_Stadester_rasters.getSubstrataRasterPath = function (arg0_year, arg1_options) {
    //Convert from parameters
    let year = parseInt(arg0_year);
    let options = (arg1_options) ? arg1_options : {};
    
    //Declare local instance variables
    let custom_folder = options.input_substrata_folder || options.substrata_folder;
    let default_folder = (typeof population_Substrata_outlier_removal !== "undefined" && population_Substrata_outlier_removal.intermediate_rasters_interpolated) ?
      population_Substrata_outlier_removal.intermediate_rasters_interpolated :
      `${h3}/population_Substrata.outlier_removal/rasters_4.interpolated_to_GHSL/`;
    let fallback_folder = (typeof population_Substrata_outlier_removal !== "undefined" && population_Substrata_outlier_removal.intermediate_rasters_scaled_to_global) ?
      population_Substrata_outlier_removal.intermediate_rasters_scaled_to_global :
      `${h3}/population_Substrata.outlier_removal/rasters_3.scaled_to_global/`;
    let file_path;
    let legacy_folder = (typeof population_Substrata_outlier_removal !== "undefined" && population_Substrata_outlier_removal.intermediate_rasters_geopng_int32) ?
      population_Substrata_outlier_removal.intermediate_rasters_geopng_int32 :
      `${h3}/population_Substrata.outlier_removal/rasters_5.geopng_int32/`;
    
    //1. Check custom folder if provided
    if (custom_folder) {
      file_path = path.join(custom_folder, `popc_${year}.png`);
      if (fs.existsSync(file_path)) return file_path;
    }
    
    //2. Check primary float32 interpolated folder (1800-2025)
    file_path = path.join(default_folder, `popc_${year}.png`);
    if (fs.existsSync(file_path)) return file_path;
    
    //3. Check fallback float32 scaled_to_global folder (pre-1800 and general)
    file_path = path.join(fallback_folder, `popc_${year}.png`);
    if (fs.existsSync(file_path)) return file_path;
    
    //4. Check legacy geopng_int32 folder
    file_path = path.join(legacy_folder, `popc_${year}.png`);
    if (fs.existsSync(file_path)) return file_path;
    
    //5. Return primary path by default even if not yet on disk
    //Return statement
    return (year < 1800) ? path.join(fallback_folder, `popc_${year}.png`) : path.join(default_folder, `popc_${year}.png`);
  };
  
  /**
   * Loads and caches the Stadestér UUD dataset (partitioned Viscount shards or legacy `stadester.json`),
   * refreshing when disk mtime changes.
   * @alias population_Stadester_rasters.loadStadesterObject
   *
   * @param {Object} [arg0_options]
   *
   * @returns {Object|null}
   */
  population_Stadester_rasters.loadStadesterObject = function (arg0_options) {
    //Convert from parameters
    let options = (arg0_options) ? arg0_options : {};

    //Declare local instance variables
    let default_transform_path = (typeof h3 !== "undefined") ?
      path.join(`${h3}/population_Stadester.transform/stadester/`) :
      path.resolve(__dirname, "../../3.data_transform/population_Stadester.transform/stadester");
    let dump_mtime = 0;
    let dump_path = options.stadester_file_path || default_transform_path;
    let legacy_path = path.join(`${h1}/population_Stadester/uud/`, "stadester.json");
    let partition_io = global.StadesterPartitionIO;
    let stadester_obj = options.stadester_obj || null;

    //Guard clauses
    if (stadester_obj) return stadester_obj;
    if (partition_io) {
      if (!partition_io.hasDataset(dump_path) && partition_io.hasDataset(legacy_path))
        dump_path = legacy_path;
      if (!partition_io.hasDataset(dump_path)) return null;

      dump_mtime = partition_io.getDatasetMtimeMs(dump_path);
      if (global._cached_stadester_obj && global._cached_stadester_path === dump_path && global._cached_stadester_mtime === dump_mtime) {
        stadester_obj = global._cached_stadester_obj;
      } else {
        stadester_obj = partition_io.readPartitionedStadester(dump_path);
        global._cached_stadester_obj = stadester_obj;
        global._cached_stadester_path = dump_path;
        global._cached_stadester_mtime = dump_mtime;
      }

      //Return statement
      return stadester_obj;
    }

    if (!fs.existsSync(dump_path)) return null;

    //Function body
    dump_mtime = fs.statSync(dump_path).mtimeMs;
    if (global._cached_stadester_obj && global._cached_stadester_path === dump_path && global._cached_stadester_mtime === dump_mtime) {
      stadester_obj = global._cached_stadester_obj;
    } else {
      stadester_obj = JSON.parse(fs.readFileSync(dump_path, "utf8"));
      global._cached_stadester_obj = stadester_obj;
      global._cached_stadester_path = dump_path;
      global._cached_stadester_mtime = dump_mtime;
    }

    //Return statement
    return stadester_obj;
  };


  /**
   * Resolves a city's population at a target year from `city.population`, respecting the temporal proximity gap
   * (`Math.max(200, hyde_interval)`) so disconnected historical/archaeological clusters are never bridged across hiatuses.
   * @alias population_Stadester_rasters.getCityPopulationAtYear
   *
   * @param {Object} arg0_city
   * @param {number} arg1_year
   *
   * @returns {number}
   */
  population_Stadester_rasters.getCityPopulationAtYear = function (arg0_city, arg1_year) {
    //Convert from parameters
    let city = arg0_city;
    let year = Number(arg1_year);

    //Guard clauses
    if (!city || !Number.isFinite(year)) return 0;

    //Fast compact TypedArray path (saves ~5 GB V8 heap across 500k+ cities)
    if (city._py && city._pv) {
      let py = city._py;
      let pv = city._pv;
      let n = py.length;
      if (n === 0) return 0;
      let min_yr = py[0];
      let max_yr = py[n - 1];
      //Symmetric Gaussian taper for isolated antiquity sites & millennial endpoints (prevents 1-frame A->B->A bursts)
      if (min_yr <= 0 && year < min_yr && (min_yr - year) <= 500 && n === 1) {
        let dt_a = (min_yr - year)/250.0;
        return (pv[0] || 0)*Math.exp(-0.5*dt_a*dt_a);
      }
      if (year < min_yr) {
        let v_first = pv[0] || 0;
        if (min_yr >= 1650 && min_yr <= 1750 && (min_yr - year) <= 100 && v_first >= 5000) {
          let u_col = Math.max(0.0, Math.min(1.0, 1.0 - (min_yr - year)/100.0));
          return v_first*(0.35 + 0.65*u_col);
        }
        return 0;
      }
      if (year > max_yr) {
        let v_last = pv[n - 1] || 0;
        if (max_yr <= 0 && (year - max_yr) <= 500 && n === 1) {
          let dt_b = (year - max_yr)/250.0;
          return v_last*Math.exp(-0.5*dt_b*dt_b);
        }
        if (max_yr >= 1975 && year >= 1975 && (year - max_yr) <= 200)
          return v_last;
        return 0;
      }
      //Binary search for greatest index lo with py[lo] <= year
      let lo = 0;
      let hi = n - 1;
      while (lo < hi) {
        let mid = (lo + hi + 1) >> 1;
        if (py[mid] <= year) lo = mid;
        else hi = mid - 1;
      }
      if (py[lo] === year) return pv[lo] || 0;
      if (lo + 1 >= n) return 0;
      let y0 = py[lo];
      let y1 = py[lo + 1];
      let gap = y1 - y0;
      let max_gap = 200;
      if (y1 <= 0) {
        max_gap = 2100;
      } else if (typeof population_Stadester !== "undefined" && population_Stadester.getMaxTemporalProximityGap) {
        max_gap = population_Stadester.getMaxTemporalProximityGap(y0, y1);
      } else {
        let hyde_int = (y0 < 0) ? 1000 : ((y1 <= 1700 || y0 < 1700) ? 100 : 10);
        max_gap = Math.max(200, hyde_int);
      }
      if (gap <= max_gap && gap > 0) {
        let v0 = pv[lo] || 0;
        let v1 = pv[lo + 1] || 0;
        if (v0 <= 0 || v1 <= 0) return 0;
        if (city._is_eu && y0 <= 410 && y1 >= 750) return 0;
        return v0 + ((year - y0)/gap)*(v1 - v0);
      }
      //Gaussian taper near large gaps inside multi-anchor antiquity series
      if (y1 <= 0) {
        let d_near = Math.min(year - y0, y1 - year);
        let v_near = (year - y0 <= y1 - year) ? (pv[lo] || 0) : (pv[lo + 1] || 0);
        if (d_near <= 500 && v_near > 0) {
          let dt_g = d_near/250.0;
          return v_near*Math.exp(-0.5*dt_g*dt_g);
        }
      }
      return 0;
    }

    //Declare local instance variables
    let max_yr = 0;
    let min_yr = 0;
    let p_keys = [];

    //Guard clauses
    if (!city.population) return 0;
    if (city.population[year] !== undefined)
      return parseFloat(city.population[year]) || 0;

    //Function body
    p_keys = city._pop_keys_sorted || (city._pop_keys_sorted = Object.keys(city.population).map(Number).sort((a, b) => a - b));
    if (p_keys.length === 0) return 0;

    min_yr = p_keys[0];
    max_yr = p_keys[p_keys.length - 1];
    if (min_yr <= 0 && year < min_yr && (min_yr - year) <= 500 && p_keys.length === 1) {
      let dt_a = (min_yr - year)/250.0;
      return (parseFloat(city.population[min_yr]) || 0)*Math.exp(-0.5*dt_a*dt_a);
    }
    if (year < min_yr) {
      let v_first = parseFloat(city.population[min_yr]) || 0;
      if (min_yr >= 1650 && min_yr <= 1750 && (min_yr - year) <= 100 && v_first >= 5000) {
        let u_col = Math.max(0.0, Math.min(1.0, 1.0 - (min_yr - year)/100.0));
        return v_first*(0.35 + 0.65*u_col);
      }
      return 0;
    }
    if (year > max_yr) {
      let v_last = parseFloat(city.population[max_yr]) || 0;
      if (max_yr <= 0 && (year - max_yr) <= 500 && p_keys.length === 1) {
        let dt_b = (year - max_yr)/250.0;
        return v_last*Math.exp(-0.5*dt_b*dt_b);
      }
      if (max_yr >= 1975 && year >= 1975 && (year - max_yr) <= 200)
        return v_last;
      return 0;
    }

    for (let i = 0; i < p_keys.length - 1; i++) {
      let y0 = p_keys[i];
      let y1 = p_keys[i + 1];
      if (year >= y0 && year <= y1) {
        let gap = y1 - y0;
        let max_gap = 200;
        if (y1 <= 0) {
          max_gap = 2100;
        } else if (typeof population_Stadester !== "undefined" && population_Stadester.getMaxTemporalProximityGap) {
          max_gap = population_Stadester.getMaxTemporalProximityGap(y0, y1);
        } else {
          let hyde_int = (y0 < 0) ? 1000 : ((y1 <= 1700 || y0 < 1700) ? 100 : 10);
          max_gap = Math.max(200, hyde_int);
        }
        if (gap <= max_gap && gap > 0) {
          let v0 = parseFloat(city.population[y0]) || 0;
          let v1 = parseFloat(city.population[y1]) || 0;
          let is_eu = Boolean(Array.isArray(city.coords) && city.coords[0] >= 36 && city.coords[0] <= 61 && city.coords[1] >= -11 && city.coords[1] <= 22);
          if (v0 <= 0 || v1 <= 0) return 0;
          if (is_eu && y0 <= 410 && y1 >= 750) return 0;
          return v0 + ((year - y0)/gap)*(v1 - v0);
        }
        if (y1 <= 0) {
          let d_near = Math.min(year - y0, y1 - year);
          let v_near = parseFloat((year - y0 <= y1 - year) ? city.population[y0] : city.population[y1]) || 0;
          if (d_near <= 500 && v_near > 0) {
            let dt_g = d_near/250.0;
            return v_near*Math.exp(-0.5*dt_g*dt_g);
          }
        }
        return 0;
      }
    }

    //Return statement
    return 0;
  };


  /**
   * Streams partitioned Stadestér shards one file at a time, retaining only lightweight
   * `{ coords, population, _px }` records to avoid multi-gigabyte V8 heap spikes from `radial_buffers`.
   * @alias population_Stadester_rasters.loadStadesterLiteList
   *
   * @param {Object} [arg0_options]
   *
   * @returns {Array<Object>}
   */
  population_Stadester_rasters.loadStadesterLiteList = function (arg0_options) {
    //Convert from parameters
    let options = (arg0_options) ? arg0_options : {};

    //Declare local instance variables
    let default_transform_path = (typeof h3 !== "undefined") ?
      path.join(`${h3}/population_Stadester.transform/stadester/`) :
      path.resolve(__dirname, "../../3.data_transform/population_Stadester.transform/stadester");
    let dump_mtime = 0;
    let dump_path = options.stadester_file_path || default_transform_path;
    let isSyntheticRuralCentroid = function (arg0_city) {
      return Boolean(
        arg0_city &&
        Array.isArray(arg0_city.sources) &&
        arg0_city.sources.length === 1 &&
        arg0_city.sources[0] === "POLARIS_Enriched_ADM3"
      );
    };
    let legacy_path = path.join(`${h1}/population_Stadester/uud/`, "stadester.json");
    let lite_list = [];
    let partition_io = global.StadesterPartitionIO;
    let viscount_filter = (options.viscount_key) ? String(options.viscount_key).toUpperCase() : "";

    //Guard clauses
    if (options.stadester_obj) {
      let keys = Object.keys(options.stadester_obj);
      for (let i = 0; i < keys.length; i++) {
        let city = options.stadester_obj[keys[i]];
        if (!city || !city.coords || !city.population) continue;
        if (isSyntheticRuralCentroid(city)) continue;
        let px = city._px || (city._px = population_Stadester_rasters.getCoordsPixel(city.coords));
        lite_list.push({ _px: px, coords: city.coords, population: city.population });
      }
      return lite_list;
    }

    //Function body
    if (partition_io) {
      if (!partition_io.hasDataset(dump_path) && partition_io.hasDataset(legacy_path))
        dump_path = legacy_path;
      if (!partition_io.hasDataset(dump_path)) return lite_list;

      dump_mtime = partition_io.getDatasetMtimeMs(dump_path);
      let cache_key = `${dump_path}|${viscount_filter}`;
      let full_key = `${cache_key}::${dump_mtime}`;
      if (!global._cached_stadester_lite_by_key)
        global._cached_stadester_lite_by_key = new Map();
      let mem_hit = global._cached_stadester_lite_by_key.get(full_key);
      if (mem_hit) return mem_hit;

      if (global._cached_stadester_lite && global._cached_stadester_lite_key === cache_key && global._cached_stadester_lite_mtime === dump_mtime)
        return global._cached_stadester_lite;

      if (!viscount_filter && options.lite_cache_path && fs.existsSync(options.lite_cache_path)) {
        try {
          let v8_mod = global.v8 || require("v8");
          let cached_obj = v8_mod.deserialize(fs.readFileSync(options.lite_cache_path));
          if (cached_obj && cached_obj.mtime === dump_mtime && Array.isArray(cached_obj.lite_list)) {
            global._cached_stadester_lite_by_key.set(full_key, cached_obj.lite_list);
            global._cached_stadester_lite = cached_obj.lite_list;
            global._cached_stadester_lite_key = cache_key;
            global._cached_stadester_lite_mtime = dump_mtime;
            return cached_obj.lite_list;
          }
        } catch (e) {}
      }

      let target = partition_io.resolveDatasetTarget(dump_path);
      if (target && target.mode === "partitioned") {
        let manifest = JSON.parse(fs.readFileSync(target.manifest_path, "utf8"));
        let regions = Array.isArray(manifest.regions) ? manifest.regions : [];

        for (let i = 0; i < regions.length; i++) {
          let reg_entry = regions[i];
          if (viscount_filter && reg_entry.key !== viscount_filter) continue;
          let files = Array.isArray(reg_entry.files) ? reg_entry.files : [];

          for (let x = 0; x < files.length; x++) {
            let shard_path = path.join(target.dir_path, files[x]);
            if (!fs.existsSync(shard_path)) continue;
            let shard_obj = JSON.parse(fs.readFileSync(shard_path, "utf8"));
            let shard_keys = Object.keys(shard_obj);

            for (let y = 0; y < shard_keys.length; y++) {
              let city = shard_obj[shard_keys[y]];
              if (!city || !city.coords || !city.population) continue;
              if (isSyntheticRuralCentroid(city)) continue;
              let px = population_Stadester_rasters.getCoordsPixel(city.coords);
              let raw_keys = Object.keys(city.population);
              let pairs = [];
              for (let k = 0; k < raw_keys.length; k++) {
                let yn = parseInt(raw_keys[k], 10);
                let vn = parseFloat(city.population[raw_keys[k]]);
                if (Number.isFinite(yn) && yn >= -32000 && yn <= 32000 && Number.isFinite(vn))
                  pairs.push([yn, vn]);
              }
              if (pairs.length === 0) continue;
              pairs.sort(function (arg0_a, arg1_b) { return arg0_a[0] - arg1_b[0]; });
              let py_arr = new Int16Array(pairs.length);
              let pv_arr = new Float32Array(pairs.length);
              for (let k = 0; k < pairs.length; k++) {
                py_arr[k] = pairs[k][0];
                pv_arr[k] = pairs[k][1];
              }
              let is_eu = Boolean(Array.isArray(city.coords) && Number(city.coords[0]) >= 36 && Number(city.coords[0]) <= 61 && Number(city.coords[1]) >= -11 && Number(city.coords[1]) <= 22);
              lite_list.push({ _is_eu: is_eu, _px: px, _pv: pv_arr, _py: py_arr });
            }
            shard_obj = null;
          }
        }
        if (global._cached_stadester_lite_by_key.size >= 8) {
          let oldest_k = global._cached_stadester_lite_by_key.keys().next().value;
          global._cached_stadester_lite_by_key.delete(oldest_k);
        }
        global._cached_stadester_lite_by_key.set(full_key, lite_list);
        global._cached_stadester_lite = lite_list;
        global._cached_stadester_lite_key = cache_key;
        global._cached_stadester_lite_mtime = dump_mtime;

        if (!viscount_filter && options.lite_cache_path) {
          try {
            let v8_mod = global.v8 || require("v8");
            let cache_dir = path.dirname(options.lite_cache_path);
            if (!fs.existsSync(cache_dir)) fs.mkdirSync(cache_dir, { recursive: true });
            let tmp_p = `${options.lite_cache_path}.tmp_${process.pid}`;
            fs.writeFileSync(tmp_p, v8_mod.serialize({ lite_list: lite_list, mtime: dump_mtime }));
            fs.renameSync(tmp_p, options.lite_cache_path);
          } catch (e) {}
        }

        //Return statement
        return lite_list;
      }
    }

    let fallback_obj = population_Stadester_rasters.loadStadesterObject(options);
    if (fallback_obj) {
      let keys = Object.keys(fallback_obj);
      for (let i = 0; i < keys.length; i++) {
        let city = fallback_obj[keys[i]];
        if (!city || !city.coords || !city.population) continue;
        if (isSyntheticRuralCentroid(city)) continue;
        let px = city._px || (city._px = population_Stadester_rasters.getCoordsPixel(city.coords));
        lite_list.push({ _px: px, coords: city.coords, population: city.population });
      }
    }

    //Return statement
    return lite_list;
  };


  /**
   * Computes a `Float32Array(4320*2160)` of sub-urban settlement populations (`0 < city_pop < min_urban_raster_population`)
   * from `stadester.json` for a given year so settlements with `< 5,000` people are preserved in rural and total population rasters.
   * @alias population_Stadester_rasters.getSubUrbanSettlementsData
   *
   * @param {number} arg0_year
   * @param {Object} [arg1_options]
   *
   * @returns {Float32Array}
   */
  population_Stadester_rasters.getSubUrbanSettlementsData = function (arg0_year, arg1_options) {
    //Convert from parameters
    let year = parseInt(arg0_year);
    let options = (arg1_options) ? arg1_options : {};

    //Declare local instance variables
    let cfg = global.population_Stadester_config;
    let lite_list;
    let min_urban_population = (options.min_urban_raster_population !== undefined) ?
      options.min_urban_raster_population :
      ((cfg && cfg.min_urban_raster_population !== undefined) ? cfg.min_urban_raster_population : 5000);
    let sub_urban_data = new Float32Array(4320*2160);

    //Guard clauses
    if (year < -10000) return sub_urban_data;

    //Function body
    lite_list = population_Stadester_rasters.loadStadesterLiteList(options);
    for (let i = 0; i < lite_list.length; i++) {
      let city = lite_list[i];
      let city_pop = population_Stadester_rasters.getCityPopulationAtYear(city, year);
      if (city_pop <= 0 || city_pop >= min_urban_population) continue;

      let center_idx = city._px[1]*4320 + city._px[0];
      sub_urban_data[center_idx] += city_pop;
    }

    //Return statement
    return sub_urban_data;
  };


  /**
   * Computes a `Float32Array(4320*2160)` of urban settlement populations (`city_pop >= min_urban_raster_population`)
   * from `stadester.json` for a given year (useful for intermediate 100-year antiquity steps not in `stadester_years`).
   * @alias population_Stadester_rasters.getUrbanSettlementsData
   *
   * @param {number} arg0_year
   * @param {Object} [arg1_options]
   *
   * @returns {Float32Array}
   */
  population_Stadester_rasters.getUrbanSettlementsData = function (arg0_year, arg1_options) {
    //Convert from parameters
    let year = parseInt(arg0_year);
    let options = (arg1_options) ? arg1_options : {};

    //Declare local instance variables
    let cfg = global.population_Stadester_config;
    let lite_list;
    let min_urban_population = (options.min_urban_raster_population !== undefined) ?
      options.min_urban_raster_population :
      ((cfg && cfg.min_urban_raster_population !== undefined) ? cfg.min_urban_raster_population : 5000);
    let urban_data = new Float32Array(4320*2160);

    //Guard clauses
    if (year < -10000) return urban_data;

    //Function body
    lite_list = population_Stadester_rasters.loadStadesterLiteList(options);
    for (let i = 0; i < lite_list.length; i++) {
      let city = lite_list[i];
      let city_pop = population_Stadester_rasters.getCityPopulationAtYear(city, year);
      if (city_pop < min_urban_population) continue;

      let center_idx = city._px[1]*4320 + city._px[0];
      urban_data[center_idx] += city_pop;
    }

    //Return statement
    return urban_data;
  };


  /**
   * Computes a `Float32Array(4320*2160)` of physical built-up urban footprint areas (km^2) per pixel
   * for a given year from Clark-Angel `city.area` or pre-1800 compactness `city_pop / 18250`.
   * @alias population_Stadester_rasters.getUrbanBuiltupAreaData
   *
   * @param {number} arg0_year
   * @param {Object} [arg1_options]
   *
   * @returns {Float32Array}
   */
  population_Stadester_rasters.getUrbanBuiltupAreaData = function (arg0_year, arg1_options) {
    //Convert from parameters
    let year = parseInt(arg0_year);
    let options = (arg1_options) ? arg1_options : {};

    //Declare local instance variables
    let built_area_data = new Float32Array(4320*2160);
    let cfg = global.population_Stadester_config;
    let kl_cfg = (cfg && cfg.reconciliation_kl_config) ? cfg.reconciliation_kl_config : {};
    let min_urban_population = (options.min_urban_raster_population !== undefined) ?
      options.min_urban_raster_population :
      ((cfg && cfg.min_urban_raster_population !== undefined) ? cfg.min_urban_raster_population : 5000);
    let pre1800_density_km2 = Number(kl_cfg.pre1800_density_per_km2) || 18250.0;
    let urban_list;

    //Guard clauses
    if (year < -10000) return built_area_data;

    //Function body
    urban_list = population_Stadester_rasters.loadStadesterUrbanList(options);
    for (let i = 0; i < urban_list.length; i++) {
      let city = urban_list[i];
      let city_pop = population_Stadester_rasters.getCityPopulationAtYear(city, year);
      if (city_pop < min_urban_population) continue;

      let area_km2 = 0;
      if (city.area && typeof city.area === "object") {
        if (city.area[year] !== undefined) {
          area_km2 = parseFloat(city.area[year]) || 0;
        } else {
          let a_keys = city._area_keys_sorted || (city._area_keys_sorted = Object.keys(city.area).map(Number).filter(Number.isFinite).sort((a, b) => a - b));
          if (a_keys.length > 0) {
            let best_y = a_keys[0];
            let best_d = Math.abs(year - best_y);
            for (let k = 1; k < a_keys.length; k++) {
              let d = Math.abs(year - a_keys[k]);
              if (d < best_d) { best_d = d; best_y = a_keys[k]; }
            }
            if (best_d <= 200) {
              let ref_pop = population_Stadester_rasters.getCityPopulationAtYear(city, best_y);
              let ref_area = parseFloat(city.area[best_y]) || 0;
              if (ref_area > 0 && ref_pop > 0) area_km2 = ref_area*(city_pop/ref_pop);
            }
          }
        }
      }
      if (!(area_km2 > 0)) area_km2 = city_pop/pre1800_density_km2;

      let center_coords = city._px;
      let center_idx = center_coords[1]*4320 + center_coords[0];
      let radial_buffers = null;
      if (city.radial_buffers) {
        if (city.radial_buffers[year] !== undefined) {
          radial_buffers = city.radial_buffers[year];
        } else {
          let b_keys = city._buffer_keys_sorted || (city._buffer_keys_sorted = Object.keys(city.radial_buffers).map(Number).sort((a, b) => a - b));
          for (let y = 0; y < b_keys.length; y++) {
            if (b_keys[y] <= year && (year - b_keys[y]) <= ((year <= 0 || b_keys[y] < 0) ? 1000 : 200))
              radial_buffers = city.radial_buffers[b_keys[y]];
          }
        }
      }

      if (Array.isArray(radial_buffers) && radial_buffers.length > 1) {
        let total_buf = 0;
        for (let r = 0; r < radial_buffers.length; r++) total_buf += Math.max(0, Number(radial_buffers[r]) || 0);
        if (total_buf > 0) {
          built_area_data[center_idx] += area_km2*(Math.max(0, Number(radial_buffers[0]) || 0)/total_buf);
          for (let ring = 1; ring < radial_buffers.length; ring++) {
            let ring_share = Math.max(0, Number(radial_buffers[ring]) || 0)/total_buf;
            if (ring_share <= 0) continue;
            let annular_pixels = population_Stadester_rasters.getPixelsInAnnulus(center_coords, ring);
            if (annular_pixels.length === 0) continue;
            let per_px_area = (area_km2*ring_share)/annular_pixels.length;
            for (let z = 0; z < annular_pixels.length; z++)
              built_area_data[annular_pixels[z][1]*4320 + annular_pixels[z][0]] += per_px_area;
          }
          continue;
        }
      }
      built_area_data[center_idx] += area_km2;
    }

    //Return statement
    return built_area_data;
  };


  /**
   * Streams partitioned Stadestér shards one file at a time, retaining only cities whose peak population reaches
   * `min_urban_raster_population` alongside lightweight `{ _px, _min_yr, _max_yr, coords, population, radial_buffers }`.
   * Avoids multi-gigabyte V8 heap exhaustion when global Viscount gazetteers exceed 250k settlements.
   * @alias population_Stadester_rasters.loadStadesterUrbanList
   *
   * @param {Object} [arg0_options]
   *
   * @returns {Array<Object>}
   */
  population_Stadester_rasters.loadStadesterUrbanList = function (arg0_options) {
    //Convert from parameters
    let options = (arg0_options) ? arg0_options : {};

    //Declare local instance variables
    let cfg = global.population_Stadester_config;
    let default_transform_path = (typeof h3 !== "undefined") ?
      path.join(`${h3}/population_Stadester.transform/stadester/`) :
      path.resolve(__dirname, "../../3.data_transform/population_Stadester.transform/stadester");
    let dump_mtime = 0;
    let dump_path = options.stadester_file_path || default_transform_path;
    let isSyntheticRuralCentroid = function (arg0_city) {
      return Boolean(
        arg0_city &&
        Array.isArray(arg0_city.sources) &&
        arg0_city.sources.length === 1 &&
        arg0_city.sources[0] === "POLARIS_Enriched_ADM3"
      );
    };
    let legacy_path = path.join(`${h1}/population_Stadester/uud/`, "stadester.json");
    let min_urban_population = (options.min_urban_raster_population !== undefined) ?
      options.min_urban_raster_population :
      ((cfg && cfg.min_urban_raster_population !== undefined) ? cfg.min_urban_raster_population : 5000);
    let partition_io = global.StadesterPartitionIO;
    let urban_list = [];

    //Guard clauses
    if (options.stadester_obj) {
      let keys = Object.keys(options.stadester_obj);
      for (let i = 0; i < keys.length; i++) {
        let city = options.stadester_obj[keys[i]];
        if (!city || !city.coords || !city.population) continue;
        if (isSyntheticRuralCentroid(city)) continue;
        let pop_keys = Object.keys(city.population).map(Number).filter(Number.isFinite);
        if (pop_keys.length === 0) continue;
        let peak_pop = 0;
        for (let x = 0; x < pop_keys.length; x++) {
          let pv = parseFloat(city.population[pop_keys[x]]) || 0;
          if (pv > peak_pop) peak_pop = pv;
        }
        if (peak_pop < min_urban_population) continue;
        let px = city._px || population_Stadester_rasters.getCoordsPixel(city.coords);
        urban_list.push({
          _max_yr: Math.max(...pop_keys),
          _min_yr: Math.min(...pop_keys),
          _px: px,
          area: city.area || null,
          coords: city.coords,
          population: city.population,
          radial_buffers: city.radial_buffers
        });
      }
      return urban_list;
    }

    //Function body
    if (partition_io) {
      if (!partition_io.hasDataset(dump_path) && partition_io.hasDataset(legacy_path))
        dump_path = legacy_path;
      if (!partition_io.hasDataset(dump_path)) return urban_list;

      dump_mtime = partition_io.getDatasetMtimeMs(dump_path);
      let cache_key = `${dump_path}|${min_urban_population}`;
      if (global._cached_stadester_urban_list && global._cached_stadester_urban_key === cache_key && global._cached_stadester_urban_mtime === dump_mtime)
        return global._cached_stadester_urban_list;

      let target = partition_io.resolveDatasetTarget(dump_path);
      if (target && target.mode === "partitioned") {
        let manifest = JSON.parse(fs.readFileSync(target.manifest_path, "utf8"));
        let regions = Array.isArray(manifest.regions) ? manifest.regions : [];

        for (let i = 0; i < regions.length; i++) {
          let files = Array.isArray(regions[i].files) ? regions[i].files : [];
          for (let x = 0; x < files.length; x++) {
            let shard_path = path.join(target.dir_path, files[x]);
            if (!fs.existsSync(shard_path)) continue;
            let shard_obj = JSON.parse(fs.readFileSync(shard_path, "utf8"));
            let shard_keys = Object.keys(shard_obj);

            for (let y = 0; y < shard_keys.length; y++) {
              let city = shard_obj[shard_keys[y]];
              if (!city || !city.coords || !city.population) continue;
              if (isSyntheticRuralCentroid(city)) continue;
              let pop_keys = Object.keys(city.population).map(Number).filter(Number.isFinite);
              if (pop_keys.length === 0) continue;
              let peak_pop = 0;
              for (let z = 0; z < pop_keys.length; z++) {
                let pv = parseFloat(city.population[pop_keys[z]]) || 0;
                if (pv > peak_pop) peak_pop = pv;
              }
              if (peak_pop < min_urban_population) continue;
              let px = population_Stadester_rasters.getCoordsPixel(city.coords);
              urban_list.push({
                _max_yr: Math.max(...pop_keys),
                _min_yr: Math.min(...pop_keys),
                _px: px,
                coords: city.coords,
                population: city.population,
                radial_buffers: city.radial_buffers
              });
            }
          }
        }
        global._cached_stadester_urban_list = urban_list;
        global._cached_stadester_urban_key = cache_key;
        global._cached_stadester_urban_mtime = dump_mtime;

        //Return statement
        return urban_list;
      }
    }

    let fallback_obj = population_Stadester_rasters.loadStadesterObject(options);
    if (fallback_obj) {
      let keys = Object.keys(fallback_obj);
      for (let i = 0; i < keys.length; i++) {
        let city = fallback_obj[keys[i]];
        if (!city || !city.coords || !city.population) continue;
        if (isSyntheticRuralCentroid(city)) continue;
        let pop_keys = Object.keys(city.population).map(Number).filter(Number.isFinite);
        if (pop_keys.length === 0) continue;
        let peak_pop = 0;
        for (let x = 0; x < pop_keys.length; x++) {
          let pv = parseFloat(city.population[pop_keys[x]]) || 0;
          if (pv > peak_pop) peak_pop = pv;
        }
        if (peak_pop < min_urban_population) continue;
        let px = city._px || population_Stadester_rasters.getCoordsPixel(city.coords);
        urban_list.push({
          _max_yr: Math.max(...pop_keys),
          _min_yr: Math.min(...pop_keys),
          _px: px,
          area: city.area || null,
          coords: city.coords,
          population: city.population,
          radial_buffers: city.radial_buffers
        });
      }
    }

    //Return statement
    return urban_list;
  };


  /**
   * Generates Stadestér Base raster for a single year in float32 format.
   * @alias population_Stadester_rasters.generateStadesterBaseRaster
   * 
   * @param {number} arg0_year
   * @param {Object} [arg1_options]
   * 
   * @returns {Promise<string>} output file path
   */
  population_Stadester_rasters.generateStadesterBaseRaster = async function (arg0_year, arg1_options) {
    //Convert from parameters
    let year = parseInt(arg0_year);
    let options = (arg1_options) ? arg1_options : {};
    
    //Declare local instance variables
    let base_folder = options.intermediate_base_folder || `${h2}/population_Stadester/stadester_base_rasters/`;
    let base_raster_data = new Float32Array(4320*2160);
    let cfg = global.population_Stadester_config;
    let min_urban_population = (options.min_urban_raster_population !== undefined) ?
      options.min_urban_raster_population :
      ((cfg && cfg.min_urban_raster_population !== undefined) ? cfg.min_urban_raster_population : 5000);
    let output_file_path = path.join(base_folder, `stadester_base_${year}.png`);
    let substrata_file_path;
    let substrata_raster;
    let urban_list = population_Stadester_rasters.loadStadesterUrbanList(options);
    
    //Guard clauses
    if (year < -10000) {
      if (!fs.existsSync(base_folder)) fs.mkdirSync(base_folder, { recursive: true });
      await GeoPNG.saveNumberRasterImageAsync({
        data: base_raster_data,
        file_path: output_file_path,
        format: "float32",
        height: 2160,
        return_data: false,
        width: 4320
      });
      console.log(`- Saved blank Stadestér Base raster for ${year}: ${output_file_path}`);
      
      //Return statement
      return output_file_path;
    }
    
    //Resolve substrata path from population_Substrata.outlier_removal in float32
    substrata_file_path = population_Stadester_rasters.getSubstrataRasterPath(year, options);
    
    if (fs.existsSync(substrata_file_path))
      substrata_raster = await GeoPNG.loadNumberRasterImageAsync(substrata_file_path, { format: "float32" });
    
    if (!urban_list || urban_list.length === 0) return output_file_path;
    
    //Bin cities by integer pixel index (avoids string key allocation & split)
    let pixel_map = new Map();
    for (let i = 0; i < urban_list.length; i++) {
      let city = urban_list[i];
      if (!city || !city.coords || !city.population) continue;
      
      let min_yr = city._min_yr;
      let max_yr = city._max_yr;
      
      if ((year >= min_yr && year <= max_yr) || (max_yr >= 1975 && year >= 1975)) {
        let px = city._px || (city._px = population_Stadester_rasters.getCoordsPixel(city.coords));
        let p_idx = px[1]*4320 + px[0];
        let bucket = pixel_map.get(p_idx);
        if (!bucket) {
          bucket = [];
          pixel_map.set(p_idx, bucket);
        }
        bucket.push(city);
      }
    }
    
    for (let [center_idx, local_cities] of pixel_map.entries()) {
      let center_coords = [center_idx % 4320, Math.floor(center_idx/4320)];
      if (local_cities.length === 0) continue;
      
      for (let x = 0; x < local_cities.length; x++) {
        let city = local_cities[x];
        let city_pop = population_Stadester_rasters.getCityPopulationAtYear(city, year);
        let local_pixels = {};
        let radial_buffers = [];
        
        if (city_pop < min_urban_population) continue;
        
        if (city.radial_buffers) {
          if (city.radial_buffers[year] !== undefined) {
            radial_buffers = city.radial_buffers[year];
          } else {
            let b_keys = city._buffer_keys_sorted || (city._buffer_keys_sorted = Object.keys(city.radial_buffers).map(Number).sort((a, b) => a - b));
            for (let y = 0; y < b_keys.length; y++) {
              if (b_keys[y] <= year) {
                let b_gap = year - b_keys[y];
                let max_b_gap = (typeof population_Stadester !== "undefined" && population_Stadester.getMaxTemporalProximityGap) ?
                  population_Stadester.getMaxTemporalProximityGap(b_keys[y], year) :
                  ((year <= 0 || b_keys[y] < 0) ? 1000 : 200);
                if (b_gap <= max_b_gap)
                  radial_buffers = city.radial_buffers[b_keys[y]];
              }
            }
          }
        }
        
        if (radial_buffers && radial_buffers.length > 1 && substrata_raster) {
          local_pixels[center_idx] = radial_buffers[0];
          
          for (let ring = 1; ring < radial_buffers.length; ring++) {
            let annular_pixels = population_Stadester_rasters.getPixelsInAnnulus(center_coords, ring);
            let annular_sum = 0;
            
            for (let z = 0; z < annular_pixels.length; z++) {
              let idx = annular_pixels[z][1]*4320 + annular_pixels[z][0];
              annular_sum += (substrata_raster.data[idx] || 0);
            }
            
            if (annular_sum === 0) continue;
            let annular_scalar = radial_buffers[ring]/annular_sum;
            
            for (let z = 0; z < annular_pixels.length; z++) {
              let px = annular_pixels[z][0];
              let py = annular_pixels[z][1];
              let idx = py*4320 + px;
              let scaled_val = (substrata_raster.data[idx] || 0)*annular_scalar;
              local_pixels[idx] = (local_pixels[idx] || 0) + scaled_val;
            }
          }
        } else {
          local_pixels[center_idx] = (local_pixels[center_idx] || 0) + city_pop;
        }
        
        let local_indices = Object.keys(local_pixels);
        let cur_sum = 0;
        for (let y = 0; y < local_indices.length; y++) cur_sum += local_pixels[local_indices[y]];
        if (cur_sum <= 0 && city_pop > 0) {
          local_pixels[center_idx] = city_pop;
          local_indices = [String(center_idx)];
          cur_sum = city_pop;
        }
        let cur_scalar = (cur_sum > 0 && city_pop > 0) ? (city_pop/cur_sum) : 1;
        
        for (let y = 0; y < local_indices.length; y++) {
          let idx = parseInt(local_indices[y]);
          let v = local_pixels[idx]*cur_scalar;
          base_raster_data[idx] += v;
        }
      }
    }
    
    //Save Base raster in float32 format via fast native async sharp/GeoPNG encoder
    await GeoPNG.saveNumberRasterImageAsync({
      data: base_raster_data,
      file_path: output_file_path,
      format: "float32",
      height: 2160,
      return_data: false,
      width: 4320
    });
    
    console.log(`- Saved Stadestér Base raster for ${year}: ${output_file_path}`);
    
    //Return statement
    return output_file_path;
  };
  
  /**
   * Generates Stadestér Urban raster for a single year preserving JSON ground truth in float32.
   * @alias population_Stadester_rasters.generateStadesterUrbanRaster
   * 
   * @param {number} arg0_year
   * @param {Object} [arg1_options]
   * 
   * @returns {Promise<string>} output file path
   */
  population_Stadester_rasters.generateStadesterUrbanRaster = async function (arg0_year, arg1_options) {
    //Convert from parameters
    let year = parseInt(arg0_year);
    let options = (arg1_options) ? arg1_options : {};
    
    //Declare local instance variables
    let base_file_path = path.join(options.intermediate_base_folder || `${h2}/population_Stadester/stadester_base_rasters/`, `stadester_base_${year}.png`);
    let base_raster = null;
    let output_file_path = path.join(options.input_urbc_folder || `${h2}/population_Stadester/stadester_urban_rasters/`, `stadester_urban_${year}.png`);
    let urban_folder = path.dirname(output_file_path);
    
    //Guard clauses
    if (year < -10000) {
      if (!fs.existsSync(urban_folder)) fs.mkdirSync(urban_folder, { recursive: true });
      await GeoPNG.saveNumberRasterImageAsync({
        data: new Float32Array(4320*2160),
        file_path: output_file_path,
        format: "float32",
        height: 2160,
        return_data: false,
        width: 4320
      });
      console.log(`- Saved blank Stadestér Urban raster for ${year}: ${output_file_path}`);
      
      //Return statement
      return output_file_path;
    }
    
    if (!fs.existsSync(urban_folder)) fs.mkdirSync(urban_folder, { recursive: true });

    //Native C++20 / OpenCL GPU direct BE-RGBA threshold clamp
    let has_fast_accel = (options.use_gpu !== false && GeoPNG.gpu && ((GeoPNG.native && GeoPNG.native.isAvailable()) || GeoPNG.gpu.isAvailable()) && typeof GeoPNG.loadRawRGBAAsync === "function");
    if (!options.base_raster && has_fast_accel && fs.existsSync(base_file_path)) {
      let raw_base = await GeoPNG.loadRawRGBAAsync(base_file_path);
      if (raw_base && raw_base.data) {
        let clamped_rgba = await GeoPNG.gpu.thresholdClampRGBA(raw_base.data, 0.01);
        if (clamped_rgba) {
          await GeoPNG.saveRawRGBAAsync({
            data: clamped_rgba,
            file_path: output_file_path,
            height: raw_base.height,
            width: raw_base.width
          });
          console.log(`- Saved Stadestér Urban raster for ${year} [Accel]: ${output_file_path}`);
          
          //Return statement
          return output_file_path;
        }
      }
    }
    
    if (options.base_raster) {
      base_raster = options.base_raster;
    } else if (fs.existsSync(base_file_path)) {
      base_raster = await GeoPNG.loadNumberRasterImageAsync(base_file_path, { format: "float32" });
    }
    
    //Stadestér Base preserves exact city numbers from stadester.json
    let out_f32 = new Float32Array(4320*2160);
    if (base_raster && base_raster.data) {
      for (let i = 0; i < out_f32.length; i++) {
        let base_val = base_raster.data[i];
        out_f32[i] = (base_val >= 0.01) ? base_val : 0;
      }
    }
    await GeoPNG.saveNumberRasterImageAsync({
      data: out_f32,
      file_path: output_file_path,
      format: "float32",
      height: 2160,
      return_data: false,
      width: 4320
    });
    
    console.log(`- Saved Stadestér Urban raster for ${year}: ${output_file_path}`);
    
    //Return statement
    return output_file_path;
  };
  
  /**
   * Strips non-serialisable cached raster/dataset handles from worker options.
   * @alias population_Stadester_rasters.buildWorkerOptions
   * 
   * @param {Object} [arg0_options]
   * 
   * @returns {Object}
   */
  population_Stadester_rasters.buildWorkerOptions = function (arg0_options) {
    //Convert from parameters
    let options = (arg0_options) ? arg0_options : {};
    
    //Declare local instance variables
    let worker_options = Object.assign({}, options);
    
    //Function body
    delete worker_options.base_raster;
    delete worker_options.pixel_to_geocode;
    delete worker_options.stadester_obj;
    delete worker_options.substrata_raster;
    delete worker_options.urban_raster;
    
    //Return statement
    return worker_options;
  };
  
  /**
   * Parallel runners using GeoPNG.processTimeseriesParallel.
   * @alias population_Stadester_rasters.processParallel
   */
  population_Stadester_rasters.generateBaseRastersParallel = async function (arg0_years, arg1_options) {
    //Convert from parameters
    let years = arg0_years;
    let options = (arg1_options) ? arg1_options : {};
    
    //Declare local instance variables
    let cfg_cap = (GeoPNG.compute_limits && GeoPNG.compute_limits.cpu && GeoPNG.compute_limits.cpu.pipeline_concurrency) ?
      Number(GeoPNG.compute_limits.cpu.pipeline_concurrency) :
      ((GeoPNG.compute_limits && GeoPNG.compute_limits.cpu && GeoPNG.compute_limits.cpu.max_workers) ?
        Number(GeoPNG.compute_limits.cpu.max_workers) : 4);
    let default_concurrency = (typeof require !== "undefined") ? Math.min(cfg_cap, require("os").cpus().length || 4) : 4;
    //Default to in-process pipelining so the 4,3 GB Stadestér shards are read ONCE into RAM rather than 4x across worker processes
    let use_workers = (options.use_workers !== undefined) ? Boolean(options.use_workers) : false;
    let worker_options = population_Stadester_rasters.buildWorkerOptions(options);
    
    if (!use_workers)
      population_Stadester_rasters.loadStadesterUrbanList(options);
    
    //Return statement
    return GeoPNG.processTimeseriesParallel({
      concurrency: Math.min(options.concurrency || default_concurrency, cfg_cap),
      items: years,
      name: use_workers ? "Stadester Base Rasters [Workers]" : "Stadester Base Rasters [Pipelined]",
      use_workers: use_workers,
      task_generator: use_workers ? ((year) => {
        if (year < -10000) {
          let base_folder = options.intermediate_base_folder || `${h2}/population_Stadester/stadester_base_rasters/`;
          let output_file_path = path.join(base_folder, `stadester_base_${year}.png`);
          return {
            type: "blank_raster",
            format: "float32",
            height: 2160,
            output_file_path: output_file_path,
            width: 4320
          };
        }
        return {
          type: "stadester_base_raster",
          options: worker_options,
          year: year
        };
      }) : null,
      handler: async (year) => population_Stadester_rasters.generateStadesterBaseRaster(year, options)
    });
  };
  
  population_Stadester_rasters.generateUrbanRastersParallel = async function (arg0_years, arg1_options) {
    //Convert from parameters
    let years = arg0_years;
    let options = (arg1_options) ? arg1_options : {};
    
    //Declare local instance variables
    let cfg_cap = (GeoPNG.compute_limits && GeoPNG.compute_limits.cpu && GeoPNG.compute_limits.cpu.max_workers) ?
      Number(GeoPNG.compute_limits.cpu.max_workers) : 4;
    let default_concurrency = (typeof require !== "undefined") ? Math.min(cfg_cap, require("os").cpus().length || 4) : 4;
    let pipeline_conc = (GeoPNG.compute_limits && GeoPNG.compute_limits.cpu && GeoPNG.compute_limits.cpu.pipeline_concurrency) ?
      Number(GeoPNG.compute_limits.cpu.pipeline_concurrency) : 4;
    let use_accel_local = (options.use_gpu !== false && GeoPNG.gpu && ((GeoPNG.native && GeoPNG.native.isAvailable()) || GeoPNG.gpu.isAvailable()));
    let worker_options = population_Stadester_rasters.buildWorkerOptions(options);
    
    //Return statement
    return GeoPNG.processTimeseriesParallel({
      concurrency: use_accel_local ? Math.min(options.concurrency || pipeline_conc, pipeline_conc) : Math.min(options.concurrency || default_concurrency, cfg_cap),
      items: years,
      name: use_accel_local ? "Stadester Urban Rasters [Accel]" : "Stadester Urban Rasters",
      use_workers: use_accel_local ? false : options.use_workers,
      task_generator: use_accel_local ? null : ((year) => {
        if (year < -10000) {
          let urban_folder = options.input_urbc_folder || `${h2}/population_Stadester/stadester_urban_rasters/`;
          let output_file_path = path.join(urban_folder, `stadester_urban_${year}.png`);
          return {
            type: "blank_raster",
            format: "float32",
            height: 2160,
            output_file_path: output_file_path,
            width: 4320
          };
        }
        return {
          type: "stadester_urban_raster",
          options: worker_options,
          year: year
        };
      }),
      handler: async (year) => population_Stadester_rasters.generateStadesterUrbanRaster(year, options)
    });
  };
  
  if (typeof require !== "undefined")
    try { require(path.join(__dirname, "stadester_rasters_reconcile.js")); } catch (e) {}
}
