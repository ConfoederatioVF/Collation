//Import modules
let fs = require("fs");
let path = require("path");
let { PNG } = require("pngjs");
let { MagneticPolarisFrontierHarmoniser } = require(path.join(__dirname, "MagneticPolarisFrontierHarmoniser.js"));
let { MagneticSubadminDasymetric } = require(path.join(__dirname, "MagneticSubadminDasymetric.js"));
let { ViscountHUResidualKriging } = require(path.resolve(__dirname, "../../../../../3.data_transform/population_Substrata.viscount/centaur/ViscountHUResidualKriging.js"));
let { ViscountMaternKriging } = require(path.resolve(__dirname, "../../../../../3.data_transform/population_Substrata.viscount/ViscountMaternKriging.js"));
let { ViscountRuralSuitability } = require(path.resolve(__dirname, "../../../../../3.data_transform/population_Substrata.viscount/ViscountRuralSuitability.js"));

//Initialise functions
{
  /**
   * Executes POLARIS-grade Non-Stationary Matérn (`nu = 3/2`) Multi-Repository Archaeological Residual Kriging
   * across Europe (excl. POLARIS core), Greenland and North Atlantic Islands (`MAGNETIC`) and
   * synthesises all 128 HYDE benchmark rural suitability GeoPNGs (`-10000` to `2025 AD`).
   *
   * @class MagneticKrigingRunner
   */
  global.MagneticKrigingRunner = class {
    static CONFIG_REL = "histmap/1.data_raw/population_regional/MAGNETIC/_shared/sites_magnetic_europe/config/sites_magnetic_europe.json5";
    static PROJECT_ROOT = path.resolve(__dirname, "../../../../../..");

    /**
     * Secondary urban-core cap preventing modern European metropolitan footprints (London, Paris,
     * Ruhr, Randstad, Milan, Madrid, Berlin, Athens, Istanbul) from backprojecting onto pre-industrial surfaces.
     * @alias MagneticKrigingRunner.capEuropeanMetroUrbanCores
     *
     * @param {Object} arg0_mask_data
     * @param {Float32Array} arg1_field
     * @param {Float32Array} arg2_uopp_valid
     * @param {number} [arg3_max_mult=0.92]
     */
    static capEuropeanMetroUrbanCores (arg0_mask_data, arg1_field, arg2_uopp_valid, arg3_max_mult) {
      //Convert from parameters
      let mask_data = arg0_mask_data;
      let field = arg1_field;
      let uopp_valid = arg2_uopp_valid;
      let max_mult = (arg3_max_mult !== undefined) ? arg3_max_mult : 0.92;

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
        if (field[i] > 0 && uopp_valid[i] <= 3.8) rural_wide[i] = field[i];

      let wide_mean = ViscountRuralSuitability.smoothPositiveFieldOnGrid(mask_data, rural_wide, 12);

      for (let i = 0; i < n_valid; i++) {
        if (field[i] <= 0 || uopp_valid[i] <= 8.0) continue;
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
     * Executes full Matérn kriging + 128-year dasymetric residual raster synthesis for MAGNETIC.
     * @alias MagneticKrigingRunner.run
     *
     * @returns {Object}
     */
    static run () {
      let t0 = Date.now();
      let domain = ViscountMaternKriging.A_loadDomainConfigAndSites(this.CONFIG_REL, { project_root: this.PROJECT_ROOT });
      let obs = ViscountMaternKriging.B_computeEmpiricalBayesIntensities(domain);
      let krig = ViscountMaternKriging.C_fitTwoScaleNonStationaryMatern(obs);
      let surface = ViscountMaternKriging.E_fitCarryCapacityResidualSurface(krig);

      let bio_covs = surface.bio_covs;
      let mask_data = surface.kriging_bundle.mask_data;
      let strict_hab = (bio_covs && bio_covs.hab_mask) ? bio_covs.hab_mask : null;

      surface.strict_hab_mask = strict_hab;
      if (strict_hab && domain && Array.isArray(domain.obs_list)) {
        let gh = mask_data.grid_height || 2160;
        let gw = mask_data.grid_width || 4320;
        let readF32 = (arg0_rel) => {
          let p_abs = path.join(this.PROJECT_ROOT, arg0_rel);
          if (!fs.existsSync(p_abs)) return null;
          let d = PNG.sync.read(fs.readFileSync(p_abs)).data;
          let out = new Float32Array(gw*gh);
          for (let k = 0; k < gw*gh; k++) {
            let v = d.readFloatBE(k*4);
            if (Number.isFinite(v) && v > 0) out[k] = v;
          }
          return out;
        };
        let p15 = readF32("histmap/2.data_cleaning/landuse_HYDE/rasters/popc_1500AD.png");
        let p10 = readF32("histmap/2.data_cleaning/landuse_HYDE/rasters/popc_1000AD.png");
        let p19 = readF32("histmap/2.data_cleaning/landuse_HYDE/rasters/popc_1900AD.png");
        let kk10 = readF32("histmap/1.data_raw/population_KK10LUH2/KK10/KK10_1500.png");
        let obs_rc = domain.obs_list.map((o) => [
          Math.min(gh - 1, Math.max(0, Math.floor((90.0 - o.lat)*gh/180.0))),
          Math.min(gw - 1, Math.max(0, Math.floor((o.lon + 180.0)*gw/360.0)))
        ]);
        let v_idx = mask_data.valid_indices;
        let cla_arr = mask_data.cell_land_area;
        for (let x = 0; x < strict_hab.length; x++) {
          if (strict_hab[x] === 0) continue;
          let gi = v_idx[x];
          let cla = Math.max(1.0, cla_arr[x]);
          let dh = Math.max(p15 ? p15[gi] : 0, p10 ? p10[gi] : 0, p19 ? 0.15*p19[gi] : 0)/cla;
          let dk = kk10 ? (kk10[gi]/cla) : 0;
          if (dh >= 0.002 || dk >= 0.002) continue;
          let cr = Math.floor(gi/gw);
          let cc = gi % gw;
          let min_d2 = 1e9;
          for (let k = 0; k < obs_rc.length; k++) {
            let dr = cr - obs_rc[k][0];
            if (Math.abs(dr) > 6) continue;
            let dc = cc - obs_rc[k][1];
            let d2 = dr*dr + dc*dc;
            if (d2 < min_d2) min_d2 = d2;
            if (min_d2 <= 36.0) break;
          }
          if (min_d2 > 36.0) strict_hab[x] = 0;
        }
      }

      let uopp_valid = (bio_covs && bio_covs.uopp_valid) ? bio_covs.uopp_valid : null;
      let field_keys = Object.keys(surface.fields || {});

      for (let i = 0; i < field_keys.length; i++) {
        let f_arr = surface.fields[field_keys[i]];

        if (!f_arr) continue;
        if (uopp_valid)
          this.capEuropeanMetroUrbanCores(mask_data, f_arr, uopp_valid, 0.92);
        if (strict_hab) {
          for (let x = 0; x < f_arr.length; x++) {
            if (strict_hab[x] === 0) f_arr[x] = 0;
          }
        }
      }

      let raster_meta = ViscountHUResidualKriging.generateAllBenchmarkPopulationRasters(surface, { is_polynesia: false });
      if (surface.hab_cache && typeof surface.hab_cache.clear === "function") surface.hab_cache.clear();
      let subadmin_meta = MagneticSubadminDasymetric.applyAllYears(surface, { project_root: this.PROJECT_ROOT });
      let frontier_meta = MagneticPolarisFrontierHarmoniser.harmoniseAllRasters(surface, { project_root: this.PROJECT_ROOT });
      let diag = ViscountMaternKriging.F_exportBenchmarkRastersAndDiagnostics(surface);

      //Propagate provenance breakdown, unique domestic site sum & subadmin HGIS audit into kriging_diagnostics.json
      let meta_p = path.join(__dirname, "config/sites_magnetic_europe_geojson_metadata.json");
      let diag_p = path.join(__dirname, "config/kriging_diagnostics.json");
      if (fs.existsSync(meta_p) && fs.existsSync(diag_p)) {
        let meta = JSON.parse(fs.readFileSync(meta_p, "utf8"));
        let diag_disk = JSON.parse(fs.readFileSync(diag_p, "utf8"));
        let spb = Object.assign({}, meta.source_provenance_breakdown || {});
        let tot_spb = 0;
        let reg_spb = 0;
        let crowd_spb = 0;
        for (let k of Object.keys(spb)) {
          let e = spb[k];
          if (!e || typeof e !== "object") continue;
          let c = Number(e.count) || 0;
          let t = String(e.source_tier || "");
          tot_spb += c;
          if (t.includes("crowd") || t.includes("osm") || t.includes("wikidata")) crowd_spb += c;
          else reg_spb += c;
        }
        if (spb.crowd_share === undefined && tot_spb > 0) spb.crowd_share = Number((crowd_spb/tot_spb).toFixed(4));
        if (spb.regional_share === undefined && tot_spb > 0) spb.regional_share = Number((reg_spb/tot_spb).toFixed(4));

        let jac = {};
        let raw_jac = meta.jurisdiction_arch_coverage || {};
        for (let j of Object.keys(raw_jac)) {
          let v = Object.assign({}, raw_jac[j]);
          if (v.regional_sites === undefined)
            v.regional_sites = (Number(v.regional_register_sites) || 0) + (Number(v.monograph_sites) || 0);
          jac[j] = v;
        }

        diag_disk.arch_crowd_share = spb.crowd_share;
        diag_disk.arch_regional_share = spb.regional_share;
        diag_disk.source_provenance_breakdown = spb;
        diag_disk.jurisdiction_arch_coverage = jac;
        diag_disk.domestic_site_count_unique_sum = meta.domestic_site_count_unique_sum;
        diag_disk.subadmin_hgis_mass_conservation = subadmin_meta;
        fs.writeFileSync(diag_p, JSON.stringify(diag_disk, null, 2));
      }

      //Return statement
      return {
        diag: diag,
        elapsed_seconds: Number(((Date.now() - t0)/1000).toFixed(2)),
        frontier_meta: frontier_meta,
        raster_meta: raster_meta,
        subadmin_meta: subadmin_meta
      };
    }
  };
}

if (require.main === module) {
  let res = global.MagneticKrigingRunner.run();

  console.log(JSON.stringify({
    elapsed_seconds: res.elapsed_seconds,
    generated_years: res.raster_meta.generated_years,
    tau1_dimensionless: res.diag.tau1_dimensionless,
    tau2_dimensionless: res.diag.tau2_dimensionless,
    valid_cells: res.diag.valid_cells,
    wls_covariates_active: res.diag.wls_covariates_active
  }, null, 2));
}
