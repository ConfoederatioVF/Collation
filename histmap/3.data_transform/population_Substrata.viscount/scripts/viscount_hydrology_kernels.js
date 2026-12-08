//Import libraries

/**
 * Binary min-heap push for hydrology least-cost depression breaching.
 * @alias viscount_hydrology_kernels.bheapPush
 */
function bheapPush (arg0_hc, arg1_hi, arg2_hs, arg3_sz, arg4_cv, arg5_iv, arg6_sv) {
  let hc = arg0_hc, hi = arg1_hi, hs = arg2_hs;
  let i = arg3_sz;
  hc[i] = arg4_cv;
  hi[i] = arg5_iv;
  hs[i] = arg6_sv;
  while (i > 0) {
    let p = (i - 1) >> 1;
    if (hc[p] <= hc[i]) break;
    let tc = hc[p], ti = hi[p], ts = hs[p];
    hc[p] = hc[i]; hi[p] = hi[i]; hs[p] = hs[i];
    hc[i] = tc; hi[i] = ti; hs[i] = ts;
    i = p;
  }
  //Return statement
  return arg3_sz + 1;
}


/**
 * Binary min-heap pop returning `[cost, idx, steps, new_size]`.
 * @alias viscount_hydrology_kernels.bheapPop
 */
function bheapPop (arg0_hc, arg1_hi, arg2_hs, arg3_sz) {
  let hc = arg0_hc, hi = arg1_hi, hs = arg2_hs;
  let oc = hc[0], oi = hi[0], os_v = hs[0];
  let sz = arg3_sz - 1;
  if (sz > 0) {
    hc[0] = hc[sz]; hi[0] = hi[sz]; hs[0] = hs[sz];
    let i = 0;
    while (true) {
      let l = 2*i + 1;
      if (l >= sz) break;
      let r = l + 1;
      let s = (r < sz && hc[r] < hc[l]) ? r : l;
      if (hc[i] <= hc[s]) break;
      let tc = hc[i], ti = hi[i], ts = hs[i];
      hc[i] = hc[s]; hi[i] = hi[s]; hs[i] = hs[s];
      hc[s] = tc; hi[s] = ti; hs[s] = ts;
      i = s;
    }
  }
  return [oc, oi, os_v, sz];
}


/**
 * Bounded-radius Dijkstra least-cost depression breaching over `(h, w)` elevation grid.
 * @alias viscount_hydrology_kernels.breachDepressionsLeastCost
 *
 * @param {Float32Array|Float64Array} arg0_z_work
 * @param {Uint8Array} arg1_is_sink
 * @param {Uint8Array} arg2_riv_mask
 * @param {Float32Array|Float64Array} arg3_cos_lat - length `h`
 * @param {number} arg4_h
 * @param {number} arg5_w
 *
 * @returns {Float64Array}
 */
