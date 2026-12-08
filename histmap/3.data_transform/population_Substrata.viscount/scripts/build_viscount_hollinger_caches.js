//Import libraries
let fs = require("node:fs");
let path = require("node:path");

let SVEA_ROOT = path.resolve(__dirname, "..", "..", "..", "..");
let hc = require(path.join(SVEA_ROOT, "histmap/1.data_raw/landuse_Hollinger/core/hollinger_core.js"));
let { bilinearUpsamplePeriodic } = require(path.join(SVEA_ROOT, "histmap/1.data_raw/landuse_Hollinger/climate/pipeline/B_extract_climatologies.js"));
let { interpGlac1dDz, loadGlac1dElevation } = require(path.join(SVEA_ROOT, "histmap/1.data_raw/landuse_Hollinger/climate/pipeline/C_classify_climate.js"));
let HK = require("./viscount_hydrology_kernels.js");
let VIA = require("./build_viscount_island_arrival.js");

let GRID_H = 2160;
let GRID_W = 4320;
let CANONICAL_EPOCHS = [-10000, -9000, -8000, -7000, -6000, -5000, -4000, -3000, -2000, -1000, 0, 500, 1000, 1500, 1750, 1900, 2000];
let K_EXT_THRESHOLD = 0.003;

/**
 * Zero-anchored logistic suitability curve so `f(0) = 0` exact.
 * @alias viscount_hollinger_caches.zeroAnchoredLogistic
 */
function zeroAnchoredLogistic (arg0_x, arg1_a, arg2_b) {
  let n = arg0_x.length;
  let out = new Float32Array(n);
  let a = arg1_a, b = arg2_b;
  let f0 = 1.0/(1.0 + Math.exp(Math.min(30.0, a*b)));
  let denom = Math.max(1e-9, 1.0 - f0);
  for (let i = 0; i < n; i++) {
    let f = 1.0/(1.0 + Math.exp(Math.max(-30.0, Math.min(30.0, a*(b - arg0_x[i])))));
    out[i] = Math.max(0.0, (f - f0)/denom);
  }
  return out;
}


/**
 * Monthly Thornthwaite (1948) + Willmott et al. (1985) PET returning `{ pet_ann, pet_m }`.
 * @alias viscount_hollinger_caches.computeThornthwaiteWillmottPetMonthly
 */
function computeThornthwaiteWillmottPetMonthly (arg0_t_m, arg1_dl_m, arg2_days_m) {
  let sz = GRID_H*GRID_W;
  let pet_m = Array.from({ length: 12 }, () => new Float32Array(sz));
  let pet_ann = new Float32Array(sz);
  let i_heat = new Float32Array(sz);

  for (let m = 0; m < 12; m++) {
    let tm = arg0_t_m[m];
    for (let i = 0; i < sz; i++) {
      let tp = (tm[i] > 0.0) ? tm[i] : 0.0;
      i_heat[i] += (tp/5.0)**1.514;
    }
  }
  for (let m = 0; m < 12; m++) {
    let tm = arg0_t_m[m], pm = pet_m[m];
    let dl_row = arg1_dl_m[m], d_mul = arg2_days_m[m]/30.0;
    for (let r = 0; r < GRID_H; r++) {
      let corr = (dl_row[r]/12.0)*d_mul;
      let row = r*GRID_W;
      for (let c = 0; c < GRID_W; c++) {
        let i = row + c;
        let t = tm[i];
        if (t <= 0.0) continue;
        let isafe = Math.max(i_heat[i], 1e-3);
        let a_exp = 6.75e-7*(isafe**3) - 7.71e-5*(isafe**2) + 1.792e-2*isafe + 0.49239;
        let pu = (t < 26.5) ? (16.0*((10.0*t/isafe)**a_exp)) : (-415.85 + 32.24*t - 0.43*(t*t));
        let pv = Math.max(0.0, pu)*corr;
        pm[i] = pv;
        pet_ann[i] += pv;
      }
    }
  }
  for (let i = 0; i < sz; i++) if (pet_ann[i] < 50.0) pet_ann[i] = 50.0;
  return { pet_ann: pet_ann, pet_m: pet_m };
}


/**
 * Seasonal snowpack + monthly Budyko-Fu water balance capturing spring melt runoff.
 * @alias viscount_hollinger_caches.computeMonthlySnowmeltRunoff
 */
