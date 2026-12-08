//Import libraries
let AdmZip = require("adm-zip");
let XLSX = require("xlsx");
let fs = require("node:fs");
let path = require("node:path");
let { PNG } = require("pngjs");

/**
 * Resolves `population_c14bazAAR` directories.
 * @alias c14bazAAR.getBaseDirs
 */
function getBaseDirs () {
  let base_dir = path.resolve(__dirname, "..", "..", "..");
  let raw_dir = path.join(base_dir, "histmap", "1.data_raw", "population_c14bazAAR");
  let clean_dir = path.join(base_dir, "histmap", "2.data_cleaning", "population_c14bazAAR");
  let raw_cache_dir = path.join(raw_dir, "raw_databases");
  let config_dir = path.join(clean_dir, "config");
  fs.mkdirSync(raw_cache_dir, { recursive: true });
  fs.mkdirSync(config_dir, { recursive: true });
  return { base_dir, clean_dir, config_dir, raw_cache_dir, raw_dir };
}


/**
 * Loads `4320x2160` int32 big-endian RGBA `wmobb_raster.png`.
 * @alias c14bazAAR.loadWmobbRaster
 */
function loadWmobbRaster (arg0_config_dir) {
  let raster_path = path.join(arg0_config_dir, "wmobb_raster.png");
  if (!fs.existsSync(raster_path))
    throw new Error(`wmobb_raster.png not found at ${raster_path}. Run setup_c14_prerequisites.js first.`);
  let png = PNG.sync.read(fs.readFileSync(raster_path));
  let out = new Int32Array(png.width*png.height);
  for (let i = 0; i < out.length; i++) {
    let o = i*4;
    out[i] = ((png.data[o] << 24) | (png.data[o + 1] << 16) | (png.data[o + 2] << 8) | png.data[o + 3]) | 0;
  }
  return { data: out, height: png.height, width: png.width };
}


/**
 * Downloads a cached raw file via native `fetch` if missing or forced.
 * @alias c14bazAAR.downloadFileCached
 */
async function downloadFileCached (arg0_url, arg1_dest_path, arg2_force) {
  if (fs.existsSync(arg1_dest_path) && !arg2_force && fs.statSync(arg1_dest_path).size > 500)
    return arg1_dest_path;
  console.log(`Downloading ${arg0_url} -> ${arg1_dest_path} ...`);
  try {
    let resp = await fetch(arg0_url, { headers: { "User-Agent": "Mozilla/5.0" } });
    if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
    let buf = Buffer.from(await resp.arrayBuffer());
    if (buf.length <= 500) return null;
    fs.writeFileSync(arg1_dest_path, buf);
    return arg1_dest_path;
  } catch (e) {
    console.log(`Error downloading ${arg0_url}: ${e.message}`);
    return null;
  }
}


/**
 * Normalises a radiocarbon lab code (`Ki-1234` -> `KI1234`), requiring >= 3 chars + letter + digit.
 * @alias c14bazAAR.normalizeLabnr
 */
function normalizeLabnr (arg0_lab) {
  if (arg0_lab === null || arg0_lab === undefined) return "";
  let lab_str = String(arg0_lab).trim().toUpperCase();
  if (!lab_str || lab_str === "NAN" || lab_str === "NONE" || lab_str === "NULL") return "";
  let cleaned = lab_str.replace(/[^A-Z0-9]/g, "");
  if (cleaned.length >= 3 && /[A-Z]/.test(cleaned) && /[0-9]/.test(cleaned)) return cleaned;
  return "";
}


/**
 * Parses float allowing comma decimal separator; returns `default_val` on invalid/NaN.
 * @alias c14bazAAR.parseFloatSafe
 */
function parseFloatSafe (arg0_val, arg1_default) {
  let def = (arg1_default !== undefined) ? arg1_default : null;
  if (arg0_val === null || arg0_val === undefined) return def;
  let s = String(arg0_val).trim();
  if (!s || s === "NA" || s === "NaN" || s === "nan" || s === "null" || s === "None") return def;
  let f = Number(s.replace(",", "."));
  return Number.isFinite(f) ? f : def;
}


