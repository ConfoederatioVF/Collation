//Import libraries
let fs = require("node:fs");
let path = require("node:path");
let { PNG } = require("pngjs");

let SVEA_ROOT = path.resolve(__dirname, "..", "..", "..", "..");
let hc = require(path.join(SVEA_ROOT, "histmap/1.data_raw/landuse_Hollinger/core/hollinger_core.js"));
let HK = require(path.join(SVEA_ROOT, "histmap/3.data_transform/population_Substrata.viscount/scripts/viscount_hydrology_kernels.js"));

let HOLLINGER_DIR = path.join(SVEA_ROOT, "histmap/1.data_raw/landuse_Hollinger/landarea/3.rasters");
let PALAEO_RIVERS_JSON = path.join(SVEA_ROOT, "histmap/1.data_raw/landuse_Hollinger/landarea/2.intermediates/palaeo_rivers.json");
let ETOPO_NPZ = path.join(SVEA_ROOT, "histmap/3.data_transform/population_Substrata.viscount/config/carrying_capacity/_static_5m/etopo30s_5m_stats.npz");
let C14_CFG_DIR = path.join(SVEA_ROOT, "histmap/2.data_cleaning/population_c14bazAAR/config");
let WMOBB_PNG = path.join(C14_CFG_DIR, "wmobb_raster.png");
let OUT_DIR = path.join(C14_CFG_DIR, "dynamic_watersheds");

let GRID_H = 2160;
let GRID_W = 4320;
let EPOCHS = [-10000, -9000, -8000, -7000, -6000, -5000, -4000, -3000, -2000, -1000, 0];
let DR = [-1, -1, 0, 1, 1, 1, 0, -1];
let DC = [0, 1, 1, 1, 0, -1, -1, -1];

/**
 * Decodes big-endian RGBA float32 GeoPNG (clamping negative glaciated/water cells to 0).
 * @alias dynamic_watersheds.readRgbaFloat32
 */
function readRgbaFloat32 (arg0_path) {
  let png = PNG.sync.read(fs.readFileSync(arg0_path));
  let n = png.width*png.height;
  let buf = png.data;
  let out = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    let o = i*4;
    if ((buf[o] | buf[o + 1] | buf[o + 2] | buf[o + 3]) === 0) continue;
    let v = buf.readFloatBE(o);
    if (Number.isFinite(v) && v >= 0) out[i] = v;
  }
  return out;
}


/**
 * Decodes big-endian RGBA int32 GeoPNG (`wmobb_raster.png`).
 * @alias dynamic_watersheds.readRgbaInt32
 */
function readRgbaInt32 (arg0_path) {
  let png = PNG.sync.read(fs.readFileSync(arg0_path));
  let n = png.width*png.height;
  let buf = png.data;
  let out = new Int32Array(n);
  for (let i = 0; i < n; i++) {
    let o = i*4;
    if ((buf[o] | buf[o + 1] | buf[o + 2] | buf[o + 3]) === 0) continue;
    out[i] = buf.readInt32BE(o);
  }
  return out;
}


/**
 * Writes big-endian int32 RGBA GeoPNG (`> 0` only) at `compress_level = 1`.
 * @alias dynamic_watersheds.writeRgbaInt32
 */
function writeRgbaInt32 (arg0_arr, arg1_path) {
  let n = GRID_H*GRID_W;
  let png = new PNG({ height: GRID_H, width: GRID_W });
  for (let i = 0; i < n; i++) {
    let v = arg0_arr[i];
    if (v <= 0) continue;
    png.data.writeInt32BE(v, i*4);
  }
  fs.writeFileSync(arg1_path, PNG.sync.write(png, { deflateLevel: 1 }));
}


/**
 * Computes D8 steepest-descent downstream linear pixel index (`-1` if sink/ocean/terminal).
 * @alias dynamic_watersheds.computeD8SteepDn
 */
function computeD8SteepDn (arg0_z_resolved, arg1_land_mask, arg2_cos_lat) {
  let z = arg0_z_resolved;
  let land = arg1_land_mask;
  let cos_v = Float64Array.from(arg2_cos_lat, (v) => Math.max(0.05, v));
  let n_tot = GRID_H*GRID_W;
  let steep_dn = new Int32Array(n_tot).fill(-1);

  for (let r = 0; r < GRID_H; r++) {
    let r_off = r*GRID_W;
    let cv = cos_v[r];
    for (let c = 0; c < GRID_W; c++) {
      let u = r_off + c;
      if (!land[u]) continue;
      let zu = z[u];
      let best_slope = 0.0;
      let best_v = -1;
      for (let k = 0; k < 8; k++) {
        let nr = r + DR[k];
        if (nr < 0 || nr >= GRID_H) continue;
        let nc = ((c + DC[k]) % GRID_W + GRID_W) % GRID_W;
        let v = nr*GRID_W + nc;
        if (!land[v]) continue;
        let drop = zu - z[v];
        if (drop <= 0.0) continue;
        let dist = Math.hypot(DR[k], DC[k]*cv);
        let slope = drop/dist;
        if (slope > best_slope) { best_slope = slope; best_v = v; }
      }
      steep_dn[u] = best_v;
    }
  }
  return steep_dn;
}


