//Initialise Anchored Multinomial GAM Predictor (Relocated from UF/js/statistics/learning_framework.js)
{
  let handler = async function (arg0_ctx) {
      //Convert from parameters
      let ctx = (arg0_ctx) ? arg0_ctx : {};

      //Declare local instance variables
      let chunk_pixels = ctx.chunk_pixels;
      let model_obj = ctx.model_obj;
      let options = ctx.options || {};
      let output_file_path = ctx.output_file_path;
      let passes_guard = ctx.passes_guard;
      let rasters_obj = ctx.rasters_obj;
      let total_pixels = ctx.total_pixels;

      let all_classes = model_obj.classes.map(c => String(c));
      let num_all_classes = all_classes.length;
      let output_mode = options.output_mode || "probabilities";

      //1. Baseline premodern logit model
      let premodern_model = (typeof model_obj.premodern_model_path === "string") ?
        File.loadJSON(model_obj.premodern_model_path) : (model_obj.premodern_model || {});
      let pre_covariates = premodern_model.covariates || [];
      let num_pre_covariates = pre_covariates.length;
      let pre_feature_data = pre_covariates.map(k => rasters_obj[k]?.data);

      let pre_intercepts = new Float64Array(num_all_classes);
      let pre_weights = new Array(num_all_classes);
      for (let c = 0; c < num_all_classes; c++) {
        let class_key = all_classes[c];
        let coeff_block = premodern_model.coefficients ? premodern_model.coefficients[class_key] : null;
        let weights = new Float64Array(num_pre_covariates);
        if (coeff_block) {
          pre_intercepts[c] = Math.returnSafeNumber(coeff_block._intercept, 0);
          for (let k = 0; k < num_pre_covariates; k++)
            weights[k] = Math.returnSafeNumber(coeff_block[pre_covariates[k]], 0);
        }
        pre_weights[c] = weights;
      }

      //2. Basis matrix and GAM mode weights
      let basis_matrix = model_obj.basis_matrix || {};
      let component_names = model_obj.component_names || [];
      let gam_weights = model_obj.gam_weights || {};
      let num_components = component_names.length;

      //3. Target year determination
      let target_year = options.year;
      if (target_year === undefined) {
        let year_match = output_file_path.match(/[_-](\d+)(?:[._]|$)/);
        if (year_match) target_year = parseInt(year_match[1]);
      }
      target_year = Math.returnSafeNumber(target_year, 2020);

      //4. Cached feature references
      let delta_popc_data = rasters_obj["delta_popc_"]?.data;
      let delta_urbc_data = rasters_obj["delta_urbc_"]?.data;
      let gdp_ppp_data = rasters_obj["gdp_ppp_pc"]?.data;
      let net_wealth_data = rasters_obj["net_wealth"]?.data;
      let popc_data = rasters_obj["popc_"]?.data;
      let popd_data = rasters_obj["popd_"]?.data;
      let urbc_data = rasters_obj["urbc_"]?.data;

      let f_00_idx = all_classes.indexOf("f_00");
      let m_00_idx = all_classes.indexOf("m_00");

      let is_single = (output_mode === "probability");
      let target_classes = is_single ? [String(options.class)] : all_classes;
      let target_indices = target_classes.map(tc => all_classes.indexOf(tc));
      let num_targets = target_classes.length;

      let output_buffers = new Array(num_targets);
      for (let tc = 0; tc < num_targets; tc++)
        output_buffers[tc] = new Float32Array(total_pixels);

      let local_exps = new Float64Array(num_all_classes);
      let local_logits = new Float64Array(num_all_classes);
      let z_scores = new Float64Array(num_components);

      for (let start_idx = 0; start_idx < total_pixels; start_idx += chunk_pixels) {
        let end_idx = Math.min(start_idx + chunk_pixels, total_pixels);
        for (let local_index = start_idx; local_index < end_idx; local_index++) {
          if (!passes_guard(local_index)) continue;

          for (let c = 0; c < num_all_classes; c++) {
            let sum = pre_intercepts[c];
            let w = pre_weights[c];
            for (let k = 0; k < num_pre_covariates; k++) {
              let fd = pre_feature_data[k];
              if (fd) sum += fd[local_index]*w[k];
            }
            local_logits[c] = sum;
          }

          if (target_year >= 1500) {
            let popd_val = (popd_data) ? popd_data[local_index] : 0;
            let popc_val = (popc_data) ? popc_data[local_index] : 0;
            let urbc_val = (urbc_data) ? urbc_data[local_index] : 0;
            let gdp_ppp_val = (gdp_ppp_data) ? gdp_ppp_data[local_index] : 0;

            let log_gdp = Math.log(Math.max(500, gdp_ppp_val));
            let log_density = Math.log(Math.max(0.1, popd_val));
            let urban_share = (popc_val > 0) ? Math.min(1.0, urbc_val/popc_val) : 0;

            let dev_score = 0.60*((log_gdp - 6.9)/3.2) + 0.30*urban_share + 0.10*Math.min(1.0, Math.max(0, (log_density - 2.0)/5.0));
            let activation = 1/(1 + Math.exp(-8*(dev_score - 0.22)));
            activation = Math.max(0, Math.min(1.0, activation));

            if (activation > 0) {
              let delta_popc = (delta_popc_data) ? delta_popc_data[local_index] : 0;
              let delta_urbc = (delta_urbc_data) ? delta_urbc_data[local_index] : 0;
              let net_wealth = (net_wealth_data) ? net_wealth_data[local_index] : 0;

              let density_norm = (log_density - 3.0)/2.0;
              let gdp_norm = (log_gdp - 8.0)/1.5;
              let gdp_sq = gdp_norm*gdp_norm;
              let momentum_pop = delta_popc/Math.max(10, popc_val);
              let momentum_urb = delta_urbc/Math.max(10, popc_val);
              let wealth_per_cap = (net_wealth > 0) ? (net_wealth/Math.max(1, popc_val)) : (3.0*gdp_ppp_val);
              let wealth_pc = (Math.log(Math.max(100, wealth_per_cap)) - 8.0)/1.5;

              let phi_gdp_sq = gdp_sq;
              let phi_log_density = density_norm;
              let phi_log_gdp_ppp_pc = gdp_norm;
              let phi_momentum_pop = momentum_pop;
              let phi_momentum_urb = momentum_urb;
              let phi_urban_share = urban_share - 0.3;
              let phi_wealth_pc = wealth_pc;

              for (let k = 0; k < num_components; k++) {
                let comp_name = component_names[k];
                let w_obj = gam_weights[comp_name];
                if (!w_obj) {
                  z_scores[k] = 0;
                  continue;
                }
                z_scores[k] = Math.returnSafeNumber(w_obj["intercept"], 0) +
                  Math.returnSafeNumber(w_obj["gdp_sq"], 0)*phi_gdp_sq +
                  Math.returnSafeNumber(w_obj["log_density"], 0)*phi_log_density +
                  Math.returnSafeNumber(w_obj["log_gdp_ppp_pc"], 0)*phi_log_gdp_ppp_pc +
                  Math.returnSafeNumber(w_obj["momentum_pop"], 0)*phi_momentum_pop +
                  Math.returnSafeNumber(w_obj["momentum_urb"], 0)*phi_momentum_urb +
                  Math.returnSafeNumber(w_obj["urban_share"], 0)*phi_urban_share +
                  Math.returnSafeNumber(w_obj["wealth_pc"], 0)*phi_wealth_pc;
              }

              for (let c = 0; c < num_all_classes; c++) {
                let class_key = all_classes[c];
                let basis_vec = basis_matrix[class_key];
                if (!basis_vec) continue;

                let delta_c = 0;
                for (let k = 0; k < num_components; k++)
                  delta_c += basis_vec[k]*z_scores[k];

                local_logits[c] += activation*delta_c;
              }

              if (f_00_idx >= 0 && m_00_idx >= 0) {
                let logit_f00 = local_logits[f_00_idx];
                let logit_m00 = local_logits[m_00_idx];
                let natural_diff = 0.04879;
                local_logits[m_00_idx] = (1 - activation)*logit_m00 + activation*(logit_f00 + natural_diff);
              }
            }
          }

          let max_l = -Infinity;
          for (let c = 0; c < num_all_classes; c++) {
            if (local_logits[c] > max_l) max_l = local_logits[c];
          }

          let sum_exp = 0;
          for (let c = 0; c < num_all_classes; c++) {
            let e = Math.exp(local_logits[c] - max_l);
            local_exps[c] = e;
            sum_exp += e;
          }
          let inv_sum = (sum_exp > 0) ? (1/sum_exp) : 0;

          for (let tc = 0; tc < num_targets; tc++) {
            let c_idx = target_indices[tc];
            if (c_idx >= 0)
              output_buffers[tc][local_index] = local_exps[c_idx]*inv_sum;
          }
        }

        if (typeof Blacktraffic !== "undefined" && Blacktraffic.yield)
          await Blacktraffic.yield(0);
      }

      for (let tc = 0; tc < num_targets; tc++) {
        let local_class = target_classes[tc];
        let local_path = is_single ?
          output_file_path : output_file_path.replace(/(\.[^.]+)$/, `_class_${local_class}$1`);

        await GeoPNG.saveNumberRasterImageAsync({
          data: output_buffers[tc],
          file_path: local_path,
          format: "float32",
          height: options.height,
          width: options.width
        });
      }
      console.log(`Saved ${num_targets} GAM probability rasters for ${output_file_path}.`);
    };

  if (typeof Statistics !== "undefined" && Statistics.LearningFramework && typeof Statistics.LearningFramework.registerPredictor === "function") {
    Statistics.LearningFramework.registerPredictor("anchored_multinomial_gam", handler);
  } else {
    if (!global.Statistics) global.Statistics = {};
    if (!Statistics._pending_predictors) Statistics._pending_predictors = {};
    Statistics._pending_predictors["anchored_multinomial_gam"] = handler;
  }
}