function breachDepressionsLeastCost (arg0_z_work, arg1_is_sink, arg2_riv_mask, arg3_cos_lat, arg4_h, arg5_w) {
  let h = arg4_h, w = arg5_w, n_tot = h*w;
  let z_out = Float64Array.from(arg0_z_work);
  let sink_flat = arg1_is_sink;
  let riv_flat = arg2_riv_mask;
  let cos_lat = arg3_cos_lat;

  let dr_arr = [-1, -1, -1, 0, 0, 1, 1, 1];
  let dc_arr = [-1, 0, 1, -1, 1, -1, 0, 1];

  let visited_stamp = new Int32Array(n_tot);
  let dist_arr = new Float64Array(n_tot);
  let parent_arr = new Int32Array(n_tot);
  let h_cap = 20000;
  let hc = new Float64Array(h_cap + 5);
  let hi = new Int32Array(h_cap + 5);
  let hs = new Int32Array(h_cap + 5);
  let path_buf = new Int32Array(128);

  let pit_idx = [];
  for (let r = 1; r < h - 1; r++) {
    let row_off = r*w;
    for (let c = 0; c < w; c++) {
      let u = row_off + c;
      if (sink_flat[u] !== 0) continue;
      let zu = z_out[u];
      let has_lower = false;
      for (let k = 0; k < 8; k++) {
        let nr = r + dr_arr[k];
        let nc = ((c + dc_arr[k]) % w + w) % w;
        let v = nr*w + nc;
        if ((sink_flat[v] === 1) || (sink_flat[v] === 2 && z_out[v] <= zu) || (z_out[v] < zu)) {
          has_lower = true; break;
        }
      }
      if (!has_lower) pit_idx.push(u);
    }
  }

  let stamp = 0;
  for (let pass = 0; pass < 2; pass++) {
    for (let pi = 0; pi < pit_idx.length; pi++) {
      let pit = pit_idx[pi];
      let pr = Math.trunc(pit/w);
      let pc = pit - pr*w;
      let z_pit = z_out[pit];

      let still_pit = true;
      for (let k = 0; k < 8; k++) {
        let nr = pr + dr_arr[k];
        if (nr < 0 || nr >= h) continue;
        let nc = ((pc + dc_arr[k]) % w + w) % w;
        let v = nr*w + nc;
        if ((sink_flat[v] === 1) || (sink_flat[v] === 2 && z_out[v] <= z_pit) || (z_out[v] < z_pit)) {
          still_pit = false; break;
        }
      }
      if (!still_pit) continue;

      let pop_lim = (riv_flat[pit] !== 0) ? 4000 : 2500;
      let step_lim = (riv_flat[pit] !== 0) ? 60 : 45;
      stamp++;
      visited_stamp[pit] = stamp;
      dist_arr[pit] = 0.0;
      parent_arr[pit] = -1;
      let hsize = bheapPush(hc, hi, hs, 0, 0.0, pit, 0);
      let popped = 0;
      let outlet = -1;

      while (hsize > 0 && popped < pop_lim) {
        let popped_item = bheapPop(hc, hi, hs, hsize);
        let c_curr = popped_item[0], u = popped_item[1], st_curr = popped_item[2];
        hsize = popped_item[3];
        if (c_curr > dist_arr[u] + 1e-12) continue;
        popped++;
        if (u !== pit && ((sink_flat[u] === 1) || (sink_flat[u] === 2 && z_out[u] <= z_pit) || (z_out[u] < z_pit))) {
          outlet = u; break;
        }
        if (st_curr >= step_lim) continue;
        let r = Math.trunc(u/w);
        let c = u - r*w;
        for (let k = 0; k < 8; k++) {
          let nr = r + dr_arr[k];
          if (nr < 0 || nr >= h) continue;
          let nc = ((c + dc_arr[k]) % w + w) % w;
          let v = nr*w + nc;
          let dy_km = 9.266*Math.abs(dr_arr[k]);
          let dx_km = 9.266*Number(cos_lat[nr])*Math.abs(dc_arr[k]);
          let d_km = Math.hypot(dx_km, dy_km);
          let dz_climb = Math.max(0.0, z_out[v] - z_pit);
          let rmult = (riv_flat[v] !== 0) ? 0.12 : 1.0;
          let ncost = c_curr + d_km*(0.15 + (dz_climb**1.5))*rmult;
          if (visited_stamp[v] !== stamp || ncost < dist_arr[v]) {
            visited_stamp[v] = stamp;
            dist_arr[v] = ncost;
            parent_arr[v] = u;
            if (hsize < h_cap) hsize = bheapPush(hc, hi, hs, hsize, ncost, v, st_curr + 1);
          }
        }
      }

      if (outlet >= 0) {
        let L = 0;
        let cur = outlet;
        while (cur >= 0 && L < 120) {
          path_buf[L++] = cur;
          if (cur === pit) break;
          cur = parent_arr[cur];
        }
        if (L >= 2 && path_buf[L - 1] === pit) {
          let z_end = (sink_flat[outlet] === 1) ? (z_pit - 0.5) : Math.min(z_pit - 0.01, z_out[outlet]);
          for (let step_i = 1; step_i < L - 1; step_i++) {
            let node = path_buf[L - 1 - step_i];
            let z_targ = z_pit - (step_i/(L - 1))*(z_pit - z_end);
            if (z_targ < z_out[node]) z_out[node] = z_targ;
          }
        }
      }
    }
  }

  //Return statement
  return z_out;
}


/**
 * Barnes et al. (2014) dual-gradient medial-axis flat resolution on `Float64Array` `(h, w)`.
 * @alias viscount_hydrology_kernels.resolveFlatsBarnes
 */
