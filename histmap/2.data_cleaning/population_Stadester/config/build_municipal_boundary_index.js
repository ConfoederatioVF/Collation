//Import libraries
let fs = require("node:fs");
let path = require("node:path");
let { DatabaseSync } = require("node:sqlite");

let CONFIG_DIR = __dirname;
let SVEA_ROOT = path.resolve(CONFIG_DIR, "..", "..", "..", "..");
let GeosFramework = require(path.join(SVEA_ROOT, "UF/js/geospatiale/geos_framework.js"));

let MAG_SOURCES = path.join(SVEA_ROOT, "histmap", "1.data_raw", "population_regional", "MAGNETIC", "_shared", "settlements", "sources");
let GPKG_2021 = path.join(MAG_SOURCES, "LAU_RG_01M_2021_4326.gpkg");
let GPKG_2019 = path.join(MAG_SOURCES, "LAU_RG_01M_2019_4326.gpkg");
let BOLIVIA_GJ = path.join(SVEA_ROOT, "histmap", "1.data_raw", "population_regional", "PRETA", "_shared", "censuses", "ingest", "bolivia_2024_municipios_bolivia_2024.geojson");
let CACHE_DIR = path.join(SVEA_ROOT, "histmap", "1.data_raw", "population_regional", "_shared", "gis_cache", "global_municipal_boundaries");
let OUT_DIR = path.join(CONFIG_DIR, "municipal_boundaries_global");

let CNTR_TO_COUNTRY = {
  AL: "Albania", AT: "Austria", BE: "Belgium", BG: "Bulgaria", CH: "Switzerland",
  CY: "Cyprus", CZ: "Czechia", DE: "Germany", DK: "Denmark", EE: "Estonia",
  EL: "Greece", ES: "Spain", FI: "Finland", FR: "France", HR: "Croatia",
  HU: "Hungary", IE: "Ireland", IS: "Iceland", IT: "Italy", LI: "Liechtenstein",
  LT: "Lithuania", LU: "Luxembourg", LV: "Latvia", MK: "North Macedonia", MT: "Malta",
  NL: "Netherlands", NO: "Norway", PL: "Poland", PT: "Portugal", RO: "Romania",
  RS: "Serbia", SE: "Sweden", SI: "Slovenia", SK: "Slovakia", UK: "United Kingdom"
};

let CAPITALS_BY_CNTR = {
  AL: "tirana", AT: "wien", BE: "bruxelles", BG: "sofia", CH: "bern",
  CY: "lefkosia", CZ: "praha", DE: "berlin", DK: "kobenhavn", EE: "tallinn",
  EL: "athina", ES: "madrid", FI: "helsinki", FR: "paris", HR: "zagreb",
  HU: "budapest", IE: "dublin", IS: "reykjavik", IT: "roma", LI: "vaduz",
  LT: "vilnius", LU: "luxembourg", LV: "riga", MK: "skopje", MT: "valletta",
  NL: "amsterdam", NO: "oslo", PL: "warszawa", PT: "lisboa", RO: "bucuresti",
  RS: "beograd", SE: "stockholm", SI: "ljubljana", SK: "bratislava", UK: "london"
};

