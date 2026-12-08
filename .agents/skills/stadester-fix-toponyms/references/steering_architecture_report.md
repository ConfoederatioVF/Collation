# VISCOUNT-STEER v2.0 Steering & Round Architecture Report

> [!NOTE]
> This report analyses the exact steering, auditing, and indefinite Round loop architecture exercised across **Rounds 1–50** (`317` retired auditor/steerer sessions across `14` canonical macro-regions and `599.197` settlements), catalogues every constituent file across `SVEA` and `Dataview`, and diagnoses the blocking bottlenecks that motivate a FIFO diff-queue Reconciler.

---

## 1. Architectural Overview

VISCOUNT-STEER v2.0 is a **closed-loop, read/write-separated quality-assurance architecture** that iteratively remediates historical toponymy, demographic plausibility, orthography, coordinate accuracy, and spatial continuity across **Stadestér 2.0** (`10000 BC – 2025 AD`).

In its baseline design (prior to the user-ordered Round 50 stop hook), the loop is **unbounded ("indefinite")**: each Round `k` applies remediations, synchronises three data mirrors, compiles Dataview's binary spatial store, passes all deterministic global gates, exports live binary spot-check panels (`32` canonical + `6` freshly rolled random views), renders high-DPI PNGs, and dispatches strictly blind, read-only **Pro** visual auditors to inspect every panel from first principles. Any single defect on any panel fails the round, retires the consumed auditor IDs, and advances into Round `k + 1`. Certification is granted **only** when `7/7` blind Pro visual batches report `0` defects at `>= 85%` label transcription coverage **and** an `8`th independent Pro **Adversarial Red-Team Steerer** confirms global alignment.

```mermaid
flowchart TD
    Start["Round k Start"] --> Remediate["1. Apply Remediation Patch (stadester_2.0/*.json + city_metadata/*.json)"]
    Remediate --> Sync["2. 3-Target Mirror Sync (sync_viscount38_targets.js, 53 files)"]
    Sync --> MetaAudit["3. Metadata Integrity Gate (audit_city_metadata.js --all)"]
    MetaAudit --> Compile["4. Binary Cache Compile (compile_stadester.ts -> hot_index.bin)"]
    Compile --> DetGates["5. 8 Deterministic Gates"]
    DetGates -- "Any defect > 0" --> Remediate
    DetGates -- "8/8 PASS (0 defects)" --> Export["6. Live Binary Export (export_live_dataview_panels.ts --include-random)"]
    Export --> Render["7. Render 38 PNGs + .labels.json (render_steering_panels.py)"]
    Render --> ManifestVerify["8. Rendered Manifest Audit (verify_rendered_manifest.js)"]
    ManifestVerify -- "Defects > 0" --> Remediate
    ManifestVerify -- "0 defects" --> SelfCheck["9. Pre-Audit Orchestrator Self-Inspection"]
    SelfCheck --> BlindAudit["10. 7 Parallel Pro Blind Visual Auditors (<= 6 panels/batch, >= 85% cov)"]
    BlindAudit --> VisualCheck{"All 7/7 approved & 0 defects & >= 85% cov?"}
    VisualCheck -- "NO (Reject)" --> RetireFail["Retire all 7 IDs to auditor_history.jsonl"]
    RetireFail --> NextRound["Advance to Round k + 1"]
    NextRound --> Remediate
    VisualCheck -- "YES (7/7 PASS)" --> RedTeam["11. 1 Fresh Pro Adversarial Red-Team Steerer"]
    RedTeam --> RTCheck{"aligned == true & 0 violations?"}
    RTCheck -- "NO" --> RetireRT["Retire all 8 IDs to auditor_history.jsonl"]
    RetireRT --> NextRound
    RTCheck -- "YES" --> GateSign["12. Sign-Off Gate (validate_steering_gate.js -> auditor_signoff.json)"]
    GateSign --> PhaseGates["13. Final Phase Gates (check_phase_gate.js --phase=1,4,5,6,7)"]
    PhaseGates --> Certified["CERTIFIED PASS"]
```

---

## 2. How the Steering & Round Mechanics Work

### 2.1 Four-Layer Verification Funnel