/**
 * Validates and appends a standardised radiocarbon record.
 * @alias c14bazAAR.addRecord
 */
function addRecord (arg0_records, arg1_lab, arg2_age, arg3_err, arg4_lat, arg5_lon, arg6_site, arg7_country, arg8_sourcedb) {
  let age_f = parseFloatSafe(arg2_age);
  let err_f = parseFloatSafe(arg3_err);
  let lat_f = parseFloatSafe(arg4_lat);
  let lon_f = parseFloatSafe(arg5_lon);
  if (age_f === null || err_f === null || lat_f === null || lon_f === null) return false;
  if (age_f <= 0 || age_f > 50000) return false;
  if (err_f <= 0 || err_f > 600) return false;
  if (lat_f < -90 || lat_f > 90 || lon_f < -180 || lon_f > 180) return false;
  if (Math.abs(lat_f) < 0.0001 && Math.abs(lon_f) < 0.0001) return false;

  let cleanStr = (v) => (v !== null && v !== undefined && String(v).trim() !== "NaN") ? String(v).trim() : "";
  arg0_records.push({
    c14age: Math.round(age_f),
    c14std: Math.round(err_f),
    country: cleanStr(arg7_country),
    labnr: cleanStr(arg1_lab),
    lat: Number(lat_f.toFixed(5)),
    lon: Number(lon_f.toFixed(5)),
    site: cleanStr(arg6_site),
    sourcedb: arg8_sourcedb
  });
  return true;
}


/**
 * Parses separated CSV/TSV text (RFC-4180 quotes) returning array of row objects (or raw arrays when `no_header`).
 * @alias c14bazAAR.parseDelimitedText
 */
function parseDelimitedText (arg0_text, arg1_sep, arg2_skip_rows, arg3_no_header) {
  let text = String(arg0_text || "").replace(/^\uFEFF/, "");
  let sep = arg1_sep || ",";
  let skip_rows = arg2_skip_rows || 0;
  let rows = [];
  let row = [];
  let field = "";
  let in_q = false;

  for (let i = 0; i < text.length; i++) {
    let ch = text[i];
    if (in_q) {
      if (ch === '"' && text[i + 1] === '"') { field += '"'; i++; }
      else if (ch === '"') in_q = false;
      else field += ch;
      continue;
    }
    if (ch === '"') { in_q = true; continue; }
    if (ch === sep) { row.push(field); field = ""; continue; }
    if (ch === "\n" || ch === "\r") {
      if (ch === "\r" && text[i + 1] === "\n") i++;
      row.push(field);
      rows.push(row);
      row = [];
      field = "";
      continue;
    }
    field += ch;
  }
  if (field.length > 0 || row.length > 0) { row.push(field); rows.push(row); }
  let sliced = rows.slice(skip_rows).filter((r) => r.length > 1 || (r.length === 1 && r[0] !== ""));
  if (arg3_no_header || sliced.length === 0) return sliced;
  let hdr = sliced[0];
  let out = [];
  for (let r = 1; r < sliced.length; r++) {
    let obj = {};
    for (let c = 0; c < hdr.length; c++) obj[hdr[c]] = sliced[r][c];
    out.push(obj);
  }
  return out;
}


/**
 * Ingests all 22 global radiocarbon databases into unified raw record array.
 * @alias c14bazAAR.ingestAllDatabases
 */
