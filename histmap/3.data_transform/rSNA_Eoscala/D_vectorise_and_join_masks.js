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
 * Checks whether an inclusive single [start, end] or multi-interval [[s1, e1], ...] envelope contains a year.
 *
 * @param {number[] | number[][] | null | undefined} arg0_env
 * @param {number} arg1_year
 *
 * @returns {boolean}
 */
function isYearInIntervals (arg0_env, arg1_year) {
  if (!Array.isArray(arg0_env) || arg0_env.length === 0)
    return true
  if (Array.isArray(arg0_env[0])) {
    for (let i = 0; i < arg0_env.length; i++) {
      let seg = arg0_env[i]
      if (Array.isArray(seg) && seg.length === 2 && arg1_year >= Number(seg[0]) && arg1_year <= Number(seg[1]))
        return true
    }
    return false
  }
  if (arg0_env.length === 2)
    return arg1_year >= Number(arg0_env[0]) && arg1_year <= Number(arg0_env[1])
  return true
}


/**
 * Builds a pixel mask object with tight bounding box from an array or Int32Array of sorted pixel indices.
 *
 * @param {number[] | Int32Array} arg0_pixels
 *
 * @returns {{ bbox: number[], pixels: Int32Array }}
 */
function buildMaskFromPixelArray (arg0_pixels) {
  let px = arg0_pixels instanceof Int32Array ? arg0_pixels : Int32Array.from(arg0_pixels)
  let min_x = GRID_W
  let min_y = GRID_H
  let max_x = -1
  let max_y = -1
  for (let i = 0; i < px.length; i++) {
    let lin = px[i]
    let y = Math.floor(lin / GRID_W)
    let x = lin - y * GRID_W
    if (x < min_x) min_x = x
    if (x > max_x) max_x = x
    if (y < min_y) min_y = y
    if (y > max_y) max_y = y
  }
  return {
    bbox: [min_x, min_y, max_x, max_y],
    pixels: px,
  }
}


/**
 * Computes exact sorted pixel-set difference `arg0_base \ union(arg1_subtracts)`.
 *
 * @param {{ bbox: number[], pixels: Int32Array }} arg0_base
 * @param {Array<{ bbox: number[], pixels: Int32Array } | null | undefined>} arg1_subtracts
 *
 * @returns {{ bbox: number[], pixels: Int32Array } | null}
 */
function subtractPixelMasks (arg0_base, arg1_subtracts) {
  if (!arg0_base || !arg0_base.pixels || arg0_base.pixels.length === 0)
    return null
  let exclude = new Set()
  for (let s = 0; s < arg1_subtracts.length; s++) {
    let sub = arg1_subtracts[s]
    if (!sub || !sub.pixels)
      continue
    let spx = sub.pixels
    for (let i = 0; i < spx.length; i++)
      exclude.add(spx[i])
  }
  let base_px = arg0_base.pixels
  let kept = []
  for (let i = 0; i < base_px.length; i++) {
    if (!exclude.has(base_px[i]))
      kept.push(base_px[i])
  }
  if (kept.length === 0)
    return null
  return buildMaskFromPixelArray(kept)
}


/**
 * Computes a collision-resistant dual-lane FNV-1a hash of a sorted pixel index list.
 *
 * @param {number[] | Int32Array} arg0_arr
 *
 * @returns {string}
 */
function hashPixelIndices (arg0_arr) {
  let h1 = 0x811c9dc5
  let h2 = 0x9e3779b9
  for (let i = 0; i < arg0_arr.length; i++) {
    let v = arg0_arr[i]
    h1 ^= v
    h1 = Math.imul(h1, 0x01000193)
    h2 ^= (v + i)
    h2 = Math.imul(h2, 0x85ebca6b)
  }
  return `${arg0_arr.length}:${(h1 >>> 0).toString(16)}:${(h2 >>> 0).toString(16)}`
}


/**
 * Merges consecutive or touching inclusive year intervals `[s, e]` into compact sorted form.
 *
 * @param {number[][]} arg0_intervals
 *
 * @returns {number[] | number[][]}
 */
function mergeYearIntervals (arg0_intervals) {
  if (!arg0_intervals || arg0_intervals.length === 0)
    return null
  let sorted = [...arg0_intervals].sort((arg0_a, arg1_b) => arg0_a[0] - arg1_b[0])
  let merged = [[sorted[0][0], sorted[0][1]]]
  for (let i = 1; i < sorted.length; i++) {
    let last = merged[merged.length - 1]
    if (sorted[i][0] <= last[1] + 1)
      last[1] = Math.max(last[1], sorted[i][1])
    else
      merged.push([sorted[i][0], sorted[i][1]])
  }
  return merged.length === 1 ? merged[0] : merged
}