function resolveFlatsBarnes (arg0_z_in, arg1_is_sink, arg2_h, arg3_w) {
  let h = arg2_h, w = arg3_w, n_tot = h*w;
  let z_flat = arg0_z_in;
  let sink_flat = arg1_is_sink;
  let z_eff = Float64Array.from(z_flat);

  let dr_arr = [-1, -1, -1, 0, 0, 1, 1, 1];
  let dc_arr = [-1, 0, 1, -1, 1, -1, 0, 1];

  let flat_mask = new Uint8Array(n_tot);
  let q_low = new Int32Array(n_tot);
  let q_high = new Int32Array(n_tot);
  let d_low = new Int32Array(n_tot);
  let d_high = new Int32Array(n_tot);
  let ql_t = 0, qh_t = 0;

  for (let r = 1; r < h - 1; r++) {
    let row_off = r*w;
    for (let c = 0; c < w; c++) {
      let u = row_off + c;
      if (sink_flat[u] !== 0) continue;
      let zu = z_flat[u];
      let has_low = false, has_eq = false, has_high = false;
      for (let k = 0; k < 8; k++) {
        let nr = r + dr_arr[k];
        let nc = ((c + dc_arr[k]) % w + w) % w;
        let v = nr*w + nc;
        if ((sink_flat[v] !== 0 && z_flat[v] <= zu) || (z_flat[v] < zu - 1e-7)) has_low = true;
        else if (Math.abs(z_flat[v] - zu) <= 1e-7 && sink_flat[v] === 0) has_eq = true;
        else if (z_flat[v] > zu + 1e-7) has_high = true;
      }
      if (has_low && has_eq) q_low[ql_t++] = u;
      else if (!has_low && has_eq) {
        flat_mask[u] = 1;
        if (has_high) { d_high[u] = 1; q_high[qh_t++] = u; }
      }
    }
  }

  let vis1 = new Uint8Array(n_tot);
  for (let i = 0; i < ql_t; i++) vis1[q_low[i]] = 1;
  let head = 0;
  while (head < ql_t) {
    let u = q_low[head++];
    let r = Math.trunc(u/w), c = u - r*w;
    let zu = z_flat[u], du = d_low[u];
    for (let k = 0; k < 8; k++) {
      let nr = r + dr_arr[k];
      if (nr < 0 || nr >= h) continue;
      let nc = ((c + dc_arr[k]) % w + w) % w;
      let v = nr*w + nc;
      if (flat_mask[v] !== 0 && vis1[v] === 0 && Math.abs(z_flat[v] - zu) <= 1e-7) {
        vis1[v] = 1;
        d_low[v] = du + 1;
        q_low[ql_t++] = v;
      }
    }
  }

  head = 0;
  while (head < qh_t) {
    let u = q_high[head++];
    let r = Math.trunc(u/w), c = u - r*w;
    let zu = z_flat[u], du = d_high[u];
    for (let k = 0; k < 8; k++) {
      let nr = r + dr_arr[k];
      if (nr < 0 || nr >= h) continue;
      let nc = ((c + dc_arr[k]) % w + w) % w;
      let v = nr*w + nc;
      if (flat_mask[v] !== 0 && d_high[v] === 0 && Math.abs(z_flat[v] - zu) <= 1e-7) {
        d_high[v] = du + 1;
        q_high[qh_t++] = v;
      }
    }
  }

  for (let u = 0; u < n_tot; u++) {
    if (flat_mask[u] !== 0) {
      let inc = 2.0*d_low[u] + 5000.0 - d_high[u];
      z_eff[u] = z_flat[u] + 1e-7*Math.max(1.0, inc);
    }
  }

  //Return statement
  return z_eff;
}


/**
 * Single-pass adaptive-MFD routing of surface runoff & subsurface baseflow + exact HAND.
 * @alias viscount_hydrology_kernels.routeMfdAndHand
 */
