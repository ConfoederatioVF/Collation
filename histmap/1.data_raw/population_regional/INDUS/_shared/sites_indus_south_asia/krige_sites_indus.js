//Import modules
let fs = require("fs");
let path = require("path");
let { PNG } = require("pngjs");
let { ViscountHUResidualKriging } = require(path.resolve(__dirname, "../../../../../3.data_transform/population_Substrata.viscount/centaur/ViscountHUResidualKriging.js"));
let { ViscountMaternKriging } = require(path.resolve(__dirname, "../../../../../3.data_transform/population_Substrata.viscount/ViscountMaternKriging.js"));
let { ViscountRuralSuitability } = require(path.resolve(__dirname, "../../../../../3.data_transform/population_Substrata.viscount/ViscountRuralSuitability.js"));

//Initialise functions
{
  /**
   * Executes POLARIS-grade Non-Stationary Matérn (`nu = 3/2`) Multi-Repository Archaeological Residual Kriging
   * across South Asia (`INDUS`: India, Pakistan, Bangladesh, Sri Lanka, Nepal, Bhutan and Maldives) and
   * synthesises all 128 HYDE benchmark rural suitability GeoPNGs (`-10000` to `2025 AD`).
   *
   * @class IndusKrigingRunner
   */
  global.IndusKrigingRunner = class {
    static CONFIG_REL = "histmap/1.data_raw/population_regional/INDUS/_shared/sites_indus_south_asia/config/sites_indus_south_asia.json5";
    static PROJECT_ROOT = path.resolve(__dirname, "../../../../../..");

    /**
     * Secondary urban-core cap for wide South Asian alluvial megacity belts (Delhi-NCR, Mumbai,
     * Kolkata, Dhaka, Karachi, Lahore, Chennai, Bengaluru, Hyderabad) whose footprint exceeds 7 px.
     * @alias IndusKrigingRunner.capMegaDeltaUrbanCores
     *
     * @param {Object} arg0_mask_data
     * @param {Float32Array} arg1_field
     * @param {Float32Array} arg2_uopp_valid
     * @param {number} [arg3_max_mult=0.88]
     */
    static capMegaDeltaUrbanCores (arg0_mask_data, arg1_field, arg2_uopp_valid, arg3_max_mult) {
      //Convert from parameters
      let mask_data = arg0_mask_data;
      let field = arg1_field;
      let uopp_valid = arg2_uopp_valid;
      let max_mult = (arg3_max_mult !== undefined) ? arg3_max_mult : 0.88;

      //Guard clauses
      if (!mask_data || !field || !uopp_valid) return;

      //Declare local instance variables
      let grid_h = mask_data.grid_height;
      let grid_w = mask_data.grid_width;
      let n_valid = mask_data.valid_cell_count;
      let p2v = mask_data.pixel_to_valid_idx;
      let rural_wide = new Float32Array(n_valid);
      let v_idx = mask_data.valid_indices;

      //Function body
      for (let i = 0; i < n_valid; i++)
        if (field[i] > 0 && uopp_valid[i] <= 15.0) rural_wide[i] = field[i];

      let wide_mean = ViscountRuralSuitability.smoothPositiveFieldOnGrid(mask_data, rural_wide, 12);

      for (let i = 0; i < n_valid; i++) {
        if (field[i] <= 0 || uopp_valid[i] <= 20.0) continue;
        let ref_val = wide_mean[i];

        if (ref_val <= 0) {
          let gidx = v_idx[i];
          let cx = gidx % grid_w;
          let cy = Math.floor(gidx/grid_w);
          let acc = 0;
          let cnt = 0;

          for (let dy = -16; dy <= 16; dy += 2) {
            let ny = cy + dy;

            if (ny < 0 || ny >= grid_h) continue;
            for (let dx = -16; dx <= 16; dx += 2) {
              let nv = p2v[ny*grid_w + ((cx + dx + grid_w) % grid_w)];

              if (nv >= 0 && field[nv] > 0 && uopp_valid[nv] <= 6.0) {
                acc += field[nv];
                cnt++;
              }
            }
          }
          if (cnt > 0) ref_val = acc/cnt;
        }
        if (ref_val > 0 && field[i] > ref_val*max_mult)
          field[i] = ref_val*max_mult;
      }
    }

    /**
     * Restricts static HYDE `land_area.png` fallback (`has_hollinger_ever === 0`) strictly to isolated
     * unresolved ocean micro-islands by marking Hollinger `v < 0` permanent glaciers and continental
     * lakes/lagoons adjacent to Hollinger land as `has_hollinger_ever = 1` so `loadHollingerLandAreaForYear()`
     * returns `0` rather than populating glaciers and inland lakes.
     * @alias IndusKrigingRunner.restrictStaticHollingerFallbackToMicroIslands
     *
     * @param {Object} arg0_mask_data
     * @param {string} arg1_project_root
     *
     * @returns {{ glaciers_masked: number, inland_water_masked: number, micro_islands_kept: number }}
     */
    static restrictStaticHollingerFallbackToMicroIslands (arg0_mask_data, arg1_project_root) {
      //Convert from parameters
      let mask_data = arg0_mask_data;
      let project_root = path.resolve(arg1_project_root || ".");

      //Guard clauses
      if (!mask_data || !mask_data.has_hollinger_ever || !mask_data.valid_indices)
        return { glaciers_masked: 0, inland_water_masked: 0, micro_islands_kept: 0 };

      //Declare local instance variables
      let glaciers_masked = 0;
      let grid_h = mask_data.grid_height;
      let grid_w = mask_data.grid_width;
      let has_ever = mask_data.has_hollinger_ever;
      let hmax_path = path.join(project_root, "histmap/3.data_transform/population_Substrata.viscount/config/hollinger_max_la.png");
      let hollinger_dir = path.join(project_root, "histmap/1.data_raw/landuse_Hollinger/landarea/3.rasters");
      let inland_water_masked = 0;
      let micro_islands_kept = 0;
      let n_valid = mask_data.valid_cell_count;
      let probe_years = [1500, 1900, 2026];
      let probe_grids = [];
      let total_px = grid_w*grid_h;
      let v_idx = mask_data.valid_indices;

      //Function body
      for (let i = 0; i < probe_years.length; i++) {
        let fp = path.join(hollinger_dir, `land_area_${probe_years[i]}.png`);

        if (!fs.existsSync(fp)) continue;
        let png = PNG.sync.read(fs.readFileSync(fp));
        let dv = new DataView(png.data.buffer, png.data.byteOffset, png.data.byteLength);
        let arr = new Float32Array(total_px);

        for (let x = 0; x < total_px; x++) arr[x] = dv.getFloat32(x*4, false);
        probe_grids.push(arr);
      }

      let hmax_grid = null;

      if (fs.existsSync(hmax_path)) {
        let pm_png = PNG.sync.read(fs.readFileSync(hmax_path));
        let pm_dv = new DataView(pm_png.data.buffer, pm_png.data.byteOffset, pm_png.data.byteLength);

        hmax_grid = new Float32Array(total_px);
        for (let x = 0; x < total_px; x++) {
          let p4 = x*4;

          if ((pm_png.data[p4] | pm_png.data[p4 + 1] | pm_png.data[p4 + 2] | pm_png.data[p4 + 3]) === 0) continue;
          let v = pm_dv.getFloat32(p4, false);

          if (Number.isFinite(v) && v > 0) hmax_grid[x] = v;
        }
      }

      for (let i = 0; i < n_valid; i++) {
        if (has_ever[i] !== 0) continue;
        let g = v_idx[i];
        let is_glacier = false;

        for (let x = 0; x < probe_grids.length; x++) {
          let v = probe_grids[x][g];

          if (Number.isFinite(v) && v < 0) {
            is_glacier = true;
            break;
          }
        }
        if (is_glacier) {
          has_ever[i] = 1;
          glaciers_masked++;
          continue;
        }

        let adj_land = false;
        let cy = Math.floor(g/grid_w);
        let cx = g % grid_w;

        if (hmax_grid) {
          for (let dy = -1; dy <= 1 && !adj_land; dy++) {
            let ny = cy + dy;

            if (ny < 0 || ny >= grid_h) continue;
            for (let dx = -1; dx <= 1; dx++) {
              if (dx === 0 && dy === 0) continue;
              let ng = ny*grid_w + ((cx + dx + grid_w) % grid_w);

              if (hmax_grid[ng] > 0) {
                adj_land = true;
                break;
              }
            }
          }
        }
        if (adj_land) {
          has_ever[i] = 1;
          inland_water_masked++;
        } else {
          micro_islands_kept++;
        }
      }

      //Return statement
      return {
        glaciers_masked: glaciers_masked,
        inland_water_masked: inland_water_masked,
        micro_islands_kept: micro_islands_kept
      };
    }

    /**
     * Executes full Matérn kriging + 128-year dasymetric residual raster synthesis for INDUS.
     * @alias IndusKrigingRunner.run
     *
     * @returns {Object}
     */
    static run () {
      let t0 = Date.now();
      let domain = ViscountMaternKriging.A_loadDomainConfigAndSites(this.CONFIG_REL, { project_root: this.PROJECT_ROOT });
      let fallback_stats = this.restrictStaticHollingerFallbackToMicroIslands(domain.mask_data, this.PROJECT_ROOT);
      let obs = ViscountMaternKriging.B_computeEmpiricalBayesIntensities(domain);
      let krig = ViscountMaternKriging.C_fitTwoScaleNonStationaryMatern(obs);
      let surface = ViscountMaternKriging.E_fitCarryCapacityResidualSurface(krig);

      let bio_covs = surface.bio_covs;
      let mask_data = surface.kriging_bundle.mask_data;
      let strict_hab = (bio_covs && bio_covs.hab_mask) ? bio_covs.hab_mask : null;

      surface.strict_hab_mask = strict_hab;

      let uopp_valid = (bio_covs && bio_covs.uopp_valid) ? bio_covs.uopp_valid : null;
      let field_keys = Object.keys(surface.fields || {});

      for (let i = 0; i < field_keys.length; i++) {
        let f_arr = surface.fields[field_keys[i]];

        if (!f_arr) continue;
        if (uopp_valid)
          this.capMegaDeltaUrbanCores(mask_data, f_arr, uopp_valid, 0.88);
        if (strict_hab) {
          for (let x = 0; x < f_arr.length; x++) {
            if (strict_hab[x] === 0) f_arr[x] = 0;
          }
        }
      }

      let diag = ViscountMaternKriging.F_exportBenchmarkRastersAndDiagnostics(surface);
      let raster_meta = ViscountHUResidualKriging.generateAllBenchmarkPopulationRasters(surface, { is_polynesia: false });

      //Return statement
      return {
        diag: diag,
        elapsed_seconds: Number(((Date.now() - t0)/1000).toFixed(2)),
        fallback_stats: fallback_stats,
        raster_meta: raster_meta
      };
    }
  };
}

if (require.main === module) {
  let res = global.IndusKrigingRunner.run();

  console.log(JSON.stringify({
    elapsed_seconds: res.elapsed_seconds,
    fallback_stats: res.fallback_stats,
    generated_years: res.raster_meta.generated_years,
    tau1_dimensionless: res.diag.tau1_dimensionless,
    tau2_dimensionless: res.diag.tau2_dimensionless,
    valid_cells: res.diag.valid_cells,
    wls_covariates_active: res.diag.wls_covariates_active
  }, null, 2));
}
