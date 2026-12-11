//Initialise functions
{
  let fs = global.fs || require("fs");
  let path = global.path || require("path");

  /**
   * Canonical Late (Short) Polynesian, Remote Oceanian, and North Atlantic settlement arrival chronology
   * (`Iceland >= 870 AD`, `Faroes >= 400 AD`, `New Zealand >= 1250 AD`, `Chathams >= 1450 AD`,
   * `Hawai'i >= 1150 AD`, `Rapa Nui >= 1200 AD`, `Central East Polynesia >= 1025-1100 AD`,
   * `Samoa >= -850 BC`, `Tonga >= -900 BC`, `Fiji >= -1050 BC`).
   *
   * @class ViscountIslandChronology
   */
  global.ViscountIslandChronology = class {
    static SENTINEL_UNSET = -32000;


    /**
     * Builds or retrieves a cached `Int16Array(width*height)` storing the minimum empirical settlement
     * arrival year for every pixel belonging to a late-settled archipelago (`-32000` elsewhere).
     * @alias ViscountIslandChronology.getPixelArrivalYearGrid
     *
     * @param {number} [arg0_width=4320]
     * @param {number} [arg1_height=2160]
     *
     * @returns {Int16Array}
     */
    static getPixelArrivalYearGrid (arg0_width, arg1_height) {
      //Convert from parameters
      let height = (arg1_height !== undefined) ? Number(arg1_height) : 2160;
      let width = (arg0_width !== undefined) ? Number(arg0_width) : 4320;

      //Declare local instance variables
      let cache_key = `${width}x${height}`;
      if (!global._viscount_island_arrival_cache) global._viscount_island_arrival_cache = {};

      //Guard clauses
      if (global._viscount_island_arrival_cache[cache_key])
        return global._viscount_island_arrival_cache[cache_key];

      //Declare local instance variables (grid build)
      let dlat = 180.0/height;
      let dlon = 360.0/width;
      let grid = new Int16Array(width*height);

      //Function body
      grid.fill(this.SENTINEL_UNSET);
      for (let r = 0; r < height; r++) {
        let lat = 90.0 - (r + 0.5)*dlat;
        let in_lat_band = (
          (lat >= 61.0 && lat <= 67.0) ||
          (lat >= 13.0 && lat <= 28.8) ||
          (lat >= -48.2 && lat <= 15.2)
        );
        if (!in_lat_band) continue;

        let ro = r*width;
        for (let c = 0; c < width; c++) {
          let lon = -180.0 + (c + 0.5)*dlon;
          let ay = this.resolveArrivalYear(lat, lon, "");
          if (ay !== null) grid[ro + c] = ay;
        }
      }
      global._viscount_island_arrival_cache[cache_key] = grid;

      //Return statement
      return grid;
    }


    /**
     * Returns `true` when pixel index `arg0_idx` lies inside a gated island prior to its empirical arrival year.
     * @alias ViscountIslandChronology.isPreArrivalPixel
     *
     * @param {number} arg0_idx
     * @param {number} arg1_year
     * @param {number} [arg2_width=4320]
     * @param {number} [arg3_height=2160]
     *
     * @returns {boolean}
     */
    static isPreArrivalPixel (arg0_idx, arg1_year, arg2_width, arg3_height) {
      //Convert from parameters
      let height = (arg3_height !== undefined) ? Number(arg3_height) : 2160;
      let idx = Number(arg0_idx);
      let width = (arg2_width !== undefined) ? Number(arg2_width) : 4320;
      let yr = Number(arg1_year);

      //Guard clauses
      if (!Number.isFinite(idx) || idx < 0 || !Number.isFinite(yr)) return false;

      //Declare local instance variables
      let grid = this.getPixelArrivalYearGrid(width, height);
      if (idx >= grid.length) return false;
      let ay = grid[idx];

      //Return statement
      return (ay > -30000 && yr < ay);
    }


    /**
     * Returns a smooth raised-cosine settlement arrival ramp weight `[0, 1]` across `[ay - 100, ay + 100]`
     * (1.0 outside late-settled archipelagos) so island pop-ins never appear as single-frame binary toggles.
     * @alias ViscountIslandChronology.getArrivalRampWeight
     *
     * @param {number} arg0_idx
     * @param {number} arg1_year
     * @param {number} [arg2_width=4320]
     * @param {number} [arg3_height=2160]
     *
     * @returns {number}
     */
    static getArrivalRampWeight (arg0_idx, arg1_year, arg2_width, arg3_height) {
      //Convert from parameters
      let height = (arg3_height !== undefined) ? Number(arg3_height) : 2160;
      let idx = Number(arg0_idx);
      let width = (arg2_width !== undefined) ? Number(arg2_width) : 4320;
      let yr = Number(arg1_year);

      //Guard clauses
      if (!Number.isFinite(idx) || idx < 0 || !Number.isFinite(yr)) return 1.0;

      //Declare local instance variables
      let grid = this.getPixelArrivalYearGrid(width, height);
      if (idx >= grid.length) return 1.0;
      let ay = grid[idx];

      //Return statement
      if (ay <= -30000) return 1.0;
      if (yr <= ay - 100) return 0.0;
      if (yr >= ay + 100) return 1.0;
      let u = Math.max(0.0, Math.min(1.0, (yr - (ay - 100))/200.0));
      return 0.5*(1.0 - Math.cos(Math.PI*u));
    }


    /**
     * Resolves the empirical archaeological settlement arrival year (`AD`, negative for `BC`) for a coordinate
     * and optional country label, or `null` if outside late-settled North Atlantic / Remote Oceanic islands.
     * Evaluation order ensures sub-archipelago boundaries (e.g. Chathams before NZ, Samoa before Cooks).
     * @alias ViscountIslandChronology.resolveArrivalYear
     *
     * @param {number} arg0_lat
     * @param {number} arg1_lon
     * @param {string} [arg2_country]
     *
     * @returns {number|null}
     */
    static resolveArrivalYear (arg0_lat, arg1_lon, arg2_country) {
      //Convert from parameters
      let ctry = String(arg2_country || "").trim().toLowerCase();
      let lat = Number(arg0_lat);
      let lon = Number(arg1_lon);

      //Guard clauses
      if (!Number.isFinite(lat) || !Number.isFinite(lon)) return null;

      //Function body (strict evaluation order)
      //1. Iceland (Landnám c. 870-874 AD; never 800 AD or earlier)
      if (ctry === "iceland" || (lat >= 63.1 && lat <= 66.8 && lon >= -24.8 && lon <= -13.2))
        return 870;
      //2. Faroe Islands (c. 400 AD palaeoecological sheep/barley horizon)
      if (ctry === "faroe islands" || (lat >= 61.2 && lat <= 62.5 && lon >= -7.9 && lon <= -6.0))
        return 400;
      //3. Chatham Islands (Rēkohu c. 1450 AD; must precede mainland New Zealand)
      if (lat >= -44.6 && lat <= -43.4 && (lon <= -175.5 || lon >= 179.0))
        return 1450;
      //4. New Zealand & Kermadec/Auckland/Norfolk (Wilmshurst et al. 2011 c. 1250-1280 AD; 0 through 1200)
      if (ctry === "new zealand" || (lat >= -48.0 && lat <= -29.0 && lon >= 165.5 && lon <= 179.0))
        return 1250;
      //5. Rapa Nui & Pitcairn (Late Chronology c. 1200 AD; 0 through 1100)
      if (
        ctry === "pitcairn islands" ||
        ctry === "pitcairn" ||
        (lat >= -28.0 && lat <= -26.0 && lon >= -110.5 && lon <= -108.5) ||
        (lat >= -25.5 && lat <= -23.5 && lon >= -131.5 && lon <= -124.0)
      )
        return 1200;
      //6. Hawai'i & Line Islands (Athens et al. 2014 Late Chronology c. 1150 AD; 0 through 1100)
      if (
        ctry === "hawaii" ||
        (lat >= 18.5 && lat <= 28.6 && lon >= -178.5 && lon <= -154.5) ||
        (lat >= -4.5 && lat <= 6.5 && lon >= -162.5 && lon <= -150.0)
      )
        return 1150;
      //7. Austral Islands (c. 1100 AD; must precede Tuamotu-Gambier)
      if (lat >= -28.0 && lat <= -21.5 && lon >= -155.5 && lon <= -143.5)
        return 1100;
      //8. Society Islands (Tahiti/Mo'orea/Leewards c. 1025 AD)
      if (lat >= -18.6 && lat <= -15.5 && lon >= -155.0 && lon <= -148.5)
        return 1025;
      //9. Marquesas Islands (c. 1050 AD)
      if (lat >= -11.0 && lat <= -7.5 && lon >= -141.5 && lon <= -138.0)
        return 1050;
      //10. Tuamotu & Gambier Islands (c. 1050 AD)
      if (lat >= -24.0 && lat <= -13.5 && lon >= -148.5 && lon <= -134.0)
        return 1050;
      //11. Samoa, American Samoa & Wallis-Futuna (c. -850 BC; must precede Cook Islands)
      if (
        ctry === "samoa" ||
        ctry === "american samoa" ||
        ctry === "wallis and futuna" ||
        (lat >= -15.0 && lat <= -12.8 && lon >= -178.5 && lon <= -169.0)
      )
        return -850;
      //12. Cook Islands & Niue (c. 1050 AD)
      if (
        ctry === "cook islands" ||
        ctry === "niue" ||
        (lat >= -22.5 && lat <= -8.5 && lon >= -170.2 && lon <= -156.5)
      )
        return 1050;
      //13. Tuvalu & Tokelau (c. 800 AD)
      if (
        ctry === "tuvalu" ||
        ctry === "tokelau" ||
        (lat >= -11.0 && lat <= -5.0 && lon >= 175.5 && lon <= 180.0) ||
        (lat >= -10.0 && lat <= -8.0 && lon >= -173.0 && lon <= -170.5)
      )
        return 800;
      //14. Tonga (Burley et al. 2012/2015 Lapita arrival c. -900 BC)
      if (ctry === "tonga" || (lat >= -22.5 && lat <= -15.0 && lon >= -176.5 && lon <= -173.0))
        return -900;
      //15. Fiji & Rotuma (c. -1050 BC; 0 at -2000 BC)
      if (ctry === "fiji" || (lat >= -21.5 && lat <= -12.0 && (lon >= 176.0 || lon <= -178.0)))
        return -1050;
      //16. Vanuatu (c. -1100 BC)
      if (ctry === "vanuatu" || (lat >= -20.6 && lat <= -13.0 && lon >= 166.0 && lon <= 170.5))
        return -1100;
      //17. New Caledonia & Loyalty Islands (c. -1100 BC)
      if (ctry === "new caledonia" || (lat >= -23.0 && lat <= -19.0 && lon >= 163.0 && lon <= 168.5))
        return -1100;
      //18. Temotu / Santa Cruz Islands (c. -1100 BC)
      if (lat >= -12.5 && lat <= -9.5 && lon >= 165.0 && lon <= 170.5)
        return -1100;
      //19. Mariana Islands (c. -1500 BC)
      if (
        ctry === "guam" ||
        ctry === "northern mariana islands" ||
        (lat >= 13.0 && lat <= 21.0 && lon >= 144.0 && lon <= 146.5)
      )
        return -1500;
      //20. Western Carolines — Palau & Yap (c. -1100 BC)
      if (ctry === "palau" || (lat >= 2.5 && lat <= 10.5 && lon >= 131.0 && lon <= 141.0))
        return -1100;
      //21. Central/Eastern Carolines — Chuuk, Pohnpei, Kosrae (c. -100 BC)
      if (lat >= 0.5 && lat <= 10.5 && lon >= 141.0 && lon <= 164.0)
        return -100;
      //22. Marshall Islands (c. -100 BC)
      if (ctry === "marshall islands" || (lat >= 4.0 && lat <= 15.0 && lon >= 164.0 && lon <= 173.0))
        return -100;
      //23. Gilbert Islands & Nauru (c. -100 BC)
      if (
        ctry === "kiribati" ||
        ctry === "nauru" ||
        (lat >= -4.0 && lat <= 4.0 && lon >= 166.0 && lon <= 178.0)
      )
        return -100;

      //Return statement
      return null;
    }
  };
}

if (typeof module !== "undefined" && module.exports)
  module.exports = { ViscountIslandChronology: global.ViscountIslandChronology };