function computeMonthlySnowmeltRunoff (arg0_t_m, arg1_p_m, arg2_pet_m, arg3_omega) {
  let sz = GRID_H*GRID_W;
  let omega = (arg3_omega !== undefined) ? arg3_omega : 2.6;
  let swe = new Float32Array(sz);
  let runoff_tot = new Float32Array(sz);

  for (let yr_it = 0; yr_it < 2; yr_it++) {
    runoff_tot.fill(0.0);
    for (let m = 0; m < 12; m++) {
      let tm = arg0_t_m[m], pm = arg1_p_m[m], petm = arg2_pet_m[m];
      for (let i = 0; i < sz; i++) {
        let t = tm[i], p = pm[i];
        let mc = Math.max(0.0, Math.min(1.0, (t + 1.0)/5.0));
        let p_rain = (t > 0.0) ? p : 0.0;
        let p_snow = (t <= 0.0) ? p : 0.0;
        swe[i] += p_snow;
        let melt = swe[i]*mc;
        swe[i] -= melt;
        let wm = p_rain + melt;
        if (wm > 0.0) {
          let phi = Math.max(0.5, petm[i])/Math.max(1.0, wm);
          let aet = wm*(1.0 + phi - ((1.0 + (phi**omega))**(1.0/omega)));
          runoff_tot[i] += Math.max(0.0, wm - aet);
        }
      }
    }
  }
  return runoff_tot;
}


/**
 * Open-catchment Budyko-Fu (1981) analytical actual evapotranspiration `[mm/yr]`.
 * @alias viscount_hollinger_caches.budykoFuAet
 */
function budykoFuAet (arg0_p_water, arg1_pet, arg2_omega) {
  let n = arg0_p_water.length;
  let omega = (arg2_omega !== undefined) ? arg2_omega : 2.6;
  let out = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    let pw = arg0_p_water[i];
    if (pw > 0.0) {
      let phi = arg1_pet[i]/Math.max(1.0, pw);
      out[i] = pw*(1.0 + phi - ((1.0 + (phi**omega))**(1.0/omega)));
    }
  }
  return out;
}


/**
 * Resolves closest matching year GeoPNG in `folder`.
 */
function resolveYearFile (arg0_folder, arg1_prefix, arg2_year) {
  if (!fs.existsSync(arg0_folder)) return null;
  let pat = new RegExp(`^${arg1_prefix.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(-?\\d+)(BC|AD)?\\.png$`);
  let best_p = null, best_d = 1e9;
  for (let f of fs.readdirSync(arg0_folder)) {
    let m = f.match(pat);
    if (!m) continue;
    let y = Number(m[1]);
    if (m[2] === "BC") y = -Math.abs(y);
    else if (m[2] === "AD") y = Math.abs(y);
    let d = Math.abs(y - arg2_year);
    if (d < best_d) { best_d = d; best_p = path.join(arg0_folder, f); }
  }
  return best_p;
}


/**
 * Builds persistent Hollinger palaeocoastline owner, island arrival & eco-hydrological `K_eff(x, t)` caches.
 * @alias viscount_hollinger_caches.main
 */