/**
 * Partitions every active polity mask inside a single corpus cleanly per elementary era across `[1750, 2025]`,
 * ensuring zero overlapping pixels inside single-source views while preserving unclipped canonical records as data holders.
 *
 * @param {any[]} arg0_canonical
 * @param {'brm' | 'wid' | 'gc'} arg1_corpus
 * @param {number} [arg2_min_year=1750]
 * @param {number} [arg3_max_year=2025]
 *
 * @returns {{ variants: any[], stats: { clip_variants: number, suppressed: number } }}
 */
function partitionCorpusPolitiesByEra (arg0_canonical, arg1_corpus, arg2_min_year = 1750, arg3_max_year = 2025) {
  let polities = arg0_canonical.filter((arg0_r) =>
    arg0_r.corpus === arg1_corpus && arg0_r.is_polity_envelope && arg0_r.granularity !== 'city'
  )
  let bp_set = new Set([arg2_min_year, arg3_max_year + 1])
  for (let i = 0; i < polities.length; i++) {
    let env = polities[i].effective_envelope
    if (!Array.isArray(env) || env.length === 0)
      continue
    let list = Array.isArray(env[0]) ? env : [env]
    for (let k = 0; k < list.length; k++) {
      let s = Math.max(arg2_min_year, Math.min(arg3_max_year + 1, Number(list[k][0])))
      let e = Math.max(arg2_min_year, Math.min(arg3_max_year + 1, Number(list[k][1]) + 1))
      bp_set.add(s)
      bp_set.add(e)
    }
  }
  let bps = Array.from(bp_set).sort((arg0_a, arg1_b) => arg0_a - arg1_b)
  let segs_by_polity = new Map()
  for (let i = 0; i < polities.length; i++)
    segs_by_polity.set(polities[i].id, new Map())

  for (let b = 0; b < bps.length - 1; b++) {
    let era_start = bps[b]
    let era_end = bps[b + 1] - 1
    if (era_end < era_start)
      continue

    let active = []
    for (let i = 0; i < polities.length; i++) {
      if (isYearInIntervals(polities[i].effective_envelope, era_start))
        active.push(polities[i])
    }
    active.sort((arg0_a, arg1_b) => {
      if ((arg1_b.envelope_priority || 100) !== (arg0_a.envelope_priority || 100))
        return (arg1_b.envelope_priority || 100) - (arg0_a.envelope_priority || 100)
      let ha = arg0_a.is_historical ? 1 : 0
      let hb = arg1_b.is_historical ? 1 : 0
      if (hb !== ha)
        return hb - ha
      if (arg1_b.pixel_count !== arg0_a.pixel_count)
        return arg1_b.pixel_count - arg0_a.pixel_count
      return arg0_a.id.localeCompare(arg1_b.id)
    })

    let owned_px = new Set()
    for (let i = 0; i < active.length; i++) {
      let cand = active[i]
      let px = cand.mask.pixels
      let overlap_cnt = 0
      for (let p = 0; p < px.length; p++) {
        if (owned_px.has(px[p]))
          overlap_cnt++
      }
      if (px.length > 0 && (overlap_cnt / px.length) >= 0.90)
        continue

      let kept = []
      for (let p = 0; p < px.length; p++) {
        if (!owned_px.has(px[p]))
          kept.push(px[p])
      }
      if (kept.length === 0 || (kept.length < 4 && px.length >= 10))
        continue

      for (let p = 0; p < kept.length; p++)
        owned_px.add(kept[p])

      let is_full = (kept.length === px.length)
      let hkey = is_full ? 'FULL' : hashPixelIndices(kept)
      let by_hash = segs_by_polity.get(cand.id)
      let entry = by_hash.get(hkey)
      if (!entry) {
        entry = {
          intervals: [],
          is_full: is_full,
          mask: is_full ? cand.mask : buildMaskFromPixelArray(kept),
        }
        by_hash.set(hkey, entry)
      }
      entry.intervals.push([era_start, era_end])
    }
  }

  let variants = []
  let clip_variants = 0
  let suppressed = 0

  for (let i = 0; i < polities.length; i++) {
    let pol = polities[i]
    let by_hash = segs_by_polity.get(pol.id)
    if (!pol.data_territory_id)
      pol.data_territory_id = pol.id

    if (!by_hash || by_hash.size === 0) {
      pol.is_polity_envelope = false
      suppressed++
      continue
    }

    let full_entry = by_hash.get('FULL')
    if (full_entry) {
      pol.effective_envelope = mergeYearIntervals(full_entry.intervals)
    } else {
      pol.is_polity_envelope = false
    }

    let clip_idx = 0
    by_hash.forEach((arg0_entry) => {
      if (arg0_entry.is_full)
        return
      let vid = `${pol.id}__clip_${clip_idx++}`
      let merged_env = mergeYearIntervals(arg0_entry.intervals)
      variants.push({
        bbox: arg0_entry.mask.bbox,
        constituent_wid_ids: pol.constituent_wid_ids || [],
        corpus: pol.corpus,
        data_territory_id: pol.data_territory_id || pol.id,
        effective_envelope: merged_env,
        envelope_priority: pol.envelope_priority,
        granularity: pol.granularity,
        id: vid,
        is_historical: true,
        is_polity_envelope: true,
        iso2: pol.iso2,
        join_key: pol.join_key,
        mask: arg0_entry.mask,
        mask_source_label: pol.mask_source_label,
        name: pol.name,
        overlaps: [],
        pixel_count: arg0_entry.mask.pixels.length,
        source_key: pol.source_key,
        spatial_equivalents: pol.spatial_equivalents || [],
      })
      clip_variants++
    })
  }

  return {
    variants: variants,
    stats: { clip_variants: clip_variants, suppressed: suppressed },
  }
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
  let canonical_by_id = new Map()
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
  let brm_sub_only = new Set(temp_cfg.brm_subadmin_only_slugs || [])
  let gc_env_overrides = temp_cfg.gc_envelope_overrides || {}
  let gc_prio_overrides = temp_cfg.gc_priority_overrides || {}
  let gc_sub_only = new Set(temp_cfg.gc_subadmin_only_slugs || [])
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

  let pushCanonical = function (arg0_rec) {
    canonical.push(arg0_rec)
    canonical_by_id.set(arg0_rec.id, arg0_rec)
  }

  wid_masks.forEach((arg0_mask, arg1_key) => {
    let meta = wid_meta.get(arg1_key)
    let id = `wid_${meta.iso2.toLowerCase()}`
    let display_name = wid_display_names[meta.iso2] || cleanTerritoryDisplayName(meta.name)
    let rec = {
      bbox: arg0_mask.bbox,
      constituent_wid_ids: [],
      corpus: 'wid',
      data_territory_id: id,
      effective_envelope: wid_envelopes[id] || null,
      envelope_priority: meta.is_historical ? 125 : 100,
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
    pushCanonical(rec)
    by_source_key.wid[meta.iso2] = id
  })

  let registerCorpusMasks = function (arg0_masks, arg1_corpus) {
    let rules_map = arg1_corpus === 'brm' ? brm_rules : gc_rules
    let env_map = arg1_corpus === 'brm' ? brm_env_overrides : gc_env_overrides
    let prio_map = arg1_corpus === 'brm' ? brm_prio_overrides : gc_prio_overrides
    let sub_only_set = arg1_corpus === 'brm' ? brm_sub_only : gc_sub_only

    arg0_masks.forEach((arg0_mask, arg1_full_key) => {
      let raw_target = arg1_full_key.slice(arg1_corpus.length + 1)
      let [gran, slug] = raw_target.split(':')
      let clean_gran = gran === 'subadmin' ? 'subadmin' : 'country'
      let norm_slug = normaliseSlug(slug)
      let rule = rules_map[slug] || rules_map[norm_slug] || null
      let is_sub_only = clean_gran === 'subadmin' && sub_only_set.has(norm_slug)
      let has_override = Boolean(env_map[norm_slug])
      let is_standalone_polity = Boolean(!slug.includes('.') && !is_sub_only && (rule || has_override))
      let is_hist_slug = Boolean(
        rule?.era_type === 'historical' ||
        isDistinctHistoricalSlug(slug) ||
        (clean_gran === 'subadmin' && !is_standalone_polity)
      )
      let is_polity_env = Boolean(
        !is_sub_only &&
        (clean_gran === 'country' || is_standalone_polity)
      )
      let eff_env = null
      if (Array.isArray(env_map[norm_slug])) {
        eff_env = env_map[norm_slug]
      } else if (Array.isArray(rule?.valid_years) && rule.valid_years.length === 2) {
        eff_env = [Number(rule.valid_years[0]), Number(rule.valid_years[1])]
      }
      let env_prio = (typeof prio_map[norm_slug] === 'number')
        ? prio_map[norm_slug]
        : (is_hist_slug ? 110 : 100)
      let raw_rule_name = rule?.name && !slug.includes('.') ? String(rule.name).replace(/\u2014/g, '-').trim() : ''
      let display_name = raw_rule_name || cleanTerritoryDisplayName(slug)
      let id = `${arg1_corpus}_${clean_gran}_${norm_slug}`
      let rec = {
        bbox: arg0_mask.bbox,
        constituent_wid_ids: [],
        corpus: arg1_corpus,
        data_territory_id: id,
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
      pushCanonical(rec)
      by_source_key[arg1_corpus][raw_target] = id
      by_source_key[arg1_corpus][`${clean_gran}:${norm_slug}`] = id
    })
  }

  registerCorpusMasks(brm_masks, 'brm')
  registerCorpusMasks(gc_masks, 'gc')

  //4b. Derive authentic historical difference masks directly from existing authentic masks
  let brm_ge = canonical_by_id.get('brm_country_german_empire')
  let brm_fr = canonical_by_id.get('brm_country_france')
  let brm_fr_1871 = canonical_by_id.get('brm_country_france_1871_1918')
  let brm_dk = canonical_by_id.get('brm_country_denmark')
  if (brm_ge && brm_fr && brm_fr_1871) {
    let alsace = subtractPixelMasks(brm_fr.mask, [brm_fr_1871.mask])
    let pre1871_mask = subtractPixelMasks(brm_ge.mask, [alsace, brm_dk ? brm_dk.mask : null])
    if (pre1871_mask) {
      pushCanonical({
        bbox: pre1871_mask.bbox,
        constituent_wid_ids: [],
        corpus: 'brm',
        data_territory_id: 'brm_country_germany',
        effective_envelope: brm_env_overrides.germany_pre_1871 || [1750, 1870],
        envelope_priority: brm_prio_overrides.germany_pre_1871 || 135,
        granularity: 'country',
        id: 'brm_country_germany_pre_1871',
        is_historical: true,
        is_polity_envelope: true,
        iso2: null,
        join_key: 'germany',
        mask: pre1871_mask,
        mask_source_label: corpus_label.brm,
        name: 'Germany / Prussia (pre-1871)',
        overlaps: [],
        pixel_count: pre1871_mask.pixels.length,
        source_key: 'country:germany',
        spatial_equivalents: [],
      })
    }
  }

  let brm_sd_all = canonical_by_id.get('brm_country_sudan')
  let brm_sd_post = canonical_by_id.get('brm_country_sudan_post_2011')
  if (brm_sd_all && brm_sd_post) {
    let ss_mask = subtractPixelMasks(brm_sd_all.mask, [brm_sd_post.mask])
    if (ss_mask) {
      pushCanonical({
        bbox: ss_mask.bbox,
        constituent_wid_ids: [],
        corpus: 'brm',
        data_territory_id: 'brm_country_sudan',
        effective_envelope: brm_env_overrides.south_sudan || [2011, 2025],
        envelope_priority: brm_prio_overrides.south_sudan || 130,
        granularity: 'country',
        id: 'brm_country_south_sudan',
        is_historical: false,
        is_polity_envelope: true,
        iso2: null,
        join_key: 'south_sudan',
        mask: ss_mask,
        mask_source_label: corpus_label.brm,
        name: 'South Sudan',
        overlaps: [],
        pixel_count: ss_mask.pixels.length,
        source_key: 'country:sudan',
        spatial_equivalents: [],
      })
    }
  }

  let wid_de = canonical_by_id.get('wid_de')
  let wid_dd = canonical_by_id.get('wid_dd')
  if (wid_de && wid_dd) {
    let west_de_mask = subtractPixelMasks(wid_de.mask, [wid_dd.mask])
    if (west_de_mask) {
      pushCanonical({
        bbox: west_de_mask.bbox,
        constituent_wid_ids: [],
        corpus: 'wid',
        data_territory_id: 'wid_de',
        effective_envelope: wid_envelopes.wid_de_west || [1945, 1989],
        envelope_priority: 130,
        granularity: 'country',
        id: 'wid_de_west',
        is_historical: true,
        is_polity_envelope: true,
        iso2: 'DE',
        join_key: 'germany',
        mask: west_de_mask,
        mask_source_label: corpus_label.wid,
        name: 'West Germany (FRG)',
        overlaps: [],
        pixel_count: west_de_mask.pixels.length,
        source_key: 'DE',
        spatial_equivalents: [],
      })
    }
  }

  //4c. Compute exact cross-corpus spatial equivalents & bidirectional overlaps BEFORE era slicing on base canonicals,
  //and also partition each corpus cleanly per elementary era across 1750-2025
  let part_brm = partitionCorpusPolitiesByEra(canonical, 'brm', 1750, 2025)
  let part_wid = partitionCorpusPolitiesByEra(canonical, 'wid', 1750, 2025)
  let part_gc = partitionCorpusPolitiesByEra(canonical, 'gc', 1750, 2025)
  let all_variants = [...part_brm.variants, ...part_wid.variants, ...part_gc.variants]
  for (let i = 0; i < all_variants.length; i++)
    pushCanonical(all_variants[i])
  console.log(
    `[Stage D] Era partitioning: BRM clips=${part_brm.stats.clip_variants} supp=${part_brm.stats.suppressed}, ` +
    `WID clips=${part_wid.stats.clip_variants} supp=${part_wid.stats.suppressed}, ` +
    `GC clips=${part_gc.stats.clip_variants} supp=${part_gc.stats.suppressed}`
  )

  //Compute bidirectional directional overlaps across all polygon masks & cross-corpus equivalents
  let equiv_count = 0
  let constituent_accum = new Map()
  for (let i = 0; i < canonical.length; i++) {
    let ra = canonical[i]
    let ra_is_clip = ra.id.includes('__clip_')
    for (let j = i + 1; j < canonical.length; j++) {
      let rb = canonical[j]
      let rb_is_clip = rb.id.includes('__clip_')
      let m = computeMaskMetrics(ra.mask, rb.mask)
      if (m.cover_a >= 0.08 || m.cover_b >= 0.08) {
        ra.overlaps.push({
          corpus: rb.corpus,
          cover_other: Number(m.cover_b.toFixed(4)),
          cover_self: Number(m.cover_a.toFixed(4)),
          id: rb.id,
          iou: Number(m.iou.toFixed(4)),
          is_polity: Boolean(rb.is_polity_envelope),
        })
        rb.overlaps.push({
          corpus: ra.corpus,
          cover_other: Number(m.cover_a.toFixed(4)),
          cover_self: Number(m.cover_b.toFixed(4)),
          id: ra.id,
          iou: Number(m.iou.toFixed(4)),
          is_polity: Boolean(ra.is_polity_envelope),
        })
      }
      if (ra_is_clip || rb_is_clip)
        continue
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
        (ra.is_polity_envelope || ra.id === 'brm_country_austria_hungary' || ra.id === 'gc_country_austria_hungary') &&
        (rb.is_polity_envelope || rb.id === 'brm_country_austria_hungary' || rb.id === 'gc_country_austria_hungary') &&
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
    let same_polity = rec.overlaps.filter((arg0_o) => arg0_o.corpus === rec.corpus && arg0_o.is_polity)
    let other_ovs = rec.overlaps.filter((arg0_o) => !(arg0_o.corpus === rec.corpus && arg0_o.is_polity))
    let sortFn = function (arg0_a, arg1_b) {
      return Math.max(arg1_b.cover_self, arg1_b.cover_other) - Math.max(arg0_a.cover_self, arg0_a.cover_other)
    }
    same_polity.sort(sortFn)
    other_ovs.sort(sortFn)
    rec.overlaps = [...same_polity, ...other_ovs.slice(0, 20)].map((arg0_o) => ({
      corpus: arg0_o.corpus,
      cover_other: arg0_o.cover_other,
      cover_self: arg0_o.cover_self,
      id: arg0_o.id,
      iou: arg0_o.iou,
    }))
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
      data_territory_id: rec.data_territory_id || rec.id,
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
      overlaps: rec.overlaps,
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
      data_territory_id: rec.data_territory_id || rec.id,
      effective_envelope: rec.effective_envelope,
      envelope_priority: rec.envelope_priority,
      granularity: rec.granularity,
      id: rec.id,
      is_historical: rec.is_historical,
      is_polity_envelope: rec.is_polity_envelope,
      iso2: rec.iso2,
      mask_source_label: rec.mask_source_label,
      name: rec.name,
      overlaps: rec.overlaps,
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
