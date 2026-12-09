'use strict'

let fs = require('fs')
let path = require('path')
let { loadRsnaConfigs, normaliseSlug } = require('./rsna_config')

let SINGLE_METRIC_TABLE = {
  A_CITY_POP: 'city_population',
  A_INFANT_MORT: 'infant_mortality_rate',
  A_MIDYEAR_POP: 'population_total',
  A_REGIONS_POP: 'regional_population',
  B_WAGES_AGRI: 'wages_agriculture_idx',
  B_WAGES_IND: 'wages_industry_idx',
  D_ALUMINIUM: 'aluminium_output',
  D_BEER: 'beer_output',
  D_ELECTRICITY: 'electricity_output',
  D_IND_INDEX: 'industrial_prod_index',
  D_IRON_ORE: 'iron_ore_output',
  D_NATURAL_GAS: 'natural_gas_output',
  D_PETROLEUM: 'crude_petroleum_output',
  D_PIG_IRON: 'pig_iron_output',
  D_CRUDE_STEEL: 'crude_steel_output',
  F_INLAND_WATERWAYS: 'inland_waterway_freight',
  F_RAIL_LENGTH: 'rail_length_km',
  F_TELEPHONES: 'telephones_in_use',
  G_BANKNOTES: 'banknotes_circulation',
  G_COMMERCIAL_BANKS: 'commercial_bank_deposits',
  G_GOV_EXPENDITURE: 'gov_expenditure',
  G_MONEY_SUPPLY: 'money_supply_m1_m2',
  G_SAVINGS_BANKS: 'savings_bank_deposits',
  H_CONSUMER_PRICES: 'price_deflator_idx',
  H_WHOLESALE_PRICES: 'wholesale_price_idx',
  I_UNIVERSITIES: 'university_students',
}

let VALID_AGE_BANDS = new Set([
  '0_4', '5_9', '10_14', '15_19', '20_24', '25_29', '30_34', '35_39',
  '40_44', '45_49', '50_54', '55_59', '60_64', '65_69', '70_74', '75_79',
  '80_plus', '0_14', '15_64', '65_plus', 'under_5', 'over_65',
])

let CROP_SYNONYMS = [
  ['sugar_beet', 'crop_sugar_beet'],
  ['sugar_cane', 'crop_sugar_cane'],
  ['mixed_corn', 'crop_mixed_corn'],
  ['sweet_potato', 'crop_sweet_potatoes'],
  ['olive', 'crop_olives'],
  ['soya', 'crop_soybeans'],
  ['groundnut', 'crop_groundnuts'],
  ['rapeseed', 'crop_rapeseed'],
  ['sunflower', 'crop_sunflower'],
  ['linseed', 'crop_linseed'],
  ['flax', 'crop_flax'],
  ['hemp', 'crop_hemp'],
  ['wheat', 'crop_wheat'],
  ['barley', 'crop_barley'],
  ['oats', 'crop_oats'],
  ['rye', 'crop_rye'],
  ['maize', 'crop_maize'],
  ['corn', 'crop_maize'],
  ['rice', 'crop_rice'],
  ['potato', 'crop_potatoes'],
  ['buckwheat', 'crop_buckwheat'],
  ['millet', 'crop_millet'],
  ['sorghum', 'crop_sorghum'],
  ['cassava', 'crop_cassava'],
  ['manioc', 'crop_cassava'],
  ['pulses', 'crop_pulses'],
  ['yams', 'crop_yams'],
  ['spelt', 'crop_spelt'],
  ['sesame', 'crop_sesame'],
  ['copra', 'crop_copra'],
  ['palm', 'crop_palm_kernels'],
]

/**
 * Parses trailing year tokens and strips the base indicator prefix from a BR Mitchell series key.
 *
 * @param {string} arg0_key
 *
 * @returns {{ indicator_raw: string, year: number } | null}
 */
function parseSeriesKeyYear (arg0_key) {
  let key = String(arg0_key || '')
  let m = key.match(/^(.*?)_(\d{4})(?:_(\d{1,4}))?$/)
  if (!m)
    return null
  let yr = parseInt(m[2], 10)
  if (yr < 1600 || yr > 2030)
    return null
  let base = m[1].replace(/_revised$/i, '')
  if (!base)
    base = 'value'

  //Return statement
  return { indicator_raw: base, year: yr }
}


