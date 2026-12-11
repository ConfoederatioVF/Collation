'use strict'

let fs = require('fs')
let path = require('path')
let { loadRsnaConfigs } = require('./rsna_config')
let { runStageDLink } = require('./D_link_defacto_states')

let GC_CAT_NAMES = {
  cat_admin: 'Public Administration, Courts & Law',
  cat_agriculture: 'Agriculture & Farming',
  cat_construction: 'Construction & Building',
  cat_finance_clerical: 'Finance, Banking & Clerical Work',
  cat_fishing_forestry: 'Fishing, Hunting & Forestry',
  cat_manufacturing: 'Manufacturing, Textiles & Crafts',
  cat_military: 'Military & Armed Forces',
  cat_mining: 'Mining & Extractive Industry',
  cat_non_working: 'Students, Pensioners & Non-Working',
  cat_professions: 'Education, Religion & Learned Professions',
  cat_services: 'Domestic & Personal Services',
  cat_trade: 'Trade, Retail & Commerce',
  cat_transport: 'Transport & Communications',
  cat_unemployed: 'Unemployed & Seeking Work',
}

let EXTENSIVE_HARMONISABLE_INDICATORS = new Set([
  'b1_active_total',
  'b2_unemployed',
  'exports_val',
  'gdp_fy2000',
  'gfcf_raw',
  'gov_expenditure',
  'gov_revenue',
  'imports_val',
  'nni_fy2000',
  'population_total',
])

let MONETARY_FY2000_TABLES = new Set([
  'E_TRADE_TOTALS',
  'G_GOV_EXPENDITURE',
  'G_GOV_REVENUE',
  'J_BALANCE_OF_PAYMENTS',
  'J_NATIONAL_ACCOUNTS',
])

let HARMONISABLE_TABLES = new Set([
  'A_CENSUS_POP',
  'A_MIDYEAR_POP',
  'B_ACTIVE_POP',
  'B_UNEMPLOYMENT',
  'E_TRADE_PARTNERS',
  'E_TRADE_TOTALS',
  'G_GOV_EXPENDITURE',
  'G_GOV_REVENUE',
  'H_CONSUMER_PRICES',
  'J_BALANCE_OF_PAYMENTS',
  'J_NATIONAL_ACCOUNTS',
  'J_SECTOR_ORIGIN',
])

let PRUNE_SINGLE_TERR_TABLES = new Set([
  'C_AGRI_TRADE',
  'C_BEVERAGES',
  'C_COTTON_TOBACCO_RUBBER',
  'C_CROP_AREA',
  'C_CROP_OUTPUT',
  'C_DAIRY',
  'C_FISH',
  'C_FRUIT',
  'C_MEAT_WOOL',
  'C_OIL_CROPS',
  'C_SUGAR',
  'C_WINE',
  'D_CHEMICALS',
  'D_COTTON_TEXTILES',
  'D_ENERGY_ORE_TRADE',
  'D_METALS_ORES',
  'D_MINERALS',
  'D_TIMBER_PULP',
  'D_WOOL_LINEN_SYNTH',
  'E_COMMODITY_EXPORTS',
  'E_TRADE_PARTNERS',
])

/**
 * Loads variable metadata (shortname, shorttype, unit) from available WID_metadata_*.csv files.
 *
 * @param {string} arg0_wid_root
 *
 * @returns {Map<string, { shortname: string, shorttype: string, unit: string }>}
 */
function loadWidVarMetadata (arg0_wid_root) {
  let map = new Map()
  if (!arg0_wid_root || !fs.existsSync(arg0_wid_root))
    return map
  let preferred = ['WID_metadata_FR.csv', 'WID_metadata_US.csv', 'WID_metadata_GB.csv', 'WID_metadata_DE.csv']
  let files = preferred.filter((arg0_f) => fs.existsSync(path.join(arg0_wid_root, arg0_f)))
  if (files.length === 0) {
    let any = fs.readdirSync(arg0_wid_root).find((arg0_f) => /^WID_metadata_[A-Z]{2}\.csv$/i.test(arg0_f))
    if (any)
      files.push(any)
  }

  for (let f = 0; f < files.length; f++) {
    let fp = path.join(arg0_wid_root, files[f])
    let lines = fs.readFileSync(fp, 'utf8').split(/\r?\n/)
    for (let i = 1; i < lines.length; i++) {
      let parts = lines[i].split(';')
      if (parts.length < 15 || !parts[1])
        continue
      let var6 = parts[1].slice(0, 6)
      let shortname = (parts[5] || '').trim()
      if (!var6 || !shortname || map.has(var6))
        continue
      map.set(var6, {
        shortname: shortname
          .replace(/\bcoporations\b/gi, 'corporations')
          .replace(/\s+/g, ' ')
          .replace(/\u2014/g, '-')
          .trim(),
        shorttype: (parts[8] || '').trim(),
        unit: (parts[14] || '').replace(/^"|"$/g, '').trim(),
      })
    }
  }
  return map
}


/**
 * Formats a unit code or subtitle into a clean human-readable display string.
 *
 * @param {string} arg0_raw_unit
 * @param {Record<string, string>} arg1_unit_map
 *
 * @returns {string}
 */
function formatUnitLabel (arg0_raw_unit, arg1_unit_map) {
  let raw = String(arg0_raw_unit || '').replace(/\u2014/g, '-').trim()
  if (!raw)
    return 'Units'
  let mapped = arg1_unit_map[raw] || arg1_unit_map[raw.toLowerCase()]
  if (mapped)
    return mapped
  return raw
    .replace(/_/g, ' ')
    .replace(/\bfy2000 usd\b/gi, 'FY$2000 USD')
    .trim()
}


/**
 * Resolves a human-readable title for any rSNA indicator across BR Mitchell, Global Collaboratory, and WID.
 *
 * @param {string} arg0_bucket
 * @param {string} arg1_ind_id
 * @param {object} arg2_cfg
 * @param {Map<string, any>} arg3_wid_meta
 * @param {string} arg4_bucket_name
 *
 * @returns {string}
 */
function resolveHumanIndicatorName (arg0_bucket, arg1_ind_id, arg2_cfg, arg3_wid_meta, arg4_bucket_name) {
  let bk = arg0_bucket
  let ik = arg1_ind_id
  let custom = arg2_cfg.indicator_labels?.indicators?.[ik]
  if (custom)
    return custom

  //1. Global Collaboratory Labour Relations
  if (bk === 'GC_LABOUR_REL') {
    let is_pct = ik.endsWith('_pct')
    let code = ik.replace(/^lr_/, '').replace(/_pct$/, '')
    let codes_map = arg2_cfg.gc_crosswalk?.labour_rel_codes || {}
    let desc = codes_map[code] || codes_map[code.toLowerCase()]
    if (desc)
      return is_pct ? `${desc} Share (%)` : desc
    return is_pct ? `Labour Relation Code ${code} Share (%)` : `Labour Relation Code ${code}`
  }

  //2. Global Collaboratory Occupations & Branches
  if (bk === 'GC_OCCUPATIONS') {
    let is_pct = ik.endsWith('_pct')
    let base = ik.replace(/_pct$/, '')
    if (GC_CAT_NAMES[base])
      return is_pct ? `${GC_CAT_NAMES[base]} Share (%)` : GC_CAT_NAMES[base]
    return base.replace(/^cat_/, '').replace(/_/g, ' ').replace(/\b\w/g, (arg0_c) => arg0_c.toUpperCase())
  }

  //3. WID Separate Buckets (with 1st-letter metric prefix & institutional sector disambiguation)
  if (bk.startsWith('WID_')) {
    let pct_match = ik.match(/^(.*?)_(p[\d.]+p[\d.]+)$/)
    let base6 = pct_match ? pct_match[1] : ik
    let p_code = pct_match ? pct_match[2] : ''
    let meta = arg3_wid_meta.get(base6)
    let p_labels = {
      'p0p100': 'All Households',
      'p0p50': 'Bottom 50%',
      'p50p90': 'Middle 40%',
      'p90p100': 'Top 10%',
      'p99.9p100': 'Top 0,1%',
      'p99p100': 'Top 1%',
    }
    let sector_labels = {
      co: 'Corporations',
      fc: 'Financial Corporations',
      go: 'General Government',
      hn: 'Households',
      ho: 'Households & NPISH',
      nf: 'Non-Financial Corporations',
      np: 'NPISH',
      pr: 'Private Sector',
      pu: 'Public Sector',
      to: 'Total Economy',
    }
    let carbon_prefix = {
      e: 'Total Emissions',
      k: 'Per Capita',
      l: 'Global Share',
    }

    if (meta && meta.shortname) {
      let label = meta.shortname.replace(/\u2014/g, '-')
      let p0 = base6.charAt(0).toLowerCase()
      if (bk === 'WID_CARBON' && carbon_prefix[p0])
        label = `${label} - ${carbon_prefix[p0]}`

      let sector_code = base6.slice(4, 6).toLowerCase()
      let sec_label = sector_labels[sector_code]
      if (bk === 'WID_INSTITUTIONAL' && sec_label && !label.toLowerCase().includes(sec_label.toLowerCase()))
        label = `${label} (${sec_label})`

      if (bk === 'WID_DINA' && meta.shorttype && !label.toLowerCase().includes(meta.shorttype.toLowerCase()))
        label = `${label} - ${meta.shorttype}`

      if (p_code)
        label = `${label} (${p_labels[p_code] || p_code})`

      return label
    }
  }

  //4. Age-Sex Bands (A_AGE_SEX)
  if (bk === 'A_AGE_SEX') {
    let m_band = ik.match(/^age_(m|f)_(\d+)_(\d+)$/)
    if (m_band)
      return `${m_band[1] === 'm' ? 'Males' : 'Females'} Aged ${m_band[2]}-${m_band[3]}`
    let m_u = ik.match(/^age_(m|f)_under_(\d+)$/)
    if (m_u)
      return `${m_u[1] === 'm' ? 'Males' : 'Females'} Under Age ${m_u[2]}`
    let m_o = ik.match(/^age_(m|f)_(?:over_(\d+)|(\d+)_plus)$/)
    if (m_o)
      return `${m_o[1] === 'm' ? 'Males' : 'Females'} Aged ${m_o[2] || m_o[3]}+`
  }

  //5. Crops (crop_*) & Partner Trade (partner_*_exports/imports)
  if (ik.startsWith('crop_'))
    return ik.slice(5).replace(/_/g, ' ').replace(/\b\w/g, (arg0_c) => arg0_c.toUpperCase())

  let m_partner = ik.match(/^partner_(.+)_(exports|imports)$/)
  if (m_partner) {
    let custom_partner = arg2_cfg.trade_partner_norm?.partner_display_names?.[m_partner[1]]
    let p_name = custom_partner || m_partner[1].replace(/_/g, ' ').replace(/\b\w/g, (arg0_c) => arg0_c.toUpperCase()).replace(/\bUssr\b/g, 'USSR')
    return `${m_partner[2] === 'exports' ? 'Exports to' : 'Imports from'} ${p_name}`
  }

  //6. Clean semantic fallback
  let prefix_re = new RegExp(`^${bk.toLowerCase()}_`, 'i')
  let cleaned = ik.replace(prefix_re, '').replace(/_and_/g, ' & ').replace(/_/g, ' ').trim()
  if (!cleaned)
    return arg4_bucket_name || bk
  return cleaned.replace(/\b\w/g, (arg0_c) => arg0_c.toUpperCase())
}


