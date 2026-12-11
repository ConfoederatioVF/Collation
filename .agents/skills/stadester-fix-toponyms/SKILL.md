---
name: stadester-fix-toponyms
description: Runs the VISCOUNT-STEER v2.0 indefinite historical toponymy remediation loop with blind Pro visual auditors, adversarial Red-Team verification, and a non-blocking FIFO diff-queue Reconciler for parallel multi-swarm execution.
disable-model-invocation: true
---

# `/stadester-fix-toponyms` — Parallel Non-Blocking Historical Toponymy Steering Skill

This skill executes the **VISCOUNT-STEER v2.0** closed-loop historical toponymy remediation workflow across all `14` canonical macro-regions (`10000 BC – 2025 AD`) while allowing multiple historical-toponym agent swarms to operate concurrently without file locks or shard overwrites.

> [!IMPORTANT]
> **Unbounded Non-Destructive Toponymy Loop Policy**: Unlike the Round 50 terminal stop imposed on the initial campaign, `/stadester-fix-toponyms` imposes **no Round 50 or Round `n` stop hook** for **non-destructive toponymy remediation** (`historical_names`, `name`, `other_names`). Every swarm runs cleanly until `0` visual defects at `>= 85%` transcription coverage and Red-Team alignment (`approved: true`), governed strictly by the **`SC-32` Anti-Mass-Culling Kill Switch** and **peel-churn circuit breaker**, or until explicitly interrupted by the user.

---

## Core Architecture & References

