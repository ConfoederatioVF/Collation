//Initialise functions
{
  let fs = global.fs || require("fs");
  let path = global.path || require("path");
  let { PNG } = global.pngjs || require("pngjs");
  /**
   * Two-regime Historical County Areal Census (`1700–1870`) & Native-American/Pioneer Bleeding Frontier Engine
   * (`CENTAUR-II`). Restricts enumerated US/Canadian counties (`county_id > 0`) from prehistoric kriging while
   * preserving non-stationary Matérn residual kriging plus valley-channelled pioneer spillover outside settled counties.
   *
   * @class ViscountCountyCensusFrontier
   */
  global.ViscountCountyCensusFrontier = class {
    /**
     * Step A: Loads and caches the nearest decennial historical county GeoPNG (`county_id_<yr>.png`)
     * and metadata JSON (`county_meta_<yr>.json`) projected onto the regional domain mask.
     * @alias ViscountCountyCensusFrontier.A_loadCountySnapshotForYear
     *
     * @param {Object} arg0_mask_data
     * @param {number} arg1_year
     * @param {Object} arg2_ccf_cfg
     * @param {Map} arg3_cache
     *
     * @returns {Object|null}
     */
    static A_loadCountySnapshotForYear (arg0_mask_data, arg1_year, arg2_ccf_cfg, arg3_cache) {
      //Convert from parameters
      let mask_data = arg0_mask_data;
      let year = Number(arg1_year) || 1700;
      let ccf_cfg = (arg2_ccf_cfg) ? arg2_ccf_cfg : {};
      let cache = arg3_cache;

      //Declare local instance variables.
      let bnd_max = Number(ccf_cfg.boundary_maturity_max) || 0.85;
      let bnd_min = Number(ccf_cfg.boundary_maturity_min) || 0.15;
      let start_yr = Number(ccf_cfg.start_year) || 1700;
      let end_yr = Number(ccf_cfg.end_year) || 1870;
      if (year < start_yr || year > end_yr) return null;
      let final_yr = Number(ccf_cfg.final_boundary_reference_year) || end_yr;
      let giant_area_thr = Number(ccf_cfg.giant_frontier_area_km2) || 15000;
      let giant_dens_thr = Number(ccf_cfg.giant_frontier_density_km2) || 2.2;
      let n_valid = mask_data.valid_cell_count;
      let proj_root = mask_data.project_root || ".";
      let rasters_rel = ccf_cfg.rasters_folder || "histmap/1.data_raw/population_regional/CENTAUR/_shared/censuses/counties/rasters";
      let snap_yr = Math.max(start_yr, Math.min(end_yr, Math.round(year/10)*10));
      let valid_indices = mask_data.valid_indices;

      //Guard clauses
      let ckey = `ccf_snap_${snap_yr}_${n_valid}`;
      if (cache && cache.has(ckey)) return cache.get(ckey);

      let meta_path = path.resolve(proj_root, rasters_rel, `county_meta_${snap_yr}.json`);
      let png_path = path.resolve(proj_root, rasters_rel, `county_id_${snap_yr}.png`);
      if (!fs.existsSync(meta_path) || !fs.existsSync(png_path)) return null;

      //Function body
      let county_id = new Int32Array(n_valid);
      let is_giant = new Uint8Array(n_valid);
      let meta_by_id = new Map();
      let png = PNG.sync.read(fs.readFileSync(png_path));
      let raw_meta = JSON.parse(fs.readFileSync(meta_path, "utf8"));
      let counties_obj = raw_meta.counties || {};
      let c_keys = Object.keys(counties_obj);

      for (let i = 0; i < c_keys.length; i++) {
        let m = counties_obj[c_keys[i]];

        if (!m) continue;
        let area_km2 = Math.max(1, Number(m.area_km2) || 1);
        let c_pop = Math.max(0, Number(m.census_pop) || 0);
        let cid = Number(m.id);
        let dens = c_pop/area_km2;
        let giant_flag = Boolean(m.is_giant_frontier || (area_km2 > giant_area_thr && dens < giant_dens_thr));

        meta_by_id.set(cid, {
          area_km2: area_km2,
          boundary_maturity: 1.0,
          census_pop: c_pop,
          country: m.country || "",
          density_per_km2: dens,
          id: cid,
          is_giant_frontier: giant_flag,
          name: m.name || "",
          u_bnd: (snap_yr >= final_yr && giant_flag) ? 0.0 : 1.0
        });
      }

      for (let i = 0; i < n_valid; i++) {
        let p4 = valid_indices[i]*4;

        if (png.data[p4 + 3] === 0) continue;
        let cid = (png.data[p4] << 8) | png.data[p4 + 1];

        if (cid > 0) {
          let meta = meta_by_id.get(cid);

          county_id[i] = cid;
          if (meta && meta.is_giant_frontier) is_giant[i] = 1;
        }
      }

      //Compute county-boundary subdivision maturity sqrt(HHI) against terminal reference county boundaries
      if (snap_yr < final_yr) {
        let f_key = `ccf_final_cid_${final_yr}_${n_valid}`;
        let final_cid = (cache && cache.has(f_key)) ? cache.get(f_key) : null;

        if (!final_cid) {
          let final_png_p = path.resolve(proj_root, rasters_rel, `county_id_${final_yr}.png`);

          if (fs.existsSync(final_png_p)) {
            let f_png = PNG.sync.read(fs.readFileSync(final_png_p));

            final_cid = new Int32Array(n_valid);
            for (let i = 0; i < n_valid; i++) {
              let p4 = valid_indices[i]*4;

              if (f_png.data[p4 + 3] > 0) final_cid[i] = (f_png.data[p4] << 8) | f_png.data[p4 + 1];
            }
            if (cache) cache.set(f_key, final_cid);
          }
        }
        if (final_cid) {
          let hhi_map = new Map();
          let pair_cnt = new Map();
          let size_y = new Map();

          for (let i = 0; i < n_valid; i++) {
            let cy = county_id[i];

            if (cy <= 0) continue;
            size_y.set(cy, (size_y.get(cy) || 0) + 1);
            let cf = final_cid[i];

            if (cf > 0) {
              let pk = cy*100000 + cf;

              pair_cnt.set(pk, (pair_cnt.get(pk) || 0) + 1);
            }
          }
          pair_cnt.forEach(function (arg0_inter, arg1_pk) {
            let cy = Math.floor(arg1_pk/100000);
            let sy = size_y.get(cy) || arg0_inter;
            let frac = arg0_inter/Math.max(1, sy);

            hhi_map.set(cy, (hhi_map.get(cy) || 0) + frac*frac);
          });
          meta_by_id.forEach(function (arg0_m, arg1_cid) {
            let hhi = hhi_map.get(arg1_cid);

            if (hhi === undefined) return;
            let m_bnd = Math.sqrt(Math.max(0, Math.min(1, hhi)));
            let t_b = Math.max(0, Math.min(1, (m_bnd - bnd_min)/Math.max(1e-4, bnd_max - bnd_min)));

            arg0_m.boundary_maturity = m_bnd;
            arg0_m.u_bnd = t_b*t_b*(3 - 2*t_b);
          });
        }
      }

      let out_obj = {
        county_id: county_id,
        is_giant: is_giant,
        meta_by_id: meta_by_id,
        snap_yr: snap_yr
      };

      if (cache) cache.set(ckey, out_obj);

      //Return statement
      return out_obj;
    }


    /**
     * Step B: Computes un-blurred raw HYDE rural suitability, biophysical valley/coastal weight, and
     * documented-settlement pull & urban subtraction arrays for historical census/frontier synthesis.
     * @alias ViscountCountyCensusFrontier.B_computeUnblurredCountyWeights
     *
     * @param {Object} arg0_mask_data
     * @param {Object} arg1_bio_covs
     * @param {Object} arg2_hu_ctx
     * @param {number} arg3_year
     * @param {Object} arg4_config
     * @param {Object} arg5_ccf_cfg
     * @param {Map} arg6_cache
     *
     * @returns {Object}
     */
    static B_computeUnblurredCountyWeights (arg0_mask_data, arg1_bio_covs, arg2_hu_ctx, arg3_year, arg4_config, arg5_ccf_cfg, arg6_cache) {
      //Convert from parameters
      let mask_data = arg0_mask_data;
      let bio_covs = arg1_bio_covs;
      let hu_ctx = arg2_hu_ctx;
      let year = Number(arg3_year) || 1700;
      let config = (arg4_config) ? arg4_config : {};
      let ccf_cfg = (arg5_ccf_cfg) ? arg5_ccf_cfg : {};
      let cache = arg6_cache;

      //Declare local instance variables.
      let bio_suit = new Float32Array(mask_data.valid_cell_count);
      let cell_area = mask_data.cell_land_area;
      let cov_paths = (config.kriging_config && config.kriging_config.covariate_paths) ?
        config.kriging_config.covariate_paths : {};
      let grid_h = mask_data.grid_height;
      let grid_w = mask_data.grid_width;
      let hlp_p = (typeof __dirname !== "undefined" && fs.existsSync(path.join(__dirname, "ViscountHUResidualHelpers.js"))) ?
        path.join(__dirname, "ViscountHUResidualHelpers.js") :
        path.resolve(process.cwd(), "histmap/3.data_transform/population_Substrata.viscount/centaur/ViscountHUResidualHelpers.js");
      let helpers = global.ViscountHUResidualHelpers || require(hlp_p).ViscountHUResidualHelpers;
      let hyde_1600_arr;
      let hyde_1600_dens = new Float32Array(mask_data.valid_cell_count);
      let hyde_lbl = helpers.resolveHYDEYearLabel(year);
      let hyde_masked_dens = new Float32Array(mask_data.valid_cell_count);
      let hyde_raw_dens = new Float32Array(mask_data.valid_cell_count);
      let hyde_raw_dir = path.resolve(mask_data.project_root || ".", cov_paths.hyde_raw_rasters_folder || "histmap/2.data_cleaning/landuse_HYDE/rasters");
      let hyde_yr_masked_arr;
      let n_valid = mask_data.valid_cell_count;
      let p2v = mask_data.pixel_to_valid_idx;
      let perm_ice = (bio_covs && bio_covs.perm_ice) ? bio_covs.perm_ice : null;
      let sett_boost_compact = new Float32Array(n_valid);
      let sett_boost_giant = new Float32Array(n_valid);
      let sett_pop_at_v = new Float32Array(n_valid);
      let settlements = (hu_ctx && Array.isArray(hu_ctx.settlements)) ? hu_ctx.settlements : [];
      let sigma_c = Number(ccf_cfg.settlement_sigma_compact_px) || 0.85;
      let sigma_g = Number(ccf_cfg.settlement_sigma_giant_px) || 1.10;
      let total_px = grid_w*grid_h;
      let um_p = (typeof __dirname !== "undefined" && fs.existsSync(path.resolve(__dirname, "../ViscountUrbanMask.js"))) ?
        path.resolve(__dirname, "../ViscountUrbanMask.js") :
        path.resolve(process.cwd(), "histmap/3.data_transform/population_Substrata.viscount/ViscountUrbanMask.js");
      let umask = global.ViscountUrbanMask || require(um_p).ViscountUrbanMask;
      let valid_indices = mask_data.valid_indices;

      //Function body
      hyde_1600_arr = umask.loadUrbanMaskedHYDEPopcRaster(mask_data, 1600, cache, config);
      hyde_yr_masked_arr = umask.loadUrbanMaskedHYDEPopcRaster(mask_data, year, cache, config);
      let rur_path = path.join(hyde_raw_dir, `rurc_${hyde_lbl}.png`);
      let pop_path = path.join(hyde_raw_dir, `popc_${hyde_lbl}.png`);
      let raw_path = fs.existsSync(rur_path) ? rur_path : pop_path;
      let raw_grid = fs.existsSync(raw_path) ? helpers.readCachedGlobalFloat(raw_path, total_px, cache) : null;
      if (!raw_grid) console.error(`[ViscountCountyCensusFrontier] Missing raw HYDE raster for year=${year}: ${rur_path}`);
      let u_coast = (bio_covs && bio_covs.u_coastal) ? bio_covs.u_coastal : null;
      let u_fluv = (bio_covs && bio_covs.u_fluvial) ? bio_covs.u_fluvial : null;
      let u_terr = (bio_covs && bio_covs.u_terrain) ? bio_covs.u_terrain : null;

      for (let i = 0; i < n_valid; i++) {
        if (perm_ice && perm_ice[i] <= 0.05) continue;
        let gidx = valid_indices[i];
        let la_i = Math.max(1.0, cell_area[i]);
        let r_val = (raw_grid && raw_grid[gidx] > 0) ? raw_grid[gidx] : 0;
        let c_t = u_coast ? u_coast[i] : 0;
        let f_t = u_fluv ? u_fluv[i] : 0;
        let t_t = u_terr ? Math.max(0.05, Math.min(1.5, u_terr[i])) : 0.85;

        hyde_1600_dens[i] = (hyde_1600_arr && hyde_1600_arr[i] > 0) ? hyde_1600_arr[i]/la_i : 0;
        hyde_masked_dens[i] = (hyde_yr_masked_arr && hyde_yr_masked_arr[i] > 0) ? hyde_yr_masked_arr[i]/la_i : 0;
        hyde_raw_dens[i] = r_val/la_i;
        bio_suit[i] = Math.max(0.08, (0.25 + 0.75*f_t)*(0.55 + 0.45*c_t)*(0.35 + 0.65*t_t));
      }

      let cdd_p = (typeof __dirname !== "undefined" && fs.existsSync(path.join(__dirname, "ViscountCentaurDasymetricDetail.js"))) ?
        path.join(__dirname, "ViscountCentaurDasymetricDetail.js") :
        path.resolve(process.cwd(), "histmap/3.data_transform/population_Substrata.viscount/centaur/ViscountCentaurDasymetricDetail.js");
      let cdd_cls = global.ViscountCentaurDasymetricDetail || (fs.existsSync(cdd_p) ? require(cdd_p).ViscountCentaurDasymetricDetail : null);
      let k_eff_yr = (typeof helpers.loadCarryingCapacityForYear === "function") ?
        helpers.loadCarryingCapacityForYear(mask_data, year, cache) : null;
      let hyde_decliff_dens = (bio_covs && bio_covs.sub_iso_valid && n_valid >= 2000 && cdd_cls) ?
        cdd_cls.C_removeSubIsoCliffsPreserveMicroTexture(
          mask_data,
          hyde_raw_dens,
          bio_covs.sub_iso_valid,
          0.004,
          10,
          0.02,
          4.5,
          true,
          bio_covs.elev_valid || null,
          k_eff_yr
        ) : hyde_raw_dens;

      //Accumulate documented settlements at exact target year
      let inv_2s2_c = 0.5/(sigma_c*sigma_c);
      let inv_2s2_g = 0.5/(sigma_g*sigma_g);
      let rc_win = Math.min(2, Math.ceil(2.6*sigma_c));
      let rg_win = Math.min(3, Math.ceil(2.6*sigma_g));

      for (let i = 0; i < settlements.length; i++) {
        let s = settlements[i];
        let pts = s.series || [];
        let pop_s = 0;

        for (let k = 0; k < pts.length; k++) {
          if (pts[k][0] === year) {
            pop_s = pts[k][1];
            break;
          }
          if (k + 1 < pts.length && pts[k][0] <= year && year <= pts[k + 1][0]) {
            let span = Math.max(1, pts[k + 1][0] - pts[k][0]);
            let t = (year - pts[k][0])/span;

            pop_s = (1 - t)*pts[k][1] + t*pts[k + 1][1];
            break;
          }
        }
        let pop_boost = (pop_s > 0) ? pop_s : helpers.interpolateSeries(pts, year, 40);

        if (pop_s <= 0 && pop_boost <= 0) continue;

        let gx = s.gx;
        let gy = s.gy;
        let v_center = (p2v) ? p2v[gy*grid_w + gx] : -1;

        if (v_center < 0 && p2v) {
          for (let rad = 1; rad <= 2 && v_center < 0; rad++) {
            for (let dy = -rad; dy <= rad && v_center < 0; dy++) {
              let nr = gy + dy;

              if (nr < 0 || nr >= grid_h) continue;
              for (let dx = -rad; dx <= rad; dx++) {
                let nv = p2v[nr*grid_w + ((gx + dx + grid_w) % grid_w)];

                if (nv >= 0) {
                  v_center = nv;
                  break;
                }
              }
            }
          }
        }
        if (v_center >= 0 && pop_s > 0) sett_pop_at_v[v_center] += pop_s;

        if (!p2v || pop_boost <= 0) continue;
        let cos_l = Math.max(0.20, s.cos_lat || 0.70);
        let dc_max_g = Math.min(18, Math.ceil(rg_win/cos_l));
        let wt_pull = Math.log10(1 + pop_boost/250);

        for (let dr = -rg_win; dr <= rg_win; dr++) {
          let nr = gy + dr;

          if (nr < 0 || nr >= grid_h) continue;
          for (let dc = -dc_max_g; dc <= dc_max_g; dc++) {
            let nv = p2v[nr*grid_w + ((gx + dc + grid_w) % grid_w)];

            if (nv < 0) continue;
            let dx_m = dc*cos_l;
            let d2 = dr*dr + dx_m*dx_m;

            if (d2 < rc_win*rc_win) {
              let tc = 0.5*(1 + Math.cos(Math.PI*Math.sqrt(d2)/rc_win));

              sett_boost_compact[nv] += wt_pull*tc*Math.exp(-d2*inv_2s2_c);
            }
            if (d2 < rg_win*rg_win) {
              let tg = 0.5*(1 + Math.cos(Math.PI*Math.sqrt(d2)/rg_win));

              sett_boost_giant[nv] += wt_pull*tg*Math.exp(-d2*inv_2s2_g)*(0.35 + 0.65*bio_suit[nv]);
            }
          }
        }
      }

      for (let i = 0; i < n_valid; i++) {
        if (sett_boost_compact[i] > 3.0) sett_boost_compact[i] = 3.0;
        if (sett_boost_giant[i] > 5.0) sett_boost_giant[i] = 5.0;
      }

      //Return statement
      return {
        bio_suit: bio_suit,
        hyde_1600_dens: hyde_1600_dens,
        hyde_1600_pop: hyde_1600_arr,
        hyde_decliff_dens: hyde_decliff_dens,
        hyde_masked_dens: hyde_masked_dens,
        hyde_raw_dens: hyde_raw_dens,
        sett_boost_compact: sett_boost_compact,
        sett_boost_giant: sett_boost_giant,
        sett_pop_at_v: sett_pop_at_v
      };
    }


    /**
     * Step C: Synthesises the 5-arcminute population surface combining Regime 1 (sharp enumerated county
     * masks + intra-county HYDE/biophysical/dasymetric/settlement structure) and Regime 2 (Indigenous residual
     * kriging + unblurred valley-channelled pioneer bleeding frontier) with zero Gaussian blurring.
     * @alias ViscountCountyCensusFrontier.C_evaluateCensusCountyAndFrontierSurface
     *
     * @param {Object} arg0_bundle
     * @param {Object} arg1_bio_covs
     * @param {Object} arg2_hu_ctx
     * @param {Float32Array} arg3_rk_pop
     * @param {number} arg4_year
     * @param {Object} arg5_ccf_cfg
     * @param {Map} arg6_cache
     *
     * @returns {Float32Array}
     */
    static C_evaluateCensusCountyAndFrontierSurface (arg0_bundle, arg1_bio_covs, arg2_hu_ctx, arg3_rk_pop, arg4_year, arg5_ccf_cfg, arg6_cache) {
      //Convert from parameters
      let bundle = arg0_bundle;
      let bio_covs = arg1_bio_covs;
      let hu_ctx = arg2_hu_ctx;
      let rk_pop = arg3_rk_pop;
      let year = Number(arg4_year) || 1700;
      let ccf_cfg = (arg5_ccf_cfg) ? arg5_ccf_cfg : {};
      let cache = arg6_cache;

      //Declare local instance variables.
      let cdd_p = (typeof __dirname !== "undefined" && fs.existsSync(path.join(__dirname, "ViscountCentaurDasymetricDetail.js"))) ?
        path.join(__dirname, "ViscountCentaurDasymetricDetail.js") :
        path.resolve(process.cwd(), "histmap/3.data_transform/population_Substrata.viscount/centaur/ViscountCentaurDasymetricDetail.js");
      let cdd_cls = global.ViscountCentaurDasymetricDetail || (fs.existsSync(cdd_p) ? require(cdd_p).ViscountCentaurDasymetricDetail : null);
      let cell_area = bundle.mask_data.cell_land_area;
      let compact_exp = Number(ccf_cfg.compact_hyde_exponent) || 0.78;
      let giant_exp = Number(ccf_cfg.giant_hyde_exponent) || 1.15;
      let giant_floor_ratio = Number(ccf_cfg.giant_county_density_floor_ratio) || 0.025;
      let grid_h = bundle.mask_data.grid_height;
      let grid_w = bundle.mask_data.grid_width;
      let mask_data = bundle.mask_data;
      let min_rural_share = Number(ccf_cfg.min_rural_share_of_county) || 0.08;
      let n_valid = mask_data.valid_cell_count;
      let p2v = mask_data.pixel_to_valid_idx;
      let perm_ice = (bio_covs && bio_covs.perm_ice) ? bio_covs.perm_ice : null;
      let pioneer_cap = Number(ccf_cfg.frontier_pioneer_density_cap_km2) || 0.55;
      let pioneer_seed_cap = Number(ccf_cfg.frontier_pioneer_seed_cap_km2) || 1.35;
      let snap = this.A_loadCountySnapshotForYear(mask_data, year, ccf_cfg, cache);
      let valid_indices = mask_data.valid_indices;

      //Guard clauses
      if (!snap) return (rk_pop) ? rk_pop : new Float32Array(n_valid);

      //Function body
      let wts = this.B_computeUnblurredCountyWeights(mask_data, bio_covs, hu_ctx, year, bundle.config, ccf_cfg, cache);
      let bio_suit = wts.bio_suit;
      let county_id = snap.county_id;
      let hab_mask = (bio_covs && bio_covs.hab_mask) ? bio_covs.hab_mask : null;
      let hyde_1600_dens = wts.hyde_1600_dens;
      let hyde_1600_pop = wts.hyde_1600_pop;
      let hyde_decliff_dens = wts.hyde_decliff_dens || wts.hyde_raw_dens;
      let hyde_masked_dens = wts.hyde_masked_dens;
      let hyde_raw_dens = wts.hyde_raw_dens;
      let is_giant = snap.is_giant;
      let meta_by_id = snap.meta_by_id;
      let u_micro = (bio_covs && bio_covs._centaur_micro_dasy) ?
        bio_covs._centaur_micro_dasy :
        ((cdd_cls && hu_ctx && hu_ctx.centaur_dasymetric_detail) ?
          cdd_cls.B_getOrBuildMicroDasymetricField(mask_data, bio_covs, hu_ctx, hu_ctx.centaur_dasymetric_detail) : null);
      let u_uopp = (bio_covs && bio_covs.uopp_valid) ? bio_covs.uopp_valid : null;

      //1. Compute per-county urban subtraction, rural target & boundary-maturity utility u_census in [0, 1]
      let c_doc_urban = new Map();
      let c_rural_target = new Map();
      let u_census_by_id = new Map();

      for (let i = 0; i < n_valid; i++) {
        let cid = county_id[i];

        if (cid > 0 && wts.sett_pop_at_v[i] > 0)
          c_doc_urban.set(cid, (c_doc_urban.get(cid) || 0) + wts.sett_pop_at_v[i]);
      }

      let meta_iter = meta_by_id.entries();
      for (let step = meta_iter.next(); !step.done; step = meta_iter.next()) {
        let cid = step.value[0];
        let m = step.value[1];
        let doc_u = c_doc_urban.get(cid) || 0;
        let rur_t = Math.max(min_rural_share*m.census_pop, m.census_pop - doc_u);
        let c_dens = rur_t/Math.max(1, m.area_km2);
        let t_d = Math.max(0, Math.min(1, (c_dens - 1.2)/1.8));
        let u_dens = t_d*t_d*(3 - 2*t_d);
        let u_bnd = (m.u_bnd !== undefined) ? m.u_bnd : 1.0;

        c_rural_target.set(cid, rur_t);
        u_census_by_id.set(cid, Math.max(u_bnd, u_dens));
      }

      //2. Crisp 8-neighbour chamfer BFS distance (<= 12 px) from settled counties (zero Gaussian blur)
      let compact_prox = new Float32Array(n_valid);
      let dist_settled = new Uint8Array(n_valid).fill(255);
      let bfs_q = [];

      for (let i = 0; i < n_valid; i++) {
        if (county_id[i] > 0 && (!perm_ice || perm_ice[i] > 0.05) && (u_census_by_id.get(county_id[i]) || 0) >= 0.5) {
          dist_settled[i] = 0;
          bfs_q.push(i);
        }
      }
      if (p2v && bfs_q.length > 0) {
        let q_head = 0;

        while (q_head < bfs_q.length) {
          let cur = bfs_q[q_head++];
          let d_cur = dist_settled[cur];

          if (d_cur >= 12) continue;
          let g = valid_indices[cur];
          let cy = Math.floor(g/grid_w);
          let cx = g % grid_w;
          let nd = d_cur + 1;

          for (let dy = -1; dy <= 1; dy++) {
            let nr = cy + dy;

            if (nr < 0 || nr >= grid_h) continue;
            for (let dx = -1; dx <= 1; dx++) {
              if (dx === 0 && dy === 0) continue;
              let nv = p2v[nr*grid_w + ((cx + dx + grid_w) % grid_w)];

              if (nv >= 0 && nd < dist_settled[nv] && (!perm_ice || perm_ice[nv] > 0.05)) {
                dist_settled[nv] = nd;
                bfs_q.push(nv);
              }
            }
          }
        }
      }
      for (let i = 0; i < n_valid; i++) {
        if (dist_settled[i] <= 12)
          compact_prox[i] = Math.exp(-dist_settled[i]/5.0);
      }

      //3. Compute raw intra-county suitability weights (Regime 1) and conserve strictly per county
      let c_weight_sum = new Map();
      let raw_w = new Float32Array(n_valid);
      let reg1_pop = new Float32Array(n_valid);

      for (let i = 0; i < n_valid; i++) {
        let cid = county_id[i];

        if (cid <= 0 || (perm_ice && perm_ice[i] <= 0.05)) continue;
        let is_hab = hab_mask ? (hab_mask[i] === 1) : true;

        if (!is_hab && (is_giant[i] || hyde_decliff_dens[i] <= 0) && wts.sett_pop_at_v[i] <= 0) continue;
        let m = meta_by_id.get(cid);

        if (!m) continue;
        let rur_t = c_rural_target.get(cid) || 0;
        let c_mean_dens = Math.max(0.01, rur_t/Math.max(1, m.area_km2));
        let u_c = u_census_by_id.get(cid);
        let um_i = u_micro ? Math.max(0.25, Math.min(4.0, u_micro[i])) : 1.0;
        let w_i = 0;

        if (u_c === undefined) u_c = 1.0;
        if (!is_giant[i] && u_c >= 0.5) {
          let h_d = Math.max(0, hyde_raw_dens[i]);

          if (h_d <= 0) h_d = Math.max(0, hyde_decliff_dens[i], 0.55*c_mean_dens);
          let h_term = Math.pow(h_d + 0.05*c_mean_dens, compact_exp);

          w_i = cell_area[i]*h_term*(0.20 + 0.80*bio_suit[i])*Math.pow(um_i, 0.65)*(1.0 + 1.5*wts.sett_boost_compact[i]);
        } else {
          let is_mod_urb = Boolean(u_uopp && u_uopp[i] > 3.8);
          let h_g_raw = is_mod_urb ? Math.max(0, hyde_masked_dens ? hyde_masked_dens[i] : 0) : Math.max(0, hyde_decliff_dens[i]);
          let h_g = (h_g_raw > 0) ? h_g_raw : 0.25*c_mean_dens;
          let h_term = Math.pow(h_g + giant_floor_ratio*c_mean_dens, giant_exp);
          let p_val = Math.min(1.0, compact_prox[i]);
          let prox_floor = 0.08 + 0.92*u_c;
          let prox_c = prox_floor + (1.0 - prox_floor)*p_val;

          w_i = cell_area[i]*h_term*(0.15 + 0.85*Math.pow(bio_suit[i], 1.15))*Math.pow(um_i, 0.70)*(0.55 + 1.6*wts.sett_boost_giant[i])*prox_c;
        }
        w_i = Math.max(1e-6, w_i);
        raw_w[i] = w_i;
        c_weight_sum.set(cid, (c_weight_sum.get(cid) || 0) + w_i);
      }

      //Safe county fallback if a small inhabited frontier county falls completely outside hab_mask
      let zero_sum_cids = new Set();

      meta_by_id.forEach(function (arg0_m, arg1_cid) {
        if ((c_rural_target.get(arg1_cid) || 0) > 0 && (c_weight_sum.get(arg1_cid) || 0) <= 0)
          zero_sum_cids.add(arg1_cid);
      });
      if (zero_sum_cids.size > 0) {
        for (let i = 0; i < n_valid; i++) {
          let cid = county_id[i];

          if (!zero_sum_cids.has(cid) || (perm_ice && perm_ice[i] <= 0.05)) continue;
          let w_fb = Math.max(1e-6, cell_area[i]*bio_suit[i]);

          raw_w[i] = w_fb;
          c_weight_sum.set(cid, (c_weight_sum.get(cid) || 0) + w_fb);
        }
      }

      for (let i = 0; i < n_valid; i++) {
        let cid = county_id[i];

        if (cid <= 0 || raw_w[i] <= 0) continue;
        let rur_t = c_rural_target.get(cid) || 0;
        let w_tot = c_weight_sum.get(cid) || 1;

        reg1_pop[i] = rur_t*(raw_w[i]/w_tot);
      }

      //4. Normalise Regime 2 Indigenous residual kriging strictly to unenumerated 1600AD baseline
      let base_1600_unenum_sum = 0;
      let rk_unenum_sum = 0;
      let rk_unenum = new Float32Array(n_valid);

      for (let i = 0; i < n_valid; i++) {
        if (perm_ice && perm_ice[i] <= 0.05) continue;
        if (county_id[i] === 0 && (!hab_mask || hab_mask[i] === 1)) {
          if (hyde_1600_pop && hyde_1600_pop[i] > 0) base_1600_unenum_sum += hyde_1600_pop[i];
          if (rk_pop && rk_pop[i] > 0) rk_unenum_sum += rk_pop[i];
        }
      }

      let rk_sc = (rk_unenum_sum > 0 && base_1600_unenum_sum > 0) ?
        Math.min(3.0, Math.max(0.005, base_1600_unenum_sum/rk_unenum_sum)) : 1.0;

      for (let i = 0; i < n_valid; i++) {
        if (perm_ice && perm_ice[i] <= 0.05) continue;
        let is_hab = hab_mask ? (hab_mask[i] === 1) : true;
        let has_sett = (wts.sett_pop_at_v[i] > 0);
        let rv = (rk_pop && rk_pop[i] > 0) ? rk_pop[i]*rk_sc : 0;

        rk_unenum[i] = (is_hab || has_sett) ? rv : 0;
      }

      //5. Combine Regime 1 & Regime 2 via Boundary-Maturity Fade + Tight BFS Terrain-Channelled Pioneer Spillover (zero Gaussian blur, zero raw HYDE state lines)
      let direct_field = new Float32Array(n_valid);
      let dist_pioneer = new Float32Array(n_valid).fill(99.0);
      let pioneer_buckets = [[], [], [], [], []];
      let seed_d = new Float32Array(n_valid);
      let u_fluv = (bio_covs && bio_covs.u_fluvial) ? bio_covs.u_fluvial : null;
      let u_terr = (bio_covs && bio_covs.u_terrain) ? bio_covs.u_terrain : null;

      for (let i = 0; i < n_valid; i++) {
        if (perm_ice && perm_ice[i] <= 0.05) continue;
        let cid = county_id[i];

        if (cid > 0 && reg1_pop[i] > 0) {
          let u_c = u_census_by_id.get(county_id[i]) || 0;

          if (u_c >= 0.5) {
            let la_i = Math.max(1.0, cell_area[i]);
            let d_i = reg1_pop[i]/la_i;

            dist_pioneer[i] = 0;
            seed_d[i] = u_c*Math.min(pioneer_seed_cap, d_i);
            pioneer_buckets[0].push(i);
          }
        }
      }

      if (p2v) {
        let p_dx = new Int8Array(n_valid);
        let p_dy = new Int8Array(n_valid);
        let p_settled = new Uint8Array(n_valid);

        for (let b = 0; b <= 4; b++) {
          let bq = pioneer_buckets[b];

          for (let qi = 0; qi < bq.length; qi++) {
            let cur = bq[qi];

            if (p_settled[cur] === 1) continue;
            p_settled[cur] = 1;
            let cdx = p_dx[cur];
            let cdy = p_dy[cur];
            let g = valid_indices[cur];
            let cy = Math.floor(g/grid_w);
            let cx = g % grid_w;
            let s_val = seed_d[cur];

            for (let dy = -1; dy <= 1; dy++) {
              let nr = cy + dy;

              if (nr < 0 || nr >= grid_h) continue;
              for (let dx = -1; dx <= 1; dx++) {
                if (dx === 0 && dy === 0) continue;
                let nv = p2v[nr*grid_w + ((cx + dx + grid_w) % grid_w)];

                if (nv < 0 || p_settled[nv] === 1 || (perm_ice && perm_ice[nv] <= 0.05)) continue;
                if (county_id[nv] !== 0) continue;
                let ndx = cdx + dx;
                let ndy = cdy + dy;
                let nd = Math.hypot(ndx, ndy);

                if (nd <= 4.0 && nd < dist_pioneer[nv]) {
                  dist_pioneer[nv] = nd;
                  seed_d[nv] = s_val;
                  p_dx[nv] = ndx;
                  p_dy[nv] = ndy;
                  let nb = Math.min(4, Math.max(b, Math.round(nd)));

                  pioneer_buckets[nb].push(nv);
                }
              }
            }
          }
        }
      }

      for (let i = 0; i < n_valid; i++) {
        if (perm_ice && perm_ice[i] <= 0.05) continue;
        let cid = county_id[i];
        let v = 0;

        if (cid > 0) {
          let u_c = u_census_by_id.get(cid);

          if (u_c === undefined) u_c = 1.0;
          let ind_gap = Math.max(0, rk_unenum[i] - reg1_pop[i]);

          v = reg1_pop[i] + (1.0 - u_c)*ind_gap;
        } else {
          let is_hab = hab_mask ? (hab_mask[i] === 1) : true;
          let has_1600 = Boolean(hyde_1600_dens && hyde_1600_dens[i] > 0);
          let can_bleed = is_hab || has_1600;
          let decay = (dist_pioneer[i] <= 4.0 && seed_d[i] > 0) ? Math.exp(-dist_pioneer[i]/1.6) : 0;
          let f_t = u_fluv ? u_fluv[i] : 0;
          let t_t = u_terr ? Math.max(0.05, Math.min(1.2, u_terr[i])) : 0.80;
          let um_i = u_micro ? Math.max(0.20, Math.min(3.5, u_micro[i])) : 1.0;
          let raw_env = seed_d[i]*decay*um_i*(0.25 + 1.25*f_t)*(0.45 + 0.75*t_t);
          let env_d = can_bleed ? pioneer_cap*Math.tanh(raw_env/Math.max(0.05, pioneer_cap)) : 0;

          v = rk_unenum[i] + env_d*cell_area[i];
        }
        direct_field[i] = (v > 0) ? Math.max(1e-5, v) : 0;
      }

      //Return statement
      return direct_field;
    }


    /**
     * Step D: Loads the binary county coverage mask (`1` = enumerated US/Canadian county polygon,
     * `0` = unenumerated Indigenous/frontier land) onto `ViscountSubstrataMosaic` valid cells.
     * @alias ViscountCountyCensusFrontier.D_loadMosaicCountyMaskForYear
     *
     * @param {Object} arg0_context
     * @param {number} arg1_year
     * @param {Object} arg2_ccf_cfg
     *
     * @returns {Uint8Array|null}
     */
    static D_loadMosaicCountyMaskForYear (arg0_context, arg1_year, arg2_ccf_cfg) {
      //Convert from parameters
      let context = arg0_context;
      let year = Number(arg1_year) || 1700;
      let ccf_cfg = (arg2_ccf_cfg) ? arg2_ccf_cfg : {};

      //Declare local instance variables.
      let start_yr = Number(ccf_cfg.start_year) || 1700;
      let end_yr = Number(ccf_cfg.end_year) || 1870;
      if (year < start_yr || year > end_yr) return null;
      let meta_path;
      let n_valid = context.n_valid;
      let png_path;
      let rasters_rel = ccf_cfg.rasters_folder || "histmap/1.data_raw/population_regional/CENTAUR/_shared/censuses/counties/rasters";
      let snap_yr = Math.max(start_yr, Math.min(end_yr, Math.round(year/10)*10));
      let valid_indices = context.valid_indices;

      //Guard clauses
      meta_path = path.resolve(context.root_dir || ".", rasters_rel, `county_meta_${snap_yr}.json`);
      png_path = path.resolve(context.root_dir || ".", rasters_rel, `county_id_${snap_yr}.png`);
      if (!fs.existsSync(png_path)) return null;

      //Function body
      let county_mask = new Uint8Array(n_valid);
      let giant_ids = new Set();
      let png = PNG.sync.read(fs.readFileSync(png_path));
      let skip_ids = new Set();

      if (fs.existsSync(meta_path)) {
        let counties_obj = JSON.parse(fs.readFileSync(meta_path, "utf8")).counties || {};
        let c_keys = Object.keys(counties_obj);

        for (let k = 0; k < c_keys.length; k++) {
          let m = counties_obj[c_keys[k]];

          if (m && m.is_giant_frontier) {
            if (Number(m.area_km2) > 400000 && Number(m.density_per_km2) < 0.15)
              skip_ids.add(Number(m.id));
            else
              giant_ids.add(Number(m.id));
          }
        }
      }

      for (let v = 0; v < n_valid; v++) {
        let p4 = valid_indices[v]*4;

        if (png.data[p4 + 3] > 0) {
          let cid = (png.data[p4] << 8) | png.data[p4 + 1];

          if (cid > 0 && !skip_ids.has(cid)) county_mask[v] = giant_ids.has(cid) ? 2 : 1;
        }
      }

      //Return statement
      return county_mask;
    }


    /**
     * Step E: Calibrates frontier-state/territory zones in `ViscountSubstrataMosaic` without crushing
     * unenumerated Indigenous homelands when federal census targets cover only settled or frontier enclaves.
     * @alias ViscountCountyCensusFrontier.E_calibrateZoneWithCountyFrontier
     *
     * @param {Object} arg0_context
     * @param {Object} arg1_zone
     * @param {Uint8Array} arg2_county_mask
     * @param {Float32Array} arg3_base_rural
     * @param {Float32Array} arg4_urban_valid
     * @param {Float32Array} arg5_rural_valid
     * @param {Uint8Array} arg6_touched
     * @param {Int32Array} arg7_active_zone_of_v
     * @param {number} arg8_z_id
     * @param {number} arg9_target_pop
     * @param {Object} arg10_ccf_cfg
     *
     * @returns {Object}
     */
    static E_calibrateZoneWithCountyFrontier (
      arg0_context,
      arg1_zone,
      arg2_county_mask,
      arg3_base_rural,
      arg4_urban_valid,
      arg5_rural_valid,
      arg6_touched,
      arg7_active_zone_of_v,
      arg8_z_id,
      arg9_target_pop,
      arg10_ccf_cfg
    ) {
      //Convert from parameters
      let context = arg0_context;
      let zone = arg1_zone;
      let county_mask = arg2_county_mask;
      let base_rural = arg3_base_rural;
      let urban_valid = arg4_urban_valid;
      let rural_valid = arg5_rural_valid;
      let touched = arg6_touched;
      let active_zone_of_v = arg7_active_zone_of_v;
      let z_id = arg8_z_id;
      let target_pop = arg9_target_pop;
      let ccf_cfg = (arg10_ccf_cfg) ? arg10_ccf_cfg : {};

      //Guard clauses
      if (!county_mask || target_pop <= 0) return { handled: false };

      //Declare local instance variables.
      let compact_px = 0;
      let giant_px = 0;
      let p2v = context.pixel_to_valid;
      let share_max = Number(ccf_cfg.frontier_county_share_max) || 0.85;
      let total_px = 0;
      let valid_cells = [];
      let zone_rur_sum = 0;
      let zone_urb_sum = 0;

      //Function body
      for (let a = 0; a < zone.pixels.length; a++) {
        let v_idx = p2v[zone.pixels[a]];

        if (v_idx < 0) continue;
        total_px++;
        valid_cells.push(v_idx);
        if (base_rural[v_idx] > 0) zone_rur_sum += base_rural[v_idx];
        if (urban_valid[v_idx] > 0) zone_urb_sum += urban_valid[v_idx];
        if (county_mask[v_idx] === 1) compact_px++;
        else if (county_mask[v_idx] === 2) giant_px++;
      }

      let compact_share = (total_px > 0) ? compact_px/total_px : 0;
      let any_county_px = compact_px + giant_px;
      let is_sparse_uncountied = (any_county_px < 10 && target_pop < 0.85*zone_rur_sum && target_pop < 0.55*total_px*70);

      if (compact_share >= share_max)
        return { handled: false };
      if (any_county_px === 0 && !is_sparse_uncountied)
        return { handled: false };

      let giant_share = (total_px > 0) ? giant_px/total_px : 0;
      if (compact_px === 0 && !is_sparse_uncountied && giant_share < 0.65)
        return { handled: false };

      //Unorganised white-only early frontier territories (<10 county pixels & sparse target < Indigenous floor): preserve Regime 2 base cleanly
      if (is_sparse_uncountied) {
        for (let i = 0; i < valid_cells.length; i++) {
          let v_idx = valid_cells[i];

          active_zone_of_v[v_idx] = z_id;
          if (base_rural[v_idx] > 0) {
            rural_valid[v_idx] = Math.max(1e-8, base_rural[v_idx]);
            touched[v_idx] = 1;
          }
        }

        //Return statement
        return {
          handled: true,
          rural_target_pop: zone_rur_sum,
          settled_scale: 1.0,
          target_pop: zone_rur_sum + zone_urb_sum
        };
      }

      let core_set = new Set();
      let is_giant_only = (compact_share < 0.03);

      for (let i = 0; i < valid_cells.length; i++) {
        let v_idx = valid_cells[i];

        if (county_mask[v_idx] === 1 || (is_giant_only && county_mask[v_idx] === 2))
          core_set.add(v_idx);
      }

      let core_rur_sum = 0;
      let core_urb_sum = 0;
      let noncore_rur_sum = 0;
      let noncore_urb_sum = 0;

      for (let i = 0; i < valid_cells.length; i++) {
        let v_idx = valid_cells[i];

        if (core_set.has(v_idx)) {
          if (base_rural[v_idx] > 0) core_rur_sum += base_rural[v_idx];
          if (urban_valid[v_idx] > 0) core_urb_sum += urban_valid[v_idx];
        } else {
          if (base_rural[v_idx] > 0) noncore_rur_sum += base_rural[v_idx];
          if (urban_valid[v_idx] > 0) noncore_urb_sum += urban_valid[v_idx];
        }
      }

      if (core_rur_sum <= 0)
        return { handled: false };

      let core_rur_target = 0;
      let settled_scale = 0;

      if (core_urb_sum < 0.90*target_pop) {
        core_rur_target = target_pop - core_urb_sum;
        settled_scale = 1.0;
      } else {
        core_rur_target = 0.10*target_pop;
        settled_scale = 0.90*target_pop/core_urb_sum;
      }

      let scalar = core_rur_target/core_rur_sum;
      let w_conc_sum = 0;

      if (is_giant_only && core_rur_target > core_rur_sum) {
        for (let i = 0; i < valid_cells.length; i++) {
          let v_idx = valid_cells[i];

          if (core_set.has(v_idx) && base_rural[v_idx] > 0)
            w_conc_sum += Math.pow(base_rural[v_idx], 1.15);
        }
      }

      for (let i = 0; i < valid_cells.length; i++) {
        let v_idx = valid_cells[i];

        active_zone_of_v[v_idx] = z_id;
        if (core_set.has(v_idx)) {
          if (base_rural[v_idx] > 0) {
            if (is_giant_only) {
              let add_s = (w_conc_sum > 0 && core_rur_target > core_rur_sum) ?
                (core_rur_target - core_rur_sum)*(Math.pow(base_rural[v_idx], 1.15)/w_conc_sum) : 0;

              rural_valid[v_idx] = Math.max(1e-8, base_rural[v_idx] + add_s);
            } else {
              rural_valid[v_idx] = Math.max(1e-8, base_rural[v_idx]*scalar);
            }
            touched[v_idx] = 1;
          }
        } else {
          if (base_rural[v_idx] > 0) {
            rural_valid[v_idx] = Math.max(1e-8, base_rural[v_idx]);
            touched[v_idx] = 1;
          }
        }
      }

      let final_core_rur = is_giant_only ? Math.max(core_rur_sum, core_rur_target) : core_rur_target;

      //Return statement
      return {
        handled: true,
        rural_target_pop: final_core_rur + noncore_rur_sum,
        settled_scale: settled_scale,
        target_pop: Math.max(target_pop, final_core_rur + core_urb_sum*settled_scale) + noncore_rur_sum + noncore_urb_sum*settled_scale
      };
    }
  };
}

if (typeof module !== "undefined" && module.exports)
  module.exports = { ViscountCountyCensusFrontier: global.ViscountCountyCensusFrontier };
