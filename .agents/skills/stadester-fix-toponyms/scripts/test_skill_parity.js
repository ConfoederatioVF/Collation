//Import modules
let assert = require("assert");
let crypto = require("crypto");
let fs = require("fs");
let path = require("path");

let SVEA_ROOT = "f:/Active Projects/Project 1509 - SVEA";
let { reconciler_client } = require("./reconciler_client");
let { round_driver } = require("./run_steering_round");
let { gate_validator } = require(path.join(SVEA_ROOT, "tests/alignment/validate_steering_gate"));
let { manifest_verifier } = require(path.join(SVEA_ROOT, "tests/alignment/verify_rendered_manifest"));

//Initialise functions
{
  let CONTRACT_PATH = path.join(SVEA_ROOT, "tests/alignment/STEERING_CONTRACT.json5");
  let SKILL_MD_PATH = path.resolve(__dirname, "../SKILL.md");

  let parity_suite = {
    /**
     * Builds deterministic synthetic 3-target + metadata sandbox fixtures mirroring Stadester 2.0 manifests.
     * @alias parity_suite.createSandboxFixtures
     *
     * @param {string} arg0_sandbox_dir
     *
     * @returns {Object}
     */
    createSandboxFixtures (arg0_sandbox_dir) {
      //Convert from parameters
      let sandbox_dir = arg0_sandbox_dir;

      //Declare local instance variables
      let cache_dir = path.join(sandbox_dir, "cache");
      let dv_dir = path.join(sandbox_dir, "dv_stadester");
      let global_scan_path = path.join(sandbox_dir, "global_toponymy_scan_report.json");
      let history_path = path.join(sandbox_dir, "auditor_history.jsonl");
      let meta_dir = path.join(dv_dir, "city_metadata");
      let retention_audit_path = path.join(sandbox_dir, "retention_baseline_audit.json");
      let sandbox_dirs_json = path.join(sandbox_dir, "sandbox_dirs.json");
      let signoff_path = path.join(sandbox_dir, "auditor_signoff.json");
      let state_dir = path.join(sandbox_dir, "reconciler_state");
      let swarms_dir = path.join(sandbox_dir, "swarms");
      let transform_dir = path.join(sandbox_dir, "transform_stadester");
      let visu_dir = path.join(sandbox_dir, "visu_stadester");

      //Function body
      for (let d of [cache_dir, dv_dir, meta_dir, state_dir, swarms_dir, transform_dir, visu_dir]) {
        fs.mkdirSync(d, { recursive: true });
      }

      let saray_shard = {
        "CanonSite-KZ": {
          coords: [43.3, 68.25],
          country: "Kazakhstan",
          key: "CanonSite-KZ",
          name: "CanonSite",
          other_names: ["CanonOld"],
          population: { "1200": 3500 },
          sources: ["UUD"]
        },
        "DupSite-KZ": {
          coords: [43.31, 68.26],
          country: "Kazakhstan",
          key: "DupSite-KZ",
          name: "DupSite",
          other_names: ["DupAlias"],
          population: { "1300": 4200 },
          sources: ["UUD"]
        },
        "MultiField-KZ": {
          coords: [43.5, 68.5],
          country: "Kazakhstan",
          key: "MultiField-KZ",
          name: "MultiField",
          other_names: ["OrigAlias"],
          population: { "1000": 1500 },
          sources: ["UUD"]
        }
      };

      let magnetic_shard = {
        "Orleans-France": {
          coords: [47.9, 1.9],
          country: "France",
          key: "Orleans-France",
          name: "Cenabum Aureliani",
          other_names: [],
          population: { "-588": 34600, "2025": 116000 },
          sources: ["UUD"]
        },
        "Roma-Italy": {
          coords: [41.9, 12.5],
          country: "Italy",
          key: "Roma-Italy",
          name: "Roma",
          other_names: [],
          population: { "-588": 82600, "2025": 2870000 },
          sources: ["UUD"]
        }
      };

      let saray_buf = Buffer.from(JSON.stringify(saray_shard), "utf8");
      let mag_buf = Buffer.from(JSON.stringify(magnetic_shard), "utf8");
      for (let target_dir of [visu_dir, transform_dir, dv_dir]) {
        fs.writeFileSync(path.join(target_dir, "08_saray.json"), saray_buf);
        fs.writeFileSync(path.join(target_dir, "10_magnetic_10.json"), mag_buf);
      }

      let total_cities = Object.keys(saray_shard).length + Object.keys(magnetic_shard).length;
      let stadester_manifest = {
        format: "stadester_viscount_v1",
        generated_at: new Date().toISOString(),
        regions: [
          { bytes: saray_buf.length, count: Object.keys(saray_shard).length, files: ["08_saray.json"], key: "SARAY", order: 8, slug: "saray" },
          { bytes: mag_buf.length, count: Object.keys(magnetic_shard).length, files: ["10_magnetic_10.json"], key: "MAGNETIC", order: 10, slug: "magnetic" }
        ],
        total_cities: total_cities,
        total_entries: total_cities,
        version: "2.0"
      };
      for (let target_dir of [visu_dir, transform_dir, dv_dir]) {
        fs.writeFileSync(path.join(target_dir, "stadester_manifest.json"), JSON.stringify(stadester_manifest, null, 2), "utf8");
      }

      let meta_saray = [
        {
          coords: [68.25, 43.3],
          country: "Kazakhstan",
          historical_names: [{ date: "1200.1.1", name: "CanonSite" }],
          key: "CanonSite-KZ",
          name: "CanonSite",
          other_names: ["CanonOld"],
          region_shard: "SARAY"
        },
        {
          coords: [68.26, 43.31],
          country: "Kazakhstan",
          historical_names: [{ date: "1300.1.1", name: "DupSite" }],
          key: "DupSite-KZ",
          name: "DupSite",
          other_names: ["DupAlias"],
          region_shard: "SARAY"
        },
        {
          coords: [68.5, 43.5],
          country: "Kazakhstan",
          historical_names: [{ date: "1000.1.1", name: "MultiField" }],
          key: "MultiField-KZ",
          name: "MultiField",
          other_names: ["OrigAlias"],
          region_shard: "SARAY"
        }
      ];
      let meta_mag = [
        {
          coords: [1.9, 47.9],
          country: "France",
          historical_names: [{ date: "-588.1.1", name: "Cenabum Aureliani" }],
          key: "Orleans-France",
          name: "Orleans",
          other_names: [],
          region_shard: "MAGNETIC"
        }
      ];
      let meta_saray_buf = Buffer.from(JSON.stringify(meta_saray), "utf8");
      let meta_mag_buf = Buffer.from(JSON.stringify(meta_mag), "utf8");
      fs.writeFileSync(path.join(meta_dir, "08_saray.json"), meta_saray_buf);
      fs.writeFileSync(path.join(meta_dir, "10_magnetic.json"), meta_mag_buf);

      let now_iso = new Date().toISOString();
      let cm_man = {
        dataset: "stadester_2.0",
        generated_at_gmt0: now_iso,
        schema_version: "2.0",
        shards: [
          {
            count: meta_saray.length,
            file: "08_saray.json",
            key: "SARAY",
            sha256: crypto.createHash("sha256").update(meta_saray_buf).digest("hex"),
            tier: 1
          },
          {
            count: meta_mag.length,
            file: "10_magnetic.json",
            key: "MAGNETIC",
            sha256: crypto.createHash("sha256").update(meta_mag_buf).digest("hex"),
            tier: 1
          }
        ],
        total_entries: meta_saray.length + meta_mag.length,
        total_records: meta_saray.length + meta_mag.length,
        updated_at_gmt0: now_iso
      };
      fs.writeFileSync(path.join(meta_dir, "city_metadata_manifest.json"), JSON.stringify(cm_man, null, 2), "utf8");

      let cache_man_path = path.join(cache_dir, "cache_manifest.json");
      fs.writeFileSync(cache_man_path, JSON.stringify({
        shards: {
          "08_saray": { size: saray_buf.length },
          "10_magnetic_10": { size: mag_buf.length }
        }
      }, null, 2), "utf8");

      fs.writeFileSync(global_scan_path, JSON.stringify({
        info_counters: { no_meta_pre1500: 0 },
        ok: true,
        total_defects: 0
      }, null, 2), "utf8");
      fs.writeFileSync(retention_audit_path, JSON.stringify({
        ok: true,
        total_defects: 0
      }, null, 2), "utf8");
      fs.writeFileSync(history_path, "", "utf8");

      fs.writeFileSync(sandbox_dirs_json, JSON.stringify({
        cache_man_path: cache_man_path,
        dv_dir: dv_dir,
        expected_cache_shards: 2,
        meta_dir: meta_dir,
        transform_dir: transform_dir,
        visu_dir: visu_dir
      }, null, 2), "utf8");

      let prod_cfg = JSON.parse(JSON.stringify(require("fs").readFileSync(path.resolve(__dirname, "../config/reconciler_config.json5"), "utf8")));
      let JSON5 = require(path.join(SVEA_ROOT, "node_modules/json5"));
      let parsed_cfg = JSON5.parse(prod_cfg);
      parsed_cfg.daemon.compile_debounce_ms = 100;
      parsed_cfg.paths.visu_dir = visu_dir;
      parsed_cfg.paths.transform_dir = transform_dir;
      parsed_cfg.paths.dv_dir = dv_dir;
      parsed_cfg.paths.meta_dir = meta_dir;
      parsed_cfg.paths.history_path = history_path;
      parsed_cfg.paths.state_dir = state_dir;
      parsed_cfg.paths.swarms_dir = swarms_dir;
      parsed_cfg.paths.compile_enabled = false;

      let cfg_path = path.join(sandbox_dir, "sandbox_reconciler_config.json5");
      fs.writeFileSync(cfg_path, JSON.stringify(parsed_cfg, null, 2), "utf8");

      //Return statement
      return {
        cache_man_path: cache_man_path,
        cfg_path: cfg_path,
        dv_dir: dv_dir,
        global_scan_path: global_scan_path,
        history_path: history_path,
        meta_dir: meta_dir,
        retention_audit_path: retention_audit_path,
        sandbox_dirs_json: sandbox_dirs_json,
        signoff_path: signoff_path,
        state_dir: state_dir,
        swarms_dir: swarms_dir,
        transform_dir: transform_dir,
        visu_dir: visu_dir
      };
    },

    /**
     * Emits synthetic .labels.json sidecar files matching assigned panel_spec panels for gate verification.
     * @alias parity_suite.writePanelSidecars
     *
     * @param {string} arg0_png_dir
     * @param {Array<Object>} arg1_panels
     * @param {number} arg2_binary_total
     * @param {boolean} arg3_fixed_orleans
     *
     * @returns {Array<Object>}
     */
    writePanelSidecars (arg0_png_dir, arg1_panels, arg2_binary_total, arg3_fixed_orleans) {
      let sidecars = [];
      for (let i = 0; i < arg1_panels.length; i++) {
        let pan = arg1_panels[i];
        let is_holocene = Number(pan.year) <= -6000;
        let labels = [
          { country: "Italy", isCapital: true, key: "Roma-Italy", label: "Roma", lat: 41.9, lng: 12.5, pop: is_holocene ? 32 : 82600 },
          { country: "France", isCapital: false, key: "Lyon-France", label: "Lugdunon", lat: 45.76, lng: 4.83, pop: is_holocene ? 28 : 3200 },
          { country: "Spain", isCapital: false, key: "Cadiz-Spain", label: "Gadir", lat: 36.5, lng: -6.28, pop: is_holocene ? 41 : 4500 },
          { country: "Greece", isCapital: true, key: "Athens-Greece", label: "Athenai", lat: 37.98, lng: 23.72, pop: is_holocene ? 45 : 95000 },
          { country: "Turkey", isCapital: false, key: "Miletus-Turkey", label: "Miletos", lat: 37.53, lng: 27.27, pop: is_holocene ? 24 : 24000 }
        ];
        if (pan.id === "05_gaul_med_588bc") {
          labels.push({
            country: "France",
            isCapital: false,
            key: "Orleans-France",
            label: arg3_fixed_orleans ? "Cenabum" : "Cenabum Aureliani",
            lat: 47.9,
            lng: 1.9,
            pop: arg3_fixed_orleans ? 2100 : 34600
          });
        }
        let sc = {
          bbox: pan.bbox,
          binary_total_entries: arg2_binary_total,
          labels: labels,
          panel_id: pan.id,
          png_sha256: crypto.createHash("sha256").update(`${pan.id}:${arg3_fixed_orleans}`).digest("hex"),
          region: pan.region,
          total_active_in_bbox: labels.length,
          year: pan.year
        };
        fs.writeFileSync(path.join(arg0_png_dir, `${pan.id}.labels.json`), JSON.stringify(sc, null, 2), "utf8");
        sidecars.push(sc);
      }
      return sidecars;
    },

    /**
     * Generates Pro visual receipts for all prepared batches.
     * @alias parity_suite.writeVisualReceipts
     *
     * @param {string} arg0_receipts_dir
     * @param {Array<Object>} arg1_batches
     * @param {string} arg2_png_dir
     * @param {Object} arg3_options
     *
     * @returns {Array<string>}
     */
    writeVisualReceipts (arg0_receipts_dir, arg1_batches, arg2_png_dir, arg3_options) {
      let opts = (arg3_options) ? arg3_options : {};
      let paths_out = [];

      for (let i = 0; i < arg1_batches.length; i++) {
        let b = arg1_batches[i];
        let panel_audits = [];
        for (let x = 0; x < b.filenames.length; x++) {
          let fname = b.filenames[x];
          let sidecar = JSON.parse(fs.readFileSync(path.join(arg2_png_dir, fname.replace(/\.png$/i, ".labels.json")), "utf8"));
          let gt = sidecar.labels || [];
          let keep_n = (opts.skim_first && i === 0 && x === 0) ? Math.floor(gt.length*0.65) : gt.length;
          let defects = [];
          let trans = gt.slice(0, keep_n).map(function (arg0_l) {
            let has_err = Boolean(opts.fail_gaul && fname === "05_gaul_med_588bc.png" && arg0_l.label === "Cenabum Aureliani");
            if (has_err) defects.push("Pre-conquest Roman compound name Cenabum Aureliani at 588 BC");
            return {
              era_toponym_ok: !has_err,
              hygiene_ok: true,
              issue: has_err ? "Pre-conquest compound name" : null,
              label: arg0_l.label,
              pop: String(arg0_l.pop),
              pop_plausibility_ok: !has_err,
              spatial_ok: true
            };
          });
          panel_audits.push({
            defects: defects,
            defects_found: defects.length,
            filename: fname,
            transcribed_labels: trans,
            year: sidecar.year
          });
        }

        let cid = (opts.reuse_cid && i === 0) ? opts.reuse_cid : crypto.randomUUID();
        let rec = {
          approved: panel_audits.every(function (arg0_p) { return arg0_p.defects_found === 0; }),
          conversationId: cid,
          model: "pro",
          panel_audits: panel_audits,
          total_defects: panel_audits.reduce(function (arg0_s, arg1_p) { return arg0_s + arg1_p.defects_found; }, 0)
        };
        let rpath = path.join(arg0_receipts_dir, `${opts.prefix || "vis"}_batch_${i + 1}.json`);
        fs.writeFileSync(rpath, JSON.stringify(rec, null, 2), "utf8");
        paths_out.push(rpath);
      }

      return paths_out;
    },

    /**
     * Executes the full parity and multi-swarm concurrency suite in an isolated sandbox.
     * @alias parity_suite.runAll
     */
    async runAll () {
      let sandbox_dir = path.join(SVEA_ROOT, "tests/alignment", `_parity_sandbox_${process.pid}`);
      let fix = this.createSandboxFixtures(sandbox_dir);
      let c_opts = { config_path: fix.cfg_path, skip_compile: true, state_dir: fix.state_dir };
      let results = {};

      try {
        // 1. Skill frontmatter & zero-stop-hook check
        let skill_txt = fs.readFileSync(SKILL_MD_PATH, "utf8");
        assert.ok(skill_txt.includes("name: stadester-fix-toponyms"), "SKILL.md missing skill name");
        assert.ok(skill_txt.includes("disable-model-invocation: true"), "SKILL.md missing disable-model-invocation: true");
        let driver_txt = fs.readFileSync(path.resolve(__dirname, "./run_steering_round.js"), "utf8");
        assert.strictEqual(driver_txt.includes("check_round_stop_hook"), false, "run_steering_round.js must not invoke check_round_stop_hook");
        results.frontmatter_and_no_stop_hook = "PASS";

        // 2. Singleton auto-launch race safety check
        let [e1, e2] = await Promise.all([
          reconciler_client.ensureDaemon(c_opts),
          reconciler_client.ensureDaemon(c_opts)
        ]);
        assert.strictEqual(e1.daemon.pid, e2.daemon.pid, "Concurrent ensureDaemon spawned duplicate daemons");
        assert.strictEqual(e1.health.gpu_pct, 0, "Daemon GPU usage must be 0");
        assert.strictEqual(e1.health.priority, "BELOW_NORMAL", "Daemon priority must be BELOW_NORMAL");
        results.singleton_auto_launch = { ok: true, pid: e1.daemon.pid, port: e1.daemon.port };

        // 3. Unbounded >50 test check (Round 55 prepare succeeds when max_rounds omitted) + max_rounds=2 test cap
        let r55 = await round_driver.prepareRound(Object.assign({
          mode: "parallel_slice",
          round: 55,
          skip_export: true,
          swarm_id: "unbounded_probe",
          swarm_root: fix.swarms_dir
        }, c_opts));
        assert.strictEqual(r55.ok, true, "Production mode should not stop at Round 50+");
        await reconciler_client.releaseLease({ swarm_id: "unbounded_probe" }, c_opts);

        let r3_cap = await round_driver.prepareRound(Object.assign({
          max_rounds: 2,
          mode: "parallel_slice",
          round: 3,
          skip_export: true,
          swarm_id: "cap_probe",
          swarm_root: fix.swarms_dir
        }, c_opts));
        assert.strictEqual(r3_cap.ok, false, "Test max_rounds=2 cap must stop at round 3");
        results.round_limit_semantics = "PASS";

        // 4. 2-Round Steering Parity (max_rounds = 2)
        let r1_prep = await round_driver.prepareRound(Object.assign({
          cells: 6,
          max_rounds: 2,
          mode: "full_certification",
          round: 1,
          skip_export: true,
          swarm_id: "cert_swarm",
          swarm_root: fix.swarms_dir
        }, c_opts));
        assert.strictEqual(r1_prep.ok, true, `Round 1 prepare failed: ${JSON.stringify(r1_prep)}`);
        assert.strictEqual(r1_prep.panels_assigned, 38, "Full certification must assign 32 canonical + 6 random = 38 panels");
        assert.strictEqual(r1_prep.batch_count, 7, "38 panels <= 6/batch must produce 7 batches");

        let r1_spec = JSON.parse(fs.readFileSync(r1_prep.panel_spec_path, "utf8"));
        this.writePanelSidecars(r1_prep.png_dir, r1_spec, 5, false);

        let r1_man = manifest_verifier.run([], { out_path: r1_prep.manifest_audit_path, png_dir: r1_prep.png_dir });
        assert.strictEqual(r1_man.ok, false, "Round 1 verify_rendered_manifest should flag pre-TPQ Cenabum Aureliani");

        let r1_vis = this.writeVisualReceipts(r1_prep.receipts_dir, r1_prep.batches, r1_prep.png_dir, { fail_gaul: true, prefix: "r1" });
        let r1_chk = await round_driver.checkReceipts(Object.assign({
          history_path: fix.history_path,
          png_dir: r1_prep.png_dir,
          swarm_id: "cert_swarm",
          visual_receipts: r1_vis
        }, c_opts));
        assert.strictEqual(r1_chk.passed, false, "Round 1 must reject due to visual defect");
        assert.strictEqual(r1_chk.redteam_allowed, false, "Red-Team must NOT run after Round 1 failure");
        assert.strictEqual(r1_chk.retired_ids.length, 7, "All 7 Round 1 visual IDs must retire immediately");

        let r1_gate = gate_validator.validateAndSign(r1_vis, "", Object.assign(JSON.parse(fs.readFileSync(fix.sandbox_dirs_json, "utf8")), {
          contract_path: CONTRACT_PATH,
          global_scan_path: fix.global_scan_path,
          history_path: fix.history_path,
          manifest_audit_path: r1_prep.manifest_audit_path,
          png_dir: r1_prep.png_dir,
          retention_audit_path: fix.retention_audit_path,
          signoff_path: fix.signoff_path,
          state_dir: fix.state_dir
        }));
        assert.strictEqual(r1_gate.ok, false, "validate_steering_gate must block sign-off on Round 1");
        assert.strictEqual(fs.existsSync(fix.signoff_path), false, "auditor_signoff.json must not be written in Round 1");

        // Anti-skim + ID non-reuse checks against Round 2 prep
        let skim_vis = this.writeVisualReceipts(r1_prep.receipts_dir, r1_prep.batches, r1_prep.png_dir, { prefix: "skim", skim_first: true });
        let skim_gate = gate_validator.validateAndSign(skim_vis, "", Object.assign(JSON.parse(fs.readFileSync(fix.sandbox_dirs_json, "utf8")), {
          contract_path: CONTRACT_PATH,
          global_scan_path: fix.global_scan_path,
          history_path: fix.history_path,
          manifest_audit_path: r1_prep.manifest_audit_path,
          png_dir: r1_prep.png_dir,
          retention_audit_path: fix.retention_audit_path,
          signoff_path: fix.signoff_path,
          state_dir: fix.state_dir
        }));
        assert.ok(skim_gate.errors.some(function (arg0_e) { return arg0_e.includes("Skim rejected"); }), "Anti-skim gate must reject <85% recall");

        let reuse_vis = this.writeVisualReceipts(r1_prep.receipts_dir, r1_prep.batches, r1_prep.png_dir, {
          prefix: "reuse",
          reuse_cid: r1_chk.retired_ids[0]
        });
        let reuse_gate = gate_validator.validateAndSign(reuse_vis, "", Object.assign(JSON.parse(fs.readFileSync(fix.sandbox_dirs_json, "utf8")), {
          contract_path: CONTRACT_PATH,
          global_scan_path: fix.global_scan_path,
          history_path: fix.history_path,
          manifest_audit_path: r1_prep.manifest_audit_path,
          png_dir: r1_prep.png_dir,
          retention_audit_path: fix.retention_audit_path,
          signoff_path: fix.signoff_path,
          state_dir: fix.state_dir
        }));
        assert.ok(reuse_gate.errors.some(function (arg0_e) { return arg0_e.includes("Reused/banned visual auditor conversationId"); }), "Must block retired ID reuse");

        // Round 2: Remediate Orleans-France via Reconciler FIFO diff queue
        let fix_sub = await reconciler_client.submitDiff({
          meta_ops: [
            {
              historical_names: [{ date: "-588.1.1", name: "Cenabum" }],
              key: "Orleans-France",
              op: "set_historical_names",
              shard: "10_magnetic.json"
            }
          ],
          shard_ops: [
            {
              fields: { name: "Cenabum" },
              key: "Orleans-France",
              op: "patch_fields",
              shard: "10_magnetic_10.json"
            },
            {
              key: "Orleans-France",
              op: "patch_population",
              shard: "10_magnetic_10.json",
              years: { "-588": 2100 }
            }
          ],
          swarm_id: "cert_swarm"
        }, c_opts);
        assert.strictEqual(fix_sub.http_status, 202, "submitDiff must return non-blocking 202 Accepted");
        let fix_done = await reconciler_client.waitJob(fix_sub.job_id, c_opts);
        assert.strictEqual(fix_done.job.status, "committed", "Round 2 fix diff must commit cleanly");

        // Verify 3-target mirror & manifest parity
        let v_mag = JSON.parse(fs.readFileSync(path.join(fix.visu_dir, "10_magnetic_10.json"), "utf8"));
        let d_mag = JSON.parse(fs.readFileSync(path.join(fix.dv_dir, "10_magnetic_10.json"), "utf8"));
        let t_mag = JSON.parse(fs.readFileSync(path.join(fix.transform_dir, "10_magnetic_10.json"), "utf8"));
        assert.strictEqual(v_mag["Orleans-France"].name, "Cenabum");
        assert.strictEqual(d_mag["Orleans-France"].population["-588"], 2100);
        assert.strictEqual(t_mag["Orleans-France"].population["-588"], 2100);
        fs.writeFileSync(fix.cache_man_path, JSON.stringify({
          shards: {
            "08_saray": { size: fs.statSync(path.join(fix.dv_dir, "08_saray.json")).size },
            "10_magnetic_10": { size: fs.statSync(path.join(fix.dv_dir, "10_magnetic_10.json")).size }
          }
        }, null, 2), "utf8");

        let r2_prep = await round_driver.prepareRound(Object.assign({
          cells: 6,
          max_rounds: 2,
          mode: "full_certification",
          round: 2,
          skip_export: true,
          swarm_id: "cert_swarm",
          swarm_root: fix.swarms_dir
        }, c_opts));
        assert.strictEqual(r2_prep.ok, true);
        let r2_spec = JSON.parse(fs.readFileSync(r2_prep.panel_spec_path, "utf8"));
        this.writePanelSidecars(r2_prep.png_dir, r2_spec, 5, true);

        let r2_man = manifest_verifier.run([], { out_path: r2_prep.manifest_audit_path, png_dir: r2_prep.png_dir });
        assert.strictEqual(r2_man.ok, true, `Round 2 manifest check failed: ${JSON.stringify(r2_man)}`);

        let r2_vis = this.writeVisualReceipts(r2_prep.receipts_dir, r2_prep.batches, r2_prep.png_dir, { fail_gaul: false, prefix: "r2" });
        let r2_chk = await round_driver.checkReceipts(Object.assign({
          history_path: fix.history_path,
          png_dir: r2_prep.png_dir,
          swarm_id: "cert_swarm",
          visual_receipts: r2_vis
        }, c_opts));
        assert.strictEqual(r2_chk.passed, true, "Round 2 visual receipts must pass 7/7");
        assert.strictEqual(r2_chk.redteam_allowed, true, "Red-Team must unlock only after 7/7 visual pass");

        let rt_path = path.join(r2_prep.receipts_dir, "r2_redteam.json");
        fs.writeFileSync(rt_path, JSON.stringify({
          aligned: true,
          approved: true,
          conversationId: crypto.randomUUID(),
          model: "pro",
          violations: []
        }, null, 2), "utf8");

        let r2_cert = await round_driver.certifyRound(Object.assign({
          contract_path: CONTRACT_PATH,
          global_scan_path: fix.global_scan_path,
          history_path: fix.history_path,
          manifest_audit_path: r2_prep.manifest_audit_path,
          png_dir: r2_prep.png_dir,
          redteam_receipt: rt_path,
          release_lease: true,
          retention_audit_path: fix.retention_audit_path,
          sandbox_dirs_path: fix.sandbox_dirs_json,
          signoff_path: fix.signoff_path,
          swarm_id: "cert_swarm",
          visual_receipts: r2_vis
        }, c_opts));
        assert.strictEqual(r2_cert.ok, true, `Round 2 certify failed: ${JSON.stringify(r2_cert)}`);
        assert.strictEqual(r2_cert.panels_verified, 38, "Must certify all 38 panels");
        assert.strictEqual(fs.existsSync(fix.signoff_path), true, "auditor_signoff.json must exist after Round 2");
        results.two_round_parity = "PASS";

        // 5. 4-Way Parallel Disjoint Leasing + Dead-PID Reclamation + Revisit-After-Free
        let par_leases = await Promise.all([
          reconciler_client.acquireLease({ count: 6, mode: "parallel_slice", swarm_id: "sw_1" }, c_opts),
          reconciler_client.acquireLease({ count: 6, mode: "parallel_slice", swarm_id: "sw_2" }, c_opts),
          reconciler_client.acquireLease({ count: 6, mode: "parallel_slice", swarm_id: "sw_3" }, c_opts),
          reconciler_client.acquireLease({ count: 6, mode: "parallel_slice", swarm_id: "sw_4" }, c_opts)
        ]);
        let seen_cells = new Set();
        for (let l of par_leases) {
          assert.strictEqual(l.ok, true, `Parallel lease failed: ${JSON.stringify(l)}`);
          for (let p of l.panels) {
            assert.strictEqual(seen_cells.has(p.cell_key), false, `Overlapping leased cell across parallel swarms: ${p.cell_key}`);
            seen_cells.add(p.cell_key);
          }
        }
        assert.strictEqual(seen_cells.size, 24, "4 concurrent swarms x 6 cells must yield 24 disjoint cells");

        // Dead-PID lease must be automatically reclaimed when next swarm acquires
        let dead_l = await reconciler_client.acquireLease({ count: 2, mode: "parallel_slice", pid: 99999999, swarm_id: "sw_dead" }, c_opts);
        assert.strictEqual(dead_l.ok, true);
        let dead_cell = dead_l.panels[0];

        // While sw_1 still holds sw_1_first_cell, a swarm preferring that region/epoch cannot acquire it; after release it CAN revisit it
        let sw1_target = par_leases[0].panels[0];
        let blocked_revisit = await reconciler_client.acquireLease({
          count: 1,
          mode: "parallel_slice",
          preferred_epochs: [sw1_target.year],
          preferred_regions: [sw1_target.region],
          swarm_id: "sw_revisit_check"
        }, c_opts);
        assert.notStrictEqual(blocked_revisit.panels[0].cell_key, sw1_target.cell_key, "Held cell must not be assigned to peer swarm");
        await reconciler_client.releaseLease({ swarm_id: "sw_revisit_check" }, c_opts);
        await reconciler_client.releaseLease({ swarm_id: "sw_1" }, c_opts);

        let revisit_ok = await reconciler_client.acquireLease({
          count: 1,
          mode: "parallel_slice",
          preferred_epochs: [sw1_target.year],
          preferred_regions: [sw1_target.region],
          swarm_id: "sw_revisit_after_free"
        }, c_opts);
        assert.strictEqual(revisit_ok.panels[0].cell_key, sw1_target.cell_key, "Freed cell must become eligible for revisit");

        // Verify dead_l's cells were reclaimed automatically (sw_dead no longer active)
        let st_after_dead = await reconciler_client.getStatus(c_opts);
        let dead_still_held = (st_after_dead.active_lease_details || []).some(function (arg0_x) { return arg0_x.swarm_id === "sw_dead"; });
        assert.strictEqual(dead_still_held, false, "Dead-PID lease must be reclaimed automatically");
        assert.ok(dead_cell.cell_key);

        for (let sid of ["sw_2", "sw_3", "sw_4", "sw_revisit_after_free"]) {
          await reconciler_client.releaseLease({ swarm_id: sid }, c_opts);
        }
        results.disjoint_leasing_and_revisit = "PASS";

        // 6. Parallel FIFO Non-Blocking Diff Auto-Merge, Stale Conflict, & Tombstone Redirect
        let base_rev = (await reconciler_client.getStatus(c_opts)).revision;
        let t_sub_start = Date.now();
        let [s_a, s_b, s_c] = await Promise.all([
          reconciler_client.submitDiff({
            base_rev: base_rev,
            shard_ops: [
              { fields: { alt_tag: "FromSwarmA" }, key: "MultiField-KZ", op: "patch_fields", shard: "08_saray.json" },
              { key: "MultiField-KZ", op: "patch_population", shard: "08_saray.json", years: { "1500": 2500 } }
            ],
            swarm_id: "sw_a"
          }, c_opts),
          reconciler_client.submitDiff({
            base_rev: base_rev,
            shard_ops: [
              { fields: { notes_tag: "FromSwarmB" }, key: "MultiField-KZ", op: "patch_fields", shard: "08_saray.json" },
              { key: "MultiField-KZ", op: "patch_population", shard: "08_saray.json", years: { "1800": 4800 } }
            ],
            swarm_id: "sw_b"
          }, c_opts),
          reconciler_client.submitDiff({
            base_rev: base_rev,
            shard_ops: [
              { fields: { alt_tag: "StaleSwarmC" }, key: "MultiField-KZ", op: "patch_fields", shard: "08_saray.json" }
            ],
            swarm_id: "sw_c"
          }, c_opts)
        ]);
        let ack_ms = Date.now() - t_sub_start;
        assert.strictEqual(s_a.http_status, 202);
        assert.strictEqual(s_b.http_status, 202);
        assert.strictEqual(s_c.http_status, 202);

        let [j_a, j_b, j_c] = await Promise.all([
          reconciler_client.waitJob(s_a.job_id, c_opts),
          reconciler_client.waitJob(s_b.job_id, c_opts),
          reconciler_client.waitJob(s_c.job_id, c_opts)
        ]);
        assert.strictEqual(j_a.job.conflicts.length, 0);
        assert.strictEqual(j_b.job.conflicts.length, 0, "Disjoint field + year edits on same city must auto-merge cleanly");
        assert.ok(j_c.job.conflicts.some(function (arg0_cf) {
          return arg0_cf.type === "field_conflict" && arg0_cf.resolution === "kept_earlier_fifo";
        }), "Same-field collision must resolve via fifo_first_wins");

        let saray_after = JSON.parse(fs.readFileSync(path.join(fix.dv_dir, "08_saray.json"), "utf8"));
        assert.strictEqual(saray_after["MultiField-KZ"].alt_tag, "FromSwarmA");
        assert.strictEqual(saray_after["MultiField-KZ"].notes_tag, "FromSwarmB");
        assert.strictEqual(saray_after["MultiField-KZ"].population["1500"], 2500);
        assert.strictEqual(saray_after["MultiField-KZ"].population["1800"], 4800);

        // Tombstone merge + cross-diff redirect
        let m1 = await reconciler_client.submitDiff({
          shard_ops: [
            { op: "merge_city", source_key: "DupSite-KZ", source_shard: "08_saray.json", target_key: "CanonSite-KZ", target_shard: "08_saray.json" }
          ],
          swarm_id: "sw_m1"
        }, c_opts);
        await reconciler_client.waitJob(m1.job_id, c_opts);

        let m2 = await reconciler_client.submitDiff({
          meta_ops: [
            { add: ["RedirectedAlias"], key: "DupSite-KZ", op: "patch_other_names", shard: "08_saray.json" }
          ],
          shard_ops: [
            { key: "DupSite-KZ", op: "patch_population", shard: "08_saray.json", years: { "1400": 5100 } }
          ],
          swarm_id: "sw_m2"
        }, c_opts);
        let m2_res = await reconciler_client.waitJob(m2.job_id, c_opts);
        assert.ok(m2_res.job.conflicts.some(function (arg0_cf) { return arg0_cf.type === "tombstone_redirect"; }), "Must log tombstone_redirect");

        let saray_merged = JSON.parse(fs.readFileSync(path.join(fix.visu_dir, "08_saray.json"), "utf8"));
        assert.strictEqual(saray_merged["DupSite-KZ"], undefined);
        assert.strictEqual(saray_merged["CanonSite-KZ"].population["1300"], 4200);
        assert.strictEqual(saray_merged["CanonSite-KZ"].population["1400"], 5100);
        let meta_after = JSON.parse(fs.readFileSync(path.join(fix.meta_dir, "08_saray.json"), "utf8"));
        let canon_meta = meta_after.find(function (arg0_m) { return arg0_m.key === "CanonSite-KZ"; });
        assert.ok(canon_meta.other_names.includes("RedirectedAlias"));

        results.fifo_merge_conflict_tombstone = { ack_ms: ack_ms, status: "PASS" };

        // 7. SC-32 Anti-Mass-Culling rejection + blacklist assertion
        let rogue_res = await reconciler_client.submitDiff({
          shard_ops: [{ fields: { population: { "2025": 10 } }, key: "CanonSite-KZ", op: "patch_fields", shard: "08_saray.json" }],
          swarm_id: "rogue_cull_swarm"
        }, c_opts);
        assert.strictEqual(rogue_res.http_status, 403, "SC-32 violation must reject with HTTP 403");
        assert.strictEqual(rogue_res.terminated, true, "SC-32 violation must terminate rogue swarm");
        assert.strictEqual(rogue_res.fatal_exit_code, 42, "SC-32 violation must carry fatal_exit_code 42");
        let rogue_lease = await reconciler_client.acquireLease({ count: 1, mode: "parallel_slice", swarm_id: "rogue_cull_swarm" }, c_opts);
        assert.strictEqual(rogue_lease.http_status, 403, "Blacklisted rogue swarm must be denied leases");
        results.sc32_anti_culling = "PASS";

        results.ok = true;
        console.log(JSON.stringify(results, null, 2));
      } finally {
        await reconciler_client.shutdownDaemon(c_opts);
        if (fs.existsSync(sandbox_dir)) {
          fs.rmSync(sandbox_dir, { force: true, recursive: true });
        }
      }
    }
  };

  if (require.main === module) {
    parity_suite.runAll().catch(function (arg0_err) {
      console.error(`[test_skill_parity] FAILED: ${arg0_err.stack || arg0_err.message}`);
      process.exit(1);
    });
  }
}