- **Reconciler & Config**: [config/reconciler_config.json5](file:///f:/Active%20Projects/Project%201509%20-%20SVEA/.agents/skills/stadester-fix-toponyms/config/reconciler_config.json5)
- **FIFO Diff & Lease IPC Protocol**: [references/diff_protocol.md](file:///f:/Active%20Projects/Project%201509%20-%20SVEA/.agents/skills/stadester-fix-toponyms/references/diff_protocol.md)
- **Visual & Red-Team Grading Rubric**: [references/steering_rubric_v2.md](file:///f:/Active%20Projects/Project%201509%20-%20SVEA/.agents/skills/stadester-fix-toponyms/references/steering_rubric_v2.md)
- **Steering Architecture Report**: [references/steering_architecture_report.md](file:///f:/Active%20Projects/Project%201509%20-%20SVEA/.agents/skills/stadester-fix-toponyms/references/steering_architecture_report.md)

---

## Non-Negotiable Rules

1. **Auto-Launch Singleton Reconciler First**: Always run `reconciler_client.js ensure` before reading shards, requesting spot-checks, or submitting edits. Never modify `stadester_2.0/*.json`, `city_metadata/*.json`, or `tests/alignment/auditor_history.jsonl` directly from a swarm, and **never** run `sync_viscount38_targets.js` unconditionally across `~4 GB` when parallel swarms are active.
2. **Disjoint Spatiotemporal Leasing & Revisit-After-Free**: Each active swarm holds an exclusive lease over non-overlapping `(region, epoch, bbox)` read-only camera viewport cells managed in `tests/alignment/reconciler_state/leases.json`. Do not overlap another active swarm's leased territory. Revisit any region/epoch once its prior swarm releases or expires its lease.
3. **Pro-Only Strictly Blind Visual Auditors (`<= 6` panels/batch)**: Every `blind_visual_auditor` MUST run on `Model: "pro"`, with zero write tools, zero fix hints, and access limited exclusively to its assigned swarm round's `.png` images (never `.labels.json` or raw shards).
4. **Anti-Skimming Recall (`>= 85%`) & Single-Use IDs**: Reject any visual receipt below `85%` normalised label coverage. Never reuse any `conversationId` recorded in `tests/alignment/auditor_history.jsonl`.
5. **Adversarial Red-Team Gate**: Invoke a fresh, distinct `Model: "pro"` `adversarial_red_team_steerer` **only** after all visual batches in the current round return `approved: true` and `0` defects.
6. **Workspace Hygiene**: Never edit `README.md`, never create `common/stadester/` or `common/atlas_subadmin/`, and never write temporary scripts or dumps into the `SVEA` or `Dataview` project roots (`SC-26` / `SC-27`). Keep swarm scratch artifacts strictly inside `tests/uud_audit/swarms/<swarm_id>/`.
7. **NO-GEOMETRIC-CLIPPING LAW (No Regular Geometric Shapes or Synthetic Spatial Heuristics in Write / Clip / Automated Tasks)**: NEVER use regular geometric shapes or synthetic spatial heuristics — including rectangular `lat`/`lon` bounding boxes (`[west, east, south, north]`, `lat_min <= lat <= lat_max`), circles, discs, annuli, radial kernels/cutoffs (`hav_km <= R`), Voronoi/Thiessen polygons, Delaunay/KDTree/EDT subdivisions, convex hulls, ellipses, regular gridded lattices, or any shape misaligned with contemporaneous historical or biophysical reality — for clipping, culling, filtering, selection, enculturation, enrichment, backfill, thinning, decimation, spatial partitioning, or any automated write/steering task. **Geometric shapes and bboxes are strictly READ-ONLY (camera viewports for PNG screenshot exports and read-only diagnostic probes), NEVER WRITE-TO.** All spatial gap-filling and chronological maintenance MUST operate via contemporaneous historical/administrative polygons (`HGIS`, `OHM`, era-appropriate ISO-3/sub-administrative regions), canonical coastlines, or primary `city_metadata` / historical gazetteer attestations. Any discontinuity across coordinate seams (`34,5°E`/`35°E`/`41°E` Russia/`POLARIS`, Right-Bank Ukraine, `35,0°N`/`71,0°E` Kashmir, `18,5°N` Laos) or circular/rectangular culling pattern is an immediate blocking failure (`SC-31`).
8. **ANTI-MASS-CULLING, RETENTION FLOOR & TOPONYMY WRITE-SCOPE LOCK (`SC-32` — IMMEDIATE TERMINATION KILL SWITCH)**:
   - **Prohibited Patterns**: NEVER level down density contrasts via radial/peer-density culling (`queryPeers`, `havKm` caps, isotropic thinning), NEVER run peel-layer whitelist bulk-sweeps (`*_WHITELIST` / `PROTECTED_KEYS` + regex trims/deletes), NEVER use `patch_fields` to replace `population` objects, NEVER inject `> 200`-year interpolation gaps (`drop1532` / `drop1800`) to hide settlements, and NEVER edit shard/metadata JSONs outside `StadesterReconciler`.
   - **Hard Quantitative Caps**: `<= 25` `delete_city` / `delete_meta` / `merge_city` per job (`<= 100` per swarm), `<= 40` population-nulled cities per job (`<= 150` per swarm), `<= 200` year removals per job (`<= 750` per swarm), `0` `patch_fields.population` overwrites, `<= 50` downward cuts `> 50%` per job (`<= 150` per swarm). Every `delete_city`, `delete_meta`, and population-nulling op MUST carry a non-culling per-settlement `reason`.
   - **Retention Floors vs `retention_baseline.json`**: Global `>= 99%`, per-macro-region `>= 97%`, per-(country, epoch) `>= 95%` (baseline `>= 100`) / `>= 92%` (baseline `20..99`), per-panel `active_in_bbox >= 92%`, and `<= 30%` Round-1 label key peel churn.
   - **Zero-Tolerance Penalty**: Any `SC-32` breach triggers `0`-byte rejection (`HTTP 403` / `rejected_mass_culling_terminated`), permanent swarm blacklisting & lease revocation, immutable logging in `tests/alignment/reconciler_state/invariant_violations.jsonl`, global certification lock, fatal CLI exit code **`42`**, and **immediate Antigravity agent loop termination** (`TERMINAL_CUSTOM_HOOK`).

---

## Execution Workflow (Round `r = 1, 2, ...`, Unbounded)

### Step 0 — Ensure Reconciler Daemon & Retention Baseline Are Alive

```powershell
node ".agents/skills/stadester-fix-toponyms/scripts/reconciler_client.js" ensure
node "tests/alignment/audit_retention_baseline.js" --init-if-missing
```

- Launches `StadesterReconciler.js` detached (`127.0.0.1`, `PRIORITY_BELOW_NORMAL`, `0% GPU`) if absent, replays any pending WAL entries, and returns its PID, TCP port, and token in `tests/alignment/reconciler_state/daemon.json`.
- Initialises and SHA-locks `tests/alignment/reconciler_state/retention_baseline.json` if absent so all diffs and panel renders are measured against the true upstream baseline.

### Step 1 — Acquire Disjoint Lease & Render Isolated Swarm Panels

Choose a unique `--swarm-id=<swarm_id>`:
- For concurrent parallel fix swarms: `--mode=parallel_slice --cells=6`
- For final global certification across all `32` canonical + `6` free random panels: `--mode=full_certification`

```powershell
node ".agents/skills/stadester-fix-toponyms/scripts/run_steering_round.js" prepare `
  --swarm-id=swarm_a --round=1 --mode=parallel_slice --cells=6
```

This step automatically:
1. Acquires disjoint cells non-overlapping with any active peer swarm (`409` only if requesting conflicting `full_certification` or zero free cells).
2. Writes `panel_spec.json`, exports binary points via `export_live_dataview_panels.ts --panel-spec=... --output-dir=... --no-prune-rand`, renders high-DPI PNGs into `tests/uud_audit/swarms/<swarm_id>/round_<r>/pngs/`, and validates `.labels.json` via `verify_rendered_manifest.js`.
3. Emits balanced auditor batches (`<= 6` panels per batch).

### Step 2 — Dispatch Strictly Blind Pro Visual Auditors

Using `define_subagent` (`EnableWriteTools: false`) + `invoke_subagent` (`Model: "pro"`):
- Pass **only** the PNG paths for each batch and the rubric in [references/steering_rubric_v2.md](file:///f:/Active%20Projects/Project%201509%20-%20SVEA/.agents/skills/stadester-fix-toponyms/references/steering_rubric_v2.md).
- Include zero hints about prior defects or remediations.
- Persist each auditor's JSON response (`conversationId`, `model: "pro"`, `panel_audits`) into `tests/uud_audit/swarms/<swarm_id>/round_<r>/receipts/batch_<k>.json`.

Validate receipts mechanically before advancing:

```powershell
node ".agents/skills/stadester-fix-toponyms/scripts/run_steering_round.js" check-receipts `
  --swarm-id=swarm_a `
  --png-dir="tests/uud_audit/swarms/swarm_a/round_1/pngs" `
  --visual-receipts="receipt1.json,receipt2.json"
```

- If `passed: false`: `redteam_allowed` is `false`, all consumed `conversationId`s are retired into `auditor_history.jsonl` via the Reconciler queue, and you proceed immediately to **Step 3**.
- If `passed: true` (`0` visual defects across all batches and `>= 85%` transcription recall): skip Step 3 and go directly to **Step 4**.

### Step 3 — Remediate via Non-Blocking FIFO Diff Queue & Loop to Round `r + 1`

Root-cause all visual defects across the dataset (`14` regions, `10000 BC – 2025 AD`) using canonical endonyms, era/TPQ checks, and [STEERING_RUBRIC_V2.md](file:///f:/Active%20Projects/Project%201509%20-%20SVEA/.agents/skills/stadester-fix-toponyms/references/steering_rubric_v2.md). **Toponymy-first rule (`SC-32`)**: fix `historical_names`, `name`, and `other_names`; **never** level down density contrasts or run whitelist peel-sweeps; attach an explicit per-settlement `reason` to any individual `delete_city`, `delete_meta`, or population-nulling op; and **never** use `patch_fields` to replace `population`. Author a compact JSON diff payload conforming to [references/diff_protocol.md](file:///f:/Active%20Projects/Project%201509%20-%20SVEA/.agents/skills/stadester-fix-toponyms/references/diff_protocol.md) (`shard_ops`, `meta_ops`, `history_ops`) and submit asynchronously:

```powershell
node ".agents/skills/stadester-fix-toponyms/scripts/run_steering_round.js" commit-diff `
  --file="tests/uud_audit/swarms/swarm_a/round_1/fix_diff.json" --wait-compile
```

The Reconciler:
1. Returns `202 Accepted` immediately while draining queued diffs in strict FIFO `seq` order.
2. Auto-merges disjoint fields and years; resolves same-field stale collisions deterministically (`fifo_first_wins`) and redirects edits across `merge_city` tombstones.
3. Updates **only** dirty shards across all `3` mirrors + manifests incrementally, debounces burst commits into a single `compile_stadester.ts` run, and keeps idle RSS `<= 120 MB`.
4. Loop immediately to **Step 1** with `--round=<r+1>` and fresh `Model: "pro"` auditor sessions.

### Step 4 — Deterministic Gates, Adversarial Red-Team & Sign-Off

Once a round achieves `100%` blind visual approval:
1. Run deterministic global gates cleanly against updated mirrors:
   - `node ".agents/skills/population-regional-study/scripts/audit_city_metadata.js" --all`
   - `node "tests/alignment/audit_bbox_discontinuities.js"`
   - `node "tests/alignment/audit_proximity_duplicates.js"`
   - `node "tests/alignment/audit_stadester_defects.js"`
   - `node "tests/alignment/audit_metropolitan_holes.js"`
   - `node "tests/alignment/audit_uniform_distributions.js"`
   - `node "tests/alignment/scan_global_toponymy_10000bc_2025ad.js"`
   - `node "tests/alignment/audit_viscount38_structural.js"`
   - `node "tests/alignment/test_uud_invariants.js"`
   - `node "tests/alignment/audit_retention_baseline.js"` (Gate `G10` — `SC-32` retention floor & zero-violation lock)
2. If operating in `parallel_slice` and certifying globally, transition cleanly to `--mode=full_certification` (`32` canonical + `6` random panels) so `validate_steering_gate.js` certifies all `38` views.
3. Dispatch `1` distinct fresh `Model: "pro"` `adversarial_red_team_steerer`. If `aligned !== true`, retire all consumed IDs via `append_auditor_history`, return to Step 3, and continue looping without any Round stop hook.
4. Certify & sign:

```powershell
node ".agents/skills/stadester-fix-toponyms/scripts/run_steering_round.js" certify `
  --swarm-id=swarm_a --release-lease `
  --png-dir="tests/uud_audit/swarms/swarm_a/round_2/pngs" `
  --visual-receipts="..." `
  --redteam-receipt="..."
```

### Step 5 — Release Lease & Optional Shutdown

When a slice swarm finishes (or yields its region so another swarm can revisit it later):

```powershell
node ".agents/skills/stadester-fix-toponyms/scripts/run_steering_round.js" release --swarm-id=swarm_a
```

The Reconciler automatically exits after `30` minutes of inactivity once all leases and queued jobs are empty, or can be stopped explicitly via `reconciler_client.js shutdown`.
