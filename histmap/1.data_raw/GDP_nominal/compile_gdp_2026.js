let { execFileSync } = require("child_process");
let fs = require("fs");
let JSON5 = require("json5");
let path = require("path");

/**
 * Compiles genuine 2026 GDP Nominal and PPP national/world datasets from IMF WEO DataMapper APIs.
 */
global.CompileGDP2026 = class {
  /**
   * Fetches JSON from an HTTPS endpoint using curl.exe so Akamai-protected IMF DataMapper endpoints resolve reliably.
   *
   * @param {string} arg0_url
   * @returns {Object}
   */
  static fetchCurlJSON (arg0_url) {
    //Convert from parameters
    let url = arg0_url;

    //Declare local instance variables
    let raw_text = execFileSync("curl.exe", ["-sS", "--max-time", "30", url], {
      encoding: "utf8",
      maxBuffer: 64*1024*1024
    });

    //Return statement
    return JSON.parse(raw_text);
  }

  /**
   * Parses existing Eoscala national CSV lines, replaces or appends the 2026 row, and writes the updated CSV.
   *
   * @param {string} arg0_csv_path
   * @param {Object} arg1_options
   *  @param {Object} arg1_options.primary_series
   *  @param {Object} arg1_options.rpch_series
   *  @param {string} arg1_options.mode
   *  @param {number} arg1_options.us_defl_2026
   * @returns {Object}
   */
  static updateNationalCSV (arg0_csv_path, arg1_options) {
    //Convert from parameters
    let csv_path = arg0_csv_path;
    let options = (arg1_options) ? arg1_options : {};

    //Declare local instance variables
    let lines = fs.readFileSync(csv_path, "utf8").trimEnd().split(/\r?\n/);
    let headers = lines[0].split(",");
    let kept_lines = [];
    let row_2025 = null;

    for (let i = 0; i < lines.length; i++) {
      let cols = lines[i].split(",");
      if (i >= 2 && cols[0] === "2026") continue;
      kept_lines.push(lines[i]);
      if (i >= 2 && cols[0] === "2025") row_2025 = cols;
    }

    if (!row_2025)
      throw new Error(`[compile_gdp_2026] Missing 2025 anchor row in ${csv_path}`);

    let world_rpch = options.rpch_series?.WEOWORLD?.["2026"];
    let world_nom_ratio = (
      options.primary_series?.WEOWORLD?.["2026"] > 0 &&
      options.primary_series?.WEOWORLD?.["2025"] > 0
    ) ? (options.primary_series.WEOWORLD["2026"]/options.primary_series.WEOWORLD["2025"])/options.us_defl_2026 :
      (1 + Number(world_rpch)/100);
    let out_cols = ["2026"];
    let populated_count = 0;
    let total_2026 = 0;

    for (let i = 1; i < headers.length; i++) {
      let iso3 = headers[i].trim();
      let raw_2025 = (row_2025[i] !== undefined) ? row_2025[i].trim() : "";
      let val_2025 = parseFloat(raw_2025);

      if (!raw_2025 || !Number.isFinite(val_2025)) {
        out_cols.push("");
        continue;
      }

      let imf_2025 = options.primary_series?.[iso3]?.["2025"];
      let imf_2026 = options.primary_series?.[iso3]?.["2026"];
      let rpch_2026 = options.rpch_series?.[iso3]?.["2026"];
      let val_2026;

      if (options.mode === "ppp") {
        if (Number.isFinite(Number(rpch_2026))) {
          val_2026 = val_2025*(1 + Number(rpch_2026)/100);
        } else if (imf_2026 > 0 && imf_2025 > 0) {
          val_2026 = val_2025*(imf_2026/imf_2025)/options.us_defl_2026;
        } else {
          val_2026 = val_2025*(1 + Number(world_rpch)/100);
        }
      } else {
        if (imf_2026 > 0 && imf_2025 > 0) {
          val_2026 = val_2025*(imf_2026/imf_2025)/options.us_defl_2026;
        } else if (Number.isFinite(Number(rpch_2026))) {
          val_2026 = val_2025*(1 + Number(rpch_2026)/100);
        } else {
          val_2026 = val_2025*world_nom_ratio;
        }
      }

      out_cols.push(val_2026.toFixed(2));
      total_2026 += val_2026;
      populated_count++;
    }

    kept_lines.push(out_cols.join(","));
    fs.writeFileSync(csv_path, `${kept_lines.join("\n")}\n`);

    //Return statement
    return { populated_count: populated_count, total_2026: total_2026 };
  }

  /**
   * Executes IMF WEO 2026 compilation across nominal/PPP national CSVs and world JSON5 files.
   *
   * @param {Object} [arg0_options]
   * @returns {Object}
   */
  static run (arg0_options) {
    //Convert from parameters
    let options = (arg0_options) ? arg0_options : {};

    //Declare local instance variables
    let root_path = (options.root_dir) ? options.root_dir : path.resolve(__dirname, "../../..");
    let nom_csv_path = path.join(root_path, "histmap/1.data_raw/GDP_nominal/gdp_national_eoscala_1.4.csv");
    let nom_json_path = path.join(root_path, "histmap/1.data_raw/GDP_nominal/gdp_world_eoscala_1.4.json5");
    let ppp_csv_path = path.join(root_path, "histmap/1.data_raw/GDP_PPP/gdp_ppp_national_eoscala_1.4.csv");
    let ppp_json_path = path.join(root_path, "histmap/1.data_raw/GDP_PPP/gdp_ppp_world_eoscala_1.4.json5");

    let ngdpd = this.fetchCurlJSON("https://www.imf.org/external/datamapper/api/v1/NGDPD").values.NGDPD;
    let pppgdp = this.fetchCurlJSON("https://www.imf.org/external/datamapper/api/v1/PPPGDP").values.PPPGDP;
    let ngdp_rpch = this.fetchCurlJSON("https://www.imf.org/external/datamapper/api/v1/NGDP_RPCH").values.NGDP_RPCH;
    let pcpipch = this.fetchCurlJSON("https://www.imf.org/external/datamapper/api/v1/PCPIPCH").values.PCPIPCH;

    let us_defl_2026 = (ngdpd.USA["2026"]/ngdpd.USA["2025"])/(1 + ngdp_rpch.USA["2026"]/100);
    if (!Number.isFinite(us_defl_2026) || us_defl_2026 < 0.95 || us_defl_2026 > 1.15)
      throw new Error(`[compile_gdp_2026] Implausible US GDP deflator factor for 2026: ${us_defl_2026}`);

    let ppp_res = this.updateNationalCSV(ppp_csv_path, {
      mode: "ppp",
      primary_series: pppgdp,
      rpch_series: ngdp_rpch,
      us_defl_2026: us_defl_2026
    });
    let nom_res = this.updateNationalCSV(nom_csv_path, {
      mode: "nominal",
      primary_series: ngdpd,
      rpch_series: ngdp_rpch,
      us_defl_2026: us_defl_2026
    });

    //Update World PPP JSON5
    let ppp_world = JSON5.parse(fs.readFileSync(ppp_json_path, "utf8"));
    let world_rpch_2026 = Number(ngdp_rpch.WEOWORLD["2026"]);
    let ppp_2026_val = Number((ppp_world.world_bank.gdp_ppp["2025"]*(1 + world_rpch_2026/100)).toFixed(2));
    ppp_world.world_bank.gdp_ppp["2026"] = ppp_2026_val;
    fs.writeFileSync(ppp_json_path, `${JSON5.stringify(ppp_world, null, 2)}\n`);

    //Reconstruct cumulative US GDP deflator (2000 = 1.0) for nominal world GDP (1991-2026)
    let us_defl = { 2000: 1.0 };
    for (let y = 2001; y <= 2026; y++) {
      let factor = (ngdpd.USA[y]/ngdpd.USA[y - 1])/(1 + ngdp_rpch.USA[y]/100);
      us_defl[y] = us_defl[y - 1]*factor;
    }
    for (let y = 1999; y >= 1991; y--) {
      let factor = (ngdpd.USA[y + 1]/ngdpd.USA[y])/(1 + ngdp_rpch.USA[y + 1]/100);
      us_defl[y] = us_defl[y + 1]/factor;
    }

    let nom_world = JSON5.parse(fs.readFileSync(nom_json_path, "utf8"));
    let world_nom_series = {};
    for (let y = 1991; y <= 2026; y++) {
      let w_trillions = (ngdpd.WEOWORLD[y]/1000)/us_defl[y];
      world_nom_series[String(y)] = Number(w_trillions.toFixed(2));
    }
    nom_world.world_bank = {
      gdp: world_nom_series,
      scalar: 1000000000000
    };
    let header_comment = "//IMF WEO nominal world GDP deflated to constant 2000 USD; Nordhaus pre-1991 baseline preserved\n";
    fs.writeFileSync(nom_json_path, `${header_comment}${JSON5.stringify(nom_world, null, 2)}\n`);

    //Return statement
    return {
      nom_res: nom_res,
      nom_world_2025: world_nom_series["2025"],
      nom_world_2026: world_nom_series["2026"],
      ppp_res: ppp_res,
      ppp_world_2026_raw: ppp_2026_val,
      ppp_world_2026_usd: ppp_2026_val*ppp_world.world_bank.scalar,
      us_cpi_2026_pct: pcpipch.USA?.["2026"],
      us_defl_2026: us_defl_2026
    };
  }
};

if (require.main === module) {
  let summary = CompileGDP2026.run();
  console.log("[compile_gdp_2026] Completed:", JSON.stringify(summary, null, 2));
}
