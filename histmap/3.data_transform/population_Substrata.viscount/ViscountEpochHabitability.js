//Initialise functions
{
  //Import modules
  let fs = global.fs || require("fs");
  let path = global.path || require("path");
  let viscount_dir = (typeof __dirname !== "undefined" && fs.existsSync(path.join(__dirname, "ViscountEpochHabitabilityIO.js"))) ?
    __dirname :
    path.resolve(process.cwd(), "histmap/3.data_transform/population_Substrata.viscount");
  let ViscountEpochHabitabilityIO = global.ViscountEpochHabitabilityIO ||
    require(path.join(viscount_dir, "ViscountEpochHabitabilityIO.js")).ViscountEpochHabitabilityIO;
  /**
   * Unified, zero-blur, ISO3-free, epoch-dynamic biophysical, 30-arcsec sub-pixel micro-habitat,
   * and scattered-occupancy probit habitability engine (V2) for all 16 Operation Viscount kriging domains.
   *
   * Eliminates V1 coastline marine-halo ribbons, hard Köppen step walls, and coarse Natural Earth
   * river worms by:
   * 1. Deconvolving the uniform `+0,35` coastal marine halo from `k_eff` using `big_sea` ocean distance.
   * 2. Replacing binary biome thresholds with a continuous biophysical occupancy probability
   *    `p_occ(x, t)` coupled with a 30-arcsec valley/slope/HydroRIVERS/groundwater micro-habitat
   *    field + deterministic multi-scale Gaussian nucleation excursion (`Phi^{-1}(p_occ) + Z_total > 0`).
   * 3. Guaranteeing 100% direct pixel recall of documented archaeological sites & era-gated towns.
   *
   * @class ViscountEpochHabitability
   */
  global.ViscountEpochHabitability = class {
    /**
     * Step A: Builds or retrieves cached per-domain static habitability layers (5-arcmin `_static_5m`
     * sub-pixel topography/HydroRIVERS/WTD groundwater, deterministic global nucleation field `Z_nuc`,
     * documented archaeological site distances, and era-indexed Stadestér settlements).
     * @alias ViscountEpochHabitability.A_getOrBuildStaticContext
     *
     * @param {Object} arg0_mask_data
     * @param {Object} arg1_bio_covs
     * @param {Object} [arg2_config]
     *
     * @returns {Object}
     */
    static A_getOrBuildStaticContext (arg0_mask_data, arg1_bio_covs, arg2_config) {
      //Convert from parameters
      let bio_covs = arg1_bio_covs || {};
      let config = arg2_config || {};
      let mask_data = arg0_mask_data;

      //Guard clauses
      if (!mask_data || !mask_data.valid_indices) return null;
      if (bio_covs._viscount_epoch_hab_static) return bio_covs._viscount_epoch_hab_static;

      //Declare local instance variables
      let cov_paths = (config.kriging_config && config.kriging_config.covariate_paths) ?
        config.kriging_config.covariate_paths : {};
      let elev_v = bio_covs.elev_valid || null;
      let gh = mask_data.grid_height || 2160;
      let gw = mask_data.grid_width || 4320;
      let n_valid = mask_data.valid_cell_count;
      let p2v = mask_data.pixel_to_valid_idx;
      let root_dir = mask_data.project_root || path.resolve(__dirname, "../../..");
      let slope_v = bio_covs.slope_valid || null;
      let v_idx = mask_data.valid_indices;

      //Function body
      //1. Extract 30-arcsec derived sub-pixel biophysical layers (`_static_5m`) strictly on valid_indices
      let s5 = ViscountEpochHabitabilityIO.getOrLoadStatic5mBiophysical(root_dir);
      let lak_nb = new Uint8Array(n_valid);
      let riv_prom = new Float32Array(n_valid);
      let slope_p25 = new Float32Array(n_valid);
      let wtd_m = new Float32Array(n_valid).fill(500.0);
      let wtd_valid = new Uint8Array(n_valid);
      let z_p10_pos = new Float32Array(n_valid);
      let z_relief = new Float32Array(n_valid);

      for (let i = 0; i < n_valid; i++) {
        let g = v_idx[i];

        if (s5) {
          lak_nb[i] = s5.lak_nb ? s5.lak_nb[g] : 0;
          riv_prom[i] = s5.riv_prom ? s5.riv_prom[g] : 0.0;
          slope_p25[i] = s5.slope_p25 ? s5.slope_p25[g] : (slope_v ? slope_v[i] : 0.0);
          wtd_m[i] = s5.wtd_m ? s5.wtd_m[g] : 500.0;
          wtd_valid[i] = s5.wtd_valid ? s5.wtd_valid[g] : 0;
          z_p10_pos[i] = s5.z_p10 ? Math.max(0.0, s5.z_p10[g]) : (elev_v ? Math.max(0.0, elev_v[i]) : 0.0);
          z_relief[i] = s5.z_relief ? s5.z_relief[g] : 0.0;
        } else {
          slope_p25[i] = slope_v ? slope_v[i] : 0.0;
          z_p10_pos[i] = elev_v ? Math.max(0.0, elev_v[i]) : 0.0;
        }
      }

      //2. Load strictly archaeological site pixels (all 4 JSON schemas)
      let arch_seed_set = new Set();
      let arch_seeds = [];
      let doc_sites_json = cov_paths.documented_site_pixels_json ?
        path.resolve(root_dir, cov_paths.documented_site_pixels_json) :
        path.join(mask_data.domain_dir || "", "config/documented_site_pixels.json");

      if (doc_sites_json && fs.existsSync(doc_sites_json)) {
        try {
          let parsed = JSON.parse(fs.readFileSync(doc_sites_json, "utf8"));
          let pair_list = (Array.isArray(parsed.preindustrial_pixels) && parsed.preindustrial_pixels.length > 0) ?
            parsed.preindustrial_pixels :
            (Array.isArray(parsed.pixels) ? parsed.pixels : null);

          if (pair_list) {
            for (let i = 0; i < pair_list.length; i++) {
              let sc = Math.floor(Number(pair_list[i][0]));
              let sr = Math.floor(Number(pair_list[i][1]));

              if (sc >= 0 && sc < gw && sr >= 0 && sr < gh) {
                let vi = p2v[sr*gw + sc];

                if (vi >= 0 && !arch_seed_set.has(vi)) {
                  arch_seed_set.add(vi);
                  arch_seeds.push(vi);
                }
              }
            }
          } else {
            let flat = Array.isArray(parsed.pixel_indices) ? parsed.pixel_indices :
              (Array.isArray(parsed.documented_pixels) ? parsed.documented_pixels : []);

            for (let i = 0; i < flat.length; i++) {
              let gidx = Number(flat[i]);

              if (gidx >= 0 && gidx < gw*gh) {
                let vi = p2v[gidx];

                if (vi >= 0 && !arch_seed_set.has(vi)) {
                  arch_seed_set.add(vi);
                  arch_seeds.push(vi);
                }
              }
            }
          }
        } catch (e) {
          console.error(`[ViscountEpochHabitability] Failed parsing ${doc_sites_json}:`, e.message);
        }
      }
      let d_arch = ViscountEpochHabitabilityIO.computeBoundedEuclideanDistValid(mask_data, arch_seeds, 2);

      //3. Load era-indexed documented Stadestér settlements (resolve min_year or earliest positive series entry)
      let doc_sett_json = cov_paths.documented_settlements_json ?
        path.resolve(root_dir, cov_paths.documented_settlements_json) :
        (doc_sites_json ? path.join(path.dirname(doc_sites_json), "documented_settlements.json") :
          path.join(mask_data.domain_dir || "", "config/documented_settlements.json"));
      let sett_min_yr = new Int32Array(n_valid).fill(99999);
      let sett_valid_entries = [];

      if (doc_sett_json && fs.existsSync(doc_sett_json)) {
        try {
          let raw_s = JSON.parse(fs.readFileSync(doc_sett_json, "utf8"));
          let s_list = Array.isArray(raw_s.settlements) ? raw_s.settlements : [];

          for (let i = 0; i < s_list.length; i++) {
            let s = s_list[i];

            if (!s || !Number.isFinite(Number(s.lat)) || !Number.isFinite(Number(s.lon))) continue;
            let sc = Math.max(0, Math.min(gw - 1, Math.floor((Number(s.lon) + 180.0)*gw/360.0)));
            let sr = Math.max(0, Math.min(gh - 1, Math.floor((90.0 - Number(s.lat))*gh/180.0)));
            let vi = p2v[sr*gw + sc];

            if (vi < 0) continue;
            let my = 1800;

            if (s.min_year !== undefined && s.min_year !== null && Number.isFinite(Number(s.min_year))) {
              my = Math.round(Number(s.min_year));
            } else if (Array.isArray(s.series) && s.series.length > 0) {
              let best_y = 99999;

              for (let x = 0; x < s.series.length; x++) {
                let pt = s.series[x];

                if (Array.isArray(pt) && Number.isFinite(Number(pt[0])) && Number(pt[1]) > 0 && Number(pt[0]) < best_y)
                  best_y = Math.round(Number(pt[0]));
              }
              if (best_y < 99999) my = best_y;
            }
            if (my < sett_min_yr[vi]) sett_min_yr[vi] = my;
          }
          for (let i = 0; i < n_valid; i++) {
            if (sett_min_yr[i] < 99999) sett_valid_entries.push([i, sett_min_yr[i]]);
          }
        } catch (e) {
          console.error(`[ViscountEpochHabitability] Failed parsing ${doc_sett_json}:`, e.message);
        }
      }

      //4. Precompute bounding box, |lat|, static 13x13 terrain backgrounds, and deterministic Z_nuc
      let abs_lat = new Float32Array(n_valid);
      let max_c = 0;
      let max_r = 0;
      let min_c = gw - 1;
      let min_r = gh - 1;

      for (let i = 0; i < n_valid; i++) {
        let g = v_idx[i];
        let r = Math.floor(g/gw);
        let c = g % gw;

        if (r < min_r) min_r = r;
        if (r > max_r) max_r = r;
        if (c < min_c) min_c = c;
        if (c > max_c) max_c = c;
        abs_lat[i] = Math.abs(90.0 - (r + 0.5)*180.0/gh);
      }

      let bbox = { max_c: max_c, max_r: max_r, min_c: min_c, min_r: min_r };
      let bg_topo = ViscountEpochHabitabilityIO.computeLandBoxMeansPair(
        mask_data,
        bbox,
        z_p10_pos,
        slope_p25,
        mask_data.cell_land_area,
        6
      );
      let z_nuc = ViscountEpochHabitabilityIO.computeDeterministicNucleationZ(mask_data);

      let ctx = {
        abs_lat: abs_lat,
        arch_count: arch_seeds.length,
        bbox: bbox,
        d_arch: d_arch,
        d_ocean_cache: new Map(),
        d_sett_cache: new Map(),
        elev_v: elev_v,
        lak_nb: lak_nb,
        riv_prom: riv_prom,
        root_dir: root_dir,
        s_bg_static: bg_topo.mean_b,
        sett_valid_entries: sett_valid_entries,
        slope_p25: slope_p25,
        wtd_m: wtd_m,
        wtd_valid: wtd_valid,
        z_bg_static: bg_topo.mean_a,
        z_nuc: z_nuc,
        z_p10_pos: z_p10_pos,
        z_relief: z_relief
      };

      bio_covs._viscount_epoch_hab_static = ctx;

      //Return statement
      return ctx;
    }


    /**
     * Step B: Loads and caches epoch Hollinger Köppen-Geiger climate (`1..30`), deconvolves the uniform
     * `+0,35` coastal marine halo from `k_eff` into `k_terr` and restrained `k_eff_krig`, computes `13x13`
     * local backgrounds (`k_bg`, `w_bg`), and loads epoch Hollinger cropland/irrigation/grazing fractions.
     * @alias ViscountEpochHabitability.B_loadEpochClimateAndLandUse
     *
     * @param {Object} arg0_mask_data
     * @param {Object} arg1_static_ctx
     * @param {Float32Array} arg2_la_yr
     * @param {number} arg3_year
     * @param {Map|null} [arg4_cache]
     *
     * @returns {Object}
     */
    static B_loadEpochClimateAndLandUse (arg0_mask_data, arg1_static_ctx, arg2_la_yr, arg3_year, arg4_cache) {
      //Convert from parameters
      let cache = arg4_cache || null;
      let la_yr = arg2_la_yr || arg0_mask_data.cell_land_area;
      let mask_data = arg0_mask_data;
      let s_ctx = arg1_static_ctx;
      let year = Number(arg3_year) || 0;

      //Declare local instance variables
      let cc_dir = path.join(s_ctx.root_dir, "histmap/3.data_transform/population_Substrata.viscount/config/carrying_capacity");
      let clim_dir = path.join(s_ctx.root_dir, "histmap/1.data_raw/landuse_Hollinger/climate/3.rasters");
      let lu_dir = path.join(s_ctx.root_dir, "histmap/1.data_raw/landuse_Hollinger/landuse/3.rasters");
      let n_valid = mask_data.valid_cell_count;
      let sea_bucket = (year >= -4000) ? "modern" : String(Math.round(year/500)*500);
      let v_idx = mask_data.valid_indices;

      //Function body
      //1. Ocean distance & carrying capacity (k_eff, coastal-halo-deconvolved k_terr, restrained k_eff_krig, 13x13 means)
      let ocean_dist = ViscountEpochHabitabilityIO.getOrComputeOceanDistKmValid(mask_data, s_ctx, la_yr, year);
      let k_br = ViscountEpochHabitabilityIO.resolveBracketingYearFiles(cc_dir, "k_eff_", ".png", year);
      let w_br = ViscountEpochHabitabilityIO.resolveBracketingYearFiles(cc_dir, "w_eff_", ".png", year);
      let kw_w = (k_br && k_br.w > 0 && k_br.fp0 !== k_br.fp1) ? Math.round(k_br.w*10000) : 0;
      let kw_key = `ehab_kw2_${k_br ? `${k_br.y0}_${k_br.y1}_${kw_w}` : "none"}_${sea_bucket}`;
      let kw_obj = (cache && cache.has(kw_key)) ? cache.get(kw_key) : null;

      if (!kw_obj) {
        let loadRawCC = function (arg0_tag, arg1_fp) {
          if (!arg1_fp) return null;
          let rkey = `ehab_raw_${arg0_tag}_${path.basename(arg1_fp)}`;
          if (cache && cache.has(rkey)) return cache.get(rkey);
          let arr = ViscountEpochHabitabilityIO.readFloat32Valid(arg1_fp, v_idx);
          if (cache && arr) cache.set(rkey, arr);
          return arr;
        };
        let blendCC = function (arg0_tag, arg1_br) {
          if (!arg1_br) return null;
          let a0 = loadRawCC(arg0_tag, arg1_br.fp0);

          if (!a0 || arg1_br.w <= 0 || arg1_br.fp0 === arg1_br.fp1) return a0;
          let a1 = loadRawCC(arg0_tag, arg1_br.fp1);

          if (!a1) return a0;
          let out = new Float32Array(n_valid);
          let omw = 1.0 - arg1_br.w;
          let w_lin = arg1_br.w;

          for (let i = 0; i < n_valid; i++) out[i] = omw*a0[i] + w_lin*a1[i];
          return out;
        };
        let k_arr = blendCC("k", k_br);
        let w_arr = blendCC("w", w_br);
        let k_bg = null;
        let k_eff_krig = null;
        let k_terr = null;
        let w_bg = null;

        if (k_arr && w_arr) {
          let d_okm = ocean_dist.d_ocean_km;

          k_terr = new Float32Array(n_valid);
          k_eff_krig = new Float32Array(n_valid);
          for (let i = 0; i < n_valid; i++) {
            let kv = k_arr[i];

            if (d_okm[i] <= 65.0 && kv > 0.0) {
              let f_arc = Math.max(0.0, Math.min(1.0, 1.0 - Math.max(0.0, s_ctx.abs_lat[i] - 68.0)/14.0));
              let k_halo = 0.35*Math.exp(-Math.max(0.0, d_okm[i] - 9.0)/15.0)*f_arc;
              let kt = Math.max(0.0, kv - k_halo);
              let halo_rem = Math.max(0.0, kv - kt);

              k_terr[i] = kt;
              k_eff_krig[i] = (d_okm[i] <= 50.0) ?
                Math.min(kv, kt + 0.18*halo_rem) : kv;
            } else {
              k_terr[i] = kv;
              k_eff_krig[i] = kv;
            }
          }

          let bg = ViscountEpochHabitabilityIO.computeLandBoxMeansPair(mask_data, s_ctx.bbox, k_terr, w_arr, la_yr, 6);

          k_bg = bg.mean_a;
          w_bg = bg.mean_b;
        }
        kw_obj = { k_bg: k_bg, k_eff: k_arr, k_eff_krig: k_eff_krig, k_terr: k_terr, w_bg: w_bg, w_eff: w_arr };
        if (cache) cache.set(kw_key, kw_obj);
      }

      //2. Hollinger Köppen-Geiger climate class (1..30)
      let kg_file = ViscountEpochHabitabilityIO.resolveClosestYearFile(clim_dir, "koeppen_geiger_", ".png", year);
      let kg_key = `ehab_kg_${kg_file ? path.basename(kg_file) : "none"}`;
      let kg_arr = (cache && cache.has(kg_key)) ? cache.get(kg_key) : null;

      if (!kg_arr && kg_file) {
        kg_arr = ViscountEpochHabitabilityIO.readUint32ByteValid(kg_file, v_idx);
        if (cache) cache.set(kg_key, kg_arr);
      }

      //3. Hollinger cropland, irrigation & grazing for epoch
      let crp_file = ViscountEpochHabitabilityIO.resolveClosestYearFile(path.join(lu_dir, "cropland"), "cropland", ".png", year);
      let grz_file = ViscountEpochHabitabilityIO.resolveClosestYearFile(path.join(lu_dir, "grazing"), "grazing", ".png", year);
      let irr_file = ViscountEpochHabitabilityIO.resolveClosestYearFile(path.join(lu_dir, "tot_irri"), "tot_irri", ".png", year);
      let lu_key = `ehab_lu_${crp_file ? path.basename(crp_file) : year}`;
      let lu_obj = (cache && cache.has(lu_key)) ? cache.get(lu_key) : null;

      if (!lu_obj) {
        let crp = crp_file ? ViscountEpochHabitabilityIO.readFloat32Valid(crp_file, v_idx) : null;
        let grz = grz_file ? ViscountEpochHabitabilityIO.readFloat32Valid(grz_file, v_idx) : null;
        let irr = irr_file ? ViscountEpochHabitabilityIO.readFloat32Valid(irr_file, v_idx) : null;
        let crop_f = new Float32Array(n_valid);
        let grz_f = new Float32Array(n_valid);

        for (let i = 0; i < n_valid; i++) {
          let sla = Math.max(1.0, la_yr[i]);

          crop_f[i] = ((crp ? crp[i] : 0) + 1.5*(irr ? irr[i] : 0))/sla;
          grz_f[i] = (grz ? grz[i] : 0)/sla;
        }
        lu_obj = { crop_f: crop_f, grz_f: grz_f };
        if (cache) cache.set(lu_key, lu_obj);
      }

      //Return statement
      return {
        crop_f: lu_obj.crop_f,
        d_ocean_px: ocean_dist.d_ocean_px,
        grz_f: lu_obj.grz_f,
        k_bg: kw_obj.k_bg,
        k_eff: kw_obj.k_eff,
        k_eff_krig: kw_obj.k_eff_krig,
        k_terr: kw_obj.k_terr,
        kg: kg_arr,
        w_bg: kw_obj.w_bg,
        w_eff: kw_obj.w_eff
      };
    }


    /**
     * Step C: Evaluates epoch-dynamic scattered probit + sub-pixel biophysical + hydrological +
     * evidence habitability (`is_hab_yr`) for all valid domain cells at `arg4_year`.
     * @alias ViscountEpochHabitability.C_evaluateEpochHabitabilityMask
     *
     * @param {Object} arg0_mask_data
     * @param {Object} arg1_bio_covs
     * @param {Float32Array|null} arg2_d_raw
     * @param {Float32Array} arg3_la_yr
     * @param {number} arg4_year
     * @param {Object} [arg5_config]
     * @param {Map|null} [arg6_cache]
     *
     * @returns {Object} `{ is_hab_yr: Uint8Array, island_arr: Float32Array|null, k_eff_yr: Float32Array|null, w_eff_yr: Float32Array|null, kg_yr: Uint8Array|null }`
     */
    static C_evaluateEpochHabitabilityMask (
      arg0_mask_data,
      arg1_bio_covs,
      arg2_d_raw,
      arg3_la_yr,
      arg4_year,
      arg5_config,
      arg6_cache
    ) {
      //Convert from parameters
      let bio_covs = arg1_bio_covs || {};
      let cache = arg6_cache || null;
      let config = arg5_config || {};
      let d_raw = arg2_d_raw || null;
      let la_yr = arg3_la_yr || arg0_mask_data.cell_land_area;
      let mask_data = arg0_mask_data;
      let year = Number(arg4_year) || 0;

      //Guard clauses
      if (!mask_data || !mask_data.valid_indices)
        return { is_hab_yr: new Uint8Array(0), island_arr: null, k_eff_yr: null, kg_yr: null, w_eff_yr: null };

      //Declare local instance variables
      let is_micro_island = (mask_data.valid_cell_count < 2000);
      let n_valid = mask_data.valid_cell_count;
      let perm_ice = bio_covs.perm_ice || null;
      let s_ctx = this.A_getOrBuildStaticContext(mask_data, bio_covs, config);
      let island_arr = ViscountEpochHabitabilityIO.loadIslandArrivalYearValid(mask_data, s_ctx.root_dir, cache);

      //Function body
      let clim = this.B_loadEpochClimateAndLandUse(mask_data, s_ctx, la_yr, year, cache);

      //Post-1975 GHSL era: keep all positive land area eligible so modern GHSL priority is untouched
      if (year >= 1975) {
        let ghsl_hab = new Uint8Array(n_valid);

        for (let i = 0; i < n_valid; i++) {
          if (la_yr[i] > 0 && (!perm_ice || perm_ice[i] > 0.05)) ghsl_hab[i] = 1;
        }
        return {
          is_hab_yr: ghsl_hab,
          island_arr: island_arr,
          k_eff_yr: clim.k_eff,
          kg_yr: clim.kg,
          w_eff_yr: clim.w_eff
        };
      }

      //Micro-island domains (e.g. Hawai'i & Polynesia): keep island arrival + summit exclusion clean
      if (is_micro_island) {
        let micro_hab = new Uint8Array(n_valid);

        for (let i = 0; i < n_valid; i++) {
          if (!(la_yr[i] > 0) || (perm_ice && perm_ice[i] <= 0.05)) continue;
          if (island_arr && island_arr[i] > -90000 && year < island_arr[i]) continue;
          if (s_ctx.elev_v && s_ctx.abs_lat[i] < 25.0 && s_ctx.elev_v[i] > 3800.0) continue;
          micro_hab[i] = 1;
        }
        return {
          is_hab_yr: micro_hab,
          island_arr: island_arr,
          k_eff_yr: clim.k_eff_krig || clim.k_eff,
          kg_yr: clim.kg,
          w_eff_yr: clim.w_eff
        };
      }

      let use_mod_frontier = Boolean(year >= 1800 && d_raw);
      let memo_key = `ehab_res31_${year}_${use_mod_frontier ? 1 : 0}`;

      if (cache && cache.has(memo_key)) {
        let cached_res = cache.get(memo_key);

        if (year >= 1880 && use_mod_frontier && cached_res && cached_res.is_hab_yr) {
          let cached_hab = cached_res.is_hab_yr;

          for (let i = 0; i < n_valid; i++) {
            if (cached_hab[i] === 0 && d_raw[i] >= 2.0 && la_yr[i] > 0 && (!perm_ice || perm_ice[i] > 0.05) &&
              (!island_arr || island_arr[i] <= -90000 || year >= island_arr[i]))
              cached_hab[i] = 1;
          }
        }
        return cached_res;
      }

      let crop_f = clim.crop_f;
      let d_arch = s_ctx.d_arch;
      let d_ocean_px = clim.d_ocean_px;
      let d_sett = ViscountEpochHabitabilityIO.getOrComputeEraSettlementDist(mask_data, s_ctx, year);
      let grz_f = clim.grz_f;
      let is_hab_yr = new Uint8Array(n_valid);
      let k_bg = clim.k_bg;
      let k_eff_krig = clim.k_eff_krig || clim.k_eff;
      let k_terr = clim.k_terr;
      let kg = clim.kg;
      let lak_nb = s_ctx.lak_nb;
      let p_occ = new Float32Array(n_valid);
      let riv_prom = s_ctx.riv_prom;
      let s_bg = s_ctx.s_bg_static;
      let slope_p25 = s_ctx.slope_p25;
      let w_bg = clim.w_bg;
      let w_eff = clim.w_eff;
      let wtd_m = s_ctx.wtd_m;
      let wtd_valid = s_ctx.wtd_valid;
      let z_bg = s_ctx.z_bg_static;
      let z_nuc = s_ctx.z_nuc;
      let z_p10 = s_ctx.z_p10_pos;
      let z_phys = new Float32Array(n_valid);
      let z_rel = s_ctx.z_relief;

      let k0 = (year <= -4000) ? 0.142 : ((year <= -1000) ? 0.132 : ((year >= 1750) ? 0.114 : 0.128));
      let k0_pow = Math.pow(k0, 1.55);

      for (let i = 0; i < n_valid; i++) {
        if (!(la_yr[i] > 0) || (perm_ice && perm_ice[i] <= 0.05)) continue;
        if (island_arr && island_arr[i] > -90000 && year < island_arr[i]) continue;
        if (year >= 1880 && use_mod_frontier && d_raw[i] >= 2.0) {
          is_hab_yr[i] = 1;
          p_occ[i] = 0.999;
          continue;
        }
        let e_m = z_p10[i];

        if (e_m >= 4900.0 || (s_ctx.elev_v && s_ctx.elev_v[i] >= 5000.0)) continue;
        let alat = s_ctx.abs_lat[i];
        let kg_i = kg ? kg[i] : 14;

        if (kg_i === 0 && alat >= 66.0) kg_i = 29;
        if (kg_i === 30) continue;

        let cf = crop_f[i];
        let gf = grz_f[i];
        let kt = k_terr ? k_terr[i] : 0.25;
        let ke_raw = k_eff_krig ? k_eff_krig[i] : kt;
        let slp = slope_p25[i];
        let rp = riv_prom[i];
        let w_i = w_eff ? w_eff[i] : 0.5;
        let wv = (wtd_valid[i] === 1);
        let wm = wtd_m[i];
        let zr = z_rel[i];

        //Exact verified site/settlement or strong industrial frontier guarantee on non-ice, <4,900 m land
        if (d_arch[i] <= 0.5 || d_sett[i] <= 0.5 || (use_mod_frontier && d_raw[i] >= 0.35 && (kt > 0.0 || ke_raw > 0.0))) {
          is_hab_yr[i] = 1;
          p_occ[i] = 0.999;
          continue;
        }

        //1. Smooth Hill carrying-capacity curve on coastal-halo-deconvolved terrestrial k_terr
        let p_k = (kt > 0.0) ? (Math.pow(kt, 1.55)/(Math.pow(kt, 1.55) + k0_pow)) : 0.0;

        //2. Latitude-aware valley-floor alpine attenuation
        let z_ceil = 4850.0;

        if (alat <= 32.0) z_ceil = 4850.0;
        else if (alat <= 42.0) z_ceil = 4850.0 - (alat - 32.0)*150.0;
        else if (alat <= 55.0) z_ceil = 3350.0 - (alat - 42.0)*145.0;
        else z_ceil = Math.max(400.0, 1465.0 - (alat - 55.0)*62.0);

        let elev_rel = Math.max(0.0, Math.min(1.0, (e_m - 0.66*z_ceil)/Math.max(150.0, 0.34*z_ceil)));
        let f_elev = 1.0 - 0.88*Math.pow(elev_rel, 1.6);

        //3. Sub-pixel steepness attenuation (stronger in marginal terrain, gentle in terraced fertile valleys)
        let marg_w = Math.max(0.0, Math.min(1.0, (0.40 - kt)/0.30));
        let f_slope = 1.0 - marg_w*0.55*Math.max(0.0, Math.min(1.0, (slp - 1.2)/4.5));

        //4. Smooth hyper-arid & subtropical desert moisture taper (protect irrigated/riverine/grazed drylands)
        let f_arid = 1.0;

        if (cf >= 0.004 || rp >= 0.18 || gf >= 0.10) {
          f_arid = 1.0;
        } else if (kg_i === 4 || kg_i === 5) {
          if (w_i < 0.40) f_arid = Math.pow(Math.max(0.0, w_i/0.40), 2.55);
        } else if (w_i < 0.18) {
          f_arid = Math.pow(Math.max(0.0, w_i/0.18), 1.20);
        }

        //5. Smooth thermal subarctic/tundra attenuation + boreal/Amazonian bog + equatorial remote-interfluve + polar taper
        let f_clim = 1.0;

        if (kg_i === 20 || kg_i === 24 || kg_i === 28) f_clim = 0.44;
        else if (kg_i === 19 || kg_i === 23 || kg_i === 27) f_clim = 0.66;
        else if (kg_i === 29) f_clim = (alat >= 54.0) ? 0.28 : 0.78;

        let is_boreal_bog = (alat >= 52.0 && kt < 0.20 && w_i > 0.76 && wv && wm < 10.0 && zr < 18.0 && rp < 0.20);
        let is_trop_bog = (kg_i === 1 && kt < 0.48 && w_i > 0.78 && wv && wm < 11.0 && zr < 18.0 && rp < 0.16 && cf < 0.002);
        let f_bog = (is_boreal_bog || is_trop_bog) ? 0.70 : 1.0;
        let f_af = (kg_i === 1 && rp < 0.18 && cf < 0.003 && kt < 0.52) ? 0.68 : 1.0;
        let f_polar = (alat > 60.0 && kt < 0.20) ? Math.max(0.05, Math.min(1.0, 1.0 - (alat - 60.0)/18.0)) : 1.0;

        let po = p_k*f_elev*f_slope*f_arid*f_clim*f_bog*f_af*f_polar;

        //6. Additive micro-habitat & agro-pastoral boosts (full-res HydroRIVERS, desert WTD oases, crops, sheltered estuaries)
        let riv_boost = (rp > 0.05) ?
          0.30*Math.min(1.0, rp)*Math.max(0.12, Math.min(1.0, kt/0.03)) : 0.0;
        let oasis_boost = (w_i < 0.25 && wv && wm < 10.0 && w_i > 0.02) ? 0.28*(1.0 - wm/10.0) : 0.0;
        let sett_boost = (d_sett[i] <= 2.2) ? 0.45*(1.0 - d_sett[i]/2.5) : 0.0;
        let crop_boost = (cf > 0.002) ? Math.min(0.96, cf*40.0) : 0.0;
        let grz_boost = (gf > 0.04 && kt > 0.012) ? Math.min(0.45, (gf - 0.03)*1.5) : 0.0;
        let harbour_boost = (d_ocean_px[i] <= 1.5 && e_m < 80.0 && slp < 2.2 && kt >= 0.18 && w_i >= 0.30 && alat < 58.0 && rp > 0.06) ?
          0.06 : 0.0;
        let add_tot = Math.min(0.95, riv_boost + oasis_boost + sett_boost + crop_boost + grz_boost + harbour_boost);

        po = Math.max(0.0, Math.min(0.999, po + (1.0 - po)*add_tot));
        if (kt <= 0.0 && cf < 0.004 && rp < 0.15 && oasis_boost <= 0.0 && sett_boost <= 0.0) po = 0.0;
        p_occ[i] = po;

        //7. Local biophysical micro-habitat score Z_phys (valley affinity strictly mountain-gated so coasts never spike)
        let kb = k_bg ? k_bg[i] : kt;
        let wb = w_bg ? w_bg[i] : w_i;
        let zb = z_bg[i];
        let sb = s_bg[i];
        let mtn_gate = Math.max(0.0, Math.min(1.0, (zb - 180.0)/220.0))*
          Math.max(0.0, Math.min(1.0, (zr - 25.0)/45.0));
        let dk = Math.max(-1.5, Math.min(1.5, (kt - kb)/Math.max(0.03, kb)));
        let dw = Math.max(-1.5, Math.min(1.5, (w_i - wb)/0.12));
        let dz = Math.max(-1.5, Math.min(1.5, (zb - e_m)/160.0));
        let ds = Math.max(-1.5, Math.min(1.5, (sb - slp)/1.3));
        let zp = 1.5*dk + 1.0*dw + 1.0*mtn_gate*dz + 0.7*mtn_gate*ds + 0.60*Math.min(1.4, rp*2.2);

        if (lak_nb[i] === 1) zp += 0.45;
        if (w_i < 0.25 && wv && wm < 12.0) zp += 0.70*(1.0 - wm/12.0);
        if (d_sett[i] <= 2.2) zp += 0.50;
        z_phys[i] = zp;
      }

      //Locally standardise Z_phys over 13x13 land windows so marginal occupancy scatters naturally into valleys & streams
      let zp_stats = ViscountEpochHabitabilityIO.computeLandBoxMeanAndStd(mask_data, s_ctx.bbox, z_phys, la_yr, 6);
      let blend_norm = Math.hypot(0.45, 0.55);

      for (let i = 0; i < n_valid; i++) {
        if (is_hab_yr[i] === 1) continue;
        let po = p_occ[i];

        if (po <= 0.002) continue;
        if (po >= 0.80) {
          is_hab_yr[i] = 1;
          continue;
        }
        let z_std = Math.max(0.32, zp_stats.std[i]);
        let z_phys_norm = Math.max(-2.5, Math.min(2.5, (z_phys[i] - zp_stats.mean[i])/z_std));
        let z_tot = (0.45*z_phys_norm + 0.55*z_nuc[i])/blend_norm;
        let thr = ViscountEpochHabitabilityIO.inverseNormalCdf(po);

        if ((thr + z_tot) > 0.0) is_hab_yr[i] = 1;
      }

      //1-pass order-independent isolated pinhole heal inside productive land (p_occ >= 0.50 & >= 7/8 inhabited neighbours)
      let gh = mask_data.grid_height;
      let gw = mask_data.grid_width;
      let hab_snap = Uint8Array.from(is_hab_yr);
      let p2v = mask_data.pixel_to_valid_idx;
      let v_idx = mask_data.valid_indices;

      for (let i = 0; i < n_valid; i++) {
        if (hab_snap[i] !== 0 || p_occ[i] < 0.50) continue;
        let g = v_idx[i];
        let r = Math.floor(g/gw);
        let c = g % gw;
        let nbr_hab = 0;

        for (let x = -1; x <= 1; x++) {
          let nr = r + x;

          if (nr < 0 || nr >= gh) continue;
          for (let y = -1; y <= 1; y++) {
            if (x === 0 && y === 0) continue;
            let nv = p2v[nr*gw + ((c + y + gw) % gw)];

            if (nv >= 0 && hab_snap[nv] === 1) nbr_hab++;
          }
        }
        if (nbr_hab >= 7) is_hab_yr[i] = 1;
      }

      let res = {
        is_hab_yr: is_hab_yr,
        island_arr: island_arr,
        k_eff_yr: k_eff_krig,
        kg_yr: clim.kg,
        w_eff_yr: clim.w_eff
      };

      if (cache) cache.set(memo_key, res);

      //Return statement
      return res;
    }
  };
}

if (typeof module !== "undefined" && module.exports)
  module.exports = { ViscountEpochHabitability: global.ViscountEpochHabitability };
