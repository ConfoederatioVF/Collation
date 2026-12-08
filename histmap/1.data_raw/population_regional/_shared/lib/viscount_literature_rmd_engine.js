//Import modules
let { execFileSync, spawn } = require("node:child_process");
let fs = require("node:fs");
let JSON5 = require("json5");
let path = require("node:path");
let sharp = require("sharp");

//Initialise constants
let SVEA_ROOT = path.resolve(__dirname, "../../../../..");
let POP_REG_DIR = path.join(SVEA_ROOT, "histmap/1.data_raw/population_regional");
let RSCRIPT = "C:\\Program Files\\R\\R-4.5.0\\bin\\Rscript.exe";
let TINYTEX_BIN = "C:/Users/htmlp/AppData/Roaming/TinyTeX/bin/windows";

//Initialise functions
{
  let findItineraryPath = function (arg0_reg_dir, arg1_reg_slug) {
    let man_dir = path.join(arg0_reg_dir, "manifests");
    let cands = [
      path.join(man_dir, `${arg1_reg_slug}_itinerary.json5`),
      path.join(arg0_reg_dir, `${arg1_reg_slug}_itinerary.json5`)
    ];
    for (let i = 0; i < cands.length; i++) {
      if (fs.existsSync(cands[i])) return cands[i];
    }
    if (fs.existsSync(man_dir)) {
      let f = fs.readdirSync(man_dir).find(function (fn) { return /itinerary\.json5?$/i.test(fn); });
      if (f) return path.join(man_dir, f);
    }
    return null;
  };

  let runRscriptAsync = function (arg0_cwd, arg1_rmd_name) {
    return new Promise(function (resolve) {
      let r_path = `${TINYTEX_BIN};${process.env.PATH || ""}`;
      let work_dir = arg0_cwd.replace(/\\/g, "/");
      let r_code = `Sys.setenv(PATH=${JSON.stringify(r_path)}); setwd(${JSON.stringify(work_dir)}); rmarkdown::render(${JSON.stringify(arg1_rmd_name)}, output_format='all', quiet=TRUE)`;
      let proc = spawn(RSCRIPT, ["-e", r_code], { stdio: ["ignore", "pipe", "pipe"] });
      let err_chunks = [];
      proc.stdout.on("data", function (d) { err_chunks.push(d); });
      proc.stderr.on("data", function (d) { err_chunks.push(d); });
      proc.on("close", function (code) {
        if (code === 0) resolve({ ok: true, msg: "" });
        else {
          let lines = Buffer.concat(err_chunks).toString("utf8").split(/\r?\n/).slice(-18);
          resolve({ ok: false, msg: `${arg1_rmd_name} FAILED:\n${lines.join("\n")}` });
        }
      });
    });
  };

  let viscount_literature_rmd_engine = {
    /**
     * Parses BibTeX entries from `.bib` text preserving citation key order and deduplicating by key.
     * @alias viscount_literature_rmd_engine.parseBibEntries
     */
    parseBibEntries (arg0_bib_text) {
      let txt = String(arg0_bib_text || "");
      let entries = new Map();
      let re_head = /@([A-Za-z]+)\s*\{\s*([^,\s]+)\s*,/g;
      let m;
      while ((m = re_head.exec(txt)) !== null) {
        let start = m.index;
        let key = m[2].trim();
        let depth = 0;
        let in_str = false;
        let end = -1;
        for (let i = txt.indexOf("{", start); i < txt.length; i++) {
          let ch = txt[i];
          if (ch === "\"" && txt[i - 1] !== "\\") in_str = !in_str;
          if (!in_str) {
            if (ch === "{") depth++;
            else if (ch === "}") {
              depth--;
              if (depth === 0) { end = i + 1; break; }
            }
          }
        }
        if (end !== -1 && !entries.has(key)) entries.set(key, txt.slice(start, end).trim());
      }
      //Return statement
      return entries;
    },

    /**
     * Merges chapter `.bib` files (plus optional base `.bib`) into region root `studies_on_population.bib`.
     * @alias viscount_literature_rmd_engine.buildRootBibliography
     */
    buildRootBibliography (arg0_region) {
      let reg = String(arg0_region).toUpperCase();
      let slug = reg.toLowerCase();
      let reg_dir = path.join(POP_REG_DIR, reg);
      let itin_p = findItineraryPath(reg_dir, slug);
      if (!itin_p) throw new Error(`Missing itinerary for ${reg}`);

      let itin = JSON5.parse(fs.readFileSync(itin_p, "utf8"));
      let merged = new Map();
      let root_bib = path.join(reg_dir, "studies_on_population.bib");
      if (fs.existsSync(root_bib)) {
        for (let [k, v] of this.parseBibEntries(fs.readFileSync(root_bib, "utf8"))) merged.set(k, v);
      }

      let chs = itin.chapters || [];
      for (let i = 0; i < chs.length; i++) {
        let ch_dir = path.join(reg_dir, chs[i].folder);
        if (!fs.existsSync(ch_dir)) continue;
        let bib_files = fs.readdirSync(ch_dir).filter(function (fn) { return fn.endsWith(".bib"); }).sort();
        for (let b = 0; b < bib_files.length; b++) {
          let sub_entries = this.parseBibEntries(fs.readFileSync(path.join(ch_dir, bib_files[b]), "utf8"));
          for (let [k, v] of sub_entries.entries()) {
            if (!merged.has(k)) merged.set(k, v);
          }
        }
      }

      let body = Array.from(merged.values()).join("\n\n");
      fs.writeFileSync(root_bib, body ? `${body}\n` : "", "utf8");
      console.log(`[literature_rmd_engine] ${reg}: consolidated ${merged.size} unique BibTeX entries -> ${root_bib}`);
      //Return statement
      return { count: merged.size, path: root_bib };
    },

    /**
     * Compiles chapter `_literature_review.Rmd` + `_settlements.Rmd` pairs and root `studies_on_population.Rmd` (bounded `<= 2` workers).
     * @alias viscount_literature_rmd_engine.compileRegionChapters
     */
    async compileRegionChapters (arg0_region, arg1_options) {
      let opts = arg1_options || {};
      let reg = String(arg0_region).toUpperCase();
      let slug = reg.toLowerCase();
      let reg_dir = path.join(POP_REG_DIR, reg);
      let itin_p = findItineraryPath(reg_dir, slug);
      if (!itin_p) throw new Error(`Missing itinerary for ${reg}`);

      let itin = JSON5.parse(fs.readFileSync(itin_p, "utf8"));
      let ch_filter = (opts.chapters && opts.chapters.length > 0) ? new Set(opts.chapters.map(Number)) : null;
      let targets = opts.root_only ? [] : (itin.chapters || []).filter(function (c) {
        return !ch_filter || ch_filter.has(Number(c.index));
      });
      let do_root = Boolean(opts.root_only) || (!opts.skip_root && !ch_filter);
      let max_workers = Math.max(1, Math.min(2, Number(opts.workers || 2)));

      let ok_n = 0;
      let fail_n = 0;
      for (let i = 0; i < targets.length; i += max_workers) {
        let batch = targets.slice(i, i + max_workers);
        await Promise.all(batch.map(async function (ch) {
          let ch_dir = path.join(reg_dir, ch.folder);
          let rmds = [`${ch.key}_literature_review.Rmd`, `${ch.key}_settlements.Rmd`];
          for (let r = 0; r < rmds.length; r++) {
            let p = path.join(ch_dir, rmds[r]);
            if (!fs.existsSync(p)) { fail_n++; continue; }
            let res = await runRscriptAsync(ch_dir, rmds[r]);
            if (res.ok) ok_n++;
            else { fail_n++; console.error(`  [FAIL] ${ch.key}/${rmds[r]}: ${res.msg}`); }
          }
        }));
      }

      if (do_root) {
        let res = await runRscriptAsync(reg_dir, "studies_on_population.Rmd");
        if (res.ok) ok_n++;
        else { fail_n++; console.error(`  [FAIL] ROOT studies_on_population.Rmd: ${res.msg}`); }
      }

      //Return statement
      return { compiled: ok_n, failed: fail_n, region: reg };
    },

    /**
     * Stages inspectable stacked QA contact sheets from PNG figure paths using `sharp`.
     * @alias viscount_literature_rmd_engine.makeContactSheet
     */
    async makeContactSheet (arg0_paths, arg1_out_path, arg2_tile_w) {
      let tile_w = parseInt(arg2_tile_w || 1400, 10);
      let pad = 16;
      let tiles = [];
      let total_h = pad;

      for (let i = 0; i < (arg0_paths || []).length; i++) {
        let p = arg0_paths[i];
        if (!fs.existsSync(p)) continue;
        let meta = await sharp(p).metadata();
        let scale = tile_w/Math.max(1, meta.width || tile_w);
        let target_h = Math.max(1, Math.round((meta.height || tile_w)*scale));
        let buf = await sharp(p).resize(tile_w, target_h, { kernel: "lanczos3" }).png().toBuffer();
        tiles.push({ h: target_h, input: buf, top: total_h });
        total_h += target_h + pad;
      }
      if (tiles.length === 0) return null;

      fs.mkdirSync(path.dirname(arg1_out_path), { recursive: true });
      await sharp({
        create: { background: { alpha: 1, b: 250, g: 247, r: 245 }, channels: 3, height: total_h, width: tile_w + 2*pad }
      }).composite(tiles.map(function (t) {
        return { input: t.input, left: pad, top: t.top };
      })).png({ compressionLevel: 6 }).toFile(arg1_out_path);

      //Return statement
      return arg1_out_path;
    }
  };

  if (typeof global !== "undefined") global.viscount_literature_rmd_engine = viscount_literature_rmd_engine;
  if (typeof module !== "undefined" && module.exports) module.exports = viscount_literature_rmd_engine;
  if (require.main === module) {
    (async function () {
      let argv = process.argv.slice(2);
      let reg = (argv[0] && !argv[0].startsWith("-")) ? argv[0] : "AUSTRAL";
      if (argv.includes("--bib-only")) {
        viscount_literature_rmd_engine.buildRootBibliography(reg);
      } else {
        let res = await viscount_literature_rmd_engine.compileRegionChapters(reg, {
          root_only: argv.includes("--root-only"),
          skip_root: argv.includes("--skip-root")
        });
        process.exit(res.failed === 0 ? 0 : 1);
      }
    })().catch(function (err) {
      console.error(err);
      process.exit(1);
    });
  }
}