async function ingestAllDatabases (arg0_raw_cache_dir) {
  let raw_cache_dir = arg0_raw_cache_dir;
  let all_raw_records = [];
  let standard_sources = [
    { name: "p3k14c", url: "https://raw.githubusercontent.com/people3k/p3k14c/refs/tags/2025.07/inst/p3k14c_scrubbed_fuzzed.csv", filename: "p3k14c.csv", sep: ",", enc: "utf8", cols: { labnr: "LabID", c14age: "Age", c14std: "Error", lat: "Lat", lon: "Long", site: "SiteName", country: "Country" } },
    { name: "nerd", url: "https://raw.githubusercontent.com/apalmisano82/NERD/main/nerd.csv", filename: "nerd.csv", sep: ",", enc: "utf8", cols: { labnr: "LabID", c14age: "CRA", c14std: "Error", lat: "Latitude", lon: "Longitude", site: "SiteName", country: "Country" } },
    { name: "aida", url: "https://raw.githubusercontent.com/apalmisano82/AIDA/main/dates.csv", filename: "aida.csv", sep: ",", enc: "utf8", cols: { labnr: "LabID", c14age: "CRA", c14std: "Error", lat: "Latitude", lon: "Longitude", site: "SiteName", country: "Country" } },
    { name: "adrac", url: "https://raw.githubusercontent.com/dirkseidensticker/aDRAC/master/aDRAC.csv", filename: "adrac.csv", sep: ",", enc: "utf8", cols: { labnr: "LABNR", c14age: "C14AGE", c14std: "C14STD", lat: "LAT", lon: "LONG", site: "SITE", country: "COUNTRY" } },
    { name: "calpal", url: "https://raw.githubusercontent.com/nevrome/CalPal-Database/master/CalPal_2020_08_20.tsv", filename: "calpal.tsv", sep: "\t", enc: "utf8", cols: { labnr: "LABNR", c14age: "C14AGE", c14std: "C14STD", lat: "LATITUDE", lon: "LONGITUDE", site: "SITE", country: "COUNTRY" } },
    { name: "caribbean", url: "https://raw.githubusercontent.com/philriris/caribbean-14C/main/data/caribbean_14C.csv", filename: "caribbean.csv", sep: ",", enc: "utf8", cols: { labnr: "LabNo", c14age: "Age", c14std: "Error", lat: "Lat", lon: "Lon", site: "SiteName", country: "Country.Territory" } },
    { name: "rxpand", url: "https://raw.githubusercontent.com/jgregoriods/rxpand/master/data/expand.csv", filename: "rxpand.csv", sep: ",", enc: "utf8", cols: { labnr: "LabCode", c14age: "C14Age", c14std: "C14SD", lat: "Latitude", lon: "Longitude", site: "Site", country: "Country" } },
    { name: "sard", url: "https://raw.githubusercontent.com/emmaloftus/Southern-African-Radiocarbon-Database/main/SARD_Mar2021_14C.csv", filename: "sard.csv", sep: ",", enc: "utf8", cols: { labnr: "Lab ID", c14age: "Date", c14std: "Uncertainty", lat: "DecdegS", lon: "DecdegE", site: "Site", country: "Country" } },
    { name: "tegiszhol", url: "https://zenodo.org/records/21756393/files/tegiszhol_c14bazaar.csv?download=1", filename: "tegiszhol.csv", sep: ",", enc: "utf8", cols: { labnr: "labnr", c14age: "c14age", c14std: "c14std", lat: "lat", lon: "lon", site: "site", country: "country" } }
  ];

  for (let src of standard_sources) {
    let dest = path.join(raw_cache_dir, src.filename);
    try {
      await downloadFileCached(src.url, dest);
      if (!fs.existsSync(dest)) continue;
      let rows = parseDelimitedText(fs.readFileSync(dest, src.enc), src.sep, 0, false);
      let c = src.cols, cnt = 0;
      for (let row of rows) {
        let lat_v = row[c.lat];
        if (src.name === "sard") {
          let f_lat = parseFloatSafe(lat_v);
          if (f_lat && f_lat > 0) lat_v = -f_lat;
        }
        if (addRecord(all_raw_records, row[c.labnr], row[c.c14age], row[c.c14std], lat_v, row[c.lon], row[c.site], row[c.country], src.name)) cnt++;
      }
      console.log(`[${src.name}] Loaded ${cnt} valid records.`);
    } catch (e) { console.log(`[${src.name}] Error: ${e.message}`); }
  }

  let readXlsxRows = (arg0_file, arg1_sheet_idx, arg2_skip_rows, arg3_as_arrays) => {
    let wb = XLSX.readFile(arg0_file, { raw: false });
    let ws = wb.Sheets[wb.SheetNames[arg1_sheet_idx || 0]];
    if (arg3_as_arrays) return XLSX.utils.sheet_to_json(ws, { header: 1, range: arg2_skip_rows || 0 });
    return XLSX.utils.sheet_to_json(ws, { range: arg2_skip_rows || 0 });
  };

  //1. EUROEVOL
  try {
    let f_d = await downloadFileCached("https://discovery.ucl.ac.uk/id/eprint/1469811/7/EUROEVOL09-07-201516-34_C14Samples.csv", path.join(raw_cache_dir, "euroevol_dates.csv"));
    let f_s = await downloadFileCached("https://discovery.ucl.ac.uk/id/eprint/1469811/9/EUROEVOL09-07-201516-34_CommonSites.csv", path.join(raw_cache_dir, "euroevol_sites.csv"));
    if (f_d && f_s) {
      let site_map = new Map();
      for (let s of parseDelimitedText(fs.readFileSync(f_s, "utf8"), ",", 0, false)) site_map.set(s.SiteID, s);
      for (let r of parseDelimitedText(fs.readFileSync(f_d, "utf8"), ",", 0, false)) {
        let s = site_map.get(r.SiteID) || {};
        addRecord(all_raw_records, r.LabCode, r.C14Age, r.C14SD, s.Latitude, s.Longitude, s.SiteName, s.Country, "euroevol");
      }
    }
  } catch (e) { console.log(`[euroevol] Error: ${e.message}`); }

  //2. RADO.NB
  try {
    let f_rad = await downloadFileCached("https://radonb.ufg.uni-kiel.de/radondaily.txt", path.join(raw_cache_dir, "radonb.txt"));
    if (f_rad) {
      for (let r of parseDelimitedText(fs.readFileSync(f_rad, "latin1"), "\t", 0, false))
        addRecord(all_raw_records, r.LABNR, r.C14AGE, r.C14STD, r.LATITUDE, r.LONGITUDE, r.SITE, r.COUNTRY, "rado.nb");
    }
  } catch (e) { console.log(`[rado.nb] Error: ${e.message}`); }

  //3. 14cpalaeolithic
  try {
    let f_pal = await downloadFileCached("https://ees.kuleuven.be/en/geography/projects/14c-palaeolithic/download/radiocarbon-palaeolithic-europe-database-v33-extract.xlsx", path.join(raw_cache_dir, "14cpalaeolithic.xlsx"));
    if (f_pal) {
      for (let r of readXlsxRows(f_pal, 0, 1, false)) {
        if (r.Method !== "AMS" && r.Method !== "14C") continue;
        let lab = r.labref, age = r.Age, err = r.pm;
        if (lab === "UCIAMS-286509") { age = 40900; err = 1400; }
        else if (lab === "VERA-8488") { age = 42081; err = 984; }
        addRecord(all_raw_records, lab, age, err, r.Lat, r.Long, r.sitename, r.country, "14cpalaeolithic");
      }
    }
  } catch (e) { console.log(`[14cpalaeolithic] Error: ${e.message}`); }

  //4. EUBAR
  try {
    let f_eubar = await downloadFileCached("https://telearchaeology.org/EUBAR/EUBAR%20def.xlsx", path.join(raw_cache_dir, "eubar.xlsx"));
    if (f_eubar) {
      let rows = readXlsxRows(f_eubar, 0, 1, true);
      for (let r of rows) addRecord(all_raw_records, r[12], r[13], r[14], r[11], r[10], r[0], r[9], "eubar");
    }
  } catch (e) { console.log(`[eubar] Error: ${e.message}`); }

  //5. AgriChange
  try {
    let f_agri = await downloadFileCached("https://zenodo.org/records/4541470/files/AgriChange_14Cdatabase.xlsx", path.join(raw_cache_dir, "agrichange.xlsx"));
    if (f_agri) {
      for (let r of readXlsxRows(f_agri, 0, 0, false)) {
        let lat = r.Lat, lon = r.Lon;
        if (!lat || String(lat).startsWith("<") || ["nd", "--", "---"].includes(String(lat))) lat = r.Lat_muni;
        if (!lon || String(lon).startsWith("<") || ["nd", "--", "---"].includes(String(lon))) lon = r.Lon_muni;
        addRecord(all_raw_records, r.LabCode, r.BP, r.SD, lat, lon, r.Site, r.Country, "agrichange");
      }
    }
  } catch (e) { console.log(`[agrichange] Error: ${e.message}`); }

  //6. AustArch
  try {
    let f_aust = await downloadFileCached("https://archaeologydataservice.ac.uk/catalogue/adsdata/arch-1661-1/dissemination/csv/Austarch_1-3_and_IDASQ_28Nov13-1.csv", path.join(raw_cache_dir, "austarch.csv"));
    if (f_aust) {
      for (let r of parseDelimitedText(fs.readFileSync(f_aust, "utf8"), ",", 0, false))
        if (r.METHOD === "Radiocarbon") addRecord(all_raw_records, r.LAB_CODE, r.AGE, r.ERROR, r.LATITUDE, r.LONGITUDE, r.SITE, "Australia", "austarch");
    }
  } catch (e) { console.log(`[austarch] Error: ${e.message}`); }

  //7. IRDD
  try {
    let f_irdd = await downloadFileCached("https://zenodo.org/records/3367518/files/Chapple%2C%20RM%202019%20Catalogue%20of%20radiocarbon%20determinations%20%26%20dendrochronology%20dates%20%28August%202019%20Release%29.xlsx", path.join(raw_cache_dir, "irdd.xlsx"));
    if (f_irdd) {
      for (let r of readXlsxRows(f_irdd, 2, 1, true))
        addRecord(all_raw_records, r[6], r[3], r[5], r[19], r[20], r[1], "Ireland", "irdd");
    }
  } catch (e) { console.log(`[irdd] Error: ${e.message}`); }

  //8. Katsianis
  try {
    let f_kat = await downloadFileCached("https://api.figshare.com/v2/file/download/23166314", path.join(raw_cache_dir, "katsianis.zip"));
    if (f_kat) {
      let z = new AdmZip(f_kat);
      let ent = z.getEntries().find((e) => e.entryName.includes("C14Samples.txt"));
      if (ent) for (let r of parseDelimitedText(ent.getData().toString("utf8"), "\t", 0, false))
        addRecord(all_raw_records, r.LabID, r.CRA, r.Error, r.Latitude, r.Longitude, r.SiteName, r.Country, "katsianis");
    }
  } catch (e) { console.log(`[katsianis] Error: ${e.message}`); }

  //9. KITE East Africa
  try {
    let f_kite = await downloadFileCached("https://dataverse.harvard.edu/api/access/datafile/:persistentId?persistentId=doi:10.7910/DVN/NJLNRJ/L8KRSL", path.join(raw_cache_dir, "kiteeastafrica.csv"));
    if (f_kite) {
      for (let r of parseDelimitedText(fs.readFileSync(f_kite, "latin1"), ",", 3, false))
        addRecord(all_raw_records, r["Lab Number"], r["Normalized Age"], r["NA Sigma"], r.Latitude, r.Longitude, r["Site Identifier"], "", "kiteeastafrica");
    }
  } catch (e) { console.log(`[kiteeastafrica] Error: ${e.message}`); }

  //10. MedAfriCarbon
  try {
    let f_med = await downloadFileCached("https://zenodo.org/records/3689716/files/data_v1.0.3.zip", path.join(raw_cache_dir, "medafricarbon.zip"));
    if (f_med) {
      let z = new AdmZip(f_med);
      let ed = z.getEntries().find((e) => e.entryName.includes("dateTable.csv"));
      let es = z.getEntries().find((e) => e.entryName.includes("siteTable.csv"));
      if (ed && es) {
        let sm = new Map();
        for (let s of parseDelimitedText(es.getData().toString("utf8"), ",", 0, false)) sm.set(s.Site_ID, s);
        for (let r of parseDelimitedText(ed.getData().toString("utf8"), ",", 0, false)) {
          let s = sm.get(r.Site_ID) || {};
          addRecord(all_raw_records, r.Lab_ID, r.CRA, r.Error, s.Decimal_Degrees_Lat, s.Decimal_Degrees_Long, s.Site_Name, s.Country, "medafricarbon");
        }
      }
    }
  } catch (e) { console.log(`[medafricarbon] Error: ${e.message}`); }

  //11. NeoNet Med
  try {
    let f_neo = await downloadFileCached("https://digitallib.unipi.it/fedora/objects/mag:2814/datastreams/MMb714bbfacf4af2ce1fd7025e3789a99b/content", path.join(raw_cache_dir, "neonet.csv"));
    if (f_neo) {
      let txt = fs.readFileSync(f_neo, "latin1");
      let first_line = txt.split(/\r?\n/, 1)[0] || "";
      let sep = (first_line.split("\t").length > first_line.split(",").length) ? "\t" : (first_line.includes(";") ? ";" : ",");
      for (let r of parseDelimitedText(txt, sep, 0, false))
        addRecord(all_raw_records, r.LabCode, r.C14Age, r.C14SD, r.Latitude, r.Longitude, r.SiteName, r.Country, "neonet");
    }
  } catch (e) { console.log(`[neonet] Error: ${e.message}`); }

  //12. NeoNet Atlantic
  try {
    let f_na = await downloadFileCached("https://digitallib.unipi.it/fedora/objects/mag:2627/datastreams/MM54ff3698c0ea78b77469ce6462c2ca36/content", path.join(raw_cache_dir, "neonetatl.csv"));
    if (f_na) {
      for (let r of parseDelimitedText(fs.readFileSync(f_na, "latin1"), "\t", 0, false))
        addRecord(all_raw_records, r.LabCode, r.C14Age, r.C14SD, r.Latitude, r.Longitude, r.SiteName, r.Country, "neonetatl");
    }
  } catch (e) { console.log(`[neonetatl] Error: ${e.message}`); }

  //13. PACEA
  try {
    let f_pac = await downloadFileCached("http://www.paleoanthro.org/media/journal/content/PA20110001_S01.zip", path.join(raw_cache_dir, "pacea.zip"));
    if (f_pac) {
      let z = new AdmZip(f_pac);
      let ent = z.getEntries().find((e) => e.entryName.includes("PA20110001_S01.txt"));
      if (ent) for (let r of parseDelimitedText(ent.getData().toString("latin1"), "\t", 1, false))
        addRecord(all_raw_records, r.Code, r.Age, r["s.dev."], r.Latitude, r.Longitude, r.Site, r.Country, "pacea");
    }
  } catch (e) { console.log(`[pacea] Error: ${e.message}`); }

  console.log(`\nTotal raw ingested radiocarbon records: ${all_raw_records.length}`);
  return all_raw_records;
}