/**
 * Loads shared WID FX/CPI conversion tables, Euro legacy currency factors, and WID GDP sanity lookup helpers.
 *
 * @param {object} arg0_cfg
 * @param {object} arg1_store
 * @param {Map<string, any>} arg2_reg_by_id
 *
 * @returns {object}
 */
function loadWidFxCpiContext (arg0_cfg, arg1_store, arg2_reg_by_id) {
  let fx_path = path.join(arg0_cfg.staging_dir, 'wid_fx_cpi.json')
  let wid_fx_cpi = fs.existsSync(fx_path)
    ? JSON.parse(fs.readFileSync(fx_path, 'utf8'))
    : { countries: {}, us_cpi: {}, us_cpi_2000: 0.5637990236282349 }
  let us_cpi_entries = Object.entries(wid_fx_cpi.us_cpi || {})
    .map(([arg0_y, arg1_v]) => [Number(arg0_y), Number(arg1_v)])
    .filter((arg0_p) => Number.isFinite(arg0_p[0]) && arg0_p[1] > 0)
    .sort((arg0_a, arg1_b) => arg0_a[0] - arg1_b[0])
  let us_cpi_2000 = Number(wid_fx_cpi.us_cpi_2000) || 0.5637990236282349

  let getUsCpiRatioTo2000 = function (arg0_year) {
    if (us_cpi_entries.length === 0)
      return 1
    let exact = wid_fx_cpi.us_cpi?.[String(arg0_year)]
    if (exact > 0)
      return us_cpi_2000 / Number(exact)
    if (arg0_year <= us_cpi_entries[0][0])
      return us_cpi_2000 / us_cpi_entries[0][1]
    if (arg0_year >= us_cpi_entries[us_cpi_entries.length - 1][0])
      return us_cpi_2000 / us_cpi_entries[us_cpi_entries.length - 1][1]
    for (let i = 1; i < us_cpi_entries.length; i++) {
      let [y0, c0] = us_cpi_entries[i - 1]
      let [y1, c1] = us_cpi_entries[i]
      if (arg0_year >= y0 && arg0_year <= y1) {
        let cpi_interp = c0 + (c1 - c0) * ((arg0_year - y0) / (y1 - y0))
        return us_cpi_2000 / cpi_interp
      }
    }
    return 1
  }

  let trade_norm = arg0_cfg.trade_partner_norm || {}
  let iso_overrides = trade_norm.territory_iso_overrides || {}
  let euro_legacy = trade_norm.euro_legacy_factors || {}
  let wid_fx_min_year = trade_norm.wid_fx_min_year || {}

  let fx_sorted_by_iso = new Map()
  for (let [iso, rec] of Object.entries(wid_fx_cpi.countries || {})) {
    let pairs = Object.entries(rec.fx || {})
      .map(([arg0_y, arg1_v]) => [Number(arg0_y), Number(arg1_v)])
      .filter((arg0_p) => Number.isFinite(arg0_p[0]) && arg0_p[1] > 0)
      .sort((arg0_a, arg1_b) => arg0_a[0] - arg1_b[0])
    if (pairs.length > 0)
      fx_sorted_by_iso.set(iso, pairs)
  }

  let getWidFx = function (arg0_iso, arg1_year) {
    let min_yr = wid_fx_min_year[arg0_iso]
    if (min_yr && arg1_year < min_yr)
      return null
    let pairs = fx_sorted_by_iso.get(arg0_iso)
    if (!pairs || pairs.length === 0)
      return null
    let y_min = pairs[0][0]
    let y_max = pairs[pairs.length - 1][0]
    if (arg1_year < y_min || arg1_year > y_max)
      return null
    let raw_fx = null
    for (let i = 0; i < pairs.length; i++) {
      if (pairs[i][0] === arg1_year) {
        raw_fx = pairs[i][1]
        break
      }
      if (i > 0 && arg1_year < pairs[i][0]) {
        let [y0, f0] = pairs[i - 1]
        let [y1, f1] = pairs[i]
        raw_fx = f0 + (f1 - f0) * ((arg1_year - y0) / (y1 - y0))
        break
      }
    }
    if (!raw_fx || raw_fx <= 0)
      return null

    let anchor_fx = wid_fx_cpi.countries?.[arg0_iso]?.fx?.['2000'] || pairs[pairs.length - 1][1]
    if (arg1_year <= 1995 && anchor_fx > 0 && raw_fx < anchor_fx * 1e-3 && !(arg0_iso === 'GR' && arg1_year >= 1948))
      return null

    let leg_rules = euro_legacy[arg0_iso] || []
    for (let i = 0; i < leg_rules.length; i++) {
      let r = leg_rules[i]
      let ok_start = r.start === undefined || arg1_year >= r.start
      let ok_end = r.end === undefined || arg1_year <= r.end
      if (ok_start && ok_end) {
        raw_fx *= Number(r.factor)
        break
      }
    }
    return raw_fx
  }

  let resolveTerritoryIso = function (arg0_tid) {
    if (iso_overrides[arg0_tid])
      return iso_overrides[arg0_tid]
    let reg = arg2_reg_by_id.get(arg0_tid)
    if (reg?.iso2)
      return String(reg.iso2).toUpperCase()
    let eqs = reg?.spatial_equivalents || []
    for (let i = 0; i < eqs.length; i++) {
      if (String(eqs[i].id || '').startsWith('wid_'))
        return String(eqs[i].id).slice(4).toUpperCase()
    }
    let constits = reg?.constituent_wid_ids || []
    if (constits.length > 0 && String(constits[0]).startsWith('wid_'))
      return String(constits[0]).slice(4).toUpperCase()
    return null
  }

  let gdp_store = arg1_store.J_NATIONAL_ACCOUNTS?.gdp_fy2000 || {}
  let gdp_cache = new Map()
  let getWidGdpSorted = function (arg0_tid, arg1_iso) {
    let key = `${arg0_tid}|${arg1_iso || ''}`
    if (gdp_cache.has(key))
      return gdp_cache.get(key)
    let pts = gdp_store[arg0_tid]?.wid || (arg1_iso ? gdp_store[`wid_${arg1_iso.toLowerCase()}`]?.wid : null) || null
    let sorted = []
    if (Array.isArray(pts)) {
      for (let i = 0; i < pts.length; i++) {
        if (Number.isFinite(pts[i][0]) && Number.isFinite(pts[i][1]) && pts[i][1] > 0)
          sorted.push([Number(pts[i][0]), Number(pts[i][1])])
      }
      sorted.sort((arg0_a, arg1_b) => arg0_a[0] - arg1_b[0])
    }
    gdp_cache.set(key, sorted)
    return sorted
  }
  let getWidGdpAtYear = function (arg0_tid, arg1_iso, arg2_year) {
    let sorted = getWidGdpSorted(arg0_tid, arg1_iso)
    if (sorted.length === 0)
      return null
    if (arg2_year < sorted[0][0])
      return (sorted[0][0] - arg2_year) <= 15 ? sorted[0][1] : null
    if (arg2_year > sorted[sorted.length - 1][0])
      return (arg2_year - sorted[sorted.length - 1][0]) <= 15 ? sorted[sorted.length - 1][1] : null
    for (let i = 0; i < sorted.length; i++) {
      if (sorted[i][0] === arg2_year)
        return sorted[i][1]
      if (i > 0 && arg2_year < sorted[i][0]) {
        let [y0, g0] = sorted[i - 1]
        let [y1, g1] = sorted[i]
        if ((y1 - y0) <= 20)
          return g0 + (g1 - g0) * ((arg2_year - y0) / (y1 - y0))
        return (arg2_year - y0) <= (y1 - arg2_year)
          ? ((arg2_year - y0) <= 15 ? g0 : null)
          : ((y1 - arg2_year) <= 15 ? g1 : null)
      }
    }
    return null
  }

  let isMacroSane = function (arg0_bk, arg1_ik, arg2_val, arg3_gdp_yr, arg4_is_entrepot) {
    let val = arg2_val
    let g = arg3_gdp_yr
    if (!Number.isFinite(val))
      return false
    if (arg0_bk === 'J_NATIONAL_ACCOUNTS') {
      if (arg1_ik === 'gdp_fy2000' || arg1_ik === 'nni_fy2000')
        return val >= 0 && val <= 3e13 && (!g || (val <= g * 5.0 && val >= g * 0.05))
      if (arg1_ik === 'stocks_raw')
        return Math.abs(val) <= 5e12 && (!g || Math.abs(val) <= g * 0.8)
      if (arg1_ik === 'gfcf_raw')
        return val >= 0 && val <= 1.5e13 && (!g || (val <= g * 1.5 && val >= g * 0.005))
      return val >= 0 && val <= 1.5e13 && (!g || val <= g * 1.5)
    }
    if (arg0_bk === 'G_GOV_REVENUE')
      return val >= 0 && val <= 1e13 && (!g || val <= g * 2.5)
    if (arg0_bk === 'G_GOV_EXPENDITURE')
      return val >= 0 && val <= 1.2e13 && (!g || val <= g * 3.5)
    if (arg0_bk === 'E_TRADE_TOTALS') {
      let mult = arg4_is_entrepot ? 5.0 : 3.5
      return val >= 0 && val <= 5e12 && (!g || val <= g * mult)
    }
    if (arg0_bk === 'J_BALANCE_OF_PAYMENTS')
      return Math.abs(val) <= 5e12 && (!g || Math.abs(val) <= g * 3.0)
    return true
  }

  //Return statement
  return {
    getUsCpiRatioTo2000: getUsCpiRatioTo2000,
    getWidFx: getWidFx,
    getWidGdpAtYear: getWidGdpAtYear,
    isMacroSane: isMacroSane,
    resolveTerritoryIso: resolveTerritoryIso,
  }
}


