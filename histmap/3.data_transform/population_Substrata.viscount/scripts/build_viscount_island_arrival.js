//Import libraries
let fs = require("node:fs");
let path = require("node:path");
let { PNG } = require("pngjs");
let { execFileSync } = require("node:child_process");

let SVEA_ROOT = path.resolve(__dirname, "..", "..", "..", "..");
let hc = require(path.join(SVEA_ROOT, "histmap/1.data_raw/landuse_Hollinger/core/hollinger_core.js"));
let { smoothstep } = require(path.join(SVEA_ROOT, "histmap/1.data_raw/landuse_Hollinger/climate/pipeline/C_classify_climate.js"));

let GRID_H = 2160;
let GRID_W = 4320;

/**
 * Reads big-endian float32 RGBA GeoPNG (NaN/non-finite mapped to `0.0`).
 * @alias viscount_hollinger_caches.readF32Geopng
 */
function readF32Geopng (arg0_path) {
  let png = PNG.sync.read(fs.readFileSync(arg0_path));
  let n = GRID_H*GRID_W;
  let out = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    let v = png.data.readFloatBE(i*4);
    if (Number.isFinite(v)) out[i] = v;
  }
  return out;
}


/**
 * Reads big-endian uint32 RGBA GeoPNG.
 * @alias viscount_hollinger_caches.readU32Geopng
 */
function readU32Geopng (arg0_path) {
  let png = PNG.sync.read(fs.readFileSync(arg0_path));
  let n = GRID_H*GRID_W;
  let out = new Uint32Array(n);
  for (let i = 0; i < n; i++) out[i] = png.data.readUInt32BE(i*4);
  return out;
}


/**
 * Writes big-endian float32 RGBA GeoPNG (clamping `<= 0` or non-finite to `0`).
 * @alias viscount_hollinger_caches.writeF32Geopng
 */
function writeF32Geopng (arg0_path, arg1_grid) {
  let n = GRID_H*GRID_W;
  let png = new PNG({ height: GRID_H, width: GRID_W });
  for (let i = 0; i < n; i++) {
    let v = arg1_grid[i];
    if (Number.isFinite(v) && v > 0.0) png.data.writeFloatBE(v, i*4);
  }
  fs.writeFileSync(arg0_path, PNG.sync.write(png, { deflateLevel: 3 }));
}


/**
 * Writes signed float32 RGBA GeoPNG (`-99999` fallback for non-finite).
 * @alias viscount_hollinger_caches.writeF32SignedGeopng
 */
function writeF32SignedGeopng (arg0_path, arg1_grid) {
  let n = GRID_H*GRID_W;
  let png = new PNG({ height: GRID_H, width: GRID_W });
  for (let i = 0; i < n; i++) {
    let v = Number.isFinite(arg1_grid[i]) ? arg1_grid[i] : -99999.0;
    png.data.writeFloatBE(v, i*4);
  }
  fs.writeFileSync(arg0_path, PNG.sync.write(png, { deflateLevel: 3 }));
}


/**
 * Computes periodic-X Euclidean distance to nonzero cells in a `Uint8Array(H*W)` mask.
 * @alias viscount_hollinger_caches.periodicEdt
 */
function periodicEdt (arg0_mask) {
  let pad = 120;
  let ext_w = GRID_W + 2*pad;
  let non_src = new Uint8Array(GRID_H*ext_w);
  for (let r = 0; r < GRID_H; r++) {
    let s_off = r*GRID_W, d_off = r*ext_w;
    for (let c = 0; c < pad; c++) non_src[d_off + c] = arg0_mask[s_off + GRID_W - pad + c] ? 0 : 1;
    for (let c = 0; c < GRID_W; c++) non_src[d_off + pad + c] = arg0_mask[s_off + c] ? 0 : 1;
    for (let c = 0; c < pad; c++) non_src[d_off + pad + GRID_W + c] = arg0_mask[s_off + c] ? 0 : 1;
  }
  let { dist } = hc.distanceTransformEDT(non_src, GRID_H, ext_w);
  let out = new Float32Array(GRID_H*GRID_W);
  for (let r = 0; r < GRID_H; r++)
    for (let c = 0; c < GRID_W; c++) out[r*GRID_W + c] = dist[r*ext_w + pad + c];
  return out;
}


