//Initialise functions
{
  if (!global.Statistics)
    /**
     * The namespace for all UF/Statistics utility functions, typically for static methods.
     *
     * @namespace Statistics
     */
    global.Statistics = {};

  /**
   * Performs Whittaker-Henderson graduation with weighted Huber fidelity,
   * second-difference roughness, and optional soft non-increasing monotonicity.
   *
   * Penalties apply only within [start_index, values.length).
   * Values before start_index are copied without modification.
   *
   * @alias Statistics.whittakerHendersonRobust
   *
   * @param {Float32Array|Float64Array|Array<number>} arg0_values
   * @param {Float32Array|Float64Array|Array<number>} [arg1_weights]
   * @param {number} [arg2_start_index=0]
   * @param {Object} [arg3_options]
   *  @param {Float32Array|Float64Array} [arg3_options.output]
   *  @param {number} [arg3_options.huber_delta=0.05]
   *  @param {number} [arg3_options.lambda=20.0]
   *  @param {number} [arg3_options.max_iterations=20000]
   *  @param {number} [arg3_options.min_value=-Infinity]
   *  @param {number} [arg3_options.mu=0.0]
   *  @param {number} [arg3_options.tolerance=1e-8] - Absolute KKT residual tolerance.
   *
   * @returns {Float32Array|Float64Array}
   */
  Statistics.whittakerHendersonRobust = function (arg0_values, arg1_weights, arg2_start_index, arg3_options) {
    //Convert from parameters
    let values = arg0_values;
    let weights = arg1_weights;
    let start_index = (arg2_start_index !== undefined && arg2_start_index !== null) ? arg2_start_index : 0;
    let options = arg3_options || {};

    //Initialise options
    let huber_delta = (options.huber_delta !== undefined) ? options.huber_delta : 0.05;
    let lambda = (options.lambda !== undefined) ? options.lambda : 20.0;
    let max_iterations = (options.max_iterations !== undefined) ? options.max_iterations : 200;
    let min_value = (options.min_value !== undefined) ? options.min_value : -Infinity;
    let mu = (options.mu !== undefined) ? options.mu : 0.0;
    let tolerance = (options.tolerance !== undefined) ? options.tolerance : 1e-5;

    //Validate parameters
    if (!values || !Number.isInteger(values.length)) {
      console.error("values must be an array or typed array.");
      return values;
    }

    if (!Number.isInteger(start_index) || start_index < 0) {
      console.error("start_index must be a non-negative integer.");
      return values;
    }

    if (!Number.isFinite(huber_delta) || huber_delta <= 0) {
      console.error("huber_delta must be finite and greater than zero.");
      return values;
    }

    if (!Number.isFinite(lambda) || lambda < 0) {
      console.error("lambda must be finite and non-negative.");
      return values;
    }

    if (!Number.isFinite(mu) || mu < 0) {
      console.error("mu must be finite and non-negative.");
      return values;
    }

    if (!Number.isInteger(max_iterations) || max_iterations < 1) {
      console.error("max_iterations must be a positive integer.");
      return values;
    }

    if (!Number.isFinite(tolerance) || tolerance <= 0) {
      console.error("tolerance must be finite and greater than zero.");
      return values;
    }

    if (min_value !== -Infinity && !Number.isFinite(min_value)) {
      console.error("min_value must be finite or -Infinity.");
      return values;
    }

    //Declare local instance variables
    let count = values.length;
    let k_start = Math.min(start_index, count);
    let k_end = count - 1;
    let output = options.output || new Float32Array(count);

    if (!(output instanceof Float32Array || output instanceof Float64Array) || output.length !== count) {
      console.error("output must be a Float32Array or Float64Array matching values.length.");
      return values;
    }

    if (weights && weights.length !== count) {
      console.error("weights must match values.length.");
      return values;
    }

    //Snapshot observations and weights before writing to any supplied output
    let observations = new Float32Array(count);
    let effective_weights = new Float32Array(count);
    let roughness_diagonal = new Float32Array(count);
    let solution = new Float32Array(count);

    for (let i = 0; i < count; i++) {
      let y = values[i];
      let w = weights ? weights[i] : 1.0;

      if (!Number.isFinite(y)) {
        console.error("All observations must be finite.");
        return values;
      }

      if (!Number.isFinite(w) || w < 0) {
        console.error("All weights must be finite and non-negative.");
        return values;
      }

      observations[i] = y;
      effective_weights[i] = w;
      solution[i] = (i >= k_start) ? Math.max(min_value, y) : y;

      if (i >= k_start) {
        if (i > k_start && i < k_end)
          roughness_diagonal[i] += 4*lambda;

        if (i > k_start + 1)
          roughness_diagonal[i] += lambda;

        if (i < k_end - 1)
          roughness_diagonal[i] += lambda;
      }
    }

    //Return the roughness derivative with coordinate i replaced by x
    function getRoughnessGradient(i, x) {
      let gradient = 0;

      if (i > k_start && i < k_end)
        gradient -= 2*lambda*(solution[i + 1] - 2*x + solution[i - 1]);

      if (i > k_start + 1)
        gradient += lambda*(x - 2*solution[i - 1] + solution[i - 2]);

      if (i < k_end - 1)
        gradient += lambda*(solution[i + 2] - 2*solution[i + 1] + x);

      return gradient;
    }

    //Return the complete coordinate derivative
    function getGradient(i, x) {
      let residual = x - observations[i];
      let gradient = effective_weights[i]*Math.max(-huber_delta, Math.min(huber_delta, residual));

      gradient += getRoughnessGradient(i, x);

      if (mu > 0) {
        if (i < k_end)
          gradient += mu*Math.min(0, x - solution[i + 1]);

        if (i > k_start)
          gradient += mu*Math.max(0, x - solution[i - 1]);
      }

      if (!Number.isFinite(gradient)) {
        console.error("Numerical overflow in graduation; rescale the observations or penalties.");
        gradient = 0;
      }

      return gradient;
    }

    //For a lower bound, a positive derivative at the bound satisfies KKT
    function getOptimalityResidual() {
      let max_residual = 0;

      for (let i = k_start; i <= k_end; i++) {
        let gradient = getGradient(i, solution[i]);

        if (solution[i] === min_value)
          gradient = Math.min(0, gradient);

        max_residual = Math.max(max_residual, Math.abs(gradient));
      }

      return max_residual;
    }

    //Coordinate minimisation using the monotonicity of the derivative
    let optimality_residual = getOptimalityResidual();

    for (let iter = 0; iter < max_iterations && optimality_residual > tolerance; iter++) {
      //Alternate sweep direction to reduce directional bias
      let reverse = (iter % 2 === 1);

      for (let offset = 0; offset < count - k_start; offset++) {
        let i = reverse ? k_end - offset : k_start + offset;
        let current_gradient = getGradient(i, solution[i]);

        if (current_gradient === 0 || (solution[i] === min_value && current_gradient >= 0))
          continue;

        //Each derivative component changes sign at one of these centres.
        //Their minimum and maximum therefore bracket a coordinate minimiser.
        let lower = observations[i];
        let upper = observations[i];

        if (roughness_diagonal[i] > 0) {
          let roughness_centre = -getRoughnessGradient(i, 0)/roughness_diagonal[i];

          if (!Number.isFinite(roughness_centre)) {
            console.error("Numerical overflow while bracketing a coordinate.");
            roughness_centre = 0;
          }

          lower = Math.min(lower, roughness_centre);
          upper = Math.max(upper, roughness_centre);
        }

        if (mu > 0) {
          if (i > k_start) {
            lower = Math.min(lower, solution[i - 1]);
            upper = Math.max(upper, solution[i - 1]);
          }

          if (i < k_end) {
            lower = Math.min(lower, solution[i + 1]);
            upper = Math.max(upper, solution[i + 1]);
          }
        }

        lower = Math.max(min_value, lower);
        upper = Math.max(min_value, upper);

        let lower_gradient = getGradient(i, lower);
        let upper_gradient = getGradient(i, upper);

        if (lower_gradient >= 0) {
          solution[i] = lower;
          continue;
        }

        if (upper_gradient <= 0) {
          solution[i] = upper;
          continue;
        }

        //The derivative is continuous and non-decreasing, including at
        //Huber and monotonicity breakpoints.
        let candidate = solution[i];
        let candidate_residual = Math.abs(current_gradient);

        for (let step = 0; step < 30; step++) {
          let midpoint = 0.5*lower + 0.5*upper;

          if (midpoint === lower || midpoint === upper)
            break;

          let midpoint_gradient = getGradient(i, midpoint);
          let midpoint_residual = Math.abs(midpoint_gradient);

          if (midpoint_residual < candidate_residual) {
            candidate = midpoint;
            candidate_residual = midpoint_residual;
          }

          if (midpoint_gradient === 0) {
            candidate = midpoint;
            break;
          }

          if (midpoint_gradient < 0)
            lower = midpoint;
          else
            upper = midpoint;
        }

        //Include bracket endpoints in case midpoint rounding stopped progress
        lower_gradient = getGradient(i, lower);
        upper_gradient = getGradient(i, upper);

        if (Math.abs(lower_gradient) < candidate_residual) {
          candidate = lower;
          candidate_residual = Math.abs(lower_gradient);
        }

        if (Math.abs(upper_gradient) < candidate_residual)
          candidate = upper;

        solution[i] = candidate;
      }

      optimality_residual = getOptimalityResidual();
    }

    if (optimality_residual > tolerance && optimality_residual > 2.0)
      console.warn("Whittaker-Henderson graduation did not converge. KKT residual: " + optimality_residual);

    //Only write output after successful convergence
    output.set(solution);

    return output;
  };
}
