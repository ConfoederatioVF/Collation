//Import modules
let AdmZip = require("adm-zip");
let fs = require("node:fs");
let JSON5 = require("json5");
let path = require("node:path");
let zlib = require("node:zlib");

//Initialise constants
let CYRILLIC_MAP = {
  "А": "A", "Б": "B", "В": "V", "Г": "G", "Д": "D", "Е": "E", "Ё": "Yo", "Ж": "Zh", "З": "Z", "И": "I",
  "Й": "Y", "К": "K", "Л": "L", "М": "M", "Н": "N", "О": "O", "П": "P", "Р": "R", "С": "S", "Т": "T",
  "У": "U", "Ф": "F", "Х": "Kh", "Ц": "Ts", "Ч": "Ch", "Ш": "Sh", "Щ": "Shch", "Ъ": "", "Ы": "Y", "Ь": "",
  "Э": "E", "Ю": "Yu", "Я": "Ya", "І": "I", "Ї": "Yi", "Є": "Ye", "Ґ": "G", "Ў": "U",
  "а": "a", "б": "b", "в": "v", "г": "g", "д": "d", "е": "e", "ё": "yo", "ж": "zh", "з": "z", "и": "i",
  "й": "y", "к": "k", "л": "l", "м": "m", "н": "n", "о": "o", "п": "p", "р": "r", "с": "s", "т": "t",
  "у": "u", "ф": "f", "х": "kh", "ц": "ts", "ч": "ch", "ш": "sh", "щ": "shch", "ъ": "", "ы": "y", "ь": "",
  "э": "e", "ю": "yu", "я": "ya", "і": "i", "ї": "yi", "є": "ye", "ґ": "g", "ў": "u"
};
let EXCEL_ERROR_RE = /#(?:N\/A|REF!|VALUE!|DIV\/0!|NAME\?|NUM!|NULL!)\b/i;
let GREEK_MAP = {
  "Α": "A", "Β": "V", "Γ": "G", "Δ": "D", "Ε": "E", "Ζ": "Z", "Η": "I", "Θ": "Th", "Ι": "I", "Κ": "K",
  "Λ": "L", "Μ": "M", "Ν": "N", "Ξ": "X", "Ο": "O", "Π": "P", "Ρ": "R", "Σ": "S", "Τ": "T", "Υ": "Y",
  "Φ": "F", "Χ": "Ch", "Ψ": "Ps", "Ω": "O",
  "α": "a", "β": "v", "γ": "g", "δ": "d", "ε": "e", "ζ": "z", "η": "i", "θ": "th", "ι": "i", "κ": "k",
  "λ": "l", "μ": "m", "ν": "n", "ξ": "x", "ο": "o", "π": "p", "ρ": "r", "σ": "s", "ς": "s", "τ": "t",
  "υ": "y", "φ": "f", "χ": "ch", "ψ": "ps", "ω": "o"
};
let NON_LATIN_RE = /[\u0370-\u03FF\u0400-\u04FF\u0530-\u058F\u0590-\u05FF\u0600-\u06FF\u0900-\u097F\u0E00-\u0E7F\u10A0-\u10FF\u3040-\u30FF\u4E00-\u9FFF\uAC00-\uD7AF]/;
let POINT_RE = /Point\(\s*([-+]?\d+(?:\.\d+)?)\s+([-+]?\d+(?:\.\d+)?)\s*\)/i;
let POP_REG_DIR = path.resolve(__dirname, "../../../../histmap/1.data_raw/population_regional");
let SVEA_ROOT = path.resolve(__dirname, "../../../..");
let GIS_CACHE_DIR = path.join(POP_REG_DIR, "_shared/gis_cache");
let CACHE_PATH = path.join(GIS_CACHE_DIR, "whg_geohack_cache.json");
let HERITAGE_LEXICON_PATH = path.join(SVEA_ROOT, "histmap/2.data_cleaning/population_Stadester/config/heritage_toponym_lexicon.json5");
let MEX_AHL_PATH = path.join(POP_REG_DIR, "JAGUAR/_shared/settlements/sources/parsed/mexico_ahl_historical_names.json");
let PLEIADES_NAMES_PATH = path.join(GIS_CACHE_DIR, "pleiades_names_latest.csv.gz");
let PLEIADES_PLACES_PATH = path.join(POP_REG_DIR, "MAGNETIC/_shared/settlements/sources/pleiades_places_latest.csv.gz");
let TOPO_DIR = path.join(SVEA_ROOT, "tests/toponymy_batches");
let USER_AGENT = "SVEA-Viscount-Pass2-Toponymy/3.0 (https://confoederatio.org; deterministic-seeder)";
let WD_EU_PATH = path.join(POP_REG_DIR, "MAGNETIC/_shared/settlements/sources/wikidata_europe_attestations.json");
let WD_SPARQL_CACHE_PATH = path.join(GIS_CACHE_DIR, "wikidata_p1448_settlements.json");

