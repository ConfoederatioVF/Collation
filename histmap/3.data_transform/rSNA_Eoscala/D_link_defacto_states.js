'use strict'

let fs = require('fs')
let path = require('path')
let { loadRsnaConfigs } = require('./rsna_config')

/**
 * Resolves a concise source badge label from an rSNA corpus code or mask source label.
 *
 * @param {string} arg0_corpus
 * @param {string} [arg1_mask_source_label]
 *
 * @returns {string}
 */
function resolveShortSourceLabel (arg0_corpus, arg1_mask_source_label) {
  //Convert from parameters
  let corpus = arg0_corpus
  let mask_source_label = arg1_mask_source_label

  //Function body
  if (corpus === 'brm')
    return 'BRM'
  if (corpus === 'wid')
    return 'WID'
  if (corpus === 'gc')
    return 'GC'
  if (typeof mask_source_label === 'string' && mask_source_label.trim())
    return mask_source_label.replace(/\s*Areal Mask$/i, '').trim()

  //Return statement
  return ''
}


/**
 * Compares two candidate rSNA mask summaries by default priority for a de facto state.
 *
 * @param {object} arg0_a
 * @param {object} arg1_b
 *
 * @returns {number}
 */
function compareStateMaskCandidate (arg0_a, arg1_b) {
  //Convert from parameters
  let a = arg0_a
  let b = arg1_b

  //Declare local instance variables
  let corpus_rank = { brm: 3, gc: 1, wid: 2 }
  let data_diff = (b.has_data ? 1 : 0) - (a.has_data ? 1 : 0)
  let pol_a = (a.granularity === 'country' || a.is_polity_envelope) ? 1 : 0
  let pol_b = (b.granularity === 'country' || b.is_polity_envelope) ? 1 : 0
  let rank_a = corpus_rank[a.corpus] || 0
  let rank_b = corpus_rank[b.corpus] || 0

  //Function body
  if (data_diff !== 0)
    return data_diff
  if (pol_b !== pol_a)
    return pol_b - pol_a
  if (rank_b !== rank_a)
    return rank_b - rank_a
  if ((b.bucket_count || 0) !== (a.bucket_count || 0))
    return (b.bucket_count || 0) - (a.bucket_count || 0)

  //Return statement
  return String(a.id).localeCompare(String(b.id))
}


/**
 * Stage D Link: Validates and persists bidirectional links between rSNA masks and Atlas de facto `.state_id`s
 * into `output/geometries/territory_registry.json`, `output/territories/*.json`, and `output/defacto_state_links.json`.
 *
 * @returns {{ linked_polity_masks: number, linked_state_ids: number, linked_subadmin_masks: number, total_polity_masks: number, unlinked_polity_masks: number }}
 */