1. **Layer 1 — Mechanical Tool Hooks (`PreToolUse`)**:
   - [.agents/hooks.json](file:///f:/Active%20Projects/Project%201509%20-%20SVEA/.agents/hooks.json) enforces non-bypassable guards on every tool invocation:
     - [root_clutter_guard.js](file:///f:/Active%20Projects/Project%201509%20-%20SVEA/.agents/hooks/root_clutter_guard.js) denies writes to temporary files in `SVEA` / `Dataview` project roots (`SC-26`) and forbids creating `common/stadester/` (`SC-27`).
     - [signoff_integrity_guard.js](file:///f:/Active%20Projects/Project%201509%20-%20SVEA/.agents/hooks/signoff_integrity_guard.js) blocks direct `write_file`/`edit_file` edits to `tests/uud_audit/auditor_signoff.json` unless invoked by `validate_steering_gate.js` with `VISCOUNT_STEERING_GATE_TOKEN=AUTHORIZED_GATE_WRITE`.
     - [viscount37_perm_guard.js](file:///f:/Active%20Projects/Project%201509%20-%20SVEA/.agents/hooks/viscount37_perm_guard.js) isolates read/write worker agents from execution-capable auditor agents (`SC-19`).

2. **Layer 2 — Deterministic Gate Suite (`8` Global Auditors + `2` Integrity Checks)**:
   - Before any Pro visual tokens are spent, a candidate build must pass `audit_city_metadata.js --all` (`595.474` records, `0` errors/warnings), compile `stadester_2.0` into `hot_index.bin`, and pass all `8` global gates (`0` defects):
     - Close-proximity duplicate & near-match check (`<= 15 km` overlapping exact names, `<= 55 km` pre-1500 clones, exonym hijacks).
     - Baseline `SC-01`..`SC-08` Stadestér defect scan.
     - Metropolitan inner-ring density hole check (`847` metros, `<= 8 km` / `<= 5 km` pre-annexation towns, `SC-25`).
     - Uniform-distribution cohort, Early Holocene cave (`> 48`) / forager (`> 65`) band, and `2020–2025` crash checks (`SC-28`/`SC-29`).
     - Global toponymy scan across `10000 BC – 2025 AD` (non-Latin scripts, mojibake, survey codes, paleontological leaks, pre-TPQ Roman/colonial/Soviet anachronisms, Russian generic period stubs such as `Epokhi Bronzy`).
     - Structural invariant audit (`SC-24`..`SC-30`, Cold War Berlin split & reunification, Statutory Inner London + City of London + `20` Outer London Boroughs, root hygiene).
     - OSM land polygon & HydroLAKES v10 geometric land/lake mask audit across all `599.197` cities.
     - UUD municipality-merge unit invariants (`INV-01`, `INV-02`, `INV-13`, `INV-14`).
   - After rendering PNGs, `verify_rendered_manifest.js` scans all `38` `.labels.json` sidecar manifests (`0` defects required).

3. **Layer 3 — Blind Visual Cartography Audit (`7` Parallel Fresh Pro Batches)**:
   - Governed by [STEERING_CONTRACT.json5](file:///f:/Active%20Projects/Project%201509%20-%20SVEA/tests/alignment/STEERING_CONTRACT.json5) and [STEERING_RUBRIC_V2.md](file:///f:/Active%20Projects/Project%201509%20-%20SVEA/tests/alignment/STEERING_RUBRIC_V2.md).
   - **Panel Partitioning (`38` panels)**:
     - `32` fixed canonical views across all `14` macro-regions (`8000 BC` to `2025 AD`).
     - `6` random spot-check views sampled across `14` macro-regions × `10` epochs (`-8000, -2000, -588, 100, 1000, 1300, 1532, 1814, 1950, 2025`), excluding canonical `(region, epoch)` pairs.
     - Split across `7` parallel `blind_visual_auditor` agents (`<= 6` panels per batch: `5+5+5+5+6+6+6`).
   - **Anti-Bias & Anti-Skimming Enforcements**:
     - Auditors run exclusively on `Model: "pro"`, strictly read-only (`EnableWriteTools: false`), receive **zero hints** about prior fixes, and are prohibited from reading `.labels.json` sidecars or source shards.
     - Every visible settlement label and population figure must be transcribed into `transcribed_labels` and graded on `era_toponym_ok`, `pop_plausibility_ok`, `hygiene_ok`, and `spatial_ok`.
     - `validate_steering_gate.js` normalises and matches transcriptions against `.labels.json`, rejecting any panel below **`85%`** recall as skimming.
     - Conversation IDs cannot be reused (`allow_conversation_reuse: false`); all `317` historical auditor/steerer records are tracked in [auditor_history.jsonl](file:///f:/Active%20Projects/Project%201509%20-%20SVEA/tests/alignment/auditor_history.jsonl).

4. **Layer 4 — Adversarial Red-Team & Cryptographic Sign-Off**:
   - Invoked **only** after `7/7` visual batches return `approved: true` and `0` defects.
   - `1` distinct fresh Pro `adversarial_red_team_steerer` independently audits receipts, deterministic gate reports, manifest parity, and high-risk PNGs.
   - [validate_steering_gate.js](file:///f:/Active%20Projects/Project%201509%20-%20SVEA/tests/alignment/validate_steering_gate.js) verifies all `8` distinct Pro IDs, `3`-target `stadester_manifest.json` parity, `city_metadata_manifest.json` parity, `52`-shard Dataview `cache_manifest.json` byte-size parity, and `binary_total_entries` parity before writing `tests/uud_audit/auditor_signoff.json` with the composite UUD SHA-256 verified by [check_phase_gate.js](file:///f:/Active%20Projects/Project%201509%20-%20SVEA/tests/alignment/check_phase_gate.js).

---

## 3. Complete Inventory of Associated Files

### 3.1 Contracts, Rubrics & Structural Specifications (`SVEA`)

| File | Role |
| :--- | :--- |
| [STEERING_CONTRACT.json5](file:///f:/Active%20Projects/Project%201509%20-%20SVEA/tests/alignment/STEERING_CONTRACT.json5) | Canonical `32` panel definitions, `6` random panel count, `14` regions, `14` benchmark epochs, Roman TPQs, Pro auditor rules |
| [STEERING_RUBRIC_V2.md](file:///f:/Active%20Projects/Project%201509%20-%20SVEA/tests/alignment/STEERING_RUBRIC_V2.md) | 4-axis grading rules, `>= 85%` transcription mandate, strict JSON schema |
| [alignment_contract.json5](file:///f:/Active%20Projects/Project%201509%20-%20SVEA/tests/alignment/alignment_contract.json5) | `INV-01`..`INV-14`, `uud_code_hash_targets`, protected Dataview paths |
| [VISCOUNT3.5_STEERING_CONSTRAINTS.md](file:///f:/Active%20Projects/Project%201509%20-%20SVEA/tests/alignment/VISCOUNT3.5_STEERING_CONSTRAINTS.md) | Structural constraints `SC-01`..`SC-10` |
| [VISCOUNT3.6_STEERING_CONSTRAINTS.md](file:///f:/Active%20Projects/Project%201509%20-%20SVEA/tests/alignment/VISCOUNT3.6_STEERING_CONSTRAINTS.md) | Structural constraints `SC-11`..`SC-17` |
| [VISCOUNT3.7_STEERING_CONSTRAINTS.md](file:///f:/Active%20Projects/Project%201509%20-%20SVEA/tests/alignment/VISCOUNT3.7_STEERING_CONSTRAINTS.md) | Structural constraints `SC-18`..`SC-23` |
| [VISCOUNT3.8_STEERING_CONSTRAINTS.md](file:///f:/Active%20Projects/Project%201509%20-%20SVEA/tests/alignment/VISCOUNT3.8_STEERING_CONSTRAINTS.md) | Structural constraints `SC-24`..`SC-30` |

### 3.2 Deterministic Gates, Sync, Renderers & Controllers (`SVEA`)

| File | Role | Concurrency Issue Today |
| :--- | :--- | :--- |
| [sync_viscount38_targets.js](file:///f:/Active%20Projects/Project%201509%20-%20SVEA/tests/alignment/sync_viscount38_targets.js) | Updates `stadester_manifest.json` + `city_metadata_manifest.json` and copies all `53` JSON files to Transform & Dataview | Unconditional `~4 GB` copy; overwrites shards without locks |
| [audit_city_metadata.js](file:///f:/Active%20Projects/Project%201509%20-%20SVEA/.agents/skills/population-regional-study/scripts/audit_city_metadata.js) | Validates `595.474` metadata records (`0` errors/warnings) | Fails if metadata written mid-read |
| [audit_proximity_duplicates.js](file:///f:/Active%20Projects/Project%201509%20-%20SVEA/tests/alignment/audit_proximity_duplicates.js) | Checks `<= 15 km` exact overlaps, `<= 55 km` pre-1500 clones, exonym hijacks; writes `proximity_duplicates_report.json` | Clobbers shared report JSON |
| [audit_stadester_defects.js](file:///f:/Active%20Projects/Project%201509%20-%20SVEA/tests/alignment/audit_stadester_defects.js) | Scans shards & metadata for `SC-01`..`SC-08` defects | Read-only |
| [audit_metropolitan_holes.js](file:///f:/Active%20Projects/Project%201509%20-%20SVEA/tests/alignment/audit_metropolitan_holes.js) | Audits `847` metro corridors (`SC-25`); writes `metropolitan_holes_report.json` | Clobbers shared report JSON |
| [audit_uniform_distributions.js](file:///f:/Active%20Projects/Project%201509%20-%20SVEA/tests/alignment/audit_uniform_distributions.js) | Audits uniform cohorts, Holocene caps, `2020–2025` crashes; writes `uniform_distribution_audit.json` | Clobbers shared report JSON |
| [scan_global_toponymy_10000bc_2025ad.js](file:///f:/Active%20Projects/Project%201509%20-%20SVEA/tests/alignment/scan_global_toponymy_10000bc_2025ad.js) | Global `10000 BC – 2025 AD` scan; writes `global_toponymy_scan_report.json` | Clobbers shared report JSON |
| [audit_viscount38_structural.js](file:///f:/Active%20Projects/Project%201509%20-%20SVEA/tests/alignment/audit_viscount38_structural.js) | Enforces `SC-24`..`SC-30`, Berlin split/reunification, Statutory Inner/Outer London, City of London | Read-only |
| [audit_land_mask.py](file:///f:/Active%20Projects/Project%201509%20-%20SVEA/tests/alignment/audit_land_mask.py) | OSM land polygons + HydroLAKES v10 geometric check (`~147 s` full pass) | Heavy CPU read-only |
| [test_uud_invariants.js](file:///f:/Active%20Projects/Project%201509%20-%20SVEA/tests/alignment/test_uud_invariants.js) | Unit assertions for `INV-01`, `INV-02`, `INV-13`, `INV-14` | Fast read-only |
| [render_steering_panels.py](file:///f:/Active%20Projects/Project%201509%20-%20SVEA/tests/alignment/render_steering_panels.py) | Renders `210 DPI` PNGs + `.labels.json` sidecars | Clobbers shared `pngs/steering_v2/` |
| [verify_rendered_manifest.js](file:///f:/Active%20Projects/Project%201509%20-%20SVEA/tests/alignment/verify_rendered_manifest.js) | Verifies all rendered `.labels.json`; writes `rendered_manifest_audit.json` | Clobbers shared report JSON |
| [validate_steering_gate.js](file:///f:/Active%20Projects/Project%201509%20-%20SVEA/tests/alignment/validate_steering_gate.js) | Verifies receipts, `>= 85%` coverage, parity; writes `auditor_signoff.json` | Appends `auditor_history.jsonl` directly |
| [check_phase_gate.js](file:///f:/Active%20Projects/Project%201509%20-%20SVEA/tests/alignment/check_phase_gate.js) | Enforces Phase `1..7` contracts & UUD SHA-256 parity | Read-only |
| [check_round_stop_hook.js](file:///f:/Active%20Projects/Project%201509%20-%20SVEA/tests/alignment/check_round_stop_hook.js) | User-ordered Round 50 stop hook (explicitly excluded from `/stadester-fix-toponyms`) | N/A |
| [run_bounded.js](file:///f:/Active%20Projects/Project%201509%20-%20SVEA/.agents/skills/population-regional-study/scripts/run_bounded.js) | Win32 Job Object RAM/CPU governor & coarse mutex (`histmap/.locks/*.lock`) | Coarse exclusive lock throws `[LOCK_CONFLICT]` |

### 3.3 Dataview Binary Engine & Live Exporters (`Dataview`)

| File | Role | Concurrency Issue Today |
| :--- | :--- | :--- |
| [compile_stadester.ts](file:///F:/Active%20Projects/Project%201436 - Dataview/scripts/compile_stadester.ts) | CLI wrapper compiling dirty shards + metadata into `hot_index.bin` | Concurrent runs race on `cache_manifest.json` & `hot_index.bin` |
| [stadester_compiler.ts](file:///F:/Active%20Projects/Project%201436 - Dataview/core/server/stadester_compiler.ts) | Incremental `size:mtimeMs` compiler (`BELOW_NORMAL` priority, `52` shards) | In-memory lock only (no cross-process queue) |
| [export_live_dataview_panels.ts](file:///F:/Active%20Projects/Project%201436 - Dataview/scripts/export_live_dataview_panels.ts) | Exports `32` canonical + `6` random panels (`Date.now()` LCG seed) | Unlinks global `rand_*.json`; uncoordinated random regions |
| [stadester_binary_queries.ts](file:///F:/Active%20Projects/Project%201436 - Dataview/core/server/stadester_binary_queries.ts) | Runtime spatial/temporal query engine (`200`-yr AD gap, `2015` cutoff) | Read-only against `hot_index.bin` |

### 3.4 Hooks, State Stores & Historical Scripts

- **Hooks**: [.agents/hooks.json](file:///f:/Active%20Projects/Project%201509%20-%20SVEA/.agents/hooks.json), [root_clutter_guard.js](file:///f:/Active%20Projects/Project%201509%20-%20SVEA/.agents/hooks/root_clutter_guard.js), [signoff_integrity_guard.js](file:///f:/Active%20Projects/Project%201509%20-%20SVEA/.agents/hooks/signoff_integrity_guard.js), [viscount37_perm_guard.js](file:///f:/Active%20Projects/Project%201509%20-%20SVEA/.agents/hooks/viscount37_perm_guard.js).
- **Audit State**: [auditor_history.jsonl](file:///f:/Active%20Projects/Project%201509%20-%20SVEA/tests/alignment/auditor_history.jsonl), `tests/uud_audit/auditor_signoff.json`, `tests/diagnostics/stadester_uud/steering_pngs/steering_v2/`.
- **Data Mirrors**: `histmap/5.data_visualisation/stadester/stadester_2.0/`, `histmap/3.data_transform/population_Stadester.transform/stadester/`, `F:/Active Projects/Project 1436 - Dataview/data/stadester/stadester_2.0/` (shards + `15` `city_metadata/` files), and `F:/Active Projects/Project 1436 - Dataview/data/stadester/cache/stadester_2.0/` (`hot_index.bin`).
- **One-Off Remediation Scripts**: Historical `remediate_round1_*` through `remediate_round50b_berlin_london_dups.py` scripts formerly under `tests/alignment/` were retired after VISCOUNT-STEER v2.0 certification.

---

## 4. Concurrency & Blocking Bottleneck Diagnosis

Parallelising the current workflow across multiple swarms fails or degrades severely due to five structural bottlenecks:

1. **Whole-File Shard Mutations (`Last-Writer-Wins` Lost Updates)**: One-off scripts read and rewrite entire `20–150 MB` JSON files. Two swarms editing distinct cities in `10_magnetic_10.json` or `09_handbook.json` either crash on Windows `EACCES`/`EBUSY` file locks or silently overwrite each other's changes.
2. **Unconditional `~4 GB` 3-Target Copying**: `sync_viscount38_targets.js` copies all `53` JSON files unconditionally across all `3` roots even if a swarm edited a single settlement name.
3. **Coarse Exclusive Mutex Failures**: `run_bounded.js --lock` blocks or aborts (`[LOCK_CONFLICT]`) rather than queuing granular diffs asynchronously.
4. **Shared Ephemeral Render & Audit Output Paths**: Concurrent invocations of `export_live_dataview_panels.ts`, `render_steering_panels.py`, and `verify_rendered_manifest.js` delete sibling swarms' `rand_*.json`/`rand_*.png` files and overwrite shared report files.
5. **Overlapping Random Spot-Checks**: `buildRandomPanels()` uses an uncoordinated `Date.now()` seed with no shared lease registry, causing concurrent swarms to audit and patch identical `(region, epoch)` territory simultaneously.
