'use strict'

let fs = require('fs')
let path = require('path')
let zlib = require('zlib')
let { PNG } = require('pngjs')
let { loadRsnaConfigs, normaliseSlug } = require('./rsna_config')

let GRID_W = 4320
let GRID_H = 2160
let HISTORICAL_ISO2 = new Set(['CS', 'DD', 'SU', 'YU'])

/**
 * Loads ALL rows of iso2_geocodes.csv and recursively expands child geocode RGB colours
 * onto every primary ISO2 country (handling multi-province masks like US-CA..US-WY, DE-BY, CN-RU).
 *
 * @param {string} arg0_admin_dir
 *
 * @returns {Array<{ iso2: string, name: string, rgbs: number[][], slug: string, is_historical: boolean }>}
 */
function loadWidIso2List (arg0_admin_dir) {
  let fp = path.join(arg0_admin_dir, 'iso2_geocodes.csv')
  if (!fs.existsSync(fp))
    return []
  let lines = fs.readFileSync(fp, 'utf8').split(/\r?\n/)
  let row_by_code = new Map()
  let ordered_codes = []

  for (let i = 1; i < lines.length; i++) {
    let parts = lines[i].split(';')
    if (parts.length < 4)
      continue
    let code = parts[0].trim().toUpperCase()
    let name = parts[2].trim()
    let rgb_str = (parts[3] || '').trim()
    let rgb = rgb_str ? rgb_str.split(',').map((arg0_n) => parseInt(arg0_n.trim(), 10)) : []
    let has_rgb = rgb.length === 3 && !rgb.some(Number.isNaN)
    let children = (parts[4] || '')
      .split(',')
      .map((arg0_c) => arg0_c.trim().toUpperCase())
      .filter(Boolean)

    if (!code)
      continue
    row_by_code.set(code, {
      children: children,
      code: code,
      name: name,
      rgb: has_rgb ? rgb : null,
    })
    ordered_codes.push(code)
  }

  let out = []
  for (let i = 0; i < ordered_codes.length; i++) {
    let code = ordered_codes[i]
    if (code.length !== 2 || code === 'AN' || code === 'ZZ')
      continue
    let row = row_by_code.get(code)
    let seen_codes = new Set()
    let rgb_dedup = new Map()
    let stack = [code]

    while (stack.length > 0) {
      let cur = stack.pop()
      if (seen_codes.has(cur))
        continue
      seen_codes.add(cur)
      let cur_row = row_by_code.get(cur)
      if (!cur_row)
        continue
      if (cur_row.rgb) {
        let rgb_key = `${cur_row.rgb[0]},${cur_row.rgb[1]},${cur_row.rgb[2]}`
        if (!rgb_dedup.has(rgb_key))
          rgb_dedup.set(rgb_key, cur_row.rgb)
      }
      for (let c = 0; c < cur_row.children.length; c++) {
        let child_code = cur_row.children[c]
        let is_sub_child = child_code.includes('-') || child_code.includes('.') || child_code === 'DD'
        let is_composite_hist = !cur_row.rgb && HISTORICAL_ISO2.has(cur)
        if (child_code && !seen_codes.has(child_code) && (is_sub_child || is_composite_hist))
          stack.push(child_code)
      }
    }

    let rgbs = Array.from(rgb_dedup.values())
    if (rgbs.length === 0)
      continue

    let clean_name = row.name
      .replace(/^the\s+/i, '')
      .replace(/\s*\(Plurinational State of\)/i, '')
      .replace(/\s*\(Islamic Republic of\)/i, '')
      .replace(/\s*\(Bolivarian Republic of\)/i, '')
      .trim()

    out.push({
      is_historical: HISTORICAL_ISO2.has(code),
      iso2: code,
      name: clean_name || row.name,
      rgbs: rgbs,
      slug: normaliseSlug(clean_name || row.name),
    })
  }
  return out
}

/**
 * Scans a 4320x2160 mask PNG once and extracts sorted pixel-index arrays for every matching colour entry.
 *
 * @param {string} arg0_png_path
 * @param {Map<number, string[]>} arg1_rgb_to_keys
 *
 * @returns {Map<string, { bbox: number[], pixels: Int32Array }>}
 */