function routeMfdAndHand (arg0_params) {
  let p = arg0_params;
  let h = p.h, w = p.w, n_tot = h*w;
  let order = p.order, ze = p.z_eff, zp = p.z_p10, zr = p.z_relief;
  let oc = p.ocean_mask, en = p.endo_mask, rp = p.riv_prom, rl = p.riv_len_km;
  let slp = p.slope_p25, ro = p.runoff_mm, df = p.deficit_mm, pa = p.p_ann_mm;
  let area_km2 = p.area_km2, cos_lat = p.cos_lat;

  let dr_arr = [-1, -1, -1, 0, 0, 1, 1, 1];
  let dc_arr = [-1, 0, 1, -1, 1, -1, 0, 1];

  let q_surf_in = new Float64Array(n_tot);
  let q_gw_in = new Float64Array(n_tot);
  let a_up = new Float64Array(n_tot);
  let z_up_acc = new Float64Array(n_tot);

  let q_surf_mm = new Float32Array(n_tot);
  let q_gw_mm = new Float32Array(n_tot);
  let q_km3_out = new Float32Array(n_tot);
  let steep_dn = new Int32Array(n_tot).fill(-1);
  let steep_dkm = new Float32Array(n_tot);

  let nbr_v = new Int32Array(8);
  let nbr_s = new Float64Array(8);
  let nbr_w = new Float64Array(8);

  for (let oi = 0; oi < n_tot; oi++) {
    let u = order[oi];
    if (oc[u] !== 0) continue;
    let r = Math.trunc(u/w), c = u - r*w;
    let a_u = Number(area_km2[r]);
    let a_tot = a_up[u] + a_u;
    let z_up_mean = (z_up_acc[u] + Number(zp[u])*a_u)/Math.max(1.0, a_tot);

    let def_u = Math.max(0.0, Number(df[u]));
    let ro_u = Math.max(0.0, Number(ro[u]));
    let z_rel_u = Math.max(0.0, Number(zr[u]));
    let slp_u = Number(slp[u]), prom_u = Number(rp[u]);

    let q_loc_surf = ro_u*a_u;
    let q_loc_gw = (0.22*ro_u + 0.06*Math.max(0.0, Number(pa[u]))*(z_rel_u/(z_rel_u + 35.0)))*a_u;
    let q_s_arr = q_surf_in[u], q_g_arr = q_gw_in[u];
    let q_s_tot = q_s_arr + q_loc_surf;
    q_km3_out[u] = q_s_tot*1e-6;

    let zu = ze[u], n_dn = 0, s_max = 0.0, best_dn = -1, best_dkm = 0.0;
    for (let k = 0; k < 8; k++) {
      let nr = r + dr_arr[k];
      if (nr < 0 || nr >= h) continue;
      let nc = ((c + dc_arr[k]) % w + w) % w;
      let v = nr*w + nc;
      let dz = zu - ze[v];
      if (dz > 0.0) {
        let dy_km = 9.266*Math.abs(dr_arr[k]);
        let dx_km = 9.266*Number(cos_lat[nr])*Math.abs(dc_arr[k]);
        let d_km = Math.hypot(dx_km, dy_km);
        let s_j = dz/d_km;
        nbr_v[n_dn] = v;
        nbr_s[n_dn] = s_j;
        n_dn++;
        if (s_j > s_max) { s_max = s_j; best_dn = v; best_dkm = d_km; }
      }
    }

    steep_dn[u] = best_dn;
    steep_dkm[u] = best_dkm;

    if (n_dn === 0 || en[u] !== 0) {
      let qs_eq = q_s_arr/Math.max(1.0, a_u);
      let qg_eq = q_g_arr/Math.max(1.0, a_u);
      if (qs_eq > 0.5) q_surf_mm[u] = Math.min(def_u + 350.0, 0.45*qs_eq);
      if (qg_eq > 0.2) q_gw_mm[u] = Math.min(def_u + 300.0, 0.65*qg_eq);
      continue;
    }

    let qs_eq = q_s_arr/Math.max(1.0, a_u);
    let q_s_pass = q_s_tot;
    if (qs_eq > 1.0) {
      let rip_frac = Math.min(1.0, 0.22*((q_s_arr*1e-6)**0.32));
      let loss_mm = Math.min(0.18*qs_eq, def_u*rip_frac);
      q_surf_mm[u] = Math.min(def_u + 200.0, 1.45*loss_mm + Math.min(350.0, 0.22*(qs_eq**0.55)));
      q_s_pass = Math.max(0.0, q_s_arr - loss_mm*a_u) + q_loc_surf;
    }

    let qg_tot = q_g_arr + q_loc_gw;
    let qg_eq = qg_tot/Math.max(1.0, a_u);
    let exfil = 0.03;
    if (rl[u] > 0.0) exfil += 0.25;
    else if (def_u >= 250.0 && z_rel_u >= 20.0 && slp_u <= 4.0) exfil += 0.28;
    if (slp_u <= 2.5 && (z_up_mean - Number(zp[u])) >= 250.0) exfil += 0.36;
    if (exfil > 0.65) exfil = 0.65;

    let g_use = Math.min(def_u + 240.0, exfil*qg_eq);
    if (slp_u > 1.5 && rl[u] <= 0.0 && exfil <= 0.10) g_use = Math.min(g_use, 20.0);
    q_gw_mm[u] = g_use;
    let loss_sub = 0.04*(def_u/1500.0);
    let q_g_pass = Math.max(0.0, qg_tot*Math.max(0.25, 1.0 - 0.35*exfil - loss_sub));

    let p_exp;
    if (slp_u >= 0.35 || prom_u >= 0.40) p_exp = 8.0;
    else if (slp_u <= 0.15) p_exp = 1.8;
    else p_exp = 1.8 + 6.2*((slp_u - 0.15)/0.20);

    let w_sum = 0.0;
    for (let j = 0; j < n_dn; j++) {
      let wj = (nbr_s[j]/s_max)**p_exp;
      nbr_w[j] = wj;
      w_sum += wj;
    }
    if (w_sum > 0.0) {
      let inv_w = 1.0/w_sum;
      let z_acc_pass = z_up_acc[u] + Number(zp[u])*a_u;
      for (let j = 0; j < n_dn; j++) {
        let vj = nbr_v[j];
        let fr = nbr_w[j]*inv_w;
        q_surf_in[vj] += q_s_pass*fr;
        q_gw_in[vj] += q_g_pass*fr;
        a_up[vj] += a_tot*fr;
        z_up_acc[vj] += z_acc_pass*fr;
      }
    }
  }

  let z_stream = new Float32Array(n_tot);
  let q_ref = new Float32Array(n_tot);
  let d_path = new Float32Array(n_tot).fill(9999.0);
  let hand_m = new Float32Array(n_tot).fill(500.0);

  for (let oi = n_tot - 1; oi >= 0; oi--) {
    let u = order[oi];
    if (oc[u] !== 0) {
      z_stream[u] = zp[u];
      hand_m[u] = 0.0;
      d_path[u] = 0.0;
      continue;
    }
    if ((q_km3_out[u] >= 3.0) || (en[u] !== 0)) {
      z_stream[u] = zp[u];
      q_ref[u] = Math.max(q_km3_out[u], (en[u] !== 0) ? 5.0 : 0.0);
      d_path[u] = 0.0;
      hand_m[u] = 0.0;
    } else {
      let dn = steep_dn[u];
      if (dn >= 0 && d_path[dn] < 9000.0) {
        z_stream[u] = z_stream[dn];
        q_ref[u] = q_ref[dn];
        d_path[u] = d_path[dn] + steep_dkm[u];
        hand_m[u] = Math.max(0.0, zp[u] - z_stream[dn]);
      } else {
        z_stream[u] = zp[u];
        q_ref[u] = 0.0;
        d_path[u] = 9999.0;
        hand_m[u] = 500.0;
      }
    }
  }

  //Return statement
  return { d_path: d_path, hand_m: hand_m, q_gw_mm: q_gw_mm, q_km3_out: q_km3_out, q_ref: q_ref, q_surf_mm: q_surf_mm };
}