async function main (arg0_options) {
  let options = arg0_options || {};
  let target_epochs = Array.isArray(options.epochs) && options.epochs.length > 0 ? options.epochs : CANONICAL_EPOCHS;
  let skip_shelf = Boolean(options.skip_shelf);

  let cfg_dir = path.join(SVEA_ROOT, "histmap/3.data_transform/population_Substrata.viscount/config");
  let cc_dir = path.join(cfg_dir, "carrying_capacity");
  let static_dir = path.join(cc_dir, "_static_5m");
  fs.mkdirSync(cc_dir, { recursive: true });

  let sz = GRID_H*GRID_W;
  let lat_1d = new Float32Array(GRID_H), lon_1d = new Float32Array(GRID_W);
  let cos_lat = new Float32Array(GRID_H), cell_area_km2 = new Float32Array(GRID_H), cell_km_row = new Float32Array(GRID_H);
  for (let r = 0; r < GRID_H; r++) {
    lat_1d[r] = 90.0 - (r + 0.5)*(180.0/GRID_H);
    let cl = Math.max(0.05, Math.cos(lat_1d[r]*Math.PI/180.0));
    cos_lat[r] = cl;
    cell_area_km2[r] = 85.85*cl;
    cell_km_row[r] = 9.266*(0.55 + 0.45*cl);
  }
  for (let c = 0; c < GRID_W; c++) lon_1d[c] = -180.0 + (c + 0.5)*(360.0/GRID_W);

  let days_m = [31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31];
  let mid_doy = [15.5, 45.0, 74.5, 105.0, 135.5, 166.0, 196.5, 227.5, 258.0, 288.5, 319.0, 349.5];
  let dl_m = mid_doy.map((doy) => {
    let decl = 0.4093*Math.sin(2.0*Math.PI*(284.0 + doy)/365.0);
    let td = Math.tan(decl);
    let row = new Float32Array(GRID_H);
    for (let r = 0; r < GRID_H; r++) {
      let tp = Math.max(-1.0, Math.min(1.0, -Math.tan(lat_1d[r]*Math.PI/180.0)*td));
      row[r] = (24.0/Math.PI)*Math.acos(tp);
    }
    return row;
  });

  let max_la_static = skip_shelf ?
    VIA.readF32Geopng(path.join(cfg_dir, "hollinger_max_la.png")) :
    VIA.buildPaleoshelfAndExclusionCaches(SVEA_ROOT, cfg_dir, lat_1d).max_la;

  let la_rasters = path.join(SVEA_ROOT, "histmap/1.data_raw/landuse_Hollinger/landarea/3.rasters");
  let la_1500_static = VIA.readF32Geopng(path.join(la_rasters, "land_area_1500.png"));
  let non_mod_land = new Uint8Array(sz);
  let mod_land_mask = new Uint8Array(sz);
  for (let i = 0; i < sz; i++) {
    mod_land_mask[i] = la_1500_static[i] > 0.0 ? 1 : 0;
    non_mod_land[i] = mod_land_mask[i] ? 0 : 1;
  }
  let d_mod_px = VIA.periodicEdt(non_mod_land);
  let d_mod_sea_km = new Float32Array(sz);
  for (let r = 0; r < GRID_H; r++) {
    let km = cell_km_row[r], row = r*GRID_W;
    for (let c = 0; c < GRID_W; c++) d_mod_sea_km[row + c] = d_mod_px[row + c]*km;
  }

  let island_arrival = VIA.buildGlobalIslandArrivalRaster(cfg_dir, max_la_static, lat_1d, lon_1d, la_1500_static);

  let et_npz = hc.readNpz(path.join(static_dir, "etopo30s_5m_stats.npz"));
  let z_mean = et_npz.z_mean.data, z_p10 = et_npz.z_p10.data, z_relief = et_npz.z_relief.data;
  let slope_p25 = et_npz.slope_p25.data, slope_med = et_npz.slope_med.data, z_bed_p10 = et_npz.z_bed_p10.data;

  let hr_npz = hc.readNpz(path.join(static_dir, "hydrorivers_lakes_5m.npz"));
  let riv_prom = hr_npz.riv_prominence.data, riv_len_km = hr_npz.riv_len_km.data;
  let riv_upland = hr_npz.riv_upland_km2.data, nat_lake_mask = hr_npz.nat_lake_mask.data, endo_lake_mask = hr_npz.endo_lake_mask.data;

  let wt_npz = hc.readNpz(path.join(static_dir, "wtd_5m.npz"));
  let wtd_m = wt_npz.wtd_m.data, wtd_valid = wt_npz.wtd_valid.data;

  let flat_riv_cand = new Uint8Array(sz);
  for (let i = 0; i < sz; i++) flat_riv_cand[i] = (riv_upland[i] > 0.0 && riv_upland[i] < 250000.0 && slope_p25[i] < 0.25) ? 1 : 0;
  let straight_riv = HK.detectStraightRiverRuns(flat_riv_cand, GRID_H, GRID_W, 6);
  let riv_upland_clean = new Float32Array(sz), riv_prom_clean = new Float32Array(sz), riv_len_clean = new Float32Array(sz), riv_seed_bool = new Uint8Array(sz);
  for (let i = 0; i < sz; i++) {
    if (!straight_riv[i]) { riv_upland_clean[i] = riv_upland[i]; riv_prom_clean[i] = riv_prom[i]; riv_len_clean[i] = riv_len_km[i]; }
    if (riv_prom_clean[i] > 0.0 || riv_upland_clean[i] >= 500.0) riv_seed_bool[i] = 1;
  }

  let z_reg_9 = VIA.uniformFilterPeriodicX(z_p10, 9);
  let wt_capped = new Float32Array(sz);
  for (let i = 0; i < sz; i++) wt_capped[i] = Math.min(wtd_valid[i] ? wtd_m[i] : 500.0, 200.0);
  let wt_reg_9 = VIA.uniformFilterPeriodicX(wt_capped, 9);

  let f_wtd_trough_static = new Float32Array(sz), f_slope_ag = new Float32Array(sz), nival_elev = new Float32Array(sz);
  for (let r = 0; r < GRID_H; r++) {
    let niv = Math.max(1400.0, Math.min(4900.0, 4900.0 - 70.0*Math.max(0.0, Math.abs(lat_1d[r]) - 28.0)));
    let row = r*GRID_W;
    for (let c = 0; c < GRID_W; c++) {
      let i = row + c;
      let wtc = wtd_valid[i] ? wtd_m[i] : 500.0;
      f_wtd_trough_static[i] = VIA.smoothstep(wt_reg_9[i] - wtc, 14.0, 28.0) *
        VIA.smoothstep(z_reg_9[i] - z_p10[i], 10.0, 24.0) *
        (1.0 - VIA.smoothstep(wtc, 50.0, 72.0)) *
        (1.0 - VIA.smoothstep(slope_p25[i], 0.8, 2.2)) *
        VIA.smoothstep(Math.log10(1.0 + riv_upland_clean[i]), 2.5, 4.0) *
        VIA.smoothstep(d_mod_sea_km[i], 55.0, 95.0);
      f_slope_ag[i] = 0.25 + 0.75*Math.exp(-Math.max(0.0, slope_p25[i] - 0.8)/4.5);
      nival_elev[i] = niv;
    }
  }

  let clim_inter = path.join(SVEA_ROOT, "histmap/1.data_raw/landuse_Hollinger/climate/2.intermediates");
  let clim_rasters = path.join(SVEA_ROOT, "histmap/1.data_raw/landuse_Hollinger/climate/3.rasters");
  let lu_rasters = path.join(SVEA_ROOT, "histmap/1.data_raw/landuse_Hollinger/landuse/3.rasters");

  let wc = hc.readNpz(path.join(clim_inter, "worldclim_base_5m.npz"));
  let t_base_5m = wc.T_base_5m.data, p_base_5m = wc.P_base_5m.data;
  let p_ann_mod_raw = new Float32Array(sz);
  for (let m = 0; m < 12; m++) for (let i = 0; i < sz; i++) p_ann_mod_raw[i] += p_base_5m[m*sz + i];
  let p_ann_modern_smooth30 = VIA.gaussianFilterPeriodicX(p_ann_mod_raw, 30.0);

  let ccsm = hc.readNpz(path.join(clim_inter, "ccsm3_climatologies.npz"));
  let ccsm_years = Array.from(ccsm.years.data).map(Number);
  let beyer = hc.readNpz(path.join(clim_inter, "beyer2020_holocene_climatologies.npz"));
  let bey_yrs = Array.from(beyer.years_cal.data).map(Number);
  let glac_data = await loadGlac1dElevation(path.join(SVEA_ROOT, "histmap/1.data_raw/landuse_Hollinger/landarea/1.raw_data/TOPicemsk.GLACD26kN9894GE90227A6005GGrBgic.nc"));
  let glac_modern = glac_data.hdc.subarray((glac_data.t_ka.length - 1)*glac_data.lat.length*glac_data.lon.length);

  let w_bey_lat = new Float32Array(GRID_H);
  for (let r = 0; r < GRID_H; r++) w_bey_lat[r] = VIA.smoothstep(lat_1d[r], -59.75, -55.0);

  for (let yr of target_epochs) {
    let la_t = VIA.readF32Geopng(resolveYearFile(la_rasters, "land_area_", yr));
    let kg_t = VIA.readU32Geopng(resolveYearFile(clim_rasters, "koeppen_geiger_", yr));
    let crp_p = resolveYearFile(path.join(lu_rasters, "cropland"), "cropland", yr);
    let irr_p = resolveYearFile(path.join(lu_rasters, "tot_irri"), "tot_irri", yr);
    let rice_p = resolveYearFile(path.join(lu_rasters, "tot_rice"), "tot_rice", yr);
    let grz_p = resolveYearFile(path.join(lu_rasters, "grazing"), "grazing", yr);
    let crp_t = crp_p ? VIA.readF32Geopng(crp_p) : new Float32Array(sz);
    let irr_t = irr_p ? VIA.readF32Geopng(irr_p) : new Float32Array(sz);
    let rice_t = rice_p ? VIA.readF32Geopng(rice_p) : new Float32Array(sz);
    let grz_t = grz_p ? VIA.readF32Geopng(grz_p) : new Float32Array(sz);

    let t_m = Array.from({ length: 12 }, (_, m) => Float32Array.from(t_base_5m.subarray(m*sz, (m + 1)*sz)));
    let p_m = Array.from({ length: 12 }, (_, m) => Float32Array.from(p_base_5m.subarray(m*sz, (m + 1)*sz)));

    if (yr < 1950) {
      let ci = 0;
      for (let k = 1; k < ccsm_years.length; k++) if (Math.abs(ccsm_years[k] - yr) < Math.abs(ccsm_years[ci] - yr)) ci = k;
      let c_sz = ccsm.lat.data.length*ccsm.lon.data.length;
      let dt_c = new Float32Array(12*c_sz), rp_c = new Float32Array(12*c_sz);
      for (let k = 0; k < 12*c_sz; k++) {
        dt_c[k] = ccsm.T_clim.data[ci*12*c_sz + k] - ccsm.T_ref.data[k];
        rp_c[k] = Math.max(0.10, Math.min(8.0, ccsm.P_clim.data[ci*12*c_sz + k]/Math.max(ccsm.P_ref.data[k], 2.0)));
      }
      let dt_ccsm = bilinearUpsamplePeriodic(dt_c, 12, ccsm.lat.data, ccsm.lon.data, lat_1d, lon_1d);
      let rp_ccsm = bilinearUpsamplePeriodic(rp_c, 12, ccsm.lat.data, ccsm.lon.data, lat_1d, lon_1d);

      let b_sz = beyer.lat.data.length*beyer.lon.data.length;
      let dt_b = new Float32Array(12*b_sz), rp_b = new Float32Array(12*b_sz);
      let bi0 = 0, bi1 = 0, alpha_b = 0.0;
      if (yr >= bey_yrs[bey_yrs.length - 1]) bi0 = bi1 = bey_yrs.length - 1;
      else if (yr > bey_yrs[0]) {
        while (bi0 + 1 < bey_yrs.length && bey_yrs[bi0 + 1] <= yr) bi0++;
        bi1 = Math.min(bey_yrs.length - 1, bi0 + 1);
        alpha_b = (bi1 > bi0) ? (yr - bey_yrs[bi0])/(bey_yrs[bi1] - bey_yrs[bi0]) : 0.0;
      }
      for (let k = 0; k < 12*b_sz; k++) {
        let tb = (1.0 - alpha_b)*beyer.T_clim.data[bi0*12*b_sz + k] + alpha_b*beyer.T_clim.data[bi1*12*b_sz + k];
        let pb = (1.0 - alpha_b)*beyer.P_clim.data[bi0*12*b_sz + k] + alpha_b*beyer.P_clim.data[bi1*12*b_sz + k];
        dt_b[k] = tb - beyer.T_ref.data[k];
        rp_b[k] = Math.max(0.10, Math.min(8.0, pb/Math.max(beyer.P_ref.data[k], 1.0)));
      }
      let dt_bey = bilinearUpsamplePeriodic(dt_b, 12, beyer.lat.data, beyer.lon.data, lat_1d, lon_1d);
      let rp_bey = bilinearUpsamplePeriodic(rp_b, 12, beyer.lat.data, beyer.lon.data, lat_1d, lon_1d);

      let dz_glac = interpGlac1dDz(yr, glac_data.t_ka, glac_data.hdc, glac_modern);
      let dz_glac_5m = bilinearUpsamplePeriodic(dz_glac, 1, glac_data.lat, glac_data.lon, lat_1d, lon_1d);
      let dz_c = new Float32Array(c_sz);
      for (let k = 0; k < c_sz; k++) dz_c[k] = ccsm.Z_clim.data[ci*c_sz + k] - ccsm.Z_ref.data[k];
      let dz_ccsm_5m = bilinearUpsamplePeriodic(dz_c, 1, ccsm.lat.data, ccsm.lon.data, lat_1d, lon_1d);

      for (let m = 0; m < 12; m++) {
        let m_off = m*sz;
        for (let r = 0; r < GRID_H; r++) {
          let wb = w_bey_lat[r], omw = 1.0 - wb, row = r*GRID_W;
          for (let c = 0; c < GRID_W; c++) {
            let i = row + c, k = m_off + i;
            let tc = t_base_5m[k] + dt_ccsm[k], tbv = t_base_5m[k] + dt_bey[k];
            t_m[m][i] = omw*tc + wb*tbv - 0.0065*(dz_glac_5m[i] - dz_ccsm_5m[i]);
            p_m[m][i] = omw*Math.max(0.0, p_base_5m[k]*rp_ccsm[k]) + wb*Math.max(0.0, p_base_5m[k]*rp_bey[k]);
          }
        }
      }
    }

    let { pet_ann, pet_m } = computeThornthwaiteWillmottPetMonthly(t_m, dl_m, days_m);
    let runoff = computeMonthlySnowmeltRunoff(t_m, p_m, pet_m, 2.6);
    let p_ann = new Float32Array(sz), t_ann = new Float32Array(sz), t_hot = new Float32Array(sz).fill(-999.0), gdd0 = new Float32Array(sz), gdd5 = new Float32Array(sz);
    for (let m = 0; m < 12; m++) {
      let tm = t_m[m], pm = p_m[m], dm = days_m[m];
      for (let i = 0; i < sz; i++) {
        p_ann[i] += pm[i];
        t_ann[i] += tm[i]/12.0;
        if (tm[i] > t_hot[i]) t_hot[i] = tm[i];
        if (tm[i] > 0.0) gdd0[i] += tm[i]*dm;
        if (tm[i] > 5.0) gdd5[i] += (tm[i] - 5.0)*dm;
      }
    }
    let deficit = new Float32Array(sz);
    for (let i = 0; i < sz; i++) deficit[i] = Math.max(0.0, pet_ann[i] - p_ann[i]);

    let water_zero = new Uint8Array(sz);
    for (let i = 0; i < sz; i++) water_zero[i] = (la_t[i] === 0.0) ? 1 : 0;
    let { labels: wlbl, num_labels: w_n } = hc.connectedComponents8(water_zero, GRID_H, GRID_W);
    let wsizes = new Int32Array(w_n + 1);
    for (let i = 0; i < sz; i++) wsizes[wlbl[i]]++;
    wsizes[0] = 0;
    let ocean_lbl = 0;
    for (let id = 1; id <= w_n; id++) if (wsizes[id] > wsizes[ocean_lbl]) ocean_lbl = id;

    let big_sea = new Uint8Array(sz);
    let sea_cids = new Set([ocean_lbl]);
    let cid_mins = new Map(), cid_vals = new Map();
    for (let i = 0; i < sz; i++) {
      let c = wlbl[i];
      if (c === 0) continue;
      if (wsizes[c] >= 80) big_sea[i] = 1;
      if (c !== ocean_lbl && wsizes[c] >= 80) {
        let zv = z_p10[i];
        if (!cid_mins.has(c) || zv < cid_mins.get(c)) cid_mins.set(c, zv);
        if (!cid_vals.has(c)) cid_vals.set(c, []);
        cid_vals.get(c).push(zv);
      }
    }
    for (let [c, arr] of cid_vals.entries()) {
      arr.sort((a, b) => a - b);
      if (cid_mins.get(c) <= -20.0 && arr[Math.trunc(arr.length/2)] <= -2.0) sea_cids.add(c);
    }

    let z_base = new Float32Array(sz), z_work = new Float32Array(sz), sink_code = new Uint8Array(sz);
    let sea_sink = new Uint8Array(sz);
    for (let i = 0; i < sz; i++) {
      let land_m = la_t[i] > 0.0, paleo_sh = land_m && !mod_land_mask[i];
      let zb = paleo_sh ? z_bed_p10[i] : z_p10[i];
      z_base[i] = zb;
      let ub = riv_upland_clean[i] > 0.0 ? Math.min(1.0, Math.log10(1.0 + riv_upland_clean[i])/6.5) : 0.0;
      let ss = sea_cids.has(wlbl[i]);
      sea_sink[i] = ss ? 1 : 0;
      z_work[i] = ss ? -12000.0 : (zb - 22.0*ub - 2.0*(riv_prom_clean[i] > 0.05 ? 1.0 : 0.0));
      sink_code[i] = ss ? 1 : (endo_lake_mask[i] > 0 ? 2 : 0);
    }

    let z_breached = HK.breachDepressionsLeastCost(z_work, sink_code, riv_seed_bool, cos_lat, GRID_H, GRID_W);
    let sink_bool = new Uint8Array(sz);
    for (let i = 0; i < sz; i++) if (sink_code[i] > 0) sink_bool[i] = 1;
    let z_eff = HK.resolveFlatsBarnes(z_breached, sink_bool, GRID_H, GRID_W);
    let order = Int32Array.from({ length: sz }, (_, i) => i).sort((a, b) => z_eff[b] - z_eff[a]);

    let routed = HK.routeMfdAndHand({
      area_km2: cell_area_km2, cos_lat: cos_lat, deficit_mm: deficit, endo_mask: endo_lake_mask,
      h: GRID_H, ocean_mask: sea_sink, order: order, p_ann_mm: p_ann, riv_len_km: riv_len_clean,
      riv_prom: riv_prom_clean, runoff_mm: runoff, slope_p25: slope_p25, w: GRID_W, z_eff: z_eff,
      z_p10: z_base, z_relief: z_relief
    });

    let d_sea_px = VIA.periodicEdt(big_sea);
    let d_sea_km = new Float32Array(sz);
    for (let r = 0; r < GRID_H; r++) {
      let km = cell_km_row[r], row = r*GRID_W;
      for (let c = 0; c < GRID_W; c++) d_sea_km[row + c] = d_sea_px[row + c]*km;
    }
    let p_ann_ep_s30 = VIA.gaussianFilterPeriodicX(p_ann, 30.0);

    let p_eff = new Float32Array(sz);
    for (let i = 0; i < sz; i++) {
      let f_paleo_gw = Math.max(0.70, Math.min(1.65, (p_ann_ep_s30[i]/Math.max(15.0, p_ann_modern_smooth30[i]))**0.30));
      let f_arid_shelf = 1.0 - VIA.smoothstep(p_ann[i], 180.0, 420.0);
      let shelf_wtd = Math.max(5.0, Math.min(45.0, routed.hand_m[i] + 5.0 + 18.0*f_arid_shelf));
      let buried = mod_land_mask[i] && d_mod_sea_km[i] <= 18.0 && d_sea_km[i] > d_mod_sea_km[i] + 5.0;
      let wtd_eff = wtd_valid[i] ? (buried ? Math.max(wtd_m[i], Math.max(4.0, Math.min(45.0, routed.hand_m[i] + 4.0 + 14.0*f_arid_shelf))) : wtd_m[i]) : (la_t[i] > 0.0 && !mod_land_mask[i] ? shelf_wtd : 500.0);
      let q_gw_wtd = 0.0;
      if (wtd_valid[i] || (la_t[i] > 0.0 && !mod_land_mask[i])) {
        let f_arid_art = 1.0 - VIA.smoothstep(p_ann[i], 180.0, 380.0);
        let f_flat_o = 1.0 - VIA.smoothstep(slope_p25[i], 2.0, 5.5);
        let f_inland = (1.0 - VIA.smoothstep(z_p10[i], -5.0, 20.0))*VIA.smoothstep(d_mod_sea_km[i], 55.0, 95.0);
        let f_escarp = Math.max(VIA.smoothstep(z_relief[i], 10.0, 28.0)*f_flat_o, f_inland);
        let f_sh = Math.exp(-wtd_eff/9.0)*(1.0 - VIA.smoothstep(wtd_eff, 20.0, 45.0));
        let f_art = Math.exp(-wtd_eff/18.0)*(1.0 - VIA.smoothstep(wtd_eff, 22.0, 40.0))*f_escarp*f_arid_art;
        let f_day = Math.max(1.0 - VIA.smoothstep(wtd_eff, 2.0, 10.0), 0.65*(1.0 - VIA.smoothstep(routed.hand_m[i], 10.0, 40.0)) + 0.55*(z_relief[i]/(z_relief[i] + 30.0))*f_flat_o);
        q_gw_wtd = (210.0*f_sh*f_day + 520.0*f_art + 560.0*f_wtd_trough_static[i]*f_arid_art)*f_paleo_gw;
      }
      let p_snow = 0.0;
      for (let m = 0; m < 12; m++) if (t_m[m][i] <= 0.0) p_snow += p_m[m][i];
      let f_snow_ret = 1.0 - 0.50*(p_snow/Math.max(1.0, p_ann[i]))*VIA.smoothstep(slope_p25[i], 1.5, 8.0);
      let f_infilt = (0.28 + 0.72*Math.exp(-Math.max(0.0, slope_p25[i] - 1.0)/4.5)*(1.0 - 0.35*VIA.smoothstep(slope_med[i], 3.5, 14.0)))*f_snow_ret;
      let safe_la = Math.max(1.0, la_t[i]), irr_f = Math.max(0.0, Math.min(1.0, irr_t[i]/safe_la));
      p_eff[i] = p_ann[i]*f_infilt + routed.q_surf_mm[i] + routed.q_gw_mm[i] + q_gw_wtd + 750.0*irr_f;
      routed.q_gw_mm[i] = routed.q_surf_mm[i] + routed.q_gw_mm[i] + q_gw_wtd;
    }
    let aet_eff = budykoFuAet(p_eff, pet_ann, 2.6);
    let alpha_moist = new Float32Array(sz);
    for (let i = 0; i < sz; i++) alpha_moist[i] = Math.max(0.0, Math.min(1.0, aet_eff[i]/Math.max(50.0, pet_ann[i])));

    let grz_clip = new Float32Array(sz), ag_int = new Float32Array(sz);
    for (let i = 0; i < sz; i++) {
      let safe_la = Math.max(1.0, la_t[i]);
      let cf = Math.min(1.0, crp_t[i]/safe_la), rf = Math.min(1.0, rice_t[i]/safe_la), gf = Math.min(1.0, grz_t[i]/safe_la);
      let irf = Math.min(1.0, irr_t[i]/safe_la);
      let w_loc = p_eff[i] - 750.0*irf;
      let irr_eff = (w_loc >= 95.0 || routed.q_km3_out[i] >= 0.05 || irf >= 0.04) ? irf : 0.0;
      grz_clip[i] = Math.min(1.0, gf/0.15);
      ag_int[i] = Math.min(1.0, (cf + 1.5*irr_eff + 1.5*rf)/0.05);
    }
    let phi_past_reg = VIA.gaussianFilterPeriodicX(grz_clip, 18.0);
    let phi_ag_reg = VIA.gaussianFilterPeriodicX(ag_int, 14.0);

    let has_water_src = new Uint8Array(sz), ice_nival_free = new Uint8Array(sz);
    for (let i = 0; i < sz; i++) {
      let f_arc = VIA.smoothstep(t_hot[i], 2.0, 5.5)*VIA.smoothstep(gdd0[i], 100.0, 280.0);
      if (la_t[i] > 0.0 && yr >= island_arrival[i] && kg_t[i] !== 30 && z_mean[i] < nival_elev[i] && f_arc > 0.02) {
        ice_nival_free[i] = 1;
        if (p_eff[i] >= 85.0 || routed.q_km3_out[i] >= 0.05 || (routed.q_gw_mm[i]) >= 45.0 || d_sea_km[i] <= 20.0)
          has_water_src[i] = 1;
      }
    }
    let d_water_px = VIA.periodicEdt(has_water_src);
    let f1_warm = zeroAnchoredLogistic(gdd5, 0.0052, 1334.0);
    let f1_cold = zeroAnchoredLogistic(gdd5, 0.0065, 780.0);
    let f2_alpha = zeroAnchoredLogistic(alpha_moist, 14.705, 0.3295);

    let k_total = new Float32Array(sz), w_eff_out = new Float32Array(sz);
    for (let r = 0; r < GRID_H; r++) {
      let km = cell_km_row[r], row = r*GRID_W;
      for (let c = 0; c < GRID_W; c++) {
        let i = row + c;
        if (!ice_nival_free[i]) continue;
        let f_hyp = 1.0 - VIA.smoothstep(z_mean[i], 3950.0, nival_elev[i]);
        let f_arc = VIA.smoothstep(t_hot[i], 2.0, 5.5)*VIA.smoothstep(gdd0[i], 100.0, 280.0);
        let e_loss = Math.min(42.0, 0.032*pet_ann[i]);
        let npp_a = 3000.0*(1.0 - Math.exp(-0.0009695*Math.max(0.0, aet_eff[i] - e_loss)))*VIA.smoothstep(alpha_moist[i], 0.025, 0.065);
        let npp = Math.min(npp_a, 3000.0/(1.0 + Math.exp(1.315 - 0.119*t_ann[i])));
        let npp_s = Math.min(npp, 1360.0)*Math.exp(-0.00042*Math.max(0.0, npp - 1360.0));

        let q_lm = routed.q_gw_mm[i]/12.0, gsm = 0;
        for (let m = 0; m < 12; m++) if (t_m[m][i] >= 5.0 && (p_m[m][i] + q_lm) >= 8.0) gsm++;
        let k_hg = 0.00038*npp_s*(0.20 + 0.80*((gsm/12.0)**0.85))*f_hyp*Math.max(0.35, Math.min(1.0, 0.35 + 0.65*(npp_s/350.0)));
        let q_term = Math.log1p(Math.max(0.0, routed.q_km3_out[i])/12.0);
        let k_aq = 0.35*Math.exp(-Math.max(0.0, d_sea_km[i] - 9.0)/15.0)*f_arc +
          0.10*Math.max(q_term/(1.0 + 0.45*q_term), nat_lake_mask[i] > 0 ? 0.45 : 0.0)*f_arc*f_hyp;

        let dw = d_water_px[i]*km;
        let f_wr = (dw <= 45.0) ? Math.exp(-Math.max(0.0, dw - 10.0)/22.0) : 0.0;
        let f_st = VIA.smoothstep(npp, 80.0, 380.0)*(1.0 - 0.65*VIA.smoothstep(npp, 1000.0, 1600.0));
        let k_fp = (f_wr > 0.05 ? Math.max(k_hg, 0.28*f_wr*k_hg) : k_hg) + 0.45*phi_past_reg[i]*f_st*f_wr*k_hg*f_hyp;

        let safe_la = Math.max(1.0, la_t[i]), cf = Math.min(1.0, crp_t[i]/safe_la), rf = Math.min(1.0, rice_t[i]/safe_la), irf = Math.min(1.0, irr_t[i]/safe_la);
        let w_loc = p_eff[i] - 750.0*irf, irr_eff = (w_loc >= 95.0 || routed.q_km3_out[i] >= 0.05 || irf >= 0.04) ? irf : 0.0;
        let f1_b = Math.max(f1_warm[i], 0.45*f1_cold[i]);
        let s_ag = f1_b*(f2_alpha[i]*(0.35 + 0.65*(alpha_moist[i]**1.3)))*f_slope_ag[i];
        let f_lp = (1.0 - VIA.smoothstep(slope_p25[i], 0.15, 1.20))*(1.0 - VIA.smoothstep(z_p10[i], 160.0, 360.0))*(1.0 - VIA.smoothstep(routed.hand_m[i], 8.0, 32.0))*(1.0 - VIA.smoothstep(routed.d_path[i], 18.0, 75.0));
        let q_rw = routed.q_ref[i] >= 5.0 ? Math.min(1.0, Math.log1p(routed.q_ref[i]/10.0)/2.1) : 0.0;
        let f_al = q_rw*f_lp*f1_warm[i];
        let loc_al = Math.min(2.2, 2.2*cf + 10.0*irr_eff + 4.5*rf + 0.10*phi_ag_reg[i]);
        let k_ag = f_hyp*(20.0*s_ag*Math.min(1.0, 1.8*cf + 0.10*phi_ag_reg[i]) + 125.0*f_al*loc_al +
          260.0*irr_eff*Math.max(0.08, Math.min(1.0, w_loc/220.0))*f1_b*f_slope_ag[i] +
          180.0*Math.sqrt(Math.max(0.0, irr_eff*f_al))*f1_b + 75.0*rf*s_ag);
        k_total[i] = k_fp + k_aq + k_ag;
        w_eff_out[i] = alpha_moist[i];
      }
    }

    VIA.writeF32Geopng(path.join(cc_dir, `w_eff_${yr}.png`), w_eff_out);
    VIA.writeF32Geopng(path.join(cc_dir, `k_eff_${yr}.png`), k_total);
    console.log(`  wrote epoch ${yr}`);
  }

  if (!options.epochs) {
    fs.writeFileSync(path.join(cc_dir, "carrying_capacity_manifest.json"), JSON.stringify({
      epochs: CANONICAL_EPOCHS,
      generated_at_gmt0: new Date().toISOString(),
      hab_extinction_persons_km2: K_EXT_THRESHOLD,
      model_version: "v4.2_zero_blur_zero_arctic_slivers"
    }, null, 2), "utf8");
  }
}

module.exports = {
  budykoFuAet: budykoFuAet,
  computeMonthlySnowmeltRunoff: computeMonthlySnowmeltRunoff,
  computeThornthwaiteWillmottPetMonthly: computeThornthwaiteWillmottPetMonthly,
  main: main,
  resolveYearFile: resolveYearFile,
  zeroAnchoredLogistic: zeroAnchoredLogistic
};

if (require.main === module) {
  let skip_shelf = process.argv.includes("--skip-shelf");
  let epochs_i = process.argv.indexOf("--epochs");
  let epochs = (epochs_i !== -1) ? process.argv.slice(epochs_i + 1).map(Number).filter(Number.isFinite) : null;
  main({ epochs: epochs, skip_shelf: skip_shelf }).catch((e) => {
    console.error("[build_viscount_hollinger_caches] Failed:", e);
    process.exit(1);
  });
}