function extractMasksFromPng (arg0_png_path, arg1_rgb_to_keys) {
  let result = new Map()
  if (!fs.existsSync(arg0_png_path) || arg1_rgb_to_keys.size === 0)
    return result

  let buf = fs.readFileSync(arg0_png_path)
  let png = PNG.sync.read(buf)
  let w = png.width
  let h = png.height
  let data = png.data
  let accum = new Map()

  for (let y = 0; y < h; y++) {
    let row_off = y * w
    for (let x = 0; x < w; x++) {
      let off = (row_off + x) * 4
      let a = data[off + 3]
      if (a === 0)
        continue
      let code = (data[off] << 16) | (data[off + 1] << 8) | data[off + 2]
      let keys = arg1_rgb_to_keys.get(code)
      if (!keys)
        continue
      let lin = row_off + x
      for (let k = 0; k < keys.length; k++) {
        let ent = accum.get(keys[k])
        if (!ent) {
          ent = { min_x: x, max_x: x, min_y: y, max_y: y, list: [] }
          accum.set(keys[k], ent)
        } else {
          if (x < ent.min_x) ent.min_x = x
          if (x > ent.max_x) ent.max_x = x
          if (y < ent.min_y) ent.min_y = y
          if (y > ent.max_y) ent.max_y = y
        }
        ent.list.push(lin)
      }
    }
  }

  accum.forEach((arg0_v, arg1_k) => {
    result.set(arg1_k, {
      bbox: [arg0_v.min_x, arg0_v.min_y, arg0_v.max_x, arg0_v.max_y],
      pixels: Int32Array.from(arg0_v.list),
    })
  })

  return result
}

/**
 * Computes exact sorted-array intersection, IoU, and directional containment fractions between two pixel masks.
 *
 * @param {{ bbox: number[], pixels: Int32Array }} arg0_a
 * @param {{ bbox: number[], pixels: Int32Array }} arg1_b
 *
 * @returns {{ cover_a: number, cover_b: number, inter: number, iou: number }}
 */
function computeMaskMetrics (arg0_a, arg1_b) {
  let ba = arg0_a.bbox
  let bb = arg1_b.bbox
  if (ba[2] < bb[0] || bb[2] < ba[0] || ba[3] < bb[1] || bb[3] < ba[1])
    return { cover_a: 0, cover_b: 0, inter: 0, iou: 0 }

  let pa = arg0_a.pixels
  let pb = arg1_b.pixels
  let i = 0
  let j = 0
  let inter = 0
  let la = pa.length
  let lb = pb.length

  while (i < la && j < lb) {
    if (pa[i] === pb[j]) {
      inter++
      i++
      j++
    } else if (pa[i] < pb[j]) {
      i++
    } else {
      j++
    }
  }

  if (inter === 0)
    return { cover_a: 0, cover_b: 0, inter: 0, iou: 0 }
  let union = la + lb - inter
  return {
    cover_a: inter / la,
    cover_b: inter / lb,
    inter: inter,
    iou: inter / union,
  }
}

/**
 * Applies one Chaikin corner-cutting smoothing pass to a closed ring to remove pixel staircase corners.
 *
 * @param {number[][]} arg0_ring
 *
 * @returns {number[][]}
 */
function smoothClosedRingChaikin (arg0_ring) {
  let ring = arg0_ring
  if (!ring || ring.length < 5)
    return ring
  let n = ring.length - 1
  if (n > 2500)
    return ring
  let out = []
  for (let i = 0; i < n; i++) {
    let p0 = ring[i]
    let p1 = ring[(i + 1) % n]
    let qx = Number((0.75 * p0[0] + 0.25 * p1[0]).toFixed(4))
    let qy = Number((0.75 * p0[1] + 0.25 * p1[1]).toFixed(4))
    let rx = Number((0.25 * p0[0] + 0.75 * p1[0]).toFixed(4))
    let ry = Number((0.25 * p0[1] + 0.75 * p1[1]).toFixed(4))
    out.push([qx, qy], [rx, ry])
  }
  if (out.length > 0)
    out.push([out[0][0], out[0][1]])
  return out
}

/**
 * Normalises a historical or modern territory slug for cross-corpus equivalence matching.
 *
 * @param {string} arg0_name
 *
 * @returns {string}
 */
function normaliseCountryJoinKey (arg0_name) {
  let s = normaliseSlug(arg0_name)
    .replace(/^the_/, '')
    .replace(/_republic_of$/, '')
    .replace(/^republic_of_/, '')
  if (s === 'usa' || s === 'u_s_a') return 'united_states'
  if (s === 'uk' || s === 'great_britain') return 'united_kingdom'
  if (s === 'russian_federation') return 'russia'
  if (s === 'korea_republic_of') return 'south_korea'
  if (s === 'iran_islamic_republic_of') return 'iran'
  if (s === 'viet_nam') return 'vietnam'
  return s
}

/**
 * Detects whether a slug explicitly denotes a distinct historical polity rather than a modern nation-state.
 *
 * @param {string} arg0_slug
 *
 * @returns {boolean}
 */
function isDistinctHistoricalSlug (arg0_slug) {
  let spaced = String(arg0_slug || '').replace(/[._]+/g, ' ')
  return /\b(empire|weimar|west|east|ussr|soviet|all ireland|british|ottoman|cisleithania|transleithania|austria hungary|prussia|yugoslavia|czechoslovakia|north america|1[5-9]\d\d|1860|1900)\b/i.test(spaced)
}

/**
 * Returns a clean human-readable display name for canonical territories.
 *
 * @param {string} arg0_raw
 *
 * @returns {string}
 */
