//Import modules
let fs = require("node:fs");
let path = require("node:path");
let sharp = require("sharp");

//Initialise functions
{
  let inspect_subadmin_summary = {
    /**
     * Prints a compact read-only diagnostic table of subadmin rasters, enumerations, skipped years, and QA PNGs.
     * @alias inspect_subadmin_summary.inspectRegion
     *
     * @param {string} arg0_region_dir
     *
     * @returns {Promise<number>}
     */
    async inspectRegion (arg0_region_dir) {
      //Convert from parameters
      let region_dir = path.resolve(arg0_region_dir || ".");

      //Declare local instance variables
      let qa_dir = path.join(region_dir, "_shared/subadmin_hgis/qa_visuals");
      let rdir = path.join(region_dir, "_shared/subadmin_hgis/rasters");
      let skipped_path = path.join(region_dir, "_shared/subadmin_hgis/subadmin_skipped_years.json");
      let sub_dir = path.join(region_dir, "_shared/subadmin_hgis");

      //Guard clauses
      if (!fs.existsSync(sub_dir)) {
        console.log(`[inspect_subadmin_summary] No subadmin_hgis directory at ${sub_dir}`);
        return 1;
      }

      //Function body
      console.log(`=== SUBADMIN SUMMARY: ${path.basename(region_dir)} ===`);
      if (fs.existsSync(skipped_path)) {
        let sk = JSON.parse(fs.readFileSync(skipped_path, "utf8"));
        let rows = Array.isArray(sk) ? sk : (sk.skipped_years || []);
        let yrs = rows.map(function (arg0_r) { return Number(arg0_r.year); }).filter(Number.isFinite).sort(function (arg0_a, arg1_b) { return arg0_a - arg1_b; });
        let sample_reason = rows[0] ? String(rows[0].reason || "").slice(0, 90) : "";
        console.log(`Skipped years: ${yrs.length} (${yrs[0] ?? "none"}..${yrs[yrs.length - 1] ?? "none"}) | sample="${sample_reason}"`);
      } else {
        console.log("Skipped years: MISSING subadmin_skipped_years.json");
      }

      if (fs.existsSync(rdir)) {
        let metas = fs.readdirSync(rdir)
          .filter(function (arg0_f) { return /^subadmin_meta_-?\d+\.json$/i.test(arg0_f); })
          .sort(function (arg0_a, arg1_b) {
            return Number(arg0_a.match(/-?\d+/)[0]) - Number(arg1_b.match(/-?\d+/)[0]);
          });
        console.log(`Raster+Meta years (${metas.length}):`);
        for (let i = 0; i < metas.length; i++) {
          let mp = path.join(rdir, metas[i]);
          let obj = JSON.parse(fs.readFileSync(mp, "utf8"));
          let yr = Number(obj.year !== undefined ? obj.year : metas[i].match(/-?\d+/)[0]);
          let units = Array.isArray(obj.units) ? obj.units : Object.values(obj.units || {});
          let enum_cnt = 0;
          let null_names = [];
          let total_pop = 0;
          for (let u = 0; u < units.length; u++) {
            let item = units[u] || {};
            let p = item.population !== undefined ? item.population : item.pop;
            if (p !== null && p !== undefined && Number.isFinite(Number(p))) {
              enum_cnt++;
              total_pop += Number(p);
            } else if (null_names.length < 3) {
              null_names.push(String(item.name || item.code || item.id));
            }
          }
          let srcs = Array.isArray(obj.sources) ? obj.sources.slice(0, 3).join(",") : String(obj.sources || "");
          let null_cnt = units.length - enum_cnt;
          let null_str = null_names.length > 0 ? ` null_sample=[${null_names.join("; ")}]` : "";
          console.log(`  ${String(yr).padStart(6)} | units=${String(units.length).padStart(4)} | enum=${String(enum_cnt).padStart(4)} | null=${String(null_cnt).padStart(4)} | pop=${Math.round(total_pop).toLocaleString("en-GB").padStart(13)} | src=${srcs.slice(0, 70)}${null_str}`);
        }
      }

      if (fs.existsSync(qa_dir)) {
        let pngs = fs.readdirSync(qa_dir).filter(function (arg0_f) { return /\.png$/i.test(arg0_f); }).sort();
        console.log(`QA Visual PNGs (${pngs.length}):`);
        for (let i = 0; i < pngs.length; i++) {
          let raw = await sharp(path.join(qa_dir, pngs[i])).removeAlpha().raw().toBuffer({ resolveWithObject: true });
          let qw = raw.info.width;
          let qh = raw.info.height;
          let qbuf = raw.data;
          let w_cnt = 0;
          let tot = qw*qh;
          for (let p = 0; p < tot; p++) {
            let off = p*3;
            if (qbuf[off] >= 250 && qbuf[off + 1] >= 250 && qbuf[off + 2] >= 250) w_cnt++;
          }
          console.log(`  ${pngs[i]} : ${qw}x${qh} aspect=${(Math.max(qw, qh)/Math.max(1, Math.min(qw, qh))).toFixed(2)} white=${((w_cnt/Math.max(1, tot))*100).toFixed(1)}%`);
        }
      }

      //Return statement
      return 0;
    }
  };

  if (require.main === module) {
    let target = process.argv[2] || ".";
    inspect_subadmin_summary.inspectRegion(target).then(function (arg0_code) {
      process.exit(arg0_code);
    }).catch(function (arg0_err) {
      console.error("[inspect_subadmin_summary] Error:", arg0_err);
      process.exit(1);
    });
  } else {
    module.exports = { inspect_subadmin_summary: inspect_subadmin_summary };
  }
}
