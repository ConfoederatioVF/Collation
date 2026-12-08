//Import libraries
let AdmZip = require("adm-zip");
let fs = require("node:fs");
let path = require("node:path");

let SVEA_ROOT = path.resolve(__dirname, "..", "..", "..", "..");
let hc = require(path.join(SVEA_ROOT, "histmap/1.data_raw/landuse_Hollinger/core/hollinger_core.js"));

let GRID_H = 2160;
let GRID_W = 4320;
let WTD_TIE_LON = -180.00113;
let WTD_TIE_LAT = 83.13834;
let WTD_DLON = 0.08333385648148148;
let WTD_DLAT = 0.08335496105452367;

let ENDO_EXPLICIT_LAKES = [
  "caspian", "aral", "chad", "tchad", "balkhash", "ysyk", "issyk", "dead sea",
  "van", "urmia", "turkana", "eyre", "poopo", "lop nur", "great salt", "okavango",
  "makgadikgadi", "hamun", "sistan", "ulungur", "uvs", "tuz", "qinghai", "namtso",
  "siling", "natron", "rukwa", "abhe", "al-jauf", "chott", "sebkha", "tengiz", "alakol"
];

let EXORHEIC_SAFEGUARD_LAKES = [
  "victoria", "tanganyika", "malawi", "nyasa", "superior", "michigan", "huron", "erie",
  "ontario", "baikal", "nasser", "toshka", "great bitter", "bitter lake", "qarun",
  "sevan", "hornavan", "evans", "vanajavesi", "great bear", "great slave", "winnipeg",
  "ladoga", "onega", "athabasca", "reindeer", "maracaibo", "albert", "edward", "kivu",
  "tana", "poyang", "dongting", "taihu", "tonle sap"
];

/**
 * Parses ESRI `.dbf` binary header buffer (`offset`, `len`, `type` per column).
 * @alias build_hydro_terrain_5m_cache.openDbfSchema
 */
function openDbfSchema (arg0_buf) {
  let buf = arg0_buf;
  let nrec = buf.readUInt32LE(4);
  let hdr_len = buf.readUInt16LE(8);
  let rec_len = buf.readUInt16LE(10);
  let fields = {};
  let offset = 1;
  let pos = 32;
  while (pos < hdr_len - 1) {
    if (buf[pos] === 0x0d) break;
    let name = buf.toString("ascii", pos, pos + 11).replace(/\0.*$/, "").trim();
    let ftype = String.fromCharCode(buf[pos + 11]);
    let flen = buf[pos + 16];
    fields[name] = [offset, flen, ftype];
    offset += flen;
    pos += 32;
  }
  return { fields: fields, hdr_len: hdr_len, nrec: nrec, rec_len: rec_len };
}


/**
 * Scanline point-in-polygon + boundary rasteriser onto `(2160, 4320)` Uint8Array mask.
 * @alias build_hydro_terrain_5m_cache.rasterisePolygonRings
 */
