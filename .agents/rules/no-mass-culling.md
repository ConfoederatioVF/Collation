
# `SC-32` — Anti-Mass-Culling, Retention Floor & Toponymy Write-Scope Lock

1. **ANTI-MASS-CULLING INVARIANT (`SC-32`)**: Never solve density contrasts, cross-border seams, label clutter, or visual auditor defects by levelling down, culling, thinning, radial-capping, whitelist-sweeping, or wiping historical population series. Toponymy remediation MUST research and correct `historical_names`, `name`, and `other_names` rather than deleting or pre-modern-trimming settlements.
2. **Explicitly Prohibited Behaviours**:
   - **Levelling-down & radial peer-density culling**: `queryPeers` / `havKm` neighbour-density caps, isotropic thinning (`gen_pass_f3`, `gen_pass_g4`, `gen_pass_h4`), or pre-1850 population wiping to smooth density contrasts.
   - **Peel-layer Goodharting & whitelist bulk-sweeps**: scripts combining hardcoded famous-city whitelists (`*_WHITELIST`, `PROTECTED_KEYS`) with regex bulk deletion or pre-modern population trimming (`gen_pass_h2`, `pass_f2`, `pass_g2`, `pass_i2`, `pass_j`, `pass_k`, `pass_l`).
   - **Gate-gaming & pocket exemptions**: using `!nearMetro(..., 12.5)`, `bohemiaKeep`, or `checkG5Safe*` simulations to preserve only narrow gate-checked pockets while erasing surrounding regions.
   - **Unrestricted demographic overwrites & interpolation-gap injection**: using `patch_fields` to replace `population` objects, slashing benchmark populations `> 50%` across cohorts, or deleting intermediate years (`1580..1830`) to trigger Dataview's `> 200`-year interpolation cutoff (`drop1532` / `drop1800`).
   - **Reconciler bypasses**: editing `stadester_2.0/*.json`, `population_Stadester.transform/stadester/*.json`, or `city_metadata/*.json` directly instead of submitting compact FIFO diffs via `StadesterReconciler`.
3. **Mandatory Hard Ceilings & Retention Floors (`reconciler_config.json5`)**:
   - Per-job limits: `<= 25` `delete_city`, `<= 25` `delete_meta`, `<= 25` `merge_city`, `<= 40` cities with nulled/zeroed population years (`<= 200` year entries), `0` `patch_fields.population` overwrites, `<= 50` downward population cuts (`> 50%`).
   - Per-swarm cumulative limits: `<= 100` `delete_city`, `<= 100` `delete_meta`, `<= 100` `merge_city`, `<= 150` nulled-year cities (`<= 750` year entries), `<= 150` downward cuts.
   - Retention floors vs `retention_baseline.json`: global `>= 99%`, per-macro-region `>= 97%`, per-(country, epoch) `>= 95%` (baseline `>= 100`) / `>= 92%` (baseline `20..99`), and per-panel `active_in_bbox >= 92%`.
   - Every `delete_city`, `delete_meta`, and population-nulling `patch_population` op MUST carry an explicit non-culling per-settlement `reason`.
4. **Zero-Tolerance Immediate Termination & Penalty Protocol**:
   - Any `SC-32` breach triggers **zero-mutation rejection** (`0` bytes altered), **HTTP `403`** + **`rejected_mass_culling_terminated`**, permanent **swarm blacklisting & lease revocation**, an immutable record in `invariant_violations.jsonl`, **global certification lock** (`validate_steering_gate.js` and `audit_retention_baseline.js`), fatal CLI exit code **`42`**, and **immediate Antigravity agent loop termination** (`TERMINAL_CUSTOM_HOOK` via `anti_mass_culling_guard.js`).
5. **Mechanical Enforcement**: Enforced by `.agents/hooks/anti_mass_culling_guard.js`, `.agents/skills/auditor-worker/scripts/generic_perm_guard.js`, `reconciler_retention_guard.js`, `StadesterReconciler.js`, `reconciler_diff_engine.js`, `tests/alignment/audit_retention_baseline.js` (Gate `G10`), `tests/alignment/validate_steering_gate.js`, and `tests/alignment/render_steering_panels.py`.
