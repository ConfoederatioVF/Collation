let fs = require("fs");
let path = require("path");
let readline = require("readline");

/**
 * Copies updated Dec 2026 WID CSVs (never touching README.md) and streams all WID_data_*.csv
 * files to regenerate wealth_income_WID/json/*.json plus gptinc Gini extract.
 */
global.CompileWID2026 = class {
  static PRIORITY_SUFFIXES = ["996j", "996i", "992j", "992i", "999j", "999i"];
  static VARIABLES = {
    discretionary_income: ["asavho", "aindgo"],
    disposable_income: ["aconhn", "asavhn"],
    net_income: ["aptinc"],
    net_wealth: ["ahweal"]
  };

  /**
   * Copies refreshed WID CSV files from the extracted archive directory into input_dir without touching README.md.
   *
   * @param {string} arg0_extracted_dir
   * @param {string} arg1_target_dir
   * @returns {number}
   */
  static syncCSVFiles (arg0_extracted_dir, arg1_target_dir) {
    //Convert from parameters
    let extracted_dir = arg0_extracted_dir;
    let target_dir = arg1_target_dir;

    //Guard clauses
    if (!fs.existsSync(extracted_dir)) return 0;

    //Declare local instance variables
    let entries = fs.readdirSync(extracted_dir);
    let copied_count = 0;

    for (let i = 0; i < entries.length; i++) {
      let name = entries[i];
      let is_data = name.startsWith("WID_data_") && name.endsWith(".csv");
      let is_countries = (name === "WID_countries.csv");
      if (!is_data && !is_countries) continue;

      fs.copyFileSync(path.join(extracted_dir, name), path.join(target_dir, name));
      copied_count++;
    }

    //Return statement
    return copied_count;
  }

  /**
   * Detects the reference constant-currency base year from WID_data_US.csv (inyixx999i === 1).
   *
   * @param {string} arg0_us_csv_path
   * @returns {Promise<number>}
   */
  static async detectBaseYear (arg0_us_csv_path) {
    //Convert from parameters
    let us_csv_path = arg0_us_csv_path;

    //Declare local instance variables
    let best_diff = Infinity;
    let detected_year = 2025;
    let rl = readline.createInterface({
      crlfDelay: Infinity,
      input: fs.createReadStream(us_csv_path, { encoding: "utf8" })
    });

    for await (let line of rl) {
      let parts = line.split(";");
      if (parts.length < 5 || parts[1] !== "inyixx999i") continue;
      let yr = parseInt(parts[3], 10);
      let val = parseFloat(parts[4]);
      if (!Number.isFinite(yr) || !Number.isFinite(val)) continue;
      let diff = Math.abs(val - 1);
      if (diff < best_diff || (diff === best_diff && yr > detected_year)) {
        best_diff = diff;
        detected_year = yr;
      }
    }

    //Return statement
    return detected_year;
  }

  /**
   * Streams one WID_data_*.csv file and merges currency-converted series into output maps.
   *
   * @param {string} arg0_csv_path
   * @param {number} arg1_deflator
   * @param {Object} arg2_out_vars
   * @param {Object} arg3_out_gini
   * @returns {Promise<void>}
   */
  static async processCountryCSV (arg0_csv_path, arg1_deflator, arg2_out_vars, arg3_out_gini) {
    //Convert from parameters
    let csv_path = arg0_csv_path;
    let deflator = arg1_deflator;
    let out_vars = arg2_out_vars;
    let out_gini = arg3_out_gini;

    //Declare local instance variables
    let all_prefixes = [
      "aptinc", "aconhn", "asavhn", "asavho", "aindgo", "ahweal",
      "gptinc", "xlceux", "xlceuxi", "alceux", "alceuxi"
    ];
    let basename = path.basename(csv_path);
    let iso_code = basename.replace("WID_data_", "").replace(".csv", "");
    let raw_by_year = {};
    let rl = readline.createInterface({
      crlfDelay: Infinity,
      input: fs.createReadStream(csv_path, { encoding: "utf8" })
    });

    for await (let line of rl) {
      let parts = line.split(";");
      if (parts.length < 5) continue;
      let variable = parts[1];
      let percentile = parts[2];
      let year_str = parts[3];
      let val = parseFloat(parts[4]);
      if (!variable || !year_str || !Number.isFinite(val)) continue;

      let matched_prefix = null;
      for (let i = 0; i < all_prefixes.length; i++) {
        if (variable.startsWith(all_prefixes[i])) {
          matched_prefix = all_prefixes[i];
          break;
        }
      }
      if (!matched_prefix) continue;

      let is_fx = (
        matched_prefix === "xlceux" || matched_prefix === "xlceuxi" ||
        matched_prefix === "alceux" || matched_prefix === "alceuxi"
      );
      if (is_fx) {
        if (!raw_by_year[year_str]) raw_by_year[year_str] = {};
        let is_xl = matched_prefix.startsWith("xl");
        let is_999 = variable.endsWith("999i");
        let rank = (is_xl ? 2 : 0) + (is_999 ? 1 : 0);
        if (raw_by_year[year_str].fx_rank === undefined || rank >= raw_by_year[year_str].fx_rank) {
          raw_by_year[year_str].fx = val;
          raw_by_year[year_str].fx_rank = rank;
        }
        continue;
      }

      if (percentile !== "p0p100") continue;
      let suffix = variable.slice(matched_prefix.length);
      if (!this.PRIORITY_SUFFIXES.includes(suffix)) continue;

      if (!raw_by_year[year_str]) raw_by_year[year_str] = {};
      if (!raw_by_year[year_str][matched_prefix]) raw_by_year[year_str][matched_prefix] = {};
      raw_by_year[year_str][matched_prefix][suffix] = val;
    }

    //Find most recent valid base exchange rate
    let base_exchange_rate = 1;
    let available_years = Object.keys(raw_by_year).map(Number).filter(Number.isFinite).sort((a, b) => b - a);
    for (let i = 0; i < available_years.length; i++) {
      let yr_data = raw_by_year[String(available_years[i])];
      if (yr_data && Number.isFinite(yr_data.fx) && yr_data.fx > 0) {
        base_exchange_rate = yr_data.fx;
        break;
      }
    }

    let var_names = Object.keys(this.VARIABLES);
    for (let v_i = 0; v_i < var_names.length; v_i++) {
      let var_name = var_names[v_i];
      let pref_list = this.VARIABLES[var_name];
      let country_map = {};

      for (let i = 0; i < available_years.length; i++) {
        let yr_str = String(available_years[available_years.length - 1 - i]);
        let yr_data = raw_by_year[yr_str];
        let found_count = 0;
        let year_sum = 0;

        for (let p_i = 0; p_i < pref_list.length; p_i++) {
          let pref = pref_list[p_i];
          if (!yr_data[pref]) continue;
          let best_suffix = this.PRIORITY_SUFFIXES.find((s) => yr_data[pref][s] !== undefined);
          if (best_suffix) {
            year_sum += (yr_data[pref][best_suffix]/base_exchange_rate)*deflator;
            found_count++;
          }
        }
        if (found_count === pref_list.length && pref_list.length > 0)
          country_map[yr_str] = year_sum;
      }
      if (Object.keys(country_map).length > 0) out_vars[var_name][iso_code] = country_map;
    }

    //Extract gptinc Gini series (>= 2015) for compile_gini_2026
    let gini_map = {};
    for (let i = 0; i < available_years.length; i++) {
      let yr = available_years[available_years.length - 1 - i];
      if (yr < 2015) continue;
      let yr_data = raw_by_year[String(yr)];
      if (!yr_data.gptinc) continue;
      let best_suffix = this.PRIORITY_SUFFIXES.find((s) => yr_data.gptinc[s] !== undefined);
      if (best_suffix) {
        let val = yr_data.gptinc[best_suffix];
        if (Number.isFinite(val) && val > 0 && val < 1) gini_map[String(yr)] = val;
      }
    }
    if (Object.keys(gini_map).length > 0) out_gini[iso_code] = gini_map;
  }

  /**
   * Executes full Dec 2026 WID refresh and JSON cache regeneration.
   *
   * @param {Object} [arg0_options]
   * @returns {Promise<Object>}
   */
  static async run (arg0_options) {
    //Convert from parameters
    let options = (arg0_options) ? arg0_options : {};

    //Declare local instance variables
    let root_path = (options.root_dir) ? options.root_dir : path.resolve(__dirname, "../../..");
    let extracted_dir = path.join(root_path, "tests/wid_refresh_tmp/extracted");
    let target_dir = path.join(root_path, "histmap/1.data_raw/wealth_income_WID");
    let json_dir = path.join(target_dir, "json");
    let gini_extract_path = path.join(root_path, "tests/wid_refresh_tmp/wid_gini_extract.json");

    let copied_files = this.syncCSVFiles(extracted_dir, target_dir);
    let base_year = await this.detectBaseYear(path.join(target_dir, "WID_data_US.csv"));
    let cpi_base = (base_year === 2026) ? 326.031*1.036 : 326.031;
    let deflator = (174.6/cpi_base)*0.9004;

    if (!fs.existsSync(json_dir)) fs.mkdirSync(json_dir, { recursive: true });

    let out_vars = {
      discretionary_income: {},
      disposable_income: {},
      net_income: {},
      net_wealth: {}
    };
    let out_gini = {};
    let csv_files = fs.readdirSync(target_dir)
      .filter((f) => f.startsWith("WID_data_") && f.endsWith(".csv"))
      .sort();

    for (let i = 0; i < csv_files.length; i++)
      await this.processCountryCSV(path.join(target_dir, csv_files[i]), deflator, out_vars, out_gini);

    let max_years = {};
    let var_names = Object.keys(out_vars);
    for (let i = 0; i < var_names.length; i++) {
      let v_name = var_names[i];
      fs.writeFileSync(path.join(json_dir, `${v_name}.json`), JSON.stringify(out_vars[v_name], null, 2));

      let max_yr = -Infinity;
      let countries = Object.keys(out_vars[v_name]);
      for (let c_i = 0; c_i < countries.length; c_i++) {
        let yrs = Object.keys(out_vars[v_name][countries[c_i]]).map(Number);
        for (let y_i = 0; y_i < yrs.length; y_i++)
          if (yrs[y_i] > max_yr) max_yr = yrs[y_i];
      }
      max_years[v_name] = max_yr;
    }

    if (!fs.existsSync(path.dirname(gini_extract_path)))
      fs.mkdirSync(path.dirname(gini_extract_path), { recursive: true });
    fs.writeFileSync(gini_extract_path, JSON.stringify(out_gini));

    //Return statement
    return {
      base_year: base_year,
      copied_files: copied_files,
      csv_files_processed: csv_files.length,
      deflator: deflator,
      max_years: max_years,
      wid_gini_countries: Object.keys(out_gini).length
    };
  }
};

if (require.main === module) {
  CompileWID2026.run()
    .then((summary) => console.log("[compile_wid_2026] Completed:", JSON.stringify(summary, null, 2)))
    .catch((err) => {
      console.error("[compile_wid_2026] Failed:", err);
      process.exit(1);
    });
}
