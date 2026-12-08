//Import modules
let fs = require("node:fs");
let JSON5 = require("json5");
let path = require("node:path");
let { PNG } = require("pngjs");
let GeosFramework = require(path.resolve(__dirname, "../../../../../UF/js/geospatiale/geos_framework.js"));
let { GRID_H, GRID_W, viscount_subadmin_io } = require(path.join(__dirname, "viscount_subadmin_io.js"));
let { viscount_subadmin_utils } = require(path.join(__dirname, "viscount_subadmin_utils.js"));

//Initialise constants
let SVEA_ROOT = path.resolve(__dirname, "../../../../..");
let POP_REG_DIR = path.join(SVEA_ROOT, "histmap/1.data_raw/population_regional");

//Initialise functions
{
  let findManifestPath = function (arg0_reg_dir) {
    let man_dir = path.join(arg0_reg_dir, "manifests");
    let scan = fs.existsSync(man_dir) ? [man_dir, arg0_reg_dir] : [arg0_reg_dir];
    for (let i = 0; i < scan.length; i++) {
      let f = fs.readdirSync(scan[i]).sort().find(function (fn) { return /areal_masks.*\.json5?$/i.test(fn); });
      if (f) return path.join(scan[i], f);
    }
    return null;
  };

  let viscount_areal_mask_engine = {
    /**
     * Reads a binary mask PNG (`alpha > 0` and non-black RGB) into a flat `Uint8Array(2160*4320)`.
     * @alias viscount_areal_mask_engine.readMaskPng
     */
    readMaskPng (arg0_path) {
      let png = PNG.sync.read(fs.readFileSync(arg0_path));
      let mask = new Uint8Array(GRID_H*GRID_W);
      for (let i = 0; i < mask.length; i++) {
        let o = i*4;
        if (png.data[o + 3] > 0 && (png.data[o] + png.data[o + 1] + png.data[o + 2]) > 0) mask[i] = 1;
      }
      //Return statement
      return mask;
    },

    /**
     * Writes an RGB mask PNG from a flat `Uint8Array(2160*4320)` where non-zero entries receive RGB color.
     * @alias viscount_areal_mask_engine.writeMaskPng
     */
    writeMaskPng (arg0_path, arg1_mask, arg2_rgb) {
      let rgb = arg2_rgb || [255, 255, 255];
      let png = new PNG({ height: GRID_H, width: GRID_W });
      for (let i = 0; i < arg1_mask.length; i++) {
        if (!arg1_mask[i]) continue;
        let o = i*4;
        png.data[o] = rgb[0];
        png.data[o + 1] = rgb[1];
        png.data[o + 2] = rgb[2];
        png.data[o + 3] = 255;
      }
      fs.mkdirSync(path.dirname(arg0_path), { recursive: true });
      fs.writeFileSync(arg0_path, PNG.sync.write(png, { deflateLevel: 1 }));
      //Return statement
      return arg0_path;
    },

    /**
     * Rasterises a GeoJSON FeatureCollection of subregions onto a legend-coloured `2160x4320` chapter areal mask PNG.
     * @alias viscount_areal_mask_engine.buildChapterMaskFromSubregions
     */
    async buildChapterMaskFromSubregions (arg0_geojson_path, arg1_out_png, arg2_land_mask, arg3_legend) {
      let gj = JSON.parse(fs.readFileSync(arg0_geojson_path, "utf8"));
      let feats = gj.features || [];
      let legend_by_key = new Map();
      let legend = arg3_legend || [];
      for (let i = 0; i < legend.length; i++) {
        legend_by_key.set(String(legend[i].name || legend[i].key || i), legend[i]);
      }

      let id_grid = new Int32Array(GRID_H*GRID_W);
      let id_to_rgb = new Map();
      for (let i = 0; i < feats.length; i++) {
        let f = feats[i];
        if (!f || !f.geometry) continue;
        let props = f.properties || {};
        let idx_id = i + 1;
        let nm = String(props.name || props.subregion || props.key || idx_id);
        let leg_item = legend_by_key.get(nm) || legend[i] || {};
        let rgb = leg_item.rgb || leg_item.color || props.rgb || [180, (idx_id*67)%220 + 20, (idx_id*131)%220 + 20];
        id_to_rgb.set(idx_id, rgb);
        let g = await GeosFramework.repairPolygonal(f.geometry);
        if (g) viscount_subadmin_utils.rasterisePolygonalIntoMask(g, id_grid, idx_id, arg2_land_mask);
      }

      let png = new PNG({ height: GRID_H, width: GRID_W });
      let non_zero = 0;
      for (let i = 0; i < id_grid.length; i++) {
        let uid = id_grid[i];
        if (uid <= 0) continue;
        let rgb = id_to_rgb.get(uid) || [255, 255, 255];
        let o = i*4;
        png.data[o] = rgb[0];
        png.data[o + 1] = rgb[1];
        png.data[o + 2] = rgb[2];
        png.data[o + 3] = 255;
        non_zero++;
      }
      fs.mkdirSync(path.dirname(arg1_out_png), { recursive: true });
      fs.writeFileSync(arg1_out_png, PNG.sync.write(png, { deflateLevel: 1 }));

      //Return statement
      return { active_pixels: non_zero, features: feats.length, out_png: arg1_out_png };
    },

    /**
     * Verifies and optionally rebuilds missing chapter areal masks for a macroregion against Hollinger land area.
     * @alias viscount_areal_mask_engine.buildRegionArealMasks
     */
    async buildRegionArealMasks (arg0_region, arg1_options) {
      let opts = arg1_options || {};
      let reg = String(arg0_region).toUpperCase();
      let reg_dir = path.join(POP_REG_DIR, reg);
      let manifest_p = findManifestPath(reg_dir);
      if (!manifest_p) throw new Error(`Missing areal_masks manifest for ${reg}`);

      let manifest = JSON5.parse(fs.readFileSync(manifest_p, "utf8"));
      let dom_mask = viscount_subadmin_io.loadProjectMacroDomainMask(SVEA_ROOT, reg);
      let land_mask = await viscount_subadmin_io.loadDomainLandMask(SVEA_ROOT);
      let combined_land = new Uint8Array(GRID_H*GRID_W);
      for (let i = 0; i < combined_land.length; i++) {
        if (land_mask[i] && (!dom_mask || dom_mask[i])) combined_land[i] = 1;
      }

      let chs = manifest.chapters || manifest.masks || [];
      let ch_list = Array.isArray(chs) ? chs : Object.values(chs);
      let built = 0;
      let verified = 0;

      for (let i = 0; i < ch_list.length; i++) {
        let entry = ch_list[i];
        let mask_rel = entry.areal_mask_png || entry.mask_path || entry.png_path;
        let sub_rel = entry.subregions_geojson || entry.geojson_path;
        let mask_abs = mask_rel ? path.join(SVEA_ROOT, mask_rel) : null;
        if (sub_rel && mask_abs && (opts.overwrite || !fs.existsSync(mask_abs))) {
          let sub_abs = path.join(SVEA_ROOT, sub_rel);
          if (fs.existsSync(sub_abs)) {
            await this.buildChapterMaskFromSubregions(sub_abs, mask_abs, combined_land, entry.legend || []);
            built++;
          }
        } else if (mask_abs && fs.existsSync(mask_abs)) {
          verified++;
        }
      }

      //Return statement
      return { built: built, manifest: manifest_p, region: reg, total_chapters: ch_list.length, verified: verified };
    }
  };

  if (typeof global !== "undefined") global.viscount_areal_mask_engine = viscount_areal_mask_engine;
  if (typeof module !== "undefined" && module.exports) module.exports = viscount_areal_mask_engine;
  if (require.main === module) {
    let reg = process.argv[2] || "AUSTRAL";
    let overwrite = process.argv.includes("--overwrite");
    viscount_areal_mask_engine.buildRegionArealMasks(reg, { overwrite: overwrite }).then(function (res) {
      console.log(JSON.stringify(res, null, 2));
    }).catch(function (err) {
      console.error(err);
      process.exit(1);
    });
  }
}
