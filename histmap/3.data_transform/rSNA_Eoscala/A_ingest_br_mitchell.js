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
  let is_revised = /_revised$/i.test(m[1])
  let base = m[1].replace(/_revised$/i, '')
  if (!base)
    base = 'value'

  //Return statement
  return { indicator_raw: base, is_revised: is_revised, year: yr }
}


/**
 * Resolves a numeric scale multiplier from BR Mitchell series key, place key, subtitle, or table default.
 *
 * @param {string} arg0_subtitle
 * @param {string} arg1_series_key
 * @param {object} arg2_unit_rules
 * @param {object} [arg3_options]
 *
 * @returns {number}
 */
function resolveScaleMultiplier (arg0_subtitle, arg1_series_key, arg2_unit_rules, arg3_options) {
  //Convert from parameters
  let subtitle = String(arg0_subtitle || '')
  let series_key = String(arg1_series_key || '')
  let unit_rules = arg2_unit_rules || {}
  let opts = arg3_options || {}

  //Declare local instance variables
  let ind_id = String(opts.ind_id || '')
  let place_key = String(opts.place_key || '')
  let rules = unit_rules.scale_keywords || []
  let sem_id = String(opts.sem_id || '')
  let sub_clean = /^contd:?$/i.test(subtitle.trim()) ? '' : subtitle
  let text = `${sub_clean} ${series_key}`.toLowerCase()
  let vol_table_key = String(opts.vol_table_key || '')

  //Guard clauses
  if (text.includes('%') || text.includes('percent') || text.includes('index') || text.includes('per_thousand') || text.includes('per 1000') || text.includes('rate'))
    return 1

  //Function body
  if (sem_id === 'A_VITAL_STATS' || sem_id === 'A_INFANT_MORT' || sem_id === 'J_SECTOR_ORIGIN')
    return 1
  if (sem_id === 'B_UNEMPLOYMENT')
    return ind_id === 'b2_unemp_pct' ? 1 : 1e3
  if (sem_id === 'D_ELECTRICITY')
    return vol_table_key === 'europe/D27' ? 1e3 : 1
  if (sem_id === 'F_POSTAL_TELEGRAPH' && (vol_table_key === 'africa_asia_oceania/F7' || vol_table_key === 'americas/F8'))
    return ind_id === 'telegraph_messages' ? 1e3 : 1e6
  if (sem_id === 'C_LIVESTOCK' && /poultry in millions/i.test(sub_clean))
    return ind_id === 'livestock_poultry' ? 1e6 : 1e3

  let candidates = [series_key, place_key, sub_clean]
  for (let c = 0; c < candidates.length; c++) {
    let chunk = String(candidates[c] || '').toLowerCase()
    if (!chunk)
      continue
    for (let i = 0; i < rules.length; i++) {
      let re = new RegExp(rules[i].pattern, 'i')
      if (re.test(chunk))
        return rules[i].multiplier
    }
  }

  let table_default = unit_rules.table_default_scales?.[vol_table_key]

  //Return statement
  return table_default ? table_default : 1
}


/**
 * Parses and semantically normalises a raw BR Mitchell E2 partner series key, resolving direction, scale, and nominal currency.
 *
 * @param {string} arg0_raw_prefix
 * @param {number} arg1_year
 * @param {Set<string>} arg2_has_e_set
 * @param {object} arg3_trade_norm
 * @param {string} arg4_vol
 * @param {string} arg5_place_key
 *
 * @returns {{ ind_id: string, is_usd: boolean, scale: number } | null}
 */
