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
    static ISO3_ARRIVAL_YEARS = {
      ASM: -850,
      ATA: 2100,
      ATF: 1950,
      BHS: -5050,
      BMU: 1609,
      BVT: 2100,
      COK: 1050,
      CPV: 1460,
      CUB: -5050,
      CYM: 1658,
      DOM: -5050,
      FJI: -1050,
      FLK: 1764,
      FRO: 400,
      FSM: -100,
      GUM: -1500,
      HMD: 2100,
      HTI: -5050,
      IOT: 1786,
      ISL: 870,
      JAM: -5050,
      KIR: -100,
      MDG: 450,
      MHL: -100,
      MNP: -1500,
      MUS: 1638,
      NCL: -1100,
      NIU: 1050,
      NRU: -100,
      NZL: 1250,
      PCN: 1200,
      PLW: -1100,
      PRI: -5050,
      PYF: 1050,
      REU: 1642,
      SGS: 1904,
      SHN: 1502,
      SJM: 1906,
      STP: 1470,
      SYC: 1770,
      TKL: 800,
      TON: -900,
      TUV: 800,
      VUT: -1100,
      WLF: -850,
      WSM: -850
    };


    /**
     * Builds or retrieves a cached `Int16Array(width*height)` storing the minimum empirical settlement
     * arrival year for every pixel belonging to a late-settled archipelago (`-32000` elsewhere),
     * combining canonical sovereign ISO3 island polygons (`geocodes.png`), connected Hollinger exposed
     * palaeoshelf propagation, and archaeological sub-archipelago chronology.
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

      //Stamp canonical sovereign ISO3 late-settled island polygons (including MDG, CUB/HTI/DOM/JAM/PRI/BHS, NCL)
      //and flood-fill onto connected exposed Hollinger palaeoshelves (e.g. northern New Caledonia Belep/Chesterfield reefs)
      if (width === 4320 && height === 2160) {
        let root_dir = (fs.existsSync("./histmap/1.data_raw")) ?
          path.resolve(".") :
          ((typeof __dirname !== "undefined") ? path.resolve(__dirname, "../../..") : process.cwd());
        let geo_png_path = path.join(root_dir, "histmap/1.data_raw/admin_modern/geocodes.png");
        let geo_csv_path = path.join(root_dir, "histmap/1.data_raw/admin_modern/geocodes.csv");
        let png_cls = (global.pngjs && global.pngjs.PNG) ? global.pngjs.PNG : (global.PNG || require("pngjs").PNG);

        if (fs.existsSync(geo_png_path) && fs.existsSync(geo_csv_path)) {
          let csv_lines = fs.readFileSync(geo_csv_path, "utf8").split(/\r?\n/);
          let hdr = (csv_lines.length > 0) ? csv_lines[0].split(";") : [];
          let col_geo = hdr.indexOf("Geocode");
          let col_rgb = hdr.indexOf("Colour");
          let rgb_to_ay = new Map();

          if (col_geo >= 0 && col_rgb >= 0) {
            for (let i = 1; i < csv_lines.length; i++) {
              if (!csv_lines[i]) continue;
              let cols = csv_lines[i].split(";");
              let iso = (cols[col_geo] || "").trim().toUpperCase();
              let rgb_s = (cols[col_rgb] || "").trim();
              let ay_iso = this.ISO3_ARRIVAL_YEARS[iso];

              if (ay_iso === undefined || !rgb_s) continue;
              let parts = rgb_s.split(",");
              if (parts.length < 3) continue;
              let rgb_int = ((parseInt(parts[0], 10) & 255) << 16) | ((parseInt(parts[1], 10) & 255) << 8) | (parseInt(parts[2], 10) & 255);

              rgb_to_ay.set(rgb_int, ay_iso);
            }
          }

          let geo_png = png_cls.sync.read(fs.readFileSync(geo_png_path));
          let iso_seeds = [];

          for (let i = 0; i < width*height; i++) {
            let p4 = i*4;
            if (geo_png.data[p4 + 3] === 0) continue;
            let rgb_int = (geo_png.data[p4] << 16) | (geo_png.data[p4 + 1] << 8) | geo_png.data[p4 + 2];
            let ay_iso = rgb_to_ay.get(rgb_int);

            if (ay_iso !== undefined) {
              if (grid[i] <= -30000) grid[i] = ay_iso;
              iso_seeds.push(i);
            }
          }

          //Propagate arrival years across connected exposed Holocene palaeoshelves (`land_area_-10000 > 0`)
          let la_paleo_path = path.join(root_dir, "histmap/1.data_raw/landuse_Hollinger/landarea/3.rasters/land_area_-10000.png");
          if (iso_seeds.length > 0 && fs.existsSync(la_paleo_path)) {
            let la_png = png_cls.sync.read(fs.readFileSync(la_paleo_path));
            let la_dv = new DataView(la_png.data.buffer, la_png.data.byteOffset, la_png.data.byteLength);
            let is_paleo_land = new Uint8Array(width*height);

            for (let i = 0; i < width*height; i++) {
              let p4 = i*4;
              if ((la_png.data[p4] | la_png.data[p4 + 1] | la_png.data[p4 + 2] | la_png.data[p4 + 3]) === 0) continue;
              let lv = la_dv.getFloat32(p4, false);
              if (Number.isFinite(lv) && lv > 0) is_paleo_land[i] = 1;
            }

            //Allow BFS strictly across contiguous exposed palaeoshelf cells NOT belonging to another non-gated ISO3
            let queue = [];
            let visited = new Uint8Array(width*height);
            for (let k = 0; k < iso_seeds.length; k++) {
              let idx = iso_seeds[k];
              visited[idx] = 1;
              queue.push(idx);
            }

            let head = 0;
            while (head < queue.length) {
              let cur = queue[head++];
              let ay_cur = grid[cur];
              let cr = Math.floor(cur/width);
              let cc = cur % width;

              for (let dr = -1; dr <= 1; dr++) {
                let nr = cr + dr;
                if (nr < 0 || nr >= height) continue;
                let row_off = nr*width;
                for (let dc = -1; dc <= 1; dc++) {
                  if (dr === 0 && dc === 0) continue;
                  let nc = (cc + dc + width) % width;
                  let nb = row_off + nc;
                  if (visited[nb] || is_paleo_land[nb] === 0) continue;
                  //Never cross onto another modern sovereign landmass outside the island set
                  let np4 = nb*4;
                  let nrgb = (geo_png.data[np4 + 3] > 0) ? ((geo_png.data[np4] << 16) | (geo_png.data[np4 + 1] << 8) | geo_png.data[np4 + 2]) : 0;
                  if (nrgb !== 0 && !rgb_to_ay.has(nrgb)) continue;
                  visited[nb] = 1;
                  if (grid[nb] <= -30000) grid[nb] = ay_cur;
                  queue.push(nb);
                }
              }
            }
          }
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
     * Returns a smooth log-domain settlement arrival ramp weight `[0, 1]` across `[ay, ay + 300]`
     * (`0` for `yr < ay`, `1.0` for `yr >= ay + 300` or outside late-settled archipelagos) so island
     * settlement fades progressively from core coastal cells outward without premature onset or binary snaps.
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
      if (yr < ay) return 0.0;
      if (yr >= ay + 300) return 1.0;
      let u = Math.max(0.03, Math.min(1.0, (yr - ay)/300.0));
      let s_cos = 0.5*(1.0 - Math.cos(Math.PI*u));
      return Math.pow(0.015, 1.0 - s_cos);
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