/**
 * Resolves a numeric scale multiplier from BR Mitchell subtitle & series key when applicable.
 *
 * @param {string} arg0_subtitle
 * @param {string} arg1_series_key
 * @param {object} arg2_unit_rules
 *
 * @returns {number}
 */
function resolveScaleMultiplier (arg0_subtitle, arg1_series_key, arg2_unit_rules) {
  let text = `${arg0_subtitle || ''} ${arg1_series_key || ''}`.toLowerCase()
  if (text.includes('%') || text.includes('percent') || text.includes('index') || text.includes('per_thousand') || text.includes('per 1000') || text.includes('rate'))
    return 1

  let rules = arg2_unit_rules.scale_keywords || []
  for (let i = 0; i < rules.length; i++) {
    let re = new RegExp(rules[i].pattern, 'i')
    if (re.test(text))
      return rules[i].multiplier
  }

  //Return statement
  return 1
}


/**
 * Parses a raw BR Mitchell series prefix onto a clean semantic indicator ID (or null to skip OCR debris).
 *
 * @param {string} arg0_sem_table
 * @param {string} arg1_ind_raw
 *
 * @returns {string | null}
 */
function parseSemanticBrmIndicator (arg0_sem_table, arg1_ind_raw) {
  let tbl = arg0_sem_table
  let raw = normaliseSlug(arg1_ind_raw)
  if (!raw)
    return null

  //1. Single-metric tables collapse all currency/price/wrap prefixes into their clean metric
  if (SINGLE_METRIC_TABLE[tbl])
    return SINGLE_METRIC_TABLE[tbl]

  //2. National Accounts & Fiscal Tables (eliminates currency/price-year pseudo-indicators)
  if (tbl === 'J_NATIONAL_ACCOUNTS') {
    if (/(?:^|_)(gfcf|gcf)(?:$|_)/.test(raw) || raw.includes('gross_fixed_capital'))
      return 'gfcf_raw'
    if (/(?:^|_)(stocks|inventor)/.test(raw))
      return 'stocks_raw'
    if (/(?:^|_)nmp(?:$|_)/.test(raw))
      return 'nmp_raw'
    if (/(?:^|_)(nnp|ndp)(?:$|_)/.test(raw) || raw.includes('national_income'))
      return 'nni_fy2000'
    if (/(?:^|_)(gdp|gnp)(?:$|_)/.test(raw))
      return 'gdp_fy2000'
    if (raw === 'cf' || raw.endsWith('_cf') || raw.includes('capital_formation'))
      return 'cf_raw'
    if (raw.includes('current') || raw.includes('constant') || raw.includes('prices') || raw === 'value')
      return 'gdp_fy2000'
    return null
  }

  if (tbl === 'J_SECTOR_ORIGIN') {
    if (raw === 'a' || raw.includes('agricult')) return 'sector_agri_pct'
    if (raw === 'i' || raw.includes('industr') || raw.includes('manuf')) return 'sector_ind_pct'
    if (raw === 'c' || raw.includes('construct')) return 'sector_const_pct'
    if (raw === 't_and_c' || raw === 't' || raw.includes('transport')) return 'sector_transport_pct'
    if (raw === 'c_and_f' || raw.includes('commerce') || raw.includes('trade')) return 'sector_commerce_pct'
    if (raw === 'other' || raw === 'b') return 'sector_other_pct'
    if (raw.includes('gdp') || raw.includes('national_product')) return 'sector_total_pct'
    return null
  }

  if (tbl === 'J_BALANCE_OF_PAYMENTS') {
    if (raw === 'vb' || raw.endsWith('_vb')) return 'bop_visible'
    if (raw === 'ocb' || raw.endsWith('_ocb')) return 'bop_other_current'
    if (raw === 'iib' || raw.endsWith('_iib')) return 'bop_investment_income'
    if (raw === 'ttb' || raw.endsWith('_ttb')) return 'bop_transfers'
    if (raw === 'ib' || raw.endsWith('_ib')) return 'bop_invisibles'
    if (raw === 'gsib' || raw.endsWith('_gsib')) return 'bop_goods_services_income'
    if (raw === 'ltcb' || raw.endsWith('_ltcb')) return 'bop_long_term_capital'
    if (raw === 'cr' || raw.endsWith('_cr')) return 'bop_reserves'
    if (raw === 'tib' || raw.endsWith('_tib')) return 'bop_trade_invisibles'
    if (raw === 'ctr' || raw.endsWith('_ctr')) return 'bop_current_transfers'
    if (raw === 'eltc' || raw.endsWith('_eltc')) return 'bop_external_long_term'
    if (raw.includes('balance_of_payments')) return 'bop_overall'
    return null
  }

  if (tbl === 'G_GOV_REVENUE') {
    if (raw.includes('custom')) return 'customs_rev'
    if (raw.includes('excise')) return 'excise_rev'
    if (raw.includes('income') || raw.includes('direct')) return 'income_tax_rev'
    if (raw.includes('consum') || raw.includes('vat') || raw.includes('sales') || raw.includes('turnover')) return 'consumption_vat_rev'
    if (raw.includes('property') || raw.includes('land') || raw.includes('wealth') || raw.includes('estate')) return 'property_tax_rev'
    if (raw.includes('total') || raw.includes('revenue') || raw === 'value') return 'gov_revenue'
    return 'other_tax_rev'
  }

  //3. Population, Migration & Vital Statistics
  if (tbl === 'A_CENSUS_POP') {
    if (raw === 'm' || raw === 'males' || raw.endsWith('_m')) return 'population_male'
    if (raw === 'f' || raw === 'females' || raw.endsWith('_f')) return 'population_female'
    return 'population_total'
  }

  if (tbl === 'A_AGE_SEX') {
    let m_age = raw.match(/^(m|f)_(\d+_\d+|\d+_plus|under_\d+|over_\d+)$/)
    if (m_age && VALID_AGE_BANDS.has(m_age[2]))
      return `age_${m_age[1]}_${m_age[2]}`
    let m_u = raw.match(/^(m|f)_0_u_(\d+)$/)
    if (m_u)
      return `age_${m_u[1]}_under_${m_u[2]}`
    return null
  }

  if (tbl === 'A_VITAL_STATS') {
    if (raw === 'b' || raw.endsWith('_b') || raw.includes('birth')) return 'vital_births'
    if (raw === 'd' || raw.endsWith('_d') || raw.includes('death')) return 'vital_deaths'
    if (raw === 'm' || raw.endsWith('_m') || raw.includes('marriage')) return 'vital_marriages'
    return null
  }

  if (tbl === 'A_MIGRATION') {
    if (raw === 'e' || raw.endsWith('_e') || raw.includes('emig') || raw.includes('depart')) return 'migration_emigrants'
    if (raw === 'i' || raw.endsWith('_i') || raw.includes('immig') || raw.includes('arriv')) return 'migration_immigrants'
    return 'migration_total'
  }

  //4. Labour Force & Disputes
  if (tbl === 'B_ACTIVE_POP') {
    if (raw.includes('agricult') || raw.includes('forestry') || raw.includes('fish')) return 'b1_agri'
    if (raw.includes('manufacturing') || raw.includes('extractive') || raw.includes('mining') || raw.includes('construction') || raw.includes('electricity') || raw.includes('industry'))
      return 'b1_mfg_const_mining'
    if (raw.includes('service') || raw.includes('commerce') || raw.includes('finance') || raw.includes('transport') || raw.includes('admin'))
      return 'b1_services'
    if (raw.includes('other') || raw.includes('unknown') || raw.includes('ill_defined')) return 'b1_informal_other'
    if (raw === 'males' || raw === 'm') return 'b1_males'
    if (raw === 'females' || raw === 'f') return 'b1_females'
    if (raw.includes('total') || raw.includes('active')) return 'b1_active_total'
    return null
  }

  if (tbl === 'B_UNEMPLOYMENT') {
    if (raw.includes('pct') || raw.includes('percent') || raw.includes('rate'))
      return 'b2_unemp_pct'
    return 'b2_unemployed'
  }

  if (tbl === 'B_DISPUTES') {
    if (raw === 'a' || raw.endsWith('_a') || raw.includes('dispute')) return 'disputes_count'
    if (raw === 'b' || raw.endsWith('_b') || raw.includes('worker')) return 'disputes_workers'
    if (raw === 'c' || raw.endsWith('_c') || raw.includes('day')) return 'disputes_days_lost'
    return null
  }

  //5. Agriculture & Livestock
  if (tbl === 'C_LIVESTOCK') {
    if (raw === 'c' || raw.includes('cattle')) return 'livestock_cattle'
    if (raw === 'p' || raw.includes('pig') || raw.includes('hog')) return 'livestock_pigs'
    if (raw === 's' || raw.includes('sheep')) return 'livestock_sheep'
    if (raw === 'h' || raw.includes('horse')) return 'livestock_horses'
    if (raw === 'g' || raw.includes('goat')) return 'livestock_goats'
    if (raw === 'po' || raw.includes('poultry') || raw.includes('hen') || raw.includes('chicken')) return 'livestock_poultry'
    if (raw === 'a_and_m' || raw.includes('mule') || raw.includes('ass')) return 'livestock_asses_mules'
    if (raw === 'r' || raw.includes('reindeer')) return 'livestock_reindeer'
    return null
  }

  if (tbl === 'C_CROP_AREA' || tbl === 'C_CROP_OUTPUT' || tbl === 'C_OIL_CROPS') {
    for (let i = 0; i < CROP_SYNONYMS.length; i++) {
      if (raw.includes(CROP_SYNONYMS[i][0]))
        return CROP_SYNONYMS[i][1]
    }
    return null
  }

  //6. Coal & Industry
  if (tbl === 'D_COAL') {
    if (raw === 'hc' || raw.endsWith('_hc') || raw.includes('hard')) return 'coal_hard'
    if (raw === 'bc' || raw.endsWith('_bc') || raw.includes('brown') || raw.includes('lignite')) return 'coal_brown_lignite'
    if (raw === 'coal' || raw === 'value' || raw.includes('total')) return 'coal_total'
    return null
  }

  //7. External Trade
  if (tbl === 'E_TRADE_TOTALS') {
    if (raw === 'i' || raw.endsWith('_i') || raw.includes('import')) return 'imports_val'
    if (raw === 'e' || raw.endsWith('_e') || raw.includes('export')) return 'exports_val'
    return null
  }

  if (tbl === 'E_TRADE_PARTNERS') {
    let dir = (raw === 'i' || raw.endsWith('_i') || raw.includes('import'))
      ? 'imports'
      : ((raw === 'e' || raw.endsWith('_e') || raw.includes('export')) ? 'exports' : null)
    if (!dir)
      return null
    let partner = raw
      .replace(/_(imports|exports|i|e)$/, '')
      .replace(/^in_/, '')
      .trim()
    if (!partner || partner.length <= 2 || /^\d+$/.test(partner) || partner.length > 30)
      return null
    if (partner === 'u_k' || partner === 'uk') partner = 'united_kingdom'
    if (partner === 'u_s_a' || partner === 'usa' || partner === 'us') partner = 'united_states'
    if (partner === 'u_s_s_r' || partner === 'ussr') partner = 'ussr'
    if (partner === 'f_r_germany' || partner === 'west_germany') partner = 'west_germany'
    return `partner_${partner}_${dir}`
  }

  //8. Transport & Communications
  if (tbl === 'F_RAIL_FREIGHT') {
    if (raw === 'a' || raw.endsWith('_a') || raw.includes('ton')) return 'rail_freight_tonnes'
    if (raw === 'b' || raw.endsWith('_b') || raw.includes('km')) return 'rail_freight_tonne_km'
    return 'rail_freight_tonne_km'
  }
  if (tbl === 'F_RAIL_PASSENGERS') {
    if (raw === 'a' || raw === 'p' || raw.endsWith('_p')) return 'rail_passengers'
    if (raw === 'b' || raw === 'pk' || raw.endsWith('_pk')) return 'rail_passenger_km'
    return 'rail_passenger_km'
  }
  if (tbl === 'F_SHIPPING') {
    if (raw.includes('sail')) return 'ships_sail'
    if (raw.includes('steam') || raw.includes('motor')) return 'ships_steam_motor'
    return 'ships_total'
  }
  if (tbl === 'F_MOTOR_VEHICLES' || tbl === 'D_MOTOR_VEHICLES') {
    if (raw === 'pc' || raw.endsWith('_pc') || raw.includes('passenger')) return 'vehicles_passenger_cars'
    if (raw === 'cv' || raw.endsWith('_cv') || raw.includes('commer')) return 'vehicles_commercial'
    if (raw === 'all' || raw === 'total') return 'vehicles_total'
    return tbl === 'F_MOTOR_VEHICLES' ? 'vehicles_total' : null
  }
  if (tbl === 'F_AVIATION') {
    if (raw.includes('mail')) return 'aviation_mail_tkm'
    if (raw.includes('tkm') || raw.includes('cargo') || raw.includes('freight')) return 'aviation_freight_tkm'
    return 'aviation_passenger_km'
  }
  if (tbl === 'F_POSTAL_TELEGRAPH') {
    if (raw === 't' || raw.endsWith('_t') || raw.includes('telegram')) return 'telegraph_messages'
    return 'postal_mail_items'
  }
  if (tbl === 'F_BROADCASTING') {
    if (raw.includes('tv') || raw.includes('television')) return 'broadcast_tvs'
    return 'broadcast_radios'
  }

  //9. Education
  if (tbl === 'I_SCHOOLS') {
    if (raw === 'p' || raw === 'primary_p' || raw === 'pupils_a') return 'edu_primary_pupils'
    if (raw === 'primary_t' || raw === 'teachers_a') return 'edu_primary_teachers'
    if (raw === 's' || raw === 'secondary_p' || raw === 'pupils_b') return 'edu_secondary_pupils'
    if (raw === 'secondary_t' || raw === 'teachers_b' || raw === 't') return 'edu_secondary_teachers'
    return null
  }

  if (tbl === 'D_ENERGY_ORE_TRADE') {
    if (raw === 'coe') return 'coal_exports'
    if (raw === 'coi') return 'coal_imports'
    if (raw === 'roe') return 'refined_oil_exports'
    if (raw === 'roi') return 'refined_oil_imports'
    if (raw === 'cp_exports') return 'crude_petroleum_exports'
    if (raw === 'cp_imports') return 'crude_petroleum_imports'
    if (raw === 'cp_and_pp_exports') return 'petroleum_exports'
    if (/^(?:germany|west_germany|czech|czecho)/.test(raw)) return null
  }

  //10. Remaining clean commodity/trade tables (discard numeric/fragment/ultra-long OCR debris)
  if (/^\d/.test(raw) || /\d/.test(raw) || raw.length <= 2 || raw.length > 34)
    return null
  if (raw.includes('prices_') || raw.includes('thousand_million') || raw.includes('million_') || raw.includes('sq_metres') || raw.includes('linear_metres'))
    return null
  if (/(?:west_germany|germany|czech|czecho)/.test(raw))
    return null
  if (raw === 'wood_pulp_a')
    return 'wood_pulp_mechanical'
  if (raw === 'wood_pulp_b')
    return 'wood_pulp_chemical'
  if (raw === 'all' || /_[a-z]$/.test(raw) || /_[a-z]_[a-z]$/.test(raw))
    return null

  //Return statement
  return `${tbl.toLowerCase()}_${raw}`
}