function rasterisePolygonRings (arg0_rings, arg1_lat_1d, arg2_out_mask) {
  let rings = arg0_rings;
  let lat_1d = arg1_lat_1d;
  let out_mask = arg2_out_mask;

  let xmin = Infinity, xmax = -Infinity, ymin = Infinity, ymax = -Infinity;
  for (let ring of rings) {
    for (let i = 0; i < ring.length; i++) {
      let x = ring[i][0], y = ring[i][1];
      if (x < xmin) xmin = x;
      if (x > xmax) xmax = x;
      if (y < ymin) ymin = y;
      if (y > ymax) ymax = y;
    }
  }
  let r0 = Math.max(0, Math.floor((90.0 - ymax)*GRID_H/180.0));
  let r1 = Math.min(GRID_H - 1, Math.floor((90.0 - ymin)*GRID_H/180.0));
  let c0 = Math.max(0, Math.floor((xmin + 180.0)*GRID_W/360.0));
  let c1 = Math.min(GRID_W - 1, Math.floor((xmax + 180.0)*GRID_W/360.0));

  for (let ring of rings) {
    for (let i = 0; i < ring.length - 1; i++) {
      let x0 = ring[i][0], y0 = ring[i][1], x1 = ring[i + 1][0], y1 = ring[i + 1][1];
      if (Math.abs(x1 - x0) > 180.0) continue;
      let steps = Math.max(1, Math.ceil(Math.max(Math.abs(x1 - x0), Math.abs(y1 - y0))/0.04));
      for (let s = 0; s <= steps; s++) {
        let t = s/steps;
        let cs = Math.max(0, Math.min(GRID_W - 1, Math.floor(((x0 + t*(x1 - x0)) + 180.0)*GRID_W/360.0)));
        let rs = Math.max(0, Math.min(GRID_H - 1, Math.floor((90.0 - (y0 + t*(y1 - y0)))*GRID_H/180.0)));
        out_mask[rs*GRID_W + cs] = 1;
      }
    }
  }
  if (r1 <= r0 && c1 <= c0) return;

  let sx0 = [], sy0 = [], sx1 = [], sy1 = [];
  for (let ring of rings) {
    for (let i = 0; i < ring.length - 1; i++) {
      let x0 = ring[i][0], y0 = ring[i][1], x1 = ring[i + 1][0], y1 = ring[i + 1][1];
      if (Math.abs(x1 - x0) <= 180.0 && y1 !== y0) {
        sx0.push(x0); sy0.push(y0); sx1.push(x1); sy1.push(y1);
      }
    }
  }
  if (sx0.length === 0) return;

  for (let r = r0; r <= r1; r++) {
    let y = lat_1d[r];
    let xs = [];
    for (let k = 0; k < sx0.length; k++) {
      let y0 = sy0[k], y1 = sy1[k];
      let lo = (y0 < y1) ? y0 : y1, hi = (y0 > y1) ? y0 : y1;
      if (lo <= y && y < hi) xs.push(sx0[k] + (y - y0)/(y1 - y0)*(sx1[k] - sx0[k]));
    }
    if (xs.length < 2) continue;
    xs.sort((a, b) => a - b);
    let m = (xs.length >> 1) << 1;
    let r_off = r*GRID_W;
    for (let k = 0; k < m; k += 2) {
      let cl = Math.max(0, Math.ceil((xs[k] + 180.0)*GRID_W/360.0 - 0.5));
      let cr = Math.min(GRID_W - 1, Math.floor((xs[k + 1] + 180.0)*GRID_W/360.0 - 0.5));
      if (cr >= cl) out_mask.fill(1, r_off + cl, r_off + cr + 1);
    }
  }
}


/**
 * Computes exact 5-arcmin terrain decompositions from 30s ETOPO 2022 surface & bed HDF5 NetCDF.
 * @alias build_hydro_terrain_5m_cache.buildEtopo30sStats
 */