/**
 * Multi-tier lab-code + spatial-temporal deduplication and WMO basin assignment.
 * @alias c14bazAAR.deduplicateAndAssignBasins
 */
function deduplicateAndAssignBasins (arg0_records, arg1_wmobb_raster) {
  let height = arg1_wmobb_raster.height;
  let width = arg1_wmobb_raster.width;
  let raster = arg1_wmobb_raster.data;
  let priority = {
    "14cpalaeolithic": 10, adrac: 10, agrichange: 10, aida: 10, austarch: 10,
    calpal: 8, caribbean: 10, eubar: 10, euroevol: 10, irdd: 10, katsianis: 10,
    kiteeastafrica: 10, medafricarbon: 10, neonet: 10, neonetatl: 10, nerd: 10,
    p3k14c: 5, pacea: 10, "rado.nb": 10, rxpand: 10, sard: 10, tegiszhol: 10
  };
  let getPrio = (s) => priority[s] || 1;

  let seen_labnr = new Map();
  let seen_spatial = new Map();
  for (let i = 0; i < arg0_records.length; i++) {
    let rec = arg0_records[i];
    let norm_lab = normalizeLabnr(rec.labnr);
    rec.norm_lab = norm_lab;
    if (norm_lab) {
      let ex = seen_labnr.get(norm_lab);
      if (!ex || getPrio(rec.sourcedb) > getPrio(ex.sourcedb)) seen_labnr.set(norm_lab, rec);
    } else {
      let key = `${Math.round(rec.lat/0.05)}_${Math.round(rec.lon/0.05)}_${Math.round(rec.c14age/100)}`;
      let ex = seen_spatial.get(key);
      if (!ex || getPrio(rec.sourcedb) > getPrio(ex.sourcedb)) seen_spatial.set(key, rec);
    }
  }

  let candidates = [...seen_labnr.values(), ...seen_spatial.values()];
  let deduplicated = [];
  let basin_counts = {};

  for (let rec of candidates) {
    let px = Math.max(0, Math.min(width - 1, Math.round((rec.lon + 180.0)/360.0*width)));
    let py = Math.max(0, Math.min(height - 1, Math.round((90.0 - rec.lat)/180.0*height)));
    let wmobb = raster[py*width + px];

    if (wmobb === 0) {
      for (let rad of [1, 2, 3]) {
        for (let dy = -rad; dy <= rad && wmobb === 0; dy++) {
          let ny = Math.max(0, Math.min(height - 1, py + dy));
          for (let dx = -rad; dx <= rad; dx++) {
            let nx = Math.max(0, Math.min(width - 1, px + dx));
            if (raster[ny*width + nx] > 0) { wmobb = raster[ny*width + nx]; break; }
          }
        }
        if (wmobb > 0) break;
      }
    }
    if (wmobb > 0) {
      let rec_out = Object.assign({}, rec, { wmobb: wmobb });
      deduplicated.push(rec_out);
      basin_counts[wmobb] = (basin_counts[wmobb] || 0) + 1;
    }
  }
  deduplicated.sort((a, b) => (a.wmobb - b.wmobb) || (a.c14age - b.c14age));
  return { basin_counts: basin_counts, deduplicated: deduplicated };
}


