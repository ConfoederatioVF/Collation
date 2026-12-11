# `StadesterReconciler` — HTTP & FIFO Diff-Queue Protocol

This specification defines the local IPC API exposed by `StadesterReconciler` (`127.0.0.1`, ephemeral TCP port recorded in `daemon.json`).

---

## 1. Authentication & Discovery

- Discovery file: `<state_dir>/daemon.json` -> `{ pid, host, port, token, started_at, state_dir }`.
- `GET /health` is readable with or without authentication so `reconciler_client.js ensure` can verify liveness cheaply.
- All mutating endpoints and `GET /status` / `GET /queue/job/:id` require:
  ```text
  Authorization: Bearer <token>
  ```

---

## 2. Endpoints

| Method | Path | Purpose | Response Codes |
| :--- | :--- | :--- | :--- |
| `GET` | `/health` | Process liveness, RSS/heap/CPU telemetry, queue depth, active lease count (`gpu_pct: 0`). | `200` |
| `GET` | `/status` | Full daemon telemetry including active leases, recent jobs, tombstone count, and compile status. | `200`, `401` |
| `POST` | `/lease/acquire` | Assigns disjoint `(region, epoch, bbox)` panel specs (`parallel_slice` or `full_certification`). | `200`, `400`, `401`, `403`, `409` |
| `POST` | `/lease/heartbeat` | Extends an active lease TTL. | `200`, `400`, `401`, `403`, `404` |
| `POST` | `/lease/release` | Immediately frees leased cells so future swarms may revisit them. | `200`, `400`, `401` |
| `POST` | `/queue/diff` | Assigns monotonic `seq`, persists WAL `<state_dir>/queue/<seq>_<job_id>.diff.json`, triggers async FIFO drain. | `202`, `400`, `401`, `403` |
| `GET` | `/queue/job/:id` | Polls execution state (`queued` \| `processing` \| `committed` \| `rejected_stale` \| `rejected_geometric_clipping` \| `rejected_mass_culling_terminated` \| `failed`) and conflict receipt. | `200`, `401`, `404` |
| `POST` | `/shutdown` | Gracefully finishes in-flight drain, clears timers, removes `daemon.json`, and exits `0`. | `200`, `401` |

### Geometric Clipping Gate (`SC-31`)
`POST /queue/diff` rejects payloads carrying prohibited geometric-clipping properties (`bbox_clip`, `circle_clip`, `voronoi_clip`, `radius_clip`, `radial_clip`, `rect_clip`) with HTTP `400`, and `reconciler_diff_engine.applyBatch` rejects any job deleting or wiping a synthetic geometric cluster (`circle_or_annulus`, `rectangular_bbox`, `regular_grid_lattice`) with status `rejected_geometric_clipping`.

### Anti-Mass-Culling & Write-Scope Gate (`SC-32`)
- **Stage-1 Synchronous Gate (`POST /queue/diff`)**: Immediately rejects with **HTTP `403`** (`status: "rejected_mass_culling_terminated"`, `terminated: true`, `violation_code: "SC-32"`, `fatal_exit_code: 42`) before WAL write if:
  1. `swarm_id` is already blacklisted in `terminated_swarms` (`SWARM_TERMINATED_SC32_MASS_CULLING`).
  2. Any `patch_fields` op modifies `population` (`SC-32-POP-OVERWRITE`).
  3. Any `delete_city`, `delete_meta`, or year-nulling `patch_population` op omits an explicit non-culling `reason` or cites a banned culling/thinning/peel-sweep rationale.
  4. Per-job or cumulative per-swarm ceilings are exceeded (`delete_city <= 25/100`, `delete_meta <= 25/100`, `merge_city <= 25/100`, `pop_null_cities <= 40/150`, `pop_year_removals <= 200/750`).
- **Stage-2 Pre-Mutation Simulation Gate (`reconciler_diff_engine.applyBatch`)**: Extracts affected keys read-only prior to any shard write, detects hidden `> 200`-year interpolation gap injections and `> 50%` cohort slashes (`<= 50/150`), and enforces retention floors against `retention_baseline.json` (global `>= 99%`, region `>= 97%`, country×epoch `>= 95%`/`92%`, canonical panel `>= 92%`).
- **Immediate Termination & Penalty**: Any Stage-1 or Stage-2 breach executes `0`-byte shard mutation, permanently blacklists the swarm, revokes all active leases (`403` on `/lease/acquire` and `/lease/heartbeat`), appends an immutable record to `invariant_violations.jsonl`, arms `anti_cull_tripwire.json` for Antigravity hook termination (`TERMINAL_CUSTOM_HOOK`), and causes `reconciler_client.js` / `run_steering_round.js` to exit **`42`**.