async function buildEtopo30sStats (arg0_project_root, arg1_out_dir) {
  let surf_nc = path.join(arg0_project_root, "histmap/1.data_raw/landuse_Hollinger/landarea/1.raw_data/ETOPO_2022_v1_30s_N90W180_surface.nc");
  let bed_nc = path.join(arg0_project_root, "histmap/1.data_raw/landuse_Hollinger/landarea/1.raw_data/ETOPO_2022_v1_30s_N90W180_bed.nc");

  let sz = GRID_H*GRID_W;
  let z_mean = new Float32Array(sz);
  let z_p10 = new Float32Array(sz);
  let z_min = new Float32Array(sz);
  let slope_p25 = new Float32Array(sz);
  let slope_med = new Float32Array(sz);
  let z_bed_p10 = new Float32Array(sz);

  let dy_m = 926.6254, h_30s = 21600, w_30s = 43200, chunk_5m = 90;
  let f_surf = await hc.NetCDF4Writer.openRead(surf_nc);
  let f_bed = await hc.NetCDF4Writer.openRead(bed_nc);
  let block_z = new Float32Array(100), block_s = new Float32Array(100), block_b = new Float32Array(100);

  try {
    let lat_30s_all = f_surf.getValue("lat");
    for (let r5_start = 0; r5_start < GRID_H; r5_start += chunk_5m) {
      let r5_end = Math.min(GRID_H, r5_start + chunk_5m);
      let n5 = r5_end - r5_start;
      let core_h = n5*10;
      let s30_end = h_30s - r5_start*10;
      let s30_start = h_30s - r5_end*10;
      let pad_lo = (s30_start > 0) ? 1 : 0;
      let pad_hi = (s30_end < h_30s) ? 1 : 0;

      let raw_s = f_surf.getSlice("z", [[s30_start - pad_lo, s30_end + pad_hi], [0, w_30s]]);
      let raw_b = f_bed.getSlice("z", [[s30_start, s30_end], [0, w_30s]]);
      let slab_h = core_h + pad_lo + pad_hi;

      let getNsSurf = (arg0_r_ns, arg1_c) => {
        let src_r = slab_h - 1 - arg0_r_ns;
        return Number(raw_s[src_r*w_30s + arg1_c]);
      };

      for (let dr5 = 0; dr5 < n5; dr5++) {
        let g_r5 = r5_start + dr5;
        let dx_rows = new Float64Array(10);
        for (let sr = 0; sr < 10; sr++) {
          let r_ns = pad_hi + dr5*10 + sr;
          let src_lat_idx = (s30_end + pad_hi - 1) - r_ns;
          let la = Number(lat_30s_all[src_lat_idx]);
          dx_rows[sr] = 926.6254*Math.max(0.05, Math.cos(la*Math.PI/180.0));
        }

        for (let c5 = 0; c5 < GRID_W; c5++) {
          let p_idx = g_r5*GRID_W + c5;
          let z_sum = 0.0, z_m_min = Infinity, bi = 0;

          for (let sr = 0; sr < 10; sr++) {
            let r_ns = pad_hi + dr5*10 + sr;
            let r_n = (r_ns > 0) ? (r_ns - 1) : r_ns;
            let r_s = (r_ns < slab_h - 1) ? (r_ns + 1) : r_ns;
            let inv_2dx = 1.0/(2.0*dx_rows[sr]);
            let b_sr = (core_h - 1 - (dr5*10 + sr))*w_30s;

            for (let sc = 0; sc < 10; sc++) {
              let c_30 = c5*10 + sc;
              let c_w = (c_30 === 0) ? (w_30s - 1) : (c_30 - 1);
              let c_e = (c_30 === w_30s - 1) ? 0 : (c_30 + 1);
              let zc = getNsSurf(r_ns, c_30);
              let dz_dy = (getNsSurf(r_n, c_30) - getNsSurf(r_s, c_30))/(2.0*dy_m);
              let dz_dx = (getNsSurf(r_ns, c_e) - getNsSurf(r_ns, c_w))*inv_2dx;
              let slp = Math.atan(Math.hypot(dz_dx, dz_dy))*180.0/Math.PI;

              block_z[bi] = zc;
              block_s[bi] = slp;
              block_b[bi] = Number(raw_b[b_sr + c_30]);
              z_sum += zc;
              if (zc < z_m_min) z_m_min = zc;
              bi++;
            }
          }
          block_z.sort(); block_s.sort(); block_b.sort();
          z_mean[p_idx] = z_sum/100.0;
          z_min[p_idx] = z_m_min;
          z_p10[p_idx] = block_z[10];
          slope_p25[p_idx] = block_s[25];
          slope_med[p_idx] = block_s[50];
          z_bed_p10[p_idx] = block_b[10];
        }
      }
    }
  } finally {
    f_surf.close(); f_bed.close();
  }

  let z_relief = new Float32Array(sz);
  for (let i = 0; i < sz; i++) z_relief[i] = Math.max(0.0, z_mean[i] - z_p10[i]);

  hc.writeNpz(path.join(arg1_out_dir, "etopo30s_5m_stats.npz"), {
    slope_med: { data: slope_med, shape: [GRID_H, GRID_W] },
    slope_p25: { data: slope_p25, shape: [GRID_H, GRID_W] },
    z_bed_p10: { data: z_bed_p10, shape: [GRID_H, GRID_W] },
    z_mean: { data: z_mean, shape: [GRID_H, GRID_W] },
    z_min: { data: z_min, shape: [GRID_H, GRID_W] },
    z_p10: { data: z_p10, shape: [GRID_H, GRID_W] },
    z_relief: { data: z_relief, shape: [GRID_H, GRID_W] }
  });
}