/**
 * Builds epoch-dynamic Hollinger WMO watershed GeoPNGs across `-10000..0 AD`.
 * @alias dynamic_watersheds.build
 */
function build (arg0_options) {
  let options = arg0_options || {};
  let epochs = Array.isArray(options.epochs) && options.epochs.length > 0 ? options.epochs : EPOCHS;
  let out_dir = options.out_dir || OUT_DIR;
  fs.mkdirSync(out_dir, { recursive: true });

  let modern_wmobb = readRgbaInt32(WMOBB_PNG);
  let etopo = hc.readNpz(ETOPO_NPZ);
  let z_mean = etopo.z_mean.data;

  let pr = JSON.parse(fs.readFileSync(PALAEO_RIVERS_JSON, "utf8"));
  let interior_idx = Int32Array.from((pr.interior_pairs || []).map((p) => Number(p[0])));
  let shelf_cells = pr.shelf_cells || [];
  let rsl_levels = pr.rsl_levels_m || [];
  let rsl_by_year = pr.rsl_by_year || {};

  let cos_lat = new Float32Array(GRID_H);
  for (let r = 0; r < GRID_H; r++) {
    let lat = 90.0 - (r + 0.5)*(180.0/GRID_H);
    cos_lat[r] = Math.cos(lat*Math.PI/180.0);
  }

  let shelf_windows = {
    doggerland: [400, 470, 2140, 2260],
    kara_laptev: [120, 270, 2900, 3900],
    persian_gulf: [690, 770, 2730, 2850],
    sahul: [1140, 1280, 3680, 3890],
    sundaland: [960, 1180, 3320, 3550]
  };
  let manifest = {
    basin_areas_km2: {},
    epochs: epochs,
    regional_shelf_pixels: {},
    schema_version: "1.0_hollinger_dynamic_watersheds",
    shelf_pixels_added: {},
    submerged_modern_pixels_zeroed: {}
  };

  let n_tot = GRID_H*GRID_W;
  let queue_buf = new Int32Array(n_tot);

  for (let yr of epochs) {
    let la_path = path.join(HOLLINGER_DIR, `land_area_${yr}.png`);
    if (!fs.existsSync(la_path)) throw new Error(`Missing Hollinger land area raster: ${la_path}`);
    let la = readRgbaFloat32(la_path);
    let land = new Uint8Array(n_tot);
    let dyn = new Int32Array(n_tot);
    let zeroed_cnt = 0;

    for (let i = 0; i < n_tot; i++) {
      if (la[i] > 0.0) {
        land[i] = 1;
        dyn[i] = modern_wmobb[i];
      } else if (modern_wmobb[i] > 0) zeroed_cnt++;
    }
    manifest.submerged_modern_pixels_zeroed[String(yr)] = zeroed_cnt;

    let riv_mask = new Uint8Array(n_tot);
    for (let i = 0; i < interior_idx.length; i++) {
      let idx = interior_idx[i];
      if (land[idx]) riv_mask[idx] = 1;
    }

    let yr_rsls = rsl_by_year[String(yr)] || rsl_by_year["0"] || [0.0, 0.0, 0.0];
    let min_rsl = Math.min(...yr_rsls.map(Number));
    let active_rsl_idx = 0;
    for (let li = 0; li < rsl_levels.length; li++) {
      if (Number(rsl_levels[li]) >= min_rsl) { active_rsl_idx = li; break; }
    }
    for (let i = 0; i < shelf_cells.length; i++) {
      let sc = shelf_cells[i];
      let gidx = Number(sc[0]);
      if (!land[gidx]) continue;
      if (sc.length > 2 + active_rsl_idx && sc[2 + active_rsl_idx]) riv_mask[gidx] = 1;
      else if (sc.length > 2 && sc.slice(2).some(Boolean)) riv_mask[gidx] = 1;
    }

    let z_work = Float32Array.from(z_mean);
    let is_sink = new Uint8Array(n_tot);
    for (let i = 0; i < n_tot; i++) {
      if (riv_mask[i] > 0) z_work[i] -= 5.0;
      if (!land[i]) is_sink[i] = 1;
    }

    let z_breached = HK.breachDepressionsLeastCost(z_work, is_sink, riv_mask, cos_lat, GRID_H, GRID_W);
    let z_resolved = HK.resolveFlatsBarnes(z_breached, is_sink, GRID_H, GRID_W);
    let steep_dn = computeD8SteepDn(z_resolved, land, cos_lat);

    //1. Downstream inheritance along D8 flow tree
    let in_deg = new Int32Array(n_tot);
    for (let i = 0; i < n_tot; i++) {
      if (land[i] && steep_dn[i] >= 0) in_deg[steep_dn[i]]++;
    }
    let qh = 0, qt = 0;
    for (let i = 0; i < n_tot; i++) if (land[i] && in_deg[i] === 0) queue_buf[qt++] = i;
    while (qh < qt) {
      let u = queue_buf[qh++];
      let v = steep_dn[u];
      if (v >= 0 && land[v]) {
        if (dyn[u] > 0 && dyn[v] === 0) dyn[v] = dyn[u];
        if (--in_deg[v] === 0) queue_buf[qt++] = v;
      }
    }

    for (let pass = 0; pass < 12; pass++) {
      let updates = [];
      for (let u = 0; u < n_tot; u++) {
        if (land[u] && dyn[u] > 0 && steep_dn[u] >= 0 && dyn[steep_dn[u]] === 0)
          updates.push([steep_dn[u], dyn[u]]);
      }
      if (updates.length === 0) break;
      for (let j = 0; j < updates.length; j++) dyn[updates[j][0]] = updates[j][1];
    }

    //2. Land-constrained BFS across disconnected exposed shelf interfluves
    qh = 0; qt = 0;
    for (let i = 0; i < n_tot; i++) if (land[i] && dyn[i] > 0) queue_buf[qt++] = i;
    while (qh < qt) {
      let u = queue_buf[qh++];
      let b_id = dyn[u];
      let r = Math.trunc(u/GRID_W), c = u - r*GRID_W;
      for (let k = 0; k < 8; k++) {
        let nr = r + DR[k];
        if (nr < 0 || nr >= GRID_H) continue;
        let nc = ((c + DC[k]) % GRID_W + GRID_W) % GRID_W;
        let v = nr*GRID_W + nc;
        if (land[v] && dyn[v] === 0) { dyn[v] = b_id; queue_buf[qt++] = v; }
      }
    }

    let added_cnt = 0;
    let areas_map = new Map();
    for (let i = 0; i < n_tot; i++) {
      if (!land[i] && dyn[i] > 0) throw new Error(`Non-zero basin leaked onto ocean/ice at yr=${yr}`);
      if (land[i] && modern_wmobb[i] <= 0 && dyn[i] > 0) added_cnt++;
      if (dyn[i] > 0) areas_map.set(dyn[i], (areas_map.get(dyn[i]) || 0.0) + la[i]);
    }
    manifest.shelf_pixels_added[String(yr)] = added_cnt;

    let reg_counts = {};
    for (let [rname, [r0, r1, c0, c1]] of Object.entries(shelf_windows)) {
      let cnt = 0;
      for (let r = r0; r < r1; r++) {
        let r_off = r*GRID_W;
        for (let c = c0; c < c1; c++) {
          let i = r_off + c;
          if (land[i] && modern_wmobb[i] <= 0 && dyn[i] > 0) cnt++;
        }
      }
      reg_counts[rname] = cnt;
    }
    manifest.regional_shelf_pixels[String(yr)] = reg_counts;

    let ba = {};
    for (let [b, a] of [...areas_map.entries()].sort((x, y) => x[0] - y[0])) ba[String(b)] = Number(a.toFixed(3));
    manifest.basin_areas_km2[String(yr)] = ba;

    let out_png = path.join(out_dir, `wmobb_hollinger_${yr}.png`);
    writeRgbaInt32(dyn, out_png);
    console.log(`[build_hollinger_dynamic_watersheds] yr=${yr}: shelf_added=${added_cnt}, submerged_zeroed=${zeroed_cnt}, basins=${areas_map.size}`);
  }

  let man_path = path.join(out_dir, "dynamic_watersheds_manifest.json");
  if (!options.epochs) fs.writeFileSync(man_path, JSON.stringify(manifest, null, 2), "utf8");
  return manifest;
}

module.exports = {
  build: build,
  computeD8SteepDn: computeD8SteepDn,
  readRgbaFloat32: readRgbaFloat32,
  readRgbaInt32: readRgbaInt32,
  writeRgbaInt32: writeRgbaInt32
};

if (require.main === module) {
  build();
}