/**
 * Separable 2D binary maximum filter with `(clamp Y, clamp/wrap X)` window size `arg1_size`.
 * @alias viscount_hollinger_caches.maximumFilterBinary
 */
function maximumFilterBinary (arg0_mask, arg1_size, arg2_wrap_x) {
  let rad = Math.trunc(arg1_size/2);
  let h = GRID_H, w = GRID_W;
  let tmp = new Uint8Array(h*w);
  let out = new Uint8Array(h*w);

  for (let r = 0; r < h; r++) {
    let row = r*w;
    for (let c = 0; c < w; c++) {
      let hit = 0;
      for (let dc = -rad; dc <= rad; dc++) {
        let sc = c + dc;
        if (arg2_wrap_x) sc = ((sc % w) + w) % w;
        else if (sc < 0 || sc >= w) continue;
        if (arg0_mask[row + sc]) { hit = 1; break; }
      }
      tmp[row + c] = hit;
    }
  }
  for (let r = 0; r < h; r++) {
    let d_row = r*w;
    let r0 = Math.max(0, r - rad), r1 = Math.min(h - 1, r + rad);
    for (let c = 0; c < w; c++) {
      let hit = 0;
      for (let rr = r0; rr <= r1; rr++) if (tmp[rr*w + c]) { hit = 1; break; }
      out[d_row + c] = hit;
    }
  }
  return out;
}


/**
 * Separable box filter matching `scipy.ndimage.uniform_filter(..., mode=('nearest', 'wrap'))`.
 */
function uniformFilterPeriodicX (arg0_arr, arg1_size) {
  let rad = Math.trunc(arg1_size/2);
  let h = GRID_H, w = GRID_W;
  let tmp = new Float32Array(h*w), out = new Float32Array(h*w);
  let inv = 1.0/(2*rad + 1);
  for (let r = 0; r < h; r++) {
    let row = r*w;
    for (let c = 0; c < w; c++) {
      let s = 0;
      for (let dc = -rad; dc <= rad; dc++) s += arg0_arr[row + (((c + dc) % w + w) % w)];
      tmp[row + c] = s*inv;
    }
  }
  for (let r = 0; r < h; r++) {
    let row = r*w;
    for (let c = 0; c < w; c++) {
      let s = 0;
      for (let dr = -rad; dr <= rad; dr++) {
        let rr = Math.max(0, Math.min(h - 1, r + dr));
        s += tmp[rr*w + c];
      }
      out[row + c] = s*inv;
    }
  }
  return out;
}


/**
 * Separable Gaussian filter matching `scipy.ndimage.gaussian_filter(..., mode=('nearest', 'wrap'))`.
 */
function gaussianFilterPeriodicX (arg0_arr, arg1_sigma) {
  let sigma = arg1_sigma;
  let rad = Math.ceil(4.0*sigma);
  let k = new Float64Array(2*rad + 1);
  let ksum = 0;
  for (let d = -rad; d <= rad; d++) {
    let w = Math.exp(-(d*d)/(2.0*sigma*sigma));
    k[d + rad] = w;
    ksum += w;
  }
  for (let i = 0; i < k.length; i++) k[i] /= ksum;

  let h = GRID_H, w = GRID_W;
  let tmp = new Float32Array(h*w), out = new Float32Array(h*w);
  for (let r = 0; r < h; r++) {
    let row = r*w;
    for (let c = 0; c < w; c++) {
      let s = 0;
      for (let d = -rad; d <= rad; d++) s += k[d + rad]*arg0_arr[row + (((c + d) % w + w) % w)];
      tmp[row + c] = s;
    }
  }
  for (let r = 0; r < h; r++) {
    let row = r*w;
    for (let c = 0; c < w; c++) {
      let s = 0;
      for (let d = -rad; d <= rad; d++) {
        let rr = Math.max(0, Math.min(h - 1, r + d));
        s += k[d + rad]*tmp[rr*w + c];
      }
      out[row + c] = s;
    }
  }
  return out;
}