/**
 * Streams HydroRIVERS v10, HydroLAKES v10 & WMO endorheic basins onto 5-arcmin grids.
 * @alias build_hydro_terrain_5m_cache.buildHydroriversAndLakes
 */
function buildHydroriversAndLakes (arg0_project_root, arg1_out_dir, arg2_lat_1d, arg3_lakes_only) {
  let hr_zip = path.join(arg0_project_root, "histmap/1.data_raw/hydrology_global/HydroRIVERS_v10_shp.zip");
  let hl_zip = path.join(arg0_project_root, "histmap/1.data_raw/landuse_Hollinger/landarea/1.raw_data/HydroLAKES_polys_v10_shp.zip");
  let wmo_path = path.join(arg0_project_root, "histmap/1.data_raw/watersheds_WMO/wmobb_basins.json");
  let hr_cache_p = path.join(arg1_out_dir, "hydrorivers_lakes_5m.npz");
  let sz = GRID_H*GRID_W;

  let riv_prominence, riv_len_km, riv_upland_km2, riv_endo_mask;
  if (arg3_lakes_only && fs.existsSync(hr_cache_p)) {
    let prev = hc.readNpz(hr_cache_p);
    riv_prominence = Float32Array.from(prev.riv_prominence.data);
    riv_len_km = Float32Array.from(prev.riv_len_km.data);
    riv_upland_km2 = Float32Array.from(prev.riv_upland_km2.data);
    riv_endo_mask = Uint8Array.from(prev.riv_endo_mask.data);
  } else {
    riv_prominence = new Float32Array(sz);
    riv_len_km = new Float32Array(sz);
    riv_upland_km2 = new Float32Array(sz);
    riv_endo_mask = new Uint8Array(sz);

    let zf = new AdmZip(hr_zip);
    let dbf_buf = zf.readFile("HydroRIVERS_v10_shp/HydroRIVERS_v10.dbf");
    let shp_buf = zf.readFile("HydroRIVERS_v10_shp/HydroRIVERS_v10.shp");
    let { fields, hdr_len, nrec, rec_len } = openDbfSchema(dbf_buf);
    let [o_up, l_up] = fields.UPLAND_SKM;
    let [o_en, l_en] = fields.ENDORHEIC;
    let [o_di, l_di] = fields.DIS_AV_CMS;
    let [o_st, l_st] = fields.ORD_STRA;
    let [o_ln, l_ln] = fields.LENGTH_KM;

    let dbf_pos = hdr_len;
    let shp_pos = 100;
    for (let idx = 0; idx < nrec && dbf_pos + rec_len <= dbf_buf.length && shp_pos + 8 <= shp_buf.length; idx++) {
      let del_flag = dbf_buf[dbf_pos];
      let clen_words = shp_buf.readInt32BE(shp_pos + 4);
      let c_start = shp_pos + 8;
      let c_end = c_start + clen_words*2;
      let cur_dbf = dbf_pos;
      dbf_pos += rec_len;
      shp_pos = c_end;
      if (del_flag !== 0x20 || c_end > shp_buf.length) continue;

      let dis = Number(dbf_buf.toString("ascii", cur_dbf + o_di, cur_dbf + o_di + l_di));
      let up = Number(dbf_buf.toString("ascii", cur_dbf + o_up, cur_dbf + o_up + l_up));
      let ord_s = Number(dbf_buf.toString("ascii", cur_dbf + o_st, cur_dbf + o_st + l_st));
      if (dis < 0.05 && up < 500.0 && ord_s <= 2) continue;

      let stype = shp_buf.readInt32LE(c_start);
      if (stype !== 3 && stype !== 13 && stype !== 23) continue;
      let num_parts = shp_buf.readInt32LE(c_start + 36);
      let num_pts = shp_buf.readInt32LE(c_start + 40);
      if (num_pts < 2) continue;
      let pts_off = c_start + 44 + 4*num_parts;

      let endo = Number(dbf_buf.toString("ascii", cur_dbf + o_en, cur_dbf + o_en + l_en)) === 1;
      let seg_len = Math.max(0.1, Number(dbf_buf.toString("ascii", cur_dbf + o_ln, cur_dbf + o_ln + l_ln)));
      let dis_w = Math.log1p(Math.max(0.0, dis))/9.0;
      let up_w = (up >= 500.0) ? (0.15*Math.min(1.0, Math.log10(Math.max(1.0, up))/5.0)) : 0.0;
      let prom = Math.min(1.0, Math.max(dis_w, up_w));

      let uniq = new Set();
      for (let p_i = 0; p_i < num_parts; p_i++) {
        let i0 = (num_parts > 1) ? shp_buf.readInt32LE(c_start + 44 + p_i*4) : 0;
        let i1 = (p_i + 1 < num_parts) ? shp_buf.readInt32LE(c_start + 44 + (p_i + 1)*4) : num_pts;
        for (let k = i0; k < i1 - 1; k++) {
          let x0 = shp_buf.readDoubleLE(pts_off + k*16), y0 = shp_buf.readDoubleLE(pts_off + k*16 + 8);
          let x1 = shp_buf.readDoubleLE(pts_off + (k + 1)*16), y1 = shp_buf.readDoubleLE(pts_off + (k + 1)*16 + 8);
          let dx = Math.abs(x1 - x0), dy = Math.abs(y1 - y0);
          if (dx > 180.0) continue;
          let steps = Math.max(1, Math.ceil(Math.max(dx, dy)/0.025));
          for (let s = 0; s <= steps; s++) {
            let t = s/steps;
            let cc = Math.max(0, Math.min(GRID_W - 1, Math.trunc(((x0 + t*(x1 - x0)) + 180.0)*GRID_W/360.0)));
            let rr = Math.max(0, Math.min(GRID_H - 1, Math.trunc((90.0 - (y0 + t*(y1 - y0)))*GRID_H/180.0)));
            uniq.add(rr*GRID_W + cc);
          }
        }
      }
      if (uniq.size > 0) {
        let lpc = seg_len/uniq.size;
        for (let idx_u of uniq) {
          if (prom > riv_prominence[idx_u]) riv_prominence[idx_u] = prom;
          if (up > riv_upland_km2[idx_u]) riv_upland_km2[idx_u] = up;
          riv_len_km[idx_u] += lpc;
          if (endo) riv_endo_mask[idx_u] = 1;
        }
      }
    }
  }

  let wmo_endo_mask = new Uint8Array(sz);
  let wmo = JSON.parse(fs.readFileSync(wmo_path, "utf8"));
  let exor_keys = ["irtysh", "ob", "yenisei", "lena", "nile", "congo", "niger", "danube", "mississippi", "amazon"];
  for (let feat of wmo.features || []) {
    let props = feat.properties || {};
    let desc = String(props.WMOBB_DESCRIPTION || "").toLowerCase();
    let bname = String(props.WMOBB_BASIN || "").toLowerCase();
    if ((desc.includes("interior basin") || desc.includes("endorheic")) && !exor_keys.some((k) => bname.includes(k))) {
      let g = feat.geometry || {};
      if (g.type === "Polygon" && g.coordinates) rasterisePolygonRings(g.coordinates, arg2_lat_1d, wmo_endo_mask);
      else if (g.type === "MultiPolygon" && g.coordinates) {
        for (let poly of g.coordinates) rasterisePolygonRings(poly, arg2_lat_1d, wmo_endo_mask);
      }
    }
  }

  let endo_re = new RegExp(`\\b(?:${ENDO_EXPLICIT_LAKES.map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|")})\\b`);
  let nat_lake_mask = new Uint8Array(sz);
  let endo_lake_mask = new Uint8Array(sz);
  let zl = new AdmZip(hl_zip);
  let ldbf = zl.readFile("HydroLAKES_polys_v10_shp/HydroLAKES_polys_v10.dbf");
  let lshp = zl.readFile("HydroLAKES_polys_v10_shp/HydroLAKES_polys_v10.shp");
  let lsch = openDbfSchema(ldbf);
  let [o_nm, l_nm] = lsch.fields.Lake_name, [o_lt, l_lt] = lsch.fields.Lake_type;
  let [o_la, l_la] = lsch.fields.Lake_area, [o_ds, l_ds] = lsch.fields.Dis_avg;
  let [o_pl, l_pl] = lsch.fields.Pour_long, [o_pa, l_pa] = lsch.fields.Pour_lat;

  let lp_d = lsch.hdr_len, lp_s = 100;
  for (let idx = 0; idx < lsch.nrec && lp_d + lsch.rec_len <= ldbf.length && lp_s + 8 <= lshp.length; idx++) {
    let del_flag = ldbf[lp_d];
    let clen_words = lshp.readInt32BE(lp_s + 4);
    let c_start = lp_s + 8, c_end = c_start + clen_words*2;
    let cur_d = lp_d;
    lp_d += lsch.rec_len;
    lp_s = c_end;
    if (del_flag !== 0x20 || c_end > lshp.length) continue;

    let ltype = Number(ldbf.toString("ascii", cur_d + o_lt, cur_d + o_lt + l_lt));
    let larea = Number(ldbf.toString("ascii", cur_d + o_la, cur_d + o_la + l_la));
    if (ltype !== 1 || larea < 5.0) continue;
    let stype = lshp.readInt32LE(c_start);
    if (stype !== 5 && stype !== 15 && stype !== 25) continue;
    let num_parts = lshp.readInt32LE(c_start + 36), num_pts = lshp.readInt32LE(c_start + 40);
    if (num_pts < 3) continue;
    let pts_off = c_start + 44 + 4*num_parts;
    let rings = [];
    for (let p_i = 0; p_i < num_parts; p_i++) {
      let i0 = (num_parts > 1) ? lshp.readInt32LE(c_start + 44 + p_i*4) : 0;
      let i1 = (p_i + 1 < num_parts) ? lshp.readInt32LE(c_start + 44 + (p_i + 1)*4) : num_pts;
      if (i1 - i0 >= 3) {
        let ring = [];
        for (let k = i0; k < i1; k++) ring.push([lshp.readDoubleLE(pts_off + k*16), lshp.readDoubleLE(pts_off + k*16 + 8)]);
        rings.push(ring);
      }
    }
    if (rings.length === 0) continue;

    let p_lon = Number(ldbf.toString("ascii", cur_d + o_pl, cur_d + o_pl + l_pl));
    let p_lat = Number(ldbf.toString("ascii", cur_d + o_pa, cur_d + o_pa + l_pa));
    if (p_lat >= 21.5 && p_lat <= 30.8 && p_lon >= 29.5 && p_lon <= 33.2) continue;

    rasterisePolygonRings(rings, arg2_lat_1d, nat_lake_mask);
    let lname = ldbf.toString("latin1", cur_d + o_nm, cur_d + o_nm + l_nm).trim().toLowerCase();
    let dis_avg = Number(ldbf.toString("ascii", cur_d + o_ds, cur_d + o_ds + l_ds));
    let pr = Math.max(0, Math.min(GRID_H - 1, Math.trunc((90.0 - p_lat)*GRID_H/180.0)));
    let pc = Math.max(0, Math.min(GRID_W - 1, Math.trunc((p_lon + 180.0)*GRID_W/360.0)));
    let is_exo = EXORHEIC_SAFEGUARD_LAKES.some((k) => lname.includes(k));
    let is_endo = lname ? endo_re.test(lname) : false;
    let in_endo = Boolean(wmo_endo_mask[pr*GRID_W + pc] && riv_endo_mask[pr*GRID_W + pc] && dis_avg <= 0.1);
    if (!is_exo && (is_endo || in_endo)) rasterisePolygonRings(rings, arg2_lat_1d, endo_lake_mask);
  }

  hc.writeNpz(hr_cache_p, {
    endo_lake_mask: { data: endo_lake_mask, shape: [GRID_H, GRID_W] },
    nat_lake_mask: { data: nat_lake_mask, shape: [GRID_H, GRID_W] },
    riv_endo_mask: { data: riv_endo_mask, shape: [GRID_H, GRID_W] },
    riv_len_km: { data: riv_len_km, shape: [GRID_H, GRID_W] },
    riv_prominence: { data: riv_prominence, shape: [GRID_H, GRID_W] },
    riv_upland_km2: { data: riv_upland_km2, shape: [GRID_H, GRID_W] },
    wmo_endo_mask: { data: wmo_endo_mask, shape: [GRID_H, GRID_W] }
  });
}


