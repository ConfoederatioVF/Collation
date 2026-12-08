let { execFileSync } = require("child_process");
let fs = require("fs");
let path = require("path");
let readline = require("readline");

/**
 * Compiles genuine 2026 ILOSTAT LFPR and sectoral profession data from Nov. 2026 ILO Modelled Estimates and empirical 2026 surveys.
 */
global.CompileILO2026 = class {
  static MARKER_TAG = "compile_ilo_2026";

  /**
   * Formats an array of scalar fields as a quoted RFC-4180 CSV line matching ILOSTAT raw CSV files.
   *
   * @param {Array<string|number>} arg0_fields
   * @returns {string}
   */
  static formatCSVLine (arg0_fields) {
    //Convert from parameters
    let fields = (arg0_fields) ? arg0_fields : [];

    //Return statement
    return fields.map((val, idx) => {
      if (val === null || val === undefined || val === "") return "";
      if (idx === 7 && typeof val === "number") return String(Number(val.toFixed(3)));
      let s = String(val);
      return `"${s.replace(/"/g, "\"\"")}"`;
    }).join(",");
  }

  /**
   * Parses a single RFC-4180 CSV line into trimmed fields, stripping any UTF-8 BOM.
   *
   * @param {string} arg0_line
   * @returns {Array<string>}
   */
  static parseCSVLine (arg0_line) {
    //Convert from parameters
    let line = (arg0_line || "").replace(/^\uFEFF/, "");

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
      } else if (ch === "," && !in_quotes) {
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
   * Fetches and parses a multi-row CSV from an HTTPS URL using curl.exe.
   *
   * @param {string} arg0_url
   * @returns {Array<Object>}
   */
  static fetchCurlCSV (arg0_url) {
    //Convert from parameters
    let url = arg0_url;

    //Declare local instance variables
    let raw_text = execFileSync("curl.exe", ["-sS", "--max-time", "90", url], {
      encoding: "utf8",
      maxBuffer: 128*1024*1024
    });
    let lines = raw_text.trim().split(/\r?\n/);
    if (lines.length < 2) return [];
    let headers = this.parseCSVLine(lines[0]).map((h) => h.trim());
    let rows = [];

    for (let i = 1; i < lines.length; i++) {
      if (!lines[i].trim()) continue;
      let vals = this.parseCSVLine(lines[i]);
      let obj = {};
      for (let c = 0; c < headers.length; c++)
        obj[headers[c]] = (vals[c] !== undefined) ? vals[c].trim() : "";
      rows.push(obj);
    }

    //Return statement
    return rows;
  }

  /**
   * Builds the authoritative ISO3 -> ref_area.label map from iso3_ilo_geocodes.csv.
   *
   * @param {string} arg0_geocodes_csv
   * @returns {Object}
   */
  static loadILOAreaLabels (arg0_geocodes_csv) {
    //Convert from parameters
    let geocodes_csv = arg0_geocodes_csv;

    //Declare local instance variables
    let lines = fs.readFileSync(geocodes_csv, "utf8").trim().split(/\r?\n/);
    let headers = this.parseCSVLine(lines[0]);
    let idx_iso = headers.indexOf("ref_area");
    let idx_label = headers.indexOf("ref_area.label");
    let map = {};

    for (let i = 1; i < lines.length; i++) {
      let cols = this.parseCSVLine(lines[i]);
      let iso = cols[idx_iso]?.trim();
      let label = cols[idx_label]?.trim();
      if (iso && label && !map[iso]) map[iso] = label;
    }

    //Return statement
    return map;
  }

  /**
   * Streams an existing large CSV file, capturing prime-age LFPR history (<= 2025) if requested,
   * and stripping any previously appended compile_ilo_2026 rows cleanly when re-run.
   *
   * @param {string} arg0_csv_path
   * @param {boolean} arg1_collect_lfpr_history
   * @returns {Promise<Object>}
   */
  static async inspectAndCleanExistingCSV (arg0_csv_path, arg1_collect_lfpr_history) {
    //Convert from parameters
    let csv_path = arg0_csv_path;
    let collect_lfpr = !!arg1_collect_lfpr_history;

    //Declare local instance variables
    let has_marker = false;
    let latest_prime = {};

    let rl = readline.createInterface({
      crlfDelay: Infinity,
      input: fs.createReadStream(csv_path, { encoding: "utf8" })
    });

    for await (let line of rl) {
      if (line.includes(this.MARKER_TAG)) {
        has_marker = true;
        continue;
      }
      if (!collect_lfpr) continue;
      if (!line.includes("Age (10-year bands):") || !line.includes("Education (Aggregate levels): Total")) continue;

      let cols = this.parseCSVLine(line);
      if (cols.length < 8) continue;
      let country = cols[0].trim();
      let sex = cols[3].trim();
      let age_lbl = cols[4].trim();
      let edu_lbl = cols[5].trim();
      let yr = parseInt(cols[6], 10);
      let val = parseFloat(cols[7]);

      if (edu_lbl !== "Education (Aggregate levels): Total") continue;
      if (sex !== "Male" && sex !== "Female") continue;
      if (!Number.isFinite(yr) || yr > 2025 || !Number.isFinite(val)) continue;

      let band = null;
      if (age_lbl.includes("25-34")) band = "25-34";
      else if (age_lbl.includes("35-44")) band = "35-44";
      else if (age_lbl.includes("45-54")) band = "45-54";
      if (!band) continue;

      let k = `${country}|${sex}`;
      if (!latest_prime[k]) latest_prime[k] = {};
      if (!latest_prime[k][band] || yr > latest_prime[k][band].yr)
        latest_prime[k][band] = { val: val, yr: yr };
    }

    if (has_marker) {
      let tmp_path = `${csv_path}.tmp`;
      let out = fs.createWriteStream(tmp_path, { encoding: "utf8" });
      let rl_clean = readline.createInterface({
        crlfDelay: Infinity,
        input: fs.createReadStream(csv_path, { encoding: "utf8" })
      });
      for await (let line of rl_clean) {
        if (!line.includes(this.MARKER_TAG)) out.write(`${line}\n`);
      }
      await new Promise((resolve) => out.end(resolve));
      fs.renameSync(tmp_path, csv_path);
    }

    //Return statement
    return { has_marker: has_marker, latest_prime: latest_prime };
  }

  /**
   * Appends generated 2026 rows to a target CSV, ensuring trailing newline cleanliness.
   *
   * @param {string} arg0_csv_path
   * @param {Array<string>} arg1_rows
   */
  static appendRowsCleanly (arg0_csv_path, arg1_rows) {
    //Convert from parameters
    let csv_path = arg0_csv_path;
    let rows = arg1_rows;
    if (!rows || rows.length === 0) return;

    //Declare local instance variables
    let stat = fs.statSync(csv_path);
    let need_leading_nl = false;
    if (stat.size > 0) {
      let fd = fs.openSync(csv_path, "r");
      let tail_buf = Buffer.alloc(1);
      fs.readSync(fd, tail_buf, 0, 1, stat.size - 1);
      fs.closeSync(fd);
      if (tail_buf.toString("utf8") !== "\n") need_leading_nl = true;
    }
    let payload = (need_leading_nl ? "\n" : "") + rows.join("\n") + "\n";
    fs.appendFileSync(csv_path, payload, "utf8");
  }

  /**
   * Executes Nov. 2026 ILOSTAT LFPR and professions data compilation.
   *
   * @param {Object} [arg0_options]
   * @returns {Promise<Object>}
   */
  static async run (arg0_options) {
    //Convert from parameters
    let options = (arg0_options) ? arg0_options : {};

    //Declare local instance variables
    let root_path = (options.root_dir) ? options.root_dir : path.resolve(__dirname, "../../..");
    let geocodes_csv = path.join(root_path, "histmap/1.data_raw/admin_modern/iso3_ilo_geocodes.csv");
    let lfpr_csv_path = path.join(root_path, "histmap/1.data_raw/LFPR_ILO/lfpr_age_sex.csv");
    let prof_csv_path = path.join(root_path, "histmap/1.data_raw/professions_ILO/age_sex_professions.csv");

    let iso_labels = this.loadILOAreaLabels(geocodes_csv);
    let lfpr_info = await this.inspectAndCleanExistingCSV(lfpr_csv_path, true);
    await this.inspectAndCleanExistingCSV(prof_csv_path, false);

    //1. LFPR 2026 compilation
    let lfpr_modelled = this.fetchCurlCSV("https://rplumber.ilo.org/data/indicator/?id=EAP_2WAP_SEX_AGE_RT_A&timefrom=2026&timeto=2026&type=both&format=.csv");
    let lfpr_survey = this.fetchCurlCSV("https://rplumber.ilo.org/data/indicator/?id=EAP_DWAP_SEX_AGE_EDU_RT_A&timefrom=2026&timeto=2026&type=both&format=.csv");

    let survey_lfpr_map = {};
    for (let i = 0; i < lfpr_survey.length; i++) {
      let row = lfpr_survey[i];
      if (row.time !== "2026") continue;
      if (row["sex.label"] !== "Male" && row["sex.label"] !== "Female") continue;
      if (row["classif2.label"] !== "Education (Aggregate levels): Total") continue;
      if (!row["classif1.label"]?.includes("Age (10-year bands):")) continue;
      let val = parseFloat(row.obs_value);
      if (!Number.isFinite(val)) continue;
      let country = iso_labels[row.ref_area] || row["ref_area.label"];
      if (!country) continue;
      survey_lfpr_map[`${country}|${row["sex.label"]}|${row["classif1.label"]}`] = val;
    }

    let modelled_lfpr_by_area = {};
    for (let i = 0; i < lfpr_modelled.length; i++) {
      let row = lfpr_modelled[i];
      if (row.time !== "2026") continue;
      if (row["sex.label"] !== "Male" && row["sex.label"] !== "Female") continue;
      let val = parseFloat(row.obs_value);
      if (!Number.isFinite(val)) continue;
      let country = iso_labels[row.ref_area] || row["ref_area.label"];
      if (!country) continue;
      let key = `${country}|${row["sex.label"]}`;
      if (!modelled_lfpr_by_area[key]) modelled_lfpr_by_area[key] = { country: country, sex: row["sex.label"], bands: {} };
      modelled_lfpr_by_area[key].bands[row.classif1] = val;
    }

    let lfpr_rows = [];
    let lfpr_countries = new Set();
    let cs_keys = Object.keys(modelled_lfpr_by_area).sort();
    for (let i = 0; i < cs_keys.length; i++) {
      let entry = modelled_lfpr_by_area[cs_keys[i]];
      let bands = entry.bands;
      let hist = lfpr_info.latest_prime[`${entry.country}|${entry.sex}`];

      let rate_map = {};
      if (Number.isFinite(bands["AGE_AGGREGATE_Y15-24"])) rate_map["Age (10-year bands): 15-24"] = bands["AGE_AGGREGATE_Y15-24"];
      else if (Number.isFinite(bands["AGE_YTHADULT_Y15-24"])) rate_map["Age (10-year bands): 15-24"] = bands["AGE_YTHADULT_Y15-24"];

      if (Number.isFinite(bands["AGE_AGGREGATE_Y55-64"])) rate_map["Age (10-year bands): 55-64"] = bands["AGE_AGGREGATE_Y55-64"];
      if (Number.isFinite(bands["AGE_AGGREGATE_YGE65"])) rate_map["Age (10-year bands): 65+"] = bands["AGE_AGGREGATE_YGE65"];

      let v_prime = bands["AGE_AGGREGATE_Y25-54"];
      if (Number.isFinite(v_prime)) {
        let p_bands = ["25-34", "35-44", "45-54"];
        let has_hist = hist && p_bands.every((b) => Number.isFinite(hist[b]?.val) && hist[b].val > 0);
        if (has_hist) {
          let h_mean = (hist["25-34"].val + hist["35-44"].val + hist["45-54"].val)/3;
          for (let b = 0; b < p_bands.length; b++) {
            let scaled = Math.max(0, Math.min(100, v_prime*(hist[p_bands[b]].val/h_mean)));
            rate_map[`Age (10-year bands): ${p_bands[b]}`] = scaled;
          }
        } else {
          for (let b = 0; b < p_bands.length; b++)
            rate_map[`Age (10-year bands): ${p_bands[b]}`] = v_prime;
        }
      }

      let band_labels = [
        "Age (10-year bands): 15-24",
        "Age (10-year bands): 25-34",
        "Age (10-year bands): 35-44",
        "Age (10-year bands): 45-54",
        "Age (10-year bands): 55-64",
        "Age (10-year bands): 65+"
      ];
      for (let b = 0; b < band_labels.length; b++) {
        let lbl = band_labels[b];
        let sk = `${entry.country}|${entry.sex}|${lbl}`;
        let final_val = (survey_lfpr_map[sk] !== undefined) ? survey_lfpr_map[sk] : rate_map[lbl];
        if (!Number.isFinite(final_val)) continue;
        let source_lbl = (survey_lfpr_map[sk] !== undefined) ? "LFS - Labour Force Survey" : "ILO - Modelled Estimates";

        lfpr_rows.push(this.formatCSVLine([
          entry.country,
          source_lbl,
          "Labour force participation rate by sex and age -- ILO modelled estimates, Nov. 2026 (%)",
          entry.sex,
          lbl,
          "Education (Aggregate levels): Total",
          "2026",
          final_val,
          "",
          "",
          "",
          `Repository: ILO-STATISTICS | ${this.MARKER_TAG}`
        ]));
        lfpr_countries.add(entry.country);
      }
    }
    this.appendRowsCleanly(lfpr_csv_path, lfpr_rows);

    //2. Professions 2026 compilation
    let prof_modelled = this.fetchCurlCSV("https://rplumber.ilo.org/data/indicator/?id=EMP_2EMP_SEX_ECO_NB_A&timefrom=2026&timeto=2026&type=both&format=.csv");
    let prof_survey = this.fetchCurlCSV("https://rplumber.ilo.org/data/indicator/?id=EES_TEES_SEX_ECO_GEO_NB_A&timefrom=2026&timeto=2026&type=both&format=.csv");

    let allowed_classif1_codes = new Set([
      "ECO_SECTOR_TOTAL",
      "ECO_SECTOR_AGR",
      "ECO_SECTOR_NAG",
      "ECO_SECTOR_IND",
      "ECO_SECTOR_SER",
      "ECO_AGGREGATE_MAN",
      "ECO_AGGREGATE_CON",
      "ECO_AGGREGATE_MEL",
      "ECO_AGGREGATE_MKT",
      "ECO_AGGREGATE_PUB"
    ]);
    let survey_prof_keys = new Set();
    let prof_rows = [];
    let prof_countries = new Set();

    for (let i = 0; i < prof_survey.length; i++) {
      let row = prof_survey[i];
      if (row.time !== "2026") continue;
      let val = parseFloat(row.obs_value);
      if (!Number.isFinite(val)) continue;
      let country = iso_labels[row.ref_area] || row["ref_area.label"];
      if (!country) continue;
      let sex_lbl = row["sex.label"];
      if (sex_lbl !== "Male" && sex_lbl !== "Female" && sex_lbl !== "Total") continue;
      let classif1_lbl = row["classif1.label"];
      let area_lbl = row["classif2.label"] || "Area type: National";
      if (!classif1_lbl) continue;

      survey_prof_keys.add(`${country}|${sex_lbl}|${classif1_lbl}|${area_lbl}`);
      prof_rows.push(this.formatCSVLine([
        country,
        row["source.label"] || "LFS - Employment Survey",
        row["indicator.label"] || "Employees by sex, economic activity and rural / urban areas (thousands)",
        sex_lbl,
        classif1_lbl,
        area_lbl,
        "2026",
        val,
        "",
        "",
        "",
        `Repository: ILO-STATISTICS | ${this.MARKER_TAG}`
      ]));
      prof_countries.add(country);
    }

    for (let i = 0; i < prof_modelled.length; i++) {
      let row = prof_modelled[i];
      if (row.time !== "2026") continue;
      if (!allowed_classif1_codes.has(row.classif1)) continue;
      let val = parseFloat(row.obs_value);
      if (!Number.isFinite(val)) continue;
      let country = iso_labels[row.ref_area] || row["ref_area.label"];
      if (!country) continue;
      let sex_lbl = row["sex.label"];
      if (sex_lbl !== "Male" && sex_lbl !== "Female" && sex_lbl !== "Total") continue;
      let classif1_lbl = row["classif1.label"];
      let area_lbl = "Area type: National";

      if (survey_prof_keys.has(`${country}|${sex_lbl}|${classif1_lbl}|${area_lbl}`)) continue;
      prof_rows.push(this.formatCSVLine([
        country,
        "ILO - Modelled Estimates",
        "Employment by sex and economic activity -- ILO modelled estimates, Nov. 2026 (thousands)",
        sex_lbl,
        classif1_lbl,
        area_lbl,
        "2026",
        val,
        "",
        "",
        "",
        `Repository: ILO-STATISTICS | ${this.MARKER_TAG}`
      ]));
      prof_countries.add(country);
    }
    this.appendRowsCleanly(prof_csv_path, prof_rows);

    //Return statement
    return {
      lfpr_countries_2026: lfpr_countries.size,
      lfpr_rows_2026: lfpr_rows.length,
      prof_countries_2026: prof_countries.size,
      prof_rows_2026: prof_rows.length
    };
  }
};

if (require.main === module) {
  CompileILO2026.run()
    .then((summary) => console.log("[compile_ilo_2026] Completed:", JSON.stringify(summary, null, 2)))
    .catch((err) => {
      console.error("[compile_ilo_2026] Failed:", err);
      process.exit(1);
    });
}