function cleanTerritoryDisplayName (arg0_raw) {
  let slug = normaliseSlug(arg0_raw)
  let overrides = {
    'russian_federation': 'Russia',
    'uk_with_all_ireland': 'United Kingdom (incl. Ireland)',
    'united_states': 'United States',
    'usa': 'United States',
    'ussr': 'USSR',
  }
  if (overrides[slug])
    return overrides[slug]
  return String(arg0_raw || '')
    .replace(/\./g, ' / ')
    .replace(/_/g, ' ')
    .replace(/\b\w/g, (arg0_c) => arg0_c.toUpperCase())
    .replace(/\bUssr\b/g, 'USSR')
    .replace(/\bUk\b/g, 'UK')
    .replace(/\bUsa\b/g, 'USA')
    .replace(/\bGdr\b/g, 'GDR')
    .trim()
}

/**
 * Computes Ramer-Douglas-Peucker simplification on a closed ring (preserving closure).
 *
 * @param {number[][]} arg0_ring
 * @param {number} arg1_tol
 *
 * @returns {number[][]}
 */
function simplifyClosedRing (arg0_ring, arg1_tol) {
  let pts = arg0_ring
  if (pts.length <= 5 || arg1_tol <= 0)
    return pts

  let tol_sq = arg1_tol * arg1_tol
  let keep = new Uint8Array(pts.length)
  keep[0] = 1
  keep[pts.length - 1] = 1
  let stack = [[0, pts.length - 1]]

  while (stack.length > 0) {
    let [s, e] = stack.pop()
    if (e - s <= 1)
      continue
    let ax = pts[s][0]
    let ay = pts[s][1]
    let bx = pts[e][0]
    let by = pts[e][1]
    let dx = bx - ax
    let dy = by - ay
    let len_sq = dx * dx + dy * dy
    let max_d = -1
    let max_i = -1

    for (let i = s + 1; i < e; i++) {
      let px = pts[i][0]
      let py = pts[i][1]
      let d_sq
      if (len_sq === 0) {
        d_sq = (px - ax) * (px - ax) + (py - ay) * (py - ay)
      } else {
        let t = Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / len_sq))
        let qx = ax + t * dx
        let qy = ay + t * dy
        d_sq = (px - qx) * (px - qx) + (py - qy) * (py - qy)
      }
      if (d_sq > max_d) {
        max_d = d_sq
        max_i = i
      }
    }

    if (max_d > tol_sq && max_i !== -1) {
      keep[max_i] = 1
      stack.push([s, max_i], [max_i, e])
    }
  }

  let out = []
  for (let i = 0; i < pts.length; i++) {
    if (keep[i])
      out.push(pts[i])
  }
  return out
}

/**
 * Computes signed shoelace area of a closed lng/lat ring (>0 = CCW exterior).
 *
 * @param {number[][]} arg0_ring
 *
 * @returns {number}
 */
function signedRingArea (arg0_ring) {
  let sum = 0
  for (let i = 0; i < arg0_ring.length - 1; i++) {
    let a = arg0_ring[i]
    let b = arg0_ring[i + 1]
    sum += a[0] * b[1] - b[0] * a[1]
  }
  return sum * 0.5
}

/**
 * Ray-casting point-in-ring test.
 *
 * @param {number[]} arg0_pt
 * @param {number[][]} arg1_ring
 *
 * @returns {boolean}
 */
function pointInRing (arg0_pt, arg1_ring) {
  let x = arg0_pt[0]
  let y = arg0_pt[1]
  let inside = false
  for (let i = 0, j = arg1_ring.length - 1; i < arg1_ring.length; j = i++) {
    let xi = arg1_ring[i][0]
    let yi = arg1_ring[i][1]
    let xj = arg1_ring[j][0]
    let yj = arg1_ring[j][1]
    if (((yi > y) !== (yj > y)) && (x < ((xj - xi) * (y - yi)) / (yj - yi + 1e-18) + xi))
      inside = !inside
  }
  return inside
}

/**
 * Vectorises a binary pixel mask into simplified GeoJSON MultiPolygon rings via pixel-edge tracing.
 *
 * @param {{ bbox: number[], pixels: Int32Array }} arg0_mask
 * @param {number} arg1_simplify_deg
 *
 * @returns {{ coordinates: any[], type: 'MultiPolygon' } | null}
 */