/**
 * Maps Reinecke et al. (2023/2024) global pre-pumping 5-arcmin water table depth cleanly.
 * @alias build_hydro_terrain_5m_cache.buildWtd5m
 */
async function buildWtd5m (arg0_project_root, arg1_out_dir, arg2_lat_1d, arg3_lon_1d) {
  let wtd_path = path.join(arg0_project_root, "histmap/1.data_raw/hydrology_global/MeanWaterTabelDepth_meter-from-land-surface.tif");
  let tif = await hc.readGeoTiff2D(wtd_path);
  let raw = tif.data, src_h = tif.height, src_w = tif.width;

  let src_r = new Int32Array(GRID_H);
  let in_lat = new Uint8Array(GRID_H);
  for (let r = 0; r < GRID_H; r++) {
    let sr = Math.floor((WTD_TIE_LAT - arg2_lat_1d[r])/WTD_DLAT);
    in_lat[r] = (sr >= 0 && sr < src_h) ? 1 : 0;
    src_r[r] = Math.max(0, Math.min(src_h - 1, sr));
  }
  let src_c = new Int32Array(GRID_W);
  for (let c = 0; c < GRID_W; c++) {
    let sc = Math.floor((arg3_lon_1d[c] - WTD_TIE_LON)/WTD_DLON);
    src_c[c] = ((sc % src_w) + src_w) % src_w;
  }

  let sz = GRID_H*GRID_W;
  let wtd_m = new Float32Array(sz).fill(500.0);
  let wtd_valid = new Uint8Array(sz);
  for (let r = 0; r < GRID_H; r++) {
    if (!in_lat[r]) continue;
    let s_row = src_r[r]*src_w;
    let d_row = r*GRID_W;
    for (let c = 0; c < GRID_W; c++) {
      let s = raw[s_row + src_c[c]];
      if (Number.isFinite(s) && s > -1e10 && s < 1e10) {
        wtd_valid[d_row + c] = 1;
        wtd_m[d_row + c] = Math.max(0.0, Math.min(500.0, s));
      }
    }
  }
  hc.writeNpz(path.join(arg1_out_dir, "wtd_5m.npz"), {
    wtd_m: { data: wtd_m, shape: [GRID_H, GRID_W] },
    wtd_valid: { data: wtd_valid, shape: [GRID_H, GRID_W] }
  });
}