/**
 * Converts monetary BR Mitchell series in National Accounts, Fiscal, Trade Totals, and Balance of Payments
 * into genuine FY$2000 USD using shared WID FX + CPI context, tagging non-FX historical LCU points cleanly.
 *
 * @param {object} arg0_store
 * @param {object} arg1_fx_ctx
 *
 * @returns {void}
 */
function normaliseMonetaryBrmTablesToFy2000Usd (arg0_store, arg1_fx_ctx) {
  let converted_count = 0
  let dropped_macro = 0
  let tagged_unconverted = 0

  MONETARY_FY2000_TABLES.forEach((arg0_bk) => {
    let tbl_slot = arg0_store[arg0_bk]
    if (!tbl_slot)
      return
    let ind_keys = Object.keys(tbl_slot)
    for (let i_idx = 0; i_idx < ind_keys.length; i_idx++) {
      let ik = ind_keys[i_idx]
      let tid_map = tbl_slot[ik]
      for (let tid of Object.keys(tid_map)) {
        let arr = tid_map[tid]?.br_mitchell
        if (!Array.isArray(arr) || arr.length === 0)
          continue
        let iso = arg1_fx_ctx.resolveTerritoryIso(tid)
        let is_ent = ['SG', 'HK', 'NL', 'BE'].includes(String(iso || ''))
        let next_arr = []
        let tryCalibrateJ1Scale = function (arg0_cand, arg1_gdp_yr) {
          if (arg1_fx_ctx.isMacroSane(arg0_bk, ik, arg0_cand, arg1_gdp_yr, is_ent))
            return arg0_cand
          if (arg0_bk === 'J_NATIONAL_ACCOUNTS' && arg1_gdp_yr > 0 && (ik === 'gdp_fy2000' || ik === 'nni_fy2000' || ik === 'gfcf_raw')) {
            let mult_factors = [1e3, 1e6, 1e9, 1e-3]
            let min_m = ik === 'gfcf_raw' ? 0.02 : 0.2
            let max_m = ik === 'gfcf_raw' ? 0.8 : 3.0
            for (let mf = 0; mf < mult_factors.length; mf++) {
              let scaled_c = arg0_cand * mult_factors[mf]
              if (scaled_c >= arg1_gdp_yr * min_m && scaled_c <= arg1_gdp_yr * max_m && arg1_fx_ctx.isMacroSane(arg0_bk, ik, scaled_c, arg1_gdp_yr, is_ent))
                return scaled_c
            }
          }
          return null
        }

        for (let k = 0; k < arr.length; k++) {
          let pt = arr[k]
          let yr = Number(pt[0])
          let val = Number(pt[1])
          let raw_tag = String(pt[3] || 'lcu_nominal')
          if (!Number.isFinite(yr) || !Number.isFinite(val))
            continue
          if (raw_tag === 'lcu_constant') {
            pt[3] = 'lcu_unconverted'
            tagged_unconverted++
            next_arr.push(pt)
            continue
          }
          let cpi_u = arg1_fx_ctx.getUsCpiRatioTo2000(yr)
          let gdp_yr = arg1_fx_ctx.getWidGdpAtYear(tid, iso, yr)

          if (raw_tag === 'usd_nominal') {
            let cand = tryCalibrateJ1Scale(val * cpi_u, gdp_yr)
            if (cand !== null) {
              pt[1] = cand
              pt[3] = 'fy2000_usd'
              converted_count++
              next_arr.push(pt)
            } else {
              dropped_macro++
            }
          } else if (raw_tag === 'fy2000_usd') {
            if (arg1_fx_ctx.isMacroSane(arg0_bk, ik, val, gdp_yr, is_ent))
              next_arr.push(pt)
            else
              dropped_macro++
          } else {
            let fx = iso ? arg1_fx_ctx.getWidFx(iso, yr) : null
            if (fx && fx > 0) {
              let raw_cand = (val / fx) * cpi_u
              let cand = tryCalibrateJ1Scale(raw_cand, gdp_yr)
              if (cand !== null && !(Math.abs(val) >= 1e5 && Math.abs(cand) < 1000)) {
                pt[1] = cand
                pt[3] = 'fy2000_usd'
                converted_count++
                next_arr.push(pt)
              } else {
                dropped_macro++
              }
            } else {
              pt[3] = 'lcu_unconverted'
              tagged_unconverted++
              next_arr.push(pt)
            }
          }
        }
        if (arg0_bk === 'J_NATIONAL_ACCOUNTS' && next_arr.length >= 3) {
          next_arr.sort((arg0_a, arg1_b) => arg0_a[0] - arg1_b[0])
          let usd_indices = []
          for (let k = 0; k < next_arr.length; k++) {
            if (next_arr[k][3] === 'fy2000_usd')
              usd_indices.push(k)
          }
          let drop_idx_set = new Set()
          for (let u = 1; u < usd_indices.length - 1; u++) {
            let p_pt = next_arr[usd_indices[u - 1]]
            let c_pt = next_arr[usd_indices[u]]
            let n_pt = next_arr[usd_indices[u + 1]]
            if ((n_pt[0] - p_pt[0]) > 10 || p_pt[1] <= 0 || c_pt[1] <= 0 || n_pt[1] <= 0)
              continue
            let adj_min = Math.min(p_pt[1], n_pt[1])
            let adj_max = Math.max(p_pt[1], n_pt[1])
            let adj_ratio = adj_max / adj_min
            if (adj_ratio <= 2.5 && (c_pt[1] / adj_max >= 10 || c_pt[1] / adj_min <= 0.1)) {
              drop_idx_set.add(usd_indices[u])
              dropped_macro++
            }
          }
          if (drop_idx_set.size > 0)
            next_arr = next_arr.filter((arg0_p, arg1_idx) => !drop_idx_set.has(arg1_idx))
        }
        tid_map[tid].br_mitchell = next_arr
      }
    }
  })

  console.log(`[Stage E] Normalised monetary BRM tables to FY$2000 USD (${converted_count} converted, ${tagged_unconverted} tagged historical LCU for splice, ${dropped_macro} macro-outliers pruned).`)
}


