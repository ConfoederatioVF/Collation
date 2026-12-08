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
	 * Computes a normalised logistic transition kernel weight w in [0, 1] over a domain [start_val, end_val].
	 * Returns 0 for values <= start_val, 1 for values >= end_val, and an S-curve blend for intermediate values.
	 *
	 * @alias Statistics.getLogisticKernelWeight
	 *
	 * @param {number} arg0_value
	 * @param {number} [arg1_start_val=0]
	 * @param {number} [arg2_end_val=1]
	 * @param {Object} [arg3_options]
	 *  @param {number} [arg3_options.steepness=8]
	 *
	 * @returns {number}
	 */
	Statistics.getLogisticKernelWeight = function (arg0_value, arg1_start_val, arg2_end_val, arg3_options) {
		//Convert from parameters
		let value = arg0_value;
		let start_val = (arg1_start_val !== undefined && arg1_start_val !== null) ? arg1_start_val : 0;
		let end_val = (arg2_end_val !== undefined && arg2_end_val !== null) ? arg2_end_val : 1;
		let options = (arg3_options) ? arg3_options : {};

		//Initialise options
		let steepness = (options.steepness !== undefined) ? options.steepness : 8;

		//Guard clauses
		if (!Number.isFinite(value)) return 0;
		if (start_val >= end_val) return (value >= end_val) ? 1 : 0;
		if (value <= start_val) return 0;
		if (value >= end_val) return 1;

		//Declare local instance variables
		let f_0 = 1 / (1 + Math.exp(steepness * 0.5));
		let f_1 = 1 / (1 + Math.exp(-steepness * 0.5));
		let f_x = 0;
		let normalised_weight = 0;
		let x = (value - start_val) / (end_val - start_val);

		//Function body
		f_x = 1 / (1 + Math.exp(-steepness * (x - 0.5)));
		normalised_weight = (f_x - f_0) / (f_1 - f_0);
		normalised_weight = Math.max(0, Math.min(1, normalised_weight));

		//Return statement
		return normalised_weight;
	};

	/**
	 * Enforces non-increasing monotonicity on a sequence using the weighted Pool Adjacent Violators
	 * Algorithm (PAVA). Values before arg2_start_index are preserved unconstrained.
	 *
	 * @alias Statistics.pavaDecreasing
	 *
	 * @param {Float32Array|Array<number>} arg0_values - Array of values to smooth.
	 * @param {Float32Array|Array<number>} [arg1_weights] - Optional weights (e.g. cohort band widths).
	 * @param {number} [arg2_start_index=0] - Index from which to enforce non-increasing monotonicity.
	 * @param {Object} [arg3_options]
	 *  @param {Object} [arg3_options.buffers] - Optional pre-allocated flat buffers for zero GC overhead.
	 *   @param {Float32Array} [arg3_options.buffers.block_vals]
	 *   @param {Float32Array} [arg3_options.buffers.block_weights]
	 *   @param {Int32Array} [arg3_options.buffers.block_counts]
	 *  @param {Float32Array|Array<number>} [arg3_options.output] - Optional target output buffer.
	 *
	 * @returns {Float32Array|Array<number>} Monotonically decreasing output array.
	 */
	Statistics.pavaDecreasing = function (arg0_values, arg1_weights, arg2_start_index, arg3_options) {
		//Convert from parameters
		let values = arg0_values;
		let weights = arg1_weights;
		let start_index = (arg2_start_index !== undefined) ? Math.max(0, parseInt(arg2_start_index)) : 0;
		let options = (arg3_options) ? arg3_options : {};
		
		//Declare local instance variables
		let buffers = options.buffers;
		let total_length = values.length;
		let output = (buffers && buffers.output) ? buffers.output : (options.output || new Float32Array(total_length));
		
		//Copy unconstrained initial elements (e.g. infant and child mortality)
		for (let i = 0; i < start_index; i++)
			output[i] = values[i];
		
		let active_length = total_length - start_index;
		if (active_length <= 0) return output;
		
		let block_counts = (buffers && buffers.block_counts) ? buffers.block_counts : new Int32Array(active_length);
		let block_vals = (buffers && buffers.block_vals) ? buffers.block_vals : new Float32Array(active_length);
		let block_weights = (buffers && buffers.block_weights) ? buffers.block_weights : new Float32Array(active_length);
		
		//Initialise block states
		for (let i = 0; i < active_length; i++) {
			let src_idx = start_index + i;
			block_counts[i] = 1;
			block_vals[i] = values[src_idx];
			block_weights[i] = (weights && weights[src_idx] !== undefined) ? weights[src_idx] : 1;
		}
		
		//PAVA pooling loop
		let b = 0;
		let num_blocks = active_length;
		
		while (b < num_blocks - 1) {
			//Violation of non-increasing order: previous block is smaller than next block
			if (block_vals[b] < block_vals[b + 1]) {
				let w_sum = block_weights[b] + block_weights[b + 1];
				block_vals[b] = ((block_vals[b]*block_weights[b]) + (block_vals[b + 1]*block_weights[b + 1]))/w_sum;
				block_weights[b] = w_sum;
				block_counts[b] += block_counts[b + 1];
				
				//Shift subsequent blocks left
				for (let k = b + 1; k < num_blocks - 1; k++) {
					block_counts[k] = block_counts[k + 1];
					block_vals[k] = block_vals[k + 1];
					block_weights[k] = block_weights[k + 1];
				}
				num_blocks--;
				
				//Step back to check against previous block
				if (b > 0) b--;
			} else {
				b++;
			}
		}
		
		//Unpack blocks into output
		let write_idx = start_index;
		for (let k = 0; k < num_blocks; k++) {
			let count = block_counts[k];
			let val = block_vals[k];
			
			for (let j = 0; j < count; j++)
				output[write_idx++] = val;
		}
		
		//Return statement
		return output;
	};
}