function vectorisePixelMask (arg0_mask, arg1_simplify_deg) {
  let [x0, y0, x1, y1] = arg0_mask.bbox
  let bw = x1 - x0 + 3
  let bh = y1 - y0 + 3
  let ox = x0 - 1
  let oy = y0 - 1

  let grid = new Uint8Array(bw * bh)
  let px = arg0_mask.pixels
  for (let i = 0; i < px.length; i++) {
    let lin = px[i]
    let gy = Math.floor(lin / GRID_W)
    let gx = lin - gy * GRID_W
    grid[(gy - oy) * bw + (gx - ox)] = 1
  }

  //Collect directed boundary edges between grid corners: dir 0=E, 1=S, 2=W, 3=N
  let VW = bw + 1
  let edge_map = new Map()
  let addEdge = function (arg0_u, arg1_v, arg2_dir) {
    let arr = edge_map.get(arg0_u)
    if (!arr) {
      arr = []
      edge_map.set(arg0_u, arr)
    }
    arr.push({ dir: arg2_dir, used: false, v: arg1_v })
  }

  for (let y = 1; y < bh - 1; y++) {
    let row = y * bw
    for (let x = 1; x < bw - 1; x++) {
      if (grid[row + x] === 0)
        continue
      if (grid[(y - 1) * bw + x] === 0)
        addEdge(y * VW + x, y * VW + x + 1, 0)
      if (grid[row + x + 1] === 0)
        addEdge(y * VW + x + 1, (y + 1) * VW + x + 1, 1)
      if (grid[(y + 1) * bw + x] === 0)
        addEdge((y + 1) * VW + x + 1, (y + 1) * VW + x, 2)
      if (grid[row + x - 1] === 0)
        addEdge((y + 1) * VW + x, y * VW + x, 3)
    }
  }

  let rings_lnglat = []
  edge_map.forEach((arg0_edges, arg1_start_u) => {
    for (let e_idx = 0; e_idx < arg0_edges.length; e_idx++) {
      if (arg0_edges[e_idx].used)
        continue

      let cur_u = arg1_start_u
      let cur_edge = arg0_edges[e_idx]
      let grid_pts = []
      let guard = 0
      let max_steps = px.length * 4 + 16

      while (cur_edge && !cur_edge.used && guard < max_steps) {
        guard++
        cur_edge.used = true
        let uy = Math.floor(cur_u / VW)
        let ux = cur_u - uy * VW
        grid_pts.push([ox + ux, oy + uy])

        let next_u = cur_edge.v
        if (next_u === arg1_start_u)
          break

        let next_edges = edge_map.get(next_u)
        if (!next_edges || next_edges.length === 0)
          break

        //Prefer tightest right turn (interior stays on right) to avoid checkerboard crossings
        let preferred_dirs = [
          (cur_edge.dir + 1) & 3,
          cur_edge.dir,
          (cur_edge.dir + 3) & 3,
          (cur_edge.dir + 2) & 3,
        ]
        let picked = null
        for (let d = 0; d < preferred_dirs.length; d++) {
          for (let c = 0; c < next_edges.length; c++) {
            if (!next_edges[c].used && next_edges[c].dir === preferred_dirs[d]) {
              picked = next_edges[c]
              break
            }
          }
          if (picked)
            break
        }
        cur_u = next_u
        cur_edge = picked
      }

      if (grid_pts.length < 4)
        continue

      //Remove colinear intermediate grid vertices before geographic projection
      let compressed = []
      for (let i = 0; i < grid_pts.length; i++) {
        let prev = grid_pts[(i - 1 + grid_pts.length) % grid_pts.length]
        let curr = grid_pts[i]
        let next = grid_pts[(i + 1) % grid_pts.length]
        let dx1 = Math.sign(curr[0] - prev[0])
        let dy1 = Math.sign(curr[1] - prev[1])
        let dx2 = Math.sign(next[0] - curr[0])
        let dy2 = Math.sign(next[1] - curr[1])
        if (dx1 !== dx2 || dy1 !== dy2)
          compressed.push(curr)
      }
      if (compressed.length < 4)
        continue

      let geo_ring = compressed.map((arg0_p) => [
        Number((-180 + (arg0_p[0] / GRID_W) * 360).toFixed(4)),
        Number((90 - (arg0_p[1] / GRID_H) * 180).toFixed(4)),
      ])
      geo_ring.push([geo_ring[0][0], geo_ring[0][1]])

      let smoothed_ring = smoothClosedRingChaikin(geo_ring)
      let simp = simplifyClosedRing(smoothed_ring, arg1_simplify_deg)
      if (simp.length < 4)
        simp = geo_ring
      if (Math.abs(signedRingArea(simp)) > 1e-6)
        rings_lnglat.push(simp)
    }
  })

  if (rings_lnglat.length === 0)
    return null

  //In (lng, lat_up) with screen y_down exterior-on-left edge tracing:
  //exterior boundaries trace CW (signedRingArea < 0), interior holes/lakes trace CCW (signedRingArea > 0).
  //Reverse both to conform to RFC 7946 GeoJSON (CCW outer rings, CW inner holes).
  let outers = []
  let holes = []
  for (let i = 0; i < rings_lnglat.length; i++) {
    let area = signedRingArea(rings_lnglat[i])
    if (area < 0)
      outers.push({ area: -area, holes: [], ring: [...rings_lnglat[i]].reverse() })
    else if (area > 0)
      holes.push([...rings_lnglat[i]].reverse())
  }

  if (outers.length === 0) {
    //Fallback if orientation inverted
    outers = holes.map((arg0_h) => ({
      area: Math.abs(signedRingArea(arg0_h)),
      holes: [],
      ring: [...arg0_h].reverse(),
    }))
    holes = []
  }

  outers.sort((arg0_a, arg1_b) => arg1_b.area - arg0_a.area)
  for (let h_idx = 0; h_idx < holes.length; h_idx++) {
    let h_ring = holes[h_idx]
    let pt = h_ring[0]
    for (let o_idx = outers.length - 1; o_idx >= 0; o_idx--) {
      if (pointInRing(pt, outers[o_idx].ring)) {
        outers[o_idx].holes.push(h_ring)
        break
      }
    }
  }

  return {
    coordinates: outers.map((arg0_o) => [arg0_o.ring, ...arg0_o.holes]),
    type: 'MultiPolygon',
  }
}