/**
 * Converts BR Mitchell E_TRADE_PARTNERS series from scaled LCU / nominal USD into genuine FY$2000 USD
 * using verified WID market FX + Euro legacy factors (guarded against hyperinflation) and bilateral mirror-trade calibration.
 *
 * @param {object} arg0_store
 * @param {Map<string, any>} arg1_reg_by_id
 * @param {object} arg2_cfg
 * @param {object} [arg3_fx_ctx]
 *
 * @returns {void}
 */
function normaliseTradePartnersToFy2000Usd (arg0_store, arg1_reg_by_id, arg2_cfg, arg3_fx_ctx) {
  let e2 = arg0_store.E_TRADE_PARTNERS
  if (!e2)
    return

  let fx_ctx = arg3_fx_ctx || loadWidFxCpiContext(arg2_cfg, arg0_store, arg1_reg_by_id)
  let getUsCpiRatioTo2000 = fx_ctx.getUsCpiRatioTo2000
  let getWidFx = fx_ctx.getWidFx
  let getWidGdpAtYear = fx_ctx.getWidGdpAtYear
  let resolveTerritoryIso = fx_ctx.resolveTerritoryIso

  let trade_norm = arg2_cfg.trade_partner_norm || {}
  let partner_to_tids = trade_norm.partner_to_territory_ids || {}
  let tid_to_slugs = new Map()
  for (let [slug, tid_list] of Object.entries(partner_to_tids)) {
    for (let i = 0; i < tid_list.length; i++) {
      let t = tid_list[i]
      if (!tid_to_slugs.has(t))
        tid_to_slugs.set(t, [])
      tid_to_slugs.get(t).push(slug)
    }
  }

  //Pass 1: Direct USD + verified WID FX (weighted median verified factor per territory-year stored in mirror index)
  let verified_factors = new Map() // tid -> array of { yr, factor, cpi_u, unit }
  let mirror_obs = new Map() // `${tid}|${partner_slug}|${dir}` -> Map<year, fy2000>
  let pending_records = []

  let ind_keys = Object.keys(e2)
  for (let i_idx = 0; i_idx < ind_keys.length; i_idx++) {
    let ik = ind_keys[i_idx]
    let m_ik = ik.match(/^partner_(.+)_(exports|imports)$/)
    if (!m_ik)
      continue
    let partner_slug = m_ik[1]
    let dir = m_ik[2]
    let tid_map = e2[ik]
    let tids = Object.keys(tid_map)

    for (let t_idx = 0; t_idx < tids.length; t_idx++) {
      let tid = tids[t_idx]
      let arr = tid_map[tid]?.br_mitchell
      if (!Array.isArray(arr) || arr.length === 0)
        continue
      let iso = resolveTerritoryIso(tid)
      let is_entrepot = ['SG', 'HK', 'NL', 'BE'].includes(String(iso || ''))
      let gdp_mult = is_entrepot ? 2.5 : 1.5

      for (let p_idx = 0; p_idx < arr.length; p_idx++) {
        let pt = arr[p_idx]
        let yr = Number(pt[0])
        let val = Number(pt[1])
        let raw_val = Number(pt[2] ?? val)
        let raw_tag = String(pt[3] || 'lcu_nominal')
        if (!Number.isFinite(yr) || !Number.isFinite(val) || val < 0)
          continue

        let cpi_u = getUsCpiRatioTo2000(yr)
        let fy2000 = null
        let gdp_yr = getWidGdpAtYear(tid, iso, yr)

        if (raw_tag === 'usd_nominal') {
          let cand = val * cpi_u
          if ((!gdp_yr || cand <= gdp_yr * gdp_mult) && !(yr < 1995 && cand > 1e12)) {
            fy2000 = cand
          } else {
            pt[1] = NaN
            continue
          }
        } else if (iso) {
          let fx = getWidFx(iso, yr)
          if (fx && fx > 0) {
            let cand = (val / fx) * cpi_u
            if ((!gdp_yr || cand <= gdp_yr * gdp_mult) && !(yr < 1995 && cand > 1e12) && !(val >= 1e5 && cand < 1000))
              fy2000 = cand
          }
        }

        if (fy2000 !== null && Number.isFinite(fy2000)) {
          pt[1] = fy2000
          pt[3] = raw_tag === 'usd_nominal' ? 'fy2000_usd' : 'fy2000_usd'
          if (val > 0) {
            if (!verified_factors.has(tid))
              verified_factors.set(tid, [])
            verified_factors.get(tid).push({ cpi_u: cpi_u, factor: fy2000 / val, tag: raw_tag, yr: yr })
          }
          let m_key = `${tid}|${partner_slug}|${dir}`
          if (!mirror_obs.has(m_key))
            mirror_obs.set(m_key, new Map())
          mirror_obs.get(m_key).set(yr, fy2000)
        } else {
          pending_records.push({ gdp_yr: gdp_yr, iso: iso, partner_slug: partner_slug, dir: dir, pt: pt, raw_tag: raw_tag, tid: tid, val: val, yr: yr })
        }
      }
    }
  }

  //Helper: median of numeric array
  let medianVal = function (arg0_arr) {
    if (!arg0_arr || arg0_arr.length === 0)
      return null
    let sorted = [...arg0_arr].sort((arg0_a, arg1_b) => arg0_a - arg1_b)
    return sorted[Math.floor(sorted.length / 2)]
  }

  //Pass 2: Bilateral mirror-trade calibration for LCU periods lacking verified WID FX
  let mirror_factor_by_tid_yr = new Map()
  let pending_by_tid_yr = new Map()
  for (let i = 0; i < pending_records.length; i++) {
    let rec = pending_records[i]
    let k = `${rec.tid}|${rec.yr}`
    if (!pending_by_tid_yr.has(k))
      pending_by_tid_yr.set(k, [])
    pending_by_tid_yr.get(k).push(rec)
  }

  pending_by_tid_yr.forEach((arg0_recs, arg1_key) => {
    let [tid, yr_str] = arg1_key.split('|')
    let yr = Number(yr_str)
    let own_slugs = tid_to_slugs.get(tid) || []
    let ratios_exact = []
    let ratios_win = []

    for (let i = 0; i < arg0_recs.length; i++) {
      let rec = arg0_recs[i]
      if (!(rec.val > 0))
        continue
      let partner_tids = partner_to_tids[rec.partner_slug] || []
      let opp_dir = rec.dir === 'exports' ? 'imports' : 'exports'

      for (let pt_idx = 0; pt_idx < partner_tids.length; pt_idx++) {
        let p_tid = partner_tids[pt_idx]
        for (let s_idx = 0; s_idx < own_slugs.length; s_idx++) {
          let m_map = mirror_obs.get(`${p_tid}|${own_slugs[s_idx]}|${opp_dir}`)
          if (!m_map)
            continue
          if (m_map.has(yr)) {
            let r = m_map.get(yr) / rec.val
            if (Number.isFinite(r) && r > 0)
              ratios_exact.push(r)
          } else {
            for (let d = 1; d <= 3; d++) {
              let mv = m_map.get(yr - d) ?? m_map.get(yr + d)
              if (mv !== undefined) {
                let r = mv / rec.val
                if (Number.isFinite(r) && r > 0)
                  ratios_win.push(r)
                break
              }
            }
          }
        }
      }
    }

    let chosen = ratios_exact.length > 0 ? medianVal(ratios_exact) : medianVal(ratios_win)
    if (chosen !== null && chosen > 0)
      mirror_factor_by_tid_yr.set(arg1_key, chosen)
  })

  //Resolve pending points using bilateral mirror factor (with nearest-verified fallback)
  let converted_pass2 = 0
  let dropped_unconverted = 0
  for (let i = 0; i < pending_records.length; i++) {
    let rec = pending_records[i]
    let factor = mirror_factor_by_tid_yr.get(`${rec.tid}|${rec.yr}`)
    if (!factor) {
      //Check nearby years (+/-3 yrs) within same territory if local ratio didn't cross a >5x jump
      let cand_factors = []
      for (let d = 1; d <= 3; d++) {
        let f_prev = mirror_factor_by_tid_yr.get(`${rec.tid}|${rec.yr - d}`)
        let f_next = mirror_factor_by_tid_yr.get(`${rec.tid}|${rec.yr + d}`)
        if (f_prev) cand_factors.push(f_prev)
        if (f_next) cand_factors.push(f_next)
      }
      if (cand_factors.length > 0)
        factor = medianVal(cand_factors)
    }
    if (!factor) {
      let vf_list = (verified_factors.get(rec.tid) || []).filter((arg0_v) => arg0_v.tag === rec.raw_tag && arg0_v.yr < 1994)
      if (vf_list.length > 0) {
        let best_vf = vf_list[0]
        let best_d = Math.abs(best_vf.yr - rec.yr)
        for (let x = 1; x < vf_list.length; x++) {
          let d = Math.abs(vf_list[x].yr - rec.yr)
          if (d < best_d) {
            best_d = d
            best_vf = vf_list[x]
          }
        }
        let cpi_u = getUsCpiRatioTo2000(rec.yr)
        factor = best_vf.factor * (cpi_u / (best_vf.cpi_u || 1))
      }
    }

    if (factor && Number.isFinite(factor) && factor > 0) {
      let cand_p2 = rec.val * factor
      let is_entrepot = ['SG', 'HK', 'NL', 'BE'].includes(String(rec.iso || ''))
      let gdp_mult = is_entrepot ? 2.5 : 1.5
      if ((!(rec.gdp_yr > 0 && cand_p2 > rec.gdp_yr * gdp_mult)) && !(rec.yr < 1995 && cand_p2 > 1e12)) {
        rec.pt[1] = cand_p2
        rec.pt[3] = 'fy2000_usd'
        converted_pass2++
      } else {
        rec.pt[1] = NaN
        dropped_unconverted++
      }
    } else {
      rec.pt[1] = NaN
      dropped_unconverted++
    }
  }

  //Prune NaN points and any surviving post-conversion isolated single-year >= 15x interior spikes
  for (let i_idx = 0; i_idx < ind_keys.length; i_idx++) {
    let ik = ind_keys[i_idx]
    let tid_map = e2[ik]
    for (let tid of Object.keys(tid_map)) {
      let arr = tid_map[tid]?.br_mitchell
      if (!Array.isArray(arr))
        continue
      let finite_arr = arr
        .filter((arg0_p) => Number.isFinite(arg0_p[1]))
        .sort((arg0_a, arg1_b) => arg0_a[0] - arg1_b[0])
      let cleaned_arr = []
      for (let k = 0; k < finite_arr.length; k++) {
        let curr_pt = finite_arr[k]
        let prev_pt = k > 0 ? finite_arr[k - 1] : null
        let next_pt = k + 1 < finite_arr.length ? finite_arr[k + 1] : null
        let is_post_spike = false
        if (prev_pt && next_pt && curr_pt[1] > 0 && prev_pt[1] > 0 && next_pt[1] > 0 && (next_pt[0] - prev_pt[0]) <= 6) {
          let adj_ratio = Math.max(prev_pt[1] / next_pt[1], next_pt[1] / prev_pt[1])
          let spike_ratio = curr_pt[1] / Math.max(prev_pt[1], next_pt[1])
          if (adj_ratio <= 3.0 && spike_ratio >= 15.0)
            is_post_spike = true
        }
        if (!is_post_spike)
          cleaned_arr.push(curr_pt)
      }
      tid_map[tid].br_mitchell = cleaned_arr
      if (tid_map[tid].br_mitchell.length === 0)
        delete tid_map[tid]
    }
    if (Object.keys(tid_map).length === 0)
      delete e2[ik]
  }

  console.log(`[Stage E] Normalised E_TRADE_PARTNERS to FY$2000 USD (${converted_pass2} mirror-calibrated, ${dropped_unconverted} dropped).`)
}