/**
 * Detects axis-aligned or diagonal straight flat-plain river segments >= `min_run` contiguous pixels.
 * @alias viscount_hydrology_kernels.detectStraightRiverRuns
 */
function detectStraightRiverRuns (arg0_flat_riv, arg1_h, arg2_w, arg3_min_run) {
  let flat_riv = arg0_flat_riv;
  let h = arg1_h, w = arg2_w;
  let min_run = (arg3_min_run !== undefined) ? arg3_min_run : 6;
  let out = new Uint8Array(h*w);
  let dirs = [[0, 1], [1, 0], [1, 1], [1, -1]];
  let buf_r = new Int32Array(4096);
  let buf_c = new Int32Array(4096);

  for (let d_i = 0; d_i < 4; d_i++) {
    let dr = dirs[d_i][0], dc = dirs[d_i][1];
    for (let r = 0; r < h; r++) {
      for (let c = 0; c < w; c++) {
        if (flat_riv[r*w + c] === 0) continue;
        let pr = r - dr, pc = c - dc;
        if (pr >= 0 && pr < h && pc >= 0 && pc < w && flat_riv[pr*w + pc] !== 0) continue;
        let cnt = 0, cr = r, cc = c;
        while (cr >= 0 && cr < h && cc >= 0 && cc < w && flat_riv[cr*w + cc] !== 0) {
          if (cnt < 4096) { buf_r[cnt] = cr; buf_c[cnt] = cc; }
          cnt++;
          cr += dr; cc += dc;
        }
        if (cnt >= min_run) {
          let lim = Math.min(cnt, 4096);
          for (let k = 0; k < lim; k++) out[buf_r[k]*w + buf_c[k]] = 1;
        }
      }
    }
  }

  //Return statement
  return out;
}

module.exports = {
  bheapPop: bheapPop,
  bheapPush: bheapPush,
  breachDepressionsLeastCost: breachDepressionsLeastCost,
  detectStraightRiverRuns: detectStraightRiverRuns,
  resolveFlatsBarnes: resolveFlatsBarnes,
  routeMfdAndHand: routeMfdAndHand
};