function parseTradePartnerKey (arg0_raw_prefix, arg1_year, arg2_has_e_set, arg3_trade_norm, arg4_vol, arg5_place_key) {
  //Convert from parameters
  let raw = normaliseSlug(arg0_raw_prefix)
  let year = arg1_year
  let has_e_set = arg2_has_e_set || new Set()
  let trade_norm = arg3_trade_norm || {}
  let vol = String(arg4_vol || '')
  let place_key = String(arg5_place_key || '')

  //Guard clauses
  if (!raw)
    return null

  //Declare local instance variables
  let aliases = trade_norm.partner_aliases || {}
  let allowed = new Set(trade_norm.allowed_partners || [])
  let canonical = ''
  let dir = null
  let is_usd_override = null
  let norm_place = normaliseSlug(place_key)
  let regime_list = trade_norm.e2_place_regimes?.[`${vol}/E2:${place_key}`] || []
  let scale_override = null
  let strip_rules = trade_norm.currency_prefix_strip_rules || []
  let vol_table = vol === 'europe' ? 'europe' : (vol === 'americas' ? 'americas' : 'africa_asia_oceania')
  let year_splits = trade_norm.year_split_partners || {}

  //Function body
  for (let i = 0; i < strip_rules.length; i++) {
    let rule = strip_rules[i]
    let re = new RegExp(rule.pattern, 'i')
    if (re.test(raw)) {
      raw = raw.replace(re, '')
      if (rule.scale !== null && rule.scale !== undefined)
        scale_override = Number(rule.scale)
      if (rule.is_usd !== null && rule.is_usd !== undefined)
        is_usd_override = Boolean(rule.is_usd)
      break
    }
  }

  if (!raw || raw === 'e' || raw === 'i' || raw === 'exports' || raw === 'imports' || raw === 'import' || raw === 'external_trade_with_main')
    return null

  if (/(?:^|_)(imports|import|i)$/.test(raw)) {
    dir = 'imports'
    raw = raw.replace(/_(imports|import|i)$/, '')
  } else if (/(?:^|_)(exports|export|e)$/.test(raw)) {
    dir = 'exports'
    raw = raw.replace(/_(exports|export|e)$/, '')
  } else if (/^i_/.test(raw)) {
    dir = 'imports'
    raw = raw.slice(2)
  } else if (/^e_/.test(raw)) {
    dir = 'exports'
    raw = raw.slice(2)
  } else if (has_e_set.has(raw)) {
    dir = 'imports'
  }

  if (!dir || !raw || raw === 'imports' || raw === 'exports' || raw === 'e' || raw === 'i')
    return null

  let partner = raw
    .replace(/^in_/, '')
    .replace(/_\d{1,3}$/, '')
    .replace(/99$/, '')
    .trim()
  if (!partner)
    return null

  let split_rule = year_splits[partner]
  if (split_rule) {
    let use_before = split_rule.min_before_year !== undefined
      ? (year >= Number(split_rule.min_before_year) && year <= Number(split_rule.cutoff_year))
      : (year <= Number(split_rule.cutoff_year))
    partner = use_before ? split_rule.before_or_equal : split_rule.after
  }

  canonical = aliases[partner] || partner
  if (!allowed.has(canonical))
    return null

  let scale = 1e6
  let is_usd = false
  if (vol_table === 'europe') {
    scale = 1e6
    is_usd = year >= 1994
  } else if (vol_table === 'americas') {
    scale = 1e6
    is_usd = /(^|_)usa$/.test(norm_place)
  } else {
    scale = /thousand/i.test(norm_place) ? 1e3 : 1e6
    is_usd = /usdollars/i.test(norm_place) || year >= 1994
  }

  for (let i = 0; i < regime_list.length; i++) {
    let seg = regime_list[i]
    if (year >= Number(seg.start) && year <= Number(seg.end)) {
      scale = Number(seg.scale)
      is_usd = Boolean(seg.is_usd)
      break
    }
  }

  if (scale_override !== null)
    scale = scale_override
  if (is_usd_override !== null)
    is_usd = is_usd_override

  //Return statement
  return {
    ind_id: `partner_${canonical}_${dir}`,
    is_usd: is_usd,
    scale: scale,
  }
}


/**
 * Parses a raw BR Mitchell series prefix onto a clean semantic indicator ID (or null to skip OCR debris).
 *
 * @param {string} arg0_sem_table
 * @param {string} arg1_ind_raw
 * @param {string} [arg2_place_key]
 *
 * @returns {string | null}
 */
