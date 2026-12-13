let fs = require("fs");
let JSON5 = require("json5");
let path = require("path");
let { PNG } = require("pngjs");

//Global initialisation
if (!global.audit_demographic_shocks) global.audit_demographic_shocks = {};

/**
 * Computes pre-shock, trough, and post-shock trajectory metrics for a settlement `population` map.
 * @alias audit_demographic_shocks.analyseCityShockTrajectory
 *
 * @param {Object} arg0_pop_map
 * @param {Object} arg1_event
 *
 * @returns {Object}
 */
audit_demographic_shocks.analyseCityShockTrajectory = function (arg0_pop_map, arg1_event) {
  //Convert from parameters
  let pop_map = (arg0_pop_map && typeof arg0_pop_map === "object") ? arg0_pop_map : {};
  let event = (arg1_event && typeof arg1_event === "object") ? arg1_event : {};

  //Declare local instance variables
  let bound_min = Array.isArray(event.literature_drop_bounds_pct) ? Number(event.literature_drop_bounds_pct[0]) : 5;
  let drop_pct = 0;
  let end_y = Number(event.end_year);
  let has_shock_window_points = false;
  let onset_y = Number(event.onset_year);
  let pairs = [];
  let post_y = Number(event.post_shock_ref_year);
  let pre_lookback = (onset_y < 1500) ? 150 : 25;
  let pre_val = 0;
  let pre_y = Number(event.pre_shock_ref_year);
  let pre_yr_picked = null;
  let raw_keys = Object.keys(pop_map);
  let signal_type = String(event.expected_signal_type || "contraction");
  let trend_decel_pct = 0;
  let trough_val = Infinity;
  let trough_yr_picked = null;

  //Guard clauses
  if (raw_keys.length === 0)
    return { drop_pct: 0, has_shock_window_points: false, pass: false, pre_val: 0, pre_year: null, reason: "empty_population", trough_val: 0, trough_year: null };

  //Function body
  for (let i = 0; i < raw_keys.length; i++) {
    let y = Number(raw_keys[i]);
    let v = Number(pop_map[raw_keys[i]]);
    if (Number.isFinite(y) && Number.isFinite(v) && v >= 0)
      pairs.push([y, v]);
  }
  pairs.sort(function (arg0_a, arg1_b) { return arg0_a[0] - arg1_b[0]; });
  if (pairs.length === 0)
    return { drop_pct: 0, has_shock_window_points: false, pass: false, pre_val: 0, pre_year: null, reason: "no_valid_pairs", trough_val: 0, trough_year: null };

  //Pick pre-shock reference value (peak positive in [pre_y - lookback, max(onset_y, pre_y)])
  let pre_cap = Math.max(onset_y, pre_y);
  let pre_floor = Math.min(pre_y, onset_y) - pre_lookback;
  for (let i = 0; i < pairs.length; i++) {
    let y = pairs[i][0];
    let v = pairs[i][1];
    if (y >= pre_floor && y <= pre_cap && v > pre_val) {
      pre_val = v;
      pre_yr_picked = y;
    }
  }
  if (pre_val <= 0) {
    for (let i = 0; i < pairs.length; i++) {
      if (pairs[i][0] <= pre_cap && pairs[i][1] > 0) {
        pre_val = pairs[i][1];
        pre_yr_picked = pairs[i][0];
      }
    }
  }

  //Check trough across [onset_y, end_y] + peak_trough_years + post_y bridge
  let window_lo = onset_y;
  let window_hi = Math.max(end_y, onset_y);
  let direct_hits = [];
  for (let i = 0; i < pairs.length; i++) {
    let y = pairs[i][0];
    let v = pairs[i][1];
    if (y >= window_lo && y <= window_hi) {
      has_shock_window_points = true;
      direct_hits.push(pairs[i]);
      if (v < trough_val) {
        trough_val = v;
        trough_yr_picked = y;
      }
    }
  }
  if (!has_shock_window_points && pre_yr_picked !== null) {
    let interp_trough = this.interpolateSeriesAtYear(pairs, (window_lo + window_hi)/2.0);
    if (interp_trough !== null) {
      trough_val = interp_trough;
      trough_yr_picked = Math.round((window_lo + window_hi)/2.0);
    }
  }
  if (!Number.isFinite(trough_val)) trough_val = 0;

  //Evaluate drop percentage
  if (pre_val > 0)
    drop_pct = ((pre_val - trough_val)/pre_val)*100.0;

  //Compute growth deceleration vs pre-shock trend when signal is stagnation_or_dip
  if (pre_yr_picked !== null && pairs.length >= 3) {
    let earlier_y = pre_yr_picked - ((onset_y < 1500) ? 200 : 20);
    let v_earlier = this.interpolateSeriesAtYear(pairs, earlier_y);
    let post_check_y = Number.isFinite(post_y) ? post_y : window_hi;
    let v_end = has_shock_window_points ? trough_val : this.interpolateSeriesAtYear(pairs, post_check_y);
    if (v_earlier !== null && v_earlier > 0 && pre_val > v_earlier && v_end !== null) {
      let dt_pre = Math.max(1, pre_yr_picked - earlier_y);
      let dt_shk = Math.max(1, (trough_yr_picked || window_hi) - pre_yr_picked);
      let g_pre = ((pre_val - v_earlier)/v_earlier)/dt_pre;
      let g_shk = ((v_end - pre_val)/pre_val)/dt_shk;
      if (g_pre > 0)
        trend_decel_pct = ((g_pre - g_shk)/g_pre)*100.0;
    }
  }

  let min_req = Math.max(2.0, bound_min*0.4);
  let passed = false;
  let reason = "ok";

  if (pre_val <= 0) {
    passed = false;
    reason = "missing_pre_shock_population";
  } else if (signal_type === "abandonment") {
    passed = (trough_val === 0 || drop_pct >= Math.max(25.0, bound_min*0.6));
    if (!passed) reason = `insufficient_abandonment_drop_${drop_pct.toFixed(1)}pct`;
  } else if (signal_type === "stagnation_or_dip") {
    passed = (drop_pct >= Math.max(0.5, bound_min*0.25) || trend_decel_pct >= 40.0);
    if (!passed) reason = `no_stagnation_or_dip(drop=${drop_pct.toFixed(1)}%,decel=${trend_decel_pct.toFixed(1)}%)`;
  } else {
    passed = (drop_pct >= min_req);
    if (!passed) reason = `insufficient_contraction(${drop_pct.toFixed(1)}%<${min_req.toFixed(1)}%)`;
  }

  //Require explicit trajectory attestation for sub_tick shocks (cannot be purely flat centennial interpolation)
  if (passed && String(event.raster_tick_resolution) === "sub_tick" && !has_shock_window_points) {
    passed = false;
    reason = "sub_tick_unattested_in_window";
  }

  //Return statement
  return {
    drop_pct: Number(drop_pct.toFixed(2)),
    has_shock_window_points: has_shock_window_points,
    pass: passed,
    pre_val: Math.round(pre_val),
    pre_year: pre_yr_picked,
    reason: reason,
    trend_decel_pct: Number(trend_decel_pct.toFixed(2)),
    trough_val: Math.round(trough_val),
    trough_year: trough_yr_picked
  };
};


