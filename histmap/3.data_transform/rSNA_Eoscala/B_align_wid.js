'use strict'

let fs = require('fs')
let path = require('path')
let readline = require('readline')
let { loadRsnaConfigs, normaliseSlug } = require('./rsna_config')
let { runStageBRegions } = require('./B_wid_regional_fallbacks')

let ALLOWED_SUFFIXES = new Set(['999i', '996j', '992j'])
let DINA_PERCENTILES = new Set(['p0p100', 'p0p50', 'p50p90', 'p90p100', 'p99p100', 'p99.9p100'])

/**
 * Reads ISO2 country metadata from admin_modern/iso2_geocodes.csv.
 *
 * @param {string} arg0_admin_dir
 *
 * @returns {Map<string, { color: number[], iso2: string, name: string }>}
 */
function loadIso2Geocodes (arg0_admin_dir) {
  let fp = path.join(arg0_admin_dir, 'iso2_geocodes.csv')
  let map = new Map()
  if (!fs.existsSync(fp))
    return map

  let lines = fs.readFileSync(fp, 'utf8').split(/\r?\n/)
  for (let i = 1; i < lines.length; i++) {
    let parts = lines[i].split(';')
    if (parts.length < 4)
      continue
    let iso2 = parts[0].trim().toUpperCase()
    let name = parts[2].trim()
    let rgb_str = (parts[3] || '').trim()
    let rgb = rgb_str ? rgb_str.split(',').map((arg0_n) => parseInt(arg0_n.trim(), 10)) : []
    let has_rgb = rgb.length === 3 && !rgb.some(Number.isNaN)
    let has_children = (parts[4] || '').trim().length > 0
    if (iso2.length === 2 && iso2 !== 'AN' && iso2 !== 'ZZ' && (has_rgb || has_children))
      map.set(iso2, { color: has_rgb ? rgb : null, iso2: iso2, name: name })
  }

  //Return statement
  return map
}

/**
 * Classifies a 6-character WID variable code into either BR Mitchell harmonised or a separate WID_* bucket.
 *
 * @param {string} arg0_var6
 * @param {object} arg1_crosswalk
 *
 * @returns {{ bucket: string, indicator: string, monetary: boolean } | null}
 */
function classifyWidVariable (arg0_var6, arg1_crosswalk) {
  let v6 = arg0_var6
  let brm_entry = arg1_crosswalk.br_mitchell_aligned[v6]
  if (brm_entry) {
    return {
      bucket: brm_entry.target_section,
      indicator: brm_entry.indicator,
      monetary: Boolean(brm_entry.monetary),
    }
  }

  let sep_entries = Object.values(arg1_crosswalk.separate_buckets || {})
  for (let i = 0; i < sep_entries.length; i++) {
    let sb = sep_entries[i]
    let re = new RegExp(sb.prefix_regex)
    if (re.test(v6)) {
      return {
        bucket: sb.id,
        indicator: v6,
        monetary: sb.id === 'WID_WEALTH' && v6.startsWith('m'),
      }
    }
  }

  //Return statement
  return null
}

/**
 * Stage B: Streams all WID_data_*.csv files independently, normalises LCU -> FY$2000 USD,
 * and routes variables between BR Mitchell sections and dedicated WID_* source buckets.
 *
 * @returns {Promise<{ country_count: number, point_count: number }>}
 */