/**
 * Escapes one CSV field matching Python `csv.DictWriter`.
 */
function csvEscape (arg0_v) {
  let s = String(arg0_v === null || arg0_v === undefined ? "" : arg0_v);
  if (/[",\n\r]/.test(s)) return `"${s.replace(/"/g, '""')}"`;
  return s;
}


/**
 * Orchestrates global `c14bazAAR` database ingestion and deduplication.
 * @alias c14bazAAR.main
 */
async function main () {
  let { clean_dir, config_dir, raw_cache_dir, raw_dir } = getBaseDirs();
  let wmobb_raster = loadWmobbRaster(config_dir);
  let records = await ingestAllDatabases(raw_cache_dir);
  let { basin_counts, deduplicated } = deduplicateAndAssignBasins(records, wmobb_raster);

  let out_csv = path.join(raw_dir, "c14_cleaned_dedup.csv");
  let cols = ["labnr", "c14age", "c14std", "lat", "lon", "site", "country", "sourcedb", "wmobb"];
  let ws = fs.createWriteStream(out_csv, "utf8");
  ws.write(cols.join(",") + "\n");
  for (let r of deduplicated) ws.write(cols.map((c) => csvEscape(r[c])).join(",") + "\n");
  await new Promise((res, rej) => { ws.on("finish", res); ws.on("error", rej); ws.end(); });

  let out_json = path.join(clean_dir, "config", "c14_dates_summary.json");
  fs.writeFileSync(out_json, JSON.stringify({
    basin_counts: basin_counts,
    total_basins: Object.keys(basin_counts).length,
    total_dates: deduplicated.length
  }, null, 2), "utf8");
  console.log(`Saved ${deduplicated.length} deduplicated dates -> ${out_csv}`);
}

module.exports = {
  addRecord: addRecord,
  deduplicateAndAssignBasins: deduplicateAndAssignBasins,
  downloadFileCached: downloadFileCached,
  getBaseDirs: getBaseDirs,
  ingestAllDatabases: ingestAllDatabases,
  loadWmobbRaster: loadWmobbRaster,
  main: main,
  normalizeLabnr: normalizeLabnr,
  parseDelimitedText: parseDelimitedText,
  parseFloatSafe: parseFloatSafe
};

if (require.main === module) {
  main().catch((e) => {
    console.error("[population_c14bazAAR/ingest_and_deduplicate] Failed:", e);
    process.exit(1);
  });
}