/**
 * Builds `config/carrying_capacity/global_island_arrival_year.png`.
 * @alias viscount_hollinger_caches.buildGlobalIslandArrivalRaster
 */
function buildGlobalIslandArrivalRaster (arg0_cfg_dir, arg1_max_la, arg2_lat_1d, arg3_lon_1d, arg4_la_modern) {
  let cfg_dir = arg0_cfg_dir, max_la = arg1_max_la, lat_1d = arg2_lat_1d, lon_1d = arg3_lon_1d, la_modern = arg4_la_modern;
  let cc_dir = path.join(cfg_dir, "carrying_capacity");
  fs.mkdirSync(cc_dir, { recursive: true });

  let pad = 120;
  let ext_w = GRID_W + 2*pad;
  let land_ever = new Uint8Array(GRID_H*GRID_W);
  let land_pad = new Uint8Array(GRID_H*ext_w);
  for (let r = 0; r < GRID_H; r++) {
    for (let c = 0; c < GRID_W; c++) land_ever[r*GRID_W + c] = max_la[r*GRID_W + c] > 0.0 ? 1 : 0;
    for (let c = 0; c < pad; c++) land_pad[r*ext_w + c] = land_ever[r*GRID_W + GRID_W - pad + c];
    for (let c = 0; c < GRID_W; c++) land_pad[r*ext_w + pad + c] = land_ever[r*GRID_W + c];
    for (let c = 0; c < pad; c++) land_pad[r*ext_w + pad + GRID_W + c] = land_ever[r*GRID_W + c];
  }

  let { labels: lbl_pad, num_labels } = hc.connectedComponents8(land_pad, GRID_H, ext_w);
  let comp_sizes = new Int32Array(num_labels + 1);
  for (let i = 0; i < lbl_pad.length; i++) comp_sizes[lbl_pad[i]]++;
  let lbl = new Int32Array(GRID_H*GRID_W);
  for (let r = 0; r < GRID_H; r++)
    for (let c = 0; c < GRID_W; c++) lbl[r*GRID_W + c] = lbl_pad[r*ext_w + pad + c];

  let arrival = new Float32Array(GRID_H*GRID_W).fill(-99999.0);
  let tagBoxComponents = (la0, la1, lo0, lo1, max_px, yr_val) => {
    let hit_ids = new Set();
    for (let r = 0; r < GRID_H; r++) {
      let la = lat_1d[r];
      if (la < la0 || la > la1) continue;
      for (let c = 0; c < GRID_W; c++) {
        let lo = lon_1d[c];
        if (lo < lo0 || lo > lo1) continue;
        let idx = r*GRID_W + c;
        if (land_ever[idx] && lbl[idx] > 0) hit_ids.add(lbl[idx]);
      }
    }
    for (let i = 0; i < lbl.length; i++) {
      let cid = lbl[i];
      if (hit_ids.has(cid) && comp_sizes[cid] <= max_px) arrival[i] = yr_val;
    }
  };

  for (let r = 0; r < GRID_H; r++) if (lat_1d[r] <= -60.0) arrival.fill(99999.0, r*GRID_W, (r + 1)*GRID_W);

  let sub_cids = new Set();
  for (let r = 0; r < GRID_H; r++) {
    let la = lat_1d[r];
    if (la > -45.5) continue;
    for (let c = 0; c < GRID_W; c++) {
      let lo = lon_1d[c];
      if (la >= -56.0 && lo >= -76.5 && lo <= -63.0) continue;
      let idx = r*GRID_W + c;
      if (land_ever[idx] && lbl[idx] > 0 && comp_sizes[lbl[idx]] <= 5000) sub_cids.add(lbl[idx]);
    }
  }
  for (let i = 0; i < lbl.length; i++) if (sub_cids.has(lbl[i])) arrival[i] = 99999.0;

  let uninhabited = [
    [79.0, 82.5, 35.0, 66.0, 5000, 99999.0],
    [70.5, 71.5, -9.5, -7.5, 500, 99999.0],
    [75.5, 77.5, 148.0, 159.0, 600, 99999.0],
    [-40.6, -40.0, -10.3, -9.6, 200, 99999.0],
    [-20.7, -20.3, -29.5, -28.7, 200, 99999.0],
    [-31.6, -29.0, -179.2, -177.5, 200, 99999.0],
    [-39.5, -37.0, 76.5, 78.5, 200, 99999.0],
    [5.0, 20.0, -115.0, -86.5, 400, 99999.0],
    [59.0, 84.0, -74.5, -10.5, 90000, -2500.0]
  ];
  for (let s of uninhabited) tagBoxComponents(...s);

  let mod_ever = null, lbl_m = null, cs_m = null, mod_cont = null;
  let tagModDilated = (la0, la1, lo0, lo1, max_c, dil_sz, valid_fn, val, wrap_lon) => {
    let ids = new Set();
    for (let r = 0; r < GRID_H; r++) {
      let la = lat_1d[r];
      if (la < la0 || la > la1) continue;
      for (let c = 0; c < GRID_W; c++) {
        let lo = lon_1d[c];
        let lon_ok = wrap_lon ? (lo >= 177.0 || lo <= -177.0) : (lo >= lo0 && lo <= lo1);
        let idx = r*GRID_W + c;
        if (mod_ever[idx] && lon_ok && lbl_m[idx] > 0 && cs_m[lbl_m[idx]] <= max_c) ids.add(lbl_m[idx]);
      }
    }
    let sub = new Uint8Array(GRID_H*GRID_W);
    for (let i = 0; i < sub.length; i++) if (ids.has(lbl_m[i])) sub[i] = 1;
    if (dil_sz > 1) sub = maximumFilterBinary(sub, dil_sz, false);
    for (let r = 0; r < GRID_H; r++) {
      for (let c = 0; c < GRID_W; c++) {
        let i = r*GRID_W + c;
        if (sub[i] && valid_fn(r, c, i)) arrival[i] = val;
      }
    }
  };

  if (la_modern) {
    mod_ever = new Uint8Array(GRID_H*GRID_W);
    for (let i = 0; i < mod_ever.length; i++) mod_ever[i] = la_modern[i] > 0.0 ? 1 : 0;
    let res_m = hc.connectedComponents8(mod_ever, GRID_H, GRID_W);
    lbl_m = res_m.labels;
    cs_m = new Int32Array(res_m.num_labels + 1);
    for (let i = 0; i < lbl_m.length; i++) cs_m[lbl_m[i]]++;
    mod_cont = new Uint8Array(GRID_H*GRID_W);
    for (let i = 0; i < lbl_m.length; i++) if (cs_m[lbl_m[i]] > 100000) mod_cont[i] = 1;
    tagModDilated(62.5, 83.5, -126.0, -61.0, 40000, 5, (r, c, i) => land_ever[i] && !mod_cont[i], -2500.0, false);
    for (let r = 0; r < GRID_H; r++) {
      if (lat_1d[r] < 74.35 || lat_1d[r] > 83.5) continue;
      for (let c = 0; c < GRID_W; c++) {
        if (lon_1d[c] >= -126.0 && lon_1d[c] <= -61.0 && land_ever[r*GRID_W + c]) arrival[r*GRID_W + c] = -2500.0;
      }
    }
  } else tagBoxComponents(62.5, 83.5, -126.0, -61.0, 30000, -2500.0);

  let island_specs = [
    [51.0, 55.5, 172.0, 180.0, 1200, -6500.0],
    [51.0, 55.5, -180.0, -165.0, 1200, -6500.0],
    [35.7, 36.2, 14.1, 14.7, 100, -6500.0],
    [43.6, 50.9, 145.5, 156.6, 1200, -5000.0],
    [17.5, 23.5, -85.2, -65.0, 5000, -4500.0],
    [11.3, 18.6, -65.0, -59.0, 800, -3000.0],
    [38.5, 40.2, 1.1, 4.5, 500, -2500.0],
    [13.0, 13.4, -59.8, -59.4, 200, -1600.0],
    [13.0, 21.0, 144.0, 146.5, 400, -1500.0],
    [6.8, 8.5, 134.0, 135.2, 400, -1500.0],
    [-23.0, -10.5, 163.5, 171.0, 1200, -1100.0],
    [-22.0, -12.0, 174.0, 180.0, 1200, -1000.0],
    [-22.0, -12.0, -180.0, -168.0, 1200, -1000.0],
    [-1.0, 12.8, 71.5, 74.0, 400, -500.0],
    [27.4, 29.6, -18.5, -13.2, 800, 0.0],
    [-4.5, 12.5, 137.0, 180.0, 400, 0.0],
    [-4.5, 12.5, -180.0, -155.0, 400, 0.0],
    [-26.0, -11.5, 42.5, 51.0, 15000, 500.0],
    [61.2, 62.7, -8.0, -5.8, 400, 600.0],
    [17.6, 18.6, -78.5, -76.0, 500, 600.0],
    [-13.2, -11.0, 42.8, 45.5, 500, 700.0],
    [20.8, 27.5, -79.5, -70.5, 2000, 700.0],
    [63.0, 67.2, -25.2, -12.8, 6000, 874.0],
    [-28.0, -4.0, -168.0, -130.0, 1200, 900.0],
    [18.5, 29.0, -179.0, -154.0, 1200, 1000.0],
    [-28.0, -24.0, -131.0, -104.0, 400, 1200.0],
    [-47.8, -33.8, 165.5, 178.5, 8000, 1280.0],
    [30.0, 33.3, -17.5, -15.5, 400, 1420.0],
    [36.8, 39.9, -31.6, -24.8, 600, 1439.0],
    [14.5, 17.5, -25.8, -22.3, 500, 1462.0],
    [-0.5, 2.0, 6.2, 7.8, 400, 1493.0],
    [-44.8, -43.4, -177.5, -175.5, 400, 1500.0],
    [-16.5, -15.5, -6.2, -5.2, 200, 1502.0],
    [-4.2, -3.5, -33.0, -32.0, 200, 1503.0],
    [-34.5, -25.5, -82.0, -78.5, 300, 1574.0],
    [32.0, 32.7, -65.2, -64.4, 200, 1609.0],
    [-20.5, -3.5, 45.5, 73.5, 2500, 1770.0],
    [-22.0, -19.0, 54.8, 64.0, 500, 1638.0],
    [-52.8, -50.8, -61.8, -57.4, 1200, 1764.0],
    [-29.3, -28.8, 167.7, 168.2, 200, 1788.0],
    [-8.3, -7.6, -14.8, -14.0, 200, 1815.0],
    [-37.5, -36.8, -12.7, -11.9, 200, 1816.0],
    [54.4, 55.6, 165.0, 168.5, 400, 1826.0],
    [-12.5, -10.2, 96.5, 106.0, 200, 1826.0],
    [24.5, 27.8, 141.0, 142.8, 300, 1830.0],
    [-1.8, 2.0, -92.5, -88.8, 600, 1832.0],
    [-31.8, -31.3, 158.8, 159.3, 200, 1834.0],
    [74.0, 81.5, 10.0, 35.0, 5000, 1900.0]
  ];
  for (let s of island_specs) tagBoxComponents(...s);

  for (let r = 0; r < GRID_H; r++) {
    if (lat_1d[r] < 77.82 || lat_1d[r] > 81.8) continue;
    for (let c = 0; c < GRID_W; c++) {
      if (lon_1d[c] >= 88.5 && lon_1d[c] <= 109.0 && land_ever[r*GRID_W + c]) arrival[r*GRID_W + c] = 99999.0;
    }
  }
  if (la_modern) {
    tagModDilated(74.2, 81.5, 73.5, 92.5, 2000, 5, (r, c, i) => land_ever[i] && !mod_cont[i] && lat_1d[r] >= 74.0, 99999.0, false);
    tagModDilated(70.45, 77.5, 50.5, 70.0, 15000, 7, (r, c, i) => land_ever[i] && !mod_cont[i] && lat_1d[r] >= 70.45 && lon_1d[c] <= 70.0, 1870.0, false);
    tagModDilated(70.5, 71.8, 177.0, -177.0, 2000, 3, (r, c, i) => land_ever[i] && !mod_cont[i], 1926.0, true);
  }
  for (let r = 0; r < GRID_H; r++) if (lat_1d[r] <= -60.0) arrival.fill(99999.0, r*GRID_W, (r + 1)*GRID_W);

  writeF32SignedGeopng(path.join(cc_dir, "global_island_arrival_year.png"), arrival);
  return arrival;
}