async function runStageB () {
  let cfg = loadRsnaConfigs()
  let iso2_map = loadIso2Geocodes(cfg.admin_modern_root)
  let wid_files = fs.readdirSync(cfg.wid_root).filter((arg0_f) => /^WID_data_[A-Z]{2}\.csv$/i.test(arg0_f)).sort()

  //Pre-load US CPI deflator index (`inyixx999i`) so all latest-base-year LCU series deflate cleanly to FY$2000 USD
  let us_cpi_by_year = new Map()
  let us_path = path.join(cfg.wid_root, 'WID_data_US.csv')
  if (fs.existsSync(us_path)) {
    let us_lines = fs.readFileSync(us_path, 'utf8').split(/\r?\n/)
    for (let u = 1; u < us_lines.length; u++) {
      let line = us_lines[u]
      if (!line)
        continue
      let parts = line.split(';')
      if (parts.length >= 5 && parts[1] === 'inyixx999i' && parts[2] === 'p0p100') {
        let yr = parseInt(parts[3], 10)
        let val = parseFloat(parts[4])
        if (Number.isFinite(yr) && Number.isFinite(val) && val > 0)
          us_cpi_by_year.set(yr, val)
      }
    }
  }
  let us_cpi_2000 = us_cpi_by_year.get(2000) || 0.5637990236282349

  let data_by_iso2 = {}
  let fx_cpi_by_iso2 = {}
  let total_points = 0

  for (let f_idx = 0; f_idx < wid_files.length; f_idx++) {
    let fname = wid_files[f_idx]
    let iso2 = fname.slice(9, 11).toUpperCase()
    if (!iso2_map.has(iso2))
      continue

    let cpi_by_year = new Map()
    let fx_by_year = new Map()
    let ppp_by_year = new Map()
    let raw_kept = []

    let rl = readline.createInterface({
      crlfDelay: Infinity,
      input: fs.createReadStream(path.join(cfg.wid_root, fname), 'utf8'),
    })

    let is_header = true
    for await (let line of rl) {
      if (is_header) {
        is_header = false
        continue
      }
      if (!line)
        continue
      let p1 = line.indexOf(';')
      let p2 = line.indexOf(';', p1 + 1)
      let p3 = line.indexOf(';', p2 + 1)
      let p4 = line.indexOf(';', p3 + 1)
      let p5 = line.indexOf(';', p4 + 1)
      if (p5 === -1)
        continue

      let variable = line.slice(p1 + 1, p2)
      let percentile = line.slice(p2 + 1, p3)
      let yr = parseInt(line.slice(p3 + 1, p4), 10)
      let val = parseFloat(line.slice(p4 + 1, p5))
      if (!Number.isFinite(yr) || !Number.isFinite(val))
        continue

      if (variable === 'xlcusp999i' && val > 0)
        ppp_by_year.set(yr, val)
      else if (variable === 'xlcusx999i' && val > 0)
        fx_by_year.set(yr, val)
      else if (variable === 'inyixx999i' && val > 0)
        cpi_by_year.set(yr, val)

      if (variable.length < 10)
        continue
      let v6 = variable.slice(0, 6)
      let suffix = variable.slice(6, 10)
      if (!ALLOWED_SUFFIXES.has(suffix))
        continue

      let cls = classifyWidVariable(v6, cfg.wid_crosswalk)
      if (!cls)
        continue

      if (cls.bucket === 'WID_DINA') {
        if (!DINA_PERCENTILES.has(percentile))
          continue
      } else if (percentile !== 'p0p100') {
        continue
      }

      raw_kept.push({ cls: cls, percentile: percentile, suffix: suffix, val: val, year: yr })
    }

    //Resolve latest base-year CPI & PPP/FX anchor to convert constant latest-year LCU into FY$2000 USD
    let anchor_yr = null
    let candidate_yrs = Array.from(cpi_by_year.keys()).sort((arg0_a, arg1_b) => arg1_b - arg0_a)
    for (let y_idx = 0; y_idx < candidate_yrs.length; y_idx++) {
      let y = candidate_yrs[y_idx]
      if (ppp_by_year.get(y) > 0 || fx_by_year.get(y) > 0) {
        anchor_yr = y
        break
      }
    }
    let to_fy2000_usd = null
    if (anchor_yr !== null) {
      let anchor_fx = ppp_by_year.get(anchor_yr) || fx_by_year.get(anchor_yr)
      let anchor_cpi = cpi_by_year.get(anchor_yr)
      let us_cpi_anchor = us_cpi_by_year.get(anchor_yr) || 1.0
      if (anchor_fx > 0 && anchor_cpi > 0 && us_cpi_anchor > 0)
        to_fy2000_usd = (anchor_cpi / anchor_fx) * (us_cpi_2000 / us_cpi_anchor)
    }
    if (!to_fy2000_usd) {
      let fx_fallback = ppp_by_year.get(2022) || fx_by_year.get(2022) || ppp_by_year.get(2000) || fx_by_year.get(2000)
      if (fx_fallback > 0)
        to_fy2000_usd = us_cpi_2000 / fx_fallback
    }

    let country_obj = {}
    let suffix_score = { '999i': 3, '996j': 2, '992j': 1 }
    let best_per_key = new Map()

    for (let i = 0; i < raw_kept.length; i++) {
      let item = raw_kept[i]
      let ind_key = (item.cls.bucket === 'WID_DINA' && item.percentile !== 'p0p100')
        ? `${item.cls.indicator}_${item.percentile}`
        : item.cls.indicator
      let full_key = `${item.cls.bucket}|${ind_key}|${item.year}`
      let score = suffix_score[item.suffix] || 0
      let prev = best_per_key.get(full_key)
      if (prev && prev.score >= score)
        continue

      let out_val = item.val
      let out_unit = 'raw'
      if (item.cls.monetary && Number.isFinite(to_fy2000_usd) && to_fy2000_usd > 0) {
        out_val = item.val * to_fy2000_usd
        out_unit = 'fy2000_usd'
      }

      best_per_key.set(full_key, {
        bucket: item.cls.bucket,
        ind_key: ind_key,
        raw_val: item.val,
        score: score,
        unit: out_unit,
        val: out_val,
        year: item.year,
      })
    }

    best_per_key.forEach((arg0_rec) => {
      if (!country_obj[arg0_rec.bucket])
        country_obj[arg0_rec.bucket] = {}
      if (!country_obj[arg0_rec.bucket][arg0_rec.ind_key])
        country_obj[arg0_rec.bucket][arg0_rec.ind_key] = []
      country_obj[arg0_rec.bucket][arg0_rec.ind_key].push([
        arg0_rec.year,
        arg0_rec.val,
        arg0_rec.raw_val,
        arg0_rec.unit,
      ])
      total_points++
    })

    if (fx_by_year.size > 0 || cpi_by_year.size > 0) {
      fx_cpi_by_iso2[iso2] = {
        cpi: Object.fromEntries(cpi_by_year),
        fx: Object.fromEntries(fx_by_year),
      }
    }

    if (Object.keys(country_obj).length > 0)
      data_by_iso2[iso2] = country_obj
  }

  let fx_cpi_path = path.join(cfg.staging_dir, 'wid_fx_cpi.json')
  fs.writeFileSync(fx_cpi_path, JSON.stringify({
    countries: fx_cpi_by_iso2,
    us_cpi: Object.fromEntries(us_cpi_by_year),
    us_cpi_2000: us_cpi_2000,
  }))

  let out_path = path.join(cfg.staging_dir, 'wid_aligned.json')
  fs.writeFileSync(out_path, JSON.stringify({
    countries: data_by_iso2,
    point_count: total_points,
  }))

  console.log(`[Stage B] Streamed ${wid_files.length} WID files -> ${Object.keys(data_by_iso2).length} territories, ${total_points} points.`)
  await runStageBRegions()
  //Return statement
  return {
    country_count: Object.keys(data_by_iso2).length,
    point_count: total_points,
  }
}

if (require.main === module) {
  runStageB().catch((arg0_err) => {
    console.error('[Stage B] Failed:', arg0_err)
    process.exit(1)
  })
}

module.exports = { runStageB: runStageB }
