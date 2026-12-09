'use strict'

let fs = require('fs')
let path = require('path')
let { PNG } = require('pngjs')
let { loadRsnaConfigs, normaliseSlug } = require('./rsna_config')
let { encodeFloat32GeoPNG } = require('../../1.data_raw/landuse_Hollinger/core/GeoGridUtils')

let GRID_W = 4320
let GRID_H = 2160
let SLICE_YEARS = [1820, 1850, 1870, 1900, 1913, 1929, 1938, 1950, 1960, 1970, 1980, 1990, 2000, 2010, 2020, 2023]
let HEADLINE_INDICATORS = [
  { bucket: 'J_NATIONAL_ACCOUNTS', id: 'gdp_fy2000', source: 'harmonised' },
  { bucket: 'J_NATIONAL_ACCOUNTS', id: 'gdp_per_capita_fy2000', source: 'harmonised' },
  { bucket: 'A_MIDYEAR_POP', id: 'population_total', source: 'harmonised' },
  { bucket: 'B_ACTIVE_POP', id: 'agri_share_pct', source: 'harmonised' },
  { bucket: 'WID_DINA', id: 'sptinc_p90p100', source: 'wid' },
  { bucket: 'WID_WEALTH', id: 'mnweal', source: 'wid' },
  { bucket: 'WID_CARBON', id: 'ehfcar', source: 'wid' },
]

/**
 * Finds nearest observation within ±5 years of target year.
 *
 * @param {Array<Array<any>>} arg0_pts
 * @param {number} arg1_year
 *
 * @returns {number | null}
 */
function pickNearestWithinWindow (arg0_pts, arg1_year) {
  let best = null
  let best_d = 6
  for (let i = 0; i < arg0_pts.length; i++) {
    let d = Math.abs(arg0_pts[i][0] - arg1_year)
    if (d < best_d && Number.isFinite(arg0_pts[i][1])) {
      best_d = d
      best = arg0_pts[i][1]
    }
  }
  return best
}

/**
 * Builds canonical territory pixel index lookup tables across all three areal masks.
 *
 * @param {object} arg0_cfg
 * @param {object} arg1_registry
 *
 * @returns {Map<string, Int32Array>}
 */
function buildTerritoryPixelLookup (arg0_cfg, arg1_registry) {
  let iso2_to_tid = arg1_registry.by_source_key.wid || {}
  let brm_to_tid = arg1_registry.by_source_key.brm || {}
  let gc_to_tid = arg1_registry.by_source_key.gc || {}
  let pixels_by_tid = new Map()

  let addMaskPixels = function (arg0_png_path, arg1_rgb_to_tids) {
    if (!fs.existsSync(arg0_png_path) || arg1_rgb_to_tids.size === 0)
      return
    let png = PNG.sync.read(fs.readFileSync(arg0_png_path))
    let w = png.width
    let h = png.height
    let data = png.data
    let lists = new Map()
    for (let y = 0; y < h; y++) {
      let row = y * w
      for (let x = 0; x < w; x++) {
        let off = (row + x) * 4
        if (data[off + 3] === 0)
          continue
        let code = (data[off] << 16) | (data[off + 1] << 8) | data[off + 2]
        let tids = arg1_rgb_to_tids.get(code)
        if (!tids)
          continue
        let lin = row + x
        for (let k = 0; k < tids.length; k++) {
          let tid = tids[k]
          let arr = lists.get(tid)
          if (!arr) {
            arr = []
            lists.set(tid, arr)
          }
          arr.push(lin)
        }
      }
    }
    lists.forEach((arg0_arr, arg1_tid) => {
      if (!pixels_by_tid.has(arg1_tid))
        pixels_by_tid.set(arg1_tid, Int32Array.from(arg0_arr))
    })
  }

  //1. WID iso2.png
  let iso_csv = path.join(arg0_cfg.admin_modern_root, 'iso2_geocodes.csv')
  let wid_rgb = new Map()
  if (fs.existsSync(iso_csv)) {
    let lines = fs.readFileSync(iso_csv, 'utf8').split(/\r?\n/)
    for (let i = 1; i < lines.length; i++) {
      let parts = lines[i].split(';')
      if (parts.length < 4)
        continue
      let iso2 = parts[0].trim().toUpperCase()
      let rgb = parts[3].split(',').map((arg0_n) => parseInt(arg0_n.trim(), 10))
      let tid = iso2_to_tid[iso2]
      if (tid && rgb.length === 3 && !rgb.some(Number.isNaN)) {
        let code = (rgb[0] << 16) | (rgb[1] << 8) | rgb[2]
        if (!wid_rgb.has(code)) wid_rgb.set(code, [])
        wid_rgb.get(code).push(tid)
      }
    }
  }
  addMaskPixels(path.join(arg0_cfg.admin_modern_root, 'iso2.png'), wid_rgb)

  //2. BRM provinces.png for non-WID historical/subadmin IDs
  let loadCorp = function (arg0_root, arg1_map, arg2_png) {
    let rgb_map = new Map()
    let files = ['country_masks.json', 'subadmin_masks.json']
    let prefixes = ['country', 'subadmin']
    for (let f = 0; f < files.length; f++) {
      let fp = path.join(arg0_root, 'areal_masks', files[f])
      if (!fs.existsSync(fp))
        continue
      let obj = JSON.parse(fs.readFileSync(fp, 'utf8'))
      let entries = Object.entries(obj)
      for (let i = 0; i < entries.length; i++) {
        let [slug, rgbs] = entries[i]
        let tid = arg1_map[`${prefixes[f]}:${slug}`]
        if (!tid || pixels_by_tid.has(tid))
          continue
        for (let r = 0; r < rgbs.length; r++) {
          let [cr, cg, cb] = rgbs[r]
          let code = (cr << 16) | (cg << 8) | cb
          if (!rgb_map.has(code)) rgb_map.set(code, [])
          rgb_map.get(code).push(tid)
        }
      }
    }
    addMaskPixels(path.join(arg0_root, 'areal_masks', arg2_png), rgb_map)
  }
  loadCorp(arg0_cfg.br_mitchell_root, brm_to_tid, 'provinces.png')
  loadCorp(arg0_cfg.gc_root, gc_to_tid, 'provinces.png')

  return pixels_by_tid
}