---

## 3. Diff Payload Schema (`POST /queue/diff`)

```json
{
  "job_id": "optional-uuid-or-client-id",
  "swarm_id": "swarm_alpha",
  "lease_id": "optional-lease-uuid",
  "base_rev": 12,
  "conflict_policy": "fifo_first_wins",
  "shard_ops": [
    {
      "op": "upsert_city",
      "shard": "08_saray.json",
      "key": "City-Country",
      "data": { "name": "City", "country": "Country", "coords": [43.3, 68.2], "population": { "2025": 12000 } }
    },
    {
      "op": "patch_fields",
      "shard": "08_saray.json",
      "key": "City-Country",
      "fields": { "name": "NewName", "other_names": ["Alias"] }
    },
    {
      "op": "patch_population",
      "shard": "08_saray.json",
      "key": "City-Country",
      "reason": "Verified pre-TPQ adjustment for City-Country",
      "years": { "-588": null, "1200": 4500 }
    },
    {
      "op": "delete_city",
      "shard": "08_saray.json",
      "key": "OldJunk-Country",
      "reason": "Confirmed non-settlement archaeological survey polygon"
    },
    {
      "op": "merge_city",
      "source_shard": "08_saray.json",
      "source_key": "Dup-Country",
      "target_shard": "08_saray.json",
      "target_key": "Canonical-Country"
    }
  ],
  "meta_ops": [
    {
      "op": "upsert_meta",
      "shard": "08_saray.json",
      "key": "City-Country",
      "data": { "name": "City", "country": "Country", "coords": [68.2, 43.3], "historical_names": [], "other_names": [] }
    },
    {
      "op": "set_historical_names",
      "shard": "08_saray.json",
      "key": "City-Country",
      "historical_names": [{ "date": "1200.1.1", "name": "OldName" }]
    },
    {
      "op": "patch_historical_names",
      "shard": "08_saray.json",
      "key": "City-Country",
      "set": [{ "date": "1200.1.1", "name": "Yasi" }],
      "remove_dates": ["1000.1.1"]
    },
    {
      "op": "patch_other_names",
      "shard": "08_saray.json",
      "key": "City-Country",
      "add": ["AliasA"],
      "remove": ["Jassy"]
    },
    {
      "op": "delete_meta",
      "shard": "08_saray.json",
      "key": "OldJunk-Country",
      "reason": "Confirmed non-settlement archaeological survey polygon"
    }
  ],
  "history_ops": [
    {
      "op": "append_auditor_history",
      "records": [
        { "conversationId": "uuid", "role": "blind_visual_auditor", "status": "CONSUMED", "file": "path.json" }
      ]
    }
  ]
}
```

---

## 4. FIFO Reconciliation & Tombstone Semantics

1. **Strict Ordering**: Queued jobs execute monotonically in ascending `seq` (`1, 2, 3, ...`), and operations within a job execute in array index order.
2. **Auto-Merging Disjoint Changes**: Edits from concurrent swarms on disjoint city keys, disjoint fields (`patch_fields`), or disjoint years (`patch_population`) merge cleanly with `0` conflicts.
3. **Field-Level Stale Collisions**: Tracked per `(shard_type:key:field_path)` in `state.key_revs`. When `job.base_rev < last_committed_rev` on the **exact same field/year**:
   - `fifo_first_wins` (default): Keeps the earlier FIFO commit's field value and records a structured `{ type: "field_conflict", resolution: "kept_earlier_fifo", ... }` entry on the later job's receipt.
   - `fifo_last_wins`: Overwrites with the later FIFO commit and logs `overwrote_earlier_fifo`.
   - `reject_on_stale`: Marks conflicting ops rejected and sets job status to `rejected_stale` if all ops are rejected (or records conflict entries for rejected ops).
4. **Tombstone Redirects (`merge_city` / `delete_city`)**:
   - Once `merge_city` merges `source_key -> target_key`, subsequent queued `patch_fields`, `patch_population`, `patch_historical_names`, `set_historical_names`, or `patch_other_names` targeting `source_key` automatically redirect to `target_key` (including cross-shard transfers) with a `tombstone_redirect` diagnostic.
   - Operations targeting a previously deleted key are skipped safely with a `tombstone_conflict` diagnostic.
5. **Memory Bound & 3-Target Parity**:
   - Only modified shards are loaded — strictly **one shard file at a time** — updated atomically (`*.tmp.<pid>` + rename), replicated cleanly across `visu_dir`, `transform_dir`, and `dv_dir` with incremental `stadester_manifest.json` and `city_metadata_manifest.json` updates, then dereferenced so idle RSS remains `<= 120 MB`.
