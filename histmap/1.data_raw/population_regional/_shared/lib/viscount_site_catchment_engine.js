//Import modules
let fs = require("node:fs");
let path = require("node:path");
let { GRID_H, GRID_W, viscount_catchment_utils } = require(path.join(__dirname, "viscount_catchment_utils.js"));
let { viscount_subadmin_io } = require(path.join(__dirname, "viscount_subadmin_io.js"));

//Initialise constants
let POP_REG_DIR = path.resolve(__dirname, "../..");
let SVEA_ROOT = path.resolve(__dirname, "../../../../..");

//Initialise functions
{
  let normName = function (arg0_name) {
    //Return statement
    return String(arg0_name || "").normalize("NFKD").replace(/[\u0300-\u036f]/g, "").toLowerCase().trim().replace(/[^a-z0-9]+/g, " ");
  };

  let viscount_site_catchment_engine = {
    /**
     * Resolves all `sites_*` directories under a macroregion's `_shared/`.
     * @alias viscount_site_catchment_engine.discoverSiteDomains
     */
    discoverSiteDomains (arg0_region) {
      let reg = String(arg0_region).toUpperCase();
      let shared_dir = path.join(POP_REG_DIR, reg, "_shared");
      if (!fs.existsSync(shared_dir)) return [];
      let dirs = fs.readdirSync(shared_dir).filter(function (fn) {
        return fn.startsWith("sites_") && fs.statSync(path.join(shared_dir, fn)).isDirectory();
      }).sort();
      //Return statement
      return dirs.map(function (dn) { return path.join(shared_dir, dn); });
    },

    /**
     * Validates, deduplicates, and writes canonical GeoJSON feature collections for archaeological site registries.
     * @alias viscount_site_catchment_engine.buildSitesGeojson
     */
    async buildSitesGeojson (arg0_sites, arg1_out_geojson, arg2_land_mask) {
      let seen_keys = new Set();
      let features = [];
      let dropped_sea = 0;
      let dropped_dup = 0;

      for (let i = 0; i < (arg0_sites || []).length; i++) {
        let s = arg0_sites[i];
        let lon = Number(s.lon !== undefined ? s.lon : s.longitude);
        let lat = Number(s.lat !== undefined ? s.lat : s.latitude);
        if (!Number.isFinite(lon) || !Number.isFinite(lat) || lon < -180.0 || lon > 180.0 || lat < -90.0 || lat > 90.0) continue;

        let name = viscount_subadmin_io.sanitizeLatinName(s.name || s.site_name || `Site_${i + 1}`);
        let epoch_key = `${normName(name)}|${lon.toFixed(2)}|${lat.toFixed(2)}|${s.start_year || ""}`;
        if (seen_keys.has(epoch_key)) { dropped_dup++; continue; }
        seen_keys.add(epoch_key);

        if (arg2_land_mask) {
          let gx = Math.max(0, Math.min(GRID_W - 1, Math.floor((lon + 180.0)*(GRID_W/360.0))));
          let gy = Math.max(0, Math.min(GRID_H - 1, Math.floor((90.0 - lat)*(GRID_H/180.0))));
          if (!arg2_land_mask[gy*GRID_W + gx] && !s.allow_coastal) {
            let near_land = false;
            for (let dy = -1; dy <= 1 && !near_land; dy++) {
              for (let dx = -1; dx <= 1; dx++) {
                let ny = Math.max(0, Math.min(GRID_H - 1, gy + dy));
                let nx = ((gx + dx) + GRID_W)%GRID_W;
                if (arg2_land_mask[ny*GRID_W + nx]) { near_land = true; break; }
              }
            }
            if (!near_land) { dropped_sea++; continue; }
          }
        }

        let dens = Number(s.density_per_km2 !== undefined ? s.density_per_km2 : 1.0);
        let max_area = viscount_catchment_utils.allowedAreaForDensity(dens);
        features.push({
          geometry: { coordinates: [Number(lon.toFixed(5)), Number(lat.toFixed(5))], type: "Point" },
          properties: Object.assign({}, s, {
            allowed_catchment_km2: max_area,
            name: name
          }),
          type: "Feature"
        });
      }

      if (arg1_out_geojson) {
        fs.mkdirSync(path.dirname(arg1_out_geojson), { recursive: true });
        fs.writeFileSync(arg1_out_geojson, JSON.stringify({ features: features, type: "FeatureCollection" }, null, 2), "utf8");
      }

      //Return statement
      return { dropped_dup: dropped_dup, dropped_sea: dropped_sea, emitted: features.length, out_geojson: arg1_out_geojson };
    },

    /**
     * Audits existing site GeoJSON collections in a macroregion against Hollinger `land_area_2026.png`.
     * @alias viscount_site_catchment_engine.auditRegionSiteDomains
     */
    async auditRegionSiteDomains (arg0_region) {
      let reg = String(arg0_region).toUpperCase();
      let domains = this.discoverSiteDomains(reg);
      let land_mask = await viscount_subadmin_io.loadDomainLandMask(SVEA_ROOT);
      let reports = [];

      for (let d = 0; d < domains.length; d++) {
        let d_dir = domains[d];
        let gj_dir = path.join(d_dir, "geojson");
        let files = fs.existsSync(gj_dir) ? fs.readdirSync(gj_dir).filter(function (f) { return f.endsWith(".geojson"); }).sort() : [];
        let feat_total = 0;
        let offshore = 0;
        for (let fi = 0; fi < files.length; fi++) {
          let fc = JSON.parse(fs.readFileSync(path.join(gj_dir, files[fi]), "utf8"));
          let feats = fc.features || [];
          feat_total += feats.length;
          for (let i = 0; i < feats.length; i++) {
            let coords = feats[i] && feats[i].geometry && feats[i].geometry.coordinates;
            if (!coords || !Array.isArray(coords) || coords.length < 2) continue;
            let lon = Number(coords[0]);
            let lat = Number(coords[1]);
            if (!Number.isFinite(lon) || !Number.isFinite(lat)) continue;
            let gx = Math.max(0, Math.min(GRID_W - 1, Math.floor((lon + 180.0)*(GRID_W/360.0))));
            let gy = Math.max(0, Math.min(GRID_H - 1, Math.floor((90.0 - lat)*(GRID_H/180.0))));
            if (!land_mask[gy*GRID_W + gx]) offshore++;
          }
        }
        reports.push({ domain: path.basename(d_dir), features: feat_total, geojson_files: files.length, offshore_pixels: offshore });
      }

      //Return statement
      return { domains: reports, region: reg };
    }
  };

  if (typeof global !== "undefined") global.viscount_site_catchment_engine = viscount_site_catchment_engine;
  if (typeof module !== "undefined" && module.exports) module.exports = viscount_site_catchment_engine;
  if (require.main === module) {
    let reg = process.argv[2] || "AUSTRAL";
    viscount_site_catchment_engine.auditRegionSiteDomains(reg).then(function (rep) {
      console.log(JSON.stringify(rep, null, 2));
    }).catch(function (err) {
      console.error(err);
      process.exit(1);
    });
  }
}
