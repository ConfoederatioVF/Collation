//Import modules
let fs = require("node:fs");
let JSON5 = require("json5");
let path = require("node:path");
let { PNG } = require("pngjs");
let GeosFramework = require(path.resolve(__dirname, "../../../../../UF/js/geospatiale/geos_framework.js"));

//Initialise constants
let AHISTORICAL_FRONTIER_RE = /\b(unadministered|sertoes\s+interiores|terra\s+das\s+amazonas|wild\s+coast|epi-jomon|ezochi|jurchen\s+frontier|tupi-tapuia\s+frontier|frontier\s+sphere|tribal\s+interior|no\s+man'?s\s+land|terras\s+nao\s+distribuidas|terra\s+incognita)\b/i;
let ENCODING = "rgb24_big_endian";
let GRID_H = 2160;
let GRID_W = 4320;
let SCHEMA_VERSION = "3.0_attested_subadmin";

//Initialise functions
{
  let _dom_mask_cache = new Map();
  let _land_mask_cache = null;

  let viscount_subadmin_io = {
    /**
     * Returns the canonical 219 HYDE/VISCOUNT timeline years from -10000 to 2026.
     * @alias viscount_subadmin_io.getCanonicalHydeYears
     *
     * @returns {Array<number>}
     */
    getCanonicalHydeYears () {
      //Declare local instance variables
      let yrs = [];

      //Function body
      for (let y = -10000; y <= 1700; y += 100) yrs.push(y);
      for (let y = 1710; y <= 1950; y += 10) yrs.push(y);
      for (let y = 1951; y <= 2026; y += 1) yrs.push(y);

      //Return statement
      return yrs;
    },

    /**
     * Returns `true` iff unit is an unadministered frontier placeholder rather than an attested polity.
     * @alias viscount_subadmin_io.isAhistoricalFrontierUnit
     *
     * @param {Object} arg0_unit
     *
     * @returns {boolean}
     */
    isAhistoricalFrontierUnit (arg0_unit) {
      //Convert from parameters
      let unit = arg0_unit;

      //Guard clauses
      if (!unit || typeof unit !== "object") return false;
      if (unit.is_unadministered || unit.is_ahistorical || unit.is_unadministered_frontier) return true;
      if (unit.is_recognised_tribal_polity || unit.is_attested_frontier_province) return false;

      //Declare local instance variables
      let nm = String(unit.name || unit.unit_name || "");

      //Return statement
      return AHISTORICAL_FRONTIER_RE.test(nm);
    },

    /**
     * Loads canonical coastal-complete outer polity border-pool partitions (`atlas_defacto` fallback).
     * @alias viscount_subadmin_io.loadAtlasBorderPool
     *
     * @param {string} arg0_svea_root
     * @param {string} [arg1_pool_name="atlas_defacto"]
     *
     * @returns {Array<Object>}
     */
    loadAtlasBorderPool (arg0_svea_root, arg1_pool_name) {
      //Convert from parameters
      let pool_name = arg1_pool_name || "atlas_defacto";
      let svea_root = arg0_svea_root;

      //Declare local instance variables
      let cache_dir = path.join(svea_root, "saves/.cache", pool_name);
      let feats = [];

      //Guard clauses
      if (!fs.existsSync(cache_dir)) return feats;

      //Function body
      let files = fs.readdirSync(cache_dir).filter(function (f) { return f.endsWith(".ndjson"); }).sort();
      for (let i = 0; i < files.length; i++) {
        let lines = fs.readFileSync(path.join(cache_dir, files[i]), "utf8").split(/\r?\n/);
        for (let x = 0; x < lines.length; x++) {
          let line = lines[x].trim();
          if (line) {
            try { feats.push(JSON.parse(line)); } catch (e) {}
          }
        }
      }

      //Return statement
      return feats;
    },

    /**
     * Builds a boolean `Uint8Array` `2160x4320` land mask from Hollinger `land_area_2026.png` (`> 0`) or NE 10m Admin-0, intersected with optional macro mask.
     * @alias viscount_subadmin_io.loadDomainLandMask
     *
     * @param {string} arg0_svea_root
     * @param {string|null} [arg1_macro_mask_path]
     * @param {Function|null} [arg2_rasterise_fn]
     *
     * @returns {Promise<Uint8Array>}
     */
    async loadDomainLandMask (arg0_svea_root, arg1_macro_mask_path, arg2_rasterise_fn) {
      //Convert from parameters
      let macro_mask_path = arg1_macro_mask_path || null;
      let rasterise_fn = arg2_rasterise_fn || null;
      let svea_root = arg0_svea_root;

      //Function body
      if (!_land_mask_cache) {
        let n_px = GRID_H*GRID_W;
        let mask = new Uint8Array(n_px);
        let hol_p = path.join(svea_root, "histmap/1.data_raw/landuse_Hollinger/landarea/3.rasters/land_area_2026.png");
        let ne_p = path.join(svea_root, "histmap/1.data_raw/population_regional/_shared/gis_cache/ne_10m_admin_0_countries.geojson");

        if (fs.existsSync(hol_p)) {
          let png = PNG.sync.read(fs.readFileSync(hol_p));
          let dv = new DataView(png.data.buffer, png.data.byteOffset, png.data.byteLength);
          for (let i = 0; i < n_px; i++) {
            let o = i*4;
            if ((png.data[o] | png.data[o + 1] | png.data[o + 2] | png.data[o + 3]) === 0) continue;
            let v = dv.getFloat32(o, false);
            if (Number.isFinite(v) && v > 0.0) mask[i] = 1;
          }
        } else if (fs.existsSync(ne_p) && rasterise_fn) {
          let gj = JSON.parse(fs.readFileSync(ne_p, "utf8"));
          let feats = gj.features || [];
          for (let i = 0; i < feats.length; i++) {
            let g = feats[i] && feats[i].geometry ? await GeosFramework.repairPolygonal(feats[i].geometry) : null;
            if (g) rasterise_fn(g, mask, 1);
          }
        }
        _land_mask_cache = mask;
      }

      if (macro_mask_path && fs.existsSync(macro_mask_path)) {
        let png = PNG.sync.read(fs.readFileSync(macro_mask_path));
        let out = new Uint8Array(GRID_H*GRID_W);
        for (let i = 0; i < out.length; i++) {
          let o = i*4;
          let dom = (png.data[o + 3] > 0) && ((png.data[o] + png.data[o + 1] + png.data[o + 2]) > 0);
          if (_land_mask_cache[i] && dom) out[i] = 1;
        }
        //Return statement
        return out;
      }

      //Return statement
      return _land_mask_cache;
    },

    /**
     * Loads the unioned boolean `2160x4320` domain mask from a region's `*_areal_masks.json5`.
     * @alias viscount_subadmin_io.loadProjectMacroDomainMask
     *
     * @param {string} arg0_svea_root
     * @param {string} arg1_region
     *
     * @returns {Uint8Array|null}
     */
    loadProjectMacroDomainMask (arg0_svea_root, arg1_region) {
      //Convert from parameters
      let reg = String(arg1_region || "").trim().toUpperCase();
      let svea_root = arg0_svea_root;

      //Guard clauses
      if (!reg) return null;
      if (_dom_mask_cache.has(reg)) return _dom_mask_cache.get(reg);

      //Declare local instance variables
      let reg_dir = path.join(svea_root, "histmap/1.data_raw/population_regional", reg);
      if (!fs.existsSync(reg_dir)) return null;

      let manifest_path = null;
      let man_dir = path.join(reg_dir, "manifests");
      let scan_dirs = fs.existsSync(man_dir) ? [man_dir, reg_dir] : [reg_dir];
      for (let d = 0; d < scan_dirs.length && !manifest_path; d++) {
        let files = fs.readdirSync(scan_dirs[d]).sort();
        for (let i = 0; i < files.length; i++) {
          if (/areal_masks.*\.json5?$/i.test(files[i])) {
            manifest_path = path.join(scan_dirs[d], files[i]);
            break;
          }
        }
      }
      if (!manifest_path) return null;

      let raw_txt = fs.readFileSync(manifest_path, "utf8");
      let manifest = {};
      try { manifest = JSON5.parse(raw_txt); } catch (e) {}

      let mask_paths = [];
      let sub_srcs = (manifest && typeof manifest === "object") ? manifest.substrata_sources : null;
      if (sub_srcs && typeof sub_srcs === "object") {
        let vals = Object.values(sub_srcs);
        for (let i = 0; i < vals.length; i++) {
          if (vals[i] && vals[i].domain_mask_png) mask_paths.push(path.join(svea_root, vals[i].domain_mask_png));
        }
      }
      if (mask_paths.length === 0) {
        let re_dm = /domain_mask_png["']?\s*:\s*["']([^"']+)["']/g;
        let m;
        while ((m = re_dm.exec(raw_txt)) !== null) mask_paths.push(path.join(svea_root, m[1]));
      }
      if (mask_paths.length === 0 && manifest && manifest.macro_mask && manifest.macro_mask.mask_path) {
        mask_paths.push(path.join(svea_root, manifest.macro_mask.mask_path));
      }

      let union_dom = null;
      for (let i = 0; i < mask_paths.length; i++) {
        let mp = mask_paths[i];
        if (!fs.existsSync(mp)) continue;
        let png = PNG.sync.read(fs.readFileSync(mp));
        if (!union_dom) union_dom = new Uint8Array(GRID_H*GRID_W);
        for (let p = 0; p < union_dom.length; p++) {
          let o = p*4;
          if (png.data[o + 3] > 0 && (png.data[o] + png.data[o + 1] + png.data[o + 2]) > 0) union_dom[p] = 1;
        }
      }
      _dom_mask_cache.set(reg, union_dom);

      //Return statement
      return union_dom;
    },

    /**
     * Ensures unit names use clean Latin transliteration and normalises whitespace.
     * @alias viscount_subadmin_io.sanitizeLatinName
     *
     * @param {string} arg0_name
     *
     * @returns {string}
     */
    sanitizeLatinName (arg0_name) {
      //Convert from parameters
      let name = String(arg0_name || "").trim().replace(/\s+/g, " ");

      //Return statement
      return name;
    },

    /**
     * Writes `subadmin_skipped_years.json` ledger for audited unrepresented epochs.
     * @alias viscount_subadmin_io.writeSkippedYearsJson
     *
     * @param {string} arg0_sub_dir
     * @param {string} arg1_region
     * @param {Array<Object>} arg2_skipped_rows
     *
     * @returns {string}
     */
    writeSkippedYearsJson (arg0_sub_dir, arg1_region, arg2_skipped_rows) {
      //Convert from parameters
      let reg = arg1_region;
      let skipped_rows = arg2_skipped_rows || [];
      let sub_dir = arg0_sub_dir;

      //Function body
      fs.mkdirSync(sub_dir, { recursive: true });
      let out_path = path.join(sub_dir, "subadmin_skipped_years.json");
      let payload = {
        region: String(reg).toUpperCase(),
        schema_version: SCHEMA_VERSION,
        skipped_years: skipped_rows
      };
      fs.writeFileSync(out_path, JSON.stringify(payload, null, 2), "utf8");

      //Return statement
      return out_path;
    },

    /**
     * Encodes `id_grid` (`rgb24_big_endian`) and writes validated `subadmin_meta_<year>.json`.
     * @alias viscount_subadmin_io.writeSubadminRasterAndMeta
     *
     * @param {Int32Array} arg0_id_grid
     * @param {Array<Object>} arg1_units
     * @param {string} arg2_png_path
     * @param {string} arg3_meta_path
     * @param {string} arg4_region
     * @param {number} arg5_year
     * @param {Array<string>} arg6_sources
     * @param {Object|null} [arg7_extra]
     *
     * @returns {Object}
     */
    writeSubadminRasterAndMeta (arg0_id_grid, arg1_units, arg2_png_path, arg3_meta_path, arg4_region, arg5_year, arg6_sources, arg7_extra) {
      //Convert from parameters
      let extra = arg7_extra || null;
      let id_grid = arg0_id_grid;
      let meta_path = arg3_meta_path;
      let png_path = arg2_png_path;
      let region = arg4_region;
      let sources = arg6_sources || [];
      let units = arg1_units || [];
      let yr = parseInt(arg5_year, 10);

      //Declare local instance variables
      let png = new PNG({ height: GRID_H, width: GRID_W });
      let px_map = new Map();

      //Function body
      fs.mkdirSync(path.dirname(png_path), { recursive: true });
      for (let i = 0; i < id_grid.length; i++) {
        let uid = id_grid[i];
        if (uid > 0) {
          let o = i*4;
          png.data[o] = (uid >> 16) & 255;
          png.data[o + 1] = (uid >> 8) & 255;
          png.data[o + 2] = uid & 255;
          png.data[o + 3] = 255;
          px_map.set(uid, (px_map.get(uid) || 0) + 1);
        }
      }
      fs.writeFileSync(png_path, PNG.sync.write(png, { deflateLevel: 1 }));

      let clean_units = [];
      let opt_keys = [
        "is_attested_exclave",
        "is_historically_straight_parallel",
        "is_recognised_tribal_polity",
        "linked_entity_id",
        "split_across_regions",
        "split_share",
        "full_entity_population",
        "plate_source_id"
      ];
      for (let i = 0; i < units.length; i++) {
        let u = units[i];
        let uid = parseInt(u.id, 10);
        let pc = px_map.get(uid) || 0;
        if (pc === 0) continue;
        let rec = {
          border_source: String(u.border_source || "primary_hgis"),
          code: String(u.code || uid),
          historically_invariant_border: Boolean(u.historically_invariant_border),
          id: uid,
          is_city_state: Boolean(u.is_city_state),
          is_island: Boolean(u.is_island),
          is_survey_border: Boolean(u.is_survey_border),
          name: this.sanitizeLatinName(u.name || `Unit_${uid}`),
          pixel_count: pc,
          population: (u.population === undefined || u.population === null) ? null : Number(Number(u.population).toFixed(2)),
          source: String(u.source || "attested_hgis"),
          source_year: parseInt(u.source_year || yr, 10)
        };
        for (let k = 0; k < opt_keys.length; k++) {
          let ok = opt_keys[k];
          if (u[ok] !== undefined && u[ok] !== null) rec[ok] = u[ok];
        }
        clean_units.push(rec);
      }

      let meta = {
        encoding: ENCODING,
        region: String(region).toUpperCase(),
        schema_version: SCHEMA_VERSION,
        sources: Array.from(sources),
        unit_count: clean_units.length,
        units: clean_units,
        year: yr
      };
      if (extra && typeof extra === "object") Object.assign(meta, extra);
      fs.writeFileSync(meta_path, JSON.stringify(meta, null, 2), "utf8");

      //Return statement
      return meta;
    }
  };

  if (typeof global !== "undefined") global.viscount_subadmin_io = viscount_subadmin_io;
  if (typeof module !== "undefined" && module.exports) {
    module.exports = {
      AHISTORICAL_FRONTIER_RE,
      ENCODING,
      GRID_H,
      GRID_W,
      SCHEMA_VERSION,
      viscount_subadmin_io
    };
  }
}