/**
 * Builds static 5-arcmin hydro-terrain caches (`etopo30s`, `hydrorivers_lakes`, `wtd`).
 * @alias build_hydro_terrain_5m_cache.main
 */
async function main (arg0_options) {
  let options = arg0_options || {};
  let project_root = SVEA_ROOT;
  let out_dir = path.join(project_root, "histmap/3.data_transform/population_Substrata.viscount/config/carrying_capacity/_static_5m");
  fs.mkdirSync(out_dir, { recursive: true });
  let lat_1d = new Float64Array(GRID_H);
  for (let r = 0; r < GRID_H; r++) lat_1d[r] = 90.0 - (r + 0.5)*(180.0/GRID_H);
  let lon_1d = new Float64Array(GRID_W);
  for (let c = 0; c < GRID_W; c++) lon_1d[c] = -180.0 + (c + 0.5)*(360.0/GRID_W);

  if (!options.lakes_only) await buildEtopo30sStats(project_root, out_dir);
  buildHydroriversAndLakes(project_root, out_dir, lat_1d, Boolean(options.lakes_only));
  if (!options.lakes_only) await buildWtd5m(project_root, out_dir, lat_1d, lon_1d);
}

module.exports = {
  buildEtopo30sStats: buildEtopo30sStats,
  buildHydroriversAndLakes: buildHydroriversAndLakes,
  buildWtd5m: buildWtd5m,
  main: main,
  openDbfSchema: openDbfSchema,
  rasterisePolygonRings: rasterisePolygonRings
};

if (require.main === module) {
  main({ lakes_only: process.argv.includes("--lakes-only") }).catch((e) => {
    console.error("[build_hydro_terrain_5m_cache] Failed:", e);
    process.exit(1);
  });
}