/**
 * Stage A: Ingests all 242 BR Mitchell volume JSON tables using semantic cross-volume table alignment,
 * exact per-series table_masks lookup, and clean metric extraction.
 *
 * @returns {{ ocr_flags: number, record_count: number, skipped_keys: number, table_count: number }}
 */
function runStageA () {
  let cfg = loadRsnaConfigs()
  let masks_path = path.join(cfg.br_mitchell_root, 'areal_masks', 'table_masks.json')
  let country_masks_path = path.join(cfg.br_mitchell_root, 'areal_masks', 'country_masks.json')
  let subadmin_masks_path = path.join(cfg.br_mitchell_root, 'areal_masks', 'subadmin_masks.json')
  let table_masks = fs.existsSync(masks_path) ? JSON.parse(fs.readFileSync(masks_path, 'utf8')) : {}
  let country_mask_set = new Set(Object.keys(fs.existsSync(country_masks_path) ? JSON.parse(fs.readFileSync(country_masks_path, 'utf8')) : {}))
  let subadmin_mask_set = new Set(Object.keys(fs.existsSync(subadmin_masks_path) ? JSON.parse(fs.readFileSync(subadmin_masks_path, 'utf8')) : {}))
  let brm_rules = cfg.brm_country_rules?.countries || {}
  let brm_env_overrides = cfg.temporal_envelopes?.brm_envelope_overrides || {}
  let vols = ['africa_asia_oceania', 'americas', 'europe']
  let vol_map = cfg.brm_volume_map?.volume_tables || {}
  let sem_tables = cfg.brm_volume_map?.tables || {}

  let resolveEraTarget = function (arg0_target, arg1_year) {
    let tgt = arg0_target
    if (!tgt.startsWith('country:'))
      return tgt
    let slug = tgt.slice('country:'.length)
    let rule = brm_rules[slug]
    if (!rule || !Array.isArray(rule.temporal_eras) || rule.temporal_eras.length === 0)
      return tgt
    for (let e_idx = 0; e_idx < rule.temporal_eras.length; e_idx++) {
      let era = rule.temporal_eras[e_idx]
      let eid = era.entity_id
      let ov = brm_env_overrides[eid]
      let sy = ov ? ov[0] : era.start_year
      let ey = ov ? ov[1] : era.end_year
      if (arg1_year >= sy && arg1_year <= ey) {
        if (country_mask_set.has(eid))
          return `country:${eid}`
        if (subadmin_mask_set.has(eid))
          return `subadmin:${eid}`
        return `country:${eid}`
      }
    }
    return tgt
  }

  let ocr_flags = []
  let records_by_territory = {}
  let skipped_keys = 0
  let table_meta = {}
  let total_records = 0

  for (let v_idx = 0; v_idx < vols.length; v_idx++) {
    let vol = vols[v_idx]
    let vol_dir = path.join(cfg.br_mitchell_root, 'json', vol)
    if (!fs.existsSync(vol_dir))
      continue

    let json_files = fs.readdirSync(vol_dir).filter((arg0_f) => arg0_f.endsWith('.json')).sort()
    for (let f_idx = 0; f_idx < json_files.length; f_idx++) {
      let table_id = json_files[f_idx].replace(/\.json$/i, '')
      let sem_id = vol_map[vol]?.[table_id]
      if (!sem_id) {
        console.warn(`[Stage A] Unmapped BR Mitchell table ${vol}/${table_id} - skipping`)
        continue
      }

      let sem_def = sem_tables[sem_id] || {}
      let raw_json = JSON.parse(fs.readFileSync(path.join(vol_dir, json_files[f_idx]), 'utf8'))
      let tbl_obj = raw_json[table_id] || raw_json[Object.keys(raw_json)[0]]
      if (!tbl_obj || typeof tbl_obj !== 'object')
        continue

      if (!table_meta[sem_id]) {
        table_meta[sem_id] = {
          default_granularity: sem_def.default_granularity || 'country',
          id: sem_id,
          name: sem_def.name || tbl_obj.name || sem_id,
          section: sem_def.section || table_id.charAt(0).toUpperCase(),
          subtitle: tbl_obj.subtitle || '',
          unit: sem_def.unit || 'raw',
        }
      }

      let place_keys = Object.keys(tbl_obj).filter((arg0_k) => arg0_k !== 'name' && arg0_k !== 'subtitle')
      for (let p_idx = 0; p_idx < place_keys.length; p_idx++) {
        let place_key = place_keys[p_idx]
        let place_series = tbl_obj[place_key]
        if (!place_series || typeof place_series !== 'object')
          continue

        let base_mask_key = `${vol}/${table_id}:${place_key}`
        let base_target = table_masks[base_mask_key] || `country:${normaliseSlug(place_key)}`

        let series_entries = Object.entries(place_series)
        let pts_by_target_ind = {}

        for (let s_idx = 0; s_idx < series_entries.length; s_idx++) {
          let [sk, raw_val] = series_entries[s_idx]
          if (typeof raw_val !== 'number' || !Number.isFinite(raw_val))
            continue
          let parsed = parseSeriesKeyYear(sk)
          if (!parsed)
            continue

          //Per-series mask override (essential for A3 provinces/districts & mixed city entries)
          let series_mask_key = `${vol}/${table_id}:${place_key}.${sk}`
          let has_explicit_series_mask = Boolean(table_masks[series_mask_key])
          let series_target = table_masks[series_mask_key] || base_target
          if (!has_explicit_series_mask)
            series_target = resolveEraTarget(series_target, parsed.year)

          let ind_id = parseSemanticBrmIndicator(sem_id, parsed.indicator_raw)
          if (!ind_id) {
            skipped_keys++
            continue
          }

          let mult = resolveScaleMultiplier(tbl_obj.subtitle, parsed.indicator_raw, cfg.unit_rules)
          let scaled_val = raw_val * mult
          let raw_unit = tbl_obj.subtitle || sem_def.unit || 'raw'

          if (!pts_by_target_ind[series_target])
            pts_by_target_ind[series_target] = {}
          if (!pts_by_target_ind[series_target][ind_id])
            pts_by_target_ind[series_target][ind_id] = []
          pts_by_target_ind[series_target][ind_id].push([parsed.year, scaled_val, raw_val, raw_unit])
        }

        let target_keys = Object.keys(pts_by_target_ind)
        for (let t_idx = 0; t_idx < target_keys.length; t_idx++) {
          let tgt = target_keys[t_idx]
          if (!records_by_territory[tgt])
            records_by_territory[tgt] = {}
          if (!records_by_territory[tgt][sem_id])
            records_by_territory[tgt][sem_id] = {}

          let ind_keys = Object.keys(pts_by_target_ind[tgt])
          for (let i_idx = 0; i_idx < ind_keys.length; i_idx++) {
            let ik = ind_keys[i_idx]
            let arr = pts_by_target_ind[tgt][ik].sort((arg0_a, arg1_b) => arg0_a[0] - arg1_b[0])

            for (let k = 1; k < arr.length; k++) {
              let prev_v = arr[k - 1][1]
              let curr_v = arr[k][1]
              if (prev_v > 0 && curr_v > 0 && (arr[k][0] - arr[k - 1][0]) <= 3) {
                let ratio = curr_v / prev_v
                if (ratio > cfg.unit_rules.ocr_outlier_ratio.max_jump || ratio < cfg.unit_rules.ocr_outlier_ratio.min_drop) {
                  ocr_flags.push({
                    indicator: ik,
                    place: tgt,
                    prev_val: prev_v,
                    prev_year: arr[k - 1][0],
                    ratio: Number(ratio.toFixed(2)),
                    table: sem_id,
                    val: curr_v,
                    year: arr[k][0],
                  })
                }
              }
            }

            let existing = records_by_territory[tgt][sem_id][ik] || []
            for (let k = 0; k < arr.length; k++)
              existing.push(arr[k])
            records_by_territory[tgt][sem_id][ik] = existing
            total_records += arr.length
          }
        }
      }
    }
  }

  let out_path = path.join(cfg.staging_dir, 'br_mitchell_aligned.json')
  fs.writeFileSync(out_path, JSON.stringify({
    ocr_flags_count: ocr_flags.length,
    records_by_territory: records_by_territory,
    table_meta: table_meta,
  }))
  fs.writeFileSync(path.join(cfg.qa_dir, 'brm_ocr_outliers.json'), JSON.stringify(ocr_flags.slice(0, 500), null, 2))

  console.log(`[Stage A] Ingested ${Object.keys(table_meta).length} semantic BRM tables, ${total_records} points across ${Object.keys(records_by_territory).length} mask targets (${skipped_keys} noisy prefixes filtered, ${ocr_flags.length} OCR jumps flagged).`)
  //Return statement
  return {
    ocr_flags: ocr_flags.length,
    record_count: total_records,
    skipped_keys: skipped_keys,
    table_count: Object.keys(table_meta).length,
  }
}

if (require.main === module)
  runStageA()

module.exports = { runStageA: runStageA }