let LITHUANIA_SAVIVALDYBE_MAP = {
  "akmenes rajono savivaldybe": "Naujoji Akmenė", "alytus miesto savivaldybe": "Alytus",
  "alytus rajono savivaldybe": "Alytus", "anyksciu rajono savivaldybe": "Anykščiai",
  "birstono savivaldybe": "Birštonas", "birzu rajono savivaldybe": "Biržai",
  "druskininku savivaldybe": "Druskininkai", "elektrenu savivaldybe": "Elektrėnai",
  "ignalinos rajono savivaldybe": "Ignalina", "jonavos rajono savivaldybe": "Jonava",
  "joniskio rajono savivaldybe": "Joniškis", "jurbarko rajono savivaldybe": "Jurbarkas",
  "kaisiadoriu rajono savivaldybe": "Kaišiadorys", "kalvarijos savivaldybe": "Kalvarija",
  "kauno miesto savivaldybe": "Kaunas", "kauno rajono savivaldybe": "Kaunas",
  "kazlu rudos savivaldybe": "Kazlų Rūda", "kedainiu rajono savivaldybe": "Kėdainiai",
  "kelmes rajono savivaldybe": "Kelmė", "klaipedos miesto savivaldybe": "Klaipėda",
  "klaipedos rajono savivaldybe": "Gargždai", "kretingos rajono savivaldybe": "Kretinga",
  "kupiskio rajono savivaldybe": "Kupiškis", "lazdiju rajono savivaldybe": "Lazdijai",
  "marijampoles savivaldybe": "Marijampolė", "mazeikiu rajono savivaldybe": "Mažeikiai",
  "moletu rajono savivaldybe": "Molėtai", "neringos savivaldybe": "Nida",
  "pagegiu savivaldybe": "Pagėgiai", "pakruojo rajono savivaldybe": "Pakruojis",
  "palangos miesto savivaldybe": "Palanga", "panevezio miesto savivaldybe": "Panevėžys",
  "panevezio rajono savivaldybe": "Panevėžys", "pasvalio rajono savivaldybe": "Pasvalys",
  "plunges rajono savivaldybe": "Plungė", "prienu rajono savivaldybe": "Prienai",
  "radviliskio rajono savivaldybe": "Radviliškis", "raseiniu rajono savivaldybe": "Raseiniai",
  "rietavo savivaldybe": "Rietavas", "rokiskio rajono savivaldybe": "Rokiškis",
  "sakiu rajono savivaldybe": "Šakiai", "salcininku rajono savivaldybe": "Šalčininkai",
  "siauliu miesto savivaldybe": "Šiauliai", "siauliu rajono savivaldybe": "Šiauliai",
  "silales rajono savivaldybe": "Šilalė", "silutes rajono savivaldybe": "Šilutė",
  "sirvintu rajono savivaldybe": "Širvintos", "skuodo rajono savivaldybe": "Skuodas",
  "svencioniu rajono savivaldybe": "Švenčionys", "taurages rajono savivaldybe": "Tauragė",
  "telsiu rajono savivaldybe": "Telšiai", "traku rajono savivaldybe": "Trakai",
  "ukmerges rajono savivaldybe": "Ukmergė", "utenos rajono savivaldybe": "Utena",
  "varenos rajono savivaldybe": "Varėna", "vilkaviskio rajono savivaldybe": "Vilkaviškis",
  "vilniaus miesto savivaldybe": "Vilnius", "vilniaus rajono savivaldybe": "Vilnius",
  "visagino savivaldybe": "Visaginas", "zarasu rajono savivaldybe": "Zarasai"
};

let ENV_SIZES = { 0: 0, 1: 32, 2: 48, 3: 48, 4: 64 };