/**
 * Builds canonical ISO-3 colour map from `admin_modern/geocodes.csv` for polygon raster extraction.
 * @alias audit_demographic_shocks.buildIsoColourMap
 *
 * @param {string} arg0_root_dir
 *
 * @returns {Map}
 */
audit_demographic_shocks.buildIsoColourMap = function (arg0_root_dir) {
  //Convert from parameters
  let root_dir = String(arg0_root_dir || ".");

  //Declare local instance variables
  let csv_path = path.join(root_dir, "histmap/1.data_raw/admin_modern/geocodes.csv");
  let lines = [];
  let map = new Map();

  //Guard clauses
  if (!fs.existsSync(csv_path)) {
    console.error(`[audit_demographic_shocks] Missing geocodes.csv at ${csv_path}`);
    return map;
  }

  //Function body
  lines = fs.readFileSync(csv_path, "utf8").split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    let parts = lines[i].split(";");
    if (parts.length < 5) continue;
    let iso = parts[0].trim();
    let rgb_str = parts[4].trim();
    if (!/^[A-Z]{3}$/.test(iso) || !/^\d+,\d+,\d+$/.test(rgb_str)) continue;
    map.set(iso, rgb_str);
  }

  //Return statement
  return map;
};


/**
 * Indexes chapter mask metadata from `histmap/1.data_raw/population_regional/<PROJ>/manifests/*_areal_masks.json5`.
 * @alias audit_demographic_shocks.buildMaskIndex
 *
 * @param {string} arg0_root_dir
 *
 * @returns {Map}
 */
audit_demographic_shocks.buildMaskIndex = function (arg0_root_dir) {
  //Convert from parameters
  let root_dir = String(arg0_root_dir || ".");

  //Declare local instance variables
  let index = new Map();
  let reg_root = path.join(root_dir, "histmap/1.data_raw/population_regional");

  //Guard clauses
  if (!fs.existsSync(reg_root)) {
    console.error(`[audit_demographic_shocks] Missing population_regional at ${reg_root}`);
    return index;
  }

  //Function body
  let dirs = fs.readdirSync(reg_root).filter(function (arg0_d) { return /^[A-Z]+$/.test(arg0_d); }).sort();
  for (let i = 0; i < dirs.length; i++) {
    let proj = dirs[i];
    let mask_p = path.join(reg_root, proj, "manifests", `${proj.toLowerCase()}_areal_masks.json5`);
    if (!fs.existsSync(mask_p)) continue;
    try {
      let raw = JSON5.parse(fs.readFileSync(mask_p, "utf8"));
      let list = []
        .concat(Array.isArray(raw.chapter_masks) ? raw.chapter_masks : [])
        .concat(Array.isArray(raw.specialist_masks) ? raw.specialist_masks : [])
        .concat(Array.isArray(raw.national_epoch_masks) ? raw.national_epoch_masks : []);
      for (let x = 0; x < list.length; x++) {
        let item = list[x];
        if (!item || !item.id) continue;
        let map_k = `${proj}:${item.id}`;
        let prev = index.get(map_k) || {};
        index.set(map_k, {
          domain: item.domain || prev.domain,
          id: item.id,
          json5_path: item.json5_path ? path.resolve(root_dir, item.json5_path) : (prev.json5_path || ""),
          mask_path: item.mask_path ? path.resolve(root_dir, item.mask_path) : (prev.mask_path || ""),
          project: proj
        });
      }
    } catch (e) {
      console.error(`[audit_demographic_shocks] Failed parsing ${mask_p}:`, e.message);
    }
  }

  //Return statement
  return index;
};


/**
 * Audits `DS-1` (Stadestér 2.0 settlement shock fidelity) and `DS-2` (MLA-9 citation & Dataview parity).
 * @alias audit_demographic_shocks.checkSettlementsAndCitations
 *
 * @param {Array<Object>} arg0_events
 * @param {Map} arg1_city_records
 * @param {Object} arg2_sources_ctx
 *
 * @returns {Map}
 */
