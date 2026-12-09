'use strict'

let fs = require('fs')
let path = require('path')
let { loadRsnaConfigs, normaliseSlug } = require('./rsna_config')

let OFFICIAL_LR_CODES = new Set([
  '0', '1', '2', '3', '4', '4a', '4b', '5', '5a', '5b', '6', '7',
  '8', '9', '10', '11', '12', '12a', '12b', '13', '14', '15', '16', '17', '18',
])

let LR_MACRO_BY_CODE = {
  '0': 'macro_non_working',
  '1': 'macro_non_working',
  '2': 'macro_non_working',
  '3': 'macro_non_working',
  '4': 'macro_reciprocal',
  '4a': 'macro_reciprocal',
  '4b': 'macro_reciprocal',
  '5': 'macro_reciprocal',
  '5a': 'macro_reciprocal',
  '5b': 'macro_reciprocal',
  '6': 'macro_reciprocal',
  '7': 'macro_reciprocal',
  '8': 'macro_tributary',
  '9': 'macro_tributary',
  '10': 'macro_tributary',
  '11': 'macro_tributary',
  '12': 'macro_commodified',
  '12a': 'macro_commodified',
  '12b': 'macro_commodified',
  '13': 'macro_commodified',
  '14': 'macro_commodified',
  '15': 'macro_commodified',
  '16': 'macro_commodified',
  '17': 'macro_unfree',
  '18': 'macro_commodified',
}

/**
 * Splits compound Global Collaboratory Labour_rel_01 strings (e.g. '12a012b', '5a05b', '14018')
 * into canonical KNAW codes.
 *
 * @param {string} arg0_raw
 *
 * @returns {string[]}
 */
function parseKnawCodes (arg0_raw) {
  let s = String(arg0_raw ?? '').trim().toLowerCase()
  if (!s || s === 'na' || s === '-1')
    return ['0']
  if (OFFICIAL_LR_CODES.has(s))
    return [s]

  let parts = s.split('0').filter(Boolean)
  let out = []
  for (let i = 0; i < parts.length; i++) {
    let seg = parts[i]
    let matches = seg.match(/12a|12b|4a|4b|5a|5b|10|11|12|13|14|15|16|17|18|1|2|3|4|5|6|7|8|9/g) || []
    for (let m = 0; m < matches.length; m++) {
      if (OFFICIAL_LR_CODES.has(matches[m]))
        out.push(matches[m])
    }
  }
  return out.length > 0 ? out : ['0']
}


/**
 * Classifies a raw KNAW Branch label into 14 comparable economic sector & occupation categories.
 *
 * @param {string} arg0_branch
 *
 * @returns {string | null}
 */
function classifyGcBranch (arg0_branch) {
  let s = String(arg0_branch || '').toLowerCase()
  if (!s || s === 'na')
    return null
  if (/unemploy|werkloos|sans emploi/.test(s)) return 'cat_unemployed'
  if (/not working|student|pension|retir|disabled|years old|infant|child|depend/.test(s)) return 'cat_non_working'
  if (/agricult|farm|peasant|planter|crop|livestock|pastoral|vineyard|cultivat/.test(s)) return 'cat_agriculture'
  if (/fish|forest|wood|timber|hunt|trapper/.test(s)) return 'cat_fishing_forestry'
  if (/min(e|ing)|quarry|coal|extract|ore|oil/.test(s)) return 'cat_mining'
  if (/construct|build|mason|carpent|brick/.test(s)) return 'cat_construction'
  if (/militar|army|soldier|armed force|navy|guard|defence/.test(s)) return 'cat_military'
  if (/admin|court|police|govern|official|jurist|law|judge|civil serv|public/.test(s)) return 'cat_admin'
  if (/cleric|church|priest|ministry|faith|teach|school|profess|doctor|medic|health|artist|art/.test(s)) return 'cat_professions'
  if (/bank|financ|insur|clerical|clerk|account/.test(s)) return 'cat_finance_clerical'
  if (/trade|shopkeep|merchant|commer|market|retail|sale|peddler|vendor/.test(s)) return 'cat_trade'
  if (/transport|rail|ship|sailor|mariner|seaman|coach|cart|communic|postal|telegraph/.test(s)) return 'cat_transport'
  if (/domestic|servant|service|hotel|laundry|waiter|maid|inn/.test(s)) return 'cat_services'
  if (/industr|manufactur|textile|metal|chem|craft|artisan|weaver|smith|potter|shoemaker|tailor|bak|food|worker|process|operat|labor|labour/.test(s))
    return 'cat_manufacturing'
  return 'cat_services'
}