/**
 * Computes anchored ratio-spliced harmonised composite series linking WID, BR Mitchell, and GC across spatial equivalents
 * and composite historical constituent masks, stopping backward splicing at currency breaks and enforcing macro bounds.
 *
 * @param {object} arg0_store
 * @param {Map<string, any>} arg1_reg_by_id
 * @param {object} arg2_fx_ctx
 *
 * @returns {void}
 */
function buildHarmonisedSeriesWithMasks (arg0_store, arg1_reg_by_id, arg2_fx_ctx) {
  let all_brm_polities = []
  arg1_reg_by_id.forEach((arg0_tr) => {
    if (
      arg0_tr.corpus === 'brm' &&
      (!arg0_tr.data_territory_id || arg0_tr.data_territory_id === arg0_tr.id) &&
      !arg0_tr.id.includes('__clip_') &&
      (arg0_tr.is_polity_envelope || arg0_tr.granularity === 'country')
    )
      all_brm_polities.push(arg0_tr)
  })

  let checkBounds = function (arg0_bk, arg1_ik, arg2_tid, arg3_yr, arg4_val) {
    if (!Number.isFinite(arg4_val))
      return false
    if (arg0_bk === 'J_SECTOR_ORIGIN')
      return arg4_val >= 0 && arg4_val <= 105
    if (arg0_bk === 'A_MIDYEAR_POP' && arg1_ik === 'population_total')
      return arg4_val >= 0 && arg4_val <= 2e9
    if (arg0_bk === 'B_UNEMPLOYMENT' && arg1_ik === 'b2_unemp_pct')
      return arg4_val >= 0 && arg4_val <= 100
    if (MONETARY_FY2000_TABLES.has(arg0_bk) && arg2_fx_ctx) {
      let iso = arg2_fx_ctx.resolveTerritoryIso(arg2_tid)
      let is_ent = ['SG', 'HK', 'NL', 'BE'].includes(String(iso || ''))
      let gdp_yr = arg2_fx_ctx.getWidGdpAtYear(arg2_tid, iso, arg3_yr)
      return arg2_fx_ctx.isMacroSane(arg0_bk, arg1_ik, arg4_val, gdp_yr, is_ent)
    }
    return true
  }

  let all_buckets = Object.keys(arg0_store)
  for (let b_idx = 0; b_idx < all_buckets.length; b_idx++) {
    let bk = all_buckets[b_idx]
    let is_harm = HARMONISABLE_TABLES.has(bk)
    let is_monetary_tbl = MONETARY_FY2000_TABLES.has(bk)
    let ind_keys = Object.keys(arg0_store[bk])

    for (let i_idx = 0; i_idx < ind_keys.length; i_idx++) {
      let ik = ind_keys[i_idx]
      let tid_map = arg0_store[bk][ik]
      let is_extensive = EXTENSIVE_HARMONISABLE_INDICATORS.has(ik)

      //Ensure BR Mitchell polities with equivalent/constituent WID data receive a harmonised entry
      if (is_harm) {
        for (let b = 0; b < all_brm_polities.length; b++) {
          let tr = all_brm_polities[b]
          if (tid_map[tr.id])
            continue
          let has_equiv = (tr.spatial_equivalents || []).some((arg0_eq) => Boolean(tid_map[arg0_eq.id]))
          let has_constit = is_extensive && (tr.constituent_wid_ids || []).some((arg0_cid) => Boolean(tid_map[arg0_cid]?.wid?.length))
          if (has_equiv || has_constit)
            tid_map[tr.id] = {}
        }
      }

      let tid_list = Object.keys(tid_map)
      for (let t_idx = 0; t_idx < tid_list.length; t_idx++) {
        let tid = tid_list[t_idx]
        let src_map = tid_map[tid]
        let reg = arg1_reg_by_id.get(tid)
        let equivs = reg?.spatial_equivalents || []
        let env = (reg?.is_historical && Array.isArray(reg?.effective_envelope)) ? reg.effective_envelope : null
        let inEnv = function (arg0_y) {
          if (!env || env.length === 0)
            return true
          if (Array.isArray(env[0])) {
            for (let k = 0; k < env.length; k++) {
              let seg = env[k]
              if (Array.isArray(seg) && seg.length === 2 && arg0_y >= Number(seg[0]) && arg0_y <= Number(seg[1]))
                return true
            }
            return false
          }
          return arg0_y >= Number(env[0]) && arg0_y <= Number(env[1])
        }

        let own_pts = new Map()
        let gc_arr = (src_map.global_collaboratory || []).filter((arg0_p) => inEnv(arg0_p[0]))
        let brm_arr = (src_map.br_mitchell || []).filter((arg0_p) => inEnv(arg0_p[0]))
        let wid_arr = (src_map.wid || []).filter((arg0_p) => inEnv(arg0_p[0]))

        if (is_harm && (equivs.length > 0 || (reg?.corpus === 'brm' && is_extensive && (reg?.constituent_wid_ids?.length || 0) > 0))) {
          let peer_wid = wid_arr.map((arg0_p) => [...arg0_p, tid])
          let peer_brm = brm_arr.map((arg0_p) => [...arg0_p, tid])
          let peer_gc = gc_arr.map((arg0_p) => [...arg0_p, tid])

          for (let e = 0; e < equivs.length; e++) {
            let eq = equivs[e]
            let eq_slot = tid_map[eq.id]
            if (!eq_slot)
              continue
            if (peer_wid.length === 0 && eq_slot.wid)
              peer_wid = eq_slot.wid.filter((arg0_p) => inEnv(arg0_p[0])).map((arg0_p) => [...arg0_p, eq.id])
            if (peer_brm.length === 0 && eq_slot.br_mitchell)
              peer_brm = eq_slot.br_mitchell.filter((arg0_p) => inEnv(arg0_p[0])).map((arg0_p) => [...arg0_p, eq.id])
            if (peer_gc.length === 0 && eq_slot.global_collaboratory)
              peer_gc = eq_slot.global_collaboratory.filter((arg0_p) => inEnv(arg0_p[0])).map((arg0_p) => [...arg0_p, eq.id])
          }

          //Constituent WID aggregation for composite historical BR Mitchell polities (e.g. German East Africa, British India)
          if (peer_wid.length === 0 && reg?.corpus === 'brm' && is_extensive && Array.isArray(reg?.constituent_wid_ids) && reg.constituent_wid_ids.length > 0) {
            let sum_by_year = new Map()
            let raw_sum_by_year = new Map()
            let unit_by_year = new Map()
            for (let c = 0; c < reg.constituent_wid_ids.length; c++) {
              let c_id = reg.constituent_wid_ids[c]
              let c_wid = tid_map[c_id]?.wid
              if (!c_wid)
                continue
              for (let m = 0; m < c_wid.length; m++) {
                let pt = c_wid[m]
                if (!inEnv(pt[0]) || !Number.isFinite(pt[1]))
                  continue
                sum_by_year.set(pt[0], (sum_by_year.get(pt[0]) || 0) + pt[1])
                raw_sum_by_year.set(pt[0], (raw_sum_by_year.get(pt[0]) || 0) + (Number.isFinite(pt[2]) ? pt[2] : pt[1]))
                if (!unit_by_year.has(pt[0]) && pt[3])
                  unit_by_year.set(pt[0], pt[3])
              }
            }
            sum_by_year.forEach((arg0_v, arg1_y) => {
              peer_wid.push([arg1_y, arg0_v, raw_sum_by_year.get(arg1_y), unit_by_year.get(arg1_y) || 'harmonised', tid])
            })
            peer_wid.sort((arg0_a, arg1_b) => arg0_a[0] - arg1_b[0])
          }

          let emit_mask = reg?.corpus === 'brm' ? tid : null
          if (peer_wid.length > 0 && peer_brm.length > 0 && bk !== 'J_SECTOR_ORIGIN') {
            peer_wid.sort((arg0_a, arg1_b) => arg0_a[0] - arg1_b[0])
            peer_brm.sort((arg0_a, arg1_b) => arg0_a[0] - arg1_b[0])
            let min_wid_yr = peer_wid[0][0]
            let wid_by_y = new Map(peer_wid.map((arg0_p) => [arg0_p[0], arg0_p[1]]))
            let overlap_pairs = []
            for (let m = 0; m < peer_brm.length; m++) {
              let wv = wid_by_y.get(peer_brm[m][0])
              if (wv > 0 && peer_brm[m][1] > 0)
                overlap_pairs.push({ brm: peer_brm[m][1], ratio: wv / peer_brm[m][1], yr: peer_brm[m][0] })
            }

            if (overlap_pairs.length > 0) {
              let anchor_slice = overlap_pairs.slice(0, 5)
              let ratios_sorted = anchor_slice.map((arg0_o) => arg0_o.ratio).sort((arg0_a, arg1_b) => arg0_a - arg1_b)
              let anchor_spread = ratios_sorted[0] > 0 ? (ratios_sorted[ratios_sorted.length - 1] / ratios_sorted[0]) : 1
              let splice = (anchor_spread > 4.0) ? anchor_slice[0].ratio : ratios_sorted[Math.floor(ratios_sorted.length / 2)]

              //Walk backwards strictly from the earliest overlap anchor, stopping at currency-reform step breaks
              let pre_brm = peer_brm.filter((arg0_p) => arg0_p[0] < min_wid_yr).sort((arg0_a, arg1_b) => arg1_b[0] - arg0_a[0])
              let prev_brm_yr = anchor_slice[0].yr
              let prev_brm_val = anchor_slice[0].brm
              let step_limit = (is_monetary_tbl || bk === 'H_CONSUMER_PRICES') ? 5.0 : 20.0
              for (let m = 0; m < pre_brm.length; m++) {
                let p = pre_brm[m]
                if (prev_brm_val > 0 && p[1] > 0 && (prev_brm_yr - p[0]) <= 5) {
                  let step_ratio = prev_brm_val / p[1]
                  if (step_ratio > step_limit || step_ratio < (1 / step_limit))
                    break
                }
                let spliced_v = p[1] * splice
                if (!checkBounds(bk, ik, tid, p[0], spliced_v))
                  break
                own_pts.set(p[0], [p[0], spliced_v, 'harmonised', p[2], p[3], emit_mask || p[4]])
                prev_brm_yr = p[0]
                prev_brm_val = p[1]
              }
            } else {
              //No WID overlap: keep only BRM points already converted to target unit
              for (let m = 0; m < peer_brm.length; m++) {
                let p = peer_brm[m]
                if (is_monetary_tbl && p[3] === 'lcu_unconverted')
                  continue
                if (!checkBounds(bk, ik, tid, p[0], p[1]))
                  continue
                own_pts.set(p[0], [p[0], p[1], 'harmonised', p[2], p[3], emit_mask || p[4]])
              }
            }
            for (let m = 0; m < peer_wid.length; m++) {
              let p = peer_wid[m]
              if (checkBounds(bk, ik, tid, p[0], p[1]))
                own_pts.set(p[0], [p[0], p[1], 'harmonised', p[2], p[3], emit_mask || p[4]])
            }
          } else {
            for (let m = 0; m < peer_gc.length; m++) {
              let p = peer_gc[m]
              if (checkBounds(bk, ik, tid, p[0], p[1]))
                own_pts.set(p[0], [p[0], p[1], 'harmonised', p[2], p[3], emit_mask || p[4]])
            }
            for (let m = 0; m < peer_brm.length; m++) {
              let p = peer_brm[m]
              if (is_monetary_tbl && p[3] === 'lcu_unconverted')
                continue
              if (checkBounds(bk, ik, tid, p[0], p[1]))
                own_pts.set(p[0], [p[0], p[1], 'harmonised', p[2], p[3], emit_mask || p[4]])
            }
            for (let m = 0; m < peer_wid.length; m++) {
              let p = peer_wid[m]
              if (checkBounds(bk, ik, tid, p[0], p[1]))
                own_pts.set(p[0], [p[0], p[1], 'harmonised', p[2], p[3], emit_mask || p[4]])
            }
          }
        } else {
          for (let m = 0; m < gc_arr.length; m++) {
            if (checkBounds(bk, ik, tid, gc_arr[m][0], gc_arr[m][1]))
              own_pts.set(gc_arr[m][0], [gc_arr[m][0], gc_arr[m][1], 'harmonised', gc_arr[m][2], gc_arr[m][3], tid])
          }
          for (let m = 0; m < brm_arr.length; m++) {
            if (is_monetary_tbl && brm_arr[m][3] === 'lcu_unconverted')
              continue
            if (checkBounds(bk, ik, tid, brm_arr[m][0], brm_arr[m][1]))
              own_pts.set(brm_arr[m][0], [brm_arr[m][0], brm_arr[m][1], 'harmonised', brm_arr[m][2], brm_arr[m][3], tid])
          }
          for (let m = 0; m < wid_arr.length; m++) {
            if (checkBounds(bk, ik, tid, wid_arr[m][0], wid_arr[m][1]))
              own_pts.set(wid_arr[m][0], [wid_arr[m][0], wid_arr[m][1], 'harmonised', wid_arr[m][2], wid_arr[m][3], tid])
          }
        }

        //Filter un-convertible raw LCU points out of monetary FY$2000 br_mitchell slices after harmonised splicing
        if (is_monetary_tbl && Array.isArray(src_map.br_mitchell)) {
          src_map.br_mitchell = src_map.br_mitchell.filter((arg0_p) => arg0_p[3] !== 'lcu_unconverted' && checkBounds(bk, ik, tid, arg0_p[0], arg0_p[1]))
          if (src_map.br_mitchell.length === 0)
            delete src_map.br_mitchell
        }

        if (own_pts.size > 0 && is_harm)
          src_map.harmonised = Array.from(own_pts.values()).sort((arg0_a, arg1_b) => arg0_a[0] - arg1_b[0])
      }
    }
  }
}


