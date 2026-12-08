//Import modules
let fs = require("node:fs");
let path = require("node:path");
let SVEA_ROOT = path.resolve(__dirname, "../../../../..");
let GeosFramework = require(path.join(SVEA_ROOT, "UF/js/geospatiale/geos_framework.js"));
let { viscount_subadmin_io } = require(path.join(SVEA_ROOT, "histmap/1.data_raw/population_regional/_shared/lib/viscount_subadmin_io.js"));
let { viscount_subadmin_utils } = require(path.join(SVEA_ROOT, "histmap/1.data_raw/population_regional/_shared/lib/viscount_subadmin_utils.js"));

//Initialise constants
let SOVEREIGN_UMBRELLA_RE = /\b(empire|kingdom|caliphate|sultanate|khanate|shogunate|dynasty|confederation|triple alliance|francia|tsardom|republic of)\b/i;

//Initialise functions
{
  let harbinger_polygon_combiner = {
    SOVEREIGN_UMBRELLA_RE: SOVEREIGN_UMBRELLA_RE,

    /**
     * Emits an OCR-assisted draft `unit_merge_map.json` skeleton from `atomic_catalog.json`.
     * @alias harbinger_polygon_combiner.writeDraftMergeMap
     */
    writeDraftMergeMap (arg0_catalog_path, arg1_out_path, arg2_region, arg3_year) {
      let raw = fs.readFileSync(arg0_catalog_path, "utf8").replace(/^\uFEFF/, "");
      let cat = JSON.parse(raw);
      let segs = cat.segments || [];
      let units = segs.map(function (seg) {
        let lbls = (seg.ocr_labels || []).filter(function (x) { return x && x.text; }).map(function (x) { return x.text; });
        let name = lbls.length > 0 ? lbls.slice(0, 2).join(" / ") : `Segment_${seg.segment_id}`;
        return {
          id: parseInt(seg.segment_id, 10),
          name: name,
          population: null,
          segment_ids: [parseInt(seg.segment_id, 10)],
          source: "harbinger_draft"
        };
      });

      let payload = {
        _policy_reminder: "Preserve EVERY depicted sub-administrative division as its own unit even when population is null; NEVER collapse internal provinces into a single sovereign Empire/Kingdom/Caliphate blob.",
        absorb_enclosed_specks_px: 30,
        canonical_survey_lines: [],
        region: String(arg2_region).toUpperCase(),
        simplify_tol_deg: 0.0,
        unassigned_segment_ids: [],
        units: units,
        year: parseInt(arg3_year, 10)
      };

      let out_abs = path.resolve(arg1_out_path);
      fs.mkdirSync(path.dirname(out_abs), { recursive: true });
      fs.writeFileSync(out_abs, JSON.stringify(payload, null, 2), "utf8");
      //Return statement
      return out_abs;
    },

    /**
     * Flags units that collapse multiple substantial atomic segments under one sovereign umbrella name.
     * @alias harbinger_polygon_combiner.auditSovereignCollapse
     */
    auditSovereignCollapse (arg0_units, arg1_segment_area_map) {
      let area_map = arg1_segment_area_map || new Map();
      let units = arg0_units || [];
      let collapsed = [];
      let min_sub_12 = 2500;
      let min_sub_15 = 3000;

      for (let i = 0; i < units.length; i++) {
        let u = units[i];
        let seg_ids = (u.segment_ids || []).map(Number);
        if (seg_ids.length < 2) continue;
        let sub_12 = seg_ids.filter(function (sid) { return (area_map.get(sid) || 0) >= min_sub_12; }).length;
        let sub_15 = seg_ids.filter(function (sid) { return (area_map.get(sid) || 0) >= min_sub_15; }).length;
        let nm = String(u.name || "");
        let is_umb = SOVEREIGN_UMBRELLA_RE.test(nm) || nm.includes(" / ") || (nm.includes("&") && seg_ids.length >= 3);
        if ((sub_12 >= 3 || sub_15 >= 2) && (is_umb || sub_12 >= 4)) {
          collapsed.push({ name: nm, segment_count: seg_ids.length, substantial_12: sub_12, substantial_15: sub_15 });
        }
      }

      //Return statement
      return collapsed;
    },

    /**
     * Repairs, optionally simplifies (`<= 0.0008 deg`), and unions Harbinger feature parts into clean GeoJSON.
     * @alias harbinger_polygon_combiner.combinePolygonList
     */
    async combinePolygonList (arg0_polys, arg1_simplify_tol_deg) {
      let simp = Math.max(0.0, Math.min(0.0008, Number(arg1_simplify_tol_deg || 0.0)));
      let rep = [];
      for (let i = 0; i < (arg0_polys || []).length; i++) {
        let g = await GeosFramework.repairPolygonal(arg0_polys[i]);
        if (g) rep.push(g);
      }
      if (rep.length === 0) return null;
      let merged = (rep.length === 1) ? rep[0] : await GeosFramework.unionGeoms(rep);
      merged = merged ? await GeosFramework.repairPolygonal(merged) : null;
      if (!merged) return null;
      if (simp > 0.0) {
        let s = await GeosFramework.simplify(merged, simp, true);
        merged = s ? await GeosFramework.repairPolygonal(s) : null;
      }
      //Return statement
      return merged;
    },

    rasteriseAndWriteMeta (arg0_id_grid, arg1_units, arg2_out_raster, arg3_out_meta, arg4_region, arg5_year, arg6_sources, arg7_extra) {
      //Return statement
      return viscount_subadmin_io.writeSubadminRasterAndMeta(
        arg0_id_grid, arg1_units, arg2_out_raster, arg3_out_meta, arg4_region, arg5_year, arg6_sources, arg7_extra
      );
    }
  };

  if (typeof global !== "undefined") global.harbinger_polygon_combiner = harbinger_polygon_combiner;
  if (typeof module !== "undefined" && module.exports) module.exports = harbinger_polygon_combiner;
  if (require.main === module) {
    let argv = process.argv.slice(2);
    let getFlag = function (name) {
      let i = argv.indexOf(name);
      return (i !== -1 && argv[i + 1]) ? argv[i + 1] : null;
    };
    let cat_p = getFlag("--catalog");
    let draft_p = getFlag("--suggest-draft");
    let grid_bin = getFlag("--grid-bin");
    let units_json = getFlag("--units-json");
    if (cat_p && draft_p) {
      let out = harbinger_polygon_combiner.writeDraftMergeMap(cat_p, draft_p, getFlag("--region") || "REGION", getFlag("--year") || 1900);
      console.log(JSON.stringify({ draft_merge_map: out, ok: true }));
    } else if (grid_bin && units_json) {
      let raw_buf = fs.readFileSync(grid_bin);
      let id_grid = new Uint32Array(raw_buf.buffer, raw_buf.byteOffset, Math.floor(raw_buf.byteLength/4));
      let units = JSON.parse(fs.readFileSync(units_json, "utf8"));
      let sources = getFlag("--sources-json") ? JSON.parse(fs.readFileSync(getFlag("--sources-json"), "utf8")) : [];
      let extra_meta = getFlag("--extra-meta-json") ? JSON.parse(fs.readFileSync(getFlag("--extra-meta-json"), "utf8")) : null;
      let meta = harbinger_polygon_combiner.rasteriseAndWriteMeta(
        id_grid, units, getFlag("--out-raster"), getFlag("--out-meta"),
        getFlag("--region") || "REGION", parseInt(getFlag("--year") || "1900", 10), sources, extra_meta
      );
      console.log(JSON.stringify({ unit_count: meta.unit_count, ok: true }));
    } else {
      console.log("[harbinger_polygon_combiner.js] Loaded cleanly.");
    }
  }
}