/**
 * Computes precedence rank (lower is better) from Global Collaboratory snapshot filename.
 *
 * @param {string} arg0_filename
 * @param {string[]} arg1_priority
 *
 * @returns {number}
 */
function scoreGcVersion (arg0_filename, arg1_priority) {
  let fn = String(arg0_filename || '')
  for (let i = 0; i < arg1_priority.length; i++) {
    if (fn.includes(arg1_priority[i]))
      return i
  }
  return arg1_priority.length
}


/**
 * Stage C: Ingests all 98 Global Collaboratory tables (sectoral_harmonised + raw_tables),
 * aligns sectors to B_ACTIVE_POP/B_UNEMPLOYMENT, and populates clean GC_LABOUR_REL & GC_OCCUPATIONS buckets.
 *
 * @returns {{ b1_territories: number, raw_points: number }}
 */
function runStageC () {
  let cfg = loadRsnaConfigs()
  let masks_path = path.join(cfg.gc_root, 'areal_masks', 'table_masks.json')
  let table_masks = fs.existsSync(masks_path) ? JSON.parse(fs.readFileSync(masks_path, 'utf8')) : {}
  let sec_dir = path.join(cfg.gc_root, 'json', 'sectoral_harmonised')
  let raw_dir = path.join(cfg.gc_root, 'json', 'raw_tables')

  let b1_store = {}
  let gc_buckets = {}
  let best_version_rank = new Map()
  let total_raw_points = 0

  //1. Sectoral harmonised tables -> B_ACTIVE_POP
  if (fs.existsSync(sec_dir)) {
    let files = fs.readdirSync(sec_dir).filter((arg0_f) => arg0_f.endsWith('.json')).sort()
    for (let f_idx = 0; f_idx < files.length; f_idx++) {
      let fn = files[f_idx]
      let stem = fn.replace(/\.json$/i, '')
      let mask_target = table_masks[stem] || table_masks[fn]
      if (!mask_target)
        continue

      let rank = scoreGcVersion(fn, cfg.gc_crosswalk.version_priority)
      let json_obj = JSON.parse(fs.readFileSync(path.join(sec_dir, fn), 'utf8'))
      let entries = Object.entries(json_obj)

      let by_year = {}
      for (let i = 0; i < entries.length; i++) {
        let [k, val] = entries[i]
        let m = k.match(/^(.*?)_(\d{4})$/)
        if (!m || typeof val !== 'number' || !Number.isFinite(val))
          continue
        let prefix = m[1]
        let yr = parseInt(m[2], 10)
        if (!by_year[yr])
          by_year[yr] = {}
        by_year[yr][prefix] = val
      }

      let yrs = Object.keys(by_year)
      for (let y_idx = 0; y_idx < yrs.length; y_idx++) {
        let yr = parseInt(yrs[y_idx], 10)
        let dedup_key = `b1|${mask_target}|${yr}`
        if (best_version_rank.has(dedup_key) && best_version_rank.get(dedup_key) <= rank)
          continue
        best_version_rank.set(dedup_key, rank)

        if (!b1_store[mask_target])
          b1_store[mask_target] = {}

        let row = by_year[yr]
        let active_total = (row.agriculture || 0) + (row.manufacturing || 0) + (row.services || 0) + (row.informal_labour || 0)
        let record_pairs = [
          ['b1_agri', row.agriculture || 0],
          ['b1_mfg_const_mining', row.manufacturing || 0],
          ['b1_services', row.services || 0],
          ['b1_informal_other', row.informal_labour || 0],
          ['b1_not_in_work', row.not_in_work || 0],
          ['b1_active_total', active_total],
        ]
        if (active_total > 0) {
          record_pairs.push(['agri_share_pct', ((row.agriculture || 0) / active_total) * 100])
          record_pairs.push(['mfg_share_pct', ((row.manufacturing || 0) / active_total) * 100])
          record_pairs.push(['svc_share_pct', ((row.services || 0) / active_total) * 100])
        }

        for (let r_idx = 0; r_idx < record_pairs.length; r_idx++) {
          let [ind, v] = record_pairs[r_idx]
          if (!b1_store[mask_target][ind])
            b1_store[mask_target][ind] = []
          b1_store[mask_target][ind].push([yr, v, v, ind.endsWith('_pct') ? 'pct' : 'persons'])
        }
      }
    }
  }

  //2. Raw KNAW tables -> B_UNEMPLOYMENT + clean compound-split GC_LABOUR_REL & harmonised GC_OCCUPATIONS
  if (fs.existsSync(raw_dir)) {
    let files = fs.readdirSync(raw_dir).filter((arg0_f) => arg0_f.endsWith('.json')).sort()
    for (let f_idx = 0; f_idx < files.length; f_idx++) {
      let fn = files[f_idx]
      let stem = fn.replace(/\.json$/i, '')
      let country_target = table_masks[stem] || table_masks[fn]
      let raw_rows = JSON.parse(fs.readFileSync(path.join(raw_dir, fn), 'utf8'))
      let rank = scoreGcVersion(fn, cfg.gc_crosswalk.version_priority)

      let agg = {}
      let row_list = Object.values(raw_rows)
      for (let i = 0; i < row_list.length; i++) {
        let r = row_list[i]
        if (!r || typeof r !== 'object')
          continue
        let total = Number(r.Total)
        let yr = Number(r.Year)
        if (!Number.isFinite(total) || total <= 0 || !Number.isFinite(yr) || yr < 1400 || yr > 2030)
          continue

        let region = (r.Region && r.Region !== 'NA') ? normaliseSlug(r.Region) : null
        let reg_key = region ? `${stem}.region:${region}` : null
        let target = (reg_key && table_masks[reg_key]) ? table_masks[reg_key] : country_target
        if (!target)
          continue

        let key = `${target}|${yr}`
        if (!agg[key]) {
          agg[key] = {
            branches: {},
            lr: {},
            macros: {},
            target: target,
            total_pop: 0,
            unemployed: 0,
            year: yr,
          }
        }
        let slot = agg[key]
        slot.total_pop += total

        let lr_codes = parseKnawCodes(r.Labour_rel_01)
        let lr1_pct = Number(r['Labour_rel_01_%'])
        if (!Number.isFinite(lr1_pct) || lr1_pct <= 0)
          lr1_pct = 1
        let lr_weight = (total * lr1_pct) / lr_codes.length

        for (let c = 0; c < lr_codes.length; c++) {
          let code = lr_codes[c]
          slot.lr[code] = (slot.lr[code] || 0) + lr_weight
          let macro = LR_MACRO_BY_CODE[code] || 'macro_non_working'
          slot.macros[macro] = (slot.macros[macro] || 0) + lr_weight
          if (code === '3')
            slot.unemployed += lr_weight
        }

        let br_cat = classifyGcBranch(r.Branch)
        if (br_cat)
          slot.branches[br_cat] = (slot.branches[br_cat] || 0) + total
      }

      let agg_keys = Object.keys(agg)
      for (let a_idx = 0; a_idx < agg_keys.length; a_idx++) {
        let slot = agg[agg_keys[a_idx]]
        let dedup_raw = `raw|${slot.target}|${slot.year}`
        if (best_version_rank.has(dedup_raw) && best_version_rank.get(dedup_raw) <= rank)
          continue
        best_version_rank.set(dedup_raw, rank)

        if (!b1_store[slot.target])
          b1_store[slot.target] = {}
        if (slot.unemployed > 0) {
          if (!b1_store[slot.target].b2_unemployed)
            b1_store[slot.target].b2_unemployed = []
          b1_store[slot.target].b2_unemployed.push([slot.year, slot.unemployed, slot.unemployed, 'persons'])
          if (slot.total_pop > 0) {
            let pct = (slot.unemployed / slot.total_pop) * 100
            if (!b1_store[slot.target].b2_unemp_pct)
              b1_store[slot.target].b2_unemp_pct = []
            b1_store[slot.target].b2_unemp_pct.push([slot.year, pct, pct, 'pct'])
          }
        }

        if (!gc_buckets[slot.target]) {
          gc_buckets[slot.target] = {
            GC_LABOUR_REL: {},
            GC_OCCUPATIONS: {},
          }
        }

        let macro_entries = Object.entries(slot.macros)
        for (let k = 0; k < macro_entries.length; k++) {
          let [mk, mw] = macro_entries[k]
          if (!gc_buckets[slot.target].GC_LABOUR_REL[mk])
            gc_buckets[slot.target].GC_LABOUR_REL[mk] = []
          gc_buckets[slot.target].GC_LABOUR_REL[mk].push([slot.year, mw, mw, 'persons'])
          total_raw_points++

          if (slot.total_pop > 0) {
            let mk_pct = `${mk}_pct`
            if (!gc_buckets[slot.target].GC_LABOUR_REL[mk_pct])
              gc_buckets[slot.target].GC_LABOUR_REL[mk_pct] = []
            gc_buckets[slot.target].GC_LABOUR_REL[mk_pct].push([slot.year, (mw / slot.total_pop) * 100, (mw / slot.total_pop) * 100, 'pct'])
          }
        }

        let lr_entries = Object.entries(slot.lr)
        for (let k = 0; k < lr_entries.length; k++) {
          let [code, w] = lr_entries[k]
          let ind = `lr_${normaliseSlug(code)}`
          if (!gc_buckets[slot.target].GC_LABOUR_REL[ind])
            gc_buckets[slot.target].GC_LABOUR_REL[ind] = []
          gc_buckets[slot.target].GC_LABOUR_REL[ind].push([slot.year, w, w, 'persons'])
          total_raw_points++

          if (slot.total_pop > 0) {
            let ind_pct = `${ind}_pct`
            let pct_v = (w / slot.total_pop) * 100
            if (!gc_buckets[slot.target].GC_LABOUR_REL[ind_pct])
              gc_buckets[slot.target].GC_LABOUR_REL[ind_pct] = []
            gc_buckets[slot.target].GC_LABOUR_REL[ind_pct].push([slot.year, pct_v, pct_v, 'pct'])
          }
        }

        let br_entries = Object.entries(slot.branches)
        for (let k = 0; k < br_entries.length; k++) {
          let [bcat, bw] = br_entries[k]
          if (!gc_buckets[slot.target].GC_OCCUPATIONS[bcat])
            gc_buckets[slot.target].GC_OCCUPATIONS[bcat] = []
          gc_buckets[slot.target].GC_OCCUPATIONS[bcat].push([slot.year, bw, bw, 'persons'])
          total_raw_points++

          if (slot.total_pop > 0) {
            let bcat_pct = `${bcat}_pct`
            if (!gc_buckets[slot.target].GC_OCCUPATIONS[bcat_pct])
              gc_buckets[slot.target].GC_OCCUPATIONS[bcat_pct] = []
            gc_buckets[slot.target].GC_OCCUPATIONS[bcat_pct].push([slot.year, (bw / slot.total_pop) * 100, (bw / slot.total_pop) * 100, 'pct'])
          }
        }
      }
    }
  }

  let out_path = path.join(cfg.staging_dir, 'gc_aligned.json')
  fs.writeFileSync(out_path, JSON.stringify({
    b1_b2_by_territory: b1_store,
    gc_buckets_by_territory: gc_buckets,
    raw_points: total_raw_points,
  }))

  console.log(`[Stage C] Aligned ${Object.keys(b1_store).length} GC B_ACTIVE_POP/B_UNEMPLOYMENT targets and ${total_raw_points} KNAW/branch points.`)
  //Return statement
  return {
    b1_territories: Object.keys(b1_store).length,
    raw_points: total_raw_points,
  }
}

if (require.main === module)
  runStageC()

module.exports = { runStageC: runStageC }
