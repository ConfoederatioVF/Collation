'use strict'

let fs = require('fs')
let path = require('path')
let readline = require('readline')
let { loadRsnaConfigs } = require('./rsna_config')

let ALLOWED_SUFFIXES = new Set(['992j', '996j', '999i', '999j'])
let DINA_PERCENTILES = new Set(['p0p100', 'p0p50', 'p50p90', 'p90p100', 'p99.9p100', 'p99p100'])
let SUFFIX_PRIORITY = {
  '992j': 2,
  '996j': 3,
  '999i': 4,
  '999j': 1,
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
  //Convert from parameters
  let v6 = arg0_var6
  let crosswalk = arg1_crosswalk

  //Declare local instance variables
  let brm_entry = crosswalk.br_mitchell_aligned?.[v6]
  let sep_entries = Object.values(crosswalk.separate_buckets || {})

  //Guard clauses
  if (!v6 || !crosswalk)
    return null

  //Function body
  if (brm_entry) {
    //Return statement
    return {
      bucket: brm_entry.target_section,
      indicator: brm_entry.indicator,
      monetary: Boolean(brm_entry.monetary),
    }
  }

  for (let i = 0; i < sep_entries.length; i++) {
    let sb = sep_entries[i]
    let re = new RegExp(sb.prefix_regex)
    if (re.test(v6)) {
      //Return statement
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
 * Builds the canonical country-to-region fallback chains and per-region member sets.
 *
 * @param {object} arg0_cfg
 *
 * @returns {{ country_fallback_chain: Record<string, string[]>, regions: Record<string, { code: string, members: string[], name: string, specificity_rank: number }> }}
 */
function buildCountryFallbackChains (arg0_cfg) {
  //Convert from parameters
  let cfg = arg0_cfg

  //Declare local instance variables
  let country_regions_map = new Map()
  let explicit_chains = cfg.wid_regional_fallbacks?.explicit_country_chains || {}
  let extra_members = cfg.wid_regional_fallbacks?.extra_region_members || {}
  let iso_regions_path = path.join(cfg.admin_modern_root, 'iso2_regions.csv')
  let out_chains = {}
  let out_regions = {}
  let region_cfg = cfg.wid_regional_fallbacks?.regions || {}
  let region_codes = Object.keys(region_cfg).sort()
  let region_members_map = new Map()
  let registry_path = path.join(cfg.geom_dir, 'territory_registry.json')
  let wid_countries_path = path.join(cfg.wid_root, 'WID_countries.csv')
  let wid_country_info = new Map()

  let addMembership = function (arg0_iso2, arg1_reg_code) {
    let iso2 = String(arg0_iso2 || '').trim().toUpperCase()
    let reg_code = String(arg1_reg_code || '').trim().toUpperCase()
    if (!/^[A-Z]{2}$/.test(iso2) || !region_cfg[reg_code])
      return
    if (!country_regions_map.has(iso2))
      country_regions_map.set(iso2, new Set())
    country_regions_map.get(iso2).add(reg_code)
    if (!region_members_map.has(reg_code))
      region_members_map.set(reg_code, new Set())
    region_members_map.get(reg_code).add(iso2)
  }

  //Function body
  //1. Read iso2_regions.csv
  if (fs.existsSync(iso_regions_path)) {
    let iso_lines = fs.readFileSync(iso_regions_path, 'utf8').split(/\r?\n/)
    for (let i = 1; i < iso_lines.length; i++) {
      let line = iso_lines[i]
      if (!line)
        continue
      let cols = line.split(';')
      let base_reg = String(cols[0] || '').trim().toUpperCase().replace(/-(MER|PPP)$/, '')
      if (!region_cfg[base_reg])
        continue
      let members = String(cols[2] || '').split(',')
      for (let x = 0; x < members.length; x++)
        addMembership(members[x], base_reg)
    }
  }

  //2. Merge extra_region_members (OK, OL, QM)
  let extra_keys = Object.keys(extra_members)
  for (let i = 0; i < extra_keys.length; i++) {
    let rc = extra_keys[i]
    let mems = extra_members[rc] || []
    for (let x = 0; x < mems.length; x++)
      addMembership(mems[x], rc)
  }

  //3. Read WID_countries.csv for Eastern Europe (QM) and region/region2 metadata
  if (fs.existsSync(wid_countries_path)) {
    let wc_lines = fs.readFileSync(wid_countries_path, 'utf8').split(/\r?\n/)
    for (let i = 1; i < wc_lines.length; i++) {
      let line = wc_lines[i]
      if (!line)
        continue
      let cols = line.split(';').map((arg0_c) => arg0_c.replace(/^"|"$/g, '').trim())
      let code = (cols[0] || '').toUpperCase()
      if (!/^[A-Z]{2}$/.test(code))
        continue
      wid_country_info.set(code, {
        region: cols[3] || '',
        region2: cols[4] || '',
      })
      if (cols[3] === 'Europe' && cols[4] === 'Eastern Europe')
        addMembership(code, 'QM')
    }
  }

  //4. Merge explicit_country_chains
  let explicit_iso2s = Object.keys(explicit_chains)
  for (let i = 0; i < explicit_iso2s.length; i++) {
    let iso2 = explicit_iso2s[i].toUpperCase()
    let chain = explicit_chains[iso2] || []
    for (let x = 0; x < chain.length; x++)
      addMembership(iso2, chain[x])
  }

  //5. Ensure every WID territory in territory_registry.json is mapped
  if (fs.existsSync(registry_path)) {
    let reg = JSON.parse(fs.readFileSync(registry_path, 'utf8'))
    let territories = reg.territories || []
    for (let i = 0; i < territories.length; i++) {
      let tr = territories[i]
      if (tr.corpus !== 'wid')
        continue
      let iso2 = String(tr.iso2 || String(tr.id || '').replace(/^wid_/, '')).trim().toUpperCase()
      if (!/^[A-Z]{2}$/.test(iso2))
        continue
      if (!country_regions_map.has(iso2)) {
        let info = wid_country_info.get(iso2)
        if (info?.region === 'Europe')
          addMembership(iso2, 'QE')
        else if (info?.region === 'Africa')
          addMembership(iso2, 'XF')
        else if (info?.region === 'Oceania')
          addMembership(iso2, 'QF')
        else if (info?.region2 === 'North America')
          addMembership(iso2, 'QP')
        else if (info?.region === 'Americas')
          addMembership(iso2, 'XL')
        else
          addMembership(iso2, 'WO')
      }
    }
  }

  //6. Sort candidate regions by specificity_rank ascending and ensure WO terminates every chain
  let all_iso2s = Array.from(country_regions_map.keys()).sort()
  for (let i = 0; i < all_iso2s.length; i++) {
    let iso2 = all_iso2s[i]
    let reg_set = country_regions_map.get(iso2)
    reg_set.add('WO')
    let sorted_chain = Array.from(reg_set).sort((arg0_a, arg1_b) => {
      let rank_a = Number(region_cfg[arg0_a]?.specificity_rank ?? 99)
      let rank_b = Number(region_cfg[arg1_b]?.specificity_rank ?? 99)
      if (rank_a !== rank_b)
        return rank_a - rank_b
      return arg0_a.localeCompare(arg1_b)
    })
    out_chains[iso2] = sorted_chain
  }

  for (let i = 0; i < region_codes.length; i++) {
    let rc = region_codes[i]
    let def = region_cfg[rc]
    let mem_set = region_members_map.get(rc) || new Set()
    out_regions[rc] = {
      code: rc,
      members: Array.from(mem_set).sort(),
      name: def.name,
      specificity_rank: Number(def.specificity_rank),
    }
  }

  //Return statement
  return {
    country_fallback_chain: out_chains,
    regions: out_regions,
  }
}


/**
 * Reads US CPI deflator values (`inyixx999i`, `p0p100`) from `WID_data_US.csv`.
 *
 * @param {string} arg0_wid_root
 *
 * @returns {{ us_cpi_2000: number, us_cpi_by_year: Map<number, number> }}
 */
function loadUsCpiBaseline (arg0_wid_root) {
  //Convert from parameters
  let wid_root = arg0_wid_root

  //Declare local instance variables
  let us_cpi_by_year = new Map()
  let us_path = path.join(wid_root, 'WID_data_US.csv')

  //Function body
  if (fs.existsSync(us_path)) {
    let us_lines = fs.readFileSync(us_path, 'utf8').split(/\r?\n/)
    for (let i = 1; i < us_lines.length; i++) {
      let line = us_lines[i]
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

  //Return statement
  return {
    us_cpi_2000: us_cpi_by_year.get(2000) || 0.5637990236282349,
    us_cpi_by_year: us_cpi_by_year,
  }
}


/**
 * Normalises a 4-character WID suffix so bare-file `<pop1><age3>` codes (`i999`, `j992`) align with `<age3><pop1>` (`999i`, `992j`).
 *
 * @param {string} arg0_suffix
 *
 * @returns {string}
 */
function normaliseWidSuffix (arg0_suffix) {
  //Convert from parameters
  let suffix = String(arg0_suffix || '').trim().toLowerCase()

  //Function body
  if (/^[a-z]\d{3}$/.test(suffix))
    return `${suffix.slice(1)}${suffix.charAt(0)}`

  //Return statement
  return suffix
}


/**
 * Streams a single regional WID CSV file (`-PPP` or bare) and extracts classified points plus currency anchor.
 *
 * @param {string} arg0_file_path
 * @param {object} arg1_cfg
 * @param {Map<number, number>} arg2_us_cpi_by_year
 * @param {number} arg3_us_cpi_2000
 *
 * @returns {Promise<{ raw_kept: any[], to_fy2000_usd: number | null }>}
 */
async function parseRegionalWidCsv (arg0_file_path, arg1_cfg, arg2_us_cpi_by_year, arg3_us_cpi_2000) {
  //Convert from parameters
  let file_path = arg0_file_path
  let cfg = arg1_cfg
  let us_cpi_by_year = arg2_us_cpi_by_year
  let us_cpi_2000 = arg3_us_cpi_2000

  //Declare local instance variables
  let cpi_by_year = new Map()
  let fx_by_year = new Map()
  let is_header = true
  let ppp_by_year = new Map()
  let raw_kept = []
  let rl
  let to_fy2000_usd = null

  //Guard clauses
  if (!fs.existsSync(file_path))
    return { raw_kept: [], to_fy2000_usd: null }

  //Function body
  rl = readline.createInterface({
    crlfDelay: Infinity,
    input: fs.createReadStream(file_path, 'utf8'),
  })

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
    if (p1 === -1 || p2 === -1 || p3 === -1 || p4 === -1)
      continue

    let variable = line.slice(p1 + 1, p2).trim()
    let percentile = line.slice(p2 + 1, p3).trim()
    let yr = parseInt(line.slice(p3 + 1, p4), 10)
    let val_str = p5 === -1 ? line.slice(p4 + 1) : line.slice(p4 + 1, p5)
    let val = parseFloat(val_str)
    if (!Number.isFinite(yr) || !Number.isFinite(val))
      continue

    if (variable.length < 10)
      continue
    let v6 = variable.slice(0, 6).toLowerCase()
    let norm_suffix = normaliseWidSuffix(variable.slice(6, 10))
    let norm_var = `${v6}${norm_suffix}`

    if (norm_var === 'xlcusp999i' && val > 0)
      ppp_by_year.set(yr, val)
    else if (norm_var === 'xlcusx999i' && val > 0)
      fx_by_year.set(yr, val)
    else if (norm_var === 'inyixx999i' && val > 0)
      cpi_by_year.set(yr, val)

    if (!ALLOWED_SUFFIXES.has(norm_suffix))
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

    raw_kept.push({
      cls: cls,
      percentile: percentile,
      suffix: norm_suffix,
      val: val,
      year: yr,
    })
  }

  let anchor_yr = null
  let candidate_yrs = Array.from(cpi_by_year.keys()).sort((arg0_a, arg1_b) => arg1_b - arg0_a)
  for (let i = 0; i < candidate_yrs.length; i++) {
    let y = candidate_yrs[i]
    if (ppp_by_year.get(y) > 0 || fx_by_year.get(y) > 0) {
      anchor_yr = y
      break
    }
  }
  if (anchor_yr !== null) {
    let anchor_fx = ppp_by_year.get(anchor_yr) || fx_by_year.get(anchor_yr)
    let anchor_cpi = cpi_by_year.get(anchor_yr)
    let us_cpi_anchor = us_cpi_by_year.get(anchor_yr) || 1.0
    if (anchor_fx > 0 && anchor_cpi > 0 && us_cpi_anchor > 0)
      to_fy2000_usd = (anchor_cpi / anchor_fx)*(us_cpi_2000 / us_cpi_anchor)
  }
  if (!to_fy2000_usd) {
    let fx_fallback = ppp_by_year.get(2022) || fx_by_year.get(2022) || ppp_by_year.get(2000) || fx_by_year.get(2000)
    if (fx_fallback > 0)
      to_fy2000_usd = us_cpi_2000 / fx_fallback
  }

  //Return statement
  return {
    raw_kept: raw_kept,
    to_fy2000_usd: to_fy2000_usd,
  }
}


/**
 * Stage B (Regions): Streams WID regional fallback CSVs (`-PPP` primary + bare fallback for carbon/missing items),
 * normalises monetary aggregates to FY$2000 USD, and writes `output/wid_regions/`.
 *
 * @returns {Promise<{ bucket_files: number, point_count: number, region_count: number }>}
 */
async function runStageBRegions () {
  //Declare local instance variables
  let bucket_slices = {}
  let cfg = loadRsnaConfigs()
  let chain_data = buildCountryFallbackChains(cfg)
  let region_codes = Object.keys(chain_data.regions).sort()
  let region_pop_by_year = {}
  let total_points = 0
  let { us_cpi_2000, us_cpi_by_year } = loadUsCpiBaseline(cfg.wid_root)

  let recordPoint = function (arg0_best_map, arg1_file_priority, arg2_item, arg3_to_fy2000_usd) {
    let item = arg2_item
    let ind_key = (item.cls.bucket === 'WID_DINA' && item.percentile !== 'p0p100')
      ? `${item.cls.indicator}_${item.percentile}`
      : item.cls.indicator
    let full_key = `${item.cls.bucket}|${ind_key}|${item.year}`
    let score = arg1_file_priority*10 + (SUFFIX_PRIORITY[item.suffix] || 0)
    let prev = arg0_best_map.get(full_key)
    if (prev && prev.score >= score)
      return

    let out_val = item.val
    let out_unit = 'raw'
    if (item.cls.monetary && Number.isFinite(arg3_to_fy2000_usd) && arg3_to_fy2000_usd > 0) {
      out_val = item.val*arg3_to_fy2000_usd
      out_unit = 'fy2000_usd'
    }

    arg0_best_map.set(full_key, {
      bucket: item.cls.bucket,
      ind_key: ind_key,
      raw_val: item.val,
      score: score,
      unit: out_unit,
      val: out_val,
      year: item.year,
    })
  }

  //Function body
  if (!fs.existsSync(cfg.wid_regions_dir))
    fs.mkdirSync(cfg.wid_regions_dir, { recursive: true })

  for (let i = 0; i < region_codes.length; i++) {
    let rc = region_codes[i]
    let ppp_path = path.join(cfg.wid_root, `WID_data_${rc}-PPP.csv`)
    let bare_path = path.join(cfg.wid_root, `WID_data_${rc}.csv`)
    let ppp_res = await parseRegionalWidCsv(ppp_path, cfg, us_cpi_by_year, us_cpi_2000)
    let bare_res = await parseRegionalWidCsv(bare_path, cfg, us_cpi_by_year, us_cpi_2000)
    let bare_fx = (bare_res.to_fy2000_usd && bare_res.to_fy2000_usd > 0)
      ? bare_res.to_fy2000_usd
      : ppp_res.to_fy2000_usd
    let best_per_key = new Map()

    for (let x = 0; x < ppp_res.raw_kept.length; x++)
      recordPoint(best_per_key, 2, ppp_res.raw_kept[x], ppp_res.to_fy2000_usd)
    for (let x = 0; x < bare_res.raw_kept.length; x++)
      recordPoint(best_per_key, 1, bare_res.raw_kept[x], bare_fx)

    let reg_series_by_bucket = {}
    best_per_key.forEach((arg0_rec) => {
      if (!reg_series_by_bucket[arg0_rec.bucket])
        reg_series_by_bucket[arg0_rec.bucket] = {}
      if (!reg_series_by_bucket[arg0_rec.bucket][arg0_rec.ind_key])
        reg_series_by_bucket[arg0_rec.bucket][arg0_rec.ind_key] = []
      reg_series_by_bucket[arg0_rec.bucket][arg0_rec.ind_key].push([
        arg0_rec.year,
        arg0_rec.val,
        arg0_rec.raw_val,
        arg0_rec.unit,
      ])
    })

    //Compute derived gdp_per_capita_fy2000 for the region where GDP and population align
    let reg_gdp = reg_series_by_bucket.J_NATIONAL_ACCOUNTS?.gdp_fy2000
    let reg_pop = reg_series_by_bucket.A_MIDYEAR_POP?.population_total
    if (Array.isArray(reg_gdp) && Array.isArray(reg_pop)) {
      let pop_by_yr = new Map()
      for (let x = 0; x < reg_pop.length; x++)
        pop_by_yr.set(reg_pop[x][0], reg_pop[x][1])
      let pc_pts = []
      for (let x = 0; x < reg_gdp.length; x++) {
        let yr = reg_gdp[x][0]
        let pv = pop_by_yr.get(yr)
        if (Number.isFinite(pv) && pv > 0) {
          let pc = reg_gdp[x][1] / pv
          pc_pts.push([yr, pc, pc, 'fy2000_usd_per_cap'])
        }
      }
      if (pc_pts.length > 0)
        reg_series_by_bucket.J_NATIONAL_ACCOUNTS.gdp_per_capita_fy2000 = pc_pts
    }

    //Store sorted series into per-bucket output maps and extract regional population lookup
    let bucket_keys = Object.keys(reg_series_by_bucket)
    for (let x = 0; x < bucket_keys.length; x++) {
      let bk = bucket_keys[x]
      if (!bucket_slices[bk])
        bucket_slices[bk] = {}
      let ind_keys = Object.keys(reg_series_by_bucket[bk])
      for (let y = 0; y < ind_keys.length; y++) {
        let ik = ind_keys[y]
        let pts = reg_series_by_bucket[bk][ik].sort((arg0_a, arg1_b) => arg0_a[0] - arg1_b[0])
        if (!bucket_slices[bk][ik])
          bucket_slices[bk][ik] = {}
        bucket_slices[bk][ik][rc] = pts
        total_points += pts.length
      }
    }

    if (Array.isArray(reg_pop)) {
      region_pop_by_year[rc] = reg_pop
        .slice()
        .sort((arg0_a, arg1_b) => arg0_a[0] - arg1_b[0])
        .map((arg0_p) => [arg0_p[0], arg0_p[1]])
    } else {
      region_pop_by_year[rc] = []
    }
  }

  let written_buckets = Object.keys(bucket_slices).sort()
  for (let i = 0; i < written_buckets.length; i++) {
    let bk = written_buckets[i]
    fs.writeFileSync(
      path.join(cfg.wid_regions_dir, `${bk}.json`),
      JSON.stringify(bucket_slices[bk])
    )
  }

  fs.writeFileSync(
    path.join(cfg.wid_regions_dir, 'manifest.json'),
    JSON.stringify({
      country_fallback_chain: chain_data.country_fallback_chain,
      generated_at: new Date().toISOString(),
      region_population_by_year: region_pop_by_year,
      regions: chain_data.regions,
    }, null, 2)
  )

  console.log(
    `[Stage B Regions] Processed ${region_codes.length} WID regions -> ${written_buckets.length} bucket files, ` +
    `${Object.keys(chain_data.country_fallback_chain).length} country chains, ${total_points} points.`
  )
  //Return statement
  return {
    bucket_files: written_buckets.length,
    point_count: total_points,
    region_count: region_codes.length,
  }
}

if (require.main === module) {
  runStageBRegions().catch((arg0_err) => {
    console.error('[Stage B Regions] Failed:', arg0_err)
    process.exit(1)
  })
}

module.exports = { runStageBRegions: runStageBRegions }
