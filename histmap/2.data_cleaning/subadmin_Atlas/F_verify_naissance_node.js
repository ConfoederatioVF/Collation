//Verifies `saves/atlas_adm<adm_level>.naissance` and `saves/atlas_adm3_<macroregion>.naissance` using SVEA's native NDJSON + History parsers and Dataview's keyframe resolver contract.

if (
  typeof window === "undefined" &&
  typeof require !== "undefined" &&
  typeof module !== "undefined" &&
  require.main === module
) {
  (function () {
    let { fork } = require("node:child_process");
    let fs = require("node:fs");
    let path = require("node:path");
    let readline = require("node:readline");

    let candidate_root = path.resolve(__dirname, "..", "..", "..");
    let svea_root = (fs.existsSync(path.join(candidate_root, "UF/js/date/date_basic.js"))) ?
      candidate_root :
      process.cwd();

    global.global = global;
    if (!global.ve) global.ve = {};
    require(path.join(svea_root, "UF/js/date/date_basic.js"));
    require(path.join(svea_root, "UF/js/date/date_conversion.js"));
    require(path.join(svea_root, "UF/js/vercengen/db_shared/NDJSON_history.js"));

    /**
     * Verifies line-by-line streaming JSON compliance, History keyframe resolution, and zero redundant deltas.
     *
     * @param {string} arg0_file_path
     *
     * @returns {Promise<number>}
     */
    async function verifyNaissance (arg0_file_path) {
      //Convert from parameters
      let file_path = path.resolve(arg0_file_path || path.join(svea_root, "saves/atlas_adm1.naissance"));

      //Guard clauses
      if (!fs.existsSync(file_path)) {
        console.error(`[F_verify_naissance_node] File not found: ${file_path}`);
        return 1;
      }

      //Declare local instance variables
      let feature_layers = 0;
      let geometries = 0;
      let has_map_settings = false;
      let probe_timestamps = [
        Date.getTimestamp({ year: -500, month: 7, day: 1, hour: 0, minute: 0 }),
        Date.getTimestamp({ year: 1000, month: 7, day: 1, hour: 0, minute: 0 }),
        Date.getTimestamp({ year: 1850, month: 7, day: 1, hour: 0, minute: 0 }),
        Date.getTimestamp({ year: 1975, month: 7, day: 1, hour: 0, minute: 0 }),
        Date.getTimestamp({ year: 2026, month: 1, day: 1, hour: 0, minute: 0 })
      ];
      let active_by_probe = {};
      let redundant_deltas = 0;
      let required_keys = ["state_id", "name", "endonym", "adm_level", "source"];

      for (let i = 0; i < probe_timestamps.length; i++)
        active_by_probe[probe_timestamps[i]] = 0;

      let rs = fs.createReadStream(file_path, { encoding: "utf8", highWaterMark: 4*1024*1024 });
      let rl = readline.createInterface({ input: rs, crlfDelay: Infinity });

      for await (let line of rl) {
        let clean = line.trim();
        if (!clean || clean === "{" || clean === "}") continue;
        if (clean.endsWith(",")) clean = clean.slice(0, -1);

        let colon_idx = clean.indexOf('":');
        if (colon_idx < 1 || clean[0] !== '"') continue;
        let key = clean.slice(1, colon_idx);
        let obj = JSON.parse(clean.slice(colon_idx + 2));

        if (key === "map_settings") {
          has_map_settings = true;
          continue;
        }
        if (obj.type === "feature") {
          feature_layers++;
          continue;
        }
        if (obj.class_name !== "GeometryPolygon") continue;

        geometries++;
        let kfs = obj.history;
        let timestamps = History.getTimestamps(kfs);
        if (timestamps.length === 0) {
          console.error(`[F_verify_naissance_node] Empty history on entity ${key}`);
          return 1;
        }

        //Verify History.cleanKeyframes produces zero additional removals without deep geometry cloning
        let wrapped = {};
        for (let i = 0; i < timestamps.length; i++) {
          let ts = timestamps[i];
          let orig = kfs[ts];
          let arr = Array.isArray(orig) ? orig.slice() : orig;
          if (Array.isArray(arr)) {
            if (arr[0] === "undefined") arr[0] = undefined;
            if (arr.length >= 2 && arr[1] === "undefined") arr[1] = undefined;
          }
          wrapped[ts] = { value: arr };
        }
        let before_count = Object.keys(wrapped).length;
        History.cleanKeyframes(wrapped);
        let after_count = Object.keys(wrapped).length;
        if (after_count !== before_count) {
          redundant_deltas += (before_count - after_count);
        }

        for (let i = 0; i < probe_timestamps.length; i++) {
          let pts = probe_timestamps[i];
          let resolved = History.getKeyframe(kfs, pts);
          if (resolved && resolved[0] && resolved[0] !== "undefined" && resolved[0] !== "null") {
            active_by_probe[pts]++;
            let props = resolved[2] || {};
            for (let x = 0; x < required_keys.length; x++) {
              let rk = required_keys[x];
              if (props[rk] === undefined || props[rk] === null || String(props[rk]).trim() === "") {
                console.error(`[F_verify_naissance_node] Missing ${rk} on entity ${key} at ts=${pts}`);
                return 1;
              }
            }
          }
        }
      }

      let report_obj = {
        file: file_path,
        has_map_settings: has_map_settings,
        feature_layers: feature_layers,
        geometries: geometries,
        redundant_keyframes_found_by_history_clean: redundant_deltas,
        active_counts_by_probe_ts: active_by_probe
      };
      console.log(JSON.stringify(report_obj, null, 2));

      if (!has_map_settings || feature_layers === 0 || geometries === 0 || redundant_deltas > 0) return 1;
      return 0;
    }

    let raw_argv = process.argv.slice(2);
    let single_idx = raw_argv.indexOf("--single");
    if (single_idx !== -1 && raw_argv[single_idx + 1]) {
      verifyNaissance(raw_argv[single_idx + 1]).then((arg0_rc) => process.exit(arg0_rc)).catch((arg0_err) => {
        console.error("[F_verify_naissance_node] Error:", arg0_err);
        process.exit(1);
      });
      return;
    }

    let targets = raw_argv.filter((arg0_v) => Boolean(arg0_v && String(arg0_v).trim()));
    if (targets.length === 0) {
      let saves_dir = path.join(svea_root, "saves");
      let uni_targets = fs.readdirSync(saves_dir)
        .filter((arg0_fn) => /^atlas_adm\d+\.naissance$/i.test(arg0_fn))
        .sort((arg0_a, arg1_b) => {
          let na = parseInt(arg0_a.replace(/\D+/g, ""), 10) || 0;
          let nb = parseInt(arg1_b.replace(/\D+/g, ""), 10) || 0;
          return na - nb;
        })
        .map((arg0_fn) => path.join(saves_dir, arg0_fn));
      let adm3_targets = fs.readdirSync(saves_dir)
        .filter((arg0_fn) => /^atlas_adm[3-9]_[a-z0-9_]+\.naissance$/i.test(arg0_fn))
        .sort()
        .map((arg0_fn) => path.join(saves_dir, arg0_fn));
      targets = uni_targets.concat(adm3_targets);
      if (targets.length === 0) {
        targets = [path.join(saves_dir, "atlas_adm1.naissance")];
      }
    }

    (async function () {
      if (targets.length <= 1) {
        for (let i = 0; i < targets.length; i++) {
          let code = await verifyNaissance(targets[i]);
          if (code !== 0) process.exit(code);
        }
        process.exit(0);
      }
      let outputs = new Array(targets.length);
      let codes = new Array(targets.length).fill(1);
      let next_i = 0;
      let max_w = Math.min(8, targets.length);
      let runWorker = async function () {
        while (next_i < targets.length) {
          let idx = next_i++;
          await new Promise((resolve, reject) => {
            let chunks = [];
            let ch = fork(__filename, ["--single", targets[idx]], { stdio: ["ignore", "pipe", "pipe", "ipc"] });
            ch.stdout.on("data", (d) => chunks.push(d));
            ch.stderr.on("data", (d) => process.stderr.write(d));
            ch.on("exit", (code) => {
              outputs[idx] = Buffer.concat(chunks).toString("utf8").trim();
              codes[idx] = code;
              resolve();
            });
            ch.on("error", reject);
          });
        }
      };
      let pool = [];
      for (let wi = 0; wi < max_w; wi++) pool.push(runWorker());
      await Promise.all(pool);
      for (let i = 0; i < outputs.length; i++) {
        if (outputs[i]) console.log(outputs[i]);
      }
      for (let i = 0; i < codes.length; i++) {
        if (codes[i] !== 0) process.exit(codes[i]);
      }
      process.exit(0);
    })().catch((arg0_err) => {
      console.error("[F_verify_naissance_node] Error:", arg0_err);
      process.exit(1);
    });
  })();
}