let GLOBAL_SHARD_SPECS = [
  ["east_asia", [18.0, 73.0, 54.0, 148.0], [
    ["JPN", "Japan", ["ADM2"], "tokyo"], ["KOR", "South Korea", ["ADM2"], "seoul"],
    ["PRK", "North Korea", ["ADM2"], "pyongyang"], ["TWN", "Taiwan", ["ADM2"], "taipei"],
    ["CHN", "China", ["ADM3", "ADM2"], "beijing"], ["MNG", "Mongolia", ["ADM2"], "ulaanbaatar"]
  ]],
  ["north_america", [14.0, -172.0, 84.0, -50.0], [
    ["USA", "United States of America", ["ADM2"], "washington"], ["CAN", "Canada", ["ADM3", "ADM2"], "ottawa"]
  ]],
  ["latam", [-56.0, -118.0, 33.0, -34.0], [
    ["MEX", "Mexico", ["ADM2"], "mexico city"], ["BRA", "Brazil", ["ADM2"], "brasilia"],
    ["ARG", "Argentina", ["ADM2"], "buenos aires"], ["COL", "Colombia", ["ADM2"], "bogota"],
    ["PER", "Peru", ["ADM3", "ADM2"], "lima"], ["CHL", "Chile", ["ADM3", "ADM2"], "santiago"],
    ["ECU", "Ecuador", ["ADM2"], "quito"], ["VEN", "Venezuela", ["ADM2"], "caracas"],
    ["CUB", "Cuba", ["ADM2"], "havana"]
  ]],
  ["eurasia_mena", [12.0, -18.0, 82.0, 88.0], [
    ["TUR", "Turkey", ["ADM2"], "ankara"], ["EGY", "Egypt", ["ADM2"], "cairo"],
    ["MAR", "Morocco", ["ADM3", "ADM2"], "rabat"], ["DZA", "Algeria", ["ADM2"], "algiers"],
    ["TUN", "Tunisia", ["ADM2"], "tunis"], ["IRN", "Iran", ["ADM2"], "tehran"],
    ["IRQ", "Iraq", ["ADM2"], "baghdad"], ["SYR", "Syria", ["ADM2"], "damascus"],
    ["JOR", "Jordan", ["ADM2"], "amman"], ["LBN", "Lebanon", ["ADM2"], "beirut"],
    ["ISR", "Israel", ["ADM2"], "jerusalem"], ["SAU", "Saudi Arabia", ["ADM2"], "riyadh"],
    ["UKR", "Ukraine", ["ADM3", "ADM2"], "kyiv"], ["BLR", "Belarus", ["ADM2"], "minsk"],
    ["RUS", "Russia", ["ADM2"], "moscow"], ["KAZ", "Kazakhstan", ["ADM2"], "astana"],
    ["UZB", "Uzbekistan", ["ADM2"], "tashkent"], ["GEO", "Georgia", ["ADM2"], "tbilisi"],
    ["ARM", "Armenia", ["ADM2"], "yerevan"], ["AZE", "Azerbaijan", ["ADM2"], "baku"]
  ]],
  ["south_se_asia", [-11.0, 60.0, 37.5, 141.0], [
    ["IND", "India", ["ADM3", "ADM2"], "new delhi"], ["PAK", "Pakistan", ["ADM3", "ADM2"], "islamabad"],
    ["BGD", "Bangladesh", ["ADM3", "ADM2"], "dhaka"], ["LKA", "Sri Lanka", ["ADM2"], "colombo"],
    ["IDN", "Indonesia", ["ADM2"], "jakarta"], ["VNM", "Vietnam", ["ADM2"], "hanoi"],
    ["THA", "Thailand", ["ADM2"], "bangkok"], ["PHL", "Philippines", ["ADM3", "ADM2"], "manila"],
    ["MYS", "Malaysia", ["ADM2"], "kuala lumpur"], ["MMR", "Myanmar", ["ADM3", "ADM2"], "naypyidaw"]
  ]],
  ["africa_oceania", [-48.0, -20.0, 16.0, 179.0], [
    ["AUS", "Australia", ["ADM2"], "canberra"], ["NZL", "New Zealand", ["ADM2"], "wellington"],
    ["ZAF", "South Africa", ["ADM3", "ADM2"], "pretoria"], ["NGA", "Nigeria", ["ADM2"], "abuja"],
    ["KEN", "Kenya", ["ADM2"], "nairobi"], ["ETH", "Ethiopia", ["ADM3", "ADM2"], "addis ababa"],
    ["GHA", "Ghana", ["ADM2"], "accra"], ["TZA", "United Republic of Tanzania", ["ADM2"], "dodoma"],
    ["SEN", "Senegal", ["ADM3", "ADM2"], "dakar"]
  ]]
];

/**
 * Folds accented / Nordic / Slavic Latin characters to ASCII lowercase.
 * @alias municipal_boundary_index.foldAscii
 */
function foldAscii (arg0_text) {
  let s = String(arg0_text || "").trim().toLowerCase().normalize("NFD").replace(/\p{Mn}/gu, "");
  return s.replace(/ł/g, "l").replace(/ø/g, "o").replace(/đ/g, "d").replace(/ß/g, "ss");
}


/**
 * Decodes GeoPackage Binary (`GP` header + WKB) to GeoJSON via `GeosFramework.wkbToGeojson`.
 * @alias municipal_boundary_index.parseGpkgGeom
 */
async function parseGpkgGeom (arg0_blob) {
  if (!arg0_blob || arg0_blob.length < 8) return null;
  let buf = Buffer.isBuffer(arg0_blob) ? arg0_blob : Buffer.from(arg0_blob);
  if (buf[0] !== 0x47 || buf[1] !== 0x50) return null;
  let env_type = (buf[3] >> 1) & 0x07;
  let header_len = 8 + (ENV_SIZES[env_type] || 0);
  if (buf.length <= header_len) return null;
  return GeosFramework.wkbToGeojson(buf.subarray(header_len));
}