/**
 * Computes the midpoint [lng, lat] of the largest outer ring of a GeoJSON MultiPolygon.
 *
 * @param {{ coordinates: any[] } | null} arg0_geom
 *
 * @returns {[number, number]}
 */
function computeLargestPolygonCentroid (arg0_geom) {
  let polys = arg0_geom?.coordinates || []
  let best_area = -1
  let best_center = [0, 0]

  for (let i = 0; i < polys.length; i++) {
    let ring = polys[i]?.[0]
    if (!ring || ring.length < 3)
      continue
    let area = Math.abs(signedRingArea(ring))
    if (area > best_area) {
      best_area = area
      let min_x = Infinity
      let max_x = -Infinity
      let min_y = Infinity
      let max_y = -Infinity
      for (let k = 0; k < ring.length; k++) {
        if (ring[k][0] < min_x) min_x = ring[k][0]
        if (ring[k][0] > max_x) max_x = ring[k][0]
        if (ring[k][1] < min_y) min_y = ring[k][1]
        if (ring[k][1] > max_y) max_y = ring[k][1]
      }
      best_center = [
        Number(((min_x + max_x) * 0.5).toFixed(3)),
        Number(((min_y + max_y) * 0.5).toFixed(3)),
      ]
    }
  }
  return best_center
}

/**
 * Stage D: Vectorises each corpus's authentic areal masks (WID, BR Mitchell, Global Collaboratory)
 * without modern ISO3 substitution, and precomputes cross-corpus overlaps and spatial equivalents.
 *
 * @returns {{ city_count: number, equiv_count: number, total_canonical: number }}
 */
