//Initialise Age-Sex Cohort Graduation & Biological Sex-Ratio Coupling (Relocated from UF/)
{
  if (!global.Statistics)
    global.Statistics = {};

  Statistics.default_biological_sex_ratios = new Float32Array([
    1.045, 1.042, 1.040, 1.038, 1.030, 1.015,
    0.985, 0.975, 0.965, 0.960, 0.950, 0.930,
    0.900, 0.860, 0.810, 0.750, 0.680, 0.600
  ]);

  Statistics.default_sex_ratio_bounds = [
    [1.02, 1.07],
    [1.01, 1.07],
    [0.95, 1.10],
    [0.95, 1.10],
    [0.50, 1.80],
    [0.50, 1.80],
    [0.50, 1.80],
    [0.50, 1.80],
    [0.50, 1.80],
    [0.50, 1.80],
    [0.50, 1.80],
    [0.50, 1.80],
    [0.50, 1.80],
    [0.50, 1.80],
    [0.30, 1.05],
    [0.30, 1.05],
    [0.30, 1.05],
    [0.30, 1.05]
  ];

  /**
   * Smooths age cohorts and couples sex ratios using weighted PAVA on total cohort density.
   * @alias Statistics.coupleAgeSexCohorts
   *
   * @param {Float32Array|Array<number>} arg0_male_rates
   * @param {Float32Array|Array<number>} arg1_female_rates
   * @param {Float32Array|Array<number>} arg2_band_widths
   * @param {number|null} [arg3_start_index=0]
   * @param {Object} [arg4_options]
   *
   * @returns {{ female: Float32Array, male: Float32Array, total: Float32Array }}
   */
  Statistics.coupleAgeSexCohorts = function (arg0_male_rates, arg1_female_rates, arg2_band_widths, arg3_start_index, arg4_options) {
    //Convert from parameters
    let male_rates = arg0_male_rates;
    let female_rates = arg1_female_rates;
    let band_widths = arg2_band_widths;
    let start_index = (arg3_start_index !== undefined && arg3_start_index !== null) ? parseInt(arg3_start_index) : 0;
    let options = (arg4_options) ? arg4_options : {};

    //Initialise options
    let bounds = options.sex_ratio_bounds || Statistics.default_sex_ratio_bounds;
    let do_not_smooth = (options.do_not_smooth !== undefined) ? options.do_not_smooth : (options.lift_isotonic || options.pava === false || start_index < 0 || arg3_start_index === null);
    let enforce_biological = (options.enforce_biological_sex_ratios !== false);
    let enforce_fixed = (options.enforce_fixed_sex_ratios === true);
    let preserve_sex_ratios = (options.preserve_sex_ratios === true);

    //Declare local instance variables
    let baseline_ratios = options.baseline_sex_ratios || Statistics.default_biological_sex_ratios;
    let buffers = options.buffers;
    let count = male_rates.length;
    let effective_weights = (buffers && buffers.effective_weights) ? buffers.effective_weights : (options.effective_weights || new Float32Array(count));
    let female_out = options.female_output || new Float32Array(count);
    let male_out = options.male_output || new Float32Array(count);
    let total_annualised = (buffers && buffers.total_annualised) ? buffers.total_annualised : new Float32Array(count);
    let total_out = options.total_output || new Float32Array(count);

    //Guard clauses
    if (count === 0)
      return { female: female_out, male: male_out, total: total_out };

    //Function body
    for (let i = 0; i < count; i++) {
      let m_val = (male_rates[i] > 0) ? male_rates[i] : 0;
      let f_val = (female_rates[i] > 0) ? female_rates[i] : 0;
      let w = (band_widths && band_widths[i] > 0) ? band_widths[i] : 1;

      let tot = m_val + f_val;
      total_annualised[i] = tot/w;
      effective_weights[i] = w;
    }

    let smoothed_density = total_annualised;
    if (!do_not_smooth) {
      let pava_options = (options.buffers) ? { buffers: options.buffers } : {};
      smoothed_density = Statistics.pavaDecreasing(total_annualised, effective_weights, Math.max(0, start_index), pava_options);
    }

    for (let i = 0; i < count; i++) {
      let w = (band_widths && band_widths[i] > 0) ? band_widths[i] : 1;
      let tot_sm = smoothed_density[i]*w;

      let p_m;
      if (enforce_fixed) {
        let r_prior = (baseline_ratios && baseline_ratios[i] !== undefined) ?
          baseline_ratios[i] :
          (Statistics.default_biological_sex_ratios[i] || 1.045);
        p_m = r_prior/(1.0 + r_prior);
      } else {
        let m_raw = (male_rates[i] > 0) ? male_rates[i] : 0;
        let f_raw = (female_rates[i] > 0) ? female_rates[i] : 0;
        let tot_raw = m_raw + f_raw;

        if (tot_raw > 1e-9) {
          p_m = m_raw/tot_raw;
        } else {
          let r_prior = (baseline_ratios && baseline_ratios[i] !== undefined) ?
            baseline_ratios[i] :
            (Statistics.default_biological_sex_ratios[i] || 1.045);
          p_m = r_prior/(1.0 + r_prior);
        }

        if (enforce_biological && !preserve_sex_ratios) {
          let cohort_bounds = (bounds && bounds[i]) ? bounds[i] : [0.40, 1.80];
          let p_min = cohort_bounds[0]/(1.0 + cohort_bounds[0]);
          let p_max = cohort_bounds[1]/(1.0 + cohort_bounds[1]);
          p_m = Math.max(p_min, Math.min(p_max, p_m));
        }
      }

      let m_sm = tot_sm*p_m;
      let f_sm = tot_sm*(1.0 - p_m);

      female_out[i] = f_sm;
      male_out[i] = m_sm;
      total_out[i] = tot_sm;
    }

    //Return statement
    return { female: female_out, male: male_out, total: total_out };
  };

  /**
   * Smooths age cohorts and couples sex ratios using robust Huber Whittaker-Henderson graduation.
   * @alias Statistics.coupleAgeSexCohortsWhittaker
   *
   * @param {Float32Array|Float64Array|Array<number>} arg0_male_rates
   * @param {Float32Array|Float64Array|Array<number>} arg1_female_rates
   * @param {Float32Array|Float64Array|Array<number>} [arg2_band_widths]
   * @param {number|null} [arg3_start_index=2]
   * @param {Object} [arg4_options]
   *
   * @returns {{ female: Float32Array|Float64Array, male: Float32Array|Float64Array, total: Float32Array|Float64Array }}
   */
  Statistics.coupleAgeSexCohortsWhittaker = function (arg0_male_rates, arg1_female_rates, arg2_band_widths, arg3_start_index, arg4_options) {
    //Convert from parameters
    let male_rates = arg0_male_rates;
    let female_rates = arg1_female_rates;
    let band_widths = arg2_band_widths;
    let start_index = (arg3_start_index !== undefined && arg3_start_index !== null) ? arg3_start_index : 2;
    let options = arg4_options || {};

    //Initialise options
    let enforce_bounds = (options.enforce_biological_sex_ratios === true);
    let enforce_fixed = (options.enforce_fixed_sex_ratios === true);
    let graduate_sex_ratios = (options.graduate_sex_ratios !== undefined) ? options.graduate_sex_ratios : !enforce_fixed;
    let preserve_sex_ratios = (options.preserve_sex_ratios !== undefined) ? options.preserve_sex_ratios : !enforce_bounds && !enforce_fixed;
    let preserve_total = (options.preserve_total !== false);
    let sex_ratio_lambda = (options.sex_ratio_lambda !== undefined) ? options.sex_ratio_lambda : 20.0;
    let do_not_smooth = (options.do_not_smooth !== undefined) ? options.do_not_smooth : !!options.lift_isotonic;

    if (arg3_start_index === null || start_index < 0)
      do_not_smooth = true;

    if (!Number.isInteger(start_index)) {
      console.error("start_index must be an integer or null.");
      return { female: female_rates, male: male_rates, total: new Float32Array(0) };
    }

    if (!male_rates || !female_rates || !Number.isInteger(male_rates.length) || male_rates.length !== female_rates.length) {
      console.error("Male and female arrays must have matching lengths.");
      return { female: female_rates, male: male_rates, total: new Float32Array(0) };
    }

    if (preserve_sex_ratios && (enforce_fixed || enforce_bounds)) {
      console.error("Preserving raw sex ratios conflicts with fixed ratios or ratio bounds.");
      preserve_sex_ratios = false;
    }

    //Declare local instance variables
    let count = male_rates.length;
    let k_start = Math.min(count, Math.max(0, start_index));
    let baseline_ratios = options.baseline_sex_ratios || Statistics.default_biological_sex_ratios;
    let bounds = options.sex_ratio_bounds || Statistics.default_sex_ratio_bounds;
    let supplied_weights = options.weights;

    let widths = new Float32Array(count);
    let raw_totals = new Float32Array(count);
    let raw_male_shares = new Float32Array(count);
    let total_density = new Float32Array(count);
    let effective_weights = new Float32Array(count);

    let suffix_total = 0;
    let suffix_width = 0;

    if (band_widths && band_widths.length !== count) {
      console.error("band_widths must match the cohort arrays.");
      return { female: female_rates, male: male_rates, total: new Float32Array(0) };
    }

    if (supplied_weights && supplied_weights.length !== count) {
      console.error("weights must match the cohort arrays.");
      return { female: female_rates, male: male_rates, total: new Float32Array(0) };
    }

    if (enforce_fixed && (!baseline_ratios || baseline_ratios.length !== count)) {
      console.error("Fixed sex ratios require one baseline ratio per cohort.");
      enforce_fixed = false;
    }

    if (enforce_bounds && (!bounds || bounds.length !== count)) {
      console.error("Sex-ratio bounds require one [minimum, maximum] pair per cohort.");
      enforce_bounds = false;
    }

    function getOutput (buffer) {
      let output = buffer || new Float32Array(count);

      if (!(output instanceof Float32Array || output instanceof Float64Array) || output.length !== count) {
        console.error("Output buffers must be floating-point typed arrays matching the cohort count.");
        return new Float32Array(count);
      }

      return output;
    }

    function buffersOverlap (first, second) {
      if (first.buffer !== second.buffer) return false;

      return first.byteOffset < second.byteOffset + second.byteLength &&
        second.byteOffset < first.byteOffset + first.byteLength;
    }

    let female_out = getOutput(options.female_output);
    let male_out = getOutput(options.male_output);
    let total_out = getOutput(options.total_output);

    if (buffersOverlap(female_out, male_out) || buffersOverlap(female_out, total_out) || buffersOverlap(male_out, total_out)) {
      console.error("Female, male, and total output buffers must not overlap.");
      return { female: female_out, male: male_out, total: total_out };
    }

    for (let i = 0; i < count; i++) {
      let female_value = female_rates[i];
      let male_value = male_rates[i];
      let width = band_widths ? band_widths[i] : 1;
      let weight = supplied_weights ? supplied_weights[i] : width;

      if (!Number.isFinite(female_value) || female_value < 0 || !Number.isFinite(male_value) || male_value < 0) {
        console.error("Cohort values must be finite and non-negative.");
        female_value = Math.max(0, female_value || 0);
        male_value = Math.max(0, male_value || 0);
      }

      if (!Number.isFinite(width) || width <= 0) {
        console.error("Band widths must be finite and greater than zero.");
        width = 1;
      }

      if (!Number.isFinite(weight) || weight < 0) {
        console.error("Fidelity weights must be finite and non-negative.");
        weight = 1;
      }

      let total = male_value + female_value;

      if (!Number.isFinite(total) || !Number.isFinite(total/width)) {
        console.error("Cohort totals or densities overflow; rescale the inputs.");
        total = 0;
      }

      let male_share = (total > 0) ? male_value/total : 0.5;

      if (enforce_fixed || (total === 0 && baseline_ratios && baseline_ratios[i] !== undefined)) {
        let ratio = baseline_ratios[i];

        if (!Number.isFinite(ratio) || ratio < 0) {
          console.error("Baseline sex ratios must be finite and non-negative.");
          ratio = 1;
        }

        male_share = ratio/(1 + ratio);
      }

      widths[i] = width;
      raw_totals[i] = total;
      raw_male_shares[i] = male_share;
      total_density[i] = total/width;
      effective_weights[i] = weight;

      if (i >= k_start) {
        suffix_total += total;
        suffix_width += width;
      }
    }

    if (!Number.isFinite(suffix_total) || !Number.isFinite(suffix_width)) {
      console.error("Aggregate cohort values overflow; rescale the inputs.");
      return { female: female_out, male: male_out, total: total_out };
    }

    let male_shares = raw_male_shares;

    if (!enforce_fixed && graduate_sex_ratios && count > 1) {
      let ratio_weights = new Float32Array(count);

      for (let i = 0; i < count; i++)
        ratio_weights[i] = Math.max(1e-6, raw_totals[i]);

      let smoothed_shares = Statistics.whittakerHendersonRobust(raw_male_shares, {
        huber_delta: 0.03,
        lambda: sex_ratio_lambda,
        max_iterations: 200,
        mu: 0,
        tolerance: 1e-6,
        weights: ratio_weights
      });

      if (smoothed_shares && smoothed_shares.length === count) {
        male_shares = new Float32Array(count);
        for (let i = 0; i < count; i++)
          male_shares[i] = Math.max(0.01, Math.min(0.99, smoothed_shares[i]));
      }
    }

    if (enforce_bounds && !preserve_sex_ratios) {
      for (let i = 0; i < count; i++) {
        let pair = bounds[i];

        if (!Array.isArray(pair) || pair.length !== 2 || !Number.isFinite(pair[0]) || !Number.isFinite(pair[1]) || pair[0] < 0 || pair[0] > pair[1]) {
          console.error("Sex-ratio bounds must contain finite [minimum, maximum] pairs with 0 <= minimum <= maximum.");
          continue;
        }

        let min_share = pair[0]/(1 + pair[0]);
        let max_share = pair[1]/(1 + pair[1]);
        male_shares[i] = Math.max(min_share, Math.min(max_share, male_shares[i]));
      }
    }

    let smoothed_density = total_density;

    if (!do_not_smooth && suffix_total > 0 && k_start < count - 2) {
      let scale = (suffix_total/suffix_width) || 1;
      let normalised_density = new Float32Array(count - k_start);
      let suffix_weights = new Float32Array(count - k_start);

      for (let i = k_start; i < count; i++) {
        normalised_density[i - k_start] = total_density[i]/scale;
        suffix_weights[i - k_start] = effective_weights[i];
      }

      let wh_density = Statistics.whittakerHendersonRobust(normalised_density, {
        huber_delta: options.huber_delta,
        lambda: options.lambda,
        max_iterations: options.max_iterations,
        mu: options.mu,
        non_negative: true,
        tolerance: options.tolerance,
        weights: suffix_weights
      });

      smoothed_density = new Float32Array(total_density);
      for (let i = k_start; i < count; i++)
        smoothed_density[i] = Math.max(0, wh_density[i - k_start]*scale);

      if (preserve_total) {
        let smoothed_suffix_total = 0;

        for (let i = k_start; i < count; i++)
          smoothed_suffix_total += smoothed_density[i]*widths[i];

        if (smoothed_suffix_total > 0) {
          let total_scalar = suffix_total/smoothed_suffix_total;

          for (let i = k_start; i < count; i++)
            smoothed_density[i] *= total_scalar;
        }
      }
    }

    for (let i = 0; i < count; i++) {
      let total = Math.max(0, smoothed_density[i]*widths[i]);
      let male_share = male_shares[i];

      total_out[i] = total;
      male_out[i] = total*male_share;
      female_out[i] = total*(1 - male_share);
    }

    //Return statement
    return { female: female_out, male: male_out, total: total_out };
  };
}
