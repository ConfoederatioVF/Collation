let fs = require('fs');
let path = require('path');

let { loadRsnaConfigs } = require('./rsna_config');

/**
 * Audit generated rSNA slices, catalogue metadata, and state-link outputs for OCR/scale anomalies.
 * @returns {object} Structured audit summary containing metrics, warnings, and failures.
 */
function runStageF () {
  //Declare local instance variables.
  let cfg = loadRsnaConfigs();
  let catalog_path = path.join(cfg.tables_dir, 'catalog.json');
  let registry_path = path.join(cfg.admin_dir, 'registry.json');
  let report_path = path.join(cfg.qa_dir, 'indicator_audit_report.json');
  let catalog_obj = JSON.parse(fs.readFileSync(catalog_path, 'utf8'));
  let registry_obj = JSON.parse(fs.readFileSync(registry_path, 'utf8'));
  let slice_files = fs.readdirSync(cfg.tables_dir)
    .filter((arg0_file) => arg0_file.endsWith('.json') && arg0_file !== 'catalog.json')
    .sort();
  let entrepot_iso_set = new Set(['SG', 'HK', 'NL', 'BE']);
  let non_volatile_exempt_rx = /(stock|inventor|dispute|migration|unemploy|bop_|balance_of_payments|trade|price|wages|gov_|banknote|commercial|money|savings)/i;
  let spaced_slash_rx = /\s+\/\s+/;
  let hard_bound_rules = {
    'J_NATIONAL_ACCOUNTS.gdp_fy2000': { max: 3e13 },
    'J_NATIONAL_ACCOUNTS.gdp_per_capita_fy2000': { max: 2.5e5 },
    'G_GOV_REVENUE.gov_revenue': { max: 1e13 },
    'G_GOV_EXPENDITURE.gov_expenditure': { max: 1.2e13 },
    'E_TRADE_TOTALS.exports_val': { max: 5e12 },
    'E_TRADE_TOTALS.imports_val': { max: 5e12 },
    'A_CITY_POP.city_population': { max: 5e7 },
    'A_MIDYEAR_POP.population_total': { max: 2e9 },
    'A_VITAL_STATS.vital_births': { max: 120 },
    'A_VITAL_STATS.vital_deaths': { max: 120 },
    'A_VITAL_STATS.vital_marriages': { max: 120 },
    'A_INFANT_MORT.infant_mortality_rate': { max: 600 },
    'B_UNEMPLOYMENT.b2_unemp_pct': { max: 100 },
    'C_LIVESTOCK.livestock_cattle': { max: 1e9, exclusive: true },
    'D_ELECTRICITY.electricity_output': { max: 2e7 }
  };
  let failures = [];
  let warnings = [];
  let summary = {
    audited_at: new Date().toISOString(),
    slice_count: slice_files.length,
    indicator_count: 0,
    series_count: 0,
    point_count: 0,
    hard_bound_failures: 0,
    temporal_spike_failures: 0,
    trade_partner_indicators: 0,
    trade_partner_failures: 0,
    spaced_slash_failures: 0,
    state_link_stats: {},
    territory_count: Object.keys(registry_obj.territories || registry_obj || {}).length,
    failures: failures,
    warnings: warnings
  };
  let gdp_by_tid_year = {};
  let iso_by_tid = {};
  let territories_raw = registry_obj.territories || registry_obj || [];
  let territory_list = Array.isArray(territories_raw)
    ? territories_raw
    : Object.entries(territories_raw).map((arg0_pair) => Object.assign({ id: arg0_pair[0] }, arg0_pair[1] || {}));

  let linked_polity_masks = 0;
  let linked_subadmin_masks = 0;
  let total_polity_masks = 0;
  let unlinked_polity_masks = 0;
  let linked_state_id_set = new Set();

  for (let i = 0; i < territory_list.length; i++) {
    let t_meta = territory_list[i];

    if (t_meta && t_meta.id && t_meta.iso2)
      iso_by_tid[t_meta.id] = String(t_meta.iso2).toUpperCase();

    if (t_meta && t_meta.id && !String(t_meta.id).includes('__clip_')) {
      let linked_ids = Array.isArray(t_meta.linked_state_ids) ? t_meta.linked_state_ids : [];
      let is_polity = t_meta.granularity === 'country' || Boolean(t_meta.is_polity_envelope);

      if (is_polity) {
        total_polity_masks += 1;
        if (linked_ids.length > 0)
          linked_polity_masks += 1;
        else
          unlinked_polity_masks += 1;
      } else if (t_meta.granularity === 'subadmin' && linked_ids.length > 0) {
        linked_subadmin_masks += 1;
      }
      for (let x = 0; x < linked_ids.length; x++)
        linked_state_id_set.add(Number(linked_ids[x]));
    }
  }

  summary.state_link_stats = {
    linked_polity_masks: linked_polity_masks,
    linked_state_ids: linked_state_id_set.size,
    linked_subadmin_masks: linked_subadmin_masks,
    total_polity_masks: total_polity_masks,
    unlinked_polity_masks: unlinked_polity_masks
  };

  let iso_overrides = (cfg.trade_partner_norm && cfg.trade_partner_norm.territory_iso_overrides) || {};

  for (let o_tid in iso_overrides) {
    iso_by_tid[o_tid] = String(iso_overrides[o_tid]).toUpperCase();
  }

  summary.territory_count = territory_list.length;

  let na_slice_path = path.join(cfg.tables_dir, 'J_NATIONAL_ACCOUNTS.json');

  if (fs.existsSync(na_slice_path)) {
    let na_obj = JSON.parse(fs.readFileSync(na_slice_path, 'utf8'));
    let gdp_ind = na_obj.gdp_fy2000 || {};

    for (let tid in gdp_ind) {
      let tid_entry = gdp_ind[tid] || {};
      let src_order = ['wid', 'harmonised', 'br_mitchell'];

      gdp_by_tid_year[tid] = {};
      for (let i = 0; i < src_order.length; i++) {
        let pts = tid_entry[src_order[i]];

        if (!Array.isArray(pts))
          continue;

        for (let x = 0; x < pts.length; x++) {
          let yr = Number(pts[x][0]);
          let val = Number(pts[x][1]);

          if (Number.isFinite(yr) && Number.isFinite(val) && val > 0 && gdp_by_tid_year[tid][yr] === undefined)
            gdp_by_tid_year[tid][yr] = val;
        }
      }
    }
  }

  /**
   * Look up a territory's GDP for cross-checking bilateral trade partners.
   * @param {string} arg0_tid
   * @param {number} arg1_year
   * @returns {number|null}
   */
  function getTerritoryGdp (arg0_tid, arg1_year) {
    //Convert from parameters
    let tid = arg0_tid;
    let year = arg1_year;
    let iso2 = iso_by_tid[tid];
    let candidate_maps = [];

    if (gdp_by_tid_year[tid])
      candidate_maps.push(gdp_by_tid_year[tid]);

    if (iso2) {
      let wid_tid = 'wid_' + iso2.toLowerCase();

      if (gdp_by_tid_year[wid_tid] && wid_tid !== tid)
        candidate_maps.push(gdp_by_tid_year[wid_tid]);
    }

    for (let c = 0; c < candidate_maps.length; c++) {
      let by_yr = candidate_maps[c];

      if (by_yr[year] !== undefined) {
        //Return statement
        return by_yr[year];
      }

      let best_yr = null;
      let best_diff = 9999;

      for (let y_str in by_yr) {
        let y_num = Number(y_str);
        let diff = Math.abs(y_num - year);

        if (diff <= 3 && diff < best_diff) {
          best_diff = diff;
          best_yr = y_num;
        }
      }

      if (best_yr !== null) {
        //Return statement
        return by_yr[best_yr];
      }
    }

    //Return statement
    return null;
  }

  /**
   * Check an indicator series against hard bounds and reversing OCR temporal spikes.
   * @param {string} arg0_bucket
   * @param {string} arg1_indicator
   * @param {string} arg2_tid
   * @param {string} arg3_src
   * @param {Array} arg4_pts
   */
  function auditSeries (arg0_bucket, arg1_indicator, arg2_tid, arg3_src, arg4_pts) {
    //Convert from parameters
    let bucket = arg0_bucket;
    let indicator = arg1_indicator;
    let tid = arg2_tid;
    let src = arg3_src;
    let pts = arg4_pts;
    let full_key = bucket + '.' + indicator;
    let hard_rule = hard_bound_rules[full_key];
    let sorted_pts = [];

    if (!Array.isArray(pts) || pts.length === 0)
      return;

    summary.series_count += 1;

    for (let i = 0; i < pts.length; i++) {
      let pt = pts[i];
      let yr = Number(pt[0]);
      let val = Number(pt[1]);

      summary.point_count += 1;
      if (!Number.isFinite(yr) || !Number.isFinite(val)) {
        failures.push({
          type: 'NON_FINITE_VALUE',
          bucket: bucket,
          indicator: indicator,
          tid: tid,
          source: src,
          year: pt[0],
          value: pt[1]
        });
        continue;
      }

      if (hard_rule) {
        let hit = hard_rule.exclusive ? (val >= hard_rule.max) : (val > hard_rule.max);

        if (hit) {
          summary.hard_bound_failures += 1;
          failures.push({
            type: 'HARD_BOUND_EXCEEDED',
            bucket: bucket,
            indicator: indicator,
            tid: tid,
            source: src,
            year: yr,
            value: val,
            limit: hard_rule.max
          });
        }
      }

      if (bucket === 'J_SECTOR_ORIGIN' && indicator.startsWith('sector_') && val > 105) {
        summary.hard_bound_failures += 1;
        failures.push({
          type: 'HARD_BOUND_EXCEEDED',
          bucket: bucket,
          indicator: indicator,
          tid: tid,
          source: src,
          year: yr,
          value: val,
          limit: 105
        });
      }

      if (bucket === 'C_CROP_AREA' && val > 2.5e8) {
        summary.hard_bound_failures += 1;
        failures.push({
          type: 'HARD_BOUND_EXCEEDED',
          bucket: bucket,
          indicator: indicator,
          tid: tid,
          source: src,
          year: yr,
          value: val,
          limit: 2.5e8
        });
      }

      sorted_pts.push([yr, val]);
    }

    if ((src === 'br_mitchell' || src === 'harmonised') && !non_volatile_exempt_rx.test(bucket + '_' + indicator)) {
      sorted_pts.sort((arg0_a, arg1_b) => arg0_a[0] - arg1_b[0]);

      for (let i = 1; i < sorted_pts.length - 1; i++) {
        let prev_yr = sorted_pts[i - 1][0];
        let curr_yr = sorted_pts[i][0];
        let next_yr = sorted_pts[i + 1][0];
        let prev_val = sorted_pts[i - 1][1];
        let curr_val = sorted_pts[i][1];
        let next_val = sorted_pts[i + 1][1];

        if ((next_yr - prev_yr) > 10 || prev_val <= 0 || curr_val <= 0 || next_val <= 0)
          continue;

        let adj_min = Math.min(prev_val, next_val);
        let adj_max = Math.max(prev_val, next_val);
        let adj_ratio = adj_max / adj_min;

        if (adj_ratio <= 2.5 && (curr_val / adj_max >= 10 || curr_val / adj_min <= 0.1)) {
          summary.temporal_spike_failures += 1;
          failures.push({
            type: 'TEMPORAL_REVERSING_SPIKE',
            bucket: bucket,
            indicator: indicator,
            tid: tid,
            source: src,
            year: curr_yr,
            prev: [prev_yr, prev_val],
            curr: [curr_yr, curr_val],
            next: [next_yr, next_val]
          });
        }
      }
    }
  }

  for (let i = 0; i < slice_files.length; i++) {
    let slice_file = slice_files[i];
    let bucket_key = slice_file.replace(/\.json$/i, '');
    let slice_obj = JSON.parse(fs.readFileSync(path.join(cfg.tables_dir, slice_file), 'utf8'));
    let ind_keys = Object.keys(slice_obj);

    for (let x = 0; x < ind_keys.length; x++) {
      let ind_key = ind_keys[x];
      let ind_data = slice_obj[ind_key] || {};
      let tids = Object.keys(ind_data);
      let global_max = -Infinity;

      summary.indicator_count += 1;
      if (bucket_key === 'E_TRADE_PARTNERS')
        summary.trade_partner_indicators += 1;

      for (let y = 0; y < tids.length; y++) {
        let tid = tids[y];
        let src_map = ind_data[tid] || {};
        let src_keys = Object.keys(src_map);

        for (let z = 0; z < src_keys.length; z++) {
          let src_key = src_keys[z];
          let pts = src_map[src_key];

          auditSeries(bucket_key, ind_key, tid, src_key, pts);
          if (bucket_key === 'E_TRADE_PARTNERS' && Array.isArray(pts)) {
            let iso2 = iso_by_tid[tid] || '';
            let gdp_mult_cap = entrepot_iso_set.has(iso2) ? 2.5 : 1.5;

            for (let a = 0; a < pts.length; a++) {
              let yr = Number(pts[a][0]);
              let val = Number(pts[a][1]);

              if (val > global_max)
                global_max = val;

              if (yr < 1995 && val > 1e12) {
                summary.trade_partner_failures += 1;
                failures.push({
                  type: 'TRADE_PARTNER_PRE1995_CAP',
                  indicator: ind_key,
                  tid: tid,
                  source: src_key,
                  year: yr,
                  value: val
                });
              }

              let tid_gdp = getTerritoryGdp(tid, yr);

              if (tid_gdp && val > tid_gdp * gdp_mult_cap) {
                summary.trade_partner_failures += 1;
                failures.push({
                  type: 'TRADE_PARTNER_GDP_RATIO_EXCEEDED',
                  indicator: ind_key,
                  tid: tid,
                  iso2: iso2,
                  source: src_key,
                  year: yr,
                  value: val,
                  gdp: tid_gdp,
                  cap_multiplier: gdp_mult_cap
                });
              }
            }
          }
        }
      }

      if (bucket_key === 'E_TRADE_PARTNERS' && global_max < 1e6) {
        summary.trade_partner_failures += 1;
        failures.push({
          type: 'TRADE_PARTNER_LOW_GLOBAL_MAX',
          indicator: ind_key,
          global_max: global_max
        });
      }
    }

    if (bucket_key === 'D_ELECTRICITY' && slice_obj.electricity_output) {
      let fr_entry = slice_obj.electricity_output.brm_country_france || {};
      let fr_pts = fr_entry.br_mitchell || fr_entry.harmonised || [];
      let fr_2000 = fr_pts.find((arg0_pt) => Number(arg0_pt[0]) === 2000);

      if (!fr_2000 || fr_2000[1] < 400000 || fr_2000[1] > 700000) {
        summary.hard_bound_failures += 1;
        failures.push({
          type: 'FRANCE_2000_ELECTRICITY_OUT_OF_RANGE',
          observed: fr_2000 || null,
          expected: [400000, 700000]
        });
      }
    }
  }

  if (summary.trade_partner_indicators < 72) {
    summary.trade_partner_failures += 1;
    failures.push({
      type: 'TRADE_PARTNER_INDICATOR_COUNT_LOW',
      observed: summary.trade_partner_indicators,
      expected_min: 72
    });
  }

  //Check spaced slashes in catalogue metadata.
  let meta_sections = ['bucket_meta', 'indicator_meta'];

  for (let i = 0; i < meta_sections.length; i++) {
    let sec_name = meta_sections[i];
    let sec_obj = catalog_obj[sec_name] || {};

    for (let item_key in sec_obj) {
      let item_val = sec_obj[item_key];
      let serialized = JSON.stringify(item_val);

      if (spaced_slash_rx.test(serialized)) {
        summary.spaced_slash_failures += 1;
        failures.push({
          type: 'CATALOG_SPACED_SLASH',
          section: sec_name,
          key: item_key
        });
      }
    }
  }

  //Check de facto state-link thresholds.
  let linked_polity = Number(summary.state_link_stats.linked_polity_masks || 0);
  let linked_states = Number(summary.state_link_stats.linked_state_ids || 0);

  if (linked_polity < 755 || linked_states < 1000) {
    failures.push({
      type: 'STATE_LINKS_BELOW_THRESHOLD',
      linked_polity_masks: linked_polity,
      linked_state_ids: linked_states
    });
  }

  fs.mkdirSync(cfg.qa_dir, { recursive: true });
  fs.writeFileSync(report_path, JSON.stringify(summary, null, 2), 'utf8');
  console.log(
    '[Stage F] Audited ' + summary.slice_count + ' slices, ' +
    summary.indicator_count + ' indicators, ' + summary.point_count + ' points -> ' +
    failures.length + ' failures (' + warnings.length + ' warnings).'
  );
  if (failures.length > 0) {
    console.error('[Stage F] First 10 failures:', JSON.stringify(failures.slice(0, 10), null, 2));
    process.exitCode = 1;
  }

  //Return statement
  return summary;
}

if (require.main === module)
  runStageF();

module.exports = { runStageF };
