//Import modules
let assert = require("assert");
let crypto = require("crypto");
let fs = require("fs");
let path = require("path");

let SVEA_ROOT = "f:/Active Projects/Project 1509 - SVEA";
let JSON5 = require(path.join(SVEA_ROOT, "node_modules/json5"));
let { reconciler_client } = require("./reconciler_client");

//Initialise functions
{
  let PROD_VISU_DIR = path.join(SVEA_ROOT, "histmap/5.data_visualisation/stadester/stadester_2.0");
  let PROD_META_DIR = "F:/Active Projects/Project 1436 - Dataview/data/stadester/stadester_2.0/city_metadata";
  let BENCH_SHARDS = ["08_saray.json", "06_castle.json", "03_preta.json"];

  let bench_runner = {
    /**
     * Computes percentile p in [0, 1] from a numeric array.
     * @alias bench_runner.percentile
     *
     * @param {Array<number>} arg0_vals
     * @param {number} arg1_p
     *
     * @returns {number}
     */
    percentile (arg0_vals, arg1_p) {
      if (!arg0_vals || arg0_vals.length === 0) return 0;
      let sorted = [...arg0_vals].sort(function (arg0_a, arg1_b) { return arg0_a - arg1_b; });
      let idx = Math.min(sorted.length - 1, Math.max(0, Math.ceil(arg1_p*sorted.length) - 1));
      return Number(sorted[idx].toFixed(2));
    },

    /**
     * Stages real production shards into an isolated multi-target sandbox for realistic benchmarking.
     * @alias bench_runner.prepareSandbox
     *
     * @param {string} arg0_bench_dir
     *
     * @returns {Object}
     */
    prepareSandbox (arg0_bench_dir) {
      let visu_dir = path.join(arg0_bench_dir, "visu");
      let transform_dir = path.join(arg0_bench_dir, "transform");
      let dv_dir = path.join(arg0_bench_dir, "dv");
      let meta_dir = path.join(dv_dir, "city_metadata");
      let state_dir = path.join(arg0_bench_dir, "reconciler_state");

      for (let d of [visu_dir, transform_dir, dv_dir, meta_dir, state_dir]) {
        fs.mkdirSync(d, { recursive: true });
      }

      let sample_targets = {};
      let single_target_bytes = 0;

      for (let sf of BENCH_SHARDS) {
        let src_sp = path.join(PROD_VISU_DIR, sf);
        let raw_txt = fs.readFileSync(src_sp, "utf8");
        single_target_bytes += Buffer.byteLength(raw_txt, "utf8");
        let parsed = JSON.parse(raw_txt);
        let keys = Object.keys(parsed);
        sample_targets[sf] = keys.slice(0, 12);

        for (let dst of [visu_dir, transform_dir, dv_dir]) {
          fs.copyFileSync(src_sp, path.join(dst, sf));
        }

        let src_mp = path.join(PROD_META_DIR, sf);
        fs.copyFileSync(src_mp, path.join(meta_dir, sf));
      }

      let prod_man = JSON.parse(fs.readFileSync(path.join(PROD_VISU_DIR, "stadester_manifest.json"), "utf8"));
      let bench_man = Object.assign({}, prod_man, {
        regions: prod_man.regions.filter(function (arg0_r) {
          return (arg0_r.files || []).some(function (arg0_f) { return BENCH_SHARDS.includes(arg0_f); });
        })
      });
      for (let dst of [visu_dir, transform_dir, dv_dir]) {
        fs.writeFileSync(path.join(dst, "stadester_manifest.json"), JSON.stringify(bench_man, null, 2), "utf8");
      }

      let prod_cm = JSON.parse(fs.readFileSync(path.join(PROD_META_DIR, "city_metadata_manifest.json"), "utf8"));
      let bench_cm = Object.assign({}, prod_cm, {
        shards: prod_cm.shards.filter(function (arg0_s) { return BENCH_SHARDS.includes(arg0_s.file); })
      });
      fs.writeFileSync(path.join(meta_dir, "city_metadata_manifest.json"), JSON.stringify(bench_cm, null, 2), "utf8");

      let base_cfg = JSON5.parse(fs.readFileSync(path.resolve(__dirname, "../config/reconciler_config.json5"), "utf8"));
      base_cfg.paths.visu_dir = visu_dir;
      base_cfg.paths.transform_dir = transform_dir;
      base_cfg.paths.dv_dir = dv_dir;
      base_cfg.paths.meta_dir = meta_dir;
      base_cfg.paths.state_dir = state_dir;
      base_cfg.paths.history_path = path.join(arg0_bench_dir, "auditor_history.jsonl");
      base_cfg.paths.compile_enabled = false;

      let cfg_path = path.join(arg0_bench_dir, "bench_config.json5");
      fs.writeFileSync(cfg_path, JSON.stringify(base_cfg, null, 2), "utf8");

      return {
        cfg_path: cfg_path,
        dv_dir: dv_dir,
        sample_targets: sample_targets,
        single_target_bytes: single_target_bytes,
        state_dir: state_dir,
        visu_dir: visu_dir
      };
    },

    /**
     * Runs a concurrent N-swarm diff wave and collects latency, CPU, RAM, and GPU telemetry.
     * @alias bench_runner.runWave
     *
     * @param {Object} arg0_opts
     * @param {Object} arg1_targets
     * @param {number} arg2_swarm_count
     * @param {number} arg3_diffs_per_swarm
     * @param {number} arg4_wave_tag
     *
     * @returns {Promise<Object>}
     */
    async runWave (arg0_opts, arg1_targets, arg2_swarm_count, arg3_diffs_per_swarm, arg4_wave_tag) {
      let h_before = (await reconciler_client.ensureDaemon(arg0_opts)).health;
      let start_ms = Date.now();
      let ack_latencies = [];
      let commit_latencies = [];
      let expected_markers = [];

      let sampling = true;
      let sample_peak_rss = h_before.rss_mb;
      let poller = (async () => {
        while (sampling) {
          try {
            let dinfo = reconciler_client.readDaemonInfo(arg0_opts.state_dir);
            if (dinfo) {
              let h = (await reconciler_client.httpRequest(dinfo, "GET", "/health", null, 2000)).body;
              if (h && h.rss_mb) sample_peak_rss = Math.max(sample_peak_rss, Number(h.rss_mb), Number(h.peak_rss_mb || 0));
            }
          } catch (e) {}
          await reconciler_client.sleep(100);
        }
      })();

      let submitPromises = [];
      for (let s = 0; s < arg2_swarm_count; s++) {
        let swarm_id = `bench_sw_${arg4_wave_tag}_${s + 1}`;
        for (let k = 0; k < arg3_diffs_per_swarm; k++) {
          let sf = BENCH_SHARDS[(s + k) % BENCH_SHARDS.length];
          let keys = arg1_targets[sf];
          let city_key = keys[(s*arg3_diffs_per_swarm + k) % keys.length];
          let marker_field = `_bench_mark_${arg4_wave_tag}_${s}_${k}`;
          let marker_val = `${swarm_id}:${k}`;
          expected_markers.push({ field: marker_field, key: city_key, shard: sf, value: marker_val });

          let payload = {
            meta_ops: [
              {
                add: [`BenchAlias_${arg4_wave_tag}_${s}_${k}`],
                key: city_key,
                op: "patch_other_names",
                shard: sf
              }
            ],
            shard_ops: [
              {
                fields: { [marker_field]: marker_val },
                key: city_key,
                op: "patch_fields",
                shard: sf
              }
            ],
            swarm_id: swarm_id
          };

          let t0 = Date.now();
          let p = reconciler_client.submitDiff(payload, arg0_opts).then(function (arg0_res) {
            ack_latencies.push(Date.now() - t0);
            return { job_id: arg0_res.job_id, t0: t0 };
          });
          submitPromises.push(p);
        }
      }

      let queued = await Promise.all(submitPromises);
      await Promise.all(queued.map(async function (arg0_q) {
        await reconciler_client.waitJob(arg0_q.job_id, arg0_opts);
        commit_latencies.push(Date.now() - arg0_q.t0);
      }));

      sampling = false;
      await poller;

      let end_ms = Date.now();
      let h_after = (await reconciler_client.ensureDaemon(arg0_opts)).health;
      let wall_ms = Math.max(1, end_ms - start_ms);
      let cpu_delta_ms = ((Number(h_after.cpu_user_us) + Number(h_after.cpu_system_us)) - (Number(h_before.cpu_user_us) + Number(h_before.cpu_system_us)))/1000;
      let cpu_cores = Math.max(1, Number(h_after.cpu_count || 1));
      let avg_cpu_pct = Number(((cpu_delta_ms/wall_ms)*100/cpu_cores).toFixed(2));
      let single_core_cpu_pct = Number(((cpu_delta_ms/wall_ms)*100).toFixed(2));

      // Verify 100% valid JSON + zero lost edits on disk (sequential single-shard verification to keep test harness clean)
      let lost_edits = 0;
      let markers_by_shard = new Map();
      for (let m of expected_markers) {
        if (!markers_by_shard.has(m.shard)) markers_by_shard.set(m.shard, []);
        markers_by_shard.get(m.shard).push(m);
      }
      for (let sf of BENCH_SHARDS) {
        let parsed = JSON.parse(fs.readFileSync(path.join(arg0_opts.dv_dir, sf), "utf8"));
        let checks = markers_by_shard.get(sf) || [];
        for (let m of checks) {
          let rec = parsed[m.key];
          if (!rec || rec[m.field] !== m.value) lost_edits++;
        }
        parsed = null;
      }

      return {
        ack_p50_ms: this.percentile(ack_latencies, 0.5),
        ack_p95_ms: this.percentile(ack_latencies, 0.95),
        ack_p99_ms: this.percentile(ack_latencies, 0.99),
        avg_cpu_pct: avg_cpu_pct,
        commit_p50_ms: this.percentile(commit_latencies, 0.5),
        commit_p95_ms: this.percentile(commit_latencies, 0.95),
        commit_p99_ms: this.percentile(commit_latencies, 0.99),
        diffs_total: queued.length,
        gpu_pct: h_after.gpu_pct,
        lost_edits: lost_edits,
        peak_rss_mb: Number(Math.max(sample_peak_rss, Number(h_after.peak_rss_mb)).toFixed(2)),
        single_core_cpu_pct: single_core_cpu_pct,
        swarms: arg2_swarm_count,
        wall_ms: wall_ms
      };
    },

    /**
     * Executes full benchmark suite across 4-swarm and 8-swarm waves and asserts resource budgets.
     * @alias bench_runner.runBenchmark
     */
    async runBenchmark () {
      let bench_dir = path.join(SVEA_ROOT, "tests/alignment", `_bench_sandbox_${process.pid}`);
      let setup = this.prepareSandbox(bench_dir);
      let c_opts = { config_path: setup.cfg_path, dv_dir: setup.dv_dir, skip_compile: true, state_dir: setup.state_dir };

      try {
        let started = await reconciler_client.ensureDaemon(c_opts);
        let idle_rss_mb = Number(started.health.rss_mb);

        let wave_4 = await this.runWave(c_opts, setup.sample_targets, 4, 5, 1);
        let wave_8 = await this.runWave(c_opts, setup.sample_targets, 8, 5, 2);

        await reconciler_client.sleep(300);
        let post_health = (await reconciler_client.ensureDaemon(c_opts)).health;
        let total_diffs = wave_4.diffs_total + wave_8.diffs_total;
        let diff_bytes = Number(post_health.diff_bytes_received);
        let naive_full_sync_bytes = setup.single_target_bytes*3*(4 + 8);
        let io_bytes_written = Number(post_health.io_bytes_written);

        let report = {
          budgets: {
            avg_cpu_pct_max: 30,
            gpu_pct_exact: 0,
            idle_rss_mb_max: 120,
            lost_edits_exact: 0,
            peak_rss_mb_max: 650
          },
          diff_bytes_received: diff_bytes,
          gpu_pct: post_health.gpu_pct,
          idle_rss_mb: idle_rss_mb,
          io_bytes_written: io_bytes_written,
          io_reduction_ratio: Number((naive_full_sync_bytes/Math.max(1, io_bytes_written)).toFixed(2)),
          lost_edits: wave_4.lost_edits + wave_8.lost_edits,
          naive_full_sync_bytes_est: naive_full_sync_bytes,
          payload_vs_naive_ratio: Number((naive_full_sync_bytes/Math.max(1, diff_bytes)).toFixed(1)),
          peak_rss_mb: Number(post_health.peak_rss_mb),
          post_flush_rss_mb: Number(post_health.rss_mb),
          priority: post_health.priority,
          shards_staged_mb: Number((setup.single_target_bytes/(1024*1024)).toFixed(2)),
          total_diffs_committed: total_diffs,
          wave_4_swarms: wave_4,
          wave_8_swarms: wave_8
        };

        assert.ok(report.idle_rss_mb <= 120, `idle_rss_mb=${report.idle_rss_mb} > 120`);
        assert.ok(report.peak_rss_mb <= 650, `peak_rss_mb=${report.peak_rss_mb} > 650`);
        assert.ok(Math.max(wave_4.avg_cpu_pct, wave_8.avg_cpu_pct) <= 30, `avg_cpu_pct exceeded 30%`);
        assert.strictEqual(report.gpu_pct, 0, "gpu_pct must be 0");
        assert.strictEqual(report.lost_edits, 0, "lost_edits must be 0");

        report.ok = true;
        console.log(JSON.stringify(report, null, 2));
      } finally {
        await reconciler_client.shutdownDaemon(c_opts);
        if (fs.existsSync(bench_dir)) {
          fs.rmSync(bench_dir, { force: true, recursive: true });
        }
      }
    }
  };

  if (require.main === module) {
    bench_runner.runBenchmark().catch(function (arg0_err) {
      console.error(`[benchmark_reconciler] FAILED: ${arg0_err.stack || arg0_err.message}`);
      process.exit(1);
    });
  }
}
