//Initialise functions
{
  if (!global.landuse_Hollinger) global.landuse_Hollinger = {};

  /**
   * Canonical interface for Hollinger Dynamic Land Area (signed float32_be: > 0 land, < 0 glaciated, 0 water),
   * Land Use (14 indicators), Climate (Holdridge/Koeppen/Trewartha), Anthromes, WGS84 cell areas, and paleoshelf masks.
   *
   * @class landuse_Hollinger
   */
  global.landuse_Hollinger = class {
    static _available_years_cache = {};
    static _cell_area_by_row_cache = null;
    static _land_area_lru = new Map();
    static _landuse_files_cache = null;
    static _max_lru_entries = 6;

    static indicator_map = {
      "conv_rangeland": "conv_rangeland",
      "cropland": "cropland",
      "grazing": "grazing",
      "ir_norice": "ir_norice",
      "ir_rice": "ir_rice",
      "pasture": "pasture",
      "rangeland": "rangeland",
      "rf_norice": "rf_norice",
      "rf_rice": "rf_rice",
      "shifting": "shifting",
      "tot_irri": "tot_irri",
      "tot_rainfed": "tot_rainfed",
      "tot_rice": "tot_rice",
      "uopp": "uopp_",
      "uopp_": "uopp_"
    };

    /**
     * Resolves the canonical `histmap/1.data_raw/landuse_Hollinger` root directory.
     * @alias landuse_Hollinger.getRawRoot
     *
     * @returns {string}
     */
    static getRawRoot () {
      //Declare local instance variables
      let local_path = global.path || require("path");
      let h1_base = (typeof global.h1 === "string" && global.h1) ?
        global.h1 : local_path.join(process.cwd(), "histmap", "1.data_raw");

      //Return statement
      return local_path.join(h1_base, "landuse_Hollinger");
    }


    /**
     * Formats an integer year into Hollinger/HYDE era-suffixed filename tokens (`-10000` -> `"10000BC"`, `0` -> `"0AD"`, `2026` -> `"2026AD"`).
     * @alias landuse_Hollinger.formatYearName
     *
     * @param {number|string} arg0_year
     *
     * @returns {string}
     */
    static formatYearName (arg0_year) {
      //Convert from parameters
      let yr = parseInt(arg0_year, 10);

      //Guard clause
      if (!Number.isFinite(yr)) return String(arg0_year);

      //Return statement
      return (yr < 0) ? `${Math.abs(yr)}BC` : `${yr}AD`;
    }


    /**
     * Resolves the Hollinger Anthromes GeoPNG path for a given year (`int32_be`).
     * @alias landuse_Hollinger.getAnthromesRasterPath
     *
     * @param {number|string} arg0_year
     *
     * @returns {string}
     */
    static getAnthromesRasterPath (arg0_year) {
      //Convert from parameters
      let yr = parseInt(arg0_year, 10);

      //Declare local instance variables
      let local_path = global.path || require("path");

      //Return statement
      return local_path.join(this.getRawRoot(), "anthromes", "3.rasters", `anthromes_${yr}.png`);
    }


    /**
     * Scans and caches sorted available years for a Hollinger land-use indicator in `landuse/3.rasters/`.
     * @alias landuse_Hollinger.getAvailableLandUseYears
     *
     * @param {string} arg0_indicator
     *
     * @returns {Array<number>}
     */
    static getAvailableLandUseYears (arg0_indicator) {
      //Convert from parameters
      let indicator = String(arg0_indicator || "");

      //Declare local instance variables
      let file_prefix = this.indicator_map[indicator];
      let local_fs = global.fs || require("fs");
      let local_path = global.path || require("path");

      //Guard clauses
      if (!file_prefix) return [];
      if (this._available_years_cache[file_prefix])
        return this._available_years_cache[file_prefix];

      let folder_path = local_path.join(this.getRawRoot(), "landuse", "3.rasters");
      let prefix_escaped = file_prefix.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      let regex = new RegExp(`^${prefix_escaped}(\\d+)(AD|BC)\\.png$`);
      let years = [];

      //Function body
      if (this._landuse_files_cache === null && local_fs.existsSync(folder_path))
        this._landuse_files_cache = local_fs.readdirSync(folder_path);

      if (Array.isArray(this._landuse_files_cache)) {
        let files = this._landuse_files_cache;
        for (let i = 0; i < files.length; i++) {
          let match = files[i].match(regex);
          if (match) {
            let num = parseInt(match[1], 10);
            years.push((match[2] === "BC") ? -num : num);
          }
        }
      }

      years.sort((a, b) => a - b);
      this._available_years_cache[file_prefix] = years;

      //Return statement
      return years;
    }


    /**
     * Computes exact WGS84 ellipsoidal cell area (km^2) per latitude row for a 4320x2160 equirectangular grid.
     * Replaces static 38 MB `garea_cr.asc` dependency.
     * @alias landuse_Hollinger.getCellAreaByRowKm2
     *
     * @param {Object} [arg0_options]
     *  @param {number} [arg0_options.height=2160]
     *  @param {number} [arg0_options.width=4320]
     *
     * @returns {Float64Array}
     */
    static getCellAreaByRowKm2 (arg0_options) {
      //Convert from parameters
      let options = (arg0_options) ? arg0_options : {};

      //Initialise options
      let height = (options.height !== undefined) ? options.height : 2160;
      let width = (options.width !== undefined) ? options.width : 4320;

      //Guard clause
      if (height === 2160 && width === 4320 && this._cell_area_by_row_cache)
        return this._cell_area_by_row_cache;

      //Declare local instance variables
      let a = 6378137.0;
      let area_by_row = new Float64Array(height);
      let b = a*(1.0 - (1.0/298.257223563));
      let dlat_rad = Math.PI/height;
      let dlon_rad = (2.0*Math.PI)/width;
      let e2 = 1.0 - (b*b)/(a*a);
      let e = Math.sqrt(e2);
      let factor = (b*b*dlon_rad)/(2.0*1e6);

      let computeQ = (arg0_phi) => {
        let s = Math.sin(arg0_phi);
        let es = e*s;
        return (s/(1.0 - es*es)) + (Math.log((1.0 + es)/(1.0 - es))/(2.0*e));
      };

      //Function body
      for (let y = 0; y < height; y++) {
        let phi_north = (Math.PI/2.0) - y*dlat_rad;
        let phi_south = (Math.PI/2.0) - (y + 1)*dlat_rad;
        area_by_row[y] = Math.abs(factor*(computeQ(phi_north) - computeQ(phi_south)));
      }

      if (height === 2160 && width === 4320)
        this._cell_area_by_row_cache = area_by_row;

      //Return statement
      return area_by_row;
    }


    /**
     * Resolves the Hollinger Climate raster path (`holdridge_lifezones`, `koeppen_geiger`, `trewartha`,
     * `precipitation`, `temperature`, `evapotranspiration`, `aet`, `pet`) for a given year.
     * @alias landuse_Hollinger.getClimateRasterPath
     *
     * @param {string} arg0_variable
     * @param {number|string} arg1_year
     * @param {Object} [arg2_options]
     *  @param {string} [arg2_options.metric="aet"]
     *  @param {string} [arg2_options.month="annual"]
     *
     * @returns {string}
     */
    static getClimateRasterPath (arg0_variable, arg1_year, arg2_options) {
      //Convert from parameters
      let variable = String(arg0_variable || "koeppen_geiger");
      let yr = parseInt(arg1_year, 10);
      let options = (arg2_options) ? arg2_options : {};

      //Declare local instance variables
      let climate_dir = (global.path || require("path")).join(this.getRawRoot(), "climate", "3.rasters");
      let local_path = global.path || require("path");

      //Return statement
      if (variable === "precipitation" || variable === "temperature") {
        let month = (options.month !== undefined) ? String(options.month) : "annual";
        return local_path.join(climate_dir, variable, `${variable}_${month}_${yr}.png`);
      } else if (variable === "evapotranspiration" || variable === "aet" || variable === "pet") {
        let metric = (variable === "aet" || variable === "pet") ? variable : String(options.metric || "aet");
        let month = (options.month !== undefined) ? String(options.month) : "annual";
        return local_path.join(climate_dir, "evapotranspiration", `evapotranspiration_${metric}_${month}_${yr}.png`);
      } else {
        return local_path.join(climate_dir, `${variable}_${yr}.png`);
      }
    }


    /**
     * Resolves the signed float32_be Hollinger Land Area GeoPNG path for a given year.
     * @alias landuse_Hollinger.getLandAreaRasterPath
     *
     * @param {number|string} arg0_year
     *
     * @returns {string}
     */
    static getLandAreaRasterPath (arg0_year) {
      //Convert from parameters
      let yr = parseInt(arg0_year, 10);

      //Declare local instance variables
      let local_fs = global.fs || require("fs");
      let local_path = global.path || require("path");
      let landarea_dir = local_path.join(this.getRawRoot(), "landarea", "3.rasters");
      let exact_path = local_path.join(landarea_dir, `land_area_${yr}.png`);

      //Function body
      try {
        if (local_fs.existsSync(exact_path) && local_fs.statSync(exact_path).size > 0)
          return exact_path;
      } catch (e) {}

      if (global.NWM && typeof NWM.resolveFallbackRasterPath === "function") {
        let resolved = NWM.resolveFallbackRasterPath(yr, (cand_yr) => local_path.join(landarea_dir, `land_area_${cand_yr}.png`), {
          allow_past_fallback: true,
          fallback_year: 2026,
          max_empirical_year: 2026,
          min_year: -10000
        });
        if (resolved && resolved.path) return resolved.path;
      }

      //Return statement
      return exact_path;
    }


    /**
     * Resolves any of the 14 Hollinger land-use raster paths in the flattened `landuse/3.rasters/` directory,
     * explicitly handling the `uopp_` underscore convention.
     * @alias landuse_Hollinger.getLandUseRasterPath
     *
     * @param {string} arg0_indicator
     * @param {number|string} arg1_year
     *
     * @returns {string}
     */
    static getLandUseRasterPath (arg0_indicator, arg1_year) {
      //Convert from parameters
      let indicator = String(arg0_indicator || "");
      let yr = parseInt(arg1_year, 10);

      //Declare local instance variables
      let file_prefix = this.indicator_map[indicator] || indicator;
      let local_fs = global.fs || require("fs");
      let local_path = global.path || require("path");
      let folder_path = local_path.join(this.getRawRoot(), "landuse", "3.rasters");
      let exact_path = local_path.join(folder_path, `${file_prefix}${this.formatYearName(yr)}.png`);

      //Function body
      try {
        if (local_fs.existsSync(exact_path) && local_fs.statSync(exact_path).size > 0)
          return exact_path;
      } catch (e) {}

      let available = this.getAvailableLandUseYears(file_prefix);
      if (available.length > 0) {
        let best_yr = available[0];
        let best_dist = Math.abs(yr - best_yr);

        for (let i = 1; i < available.length; i++) {
          let dist = Math.abs(yr - available[i]);
          if (dist < best_dist) {
            best_dist = dist;
            best_yr = available[i];
          }
        }

        return local_path.join(folder_path, `${file_prefix}${this.formatYearName(best_yr)}.png`);
      }

      //Return statement
      return exact_path;
    }


    /**
     * Returns canonical paths to Hollinger-derived paleoshelf and ice/lake exclusion caches.
     * @alias landuse_Hollinger.getPaleoshelfCachePaths
     *
     * @returns {{ ever_ice_or_lake: string, manifest: string, max_la: string, paleoshelf_owner: string }}
     */
    static getPaleoshelfCachePaths () {
      //Declare local instance variables
      let local_path = global.path || require("path");
      let h3_base = (typeof global.h3 === "string" && global.h3) ?
        global.h3 : local_path.join(process.cwd(), "histmap", "3.data_transform");
      let cfg_dir = local_path.join(h3_base, "population_Substrata.viscount", "config");

      //Return statement
      return {
        ever_ice_or_lake: local_path.join(cfg_dir, "hollinger_ever_ice_or_lake.png"),
        manifest: local_path.join(cfg_dir, "hollinger_paleoshelf_manifest.json"),
        max_la: local_path.join(cfg_dir, "hollinger_max_la.png"),
        paleoshelf_owner: local_path.join(cfg_dir, "hollinger_paleoshelf_owner.png")
      };
    }


    /**
     * Loads and LRU-caches a signed float32_be Hollinger Land Area grid with explicit glaciation and habitability helpers.
     * Positive values (> 0) denote ice-free terrestrial land (km^2); negative values (< 0) denote glaciated cells; 0 denotes water.
     * @alias landuse_Hollinger.loadLandAreaGrid
     *
     * @param {number|string} arg0_year
     * @param {Object} [arg1_options]
     *  @param {boolean} [arg1_options.bypass_cache=false]
     *  @param {number} [arg1_options.cache_size=6]
     *
     * @returns {{ data: Float32Array, getLandKm2: Function, height: number, isGlaciated: Function, isHabitable: Function, path: string, width: number, year: number }|null}
     */
    static loadLandAreaGrid (arg0_year, arg1_options) {
      //Convert from parameters
      let yr = parseInt(arg0_year, 10);
      let options = (arg1_options) ? arg1_options : {};

      //Initialise options
      let bypass_cache = Boolean(options.bypass_cache);
      let max_entries = Math.max(1, Number(options.cache_size) || this._max_lru_entries);

      //Declare local instance variables
      let local_fs = global.fs || require("fs");
      let raster_path = this.getLandAreaRasterPath(yr);

      if (!bypass_cache && this._land_area_lru.has(raster_path)) {
        let cached = this._land_area_lru.get(raster_path);
        this._land_area_lru.delete(raster_path);
        this._land_area_lru.set(raster_path, cached);
        return cached;
      }

      if (!raster_path || !local_fs.existsSync(raster_path)) return null;

      let loaded = null;
      if (global.GeoPNG && typeof GeoPNG.loadNumberRasterImage === "function") {
        loaded = GeoPNG.loadNumberRasterImage(raster_path, { format: "float32" });
      } else {
        let local_pngjs = global.pngjs || require("pngjs");
        let parsed = local_pngjs.PNG.sync.read(local_fs.readFileSync(raster_path));
        let total = parsed.width*parsed.height;
        let f32 = new Float32Array(total);
        let dv = new DataView(parsed.data.buffer, parsed.data.byteOffset, parsed.data.byteLength);
        for (let i = 0; i < total; i++) f32[i] = dv.getFloat32(i*4, false);
        loaded = { data: f32, height: parsed.height, width: parsed.width };
      }

      if (!loaded || !loaded.data) return null;

      let grid_data = loaded.data;
      let grid_obj = {
        data: grid_data,
        getLandKm2: (arg0_idx) => {
          let v = grid_data[arg0_idx];
          return (v > 0 && Number.isFinite(v)) ? v : 0;
        },
        height: loaded.height,
        isGlaciated: (arg0_idx) => grid_data[arg0_idx] < 0,
        isHabitable: (arg0_idx) => grid_data[arg0_idx] > 0,
        path: raster_path,
        width: loaded.width,
        year: yr
      };

      if (!bypass_cache) {
        this._land_area_lru.set(raster_path, grid_obj);
        while (this._land_area_lru.size > max_entries) {
          let oldest_key = this._land_area_lru.keys().next().value;
          this._land_area_lru.delete(oldest_key);
        }
      }

      //Return statement
      return grid_obj;
    }
  };
}
