let { execFileSync } = require("child_process");
let fs = require("fs");
let path = require("path");

/**
 * Compiles 2019-2026 Gini updates into gini_1800_2018.csv using World Bank WDI, World Bank PIP,
 * and Dec 2026 WID pre-tax income Gini (gptinc) logit chaining.
 */
global.CompileGini2026 = class {
  /**
   * Parses a CSV line containing optional quoted fields.
   *
   * @param {string} arg0_line
   * @param {string} [arg1_delimiter=","]
   * @returns {Array<string>}
   */
  static parseCSVLine (arg0_line, arg1_delimiter) {
    //Convert from parameters
    let line = arg0_line || "";
    let delim = (arg1_delimiter) ? arg1_delimiter : ",";

    //Declare local instance variables
    let cols = [];
    let current = "";
    let in_quotes = false;

    for (let i = 0; i < line.length; i++) {
      let ch = line[i];
      if (ch === "\"") {
        if (in_quotes && line[i + 1] === "\"") {
          current += "\"";
          i++;
        } else {
          in_quotes = !in_quotes;
        }
      } else if (ch === delim && !in_quotes) {
        cols.push(current);
        current = "";
      } else {
        current += ch;
      }
    }
    cols.push(current);

    //Return statement
    return cols;
  }

  /**
   * Fetches World Bank WDI SI.POV.GINI (2018-2026) and optional World Bank PIP series.
   *
   * @returns {Object} Map of lowercase ISO3 -> { [year]: gini_0_to_100 }
   */
  static fetchWorldBankGini () {
    //Declare local instance variables
    let wb_map = {};
    let page = 1;
    let pages = 1;

    while (page <= pages) {
      let url = `https://api.worldbank.org/v2/country/all/indicator/SI.POV.GINI?format=json&date=2018:2026&per_page=1000&page=${page}`;
      let raw = execFileSync("curl.exe", ["-sS", "--max-time", "30", url], {
        encoding: "utf8",
        maxBuffer: 32*1024*1024
      });
      let parsed = JSON.parse(raw);
      if (Array.isArray(parsed) && parsed[0]) pages = parsed[0].pages || 1;
      let rows = (Array.isArray(parsed) && Array.isArray(parsed[1])) ? parsed[1] : [];

      for (let i = 0; i < rows.length; i++) {
        let row = rows[i];
        let iso3 = (row.countryiso3code || "").toLowerCase().trim();
        let yr = parseInt(row.date, 10);
        let val = Number(row.value);
        if (!iso3 || !Number.isFinite(yr) || !Number.isFinite(val)) continue;
        if (!wb_map[iso3]) wb_map[iso3] = {};
        wb_map[iso3][yr] = val;
      }
      page++;
    }

    //Supplement with World Bank PIP national estimates where missing
    try {
      let pip_raw = execFileSync("curl.exe", [
        "-sS", "--max-time", "45",
        "https://api.worldbank.org/pip/v1/pip?country=all&year=2019,2020,2021,2022,2023,2024,2025,2026&format=json"
      ], { encoding: "utf8", maxBuffer: 64*1024*1024 });
      if (pip_raw.trim().startsWith("[")) {
        let pip_rows = JSON.parse(pip_raw);
        for (let i = 0; i < pip_rows.length; i++) {
          let row = pip_rows[i];
          if (row.reporting_level && row.reporting_level !== "national") continue;
          let iso3 = (row.country_code || "").toLowerCase().trim();
          let yr = parseInt(row.reporting_year, 10);
          let val = Number(row.gini);
          if (!iso3 || !Number.isFinite(yr) || !Number.isFinite(val) || val <= 0 || val >= 1) continue;
          if (!wb_map[iso3]) wb_map[iso3] = {};
          if (wb_map[iso3][yr] === undefined) wb_map[iso3][yr] = val*100;
        }
      }
    } catch (e) {
      console.warn("[compile_gini_2026] PIP endpoint unavailable, continuing with WB WDI + WID:", e.message);
    }

    //Return statement
    return wb_map;
  }

  /**
   * Computes logit-transformed probability in [0.05, 0.95].
   *
   * @param {number} arg0_prob
   * @returns {number}
   */
  static logit (arg0_prob) {
    let p = Math.max(0.05, Math.min(0.95, arg0_prob));
    return Math.log(p/(1 - p));
  }

  /**
   * Computes sigmoid bounded to [0.05, 0.95].
   *
   * @param {number} arg0_x
   * @returns {number}
   */
  static sigmoid (arg0_x) {
    return Math.max(0.05, Math.min(0.95, 1/(1 + Math.exp(-arg0_x))));
  }

  /**
   * Executes 2019-2026 Gini compilation against gini_1800_2018.csv.
   *
   * @param {Object} [arg0_options]
   * @returns {Object}
   */
  static run (arg0_options) {
    //Convert from parameters
    let options = (arg0_options) ? arg0_options : {};

    //Declare local instance variables
    let root_path = (options.root_dir) ? options.root_dir : path.resolve(__dirname, "../../..");
    let csv_path = path.join(root_path, "histmap/1.data_raw/gini_Eoscala/gini_1800_2018.csv");
    let iso2_path = path.join(root_path, "histmap/1.data_raw/admin_modern/iso2_geocodes.csv");
    let wid_gini_path = (options.wid_gini_path) ? options.wid_gini_path :
      path.join(root_path, "tests/wid_refresh_tmp/wid_gini_extract.json");

    //Map lowercase ISO3 -> ISO2
    let iso3_to_iso2 = {};
    let iso2_lines = fs.readFileSync(iso2_path, "utf8").trim().split(/\r?\n/);
    for (let i = 1; i < iso2_lines.length; i++) {
      let cols = iso2_lines[i].split(";");
      let iso2 = (cols[0] || "").trim().toUpperCase();
      let iso3 = (cols[1] || "").trim().toLowerCase();
      if (iso2.length === 2 && iso3.length === 3 && !iso3_to_iso2[iso3])
        iso3_to_iso2[iso3] = iso2;
    }

    let wid_gini = fs.existsSync(wid_gini_path) ?
      JSON.parse(fs.readFileSync(wid_gini_path, "utf8")) : {};
    let wb_gini = this.fetchWorldBankGini();

    //Read existing gini CSV grouped by geo while preserving exact pre-2019 lines
    let raw_lines = fs.readFileSync(csv_path, "utf8").trim().split(/\r?\n/);
    let header = raw_lines[0];
    let by_geo = {};
    let geo_order = [];

    for (let i = 1; i < raw_lines.length; i++) {
      let cols = this.parseCSVLine(raw_lines[i], ",");
      if (cols.length < 4) continue;
      let geo = cols[0].trim();
      let yr = parseInt(cols[2], 10);
      let val = parseFloat(cols[3]);

      if (!by_geo[geo]) {
        by_geo[geo] = { name: cols[1].trim(), rows_by_yr: {}, post_lines: [] };
        geo_order.push(geo);
      }
      if (yr <= 2018) {
        by_geo[geo].rows_by_yr[yr] = { line: raw_lines[i], val: val };
      } else if (yr <= 2026) {
        if (!by_geo[geo].orig_post) by_geo[geo].orig_post = {};
        by_geo[geo].orig_post[yr] = val;
      } else {
        by_geo[geo].post_lines.push({ val: val, yr: yr });
      }
    }

    let out_lines = [header];
    let wb_updated = new Set();
    let wid_chained = new Set();

    for (let g = 0; g < geo_order.length; g++) {
      let geo = geo_order[g];
      let rec = by_geo[geo];
      let pre_years = Object.keys(rec.rows_by_yr).map(Number).sort((a, b) => a - b);
      let latest_val = null;
      let latest_yr = null;

      for (let i = 0; i < pre_years.length; i++) {
        let y = pre_years[i];
        out_lines.push(rec.rows_by_yr[y].line);
        if (Number.isFinite(rec.rows_by_yr[y].val)) {
          latest_val = rec.rows_by_yr[y].val;
          latest_yr = y;
        }
      }

      if (latest_val === null && rec.orig_post?.[2019] !== undefined) {
        latest_val = rec.orig_post[2019];
        latest_yr = 2018;
      }

      let iso2 = iso3_to_iso2[geo];
      let wid_series = (iso2 && wid_gini[iso2]) ? wid_gini[iso2] : null;
      let name_escaped = rec.name.includes(",") ? `"${rec.name}"` : rec.name;

      for (let y = 2019; y <= 2026; y++) {
        let wb_v = wb_gini[geo]?.[y];
        let assigned = null;

        if (Number.isFinite(wb_v) && wb_v > 0 && wb_v < 100) {
          assigned = wb_v;
          wb_updated.add(geo);
          latest_yr = y;
        } else if (
          latest_val !== null && latest_yr !== null &&
          wid_series && wid_series[String(y)] && wid_series[String(latest_yr)]
        ) {
          let delta = this.logit(wid_series[String(y)]) - this.logit(wid_series[String(latest_yr)]);
          let chained_prob = this.sigmoid(this.logit(latest_val/100) + delta);
          assigned = chained_prob*100;
          wid_chained.add(geo);
          latest_yr = y;
        } else if (latest_val !== null) {
          assigned = latest_val;
        } else if (rec.orig_post?.[y] !== undefined) {
          assigned = rec.orig_post[y];
        }

        if (assigned !== null && Number.isFinite(assigned)) {
          latest_val = assigned;
          out_lines.push(`${geo},${name_escaped},${y},${assigned.toFixed(2)}`);
        }
      }

      for (let p = 0; p < rec.post_lines.length; p++) {
        let pl = rec.post_lines[p];
        let post_val = (latest_val !== null) ? latest_val.toFixed(2) : pl.val;
        out_lines.push(`${geo},${name_escaped},${pl.yr},${post_val}`);
      }
    }

    fs.writeFileSync(csv_path, `${out_lines.join("\n")}\n`, "utf8");

    //Return statement
    return {
      countries_total: geo_order.length,
      countries_wb_updated: wb_updated.size,
      countries_wid_chained: wid_chained.size
    };
  }
};

if (require.main === module) {
  let summary = CompileGini2026.run();
  console.log("[compile_gini_2026] Completed:", JSON.stringify(summary, null, 2));
}