function runStageDLink () {
  //Declare local instance variables
  let by_mask_id = {}
  let by_state_id = {}
  let cfg = loadRsnaConfigs()
  let linked_polity_masks = 0
  let linked_subadmin_masks = 0
  let raw_mask_map = cfg.defacto_state_links?.mask_to_state_ids || {}
  let registry_path = path.join(cfg.geom_dir, 'territory_registry.json')
  let registry
  let territory_dir = path.join(cfg.output_root, 'territories')
  let total_polity_masks = 0
  let unlinked_polity_masks = 0
  let valid_state_ids = null

  //Guard clauses
  if (!fs.existsSync(registry_path)) {
    console.warn('[Stage D Link] Missing territory_registry.json; skipping de facto state linking.')
    return {
      linked_polity_masks: 0,
      linked_state_ids: 0,
      linked_subadmin_masks: 0,
      total_polity_masks: 0,
      unlinked_polity_masks: 0,
    }
  }

  //Function body
  if (cfg.atlas_states_json && fs.existsSync(cfg.atlas_states_json)) {
    let states = JSON.parse(fs.readFileSync(cfg.atlas_states_json, 'utf8'))
    if (Array.isArray(states)) {
      valid_state_ids = new Set()
      for (let i = 0; i < states.length; i++) {
        let s = states[i]
        if (s && s.state_id !== undefined && !/\(Military Occupation\)/i.test(s.name || ''))
          valid_state_ids.add(Number(s.state_id))
      }
    }
  }

  registry = JSON.parse(fs.readFileSync(registry_path, 'utf8'))
  let territories = registry.territories || []

  let linked_by_data_id = new Map()
  let seen_state_mask_pair = new Set()

  for (let i = 0; i < territories.length; i++) {
    let tr = territories[i]
    let base_id = tr.data_territory_id || tr.id
    let raw_ids = raw_mask_map[tr.id] || raw_mask_map[base_id] || []
    let clean_ids = []
    let seen_local = new Set()

    for (let x = 0; x < raw_ids.length; x++) {
      let sid = Number(raw_ids[x])
      if (!Number.isFinite(sid) || seen_local.has(sid))
        continue
      if (valid_state_ids && !valid_state_ids.has(sid))
        continue
      seen_local.add(sid)
      clean_ids.push(sid)
    }
    clean_ids.sort((arg0_a, arg1_b) => arg0_a - arg1_b)
    tr.linked_state_ids = clean_ids

    if (clean_ids.length > 0 && !String(tr.id).includes('__clip_'))
      by_mask_id[tr.id] = clean_ids

    if (!linked_by_data_id.has(base_id))
      linked_by_data_id.set(base_id, new Set())
    for (let x = 0; x < clean_ids.length; x++)
      linked_by_data_id.get(base_id).add(clean_ids[x])

    if (!String(tr.id).includes('__clip_')) {
      let is_polity = tr.granularity === 'country' || Boolean(tr.is_polity_envelope)
      if (is_polity) {
        total_polity_masks++
        if (clean_ids.length > 0)
          linked_polity_masks++
        else
          unlinked_polity_masks++
      } else if (tr.granularity === 'subadmin' && clean_ids.length > 0) {
        linked_subadmin_masks++
      }
    }

    //Do not index __clip_* polygon slivers directly under by_state_id; keep canonical base mask IDs
    if (String(tr.id).includes('__clip_') || clean_ids.length === 0)
      continue

    let summary = {
      bucket_count: tr.bucket_count || 0,
      corpus: tr.corpus || '',
      data_territory_id: tr.data_territory_id || tr.id,
      data_year_domain: tr.data_year_domain || null,
      effective_envelope: tr.effective_envelope || null,
      granularity: tr.granularity || 'country',
      has_brm_data: Boolean(tr.has_brm_data),
      has_data: Boolean(tr.has_data),
      id: tr.id,
      is_historical: Boolean(tr.is_historical),
      is_polity_envelope: Boolean(tr.is_polity_envelope),
      iso2: tr.iso2 || null,
      mask_source_label: tr.mask_source_label || '',
      name: tr.name || tr.id,
      short_source_label: resolveShortSourceLabel(tr.corpus || '', tr.mask_source_label),
    }

    for (let x = 0; x < clean_ids.length; x++) {
      let sid_key = String(clean_ids[x])
      let pair_key = `${sid_key}|${summary.id}`
      if (seen_state_mask_pair.has(pair_key))
        continue
      seen_state_mask_pair.add(pair_key)
      if (!by_state_id[sid_key])
        by_state_id[sid_key] = []
      by_state_id[sid_key].push(summary)
    }
  }

  let state_keys = Object.keys(by_state_id)
  for (let i = 0; i < state_keys.length; i++)
    by_state_id[state_keys[i]].sort(compareStateMaskCandidate)

  fs.writeFileSync(registry_path, JSON.stringify(registry, null, 2))

  //Sync meta.linked_state_ids onto existing territory bundles
  if (fs.existsSync(territory_dir)) {
    let bundle_files = fs.readdirSync(territory_dir).filter((arg0_f) => arg0_f.endsWith('.json'))
    for (let i = 0; i < bundle_files.length; i++) {
      let fname = bundle_files[i]
      let tid = fname.slice(0, -5)
      let desired = Array.from(linked_by_data_id.get(tid) || []).sort((arg0_a, arg1_b) => arg0_a - arg1_b)
      let fp = path.join(territory_dir, fname)
      let bundle = JSON.parse(fs.readFileSync(fp, 'utf8'))
      let prev = Array.isArray(bundle.meta?.linked_state_ids) ? bundle.meta.linked_state_ids : null
      let changed = prev === null
        ? desired.length > 0
        : (prev.length !== desired.length || prev.some((arg0_v, arg1_idx) => arg0_v !== desired[arg1_idx]))
      if (changed) {
        if (!bundle.meta)
          bundle.meta = {}
        bundle.meta.linked_state_ids = desired
        fs.writeFileSync(fp, JSON.stringify(bundle))
      }
    }
  }

  let stats = {
    linked_polity_masks: linked_polity_masks,
    linked_state_ids: state_keys.length,
    linked_subadmin_masks: linked_subadmin_masks,
    total_polity_masks: total_polity_masks,
    unlinked_polity_masks: unlinked_polity_masks,
  }

  fs.writeFileSync(
    path.join(cfg.output_root, 'defacto_state_links.json'),
    JSON.stringify({
      by_mask_id: by_mask_id,
      by_state_id: by_state_id,
      generated_at: new Date().toISOString(),
      stats: stats,
    }, null, 2)
  )

  console.log(
    `[Stage D Link] Linked ${linked_polity_masks}/${total_polity_masks} polity masks and ` +
    `${linked_subadmin_masks} subadmin masks across ${state_keys.length} Atlas de facto state_ids.`
  )

  //Return statement
  return stats
}

if (require.main === module) {
  runStageDLink()
}

module.exports = { runStageDLink: runStageDLink }
