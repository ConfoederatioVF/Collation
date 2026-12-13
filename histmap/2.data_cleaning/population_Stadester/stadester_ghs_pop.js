//Initialise functions
{
  if (!global.population_Stadester_ghs_pop) global.population_Stadester_ghs_pop = {};
  if (!global.population_Stadester_config && typeof require !== "undefined")
    try { require(path.join(__dirname, "config", "stadester_config.js")); } catch (e) {}
  if ((!global.population_Stadester_uud || !global.population_Stadester_uud.hasCitySource) && typeof require !== "undefined")
    try { require(path.join(__dirname, "stadester_uud_fixes.js")); } catch (e) {}
  
  /**
   * Builds modern-eligible Stadestér settlement descriptor entries and spatial grid index for GHSL/GHS-POP integration.
   * @alias population_Stadester_ghs_pop.buildGHSLCityEntries
   * 
   * @param {Object} arg0_stadester_obj
   * @param {Object} [arg1_options]
   * 
   * @returns {{city_entries: Array<Object>, city_grid: Map<string, Array<number>>}}
   */
  population_Stadester_ghs_pop.buildGHSLCityEntries = function (arg0_stadester_obj, arg1_options) {
    //Convert from parameters
    let stadester_obj = arg0_stadester_obj;
    let options = (arg1_options) ? arg1_options : {};
    
    //Declare local instance variables
    let all_city_keys;
    let cfg = global.population_Stadester_config;
    let city_entries = [];
    let city_grid = new Map();
    let cutoff_year = (options.cutoff_year !== undefined) ?
      options.cutoff_year : ((cfg && cfg.cutoff_year !== undefined) ? cfg.cutoff_year : 1975);
    
    //Guard clauses
    if (!stadester_obj) return { city_entries: city_entries, city_grid: city_grid };
    
    //Function body
    all_city_keys = Object.keys(stadester_obj);
    for (let i = 0; i < all_city_keys.length; i++) {
      let local_city = stadester_obj[all_city_keys[i]];
      if (!population_Stadester_ghs_pop.isModernEligibleSettlement(local_city, all_city_keys[i], { cutoff_year: cutoff_year }))
        continue;
      
      let bounds = population_Stadester_ghs_pop.getEmpiricalBounds(local_city);
      let found_yr = parseInt(local_city["found.yr"], 10);
      let lat = Number(local_city.coords[0]);
      let lng = Number(local_city.coords[1]);
      let manual_pop_backup = (population_Stadester_uud.hasCitySource(local_city, "manual") && local_city.population) ? Object.assign({}, local_city.population) : null;
      let px = Math.min(4319, Math.max(0, Math.floor(((lng + 180)/360)*4320)));
      let py = Math.min(2159, Math.max(0, Math.floor(((90 - lat)/180)*2160)));
      let cell_key = `${Math.floor(lng)},${Math.floor(lat)}`;
      let entry_idx = city_entries.length;
      let war_pop_backup = {};
      let war_years_set = null;
      
      if (Array.isArray(local_city._war_displacement_years) && local_city._war_displacement_years.length > 0) {
        war_years_set = new Set(local_city._war_displacement_years.map(Number).filter(n => !isNaN(n)));
        if (local_city.population) {
          for (let w_yr of war_years_set) {
            if (local_city.population[w_yr] !== undefined)
              war_pop_backup[w_yr] = local_city.population[w_yr];
          }
        }
      }
      
      city_entries.push({
        city: local_city,
        epoch_cluster: {},
        found_yr: found_yr,
        has_ucdb: false,
        is_suppressed_non_ucdb_twin: false,
        is_suppressed_ucdb_twin: false,
        key: all_city_keys[i],
        lat: lat,
        lng: lng,
        manual_pop_backup: manual_pop_backup,
        norm_names: population_Stadester_ghsl.getNormalisedCityNames(local_city),
        px: px,
        py: py,
        raw_max_year: bounds.raw_max_year,
        raw_min_year: bounds.raw_min_year,
        raw_pop: (local_city.population) ? Object.assign({}, local_city.population) : {},
        ucdb_pop_by_year: {},
        ucdb_weight_by_year: {},
        war_pop_backup: war_pop_backup,
        war_years_set: war_years_set
      });
      
      if (!city_grid.has(cell_key)) city_grid.set(cell_key, []);
      city_grid.get(cell_key).push(entry_idx);
    }
    
    //Return statement
    return { city_entries: city_entries, city_grid: city_grid };
  };
  
  /**
   * Removes transient pipeline tracking properties from all cities before JSON serialisation.
   * @alias population_Stadester_ghs_pop.cleanTransientMetadata
   * 
   * @param {Object} arg0_stadester_obj
   * 
   * @returns {Object}
   */
  population_Stadester_ghs_pop.cleanTransientMetadata = function (arg0_stadester_obj) {
    //Convert from parameters
    let stadester_obj = arg0_stadester_obj;
    
    //Declare local instance variables
    let all_keys;
    let transient_keys = [
      "_max_yr", "_min_yr", "_pop_keys", "_pop_keys_sorted", "_px",
      "_has_shock_anchor", "_raw_lapsed", "_raw_max_year", "_raw_min_year", "_shock_years", "_war_displacement_years",
      "polaris_priority", "polaris_source", "type"
    ];
    
    //Guard clauses
    if (!stadester_obj || typeof stadester_obj !== "object") return stadester_obj;
    
    //Function body
    all_keys = Object.keys(stadester_obj);
    for (let i = 0; i < all_keys.length; i++) {
      let city = stadester_obj[all_keys[i]];
      if (!city || typeof city !== "object") continue;
      for (let x = 0; x < transient_keys.length; x++)
        if (city[transient_keys[x]] !== undefined)
          delete city[transient_keys[x]];
    }
    
    //Return statement
    return stadester_obj;
  };
  
  /**
   * Distributes a gridcell population across active settlements using deterministic largest-remainder integer rounding.
   * @alias population_Stadester_ghs_pop.distributeCellShare
   * 
   * @param {number} arg0_cell_pop
   * @param {number} arg1_n_active
   * @param {Array<Object>} arg2_targets
   * 
   * @returns {Map<Object, number>}
   */
  population_Stadester_ghs_pop.distributeCellShare = function (arg0_cell_pop, arg1_n_active, arg2_targets) {
    //Convert from parameters
    let cell_pop = Math.max(0, Number(arg0_cell_pop) || 0);
    let n_active = Math.max(1, parseInt(arg1_n_active) || 1);
    let targets = Array.isArray(arg2_targets) ? arg2_targets : [];
    
    //Declare local instance variables
    let allocations = new Map();
    let exact_share = cell_pop/n_active;
    let floor_share;
    let remainder;
    let sorted_targets;
    let target_int_sum;
    
    //Guard clauses
    if (targets.length === 0) return allocations;
    
    //Function body
    if (targets.length === n_active && n_active > 1) {
      target_int_sum = Math.max(0, Math.round(cell_pop));
      floor_share = Math.floor(target_int_sum/n_active);
      remainder = target_int_sum - floor_share*n_active;
      sorted_targets = targets.slice().sort(function (a, b) {
        return String(a.key || "").localeCompare(String(b.key || ""));
      });
      
      for (let i = 0; i < sorted_targets.length; i++)
        allocations.set(sorted_targets[i], floor_share + ((i < remainder) ? 1 : 0));
    } else {
      let rounded_share = Math.max(0, Math.round(exact_share));
      for (let i = 0; i < targets.length; i++)
        allocations.set(targets[i], rounded_share);
    }
    
    //Return statement
    return allocations;
  };
  
  /**
   * Resolves true empirical year bounds and lapse status for a Stadestér settlement.
   * @alias population_Stadester_ghs_pop.getEmpiricalBounds
   * 
   * @param {Object} arg0_city
   * 
   * @returns {{is_lapsed: boolean, raw_max_year: number|null, raw_min_year: number|null}}
   */
  population_Stadester_ghs_pop.getEmpiricalBounds = function (arg0_city) {
    //Convert from parameters
    let city = arg0_city;
    
    //Declare local instance variables
    let all_yrs = [];
    let is_lapsed = false;
    let pos_yrs = [];
    let raw_max_year = null;
    let raw_min_year = null;
    
    //Guard clauses
    if (!city || !city.population)
      return { is_lapsed: true, raw_max_year: null, raw_min_year: null };
    
    //Function body
    if (city._raw_lapsed === true || Number.isFinite(city._annexation_year) || Number(city.population["-999"]) === 0)
      is_lapsed = true;
    
    if (Number.isFinite(city._raw_min_year) && Number.isFinite(city._raw_max_year)) {
      raw_min_year = city._raw_min_year;
      raw_max_year = city._raw_max_year;
    } else {
      all_yrs = Object.keys(city.population).map(Number).filter(n => !isNaN(n)).sort((a, b) => a - b);
      for (let i = 0; i < all_yrs.length; i++) {
        let val = Array.isArray(city.population[all_yrs[i]]) ?
          Number(city.population[all_yrs[i]][0]) : Number(city.population[all_yrs[i]]);
        if (Number.isFinite(val) && val > 0)
          pos_yrs.push(all_yrs[i]);
      }
      if (pos_yrs.length > 0) {
        raw_min_year = pos_yrs[0];
        raw_max_year = pos_yrs[pos_yrs.length - 1];
      } else {
        is_lapsed = true;
      }
      if (all_yrs.length > 0) {
        let last_yr = all_yrs[all_yrs.length - 1];
        let last_val = Array.isArray(city.population[last_yr]) ?
          Number(city.population[last_yr][0]) : Number(city.population[last_yr]);
        if (!Number.isFinite(last_val) || last_val <= 0)
          is_lapsed = true;
      }
    }
    
    //Return statement
    return {
      is_lapsed: is_lapsed,
      raw_max_year: raw_max_year,
      raw_min_year: raw_min_year
    };
  };
  
  /**
   * Determines dynamically whether a Stadestér settlement is active in the modern era (1975-2025).
   * Admits both post-1975 settlements and earlier settlements within the HYDE-aware hiatus window (>=200 years min).
   * @alias population_Stadester_ghs_pop.isModernEligibleSettlement
   * 
   * @param {Object} arg0_city
   * @param {string} [arg1_key]
   * @param {Object} [arg2_options]
   *  @param {number} [arg2_options.cutoff_year=1975]
   * 
   * @returns {boolean}
   */
  population_Stadester_ghs_pop.isModernEligibleSettlement = function (arg0_city, arg1_key, arg2_options) {
    //Convert from parameters
    let city = arg0_city;
    let key = arg1_key;
    let options = (arg2_options) ? arg2_options : {};
    
    //Declare local instance variables
    let bounds;
    let cfg = global.population_Stadester_config;
    let cutoff_year = (options.cutoff_year !== undefined) ?
      options.cutoff_year : ((cfg && cfg.cutoff_year !== undefined) ? cfg.cutoff_year : 1975);
    let key_str;
    let lat;
    let lng;
    let max_gap;
    
    //Guard clauses
    if (!city || !Array.isArray(city.coords) || city.coords.length < 2) return false;
    lat = Number(city.coords[0]);
    lng = Number(city.coords[1]);
    if (!Number.isFinite(lat) || !Number.isFinite(lng)) return false;
    
    bounds = population_Stadester_ghs_pop.getEmpiricalBounds(city);
    if (bounds.is_lapsed || !Number.isFinite(bounds.raw_max_year)) return false;
    
    if (city.modern_active === true) return true;
    
    key_str = String(key || city.key || "");
    if (key_str.includes("_chandler_modelski") && bounds.raw_max_year < cutoff_year) return false;
    if (
      key_str.toLowerCase().includes("agglomeration") &&
      typeof population_Stadester_uud !== "undefined" &&
      typeof population_Stadester_uud.isCompleteViscountCountry === "function" &&
      population_Stadester_uud.isCompleteViscountCountry(city.country, city)
    ) return false;
    if (
      typeof population_Stadester_uud !== "undefined" &&
      typeof population_Stadester_uud.hasViscountSource === "function" &&
      population_Stadester_uud.hasViscountSource(city) &&
      bounds.raw_max_year < cutoff_year
    ) return false;
    if (
      typeof population_Stadester_uud !== "undefined" &&
      typeof population_Stadester_uud.isCompleteViscountCountry === "function" &&
      population_Stadester_uud.isCompleteViscountCountry(city.country, city) &&
      bounds.raw_max_year < cutoff_year
    ) return false;
    if (bounds.raw_max_year >= cutoff_year) return true;
    
    max_gap = (typeof population_Stadester_uud !== "undefined" && typeof population_Stadester_uud.getMaxTemporalProximityGap === "function") ?
      population_Stadester_uud.getMaxTemporalProximityGap(bounds.raw_max_year, cutoff_year) : 200;
    
    //Return statement
    return (cutoff_year - bounds.raw_max_year) <= max_gap;
  };
  
  /**
   * Builds a complete GHS-UCDB lookup map from ghsl.json backfilled with any missing clusters from GHS_UCDB_MTUC_GLOBE_R2024A.csv.
   * @alias population_Stadester_ghs_pop.loadCompleteUCDBMap
   * 
   * @param {Object} arg0_ghsl_obj
   * @param {Object} [arg1_options]
   * 
   * @returns {Map<number, Object>}
   */
  population_Stadester_ghs_pop.loadCompleteUCDBMap = function (arg0_ghsl_obj, arg1_options) {
    //Convert from parameters
    let ghsl_obj = arg0_ghsl_obj;
    let options = (arg1_options) ? arg1_options : {};
    
    //Declare local instance variables
    let all_ghsl_keys, area_cols = {}, backfilled_count = 0, cfg = global.population_Stadester_config;
    let country_idx, csv_meta_by_id = new Map(), dv_by_key = new Map(), dv_grid = new Map();
    let dv_dir = options.dataview_data_dir || "F:/Active Projects/Project 1436 - Dataview/data/stadester";
    let epochs = [1975, 1980, 1985, 1990, 1995, 2000, 2005, 2010, 2015, 2020, 2025];
    let ghsl_by_id = new Map(), headers, id_idx, lines, meta_grid = new Map(), name_idx;
    let pop_cols = {}, raw_text, repaired_count = 0, ucdb_csv_path = null;
    let ghsl_csv_candidates = [
      options.ghsl_csv_path, path.join(dv_dir, "GHSL.csv"),
      path.join((typeof h1 !== "undefined") ? h1 : "./histmap/1.data_raw", "population_Stadester", "ghsl", "GHSL.csv"),
      path.join((typeof h1 !== "undefined") ? h1 : "./histmap/1.data_raw", "population_GHSL", "GHSL.csv")
    ];
    let isMojibake = (arg0_s) => { let s = (arg0_s !== undefined && arg0_s !== null) ? String(arg0_s) : ""; return /[?\uFFFD]/.test(s) || s.includes("\u00EF\u00BF\u00BD"); };
    let parseEuFloat = (arg0_s) => parseFloat(String(arg0_s).trim().replace(/\./g, "").replace(",", "."));
    let pushGrid = (arg0_m, arg1_lat, arg2_lng, arg3_v) => {
      let gk = `${Math.floor(arg2_lng)},${Math.floor(arg1_lat)}`;
      if (!arg0_m.has(gk)) arg0_m.set(gk, []);
      arg0_m.get(gk).push(arg3_v);
    };
    let findGridMatches = (arg0_m, arg1_lat, arg2_lng) => {
      let res = [];
      for (let dx = -1; dx <= 1; dx++)
        for (let dy = -1; dy <= 1; dy++) {
          let b = arg0_m.get(`${Math.floor(arg2_lng) + dx},${Math.floor(arg1_lat) + dy}`);
          if (b) res = res.concat(b);
        }
      return res;
    };
    
    //Function body: load clean UTF-8 names from GHSL.csv, Dataview all_cities_coords.json, and city_metadata.json ([lng, lat])
    for (let i = 0; i < ghsl_csv_candidates.length; i++) {
      if (ghsl_csv_candidates[i] && fs.existsSync(ghsl_csv_candidates[i])) {
        try {
          let csv_lines = fs.readFileSync(ghsl_csv_candidates[i], "utf8").replace(/^\uFEFF/, "").split(/\r?\n/);
          for (let x = 1; x < csv_lines.length; x++) {
            let parts = csv_lines[x].split(";"), uid = Number(parts[0]);
            if (Number.isFinite(uid) && uid > 0 && (parts[1] || parts[2]))
              csv_meta_by_id.set(uid, { country: (parts[2] || "").trim(), name: (parts[1] || "").trim() });
          }
          break;
        } catch (e) {}
      }
    }
    try {
      let p_coords = path.join(dv_dir, "all_cities_coords.json");
      if (fs.existsSync(p_coords)) {
        let dv_list = JSON.parse(fs.readFileSync(p_coords, "utf8"));
        for (let i = 0; i < dv_list.length; i++) {
          let item = dv_list[i];
          if (!item || !item.key) continue;
          let k_low = String(item.key).toLowerCase();
          dv_by_key.set(k_low, item);
          if (k_low.startsWith("ghsl-")) {
            dv_by_key.set(k_low.slice(5), item);
            if (Array.isArray(item.coords) && item.coords.length >= 2)
              pushGrid(dv_grid, Number(item.coords[1]), Number(item.coords[0]), { item: item, lat: Number(item.coords[1]), lng: Number(item.coords[0]) });
          }
        }
      }
    } catch (e) {}
    try {
      let p_meta_versioned = path.join(dv_dir, "stadester_2.0", "city_metadata.json");
      let p_meta = fs.existsSync(p_meta_versioned) ? p_meta_versioned : path.join(dv_dir, "city_metadata.json");
      if (fs.existsSync(p_meta)) {
        let raw_meta = JSON.parse(fs.readFileSync(p_meta, "utf8"));
        let meta_arr = Array.isArray(raw_meta) ? raw_meta : Object.values(raw_meta);
        for (let i = 0; i < meta_arr.length; i++) {
          let m = meta_arr[i];
          if (!m || !Array.isArray(m.coords) || m.coords.length < 2) continue;
          let lat = Number(m.coords[1]), lng = Number(m.coords[0]);
          if (!Number.isFinite(lat) || !Number.isFinite(lng)) continue;
          let aliases = [m.name, ...(Array.isArray(m.other_names) ? m.other_names : []), ...(Array.isArray(m.historical_names) ? m.historical_names.map(h => h && h.name) : [])].filter(a => a && !isMojibake(a));
          if (aliases.length > 0) pushGrid(meta_grid, lat, lng, { aliases: aliases, lat: lat, lng: lng, name: m.name || aliases[0] });
        }
      }
    } catch (e) {}
    
    let repairClusterEntry = function (arg0_entry, arg1_uc_id, arg2_raw_key) {
      let entry = arg0_entry, uc_id = Number(arg1_uc_id), raw_key = String(arg2_raw_key || entry.key || "");
      let csv_rec = csv_meta_by_id.get(uc_id), orig_name = entry.name || "";
      let dv_rec = dv_by_key.get(raw_key.toLowerCase()) || dv_by_key.get(`ghsl-${raw_key.toLowerCase()}`);
      let has_coords = Array.isArray(entry.coords) && entry.coords.length >= 2;
      if (!dv_rec && has_coords) {
        let elat = Number(entry.coords[0]), elng = Number(entry.coords[1]), best_d = 0.12;
        let pool = findGridMatches(dv_grid, elat, elng);
        for (let b = 0; b < pool.length; b++) {
          let d = Math.hypot(pool[b].lat - elat, pool[b].lng - elng);
          if (d < best_d) { best_d = d; dv_rec = pool[b].item; }
        }
      }
      let clean_name = (csv_rec && csv_rec.name && !isMojibake(csv_rec.name) && csv_rec.name !== "N/A" && csv_rec.name !== "0") ?
        csv_rec.name : ((dv_rec && dv_rec.name && !isMojibake(dv_rec.name)) ? dv_rec.name : "");
      if (clean_name && (!orig_name || isMojibake(orig_name) || orig_name === "N/A" || orig_name === "0" || orig_name.startsWith("ghsl-"))) {
        if (orig_name && !isMojibake(orig_name) && orig_name !== clean_name) {
          if (!Array.isArray(entry.other_names)) entry.other_names = [];
          if (!entry.other_names.includes(orig_name)) entry.other_names.push(orig_name);
        }
        entry.name = clean_name;
        repaired_count++;
      }
      if (!entry.country || isMojibake(entry.country))
        entry.country = (csv_rec && csv_rec.country && !isMojibake(csv_rec.country)) ? csv_rec.country : ((dv_rec && dv_rec.country && !isMojibake(dv_rec.country)) ? dv_rec.country : entry.country);
      if (!entry.key || isMojibake(entry.key) || entry.key === `ghsl-${uc_id}`) {
        let prefix = raw_key.startsWith("ghsl-") ? "ghsl-" : "";
        let stem_name = (entry.name && !isMojibake(entry.name)) ? entry.name : `ghsl-${uc_id}`;
        entry.key = entry.country ? `${prefix}${stem_name}-${entry.country}` : (stem_name.startsWith("ghsl-") ? stem_name : `ghsl-${uc_id}`);
      }
      let alias_pool = (dv_rec && Array.isArray(dv_rec.other_names)) ? dv_rec.other_names.slice() : [];
      if (has_coords && typeof population_Stadester_ghsl !== "undefined") {
        let elat = Number(entry.coords[0]), elng = Number(entry.coords[1]);
        let norm_self = population_Stadester_ghsl.normaliseGHSLName(entry.name);
        let mb = findGridMatches(meta_grid, elat, elng);
        for (let m = 0; m < mb.length; m++)
          if (Math.hypot(mb[m].lat - elat, mb[m].lng - elng) <= 0.15 && norm_self &&
            (population_Stadester_ghsl.normaliseGHSLName(mb[m].name) === norm_self || mb[m].aliases.some(a => population_Stadester_ghsl.normaliseGHSLName(a) === norm_self)))
            alias_pool = alias_pool.concat(mb[m].aliases);
      }
      if (alias_pool.length > 0) {
        if (!Array.isArray(entry.other_names)) entry.other_names = [];
        for (let a = 0; a < alias_pool.length; a++)
          if (alias_pool[a] && !isMojibake(alias_pool[a]) && alias_pool[a] !== entry.name && !entry.other_names.includes(alias_pool[a]))
            entry.other_names.push(alias_pool[a]);
      }
    };
    
    if (ghsl_obj) {
      all_ghsl_keys = Object.keys(ghsl_obj);
      for (let i = 0; i < all_ghsl_keys.length; i++) {
        let local_ghsl = ghsl_obj[all_ghsl_keys[i]];
        if (local_ghsl && local_ghsl.id) {
          repairClusterEntry(local_ghsl, local_ghsl.id, all_ghsl_keys[i]);
          ghsl_by_id.set(Number(local_ghsl.id), local_ghsl);
        }
      }
    }
    let ucdb_candidates = [
      options.ucdb_csv_path, cfg && cfg.ucdb_csv_path,
      path.join((typeof h1 !== "undefined") ? h1 : "./histmap/1.data_raw", "population_GHSL", "GHS_UCDB_MTUC_GLOBE_R2024A.csv"),
      "./histmap/1.data_raw/population_GHSL/GHS_UCDB_MTUC_GLOBE_R2024A.csv"
    ];
    for (let i = 0; i < ucdb_candidates.length; i++)
      if (ucdb_candidates[i] && fs.existsSync(ucdb_candidates[i])) { ucdb_csv_path = ucdb_candidates[i]; break; }
    if (ucdb_csv_path) {
      raw_text = fs.readFileSync(ucdb_csv_path, "utf8").replace(/^\uFEFF/, "");
      lines = raw_text.split(/\r?\n/);
      if (lines.length > 1) {
        headers = lines[0].split(";").map(s => s.trim());
        id_idx = Math.max(0, headers.indexOf("ID_MTUC_G0"));
        name_idx = headers.indexOf("GC_UCN_MAI_2025"); if (name_idx < 0) name_idx = 1;
        country_idx = headers.indexOf("GC_CNT_GAD_2025"); if (country_idx < 0) country_idx = 3;
        for (let i = 0; i < epochs.length; i++) {
          pop_cols[epochs[i]] = headers.indexOf(`MT_POP_TOT_${epochs[i]}`);
          area_cols[epochs[i]] = headers.indexOf(`MT_UCA_KM2_${epochs[i]}`);
        }
        for (let i = 1; i < lines.length; i++) {
          let line = lines[i].trim();
          if (!line) continue;
          let cols = line.split(";"), uc_id = Number(cols[id_idx]);
          if (!Number.isFinite(uc_id) || uc_id <= 0 || ghsl_by_id.has(uc_id)) continue;
          let area_obj = {}, has_positive_pop = false, pop_obj = {};
          for (let x = 0; x < epochs.length; x++) {
            let ep = epochs[x], p_idx = pop_cols[ep], a_idx = area_cols[ep];
            if (p_idx >= 0 && cols[p_idx] !== undefined) {
              let p_val = parseEuFloat(cols[p_idx]);
              if (Number.isFinite(p_val) && p_val > 0) { pop_obj[ep] = Math.round(p_val); has_positive_pop = true; }
            }
            if (a_idx >= 0 && cols[a_idx] !== undefined) {
              let a_val = parseEuFloat(cols[a_idx]);
              if (Number.isFinite(a_val) && a_val > 0) area_obj[ep] = a_val;
            }
          }
          if (has_positive_pop) {
            let uc_country = (cols[country_idx] && cols[country_idx] !== "#N/A") ? String(cols[country_idx]).trim() : "";
            let uc_name = (cols[name_idx] && cols[name_idx] !== "N/A") ? String(cols[name_idx]).trim() : `ghsl-${uc_id}`;
            let raw_k = uc_country ? `${uc_name}-${uc_country}` : `ghsl-${uc_id}`;
            let entry_obj = { area: area_obj, country: uc_country, id: uc_id, key: raw_k, name: uc_name, population: pop_obj };
            repairClusterEntry(entry_obj, uc_id, raw_k);
            ghsl_by_id.set(uc_id, entry_obj);
            backfilled_count++;
          }
        }
      }
      if (backfilled_count > 0 || repaired_count > 0)
        console.log(`- Backfilled ${backfilled_count} missing GHS-UCDB clusters, repaired ${repaired_count} UTF-8 names (total ${ghsl_by_id.size} clusters).`);
    }
    
    //Return statement
    return ghsl_by_id;
  };
  
  /**
   * Loads land area mask and reference GHS_POP_2020 raster for coastal pixel snapping.
   * @alias population_Stadester_ghs_pop.loadLandAndReferenceRasters
   * 
   * @param {Object} [arg0_options]
   * 
   * @returns {{land_data: Uint32Array|null, ref_pop_data: Float32Array|null}}
   */
  population_Stadester_ghs_pop.loadLandAndReferenceRasters = function (arg0_options) {
    //Convert from parameters
    let options = (arg0_options) ? arg0_options : {};
    
    //Declare local instance variables
    let cfg = global.population_Stadester_config;
    let cleaned_folder = options.ghs_pop_cleaned_folder || (cfg && cfg.ghs_pop_cleaned_folder) ||
      path.join((typeof h2 !== "undefined") ? h2 : "./histmap/2.data_cleaning", "population_GHSL", "cleaned_rasters");
    let land_candidates = [
      options.land_area_raster_path,
      (global.landuse_Hollinger && typeof landuse_Hollinger.getLandAreaRasterPath === "function") ?
        landuse_Hollinger.getLandAreaRasterPath(options.year ?? 2026) : null,
      cfg && cfg.land_area_raster_path,
      path.join((typeof h1 !== "undefined") ? h1 : "./histmap/1.data_raw", "landuse_Hollinger", "landarea", "3.rasters", "land_area_2026.png")
    ];
    let land_data = null;
    let land_path = null;
    let pngjs_lib = (typeof pngjs !== "undefined") ? pngjs : (global.pngjs || require("pngjs"));
    let raw_fallback_folder = options.ghs_pop_raw_fallback_folder || (cfg && cfg.ghs_pop_raw_fallback_folder) ||
      path.join((typeof h1 !== "undefined") ? h1 : "./histmap/1.data_raw", "population_GHSL", "population_rasters", "2.rasters");
    let ref_candidates = [
      path.join(cleaned_folder, "GHS_POP_2020.png"),
      path.join(raw_fallback_folder, "GHS_POP_2020.png")
    ];
    let ref_pop_data = null;
    
    //Function body
    for (let i = 0; i < land_candidates.length; i++) {
      if (land_candidates[i] && fs.existsSync(land_candidates[i])) {
        land_path = land_candidates[i];
        break;
      }
    }
    if (land_path) {
      let land_png = pngjs_lib.PNG.sync.read(fs.readFileSync(land_path));
      let land_dv = new DataView(land_png.data.buffer, land_png.data.byteOffset, land_png.data.byteLength);
      let total_px = land_png.width*land_png.height;
      land_data = new Float32Array(total_px);
      for (let i = 0; i < total_px; i++)
        land_data[i] = land_dv.getFloat32(i*4, false);
    }
    
    for (let i = 0; i < ref_candidates.length; i++) {
      if (ref_candidates[i] && fs.existsSync(ref_candidates[i])) {
        let ref_png = pngjs_lib.PNG.sync.read(fs.readFileSync(ref_candidates[i]));
        let ref_dv = new DataView(ref_png.data.buffer, ref_png.data.byteOffset, ref_png.data.byteLength);
        let total_px = ref_png.width*ref_png.height;
        let cleaned_2020_y_shift = (cfg && cfg.cleaned_2020_plus_y_offset !== undefined) ? cfg.cleaned_2020_plus_y_offset : -1;
        let raw_fb_y_shift = (cfg && cfg.raw_fallback_y_offset !== undefined) ? cfg.raw_fallback_y_offset : -1;
        let y_shift = (i === 1) ? raw_fb_y_shift : cleaned_2020_y_shift;
        ref_pop_data = new Float32Array(total_px);
        for (let y = 0; y < ref_png.height; y++) {
          let sy = Math.min(ref_png.height - 1, Math.max(0, y + y_shift));
          for (let x = 0; x < ref_png.width; x++) {
            let v = ref_dv.getFloat32((sy*ref_png.width + x)*4, false);
            ref_pop_data[y*ref_png.width + x] = (Number.isFinite(v) && v > 0) ? v : 0;
          }
        }
        break;
      }
    }
    
    //Return statement
    return { land_data: land_data, ref_pop_data: ref_pop_data };
  };
  
  /**
   * Dynamically partitions 5-arcmin GHS-POP gridcells evenly (1/N) across active Stadestér settlements missing a GHS-UCDB entry,
   * strictly for post-empirical years (yr > _raw_max_year), whilst leaving empirical, inter-empirical, manual and war-displacement years intact.
   * @alias population_Stadester_ghs_pop.partitionGHSPopGridcells
   * 
   * @param {Object} arg0_stadester_obj
   * @param {Array<Object>} arg1_city_entries
   * @param {Object} [arg2_options]
   * 
   * @returns {Object}
   */
  population_Stadester_ghs_pop.partitionGHSPopGridcells = function (arg0_stadester_obj, arg1_city_entries, arg2_options) {
    //Convert from parameters
    let stadester_obj = arg0_stadester_obj;
    let city_entries = Array.isArray(arg1_city_entries) ? arg1_city_entries : [];
    let options = (arg2_options) ? arg2_options : {};
    
    //Declare local instance variables
    let bridged_count = 0;
    let cell_map = new Map();
    let cfg = global.population_Stadester_config;
    let cleaned_2020_plus_y_offset = (cfg && cfg.cleaned_2020_plus_y_offset !== undefined) ? cfg.cleaned_2020_plus_y_offset : -1;
    let cleaned_folder = options.ghs_pop_cleaned_folder || (cfg && cfg.ghs_pop_cleaned_folder) ||
      path.join((typeof h2 !== "undefined") ? h2 : "./histmap/2.data_cleaning", "population_GHSL", "cleaned_rasters");
    let cleaned_pre_2020_y_offset = (cfg && cfg.cleaned_pre_2020_y_offset !== undefined) ? cfg.cleaned_pre_2020_y_offset : -1;
    let ghsl_min = (cfg && cfg.ghsl_min_year !== undefined) ? cfg.ghsl_min_year : 1975;
    let ghsl_max = (cfg && cfg.ghsl_max_year !== undefined) ? cfg.ghsl_max_year : 2025;
    let raw_cutoff = (options.cutoff_year !== undefined) ? options.cutoff_year : ((cfg && cfg.cutoff_year !== undefined) ? cfg.cutoff_year : 1975);
    let raw_end = (options.end_year !== undefined) ? options.end_year : ((cfg && cfg.end_year !== undefined) ? cfg.end_year : 2026);
    let hyde_years = (typeof landuse_HYDE !== "undefined" && typeof landuse_HYDE.getOverlappingYears === "function") ?
      landuse_HYDE.getOverlappingYears(null, options) :
      ((global.config?.defines?.NWM?.years && global.config.defines.NWM.years.length > 0) ?
        config.defines.NWM.years.slice().sort((a, b) => a - b) :
        population_Stadester_uud.getDefaultHYDEYears());
    let cutoff_year = Math.max(ghsl_min, raw_cutoff);
    let end_year = (options.end_year !== undefined) ? raw_end :
      Math.max(raw_end, (hyde_years.length > 0 ? hyde_years[hyde_years.length - 1] : raw_end));
    let active_ghs_years = (typeof landuse_HYDE !== "undefined" && typeof landuse_HYDE.getOverlappingYears === "function") ?
      landuse_HYDE.getOverlappingYears({ min: cutoff_year, max: end_year }, options) :
      hyde_years.filter((y) => y >= cutoff_year && y <= end_year);
    let land_ref;
    let partitioned_set = new Set();
    let pngjs_lib = (typeof pngjs !== "undefined") ? pngjs : (global.pngjs || require("pngjs"));
    let preserve_manual = (cfg && cfg.preserve_manual_entries !== undefined) ? cfg.preserve_manual_entries : true;
    let preserve_war = (cfg && cfg.preserve_war_displacement_entries !== undefined) ? cfg.preserve_war_displacement_entries : true;
    let raw_fallback_folder = options.ghs_pop_raw_fallback_folder || (cfg && cfg.ghs_pop_raw_fallback_folder) ||
      path.join((typeof h1 !== "undefined") ? h1 : "./histmap/1.data_raw", "population_GHSL", "population_rasters", "2.rasters");
    let raw_fallback_y_offset = (cfg && cfg.raw_fallback_y_offset !== undefined) ? cfg.raw_fallback_y_offset : -1;
    let spatial_grid = new Map();
    
    //Guard clauses
    if (!stadester_obj || city_entries.length === 0) return stadester_obj;
    if (active_ghs_years.length === 0 || end_year < cutoff_year) return stadester_obj;
    
    //1. Suppress co-located non-UCDB agglomeration twins past their empirical span so one town never receives double shares
    for (let i = 0; i < city_entries.length; i++) {
      let ce = city_entries[i];
      let gk = `${Math.floor(ce.lng)},${Math.floor(ce.lat)}`;
      if (!spatial_grid.has(gk)) spatial_grid.set(gk, []);
      spatial_grid.get(gk).push(ce);
    }
    
    for (let i = 0; i < city_entries.length; i++) {
      let ce = city_entries[i];
      if (ce.has_ucdb || ce.is_suppressed_ucdb_twin) continue;
      let lower_key = String(ce.key || "").toLowerCase();
      let is_agg = lower_key.includes("agglomeration") || lower_key.includes("greater") || Boolean(ce.city.is_agglomeration_of);
      if (!is_agg) continue;
      
      let glat = Math.floor(ce.lat);
      let glng = Math.floor(ce.lng);
      let has_core_twin = false;
      for (let dx = -1; dx <= 1 && !has_core_twin; dx++) {
        for (let dy = -1; dy <= 1 && !has_core_twin; dy++) {
          let peers = spatial_grid.get(`${glng + dx},${glat + dy}`);
          if (!peers) continue;
          for (let a = 0; a < peers.length; a++) {
            let peer = peers[a];
            if (peer === ce || peer.is_suppressed_ucdb_twin) continue;
            let p_lower = String(peer.key || "").toLowerCase();
            if (p_lower.includes("agglomeration") || p_lower.includes("greater")) continue;
            let dist_km = population_Stadester_uud.haversineDistance(ce.city.coords, peer.city.coords);
            if (dist_km <= 25 && population_Stadester_ghsl.isCoLocatedCityTwin(ce, peer, dist_km)) {
              has_core_twin = true;
              break;
            }
          }
        }
      }
      if (has_core_twin) {
        ce.is_suppressed_non_ucdb_twin = true;
        if (ce.city.population) {
          let start_zero = Number.isFinite(ce.raw_max_year) ? Math.max(cutoff_year, ce.raw_max_year + 1) : cutoff_year;
          for (let yr = start_zero; yr <= end_year; yr++)
            ce.city.population[yr] = 0;
        }
      }
    }
    
    //2. Snap coastal water zero-cells and bin active settlements per effective gridcell
    land_ref = population_Stadester_ghs_pop.loadLandAndReferenceRasters(options);
    for (let i = 0; i < city_entries.length; i++) {
      let ce = city_entries[i];
      if (ce.is_suppressed_ucdb_twin || ce.is_suppressed_non_ucdb_twin) continue;
      let eff = population_Stadester_ghs_pop.resolveEffectiveGridcell(ce.px, ce.py, land_ref.land_data, land_ref.ref_pop_data, options);
      ce.eff_px = eff[0];
      ce.eff_py = eff[1];
      let cell_key = `${eff[0]},${eff[1]}`;
      if (!cell_map.has(cell_key)) cell_map.set(cell_key, []);
      cell_map.get(cell_key).push(ce);
    }
    
    //3. Stream overlapping annual GHS_POP rasters (checking cleaned_rasters/GHS_POP_<yr>.png directly first, falling back only when absent) and split gridcell population across active settlements
    for (let y_idx = 0; y_idx < active_ghs_years.length; y_idx++) {
      let yr = active_ghs_years[y_idx];
      let direct_cleaned_path = path.join(cleaned_folder, `GHS_POP_${yr}.png`);
      let raster_path = null;
      let y_offset = 0;

      if (fs.existsSync(direct_cleaned_path)) {
        raster_path = direct_cleaned_path;
        y_offset = (yr < 2020) ? cleaned_pre_2020_y_offset : cleaned_2020_plus_y_offset;
      } else {
        let resolved = (typeof landuse_HYDE !== "undefined" && typeof landuse_HYDE.resolveFallbackRasterPath === "function") ?
          landuse_HYDE.resolveFallbackRasterPath(yr, (cand_yr) => [
            path.join(cleaned_folder, `GHS_POP_${cand_yr}.png`),
            path.join(raw_fallback_folder, `GHS_POP_${cand_yr}.png`)
          ], {
            fallback_year: 2025,
            max_empirical_year: ghsl_max,
            min_year: cutoff_year
          }) : null;
        raster_path = resolved ? resolved.path : null;

        if (!raster_path) {
          let fallback_path = path.join(raw_fallback_folder, `GHS_POP_${yr}.png`);
          if (fs.existsSync(fallback_path)) {
            raster_path = fallback_path;
            y_offset = raw_fallback_y_offset;
          }
        } else if (raster_path.startsWith(path.normalize(cleaned_folder)) || raster_path.includes("cleaned_rasters")) {
          y_offset = (resolved.year < 2020) ? cleaned_pre_2020_y_offset : cleaned_2020_plus_y_offset;
        } else {
          y_offset = raw_fallback_y_offset;
        }
      }
      if (!raster_path) continue;
      
      let png_obj = pngjs_lib.PNG.sync.read(fs.readFileSync(raster_path));
      let dv = new DataView(png_obj.data.buffer, png_obj.data.byteOffset, png_obj.data.byteLength);
      
      for (let cell_entry of cell_map.entries()) {
        let active_members = [];
        let anchor_sample_targets = [];
        let fallback_targets = [];
        let members = cell_entry[1];
        let ramp_targets = [];
        
        for (let i = 0; i < members.length; i++) {
          let m = members[i];
          if (Number.isFinite(m.found_yr) && yr < m.found_yr && !(m.raw_pop && Number(m.raw_pop[yr]) > 0)) {
            if (!m.city.population) m.city.population = {};
            m.city.population[yr] = 0;
            continue;
          }
          active_members.push(m);
        }
        if (active_members.length === 0) continue;
        
        for (let i = 0; i < active_members.length; i++) {
          let m = active_members[i];
          if (Number.isFinite(m.raw_max_year) && m.raw_max_year >= cutoff_year && m.raw_max_year === yr && m.raw_max_year < end_year)
            anchor_sample_targets.push(m);
          if (preserve_manual && population_Stadester_uud.hasCitySource(m.city, "manual")) continue;
          if (preserve_war && m.war_years_set && m.war_years_set.has(yr)) continue;
          if (!Number.isFinite(m.raw_max_year) || !(yr > m.raw_max_year)) continue;
          if (m.raw_pop && m.raw_pop[yr] !== undefined && Number(m.raw_pop[yr]) <= 0) continue;
          
          let ucdb_w = (m.ucdb_weight_by_year && m.ucdb_weight_by_year[yr] !== undefined) ?
            m.ucdb_weight_by_year[yr] : 0;
          if (ucdb_w >= 1 - 1e-9) continue;
          if (ucdb_w > 0) {
            ramp_targets.push({ ce: m, ucdb_pop: m.ucdb_pop_by_year[yr] || 0, weight: ucdb_w });
          } else {
            fallback_targets.push(m);
          }
        }
        
        if (fallback_targets.length === 0 && ramp_targets.length === 0 && anchor_sample_targets.length === 0) continue;
        
        let eff_px = active_members[0].eff_px;
        let sample_py = Math.min(png_obj.height - 1, Math.max(0, active_members[0].eff_py + y_offset));
        let raw_val = dv.getFloat32((sample_py*png_obj.width + eff_px)*4, false);
        let cell_pop = (Number.isFinite(raw_val) && raw_val > 0) ? raw_val : 0;
        let n_active = active_members.length;
        
        for (let i = 0; i < anchor_sample_targets.length; i++)
          anchor_sample_targets[i]._base_cell_pop = cell_pop;
        
        if (fallback_targets.length > 0) {
          let alloc_map = population_Stadester_ghs_pop.distributeCellShare(cell_pop, n_active, fallback_targets);
          for (let i = 0; i < fallback_targets.length; i++) {
            let target_ce = fallback_targets[i];
            let has_modern_anchor = (
              Number.isFinite(target_ce.raw_max_year) &&
              target_ce.raw_max_year >= cutoff_year &&
              Number(target_ce.raw_pop && target_ce.raw_pop[target_ce.raw_max_year]) > 0
            );
            if (!target_ce.city.population) target_ce.city.population = {};
            if (has_modern_anchor) {
              let anchor_pop = Number(target_ce.raw_pop[target_ce.raw_max_year]);
              let cell_ratio = (target_ce._base_cell_pop > 0 && cell_pop > 0) ?
                Math.min(1.25, Math.max(0.75, cell_pop/target_ce._base_cell_pop)) : 1.0;
              target_ce.city.population[yr] = Math.max(0, Math.round(anchor_pop*cell_ratio));
            } else {
              target_ce.city.population[yr] = alloc_map.get(target_ce);
            }
            partitioned_set.add(target_ce.key);
          }
        }
        
        for (let i = 0; i < ramp_targets.length; i++) {
          let rt = ramp_targets[i];
          let base_share = cell_pop/n_active;
          let has_modern_anchor = (
            Number.isFinite(rt.ce.raw_max_year) &&
            rt.ce.raw_max_year >= cutoff_year &&
            Number(rt.ce.raw_pop && rt.ce.raw_pop[rt.ce.raw_max_year]) > 0
          );
          if (has_modern_anchor) {
            let anchor_pop = Number(rt.ce.raw_pop[rt.ce.raw_max_year]);
            let cell_ratio = (rt.ce._base_cell_pop > 0 && cell_pop > 0) ?
              Math.min(1.25, Math.max(0.75, cell_pop/rt.ce._base_cell_pop)) : 1.0;
            base_share = anchor_pop*cell_ratio;
          }
          if (!rt.ce.city.population) rt.ce.city.population = {};
          rt.ce.city.population[yr] = Math.max(0, Math.round((1 - rt.weight)*base_share + rt.weight*rt.ucdb_pop));
          partitioned_set.add(rt.ce.key);
        }
      }
    }

    if (typeof population_Stadester_uud !== "undefined" && typeof population_Stadester_uud.appendCitySources === "function") {
      for (let i = 0; i < city_entries.length; i++) {
        let ce = city_entries[i];
        if (partitioned_set.has(ce.key))
          population_Stadester_uud.appendCitySources(ce.city, "ghs_pop");
      }
    }
    
    //4. Linearly bridge pre-cutoff post-empirical spans (_raw_max_year .. 1975) for earlier-dated cities
    for (let i = 0; i < city_entries.length; i++) {
      let ce = city_entries[i];
      if (ce.is_suppressed_ucdb_twin || ce.is_suppressed_non_ucdb_twin) continue;
      if (!Number.isFinite(ce.raw_max_year) || ce.raw_max_year >= cutoff_year) continue;
      if (!ce.city.population || ce.city.population[cutoff_year] === undefined) continue;
      
      let gap = cutoff_year - ce.raw_max_year;
      let max_gap = (typeof population_Stadester_uud !== "undefined" && typeof population_Stadester_uud.getMaxTemporalProximityGap === "function") ?
        population_Stadester_uud.getMaxTemporalProximityGap(ce.raw_max_year, cutoff_year) : 200;
      if (gap > 1 && gap <= max_gap) {
        let v0 = Number(ce.city.population[ce.raw_max_year]) || 0;
        let v1 = Number(ce.city.population[cutoff_year]) || 0;
        let did_bridge = false;
        for (let x = 0; x < hyde_years.length; x++) {
          let hy = hyde_years[x];
          if (hy > ce.raw_max_year && hy < cutoff_year && ce.city.population[hy] === undefined) {
            ce.city.population[hy] = Math.max(0, Math.round(v0 + ((hy - ce.raw_max_year)/gap)*(v1 - v0)));
            did_bridge = true;
          }
        }
        if (did_bridge) bridged_count++;
      }
    }
    
    console.log(`- Partitioned post-empirical GHS-POP gridcells (${cutoff_year}-${end_year}) for ${partitioned_set.size} settlements (${bridged_count} pre-1975 bridges).`);
    
    //Return statement
    return stadester_obj;
  };
  
  /**
   * Resolves the effective 5-arcmin gridcell [px, py], snapping offshore zero-cells to the nearest populated land pixel within radius.
   * @alias population_Stadester_ghs_pop.resolveEffectiveGridcell
   * 
   * @param {number} arg0_px
   * @param {number} arg1_py
   * @param {Uint32Array|null} arg2_land_data
   * @param {Float32Array|null} arg3_ref_pop_data
   * @param {Object} [arg4_options]
   * 
   * @returns {Array<number>}
   */
  population_Stadester_ghs_pop.resolveEffectiveGridcell = function (arg0_px, arg1_py, arg2_land_data, arg3_ref_pop_data, arg4_options) {
    //Convert from parameters
    let px = parseInt(arg0_px);
    let py = parseInt(arg1_py);
    let land_data = arg2_land_data;
    let ref_pop_data = arg3_ref_pop_data;
    let options = (arg4_options) ? arg4_options : {};
    
    //Declare local instance variables
    let best_dist = Infinity;
    let best_nx = px;
    let best_ny = py;
    let best_pop = 0;
    let cfg = global.population_Stadester_config;
    let height = options.height || 2160;
    let idx = py*4320 + px;
    let radius = (options.coastal_snap_radius_px !== undefined) ?
      options.coastal_snap_radius_px : ((cfg && cfg.coastal_snap_radius_px !== undefined) ? cfg.coastal_snap_radius_px : 1);
    let width = options.width || 4320;
    
    //Guard clauses
    if (!land_data || !ref_pop_data || radius <= 0) return [px, py];
    if (land_data[idx] > 0 || ref_pop_data[idx] > 0) return [px, py];
    
    //Function body
    for (let y = -radius; y <= radius; y++) {
      let ny = py + y;
      if (ny < 0 || ny >= height) continue;
      for (let x = -radius; x <= radius; x++) {
        if (x === 0 && y === 0) continue;
        let nx = ((px + x) % width + width) % width;
        let n_idx = ny*width + nx;
        let n_pop = ref_pop_data[n_idx];
        if (n_pop <= 0) continue;
        
        let dist = Math.abs(x) + Math.abs(y);
        let land_bonus = (land_data[n_idx] > 0) ? 0 : 0.5;
        let eff_dist = dist + land_bonus;
        if (eff_dist < best_dist || (eff_dist === best_dist && n_pop > best_pop)) {
          best_dist = eff_dist;
          best_nx = nx;
          best_ny = ny;
          best_pop = n_pop;
        }
      }
    }
    
    //Return statement
    return [best_nx, best_ny];
  };
  
  if (typeof require !== "undefined" && !global.population_Stadester_ghs_pop_restore_loaded)
    try { require(path.join(__dirname, "stadester_ghs_pop_restore.js")); } catch (e) {}
  
  global.population_Stadester_ghs_pop_loaded = true;
}
