//Initialise functions
{
  if (!global.population_Stadester_rasters) global.population_Stadester_rasters = {};
  if (!global.population_Stadester_config && typeof require !== "undefined")
    try { require(path.join(__dirname, "config", "stadester_config.js")); } catch (e) {}
  if (!global.ViscountIslandChronology && typeof require !== "undefined") {
    try {
      let vic_p = path.resolve(__dirname, "../../3.data_transform/population_Substrata.viscount/ViscountIslandChronology.js");
      if (fs.existsSync(vic_p)) require(vic_p);
    } catch (e) {}
  }

  /**
   * Demotes any 8-connected urban component whose cumulative mass falls strictly below `min_urban_pop`
   * (e.g. `< 5,000` after 3-tier downscaling or GHSL capping) from `u_f32` into `r_f32`,
   * preserving `total = r_f32 + u_f32` bit-for-bit across all pixels.
   * @alias population_Stadester_rasters.demoteSubThresholdUrbanComponents
   *
   * @param {Float32Array} arg0_u_f32
   * @param {Float32Array} arg1_r_f32
   * @param {number} [arg2_min_urban_pop=5000]
   * @param {Object} [arg3_options]
   *
   * @returns {{ demoted_components: number, demoted_pixels: number, demoted_population: number }}
   */
  population_Stadester_rasters.demoteSubThresholdUrbanComponents = function (arg0_u_f32, arg1_r_f32, arg2_min_urban_pop, arg3_options) {
    //Convert from parameters
    let u_f32 = arg0_u_f32;
    let r_f32 = arg1_r_f32;
    let cfg = global.population_Stadester_config;
    let default_min = (cfg && cfg.min_urban_raster_population !== undefined) ? Number(cfg.min_urban_raster_population) : 5000;
    let min_urban_pop = (arg2_min_urban_pop !== undefined && arg2_min_urban_pop !== null) ? Number(arg2_min_urban_pop) : default_min;
    let options = (arg3_options) ? arg3_options : {};

    //Initialise options
    if (options.height === undefined) options.height = 2160;
    if (options.width === undefined) options.width = 4320;

    //Declare local instance variables
    let comp = [];
    let demoted_components = 0;
    let demoted_pixels = 0;
    let demoted_population = 0;
    let height = options.height;
    let pos_indices = [];
    let threshold = Math.max(0.01, min_urban_pop - 0.01);
    let total_px = widthHeight(options.width, height);
    let touched = [];
    let vis = null;
    let width = options.width;

    //Guard clauses
    if (!u_f32 || !r_f32 || u_f32.length !== total_px || r_f32.length !== total_px) {
      return { demoted_components: 0, demoted_pixels: 0, demoted_population: 0 };
    }

    function widthHeight (arg0_w, arg1_h) {
      return arg0_w*arg1_h;
    }

    //Function body
    if (!global._stadester_sub5k_vis || global._stadester_sub5k_vis.length !== total_px)
      global._stadester_sub5k_vis = new Uint8Array(total_px);
    vis = global._stadester_sub5k_vis;

    for (let i = 0; i < total_px; i++) {
      if (u_f32[i] > 0) pos_indices.push(i);
    }

    for (let i = 0; i < pos_indices.length; i++) {
      let start_idx = pos_indices[i];

      if (vis[start_idx] !== 0 || u_f32[start_idx] <= 0) continue;
      let comp_sum = 0;
      let head = 0;

      comp.length = 0;
      vis[start_idx] = 1;
      comp.push(start_idx);
      touched.push(start_idx);

      while (head < comp.length) {
        let cur = comp[head++];
        let cr = Math.floor(cur/width);
        let cc = cur % width;

        comp_sum += u_f32[cur];
        for (let y = -1; y <= 1; y++) {
          let nr = cr + y;

          if (nr < 0 || nr >= height) continue;
          let row_off = nr*width;

          for (let z = -1; z <= 1; z++) {
            if (y === 0 && z === 0) continue;
            let nc = (cc + z + width) % width;
            let n_idx = row_off + nc;

            if (vis[n_idx] === 0 && u_f32[n_idx] > 0) {
              vis[n_idx] = 1;
              comp.push(n_idx);
              touched.push(n_idx);
            }
          }
        }
      }

      if (comp_sum < threshold) {
        demoted_components++;
        demoted_population += comp_sum;
        for (let x = 0; x < comp.length; x++) {
          let p_idx = comp[x];

          r_f32[p_idx] += u_f32[p_idx];
          u_f32[p_idx] = 0;
          demoted_pixels++;
        }
      }
    }

    for (let i = 0; i < touched.length; i++)
      vis[touched[i]] = 0;

    //Return statement
    return {
      demoted_components: demoted_components,
      demoted_pixels: demoted_pixels,
      demoted_population: demoted_population
    };
  };


  /**
   * Decodes active pixels from big-endian float32 `urban_rgba` and demotes any 8-connected urban component
   * below `min_urban_pop` directly into `rural_rgba` in-place (zero allocation for unchanged cells).
   * @alias population_Stadester_rasters.demoteSubThresholdUrbanRGBA
   *
   * @param {Buffer|Uint8Array} arg0_urban_rgba
   * @param {Buffer|Uint8Array} arg1_rural_rgba
   * @param {number} [arg2_min_urban_pop=5000]
   * @param {Object} [arg3_options]
   *
   * @returns {{ demoted_components: number, demoted_pixels: number, demoted_population: number }}
   */
  population_Stadester_rasters.demoteSubThresholdUrbanRGBA = function (arg0_urban_rgba, arg1_rural_rgba, arg2_min_urban_pop, arg3_options) {
    //Convert from parameters
    let urban_rgba = arg0_urban_rgba;
    let rural_rgba = arg1_rural_rgba;
    let cfg = global.population_Stadester_config;
    let default_min = (cfg && cfg.min_urban_raster_population !== undefined) ? Number(cfg.min_urban_raster_population) : 5000;
    let min_urban_pop = (arg2_min_urban_pop !== undefined && arg2_min_urban_pop !== null) ? Number(arg2_min_urban_pop) : default_min;
    let options = (arg3_options) ? arg3_options : {};

    //Initialise options
    if (options.height === undefined) options.height = 2160;
    if (options.width === undefined) options.width = 4320;

    //Declare local instance variables
    let height = options.height;
    let pos_indices = [];
    let r_dv = null;
    let r_f32 = null;
    let stats = null;
    let total_px = options.width*height;
    let u_dv = null;
    let u_f32 = null;
    let width = options.width;

    //Guard clauses
    if (!urban_rgba || !rural_rgba || urban_rgba.byteLength < total_px*4 || rural_rgba.byteLength < total_px*4) {
      return { demoted_components: 0, demoted_pixels: 0, demoted_population: 0 };
    }

    //Function body
    if (!global._stadester_sub5k_u_scratch || global._stadester_sub5k_u_scratch.length !== total_px)
      global._stadester_sub5k_u_scratch = new Float32Array(total_px);
    if (!global._stadester_sub5k_r_scratch || global._stadester_sub5k_r_scratch.length !== total_px)
      global._stadester_sub5k_r_scratch = new Float32Array(total_px);
    u_f32 = global._stadester_sub5k_u_scratch;
    r_f32 = global._stadester_sub5k_r_scratch;
    u_dv = new DataView(urban_rgba.buffer, urban_rgba.byteOffset, urban_rgba.byteLength);
    r_dv = new DataView(rural_rgba.buffer, rural_rgba.byteOffset, rural_rgba.byteLength);

    for (let i = 0; i < total_px; i++) {
      let p4 = i*4;

      if ((urban_rgba[p4] | urban_rgba[p4 + 1] | urban_rgba[p4 + 2] | urban_rgba[p4 + 3]) === 0) continue;
      let uv = u_dv.getFloat32(p4, false);

      if (uv > 0 && Number.isFinite(uv)) {
        u_f32[i] = uv;
        pos_indices.push(i);
        if ((rural_rgba[p4] | rural_rgba[p4 + 1] | rural_rgba[p4 + 2] | rural_rgba[p4 + 3]) !== 0) {
          let rv = r_dv.getFloat32(p4, false);
          if (rv > 0 && Number.isFinite(rv)) r_f32[i] = rv;
        }
      }
    }

    stats = population_Stadester_rasters.demoteSubThresholdUrbanComponents(u_f32, r_f32, min_urban_pop, {
      height: height,
      width: width
    });

    for (let i = 0; i < pos_indices.length; i++) {
      let idx = pos_indices[i];

      if (u_f32[idx] === 0) {
        let p4 = idx*4;
        let r_new = r_f32[idx];

        urban_rgba[p4] = 0;
        urban_rgba[p4 + 1] = 0;
        urban_rgba[p4 + 2] = 0;
        urban_rgba[p4 + 3] = 0;
        if (r_new >= 1e-6 && Number.isFinite(r_new)) {
          r_dv.setFloat32(p4, r_new, false);
        } else {
          rural_rgba[p4] = 0;
          rural_rgba[p4 + 1] = 0;
          rural_rgba[p4 + 2] = 0;
          rural_rgba[p4 + 3] = 0;
        }
      }
      u_f32[idx] = 0;
      r_f32[idx] = 0;
    }

    //Return statement
    return stats;
  };


  /**
   * Reconciles Stadestér `< 5,000` (anchored in rural + total) and `>= 5,000` settlements inside Viscount
   * antiquity domains (`year <= 0 AD`) per areal mask using three-tier conservation, then demotes any
   * `< 5,000` connected urban components globally so urban rasters strictly hold `>= 5,000` cities.
   * @alias population_Stadester_rasters.reconcileAntiquityViscountSettlements
   *
   * @param {Object} arg0_params
   *
   * @returns {Object} Statistics and updated buffers/arrays
   */
  population_Stadester_rasters.reconcileAntiquityViscountSettlements = function (arg0_params) {
    //Convert from parameters
    let params = (arg0_params) ? arg0_params : {};

    //Initialise options
    let cfg = global.population_Stadester_config;
    let default_min = (cfg && cfg.min_urban_raster_population !== undefined) ? Number(cfg.min_urban_raster_population) : 5000;
    let height = (params.height !== undefined) ? Number(params.height) : 2160;
    let min_urban_pop = (params.min_urban_population !== undefined) ? Number(params.min_urban_population) : default_min;
    let options = (params.options) ? params.options : {};
    let width = (params.width !== undefined) ? Number(params.width) : 4320;
    let year = parseInt(params.year, 10);

    //Declare local instance variables
    let base_urban_arr = params.base_urban_arr || null;
    let base_urban_rgba = params.base_urban_rgba || null;
    let compact_mask = null;
    let changed_set = new Set();
    let fb_sc = null;
    let g_bg = 0;
    let g_sub = 0;
    let g_subu = 0;
    let g_u5 = 0;
    let hollinger_land_area = params.hollinger_land_area || null;
    let is_rgba_mode = Boolean(params.popc_rgba && params.rurc_rgba && params.urbc_rgba && params.popd_rgba);
    let is_visc = null;
    let land_area = params.land_area || null;
    let m_bg = null;
    let m_sub = null;
    let m_subu = null;
    let m_u5 = null;
    let mask_ids = null;
    let num_masks = 1;
    let owner_grid = params.owner_grid || null;
    let pop_dv = null;
    let pop_f32 = null;
    let popd_dv = null;
    let popd_f32 = null;
    let rur_dv = null;
    let rur_f32 = null;
    let sc_bg_arr = null;
    let sc_sub_arr = null;
    let sc_u5_arr = null;
    let sub_urban_f32 = null;
    let subu_visc = null;
    let total_px = width*height;
    let u5_visc = null;
    let urb_dv = null;
    let urb_f32 = null;
    let viscount_pixels = params.viscount_pixels || [];

    //Guard clauses
    if (!Number.isFinite(year) || year > 0 || viscount_pixels.length === 0) return null;
    if (!is_rgba_mode && (!params.popc_arr || !params.rurc_arr || !params.urbc_arr || !params.popd_arr)) return null;

    //Function body
    if (is_rgba_mode) {
      pop_f32 = new Float32Array(total_px);
      rur_f32 = new Float32Array(total_px);
      urb_f32 = new Float32Array(total_px);
      popd_f32 = new Float32Array(total_px);
      pop_dv = new DataView(params.popc_rgba.buffer, params.popc_rgba.byteOffset, params.popc_rgba.byteLength);
      rur_dv = new DataView(params.rurc_rgba.buffer, params.rurc_rgba.byteOffset, params.rurc_rgba.byteLength);
      urb_dv = new DataView(params.urbc_rgba.buffer, params.urbc_rgba.byteOffset, params.urbc_rgba.byteLength);
      popd_dv = new DataView(params.popd_rgba.buffer, params.popd_rgba.byteOffset, params.popd_rgba.byteLength);

      for (let i = 0; i < total_px; i++) {
        let p4 = i*4;

        if ((params.popc_rgba[p4] | params.popc_rgba[p4 + 1] | params.popc_rgba[p4 + 2] | params.popc_rgba[p4 + 3]) !== 0) {
          let pv = pop_dv.getFloat32(p4, false);
          if (pv > 0 && Number.isFinite(pv)) pop_f32[i] = pv;
        }
        if ((params.rurc_rgba[p4] | params.rurc_rgba[p4 + 1] | params.rurc_rgba[p4 + 2] | params.rurc_rgba[p4 + 3]) !== 0) {
          let rv = rur_dv.getFloat32(p4, false);
          if (rv > 0 && Number.isFinite(rv)) rur_f32[i] = rv;
        }
        if ((params.urbc_rgba[p4] | params.urbc_rgba[p4 + 1] | params.urbc_rgba[p4 + 2] | params.urbc_rgba[p4 + 3]) !== 0) {
          let uv = urb_dv.getFloat32(p4, false);
          if (uv > 0 && Number.isFinite(uv)) urb_f32[i] = uv;
        }
      }
    } else {
      pop_f32 = params.popc_arr;
      rur_f32 = params.rurc_arr;
      urb_f32 = params.urbc_arr;
      popd_f32 = params.popd_arr;
    }

    is_visc = new Uint8Array(total_px);
    for (let k = 0; k < viscount_pixels.length; k++)
      is_visc[viscount_pixels[k]] = 1;

    sub_urban_f32 = population_Stadester_rasters.getSubUrbanSettlementsData(year, {
      min_urban_raster_population: min_urban_pop
    });
    let direct_u5_f32 = (!base_urban_rgba && !base_urban_arr && typeof population_Stadester_rasters.getUrbanSettlementsData === "function") ?
      population_Stadester_rasters.getUrbanSettlementsData(year, {
        min_urban_raster_population: min_urban_pop
      }) : null;
    u5_visc = new Float32Array(total_px);
    subu_visc = new Float32Array(total_px);

    let base_dv = (base_urban_rgba) ?
      new DataView(base_urban_rgba.buffer, base_urban_rgba.byteOffset, base_urban_rgba.byteLength) : null;

    //Populate Viscount settlement layers and track pre-reconciled urban indices
    let pre_urban_indices = [];
    for (let i = 0; i < total_px; i++) {
      if (urb_f32[i] > 0) pre_urban_indices.push(i);
    }

    for (let k = 0; k < viscount_pixels.length; k++) {
      let idx = viscount_pixels[k];
      let su = sub_urban_f32[idx];
      let u5 = 0;

      if (base_urban_rgba && base_dv) {
        let p4 = idx*4;
        if ((base_urban_rgba[p4] | base_urban_rgba[p4 + 1] | base_urban_rgba[p4 + 2] | base_urban_rgba[p4 + 3]) !== 0) {
          let bv = base_dv.getFloat32(p4, false);
          if (bv >= 0.01 && Number.isFinite(bv)) u5 = bv;
        }
      } else if (base_urban_arr) {
        let bv = base_urban_arr[idx];
        if (bv >= 0.01 && Number.isFinite(bv)) u5 = bv;
      } else {
        if (urb_f32[idx] >= 0.01) u5 = urb_f32[idx];
        if (direct_u5_f32 && direct_u5_f32[idx] >= 0.01 && direct_u5_f32[idx] > u5) u5 = direct_u5_f32[idx];
      }

      if (su > 0) subu_visc[idx] = su;
      if (u5 > 0) u5_visc[idx] = u5;
    }

    //Snap settlements on zero-substrata coastal/water cells within [-2..2] onto nearest positive Viscount pixel
    for (let k = 0; k < viscount_pixels.length; k++) {
      let idx = viscount_pixels[k];

      if (pop_f32[idx] > 0 || (subu_visc[idx] <= 0 && u5_visc[idx] <= 0)) continue;
      let eff_la_idx = (hollinger_land_area && hollinger_land_area[idx] > 0) ?
        hollinger_land_area[idx] : (land_area ? land_area[idx] : 0);
      if (eff_la_idx > 0) continue;
      let r = Math.floor(idx/width);
      let c = idx % width;
      let best_d2 = 99;
      let best_j = -1;

      for (let dy = -2; dy <= 2; dy++) {
        let nr = r + dy;

        if (nr < 0 || nr >= height) continue;
        for (let dx = -2; dx <= 2; dx++) {
          if (dy === 0 && dx === 0) continue;
          let nc = (c + dx + width) % width;
          let j = nr*width + nc;

          if (is_visc[j] === 1 && pop_f32[j] > 0) {
            let d2 = dy*dy + dx*dx;

            if (d2 < best_d2) {
              best_d2 = d2;
              best_j = j;
            }
          }
        }
      }
      if (best_j >= 0) {
        subu_visc[best_j] += subu_visc[idx];
        u5_visc[best_j] += u5_visc[idx];
        subu_visc[idx] = 0;
        u5_visc[idx] = 0;
      }
    }

    let island_arrival = global.ViscountIslandChronology ?
      global.ViscountIslandChronology.getPixelArrivalYearGrid(width, height) : null;

    //Capture coastal stray-water settlements just outside owner_grid adjacency if neighbour is Viscount
    for (let i = 0; i < total_px; i++) {
      if (is_visc[i] === 1 || (owner_grid && owner_grid[i] > 0) || (land_area && land_area[i] > 0) || (hollinger_land_area && hollinger_land_area[i] > 0)) continue;
      if (island_arrival && island_arrival[i] > -30000 && year <= island_arrival[i] - 100) continue;
      let su = sub_urban_f32[i];
      let u5 = 0;

      if (base_urban_rgba && base_dv) {
        let p4 = i*4;
        if ((base_urban_rgba[p4] | base_urban_rgba[p4 + 1] | base_urban_rgba[p4 + 2] | base_urban_rgba[p4 + 3]) !== 0) {
          let bv = base_dv.getFloat32(p4, false);
          if (bv >= 0.01 && Number.isFinite(bv)) u5 = bv;
        }
      } else if (base_urban_arr && base_urban_arr[i] >= 0.01) {
        u5 = base_urban_arr[i];
      } else if (direct_u5_f32 && direct_u5_f32[i] >= 0.01) {
        u5 = direct_u5_f32[i];
      }
      if (su <= 0 && u5 <= 0) continue;

      let r = Math.floor(i/width);
      let c = i % width;
      let best_d2 = 99;
      let best_j = -1;

      for (let dy = -2; dy <= 2; dy++) {
        let nr = r + dy;

        if (nr < 0 || nr >= height) continue;
        for (let dx = -2; dx <= 2; dx++) {
          if (dy === 0 && dx === 0) continue;
          let nc = (c + dx + width) % width;
          let j = nr*width + nc;

          if (is_visc[j] === 1 && pop_f32[j] > 0) {
            let d2 = dy*dy + dx*dx;

            if (d2 < best_d2) {
              best_d2 = d2;
              best_j = j;
            }
          }
        }
      }
      if (best_j >= 0) {
        subu_visc[best_j] += su;
        u5_visc[best_j] += u5;
        rur_f32[i] = Math.max(0, rur_f32[i] - su);
        urb_f32[i] = Math.max(0, urb_f32[i] - u5);
        changed_set.add(i);
      } else if (rur_f32[i] < su || urb_f32[i] < u5) {
        if (rur_f32[i] < su) rur_f32[i] = su;
        if (urb_f32[i] < u5) urb_f32[i] = u5;
        changed_set.add(i);
      }
    }

    let layered_masks = (typeof population_Stadester_rasters.getLayeredArealMasks === "function") ?
      population_Stadester_rasters.getLayeredArealMasks(year, options) : null;
    let bracketed_masks = (typeof population_Stadester_rasters.getBracketingLayeredArealMasks === "function") ?
      population_Stadester_rasters.getBracketingLayeredArealMasks(year, options) : null;
    compact_mask = population_Stadester_rasters.getCompactArealMaskMapping(year, options);
    mask_ids = (compact_mask && compact_mask.id_grid) ? compact_mask.id_grid : null;
    num_masks = (compact_mask && compact_mask.num_masks) ? compact_mask.num_masks : 1;
    let parent_id = (compact_mask && compact_mask.parent_id) ? compact_mask.parent_id : null;

    if (island_arrival) {
      for (let k = 0; k < viscount_pixels.length; k++) {
        let idx = viscount_pixels[k];
        let ay = island_arrival[idx];

        if (ay > -30000 && year < ay) {
          pop_f32[idx] = 0;
          subu_visc[idx] = 0;
          u5_visc[idx] = 0;
        }
      }
    }

    if (year >= 1950 && year < 1975) {
      for (let k = 0; k < viscount_pixels.length; k++) {
        let idx = viscount_pixels[k];
        if (subu_visc[idx] > 0 && pop_f32[idx] <= 0) subu_visc[idx] = 0;
      }
    }

    //Never stamp sub-5k or urban settlements onto an uninhabited Viscount areal mask whose substrata total is 0
    if (mask_ids && num_masks > 0) {
      let mask_sub_pre = new Float64Array(num_masks);
      for (let k = 0; k < viscount_pixels.length; k++) {
        let idx = viscount_pixels[k];
        let mid = mask_ids[idx];
        if (mid >= 0 && mid < num_masks && pop_f32[idx] > 0)
          mask_sub_pre[mid] += pop_f32[idx];
      }
      for (let k = 0; k < viscount_pixels.length; k++) {
        let idx = viscount_pixels[k];
        let mid = mask_ids[idx];
        if (mid >= 0 && mid < num_masks && mask_sub_pre[mid] <= 0) {
          subu_visc[idx] = 0;
          u5_visc[idx] = 0;
        }
      }
    }

    let sub_target_f32 = Float32Array.from(pop_f32);
    let had_support = population_Stadester_rasters.applyAdditiveDivideToMasks({
      bracketed_layers: bracketed_masks,
      indices: viscount_pixels,
      mask_ids: mask_ids,
      mask_layers: layered_masks,
      num_masks: num_masks,
      parent_ids: parent_id,
      r_f32: rur_f32,
      sub_f32: sub_target_f32,
      subu_f32: subu_visc,
      t_f32: pop_f32,
      u5_f32: u5_visc,
      u_f32: urb_f32,
      year: year
    });

    //Plain linear urban-rural transition blend (1950..1974 -> 1975) conserving exact pre-blend total T_i
    if (year > 1950 && year < 1975) {
      let w_ghsl = (year - 1950.0)/25.0;
      let omw = 1.0 - w_ghsl;

      for (let k = 0; k < viscount_pixels.length; k++) {
        let idx = viscount_pixels[k];
        let sv = sub_target_f32[idx];
        let uv_raw = u5_visc[idx];
        let u_ghsl = (sv > 0 && uv_raw >= 0.01) ? Math.min(sv, uv_raw) : 0;
        let r_ghsl = Math.max(0, sv - u_ghsl);

        if (sv >= 0.03 && r_ghsl < 0.015) {
          r_ghsl = Math.min(sv, Math.max(0.015, 0.05*sv));
          u_ghsl = Math.max(0, sv - r_ghsl);
          if (u_ghsl < 0.01) {
            r_ghsl = sv;
            u_ghsl = 0;
          }
        }
        rur_f32[idx] = omw*rur_f32[idx] + w_ghsl*r_ghsl;
        urb_f32[idx] = omw*urb_f32[idx] + w_ghsl*u_ghsl;
        if (urb_f32[idx] > 0 && urb_f32[idx] < 0.01) {
          rur_f32[idx] += urb_f32[idx];
          urb_f32[idx] = 0;
        }
        if (had_support && had_support[k] === 1 && rur_f32[idx] < 0.015) {
          let t_blend = rur_f32[idx] + urb_f32[idx];
          if (t_blend >= 0.025) {
            rur_f32[idx] = 0.015;
            urb_f32[idx] = t_blend - 0.015;
          } else {
            rur_f32[idx] = Math.max(0.015, t_blend);
            urb_f32[idx] = 0;
          }
        }
      }
    }

    let demote_stats = population_Stadester_rasters.demoteSubThresholdUrbanComponents(urb_f32, rur_f32, min_urban_pop, {
      height: height,
      width: width
    });

    //Heal isolated single-pixel exact-zero interior rural pinholes and rescale touched coarse masks to conserve mass
    let raw_land = global._cached_stadester_raw_land_mask || null;
    let pinhole_updates = [];

    for (let r = 1; r < height - 1; r++) {
      let ro = r*width;
      for (let c = 1; c < width - 1; c++) {
        let idx = ro + c;
        if (rur_f32[idx] !== 0 || urb_f32[idx] !== 0) continue;
        if (raw_land) {
          if (raw_land[idx] === 0) continue;
        } else if (land_area && land_area[idx] <= 0 && (!hollinger_land_area || hollinger_land_area[idx] <= 0)) {
          continue;
        }

        let n0 = rur_f32[idx - width - 1], n1 = rur_f32[idx - width], n2 = rur_f32[idx - width + 1];
        let n3 = rur_f32[idx - 1], n4 = rur_f32[idx + 1];
        let n5 = rur_f32[idx + width - 1], n6 = rur_f32[idx + width], n7 = rur_f32[idx + width + 1];

        if (n0 > 5.0 && n1 > 5.0 && n2 > 5.0 && n3 > 5.0 && n4 > 5.0 && n5 > 5.0 && n6 > 5.0 && n7 > 5.0)
          pinhole_updates.push([idx, 0.85*(n0 + n1 + n2 + n3 + n4 + n5 + n6 + n7)/8.0]);
      }
    }
    if (pinhole_updates.length > 0) {
      let touched_mids = new Set();
      let pre_m = new Map();
      let post_m = new Map();

      if (mask_ids) {
        for (let k = 0; k < pinhole_updates.length; k++) {
          let m_p = mask_ids[pinhole_updates[k][0]];
          if (m_p >= 0) touched_mids.add(m_p);
        }
        if (touched_mids.size > 0) {
          for (let k = 0; k < viscount_pixels.length; k++) {
            let idx = viscount_pixels[k];
            let m_p = mask_ids[idx];
            if (touched_mids.has(m_p))
              pre_m.set(m_p, (pre_m.get(m_p) || 0) + rur_f32[idx] + urb_f32[idx]);
          }
        }
      }
      for (let k = 0; k < pinhole_updates.length; k++) {
        let p_idx = pinhole_updates[k][0];
        let p_val = pinhole_updates[k][1];
        rur_f32[p_idx] = p_val;
        changed_set.add(p_idx);
      }
      if (mask_ids && touched_mids.size > 0) {
        for (let k = 0; k < viscount_pixels.length; k++) {
          let idx = viscount_pixels[k];
          let m_p = mask_ids[idx];
          if (touched_mids.has(m_p))
            post_m.set(m_p, (post_m.get(m_p) || 0) + rur_f32[idx] + urb_f32[idx]);
        }
        for (let k = 0; k < viscount_pixels.length; k++) {
          let idx = viscount_pixels[k];
          let m_p = mask_ids[idx];
          if (!touched_mids.has(m_p)) continue;
          let t_m = pre_m.get(m_p) || 0;
          let c_m = post_m.get(m_p) || 0;
          if (t_m > 0 && c_m > 0 && t_m !== c_m) {
            let sc = t_m/c_m;
            rur_f32[idx] *= sc;
            urb_f32[idx] *= sc;
          }
        }
      }
    }
    if (island_arrival || (year <= 0 && hollinger_land_area)) {
      for (let k = 0; k < viscount_pixels.length; k++) {
        let idx = viscount_pixels[k];

        if (year <= 0 && hollinger_land_area && !(hollinger_land_area[idx] > 0)) {
          rur_f32[idx] = 0;
          urb_f32[idx] = 0;
          pop_f32[idx] = 0;
          if (had_support) had_support[k] = 0;
          changed_set.add(idx);
          continue;
        }
        if (island_arrival) {
          let ay = island_arrival[idx];
          if (ay > -30000) {
            let ramp_w = global.ViscountIslandChronology.getArrivalRampWeight(idx, year, width, height);
            if (ramp_w <= 0) {
              rur_f32[idx] = 0;
              urb_f32[idx] = 0;
              pop_f32[idx] = 0;
              if (had_support) had_support[k] = 0;
              changed_set.add(idx);
            }
          }
        }
      }
    }

    for (let k = 0; k < viscount_pixels.length; k++) {
      let idx = viscount_pixels[k];
      pop_f32[idx] = rur_f32[idx] + urb_f32[idx];
      changed_set.add(idx);
    }
    for (let k = 0; k < pre_urban_indices.length; k++)
      changed_set.add(pre_urban_indices[k]);

    population_Stadester_rasters.assertZeroReconciliationNAPixels(
      rur_f32, urb_f32, pop_f32, had_support, year, viscount_pixels
    );

    let nominal_row_area = new Float32Array(height);
    let dy_km = (Math.PI/180)*(180/height)*6371.0088;
    for (let r = 0; r < height; r++) {
      let lat_rad = (90 - (r + 0.5)*(180/height))*(Math.PI/180);
      nominal_row_area[r] = Math.max(1.0, dy_km*dy_km*Math.cos(lat_rad));
    }

    changed_set.forEach(function (arg0_idx) {
      let eff_la = (hollinger_land_area && hollinger_land_area[arg0_idx] > 0) ?
        hollinger_land_area[arg0_idx] : (land_area ? land_area[arg0_idx] : 0);
      let t_val = rur_f32[arg0_idx] + urb_f32[arg0_idx];
      let t_out = (t_val >= 1e-6) ? t_val : 0;
      let dens_la = (eff_la > 0) ? eff_la : nominal_row_area[Math.floor(arg0_idx/width)];

      pop_f32[arg0_idx] = t_out;
      popd_f32[arg0_idx] = (dens_la > 0 && t_out > 0) ? t_out/dens_la : 0;

      if (is_rgba_mode) {
        let p4 = arg0_idx*4;
        let encodePixel = function (arg0_buf, arg1_dv, arg2_val, arg3_thresh) {
          if (arg2_val >= arg3_thresh && Number.isFinite(arg2_val)) {
            arg1_dv.setFloat32(p4, arg2_val, false);
          } else {
            arg0_buf[p4] = 0;
            arg0_buf[p4 + 1] = 0;
            arg0_buf[p4 + 2] = 0;
            arg0_buf[p4 + 3] = 0;
          }
        };

        encodePixel(params.popc_rgba, pop_dv, pop_f32[arg0_idx], 1e-6);
        encodePixel(params.rurc_rgba, rur_dv, rur_f32[arg0_idx], 1e-6);
        encodePixel(params.urbc_rgba, urb_dv, urb_f32[arg0_idx], 0.01);
        encodePixel(params.popd_rgba, popd_dv, popd_f32[arg0_idx], 1e-9);
      }
    });

    //Return statement
    return {
      demote_stats: demote_stats,
      popc_rgba: params.popc_rgba || null,
      popd_rgba: params.popd_rgba || null,
      rurc_rgba: params.rurc_rgba || null,
      urbc_rgba: params.urbc_rgba || null
    };
  };
}