//Initialise functions
{
  let _heritage_cache = null;

  let pass2_seeder = {
    /**
     * Cleans HTML entities, parentheticals, Cyrillic/Greek, and rejects junk tokens.
     * @alias pass2_seeder.cleanToLatin
     *
     * @param {string} arg0_raw
     *
     * @returns {string}
     */
    cleanToLatin (arg0_raw) {
      //Convert from parameters
      let s = String(arg0_raw || "").trim();

      //Guard clauses
      if (!s || EXCEL_ERROR_RE.test(s)) return "";

      //Function body
      s = s.replace(/andapos;|&apos;|&#39;/g, "'").replace(/&amp;/g, "&").replace(/&nbsp;/g, " ");
      s = s.replace(/&#(\d+);/g, function (_, dec) { return String.fromCodePoint(parseInt(dec, 10)); });
      s = s.replace(/&#x([0-9a-fA-F]+);/g, function (_, hex) { return String.fromCodePoint(parseInt(hex, 16)); });
      s = s.replace(/&quot;/g, "\"").replace(/&lt;/g, "<").replace(/&gt;/g, ">");
      s = s.split(";")[0].trim();
      s = s.replace(/\s*\([^)]*\)/g, "").replace(/`/g, "").trim();

      if (/[\u0400-\u04FF]/.test(s)) {
        let out_c = "";
        for (let i = 0; i < s.length; i++) out_c += (CYRILLIC_MAP[s[i]] !== undefined) ? CYRILLIC_MAP[s[i]] : s[i];
        s = out_c;
      }
      if (/[\u0370-\u03FF]/.test(s)) {
        let nfd = s.normalize("NFD").replace(/\p{M}/gu, "");
        let out_g = "";
        for (let i = 0; i < nfd.length; i++) out_g += (GREEK_MAP[nfd[i]] !== undefined) ? GREEK_MAP[nfd[i]] : nfd[i];
        s = out_g;
      }
      s = s.replace(/\s+/g, " ").trim();
      if (!s || NON_LATIN_RE.test(s) || s.includes("?") || s.includes("\ufffd")) {
        //Return statement
        return "";
      }

      //Return statement
      return s;
    },

    /**
     * Discovers unique local GeoNames `.zip` / `.txt` dumps under `population_regional/`.
     * @alias pass2_seeder.discoverGeonamesFiles
     *
     * @returns {Array<string>}
     */
    discoverGeonamesFiles () {
      let seen_basenames = new Set();
      let files = [];
      let priority = [
        path.join(POP_REG_DIR, "MAGNETIC/_shared/settlements/sources/pale_east_prussia/geonames_cities500.zip"),
        path.join(POP_REG_DIR, "MAGNETIC/_shared/settlements/sources/geonames_cities1000.zip")
      ];
      for (let i = 0; i < priority.length; i++) {
        let p = priority[i];
        if (fs.existsSync(p)) {
          seen_basenames.add(path.basename(p).toLowerCase().replace("supplemental_", ""));
          files.push(p);
        }
      }
      let walk = function (dir) {
        if (!fs.existsSync(dir)) return;
        let entries = fs.readdirSync(dir, { withFileTypes: true }).sort(function (a, b) {
          return a.name.localeCompare(b.name);
        });
        for (let i = 0; i < entries.length; i++) {
          let ent = entries[i];
          let full = path.join(dir, ent.name);
          if (ent.isDirectory()) {
            walk(full);
          } else {
            let low = ent.name.toLowerCase();
            if (!low.startsWith("geonames_")) continue;
            if (low.includes("admin1") || low.includes("admin2")) continue;
            if (!low.endsWith(".zip") && !low.endsWith(".txt")) continue;
            let bn = low.replace("supplemental_", "");
            if (seen_basenames.has(bn)) continue;
            seen_basenames.add(bn);
            files.push(full);
          }
        }
      };
      walk(POP_REG_DIR);

      //Return statement
      return files;
    },

    /**
     * Downloads `pleiades-names-latest.csv.gz` if absent.
     * @alias pass2_seeder.ensurePleiadesNames
     *
     * @returns {Promise<boolean>}
     */
    async ensurePleiadesNames () {
      if (fs.existsSync(PLEIADES_NAMES_PATH)) return true;
      let url = "https://atlantides.org/downloads/pleiades/dumps/pleiades-names-latest.csv.gz";
      console.log(`[seed_pass2] Downloading ${url} -> ${PLEIADES_NAMES_PATH}`);
      try {
        let resp = await fetch(url, { headers: { "User-Agent": USER_AGENT } });
        if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
        let buf = Buffer.from(await resp.arrayBuffer());
        fs.mkdirSync(GIS_CACHE_DIR, { recursive: true });
        fs.writeFileSync(PLEIADES_NAMES_PATH, buf);
        //Return statement
        return true;
      } catch (e) {
        console.log(`[seed_pass2] Warning: failed to download Pleiades names: ${e.message}`);
        //Return statement
        return false;
      }
    },

    /**
     * Fetches or loads cached global Wikidata `P1448` official historical names (`P580` + `P625`).
     * @alias pass2_seeder.fetchWikidataP1448
     *
     * @returns {Promise<Array<Object>>}
     */
    async fetchWikidataP1448 () {
      if (fs.existsSync(WD_SPARQL_CACHE_PATH)) {
        let data = JSON.parse(fs.readFileSync(WD_SPARQL_CACHE_PATH, "utf8"));
        console.log(`[seed_pass2] Loaded cached Wikidata SPARQL P1448 rows: ${data.length}`);
        //Return statement
        return data;
      }

      let rows = [];
      let offset = 0;
      let limit = 15000;
      let max_rows = 120000;

      while (offset < max_rows) {
        let q = "SELECT ?item ?coord ?name ?start WHERE { ?item wdt:P31/wdt:P279* wd:Q486972 . " +
          "?item p:P1448 ?st . ?st ps:P1448 ?name . ?st pq:P580 ?start . ?item wdt:P625 ?coord . " +
          `} LIMIT ${limit} OFFSET ${offset}`;
        let url = "https://query.wikidata.org/sparql?query=" + encodeURIComponent(q);
        try {
          let resp = await fetch(url, {
            headers: { Accept: "application/sparql-results+json", "User-Agent": USER_AGENT }
          });
          if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
          let payload = await resp.json();
          let bindings = (payload.results && payload.results.bindings) ? payload.results.bindings : [];
          console.log(`[seed_pass2] Wikidata SPARQL offset=${offset} limit=${limit} -> ${bindings.length} row(s)`);
          if (bindings.length === 0) break;

          for (let i = 0; i < bindings.length; i++) {
            let b = bindings[i];
            let c_val = (b.coord && b.coord.value) ? b.coord.value : "";
            let n_val = (b.name && b.name.value) ? b.name.value : "";
            let s_val = (b.start && b.start.value) ? b.start.value : "";
            let m_pt = POINT_RE.exec(c_val);
            let m_dt = /^([+-]?\d+)-(\d{2})-(\d{2})/.exec(s_val);
            if (!m_pt || !m_dt || !n_val) continue;
            let yr = parseInt(m_dt[1], 10);
            if (!this.isValidYear(yr)) continue;
            let mo = Math.max(1, parseInt(m_dt[2], 10));
            let dy = Math.max(1, parseInt(m_dt[3], 10));
            let clean_nm = this.cleanToLatin(n_val);
            if (!clean_nm) continue;
            rows.push({
              date: `${yr}.${mo}.${dy}`,
              lat: parseFloat(m_pt[2]),
              lng: parseFloat(m_pt[1]),
              name: clean_nm,
              stem: this.normaliseStem(clean_nm)
            });
          }
          if (bindings.length < limit) break;
          offset += limit;
          await new Promise(function (res) { setTimeout(res, 1000); });
        } catch (e) {
          console.log(`[seed_pass2] Wikidata SPARQL error at offset=${offset} limit=${limit}: ${e.message}`);
          if (limit > 5000) {
            limit = 5000;
            await new Promise(function (res) { setTimeout(res, 2000); });
            continue;
          }
          break;
        }
      }

      fs.mkdirSync(GIS_CACHE_DIR, { recursive: true });
      fs.writeFileSync(WD_SPARQL_CACHE_PATH, JSON.stringify(rows), "utf8");
      console.log(`[seed_pass2] Saved ${rows.length} clean Wikidata P1448 rows -> ${WD_SPARQL_CACHE_PATH}`);

      //Return statement
      return rows;
    },

    /**
     * Computes great-circle distance in km.
     * @alias pass2_seeder.haversineKm
     *
     * @param {number} arg0_lat1
     * @param {number} arg1_lng1
     * @param {number} arg2_lat2
     * @param {number} arg3_lng2
     *
     * @returns {number}
     */
    haversineKm (arg0_lat1, arg1_lng1, arg2_lat2, arg3_lng2) {
      let r = 6371.0;
      let p1 = arg0_lat1*Math.PI/180.0;
      let p2 = arg2_lat2*Math.PI/180.0;
      let dp = (arg2_lat2 - arg0_lat1)*Math.PI/180.0;
      let dl = (arg3_lng2 - arg1_lng1)*Math.PI/180.0;
      let sdp = Math.sin(dp/2.0);
      let sdl = Math.sin(dl/2.0);
      let a = sdp*sdp + Math.cos(p1)*Math.cos(p2)*sdl*sdl;

      //Return statement
      return 2.0*r*Math.asin(Math.min(1.0, Math.sqrt(a)));
    },

    /**
     * Returns true iff `arg0_name` matches heritage POI exclusion rules in `heritage_toponym_lexicon.json5`.
     * @alias pass2_seeder.isHardHeritagePoi
     *
     * @param {string} arg0_name
     *
     * @returns {boolean}
     */
    isHardHeritagePoi (arg0_name) {
      let nm = String(arg0_name || "").trim();
      if (!nm) return true;
      let [allow, preserve, hard_res] = this.loadHeritageLexiconFilters();
      if (allow.has(nm.toLowerCase())) return false;
      for (let i = 0; i < preserve.length; i++) if (preserve[i].test(nm)) return false;
      for (let i = 0; i < hard_res.length; i++) if (hard_res[i].test(nm)) return true;

      //Return statement
      return false;
    },

    /**
     * Checks valid historical year excluding year `0`.
     * @alias pass2_seeder.isValidYear
     *
     * @param {number|string} arg0_yr
     *
     * @returns {boolean}
     */
    isValidYear (arg0_yr) {
      let yr = parseInt(arg0_yr, 10);

      //Return statement
      return Number.isFinite(yr) && yr !== 0 && yr >= -10000 && yr <= 2026;
    },

    /**
     * Yields candidate residual items from the `3x3` `0.1-deg` neighbourhood.
     * @alias pass2_seeder.iterNearby
     *
     * @param {Map<string, Array<Object>>} arg0_grid
     * @param {number} arg1_lat
     * @param {number} arg2_lng
     *
     * @returns {Array<Object>}
     */
    iterNearby (arg0_grid, arg1_lat, arg2_lng) {
      let gx = Math.round(arg1_lat*10);
      let gy = Math.round(arg2_lng*10);
      let out = [];
      for (let dx = -1; dx <= 1; dx++) {
        for (let dy = -1; dy <= 1; dy++) {
          let bucket = arg0_grid.get(`${gx + dx},${gy + dy}`);
          if (bucket) {
            for (let i = 0; i < bucket.length; i++) out.push(bucket[i]);
          }
        }
      }

      //Return statement
      return out;
    },

    /**
     * Reads UTF-8 CSV/TSV text records using RFC-4180 quote rules.
     * @alias pass2_seeder.parseCsvRows
     *
     * @param {string} arg0_text
     *
     * @returns {Array<Object>}
     */
    parseCsvRows (arg0_text) {
      let rows = [];
      let row = [];
      let field = "";
      let in_q = false;
      let text = arg0_text;

      for (let i = 0; i < text.length; i++) {
        let ch = text[i];
        if (in_q) {
          if (ch === "\"") {
            if (text[i + 1] === "\"") { field += "\""; i++; }
            else in_q = false;
          } else {
            field += ch;
          }
        } else if (ch === "\"") {
          in_q = true;
        } else if (ch === ",") {
          row.push(field);
          field = "";
        } else if (ch === "\r" || ch === "\n") {
          if (ch === "\r" && text[i + 1] === "\n") i++;
          row.push(field);
          if (row.length > 1 || row[0] !== "") rows.push(row);
          row = [];
          field = "";
        } else {
          field += ch;
        }
      }
      if (field.length > 0 || row.length > 0) {
        row.push(field);
        rows.push(row);
      }
      if (rows.length < 2) return [];

      let headers = rows[0];
      let out = [];
      for (let r = 1; r < rows.length; r++) {
        let obj = {};
        let vals = rows[r];
        for (let c = 0; c < headers.length; c++) obj[headers[c]] = (c < vals.length) ? vals[c] : "";
        out.push(obj);
      }

      //Return statement
      return out;
    },

    /**
     * Loads allowlist/preserve/POI regex filters from `heritage_toponym_lexicon.json5`.
     * @alias pass2_seeder.loadHeritageLexiconFilters
     *
     * @returns {Array}
     */
    loadHeritageLexiconFilters () {
      if (_heritage_cache) return _heritage_cache;
      let allow = new Set();
      let preserve = [];
      let hard_res = [];
      if (fs.existsSync(HERITAGE_LEXICON_PATH)) {
        try {
          let lex = JSON5.parse(fs.readFileSync(HERITAGE_LEXICON_PATH, "utf8"));
          let a_list = lex.genuine_settlement_allowlist || [];
          for (let i = 0; i < a_list.length; i++) if (a_list[i]) allow.add(String(a_list[i]).trim().toLowerCase());
          let p_list = lex.historical_name_preserve_patterns || [];
          for (let i = 0; i < p_list.length; i++) {
            try { preserve.push(new RegExp(p_list[i], "i")); } catch (e) {}
          }
          let cats = lex.multilingual_poi_categories || {};
          for (let arr of Object.values(cats)) {
            if (!Array.isArray(arr)) continue;
            for (let i = 0; i < arr.length; i++) {
              try { hard_res.push(new RegExp(arr[i], "i")); } catch (e) {}
            }
          }
        } catch (e) {}
      }
      _heritage_cache = [allow, preserve, hard_res];

      //Return statement
      return _heritage_cache;
    },

    /**
     * Loads all Pass-2 residual files into a `0.1-deg` spatial grid.
     * @alias pass2_seeder.loadResidualsGrid
     *
     * @returns {Map<string, Array<Object>>}
     */
    loadResidualsGrid () {
      let grid = new Map();
      let total = 0;
      let regions = fs.existsSync(TOPO_DIR) ? fs.readdirSync(TOPO_DIR).sort() : [];
      for (let ri = 0; ri < regions.length; ri++) {
        let slug = regions[ri];
        let res_path = path.join(TOPO_DIR, slug, "pass2/residuals.json");
        if (!fs.existsSync(res_path)) continue;
        let raw = JSON.parse(fs.readFileSync(res_path, "utf8"));
        let items = Array.isArray(raw) ? raw : (raw.settlements || []);
        if (!Array.isArray(items)) continue;
        for (let i = 0; i < items.length; i++) {
          let it = items[i];
          let coords = it.coords;
          if (!Array.isArray(coords) || coords.length < 2) continue;
          let lng = Number(coords[0]);
          let lat = Number(coords[1]);
          let name = String(it.name || "");
          let ckey = `${lng.toFixed(5)},${lat.toFixed(5)}|${name.toLowerCase()}`;
          let ey_int = parseInt(it.earliest_year !== undefined ? it.earliest_year : 1900, 10);
          if (!Number.isFinite(ey_int)) ey_int = 1900;
          if (ey_int === 0) ey_int = -1;
          ey_int = Math.max(-10000, Math.min(2026, ey_int));
          let entry = {
            ckey: ckey,
            earliest_year: ey_int,
            existing_names: (it.names && typeof it.names === "object") ? it.names : {},
            lat: lat,
            lng: lng,
            name: name,
            non_latin: NON_LATIN_RE.test(name),
            slug: slug,
            stem: this.normaliseStem(name)
          };
          let key = `${Math.round(lat*10)},${Math.round(lng*10)}`;
          let bucket = grid.get(key);
          if (!bucket) { bucket = []; grid.set(key, bucket); }
          bucket.push(entry);
          total++;
        }
      }
      console.log(`[seed_pass2] Indexed ${total} Pass-2 residual(s) across ${grid.size} grid cells.`);

      //Return statement
      return grid;
    },

    /**
     * Normalises a place name to lowercase ASCII alphanumeric stem.
     * @alias pass2_seeder.normaliseStem
     *
     * @param {string} arg0_raw
     *
     * @returns {string}
     */
    normaliseStem (arg0_raw) {
      let s = this.cleanToLatin(arg0_raw);
      if (!s) s = String(arg0_raw || "").trim();
      let no_marks = s.normalize("NFD").replace(/\p{M}/gu, "");
      let stem = no_marks.toLowerCase().replace(/[^a-z0-9]/g, "");

      //Return statement
      return stem;
    },

    /**
     * Matches local GeoNames `feature_class === 'P'` populated places to Pass-2 residuals.
     * @alias pass2_seeder.seedGeonames
     *
     * @param {Map<string, Array<Object>>} arg0_grid
     * @param {Object} arg1_cache
     */
    seedGeonames (arg0_grid, arg1_cache) {
      let gn_files = this.discoverGeonamesFiles();
      console.log(`[seed_pass2] Source 4 scanning ${gn_files.length} unique GeoNames dump(s)...`);
      let seen_gid = new Set();
      let matched = 0;

      let processText = (raw_txt) => {
        let lines = raw_txt.split(/\r?\n/);
        for (let li = 0; li < lines.length; li++) {
          let parts = lines[li].split("\t");
          if (parts.length < 8 || parts[6] !== "P") continue;
          let gid = parts[0];
          if (seen_gid.has(gid)) continue;
          seen_gid.add(gid);
          let lat = parseFloat(parts[4]);
          let lng = parseFloat(parts[5]);
          if (!Number.isFinite(lat) || !Number.isFinite(lng)) continue;
          let nm_main = this.cleanToLatin(parts[1]) || this.cleanToLatin(parts[2]);
          if (!nm_main) continue;

          let cand_stems = new Set();
          for (let rc of [parts[1], parts[2]]) {
            let st = this.normaliseStem(rc);
            if (st) cand_stems.add(st);
          }
          if (parts[3]) {
            let alts = parts[3].split(",");
            for (let ai = 0; ai < alts.length; ai++) {
              let st = this.normaliseStem(alts[ai]);
              if (st) cand_stems.add(st);
            }
          }
          let near = this.iterNearby(arg0_grid, lat, lng);
          for (let ni = 0; ni < near.length; ni++) {
            let item = near[ni];
            let d_km = this.haversineKm(lat, lng, item.lat, item.lng);
            if (d_km > 5.0) continue;
            if (!cand_stems.has(item.stem) && !(item.non_latin && d_km <= 0.35)) continue;
            let ckey = item.ckey;
            if (arg1_cache[ckey]) continue;
            let names_map = {};
            for (let [dk, dv] of Object.entries(item.existing_names)) {
              let cn = this.cleanToLatin(dv);
              if (cn) names_map[dk] = cn;
            }
            names_map[`${item.earliest_year}.1.1`] = nm_main;
            arg1_cache[ckey] = { names: names_map, source: "geonames_gazetteer" };
            matched++;
          }
        }
      };

      for (let i = 0; i < gn_files.length; i++) {
        let p = gn_files[i];
        try {
          if (p.toLowerCase().endsWith(".zip")) {
            let zip = new AdmZip(p);
            let entries = zip.getEntries();
            for (let ei = 0; ei < entries.length; ei++) {
              let ent = entries[ei];
              if (ent.entryName.toLowerCase().endsWith(".txt") && !ent.entryName.toLowerCase().includes("readme")) {
                processText(ent.getData().toString("utf8"));
              }
            }
          } else {
            processText(fs.readFileSync(p, "utf8"));
          }
        } catch (e) {
          console.log(`[seed_pass2] Warning reading ${path.basename(p)}: ${e.message}`);
        }
      }
      console.log(`[seed_pass2] Source 4 (GeoNames) matched ${matched} residual(s) across ${seen_gid.size} unique P-class places.`);
    },

    /**
     * Matches local `wikidata_europe_attestations.json` and `mexico_ahl_historical_names.json`.
     * @alias pass2_seeder.seedLocalHistorical
     *
     * @param {Map<string, Array<Object>>} arg0_grid
     * @param {Object} arg1_cache
     */
    seedLocalHistorical (arg0_grid, arg1_cache) {
      let matched_eu = 0;
      if (fs.existsSync(WD_EU_PATH)) {
        let eu = JSON.parse(fs.readFileSync(WD_EU_PATH, "utf8"));
        let records = Array.isArray(eu) ? eu : [];
        if (!Array.isArray(eu) && eu && typeof eu === "object") {
          for (let v of Object.values(eu)) if (Array.isArray(v)) records.push(...v);
        }
        for (let i = 0; i < records.length; i++) {
          let rec = records[i];
          if (!rec || typeof rec !== "object") continue;
          let nm = this.cleanToLatin(rec.n || rec.name || "");
          let lat = parseFloat(rec.la);
          let lng = parseFloat(rec.lo);
          let yr = parseInt(rec.y, 10);
          if (!nm || !Number.isFinite(lat) || !Number.isFinite(lng) || !this.isValidYear(yr) || this.isHardHeritagePoi(nm)) continue;
          let st = this.normaliseStem(nm);
          if (!st) continue;
          let near = this.iterNearby(arg0_grid, lat, lng);
          for (let ni = 0; ni < near.length; ni++) {
            let item = near[ni];
            if (item.stem !== st || this.haversineKm(lat, lng, item.lat, item.lng) > 5.0) continue;
            let ent = arg1_cache[item.ckey];
            if (ent && ["whg", "geohack_wikidata", "wikidata_sparql_p1448", "pleiades_historical"].includes(ent.source)) continue;
            let names_map = Object.assign({}, item.existing_names || {});
            names_map[`${yr}.1.1`] = nm;
            arg1_cache[item.ckey] = { names: names_map, source: "wikidata_europe_attestations" };
            matched_eu++;
          }
        }
      }

      let matched_mx = 0;
      if (fs.existsSync(MEX_AHL_PATH)) {
        let mx = JSON.parse(fs.readFileSync(MEX_AHL_PATH, "utf8"));
        let mx_items = Array.isArray(mx) ? mx : (mx && typeof mx === "object" ? (mx.cities || mx.settlements || Object.values(mx)) : []);
        for (let i = 0; i < mx_items.length; i++) {
          let rec = mx_items[i];
          if (!rec || typeof rec !== "object") continue;
          let coords = rec.coords;
          let lat;
          let lng;
          if (Array.isArray(coords) && coords.length >= 2) {
            lng = parseFloat(coords[0]);
            lat = parseFloat(coords[1]);
          } else {
            lat = parseFloat(rec.lat);
            lng = parseFloat(rec.lng !== undefined && rec.lng !== null ? rec.lng : rec.lon);
          }
          if (!Number.isFinite(lat) || !Number.isFinite(lng)) continue;
          let nm = this.cleanToLatin(rec.name || rec.title || "");
          let st = this.normaliseStem(nm);
          if (!st) continue;
          let near = this.iterNearby(arg0_grid, lat, lng);
          for (let ni = 0; ni < near.length; ni++) {
            let item = near[ni];
            if (item.stem !== st || this.haversineKm(lat, lng, item.lat, item.lng) > 5.0) continue;
            let ent = arg1_cache[item.ckey];
            if (ent && ["whg", "geohack_wikidata", "wikidata_sparql_p1448", "pleiades_historical"].includes(ent.source)) continue;
            let names_map = Object.assign({}, item.existing_names || {});
            let hn = rec.historical_names || rec.names;
            if (Array.isArray(hn)) {
              for (let hi = 0; hi < hn.length; hi++) {
                let h = hn[hi];
                if (h && h.date && h.name) {
                  let cn = this.cleanToLatin(h.name);
                  if (cn) names_map[String(h.date)] = cn;
                }
              }
            } else if (hn && typeof hn === "object") {
              for (let [dk, dv] of Object.entries(hn)) {
                let cn = this.cleanToLatin(dv);
                if (cn) names_map[String(dk)] = cn;
              }
            }
            if (Object.keys(names_map).length === 0 && nm) names_map[`${item.earliest_year}.1.1`] = nm;
            if (Object.keys(names_map).length > 0) {
              arg1_cache[item.ckey] = { names: names_map, source: "mexico_ahl_historical" };
              matched_mx++;
            }
          }
        }
      }
      console.log(`[seed_pass2] Source 3 matched EU=${matched_eu}, Mexico=${matched_mx}.`);
    },

    /**
     * Matches Pleiades ancient/medieval attestations to Pass-2 residuals.
     * @alias pass2_seeder.seedPleiades
     *
     * @param {Map<string, Array<Object>>} arg0_grid
     * @param {Object} arg1_cache
     */
    async seedPleiades (arg0_grid, arg1_cache) {
      if (!fs.existsSync(PLEIADES_PLACES_PATH)) {
        console.log("[seed_pass2] Pleiades places file missing; skipping.");
        return;
      }
      let has_names = await this.ensurePleiadesNames();
      let places = new Map();
      let p_rows = this.parseCsvRows(zlib.gunzipSync(fs.readFileSync(PLEIADES_PLACES_PATH)).toString("utf8"));
      for (let i = 0; i < p_rows.length; i++) {
        let row = p_rows[i];
        let pid = String(row.id || "").trim();
        let lat = parseFloat(row.reprLat);
        let lng = parseFloat(row.reprLong);
        if (!Number.isFinite(lat) || !Number.isFinite(lng)) continue;
        let title = this.cleanToLatin(row.title || "");
        let min_d = Number.isFinite(parseFloat(row.minDate)) ? Math.trunc(parseFloat(row.minDate)) : 0;
        let max_d = Number.isFinite(parseFloat(row.maxDate)) ? Math.trunc(parseFloat(row.maxDate)) : 650;
        let sunset_yr = (max_d > 0) ? Math.max(300, Math.min(650, max_d)) : 650;
        if (pid && title) {
          places.set(pid, { lat: lat, lng: lng, min_date: min_d, names: [], sunset_yr: sunset_yr, title: title });
        }
      }

      if (has_names && fs.existsSync(PLEIADES_NAMES_PATH)) {
        let n_rows = this.parseCsvRows(zlib.gunzipSync(fs.readFileSync(PLEIADES_NAMES_PATH)).toString("utf8"));
        for (let i = 0; i < n_rows.length; i++) {
          let row = n_rows[i];
          let pl = places.get(String(row.pid || "").trim());
          if (!pl) continue;
          let rom = this.cleanToLatin(row.romanized || row.title || "");
          if (!rom) continue;
          let md = Number.isFinite(parseFloat(row.minDate)) ? Math.trunc(parseFloat(row.minDate)) : pl.min_date;
          pl.names.push([md, rom]);
        }
      }

      let matched = 0;
      for (let pl of places.values()) {
        let cand_stems = new Set();
        let st_t = this.normaliseStem(pl.title);
        if (st_t) cand_stems.add(st_t);
        for (let i = 0; i < pl.names.length; i++) {
          let st = this.normaliseStem(pl.names[i][1]);
          if (st) cand_stems.add(st);
        }
        if (cand_stems.size === 0) continue;

        let near = this.iterNearby(arg0_grid, pl.lat, pl.lng);
        for (let ni = 0; ni < near.length; ni++) {
          let item = near[ni];
          if (!cand_stems.has(item.stem) || this.haversineKm(pl.lat, pl.lng, item.lat, item.lng) > 8.0) continue;
          let ent = arg1_cache[item.ckey];
          if (ent && ["whg", "geohack_wikidata", "wikidata_sparql_p1448"].includes(ent.source)) continue;
          let names_map = ent ? Object.assign({}, ent.names) : {};
          for (let i = 0; i < pl.names.length; i++) {
            let [md, nm] = pl.names[i];
            if (this.isValidYear(md)) names_map[`${md}.1.1`] = nm;
          }
          if (Object.keys(names_map).length === 0 && this.isValidYear(pl.min_date)) {
            names_map[`${pl.min_date}.1.1`] = pl.title;
          }
          let mod_yr = Math.min(pl.sunset_yr || 650, Math.max(item.earliest_year, 650));
          let mod_nm = this.cleanToLatin(item.name);
          if (mod_nm && this.isValidYear(mod_yr)) names_map[`${mod_yr}.1.1`] = mod_nm;
          if (Object.keys(names_map).length > 0) {
            arg1_cache[item.ckey] = { names: names_map, source: "pleiades_historical" };
            matched++;
          }
        }
      }
      console.log(`[seed_pass2] Source 2 (Pleiades) matched ${matched} residual(s).`);
    },

    /**
     * Matches Wikidata `P1448` historical attestations to Pass-2 residuals.
     * @alias pass2_seeder.seedWikidataP1448
     *
     * @param {Map<string, Array<Object>>} arg0_grid
     * @param {Object} arg1_cache
     */
    async seedWikidataP1448 (arg0_grid, arg1_cache) {
      let rows = await this.fetchWikidataP1448();
      let matched = 0;
      for (let i = 0; i < rows.length; i++) {
        let r = rows[i];
        if (this.isHardHeritagePoi(r.name || "")) continue;
        let near = this.iterNearby(arg0_grid, r.lat, r.lng);
        for (let ni = 0; ni < near.length; ni++) {
          let item = near[ni];
          if (this.haversineKm(r.lat, r.lng, item.lat, item.lng) > 6.0) continue;
          if (!r.stem || !item.stem || r.stem !== item.stem) continue;
          let ent = arg1_cache[item.ckey];
          if (!ent || !["whg", "geohack_wikidata", "wikidata_sparql_p1448"].includes(ent.source)) {
            ent = { names: {}, source: "wikidata_sparql_p1448" };
            arg1_cache[item.ckey] = ent;
            matched++;
          }
          ent.names[r.date] = r.name;
        }
      }
      console.log(`[seed_pass2] Source 1 (Wikidata P1448) matched ${matched} residual(s).`);
    },

    /**
     * Runs the full Pass-2 deterministic gazetteer pre-seeder.
     * @alias pass2_seeder.run
     */
    async run () {
      let t0 = Date.now();
      let cache = {};
      if (fs.existsSync(CACHE_PATH)) {
        try { cache = JSON.parse(fs.readFileSync(CACHE_PATH, "utf8")); } catch (e) { cache = {}; }
      }
      let grid = this.loadResidualsGrid();
      await this.seedWikidataP1448(grid, cache);
      await this.seedPleiades(grid, cache);
      this.seedLocalHistorical(grid, cache);
      this.seedGeonames(grid, cache);

      fs.mkdirSync(GIS_CACHE_DIR, { recursive: true });
      fs.writeFileSync(CACHE_PATH, JSON.stringify(cache), "utf8");

      let by_src = {};
      for (let v of Object.values(cache)) {
        let s = (v && v.source) ? v.source : "unknown";
        by_src[s] = (by_src[s] || 0) + 1;
      }
      console.log(`[seed_pass2] Done in ${((Date.now() - t0)/1000.0).toFixed(1)}s. Total cache entries: ${Object.keys(cache).length}. Breakdown: ${JSON.stringify(by_src)}`);
    }
  };

  if (typeof global !== "undefined") global.pass2_seeder = pass2_seeder;
  if (typeof module !== "undefined" && module.exports) module.exports = { pass2_seeder };
  if (require.main === module) {
    pass2_seeder.run().catch(function (err) {
      console.error(err);
      process.exit(1);
    });
  }
}