/**
 * Stage F: Rasterises headline rSNA indicators onto 4320x2160 float32 GeoPNGs.
 *
 * @returns {Promise<{ raster_count: number }>}
 */
async function runStageF () {
  let cfg = loadRsnaConfigs()
  let registry = JSON.parse(fs.readFileSync(path.join(cfg.geom_dir, 'territory_registry.json'), 'utf8'))
  let pixels_by_tid = buildTerritoryPixelLookup(cfg, registry)
  let slices_cache = {}
  let raster_count = 0

  for (let h_idx = 0; h_idx < HEADLINE_INDICATORS.length; h_idx++) {
    let spec = HEADLINE_INDICATORS[h_idx]
    let slice_path = path.join(cfg.slices_dir, `${spec.bucket}.json`)
    if (!fs.existsSync(slice_path))
      continue

    if (!slices_cache[spec.bucket])
      slices_cache[spec.bucket] = JSON.parse(fs.readFileSync(slice_path, 'utf8'))
    let ind_data = slices_cache[spec.bucket][spec.id]
    if (!ind_data)
      continue

    let out_dir = path.join(cfg.rasters_dir, spec.id)
    if (!fs.existsSync(out_dir))
      fs.mkdirSync(out_dir, { recursive: true })

    for (let y_idx = 0; y_idx < SLICE_YEARS.length; y_idx++) {
      let yr = SLICE_YEARS[y_idx]
      let grid = new Float32Array(GRID_W * GRID_H)
      grid.fill(NaN)
      let any_valid = false

      let tid_keys = Object.keys(ind_data)
      for (let t_idx = 0; t_idx < tid_keys.length; t_idx++) {
        let tid = tid_keys[t_idx]
        let px_arr = pixels_by_tid.get(tid)
        if (!px_arr)
          continue
        let series = ind_data[tid][spec.source] || ind_data[tid].harmonised || ind_data[tid].wid || ind_data[tid].br_mitchell
        if (!series || series.length === 0)
          continue
        let val = pickNearestWithinWindow(series, yr)
        if (val === null || !Number.isFinite(val))
          continue
        any_valid = true
        for (let p = 0; p < px_arr.length; p++)
          grid[px_arr[p]] = val
      }

      if (!any_valid)
        continue

      let out_file = path.join(out_dir, `${spec.id}_${yr}.png`)
      await encodeFloat32GeoPNG(out_file, grid, {
        height: GRID_H,
        preserve_nan: true,
        width: GRID_W,
      })
      raster_count++
    }
  }

  console.log(`[Stage F] Rasterised ${raster_count} rSNA 4320x2160 float32 GeoPNGs.`)
  return { raster_count: raster_count }
}

if (require.main === module)
  runStageF()

module.exports = { runStageF: runStageF }
