//Import modules
let fs = require("node:fs");
let path = require("node:path");
let SVEA_ROOT = path.resolve(__dirname, "../../../../..");
let GeosFramework = require(path.join(SVEA_ROOT, "UF/js/geospatiale/geos_framework.js"));
let { viscount_subadmin_io } = require(path.join(SVEA_ROOT, "histmap/1.data_raw/population_regional/_shared/lib/viscount_subadmin_io.js"));
let { viscount_subadmin_utils } = require(path.join(SVEA_ROOT, "histmap/1.data_raw/population_regional/_shared/lib/viscount_subadmin_utils.js"));

//Initialise functions
{
  let guided_polygon_postproc = {
    /**
     * Repairs, dissolves same-named division features, writes GeoJSON, and optionally rasterises into RGB24 PNG + meta.
     * @alias guided_polygon_postproc.finaliseFeaturesAndRaster
     */
    async finaliseFeaturesAndRaster (arg0_features, arg1_options) {
      let opts = arg1_options || {};
      let feats = arg0_features || [];
      let by_name = new Map();

      for (let i = 0; i < feats.length; i++) {
        let f = feats[i];
        let props = f.properties || f;
        let geom = f.geometry || null;
        if (!geom) continue;
        let rep = await GeosFramework.repairPolygonal(geom);
        if (!rep) continue;
        let nm = String(props.name || `Unit_${i + 1}`).trim();
        let uid = parseInt(props.id !== undefined ? props.id : (by_name.size + 1), 10);
        if (!by_name.has(nm)) by_name.set(nm, { geoms: [], props: Object.assign({}, props, { id: uid, name: nm }) });
        by_name.get(nm).geoms.push(rep);
      }

      let final_units = [];
      let out_features = [];
      for (let entry of by_name.values()) {
        let g_u = (entry.geoms.length === 1) ? entry.geoms[0] : await GeosFramework.unionGeoms(entry.geoms);
        g_u = g_u ? await GeosFramework.repairPolygonal(g_u) : null;
        if (!g_u) continue;
        let props = entry.props;
        final_units.push(Object.assign({}, props, { geometry: g_u }));
        out_features.push({ geometry: g_u, properties: props, type: "Feature" });
      }

      if (opts.out_geojson) {
        fs.mkdirSync(path.dirname(path.resolve(opts.out_geojson)), { recursive: true });
        fs.writeFileSync(opts.out_geojson, JSON.stringify({ features: out_features, type: "FeatureCollection" }, null, 2), "utf8");
      }

      let summary = { feature_count: out_features.length, geojson: opts.out_geojson || null, ok: true };
      if (opts.out_raster && opts.out_meta && opts.region && opts.year !== undefined) {
        let land_mask = await viscount_subadmin_io.loadDomainLandMask(SVEA_ROOT);
        let id_grid = await viscount_subadmin_utils.rasteriseGeometriesVectorised(
          final_units, land_mask, opts.min_non_island_px, opts.max_hole_px, opts.survey_lines || []
        );
        let srcs = opts.sources || Array.from(new Set(final_units.map(function (u) { return String(u.source || "plate_traced"); }))).sort();
        let meta = viscount_subadmin_io.writeSubadminRasterAndMeta(
          id_grid, final_units, opts.out_raster, opts.out_meta, opts.region, opts.year, srcs, opts.extra_meta || null
        );
        summary.unit_count = meta.unit_count;
      }

      //Return statement
      return summary;
    }
  };

  if (typeof global !== "undefined") global.guided_polygon_postproc = guided_polygon_postproc;
  if (typeof module !== "undefined" && module.exports) module.exports = guided_polygon_postproc;
  if (require.main === module) {
    let argv = process.argv.slice(2);
    let getFlag = function (arg0_flag) {
      let idx = argv.indexOf(arg0_flag);
      return (idx !== -1 && argv[idx + 1] !== undefined) ? argv[idx + 1] : null;
    };
    let in_gj = getFlag("--in-geojson") || (!argv[0] || argv[0].startsWith("--") ? null : argv[0]);
    let out_gj = getFlag("--out-geojson") || (argv[1] && !argv[1].startsWith("--") ? argv[1] : null);
    let raster_only = argv.includes("--raster-only");
    if (!in_gj) {
      console.error("Usage: node guided_polygon_postproc.js <in.geojson> [out.geojson] [--out-raster ... --out-meta ... --region ... --year ...]");
      process.exit(1);
    }
    let fc = JSON.parse(fs.readFileSync(in_gj, "utf8"));
    let runPromise;
    if (raster_only) {
      let feats = fc.features || [];
      let units = feats.map(function (f, i) {
        let props = f.properties || {};
        return Object.assign({}, props, { id: parseInt(props.id !== undefined ? props.id : (i + 1), 10), geometry: f.geometry });
      });
      let survey_lines = getFlag("--survey-lines-json") ? JSON.parse(fs.readFileSync(getFlag("--survey-lines-json"), "utf8")) : [];
      let sources = getFlag("--sources-json") ? JSON.parse(fs.readFileSync(getFlag("--sources-json"), "utf8")) :
        Array.from(new Set(units.map(function (u) { return String(u.source || "plate_traced"); }))).sort();
      let extra_meta = getFlag("--extra-meta-json") ? JSON.parse(fs.readFileSync(getFlag("--extra-meta-json"), "utf8")) : null;
      runPromise = (async function () {
        let land_mask = await viscount_subadmin_io.loadDomainLandMask(SVEA_ROOT);
        let id_grid = await viscount_subadmin_utils.rasteriseGeometriesVectorised(units, land_mask, 4, 80, survey_lines);
        let meta = viscount_subadmin_io.writeSubadminRasterAndMeta(
          id_grid, units, getFlag("--out-raster"), getFlag("--out-meta"),
          getFlag("--region") || "REGION", parseInt(getFlag("--year") || "1900", 10), sources, extra_meta
        );
        return { unit_count: meta.unit_count, ok: true };
      })();
    } else {
      let opts = {
        out_geojson: out_gj || in_gj,
        out_raster: getFlag("--out-raster"),
        out_meta: getFlag("--out-meta"),
        region: getFlag("--region"),
        year: getFlag("--year") ? parseInt(getFlag("--year"), 10) : undefined,
        survey_lines: getFlag("--survey-lines-json") ? JSON.parse(fs.readFileSync(getFlag("--survey-lines-json"), "utf8")) : [],
        sources: getFlag("--sources-json") ? JSON.parse(fs.readFileSync(getFlag("--sources-json"), "utf8")) : null,
        extra_meta: getFlag("--extra-meta-json") ? JSON.parse(fs.readFileSync(getFlag("--extra-meta-json"), "utf8")) : null
      };
      runPromise = guided_polygon_postproc.finaliseFeaturesAndRaster(fc.features || [], opts);
    }
    runPromise.then(function (res) {
      console.log(JSON.stringify(res));
    }).catch(function (err) {
      console.error(err);
      process.exit(1);
    });
  }
}
