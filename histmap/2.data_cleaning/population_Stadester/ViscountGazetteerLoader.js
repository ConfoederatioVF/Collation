//Initialise functions
{
  let fs = global.fs || require("fs");
  let JSON5 = global.JSON5 || require("json5");
  let path = global.path || require("path");

  if (!global.fs) global.fs = fs;
  if (!global.path) global.path = path;
  if (!global.StadesterPartitionIO && typeof require !== "undefined") {
    try { require(path.join(__dirname, "StadesterPartitionIO.js")); } catch (e) {}
  }
  if ((!global.population_Stadester_uud || !global.population_Stadester_uud.checkExactNameMatch) && typeof require !== "undefined") {
    try { require(path.join(__dirname, "stadester_uud_sources.js")); } catch (e) {}
  }
  if ((!global.population_Stadester_uud || !global.population_Stadester_uud.haversineDistance) && typeof require !== "undefined") {
    try { require(path.join(__dirname, "stadester_uud.js")); } catch (e) {}
  }
  if ((!global.population_Stadester_uud || !global.population_Stadester_uud.appendCitySources) && typeof require !== "undefined") {
    try { require(path.join(__dirname, "stadester_uud_fixes.js")); } catch (e) {}
  }

  /**
   * Unified Operation Viscount settlement gazetteer loader and cross-frontier deduplicator.
   * Evaluates active Viscount regional projects in inverse (`z-index`) precedence order (`z_priority = order`:
   * `14` down to `1`) and within each project by internal source tier priority (`priority` descending), ensuring
   * higher-order borderland studies supersede lower-order ones on shared settlements whilst backfilling uncovered years.
   *
   * @class ViscountGazetteerLoader
   */
  global.ViscountGazetteerLoader = class {
    /**
     * Deduplicates `.other_names` case-insensitively and drops any exact match to `arg0_canonical_name`.
     * @alias ViscountGazetteerLoader.deduplicateOtherNamesCI
     *
     * @param {string} arg0_canonical_name
     * @param {Array<string>} arg1_aliases
     *
     * @returns {Array<string>}
     */
    static deduplicateOtherNamesCI (arg0_canonical_name, arg1_aliases) {
      //Convert from parameters
      let aliases = Array.isArray(arg1_aliases) ? arg1_aliases : [];
      let canonical_low = String(arg0_canonical_name || "").trim().toLowerCase();

      //Declare local instance variables
      let best_by_low = new Map();
      let order = [];
      let out = [];
      let scoreCase = function (arg0_str) {
        let has_upper = /[A-Z\u00C0-\u00DE]/.test(arg0_str);
        let has_lower = /[a-z\u00DF-\u00FF]/.test(arg0_str);
        let has_diacritic = /[\u00C0-\u024F]/.test(arg0_str);
        return (has_upper && has_lower ? 4 : (has_upper ? 1 : 2)) + (has_diacritic ? 1 : 0);
      };

      //Function body
      for (let i = 0; i < aliases.length; i++) {
        let s = String(aliases[i] || "").trim();
        let low = s.toLowerCase();
        if (!s || (canonical_low && low === canonical_low)) continue;
        if (!best_by_low.has(low)) {
          best_by_low.set(low, s);
          order.push(low);
        } else if (scoreCase(s) > scoreCase(best_by_low.get(low))) {
          best_by_low.set(low, s);
        }
      }
      for (let i = 0; i < order.length; i++)
        out.push(best_by_low.get(order[i]));

      //Return statement
      return out;
    }


    /**
     * Loads and deduplicates all active Viscount regional settlement gazetteers in descending `z_priority` (`14 -> 1`).
     * @alias ViscountGazetteerLoader.getViscountRegionalObject
     *
     * @param {Object} [arg0_options]
     *  @param {string} [arg0_options.config_path] - Optional override path for single-project manifest
     *  @param {string} [arg0_options.only_project] - Optional single Viscount project key filter (e.g. `"POLARIS"`)
     *  @param {string} [arg0_options.precedence_config_path] - Override path to `viscount_precedence.json5`
     *  @param {Array<string>} [arg0_options.project_keys] - Optional whitelist of Viscount project keys
     *  @param {string} [arg0_options.project_root] - SVEA repository root directory
     *
     * @returns {Object} Deduplicated settlement dictionary keyed cleanly for UUD merger
     */
    static getViscountRegionalObject (arg0_options) {
      //Convert from parameters
      let options = (arg0_options) ? arg0_options : {};

      //Declare local instance variables
      let active_projects = [];
      let city_spatial_grid = new Map();
      let city_token_index = new Map();
      let exact_coord_match_km = 2.5;
      let haversine_name_match_km = 15.0;
      let loaded_count_by_project = {};
      let return_obj = {};
      let root_dir = (options.project_root) ? options.project_root : ((fs.existsSync("./histmap/1.data_raw")) ?
        path.resolve(".") : path.resolve(__dirname, "../../.."));
      let spatial_step_deg = 0.25;
      let total_gazetteer_files = 0;

      //Function body
      active_projects = this.resolveActiveProjects(root_dir, options);
      if (active_projects.length === 0) {
        console.error("[ViscountGazetteerLoader] No active Viscount gazetteer manifests found on disk.");
        return {};
      }

      for (let i = 0; i < active_projects.length; i++) {
        let proj = active_projects[i];
        let manifest_path = (options.config_path && active_projects.length === 1) ?
          path.resolve(options.config_path) :
          path.resolve(root_dir, proj.gazetteer_manifest);

        if (!fs.existsSync(manifest_path)) continue;

        let manifest_obj;
        try {
          manifest_obj = JSON5.parse(fs.readFileSync(manifest_path, "utf8"));
        } catch (e) {
          console.error(`[ViscountGazetteerLoader] Failed to parse manifest ${manifest_path}:`, e);
          continue;
        }

        let proj_exact_km = exact_coord_match_km;
        let proj_name_km = haversine_name_match_km;
        let merge_opts = manifest_obj.merge_options || manifest_obj.deduplication;
        if (merge_opts) {
          if (Number.isFinite(merge_opts.exact_coord_match_km))
            proj_exact_km = merge_opts.exact_coord_match_km;
          if (Number.isFinite(merge_opts.haversine_name_match_km))
            proj_name_km = merge_opts.haversine_name_match_km;
        }

        let gazetteers = Array.isArray(manifest_obj.gazetteers) ?
          manifest_obj.gazetteers.slice().sort(function (arg0_a, arg1_b) {
            let p_diff = (arg1_b.priority || 0) - (arg0_a.priority || 0);
            if (p_diff !== 0) return p_diff;
            let end_a = (Array.isArray(arg0_a.domain) && arg0_a.domain.length >= 2) ? Number(arg0_a.domain[1]) : -Infinity;
            let end_b = (Array.isArray(arg1_b.domain) && arg1_b.domain.length >= 2) ? Number(arg1_b.domain[1]) : -Infinity;
            return end_b - end_a;
          }) : [];

        let pre_annex_dir = path.join(root_dir, "histmap/1.data_raw/population_regional", proj.key, "_shared/settlement_sources/pre_annexation_towns");
        if (fs.existsSync(pre_annex_dir)) {
          let pa_files = fs.readdirSync(pre_annex_dir).filter(function (arg0_f) { return arg0_f.endsWith(".json"); });
          for (let pa_i = 0; pa_i < pa_files.length; pa_i++) {
            gazetteers.push({
              id: `pre_annexation_${pa_files[pa_i].replace(/\.json$/, "")}`,
              path: path.join(pre_annex_dir, pa_files[pa_i]),
              priority: 50
            });
          }
        }

        loaded_count_by_project[proj.key] = 0;
        total_gazetteer_files += gazetteers.length;

        this.mergeProjectGazetteers(return_obj, city_spatial_grid, {
          bboxes: options.bboxes,
          exact_coord_match_km: proj_exact_km,
          gazetteers: gazetteers,
          haversine_name_match_km: proj_name_km,
          loaded_count_by_project: loaded_count_by_project,
          proj: proj,
          root_dir: root_dir,
          spatial_step_deg: spatial_step_deg,
          token_index: city_token_index
        });
      }

      //Harmonise standalone Ch. 1-3 pre-modern POLARIS entries so none terminate at a cliff right at 1900
      let uud_ref = global.population_Stadester_uud || {};
      let pol_keys = Object.keys(return_obj);
      for (let i = 0; i < pol_keys.length; i++) {
        let pk = pol_keys[i];
        let city = return_obj[pk];
        if (!city || city.viscount_project !== "POLARIS" || !(city.polaris_priority < 3) || !city.population)
          continue;
        let yrs = Object.keys(city.population).map(Number).filter(function (arg0_n) {
          return Number.isFinite(arg0_n) && Number(city.population[arg0_n]) > 0;
        }).sort(function (arg0_a, arg1_b) { return arg0_a - arg1_b; });
        if (yrs.length === 0) continue;

        if (yrs[0] <= 1858) {
          for (let y = 0; y < yrs.length; y++)
            if (yrs[y] > 1858) delete city.population[yrs[y]];
        } else if (yrs[yrs.length - 1] <= 1900 && Array.isArray(city.coords) && city.coords.length >= 2) {
          let lat = Number(city.coords[0]);
          let lng = Number(city.coords[1]);
          let gx = Math.floor(lng/spatial_step_deg);
          let gy = Math.floor(lat/spatial_step_deg);
          let best_peer = null;
          let best_dist = 8.0;
          for (let dx = -1; dx <= 1; dx++) {
            for (let dy = -1; dy <= 1; dy++) {
              let bucket = city_spatial_grid.get(`${gx + dx},${gy + dy}`);
              if (!bucket) continue;
              for (let b = 0; b < bucket.length; b++) {
                let peer = return_obj[bucket[b]];
                if (!peer || peer === city || peer.viscount_project !== "POLARIS" || peer.polaris_priority !== 3)
                  continue;
                if (peer.country !== city.country) continue;
                let is_name_match = (typeof uud_ref.checkExactNameMatch === "function") ?
                  uud_ref.checkExactNameMatch(city, peer) : (city.name === peer.name);
                if (!is_name_match) continue;
                let dist_km = (typeof uud_ref.haversineDistance === "function") ?
                  uud_ref.haversineDistance(city.coords, peer.coords) : 999999;
                if (dist_km <= best_dist) {
                  best_dist = dist_km;
                  best_peer = peer;
                }
              }
            }
          }
          if (best_peer) {
            if (!best_peer.population) best_peer.population = {};
            for (let y = 0; y < yrs.length; y++)
              if (yrs[y] < 1897 && best_peer.population[yrs[y]] === undefined)
                best_peer.population[yrs[y]] = city.population[yrs[y]];
            if (Array.isArray(city.other_names)) {
              if (!best_peer.other_names) best_peer.other_names = [];
              for (let on = 0; on < city.other_names.length; on++)
                if (city.other_names[on] && !best_peer.other_names.includes(city.other_names[on]))
                  best_peer.other_names.push(city.other_names[on]);
            }
            if (city.name && city.name !== best_peer.name && best_peer.other_names && !best_peer.other_names.includes(city.name))
              best_peer.other_names.push(city.name);
            delete return_obj[pk];
          } else {
            for (let y = 0; y < yrs.length; y++)
              if (yrs[y] > 1896) delete city.population[yrs[y]];
          }
        }
      }

      let proj_summary = Object.keys(loaded_count_by_project)
        .map(function (arg0_k) { return `${arg0_k}: ${loaded_count_by_project[arg0_k]}`; })
        .join(", ");
      console.log(`- [ViscountGazetteerLoader] Loaded ${Object.keys(return_obj).length} deduplicated settlements from ${active_projects.length} Viscount project(s) / ${total_gazetteer_files} gazetteers (${proj_summary}).`);

      //Return statement
      return return_obj;
    }


    /**
     * Checks whether two settlements share compatible population scales before name-based spatial merging,
     * preventing small homonym villages from overwriting nearby cities.
     * @alias ViscountGazetteerLoader.hasCompatiblePopulationScale
     *
     * @param {Object} arg0_pop_a
     * @param {Object} arg1_pop_b
     *
     * @returns {boolean}
     */
    static hasCompatiblePopulationScale (arg0_pop_a, arg1_pop_b) {
      //Convert from parameters
      let pop_a = (arg0_pop_a && typeof arg0_pop_a === "object") ? arg0_pop_a : {};
      let pop_b = (arg1_pop_b && typeof arg1_pop_b === "object") ? arg1_pop_b : {};

      //Declare local instance variables
      let best_gap = Infinity;
      let best_pair = null;
      let yrs_a = Object.keys(pop_a).map(Number).filter(function (arg0_n) { return Number.isFinite(arg0_n) && Number(pop_a[arg0_n]) > 0; });
      let yrs_b = Object.keys(pop_b).map(Number).filter(function (arg0_n) { return Number.isFinite(arg0_n) && Number(pop_b[arg0_n]) > 0; });

      //Guard clauses
      if (yrs_a.length === 0 || yrs_b.length === 0) return true;

      //Function body
      for (let i = 0; i < yrs_a.length; i++) {
        for (let x = 0; x < yrs_b.length; x++) {
          let gap = Math.abs(yrs_a[i] - yrs_b[x]);
          if (gap < best_gap || (gap === best_gap && Math.max(yrs_a[i], yrs_b[x]) <= 2021)) {
            best_gap = gap;
            best_pair = [Number(pop_a[yrs_a[i]]), Number(pop_b[yrs_b[x]])];
          }
        }
      }

      if (best_pair && best_gap <= 30) {
        let p_big = Math.max(best_pair[0], best_pair[1]);
        let p_small = Math.max(1, Math.min(best_pair[0], best_pair[1]));
        if (p_big >= 5000 && (p_big/p_small) > 5.0)
          return false;
      }

      //Return statement
      return true;
    }


    /**
     * Merges all sorted gazetteer files for a single Viscount project into `arg0_return_obj` using a spatial index.
     * @alias ViscountGazetteerLoader.mergeProjectGazetteers
     *
     * @param {Object} arg0_return_obj
     * @param {Map} arg1_spatial_grid
     * @param {Object} arg2_options
     */
    static mergeProjectGazetteers (arg0_return_obj, arg1_spatial_grid, arg2_options) {
      //Convert from parameters
      let return_obj = arg0_return_obj;
      let spatial_grid = arg1_spatial_grid;
      let options = (arg2_options) ? arg2_options : {};

      //Declare local instance variables
      let exact_coord_match_km = options.exact_coord_match_km || 2.5;
      let gazetteers = options.gazetteers || [];
      let haversine_name_match_km = options.haversine_name_match_km || 15.0;
      let loaded_counts = options.loaded_count_by_project || {};
      let proj = options.proj;
      let root_dir = options.root_dir;
      let spatial_step_deg = options.spatial_step_deg || 0.5;
      let token_index = options.token_index || new Map();
      let uud = global.population_Stadester_uud || {};

      //Function body
      for (let i = 0; i < gazetteers.length; i++) {
        let gaz_entry = gazetteers[i];
        let gaz_id = gaz_entry.key || gaz_entry.id;
        let gaz_path = path.resolve(root_dir, gaz_entry.path || gaz_entry.file_path || "");
        let raw_json;

        if (!gaz_path || !fs.existsSync(gaz_path)) {
          console.error(`[ViscountGazetteerLoader] Gazetteer file missing at ${gaz_path}`);
          continue;
        }

        try {
          let raw_text = fs.readFileSync(gaz_path, "utf8");
          if (gaz_path.endsWith(".json")) {
            try {
              raw_json = JSON.parse(raw_text);
            } catch (json_err) {
              raw_json = JSON5.parse(raw_text);
            }
          } else {
            raw_json = JSON5.parse(raw_text);
          }
        } catch (e) {
          console.error(`[ViscountGazetteerLoader] Failed to parse ${gaz_path}:`, e);
          continue;
        }

        if (Array.isArray(raw_json)) {
          let dict_obj = {};
          for (let pa_x = 0; pa_x < raw_json.length; pa_x++) {
            let item = raw_json[pa_x];
            if (!item || !item.name || !Array.isArray(item.coords)) continue;
            let k_base = `${String(item.name).trim()}-${String(item.country || "Unknown").trim()}`;
            let k_use = k_base;
            let k_idx = 2;
            while (dict_obj[k_use]) k_use = `${k_base}_${k_idx++}`;
            dict_obj[k_use] = item;
          }
          raw_json = dict_obj;
        }

        let ledger_by_key = new Map();
        let gaz_dir = path.dirname(gaz_path);
        if (fs.existsSync(gaz_dir)) {
          let led_file = fs.readdirSync(gaz_dir).find(function (arg0_f) {
            return arg0_f.endsWith("_source_ledger.json5") || arg0_f.endsWith("_source_ledger.json");
          });
          if (led_file) {
            try {
              let led_raw = fs.readFileSync(path.join(gaz_dir, led_file), "utf8");
              let led_obj = JSON5.parse(led_raw);
              let led_cands = led_obj.candidates || led_obj.settlements || led_obj.entries || [];
              for (let lc_i = 0; lc_i < led_cands.length; lc_i++) {
                let lc = led_cands[lc_i];
                if (!lc || (lc.status && lc.status !== "included")) continue;
                let lkey = lc.settlement_key || (lc.name && lc.country ? `${lc.name}-${lc.country}` : lc.name);
                if (!lkey) continue;
                let lrecs = [];
                let pushLed = function (arg0_v) {
                  if (!arg0_v) return;
                  if (Array.isArray(arg0_v)) {
                    for (let x = 0; x < arg0_v.length; x++) pushLed(arg0_v[x]);
                  } else if (typeof arg0_v === "string" && arg0_v.trim()) {
                    let s = arg0_v.trim();
                    if (!/^Verified [A-Z]+ Tier/i.test(s) && !lrecs.includes(s)) lrecs.push(s);
                  }
                };
                pushLed(lc.sources);
                pushLed(lc.source);
                pushLed(lc.source_citation);
                pushLed(lc.bib_key);
                pushLed(lc.citation);
                if (typeof lc.justification === "string") {
                  let sm = lc.justification.match(/;\s*source[s]?:\s*(.+)$/i);
                  if (sm) pushLed(sm[1].replace(/\s*\([A-Za-z0-9_-]{3,12}\)\s*$/, "").trim());
                  let im = lc.justification.match(/Ingested from\s+(.+?)\s+and verified/i);
                  if (im) pushLed(im[1].trim());
                }
                if (lrecs.length > 0) ledger_by_key.set(lkey, lrecs);
              }
            } catch (e) {}
          }
        }

        let all_keys = Object.keys(raw_json);
        for (let x = 0; x < all_keys.length; x++) {
          let city_key = all_keys[x];
          let raw_city = raw_json[city_key];
          if (!raw_city || !Array.isArray(raw_city.coords) || raw_city.coords.length < 2) continue;

          let lat = parseFloat(raw_city.coords[0]);
          let lng = parseFloat(raw_city.coords[1]);
          if (!Number.isFinite(lat) || !Number.isFinite(lng)) continue;
          if (lat < -90 || lat > 90 || lng < -180 || lng > 180) continue;
          if (Array.isArray(options.bboxes) && options.bboxes.length > 0) {
            let in_any_bbox = false;
            for (let b = 0; b < options.bboxes.length; b++) {
              let bb = options.bboxes[b];
              if (lat >= bb.lat_min && lat <= bb.lat_max && lng >= bb.lng_min && lng <= bb.lng_max) {
                in_any_bbox = true;
                break;
              }
            }
            if (!in_any_bbox) continue;
          }

          let annex_yr = (raw_city.annexation_year !== undefined && raw_city.annexation_year !== null) ?
            parseInt(raw_city.annexation_year, 10) : NaN;
          let first_yr = (raw_city.first_attested_year !== undefined && raw_city.first_attested_year !== null) ?
            parseInt(raw_city.first_attested_year, 10) : NaN;
          let raw_shock_arr = Array.isArray(raw_city._shock_years) ? raw_city._shock_years :
            (Array.isArray(raw_city.shock_years) ? raw_city.shock_years : []);
          let shock_years_list = [];
          for (let s = 0; s < raw_shock_arr.length; s++) {
            let s_yr = parseInt(raw_shock_arr[s], 10);
            if (Number.isFinite(s_yr) && !shock_years_list.includes(s_yr))
              shock_years_list.push(s_yr);
          }

          let clean_pop = {};
          if (raw_city.population && typeof raw_city.population === "object") {
            let pop_years = Object.keys(raw_city.population);
            for (let y = 0; y < pop_years.length; y++) {
              let yr = parseInt(pop_years[y], 10);
              let val = Number(raw_city.population[pop_years[y]]);
              if (!Number.isFinite(yr) || !Number.isFinite(val)) continue;
              if (val > 0) {
                if (Number.isFinite(annex_yr) && yr >= annex_yr) continue;
                clean_pop[yr] = Math.round(val);
              } else if (val === 0 && (raw_city._raw_lapsed === true || yr === -999 || (yr >= 410 && yr <= 1150) || shock_years_list.includes(yr))) {
                clean_pop[yr] = 0;
              }
            }
          }
          if (Object.keys(clean_pop).length === 0) continue;

          let extra_hist_aliases = Array.isArray(raw_city.other_names) ? raw_city.other_names.slice() : [];
          if (Array.isArray(raw_city.historical_names)) {
            for (let hi = 0; hi < raw_city.historical_names.length; hi++)
              if (typeof raw_city.historical_names[hi] === "string")
                extra_hist_aliases.push(raw_city.historical_names[hi]);
          } else if (raw_city.historical_names && typeof raw_city.historical_names === "object") {
            let hvals = Object.values(raw_city.historical_names);
            for (let hi = 0; hi < hvals.length; hi++)
              if (typeof hvals[hi] === "string")
                extra_hist_aliases.push(hvals[hi]);
          }

          let raw_granular = [];
          let addGranularField = function (arg0_val, arg1_require_structured) {
            if (Array.isArray(arg0_val)) {
              for (let gi = 0; gi < arg0_val.length; gi++) addGranularField(arg0_val[gi], arg1_require_structured);
            } else if (typeof arg0_val === "string" && arg0_val.trim().length > 0) {
              let g_clean = arg0_val.replace(/[\t\r\n]+/g, " ").replace(/\s+/g, " ").trim();
              if (!g_clean) return;
              if (arg1_require_structured) {
                let is_tag = /^(?:[A-Z]{2,6}_[A-Za-z0-9_]+|W\d+_[A-Za-z0-9_]+|SHK_S\d+[A-Za-z0-9_]*)$/.test(g_clean);
                let has_bib_signal = /(\b(?:1[0-9]{3}|20[0-2][0-9])\b|https?:\/\/|doi:|Archive|Archivo|Census|Perepis)/i.test(g_clean);
                let is_prose = /^(?:Note:|absent\s+from|absorbed\s|accompained|modelled\s+strictly)/i.test(g_clean) || /modelled\s+strictly|anchor\s+fortress|\bhorizon\.?$/i.test(g_clean);
                if (is_prose || (!is_tag && !has_bib_signal)) return;
              }
              if (!raw_granular.includes(g_clean)) raw_granular.push(g_clean);
            }
          };
          addGranularField(raw_city.sources, false);
          addGranularField(raw_city.source, false);
          addGranularField(raw_city.source_citation, false);
          addGranularField(raw_city.provenance_source, false);
          addGranularField(raw_city.citation, false);
          addGranularField(raw_city.bib_key, false);
          addGranularField(raw_city.provenance, true);
          addGranularField(raw_city.reference, true);
          addGranularField(raw_city.evidence_basis, true);
          if (ledger_by_key.has(city_key)) addGranularField(ledger_by_key.get(city_key));
          let has_shk_anchor = (shock_years_list.length > 0 && raw_granular.some(function (arg0_s) {
            return /^SHK_S\d+/i.test(String(arg0_s || ""));
          }));

          let raw_scope = String(raw_city.population_scope || raw_city.extent_type || "").toLowerCase();
          let is_metro_cand = Boolean(
            raw_scope === "metro" ||
            raw_city.is_agglomeration === true ||
            /\(metro\)|agglomeration|metropolitan/i.test(String(raw_city.name || city_key || ""))
          );
          let candidate_city = {
            _chapter_refs: (proj.key && gaz_id) ? [`${proj.key}/${gaz_id}`] : [],
            _granular_sources: raw_granular,
            _raw_lapsed: Boolean(raw_city._raw_lapsed === true || clean_pop["-999"] === 0),
            coords: [lat, lng],
            country: raw_city.country || gaz_entry.default_country || proj.default_country || "Russia",
            is_capital: Boolean(raw_city.is_capital || raw_city.capital),
            key: city_key,
            name: raw_city.name || city_key.split("-")[0],
            original_names: [],
            other_names: this.deduplicateOtherNamesCI(raw_city.name || city_key.split("-")[0], extra_hist_aliases),
            gazetteer_region: raw_city.region || gaz_id,
            polaris_priority: gaz_entry.priority || 1,
            polaris_source: gaz_id,
            population: clean_pop,
            sources: [proj.key],
            viscount_order: proj.order,
            viscount_project: proj.key,
            viscount_z_priority: proj.z_priority
          };
          if (shock_years_list.length > 0) candidate_city._shock_years = shock_years_list;
          if (has_shk_anchor) candidate_city._has_shock_anchor = true;
          if (Number.isFinite(annex_yr)) candidate_city._annexation_year = annex_yr;
          if (raw_scope) candidate_city.population_scope = raw_scope;
          if (raw_city.extent_type) candidate_city.extent_type = raw_city.extent_type;
          if (raw_city.metro_parent_key) candidate_city.metro_parent_key = raw_city.metro_parent_key;
          if (raw_city.metro_key) candidate_city.metro_key = raw_city.metro_key;
          if (raw_city.is_agglomeration_of) candidate_city.is_agglomeration_of = raw_city.is_agglomeration_of;
          if (is_metro_cand) {
            candidate_city.extent_type = "metro";
            candidate_city.is_agglomeration = true;
            candidate_city.population_scope = "metro";
          }
          let raw_found = (raw_city["found.yr"] !== undefined) ? raw_city["found.yr"] :
            (raw_city.foundation_year !== undefined ? raw_city.foundation_year : (Number.isFinite(first_yr) ? first_yr : undefined));
          if (raw_found !== undefined && Number.isFinite(Number(raw_found))) {
            let parsed_found = parseInt(raw_found, 10);
            candidate_city["found.yr"] = parsed_found;
            candidate_city.foundation_year = parsed_found;
          }
          if (candidate_city._has_shock_anchor === true && Number.isFinite(candidate_city["found.yr"])) {
            let pop_clean_vals_yr = Object.keys(clean_pop).map(Number).filter(Number.isFinite);
            if (pop_clean_vals_yr.length > 0) {
              let min_clean_yr = Math.min.apply(null, pop_clean_vals_yr);
              if (min_clean_yr < candidate_city["found.yr"]) {
                candidate_city["found.yr"] = min_clean_yr;
                candidate_city.foundation_year = min_clean_yr;
              }
            }
          }
          if (Number.isFinite(candidate_city["found.yr"])) {
            let cand_f_yr = candidate_city["found.yr"];
            let pop_clean_keys = Object.keys(clean_pop);
            for (let py = 0; py < pop_clean_keys.length; py++) {
              let yr_clean_n = parseInt(pop_clean_keys[py], 10);
              if (Number.isFinite(yr_clean_n) && yr_clean_n < cand_f_yr)
                delete clean_pop[pop_clean_keys[py]];
            }
          }
          let w_years = (gaz_id === "russian_invasion_of_ukraine" && (candidate_city.country === "Ukraine" || raw_city._war_displacement === true))
            ? Object.keys(clean_pop).map(Number).filter(function (arg0_n) { return !isNaN(arg0_n); })
            : [];
          for (let s = 0; s < shock_years_list.length; s++) {
            if (clean_pop[shock_years_list[s]] !== undefined && !w_years.includes(shock_years_list[s]))
              w_years.push(shock_years_list[s]);
          }
          if (w_years.length > 0)
            candidate_city._war_displacement_years = w_years;

          let candidate_names = (typeof uud.getAllCityNames === "function") ? uud.getAllCityNames(candidate_city) : [candidate_city.name];
          candidate_city.original_names = candidate_names.slice();
          let norm_helper = (typeof uud.getNameNormaliser === "function") ? uud.getNameNormaliser() : null;
          if (norm_helper && norm_helper.isNonHabitationFeature(candidate_city.name)) continue;
          if (norm_helper && norm_helper.resolveHistoricalAmalgamation(candidate_city.name, candidate_city.country, candidate_city.coords))
            candidate_city._is_class3_candidate = true;
          if (typeof uud.assignMunicipalMetadata === "function")
            uud.assignMunicipalMetadata(candidate_city);

          let cand_yr_nums = Object.keys(candidate_city.population).map(Number).filter(function (arg0_n) { return !isNaN(arg0_n); }).sort(function (arg0_a, arg1_b) { return arg0_a - arg1_b; });
          let cand_max_yr = cand_yr_nums[cand_yr_nums.length - 1];
          let cand_min_yr = cand_yr_nums[0];

          //Collect lossless candidate pool via inverted semantic/subdivision token index (or fallback to spatial grid)
          let base_gx = Math.floor(lng/spatial_step_deg);
          let base_gy = Math.floor(lat/spatial_step_deg);
          let cand_tokens = (typeof uud.getCityMatchTokens === "function") ? uud.getCityMatchTokens(candidate_city) : null;
          let candidate_pool = [];
          if (cand_tokens && cand_tokens.length > 0) {
            let seen_pool = new Set();
            for (let t = 0; t < cand_tokens.length; t++) {
              let hits = token_index.get(cand_tokens[t]);
              if (!hits) continue;
              for (let h = 0; h < hits.length; h++) {
                if (!seen_pool.has(hits[h])) {
                  seen_pool.add(hits[h]);
                  candidate_pool.push(hits[h]);
                }
              }
            }
          } else {
            for (let dx = -1; dx <= 1; dx++) {
              for (let dy = -1; dy <= 1; dy++) {
                let bucket = spatial_grid.get(`${base_gx + dx},${base_gy + dy}`);
                if (bucket) {
                  for (let b = 0; b < bucket.length; b++)
                    candidate_pool.push(bucket[b]);
                }
              }
            }
          }

          let matched_key = undefined;
          let max_dlat = haversine_name_match_km/111.0 + 0.02;
          let max_dlng = max_dlat*2.5;
          for (let y = 0; y < candidate_pool.length; y++) {
            let ex_key = candidate_pool[y];
            let ex_city = return_obj[ex_key];
            if (!ex_city || !Array.isArray(ex_city.coords)) continue;
            if (Math.abs(ex_city.coords[0] - lat) > max_dlat || Math.abs(ex_city.coords[1] - lng) > max_dlng)
              continue;
            let is_metro_ex = Boolean(
              ex_city.population_scope === "metro" ||
              ex_city.extent_type === "metro" ||
              ex_city.is_agglomeration === true ||
              /\(metro\)|agglomeration|metropolitan/i.test(String(ex_city.name || ex_key || ""))
            );
            if (is_metro_ex !== is_metro_cand) continue;

            let dist_km = (typeof uud.haversineDistance === "function") ?
              uud.haversineDistance(ex_city.coords, candidate_city.coords) : 999999;
            if (dist_km > haversine_name_match_km) continue;

            let is_cross_project = ex_city.viscount_project !== candidate_city.viscount_project;
            if ((ex_city._is_class3_candidate || candidate_city._is_class3_candidate) && norm_helper && norm_helper.foldAscii(ex_city.name) !== norm_helper.foldAscii(candidate_city.name))
              continue;
            let mun_gate = (typeof uud.canMergeMunicipalities === "function") ?
              uud.canMergeMunicipalities(ex_city, candidate_city, { max_semantic_km: haversine_name_match_km }) :
              { allow: false, reason: "no_gate" };
            if (!mun_gate.allow) continue;
            let is_name_match = (mun_gate.reason === "intra_municipal_subdivision") || (
              (typeof uud.checkExactNameMatch === "function") ?
                uud.checkExactNameMatch(ex_city, candidate_city) : (ex_city.name === candidate_city.name)
            );

            if (is_name_match) {
              let ex_yr_nums = Object.keys(ex_city.population).map(Number).filter(function (arg0_n) { return !isNaN(arg0_n); }).sort(function (arg0_a, arg1_b) { return arg0_a - arg1_b; });
              let ex_max_yr = ex_yr_nums[ex_yr_nums.length - 1];
              let ex_min_yr = ex_yr_nums[0];
              let is_pre1815_bridge = (Math.min(ex_max_yr, cand_max_yr) <= 1815 && is_name_match);
              let is_same_project_exact_site = Boolean(
                !is_cross_project &&
                is_name_match &&
                (dist_km <= 0.5 || (proj.key === "INDUS" && dist_km <= 8.0))
              );

              if (!is_same_project_exact_site && dist_km > 1.0 && !is_pre1815_bridge && !this.hasCompatiblePopulationScale(ex_city.population, candidate_city.population))
                continue;
              let is_temporally_compatible = true;

              if (!is_same_project_exact_site && (ex_min_yr > cand_max_yr || cand_min_yr > ex_max_yr)) {
                let gap_end = (ex_min_yr > cand_max_yr) ? ex_min_yr : cand_min_yr;
                let gap_start = (ex_min_yr > cand_max_yr) ? cand_max_yr : ex_max_yr;
                let max_allowed_gap = (typeof uud.getMaxTemporalProximityGap === "function") ?
                  uud.getMaxTemporalProximityGap(gap_start, gap_end) :
                  ((gap_start < 0 && gap_end <= 200) ? 1000 : 200);
                if ((gap_end - gap_start) > max_allowed_gap)
                  is_temporally_compatible = false;
              }
              if (is_temporally_compatible) {
                matched_key = ex_key;
                ex_city._matched_max_yr = ex_max_yr;
                break;
              }
            }
          }

          if (matched_key) {
            let ex_city = return_obj[matched_key];
            let cand_years = Object.keys(candidate_city.population);
            let ex_is_higher_z = (ex_city.viscount_z_priority > candidate_city.viscount_z_priority);

            for (let y = 0; y < cand_years.length; y++) {
              let yr = cand_years[y];
              let yr_num = Number(yr);
              let cand_shock = Array.isArray(candidate_city._shock_years) && candidate_city._shock_years.includes(yr_num);
              let ex_shock = Array.isArray(ex_city._shock_years) && ex_city._shock_years.includes(yr_num);
              if (ex_is_higher_z) {
                //Higher z_priority project keeps canonical values; lower z_priority backfills missing years only
                if (ex_city.population[yr] === undefined)
                  ex_city.population[yr] = candidate_city.population[yr];
              } else if (gaz_id === "russian_invasion_of_ukraine" || ex_city.population[yr] === undefined || (cand_shock && !ex_shock)) {
                ex_city.population[yr] = candidate_city.population[yr];
              } else if (ex_shock && !cand_shock) {
                //Preserve attested shock trajectory against unshocked chapter overlap
              } else if (ex_city.polaris_priority === candidate_city.polaris_priority) {
                let ev = Number(ex_city.population[yr] || 0);
                let cv = Number(candidate_city.population[yr] || 0);
                let ratio = (ev > 0 && cv > 0) ? Math.max(ev, cv)/Math.min(ev, cv) : 1;
                if (candidate_city._is_intra_district === true || ratio >= 5.0)
                  ex_city.population[yr] = Math.max(ev, cv);
                else
                  ex_city.population[yr] = Math.round(Math.sqrt(ev*cv));
              } else if (candidate_city._is_intra_district !== true && Number(ex_city.population[yr] || 0) > 0 && Number(candidate_city.population[yr] || 0) >= Number(ex_city.population[yr] || 0)*5.0) {
                ex_city.population[yr] = candidate_city.population[yr];
              }
            }

            let prev_max_yr = Number.isFinite(ex_city._matched_max_yr) ? ex_city._matched_max_yr : -Infinity;
            delete ex_city._matched_max_yr;
            if (Number.isFinite(candidate_city._annexation_year)) {
              ex_city._annexation_year = candidate_city._annexation_year;
              let ex_pop_keys_a = Object.keys(ex_city.population);
              for (let ay = 0; ay < ex_pop_keys_a.length; ay++) {
                let yr_num_a = parseInt(ex_pop_keys_a[ay], 10);
                if (Number.isFinite(yr_num_a) && yr_num_a >= candidate_city._annexation_year)
                  delete ex_city.population[ex_pop_keys_a[ay]];
              }
            }
            let cand_found = Number(candidate_city["found.yr"] !== undefined ? candidate_city["found.yr"] : candidate_city.foundation_year);
            let ex_found = Number(ex_city["found.yr"] !== undefined ? ex_city["found.yr"] : ex_city.foundation_year);
            let auth_spec = (typeof uud.resolveAuthoritativeEuropeFoundationSpec === "function") ?
              uud.resolveAuthoritativeEuropeFoundationSpec(ex_city) : null;
            let auth_found = (auth_spec && Number.isFinite(auth_spec.year)) ? auth_spec.year : null;
            let auth_exact = Boolean(auth_spec && auth_spec.exact);
            if (Number.isFinite(cand_found) && (!Number.isFinite(ex_found) || (ex_is_higher_z === false && cand_found < ex_found))) {
              if (auth_found === null || (!auth_exact && cand_found >= auth_found)) {
                ex_city["found.yr"] = cand_found;
                ex_city.foundation_year = cand_found;
              }
            }
            if (Number.isFinite(auth_found) && (auth_exact || !Number.isFinite(Number(ex_city["found.yr"])) || Number(ex_city["found.yr"]) < auth_found)) {
              ex_city["found.yr"] = auth_found;
              ex_city.foundation_year = auth_found;
            }
            if (candidate_city._has_shock_anchor) ex_city._has_shock_anchor = true;
            if (Array.isArray(candidate_city._shock_years)) {
              if (!ex_city._shock_years) ex_city._shock_years = [];
              for (let y = 0; y < candidate_city._shock_years.length; y++) {
                let s_yr = candidate_city._shock_years[y];
                if (!ex_city._shock_years.includes(s_yr))
                  ex_city._shock_years.push(s_yr);
              }
            }
            if (Array.isArray(candidate_city._war_displacement_years)) {
              if (!ex_city._war_displacement_years) ex_city._war_displacement_years = [];
              for (let y = 0; y < candidate_city._war_displacement_years.length; y++) {
                let w_yr = candidate_city._war_displacement_years[y];
                if (!ex_city._war_displacement_years.includes(w_yr))
                  ex_city._war_displacement_years.push(w_yr);
              }
            }
            let eff_found = Number(ex_city["found.yr"] !== undefined ? ex_city["found.yr"] : ex_city.foundation_year);
            if (ex_city._has_shock_anchor === true && !auth_exact && Number.isFinite(eff_found)) {
              let ex_pop_yrs_min = Object.keys(ex_city.population).map(Number).filter(Number.isFinite);
              if (ex_pop_yrs_min.length > 0) {
                let min_ex_pop_yr = Math.min.apply(null, ex_pop_yrs_min);
                if (min_ex_pop_yr < eff_found) {
                  eff_found = min_ex_pop_yr;
                  ex_city["found.yr"] = min_ex_pop_yr;
                  ex_city.foundation_year = min_ex_pop_yr;
                }
              }
            }
            if (Number.isFinite(eff_found)) {
              let ex_pop_keys = Object.keys(ex_city.population);
              for (let ey = 0; ey < ex_pop_keys.length; ey++) {
                let yr_num = parseInt(ex_pop_keys[ey], 10);
                if (Number.isFinite(yr_num) && yr_num < eff_found)
                  delete ex_city.population[ex_pop_keys[ey]];
              }
            }
            if (cand_max_yr > prev_max_yr && !candidate_city._raw_lapsed)
              ex_city._raw_lapsed = false;
            else if (candidate_city._raw_lapsed && cand_max_yr >= prev_max_yr)
              ex_city._raw_lapsed = true;
            if (candidate_city.is_capital && !ex_city.is_capital) {
              ex_city.is_capital = true;
              if (candidate_city.name && candidate_city.name !== ex_city.name) {
                ex_city.other_names.push(ex_city.name);
                ex_city.name = candidate_city.name;
              }
            }
            ex_city.other_names = this.deduplicateOtherNamesCI(
              ex_city.name,
              (Array.isArray(ex_city.other_names) ? ex_city.other_names : []).concat(candidate_city.other_names || []).concat(candidate_city.name ? [candidate_city.name] : [])
            );
            for (let y = 0; y < candidate_city.original_names.length; y++)
              if (!ex_city.original_names.includes(candidate_city.original_names[y]))
                ex_city.original_names.push(candidate_city.original_names[y]);
            if (typeof uud.mergeCityCitationMetadata === "function")
              uud.mergeCityCitationMetadata(ex_city, candidate_city);
            if (typeof uud.appendCitySources === "function") {
              uud.appendCitySources(ex_city, candidate_city.sources || proj.key);
            } else {
              if (!Array.isArray(ex_city.sources)) ex_city.sources = [];
              if (proj.key && !ex_city.sources.includes(proj.key))
                ex_city.sources.push(proj.key);
            }
            if (cand_tokens && cand_tokens.length > 0) {
              for (let t = 0; t < cand_tokens.length; t++) {
                let tok = cand_tokens[t];
                let list = token_index.get(tok);
                if (!list) {
                  token_index.set(tok, [matched_key]);
                } else if (!list.includes(matched_key)) {
                  list.push(matched_key);
                }
              }
            }
          } else {
            let target_key = city_key;
            if (return_obj[target_key]) {
              for (let suffix = 2; suffix <= 9999; suffix++) {
                let cand_key = `${city_key}_${suffix}`;
                if (!return_obj[cand_key]) {
                  target_key = cand_key;
                  break;
                }
              }
            }
            candidate_city.key = target_key;
            return_obj[target_key] = candidate_city;
            loaded_counts[proj.key] = (loaded_counts[proj.key] || 0) + 1;

            let grid_key = `${base_gx},${base_gy}`;
            if (!spatial_grid.has(grid_key))
              spatial_grid.set(grid_key, []);
            spatial_grid.get(grid_key).push(target_key);
            if (cand_tokens && cand_tokens.length > 0) {
              for (let t = 0; t < cand_tokens.length; t++) {
                let tok = cand_tokens[t];
                let list = token_index.get(tok);
                if (!list) {
                  token_index.set(tok, [target_key]);
                } else {
                  list.push(target_key);
                }
              }
            }
          }
        }
      }
    }


    /**
     * Resolves active Viscount project descriptors on disk sorted strictly by inverse `z_priority` (`14 -> 1`).
     * @alias ViscountGazetteerLoader.resolveActiveProjects
     *
     * @param {string} arg0_root_dir
     * @param {Object} [arg1_options]
     *
     * @returns {Array<Object>}
     */
    static resolveActiveProjects (arg0_root_dir, arg1_options) {
      //Convert from parameters
      let root_dir = arg0_root_dir;
      let options = (arg1_options) ? arg1_options : {};

      //Declare local instance variables
      let active = [];
      let filter_set = null;
      let registry = (global.StadesterPartitionIO) ?
        global.StadesterPartitionIO.loadPrecedenceRegistry(options.precedence_config_path) : null;

      //Guard clauses
      if (!registry || !Array.isArray(registry.projects)) return [];

      //Function body
      if (options.only_project) {
        filter_set = new Set([String(options.only_project).toUpperCase()]);
      } else if (Array.isArray(options.project_keys) && options.project_keys.length > 0) {
        filter_set = new Set(options.project_keys.map(function (arg0_k) { return String(arg0_k).toUpperCase(); }));
      }

      for (let i = 0; i < registry.projects.length; i++) {
        let proj = registry.projects[i];
        if (filter_set && !filter_set.has(proj.key)) continue;

        let manifest_abs = (options.config_path && filter_set && filter_set.size === 1) ?
          path.resolve(options.config_path) :
          (proj.gazetteer_manifest ? path.resolve(root_dir, proj.gazetteer_manifest) : "");

        if (manifest_abs && fs.existsSync(manifest_abs))
          active.push(proj);
      }

      //Sort strictly descending by z_priority (14 -> 1) so higher-order regions claim borderlands first
      active.sort(function (arg0_a, arg1_b) {
        return (arg1_b.z_priority || arg1_b.order || 0) - (arg0_a.z_priority || arg0_a.order || 0);
      });

      //Return statement
      return active;
    }
  };
}

if (typeof module !== "undefined" && module.exports)
  module.exports = { ViscountGazetteerLoader: global.ViscountGazetteerLoader };
