//Import modules
let fs = global.fs || require("fs");
let path = global.path || require("path");
let { PNG } = global.pngjs || require("pngjs");

//Initialise functions
{
  /**
   * Enforces empirical pre-settlement human arrival chronology across New Zealand, Island Melanesia,
   * Micronesia, and Polynesia AND strict Hollinger `land_area_<year>.png > 0` inland-water masking
   * across all `AUSTRAL` kriged and benchmark population rasters.
   *
   * @class AustralTemporalAndWaterMask
   */
  global.AustralTemporalAndWaterMask = class {
    static HOLLINGER_REL = "histmap/1.data_raw/landuse_Hollinger/landarea/3.rasters";
    static PLEISTOCENE_ARRIVAL = -999999;

    //Attested settlement arrival thresholds (years AD, negative = BC) — Late (Short) Polynesian & Remote Oceanian chronology
    static SUBREGION_ARRIVAL_YEARS = {
      austral_islands: 1100,
      central_eastern_carolines: -100,
      cook_islands_niue: 1050,
      fiji_rotuma: -1050,
      gilbert_islands_nauru: -100,
      main_solomons: -999999,
      mariana_islands: -1500,
      marquesas_islands: 1050,
      marshall_islands: -100,
      new_caledonia_loyalty: -1100,
      rapa_nui_pitcairn: 1200,
      samoa_wallis_futuna: -850,
      society_islands: 1025,
      temotu_santa_cruz: -1100,
      tonga: -900,
      tuamotu_gambier: 1050,
      tuvalu_tokelau: 800,
      vanuatu: -1100,
      western_carolines_palau_yap: -1100
    };


    /**
     * Applies pre-settlement chronological gating and Hollinger `land_area > 0` masking to a valid-cell field.
     * @alias AustralTemporalAndWaterMask.applyMaskToField
     *
     * @param {Object} arg0_mask_data
     * @param {Float32Array} arg1_field
     * @param {number} arg2_year
     * @param {Object} [arg3_options]
     *
     * @returns {{ masked_settlement_px: number, masked_water_px: number }}
     */
    static applyMaskToField (arg0_mask_data, arg1_field, arg2_year, arg3_options) {
      //Convert from parameters
      let field = arg1_field;
      let mask_data = arg0_mask_data;
      let options = arg3_options || {};
      let year = Number(arg2_year);

      //Guard clauses
      if (!mask_data || !field) return { masked_settlement_px: 0, masked_water_px: 0 };

      //Declare local instance variables
      let arrival_years = options.arrival_years || this.buildArrivalYearGrid(mask_data, options.project_root);
      let la_yr = this.loadHollingerLandAreaForYear(mask_data, year, options.project_root, options.hollinger_cache);
      let masked_settlement_px = 0;
      let masked_water_px = 0;
      let n_valid = Math.min(field.length, mask_data.valid_cell_count);

      //Function body
      for (let v = 0; v < n_valid; v++) {
        if (field[v] <= 0) continue;
        if (arrival_years && Number.isFinite(year) && year < arrival_years[v]) {
          field[v] = 0;
          masked_settlement_px++;
          continue;
        }
        if (la_yr && la_yr[v] <= 0) {
          field[v] = 0;
          masked_water_px++;
        }
      }

      //Return statement
      return { masked_settlement_px: masked_settlement_px, masked_water_px: masked_water_px };
    }


    /**
     * Builds an `Int32Array(valid_cell_count)` mapping each AUSTRAL domain pixel (and Pleistocene shelf)
     * to its empirical archaeological arrival year from AUSTRAL's precolonial chapter areal masks.
     * @alias AustralTemporalAndWaterMask.buildArrivalYearGrid
     *
     * @param {Object} arg0_mask_data
     * @param {string} [arg1_project_root]
     *
     * @returns {Int32Array}
     */
    static buildArrivalYearGrid (arg0_mask_data, arg1_project_root) {
      //Convert from parameters
      let mask_data = arg0_mask_data;
      let root_dir = arg1_project_root || (mask_data && mask_data.project_root) || path.resolve(__dirname, "../../../../../..");

      //Declare local instance variables
      let austral_dir = path.join(root_dir, "histmap/1.data_raw/population_regional/AUSTRAL");
      let h = mask_data.grid_height || 2160;
      let n_valid = mask_data.valid_cell_count;
      let p2v = mask_data.pixel_to_valid_idx;
      let v_idx = mask_data.valid_indices;
      let w = mask_data.grid_width || 4320;
      let arrival = new Int32Array(n_valid);
      let assigned = new Uint8Array(n_valid);

      //Function body
      arrival.fill(this.PLEISTOCENE_ARRIVAL);

      let paintStaticMask = (arg0_mask_rel, arg1_year) => {
        let mp = path.join(austral_dir, arg0_mask_rel);

        if (!fs.existsSync(mp)) return;
        let png = PNG.sync.read(fs.readFileSync(mp));

        for (let v = 0; v < n_valid; v++) {
          let p4 = v_idx[v]*4;

          if (png.data[p4 + 3] > 0 && (png.data[p4] | png.data[p4 + 1] | png.data[p4 + 2]) !== 0) {
            arrival[v] = arg1_year;
            assigned[v] = 1;
          }
        }
      };

      let paintRgbSubregionMask = (arg0_mask_rel, arg1_json_rel, arg2_default_year) => {
        let jp = path.join(austral_dir, arg1_json_rel);
        let mp = path.join(austral_dir, arg0_mask_rel);

        if (!fs.existsSync(mp) || !fs.existsSync(jp)) return;
        let cfg = this.parseJsonOrJson5(fs.readFileSync(jp, "utf8"));
        let png = PNG.sync.read(fs.readFileSync(mp));
        let rgb_to_year = new Map();
        let regions = Array.isArray(cfg.regions) ? cfg.regions : [];

        for (let i = 0; i < regions.length; i++) {
          let r = regions[i];

          if (!Array.isArray(r.rgb) || r.rgb.length < 3) continue;
          let key = (Number(r.rgb[0]) << 16) | (Number(r.rgb[1]) << 8) | Number(r.rgb[2]);
          let yr = (this.SUBREGION_ARRIVAL_YEARS[r.id] !== undefined) ? this.SUBREGION_ARRIVAL_YEARS[r.id] : arg2_default_year;

          rgb_to_year.set(key, yr);
        }

        for (let v = 0; v < n_valid; v++) {
          let p4 = v_idx[v]*4;

          if (png.data[p4 + 3] === 0) continue;
          let rgb_k = (png.data[p4] << 16) | (png.data[p4 + 1] << 8) | png.data[p4 + 2];

          if (rgb_k === 0) continue;
          arrival[v] = rgb_to_year.has(rgb_k) ? rgb_to_year.get(rgb_k) : arg2_default_year;
          assigned[v] = 1;
        }
      };

      //1. Paint exact precolonial masks in chronological/regional precedence
      paintStaticMask("1.precolonial/1.pre_1788_australia/pre_1788_australia_areal_mask.png", this.PLEISTOCENE_ARRIVAL);
      paintStaticMask("1.precolonial/2.precolonial_new_guinea/precolonial_new_guinea_areal_mask.png", this.PLEISTOCENE_ARRIVAL);
      paintRgbSubregionMask(
        "1.precolonial/3.precolonial_melanesia_micro/precolonial_melanesia_micro_areal_mask.png",
        "1.precolonial/3.precolonial_melanesia_micro/precolonial_melanesia_micro.json5",
        -1100
      );
      paintRgbSubregionMask(
        "1.precolonial/4.precolonial_polynesia/precolonial_polynesia_areal_mask.png",
        "1.precolonial/4.precolonial_polynesia/precolonial_polynesia.json5",
        -900
      );
      paintStaticMask("1.precolonial/5.pre_european_new_zealand/pre_european_new_zealand_areal_mask.png", 1250);

      //2. Fill any offshore NZ/island slivers using colonial areal masks where precolonial mask left coastal pixels unpainted
      let fillUnassignedFromMask = (arg0_mask_rel, arg1_year) => {
        let mp = path.join(austral_dir, arg0_mask_rel);

        if (!fs.existsSync(mp)) return;
        let png = PNG.sync.read(fs.readFileSync(mp));

        for (let v = 0; v < n_valid; v++) {
          if (assigned[v] === 1) continue;
          let p4 = v_idx[v]*4;

          if (png.data[p4 + 3] > 0 && (png.data[p4] | png.data[p4 + 1] | png.data[p4 + 2]) !== 0) {
            arrival[v] = arg1_year;
            assigned[v] = 1;
          }
        }
      };

      fillUnassignedFromMask("2.colonial/2.colonial_new_zealand/colonial_new_zealand_areal_mask.png", 1250);
      fillUnassignedFromMask("2.colonial/4.colonial_island_melanesia/colonial_island_melanesia_areal_mask.png", -1100);
      fillUnassignedFromMask("2.colonial/5.colonial_micronesia/colonial_micronesia_areal_mask.png", -1500);
      fillUnassignedFromMask("2.colonial/6.colonial_polynesia/colonial_polynesia_areal_mask.png", -900);
      fillUnassignedFromMask("2.colonial/1.colonial_australia/colonial_australia_areal_mask.png", this.PLEISTOCENE_ARRIVAL);
      fillUnassignedFromMask("2.colonial/3.colonial_new_guinea/colonial_new_guinea_areal_mask.png", this.PLEISTOCENE_ARRIVAL);

      //3. Propagate labels onto connected Hollinger palaeocoastline shelf & coastal slivers via 8-neighbour BFS on valid_indices
      let queue = [];
      let dirs = [[-1, 0], [1, 0], [0, -1], [0, 1], [-1, -1], [-1, 1], [1, -1], [1, 1]];

      for (let v = 0; v < n_valid; v++)
        if (assigned[v] === 1) queue.push(v);

      for (let q_head = 0; q_head < queue.length; q_head++) {
        let curr = queue[q_head];
        let gidx = v_idx[curr];
        let r = Math.floor(gidx/w);
        let c = gidx % w;

        for (let d = 0; d < dirs.length; d++) {
          let nr = r + dirs[d][0];

          if (nr < 0 || nr >= h) continue;
          let nc = (c + dirs[d][1] + w) % w;
          let nv = p2v[nr*w + nc];

          if (nv >= 0 && assigned[nv] === 0) {
            arrival[nv] = arrival[curr];
            assigned[nv] = 1;
            queue.push(nv);
          }
        }
      }

      //4. Enforce c. 1450 AD settlement floor on Chatham Islands (Rēkohu)
      let dlat = 180.0/h;
      let dlon = 360.0/w;

      for (let v = 0; v < n_valid; v++) {
        let gidx = v_idx[v];
        let lat = 90.0 - (Math.floor(gidx/w) + 0.5)*dlat;
        let lon = -180.0 + ((gidx % w) + 0.5)*dlon;

        if (lat >= -44.6 && lat <= -43.4 && (lon <= -175.5 || lon >= 179.0))
          arrival[v] = 1450;
      }

      //Return statement
      return arrival;
    }


    /**
     * Loads the sorted list of available Hollinger `land_area_<year>.png` snapshot years.
     * @alias AustralTemporalAndWaterMask.getHollingerYears
     *
     * @param {string} arg0_project_root
     *
     * @returns {Array<number>}
     */
    static getHollingerYears (arg0_project_root) {
      //Convert from parameters
      let root_dir = arg0_project_root || path.resolve(__dirname, "../../../../../..");

      //Declare local instance variables
      let rdir = path.join(root_dir, this.HOLLINGER_REL);
      let yrs = [];

      //Guard clauses
      if (!fs.existsSync(rdir)) return yrs;

      //Function body
      let files = fs.readdirSync(rdir);

      for (let i = 0; i < files.length; i++) {
        let m = files[i].match(/^land_area_(-?\d+)\.png$/);

        if (m) yrs.push(parseInt(m[1], 10));
      }
      yrs.sort(function (arg0_a, arg1_b) { return arg0_a - arg1_b; });

      //Return statement
      return yrs;
    }


    /**
     * Loads Hollinger land area (km2) onto `mask_data.valid_indices` for the nearest snapshot year to `arg1_year`,
     * strictly returning `0` on submerged inland lakes and open water (without falling back to HYDE static land area).
     * @alias AustralTemporalAndWaterMask.loadHollingerLandAreaForYear
     *
     * @param {Object} arg0_mask_data
     * @param {number} arg1_year
     * @param {string} [arg2_project_root]
     * @param {Map} [arg3_cache]
     *
     * @returns {Float32Array|null}
     */
    static loadHollingerLandAreaForYear (arg0_mask_data, arg1_year, arg2_project_root, arg3_cache) {
      //Convert from parameters
      let cache = arg3_cache || null;
      let mask_data = arg0_mask_data;
      let root_dir = arg2_project_root || (mask_data && mask_data.project_root) || path.resolve(__dirname, "../../../../../..");
      let yr = Number.isFinite(Number(arg1_year)) ? Number(arg1_year) : 1500;

      //Guard clauses
      if (!mask_data || !mask_data.valid_indices) return null;

      //Declare local instance variables
      let yrs = (cache && cache._hollinger_yrs) ? cache._hollinger_yrs : this.getHollingerYears(root_dir);

      if (cache && !cache._hollinger_yrs) cache._hollinger_yrs = yrs;
      if (!yrs || yrs.length === 0) return null;

      let best = yrs[0];
      let best_d = Math.abs(yrs[0] - yr);

      //Function body
      for (let i = 1; i < yrs.length; i++) {
        let d = Math.abs(yrs[i] - yr);

        if (d < best_d) {
          best_d = d;
          best = yrs[i];
        }
      }
      let ckey = `strict_holl_${best}`;

      if (cache && cache.has(ckey)) return cache.get(ckey);
      let fp = path.join(root_dir, this.HOLLINGER_REL, `land_area_${best}.png`);

      if (!fs.existsSync(fp)) return null;
      let png = PNG.sync.read(fs.readFileSync(fp));
      let dv = new DataView(png.data.buffer, png.data.byteOffset, png.data.byteLength);
      let n_valid = mask_data.valid_cell_count;
      let out = new Float32Array(n_valid);
      let v_idx = mask_data.valid_indices;

      for (let i = 0; i < n_valid; i++) {
        let p4 = v_idx[i]*4;

        if ((png.data[p4] | png.data[p4 + 1] | png.data[p4 + 2] | png.data[p4 + 3]) === 0) continue;
        let val = dv.getFloat32(p4, false);

        if (Number.isFinite(val) && val > 0) out[i] = val;
      }
      if (cache) {
        if (cache.size >= 8) {
          let fk = cache.keys().next().value;

          cache.delete(fk);
        }
        cache.set(ckey, out);
      }

      //Return statement
      return out;
    }


    /**
     * Parses a JSON or comment-bearing JSON5 file safely.
     * @alias AustralTemporalAndWaterMask.parseJsonOrJson5
     *
     * @param {string} arg0_text
     *
     * @returns {Object}
     */
    static parseJsonOrJson5 (arg0_text) {
      //Convert from parameters
      let raw = String(arg0_text || "");

      //Function body
      if (global.JSON5) return global.JSON5.parse(raw);
      try {
        let j5 = require("json5");

        return j5.parse(raw);
      } catch (e) {
        let cleaned = raw.replace(/\/\/.*$/gm, "").replace(/\/\*[\s\S]*?\*\//g, "").replace(/,(\s*[}\]])/g, "$1");

        //Return statement
        return JSON.parse(cleaned);
      }
    }
  };
}

if (typeof module !== "undefined" && module.exports)
  module.exports = { AustralTemporalAndWaterMask: global.AustralTemporalAndWaterMask };