/**
 * Builds `hollinger_max_la.png`, `hollinger_ever_ice_or_lake.png` & `hollinger_paleoshelf_owner.png`.
 * @alias viscount_hollinger_caches.buildPaleoshelfAndExclusionCaches
 */
function buildPaleoshelfAndExclusionCaches (arg0_project_root, arg1_cfg_dir, arg2_lat_1d) {
  let project_root = arg0_project_root, cfg_dir = arg1_cfg_dir, lat_1d = arg2_lat_1d;
  let la_dir = path.join(project_root, "histmap/1.data_raw/landuse_Hollinger/landarea/3.rasters");
  let man_path = path.join(cfg_dir, "hollinger_paleoshelf_manifest.json");
  if (!fs.existsSync(man_path))
    execFileSync("node", [path.join(__dirname, "build_hollinger_paleoshelf_cache.js")], { cwd: project_root, stdio: "inherit" });

  let man = JSON.parse(fs.readFileSync(man_path, "utf8"));
  let masks_dict = man.masks || {};
  let sz = GRID_H*GRID_W;
  let max_la = new Float32Array(sz);
  let ever_ice = new Uint8Array(sz);
  let key_set = new Set(["land_area_-10000.png", "land_area_-5000.png", "land_area_1500.png", "land_area_1900.png", "land_area_2026.png"]);

  for (let f of fs.readdirSync(la_dir).filter((n) => n.startsWith("land_area_") && n.endsWith(".png")).sort()) {
    let la = readF32Geopng(path.join(la_dir, f));
    let is_key = key_set.has(f);
    for (let i = 0; i < sz; i++) {
      if (la[i] > 0.0 && la[i] > max_la[i]) max_la[i] = la[i];
      if (is_key && la[i] < 0.0) ever_ice[i] = 1;
    }
  }

  let land_ever = new Uint8Array(sz);
  for (let i = 0; i < sz; i++) land_ever[i] = max_la[i] > 0.0 ? 1 : 0;
  let adj_land = maximumFilterBinary(land_ever, 3, false);
  let ever_ice_or_lake = new Uint8Array(sz);
  for (let i = 0; i < sz; i++) ever_ice_or_lake[i] = (ever_ice[i] || (!land_ever[i] && adj_land[i])) ? 1 : 0;

  writeF32Geopng(path.join(cfg_dir, "hollinger_max_la.png"), max_la);
  let el_png = new PNG({ height: GRID_H, width: GRID_W });
  for (let i = 0; i < sz; i++) {
    if (ever_ice_or_lake[i]) {
      let o = i*4;
      el_png.data[o] = 255; el_png.data[o + 1] = 255; el_png.data[o + 2] = 255; el_png.data[o + 3] = 255;
    }
  }
  fs.writeFileSync(path.join(cfg_dir, "hollinger_ever_ice_or_lake.png"), PNG.sync.write(el_png, { deflateLevel: 3 }));

  let owner_seed = new Uint8Array(sz);
  for (let [rel_mask, code] of Object.entries(masks_dict)) {
    let mp = path.join(project_root, rel_mask);
    if (!fs.existsSync(mp)) continue;
    let mp_png = PNG.sync.read(fs.readFileSync(mp));
    for (let i = 0; i < sz; i++) {
      let o = i*4;
      if (mp_png.data[o + 3] > 0 && (mp_png.data[o] | mp_png.data[o + 1] | mp_png.data[o + 2]) !== 0)
        owner_seed[i] = Number(code);
    }
  }

  let pad = 180, ext_w = GRID_W + 2*pad;
  let seed_pad = new Uint8Array(GRID_H*ext_w);
  let non_src = new Uint8Array(GRID_H*ext_w);
  for (let r = 0; r < GRID_H; r++) {
    for (let c = 0; c < pad; c++) seed_pad[r*ext_w + c] = owner_seed[r*GRID_W + GRID_W - pad + c];
    for (let c = 0; c < GRID_W; c++) seed_pad[r*ext_w + pad + c] = owner_seed[r*GRID_W + c];
    for (let c = 0; c < pad; c++) seed_pad[r*ext_w + pad + GRID_W + c] = owner_seed[r*GRID_W + c];
  }
  for (let i = 0; i < seed_pad.length; i++) non_src[i] = seed_pad[i] > 0 ? 0 : 1;
  let { nn_col, nn_row } = hc.distanceTransformEDT(non_src, GRID_H, ext_w);

  let out_owner = new Uint8Array(sz);
  let po_png = new PNG({ height: GRID_H, width: GRID_W });
  for (let r = 0; r < GRID_H; r++) {
    let north_ant = lat_1d[r] >= -60.0;
    for (let c = 0; c < GRID_W; c++) {
      let i = r*GRID_W + c;
      if (owner_seed[i] > 0) out_owner[i] = owner_seed[i];
      else if (max_la[i] > 0.0 && north_ant) {
        let ei = r*ext_w + pad + c;
        out_owner[i] = seed_pad[nn_row[ei]*ext_w + nn_col[ei]];
      }
      if (out_owner[i] > 0) {
        po_png.data[i*4] = out_owner[i];
        po_png.data[i*4 + 3] = 255;
      }
    }
  }
  fs.writeFileSync(path.join(cfg_dir, "hollinger_paleoshelf_owner.png"), PNG.sync.write(po_png, { deflateLevel: 3 }));
  return { ever_ice_or_lake: ever_ice_or_lake, max_la: max_la };
}

module.exports = {
  buildGlobalIslandArrivalRaster: buildGlobalIslandArrivalRaster,
  buildPaleoshelfAndExclusionCaches: buildPaleoshelfAndExclusionCaches,
  gaussianFilterPeriodicX: gaussianFilterPeriodicX,
  maximumFilterBinary: maximumFilterBinary,
  periodicEdt: periodicEdt,
  readF32Geopng: readF32Geopng,
  readU32Geopng: readU32Geopng,
  smoothstep: smoothstep,
  uniformFilterPeriodicX: uniformFilterPeriodicX,
  writeF32Geopng: writeF32Geopng,
  writeF32SignedGeopng: writeF32SignedGeopng
};