/**
 * Approximates polygon area in `km2` around geometry centroid latitude.
 * @alias municipal_boundary_index.approxAreaKm2
 */
async function approxAreaKm2 (arg0_geom) {
  let a = await GeosFramework.area(arg0_geom);
  if (a <= 0) return 0.0;
  let c = await GeosFramework.centroid(arg0_geom);
  let cy = c ? c[1] : 0.0;
  let cos_lat = Math.max(0.15, Math.cos(cy*Math.PI/180.0));
  return a*(111.32*111.32*cos_lat);
}


/**
 * Classifies municipal boundary into `"urban_city_proper"` vs `"broad_rural_amalgamation"`.
 * @alias municipal_boundary_index.classifyBoundaryScope
 */
function classifyBoundaryScope (arg0_area_km2, arg1_cc, arg2_raw_name) {
  let area = Number(arg0_area_km2 || 0.0);
  let cc = String(arg1_cc || "").toUpperCase();
  let fold = foldAscii(arg2_raw_name);
  if (cc === "LT" && (fold.includes("rajono") || area > 120.0)) return "broad_rural_amalgamation";
  if (cc === "EL" && area > 140.0) return "broad_rural_amalgamation";
  if ((cc === "SE" || cc === "FI" || cc === "NO") && area > 200.0) return "broad_rural_amalgamation";
  if (cc === "UK" && area > 280.0 && !fold.includes("london")) return "broad_rural_amalgamation";
  if (area > 260.0) return "broad_rural_amalgamation";
  return "urban_city_proper";
}


/**
 * Strips LAU statutory prefixes/suffixes cleanly per Eurostat country code.
 * @alias municipal_boundary_index.cleanLauName
 */