function runStageD () {
  let cfg = loadRsnaConfigs()

  //1. Load WID ISO2 colour lookup (with recursive Other Geocodes expansion) & extract pixels
  let wid_list = loadWidIso2List(cfg.admin_modern_root)
  let wid_rgb_map = new Map()
  let wid_meta = new Map()
  for (let i = 0; i < wid_list.length; i++) {
    let item = wid_list[i]
    let key = `wid:${item.iso2}`
    for (let r = 0; r < item.rgbs.length; r++) {
      let rgb = item.rgbs[r]
      let code = (rgb[0] << 16) | (rgb[1] << 8) | rgb[2]
      if (!wid_rgb_map.has(code))
        wid_rgb_map.set(code, [])
      wid_rgb_map.get(code).push(key)
    }
    wid_meta.set(key, item)
  }
  let wid_masks = extractMasksFromPng(path.join(cfg.admin_modern_root, 'iso2.png'), wid_rgb_map)

  //2. Load BR Mitchell masks (countries + subadmins)
  let brm_rgb_map = new Map()
  let loadBrmJson = function (arg0_file, arg1_prefix) {
    let fp = path.join(cfg.br_mitchell_root, 'areal_masks', arg0_file)
    if (!fs.existsSync(fp))
      return
    let obj = JSON.parse(fs.readFileSync(fp, 'utf8'))
    let entries = Object.entries(obj)
    for (let i = 0; i < entries.length; i++) {
      let [slug, rgbs] = entries[i]
      let key = `brm|${arg1_prefix}:${slug}`
      for (let r = 0; r < rgbs.length; r++) {
        let [cr, cg, cb] = rgbs[r]
        let code = (cr << 16) | (cg << 8) | cb
        if (!brm_rgb_map.has(code))
          brm_rgb_map.set(code, [])
        brm_rgb_map.get(code).push(key)
      }
    }
  }
  loadBrmJson('country_masks.json', 'country')
  loadBrmJson('subadmin_masks.json', 'subadmin')
  let brm_masks = extractMasksFromPng(path.join(cfg.br_mitchell_root, 'areal_masks', 'provinces.png'), brm_rgb_map)

  //3. Load Global Collaboratory masks (countries + subadmins)
  let gc_rgb_map = new Map()
  let loadGcJson = function (arg0_file, arg1_prefix) {
    let fp = path.join(cfg.gc_root, 'areal_masks', arg0_file)
    if (!fs.existsSync(fp))
      return
    let obj = JSON.parse(fs.readFileSync(fp, 'utf8'))
    let entries = Object.entries(obj)
    for (let i = 0; i < entries.length; i++) {
      let [slug, rgbs] = entries[i]
      let key = `gc|${arg1_prefix}:${slug}`
      for (let r = 0; r < rgbs.length; r++) {
        let [cr, cg, cb] = rgbs[r]
        let code = (cr << 16) | (cg << 8) | cb
        if (!gc_rgb_map.has(code))
          gc_rgb_map.set(code, [])
        gc_rgb_map.get(code).push(key)
      }
    }
  }
  loadGcJson('country_masks.json', 'country')
  loadGcJson('subadmin_masks.json', 'subadmin')
  let gc_masks = extractMasksFromPng(path.join(cfg.gc_root, 'areal_masks', 'provinces.png'), gc_rgb_map)

  //4. Register EVERY corpus's own authentic masks without geometry substitution
  let canonical = []
  let by_source_key = { brm: {}, gc: {}, wid: {} }
  let corpus_label = {
    brm: 'BR Mitchell Areal Mask',
    gc: 'Global Collaboratory Areal Mask',
    wid: 'WID Areal Mask',
  }
  let brm_rules = cfg.brm_country_rules?.countries || {}
  let gc_rules = cfg.gc_country_rules?.countries || {}
  let temp_cfg = cfg.temporal_envelopes || {}
  let brm_env_overrides = temp_cfg.brm_envelope_overrides || {}
  let brm_prio_overrides = temp_cfg.brm_priority_overrides || {}
  let wid_display_names = temp_cfg.wid_display_names || {}
  let wid_envelopes = temp_cfg.wid_envelopes || {}
  let explicit_equiv_set = new Set()
  let exp_pairs = temp_cfg.explicit_equivalents || []
  for (let i = 0; i < exp_pairs.length; i++) {
    let pair = exp_pairs[i]
    if (Array.isArray(pair) && pair.length >= 2) {
      explicit_equiv_set.add(`${pair[0]}|${pair[1]}`)
      explicit_equiv_set.add(`${pair[1]}|${pair[0]}`)
    }
  }

  wid_masks.forEach((arg0_mask, arg1_key) => {
    let meta = wid_meta.get(arg1_key)
    let id = `wid_${meta.iso2.toLowerCase()}`
    let display_name = wid_display_names[meta.iso2] || cleanTerritoryDisplayName(meta.name)
    let rec = {
      bbox: arg0_mask.bbox,
      constituent_wid_ids: [],
      corpus: 'wid',
      effective_envelope: wid_envelopes[id] || null,
      envelope_priority: meta.is_historical ? 120 : 100,
      granularity: 'country',
      id: id,
      is_historical: Boolean(meta.is_historical),
      is_polity_envelope: true,
      iso2: meta.iso2,
      join_key: normaliseCountryJoinKey(meta.name),
      mask: arg0_mask,
      mask_source_label: corpus_label.wid,
      name: display_name,
      overlaps: [],
      pixel_count: arg0_mask.pixels.length,
      source_key: meta.iso2,
      spatial_equivalents: [],
    }
    canonical.push(rec)
    by_source_key.wid[meta.iso2] = id
  })

  let registerCorpusMasks = function (arg0_masks, arg1_corpus) {
    let rules_map = arg1_corpus === 'brm' ? brm_rules : gc_rules
    arg0_masks.forEach((arg0_mask, arg1_full_key) => {
      let raw_target = arg1_full_key.slice(arg1_corpus.length + 1)
      let [gran, slug] = raw_target.split(':')
      let clean_gran = gran === 'subadmin' ? 'subadmin' : 'country'
      let norm_slug = normaliseSlug(slug)
      let rule = rules_map[slug] || rules_map[norm_slug] || null
      let has_brm_override = arg1_corpus === 'brm' && Boolean(brm_env_overrides[norm_slug])
      let is_standalone_polity = Boolean(!slug.includes('.') && (rule || has_brm_override))
      let is_hist_slug = Boolean(
        rule?.era_type === 'historical' ||
        isDistinctHistoricalSlug(slug) ||
        (clean_gran === 'subadmin' && !is_standalone_polity)
      )
      let is_polity_env = Boolean(clean_gran === 'country' || is_standalone_polity)
      let eff_env = null
      if (arg1_corpus === 'brm' && Array.isArray(brm_env_overrides[norm_slug])) {
        eff_env = brm_env_overrides[norm_slug]
      } else if (Array.isArray(rule?.valid_years) && rule.valid_years.length === 2) {
        eff_env = [Number(rule.valid_years[0]), Number(rule.valid_years[1])]
      }
      let env_prio = (arg1_corpus === 'brm' && typeof brm_prio_overrides[norm_slug] === 'number')
        ? brm_prio_overrides[norm_slug]
        : (is_hist_slug ? 110 : 100)
      let raw_rule_name = rule?.name && !slug.includes('.') ? String(rule.name).replace(/\u2014/g, '-').trim() : ''
      let display_name = raw_rule_name || cleanTerritoryDisplayName(slug)
      let id = `${arg1_corpus}_${clean_gran}_${norm_slug}`
      let rec = {
        bbox: arg0_mask.bbox,
        constituent_wid_ids: [],
        corpus: arg1_corpus,
        effective_envelope: eff_env,
        envelope_priority: env_prio,
        granularity: clean_gran,
        id: id,
        is_historical: is_hist_slug,
        is_polity_envelope: is_polity_env,
        iso2: null,
        join_key: normaliseCountryJoinKey(slug),
        mask: arg0_mask,
        mask_source_label: corpus_label[arg1_corpus],
        name: display_name,
        overlaps: [],
        pixel_count: arg0_mask.pixels.length,
        source_key: raw_target,
        spatial_equivalents: [],
      }
      canonical.push(rec)
      by_source_key[arg1_corpus][raw_target] = id
      by_source_key[arg1_corpus][`${clean_gran}:${norm_slug}`] = id
    })
  }

  registerCorpusMasks(brm_masks, 'brm')
  registerCorpusMasks(gc_masks, 'gc')

  //Compute bidirectional directional overlaps across all polygon masks & cross-corpus equivalents
  let equiv_count = 0
  let constituent_accum = new Map()
  for (let i = 0; i < canonical.length; i++) {
    let ra = canonical[i]
    for (let j = i + 1; j < canonical.length; j++) {
      let rb = canonical[j]
      let m = computeMaskMetrics(ra.mask, rb.mask)
      if (m.cover_a >= 0.15 || m.cover_b >= 0.15) {
        ra.overlaps.push({
          corpus: rb.corpus,
          cover_other: Number(m.cover_b.toFixed(4)),
          cover_self: Number(m.cover_a.toFixed(4)),
          id: rb.id,
          iou: Number(m.iou.toFixed(4)),
        })
        rb.overlaps.push({
          corpus: ra.corpus,
          cover_other: Number(m.cover_a.toFixed(4)),
          cover_self: Number(m.cover_b.toFixed(4)),
          id: ra.id,
          iou: Number(m.iou.toFixed(4)),
        })
      }
      if (ra.corpus === 'brm' && ra.is_historical && ra.is_polity_envelope && rb.corpus === 'wid' && !rb.is_historical && m.cover_b >= 0.70) {
        let list = constituent_accum.get(ra.id) || []
        list.push({ cover_parent: m.cover_a, id: rb.id })
        constituent_accum.set(ra.id, list)
      } else if (rb.corpus === 'brm' && rb.is_historical && rb.is_polity_envelope && ra.corpus === 'wid' && !ra.is_historical && m.cover_a >= 0.70) {
        let list = constituent_accum.get(rb.id) || []
        list.push({ cover_parent: m.cover_b, id: ra.id })
        constituent_accum.set(rb.id, list)
      }
      let is_explicit_eq = explicit_equiv_set.has(`${ra.id}|${rb.id}`)
      let is_compatible_eq = ra.is_historical === rb.is_historical && (
        m.iou >= 0.80 ||
        (m.iou >= 0.65 && ra.join_key === rb.join_key && !ra.is_historical)
      )
      if (
        ra.corpus !== rb.corpus &&
        ra.is_polity_envelope &&
        rb.is_polity_envelope &&
        (is_explicit_eq || is_compatible_eq)
      ) {
        ra.spatial_equivalents.push({ corpus: rb.corpus, id: rb.id, iou: Number(m.iou.toFixed(4)) })
        rb.spatial_equivalents.push({ corpus: ra.corpus, id: ra.id, iou: Number(m.iou.toFixed(4)) })
        equiv_count++
      }
    }
  }
  for (let i = 0; i < canonical.length; i++) {
    let rec = canonical[i]
    rec.overlaps.sort((arg0_a, arg1_b) =>
      Math.max(arg1_b.cover_self, arg1_b.cover_other) - Math.max(arg0_a.cover_self, arg0_a.cover_other)
    )
    rec.spatial_equivalents.sort((arg0_a, arg1_b) => arg1_b.iou - arg0_a.iou)
    let c_list = constituent_accum.get(rec.id)
    if (c_list && c_list.length > 0) {
      c_list.sort((arg0_a, arg1_b) => arg1_b.cover_parent - arg0_a.cover_parent)
      rec.constituent_wid_ids = c_list.map((arg0_c) => arg0_c.id)
    }
  }

  //5. Vectorise every corpus mask directly from its own raster PNG using Chaikin smoothing + RDP
  let lod0_features = []
  let lod1_features = []
  let registry_clean = []

  for (let i = 0; i < canonical.length; i++) {
    let rec = canonical[i]
    let g0 = vectorisePixelMask(rec.mask, 0.04)
    let g1 = vectorisePixelMask(rec.mask, 0.015)
    if (!g0 && !g1)
      continue

    let centroid = computeLargestPolygonCentroid(g1 || g0)
    let props = {
      centroid: centroid,
      corpus: rec.corpus,
      effective_envelope: rec.effective_envelope,
      envelope_priority: rec.envelope_priority,
      granularity: rec.granularity,
      id: rec.id,
      is_historical: rec.is_historical,
      is_polity_envelope: rec.is_polity_envelope,
      is_rsna: true,
      iso2: rec.iso2,
      mask_source_label: rec.mask_source_label,
      name: rec.name,
      overlaps: rec.overlaps.slice(0, 16),
      pixel_count: rec.pixel_count,
    }
    if (g0)
      lod0_features.push({ type: 'Feature', id: rec.id, properties: props, geometry: g0 })
    if (g1 || g0)
      lod1_features.push({ type: 'Feature', id: rec.id, properties: props, geometry: g1 || g0 })

    registry_clean.push({
      bbox_geo: [
        Number((-180 + (rec.bbox[0] / GRID_W) * 360).toFixed(3)),
        Number((90 - (rec.bbox[3] / GRID_H) * 180).toFixed(3)),
        Number((-180 + ((rec.bbox[2] + 1) / GRID_W) * 360).toFixed(3)),
        Number((90 - (rec.bbox[1] / GRID_H) * 180).toFixed(3)),
      ],
      centroid: centroid,
      constituent_wid_ids: rec.constituent_wid_ids,
      corpus: rec.corpus,
      effective_envelope: rec.effective_envelope,
      envelope_priority: rec.envelope_priority,
      granularity: rec.granularity,
      id: rec.id,
      is_historical: rec.is_historical,
      is_polity_envelope: rec.is_polity_envelope,
      iso2: rec.iso2,
      mask_source_label: rec.mask_source_label,
      name: rec.name,
      overlaps: rec.overlaps.slice(0, 24),
      pixel_count: rec.pixel_count,
      source_key: rec.source_key,
      spatial_equivalents: rec.spatial_equivalents,
    })
  }

  fs.writeFileSync(
    path.join(cfg.geom_dir, 'rsna_territories_lod0.geojson.gz'),
    zlib.gzipSync(Buffer.from(JSON.stringify({ type: 'FeatureCollection', features: lod0_features })))
  )
  fs.writeFileSync(
    path.join(cfg.geom_dir, 'rsna_territories_lod1.geojson.gz'),
    zlib.gzipSync(Buffer.from(JSON.stringify({ type: 'FeatureCollection', features: lod1_features })))
  )

  //6. City point features (also registered in by_source_key & registry_clean for A4 tables)
  let city_features = []
  let city_seen = new Set()
  let appendCities = function (arg0_file, arg1_corpus) {
    if (!fs.existsSync(arg0_file))
      return
    let obj = JSON.parse(fs.readFileSync(arg0_file, 'utf8'))
    let entries = Object.entries(obj)
    for (let i = 0; i < entries.length; i++) {
      let [slug, coords] = entries[i]
      if (!Array.isArray(coords) || coords.length < 2)
        continue
      let cid = `${arg1_corpus}_city_${normaliseSlug(slug)}`
      by_source_key[arg1_corpus][`city:${slug}`] = cid
      by_source_key[arg1_corpus][`city:${normaliseSlug(slug)}`] = cid
      if (city_seen.has(cid))
        continue
      city_seen.add(cid)
      let cname = cleanTerritoryDisplayName(slug)
      let lon = Number(coords[0])
      let lat = Number(coords[1])
      city_features.push({
        type: 'Feature',
        id: cid,
        properties: {
          centroid: [lon, lat],
          corpus: arg1_corpus,
          granularity: 'city',
          id: cid,
          is_rsna: true,
          mask_source_label: corpus_label[arg1_corpus],
          name: cname,
          slug: slug,
        },
        geometry: { type: 'Point', coordinates: [lon, lat] },
      })
      registry_clean.push({
        bbox_geo: [lon, lat, lon, lat],
        centroid: [lon, lat],
        corpus: arg1_corpus,
        granularity: 'city',
        id: cid,
        is_historical: false,
        iso2: null,
        mask_source_label: corpus_label[arg1_corpus],
        name: cname,
        overlaps: [],
        pixel_count: 1,
        source_key: `city:${slug}`,
        spatial_equivalents: [],
      })
    }
  }
  appendCities(path.join(cfg.br_mitchell_root, 'areal_masks', 'city_masks.json'), 'brm')
  appendCities(path.join(cfg.gc_root, 'areal_masks', 'city_masks.json'), 'gc')

  fs.writeFileSync(
    path.join(cfg.geom_dir, 'rsna_cities.geojson.gz'),
    zlib.gzipSync(Buffer.from(JSON.stringify({ type: 'FeatureCollection', features: city_features })))
  )
  fs.writeFileSync(
    path.join(cfg.geom_dir, 'territory_registry.json'),
    JSON.stringify({
      by_source_key: by_source_key,
      canonical_count: registry_clean.length,
      city_count: city_features.length,
      equiv_count: equiv_count,
      territories: registry_clean,
    }, null, 2)
  )

  console.log(`[Stage D] Vectorised ${registry_clean.length} authentic corpus masks (${equiv_count} cross-corpus equivalents) and ${city_features.length} cities.`)
  //Return statement
  return {
    city_count: city_features.length,
    equiv_count: equiv_count,
    total_canonical: registry_clean.length,
  }
}

if (require.main === module)
  runStageD()

module.exports = { runStageD: runStageD }