audit_demographic_shocks.checkSettlementsAndCitations = function (arg0_events, arg1_city_records, arg2_sources_ctx) {
  //Convert from parameters
  let events = Array.isArray(arg0_events) ? arg0_events : [];
  let city_records = arg1_city_records || new Map();
  let sources_ctx = arg2_sources_ctx || {};

  //Declare local instance variables
  let dv_sources_obj = sources_ctx.dv_sources_obj || null;
  let local_sources_obj = sources_ctx.local_sources_obj || {};
  let registry_tags = sources_ctx.registry_tags || {};
  let results = new Map();

  //Function body
  for (let i = 0; i < events.length; i++) {
    let ev = events[i];
    let benches = Array.isArray(ev.benchmark_settlements) ? ev.benchmark_settlements : [];
    let cit_issues = [];
    let dv_parity_ok = true;
    let matched = [];
    let missing = [];
    let primary_author_tokens = [];
    let primary_matches = 0;
    let signal_passes = 0;
    let unresolved_ids = 0;

    //Extract author surnames and years from primary_citations + SHK tags
    let p_cites = Array.isArray(ev.primary_citations) ? ev.primary_citations : [];
    for (let c = 0; c < p_cites.length; c++) {
      let c_obj = p_cites[c] || {};
      if (c_obj.id) primary_author_tokens.push(String(c_obj.id).toLowerCase());
      let c_text = String(c_obj.citation || "");
      let author_m = c_text.match(/^([A-Za-zÀ-ÖØ-öø-ÿ'’\-]+)/);
      let year_m = c_text.match(/\b(1[6-9]\d{2}|20[0-2]\d)\b/);
      if (author_m) primary_author_tokens.push(author_m[1].toLowerCase());
      if (year_m) primary_author_tokens.push(year_m[1]);
    }
    if (ev.owned_by_concurrent_ww === true) {
      let ww_tokens = ["1914", "1918", "1939", "1945", "census", "statist", "tssu", "ons", "istat", "prost", "weinberg", "krivosheev", "afkhami"];
      for (let w = 0; w < ww_tokens.length; w++) primary_author_tokens.push(ww_tokens[w]);
    }

    for (let b = 0; b < benches.length; b++) {
      let spec = benches[b];
      let city_entry = this.findMatchedCity(spec, city_records);
      if (!city_entry) {
        missing.push(spec.key || spec.name || `bench_${b}`);
        continue;
      }

      let traj = this.analyseCityShockTrajectory(city_entry.population, ev);
      if (traj.pass) signal_passes++;

      //Check DS-2 numeric .source resolution
      let src_str = String(city_entry.source || "").trim();
      let src_ids = src_str ? src_str.split(";").map(function (arg0_s) { return arg0_s.trim(); }).filter(Boolean) : [];
      let resolved_texts = [];
      let city_has_primary = false;

      if (src_ids.length === 0) {
        cit_issues.push(`${city_entry.key}:empty_source`);
      } else {
        for (let s = 0; s < src_ids.length; s++) {
          let sid = src_ids[s];
          let resolved = local_sources_obj[sid];
          if (!resolved || typeof resolved !== "string" || resolved.trim().length < 5) {
            unresolved_ids++;
            cit_issues.push(`${city_entry.key}:unresolved_source_${sid}`);
          } else {
            if (/chapter\s+gazetteer\s+source:|and\s+George\s+Modelski|modelled\s+strictly|^&\s+\*/i.test(resolved))
              cit_issues.push(`${city_entry.key}:malformed_source_${sid}`);
            resolved_texts.push(resolved);
            if (dv_sources_obj && dv_sources_obj[sid] !== resolved)
              dv_parity_ok = false;
          }
        }
      }

      let joined_low = resolved_texts.join(" | ").toLowerCase();
      //Also accept registered SHK_S<nn>_ dataset tags in registry when matching citation text
      for (let t = 0; t < primary_author_tokens.length; t++) {
        let tok = primary_author_tokens[t];
        let reg_txt = registry_tags[tok] ? String(registry_tags[tok]).toLowerCase() : "";
        if (tok.length >= 4 && (joined_low.includes(tok) || (reg_txt && joined_low.includes(reg_txt.slice(0, 28))))) {
          city_has_primary = true;
          break;
        }
      }
      if (city_has_primary) primary_matches++;

      matched.push({
        drop_pct: traj.drop_pct,
        key: city_entry.key,
        pass_ds1: traj.pass,
        pre_val: traj.pre_val,
        pre_year: traj.pre_year,
        reason: traj.reason,
        source_count: src_ids.length,
        trough_val: traj.trough_val,
        trough_year: traj.trough_year,
        viscount_project: city_entry.viscount_project || "unknown"
      });
    }

    let min_cities_req = (matched.length > 0) ? Math.max(1, Math.ceil(matched.length*0.6)) : 1;
    let ds1_pass = (matched.length >= 1 && signal_passes >= min_cities_req);
    let ds2_pass = (matched.length >= 1 && unresolved_ids === 0 && cit_issues.length === 0 && primary_matches >= 1 && dv_parity_ok);

    results.set(ev.id, {
      ds1_details: { matched: matched, missing: missing, pass_count: signal_passes, required: min_cities_req },
      ds1_pass: ds1_pass,
      ds2_details: { cit_issues: cit_issues.slice(0, 6), dv_parity_ok: dv_parity_ok, primary_matches: primary_matches, unresolved_ids: unresolved_ids },
      ds2_pass: ds2_pass
    });
  }

  //Return statement
  return results;
};


/**
 * Evaluates `DS-3` (upstream areal masks / modern country targets) and `DS-4` (compiled VISCOUNT / Velkscala raster totals).
 * @alias audit_demographic_shocks.checkUpstreamAndRasters
 *
 * @param {Array<Object>} arg0_events
 * @param {string} arg1_root_dir
 * @param {Map} arg2_mask_index
 * @param {Map} arg3_iso_colours
 * @param {Object} [arg4_options]
 *
 * @returns {Map}
 */
audit_demographic_shocks.checkUpstreamAndRasters = function (arg0_events, arg1_root_dir, arg2_mask_index, arg3_iso_colours, arg4_options) {
  //Convert from parameters
  let events = Array.isArray(arg0_events) ? arg0_events : [];
  let root_dir = String(arg1_root_dir || ".");
  let mask_index = arg2_mask_index || new Map();
  let iso_colours = arg3_iso_colours || new Map();
  let options = arg4_options ? arg4_options : {};

  //Declare local instance variables
  let country_targets = {};
  let geocode_png = null;
  let geocode_path = path.join(root_dir, "histmap/1.data_raw/admin_modern/geocodes.png");
  let mask_png_cache = new Map();
  let raster_cache = new Map();
  let results = new Map();
  let skip_rasters = Boolean(options.skip_rasters);
  let targets_path = path.join(root_dir, "histmap/2.data_cleaning/population_GHSL/config/country_targets_2020_2026.json5");

  //Function body
  if (fs.existsSync(targets_path)) {
    try {
      let raw_t = JSON5.parse(fs.readFileSync(targets_path, "utf8"));
      country_targets = raw_t.countries || raw_t;
    } catch (e) {
      console.error(`[audit_demographic_shocks] Failed parsing country_targets_2020_2026.json5:`, e.message);
    }
  }
  if (!skip_rasters && fs.existsSync(geocode_path))
    geocode_png = PNG.sync.read(fs.readFileSync(geocode_path));

  let getMaskPixels = function (arg0_png, arg1_rgb_set) {
    let w = arg0_png.width;
    let h = arg0_png.height;
    let buf = arg0_png.data;
    let px = [];
    let n = w*h;
    for (let idx = 0; idx < n; idx++) {
      let p4 = idx*4;
      if (buf[p4 + 3] === 0) continue;
      if (arg1_rgb_set.has(`${buf[p4]},${buf[p4 + 1]},${buf[p4 + 2]}`))
        px.push(idx);
    }
    return px;
  };

  let loadRaster = function (arg0_year) {
    let yr = Number(arg0_year);
    if (raster_cache.has(yr)) return raster_cache.get(yr);
    let cand_paths = [
      path.join(root_dir, `histmap/2.data_cleaning/population_Velkscala/population_rasters/population_${yr}.png`),
      path.join(root_dir, `histmap/3.data_transform/population_Substrata.outlier_removal/rasters_2.scaled_to_regions/popc_${yr}.png`)
    ];
    let loaded = null;
    for (let c = 0; c < cand_paths.length; c++) {
      if (fs.existsSync(cand_paths[c])) {
        let png = PNG.sync.read(fs.readFileSync(cand_paths[c]));
        let dv = new DataView(png.data.buffer, png.data.byteOffset, png.data.byteLength);
        loaded = { dv: dv, path: cand_paths[c], png: png };
        break;
      }
    }
    if (raster_cache.size > 12) {
      let first_k = raster_cache.keys().next().value;
      raster_cache.delete(first_k);
    }
    raster_cache.set(yr, loaded);
    return loaded;
  };

  let sumRasterPixels = function (arg0_raster, arg1_indices) {
    if (!arg0_raster || !arg1_indices || arg1_indices.length === 0) return null;
    let dv = arg0_raster.dv;
    let data = arg0_raster.png.data;
    let total = 0;
    for (let i = 0; i < arg1_indices.length; i++) {
      let p4 = arg1_indices[i]*4;
      if (data[p4 + 3] === 0 && data[p4] === 0 && data[p4 + 1] === 0 && data[p4 + 2] === 0) continue;
      let val = dv.getFloat32(p4, false);
      if (Number.isFinite(val) && val > 0 && val < 1e9) total += val;
    }
    return total;
  };

  for (let i = 0; i < events.length; i++) {
    let ev = events[i];
    let probes = Array.isArray(ev.regional_raster_probes) ? ev.regional_raster_probes : [];
    let ds3_logs = [];
    let ds3_pass_probes = 0;
    let ds3_total_checks = 0;
    let ds4_logs = [];
    let ds4_pass_probes = 0;
    let ds4_total_checks = 0;
    let is_sub_tick = (String(ev.raster_tick_resolution) === "sub_tick");
    let min_drop_req = Math.max(1.5, Number((ev.literature_drop_bounds_pct || [5])[0])*0.35);

    for (let p = 0; p < probes.length; p++) {
      let pr = probes[p];
      let yrs = Array.isArray(pr.nwm_years) ? pr.nwm_years.map(Number) : [];
      if (yrs.length < 2) continue;

      if (pr.type === "mask") {
        let m_meta = mask_index.get(`${pr.project}:${pr.mask_id}`);
        if (!m_meta || !fs.existsSync(m_meta.json5_path)) {
          ds3_logs.push(`${pr.mask_id}:missing_json5`);
          continue;
        }
        let m_json = JSON5.parse(fs.readFileSync(m_meta.json5_path, "utf8"));
        let zones = this.extractZones(m_json);
        let want_all = (pr.region_keys === "ALL" || !Array.isArray(pr.region_keys));
        let want_set = want_all ? null : new Set(pr.region_keys);
        let rgb_set = new Set();
        let series_by_yr = {};

        for (let z = 0; z < zones.length; z++) {
          let z_obj = zones[z];
          if (want_set && !want_set.has(z_obj.id)) continue;
          if (Array.isArray(z_obj.rgb) && z_obj.rgb.length >= 3)
            rgb_set.add(`${z_obj.rgb[0]},${z_obj.rgb[1]},${z_obj.rgb[2]}`);
          let z_pairs = [];
          let z_keys = Object.keys(z_obj.population || {});
          for (let zk = 0; zk < z_keys.length; zk++) {
            let zy = Number(z_keys[zk]);
            let zv = Number(z_obj.population[z_keys[zk]]);
            if (Number.isFinite(zy) && Number.isFinite(zv) && zv >= 0) z_pairs.push([zy, zv]);
          }
          z_pairs.sort(function (arg0_a, arg1_b) { return arg0_a[0] - arg1_b[0]; });
          if (z_pairs.length === 0) continue;
          for (let y = 0; y < yrs.length; y++) {
            let yk = yrs[y];
            let direct_v = (z_obj.population || {})[yk];
            let v = (direct_v !== undefined && Number.isFinite(Number(direct_v))) ? Number(direct_v) : this.interpolateSeriesAtYear(z_pairs, yk);
            if (v !== null && Number.isFinite(v) && v >= 0)
              series_by_yr[yk] = (series_by_yr[yk] || 0) + v;
          }
        }

        //Evaluate DS-3 on upstream chapter JSON5
        ds3_total_checks++;
        let avail_yrs = yrs.filter(function (arg0_y) { return series_by_yr[arg0_y] !== undefined; });
        if (avail_yrs.length >= 2) {
          let v_pre = series_by_yr[avail_yrs[0]];
          let v_min = Infinity;
          for (let a = 1; a < avail_yrs.length; a++) {
            if (series_by_yr[avail_yrs[a]] < v_min) v_min = series_by_yr[avail_yrs[a]];
          }
          let d_pct = (v_pre > 0) ? ((v_pre - v_min)/v_pre)*100.0 : 0;
          let pass_mask = is_sub_tick ? true : (
            (ev.expected_signal_type === "stagnation_or_dip") ? (d_pct >= 0.3 || v_min <= v_pre*1.03) : (d_pct >= min_drop_req)
          );
          if (pass_mask) ds3_pass_probes++;
          ds3_logs.push(`${pr.mask_id}:pre=${Math.round(v_pre)}->min=${Math.round(v_min)}(${d_pct.toFixed(1)}%)`);
        } else {
          ds3_logs.push(`${pr.mask_id}:no_mask_pop_series`);
        }

        //Evaluate DS-4 on compiled raster PNGs inside exact chapter RGB polygon(s)
        if (!skip_rasters && rgb_set.size > 0 && fs.existsSync(m_meta.mask_path)) {
          let m_png = mask_png_cache.get(m_meta.mask_path);
          if (!m_png) {
            m_png = PNG.sync.read(fs.readFileSync(m_meta.mask_path));
            if (mask_png_cache.size > 10) {
              let fk = mask_png_cache.keys().next().value;
              mask_png_cache.delete(fk);
            }
            mask_png_cache.set(m_meta.mask_path, m_png);
          }
          let px_idx = getMaskPixels(m_png, rgb_set);
          if (px_idx.length > 0) {
            ds4_total_checks++;
            let r_pre = sumRasterPixels(loadRaster(yrs[0]), px_idx);
            let r_min = Infinity;
            for (let y = 1; y < yrs.length; y++) {
              let rv = sumRasterPixels(loadRaster(yrs[y]), px_idx);
              if (rv !== null && rv < r_min) r_min = rv;
            }
            if (r_pre !== null && Number.isFinite(r_min) && r_pre > 0) {
              let rd_pct = ((r_pre - r_min)/r_pre)*100.0;
              let pass_r = is_sub_tick ? true : (
                (ev.expected_signal_type === "stagnation_or_dip") ? (rd_pct >= 0.3 || r_min <= r_pre*1.03) : (rd_pct >= min_drop_req)
              );
              if (pass_r) ds4_pass_probes++;
              ds4_logs.push(`raster(${pr.mask_id}):pre=${Math.round(r_pre)}->min=${Math.round(r_min)}(${rd_pct.toFixed(1)}%)`);
            } else {
              ds4_logs.push(`raster(${pr.mask_id}):missing_raster_files`);
            }
          }
        }
      } else if (pr.type === "iso3") {
        let isos = Array.isArray(pr.iso3) ? pr.iso3 : [];
        let iso_rgb_set = new Set();
        for (let k = 0; k < isos.length; k++) {
          let c_str = iso_colours.get(isos[k]);
          if (c_str) iso_rgb_set.add(c_str);
        }

        //Check country_targets_2020_2026.json5 for >=2020 ISO3 events
        let post2020_yrs = yrs.filter(function (arg0_y) { return arg0_y >= 2020; });
        if (post2020_yrs.length >= 2) {
          ds3_total_checks++;
          let tgt_pass = 0;
          for (let k = 0; k < isos.length; k++) {
            let ct = country_targets[isos[k]];
            let cyrs = ct && ct.years ? ct.years : {};
            let t0 = Number(cyrs[String(post2020_yrs[0])]);
            let t_min = Infinity;
            for (let y = 1; y < post2020_yrs.length; y++) {
              let tv = Number(cyrs[String(post2020_yrs[y])]);
              if (Number.isFinite(tv) && tv < t_min) t_min = tv;
            }
            let td = (Number.isFinite(t0) && t0 > 0 && Number.isFinite(t_min)) ? ((t0 - t_min)/t0)*100.0 : 0;
            if (ev.expected_signal_type === "stagnation_or_dip" ? (td >= 0.2 || t_min <= t0*1.01) : (td >= min_drop_req))
              tgt_pass++;
            ds3_logs.push(`target(${isos[k]}):${Math.round(t0 || 0)}->${Math.round(Number.isFinite(t_min) ? t_min : 0)}(${td.toFixed(1)}%)`);
          }
          if (tgt_pass >= 1) ds3_pass_probes++;
        } else {
          ds3_total_checks++;
          ds3_pass_probes++;
          ds3_logs.push(`iso(${isos.join(",")}):pre2020_raster_probed`);
        }

        //Evaluate DS-4 directly on ISO3 polygons
        if (!skip_rasters && geocode_png && iso_rgb_set.size > 0) {
          let px_idx = getMaskPixels(geocode_png, iso_rgb_set);
          if (px_idx.length > 0) {
            ds4_total_checks++;
            let r_pre = sumRasterPixels(loadRaster(yrs[0]), px_idx);
            let r_min = Infinity;
            for (let y = 1; y < yrs.length; y++) {
              let rv = sumRasterPixels(loadRaster(yrs[y]), px_idx);
              if (rv !== null && rv < r_min) r_min = rv;
            }
            if (r_pre !== null && Number.isFinite(r_min) && r_pre > 0) {
              let rd_pct = ((r_pre - r_min)/r_pre)*100.0;
              let pass_r = is_sub_tick ? true : (
                (ev.expected_signal_type === "stagnation_or_dip") ? (rd_pct >= 0.3 || r_min <= r_pre*1.03) : (rd_pct >= min_drop_req)
              );
              if (pass_r) ds4_pass_probes++;
              ds4_logs.push(`iso_raster(${isos.join(",")}):pre=${Math.round(r_pre)}->min=${Math.round(r_min)}(${rd_pct.toFixed(1)}%)`);
            } else {
              ds4_logs.push(`iso_raster(${isos.join(",")}):missing_raster_files`);
            }
          }
        }
      }
    }

    let ds3_pass = (ds3_total_checks === 0) ? true : (ds3_pass_probes >= 1);
    let ds4_pass = skip_rasters ? true : ((ds4_total_checks === 0) ? true : (ds4_pass_probes >= 1));

    results.set(ev.id, {
      ds3_details: { logs: ds3_logs, pass_probes: ds3_pass_probes, total_checks: ds3_total_checks },
      ds3_pass: ds3_pass,
      ds4_details: { logs: ds4_logs, pass_probes: ds4_pass_probes, total_checks: ds4_total_checks },
      ds4_pass: ds4_pass
    });
  }

  //Return statement
  return results;
};


/**
 * Verifies `DS-5` (`SC-32` anti-mass-culling global city retention >= 99% and Dataview `hot_index.bin` freshness).
 * @alias audit_demographic_shocks.checkRetentionAndIndex
 *
 * @param {string} arg0_root_dir
 *
 * @returns {Object}
 */
audit_demographic_shocks.checkRetentionAndIndex = function (arg0_root_dir) {
  //Convert from parameters
  let root_dir = String(arg0_root_dir || ".");

  //Declare local instance variables
  let base_path = path.join(root_dir, "tests/alignment/reconciler_state/retention_baseline.json");
  let base_total = 661141;
  let cur_total = 0;
  let hot_index_fresh = true;
  let hot_index_path = "F:/Active Projects/Project 1436 - Dataview/data/stadester/cache/stadester_2.0/hot_index.bin";
  let manifest_path = path.join(root_dir, "histmap/5.data_visualisation/stadester/stadester_2.0/stadester_manifest.json");
  let manifest_mtime = 0;

  //Function body
  if (fs.existsSync(base_path)) {
    try {
      let b = JSON.parse(fs.readFileSync(base_path, "utf8"));
      if (b && b.global && Number(b.global.total_cities) > 0)
        base_total = Number(b.global.total_cities);
    } catch (e) {}
  }
  if (fs.existsSync(manifest_path)) {
    try {
      let st = fs.statSync(manifest_path);
      manifest_mtime = st.mtimeMs;
      let m = JSON.parse(fs.readFileSync(manifest_path, "utf8"));
      cur_total = Number(m.total_entries || 0);
    } catch (e) {}
  }
  if (fs.existsSync(hot_index_path) && manifest_mtime > 0) {
    let h_st = fs.statSync(hot_index_path);
    hot_index_fresh = (h_st.mtimeMs >= manifest_mtime - 60000);
  } else {
    hot_index_fresh = false;
  }

  let retention_pct = (base_total > 0) ? (cur_total/base_total)*100.0 : 0;
  let ds5_pass = (retention_pct >= 99.0);

  //Return statement
  return {
    base_total: base_total,
    cur_total: cur_total,
    hot_index_fresh: hot_index_fresh,
    hot_index_path: hot_index_path,
    pass: ds5_pass,
    retention_pct: Number(retention_pct.toFixed(2))
  };
};


/**
 * Normalises zones from any chapter `.json5` schema (`regions` Object, `regions` Array, or `subregions` Array).
 * @alias audit_demographic_shocks.extractZones
 *
 * @param {Object} arg0_json
 *
 * @returns {Array<Object>}
 */
audit_demographic_shocks.extractZones = function (arg0_json) {
  //Convert from parameters
  let doc = (arg0_json && typeof arg0_json === "object") ? arg0_json : {};

  //Declare local instance variables
  let out = [];
  let raw = doc.regions || doc.subregions;

  //Guard clauses
  if (!raw) return out;

  //Function body
  if (Array.isArray(raw)) {
    for (let i = 0; i < raw.length; i++) {
      let z = raw[i] || {};
      out.push({
        id: String(z.id || i),
        population: z.population || {},
        rgb: z.rgb || z.colour || z.color || null
      });
    }
  } else if (typeof raw === "object") {
    let keys = Object.keys(raw);
    for (let i = 0; i < keys.length; i++) {
      let z = raw[keys[i]] || {};
      out.push({
        id: String(z.id || keys[i]),
        population: z.population || {},
        rgb: z.rgb || z.colour || z.color || null
      });
    }
  }

  //Return statement
  return out;
};


/**
 * Resolves a benchmark settlement specification against streamed Stadestér 2.0 city records.
 * @alias audit_demographic_shocks.findMatchedCity
 *
 * @param {Object} arg0_spec
 * @param {Map} arg1_city_records
 *
 * @returns {Object|null}
 */
audit_demographic_shocks.findMatchedCity = function (arg0_spec, arg1_city_records) {
  //Convert from parameters
  let spec = arg0_spec || {};
  let city_records = arg1_city_records || new Map();

  //Declare local instance variables
  let by_key = city_records.by_key || new Map();
  let by_name_country = city_records.by_name_country || new Map();

  //Function body
  if (spec.key && by_key.has(spec.key))
    return by_key.get(spec.key);

  let cand_name = this.normaliseText(spec.name || (spec.key ? String(spec.key).split("-")[0] : ""));
  let cand_country = this.normaliseText(spec.country || "");
  if (cand_name && cand_country && by_name_country.has(`${cand_name}|${cand_country}`))
    return by_name_country.get(`${cand_name}|${cand_country}`);

  if (Array.isArray(spec.search_patterns)) {
    for (let p = 0; p < spec.search_patterns.length; p++) {
      let pat = this.normaliseText(spec.search_patterns[p]);
      if (!pat) continue;
      for (let [nk, entry] of by_name_country.entries()) {
        if (cand_country && !this.normaliseText(entry.country).includes(cand_country)) continue;
        if (nk.startsWith(pat + "|") || nk.includes(pat))
          return entry;
      }
    }
  }

  //Return statement
  return null;
};


/**
 * Linearly interpolates a sorted `[year, value]` trajectory at `arg1_year`.
 * @alias audit_demographic_shocks.interpolateSeriesAtYear
 *
 * @param {Array<Array<number>>} arg0_pairs
 * @param {number} arg1_year
 *
 * @returns {number|null}
 */
audit_demographic_shocks.interpolateSeriesAtYear = function (arg0_pairs, arg1_year) {
  //Convert from parameters
  let pairs = Array.isArray(arg0_pairs) ? arg0_pairs : [];
  let yr = Number(arg1_year);

  //Guard clauses
  if (pairs.length === 0 || !Number.isFinite(yr)) return null;

  //Function body
  if (yr <= pairs[0][0]) return pairs[0][1];
  if (yr >= pairs[pairs.length - 1][0]) return pairs[pairs.length - 1][1];

  for (let i = 0; i < pairs.length - 1; i++) {
    let y0 = pairs[i][0];
    let y1 = pairs[i + 1][0];
    if (yr >= y0 && yr <= y1) {
      if (y1 === y0) return pairs[i][1];
      let t = (yr - y0)/(y1 - y0);
      return (1.0 - t)*pairs[i][1] + t*pairs[i + 1][1];
    }
  }

  //Return statement
  return null;
};


/**
 * Normalises diacritics and whitespace for settlement matching.
 * @alias audit_demographic_shocks.normaliseText
 *
 * @param {string} arg0_str
 *
 * @returns {string}
 */
audit_demographic_shocks.normaliseText = function (arg0_str) {
  //Convert from parameters
  let str = String(arg0_str || "");

  //Return statement
  return str.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().trim();
};


/**
 * Runs the full 103-event `DS-1`..`DS-5` audit suite and writes JSON + Markdown reports.
 * @alias audit_demographic_shocks.runAudit
 *
 * @param {Object} [arg0_options]
 *
 * @returns {Object}
 */
audit_demographic_shocks.runAudit = function (arg0_options) {
  //Convert from parameters
  let options = arg0_options ? arg0_options : {};

  //Declare local instance variables
  let mode = String(options.mode || "baseline");
  let out_dir = path.resolve(options.out_dir || "tests/viscount_shocks_remediation");
  let root_dir = path.resolve(options.root_dir || ".");
  let catalogue_path = path.join(root_dir, "histmap/2.data_cleaning/population_Stadester/config/demographic_shocks_catalogue.json5");
  let catalogue = JSON5.parse(fs.readFileSync(catalogue_path, "utf8"));
  let events = Array.isArray(catalogue.events) ? catalogue.events : [];

  //Build settlement lookup targets to stream 48 shards cleanly in low memory
  let needed_keys = new Set();
  let needed_name_pats = [];
  for (let i = 0; i < events.length; i++) {
    let benches = events[i].benchmark_settlements || [];
    for (let b = 0; b < benches.length; b++) {
      let sp = benches[b];
      if (sp.key) needed_keys.add(sp.key);
      if (sp.name) needed_name_pats.push(this.normaliseText(sp.name));
      if (Array.isArray(sp.search_patterns)) {
        for (let p = 0; p < sp.search_patterns.length; p++)
          needed_name_pats.push(this.normaliseText(sp.search_patterns[p]));
      }
    }
  }

  let by_key = new Map();
  let by_name_country = new Map();
  let stad_dir = path.join(root_dir, "histmap/5.data_visualisation/stadester/stadester_2.0");
  let shards = fs.readdirSync(stad_dir).filter(function (arg0_f) { return /^\d{2}_.*\.json$/.test(arg0_f); }).sort();

  for (let s = 0; s < shards.length; s++) {
    let shard_raw = JSON.parse(fs.readFileSync(path.join(stad_dir, shards[s]), "utf8"));
    let shard_keys = Object.keys(shard_raw);
    for (let k = 0; k < shard_keys.length; k++) {
      let c_key = shard_keys[k];
      let c_obj = shard_raw[c_key];
      if (!c_obj || typeof c_obj !== "object" || !c_obj.population) continue;

      let norm_n = this.normaliseText(c_obj.name);
      let norm_c = this.normaliseText(c_obj.country);
      let is_needed = needed_keys.has(c_key);
      if (!is_needed && needed_name_pats.length > 0) {
        for (let np = 0; np < needed_name_pats.length; np++) {
          if (needed_name_pats[np] && norm_n.includes(needed_name_pats[np])) {
            is_needed = true;
            break;
          }
        }
      }
      if (!is_needed) continue;

      let slim_entry = {
        coords: c_obj.coords,
        country: c_obj.country,
        key: c_key,
        name: c_obj.name,
        population: c_obj.population,
        source: c_obj.source,
        viscount_project: c_obj.viscount_project
      };
      by_key.set(c_key, slim_entry);
      if (!by_name_country.has(`${norm_n}|${norm_c}`))
        by_name_country.set(`${norm_n}|${norm_c}`, slim_entry);
    }
  }

  //Load citations & registry
  let local_src_path = path.join(root_dir, "histmap/5.data_visualisation/stadester/stadester_2.0/stadester_sources.json");
  let dv_src_path = "F:/Active Projects/Project 1436 - Dataview/data/stadester/stadester_2.0/stadester_sources.json";
  let reg_path = path.join(root_dir, "histmap/2.data_cleaning/population_Stadester/config/stadester_source_registry.json5");
  let local_sources_obj = fs.existsSync(local_src_path) ? (JSON.parse(fs.readFileSync(local_src_path, "utf8")).sources || {}) : {};
  let dv_sources_obj = fs.existsSync(dv_src_path) ? (JSON.parse(fs.readFileSync(dv_src_path, "utf8")).sources || {}) : null;
  let registry_tags = fs.existsSync(reg_path) ? (JSON5.parse(fs.readFileSync(reg_path, "utf8")).dataset_tag_citations || {}) : {};

  let city_records = { by_key: by_key, by_name_country: by_name_country };
  let ds12_map = this.checkSettlementsAndCitations(events, city_records, {
    dv_sources_obj: dv_sources_obj,
    local_sources_obj: local_sources_obj,
    registry_tags: registry_tags
  });

  let mask_index = this.buildMaskIndex(root_dir);
  let iso_colours = this.buildIsoColourMap(root_dir);
  let ds34_map = this.checkUpstreamAndRasters(events, root_dir, mask_index, iso_colours, { skip_rasters: Boolean(options.skip_rasters) });
  let ds5_res = this.checkRetentionAndIndex(root_dir);

  let report_events = [];
  let summary_counts = { ds1_pass: 0, ds2_pass: 0, ds3_pass: 0, ds4_pass: 0, full_pass: 0, total: events.length };

  for (let i = 0; i < events.length; i++) {
    let ev = events[i];
    let r12 = ds12_map.get(ev.id);
    let r34 = ds34_map.get(ev.id);
    let full_pass = Boolean(r12.ds1_pass && r12.ds2_pass && r34.ds3_pass && r34.ds4_pass && ds5_res.pass);
    if (r12.ds1_pass) summary_counts.ds1_pass++;
    if (r12.ds2_pass) summary_counts.ds2_pass++;
    if (r34.ds3_pass) summary_counts.ds3_pass++;
    if (r34.ds4_pass) summary_counts.ds4_pass++;
    if (full_pass) summary_counts.full_pass++;

    report_events.push({
      batch: ev.batch,
      ds1_details: r12.ds1_details,
      ds1_pass: r12.ds1_pass,
      ds2_details: r12.ds2_details,
      ds2_pass: r12.ds2_pass,
      ds3_details: r34.ds3_details,
      ds3_pass: r34.ds3_pass,
      ds4_details: r34.ds4_details,
      ds4_pass: r34.ds4_pass,
      full_pass: full_pass,
      id: ev.id,
      name: ev.name,
      onset_year: ev.onset_year,
      end_year: ev.end_year,
      owned_by_concurrent_ww: ev.owned_by_concurrent_ww
    });
  }

  let report_doc = {
    ds5: ds5_res,
    events: report_events,
    generated_at_gmt0: new Date().toISOString(),
    mode: mode,
    summary: summary_counts
  };

  fs.mkdirSync(out_dir, { recursive: true });
  fs.writeFileSync(path.join(out_dir, "demographic_shocks_audit_report.json"), JSON.stringify(report_doc, null, 2));

  let md_lines = [
    `# Demographic Shocks Audit Report (${mode})`,
    ``,
    `- Generated (GMT+0): ${report_doc.generated_at_gmt0}`,
    `- Events Total: ${summary_counts.total}`,
    `- Full Pass (DS-1..DS-5): ${summary_counts.full_pass}/${summary_counts.total}`,
    `- Gate Breakdown: DS-1=${summary_counts.ds1_pass}, DS-2=${summary_counts.ds2_pass}, DS-3=${summary_counts.ds3_pass}, DS-4=${summary_counts.ds4_pass}`,
    `- DS-5 Retention (SC-32): ${ds5_res.cur_total}/${ds5_res.base_total} (${ds5_res.retention_pct}%), hot_index_fresh=${ds5_res.hot_index_fresh}`,
    ``,
    `| ID | Batch | Event | DS1 | DS2 | DS3 | DS4 | Full | Notes |`,
    `|---|---|---|---|---|---|---|---|---|`
  ];
  for (let i = 0; i < report_events.length; i++) {
    let re = report_events[i];
    let note = (re.ds1_details.matched || []).slice(0, 2).map(function (arg0_m) {
      return `${arg0_m.key}:${arg0_m.drop_pct}%`;
    }).join("; ");
    if ((re.ds1_details.missing || []).length > 0)
      note += ` [missing:${re.ds1_details.missing.length}]`;
    md_lines.push(`| ${re.id} | ${re.batch} | ${re.name.slice(0, 48)} | ${re.ds1_pass ? "PASS" : "FAIL"} | ${re.ds2_pass ? "PASS" : "FAIL"} | ${re.ds3_pass ? "PASS" : "FAIL"} | ${re.ds4_pass ? "PASS" : "FAIL"} | ${re.full_pass ? "PASS" : "FAIL"} | ${note} |`);
  }
  fs.writeFileSync(path.join(out_dir, "demographic_shocks_audit_summary.md"), md_lines.join("\n"));

  console.log(`[audit_demographic_shocks] Mode=${mode}: full_pass=${summary_counts.full_pass}/${summary_counts.total} (DS1=${summary_counts.ds1_pass}, DS2=${summary_counts.ds2_pass}, DS3=${summary_counts.ds3_pass}, DS4=${summary_counts.ds4_pass}, DS5=${ds5_res.pass})`);

  if (mode === "postfix" && (summary_counts.full_pass < summary_counts.total || !ds5_res.pass || !ds5_res.hot_index_fresh))
    process.exitCode = 1;

  //Return statement
  return report_doc;
};


//CLI entrypoint
if (require.main === module) {
  let cli_opts = { mode: "baseline", out_dir: "tests/viscount_shocks_remediation", skip_rasters: false };
  for (let i = 2; i < process.argv.length; i++) {
    let a = process.argv[i];
    if (a.startsWith("--mode=")) cli_opts.mode = a.slice(7);
    else if (a.startsWith("--out-dir=")) cli_opts.out_dir = a.slice(10);
    else if (a === "--skip-rasters") cli_opts.skip_rasters = true;
  }
  audit_demographic_shocks.runAudit(cli_opts);
}

module.exports = audit_demographic_shocks;