function cleanLauName (arg0_raw, arg1_cc) {
  let nm = String(arg0_raw || "").trim();
  if (!nm || nm.toLowerCase().includes("greater valletta")) return "";
  let cc = arg1_cc;
  let fold = foldAscii(nm);

  if (cc === "LT" || fold.endsWith("savivaldybe")) {
    if (LITHUANIA_SAVIVALDYBE_MAP[fold]) return LITHUANIA_SAVIVALDYBE_MAP[fold];
    nm = nm.replace(/\s+(?:rajono|miesto)?\s*savivaldyb[eė]$/i, "").trim();
  } else if (cc === "EE") nm = nm.replace(/\s+(?:linn|vald|alev|alevik)$/i, "").trim();
  else if (cc === "RO") nm = nm.replace(/^(?:Municipiul|Ora[şș]ul?|Oras|Comuna)\s+/i, "").trim();
  else if (cc === "BG") {
    if (fold === "stolichna" || fold === "столична" || fold === "sofia") return "Sofia";
    nm = nm.replace(/^(?:Obshtina|Община)\s+/i, "").trim();
  } else if (cc === "AL") nm = nm.replace(/^Bashkia\s+/i, "").trim();
  else if (cc === "EL") nm = nm.replace(/^(?:Dimos|Koinotita|Δήμος|Κοινότητα)\s+/i, "").trim();
  else if (cc === "HR") nm = nm.replace(/^(?:Grad|Općina)\s+/i, "").trim();
  else if (cc === "DE") {
    nm = nm.split(",")[0].trim();
    nm = nm.replace(/\s+(?:Stadt|Markt|Flecken|Gemeinde|Landeshauptstadt|Hansestadt)$/i, "").trim();
  } else if (cc === "UK") {
    nm = nm.replace(/\s+London\s+Boro$/i, "").trim();
    nm = nm.replace(/^Royal\s+Borough\s+of\s+/i, "").trim();
    nm = nm.replace(/^London\s+Borough\s+of\s+/i, "").trim();
    nm = nm.replace(/^City\s+of\s+(?=London$)/i, "").trim();
  }

  let letters = nm.replace(/[^A-Za-zÀ-ÖØ-öø-žĀ-ɏ]/g, "");
  if (letters.length >= 3 && letters === letters.toUpperCase())
    nm = nm.toLowerCase().replace(/(?:^|\s|[-'/])\p{L}/gu, (m) => m.toUpperCase());
  return nm.trim();
}


/**
 * Simplifies polygon geometry and extracts rounded `[ring]` arrays `[x, y][]`.
 * @alias municipal_boundary_index.geomToRings
 */
async function geomToRings (arg0_geom, arg1_tol) {
  if (!arg0_geom) return [];
  let tol = (arg1_tol !== undefined) ? arg1_tol : 0.0008;
  let simp = await GeosFramework.simplify(arg0_geom, tol, true);
  let poly_geo = GeosFramework.extractPolygonalGeojson(simp);
  if (!poly_geo) return [];
  let coords_list = (poly_geo.type === "Polygon") ? [poly_geo.coordinates] : poly_geo.coordinates;
  let rings = [];
  for (let p of coords_list) {
    if (!p || !p[0] || p[0].length < 4) continue;
    let ext = p[0].map(([x, y]) => [Number(x.toFixed(4)), Number(y.toFixed(4))]);
    rings.push([ext]);
  }
  return rings;
}


/**
 * Indexes municipalities into `0.25`-deg spatial grid and writes shard JSON.
 * @alias municipal_boundary_index.buildGridAndWrite
 */
function buildGridAndWrite (arg0_shard_key, arg1_muns, arg2_bbox) {
  let step = 0.25;
  let grid = {};
  let scope_counts = { broad_rural_amalgamation: 0, urban_city_proper: 0 };
  for (let idx = 0; idx < arg1_muns.length; idx++) {
    let m = arg1_muns[idx];
    let sc = m.boundary_scope || "urban_city_proper";
    scope_counts[sc] = (scope_counts[sc] || 0) + 1;
    let [x0, y0, x1, y1] = m.bbox;
    for (let gx = Math.floor(x0/step); gx <= Math.floor(x1/step); gx++) {
      for (let gy = Math.floor(y0/step); gy <= Math.floor(y1/step); gy++) {
        let key = `${gy},${gx}`;
        if (!grid[key]) grid[key] = [];
        grid[key].push(idx);
      }
    }
  }
  let out_file = `${arg0_shard_key}.json`;
  let out_path = path.join(OUT_DIR, out_file);
  fs.writeFileSync(out_path, JSON.stringify({
    count: arg1_muns.length, grid: grid, grid_step: step,
    municipalities: arg1_muns, scope_counts: scope_counts, shard: arg0_shard_key, version: "2.0"
  }), "utf8");
  let size_mb = fs.statSync(out_path).size/(1024*1024);
  return { bbox: arg2_bbox, count: arg1_muns.length, file: out_file, scope_counts: scope_counts, shard: arg0_shard_key, size_mb: Number(size_mb.toFixed(2)) };
}


/**
 * Builds EU shard from LAU 2021 + 2019 (UK) GeoPackages via `node:sqlite`.
 * @alias municipal_boundary_index.buildEuShard
 */
async function buildEuShard () {
  let raw_records = [];
  let con21 = new DatabaseSync(GPKG_2021, { readOnly: true });
  for (let r of con21.prepare('SELECT LAU_ID, CNTR_CODE, LAU_NAME, AREA_KM2, Shape FROM "LAU_RG_01M_2021_4326"').iterate()) {
    if (!CNTR_TO_COUNTRY[r.CNTR_CODE]) continue;
    let geom = await parseGpkgGeom(r.Shape);
    if (geom) raw_records.push([r.CNTR_CODE, String(r.LAU_ID || ""), String(r.LAU_NAME || ""), Number(r.AREA_KM2 || 0.0), geom]);
  }
  con21.close();

  let con19 = new DatabaseSync(GPKG_2019, { readOnly: true });
  for (let r of con19.prepare('SELECT LAU_ID, CNTR_CODE, LAU_NAME, AREA_KM2, geom FROM "LAU_RG_01M_2019_4326.gpkg" WHERE CNTR_CODE = \'UK\'').iterate()) {
    let geom = await parseGpkgGeom(r.geom);
    if (geom) raw_records.push([r.CNTR_CODE, String(r.LAU_ID || ""), String(r.LAU_NAME || ""), Number(r.AREA_KM2 || 0.0), geom]);
  }
  con19.close();

  let union_groups = new Map();
  let singletons = [];
  for (let [cc, lau_id, lau_name, area_km2, geom] of raw_records) {
    let clean_nm = cleanLauName(lau_name, cc);
    if (!clean_nm) continue;
    let fold = foldAscii(clean_nm);
    let uk_key = null;
    if (cc === "FR" && /^paris\s+\d+/.test(fold)) uk_key = "FR|FR:75056|Paris|1";
    else if (cc === "FR" && /^lyon\s+\d+/.test(fold)) uk_key = "FR|FR:69123|Lyon|0";
    else if (cc === "FR" && /^marseille\s+\d+/.test(fold)) uk_key = "FR|FR:13055|Marseille|0";
    if (uk_key) {
      if (!union_groups.has(uk_key)) union_groups.set(uk_key, []);
      union_groups.get(uk_key).push([area_km2, geom]);
    } else singletons.push([cc, lau_id, lau_name, clean_nm, area_km2, geom]);
  }

  let municipalities = [];
  for (let [uk_key, parts] of union_groups.entries()) {
    let [cc, mun_id, nm, is_cap_s] = uk_key.split("|");
    let merged = await GeosFramework.unionGeoms(parts.map((p) => p[1]));
    let rings = await geomToRings(merged, 0.0005);
    if (rings.length === 0) continue;
    let c = await GeosFramework.centroid(merged);
    let b = GeosFramework.bounds(merged);
    let area_tot = parts.reduce((acc, p) => acc + p[0], 0.0);
    municipalities.push({
      area_km2: Number(area_tot.toFixed(2)),
      bbox: b.map((v) => Number(v.toFixed(4))),
      boundary_scope: "urban_city_proper",
      centroid: [Number(c[1].toFixed(5)), Number(c[0].toFixed(5))],
      country: CNTR_TO_COUNTRY[cc],
      id: mun_id,
      is_capital: is_cap_s === "1",
      name: nm,
      rings: rings
    });
  }

  for (let [cc, lau_id, raw_nm, clean_nm, area_km2, geom] of singletons) {
    let rings = await geomToRings(geom, 0.0005);
    if (rings.length === 0) continue;
    let c = await GeosFramework.centroid(geom);
    let b = GeosFramework.bounds(geom);
    let fold = foldAscii(clean_nm);
    let is_cap = (fold === (CAPITALS_BY_CNTR[cc] || "")) ||
      (cc === "CY" && lau_id === "1000") || (cc === "EL" && lau_id === "45010000") ||
      (cc === "BG" && lau_id === "SOF46") || (cc === "UK" && fold === "london");
    municipalities.push({
      area_km2: Number(area_km2.toFixed(2)),
      bbox: b.map((v) => Number(v.toFixed(4))),
      boundary_scope: classifyBoundaryScope(area_km2, cc, raw_nm),
      centroid: [Number(c[1].toFixed(5)), Number(c[0].toFixed(5))],
      country: CNTR_TO_COUNTRY[cc],
      id: `${cc}:${lau_id}`,
      is_capital: is_cap,
      name: clean_nm,
      rings: rings
    });
  }
  return buildGridAndWrite("eu", municipalities, [27.0, -26.0, 72.0, 45.0]);
}


/**
 * Fetches cached or remote geoBoundaries GeoJSON for one country spec.
 */
async function fetchGeoboundariesCountry (arg0_spec) {
  let [iso3, , levels] = arg0_spec;
  fs.mkdirSync(CACHE_DIR, { recursive: true });
  for (let lvl of levels) {
    let cache_fp = path.join(CACHE_DIR, `gb_${iso3}_${lvl}.geojson`);
    if (fs.existsSync(cache_fp) && fs.statSync(cache_fp).size > 500) {
      try { return [lvl, JSON.parse(fs.readFileSync(cache_fp, "utf8"))]; } catch (e) {}
    }
    try {
      let r1 = await fetch(`https://www.geoboundaries.org/api/current/gbOpen/${iso3}/${lvl}/`);
      if (!r1.ok) continue;
      let meta = await r1.json();
      let dl_url = meta.simplifiedGeometryGeoJSON || meta.gjDownloadURL;
      if (!dl_url) continue;
      let r2 = await fetch(dl_url);
      if (!r2.ok) continue;
      let txt = await r2.text();
      if (txt.length > 500) { fs.writeFileSync(cache_fp, txt, "utf8"); return [lvl, JSON.parse(txt)]; }
    } catch (e) {}
  }
  return [null, null];
}


/**
 * Orchestrates EU + 6 non-EU municipal boundary shard index builds.
 * @alias municipal_boundary_index.buildGlobalShards
 */
async function buildGlobalShards () {
  fs.mkdirSync(OUT_DIR, { recursive: true });
  let shards_meta = [await buildEuShard()];

  for (let [shard_key, bbox, specs] of GLOBAL_SHARD_SPECS) {
    let muns = [];
    for (let sp of specs) {
      let [iso3, country_name, , cap_fold] = sp;
      let [, gj] = await fetchGeoboundariesCountry(sp);
      if (!gj || !Array.isArray(gj.features)) continue;
      for (let idx = 0; idx < gj.features.length; idx++) {
        let feat = gj.features[idx];
        if (!feat.geometry) continue;
        let props = feat.properties || {};
        let nm = String(props.shapeName || props.name || "").trim();
        if (!nm) continue;
        let area_km2 = await approxAreaKm2(feat.geometry);
        if (area_km2 > 15000.0 || area_km2 <= 0) continue;
        let rings = await geomToRings(feat.geometry, 0.0015);
        if (rings.length === 0) continue;
        let c = await GeosFramework.centroid(feat.geometry);
        let b = GeosFramework.bounds(feat.geometry);
        muns.push({
          area_km2: Number(area_km2.toFixed(2)),
          bbox: b.map((v) => Number(v.toFixed(4))),
          boundary_scope: area_km2 <= 260.0 ? "urban_city_proper" : "broad_rural_amalgamation",
          centroid: [Number(c[1].toFixed(5)), Number(c[0].toFixed(5))],
          country: country_name,
          id: `${iso3}:${props.shapeID || `${iso3}:${idx}`}`,
          is_capital: foldAscii(nm) === cap_fold,
          name: nm,
          rings: rings
        });
      }
    }

    if (shard_key === "latam" && fs.existsSync(BOLIVIA_GJ)) {
      let bgj = JSON.parse(fs.readFileSync(BOLIVIA_GJ, "utf8"));
      for (let idx = 0; idx < (bgj.features || []).length; idx++) {
        let feat = bgj.features[idx];
        if (!feat.geometry) continue;
        let props = feat.properties || {};
        let nm = String(props.municipio || props.NAME_3 || props.name || "").trim();
        if (!nm) continue;
        let area_km2 = await approxAreaKm2(feat.geometry);
        if (area_km2 <= 0) continue;
        let rings = await geomToRings(feat.geometry, 0.0015);
        if (rings.length === 0) continue;
        let c = await GeosFramework.centroid(feat.geometry);
        let b = GeosFramework.bounds(feat.geometry);
        let f_nm = foldAscii(nm);
        muns.push({
          area_km2: Number(area_km2.toFixed(2)),
          bbox: b.map((v) => Number(v.toFixed(4))),
          boundary_scope: area_km2 <= 260.0 ? "urban_city_proper" : "broad_rural_amalgamation",
          centroid: [Number(c[1].toFixed(5)), Number(c[0].toFixed(5))],
          country: "Bolivia",
          id: `BOL:${props.cod_mun || idx}`,
          is_capital: f_nm === "la paz" || f_nm === "sucre",
          name: nm,
          rings: rings
        });
      }
    }
    if (muns.length > 0) shards_meta.push(buildGridAndWrite(shard_key, muns, bbox));
  }

  fs.writeFileSync(path.join(OUT_DIR, "manifest.json"), JSON.stringify({ shards: shards_meta, version: "2.0" }, null, 2), "utf8");
}

module.exports = {
  approxAreaKm2: approxAreaKm2,
  buildEuShard: buildEuShard,
  buildGlobalShards: buildGlobalShards,
  buildGridAndWrite: buildGridAndWrite,
  classifyBoundaryScope: classifyBoundaryScope,
  cleanLauName: cleanLauName,
  foldAscii: foldAscii,
  geomToRings: geomToRings,
  parseGpkgGeom: parseGpkgGeom
};

if (require.main === module) {
  buildGlobalShards().catch((e) => {
    console.error("[build_municipal_boundary_index] Failed:", e);
    process.exit(1);
  });
}