/**
 * Builds slices, authentic-mask bundles, and structured 12-section paginated catalog.
 *
 * @returns {{ bucket_count: number, slice_files: number, territory_files: number }}
 */
function runStageE () {
  let cfg = loadRsnaConfigs()
  let registry = JSON.parse(fs.readFileSync(path.join(cfg.geom_dir, 'territory_registry.json'), 'utf8'))
  let brm_stage = JSON.parse(fs.readFileSync(path.join(cfg.staging_dir, 'br_mitchell_aligned.json'), 'utf8'))
  let wid_stage = JSON.parse(fs.readFileSync(path.join(cfg.staging_dir, 'wid_aligned.json'), 'utf8'))
  let gc_stage = JSON.parse(fs.readFileSync(path.join(cfg.staging_dir, 'gc_aligned.json'), 'utf8'))

  //Clear stale slices & territory bundles before regenerating
  for (let dir of [cfg.slices_dir, path.join(cfg.output_root, 'territories')]) {
    if (fs.existsSync(dir)) {
      for (let f of fs.readdirSync(dir)) {
        if (f.endsWith('.json'))
          fs.unlinkSync(path.join(dir, f))
      }
    }
  }

  let store = {}
  let reg_by_id = new Map()
  let territory_meta = {}
  for (let i = 0; i < registry.territories.length; i++) {
    let tr = registry.territories[i]
    reg_by_id.set(tr.id, tr)
    territory_meta[tr.id] = tr
  }

  let ensureSlot = function (arg0_bucket, arg1_ind, arg2_tid, arg3_src) {
    if (!store[arg0_bucket]) store[arg0_bucket] = {}
    if (!store[arg0_bucket][arg1_ind]) store[arg0_bucket][arg1_ind] = {}
    if (!store[arg0_bucket][arg1_ind][arg2_tid]) store[arg0_bucket][arg1_ind][arg2_tid] = {}
    if (!store[arg0_bucket][arg1_ind][arg2_tid][arg3_src]) store[arg0_bucket][arg1_ind][arg2_tid][arg3_src] = []
    return store[arg0_bucket][arg1_ind][arg2_tid][arg3_src]
  }

  //1. Load WID -> wid_* masks
  let wid_entries = Object.entries(wid_stage.countries || {})
  for (let i = 0; i < wid_entries.length; i++) {
    let [iso2, buckets_obj] = wid_entries[i]
    let tid = registry.by_source_key.wid[iso2]
    if (!tid)
      continue
    let bucket_keys = Object.keys(buckets_obj)
    for (let b = 0; b < bucket_keys.length; b++) {
      let bk = bucket_keys[b]
      let ind_keys = Object.keys(buckets_obj[bk])
      for (let k = 0; k < ind_keys.length; k++) {
        let ik = ind_keys[k]
        let arr = ensureSlot(bk, ik, tid, 'wid')
        let src_arr = buckets_obj[bk][ik]
        for (let m = 0; m < src_arr.length; m++)
          arr.push(src_arr[m])
      }
    }
  }

  //2. Load BR Mitchell -> brm_* authentic masks
  let brm_entries = Object.entries(brm_stage.records_by_territory || {})
  for (let i = 0; i < brm_entries.length; i++) {
    let [raw_target, tables_obj] = brm_entries[i]
    let tid = registry.by_source_key.brm[raw_target]
    if (!tid)
      continue
    let tbl_keys = Object.keys(tables_obj)
    for (let t = 0; t < tbl_keys.length; t++) {
      let tk = tbl_keys[t]
      let ind_keys = Object.keys(tables_obj[tk])
      for (let k = 0; k < ind_keys.length; k++) {
        let ik = ind_keys[k]
        let arr = ensureSlot(tk, ik, tid, 'br_mitchell')
        let src_arr = tables_obj[tk][ik]
        for (let m = 0; m < src_arr.length; m++)
          arr.push(src_arr[m])
      }
    }
  }

  //3. Load Global Collaboratory -> gc_* authentic masks
  let gc_b1 = Object.entries(gc_stage.b1_b2_by_territory || {})
  for (let i = 0; i < gc_b1.length; i++) {
    let [raw_target, inds_obj] = gc_b1[i]
    let tid = registry.by_source_key.gc[raw_target]
    if (!tid)
      continue
    let ind_keys = Object.keys(inds_obj)
    for (let k = 0; k < ind_keys.length; k++) {
      let ik = ind_keys[k]
      let bucket = ik.startsWith('b2_') ? 'B_UNEMPLOYMENT' : 'B_ACTIVE_POP'
      let arr = ensureSlot(bucket, ik, tid, 'global_collaboratory')
      let src_arr = inds_obj[ik]
      for (let m = 0; m < src_arr.length; m++)
        arr.push(src_arr[m])
    }
  }

  let gc_sep = Object.entries(gc_stage.gc_buckets_by_territory || {})
  for (let i = 0; i < gc_sep.length; i++) {
    let [raw_target, buckets_obj] = gc_sep[i]
    let tid = registry.by_source_key.gc[raw_target]
    if (!tid)
      continue
    let bucket_keys = Object.keys(buckets_obj)
    for (let b = 0; b < bucket_keys.length; b++) {
      let bk = bucket_keys[b]
      let ind_keys = Object.keys(buckets_obj[bk])
      for (let k = 0; k < ind_keys.length; k++) {
        let ik = ind_keys[k]
        let arr = ensureSlot(bk, ik, tid, 'global_collaboratory')
        let src_arr = buckets_obj[bk][ik]
        for (let m = 0; m < src_arr.length; m++)
          arr.push(src_arr[m])
      }
    }
  }

  //4. Deduplicate chronological points per source
  let all_buckets = Object.keys(store).sort()
  for (let b_idx = 0; b_idx < all_buckets.length; b_idx++) {
    let bk = all_buckets[b_idx]
    let prune_single = PRUNE_SINGLE_TERR_TABLES.has(bk)
    let ind_keys = Object.keys(store[bk])

    for (let i_idx = 0; i_idx < ind_keys.length; i_idx++) {
      let ik = ind_keys[i_idx]
      let tid_map = store[bk][ik]
      let tid_list = Object.keys(tid_map)
      if (prune_single && tid_list.length < 2) {
        delete store[bk][ik]
        continue
      }
      for (let t_idx = 0; t_idx < tid_list.length; t_idx++) {
        let src_map = tid_map[tid_list[t_idx]]
        let src_names = Object.keys(src_map)
        for (let s_idx = 0; s_idx < src_names.length; s_idx++) {
          let sn = src_names[s_idx]
          let by_y = new Map()
          let sorted = src_map[sn].sort((arg0_a, arg1_b) => arg0_a[0] - arg1_b[0])
          for (let m = 0; m < sorted.length; m++)
            by_y.set(sorted[m][0], sorted[m])
          src_map[sn] = Array.from(by_y.values()).sort((arg0_a, arg1_b) => arg0_a[0] - arg1_b[0])
        }
      }
    }
  }

  //5. Convert E_TRADE_PARTNERS + monetary BRM tables to genuine FY$2000 USD, then build anchored harmonised composites
  let fx_ctx = loadWidFxCpiContext(cfg, store, reg_by_id)
  normaliseTradePartnersToFy2000Usd(store, reg_by_id, cfg, fx_ctx)
  normaliseMonetaryBrmTablesToFy2000Usd(store, fx_ctx)
  buildHarmonisedSeriesWithMasks(store, reg_by_id, fx_ctx)

  //6. Compute derived gdp_per_capita_fy2000 inside J_NATIONAL_ACCOUNTS
  let pop_tids = store.A_MIDYEAR_POP?.population_total || store.A_CENSUS_POP?.population_total || {}
  let gdp_tids = store.J_NATIONAL_ACCOUNTS?.gdp_fy2000 || {}
  let all_j_tids = Object.keys(gdp_tids)
  for (let i = 0; i < all_j_tids.length; i++) {
    let tid = all_j_tids[i]
    let g_harm = gdp_tids[tid]?.harmonised
    let p_harm = pop_tids[tid]?.harmonised || store.A_CENSUS_POP?.population_total?.[tid]?.harmonised
    if (g_harm && p_harm) {
      let pop_map = new Map(p_harm.map((arg0_p) => [arg0_p[0], arg0_p[1]]))
      let pc_pts = []
      for (let m = 0; m < g_harm.length; m++) {
        let pv = pop_map.get(g_harm[m][0])
        if (pv && pv > 0) {
          let pc_v = g_harm[m][1] / pv
          if (Number.isFinite(pc_v) && pc_v > 0 && pc_v <= 250000)
            pc_pts.push([g_harm[m][0], pc_v, 'harmonised', pc_v, 'fy2000_usd_per_cap', g_harm[m][5] || tid])
        }
      }
      if (pc_pts.length > 0) {
        let pc_arr = ensureSlot('J_NATIONAL_ACCOUNTS', 'gdp_per_capita_fy2000', tid, 'harmonised')
        for (let m = 0; m < pc_pts.length; m++)
          pc_arr.push(pc_pts[m])
      }
    }
  }

  //7. Emit slices, territory bundles, and rich paginated catalog
  let wid_meta_map = loadWidVarMetadata(cfg.wid_root)
  let bucket_meta = {}
  let catalog_groups = {
    'BR Mitchell National Accounts (A-J)': [],
    'Global Collaboratory (KNAW)': [],
    'World Inequality Database (WID)': [],
  }
  let indicator_meta = {}
  let section_names = cfg.indicator_labels?.sections || {}
  let sections_accum = {}
  let territory_ledgers = {}
  let unit_labels = cfg.indicator_labels?.units || {}
  let slice_count = 0

  let sorted_buckets = Object.keys(store).sort((arg0_a, arg1_b) => arg0_a.localeCompare(arg1_b))
  for (let b_idx = 0; b_idx < sorted_buckets.length; b_idx++) {
    let bk = sorted_buckets[b_idx]
    let sem_def = cfg.brm_volume_map?.tables?.[bk]
    let group_key = 'BR Mitchell National Accounts (A-J)'
    let bucket_name = (sem_def?.name || brm_stage.table_meta[bk]?.name || bk).replace(/\u2014/g, '-')
    let sec_id = sem_def?.section || bk.charAt(0).toUpperCase()
    let sec_name = section_names[sec_id] || 'National Accounts'
    let def_gran = sem_def?.default_granularity || 'country'

    if (bk.startsWith('GC_')) {
      group_key = 'Global Collaboratory (KNAW)'
      bucket_name = (cfg.gc_crosswalk.separate_buckets[bk]?.name || bk).replace(/\u2014/g, '-')
      sec_id = 'GC'
      sec_name = section_names[bk] || 'Global Collaboratory (Labour)'
    } else if (bk.startsWith('WID_')) {
      group_key = 'World Inequality Database (WID)'
      bucket_name = (cfg.wid_crosswalk.separate_buckets[bk]?.name || bk).replace(/\u2014/g, '-')
      sec_id = 'WID'
      sec_name = section_names[bk] || 'World Inequality Database (WID)'
    }

    let sorted_inds = Object.keys(store[bk]).sort((arg0_a, arg1_b) => arg0_a.localeCompare(arg1_b))
    if (sorted_inds.length === 0)
      continue

    let cat_indicators = []
    let slice_out = {}
    let tbl_sources = new Set()
    let tbl_min_yr = 9999
    let tbl_max_yr = -9999
    let tbl_tids = new Set()

    indicator_meta[bk] = {}

    for (let i_idx = 0; i_idx < sorted_inds.length; i_idx++) {
      let ik = sorted_inds[i_idx]
      let tid_map = store[bk][ik]
      let tid_list = Object.keys(tid_map).sort()
      if (tid_list.length === 0)
        continue

      let min_yr = 9999
      let max_yr = -9999
      let unit_sample = sem_def?.unit || 'raw'
      let ind_sources = new Set()
      slice_out[ik] = tid_map

      for (let t_idx = 0; t_idx < tid_list.length; t_idx++) {
        let tid = tid_list[t_idx]
        tbl_tids.add(tid)
        if (!territory_ledgers[tid])
          territory_ledgers[tid] = {}
        if (!territory_ledgers[tid][bk])
          territory_ledgers[tid][bk] = {}
        territory_ledgers[tid][bk][ik] = tid_map[tid]

        let src_entries = Object.entries(tid_map[tid])
        for (let s = 0; s < src_entries.length; s++) {
          let [sn, pts] = src_entries[s]
          if (sn !== 'harmonised') {
            ind_sources.add(sn)
            tbl_sources.add(sn)
          }
          for (let p = 0; p < pts.length; p++) {
            if (pts[p][0] < min_yr) min_yr = pts[p][0]
            if (pts[p][0] > max_yr) max_yr = pts[p][0]
          }
          if (pts.length > 0 && pts[0][pts[0].length - 1] && typeof pts[0][3] === 'string' && sn === 'wid') {
            unit_sample = pts[0][3]
          }
        }
      }

      if (min_yr < tbl_min_yr) tbl_min_yr = min_yr
      if (max_yr > tbl_max_yr) tbl_max_yr = max_yr

      let human_name = resolveHumanIndicatorName(bk, ik, cfg, wid_meta_map, bucket_name)
      let human_unit = formatUnitLabel(unit_sample, unit_labels)
      indicator_meta[bk][ik] = {
        name: human_name,
        sources: Array.from(ind_sources).sort(),
        unit: human_unit,
      }

      cat_indicators.push({
        id: ik,
        name: human_name,
        sources: Array.from(ind_sources).sort(),
        territory_count: tid_list.length,
        unit: human_unit,
        year_domain: min_yr <= max_yr ? [min_yr, max_yr] : [1800, 2025],
      })
    }

    cat_indicators.sort((arg0_a, arg1_b) => arg0_a.name.localeCompare(arg1_b.name))
    fs.writeFileSync(path.join(cfg.slices_dir, `${bk}.json`), JSON.stringify(slice_out))
    slice_count++

    let b_obj = {
      default_granularity: def_gran,
      id: bk,
      indicators: cat_indicators,
      name: bucket_name,
      section_id: sec_id,
      section_name: sec_name,
      sources: Array.from(tbl_sources).sort(),
      territory_count: tbl_tids.size,
      year_domain: tbl_min_yr <= tbl_max_yr ? [tbl_min_yr, tbl_max_yr] : [1800, 2025],
    }

    bucket_meta[bk] = {
      default_granularity: def_gran,
      id: bk,
      name: bucket_name,
      section_id: sec_id,
      section_name: sec_name,
      sources: b_obj.sources,
      year_domain: b_obj.year_domain,
    }
    catalog_groups[group_key].push(b_obj)

    if (!sections_accum[sec_id]) {
      sections_accum[sec_id] = {
        id: sec_id,
        name: sec_name,
        table_count: 0,
      }
    }
    sections_accum[sec_id].table_count++
  }

  let group_keys = Object.keys(catalog_groups)
  for (let g = 0; g < group_keys.length; g++)
    catalog_groups[group_keys[g]].sort((arg0_a, arg1_b) => arg0_a.name.localeCompare(arg1_b.name))

  let sec_order = ['J', 'A', 'B', 'C', 'D', 'E', 'F', 'G', 'H', 'I', 'WID', 'GC']
  let sections_list = sec_order
    .filter((arg0_s) => Boolean(sections_accum[arg0_s]))
    .map((arg0_s) => sections_accum[arg0_s])

  let territory_dir = path.join(cfg.output_root, 'territories')
  if (!fs.existsSync(territory_dir))
    fs.mkdirSync(territory_dir, { recursive: true })
  let ledger_ids = Object.keys(territory_ledgers)
  let coverage_by_tid = {}

  for (let i = 0; i < ledger_ids.length; i++) {
    let tid = ledger_ids[i]
    let buckets_obj = territory_ledgers[tid]
    let meta_base = territory_meta[tid] || { corpus: '', id: tid, name: tid }
    let own_src_key = meta_base.corpus === 'brm'
      ? 'br_mitchell'
      : (meta_base.corpus === 'gc' ? 'global_collaboratory' : 'wid')
    let min_yr = 9999
    let max_yr = -9999
    let own_min_yr = 9999
    let own_max_yr = -9999
    let brm_min_yr = 9999
    let brm_max_yr = -9999
    let b_keys = Object.keys(buckets_obj)
    for (let b = 0; b < b_keys.length; b++) {
      let inds = Object.values(buckets_obj[b_keys[b]])
      for (let k = 0; k < inds.length; k++) {
        let src_entries = Object.entries(inds[k])
        for (let s = 0; s < src_entries.length; s++) {
          let [sn, pts] = src_entries[s]
          for (let p = 0; p < pts.length; p++) {
            let y = pts[p][0]
            if (y < min_yr) min_yr = y
            if (y > max_yr) max_yr = y
            if (sn === own_src_key) {
              if (y < own_min_yr) own_min_yr = y
              if (y > own_max_yr) own_max_yr = y
            }
            if (sn === 'br_mitchell') {
              if (y < brm_min_yr) brm_min_yr = y
              if (y > brm_max_yr) brm_max_yr = y
            }
          }
        }
      }
    }
    let own_domain = own_min_yr <= own_max_yr ? [own_min_yr, own_max_yr] : null
    let domain = own_domain || (min_yr <= max_yr ? [min_yr, max_yr] : [1800, 2025])
    let has_brm_data = brm_min_yr <= brm_max_yr
    let brm_span = has_brm_data ? [brm_min_yr, brm_max_yr] : null
    coverage_by_tid[tid] = {
      brm_year_span: brm_span,
      bucket_count: b_keys.length,
      data_year_domain: domain,
      has_brm_data: has_brm_data,
      has_data: true,
      own_year_domain: own_domain,
    }
    let meta_out = {
      ...meta_base,
      brm_year_span: brm_span,
      bucket_count: b_keys.length,
      data_year_domain: domain,
      has_brm_data: has_brm_data,
      has_data: true,
      own_year_domain: own_domain,
    }
    fs.writeFileSync(
      path.join(territory_dir, `${tid}.json`),
      JSON.stringify({
        buckets: buckets_obj,
        meta: meta_out,
      })
    )
  }

  for (let i = 0; i < registry.territories.length; i++) {
    let tr = registry.territories[i]
    let data_id = tr.data_territory_id || tr.id
    let cov = coverage_by_tid[data_id] || coverage_by_tid[tr.id]
    tr.brm_year_span = cov ? cov.brm_year_span : null
    tr.bucket_count = cov ? cov.bucket_count : 0
    tr.data_year_domain = cov ? cov.data_year_domain : null
    tr.has_brm_data = cov ? cov.has_brm_data : false
    tr.has_data = Boolean(cov)
    tr.own_year_domain = cov ? cov.own_year_domain : null
  }
  fs.writeFileSync(path.join(cfg.geom_dir, 'territory_registry.json'), JSON.stringify(registry, null, 2))

  fs.writeFileSync(
    path.join(cfg.output_root, 'rsna_catalog.json'),
    JSON.stringify({
      bucket_meta: bucket_meta,
      generated_at: new Date().toISOString(),
      groups: catalog_groups,
      indicator_meta: indicator_meta,
      sections: sections_list,
      territory_count: registry.canonical_count,
    }, null, 2)
  )

  console.log(`[Stage E] Built rSNA store: ${sorted_buckets.length} semantic tables (${slice_count} slices), ${ledger_ids.length} authentic-mask territory bundles.`)
  runStageDLink()
  //Return statement
  return {
    bucket_count: sorted_buckets.length,
    slice_files: slice_count,
    territory_files: ledger_ids.length,
  }
}

if (require.main === module)
  runStageE()

module.exports = { runStageE: runStageE }
