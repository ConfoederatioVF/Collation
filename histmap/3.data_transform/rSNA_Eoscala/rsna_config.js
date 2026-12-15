'use strict'

let fs = require('fs')
let path = require('path')
let JSON5 = require('json5')

let cached_configs = null

/**
 * Loads all rSNA_Eoscala JSON5 configurations and resolves absolute paths.
 *
 * @returns {object}
 */
function loadRsnaConfigs () {
  if (cached_configs)
    return cached_configs

  let base_dir = __dirname
  let config_dir = path.join(base_dir, 'config')
  let readJson5 = function (arg0_name) {
    return JSON5.parse(fs.readFileSync(path.join(config_dir, arg0_name), 'utf8'))
  }
  let readOptionalJson5 = function (arg0_path) {
    if (!arg0_path || !fs.existsSync(arg0_path))
      return {}
    return JSON5.parse(fs.readFileSync(arg0_path, 'utf8'))
  }

  let sources = readJson5('rsna_sources.json5')
  let resolveRel = function (arg0_p) {
    if (path.isAbsolute(arg0_p))
      return path.normalize(arg0_p)
    return path.resolve(base_dir, arg0_p)
  }

  let admin_dir = path.join(base_dir, 'admin_rSNA')
  let admin_modern_root = resolveRel(sources.admin_modern_root)
  let br_mitchell_root = resolveRel(sources.br_mitchell_root)
  let gc_root = resolveRel(sources.gc_root)
  let qa_dir = resolveRel(sources.qa_output_root)
  let rasters_dir = path.join(base_dir, 'rasters')
  let staging_dir = path.join(base_dir, 'staging')
  let subadmin_tables_dir = path.join(base_dir, 'subadmin_tables')
  let tables_dir = path.join(base_dir, 'tables')
  let wid_regions_dir = path.join(tables_dir, 'wid_regions')

  let resolveCountryRulesPath = function (arg0_root) {
    let direct_path = path.join(arg0_root, 'areal_masks', 'country_rules.json5')
    if (fs.existsSync(direct_path))
      return direct_path
    return path.resolve(arg0_root, '..', 'common', 'areal_masks', 'country_rules.json5')
  }

  let all_dirs = [admin_dir, tables_dir, wid_regions_dir, subadmin_tables_dir, staging_dir, rasters_dir, qa_dir]
  for (let i = 0; i < all_dirs.length; i++) {
    if (!fs.existsSync(all_dirs[i]))
      fs.mkdirSync(all_dirs[i], { recursive: true })
  }

  cached_configs = {
    admin_dir: admin_dir,
    admin_modern_root: admin_modern_root,
    atlas_states_json: sources.atlas_states_json ? resolveRel(sources.atlas_states_json) : '',
    base_dir: base_dir,
    br_mitchell_root: br_mitchell_root,
    brm_country_rules: readOptionalJson5(resolveCountryRulesPath(br_mitchell_root)),
    brm_schema: readJson5('br_mitchell_schema.json5'),
    brm_volume_map: readJson5('br_mitchell_volume_map.json5'),
    defacto_state_links: readOptionalJson5(path.join(config_dir, 'defacto_state_links.json5')),
    gc_country_rules: readOptionalJson5(resolveCountryRulesPath(gc_root)),
    gc_crosswalk: readJson5('global_collaboratory_crosswalk.json5'),
    gc_root: gc_root,
    geom_dir: admin_dir,
    indicator_labels: readJson5('indicator_labels.json5'),
    iou_join_threshold: sources.iou_join_threshold || 0.95,
    ne_countries_geojson: sources.ne_countries_geojson ? resolveRel(sources.ne_countries_geojson) : '',
    output_root: base_dir,
    qa_dir: qa_dir,
    rasters_dir: rasters_dir,
    reconciliation_precedence: sources.reconciliation_precedence || ['wid', 'br_mitchell', 'global_collaboratory'],
    slices_dir: tables_dir,
    staging_dir: staging_dir,
    subadmin_tables_dir: subadmin_tables_dir,
    tables_dir: tables_dir,
    temporal_envelopes: readJson5('temporal_envelopes.json5'),
    trade_partner_norm: readOptionalJson5(path.join(config_dir, 'trade_partner_normalisation.json5')),
    unit_rules: readJson5('unit_and_currency_normalisation.json5'),
    wid_crosswalk: readJson5('wid_to_mitchell_crosswalk.json5'),
    wid_regional_fallbacks: readJson5('wid_regional_fallbacks.json5'),
    wid_regions_dir: wid_regions_dir,
    wid_root: resolveRel(sources.wid_root),
  }

  //Return statement
  return cached_configs
}

/**
 * Normalises a string into a safe snake_case slug identifier.
 *
 * @param {string} arg0_str
 *
 * @returns {string}
 */
function normaliseSlug (arg0_str) {
  return String(arg0_str || '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
}

module.exports = {
  loadRsnaConfigs: loadRsnaConfigs,
  normaliseSlug: normaliseSlug,
}
