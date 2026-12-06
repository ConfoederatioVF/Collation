//Import modules
let fs = require("fs");
let path = require("path");
let { PNG } = require("pngjs");
let { PretaKrigingHelpers } = require(path.join(__dirname, "PretaKrigingHelpers.js"));
let { ViscountHUResidualHelpers } = require(path.resolve(__dirname, "../../../../../3.data_transform/population_Substrata.viscount/centaur/ViscountHUResidualHelpers.js"));
let { ViscountHUResidualKriging } = require(path.resolve(__dirname, "../../../../../3.data_transform/population_Substrata.viscount/centaur/ViscountHUResidualKriging.js"));
let { ViscountMaternKriging } = require(path.resolve(__dirname, "../../../../../3.data_transform/population_Substrata.viscount/ViscountMaternKriging.js"));
let { ViscountRuralSuitability } = require(path.resolve(__dirname, "../../../../../3.data_transform/population_Substrata.viscount/ViscountRuralSuitability.js"));
let { ViscountUrbanMask } = require(path.resolve(__dirname, "../../../../../3.data_transform/population_Substrata.viscount/ViscountUrbanMask.js"));

//Initialise functions
{
  /**
   * Executes POLARIS-grade Non-Stationary Matérn (`nu = 3/2`) Multi-Repository Archaeological + Terra Preta (ADE)
   * Residual Kriging across Operation Viscount Project PRETA (`sites_preta_amazon_brazil`) and synthesises all 129
   * HYDE benchmark rural suitability GeoPNGs (`-10000` to `2026 AD`).
   *
   * Explicitly couples the dedicated kriged Terra Preta (`09_terra_preta_ade_anthrosol`) anthropogenic dark-earth
   * density surface into pre-Columbian and early-contact Amazonian & Guianese horizons (`-4000` to `1650 AD`),
   * propagates Hollinger palaeocoastline shelf densities (`-10000` to `0`), infills humid-tropical & GHSL-era
   * rural zero-holes smoothly, enforces strict zeroing on submerged Hollinger water cells (`land_area <= 0`),
   * and maintains mass-conserving cliff relaxation.
   *
   * @class PretaKrigingRunner
   */
  global.PretaKrigingRunner = class {
    static CONFIG_REL = "histmap/1.data_raw/population_regional/PRETA/_shared/sites_preta_amazon_brazil/config/sites_preta_amazon_brazil.json5";
    static PROJECT_ROOT = path.resolve(__dirname, "../../../../../..");

    /**
     * Computes empirical Amazonian Dark Earth (Terra Preta) coupling weight for a given historical year.
     * Peaks at 0.38 during 700-1542 AD in the Amazon/Guianas biome and tapers smoothly to 0 after 1750 AD.
     * @alias PretaKrigingRunner.getTerraPretaBlendWeight
     *
     * @param {number} arg0_year
     *
     * @returns {number}
     */
    static getTerraPretaBlendWeight (arg0_year) {
      let yr = Number(arg0_year);

      if (yr < -5000 || yr > 1750) return 0.0;
      if (yr < -1000) return 0.14*(yr + 5000)/4000;
      if (yr < 1000) return 0.14 + 0.24*(yr + 1000)/2000;
      if (yr <= 1550) return 0.38;

      //Return statement
      return 0.38*Math.max(0, (1750 - yr)/200);
    }

    /**
     * Reads a Big-Endian float32 RGBA GeoPNG over valid mask indices.
     * @alias PretaKrigingRunner.readFloatRasterValid
     *
     * @param {string} arg0_abs_path
     * @param {Int32Array} arg1_valid_indices
     *
     * @returns {Float32Array|null}
     */
    static readFloatRasterValid (arg0_abs_path, arg1_valid_indices) {
      let abs_path = arg0_abs_path;
      let valid_indices = arg1_valid_indices;

      if (!fs.existsSync(abs_path)) return null;
      let buf = Buffer.from(PNG.sync.read(fs.readFileSync(abs_path)).data);
      let out = new Float32Array(valid_indices.length);

      for (let i = 0; i < valid_indices.length; i++) {
        let p4 = valid_indices[i]*4;
        if ((buf[p4] | buf[p4 + 1] | buf[p4 + 2] | buf[p4 + 3]) === 0) continue;
        let v = buf.readFloatBE(p4);

        out[i] = (Number.isFinite(v) && v > 0) ? v : 0;
      }

      //Return statement
      return out;
    }

    /**
     * Computes normalised chronological Terra Preta (ADE) anthropogenic population multiplier schedule (`0..1`).
     * @alias PretaKrigingRunner.getTerraPretaEpochFactor
     *
     * @param {number} arg0_year
     *
     * @returns {number}
     */
    static getTerraPretaEpochFactor (arg0_year) {
      let yr = Number(arg0_year);

      if (yr <= -3000 || yr >= 1750) return 0.0;
      if (yr < -500) return 0.35*(yr + 3000)/2500;
      if (yr < 500) return 0.35 + 0.50*(yr + 500)/1000;
      if (yr < 900) return 0.85 + 0.15*(yr - 500)/400;
      if (yr <= 1550) return 1.00;

      //Return statement
      return Math.max(0.0, (1750 - yr)/200);
    }

    /**
     * Computes smooth C1-continuous normalised Terra Preta (ADE) anthropogenic intensity index (`0..2.0`)
     * over valid pixels from the already organically masked `09_terra_preta_ade_anthrosol` surface.
     * @alias PretaKrigingRunner.computeTerraPretaIntensityIndex
     *
     * @param {Float32Array} arg0_tp_field
     *
     * @returns {Float32Array}
     */
    static computeTerraPretaIntensityIndex (arg0_tp_field) {
      let tp = arg0_tp_field;
      let out = new Float32Array(tp ? tp.length : 0);

      if (!tp || tp.length === 0) return out;
      let pos = [];

      for (let i = 0; i < tp.length; i++) {
        if (tp[i] > 1e-4) pos.push(tp[i]);
      }
      if (pos.length === 0) return out;
      pos.sort(function (arg0_a, arg1_b) { return arg0_a - arg1_b; });
      let p90 = Math.max(1e-4, pos[Math.min(pos.length - 1, Math.floor(pos.length*0.90))]);

      for (let i = 0; i < tp.length; i++) {
        if (tp[i] > 1e-4) {
          let rel = tp[i]/p90;

          out[i] = Math.min(2.0, Math.pow(rel, 0.72));
        }
      }

      //Return statement
      return out;
    }

    /**
     * Step B: Synthesises all 129 HYDE benchmark population rasters (`2.population_rasters/popc_<yr>.png`)
     * via `ViscountHUResidualKriging`, followed by Terra Preta ADE coupling, Hollinger `-10000..0`
     * exposed palaeoshelf density propagation, humid-tropical & GHSL rural baseline infill,
     * mass-conserving cliff relaxation, and strict zeroing on submerged Hollinger water cells.
     * @alias PretaKrigingRunner.B_generatePopulationRasters
     *
     * @param {Object} arg0_surface_bundle
     *
     * @returns {Object}
     */
    static B_generatePopulationRasters (arg0_surface_bundle) {
      let surface = arg0_surface_bundle;
      let rk_cfg = (surface && surface.kriging_bundle && surface.kriging_bundle.config) ? surface.kriging_bundle.config : {};

      if (rk_cfg.kriging_config && rk_cfg.kriging_config.residual_kriging_mode === "hu_hyde_residual") {
        let base_res = ViscountHUResidualKriging.generateAllBenchmarkPopulationRasters(surface, { is_polynesia: false });
        let tp_fld = (surface && surface.fields) ? surface.fields["09_terra_preta_ade_anthrosol"] : null;

        if (surface.kriging_bundle && surface.kriging_bundle.mask_data) {
          let mask_data = surface.kriging_bundle.mask_data;
          let tp_idx = tp_fld ? this.computeTerraPretaIntensityIndex(tp_fld) : null;
          let v_idx = mask_data.valid_indices;
          let audit_hab = surface.audit_hab_mask || PretaKrigingHelpers.buildPretaAuditHabMask(surface, this.PROJECT_ROOT, this.readFloatRasterValid.bind(this));
          let elev_v = (surface.bio_covs && surface.bio_covs.elev_valid) ? surface.bio_covs.elev_valid : null;
          let perm_ice = (surface.bio_covs && surface.bio_covs.perm_ice) ? surface.bio_covs.perm_ice : null;
          let is_shelf = mask_data.is_paleoshelf || null;
          let hyde_years = rk_cfg.kriging_config.all_hyde_years || [];
          let out_dir = path.join(mask_data.domain_dir, rk_cfg.output_population_rasters_subfolder || "2.population_rasters");
          let nbrs = PretaKrigingHelpers.buildValidNeighbours(mask_data);
          let la_cache = surface.hab_cache || new Map();
          let has_k_eff = Boolean(surface.bio_covs && surface.bio_covs.k_eff_base);
          let island_arr = ViscountHUResidualHelpers.loadIslandArrivalYear(mask_data, la_cache);
          let boosted_cnt = 0;
          let decliffed_cnt = 0;
          let infilled_cnt = 0;
          let shelf_filled_cnt = 0;

          for (let h = 0; h < hyde_years.length; h++) {
            let yr = Number(hyde_years[h]);
            let fp = path.join(out_dir, `popc_${yr}.png`);

            if (!fs.existsSync(fp)) continue;
            ViscountHUResidualHelpers.trimRasterCache(la_cache, 12, 8);
            let strict_la = PretaKrigingHelpers.loadStrictHollingerLandAreaValid(mask_data, yr, la_cache);
            let w_ep = tp_idx ? this.getTerraPretaEpochFactor(yr) : 0;
            let png = PNG.sync.read(fs.readFileSync(fp));
            let dv = new DataView(png.data.buffer, png.data.byteOffset, png.data.byteLength);
            let tmp = new Float32Array(v_idx.length);
            let elig_infill = new Uint8Array(v_idx.length);
            let sum_before = 0;
            let sum_after = 0;
            let alpha_ade = 0.55*w_ep;

            for (let i = 0; i < v_idx.length; i++) {
              let px = v_idx[i]*4;
              let b0 = png.data[px];
              let b1 = png.data[px + 1];
              let b2 = png.data[px + 2];
              let b3 = png.data[px + 3];
              let val = ((b0 | b1 | b2 | b3) !== 0) ? dv.getFloat32(px, false) : 0;
              let elev_ok = (!elev_v || elev_v[i] < 5000.0);
              let isl_ok = !(island_arr && island_arr[i] > -90000 && yr < island_arr[i]);
              let on_land = (strict_la[i] > 0) && (!perm_ice || perm_ice[i] > 0.05);
              let shelf_exp = Boolean(is_shelf && is_shelf[i] === 1 && strict_la[i] > 0);
              let is_hab_yr = on_land && isl_ok && elev_ok && (!elev_v || elev_v[i] < 4650.0 || audit_hab[i] === 1 || shelf_exp);

              if (is_hab_yr) elig_infill[i] = 1;
              if (!Number.isFinite(val) || val <= 0 || !is_hab_yr) {
                tmp[i] = 0;
                continue;
              }
              sum_before += val;
              if (w_ep > 0 && tp_idx) {
                let mult = 1.0 + alpha_ade*tp_idx[i];
                let nv = val*mult;

                tmp[i] = nv;
                sum_after += nv;
              } else {
                tmp[i] = val;
                sum_after += val;
              }
            }
            if (w_ep > 0 && sum_before > 0 && sum_after > 0) {
              let norm_sc = sum_before/sum_after;

              for (let i = 0; i < v_idx.length; i++) tmp[i] *= norm_sc;
              boosted_cnt++;
            }

            if (!has_k_eff) {
              if (PretaKrigingHelpers.fillExposedPaleoShelfDensity(mask_data, tmp, strict_la, 48))
                shelf_filled_cnt++;
              if (PretaKrigingHelpers.infillRuralBaselineAndFloor(mask_data, tmp, strict_la, elig_infill))
                infilled_cnt++;
              if (PretaKrigingHelpers.softenExtremeDensityCliffs(tmp, strict_la, nbrs, yr))
                decliffed_cnt++;
            }

            //Enforce strict zeroing on submerged Hollinger water, unsettled islands and >=5,000 m alpine cells after ALL post-processing passes
            let land_sum = 0;

            for (let i = 0; i < v_idx.length; i++) {
              let elev_ok = (!elev_v || elev_v[i] < 5000.0);
              let isl_ok = !(island_arr && island_arr[i] > -90000 && yr < island_arr[i]);

              if (!(strict_la[i] > 0) || !isl_ok || !elev_ok) {
                tmp[i] = 0;
              } else if (tmp[i] > 0) {
                land_sum += tmp[i];
              }
            }
            if (land_sum > 0 && sum_before > 0 && Math.abs(land_sum - sum_before) > 1e-3) {
              let l_sc = sum_before/land_sum;

              for (let i = 0; i < v_idx.length; i++) {
                if (tmp[i] > 0) tmp[i] *= l_sc;
              }
            }

            for (let i = 0; i < v_idx.length; i++) {
              let px = v_idx[i]*4;
              let nv = tmp[i];

              if (nv > 0) {
                dv.setFloat32(px, nv, false);
              } else {
                png.data[px] = 0;
                png.data[px + 1] = 0;
                png.data[px + 2] = 0;
                png.data[px + 3] = 0;
              }
            }
            fs.writeFileSync(fp, PNG.sync.write(png, { colorType: 6, deflateLevel: 1, filterType: 0 }));
          }
          console.log(`[PRETA Postprocess] ADE=${boosted_cnt}, PaleoShelf=${shelf_filled_cnt}, RuralInfill=${infilled_cnt}, DeCliff=${decliffed_cnt} (strict Hollinger land_area > 0 enforced).`);
        }

        //Return statement
        return base_res;
      }

      //Return statement
      return { generated_years: 0, out_dir: "" };
    }

    /**
     * Executes full Matérn kriging (8 archaeological horizons + 1 Terra Preta ADE surface) & 129-year synthesis.
     * @alias PretaKrigingRunner.run
     *
     * @returns {Object}
     */
    static run () {
      let t0 = Date.now();
      let domain = ViscountMaternKriging.A_loadDomainConfigAndSites(this.CONFIG_REL, { project_root: this.PROJECT_ROOT });
      let obs = ViscountMaternKriging.B_computeEmpiricalBayesIntensities(domain);
      let krig = ViscountMaternKriging.C_fitTwoScaleNonStationaryMatern(obs);
      let surface = ViscountMaternKriging.E_fitCarryCapacityResidualSurface(krig);

      //Apply smooth humid-tropical habitability floor & organic HydroBASINS Terra Preta mask
      if (surface && surface.fields) {
        let mask_data = surface.kriging_bundle.mask_data;
        let elev_v = surface.bio_covs ? surface.bio_covs.elev_valid : null;
        let hab_m = surface.bio_covs ? surface.bio_covs.hab_mask : null;
        let perm_ice = surface.bio_covs ? surface.bio_covs.perm_ice : null;
        let is_shelf = mask_data.is_paleoshelf || null;
        let audit_hab = PretaKrigingHelpers.buildPretaAuditHabMask(surface, this.PROJECT_ROOT, this.readFloatRasterValid.bind(this));
        let tp_basin_w = PretaKrigingHelpers.buildOrganicTerraPretaBasinMask(surface, this.PROJECT_ROOT);
        let la_1000 = PretaKrigingHelpers.loadStrictHollingerLandAreaValid(mask_data, 1000, surface.hab_cache);
        let period_rep_yr = {};
        let periods_cfg = (surface.kriging_bundle.config && Array.isArray(surface.kriging_bundle.config.periods)) ?
          surface.kriging_bundle.config.periods : [];

        for (let p_i = 0; p_i < periods_cfg.length; p_i++)
          period_rep_yr[periods_cfg[p_i].key] = Number(periods_cfg[p_i].representative_year || 1000);

        surface.audit_hab_mask = audit_hab;
        if (hab_m) {
          for (let i = 0; i < hab_m.length; i++) {
            if (perm_ice && perm_ice[i] <= 0.05) continue;
            if (audit_hab[i] === 1 && (!elev_v || elev_v[i] < 1800.0 || hab_m[i] === 1))
              hab_m[i] = 1;
            if (is_shelf && is_shelf[i] === 1)
              hab_m[i] = 1;
          }
        }

        let f_keys = Object.keys(surface.fields);
        let has_k_eff_pre = Boolean(surface.bio_covs && surface.bio_covs.k_eff_base);

        for (let k_idx = 0; k_idx < f_keys.length; k_idx++) {
          let fk = f_keys[k_idx];
          let fld = surface.fields[fk];
          let is_tp = (fk === "09_terra_preta_ade_anthrosol");
          let rep_y = period_rep_yr[fk] || 1000;
          let strict_la_rep = PretaKrigingHelpers.loadStrictHollingerLandAreaValid(mask_data, rep_y, surface.hab_cache);
          let raw_sum = 0;
          let kept_sum = 0;
          let elig = new Uint8Array(fld.length);

          for (let i = 0; i < fld.length; i++) raw_sum += fld[i];
          if (is_tp) {
            for (let i = 0; i < fld.length; i++) {
              let tw = tp_basin_w[i];

              if (la_1000[i] <= 0 || tw <= 0.02 || audit_hab[i] === 0) {
                fld[i] = 0;
              } else {
                fld[i] = fld[i]*tw;
                elig[i] = 1;
              }
            }
            if (!has_k_eff_pre)
              PretaKrigingHelpers.smoothTropicalInfill(mask_data, fld, elig, 32, 0.88, 0.004);
            for (let i = 0; i < fld.length; i++) {
              if (elig[i] === 1) fld[i] = fld[i]*(0.45 + 0.55*tp_basin_w[i]);
              if (fld[i] < 0.002) fld[i] = 0;
              kept_sum += fld[i];
            }
          } else {
            for (let i = 0; i < fld.length; i++) {
              let is_h = (strict_la_rep[i] > 0) && (!perm_ice || perm_ice[i] > 0.05) &&
                (audit_hab[i] === 1 || (is_shelf && is_shelf[i] === 1 && strict_la_rep[i] > 0));

              if (!is_h) {
                fld[i] = 0;
              } else {
                elig[i] = 1;
              }
            }
            if (!has_k_eff_pre)
              PretaKrigingHelpers.smoothTropicalInfill(mask_data, fld, elig, 32, 0.90, 0.002);
            for (let i = 0; i < fld.length; i++) kept_sum += fld[i];
          }
          if (kept_sum > 0 && raw_sum > 0) {
            let sc = raw_sum/kept_sum;

            for (let i = 0; i < fld.length; i++) fld[i] *= sc;
          }
        }

        //Upweight pre-contact horizons (04..08) along lowland Terra Preta (ADE) corridors
        let tp_tapered = surface.fields["09_terra_preta_ade_anthrosol"];

        if (tp_tapered) {
          let tp_idx = this.computeTerraPretaIntensityIndex(tp_tapered);
          let horizon_tp_weights = {
            "04_formative_early_ade": 0.35,
            "05_classic_amazonian_ade_expansion": 0.75,
            "06_polychrome_mound_chiefdoms": 0.90,
            "07_late_precolumbian_chiefdoms": 0.60,
            "08_contact_horizon": 0.25
          };
          let h_keys = Object.keys(horizon_tp_weights);

          for (let h_i = 0; h_i < h_keys.length; h_i++) {
            let hk = h_keys[h_i];
            let h_fld = surface.fields[hk];

            if (!h_fld) continue;
            let hw = horizon_tp_weights[hk];
            let s0 = 0;
            let s1 = 0;

            for (let i = 0; i < h_fld.length; i++) {
              s0 += h_fld[i];
              if (h_fld[i] > 0 && tp_idx[i] > 0)
                h_fld[i] = h_fld[i]*(1.0 + 0.18*hw*tp_idx[i]);
              s1 += h_fld[i];
            }
            if (s0 > 0 && s1 > 0) {
              let norm_s = s0/s1;

              for (let i = 0; i < h_fld.length; i++) h_fld[i] *= norm_s;
            }
          }
        }
      }

      let diag = ViscountMaternKriging.F_exportBenchmarkRastersAndDiagnostics(surface);
      let prov_meta = PretaKrigingHelpers.computeJurisdictionArchCoverage(this.PROJECT_ROOT, this.CONFIG_REL);
      let diag_p = path.join(surface.kriging_bundle.mask_data.domain_dir, "config/kriging_diagnostics.json");

      if (prov_meta && fs.existsSync(diag_p)) {
        let diag_disk = JSON.parse(fs.readFileSync(diag_p, "utf8"));

        diag_disk.arch_crowd_share = prov_meta.arch_crowd_share;
        diag_disk.arch_regional_share = prov_meta.arch_regional_share;
        diag_disk.jurisdiction_arch_coverage = prov_meta.jurisdiction_arch_coverage;
        diag_disk.source_provenance_breakdown = prov_meta.source_provenance_breakdown;
        fs.writeFileSync(diag_p, JSON.stringify(diag_disk, null, 2));
      }

      //Move dedicated Terra Preta ADE raster to `1.kriged_terra_preta/`
      let k_dir = path.join(surface.kriging_bundle.mask_data.domain_dir, "1.kriged_rasters");
      let tp_dir = path.join(surface.kriging_bundle.mask_data.domain_dir, "1.kriged_terra_preta");
      let tp_src = path.join(k_dir, "09_terra_preta_ade_anthrosol.png");

      if (fs.existsSync(tp_src)) {
        fs.mkdirSync(tp_dir, { recursive: true });
        fs.copyFileSync(tp_src, path.join(tp_dir, "09_terra_preta_ade_anthrosol.png"));
        fs.unlinkSync(tp_src);
      }
      let raster_meta = this.B_generatePopulationRasters(surface);

      //Return statement
      return {
        diag: diag,
        elapsed_seconds: Number(((Date.now() - t0)/1000).toFixed(2)),
        raster_meta: raster_meta
      };
    }
  };
}

if (require.main === module) {
  let res = global.PretaKrigingRunner.run();

  console.log(JSON.stringify({
    elapsed_seconds: res.elapsed_seconds,
    generated_years: res.raster_meta.generated_years,
    tau1_dimensionless: res.diag.tau1_dimensionless,
    tau2_dimensionless: res.diag.tau2_dimensionless,
    valid_cells: res.diag.valid_cells,
    wls_covariates_active: res.diag.wls_covariates_active
  }, null, 2));
}
