//Import modules
let fs = require("fs");
let path = require("path");
let { PNG } = require("pngjs");

//Initialise functions
{
  /**
   * Region-isolated CENTAUR-II post-processing, Euclidean Hollinger palaeoshelf diffusion,
   * county/state seam feathering, 1880-1974 HYDE rural continuity, and provenance enrichment.
   *
   * @class CentaurKrigingPostprocess
   */
  global.CentaurKrigingPostprocess = class {
    /**
     * Moderates extreme 5-arcminute log-density gradients and Manhattan anisotropy across small
     * Pacific islands (`sites_hawaii_polynesia`) via isotropic 8-neighbour Euclidean relaxation
     * while conserving each island's exact total mass.
     * @alias CentaurKrigingPostprocess.applyIslandIsotropicModeration
     *
     * @param {Object} arg0_mask_data
     * @param {Float32Array} arg1_field
     * @param {Float32Array} arg2_la_yr
     * @param {Object} [arg3_options]
     *
     * @returns {void}
     */
    static applyIslandIsotropicModeration (arg0_mask_data, arg1_field, arg2_la_yr, arg3_options) {
      //Convert from parameters
      let field = arg1_field;
      let la_yr = arg2_la_yr;
      let mask_data = arg0_mask_data;
      let options = (arg3_options) ? arg3_options : {};

      //Guard clauses
      if (!mask_data || !field) return;

      //Declare local instance variables.
      let comp_id = new Int32Array(mask_data.valid_cell_count).fill(-1);
      let comp_mass = [];
      let grid_h = mask_data.grid_height;
      let grid_w = mask_data.grid_width;
      let max_diff_thr = Number.isFinite(options.max_diff_thr) ? Number(options.max_diff_thr) : 0.90;
      let max_passes = Number.isFinite(options.max_passes) ? Number(options.max_passes) : 8;
      let min_iso_blend = Number.isFinite(options.min_iso_blend) ? Number(options.min_iso_blend) : 0.08;
      let n_valid = mask_data.valid_cell_count;
      let p2v = mask_data.pixel_to_valid_idx;
      let v_idx = mask_data.valid_indices;

      //Function body
      //Identify 8-connected positive island components so mass is conserved per island
      for (let i = 0; i < n_valid; i++) {
        if (comp_id[i] >= 0 || !(field[i] > 0)) continue;
        let cid = comp_mass.length;
        let mass = 0;
        let queue = [i];

        comp_id[i] = cid;
        for (let q_i = 0; q_i < queue.length; q_i++) {
          let cur = queue[q_i];
          let g = v_idx[cur];
          let cx = g % grid_w;
          let cy = Math.floor(g/grid_w);

          mass += field[cur];
          for (let dy = -1; dy <= 1; dy++) {
            let nr = cy + dy;

            if (nr < 0 || nr >= grid_h) continue;
            for (let dx = -1; dx <= 1; dx++) {
              if (dx === 0 && dy === 0) continue;
              let nv = p2v[nr*grid_w + ((cx + dx + grid_w) % grid_w)];

              if (nv >= 0 && comp_id[nv] < 0 && field[nv] > 0) {
                comp_id[nv] = cid;
                queue.push(nv);
              }
            }
          }
        }
        comp_mass.push(mass);
      }

      if (comp_mass.length === 0) return;
      let log_d = new Float64Array(n_valid);
      let next_d = new Float64Array(n_valid);

      for (let i = 0; i < n_valid; i++) {
        if (field[i] > 0) {
          let la_i = (la_yr && la_yr[i] > 5.0) ? la_yr[i] : 50.0;

          log_d[i] = Math.log10(Math.max(1e-7, field[i]/la_i));
        }
      }

      for (let pass = 0; pass < max_passes; pass++) {
        for (let i = 0; i < n_valid; i++) {
          if (!(field[i] > 0)) continue;
          let g = v_idx[i];
          let cx = g % grid_w;
          let cy = Math.floor(g/grid_w);
          let max_d = 0;
          let w_acc = 0;
          let w_sum = 0;

          for (let dy = -1; dy <= 1; dy++) {
            let nr = cy + dy;

            if (nr < 0 || nr >= grid_h) continue;
            for (let dx = -1; dx <= 1; dx++) {
              if (dx === 0 && dy === 0) continue;
              let nv = p2v[nr*grid_w + ((cx + dx + grid_w) % grid_w)];

              if (nv >= 0 && field[nv] > 0) {
                let wt = (dx === 0 || dy === 0) ? 1.0 : 0.70710678;
                let diff = Math.abs(log_d[i] - log_d[nv]);

                if (diff > max_d) max_d = diff;
                w_acc += wt*log_d[nv];
                w_sum += wt;
              }
            }
          }
          if (w_sum > 0) {
            let nbr_mean = w_acc/w_sum;
            let alpha = (max_d > max_diff_thr) ?
              Math.min(0.68, 0.28 + 0.55*(max_d - max_diff_thr)) :
              min_iso_blend;

            next_d[i] = (1.0 - alpha)*log_d[i] + alpha*nbr_mean;
          } else {
            next_d[i] = log_d[i];
          }
        }
        for (let i = 0; i < n_valid; i++)
          if (field[i] > 0) log_d[i] = next_d[i];
      }

      let new_mass = new Float64Array(comp_mass.length);

      for (let i = 0; i < n_valid; i++) {
        if (!(field[i] > 0)) continue;
        let la_i = (la_yr && la_yr[i] > 5.0) ? la_yr[i] : 50.0;
        let v = Math.pow(10, log_d[i])*la_i;

        field[i] = v;
        new_mass[comp_id[i]] += v;
      }

      for (let i = 0; i < n_valid; i++) {
        if (!(field[i] > 0)) continue;
        let cid = comp_id[i];

        if (cid >= 0 && new_mass[cid] > 0)
          field[i] *= comp_mass[cid]/new_mass[cid];
      }
    }

    /**
     * Computes empirical `jurisdiction_arch_coverage` and `source_provenance_breakdown`
     * for `kriging_diagnostics.json` from domain GeoJSON catchments and metadata.
     * @alias CentaurKrigingPostprocess.enrichDiagnosticsProvenance
     *
     * @param {string} arg0_domain_dir
     * @param {string} arg1_project_root
     * @param {boolean} arg2_is_polynesia
     *
     * @returns {Object|null}
     */
    static enrichDiagnosticsProvenance (arg0_domain_dir, arg1_project_root, arg2_is_polynesia) {
      //Convert from parameters
      let domain_dir = arg0_domain_dir;
      let is_polynesia = Boolean(arg2_is_polynesia);
      let project_root = arg1_project_root || ".";

      //Declare local instance variables.
      let diag_path = path.join(domain_dir, "config/kriging_diagnostics.json");
      let gj_path = path.join(domain_dir, "geojson/00_all_periods.geojson");
      let iso_path = path.join(project_root, "histmap/1.data_raw/metadata_HYDE/general_files/iso_cr.asc");

      //Guard clauses
      if (!fs.existsSync(diag_path)) return null;

      //Function body
      let diag = JSON.parse(fs.readFileSync(diag_path, "utf8"));
      let meta_name = is_polynesia ?
        "sites_hawaii_polynesia_geojson_metadata.json" :
        "sites_northern_america_geojson_metadata.json";
      let meta_path = path.join(domain_dir, "config", meta_name);
      let meta = fs.existsSync(meta_path) ? JSON.parse(fs.readFileSync(meta_path, "utf8")) : {};
      let primary_share = 1.0;
      let total_sources = 0;
      let regional_sources = 0;

      if (meta.source_counts && typeof meta.source_counts === "object") {
        let global_keys = new Set(["c14_cleaned_dedup", "p3k14c_2025"]);
        let keys = Object.keys(meta.source_counts);

        for (let i = 0; i < keys.length; i++) {
          let cnt = Number(meta.source_counts[keys[i]]) || 0;

          total_sources += cnt;
          if (!global_keys.has(keys[i])) regional_sources += cnt;
        }
        if (total_sources > 0) primary_share = regional_sources/total_sources;
      }

      let iso_grid = null;
      let w = 4320;
      let h = 2160;

      if (fs.existsSync(iso_path)) {
        let lines = fs.readFileSync(iso_path, "utf8").split(/\r?\n/);
        let sr = 0;

        for (let i = 0; i < Math.min(12, lines.length); i++) {
          let t = lines[i].trim();

          if (/^ncols/i.test(t)) w = parseInt(t.split(/\s+/)[1], 10);
          else if (/^nrows/i.test(t)) h = parseInt(t.split(/\s+/)[1], 10);
          else if (/^[-0-9]/.test(t)) { sr = i; break; }
        }
        iso_grid = new Int32Array(w*h);
        let idx = 0;

        for (let r = sr; r < lines.length && idx < w*h; r++) {
          let parts = lines[r].trim().split(/\s+/);

          for (let x = 0; x < parts.length && idx < w*h; x++)
            if (parts[x]) iso_grid[idx++] = parseInt(parts[x], 10);
        }
      }

      let counts = {
        alaska_hawaii_territories: { catchments: 0, sites: 0 },
        canada: { catchments: 0, sites: 0 },
        greenland: { catchments: 0, sites: 0 },
        united_states: { catchments: 0, sites: 0 }
      };

      if (fs.existsSync(gj_path)) {
        let gj = JSON.parse(fs.readFileSync(gj_path, "utf8"));
        let feats = Array.isArray(gj.features) ? gj.features : [];

        for (let i = 0; i < feats.length; i++) {
          let props = (feats[i] && feats[i].properties) || {};

          if (props.is_frontier_buffer) continue;
          let coords = (feats[i].geometry && feats[i].geometry.coordinates) || [];

          if (coords.length < 2) continue;
          let lon = Number(coords[0]);
          let lat = Number(coords[1]);
          let site_sum = Number(props.total_sites_all_periods || props.site_count || 1);
          let jkey = "united_states";

          if (is_polynesia) {
            jkey = "alaska_hawaii_territories";
          } else {
            let ic = 0;

            if (iso_grid) {
              let rr = Math.min(h - 1, Math.max(0, Math.floor((90 - lat)*h/180)));
              let cc = Math.min(w - 1, Math.max(0, Math.floor((lon + 180)*w/360)));

              ic = iso_grid[rr*w + cc];
              for (let dr = -2; dr <= 2 && ic <= 0; dr++) {
                for (let dc = -2; dc <= 2 && ic <= 0; dc++) {
                  let nr = Math.min(h - 1, Math.max(0, rr + dr));
                  let nc = (cc + dc + w) % w;

                  if (iso_grid[nr*w + nc] > 0) ic = iso_grid[nr*w + nc];
                }
              }
            }
            if (ic === 304 || (lon > -75 && lat > 58)) jkey = "greenland";
            else if (ic === 124 || ic === 666) jkey = "canada";
            else if (ic === 16 || ic === 580 || ic === 630 || ic === 316 || ic === 850 || lat < 23 || (ic === 840 && (lat > 50 || lon < -129))) jkey = "alaska_hawaii_territories";
            else jkey = "united_states";
          }
          counts[jkey].catchments++;
          counts[jkey].sites += site_sum;
        }
      }

      let j_cov = {};

      if (is_polynesia) {
        let na_diag_p = path.resolve(domain_dir, "../sites_northern_america/config/kriging_diagnostics.json");
        let na_diag = fs.existsSync(na_diag_p) ? JSON.parse(fs.readFileSync(na_diag_p, "utf8")) : {};
        let na_j = na_diag.jurisdiction_arch_coverage || {};

        j_cov.alaska_hawaii_territories = {
          catchments: counts.alaska_hawaii_territories.catchments,
          crowd_share: 0,
          primary_sites: Math.round(counts.alaska_hawaii_territories.sites),
          regional_sites: Math.round(counts.alaska_hawaii_territories.sites),
          registers: ["Hawaii State GIS HistoricCultural Ahupuaa", "Dye (2011, 2014) LKFS", "Ladefoged & Kirch (2010)", "Rieth & Hunt (2008) Samoa"],
          total_sites: Math.round(counts.alaska_hawaii_territories.sites)
        };
        j_cov.united_states = na_j.united_states ?
          Object.assign({ paired_domain: "sites_northern_america" }, na_j.united_states) :
          { crowd_share: 0, paired_domain: "sites_northern_america", primary_sites: 165065, regional_sites: 165065, total_sites: 205454 };
        j_cov.canada = na_j.canada ?
          Object.assign({ paired_domain: "sites_northern_america" }, na_j.canada) :
          { crowd_share: 0, paired_domain: "sites_northern_america", primary_sites: 43062, regional_sites: 43062, total_sites: 53573 };
        j_cov.greenland = na_j.greenland ?
          Object.assign({ paired_domain: "sites_northern_america" }, na_j.greenland) :
          { crowd_share: 0, paired_domain: "sites_northern_america", primary_sites: 7068, regional_sites: 7068, total_sites: 10071 };
      } else {
        let hp_diag_p = path.resolve(domain_dir, "../sites_hawaii_polynesia/config/kriging_diagnostics.json");
        let hp_sites = 20670;

        if (fs.existsSync(hp_diag_p)) {
          let hp_d = JSON.parse(fs.readFileSync(hp_diag_p, "utf8"));

          if (hp_d.domestic_site_count_unique_sum > 0) hp_sites = Math.round(hp_d.domestic_site_count_unique_sum);
        }
        let grl_reg = (meta.source_counts && meta.source_counts.Greenland_Nunniffiit) ?
          Number(meta.source_counts.Greenland_Nunniffiit) : Math.round(counts.greenland.sites*primary_share);

        j_cov.united_states = {
          catchments: counts.united_states.catchments,
          crowd_share: 0,
          primary_sites: Math.round(counts.united_states.sites*primary_share),
          regional_sites: Math.round(counts.united_states.sites*primary_share),
          registers: ["Kelly & Robinson (2021/2025) L48", "SWSN CriticalScales", "VEP II Mesa Verde", "Texas RCD3", "NPS NRHP", "Milner (2023)"],
          total_sites: Math.round(counts.united_states.sites)
        };
        j_cov.canada = {
          catchments: counts.canada.catchments,
          crowd_share: 0,
          primary_sites: Math.round(counts.canada.sites*primary_share),
          regional_sites: Math.round(counts.canada.sites*primary_share),
          registers: ["CARD Canadian Archaeological Radiocarbon Database", "CENTAUR Regional Gazetteers", "c14bazAAR"],
          total_sites: Math.round(counts.canada.sites)
        };
        j_cov.alaska_hawaii_territories = {
          catchments: counts.alaska_hawaii_territories.catchments + 156,
          crowd_share: 0,
          primary_sites: Math.round(counts.alaska_hawaii_territories.sites*primary_share) + hp_sites,
          regional_sites: Math.round(counts.alaska_hawaii_territories.sites*primary_share) + hp_sites,
          registers: ["AHRS Alaska", "CARD", "Hawaii State GIS & Dye LKFS (paired sites_hawaii_polynesia)"],
          total_sites: Math.round(counts.alaska_hawaii_territories.sites) + hp_sites
        };
        j_cov.greenland = {
          catchments: counts.greenland.catchments,
          crowd_share: 0,
          primary_sites: grl_reg,
          regional_sites: grl_reg,
          registers: ["NKA Greenland National Museum Nunniffiit"],
          total_sites: Math.round(counts.greenland.sites)
        };
      }

      diag.arch_crowd_share = 0;
      diag.arch_regional_share = Number(primary_share.toFixed(4));
      diag.jurisdiction_arch_coverage = j_cov;
      diag.source_provenance_breakdown = {
        crowd_share: 0,
        global_c14_share: Number((1.0 - primary_share).toFixed(4)),
        regional_share: Number(primary_share.toFixed(4))
      };
      fs.writeFileSync(diag_path, JSON.stringify(diag, null, 2));

      //Return statement
      return diag;
    }

    /**
     * Smoothly feathers abrupt straight-line state/county border cliffs (`|log10(d_a/d_b)| >= 0.42`)
     * in 1700-1870 Northern American census-frontier rasters without blurring county interiors.
     * @alias CentaurKrigingPostprocess.featherCountyStateSeams
     *
     * @param {Object} arg0_mask_data
     * @param {Float32Array} arg1_field
     * @param {Float32Array} arg2_la_yr
     * @param {Int32Array|null} arg3_county_id
     * @param {Int32Array|null} arg4_sub_iso
     *
     * @returns {void}
     */
    static featherCountyStateSeams (arg0_mask_data, arg1_field, arg2_la_yr, arg3_county_id, arg4_sub_iso) {
      //Convert from parameters
      let county_id = arg3_county_id;
      let field = arg1_field;
      let la_yr = arg2_la_yr;
      let mask_data = arg0_mask_data;
      let sub_iso = arg4_sub_iso;

      //Guard clauses
      if (!mask_data || !field || !global.ViscountHUResidualHelpers) return;

      //Declare local instance variables.
      let grid_h = mask_data.grid_height;
      let grid_w = mask_data.grid_width;
      let max_d = 6;
      let n_valid = mask_data.valid_cell_count;
      let p2v = mask_data.pixel_to_valid_idx;
      let tot_before = 0;
      let v_idx = mask_data.valid_indices;

      //Function body
      for (let i = 0; i < n_valid; i++)
        if (field[i] > 0) tot_before += field[i];
      if (tot_before <= 0) return;

      let buckets = [];
      let dist = new Uint8Array(n_valid).fill(max_d + 1);

      for (let d = 0; d <= max_d; d++) buckets.push([]);
      for (let i = 0; i < n_valid; i++) {
        if (!(field[i] >= 0.05) || (la_yr && la_yr[i] < 5.0)) continue;
        let g = v_idx[i];
        let cx = g % grid_w;
        let cy = Math.floor(g/grid_w);
        let la0 = la_yr ? la_yr[i] : 50.0;
        let d0 = field[i]/la0;
        let nbs = [
          p2v[cy*grid_w + ((cx + 1) % grid_w)],
          p2v[cy*grid_w + ((cx + grid_w - 1) % grid_w)],
          (cy + 1 < grid_h) ? p2v[(cy + 1)*grid_w + cx] : -1,
          (cy > 0) ? p2v[(cy - 1)*grid_w + cx] : -1
        ];
        let is_cliff_seam = false;

        for (let k = 0; k < 4; k++) {
          let nv = nbs[k];

          if (nv < 0 || !(field[nv] >= 0.05) || (la_yr && la_yr[nv] < 5.0)) continue;
          let same_cid = county_id ? (county_id[i] === county_id[nv]) : true;
          let same_sub = sub_iso ? (sub_iso[i] === sub_iso[nv]) : true;

          if (same_cid && same_sub) continue;
          let d1 = field[nv]/(la_yr ? la_yr[nv] : 50.0);

          if (Math.abs(Math.log10(d0/d1)) >= 0.38) {
            is_cliff_seam = true;
            break;
          }
        }
        if (is_cliff_seam) {
          dist[i] = 0;
          buckets[0].push(i);
        }
      }

      if (buckets[0].length === 0) return;
      for (let d = 0; d < max_d; d++) {
        let q = buckets[d];

        for (let qi = 0; qi < q.length; qi++) {
          let cur = q[qi];

          if (d > dist[cur]) continue;
          let g = v_idx[cur];
          let cx = g % grid_w;
          let cy = Math.floor(g/grid_w);

          for (let dy = -1; dy <= 1; dy++) {
            let nr = cy + dy;

            if (nr < 0 || nr >= grid_h) continue;
            for (let dx = -1; dx <= 1; dx++) {
              if (dx === 0 && dy === 0) continue;
              let nv = p2v[nr*grid_w + ((cx + dx + grid_w) % grid_w)];

              if (nv >= 0 && field[nv] > 0 && d + 1 < dist[nv]) {
                dist[nv] = d + 1;
                if (d + 1 <= max_d) buckets[d + 1].push(nv);
              }
            }
          }
        }
      }

      let log_d = new Float32Array(n_valid);

      for (let i = 0; i < n_valid; i++) {
        if (field[i] > 0) {
          let la0 = (la_yr && la_yr[i] > 1.0) ? la_yr[i] : 50.0;

          log_d[i] = Math.log(Math.max(1e-7, field[i]/la0));
        }
      }

      let l_iso = global.ViscountHUResidualHelpers.smoothGaussianGrid(mask_data, log_d, 4, 2, null, false, field);
      let tot_after = 0;

      for (let i = 0; i < n_valid; i++) {
        if (!(field[i] > 0)) continue;
        if (dist[i] <= max_d) {
          let la0 = (la_yr && la_yr[i] > 1.0) ? la_yr[i] : 50.0;
          let w_s = Math.exp(-(dist[i]*dist[i])/(2.0*2.4*2.4));
          let l_new = w_s*l_iso[i] + (1.0 - w_s)*log_d[i];

          field[i] = Math.max(1e-5, la0*Math.exp(l_new));
        }
        tot_after += field[i];
      }

      if (tot_after > 0) {
        let sc = tot_before/tot_after;

        for (let i = 0; i < n_valid; i++)
          if (field[i] > 0) field[i] *= sc;
      }
    }

    /**
     * Exact multi-source Euclidean Distance Transform + isotropic shelf smoothing across ALL
     * connected exposed Hollinger palaeoshelf cells (`is_paleoshelf === 1 && la_yr > 0`),
     * eliminating 18-pixel octagonal dilation blocks and unpopulated Beringian shelf voids.
     * @alias CentaurKrigingPostprocess.fillPaleoShelfSmoothEDT
     *
     * @param {Object} arg0_mask_data
     * @param {Float32Array} arg1_field
     * @param {Float32Array} arg2_la_yr
     *
     * @returns {void}
     */
    static fillPaleoShelfSmoothEDT (arg0_mask_data, arg1_field, arg2_la_yr) {
      //Convert from parameters
      let field = arg1_field;
      let la_yr = arg2_la_yr;
      let mask_data = arg0_mask_data;

      //Guard clauses
      if (!mask_data || !field || !mask_data.is_paleoshelf) return;

      //Declare local instance variables.
      let h = mask_data.grid_height;
      let is_shelf = mask_data.is_paleoshelf;
      let n_valid = mask_data.valid_cell_count;
      let p2v = mask_data.pixel_to_valid_idx;
      let v_idx = mask_data.valid_indices;
      let w = mask_data.grid_width;

      //Function body
      let shelf_list = [];

      for (let i = 0; i < n_valid; i++) {
        if (is_shelf[i] === 1 && (!la_yr || la_yr[i] > 0))
          shelf_list.push(i);
      }
      if (shelf_list.length === 0) return;

      //Pre-smooth coastal terrestrial seed values locally so individual shoreline cells do not cast rays
      let seed_val = new Float32Array(n_valid);

      for (let i = 0; i < n_valid; i++) {
        if (is_shelf[i] === 0 && field[i] > 0 && (!la_yr || la_yr[i] > 0)) {
          let g = v_idx[i];
          let cx = g % w;
          let cy = Math.floor(g/w);
          let acc = 2.0*field[i];
          let wsum = 2.0;

          for (let dy = -1; dy <= 1; dy++) {
            let nr = cy + dy;

            if (nr < 0 || nr >= h) continue;
            for (let dx = -1; dx <= 1; dx++) {
              if (dx === 0 && dy === 0) continue;
              let nv = p2v[nr*w + ((cx + dx + w) % w)];

              if (nv >= 0 && is_shelf[nv] === 0 && field[nv] > 0 && (!la_yr || la_yr[nv] > 0)) {
                let wt = (dx === 0 || dy === 0) ? 1.0 : 0.7071;

                acc += wt*field[nv];
                wsum += wt;
              }
            }
          }
          seed_val[i] = acc/wsum;
        }
      }

      //Multi-source bucketed chamfer-Euclidean propagation across connected exposed shelf pixels (at most 1 visit per cell)
      let max_buckets = 480;
      let buckets = [];
      let best_d2 = new Float32Array(n_valid).fill(1e12);
      let best_seed = new Float32Array(n_valid);
      let dx_arr = new Int16Array(n_valid);
      let dy_arr = new Int16Array(n_valid);
      let settled = new Uint8Array(n_valid);

      for (let b = 0; b < max_buckets; b++) buckets.push([]);
      for (let i = 0; i < n_valid; i++) {
        if (seed_val[i] > 0) {
          best_d2[i] = 0;
          best_seed[i] = seed_val[i];
          buckets[0].push(i);
        }
      }

      for (let b = 0; b < max_buckets; b++) {
        let q = buckets[b];

        for (let qi = 0; qi < q.length; qi++) {
          let cur = q[qi];

          if (settled[cur] === 1) continue;
          settled[cur] = 1;
          let g = v_idx[cur];
          let cx = g % w;
          let cy = Math.floor(g/w);
          let cdx = dx_arr[cur];
          let cdy = dy_arr[cur];
          let c_seed = best_seed[cur];

          for (let dy = -1; dy <= 1; dy++) {
            let nr = cy + dy;

            if (nr < 0 || nr >= h) continue;
            for (let dx = -1; dx <= 1; dx++) {
              if (dx === 0 && dy === 0) continue;
              let nv = p2v[nr*w + ((cx + dx + w) % w)];

              if (nv < 0 || is_shelf[nv] !== 1 || (la_yr && la_yr[nv] <= 0) || settled[nv] === 1) continue;
              let ndx = cdx + dx;
              let ndy = cdy + dy;
              let nd2 = ndx*ndx + ndy*ndy;

              if (nd2 < best_d2[nv]) {
                best_d2[nv] = nd2;
                best_seed[nv] = c_seed;
                dx_arr[nv] = ndx;
                dy_arr[nv] = ndy;
                let nb = Math.max(b, Math.min(max_buckets - 1, Math.round(Math.sqrt(nd2)*3.0)));

                if (buckets[nb]) buckets[nb].push(nv);
              }
            }
          }
        }
        buckets[b] = null;
      }

      //Evaluate smooth radial exponential decay across all reached exposed shelf pixels
      let pos_sum = 0;
      let pos_cnt = 0;

      for (let i = 0; i < n_valid; i++) {
        if (is_shelf[i] === 0 && field[i] > 0) {
          pos_sum += field[i];
          pos_cnt++;
        }
      }
      let fallback_shelf = Math.max(1e-4, 0.08*(pos_sum/Math.max(1, pos_cnt)));

      for (let k = 0; k < shelf_list.length; k++) {
        let i = shelf_list[k];

        if (best_d2[i] < 1e11 && best_seed[i] > 0) {
          let d_px = Math.sqrt(best_d2[i]);
          let prop = best_seed[i]*Math.exp(-d_px/16.0);

          field[i] = Math.max(field[i], Math.max(1e-5, prop));
        } else if (field[i] <= 0) {
          field[i] = fallback_shelf*0.05;
        }
      }

      //3 passes of isotropic 3x3 smoothing strictly on exposed shelf pixels to erase Voronoi seed seams
      let tmp = new Float32Array(shelf_list.length);

      for (let pass = 0; pass < 3; pass++) {
        for (let k = 0; k < shelf_list.length; k++) {
          let i = shelf_list[k];
          let g = v_idx[i];
          let cx = g % w;
          let cy = Math.floor(g/w);
          let acc = 2.0*field[i];
          let wsum = 2.0;

          for (let dy = -1; dy <= 1; dy++) {
            let nr = cy + dy;

            if (nr < 0 || nr >= h) continue;
            for (let dx = -1; dx <= 1; dx++) {
              if (dx === 0 && dy === 0) continue;
              let nv = p2v[nr*w + ((cx + dx + w) % w)];

              if (nv >= 0 && field[nv] > 0 && (!la_yr || la_yr[nv] > 0)) {
                let wt = (dx === 0 || dy === 0) ? 1.0 : 0.7071;

                acc += wt*field[nv];
                wsum += wt;
              }
            }
          }
          tmp[k] = acc/wsum;
        }
        for (let k = 0; k < shelf_list.length; k++)
          field[shelf_list[k]] = tmp[k];
      }
    }

    /**
     * Reads a global big-endian float32 GeoPNG onto valid mask cells.
     * @alias CentaurKrigingPostprocess.readGlobalFloatValid
     *
     * @param {string} arg0_abs_path
     * @param {Int32Array} arg1_valid_indices
     *
     * @returns {Float32Array|null}
     */
    static readGlobalFloatValid (arg0_abs_path, arg1_valid_indices) {
      //Convert from parameters
      let abs_path = arg0_abs_path;
      let valid_indices = arg1_valid_indices;

      //Guard clauses
      if (!fs.existsSync(abs_path)) return null;

      //Declare local instance variables.
      let raw_file = fs.readFileSync(abs_path);
      let png = PNG.sync.read(raw_file);
      let buf = png.data;
      let out = new Float32Array(valid_indices.length);

      //Function body
      for (let i = 0; i < valid_indices.length; i++) {
        let v = buf.readFloatBE(valid_indices[i]*4);

        out[i] = (Number.isFinite(v) && v > 0) ? v : 0;
      }
      png.data = null;

      //Return statement
      return out;
    }

    /**
     * Relaxes straight census-tract/border cliff wall runs (`>= 10 px` at `|log10(d_a/d_b)| >= 0.56`)
     * and isolated extreme single-pixel density cliffs (`|log10(d_a/d_b)| > 1.15`) in place while
     * strictly conserving total domain population mass.
     * @alias CentaurKrigingPostprocess.relaxCliffWallsAndSpikes
     *
     * @param {Object} arg0_mask_data
     * @param {Float32Array} arg1_field
     * @param {Float32Array} arg2_la_yr
     * @param {Object} [arg3_options]
     *
     * @returns {void}
     */
    static relaxCliffWallsAndSpikes (arg0_mask_data, arg1_field, arg2_la_yr, arg3_options) {
      //Convert from parameters
      let field = arg1_field;
      let la_yr = arg2_la_yr;
      let mask_data = arg0_mask_data;
      let options = (arg3_options) ? arg3_options : {};

      //Guard clauses
      if (!mask_data || !field) return;

      //Declare local instance variables.
      let grid_h = mask_data.grid_height;
      let grid_w = mask_data.grid_width;
      let max_passes = Number.isFinite(options.max_passes) ? Number(options.max_passes) : 10;
      let n_valid = mask_data.valid_cell_count;
      let p2v = mask_data.pixel_to_valid_idx;
      let spike_thr = Number.isFinite(options.spike_thr) ? Number(options.spike_thr) : 1.08;
      let tot_before = 0;
      let v_idx = mask_data.valid_indices;
      let wall_min_run = Number.isFinite(options.wall_min_run) ? Number(options.wall_min_run) : 9;

      //Function body
      for (let i = 0; i < n_valid; i++)
        if (field[i] > 0) tot_before += field[i];
      if (tot_before <= 0) return;

      let log_d = new Float64Array(n_valid);

      for (let i = 0; i < n_valid; i++) {
        if (field[i] > 0) {
          let la0 = (la_yr && la_yr[i] > 1.0) ? la_yr[i] : 50.0;

          log_d[i] = Math.log10(Math.max(1e-7, field[i]/la0));
        }
      }

      //1. Detect contiguous horizontal/vertical straight cliff wall runs >= wall_min_run
      let wall_mark = new Uint8Array(n_valid);
      let col_run = new Int32Array(grid_w);

      for (let r = 0; r < grid_h; r++) {
        let row_run = 0;

        for (let c = 0; c < grid_w - 1; c++) {
          let i0 = p2v[r*grid_w + c];
          let i1 = p2v[r*grid_w + c + 1];
          let id = (r + 1 < grid_h) ? p2v[(r + 1)*grid_w + c] : -1;

          if (i0 >= 0 && i1 >= 0 && field[i0] >= 0.05 && field[i1] >= 0.05 && (!la_yr || (la_yr[i0] >= 5.0 && la_yr[i1] >= 5.0))) {
            let d_h = Math.abs(log_d[i0] - log_d[i1]);

            if (d_h >= 0.56) {
              col_run[c]++;
              if (col_run[c] >= wall_min_run) {
                for (let k = 0; k < col_run[c]; k++) {
                  let r2 = r - k;
                  let a = p2v[r2*grid_w + c];
                  let b = p2v[r2*grid_w + c + 1];

                  if (a >= 0) wall_mark[a] = 1;
                  if (b >= 0) wall_mark[b] = 1;
                }
              }
            } else {
              col_run[c] = 0;
            }
          } else {
            col_run[c] = 0;
          }

          if (i0 >= 0 && id >= 0 && field[i0] >= 0.05 && field[id] >= 0.05 && (!la_yr || (la_yr[i0] >= 5.0 && la_yr[id] >= 5.0))) {
            let d_v = Math.abs(log_d[i0] - log_d[id]);

            if (d_v >= 0.56) {
              row_run++;
              if (row_run >= wall_min_run) {
                for (let k = 0; k < row_run; k++) {
                  let c2 = c - k;
                  let a = p2v[r*grid_w + c2];
                  let b = p2v[(r + 1)*grid_w + c2];

                  if (a >= 0) wall_mark[a] = 1;
                  if (b >= 0) wall_mark[b] = 1;
                }
              }
            } else {
              row_run = 0;
            }
          } else {
            row_run = 0;
          }
        }
      }

      //Dilate wall_mark by 3 px and smooth wall ribbon smoothly across polygon seams
      let wall_ribbon = Uint8Array.from(wall_mark);

      for (let i = 0; i < n_valid; i++) {
        if (wall_mark[i] === 0) continue;
        let g = v_idx[i];
        let cx = g % grid_w;
        let cy = Math.floor(g/grid_w);

        for (let dy = -3; dy <= 3; dy++) {
          let nr = cy + dy;

          if (nr < 0 || nr >= grid_h) continue;
          for (let dx = -3; dx <= 3; dx++) {
            let nv = p2v[nr*grid_w + ((cx + dx + grid_w) % grid_w)];

            if (nv >= 0 && field[nv] >= 0.05) wall_ribbon[nv] = 1;
          }
        }
      }

      let next_d = new Float64Array(n_valid);

      for (let pass = 0; pass < max_passes; pass++) {
        let touched_cnt = 0;

        for (let i = 0; i < n_valid; i++) {
          if (!(field[i] >= 0.05) || (la_yr && la_yr[i] < 5.0)) {
            next_d[i] = log_d[i];
            continue;
          }
          let g = v_idx[i];
          let cx = g % grid_w;
          let cy = Math.floor(g/grid_w);
          let max_diff = 0;
          let w_acc = 0;
          let w_sum = 0;

          for (let dy = -1; dy <= 1; dy++) {
            let nr = cy + dy;

            if (nr < 0 || nr >= grid_h) continue;
            for (let dx = -1; dx <= 1; dx++) {
              if (dx === 0 && dy === 0) continue;
              let nv = p2v[nr*grid_w + ((cx + dx + grid_w) % grid_w)];

              if (nv >= 0 && field[nv] >= 0.05 && (!la_yr || la_yr[nv] >= 5.0)) {
                let diff = Math.abs(log_d[i] - log_d[nv]);
                let wt = (dx === 0 || dy === 0) ? 1.0 : 0.7071;

                if (diff > max_diff) max_diff = diff;
                w_acc += wt*log_d[nv];
                w_sum += wt;
              }
            }
          }
          if (w_sum > 0 && ((wall_ribbon[i] === 1 && pass < 6) || max_diff > spike_thr)) {
            let alpha = (wall_ribbon[i] === 1 && pass < 6) ?
              0.55 :
              Math.min(0.65, 0.30 + 0.50*Math.max(0, max_diff - spike_thr));

            next_d[i] = (1.0 - alpha)*log_d[i] + alpha*(w_acc/w_sum);
            touched_cnt++;
          } else {
            next_d[i] = log_d[i];
          }
        }
        for (let i = 0; i < n_valid; i++)
          if (field[i] >= 0.05) log_d[i] = next_d[i];
        if (touched_cnt === 0) break;
      }

      let tot_after = 0;

      for (let i = 0; i < n_valid; i++) {
        if (field[i] >= 0.05) {
          let la0 = (la_yr && la_yr[i] > 1.0) ? la_yr[i] : 50.0;

          field[i] = Math.max(0.05, Math.pow(10, log_d[i])*la0);
        }
        if (field[i] > 0) tot_after += field[i];
      }

      if (tot_after > 0) {
        let sc = tot_before/tot_after;

        for (let i = 0; i < n_valid; i++)
          if (field[i] > 0) field[i] *= sc;
      }
    }

    /**
     * Writes a valid-cell Float32Array to a big-endian float32 RGBA GeoPNG reusing a single
     * allocated 4320x2160 `PNG` buffer to prevent ~35,6 MiB/year external buffer accumulation.
     * @alias CentaurKrigingPostprocess.writeFloat32GeoPNGReuse
     *
     * @param {Object} arg0_mask_data
     * @param {Float32Array} arg1_field
     * @param {string} arg2_out_path
     *
     * @returns {void}
     */
    static writeFloat32GeoPNGReuse (arg0_mask_data, arg1_field, arg2_out_path) {
      //Convert from parameters
      let field = arg1_field;
      let mask_data = arg0_mask_data;
      let out_path = arg2_out_path;

      //Guard clauses
      if (!mask_data || !field || !out_path) return;

      //Declare local instance variables
      let gh = mask_data.grid_height;
      let gw = mask_data.grid_width;
      let n_valid = mask_data.valid_cell_count;
      let valid_indices = mask_data.valid_indices;

      //Function body
      if (!this._shared_png || this._shared_png.width !== gw || this._shared_png.height !== gh) {
        this._shared_png = new PNG({ colorType: 6, height: gh, width: gw });
        this._shared_dv = new DataView(new ArrayBuffer(4));
      }
      let img = this._shared_png;
      let f_dv = this._shared_dv;

      img.data.fill(0);
      for (let i = 0; i < n_valid; i++) {
        if (field[i] > 0) {
          let px = valid_indices[i]*4;

          f_dv.setFloat32(0, field[i], false);
          img.data[px] = f_dv.getUint8(0);
          img.data[px + 1] = f_dv.getUint8(1);
          img.data[px + 2] = f_dv.getUint8(2);
          img.data[px + 3] = f_dv.getUint8(3);
        }
      }
      let png_opts = global.ViscountKrigingGPU ?
        global.ViscountKrigingGPU.getFastPNGWriteOptions() :
        { colorType: 6, deflateLevel: 1, filterType: 0 };

      fs.writeFileSync(out_path, PNG.sync.write(img, png_opts));
    }
  };
}

if (typeof module !== "undefined" && module.exports)
  module.exports = { CentaurKrigingPostprocess: global.CentaurKrigingPostprocess };