function parseSemanticBrmIndicator (arg0_sem_table, arg1_ind_raw, arg2_place_key) {
  let tbl = arg0_sem_table
  let raw = normaliseSlug(arg1_ind_raw)
  let place_slug = normaliseSlug(arg2_place_key || '')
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
    if (raw === 'b' || raw === 'br' || raw.endsWith('_b') || raw.includes('birth')) return 'vital_births'
    if (raw === 'd' || raw === 'dr' || raw.endsWith('_d') || raw.includes('death')) return 'vital_deaths'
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
    if (/^(?:females|males|l_j)_/.test(raw)) return null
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
    if (raw === 'unemployment' || raw.includes('pct') || raw.includes('percent') || raw.includes('rate'))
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

  //7. External Trade Totals (E_TRADE_PARTNERS handled directly in runStageA via parseTradePartnerKey)
  if (tbl === 'E_TRADE_TOTALS') {
    if (raw === 'i' || raw.endsWith('_i') || raw.includes('import')) return 'imports_val'
    if (raw === 'e' || raw.endsWith('_e') || raw.includes('export')) return 'exports_val'
    return null
  }

  //8. Transport & Communications
  if (tbl === 'F_RAIL_FREIGHT') {
    if (raw === 'a' || raw.endsWith('_a') || (raw.includes('ton') && !raw.includes('km'))) return 'rail_freight_tonnes'
    if (raw === 'b' || raw.endsWith('_b') || raw.includes('km') || raw.includes('freight') || raw === 'value') return 'rail_freight_tonne_km'
    return null
  }
  if (tbl === 'F_RAIL_PASSENGERS') {
    if (raw === 'a' || raw === 'p' || raw.endsWith('_p') || raw.includes('passenger_traffic')) return 'rail_passengers'
    if (raw === 'b' || raw === 'pk' || raw.endsWith('_pk') || raw.includes('km')) return 'rail_passenger_km'
    return null
  }
  if (tbl === 'F_SHIPPING') {
    if (raw.includes('number_of_ships')) {
      if (raw.includes('sail')) return 'ships_sail_count'
      if (raw.includes('steam') || raw.includes('motor')) return 'ships_steam_motor_count'
      return 'ships_total_count'
    }
    if (raw.includes('sail')) return 'ships_sail'
    if (raw.includes('steam') || raw.includes('motor')) return 'ships_steam_motor'
    return 'ships_total'
  }
  if (tbl === 'F_TELEPHONES') {
    if (raw === 'b' || raw.endsWith('_b') || raw.includes('call')) return 'telephone_calls'
    if (raw === 'a' || raw.endsWith('_a') || raw.includes('telephon') || raw === 'value') return 'telephones_in_use'
    return null
  }
  if (tbl === 'F_MOTOR_VEHICLES' || tbl === 'D_MOTOR_VEHICLES') {
    if (raw === 'pc' || raw.endsWith('_pc') || raw.includes('passenger') || (tbl === 'F_MOTOR_VEHICLES' && (raw === 'a' || raw.endsWith('_a')))) return 'vehicles_passenger_cars'
    if (raw === 'cv' || raw.endsWith('_cv') || raw.includes('commer') || (tbl === 'F_MOTOR_VEHICLES' && (raw === 'b' || raw.endsWith('_b')))) return 'vehicles_commercial'
    if (raw === 'all' || raw === 'total') return 'vehicles_total'
    return tbl === 'F_MOTOR_VEHICLES' ? 'vehicles_total' : null
  }
  if (tbl === 'F_AVIATION') {
    if (raw.includes('mail')) return 'aviation_mail_tkm'
    if (raw.includes('tkm') || raw.includes('cargo') || raw.includes('freight')) return 'aviation_freight_tkm'
    if (raw === 'pass' || raw.endsWith('_pass') || (raw.includes('passenger') && !raw.includes('km'))) return 'aviation_passengers'
    if (raw.includes('pkm') || raw.includes('passenger_km') || raw.includes('aviation')) return 'aviation_passenger_km'
    return null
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
    if (place_slug.includes('primary') && !place_slug.includes('secondary')) {
      if (raw === 'p') return 'edu_primary_pupils'
      if (raw === 't') return 'edu_primary_teachers'
    }
    if (place_slug.includes('secondary') && !place_slug.includes('primary')) {
      if (raw === 'p') return 'edu_secondary_pupils'
      if (raw === 't') return 'edu_secondary_teachers'
    }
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
        if (
          (vol === 'africa_asia_oceania' && table_id === 'B1' && place_key === 'tions') ||
          (vol === 'europe' && table_id === 'C2' && place_key === 'germamyca_t_olsarde_metc_tcns')
        )
          continue

        let base_mask_key = `${vol}/${table_id}:${place_key}`
        let base_target = table_masks[base_mask_key] || `country:${normaliseSlug(place_key)}`

        let series_entries = Object.entries(place_series)
        let pts_by_target_ind = {}
        let has_e_set = new Set()

        if (sem_id === 'E_TRADE_PARTNERS') {
          for (let s_idx = 0; s_idx < series_entries.length; s_idx++) {
            let parsed_e = parseSeriesKeyYear(series_entries[s_idx][0])
            if (!parsed_e)
              continue
            let slug_e = normaliseSlug(parsed_e.indicator_raw)
            if (slug_e.startsWith('e_'))
              has_e_set.add(slug_e.slice(2))
            else if (slug_e.endsWith('_e'))
              has_e_set.add(slug_e.slice(0, -2))
            else if (slug_e.endsWith('_exports'))
              has_e_set.add(slug_e.slice(0, -8))
          }
        }

        for (let s_idx = 0; s_idx < series_entries.length; s_idx++) {
          let [sk, raw_val] = series_entries[s_idx]
          if (typeof raw_val !== 'number' || !Number.isFinite(raw_val))
            continue
          let parsed = parseSeriesKeyYear(sk)
          if (!parsed)
            continue
          if (sem_id === 'F_AVIATION' && parsed.year < 1919)
            continue
          if (sem_id === 'D_PIG_IRON' && normaliseSlug(parsed.indicator_raw) === 'north')
            continue

          //Per-series mask override (essential for A3 provinces/districts & mixed city entries)
          let series_mask_key = `${vol}/${table_id}:${place_key}.${sk}`
          let has_explicit_series_mask = Boolean(table_masks[series_mask_key])
          let series_target = table_masks[series_mask_key] || base_target
          if (!has_explicit_series_mask)
            series_target = resolveEraTarget(series_target, parsed.year)

          let ind_id = null
          let mult = 1
          let raw_unit = tbl_obj.subtitle || sem_def.unit || 'raw'
          if (sem_id === 'E_TRADE_PARTNERS') {
            let partner_res = parseTradePartnerKey(parsed.indicator_raw, parsed.year, has_e_set, cfg.trade_partner_norm, vol, place_key)
            if (!partner_res) {
              skipped_keys++
              continue
            }
            ind_id = partner_res.ind_id
            mult = partner_res.scale
            raw_unit = partner_res.is_usd ? 'usd_nominal' : 'lcu_nominal'
          } else {
            ind_id = parseSemanticBrmIndicator(sem_id, parsed.indicator_raw, place_key)
            if (!ind_id) {
              skipped_keys++
              continue
            }
            mult = resolveScaleMultiplier(tbl_obj.subtitle, parsed.indicator_raw, cfg.unit_rules, {
              ind_id: ind_id,
              place_key: place_key,
              sem_id: sem_id,
              vol_table_key: `${vol}/${table_id}`,
            })
          }

          let scaled_val = raw_val * mult
          let is_monetary_fy2000_tbl = (
            sem_id === 'E_TRADE_TOTALS' ||
            sem_id === 'G_GOV_EXPENDITURE' ||
            sem_id === 'G_GOV_REVENUE' ||
            sem_id === 'J_BALANCE_OF_PAYMENTS' ||
            sem_id === 'J_NATIONAL_ACCOUNTS'
          )
          if (is_monetary_fy2000_tbl) {
            let mon_hint = `${tbl_obj.subtitle || ''} ${parsed.indicator_raw} ${place_key}`.toLowerCase()
            let is_usd_mon = /(^|_)usa$/.test(normaliseSlug(place_key)) || /\bus[\s_]*dollar|us_million|in_us|\busd\b|\bus\$/.test(mon_hint)
            if (sem_id === 'J_NATIONAL_ACCOUNTS') {
              let is_const_price = /(?:constant_prices|\b(?:18|19|20)\d\d_prices)/i.test(parsed.indicator_raw) && !/current_prices/i.test(parsed.indicator_raw)
              raw_unit = is_usd_mon ? 'usd_nominal' : (is_const_price ? 'lcu_constant' : 'lcu_nominal')
            } else {
              raw_unit = is_usd_mon ? 'usd_nominal' : 'lcu_nominal'
            }
          }
          if (sem_id === 'A_VITAL_STATS' && (scaled_val < 0 || scaled_val > 120))
            continue
          if (sem_id === 'A_INFANT_MORT' && (scaled_val < 0 || scaled_val > 600))
            continue
          if (sem_id === 'J_SECTOR_ORIGIN' && (scaled_val < 0 || scaled_val > 105))
            continue
          if (sem_id === 'A_CITY_POP' && (scaled_val <= 0 || scaled_val > 5e7))
            continue
          if (sem_id === 'B_UNEMPLOYMENT' && ind_id === 'b2_unemp_pct' && (scaled_val < 0 || scaled_val > 100))
            continue

          if (!pts_by_target_ind[series_target])
            pts_by_target_ind[series_target] = {}
          if (!pts_by_target_ind[series_target][ind_id])
            pts_by_target_ind[series_target][ind_id] = []
          pts_by_target_ind[series_target][ind_id].push([parsed.year, scaled_val, raw_val, raw_unit, parsed.is_revised ? 1 : 0, normaliseSlug(parsed.indicator_raw)])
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
            let raw_pts = pts_by_target_ind[tgt][ik]
            let arr = []

            if (sem_id === 'B_ACTIVE_POP' && (ik === 'b1_mfg_const_mining' || ik === 'b1_services')) {
              let by_yr_sub = new Map()
              let has_mfg_sub = false
              for (let k = 0; k < raw_pts.length; k++) {
                let pt = raw_pts[k]
                let sub_k = pt[5] || ''
                if (ik === 'b1_mfg_const_mining' && (sub_k.includes('manufactur') || sub_k.includes('construct')))
                  has_mfg_sub = true
                let key_ys = `${pt[0]}|${sub_k}`
                let prev_pt = by_yr_sub.get(key_ys)
                if (!prev_pt || (pt[4] === 0 && prev_pt[4] === 1))
                  by_yr_sub.set(key_ys, pt)
              }
              let by_yr_sum = new Map()
              let yr_has_mfg = new Set()
              by_yr_sub.forEach((arg0_p) => {
                let yr_k = arg0_p[0]
                let sub_k = arg0_p[5] || ''
                if (sub_k.includes('manufactur') || sub_k.includes('construct'))
                  yr_has_mfg.add(yr_k)
                let acc = by_yr_sum.get(yr_k)
                if (!acc)
                  by_yr_sum.set(yr_k, [yr_k, arg0_p[1], arg0_p[2], arg0_p[3]])
                else
                  by_yr_sum.set(yr_k, [yr_k, acc[1] + arg0_p[1], acc[2] + arg0_p[2], acc[3]])
              })
              if (ik === 'b1_mfg_const_mining' && has_mfg_sub) {
                for (let yr_k of Array.from(by_yr_sum.keys())) {
                  if (!yr_has_mfg.has(yr_k))
                    by_yr_sum.delete(yr_k)
                }
              }
              arr = Array.from(by_yr_sum.values()).sort((arg0_a, arg1_b) => arg0_a[0] - arg1_b[0])
            } else {
              let getUnitRank = function (arg0_u) {
                if (sem_id !== 'J_NATIONAL_ACCOUNTS')
                  return 1
                if (arg0_u === 'usd_nominal')
                  return 2
                if (arg0_u === 'lcu_nominal')
                  return 1
                return 0
              }
              let dedup_by_yr = new Map()
              for (let k = 0; k < raw_pts.length; k++) {
                let pt = raw_pts[k]
                let prev_pt = dedup_by_yr.get(pt[0])
                if (!prev_pt) {
                  dedup_by_yr.set(pt[0], pt)
                  continue
                }
                let r_curr = getUnitRank(pt[3])
                let r_prev = getUnitRank(prev_pt[3])
                let is_better = r_curr > r_prev ||
                  (r_curr === r_prev && pt[4] < prev_pt[4]) ||
                  (r_curr === r_prev && pt[4] === prev_pt[4] && String(pt[5] || '').length > String(prev_pt[5] || '').length)
                if (is_better)
                  dedup_by_yr.set(pt[0], pt)
              }
              arr = Array.from(dedup_by_yr.values())
                .map((arg0_p) => [arg0_p[0], arg0_p[1], arg0_p[2], arg0_p[3]])
                .sort((arg0_a, arg1_b) => arg0_a[0] - arg1_b[0])
            }
            let clean_arr = []

            for (let k = 0; k < arr.length; k++) {
              let curr_pt = arr[k]
              let prev_pt = k > 0 ? arr[k - 1] : null
              let next_pt = k + 1 < arr.length ? arr[k + 1] : null
              let is_isolated_spike = false

              if (prev_pt && next_pt && curr_pt[1] > 0 && prev_pt[1] > 0 && next_pt[1] > 0 && (next_pt[0] - prev_pt[0]) <= 6) {
                let adj_ratio = Math.max(prev_pt[1] / next_pt[1], next_pt[1] / prev_pt[1])
                let spike_ratio = curr_pt[1] / Math.max(prev_pt[1], next_pt[1])
                if (adj_ratio <= 3.0 && spike_ratio >= 8.0) {
                  is_isolated_spike = true
                  ocr_flags.push({
                    action: 'despiked',
                    indicator: ik,
                    next_val: next_pt[1],
                    next_year: next_pt[0],
                    place: tgt,
                    prev_val: prev_pt[1],
                    prev_year: prev_pt[0],
                    ratio: Number(spike_ratio.toFixed(2)),
                    table: sem_id,
                    val: curr_pt[1],
                    year: curr_pt[0],
                  })
                }
              } else if (sem_id === 'E_TRADE_PARTNERS' && arr.length >= 3 && curr_pt[1] > 0) {
                if (k === 0 && arr[1][1] > 0 && arr[2][1] > 0 && (arr[1][0] - curr_pt[0]) <= 3 && (arr[2][0] - arr[1][0]) <= 6) {
                  let tail_ratio = Math.max(arr[1][1] / arr[2][1], arr[2][1] / arr[1][1])
                  let spike_ratio = curr_pt[1] / arr[1][1]
                  if (tail_ratio <= 4.0 && spike_ratio >= 15.0) {
                    is_isolated_spike = true
                    ocr_flags.push({
                      action: 'despiked_boundary_start',
                      indicator: ik,
                      next_val: arr[1][1],
                      next_year: arr[1][0],
                      place: tgt,
                      ratio: Number(spike_ratio.toFixed(2)),
                      table: sem_id,
                      val: curr_pt[1],
                      year: curr_pt[0],
                    })
                  }
                } else if (k === arr.length - 1 && arr[k - 1][1] > 0 && arr[k - 2][1] > 0 && (curr_pt[0] - arr[k - 1][0]) <= 3 && (arr[k - 1][0] - arr[k - 2][0]) <= 6) {
                  let head_ratio = Math.max(arr[k - 1][1] / arr[k - 2][1], arr[k - 2][1] / arr[k - 1][1])
                  let spike_ratio = curr_pt[1] / arr[k - 1][1]
                  if (head_ratio <= 4.0 && spike_ratio >= 15.0) {
                    is_isolated_spike = true
                    ocr_flags.push({
                      action: 'despiked_boundary_end',
                      indicator: ik,
                      place: tgt,
                      prev_val: arr[k - 1][1],
                      prev_year: arr[k - 1][0],
                      ratio: Number(spike_ratio.toFixed(2)),
                      table: sem_id,
                      val: curr_pt[1],
                      year: curr_pt[0],
                    })
                  }
                }
              }

              if (!is_isolated_spike)
                clean_arr.push(curr_pt)
            }

            arr = clean_arr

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
          }
        }
      }
    }
  }

  //Cross-place deduplication and two-sided reversing-spike guard before staging output
  let non_volatile_exempt_rx = /(stock|inventor|dispute|migration|unemploy|bop_|balance_of_payments|trade|price|wages|gov_|banknote|commercial|money|savings)/i
  total_records = 0
  for (let tgt of Object.keys(records_by_territory)) {
    for (let sem_id of Object.keys(records_by_territory[tgt])) {
      for (let ik of Object.keys(records_by_territory[tgt][sem_id])) {
        let raw_list = records_by_territory[tgt][sem_id][ik]
        if (!Array.isArray(raw_list) || raw_list.length === 0)
          continue
        let pos_vals = raw_list
          .map((arg0_p) => arg0_p[1])
          .filter((arg0_v) => Number.isFinite(arg0_v) && arg0_v > 0)
          .sort((arg0_a, arg1_b) => arg0_a - arg1_b)
        let med_val = pos_vals.length > 0 ? pos_vals[Math.floor(pos_vals.length / 2)] : 0

        let by_yr = new Map()
        for (let k = 0; k < raw_list.length; k++) {
          let pt = raw_list[k]
          let prev_pt = by_yr.get(pt[0])
          if (!prev_pt) {
            by_yr.set(pt[0], pt)
            continue
          }
          if (sem_id === 'J_NATIONAL_ACCOUNTS') {
            let prev_is_const = prev_pt[3] === 'lcu_constant'
            let curr_is_const = pt[3] === 'lcu_constant'
            if (prev_is_const && !curr_is_const) {
              by_yr.set(pt[0], pt)
              continue
            }
            if (!prev_is_const && curr_is_const)
              continue
          }
          if (med_val > 0 && pt[1] > 0 && prev_pt[1] > 0) {
            let d_curr = Math.abs(Math.log10(pt[1] / med_val))
            let d_prev = Math.abs(Math.log10(prev_pt[1] / med_val))
            if (d_curr < d_prev)
              by_yr.set(pt[0], pt)
          }
        }

        let sorted_arr = Array.from(by_yr.values()).sort((arg0_a, arg1_b) => arg0_a[0] - arg1_b[0])
        if (!non_volatile_exempt_rx.test(`${sem_id}_${ik}`) && sorted_arr.length >= 3) {
          let keep_mask = new Array(sorted_arr.length).fill(true)
          for (let k = 1; k < sorted_arr.length - 1; k++) {
            let prev_pt = sorted_arr[k - 1]
            let curr_pt = sorted_arr[k]
            let next_pt = sorted_arr[k + 1]
            if ((next_pt[0] - prev_pt[0]) > 10 || prev_pt[1] <= 0 || curr_pt[1] <= 0 || next_pt[1] <= 0)
              continue
            let adj_min = Math.min(prev_pt[1], next_pt[1])
            let adj_max = Math.max(prev_pt[1], next_pt[1])
            let adj_ratio = adj_max / adj_min
            if (adj_ratio <= 2.5 && (curr_pt[1] / adj_max >= 10 || curr_pt[1] / adj_min <= 0.1)) {
              keep_mask[k] = false
              ocr_flags.push({
                action: 'pruned_reversing_spike',
                indicator: ik,
                next_val: next_pt[1],
                next_year: next_pt[0],
                place: tgt,
                prev_val: prev_pt[1],
                prev_year: prev_pt[0],
                table: sem_id,
                val: curr_pt[1],
                year: curr_pt[0],
              })
            }
          }
          sorted_arr = sorted_arr.filter((arg0_p, arg1_idx) => keep_mask[arg1_idx])
        }

        records_by_territory[tgt][sem_id][ik] = sorted_arr
        total_records += sorted_arr.length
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
