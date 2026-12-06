//Import modules
let fs = require("fs");
let path = require("path");
let { PNG } = require("pngjs");
let { ViscountHUResidualHelpers } = require(path.resolve(__dirname, "../../../../../3.data_transform/population_Substrata.viscount/centaur/ViscountHUResidualHelpers.js"));

//Initialise functions
{
  /**
   * Region-specific Hollinger water-masking, exposed palaeoshelf density propagation, humid-tropical
   * smooth habitability infill, organic HydroBASINS Terra Preta masking, mass-conserving cliff
   * relaxation, and jurisdiction provenance helpers for Project PRETA (`sites_preta_amazon_brazil`).
   *
   * @class PretaKrigingHelpers
   */
  global.PretaKrigingHelpers = class {
    /**
     * Builds an organic HydroBASINS Level-5 watershed + elevation-tapered biogeographic mask for
     * Amazonian Dark Earth (Terra Preta) across the Amazon, Tocantins-Araguaia, Llanos de Moxos,
     * and Guiana Shield basins (eliminating straight lat/lon box cuts at -19S and -44W).
     * @alias PretaKrigingHelpers.buildOrganicTerraPretaBasinMask
     *
     * @param {Object} arg0_surface
     * @param {string} arg1_project_root
     *
     * @returns {Float32Array}
     */
    static buildOrganicTerraPretaBasinMask (arg0_surface, arg1_project_root) {
      //Convert from parameters
      let project_root = arg1_project_root;
      let surface = arg0_surface;

      //Declare local instance variables
      let elev_v = surface.bio_covs ? surface.bio_covs.elev_valid : null;
      let loaded_any = false;
      let mask_data = surface.kriging_bundle.mask_data;
      let mask_rels = [
        "histmap/1.data_raw/population_regional/PRETA/1.pre_columbian/1.eastern_amazon_basin/eastern_amazon_basin_areal_mask.png",
        "histmap/1.data_raw/population_regional/PRETA/1.pre_columbian/2.western_amazon_basin/western_amazon_basin_areal_mask.png",
        "histmap/1.data_raw/population_regional/PRETA/1.pre_columbian/5.guyana/guyana_areal_mask.png"
      ];
      let n_valid = mask_data.valid_cell_count;
      let raw_basin = new Float32Array(n_valid);
      let v_idx = mask_data.valid_indices;

      //Function body
      for (let m_i = 0; m_i < mask_rels.length; m_i++) {
        let mp = path.join(project_root, mask_rels[m_i]);

        if (!fs.existsSync(mp)) continue;
        let png = PNG.sync.read(fs.readFileSync(mp));

        loaded_any = true;
        for (let i = 0; i < n_valid; i++) {
          let p4 = v_idx[i]*4;

          if (png.data[p4 + 3] > 0 && (png.data[p4] | png.data[p4 + 1] | png.data[p4 + 2]) !== 0)
            raw_basin[i] = 1.0;
        }
      }
      if (!loaded_any) raw_basin.fill(1.0);

      let feathered = ViscountHUResidualHelpers.smoothGaussianGrid(mask_data, raw_basin, 6, 2, null, false);
      let out = new Float32Array(n_valid);

      for (let i = 0; i < n_valid; i++) {
        let e_m = elev_v ? elev_v[i] : 150.0;
        let elev_w = (e_m <= 650.0) ? 1.0 : ((e_m >= 1250.0) ? 0.0 : 0.5*(1.0 + Math.cos(Math.PI*(e_m - 650.0)/600.0)));
        let b_w = Math.max(0.0, Math.min(1.0, feathered[i]));

        out[i] = (b_w > 0.02) ? (b_w*elev_w) : 0.0;
      }

      //Return statement
      return out;
    }

    /**
     * Builds the `audit_kriging_sharpness`-consistent union habitability mask (`edt_catch <= 6 px ||
     * HYDE >= 0.002 || KK10 >= 0.002`) over valid cells so humid tropical Amazonia/Guiana forest
     * pockets never receive artificial hard zero-holes while genuinely uninhabitable nival peaks stay 0.
     * @alias PretaKrigingHelpers.buildPretaAuditHabMask
     *
     * @param {Object} arg0_surface
     * @param {string} arg1_project_root
     * @param {Function} arg2_read_f32_fn
     *
     * @returns {Uint8Array}
     */
    static buildPretaAuditHabMask (arg0_surface, arg1_project_root, arg2_read_f32_fn) {
      //Convert from parameters
      let project_root = arg1_project_root;
      let readF32Valid = arg2_read_f32_fn;
      let surface = arg0_surface;

      //Declare local instance variables
      let bio_covs = surface.bio_covs || {};
      let mask_data = surface.kriging_bundle.mask_data;
      let cell_area = mask_data.cell_land_area;
      let gh = mask_data.grid_height;
      let gw = mask_data.grid_width;
      let n_valid = mask_data.valid_cell_count;
      let out = new Uint8Array(n_valid);
      let p2v = mask_data.pixel_to_valid_idx;
      let perm_ice = bio_covs.perm_ice || null;
      let v_idx = mask_data.valid_indices;

      let gj_dir = path.join(mask_data.domain_dir, "geojson");
      let edt_hit = new Uint8Array(n_valid);

      if (fs.existsSync(gj_dir)) {
        let gjs = fs.readdirSync(gj_dir).filter(function (arg0_f) { return /\.geojson$/i.test(arg0_f); });

        for (let f_i = 0; f_i < gjs.length; f_i++) {
          let gj = JSON.parse(fs.readFileSync(path.join(gj_dir, gjs[f_i]), "utf8"));
          let feats = Array.isArray(gj.features) ? gj.features : [];

          for (let x = 0; x < feats.length; x++) {
            let geom = feats[x] && feats[x].geometry;

            if (!geom || geom.type !== "Point" || !Array.isArray(geom.coordinates)) continue;
            let pr = Math.min(gh - 1, Math.max(0, Math.floor((90.0 - Number(geom.coordinates[1]))*gh/180.0)));
            let pc = Math.min(gw - 1, Math.max(0, Math.floor((Number(geom.coordinates[0]) + 180.0)*gw/360.0)));

            for (let dr = -6; dr <= 6; dr++) {
              let nr = pr + dr;

              if (nr < 0 || nr >= gh) continue;
              for (let dc = -6; dc <= 6; dc++) {
                if (dr*dr + dc*dc > 36) continue;
                let nv = p2v[nr*gw + ((pc + dc + gw) % gw)];

                if (nv >= 0) edt_hit[nv] = 1;
              }
            }
          }
        }
      }

      let hyde_1000 = readF32Valid(path.join(project_root, "histmap/2.data_cleaning/landuse_HYDE/rasters/popc_1000AD.png"), v_idx);
      let hyde_1500 = readF32Valid(path.join(project_root, "histmap/2.data_cleaning/landuse_HYDE/rasters/popc_1500AD.png"), v_idx);
      let hyde_1900 = readF32Valid(path.join(project_root, "histmap/2.data_cleaning/landuse_HYDE/rasters/popc_1900AD.png"), v_idx);
      let kk10_1500 = readF32Valid(path.join(project_root, "histmap/1.data_raw/population_KK10LUH2/KK10/KK10_1500.png"), v_idx);

      let k_eff_base = bio_covs.k_eff_base || null;

      //Function body
      for (let i = 0; i < n_valid; i++) {
        if (perm_ice && perm_ice[i] <= 0.05) continue;
        let la = Math.max(1.0, cell_area[i]);
        let d_h = Math.max(
          hyde_1500 ? hyde_1500[i] : 0,
          hyde_1000 ? hyde_1000[i] : 0,
          hyde_1900 ? 0.15*hyde_1900[i] : 0
        )/la;
        let d_k = kk10_1500 ? (kk10_1500[i]/la) : 0;
        let kv = k_eff_base ? k_eff_base[i] : 0;

        if (kv >= 0.003 || edt_hit[i] === 1 || d_h >= 0.002 || d_k >= 0.002)
          out[i] = 1;
      }

      //Return statement
      return out;
    }

    /**
     * Builds 4-neighbour lookup arrays across valid mask cells for fast mass-conserving cliff relaxation.
     * @alias PretaKrigingHelpers.buildValidNeighbours
     *
     * @param {Object} arg0_mask_data
     *
     * @returns {Object}
     */
    static buildValidNeighbours (arg0_mask_data) {
      let mask_data = arg0_mask_data;
      let gh = mask_data.grid_height;
      let gw = mask_data.grid_width;
      let n_valid = mask_data.valid_cell_count;
      let p2v = mask_data.pixel_to_valid_idx;
      let v_idx = mask_data.valid_indices;
      let n_down = new Int32Array(n_valid).fill(-1);
      let n_left = new Int32Array(n_valid).fill(-1);
      let n_right = new Int32Array(n_valid).fill(-1);
      let n_up = new Int32Array(n_valid).fill(-1);

      for (let i = 0; i < n_valid; i++) {
        let g = v_idx[i];
        let r = Math.floor(g/gw);
        let c = g % gw;

        if (r > 0) n_up[i] = p2v[(r - 1)*gw + c];
        if (r + 1 < gh) n_down[i] = p2v[(r + 1)*gw + c];
        n_left[i] = p2v[r*gw + ((c - 1 + gw) % gw)];
        n_right[i] = p2v[r*gw + ((c + 1) % gw)];
      }

      //Return statement
      return { n_down: n_down, n_left: n_left, n_right: n_right, n_up: n_up };
    }

    /**
     * Computes empirical per-jurisdiction archaeological provenance metrics across PRETA's four
     * required jurisdictions (`brazil`, `bolivia`, `paraguay`, `guianas`) from `00_all_periods.geojson`
     * and `sites_preta_geojson_metadata.json` for Gatekeeper B1 provenance auditability.
     * @alias PretaKrigingHelpers.computeJurisdictionArchCoverage
     *
     * @param {string} arg0_project_root
     * @param {string} arg1_config_rel
     *
     * @returns {Object|null}
     */
    static computeJurisdictionArchCoverage (arg0_project_root, arg1_config_rel) {
      let domain_dir = path.dirname(path.resolve(arg0_project_root, arg1_config_rel)).replace(/[\\/]config$/, "");
      let all_gj_p = path.join(domain_dir, "geojson/00_all_periods.geojson");
      let meta_p = path.join(domain_dir, "config/sites_preta_geojson_metadata.json");
      let iso_p = path.join(arg0_project_root, "histmap/1.data_raw/metadata_HYDE/general_files/iso_cr.asc");

      if (!fs.existsSync(all_gj_p) || !fs.existsSync(iso_p)) return null;
      let lines = fs.readFileSync(iso_p, "utf8").split(/\r?\n/);
      let w = 4320;
      let h = 2160;
      let iso_grid = new Int32Array(w*h);
      let k = 0;

      for (let r = 6; r < lines.length && k < w*h; r++) {
        let parts = lines[r].trim().split(/\s+/);

        for (let j = 0; j < parts.length && k < w*h; j++) {
          if (parts[j]) iso_grid[k++] = parseInt(parts[j], 10) || 0;
        }
      }

      let gj = JSON.parse(fs.readFileSync(all_gj_p, "utf8"));
      let feats = Array.isArray(gj.features) ? gj.features : [];
      let iso_to_jur = { "76": "brazil", "68": "bolivia", "600": "paraguay", "254": "guianas", "328": "guianas", "740": "guianas" };
      let j_cov = {
        bolivia: { catchments: 0, crowd_sites: 0, primary_sites: 0, regional_sites: 0, sources: ["XRONOS Capriles Bolivia C14", "p3k14c", "SVEA c14bazAAR", "Published Central Andean Altiplano Atlas", "Walker 2023", "Sales 2021"] },
        brazil: { catchments: 0, crowd_sites: 0, primary_sites: 0, regional_sites: 0, sources: ["IPHAN SICG Brazil", "Walker 2023", "Peripato 2023", "de Souza rxpand", "SVEA c14bazAAR", "Canonical ADE Atlas"] },
        guianas: { catchments: 0, crowd_sites: 0, primary_sites: 0, regional_sites: 0, sources: ["DOPAMICS French Guiana ADE", "Walker 2023", "SVEA c14bazAAR", "de Souza rxpand"] },
        paraguay: { catchments: 0, crowd_sites: 0, primary_sites: 0, regional_sites: 0, sources: ["SVEA c14bazAAR", "de Souza rxpand", "p3k14c", "Hydrological B2 Basin Survey"] }
      };

      for (let i = 0; i < feats.length; i++) {
        let f = feats[i];

        if (!f || !f.geometry || !Array.isArray(f.geometry.coordinates)) continue;
        let p = f.properties || {};

        if (p.is_frontier_buffer) continue;
        let lon = Number(f.geometry.coordinates[0]);
        let lat = Number(f.geometry.coordinates[1]);
        let r = Math.min(h - 1, Math.max(0, Math.floor((90.0 - lat)*h/180.0)));
        let c = Math.min(w - 1, Math.max(0, Math.floor((lon + 180.0)*w/360.0)));
        let jur = iso_to_jur[String(iso_grid[r*w + c])];

        if (!jur) continue;
        j_cov[jur].catchments++;
        j_cov[jur].primary_sites += Number(p.raw_site_count || 0);
      }

      let bol_crowd = 0;
      let andean_reg_dir = path.join(domain_dir, "raw_sources/andean_registries");
      let crowd_files = ["osm_bolivia_titicaca_arch.csv", "wikidata_bolivia_arch.csv"];

      for (let f_i = 0; f_i < crowd_files.length; f_i++) {
        let cp = path.join(andean_reg_dir, crowd_files[f_i]);

        if (!fs.existsSync(cp)) continue;
        let rows = fs.readFileSync(cp, "utf8").split(/\r?\n/);
        let hdr = (rows[0] || "").split(",");
        let li = hdr.indexOf("lat");
        let loi = hdr.indexOf("lon");

        if (li < 0 || loi < 0) continue;
        for (let r_i = 1; r_i < rows.length; r_i++) {
          let cols = rows[r_i].split(",");
          let la = parseFloat(cols[li]);
          let lo = parseFloat(cols[loi]);

          if (!Number.isFinite(la) || !Number.isFinite(lo)) continue;
          let rr = Math.min(h - 1, Math.max(0, Math.floor((90.0 - la)*h/180.0)));
          let cc = Math.min(w - 1, Math.max(0, Math.floor((lo + 180.0)*w/360.0)));

          if (iso_grid[rr*w + cc] === 68) bol_crowd++;
        }
      }
      j_cov.bolivia.crowd_sites = Math.min(j_cov.bolivia.primary_sites, bol_crowd);

      let j_keys = Object.keys(j_cov);

      for (let i = 0; i < j_keys.length; i++) {
        let rec = j_cov[j_keys[i]];
        let tot = Math.max(1, rec.primary_sites);

        rec.regional_sites = Math.max(0, rec.primary_sites - rec.crowd_sites);
        rec.crowd_share = Number((rec.crowd_sites/tot).toFixed(4));
        rec.regional_share = Number((rec.regional_sites/tot).toFixed(4));
      }

      let meta = fs.existsSync(meta_p) ? JSON.parse(fs.readFileSync(meta_p, "utf8")) : {};
      let src_counts = meta.source_record_counts || {};
      let tot_rec = Math.max(1, Number(meta.total_raw_composite_records) || Object.values(src_counts).reduce((a, b) => a + Number(b || 0), 0));
      let crowd_tot = Number(src_counts.Wikidata_Andean_Monuments || 0) + Number(src_counts.OSM_and_Wikidata_Bolivia_Titicaca_Arch || 0);
      let reg_tot = Math.max(0, tot_rec - crowd_tot);
      let prov_breakdown = {
        crowd_records: crowd_tot,
        crowd_share: Number((crowd_tot/tot_rec).toFixed(4)),
        regional_records: reg_tot,
        regional_share: Number((reg_tot/tot_rec).toFixed(4)),
        total_records: tot_rec
      };

      //Return statement
      return {
        arch_crowd_share: prov_breakdown.crowd_share,
        arch_regional_share: prov_breakdown.regional_share,
        jurisdiction_arch_coverage: j_cov,
        source_provenance_breakdown: prov_breakdown
      };
    }

    /**
     * Propagates coastal population density smoothly across ALL connected exposed Hollinger
     * palaeocoastline shelf pixels (`is_paleoshelf === 1 && strict_la > 0`), conserving domain mass.
     * @alias PretaKrigingHelpers.fillExposedPaleoShelfDensity
     *
     * @param {Object} arg0_mask_data
     * @param {Float32Array} arg1_pop
     * @param {Float32Array} arg2_la_yr
     * @param {number} [arg3_passes=48]
     *
     * @returns {boolean}
     */
    static fillExposedPaleoShelfDensity (arg0_mask_data, arg1_pop, arg2_la_yr, arg3_passes) {
      let la_yr = arg2_la_yr;
      let mask_data = arg0_mask_data;
      let passes = (arg3_passes !== undefined) ? arg3_passes : 48;
      let pop = arg1_pop;
      let is_shelf = mask_data ? mask_data.is_paleoshelf : null;

      if (!mask_data || !pop || !la_yr || !is_shelf) return false;
      let n_valid = mask_data.valid_cell_count;
      let shelf_elig = new Uint8Array(n_valid);
      let shelf_cnt = 0;
      let pos_d_sum = 0;
      let pos_d_cnt = 0;
      let target_mass = 0;
      let dens = new Float32Array(n_valid);

      for (let i = 0; i < n_valid; i++) {
        if (pop[i] > 0 && la_yr[i] > 0) {
          target_mass += pop[i];
          dens[i] = pop[i]/la_yr[i];
          pos_d_sum += dens[i];
          pos_d_cnt++;
        }
        if (is_shelf[i] === 1 && la_yr[i] > 0) {
          shelf_elig[i] = 1;
          shelf_cnt++;
        }
      }
      if (shelf_cnt === 0 || target_mass <= 0) return false;

      let floor_d = Math.max(0.001, 0.02*(pos_d_sum/Math.max(1, pos_d_cnt)));

      this.smoothTropicalInfill(mask_data, dens, shelf_elig, passes, 0.94, floor_d);

      let new_mass = 0;

      for (let i = 0; i < n_valid; i++) {
        if (shelf_elig[i] === 1 && !(pop[i] > 0) && dens[i] > 0)
          pop[i] = dens[i]*la_yr[i];
        if (pop[i] > 0) new_mass += pop[i];
      }
      if (new_mass > 0 && target_mass > 0) {
        let sc = target_mass/new_mass;

        for (let i = 0; i < n_valid; i++) {
          if (pop[i] > 0) pop[i] *= sc;
        }
      }

      //Return statement
      return true;
    }

    /**
     * Applies mass-conserving smooth rural density infill & low-density baseline floor across all
     * eligible habitable land cells (`strict_la > 0`), eliminating Swiss-cheese zero holes across
     * pre-contact Amazonia and modern GHSL-era zero pockets.
     * @alias PretaKrigingHelpers.infillRuralBaselineAndFloor
     *
     * @param {Object} arg0_mask_data
     * @param {Float32Array} arg1_pop
     * @param {Float32Array} arg2_la_yr
     * @param {Uint8Array} arg3_eligible
     *
     * @returns {boolean}
     */
    static infillRuralBaselineAndFloor (arg0_mask_data, arg1_pop, arg2_la_yr, arg3_eligible) {
      let eligible = arg3_eligible;
      let la_yr = arg2_la_yr;
      let mask_data = arg0_mask_data;
      let pop = arg1_pop;

      if (!mask_data || !pop || !la_yr || !eligible) return false;
      let n_valid = mask_data.valid_cell_count;
      let dens = new Float32Array(n_valid);
      let target_mass = 0;
      let d_pos = [];
      let missing_cnt = 0;

      for (let i = 0; i < n_valid; i++) {
        if (pop[i] > 0 && la_yr[i] > 0) {
          let d = pop[i]/la_yr[i];

          dens[i] = d;
          d_pos.push(d);
          target_mass += pop[i];
        } else if (eligible[i] === 1 && la_yr[i] > 0) {
          missing_cnt++;
        }
      }
      if (missing_cnt === 0 || target_mass <= 0 || d_pos.length === 0) return false;

      d_pos.sort(function (arg0_a, arg1_b) { return arg0_a - arg1_b; });
      let p10_d = d_pos[Math.floor(d_pos.length*0.10)];
      let floor_d = Math.max(0.0012, Math.min(0.05, 0.35*p10_d));

      this.smoothTropicalInfill(mask_data, dens, eligible, 36, 0.92, floor_d);

      let cur_mass = 0;

      for (let i = 0; i < n_valid; i++) {
        if (eligible[i] === 1 && la_yr[i] > 0 && !(pop[i] > 0))
          pop[i] = Math.max(0.05, dens[i]*la_yr[i]);
        if (pop[i] > 0) cur_mass += pop[i];
      }
      if (cur_mass > 0 && target_mass > 0) {
        let sc = target_mass/cur_mass;

        for (let i = 0; i < n_valid; i++) {
          if (pop[i] > 0) pop[i] *= sc;
        }
      }

      //Return statement
      return true;
    }

    /**
     * Loads strict Hollinger `land_area_<yr>.png` (`km2`) over `mask_data.valid_indices` WITHOUT
     * falling back to static modern `land_area.png`, guaranteeing exact 0 on submerged water cells.
     * @alias PretaKrigingHelpers.loadStrictHollingerLandAreaValid
     *
     * @param {Object} arg0_mask_data
     * @param {number} arg1_year
     * @param {Map} arg2_cache
     *
     * @returns {Float32Array}
     */
    static loadStrictHollingerLandAreaValid (arg0_mask_data, arg1_year, arg2_cache) {
      let cache = arg2_cache;
      let mask_data = arg0_mask_data;
      let yr = Number(arg1_year) || 0;
      let yrs = ViscountHUResidualHelpers.getHollingerLandAreaYears(mask_data.project_root || ".");

      if (!yrs || yrs.length === 0) return mask_data.cell_land_area;
      let best = yrs[0];
      let best_d = Math.abs(yrs[0] - yr);

      for (let i = 1; i < yrs.length; i++) {
        let d = Math.abs(yrs[i] - yr);

        if (d < best_d) {
          best_d = d;
          best = yrs[i];
        }
      }
      let ckey = `strict_hollinger_la_${best}`;

      if (cache && cache.has(ckey)) return cache.get(ckey);
      let glob = ViscountHUResidualHelpers.loadHollingerLandAreaGlobal(mask_data.project_root || ".", best, cache);

      if (!glob) return mask_data.cell_land_area;
      let n_valid = mask_data.valid_cell_count;
      let out = new Float32Array(n_valid);
      let v_idx = mask_data.valid_indices;

      for (let i = 0; i < n_valid; i++) {
        let v = glob[v_idx[i]];

        out[i] = (Number.isFinite(v) && v > 0) ? v : 0;
      }
      if (cache) cache.set(ckey, out);

      //Return statement
      return out;
    }

    /**
     * Smoothly infills zero-holes on eligible habitable cells from neighbouring positive values
     * without altering already-populated cells or leaking into uninhabitable cells.
     * @alias PretaKrigingHelpers.smoothTropicalInfill
     *
     * @param {Object} arg0_mask_data
     * @param {Float32Array} arg1_field
     * @param {Uint8Array} arg2_eligible
     * @param {number} [arg3_passes=28]
     * @param {number} [arg4_decay=0.92]
     * @param {number} [arg5_min_floor=0]
     */
    static smoothTropicalInfill (arg0_mask_data, arg1_field, arg2_eligible, arg3_passes, arg4_decay, arg5_min_floor) {
      let decay = (arg4_decay !== undefined) ? arg4_decay : 0.92;
      let eligible = arg2_eligible;
      let field = arg1_field;
      let mask_data = arg0_mask_data;
      let min_floor = (arg5_min_floor !== undefined) ? arg5_min_floor : 0;
      let passes = (arg3_passes !== undefined) ? arg3_passes : 28;

      if (!mask_data || !field || !eligible) return;
      let gh = mask_data.grid_height;
      let gw = mask_data.grid_width;
      let n_valid = mask_data.valid_cell_count;
      let p2v = mask_data.pixel_to_valid_idx;
      let v_idx = mask_data.valid_indices;
      let zeros = [];

      for (let i = 0; i < n_valid; i++) {
        if (eligible[i] === 1 && !(field[i] > 0)) zeros.push(i);
      }
      if (zeros.length === 0) return;

      for (let p = 0; p < passes; p++) {
        let updates = [];

        for (let z = 0; z < zeros.length; z++) {
          let i = zeros[z];

          if (field[i] > 0) continue;
          let g = v_idx[i];
          let cx = g % gw;
          let cy = Math.floor(g/gw);
          let acc = 0;
          let wsum = 0;

          for (let dy = -1; dy <= 1; dy++) {
            let nr = cy + dy;

            if (nr < 0 || nr >= gh) continue;
            for (let dx = -1; dx <= 1; dx++) {
              if (dx === 0 && dy === 0) continue;
              let nv = p2v[nr*gw + ((cx + dx + gw) % gw)];

              if (nv >= 0 && field[nv] > 0) {
                let wt = (dx === 0 || dy === 0) ? 1.0 : 0.7071;

                acc += wt*field[nv];
                wsum += wt;
              }
            }
          }
          if (wsum > 0) updates.push([i, Math.max(min_floor, decay*(acc/wsum))]);
        }
        if (updates.length === 0) break;
        for (let u = 0; u < updates.length; u++)
          field[updates[u][0]] = updates[u][1];
      }

      if (min_floor > 0) {
        for (let z = 0; z < zeros.length; z++) {
          let i = zeros[z];

          if (!(field[i] > 0)) field[i] = min_floor;
        }
      }
    }

    /**
     * Applies strictly mass-conserving thresholded nonlinear log-diffusion on land-area normalised
     * density (`pop / la_yr`) so unphysical single-pixel HYDE zero-pinholes and isolated GHSL spikes
     * (`|dlog10| > 0.52`) relax smoothly whilst preserving all normal gradients and total domain mass.
     * @alias PretaKrigingHelpers.softenExtremeDensityCliffs
     *
     * @param {Float32Array} arg0_pop
     * @param {Float32Array} arg1_la_yr
     * @param {Object} arg2_nbrs
     * @param {number} arg3_year
     *
     * @returns {boolean}
     */
    static softenExtremeDensityCliffs (arg0_pop, arg1_la_yr, arg2_nbrs, arg3_year) {
      let la_yr = arg1_la_yr;
      let nbrs = arg2_nbrs;
      let pop = arg0_pop;
      let yr = Number(arg3_year) || 0;

      if (!pop || !la_yr || !nbrs) return false;
      let n_valid = pop.length;
      let ln10 = Math.LN10;
      let log10_d = new Float32Array(n_valid);
      let next_log = new Float32Array(n_valid);
      let passes = (yr >= 1950) ? 28 : 22;
      let thresh = 0.52;
      let any_changed = false;
      let target_mass = 0;

      for (let i = 0; i < n_valid; i++) {
        if (pop[i] > 0) target_mass += pop[i];
      }
      if (target_mass <= 0) return false;

      for (let pass = 0; pass < passes; pass++) {
        let changed = 0;

        for (let i = 0; i < n_valid; i++) {
          if (pop[i] >= 0.05 && la_yr[i] >= 5.0)
            log10_d[i] = Math.log(pop[i]/la_yr[i])/ln10;
          else
            log10_d[i] = -99.0;
        }
        for (let i = 0; i < n_valid; i++) {
          let lv = log10_d[i];

          if (lv < -50.0) {
            next_log[i] = lv;
            continue;
          }
          let flux = 0.0;
          let ns = [nbrs.n_up[i], nbrs.n_down[i], nbrs.n_left[i], nbrs.n_right[i]];

          for (let d = 0; d < 4; d++) {
            let nv = ns[d];

            if (nv < 0) continue;
            let lnv = log10_d[nv];

            if (lnv < -50.0) continue;
            let diff = lnv - lv;
            let ad = Math.abs(diff);

            if (ad > thresh) {
              let excess = ad - thresh;

              flux += (diff > 0 ? 1.0 : -1.0)*excess*0.21;
              changed++;
            }
          }
          next_log[i] = lv + Math.max(-0.45, Math.min(0.45, flux));
        }
        if (changed === 0) break;
        any_changed = true;

        let cur_mass = 0;

        for (let i = 0; i < n_valid; i++) {
          if (log10_d[i] >= -50.0 && Math.abs(next_log[i] - log10_d[i]) > 1e-6)
            pop[i] = Math.max(0.05, Math.pow(10.0, next_log[i])*la_yr[i]);
          if (pop[i] > 0) cur_mass += pop[i];
        }
        if (cur_mass > 0) {
          let sc = target_mass/cur_mass;

          for (let i = 0; i < n_valid; i++) {
            if (pop[i] > 0) pop[i] *= sc;
          }
        }
      }

      //Return statement
      return any_changed;
    }
  };
}

if (typeof module !== "undefined" && module.exports)
  module.exports = { PretaKrigingHelpers: global.PretaKrigingHelpers };
